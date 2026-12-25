/**
 * Module: behaviour tests of the backup sheet (Phase 4, R1 admin)
 * Purpose: what admin-backup (public/settings/pages/) shows and sends: the plan of the backups,
 *          the database key, restoring a file with and without a foreign key, the WebDAV target
 *          and the commands for the console. Written against the sheet before its cut and its
 *          redraw with lit-html, so that neither changes an expectation.
 *
 * Which rows the plan shows after which run stands in test-settings-backup-card.js, the words for
 * each refused restore in test-settings-backup-key.js.
 *
 * Run: npm run test:settings-admin-backup-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/settings-module-hands.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startHarness } from './document-guards-harness.js';
import { openSheetPage, PREFERENCES, refusal } from './settings-sheet-harness.js';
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
/** The keys sent along with a restore, in order; null for a restore without one. @type {Array<string | null>} */
const keysSent = [];

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  sheet = await openSheetPage(harness);
  hands = handsOf(sheet);
  sheet.page.on('request', (request) => {
    if (!request.url().endsWith('/api/v1/backup/restore')) return;
    const key = request.headers()['x-backup-key'];
    keysSent.push(key === undefined ? null : Buffer.from(key, 'base64').toString('utf8'));
  });
}, { timeout: 120_000 });

afterEach(async () => {
  keysSent.length = 0;
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

const BACKUP = '/settings/admin/backup';
const DAY = 24 * 60 * 60 * 1000;
const at = (/** @type {number} */ ms) => new Date(Date.now() + ms).toISOString();
/** The next time it is two in the morning, UTC: the sheet reads the hour of the plan from its next run. */
const nextTwo = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 2)).toISOString();
};
const plan = () => ({
  enabled: true, schedule: '0 2 * * *', keepCount: 7, running: true, timezone: 'UTC',
  lastBackup: { timestamp: at(-DAY / 4), success: true }, lastError: null, lastSuccess: at(-DAY / 4), nextRun: nextTwo(),
});
const WEBDAV = {
  configured: true, enabled: true, url: 'https://dav.example.org', username: 'me', password: '****', remotePath: '/backups/', keep: 5,
  lastUpload: null, lastError: null, envControlled: false,
};
const FIELDS = ['url', 'username', 'password', 'path', 'keep'].map((name) => `#webdav-${name}`);

/** Opens the sheet. @param {{ scheduler?: object, key?: object, webdav?: object }} [world] */
async function open({ scheduler = {}, key = { encrypted: false, origin: null }, webdav = {} } = {}) {
  sheet.answer('GET /backup/status', { data: { scheduler: { ...plan(), ...scheduler }, database_key: key } });
  sheet.answer('GET /backup/webdav/config', { data: { ...WEBDAV, ...webdav } });
  await hands.open(BACKUP);
  await hands.quiet();
}
/** The rows below `host` as [label, value]. @param {string} host */
const rows = (host) => sheet.page.$$eval(`${host} .settings-info-row`, (all) => all.map((row) => ['label', 'value']
  .map((part) => row.querySelector(`.settings-info-${part}`)?.textContent?.replace(/\s+/g, ' ').trim())));
/** @param {string} label */
const planned = async (label) => (await rows('#backup-scheduler-info')).find(([name]) => name === label)?.[1];
const focused = () => sheet.page.evaluate(() => document.activeElement?.id ?? '');

// ------------------------------------------------------------------ download, plan, commands

test('the backup is one link that downloads', async () => {
  await open();
  const link = await sheet.see('a[download]');
  assert.deepEqual([link?.attrs.href, link?.text], ['/api/v1/backup/database', await sheet.t('settings.backupDownloadButton')]);
  const titles = await sheet.page.$$eval('.settings-leaf h3', (all) => all.map((el) => el.textContent?.trim()));
  assert.deepEqual(titles, await Promise.all(['backupDownloadTitle', 'backupDbKeyTitle', 'backupRestoreTitle', 'backupSchedulerTitle', 'backupWebdavTitle']
    .map((key) => sheet.t(`settings.${key}`))));
});

