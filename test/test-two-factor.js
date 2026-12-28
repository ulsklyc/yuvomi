/**
 * Modul: Zwei-Faktor-Anmeldung, Regeln und Routen (#672)
 * Zweck: Der Rechenkern steht in test-totp.js. Hier geht es um das, was mit der
 *        Datenbank und der Sitzung geschieht - die Stellen, an denen eine
 *        Zwei-Faktor-Anmeldung praktisch scheitert, sind fast nie die Mathematik.
 *
 *        Deckt ab:
 *          - die Einrichtung ist erst nach einem gueltigen Code scharf; ein
 *            unbestaetigtes Geheimnis sperrt niemanden aus
 *          - ein bestaetigtes Geheimnis wird von /setup NICHT ueberschrieben
 *          - Wiederherstellungscodes gelten genau einmal
 *          - DER WARTEZUSTAND IST KEINE ANMELDUNG: nach dem Passwort antwortet
 *            jede geschuetzte Route mit 401, erst der Code baut die Sitzung NEU
 *            auf (neue Sitzungs-ID). Gefahren gegen den echten Router.
 *          - jeder Weg in eine Sitzung fragt den zweiten Faktor, auch SSO
 *          - der Wartezustand verfaellt nach fuenf Minuten und wird verworfen
 *          - jede Route, die einen Code nimmt, ist gebremst, auch bei Erfolg
 *          - Abschalten verlangt den zweiten Faktor und ist gesperrt, solange
 *            der Haushalt ihn verlangt; die Pflicht setzt nur ein Admin
 *          - neue Wiederherstellungscodes entwerten die alten
 *          - das Loeschen eines Nutzers raeumt Geheimnis und Codes mit weg
 *
 * Wie der Anbieter hineinkommt: `openid-client` wird per `mock.module` ersetzt,
 * nachgebaut ist nur, was der Callback nach der kryptografischen Pruefung sieht
 * (wie test-staff-sign-in.js).
 * Ausfuehren: node --experimental-test-module-mocks --test test/test-two-factor.js
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test, { mock } from 'node:test';
import Database from 'better-sqlite3-multiple-ciphers';
import { readAuthSources } from './helpers/auth-sources.js';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'two-factor-test-secret';
// Drei statt fuenf Versuche je Minute: die Bremse greift beim vierten, der Wert
// steht damit hier und nicht im Default des Servers.
process.env.RATE_LIMIT_MAX_ATTEMPTS = '3';
delete process.env.RATE_LIMIT_WINDOW_MS;
delete process.env.SESSION_SECURE;
delete process.env.AUTH_ALLOW_PASSWORD_LOGIN;
delete process.env.OIDC_ALLOW_SIGNUP;
process.env.OIDC_ISSUER = 'https://idp.example/';
process.env.OIDC_CLIENT_ID = 'yuvomi';
process.env.OIDC_CLIENT_SECRET = 'shh';
process.env.OIDC_REDIRECT_URI = 'http://127.0.0.1/api/v1/auth/oidc/callback';

/** Was der Anbieter beim naechsten Callback liefert. */
let idp = { claims: {}, userinfo: {} };
mock.module('openid-client', {
  namedExports: {
    discovery: async () => ({ issuer: process.env.OIDC_ISSUER }),
    ClientSecretBasic: () => () => {},
    randomState: () => 'test-state',
    randomNonce: () => 'test-nonce',
    randomPKCECodeVerifier: () => 'test-verifier',
    calculatePKCECodeChallenge: async () => 'test-challenge',
    buildAuthorizationUrl: () => new URL('https://idp.example/authorize'),
    authorizationCodeGrant: async () => ({ access_token: 'test-access-token', claims: () => idp.claims }),
    fetchUserInfo: async () => idp.userinfo,
  },
});

const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const twoFactor = await import('../server/services/two-factor.js');
const { generateCode, generateSecret } = await import('../server/utils/totp.js');

const moduleDatabase = get();
const db = buildMigratedDatabase(MIGRATIONS);
_setTestDatabase(db);
moduleDatabase.close();

function buildMigratedDatabase(migrations) {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    )
  `);
  for (const migration of migrations) {
    if (typeof migration.up === 'function') migration.up(database);
    else database.exec(migration.up);
    if (typeof migration.afterUp === 'function') migration.afterUp(database);
    database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
      .run(migration.version, migration.description);
  }
  return database;
}

function seedUser(prefix) {
  const username = `${prefix}-${randomUUID()}`;
  const id = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES (?, ?, 'hash', '#007AFF', 'member')
  `).run(username, prefix).lastInsertRowid;
  return { id, username };
}

// Feste Uhr. Ohne sie haengt jeder Testlauf davon ab, wie weit die echte Zeit
// gerade im 30-Sekunden-Fenster steht - ein Code "einen Schritt spaeter" kann
// dann zwei Schritte entfernt landen und der Lauf wird sporadisch rot.
const NOW  = 1_700_000_000_000;
const STEP = 30_000;

/** Richtet einen Nutzer vollstaendig ein und liefert Geheimnis + Codes. */
function enableFor(user, nowMs = NOW) {
  const { secret } = twoFactor.beginSetup(db, user);
  const { recovery_codes: codes } = twoFactor.confirmSetup(db, user.id, generateCode(secret, nowMs), { nowMs });
  return { secret, codes };
}

// Der echte Router fuer die Faelle unter "Ueber den echten Router" - hier
// oben, vor dem ersten test(): ein `await` zwischen zwei test()-Aufrufen liesse
// die fruehen Faelle samt `test.after` schon laufen.
const { router: authRouter, sessionMiddleware, requireAdmin } = await import('../server/auth.js');
const { csrfMiddleware } = await import('../server/middleware/csrf.js');
const { hashPassword } = await import('../server/utils/password.js');
const { createAuthApp } = await import('./auth-app.js');

