/**
 * Delayed delete with an undo window, and the receipt of an action with undo.
 */

// --------------------------------------------------------
// Verzögertes Löschen mit Undo-Fenster (kanonisches Muster, Audit F-13)
// --------------------------------------------------------

type PendingDelete = { flush: () => void; timer?: ReturnType<typeof setTimeout> };
type UndoableDelete = {
  commit: (ctx: { keepalive: boolean }) => unknown;
  restore?: (err?: Error) => void;
  message: string;
  duration?: number;
  restoreOnKeepaliveError?: boolean;
};
type UndoOffer = {
  message: string;
  undo: () => unknown;
  onError?: (err: Error) => void;
  label?: string | null;
  duration?: number;
  pending?: Promise<unknown> | null;
  scope?: number | null;
};

const _pendingDeletes = new Set<PendingDelete>();

let _deleteFlushBound = false;

/** A deleted row is hidden but still stored: a reload now would bring it back. */
export function hasPendingUndoableDelete(): boolean {
  return _pendingDeletes.size > 0;
}

function bindDeleteFlush(): void {
  if (_deleteFlushBound) return;
  _deleteFlushBound = true;
  // Tab-Schließen/Reload innerhalb des Undo-Fensters: offene Löschungen sofort
  // mit keepalive-Fetch abschicken, statt sie stillschweigend zu verlieren —
  // sonst „kam der Eintrag zurück", obwohl die UI ihn längst entfernt hatte.
  window.addEventListener('pagehide', () => {
    for (const entry of [..._pendingDeletes]) entry.flush();
  });
}

/**
 * Kanonisches Undo-Löschmuster: UI sofort aktualisieren (macht der Aufrufer),
 * Server-Delete erst nach Ablauf des Undo-Fensters. Deckt die Lücke des
 * bisherigen Inline-Musters: bei Reload/Tab-Schließen im Fenster wird der
 * Delete jetzt per keepalive nachgereicht statt verloren.
 *
 * @param opts.commit
 *        Führt den Server-Delete aus; ctx.keepalive an api.delete durchreichen.
 * @param opts.restore
 *        Stellt die UI wieder her — bei Undo (ohne err) und bei fehl-
 *        geschlagenem Commit (mit err; dort auch Fehlermeldung zeigen).
 * @param opts.message - Toast-Text
 * @param opts.duration - Undo-Fenster in ms
 * @param opts.restoreOnKeepaliveError
 *        Stellt auch nach einem fehlgeschlagenen pagehide-Commit wieder her.
 *        Nur für Zustände verwenden, die aus der Browser-Cache zurückkehren
 *        können und deren Restore keine abgehängte Ansicht voraussetzt.
 */
export function scheduleUndoableDelete({
  commit,
  restore,
  message,
  duration = 5000,
  restoreOnKeepaliveError = false,
}: UndoableDelete): void {
  bindDeleteFlush();
  let settled = false;
  const entry = {} as PendingDelete;
  const finish = async ({ keepalive = false }: { keepalive?: boolean } = {}): Promise<void> => {
    if (settled) return;
    settled = true;
    _pendingDeletes.delete(entry);
    clearTimeout(entry.timer);
    try {
      await commit({ keepalive });
    } catch (err) {
      // Die meisten Ansichten sind bei pagehide weg. Zustände, die aus der
      // Browser-Cache zurückkehren können, dürfen das Restore gezielt erlauben.
      if (!keepalive || restoreOnKeepaliveError) restore?.(err as Error);
    }
  };
  entry.flush = () => { finish({ keepalive: true }); };
  _pendingDeletes.add(entry);
  const undo = () => {
    if (settled) return;
    settled = true;
    _pendingDeletes.delete(entry);
    clearTimeout(entry.timer);
    restore?.();
  };
  // DAS LOESCHEN HAENGT AN DER FRIST DES TOASTS, nicht an einer eigenen Uhr
  // (Review an #2142). Die Frist steht still, solange der Toast gehalten ist:
  // unter Zeiger und Fokus, und seit R21, waehrend der Stapel dem Mehr-Blatt
  // weicht (`toast:hold`, utils/toast-placement.ts). Ein eigener Timer loeschte
  // nach `duration` trotzdem, und nach dem Schliessen stand ein "Rueckgaengig"
  // da, das nichts mehr zuruecknahm. Jetzt loescht das Ende der Frist
  // (`onExpire`): mit ihr angehalten, mit ihrer Restzeit weiter. Die eigene Uhr
  // zaehlt nur, wenn kein Toast steht, der das zusagt (keine Shell, kein Container).
  const shown = window.yuvomi?.showToast(message, 'default', duration, undo, {
    onExpire: () => { finish(); },
  });
  if (shown !== true) entry.timer = setTimeout(() => finish(), duration);
}

/**
 * DIE QUITTUNG EINER STATUSAKTION MIT RUECKWEG (Critique R23, D6). Abhaken,
 * Freigeben, Auschecken, Einnehmen, Abo bezahlen: die Tat ist am Server schon
 * geschehen, und "Rueckgaengig" nimmt sie dort ECHT zurueck (Bestand, Buchung,
 * Punkte - jede Route hat dafuer ihren Gegenweg). Anders als beim Loeschen
 * (`scheduleUndoableDelete`) wartet hier nichts auf die Frist: wer die Seite
 * schliesst, hat getan, was er getan hat.
 *
 * Der Satz ist "<Objekt> <Verb>" ("„Ibuprofen“ eingenommen.") - der Aufrufer
 * baut ihn ueber t(), dieser Helfer nur die eine Form: kein Haekchen (der Toast
 * traegt eine Aktion, toast-show.js), fuenf Sekunden, ein Knopf.
 *
 * QUITTUNG IM TIPP (Critique R24, G0-Shell-P1-2): wer das Ergebnis kennt, ehe
 * der Server antwortet (Abhaken, Erledigen, Auschecken), quittiert sofort und
 * reicht die laufende Anfrage als `pending` herein. "Rueckgaengig" wartet dann
 * auf sie und nimmt erst danach zurueck; scheitert sie, tut es nichts - den
 * Fehler meldet der Aufrufer, und sein Fehler-Toast ersetzt diesen. Vorher
 * kam die Quittung 700-1500 ms nach dem Tipp und erschien nach einem
 * Modulwechsel im naechsten Modul.
 *
 * @param opts.undo  der Gegenweg am Server; wirft er, kommt `onError`
 * @param opts.onError  Fehlersatz zeigen, Ansicht neu laden
 * @param opts.label  ein anderer Knopf als "Rueckgaengig" ("Alle abhaken")
 * @param opts.pending  die Anfrage, die quittiert wird, wenn sie noch laeuft
 * @param opts.scope  die Modul-Marke von vor der Anfrage (feedbackScope, toast-show.js)
 * @returns ob ein Toast
 *          steht, und der Weg, seinen Satz nachzutragen (die naechste
 *          Faelligkeit einer Serie kennt erst die Antwort)
 */
export function offerUndo({ message, undo, onError, label, duration = 5000, pending = null, scope = null }: UndoOffer): { shown: boolean; update: (message: string) => void } {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    if (pending) {
      try { await pending; } catch { return; }
    }
    try {
      await undo();
    } catch (err) {
      onError?.(err as Error);
    }
  };
  const action = label ? { label, onClick: run } : run;
  const handle: { setMessage?: (text: string) => void } = {};
  const shown = window.yuvomi?.showToast(message, 'default', duration, action, { scope, handle }) === true;
  return { shown, update: (text: string) => handle.setMessage?.(text) };
}
