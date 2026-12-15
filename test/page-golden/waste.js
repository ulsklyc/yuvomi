/**
 * Golden master page: the waste collection page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 8;

const EMPTY = { data: [] };

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/waste/index.js',
  // The router loads /styles/<module>.css for /waste; the sheet imports nothing.
  style: '/styles/waste.css',
  states: {
    // Waste is the household's: member and caregiver write like the admin and draw the
    // admin's page byte for byte. No display state: a display has no waste scope.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // A child starts with waste 'read' (CHILD_START_PERMISSIONS): no tools, no row menus,
    // and the sources without their URL and error (redactSourceForReader). member_read
    // draws the same.
    'child': { role: 'child' },
    'member-none': { role: 'member_none' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/waste/types', { error: 'Internal server error.', code: 500 }, 500]],
    },
    // The first run: the overview seed already holds waste types, so the empty page
    // comes from empty answers.
    'admin-onboarding': {
      role: 'admin',
      stubs: [
        ['GET', '/api/v1/waste/types', EMPTY, 200],
        ['GET', '/api/v1/waste/schedules', EMPTY, 200],
        ['GET', '/api/v1/waste/occurrences', EMPTY, 200],
        ['GET', '/api/v1/waste/sources', EMPTY, 200],
      ],
    },
    // The later pickups of each type, folded under the first one.
    'admin-upcoming-rest': { role: 'admin', actions: ['[data-action="toggle-upcoming-rest"]'] },
    // The page's own dialogs (plan E3), on the rows of the seed below: type 11 residual
    // waste, schedule 3 the last Friday, one-off pickup 2 the glass, source 1 the file.
    'admin-edit-type': { role: 'admin', actions: ['[data-action="edit-type"][data-id="11"]'] },
    'admin-new-schedule': { role: 'admin', actions: ['#waste-fab-new-pickup'] },
    'admin-edit-schedule': { role: 'admin', actions: ['[data-action="edit-schedule"][data-id="3"]'] },
    'admin-edit-pickup': { role: 'admin', actions: ['[data-action="edit-pickup"][data-id="2"]'] },
    'admin-move-occurrence': {
      role: 'admin',
      actions: ['.waste-occurrence-row[data-date="2026-04-14"] [data-action="move-occurrence"]'],
    },
    'admin-import': { role: 'admin', actions: ['.popover-menu__item[data-action="open-import"]'] },
    'admin-source': { role: 'admin', actions: ['[data-action="open-source"][data-id="1"]'] },
    'admin-reminders': { role: 'admin', actions: ['.popover-menu__item[data-action="open-reminder-settings"]'] },
  },
};

/**
 * Waste types, schedules, pickups and import sources of the household, all
 * AFTER 11 April. Waste has no row rule: every role reads every row, and the
 * calendar masters read /waste/occurrences up to 11 April, the overview today
 * and tomorrow. Rows in those windows would move their masters.
 *
 * Residual waste every second Tuesday from 14 April (the import of the file
 * source falls on the same first Tuesday: one row with two origins), the
 * pickup of 28 April moved to the Wednesday, the one of 12 May skipped; paper
 * on the 20th of each month; organic waste on the last Friday; glass once,
 * with a note; packaging only from the file source; bulky waste without any
 * date; an old type archived. A file source with two mapped labels and a URL
 * source whose last fetch failed (its next attempt lies far out, so the
 * source scheduler never fetches during the suite). The admin's reminder for
 * residual waste is switched off with its own lead time: an enabled one would
 * make the reminder sync write reminders.
 *
 * Fixed stamps instead of SQLite's clock, names without the search token.
 * @param {import('../page-golden-pages.js').SeedOptions} options
 */
