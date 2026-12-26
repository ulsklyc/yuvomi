/**
 * Modul: SSO als einziger Weg hinein (#847)
 * Zweck: Der Schalter `AUTH_ALLOW_PASSWORD_LOGIN`, Konten ohne Passwort und die
 *        Loecher, die beide im Passwort-Reset aufreissen wuerden.
 * Ausfuehren: node test/test-sso-only.js
 *
 * Warum eine eigene Suite und nicht ein Kapitel in test-oidc.js: die Regeln
 * hier gelten fuer die EINGEBAUTE Anmeldung. Dass OIDC ueber ihr Wirksamwerden
 * entscheidet, macht sie nicht zu OIDC-Regeln - test-oidc.js prueft, was der
 * Anbieter darf, diese Datei prueft, was das Formular noch darf.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createAuthApp } from './auth-app.js';
import { DatabaseSync } from 'node:sqlite';
import { createPasswordResetService } from '../server/services/password-reset.js';
import {
  isPasswordLoginEnabled,
  passwordLoginWarning,
  isSsoOnlyAccount,
  OIDC_PASSWORD_SENTINEL,
} from '../server/services/oidc.js';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';

const OIDC_ENV = {
  OIDC_ISSUER: 'https://idp.example/',
  OIDC_CLIENT_ID: 'yuvomi',
  OIDC_CLIENT_SECRET: 'shh',
  OIDC_REDIRECT_URI: 'https://home.example/api/v1/auth/oidc/callback',
};

/**
 * Fuehrt `fn` mit einer gesetzten Umgebung aus und stellt sie danach exakt
 * wieder her - auch die Faelle "war vorher nicht gesetzt". Ein Test, der eine
 * Variable stehen laesst, verschiebt das Ergebnis des naechsten.
 *
 * Gibt `fn` ein Promise zurueck, wird bis dahin gewartet. Ein `finally` allein
 * raeumte sonst auf, sobald das Promise ERZEUGT ist - der eigentliche Aufruf
 * liefe dann schon wieder mit der alten Umgebung und der Test waere gruen,
 * ohne je den Zustand geprueft zu haben, um den es ihm ging.
 */
function withEnv(vars, fn) {
  const before = {};
  for (const [k, v] of Object.entries(vars)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  let result;
  try {
    result = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.then(
      (value) => { restore(); return value; },
      (err) => { restore(); throw err; },
    );
  }
  restore();
  return result;
}

const withOidc = (extra, fn) => withEnv({ ...OIDC_ENV, ...extra }, fn);
const withoutOidc = (extra, fn) => withEnv({
  OIDC_ISSUER: undefined, OIDC_CLIENT_ID: undefined,
  OIDC_CLIENT_SECRET: undefined, OIDC_REDIRECT_URI: undefined, ...extra,
}, fn);

// ─── Der Schalter selbst ─────────────────────────────────────────────────────

test('ohne den Schalter bleibt die Passwort-Anmeldung an', () => {
  withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: undefined }, () => {
    assert.equal(isPasswordLoginEnabled(), true);
  });
});

test('AUTH_ALLOW_PASSWORD_LOGIN=false schaltet sie ab, wenn OIDC konfiguriert ist', () => {
  withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    assert.equal(isPasswordLoginEnabled(), false);
  });
});

test('nur der ausdrueckliche Wert "false" schaltet ab', () => {
  // Ein Sicherheitsschalter, der auf jeden gesetzten Wert reagiert, macht aus
  // einem Tippfehler eine Aussperrung - dieselbe Regel wie OIDC_ALLOW_SIGNUP.
  for (const value of ['true', '1', 'no', 'FALSE', '']) {
    withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: value }, () => {
      assert.equal(isPasswordLoginEnabled(), true, `"${value}" darf nicht abschalten`);
    });
  }
});

test('ohne OIDC wird der Schalter ignoriert, statt alle auszusperren', () => {
  // Das ist die wichtigste Zusicherung der ganzen Datei: griffe er hier, waere
  // eine einzelne Zeile in der .env ein Haushalt ohne Weg in seine eigene App.
  withoutOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    assert.equal(isPasswordLoginEnabled(), true);
  });
});

test('ein unvollstaendig konfiguriertes OIDC zaehlt nicht als konfiguriert', () => {
  // Drei von vier Werten sind kein Anbieter, sondern ein halb fertiger Versuch.
  withOidc({ OIDC_CLIENT_SECRET: undefined, AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    assert.equal(isPasswordLoginEnabled(), true);
  });
});

test('der ignorierte Schalter meldet sich, statt still zu versagen', () => {
  withoutOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    const warning = passwordLoginWarning();
    assert.ok(warning, 'ohne Warnung glaubt der Betreiber, das Formular sei zu');
    assert.match(warning, /AUTH_ALLOW_PASSWORD_LOGIN/);
    assert.match(warning, /OIDC_ISSUER/, 'die Meldung muss sagen, was fehlt');
  });
});

test('wo der Schalter greift oder gar nicht gesetzt ist, warnt nichts', () => {
  withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    assert.equal(passwordLoginWarning(), null);
  });
  withoutOidc({ AUTH_ALLOW_PASSWORD_LOGIN: undefined }, () => {
    assert.equal(passwordLoginWarning(), null);
  });
});

test('ohne ein verknuepftes SSO-Konto bleibt die Anmeldung offen', () => {
  // Der Fall, den das Review fand (#849): eine frische Installation legt ihren
  // ersten Administrator ueber /setup MIT Passwort an. Griffe der Schalter
  // schon davor, waere dieses Konto im selben Moment tot, /setup danach zu und
  // niemand mehr administrativ drin. Konfiguriertes SSO heisst eben noch nicht,
  // dass jemand hindurchkommt.
  withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    assert.equal(isPasswordLoginEnabled({ hasLinkedSsoAccount: false }), true);
    assert.equal(isPasswordLoginEnabled({ hasLinkedSsoAccount: true }), false);
  });
});

test('der Default nimmt eine Verknuepfung an, laesst den Schalter also greifen', () => {
  // Ein vergessener Parameter darf kein stiller Fail-open sein: wer die Frage
  // nicht stellt, bekommt die strengere Antwort.
  withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    assert.equal(isPasswordLoginEnabled(), false);
  });
});

// ─── Der Platzhalter ─────────────────────────────────────────────────────────

test('der Platzhalter erkennt genau sich selbst', () => {
  assert.equal(isSsoOnlyAccount(OIDC_PASSWORD_SENTINEL), true);
  assert.equal(isSsoOnlyAccount('$2b$12$echterhash'), false);
  assert.equal(isSsoOnlyAccount(null), false);
  assert.equal(isSsoOnlyAccount(undefined), false);
  assert.equal(isSsoOnlyAccount(''), false);
});

test('der Platzhalter steht an genau einer Stelle', () => {
  // Eine zweite Schreibweise waere ein Konto mit einem Passwort, das niemand
  // gesetzt hat: `verifyPassword` schlaegt gegen den einen fehl und koennte
  // gegen den anderen zufaellig gelingen.
  assert.equal(OIDC_PASSWORD_SENTINEL, '$oidc$');
});

