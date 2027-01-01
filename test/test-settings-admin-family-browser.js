/**
 * Module: behaviour tests of the family sheet (Phase 4, R1 admin)
 * Purpose: what public/settings/pages/admin-family.ts shows and sends: the members and their order
 *          (dragged, with the arrow keys, saved one after the other), adding, editing and removing
 *          a member, the invitations and their link, and two-factor sign-in for the household.
 *          Written against the sheet before its cut and its redraw with lit-html, so that neither
 *          changes an expectation.
 *
 * The rules behind the order (who has a place, where a new name lands) stand in test-member-order-ui.js,
 * resetting a layout in test-admin-family-reset-layout.js.
 *
 * Run: npm run test:settings-admin-family-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/settings-module-hands.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openSheetPage, refusal } from './settings-sheet-harness.js';
import { handsOf } from './settings-module-hands.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openSheetPage>>} */
let sheet;
/** @type {ReturnType<typeof handsOf>} */
let hands;
/** The id of the account that is signed in. @type {number} */
let me;

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  sheet = await openSheetPage(harness);
  hands = handsOf(sheet);
  me = sheet.me.user.id;
}, { timeout: 120_000 });

afterEach(async () => {
  await sheet.page.evaluate("import('/components/modal/index.js').then(({ closeModal }) => closeModal({ force: true }))");
  await hands.dialogGone();
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

const FAMILY = '/settings/admin/family';
const LIST = '#members-list';
const ROW = (/** @type {number} */ id) => `${LIST} > [data-id="${id}"]`;
const HANDLE = (/** @type {number} */ id) => `[data-member-handle="${id}"]`;
const NAME = (/** @type {number} */ id) => `[data-edit-user="${id}"]`;
const REMOVE = (/** @type {number} */ id) => `[data-delete-user="${id}"]`;
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** @param {number} id @param {string} name @param {object} [extra] */
const person = (id, name, extra = {}) => ({
  id, username: `u${id}`, display_name: name, role: 'member', family_role: 'other', avatar_color: '#2563EB', avatar_data: null,
  sort_order: null, is_household_member: true, is_worker: false, deactivated_at: null, phone: null, email: null,
  birth_date: null, birth_year_unknown: false, sso_only: false, homeassistant_user_id: null, ...extra,
});
const household = () => [
  person(me, 'Mara', { role: 'admin', family_role: 'mom', sort_order: 2 }),
  person(92, 'Zoe', { sort_order: 1, phone: '0171 1', email: 'zoe@example.org' }),
  person(93, 'Anna'),
  person(94, 'Carla', { is_household_member: false, is_worker: true }),
  person(96, 'Dora', { is_household_member: false, deactivated_at: '2026-10-01T10:00:00Z' }),
];
const CATALOG = {
  modules: [
    { key: 'tasks', labelKey: 'nav.tasks' }, { key: 'budget', labelKey: 'nav.budget' }, { key: 'health', labelKey: 'nav.health' },
  ],
  capabilities: [{ key: 'health_use_fasting', labelKey: 'health.fasting.permissionLabel', default: 'allow' }],
  defaults: { capability: 'none' },
  invitePresets: { restrictedModules: ['budget', 'health'] },
};
const INVITE = { id: 7, display_name: 'Opa', username: 'opa', email: null, family_role: 'grandparent', role: 'admin', expires_at: '2099-11-04T10:00:00Z' };

/**
 * Opens the sheet.
 * @param {{ users?: object[], invites?: object[], sso?: object, role?: string }} [world]
 */
async function open({ users = household(), invites = [], sso = { enabled: false } } = {}) {
  sheet.answer('GET /auth/oidc/config', sso);
  sheet.answer('GET /permissions/catalog', { data: CATALOG });
  sheet.answer('GET /auth/users', { data: users });
  sheet.answer('GET /auth/2fa/overview', { required: false, data: [{ enabled: true, display_name: 'Mara' }, { enabled: false, display_name: 'Zoe <b>' }] });
  sheet.answer('GET /auth/invites', { data: { invites } });
  sheet.answer('GET /health/caregivers', { data: {} });
  await hands.open(FAMILY);
}

const names = () => sheet.page.$$eval(`${LIST} > .settings-member .settings-member__name`, (all) => all.map((el) => [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join('').trim()));
const ids = () => sheet.page.$$eval(`${LIST} > .settings-member`, (all) => all.map((el) => Number(/** @type {HTMLElement} */ (el).dataset.id)));
const meta = (/** @type {string} */ row) => sheet.page.$$eval(`${row} .settings-member__meta`, (all) => all.map((el) => el.textContent?.trim() ?? ''));
/** The buttons in the foot of the open dialog. */
const foot = () => sheet.page.$$eval('dialog[open] .modal-panel__footer button', (all) => all.filter((el) => el.checkVisibility()).map((el) => el.textContent?.trim()));
const focused = () => sheet.page.evaluate(() => {
  const el = /** @type {HTMLElement | null} */ (document.activeElement);
  return el?.id || el?.dataset.memberHandle || el?.dataset.editUser || el?.tagName || '';
});
const dialogOpen = (/** @type {string} */ form) => sheet.until(`${form} stands`, (sel) => document.querySelector(`dialog[open] ${sel}`)?.checkVisibility(), form);
/** Presses a button as a person does, so that the focus comes back to it. @param {string} selector */
async function press(selector) {
  await sheet.page.focus(selector);
  await sheet.click(selector);
}

/** @type {ReturnType<typeof handsOf>['gate']} */
const gate = (part, method) => hands.gate(part, method);

// ------------------------------------------------------------------ the members

test('every account has one row: name, role and what else is known, the former ones last', async () => {
  await open({ users: [...household(), person(97, '<b id="injected">Eve</b>', { avatar_data: PIXEL, avatar_color: '#FDE047' })] });
  assert.deepEqual(await names(), ['Zoe', 'Mara', '<b id="injected">Eve</b>', 'Anna', 'Carla', 'Dora']);
  assert.equal(await sheet.see('#injected'), null);
  const [mom, other, worker, admin, former] = await Promise.all(['settings.familyRoleMom', 'settings.familyRoleOther', 'housekeeping.workerRole', 'settings.systemAdminBadge', 'settings.memberFormerBadge'].map((key) => sheet.t(key)));
  assert.deepEqual(await meta(ROW(me)), [`@u${me} · ${mom} · ${admin}`]);
  assert.deepEqual(await meta(ROW(92)), [`@u92 · ${other}`, `${await sheet.t('settings.memberPhoneMeta', { value: '0171 1' })} · zoe@example.org`]);
  assert.deepEqual(await meta(ROW(94)), [`@u94 · ${worker}`]);
  assert.deepEqual(await meta(ROW(96)), [`@u96 · ${other} · ${former}`]);
  assert.equal((await sheet.see(`${ROW(me)} .settings-member__self`))?.text, await sheet.t('settings.memberYou'));

  assert.equal((await sheet.see(NAME(92)))?.attrs['aria-label'], await sheet.t('common.editNamed', { name: 'Zoe' }));
  assert.equal(await sheet.see(NAME(96)), null, 'a former account cannot be edited');
  assert.ok(await sheet.see('[data-reactivate-user="96"]'), 'but reactivated');
  assert.ok(await sheet.see(REMOVE(96)), 'or removed');
  assert.equal((await sheet.see(REMOVE(92)))?.text, await sheet.t('settings.removeMemberNamed', { name: 'Zoe' }));
  assert.equal(await sheet.see(REMOVE(me)), null, 'nobody removes the own account here');
  assert.deepEqual([await sheet.see(`[data-reset-layout="${me}"]`) !== null, await sheet.see('[data-reset-layout="96"]')], [true, null]);

  assert.equal((await sheet.see(`${ROW(92)} .settings-avatar`))?.text, 'Z');
  const picture = await sheet.see(`${ROW(97)} .settings-avatar img`);
  assert.deepEqual([picture?.attrs.src, picture?.attrs.alt, picture?.attrs.loading], [PIXEL, '<b id="injected">Eve</b>', 'lazy']);
  assert.ok((await sheet.see(`${ROW(97)} .settings-avatar`))?.classes.includes('settings-avatar--ink'), 'dark letters on a bright disc');
  assert.equal(await sheet.page.$eval(`${ROW(92)} .settings-avatar`, (el) => getComputedStyle(el).backgroundColor), 'rgb(37, 99, 235)');
  assert.equal((await sheet.see('#add-member-btn'))?.shown, true);
});

test('no members and a list that cannot be read are said, and the list can be asked for again', async () => {
  await open({ users: [] });
  assert.equal((await sheet.see(`${LIST} > li.form-hint`))?.text, await sheet.t('settings.familyEmpty'));

  sheet.answer('GET /auth/users', refusal(), 500);
  await hands.open(FAMILY);
  const card = `${LIST} > li .settings-retry-state`;
  await sheet.says(`${card} [role="alert"]`, await sheet.t('common.errorServer'));
  assert.equal((await sheet.see('#add-member-btn'))?.shown, false, 'nothing is added to a list nobody knows');
  sheet.answer('GET /auth/users', { data: household() });
  await sheet.click(`${card} button`);
  await sheet.until('the members stand', () => document.querySelectorAll('#members-list > .settings-member').length === 5);
  assert.equal((await sheet.see('#add-member-btn'))?.shown, true);
  await press('#add-member-btn');
  await dialogOpen('#add-member-form');
});

test('removing a member asks first and says what became of the account', async () => {
  await open();
  await sheet.click(REMOVE(92));
  const words = await hands.answered(false);
  for (const key of ['settings.removeMemberConfirm', 'settings.removeMemberConfirmDetail']) assert.ok(words.includes(await sheet.t(key, { name: 'Zoe' })), words);
  await hands.dialogGone();
  assert.deepEqual([sheet.takeWrites(), (await ids()).includes(92)], [[], true]);

  sheet.answer('DELETE /auth/users/92', { outcome: 'deactivated' });
  await sheet.click(REMOVE(92));
  await sheet.until('the question opens', () => document.querySelector('dialog[open] #confirm-modal-ok.btn--danger'));
  await hands.answered(true);
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.memberDeactivatedToast', { name: 'Zoe' })]);
  assert.deepEqual([await ids(), await sheet.see(NAME(92))], [[me, 93, 94, 92, 96], null], 'the row stays among the former ones');
  assert.ok((await meta(ROW(92)))[0].endsWith(await sheet.t('settings.memberFormerBadge')));

  sheet.answer('DELETE /auth/users/93', { outcome: 'deleted' });
  await hands.dialogGone();
  await sheet.click(REMOVE(93));
  await hands.answered(true);
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.memberDeletedToast', { name: 'Anna' })]);
  assert.deepEqual(await ids(), [me, 94, 92, 96]);
  await hands.dialogGone();

  // Open tasks stay assigned, so the message names them (#3783).
  sheet.answer('DELETE /auth/users/94', { outcome: 'deactivated', open_tasks: [{ id: 501, title: 'Pay rent' }, { id: 502, title: 'Water plants' }] });
  await sheet.click(REMOVE(94));
  await hands.answered(true);
  const name94 = household().find((member) => member.id === 94)?.display_name;
  const titles = 'Pay rent, Water plants';
  assert.deepEqual(await sheet.toast(), ['default', `${await sheet.t('settings.memberDeactivatedToast', { name: name94 })} ${await sheet.t('settings.memberDeactivatedOpenTasks', { titles })}`]);
  assert.match(await sheet.t('settings.memberDeactivatedOpenTasks', { titles }), /Pay rent/);
  assert.match(await sheet.t('settings.memberDeactivatedOpenTasks', { titles }), /Water plants/);

  sheet.answer('DELETE /auth/users/94', refusal(), 500);
  await sheet.click(REMOVE(94));
  await hands.answered(true);
  await hands.failedToast();
  assert.deepEqual(await ids(), [me, 92, 94, 96], 'the one removed last stands last among the former ones');
});

test('reactivating a former member asks first, moves them back to active, and refreshes on conflict', async () => {
  const REACTIVATE = (/** @type {number} */ id) => `[data-reactivate-user="${id}"]`;
  await open();
  await sheet.click(REACTIVATE(96));
  const words = await hands.answered(false);
  for (const key of ['settings.reactivateMemberConfirm', 'settings.reactivateMemberConfirmDetail']) assert.ok(words.includes(await sheet.t(key, { name: 'Dora' })), words);
  await hands.dialogGone();
  assert.deepEqual(sheet.takeWrites(), []);

  sheet.answer('POST /auth/users/96/reactivate', { user: person(96, 'Dora', { role: 'member', deactivated_at: null, is_household_member: true }) });
  await sheet.click(REACTIVATE(96));
  await sheet.until('the confirmation opens', () => document.querySelector('dialog[open] #confirm-modal-ok'));
  await hands.answered(true);
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.memberReactivatedToast', { name: 'Dora' })]);
  assert.deepEqual(await ids(), [92, me, 93, 94, 96], 'Dora returns among active members in household order');
  assert.ok(await sheet.see(NAME(96)), 'and can be edited again');
  assert.equal(await sheet.see(REACTIVATE(96)), null);
  assert.equal((await meta(ROW(96)))[0].includes(await sheet.t('settings.memberFormerBadge')), false);

  // Conflict (another admin already reactivated) refreshes the list cleanly.
  await open();
  sheet.answer('POST /auth/users/96/reactivate', refusal('account_already_active', 409), 409);
  sheet.answer('GET /auth/users', { data: household().map((u) => (u.id === 96 ? person(96, 'Dora', { role: 'member', deactivated_at: null, is_household_member: true }) : u)) });
  await sheet.click(REACTIVATE(96));
  await hands.answered(true);
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.memberAlreadyActiveError')]);
  await sheet.until('list reloads without former badge', () => !document.querySelector('[data-reactivate-user="96"]'));
  assert.ok(await sheet.see(NAME(96)));
});

test('resetting a layout asks first and is told', async () => {
  await open();
  sheet.answer('POST /preferences/users/92/reset-layout', { data: {} });
  await sheet.click('[data-reset-layout="92"]');
  await hands.answered(false);
  await hands.dialogGone();
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.click('[data-reset-layout="92"]');
  const words = await hands.answered(true);
  assert.ok(words.includes(await sheet.t('settings.resetMemberLayoutConfirm', { name: 'Zoe' })), words);
  assert.deepEqual((await sheet.writes()).map(({ method, path }) => `${method} ${path}`), ['POST /preferences/users/92/reset-layout']);
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.resetMemberLayoutToast', { name: 'Zoe' })]);
});

// ------------------------------------------------------------------ their order

const REORDER = '/family/members/reorder';
/** @param {number[]} order */
const reordered = (order) => sheet.answer(`PATCH ${REORDER}`, { data: order.map((id, i) => ({ id, sort_order: i + 1 })) });
const handleName = async (/** @type {string} */ name, /** @type {number} */ index, /** @type {number} */ total) => `${await sheet.t('shopping.reorderHandle', { name })}, ${await sheet.t('shopping.reorderPosition', { index, total })}`;

test('the arrow keys move a member, say where it stands and save the whole order', async () => {
  await open();
  assert.equal((await sheet.see('#members-order-hint'))?.shown, true);
  assert.equal(await sheet.page.$$eval('button.settings-member__drag', (all) => all.length), 3, 'only the household has an order');
  assert.equal((await sheet.see(HANDLE(93)))?.attrs['aria-label'], await handleName('Anna', 3, 3));
  assert.equal((await sheet.see(HANDLE(93)))?.attrs.draggable, undefined, 'the attribute takes the gesture from Sortable');

  await sheet.page.focus(HANDLE(92));
  await sheet.page.keyboard.press('ArrowUp');
  await new Promise((resolve) => { setTimeout(resolve, 150); });
  assert.deepEqual(sheet.takeWrites(), [], 'the first one goes no higher');

  reordered([92, 93, me]);
  await sheet.page.focus(HANDLE(93));
  await sheet.page.keyboard.press('ArrowUp');
  const [write] = await sheet.writes();
  assert.deepEqual([write.method, write.path, write.body], ['PATCH', REORDER, { order: [92, 93, me] }]);
  assert.deepEqual(await ids(), [92, 93, me, 94, 96]);
  assert.equal(await focused(), '93', 'the next press moves the same one');
  assert.equal((await sheet.see(HANDLE(93)))?.attrs['aria-label'], await handleName('Anna', 2, 3));
  assert.equal((await sheet.see(HANDLE(me)))?.attrs['aria-label'], await handleName('Mara', 3, 3));
  const said = await sheet.see('#members-order-announce');
  assert.deepEqual([said?.text, said?.attrs.role, said?.attrs['aria-live']], [await sheet.t('category.reorderAnnounce', { name: 'Anna', position: 2, total: 3 }), 'status', 'polite']);
  await hands.quiet();
  assert.deepEqual([await ids(), await sheet.takeToasts()], [[92, 93, me, 94, 96], []]);

  // The own row carries "me" behind the name; its handle and the announcement say the name alone.
  reordered([92, me, 93]);
  await sheet.page.focus(HANDLE(me));
  await sheet.page.keyboard.press('ArrowUp');
  assert.equal((await sheet.see('#members-order-announce'))?.text, await sheet.t('category.reorderAnnounce', { name: 'Mara', position: 2, total: 3 }));
  await sheet.writes();
});

test('while an order is saved the next moves wait and go as one', async () => {
  await open();
  reordered([93, 92, me]);
  const line = await gate(REORDER);
  await sheet.page.focus(HANDLE(93));
  await sheet.page.keyboard.press('ArrowUp');
  await line.waiting(1);
  await sheet.page.keyboard.press('ArrowUp');
  await sheet.page.keyboard.press('ArrowDown');
  await sheet.page.keyboard.press('ArrowUp');
  await new Promise((resolve) => { setTimeout(resolve, 150); });
  assert.equal(await line.count(), 1, 'no second request beside the first');
  await line.passOne();
  await line.waiting(1);
  await line.open();
  assert.deepEqual((await sheet.writes(2)).map(({ body }) => body.order), [[92, 93, me], [93, 92, me]]);
  await hands.quiet();
  assert.deepEqual([await ids(), await focused()], [[93, 92, me, 94, 96], '93']);
});

test('an order that could not be saved goes back, the focus stays on the handle', async () => {
  await open();
  sheet.answer(`PATCH ${REORDER}`, refusal(), 500);
  await sheet.page.focus(HANDLE(93));
  await sheet.page.keyboard.press('ArrowUp');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('quickLinks.orderError')]);
  await sheet.until('the old order stands', (id) => /** @type {HTMLElement} */ (document.querySelectorAll('#members-list > .settings-member')[2]).dataset.id === id, '93');
  assert.equal(await focused(), '93');
  // The list that came back works as the first one did.
  sheet.takeWrites();
  reordered([92, 93, me]);
  await sheet.page.keyboard.press('ArrowUp');
  assert.deepEqual((await sheet.writes())[0].body, { order: [92, 93, me] });
  await sheet.click(NAME(92));
  await dialogOpen('#edit-member-form');
});

test('a member can be dragged by the handle', async () => {
  await open();
  reordered([me, 93, 92]);
  // Sortable is loaded when the list stands.
  await sheet.until('the list can be dragged', () => Object.keys(document.querySelector('#members-list') ?? {}).some((key) => key.startsWith('Sortable')));
  const middle = async (/** @type {string} */ selector) => {
    await sheet.page.$eval(selector, (el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    return sheet.page.$eval(selector, (el) => { const box = el.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, h: box.height }; });
  };
  const from = await middle(HANDLE(92));
  const to = await sheet.page.$eval(ROW(93), (el) => { const box = el.getBoundingClientRect(); return { y: box.y + box.height * 0.8 }; });
  await sheet.page.mouse.move(from.x, from.y);
  await sheet.page.mouse.down();
  await sheet.page.mouse.move(from.x, from.y + 12, { steps: 4 });
  await sheet.page.mouse.move(from.x, to.y, { steps: 20 });
  await new Promise((resolve) => { setTimeout(resolve, 250); });
  await sheet.page.mouse.up();
  assert.deepEqual((await sheet.writes())[0].body, { order: [me, 93, 92] });
  assert.equal((await sheet.see('#members-order-announce'))?.text, await sheet.t('category.reorderAnnounce', { name: 'Zoe', position: 3, total: 3 }));
});

test('a household of one has no order to set', async () => {
  await open({ users: [household()[0], household()[3]] });
  assert.deepEqual([(await sheet.see('#members-order-hint'))?.shown, await sheet.see('.settings-member__drag')], [false, null]);
});

// ------------------------------------------------------------------ a new member

const ADD = '#add-member-form';
/** Opens the dialog and fills what has to be there. */
async function newMember() {
  await press('#add-member-btn');
  await dialogOpen(ADD);
  await sheet.fill('#new-username', ' ben ');
  await sheet.fill('#new-display-name', ' Ben ');
}

test('a new member needs a name and a password, said at the field', async () => {
  await open();
  await press('#add-member-btn');
  await dialogOpen(ADD);
  assert.deepEqual(await foot(), [await sheet.t('settings.cancelAddMember'), await sheet.t('settings.createMember')]);
  for (const [field, key] of [['#new-username', 'usernameLabel'], ['#new-display-name', 'displayNameLabel'], ['#new-member-password', 'memberPasswordLabel'], ['#new-family-role', 'familyRoleLabel'], ['#new-member-phone', 'memberPhoneLabel'], ['#new-member-email', 'memberEmailLabel'], ['#new-system-admin', 'systemAdminLabel']]) {
    assert.ok((await hands.named(field))?.startsWith(await sheet.t(`settings.${key}`)), field);
  }
  assert.equal(await sheet.see('#new-member-sso-only'), null, 'without SSO nobody is offered an account without a password');
  assert.equal(await sheet.see('#new-member-ha-user-id'), null);
  await sheet.submit(ADD);
  for (const field of ['#new-username', '#new-display-name', '#new-member-password']) assert.ok(await sheet.fieldError(field), field);
  await sheet.fill('#new-username', 'ben');
  await sheet.fill('#new-display-name', 'Ben');
  // Only what a person typed can be too short.
  await sheet.page.type('#new-member-password', 'short');
  await sheet.submit(ADD);
  assert.deepEqual([await sheet.fieldError('#new-username'), Boolean(await sheet.fieldError('#new-member-password'))], [null, true]);
  assert.deepEqual(sheet.takeWrites(), []);

  // A child brings starting rights along, and the hint describes the choice only then.
  const hint = async () => [(await sheet.see('#new-member-child-hint'))?.shown, (await sheet.see('#new-family-role'))?.attrs['aria-describedby']];
  assert.deepEqual(await hint(), [false, undefined]);
  await sheet.choose('#new-family-role', 'child');
  assert.deepEqual(await hint(), [true, 'new-member-child-hint']);
  assert.equal((await sheet.see('#new-member-child-hint'))?.text, await sheet.t('settings.childStartHint'));
  await sheet.choose('#new-family-role', 'mom');
  assert.deepEqual(await hint(), [false, undefined]);
});

test('a new member is sent with everything entered, and stands in the list by name', async () => {
  await open();
  await newMember();
  await sheet.fill('#new-member-password', ' long enough ');
  await sheet.choose('#new-family-role', 'dad');
  await sheet.fill('#new-member-phone', ' 0171 2 ');
  await sheet.fill('#new-member-email', 'ben@example.org');
  await sheet.click('#new-system-admin');
  const colour = (await sheet.see('#new-avatar-color'))?.value;
  sheet.answer('POST /auth/users', { user: person(98, 'Ben', { family_role: 'dad' }) });
  const line = await gate('/auth/users', 'POST');
  await sheet.submit(ADD);
  await line.waiting(1);
  assert.equal((await sheet.see('dialog[open] [type="submit"]'))?.disabled, true, 'one press, one account');
  await line.open();
  const [write] = await sheet.writes();
  assert.deepEqual([write.method, write.path], ['POST', '/auth/users']);
  assert.match(colour, /^#[0-9a-f]{6}$/i);
  assert.deepEqual(write.body, {
    username: 'ben', display_name: 'Ben', password: ' long enough ', avatar_color: colour, family_role: 'dad', system_admin: true,
    phone: '0171 2', email: 'ben@example.org', birth_date: null,
  });
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.memberAddedToast', { name: 'Ben' })]);
  await hands.dialogGone();
  assert.deepEqual([await ids(), await focused()], [[92, me, 93, 98, 94, 96], 'add-member-btn']);
  await sheet.click(NAME(98));
  await dialogOpen('#edit-member-form');
});

test('with SSO an account can do without a password, but then needs a way to be found', async () => {
  await open({ sso: { enabled: true, provider: 'homeassistant' } });
  await newMember();
  const state = async () => [
    (await sheet.see('#new-member-password-group'))?.shown,
    ...await sheet.page.evaluate(() => ['#new-member-password', '#new-member-email'].map((sel) => /** @type {HTMLInputElement} */ (document.querySelector(sel)).required)),
  ];
  assert.deepEqual(await state(), [true, true, false]);
  await sheet.fill('#new-member-password', 'typed before');
  await sheet.click('#new-member-sso-only');
  assert.deepEqual([...await state(), (await sheet.see('#new-member-password'))?.value], [false, false, true, '']);
  await sheet.submit(ADD);
  assert.ok(await sheet.fieldError('#new-member-email'));
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.fill('#new-member-ha-user-id', 'AB'.repeat(16));
  assert.deepEqual(await state(), [false, false, false], 'bound to an account of Home Assistant it is found without');
  assert.equal((await sheet.described('#new-member-ha-user-id'))[0], await sheet.t('settings.memberHomeAssistantUserIdHint'));
  sheet.answer('POST /auth/users', { user: person(98, 'Ben') });
  await sheet.submit(ADD);
  const { body } = (await sheet.writes())[0];
  assert.deepEqual([body.sso_only, 'password' in body, body.homeassistant_user_id, body.email], [true, false, 'AB'.repeat(16), null]);
});

test('a refused new member keeps the dialog and what was entered', async () => {
  await open();
  await newMember();
  await sheet.fill('#new-member-password', 'long enough');
  sheet.answer('POST /auth/users', refusal('members_username_taken', 409), 409);
  await sheet.submit(ADD);
  await sheet.until('the reason stands', () => !(/** @type {HTMLElement} */ (document.querySelector('#member-error')).hidden));
  const said = await sheet.see('#member-error');
  assert.ok(said?.text && !said.text.includes('SERVER TEXT'), said?.text);
  assert.equal(said?.attrs.role, 'alert');
  await hands.usable('dialog[open] [type="submit"]');
  assert.equal((await sheet.see('#new-username'))?.value, ' ben ');
  await sheet.click('#cancel-add-member');
  await hands.answered(true);
  await hands.dialogGone();
  assert.deepEqual([(await ids()).length, await focused()], [5, 'add-member-btn']);
});

// ------------------------------------------------------------------ editing a member

const EDIT = '#edit-member-form';
/** @param {number} id */
async function edit(id) {
  await press(NAME(id));
  await dialogOpen(EDIT);
}
const ZOE = {
  username: 'u92', display_name: 'Zoe', avatar_color: '#2563EB', avatar_data: null, family_role: 'other', system_admin: false,
  phone: '0171 1', email: 'zoe@example.org', birth_date: null, birth_year_unknown: false,
};
/** Sends the form and returns the body of the change of Zoe. */
async function savedZoe() {
  await sheet.submit(EDIT);
  const write = (await sheet.writes())[0];
  assert.deepEqual([write.method, write.path], ['PATCH', '/auth/users/92']);
  return write.body;
}

test('editing starts from what is stored and sends it back whole, the caregivers on their own', async () => {
  await open();
  sheet.answer('GET /health/caregivers', { data: { 92: [93] } });
  sheet.answer('PATCH /auth/users/92', { user: person(92, 'Zoe Neu', { sort_order: 1 }) });
  sheet.answer('PUT /health/caregivers/92', { data: {} });
  await edit(92);
  assert.deepEqual(await Promise.all(['username', 'display-name', 'family-role', 'phone', 'email', 'password'].map(async (field) => (await sheet.see(`#edit-member-${field}`))?.value)), ['u92', 'Zoe', 'other', '0171 1', 'zoe@example.org', '']);
  assert.equal((await sheet.see('#edit-member-system-admin'))?.checked, false);
  assert.deepEqual(await foot(), [await sheet.t('common.cancel'), await sheet.t('settings.saveMember')]);
  assert.equal((await sheet.see('#edit-member-avatar-remove'))?.shown, false, 'no picture, nothing to remove');
  assert.deepEqual(await sheet.described('#edit-member-password'), [await sheet.t('settings.resetPasswordHint')]);
  const people = await sheet.page.$$eval('[data-ms-input="member_caregivers"]', (all) => all.map((el) => [Number(/** @type {HTMLInputElement} */ (el).value), /** @type {HTMLInputElement} */ (el).checked]));
  assert.deepEqual(people, [[me, false], [93, true], [94, false], [96, false]], 'everyone but the member');

  await sheet.fill('#edit-member-display-name', ' Zoe Neu ');
  await sheet.click('[data-ms-input="member_caregivers"][value="94"]');
  await sheet.submit(EDIT);
  const [member, care] = await sheet.writes(2);
  assert.deepEqual([member.method, member.path, member.body], ['PATCH', '/auth/users/92', { ...ZOE, display_name: 'Zoe Neu' }], 'no password, unless one was entered');
  assert.deepEqual([care.method, care.path, care.body], ['PUT', '/health/caregivers/92', { caregiver_ids: [93, 94] }]);
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.memberUpdatedToast', { name: 'Zoe Neu' })]);
  await hands.dialogGone();
  assert.deepEqual([(await names())[0], await focused()], ['Zoe Neu', '92']);
});

test('a name with markup stands in the fields as it is', async () => {
  await open({ users: [household()[0], person(92, '"><b id="injected">', { username: '"&x', phone: '"1', email: '"@x' })] });
  await edit(92);
  assert.deepEqual(await Promise.all(['username', 'display-name', 'phone', 'email'].map(async (field) => (await sheet.see(`#edit-member-${field}`))?.value)), ['"&x', '"><b id="injected">', '"1', '"@x']);
  assert.equal(await sheet.see('#injected'), null);
});

test('caregivers that could not be read are neither shown nor overwritten', async () => {
  await open();
  sheet.answer('GET /health/caregivers', refusal(), 500);
  sheet.answer('PATCH /auth/users/92', { user: person(92, 'Zoe', { sort_order: 1 }) });
  await edit(92);
  assert.equal(await sheet.see('[data-ms-input="member_caregivers"]'), null);
  await savedZoe();
  await sheet.toast();
  await hands.quiet();
  assert.deepEqual(sheet.takeWrites(), []);
});

test('empty fields, a new password and the rights of an admin are sent as such', async () => {
  await open();
  sheet.answer('PATCH /auth/users/92', { user: person(92, 'Zoe', { sort_order: 1 }) });
  sheet.answer('PUT /health/caregivers/92', { data: {} });
  await edit(92);
  await sheet.fill('#edit-member-display-name', '  ');
  await sheet.fill('#edit-member-phone', '');
  await sheet.fill('#edit-member-email', '');
  await sheet.fill('#edit-member-display-name', '');
  await sheet.submit(EDIT);
  assert.notEqual(await sheet.fieldError('#edit-member-display-name'), null);
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.fill('#edit-member-display-name', 'Zoe');
  await sheet.fill('#edit-member-password', 'brand new one');
  await sheet.click('#edit-member-system-admin');
  await sheet.choose('#edit-member-family-role', 'child');
  assert.deepEqual(await savedZoe(), { ...ZOE, family_role: 'child', phone: null, email: null, system_admin: true, password: 'brand new one' });
});

test('a birthday without its year is sent as one, and only when it is whole', async () => {
  await open({ users: [household()[0], person(92, 'Zoe', { birth_date: '2000-03-15', birth_year_unknown: true })] });
  sheet.answer('PATCH /auth/users/92', { user: person(92, 'Zoe') });
  sheet.answer('PUT /health/caregivers/92', { data: {} });
  await edit(92);
  assert.equal((await sheet.see('#edit-member-birth-date-year-unknown'))?.checked, true);
  const day = (await sheet.page.$$eval('dialog[open] select[id^="edit-member-birth-date"], dialog[open] input[id^="edit-member-birth-date"]', (all) => all.map((el) => el.id))).find((id) => /day$/.test(id));
  assert.ok(day, 'the day has a field of its own');
  const stored = (await sheet.see(`#${day}`))?.value;
  await sheet.page.$eval(`#${day}`, (el) => { /** @type {HTMLInputElement} */ (el).value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await sheet.submit(EDIT);
  await sheet.says('#edit-member-error', await sheet.t('birthdays.yearlessIncomplete'));
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.page.$eval(`#${day}`, (el, value) => { /** @type {HTMLInputElement} */ (el).value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }, stored);
  const body = await savedZoe();
  assert.deepEqual([body.birth_date?.slice(5), body.birth_year_unknown], ['03-15', true]);
});

test('switching SSO only on and off leads the password field; an account bound elsewhere stays bound', async () => {
  const bound = 'cd'.repeat(16);
  await open({ sso: { enabled: true, provider: 'homeassistant' }, users: [household()[0], person(92, 'Zoe', { sso_only: true, homeassistant_user_id: bound }), person(93, 'Anna')] });
  sheet.answer('PATCH /auth/users/92', { user: person(92, 'Zoe') });
  sheet.answer('PUT /health/caregivers/92', { data: {} });
  await edit(92);
  const state = async () => [
    (await sheet.see('#edit-member-sso-only'))?.checked, (await sheet.see('#edit-member-password-group'))?.shown,
    await sheet.page.$eval('#edit-member-password', (el) => /** @type {HTMLInputElement} */ (el).required),
  ];
  assert.deepEqual(await state(), [true, false, false]);
  await sheet.click('#edit-member-sso-only');
  assert.deepEqual(await state(), [false, true, true], 'without SSO this account has no password yet');
  await sheet.fill('#edit-member-password', 'typed here');
  await sheet.click('#edit-member-sso-only');
  assert.equal((await sheet.see('#edit-member-password'))?.value, '');
  await sheet.fill('#edit-member-ha-user-id', bound.toUpperCase());
  const same = await savedZoe();
  assert.deepEqual([same.sso_only, 'homeassistant_user_id' in same], [true, false], 'the same binding is no change');
  await sheet.toast();
  await hands.dialogGone();

  sheet.takeWrites();
  await edit(92);
  await sheet.fill('#edit-member-ha-user-id', 'ef'.repeat(16));
  assert.equal((await savedZoe()).homeassistant_user_id, 'ef'.repeat(16));
  await sheet.toast();
  await hands.dialogGone();
  await edit(93);
  await sheet.click('#edit-member-sso-only');
  await sheet.click('#edit-member-sso-only');
  assert.deepEqual(await state(), [false, true, false], 'who has a password needs no new one for touching a switch twice');
});

test('a picture is chosen, cut, removed and sent', async () => {
  await open({ users: [household()[0], person(92, 'Zoe', { avatar_data: PIXEL })] });
  sheet.answer('PATCH /auth/users/92', { user: person(92, 'Zoe') });
  sheet.answer('PUT /health/caregivers/92', { data: {} });
  await edit(92);
  const preview = '#edit-member-avatar-preview';
  const remove = '#edit-member-avatar-remove';
  assert.deepEqual([(await sheet.see(`${preview} img`))?.attrs.src, (await sheet.see(remove))?.shown], [PIXEL, true]);
  await sheet.click(remove);
  await sheet.fill('#edit-member-display-name', 'Lea');
  assert.deepEqual([await sheet.see(`${preview} img`), (await sheet.see(preview))?.text, (await sheet.see(remove))?.shown], [null, 'Z', false]);

  /** Puts a file into the field, as the choice of the system does. @param {string} type @param {string} [data] */
  const choose = (type, data = PIXEL) => sheet.page.evaluate((mime, url) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(url.split(',')[1]), (letter) => letter.charCodeAt(0))], 'face', { type: mime }));
    const field = /** @type {HTMLInputElement} */ (document.querySelector('#edit-member-avatar-file'));
    field.files = transfer.files;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }, type, data);
  /** Answers the cut: 0 calls it off, 1 takes it. @param {number} button */
  const cut = async (button) => {
    await sheet.until('the cut opens', () => document.querySelector('.avatar-crop-dialog[open]'));
    await sheet.click('.avatar-crop-dialog__footer button', button);
    await sheet.until('the cut is gone', () => !document.querySelector('.avatar-crop-dialog'));
  };
  const source = async () => (await sheet.see(`${preview} img`))?.attrs.src;

  // The disc is the button: it opens the choice of the hidden field.
  await sheet.page.evaluate(() => {
    const field = /** @type {HTMLInputElement} */ (document.querySelector('#edit-member-avatar-file'));
    field.click = () => { /** @type {any} */ (window).__asked = true; };
  });
  await sheet.click(preview);
  assert.equal(await sheet.page.evaluate('window.__asked'), true);

  await choose('text/plain');
  await sheet.until('the reason stands', () => !(/** @type {HTMLElement} */ (document.querySelector('#edit-member-error')).hidden));
  assert.equal(await source(), undefined);
  await choose('image/png');
  await cut(1);
  await sheet.until('the new picture stands', (sel) => document.querySelector(`${sel} img`), preview);
  const taken = await source();
  assert.match(taken ?? '', /^data:image\/jpeg;base64,/);
  assert.deepEqual([(await sheet.see(`${preview} img`))?.attrs.alt, (await sheet.see(remove))?.shown, (await sheet.see('#edit-member-error'))?.shown], ['Lea', true, false]);
  assert.equal(await sheet.page.$eval('#edit-member-avatar-file', (el) => /** @type {HTMLInputElement} */ (el).files?.length), 0, 'the same file can be chosen again');
  await choose('image/png');
  await cut(0);
  assert.equal(await source(), taken, 'a cut that was called off changes nothing');
  assert.equal((await savedZoe()).avatar_data, taken);
});

