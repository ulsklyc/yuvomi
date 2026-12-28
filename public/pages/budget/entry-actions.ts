/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext, confirmOverModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { vibrate } from '/utils/tactile.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { amountAttrs } from '/utils/amount-attrs.ts';
import { parseAmountInput } from '/utils/money.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { state, budgetHooks } from './state.ts';
import { readOnly } from './read-only.ts';
import { summaryWith, monthOfDay } from './format.ts';
import { rejectAmount, showBudgetError, BUDGET_SAVE_FAILED } from './refusals.ts';
import { reloadMonth, findEntry } from './data.ts';
import { collapseEntryThenRedraw, redrawEntries } from './views/ledger.ts';
import { recurringChoiceModal, deleteEntrySeries, openSeriesEndModal } from './dialogs/series.ts';
import type { BudgetEntry } from './types.ts';
import { showToast } from '/utils/toast-show.ts';

// --------------------------------------------------------
// Eintrag löschen
// --------------------------------------------------------

/**
 * Erwartete Buchung verbuchen (#637).
 *
 * Betrag und Datum stehen im Dialog, weil ihre Abweichung der Anlass ist: der
 * Dienst bucht am 3. statt am 1. ab, und 19,99 statt 20,00. Ein reines
 * Bestaetigen haette die Diskrepanz zum Kontoauszug bestehen lassen.
 */
export async function openConfirmBookingModal(id: number | string) {
  if (readOnly()) return;
  const entry = state.entries.find((e) => e.id === id);
  if (!entry) return;

  const absAmount = Math.abs(entry.amount);
  const currency = entry.transfer_entry_id ? (state.accounts.find(account => account.id === entry.account_id)?.currency || state.currency) : state.currency;
  const body = html`
    <div class="form-group">
      <p class="form-hint">${t('budget.confirmHint')}</p>
    </div>
    <div class="form-group">
      <label class="form-label" for="cb-amount">${t('budget.amountLabel')}${foreign(REQUIRED_MARK)}</label>
      <input class="form-input" id="cb-amount" ${amountAttrs(currency, absAmount)} required>
    </div>
    <div class="form-group">
      <label class="form-label" for="cb-date">${t('budget.dateLabel')}${foreign(REQUIRED_MARK)}</label>
      <yuvomi-datepicker type="date" id="cb-date" required value="${entry.date}"></yuvomi-datepicker>
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <button class="btn btn--secondary" id="cb-cancel">${t('common.cancel')}</button>
      <button class="btn btn--primary" id="cb-save">${t('budget.confirmAction')}</button>
    </div>`;

  openSharedModal({
    title: t('budget.confirmTitle'),
    mount: (el: HTMLElement) => draw(el, body),
    size: 'sm',
    onSave(panel) {
      panel.querySelector('#cb-cancel').addEventListener('click', closeModal);
      panel.querySelector('#cb-save').addEventListener('click', async () => {
        if (readOnly()) return;
        const amountEl = panel.querySelector('#cb-amount');
        if (rejectAmount(amountEl, currency, { original: absAmount as any })) return;
        const value = parseAmountInput(amountEl.value);
        const date = panel.querySelector('#cb-date').value;
        const modalContext = captureModalContext();
        try {
          await api.patch(`/budget/${id}/confirm`, { amount: value, date: date || undefined });
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadMonth());
          budgetHooks.renderBody!();
          refocusAfterRender();
          showToast(t('budget.confirmSaved'), 'success');
        } catch (err) {
          showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED });
        }
      });
    },
  });
}

