/**
 * Module: behaviour tests of API access and the wall tablets (Phase 4, R1 admin)
 * Purpose: what public/settings/pages/admin-api.ts and admin-displays.ts show and send: tokens made,
 *          copied, revoked and removed, and a list that keeps itself up to date (#1683); tablets
 *          paired, set up, revoked and deleted. Written against the sheets before their redraw with
 *          lit-html, so that it does not change an expectation. Both lists are measured at 375 px.
 *
 * The rules (validity, scopes, what is still active, the clock of the refresh) stand in
 * test-api-token-defaults.js and test-api-token-remove.js, overtaken loads of the tablets in
 * test-display-pairing-address.js.
 *
 * Run: npm run test:settings-admin-access-browser (builds the browser-test layout first)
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

const DAY = 86_400_000;
const inMs = (/** @type {number} */ ms) => new Date(Date.now() + ms).toISOString();
/** A moment as the app writes it. @param {string} iso */
const when = (iso) => /** @type {Promise<string>} */ (sheet.page.evaluate(async (path, at) => (await import(path)).dateTimeText(new Date(at)), '/utils/date-format.js', iso));
/** What has the focus: its id, its row, or its tag. */
const focused = () => sheet.page.evaluate(() => {
  const el = /** @type {HTMLElement | null} */ (document.activeElement);
  const row = /** @type {HTMLElement | null | undefined} */ (el?.closest('[data-api-token-id]'));
  return el?.id || (row ? `token ${row.dataset.apiTokenId}` : '') || el?.dataset.displayRevoke || el?.tagName || '';
});
/** Presses a button as a person does, so that the focus comes back to it. @param {string} selector */
async function press(selector) {
  await sheet.page.focus(selector);
  await sheet.click(selector);
}
/**
 * Opens the menu of a row that stands in view already: the focus would scroll the page there
 * smoothly, and a scroll closes a menu.
 * @param {string} trigger @param {string} entry
 */
async function openMenu(trigger, entry) {
  await sheet.page.evaluate((sel) => new Promise((resolve) => {
    const el = /** @type {HTMLElement} */ (document.querySelector(sel));
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    el.focus({ preventScroll: true });
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }), trigger);
  await sheet.click(trigger);
  await sheet.until('the menu stands', (sel) => document.querySelector(sel)?.checkVisibility(), entry);
  await sheet.until('its button says so', (sel) => document.querySelector(sel)?.getAttribute('aria-expanded') === 'true', trigger);
}
/** Opens the menu of a row and chooses its entry. @param {string} trigger @param {string} entry */
async function choose(trigger, entry) {
  await openMenu(trigger, entry);
  await sheet.click(entry);
}
/** The words of each element. @param {string} selector */
const texts = (selector) => sheet.page.$$eval(selector, (all) => all.map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''));
/** What stands before the form, and what is folded away behind "more" until a person opens it. */
async function folded() {
  assert.equal(await sheet.page.$eval('.settings-hint-fold__more', (el) => /** @type {HTMLDetailsElement} */ (el).open), false);
  return [(await texts('.settings-hint-fold > .form-hint'))[0], (await texts('.settings-hint-fold__body'))[0]];
}
/** The error line, when it shows. */
const errorOf = (/** @type {string} */ selector) => sheet.see(`${selector}:not([hidden])`);

// ------------------------------------------------------------------ API access

const API = '/settings/admin/api';
const ACTIVE = '#api-token-list';
const PAST = '#api-token-inactive-list';
const FORM = '#api-token-form';
const REVOKE = (/** @type {number} */ id) => `[data-revoke-api-token="${id}"]`;
const MORE = (/** @type {number} */ id) => `[data-api-token-id="${id}"] .popover-menu__trigger`;
const REMOVE = (/** @type {number} */ id) => `[data-remove-api-token="${id}"]`;
const SCOPE = (/** @type {string} */ key) => `[data-scope-module="${key}"]`;

/** @param {number} id @param {string} name @param {object} [extra] */
const token = (id, name, extra = {}) => ({
  id, name, token_prefix: `yuvomi_${id}`, subject_user_id: me, subject_name: 'Mara', scopes: null, active: true,
  expires_at: null, last_used_at: null, revoked_at: null, ...extra,
});
const tokens = () => [
  token(1, 'Calendar <b id="injected">'),
  token(2, 'Backup', { scopes: ['tasks:read', 'notes:read'], expires_at: '2099-01-02T10:00:00Z', last_used_at: '2026-10-01T08:00:00Z' }),
  token(3, 'Old', { active: false, expires_at: '2026-10-02T10:00:00Z' }),
  token(4, 'Gone', { active: false, revoked_at: '2026-10-01T10:00:00Z' }),
];

