/**
 * Module: behaviour tests of the settings sheet "Konto" (Phase 4, R2 T1)
 * Purpose: what the account sheet (public/settings/pages/personal-account.ts) shows and
 *          sends: profile and picture, password, second factor, single sign-on, the other
 *          devices, signing out. Written against the sheet before its redraw with lit-html,
 *          so that the redraw changes no expectation. The passkey card has its own suite
 *          (test/test-passkey-card-browser.js), the frame around the sheet the
 *          settings-shell, settings-ways and settings-loading suites.
 *
 * The server's answers are stubbed: a second factor, an SSO account and a refused password
 * have no seed, and every write would leak into the next case.
 *
 * Run: npm run test:settings-account-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openSheetPage, refusal } from './settings-sheet-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openSheetPage>>} */
let sheet;

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  sheet = await openSheetPage(harness);
}, { timeout: 120_000 });

afterEach(async () => {
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

const PATH = '/settings/personal/account';
/** A one-pixel picture: the sheet loads what it shows. */
const PICTURE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const ADA = {
  display_name: 'Ada Lovelace', username: 'ada', avatar_color: '#34C759', avatar_data: null,
  phone: '030 1234', email: 'ada@example.org', birth_date: null, birth_year_unknown: false, sso_only: false,
};
const OFF = { enabled: false, pending: false, recovery_remaining: 0, required: false };
const ON = { enabled: true, pending: false, recovery_remaining: 8, required: false };

/**
 * Opens the sheet for Ada.
 * @param {{ user?: object, me?: object, factor?: object | null, oidc?: object, passkeys?: object[], path?: string }} [given]
 *   `me`: fields beside `user` in the answer of GET /auth/me; `factor`: the second factor
 */
async function openAccount({ user = {}, me = {}, factor = OFF, oidc = { enabled: false }, passkeys = [], path = PATH } = {}) {
  const account = { ...sheet.me.user, ...ADA, ...user };
  sheet.answer('GET /auth/me', { ...sheet.me, user: account, gravatarAvailable: false, ...me });
  sheet.answer('GET /auth/oidc/link', oidc);
  sheet.answer('GET /auth/2fa', { data: factor });
  sheet.answer('GET /auth/devices', { data: [] });
  sheet.answer('GET /auth/me/sign-in-changes', { data: [] });
  sheet.answer('GET /auth/passkeys', { data: { enabled: true, enrollment_allowed: false, second_factor_required: false, passkeys } });
  await sheet.open(path, { user: { ...ADA, ...user } });
}

/** How often the sheet has asked for `path` since the last look. @param {string} path */
const readsOf = (path) => sheet.takeRequests().filter((r) => r.method === 'GET' && r.path === path).length;

/** The clear height in px between the shown boxes of a card's lines, top to bottom. */
/** @param {string} card @param {string} lines */
function gaps(card, lines) {
  return sheet.page.evaluate((cardSel, lineSel) => {
    const boxes = [...document.querySelectorAll(`${cardSel} ${lineSel}`)].filter((el) => el.checkVisibility() && el.getBoundingClientRect().height > 0)
      .map((el) => el.getBoundingClientRect());
    return boxes.slice(1).map((box, i) => Math.round(box.top - boxes[i].bottom));
  }, card, lines);
}

// ------------------------------------------------------------------ profile

test('the profile goes to the server as it stands, and the account row of the sidebar hears of it', async () => {
  await openAccount();
  await sheet.record('yuvomi:profile-changed');
  await sheet.fill('#profile-display-name', '  Ada King  ');
  await sheet.fill('#profile-phone', '');
  const saved = { ...ADA, display_name: 'Ada King', phone: null, avatar_data: PICTURE };
  sheet.answer('PATCH /auth/me/profile', { user: saved });
  await sheet.submit('#profile-form');
  const [write] = await sheet.writes();
  assert.deepEqual([write.method, write.path], ['PATCH', '/auth/me/profile']);
  const { avatar_color: color, ...rest } = write.body;
  assert.equal(color.toUpperCase(), '#34C759');
  assert.deepEqual(rest, {
    display_name: 'Ada King', avatar_data: null, phone: null, email: 'ada@example.org', birth_date: null, birth_year_unknown: false,
  });
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.profileSavedToast')]);
  assert.deepEqual(await sheet.heard('yuvomi:profile-changed'), [{ display_name: 'Ada King', avatar_color: '#34C759', avatar_data: PICTURE }]);
  assert.equal((await sheet.see('#profile-avatar-preview img')).attrs.src, PICTURE, 'the picture the server kept');
  assert.equal((await sheet.see('#profile-form [type="submit"]')).disabled, false);
});

test('what is wrong in the profile stands at its field, all at once, and nothing is sent', async () => {
  await openAccount();
  await sheet.fill('#profile-display-name', ' ');
  await sheet.fill('#profile-email', 'keine-mail');
  await sheet.submit('#profile-form');
  assert.equal(await sheet.fieldError('#profile-display-name'), await sheet.t('common.required'));
  assert.equal(await sheet.fieldError('#profile-email'), await sheet.t('common.emailInvalid'));
  assert.equal(await sheet.page.evaluate(() => document.activeElement?.id), 'profile-display-name', 'the focus goes to the first');
  assert.deepEqual(sheet.takeWrites(), []);

  // An address without a dot is one: the mail server of a home network.
  await sheet.fill('#profile-display-name', 'Ada');
  await sheet.fill('#profile-email', 'yuvomi@nas');
  sheet.answer('PATCH /auth/me/profile', { user: ADA });
  await sheet.submit('#profile-form');
  assert.equal((await sheet.writes())[0].body.email, 'yuvomi@nas');
});

test('a taken address is said at the field, any other refusal below the form, never in the words of the server', async () => {
  await openAccount();
  sheet.answer('PATCH /auth/me/profile', refusal('email_in_use', 409), 409);
  await sheet.submit('#profile-form');
  await sheet.until('the field is marked', () => document.querySelector('#profile-email')?.getAttribute('aria-invalid') === 'true');
  assert.equal(await sheet.fieldError('#profile-email'), await sheet.t('common.emailInUse'));
  assert.equal((await sheet.see('#profile-error')).shown, false);

  sheet.answer('PATCH /auth/me/profile', refusal('something_new', 500), 500);
  await sheet.submit('#profile-form');
  await sheet.until('the form says it', () => document.querySelector('#profile-error')?.checkVisibility());
  const line = await sheet.see('#profile-error');
  assert.equal(line.attrs.role, 'alert');
  assert.ok(line.text.length > 0 && !line.text.includes('SERVER TEXT'), line.text);
  assert.deepEqual(await sheet.takeToasts(), [], 'said once');
  for (const id of ['#profile-display-name', '#profile-phone', '#profile-email', '#profile-birth-date', '#profile-avatar-file']) {
    assert.ok((await sheet.described(id)).includes(line.text), `${id} points at the line`);
  }
  assert.equal((await sheet.see('#profile-form [type="submit"]')).disabled, false, 'and the form can be sent again');
});

test('every setting of the account is a row with its name; the user name is a value, not a locked field', async () => {
  await openAccount({ factor: OFF });
  const rows = await sheet.page.evaluate(() => ['profile-display-name', 'profile-phone', 'profile-email', 'profile-birth-date', 'current-password', 'new-password', 'confirm-password']
    .map((id) => {
      const field = document.getElementById(id);
      const row = field?.closest('.settings-group > .settings-setting-row');
      return { id, row: Boolean(row), named: Boolean(row?.querySelector(`label[for="${id}"]`)?.textContent?.trim()) };
    }));
  for (const { id, row, named } of rows) assert.ok(row && named, `${id}: ${JSON.stringify({ row, named })}`);
  const name = await sheet.see('#profile-username');
  assert.deepEqual([name.tag, name.text], ['span', '@ada']);
  assert.deepEqual(await sheet.described('#profile-username'), [await sheet.t('settings.usernameFixedHint')]);
  const color = await sheet.page.evaluate(() => {
    const row = document.querySelector('#profile-avatar-color')?.closest('.settings-setting-row');
    return { stacked: row?.classList.contains('settings-setting-row--stacked'), group: row?.querySelector('[aria-labelledby="profile-avatar-color-label"]') !== null, label: document.getElementById('profile-avatar-color-label')?.textContent?.trim() };
  });
  assert.deepEqual(color, { stacked: true, group: true, label: await sheet.t('settings.colorLabel') });
  // The browser's own bubbles say it in the language of the browser, one field at a time.
  assert.deepEqual(await sheet.page.evaluate(() => [...document.querySelectorAll('.settings-leaf form')].map((form) => [form.id, /** @type {HTMLFormElement} */ (form).noValidate])),
    [['profile-form', true], ['password-form', true]]);
});

// ------------------------------------------------------------------ picture

test('the disc is the way to the picture; removing it shows the initials, as text and only with a picture', async () => {
  await openAccount();
  assert.equal((await sheet.see('#profile-avatar-remove')).shown, false, 'nothing to remove yet');
  await openAccount({ user: { avatar_data: PICTURE } });
  const remove = await sheet.see('#profile-avatar-remove');
  assert.deepEqual([remove.shown, remove.text], [true, await sheet.t('settings.profilePictureRemove')]);
  const opened = await sheet.page.evaluate(() => {
    const file = /** @type {HTMLInputElement} */ (document.querySelector('#profile-avatar-file'));
    let clicks = 0;
    file.addEventListener('click', (event) => { event.preventDefault(); clicks += 1; });
    /** @type {HTMLElement} */ (document.querySelector('#profile-avatar-preview')).click();
    return { clicks, tab: file.tabIndex, name: file.getAttribute('aria-label') };
  });
  assert.deepEqual(opened, { clicks: 1, tab: -1, name: await sheet.t('settings.profilePictureLabel') });

  await sheet.click('#profile-avatar-remove');
  assert.equal((await sheet.see('#profile-avatar-remove')).shown, false);
  assert.deepEqual([(await sheet.see('#profile-avatar-preview')).text, await sheet.see('#profile-avatar-preview img')], ['AL', null]);
  await sheet.fill('#profile-display-name', '김민수');
  assert.equal((await sheet.see('#profile-avatar-preview')).text, '민수', 'the disc follows the name while it is typed');
  assert.deepEqual(sheet.takeWrites(), [], 'nothing is saved before the form is');
  sheet.answer('PATCH /auth/me/profile', { user: ADA });
  await sheet.submit('#profile-form');
  assert.equal((await sheet.writes())[0].body.avatar_data, null);
});

test('Gravatar is offered only by a server that has it, and says why it waits without an address', async () => {
  await openAccount();
  assert.equal(await sheet.see('#profile-avatar-gravatar'), null);
  assert.equal(await sheet.see('#profile-gravatar-hint'), null);

  const on = { gravatarAvailable: true, gravatarHost: 'seccdn.libravatar.org' };
  for (const email of [null, 'a@x.de, b@y.de', 'a@@b.de']) {
    await openAccount({ user: { email }, me: on });
    const button = await sheet.see('#profile-avatar-gravatar');
    assert.deepEqual([button.attrs['aria-disabled'], button.disabled], ['true', false], `${email}: locked, but within reach of the keyboard`);
    assert.deepEqual(await sheet.described('#profile-avatar-gravatar'), [await sheet.t('settings.gravatarNeedsEmail')]);
    await sheet.click('#profile-avatar-gravatar');
    assert.deepEqual(sheet.takeWrites(), []);
  }
  await openAccount({ me: on });
  const free = await sheet.see('#profile-avatar-gravatar');
  assert.deepEqual([free.attrs['aria-disabled'], free.text], [undefined, await sheet.t('settings.gravatarUse')]);
});

test('the Gravatar line names address and service as text, whatever they contain', async () => {
  const email = '<b>&x@y.de';
  await openAccount({ user: { email }, me: { gravatarAvailable: true, gravatarHost: 'gravatar.com' } });
  const hint = await sheet.see('#profile-gravatar-hint');
  assert.ok(hint.text.includes(email) && hint.text.includes('gravatar.com'), hint.text);
  assert.equal(await sheet.see('#profile-gravatar-hint b'), null);
  // Without a service the sentence names none.
  await openAccount({ me: { gravatarAvailable: true } });
  assert.equal((await sheet.see('#profile-gravatar-hint')).text, await sheet.t('settings.gravatarHintUnnamed', { email: ADA.email }));

  // A saved address frees the button and stands in the line from then on.
  await openAccount({ user: { email: null }, me: { gravatarAvailable: true, gravatarHost: 'gravatar.com' } });
  sheet.answer('PATCH /auth/me/profile', { user: ADA });
  await sheet.fill('#profile-email', ADA.email);
  assert.equal((await sheet.see('#profile-avatar-gravatar')).attrs['aria-disabled'], 'true', 'the server does not know what is only typed');
  await sheet.submit('#profile-form');
  await sheet.toast();
  assert.equal((await sheet.see('#profile-avatar-gravatar')).attrs['aria-disabled'], undefined);
  assert.equal((await sheet.see('#profile-gravatar-hint')).text, await sheet.t('settings.gravatarHint', { email: ADA.email, host: 'gravatar.com' }));
});

test('fetching a Gravatar asks for the address in the line and saves nothing a second time', async () => {
  await openAccount({ me: { gravatarAvailable: true, gravatarHost: 'gravatar.com' } });
  await sheet.record('yuvomi:profile-changed');
  sheet.answer('POST /auth/me/avatar/gravatar', { data: { display_name: 'Ada Lovelace', avatar_color: '#34C759', avatar_data: PICTURE } });
  await sheet.hold('/avatar/gravatar');
  await sheet.click('#profile-avatar-gravatar');
  const busy = await sheet.see('#profile-avatar-gravatar');
  assert.deepEqual([busy.text, busy.attrs['aria-disabled']], [await sheet.t('settings.gravatarFetching'), 'true']);
  await sheet.click('#profile-avatar-gravatar');
  assert.equal(await sheet.heldCount(), 1, 'one request, however often it is pressed');
  await sheet.release();
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.gravatarDone')]);
  const writes = sheet.takeWrites();
  assert.deepEqual(writes, [{ method: 'POST', path: '/auth/me/avatar/gravatar', body: { email: ADA.email } }]);
  assert.equal((await sheet.see('#profile-avatar-preview img')).attrs.src, PICTURE);
  assert.equal((await sheet.see('#profile-avatar-remove')).shown, true);
  assert.deepEqual(await sheet.heard('yuvomi:profile-changed'), [{ display_name: 'Ada Lovelace', avatar_color: '#34C759', avatar_data: PICTURE }]);
  await sheet.says('#profile-avatar-gravatar', await sheet.t('settings.gravatarUse'));
});

test('a refused Gravatar is said once, in the line of the form', async () => {
  await openAccount({ me: { gravatarAvailable: true, gravatarHost: 'gravatar.com' } });
  for (const [reason, status, key] of /** @type {Array<[string | undefined, number, string]>} */ ([
    ['gravatar_not_found', 404, 'settings.gravatarErrorNotFound'],
    ['gravatar_stale', 409, 'settings.gravatarErrorStale'],
    [undefined, 429, 'settings.gravatarErrorRateLimited'],
  ])) {
    sheet.answer('POST /auth/me/avatar/gravatar', refusal(reason, status), status);
    await sheet.click('#profile-avatar-gravatar');
    await sheet.says('#profile-error', await sheet.t(key, { host: 'gravatar.com' }));
    assert.deepEqual(await sheet.takeToasts(), [], 'a toast beside the line would be read twice');
    await sheet.says('#profile-avatar-gravatar', await sheet.t('settings.gravatarUse'));
    assert.equal((await sheet.see('#profile-avatar-gravatar')).attrs['aria-disabled'], undefined, 'and it can be tried again');
  }
});

// ------------------------------------------------------------------ password

/** Fills the three password fields. @param {string} current @param {string} next @param {string} [again] */
async function typePasswords(current, next, again = next) {
  await sheet.fill('#current-password', current);
  await sheet.fill('#new-password', next);
  await sheet.fill('#confirm-password', again);
}

test('each password field says what it misses, all at once', async () => {
  await openAccount();
  const errors = async () => Promise.all(['#current-password', '#new-password', '#confirm-password'].map((id) => sheet.fieldError(id)));
  await sheet.submit('#password-form');
  const required = await sheet.t('common.required');
  assert.deepEqual(await errors(), [required, required, required]);
  await typePasswords('alt', 'kurz');
  await sheet.submit('#password-form');
  assert.deepEqual(await errors(), [null, await sheet.t('settings.passwordTooShort'), null]);
  await typePasswords('alt', 'lang-genug', 'anders-lang');
  await sheet.submit('#password-form');
  assert.deepEqual(await errors(), [null, null, await sheet.t('settings.passwordMismatch')]);
  assert.deepEqual(sheet.takeWrites(), []);
});

test('a new password empties the form and reloads what it ended: devices, passkeys, the history of sign-ins', async () => {
  await openAccount({ passkeys: [{ id: 7, name: 'Lost phone', last_used_at: null }] });
  const warning = await sheet.t('passkeys.passwordChangeWarning');
  assert.ok((await sheet.described('#current-password')).includes(warning), 'the field warns before');
  assert.ok((await sheet.see('#passkeys-card')).text.includes('Lost phone'));
  await sheet.record('other-sessions-ended');
  sheet.answer('PATCH /auth/me/password', { ok: true });
  sheet.answer('GET /auth/passkeys', { data: { enabled: true, enrollment_allowed: false, second_factor_required: false, passkeys: [] } });
  await typePasswords('alt', 'lang-genug');
  sheet.takeRequests();
  await sheet.submit('#password-form');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.passwordSavedToast')]);
  const requests = sheet.takeRequests();
  assert.deepEqual(requests.find(({ method }) => method === 'PATCH'), { method: 'PATCH', path: '/auth/me/password', body: { current_password: 'alt', new_password: 'lang-genug' } });
  const read = requests.filter(({ method }) => method === 'GET').map(({ path }) => path);
  for (const path of ['/auth/passkeys', '/auth/me/sign-in-changes', '/auth/devices']) assert.ok(read.includes(path), `${path} is read again: ${read}`);
  assert.equal((await sheet.heard('other-sessions-ended')).length, 1);
  assert.equal((await sheet.see('#current-password')).value, '');
  assert.equal((await sheet.see('#passkeys-card')).text.includes('Lost phone'), false);
});

test('a wrong password stands at its field, any other refusal on the card; the entries and the passkeys stay', async () => {
  await openAccount({ passkeys: [{ id: 7, name: 'Phone', last_used_at: null }] });
  await sheet.record('other-sessions-ended');
  await typePasswords('falsch', 'lang-genug');
  sheet.answer('PATCH /auth/me/password', refusal('wrong_password'), 400);
  await sheet.submit('#password-form');
  await sheet.until('the field is marked', () => document.querySelector('#current-password')?.getAttribute('aria-invalid') === 'true');
  assert.equal(await sheet.fieldError('#current-password'), await sheet.t('settings.currentPasswordWrong'));
  assert.equal((await sheet.see('#password-error')).shown, false);
  assert.equal((await sheet.see('#new-password')).value, 'lang-genug');
  assert.ok((await sheet.see('#passkeys-card')).text.includes('Phone'));
  assert.deepEqual(await sheet.heard('other-sessions-ended'), []);

  await sheet.fill('#current-password', 'alt');
  sheet.answer('PATCH /auth/me/password', refusal(undefined, 500), 500);
  await sheet.submit('#password-form');
  await sheet.until('the card says it', () => document.querySelector('#password-error')?.checkVisibility());
  const card = await sheet.see('#password-error');
  assert.equal(card.attrs.role, 'alert');
  assert.ok(card.text && !card.text.includes('SERVER TEXT'), card.text);
  assert.equal(await sheet.fieldError('#current-password'), null, 'nothing is claimed about the field');
  for (const id of ['#current-password', '#new-password', '#confirm-password']) assert.ok((await sheet.described(id)).includes(card.text), id);
});

test('an account without a password has no card to change one', async () => {
  await openAccount({ user: { sso_only: true } });
  assert.equal(await sheet.see('#password-form'), null);
  await openAccount({ user: { sso_only: undefined } });
  assert.ok(await sheet.see('#password-form'), 'an answer without the field keeps the card');
});

// ------------------------------------------------------------------ second factor

test('the card of the second factor names its state and offers what goes with it', async () => {
  const card = async (/** @type {object} */ factor) => {
    await openAccount({ factor });
    return {
      text: (await sheet.see('#two-factor-card')).text,
      buttons: await sheet.page.evaluate(() => [...document.querySelectorAll('#two-factor-card button')].map((el) => el.id)),
      gaps: await gaps('#two-factor-card', ':is(p, .settings-form-actions)'),
    };
  };
  const seen = {
    off: await card(OFF), offRequired: await card({ ...OFF, required: true }),
    on: await card(ON), spent: await card({ ...ON, recovery_remaining: 0, required: true }),
  };
  assert.deepEqual([seen.off.buttons, seen.offRequired.buttons, seen.on.buttons, seen.spent.buttons],
    [['two-factor-start'], ['two-factor-start'], ['two-factor-regenerate', 'two-factor-disable'], ['two-factor-regenerate']]);
  assert.ok(seen.offRequired.text.includes(await sheet.t('settings.twoFactorRequiredSetUpNow')));
  assert.ok(seen.on.text.includes(await sheet.t('settings.twoFactorRecoveryLeft', { count: 8 })));
  assert.ok(!seen.on.text.includes(await sheet.t('settings.twoFactorNoRecoveryLeft')));
  assert.ok(seen.spent.text.includes(await sheet.t('settings.twoFactorNoRecoveryLeft')));
  assert.ok(seen.spent.text.includes(await sheet.t('settings.twoFactorRequiredByHousehold')));
  // Hint and button stood 0 px apart once: the focus ring of the button lay on the hint.
  for (const [state, { gaps: between }] of Object.entries(seen)) {
    assert.ok(between.length >= 1 && between.every((px) => px >= 4), `${state}: ${between}`);
  }
  await openAccount({ factor: null });
  assert.equal(await sheet.see('#two-factor-card'), null, 'without an answer no card, and the rest of the sheet stands');
  assert.ok(await sheet.see('#profile-form'));
});

test('setting up the second factor: the secret to type off, the code, then the recovery codes until they are kept', async () => {
  await openAccount();
  await sheet.record('other-sessions-ended');
  sheet.answer('POST /auth/2fa/setup', { data: { secret: 'ABCDEFGHIJKL', uri: 'otpauth://x', qr: PICTURE } });
  await sheet.click('#two-factor-start');
  await sheet.until('the step stands', () => document.querySelector('#two-factor-enable-form'));
  assert.equal((await sheet.see('.settings-2fa__secret')).text, 'ABCD EFGH IJKL', 'in fours');
  assert.equal((await sheet.see('.settings-2fa__qr img')).attrs.src, PICTURE);
  assert.equal(await sheet.page.evaluate(() => document.activeElement?.id), 'two-factor-code');
  sheet.takeRequests();
  await sheet.submit('#two-factor-enable-form');
  assert.equal(await sheet.fieldError('#two-factor-code'), await sheet.t('settings.twoFactorCodeMissing'));
  assert.deepEqual(sheet.takeWrites(), []);

  await sheet.fill('#two-factor-code', '111111');
  sheet.answer('POST /auth/2fa/enable', refusal('invalid_code'), 400);
  await sheet.submit('#two-factor-enable-form');
  await sheet.until('the field is marked', () => document.querySelector('#two-factor-code')?.getAttribute('aria-invalid') === 'true');
  assert.equal(await sheet.fieldError('#two-factor-code'), await sheet.t('settings.twoFactorInvalidCode'));
  sheet.answer('POST /auth/2fa/enable', refusal(undefined, 429), 429);
  await sheet.submit('#two-factor-enable-form');
  await sheet.says('#two-factor-error', await sheet.t('settings.twoFactorTooManyAttempts'));

  sheet.answer('POST /auth/2fa/enable', { data: { recovery_codes: ['aaaa-bbbb', 'cccc-dddd'] } });
  await sheet.fill('#two-factor-code', '654321');
  sheet.takeRequests();
  await sheet.submit('#two-factor-enable-form');
  await sheet.until('the codes stand', () => document.querySelector('.settings-2fa__codes'));
  assert.deepEqual(await sheet.page.evaluate(() => [...document.querySelectorAll('.settings-2fa__codes li')].map((el) => el.textContent?.trim())), ['aaaa-bbbb', 'cccc-dddd']);
  assert.equal((await sheet.heard('other-sessions-ended')).length, 1, 'the server has signed the other devices out already');
  const requests = sheet.takeRequests();
  assert.deepEqual(requests.find(({ method }) => method === 'POST')?.body, { code: '654321' });
  assert.ok(requests.some(({ path }) => path === '/auth/me/sign-in-changes'), 'the history shows the change while the codes still stand');

  sheet.answer('GET /auth/2fa', { data: ON });
  await sheet.click('#two-factor-done');
  await sheet.until('the card says it is on', () => document.querySelector('#two-factor-disable'));
});

test('copying the recovery codes says so in a line that takes no room before', async () => {
  await openAccount({ factor: ON });
  sheet.answer('POST /auth/2fa/recovery-codes', { data: { recovery_codes: ['aaaa-bbbb', 'cccc-dddd'] } });
  await sheet.click('#two-factor-regenerate');
  await sheet.submit('#two-factor-confirm-form');
  assert.equal(await sheet.fieldError('#two-factor-confirm-code'), await sheet.t('settings.twoFactorCodeMissing'));
  await sheet.fill('#two-factor-confirm-code', '123456');
  sheet.takeRequests();
  await sheet.submit('#two-factor-confirm-form');
  await sheet.until('the codes stand', () => document.querySelector('.settings-2fa__codes'));
  assert.ok(sheet.takeRequests().some(({ path }) => path === '/auth/me/sign-in-changes'), 'the history shows the new codes at once');

  const line = () => sheet.page.$eval('#two-factor-copy-status', (el) => ({
    text: el.textContent, role: el.getAttribute('role'), room: el.getBoundingClientRect().height + parseFloat(getComputedStyle(el).marginTop),
  }));
  assert.deepEqual(await line(), { text: '', role: 'status', room: 0 });
  await sheet.page.evaluate(() => {
    const win = /** @type {any} */ (window);
    win.__copied = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (/** @type {string} */ text) => { if (win.__copied) throw new Error('no'); win.__copied = text; },
    } });
  });
  await sheet.click('#two-factor-copy');
  await sheet.says('#two-factor-copy-status', await sheet.t('settings.twoFactorCopied'));
  assert.equal(await sheet.page.evaluate(() => /** @type {any} */ (window).__copied), 'aaaa-bbbb\ncccc-dddd');
  assert.ok((await line()).room > 0);
  await sheet.click('#two-factor-copy');
  await sheet.says('#two-factor-copy-status', await sheet.t('settings.twoFactorCopyFailed'));
});

