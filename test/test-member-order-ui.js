/**
 * Test: Haushaltsreihenfolge in den Familien-Einstellungen (#1644), die Regeln
 * Zweck: WER eine Position hat und wie ein Schritt die Folge aendert
 *        (settings/pages/admin-family/order.ts): nur ein Administrator ordnet,
 *        nur Haushaltsmitglieder (Personal, Gaeste, Ehemalige stehen in der
 *        Liste, aber nicht in der Reihenfolge), nicht bei einem einzelnen
 *        Mitglied; die Liste steht in der Haushaltsreihenfolge, Ehemalige am
 *        Ende. Der Griff ist ein Knopf ohne das DOM-Attribut `draggable`, das
 *        SortableJS die Geste nimmt.
 *
 *        Ziehen, Pfeiltasten, Speichern, Dialoge und Einladungen am
 *        gezeichneten Blatt: test:settings-admin-family-browser.
 * Ausfuehren: npm run test:member-order
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window ?? {};

const { memberRow } = await import('../public/settings/pages/admin-family/members.ts');
const { movedOrder, orderableIds, orderedMembers } = await import('../public/settings/pages/admin-family/order.ts');
const { markupOf } = await import('./lit-markup.js');

const ADMIN = { id: 1, role: 'admin' };
const MEMBER = { id: 2, role: 'member' };

function person(id, name, extra = {}) {
  return {
    id, username: `u${id}`, display_name: name, role: 'member', family_role: 'other', avatar_color: '#123456',
    sort_order: null, is_household_member: true, is_worker: false, deactivated_at: null, ...extra,
  };
}

const USERS = [
  person(1, 'Mara', { role: 'admin', sort_order: 2 }),
  person(2, 'Zoe', { sort_order: 1 }),
  person(3, 'Anna'),
  person(4, 'Carla Putzhilfe', { is_household_member: false, is_worker: true }),
  person(5, 'Gustav Gast', { is_household_member: false, access_scope: 'split_guest' }),
  person(6, 'Dora', { is_household_member: false, deactivated_at: '2026-10-01T10:00:00Z' }),
];

test('only an admin orders, only members of the household have a place, and one alone has no order', () => {
  assert.deepEqual(orderableIds(USERS, ADMIN), [1, 2, 3]);
  assert.deepEqual(orderableIds(USERS, MEMBER), []);
  assert.deepEqual(orderableIds([USERS[0], USERS[3], USERS[5]], ADMIN), []);
});

test('the list stands in the household order: placed, unplaced by name, former accounts last', () => {
  assert.deepEqual(orderedMembers(USERS).map((u) => u.id), [2, 1, 3, 4, 5, 6]);
  // A member added locally hangs at the end of the array and belongs into the alphabet of the unplaced.
  assert.deepEqual(orderedMembers([...USERS, person(7, 'Aaron')]).map((u) => u.id), [2, 1, 7, 3, 4, 5, 6]);
});

test('the handle is a named button and never carries the draggable attribute', () => {
  const html = markupOf(memberRow(person(3, 'Anna <b>'), 1, { orderable: true }));
  assert.match(html, /<button type="button" class="row-action settings-member__drag" data-member-handle="3"/);
  assert.match(html, /class="settings-member settings-member--orderable"/);
  assert.doesNotMatch(html, /\bdraggable\b/, 'das DOM-Attribut bricht SortableJS');
  assert.doesNotMatch(markupOf(memberRow(person(3, 'Anna'), 1)), /settings-member__drag|settings-member--orderable/);
  assert.match(markupOf(memberRow(person(3, 'Anna'), 1, { aligned: true })), /<span class="row-action settings-member__drag settings-member__drag--none" aria-hidden="true">/,
    'ohne Position bleibt der Platz des Griffs frei - als leere Flaeche, nicht als Knopf');
});

test('movedOrder: one step up or down, and the same array back at an edge', () => {
  const ids = [5, 6, 7];
  assert.deepEqual(movedOrder(ids, 6, -1), [6, 5, 7]);
  assert.deepEqual(movedOrder(ids, 6, 1), [5, 7, 6]);
  assert.equal(movedOrder(ids, 5, -1), ids, 'oben geht es nicht weiter');
  assert.equal(movedOrder(ids, 7, 1), ids, 'unten auch nicht');
  assert.equal(movedOrder(ids, 99, 1), ids);
  assert.deepEqual(ids, [5, 6, 7], 'die Eingabe bleibt unveraendert');
});

test('schedule plans: people stand in the household order, the rotations of a person by name', async () => {
  const { scheduleDoor: schedule } = await import('./schedule-door.js');
  const { view, choosePlanPerson, planData } = await (async () => ({
    ...await import('../public/pages/schedule/plans.ts'),
    ...await import('../public/pages/schedule/plan-people.ts'),
    ...await import('../public/pages/schedule/plan-store.ts'),
  }))();
  // Person 9 stands before person 2 in the household - by name and by id it would be the other way round.
  const people = [{ id: 9, display_name: 'Zoe' }, { id: 2, display_name: 'Anna' }];
  const patterns = [[1, 2, 'A'], [2, 9, 'C'], [3, 9, 'B']].map(([id, user_id, name]) => ({ id, user_id, name, cycle_length: 7, is_active: 1 }));
  schedule.setOwnerContext({ users: [...people].reverse(), people, patterns, me: 9 });
  planData.loaded = true;
  try {
    const drawn = () => view.render();
    const found = (/** @type {RegExp} */ regex) => [...drawn().matchAll(regex)].map((match) => match[1]);
    assert.deepEqual(found(/data-action="plan-person" data-id="(\d+)"/g).map(Number), [9, 2]);
    assert.deepEqual(found(/class="sp-card__name">([^<]*)</g), ['B', 'C']);
    choosePlanPerson(2);
    assert.deepEqual(found(/class="sp-card__name">([^<]*)</g), ['A']);
  } finally {
    choosePlanPerson(null);
    planData.loaded = false;
    schedule.setOwnerContext({});
  }
});
