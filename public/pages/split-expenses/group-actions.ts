/**
 * Reversing a payment, archiving, restoring and deleting a group.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { state, splitHooks } from './state.ts';
import { paymentParams, readOnly } from './common.ts';
import { loadGroupData, loadGroups, refreshDashboard } from './data.ts';

/**
 * Storno einer Zahlung (#1309): Rueckfrage, dann die Gegenbuchung auf dem
 * Server. Nichts wird geloescht - die Zahlung bleibt im Verlauf, als storniert
 * markiert. Scheitert der Aufruf (etwa 409, weil jemand anderes schneller war),
 * wird trotzdem neu geladen, damit der Schirm den wirklichen Stand zeigt; der
 * Fehler selbst geht an die globale Meldung. Das Neuladen behaelt die geladene
 * Tiefe des Verlaufs (loadGroupData): wer auf Seite drei storniert, sieht die
 * Zahlung danach dort als storniert, statt auf die erste Seite zurueckzufallen.
 */
export async function reverseSettlement(settlementId: number) {
  if (readOnly()) return;
  const settlement = state.activity.find((item) => item.settlement?.id === settlementId)?.settlement;
  if (!settlement?.can_reverse || settlement.reversed_at) return;
  const groupId = state.activeGroupId;
  const confirmed = await confirmModal(t('splitExpenses.reversePaymentConfirm'), {
    confirmLabel: t('splitExpenses.reversePayment'),
    detail: t('splitExpenses.reversePaymentConfirmDetail', paymentParams(settlement)),
  });
  if (!confirmed) return;
  try {
    await api.post(`/split-expenses/groups/${groupId}/settlements/${settlementId}/reverse`, {});
  } finally {
    await refreshDashboard();
    await loadGroupData();
    splitHooks.renderAll!();
    refocusAfterRender();
  }
}

/**
 * DIE KATEGORIE EINER AUSGABE HAT EINE FARBE (R22, D9). Die Lead-Kachel der
 * Zeile ist getoent wie die eines Kontos oder Abos; die Farbe kommt aus der
 * Datenreihen-Palette (tokens.css, dieselbe wie die Budget-Kategorien), fest
 * je Kategorie in der Reihenfolge der Auswahl, damit sie sich nie verschiebt.
 * "Allgemein" (und was unbekannt ist) bleibt neutral - der Rest der Liste
 * sagt es ueber das Zeichen.
 */
export async function archiveGroup(groupId: number) {
  if (readOnly()) return;
  const confirmed = await confirmModal(t('splitExpenses.archiveGroupConfirm'), {
    confirmLabel: t('splitExpenses.archiveGroup'),
  });
  if (!confirmed) return;
  await api.post(`/split-expenses/groups/${groupId}/archive`, {});
  await refreshDashboard();
  await loadGroups();
  await loadGroupData();
  splitHooks.renderAll!();
  refocusAfterRender();
}

/**
 * Holt eine archivierte Gruppe zurück in die aktive Liste und wechselt dorthin.
 * Bewusst ohne Rückfrage: der Schritt ist verlustfrei und über Archivieren
 * jederzeit umkehrbar.
 */
export async function restoreGroup(groupId: number) {
  if (readOnly()) return;
  await api.post(`/split-expenses/groups/${groupId}/unarchive`, {});
  await refreshDashboard();
  state.groupStatus = 'active';
  await loadGroups();
  // Only once the list has it: the page draws the group it finds there.
  if (state.groups.some((g) => g.id === groupId)) state.activeGroupId = groupId;
  await loadGroupData();
  splitHooks.renderAll!();
}

export async function deleteGroup(groupId: number) {
  if (readOnly()) return;
  const confirmed = await confirmModal(t('splitExpenses.deleteGroupConfirm'), {
    danger: true,
    confirmLabel: t('splitExpenses.deleteGroup'),
    detail: t('splitExpenses.deleteGroupConfirmDetail'),
  });
  if (!confirmed) return;
  await api.delete(`/split-expenses/groups/${groupId}`);
  await refreshDashboard();
  await loadGroups();
  await loadGroupData();
  splitHooks.renderAll!();
  refocusAfterRender();
}
