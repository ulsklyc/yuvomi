/** The fourth budget entry type, using the shared dialog and field controls. */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { REQUIRED_MARK } from '/utils/html.ts';
import { openModal, closeModal, captureModalContext, beginModalOpen } from '/components/modal/index.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { budgetCategoryLabel } from '/utils/category-labels.ts';
import { todayKey, defaultDateInPeriod } from '/shared/date.ts';
import { budgetPeriod } from '/shared/budget-period.ts';
import { state } from '../state.ts';
import { parseAmountInput, amountToInput } from '/utils/money.ts';
import { amountFieldHtml, setAmountUnit, amountFieldError } from '/utils/amount-field.ts';
import { budgetToggleHtml, budgetIntervalFieldsHtml, wireBudgetIntervalFields } from '/components/budget-recurrence-fields.ts';
import { subcategoryLabel } from '../categories.ts';
import type { BudgetEntry, BudgetAccount } from '../types.ts';

interface CategoryOption {
  key: string;
  name?: string;
  [key: string]: any;
}

interface SubcategoryOption {
  key: string;
  name?: string;
  [key: string]: any;
}

interface CheckedToggleEvent {
  target: any;
}

interface CheckedToggleElement extends HTMLInputElement {
  addEventListener(type: 'change', listener: ((e: CheckedToggleEvent) => void) & EventListener): void;
}

interface TransferRecord {
  id: number | string;
  title?: string | null;
  amount: number;
  date?: string;
  category?: string;
  subcategory?: string | null;
  visibility?: string;
  from_account_id?: number | null;
  to_account_id?: number | null;
  is_pending?: boolean | number;
  is_recurring?: boolean | number;
  recurrence_parent_id?: number | null;
  recurrence_confirm?: boolean | number;
  recurrence_interval?: string;
  recurrence_interval_count?: number;
  series?: TransferRecord;
  [key: string]: any;
}

interface TransferDialogOptions {
  entry?: BudgetEntry | null;
  accounts: BudgetAccount[];
  categories: CategoryOption[];
  subcategories: Record<string, SubcategoryOption[]>;
  month: string;
  currency: string;
  budgetMode: string;
  readOnly: () => boolean;
  onSaved: () => unknown;
  onDelete: (id: number | string) => unknown;
  onError: (err: unknown, panel?: HTMLElement | null) => void;
}

