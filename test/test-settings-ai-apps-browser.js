/**
 * Module: behaviour tests of the settings for AI apps (#4201)
 * Purpose: what public/settings/pages/personal-ai.ts and admin-ai-apps.ts show and send: the
 *          connections of a person and of the household, ending them, the household switch as a
 *          pause, why it cannot work, and the apps registered by hand with their secret. Plus the
 *          sidebar, which lists the sheet only for a person who needs it.
 *
 * What the server decides (who may end what, the reasons, the count, `ai_apps_visible`) stands in
 * test-oauth-routes.js and test-ai-access.js; the child rule of the rights sheet in
 * test-settings-admin-permissions-browser.js.
 *
 * Run: npm run test:settings-ai-apps-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/settings-module-hands.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openSheetPage, refusal, PREFERENCES } from './settings-sheet-harness.js';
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

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  sheet = await openSheetPage(harness);
  hands = handsOf(sheet);
}, { timeout: 120_000 });

afterEach(async () => {
  await sheet.page.evaluate("import('/components/modal/index.js').then(({ closeModal }) => closeModal({ force: true }))");
  await hands.dialogGone();
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

const SHEET = '/settings/personal/ai';
const ADMIN = '/settings/admin/api';
const ENTRY = '.settings-shell__navigation-list [data-leaf-id="personal-ai"]';
const HOSTILE = 'Claude <img src=x onerror=alert(1)>';

const text = (/** @type {string} */ key, params = {}) => sheet.t(`settings.aiApps.${key}`, params);
/** @param {string} selector */
const texts = (selector) => sheet.page.$$eval(selector, (all) => all.map((el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''));
const focused = () => sheet.page.evaluate(() => {
  const el = /** @type {HTMLElement | null} */ (document.activeElement);
  return el?.dataset.aiDisconnect || el?.dataset.aiRevoke || el?.id || el?.tagName || '';
});
/** Presses a button as a person does, so that the focus comes back to it. @param {string} selector */
async function press(selector) {
  await sheet.page.focus(selector);
  await sheet.click(selector);
}

const OWN = [
  { id: 11, app: { name: HOSTILE, host: 'claude.example' }, redirect_host: 'claude.example', scopes: ['tasks:read', 'tasks:write', 'shopping:read'], created_at: '2026-03-02T10:00:00Z', last_used_at: '2026-03-04T11:30:00Z' },
  { id: 12, app: { name: 'By hand', host: null }, redirect_host: 'hand.example', scopes: ['calendar:read'], created_at: '2026-03-01T10:00:00Z', last_used_at: null },
];
const OTHERS = [{ id: 21, person: { id: 5, name: 'Omar' }, app: { name: 'ChatGPT', host: 'chatgpt.example' } }];
const MCP = 'https://yuvomi.example.com/mcp';

/** What the router does with GET /preferences at the start (shell/router/session-sync.ts). @param {boolean} visible */
const startedWith = (visible) => sheet.page.evaluate(`import('/settings/ai-apps-visibility.js').then((store) => store.setAiAppsVisible(${visible}))`);

/** Opens the personal sheet. @param {object} [data] @param {{ role?: string, visible?: boolean }} [options] */
async function openPersonal(data = {}, { role = 'member', visible = true } = {}) {
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, ai_apps_visible: visible } });
  sheet.answer('GET /oauth/connections', { data: { own: OWN, others: OTHERS, may_connect: true, paused: false, mcp_url: MCP, ...data } });
  await startedWith(visible);
  await sheet.open(SHEET, { role });
}

const CLIENT = { id: 1, client_id: 'client-1', name: HOSTILE, redirect_uris: ['https://app.example/cb'], auth_method: 'none', created_by: 1, created_at: '2026-03-02T10:00:00Z', revoked_at: null };

/** Opens the administration sheet with the section. @param {{ status?: object, clients?: object[], visible?: boolean }} [options] */
async function openAdmin({ status = {}, clients = [], visible = false } = {}) {
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, ai_apps_visible: visible } });
  sheet.answer('GET /auth/api-tokens', { data: [] });
  sheet.answer('GET /oauth/status', { data: { enabled: true, blocked_reason: null, active_connections: 0, ...status } });
  sheet.answer('GET /oauth/clients', { data: clients });
  await startedWith(visible);
  await sheet.open(ADMIN, { role: 'admin' });
}

// ------------------------------------------------------------------ the personal sheet

