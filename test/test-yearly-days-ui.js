/**
 * Test: Yearly days UI behavior (#3789)
 * Tests:
 * - localizeBirthdayEvent computes occurrence-specific year counts with no congratulations
 * - Birthdays list hides cake SVG on today for non-birthdays, shows kind & year count
 * - Detail pane and read view show kind, Date label, and omit name day for non-birthdays
 * - Create/edit dialog offers #bd-kind, hides it for member profile birthdays, toggles
 *   name day and date label, and unlocks already-imported contacts for non-birthdays
 * - Dashboard tile and today sheet distinguish non-birthday kinds from birthdays
 * Run: npm run test:yearly-days-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { birthdayEditor, birthdayRow, settle, withBirthdays } from './birthdays-harness.js';
import { mountedMarkup } from './lit-markup.js';
import { parseHtml } from './fake-dom.js';

// @ts-expect-error browser loader resolves / paths
const { localizeBirthdayEvent } = await import('/utils/birthday-event.ts');
// @ts-expect-error browser loader resolves / paths
const { openBirthdayReadModal } = await import('/pages/birthdays/dialogs/read.ts');
// @ts-expect-error browser loader resolves / paths
const { renderUpcomingBirthdays } = await import('/pages/dashboard/tiles/dates.ts');
// @ts-expect-error browser loader resolves / paths
const { TODAY_SHEET_SOURCES } = await import('/utils/today-sheet.ts');

const CONGRATS_RE = /happy birthday|congratulat|glückwunsch|alles gute|herzlichen|feiert/i;

test('localizeBirthdayEvent computes occurrence year count and omits congratulations for non-birthdays', () => {
  const ann2026 = localizeBirthdayEvent({
    id: 1,
    birthday_name: 'Wedding',
    birthday_date: '2016-06-15',
    birthday_event_kind: 'anniversary',
    start_datetime: '2026-06-15',
  });
  assert.match(ann2026.title, /anniversaryCalendarEventTitleYears/);
  assert.match(ann2026.title, /"name":"Wedding"/);
  assert.match(ann2026.title, /"count":10/);
  assert.doesNotMatch(ann2026.title, CONGRATS_RE);
  assert.doesNotMatch(ann2026.description, CONGRATS_RE);

  const ann2027 = localizeBirthdayEvent({
    id: 1,
    birthday_name: 'Wedding',
    birthday_date: '2016-06-15',
    birthday_event_kind: 'anniversary',
    start_datetime: '2027-06-15',
  });
  assert.match(ann2027.title, /"count":11/);

  const ann1 = localizeBirthdayEvent({
    id: 1,
    birthday_name: 'Wedding',
    birthday_date: '2025-06-15',
    birthday_event_kind: 'anniversary',
    start_datetime: '2026-06-15',
  });
  assert.match(ann1.title, /"count":1/);

  const ann0 = localizeBirthdayEvent({
    id: 1,
    birthday_name: 'Wedding',
    birthday_date: '2026-06-15',
    birthday_event_kind: 'anniversary',
    start_datetime: '2026-06-15',
  });
  assert.match(ann0.title, /anniversaryCalendarEventTitle\{/);
  assert.doesNotMatch(ann0.title, /TitleYears/);

  const unknown = localizeBirthdayEvent({
    id: 2,
    birthday_name: 'Moved in',
    birthday_date: null,
    birthday_event_kind: 'other',
    start_datetime: '2026-09-01',
  });
  assert.match(unknown.title, /otherCalendarEventTitle\{/);
  assert.match(unknown.title, /"name":"Moved in"/);
  assert.doesNotMatch(unknown.description, CONGRATS_RE);

  // Existing birthday event stays unchanged (uses calendarEventTitle).
  const bd = localizeBirthdayEvent({
    id: 3,
    birthday_name: 'Emma',
    birthday_date: '2010-05-05',
    birthday_event_kind: 'birthday',
    start_datetime: '2026-05-05',
  });
  assert.match(bd.title, /birthdays\.calendarEventTitle/);
  assert.match(bd.title, /"name":"Emma"/);
});

test('list row hides cake SVG on today for non-birthdays, shows kind label and year count', async () => {
  const rows = [
    birthdayRow({ id: 1, name: 'Today Birthday', kind: 'birthday', days_until: 0, next_age: 30, next_birthday: '2026-12-27' }),
    birthdayRow({ id: 2, name: 'Today Memorial', kind: 'memorial', days_until: 0, next_age: 5, next_birthday: '2026-12-27', birth_date: '2021-12-27' }),
    birthdayRow({ id: 3, name: 'One Year Anniv', kind: 'anniversary', days_until: 10, next_age: 1, next_birthday: '2027-01-06', birth_date: '2025-01-06' }),
  ];
  await withBirthdays({ birthdays: rows, split: true }, ({ container, sheets }) => {
    const bdItem = container.querySelector('.birthday-item[data-id="1"]');
    const memItem = container.querySelector('.birthday-item[data-id="2"]');
    const annItem = container.querySelector('.birthday-item[data-id="3"]');
    assert.ok(bdItem && memItem && annItem, 'all three rows rendered');
    assert.ok(bdItem.querySelector('.birthday-cake'), 'birthday on today keeps cake SVG');
    assert.equal(memItem.querySelector('.birthday-cake'), null, 'memorial on today has no cake SVG');
    assert.ok(memItem.querySelector('.birthday-item__kind'), 'memorial shows kind label');
    assert.match(memItem.textContent ?? '', /yearsCount/);
    assert.match(memItem.textContent ?? '', /"count":5/);
    assert.doesNotMatch(memItem.textContent ?? '', /turnsAge/);
    assert.ok(annItem.querySelector('.birthday-item__kind'), 'anniversary shows kind label');
    assert.match(annItem.textContent ?? '', /"count":1/);

    // Detail pane for memorial shows kind row and omits name day.
    const openBtn = memItem.querySelector('[data-open="2"]');
    assert.ok(openBtn, 'detail open button exists');
    openBtn.click();
    const sheet = sheets.at(-1);
    assert.ok(sheet, 'detail pane opened');
    const labels = sheet.sections.map((/** @type {any} */ s) => s.label);
    assert.ok(labels.includes('birthdays.kindLabel'), 'detail includes kind row');
    assert.ok(labels.includes('birthdays.dateLabel'), 'detail uses dateLabel');
    assert.ok(!labels.includes('birthdays.nameDay'), 'detail omits name day for non-birthday');
  });
});

