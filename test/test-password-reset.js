/**
 * Modul: Password-Reset-Test
 * Zweck: Token-Lebenszyklus (create/verify/consume/cleanup) + Forgot/Reset-Routen.
 * Ausführen: node test/test-password-reset.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createPasswordResetService } from '../server/services/password-reset.js';
import passkeysMigration from '../server/migrations/0285.ts';
import signInChangesMigration from '../server/migrations/0290.ts';
import oauthMigration from '../server/migrations/0335.ts';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE users (deactivated_at TEXT, id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL DEFAULT 'x',
      calendar_feed_token TEXT, birthday_feed_token TEXT, inventory_deadlines_feed_token TEXT,
      cycle_feed_token TEXT, schedule_feed_token TEXT, waste_feed_token TEXT, meal_feed_token TEXT);
    CREATE TABLE password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE UNIQUE INDEX idx_password_resets_hash ON password_resets(token_hash);
  `);
  db.exec(passkeysMigration.up);
  db.exec(signInChangesMigration.up);
  db.exec(oauthMigration.up);
  db.prepare("INSERT INTO users (id, username) VALUES (1,'alice')").run();
  return db;
}

test('createToken stores only the hash, not the raw token', () => {
  const db = makeDb();
  const svc = createPasswordResetService();
  const { token } = svc.createToken(db, 1);
  const row = db.prepare('SELECT token_hash FROM password_resets WHERE user_id = 1').get();
  assert.ok(token.length >= 40);
  assert.notEqual(row.token_hash, token);
  assert.equal(row.token_hash, crypto.createHash('sha256').update(token).digest('hex'));
});

test('verifyToken returns user id for a valid token, null for unknown', () => {
  const db = makeDb();
  const svc = createPasswordResetService();
  const { token } = svc.createToken(db, 1);
  assert.equal(svc.verifyToken(db, token), 1);
  assert.equal(svc.verifyToken(db, 'nope'), null);
});

test('verifyToken returns null for an expired token', () => {
  const db = makeDb();
  const svc = createPasswordResetService({ now: () => 1000 });
  const { token } = svc.createToken(db, 1); // expires at 1000 + 3600_000
  const svcLater = createPasswordResetService({ now: () => 1000 + 3_600_001 });
  assert.equal(svcLater.verifyToken(db, token), null);
});

test('consumeToken removes the row', () => {
  const db = makeDb();
  const svc = createPasswordResetService();
  const { token } = svc.createToken(db, 1);
  svc.consumeToken(db, token);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM password_resets').get().c, 0);
});

test('createToken invalidates prior tokens for the same user', () => {
  const db = makeDb();
  const svc = createPasswordResetService();
  const first = svc.createToken(db, 1).token;
  svc.createToken(db, 1);
  assert.equal(svc.verifyToken(db, first), null);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM password_resets WHERE user_id = 1').get().c, 1);
});

test('cleanupExpired deletes only stale rows', () => {
  const db = makeDb();
  const svc = createPasswordResetService({ now: () => 1000 });
  svc.createToken(db, 1);
  const later = createPasswordResetService({ now: () => 1000 + 3_600_001 });
  assert.equal(later.cleanupExpired(db), 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM password_resets').get().c, 0);
});

// --- Routes (forgot/reset) ------------------------------------------------
import express from 'express';
import { createAuthApp } from './auth-app.js';
import { verifyPassword } from '../server/utils/password.js';

function makeAuthApp(db, { baseUrl = 'https://oikos.test', sendMail = null } = {}) {
  // Lazy import so the route module reads our injected services.
  return import('../server/auth.js').then(async ({ buildResetRoutes }) => {
    const sent = [];
    const router = express.Router();
    const pending = [];
    buildResetRoutes(router, {
      database: db,
      emailService: { isConfigured: () => true, sendMail: sendMail || (async (_db, m) => { sent.push(m); }) },
      resetService: createPasswordResetService(),
      sendSignInChange: () => {},
      baseUrl,
      limiter: (_req, _res, next) => next(), // bypass rate limiting in tests
      requestLimiter: (_req, _res, next) => next(),
      // Der Versand laeuft nach der Antwort (Antwortzeit ist kein Konto-Orakel);
      // `drain` wartet darauf, damit die Tests danach zaehlen koennen.
      defer: (fn) => { pending.push(new Promise((r) => setImmediate(() => Promise.resolve(fn()).finally(r)))); },
    });
    const app = await createAuthApp({ routers: [router] });
    app.locals.drain = () => Promise.all(pending.splice(0));
    return { app, sent };
  });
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

function seedContactsAndEmail(db) {
  db.exec(`CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_user_id INTEGER, email TEXT);`);
  db.prepare("INSERT INTO contacts (family_user_id, email) VALUES (1, 'alice@test')").run();
}

test('forgot-password returns generic ok for unknown user (no email sent)', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app, sent } = await makeAuthApp(db);
  const { status, json } = await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'ghost' });
  assert.equal(status, 200);
  assert.equal(json.data.ok, true);
  assert.equal(sent.length, 0);
});

test('forgot-password sends a reset link for a known username', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app, sent } = await makeAuthApp(db);
  const { status, json } = await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  assert.equal(status, 200);
  assert.equal(json.data.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'alice@test');
  assert.match(sent[0].html, /https:\/\/oikos\.test\/reset-password\?token=[a-f0-9]+/);
});

test('forgot-password sends no link when no trusted BASE_URL is configured (no host-header fallback)', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app, sent } = await makeAuthApp(db, { baseUrl: '' });
  const { status, json } = await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  assert.equal(status, 200);
  assert.equal(json.data.ok, true);
  assert.equal(sent.length, 0);
});

test('forgot-password runs the rate limiter on every request (counts 200 responses)', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  let calls = 0;
  const { buildResetRoutes } = await import('../server/auth.js');
  const router = express.Router();
  buildResetRoutes(router, {
    database: db,
    emailService: { isConfigured: () => true, sendMail: async () => {} },
    resetService: createPasswordResetService(),
    baseUrl: 'https://oikos.test',
    limiter: (_req, _res, next) => { calls += 1; next(); },
  });
  const app = await createAuthApp({ routers: [router] });
  // Two known-user requests both return 200 — the limiter must still count both.
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  assert.equal(calls, 2);
});

test('forgot-password also resolves a user by email', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice@test' });
  assert.equal(sent.length, 1);
});

test('forgot-password findet eine gespeicherte Adresse mit Leerraum und anderer Schreibweise', async () => {
  // Dieselbe Normalisierung wie die SSO-Verknuepfung: beide Seiten getrimmt
  // und ohne Gross-/Kleinschreibung verglichen.
  const db = makeDb();
  db.exec('CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, family_user_id INTEGER, email TEXT);');
  db.prepare("INSERT INTO contacts (family_user_id, email) VALUES (1, '  Alice@Test ')").run();
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice@test' });
  assert.equal(sent.length, 1, 'die Adresse mit Leerraum findet das Konto');
});

test('forgot-password schickt bei mehrdeutiger Adresse an niemanden und antwortet gleich', async () => {
  // Zwei Konten fuehren nach der Normalisierung dieselbe Adresse. Wie bei der
  // SSO-Verknuepfung zaehlt nur GENAU EIN Treffer - vorher ging der Link per
  // LIMIT 1 an irgendeines der beiden.
  const db = makeDb();
  db.prepare("INSERT INTO users (id, username) VALUES (2,'bob')").run();
  db.exec('CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, family_user_id INTEGER, email TEXT);');
  db.prepare("INSERT INTO contacts (family_user_id, email) VALUES (1, 'shared@test')").run();
  db.prepare("INSERT INTO contacts (family_user_id, email) VALUES (2, 'Shared@Test ')").run();
  const { app, sent } = await makeAuthApp(db);
  const res = await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'shared@test' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { data: { ok: true } }, 'dieselbe Antwort wie bei jedem anderen Ausgang');
  assert.equal(sent.length, 0, 'kein Link an ein beliebiges der beiden Konten');
});

test('forgot-password findet eine Adresse mit Tab, CR oder NBSP', async () => {
  for (const stored of ['\talice@test\r', '\u00a0Alice@Test\u00a0']) {
    const db = makeDb();
    db.exec('CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, family_user_id INTEGER, email TEXT);');
    db.prepare('INSERT INTO contacts (family_user_id, email) VALUES (1, ?)').run(stored);
    const { app, sent } = await makeAuthApp(db);
    await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice@test' });
    assert.equal(sent.length, 1, `gespeichert als ${JSON.stringify(stored)}`);
  }
});

function makeDbWithGuest({ guestEmail, memberEmail }) {
  const db = makeDb();
  db.prepare("INSERT INTO users (id, username) VALUES (2,'gast')").run();
  db.exec(`CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, family_user_id INTEGER, email TEXT);
    CREATE TABLE split_expense_guest_users (user_id INTEGER PRIMARY KEY);`);
  db.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (2)').run();
  if (memberEmail) db.prepare('INSERT INTO contacts (family_user_id, email) VALUES (1, ?)').run(memberEmail);
  db.prepare('INSERT INTO contacts (family_user_id, email) VALUES (2, ?)').run(guestEmail);
  return db;
}

test('forgot-password: ein Gastkonto aus den geteilten Ausgaben macht die Adresse nicht mehrdeutig', async () => {
  // Ein Gast entsteht aus einem beliebigen Kontakt; fuehrt der zufaellig
  // dieselbe Adresse wie ein Mitglied, sperrte er sonst dessen Reset.
  const db = makeDbWithGuest({ memberEmail: 'alice@test', guestEmail: 'Alice@Test' });
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice@test' });
  assert.equal(sent.length, 1, 'das Mitglied bekommt seinen Link');
});

test('forgot-password: ein Gast allein wird ueber seine Adresse weiterhin gefunden', async () => {
  const db = makeDbWithGuest({ guestEmail: 'gast@test' });
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'gast@test' });
  assert.equal(sent.length, 1);
});

test('forgot-password antwortet, bevor der Versand fertig ist, und in jedem Fall gleich', async () => {
  // Wartete die Antwort auf den Mailserver, verriete ihre Dauer, ob es das
  // Konto gibt. Der Versand laeuft deshalb danach im Hintergrund.
  const db = makeDb();
  seedContactsAndEmail(db);
  let release;
  const gate = new Promise((r) => { release = r; });
  const started = [];
  const { app } = await makeAuthApp(db, {
    sendMail: async (_db, m) => { started.push(m); await gate; },
  });
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ask = async (identifier) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/forgot-password`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier }), signal: ctrl.signal,
      });
      return { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
    } catch {
      return 'timeout';
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const known = await ask('alice');
    assert.notEqual(known, 'timeout', 'die Antwort wartete auf den Mailversand');
    const unknown = await ask('niemand');
    assert.deepEqual(unknown, known, 'unbekanntes Konto antwortet genauso');
  } finally {
    release();
    server.closeAllConnections?.();
    server.close();
  }
  await app.locals.drain();
  assert.equal(started.length, 1, 'der Versand lief trotzdem');
});

test('emailMatchKey und forgot-password bleiben linear bei langem Leerraum im Inneren', async () => {
  // Ein Regex wie /^\s+|\s+$/ probiert die rechte Alternative an jeder
  // Position neu und laeuft bei Leerraum im INNEREN quadratisch - auf einem
  // oeffentlichen Pfad ohne Anmeldung. Gemessen: 90 000 Leerzeichen, 26 s.
  const { emailMatchKey } = await import('../server/utils/email-match.js');
  const long = `a${' '.repeat(50_000)}b`;
  let t = performance.now();
  emailMatchKey(long);
  const unitMs = performance.now() - t;
  assert.ok(unitMs < 1000, `emailMatchKey brauchte ${Math.round(unitMs)} ms`);

  const db = makeDb();
  seedContactsAndEmail(db);
  const { app } = await makeAuthApp(db);
  t = performance.now();
  const { status } = await callJson(app, 'POST', '/auth/forgot-password', { identifier: long });
  const routeMs = performance.now() - t;
  assert.equal(status, 200);
  assert.ok(routeMs < 2000, `forgot-password samt Hintergrundarbeit brauchte ${Math.round(routeMs)} ms`);
});

test('forgot-password: zwei schnelle Anfragen fuer dasselbe Konto - die zuletzt zugestellte Mail traegt den gueltigen Link', async () => {
  // Der Versand laeuft im Hintergrund. Kommt die zweite Anfrage, bevor der
  // Mailserver die erste angenommen hat, loescht ihr createToken() den ersten
  // Token - und liefen beide Versande nebeneinander, koennte die ERSTE Mail
  // zuletzt ankommen, mit einem Link, der nicht mehr gilt.
  const db = makeDb();
  seedContactsAndEmail(db);
  const calls = [];
  const delivered = [];
  const { app } = await makeAuthApp(db, {
    sendMail: (_db, m) => new Promise((resolve) => {
      calls.push({ m, release: () => { delivered.push(m); resolve(); } });
    }),
  });
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ask = () => fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/forgot-password`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'alice' }),
  }).then((r) => r.text());
  const settle = () => new Promise((r) => setTimeout(r, 50));
  let released = 0;
  // Gibt die noch haengenden Versande frei, den spaeter begonnenen zuerst -
  // so, wie ein langsamer Mailserver die Reihenfolge umdrehen kann.
  const releaseReversed = () => {
    const open = calls.slice(released);
    released = calls.length;
    for (const c of open.reverse()) c.release();
  };
  try {
    await ask();
    await settle();
    await ask();
    await settle();
    for (let i = 0; i < 4 && released < calls.length; i += 1) {
      releaseReversed();
      await settle();
    }
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
  await app.locals.drain();
  assert.equal(delivered.length, 2, 'beide Anfragen verschicken eine Mail');
  const rows = db.prepare('SELECT token_hash FROM password_resets').all();
  assert.equal(rows.length, 1, 'genau ein Token gilt');
  const lastToken = delivered.at(-1).html.match(/token=([a-f0-9]+)/)[1];
  assert.equal(crypto.createHash('sha256').update(lastToken).digest('hex'), rows[0].token_hash,
    'die zuletzt zugestellte Mail traegt einen Link, der nicht mehr gilt');
});

test('forgot-password: drei schnelle Anfragen ergeben hoechstens zwei Versande, der letzte mit gueltigem Link', async () => {
  // Je Konto laeuft ein Versand und wartet hoechstens einer. Eine dritte
  // Anfrage waehrenddessen faellt weg: der wartende Job erzeugt ohnehin das
  // neueste Token. Ohne Grenze stapelte eine Schleife beliebig viele Jobs.
  const db = makeDb();
  seedContactsAndEmail(db);
  const calls = [];
  const delivered = [];
  const { app } = await makeAuthApp(db, {
    sendMail: (_db, m) => new Promise((resolve) => {
      calls.push({ m, release: () => { delivered.push(m); resolve(); } });
    }),
  });
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ask = () => fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/forgot-password`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: 'alice' }),
  }).then((r) => r.text());
  const settle = () => new Promise((r) => setTimeout(r, 50));
  let released = 0;
  const releaseReversed = () => {
    const open = calls.slice(released);
    released = calls.length;
    for (const c of open.reverse()) c.release();
  };
  try {
    for (let i = 0; i < 3; i += 1) { await ask(); await settle(); }
    for (let i = 0; i < 5 && released < calls.length; i += 1) {
      releaseReversed();
      await settle();
    }
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
  await app.locals.drain();
  assert.ok(delivered.length <= 2, `${delivered.length} Versande statt hoechstens zwei`);
  const rows = db.prepare('SELECT token_hash FROM password_resets').all();
  assert.equal(rows.length, 1, 'genau ein Token gilt');
  const lastToken = delivered.at(-1).html.match(/token=([a-f0-9]+)/)[1];
  assert.equal(crypto.createHash('sha256').update(lastToken).digest('hex'), rows[0].token_hash,
    'der zuletzt verschickte Link gilt nicht');
});

test('reset-password rejects an invalid token', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app } = await makeAuthApp(db);
  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token: 'bad', password: 'longenough' });
  assert.equal(status, 400);
});

test('reset-password rejects a short password', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const svc = createPasswordResetService();
  const { token } = svc.createToken(db, 1);
  const { app } = await makeAuthApp(db);
  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'short' });
  assert.equal(status, 400);
});

test('reset-password updates the hash and consumes the token', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  // Re-issue the token through the same service instance the route uses:
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  const token = sent[0].html.match(/token=([a-f0-9]+)/)[1];
  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' });
  assert.equal(status, 200);
  const hash = db.prepare('SELECT password_hash FROM users WHERE id = 1').get().password_hash;
  assert.deepEqual(await verifyPassword('brandnewpw', hash), { valid: true, needsRehash: false });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM password_resets').get().c, 0);
});

test('a failure saving the reset password rolls back token redemption and passkey revocation', async () => {
  const db = makeDb();
  const options = { now: Date.now };
  const reset = createPasswordResetService(options);
  const token = reset.createToken(db, 1).token;
  db.prepare(`INSERT INTO user_passkeys (user_id, credential_id, public_key, name)
    VALUES (1, 'fixture-credential', X'00', 'Fixture key')`).run();
  db.exec(`CREATE TRIGGER reject_reset_password BEFORE UPDATE OF password_hash ON users
    BEGIN SELECT RAISE(ABORT, 'Password update failed'); END;`);
  const { app } = await makeAuthApp(db);
  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'new-password' });
  assert.equal(status, 500);
  assert.equal(passwordHashOf(db), 'x');
  assert.ok(db.prepare('SELECT 1 FROM user_passkeys WHERE user_id = 1').get());
  assert.equal(reset.verifyToken(db, token), 1);
});

test('reset-password beendet jede Sitzung des Kontos, auch eine abgelaufene Zeile, und nur dessen', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  db.exec('CREATE TABLE sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expired_at INTEGER NOT NULL)');
  const later = Date.now() + 3_600_000;
  const insert = db.prepare('INSERT INTO sessions (sid, sess, expired_at) VALUES (?, ?, ?)');
  insert.run('alice-1', JSON.stringify({ userId: 1 }), later);
  insert.run('alice-2', JSON.stringify({ userId: 1 }), later);
  insert.run('alice-stale', JSON.stringify({ userId: 1 }), Date.now() - 1000);
  insert.run('bob-1', JSON.stringify({ userId: 2 }), later);
  insert.run('broken', 'not json', later);
  const { app, sent } = await makeAuthApp(db);
  await callJson(app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  const token = sent[0].html.match(/token=([a-f0-9]+)/)[1];
  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' });
  assert.equal(status, 200);
  const left = db.prepare('SELECT sid FROM sessions ORDER BY sid').all().map(row => row.sid);
  assert.deepEqual(left, ['bob-1', 'broken']);
});

// The connection of an AI app (#4197) ends with the new password or not at all.
/** @param {any} db @param {number} userId */
function connectionOf(db, userId) {
  return db.prepare("INSERT INTO oauth_connections (user_id, client_id, client_name, redirect_host, scopes, grant_hash) VALUES (?, 'c', 'App', 'app.example.net', '[]', ?)").run(userId, `g${userId}`).lastInsertRowid;
}
/** @param {any} db @param {number | bigint} id */
const endedAt = (db, id) => db.prepare('SELECT revoked_at FROM oauth_connections WHERE id = ?').get(id).revoked_at;