test('a refusal stays in the dialog; a member that is gone leaves the list', async () => {
  await open();
  await edit(92);
  sheet.answer('PATCH /auth/users/92', refusal('members_username_taken', 409), 409);
  await savedZoe();
  await sheet.until('the reason stands', () => !(/** @type {HTMLElement} */ (document.querySelector('#edit-member-error')).hidden));
  assert.ok(!(await sheet.see('#edit-member-error'))?.text.includes('SERVER TEXT'));
  await hands.usable('dialog[open] [type="submit"]');
  sheet.answer('PATCH /auth/users/92', refusal('members_member_not_found', 404), 404);
  await savedZoe();
  await hands.failedToast();
  await hands.dialogGone();
  assert.deepEqual(await ids(), [me, 93, 94, 96]);
});

test('a dialog that comes late does not push another aside, nor does its answer close one', async () => {
  await open();
  const line = await gate('/health/caregivers');
  await press(NAME(92));
  await line.waiting(1);
  await hands.openAnother();
  await line.open();
  await hands.anotherStays();
  assert.equal(await sheet.see(EDIT), null);

  // Of two wishes the later one counts, whichever answer comes first.
  const both = await gate('/health/caregivers');
  await sheet.click(NAME(92));
  await both.waiting(1);
  await sheet.click(NAME(93));
  await both.waiting(2);
  await both.open();
  await dialogOpen(EDIT);
  await hands.quiet();
  assert.equal((await sheet.see('#edit-member-username'))?.value, 'u93');

  for (const [form, button, call, answer] of /** @type {Array<[string, string, string, string]>} */ ([
    [EDIT, NAME(92), '/auth/users/92', 'PATCH /auth/users/92'], [ADD, '#add-member-btn', '/auth/users', 'POST /auth/users'],
  ])) {
    await sheet.page.evaluate("import('/components/modal/index.js').then(({ closeModal }) => closeModal({ force: true }))");
    await hands.dialogGone();
    sheet.answer(answer, { user: person(form === EDIT ? 92 : 98, 'Later', { sort_order: 1 }) });
    sheet.answer('PUT /health/caregivers/92', { data: {} });
    if (form === EDIT) await edit(92);
    else { await newMember(); await sheet.fill('#new-member-password', 'long enough'); }
    assert.ok(button);
    const held = await gate(call, answer.split(' ')[0]);
    await sheet.submit(form);
    await held.waiting(1);
    await sheet.page.evaluate("import('/components/modal/index.js').then(({ closeModal }) => closeModal({ force: true }))");
    await hands.dialogGone();
    await hands.openAnother();
    await held.open();
    await sheet.toast();
    await hands.anotherStays();
    assert.ok((await names()).includes('Later'), 'what was saved stands all the same');
  }
});

