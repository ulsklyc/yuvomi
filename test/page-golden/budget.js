/**
 * Golden master page: the budget page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *
 * WHAT THE SEEDS BEFORE IT ALREADY HOLD. The matrix runs the budget in personal mode
 * (the scope switch Mine/Household) with three rows per owner on today, one of each
 * visibility; the overview seed gives the admin an income and seven expenses in March,
 * the food plan and the savings goal, and the member a zero expense, a pending one and
 * a transfer pair (test/overview-golden-seed.js). The overview reads the budget only in
 * the running month (services/budget-slices.ts) and searches titles for its tokens, so
 * every row below lies outside March and carries none of them.
 *
 * READING WRITES. GET /api/v1/budget?month= materialises the series occurrences of the
 * month it reads (generateRecurringInstances, server/routes/budget/entries.js). The one
 * series below runs every three months from 2025-11-20: no occurrence in March, the
 * February one is seeded, so every read the states make writes nothing. No other GET
 * route of the page writes (summary, meta, plans, stats, loans, accounts only read).
 *
 * ACCOUNTS ARE STUBBED. A budget account is no row of this page alone: the subscriptions
 * page lists the accounts in its dialogs (GET /api/v1/budget/subscriptions/meta,
 * listAccounts), and a seeded one would draw a new field in their masters. The accounts
 * tab therefore reads a stubbed answer, shaped like the server's (listAccounts +
 * netWorthSummary in server/routes/budget/helpers.js); the seeded rows carry no account.
 *
 * EIGHTEEN STATES, three over the cap of plan E3 (agreed with the coordination, as for
 * tasks and documents): budget.js is the largest page (6,754 lines), and accounts and
 * loans are blocks of their own that the cut moves; without the account dialog, the
 * statement and the loan report they would have no net.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 15;

/** The February occurrence of the insurance series (the seed below). */
const SERIES_ROW = '.budget-entry[data-id="26"]';
/** The member's outgoing transfer of the overview seed (test/overview-golden-seed.js). */
const TRANSFER_ROW = '.budget-entry[data-id="20"]';
/** A click that does nothing: the page title. */
const PAGE_TITLE = '.budget-nav .page-toolbar__title';

const STAMP = '2026-02-01T08:00:00Z';

/**
 * One account as GET /api/v1/budget/accounts?include_archived=1 answers it.
 * @param {Record<string, unknown>} fields the columns that differ from the defaults below
 */
const account = (fields) => ({
  type: 'checking', starting_balance: 0, currency: null, color: null, archived: 0, created_by: 1,
  created_at: STAMP, updated_at: STAMP, credit_bank: null, credit_limit: null, available_limit: null,
  entry_count: 0, ...fields,
});

/**
 * A checking account, a credit card with its limit, a depot in dollars (the net worth
 * becomes an approximation at the cached rate) and an archived cash box.
 */
const ACCOUNTS = {
  data: {
    accounts: [
      account({ id: 1, name: 'golden.account.giro', starting_balance: 1200, current_balance: 1450.2, projected_balance: 1365.2, color: '#2563EB', sort_order: 0, entry_count: 12 }),
      account({
        id: 2, name: 'golden.account.card', type: 'credit', current_balance: -312.4, projected_balance: -312.4, color: '#DB2777',
        sort_order: 1, credit_bank: 'golden.bank', credit_limit: 2000, available_limit: 1687.6, entry_count: 5,
      }),
      account({ id: 3, name: 'golden.account.depot', type: 'investment', starting_balance: 2500, current_balance: 2500, projected_balance: 2500, currency: 'USD', sort_order: 2 }),
      account({ id: 4, name: 'golden.account.cash', type: 'cash', starting_balance: 50, current_balance: 50, projected_balance: 50, archived: 1, sort_order: 3, entry_count: 1 }),
    ],
    net_worth: 3452.61,
    net_worth_approx: true,
    net_worth_rates_at: '2026-03-11T08:00:00.000Z',
    net_worth_by_currency: [{ currency: 'EUR', amount: 1137.8 }, { currency: 'USD', amount: 2500 }],
  },
};

/**
 * One entry as GET /api/v1/budget answers it (measured on the golden server: the row,
 * its creator, the loan and transfer columns, the responsible users and attachments).
 * @param {Record<string, unknown>} fields the columns that differ from the defaults below
 */
const entry = (fields) => ({
  subcategory: '', is_recurring: 0, recurrence_rule: null, created_by: 1, created_at: STAMP, updated_at: STAMP,
  recurrence_parent_id: null, recurrence_interval: 'monthly', recurrence_virtual: 0, recurrence_full_amount: null,
  account_id: 1, owner_id: 1, visibility: 'private', recurrence_interval_count: 1, recurrence_confirm: 0, is_pending: 0,
  transfer_entry_id: null, creator_name: 'Admin', transfer_account_id: null, loan_payment_id: null, loan_id: null,
  loan_installment_number: null, loan_title: null, loan_borrower: null, responsible_users: [], attachments: [], ...fields,
});

