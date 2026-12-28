/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 *
 * Bank file import (#1000), the shape of the vCard import: the file is read in
 * the browser, shown before anything is written, and the dialog closes on a
 * count of what was written, skipped and failed. The reading itself is
 * utils/bank-csv.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { openModal as openSharedModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { refreshDirtySnapshot } from '/components/modal/dirty.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { budgetCategoryLabel } from '/utils/category-labels.ts';
import {
  MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, decodeBytes, headerKey, readFile, loadedMapping, assignColumn, missingChoices,
  mapRows, mappingFile, chooseNotation, isOwnExport,
} from '/utils/bank-csv.ts';
import type { ColumnRole, CsvTable, Delimiter, FailedRow, Mapping, NotationField, SavedMapping } from '/utils/bank-csv.ts';
import { state, budgetHooks } from '../state.ts';
import type { BudgetAccount } from '../types.ts';
import { readOnly } from '../read-only.ts';
import { loadAccounts, reloadMonth } from '../data.ts';
import { categoryLabel, expenseCategories, incomeCategories } from '../categories.ts';
import { formatAmount, formatEntryDate } from '../format.ts';

const PREVIEW_ROWS = 8;
/** Below the smallest body limit of the server (2 MiB, utils/upload-limit.js). */
const MAX_REQUEST_BYTES = 1900 * 1024;

interface ImportResult { imported: number; skipped: { line: number; title: string }[]; failed: FailedRow[] }

/** A category as a file names it: its key or the name shown here. An expense and an income one may share a name; the amount tells which. */
function importCategoryKey(value: string, cents: number): string | null {
  const wanted = value.trim().toLowerCase();
  const all = cents > 0 ? [...incomeCategories(), ...expenseCategories()] : [...expenseCategories(), ...incomeCategories()];
  // The key first, for every category: another one may have been renamed to it.
  const found = all.find((c) => c.key === value.trim()) ?? all.find((c) => [
    c.key, c.name, categoryLabel(c.key), budgetCategoryLabel(c.key, c.name, t),
  ].some((name) => String(name ?? '').toLowerCase() === wanted));
  return found?.key ?? null;
}

const REASONS: Record<string, string> = {
  columns: 'budget.importReasonColumns',
  date: 'budget.importReasonDate',
  amount: 'budget.importReasonAmount',
  title: 'budget.importReasonTitle',
  category: 'budget.importReasonCategory',
  currency: 'budget.importReasonCurrency',
};

const LOAD_PROBLEMS = {
  invalid: 'budget.importMappingInvalid',
  'other-format': 'budget.importMappingOtherFormat',
} as const;

const MISSING: Record<string, string> = {
  date: 'budget.dateLabel',
  title: 'budget.importDescription',
  dateFormat: 'budget.importDateFormat',
  decimal: 'budget.importDecimal',
  identity: 'budget.importIdentity',
};

function logList(lines: { line: number; title: string; reason: string }[]): Markup {
  return html`
    <ul class="budget-import__log">
      ${lines.map((l) => html`<li>${t('budget.importLogLine', { line: l.line, reason: l.reason })}${l.title ? ` - ${l.title}` : ''}</li>`)}
    </ul>`;
}

const signLabel = (role: 'debit' | 'credit') => t('budget.importSign', { column: t(role === 'debit' ? 'budget.importDebit' : 'budget.importCredit') });

function missingLabel(field: string): string {
  // The amount is one signed column or a pair, so all three are named.
  if (field === 'amount') return [t('budget.importAmountSigned'), t('budget.importDebit'), t('budget.importCredit')].join(' / ');
  if (field === 'debitSign') return signLabel('debit');
  if (field === 'creditSign') return signLabel('credit');
  return t(MISSING[field]);
}

const missingText = (missing: string[]) => t('budget.importMissing', { fields: missing.map(missingLabel).join(', ') });

function columnSelect(table: CsvTable, mapping: Mapping, role: ColumnRole, label: string): Markup {
  return html`
    <div class="form-group">
      <label class="form-label" for="bi-${role}">${label}</label>
      <select class="form-input" id="bi-${role}" data-role="${role}">
        <option value="" ?selected=${mapping[role] === null}>-</option>
        ${table.header.map((name, i) => html`<option value="${i}" ?selected=${mapping[role] === i}>${name || i + 1}</option>`)}
      </select>
    </div>`;
}

function choice(mapping: Mapping, role: 'dateFormat' | 'delimiter' | NotationField, label: string, options: [string, string][], hint = ''): Markup {
  return html`
    <div class="form-group">
      <label class="form-label" for="bi-${role}">${label}</label>
      <select class="form-input" id="bi-${role}" data-choice="${role}" aria-describedby=${hint ? `bi-${role}-hint` : nothing}>
        ${role === 'delimiter' ? nothing : html`<option value="" ?selected=${!mapping[role]}>${t('budget.importChoose')}</option>`}
        ${options.map(([value, name]) => html`<option value="${value}" ?selected=${String(mapping[role]) === value}>${name}</option>`)}
      </select>
      ${hint ? html`<p class="form-hint" id="bi-${role}-hint">${hint}</p>` : nothing}
    </div>`;
}

function mappingFields(table: CsvTable, mapping: Mapping): Markup {
  const column = (role: ColumnRole, label: string) => columnSelect(table, mapping, role, t(label));
  // Shown when known as well: a file read the wrong way round is put right here.
  const sign = (role: 'debit' | 'credit') => (mapping[role] === null ? nothing
    : choice(mapping, `${role}Sign`, signLabel(role), [['1', '100'], ['-1', '-100']], t('budget.importSignHint')));
  return html`
    <div class="budget-import__grid">
      ${column('date', 'budget.dateLabel')}
      ${choice(mapping, 'dateFormat', t('budget.importDateFormat'), [
        ['iso', t('budget.importDateIso')], ['dmy', t('budget.importDateDmy')], ['mdy', t('budget.importDateMdy')],
      ])}
      ${column('title', 'budget.importDescription')}
      ${column('amount', 'budget.importAmountSigned')}
      ${column('debit', 'budget.importDebit')}
      ${sign('debit')}
      ${column('credit', 'budget.importCredit')}
      ${sign('credit')}
      ${choice(mapping, 'decimal', t('budget.importDecimal'), [[',', '1.234,56'], ['.', '1,234.56']])}
      ${column('currency', 'budget.loanCurrencyLabel')}
      ${column('category', 'budget.categoryLabel')}
      ${choice(mapping, 'delimiter', t('budget.importSeparator'), [[';', ';'], [',', ','], ['\t', t('budget.importTab')]])}
    </div>
    <fieldset class="budget-import__identity">
      <legend class="form-label">${t('budget.importIdentity')}</legend>
      ${table.header.map((name, i) => html`
      <label><input type="checkbox" id="bi-identity-${i}" data-identity="${i}" ?checked=${mapping.identity.includes(i)}> ${name || i + 1}</label>`)}
    </fieldset>
    <div class="budget-import__tools">
      <button class="btn btn--secondary" type="button" id="bi-mapping-save">${t('budget.importMappingSave')}</button>
      <button class="btn btn--secondary" type="button" id="bi-mapping-load">${t('budget.importMappingLoad')}</button>
      <input type="file" id="bi-mapping-file" accept=".json,application/json" hidden>
    </div>`;
}

function preview(table: CsvTable, mapping: Mapping, currency: string): Markup {
  const missing = missingChoices(mapping);
  if (missing.length) return html`<p class="form-hint" role="status">${missingText(missing)}</p>`;
  const { rows, failed } = mapRows(table, mapping, importCategoryKey, currency);
  return html`
    <p class="budget-import__counts" role="status">${t('budget.importPreviewCount', { ready: rows.length, failed: failed.length })}</p>
    ${rows.length ? html`
    <div class="budget-import__scroll" tabindex="0" role="region" aria-label="${t('budget.importPreview')}">
      <table class="budget-import__table">
        <thead><tr>
          <th scope="col">${t('budget.dateLabel')}</th>
          <th scope="col">${t('budget.importDescription')}</th>
          <th scope="col" class="budget-import__amount">${t('budget.amountLabel')}</th>
          <th scope="col">${t('budget.categoryLabel')}</th>
        </tr></thead>
        <tbody>${rows.slice(0, PREVIEW_ROWS).map((r) => html`<tr>
          <td>${formatEntryDate(r.date)}</td>
          <td>${r.title}</td>
          <td class="budget-import__amount">${formatAmount(r.amount, currency)}</td>
          <td>${r.category ? categoryLabel(r.category) : ''}</td>
        </tr>`)}</tbody>
      </table>
    </div>` : nothing}
    ${failed.length ? logList(failed.map((f) => ({ line: f.line, title: f.title, reason: t(REASONS[f.problem]) }))) : nothing}`;
}

const resultText = ({ imported, skipped, failed }: ImportResult) => t('budget.importResult', {
  total: imported + skipped.length + failed.length, imported, skipped: skipped.length, failed: failed.length,
});

function resultView(result: ImportResult): Markup {
  const { skipped, failed } = result;
  const lines = [
    ...skipped.map((s) => ({ ...s, reason: t('budget.importReasonDuplicate') })),
    ...failed.map((f) => ({ line: f.line, title: f.title, reason: t(REASONS[f.problem] ?? REASONS.columns) })),
  ].sort((a, b) => a.line - b.line);
  return html`
    <p class="budget-import__summary" role="status" tabindex="-1">${resultText(result)}</p>
    ${lines.length ? logList(lines) : nothing}`;
}

/** The mapping after one of its controls changed; the separator is a matter of reading the file again. */
function changedMapping(table: CsvTable, mapping: Mapping, el: HTMLInputElement): Mapping {
  if (el.dataset.role) return assignColumn(table, mapping, el.dataset.role as ColumnRole, el.value === '' ? null : Number(el.value));
  if (el.dataset.identity) {
    const index = Number(el.dataset.identity);
    const identity = mapping.identity.filter((i) => i !== index);
    if (el.checked) identity.push(index);
    return { ...mapping, identity: identity.sort((a, b) => a - b) };
  }
  if (el.dataset.choice === 'dateFormat') return { ...mapping, dateFormat: el.value as Mapping['dateFormat'] };
  return chooseNotation(table, mapping, el.dataset.choice as NotationField, el.value);
}

function downloadMapping(header: string[], mapping: Mapping): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([mappingFile(header, mapping)], { type: 'application/json' }));
  link.download = 'yuvomi-budget-mapping.json';
  link.click();
  URL.revokeObjectURL(link.href);
}