// ------------------------------------------------------------------ invitations

const INVITES = '#invites-list';
const INVITE_FORM = '#add-invite-form';
const PRESET_HINT = '#invite-preset-hint';

test('open invitations say who, as what and until when', async () => {
  await open({ invites: [INVITE, { id: 8, family_role: 'child', username: '<b id="injected">', expires_at: '2026-11-05T10:00:00Z' }, { id: 9, family_role: 'other', expires_at: '2026-11-06T10:00:00Z' }] });
  const titles = await sheet.page.$$eval(`${INVITES} .settings-member__name`, (all) => all.map((el) => el.textContent?.trim()));
  assert.deepEqual(titles, ['Opa', '<b id="injected">', await sheet.t('settings.invites.untitled')]);
  assert.equal(await sheet.see('#injected'), null);
  const first = await meta(`${INVITES} [data-invite-id="7"]`);
  assert.equal(first[0], ['@opa', await sheet.t('settings.familyRoleGrandparent'), await sheet.t('settings.systemAdminBadge')].join(' · '));
  // The year only goes without saying in the running year, so the fixture lies far from it.
  assert.equal(first[1], await sheet.t('settings.invites.expires', { date: '04.11.2099' }));
  assert.equal((await meta(`${INVITES} [data-invite-id="8"]`))[0], await sheet.t('settings.familyRoleChild'), 'the title is not said twice');

  await open();
  assert.equal((await sheet.see(`${INVITES} > li.form-hint`))?.text, await sheet.t('settings.invites.empty'));
  sheet.answer('GET /auth/invites', refusal(), 500);
  await hands.open(FAMILY);
  await sheet.says(`${INVITES} > li [role="alert"]`, await sheet.t('common.errorServer'));
  assert.equal((await sheet.see('#add-invite-btn'))?.shown, false);
  sheet.answer('GET /auth/invites', { data: { invites: [INVITE] } });
  await sheet.click(`${INVITES} button`);
  await sheet.until('the invitation stands', () => document.querySelector('[data-invite-id="7"]'));
  assert.equal((await sheet.see('#add-invite-btn'))?.shown, true);
});

