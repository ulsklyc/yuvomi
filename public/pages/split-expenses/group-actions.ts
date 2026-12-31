/**
 * Reversing a payment, archiving, restoring and deleting a group.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { closeModal, confirmModal, openModal as openSharedModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { dateText } from '/utils/date-format.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import { state, splitHooks, splitState } from './state.ts';
import { dialogBody, money, paymentParams, readOnly } from './common.ts';
import { loadGroupData, loadGroups, refreshDashboard } from './data.ts';
import type { Settlement } from './types.ts';

function linkedIncomeParams(settlement: Settlement) {
  const income = settlement.budget_income!;
  return { title: income.title, amount: money(income.amount, income.currency), date: dateText(income.date) };
}

function confirmReverseWithLinkedIncome(settlement: Settlement): Promise<{ confirmed: boolean; removeIncome: boolean; confirmEdited: boolean }> {
  const income = settlement.budget_income!;
  const incomeParams = linkedIncomeParams(settlement);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { confirmed: boolean; removeIncome: boolean; confirmEdited: boolean }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    openSharedModal({
      title: t('splitExpenses.reversePaymentConfirm'),
      onClose: () => finish({ confirmed: false, removeIncome: false, confirmEdited: false }),
      mount: dialogBody(html`
        <form id="split-reverse-income-form" class="split-form" novalidate>
          <p class="form-hint">${t('splitExpenses.reversePaymentConfirmDetail', paymentParams(settlement))}</p>
          ${income.edited ? html`
            <p class="form-hint field-hint--warn" role="alert">
              <i data-lucide="alert-triangle" aria-hidden="true"></i>
              <span>${t('splitExpenses.reverseLinkedIncomeEditedWarning', incomeParams)}</span>
            </p>
          ` : nothing}
          ${income.can_remove ? html`
            ${foreign(formSwitchRowHtml({
              label: t(income.edited ? 'splitExpenses.reverseRemoveEditedIncome' : 'splitExpenses.reverseRemoveIncome', incomeParams),
              attrs: { name: 'remove_budget_income' },
            }))}
          ` : html`
            <p class="form-hint">${t('splitExpenses.reverseLinkedIncomeReadOnly', incomeParams)}</p>
          `}
          <div class="modal-panel__footer modal-panel__footer--plain">
            <button class="btn btn--secondary" type="button" id="split-cancel-reverse">${t('common.cancel')}</button>
            <button class="btn btn--primary" type="submit" id="split-confirm-reverse">${t('splitExpenses.reversePayment')}</button>
          </div>
        </form>
      `),
      onSave(panel: HTMLElement) {
        const form = panel.querySelector<HTMLFormElement>('#split-reverse-income-form')!;
        panel.querySelector('#split-cancel-reverse')?.addEventListener('click', () => {
          finish({ confirmed: false, removeIncome: false, confirmEdited: false });
          closeModal({ force: true });
        });
        form.addEventListener('submit', (e: SubmitEvent) => {
          e.preventDefault();
          const removeChecked = Boolean(form.querySelector<HTMLInputElement>('[name="remove_budget_income"]')?.checked);
          finish({
            confirmed: true,
            removeIncome: removeChecked,
            confirmEdited: removeChecked && income.edited,
          });
          closeModal({ force: true });
        });
      },
    });
  });
}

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
  let body: Record<string, boolean> = {};
  if (settlement.budget_income) {
    const choice = await confirmReverseWithLinkedIncome(settlement);
    if (!choice.confirmed) return;
    body = {
      remove_budget_income: choice.removeIncome,
      ...(choice.confirmEdited ? { confirm_edited_budget_income: true } : {}),
    };
  } else {
    const confirmed = await confirmModal(t('splitExpenses.reversePaymentConfirm'), {
      confirmLabel: t('splitExpenses.reversePayment'),
      detail: t('splitExpenses.reversePaymentConfirmDetail', paymentParams(settlement)),
    });
    if (!confirmed) return;
  }
  try {
    const res = await api.post(`/split-expenses/groups/${groupId}/settlements/${settlementId}/reverse`, body);
    if (res?.data?.budget_income_removed) splitState._onBudgetEntriesChange?.();
    // Its owner changed it while the question was open: the payment is reversed, the income stays.
    if (res?.data?.budget_income_kept && settlement.budget_income) {
      showToast(t('splitExpenses.reverseLinkedIncomeReadOnly', linkedIncomeParams(settlement)), 'warning');
    }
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
  try {
    await api.delete(`/split-expenses/groups/${groupId}`);
  } catch (err) {
    if ((err as { data?: { reason?: string } }).data?.reason !== 'split_group_has_history') throw err;
    // Long enough to read why and what to do instead.
    showToast(errorSentence(err), 'warning', 8000);
  }
  await refreshDashboard();
  await loadGroups();
  await loadGroupData();
  splitHooks.renderAll!();
  refocusAfterRender();
}
