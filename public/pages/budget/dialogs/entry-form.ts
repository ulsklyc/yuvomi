/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { api } from '/api.js';
import { openTransferDialog, transferFields, wireTransferForm } from './transfer.ts';
import { budgetToggleHtml, budgetIntervalFieldsHtml, wireBudgetIntervalFields } from '/components/budget-recurrence-fields.ts';
import { MAX_INTERVAL_COUNT } from '/shared/budget-recurrence.ts';
import { openModal as openSharedModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { html, nothing } from 'lit-html';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { amountAttrs } from '/utils/amount-attrs.ts';
import { renderDocumentAttachField, bindDocumentAttachField } from '/components/document-attach.ts';
import { isImeComposing } from '/utils/tactile.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { idempotentHeaders } from '/utils/health-meds.ts';
import { entrySplitFields, prefillSplitExpense, rememberGroup, wireEntrySplit } from '/pages/split-expenses/index.ts';
import { defaultDateInPeriod, todayKey } from '/shared/date.ts';
import { budgetPeriod } from '/shared/budget-period.ts';
import { currencySymbol, parseAmountInput } from '/utils/money.ts';
import { setAmountCurrency, amountFieldError } from '/utils/amount-field.ts';
import { attachOverlay } from '/utils/overlay-history.ts';
import { inertOutside } from '/utils/background-inert.ts';
import { closeOnBackdrop } from '/components/modal/backdrop.ts';
import { getSelectedUserIds, bindUserMultiSelect } from '/components/user-multi-select.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { state, budgetMod, budgetHooks } from '../state.ts';
import type { BudgetEntry } from '../types.ts';
import { readOnly } from '../read-only.ts';
import { expenseCategories, incomeCategories, categoryPlaceholderOption, categoryLabel, subcategoryChoice, subcategoryPlaceholderOption, getSubcategories, subcategoryLabel, VISIBILITY_LEVELS } from '../categories.ts';
import { accountCurrency } from '../accounts.ts';
import { setHtml } from '../format.ts';
import { showBudgetError, BUDGET_SAVE_FAILED } from '../refusals.ts';
import { responsiblePicker } from '../responsible.ts';
import { loadBudgetMeta, reloadMonth } from '../data.ts';
import { redrawEntries } from '../views/ledger.ts';
import { defaultLoanStart, loanFormFields, wireLoanFormFields } from './loan-form.ts';
import { recurringChoiceModal, occurrenceSeriesBody, anchorSeriesBody } from './series.ts';
import { deleteEntry } from '../entry-actions.ts';
import { optionalAttr } from '../attrs.ts';
import { saveLoanFromPanel } from './loan-save.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * Hinweis unter "Erst nach Bestaetigung buchen" (#2534): an einer Serie wartet
 * jede erzeugte Buchung, an einer Einzelbuchung (oder einem einzelnen
 * Vorkommen) nur diese.
 * @param {boolean} recurring
 */
function confirmFirstHint(recurring: boolean) {
  return t(recurring ? 'budget.confirmFirstHint' : 'budget.confirmFirstHintSingle');
}

/**
 * Vorbelegtes Datum eines neuen Eintrags. `period` ist der Zeitraum, den der
 * Aufrufer gerade ZEIGT (die Statistik: Woche, Monat oder Jahr an
 * `state.reportAnchor`); fehlt er, gilt der Monat der Buchungsliste. Die
 * Statistik blaettert ohne `state.month` zu bewegen - ohne den Zeitraum
 * landete ein Eintrag aus dem leeren Maerz im laufenden Monat (#1775).
 */
export function newEntryDefaultDate(period: { from: string; to: string } | null, month: string, today: string, startDay = 1) {
  const shown = budgetPeriod(month, startDay);
  const { from, to } = period?.from ? period : { from: shown.from, to: shown.end };
  return defaultDateInPeriod(from, to, today);
}

export function openBudgetModal({ mode, entry = null, initialType = '', period = null }: { mode: string; entry?: BudgetEntry | null; initialType?: string; period?: { from: string; to: string } | null }) {
  // DIE DRITTE LINIE, wie an jedem Einstieg in einen Schreibweg dieser Seite:
  // ein Aufruf, der gar nicht ueber einen Knopf kommt (FAB, Leerzustand, eine
  // Darlehensrate, ein Aufrufer von morgen), endet hier. An diesem Dialog
  // schreibt jedes Feld - es gibt keine Teilmenge, die bei `read` bliebe.
  // Eine BESTEHENDE Buchung geht deshalb als Leseansicht auf (P1-Muster),
  // der Anlegeweg entfaellt ganz.
  if (readOnly()) {
    if (mode === 'edit' && entry) budgetHooks.openEntryReadView!(entry);
    return;
  }
  if (entry?.transfer_entry_id) { openBudgetTransfer(entry); return; }
  const isEdit = mode === 'edit';
  const today  = todayKey();
  // Ein neuer Eintrag gehört in den Monat, den der Nutzer gerade ansieht. Sonst
  // legt „+" beim Blättern in den März stillschweigend einen Juli-Eintrag an,
  // der sofort aus der Liste verschwindet. Im laufenden Monat bleibt es heute.
  // Dieselbe Regel trägt der Kalender über seine vier Ansichten; sie steht
  // deshalb in utils/date.js und nicht zweimal hier und dort.
  const defaultDate = newEntryDefaultDate(period, state.month, today, state.budgetMonthStart);

  const isExpense  = isEdit ? entry!.amount < 0 : true;
  // Rate eines Darlehens (#638/#859): Ob sie Einnahme oder Ausgabe ist, entscheidet
  // die Richtung des Darlehens, nicht dieser Dialog. Der Umschalter bleibt sichtbar,
  // damit die Zuordnung ablesbar ist, nimmt hier aber keine Eingabe entgegen - der
  // Server bucht ohnehin nach der Richtung und würde eine Umkehr still zurückdrehen.
  const isLoanPayment = isEdit && (entry!.loan_payment_id != null || entry!.loan_id != null);
  const canTransfer = (state.accounts ?? []).filter(account => !account.archived).length >= 2;
  const initialTypeId = !isEdit && (initialType === 'loan' || initialType === 'transfer' && canTransfer) ? initialType : (isExpense ? 'expense' : 'income');
  // Bei virtuellen Serien hält amount nur den Monatsanteil; im Formular den eingegebenen Periodenbetrag zeigen.
  const editAmount = isEdit && entry!.recurrence_virtual && entry!.recurrence_full_amount != null
    ? entry!.recurrence_full_amount
    : (isEdit ? entry!.amount : 0);
  // Den gespeicherten Betrag unverändert zeigen. Ein toFixed() auf die
  // Nachkommastellen der Währung schrieb hier einen Finanzwert still um: ein
  // in EUR erfasstes 12,50 wurde unter JPY zu "13", und das nächste Speichern
  // hätte den Betrag dauerhaft auf den gerundeten Wert gesetzt. amountToInput
  // (in amountInputAttrs) fuellt nur mit Nullen auf ("200" -> "200,00") und
  // rundet nie; einen Bestandswert neben dem Raster laesst das Speichern
  // unangetastet durch (amountFieldError mit `original`).
  const absAmount  = isEdit ? String(Math.abs(editAmount)) : '';
  // Der Betrag steht in der Waehrung des gewaehlten Kontos (#2302); die
  // Einheit am Feld wechselt mit der Kontowahl (bindEntryAccountCurrency).
  const entryCurrency = accountCurrency(isEdit ? entry!.account_id : null);
  const curInterval = isEdit && entry!.recurrence_interval ? entry!.recurrence_interval : 'monthly';
  // „Alle N" (#636). Bestandsserien tragen 1, solange niemand etwas anderes wählt.
  const curCount = Math.min(MAX_INTERVAL_COUNT, Math.max(1, Number(isEdit && entry!.recurrence_interval_count) || 1));
  const curEndDate = (isEdit && entry!.series_end_date) || '';

  // KEINE VORBELEGTE KATEGORIE (Re-Critique 2026-09-27, A5 P2-4). Die erste
  // Kategorie stand vorgewaehlt - "Wohnen / Zuhause" mit "Miete / Kreditrate":
  // wer nur Betrag und "REWE" tippte, buchte still Miete. Neu steht die Auswahl
  // auf einem leeren Platzhalter, und Speichern verlangt eine Wahl. Beim
  // Bearbeiten bleibt die Kategorie des Bestands gewaehlt.
  const initialCats = isExpense ? expenseCategories() : incomeCategories();
  // Eine Bestandskategorie, die es nicht mehr gibt, faellt ebenfalls auf den
  // Platzhalter - sonst waehlte der Browser still die erste Option.
  const initialCategory = isEdit && initialCats.some((c: any) => c.key === entry!.category) ? entry!.category : '';
  const catOpts = html`${categoryPlaceholderOption(!initialCategory)}${initialCats.map((c: any) =>
    html`<option value="${c.key}" ?selected=${initialCategory === c.key}>${categoryLabel(c)}</option>`
  )}`;
  const initialSub = subcategoryChoice(initialCategory, isEdit ? entry!.subcategory as string : '');
  const subcatOpts = html`${initialSub.placeholder ? subcategoryPlaceholderOption(!initialSub.value) : nothing}${getSubcategories(initialCategory).map((s: any) =>
      html`<option value="${s.key}" ?selected=${initialSub.value === s.key}>${subcategoryLabel(s)}</option>`
    )}`;

  const hasAccounts = (state.accounts?.length ?? 0) > 0;
  const accountOpts = html`<option value="">${t('budget.noAccount')}</option>${(state.accounts ?? []).map((a) =>
    html`<option value="${a.id}" ?selected=${isEdit && entry!.account_id === a.id}>${a.name}</option>`
  )}`;
  // DAS KONTO STEHT VORNE, SOBALD ES KONTEN GIBT (Critique R21, a4). Hinter
  // „Weitere Angaben" klappte es am Telefon unter den Fuss, und wer Konten
  // fuehrt, bucht jede Ausgabe auf eines - selten ist es dann nicht mehr. Ohne
  // Konten gibt es das Feld gar nicht.
  const accountField = hasAccounts ? html`
        <div class="form-group">
          <label class="form-label" for="bm-account">${t('budget.accountLabel')}</label>
          <select class="form-input" id="bm-account">${accountOpts}</select>
        </div>` : nothing;

  /* DER SERIENBLOCK ALS LISTE (#2411): jedes Feld der Wiederholung ist ein
   * Eintrag. Ein weiteres Feld (etwa ein Enddatum der Serie) kommt als
   * weiterer Eintrag dazu, ohne den Dialog umzubauen; das Speichern liest die
   * Felder ueber ihre ids. */
  const recurrenceFields: Markup[] = [
    html`${foreign(budgetIntervalFieldsHtml('bm', curInterval, curCount))}`,
    html`
      <div class="form-group">
        <label class="form-label" for="bm-end-date">${t('budget.seriesEndDateLabel')}</label>
        <yuvomi-datepicker type="date" id="bm-end-date" value="${curEndDate}"></yuvomi-datepicker>
      </div>`,
    html`${foreign(formSwitchRowHtml({
      label: t('budget.virtualBudgetLabel'), checked: Boolean(isEdit && entry!.recurrence_virtual),
      hint: t('budget.virtualBudgetHint'), hintId: 'bm-virtual-hint', attrs: { id: 'bm-virtual' },
    }))}`,
  ];

  const content = html`
    ${/* BUCHUNGSTYP ALS KANON-SEGMENT (Re-Critique 2026-09-27, A5 P1-1). Drei
        * Knoepfe ohne Rolle und ohne Zustand, das Vorzeichen stand nur in der
        * Farbe einer roten Vollflaeche - fuer Screenreader unsichtbar, fuer
        * alle anderen ein Alarm. Jetzt `.segmented` mit radiogroup, der Zustand
        * steht in aria-checked und als Pille im Well (Form, nicht Farbe);
        * Pfeiltasten, Roving-Tabindex und die gleitende Kapsel kommen aus den
        * geteilten Bausteinen (onSave: wireTablist + attachSegmentIndicator). */ nothing}
    <div class="segmented budget-type-toggle" role="radiogroup" aria-label="${t('budget.typeGroupLabel')}">
      ${[
        ['expense', 'budget.typeExpense'],
        ['income', 'budget.typeIncome'],
        ...(isEdit ? [] : [['loan', 'budget.typeLoan'], ...(canTransfer ? [['transfer', 'budget.typeTransfer']] : [])]),
      ].map(([id, key]) => {
        const on = id === initialTypeId;
        return html`<button class="segmented__item${on ? ' is-active' : ''}" id="type-${id}" type="button" role="radio"
              data-tab-id="${id}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}" ?disabled=${isLoanPayment}>${t(key)}</button>`;
      })}
    </div>
    ${isLoanPayment ? html`<p class="budget-type-locked-hint">${t('budget.loanPaymentTypeLocked')}</p>` : nothing}

    ${/* REIHENFOLGE NACH HAEUFIGKEIT (Critique 2026-09-25). Zehn Felder
        * standen sofort offen, 36 % unter dem Falz, und der Fokus begann beim
        * Titel. Eine Buchung beginnt mit dem Betrag - er steht zuerst, gross
        * und mit Ziffern gleicher Breite, und bekommt den Erstfokus (das erste
        * Feld des Dialogs, components/modal/). Dann Titel, Kategorie, Datum
        * und - wo es Konten gibt - das Konto (R21). Was selten gesetzt wird
        * (Sichtbarkeit, Zustaendige, Serie, Belege), steht hinter „Weitere
        * Angaben" - beim Bearbeiten offen, sobald eines davon einen Wert traegt. */ nothing}
    <div class="form-group js-entry-field">
      <label class="form-label" for="bm-amount">${t('budget.amountLabel')}${foreign(REQUIRED_MARK)}</label>
      ${/* DIE WAEHRUNG STEHT AM BETRAG (R22, D9): "200,00" ohne Einheit
           war die einzige Zahl des Moduls ohne Waehrung. Sie steht als Suffix
           im Feld, in Sekundaerfarbe; die Ziffern tragen das Gewicht. */ nothing}
      <div class="budget-amount-field">
        <input class="form-input budget-amount-input" id="bm-amount" name="amount" ${amountAttrs(entryCurrency, absAmount)}
               aria-describedby="bm-amount-unit" required>
        <span class="budget-amount-field__unit" id="bm-amount-unit">${currencySymbol(entryCurrency)}</span>
      </div>
    </div>

    <div class="form-group js-entry-field">
      <label class="form-label" for="bm-title">${t('budget.titleLabel')}</label>
      <input type="text" class="form-input" id="bm-title"
             placeholder="${t('budget.titlePlaceholder')}" ${fieldDefault(isEdit ? entry!.title : '')}>
    </div>

    <div class="form-group js-entry-field">
      <div class="budget-field-header">
        <label class="form-label" for="bm-category">${t('budget.categoryLabel')}${foreign(REQUIRED_MARK)}</label>
        <button class="btn btn--secondary budget-inline-add" type="button" id="bm-add-category">${t('budget.addCategory')}</button>
      </div>
      <select class="form-input" id="bm-category" required aria-required="true">${catOpts}</select>
    </div>

    <div class="form-group js-entry-field" id="bm-subcategory-group" ?hidden=${!initialCategory}>
      <div class="budget-field-header">
        <label class="form-label" for="bm-subcategory">${t('budget.subcategoryLabel')}<span class="required-marker" aria-hidden="true" ?hidden=${!initialSub.required}> *</span></label>
        <button class="btn btn--secondary budget-inline-add" type="button" id="bm-add-subcategory">${t('budget.addSubcategory')}</button>
      </div>
      <select class="form-input" id="bm-subcategory" ?required=${initialSub.required} ${optionalAttr('aria-required', initialSub.required ? 'true' : '')}>${subcatOpts}</select>
    </div>

    ${/* DATUM UND KONTO TEILEN EINE ZEILE (R22, D9): untereinander lag das
         Konto am Telefon unter dem Fuss (390x844: Feld bei y 798, Fuss bei
         758), obwohl es seit R21 vorne steht, weil fast jede Buchung eines
         traegt. Zwei kurze Felder, eine Zeile; ohne Konten nimmt das Datum
         sie allein. */ nothing}
    <div class="budget-entry-pair js-entry-field">
      <div class="form-group">
        <label class="form-label" for="bm-date">${t('budget.dateLabel')}${foreign(REQUIRED_MARK)}</label>
        <yuvomi-datepicker type="date" id="bm-date"
               value="${isEdit ? entry!.date : defaultDate}" required></yuvomi-datepicker>
      </div>
      ${accountField}
    </div>

    ${isEdit ? nothing : entrySplitFields()}

    <div class="js-entry-field">
      ${advancedSectionMarkup(html`
        ${state.budgetMode === 'personal' ? html`
        <div class="form-group">
          <label class="form-label" for="bm-visibility">${t('budget.visibilityLabel')}</label>
          <select class="form-input" id="bm-visibility">
            ${VISIBILITY_LEVELS.map((level) => html`
              <option value="${level}" ?selected=${(isEdit ? entry!.visibility : 'shared') === level}>
                ${t(`budget.visibility_${level}`)}
              </option>`)}
          </select>
          <p class="form-hint" id="bm-visibility-hint">${t(`budget.visibilityHint_${isEdit ? entry!.visibility : 'shared'}`)}</p>
        </div>` : nothing}
        ${/* ZUSTAENDIG (#1057) - ein Etikett, das kein Geld bewegt.
            *
            * Steht bewusst NEBEN der Sichtbarkeit und nicht in ihr: `owner_id` ist
            * die Datenschutz-Achse und liegt fest, die Zustaendigkeit ist die
            * zweite Achse und darf wechseln. Wer die Wasserrechnung uebernimmt,
            * bekommt damit keine private Buchung und schuldet auch nichts - das
            * Abrechnen bleibt in den geteilten Ausgaben.
            *
            * Verschwindet im Solo-Haushalt: eine Zustaendigkeitsfrage mit genau
            * einer moeglichen Antwort ist ein Formularfeld ohne Frage (dieselbe
            * Regel wie in utils/household.ts). */ nothing}
        ${responsiblePicker({ members: state.members, entry, isEdit })}

        ${/* Ein erzeugtes Vorkommen traegt den Rhythmus seiner Serie NICHT
            * (#1546): is_recurring ist 0, Intervall und Schalter sind
            * Spalten-Defaults. Hier vorbelegt stuende "nicht wiederkehrend,
            * monatlich" - und genau das ging mit "alle kuenftigen" an die Serie
            * und beendete sie. Der Rhythmus wird an der ersten Buchung geaendert;
            * am Vorkommen bleibt das Feld weg (im DOM, versteckt, weil der
            * Speichern-Pfad es liest). */ nothing}
        ${/* ERST NACH BESTAETIGUNG (#637, #2534) steht hinter "Weitere Angaben",
            * nicht im Hauptbereich: die meisten Buchungen brauchen ihn nicht, und
            * im Hauptbereich schob er bei 375x812 den Riegel unter den Fuss
            * (Impeccable-Entscheidung zu #2986). Eigene Zeile VOR "Wiederkehrend"
            * und ausserhalb des Serienblocks, weil er auch fuer Einzelbuchungen
            * gilt; der Hinweis folgt dem Schalter "Wiederkehrend" (Einzelbuchung:
            * diese Buchung wartet, Serie: jede erzeugte Buchung wartet). */ nothing}
        <div class="form-group" ?hidden=${isLoanPayment}>
          ${foreign(formSwitchRowHtml({
            label: t('budget.confirmFirstLabel'),
            checked: Boolean(isEdit && (/** @type {any} */ (entry!).is_recurring ? /** @type {any} */ (entry!).recurrence_confirm : /** @type {any} */ (entry)?.is_pending)),
            disabled: isLoanPayment,
            hint: confirmFirstHint(Boolean(isEdit && /** @type {any} */ (entry)?.is_recurring)),
            hintId: 'bm-confirm-first-hint',
            attrs: { id: 'bm-confirm-first' },
          }))}
        </div>

        <div class="form-group" ?hidden=${Boolean(isEdit && entry!.recurrence_parent_id)}>
          ${foreign(budgetToggleHtml('bm-recurring', 'budget.recurringLabel', { checked: Boolean(isEdit && entry!.is_recurring) }))}
        </div>

        <div class="form-group" id="bm-recurrence-options" ?hidden=${!(isEdit && entry!.is_recurring)}>
          ${recurrenceFields}
        </div>

        ${renderDocumentAttachField({
          attachments: isEdit ? (entry!.attachments || []) : [],
          label: t('budget.receiptsLabel'),
          hint: t('budget.receiptsHint'),
          icon: 'receipt',
        })}`,
        {
          hint: t('budget.entryMoreDetailsHint'),
          // Beim Bearbeiten offen, sobald eine der Angaben gesetzt ist - ein
          // gesetzter Wert hinter einem geschlossenen Riegel waere unsichtbar.
          open: isEdit && (entry!.is_recurring
            || (/** @type {any} */ (entry)?.is_pending && !isLoanPayment)
            || (entry!.attachments?.length ?? 0) > 0
            || (entry!.responsible_users?.length ?? 0) > 0
            || (state.budgetMode === 'personal' && (entry!.visibility ?? 'shared') !== 'shared')) as any,
        })}
    </div>

    <div id="bm-transfer-fields" hidden>${isEdit ? nothing : transferFields(transferDialogOptions())}</div>

    <div id="bm-loan-fields" hidden>
      ${loanFormFields(null, { startMonth: defaultLoanStart(defaultDate) })}
    </div>

    <div class="modal-panel__footer modal-panel__footer--plain">
      ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="bm-delete" aria-label="${t('budget.deleteLabel', { title: entry!.title })}">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
      </button>` : html`<div></div>`}
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="bm-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="bm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  /* DER TIPP AUF EINE BUCHUNG HOLT AM FINGER KEINE TASTATUR (R22, D10). Er
   * oeffnet das Bearbeiten wie bisher, aber wer eine Buchung antippt, will sie
   * meist erst ansehen - der Erstfokus im Betrag fuhr die Tastatur hoch und
   * verdeckte 40 % des Blatts (Critique 2026-10-22, a4). Seit R23 (D13) ist
   * das die geteilte Regel `initialFocus: 'edit'` in modal.js
   * (resolveInitialFocus) statt eines Eigenbaus hier. Anlegen behaelt den
   * Betrag: dort ist Tippen die Absicht. */

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('budget.editEntry') : t('budget.newEntry'),
    mount: (body: HTMLElement) => draw(body, content),
    // Dieselbe Breite wie die anderen Formulardialoge (Kalender, Kontakte):
    // 400px liessen Kategorie und Unterkategorie nicht nebeneinander stehen.
    size: 'md',
    initialFocus: isEdit ? 'edit' : 'first-field',
    onSave(panel) {
      let currentType = initialTypeId;
      const saveTransfer = isEdit ? null : wireTransferForm(panel, transferDialogOptions() as any);

      // Checkbox-Logik des Zustaendigen-Pickers (#1057): "Niemand" schliesst die
      // uebrigen aus und umgekehrt. Ohne diese Bindung waeren beide gleichzeitig
      // anwaehlbar.
      bindUserMultiSelect(panel, 'bm-responsible');

      // Uebergabe an die geteilten Ausgaben (#1057). Der Dialog schliesst, der
      // Tab wechselt, und dort oeffnet sich die neue Ausgabe mit Titel, Betrag
      // und den Zustaendigen als Beteiligten - zu bestaetigen ist sie dort.
      panel.querySelector('#bm-to-split')?.addEventListener('click', async () => {
        prefillSplitExpense({
          title: entry!.title,
          amount: Math.abs(entry!.amount),
          date: entry!.date,
          currency: accountCurrency(entry!.account_id),
          participantIds: (entry!.responsible_users ?? []).map((u: any) => u.id),
          category: entry!.category,
          subcategory: entry!.subcategory as string,
        });
        await closeModal({ force: true });
        state.activeTab = 'split-expenses';
        budgetMod._tablist?.setActive?.('split-expenses');
        budgetHooks.renderBody!();
      });

      // DER DIALOG SPRINGT BEIM TYPWECHSEL NICHT (Critique R24
      // G4-Budget-P2-1): Ausgabe -> Umbuchung liess ihn um 220px wachsen, die
      // Oberkante sprang von y134 auf y24. Die Hoehe, die er einmal hatte,
      // bleibt sein Mindestmass; ein kuerzerer Typ laesst unten Luft statt
      // die Felder unter dem Finger zu verschieben.
      const entrySplit = isEdit ? null : wireEntrySplit(panel, {
        userId: budgetMod._user?.id,
        applies: () => currentType === 'expense' && !panel.querySelector('#bm-recurring').checked && !panel.querySelector('#bm-confirm-first').checked,
        currency: () => entryDialogCurrency(panel),
      });
      for (const id of ['#bm-recurring', '#bm-confirm-first', '#bm-account']) {
        panel.querySelector(id)?.addEventListener('change', () => entrySplit?.sync());
      }

      const holdHeight = () => {
        const sheet = panel.closest?.('.modal-panel') ?? panel;
        const height = sheet.getBoundingClientRect?.().height ?? 0;
        const held = parseFloat(sheet.style?.minBlockSize) || 0;
        if (height > held && sheet.style) sheet.style.minBlockSize = `${Math.round(height)}px`;
      };
      const setType = (type: string) => {
        if (type !== currentType) holdHeight();
        currentType = type;
        // Den Zustand der Leiste (is-active, aria-checked, tabindex) malt
        // wireTablist - hier nur, was am Typ haengt.
        panel.querySelectorAll('.js-entry-field').forEach((el: HTMLElement) => { el.hidden = type === 'loan' || type === 'transfer'; });
        panel.querySelector('#bm-loan-fields').hidden = type !== 'loan';
        panel.querySelector('#bm-transfer-fields').hidden = type !== 'transfer';
        // Wiederkehrungs-Optionen nur zeigen, wenn "Wiederkehrend" aktiv ist.
        if (type !== 'loan') {
          panel.querySelector('#bm-recurrence-options').hidden = !panel.querySelector('#bm-recurring').checked;
        }
        panel.querySelector('#bm-save').textContent = type === 'loan'
          ? t('common.add')
          : (isEdit ? t('common.save') : t('common.add'));
        if (type !== 'loan') updateCategoryOptions();
        entrySplit?.sync();
      };

      const updateCategoryOptions = (preferredCategory = '') => {
        const cats = currentType === 'income' ? incomeCategories() : expenseCategories();
        const catSelect = panel.querySelector('#bm-category');
        const currentValue = preferredCategory || catSelect.value;

        // Der Platzhalter bleibt die erste Option: passt die bisherige Wahl
        // nicht zum neuen Typ (Ausgabe -> Einnahme), steht die Auswahl wieder
        // leer, statt still auf die erste Kategorie des anderen Typs zu fallen.
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.disabled = true;
        placeholder.textContent = t('budget.categoryPlaceholder');
        const options = cats.map((c: any) => {
          const opt = document.createElement('option');
          opt.value = c.key;
          opt.textContent = categoryLabel(c);
          opt.selected = currentValue === c.key;
          return opt;
        });
        catSelect.replaceChildren(placeholder, ...options);
        if (!cats.some((c: any) => c.key === currentValue)) catSelect.value = '';
        updateSubcategoryOptions();
      };

      const updateSubcategoryOptions = (preferredSubcategory = '') => {
        const catSelect = panel.querySelector('#bm-category');
        const subcatGroup = panel.querySelector('#bm-subcategory-group');
        const subcatSelect = panel.querySelector('#bm-subcategory');
        const subcategories = getSubcategories(catSelect.value);
        const choice = subcategoryChoice(catSelect.value, preferredSubcategory || subcatSelect.value);

        // Ohne Kategorie gibt es keine Unterkategorie zu waehlen.
        subcatGroup.hidden = !catSelect.value;
        const options = subcategories.map((s: any) => {
          const opt = document.createElement('option');
          opt.value = s.key;
          opt.textContent = subcategoryLabel(s);
          return opt;
        });
        if (choice.placeholder) {
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.disabled = true;
          placeholder.textContent = t('budget.subcategoryPlaceholder');
          options.unshift(placeholder);
        }
        subcatSelect.replaceChildren(...options);
        subcatSelect.value = choice.value;
        subcatSelect.required = choice.required;
        if (choice.required) subcatSelect.setAttribute('aria-required', 'true');
        else subcatSelect.removeAttribute('aria-required');
        subcatGroup.querySelector('.required-marker').hidden = !choice.required;
      };

      const addCategory = async () => {
        if (readOnly()) return;
        const name = await requestNameInPanel(panel, {
          title: t('budget.newCategoryTitle'),
          label: t('budget.newCategoryPrompt'),
          placeholder: t('budget.newCategoryPlaceholder'),
        });
        if (!name?.trim()) return;
        try {
          const res = await api.post('/budget/categories', { name: name.trim(), type: currentType });
          await reloadAfterSave(() => loadBudgetMeta());
          updateCategoryOptions(res.data.key);
          showToast(t('budget.categoryAddedToast'), 'success');
        } catch (err) {
          showBudgetError(err, { fallback: BUDGET_SAVE_FAILED });
        }
      };

      const addSubcategory = async () => {
        if (readOnly()) return;
        const category = panel.querySelector('#bm-category').value;
        if (!category) return;
        const name = await requestNameInPanel(panel, {
          title: t('budget.newSubcategoryTitle'),
          label: t('budget.newSubcategoryPrompt'),
          placeholder: t('budget.newSubcategoryPlaceholder'),
        });
        if (!name?.trim()) return;
        try {
          const res = await api.post(`/budget/categories/${encodeURIComponent(category)}/subcategories`, { name: name.trim() });
          await reloadAfterSave(() => loadBudgetMeta());
          updateSubcategoryOptions(res.data.key);
          showToast(t('budget.subcategoryAddedToast'), 'success');
        } catch (err) {
          showBudgetError(err, { fallback: BUDGET_SAVE_FAILED });
        }
      };

      // Dieselbe Verhaltensschicht wie der Darlehens-Statusfilter: Klick,
      // Pfeiltasten/Home/End, Roving-Tabindex und aria-checked im select-Modus;
      // die Kapsel gleitet mit (Kanon, Runde 7 D8). Eine gesperrte Rate
      // (disabled) nimmt weder Klick noch Fokus an.
      wireTablist(panel.querySelector('.budget-type-toggle'), {
        activeId: currentType,
        activeClass: 'is-active',
        mode: 'select',
        onChange: (id) => setType(id),
      });
      attachSegmentIndicator(panel.querySelector('.budget-type-toggle'));
      wireLoanFormFields(panel, { newOn: defaultDate });
      // Belege (#583): landen als Dokumente im Dokumente-Modul, deshalb die
      // Finanz-Kategorie und ein eigener Ordner - ein Kassenbon soll dort
      // auffindbar sein, nicht namenlos zwischen den Verträgen liegen.
      const receipts = bindDocumentAttachField(panel, {
        category: 'finance',
        folderKey: 'budget',
        folderName: t('documents.budgetFolder'),
        documentName: (file: any) => t('budget.receiptDocumentName', {
          title: panel.querySelector('#bm-title').value.trim() || file.name,
          date: dateText(panel.querySelector('#bm-date').value, { year: true }),
        }),
      });
      panel.querySelector('#bm-category').addEventListener('change', () => updateSubcategoryOptions());
      bindEntryAccountCurrency(panel);
      panel.querySelector('#bm-recurring').addEventListener('change', (e: any) => {
        panel.querySelector('#bm-recurrence-options').hidden = !e.target.checked;
        panel.querySelector('#bm-confirm-first-hint').textContent = confirmFirstHint(e.target.checked);
        // Ein Schalter, zwei Felder: bei einer Serie recurrence_confirm, bei
        // einer Einzelbuchung is_pending. Beim Bearbeiten zeigt er nach dem
        // Wechsel den gespeicherten Stand des NEUEN Modus. Sonst schickte das
        // Ende einer bestaetigungspflichtigen Serie den Haken als is_pending: 1,
        // und ihre schon gebuchte erste Zahlung fiele aus allen Summen (#2534).
        if (isEdit) {
          const stored = /** @type {any} */ (entry);
          panel.querySelector('#bm-confirm-first').checked = Boolean(
            e.target.checked ? stored?.is_recurring && stored?.recurrence_confirm : stored?.is_pending);
        }
      });

      /* Der Hilfetext gehoert zur gewaehlten Stufe, nicht zum Feld: die drei
       * Stufen unterscheiden sich in einer Feinheit ("zaehlt mit, zeigt aber
       * nichts"), die ein einziger Satz unter dem Feld nicht fuer alle drei
       * gleichzeitig sagen kann (#659). */
      const visibilitySel = panel.querySelector('#bm-visibility');
      if (visibilitySel) {
        visibilitySel.addEventListener('change', () => {
          panel.querySelector('#bm-visibility-hint').textContent =
            t(`budget.visibilityHint_${visibilitySel.value}`);
        });
      }

      // „Alle 2 Wochen" muss beim Umschalten mitwandern (#636): das Wort hinter
      // der Zahl gehört zur Einheit, nicht zum Feld.
      wireBudgetIntervalFields(panel, 'bm');
      panel.querySelector('#bm-add-category').addEventListener('click', addCategory);
      panel.querySelector('#bm-add-subcategory').addEventListener('click', addSubcategory);
      panel.querySelector('#bm-cancel').addEventListener('click', closeModal);

      panel.querySelector('#bm-delete')?.addEventListener('click', async () => {
        closeModal({ force: true });
        await deleteEntry(entry!.id);
        refocusAfterRender();
      });

      // A second tap after a lost answer creates nothing twice (#2592).
      const createHeaders = idempotentHeaders();

      panel.querySelector('#bm-save').addEventListener('click', async () => {
        // Der Riegel am ANDEREN Ende: ein Rechtewechsel erreicht auch einen
        // offenen Dialog, und das Speichern ueberspringt dann den Schreibvorgang,
        // statt ihn in ein 403 laufen zu lassen.
        if (readOnly()) return;
        const saveBtn    = panel.querySelector('#bm-save');
        if (currentType === 'transfer') {
          await saveTransfer!(saveBtn);
          return;
        }
        if (currentType === 'loan') {
          await saveLoanFromPanel(panel, saveBtn, { closeAfterSave: true });
          return;
        }

        const title      = panel.querySelector('#bm-title').value.trim();
        const absVal     = parseAmountInput(panel.querySelector('#bm-amount').value)!;
        const category   = panel.querySelector('#bm-category').value;
        const subcategory = panel.querySelector('#bm-subcategory').value;
        const date       = panel.querySelector('#bm-date').value;
        const recurring  = panel.querySelector('#bm-recurring').checked ? 1 : 0;
        const interval   = panel.querySelector('#bm-interval').value;
        const intervalN  = Math.min(MAX_INTERVAL_COUNT, Math.max(1, parseInt(panel.querySelector('#bm-interval-count').value, 10) || 1));
        const endDate    = panel.querySelector('#bm-end-date')?.value || null;
        const virtual    = recurring && panel.querySelector('#bm-virtual').checked ? 1 : 0;
        const confirmChecked = !isLoanPayment && panel.querySelector('#bm-confirm-first').checked ? 1 : 0;
        const confirmFirst = recurring ? confirmChecked : 0;
        const isPending    = !recurring ? confirmChecked : 0;
        const accountSel = panel.querySelector('#bm-account');
        // Konto-Feld erscheint nur, wenn Konten existieren. Fehlt es, bleibt die
        // Zuordnung beim Bearbeiten unverändert (account_id nicht mitsenden).
        const accountId  = accountSel ? (accountSel.value === '' ? null : parseInt(accountSel.value, 10)) : undefined;

        // Alle Felder auf einmal (Critique R19): bis hierher brach die Pruefung
        // beim ersten Fehler ab, in der Reihenfolge Titel -> Betrag -> Kategorie,
        // obwohl der Betrag oben steht. Der Fokus geht aufs erste Feld im Bild.
        if (reportFieldErrors(entryFormErrors(panel, {
          title, category, subcategory, date, original: isEdit ? Math.abs(editAmount) : null,
          // Ein unveraendertes Ende nicht pruefen: das Datum hier ist das der
          // Buchung, nicht der Starttag der Serie, und den kennt nur der Server
          // (#1742). Eine einzeln korrigierte erste Buchung darf dahinter liegen.
          end: recurring ? { date: endDate, inOrder: isEdit && (endDate ?? '') === curEndDate } : null,
        }))) return;

        const split = entrySplit?.payload() ?? null;
        if (split === false) return;

        const amount = currentType === 'expense' ? -absVal : absVal;

        // Der Dialog, aus dem gespeichert wird: nur ihn duerfen die Wege unten
        // schliessen, nicht einen, der waehrend der Anfrage offen ist (#1997).
        const modalContext = captureModalContext();
        saveBtn.disabled    = true;
        saveBtn.textContent = '…';

        try {
          // Leerer Titel: der Dialog sendet die angezeigte Bezeichnung der
          // gewaehlten Unterkategorie oder Kategorie (#2403). Beim Bearbeiten
          // bleibt der gespeicherte Titel, wenn das Feld geleert wird (der
          // Server laesst ihn dann unveraendert per COALESCE).
          const titleToSend = title || (!isEdit && (() => {
            const subSel = panel.querySelector('#bm-subcategory');
            const catSel = panel.querySelector('#bm-category');
            return (subSel?.value && subSel.selectedOptions[0]?.textContent.trim())
                || (catSel?.value && catSel.selectedOptions[0]?.textContent.trim())
                || '';
          })()) || title;
          const body: Record<string, any> = {
            title: titleToSend, amount, category, subcategory, date,
            is_recurring: recurring,
            recurrence_interval: interval,
            recurrence_interval_count: intervalN,
            recurrence_virtual: virtual,
            recurrence_confirm: confirmFirst,
            ...(recurring ? { end_date: endDate } : {}),
            is_pending: isPending,
          };
          if (accountId !== undefined) body.account_id = accountId;
          // Zustaendige (#1057): nur mitsenden, wenn der Picker ueberhaupt da
          // ist. Im Solo-Haushalt fehlt er, und ein leeres Array wuerde dort
          // beim Bearbeiten die vorhandene Zuordnung abraeumen.
          if (panel.querySelector('[data-ms-name="bm-responsible"]')) {
            body.responsible_user_ids = getSelectedUserIds(panel, 'bm-responsible');
          }
          // Sichtbarkeit nur im personal-Modus mitsenden (#476/#505, #659).
          const visibilityEl = panel.querySelector('#bm-visibility');
          if (visibilityEl && VISIBILITY_LEVELS.includes(visibilityEl.value)) {
            body.visibility = visibilityEl.value;
          }
          // Belege erst hier hochladen, und nur für die Anfragen, die sie auch
          // verarbeiten (#583). Bricht der Nutzer vorher ab, bleibt keine
          // verwaiste Datei im Dokumente-Modul zurück.
          const withReceipts = async () => {
            if (receipts) body.attachment_document_ids = await receipts.commit();
            return body;
          };
          if (split) body.split = split;
          if (mode === 'create') {
            const payload = await withReceipts();
            const res = await api.post('/budget', payload, { headers: createHeaders(payload) });
            if (split) rememberGroup(split.group_id, budgetMod._user?.id);
            state.entries.unshift(res.data);
            await reloadAfterSave(() => reloadMonth());
            closeModal({ force: true, context: modalContext });
            redrawEntries();
            showToast(t(split ? 'budget.addedSplitToast' : 'budget.addedToast'), 'success');
          } else if (entry!.recurrence_parent_id || (entry!.is_recurring && recurring)) {
            // Buchung einer Serie - eine Instanz ODER die erste Buchung selbst:
            // Nutzer fragen, ob nur diese oder alle zukünftigen. Seit #1035 ist
            // die erste Buchung eine gewöhnliche Buchung neben einer eigenen
            // Serien-Definition; ohne die Frage wäre ihre Korrektur nur noch
            // eine Einzeländerung, und die Serie ließe sich von hier aus nicht
            // mehr ändern.
            //
            // AUSNAHME: "wiederkehrend" an der ersten Buchung abgewählt. Das ist
            // kein Umfang, sondern das Ende der Serie, und das Ende hat seinen
            // eigenen Weg - PUT /budget/:id mit is_recurring 0 (unten im
            // else-Zweig). Der Serien-PUT weist es seit #1546 mit 400 ab, und
            // durch occurrenceSeriesBody() geschickt fiele der Schalter weg: die
            // Serie liefe mit Erfolgs-Toast still weiter.
            saveBtn.disabled = false;
            saveBtn.textContent = t('common.save');
            closeModal({ force: true, context: modalContext });
            const scope = await recurringChoiceModal({
              title: t('budget.recurringSeriesScope'),
              thisLabel: t('budget.recurringThisOnly'),
              seriesLabel: t('budget.recurringEditSeries'),
              // Was "alle zukünftigen" heisst, sagt der Dialog, an dem die Wahl
              // fällt: ab heute, gebuchte Einträge bleiben, die Sichtbarkeit
              // gilt für die ganze Serie (PUT /budget/:id/series).
              note: t('budget.recurringEditSeriesHint'),
            });
            if (scope === null) { openBudgetModal({ mode: 'edit', entry }); return; }
            if (scope === 'series') {
              // Ohne Belege: die hängen an der einzelnen Buchung, nicht an der
              // Serie - eine Stromrechnung hat je Monat einen eigenen Beleg.
              const seriesBody = { ...body };
              // Das Konto-Feld zeigt das Konto DIESER Instanz, der Dialog gilt
              // aber der Serie. Trägt die Instanz keins - genau die Lücke, die
              // #973 hinterlassen hat -, dann ist das leere Feld kein Wunsch,
              // sondern der Zustand dieser einen Zeile. Als `null` an die Serie
              // weitergereicht löschte es deren Konto: wer eine kontolose
              // Altinstanz bearbeitete, nahm der Serie ihr Konto weg. Ein
              // Leeren zählt nur, wenn hier vorher etwas stand.
              if (seriesBody.account_id === null && entry!.account_id == null) {
                delete seriesBody.account_id;
              }
              // Ein VORKOMMEN schickt keinen Rhythmus (#1546): sein Formular ist
              // mit Spalten-Defaults statt dem Rhythmus der Serie vorbelegt. Die
              // erste Buchung trägt ihn wirklich und schickt ihn mit. Werte gehen
              // von beiden nur mit, wenn sie hier geändert wurden (#1035).
              await api.put(`/budget/${entry!.id}/series`, entry!.recurrence_parent_id
                ? occurrenceSeriesBody(seriesBody, entry!, initialSub.value)
                : anchorSeriesBody(seriesBody, entry!, initialSub.value));
              showToast(t('budget.recurringSeriesSaved'), 'success');
            } else {
              const res = await api.put(`/budget/${entry!.id}`, await withReceipts());
              const idx = state.entries.findIndex((e) => e.id === entry!.id);
              if (idx !== -1) state.entries[idx] = res.data;
              showToast(t('budget.savedToast'), 'success');
            }
            await reloadAfterSave(() => reloadMonth());
            budgetHooks.renderBody!();
            refocusAfterRender();
          } else {
            const res = await api.put(`/budget/${entry!.id}`, await withReceipts());
            const idx = state.entries.findIndex((e) => e.id === entry!.id);
            if (idx !== -1) state.entries[idx] = res.data;
            await reloadAfterSave(() => reloadMonth());
            closeModal({ force: true, context: modalContext });
            budgetHooks.renderBody!();
            showToast(t('budget.savedToast'), 'success');
          }
        } catch (err) {
          showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED });
          saveBtn.disabled    = false;
          saveBtn.textContent = isEdit ? t('common.save') : t('common.add');
        }
      });
      setType(currentType);
    },
  });
}

