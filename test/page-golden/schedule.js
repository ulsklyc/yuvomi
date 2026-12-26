/**
 * Golden master page: the shift schedule (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 *
 * WHAT OTHER PAGES READ OF THE SCHEDULE, AND WHY THE SEED LIES IN JUNE.
 *   - GET /schedule/entries (every calendar master, all members at once) resolves patterns,
 *     overrides and extras into the days of its window; the widest window the calendar
 *     masters read runs from 2026-01-25 to 2026-05-03. One resolved day of the seed in
 *     there would put a shift on ~14 masters of another page.
 *   - GET /dashboard (the overview's today sheet and schedule tile) resolves the viewer's
 *     own shift of today, nothing else.
 *   - The notification scheduler (services/schedule-reminders.js) writes reminders for a
 *     user with `schedule_reminder_offset_minutes` or an extra with
 *     `reminder_offset_minutes`: the seed sets neither.
 * So every pattern, override and extra below starts on the 1st of June or later (82 days
 * after the frozen day), and the shift types and the custom field reach other pages only
 * through a resolved day. A full week, an overnight shift and the statistics come as a
 * stubbed answer of GET /api/v1/schedule/entries, shaped like the measured one; the stub
 * answers every query of the path (the today list and the week alike), so the week it
 * holds contains the frozen day and agrees with the real override of today.
 *
 * COUPLED TO THE OVERVIEW SEED (test/overview-golden-seed.js): shift type 1
 * `golden.shift.early` (E, 06:00-14:00, created by the admin) and the admin's override of
 * today on it. The seed below adds types 2-5 and the stubbed week uses type 1 for today.
 * No GET route of the page writes (measured: entries, patterns, days, overrides, extras,
 * custom fields, preferences and household members only read; entries are computed on
 * read, never materialised).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 20;

const STAMP = '2026-01-05T08:00:00Z';

/** The shift types as GET /schedule/shift-types answers them; 1 is the overview seed's. */
const TYPES = {
  1: { id: 1, name: 'golden.shift.early', short_code: 'E', start_time: '06:00', end_time: '14:00', color: '#0EA5E9', icon: 'sunrise' },
  2: { id: 2, name: 'golden.schedule.late', short_code: 'L', start_time: '14:00', end_time: '22:00', color: '#F59E0B', icon: 'sunset' },
  3: { id: 3, name: 'golden.schedule.night', short_code: 'N', start_time: '22:00', end_time: '06:00', color: '#6366F1', icon: 'moon' },
  4: { id: 4, name: 'golden.schedule.vacation', short_code: 'U', start_time: null, end_time: null, color: '#10B981', icon: 'palmtree' },
  5: { id: 5, name: 'golden.schedule.oncall', short_code: 'B', start_time: '08:00', end_time: '20:00', color: '#EF4444', icon: 'phone' },
};

/** The custom field of the seed, attached to the night shift and shown in the overlay. */
const STATION = { id: 1, name: 'golden.schedule.field.station', position: 0, show_in_overlay: true };

/**
 * One entry as GET /schedule/entries answers it (services/schedule.js scheduleData, keys
 * in its order): the resolved row, its shift type with the fields, whether it crosses
 * midnight, its field values.
 * @param {number} userId
 * @param {string} dateKey
 * @param {{ source: 'pattern' | 'override' | 'extra', type: number | null, id?: number, position?: number, note?: string | null, values?: Record<string, string> }} what
 */