const dialogMarkup = (accounts: BudgetAccount[]) => html`
  <div class="budget-import">
    <div class="budget-import__start">
      <p class="form-hint">${t('budget.importIntro')}</p>
      <div class="form-group">
        <label class="form-label" for="bi-file">${t('budget.importFile')}</label>
        <input class="form-input" type="file" id="bi-file" accept=".csv,.txt,.tsv,text/csv,text/tab-separated-values">
      </div>
      ${accounts.length ? html`
      <div class="form-group">
        <label class="form-label" for="bi-account">${t('budget.accountLabel')}</label>
        <select class="form-input" id="bi-account">
          <option value="">${t('budget.noAccount')}</option>
          ${accounts.map((a) => html`<option value="${a.id}" ?selected=${a.id === state.accountFilterId}>${a.name}</option>`)}
        </select>
      </div>` : nothing}
    </div>
    <div class="budget-import__body"></div>
    <p class="form-hint form-hint--danger budget-import__reason" role="alert" hidden></p>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <button class="btn btn--secondary" type="button" id="bi-cancel">${t('common.cancel')}</button>
      <button class="btn btn--primary" type="button" id="bi-submit">${t('budget.importSubmit')}</button>
    </div>
  </div>`;

export function openImportDialog(): void {
  if (readOnly()) return;
  const accounts = (state.accounts ?? []).filter((a) => !a.archived);
  openSharedModal({
    title: t('budget.importCsv'),
    size: 'lg',
    mount: (el: HTMLElement) => draw(el, dialogMarkup(accounts)),
    onSave: (panel: HTMLElement) => wireImport(panel, accounts),
  });
}