export function transferFields({ transfer = null, accounts, categories, subcategories = {}, month, currency, budgetMode }: {
  transfer?: TransferRecord | null;
  accounts: BudgetAccount[];
  categories: CategoryOption[];
  subcategories?: Record<string, SubcategoryOption[]>;
  month: string;
  currency: string;
  budgetMode: string;
  [key: string]: any;
}): Markup {
  const { from, end: to } = budgetPeriod(month, state.budgetMonthStart);
  const date = transfer?.date ?? defaultDateInPeriod(from, to, todayKey());
  const options = (selected: number | null | undefined, label: string) => html`<option value="" disabled ?selected=${!selected}>${t(label)}</option>${accounts.map(a =>
    html`<option value="${a.id}" ?selected=${a.id === selected} ?disabled=${Boolean(a.archived) && a.id !== selected}>${a.name}</option>`)}`;
  const field = (id: string, label: string, control: Markup) => html`<div class="form-group"><label class="form-label" for="${id}">${t(label)}${foreign(REQUIRED_MARK)}</label>${control}</div>`;
  const cat = transfer?.category ?? (categories.some(c => c.key === 'financial_other') ? 'financial_other' : categories[0]?.key ?? '');
  // Pflicht, solange es etwas zu waehlen gibt; syncSubcategory haelt Feld und Stern beim Wechsel zusammen.
  const chooseSub = (subcategories[cat] ?? []).length > 1;
  const categoryOptions = html`<option value="" disabled ?selected=${!cat}>${t('budget.categoryPlaceholder')}</option>${categories.map(c => html`<option value="${c.key}" ?selected=${c.key === cat}>${budgetCategoryLabel(c.key, c.name, t)}</option>`)}`;
  const recurring = Boolean(transfer?.is_recurring || transfer?.recurrence_parent_id);
  const schedule = transfer?.series ?? transfer;
  const sourceCurrency = accounts.find(a => a.id === transfer?.from_account_id)?.currency || currency;
  /* DIE UMBUCHUNG IM GELDGERUEST (Critique R24 G4-Budget-P2-1, D9). Bis R24
   * wuchs der Dialog beim Wechsel Ausgabe -> Umbuchung von 632 auf 852px, der
   * Betrag hatte kein Waehrungszeichen, der Titel einen Stern ohne Pflicht, Von
   * und Auf standen untereinander und die Kategorie "Sparen" war Pflicht im
   * Blick. Jetzt: der Betrag mit dem Zeichen des Quellkontos (amountFieldHtml),
   * Von -> Auf in EINER Zeile, der Titel darf leer bleiben (er heisst dann
   * "Umbuchung Von -> Auf", der Platzhalter zeigt es), und was selten
   * geaendert wird - Kategorie, Sichtbarkeit, Wiederholung - liegt hinter
   * "Weitere Angaben" und nennt sich dort; offen, sobald die Umbuchung eine
   * Serie ist. */
  const fromName = accounts.find(a => a.id === transfer?.from_account_id)?.name;
  const toName = accounts.find(a => a.id === transfer?.to_account_id)?.name;
  return html`
    <div class="form-group">
      <label class="form-label" for="bt-amount">${t('budget.amountLabel')}${foreign(REQUIRED_MARK)}</label>
      ${foreign(amountFieldHtml({ id: 'bt-amount', currency: sourceCurrency, value: transfer ? Math.abs(transfer.amount) : '' }))}
    </div>
    <div class="budget-transfer-route">
      ${field('bt-from', 'budget.transferFromAccount', html`<select class="form-input" id="bt-from" required>${options(transfer?.from_account_id, 'budget.transferFromAccount')}</select>`)}
      <i data-lucide="arrow-right" class="budget-transfer-route__arrow" aria-hidden="true"></i>
      ${field('bt-to', 'budget.transferToAccount', html`<select class="form-input" id="bt-to" required>${options(transfer?.to_account_id, 'budget.transferToAccount')}</select>`)}
    </div>
    <div class="form-group"><label class="form-label" for="bt-title">${t('budget.titleLabel')}</label><input class="form-input" id="bt-title" ${fieldDefault(transfer?.title ?? '')} placeholder="${transferTitle(fromName, toName)}"></div>
    ${field('bt-date', 'budget.dateLabel', html`<yuvomi-datepicker id="bt-date" type="date" value="${date}" required></yuvomi-datepicker>`)}
    ${recurring ? html`<div class="form-group"><label class="form-label" for="bt-scope">${t('budget.recurringSeriesScope')}</label><select class="form-input" id="bt-scope"><option value="this">${t('budget.recurringThisOnly')}</option><option value="series">${t('budget.recurringEditSeries')}</option></select></div>` : nothing}
    ${advancedSectionMarkup(html`
    ${field('bt-category', 'budget.categoryLabel', html`<select class="form-input" id="bt-category" required>${categoryOptions}</select>`)}
    <div class="form-group" id="bt-subcategory-group" hidden><label class="form-label" for="bt-subcategory">${t('budget.subcategoryLabel')}<span class="required-marker" aria-hidden="true" ?hidden=${!chooseSub}> *</span></label><select class="form-input" id="bt-subcategory" ?required=${chooseSub}></select></div>
    ${/* No mark, like at the scope above: the choice always has a value. */ nothing}
    ${budgetMode === 'personal' ? html`<div class="form-group"><label class="form-label" for="bt-visibility">${t('budget.visibilityLabel')}</label><select class="form-input" id="bt-visibility">${['private', 'shared', 'shared_amount'].map(v => html`<option value="${v}" ?selected=${v === (transfer?.visibility ?? 'private')}>${t(`budget.visibility_${v}`)}</option>`)}</select></div>` : nothing}
    ${/* Wie im Buchungsdialog (#2534): eigene Zeile vor "Wiederkehrend", hinter "Weitere Angaben". */ nothing}
    <div class="form-group">${foreign(budgetToggleHtml('bt-confirm', 'budget.confirmFirstLabel', { checked: Boolean(recurring ? schedule?.recurrence_confirm : /** @type {any} */ (transfer)?.is_pending) }))}</div>
    <div class="form-group">${foreign(budgetToggleHtml('bt-recurring', 'budget.recurringLabel', { checked: recurring, disabled: Boolean(transfer) }))}</div>
    <div class="form-group" id="bt-recurrence" ?hidden=${!recurring}>
      ${foreign(budgetIntervalFieldsHtml('bt', schedule?.recurrence_interval ?? 'monthly', schedule?.recurrence_interval_count ?? 1))}
    </div>`, { hint: t('budget.transferMoreDetailsHint'), open: recurring || Boolean(/** @type {any} */ (transfer)?.is_pending) })}
`;
}