test('read-only modal shows kind row and dateLabel for non-birthday entry', async () => {
  await withBirthdays({ modules: { calendar: 'read', contacts: 'none' } }, ({ opened }) => {
    const mem = birthdayRow({ id: 7, name: 'Grandpa', kind: 'memorial', birth_date: '2018-03-04', next_age: 9 });
    openBirthdayReadModal(mem);
    const call = opened.at(-1);
    assert.ok(call, 'read modal opened');
    const html = mountedMarkup(call);
    assert.match(html, /birthdays\.kindLabel/);
    assert.match(html, /birthdays\.kindMemorial/);
    assert.match(html, /birthdays\.dateLabel/);
    assert.doesNotMatch(html, /birthdays\.nameDay/);
  });
});

test('editor hides #bd-kind for member profile birthdays and unlocks already-imported contacts for non-birthdays', async () => {
  const member = birthdayRow({ id: 10, name: 'Alice', kind: 'birthday', family_user_id: 1 });
  const regular = birthdayRow({ id: 11, name: 'Wedding', kind: 'birthday', family_user_id: null });

  const memEditor = await birthdayEditor({ mode: 'edit', birthday: member });
  assert.ok(memEditor, 'member editor opened');
  assert.equal(memEditor.root.querySelector('#bd-kind'), null, 'member birthday cannot change kind');

  const answers = {
    '/birthdays/import/candidates': {
      data: {
        withBirthday: [{ id: 50, name: 'Sam Taylor', birthday: '1988-04-20', already_imported: true }],
        withoutBirthday: [{ id: 51, name: 'Pat Lee', already_imported: false }],
      },
    },
  };
  await withBirthdays({ birthdays: [regular], answers }, async ({ container, opened }) => {
    const editBtn = container.querySelector('[data-action="edit"][data-id="11"]');
    assert.ok(editBtn, 'edit button exists');
    editBtn.click();
    const call = opened.at(-1);
    assert.ok(call, 'edit dialog opened');
    const panel = parseHtml(mountedMarkup(call));
    document.body.appendChild(/** @type {any} */ (panel));
    const kindSel = panel.querySelector('#bd-kind');
    const nameDayWrap = panel.querySelector('#bd-name-day-wrap');
    const contactSel = panel.querySelector('#bd-contact');
    call.onSave(panel);
    await settle();
    await settle();
    assert.ok(kindSel && nameDayWrap && contactSel, 'dialog fields present');
    assert.equal(nameDayWrap.hidden, false, 'name day shown for birthday');
    // For birthday, Pat Lee is listed and already-imported Sam Taylor is excluded.
    assert.ok(contactSel.children.some((opt) => opt.value === '51'), 'Pat Lee shown for birthday');
    assert.ok(!contactSel.children.some((opt) => opt.value === '50'), 'Sam hidden for birthday');

    // Switch to anniversary: name day hides, date label changes, Sam becomes selectable.
    kindSel.value = 'anniversary';
    kindSel.dispatchEvent({ type: 'change', target: kindSel });
    assert.equal(nameDayWrap.hidden, true, 'name day hidden for anniversary');
    assert.match(panel.querySelector('#bd-birth-date-label')?.textContent ?? '', /birthdays\.dateLabel/);
    assert.ok(contactSel.children.some((opt) => opt.value === '50'), 'Sam unlocked for anniversary');
  });
});