test('an invitation is withdrawn after a question', async () => {
  await open({ invites: [INVITE] });
  await sheet.click('[data-revoke-invite="7"]');
  const words = await hands.answered(false);
  for (const key of ['settings.invites.revokeConfirm', 'settings.invites.revokeConfirmDetail']) assert.ok(words.includes(await sheet.t(key)), words);
  await hands.dialogGone();
  assert.deepEqual(sheet.takeWrites(), []);
  sheet.answer('DELETE /auth/invites/7', refusal(), 500);
  await sheet.click('[data-revoke-invite="7"]');
  await sheet.until('the question opens', () => document.querySelector('dialog[open] #confirm-modal-ok.btn--danger'));
  await hands.answered(true);
  await hands.failedToast();
  await hands.dialogGone();
  assert.ok(await sheet.see('[data-invite-id="7"]'));
  sheet.answer('DELETE /auth/invites/7', { ok: true });
  await sheet.click('[data-revoke-invite="7"]');
  await hands.answered(true);
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.invites.revoked')]);
  assert.equal((await sheet.see(`${INVITES} > li.form-hint`))?.text, await sheet.t('settings.invites.empty'));
});

test('after inviting the dialog turns into the link', async () => {
  await open({ invites: [INVITE] });
  await press('#add-invite-btn');
  await dialogOpen(INVITE_FORM);
  await sheet.until('the name has the focus, the username is up to the invited', () => document.activeElement?.id === 'invite-display-name');
  assert.deepEqual(await foot(), [await sheet.t('settings.cancelAddMember'), await sheet.t('settings.invites.submit')]);

  await sheet.fill('#invite-email', 'no address');
  await sheet.submit(INVITE_FORM);
  assert.ok(await sheet.fieldError('#invite-email'));
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.fill('#invite-email', 'eve@example.org');
  await sheet.fill('#invite-display-name', ' Eve ');
  await sheet.choose('#invite-permission-preset', 'role');
  await sheet.click('#invite-send-email');
  sheet.answer('POST /auth/invites', refusal('members_username_taken', 409), 409);
  await sheet.submit(INVITE_FORM);
  await sheet.until('the reason stands', () => !(/** @type {HTMLElement} */ (document.querySelector('#invite-error')).hidden));
  assert.ok(!(await sheet.see('#invite-error'))?.text.includes('SERVER TEXT'));
  await hands.usable('dialog[open] [type="submit"]');

  sheet.takeWrites();
  sheet.answer('POST /auth/invites', { data: { invite: { ...INVITE, id: 8, display_name: 'Eve' }, token: 'a+b/c', email_sent: true } });
  await sheet.submit(INVITE_FORM);
  assert.deepEqual((await sheet.writes())[0].body, {
    username: '', display_name: 'Eve', email: 'eve@example.org', family_role: 'other', permission_preset: 'role', system_admin: false, send_email: true,
  });
  await sheet.until('the link stands', () => /** @type {HTMLInputElement} */ (document.querySelector('#invite-link-value')).checkVisibility());
  assert.equal((await sheet.see('#invite-link-value'))?.value, `${new URL(sheet.page.url()).origin}/join?token=a%2Bb%2Fc`);
  assert.equal(await sheet.page.evaluate(() => getSelection()?.toString() || /** @type {HTMLInputElement} */ (document.activeElement).value.slice(/** @type {any} */ (document.activeElement).selectionStart, /** @type {any} */ (document.activeElement).selectionEnd)), (await sheet.see('#invite-link-value'))?.value, 'the link is selected');
  assert.deepEqual([(await sheet.see(INVITE_FORM))?.shown, (await sheet.see('#invite-email-note'))?.text, (await sheet.see('#invite-email-note'))?.shown], [false, await sheet.t('settings.invites.emailSent'), true]);
  assert.deepEqual(await foot(), [await sheet.t('settings.invites.done'), await sheet.t('settings.invites.copy')], 'nobody invites a second time by the same button');
  assert.deepEqual(await sheet.takeToasts(), [], 'the link is the message');
  assert.deepEqual(await sheet.page.$$eval(`${INVITES} [data-invite-id]`, (all) => all.map((el) => /** @type {HTMLElement} */ (el).dataset.inviteId)), ['8', '7']);
  // What was entered is stored: closing asks for nothing.
  await sheet.click('#invite-done');
  await hands.dialogGone();
  assert.equal(await sheet.see('#confirm-modal-ok'), null);
  assert.equal(await focused(), 'add-invite-btn');
});