/** @param {object[]} [list] @param {object} [catalog] */
async function openApi(list = tokens(), catalog = { scopeModuleKeys: ['tasks', 'notes', 'ext:unknown'] }) {
  sheet.answer('GET /permissions/catalog', { data: catalog });
  answerTokens(list);
  await hands.open(API);
}
const answerTokens = (/** @type {object[]} */ list) => sheet.answer('GET /auth/api-tokens', { data: list, subjects: [{ id: 91, display_name: 'Anna' }, { id: me, display_name: 'Mara' }, { id: 93, username: 'zoe' }] });
const rows = async () => sheet.page.evaluate((a, b) => [a, b].map((list) => [...document.querySelectorAll(`${list} > [data-api-token-id]`)].map((el) => Number(/** @type {HTMLElement} */ (el).dataset.apiTokenId))), ACTIVE, PAST);
const listed = (/** @type {number[]} */ active, /** @type {number[]} */ past) => sheet.until(`tokens ${active} | ${past}`, (want) => (
  JSON.stringify(['#api-token-list', '#api-token-inactive-list'].map((list) => [...document.querySelectorAll(`${list} > [data-api-token-id]`)].map((el) => Number(/** @type {HTMLElement} */ (el).dataset.apiTokenId)))) === want
), JSON.stringify([active, past]));
/** Fills in what a token needs. */
async function newToken() {
  await sheet.fill('#api-token-name', '  Home ');
  await sheet.choose(SCOPE('tasks'), 'write');
}

test('tokens stand in two lists, each row with what is known and the one thing to do', async () => {
  await openApi();
  assert.deepEqual(await rows(), [[1, 2], [3, 4]]);
  assert.deepEqual(await texts(`${ACTIVE} .settings-member__name`), ['Calendar <b id="injected">', 'Backup']);
  assert.equal(await sheet.see('#injected'), null);
  const prefix = await sheet.t('settings.apiTokenPrefix');
  const [full, limited] = await texts(`${ACTIVE} .settings-member__meta`);
  assert.equal(full, ['Mara', `${prefix}: yuvomi_1...`, await sheet.t('settings.apiTokenScopeFull'), await sheet.t('settings.apiTokenNeverExpires'), await sheet.t('settings.apiTokenNeverUsed'), await sheet.t('settings.apiTokenActive')].join(' · '));
  assert.equal(limited, ['Mara', `${prefix}: yuvomi_2...`, await sheet.t('settings.apiTokenScopeSummary', { count: 2 }),
    `${await sheet.t('settings.apiTokenExpires')}: ${await when('2099-01-02T10:00:00Z')}`,
    `${await sheet.t('settings.apiTokenLastUsed')}: ${await when('2026-10-01T08:00:00Z')}`, await sheet.t('settings.apiTokenActive')].join(' · '));
  assert.deepEqual((await texts(`${PAST} .settings-member__meta`)).map((line) => line.split(' · ').at(-1)), [await sheet.t('settings.apiTokenExpired'), await sheet.t('settings.apiTokenRevoked')]);
  assert.equal((await sheet.see(REVOKE(1)))?.attrs['aria-label'], await sheet.t('settings.apiTokenRevokeNamed', { name: 'Calendar <b id="injected">' }));
  assert.equal((await sheet.see(MORE(3)))?.attrs['aria-label'], await sheet.t('common.moreActionsNamed', { name: 'Old' }));
  assert.deepEqual([await sheet.see(REVOKE(3)), await sheet.see(REMOVE(1))], [null, null]);
  assert.equal((await sheet.see('#api-token-inactive-section'))?.shown, true);
  assert.deepEqual(await texts('[data-section-id="admin-api"] .settings-section__title'), [await sheet.t('settings.apiTokensTitle'), await sheet.t('settings.apiTokensInactiveTitle')]);
  assert.deepEqual(await folded(), [await sheet.t('settings.apiTokensHint'), await sheet.t('settings.apiTokensMcpHint')]);
});

test('without tokens, or without active ones, the list says which', async () => {
  await openApi([]);
  assert.equal((await sheet.see(`${ACTIVE} > li.form-hint`))?.text, await sheet.t('settings.apiTokensEmpty'));
  assert.equal((await sheet.see('#api-token-inactive-section'))?.shown, false);
  await openApi(tokens().slice(2));
  assert.equal((await sheet.see(`${ACTIVE} > li.form-hint`))?.text, await sheet.t('settings.apiTokensNoneActive'));
});

test('a list that could not be read says so and is read again', async () => {
  sheet.answer('GET /permissions/catalog', refusal(), 500);
  sheet.answer('GET /auth/api-tokens', refusal(), 500);
  await hands.open(API);
  assert.equal((await sheet.see(`${ACTIVE} [role="alert"]`))?.text.includes(await sheet.t('common.errorServer')), true);
  // Without the catalog the core modules stand in the form.
  assert.ok(await sheet.see(SCOPE('dashboard')));
  answerTokens(tokens());
  await sheet.click(`${ACTIVE} button`);
  await listed([1, 2], [3, 4]);
  await newToken();
  sheet.answer('POST /auth/api-tokens', { data: token(9, 'Home'), token: 'secret' });
  await sheet.submit(FORM);
  assert.equal((await sheet.writes()).length, 1, 'the form works after the second read');
});

