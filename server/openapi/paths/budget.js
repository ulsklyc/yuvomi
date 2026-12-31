import { op, idParam, stringPathParam, langParam, DOCUMENT_LINKS_READ_NOTE, withCaseReasons, withValidationRefusal } from '../helpers.js';
import { DATE_PATTERN, OPTIONAL_DATE_PATTERN } from '../../utils/datetime-pattern.js';
import {
  ACCOUNT_TYPE_KEYS, CATEGORY_TYPES, RECURRENCE_INTERVAL_KEYS, LOAN_DIRECTIONS, INTEREST_MODES,
  BUDGET_SCOPES, STATS_RANGES, ENTRY_VISIBILITIES, OBJECT_VISIBILITIES, BILLING_CYCLES, END_TYPES,
  SUBSCRIPTION_STATUSES,
} from '../../services/budget-fields.js';
import { MAX_ATTACHMENTS, MAX_BUDGET_IMPORT_ROWS, MAX_MEMBER_IDS, MAX_ORDER_ROWS } from '../array-limits.js';
import { SPLIT_ENTRY } from './splitexpenses.js';
import { MISSED_MODES, SPLIT_METHODS } from '../../services/split-expense-fields.js';

// ---------------------------------------------------------------------------
// Bausteine der Anfrage-Schemata (#2810, Gruppe 9). Das Schema traegt Typ und
// Gestalt (Typ, Werteliste, Muster); jede Pruefung mit eigenem Grund - Laengen,
// Bereiche, `max`, Pflicht mit Grund, Datenbank, Kalenderlauf - bleibt samt
// Satz im Handler (kein `x-reason`, ausser am Muster von `end_date`):
// test:budget-ui liest die Gruende aus dem Quelltext der Routen. Unbekannte Felder bleiben ignoriert (kein
// `additionalProperties: false`).
// ---------------------------------------------------------------------------

const json = (/** @type {string} */ name) => ({ 'application/json': { schema: { $ref: `#/components/schemas/${name}` } } });
const apiError = (/** @type {string} */ description) => ({ description, content: json('ApiError') });
const BAD_REQUEST = { $ref: '#/components/responses/BadRequest' };

/**
 * A JSON body. `{}` sent on purpose counts as sent; a call without a body is
 * 400, except where `optional` says the route has a meaning for none.
 * @param {Record<string, unknown>} properties
 * @param {{ required?: string[], anyOf?: Array<Record<string, unknown>>, optional?: boolean, description?: string }} [options]
 */
const body = (properties, { required = [], anyOf, optional = false, description } = {}) => ({
  required: !optional,
  description: description ?? 'JSON request body. Fields the schema does not name are ignored.',
  content: {
    'application/json': {
      schema: { type: 'object', properties, ...(required.length ? { required } : {}), ...(anyOf ? { anyOf } : {}) },
    },
  },
});

/**
 * The answers of an operation, with the 400 of validateRequest() (#2810).
 * @param {Record<string, unknown>} own
 */
const answers = (own) => ({
  ...own,
  400: own[400] ?? BAD_REQUEST,
  401: { $ref: '#/components/responses/Unauthorized' },
  500: { $ref: '#/components/responses/InternalServerError' },
});
const OK = { 200: { description: 'Successful response' } };
const CREATED = { 201: { description: 'Created' } };
const NO_CONTENT = { 204: { description: 'Deleted, no body' } };

const TEXT = { type: 'string', description: 'Text; whether it may be empty and how long it may be is the route\'s check.' };
const TEXT_OR_NULL = { type: ['string', 'null'] };
/** A sum in the main unit of its currency (not cents); its range and precision are the route's check. */
const AMOUNT = { type: 'number' };
const AMOUNT_OR_NULL = { type: ['number', 'null'] };
/** A count or a rate; whole number and range are the route's check, with its own reason. */
const NUMBER = { type: 'number' };
/** A row id in a request body: a positive integer. */
const ROW_ID = { type: 'integer', minimum: 1 };
const ROW_ID_OR_NULL = { type: ['integer', 'null'], minimum: 1 };
const ROW_IDS = { type: 'array', items: ROW_ID };
/** A day key `YYYY-MM-DD`; whether the day exists is the route's check. */
const DAY = { type: 'string', pattern: DATE_PATTERN };
const DAY_OR_NULL = { type: ['string', 'null'], pattern: DATE_PATTERN };
/** A month key `YYYY-MM` with a month 01-12. */
const MONTH_PATTERN = '^\\d{4}-(0[1-9]|1[0-2])$';
const MONTH = { type: 'string', pattern: MONTH_PATTERN };
/** A switch: a boolean, or 0/1 as the budget page sends it. */
const FLAG = { anyOf: [{ type: 'boolean' }, { type: 'integer', enum: [0, 1] }] };
const ENTRY_VISIBILITY = { type: 'string', enum: [...ENTRY_VISIBILITIES], description: '`private`, `shared` or `shared_amount` (others see amount, date and account only); only read in the personal budget mode.' };
const OBJECT_VISIBILITY = { type: 'string', enum: [...OBJECT_VISIBILITIES] };
const HEX_COLOR = { type: ['string', 'null'], pattern: '^#[0-9A-Fa-f]{6}$' };
/** A database key (category, subcategory): free text from the household's own lists. */
const KEY = { type: 'string' };
const KEY_OR_NULL = { type: ['string', 'null'], description: 'Empty or `null`: the default of the category.' };

/** @param {string} name @param {Record<string, unknown>} schema @param {string} description */
const query = (name, schema, description) => ({ name, in: 'query', required: false, description, schema });
const SCOPE = query('scope', { type: 'string', enum: [...BUDGET_SCOPES] }, 'View filter when the household runs in personal budget mode (preference `budget_mode=personal`): `mine` (default) shows entries you own, `household` shows the shared pot. Ignored in shared mode.');
const MONTH_QUERY = (/** @type {string} */ fallback) => query('month', MONTH, `The budget month \`YYYY-MM\`; without it ${fallback}. It is the calendar month while the preference \`budget_month_start\` is 1 (the default). With 2 to 15 it runs from that day of the named month to the day before it in the next one, with 16 to 28 from that day of the previous month to the day before it in the named one.`);
const ACCOUNT_QUERY = query('account_id', ROW_ID, 'Only entries booked to this account: a positive whole number.');

const accountId = () => idParam('id', 'Account ID, plain decimal digits.');
const entryId = () => idParam('id', 'Entry ID, plain decimal digits.');
const loanId = () => idParam('id', 'Loan ID, plain decimal digits.');
const transferId = () => idParam('id', 'ID of either linked entry of the transfer, plain decimal digits.');
const subscriptionId = () => idParam('id', 'Subscription ID, plain decimal digits.');
/** The range and price of the earlier payments of a subscription (#1056). */
const HISTORY_RANGE = { from: DAY, to: DAY, amount: { type: 'number', minimum: 0, description: 'The price per payment in that time, in `currency`.' }, currency: { ...TEXT, description: 'The currency the price was entered in. Another one than the subscription has now is a 409, before anything is converted.' } };
const categoryKey = (/** @type {string} */ name = 'key') => stringPathParam(name, 'Category key');
const subKey = () => stringPathParam('subKey', 'Subcategory key');
const planKey = () => stringPathParam('category', 'Expense category key or __savings__');
const planMonth = () => stringPathParam('month', 'The budget month `YYYY-MM`.', MONTH_PATTERN);

const ENTRY_NOT_FOUND = apiError('The entry does not exist or is not visible to the caller.');
const NO_RIGHT = apiError('The caller may not change this record (personal budget mode, no admin bypass).');
const LOAN_NOT_FOUND = apiError('The loan does not exist or is not visible to the caller.');
const TRANSFER_NOT_FOUND = apiError('The transfer does not exist, or the entry is no transfer.');
const ACCOUNT_NOT_FOUND = apiError('The account does not exist for the caller.');
const CATEGORY_GONE = apiError('The category or subcategory does not exist.');
const NAME_TAKEN = apiError('The name is already taken, or the record is still in use.');
const SUBSCRIPTION_GONE_ANSWER = apiError('The subscription, category or payment method does not exist.');
const KEEP_RULE = 'Every field is optional: a field left out keeps its stored value.';

// --- request bodies --------------------------------------------------------