test('once the invitation is stored nothing asks to discard it, also when its answer came under that question', async () => {
  await open();
  sheet.answer('POST /auth/invites', { data: { invite: INVITE, token: 'abc', email_sent: false } });
  for (const parked of [false, true]) {
    await press('#add-invite-btn');
    await dialogOpen(INVITE_FORM);
    await sheet.fill('#invite-display-name', 'Eve');
    const post = await hands.gate('/auth/invites', 'POST');
    await sheet.submit(INVITE_FORM);
    await post.waiting(1);
    if (parked) {
      await sheet.page.keyboard.press('Escape');
      await sheet.until('the question stands', () => document.querySelector('dialog[open] #confirm-modal-ok'));
    }
    await post.open();
    await sheet.until('the link stands', () => /** @type {HTMLElement | null} */ (document.querySelector('#invite-link-output'))?.hidden === false);
    if (parked) {
      await hands.answered(false);
      await sheet.click('#invite-done');
    } else await sheet.page.keyboard.press('Escape');
    await hands.dialogGone();
  }
});

test('the link is copied, and said when it could not be', async () => {
  await open();
  sheet.answer('POST /auth/invites', { data: { invite: INVITE, token: 'abc', email_sent: false } });
  await press('#add-invite-btn');
  await dialogOpen(INVITE_FORM);
  await sheet.submit(INVITE_FORM);
  await sheet.until('the link stands', () => /** @type {HTMLInputElement} */ (document.querySelector('#invite-link-value')).checkVisibility());
  assert.equal((await sheet.see('#invite-email-note'))?.shown, false, 'no mail was asked for, none is spoken of');
  const link = (await sheet.see('#invite-link-value'))?.value;
  try {
    await sheet.page.evaluate(() => {
      const win = /** @type {any} */ (window);
      win.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (/** @type {string} */ text) => { win.__copied.push(text); } } });
      win.__exec = (/** @type {boolean} */ works) => { document.execCommand = () => { win.__copied.push('selection'); return works; }; };
    });
    await sheet.click('#invite-link-copy');
    await sheet.says('#invite-copy-status', await sheet.t('settings.invites.copied'));
    assert.deepEqual(await sheet.page.evaluate('window.__copied'), [link]);
    // Without https there is no clipboard: the selected field is the way.
    await sheet.page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); /** @type {any} */ (window).__exec(false); });
    await sheet.click('#invite-link-copy');
    await sheet.says('#invite-copy-status', await sheet.t('settings.invites.copyFailed'));
    await sheet.page.evaluate('window.__exec(true)');
    await sheet.click('#invite-link-copy');
    await sheet.says('#invite-copy-status', await sheet.t('settings.invites.copied'));
    assert.equal((await sheet.see('#invite-copy-status'))?.attrs.role, 'status');
  } finally {
    await sheet.page.evaluate(() => { delete /** @type {any} */ (navigator).clipboard; delete /** @type {any} */ (document).execCommand; });
  }
});

