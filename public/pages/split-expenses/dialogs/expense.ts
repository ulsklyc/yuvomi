/**
 * The expense dialog and the read view of an expense.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { renderDocumentAttachField, bindDocumentAttachField, attachmentLinksNode } from '/components/document-attach.ts';
import { openDetailView, closeDetailView, withPrimaryEdit } from '/components/detail-view/index.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html, nothing } from 'lit-html';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { todayKey } from '/shared/date.ts';
import { idempotentHeaders } from '/utils/health-meds.ts';
import { amountFieldHtml } from '/utils/amount-field.ts';
import { keptConversion } from '/utils/split-conversion.ts';
import { state, splitHooks, splitState } from '../state.ts';
import { categoryLabel, categoryOptions, collapseSplitRow, dialogBody, loadedGroupId, money, readOnly, subcategoryLabel, wireSubcategory } from '../common.ts';
import { rememberGroup } from '../last-group.ts';
import { defaultSplitValues, deriveSplitValues } from '../split-values.ts';
import { loadGroupData, loadGroups, pendingExpenseDeletes, refreshDashboard, showGroup } from '../data.ts';
import { collectSplitPayload, decimalString, drawParticipantRows, editedExpenses, fillPayerSelect, groupMemberCheckboxes, memberOptions, rejectSplitAmounts, reportSplitProblem, shareBasis, wireParticipantRows, wireSplitFields } from './split-form.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { openGroupModal } from './group.ts';
import type { ExpenseDraft, SplitExpense, SplitGroup, SplitMember, SplitPrefill } from '../types.ts';

/**
 * Die Zeilen der Leseansicht einer Ausgabe (#1265 P7): was der
 * Bearbeiten-Dialog zeigt - Betrag, Zahler, Datum, die Aufteilung samt Anteil
 * jeder Person, Notizen und Belege. Die Belege gehoeren dem Dokumente-Modul und
 * fragen dessen Recht (`attachmentLinksNode`); leere Zeilen fallen weg.
 */
export function expenseReadSections(expense: SplitExpense) {
  const method = expense.split_method || 'equal';
  const shares = (expense.splits || [])
    .map((split) => `${split.display_name || ''}: ${money(split.amount, split.currency || expense.currency)}`)
    .join('\n');
  return [
    { icon: 'banknote', label: t('splitExpenses.amount'), value: money(expense.amount, expense.currency) },
    { icon: 'user', label: t('splitExpenses.paidBy'), value: expense.payer_name || '' },
    { icon: 'calendar', label: t('splitExpenses.date'), value: expense.expense_date ? dateText(expense.expense_date) : '' },
    { icon: 'tag', label: t('splitExpenses.categoryLabel'), value: expense.budget_category ? categoryLabel(expense.budget_category) : '' },
    { icon: 'tags', label: t('budget.subcategoryLabel'), value: expense.budget_subcategory ? subcategoryLabel(expense.budget_category, expense.budget_subcategory) : '' },
    { icon: 'split', label: t('splitExpenses.splitMethod'),
      value: t(`splitExpenses.split${method.charAt(0).toUpperCase()}${method.slice(1)}`) },
    { icon: 'users', label: t('splitExpenses.participants'), value: shares, multiline: true },
    { icon: 'sticky-note', label: t('splitExpenses.notes'), value: expense.description || '', multiline: true },
    { icon: 'receipt', label: t('splitExpenses.receiptsLabel'), node: attachmentLinksNode(expense.attachments) },
  ];
}

/**
 * DER TIPP AUF EINE AUSGABE OEFFNET DAS LESEBLATT (R24, E1; Critique
 * G4-Budget-P2-4). Bis R24 ging das Bearbeiten-Formular auf, Titel fokussiert -
 * am Telefon mit Tastatur ueber dem halben Blatt -, obwohl die Frage meist
 * "wer hat was bezahlt" ist. Jetzt dieselbe Leseansicht wie Buchung, Abo,
 * Inventar: Betrag, Zahler, Datum, Kategorie, Beteiligte, Belege, und im Fuss
 * EIN Primaerknopf "Bearbeiten" (withPrimaryEdit). Bei `budget: read` und im
 * Archiv dieselbe Ansicht ohne Fuss (P1-Muster).
 */