function wireImport(panel: HTMLElement, accounts: BudgetAccount[]): void {
  let text = '';
  let table: CsvTable | null = null;
  let mapping: Mapping | null = null;
  let recognised = false;
  let saved: SavedMapping[] = [];
  let problem = '';
  /** Counts the chosen files: only the last one may fill the dialog. */
  let reading = 0;
  let result: ImportResult | null = null;

  const body = panel.querySelector<HTMLElement>('.budget-import__body')!;
  const reason = panel.querySelector<HTMLElement>('.budget-import__reason')!;
  const submit = panel.querySelector<HTMLButtonElement>('#bi-submit')!;
  const account = () => panel.querySelector<HTMLSelectElement>('#bi-account')?.value ?? '';
  /** What the entries will be in: the chosen account's, else the budget's. */
  const currency = () => accounts.find((a) => String(a.id) === account())?.currency || state.currency;
  const say = (message: string) => {
    reason.textContent = message;
    reason.hidden = !message;
  };
  const view = (): Markup => {
    if (result) return resultView(result);
    if (!table || !mapping) return html`${nothing}`;
    return html`
      ${recognised ? html`<p class="form-hint">${t('budget.importRecognised')}</p>` : nothing}
      ${isOwnExport(table.header) ? html`<p class="form-hint">${t('budget.importOwnExport')}</p>` : nothing}
      ${mappingFields(table, mapping)}
      ${preview(table, mapping, currency())}`;
  };
  const redraw = () => {
    const focused = body.contains(document.activeElement) ? (document.activeElement as HTMLElement).id : '';
    draw(body, view());
    if (focused) body.querySelector<HTMLElement>(`#${focused}`)?.focus();
  };

  async function openFile(file: File | undefined) {
    const own = ++reading;
    table = null;
    problem = '';
    if (file && file.size > MAX_IMPORT_BYTES) problem = t('budget.importTooLarge', { max: MAX_IMPORT_ROWS });
    else if (file) {
      try {
        const [bytes, mappings] = await Promise.all([
          file.arrayBuffer(),
          // Without the saved ones the person maps again; no reason to stop.
          api.get('/budget/import/mappings').catch(() => ({ data: [] })),
        ]);
        if (own !== reading) return;
        saved = mappings.data ?? [];
        text = decodeBytes(new Uint8Array(bytes));
        ({ table, mapping, recognised } = readFile(text, saved));
        const count = table!.records.length;
        if (!count) problem = t('budget.importNoRows');
        else if (count > MAX_IMPORT_ROWS) problem = t('budget.importTooLarge', { max: MAX_IMPORT_ROWS });
        if (problem) table = null;
      } catch {
        if (own !== reading) return;
        problem = t('common.errorGeneric');
      }
    }
    say(problem);
    redraw();
  }

  async function change(el: HTMLInputElement) {
    if (!table || !mapping) return;
    say('');
    if (el.id === 'bi-mapping-file') {
      const file = el.files?.[0];
      if (!file || file.size > MAX_IMPORT_BYTES) return;
      const own = reading;
      const content = await file.text();
      el.value = '';
      if (own !== reading || !table) return;
      const loaded = loadedMapping(content, text, table);
      if (typeof loaded === 'string') { say(t(LOAD_PROBLEMS[loaded])); return; }
      ({ table, mapping } = loaded);
      recognised = true;
    } else if (el.dataset.choice === 'delimiter') {
      ({ table, mapping, recognised } = readFile(text, saved, el.value as Delimiter));
    } else {
      mapping = changedMapping(table, mapping, el);
    }
    redraw();
  }

  async function send() {
    // The primary button is never locked (R24, D4): it says what is missing.
    if (!table || !mapping) { say(problem || t('budget.importChooseFile')); return; }
    const missing = missingChoices(mapping);
    if (missing.length) { say(missingText(missing)); return; }
    const { rows, failed } = mapRows(table, mapping, importCategoryKey, currency());
    if (!rows.length) { say(t('budget.importNothing')); return; }
    const request = { account_id: account() ? Number(account()) : null, header_key: headerKey(table.header), mapping, rows };
    if (new TextEncoder().encode(JSON.stringify(request)).length > MAX_REQUEST_BYTES) {
      // Neither the rows nor the file are too many here (openFile() asked), the texts are.
      say(t('budget.importRequestTooLarge'));
      return;
    }
    submit.disabled = true;
    const dialog = captureModalContext();
    try {
      const res = await api.post('/budget/import', request);
      const data = res.data as ImportResult;
      // Rows that could not be read never left the browser; the count has them too.
      result = { imported: data.imported, skipped: data.skipped, failed: [...failed, ...data.failed] };
    } catch (err) {
      say(errorSentence(err));
      submit.disabled = false;
      if (!dialog.isOpen()) showToast(errorSentence(err), 'danger');
      return;
    }
    await showResult(result, dialog);
  }

  /** Closed or replaced meanwhile, the dialog leaves another one its fields, its focus and its question. */
  async function showResult(done: ImportResult, dialog: ReturnType<typeof captureModalContext>) {
    const open = dialog.isOpen();
    say('');
    panel.querySelector<HTMLElement>('.budget-import__start')!.hidden = true;
    panel.querySelector<HTMLElement>('#bi-cancel')!.hidden = true;
    redraw();
    // Nothing left to lose: closing asks no question.
    if (open) refreshDirtySnapshot();
    submit.textContent = t('common.close');
    submit.disabled = false;
    if (open) body.querySelector<HTMLElement>('.budget-import__summary')?.focus();
    else showToast(resultText(done), done.failed.length ? 'warning' : 'success');
    await Promise.all([reloadMonth(), loadAccounts()]);
    budgetHooks.renderBody!();
    refocusAfterRender();
  }

  panel.querySelector<HTMLInputElement>('#bi-file')!.addEventListener('change', (event) => {
    void openFile((event.target as HTMLInputElement).files?.[0]);
  });
  panel.querySelector('#bi-account')?.addEventListener('change', redraw);
  body.addEventListener('change', (event) => { void change(event.target as HTMLInputElement); });
  body.addEventListener('click', (event) => {
    const target = event.target as Element;
    if (target.closest('#bi-mapping-load')) body.querySelector<HTMLInputElement>('#bi-mapping-file')!.click();
    if (target.closest('#bi-mapping-save') && table && mapping) downloadMapping(table.header, mapping);
  });
  panel.querySelector('#bi-cancel')!.addEventListener('click', () => closeModal());
  submit.addEventListener('click', () => {
    if (result) closeModal({ force: true });
    else void send();
  });
}