// Jeder Fall kommt von einer eigenen Adresse: die Bremsen zaehlen je Adresse,
// und ein Fall soll die Versuche eines anderen nicht mitzaehlen. Der Header
// setzt nur `req.ip` der Test-App, im Server aendert sich nichts.
const app = await createAuthApp({
  session: sessionMiddleware,
  auth: (req, _res, next) => {
    const ip = req.get('x-test-ip');
    if (ip) Object.defineProperty(req, 'ip', { value: ip, configurable: true });
    next();
  },
  routers: [authRouter],
});
const server = app.listen(0, '127.0.0.1');
const base = await new Promise((resolve) => server.on('listening', () => resolve(`http://127.0.0.1:${server.address().port}/api/v1/auth`)));

let ipCounter = 0;
/** Eine frische Adresse je Fall. */
const freshIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

const PASSWORD = 'richtiges-passwort-123';
const PASSWORD_HASH = await hashPassword(PASSWORD);

/**
 * Ein Konto mit echtem Passwort; `role` 'admin' oder 'member'.
 * @param {string} prefix @param {{ role?: string, oidcSub?: string | null }} [options]
 */
function seedAccount(prefix, { role = 'member', oidcSub = null } = {}) {
  const username = `${prefix}-${randomUUID().slice(0, 8)}`;
  const id = Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, oidc_sub, oidc_provider)
    VALUES (?, ?, ?, '#007AFF', ?, ?, ?)
  `).run(username, prefix, PASSWORD_HASH, role, oidcSub, oidcSub ? process.env.OIDC_ISSUER : null).lastInsertRowid);
  return { id, username };
}

/**
 * Haelt die Cookies einer Browser-Sitzung; spaetere Set-Cookie ersetzen fruehere.
 * @param {Response} res @param {Record<string, string>} [previous] @returns {Record<string, string>}
 */
function jarFrom(res, previous = {}) {
  const jar = { ...previous };
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    jar[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return jar;
}
const cookieHeader = (/** @type {Record<string, string>} */ jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

/**
 * @param {string} method @param {string} path unter /api/v1/auth
 * @param {{ jar?: Record<string, string>, ip?: string, body?: unknown, csrf?: string }} [options]
 */
async function call(method, path, { jar = {}, ip, body, csrf } = {}) {
  /** @type {Record<string, string>} */
  const headers = { 'x-test-ip': ip ?? freshIp() };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (Object.keys(jar).length) headers.cookie = cookieHeader(jar);
  if (csrf) headers['x-csrf-token'] = csrf;
  const res = await fetch(`${base}${path}`, {
    method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, location: res.headers.get('location'), jar: jarFrom(res, jar) };
}

/** @param {{ username: string }} user @param {string} [ip] */
const signIn = (user, ip) => call('POST', '/login', { ip, body: { username: user.username, password: PASSWORD } });
const meStatus = async (/** @type {Record<string, string>} */ jar) => (await call('GET', '/me', { jar })).status;

/**
 * Wie viele gespeicherte Sitzungen gehoeren als volle Anmeldung zu diesem Konto.
 * @param {number} userId
 */
function sessionsOf(userId) {
  return db.prepare('SELECT sess FROM sessions').all()
    .filter((/** @type {{ sess: string }} */ row) => JSON.parse(row.sess).userId === userId).length;
}
/**
 * Die gespeicherte Sitzung hinter einem Cookie-Glas, oder null.
 * @param {Record<string, string>} jar
 */
function storedSession(jar) {
  const raw = decodeURIComponent(jar['yuvomi.sid'] || '');
  const sid = raw.startsWith('s:') ? raw.slice(2, raw.lastIndexOf('.')) : null;
  const row = sid && db.prepare('SELECT sess FROM sessions WHERE sid = ?').get(sid);
  return row ? JSON.parse(row.sess) : null;
}

/**
 * Faehrt eine SSO-Anmeldung von `/oidc/start` bis zum Callback.
 * @param {string} sub @param {string} ip
 */
async function ssoSignIn(sub, ip) {
  idp = { claims: { iss: process.env.OIDC_ISSUER, sub }, userinfo: { sub } };
  const start = await call('GET', '/oidc/start', { ip });
  assert.equal(start.status, 302, 'Vorbedingung: /oidc/start leitet zum Anbieter');
  return call('GET', '/oidc/callback?code=test-code&state=test-state', { jar: start.jar, ip });
}

test.after(() => { server.close(); db.close(); });

// --------------------------------------------------------
// Einrichtung
// --------------------------------------------------------

test('frisch angelegt ist nichts scharf', () => {
  const user = seedUser('neu');
  const status = twoFactor.getStatus(db, user.id);
  assert.deepEqual(status, { enabled: false, pending: false, recovery_remaining: 0, required: false });
  assert.equal(twoFactor.isEnabled(db, user.id), false);
});

test('ein unbestaetigtes Geheimnis sperrt niemanden aus', () => {
  const user = seedUser('halb');
  const { secret, uri, qr } = twoFactor.beginSetup(db, user);

  assert.equal(secret.length, 32);
  assert.ok(uri.startsWith('otpauth://totp/Yuvomi:'));
  assert.ok(qr.startsWith('data:image/svg+xml;base64,'));

  // Angelegt, aber nicht scharf: der Login darf hier NICHT nach einem Code fragen.
  assert.equal(twoFactor.isEnabled(db, user.id), false);
  const status = twoFactor.getStatus(db, user.id);
  assert.equal(status.pending, true);
  assert.equal(status.enabled, false);
});

test('ein falscher Code schaltet nicht scharf', () => {
  const user = seedUser('falsch');
  twoFactor.beginSetup(db, user);
  assert.throws(() => twoFactor.confirmSetup(db, user.id, '000000'), (err) => err.code === 'invalid_code');
  assert.equal(twoFactor.isEnabled(db, user.id), false);
});

test('ein gueltiger Code schaltet scharf und liefert zehn Codes', () => {
  const user = seedUser('scharf');
  const { secret } = twoFactor.beginSetup(db, user);
  const { recovery_codes: codes } = twoFactor.confirmSetup(db, user.id, generateCode(secret, NOW), { nowMs: NOW });

  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  assert.equal(twoFactor.isEnabled(db, user.id), true);
  assert.deepEqual(twoFactor.getStatus(db, user.id), {
    enabled: true, pending: false, recovery_remaining: 10, required: false,
  });

  // Im Klartext steht nichts in der Datenbank.
  const stored = db.prepare('SELECT code_hash FROM user_recovery_codes WHERE user_id = ?').all(user.id);
  assert.equal(stored.length, 10);
  for (const codeText of codes) {
    assert.ok(!stored.some((r) => r.code_hash === codeText), 'Klartext in der Datenbank');
  }
});

test('ein bestaetigtes Geheimnis wird von /setup nicht ueberschrieben', () => {
  const user = seedUser('bestand');
  const { secret } = enableFor(user);

  assert.throws(() => twoFactor.beginSetup(db, user), (err) => err.code === 'already_enabled');

  // Das alte Geheimnis gilt weiter - ein versehentlicher Klick darf den
  // zweiten Faktor eines aktiven Kontos nicht ersetzen.
  const later = NOW + STEP;
  assert.equal(twoFactor.verifySecondFactor(db, user.id, generateCode(secret, later), { nowMs: later }).valid, true);
});

test('eine abgebrochene Einrichtung laesst sich neu beginnen', () => {
  const user = seedUser('nochmal');
  const first = twoFactor.beginSetup(db, user);
  const second = twoFactor.beginSetup(db, user);
  assert.notEqual(first.secret, second.secret);

  // Nur das zweite Geheimnis zaehlt.
  assert.throws(() => twoFactor.confirmSetup(db, user.id, generateCode(first.secret, NOW), { nowMs: NOW }), (err) => err.code === 'invalid_code');
  assert.doesNotThrow(() => twoFactor.confirmSetup(db, user.id, generateCode(second.secret, NOW), { nowMs: NOW }));
});

// --------------------------------------------------------
// Pruefung
// --------------------------------------------------------

test('ein TOTP-Code gilt, ein falscher nicht', () => {
  const user = seedUser('pruef');
  const { secret } = enableFor(user);
  const later = NOW + STEP;

  const good = twoFactor.verifySecondFactor(db, user.id, generateCode(secret, later), { nowMs: later });
  assert.equal(good.valid, true);
  assert.equal(good.method, 'totp');

  assert.equal(twoFactor.verifySecondFactor(db, user.id, '000000', { nowMs: later }).valid, false);
  assert.equal(twoFactor.verifySecondFactor(db, user.id, '', { nowMs: later }).valid, false);
});

test('derselbe TOTP-Code gilt kein zweites Mal', () => {
  const user = seedUser('replay');
  const { secret } = enableFor(user);
  const later = NOW + STEP;
  const code = generateCode(secret, later);

  assert.equal(twoFactor.verifySecondFactor(db, user.id, code, { nowMs: later }).valid, true);
  assert.equal(twoFactor.verifySecondFactor(db, user.id, code, { nowMs: later }).valid, false, 'Replay durchgelassen');
});

test('ein Wiederherstellungscode gilt genau einmal', () => {
  const user = seedUser('rescue');
  const { codes } = enableFor(user);

  const first = twoFactor.verifySecondFactor(db, user.id, codes[0]);
  assert.equal(first.valid, true);
  assert.equal(first.method, 'recovery');
  assert.equal(first.recovery_remaining, 9);

  assert.equal(twoFactor.verifySecondFactor(db, user.id, codes[0]).valid, false, 'zweimal eingeloest');
  assert.equal(twoFactor.verifySecondFactor(db, user.id, codes[1]).valid, true);
  assert.equal(twoFactor.getStatus(db, user.id).recovery_remaining, 8);
});

test('ein Wiederherstellungscode wird auch mit anderer Schreibweise erkannt', () => {
  const user = seedUser('schreib');
  const { codes } = enableFor(user);
  assert.equal(twoFactor.verifySecondFactor(db, user.id, codes[0].toLowerCase()).valid, true);
  assert.equal(twoFactor.verifySecondFactor(db, user.id, codes[1].replace('-', ' ')).valid, true);
  assert.equal(twoFactor.verifySecondFactor(db, user.id, ` ${codes[2]} `).valid, true);
});

test('der Code eines anderen Nutzers gilt nicht', () => {
  const anna = seedUser('anna');
  const bob  = seedUser('bob');
  const a = enableFor(anna);
  enableFor(bob);
  const later = NOW + STEP;

  assert.equal(twoFactor.verifySecondFactor(db, bob.id, generateCode(a.secret, later), { nowMs: later }).valid, false);
  assert.equal(twoFactor.verifySecondFactor(db, bob.id, a.codes[0]).valid, false);
});

test('wer nichts eingerichtet hat, besteht keine Pruefung', () => {
  const user = seedUser('ohne');
  assert.equal(twoFactor.verifySecondFactor(db, user.id, generateCode(generateSecret(), NOW), { nowMs: NOW }).valid, false);
  // Auch ein halb eingerichtetes Konto nicht.
  twoFactor.beginSetup(db, user);
  assert.equal(twoFactor.verifySecondFactor(db, user.id, '123456').valid, false);
});

// --------------------------------------------------------
// Abschalten und Erneuern
// --------------------------------------------------------

test('Abschalten raeumt Geheimnis und Codes weg', () => {
  const user = seedUser('weg');
  enableFor(user);
  twoFactor.disable(db, user.id);

  assert.equal(twoFactor.isEnabled(db, user.id), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_totp WHERE user_id = ?').get(user.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = ?').get(user.id).n, 0);
});

test('neue Wiederherstellungscodes entwerten die alten', () => {
  const user = seedUser('erneuern');
  const { codes: old } = enableFor(user);
  const { recovery_codes: fresh } = twoFactor.regenerateRecoveryCodes(db, user.id);

  assert.equal(fresh.length, 10);
  assert.equal(twoFactor.getStatus(db, user.id).recovery_remaining, 10);
  assert.equal(twoFactor.verifySecondFactor(db, user.id, old[0]).valid, false, 'alter Code gilt noch');
  assert.equal(twoFactor.verifySecondFactor(db, user.id, fresh[0]).valid, true);
});

// #3002 (Uebernahme): neue Wiederherstellungscodes sind ein neuer Weg ins Konto.
// Wer Sitzung und Code erbeutet hat, holte sich sonst still einen frischen Satz.
test('#3002: neue Wiederherstellungscodes stehen im Verlauf, ein falscher Code schreibt nichts', async () => {
  const user = seedAccount('verlauf-codes');
  const session = await signIn(user, freshIp());
  assert.equal(session.status, 200, 'Vorbedingung: angemeldet');
  const { codes } = enableFor(user);
  const rows = () => db.prepare('SELECT kind, actor FROM sign_in_changes WHERE user_id = ? ORDER BY id').all(user.id)
    .map((/** @type {any} */ row) => ({ ...row }));
  const auth = { jar: session.jar, csrf: session.json.csrfToken };
  assert.equal((await call('POST', '/2fa/recovery-codes', { ...auth, body: { code: '000000' } })).status, 400);
  assert.deepEqual(rows(), [], 'ein falscher Code schreibt nichts');
  assert.equal((await call('POST', '/2fa/recovery-codes', { ...auth, body: { code: codes[0] } })).status, 200);
  assert.deepEqual(rows(), [{ kind: 'recovery_codes_regenerated', actor: 'self' }]);
});

test('ohne eingerichteten Faktor gibt es keine neuen Codes', () => {
  const user = seedUser('nichts');
  assert.throws(() => twoFactor.regenerateRecoveryCodes(db, user.id), (err) => err.code === 'not_enabled');
});

test('die Pflicht steht nicht mehr an PUT /preferences', () => {
  // Der erste Anlauf haengte die Pflicht als Feld an `PUT /preferences` und
  // pruefte die Rolle in einem `if`-Zweig im Handler - wie es dort Zeitzone und
  // Sprache tun. `test-settings-admin-gate.js` hat das abgewiesen, zu Recht:
  // eine Berechtigungsregel, die in einem Feld-Zweig wohnt, ist von aussen
  // nicht als solche zu erkennen. Die eigene Route samt Admin-Gate prueft
  // "die Haushaltspflicht setzt nur ein Admin" ueber den echten Router.
  const prefs = readFileSync(new URL('../server/routes/preferences.js', import.meta.url), 'utf8');
  assert.ok(!prefs.includes('require_two_factor'), 'die Pflicht haengt wieder an PUT /preferences');
});

test('die Haushaltspflicht laesst sich setzen und wieder loesen', () => {
  const user = seedUser('pflicht');
  assert.equal(twoFactor.isRequiredForHousehold(db), false);

  twoFactor.setRequiredForHousehold(db, true);
  assert.equal(twoFactor.isRequiredForHousehold(db), true);
  assert.equal(twoFactor.getStatus(db, user.id).required, true);

  twoFactor.setRequiredForHousehold(db, false);
  assert.equal(twoFactor.isRequiredForHousehold(db), false);
});

test('ein geloeschter Nutzer nimmt Geheimnis und Codes mit', () => {
  const user = seedUser('tschuess');
  enableFor(user);
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_totp WHERE user_id = ?').get(user.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id = ?').get(user.id).n, 0);
});

// --------------------------------------------------------
// Ueber den echten Router: Wartezustand, Anmeldewege, Frist, Bremse, Pflicht
// --------------------------------------------------------
//
// Bis #2810 Abschnitt G lasen diese Faelle den Quelltext von server/auth.js
// (welche Zeile `pendingTwoFactor` setzt, was zwischen zwei Routen-Markern
// steht). Jetzt fahren sie das Verhalten gegen den echten Router mit der
// echten Sitzungs-Middleware: was ein Angreifer mit Passwort, Cookie oder
// geratenen Codes erreicht, nicht wie die Stelle geschrieben ist.

test('Wartezustand: nach dem Passwort ist niemand angemeldet, erst der Code baut die Sitzung neu auf', async () => {
  const user = seedAccount('warten');
  const { codes } = enableFor(user);
  const ip = freshIp();

  const pending = await signIn(user, ip);
  assert.equal(pending.status, 200);
  assert.equal(pending.json.twoFactorRequired, true, 'der Login fragt nicht nach dem zweiten Faktor');
  assert.equal(pending.json.csrfToken, undefined, 'der Wartezustand bekommt keine Anmeldedaten');

  // Der Wartezustand oeffnet keine geschuetzte Route und ist keine Sitzung des Kontos.
  assert.equal(await meStatus(pending.jar), 401, 'der Wartezustand gilt als Anmeldung');
  assert.equal((await call('GET', '/2fa', { jar: pending.jar })).status, 401);
  assert.equal(sessionsOf(user.id), 0, 'der Wartezustand traegt die userId einer Sitzung');

  // Der Code baut die Sitzung NEU auf: neue Sitzungs-ID, die alte taugt nichts mehr
  // (Schutz gegen Session Fixation).
  const verified = await call('POST', '/2fa/verify', { jar: pending.jar, ip, body: { code: codes[0] } });
  assert.equal(verified.status, 200);
  assert.notEqual(verified.jar['yuvomi.sid'], pending.jar['yuvomi.sid'], 'die Sitzung wurde nicht neu aufgebaut');
  assert.equal(await meStatus(verified.jar), 200);
  assert.equal(await meStatus({ 'yuvomi.sid': pending.jar['yuvomi.sid'] }), 401, 'die Sitzungs-ID aus dem Wartezustand gilt weiter');
  assert.equal(sessionsOf(user.id), 1);

  // Ohne Wartezustand gibt es nichts zu pruefen.
  const stray = await call('POST', '/2fa/verify', { body: { code: codes[1] } });
  assert.equal(stray.status, 401);
  assert.equal(stray.json.reason, 'two_factor_no_pending_sign_in');
});

test('JEDER Weg in eine Sitzung prueft den zweiten Faktor - auch SSO', async () => {
  // Die teuerste Luecke dieses Features, und sie stand nicht im Login:
  // `/oidc/callback` rief `setupAuthSession` direkt auf. Wer den zweiten
  // Faktor eingeschaltet hatte und sich per SSO anmeldete, wurde nie gefragt -
  // und die haushaltsweite PFLICHT waere ueber diesen Weg auszuhebeln gewesen.
  const user = seedAccount('sso-2fa', { oidcSub: `sub-${randomUUID()}` });
  const { codes } = enableFor(user);
  const sub = db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(user.id).oidc_sub;
  const ip = freshIp();

  const callback = await ssoSignIn(sub, ip);
  assert.deepEqual(
    { location: callback.location, me: await meStatus(callback.jar), sessions: sessionsOf(user.id) },
    { location: '/login?two_factor=1', me: 401, sessions: 0 },
    'der OIDC-Callback stellt eine Sitzung ohne zweiten Faktor aus',
  );
  const verified = await call('POST', '/2fa/verify', { jar: callback.jar, ip, body: { code: codes[0] } });
  assert.equal(verified.status, 200);
  assert.equal(await meStatus(verified.jar), 200);

  // Der Passwort-Weg desselben Kontos ebenso.
  const password = await signIn(user, freshIp());
  assert.equal(password.json.twoFactorRequired, true);
  assert.equal(await meStatus(password.jar), 401);

  // Gegenprobe: ohne zweiten Faktor meldet derselbe Weg an - sonst bewiese der
  // Fall darueber nur, dass der Callback gar nichts tut.
  const plain = seedAccount('sso-ohne', { oidcSub: `sub-${randomUUID()}` });
  const plainSub = db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(plain.id).oidc_sub;
  const direct = await ssoSignIn(plainSub, freshIp());
  assert.equal(direct.location, '/');
  assert.equal(await meStatus(direct.jar), 200);
});

test('JEDER Aufruf von setupAuthSession steht hinter der Frage nach dem zweiten Faktor', () => {
  // Der Fall darueber haelt die Wege, die es heute gibt. Dieser haelt die
  // Regel fuer einen kuenftigen: ein neuer Anmeldeweg, der die Frage vergisst,
  // ist ueber keine Anfrage zu erreichen, die es heute schon gibt. Deshalb
  // ein Scanner ueber ALLE Quellen der Auth-Schicht (test/helpers/auth-sources.js),
  // kein Ausschnitt aus einer Datei.
  //
  // Die Liste der Ausnahmen ist bewusst EINE: /setup, die Einladung und der
  // Passwort-Reset melden nicht selbst an. Als Ausnahme eingetragen wuerden sie
  // genau dann zur Luecke, wenn jemand ihnen spaeter eine Anmeldung beigibt.
  /** @type {string[]} */
  const callers = [];
  /** @type {string[]} */
  const unguarded = [];
  for (const { path, text } of readAuthSources()) {
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      // Der Aufruf, nicht die Definition - die traegt dieselbe Zeichenfolge.
      if (!line.includes('setupAuthSession(req, res')) return;
      if (/^\s*(export\s+)?function\s/.test(line)) return;

      // Den umgebenden Routen-Block nach oben suchen.
      let start = index;
      while (start > 0 && !/^\s*\w*[rR]outer\.(get|post)\(/.test(lines[start])) start -= 1;
      const header = lines[start];
      callers.push(header.trim().slice(0, 48));

      // Die Verify-Route ist selbst die Pruefung.
      if (header.includes("'/2fa/verify'")) return;
      if (lines.slice(start, index).join('\n').includes('twoFactor.isEnabled')) return;

      unguarded.push(`${path}:${index + 1} (Route ab Zeile ${start + 1}: ${header.trim().slice(0, 60)})`);
    });
  }

  assert.deepEqual(
    unguarded,
    [],
    'Diese Stellen bauen eine Sitzung auf, ohne den zweiten Faktor zu pruefen - '
    + `ueber sie ist die Haushaltspflicht auszuhebeln:\n${unguarded.join('\n')}`,
  );

  // Eine leere Liste ist fuer sich keine Zusicherung: sie waere auch leer,
  // wenn der Suchbegriff nicht mehr passte.
  assert.equal(callers.length, 4, `expected four sign-in call sites, found: ${callers.join(' | ')}`);
  assert.ok(callers.some((c) => c.includes("'/passkeys/login/verify'")), 'passkey sign-in route was not found');
  assert.ok(callers.some((c) => c.includes("'/login'")), 'der Passwort-Login wurde nicht gefunden');
  assert.ok(callers.some((c) => c.includes("'/oidc/callback'")), 'der OIDC-Callback wurde nicht gefunden');
  assert.ok(callers.some((c) => c.includes("'/2fa/verify'")), 'die Verify-Route wurde nicht gefunden');
});

test('der Wartezustand verfaellt nach fuenf Minuten und wird dann verworfen', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const FIVE_MINUTES = 5 * 60 * 1000;

  // Kurz vor Ablauf gilt der Code noch.
  const early = seedAccount('frist-knapp');
  const { codes: earlyCodes } = enableFor(early);
  const earlyIp = freshIp();
  const earlyPending = await signIn(early, earlyIp);
  t.mock.timers.tick(FIVE_MINUTES - 1000);
  assert.equal((await call('POST', '/2fa/verify', { jar: earlyPending.jar, ip: earlyIp, body: { code: earlyCodes[0] } })).status, 200,
    'der Wartezustand verfaellt vor fuenf Minuten');

  // Kurz danach nicht mehr - auch mit einem gueltigen Code -, und er ist weg.
  const late = seedAccount('frist-vorbei');
  const { codes: lateCodes } = enableFor(late);
  const lateIp = freshIp();
  const latePending = await signIn(late, lateIp);
  assert.ok(storedSession(latePending.jar)?.pendingTwoFactor, 'Vorbedingung: der Wartezustand ist gespeichert');
  t.mock.timers.tick(FIVE_MINUTES + 1000);
  const expired = await call('POST', '/2fa/verify', { jar: latePending.jar, ip: lateIp, body: { code: lateCodes[0] } });
  assert.equal(expired.status, 401, 'der Wartezustand hat keine Frist');
  assert.equal(expired.json.reason, 'two_factor_no_pending_sign_in');
  assert.equal(storedSession(latePending.jar)?.pendingTwoFactor, undefined, 'ein abgelaufener Wartezustand bleibt liegen');
  assert.equal(twoFactor.getStatus(db, late.id).recovery_remaining, 10, 'der abgewiesene Versuch hat einen Code verbraucht');
  assert.equal(await meStatus(expired.jar), 401);
});

test('jede 2FA-Route ist gegen Raten gebremst', async () => {
  // Jede Route, die einen Code entgegennimmt, braucht die Bremse. Ein
  // sechsstelliger Code ist ohne sie in Minuten durchprobiert. Erlaubt sind
  // drei Versuche je Minute und Adresse (RATE_LIMIT_MAX_ATTEMPTS oben).
  const LIMITED = { error: 'Zu viele Versuche. Bitte warte kurz.', code: 429 };

  const user = seedAccount('bremse');
  const session = await signIn(user, freshIp());
  assert.equal(session.status, 200, 'Vorbedingung: angemeldet');
  const csrf = session.json.csrfToken;

  /** @type {Array<[string, { jar?: Record<string, string>, csrf?: string }]>} */
  const routes = [
    ['/2fa/verify', {}],
    ['/2fa/enable', { jar: session.jar, csrf }],
    ['/2fa/disable', { jar: session.jar, csrf }],
    ['/2fa/recovery-codes', { jar: session.jar, csrf }],
  ];
  for (const [route, auth] of routes) {
    const ip = freshIp();
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const res = await call('POST', route, { ...auth, ip, body: { code: '000000' } });
      assert.notEqual(res.status, 429, `${route}: Versuch ${attempt} ist schon gebremst`);
    }
    const fourth = await call('POST', route, { ...auth, ip, body: { code: '000000' } });
    assert.deepEqual({ status: fourth.status, json: fourth.json }, { status: 429, json: LIMITED }, `Route ${route} ist ungebremst`);
  }
});

test('die 2FA-Bremse zaehlt auch erfolgreiche Versuche', async () => {
  // Mit einem erbeuteten Passwort ist jeder Versuch ein erfolgreicher Login;
  // zaehlte die Bremse nur Fehlschlaege, liefe sie bei einem Treffer leer.
  const user = seedAccount('bremse-erfolg');
  const { codes } = enableFor(user);
  const verifyIp = freshIp();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const pending = await signIn(user, freshIp());
    const ok = await call('POST', '/2fa/verify', { jar: pending.jar, ip: verifyIp, body: { code: codes[attempt] } });
    assert.equal(ok.status, 200, `Vorbedingung: Versuch ${attempt + 1} gelingt`);
  }
  const pending = await signIn(user, freshIp());
  const fourth = await call('POST', '/2fa/verify', { jar: pending.jar, ip: verifyIp, body: { code: codes[3] } });
  assert.equal(fourth.status, 429, 'erfolgreiche Versuche werden uebersprungen');
});

test('die Haushaltspflicht setzt nur ein Admin, und nur mit CSRF-Token', async () => {
  const admin = seedAccount('pflicht-admin', { role: 'admin' });
  const member = seedAccount('pflicht-mitglied');
  const asAdmin = await signIn(admin, freshIp());
  const asMember = await signIn(member, freshIp());
  assert.equal(twoFactor.isRequiredForHousehold(db), false, 'Vorbedingung: keine Pflicht');

  const byMember = await call('PUT', '/2fa/require', { jar: asMember.jar, csrf: asMember.json.csrfToken, body: { required: true } });
  assert.equal(byMember.status, 403, 'die Pflicht laesst sich ohne Admin-Gate setzen');
  assert.equal(twoFactor.isRequiredForHousehold(db), false);

  const noToken = await call('PUT', '/2fa/require', { jar: asAdmin.jar, body: { required: true } });
  assert.equal(noToken.status, 403, 'die Pflicht laesst sich ohne CSRF-Schutz setzen');
  assert.equal(noToken.json.reason, 'csrf_invalid');
  assert.equal(twoFactor.isRequiredForHousehold(db), false);

  const byAdmin = await call('PUT', '/2fa/require', { jar: asAdmin.jar, csrf: asAdmin.json.csrfToken, body: { required: true } });
  assert.equal(byAdmin.status, 200);
  assert.equal(twoFactor.isRequiredForHousehold(db), true);
  twoFactor.setRequiredForHousehold(db, false);

  // Und das Gate ist Middleware der Route, kein `if`-Zweig im Handler: von
  // aussen als Berechtigungsregel zu erkennen (test-settings-admin-gate.js).
  // Gelesen am Router, den die Fassade liefert, per Funktionsidentitaet.
  const layer = authRouter.stack.find((/** @type {any} */ l) => l.route?.path === '/2fa/require' && l.route.methods.put);
  assert.ok(layer, 'die Route zum Setzen der Pflicht fehlt');
  const handlers = layer.route.stack.map((/** @type {any} */ l) => l.handle);
  assert.ok(handlers.includes(requireAdmin), 'requireAdmin ist keine Middleware der Route');
  assert.ok(handlers.includes(csrfMiddleware), 'csrfMiddleware ist keine Middleware der Route');
});

// --------------------------------------------------------
// The second counter: per account, whatever address a request comes from
// --------------------------------------------------------

const PASSWORD_TRIES = 25;
const CODE_TRIES = 10;
const QUARTER_HOUR = 15 * 60_000;

/** @param {string} username @param {string} [ip] */
const wrongPassword = (username, ip) => call('POST', '/login', { ip, body: { username, password: 'nope-nope-nope' } });

/** Uses up the password attempts of a name, each from an address of its own. @param {string} username */
async function exhaustPassword(username) {
  const statuses = await Promise.all(Array.from({ length: PASSWORD_TRIES }, () => wrongPassword(username)));
  assert.deepEqual([...new Set(statuses.map((r) => r.status))], [401], 'the attempts below the limit are answered as before');
}

/** Lines the server logs as a warning while `fn` runs. @param {import('node:test').TestContext} t @param {() => Promise<unknown>} fn */
async function warnings(t, fn) {
  /** @type {string[]} */
  const lines = [];
  const spies = /** @type {const} */ (['warn', 'log', 'error']).map((level) => t.mock.method(console, level, (/** @type {unknown[]} */ ...args) => { lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); }));
  try { await fn(); } finally { for (const spy of spies) spy.mock.restore(); }
  return lines;
}

test('account limit: the password attempts of one account run out across addresses, an unknown name answers the same, another account stays free', async (t) => {
  const user = seedAccount('limit-pw');
  const other = seedAccount('limit-other');
  const unknown = `nobody-${randomUUID().slice(0, 8)}`;
  await exhaustPassword(user.username);
  await exhaustPassword(unknown);

  /** @param {string} username @param {string} password */
  const raw = (username, password) => fetch(`${base}/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-test-ip': freshIp() }, body: JSON.stringify({ username, password }),
  });
  /** @type {any[]} */
  let blocked = [];
  const lines = await warnings(t, async () => {
    blocked = [await raw(user.username, 'nope-nope-nope'), await raw(user.username, PASSWORD), await raw(unknown, 'nope-nope-nope')];
  });
  assert.deepEqual(blocked.map((r) => r.status), [429, 429, 429], 'a new address opens no new allowance');
  const seen = await Promise.all(blocked.map(async (r) => ({
    body: await r.json(), headers: [...r.headers.keys()].sort(), limit: r.headers.get('ratelimit-limit'), left: r.headers.get('ratelimit-remaining'),
  })));
  assert.deepEqual(seen[0], seen[2], 'a known and an unknown name are answered alike');
  assert.deepEqual(seen[0], seen[1], 'a right password is not told apart while the limit holds');
  assert.deepEqual([seen[0].limit, seen[0].left], ['3', '2'], 'the headers show the counter of the address, not the one of the account');
  const told = lines.filter((line) => line.includes('account limit'));
  assert.equal(told.length, 2, `one warning per name and window, not per request: ${told.join('\n')}`);

  // The name is the key exactly as the lookup reads it.
  assert.equal((await wrongPassword(user.username.toUpperCase())).status, 401);
  assert.equal((await signIn(other)).status, 200, 'another account is not affected');
});

