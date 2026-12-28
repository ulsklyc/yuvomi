/**
 * Renewing and deleting a subscription, with undo for the delete.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { offerUndo, scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { dateText } from '/utils/date-format.ts';
import { collapseRow } from '/utils/list-motion.ts';
import { isAlreadyDeleted } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, subsState, pageOwner, isCurrentOwner, pendingDeletes } from './state.ts';
import type { ApiErrorLike, Subscription } from './types.ts';
import { readOnly } from './common.ts';
import { isCompleted } from './dates.ts';
import { reload } from './data.ts';
import { reportError } from './errors.ts';

// Eine Zahlung zu buchen schiebt das Faelligkeitsdatum und legt einen
// Budget-Eintrag an. Bis R23 fragte die Aktion deshalb an BEIDEN Wegen nach
// (Geste wie Knopf), weil sich nichts zurueckholen liess - die Rueckfrage stand
// an der Stelle eines Rueckwegs (N4). Seit R23 (D6) nimmt "Rueckgaengig" im
// Toast die Zahlung am Server ECHT zurueck (POST /renew/undo: Datum, Zaehler,
// Abschluss, beide Buchungen), und keiner der beiden Wege fragt mehr.
export async function renewSubscription(subscription: Subscription) {
  if (readOnly()) return;
  // Ein abgeschlossenes Abo hat keine naechste Zahlung (#2011): weder Knopf
  // noch Geste tun etwas, der Server lehnt es ohnehin ab.
  if (isCompleted(subscription)) return;
  const owner = pageOwner();
  try {
    const response = await api.post(`/budget/subscriptions/${subscription.id}/renew`, { due_date: subscription.next_payment_date });
    if (await reloadAfterSave(() => reload(undefined, { motion: true, owner }))) refocusAfterRender();
    const completed = response.data?.status === 'completed';
    const message = completed
      ? t('subscriptions.completedNamed', { name: subscription.name })
      : t('subscriptions.renewedNamed', { name: subscription.name, date: dateText(response.data?.next_payment_date, { weekday: true }) });
    if (!response.undo?.token) {
      showToast(message, 'success');
      return;
    }
    offerUndo({
      message,
      undo: async () => {
        await api.post(`/budget/subscriptions/${subscription.id}/renew/undo`, response.undo);
        if (await reload(undefined, { motion: true, owner })) refocusAfterRender();
      },
      onError: async (err) => {
        await reportError(err, { owner });
        if (isCurrentOwner(owner)) await reload(undefined, { owner, quiet: true });
      },
    });
  } catch (err) {
    await reportError(err, { owner });
    // Schon abgeschlossen (#2011): die Karte war veraltet - ein anderes
    // Haushaltsmitglied hat die letzte Zahlung gebucht. Neu laden, damit der
    // Knopf verschwindet; der Satz steht schon da.
    if ((err as ApiErrorLike)?.status !== 403 && (err as ApiErrorLike)?.data?.reason === 'subscriptions_subscription_completed' && isCurrentOwner(owner)) {
      if (await reload(undefined, { owner, quiet: true })) refocusAfterRender();
    }
  }
}

// LOESCHEN MIT RUECKGAENGIG STATT RUECKFRAGE (Critique R23, D6). Das Loeschen
// laeuft erst, wenn die Frist des Toasts endet (`scheduleUndoableDelete`):
// bis dahin ist am Server nichts geschehen - auch nicht an Erinnerungen und
// der Buchung der naechsten Zahlung, die mit dem Abo gehen.
export async function deleteSubscription(subscription: Subscription) {
  if (readOnly()) return;
  const owner = pageOwner();
  const id = subscription.id;
  pendingDeletes.add(id);
  if (isCurrentOwner(owner)) await collapseRow(subsState.container!.querySelector(`#subscriptions-list .swipe-row[data-swipe-id="${id}"]`));
  state.subscriptions = state.subscriptions.filter((entry) => entry.id !== id);
  if (await reload(undefined, { motion: true, owner })) refocusAfterRender();
  scheduleUndoableDelete({
    commit: async ({ keepalive }: { keepalive?: boolean } = {}) => {
      try {
        await api.delete(`/budget/subscriptions/${id}`, { keepalive });
      } catch (err) {
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): ein anderes Haushaltsmitglied
        // war schneller.
        if (!isAlreadyDeleted(err, 'subscriptions_subscription_not_found')) throw err;
      }
      pendingDeletes.delete(id);
    },
    restore: async (err) => {
      pendingDeletes.delete(id);
      if (err) await reportError(err, { owner });
      if (isCurrentOwner(owner) && await reload(undefined, { motion: true, owner })) refocusAfterRender();
    },
    message: t('common.deletedNamed', { name: subscription.name }),
  });
}