test('a new token starts with ninety days and a limit', async () => {
  await openApi();
  const days = async (/** @type {number} */ count) => {
    // The day in the zone of the page, not of the test: its calendar moves on, its clock stays.
    const until = await sheet.page.evaluate((n) => { const at = new Date(); at.setDate(at.getDate() + n); return at.toISOString(); }, count);
    return sheet.t('settings.apiTokenValidityUntil', { date: (await when(until)).slice(0, 10) });
  };
  const hint = async () => (await sheet.described('#api-token-validity'))[0] ?? null;
  assert.deepEqual([(await sheet.see('#api-token-validity'))?.value, (await sheet.see('#api-token-expires-row'))?.shown], ['90', false]);
  assert.ok((await hint())?.startsWith((await days(90)).slice(0, -1)), String(await hint()));
  await sheet.choose('#api-token-validity', '30');
  assert.ok((await hint())?.startsWith((await days(30)).slice(0, -1)), String(await hint()));
  await sheet.choose('#api-token-validity', 'never');
  assert.equal(await hint(), await sheet.t('settings.apiTokenValidityNeverHint'));
  await sheet.choose('#api-token-validity', 'custom');
  assert.deepEqual([await hint(), (await sheet.see('#api-token-validity-hint'))?.shown, (await sheet.see('#api-token-expires-row'))?.shown], [null, false, true]);
  await sheet.choose('#api-token-validity', '365');
  assert.equal((await sheet.see('#api-token-expires-row'))?.shown, false);

  assert.deepEqual(await sheet.page.$$eval('#api-token-subject option', (all) => all.map((el) => el.textContent)), ['Anna', 'Mara', 'zoe']);
  assert.equal((await sheet.see('#api-token-subject'))?.value, String(me));
  assert.equal(await hands.named(SCOPE('tasks')), await sheet.t('settings.apiTokenScopeModules.tasks'));
  assert.equal(await hands.named(SCOPE('ext:unknown')), 'ext:unknown');
  assert.deepEqual([(await sheet.see('#api-token-scope-limit'))?.checked, (await sheet.see('#api-token-scope-grid'))?.shown], [true, true]);
  await sheet.click('#api-token-scope-limit');
  assert.equal((await sheet.see('#api-token-scope-grid'))?.shown, false);
});

test('a token is made once, shown once, and the form is ready for the next', async () => {
  await openApi();
  assert.equal((await sheet.see('#api-token-created'))?.shown, false);
  await newToken();
  await sheet.choose(SCOPE('notes'), 'read');
  sheet.answer('POST /auth/api-tokens', { data: token(9, 'Home'), token: 'yuvomi_secret' });
  const held = await hands.gate('/auth/api-tokens', 'POST');
  await sheet.submit(FORM);
  await held.waiting(1);
  assert.equal((await sheet.see(`${FORM} [type=submit]`))?.disabled, true);
  await held.open();
  const [{ body, path }] = await sheet.writes();
  assert.equal(path, '/auth/api-tokens');
  const { expires_at, ...rest } = body;
  assert.deepEqual(rest, { name: 'Home', subject_user_id: me, scopes: ['tasks:read', 'tasks:write', 'notes:read'] });
  assert.ok(Math.abs(Date.parse(expires_at) - Date.now() - 90 * DAY) < 2 * 3_600_000, expires_at);
  await hands.told('settings.apiTokenCreatedToast');
  assert.deepEqual(await rows(), [[9, 1, 2], [3, 4]]);
  assert.deepEqual([(await sheet.see('#api-token-created-value'))?.value, await focused()], ['yuvomi_secret', 'api-token-created-value']);
  assert.equal((await sheet.see('#api-token-created'))?.shown, true);
  assert.deepEqual([(await sheet.see('#api-token-name'))?.value, (await sheet.see('#api-token-subject'))?.value, (await sheet.see(SCOPE('tasks')))?.value, (await sheet.see(`${FORM} [type=submit]`))?.disabled], ['', String(me), 'none', false]);

  // The next one hides the last secret at once.
  await newToken();
  await sheet.choose('#api-token-validity', 'never');
  await sheet.choose('#api-token-subject', '91');
  await sheet.click('#api-token-scope-limit');
  sheet.answer('POST /auth/api-tokens', refusal('account_deactivated'), 409);
  await sheet.submit(FORM);
  assert.deepEqual((await sheet.writes())[0].body, { name: 'Home', subject_user_id: 91, expires_at: null });
  await sheet.says('#api-token-error', await sheet.t('settings.apiTokenErrorSubjectDeactivated'));
  assert.equal((await sheet.see('#api-token-created'))?.shown, false);
  assert.equal((await sheet.see('#api-token-name'))?.value, '  Home ', 'a refusal keeps the form');
});

test('a token without a name, a module or a valid date is not sent', async () => {
  await openApi();
  await sheet.submit(FORM);
  assert.notEqual(await sheet.page.$eval('#api-token-name', (el) => el.getAttribute('aria-invalid')), null);
  await sheet.fill('#api-token-name', 'Home');
  await sheet.submit(FORM);
  await sheet.says('#api-token-error', await sheet.t('settings.apiTokenScopeRequired'));
  await sheet.choose(SCOPE('tasks'), 'read');
  await sheet.choose('#api-token-validity', 'custom');
  await sheet.submit(FORM);
  await sheet.says('#api-token-error', await sheet.t('settings.apiTokenInvalidExpiration'));
  assert.deepEqual(sheet.takeWrites(), []);
  await sheet.page.$eval('#api-token-expires', (el) => { /** @type {any} */ (el).value = '2099-03-04T05:06'; });
  sheet.answer('POST /auth/api-tokens', { data: token(9, 'Home'), token: 'secret' });
  await sheet.submit(FORM);
  assert.equal((await sheet.writes())[0].body.expires_at, '2099-03-04T04:06:00.000Z', 'the page lives in Berlin (component-harness.js), wherever the test runs');
  await sheet.toast();
  assert.deepEqual([(await sheet.see('#api-token-expires'))?.value, (await sheet.see('#api-token-expires-row'))?.shown, await errorOf('#api-token-error')], ['', false, null]);
});