test('account limit: it ends with its window and blocked requests do not prolong it', async (t) => {
  const user = seedAccount('limit-window');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await exhaustPassword(user.username);
  t.mock.timers.tick(QUARTER_HOUR - 1000);
  assert.equal((await signIn(user)).status, 429);
  t.mock.timers.tick(1001);
  assert.equal((await signIn(user)).status, 200);
});

test('account limit: a request the address limiter refuses does not count against the account', async () => {
  const user = seedAccount('limit-address');
  const ip = freshIp();
  const statuses = [];
  for (let i = 0; i < PASSWORD_TRIES + 10; i++) statuses.push((await wrongPassword(user.username, ip)).status);
  assert.equal(statuses.filter((s) => s === 401).length, 3);
  assert.equal((await signIn(user)).status, 200, 'the account itself is free');
  // A request the schema refuses names no account either.
  await call('POST', '/login', { body: { username: user.username } });
});

test('account limit: codes count per account over new sign-ins and recovery codes, and a right password clears only the password counter', async () => {
  const user = seedAccount('limit-code');
  const { codes } = enableFor(user, Date.now() - 10 * 60_000);
  for (let i = 0; i < PASSWORD_TRIES - 5; i++) assert.equal((await wrongPassword(user.username)).status, 401);
  for (let i = 0; i < CODE_TRIES; i++) {
    const step = await signIn(user);
    assert.equal(step.json?.twoFactorRequired, true, 'the right password clears the password counter each time');
    const answer = await call('POST', '/2fa/verify', { jar: step.jar, body: { code: i % 2 ? '000000' : 'AAAA-AAAA' } });
    assert.equal(answer.status, 401);
  }
  for (let i = 0; i < PASSWORD_TRIES - 5; i++) assert.equal((await wrongPassword(user.username)).status, 401);
  const step = await signIn(user);
  assert.equal(step.json?.twoFactorRequired, true);
  const blocked = await call('POST', '/2fa/verify', { jar: step.jar, body: { code: codes[0] } });
  assert.equal(blocked.status, 429, 'neither a new address nor a new sign-in opens a new allowance');
  assert.equal(twoFactor.getStatus(db, user.id).recovery_remaining, codes.length, 'a refused request spends no recovery code');
});