/** Der Titel einer Umbuchung ohne eigenen: "Umbuchung Girokonto -> Sparkonto". */
function transferTitle(from: string | null | undefined, to: string | null | undefined): string {
  return from && to ? t('budget.transferDefaultTitle', { from, to }) : t('budget.typeTransfer');
}

export function wireTransferForm(panel: HTMLElement, { transfer = null, accounts = [], currency, subcategories = {}, readOnly, onSaved, onDelete, onError }: {
  transfer?: TransferRecord | null;
  accounts?: BudgetAccount[];
  currency: string;
  subcategories?: Record<string, SubcategoryOption[]>;
  readOnly: () => boolean;
  onSaved: () => unknown;
  onDelete: (id: number | string) => unknown;
  onError: (err: unknown, panel?: HTMLElement | null) => void;
  [key: string]: any;
}): (button?: HTMLButtonElement) => Promise<void> {
  const syncAmountCurrency = () => {
    const sourceId = Number(panel.querySelector<HTMLSelectElement>('#bt-from')!.value);
    const sourceCurrency = accounts.find(a => a.id === sourceId)?.currency || currency;
    setAmountUnit(panel.querySelector<HTMLInputElement>('#bt-amount'), sourceCurrency);
  };
  // Der Platzhalter des Titels nennt den Titel, den eine Umbuchung ohne
  // eigenen bekommt - er folgt den beiden Konten.
  const syncTitlePlaceholder = () => {
    const name = (id: string) => accounts.find(a => a.id === Number(panel.querySelector<HTMLInputElement>(id)!.value))?.name;
    panel.querySelector<HTMLInputElement>('#bt-title')!.placeholder = transferTitle(name('#bt-from'), name('#bt-to'));
  };
  panel.querySelector('#bt-from')!.addEventListener('change', () => { syncAmountCurrency(); syncTitlePlaceholder(); });
  panel.querySelector('#bt-to')!.addEventListener('change', syncTitlePlaceholder);
  syncAmountCurrency();
  syncTitlePlaceholder();
  wireBudgetIntervalFields(panel, 'bt');
  const syncSubcategory = (selected: string | null | undefined = '') => {
    const subs = subcategories[panel.querySelector<HTMLSelectElement>('#bt-category')!.value] ?? [];
    const select = panel.querySelector<HTMLSelectElement>('#bt-subcategory')!;
    const value = subs.some(s => s.key === selected) ? selected! : (subs.length === 1 ? subs[0].key : '');
    draw(select, html`${subs.length > 1 ? html`<option value="" disabled ?selected=${!value}>${t('budget.subcategoryPlaceholder')}</option>` : nothing}${subs.map(s => html`<option value="${s.key}" ?selected=${s.key === value}>${subcategoryLabel(s)}</option>`)}`);
    select.value = value;
    select.required = subs.length > 1;
    panel.querySelector<HTMLElement>('#bt-subcategory-group')!.hidden = subs.length === 0;
    const mark = panel.querySelector<HTMLElement>('#bt-subcategory-group .required-marker');
    if (mark) mark.hidden = !select.required;
  };
  panel.querySelector('#bt-category')!.addEventListener('change', () => syncSubcategory());
  syncSubcategory(transfer?.subcategory ?? 'saving');
  const scope = panel.querySelector<HTMLSelectElement>('#bt-scope');
  const recurringTransfer = Boolean(/** @type {any} */ (transfer)?.is_recurring || /** @type {any} */ (transfer)?.recurrence_parent_id);
  const syncRecurrenceEditing = () => {
    for (const id of ['interval', 'interval-count', ...(recurringTransfer ? ['confirm'] : [])]) {
      const input = panel.querySelector<HTMLInputElement>('#bt-' + id);
      if (input) input.disabled = Boolean(transfer) && scope?.value !== 'series';
    }
  };
  if (transfer?.series && scope) {
    let defaults: TransferRecord = transfer;
    const sourceOf = (object: TransferRecord) => accounts.find(a => a.id === object.from_account_id)?.currency || currency;
    const text = (object: TransferRecord, key: string) => String(key === 'amount' ? amountToInput(Math.abs(object.amount), sourceOf(object)) : object[key] ?? '');
    scope.addEventListener('change', () => {
      const target = scope.value === 'series' ? transfer.series! : transfer;
      const subcategory = panel.querySelector<HTMLSelectElement>('#bt-subcategory')!.value;
      for (const [id, key] of [['title', 'title'], ['amount', 'amount'], ['date', 'date'], ['from', 'from_account_id'],
        ['to', 'to_account_id'], ['category', 'category'], ['visibility', 'visibility']]) {
        const input = panel.querySelector<HTMLInputElement>('#bt-' + id);
        // Keep edits made before the user chose the scope; replace only untouched defaults.
        if (input && input.value === text(defaults, key)) input.value = text(target, key);
      }
      syncSubcategory(subcategory === (defaults.subcategory ?? '') ? target.subcategory : subcategory);
      defaults = target;
      syncAmountCurrency();
      syncRecurrenceEditing();
    });
  }
  syncRecurrenceEditing();
  panel.querySelector<CheckedToggleElement>('#bt-recurring')!.addEventListener('change', e => { panel.querySelector<HTMLElement>('#bt-recurrence')!.hidden = !e.target.checked; });
  panel.querySelector('#bt-delete')?.addEventListener('click', async () => { await onDelete(transfer!.id); refocusAfterRender(); });
  return async (button: HTMLButtonElement = panel.querySelector<HTMLButtonElement>('#bt-save')!) => {
    if (readOnly()) return;
    const value: (id: string) => string = id => panel.querySelector<HTMLInputElement>('#bt-' + id)!.value;
    const body: {
      title: string;
      amount: number | null;
      category: string;
      subcategory: string;
      date: string;
      from_account_id: number;
      to_account_id: number;
      visibility?: string;
      is_pending?: boolean;
      is_recurring?: boolean;
      recurrence_interval?: string;
      recurrence_interval_count?: number;
      recurrence_confirm?: boolean;
      [key: string]: any;
    } = { title: value('title').trim(), amount: parseAmountInput(value('amount')), category: value('category'), subcategory: value('subcategory'),
      date: value('date'), from_account_id: Number(value('from')), to_account_id: Number(value('to')) };
    // ALLE FEHLER AUF EINMAL, Fokus aufs erste im Bild (R23, D8 - wie der
    // Buchungsdialog seit R19): vorher meldete der Dialog einen Fehler je Klick.
    const sourceCurrency = accounts.find(a => a.id === body.from_account_id)?.currency || currency;
    const current = scope?.value === 'series' ? transfer?.series : transfer;
    const original = current?.from_account_id === body.from_account_id ? Math.abs(current!.amount) : null;
    if (reportFieldErrors([
      !body.category && [panel.querySelector('#bt-category'), t('budget.categoryRequired')],
      panel.querySelector<HTMLSelectElement>('#bt-subcategory')!.required && !body.subcategory && [panel.querySelector<HTMLSelectElement>('#bt-subcategory'), t('budget.subcategoryRequired')],
      !body.date && [panel.querySelector('#bt-date'), t('budget.dateRequired')],
      amountFieldError(panel.querySelector<HTMLInputElement>('#bt-amount'), sourceCurrency, { required: true, original }),
      (!body.from_account_id || !body.to_account_id || body.from_account_id === body.to_account_id)
        && [panel.querySelector('#bt-to'), t('budget.transferChooseAccounts')],
    ])) return;
    // Ohne eigenen Titel heisst die Umbuchung nach ihren Konten (der Platzhalter
    // hat es gezeigt).
    if (!body.title) body.title = transferTitle(accounts.find(a => a.id === body.from_account_id)?.name, accounts.find(a => a.id === body.to_account_id)?.name);
    if (panel.querySelector('#bt-visibility')) body.visibility = value('visibility');
    const suffix = panel.querySelector<HTMLSelectElement>('#bt-scope')?.value === 'series' ? '/series' : '';
    const isRecurring = panel.querySelector<HTMLInputElement>('#bt-recurring')!.checked;
    const confirm = panel.querySelector<HTMLInputElement>('#bt-confirm')!.checked;
    if (!isRecurring) Object.assign(body, { is_pending: confirm });
    if (!transfer || suffix) Object.assign(body, { is_recurring: isRecurring,
      recurrence_interval: value('interval'), recurrence_interval_count: Number(value('interval-count')),
      recurrence_confirm: isRecurring && confirm });
    const context = captureModalContext();
    button.disabled = true;
    try {
      if (transfer) await api.put(`/budget/transfers/${transfer.id}${suffix}`, body);
      else await api.post('/budget/transfers', body);
      await closeModal({ force: true, context }); await onSaved(); refocusAfterRender();
    } catch (err) { onError(err, panel); button.disabled = false; }
  };
}