test('#4107: a kind without a linkable contact drops the contact chosen before, not only the field', async () => {
  const answers = { '/birthdays/import/candidates': { data: { withBirthday: [{ id: 50, name: 'Sam Taylor', birthday: '1988-04-20', already_imported: true }], withoutBirthday: [] } } };
  await withBirthdays({ birthdays: [birthdayRow({ id: 11, name: 'Wedding', kind: 'anniversary', family_user_id: null })], answers }, async ({ container, opened }) => {
    /** @type {any} */ (container.querySelector('[data-action="edit"][data-id="11"]')).click();
    const call = opened.at(-1);
    const panel = /** @type {any} */ (parseHtml(mountedMarkup(call)));
    document.body.appendChild(panel);
    call.onSave(panel);
    await settle();
    await settle();
    const kind = panel.querySelector('#bd-kind');
    const contact = panel.querySelector('#bd-contact');
    const pick = (/** @type {string} */ value) => { kind.value = value; kind.dispatchEvent({ type: 'change', target: kind }); };
    assert.ok(contact.children.some((/** @type {{ value: string }} */ opt) => opt.value === '50'), 'Sam can be linked to an anniversary');
    contact.value = '50';
    pick('birthday');
    assert.equal(contact.closest('#bd-contact-group').hidden, true, 'nothing to link: the field is gone');
    assert.equal(contact.value, '', 'and so is the choice');
    pick('anniversary');
    assert.equal(contact.closest('#bd-contact-group').hidden, false);
    assert.ok(contact.children.some((/** @type {{ value: string }} */ opt) => opt.value === '50'), 'the way back offers Sam again');
  });
});

test('dashboard tile and today sheet distinguish non-birthday kinds from birthdays', () => {
  const tile = renderUpcomingBirthdays([
    { id: 1, name: 'Wedding', kind: 'anniversary', days_until: 0, next_date: '2026-12-27', next_age: 10 },
  ], '1x2', 1);
  const tileStr = JSON.stringify(tile.values);
  assert.match(tileStr, /yearsCount/);
  assert.doesNotMatch(tileStr, /turnsAge/);

  const bdSource = TODAY_SHEET_SOURCES.find((/** @type {any} */ s) => s.id === 'birthdays');
  assert.ok(bdSource, 'birthdays today-sheet source exists');
  const rows = bdSource.collect({
    birthdays: [{ id: 1, name: 'Grandpa', kind: 'memorial', days_until: 0 }],
    upcomingEvents: [],
  }, { todayKey: '2026-12-27' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sub, 'birthdays.kindMemorial');
  assert.notEqual(rows[0].icon, 'cake');
});