test('switching the second factor off takes a code; a refusal of the household stands on the card, cancelling leads back', async () => {
  await openAccount({ factor: ON });
  await sheet.click('#two-factor-disable');
  const ask = await sheet.see('#two-factor-confirm-form');
  assert.equal('novalidate' in ask.attrs, true);
  assert.equal(await sheet.page.evaluate(() => document.activeElement?.id), 'two-factor-confirm-code');
  assert.ok((await sheet.see('#two-factor-confirm-form [type="submit"]')).classes.includes('btn--danger'));
  assert.ok((await gaps('#two-factor-card', ':is(p.form-hint, form)')).every((px) => px >= 4));
  await sheet.fill('#two-factor-confirm-code', '1');
  sheet.answer('POST /auth/2fa/disable', refusal('required', 403), 403);
  await sheet.submit('#two-factor-confirm-form');
  await sheet.says('#two-factor-error', await sheet.t('settings.twoFactorRequiredByHousehold'));
  assert.equal(await sheet.fieldError('#two-factor-confirm-code'), null);
  await sheet.click('#two-factor-cancel');
  await sheet.until('the card stands again', () => document.querySelector('#two-factor-disable'));

  await sheet.click('#two-factor-disable');
  await sheet.fill('#two-factor-confirm-code', ' 123456 ');
  sheet.answer('POST /auth/2fa/disable', { ok: true });
  sheet.answer('GET /auth/2fa', { data: OFF });
  sheet.takeRequests();
  await sheet.submit('#two-factor-confirm-form');
  await sheet.until('the card says it is off', () => document.querySelector('#two-factor-start'));
  assert.deepEqual(sheet.takeWrites(), [{ method: 'POST', path: '/auth/2fa/disable', body: { code: '123456' } }]);
});