test('the new token is copied, or left marked where the browser refuses', async () => {
  await openApi();
  await newToken();
  sheet.answer('POST /auth/api-tokens', { data: token(9, 'Home'), token: 'yuvomi_secret' });
  await sheet.submit(FORM);
  await sheet.toast();
  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (/** @type {string} */ text) => { /** @type {any} */ (window).__copied = text; } } });
  });
  await sheet.click('#api-token-copy');
  await hands.told('settings.apiTokenCopied');
  assert.equal(await sheet.page.evaluate('window.__copied'), 'yuvomi_secret');
  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    /** @type {HTMLElement} */ (document.activeElement).blur();
  });
  await sheet.click('#api-token-copy');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.apiTokenCopyFailed')]);
  assert.deepEqual(await sheet.page.$eval('#api-token-created-value', (el) => {
    const field = /** @type {HTMLInputElement} */ (el);
    return [document.activeElement === field, field.selectionStart, field.selectionEnd];
  }), [true, 0, 'yuvomi_secret'.length]);
});

test('revoking asks first, and the row moves to what no longer works', async () => {
  await openApi();
  sheet.answer('DELETE /auth/api-tokens/2', { data: {} });
  await press(REVOKE(2));
  const asked = await hands.answered(false);
  for (const part of [await sheet.t('settings.apiTokenRevokeConfirm', { name: 'Backup' }), await sheet.t('settings.apiTokenRevokeDetail')]) assert.ok(asked.includes(part), asked);
  await hands.dialogGone();
  assert.deepEqual([sheet.takeWrites(), await focused()], [[], 'token 2']);
  await press(REVOKE(2));
  await hands.answered(true);
  await sheet.writes();
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.apiTokenRevokedToast')]);
  assert.deepEqual(await rows(), [[1], [2, 3, 4]]);

  sheet.answer('DELETE /auth/api-tokens/1', refusal(), 500);
  await press(REVOKE(1));
  await hands.answered(true);
  await hands.failedToast();
  assert.deepEqual(await rows(), [[1], [2, 3, 4]]);
});

test('removing asks first; a token that still works stays, one already gone goes', async () => {
  await openApi();
  sheet.answer('POST /auth/api-tokens/3/remove', { data: {} });
  await choose(MORE(3), REMOVE(3));
  const asked = await hands.answered(false);
  for (const part of [await sheet.t('settings.apiTokenRemoveConfirm', { name: 'Old' }), await sheet.t('settings.apiTokenRemoveDetail')]) assert.ok(asked.includes(part), asked);
  assert.deepEqual(sheet.takeWrites(), []);
  await choose(MORE(3), REMOVE(3));
  await hands.answered(true);
  assert.deepEqual((await sheet.writes())[0].body, {});
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.apiTokenRemovedToast')]);
  assert.deepEqual(await rows(), [[1, 2], [4]]);

  sheet.answer('POST /auth/api-tokens/4/remove', refusal('api_token_active'), 409);
  answerTokens([token(1, 'Calendar'), token(4, 'Gone')]);
  await choose(MORE(4), REMOVE(4));
  await hands.answered(true);
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.apiTokenRemoveActive')]);
  await listed([1, 4], []);

  await openApi(tokens());
  sheet.answer('POST /auth/api-tokens/4/remove', refusal('api_tokens_not_found'), 404);
  await choose(MORE(4), REMOVE(4));
  await hands.answered(true);
  assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.apiTokenRemovedToast')]);
  assert.deepEqual(await rows(), [[1, 2], [3]]);

  sheet.answer('POST /auth/api-tokens/3/remove', refusal(), 500);
  await choose(MORE(3), REMOVE(3));
  await hands.answered(true);
  await hands.failedToast();
  assert.deepEqual(await rows(), [[1, 2], [3]]);
});

test('a token that expires moves by itself and keeps the focus on its row', async () => {
  const soon = inMs(1500);
  await openApi([token(1, 'Calendar'), token(5, 'Soon', { expires_at: soon })]);
  await sheet.page.focus(REVOKE(5));
  answerTokens([token(1, 'Calendar'), token(5, 'Soon', { expires_at: soon, active: false })]);
  await listed([1], [5]);
  assert.equal(await focused(), 'token 5');
  assert.equal((await sheet.see(MORE(5)))?.shown, true);
});

/** The person comes back to the page. */
const cameBack = () => sheet.page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });

test('what another device changed while a menu was open shows once it is closed (#3709)', async () => {
  await openApi();
  await openMenu(MORE(3), REMOVE(3));
  answerTokens([...tokens(), token(6, 'Elsewhere')]);
  await cameBack();
  await hands.quiet();
  assert.deepEqual([await rows(), (await sheet.see(REMOVE(3)))?.shown], [[[1, 2], [3, 4]], true], 'the open menu is not drawn away');
  await sheet.page.keyboard.press('Escape');
  await listed([1, 2, 6], [3, 4]);
  assert.equal(await focused(), 'token 3');
});