test('reset-password ends the AI connections of the account, also when ending the sessions fails', async (t) => {
  const db = makeDb();
  seedContactsAndEmail(db);
  db.prepare("INSERT INTO users (id, username) VALUES (77, 'other')").run();
  const mine = connectionOf(db, 1);
  const theirs = connectionOf(db, 77);
  // makeDb() has no `sessions`: invalidateUserSessions() throws at its first statement.
  const { app, token } = await issuedToken(db);
  const errors = t.mock.method(console, 'error', () => {});
  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' });
  assert.equal(status, 200);
  assert.ok(endedAt(db, mine), 'the connection is ended');
  assert.match(errors.mock.calls.map((call) => call.arguments.join(' ')).join('\n'), /Ending the sessions after a password reset failed/);
  assert.equal(endedAt(db, theirs), null);
});

test('reset-password: a connection that cannot be ended takes the new password back', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const mine = connectionOf(db, 1);
  db.exec("CREATE TRIGGER no_end BEFORE UPDATE ON oauth_connections BEGIN SELECT RAISE(ABORT, 'no'); END;");
  const { app, token } = await issuedToken(db);
  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' });
  assert.equal(status, 500);
  assert.equal(passwordHashOf(db), 'x');
  assert.equal(endedAt(db, mine), null);
});