export async function openTransferDialog(options: TransferDialogOptions): Promise<void> {
  const { entry, readOnly, onError } = options;
  if (readOnly()) return;
  // Laedt die Umbuchung erst, kann der Nutzer inzwischen einen anderen Dialog
  // geoeffnet oder die Seite verlassen haben: dann geht dieser nicht mehr auf
  // und verdraengt nichts (#1997).
  const wish = beginModalOpen();
  let transfer = null;
  try { if (entry) transfer = (await api.get(`/budget/transfers/${entry.id}`)).data; }
  catch (err) { onError(err); return; }
  if (wish.aborted) return;
  const content = html`${transferFields({ ...options, transfer })}
    <div class="modal-panel__footer">
      ${transfer ? html`<button class="btn btn--danger-outline" id="bt-delete">${t('common.delete')}</button>` : nothing}
      <button class="btn btn--secondary" id="bt-cancel">${t('common.cancel')}</button>
      <button class="btn btn--primary" id="bt-save">${t(transfer ? 'common.save' : 'common.add')}</button>
    </div>`;
  openModal({ title: t('budget.typeTransfer'), mount: (body: HTMLElement) => draw(body, content), size: 'md', onSave(panel) {
    panel.querySelector('#bt-cancel').addEventListener('click', closeModal);
    const save = wireTransferForm(panel, { ...options, transfer });
    panel.querySelector('#bt-save').addEventListener('click', () => save());
  } });
}
