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
 *        Gemessen werden die reinen Regeln (als Programm) und ihre Verdrahtung.
 * Ausfuehren: npm run test:account-form-errors
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {} };
const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();

const { __test: account } = await import('../public/settings/pages/personal-account.js');
const { __test: smtp } = await import('../public/settings/pages/admin-email.js');
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const accountSrc = read('../public/settings/pages/personal-account.js');
const smtpSrc = read('../public/settings/pages/admin-email.js');
const de = JSON.parse(read('../public/locales/de.json'));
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
  const handler = accountSrc.slice(accountSrc.indexOf("passwordForm?.addEventListener('submit'"));
  const body = handler.slice(0, handler.indexOf('\n  });') + 6);
  assert.doesNotMatch(body, /error\.message/, 'der Text des Servers stand englisch in der Karte');
  assert.match(body, /reportFieldError\(currentInput, t\(atField\)\)/);
  assert.match(body, /showError\(passwordError, errorSentence\(error\)\)/);
});

test('Konto-Blatt: keine Browser-Blasen - novalidate, Zeilen tragen den Feldfehler', () => {
  for (const id of ['profile-form', 'password-form', 'two-factor-enable-form', 'two-factor-confirm-form']) {
    assert.match(accountSrc, new RegExp(`<form id="${id}" class="[^"]*" novalidate>`), `${id} ohne novalidate zeigte native Blasen`);
  }
  for (const id of ['profile-display-name', 'profile-email', 'profile-birth-date', 'current-password', 'new-password', 'confirm-password']) {
    // Ein Pflichtfeld traegt dazwischen den Stern (`labelExtra: REQUIRED_MARK`).
    assert.match(accountSrc, new RegExp(`labelFor: '${id}',(?: labelExtra: REQUIRED_MARK,)? field: true`), `${id}: die Zeile traegt den Feldfehler`);
  }
  assert.match(accountSrc, /emailValue && !isEmailAddress\(emailValue\) && \[emailInput, t\('common\.emailInvalid'\)\]/);
  assert.ok(account.isEmailAddress('linda@example.org'));
  assert.ok(account.isEmailAddress('yuvomi@nas'));
  assert.equal(account.isEmailAddress('keine-mail'), false);
  assert.equal(account.isEmailAddress('a@b@c'), false);
  assert.match(accountSrc, /if \(error\?\.data\?\.reason === 'email_in_use'\) reportFieldError\(emailInput, t\('common\.emailInUse'\)\)/);
  const codeChecks = accountSrc.match(/reportFieldError\(input, t\('settings\.twoFactorCodeMissing'\)\)/g) ?? [];
  assert.equal(codeChecks.length, 2, 'beide Code-Formulare melden den fehlenden Code am Feld');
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

/**
 * Eine Attrappe der 2FA-Karte: jedes Element per Selektor, mit seinen Listenern.
 * Mehr braucht der Weg Code -> Server -> Wiederherstellungscodes nicht.
 */
function fakeTwoFactorCard() {
  /** @type {Map<string, any>} */
  const elements = new Map();
  const element = (/** @type {string} */ selector) => {
    if (!elements.has(selector)) {
      /** @type {Record<string, Function>} */
      const listeners = {};
      elements.set(selector, {
        listeners, value: '', disabled: false, hidden: true, textContent: '',
        addEventListener(/** @type {string} */ type, /** @type {Function} */ fn) { listeners[type] = fn; },
        dispatchEvent() { return true; }, focus() {}, select() {}, setAttribute() {}, removeAttribute() {},
        querySelector: (/** @type {string} */ inner) => element(`${selector} ${inner}`),
      });
    }
    return elements.get(selector);
  };
  const card = { replaceChildren() {}, insertAdjacentHTML() {}, querySelector: element };
  const container = { querySelector: (/** @type {string} */ selector) => (selector === '#two-factor-card' ? card : null) };
  return { card, container, element };
}

// Review zur Uebernahme von #3002: die Verlaufskarte zeigt eine Aenderung, sobald
// der Server sie gebucht hat - wie nach einem neuen Passwort. Nach dem
// Einschalten und nach neuen Codes zeichnete sie sich erst neu, wenn die Codes
// geschlossen wurden; solange sie offen standen, fehlte der Eintrag.
test('#3002: der Verlauf zeichnet sich nach neuen Codes und nach dem Einschalten sofort neu', async () => {
  // Die Seite bekommt `/api.js` vom Stub des Test-Loaders; dessen Antworten
  // kommen aus globalThis.__apiStub (das Muster der anderen Seiten-Tests).
  /** @type {any} */ (globalThis).__apiStub = {
    regenerateRecoveryCodes: async () => ({ data: { recovery_codes: ['aaaa-bbbb'] } }),
    enableTwoFactor: async () => ({ data: { recovery_codes: ['cccc-dddd'] } }),
  };
  try {
    let changed = 0; let reloaded = 0;
    const regen = fakeTwoFactorCard();
    account.bindTwoFactorEvents(/** @type {any} */ (regen.container), async () => { reloaded += 1; }, () => { changed += 1; });
    regen.element('#two-factor-regenerate').listeners.click();
    regen.element('#two-factor-confirm-code').value = '123456';
    await regen.element('#two-factor-confirm-form').listeners.submit({ preventDefault() {} });
    assert.equal(changed, 1, 'neue Codes: der Verlauf zeichnet sich neu, waehrend die Codes offen sind');
    assert.equal(reloaded, 0, 'die Karte mit den Codes bleibt stehen');

    const setup = fakeTwoFactorCard();
    account.bindSetupForm(/** @type {any} */ (setup.card), async () => { reloaded += 1; }, () => { changed += 1; });
    setup.element('#two-factor-code').value = '654321';
    await setup.element('#two-factor-enable-form').listeners.submit({ preventDefault() {} });
    assert.equal(changed, 2, 'eingeschaltet: ebenso');
    assert.equal(reloaded, 0);
  } finally {
    delete /** @type {any} */ (globalThis).__apiStub;
  }
});

test('#3002: die Seite reicht das Neuzeichnen des Verlaufs an die 2FA-Karte weiter', () => {
  assert.match(accountSrc, /bindTwoFactorEvents\(container, \(\) => render\(container, \{ user: currentUser \}\), \(\) => renderSignInChanges\(container\.querySelector\('#sign-in-changes'\)\)\)/);
});

// #3311: die Verlaufskarte zeichnet sich auch dann neu, wenn gerade neue
// Wiederherstellungscodes dastehen. Ein Screenreader soll dabei nur die
// Statuszeile ansagen (leer, nicht ladbar), nie die bis zu 50 Zeilen.
test('#3311: die Zeilen des Verlaufs stehen in keiner Live-Region, die Statuszeile schon', async () => {
  const { FakeDocument } = await import('./fake-dom.js');
  const { signInChangesCardHtml, renderSignInChanges } = await import('../public/settings/sign-in-changes.ts');
  const doc = new FakeDocument();
  doc.body.insertAdjacentHTML('beforeend', signInChangesCardHtml());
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