const entry = (userId, dateKey, { source, type, id = 0, position = 0, note = null, values = {} }) => {
  /** @type {Record<string, unknown>} */
  let row;
  if (source === 'override') {
    row = { user_id: userId, date_key: dateKey, source, override_id: id, pattern_day_id: null, shift_type_id: type, note, is_free: type == null };
  } else if (source === 'pattern') {
    row = { user_id: userId, date_key: dateKey, source, pattern_id: id, position, pattern_day_id: type == null ? null : 100 + position, shift_type_id: type, note: null, is_free: type == null };
  } else {
    row = { user_id: userId, date_key: dateKey, source, extra_id: id, shift_type_id: type, note, reminder_offset_minutes: null, is_free: false };
  }
  const shiftType = type == null ? null : TYPES[/** @type {1|2|3|4|5} */ (type)];
  return {
    ...row,
    shift_type: shiftType ? {
      // The late shift is the member's (user 2), the others the admin's, as in the seed.
      ...shiftType, created_by: type === 2 ? 2 : 1, created_at: STAMP, updated_at: STAMP, fields: type === 3 ? [STATION] : [],
    } : null,
    crosses_midnight: Boolean(shiftType?.start_time && shiftType?.end_time && shiftType.end_time <= shiftType.start_time),
    field_values: values,
  };
};

/**
 * The admin's week around the frozen Wednesday, 2026-03-11, and the Sunday before it (the
 * overview fetches one day more for a night shift that runs into Monday): a pattern of
 * early, late and night shifts, a free day, today's override as the overview seed holds it
 * and an extra on top, a vacation on Saturday.
 */
/** @type {Array<[string, string, unknown, number]>} */
const WEEK = [['GET', '/api/v1/schedule/entries', {
  data: {
    entries: [
      entry(1, '2026-03-08', { source: 'pattern', type: 3, id: 90, position: 2, values: { 1: 'golden.schedule.station.a' } }),
      entry(1, '2026-03-09', { source: 'pattern', type: 1, id: 90, position: 0 }),
      entry(1, '2026-03-10', { source: 'pattern', type: 2, id: 90, position: 1 }),
      entry(1, '2026-03-11', { source: 'override', type: 1, id: 1 }),
      entry(1, '2026-03-12', { source: 'pattern', type: null, id: 90, position: 3 }),
      entry(1, '2026-03-13', { source: 'pattern', type: 3, id: 90, position: 2, values: { 1: 'golden.schedule.station.b' } }),
      entry(1, '2026-03-14', { source: 'override', type: 4, id: 91, note: 'golden.schedule.vacation.note' }),
      entry(1, '2026-03-11', { source: 'extra', type: 5, id: 92, note: 'golden.schedule.oncall.note' }),
    ],
    warnings: [],
  },
}, 200]];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/schedule/index.js',
  style: '/styles/schedule.css',
  states: {
    // The bare root starts on the overview (the week as lanes, the own person chosen):
    // the overview seed's early shift today, the today list above it.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the tabs stand in the title row.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // Edits its own rows and the late shift type it made, sees the admin's rows for
    // reading (an eye instead of the row menu). The child and the caregiver draw the
    // member's page byte for byte, markup and styles, on every tab (measured): only
    // their own name and which rows are theirs differ, the code path is the same
    // canWrite()/canEditType(). No display state: a display has no schedule scope.
    'member': { role: 'member', path: '/schedule/patterns' },
    // Reads only: no row menus, no FAB, no empty-state actions.
    'member-read': { role: 'member_read', path: '/schedule/patterns' },
    // No schedule right: load() fails with 403, the page draws its load error card
    // under the title and the tabs.
    'member-none': { role: 'member_none' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/schedule/entries', { error: 'Internal server error.', code: 500 }, 500]],
    },
    // A full week: a night shift from Sunday into Monday, early, late, a free day, the
    // extra on top of today's shift, a vacation (the stub at the top).
    'admin-week': { role: 'admin', stubs: WEEK },
    // The other tabs (utils/schedule-tabs.ts), opened by their address as a link does.
    // The shift types by time of day, all-day apart, and the custom fields below them.
    'admin-shifts': { role: 'admin', path: '/schedule/shifts' },
    // Patterns, overrides (three days of vacation folded into one row) and extras.
    'admin-patterns': { role: 'admin', path: '/schedule/patterns' },
    // The month in numbers, from the stubbed week.
    'admin-statistics': { role: 'admin', path: '/schedule/statistics', stubs: WEEK },
    // The page's own dialogs (plan E3), none of them sent: a new shift type, the
    // admin's rotation (its night day carries the custom field), the vacation override,
    // a new extra (the create dialog switched to its third mode).
    'admin-new-type': { role: 'admin', path: '/schedule/shifts', actions: ['#schedule-fab'] },
    'admin-edit-pattern': { role: 'admin', path: '/schedule/patterns', actions: ['[data-action="edit-pattern"][data-id="1"]'] },
    'admin-edit-override': { role: 'admin', path: '/schedule/patterns', actions: ['[data-action="edit-override"][data-from="2026-06-15"]'] },
    'admin-new-extra': { role: 'admin', path: '/schedule/patterns', actions: ['#schedule-fab', '.schedule-create-mode [data-mode="add"]'] },
  },
};

