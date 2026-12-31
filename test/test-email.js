/**
 * Modul: Email-Test
 * Zweck: SMTP-Config-Auflösung (DB + env-Override), Maskierung, Versand, Testmail.
 * Ausführen: node test/test-email.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import net from 'node:net';
import { UI_LOCKING_ENV_KEYS, createEmailService } from '../server/services/email.js';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE sync_config (key TEXT PRIMARY KEY, value TEXT);`);
  return db;
}

function setCfg(db, pairs) {
  const stmt = db.prepare(`INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  for (const [k, v] of Object.entries(pairs)) stmt.run(k, v);
}

// Records createTransport calls + the messages sent through them.
function makeNodemailerMock({ failVerify = false, failSend = false } = {}) {
  const created = [];
  const sent = [];
  return {
    created, sent,
    createTransport(opts) {
      created.push(opts);
      return {
        async verify() { if (failVerify) throw new Error('verify-failed'); return true; },
        async sendMail(msg) {
          if (failSend) throw new Error('send-failed');
          sent.push(msg);
          return { messageId: 'mock-id', accepted: [msg.to] };
        },
      };
    },
  };
}

test('isConfigured is false without host/from, true once both set', () => {
  const db = makeDb();
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  assert.equal(svc.isConfigured(db), false);
  setCfg(db, { email_smtp_host: 'smtp.test', email_from_address: 'a@test' });
  assert.equal(svc.isConfigured(db), true);
});

test('getPublicConfig never leaks the password and reports passwordSet', () => {
  const db = makeDb();
  setCfg(db, {
    email_smtp_host: 'smtp.test', email_smtp_port: '587', email_smtp_secure: 'starttls',
    email_smtp_user: 'u', email_smtp_pass: 'secret', email_from_address: 'a@test', email_from_name: 'A',
  });
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const pub = svc.getPublicConfig(db);
  assert.equal(pub.host, 'smtp.test');
  assert.equal(pub.port, 587);
  assert.equal(pub.secure, 'starttls');
  assert.equal(pub.user, 'u');
  assert.equal(pub.fromAddress, 'a@test');
  assert.equal(pub.passwordSet, true);
  assert.ok(!('pass' in pub), 'password must not be present');
});

test('env override beats DB value', () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'db-host', email_from_address: 'a@test' });
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: { EMAIL_SMTP_HOST: 'env-host' } });
  assert.equal(svc.getPublicConfig(db).host, 'env-host');
});

test('sendMail builds transport with ssl→secure:true and from header', async () => {
  const db = makeDb();
  setCfg(db, {
    email_smtp_host: 'smtp.test', email_smtp_port: '465', email_smtp_secure: 'ssl',
    email_smtp_user: 'u', email_smtp_pass: 'p', email_from_address: 'box@test', email_from_name: 'Yuvomi',
  });
  const nm = makeNodemailerMock();
  const svc = createEmailService({ nodemailer: nm, env: {} });
  await svc.sendMail(db, { to: 'x@test', subject: 'Hi', text: 'body', html: '<p>body</p>' });
  assert.equal(nm.created[0].secure, true);
  assert.equal(nm.created[0].port, 465);
  assert.deepEqual(nm.created[0].auth, { user: 'u', pass: 'p' });
  assert.equal(nm.sent[0].from, '"Yuvomi" <box@test>');
  assert.equal(nm.sent[0].to, 'x@test');
});

test('starttls maps to secure:false + requireTLS:true', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'smtp.test', email_smtp_port: '587', email_smtp_secure: 'starttls', email_from_address: 'a@test' });
  const nm = makeNodemailerMock();
  const svc = createEmailService({ nodemailer: nm, env: {} });
  await svc.sendMail(db, { to: 'x@test', subject: 's', text: 't' });
  assert.equal(nm.created[0].secure, false);
  assert.equal(nm.created[0].requireTLS, true);
});

// #2326: "keine" hiess bisher nur secure:false - nodemailer macht dann aber
// opportunistisch STARTTLS, sobald der Server es anbietet, und scheitert an
// dessen selbstsigniertem Zertifikat. "keine" muss ignoreTLS setzen, egal ob
// der Wert aus der Datenbank (UI) oder aus EMAIL_SMTP_SECURE kommt.
for (const [label, cfg, env] of [
  ['ui', { email_smtp_secure: 'none' }, {}],
  ['env', { email_smtp_secure: 'starttls' }, { EMAIL_SMTP_SECURE: 'none' }],
]) {
  test(`none (${label}) maps to secure:false + ignoreTLS:true, never requireTLS`, async () => {
    const db = makeDb();
    setCfg(db, { email_smtp_host: 'smtp.test', email_smtp_port: '25', email_from_address: 'a@test', ...cfg });
    const nm = makeNodemailerMock();
    const svc = createEmailService({ nodemailer: nm, env });
    await svc.sendTest(db, 'admin@test');
    await svc.sendMail(db, { to: 'x@test', subject: 's', text: 't' });
    assert.equal(nm.created.length, 2);
    for (const opts of nm.created) {
      assert.equal(opts.secure, false);
      assert.equal(opts.ignoreTLS, true);
      assert.equal(opts.requireTLS, undefined);
      assert.equal(opts.port, 25);
    }
  });
}

test('ssl and starttls never set ignoreTLS', async () => {
  for (const secure of ['ssl', 'starttls']) {
    const db = makeDb();
    setCfg(db, { email_smtp_host: 'smtp.test', email_smtp_secure: secure, email_from_address: 'a@test' });
    const nm = makeNodemailerMock();
    const svc = createEmailService({ nodemailer: nm, env: {} });
    await svc.sendMail(db, { to: 'x@test', subject: 's', text: 't' });
    assert.equal(nm.created[0].ignoreTLS, undefined, secure);
  }
});

test('sendMail throws when not configured', async () => {
  const db = makeDb();
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  await assert.rejects(() => svc.sendMail(db, { to: 'x@test', subject: 's', text: 't' }), /not configured/i);
});

test('sendTest verifies then sends to the given address', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'smtp.test', email_smtp_port: '25', email_smtp_secure: 'none', email_from_address: 'a@test' });
  const nm = makeNodemailerMock();
  const svc = createEmailService({ nodemailer: nm, env: {} });
  const res = await svc.sendTest(db, 'admin@test');
  assert.equal(res.ok, true);
  assert.equal(nm.sent[0].to, 'admin@test');
});

test('sendTest reports failure reason without throwing', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'smtp.test', email_smtp_port: '25', email_smtp_secure: 'none', email_from_address: 'a@test' });
  const nm = makeNodemailerMock({ failVerify: true });
  const svc = createEmailService({ nodemailer: nm, env: {} });
  const res = await svc.sendTest(db, 'admin@test');
  assert.equal(res.ok, false);
  // Phase 0, Abschnitt H: das Ergebnis geht so in den Browser - ein fester
  // Satz und der Fall, nie der Text von nodemailer (Host, Antwort des Servers).
  assert.equal(res.error, 'The test email could not be sent.');
  assert.doesNotMatch(JSON.stringify(res), /verify-failed/);
  assert.equal(typeof res.reason, 'string');
});

// --- Routes ---------------------------------------------------------------
import express from 'express';
import { buildRouter as buildEmailRouter } from '../server/routes/email.js';
import { createErrorHandler } from '../server/middleware/error-handler.js';
import { resolveRequestModuleAccess } from '../server/authorize/index.ts';

function makeRouteApp(db, svc, { userEmail = 'admin@test', authRole = 'admin' } = {}) {
  const app = express();
  app.use(express.json());
  // Stub the auth context the global middleware (requireAuth) would normally set.
  app.use((req, _res, next) => {
    Object.assign(req, { authUserId: 1, authRole, authMethod: 'session', authScopes: null });
    // As requireAuth does; the account is neither a guest nor a display.
    req.sessionModuleAccess = resolveRequestModuleAccess(/** @type {any} */ ({ prepare: () => ({ get: () => undefined }) }), req);
    next();
  });
  // At its real prefix, with the central error handler: validateRequest()
  // finds its operation by the mount and hands its 400 on (#2810).
  app.use('/api/v1/email', buildEmailRouter({
    database: db,
    emailService: svc,
    resolveUserEmail: () => userEmail,
  }));
  app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
  return app;
}

