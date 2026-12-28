/**
 * Paying, unpaying and deleting a visit.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { confirmOverModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { collapseRow } from '/utils/list-motion.ts';
import { showToast } from '/utils/toast-show.ts';
import { readOnly } from './access.ts';
import { reportWriteError, deleteUnlessGone } from './data.ts';
import type { HousekeepingVisit } from './types.ts';

/* BEZAHLEN WIRD BESTAETIGT (#1136). Die Buchung hat Folgen, die ein Klick nicht
 * zeigt: sie hakt die verknuepfte Zahlungsaufgabe ab, und ab da ist der Besuch
 * abgerechnet - aendern, loeschen oder zuruecknehmen kann ihn nur noch ein
 * Admin. Alle drei Ausloeser (Berichtsliste, Besuchsbericht, Personal-Protokoll)
 * laufen deshalb durch diese eine Funktion; test-frontend-audit.js haelt, dass
 * es keinen Weg daran vorbei gibt.
 *
 * `confirmOverModal` statt `confirmModal`: aus dem Besuchsbericht heraus
 * gefragt, verdraengte `confirmModal` den Bericht, und Abbrechen liesse ihn
 * verschwunden zurueck. `closeOnConfirm: false` holt ihn auch nach dem Ja
 * zurueck - scheitert die Buchung, steht der Bericht noch da; geschlossen wird
 * erst in `onPaid`. Ohne offenes Modal verhaelt es sich wie `confirmModal`. */
export async function payVisit(visit: HousekeepingVisit, onPaid: () => unknown) {
  if (readOnly()) return;
  const confirmed = await confirmOverModal(t('housekeeping.markPaidConfirm'), {
    closeOnConfirm: false,
    confirmLabel: t('housekeeping.markPaid'),
    detail: visit.payment_task_id
      ? t('housekeeping.markPaidConfirmDetailTask')
      : t('housekeeping.markPaidConfirmDetail'),
  });
  if (!confirmed) return;
  try {
    await api.post(`/housekeeping/visits/${visit.id}/pay`, {});
    // Der Satz nennt den Besuch (R24, G2-Quer-P2-2), nicht nur "Zahlung".
    showToast(t('housekeeping.visitPaidNamed', { date: dateText(visit.check_in) }), 'success');
    await onPaid();
    refocusAfterRender();
  } catch (err) {
    await reportWriteError(err);
  }
}

/* Der Rueckweg (#1136). Ob er angeboten wird, entscheidet der Server je Besuch
 * (`can_mark_unpaid`); die Route prueft die Rolle beim Schreiben selbst. Dieselbe
 * Form wie `payVisit`, damit der Bericht auch hier einen Fehler ueberlebt. */
export async function unpayVisit(visit: HousekeepingVisit, onUnpaid: () => unknown) {
  if (readOnly()) return;
  const confirmed = await confirmOverModal(t('housekeeping.markUnpaidConfirm'), {
    closeOnConfirm: false,
    confirmLabel: t('housekeeping.markUnpaid'),
    detail: t('housekeeping.markUnpaidConfirmDetail'),
  });
  if (!confirmed) return;
  try {
    await api.post(`/housekeeping/visits/${visit.id}/unpay`, {});
    showToast(t('housekeeping.visitUnpaidNamed', { date: dateText(visit.check_in) }), 'success');
    await onUnpaid();
    refocusAfterRender();
  } catch (err) {
    await reportWriteError(err);
  }
}

/**
 * BESUCH LOESCHEN MIT RUECKWEG (Critique R24, G2-Quer-P2-2; DESIGN.md "Es gibt
 * zwei Rueckwege"). Bis hierher fragte ein Dialog vorher und der Toast sagte
 * danach "Besuch geloescht." ohne Rueckgaengig. Ein Besuch ist kein BEHAELTER:
 * Kalendereintrag und Zahlungsaufgabe sind seine Ableitungen, kein Inhalt, den
 * jemand angelegt hat - also der Normalfall. Die Zeile geht sofort, der Toast
 * nennt den Tag, und am Server geschieht bis zum Ende der Frist nichts
 * (`scheduleUndoableDelete`); erst dann gehen Termin, Zahlungsaufgabe und die
 * Kopie beim Kalenderdienst mit.
 */
export function deleteVisitWithUndo(content: HTMLElement, visit: HousekeepingVisit, refresh: () => unknown) {
  if (readOnly()) return;
  // Die Zeile klappt aus, die Nachbarn ruecken nach (wie beim Loeschen einer
  // Arbeit). Zurueck kommt sie mit dem Neuzeichnen: am Server ist sie ja noch.
  const row = content.querySelector(`[data-open-visit="${CSS.escape(String(visit.id))}"]`)?.closest('.list-row') ?? null;
  // Nach der Bewegung geht sie aus dem Baum - eine ausgeblendete Zeile liesse
  // ihren Platz im Traeger stehen (gemessen: Luecke ueber der naechsten Zeile).
  const gone = collapseRow(row).then(() => { if (row?.isConnected) row.remove(); });
  const date = dateText(visit.check_in);
  scheduleUndoableDelete({
    message: t('housekeeping.visitDeletedNamed', { date }),
    commit: async () => {
      // Schon geloescht (eine andere Person war schneller) ist erledigt.
      await deleteUnlessGone(`/housekeeping/visits/${visit.id}`, 'housekeeping_visit_not_found');
      if (content.isConnected) await refresh();
    },
    restore: async (err?: unknown) => {
      await gone;
      if (content.isConnected) await refresh();
      if (err) reportWriteError(err);
    },
  });
}