test('a question that is cancelled gives the focus back to its row, also when the list was redrawn (#3709)', async () => {
  for (const [ask, id, next] of /** @type {Array<[() => Promise<void>, number, object[]]>} */ ([
    [() => choose(MORE(3), REMOVE(3)), 3, [...tokens(), token(6, 'Elsewhere')]],
    [() => press(REVOKE(2)), 2, tokens().map((each) => (each.id === 2 ? { ...each, active: false } : each))],
  ])) {
    await openApi();
    await ask();
    await sheet.until('the question opens', () => document.querySelector('dialog[open] #confirm-modal-ok'));
    answerTokens(next);
    await cameBack();
    await sheet.until('the list is drawn again behind it', (row, count) => {
      const seen = document.querySelectorAll('[data-api-token-id]').length;
      return seen === count && document.querySelector(row);
    }, `[data-api-token-id="${id}"] .popover-menu__trigger`, next.length);
    await hands.answered(false);
    await hands.dialogGone();
    await hands.quiet();
    assert.equal(await focused(), `token ${id}`);
  }
});

test('a token that could not be revoked or removed gives the focus back to its row, but takes it from nobody (#3709)', async () => {
  for (const [ask, id, call, method, next, stand] of /** @type {Array<[() => Promise<void>, number, string, string, object[], [number[], number[]]]>} */ ([
    [() => press(REVOKE(2)), 2, 'DELETE /auth/api-tokens/2', 'DELETE', tokens().map((each) => (each.id === 2 ? { ...each, active: false } : each)), [[1], [2, 3, 4]]],
    [() => choose(MORE(3), REMOVE(3)), 3, 'POST /auth/api-tokens/3/remove', 'POST', [...tokens(), token(6, 'Elsewhere')], [[1, 2, 6], [3, 4]]],
  ])) {
    for (const when of ['at once', 'later', 'while the person is elsewhere']) {
      await openApi();
      // In the app the sheet stands in the page root; there a closing dialog puts a focus whose button is gone.
      await sheet.page.evaluate(() => { /** @type {HTMLElement} */ (document.querySelector('.settings-section')).id = 'main-content'; });
      sheet.answer(call, refusal(), 500);
      await ask();
      await sheet.until('the question opens', () => document.querySelector('dialog[open] #confirm-modal-ok'));
      answerTokens(next);
      await cameBack();
      await listed(...stand);
      const held = when === 'at once' ? null : await hands.gate('/auth/api-tokens/', method);
      await hands.answered(true);
      await hands.dialogGone();
      if (held) {
        await held.waiting(1);
        if (when !== 'later') await sheet.page.focus('#api-token-name');
        await held.open();
      }
      await hands.failedToast();
      await hands.quiet();
      assert.equal(await focused(), when === 'while the person is elsewhere' ? 'api-token-name' : `token ${id}`, `${call} fails ${when}`);
    }
  }
});

// ------------------------------------------------------------------ wall tablets

const DISPLAYS = '/settings/admin/displays';
const LIST = '#display-list';
const CARD = (/** @type {number} */ id) => `[data-display="${id}"]`;
const CREATE = '#display-form';
const OPTIONS = (/** @type {number} */ id) => `#display-options-${id}-form`;
const CHOSEN = { night_from: 21, night_until: 7, idle_seconds: 60, show_clock: false, cover_photo: true };

const devices = () => [
  { id: 1, label: 'Kitchen <i>', last_seen_at: '2026-10-01T08:00:00Z', revoked_at: null },
  { id: 2, label: null, last_seen_at: null, revoked_at: null },
  { id: 3, label: 'Old', last_seen_at: '2026-09-01T08:00:00Z', revoked_at: '2026-10-02T08:00:00Z' },
];
const displays = () => [
  { id: 7, display_name: 'Hall <b id="injected">', show_screensaver: true, device_settings: CHOSEN, devices: devices() },
  { id: 8, display_name: 'Office', show_screensaver: false, device_settings: null, devices: [] },
];
const answerDisplays = (/** @type {object[]} */ list) => sheet.answer('GET /displays', { data: list, area_modules: ['calendar', 'tasks', 'weather'] });
async function openDisplays(list = /** @type {object[]} */ (displays())) {
  answerDisplays(list);
  await hands.open(DISPLAYS);
}
const cards = () => sheet.page.$$eval(`${LIST} > [data-display]`, (all) => all.map((el) => Number(/** @type {HTMLElement} */ (el).dataset.display)));
const standing = (/** @type {number[]} */ want) => sheet.until(`tablets ${want}`, (ids) => (
  JSON.stringify([...document.querySelectorAll('#display-list > [data-display]')].map((el) => Number(/** @type {HTMLElement} */ (el).dataset.display))) === ids
), JSON.stringify(want));
const DEVICE = (/** @type {number} */ id) => `${CARD(7)} .settings-members > li:nth-child(${id})`;