test('the starting rights of an invitation are said in words', async () => {
  await open();
  sheet.answer('GET /permissions/role/other', { data: { modules: { budget: 'none', tasks: 'read' }, capabilities: {} } });
  sheet.answer('GET /permissions/role/mom', { data: { modules: {}, capabilities: { health_use_fasting: 'none' } } });
  sheet.answer('GET /permissions/role/child', { data: { modules: {}, capabilities: {} } });
  sheet.answer('GET /permissions/role/dad', refusal(), 500);
  const [budget, health, fasting, allowed, blocked, extra] = await Promise.all(['nav.budget', 'nav.health', 'health.fasting.permissionLabel', 'settings.permCapabilityAllowed', 'settings.permCapabilityBlocked', 'settings.invites.presetHintChildExtra'].map((key) => sheet.t(key)));
  const role = (/** @type {string} */ name) => sheet.t(`settings.familyRole${name}`);
  await press('#add-invite-btn');
  await dialogOpen(INVITE_FORM);
  const restricted = await sheet.t('settings.invites.presetHintRestricted', { modules: `${budget}, ${health}` });
  await sheet.says(PRESET_HINT, `${restricted} · ${fasting}: ${blocked}`);
  await sheet.choose('#invite-family-role', 'child');
  await sheet.says(PRESET_HINT, `${restricted} ${extra}`);
  assert.equal((await sheet.see('#invite-child-hint'))?.shown, true);
  await sheet.choose('#invite-permission-preset', 'role');
  await sheet.says(PRESET_HINT, await sheet.t('settings.invites.presetHintRoleChild', { role: await role('Child') }));
  await sheet.choose('#invite-family-role', 'other');
  await sheet.says(PRESET_HINT, `${await sheet.t('settings.invites.presetHintRoleLimited', { role: await role('Other'), modules: budget })} · ${fasting}: ${allowed}`);
  await sheet.choose('#invite-family-role', 'mom');
  await sheet.says(PRESET_HINT, `${await sheet.t('settings.invites.presetHintRoleOpen', { role: await role('Mom') })} · ${fasting}: ${blocked}`);
  await sheet.choose('#invite-family-role', 'dad');
  await sheet.says(PRESET_HINT, await sheet.t('settings.invites.presetHintUnavailable'));

  // Asked for once per role, and an answer for a role nobody has chosen any more says nothing.
  sheet.takeRequests();
  await sheet.choose('#invite-family-role', 'mom');
  await hands.quiet();
  assert.deepEqual(sheet.takeRequests(), []);
  sheet.answer('GET /permissions/role/relative', { data: { modules: { tasks: 'none' } } });
  const line = await gate('/permissions/role/relative');
  await sheet.choose('#invite-family-role', 'relative');
  await line.waiting(1);
  await sheet.choose('#invite-permission-preset', 'restricted');
  await line.open();
  await hands.quiet();
  await sheet.says(PRESET_HINT, `${restricted} · ${fasting}: ${blocked}`);
});