/**
 * The id SQLite gave the row just inserted (the seed's `run()` is typed `unknown`).
 * @param {unknown} result
 */
const rowId = (result) => Number(/** @type {{ lastInsertRowid: number | bigint }} */ (result).lastInsertRowid);

/**
 * Shift types 2-5, one custom field on the night shift, a pattern each for the admin and
 * the member, overrides and an extra: all from June on (see the head of this file).
 * @param {import('../page-golden-pages.js').SeedOptions} options
 */
export function seed({ db, ids, shift, dates }) {
  const { admin, member } = ids;
  /** @param {number} days */
  const june = (days) => shift(dates.today, 82 + days);

  const type = db.prepare(`
    INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, icon, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '${STAMP}', '${STAMP}')
  `);
  const [late, night, vacation, oncall] = [2, 3, 4, 5].map((n) => {
    const t = TYPES[/** @type {2|3|4|5} */ (n)];
    // The late shift is the member's: the member may edit it, not the others.
    return rowId(type.run(t.name, t.short_code, t.start_time, t.end_time, t.color, t.icon, n === 2 ? member : admin));
  });

  const field = rowId(db.prepare(`
    INSERT INTO schedule_custom_fields (name, created_by, created_at, updated_at) VALUES (?, ?, '${STAMP}', '${STAMP}')
  `).run(STATION.name, admin));
  db.prepare('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)').run(night, field);

  const pattern = db.prepare(`
    INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from, valid_until, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, '${STAMP}', '${STAMP}')
  `);
  const day = db.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, ?, ?)');
  const value = db.prepare('INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES (?, ?, ?, ?)');

  // The admin's rotation: early, late, night (with its station), a free day.
  const rotation = rowId(pattern.run(admin, 'golden.schedule.rotation', june(0), 4, june(0), null));
  day.run(rotation, 0, 1);
  day.run(rotation, 1, late);
  value.run('pattern_day', rowId(day.run(rotation, 2, night)), field, 'golden.schedule.station.a');
  // The member's week in June: late on Monday and Tuesday.
  const weekly = rowId(pattern.run(member, 'golden.schedule.weekly', june(0), 7, june(0), june(29)));
  day.run(weekly, 0, late);
  day.run(weekly, 1, late);

  const override = db.prepare(`INSERT INTO schedule_overrides (user_id, date_key, shift_type_id, note, created_at) VALUES (?, ?, ?, ?, '${STAMP}')`);
  // Three days of vacation fold into one row; a free day of the member with a note.
  for (const d of [14, 15, 16]) override.run(admin, june(d), vacation, null);
  override.run(member, june(21), null, 'golden.schedule.free.note');

  db.prepare(`
    INSERT INTO schedule_extra_shifts (user_id, date_key, shift_type_id, note, reminder_offset_minutes, created_by, created_at)
    VALUES (?, ?, ?, ?, NULL, ?, '${STAMP}')
  `).run(admin, june(9), oncall, 'golden.schedule.oncall.note', admin);
}
