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
 *        ueberholte, WENN eine Quittung oder ein geladener Stand die Marke
 *        rueckte, waehrend sie unterwegs war. Sie bewegt dann nichts. Sonst
 *        steht auf dem Server ein aelterer Stand (eine eingespielte Sicherung,
 *        #3945): das ist eine Bewegung, und die Marke folgt ihr nach unten.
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

// A row or receipt names what it counts in `keyField`: `list_id` (shopping) or
// `area` (#2994, utils/live-refresh.ts).
type LiveFeedKey = number | string;

type LiveFeedChange = { before?: unknown; after?: unknown; [field: string]: unknown } | null;

type LiveFeedOptions<K extends LiveFeedKey> = {
  keyField?: string;
  fetchVersions: () => Promise<object[]>;
  onChange: (key: K) => void;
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
export function startLiveFeed<K extends LiveFeedKey = number>({
  keyField = 'list_id',
  fetchVersions,
  onChange,
  signal = null,
  intervalMs = 10_000,
  isHidden = () => (typeof document !== 'undefined' ? document.hidden : false),
  setInterval: schedule = globalThis.setInterval,
  clearInterval: unschedule = globalThis.clearInterval,
}: LiveFeedOptions<K>): { poll: () => Promise<void>; acknowledge: (change: LiveFeedChange) => void; hold: (listId: unknown, version: unknown) => void; stop: () => void } {
  /** Zuletzt gesehene Laufnummer je Liste; null bis zur ersten Antwort. */
  let seen: Map<LiveFeedKey, number> | null = null;
  const isKey = (key: unknown): key is LiveFeedKey => (keyField === 'list_id' ? Number.isInteger(key) : typeof key === 'string');
  /** Quittungen und Staende, die vor der ersten Antwort kamen - in Reihenfolge. */
  let pending: Array<() => void> = [];
  let inFlight: Promise<void> | null = null;
  /** Marken, die seit dem Start der laufenden Abfrage gesetzt wurden. */
  const setMeanwhile = new Set<LiveFeedKey>();
  let stopped = signal?.aborted ?? false;

  const apply = (rows: object[]) => {
    // Keine Liste ist eine Antwort ("es gibt keine Listen mehr"); etwas, das
    // gar keine Liste ist, ist keine - und bewegt nichts.
    if (!Array.isArray(rows)) return;
    const fresh = new Map<LiveFeedKey, number>();
    for (const row of rows as Array<Record<string, unknown> | null>) {
      const key = row?.[keyField];
      if (isKey(key) && Number.isInteger(row?.version)) fresh.set(key, row!.version as number);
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
    const moved = new Set<LiveFeedKey>();
    for (const [listId, version] of fresh) {
      const before = seen.get(listId);
      if (before === undefined) moved.add(listId);            // neue Liste
      else if (version > before) moved.add(listId);           // bewegt
      else if (version < before) {
        if (setMeanwhile.has(listId)) fresh.set(listId, before); // ueberholte Antwort: die Marke bleibt
        else moved.add(listId);                                  // aelterer Stand auf dem Server (#3945)
      }
    }
    for (const listId of seen.keys()) {
      if (!fresh.has(listId)) moved.add(listId);              // Liste weg
    }
    seen = fresh;
    for (const listId of moved) onChange(listId as K);
  };

  const poll = () => {
    if (stopped) return Promise.resolve();
    if (inFlight) return inFlight;
    setMeanwhile.clear();
    inFlight = Promise.resolve()
      .then(fetchVersions)
      .then((rows) => { if (!stopped) apply(rows); })
      .catch(() => { /* still: die naechste Abfrage versucht es wieder */ })
      .finally(() => { inFlight = null; });
    return inFlight;
  };

  const acknowledge = (change: LiveFeedChange) => {
    if (!change) return;
    const { [keyField]: key, before, after } = change;
    if (!isKey(key) || !Number.isInteger(after)) return;
    if (!seen) { pending.push(() => acknowledge(change)); return; }
    if (seen.get(key) === before) { seen.set(key, after as number); setMeanwhile.add(key); }
  };

  const hold = (listId: unknown, version: unknown) => {
    if (!isKey(listId) || !Number.isInteger(version)) return;
    if (!seen) { pending.push(() => hold(listId, version)); return; }
    seen.set(listId, version as number);
    setMeanwhile.add(listId);
  };

  const timer = stopped ? null : schedule(() => { if (!isHidden()) poll(); }, intervalMs);
  const stop = () => {
    stopped = true;
    if (timer != null) unschedule(timer);
  };
  signal?.addEventListener('abort', stop, { once: true });

  return { poll, acknowledge, hold, stop };
}