test('without the list of rights and without SSO the sheet still stands', async () => {
  await open();
  sheet.answer('GET /auth/oidc/config', refusal(), 500);
  sheet.answer('GET /permissions/catalog', refusal(), 500);
  await hands.open(FAMILY);
  assert.equal((await ids()).length, 5);
  await press('#add-invite-btn');
  await dialogOpen(INVITE_FORM);
  await sheet.says(PRESET_HINT, await sheet.t('settings.invites.presetHintUnavailable'));
});

// ------------------------------------------------------------------ two-factor for the household

test('two-factor for the household shows whom it meets, and is saved at once', async () => {
  await open();
  const toggle = '#two-factor-require';
  assert.deepEqual([(await sheet.see(toggle))?.checked, (await sheet.see(toggle))?.disabled, await hands.named(toggle)], [false, false, await sheet.t('settings.twoFactorRequireLabel')]);
  assert.deepEqual(await sheet.described(toggle), [await sheet.t('settings.twoFactorHouseholdHint')]);
  const people = await sheet.page.$$eval('#two-factor-members > li', (all) => all.map((el) => [...el.querySelectorAll('span')].map((part) => part.textContent?.trim())));
  assert.deepEqual(people, [['Mara', await sheet.t('settings.twoFactorMemberOn')], ['Zoe <b>', await sheet.t('settings.twoFactorMemberOff')]]);
  assert.deepEqual(await sheet.page.$$eval('#two-factor-members [data-lucide]', (all) => all.map((el) => el.getAttribute('data-lucide'))), ['shield-check', 'shield-off']);

  sheet.answer('PUT /auth/2fa/require', refusal(), 500);
  await sheet.click(toggle);
  assert.deepEqual((await sheet.writes())[0].body, { required: true });
  await sheet.until('the reason stands', () => !(/** @type {HTMLElement} */ (document.querySelector('#two-factor-household-error')).hidden));
  assert.deepEqual([(await sheet.see(toggle))?.checked, (await sheet.see('#two-factor-household-error'))?.text.includes('SERVER TEXT')], [false, false]);
  await hands.usable(toggle);
  sheet.answer('PUT /auth/2fa/require', { required: true });
  const line = await gate('/auth/2fa/require');
  await sheet.click(toggle);
  await line.waiting(1);
  assert.deepEqual([(await sheet.see(toggle))?.disabled, (await sheet.see('#two-factor-household-error'))?.shown], [true, false]);
  await line.open();
  await hands.usable(toggle);
  assert.equal((await sheet.see(toggle))?.checked, true);
});

test('who may not see two-factor of the household does not see the card', async () => {
  await open();
  sheet.answer('GET /auth/2fa/overview', refusal('admin_required', 403), 403);
  await hands.open(FAMILY);
  assert.deepEqual([await sheet.see('#two-factor-household-card'), (await sheet.see('#add-invite-btn'))?.shown], [null, true]);
});