test('the plan reads as a sentence, its setting stands behind "more"', async () => {
  await open();
  const schedule = await sheet.t('settings.backupSchedulerSchedule');
  assert.ok((await planned(schedule))?.endsWith('BACKUP_SCHEDULE=0 2 * * *'));
  const fold = '#backup-scheduler-info details';
  assert.equal((await sheet.see(`${fold} code`))?.shown, false);
  assert.equal((await sheet.see(`${fold} summary`))?.text, await sheet.t('settings.hintMore'));
  await sheet.click(`${fold} summary`);
  await sheet.says(`${fold} code`, 'BACKUP_SCHEDULE=0 2 * * *');
  assert.equal(await planned(await sheet.t('settings.backupSchedulerStatus')), await sheet.t('settings.backupSchedulerEnabled'));
  assert.equal(await planned(await sheet.t('settings.backupSchedulerKeep')), await sheet.t('settings.backupSchedulerKeepCount', { count: 7 }));
  assert.ok(await sheet.see('#backup-scheduler-info .settings-info-value--success'), 'nothing to do is green');

  await open({ scheduler: { schedule: '1-5 2 * * 1,3' } });
  assert.equal(await sheet.see(fold), null, 'a plan the app cannot read stands as it is');
  assert.equal(await planned(schedule), 'BACKUP_SCHEDULE=1-5 2 * * 1,3');

  await open({ scheduler: { schedule: '0 2 * * *', lastSuccess: at(-5 * DAY), lastBackup: { timestamp: at(-5 * DAY), success: true } } });
  assert.ok((await planned(await sheet.t('settings.backupSchedulerLastBackup')))?.endsWith(await sheet.t('settings.backupSchedulerOverdue')));
  assert.ok(await sheet.see('#backup-scheduler-info .settings-info-value--warning'));

  await open({ scheduler: { enabled: false } });
  assert.deepEqual(await rows('#backup-scheduler-info'), [[await sheet.t('settings.backupSchedulerStatus'), await sheet.t('settings.backupSchedulerDisabled')]]);
  assert.equal(await sheet.see('#backup-trigger-btn'), null, 'nothing to start by hand without a plan');
});

test('a backup by hand says how it went and draws the plan anew', async () => {
  await open();
  const button = '#backup-trigger-btn';
  const word = await sheet.t('settings.backupSchedulerTrigger');
  assert.equal((await sheet.see(button))?.text, word);

  sheet.answer('POST /backup/trigger', { data: { success: true, timestamp: at(0) } });
  await sheet.hold('/backup/trigger');
  await sheet.click(button);
  await sheet.says(button, await sheet.t('settings.backupSchedulerTriggering'));
  assert.equal((await sheet.see(button))?.disabled, true);
  sheet.takeRequests();
  await sheet.release();
  await hands.told('settings.backupSchedulerTriggeredToast');
  await sheet.says(button, word);
  await hands.quiet();
  assert.deepEqual(sheet.takeRequests().map(({ method, path }) => `${method} ${path}`), ['POST /backup/trigger', 'GET /backup/status']);

  sheet.answer('POST /backup/trigger', { data: { success: false, reason: 'disk_full' } });
  await sheet.click(button);
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.backupSchedulerReasonDiskFull')]);
  await sheet.says(button, word);

  await hands.quiet();
  sheet.answer('POST /backup/trigger', refusal(), 500);
  await sheet.click(button);
  await hands.failedToast();
  await sheet.says(button, word);
  await hands.usable(button);
});

test('a plan that cannot be read says so and offers another try', async () => {
  sheet.expectError(/Failed to load backup scheduler status/);
  sheet.answer('GET /backup/webdav/config', { data: WEBDAV });
  for (const [body, status, key] of /** @type {Array<[object, number, string]>} */ ([[refusal(), 500, 'common.errorServer'], [{ data: {} }, 200, 'settings.loadError']])) {
    sheet.answer('GET /backup/status', body, status);
    await hands.open(BACKUP);
    assert.equal((await sheet.see('#backup-scheduler-info [role="alert"]'))?.text, await sheet.t(key));
    assert.deepEqual(await rows('#backup-scheduler-info'), []);
    assert.equal((await sheet.see('#backup-db-key-card'))?.shown, false, 'nothing is said about a key nobody knows of');
    sheet.answer('GET /backup/status', { data: { scheduler: plan(), database_key: { encrypted: false } } });
    await sheet.click('#backup-scheduler-info button');
    await sheet.until('the plan stands', () => document.querySelector('#backup-trigger-btn'));
    assert.equal((await sheet.see('#backup-db-key-card'))?.shown, true);
  }
});

test('the commands for the console are those of the installation guide', async () => {
  await open();
  const trigger = '#backup-cli-trigger';
  assert.deepEqual([(await sheet.see(trigger))?.attrs['aria-expanded'], (await sheet.see('.settings-backup-cli'))?.shown], ['false', false]);
  assert.ok((await sheet.see(trigger))?.text.includes(await sheet.t('settings.backupCliTitle')));
  await sheet.click(trigger);
  assert.equal((await sheet.see('.settings-backup-cli'))?.shown, true);
  const blocks = await sheet.page.$$eval('.settings-backup-cli pre code', (all) => all.map((el) => (el.textContent ?? '').split('\n')));
  assert.deepEqual(blocks.map((lines) => lines.length), [5, 2]);
  const guide = readFileSync(new URL('../docs/installation.md', import.meta.url), 'utf8').split('\n');
  for (const line of [blocks[0][3], blocks[1][0]]) {
    assert.ok(guide.includes(line), `the guide does not show: ${line}`);
  }
  assert.ok(blocks[0][3].startsWith('docker compose run --rm -v "$BACKUP:/tmp/yuvomi-restore.db:ro"') && blocks[0][3].includes('${DB_PATH:-/data/yuvomi.db}'));
  assert.deepEqual([blocks[0][0], blocks[0][1], blocks[0][2], blocks[0][4]], ['SERVICE=yuvomi', 'BACKUP="$PWD/yuvomi-backup.db"', 'docker compose stop "$SERVICE"', 'docker compose up -d "$SERVICE"']);
  // The guide puts the day into the name on the host; what is copied is the file the line above wrote.
  assert.ok(blocks[1][0].includes("'/data/yuvomi-backup.db'"));
  assert.equal(blocks[1][1], 'docker cp yuvomi:/data/yuvomi-backup.db ./yuvomi-backup.db');
  const hints = await sheet.page.$$eval('.settings-backup-cli .form-hint', (all) => all.map((el) => el.textContent?.trim()));
  assert.deepEqual(hints, await Promise.all(['backupCliHint', 'backupCliForeignKeyHint', 'backupCliBackupHint'].map((key) => sheet.t(`settings.${key}`))));
});