// ─── Passwort-Reset ──────────────────────────────────────────────────────────

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE users (deactivated_at TEXT, id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL DEFAULT 'x', oidc_sub TEXT, role TEXT NOT NULL DEFAULT 'member');
    CREATE TABLE password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE UNIQUE INDEX idx_password_resets_hash ON password_resets(token_hash);
    CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT,
      family_user_id INTEGER, email TEXT);
    CREATE TABLE split_expense_guest_users (user_id INTEGER PRIMARY KEY);
  `);
  // alice hat ein echtes Passwort, sso hat nur den Platzhalter - beide mit
  // hinterlegter Adresse, damit der Reset an ihnen nicht schon daran scheitert.
  db.prepare("INSERT INTO users (id, username, password_hash) VALUES (1,'alice','$2b$12$fakehash')").run();
  // MIT `oidc_sub` UND als ADMIN: erst ein verknuepfter Administrator macht den
  // Schalter wirksam. Fehlt eines von beidem, faellt er absichtlich offen, weil
  // sonst niemand mehr an die Verwaltung kaeme - und die Tests darunter pruefen
  // genau seine WIRKUNG.
  db.prepare('INSERT INTO users (id, username, password_hash, oidc_sub, role) VALUES (2,?,?,?,?)')
    .run('sso', OIDC_PASSWORD_SENTINEL, 'sub-linked-847', 'admin');
  db.prepare("INSERT INTO contacts (family_user_id, email) VALUES (1, 'alice@test')").run();
  db.prepare("INSERT INTO contacts (family_user_id, email) VALUES (2, 'sso@test')").run();
  // Ein Gast aus den geteilten Ausgaben: externes Konto mit echtem Passwort,
  // das der Schalter nicht mitnehmen darf.
  db.prepare("INSERT INTO users (id, username, password_hash) VALUES (3,'gast','$2b$12$fakehash')").run();
  db.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (3)').run();
  db.prepare("INSERT INTO contacts (family_user_id, email) VALUES (3, 'gast@test')").run();
  return db;
}

async function makeAuthApp(db) {
  const { buildResetRoutes } = await import('../server/auth.js');
  const sent = [];
  const router = express.Router();
  const pending = [];
  buildResetRoutes(router, {
    database: db,
    emailService: { isConfigured: () => true, sendMail: async (_db, m) => { sent.push(m); } },
    resetService: createPasswordResetService(),
    baseUrl: 'https://oikos.test',
    limiter: (_req, _res, next) => next(),
    // Der Versand laeuft nach der Antwort; `drain` wartet auf ihn.
    defer: (fn) => { pending.push(new Promise((r) => setImmediate(() => Promise.resolve(fn()).finally(r)))); },
  });
  const app = await createAuthApp({ routers: [router] });
  app.locals.drain = () => Promise.all(pending.splice(0));
  return { app, sent };
}

async function callJson(app, method, path, body) {
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  server.close();
  await app.locals.drain?.();
  return { status: res.status, json };
}

test('ein Konto ohne Passwort bekommt keinen Reset-Link', async () => {
  // Das Loch, das es vor #847 gab: der Reset kannte den Platzhalter nicht und
  // haette dem SSO-Konto ein echtes, funktionierendes Passwort gegeben - genau
  // die zweite Tuer, die der Platzhalter zuhalten soll. Ausloesen konnte das
  // jeder, der die E-Mail-Adresse kennt.
  const db = makeDb();
  const { app, sent } = await makeAuthApp(db);
  const { status, json } = await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'sso' });
  assert.equal(status, 200, 'die Antwort bleibt generisch');
  assert.equal(json.data.ok, true);
  assert.equal(sent.length, 0, 'es darf keine Mail rausgehen');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM password_resets').get().c, 0,
    'und erst recht kein Token entstehen');
});

test('das Konto mit Passwort bekommt seinen Reset-Link weiterhin', async () => {
  // Gegenprobe: ohne sie belegt der Test darueber nur, dass irgendetwas kaputt
  // ist.
  const db = makeDb();
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'alice@test');
});

test('auch ueber die E-Mail-Adresse fuehrt kein Weg zum Reset eines SSO-Kontos', async () => {
  // `resolveUser` findet ein Konto auf zwei Wegen; ein Riegel, der nur an einem
  // haengt, ist kein Riegel.
  const db = makeDb();
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'sso@test' });
  assert.equal(sent.length, 0);
});

test('mit abgeschalteter Passwort-Anmeldung geht ueberhaupt keine Reset-Mail raus', async () => {
  const db = makeDb();
  const { app, sent } = await makeAuthApp(db);
  await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
    const { status, json } = await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
    assert.equal(status, 200, 'die Antwort bleibt generisch - der Zustand ist nicht abfragbar');
    assert.equal(json.data.ok, true);
    assert.equal(sent.length, 0);
  });
});

test('ein bereits ausgestellter Token laeuft ins Leere, wenn das Konto auf SSO wechselt', async () => {
  // Der Token entsteht, WAEHREND das Konto noch ein Passwort hat. Zwischen
  // Ausstellen und Einloesen liegt bis zu einer Stunde - genug Zeit fuer einen
  // Admin, das Konto umzustellen. Diese Entscheidung darf ein alter Token nicht
  // ueberholen.
  const db = makeDb();
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  const token = sent[0].html.match(/token=([a-f0-9]+)/)[1];

  db.prepare('UPDATE users SET password_hash = ? WHERE id = 1').run(OIDC_PASSWORD_SENTINEL);

  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' });
  assert.equal(status, 400, 'derselbe Grund wie ein ungueltiger Token, damit der Unterschied nichts verraet');
  assert.equal(db.prepare('SELECT password_hash FROM users WHERE id = 1').get().password_hash,
    OIDC_PASSWORD_SENTINEL, 'der Platzhalter muss stehen bleiben');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM password_resets').get().c, 0,
    'der Token wird verbraucht, nicht liegengelassen');
});

test('ein ausgestellter Token laeuft ins Leere, wenn die Passwort-Anmeldung abgeschaltet wird', async () => {
  const db = makeDb();
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  const token = sent[0].html.match(/token=([a-f0-9]+)/)[1];
  const before = db.prepare('SELECT password_hash FROM users WHERE id = 1').get().password_hash;

  await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
    const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' });
    assert.equal(status, 400);
  });
  assert.equal(db.prepare('SELECT password_hash FROM users WHERE id = 1').get().password_hash, before,
    'das bestehende Passwort bleibt unangetastet');
});

test('ein Gast aus den geteilten Ausgaben behaelt seinen Reset', async () => {
  // Der Schalter gilt dem HAUSHALT. Ein Split-Gast ist eine externe Person, die
  // ein Admin mit vergebenem Passwort anlegt und die im Identitaetsanbieter des
  // Haushalts nichts zu suchen hat - ein globaler Riegel haette diese Konten
  // stumm unbrauchbar gemacht, samt der bereits bestehenden (Review zu #849).
  const db = makeDb();
  const { app, sent } = await makeAuthApp(db);
  await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
    await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'gast' });
  });
  assert.equal(sent.length, 1, 'der Gast muss seinen Link bekommen');
  assert.equal(sent[0].to, 'gast@test');
});

test('das Haushaltsmitglied bekommt im selben Zustand keinen', async () => {
  // Gegenprobe zum Test darueber - ohne sie belegt er nur, dass irgendetwas
  // durchgeht.
  const db = makeDb();
  const { app, sent } = await makeAuthApp(db);
  await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
    await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  });
  assert.equal(sent.length, 0);
});

test('auch der zweite Fail-open-Zustand meldet sich beim Start', () => {
  // Er ist der ERWARTETE Zustand einer frischen Installation, sieht von aussen
  // aber aus wie der eingeschaltete Riegel. Ohne Hinweis haelt der Betreiber
  // das Formular fuer zu, waehrend es offen steht.
  withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    const warning = passwordLoginWarning({ hasLinkedSsoAccount: false });
    assert.ok(warning, 'ohne Warnung ist der Zustand von aussen nicht erkennbar');
    // Der Text muss dieselbe Bedingung nennen wie die Abfrage in auth.js und
    // index.js: ein verknuepftes Mitglied ohne Adminrolle schliesst nichts.
    assert.match(warning, /no administrator account is linked/);
    assert.equal(passwordLoginWarning({ hasLinkedSsoAccount: true }), null,
      'greift der Riegel wirklich, gibt es nichts zu melden');
  });
});

// ─── Die Regeln am laufenden Router ──────────────────────────────────────────
//
// Bis #2810 Abschnitt G lasen diese Faelle den Quelltext von server/auth.js
// (welche Bedingung in welcher Funktion steht, welcher Satz in der Datei
// vorkommt). Jetzt fahren sie das Verhalten: die exportierten Funktionen mit
// einer eigenen Datenbank, und die Routen ueber den echten Router mit der
// echten Sitzungs-Middleware. Angemeldet wird ueber einen Stellvertreter, der
// `userId` und CSRF-Token in die echte Sitzung schreibt (wie test-invites.js);
// jeder Fall bekommt einen frischen, voll migrierten Haushalt, damit ein
// verknuepfter Admin aus einem Fall den Riegel des naechsten nicht schliesst.

import { readFileSync } from 'node:fs';
// @ts-expect-error better-sqlite3-multiple-ciphers ships no type declarations (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';
import rateLimit from 'express-rate-limit';
import { buildMigratedDatabase } from './helpers/migrated-database.js';

const authModule = await import('../server/auth.js');
const dbmod = await import('../server/db.js');
const { hashPassword } = await import('../server/utils/password.js');

const CSRF = 'c'.repeat(64);
const PASSWORD = 'richtiges-passwort-123';
const PASSWORD_HASH = await hashPassword(PASSWORD);

const routerApp = await createAuthApp({
  session: authModule.sessionMiddleware,
  auth: (req, _res, next) => {
    // Eine eigene Adresse je Anfrage: Anmelde- und Einladungsbremse zaehlen
    // je Adresse, und ein Fall soll keine Versuche eines anderen mitzaehlen.
    Object.defineProperty(req, 'ip', { value: req.get('x-test-ip'), configurable: true });
    const actor = req.get('x-test-actor');
    if (actor) {
      // Wie setupAuthSession: userId, Rolle und CSRF-Token in der echten Sitzung.
      req.session.userId = Number(actor);
      req.session.role = dbmod.get().prepare('SELECT role FROM users WHERE id = ?').get(Number(actor))?.role;
      req.session.csrfToken = CSRF;
    }
    next();
  },
  // server/index.js setzt die allgemeine API-Bremse davor; hier eine grosszuegige.
  before: [['/api/v1', rateLimit({ windowMs: 60_000, limit: 100_000, standardHeaders: false, legacyHeaders: false })]],
  routers: [authModule.router],
});

let ipCounter = 0;
/**
 * Eine Anfrage an den echten Auth-Router.
 * @param {string} method @param {string} path unter /api/v1/auth
 * @param {{ as?: number, body?: unknown, token?: string }} [options]
 */
async function routerCall(method, path, { as, body, token } = {}) {
  const { createServer } = await import('node:http');
  const server = createServer(routerApp);
  await new Promise((r) => { server.listen(0, '127.0.0.1', () => r(null)); });
  ipCounter += 1;
  /** @type {Record<string, string>} */
  const headers = { 'x-test-ip': `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`, 'x-csrf-token': CSRF };
  if (as !== undefined) headers['x-test-actor'] = String(as);
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  try {
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  } finally {
    server.close();
  }
}

// Einmal migriert, je Fall als Kopie geoeffnet: die Migrationen laufen nicht zwoelfmal.
const householdTemplate = buildMigratedDatabase(Database, dbmod.MIGRATIONS);
householdTemplate.exec('CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expired_at INTEGER NOT NULL)');
const householdImage = householdTemplate.serialize();
householdTemplate.close();

/**
 * Ein frischer, voll migrierter Haushalt fuer die Dauer von `fn`.
 * @template T
 * @param {(database: any) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withHousehold(fn) {
  const database = new Database(householdImage);
  database.pragma('foreign_keys = ON');
  dbmod._setTestDatabase(database);
  try {
    return await fn(database);
  } finally {
    dbmod._resetTestDatabase();
    database.close();
  }
}

/**
 * Legt ein Konto an. `password: false` = nur der SSO-Platzhalter.
 * @param {any} database @param {string} username
 * @param {{ role?: string, sub?: string | null, password?: boolean, email?: string | null }} [options]
 * @returns {number} die id
 */
function account(database, username, { role = 'member', sub = null, password = true, email = null } = {}) {
  const id = Number(database.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, oidc_sub, oidc_provider)
    VALUES (?, ?, ?, '#007AFF', ?, ?, ?)
  `).run(username, username, password ? PASSWORD_HASH : OIDC_PASSWORD_SENTINEL, role, sub, sub ? OIDC_ENV.OIDC_ISSUER : null).lastInsertRowid);
  if (email) database.prepare('INSERT INTO contacts (name, email, family_user_id) VALUES (?, ?, ?)').run(username, email, id);
  return id;
}

