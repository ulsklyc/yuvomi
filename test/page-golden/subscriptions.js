/**
 * Golden master page: the subscriptions page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 10;

/** The subscription of the seed below that the read and edit states open. */
const VIEW_STREAM = '.subscription-card[data-id="1"] [data-action="view"]';

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/subscriptions/index.js',
  // The app draws the page only inside the budget (budget.js, tab "subscriptions"), so its
  // sheet arrives through budget.css's @import, with the budget's own rules after it.
  style: '/styles/budget.css',
  // Drawn inside the budget: the budget's route decides whether the user only reads it.
  navModule: 'budget',
  states: {
    // Seven subscriptions: due today, overdue, paused, completed, one in USD (the cached
    // rate, the refresh button), one private; over the monthly budget.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // The budget runs in personal mode (visibility-matrix-seed.js): the admin's private
    // subscription is not in the member's list.
    'member': { role: 'member' },
    // The caregiver draws the member's page byte for byte (measured).
    // Reads the budget only: the rows open the read view, no row actions, no tools.
    'member-read': { role: 'member_read' },
    // No budget right, the child's start (CHILD_START_PERMISSIONS) draws the same (measured).
    // render() does not reject, it logs and draws its own load error card.
    'member-none': {
      role: 'member_none',
      console: [/^\[Subscriptions\] load error: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
    },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/budget/subscriptions', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Subscriptions\] load error: ApiError: Internal server error\.$/],
    },
    // The first subscription: an empty list and its call to add one.
    'admin-empty': {
      role: 'admin',
      stubs: [['GET', '/api/v1/budget/subscriptions', { data: { subscriptions: [], summary: null, rates: null } }, 200]],
    },
    // The other order of the tools menu.
    'admin-sort-cost': { role: 'admin', actions: ['.popover-menu__item[data-sort="cost-desc"]'] },
    // The page's own dialogs (plan E3). Subscription 1 is the stream of the seed below.
    'admin-view': { role: 'admin', actions: [VIEW_STREAM] },
    'member-read-view': { role: 'member_read', actions: [VIEW_STREAM] },
    // Edit closes the read view first and opens the dialog once its exit has run (up to
    // MODAL_EXIT_FALLBACK_MS, 400 ms, modal.js): longer than the harness's quiet span, so
    // the trail would settle on the closing sheet. The last step clicks the list title,
    // which does nothing, and waits a second quiet span.
    'admin-edit': { role: 'admin', actions: [VIEW_STREAM, '#subscription-read-edit', '#subscriptions-list-title'] },
    'admin-new': {
      role: 'admin',
      stubs: [['GET', '/api/v1/budget/subscriptions', { data: { subscriptions: [], summary: null, rates: null } }, 200]],
      actions: ['#subscriptions-empty-add'],
    },
    'admin-filters': { role: 'admin', actions: ['#subscriptions-filters'] },
    'admin-settings': { role: 'admin', actions: ['#subscriptions-settings'] },
    'admin-manage': { role: 'admin', actions: ['#subscriptions-manage'] },
  },
};

/** A 1x1 PNG: the card draws a logo instead of the initials. */
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * The admin's subscriptions, the monthly budget and the cached USD rate.
 *
 * Nobody else reads these rows: the budget projects a subscription only through
 * its booking (`budget_entry_id`, left empty here), and reminders and
 * notifications only through a `reminders` row (none here). The categories and
 * payment methods are the defaults of migration 56; no new one, a category
 * carries a budget subcategory. `subscription_settings` is read elsewhere only
 * for its currency, which stays EUR. The rate is fetched an hour and a half
 * before FROZEN_NOW (the cache holds twelve hours and asks the server's Date, the
 * frozen one), so no state ever asks Fixer; nothing else in the seeds is in USD.
 *
 * Fixed stamps instead of SQLite's clock, names without the search token.
 * @param {import('../page-golden-pages.js').SeedOptions} options
 */
export function seed({ db, ids }) {
  const { admin } = ids;
  db.prepare('UPDATE subscription_settings SET monthly_budget = 50 WHERE id = 1').run();
  // `Date` is the golden server's fake here (mock.timers at FROZEN_NOW): the rate stays
  // an hour and a half old whatever day the suite runs on.
  const fetchedAt = new Date(Date.now() - 90 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO subscription_exchange_rates (base_currency, quote_currency, rate, fetched_at)
    VALUES ('EUR', 'USD', 1.08, ?)
  `).run(fetchedAt);

  const insert = db.prepare(`
    INSERT INTO budget_subscriptions
      (name, description, amount, currency, billing_cycle, cycle_interval, next_payment_date, category_id,
       payment_method_id, reminder_days, reminder_enabled, enabled, website_url, logo_data, brand_color, notes,
       account_username, end_type, end_date, occurrence_count, occurrences_done, completed_at,
       created_by, owner_id, visibility, created_at, updated_at)
    VALUES (@name, @description, @amount, @currency, @cycle, @interval, @next, @category,
      @method, @reminderDays, @reminder, @enabled, @website, @logo, @brand, @notes,
      @username, @endType, @endDate, @count, @done, @completedAt,
      @admin, @admin, @visibility, '2026-01-05T08:00:00Z', '2026-01-05T08:00:00Z')
  `);
  /** @param {Record<string, unknown>} fields the columns that differ from the defaults below */
  const row = (fields) => insert.run({
    description: null, currency: 'EUR', cycle: 'monthly', interval: 1, category: null, method: null,
    reminderDays: 3, reminder: 1, enabled: 1, website: null, logo: null, brand: null, notes: null,
    username: null, endType: 'never', endDate: null, count: null, done: 0, completedAt: null,
    visibility: 'shared', admin, ...fields,
  });
  // 1: everything the read view and the edit dialog show.
  row({
    name: 'golden.sub.stream', description: 'golden.sub.stream.desc', amount: 12.99, next: '2026-03-14',
    category: 1, method: 1, brand: '#B91C1C', website: 'https://example.org/golden-stream',
    notes: 'golden.sub.stream.notes', username: 'golden.sub.user',
  });
  // 2: yearly in USD with a logo and a longer reminder.
  row({ name: 'golden.sub.cloud', amount: 99, currency: 'USD', cycle: 'yearly', next: '2026-04-02', category: 2, method: 2, logo: LOGO, reminderDays: 7 });
  // 3: due today, ends after twelve payments, three made.
  row({ name: 'golden.sub.gym', amount: 29.9, next: '2026-03-11', category: 4, method: 6, endType: 'after_count', count: 12, done: 3 });
  // 4: every three months, overdue, no reminder.
  row({ name: 'golden.sub.music', amount: 10.99, interval: 3, next: '2026-03-08', category: 1, reminder: 0 });
  // 5: weekly, paused, no category.
  row({ name: 'golden.sub.news', amount: 2.5, cycle: 'weekly', next: '2026-03-16', enabled: 0 });
  // 6: completed on its end date.
  row({
    name: 'golden.sub.magazine', amount: 4.9, next: '2026-03-28', category: 3, endType: 'on_date',
    endDate: '2026-02-28', done: 6, completedAt: '2026-02-28T08:00:00Z',
  });
  // 7: the admin's private one, ending at the end of the year.
  row({ name: 'golden.sub.private', amount: 4.99, next: '2026-03-20', endType: 'on_date', endDate: '2026-12-31', visibility: 'private' });
}
