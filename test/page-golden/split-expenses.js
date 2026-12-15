/**
 * Golden master page: the split expenses page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 6;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/split-expenses/index.js',
  // The app draws the page only inside the budget (budget.js, tab "split-expenses"), so its
  // sheet arrives through budget.css's @import, with the budget's own rules after it. They
  // style shared parts (the currency select of .budget-amount-field); without them that
  // select keeps the browser's native fill, which differs between macOS and Linux.
  style: '/styles/budget.css',
  // Drawn inside the budget: the budget's route decides whether the user only reads it.
  navModule: 'budget',
  params: { embedded: true },
  states: {
    // Debts in two currencies (golden.group of overview-golden-seed.js, first in the list).
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // Owes instead of being owed.
    'member': { role: 'member' },
    // In no group, may create one.
    'caregiver': { role: 'caregiver' },
    // No budget right; the child draws the same.
    'member-none': { role: 'member_none', rejects: /^ApiError: Du hast keinen Zugriff auf dieses Modul\.$/ },
    // Reads the budget only: the trip of the seed below without tools.
    'member-read': { role: 'member_read' },
    // Bound to one group (visibility-matrix-seed.js).
    'split-guest': { role: 'split_guest' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/split-expenses/groups', { error: 'Internal server error.', code: 500 }, 500]],
      rejects: /^ApiError: Internal server error\.$/,
    },
    'admin-archived': { role: 'admin', actions: ['#split-status-filter [data-tab-id="archived"]'] },
    // The page's own dialogs (plan E3). A new expense opens from the page's own button only
    // standalone (embedded the budget's FAB opens it), so this state keeps that branch drawn.
    'admin-new-expense': { role: 'admin', params: { embedded: false }, actions: ['#split-add-expense'] },
    'admin-expense-view': { role: 'admin', actions: ['[data-expense-id]'] },
    'admin-settle': { role: 'admin', actions: ['#split-settle'] },
    'admin-edit-group': { role: 'admin', actions: ['#split-edit-group'] },
    // The trip of the seed below (id 3): categories, payment, series and history,
    // drawn under its series dialog and under its category filter.
    'admin-edit-recurring': { role: 'admin', actions: ['[data-group-id="3"]', '#split-recurring-list [data-recurring-id]'] },
    'admin-category-filter': { role: 'admin', actions: ['[data-group-id="3"]', '#split-category-filter'] },
  },
};

/**
 * Two groups of the admin's own next to `golden.group` of the overview seed
 * (which keeps its open debts in two currencies and stays first: its stamps
 * come from the SQLite clock, these are fixed and older).
 *
 * A trip with the member (and the member who only reads the budget, as a
 * guest without a share): two expenses in two budget categories (the category
 * filter appears from two on), one paid by each, the payment that evens them
 * out, a monthly series due in 20 days, and the history of all four. Every
 * balance of the trip is zero, so the split balance of the overview stays as
 * it was; the series lies past today, so the scheduler books nothing.
 *
 * An archived group with one expense the admin paid for themself: the archive
 * view draws a group instead of its empty state.
 *
 * Titles without the search token, so the search masters do not see them.
 * The groups get the ids 3 and 4 (after `matrix trip` and `golden.group`).
 * @param {{ db: import('../page-golden-pages.js').Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
export function seed({ db, ids, shift, dates }) {
  const { admin, member } = ids;
  const stamp = (/** @type {number} */ day) => `2026-03-0${day}T10:00:00Z`;
  const insertGroup = db.prepare(`
    INSERT INTO expense_groups (name, description, type, status, archived_at, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `);
  const insertMember = db.prepare(`
    INSERT INTO expense_group_members (group_id, user_id, role, invited_by, joined_at, created_at) VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertExpense = db.prepare(`
    INSERT INTO expenses (group_id, title, amount_minor, currency, converted_amount_minor, converted_currency,
                          payer_id, category, budget_category, split_method, expense_date, created_by, created_at, updated_at)
    VALUES (?, ?, ?, 'EUR', ?, 'EUR', ?, 'general', ?, 'equal', ?, ?, ?, ?) RETURNING id
  `);
  const insertSplit = db.prepare(`
    INSERT INTO expense_splits (expense_id, user_id, amount_minor, currency, created_at) VALUES (?, ?, ?, 'EUR', ?)
  `);
  const insertLedger = db.prepare(`
    INSERT INTO expense_ledger_entries (group_id, source_type, source_id, user_id, counterparty_id, amount_minor, currency, memo, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'EUR', ?, ?, ?)
  `);
  const insertActivity = db.prepare(`
    INSERT INTO expense_activity (group_id, actor_id, type, entity_type, entity_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  /** An expense split equally, with its ledger rows as the route books them. */
  const expense = (/** @type {number} */ group, /** @type {string} */ title, /** @type {number} */ amount,
    /** @type {number} */ payer, /** @type {string} */ category, /** @type {number[]} */ participants, /** @type {number} */ day) => {
    const id = insertExpense.get(group, title, amount, amount, payer, category, shift(dates.today, day - 11), admin, stamp(day), stamp(day)).id;
    const share = amount / participants.length;
    insertLedger.run(group, 'expense', id, payer, null, amount, title, admin, stamp(day));
    for (const user of participants) {
      insertSplit.run(id, user, share, stamp(day));
      insertLedger.run(group, 'expense', id, user, payer, -share, title, admin, stamp(day));
    }
    insertActivity.run(group, admin, 'expense_created', 'expense', id, JSON.stringify({ title, amount_minor: amount, currency: 'EUR' }), stamp(day));
    return id;
  };

  const trip = insertGroup.get('golden.split.trip', 'golden.split.trip.description', 'travel', 'active', null, admin, stamp(1), stamp(1)).id;
  insertMember.run(trip, admin, 'owner', admin, stamp(1), stamp(1));
  insertMember.run(trip, member, 'admin', admin, stamp(1), stamp(1));
  // Reads the budget only: the read-only view of a group (no tools, rows that open for reading).
  insertMember.run(trip, ids.member_read, 'guest', admin, stamp(1), stamp(1));
  // Admin +40 -20 -10, member +20 -20 -10: the member owes 10.00 until the payment.
  expense(trip, 'golden.split.groceries', 4000, admin, 'food', [admin, member], 2);
  expense(trip, 'golden.split.train', 2000, member, 'transport', [admin, member], 3);
  const settlement = db.prepare(`
    INSERT INTO settlements (group_id, payer_id, payee_id, amount_minor, currency, notes, paid_at, created_by, created_at, updated_at)
    VALUES (?, ?, ?, 1000, 'EUR', 'golden.split.payment', ?, ?, ?, ?) RETURNING id
  `).get(trip, member, admin, stamp(4), admin, stamp(4), stamp(4)).id;
  db.prepare(`
    INSERT INTO settlement_entries (settlement_id, from_user_id, to_user_id, amount_minor, currency, created_at) VALUES (?, ?, ?, 1000, 'EUR', ?)
  `).run(settlement, member, admin, stamp(4));
  insertLedger.run(trip, 'settlement', settlement, member, admin, 1000, 'Settlement payment', admin, stamp(4));
  insertLedger.run(trip, 'settlement', settlement, admin, member, -1000, 'Settlement payment', admin, stamp(4));
  insertActivity.run(trip, admin, 'payment_registered', 'settlement', settlement, JSON.stringify({ amount: '10.00', currency: 'EUR' }), stamp(4));
  const nextRun = shift(dates.today, 20);
  const recurring = db.prepare(`
    INSERT INTO recurring_expenses (group_id, title, amount_minor, currency, payer_id, category, budget_category, split_method,
                                    split_snapshot, frequency, next_run_date, anchor_day, created_by, created_at, updated_at)
    VALUES (?, 'golden.split.rent', 6000, 'EUR', ?, 'general', 'housing', 'equal', ?, 'monthly', ?, ?, ?, ?, ?) RETURNING id
  `).get(trip, admin, JSON.stringify({ participants: [admin, member], splits: [] }), nextRun, Number(nextRun.slice(8, 10)),
    admin, stamp(5), stamp(5)).id;
  insertActivity.run(trip, admin, 'recurring_created', 'recurring_expense', recurring,
    JSON.stringify({ title: 'golden.split.rent', frequency: 'monthly' }), stamp(5));

  const archive = insertGroup.get('golden.split.archive', null, 'event', 'archived', stamp(6), admin, stamp(1), stamp(6)).id;
  insertMember.run(archive, admin, 'owner', admin, stamp(1), stamp(1));
  expense(archive, 'golden.split.party', 1500, admin, 'leisure', [admin], 1);
}
