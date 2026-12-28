/**
 * Golden master page: the health page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 3;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/health/index.js',
  style: '/styles/health.css',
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
      console: [/^\[Health\] overview mount error: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
    },
    'admin-error': {
      role: 'admin',
      // The summary fails first, then the area route the page falls back to.
      stubs: [
        ['GET', '/api/v1/health/summary', { error: 'Internal server error.', code: 500 }, 500],
        ['GET', '/api/v1/health/vitals', { error: 'Internal server error.', code: 500 }, 500],
      ],
      console: [/^\[Health\] overview mount error: ApiError: Internal server error\.$/],
    },
    // The areas without a dialog state of their own (the overview is the default).
    'admin-fasting': { role: 'admin', actions: ['[data-md-id="fasting"]'] },
    'admin-prevention': { role: 'admin', actions: ['[data-md-id="prevention"]'] },
    'admin-activity': { role: 'admin', actions: ['[data-md-id="activity"]'] },
    'admin-nutrition': { role: 'admin', actions: ['[data-md-id="nutrition"]'] },
    // The page's own dialogs (plan E3), each over its area: the area is drawn with it.
    'admin-vital-new': { role: 'admin', actions: ['[data-md-id="vitals"]', '#health-fab'] },
    'admin-med-plan': { role: 'admin', actions: ['[data-md-id="meds"]', '[data-med-edit="1"]'] },
    'admin-lab-new': { role: 'admin', actions: ['[data-md-id="labs"]', '#health-fab'] },
    'admin-cycle-log': { role: 'admin', actions: ['[data-md-id="cycle"]', '#health-fab'] },
  },
};

/**
 * Vitals over the last two weeks (blood pressure with pulse, weight, glucose),
 * one lab report with a value out of range, three cycles with a day log, and
 * two prevention records with their next due dates.
 * @param {{ db: import('../page-golden-pages.js').Database, ids: Record<string, number>,
 *           shift: (key: string, days: number) => string,
 *           dates: { today: string } }} options
 */
export function seed({ db, ids, shift, dates }) {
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
