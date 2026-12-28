/**
 * The dialog to register a payment.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { renderDocumentAttachField, bindDocumentAttachField } from '/components/document-attach.ts';
import { t } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { idempotentHeaders } from '/utils/health-meds.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html } from 'lit-html';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { amountPlaceholder, amountToInput } from '/utils/money.ts';
import { state, splitHooks } from '../state.ts';
import { dialogBody, isSplitGuest, loadedGroupId, readOnly } from '../common.ts';
import { loadGroupData, refreshDashboard } from '../data.ts';
import { decimalString, memberOptions, rejectSplitAmount } from './split-form.ts';
import { openSettlementIncomeModal } from './settlement-income.ts';

export function openSettlementModal() {
  if (readOnly()) return;
  const groupId = loadedGroupId();
  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return;
  // Vorbefüllung aus der offenen Schuld: bevorzugt die, in der ich selbst der
  // Schuldner bin - statt Zahler=Empfänger=erstes Mitglied und leerem Betrag.
  const debts = state.balances.simplified_debts || [];
  const debt = debts.find((d) => String(d.from_user_id) === String(state.user?.id)) || debts[0] || null;
  openSharedModal({
    title: t('splitExpenses.registerPayment'),
    mount: dialogBody(html`
      <form id="split-settlement-form" class="split-form" novalidate>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.payer')}</span><select class="form-input" name="payer_id">${memberOptions(debt?.from_user_id ?? state.user?.id)}</select></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.payee')}</span><select class="form-input" name="payee_id">${memberOptions(debt?.to_user_id)}</select></label>
        </div>
        <p class="form-hint field-hint--warn" id="split-settlement-same" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('splitExpenses.settlementSamePerson')}</span></p>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.amount')}${foreign(REQUIRED_MARK)}</span><input class="form-input budget-amount-input" name="amount" inputmode="decimal" placeholder="${amountPlaceholder(debt?.currency || group.default_currency)}" required ${fieldDefault(debt ? amountToInput(debt.amount, debt.currency) : '')}></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.currency')}</span><select class="form-input" name="currency">${state.meta!.currencies.map((c) => html`<option value="${c}" ?selected=${c === (debt?.currency || group.default_currency)}>${c}</option>`)}</select></label>
        </div>
        <label class="form-field"><span class="form-label">${t('splitExpenses.notes')}</span><textarea class="form-input" name="notes" rows="3" maxlength="5000"></textarea></label>
        ${renderDocumentAttachField({
          label: t('splitExpenses.proofLabel'),
          hint: t('splitExpenses.proofHint'),
          icon: 'receipt',
          maxItems: 1,
        })}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="split-cancel-settlement">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="submit" id="split-save-settlement">${t('splitExpenses.registerPayment')}</button>
        </div>
      </form>
    `),
    onSave(panel: HTMLElement) {
      // Zahlungsnachweis: das Modell kennt genau ein Dokument je Zahlung
      // (settlements.proof_document_id), deshalb wird unten nur das erste
      // übernommen - mehrere Nachweise für eine Überweisung gibt es nicht.
      const proof = bindDocumentAttachField(panel, {
        category: 'finance',
        folderKey: 'splitExpenses',
        folderName: t('documents.splitExpensesFolder'),
        documentName: (file: File) => t('splitExpenses.proofDocumentName', {
          group: group?.name || '',
          name: file.name,
        }),
      });
      const form = panel.querySelector<HTMLFormElement>('#split-settlement-form')!;
      const payerSel = form.querySelector<HTMLSelectElement>('[name="payer_id"]')!;
      const payeeSel = form.querySelector<HTMLSelectElement>('[name="payee_id"]')!;
      const sameHint = panel.querySelector<HTMLElement>('#split-settlement-same')!;
      const samePerson = () => payerSel.value === payeeSel.value;
      const syncSameHint = () => { sameHint.hidden = !samePerson(); };
      // Zahlerwechsel: passende Schuld dieses Zahlers übernehmen, solange der
      // Betrag noch unberührt ist; mindestens den Empfänger-Konflikt auflösen.
      payerSel.addEventListener('change', () => {
        const match = debts.find((d) => String(d.from_user_id) === payerSel.value);
        if (match) {
          payeeSel.value = String(match.to_user_id);
          const amountInput = form.querySelector<HTMLInputElement>('[name="amount"]')!;
          if (!amountInput.value || (debt && amountInput.value === amountToInput(debt.amount, debt.currency))) {
            amountInput.value = amountToInput(match.amount, match.currency);
          }
        }
        syncSameHint();
      });
      payeeSel.addEventListener('change', syncSameHint);
      syncSameHint();
      // Der Platzhalter zeigt die Null im Format der gewählten Währung und muss
      // beim Wechsel mitgehen - JPY schreibt "0", EUR "0,00".
      const currencySel = form.querySelector<HTMLSelectElement>('[name="currency"]');
      currencySel?.addEventListener('change', () => {
        form.querySelector<HTMLInputElement>('[name="amount"]')!.placeholder = amountPlaceholder(currencySel.value);
      });
      panel.querySelector('#split-cancel-settlement')?.addEventListener('click', () => closeModal());
      const createHeaders = idempotentHeaders();
      form?.addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        if (readOnly()) return;
        if (samePerson()) { syncSameHint(); payeeSel.focus(); return; }
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(form))) return;
        const data: Record<string, unknown> = Object.fromEntries(new FormData(form));
        data.amount = decimalString(String(data.amount ?? ''));
        if (rejectSplitAmount(form.querySelector<HTMLInputElement>('[name="amount"]'),
          form.querySelector<HTMLSelectElement>('[name="currency"]')?.value || group.default_currency,
          { original: debt?.amount ?? null, originalCurrency: debt?.currency ?? null, required: true })) return;
        const dialog = captureModalContext();
        const members = state.groupMembers.length ? state.groupMembers : state.members;
        // A payment is sent once at a time, and a failed one can be sent again, as in expense.ts.
        const save = panel.querySelector<HTMLButtonElement>('#split-save-settlement')!;
        if (save.disabled) return;
        save.disabled = true;
        let created;
        try {
          const proofIds = proof ? await proof.commit() : [];
          if (proofIds.length) data.proof_document_id = proofIds[0];
          // IDs als Zahl (#2810): Ziffern-Text nimmt der Server nur noch als Altform.
          const payload = { ...data, payer_id: Number(data.payer_id), payee_id: Number(data.payee_id) };
          const res = await api.post(`/split-expenses/groups/${group.id}/settlements`, payload, { headers: createHeaders(payload) });
          created = res?.data;
        } catch (err) {
          save.disabled = false;
          showToast(errorSentence(err), 'danger');
          return;
        }
        const nameOf = (uid: unknown) => members.find((m) => String(m.id ?? m.user_id) === String(uid))?.display_name ?? null;
        // Nur diesen Dialog schliessen, nicht einen, der waehrend der Anfrage
        // aufgegangen ist; den Fokus nur zurueck, wenn er es war (#1997).
        const ownDialog = dialog.isOpen();
        closeModal({ force: true, context: dialog });
        await refreshDashboard();
        await loadGroupData();
        splitHooks.renderAll!();
        if (ownDialog) refocusAfterRender();
        // A dialog or page opened meanwhile keeps its place; the step stays reachable in the activity.
        if (created?.id && !dialog.signal.aborted && !isSplitGuest() && !readOnly()) {
          await openSettlementIncomeModal({
            ...created,
            payer_name: nameOf(created.payer_id ?? data.payer_id),
            payee_name: nameOf(created.payee_id ?? data.payee_id),
          }, { justSaved: true, groupId: group.id });
        }
      });
    },
  });
}