/**
 * The statement of the checking account in March: the salary, the rent and the transfer
 * to the credit card, with the summary the server gives for them under the account filter
 * (`transfers_in` only there). Stubbed by path, so the month read before the drill-down
 * gets the same answer; only the statement draws it.
 */
const STATEMENT = {
  data: [
    entry({ id: 903, title: 'golden.budget.rent', amount: -950, category: 'housing', subcategory: 'rent_mortgage', date: '2026-03-09' }),
    entry({
      id: 901, title: 'golden.budget.card', amount: -300, category: 'financial_other', subcategory: 'saving', date: '2026-03-05',
      transfer_entry_id: 902, transfer_account_id: 2,
    }),
    entry({ id: 900, title: 'golden.budget.salary', amount: 1800, category: 'Erwerbseinkommen', date: '2026-03-02', visibility: 'shared' }),
  ],
};
const STATEMENT_SUMMARY = {
  data: {
    month: '2026-03', income: 1800, expenses: -950, balance: 850,
    byCategory: [
      { category: 'Erwerbseinkommen', income: 1800, expenses: 0, total: 1800 },
      { category: 'housing', income: 0, expenses: -950, total: -950 },
      { category: 'financial_other', transfers: 300, income: 0, expenses: 0, total: 0 },
    ],
    transfers: 300, transfers_in: 0, pending: { count: 0, income: 0, expenses: 0 },
  },
};

/** @type {[string, string, unknown, number]} */
const ACCOUNTS_STUB = ['GET', '/api/v1/budget/accounts', ACCOUNTS, 200];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/budget/index.js',
  style: '/styles/budget.css',
  states: {
    // March, scope Mine: the overview's income and seven expenses, the category bars,
    // the comparison with February (the seed below), the list tools.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // A pending expense with its confirm button, a zero expense, a transfer pair.
    'member': { role: 'member' },
    // An empty month that may be written: the empty list with its call to add an entry.
    'caregiver': { role: 'caregiver' },
    // Reads only, scope Household: the other owners' shared rows (titles) and
    // shared_amount rows (masked), no confirm, no tools.
    'member-read-household': { role: 'member_read', actions: ['.budget-scope [data-tab-id="household"]'] },
    // No budget right: meta, month and accounts answer 403, render() logs them and draws
    // its own load error card. The child's start (CHILD_START_PERMISSIONS: budget none)
    // draws the same, markup and styles byte for byte (measured), so it has no state.
    'member-none': {
      role: 'member_none',
      console: [
        /^\[Budget\] meta Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/,
        /^\[Budget\] loadMonth Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/,
        /^\[Budget\] loadAccounts Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/,
      ],
    },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/budget', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Budget\] loadMonth Fehler: ApiError: Internal server error\.$/],
    },
    // February: the series occurrence with its responsible member, the pending repair,
    // the salary, a masked-amount row of the admin's own.
    'admin-february': { role: 'admin', actions: ['#budget-prev'] },
    // The tabs (`?tab=` opens them, as the overview's links do).
    'admin-accounts': { role: 'admin', path: '/budget?tab=accounts', stubs: [ACCOUNTS_STUB] },
    // The credit card's dialog: bank and limit besides the common fields.
    'admin-account-edit': { role: 'admin', path: '/budget?tab=accounts', stubs: [ACCOUNTS_STUB], actions: ['.budget-account [data-edit="2"]'] },
    // From the account's read view to its statement: the list filtered to the account,
    // the account chip that leads back to the accounts (the read view closes first, so
    // the trail ends on the quiet title click like the edit states).
    'admin-account-statement': {
      role: 'admin',
      path: '/budget?tab=accounts',
      stubs: [ACCOUNTS_STUB, ['GET', '/api/v1/budget', STATEMENT, 200], ['GET', '/api/v1/budget/summary', STATEMENT_SUMMARY, 200]],
      actions: ['.budget-account__main[data-drill="1"]', '#budget-account-read-statement', PAGE_TITLE],
    },
    'admin-plan': { role: 'admin', path: '/budget?tab=plan' },
    'admin-loans': { role: 'admin', path: '/budget?tab=loans' },
    // The borrowed loan's report: payments made, the due day, what is left.
    'admin-loan-report': { role: 'admin', path: '/budget?tab=loans', actions: ['.budget-loan-card__open[data-loan-id="2"]'] },
    'admin-reports': { role: 'admin', path: '/budget?tab=reports' },
    // The page's own dialogs (plan E3): a new entry, a series occurrence and a transfer
    // opened for editing from their read view. Edit closes the read view and opens the
    // dialog once its exit has run (up to MODAL_EXIT_FALLBACK_MS, 400 ms, modal.js):
    // longer than the harness's quiet span, so the trail would settle on the closing
    // sheet. The last step clicks the page title, which does nothing, and waits a second
    // quiet span (the same detour as subscriptions/admin-edit, #3212).
    'admin-new': { role: 'admin', actions: ['#fab-new-budget'] },
    'admin-series-edit': { role: 'admin', actions: ['#budget-prev', SERIES_ROW, '#budget-read-edit', PAGE_TITLE] },
    'member-transfer-edit': { role: 'member', actions: [TRANSFER_ROW, '#budget-read-edit', PAGE_TITLE] },
    // Not drawn (the cap of 15 states): the tabs Subscriptions and Split, which draw the
    // pages that hold their own masters (test/page-golden/subscriptions.js,
    // split-expenses.js) inside the budget; the dialogs of an account, a loan, a plan
    // and the categories; the ledger search; an account's statement.
  },
};