function transferDialogOptions() {
  return { accounts: state.accounts ?? [], categories: expenseCategories(), subcategories: state.meta.subcategories,
    month: state.month, currency: state.currency, budgetMode: state.budgetMode, readOnly,
    onSaved: async () => { await reloadMonth(); budgetHooks.renderBody!(); showToast(t('budget.savedToast'), 'success'); },
    onDelete: deleteEntry, onError: (err: any, panel: Element | null = null) => showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED }) };
}

function openBudgetTransfer(entry: BudgetEntry | null = null) {
  return openTransferDialog({ ...transferDialogOptions(), entry });
}

function requestNameInPanel(panel: HTMLElement, { title, label, placeholder }: { title: string; label: string; placeholder: string }): Promise<string> {
  return new Promise<string>((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'budget-inline-modal';
    setHtml(overlay, html`
      <div class="budget-inline-modal__panel" role="dialog" aria-modal="true" aria-label="${title}">
        <div class="budget-inline-modal__header" data-dialog-actions>
          <strong>${title}</strong>
          <button class="btn btn--icon" type="button" data-action="inline-cancel" aria-label="${t('common.cancel')}">
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </div>
        <div class="form-group">
          <label class="form-label" for="budget-inline-name">${label}</label>
          <input class="form-input" id="budget-inline-name" type="text" placeholder="${placeholder}">
        </div>
        <div class="budget-inline-modal__footer" data-dialog-actions>
          <button class="btn btn--secondary" type="button" data-action="inline-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="button" data-action="inline-save">${t('common.add')}</button>
        </div>
      </div>
    `);
    panel.append(overlay);
    const input = overlay.querySelector<HTMLInputElement>('#budget-inline-name')!;
    // Der Auslöser bekommt den Fokus zurück, sonst fällt er beim Schließen auf
    // <body> — das Overlay liegt über einem offenen Modal.
    const opener = document.activeElement as HTMLElement | null;
    // Das Formular darunter ist gesperrt, solange die Abfrage offen ist
    // (utils/background-inert.ts) - erst NACH dem Merken des Ausloesers, sonst
    // gaebe der Browser seinen Fokus ab; freigegeben VOR der Fokus-Rueckgabe.
    const releaseBackground = inertOutside(overlay);
    const cleanup = (value = '') => {
      overlay.remove();
      releaseBackground();
      if (opener?.isConnected) opener.focus();
      resolve(value);
    };
    // Liegt ueber einem offenen Modal - die Zurueck-Geste meint zuerst ihn
    // (#871). Leerer Wert heisst: abgebrochen.
    attachOverlay(overlay, () => cleanup(''));
    overlay.querySelectorAll('[data-action="inline-cancel"]').forEach((btn) => {
      btn.addEventListener('click', () => cleanup(''));
    });
    overlay.querySelector('[data-action="inline-save"]')!.addEventListener('click', () => {
      cleanup(input.value.trim());
    });
    // Klick auf den Grund schließt, wenn der Druck dort begann und endete.
    closeOnBackdrop(overlay, () => cleanup(''));
    // Escape und Fokus-Trap auf Overlay-Ebene, nicht nur im Eingabefeld: sonst
    // tabbt man aus dem „Dialog" heraus in das darunterliegende Formular.
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); cleanup(''); return; }
      if (e.key === 'Enter' && e.target === input && !isImeComposing(e)) { cleanup(input.value.trim()); return; }
      if (e.key !== 'Tab') return;
      const focusable = [...overlay.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')].filter((el) => !el.disabled);
      if (!focusable.length) return;
      const first = focusable[0];
      const last  = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    input.focus();
  });
}