test('account limit: reset mails are counted per name or address, known or not, whatever address asks', async () => {
  const user = seedAccount('limit-reset');
  /** @param {string} identifier */
  const ask = async (identifier) => (await call('POST', '/forgot-password', { body: { identifier } })).status;
  for (const name of [user.username, `nobody-${randomUUID().slice(0, 8)}`]) {
    for (let i = 0; i < 10; i++) assert.equal(await ask(i % 2 ? name : ` ${name.toUpperCase()} `), 200, name);
    assert.equal(await ask(name), 429, name);
  }
  assert.equal(await ask('somebody-else'), 200);
});

test('account limit: a right code clears the code counter', async () => {
  const user = seedAccount('limit-code-ok');
  const { codes } = enableFor(user, Date.now() - 10 * 60_000);
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < CODE_TRIES - 1; i++) {
      const step = await signIn(user);
      assert.equal((await call('POST', '/2fa/verify', { jar: step.jar, body: { code: '000000' } })).status, 401);
    }
    const step = await signIn(user);
    assert.equal((await call('POST', '/2fa/verify', { jar: step.jar, body: { code: codes[round] } })).status, 200, `round ${round}`);
  }
});

test('account limit: signed-in routes that check a password or a code count per account too, apart from the sign-in', async () => {
  const user = seedAccount('limit-inside');
  const session = await signIn(user);
  // `method` belongs to another route; here it must not switch the counter off.
  const change = (/** @type {string} */ current) => call('PATCH', '/me/password', { jar: session.jar, csrf: session.json.csrfToken, body: { current_password: current, new_password: PASSWORD, method: 'passkey' } });
  for (let i = 0; i < PASSWORD_TRIES; i++) assert.equal((await change('nope-nope-nope')).status, 400);
  assert.equal((await change(PASSWORD)).status, 429);
  assert.equal((await signIn(user)).status, 200, 'the sign-in keeps its own counter');

  const coded = seedAccount('limit-inside-code');
  const inside = await signIn(coded);
  const { codes } = enableFor(coded, Date.now() - 10 * 60_000);
  for (let i = 0; i < CODE_TRIES; i++) {
    const path = i % 2 ? '/2fa/disable' : '/2fa/recovery-codes';
    assert.equal((await call('POST', path, { jar: inside.jar, csrf: inside.json.csrfToken, body: { code: '000000' } })).status, 400);
  }
  assert.equal((await call('POST', '/2fa/disable', { jar: inside.jar, csrf: inside.json.csrfToken, body: { code: codes[0] } })).status, 429);
  assert.equal(twoFactor.isEnabled(db, coded.id), true);
});