/**
 * Loans, the admin's February and the insurance series. Fixed stamps, names without the
 * overview's search tokens; nobody but this page reads loans, series or February.
 * @param {import('../page-golden-pages.js').SeedOptions} options
 */
export function seed({ db, ids }) {
  const { admin, member } = ids;
  /** @param {unknown} result @returns {number} */
  const rowId = (result) => Number(/** @type {{ lastInsertRowid: number | bigint }} */ (result).lastInsertRowid);

  // ---- Loans: one lent without interest (two of six paid), one borrowed with a due day.
  const loan = db.prepare(`
    INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, notes, status,
      created_by, owner_id, visibility, direction, due_day, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, 'shared', ?, ?, ?, ?)
  `);
  const payment = db.prepare(`
    INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const bike = rowId(loan.run('golden.loan.bike', 'golden.borrower', 600, 6, '2026-01', 'golden.loan.notes', admin, admin, 'lent', null, STAMP, STAMP));
  payment.run(bike, 1, 100, '2026-01-28', admin, STAMP);
  payment.run(bike, 2, 100, '2026-02-27', admin, STAMP);
  const car = rowId(loan.run('golden.loan.car', 'golden.lender', 2400, 24, '2025-12', null, admin, admin, 'borrowed', 15, STAMP, STAMP));
  payment.run(car, 1, 100, '2025-12-15', admin, STAMP);
  payment.run(car, 2, 100, '2026-01-15', admin, STAMP);
  payment.run(car, 3, 100, '2026-02-15', admin, STAMP);

  // ---- The admin's February.
  const entry = db.prepare(`
    INSERT INTO budget_entries (title, amount, category, subcategory, date, is_recurring, recurrence_interval,
      recurrence_interval_count, recurrence_parent_id, created_by, owner_id, visibility, is_pending, created_at, updated_at)
    VALUES (@title, @amount, @category, @subcategory, @date, @recurring, 'monthly', @count, @parent,
      @admin, @admin, @visibility, @pending, @stamp, @stamp)
  `);
  /** @param {Record<string, unknown>} fields the columns that differ from the defaults below */
  const row = (fields) => rowId(entry.run({
    subcategory: '', recurring: 0, count: 1, parent: null, visibility: 'private', pending: 0, admin, stamp: STAMP, ...fields,
  }));
  const responsible = db.prepare('INSERT INTO budget_entry_responsibles (entry_id, user_id) VALUES (?, ?)');

  // A series every three months from 2025-11-20 (the anchor), the member responsible.
  const insurance = { title: 'golden.budget.insurance', amount: -240, category: 'financial_other', subcategory: 'insurance_other' };
  // The anchor's insert writes the definition (trigger trg_budget_series_on_insert,
  // start day = the anchor's date); only its clock stamps are fixed here.
  const anchor = row({ ...insurance, date: '2025-11-20', recurring: 1, count: 3 });
  db.prepare('UPDATE budget_series SET created_at = ?, updated_at = ? WHERE anchor_id = ?').run(STAMP, STAMP, anchor);
  db.prepare('INSERT INTO budget_series_responsibles (anchor_id, user_id) VALUES (?, ?)').run(anchor, member);
  // Its February occurrence, as generateRecurringInstances writes it.
  responsible.run(row({ ...insurance, date: '2026-02-20', parent: anchor }), member);

  row({ title: 'golden.budget.salary', amount: 1800, category: 'Erwerbseinkommen', date: '2026-02-02', visibility: 'shared' });
  row({ title: 'golden.budget.groceries', amount: -64.3, category: 'food', subcategory: 'groceries', date: '2026-02-12', visibility: 'shared_amount' });
  const repair = row({ title: 'golden.budget.repair', amount: -85, category: 'housing', subcategory: 'renovation_maintenance', date: '2026-02-26', pending: 1 });
  responsible.run(repair, admin);
  responsible.run(repair, member);
}