export async function deleteEntry(id: number | string) {
  if (readOnly()) return;
  const entry = findEntry(id);
  if (entry?.transfer_entry_id) {
    let route = `/budget/${id}`;
    // Die Serie geht, wenn der Anker geloescht wird (Server: deleteTransfer) oder
    // ein Vorkommen mit "Gesamte Serie" - die Frage folgt dem, was geloescht wird.
    // Ein Vorkommen traegt is_recurring = 0 (#1790).
    let deletesSeries = Boolean(entry.is_recurring);
    if (entry.recurrence_parent_id) {
      const scope = await recurringChoiceModal({ title: t('budget.recurringSeriesScope'), thisLabel: t('budget.recurringThisOnly'), seriesLabel: t('budget.recurringEntireSeries'), seriesDanger: true });
      if (scope === null) return;
      if (scope === 'series') route += '/series';
      deletesSeries = scope === 'series';
    }
    const prompt = t(deletesSeries ? 'budget.transferDeleteSeriesConfirm' : 'budget.transferDeleteConfirm');
    if (!await confirmOverModal(prompt, { confirmLabel: t('common.delete'), danger: true, detail: t('budget.transferDeleteConfirmDetail') })) return;
    try { await api.delete(route); await reloadMonth(); budgetHooks.renderBody!(); refocusAfterRender(); }
    catch (err) { showBudgetError(err, { fallback: BUDGET_SAVE_FAILED }); }
    return;
  }
  // Aus der Suche heraus kann die Buchung in einem anderen Monat liegen - dann
  // aendert ihr Loeschen die Bilanz dieses Monats nicht.
  const inMonth = state.entries.some((e) => e.id === id);

  if (entry && (entry.is_recurring || entry.recurrence_parent_id)) {
    // #1544: die Serie haengt an ihrer ersten Buchung (ohne recurrence_parent_id,
    // seit #1035 per `budget_series.anchor_id` mit ON DELETE CASCADE). Loescht
    // "Nur dieser Eintrag" genau diese Buchung, endet die ganze Serie: die
    // angelegten Vorkommen bleiben als Einzelbuchungen (ON DELETE SET NULL),
    // kuenftige Monate bleiben leer. Das Verhalten bleibt, der Dialog sagt es.
    const isSeriesStart = Boolean(entry.is_recurring) && !entry.recurrence_parent_id;
    const scope = await recurringChoiceModal({
      title: t('budget.recurringSeriesScope'),
      thisLabel: t('budget.recurringThisOnly'),
      seriesLabel: t('budget.recurringEntireSeries'),
      seriesDanger: true,
      note: isSeriesStart ? t('budget.recurringDeleteFirstHint') : '',
      endLabel: t('budget.recurringEndOn'),
    });
    if (scope === null) return;
    if (scope === 'end') { openSeriesEndModal(entry); return; }
    if (scope === 'series') { await deleteEntrySeries(id); return; }
  }

  state.entries = state.entries.filter((e) => e.id !== id);
  if (state.ledgerResults) state.ledgerResults = state.ledgerResults.filter((e) => e.id !== id);
  // Auch im Konto-Drilldown genau: der Server loescht genau diese eine
  // Buchung, und sie steht in der Liste; die Bilanz ist die des Kontos.
  if (entry && inMonth) state.summary = summaryWith(state.summary, [entry], -1);
  // Der Zustand ist schon geaendert: ein Neuzeichnen, das dem Ausklappen
  // zuvorkommt, zeigt dasselbe Ergebnis nur ohne die Bewegung.
  collapseEntryThenRedraw(id);
  vibrate([30, 50, 30]);

  scheduleUndoableDelete({
    message: t('budget.deletedToast'),
    commit: async ({ keepalive }) => {
      await api.delete(`/budget/${id}`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      await reloadMonth();
      budgetHooks.renderBody!();
    },
    restore: (err) => {
      // Nur in den Monat zurueck, aus dem sie kam: nach dem Blaettern zeigt
      // die Liste einen anderen Monat, und die Buchung gehoert nicht hinein.
      const byDate = (a: BudgetEntry, b: BudgetEntry) => (new Date(b.date) as unknown as number) - (new Date(a.date) as unknown as number);
      let back = false;
      if (entry && inMonth && monthOfDay(String(entry.date ?? '')) === state.month) {
        state.entries = [...state.entries, entry].sort(byDate);
        state.summary = summaryWith(state.summary, [entry], 1);
        back = true;
      }
      // Und in die Treffer, falls die Suche noch steht.
      if (entry && state.ledgerQuery && state.ledgerResults) {
        state.ledgerResults = [...state.ledgerResults.filter((e) => e.id !== id), entry].sort(byDate);
        back = true;
      }
      if (back) redrawEntries();
      if (err) showBudgetError(err);
    },
  });
}