export function openExpenseReadView(expense: SplitExpense, { editable = false } = {}) {
  const actions = editable ? withPrimaryEdit([], {
    id: 'split-read-edit',
    label: t('common.edit'),
    onClick: async ({ close }: { close?: (options?: { force?: boolean }) => Promise<unknown> } = {}) => {
      await (close ?? closeDetailView)({ force: true });
      openExpenseModal(expense);
    },
  }) : [];
  return openDetailView({
    title: expense.title,
    key: `split-expense:${expense.id}`,
    size: 'sm',
    sections: expenseReadSections(expense),
    actions,
  });
}

export function openExpenseModal(expense: SplitExpense | ExpenseDraft | null = null, prefill: SplitPrefill | null = null) {
  // Der Riegel steht VOR jeder Vorbereitung: der Anlegeweg (auch die Uebergabe
  // aus dem Budget) entfaellt, eine bestehende Ausgabe geht als Leseansicht auf.
  if (readOnly()) {
    if (expense?.id) openExpenseReadView(expense as SplitExpense);
    return;
  }
  if (!state.activeGroupId) return openGroupModal();
  // The groups and members this dialog was opened with; the page behind may load others.
  const offered = state.groups;
  let members = state.groupMembers;
  const active = offered.find((g) => g.id === state.activeGroupId);
  // Its members have to be loaded, and a stored expense has to be one of this group (#3740).
  if (!active || active.id !== loadedGroupId() || (expense?.group_id ?? active.id) !== active.id) return;
  let group = active;
  const isEdit = Boolean(expense && expense.id);
  // Eine Vorbelegung aus dem Budget (#1057) verhaelt sich wie eine NEUE Ausgabe,
  // deren Felder schon ausgefuellt sind - nicht wie eine bearbeitete.
  if (prefill && !isEdit) {
    expense = {
      title: prefill.title ?? '',
      amount: prefill.amount ?? '',
      currency: prefill.currency ?? group.default_currency,
      expense_date: prefill.date ?? null,
      // Nur eine Kategorie, die die Aufteilung kennt: die einer Einnahme faellt weg.
      ...(state.budgetCategories.some((c) => c.key === prefill.category)
        ? { budget_category: prefill.category, budget_subcategory: prefill.subcategory || null }
        : {}),
    };
  }
  // Neue Ausgaben starten mit der Standard-Aufteilung der Gruppe (#517),
  // bestehende mit ihrer eigenen gespeicherten Aufteilung.
  const method = isEdit ? (expense!.split_method || 'equal') : (group.default_split_method || 'equal');
  // `null` heisst "Standard-Aufteilung der Gruppe". Eine Vorbelegung aus dem
  // Budget nennt dagegen genau die Zustaendigen (#1057) - aber nur die, die
  // auch in DIESER Gruppe sind: eine Person, die im Haushalt zustaendig ist,
  // aber nicht zur Gruppe gehoert, kann hier nichts tragen. Bleibt davon
  // niemand uebrig, faellt es auf die Standard-Aufteilung zurueck statt auf
  // eine Ausgabe ohne Beteiligte.
  const prefilled = () => {
    const ids = prefill?.participantIds?.filter((id) => members.some((m) => Number(m.id ?? m.user_id) === Number(id))) ?? [];
    return ids.length ? ids : null;
  };
  const selectedIds = isEdit ? (expense!.splits || []).map((s) => s.user_id) : prefilled();
  // Die Uebergabe aus dem Budget nennt die Gruppe im Formular (#2592): sonst
  // landete die Ausgabe in der gerade offenen, ohne dass es jemand saehe.
  const askGroup = Boolean(prefill) && !isEdit;
  const splitValues = isEdit ? deriveSplitValues(expense as SplitExpense) : defaultSplitValues(group);
  // Der vorbelegte Tag ist „heute" und geht deshalb nach der Anzeigezone - aus
  // der Browser-Uhr gebaut trug eine neue Ausgabe abends in einer anderen Zone
  // den Nachbartag (#829, Nachlese #851).
  const today = todayKey();
  const methodOption = (value: string, label: string) => html`<option value="${value}" ?selected=${value === method}>${label}</option>`;
  const currency = expense?.currency || group.default_currency;
  /* EIN GERUEST FUER JEDES GELD (Critique R24 G4-Budget-P1-1, D1 + D8): wie
   * die Buchung beginnt die Ausgabe mit dem Betrag, die Waehrung als Wahl im
   * Suffix (amountFieldHtml) statt als eigenes Feld; dann Titel, Datum und
   * Zahler in einer Zeile, Aufteilung und Kategorie, die Beteiligten als
   * Personen-Chips. Notiz und Belege stehen hinter "Weitere Angaben" und
   * nennen sich dort; beim Bearbeiten offen, sobald eines davon einen Wert
   * hat. Bearbeiten holt am Finger keine Tastatur (initialFocus 'edit'). */
  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('splitExpenses.editExpense') : t('splitExpenses.addExpense'),
    initialFocus: isEdit ? 'edit' : 'first-field',
    mount: dialogBody(html`
      <form id="split-expense-form" class="split-form" novalidate>
        ${askGroup ? html`<label class="form-field"><span class="form-label">${t('splitExpenses.groupLabel')}</span><select class="form-input" id="split-handover-group">${offered.map((g) =>
          html`<option value="${g.id}" ?selected=${g.id === group.id}>${g.name}</option>`)}</select></label>` : nothing}
        <div class="form-field">
          <label class="form-label" for="split-amount">${t('splitExpenses.amount')}${foreign(REQUIRED_MARK)}</label>
          ${foreign(amountFieldHtml({ id: 'split-amount', name: 'amount', currency, value: expense?.amount || '', currencies: state.meta!.currencies, describedBy: 'split-amount-reason' }))}
        </div>
        <p class="form-hint form-hint--danger" id="split-amount-reason" role="status" hidden></p>
        <label class="form-field"><span class="form-label">${t('splitExpenses.titleLabel')}${foreign(REQUIRED_MARK)}</span><input class="form-input" name="title" required maxlength="200" ${fieldDefault(expense?.title || '')}></label>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.date')}</span><yuvomi-datepicker name="expense_date" type="date" value="${expense?.expense_date || today}"></yuvomi-datepicker></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.paidBy')}</span><select class="form-input" name="payer_id">${memberOptions(isEdit ? expense!.payer_id : state.user?.id)}</select></label>
        </div>
        <div class="split-form-row">
          <label class="form-field"><span class="form-label">${t('splitExpenses.splitMethod')}</span><select class="form-input" name="split_method">
            ${methodOption('equal', t('splitExpenses.splitEqual'))}
            ${methodOption('percentage', t('splitExpenses.splitPercentage'))}
            ${methodOption('exact', t('splitExpenses.splitExact'))}
            ${methodOption('shares', t('splitExpenses.splitShares'))}
          </select></label>
          <label class="form-field"><span class="form-label">${t('splitExpenses.categoryLabel')}</span><select class="form-input" name="budget_category">${categoryOptions(expense?.budget_category ?? null)}</select></label>
        </div>
        <label class="form-field" hidden><span class="form-label">${t('budget.subcategoryLabel')}</span><select class="form-input" name="budget_subcategory"></select></label>
        <div id="split-participants-mount">${groupMemberCheckboxes(selectedIds, splitValues)}</div>
        <p class="form-hint" id="split-method-hint">${t(`splitExpenses.splitHint.${method}`)}</p>
        ${advancedSectionMarkup(html`
        <label class="form-field"><span class="form-label">${t('splitExpenses.notes')}</span><textarea class="form-input" name="description" rows="3" maxlength="5000" .defaultValue=${expense?.description || ''}></textarea></label>
        ${renderDocumentAttachField({
          attachments: isEdit ? (expense!.attachments || []) : [],
          label: t('splitExpenses.receiptsLabel'),
          hint: t('splitExpenses.receiptsHint'),
          icon: 'receipt',
        })}`, {
          hint: t('splitExpenses.moreDetailsHint'),
          open: isEdit && (Boolean(expense!.description) || (expense!.attachments?.length ?? 0) > 0),
        })}
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? html`<button class="btn btn--danger-outline" type="button" id="split-delete-expense">
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
          </button>` : nothing}
          <div class="split-form__footer-actions">
            <button class="btn btn--secondary" type="button" id="split-cancel-expense">${t('common.cancel')}</button>
            <button class="btn btn--primary" type="submit" id="split-save-expense">${isEdit ? t('common.save') : t('common.add')}</button>
          </div>
        </div>
      </form>
    `),
    onSave(panel: HTMLElement) {
      // Belege (#583): landen als Dokumente im Dokumente-Modul, benannt nach der
      // Ausgabe - ein Kassenbon soll dort auffindbar bleiben.
      const receipts = bindDocumentAttachField(panel, {
        category: 'finance',
        folderKey: 'splitExpenses',
        folderName: t('documents.splitExpensesFolder'),
        documentName: (file: File) => t('splitExpenses.receiptDocumentName', {
          title: panel.querySelector<HTMLInputElement>('[name="title"]')!.value.trim() || file.name,
          group: group?.name || '',
        }),
      });
      panel.querySelector('#split-cancel-expense')?.addEventListener('click', () => closeModal());
      if (isEdit) editedExpenses.set(panel, expense as SplitExpense);
      wireSplitFields(panel, '#split-expense-form');
      wireSubcategory(panel, expense?.budget_category ?? null, expense?.budget_subcategory ?? null);
      const groupSelect = wireHandoverGroup(panel, offered, (chosen, itsMembers) => {
        group = chosen;
        members = itsMembers;
        drawParticipantRows(panel.querySelector<HTMLElement>('#split-participants-mount')!,
          groupMemberCheckboxes(prefilled(), defaultSplitValues(group), members));
      });
      panel.querySelector('#split-delete-expense')?.addEventListener('click', async () => {
        if (readOnly()) return;
        // RUECKGAENGIG STATT RUECKFRAGE (Critique R23, D6): eine Ausgabe ist
        // kein Behaelter. Sie geht sofort aus der Liste, geloescht wird erst mit
        // dem Ende der Toast-Frist - bis dahin rechnen die Salden mit ihr.
        closeModal({ force: true, context: captureModalContext() });
        const id = expense!.id!;
        pendingExpenseDeletes.add(id);
        state.expenses = state.expenses.filter((entry) => entry.id !== id);
        await collapseSplitRow(`expense-${id}`);
        splitHooks.renderAll!({ motion: true });
        refocusAfterRender();
        scheduleUndoableDelete({
          commit: async ({ keepalive }: { keepalive?: boolean } = {}) => {
            await api.delete(`/split-expenses/expenses/${id}`, { keepalive });
            pendingExpenseDeletes.delete(id);
            await refreshDashboard();
            await loadGroupData();
            splitHooks.renderAll!({ motion: true });
            refocusAfterRender();
          },
          restore: async (err?: unknown) => {
            pendingExpenseDeletes.delete(id);
            if (err) showToast(errorSentence(err), 'danger');
            await loadGroupData();
            splitHooks.renderAll!({ motion: true });
            refocusAfterRender();
          },
          message: expense!.title ? t('common.deletedNamed', { name: expense!.title }) : t('splitExpenses.expenseDeleted'),
        });
      });
      const createHeaders = idempotentHeaders();
      panel.querySelector('#split-expense-form')?.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        if (reportSplitProblem(panel)) return;
        const form = panel.querySelector<HTMLFormElement>('#split-expense-form')!;
        const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
        data.amount = decimalString(data.amount);
        const expenseCurrency = form.querySelector<HTMLSelectElement>('[name="currency"]')?.value || group.default_currency;
        if (rejectSplitAmounts(form, expenseCurrency,
          { original: isEdit ? expense!.amount : null, originalCurrency: isEdit ? expense!.currency : null,
            shareBasis: shareBasis(panel, expenseCurrency) })) return;
        const { participants, splits } = collectSplitPayload(form);
        // IDs als Zahl (#2810): Ziffern-Text nimmt der Server nur noch als Altform.
        const payload: Record<string, unknown> = { ...data, payer_id: Number(data.payer_id), participants, splits };
        // The group of this dialog, not the one the page behind may have gone to.
        const groupId = group.id;
        const dialog = captureModalContext();
        // A new expense is sent once at a time, and a failed one can be sent again (#2592).
        const save = panel.querySelector<HTMLButtonElement>('#split-save-expense')!;
        if (!isEdit) {
          if (save.disabled) return;
          save.disabled = true;
          // The upload below may take a while: the expense belongs to the group it was split in.
          if (groupSelect) groupSelect.disabled = true;
        }
        try {
          // commit() lädt wartende Dateien erst jetzt hoch: ein abgebrochenes
          // Formular hinterlässt keine verwaiste Datei im Dokumente-Modul.
          if (receipts) payload.attachment_document_ids = await receipts.commit();
          if (isEdit) {
            // Die ganze Ausgabe (#2810): jedes Pflichtfeld des Schemas steht hier
            // als eigener Schluessel, nie `undefined` (test:validate-split-backup-core
            // liest diesen Aufruf gegen `required`).
            const kept = keptConversion(expense, data.amount, expenseCurrency);
            await api.put(`/split-expenses/expenses/${expense!.id}`, {
              ...payload,
              title: data.title,
              amount: data.amount,
              description: data.description ?? null,
              currency: expenseCurrency,
              converted_amount: kept.converted_amount,
              converted_currency: kept.converted_currency,
              exchange_snapshot: kept.exchange_snapshot,
              split_method: data.split_method || 'equal',
              expense_date: data.expense_date ?? '',
            });
          } else {
            await api.post(`/split-expenses/groups/${groupId}/expenses`, payload, { headers: createHeaders([groupId, payload]) });
            rememberGroup(groupId, state.user?.id);
          }
        } catch (err) {
          if (isEdit) throw err;
          save.disabled = false;
          if (groupSelect) groupSelect.disabled = false;
          showToast(errorSentence(err), 'danger');
          return;
        }
        // Nur diesen Dialog schliessen, nicht einen, der waehrend der Anfrage
        // aufgegangen ist; den Fokus nur zurueck, wenn er es war (#1997).
        const ownDialog = dialog.isOpen();
        closeModal({ force: true, context: dialog });
        try {
          if (groupSelect) await pageToGroup(groupId, members);
          await refreshDashboard();
        } finally {
          // The page may already be on the group of the handover: its data belongs there too.
          await loadGroupData().finally(() => splitHooks.renderAll!({ motion: true }));
        }
        if (ownDialog) refocusAfterRender();
      });
    },
  });
}