const userRow = (/** @type {any} */ database, /** @type {number} */ id) => database.prepare('SELECT * FROM users WHERE id = ?').get(id);

test('erst ein verknuepfter ADMINISTRATOR schliesst den Passwort-Weg', () => {
  // Meldet sich in einem bestehenden Haushalt zuerst ein gewoehnliches Mitglied
  // per SSO an, waere der Riegel sonst sofort zu - und der Admin, dessen Konto
  // mangels eindeutiger verifizierter Adresse nie verknuepft wurde, kaeme nach
  // Ablauf seiner Sitzung nicht mehr an seine eigene Verwaltung (Review zu
  // #849). Gefragt wird die Funktion in server/auth.js, die Anmelderoute,
  // Reset und Einladung fragen.
  const db = makeDb();
  withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
    assert.equal(authModule.isPasswordLoginEnabled(db), false, 'Vorbedingung: ein verknuepfter Admin schliesst');
    db.prepare("UPDATE users SET role = 'member' WHERE id = 2").run();
    assert.equal(authModule.isPasswordLoginEnabled(db), true,
      'die Bedingung fragt nach irgendeinem verknuepften Konto statt nach einem Admin');
    db.prepare("UPDATE users SET role = 'admin', oidc_sub = NULL WHERE id = 2").run();
    assert.equal(authModule.isPasswordLoginEnabled(db), true, 'ein Admin ohne Verknuepfung schliesst nichts');
  });
});

