/**
 * Module: Seed extension for the page golden master (test/test-page-golden.js)
 * Purpose: the matrix seed and the overview extras fill what the overview and
 *          the search read. A page reads more: the health page draws vitals,
 *          lab reports, the cycle and prevention, which no reader of
 *          `GET /dashboard` or `GET /search` touches; the tasks page draws a
 *          series with its reminder in its edit dialog. Without rows there the
 *          master of each of these areas holds only its empty state, and a cut
 *          could break the charts, the tables, the due list and the recurrence
 *          fields unseen.
 *
 * The rows belong to the admin (private), so the other roles keep drawing the
 * page without them: their masters show what a person without such data sees.
 * They come straight into the database, like the matrix seed: the reminders a
 * write through the routes would add (cycle and prevention reminders) would
 * otherwise show up in the calendar and on the overview.
 *
 * It runs after `seedOverviewExtras()` on the same database and only inserts;
 * no id of an earlier row moves.
 */

/**
 * The statements this seed uses; `get` only on an INSERT ... RETURNING id.
 * @typedef {{ prepare: (sql: string) => { run: (...params: unknown[]) => unknown, get: (...params: unknown[]) => { id: number } } }} Database
 */

/**
 * @param {{ db: Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
export function seedPageExtras({ db, ids, shift, dates }) {
  seedHealthPage({ db, ids, shift, dates });
  seedTasksPage({ db, ids, shift, dates });
  seedDocumentsPage({ db, ids });
}

/**
 * Vitals over the last two weeks (blood pressure with pulse, weight, glucose),
 * one lab report with a value out of range, three cycles with a day log, and
 * two prevention records with their next due dates.
 * @param {{ db: Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
function seedHealthPage({ db, ids, shift, dates }) {
  const admin = ids.admin;
  const day = (/** @type {number} */ offset) => shift(dates.today, offset);

  const insertVital = db.prepare(`
    INSERT INTO health_vitals (user_id, type, value_num, value_num2, value_num3, unit, measured_at, visibility)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'private')
  `);
  // Distinct values a day, so the chart, the trend and the latest reading
  // each decide something.
  [[-13, 132, 86, 74], [-9, 128, 84, 70], [-5, 125, 81, 68], [-2, 121, 79, 66], [0, 118, 77, 64]]
    .forEach(([offset, sys, dia, pulse]) => insertVital.run(admin, 'bp', sys, dia, pulse, 'mmHg', `${day(offset)}T07:30`));
  [[-12, 81.4], [-6, 80.9], [-1, 80.2]]
    .forEach(([offset, kg]) => insertVital.run(admin, 'weight', kg, null, null, 'kg', `${day(offset)}T07:15`));
  insertVital.run(admin, 'glucose', 96, null, null, 'mg/dL', `${day(-3)}T08:00`);

  const report = db.prepare(`
    INSERT INTO health_lab_reports (user_id, report_date, lab_name, visibility) VALUES (?, ?, 'golden.lab', 'private') RETURNING id
  `).get(admin, day(-20)).id;
  const insertResult = db.prepare(`
    INSERT INTO health_lab_results (report_id, analyte, value_num, unit, ref_low, ref_high, flag) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertResult.run(report, 'golden.ldl', 162, 'mg/dL', null, 130, 'high');
  insertResult.run(report, 'golden.hba1c', 5.4, '%', 4, 5.7, 'normal');
  insertResult.run(report, 'golden.ferritin', 18, 'ng/mL', 30, 400, 'low');

  const insertPeriod = db.prepare(`
    INSERT INTO cycle_periods (user_id, start_date, end_date, visibility) VALUES (?, ?, ?, 'private')
  `);
  // Cycles of 28 and 29 days; the last one started 9 days ago.
  [[-66, -62], [-37, -33], [-9, -5]].forEach(([start, end]) => insertPeriod.run(admin, day(start), day(end)));
  db.prepare(`
    INSERT INTO cycle_day_logs (user_id, log_date, flow, mood, visibility) VALUES (?, ?, 'light', 'calm', 'private')
  `).run(admin, day(-7));

  const insertType = db.prepare(`
    INSERT INTO health_prevention_types (name, kind, default_interval_months, icon, sort_order) VALUES (?, ?, ?, ?, ?) RETURNING id
  `);
  const tetanus = insertType.get('golden.tetanus', 'vaccination', 120, 'syringe', 1).id;
  const dental = insertType.get('golden.dental', 'checkup', 6, 'stethoscope', 2).id;
  const insertRecord = db.prepare(`
    INSERT INTO health_prevention_records (user_id, type_id, given_on, dose_number, visibility, created_by)
    VALUES (?, ?, ?, ?, 'private', ?)
  `);
  insertRecord.run(admin, tetanus, day(-1200), 3, admin);
  // Due in about 80 days: its reminder (30 days before) lies past every window
  // the overview and the calendar draw, so their masters stay as they were.
  insertRecord.run(admin, dental, day(-100), null, admin);
}

/**
 * One yearly series of the admin's own with a reminder: the edit dialog of the
 * tasks page then draws its recurrence and reminder fields filled. It starts in
 * 30 days, so the task scope keeps it out of every count of the overview
 * (`openTaskCount` counted it as an open task) and out of the default list: the
 * state that edits it switches on "planned" first. Due in 60 days, the reminder
 * a day before: past every window the calendar month draws. Not a `goldkiwi`
 * title, so the search masters do not see it either.
 * @param {{ db: Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
function seedTasksPage({ db, ids, shift, dates }) {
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

/**
 * A folder with a subfolder and two documents of the admin's own: one in the
 * subfolder, about the member, with a description and a category of its own;
 * one in the parent folder. The folder browser, the breadcrumb, the category
 * and person facets and the edit dialog then draw something filled. Small
 * fixed contents, fixed stamps (no SQLite clock); names without the search
 * token, so the search masters do not see them; no expiry, so the overview
 * countdowns stay as they were.
 * @param {{ db: Database, ids: Record<string, number> }} options
 */
function seedDocumentsPage({ db, ids }) {
  const admin = ids.admin;
  const stamp = '2026-02-20T10:00:00Z';
  const insertFolder = db.prepare(`
    INSERT INTO family_document_folders (name, parent_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?) RETURNING id
  `);
  const folder = insertFolder.get('golden.folder', null, admin, stamp, stamp).id;
  const subfolder = insertFolder.get('golden.subfolder', folder, admin, stamp, stamp).id;
  const insertDocument = db.prepare(`
    INSERT INTO family_documents (name, description, category, visibility, original_name, mime_type, file_size, content_data,
                                  created_by, created_at, updated_at, folder_id, subject_user_id)
    VALUES (?, ?, ?, 'private', ?, 'text/plain', ?, ?, ?, ?, ?, ?, ?)
  `);
  const content = Buffer.from('golden\n', 'utf8');
  insertDocument.run('golden.policy', 'golden.policy.description', 'insurance', 'golden-policy.txt', content.length, content,
    admin, stamp, stamp, subfolder, ids.member);
  insertDocument.run('golden.receipt', null, 'warranty', 'golden-receipt.txt', content.length, content,
    admin, stamp, stamp, folder, null);
}