const ACCOUNT_FIELDS = {
  name: TEXT,
  type: { type: 'string', enum: [...ACCOUNT_TYPE_KEYS] },
  starting_balance: AMOUNT,
  currency: { type: ['string', 'null'], description: 'A supported ISO 4217 code; empty or `null` for the budget currency.' },
  color: { type: ['string', 'null'], description: '`#RRGGBB` or a chart token `var(--chart-series-N)`; `null` or empty clears it.' },
  credit_bank: TEXT_OR_NULL,
  credit_limit: AMOUNT_OR_NULL,
};

const ENTRY_FIELDS = {
  title: TEXT,
  amount: AMOUNT,
  category: { ...KEY_OR_NULL, description: `${KEY_OR_NULL.description} When an entry or a series is edited, \`null\` keeps the stored category.` },
  subcategory: {
    ...KEY_OR_NULL,
    description: `${KEY_OR_NULL.description} When an entry or a series is edited, \`null\` keeps the stored one.`,
  },
  date: DAY,
  recurrence_rule: TEXT_OR_NULL,
  recurrence_interval: { type: 'string', enum: [...RECURRENCE_INTERVAL_KEYS] },
  recurrence_interval_count: NUMBER,
  is_recurring: FLAG,
  recurrence_virtual: FLAG,
  recurrence_confirm: FLAG,
  end_date: {
    type: ['string', 'null'],
    pattern: OPTIONAL_DATE_PATTERN,
    'x-reason': { pattern: 'entry_end_date_invalid' },
    description: 'Recurring entries only: the last date (`YYYY-MM-DD`) the series may generate an occurrence, for the whole series also on `PUT /budget/{id}` of its first entry. `null` or empty clears it; anything that is not a date is refused with `entry_end_date_invalid`. Setting it removes later occurrences that are pending or lie today or later; booked entries before today stay, and so do confirmed ones while the series waits for confirmation (`recurrence_confirm`). A date before the start of the series is refused with `series_end_before_start`. Ignored on a single entry and on transfers.',
  },
  is_pending: { ...FLAG, description: 'A single entry waits for confirmation (PATCH /budget/{id}/confirm) and counts in no total until then. Ignored on a series anchor and on a loan repayment; a series sets it on its instances through `recurrence_confirm`.' },
  account_id: { ...ROW_ID_OR_NULL, description: '`null` books the entry without an account.' },
  responsible_user_ids: { ...ROW_IDS, maxItems: MAX_MEMBER_IDS, description: 'Household members responsible for the entry.' },
  visibility: ENTRY_VISIBILITY,
  attachment_document_ids: { ...ROW_IDS, maxItems: MAX_ATTACHMENTS, description: 'Receipts from the documents module.' },
};
/** `split` of POST /budget (#2592): who the new expense is shared with. */
const CREATE_SPLIT = {
  type: ['object', 'null'],
  required: ['group_id'],
  properties: {
    group_id: { ...ROW_ID, description: 'The split group; the caller needs access to it.' },
    payer_id: { ...ROW_ID, description: 'A member of the group who paid; left out: the caller.' },
    split_method: { type: 'string', enum: [...SPLIT_METHODS], description: 'How the amount is split; left out: `equal`.' },
    participants: { type: 'array', maxItems: MAX_MEMBER_IDS, items: ROW_ID, description: 'Members of the group who share the amount; left out: the payer.' },
    splits: { type: 'array', maxItems: MAX_MEMBER_IDS, items: SPLIT_ENTRY, description: 'The value per participant for `exact`, `percentage` and `shares`, as for a split expense.' },
  },
  description: 'Also create a split expense from the new entry, in the same transaction. Title, amount, date, currency (the account\'s), category and subcategory come from the entry. Only for a single booked expense (negative `amount`, not recurring, not pending). If the split cannot be saved, nothing is saved: `entry_split_archived` (409, the group is archived), `entry_split_not_member` (400, the caller, the payer or a participant is not in the group), otherwise `entry_split_invalid` (400).',
};
// Datum, Status und Belege gehoeren der einzelnen Buchung, nicht der Serie.
const { date: _date, is_pending: _pending, attachment_document_ids: _receipts, ...SERIES_BASE } = ENTRY_FIELDS;
const SERIES_FIELDS = {
  ...SERIES_BASE,
  start_date: { ...DAY, description: 'Moves the start day of the series.' },
};

// Kein Typ: der Handler prueft jede Eingabe selbst und sagt `loan_due_day_invalid`
// (auch fuer `true`, `[27]` oder ein Objekt), eine Ziffernfolge eines
// Formularfelds (`"27"`) gilt (test:budget-loan-due-day).
const DUE_DAY = {
  description: 'A whole number from 1 to 31 (also as its digits); `null` or an empty string for none. Anything else is the route\'s 400 with `reason: loan_due_day_invalid`.',
};
/** A count of a form field: a number, or `''` for a field left empty. */
const FORM_COUNT = { anyOf: [{ type: 'number' }, { type: 'string', enum: [''] }] };
const LOAN_TERMS = {
  interest_mode: { type: 'string', enum: [...INTEREST_MODES] },
  principal: AMOUNT,
  fixed_rate: NUMBER,
  initial_repayment_rate: NUMBER,
  fixed_period_months: NUMBER,
  followup_rate: NUMBER,
};
const LOAN_FIELDS = {
  title: TEXT,
  borrower: TEXT,
  start_month: MONTH,
  notes: TEXT,
  ...LOAN_TERMS,
  total_amount: AMOUNT,
  installment_count: NUMBER,
  paid_installments: { ...FORM_COUNT, description: 'Installments already paid before the loan was recorded; `\'\'` for none.' },
  currency: TEXT,
  exchange_rate: NUMBER,
  direction: { type: 'string', enum: [...LOAN_DIRECTIONS] },
  account_id: ROW_ID_OR_NULL,
  due_day: DUE_DAY,
  visibility: OBJECT_VISIBILITY,
};

const TRANSFER_FIELDS = {
  title: TEXT,
  amount: AMOUNT,
  date: DAY,
  from_account_id: ROW_ID,
  to_account_id: ROW_ID,
  category: KEY,
  subcategory: KEY_OR_NULL,
  recurrence_interval: { type: 'string', enum: [...RECURRENCE_INTERVAL_KEYS] },
  recurrence_interval_count: NUMBER,
  is_recurring: FLAG,
  recurrence_confirm: FLAG,
  is_pending: { ...FLAG, description: 'A single transfer waits for confirmation on both legs and counts in no total or balance until then. Ignored on a recurring transfer, whose instances follow `recurrence_confirm`.' },
  visibility: ENTRY_VISIBILITY,
};
// Der Status gehoert der einzelnen Umbuchung, nicht der Serie.
const { is_pending: _transferPending, ...TRANSFER_SERIES_FIELDS } = TRANSFER_FIELDS;

const SUBSCRIPTION_FIELDS = {
  name: TEXT,
  description: TEXT_OR_NULL,
  amount: AMOUNT_OR_NULL,
  currency: TEXT,
  billing_cycle: { type: 'string', enum: [...BILLING_CYCLES] },
  cycle_interval: NUMBER,
  next_payment_date: DAY,
  reminder_days: NUMBER,
  reminder_enabled: { type: 'boolean' },
  auto_renew: { type: 'boolean', description: 'The server books every due date up to today (household time zone) as POST /renew does and moves the date on; days missed while it runs are caught up. Default false. A paused subscription is left alone. See `missed` for a date before today.' },
  missed: { type: ['string', 'null'], enum: [...MISSED_MODES, null], description: 'With `auto_renew`: what happens to payments due before today when the subscription starts to renew automatically (created, switched on, resumed) or gets another date. `skip` (also `null` or left out): nothing is booked for them, `next_payment_date` moves to the first due date from today. `book`: the date stays and the server books each of them at the current amount. Not stored.' },
  enabled: { type: 'boolean' },
  book_expense: { type: 'boolean', description: 'Its payments are entries of the budget. With `false` there is none, expected or booked: renewing only moves the date and counts the payment, and `missed` is read as `skip`. Switching it off removes the expected entry of the next payment, paid ones stay. Default true; left out of a PUT it keeps the stored value.' },
  category_id: ROW_ID_OR_NULL,
  payment_method_id: ROW_ID_OR_NULL,
  website_url: TEXT_OR_NULL,
  brand_color: TEXT_OR_NULL,
  logo_data: TEXT_OR_NULL,
  notes: TEXT_OR_NULL,
  account_username: TEXT_OR_NULL,
  end_type: { type: 'string', enum: [...END_TYPES] },
  end_date: DAY_OR_NULL,
  occurrence_count: { type: ['number', 'null'] },
  account_id: ROW_ID_OR_NULL,
  visibility: OBJECT_VISIBILITY,
};