test('der letzte SSO-Administrator kann seine Verknuepfung nicht loesen', async () => {
  // Sonst kippt ein einzelnes Mitglied an seinem eigenen Konto den Zustand des
  // ganzen Haushalts zurueck: null verknuepfte Admins, fail-open, und
  // Anmeldeformular, Anmelderoute und Reset stehen wieder offen - still, ohne
  // Aenderung an der Umgebung und ohne Neustart.
  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'sso-admin', { role: 'admin', sub: 'sub-admin' });
    // Ein verknuepftes MITGLIED zaehlt nicht: es koennte den Riegel nicht wieder aufmachen.
    account(db, 'sso-mitglied', { sub: 'sub-member' });
    withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, () => {
      assert.deepEqual(authModule.unlinkOidcAccount(db, admin), { ok: false, reason: 'last_sso_admin' },
        'geprueft werden muss, ob ein ANDERER verknuepfter Admin bleibt');
      assert.equal(userRow(db, admin).oidc_sub, 'sub-admin');
      account(db, 'sso-admin-2', { role: 'admin', sub: 'sub-admin-2' });
      assert.deepEqual(authModule.unlinkOidcAccount(db, admin), { ok: true }, 'Gegenprobe: mit einem zweiten verknuepften Admin geht es');
      assert.equal(userRow(db, admin).oidc_sub, null);
    });
  });
});

test('der letzte SSO-Administrator faellt auf keinem der drei Wege weg', async () => {
  // Verknuepfung loesen (der Fall darueber), herabstufen, Konto loeschen - alle
  // drei sind gewoehnliche Verwaltung, und jeder einzelne haette den Riegel des
  // ganzen Haushalts nebenbei aufgemacht (Review zu #849, Runde 5).
  await withHousehold(async (/** @type {any} */ db) => {
    const actor = account(db, 'verwaltung', { role: 'admin' });
    const ssoAdmin = account(db, 'letzter-sso-admin', { role: 'admin', sub: 'sub-last' });
    await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
      const demote = await routerCall('PATCH', `/users/${ssoAdmin}`, { as: actor, body: { system_admin: false } });
      assert.equal(demote.status, 400, JSON.stringify(demote.json));
      assert.equal(demote.json.reason, 'last_sso_admin', 'die Herabstufung oeffnet den Riegel');
      assert.equal(userRow(db, ssoAdmin).role, 'admin');

      const remove = await routerCall('DELETE', `/users/${ssoAdmin}`, { as: actor });
      assert.equal(remove.status, 400, JSON.stringify(remove.json));
      assert.equal(remove.json.reason, 'last_sso_admin', 'das Loeschen oeffnet den Riegel');
      // Die ganze Antwort, Feld fuer Feld und in dieser Reihenfolge (G7: der
      // Fehlerweg der Route wird umgebaut, die Antwort bleibt Byte fuer Byte).
      assert.equal(JSON.stringify(remove.json), JSON.stringify({
        error: 'This is the last administrator linked to SSO. Removing that link would switch password '
          + 'login back on for the whole household. Link another administrator first.',
        code: 400,
        reason: 'last_sso_admin',
      }));
      assert.ok(userRow(db, ssoAdmin), 'das Konto ist weg');
    });
    // Gegenprobe: ohne den Schalter gibt es nichts zu bewahren.
    await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: undefined }, async () => {
      const demote = await routerCall('PATCH', `/users/${ssoAdmin}`, { as: actor, body: { system_admin: false } });
      assert.equal(demote.status, 200, JSON.stringify(demote.json));
    });
  });
});

test('DELETE /users/:id: die Letzter-Admin-Absage ist 400 mit dem festen Satz und reason last_admin', async () => {
  // Erreichbar nur, wenn der Handelnde selbst nicht als verbleibender
  // Administrator zaehlt: hier eine Admin-Zeile, die zugleich Hauspersonal ist
  // und die `householdMemberSql()` deshalb nicht mitzaehlt (die Sitzung setzt
  // der Test selbst, an der Anmeldung kaeme sie nicht vorbei). Der Fall haelt die ganze Antwort
  // fest (G7: der Fehlerweg der Route wird umgebaut, die Antwort bleibt).
  await withHousehold(async (/** @type {any} */ db) => {
    const actor = account(db, 'gast-admin', { role: 'admin' });
    db.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)').run(actor);
    const target = account(db, 'letzter-admin', { role: 'admin' });
    const remove = await routerCall('DELETE', `/users/${target}`, { as: actor });
    assert.equal(remove.status, 400, JSON.stringify(remove.json));
    assert.equal(JSON.stringify(remove.json), JSON.stringify({
      error: 'At least one system admin must remain.', code: 400, reason: 'last_admin',
    }));
    assert.ok(userRow(db, target), 'das Konto ist noch da');
  });
});

test('ein deaktivierter SSO-Administrator haelt den Riegel nicht offen', async () => {
  // Ein deaktiviertes Konto kommt an keiner Anmeldung vorbei. Zaehlte es als
  // "anderer verknuepfter Admin", liesse sich der letzte AKTIVE herabstufen,
  // entknuepfen oder loeschen - und der Riegel fiele, obwohl niemand mehr per
  // SSO in die Verwaltung kommt.
  await withHousehold(async (/** @type {any} */ db) => {
    const actor = account(db, 'verwaltung', { role: 'admin' });
    const ssoAdmin = account(db, 'letzter-aktiver', { role: 'admin', sub: 'sub-active' });
    const former = account(db, 'ehemaliger', { role: 'admin', sub: 'sub-former' });
    db.prepare("UPDATE users SET deactivated_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(former);
    await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
      const demote = await routerCall('PATCH', `/users/${ssoAdmin}`, { as: actor, body: { system_admin: false } });
      assert.equal(demote.status, 400, `der deaktivierte SSO-Admin zaehlt als verbleibender - ${JSON.stringify(demote.json)}`);
      assert.equal(demote.json.reason, 'last_sso_admin');
      const remove = await routerCall('DELETE', `/users/${ssoAdmin}`, { as: actor });
      assert.equal(remove.status, 400, JSON.stringify(remove.json));
      assert.equal(remove.json.reason, 'last_sso_admin');
      assert.equal(userRow(db, ssoAdmin).role, 'admin');
      // Gegenprobe: derselbe zweite Admin, wieder aktiv, gibt den Weg frei.
      db.prepare('UPDATE users SET deactivated_at = NULL WHERE id = ?').run(former);
      const allowed = await routerCall('PATCH', `/users/${ssoAdmin}`, { as: actor, body: { system_admin: false } });
      assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
    });
  });
});