// ------------------------------------------------------------------ single sign-on

test('the single sign-on card shows only where there is one, and lets go only of a link that is not the last way in', async () => {
  await openAccount();
  assert.equal(await sheet.see('#oidc-error'), null);
  await openAccount({ oidc: { enabled: true, linked: true, provider: 'auth.example.org', can_unlink: false } });
  const locked = await sheet.page.evaluate(() => document.querySelector('#oidc-error')?.closest('.settings-card')?.textContent?.replace(/\s+/g, ' ') ?? '');
  assert.ok(locked.includes(await sheet.t('settings.oidcUnlinkNeedsPassword')) && locked.includes('auth.example.org'), locked);
  assert.equal(await sheet.see('#oidc-unlink'), null);
  // The name of the provider is text, whatever it contains.
  await openAccount({ oidc: { enabled: true, linked: true, provider: 'auth <i>& co</i>', can_unlink: false } });
  const named = await sheet.page.evaluate(() => document.querySelector('#oidc-error')?.closest('.settings-card')?.textContent ?? '');
  assert.ok(named.includes('auth <i>& co</i>'), named);

  await openAccount({ oidc: { enabled: true, linked: true, provider: null, can_unlink: true } });
  sheet.answer('DELETE /auth/oidc/link', refusal(undefined, 500), 500);
  await sheet.click('#oidc-unlink');
  await sheet.until('the card says it', () => document.querySelector('#oidc-error')?.checkVisibility());
  assert.deepEqual(sheet.takeWrites().map(({ method, path }) => [method, path]), [['DELETE', '/auth/oidc/link']]);
  assert.equal((await sheet.see('#oidc-unlink')).disabled, false);

  // The way back from the provider answers in the address, once.
  await openAccount({ oidc: { enabled: true, linked: false }, path: `${PATH}?oidc_link_error=sub_taken&x=1` });
  const text = await sheet.page.evaluate(() => document.querySelector('#oidc-error')?.closest('.settings-card')?.querySelector('[role="alert"]:not([hidden])')?.textContent?.trim());
  assert.equal(text, await sheet.t('settings.oidcLinkError_sub_taken'));
  assert.equal(await sheet.page.evaluate(() => location.search), '?x=1');
  assert.ok(await sheet.see('#oidc-link'));
});

