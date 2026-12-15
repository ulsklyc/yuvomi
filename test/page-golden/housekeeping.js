/**
 * Golden master page: the housekeeping page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 9;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/housekeeping/index.js',
  style: '/styles/housekeeping.css',
  states: {
    // The visits tab: the helper checked in, the visits of March, the payment chart
    // (two months with payments, the seed below).
    'admin': { role: 'admin' },
    // The report period moves out of the title row below 1024 px (placeReportPeriod).
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // render() does not reject: it draws its own load error card (mountLoadError).
    'member-none': { role: 'member_none' },
    // Reads only, with amounts: no check-in, no row menus, no FAB.
    'member-read': { role: 'member_read' },
    // Reads only and sees no amounts (CHILD_START_PERMISSIONS): times instead of
    // money, no payment section. The caregiver and the member draw the admin's tab.
    'child': { role: 'child' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/housekeeping/dashboard', { error: 'Internal server error.', code: 500 }, 500]],
    },
    // The other tabs. The report steps back into February: its visits, paid and open.
    'admin-tasks': { role: 'admin', actions: ['.housekeeping-tab[data-tab-id="tasks"]'] },
    'admin-reports': { role: 'admin', actions: ['.housekeeping-tab[data-tab-id="reports"]'] },
    'admin-reports-prev': { role: 'admin', actions: ['.housekeeping-tab[data-tab-id="reports"]', '#housekeeping-report-prev'] },
    // The helper chosen: the visit log of the month beside the list.
    'admin-staff': { role: 'admin', actions: ['.housekeeping-tab[data-tab-id="staff"]', '.housekeeping-staff-row__select'] },
    // May write the module but manage no profile (can_manage): the row opens the
    // profile for reading, no FAB.
    'member-staff': { role: 'member', actions: ['.housekeeping-tab[data-tab-id="staff"]'] },
    // The page's own dialogs (plan E3). Chore 1 is the overdue one of the seed below,
    // visit 4 the hourly one in February.
    'admin-new-task': { role: 'admin', actions: ['.housekeeping-tab[data-tab-id="tasks"]', '#housekeeping-fab'] },
    'admin-edit-task': { role: 'admin', actions: ['.housekeeping-tab[data-tab-id="tasks"]', '[data-edit-task="1"]'] },
    'admin-visit-report': { role: 'admin', actions: ['.housekeeping-tab[data-tab-id="reports"]', '#housekeeping-report-prev', '[data-open-visit="4"]'] },
    'admin-edit-worker': { role: 'admin', actions: ['.housekeeping-tab[data-tab-id="staff"]', '[data-edit-worker]'] },
  },
};

/**
 * February for the helper of the overview seed (overview-golden-seed.js: the
 * helper's profile, a finished unpaid visit on the 1st of March and the visit
 * running since an hour): a paid visit at the daily rate with extras, one at
 * an hourly rate and one unpaid. Two months with payments draw the payment
 * chart instead of its sentence, and the report steps back into February.
 * No visit in March and none later than the overview's: the overview's tile
 * counts the visits of the running month and names the last one
 * (housekeeping-slices.ts), and its master must not move. No new person
 * either: a worker is a users row, and contacts, birthdays, the shift plan
 * and the calendar read those.
 *
 * Four chores of the household, one overdue, one due today, one done in time
 * and one never done.
 *
 * The visits get the ids 3 to 5 (after the overview's two), the chores 1 to 4.
 * Names without the search token, so the search masters do not see them.
 * @param {{ db: import('../page-golden-pages.js').Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
export function seed({ db, ids, shift, dates }) {
  const { admin } = ids;
  const worker = db.prepare('SELECT id FROM housekeeping_workers ORDER BY id LIMIT 1').get().id;

  const insertVisit = db.prepare(`
    INSERT INTO housekeeping_work_sessions (check_in, check_out, daily_rate, extras, paid_at, rate_type, hourly_rate,
                                            minutes_worked, worker_id, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertVisit.run('2026-02-03T07:00:00.000Z', '2026-02-03T11:30:00.000Z', 40, 5, '2026-02-28T17:00:00.000Z', 'daily', 0, null, worker, admin);
  insertVisit.run('2026-02-17T08:00:00.000Z', '2026-02-17T11:00:00.000Z', 45, 0, null, 'hourly', 15, 180, worker, admin);
  insertVisit.run('2026-02-24T07:30:00.000Z', '2026-02-24T12:00:00.000Z', 40, 0, null, 'daily', 0, null, worker, admin);

  const insertChore = db.prepare(`
    INSERT INTO housekeeping_decay_tasks (name, area, frequency_days, last_completed, created_by) VALUES (?, ?, ?, ?, ?)
  `);
  const doneOn = (/** @type {number} */ daysAgo) => `${shift(dates.today, -daysAgo)}T09:00:00.000Z`;
  insertChore.run('golden.chore.windows', 'golden.area.living', 14, doneOn(20), admin);
  insertChore.run('golden.chore.floor', 'golden.area.kitchen', 7, doneOn(7), admin);
  insertChore.run('golden.chore.bath', 'golden.area.bath', 7, doneOn(2), admin);
  insertChore.run('golden.chore.oven', 'golden.area.kitchen', 30, null, admin);
}