test('ein schon verknuepftes Konto wird ohne Adresse SSO-only', async () => {
  // Erreichbar bleibt ein Konto ohne Passwort, wenn die erste SSO-Anmeldung es
  // findet ODER wenn es schon verknuepft ist: dann findet es sein `sub`, eine
  // Adresse braucht es nicht. Ohne diese Ausnahme verlangte die Verwaltung von
  // einem laengst per SSO angemeldeten Mitglied eine E-Mail-Adresse.
  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'verwaltung', { role: 'admin' });
    const linked = account(db, 'verknuepft-ohne-adresse', { sub: 'sub-linked-no-mail' });
    const unlinked = account(db, 'unverknuepft-ohne-adresse');
    await withOidc({}, async () => {
      const res = await routerCall('PATCH', `/users/${linked}`, { as: admin, body: { sso_only: true } });
      assert.equal(res.status, 200, `ein verknuepftes Konto braucht hier eine Adresse - ${JSON.stringify(res.json)}`);
      assert.equal(userRow(db, linked).password_hash, OIDC_PASSWORD_SENTINEL);
      // Gegenprobe: ohne Verknuepfung bleibt die Adresse Pflicht.
      const refused = await routerCall('PATCH', `/users/${unlinked}`, { as: admin, body: { sso_only: true } });
      assert.equal(refused.status, 400);
      assert.equal(refused.json.reason, 'members_sso_email_required');
    });
  });
});

test('die Anmelderoute selbst haelt den Riegel, nicht nur die Anmeldeseite', async () => {
  // Eine Regel, die nur die Oberflaeche kennt, ist keine Regel, sondern eine
  // Bitte: `curl` auf /login umgeht sie vollstaendig.
  await withHousehold(async (/** @type {any} */ db) => {
    account(db, 'sso-admin', { role: 'admin', sub: 'sub-admin' });
    account(db, 'mitglied');
    const body = { username: 'mitglied', password: PASSWORD };
    await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
      const refused = await routerCall('POST', '/login', { body });
      assert.equal(refused.status, 403, 'POST /login prueft den Schalter nicht');
      assert.equal(refused.json.reason, 'password_login_disabled');
    });
    await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: undefined }, async () => {
      assert.equal((await routerCall('POST', '/login', { body })).status, 200, 'Gegenprobe: ohne Schalter meldet dasselbe Konto an');
    });
  });
});

test('ein Konto ohne Passwort verlangt ausdrueckliche Zustimmung, kein fehlendes Feld', async () => {
  // Waere "kein Passwort mitgeschickt" das Signal, ergaebe ein vergessenes Feld
  // still ein Konto ohne Passwort.
  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'verwaltung', { role: 'admin' });
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const before = count();

    await withoutOidc({}, async () => {
      const res = await routerCall('POST', '/users', { as: admin, body: { username: 'ohne-oidc', display_name: 'X', sso_only: true, email: 'a@example.com' } });
      assert.equal(res.status, 400);
      assert.equal(res.json.error, 'An account without a password requires OIDC to be configured.', 'ohne SSO waere so ein Konto tot');
    });
    await withOidc({}, async () => {
      const both = await routerCall('POST', '/users', { as: admin, body: { username: 'beides', display_name: 'X', sso_only: true, password: PASSWORD, email: 'b@example.com' } });
      assert.equal(both.status, 400);
      assert.equal(both.json.error, 'An account without a password cannot be given a password at the same time.',
        'Passwort und sso_only zugleich muss der Server abweisen statt zu raten');

      const forgotten = await routerCall('POST', '/users', { as: admin, body: { username: 'vergessen', display_name: 'X', email: 'c@example.com' } });
      assert.equal(forgotten.status, 400, 'ein vergessenes Passwortfeld ergibt ein Konto');
    });
    assert.equal(count(), before, 'eine Absage hat ein Konto angelegt');
  });
});

test('der Rueckweg aus SSO-only verlangt ein Passwort', async () => {
  // Sonst bliebe der Platzhalter stehen: das Konto haette weder SSO-Pflicht
  // noch einen Zugang, den jemand kennt.
  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'verwaltung', { role: 'admin' });
    const sso = account(db, 'nur-sso', { password: false, email: 'sso@example.com' });
    await withOidc({}, async () => {
      const bare = await routerCall('PATCH', `/users/${sso}`, { as: admin, body: { sso_only: false } });
      assert.equal(bare.status, 400);
      assert.equal(bare.json.error, 'Turning off SSO-only requires setting a password.');
      assert.equal(userRow(db, sso).password_hash, OIDC_PASSWORD_SENTINEL);

      const withPassword = await routerCall('PATCH', `/users/${sso}`, { as: admin, body: { sso_only: false, password: PASSWORD } });
      assert.equal(withPassword.status, 200, 'Gegenprobe: mit Passwort geht es zurueck');
      assert.notEqual(userRow(db, sso).password_hash, OIDC_PASSWORD_SENTINEL);
    });
  });
});

test('was Anlegen und Aendern zurueckgeben, traegt sso_only mit', async () => {
  // Die Verwaltung uebernimmt die Antwort direkt in ihre Mitgliederliste. Fehlt
  // das Feld, zeigt der Umschalter direkt nach dem Anlegen AUS, obwohl das Konto
  // kein Passwort hat - und die naechste beliebige Aenderung schickt
  // `sso_only: false` mit, das der Server ohne Passwort abweist. Gefunden im
  // Review zu PR #849, nicht von den Tests darueber.
  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'verwaltung', { role: 'admin' });
    await withOidc({}, async () => {
      const created = await routerCall('POST', '/users', { as: admin, body: { username: 'neu-sso', display_name: 'Neu', sso_only: true, email: 'neu@example.com' } });
      assert.equal(created.status, 201, JSON.stringify(created.json));
      assert.equal(created.json.user.sso_only, true, 'POST /users nennt sso_only nicht');

      const changed = await routerCall('PATCH', `/users/${created.json.user.id}`, { as: admin, body: { display_name: 'Umbenannt' } });
      assert.equal(changed.status, 200, JSON.stringify(changed.json));
      assert.equal(changed.json.user.sso_only, true, 'PATCH /users/:id nennt sso_only nicht');

      const withPassword = await routerCall('POST', '/users', { as: admin, body: { username: 'neu-passwort', display_name: 'Neu', password: PASSWORD } });
      assert.equal(withPassword.status, 201);
      assert.equal(withPassword.json.user.sso_only, false);
    });
  });
});

