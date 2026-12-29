/**
 * Module: behaviour tests of the admin sheets with one form each (Phase 4, R1 admin)
 * Purpose: what admin-email, admin-immich and admin-system (public/settings/pages/) show and
 *          send. Written against the sheets before their redraw with lit-html, so that the
 *          redraw changes no expectation.
 *
 * A mail configuration that cannot be read stands in test-settings-ways-browser.js; the rows of
 * the diagnostics one by one stand in test-settings-diagnostics.js.
 *
 * Run: npm run test:settings-admin-sheets-browser (builds the browser-test layout first)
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

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  sheet = await openSheetPage(harness);
  hands = handsOf(sheet);
}, { timeout: 120_000 });

afterEach(async () => {
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

/** What a text would do if it were read as markup. */
const MARKUP = '"><b id="injected">x</b>';
const DOTS = '••••••••';

/** `METHOD /path` of requests. @param {Array<{ method: string, path: string }>} requests */
const calls = (requests) => requests.map(({ method, path }) => `${method} ${path}`);
/** Waits until something stands in `selector`, and returns its text. @param {string} selector */
async function textIn(selector) {
  await sheet.until(`${selector} says something`, (sel) => {
    const el = document.querySelector(sel);
    return el?.checkVisibility() && el.textContent?.trim();
  }, selector);
  return (await sheet.see(selector))?.text ?? '';
}
/** The controls of the sheet that wait. @param {string[]} selectors */
const waiting = async (selectors) => {
  const seen = await Promise.all(selectors.map(async (selector) => [selector, (await sheet.see(selector))?.disabled]));
  return seen.filter(([, disabled]) => disabled).map(([selector]) => selector);
};

// ------------------------------------------------------------------ mail server

const MAIL = '/settings/admin/email';
const MAIL_CONFIG = {
  host: 'smtp.example.org', port: 465, secure: 'ssl', user: 'mailer',
  fromAddress: 'home@example.org', fromName: 'Home', passwordSet: true, envControlled: {},
};
/** The field of each value, as the environment and the server name it. */
const MAIL_FIELDS = /** @type {const} */ ({
  host: '#email-host', port: '#email-port', secure: '#email-secure', user: '#email-user',
  pass: '#email-pass', fromAddress: '#email-from', fromName: '#email-fromname',
});
const MAIL_NAMES = {
  host: 'email.host', port: 'email.port', secure: 'email.security', user: 'email.user',
  pass: 'email.password', fromAddress: 'email.fromAddress', fromName: 'email.fromName',
};
const MAIL_KEYS = /** @type {Array<keyof typeof MAIL_FIELDS>} */ (Object.keys(MAIL_FIELDS));

/** @param {object} [config] */
async function openMail(config = {}) {
  sheet.answer('GET /email/config', { data: { ...MAIL_CONFIG, ...config } });
  await hands.open(MAIL);
}
const mailSaves = () => sheet.answer('PUT /email/config', { data: MAIL_CONFIG });
const mailValues = async () => Object.fromEntries(await Promise.all(MAIL_KEYS.map(async (key) => [key, (await sheet.see(MAIL_FIELDS[key]))?.value])));

test('the mail server shows what is stored, names every field and never the password', async () => {
  await openMail();
  assert.deepEqual(await mailValues(), {
    host: 'smtp.example.org', port: '465', secure: 'ssl', user: 'mailer', pass: '', fromAddress: 'home@example.org', fromName: 'Home',
  });
  for (const key of MAIL_KEYS) {
    assert.equal(await hands.named(MAIL_FIELDS[key]), await sheet.t(MAIL_NAMES[key]), key);
    const field = await sheet.see(MAIL_FIELDS[key]);
    assert.deepEqual([field?.disabled, field?.attrs.name], [false, key], key);
    assert.equal((await sheet.see(`[data-env-hint="${key}"]`))?.shown, false, key);
  }
  const pass = await sheet.see('#email-pass');
  assert.deepEqual([pass?.attrs.type, pass?.attrs.placeholder, pass?.attrs.autocomplete], ['password', DOTS, 'new-password']);
  assert.deepEqual(await sheet.described('#email-pass'), [await sheet.t('email.passwordKeep')]);
  const port = await sheet.see('#email-port');
  assert.deepEqual([port?.attrs.type, port?.attrs.min, port?.attrs.max, port?.attrs.step], ['number', '1', '65535', '1']);
  assert.deepEqual(
    await sheet.page.$$eval('#email-secure option', (options) => options.map((option) => [/** @type {HTMLOptionElement} */ (option).value, option.textContent])),
    [['ssl', await sheet.t('email.securitySsl')], ['starttls', await sheet.t('email.securityStarttls')], ['none', await sheet.t('email.securityNone')]],
  );
  assert.ok((await sheet.see('#email-form'))?.text.includes(await sheet.t('email.purposeHint')), 'what the sheet is for stands under the group');

  await openMail({ passwordSet: false, secure: 'none' });
  assert.equal((await sheet.see('#email-pass'))?.attrs.placeholder, '', 'no dots without a password');
  assert.equal((await sheet.see('#email-secure'))?.value, 'none');
});