async function call(app, method, path, body) {
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  server.close();
  return { status: res.status, json };
}

test('email routes reject non-admin users (gate reads req.authRole)', async () => {
  const db = makeDb();
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const app = makeRouteApp(db, svc, { authRole: 'member' });
  assert.equal((await call(app, 'GET', '/api/v1/email/config')).status, 403);
  assert.equal((await call(app, 'PUT', '/api/v1/email/config', { host: 'x', fromAddress: 'a@b' })).status, 403);
  assert.equal((await call(app, 'POST', '/api/v1/email/test', {})).status, 403);
});

test('GET /config returns masked public config', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'smtp.test', email_from_address: 'a@test', email_smtp_pass: 's' });
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const app = makeRouteApp(db, svc);
  const { status, json } = await call(app, 'GET', '/api/v1/email/config');
  assert.equal(status, 200);
  assert.equal(json.data.host, 'smtp.test');
  assert.equal(json.data.passwordSet, true);
  assert.ok(!('pass' in json.data));
});

test('PUT /config persists fields and keeps existing password when pass omitted', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_pass: 'keepme' });
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const app = makeRouteApp(db, svc);
  const { status } = await call(app, 'PUT', '/api/v1/email/config', {
    host: 'smtp.new', port: 587, secure: 'starttls', user: 'u', fromAddress: 'a@test', fromName: 'A',
  });
  assert.equal(status, 200);
  assert.equal(db.prepare("SELECT value FROM sync_config WHERE key='email_smtp_host'").get().value, 'smtp.new');
  assert.equal(db.prepare("SELECT value FROM sync_config WHERE key='email_smtp_pass'").get().value, 'keepme');
});