/**
 * The group field of the handover from the budget (#2592): another group brings
 * its members, payer and default split. Save stays off until they are there; if
 * they cannot be loaded, the dialog stays with the group before. The page behind
 * keeps its own group until the expense is saved, so its loads and this one
 * never meet. Returns the field, or null in a dialog without one.
 */
function wireHandoverGroup(panel: HTMLElement, offered: SplitGroup[], redrawParticipants: (group: SplitGroup, members: SplitMember[]) => void) {
  const select = panel.querySelector<HTMLSelectElement>('#split-handover-group');
  let shown = select?.value ?? '';
  let request = 0;
  select?.addEventListener('change', async () => {
    const save = panel.querySelector<HTMLButtonElement>('#split-save-expense')!;
    const group = offered.find((g) => g.id === Number(select.value))!;
    const own = ++request;
    save.disabled = true;
    let members: SplitMember[];
    try {
      members = (await api.get(`/split-expenses/groups/${group.id}/members`)).data || [];
    } catch (err) {
      // A later choice counts instead, and a closed dialog has nothing to say.
      if (own !== request || !select.isConnected) return;
      showToast(errorSentence(err), 'danger');
      select.value = shown;
      save.disabled = false;
      return;
    }
    if (own !== request) return;
    shown = String(group.id);
    fillPayerSelect(panel.querySelector<HTMLSelectElement>('[name="payer_id"]')!, members, state.user?.id);
    redrawParticipants(group, members);
    const method = panel.querySelector<HTMLSelectElement>('[name="split_method"]')!;
    method.value = group.default_split_method || 'equal';
    wireParticipantRows(panel);
    method.dispatchEvent(new Event('change', { bubbles: true }));
    save.disabled = false;
  });
  return select;
}

/** The page goes to the group of a handed over expense, at once if its list has it; a search that hides it ends. */
async function pageToGroup(groupId: number, members: SplitMember[]) {
  if (showGroup(groupId, members)) return;
  Object.assign(state, { groupStatus: 'active', query: '' });
  splitState._groupSearch?.clear();
  await loadGroups();
  showGroup(groupId, members);
}