// ------------------------------------------------------------------ database key

const KEY = 'a1'.repeat(32);
const KEY_PATH = '/data/.secrets/<DB_ENCRYPTION_KEY>';

test('the key card says where the key comes from; only a key of the app can be shown', async () => {
  for (const [key, hint, shown] of /** @type {Array<[object, string, boolean]>} */ ([
    [{ encrypted: false, origin: null }, 'backupDbKeyPlainHint', false],
    [{ encrypted: true, origin: 'env' }, 'backupDbKeyConfigHint', false],
    [{ encrypted: true, origin: 'file' }, 'backupDbKeyConfigHint', false],
    [{ encrypted: true, origin: null }, 'backupDbKeyConfigHint', false],
    [{ encrypted: true, origin: 'generated' }, 'backupDbKeyGeneratedHint', true],
    [{ encrypted: true, origin: 'stored' }, 'backupDbKeyGeneratedHint', true],
  ])) {
    await open({ key });
    await sheet.says('#backup-db-key-hint', await sheet.t(`settings.${hint}`));
    assert.equal((await sheet.see('#backup-db-key-toggle'))?.shown, shown, JSON.stringify(key));
  }
});

test('the key is fetched by the press, can be copied, and leaves the page when hidden', async () => {
  await open({ key: { encrypted: true, origin: 'generated' } });
  const toggle = '#backup-db-key-toggle';
  const inPage = () => sheet.page.evaluate((key) => [...document.querySelectorAll('input')].some((el) => el.value.includes(key)) || document.body.outerHTML.includes(key), KEY);
  assert.deepEqual([await inPage(), sheet.takeRequests().some(({ path }) => path === '/backup/database-key')], [false, false]);
  assert.deepEqual([(await sheet.see(toggle))?.text, (await sheet.see(toggle))?.attrs['aria-expanded']], [await sheet.t('settings.backupDbKeyShow'), 'false']);

  sheet.answer('GET /backup/database-key', { data: { encrypted: true, origin: 'generated', key: KEY, path: KEY_PATH } });
  await sheet.click(toggle);
  await sheet.until('the key stands', () => document.querySelector('#backup-db-key-output input'));
  assert.deepEqual([(await sheet.see(toggle))?.text, (await sheet.see(toggle))?.attrs['aria-expanded'], (await sheet.see(toggle))?.disabled], [await sheet.t('settings.backupDbKeyHide'), 'true', false]);
  const field = await sheet.see('#backup-db-key-output input');
  assert.deepEqual([field?.value, field?.shown, 'readonly' in (field?.attrs ?? {}), field?.attrs['aria-labelledby'], field?.attrs.autocomplete, field?.attrs.spellcheck], [KEY, true, true, 'backup-db-key-title', 'off', 'false']);
  assert.equal((await sheet.see('.settings-db-key__path'))?.text, await sheet.t('settings.backupDbKeyStoredAt', { path: KEY_PATH }));

  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (/** @type {string} */ text) => { /** @type {any} */ (window).__copied = text; } } });
  });
  assert.equal((await sheet.see('#backup-db-key-output button'))?.text, await sheet.t('settings.backupDbKeyCopy'));
  await sheet.click('#backup-db-key-output button');
  await hands.told('settings.backupDbKeyCopied');
  assert.equal(await sheet.page.evaluate(() => /** @type {any} */ (window).__copied), KEY);

  // http in the home network: no clipboard. Then the text is marked, and nothing claims a copy.
  await sheet.page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); });
  await sheet.click('#backup-db-key-output button');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.backupDbKeyCopyFailed')]);
  assert.deepEqual(await sheet.page.evaluate(() => {
    const el = /** @type {HTMLInputElement} */ (document.activeElement);
    return [el.value, el.selectionStart, el.selectionEnd];
  }), [KEY, 0, KEY.length]);

  sheet.takeRequests();
  await sheet.click(toggle);
  assert.equal(await inPage(), false, 'hidden is gone, not covered');
  assert.deepEqual([(await sheet.see(toggle))?.text, (await sheet.see(toggle))?.attrs['aria-expanded'], (await sheet.see('#backup-db-key-output'))?.shown], [await sheet.t('settings.backupDbKeyShow'), 'false', false]);
  assert.deepEqual(sheet.takeRequests(), [], 'hiding asks for nothing');

  sheet.answer('GET /backup/database-key', { data: { encrypted: true, origin: 'stored', key: KEY, path: null } });
  await sheet.click(toggle);
  await sheet.until('the key stands again', () => document.querySelector('#backup-db-key-output input'));
  assert.equal(await sheet.see('.settings-db-key__path'), null, 'no place, no line about it');
});