test('a stored text of the mail server stays text', async () => {
  await openMail({ host: MARKUP, user: MARKUP, fromName: MARKUP });
  const { host, user, fromName } = await mailValues();
  assert.deepEqual([host, user, fromName], [MARKUP, MARKUP, MARKUP]);
  assert.equal(await sheet.see('#injected'), null);
});

test('saving the mail server sends what stands there, trimmed, the password only when typed', async () => {
  await openMail();
  mailSaves();
  await sheet.fill('#email-host', '  mail.example.org ');
  await sheet.fill('#email-port', '587');
  await sheet.choose('#email-secure', 'starttls');
  await sheet.fill('#email-user', ' me ');
  await sheet.fill('#email-from', ' yuvomi@nas ');
  await sheet.fill('#email-fromname', ' We ');
  await sheet.submit('#email-form');
  const [plain] = await sheet.writes();
  assert.deepEqual([plain.method, plain.path], ['PUT', '/email/config']);
  assert.deepEqual(plain.body, { host: 'mail.example.org', port: 587, secure: 'starttls', user: 'me', fromAddress: 'yuvomi@nas', fromName: 'We' });
  await hands.told('email.saved');
  await hands.usable('#email-save');

  await sheet.fill('#email-pass', ' secret ');
  await sheet.submit('#email-form');
  assert.equal((await sheet.writes())[0].body.pass, ' secret ', 'a space at the edge is part of the password');
  await hands.told('email.saved');
  assert.equal((await sheet.see('#email-pass'))?.value, '', 'the password does not stay in the page');
  assert.equal((await sheet.see('#email-host'))?.value, '  mail.example.org ', 'the other fields stay as typed');
});