test('each connection names its app with the address, its rights and its times', async () => {
  await openPersonal();
  const rows = await texts('#ai-apps-own .settings-member__info');
  assert.equal(rows.length, 2);
  assert.ok(rows[0].startsWith(`${HOSTILE} claude.example`), rows[0]);
  const module = (/** @type {string} */ key) => sheet.t(`settings.apiTokenScopeModules.${key}`);
  const [read, write] = [await sheet.t('settings.apiTokenScopeRead'), await sheet.t('aiConnect.levelWrite')];
  assert.ok(rows[0].includes(`${await module('tasks')}: ${write} · ${await module('shopping')}: ${read}`), rows[0]);
  assert.ok(rows[0].includes(await sheet.t('settings.apiTokenLastUsed')));
  assert.ok(rows[1].startsWith(`By hand ${await text('registeredByHand')}`), rows[1]);
  assert.ok(rows[1].includes(await sheet.t('settings.devicesNeverUsed')));
  assert.equal(await sheet.see('.settings-page img[onerror]'), null, 'the name is text');
  assert.equal((await sheet.see('#ai-apps-state')), null);
  assert.deepEqual(await sheet.described('#ai-apps-address'), [await text('addressHint')]);
  assert.equal((await sheet.see('#ai-apps-address'))?.value, MCP);
});

test('disconnecting asks, takes the row away and moves the focus on', async () => {
  await openPersonal();
  sheet.answer('DELETE /oauth/connections/11', { data: { id: 11 } });
  await press('[data-ai-disconnect="11"]');
  const question = await hands.answered(false);
  assert.ok(question.includes(HOSTILE), 'the question names the app');
  assert.ok(question.includes(`claude.example - ${await text('disconnectDetail')}`), `and where it comes from: ${question}`);
  assert.deepEqual(sheet.takeWrites(), []);
  await press('[data-ai-disconnect="11"]');
  await hands.answered(true);
  await sheet.until('the row is gone', () => document.querySelectorAll('#ai-apps-own .ai-app').length === 1);
  assert.deepEqual((await sheet.writes()).map(({ method, path }) => `${method} ${path}`), ['DELETE /oauth/connections/11']);
  assert.equal(await focused(), '12');

  // Ended on another device meanwhile: what was asked for is true.
  sheet.answer('DELETE /oauth/connections/12', refusal('ai_connection_not_found', 404), 404);
  await press('[data-ai-disconnect="12"]');
  assert.ok((await hands.answered(true)).includes(`${await text('registeredByHand')} · hand.example - `));
  await sheet.says('#ai-apps-own', await text('ownEmpty'));
  assert.equal(await focused(), 'ai-apps-own-title');
});

test('a connection that could not be ended stays and says so', async () => {
  await openPersonal();
  sheet.answer('DELETE /oauth/connections/11', refusal(), 500);
  await press('[data-ai-disconnect="11"]');
  await hands.answered(true);
  await hands.failedToast();
  assert.equal((await sheet.see('[data-ai-disconnect="11"]'))?.disabled, false);

  // A 404 that does not speak of the connection ended nothing.
  sheet.answer('DELETE /oauth/connections/11', refusal(undefined, 404), 404);
  await press('[data-ai-disconnect="11"]');
  await hands.answered(true);
  await hands.failedToast();
  assert.equal((await sheet.see('[data-ai-disconnect="11"]'))?.disabled, false);
});

test('every disconnect button says where its app comes from', async () => {
  await openPersonal({}, { role: 'admin' });
  const label = async (/** @type {number} */ id) => (await sheet.see(`[data-ai-disconnect="${id}"]`))?.attrs['aria-label'];
  assert.equal(await label(11), `${await text('disconnectNamed', { app: HOSTILE })} (claude.example)`);
  assert.equal(await label(12), `${await text('disconnectNamed', { app: 'By hand' })} (${await text('registeredByHand')} · hand.example)`);
  assert.equal(await label(21), `${await text('disconnectNamedOther', { app: 'ChatGPT', name: 'Omar' })} (chatgpt.example)`);
});

test('a paused household says so without the reason, and ending still works', async () => {
  await openPersonal({ paused: true, may_connect: false, mcp_url: null });
  assert.equal((await sheet.see('#ai-apps-state'))?.text, await text('paused'));
  assert.equal(await sheet.see('#ai-apps-address'), null);
  assert.doesNotMatch((await sheet.see('.settings-leaf'))?.text ?? '', /BASE_URL|https/);
  sheet.answer('DELETE /oauth/connections/11', { data: { id: 11 } });
  await press('[data-ai-disconnect="11"]');
  await hands.answered(true);
  await sheet.until('the row is gone', () => document.querySelectorAll('#ai-apps-own .ai-app').length === 1);
});