test('a key that moved into the configuration or cannot be read is not shown', async () => {
  await open({ key: { encrypted: true, origin: 'generated' } });
  sheet.answer('GET /backup/database-key', refusal(), 500);
  await sheet.click('#backup-db-key-toggle');
  await hands.failedToast();
  await hands.usable('#backup-db-key-toggle');
  assert.equal((await sheet.see('#backup-db-key-output'))?.shown, false);

  sheet.answer('GET /backup/database-key', { data: { encrypted: true, origin: 'env' } });
  await sheet.click('#backup-db-key-toggle');
  await sheet.says('#backup-db-key-hint', await sheet.t('settings.backupDbKeyConfigHint'));
  assert.equal((await sheet.see('#backup-db-key-toggle'))?.shown, false);
});

test('after another look at the plan one press on the key still asks once', async () => {
  await open({ key: { encrypted: true, origin: 'generated' } });
  sheet.answer('POST /backup/trigger', { data: { success: true } });
  await sheet.click('#backup-trigger-btn');
  await hands.told('settings.backupSchedulerTriggeredToast');
  await hands.quiet();
  sheet.takeRequests();
  sheet.answer('GET /backup/database-key', { data: { encrypted: true, origin: 'generated', key: KEY, path: KEY_PATH } });
  await sheet.click('#backup-db-key-toggle');
  await sheet.until('the key stands', () => document.querySelector('#backup-db-key-output input'));
  await hands.quiet();
  assert.equal(sheet.takeRequests().length, 1);
});

// ------------------------------------------------------------------ restore

const RESTORE = '#backup-restore-btn';
const KEY_FIELD = '#backup-restore-key';

/** Chooses a file, over the field or by dropping it. @param {{ name?: string, bytes?: number, drop?: boolean }} [file] */
async function chooseFile({ name = 'foreign.db', bytes = 4096, drop = false } = {}) {
  await sheet.page.evaluate((fileName, size, dropped) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(size)], fileName));
    if (dropped) {
      document.querySelector('#backup-dropzone')?.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
      return;
    }
    const field = /** @type {HTMLInputElement} */ (document.querySelector('#backup-restore-file'));
    field.files = transfer.files;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }, name, bytes, drop);
}
/** Presses restore as a person does and says yes. */
async function restore() {
  await sheet.page.focus(RESTORE);
  await sheet.click(RESTORE);
  return hands.answered(true);
}
/** Restores and waits for the refusal. @param {string} reason */
async function refused(reason) {
  sheet.answer('POST /backup/restore', refusal(reason), 400);
  await restore();
  await sheet.until('the refusal stands', () => {
    const line = /** @type {HTMLElement} */ (document.querySelector('#backup-restore-error'));
    return !line.hidden && !document.querySelector('#backup-restore-btn')?.hasAttribute('aria-disabled');
  });
  await hands.dialogGone();
}