test('a tablet has its card: its devices, the photos and its own settings', async () => {
  await openDisplays();
  assert.deepEqual(await cards(), [7, 8]);
  assert.deepEqual(await texts(`${LIST} .settings-card__title`), ['Hall <b id="injected">', 'Office']);
  assert.equal(await sheet.see('#injected'), null);
  assert.deepEqual([(await texts(`${CARD(7)} > .form-hint`))[0], (await texts(`${CARD(8)} > .form-hint`))[0]], [await sheet.t('settings.displayPaired'), await sheet.t('settings.displayNotPaired')]);
  assert.deepEqual(await texts(`${CARD(7)} .settings-member__name`), ['Kitchen <i>', await sheet.t('settings.displayDeviceUnnamed'), 'Old']);
  assert.deepEqual(await texts(`${CARD(7)} .settings-member__meta`), [
    await sheet.t('settings.displayDeviceLastSeen', { when: await when('2026-10-01T08:00:00Z') }), await sheet.t('settings.displayDeviceNeverSeen'),
    await sheet.t('settings.displayDeviceRevokedAt', { when: await when('2026-10-02T08:00:00Z') }),
  ]);
  assert.equal((await sheet.see(`${DEVICE(1)} button`))?.attrs['aria-label'], await sheet.t('settings.displayRevokeNamed', { name: 'Hall <b id="injected">' }));
  assert.equal((await sheet.see(`${DEVICE(3)} .popover-menu__trigger`))?.attrs['aria-label'], await sheet.t('common.moreActionsNamed', { name: 'Old' }));

  assert.deepEqual([(await sheet.see('#display-screensaver-7'))?.checked, (await sheet.see('#display-screensaver-8'))?.checked], [true, false]);
  assert.deepEqual(await sheet.described('#display-screensaver-7'), [await sheet.t('settings.displayScreensaverHint')]);
  const chosen = async (/** @type {number} */ id) => sheet.page.$eval(OPTIONS(id), (el) => {
    const form = /** @type {any} */ (el).elements;
    return [form.night_from.value, form.night_until.value, form.idle_seconds.value, form.show_clock.checked, form.cover_photo.checked];
  });
  assert.deepEqual(await chosen(7), ['21', '7', '60', false, true]);
  assert.deepEqual((await chosen(8)).slice(0, 2), ['22', '6'], 'the defaults, until a first save');
  assert.equal((await chosen(8))[2], '300', 'five minutes, not the first step of the list');
  assert.deepEqual([await sheet.see(`${CARD(7)} [data-display-local-hint]`), (await sheet.see(`${CARD(8)} [data-display-local-hint]`))?.text], [null, await sheet.t('settings.displayDeviceSettingsLocal')]);

  assert.equal((await sheet.see('#display-areas-hint'))?.text, await sheet.t('settings.displaysAreasHint', { areas: `${await sheet.t('settings.apiTokenScopeModules.calendar')}, ${await sheet.t('settings.apiTokenScopeModules.tasks')} und ${await sheet.t('settings.apiTokenScopeModules.weather')}` }));
  assert.equal(await sheet.page.$eval('#display-areas-hint', (el) => /** @type {HTMLElement} */ (el).hidden), false);
  assert.equal((await sheet.see('#display-pair-address'))?.text, `${new URL(sheet.page.url()).origin}/pair`);
  assert.equal((await sheet.see('#display-wall-mode-link'))?.attrs.href, '/settings/personal/device');
  const [lead, more] = await folded();
  assert.equal(lead, await sheet.t('settings.displaysLead'));
  assert.ok(more.startsWith(await sheet.t('settings.displaysMore')), more);

  await openDisplays([{ ...displays()[0], devices: [devices()[2]] }]);
  assert.equal((await texts(`${CARD(7)} > .form-hint`))[0], await sheet.t('settings.displayNotPaired'), 'a revoked device pairs nothing');
});

test('no tablet is one answer, a list nobody could read is another', async () => {
  await openDisplays([]);
  assert.equal((await sheet.see(`${LIST} > li.form-hint`))?.text, await sheet.t('settings.displayEmpty'));
  sheet.answer('GET /displays', refusal(), 500);
  await hands.open(DISPLAYS);
  assert.ok((await sheet.see(`${LIST} > li [role="alert"]`))?.text.includes(await sheet.t('common.errorServer')));
  answerDisplays(displays());
  await sheet.click(`${LIST} button`);
  await standing([7, 8]);
});

test('a new tablet needs a name and is fetched with the list', async () => {
  await openDisplays([]);
  await sheet.submit(CREATE);
  assert.equal(await sheet.page.$eval('#display-name', (el) => el.getAttribute('aria-invalid')), 'true');
  await sheet.fill('#display-name', '   ');
  await sheet.submit(CREATE);
  assert.deepEqual(sheet.takeWrites(), []);

  await sheet.fill('#display-name', ' Hall ');
  sheet.answer('POST /displays', refusal(), 500);
  await sheet.submit(CREATE);
  await sheet.says('#display-error', await sheet.t('common.errorGeneric'));
  assert.deepEqual([(await sheet.writes())[0].body, (await sheet.see('#display-name'))?.value], [{ display_name: 'Hall' }, ' Hall ']);

  sheet.answer('POST /displays', { data: { id: 7 } });
  answerDisplays(displays());
  const held = await hands.gate('/displays', 'POST');
  await sheet.submit(CREATE);
  await held.waiting(1);
  assert.deepEqual([(await sheet.see(`${CREATE} [type=submit]`))?.disabled, await errorOf('#display-error')], [true, null]);
  await held.open();
  await standing([7, 8]);
  await hands.quiet();
  assert.deepEqual(sheet.takeRequests().map(({ method, path }) => `${method} ${path}`), ['POST /displays', 'GET /auth/me', 'GET /displays'], 'who reads along is asked again');
  assert.deepEqual([(await sheet.see('#display-name'))?.value, (await sheet.see(`${CREATE} [type=submit]`))?.disabled], ['', false]);
});