test('without the permission the sheet says who can give it, and shows no address', async () => {
  await openPersonal({ own: [], may_connect: false });
  assert.equal((await sheet.see('#ai-apps-state'))?.text, await text('notAllowed'));
  assert.equal(await sheet.see('#ai-apps-address'), null);
  assert.equal((await sheet.see('#ai-apps-own'))?.text, await text('ownEmpty'));
});

test('the household list names person and app; only an administrator can end there', async () => {
  await openPersonal({ others: [{ ...OTHERS[0], id: undefined }] });
  assert.deepEqual(await texts('#ai-apps-others .settings-member__info'), ['ChatGPT chatgpt.example Omar']);
  assert.equal(await sheet.see('#ai-apps-others button'), null);
  assert.equal(await sheet.see('#ai-apps-permissions-link'), null);

  await openPersonal({}, { role: 'admin' });
  assert.equal((await sheet.see('#ai-apps-permissions-link'))?.attrs.href, '/settings/admin/permissions');
  sheet.answer('DELETE /oauth/connections/21', { data: { id: 21 } });
  await press('[data-ai-disconnect="21"]');
  assert.ok((await hands.answered(true)).includes('chatgpt.example · Omar - '), 'the question names the person');
  await sheet.until('the list is gone', () => !document.querySelector('#ai-apps-others'));
  assert.equal(await focused(), 'ai-apps-own-title');
});

test('the address is copied', async () => {
  await openPersonal();
  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (/** @type {string} */ value) => { /** @type {any} */ (window).__copied = value; } } });
  });
  await press('[data-ai-copy="ai-apps-address"]');
  await hands.told('common.addressCopied');
  assert.equal(await sheet.page.evaluate('window.__copied'), MCP);
});

// ------------------------------------------------------------------ the sidebar

test('the sheet stands in list and search only for a person who needs it, and opens under its address either way', async () => {
  const found = async () => {
    await sheet.fill('#settings-navigation-search', await text('title'));
    const hits = await sheet.page.$$eval('.settings-shell__navigation-results [data-leaf-id="personal-ai"]', (all) => all.length);
    await sheet.fill('#settings-navigation-search', '');
    return hits;
  };
  await openPersonal({}, { visible: false });
  assert.equal(await sheet.see(ENTRY), null);
  assert.equal(await found(), 0);
  assert.equal((await sheet.see('#ai-apps-own .ai-app'))?.shown, true, 'the address works');

  await openPersonal({ own: [OWN[0]] });
  assert.equal((await sheet.see(ENTRY))?.shown, true);
  assert.ok(await found() > 0);
  assert.deepEqual(await sheet.page.$$eval('.settings-shell__navigation-group[data-domain-id="personal"] [data-leaf-id]', (all) => all.map((el) => /** @type {HTMLElement} */ (el).dataset.leafId).slice(-2)), ['personal-weather', 'personal-ai']);

  // The last one ended while paused: the entry of the open sheet stays until the sheet is left.
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, ai_apps_visible: false } });
  sheet.answer('DELETE /oauth/connections/11', { data: { id: 11 } });
  await press('[data-ai-disconnect="11"]');
  await hands.answered(true);
  await sheet.says('#ai-apps-own', await text('ownEmpty'));
  await hands.quiet();
  assert.equal((await sheet.see(ENTRY))?.shown, true);
  await sheet.update('/settings/personal/weather');
  await hands.quiet();
  assert.equal(await sheet.see(ENTRY), null);
});

// ------------------------------------------------------------------ the administration