// ------------------------------------------------------------------ other devices, signing out

test('signing out the other devices asks first and says how many it ended', async () => {
  await openAccount();
  const room = () => sheet.page.$eval('#logout-others-status', (el) => el.getBoundingClientRect().height + parseFloat(getComputedStyle(el).marginTop));
  assert.equal(await room(), 0, 'an empty status line leaves no hole');
  const lines = ':is(p, .settings-form-actions)';
  assert.ok((await gaps('.settings-sessions', lines)).every((px) => px >= 4));
  await sheet.record('other-sessions-ended');
  await sheet.click('#logout-others-btn');
  const asked = await sheet.answerQuestion(false);
  assert.ok(asked.includes(await sheet.t('settings.otherSessionsConfirm')) && asked.includes(await sheet.t('settings.otherSessionsConfirmDetail')), asked);
  assert.deepEqual(sheet.takeWrites(), []);

  for (const [ended, text] of /** @type {Array<[number, string]>} */ ([
    [3, await sheet.t('settings.otherSessionsEnded', { count: 3 })], [0, await sheet.t('settings.otherSessionsNone')],
  ])) {
    sheet.answer('POST /auth/logout-others', { ok: true, ended });
    await sheet.click('#logout-others-btn');
    await sheet.answerQuestion(true);
    await sheet.says('#logout-others-status', text);
  }
  assert.ok(await room() > 0);
  const apart = await gaps('.settings-sessions', lines);
  assert.ok(apart.length === 2 && apart.every((px) => px >= 4), `hint, status and button keep their distance: ${apart}`);
  assert.equal((await sheet.heard('other-sessions-ended')).length, 2, 'the card of the signed-in devices reads again');
});

