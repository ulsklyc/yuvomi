/**
 * Test: Feldfehler im Konto-Blatt und im E-Mail-Server-Blatt (Re-Critique 2026-10-17)
 * Zweck: Drei Befunde, ein Muster - der Fehler gehoert ans Feld:
 *        1. Ein falsches aktuelles Passwort warf zur Anmeldung (Server 401 ->
 *           api.js auth:expired). Der Server antwortet 400 `wrong_password`
 *           (test:password-normalization), die Seite stellt den Satz ans Feld.
 *        2. Das Konto-Blatt meldete nur ueber native Browser-Blasen
 *           (`required`/`minlength` ohne `novalidate`).
 *        3. Das SMTP-Blatt speicherte Port 99999 und den Absender "keine-mail"
 *           und zeigte den englischen Text von nodemailer.
 *        Gemessen werden die reinen Regeln (als Programm), beim SMTP-Blatt auch ihre
 *        Verdrahtung; das Konto-Blatt selbst faehrt test:settings-account-browser.
 * Ausfuehren: npm run test:account-form-errors
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { settingsLeafSource } from './page-files.js';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {} };
const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();

const account = {
  ...await import('../public/settings/pages/personal-account/password.ts'),
  ...await import('../public/settings/pages/personal-account/profile.ts'),
};
const { __test: smtp } = await import('../public/settings/pages/admin-email.ts');
const smtpSrc = settingsLeafSource('../public/settings/pages/admin-email.ts');
const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
const keyIn = (key) => key.split('.').reduce((node, part) => node?.[part], de);

test('Passwort: alle Probleme zugleich, je am richtigen Feld', () => {
  assert.deepEqual(account.passwordProblems('', '', ''), [
    ['current', 'common.required'], ['next', 'common.required'], ['confirm', 'common.required'],
  ]);
  assert.deepEqual(account.passwordProblems('alt', 'kurz', 'kurz'), [['next', 'settings.passwordTooShort']]);
  assert.deepEqual(account.passwordProblems('alt', 'lang-genug', 'anders-lang'), [['confirm', 'settings.passwordMismatch']]);
  assert.deepEqual(account.passwordProblems('alt', 'lang-genug', 'lang-genug'), []);
  // Wie der Server: Zeichen der NFC-Form. 'Bär1234' sind in NFD 8 Codepoints, in NFC 7.
  assert.deepEqual(account.passwordProblems('alt', 'Bär1234'.normalize('NFD'), 'Bär1234'.normalize('NFD')),
    [['next', 'settings.passwordTooShort']]);
});

test('Passwort: nur wrong_password gehoert ans Feld, nichts anderes wird dort behauptet', () => {
  assert.equal(account.passwordRefusalKey({ status: 400, data: { reason: 'wrong_password' } }), 'settings.currentPasswordWrong');
  assert.equal(account.passwordRefusalKey({ status: 400, data: {} }), null);
  assert.equal(account.passwordRefusalKey({ status: 429 }), null);
});

test('Konto: eine Adresse hat genau ein @ mit etwas davor und dahinter', () => {
  assert.ok(account.isEmailAddress('linda@example.org'));
  assert.ok(account.isEmailAddress('yuvomi@nas'));
  assert.equal(account.isEmailAddress('keine-mail'), false);
  assert.equal(account.isEmailAddress('a@b@c'), false);
});

test('SMTP: Port 1-65535 und ein Absender mit Adresse, gesperrte Felder bleiben ungeprueft', () => {
  assert.deepEqual(smtp.emailConfigProblems({ port: '587', fromAddress: 'yuvomi@example.org' }), []);
  assert.deepEqual(smtp.emailConfigProblems({ port: '99999', fromAddress: 'keine-mail' }), [
    ['port', 'email.portInvalid'], ['fromAddress', 'common.emailInvalid'],
  ]);
  for (const port of ['0', '', '25.5', 'abc', '-1']) {
    assert.deepEqual(smtp.emailConfigProblems({ port, fromAddress: '' }), [['port', 'email.portInvalid']], `Port "${port}"`);
  }
  assert.deepEqual(smtp.emailConfigProblems({ port: '65535', fromAddress: '' }), [], 'ein leerer Absender heisst "nicht eingerichtet"');
  assert.deepEqual(smtp.emailConfigProblems({ port: '99999', fromAddress: 'x' }, { port: true, fromAddress: true }), []);
  assert.deepEqual(smtp.REFUSAL_FIELDS.email_port_invalid, ['port', 'email.portInvalid']);
  assert.deepEqual(smtp.REFUSAL_FIELDS.email_from_invalid, ['fromAddress', 'common.emailInvalid']);
});

test('SMTP: der Test nennt den Fall in der Sprache der Seite, nie den Text von nodemailer', () => {
  for (const reason of ['not_configured', 'auth', 'connection', 'tls', 'rejected']) {
    const key = smtp.testFailureKey(reason);
    assert.notEqual(key, 'email.testFailedUnknown', reason);
    assert.equal(typeof keyIn(key), 'string', `${key} fehlt in de.json`);
  }
  assert.equal(smtp.testFailureKey('__proto__'), 'email.testFailedUnknown');
  assert.equal(smtp.testFailureKey(undefined), 'email.testFailedUnknown');
  assert.doesNotMatch(smtpSrc, /res\?\.error|error\?\.message/, 'der Text des Servers kam bis auf die Seite');
  assert.match(smtpSrc, /error\?\.data\?\.reason === 'email_no_recipient'\) showNoRecipient\(\)/,
    'ohne eigene Adresse verweist der Test auf Konto -> E-Mail');
  assert.match(smtpSrc, /link\.href = ACCOUNT_PATH;/);
  assert.match(smtpSrc, /const ACCOUNT_PATH = '\/settings\/personal\/account';/);
  // Vor dem Speichern UND vor dem Test geprueft.
  assert.equal((smtpSrc.match(/if \(!validate\(\)\) return;/g) ?? []).length, 2);
});

// #3311: die Verlaufskarte zeichnet sich auch dann neu, wenn gerade neue
// Wiederherstellungscodes dastehen. Ein Screenreader soll dabei nur die
// Statuszeile ansagen (leer, nicht ladbar), nie die bis zu 50 Zeilen.
test('#3311: die Zeilen des Verlaufs stehen in keiner Live-Region, die Statuszeile schon', async () => {
  const { FakeDocument } = await import('./fake-dom.js');
  const { signInChangesCard, renderSignInChanges } = await import('../public/settings/sign-in-changes.ts');
  const { draw } = await import('../public/utils/lit-draw.ts');
  const doc = new FakeDocument();
  draw(/** @type {any} */ (doc.body), signInChangesCard());
  const history = /** @type {any} */ (doc.querySelector('#sign-in-changes'));
  const live = '[aria-live], [role="status"], [role="alert"], [role="log"]';
  // Die Region muss vor ihrem Text da sein, sonst sagt ihn niemand an.
  const status = doc.querySelector(live);
  assert.ok(status, 'die Karte bringt eine Statuszeile mit');
  const announced = () => [...doc.querySelectorAll(live)].map((region) => region.textContent.trim()).join('');
  const show = async (/** @type {() => Promise<unknown>} */ get) => {
    /** @type {any} */ (globalThis).__apiStub = { get };
    await renderSignInChanges(history);
  };
  const row = { kind: 'password_changed', actor: 'self', device: 'Windows', changed_at: '2026-12-01T10:00:00Z' };
  try {
    await show(async () => ({ data: [] }));
    assert.equal(announced(), 'signInChanges.empty');

    await show(async () => ({ data: [row, row] }));
    assert.match(history.textContent, /signInChanges\.password_changed/, 'die Zeilen stehen in der Karte');
    assert.equal(announced(), '', 'mit Zeilen sagt die Karte nichts an');

    await show(async () => { throw new Error('offline'); });
    assert.equal(announced(), 'signInChanges.unavailable');
    assert.doesNotMatch(history.textContent, /password_changed/, 'keine veralteten Zeilen neben der Absage');
    assert.equal(doc.querySelector(live), status, 'die Region bleibt dieselbe');
  } finally {
    delete /** @type {any} */ (globalThis).__apiStub;
  }
});