test('switching on says first how many connections come back, and the sidebar follows without a reload', async () => {
  await openAdmin({ status: { enabled: false, active_connections: 2 } });
  assert.equal((await sheet.see('#ai-apps-switch'))?.checked, false);
  assert.equal((await sheet.see('#ai-apps-count'))?.text, await text('waiting', { count: 2 }));
  assert.equal(await sheet.see('#ai-apps-client-form'), null, 'behind the switch');
  await press('#ai-apps-switch');
  assert.ok((await hands.answered(false)).includes(await text('resumeDetail', { count: 2 })));
  await sheet.until('the switch is back', () => /** @type {any} */ (document.querySelector('#ai-apps-switch')).checked === false);
  assert.deepEqual(sheet.takeWrites(), []);
  assert.equal(await sheet.see(ENTRY), null);

  sheet.answer('GET /preferences', { data: { ...PREFERENCES, ai_connect_enabled: true, ai_apps_visible: true } });
  hands.savesAs();
  await press('#ai-apps-switch');
  await hands.answered(true);
  assert.deepEqual(await hands.saved(), { ai_connect_enabled: true });
  await sheet.says('#ai-apps-count', await text('active', { count: 2 }));
  await sheet.until('the sheet is in the sidebar', (entry) => document.querySelector(entry), ENTRY);
  await sheet.until('the registered apps stand', () => document.querySelector('#ai-apps-client-form'));

  // Off is a pause: no question, nothing ended.
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, ai_apps_visible: false } });
  await press('#ai-apps-switch');
  assert.deepEqual(await hands.saved(), { ai_connect_enabled: false });
  await sheet.says('#ai-apps-count', await text('waiting', { count: 2 }));
  await sheet.until('the sheet left the sidebar', (entry) => !document.querySelector(entry), ENTRY);
});

test('without waiting connections there is no question, and a switch that was not saved goes back', async () => {
  await openAdmin({ status: { enabled: false } });
  hands.refuses();
  await press('#ai-apps-switch');
  await hands.failedToast();
  assert.equal((await sheet.see('#ai-apps-switch'))?.checked, false);
  hands.savesAs();
  await press('#ai-apps-switch');
  await sheet.until('the registered apps stand', () => document.querySelector('#ai-apps-client-form'));
  assert.equal(await sheet.see('dialog[open]'), null);
});

test('a list that cannot be read does not undo the switch, and can be asked for again', async () => {
  await openAdmin({ status: { enabled: false } });
  hands.savesAs();
  sheet.answer('GET /oauth/clients', refusal(), 500);
  await press('#ai-apps-switch');
  await sheet.until('the card says so', () => document.querySelector('#ai-apps-registered .settings-retry-state'));
  assert.deepEqual(await hands.saved(), { ai_connect_enabled: true });
  assert.equal((await sheet.see('#ai-apps-switch'))?.checked, true);
  assert.deepEqual((await sheet.takeToasts()).filter(([type]) => type === 'danger'), [], 'the switch did not fail');
  assert.ok(!(await sheet.see('#ai-apps-registered'))?.text.includes(await text('clientsOff')));

  const again = '#ai-apps-registered .settings-retry-state__button';
  await press(again);
  await sheet.until('the way back has the focus again', (sel) => document.activeElement === document.querySelector(sel), again);
  sheet.answer('GET /oauth/clients', { data: [CLIENT] });
  await press(again);
  await sheet.until('the list stands', () => document.querySelector('#ai-apps-clients-list [data-ai-app="1"]'));
  assert.equal(await sheet.see(again), null);
  assert.equal(await focused(), 'ai-apps-clients-title');
});

test('revoking: gone before counts as done, a switch turned off elsewhere does not', async () => {
  await openAdmin({ clients: [CLIENT, { ...CLIENT, id: 2, client_id: 'client-2', name: 'Second' }], status: { active_connections: 2 } });
  sheet.answer('DELETE /oauth/clients/2', refusal('ai_client_not_found', 404), 404);
  await press('[data-ai-revoke="2"]');
  await hands.answered(true);
  assert.deepEqual(await sheet.toast(), ['success', await text('clientRevokeDone', { app: 'Second' })]);
  await sheet.until('it stands apart', () => document.querySelector('#ai-apps-clients-revoked [data-ai-app="2"]'));

  // Any other failure keeps the row and the button.
  sheet.answer('DELETE /oauth/clients/1', refusal(), 500);
  await press('[data-ai-revoke="1"]');
  await hands.answered(true);
  await hands.failedToast();
  await hands.usable('[data-ai-revoke="1"]');
  await sheet.until('the button has the focus again', () => /** @type {HTMLElement | null} */ (document.activeElement)?.dataset.aiRevoke === '1');

  sheet.answer('DELETE /oauth/clients/1', refusal(undefined, 404), 404);
  sheet.answer('GET /oauth/status', { data: { enabled: false, blocked_reason: null, active_connections: 2 } });
  await press('[data-ai-revoke="1"]');
  await hands.answered(true);
  await hands.failedToast();
  await sheet.until('the switch says off', () => /** @type {any} */ (document.querySelector('#ai-apps-switch')).checked === false);
  assert.equal((await sheet.see('#ai-apps-count'))?.text, await text('waiting', { count: 2 }));
  assert.ok((await sheet.see('#ai-apps-registered'))?.text.includes(await text('clientsOff')));
  assert.equal(await sheet.see('#ai-apps-clients-revoked'), null);
  await sheet.until('the focus stays in the card', () => document.activeElement?.id === 'ai-apps-clients-title');
});