// Währung je Darlehen (#582): Währungs-Select + fester Umrechnungskurs. Das
// Kursfeld erscheint nur bei einer von der Budget-Währung abweichenden Wahl -
// solange beide gleich sind, gibt es nichts umzurechnen. Die Option-Liste füllt
// wireLoanCurrencyFields() nach dem Einfügen (geteilte CURRENCY_CODES).
/** Die Waehrung des im Buchungsdialog gewaehlten Kontos (#2302). */
function entryDialogCurrency(panel: ParentNode) {
  const value = panel.querySelector<HTMLSelectElement>('#bm-account')?.value;
  return accountCurrency(value ? Number(value) : null);
}

/**
 * Die Einheit am Betragsfeld folgt der Kontowahl (#2302) - wie die Umbuchung
 * dem Quellkonto folgt. Platzhalter und Stellenzahl gehen mit; den Wert
 * prueft das Speichern.
 */
export function bindEntryAccountCurrency(panel: ParentNode) {
  const select = panel.querySelector('#bm-account');
  if (!select) return;
  select.addEventListener('change', () => {
    const currency = entryDialogCurrency(panel);
    const unit = panel.querySelector('#bm-amount-unit');
    if (unit) unit.textContent = currencySymbol(currency);
    setAmountCurrency(panel.querySelector('#bm-amount'), currency);
  });
}