test('the photo switch counts at once and falls back when it was not saved', async () => {
  await openDisplays();
  sheet.answer('PATCH /displays/8', { data: {} });
  const held = await hands.gate('/displays/8', 'PATCH');
  await sheet.click('#display-screensaver-8');
  await held.waiting(1);
  assert.equal((await sheet.see('#display-screensaver-8'))?.disabled, true);
  await held.open();
  assert.deepEqual((await sheet.writes())[0].body, { show_screensaver: true });
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.displayScreensaverOn', { name: 'Office' })]);
  sheet.answer('PATCH /displays/8', refusal(), 500);
  await sheet.click('#display-screensaver-8');
  await sheet.says('#display-error', await sheet.t('common.errorGeneric'));
  assert.deepEqual([(await sheet.see('#display-screensaver-8'))?.checked, (await sheet.see('#display-screensaver-8'))?.disabled], [true, false]);

  sheet.answer('PATCH /displays/8', refusal('displays_display_not_found'), 404);
  answerDisplays(displays().slice(0, 1));
  await sheet.click('#display-screensaver-8');
  await standing([7]);
  assert.equal((await sheet.see('#display-error'))?.text, await sheet.t('settings.displayErrorGone'));
});

test('the settings of a tablet go out as one, and the two hours never meet', async () => {
  await openDisplays();
  const barred = (/** @type {string} */ name) => sheet.page.$$eval(`${OPTIONS(8)} [name="${name}"] option`, (all) => all.filter((el) => /** @type {HTMLOptionElement} */ (el).disabled).map((el) => /** @type {HTMLOptionElement} */ (el).value));
  assert.deepEqual([await barred('night_from'), await barred('night_until')], [['6'], ['22']]);
  await sheet.choose(`${OPTIONS(8)} [name="night_from"]`, '20');
  assert.deepEqual(await barred('night_until'), ['20']);
  await sheet.choose(`${OPTIONS(8)} [name="idle_seconds"]`, '60');
  const before = await sheet.page.$eval(OPTIONS(8), (el) => /** @type {any} */ (el).elements.show_clock.checked);
  await sheet.click('#display-options-8-clock');
  sheet.answer('PATCH /displays/8', { data: {} });
  const held = await hands.gate('/displays/8', 'PATCH');
  await sheet.submit(OPTIONS(8));
  await held.waiting(1);
  assert.equal(await sheet.page.$$eval(`${OPTIONS(8)} :is(input, select, button)`, (all) => all.every((el) => /** @type {HTMLInputElement} */ (el).disabled)), true);
  await held.open();
  const { device_settings } = (await sheet.writes())[0].body;
  assert.deepEqual({ ...device_settings, cover_photo: null }, { night_from: 20, night_until: 6, idle_seconds: 60, show_clock: !before, cover_photo: null, night_only: false });
  await sheet.says(`${OPTIONS(8)} [data-display-settings-status]`, await sheet.t('common.savedNamed', { name: 'Office' }));
  assert.equal(await sheet.see(`${CARD(8)} [data-display-local-hint]`), null);
  assert.equal((await sheet.see(`${OPTIONS(8)} [type=submit]`))?.disabled, false);

  sheet.answer('PATCH /displays/8', refusal(), 500);
  await sheet.submit(OPTIONS(8));
  await sheet.says(`${OPTIONS(8)} [data-display-settings-status]`, await sheet.t('common.errorGeneric'));
  sheet.answer('PATCH /displays/8', refusal('displays_display_not_found'), 404);
  answerDisplays(displays().slice(0, 1));
  await sheet.submit(OPTIONS(8));
  await standing([7]);
  assert.equal((await sheet.see('#display-error'))?.text, await sheet.t('settings.displayErrorGone'));
});

test('a pairing code is asked for once and shown in two groups', async () => {
  await openDisplays();
  assert.equal((await sheet.see('[data-display-code="8"]'))?.shown, false);
  sheet.answer('POST /displays/8/pairing-code', { data: { code: 'ABCDEFGHIJ' } });
  const held = await hands.gate('/pairing-code', 'POST');
  await sheet.click('[data-display-pair="8"]');
  await sheet.click('[data-display-pair="8"]');
  await held.waiting(1);
  await held.open();
  await sheet.says('[data-display-code-value="8"]', 'ABCDE FGHIJ');
  assert.equal((await sheet.writes()).length, 1);
  assert.equal((await sheet.see('[data-display-pair="8"]'))?.disabled, false);
  assert.equal((await sheet.see('[data-display-code="7"]'))?.shown, false);
  sheet.answer('POST /displays/8/pairing-code', refusal('displays_display_not_found'), 404);
  answerDisplays(displays().slice(0, 1));
  await sheet.click('[data-display-pair="8"]');
  await standing([7]);
  assert.equal((await sheet.see('#display-error'))?.text, await sheet.t('settings.displayErrorGone'));
});