test('kein Weg legt ein Konto an, das seinen Zugang sofort verliert', async () => {
  // Die Einladungsannahme vergibt bei geschlossenem Riegel kein Passwort, und
  // sie prueft ueber DIESELBE Funktion wie das Anlegen durch einen Admin - eine
  // eigene, schwaechere Pruefung an dieser Stelle war genau der Befund aus
  // Runde 5: `invite.email` VORHANDEN genuegt nicht, sie muss dieses eine Konto
  // meinen.
  const { inviteService } = await import('../server/services/invites.js');
  await withHousehold(async (/** @type {any} */ db) => {
    const issuer = account(db, 'sso-admin', { role: 'admin', sub: 'sub-admin' });
    const other = account(db, 'anderes-mitglied', { role: 'admin', email: 'haupt@example.com' });
    const contact = db.prepare('SELECT id FROM contacts WHERE family_user_id = ?').get(other).id;
    db.prepare("INSERT INTO contact_emails (contact_id, value) VALUES (?, 'zweit@example.com')").run(contact);
    const invite = (/** @type {string | null} */ email) => /** @type {any} */ (inviteService).createInvite(db, { email, username: `gast-${++ipCounter}`, displayName: 'Gast', createdBy: issuer });
    const isOpen = (/** @type {number} */ id) => db.prepare('SELECT accepted_at FROM invites WHERE id = ?').get(id).accepted_at === null;

    await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
      const good = invite('neu@example.com');
      const preview = await routerCall('GET', `/invites/preview?token=${good.token}`);
      assert.equal(preview.json.data.password_required, false,
        'die Vorschau sagt der /join-Seite nicht, ob sie nach einem Passwort fragen soll');
      const accepted = await routerCall('POST', '/invites/accept', { body: { token: good.token } });
      assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
      const created = db.prepare('SELECT password_hash FROM users WHERE username = ?').get(accepted.json.data.username);
      assert.equal(created.password_hash, OIDC_PASSWORD_SENTINEL, 'die Einladungsannahme fragt den Schalter nicht');

      for (const [email, why, expected] of [
        [null, 'ohne Adresse', 'An account without a password needs an email address, so the first SSO sign-in can link it. Ask for a new invitation.'],
        ['zweit@example.com', 'mit der Zweitadresse eines Admins', 'This email address already belongs to another member, so SSO could not tell the accounts apart. Ask for a new invitation.'],
      ]) {
        const bad = invite(email);
        const res = await routerCall('POST', '/invites/accept', { body: { token: bad.token } });
        assert.equal(res.status, 400, `eine Einladung ${why} wird angenommen`);
        assert.match(res.json.error, /Ask for a new invitation\.$/, 'die Absage muss sagen, wie es weitergeht');
        // Die ganze Antwort, Feld fuer Feld und in dieser Reihenfolge, ohne `reason` (G7).
        assert.equal(JSON.stringify(res.json), JSON.stringify({ error: expected, code: 400 }), `die Absage ${why}`);
        assert.ok(isOpen(bad.id), `die Einladung ${why} ist verbraucht`);
      }
    });
    await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: undefined }, async () => {
      const open = invite('offen@example.com');
      assert.equal((await routerCall('GET', `/invites/preview?token=${open.token}`)).json.data.password_required, true,
        'Gegenprobe: ohne Riegel fragt die Seite nach einem Passwort');
    });
  });
});

test('ein Konto ohne Passwort muss erreichbar bleiben', async () => {
  // Ohne `oidc_sub` und ohne E-Mail findet die erste SSO-Anmeldung dieses Konto
  // nie: ein gleicher Benutzername verknuepft bewusst NICHT. Und zwei Konten
  // mit derselben Adresse verknuepft der Server bewusst gar nicht.
  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'verwaltung', { role: 'admin' });
    account(db, 'vorhanden', { email: 'vorhanden@example.com' });
    await withOidc({}, async () => {
      const noEmail = await routerCall('POST', '/users', { as: admin, body: { username: 'ohne-adresse', display_name: 'X', sso_only: true } });
      assert.equal(noEmail.status, 400);
      assert.equal(noEmail.json.reason, 'members_sso_email_required');
      const taken = await routerCall('POST', '/users', { as: admin, body: { username: 'doppelt', display_name: 'X', sso_only: true, email: 'vorhanden@example.com' } });
      assert.equal(taken.status, 400);
      assert.equal(taken.json.reason, 'members_sso_email_ambiguous');
    });
  });
});

test('nur ein echter Wechsel schreibt den Platzhalter und meldet ab', async () => {
  // Die Verwaltung schickt den Umschalter bei JEDER Speicherung mit. Ohne diese
  // Bedingung meldete das Aendern eines Namens ein laengst SSO-gefuehrtes
  // Mitglied auf allen Geraeten ab.
  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'verwaltung', { role: 'admin' });
    const sso = account(db, 'laengst-sso', { password: false, email: 'laengst@example.com' });
    const switching = account(db, 'wechselt', { email: 'wechselt@example.com' });
    const signedIn = (/** @type {number} */ userId) => {
      db.prepare('INSERT INTO sessions (sid, sess, expired_at) VALUES (?, ?, ?)')
        .run(`sid-${userId}`, JSON.stringify({ cookie: {}, userId }), Number.MAX_SAFE_INTEGER);
    };
    const hasSession = (/** @type {number} */ userId) => !!db.prepare('SELECT 1 FROM sessions WHERE sid = ?').get(`sid-${userId}`);
    signedIn(sso);
    signedIn(switching);
    await withOidc({}, async () => {
      const rename = await routerCall('PATCH', `/users/${sso}`, { as: admin, body: { display_name: 'Neuer Name', sso_only: true } });
      assert.equal(rename.status, 200, JSON.stringify(rename.json));
      assert.ok(hasSession(sso), 'das Umbenennen eines SSO-Kontos meldet es ab');

      const toSso = await routerCall('PATCH', `/users/${switching}`, { as: admin, body: { sso_only: true } });
      assert.equal(toSso.status, 200, JSON.stringify(toSso.json));
      assert.equal(userRow(db, switching).password_hash, OIDC_PASSWORD_SENTINEL);
      assert.ok(!hasSession(switching), 'Gegenprobe: der echte Wechsel meldet ab');
    });
  });
});

test('die Sichtbarkeit von sso_only haengt am geltenden Zugang, nicht an der Session', async () => {
  // `requireAuth` bedient Session UND API-Token und legt die geltende Rolle in
  // `req.authRole` ab. Ein Admin-Token hat gar keine Session und verloere das
  // Feld; ein Mitglieds-Token neben einem Admin-Cookie bekaeme es zu Unrecht.
  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'verwaltung', { role: 'admin' });
    const member = account(db, 'mitglied');
    account(db, 'nur-sso', { password: false, email: 'sso@example.com' });
    const issue = async (/** @type {Record<string, unknown>} */ body) => {
      const res = await routerCall('POST', '/api-tokens', { as: admin, body: { name: `t-${++ipCounter}`, ...body } });
      assert.equal(res.status, 201, JSON.stringify(res.json));
      return res.json.token;
    };
    const adminToken = await issue({});
    const memberToken = await issue({ subject_user_id: member });
    const carriesFlag = (/** @type {{ status: number, json: any }} */ res) => {
      assert.equal(res.status, 200, JSON.stringify(res.json));
      return res.json.data.every((/** @type {object} */ row) => 'sso_only' in row);
    };
    const noneCarry = (/** @type {{ json: any }} */ res) => res.json.data.every((/** @type {object} */ row) => !('sso_only' in row));

    const byAdminToken = await routerCall('GET', '/users', { token: adminToken });
    assert.ok(carriesFlag(byAdminToken), 'ein Admin-Token ohne Session verliert das Feld');
    assert.equal(byAdminToken.json.data.find((/** @type {any} */ row) => row.username === 'nur-sso').sso_only, true);

    assert.ok(noneCarry(await routerCall('GET', '/users', { as: member })), 'ein Mitglied sieht den Anmeldeweg fremder Konten');
    assert.ok(noneCarry(await routerCall('GET', '/users', { as: admin, token: memberToken })),
      'ein Mitglieds-Token neben einem Admin-Cookie bekommt das Feld - die Session ist hier die falsche Quelle');
  });
});

