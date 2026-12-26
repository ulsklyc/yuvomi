/**
 * Golden master page: the contacts page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`). It seeds no rows of its own: contacts
 *          are read by other masters too - the split expenses people list (GET
 *          /split-expenses/people names every contact without an account), the
 *          birthdays (a birthday whose name matches one unlinked contact carries
 *          `suggested_contact_id`, the import lists every contact) and seven overview
 *          masters (the search). A row added here would move them. The seed already
 *          gives the page what a household has: the eight `goldkiwi contact` rows of
 *          the overview seed (category `Sonstiges`, a key no category has, drawn as its
 *          own group under its raw key) and the contact of every account (category
 *          `misc`, the member's colour, no delete). What it lacks (categories with a
 *          tone and their chips, phones, mails, addresses, the CardDAV fields, the
 *          birthday link) comes as a stubbed answer of GET /api/v1/contacts and GET
 *          /api/v1/contacts/:id, shaped like the measured one.
 *          No GET route of the page writes (measured: /contacts, /contacts/:id,
 *          /contacts/categories and /contacts/meta only read; server/routes/contacts.js).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 16;

const STAMP = '2026-03-09T09:30:00Z';

/**
 * One contact as GET /api/v1/contacts answers (measured on the golden server): the row,
 * the account it belongs to and its birthday link.
 * @param {Record<string, unknown>} fields the columns that differ from the defaults below
 */
const contact = (fields) => ({
  phone: null, email: null, address: null, notes: null, created_at: STAMP, updated_at: STAMP,
  family_user_id: null, organization: null, job_title: null, birthday: null, website: null, photo: null,
  nickname: null, carddav_account_id: null, carddav_uid: null, carddav_addressbook_url: null, carddav_origin: null,
  first_name: null, last_name: null, middle_name: null, name_prefix: null, name_suffix: null,
  birthday_year_unknown: 0, family_display_name: null, family_avatar_color: null, family_avatar_data: null,
  birthday_id: null, birthday_link_date: null, birthday_link_year_unknown: null, ...fields,
});

/**
 * What GET /api/v1/contacts/:id adds: the phones, mails and addresses of the contact.
 * @param {Record<string, unknown>} row the contact as the list answers it
 * @param {Record<string, unknown>} [multi] the multi-value fields that are not empty
 */
const full = (row, multi = {}) => ({ data: { ...row, phones: [], emails: [], addresses: [], ...multi } });

// The rows of the list, in the order the page sorts them (category, then name).
const DOCTOR = contact({
  id: 101, name: 'golden.contact.doctor', first_name: 'golden.contact', last_name: 'doctor', category: 'doctor', phone: '+49 30 1234567',
  email: 'doctor@example.test', address: 'golden.street 1, 10115 golden.city', notes: 'golden.notes',
  organization: 'golden.org', job_title: 'golden.job', website: 'https://example.test', nickname: 'golden.nick',
  birthday: '1980-05-14', birthday_id: 5, birthday_link_date: '1980-05-14', birthday_link_year_unknown: 0,
  carddav_account_id: 1, carddav_uid: 'golden-uid-101', carddav_origin: 'remote',
  carddav_addressbook_url: 'https://dav.example.test/addressbooks/golden/',
});
const SCHOOL = contact({ id: 102, name: 'golden.contact.school', category: 'school', phone: '+49 30 7654321', birthday: '2015-09-01' });
const EMERGENCY = contact({ id: 103, name: 'golden.contact.emergency', category: 'emergency', email: 'help@example.test', birthday: '1975-03-11', birthday_year_unknown: 1 });
/** Neither phone nor mail: no second line, no call button, a menu with export and delete. */
const INSURANCE = contact({ id: 104, name: 'golden.contact.insurance', category: 'insurance' });
const MEMBER = contact({
  id: 2, name: 'member', category: 'misc', family_user_id: 2, family_display_name: 'member',
  family_avatar_color: '#059669', phone: '+49 151 2345678',
});

/**
 * Five categories in use: more than the four chips the row holds (CONTACT_CHIP_MAX), so
 * the filter is one button with its count whatever the column's width (four that do not
 * fit turn into the button only once the row measures its overflow). Each group in its
 * tone, a household member (their colour, no delete), the call button and the menu of a
 * row.
 */
const KINDS = { data: [DOCTOR, SCHOOL, INSURANCE, EMERGENCY, MEMBER] };

/** Two categories in use: the chips themselves (they fit the list column). */
const FEW = { data: [DOCTOR, MEMBER] };

/** Everything the detail shows: two phones, two mails, an address, the CardDAV fields. */
const DOCTOR_FULL = full(DOCTOR, {
  phones: [
    { id: 1, label: 'work', value: '+49 30 1234567', isPrimary: true },
    { id: 2, label: 'mobile', value: '+49 170 1234567', isPrimary: false },
  ],
  emails: [
    { id: 1, label: 'work', value: 'doctor@example.test', isPrimary: true },
    { id: 2, label: 'other', value: 'private@example.test', isPrimary: false },
  ],
  addresses: [{ id: 1, label: 'work', street: 'golden.street 1', city: 'golden.city', state: null, postalCode: '10115', country: 'DE', isPrimary: true }],
});
/** A birthday of the same name, not yet linked: the hint row and its link button. */
const SCHOOL_FULL = full({ ...SCHOOL, suggested_birthday_id: 7 });
/** A birthday without its entry: the row offers to add it. */
const EMERGENCY_FULL = full(EMERGENCY);

