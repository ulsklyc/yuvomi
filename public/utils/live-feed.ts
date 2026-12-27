/**
 * Modul: Live-Feed (Client)
 * Zweck: Fragt die Laufnummern der Einkaufslisten im Takt ab und meldet, wenn
 *        sich eine bewegt hat. Was sich geaendert hat, sagt die Nummer nicht -
 *        die Seite laedt selbst nach, ueber den Weg, den sie ohnehin hat.
 *
 *        Gemeldet wird nur, was sich gegen einen SCHON GESEHENEN Stand bewegt:
 *        die erste Antwort setzt die Marken, jede spaetere vergleicht gegen
 *        sie. Drei Bewegungen zaehlen - eine Nummer ist gestiegen, eine Liste
 *        ist neu, eine Liste ist weg. Was der Server dabei nie sieht: die
 *        Seite selbst schreibt ja auch. `acknowledge()` nimmt die Quittung
 *        eines eigenen Schreibvorgangs (`list_change: { list_id, before,
 *        after }`) entgegen und rueckt die Marke vor, wenn `before` der eigene
 *        Stand war - dann ist alles bis `after` das eigene Werk, und die
 *        naechste Abfrage laedt nicht umsonst nach. Stimmt `before` nicht,
 *        hat jemand anderes dazwischen geschrieben, und die Marke bleibt
 *        stehen: die naechste Abfrage sieht die Bewegung und laedt.
 *
 *        Eine Antwort, die eine KLEINERE Nummer traegt als die Marke, ist eine
 *        ueberholte - sie war unterwegs, als die Quittung die Marke vorrueckte.
 *        Sie bewegt nichts. Nummern steigen nur.
 *
 *        `hold()` sagt dem Feed, welchen Stand die Seite fuer eine Liste
 *        GELADEN hat (die Artikel-Antwort traegt ihre Laufnummer). Die Marke
 *        wird dieser Stand - in beide Richtungen: liegt er unter der Marke,
 *        hat die Laufnummern-Antwort schon eine Aenderung gesehen, die die
 *        Artikel-Antwort noch nicht trug, und die naechste Abfrage laedt sie
 *        nach; liegt er darueber, war die Laufnummern-Antwort die aeltere,
 *        und die Abfrage laedt nicht umsonst. Beim Oeffnen laufen beide
 *        Anfragen nebeneinander, und keine Reihenfolge ist die sichere.
 *
 *        Quittung und Stand koennen vor der ersten Laufnummern-Antwort
 *        kommen - ein Haken gleich nach dem Oeffnen. Sie werden aufgehoben
 *        und auf die erste Antwort angewandt, in ihrer Reihenfolge; sonst
 *        kostete der Haken ein Nachladen, und ein Stand ginge verloren.
 *
 *        Bewusst eine Abfrage im Takt und kein offener Strom: eine Anfrage,
 *        die endet, braucht keinen Proxy, der Stroeme durchlaesst, belegt
 *        keine der wenigen Verbindungen je Origin und laesst sich spaeter
 *        durch einen Strom auf demselben Zaehler ersetzen, ohne dass ein
 *        Vertrag bricht. Der Takt laeuft nur, solange `isHidden()` nein sagt;
 *        ein verborgener Tab fragt nicht.
 * Abhaengigkeiten: keine
 */

type LiveFeedVersionRow = { list_id: number; version: number };

type LiveFeedChange = { list_id?: unknown; before?: unknown; after?: unknown } | null;

type LiveFeedOptions = {
  fetchVersions: () => Promise<LiveFeedVersionRow[]>;
  onChange: (listId: number) => void;
  signal?: AbortSignal | null;
  intervalMs?: number;
  isHidden?: () => boolean;
  setInterval?(fn: () => void, ms: number): unknown;
  clearInterval?(id: unknown): void;
};