test('die Doppelpruefung der Adresse folgt exakt dem Linker', async () => {
  // Eine engere Pruefung waere schlimmer als keine: sie gaebe gruenes Licht fuer
  // genau die Faelle, an denen der Linker spaeter scheitert - andere
  // Schreibweise, oder dieselbe Adresse als ZWEITadresse eines Admins. (Bei
  // Mitgliedern zaehlt eine weitere Adresse nicht.) Eine weitere waere eine Absage ohne Grund: Gaeste und schon
  // verknuepfte Konten verknuepft der Linker nie. Beide fragen seit
  // GHSA-6pmj-w42g-g6qv `ssoLinkCandidates`. Geprueft wird die Gleichheit am
  // Verhalten: fuer jede Adresse sagt das Anlegen genau dann nein, wenn die
  // erste SSO-Anmeldung mit ihr ein bestehendes Konto findet.
  const fixtures = (/** @type {any} */ db) => {
    const member = account(db, 'unverknuepft', { email: 'Alpha@Example.com' });
    const contact = db.prepare('SELECT id FROM contacts WHERE family_user_id = ?').get(member).id;
    db.prepare("INSERT INTO contact_emails (contact_id, value) VALUES (?, 'zweit@example.com')").run(contact);
    const lead = account(db, 'zweiter-admin', { role: 'admin', email: 'lead@example.com' });
    db.prepare("INSERT INTO contact_emails (contact_id, value) VALUES ((SELECT id FROM contacts WHERE family_user_id = ?), 'zweit-admin@example.com')").run(lead);
    const guest = account(db, 'gast', { email: 'gast@example.com' });
    db.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (?)').run(guest);
    account(db, 'verknuepft', { sub: 'sub-linked', email: 'verknuepft@example.com' });
  };
  const cases = [
    [' alpha@example.COM ', true, 'andere Schreibweise und Leerraum'],
    ['zweit@example.com', false, 'Zweitadresse eines Mitglieds'],
    ['zweit-admin@example.com', true, 'Zweitadresse eines Admins'],
    ['gast@example.com', false, 'Adresse eines Gasts'],
    ['verknuepft@example.com', false, 'Adresse eines verknuepften Kontos'],
  ];

  await withHousehold(async (/** @type {any} */ db) => {
    const admin = account(db, 'verwaltung', { role: 'admin' });
    fixtures(db);
    let n = 0;
    await withOidc({}, async () => {
      for (const [email, clash, why] of cases) {
        const res = await routerCall('POST', '/users', { as: admin, body: { username: `sso-${++n}`, display_name: 'X', sso_only: true, email } });
        if (clash) {
          assert.equal(res.status, 400, `${why}: die Clash-Pruefung ist enger als der Linker`);
          assert.equal(res.json.reason, 'members_sso_email_ambiguous');
        } else {
          assert.equal(res.status, 201, `${why}: die Clash-Pruefung ist weiter als der Linker - ${JSON.stringify(res.json)}`);
        }
      }
    });
  });

  // Die Gegenseite: dieselben Adressen an der ersten SSO-Anmeldung, je in einem
  // eigenen Haushalt, weil der Linker anlegt oder verknuepft.
  for (const [email, clash, why] of cases) {
    await withHousehold(async (/** @type {any} */ db) => {
      fixtures(db);
      const before = new Set(db.prepare('SELECT id FROM users').all().map((/** @type {{ id: number }} */ row) => row.id));
      await withOidc({ OIDC_ALLOW_SIGNUP: undefined }, () => {
        /** @type {any} */
        const result = authModule.findOrCreateOidcUser(db, { sub: `sub-${why}`, email: String(email), email_verified: true });
        const foundExisting = Boolean(result?.refused) || before.has(result?.id);
        assert.equal(foundExisting, clash, `${why}: der Linker sieht die Adresse anders als die Clash-Pruefung`);
      });
    });
  }
});