test('PUT /config sets a new password when provided', async () => {
  const db = makeDb();
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const app = makeRouteApp(db, svc);
  await call(app, 'PUT', '/api/v1/email/config', { host: 'smtp.test', fromAddress: 'a@test', pass: 'newpass' });
  assert.equal(db.prepare("SELECT value FROM sync_config WHERE key='email_smtp_pass'").get().value, 'newpass');
});

test('PUT /config rejects invalid secure value', async () => {
  const db = makeDb();
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const app = makeRouteApp(db, svc);
  const { status } = await call(app, 'PUT', '/api/v1/email/config', { host: 'smtp.test', fromAddress: 'a@test', secure: 'bogus' });
  assert.equal(status, 400);
});

test('POST /test sends to the admin email and reports ok', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'smtp.test', email_smtp_port: '25', email_smtp_secure: 'none', email_from_address: 'a@test' });
  const nm = makeNodemailerMock();
  const svc = createEmailService({ nodemailer: nm, env: {} });
  const app = makeRouteApp(db, svc, { userEmail: 'admin@test' });
  const { status, json } = await call(app, 'POST', '/api/v1/email/test', {});
  assert.equal(status, 200);
  assert.equal(json.data.ok, true);
  assert.equal(nm.sent[0].to, 'admin@test');
});

test('POST /test returns 400 when no recipient resolvable', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'smtp.test', email_from_address: 'a@test' });
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const app = makeRouteApp(db, svc, { userEmail: null });
  const { status } = await call(app, 'POST', '/api/v1/email/test', {});
  assert.equal(status, 400);
});

// --- env-Vorrang ist sichtbar, nicht nur wahr ------------------------------
//
// `resolve()` liess env schon immer über die Datenbank gewinnen. Die
// Settings-Seite wusste davon nichts: sie zeigte Eingabefelder, speicherte in
// die Datenbank, und der Wert wirkte nie - ohne Hinweis. Bei WEBDAV_BACKUP_*
// und DOCUMENT_STORAGE_WEBDAV_* war dasselbe Verhalten längst sichtbar gelöst.

test('getPublicConfig meldet env-Kontrolle pro Feld, nicht pro Gruppe', () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'db.host', email_smtp_user: 'db-user' });
  const svc = createEmailService({
    nodemailer: makeNodemailerMock(), env: { EMAIL_SMTP_HOST: 'env.host' },
  });
  const pub = svc.getPublicConfig(db);
  assert.equal(pub.envControlled.host, true, 'gesetzte Variable muss als kontrolliert gelten');
  assert.equal(pub.envControlled.user, false, 'ungesetzte Variable darf das Feld nicht sperren');
  assert.equal(pub.host, 'env.host', 'env gewinnt weiterhin über die Datenbank');
  assert.equal(pub.user, 'db-user', 'freie Felder kommen weiter aus der Datenbank');
});