test('account limit: a newly set password opens the sign-in at once - by reset link, by an admin and by the member', async () => {
  const NEW = 'ein-neues-passwort-456';
  const admin = seedAccount('limit-admin', { role: 'admin' });
  const asAdmin = await signIn(admin);
  const { passwordResetService } = await import('../server/services/password-reset.js');
  /** @type {Record<string, (user: { id: number, username: string }) => Promise<{ status: number }>>} */
  const ways = {
    'reset link': async (user) => call('POST', '/reset-password', { body: { token: passwordResetService.createToken(db, user.id).token, password: NEW } }),
    admin: async (user) => call('PATCH', `/users/${user.id}`, { jar: asAdmin.jar, csrf: asAdmin.json.csrfToken, body: { password: NEW } }),
  };
  for (const [name, set] of Object.entries(ways)) {
    const user = seedAccount('limit-reset');
    await exhaustPassword(user.username);
    assert.equal((await signIn(user)).status, 429, name);
    const done = await set(user);
    assert.equal(done.status, 200, `${name}: ${JSON.stringify(done)}`);
    assert.equal((await call('POST', '/login', { body: { username: user.username, password: NEW } })).status, 200, name);
  }
  const own = seedAccount('limit-own');
  const session = await signIn(own);
  await exhaustPassword(own.username);
  assert.equal((await call('PATCH', '/me/password', { jar: session.jar, csrf: session.json.csrfToken, body: { current_password: PASSWORD, new_password: NEW } })).status, 200);
  assert.equal((await call('POST', '/login', { body: { username: own.username, password: NEW } })).status, 200);
});