const KIND_STUBS = /** @type {Array<[string, string, unknown, number]>} */ ([
  ['GET', '/api/v1/contacts', KINDS, 200],
  ['GET', '/api/v1/contacts/101', DOCTOR_FULL, 200],
  ['GET', '/api/v1/contacts/102', SCHOOL_FULL, 200],
  ['GET', '/api/v1/contacts/103', EMERGENCY_FULL, 200],
]);

/**
 * The admin's own contact (an account's contact) as the member opens it: its mails lead to
 * the admin's account, so the member's form shows them read only (emailsLockedFor); no
 * date of its own, the date of the linked birthday instead (the form names the link).
 */
const ADMIN_FULL = full(contact({
  id: 1, name: 'Admin', category: 'misc', family_user_id: 1, family_display_name: 'Admin', family_avatar_color: '#DB2777',
  email: 'admin@example.test', birthday_id: 1, birthday_link_date: '1985-07-20', birthday_link_year_unknown: 0,
}), { emails: [{ id: 3, label: 'other', value: 'admin@example.test', isPrimary: true }] });

/** The empty list: the first contact and its call to add one. */
const NONE = { data: [] };

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/contacts/index.js',
  style: '/styles/contacts.css',
  states: {
    // The desktop selects the first row itself: the admin's own contact (category `misc`
    // sorts before the seed's unknown `Sonstiges`), drawn in the detail column. The member,
    // the child and the caregiver draw this page byte for byte (markup and styles,
    // measured): all three write contacts, none sees another branch on these rows.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // Reads only (readOnly(), #467): no tools menu, no delete in a row's menu, no edit or
    // delete in the detail.
    'member-read': { role: 'member_read' },
    // No contacts right: the three reads answer 403 and render() rejects (the router then
    // draws its error card); it logs nothing.
    'member-none': { role: 'member_none', rejects: /Du hast keinen Zugriff auf dieses Modul/ },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/contacts', { error: 'Internal server error.', code: 500 }, 500]],
      rejects: /Internal server error/,
    },
    'admin-empty': { role: 'admin', stubs: [['GET', '/api/v1/contacts', NONE, 200]] },
    // The same empty list read only: no description, hint or call to add one (#1348).
    'member-read-empty': { role: 'member_read', stubs: [['GET', '/api/v1/contacts', NONE, 200]] },
    // Five categories (the filter button), tones, a member; the doctor in the column:
    // the card, two phones, two mails, the address, organisation, website, nickname,
    // notes and the linked birthday ("show in birthdays").
    'admin-kinds': { role: 'admin', stubs: KIND_STUBS },
    // A birthday of the same name, not linked yet: the hint row and its link button.
    'admin-kinds-suggestion': { role: 'admin', stubs: KIND_STUBS, actions: ['.contact-item[data-id="102"] [data-open]'] },
    // Below the threshold a row opens its read view as a sheet, the card at its top: a
    // birthday without its entry offers to add it.
    'admin-mobile-kinds-detail': { role: 'admin', device: 'mobile', stubs: KIND_STUBS, actions: ['.contact-item[data-id="103"] [data-open]'] },
    // Two categories: the chips; the doctor chip narrows the list to its group.
    'admin-filter': {
      role: 'admin',
      stubs: [['GET', '/api/v1/contacts', FEW, 200], ['GET', '/api/v1/contacts/101', DOCTOR_FULL, 200]],
      actions: ['#contacts-filters [data-cat="doctor"]'],
    },
    // The selection: circles instead of the row's actions (the members' disabled), one row
    // chosen, the column counts it and offers delete. The third step changes nothing: the
    // column announces its count 400 ms after a change (BULK_ANNOUNCE_MS in
    // utils/master-detail.ts), later than the 300 ms the harness waits for quiet.
    'admin-select': {
      role: 'admin',
      actions: [
        '.popover-menu__item[data-action="select-mode"]',
        '.contact-item[data-id="16"] [data-select]',
        '.contacts-toolbar .page-toolbar__title',
      ],
    },
    // The page's own dialogs (plan E3).
    'admin-new': { role: 'admin', actions: ['#fab-new-contact'] },
    // The doctor's form: name parts, the rows of every phone, mail and address, the date.
    'admin-edit': { role: 'admin', stubs: KIND_STUBS, actions: ['#detail-pane-edit'] },
    // The member edits the admin's own contact (selected first): the mails read only, no
    // delete, the linked birthday's date instead of a field.
    'member-edit-locked': {
      role: 'member',
      stubs: [['GET', '/api/v1/contacts/1', ADMIN_FULL, 200]],
      actions: ['#detail-pane-edit'],
    },
    // Not drawn (the cap of 15 states): the category manager from the tools menu (the
    // shared <yuvomi-category-manager>, drawn in the notes and inventory masters), the
    // filter popover and sheet behind the filter button, the vCard import (a file
    // dialog, no click reaches it), the empty search (typing, not a click), the delete
    // confirmation and a contact whose category no longer exists (the form's extra
    // option).
  },
};