// --- Vorabpruefung (Critique R22, D19) ------------------------------------
// Die Seite "Neues Passwort" fragt vor dem Formular, ob der Link noch gilt.
// Die Pruefung darf den Token nicht verbrauchen, haengt am Limiter des Resets
// und gibt fuer jeden toten Link dieselbe Antwort.

async function issuedToken(db) {
  const made = await makeAuthApp(db);
  await callJson(made.app, 'POST', '/auth/forgot-password', { identifier: 'alice' });
  return { ...made, token: made.sent[0].html.match(/token=([a-f0-9]+)/)[1] };
}

test('reset-password/check meldet einen gueltigen Token und verbraucht ihn nicht', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app, token } = await issuedToken(db);
  for (let i = 0; i < 2; i += 1) {
    const { status, json } = await callJson(app, 'POST', '/auth/reset-password/check', { token });
    assert.equal(status, 200);
    assert.deepEqual(json, { data: { valid: true } });
  }
  assert.equal(db.prepare('SELECT COUNT(*) c FROM password_resets').get().c, 1);
  // Der Token taugt danach noch zum Einloesen.
  const { status } = await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' });
  assert.equal(status, 200);
});

test('reset-password/check antwortet fuer unbekannt, abgelaufen, eingeloest und fehlend gleich', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app, token } = await issuedToken(db);
  const answers = [];
  const ask = async (body) => {
    const { status, json } = await callJson(app, 'POST', '/auth/reset-password/check', body);
    answers.push({ status, json });
  };
  await ask({ token: 'f'.repeat(64) });                        // unbekannt
  db.prepare('UPDATE password_resets SET expires_at = 1').run();
  await ask({ token });                                         // abgelaufen
  db.prepare('UPDATE password_resets SET expires_at = ?').run(Date.now() + 3_600_000);
  assert.equal((await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' })).status, 200);
  await ask({ token });                                         // eingeloest
  for (const a of answers) assert.deepEqual(a, { status: 200, json: { data: { valid: false } } });
  // Fehlend und kein Text weist seit #2810 (Gruppe 12a) das Dokument ab, vor jedem
  // Token: 400 mit dem Feld, fuer jeden Aufrufer gleich.
  for (const [body, rule] of [[{}, 'required'], [{ token: 42 }, 'type']]) {
    const { status, json } = await callJson(app, 'POST', '/auth/reset-password/check', body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(json.reason, 'validation');
    assert.deepEqual(json.fields, [{ path: 'body/token', rule }]);
  }
});

test('reset-password/check: ein Konto, das keinen Reset mehr annimmt, gilt als toter Link - der Token bleibt', async () => {
  for (const block of [
    (db) => db.prepare("UPDATE users SET deactivated_at = '2026-01-01T00:00:00Z' WHERE id = 1").run(),
    (db) => db.prepare("UPDATE users SET password_hash = '$oidc$' WHERE id = 1").run(),
  ]) {
    const db = makeDb();
    seedContactsAndEmail(db);
    const { app, token } = await issuedToken(db);
    block(db);
    const { json } = await callJson(app, 'POST', '/auth/reset-password/check', { token });
    assert.deepEqual(json, { data: { valid: false } });
    // Verbraucht wird erst beim Einloesen, das dieselbe Antwort gibt.
    assert.equal(db.prepare('SELECT COUNT(*) c FROM password_resets').get().c, 1);
    assert.equal((await callJson(app, 'POST', '/auth/reset-password', { token, password: 'brandnewpw' })).status, 400);
  }
});

test('reset-password/check zaehlt im selben Limiter wie das Einloesen', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const seen = [];
  const { buildResetRoutes } = await import('../server/auth.js');
  const router = express.Router();
  buildResetRoutes(router, {
    database: db,
    emailService: { isConfigured: () => true, sendMail: async () => {} },
    resetService: createPasswordResetService(),
    baseUrl: 'https://oikos.test',
    limiter: (req, _res, next) => { seen.push(req.path); next(); },
  });
  const app = await createAuthApp({ routers: [router] });
  await callJson(app, 'POST', '/auth/reset-password/check', { token: 'x' });
  await callJson(app, 'POST', '/auth/reset-password', { token: 'x', password: 'longenough' });
  assert.deepEqual(seen, ['/reset-password/check', '/reset-password']);
});