test('only a chosen file can be restored, and its name and size stand below', async () => {
  await open();
  assert.deepEqual([(await sheet.see(RESTORE))?.disabled, (await sheet.see('#backup-selected-file'))?.shown], [true, false]);
  assert.equal((await sheet.see('#backup-restore-key-group'))?.shown, false, 'nobody is asked for a key that is not needed');
  await chooseFile();
  await sheet.says('#backup-selected-file', 'foreign.db · 4 KB');
  assert.equal((await sheet.see(RESTORE))?.disabled, false);

  const zone = '#backup-dropzone';
  assert.equal((await sheet.see(zone))?.attrs.for, 'backup-restore-file');
  assert.equal((await sheet.see(`${zone} .u-pointer-only`))?.text, await sheet.t('settings.backupDropzoneTitle'));
  assert.equal((await sheet.see(`${zone} .u-touch-only`))?.text, await sheet.t('settings.backupDropzoneTitleTouch'));
  const active = async () => (await sheet.see(zone))?.classes.includes('settings-backup-dropzone--active');
  const drag = (/** @type {string} */ type) => sheet.page.$eval(zone, (el, name) => el.dispatchEvent(new DragEvent(name, { bubbles: true, cancelable: true })), type);
  assert.equal(await drag('dragover'), false, 'the browser does not open the file instead');
  assert.equal(await active(), true);
  await drag('dragleave');
  assert.equal(await active(), false);
  await drag('dragover');
  await chooseFile({ name: '<b id="injected">other</b>.db', bytes: 2048, drop: true });
  await sheet.says('#backup-selected-file', '<b id="injected">other</b>.db · 2 KB');
  assert.deepEqual([await active(), await sheet.see('#injected')], [false, null]);
  assert.equal(await sheet.page.$eval('#backup-restore-file', (el) => /** @type {HTMLInputElement} */ (el).files?.[0].size), 2048, 'the dropped file is the one that is sent');

  await sheet.page.$eval('#backup-restore-file', (el) => {
    /** @type {HTMLInputElement} */ (el).files = new DataTransfer().files;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.deepEqual([(await sheet.see(RESTORE))?.disabled, (await sheet.see('#backup-selected-file'))?.shown], [true, false]);
});

test('restoring asks first and says what it takes with it', async () => {
  await open();
  await chooseFile();
  await sheet.click(RESTORE);
  const words = await hands.answered(false);
  assert.ok(words.includes(await sheet.t('settings.backupRestoreConfirm')) && words.includes(await sheet.t('settings.backupRestoreDetail')), words);
  await hands.dialogGone();
  assert.deepEqual(keysSent, [], 'no is no');
  await sheet.click(RESTORE);
  await sheet.until('it can be asked again', () => document.querySelector('dialog[open] #confirm-modal-ok.btn--danger, dialog[open] .btn--danger'));
  await hands.answered(false);
  await hands.dialogGone();
});

test('a backup of another installation asks for its key, at the field and in the words of the app', async () => {
  await open();
  await chooseFile();
  await refused('backup_key_required');
  await sheet.says('#backup-restore-error', await sheet.t('settings.backupRestoreErrorKeyRequired'));
  assert.equal(await focused(), 'backup-restore-key');
  const field = await sheet.see(KEY_FIELD);
  assert.deepEqual([field?.shown, field?.attrs.type, field?.attrs.autocomplete, field?.attrs.autocapitalize, field?.attrs.spellcheck, field?.attrs['aria-invalid']], [true, 'password', 'new-password', 'off', 'false', undefined]);
  assert.equal(await hands.named(KEY_FIELD), await sheet.t('settings.backupRestoreKeyLabel'));
  const calm = [await sheet.t('settings.backupRestoreKeyHint'), await sheet.t('settings.backupRestoreKeyHttpWarning')];
  assert.deepEqual(await sheet.described(KEY_FIELD), [...calm, await sheet.t('settings.backupRestoreErrorKeyRequired')], 'over http the key travels readable, and that is said');

  // Refuted is only a wrong key; a new entry is a new try.
  await sheet.fill(KEY_FIELD, 'schlüssel');
  await refused('backup_key_wrong');
  assert.deepEqual(keysSent, [null, 'schlüssel'], 'the key goes along as UTF-8, and only when asked for');
  assert.equal((await sheet.see(KEY_FIELD))?.attrs['aria-invalid'], 'true');
  assert.equal((await sheet.see(KEY_FIELD))?.value, 'schlüssel', 'a typing error can be mended');
  assert.equal(await focused(), 'backup-restore-key');
  await sheet.fill(KEY_FIELD, 'schlüssel2');
  assert.equal((await sheet.see(KEY_FIELD))?.attrs['aria-invalid'], undefined);

  // The key was right, the file is not: both stay, and the press can be repeated.
  await refused('backup_damaged');
  assert.equal((await sheet.see(KEY_FIELD))?.value, 'schlüssel2');
  assert.equal(await focused(), 'backup-restore-btn');

  // Another file starts from nothing.
  await chooseFile({ name: 'other.db' });
  assert.deepEqual([(await sheet.see('#backup-restore-key-group'))?.shown, (await sheet.see(KEY_FIELD))?.value, (await sheet.see('#backup-restore-error'))?.shown], [false, '', false]);
  await refused('own_key_missing');
  assert.equal(keysSent.at(-1), null, 'an old key does not travel with another file');
  assert.equal((await sheet.see('#backup-restore-key-group'))?.shown, false, 'where no key helps, none is asked for');
  assert.equal(await focused(), 'backup-restore-btn');
});

test('while a restore runs no second one starts, the old refusal is gone, and the focus stays where someone put it', async () => {
  await open();
  await chooseFile();
  await refused('backup_key_required');
  const calm = [await sheet.t('settings.backupRestoreKeyHint'), await sheet.t('settings.backupRestoreKeyHttpWarning')];
  sheet.answer('POST /backup/restore', refusal('backup_key_wrong'), 400);
  await sheet.hold('/backup/restore');
  await restore();
  await sheet.until('the restore is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await hands.dialogGone();
  const button = await sheet.see(RESTORE);
  assert.deepEqual([button?.text, button?.attrs['aria-disabled'], button?.disabled], [await sheet.t('settings.backupRestoring'), 'true', false], 'said, but not taken from the focus');
  assert.equal((await sheet.see('#backup-restore-error'))?.shown, false);
  assert.deepEqual(await sheet.described(KEY_FIELD), calm);
  await sheet.click(RESTORE);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.equal(await sheet.see('dialog[open]'), null, 'no second question');
  assert.equal(await sheet.heldCount(), 1);
  await sheet.page.focus('#webdav-url');
  await sheet.release();
  await sheet.until('the refusal stands', () => !(/** @type {HTMLElement} */ (document.querySelector('#backup-restore-error')).hidden));
  await sheet.says(RESTORE, await sheet.t('settings.backupRestoreButton'));
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.equal(await focused(), 'webdav-url');
});

test('a restore that went through starts the app anew', async () => {
  // Its own page: this one is left.
  const own = await openSheetPage(harness);
  // The app that starts here would register its service worker, and that one answers for every page
  // of this browser from then on, past the stubs (as openAppPage in component-harness.js has it off).
  await own.page.evaluateOnNewDocument(() => {
    const off = () => Promise.reject(new Error('no service worker in this suite'));
    ServiceWorkerContainer.prototype.register = off;
    Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', { configurable: true, get: off });
  });
  const first = sheet;
  sheet = own;
  hands = handsOf(own);
  try {
    await open();
    await chooseFile();
    own.answer('POST /backup/restore', { data: { ok: true } });
    // What was sent and said outlives the page only here.
    await own.page.evaluate(() => {
      const real = window.fetch;
      /** @type {unknown} */
      let sent = null;
      window.fetch = (input, init) => {
        if (String(input).endsWith('/backup/restore')) sent = init?.body instanceof File ? [init.body.name, init.body.size] : String(init?.body);
        return real(input, init);
      };
      window.addEventListener('pagehide', () => {
        sessionStorage.setItem('left', JSON.stringify({ sent, toasts: /** @type {any} */ (window).__toasts }));
      });
    });
    const said = await own.t('settings.backupRestoredToast');
    await own.click(RESTORE);
    await own.answerQuestion(true);
    // Not waitForNavigation(): the question takes its history entry back as it closes, and that
    // counts as one, long before the reload. The app stands once it has drawn its own navigation.
    await own.until('the app stands anew', () => sessionStorage.getItem('left') && document.querySelector('#app .nav-bottom'));
    assert.deepEqual(JSON.parse(await own.page.evaluate(() => sessionStorage.getItem('left') ?? 'null')),
      { sent: ['foreign.db', 4096], toasts: [['success', said]] });
  } finally {
    sheet = first;
    hands = handsOf(first);
    await own.close();
  }
});

// ------------------------------------------------------------------ WebDAV target

const values = async () => Promise.all(FIELDS.map(async (field) => (await sheet.see(field))?.value));

test('the WebDAV target shows what is stored and names every field', async () => {
  await open();
  assert.deepEqual(await values(), ['https://dav.example.org', 'me', '****', '/backups/', '5']);
  assert.equal((await sheet.see('#webdav-enabled'))?.checked, true);
  assert.equal(await hands.named('#webdav-enabled'), await sheet.t('settings.backupWebdavEnabled'));
  for (const [field, key] of [['#webdav-url', 'Url'], ['#webdav-username', 'Username'], ['#webdav-password', 'Password'], ['#webdav-path', 'Path'], ['#webdav-keep', 'Keep']]) {
    assert.equal(await hands.named(field), await sheet.t(`settings.backupWebdav${key}`), field);
    assert.equal((await sheet.see(field))?.disabled, false);
  }
  const keep = await sheet.see('#webdav-keep');
  assert.deepEqual([keep?.attrs.type, keep?.attrs.min, keep?.attrs.max], ['number', '1', '99']);
  assert.equal((await sheet.see('#webdav-password'))?.attrs.autocomplete, 'new-password');

  // The eye sits in the field.
  const eye = '.input-password-wrapper:has(> #webdav-password) > .password-toggle';
  assert.equal((await sheet.see(eye))?.attrs['aria-label'], await sheet.t('login.showPassword'));
  await sheet.click(eye);
  assert.deepEqual([(await sheet.see('#webdav-password'))?.attrs.type, (await sheet.see(eye))?.attrs['aria-label']], ['text', await sheet.t('login.hidePassword')]);

  sheet.answer('GET /backup/webdav/config', { data: { configured: false, enabled: false } });
  await hands.open(BACKUP);
  await sheet.until('the defaults stand', () => /** @type {HTMLInputElement} */ (document.querySelector('#webdav-keep')).value === '7');
  assert.deepEqual(await values(), ['', '', '', '/yuvomi/backups/', '7'], 'never set up starts from the defaults');
  assert.equal((await sheet.see('#webdav-enabled'))?.checked, false);
  assert.deepEqual(await rows('#backup-webdav-status'), []);
});

test('saving the WebDAV target sends what stands there; a password only when it is a new one', async () => {
  await open();
  sheet.answer('PUT /backup/webdav/config', { data: WEBDAV });
  await sheet.fill('#webdav-url', ' https://new.example.org ');
  await sheet.hold('/backup/webdav/config');
  await sheet.submit('#backup-webdav-form');
  await sheet.says('#webdav-save-btn', '…');
  assert.equal((await sheet.see('#webdav-save-btn'))?.disabled, true);
  await sheet.release();
  assert.deepEqual((await sheet.writes())[0].body, { enabled: true, url: 'https://new.example.org', username: 'me', remotePath: '/backups/', keep: 5 });
  await hands.told('settings.backupWebdavSaved');
  await sheet.says('#webdav-save-btn', await sheet.t('settings.backupWebdavSaveBtn'));
  await sheet.until('the sheet shows what is stored now', () => /** @type {HTMLInputElement} */ (document.querySelector('#webdav-url')).value === 'https://dav.example.org');

  await sheet.click('#webdav-enabled');
  await sheet.fill('#webdav-url', ' ');
  await sheet.fill('#webdav-username', '');
  await sheet.fill('#webdav-password', ' new ');
  await sheet.fill('#webdav-path', '');
  await sheet.fill('#webdav-keep', '');
  await sheet.submit('#backup-webdav-form');
  assert.deepEqual((await sheet.writes())[0].body, { enabled: false, url: null, username: null, remotePath: '/yuvomi/backups/', keep: 7, password: ' new ' });
  await hands.told('settings.backupWebdavSaved');
  await hands.quiet();

  for (const [body, key] of /** @type {Array<[object, string]>} */ ([
    [{ ...refusal(), errorCode: 'password_required' }, 'settings.backupWebdavPasswordRequired'],
    [{ ...refusal(), errorCode: 'url_invalid' }, 'settings.backupWebdavUrlInvalid'],
  ])) {
    sheet.answer('PUT /backup/webdav/config', body, 400);
    await sheet.fill('#webdav-url', 'typed');
    await sheet.submit('#backup-webdav-form');
    assert.deepEqual(await sheet.toast(), ['danger', await sheet.t(key)]);
    await hands.usable('#webdav-save-btn');
    assert.equal((await sheet.see('#webdav-url'))?.value, 'typed', 'what was not saved is not lost');
  }
});

test('the WebDAV test asks with what stands there and says how it went', async () => {
  await open();
  const result = '#webdav-test-result';
  assert.equal((await sheet.see(result))?.shown, false);
  sheet.answer('POST /backup/webdav/test', { data: { files: 3 } });
  await sheet.hold('/backup/webdav/test');
  await sheet.click('#webdav-test-btn');
  await sheet.says(result, '…');
  assert.equal((await sheet.see('#webdav-test-btn'))?.disabled, true);
  await sheet.release();
  await sheet.says(result, await sheet.t('settings.backupWebdavTestSuccess', { files: 3 }));
  assert.deepEqual((await sheet.see(result))?.classes, ['form-hint', 'form-hint--success']);
  await hands.usable('#webdav-test-btn');
  assert.deepEqual((await sheet.writes())[0].body, { url: 'https://dav.example.org', username: 'me', remotePath: '/backups/' });

  await sheet.fill('#webdav-url', '');
  await sheet.fill('#webdav-password', 'new');
  sheet.answer('POST /backup/webdav/test', { ...refusal(), errorCode: 'config_incomplete' }, 400);
  await sheet.click('#webdav-test-btn');
  await sheet.says(result, await sheet.t('settings.backupWebdavConfigIncomplete'));
  assert.deepEqual((await sheet.see(result))?.classes, ['form-hint', 'form-hint--danger']);
  assert.deepEqual((await sheet.writes())[0].body, { username: 'me', password: 'new', remotePath: '/backups/' });

  await hands.usable('#webdav-test-btn');
  sheet.answer('POST /backup/webdav/test', { ...refusal('remote_auth_failed', 502), detail: 'HTTP 401' }, 502);
  await sheet.click('#webdav-test-btn');
  await sheet.until('the answer of the other server shows', (sel) => document.querySelector(sel)?.textContent?.includes('HTTP 401'), result);
  assert.ok(!(await sheet.see(result))?.text.includes('SERVER TEXT'));
});

test('a WebDAV target of the environment is locked and says so', async () => {
  await open({ webdav: { envControlled: true } });
  for (const field of FIELDS) {
    const seen = await sheet.see(field);
    assert.deepEqual([seen?.disabled, 'readonly' in (seen?.attrs ?? {})], [true, true], field);
  }
  assert.equal((await sheet.see('#webdav-enabled'))?.disabled, false);
  await sheet.says('#webdav-test-result', await sheet.t('settings.backupWebdavEnvHint'));
  assert.deepEqual((await sheet.see('#webdav-test-result'))?.classes, ['form-hint']);
});

test('the WebDAV card shows the last upload and starts one by hand', async () => {
  await open({ webdav: { lastUpload: '2026-11-12T02:00:00.000Z', lastError: '<b id="injected">HTTP 507</b>' } });
  const [upload, failure] = await rows('#backup-webdav-status');
  assert.equal(upload[0], await sheet.t('settings.backupWebdavLastUpload'));
  assert.match(upload[1] ?? '', /12\.11\./);
  assert.deepEqual(failure, [await sheet.t('settings.backupWebdavLastError'), '<b id="injected">HTTP 507</b>']);
  assert.equal(await sheet.see('#injected'), null, 'the words of another server stay text');
  assert.ok(await sheet.see('#backup-webdav-status .settings-info-value--success') && await sheet.see('#backup-webdav-status .settings-info-value--danger'));

  await open();
  assert.deepEqual(await rows('#backup-webdav-status'), [[await sheet.t('settings.backupWebdavLastUpload'), await sheet.t('settings.backupWebdavNeverUploaded')]]);
  const button = '#webdav-trigger-btn';
  const word = await sheet.t('settings.backupWebdavTriggerBtn');
  assert.equal((await sheet.see(button))?.text, word);
  sheet.answer('POST /backup/webdav/trigger', { ...refusal('remote_auth_failed', 502), detail: 'HTTP 401' }, 502);
  await sheet.hold('/backup/webdav/trigger');
  await sheet.click(button);
  await sheet.says(button, await sheet.t('settings.backupWebdavTriggering'));
  assert.equal((await sheet.see(button))?.disabled, true);
  await sheet.release();
  const [type, text] = await sheet.toast();
  assert.ok(type === 'danger' && text.includes('HTTP 401') && !text.includes('SERVER TEXT'), text);
  await hands.usable(button);
  assert.equal((await sheet.see(button))?.text, word);
  assert.ok(await sheet.see(`${button} :is(i, svg)`), 'the sign comes back with the word');

  sheet.answer('POST /backup/webdav/trigger', { data: { ok: true } });
  sheet.answer('GET /backup/webdav/config', { data: { ...WEBDAV, lastUpload: '2026-11-12T02:00:00.000Z' } });
  await sheet.click(button);
  await hands.told('settings.backupWebdavTriggeredToast');
  await sheet.until('the upload stands', () => document.querySelector('#backup-webdav-status .settings-info-value--success'));
});

test('before the stored WebDAV values stand, the empty form cannot be saved over them', async () => {
  const early = async () => {
    assert.equal((await sheet.see('#webdav-url'))?.value, '');
    assert.equal((await sheet.see('#webdav-save-btn'))?.disabled, true);
    await sheet.page.$eval('#webdav-save-btn', (el) => { /** @type {HTMLButtonElement} */ (el).click(); });
    await sheet.page.focus('#webdav-url');
    await sheet.page.keyboard.press('Enter');
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    assert.deepEqual(sheet.takeWrites(), []);
  };
  const stands = async () => {
    await sheet.until('the values stand', () => /** @type {HTMLInputElement} */ (document.querySelector('#webdav-url')).value === 'https://dav.example.org');
    assert.equal((await sheet.see('#webdav-save-btn'))?.disabled, false);
  };
  // Until the plan has answered, the values are not even asked for.
  sheet.answer('GET /preferences', { data: PREFERENCES });
  sheet.answer('GET /backup/status', { data: { scheduler: plan(), database_key: { encrypted: false } } });
  sheet.answer('GET /backup/webdav/config', { data: WEBDAV });
  await sheet.hold('/backup/status');
  await sheet.draw(BACKUP, { role: 'admin', waitFor: '#webdav-save-btn' });
  await sheet.until('the plan is on its way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await early();
  await sheet.release();
  await stands();

  await sheet.hold('/backup/webdav/config');
  await hands.open(BACKUP);
  await sheet.until('the values are on their way', () => /** @type {any} */ (window).__settingsHeld() === 1);
  await early();
  await sheet.release();
  await stands();
});

test('a WebDAV target that cannot be read offers another try, never an empty form', async () => {
  sheet.expectError(/Failed to load WebDAV config/);
  sheet.answer('GET /backup/status', { data: { scheduler: plan(), database_key: { encrypted: false } } });
  sheet.answer('GET /backup/webdav/config', refusal(), 500);
  await hands.open(BACKUP);
  const card = '#backup-webdav-card .settings-retry-state';
  await sheet.says(`${card} [role="alert"]`, await sheet.t('common.errorServer'));
  assert.equal((await sheet.see('#backup-webdav-form'))?.shown, false);
  await sheet.click(`${card} button`);
  await sheet.until('the failure stands again', (sel) => document.querySelectorAll(sel).length === 1 && !(/** @type {HTMLButtonElement} */ (document.querySelector(`${sel} button`)).disabled), card);
  await hands.quiet();
  assert.equal(await sheet.page.$$eval(card, (all) => all.length), 1, 'said once');
  sheet.answer('GET /backup/webdav/config', { data: WEBDAV });
  await sheet.click(`${card} button`);
  await sheet.until('the values stand', () => /** @type {HTMLInputElement} */ (document.querySelector('#webdav-url')).value === 'https://dav.example.org');
  assert.deepEqual([(await sheet.see('#backup-webdav-form'))?.shown, await sheet.see(card)], [true, null]);
});
