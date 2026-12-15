/**
 * Golden master page: the tasks page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 4;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/tasks/index.js',
  style: '/styles/tasks.css',
  states: {
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    'member': { role: 'member' },
    'child': { role: 'child' },
    'caregiver': { role: 'caregiver' },
    'member-none': {
      role: 'member_none',
      console: [/^\[Tasks\] Ladefehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
    },
    'display': { role: 'display' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/tasks', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Tasks\] Ladefehler: ApiError: Internal server error\.$/],
    },
    // The other views (the list, grouped by category, is the default).
    'admin-kanban': { role: 'admin', actions: ['[data-view="kanban"]'] },
    'admin-history': { role: 'admin', actions: ['[data-view="history"]'] },
    // The page's own dialogs (plan E3).
    'admin-filters': { role: 'admin', actions: ['#tasks-filter-btn'] },
    'admin-detail': { role: 'admin', actions: ['[data-action="open-task"][data-id="26"]'] },
    'admin-new-task': { role: 'admin', actions: ['#fab-new-task'] },
    'admin-new-task-more': { role: 'admin', actions: ['#fab-new-task', '#task-form .form-advanced__summary'] },
    // The yearly series of the seed below, which starts later: "planned" on
    // (the filter sheet closed again), then recurrence, assignee and reminder drawn filled.
    'admin-edit-series': {
      role: 'admin',
      actions: ['#tasks-filter-btn', '[data-filter-future]', '#tasks-filter-btn',
        '[data-action="open-task"][data-id="41"]', '#detail-pane-edit'],
    },
  },
};

/**
 * One yearly series of the admin's own with a reminder: the edit dialog of the
 * tasks page then draws its recurrence and reminder fields filled. It starts in
 * 30 days, so the task scope keeps it out of every count of the overview
 * (`openTaskCount` counted it as an open task) and out of the default list: the
 * state that edits it switches on "planned" first. Due in 60 days, the reminder
 * a day before: past every window the calendar month draws. Not a `goldkiwi`
 * title, so the search masters do not see it either.
 * @param {{ db: import('../page-golden-pages.js').Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
export function seed({ db, ids, shift, dates }) {
  const admin = ids.admin;
  const task = db.prepare(`
    INSERT INTO tasks (title, category, priority, status, start_date, due_date, due_time, is_recurring, recurrence_rule, visibility, created_by)
    VALUES ('golden.task.yearly', 'household', 'medium', 'open', ?, ?, '09:00', 1, 'FREQ=YEARLY', 'private', ?) RETURNING id
  `).get(shift(dates.today, 30), shift(dates.today, 60), admin).id;
  db.prepare('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(task, admin);
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)
  `).run(task, `${shift(dates.today, 59)}T09:00:00.000Z`, admin);
}