test('reset-password/check: der echte Router haengt die Pruefung an den Reset-Limiter', async () => {
  // Der Test oben reicht seinen Limiter selbst hinein und belegt damit nur,
  // dass die Fabrik ihn nimmt. Hier der echte Router aus server/auth.js: beide
  // Routen zaehlen im selben Standard-Limiter (fuenf Anfragen je Fenster und
  // Adresse). Drei Pruefungen und zwei Reset-Versuche fuellen ihn; danach ist
  // fuer beide Routen Schluss. Eine Route ohne Limiter oder mit einem eigenen
  // gaebe die sechste Anfrage frei.
  const { router } = await import('../server/auth.js');
  const app = await createAuthApp({ routers: [router] });
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise((r) => { server.listen(0, '127.0.0.1', () => r(null)); });
  try {
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const call = (/** @type {string} */ path, /** @type {object} */ body) => fetch(`http://127.0.0.1:${port}/api/v1/auth${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const check = { token: 'x' };
    const reset = { token: 'x', password: 'longenough' };
    for (let i = 0; i < 3; i++) assert.equal((await call('/reset-password/check', check)).status, 200);
    for (let i = 0; i < 2; i++) assert.equal((await call('/reset-password', reset)).status, 400, 'Vorbedingung: ein falscher Token ist eine 400');
    for (const [path, body] of /** @type {Array<[string, object]>} */ ([['/reset-password/check', check], ['/reset-password', reset]])) {
      const res = await call(path, body);
      assert.equal(res.status, 429, `${path} zaehlt nicht im gemeinsamen Reset-Limiter`);
      assert.equal((await res.json()).error, 'Zu viele Anfragen. Bitte warte kurz.', `${path}: der Standard-Limiter der Fabrik`);
    }
  } finally {
    server.close();
  }
});

test('reset-password zaehlt die Mindestlaenge nach NFC, wie das Formular', async () => {
  // Die Seite /reset-password erklaert einen Link bei jeder 400 fuer tot und
  // zaehlt die Laenge deshalb nach NFC (test-auth-pages-ui.js). Zaehlte der
  // Server Code-Einheiten, hiessen sieben zerlegte Akzentbuchstaben (14
  // Einheiten) "lang genug" - die Antwort waere dann der Token, nicht die Laenge.
  const db = makeDb();
  const { app } = await makeAuthApp(db);
  const decomposed = 'e\u0301'.repeat(7);
  assert.equal(decomposed.length, 14);
  const short = await callJson(app, 'POST', '/auth/reset-password', { token: 'x', password: decomposed });
  assert.equal(short.status, 400);
  assert.equal(short.json.error, 'Password must be at least 8 characters long.', 'der Server zaehlt nicht nach NFC');
  const enough = await callJson(app, 'POST', '/auth/reset-password', { token: 'x', password: 'e\u0301'.repeat(8) });
  assert.equal(enough.json.error, 'Invalid or expired token.', 'Gegenprobe: acht Buchstaben nach NFC sind lang genug');
});

// --- Einloesen genau einmal (#2938) ---------------------------------------
// Zwischen Pruefen des Tokens und Schreiben des Passworts liegt das Hashen,
// ein await: ein zweiter Antrag mit demselben Token lief dort dazwischen und
// setzte sein Passwort ebenfalls. `crypto.argon2` wird beim Aufruf vom
// Modulobjekt gelesen (server/utils/password.js); hier haelt der Test jede
// Berechnung an, bis er sie selbst freigibt - ohne Uhr als Taktgeber.

/**
 * Haelt jeden Aufruf von `crypto.argon2` an. `started(n)` loest auf, sobald n
 * Aufrufe warten; `release(i)` rechnet den i-ten zu Ende.
 */
function holdArgon2() {
  const original = crypto.argon2;
  /** @type {any[][]} */
  const held = [];
  /** @type {{ n: number, resolve: () => void }[]} */
  let waiters = [];
  crypto.argon2 = /** @type {any} */ (function holdCall(/** @type {any[]} */ ...args) {
    held.push(args);
    const due = waiters.filter((w) => held.length >= w.n);
    waiters = waiters.filter((w) => held.length < w.n);
    for (const w of due) w.resolve();
  });
  return {
    /** @param {number} n */
    started: (n) => (held.length >= n ? Promise.resolve()
      : new Promise((resolve) => { waiters.push({ n, resolve: () => resolve(undefined) }); })),
    /** @param {number} i */
    release: (i) => /** @type {any} */ (original)(...held[i]),
    restore: () => { crypto.argon2 = original; },
  };
}

/** @param {DatabaseSync} db */
const passwordHashOf = (db) => /** @type {{ password_hash: string }} */ (
  db.prepare('SELECT password_hash FROM users WHERE id = 1').get()).password_hash;
/** @param {DatabaseSync} db */
const resetRows = (db) => /** @type {{ c: number }} */ (
  db.prepare('SELECT COUNT(*) c FROM password_resets').get()).c;

/** @param {import('express').Express} app */
async function listen(app) {
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  /** @param {string} path @param {object} body */
  const post = (path, body) => fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, json: await res.json() }));
  return { post, close: () => server.close() };
}

test('reset-password: zwei Antraege mit demselben Token, die sich im Hashen ueberlappen - nur der erste setzt sein Passwort (#2938)', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app, token } = await issuedToken(db);
  const before = passwordHashOf(db);
  const server = await listen(app);
  const hold = holdArgon2();
  try {
    const a = server.post('/auth/reset-password', { token, password: 'password-of-a' });
    await hold.started(1);
    const b = server.post('/auth/reset-password', { token, password: 'password-of-b' });
    await hold.started(2);
    // Beide haben den Token geprueft und hashen. A schreibt zuerst, dann B.
    hold.release(0);
    const answerA = await a;
    hold.release(1);
    const answerB = await b;
    assert.deepEqual(answerA, { status: 200, json: { data: { ok: true } } });
    // B bekommt dieselbe Antwort wie fuer einen ungueltigen Token.
    assert.deepEqual(answerB, { status: 400, json: { error: 'Invalid or expired token.', code: 400 } });
  } finally {
    hold.restore();
    server.close();
  }
  const hash = passwordHashOf(db);
  assert.notEqual(hash, before);
  assert.equal((await verifyPassword('password-of-a', hash)).valid, true, 'das Passwort von A gilt');
  assert.equal((await verifyPassword('password-of-b', hash)).valid, false, 'B hat nichts geschrieben');
  assert.equal(resetRows(db), 0);
});

test('reset-password: wird das Konto waehrend des Hashens deaktiviert, schreibt das Einloesen nichts (#2938)', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  const { app, token } = await issuedToken(db);
  const before = passwordHashOf(db);
  const server = await listen(app);
  const hold = holdArgon2();
  try {
    const a = server.post('/auth/reset-password', { token, password: 'password-of-a' });
    await hold.started(1);
    db.prepare("UPDATE users SET deactivated_at = '2026-01-01T00:00:00Z' WHERE id = 1").run();
    hold.release(0);
    assert.deepEqual(await a, { status: 400, json: { error: 'Invalid or expired token.', code: 400 } });
  } finally {
    hold.restore();
    server.close();
  }
  assert.equal(passwordHashOf(db), before);
  // Wie beim Ablehnen vor dem Hashen ist der Token danach verbraucht.
  assert.equal(resetRows(db), 0);
});

test('reset-password: laeuft der Token waehrend des Hashens ab, schreibt das Einloesen nichts (#2938)', async () => {
  const db = makeDb();
  seedContactsAndEmail(db);
  // Die Uhr des Reset-Service steht in der Hand des Tests (Naht `now`).
  let clock = 1_000_000;
  const resetService = createPasswordResetService(/** @type {any} */ ({ now: () => clock }));
  const { token, expiresAt } = resetService.createToken(db, 1);
  const { buildResetRoutes } = await import('../server/auth.js');
  const router = express.Router();
  buildResetRoutes(router, /** @type {any} */ ({
    database: db,
    emailService: { isConfigured: () => true, sendMail: async () => {} },
    resetService,
    baseUrl: 'https://oikos.test',
    limiter: (/** @type {any} */ _req, /** @type {any} */ _res, /** @type {() => void} */ next) => next(),
  }));
  const app = await createAuthApp({ routers: [router] });
  const before = passwordHashOf(db);
  const server = await listen(app);
  const hold = holdArgon2();
  try {
    const a = server.post('/auth/reset-password', { token, password: 'password-of-a' });
    await hold.started(1);
    clock = expiresAt; // abgelaufen: expires_at <= now
    hold.release(0);
    assert.deepEqual(await a, { status: 400, json: { error: 'Invalid or expired token.', code: 400 } });
  } finally {
    hold.restore();
    server.close();
  }
  assert.equal(passwordHashOf(db), before);
});