test('a device is revoked, then removed, each after a question', async () => {
  await openDisplays();
  const revoke = `${DEVICE(1)} [data-display-revoke]`;
  await press(revoke);
  const asked = await hands.answered(false);
  for (const part of [await sheet.t('settings.displayRevokeConfirm', { name: 'Hall <b id="injected">' }), await sheet.t('settings.displayRevokeDetail')]) assert.ok(asked.includes(part), asked);
  assert.deepEqual(sheet.takeWrites(), []);
  const [display] = displays();
  sheet.answer('POST /displays/7/devices/1/revoke', { data: {} });
  answerDisplays([{ ...display, devices: display.devices.map((each) => ({ ...each, revoked_at: '2026-10-03T08:00:00Z' })) }]);
  await press(revoke);
  await hands.answered(true);
  await standing([7]);
  assert.equal((await sheet.writes())[0].path, '/displays/7/devices/1/revoke');
  await sheet.until('the menu took the place of the button', (sel) => document.querySelector(sel), `${DEVICE(1)} .popover-menu__trigger`);

  const remove = () => choose(`${DEVICE(1)} .popover-menu__trigger`, '[data-display-remove-device="7"][data-device="1"]');
  sheet.answer('POST /displays/7/devices/1/remove', refusal('display_device_active'), 409);
  await remove();
  const detail = await hands.answered(true);
  assert.ok(detail.includes(await sheet.t('settings.displayRemoveDeviceDetail')), detail);
  await sheet.says('#display-error', await sheet.t('settings.displayRemoveDeviceActive'));
  await hands.quiet();
  sheet.takeWrites();
  // Someone else was faster: what was wanted is reached.
  sheet.answer('POST /displays/7/devices/1/remove', refusal('displays_device_not_found'), 404);
  answerDisplays([{ ...display, devices: display.devices.slice(1) }]);
  await remove();
  await hands.answered(true);
  await sheet.until('the device is gone', (sel) => document.querySelectorAll(sel).length === 2, `${CARD(7)} .settings-members > li`);
  assert.equal(await errorOf('#display-error'), null);
});

test('a tablet is deleted after a question, also when someone else was faster', async () => {
  await openDisplays();
  await press('[data-display-delete="8"]');
  const asked = await hands.answered(false);
  for (const part of [await sheet.t('settings.displayDeleteConfirm', { name: 'Office' }), await sheet.t('settings.displayDeleteDetail')]) assert.ok(asked.includes(part), asked);
  await hands.dialogGone();
  sheet.answer('DELETE /displays/8', refusal(), 500);
  await press('[data-display-delete="8"]');
  await hands.answered(true);
  await sheet.says('#display-error', await sheet.t('common.errorGeneric'));
  await hands.dialogGone();
  sheet.answer('DELETE /displays/8', { data: {} });
  answerDisplays(displays().slice(0, 1));
  sheet.takeRequests();
  await press('[data-display-delete="8"]');
  await hands.answered(true);
  await standing([7]);
  assert.deepEqual(sheet.takeRequests().map(({ method, path }) => `${method} ${path}`), ['DELETE /displays/8', 'GET /auth/me', 'GET /displays']);
  sheet.answer('DELETE /displays/7', refusal('displays_display_not_found'), 404);
  answerDisplays([]);
  await press('[data-display-delete="7"]');
  await hands.answered(true);
  await standing([]);
  assert.equal(await errorOf('#display-error'), null);
});

// ------------------------------------------------------------------ on a phone (#1683)

test('at 375 px the rows of both lists keep in the page, their buttons at the end and big enough', async () => {
  const desk = sheet;
  sheet = await openSheetPage(harness, { device: 'mobile' });
  hands = handsOf(sheet);
  try {
    for (const [open, scope] of /** @type {Array<[() => Promise<void>, string]>} */ ([
      [openApi, ':is(#api-token-list, #api-token-inactive-list) > .settings-member'], [openDisplays, '#display-list .settings-members > .settings-member'],
    ])) {
      await open();
      const seen = await sheet.page.evaluate((sel) => ({
        page: [document.documentElement.scrollWidth, window.innerWidth],
        rows: [...document.querySelectorAll(sel)].map((row) => {
          const button = /** @type {HTMLElement} */ (row.querySelector(':scope > button'));
          const info = /** @type {HTMLElement} */ (row.querySelector('.settings-member__info'));
          const [r, b, i] = [row, button, info].map((el) => el.getBoundingClientRect());
          return {
            overflow: row.scrollWidth - row.clientWidth, right: Math.round(r.right - b.right), gap: Math.round(b.left - i.right),
            width: Math.round(b.width), height: Math.round(b.height), beside: b.top < i.bottom && b.bottom > i.top,
          };
        }),
      }), scope);
      if (process.env.SHOW_PHONE_ROWS) console.log(JSON.stringify(seen));
      assert.deepEqual(seen.page, [375, 375]);
      assert.ok(seen.rows.length >= 3, 'active and past rows are measured');
      for (const row of seen.rows) {
        assert.ok(row.overflow <= 0 && row.right >= 0 && row.right <= 16 && row.gap >= 0 && row.beside, JSON.stringify(row));
        assert.ok(row.width >= 44 && row.height >= 44, JSON.stringify(row));
      }
    }
    assert.deepEqual(await sheet.finish(), []);
  } finally {
    sheet = desk;
    hands = handsOf(sheet);
  }
});
