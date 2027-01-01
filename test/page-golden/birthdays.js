/**
 * Golden master page: the birthdays page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`). It seeds no rows of its own.
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 *
 * NO SEED. Every birthday row is read by others: `GET /dashboard` counts all of
 * them (`birthdayTotal`, the tile's "+N" footer, services/birthdays-slices.ts),
 * the family and housekeeping pages join them, and `GET /birthdays` writes as it
 * reads (`syncAllBirthdayReminders`: a calendar event and a reminder per row).
 * A row of this page would move the overview's masters. The page therefore
 * draws the overview seed's birthdays (test/overview-golden-seed.js: one today,
 * seven in the next weeks, an NFC/NFD pair tomorrow, three later in the year),
 * and what that seed lacks (name day, photo, note, unknown year, a linked and a
 * suggested contact, a custom reminder, a household member) comes as a stubbed
 * `GET /birthdays` answer, hydrated by hand at FROZEN_NOW (2026-03-11, the
 * household day in Europe/Berlin), the way `hydrateBirthday()` does.
 *
 * The right is the module `calendar` (`NAV_TO_MODULE` in permissions.js), not
 * `birthdays`: member_read reads, member_none has none.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 13;

/** A 1x1 PNG: the row and the detail draw a photo instead of the initials. */
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** The columns every stubbed row carries (BIRTHDAY_SELECT in server/routes/birthdays.js). */
const ROW = {
  year_unknown: 0, name_day: null, notes: null, photo_data: null, created_by: 1,
  reminder_offset: null, reminder_custom_amount: null, reminder_custom_unit: null,
  contact_id: null, family_user_id: null, calendar_event_id: null, name_day_calendar_event_id: null,
  created_at: '2026-01-05T08:00:00Z', updated_at: '2026-01-05T08:00:00Z',
  family_display_name: null, family_avatar_color: null, family_avatar_data: null,
  next_name_day: null, name_day_days_until: null,
  is_lunar: 0, lunar_month: null, lunar_day: null, lunar_leap: 0,
};

/**
 * What the overview seed cannot hold, sorted by `days_until` as the route sorts.
 * Today is 2026-03-11.
 */
const RICH = [
  // Today, a household member: their colour, no contact link.
  {
    ...ROW, id: 901, name: 'golden.bd.member', birth_date: '1990-03-11', family_user_id: 2,
    family_display_name: 'golden.bd.member', family_avatar_color: '#2563EB',
    next_birthday: '2026-03-11', next_age: 36, days_until: 0,
  },
  // Name day in four days, birthday in nine: photo, note, a custom reminder, a
  // suggested contact (the hint row with its link button).
  {
    ...ROW, id: 902, name: 'golden.bd.rich', birth_date: '1984-03-20', name_day: '03-15',
    notes: 'golden.bd.rich.notes', photo_data: PHOTO,
    reminder_offset: 'custom', reminder_custom_amount: 3, reminder_custom_unit: 'days',
    suggested_contact_id: 3,
    next_birthday: '2026-03-20', next_age: 42, days_until: 9,
    next_name_day: '2026-03-15', name_day_days_until: 4,
  },
  // Year unknown (no age), linked to a contact, no reminder at all.
  {
    ...ROW, id: 903, name: 'golden.bd.yearless', birth_date: '2000-06-02', year_unknown: 1,
    reminder_offset: '', contact_id: 3,
    next_birthday: '2026-06-02', next_age: null, days_until: 83,
  },
];

/** The rich row's button in the list. */
const RICH_ROW = '[data-open="902"]';

/** Contacts for the import: new, already imported, a link suggestion, and two without a date. */
const CANDIDATES = {
  withBirthday: [
    { id: 11, name: 'golden.contact.new', birthday: '1979-08-30', birthday_year_unknown: false, already_imported: false },
    { id: 12, name: 'golden.contact.done', birthday: '1965-11-02', birthday_year_unknown: false, already_imported: true },
    {
      id: 13, name: 'golden.contact.twin', birthday: '1990-03-11', birthday_year_unknown: true, already_imported: false,
      suggested_birthday_id: 901, suggested_birthday_name: 'golden.bd.member',
    },
  ],
  withoutBirthday: [
    { id: 14, name: 'golden.contact.nodate.a', already_imported: false },
    { id: 15, name: 'golden.contact.nodate.b', already_imported: false },
  ],
};

const LIST = '/api/v1/birthdays';

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/birthdays/index.js',
  style: '/styles/birthdays.css',
  states: {
    // The desktop selects the first birthday itself: today's, with its cake, in the pane.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // The member and the child (calendar write, CHILD_START_PERMISSIONS) draw the admin's
    // page byte for byte, markup and computed style (measured).
    // calendar: read - no tools menu, no add button, no row menu, the row a read button.
    'member-read': { role: 'member_read' },
    // render() awaits the list without a catch: the router draws its error card.
    'member-none': { role: 'member_none', rejects: /^ApiError: Du hast keinen Zugriff auf dieses Modul\.$/ },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', LIST, { error: 'Internal server error.', code: 500 }, 500]],
      rejects: /^ApiError: Internal server error\.$/,
    },
    // The first birthday: the empty list and its call to add one.
    'admin-empty': { role: 'admin', stubs: [['GET', LIST, { data: [] }, 200]] },
    // The rows the seed cannot hold, the rich one in the pane.
    'admin-rich': { role: 'admin', stubs: [['GET', LIST, { data: RICH }, 200]], actions: [RICH_ROW] },
    // Below the split: a tap opens the read sheet (write) or the read view (read only).
    // The markup pass draws without the page's sheet, so the split stands there and the
    // tap selects; the sheet and the read view are in the computed-style masters.
    'admin-mobile-sheet': { role: 'admin', device: 'mobile', stubs: [['GET', LIST, { data: RICH }, 200]], actions: [RICH_ROW] },
    'member-read-mobile-view': { role: 'member_read', device: 'mobile', stubs: [['GET', LIST, { data: RICH }, 200]], actions: [RICH_ROW] },
    // The page's own dialogs (plan E3).
    'admin-new': { role: 'admin', actions: ['#fab-new-birthday'] },
    'admin-edit': { role: 'admin', actions: ['#detail-pane-edit'] },
    'admin-rich-edit': { role: 'admin', stubs: [['GET', LIST, { data: RICH }, 200]], actions: [RICH_ROW, '#detail-pane-edit'] },
    'admin-import': {
      role: 'admin',
      stubs: [['GET', `${LIST}/import/candidates`, { data: CANDIDATES }, 200]],
      actions: ['.popover-menu__item[data-action="import-contacts"]'],
    },
  },
};