test('an unsuitable BASE_URL is named, and the switch asks nothing', async () => {
  for (const [reason, key] of [['base_url_missing', 'blockedMissing'], ['base_url_not_https', 'blockedHttp'], ['base_url_not_origin', 'blockedOrigin']]) {
    await openAdmin({ status: { enabled: false, blocked_reason: reason, active_connections: 1 } });
    assert.equal((await sheet.see('#ai-apps-blocked'))?.text, await text(key));
  }
  hands.savesAs();
  await press('#ai-apps-switch');
  assert.deepEqual(await hands.saved(), { ai_connect_enabled: true });
  await hands.quiet();
  assert.equal(await sheet.see('#ai-apps-client-form'), null);
  assert.equal((await sheet.see('#ai-apps-count'))?.text, await text('waiting_one', { count: 1 }));
});

test('ending all asks, works while paused, and says what stays', async () => {
  await openAdmin({ status: { enabled: false, active_connections: 2 } });
  await press('#ai-apps-end-all');
  assert.ok((await hands.answered(false)).includes(await text('endAllDetail')));
  assert.deepEqual(sheet.takeWrites(), []);
  sheet.answer('DELETE /oauth/connections', { data: { ended: 2 } });
  sheet.answer('GET /oauth/status', { data: { enabled: false, blocked_reason: null, active_connections: 0 } });
  await press('#ai-apps-end-all');
  await hands.answered(true);
  await hands.told('settings.aiApps.endAllDone');
  assert.deepEqual((await sheet.writes()).map(({ method, path }) => `${method} ${path}`), ['DELETE /oauth/connections']);
  await sheet.until('the count is empty', () => document.querySelector('#ai-apps-count')?.textContent === '');
});

test('an app is registered once, its secret shown once', async () => {
  await openAdmin({ clients: [{ ...CLIENT, id: 2, revoked_at: '2026-03-03T10:00:00Z' }] });
  assert.equal((await sheet.see('#ai-apps-clients-list'))?.text, await text('clientsEmpty'));
  assert.ok((await texts('#ai-apps-clients-revoked .settings-member__info'))[0].startsWith(HOSTILE));
  assert.equal(await sheet.see('#ai-apps-clients-revoked button'), null);

  await sheet.submit('#ai-apps-client-form');
  assert.ok(await sheet.fieldError('#ai-apps-client-name'), 'a name is needed');
  await sheet.fill('#ai-apps-client-name', ' My app ');
  await sheet.fill('#ai-apps-client-redirects', Array.from({ length: 11 }, (_, at) => `https://app.example/${at}`).join('\n'));
  await sheet.submit('#ai-apps-client-form');
  assert.equal(await sheet.fieldError('#ai-apps-client-redirects'), await text('clientRedirectsInvalid'));
  assert.deepEqual(sheet.takeWrites(), []);

  sheet.answer('POST /oauth/clients', refusal('ai_client_redirect_uri_invalid'), 400);
  await sheet.fill('#ai-apps-client-redirects', 'http://app.example');
  await sheet.submit('#ai-apps-client-form');
  await sheet.until('the field says it', () => document.querySelector('#ai-apps-client-redirects')?.getAttribute('aria-invalid') === 'true');
  sheet.takeWrites();

  sheet.answer('POST /oauth/clients', { data: { id: 3, client_id: 'client-3', client_secret: 'made-up-secret' } }, 201);
  await sheet.fill('#ai-apps-client-redirects', 'https://app.example/cb\n\n  http://localhost:8080/cb ');
  await sheet.page.evaluate(() => {
    const button = /** @type {HTMLButtonElement} */ (document.querySelector('#ai-apps-client-form [type=submit]'));
    button.click(); button.click();
  });
  await sheet.until('the details stand', () => document.querySelector('#ai-apps-created'));
  assert.deepEqual(await sheet.writes(), [{
    method: 'POST', path: '/oauth/clients', body: { name: 'My app', redirect_uris: ['https://app.example/cb', 'http://localhost:8080/cb'], auth_method: 'client_secret_post' },
  }]);
  assert.equal((await sheet.see('#ai-apps-client-secret'))?.value, 'made-up-secret');
  assert.deepEqual(await sheet.described('#ai-apps-client-secret'), [await text('clientSecretHint')]);
  assert.equal(await focused(), 'ai-apps-client-id');
  assert.deepEqual([(await sheet.see('#ai-apps-client-name'))?.value, (await texts('#ai-apps-clients-list .settings-member__name'))], ['', ['My app']]);
  assert.equal(await sheet.page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes('made-up-secret')), false);

  // A second app that could not be registered leaves the secret of the first.
  sheet.answer('POST /oauth/clients', refusal(), 500);
  await sheet.fill('#ai-apps-client-name', 'Second');
  await sheet.fill('#ai-apps-client-redirects', 'https://app.example/cb');
  await sheet.submit('#ai-apps-client-form');
  await sheet.until('the form says it', () => !/** @type {any} */ (document.querySelector('#ai-apps-client-error')).hidden);
  assert.equal((await sheet.see('#ai-apps-client-secret'))?.value, 'made-up-secret');
  sheet.takeWrites();

  // Left and opened again: the secret is gone.
  await openAdmin({ clients: [CLIENT] });
  assert.equal(await sheet.see('#ai-apps-created'), null);
});