test('too many tries to sign out the others reads as waiting, a failure as one; the button keeps the focus', async () => {
  await openAccount();
  for (const [status, key] of /** @type {Array<[number, string]>} */ ([[429, 'settings.otherSessionsTooManyAttempts'], [500, 'settings.otherSessionsError']])) {
    sheet.answer('POST /auth/logout-others', refusal(undefined, status), status);
    await sheet.page.focus('#logout-others-btn');
    await sheet.click('#logout-others-btn');
    await sheet.answerQuestion(true);
    await sheet.says('#logout-others-error', await sheet.t(key));
    assert.equal((await sheet.see('#logout-others-error')).attrs.role, 'alert');
    const button = await sheet.see('#logout-others-btn');
    assert.deepEqual([button.disabled, button.attrs['aria-disabled']], [false, undefined]);
    await sheet.until('the focus is back on the button', () => document.activeElement?.id === 'logout-others-btn');
  }
});

test('signing out ends the session here too, also when the server cannot be reached', async () => {
  for (const status of [200, 500]) {
    await openAccount();
    await sheet.page.evaluate(() => { /** @type {any} */ (window).__sessionCleared = false; });
    sheet.answer('POST /auth/logout', status === 200 ? { ok: true } : refusal(undefined, status), status);
    // The app lets the refusal go: the session here ends either way.
    if (status !== 200) sheet.expectError(/SERVER TEXT/);
    await sheet.click('#logout-btn');
    await sheet.until('the way leads to the login', () => /** @type {any} */ (window).__settingsNavigated.length > 0);
    assert.deepEqual((await sheet.navigated()).map(([path]) => path), ['/login']);
    assert.equal(await sheet.page.evaluate(() => /** @type {any} */ (window).__sessionCleared), true);
    assert.equal(sheet.takeWrites()[0].path, '/auth/logout');
  }
});