/**
 * Die Feldfehler des Buchungsdialogs, ALLE zugleich, als `[feld, meldung]`
 * fuer reportFieldErrors (Critique R19). Ein Betrag, der fehlt, und einer, der
 * in der Waehrung nicht aufgeht, sind zwei Meldungen fuer dasselbe Feld - die
 * erste gewinnt.
 *
 * @param {ParentNode} panel
 * @param {{title: string, absVal: number, category: string, subcategory: string, date: string, original: number|null, end: {date: string|null, inOrder: boolean}|null}} values
 * @returns {Array<[Element|null, string]|false>}
 */
export function entryFormErrors(panel: ParentNode, { category, subcategory, date, original = null, end = null }: { title?: string; category: string; subcategory: string; date: string; original?: number | null; end?: { date: string | null; inOrder: boolean } | null }): Array<[Element | null, string] | false> {
  const endField = panel.querySelector('#bm-end-date');
  // Ein unlesbares Datum ("31.11.") hat im Datepicker keinen Wert, nur Text. Als
  // leer gelesen loeschte es das gespeicherte Enddatum (#1742).
  const endUnread = Boolean(end) && !end!.date && Boolean(endField?.querySelector<HTMLInputElement>('.ydp__input')?.value.trim());
  return [
    // Kein Titelcheck: leerer Titel ist gueltig; der Server oder der Dialog ersetzt
    // ihn durch den lokalisierten Unterkategorie-/Kategorienamen (#2403).
    // Der Grund kommt aus dem TEXT des Feldes (D1): gruppiert, keine Zahl,
    // nicht positiv oder zu viele Stellen - nie ein stilles Fehllesen.
    amountFieldError(panel.querySelector<HTMLInputElement>('#bm-amount'), entryDialogCurrency(panel), { required: true, original }),
    !category && [panel.querySelector('#bm-category'), t('budget.categoryRequired')],
    Boolean(category) && !subcategory && subcategoryChoice(category).required
      && [panel.querySelector('#bm-subcategory'), t('budget.subcategoryRequired')],
    !date && [panel.querySelector('#bm-date'), t('calendar.invalidDate')],
    endUnread && [endField, t('calendar.invalidDate')],
    Boolean(end?.date && date) && !end!.inOrder && end!.date! < date && [endField, t('calendar.endBeforeStart')],
  ];
}