test('der Reset wird nicht beworben, wenn es kein Passwort mehr gibt', () => {
  // Sind ALLE Konten per Umschalter auf SSO gestellt, ist der Link eine
  // Sackgasse - auch wenn SMTP und BASE_URL stehen.
  //
  // Geprueft wird die ZUWEISUNG, nicht das Vorkommen: die erste Fassung dieses
  // Guards suchte nur nach `hasResettable` irgendwo in der Datei und blieb
  // gruen, als die Gegenprobe den Term aus der Bedingung nahm - die Definition
  // stand ja noch da. Ein Guard ueber eine Zeile deckt eine Zeile ab, keine
  // Regel.
  const index = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  // Die BERECHNUNG, nicht die Initialisierung: `let passwordResetEnabled = false`
  // steht davor und haette den Guard mit dem Wert `false` zufriedengestellt.
  const start = index.indexOf('passwordResetEnabled = isPasswordLoginEnabled');
  assert.ok(start > 0, 'die Berechnung ist nicht mehr auffindbar');
  const expr = index.slice(start, index.indexOf(';', start));
  assert.match(expr, /hasResettable/,
    'die Reset-Faehigkeit haengt nicht davon ab, ob es ueberhaupt ein Passwort gibt');
  // DIE REGEL, NICHT DIE SCHREIBWEISE. Die erste Fassung verlangte woertlich
  // `password_hash != ?` und wurde damit rot, als die Abfrage VERSCHAERFT wurde:
  // seit #1208 traegt auch ein Wandtablett einen Platzhalter (`$display$`) statt
  // eines Hashes, und beide muessen heraus - ein einziges Display liess den
  // Reset-Link in einem reinen SSO-Haushalt sonst wieder erscheinen.
  // Geprueft wird deshalb, dass die Abfrage den Hash gegen die
  // PLATZHALTER-KONSTANTEN haelt, in welcher Form auch immer.
  const hasResettableQuery = index.slice(index.indexOf('const hasResettable'), start);
  assert.match(hasResettableQuery, /password_hash\s+(?:!=\s*\?|NOT IN\s*\()/,
    '/version prueft nicht, ob ueberhaupt ein Konto ein Passwort hat');
  for (const sentinel of ['OIDC_PASSWORD_SENTINEL', 'DISPLAY_PASSWORD_SENTINEL']) {
    assert.match(hasResettableQuery, new RegExp(sentinel),
      `die Abfrage nimmt ${sentinel} nicht aus - ein Konto mit diesem Platzhalter gilt sonst als zuruecksetzbar`);
  }
});

test('die Anmeldeseite behaelt einen Weg fuer Gastkonten', () => {
  // Der Server laesst Gaeste der geteilten Ausgaben ausdruecklich weiter herein.
  // Eine Oberflaeche ohne Formular haette diesen Zugang trotzdem unbrauchbar
  // gemacht - der eigene Fix ohne seine Folge (Review zu #849).
  const login = readFileSync(new URL('../public/pages/login/index.ts', import.meta.url), 'utf8');
  assert.match(login, /show-password-form/,
    'es gibt keinen Weg, das Formular hervorzuholen');
  assert.match(login, /guestPasswordLogin/);
  // Das Formular wird versteckt, nicht weggelassen: sonst haette der Umschalter
  // nichts einzublenden. Seit Phase 4 R4 eine boolesche lit-Bindung.
  assert.match(login, /id="auth-form" novalidate \?hidden=\$\{!passwordLoginEnabled\}/);
});

test('nur die Absage wegen abgeschalteter Anmeldung zeichnet neu', () => {
  // POST /login antwortet auch fuer Konten der Haushaltshilfe mit 403. Ein
  // pauschales Neuzeichnen verschluckte diese dauerhafte Absage und stellte den
  // Nutzer vor dasselbe Formular, ohne ihm je den Grund zu nennen.
  const login = readFileSync(new URL('../public/pages/login/index.ts', import.meta.url), 'utf8');
  // Erkannt am Grund, nicht am englischen Text (#1909).
  assert.match(login, /err\?\.status === 403 && err\.data\?\.reason === 'password_login_disabled'/);
  assert.match(login, /accountCannotSignIn/,
    'die andere 403-Absage braucht eine eigene Meldung, kein "Verbindungsproblem"');
});

test('der neue Schalter erreicht auch ein Unraid-Deployment', () => {
  const xml = readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8');
  assert.match(xml, /Name="AUTH_ALLOW_PASSWORD_LOGIN"/,
    'ohne Eintrag ist die Variable dort aus der Oberflaeche nicht erreichbar');
});

test('die Anmeldeseite fragt beide Wege in EINEM Aufruf ab', () => {
  // Ein zweiter blockierender Aufruf vor dem ersten Paint waere ein zweiter
  // Grund, warum die Anmeldeseite haengt.
  const login = readFileSync(new URL('../public/pages/login/index.ts', import.meta.url), 'utf8');
  assert.match(login, /password_login_enabled/,
    'die Seite liest die Angabe nicht');
  assert.match(login, /!\(ssoEnabled && oidc\?\.password_login_enabled === false\)/,
    'ohne die Kopplung an ssoEnabled kann die Seite ganz ohne Weg hinein enden');
  assert.equal((login.match(/fetch\('\/api\/v1\/auth\/oidc\/config'/g) || []).length, 1);
});

// ─── Der Gast-Weg zeigt sich nur, wo es Gaeste gibt (#962) ───────────────────
//
// Die Ausnahme aus #847 ist richtig und bleibt. Falsch war, sie bedingungslos
// ANZUZEIGEN: ein Haushalt ohne geteilte Ausgaben schaltet
// `AUTH_ALLOW_PASSWORD_LOGIN=false` und sieht weiter einen Passwort-Weg, den
// niemand gehen kann. Der Melder las ihn als Loch im Riegel - zu Recht, denn
// von aussen ist eine unbenutzbare Tuer von einer offenen nicht zu
// unterscheiden.

const { hasSplitExpenseGuests } = await import('../server/auth.js');

test('mit einem Gast in den geteilten Ausgaben lautet die Antwort ja', () => {
  assert.equal(hasSplitExpenseGuests(makeDb()), true);
});

test('ohne einen einzigen Gast lautet sie nein', () => {
  const db = makeDb();
  db.exec('DELETE FROM split_expense_guest_users');
  assert.equal(hasSplitExpenseGuests(db), false);
  // Die Konten selbst bleiben stehen - gefragt ist die GAeSTE-Eigenschaft,
  // nicht die Zahl der Nutzer. Ein Haushalt hat immer welche.
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0);
});

test('ein Schema ohne die Tabelle sperrt niemanden aus, es hat nur keine Gaeste', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE users (deactivated_at TEXT, id INTEGER PRIMARY KEY)');
  assert.equal(hasSplitExpenseGuests(db), false);
});

// Der Endpunkt selbst, nicht sein Quelltext: die Anmeldeseite zeichnet nach
// dieser einen Antwort, also muss sie stimmen und nicht nur so aussehen.
async function configFor(db) {
  const [{ router }, { _setTestDatabase, _resetTestDatabase }] = await Promise.all([
    import('../server/auth.js'),
    import('../server/db.js'),
  ]);
  _setTestDatabase(db);
  try {
    const app = await createAuthApp({ routers: [router] });
    const { json } = await callJson(app, 'GET', '/auth/oidc/config');
    return json;
  } finally {
    _resetTestDatabase();
  }
}

test('bei gesperrtem Passwort-Login und vorhandenem Gast bietet der Server den Gast-Weg an', async () => {
  const db = makeDb();
  await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
    const cfg = await configFor(db);
    assert.equal(cfg.password_login_enabled, false, 'der Riegel muss greifen, sonst prueft der Test nichts');
    assert.equal(cfg.guest_password_login_enabled, true);
  });
});

test('derselbe Haushalt ohne Gaeste bekommt den Weg NICHT angeboten (#962)', async () => {
  const db = makeDb();
  db.exec('DELETE FROM split_expense_guest_users');
  await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'false' }, async () => {
    const cfg = await configFor(db);
    assert.equal(cfg.password_login_enabled, false);
    assert.equal(cfg.guest_password_login_enabled, false);
  });
});

test('steht der Passwort-Login offen, ist die Gast-Frage gegenstandslos', async () => {
  // Sonst verriete der oeffentliche Endpunkt bei JEDER Installation, ob der
  // Haushalt geteilte Ausgaben mit Externen fuehrt - eine Auskunft, die die
  // Anmeldeseite hier gar nicht braucht: das Formular steht ohnehin offen.
  const db = makeDb();
  await withOidc({ AUTH_ALLOW_PASSWORD_LOGIN: 'true' }, async () => {
    const cfg = await configFor(db);
    assert.equal(cfg.password_login_enabled, true);
    assert.equal(cfg.guest_password_login_enabled, false,
      'obwohl es einen Gast gibt - die Antwort haengt an der Anzeigefrage, nicht am Datenbestand');
  });
});

test('die Anmeldeseite zeigt den Gast-Knopf nur unter dieser Antwort', () => {
  // Der Server kann richtig antworten, waehrend die Seite die Antwort nicht
  // liest - genau so stand es vor #962 da.
  const loginSrc = readFileSync(new URL('../public/pages/login/index.ts', import.meta.url), 'utf8');
  const flag = loginSrc.match(/const guestPasswordLoginEnabled = ([^;]+);/);
  assert.ok(flag, 'login.js leitet das Flag nicht aus der Server-Antwort ab');
  assert.match(flag[1], /guest_password_login_enabled/,
    'das Flag muss aus dem Feld des Servers kommen, nicht aus einer zweiten Herleitung');

  // Der Knopf steht INNERHALB der Bedingung: die blosse Anwesenheit beider
  // Namen in der Datei hiesse gar nichts.
  const block = loginSrc.match(/\$\{guestPasswordLoginEnabled \? html`([\s\S]*?)` : nothing\}/);
  assert.ok(block, 'der Gast-Knopf haengt an keiner Bedingung');
  assert.match(block[1], /id="show-password-form"/,
    'die Bedingung umschliesst nicht den Gast-Knopf');
});