// ------------------------------------------------------------------ the sheet as a whole

test('whoever was led here from a closed sheet reads so once', async () => {
  await openAccount();
  assert.equal(await sheet.see('.settings-banner'), null);
  await sheet.page.evaluate(() => sessionStorage.setItem('yuvomi:settings:notice', 'accessRedirected'));
  await openAccount();
  const banner = await sheet.see('.settings-banner');
  assert.deepEqual([banner.text, banner.attrs.role], [await sheet.t('settings.accessRedirected'), 'status']);
  await openAccount();
  assert.equal(await sheet.see('.settings-banner'), null);
});

test('without a fresh answer the sheet says so and draws what the app knows, until a retry', async () => {
  await openAccount();
  sheet.answer('GET /auth/me', refusal(undefined, 500), 500);
  await sheet.open(PATH, { user: ADA });
  const alert = await sheet.page.evaluate(() => {
    const el = document.querySelector('#account-retry')?.closest('.settings-card')?.querySelector('[role="alert"]');
    return el?.textContent?.trim();
  });
  assert.equal(alert, await sheet.t('settings.loadError'));
  assert.equal((await sheet.see('#profile-display-name')).value, ADA.display_name);
  sheet.answer('GET /auth/me', { ...sheet.me, user: { ...sheet.me.user, ...ADA, display_name: 'Fresh' } });
  await sheet.click('#account-retry');
  await sheet.until('the fresh name stands', () => /** @type {HTMLInputElement} */ (document.querySelector('#profile-display-name'))?.value === 'Fresh');
  assert.equal(await sheet.see('#account-retry'), null);
  assert.ok(readsOf('/auth/me') >= 2);
});