/**
 * @param opts
 * @param opts.fetchVersions
 * @param opts.onChange   eine gesehene Liste hat sich bewegt, ist neu oder weg
 * @param [opts.signal]                beendet den Takt (Seite verlassen)
 * @param [opts.intervalMs]                 Takt, solange sichtbar
 * @param [opts.isHidden]            verborgener Tab: der Takt schweigt
 * @param [opts.setInterval]   fuer Tests
 * @param [opts.clearInterval]                    fuer Tests
 * @returns
 */
export function startLiveFeed({
  fetchVersions,
  onChange,
  signal = null,
  intervalMs = 10_000,
  isHidden = () => (typeof document !== 'undefined' ? document.hidden : false),
  setInterval: schedule = globalThis.setInterval,
  clearInterval: unschedule = globalThis.clearInterval,
}: LiveFeedOptions): { poll: () => Promise<void>; acknowledge: (change: LiveFeedChange) => void; hold: (listId: unknown, version: unknown) => void; stop: () => void } {
  /** Zuletzt gesehene Laufnummer je Liste; null bis zur ersten Antwort. */
  let seen: Map<number, number> | null = null;
  /** Quittungen und Staende, die vor der ersten Antwort kamen - in Reihenfolge. */
  let pending: Array<() => void> = [];
  let inFlight: Promise<void> | null = null;
  let stopped = signal?.aborted ?? false;

  const apply = (rows: LiveFeedVersionRow[]) => {
    // Keine Liste ist eine Antwort ("es gibt keine Listen mehr"); etwas, das
    // gar keine Liste ist, ist keine - und bewegt nichts.
    if (!Array.isArray(rows)) return;
    const fresh = new Map<number, number>();
    for (const row of rows) {
      if (Number.isInteger(row?.list_id) && Number.isInteger(row?.version)) fresh.set(row.list_id, row.version);
    }
    if (!seen) {
      // Die erste Antwort setzt die Marken - und dann kommt dran, was die
      // Seite in der Zwischenzeit schon wusste. Danach der gewoehnliche
      // Vergleich: eine aufgehobene Quittung oder ein aufgehobener Stand
      // kann die Marke unter diese Antwort gesetzt haben, und das ist dann
      // eine Bewegung, die zu melden ist.
      seen = new Map(fresh);
      const replay = pending;
      pending = [];
      for (const fn of replay) fn();
    }
    const moved = new Set<number>();
    for (const [listId, version] of fresh) {
      const before = seen.get(listId);
      if (before === undefined) moved.add(listId);            // neue Liste
      else if (version > before) moved.add(listId);           // bewegt
      else if (version < before) fresh.set(listId, before);   // ueberholte Antwort: die Marke bleibt
    }
    for (const listId of seen.keys()) {
      if (!fresh.has(listId)) moved.add(listId);              // Liste weg
    }
    seen = fresh;
    for (const listId of moved) onChange(listId);
  };

  const poll = () => {
    if (stopped) return Promise.resolve();
    if (inFlight) return inFlight;
    inFlight = Promise.resolve()
      .then(fetchVersions)
      .then((rows) => { if (!stopped) apply(rows); })
      .catch(() => { /* still: die naechste Abfrage versucht es wieder */ })
      .finally(() => { inFlight = null; });
    return inFlight;
  };

  const acknowledge = (change: LiveFeedChange) => {
    if (!change) return;
    const { list_id: listId, before, after } = change;
    if (!Number.isInteger(listId) || !Number.isInteger(after)) return;
    if (!seen) { pending.push(() => acknowledge(change)); return; }
    if (seen.get(listId as number) === before) seen.set(listId as number, after as number);
  };

  const hold = (listId: unknown, version: unknown) => {
    if (!Number.isInteger(listId) || !Number.isInteger(version)) return;
    if (!seen) { pending.push(() => hold(listId, version)); return; }
    seen.set(listId as number, version as number);
  };

  const timer = stopped ? null : schedule(() => { if (!isHidden()) poll(); }, intervalMs);
  const stop = () => {
    stopped = true;
    if (timer != null) unschedule(timer);
  };
  signal?.addEventListener('abort', stop, { once: true });

  return { poll, acknowledge, hold, stop };
}