test('while the mail server is saved its button waits, so that no second save starts', async () => {
  await openMail();
  mailSaves();
  await sheet.hold('/email/config');
  await sheet.submit('#email-form');
  await sheet.until('the save is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  assert.deepEqual(await waiting(['#email-save', '#email-test']), ['#email-save']);
  await sheet.submit('#email-form');
  assert.equal(await sheet.heldCount(), 1);
  await sheet.release();
  await hands.told('email.saved');
  await hands.usable('#email-save');
});

test('what the environment sets is locked, says so and is not sent', async () => {
  // Every value the server can take from the environment has its field here: SMTP once had none at all.
  const { createEmailService } = await import('../server/services/email.js');
  const nothingStored = /** @type {any} */ ({ prepare: () => ({ get: () => undefined }) });
  const config = createEmailService({ nodemailer: /** @type {any} */ ({}), env: {} }).getPublicConfig(nothingStored);
  assert.deepEqual([...MAIL_KEYS].sort(), Object.keys(config.envControlled).sort());

  const typed = { host: 'smtp.example.org', port: 465, secure: 'ssl', user: 'mailer', pass: 'secret', fromAddress: 'home@example.org', fromName: 'Home' };
  for (const locked of MAIL_KEYS) {
    await openMail({ envControlled: { [locked]: true } });
    mailSaves();
    for (const key of MAIL_KEYS) {
      const field = await sheet.see(MAIL_FIELDS[key]);
      assert.equal(field?.disabled, key === locked, `${key} with ${locked} locked`);
      assert.equal(field?.attrs.readonly !== undefined, key === locked && key !== 'secure', key);
      assert.equal((await sheet.see(`[data-env-hint="${key}"]`))?.shown, key === locked, key);
    }
    await sheet.says(`[data-env-hint="${locked}"]`, await sheet.t('settings.documentStorageEnvHint'));
    await sheet.fill('#email-pass', 'secret');
    await sheet.submit('#email-form');
    const { [locked]: _left, ...sent } = typed;
    assert.deepEqual((await sheet.writes())[0].body, sent, locked);
    await hands.told('email.saved');
  }

  // A locked value is not the admin's to correct here.
  await openMail({ port: 0, fromAddress: 'no-mail', envControlled: { port: true, fromAddress: true } });
  mailSaves();
  await sheet.submit('#email-form');
  assert.deepEqual((await sheet.writes())[0].body, { host: 'smtp.example.org', secure: 'ssl', user: 'mailer', fromName: 'Home' });
  await hands.told('email.saved');
});

test('a port and a sender that cannot be are named at their fields, before a save and before a test', async () => {
  const invalidPort = await sheet.t('email.portInvalid', { min: 1, max: 65535 });
  for (const send of [() => sheet.submit('#email-form'), () => sheet.click('#email-test')]) {
    await openMail();
    await sheet.fill('#email-port', '99999');
    await sheet.fill('#email-from', 'no-mail');
    await send();
    assert.equal(await sheet.fieldError('#email-port'), invalidPort);
    assert.equal(await sheet.fieldError('#email-from'), await sheet.t('common.emailInvalid'));
    assert.deepEqual(await waiting(['#email-save', '#email-test']), []);
    await hands.quiet();
    assert.deepEqual(sheet.takeWrites(), []);
    await sheet.fill('#email-port', '');
    await send();
    assert.equal(await sheet.fieldError('#email-port'), invalidPort, 'no port is no port');
    await hands.quiet();
    assert.deepEqual(sheet.takeWrites(), []);
  }
});

test('a refusal of the server stands at its field, any other failure at the form in the words of the app', async () => {
  for (const [reason, field, words] of /** @type {const} */ ([
    ['email_port_invalid', '#email-port', await sheet.t('email.portInvalid', { min: 1, max: 65535 })],
    ['email_from_invalid', '#email-from', await sheet.t('common.emailInvalid')],
  ])) {
    for (const [send, button] of /** @type {Array<[() => Promise<void>, string]>} */ ([[() => sheet.submit('#email-form'), '#email-save'], [() => sheet.click('#email-test'), '#email-test']])) {
      await openMail();
      sheet.answer('PUT /email/config', refusal(reason), 400);
      await send();
      await sheet.until('the field carries the refusal', (sel) => document.querySelector(sel)?.getAttribute('aria-invalid') === 'true', field);
      assert.equal(await sheet.fieldError(field), words);
      assert.equal((await sheet.see('#email-notice'))?.text, '');
      await hands.usable(button);
    }
  }

  await openMail();
  sheet.answer('PUT /email/config', refusal(), 500);
  await sheet.fill('#email-pass', 'secret');
  await sheet.submit('#email-form');
  const [before, after] = (await sheet.t('email.saveFailed', { error: '|' })).split('|');
  const said = await textIn('#email-notice [role="alert"]');
  assert.ok(said.startsWith(before.trim()) && said.endsWith(after.trim()) && !said.includes('SERVER TEXT'), said);
  assert.equal((await sheet.see('#email-pass'))?.value, 'secret', 'what was not saved is not lost');
  await hands.usable('#email-save');

  mailSaves();
  await sheet.submit('#email-form');
  await hands.told('email.saved');
  assert.equal((await sheet.see('#email-notice'))?.text, '', 'the old failure is gone');
});

test('the mail test saves first, then says in the words of the app how it went', async () => {
  await openMail();
  mailSaves();
  sheet.answer('POST /email/test', { data: { ok: true } });
  await sheet.fill('#email-host', 'mail.example.org');
  await sheet.hold('/email/test');
  await sheet.click('#email-test');
  await sheet.until('the test is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  assert.deepEqual(await waiting(['#email-save', '#email-test']), ['#email-test']);
  await sheet.release();
  await hands.told('email.testSuccess');
  await hands.usable('#email-test');
  const sent = await sheet.writes(2);
  assert.deepEqual(calls(sent), ['PUT /email/config', 'POST /email/test']);
  assert.equal(sent[0].body.host, 'mail.example.org');

  for (const [reason, key] of [
    ['not_configured', 'email.testFailedNotConfigured'], ['auth', 'email.testFailedAuth'], ['connection', 'email.testFailedConnection'],
    ['tls', 'email.testFailedTls'], ['rejected', 'email.testFailedRejected'], ['never heard of', 'email.testFailedUnknown'],
  ]) {
    sheet.answer('POST /email/test', { data: { ok: false, reason, error: 'SERVER TEXT' } });
    await sheet.click('#email-test');
    await sheet.says('#email-notice [role="alert"]', await sheet.t(key));
    await hands.usable('#email-test');
  }
  assert.deepEqual(await sheet.takeToasts(), [], 'a failure is said once');

  sheet.answer('POST /email/test', refusal(), 500);
  await sheet.click('#email-test');
  const [before] = (await sheet.t('email.testFailed', { error: '|' })).split('|');
  await sheet.until('the failure stands', (start) => document.querySelector('#email-notice [role="alert"]')?.textContent?.startsWith(start), before.trim());
  assert.ok(!(await sheet.see('#email-notice'))?.text.includes('SERVER TEXT'));
});

test('a mail test without an address of one\'s own leads to the account', async () => {
  await openMail();
  mailSaves();
  sheet.answer('POST /email/test', refusal('email_no_recipient'), 400);
  await sheet.click('#email-test');
  await sheet.says('#email-notice [role="alert"]', `${await sheet.t('email.testNoRecipient')} ${await sheet.t('email.testNoRecipientLink')}`);
  const link = await sheet.see('#email-notice a');
  assert.deepEqual([link?.text, link?.attrs.href, 'data-nav' in (link?.attrs ?? {})], [await sheet.t('email.testNoRecipientLink'), '/settings/personal/account', true]);
});

// ------------------------------------------------------------------ photos of the screensaver

const PHOTOS = '/settings/admin/integrations';
const PHOTO_CONFIG = { url: 'https://photos.example.org', apiKeySet: true, albumId: 'album-1', envControlled: {} };
const PHOTO_FIELDS = /** @type {const} */ ({ url: '#immich-url', apiKey: '#immich-api-key', albumId: '#immich-album' });
const PHOTO_BUTTONS = ['#immich-test', '#immich-preview', '#immich-form [type="submit"]'];

/** @param {object} [config] */
async function openPhotos(config = {}) {
  sheet.answer('GET /screensaver/config', { data: { ...PHOTO_CONFIG, ...config } });
  await hands.open(PHOTOS);
}
const photosSave = () => sheet.answer('PUT /screensaver/config', { data: PHOTO_CONFIG });

test('the photo source shows what is stored, marks what it needs and never shows the key', async () => {
  await openPhotos();
  const seen = Object.fromEntries(await Promise.all(Object.entries(PHOTO_FIELDS).map(async ([key, field]) => [key, await sheet.see(field)])));
  assert.deepEqual([seen.url.value, seen.apiKey.value, seen.albumId.value], ['https://photos.example.org', '', 'album-1']);
  assert.deepEqual([seen.apiKey.attrs.type, seen.apiKey.attrs.placeholder, seen.apiKey.attrs.autocomplete], ['password', DOTS, 'new-password']);
  assert.ok('required' in seen.url.attrs);
  assert.ok((await hands.named('#immich-url'))?.startsWith(await sheet.t('settings.immichServerUrl')));
  assert.notEqual(await hands.named('#immich-url'), await sheet.t('settings.immichServerUrl'), 'the mark of a needed field stands at its name');
  assert.equal(await hands.named('#immich-api-key'), await sheet.t('settings.immichApiKey'));
  assert.equal(await hands.named('#immich-album'), await sheet.t('settings.immichAlbumId'));
  assert.deepEqual(await sheet.described('#immich-api-key'), [await sheet.t('settings.immichApiKeyKeep')]);
  assert.deepEqual(await sheet.described('#immich-album'), [await sheet.t('settings.immichAlbumHint')]);
  assert.ok((await sheet.see('#immich-form'))?.text.includes(await sheet.t('settings.immichPurpose')));

  await openPhotos({ url: MARKUP, apiKeySet: false, albumId: MARKUP });
  assert.deepEqual([(await sheet.see('#immich-url'))?.value, (await sheet.see('#immich-album'))?.value], [MARKUP, MARKUP]);
  assert.equal(await sheet.see('#injected'), null, 'a stored text stays text');
  assert.equal((await sheet.see('#immich-api-key'))?.attrs.placeholder, '');

  sheet.answer('GET /screensaver/config', { data: {} });
  await hands.open(PHOTOS);
  assert.deepEqual([(await sheet.see('#immich-url'))?.value, (await sheet.see('#immich-album'))?.value], ['', ''], 'never set up is empty');
});

test('saving the photo source sends what stands there, the key only when typed', async () => {
  await openPhotos();
  photosSave();
  await sheet.fill('#immich-url', ' https://new.example.org ');
  await sheet.fill('#immich-album', ' ');
  await sheet.submit('#immich-form');
  const [plain] = await sheet.writes();
  assert.deepEqual([plain.method, plain.path, plain.body], ['PUT', '/screensaver/config', { url: 'https://new.example.org', albumId: '' }]);
  await hands.told('settings.immichSaved');

  await sheet.fill('#immich-api-key', 'key-1');
  await sheet.submit('#immich-form');
  assert.equal((await sheet.writes())[0].body.apiKey, 'key-1');
  await hands.told('settings.immichSaved');
  assert.equal((await sheet.see('#immich-api-key'))?.value, '', 'the key does not stay in the page');

  sheet.answer('PUT /screensaver/config', refusal('immich_url_invalid'), 400);
  await sheet.submit('#immich-form');
  await sheet.says('#immich-error [role="alert"]', await sheet.t('settings.immichErrorUrlInvalid'));
  sheet.answer('PUT /screensaver/config', refusal('never heard of'), 400);
  await hands.usable(PHOTO_BUTTONS[2]);
  await sheet.submit('#immich-form');
  await sheet.says('#immich-error [role="alert"]', await sheet.t('settings.immichSaveFailed'));
  photosSave();
  await hands.usable(PHOTO_BUTTONS[2]);
  await sheet.submit('#immich-form');
  await hands.told('settings.immichSaved');
  assert.equal((await sheet.see('#immich-error'))?.text, '', 'the old failure is gone');
});

test('what the environment sets of the photo source is locked, says so and is not sent', async () => {
  const typed = { url: 'https://photos.example.org', albumId: 'album-1', apiKey: 'key-1' };
  for (const locked of /** @type {Array<keyof typeof PHOTO_FIELDS>} */ (Object.keys(PHOTO_FIELDS))) {
    await openPhotos({ envControlled: { [locked]: true } });
    photosSave();
    for (const [key, field] of Object.entries(PHOTO_FIELDS)) {
      assert.equal((await sheet.see(field))?.disabled, key === locked, `${key} with ${locked} locked`);
      assert.equal((await sheet.see(`[data-env="${key}"]`))?.shown, key === locked, key);
    }
    await sheet.says(`[data-env="${locked}"]`, await sheet.t('settings.documentStorageEnvHint'));
    await sheet.fill('#immich-api-key', 'key-1');
    await sheet.submit('#immich-form');
    const { [locked]: _left, ...sent } = typed;
    assert.deepEqual((await sheet.writes())[0].body, sent, locked);
    await hands.told('settings.immichSaved');
  }
});

test('the connection test and the preview save first; each button waits only for itself', async () => {
  await openPhotos();
  photosSave();
  sheet.answer('POST /screensaver/test', { data: { ok: true } });
  for (const button of PHOTO_BUTTONS) {
    sheet.answer('GET /screensaver/photos', { data: [] });
    await sheet.hold('/screensaver/config');
    await sheet.click(button);
    await sheet.until('the save is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
    assert.deepEqual(await waiting(PHOTO_BUTTONS), [button]);
    await sheet.release();
    await hands.usable(button);
  }
  await hands.quiet();
  assert.deepEqual(calls(sheet.takeWrites()), ['PUT /screensaver/config', 'POST /screensaver/test', 'PUT /screensaver/config', 'PUT /screensaver/config']);
  assert.deepEqual(await sheet.takeToasts(), [['success', await sheet.t('settings.immichTestOk')], ['success', await sheet.t('settings.immichSaved')]]);
});

test('a photo source that does not answer says why, for the test and for the preview', async () => {
  await openPhotos();
  photosSave();
  for (const [body, status, words] of /** @type {Array<[object, number, string]>} */ ([
    [refusal('immich_unreachable', 502), 502, await sheet.t('settings.immichErrorUnreachable')],
    [refusal('never heard of', 502), 502, await sheet.t('settings.immichTestFailed')],
  ])) {
    sheet.answer('POST /screensaver/test', body, status);
    await sheet.click('#immich-test');
    await sheet.says('#immich-error [role="alert"]', words);
    await hands.usable('#immich-test');
  }

  sheet.answer('GET /screensaver/photos', { data: [] });
  await sheet.click('#immich-preview');
  await sheet.says('#immich-error [role="alert"]', await sheet.t('settings.immichPreviewUnavailable'));
  await hands.usable('#immich-preview');

  sheet.takeWrites();
  sheet.answer('PUT /screensaver/config', refusal('immich_url_invalid'), 400);
  for (const button of ['#immich-test', '#immich-preview']) {
    await sheet.click(button);
    await sheet.says('#immich-error [role="alert"]', await sheet.t('settings.immichErrorUrlInvalid'));
    await hands.usable(button);
    assert.deepEqual(calls(await sheet.writes()), ['PUT /screensaver/config'], 'nothing follows a save that failed');
  }
  assert.deepEqual(await sheet.takeToasts(), []);
});

test('a photo source that cannot be read offers another try instead of an empty form', async () => {
  sheet.answer('GET /screensaver/config', refusal(), 500);
  await hands.open(PHOTOS);
  assert.equal(await sheet.see('#immich-form'), null);
  assert.equal((await sheet.see('.settings-retry-state [role="alert"]'))?.text, await sheet.t('common.errorServer'));
  assert.ok(await sheet.see('#weather-form'), 'the other section of the sheet stands');
  sheet.answer('GET /screensaver/config', { data: PHOTO_CONFIG });
  await sheet.click('.settings-retry-state button');
  await sheet.until('the form stands', () => document.querySelector('#immich-form'));
  assert.equal((await sheet.see('#immich-url'))?.value, 'https://photos.example.org');
});

// ------------------------------------------------------------------ system: name, version, diagnostics

const SYSTEM = '/settings/admin/system';
const NAME_KEY = 'yuvomi-app-name';
const DIAGNOSTICS = {
  version: '2.89.1', build_revision: 'rev-abc123', node: 'v24.11.0', platform: 'linux', arch: 'arm64',
  sqlite: { version: '3.50.4', encrypted: true }, schema_version: 131, last_migration_at: '2026-11-10T08:12:44Z',
  database_bytes: 5033165, wal_bytes: 0, data_dir_free_bytes: 55834574848, uptime_seconds: 86400,
  backup: { last_attempt: '2026-11-12T02:00:00.000Z', last_success: null, reason: 'disk_full', next_run: null, local: true, webdav: false },
  key_source: 'stored', ready: { status: 'ready' }, modules_installed: 3,
};

/** @param {{ version?: object, stored?: string | null, diagnostics?: object }} [world] */
async function openSystem({ version = { version: '2.89.1', setup_required: false }, stored = null, diagnostics = DIAGNOSTICS } = {}) {
  await sheet.page.evaluate((key, name) => {
    if (name === null) localStorage.removeItem(key);
    else localStorage.setItem(key, name);
  }, NAME_KEY, stored);
  sheet.answer('GET /version', version);
  sheet.answer('GET /system/diagnostics', { data: diagnostics });
  await hands.open(SYSTEM);
}
const storedName = () => sheet.page.evaluate((key) => localStorage.getItem(key), NAME_KEY);
/** The rows below `host` as [label, value]. @param {string} host */
const rows = (host) => sheet.page.$$eval(`${host} .settings-info-row`, (all) => all.map((row) => ['label', 'value']
  .map((part) => row.querySelector(`.settings-info-${part}`)?.textContent?.replace(/\s+/g, ' ').trim())));

test('the app name starts from what this device knows, and the server corrects it', async () => {
  await sheet.hold('/version');
  await openSystemHeld({ stored: 'Our <home>' });
  assert.equal((await sheet.see('#app-name-input'))?.value, 'Our <home>', 'at once, without waiting');
  await sheet.release();
  await sheet.until('the name of the server stands', () => /** @type {HTMLInputElement} */ (document.querySelector('#app-name-input')).value === 'House');
  assert.equal(await storedName(), 'House');
  assert.equal(await hands.named('#app-name-input'), await sheet.t('settings.appNameLabel'));
  assert.equal((await sheet.see('#app-name-input'))?.attrs.maxlength, '60');

  await openSystem();
  assert.equal((await sheet.see('#app-name-input'))?.value, 'Yuvomi', 'without a name it is the name of the app');
});

/** Draws the sheet while /version is held back. @param {{ stored: string }} world */
async function openSystemHeld({ stored }) {
  await sheet.page.evaluate((key, name) => { localStorage.setItem(key, name); localStorage.removeItem('yuvomi:toastSuccessCount'); }, NAME_KEY, stored);
  sheet.answer('GET /version', { version: '2.89.1', setup_required: false, app_name: 'House' });
  sheet.answer('GET /system/diagnostics', { data: DIAGNOSTICS });
  await sheet.draw(SYSTEM, { role: 'admin', waitFor: '#app-name-input' });
}

test('a new app name is saved, kept on the device and told to the shell; reset clears it', async () => {
  await openSystem({ version: { version: '2.89.1', app_name: 'House' } });
  await sheet.record('app-name-changed');
  hands.savesAs();
  await sheet.fill('#app-name-input', '  Our home ');
  await sheet.submit('#app-name-form');
  assert.deepEqual(await hands.saved(), { app_name: 'Our home' });
  await hands.told('settings.appNameSavedToast');
  assert.equal((await sheet.see('#app-name-input'))?.value, 'Our home');
  assert.equal(await storedName(), 'Our home');

  await sheet.click('#app-name-reset-btn');
  assert.deepEqual(await hands.saved(), { app_name: '' });
  await hands.told('settings.appNameSavedToast');
  assert.equal((await sheet.see('#app-name-input'))?.value, 'Yuvomi');
  assert.equal(await storedName(), null);
  assert.deepEqual(await sheet.heard('app-name-changed'), [{ appName: 'Our home' }, { appName: 'Yuvomi' }]);
});

test('an app name that could not be saved says so at the field and changes nothing', async () => {
  await openSystem({ version: { version: '2.89.1', app_name: 'House' } });
  await sheet.record('app-name-changed');
  assert.equal((await sheet.see('#app-name-error'))?.shown, false);
  hands.refuses();
  await sheet.fill('#app-name-input', 'Other');
  await sheet.submit('#app-name-form');
  const said = await textIn('#app-name-error');
  assert.ok(!said.includes('SERVER TEXT'), said);
  assert.equal((await sheet.see('#app-name-error'))?.attrs.role, 'alert');
  assert.equal((await sheet.see('#app-name-input'))?.value, 'Other', 'what was typed stays');
  assert.equal(await storedName(), 'House');
  assert.deepEqual(await sheet.heard('app-name-changed'), []);

  hands.savesAs();
  await sheet.submit('#app-name-form');
  await hands.told('settings.appNameSavedToast');
  assert.equal((await sheet.see('#app-name-error'))?.shown, false, 'the old failure is gone');
});

test('the system card names version, license and setup; without an answer it says so', async () => {
  await openSystem();
  assert.deepEqual(sheet.takeRequests().map(({ method, path }) => `${method} ${path}`).filter((call) => !call.includes('/preferences')).sort(),
    ['GET /system/diagnostics', 'GET /version'], 'the sheet asks for nothing else');
  const version = [await sheet.t('settings.systemVersionLabel'), await sheet.t('settings.systemVersionValue', { version: '2.89.1' })];
  const license = [await sheet.t('settings.systemLicenseLabel'), 'MIT'];
  const setup = await sheet.t('settings.systemSetupStatusLabel');
  assert.deepEqual(await rows('#system-info-host'), [version, license, [setup, await sheet.t('settings.systemSetupComplete')]]);
  await openSystem({ version: { version: '2.89.1', setup_required: true } });
  assert.deepEqual((await rows('#system-info-host')).at(-1), [setup, await sheet.t('settings.systemSetupRequired')]);

  await openSystem({ version: {} });
  assert.deepEqual(await rows('#system-info-host'), []);
  assert.ok((await sheet.see('#system-info-host .settings-status-summary--warning'))?.text.includes(await sheet.t('settings.loadError')));

  sheet.answer('GET /version', refusal(), 500);
  await hands.open(SYSTEM);
  assert.equal((await sheet.see('#system-info-host [role="alert"]'))?.text, await sheet.t('common.errorServer'));
  assert.ok((await rows('#system-diagnostics-host')).length > 0, 'the diagnostics do not go down with it');
  assert.equal((await sheet.see('#app-name-input'))?.value, 'Yuvomi', 'nor does the name');
  sheet.answer('GET /version', { version: '2.89.1', setup_required: false });
  await sheet.click('#system-info-host button');
  await sheet.until('the rows stand', () => document.querySelector('#system-info-host .settings-info-row'));
  assert.deepEqual((await rows('#system-info-host'))[0], version);
});

test('the diagnostics stand in four groups and can be copied', async () => {
  await openSystem();
  const host = '#system-diagnostics-host';
  assert.deepEqual(await sheet.page.$$eval(`${host} h3`, (all) => all.map((el) => el.textContent)),
    await Promise.all(['App', 'Server', 'Database', 'Backup'].map((group) => sheet.t(`settings.diagnosticsGroup${group}`))));
  assert.equal((await rows(host)).length, 21);
  assert.equal(await sheet.page.$$eval(`${host} .settings-info-value--danger`, (all) => all.map((el) => el.textContent?.trim()).join()), await sheet.t('settings.diagnosticsBackupReasonDiskFull'), 'what failed stands out');

  const button = `${host} .settings-diagnostics__actions button`;
  assert.equal((await sheet.see(button))?.text, await sheet.t('settings.diagnosticsCopy'));
  await sheet.page.evaluate(() => {
    const win = /** @type {any} */ (window);
    win.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (/** @type {string} */ text) => { win.__copied.push(text); } } });
  });
  await sheet.click(button);
  await hands.told('settings.diagnosticsCopied');
  const [report] = await sheet.page.evaluate(() => /** @type {any} */ (window).__copied);
  assert.match(report, /^Yuvomi diagnostics\nversion: 2\.89\.1\n/);
  assert.match(report, /\nbackup\.last_success: null\n/);
  assert.equal((await sheet.see(`${host} textarea`))?.shown, false);

  // http in the home network: no clipboard, and the way over the selection fails too.
  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    /** @type {any} */ (window).__exec = document.execCommand;
    document.execCommand = () => false;
  });
  await sheet.click(button);
  await sheet.until('the text stands marked', () => {
    const field = /** @type {HTMLTextAreaElement | null} */ (document.activeElement);
    return field?.tagName === 'TEXTAREA' && field.selectionStart === 0 && field.selectionEnd === field.value.length;
  });
  const field = await sheet.see(`${host} textarea`);
  assert.deepEqual([field?.shown, field?.value, 'readonly' in (field?.attrs ?? {}), field?.attrs['aria-label'], field?.attrs.spellcheck], [true, report, true, await sheet.t('settings.diagnosticsTextLabel'), 'false']);
  assert.equal(Number(field?.attrs.rows), report.split('\n').length, 'all of it shows');
  assert.deepEqual(await sheet.described(`${host} textarea`), [await sheet.t('settings.diagnosticsCopyFailed')]);
  assert.deepEqual(await sheet.takeToasts(), [], 'nothing claims a copy');

  await sheet.page.evaluate(() => { document.execCommand = () => true; });
  await sheet.click(button);
  await hands.told('settings.diagnosticsCopied');
  assert.equal((await sheet.see(`${host} textarea`))?.shown, false);
  assert.ok(await sheet.page.$eval(button, (el) => el === document.activeElement), 'the focus does not leave with the field');
  await sheet.page.evaluate(() => { document.execCommand = /** @type {any} */ (window).__exec; });
});

test('diagnostics that could not be read offer another try and nothing to copy', async () => {
  await openSystem();
  for (const [body, status, words] of /** @type {Array<[object, number, string]>} */ ([[refusal(), 500, 'common.errorServer'], [{}, 200, 'settings.loadError']])) {
    sheet.answer('GET /system/diagnostics', body, status);
    await hands.open(SYSTEM);
    assert.equal((await sheet.see('#system-diagnostics-host [role="alert"]'))?.text, await sheet.t(words));
    assert.equal(await sheet.see('#system-diagnostics-host .settings-diagnostics__actions'), null);
    assert.ok((await rows('#system-info-host')).length > 0, 'the card above stands');
    sheet.answer('GET /system/diagnostics', { data: DIAGNOSTICS });
    await sheet.click('#system-diagnostics-host button');
    await sheet.until('the rows stand', () => document.querySelector('#system-diagnostics-host .settings-info-row'));
    assert.equal((await rows('#system-diagnostics-host')).length, 21);
  }
});