test('eine leere Umgebungsvariable sperrt nichts', () => {
  const db = makeDb();
  const svc = createEmailService({
    nodemailer: makeNodemailerMock(), env: { EMAIL_SMTP_HOST: '   ' },
  });
  assert.equal(svc.getPublicConfig(db).envControlled.host, false);
});

test('jede Umgebungsvariable sperrt genau ihr Feld, und jedes gemeldete Feld hat eine', () => {
  const db = makeDb();
  const lockedBy = (/** @type {Record<string, string>} */ env) => {
    const { envControlled } = createEmailService({ nodemailer: makeNodemailerMock(), env }).getPublicConfig(db);
    return Object.keys(envControlled).filter((field) => envControlled[field]);
  };
  const locks = UI_LOCKING_ENV_KEYS.map((name) => lockedBy({ [name]: '1' }));
  assert.deepEqual(locks.map((fields) => fields.length), UI_LOCKING_ENV_KEYS.map(() => 1), JSON.stringify(locks));
  const reported = Object.keys(createEmailService({ nodemailer: makeNodemailerMock(), env: {} }).getPublicConfig(db).envControlled);
  assert.ok(reported.length >= 6, `nur ${reported.length} Felder gemeldet`);
  assert.deepEqual(locks.flat().sort(), reported.sort(), 'ein Feld ohne Variable oder eine Variable ohne Feld');
});

test('PUT /config schreibt ein env-gesteuertes Feld NICHT in die Datenbank', async () => {
  // Gespeichert wäre der Wert eine Zeitbombe: er würde in dem Moment aktiv, in
  // dem jemand die Umgebungsvariable entfernt.
  const db = makeDb();
  const svc = createEmailService({
    nodemailer: makeNodemailerMock(),
    env: { EMAIL_SMTP_HOST: 'env.host', EMAIL_SMTP_PASS: 'env-pass' },
  });
  const app = makeRouteApp(db, svc);
  const { status } = await call(app, 'PUT', '/api/v1/email/config', {
    host: 'ui.host', user: 'ui-user', pass: 'ui-pass', fromAddress: 'a@test',
  });
  assert.equal(status, 200);
  const row = key => db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value;
  assert.equal(row('email_smtp_host'), undefined, 'gesperrtes Feld darf nicht gespeichert werden');
  assert.equal(row('email_smtp_pass'), undefined, 'gesperrtes Passwort darf nicht gespeichert werden');
  assert.equal(row('email_smtp_user'), 'ui-user', 'freie Felder werden weiterhin gespeichert');
});

test('clearPassword löscht nichts, solange EMAIL_SMTP_PASS gesetzt ist', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_pass: 'db-pass' });
  const svc = createEmailService({
    nodemailer: makeNodemailerMock(), env: { EMAIL_SMTP_PASS: 'env-pass' },
  });
  const app = makeRouteApp(db, svc);
  await call(app, 'PUT', '/api/v1/email/config', { clearPassword: true });
  assert.equal(
    db.prepare('SELECT value FROM sync_config WHERE key = ?').get('email_smtp_pass')?.value,
    'db-pass',
    'ein gesperrtes Feld darf auch nicht geleert werden'
  );
});

test('ein SMTP-Passwort behaelt Leerzeichen am Rand, Host und Co. werden getrimmt', () => {
  // Dieselbe Falle wie bei den WebDAV-Zugangsdaten: getrimmt wird geprueft,
  // zurueckgegeben aber nur dort, wo Trimmen unschaedlich ist. Bei Host und
  // Adressen ist ein versehentliches Leerzeichen der wahrscheinlichere Fall,
  // beim Passwort ist es Teil des Werts.
  const db = { prepare: () => ({ get: () => undefined, run: () => {}, all: () => [] }) };
  const svc = createEmailService({
    env: {
      EMAIL_SMTP_HOST: ' smtp.example.test ',
      EMAIL_SMTP_PASS: ' geheim ',
      EMAIL_FROM_ADDRESS: ' family@example.test ',
    },
  });
  const cfg = svc.getPublicConfig(db);
  assert.equal(cfg.host, 'smtp.example.test', 'der Host wird getrimmt');
  assert.equal(cfg.fromAddress, 'family@example.test', 'die Absenderadresse wird getrimmt');
  // getPublicConfig gibt das Passwort nie heraus; getRawConfig ist die Stelle,
  // die der Versand tatsaechlich benutzt. Kein optionaler Aufruf: ein Guard,
  // der still ueberspringt, wenn die Methode fehlt, bewacht nichts.
  assert.equal(typeof svc.getRawConfig, 'function', 'getRawConfig muss existieren');
  assert.equal(svc.getRawConfig(db).pass, ' geheim ', 'das Passwort muss unveraendert bleiben');
});

