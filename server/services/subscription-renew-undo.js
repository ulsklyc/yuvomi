/**
 * Module: Subscriptions - the way back from a renewal
 * Purpose: what stood before a payment, per subscription, for the toast's undo.
 *          Used by POST /:id/renew and /:id/renew/undo (routes/subscriptions.js).
 */
import crypto from 'node:crypto';

/** So lange nach dem Bezahlen nimmt "Rueckgaengig" es zurueck (Minuten). */
const RENEW_UNDO_MINUTES = 10;
/**
 * Der Stand vor einer Zahlung, je Abo der juengste, im Speicher des Servers
 * (Sicherheitspruefung zu R23). Bis dahin trug der Client ihn samt der
 * bezahlten Buchungs-Id zurueck, und die Route haengte die genannte Buchung an
 * das Abo - eine fremde Buchung gleicher Kategorie und gleichen Datums haette
 * genuegt. Jetzt kennt der Client nur eine Marke; Buchungen, Zaehler und
 * `enabled` kommen aus dem, was das Verlaengern selbst hier abgelegt hat. Nach
 * einem Neustart ist der Rueckweg weg - er ist der eines Toasts.
 */
const renewalUndo = new Map();

/** Does this renewal count its due date without an entry of the budget: not booked (#3788) or paused? */
export const countsUnbooked = (/** @type {any} */ current, /** @type {boolean} */ alreadyCounted) => !alreadyCounted && !(current.enabled && current.book_expense);

export function rememberRenewal(/** @type {any} */ current, /** @type {any} */ userId, /** @type {{ alreadyPaid: boolean, alreadyCounted: boolean }} */ { alreadyPaid, alreadyCounted }) {
  const token = crypto.randomBytes(16).toString('hex');
  renewalUndo.set(current.id, {
    token, userId, at: Date.now(),
    already_counted: alreadyCounted,
    paid_entry_id: current.enabled && !alreadyPaid ? (current.budget_entry_id ?? null) : null,
    next_entry_id: null,
    next_payment_date: current.next_payment_date,
    occurrences_done: Number(current.occurrences_done || 0),
    enabled: current.enabled ? 1 : 0,
    book_expense: current.book_expense,
    counted_unbooked: countsUnbooked(current, alreadyCounted),
  });
  return { token };
}

export function noteRenewalNextEntry(/** @type {number} */ id, /** @type {string} */ token, /** @type {number | null} */ entryId) {
  const saved = renewalUndo.get(id);
  if (saved?.token === token) saved.next_entry_id = entryId;
}

/** The next entry had waited for its rate and is written now: the undo still finds the state it knows (#3867). */
export function noteWaitedEntry(/** @type {number} */ id, /** @type {number | null} */ entryId) {
  const saved = renewalUndo.get(id);
  if (saved && saved.next_entry_id === null) saved.next_entry_id = entryId;
}

/** Der gemerkte Stand, wenn Marke, Person und Frist passen - und dann verbraucht. */
export function takeRenewal(/** @type {number} */ id, /** @type {unknown} */ token, /** @type {unknown} */ userId) {
  const saved = renewalUndo.get(id);
  if (!saved || typeof token !== 'string' || saved.token !== token || saved.userId !== userId
    || Date.now() - saved.at > RENEW_UNDO_MINUTES * 60_000) return null;
  renewalUndo.delete(id);
  return saved;
}

/** What the renewal counted has been booked since: there is no way back from it any more (#3788). */
export function forgetRenewal(/** @type {number} */ id) {
  renewalUndo.delete(id);
}