const NAME_BODY = body({ name: TEXT });
const ORDER_KEYS = { type: 'array', minItems: 1, maxItems: MAX_ORDER_ROWS, items: KEY, description: 'The keys in their new order. An unknown key changes nothing.' };
const META_ORDER_IDS = { type: 'array', maxItems: MAX_ORDER_ROWS, items: ROW_ID, description: 'Row ids in their new order.' };

/** The budget plan (#468) and the amount of one month (#1001). */
function planPaths() {
  return {
    '/api/v1/budget/plans': {
      get: op({ summary: 'Get planned budget vs. actual for a month (category caps + savings goal)', tag: 'Budget', description: '`period` (`from`, `to`, both `YYYY-MM-DD`) names the days the actual figures cover. In personal budget mode they count what you can see, like the summary: `scope` (`mine`|`household`, default `mine`) picks the view, private entries of others do not count, and the amount of an entry of someone else whose details are hidden (`shared_amount`) counts only toward income and balance of the savings goal, never toward a category. Shared mode counts every entry. The figures are in the household currency; `conversion` as in `GET /api/v1/budget/summary`. `planned` is the amount of this month: its own (`own: true`), else the steady one; a past month reads the steady amount it had then. `steady` is today\'s steady amount (`null` without one) and is sent where it differs from `planned` or the month has its own. `recorded: true` marks a month other than the current one whose amounts belong to it; past months from before the history began are measured against today\'s amounts and lack it. `over`/`met` are `null` where there is no verdict: future months and past months whose amount is not known.', params: [MONTH_QUERY('the current month'), SCOPE], responses: answers(OK) }),
    },
    '/api/v1/budget/plans/{category}': {
      put: op({ summary: 'Set the steady monthly amount for a category or the savings goal (__savings__)', tag: 'Budget', params: [planKey()], stateChanging: true, requestBody: body({ amount: AMOUNT }), description: 'Body: { amount }, greater than zero. Holds from the current month on; earlier months keep the amount they had, and months with an amount of their own keep that. An unknown expense category is refused with 400.', responses: answers(OK) }),
      delete: op({ summary: 'Remove a category budget or the savings goal', tag: 'Budget', params: [planKey()], stateChanging: true, description: 'Removes the steady amount from the current month on. Earlier months and amounts set for single months stay.', responses: answers(OK) }),
    },
    '/api/v1/budget/plans/{category}/months/{month}': {
      put: op({ summary: 'Set the planned amount of one month', tag: 'Budget', params: [planKey(), planMonth()], stateChanging: true, requestBody: body({ amount: AMOUNT }), description: 'Body: { amount }, zero or more. Applies to this month only, past or future, and leaves the steady amount alone. An unknown expense category is refused with 400.', responses: answers(OK) }),
      delete: op({ summary: 'Remove the amount of one month', tag: 'Budget', params: [planKey(), planMonth()], stateChanging: true, description: 'The month is measured against the steady amount again.', responses: answers(OK) }),
    },
  };
}

/** Bank file import (#1000). */
function importPaths() {
  return {
    '/api/v1/budget/import/mappings': {
      get: op({ summary: 'List the saved column mappings of bank file imports', tag: 'Budget', description: 'The caller\'s own, one per file format: `header_key` identifies the header row, `mapping` says which column plays which part.', responses: answers(OK) }),
    },
    '/api/v1/budget/import': {
      post: op({
        summary: 'Import the rows of a bank export file', tag: 'Budget', stateChanging: true,
        requestBody: body({
          account_id: { ...ROW_ID_OR_NULL, description: 'The account the file belongs to; optional.' },
          header_key: TEXT,
          mapping: { type: 'object', description: 'Saved under `header_key` for the next file of this format.' },
          rows: { type: 'array', maxItems: MAX_BUDGET_IMPORT_ROWS, items: { type: 'object' } },
        }, { required: ['rows'], description: 'Rows as `{ line, date (YYYY-MM-DD), amount, title, category?, subcategory?, pending?, key, names_currency? }`. `key` holds the values that make the row the same row on a later import. With `names_currency: false` a `key` that is a JSON list starting with the currency code also matches entries imported under another code, as long as they are in the currency of this import today.' }),
        description: 'Writes plain entries in one transaction. A row that cannot be written is listed in `failed` with `problem` (`date`, `amount`, `title`, `category`, `columns`), the others are written. A row already imported (same `key`; in the given account or without one when `account_id` is set; among the entries whose details the caller may see) is listed in `skipped`; equal rows within one file are all written. Without a category the entry has none.',
        responses: answers(OK),
      }),
    },
  };
}