// --- Re-Critique 2026-10-17: Ungueltiges wird nicht gespeichert, Fehler als Fall ---

test('PUT /config lehnt Port ausserhalb 1-65535 und einen Absender ohne Adresse ab - nichts wird gespeichert', async () => {
  for (const [body, reason] of [
    [{ port: 99999 }, 'email_port_invalid'],
    [{ port: 0 }, 'email_port_invalid'],
    [{ port: 25.5 }, 'email_port_invalid'],
    [{ port: 'abc' }, 'email_port_invalid'],
    [{ fromAddress: 'keine-mail' }, 'email_from_invalid'],
    [{ fromAddress: 'a@b@c' }, 'email_from_invalid'],
    [{ fromAddress: 'yuvomi @example.org' }, 'email_from_invalid'],
  ]) {
    const db = makeDb();
    const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
    const app = makeRouteApp(db, svc);
    const { status, json } = await call(app, 'PUT', '/api/v1/email/config', { host: 'smtp.test', ...body });
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(json.reason, reason, JSON.stringify(body));
    assert.equal(db.prepare("SELECT value FROM sync_config WHERE key='email_smtp_host'").get(), undefined,
      'auch die gueltigen Felder bleiben ungespeichert: kein halber Stand');
  }
  const db = makeDb();
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const ok = await call(makeRouteApp(db, svc), 'PUT', '/api/v1/email/config', { host: 'smtp.test', port: 465, fromAddress: 'yuvomi@example.org' });
  assert.equal(ok.status, 200);
  const leer = await call(makeRouteApp(db, svc), 'PUT', '/api/v1/email/config', { fromAddress: '' });
  assert.equal(leer.status, 200, 'ein leerer Absender heisst "nicht eingerichtet", kein Fehler');
});

test('sendTest nennt den Grund als Fall, den die Seite uebersetzt', async () => {
  const { smtpFailureReason } = await import('../server/services/email.js');
  assert.equal(smtpFailureReason({ code: 'EAUTH' }), 'auth');
  assert.equal(smtpFailureReason({ code: 'ECONNREFUSED' }), 'connection');
  assert.equal(smtpFailureReason({ code: 'ETIMEDOUT' }), 'connection');
  assert.equal(smtpFailureReason({ code: 'ETLS' }), 'tls');
  assert.equal(smtpFailureReason({ code: 'EENVELOPE' }), 'rejected');
  assert.equal(smtpFailureReason(new Error('x')), 'unknown');
  const db = makeDb();
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  assert.equal((await svc.sendTest(db, 'a@test')).reason, 'not_configured');
});

test('POST /test ohne eigene Adresse nennt den Fall email_no_recipient', async () => {
  const db = makeDb();
  setCfg(db, { email_smtp_host: 'smtp.test', email_from_address: 'a@test' });
  const svc = createEmailService({ nodemailer: makeNodemailerMock(), env: {} });
  const { status, json } = await call(makeRouteApp(db, svc, { userEmail: null }), 'POST', '/api/v1/email/test', {});
  assert.equal(status, 400);
  assert.equal(json.reason, 'email_no_recipient');
});

// --- A server that is reached and then goes silent (#4050) ------------------
// Real nodemailer against a local server that answers until `silent` (or closes
// at `close`). The reply timeout is shortened, the phases are the real ones.

/** @typedef {{ silent?: string, close?: string, pipelining?: boolean }} Behaviour */