test('an app without a secret shows only its ID; revoking asks and keeps it apart', async () => {
  await openAdmin({ clients: [CLIENT] });
  sheet.answer('POST /oauth/clients', { data: { id: 4, client_id: 'client-4', client_secret: null } }, 201);
  await sheet.fill('#ai-apps-client-name', 'Public app');
  await sheet.fill('#ai-apps-client-redirects', 'https://app.example/cb');
  await sheet.choose('#ai-apps-client-auth', 'none');
  await sheet.submit('#ai-apps-client-form');
  await sheet.until('the details stand', () => document.querySelector('#ai-apps-created'));
  assert.equal(await sheet.see('#ai-apps-client-secret'), null);
  sheet.takeWrites();

  sheet.answer('DELETE /oauth/clients/4', { data: { id: 4 } });
  await press('[data-ai-revoke="4"]');
  assert.ok((await hands.answered(true)).includes(await text('clientRevokeDetail')));
  await sheet.until('it stands apart', () => document.querySelector('#ai-apps-clients-revoked [data-ai-app="4"]'));
  assert.deepEqual((await sheet.writes()).map(({ method, path }) => `${method} ${path}`), ['DELETE /oauth/clients/4']);
  assert.equal(await sheet.see('#ai-apps-created'), null, 'its details go with it');
  assert.equal(await focused(), '1');
});

test('a status that cannot be read leaves the tokens alone', async () => {
  sheet.answer('GET /preferences', { data: PREFERENCES });
  sheet.answer('GET /auth/api-tokens', { data: [] });
  sheet.answer('GET /oauth/status', refusal(), 500);
  sheet.expectError(/admin-ai-apps/);
  await sheet.open(ADMIN, { role: 'admin' });
  assert.equal((await sheet.see('#api-token-form'))?.shown, true);
  assert.equal((await sheet.see('[data-section-id="admin-ai-apps"] .settings-retry-state'))?.shown, true);
});

test('at 375 px long names and addresses stay in the page', async () => {
  const wide = /** @type {import('puppeteer').Viewport} */ (sheet.page.viewport());
  await sheet.page.setViewport({ ...wide, width: 375, height: 780 });
  const long = 'x'.repeat(120);
  const tooWide = () => sheet.page.evaluate(() => [
    document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ...[...document.querySelectorAll('.ai-app button, #ai-apps-end-all, [data-ai-copy]')].filter((el) => {
      const box = el.getBoundingClientRect();
      return box.width && (box.right > innerWidth || box.height < 44 && el.classList.contains('row-action'));
    }).map((el) => el.outerHTML.slice(0, 80)),
  ]);
  try {
    await openPersonal({ own: [{ ...OWN[0], app: { name: long, host: `${long}.example` } }], mcp_url: `https://${long}/mcp` });
    assert.deepEqual(await tooWide(), [0]);
    await openAdmin({ clients: [{ ...CLIENT, name: long, redirect_uris: [`https://app.example/${long}`] }] });
    assert.deepEqual(await tooWide(), [0]);
  } finally {
    await sheet.page.setViewport(wide);
  }
});