export function budgetPaths() {
  return withCaseReasons('budget', CASE_REASONS, {
    '/api/v1/budget/transfers': {
      post: op({
        summary: 'Transfer money between two budget accounts', tag: 'Budget', stateChanging: true,
        requestBody: body(TRANSFER_FIELDS, { description: 'Required: title, positive amount matching the account currency precision (no silent rounding), date (YYYY-MM-DD), from_account_id and to_account_id (two different active accounts). Optional: outgoing expense category and subcategory (Financials / Savings when present, otherwise the first remaining expense category and its default subcategory), visibility, is_recurring, recurrence_interval, recurrence_interval_count, recurrence_confirm and is_pending. Virtual recurrence and recurrence_rule are not supported; transfer_entry_id is read-only.' }),
        description: 'Creates linked outgoing and incoming entries atomically. New transfers and account changes require active accounts (400 transfer_account_archived); existing bookings on archived accounts remain editable. Both accounts must have the same effective currency (account currency or household currency); currency exchange is not supported. This also applies when changing accounts through transfer, generic entry or series updates: a mismatch returns 400 with reason transfer_currency_mismatch. Existing bookings remain editable after account or household currency changes when their account assignments stay the same. Returns the outgoing entry in data, including from_account_id, to_account_id and transfer_entry_id. Transfers affect account balances but are excluded from income and expense totals.',
        responses: answers({
          201: { description: 'Transfer created' },
          400: { description: 'A body outside the schema: reason validation. Different effective account currencies: transfer_currency_mismatch. Archived account assignment: transfer_account_archived. Off-grid amount: entry_amount_invalid. Other invalid transfer fields: transfer_invalid.' },
        }),
      }),
    },
    '/api/v1/budget/transfers/{id}': {
      get: op({ summary: 'Get a transfer by either linked entry ID', tag: 'Budget', params: [transferId()], description: 'Returns the outgoing entry in data with from_account_id and to_account_id. For recurring transfers, series holds the current outgoing definition, both current account IDs, its start date, recurrence interval/count and confirmation flag, including when reading a generated occurrence. Requires edit permission for both linked entries; otherwise returns 403. An unknown or non-transfer entry returns 404.', responses: answers({ ...OK, 403: NO_RIGHT, 404: TRANSFER_NOT_FOUND }) }),
      put: op({ summary: 'Update both entries of a transfer', tag: 'Budget', params: [transferId()], stateChanging: true, requestBody: body(TRANSFER_FIELDS, { description: 'Transfer fields as for POST /budget/transfers; omitted fields retain their stored values.' }), description: 'Updates both linked entries atomically. Requires edit permission for both. Changing recurrence fields here returns 400 with reason transfer_series_required; use the series endpoint. Invalid fields return 400 with reason transfer_invalid; an unknown transfer returns 404. A body outside the schema is a 400 with reason validation before the transfer is looked up.', responses: answers({ ...OK, 403: NO_RIGHT, 404: TRANSFER_NOT_FOUND }) }),
    },
    '/api/v1/budget/transfers/{id}/series': {
      put: op({ summary: 'Update a recurring transfer series', tag: 'Budget', params: [transferId()], stateChanging: true, requestBody: body(TRANSFER_SERIES_FIELDS, { description: 'Transfer fields as for POST /budget/transfers; date is the series start date. Omitted fields retain their current series values from both linked definitions, including the destination account.' }), description: 'Updates both series definitions and their future bookings atomically, preserving past bookings when the schedule changes. Visibility applies to the entire series, including its past. Requires edit permission for both linked entries. Returns the outgoing anchor in data. Returns 400 for a non-recurring transfer, invalid fields, an invalid start date, or is_recurring set to false; delete the series to end it. An unknown transfer returns 404. A body outside the schema is a 400 with reason validation before the transfer is looked up.', responses: answers({ ...OK, 403: NO_RIGHT, 404: TRANSFER_NOT_FOUND }) }),
    },
    '/api/v1/budget/summary': { get: op({ summary: 'Get budget summary', tag: 'Budget', description: '`period` (`from`, `to`, both `YYYY-MM-DD`) names the days the figures cover. `byCategory` uses the reserved `__saving__` bucket for Financials / Savings; pass it as the entry-list category filter to drill down without colliding with a household category named `saving`. `transfers` is the sum of booked transfer outflows for the month, regardless of category; linked transfers are excluded from income, expenses and balance. With `account_id`, `transfers_in` is the sum of booked transfers arriving on that account; it is absent without the filter, where both halves of a transfer cancel out. `pending` (`count`, `income`, `expenses`) reports what is expected and in no total: expected bookings and the subscription payments projected for the month (see `GET /api/v1/budget`). `pending.expected_omitted: true` appears only when the projection hit its limit of 5000 lines; the figures then contain no subscription payment. Without `account_id` every figure is in the household currency; amounts on an account in another currency are converted at the cached rate. `conversion` appears only when the period holds such amounts: `approx` (something was converted), `rates_at` (when the oldest rate used was fetched) and `unconverted` (`currency`, `income`, `expenses`, `transfers`), the amounts no rate is known for, which are in no figure. `pending.conversion` says the same for the expected ones.', params: [
      MONTH_QUERY('the household\'s current month'),
      query('account_id', ROW_ID, 'Only entries booked to this account, the same filter as `GET /api/v1/budget`: income, expenses, balance, `byCategory` and `pending` all count that account alone, and no projected subscription payment is included because it is not booked to any account. A positive whole number; anything else is refused with 400.'),
      SCOPE,
    ], responses: answers(OK) }) },
    ...planPaths(),
    ...importPaths(),
    '/api/v1/budget/export': { get: op({ summary: 'Export budget entries as CSV', tag: 'Budget', description: 'Expected bookings and projected subscription payments are included with `Expected` in the `Status` column. Subscription payments are projected for at most 366 days from the later of `from` and the first day of the household\'s current budget month; a wider range sets the response header `X-Budget-Expected-Until` (`YYYY-MM-DD`, last projected day). `X-Budget-Expected-Omitted: true` is set when the projection hit its limit of 5000 lines and the file contains none. The last column, `Currency`, names the currency of the amount: the one of its account.', params: [
      MONTH_QUERY('the current one; ignored when both `from` and `to` are given'),
      query('from', DAY, 'First day `YYYY-MM-DD` of a range; used together with `to`.'),
      query('to', DAY, 'Last day `YYYY-MM-DD` of a range; used together with `from`.'),
      SCOPE,
    ], responses: answers({ 200: { description: 'The entries as CSV with a byte order mark', content: { 'text/csv': { schema: { type: 'string' } } } } }) }) },
    '/api/v1/budget/meta': { get: op({ summary: 'Get budget categories and subcategories', tag: 'Budget' }) },
    '/api/v1/budget/categories': {
      get: op({ summary: 'List budget categories', tag: 'Budget', params: [langParam({ fallback: 'household' })], responses: answers(OK) }),
      post: op({ summary: 'Create budget category', tag: 'Budget', stateChanging: true, requestBody: body({ name: TEXT, type: { type: 'string', enum: [...CATEGORY_TYPES] } }), responses: answers({ ...CREATED, 409: NAME_TAKEN }) }),
    },
    '/api/v1/budget/categories/reorder': {
      patch: op({ summary: 'Reorder budget categories', tag: 'Budget', stateChanging: true, requestBody: body({ order: ORDER_KEYS, type: { type: 'string', enum: [...CATEGORY_TYPES] } }, { required: ['order'] }), description: 'Body: { order, type? } - the category keys of one type (`expense` when left out) in their new order.', responses: answers(OK) }),
    },
    '/api/v1/budget/categories/{key}': {
      put: op({ summary: 'Rename budget category', tag: 'Budget', params: [categoryKey()], stateChanging: true, requestBody: NAME_BODY, responses: answers({ ...OK, 404: CATEGORY_GONE, 409: NAME_TAKEN }) }),
      delete: op({ summary: 'Delete budget category', tag: 'Budget', params: [categoryKey()], stateChanging: true, responses: answers({ ...NO_CONTENT, 404: CATEGORY_GONE, 409: NAME_TAKEN }) }),
    },
    '/api/v1/budget/categories/{categoryKey}/subcategories': {
      get: op({ summary: 'List subcategories for a budget category', tag: 'Budget', params: [categoryKey('categoryKey'), langParam({ fallback: 'household' })], responses: answers({ ...OK, 404: CATEGORY_GONE }) }),
      post: op({ summary: 'Create budget subcategory', tag: 'Budget', params: [categoryKey('categoryKey')], stateChanging: true, requestBody: NAME_BODY, responses: answers({ ...CREATED, 404: CATEGORY_GONE, 409: NAME_TAKEN }) }),
    },
    '/api/v1/budget/categories/{key}/subcategories/reorder': {
      patch: op({ summary: 'Reorder budget subcategories', tag: 'Budget', params: [categoryKey()], stateChanging: true, requestBody: body({ order: ORDER_KEYS }, { required: ['order'] }), description: 'Body: { order } - the subcategory keys of the category in their new order.', responses: answers(OK) }),
    },
    '/api/v1/budget/categories/{key}/subcategories/{subKey}': {
      put: op({ summary: 'Rename budget subcategory', tag: 'Budget', params: [categoryKey(), subKey()], stateChanging: true, requestBody: NAME_BODY, responses: answers({ ...OK, 404: CATEGORY_GONE, 409: NAME_TAKEN }) }),
      delete: op({ summary: 'Delete budget subcategory', tag: 'Budget', params: [categoryKey(), subKey()], stateChanging: true, responses: answers({ ...NO_CONTENT, 404: CATEGORY_GONE, 409: NAME_TAKEN }) }),
    },
    '/api/v1/budget/accounts': {
      get: op({ summary: 'List accounts with starting and running balance, net worth, and available limit on credit cards', tag: 'Budget', description: 'Balances and amounts of an account are in its `currency` (the budget currency when `null`). `net_worth` adds the active accounts in the budget currency. When some are in another currency it is converted with the cached exchange rates: then `net_worth_approx: true`, `net_worth_rates_at` (the oldest rate used) and `net_worth_by_currency` (`[{ currency, amount }]`) are added. When a rate is missing, `net_worth` is `null` and only `net_worth_by_currency` is given.', params: [
        query('include_archived', { type: 'string', enum: ['1', 'true', '0', 'false'] }, '`1` or `true` lists archived accounts too; without it only active ones.'),
      ], responses: answers(OK) }),
      post: op({ summary: 'Create account (name, type, starting balance; credit cards also take credit_bank and credit_limit)', tag: 'Budget', stateChanging: true, requestBody: body(ACCOUNT_FIELDS), description: '`currency` is one of the supported ISO 4217 codes (case is ignored) or empty/`null` for the budget currency; anything else is refused with 400 and `reason: account_currency_invalid`.', responses: answers(CREATED) }),
    },
    '/api/v1/budget/accounts/{id}': {
      put: op({ summary: 'Update account (credit cards also take credit_bank and credit_limit)', tag: 'Budget', params: [accountId()], stateChanging: true, requestBody: body({ ...ACCOUNT_FIELDS, archived: { type: 'boolean' } }), description: `\`currency\` is one of the supported ISO 4217 codes (case is ignored) or empty/\`null\` for the budget currency; anything else is refused with 400 and \`reason: account_currency_invalid\`. An unchanged stored code is accepted as sent. A new \`currency\` relabels the account and converts nothing that is on it: the starting balance, every booked amount and the amount of a recurring series keep their number and read in the new currency from then on. Of a transfer, only the side on this account does. The one exception is the next payment of a subscription that uses this account (its linked entry): it is worked out again from the subscription. In the subscription's own currency that is its amount; otherwise it is converted with the exchange rate. Without a rate, an account in the budget currency gets the subscription's amount unconverted; in any other currency the entry keeps its number until it is worked out again with a known rate, for example when the subscription is saved or renewed. ${KEEP_RULE}`, responses: answers({ ...OK, 404: ACCOUNT_NOT_FOUND }) }),
      delete: op({ summary: 'Delete account without linked transfers (ordinary entries are kept, account_id cleared)', tag: 'Budget', description: 'Returns 409 with reason account_has_transfers while linked transfers reference this account. Entries the caller cannot see (private entries of other members in personal mode) keep the account: it then stays for them as an archived account, while the caller gets the same 204 and no longer sees it. Archive it with PUT instead.', params: [accountId()], stateChanging: true, responses: answers({ ...NO_CONTENT, 404: ACCOUNT_NOT_FOUND, 409: apiError('The account has linked transfers.') }) }),
    },
    '/api/v1/budget/loans': {
      get: op({ summary: 'List loans and repayment summary', tag: 'Budget', description: 'Each loan carries `due_day` (1 to 31, or `null`), `next_due_month` (`YYYY-MM`) and `next_due_date` (`YYYY-MM-DD`): the due day in the calendar month the next installment is due, clamped to the last day of a shorter month. `next_due_month`, `projected_end_month` and `interest.binding_end_month` name the budget month such a due day falls in (preference `budget_month_start`). A loan without a due day counts in budget months: its installment belongs to the budget month of the same name. Once that month is over, `next_due_date` is a day in it (a booking date, not a due date): the 1st, or the month\'s first day when it starts on the 2nd to the 15th. For an installment due in the current or a later budget month it is `null`. Both are `null` once the loan is settled. `projected_end_month` (`YYYY-MM`) is the month of the last installment: the remaining installments counted from the later of the next installment\'s month and the household\'s current one (for a loan without a due day its current budget month), following the payments actually booked for a loan with interest; `null` once settled and for a loan whose installment does not cover its interest. A loan with interest carries `interest.current_rate`, the rate that applies today: that of the installment due in the household\'s current calendar month (for a loan without a due day its current budget month), at least the next unrecorded one (the fixed rate during the fixed-rate period, the follow-up rate after it). `summary.by_direction.borrowed` and `summary.by_direction.lent` carry the summary figures per direction (`count`, `active_count`, `has_interest`, `total_amount`, `paid_amount`, `remaining_amount`, `remaining_principal`, `remaining_installments`): a borrowed balance is owed by the household, a lent one is owed to it. The top-level figures add both directions.' }),
      post: op({ summary: 'Create loan', tag: 'Budget', stateChanging: true, requestBody: body(LOAN_FIELDS), description: 'Optional `due_day`: a whole number from 1 to 31, the day of the month an installment is due; `null`, an empty string or leaving it out means none. Anything else is refused with 400 and `reason: loan_due_day_invalid`. With a due day, the installments recorded through `paid_installments` are dated on that day instead of the 1st. The response carries `due_day`, `next_due_month` and `next_due_date`. `interest_mode` left out is a loan without interest (`none`); an unknown mode is refused with 400.', responses: answers(CREATED) }),
    },
    '/api/v1/budget/loans/{id}': {
      put: op({ summary: 'Update loan', tag: 'Budget', params: [loanId()], stateChanging: true, requestBody: body(LOAN_FIELDS), description: `Optional \`due_day\`: a whole number from 1 to 31, or \`null\` to remove it; leaving the field out keeps the stored day. Anything else is refused with 400 and \`reason: loan_due_day_invalid\`. Changing the day never moves installments that are already recorded. The response carries \`due_day\`, \`next_due_month\` and \`next_due_date\`. ${KEEP_RULE} With \`interest_mode\` the terms of that mode are required again. A body outside the schema is a 400 with reason validation before the loan is looked up.`, responses: answers({ ...OK, 403: NO_RIGHT, 404: LOAN_NOT_FOUND }) }),
      delete: op({ summary: 'Delete loan and linked repayment entries', tag: 'Budget', params: [loanId()], stateChanging: true, responses: answers({ ...NO_CONTENT, 403: NO_RIGHT, 404: LOAN_NOT_FOUND }) }),
    },
    '/api/v1/budget/loans/preview': {
      post: op({ summary: 'Preview a loan without saving it', tag: 'Budget', stateChanging: true, requestBody: body(LOAN_TERMS), description: 'Computes the monthly instalment, term, total interest and remaining debt for the values in the dialog, without writing anything. The server stays the single source of the interest maths - duplicating the formula in the client would give two answers that drift. Terms that do not add up are answered with 200 and `{ ok: false, reason }`; only a body outside the schema is a 400.', responses: answers(OK) }),
    },
    '/api/v1/budget/loans/{id}/payments': {
      post: op({ summary: 'Record loan repayment', tag: 'Budget', params: [loanId()], stateChanging: true, requestBody: body({ installment_number: NUMBER, amount: AMOUNT, paid_date: DAY }), description: '`paid_date` (`YYYY-MM-DD`) is required and stored as sent, on the installment and on its budget entry. To date an installment the way the loan card does, send the loan\'s `next_due_date`: the due day, or for a loan without one a day in a due month that is already over. It is `null` for a loan without a due day whose next installment is due in the current or a later budget month; send the household\'s today then. The budget entry is in the currency of the loan\'s account, or the budget currency without one: the same currency as the loan books unconverted, the budget currency uses the loan\'s fixed `exchange_rate`, any other goes through that rate and the cached exchange rate to the account currency. Without a cached rate the payment is refused with 409 and `reason: loan_payment_rate_unavailable`. A body outside the schema is a 400 with reason validation before the loan is looked up.', responses: answers({ ...CREATED, 403: NO_RIGHT, 404: LOAN_NOT_FOUND }) }),
    },
    '/api/v1/budget/loans/{id}/payments/{paymentId}': {
      delete: op({ summary: 'Delete loan repayment', tag: 'Budget', params: [loanId(), idParam('paymentId', 'Loan payment ID, plain decimal digits.')], stateChanging: true, responses: answers({ ...NO_CONTENT, 403: NO_RIGHT, 404: apiError('The loan or the payment does not exist.') }) }),
    },
    '/api/v1/budget': {
      get: op({
        summary: 'List budget entries',
        tag: 'Budget',
        description: `Each entry carries \`attachments\`. An entry of a series that is not switched off carries \`series_start_date\` (\`YYYY-MM-DD\`, the start day of the series; no end date can lie before it), \`null\` when the first entry of the series is private to someone else or \`shared_amount\` of someone else. ${DOCUMENT_LINKS_READ_NOTE} With \`month\`, the list also carries the subscription payments that follow a subscription's booked entry, worked out from its cycle when the month is read and not stored: \`expected: true\`, \`id: null\`, \`subscription_id\`, \`is_pending: 1\`. They are in no total, cannot be changed, confirmed or deleted through this API, and are left out with \`loan_id\`, \`account_id\` and \`q\`. Months before the household's current month carry none. In personal budget mode they reach only a viewer who sees both the booked entry with its purpose and the subscription; they are never returned masked. \`meta.expected_omitted: true\` appears only when the projection hit its limit of 5000 lines; the list then carries none.`,
        params: [{
          name: 'scope',
          in: 'query',
          required: false,
          description: "View filter when the household runs in personal budget mode (preference `budget_mode=personal`): `mine` shows entries you own, `household` shows the shared pot. Ignored in shared mode. Entries also carry `owner_id` and `visibility` (`private`|`shared`|`shared_amount`); private entries are only visible to their owner (no admin bypass), and on a `shared_amount` entry of someone else only amount, date and account remain (`details_hidden: true`). Each entry carries `attachments`: linked documents from the documents module, filtered by document visibility.",
          schema: { type: 'string', enum: [...BUDGET_SCOPES], default: 'mine' },
        }, {
          name: 'category',
          in: 'query',
          required: false,
          description: 'Only entries of this category key; an unknown key is ignored. The filter sees the same view as the response: in personal budget mode an entry of someone else whose details are hidden from you (`shared_amount`) carries the category `__private__` and matches only that key, like the catch-all bucket in the summary and statistics.',
          schema: { type: 'string' },
        }, {
          name: 'q',
          in: 'query',
          required: false,
          description: 'Search the ledger instead of listing one month: matches the entry title across all months, inside words, ignoring case and accents (`muller` finds `Müller`). `month` and `category` are ignored; `account_id` and `scope` still apply. Newest first, at most 200 hits; `meta.truncated` says whether more matched. An entry whose details are hidden from you (`shared_amount` of someone else) is never a hit. 1-100 characters, otherwise 400.',
          schema: { type: 'string', minLength: 1, maxLength: 100 },
        },
        MONTH_QUERY('the household\'s current month'),
        ACCOUNT_QUERY,
        query('loan_id', ROW_ID, 'The repayment entries of this loan instead of a month; wins over `q` and `month`.'),
        ],
        responses: answers(OK),
      }),
      post: op({ summary: 'Create budget entry (optional `visibility`: private|shared|shared_amount; owner is the creator; optional `attachment_document_ids`: receipts from the documents module)', tag: 'Budget', description: DOCUMENT_LINKS_READ_NOTE, stateChanging: true, documentDeleteConflict: true, documentLinkRefusal: true, requestBody: body({ ...ENTRY_FIELDS, split: CREATE_SPLIT }), responses: answers({ 201: { description: 'Created. With `split`, `data.split_expense` names the new split expense as `{ id, group_id }`; the field is absent otherwise.' } }) }),
    },
    '/api/v1/budget/{id}': {
      put: op({ summary: 'Update budget entry (`attachment_document_ids` replaces the receipt links; omit the field to leave them untouched)', tag: 'Budget', params: [entryId()], description: `${DOCUMENT_LINKS_READ_NOTE} On the first entry of a running series, a changed rhythm (\`recurrence_interval\`, \`recurrence_interval_count\`, \`recurrence_virtual\`, \`recurrence_rule\`) applies to the whole series: missing past occurrences are created on the old grid, occurrences from today on are rebuilt, and none is generated before today on the new grid. The entry's \`date\` is that booking's date only; the series keeps its start day. Setting \`is_recurring\` again on the first entry of an ended series lets it go on: a title, amount, category, subcategory, account or \`responsible_user_ids\` that differs from this first entry also applies to its open entries dated today or later (the account not if the series is smoothed). Confirmed entries and open ones from an earlier rhythm keep their values. A changed visibility applies to every entry of the series; sent unchanged, it only narrows entries that are more open. An amount is in the currency of the entry's account (the budget currency without one); changing the amount of a loan repayment converts it back to the loan currency the same way the repayment was booked, and is refused with 409 and \`reason: loan_payment_rate_unavailable\` when no rate is known. ${KEEP_RULE} A body outside the schema is a 400 with reason validation before the entry is looked up.`, stateChanging: true, documentDeleteConflict: true, documentLinkRefusal: true, requestBody: body(ENTRY_FIELDS), responses: answers({ ...OK, 403: NO_RIGHT, 404: ENTRY_NOT_FOUND }) }),
      delete: op({ summary: 'Delete budget entry', tag: 'Budget', params: [entryId()], stateChanging: true, responses: answers({ ...NO_CONTENT, 403: NO_RIGHT, 404: ENTRY_NOT_FOUND }) }),
    },
    '/api/v1/budget/{id}/confirm': {
      patch: op({ summary: 'Confirm a booked entry, correcting amount and date', tag: 'Budget', params: [entryId()], stateChanging: true, requestBody: body({ amount: AMOUNT, date: DAY }, { optional: true, description: 'Optional JSON body { amount?, date? }; without a body the entry is confirmed as it is.' }), description: 'Body: { amount?, date? }, both optional. Amount and date are editable here precisely because their deviation is the occasion: services rarely debit on the day and to the cent a series predicts. A plain "confirmed" tick would have left the very discrepancy against the bank statement that this is about. With another date, the entry still stands for the day it was due (`due_date`): the series creates no second entry there.', responses: answers({ ...OK, 403: NO_RIGHT, 404: ENTRY_NOT_FOUND }) }),
    },
    '/api/v1/budget/{id}/series': {
      put: op({ summary: 'Update recurring budget entry series (receipts stay with the single entry and are not part of the series)', tag: 'Budget', params: [entryId()], stateChanging: true, requestBody: body(SERIES_FIELDS), description: `Changes a series "for all future occurrences": its own definition and every entry of the series dated today or later (household time zone). Entries already booked keep their values, the first entry included - it is an ordinary entry that anchors the series. A confirmed entry counts as booked whatever its date and is never changed or deleted by a series edit. Visibility is the deliberate exception and applies to every entry of the series. A body with \`end_date\` and nothing else only sets or clears the end date: every entry that stays keeps its values. For a series that is switched off it changes nothing and answers \`series: null\`. For an ended series, \`is_recurring: true\` lets it go on, by the same rules as on its first entry (PUT /api/v1/budget/{id}): only what differs from the first entry reaches the existing open entries. When \`category\` or \`subcategory\` is sent, a pair that does not match is refused with \`entry_subcategory_invalid\`; a field left out counts with its stored value. The response is the anchor entry with the resulting definition as \`series\` (null once the series has ended). A series edit never ends the series: \`is_recurring: false\` is answered with 400. End a series with PUT /api/v1/budget/{id} and \`is_recurring: false\` on its first entry, or with DELETE. Addressed through a generated occurrence of a virtual series, \`amount\` is that occurrence's amount (the monthly share), and the period amount is derived from it. The start day belongs to the definition: \`start_date\` (YYYY-MM-DD) moves it and rebuilds the occurrences from today on like a rhythm change; the first entry moves along only while it lies ahead. Once it is booked, a start day in an earlier month than the first entry is answered with 400. Before a start day or rhythm change, every missing past occurrence is created on the old grid; afterwards no occurrence is generated before the day of that change. If entries dated today or later are confirmed, the new grid begins with the next due day of the old one after the last of them. \`date\` is ignored here, it is the date of a single entry, and correcting the first entry's date with PUT /api/v1/budget/{id} leaves the start day as it is. Optional \`end_date\` (YYYY-MM-DD or null): sets the last date the series may generate an occurrence; omit to leave it unchanged, send null or empty string to clear it. The end date must not be before the start date. Occurrences after the end date that are dated today or later are deleted; booked entries before today and confirmed ones are kept. POST /api/v1/budget also accepts \`end_date\` for new recurring entries. ${KEEP_RULE} A body outside the schema is a 400 with reason validation before the entry is looked up.`, responses: answers({ ...OK, 403: NO_RIGHT, 404: ENTRY_NOT_FOUND }) }),
      delete: op({ summary: 'Delete recurring budget entry series', tag: 'Budget', params: [entryId()], stateChanging: true, responses: answers({ ...NO_CONTENT, 403: NO_RIGHT, 404: ENTRY_NOT_FOUND }) }),
    },
    '/api/v1/budget/stats': {
      get: op({ summary: 'Get budget statistics for week, month, or year', tag: 'Budget', description: 'The figures are in the household currency; `conversion` as in `GET /api/v1/budget/summary`. `comparison` (the previous period) carries its own `conversion`.', params: [
        query('range', { type: 'string', enum: [...STATS_RANGES] }, 'The period; `month` without it.'),
        query('anchor', DAY, 'A day `YYYY-MM-DD` inside the period; today without it.'),
        SCOPE,
      ], responses: answers(OK) }),
    },
    '/api/v1/budget/subscriptions': {
      get: op({ summary: 'List subscriptions with normalized costs and analytics', tag: 'Budget', description: 'The `by_category` and `by_payment_method` breakdowns group by ROW, not by display text: each entry is `{ id, name, label_key, amount }`. `id` is `null` for the catch-all bucket of subscriptions without a category or payment method, and `name`/`label_key` are then `null` too - the caller supplies the wording. A seeded row carries `label_key` (an i18n key such as `subscriptions.paymentMethodCreditCard`) and a `name` of its original English wording; a row the household created or renamed carries only `name`. Resolve as `label_key ? t(label_key) : name`. Subscription objects include boolean `reminder_enabled` (default true). When false, no payment reminder is scheduled, including after edits and renewals; subscription status and costs are unaffected. `reminder_days: 0` still means a reminder on the payment date when enabled. Subscription objects carry the same pair denormalized as `category_label_key` / `category_name` and `payment_method_label_key` / `payment_method_name`. `account_id` is the budget account every booking of the subscription goes to (null: none), with `account_name`; `account_archived: true` means that account is archived and the subscription books without an account until another one is chosen. `paid_days` lists the due days already paid (`YYYY-MM-DD`), and `counted_days` those counted while nothing was booked, both only for a caller who may change the subscription; `never_started` is 1 for one created paused and not switched on since.', params: [
        query('status', { type: 'string', enum: [...SUBSCRIPTION_STATUSES] }, 'Only `active`, `paused` or `completed` subscriptions; without it all.'),
        query('enabled', { type: 'string', enum: ['true', 'false'] }, 'The older filter on the switch alone; ignored with `status`.'),
        query('category_id', ROW_ID, 'Only subscriptions of this category.'),
        query('payment_method_id', ROW_ID, 'Only subscriptions with this payment method.'),
        query('q', { type: 'string' }, 'Matches name, description and notes; the first 100 characters count.'),
        query('refresh_rates', { type: 'string', enum: ['true', 'false'] }, '`true` fetches an outdated exchange rate before converting.'),
      ], responses: answers(OK) }),
      post: op({ summary: 'Create subscription', description: 'Optional boolean `reminder_enabled` defaults to true. Set false to create an active subscription without a payment reminder. `reminder_days` remains a lead time of 0-365 days; zero means the payment date. Optional `visibility` (`private`|`shared`; default `private` in the personal budget mode, `shared` otherwise; the owner is the creator) and `account_id` (a budget account, null for none): the booking of the next payment inherits both. A booking on an archived account goes without an account. The booking is in the account\'s currency (the budget currency without one), converted with the cached exchange rate. While there is none the subscription has no booking and is missing from the forecast; it is booked as soon as a rate is fetched; the server asks for a missing one by itself, twice a day. An account that does not exist is 400 with `reason: "subscriptions_account_not_found"`.', tag: 'Budget', stateChanging: true, requestBody: body(SUBSCRIPTION_FIELDS, { required: ['billing_cycle'] }), responses: answers({ ...CREATED, 404: SUBSCRIPTION_GONE_ANSWER }) }),
    },
    '/api/v1/budget/subscriptions/meta': {
      get: op({ summary: 'Get subscription categories, payment methods, and billing cycles', tag: 'Budget', description: 'Categories and payment methods each carry `label_key` (an i18n key) when they are one of the seeded defaults and `null` once the household renamed them - resolve as `label_key ? t(label_key) : name`. Also `budget_mode` (`shared`|`personal`; a subscription visibility only applies in `personal`) and `accounts`: the budget accounts to choose from as `{ id, name, archived }`.' }),
    },
    '/api/v1/budget/subscriptions/settings': {
      get: op({ summary: 'Get subscription budget and base currency', tag: 'Budget' }),
      put: op({ summary: 'Update subscription budget and base currency', tag: 'Budget', stateChanging: true, requestBody: body({ monthly_budget: AMOUNT, base_currency: TEXT }), description: 'Body: { monthly_budget, base_currency }, both required.', responses: answers(OK) }),
    },
    '/api/v1/budget/subscriptions/categories': {
      post: op({ summary: 'Create subscription category', tag: 'Budget', stateChanging: true, requestBody: body({ name: TEXT, color: HEX_COLOR }), responses: answers({ ...CREATED, 409: NAME_TAKEN }) }),
    },
    '/api/v1/budget/subscriptions/categories/{id}': {
      put: op({ summary: 'Rename a subscription category', tag: 'Budget', params: [idParam('id', 'Category ID, plain decimal digits.')], stateChanging: true, requestBody: body({ name: TEXT, color: HEX_COLOR }), description: 'Renaming clears `label_key`: the given name applies from then on instead of the translated default. `color` left out or `null` keeps the stored one.', responses: answers({ ...OK, 404: SUBSCRIPTION_GONE_ANSWER, 409: NAME_TAKEN }) }),
      delete: op({ summary: 'Delete a subscription category', tag: 'Budget', description: 'Its linked budget subcategory goes with it; budget entries and split expenses that carry it keep their category and lose the subcategory.', params: [idParam('id', 'Category ID, plain decimal digits.')], stateChanging: true, responses: answers({ ...OK, 404: SUBSCRIPTION_GONE_ANSWER }) }),
    },
    '/api/v1/budget/subscriptions/payment-methods': {
      post: op({ summary: 'Create subscription payment method', tag: 'Budget', stateChanging: true, requestBody: NAME_BODY, responses: answers({ ...CREATED, 409: NAME_TAKEN }) }),
    },
    '/api/v1/budget/subscriptions/payment-methods/{id}': {
      put: op({ summary: 'Rename a subscription payment method', tag: 'Budget', params: [idParam('id', 'Payment method ID, plain decimal digits.')], stateChanging: true, requestBody: NAME_BODY, description: 'Renaming clears `label_key`: the given name applies from then on instead of the translated default.', responses: answers({ ...OK, 404: SUBSCRIPTION_GONE_ANSWER, 409: NAME_TAKEN }) }),
      delete: op({ summary: 'Delete a subscription payment method', tag: 'Budget', params: [idParam('id', 'Payment method ID, plain decimal digits.')], stateChanging: true, responses: answers({ ...OK, 404: SUBSCRIPTION_GONE_ANSWER }) }),
    },
    '/api/v1/budget/subscriptions/meta/order': {
      put: op({ summary: 'Reorder subscription categories and payment methods', tag: 'Budget', stateChanging: true, requestBody: body({ categories: META_ORDER_IDS, payment_methods: META_ORDER_IDS }, { anyOf: [
        { properties: { categories: META_ORDER_IDS }, required: ['categories'] },
        { properties: { payment_methods: META_ORDER_IDS }, required: ['payment_methods'] },
      ] }), description: 'Body: { categories?, payment_methods? } - at least one of the two id lists.', responses: answers(OK) }),
    },
    '/api/v1/budget/subscriptions/logo-search': {
      post: op({ summary: 'Find selectable logo options from a website URL or service name', tag: 'Budget', stateChanging: true, requestBody: body({ query: TEXT, website_url: TEXT }), description: 'Body: { query } (or the older { website_url }): a website address or a service name.', responses: answers({ ...OK, 404: apiError('No supported logo was found.'), 502: apiError('The website could not be reached.') }) }),
    },
    '/api/v1/budget/subscriptions/{id}/renew': {
      post: withValidationRefusal(op({ summary: 'Advance a subscription to its next renewal date, or complete it when its end condition is reached', description: 'Preserves `reminder_enabled`. A renewed subscription with reminders disabled has no reminder row. Besides `data` the answer carries `undo: { token }`; the state before the payment stays on the server, and POST /renew/undo with that token takes the payment back (R23). Optional `due_date`: the due date to book, without it the next one at the time of the call. Is it no longer the next payment date, nothing is booked and the answer is the subscription as it stands, without `undo` (#1233). A due date that already has its paid entry is never booked again; the date moves on and the payment count stays. One that was counted while nothing was booked (`book_expense` off, or paused) is not counted again either; with booking on it gets its entry. When the expected entry of an active subscription is missing (deleted, or not written yet), it is written again and booked.', tag: 'Budget', params: [subscriptionId()], stateChanging: true, requestBody: body({ due_date: DAY }, { optional: true }), responses: answers({ ...OK, 403: NO_RIGHT, 404: SUBSCRIPTION_GONE_ANSWER, 409: apiError('The subscription is completed, or its missing entry cannot be written without an exchange rate.') }) })),
    },
    '/api/v1/budget/subscriptions/{id}/renew/undo': {
      post: op({ summary: 'Take a payment back (undo a renewal)', description: 'Body: { token } from the `undo` block of POST /renew. Valid for the latest payment only, for the account that paid, within 10 minutes; the bookings involved come from what the renewal recorded on the server, never from the request. Due date and payment count go back, a completion is lifted, the booking of the next payment that the renewal created is deleted, and the paid booking is the linked next-payment booking again (rewritten from the subscription). Only valid while the subscription is exactly what ONE renewal made of the recorded state; otherwise, or when a payment it counted without an entry has been booked since (or with an unknown, used or expired token), 409 with `reason: "subscriptions_renew_undo_stale"`. Same write rule as PUT. A body outside the schema is a 400 with reason validation before the subscription is looked up.', tag: 'Budget', params: [subscriptionId()], stateChanging: true, requestBody: body({ token: TEXT }), responses: answers({ ...OK, 403: NO_RIGHT, 404: SUBSCRIPTION_GONE_ANSWER, 409: apiError('The renewal can no longer be taken back.') }) }),
    },
    '/api/v1/budget/subscriptions/{id}/history/preview': {
      post: withValidationRefusal(op({ summary: 'Preview the payments that were due before the subscription was entered', description: 'Writes nothing. The due dates from `from` to `to` are counted backwards from the next payment date on the rhythm of the subscription; `to` must lie before today. Each row of `data.rows` is `new`, `existing` (its payment is booked; never booked again) or `similar` (an unlinked subscriptions entry of the same name and day is already there, or it is the due date nearest to a payment recorded on another day) or `counted` (it was counted while nothing was booked, and there is no such entry). A row with `counted: true` is not counted again when it is booked, whatever its status. `data.amount` is what each entry would hold, in `data.booking_currency` (that of the account, else of the budget) on `data.account_id`, converted with the current rate when it differs from `data.currency`. `data.remaining` is how many payments an `after_count` subscription has left, else null. At most 400 dates. Same write rule as PUT.', tag: 'Budget', params: [subscriptionId()], stateChanging: true, requestBody: body(HISTORY_RANGE, { required: ['from', 'to', 'amount', 'currency'] }), responses: answers({ ...OK, 403: NO_RIGHT, 404: SUBSCRIPTION_GONE_ANSWER, 409: apiError('The subscription has another currency now, or there is no exchange rate to the currency of the booking.') }) })),
    },
    '/api/v1/budget/subscriptions/{id}/history': {
      post: withValidationRefusal(op({ summary: 'Book the payments that were due before the subscription was entered', description: 'The server computes the dates and the amount again; `rows` only says per date whether it is `paid`, `pending` (still open, in no total) or `skip`. Every date of the preview that is not `existing` needs its choice; a date the range does not hold, a missing one, or another `currency`, `booking_currency` or `account_id` than the preview named is a 409. So is a date to be booked whose `shown` or `counted` is no longer what the preview would say. A date that is booked already is left out, so a repeated request creates nothing twice. Every created entry, pending too, except one with `counted: true`, counts towards an `after_count` end, which completes the subscription when it is reached; the next payment date stays. All rows are written or none.', tag: 'Budget', params: [subscriptionId()], stateChanging: true, requestBody: body({ ...HISTORY_RANGE, booking_currency: TEXT, account_id: ROW_ID_OR_NULL, rows: { type: 'array', maxItems: 400, items: { type: 'object', required: ['date', 'status', 'shown', 'counted'], properties: { date: DAY, status: { type: 'string', enum: ['paid', 'pending', 'skip'] }, shown: { type: 'string', enum: ['new', 'similar', 'counted'], description: 'The `status` the preview gave this date.' }, counted: { type: 'boolean', description: 'Whether the preview gave this date `counted: true`.' } } } } }, { required: ['from', 'to', 'amount', 'currency', 'booking_currency', 'account_id', 'rows'] }), responses: answers({ ...OK, 403: NO_RIGHT, 404: SUBSCRIPTION_GONE_ANSWER, 409: apiError('The subscription changed since the preview, or there is no exchange rate.') }) })),
    },
    '/api/v1/budget/subscriptions/{id}': {
      put: op({ summary: 'Update subscription', description: `Optional boolean \`reminder_enabled\`: false removes the payment reminder; true schedules it using \`reminder_days\`. Omitting the field preserves its current value. Changing it does not pause the subscription or remove its budget expense. Optional \`visibility\` (\`private\`|\`shared\`; the owner stays) and \`account_id\` (null clears it); omitted, both stay. They apply to the booking of the next payment, never to payments already booked. A change to an account in another currency takes that booking along only with its amount: without an exchange rate it is a 409 \`subscriptions_no_exchange_rate\` and nothing is saved. ${KEEP_RULE} A body outside the schema is a 400 with reason validation before the subscription is looked up.`, tag: 'Budget', params: [subscriptionId()], stateChanging: true, requestBody: body(SUBSCRIPTION_FIELDS), responses: answers({ ...OK, 403: NO_RIGHT, 404: SUBSCRIPTION_GONE_ANSWER, 409: apiError('No exchange rate for the expected entry on the new account; nothing is saved (reason `subscriptions_no_exchange_rate`).') }) }),
      delete: op({ summary: 'Delete subscription', tag: 'Budget', params: [subscriptionId()], stateChanging: true, responses: answers({ ...NO_CONTENT, 403: NO_RIGHT, 404: SUBSCRIPTION_GONE_ANSWER }) }),
    },
  });
}