export function seed({ db, ids }) {
  const { admin } = ids;
  const insertType = db.prepare(`
    INSERT INTO waste_types (name, icon, color, archived, sort_order, created_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING id
  `);
  const residual = insertType.get('golden.waste.residual', 'trash-2', '#6B7280', 0, 1, admin).id;
  const paper = insertType.get('golden.waste.paper', 'newspaper', '#3B82F6', 0, 2, admin).id;
  const organic = insertType.get('golden.waste.organic', 'leaf', '#8B5A2B', 0, 3, admin).id;
  const glass = insertType.get('golden.waste.glass', 'wine', '#10B981', 0, 4, admin).id;
  const packaging = insertType.get('golden.waste.packaging', 'package', '#EAB308', 0, 5, admin).id;
  insertType.get('golden.waste.bulky', 'sofa', '#A855F7', 0, 6, admin);
  insertType.get('golden.waste.old', 'trash', '#EF4444', 1, 7, admin);

  const insertSchedule = db.prepare(`
    INSERT INTO waste_schedules (type_id, recurrence_kind, anchor_date, interval, weekdays, month_day, valid_until, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `);
  const biweekly = insertSchedule.get(residual, 'weekly', '2026-04-14', 2, 'TU', null, '2026-06-30', admin).id;
  insertSchedule.get(paper, 'monthly_fixed_day', '2026-04-20', 1, null, 20, null, admin);
  insertSchedule.get(organic, 'monthly_ordinal_weekday', '2026-04-24', 1, 'FR', -1, null, admin);
  const insertOverride = db.prepare(`
    INSERT INTO waste_schedule_overrides (schedule_id, original_date, replacement_date, note) VALUES (?, ?, ?, ?)
  `);
  insertOverride.run(biweekly, '2026-04-28', '2026-04-29', null);
  insertOverride.run(biweekly, '2026-05-12', null, null);

  db.prepare('INSERT INTO waste_one_off_pickups (type_id, date, note, created_by) VALUES (?, ?, ?, ?)')
    .run(glass, '2026-05-05', 'golden.waste.glass.note', admin);

  const insertSource = db.prepare(`
    INSERT INTO waste_sources (kind, name, content_hash, coverage_start, coverage_end, last_import_at, last_success_at,
      last_error, url, refresh_interval_minutes, next_attempt_at, consecutive_failures, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-03-01T08:00:00Z', '2026-03-01T08:00:00Z') RETURNING id
  `);
  const file = insertSource.get('file', 'golden.waste.source.file', 'golden-hash-file', '2026-04-01', '2026-12-31',
    '2026-03-01T08:00:00Z', '2026-03-01T08:00:00Z', null, null, 1440, null, 0, admin).id;
  insertSource.get('url', 'golden.waste.source.url', 'golden-hash-url', null, null,
    null, null, 'HTTP 404', 'https://example.org/golden-waste.ics', 1440, '2027-01-01T00:00:00Z', 3, admin);
  const insertMapping = db.prepare(`
    INSERT INTO waste_source_mappings (source_id, original_label, normalized_label) VALUES (?, ?, ?) RETURNING id
  `);
  const insertMappingType = db.prepare('INSERT INTO waste_source_mapping_types (mapping_id, type_id) VALUES (?, ?)');
  insertMappingType.run(insertMapping.get(file, 'golden.label.residual', 'golden.label.residual').id, residual);
  insertMappingType.run(insertMapping.get(file, 'golden.label.packaging', 'golden.label.packaging').id, packaging);
  const insertImported = db.prepare(`
    INSERT INTO waste_imported_pickups (source_id, type_id, identity_key, original_summary, date_key) VALUES (?, ?, ?, ?, ?)
  `);
  insertImported.run(file, residual, 'golden-residual-0414', 'golden.label.residual', '2026-04-14');
  for (const date of ['2026-04-16', '2026-04-30', '2026-05-14']) {
    insertImported.run(file, packaging, `golden-packaging-${date}`, 'golden.label.packaging', date);
  }

  db.prepare(`
    INSERT INTO waste_reminder_settings (user_id, type_id, enabled, offset_days, delivery_time) VALUES (?, ?, 0, 2, '19:00')
  `).run(admin, residual);
}