/** @param {Behaviour} [behaviour] */
async function fakeSmtp({ silent, close, pipelining = true } = {}) {
  /** @type {Set<net.Socket>} */
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    let buffer = '';
    let inBody = false;
    let quiet = false; // replies come in order: after the first one missing, none follows
    const reply = (/** @type {string} */ at, /** @type {string} */ text) => {
      quiet ||= at === silent;
      if (at === close) socket.end();
      else if (!quiet) socket.write(`${text}\r\n`);
    };
    reply('greeting', '220 fake ready');
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inBody) {
          if (line === '.') { inBody = false; reply('body', '250 queued'); }
          continue;
        }
        const verb = line.split(' ')[0].toUpperCase();
        if (verb === 'EHLO') reply(verb, `250-fake\r\n${pipelining ? '250-PIPELINING\r\n' : ''}250 AUTH PLAIN`);
        else if (verb === 'AUTH') reply(verb, '235 ok');
        else if (verb === 'DATA') { inBody = silent !== verb; reply(verb, '354 go'); }
        else if (verb === 'QUIT') socket.end('221 bye\r\n');
        else reply(verb, '250 ok');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  return {
    port: /** @type {import('node:net').AddressInfo} */ (server.address()).port,
    stop: () => { for (const s of sockets) s.destroy(); server.close(); },
  };
}

async function testAgainst(/** @type {Behaviour} */ behaviour) {
  const smtp = await fakeSmtp(behaviour);
  const db = makeDb();
  setCfg(db, {
    email_smtp_host: '127.0.0.1', email_smtp_port: String(smtp.port), email_smtp_secure: 'none',
    email_smtp_user: 'mailuser', email_smtp_pass: 'mail-secret', email_from_address: 'a@test.local',
  });
  const svc = createEmailService({ env: {}, timeoutMs: 300 });
  const logged = /** @type {string[]} */ ([]);
  const { warn } = console;
  console.warn = (...args) => logged.push(args.map(String).join(' '));
  try {
    const result = await svc.sendTest(db, 'admin@test.local');
    const error = await svc.sendMail(db, { to: 'x@test.local', subject: 's', text: 't' }).then(() => null, (e) => e);
    return { result, error, log: logged.join('\n') };
  } finally {
    console.warn = warn;
    smtp.stop();
  }
}

for (const [label, behaviour, reason, step] of /** @type {[string, Behaviour, string, string][]} */ ([
  ['no greeting', { silent: 'greeting' }, 'greeting', 'greeting'],
  ['closed before the greeting', { close: 'greeting' }, 'greeting', 'greeting'],
  ['silent after EHLO', { silent: 'EHLO' }, 'stalled', 'EHLO'],
  ['silent after AUTH', { silent: 'AUTH' }, 'stalled', 'AUTH'],
  ['silent after MAIL, pipelined', { silent: 'MAIL' }, 'stalled', 'MAIL'],
  ['silent after RCPT', { silent: 'RCPT', pipelining: false }, 'stalled', 'RCPT'],
  ['silent after DATA', { silent: 'DATA' }, 'stalled', 'DATA'],
  ['message never accepted', { silent: 'body' }, 'stalled', 'DATA'],
  ['closed at AUTH', { close: 'AUTH' }, 'stalled', 'AUTH'],
])) {
  test(`a reached server is not called unreachable: ${label}`, async () => {
    const { result, error, log } = await testAgainst(behaviour);
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.equal('step' in result && result.step, step);
    assert.match(log, new RegExp(`SMTP test failed: .*\\(SMTP step: ${step}\\)`));
    assert.match(error.message, new RegExp(`\\(SMTP step: ${step}\\)`), 'real sending names the step too');
    assert.doesNotMatch(log + JSON.stringify(result) + error.message, /mail-secret|mailuser|AG1haWx1c2Vy|bWFpbC/);
  });
}

test('a port nobody listens on stays "connection", without a step', async () => {
  const smtp = await fakeSmtp();
  smtp.stop();
  const db = makeDb();
  setCfg(db, { email_smtp_host: '127.0.0.1', email_smtp_port: String(smtp.port), email_smtp_secure: 'none', email_from_address: 'a@test.local' });
  const { warn } = console;
  console.warn = () => {};
  try {
    const result = await createEmailService({ env: {} }).sendTest(db, 'admin@test.local');
    assert.equal(result.reason, 'connection');
    assert.equal('step' in result, false);
  } finally {
    console.warn = warn;
  }
});