// #1909: die Faelle, die ein Nutzer bei den Abos erreicht, tragen einen
// `reason` neben dem englischen `error` - je Operation der Satz, der sie nennt.
const SUBSCRIPTION_GONE = '`subscriptions_subscription_not_found` (404, the subscription does not exist)';
const SELECTED_META_GONE = '`subscriptions_selected_category_not_found`, `subscriptions_selected_payment_method_not_found` (400, the chosen category or payment method does not exist), `subscriptions_account_not_found` (400, the chosen budget account does not exist)';
const SUBSCRIPTION_CHECKS = '`subscriptions_end_before_next_payment`, `subscriptions_occurrence_count_too_low`, `subscriptions_logo_content_mismatch` (400, only when it is the single finding)';
// #1909: der Kategorie-Verwalter sagt "gibt es nicht mehr" in der Sprache der Oberflaeche.
const BUDGET_CAT_GONE = '`budget_category_not_found` (404, the category does not exist - deleted)';
const BUDGET_SUB_GONE = '`budget_subcategory_not_found` (404, the subcategory does not exist - deleted)';
const HISTORY_REASONS = '`subscriptions_history_range` (400, the range starts after it ends or before 1900), `subscriptions_history_not_past` (400, the range reaches today), `subscriptions_history_too_long` (400, more than 400 dates), `subscriptions_history_not_booked` (409, the subscription has `book_expense: false`), `subscriptions_no_exchange_rate` (409, no rate to the currency of the booking)';
const CASE_REASONS = {
  // Anlegen nennt den Fall auch: wird das neue Abo geloescht, waehrend seine
  // Buchung den Kurs holt, antwortet es 404 statt eine Buchung ohne Abo zu hinterlassen.
  '/api/v1/budget/subscriptions': { post: `${SELECTED_META_GONE}, ${SUBSCRIPTION_CHECKS}, ${SUBSCRIPTION_GONE}` },
  '/api/v1/budget/subscriptions/{id}': {
    put: `${SUBSCRIPTION_GONE}, ${SELECTED_META_GONE}, ${SUBSCRIPTION_CHECKS}, \`subscriptions_no_exchange_rate\` (409, the account was changed to another currency and there is no rate for the expected entry; nothing is saved)`,
    delete: SUBSCRIPTION_GONE,
  },
  '/api/v1/budget/subscriptions/{id}/renew': { post: `${SUBSCRIPTION_GONE}, \`subscriptions_subscription_completed\` (409, the subscription is completed; reactivate it first), \`subscriptions_no_exchange_rate\` (409, there is no exchange rate to the currency of the account of the expected entry, whether it is still to be written or already there; nothing is counted)` },
  '/api/v1/budget/subscriptions/{id}/renew/undo': { post: `${SUBSCRIPTION_GONE}, \`subscriptions_renew_undo_stale\` (409, somebody renewed or edited the subscription since)` },
  '/api/v1/budget/subscriptions/{id}/history/preview': { post: `${SUBSCRIPTION_GONE}, ${HISTORY_REASONS}, \`subscriptions_history_changed\` (409, the subscription has another currency now)` },
  '/api/v1/budget/subscriptions/{id}/history': { post: `${SUBSCRIPTION_GONE}, ${HISTORY_REASONS}, \`subscriptions_history_too_many\` (400, more payments than an \`after_count\` subscription has left), \`subscriptions_history_changed\` (409, preview again)` },
  '/api/v1/budget/subscriptions/categories': { post: '`subscriptions_category_exists` (409)' },
  '/api/v1/budget/subscriptions/categories/{id}': {
    put: '`subscriptions_category_not_found` (404), `subscriptions_category_exists` (409)',
    delete: '`subscriptions_category_not_found` (404)',
  },
  '/api/v1/budget/subscriptions/payment-methods': { post: '`subscriptions_payment_method_exists` (409)' },
  '/api/v1/budget/subscriptions/payment-methods/{id}': {
    put: '`subscriptions_payment_method_not_found` (404), `subscriptions_payment_method_exists` (409)',
    delete: '`subscriptions_payment_method_not_found` (404)',
  },
  '/api/v1/budget/subscriptions/logo-search': { post: '`subscriptions_no_logo_found` (404, no supported logo was found)' },
  '/api/v1/budget/categories': { post: '`category_exists` (409, a category with this name already exists)' },
  '/api/v1/budget/categories/{key}': {
    put: `${BUDGET_CAT_GONE}, \`category_exists\` (409, a category with this name already exists)`,
    delete: `${BUDGET_CAT_GONE}, \`category_in_use\` (409, budget entries or split expenses and their recurring series still use the category; \`count\` carries how many), \`category_last\` (409, the last category cannot be deleted)`,
  },
  '/api/v1/budget/categories/{categoryKey}/subcategories': {
    get: BUDGET_CAT_GONE,
    post: `${BUDGET_CAT_GONE}, \`subcategory_exists\` (409, a subcategory with this name already exists)`,
  },
  '/api/v1/budget/categories/{key}/subcategories/{subKey}': {
    put: `${BUDGET_SUB_GONE}, \`subcategory_exists\` (409, a subcategory with this name already exists)`,
    delete: `${BUDGET_SUB_GONE}, \`subcategory_in_use\` (409, entries still use the subcategory; \`count\` carries how many), \`subcategory_last\` (409, the last subcategory cannot be deleted)`,
  },
};
