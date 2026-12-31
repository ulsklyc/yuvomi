/**
 * Test: Home Assistant als Anmeldequelle des SSO-Ablaufs
 * Zweck: Home Assistant spricht OAuth 2.0 ohne OpenID Connect. Gefahren wird
 *        die echte Strecke `/oidc/start` -> `/oidc/callback` (und der
 *        Verknuepfungs-Lauf) gegen ein nachgestelltes Home Assistant mit
 *        Token-, Revoke- und WebSocket-Endpunkt. Geprueft wird, was dort
 *        ankommt, und welches Konto danach angemeldet ist.
 *
 * Ausfuehren: node --test test/test-homeassistant-auth.js
 */
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'homeassistant-auth-test-secret';
process.env.DB_PATH = ':memory:';
delete process.env.SESSION_SECURE;
delete process.env.NODE_ENV;
delete process.env.LOG_LEVEL;
delete process.env.OIDC_ISSUER;
delete process.env.OIDC_CLIENT_ID;
delete process.env.OIDC_CLIENT_SECRET;
delete process.env.OIDC_REDIRECT_URI;
delete process.env.OIDC_ALLOW_SIGNUP;
delete process.env.AUTH_ALLOW_PASSWORD_LOGIN;

import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { CONNECT_ID } from './connect-ids.js';

// ---------------------------------------------------------------------------
// Nachgestelltes Home Assistant: /auth/token, /auth/revoke, /api/websocket
// ---------------------------------------------------------------------------

const HA_USER = { id: 'ha-user-1', name: 'Phillip', is_owner: true, is_admin: true };
let haUser = HA_USER;
/** @type {URLSearchParams[]} */
let tokenRequests = [];
/** @type {(string|null)[]} */
let revoked = [];
let revokeStatus = 200;
/** @type {string[]} */
let wsAuthTokens = [];
/** Code -> PKCE-Challenge, wie sie die Authorize-Anfrage trug. */
const issuedCodes = new Map();

/** @param {Buffer} buf */
function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const ha = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const form = new URLSearchParams(body);
  if (req.url === '/auth/token' && req.method === 'POST') {
    tokenRequests.push(form);
    const challenge = issuedCodes.get(form.get('code'));
    const verifier = form.get('code_verifier') || '';
    if (!challenge || b64url(createHash('sha256').update(verifier).digest()) !== challenge) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'invalid_request' }));
    }
    issuedCodes.delete(form.get('code'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer' }));
  }
  if (req.url === '/auth/revoke' && req.method === 'POST') {
    revoked.push(form.get('token'));
    res.writeHead(revokeStatus);
    return res.end();
  }
  res.writeHead(404);
  res.end();
});

// Minimaler WebSocket-Server (RFC 6455, nur Textframes < 64 KiB, wie HA sie hier sendet).
ha.on('upgrade', (req, socket) => {
  const accept = createHash('sha1')
    .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const send = (/** @type {object} */ obj) => {
    const payload = Buffer.from(JSON.stringify(obj));
    const header = payload.length < 126
      ? Buffer.from([0x81, payload.length])
      : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
    socket.write(Buffer.concat([header, payload]));
  };
  send({ type: 'auth_required', ha_version: '2026.10.0' });
  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
      const masked = (buf[1] & 0x80) !== 0;
      const mask = masked ? buf.subarray(off, off + 4) : null;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const data = Buffer.from(buf.subarray(off, off + len));
      if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      buf = buf.subarray(off + len);
      if (opcode === 0x8) { socket.end(); return; }
      if (opcode !== 0x1) continue;
      const msg = JSON.parse(data.toString());
      if (msg.type === 'auth') {
        wsAuthTokens.push(msg.access_token);
        send(msg.access_token === 'access-1' ? { type: 'auth_ok' } : { type: 'auth_invalid' });
      } else if (msg.type === 'auth/current_user') {
        send({ id: msg.id, type: 'result', success: true, result: haUser });
      }
    }
  });
  socket.on('error', () => {});
});

await /** @type {Promise<void>} */ (new Promise((resolve) => ha.listen(0, '127.0.0.1', () => resolve())));
const HA_INTERNAL = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (ha.address()).port}`;

process.env.HOMEASSISTANT_URL = 'https://ha.example.test';
process.env.HOMEASSISTANT_INTERNAL_URL = HA_INTERNAL;
process.env.BASE_URL = 'https://family.example.test';

// ---------------------------------------------------------------------------
// Yuvomi
// ---------------------------------------------------------------------------

/**
 * Laeuft einmal im await von `calculatePKCECodeChallenge` - also zwischen dem
 * Eingang von `/oidc/link/start` und dem Speichern der Sitzung (#2626).
 * Der Rest von openid-client bleibt echt: Home Assistant prueft die Challenge.
 * @type {null | (() => void)}
 */
let duringPkce = null;
// Eigene Instanz ueber eine Abfrage am Specifier: ein schon geladenes
// 'openid-client' erreichte der Mock nicht mehr.
const realOidcClient = await import(`${import.meta.resolve('openid-client')}?real`);
mock.module('openid-client', {
  namedExports: {
    ...realOidcClient,
    /** @param {string} verifier */
    calculatePKCECodeChallenge: async (verifier) => {
      const challenge = await realOidcClient.calculatePKCECodeChallenge(verifier);
      const during = duringPkce;
      duringPkce = null;
      if (during) during();
      return challenge;
    },
  },
});

const dbmod = await import('../server/db.js');
const { router: authRouter, sessionMiddleware } = await import('../server/auth.js');
const { isOidcEnabled, ssoProvider } = await import('../server/services/oidc.js');
const database = dbmod.get();

const MEMBER = Number(database.prepare(`
  INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('phillip', 'Phillip', 'x', 'admin')
`).run().lastInsertRowid);
const CSRF = 'cd'.repeat(32);

const app = express();
app.use(express.json());
app.use(sessionMiddleware);
app.post('/__test/sign-in', (/** @type {any} */ req, /** @type {any} */ res) => {
  req.session.userId = MEMBER;
  req.session.role = 'admin';
  req.session.csrfToken = CSRF;
  req.session.save(() => res.json({ ok: true }));
});
app.get('/__test/whoami', (/** @type {any} */ req, /** @type {any} */ res) => res.json({ userId: req.session.userId ?? null }));
app.use('/api/v1/auth', authRouter);
const server = app.listen(0, '127.0.0.1');
const base = await /** @type {Promise<string>} */ (new Promise((resolve) => server.on('listening', () => resolve(`http://127.0.0.1:${server.address().port}`))));
test.after(() => { server.close(); ha.close(); });

/**
 * @param {Response} res
 * @param {string} [previous]
 */
function cookiesOf(res, previous = '') {
  const jar = new Map(previous ? previous.split('; ').map((c) => /** @type {[string, string]} */ (c.split('='))) : []);
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

/**
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
async function quiet(run) {
  const { error, warn } = console;
  console.error = () => {};
  console.warn = () => {};
  try { return await run(); } finally { console.error = error; console.warn = warn; }
}

/** Der Browser bei Home Assistant: Login klappt, HA leitet mit Code zurueck. */
/** @param {URL} authorize */
function haIssuesCode(authorize) {
  const code = `code-${Math.random().toString(36).slice(2)}`;
  issuedCodes.set(code, authorize.searchParams.get('code_challenge'));
  return code;
}

test.beforeEach(() => {
  tokenRequests = [];
  revoked = [];
  revokeStatus = 200;
  wsAuthTokens = [];
  haUser = HA_USER;
  delete process.env.OIDC_ALLOW_SIGNUP;
});

test('Home Assistant gilt als SSO-Quelle, wenn HOMEASSISTANT_URL und BASE_URL gesetzt sind', async () => {
  assert.equal(isOidcEnabled(), true);
  assert.equal(ssoProvider(), 'homeassistant');
  const cfg = await (await fetch(`${base}/api/v1/auth/oidc/config`)).json();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.provider, 'homeassistant');
});

test('Ein klassischer OIDC-Anbieter hat Vorrang vor Home Assistant', () => {
  process.env.OIDC_ISSUER = 'https://idp.test/';
  process.env.OIDC_CLIENT_ID = 'x';
  process.env.OIDC_CLIENT_SECRET = 'y';
  process.env.OIDC_REDIRECT_URI = 'https://family.example.test/api/v1/auth/oidc/callback';
  try {
    assert.equal(ssoProvider(), 'oidc');
  } finally {
    delete process.env.OIDC_ISSUER;
    delete process.env.OIDC_CLIENT_ID;
    delete process.env.OIDC_CLIENT_SECRET;
    delete process.env.OIDC_REDIRECT_URI;
  }
});

test('/oidc/start leitet zur Home-Assistant-Anmeldung mit client_id, redirect_uri, state und PKCE', async () => {
  const start = await fetch(`${base}/api/v1/auth/oidc/start`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const url = new URL(start.headers.get('location') ?? '');
  assert.equal(`${url.origin}${url.pathname}`, 'https://ha.example.test/auth/authorize');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), 'https://family.example.test/');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://family.example.test/api/v1/auth/oidc/callback');
  assert.ok(url.searchParams.get('state'));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge'));
});

test('Rueckweg: unbekannter HA-Benutzer bekommt ein Konto (Signup erlaubt), Token wird widerrufen', async () => {
  // Owner UND Admin in Home Assistant: die Rolle darf trotzdem nicht durchgereicht werden.
  haUser = { id: 'ha-user-new', name: 'Lea', is_owner: true, is_admin: true };
  const start = await fetch(`${base}/api/v1/auth/oidc/start`, { redirect: 'manual' });
  const cookie = cookiesOf(start);
  const authorize = new URL(start.headers.get('location') ?? '');
  const code = haIssuesCode(authorize);

  const cb = await fetch(`${base}/api/v1/auth/oidc/callback?code=${code}&state=${authorize.searchParams.get('state')}`, {
    redirect: 'manual', headers: { cookie },
  });
  assert.equal(cb.headers.get('location'), '/');
  assert.equal(tokenRequests.length, 1);
  assert.equal(tokenRequests[0].get('client_id'), 'https://family.example.test/');
  assert.equal(tokenRequests[0].get('grant_type'), 'authorization_code');
  // Home Assistant prueft redirect_uri beim Tausch nicht, Yuvomi sendet sie dort
  // nicht (RFC 6749 4.1.3 verlangte sie). Faellt dies, ist services/homeassistant-auth.js
  // anzupassen.
  assert.equal(tokenRequests[0].get('redirect_uri'), null);
  assert.deepEqual(wsAuthTokens, ['access-1']);
  assert.deepEqual(revoked, ['refresh-1'], 'das Refresh-Token wird in Home Assistant widerrufen');

  const row = database.prepare('SELECT username, display_name, oidc_sub, oidc_provider, role FROM users WHERE oidc_sub = ?').get('ha-user-new');
  assert.equal(row.display_name, 'Lea');
  assert.equal(row.username, 'Lea', 'der HA-Anzeigename wird zum Benutzernamen, nicht die HA-ID');
  assert.equal(row.oidc_provider, 'homeassistant', 'fester Schluessel, nicht die HA-URL');
  assert.equal(row.role, 'member', 'HA-Admin-Rechte werden nicht uebernommen');

  const who = await (await fetch(`${base}/__test/whoami`, { headers: { cookie: cookiesOf(cb, cookie) } })).json();
  assert.ok(who.userId, 'die Sitzung ist angemeldet');

  const link = await (await fetch(`${base}/api/v1/auth/oidc/link`, { headers: { cookie: cookiesOf(cb, cookie) } })).json();
  assert.equal(link.linked, true);
  assert.equal(link.provider, 'Home Assistant', 'die Kontokarte zeigt den Namen, nicht den Schluessel');
});

test('eine Verbindungsanfrage ueberlebt die Anmeldung mit Home Assistant (#4166)', async () => {
  haUser = { id: 'ha-user-connect', name: 'Connect', is_owner: false, is_admin: false };
  for (const [query, done, failed] of [
    [`?connect=${CONNECT_ID}`, `/connect?request=${CONNECT_ID}`, `/login?error=oidc_state_mismatch&connect=${CONNECT_ID}`],
    ['?connect=%2F%2Fevil.example%2Faaaaaaaa', '/', '/login?error=oidc_state_mismatch'],
    ['', '/', '/login?error=oidc_state_mismatch'],
  ]) {
    for (const good of [true, false]) {
      const start = await fetch(`${base}/api/v1/auth/oidc/start${query}`, { redirect: 'manual' });
      assert.equal(start.status, 302, query);
      const authorize = new URL(start.headers.get('location') ?? '');
      const state = good ? authorize.searchParams.get('state') : 'falsch';
      const cb = await quiet(() => fetch(`${base}/api/v1/auth/oidc/callback?code=${haIssuesCode(authorize)}&state=${state}`, {
        redirect: 'manual', headers: { cookie: cookiesOf(start) },
      }));
      assert.equal(cb.headers.get('location'), good ? done : failed, query);
    }
  }
});

test('Rueckweg mit falschem state wird abgewiesen, ohne Home Assistant zu fragen', async () => {
  const start = await fetch(`${base}/api/v1/auth/oidc/start`, { redirect: 'manual' });
  const cookie = cookiesOf(start);
  const code = haIssuesCode(new URL(start.headers.get('location') ?? ''));
  const cb = await quiet(() => fetch(`${base}/api/v1/auth/oidc/callback?code=${code}&state=falsch`, {
    redirect: 'manual', headers: { cookie },
  }));
  assert.equal(cb.headers.get('location'), '/login?error=oidc_state_mismatch');
  assert.equal(tokenRequests.length, 0);
});

test('Ohne passenden PKCE-Verifier scheitert der Tausch', async () => {
  const start = await fetch(`${base}/api/v1/auth/oidc/start`, { redirect: 'manual' });
  const cookie = cookiesOf(start);
  const authorize = new URL(start.headers.get('location') ?? '');
  const code = 'fremder-code';
  issuedCodes.set(code, 'eine-andere-challenge');
  const cb = await quiet(() => fetch(`${base}/api/v1/auth/oidc/callback?code=${code}&state=${authorize.searchParams.get('state')}`, {
    redirect: 'manual', headers: { cookie },
  }));
  assert.equal(cb.headers.get('location'), '/login?error=oidc_failed');
});

test('OIDC_ALLOW_SIGNUP=false: unbekannter HA-Benutzer bekommt kein Konto', async () => {
  process.env.OIDC_ALLOW_SIGNUP = 'false';
  haUser = { id: 'ha-user-guest', name: 'Gast', is_owner: false, is_admin: false };
  const start = await fetch(`${base}/api/v1/auth/oidc/start`, { redirect: 'manual' });
  const cookie = cookiesOf(start);
  const authorize = new URL(start.headers.get('location') ?? '');
  const code = haIssuesCode(authorize);
  const cb = await quiet(() => fetch(`${base}/api/v1/auth/oidc/callback?code=${code}&state=${authorize.searchParams.get('state')}`, {
    redirect: 'manual', headers: { cookie },
  }));
  assert.equal(cb.headers.get('location'), '/login?error=oidc_signup_disabled');
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM users WHERE oidc_sub = ?').get('ha-user-guest').n, 0);
});

test('Verknuepfen: ein angemeldetes Konto bindet seinen HA-Benutzer und meldet sich danach darueber an', async () => {
  process.env.OIDC_ALLOW_SIGNUP = 'false';
  const signIn = await fetch(`${base}/__test/sign-in`, { method: 'POST' });
  let cookie = cookiesOf(signIn);
  const linkStart = await fetch(`${base}/api/v1/auth/oidc/link/start`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': CSRF },
    body: '{}',
  });
  assert.equal(linkStart.status, 200);
  cookie = cookiesOf(linkStart, cookie);
  const authorize = new URL((await linkStart.json()).url);
  const code = haIssuesCode(authorize);
  const cb = await fetch(`${base}/api/v1/auth/oidc/callback?code=${code}&state=${authorize.searchParams.get('state')}`, {
    redirect: 'manual', headers: { cookie },
  });
  assert.equal(cb.headers.get('location'), '/settings/personal/account?oidc_linked=1');
  assert.equal(database.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(MEMBER).oidc_sub, 'ha-user-1');

  // Danach: frische Sitzung, Anmeldung ueber Home Assistant landet im verknuepften Konto.
  const start = await fetch(`${base}/api/v1/auth/oidc/start`, { redirect: 'manual' });
  const fresh = cookiesOf(start);
  const auth2 = new URL(start.headers.get('location') ?? '');
  const code2 = haIssuesCode(auth2);
  const cb2 = await fetch(`${base}/api/v1/auth/oidc/callback?code=${code2}&state=${auth2.searchParams.get('state')}`, {
    redirect: 'manual', headers: { cookie: fresh },
  });
  assert.equal(cb2.headers.get('location'), '/');
  const who = await (await fetch(`${base}/__test/whoami`, { headers: { cookie: cookiesOf(cb2, fresh) } })).json();
  assert.equal(who.userId, MEMBER);
});

test('Verknuepfen: eine waehrend des Starts widerrufene Sitzung legt das Speichern nicht neu an (#2626)', async (t) => {
  // Der Verknuepfungs-Test davor hat das Konto gebunden; ein gebundenes Konto
  // bekommt beim Start die 409 und kaeme nie an den await.
  const bound = database.prepare('SELECT oidc_sub, oidc_provider FROM users WHERE id = ?').get(MEMBER);
  database.prepare('UPDATE users SET oidc_sub = NULL, oidc_provider = NULL WHERE id = ?').run(MEMBER);
  t.after(() => database.prepare('UPDATE users SET oidc_sub = ?, oidc_provider = ? WHERE id = ?')
    .run(bound.oidc_sub, bound.oidc_provider, MEMBER));
  const signIn = await fetch(`${base}/__test/sign-in`, { method: 'POST' });
  const cookie = cookiesOf(signIn);
  /** @returns {any[]} */
  const memberSessions = () => database.prepare('SELECT sid, sess FROM sessions').all()
    .filter((/** @type {any} */ r) => JSON.parse(r.sess).userId === MEMBER);
  const before = memberSessions().length;
  assert.ok(before >= 1, 'Vorbedingung: die Sitzung steht');
  // "Auf anderen Geraeten abmelden" oder ein Passwortwechsel, waehrend der
  // Lauf noch rechnet: die Zeilen verschwinden, das Konto bleibt aktiv.
  duringPkce = () => {
    for (const r of memberSessions()) database.prepare('DELETE FROM sessions WHERE sid = ?').run(r.sid);
  };
  const linkStart = await fetch(`${base}/api/v1/auth/oidc/link/start`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': CSRF },
    body: '{}',
  });
  assert.equal(duringPkce, null, 'Vorbedingung: der Widerruf lief im await');
  assert.deepEqual([linkStart.status, await linkStart.json()], [401, { error: 'Not authenticated.', code: 401 }],
    'die Antwort von requireAuth');
  assert.equal(memberSessions().length, 0, 'die widerrufene Sitzung steht nicht wieder da');
});

// ---------------------------------------------------------------------------
// Bindung durch den Administrator: HA liefert keine E-Mail, also findet die
// erste Anmeldung ein vorbereitetes Konto nur ueber eine eingetragene ID.
// ---------------------------------------------------------------------------

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 */
async function adminRequest(method, path, body) {
  const signIn = await fetch(`${base}/__test/sign-in`, { method: 'POST' });
  return fetch(`${base}/api/v1/auth${path}`, {
    method,
    headers: { cookie: cookiesOf(signIn), 'content-type': 'application/json', 'x-csrf-token': CSRF },
    body: JSON.stringify(body),
  });
}

const HA_ID_MIA = 'a'.repeat(32);

test('Admin legt ein Konto ohne Passwort fuer einen HA-Benutzer an; die HA-Anmeldung landet darin', async () => {
  process.env.OIDC_ALLOW_SIGNUP = 'false';
  const res = await adminRequest('POST', '/users', {
    username: 'mia', display_name: 'Mia', sso_only: true, homeassistant_user_id: HA_ID_MIA.toUpperCase(),
  });
  assert.equal(res.status, 201, 'ohne E-Mail, weil die HA-ID das Konto erreichbar macht');
  const { user } = await res.json();
  assert.equal(user.homeassistant_user_id, HA_ID_MIA, 'gespeichert in Kleinbuchstaben');
  const row = database.prepare('SELECT oidc_sub, oidc_provider FROM users WHERE id = ?').get(user.id);
  assert.deepEqual({ ...row }, { oidc_sub: HA_ID_MIA, oidc_provider: 'homeassistant' });

  haUser = { id: HA_ID_MIA, name: 'Mia', is_owner: false, is_admin: false };
  const start = await fetch(`${base}/api/v1/auth/oidc/start`, { redirect: 'manual' });
  const cookie = cookiesOf(start);
  const authorize = new URL(start.headers.get('location') ?? '');
  const code = haIssuesCode(authorize);
  const cb = await fetch(`${base}/api/v1/auth/oidc/callback?code=${code}&state=${authorize.searchParams.get('state')}`, {
    redirect: 'manual', headers: { cookie },
  });
  assert.equal(cb.headers.get('location'), '/');
  const who = await (await fetch(`${base}/__test/whoami`, { headers: { cookie: cookiesOf(cb, cookie) } })).json();
  assert.equal(who.userId, user.id);
});

test('Admin-Bindung: ungueltige ID 400, vergebene ID 409, ohne Passwort nicht loesbar', async () => {
  const bad = await adminRequest('POST', '/users', {
    username: 'kim', display_name: 'Kim', password: 'geheim1234', homeassistant_user_id: 'kein-hex',
  });
  assert.equal(bad.status, 400);

  const taken = await adminRequest('POST', '/users', {
    username: 'kim', display_name: 'Kim', password: 'geheim1234', homeassistant_user_id: HA_ID_MIA,
  });
  assert.equal(taken.status, 409);
  assert.equal((await taken.json()).reason, 'members_ha_user_id_taken');

  const invalid = await adminRequest('POST', '/users', {
    username: 'kim', display_name: 'Kim', password: 'geheim1234', homeassistant_user_id: 'not-an-id',
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).reason, 'members_ha_user_id_invalid');

  const mia = database.prepare("SELECT id FROM users WHERE username = 'mia'").get().id;
  // Unveraendert mitgeschickt ist kein Wechsel und kein Fehler.
  const same = await adminRequest('PATCH', `/users/${mia}`, { homeassistant_user_id: HA_ID_MIA, sso_only: true });
  assert.equal(same.status, 200);

  const unlink = await adminRequest('PATCH', `/users/${mia}`, { homeassistant_user_id: '' });
  assert.equal(unlink.status, 400);
  assert.equal((await unlink.json()).reason, 'members_ha_unlink_no_password');
  assert.equal(database.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(mia).oidc_sub, HA_ID_MIA);

  // Mit neuem Passwort darf die Bindung gehen.
  const withPassword = await adminRequest('PATCH', `/users/${mia}`, {
    homeassistant_user_id: null, sso_only: false, password: 'geheim1234',
  });
  assert.equal(withPassword.status, 200);
  assert.equal((await withPassword.json()).user.homeassistant_user_id, null);
  assert.equal(database.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(mia).oidc_sub, null);
  // #3002 (Uebernahme): Mia hatte kein Passwort. Eines zu setzen ist ein neuer
  // Anmeldeweg, kein geaendertes Passwort - so steht es auch im Verlauf.
  const history = database.prepare('SELECT kind, actor FROM sign_in_changes WHERE user_id = ? ORDER BY id').all(mia)
    .map((/** @type {any} */ row) => ({ ...row }));
  assert.deepEqual(history, [{ kind: 'password_set', actor: 'admin' }, { kind: 'oidc_unlinked', actor: 'admin' }]);
});

/** Meldet einen HA-Benutzer ueber den kompletten Rueckweg an; liefert das Cookie. */
/** @param {typeof HA_USER} user */
async function signInWithHomeAssistant(user) {
  haUser = user;
  const start = await fetch(`${base}/api/v1/auth/oidc/start`, { redirect: 'manual' });
  const cookie = cookiesOf(start);
  const authorize = new URL(start.headers.get('location') ?? '');
  const code = haIssuesCode(authorize);
  const cb = await fetch(`${base}/api/v1/auth/oidc/callback?code=${code}&state=${authorize.searchParams.get('state')}`, {
    redirect: 'manual', headers: { cookie },
  });
  return cookiesOf(cb, cookie);
}

test('Admin-Bindung: eine geaenderte oder geloeste HA-ID beendet die Sitzungen der alten Bindung', async () => {
  const HA_ID_NOAH = 'b'.repeat(32);
  const HA_ID_ELLA = 'c'.repeat(32);
  const created = await adminRequest('POST', '/users', {
    username: 'noah', display_name: 'Noah', password: 'geheim1234', homeassistant_user_id: HA_ID_NOAH,
  });
  assert.equal(created.status, 201);
  const noah = (await created.json()).user.id;

  const whoami = async (/** @type {string} */ cookie) => (await (await fetch(`${base}/__test/whoami`, { headers: { cookie } })).json()).userId;

  // Falsche ID korrigiert: wer ueber die alte Bindung angemeldet war, fliegt raus.
  const viaOld = await signInWithHomeAssistant({ id: HA_ID_NOAH, name: 'Noah', is_owner: false, is_admin: false });
  assert.equal(await whoami(viaOld), noah);
  const changed = await adminRequest('PATCH', `/users/${noah}`, { homeassistant_user_id: HA_ID_ELLA });
  assert.equal(changed.status, 200);
  assert.equal(await whoami(viaOld), null, 'die Sitzung der alten Bindung ist beendet');

  // Unveraendert mitgeschickt laesst die Sitzung stehen.
  const viaNew = await signInWithHomeAssistant({ id: HA_ID_ELLA, name: 'Ella', is_owner: false, is_admin: false });
  assert.equal(await whoami(viaNew), noah);
  const same = await adminRequest('PATCH', `/users/${noah}`, { homeassistant_user_id: HA_ID_ELLA });
  assert.equal(same.status, 200);
  assert.equal(await whoami(viaNew), noah, 'ohne Wechsel bleibt die Sitzung');

  // Geloest (das Konto hat ein Passwort): ebenfalls abgemeldet.
  const unlinked = await adminRequest('PATCH', `/users/${noah}`, { homeassistant_user_id: null });
  assert.equal(unlinked.status, 200);
  assert.equal(await whoami(viaNew), null, 'die Sitzung der geloesten Bindung ist beendet');

  // #3002 (Uebernahme): die Bindung ist ein Anmeldeweg. Gewechselt und geloest
  // steht im Verlauf von Noah als Handlung eines Admins; unveraendert nichts.
  // Ein Wechsel loest die alte Bindung UND setzt eine neue - beides steht im
  // Verlauf, sonst sagte er nur "verknuepft", waehrend die alte Anmeldung
  // verschwunden ist (Review zur Uebernahme).
  const history = database.prepare('SELECT kind, actor FROM sign_in_changes WHERE user_id = ? ORDER BY id').all(noah)
    .map((/** @type {any} */ row) => ({ ...row }));
  assert.deepEqual(history, [
    { kind: 'oidc_unlinked', actor: 'admin' }, { kind: 'oidc_linked', actor: 'admin' },
    { kind: 'oidc_unlinked', actor: 'admin' },
  ]);
});

test('Ein fehlgeschlagener Widerruf in Home Assistant wird gemeldet, die Anmeldung klappt trotzdem', async () => {
  revokeStatus = 500;
  /** @type {string[]} */
  const warnings = [];
  const { warn } = console;
  console.warn = (...args) => warnings.push(args.join(' '));
  let cookie;
  try {
    cookie = await signInWithHomeAssistant(HA_USER);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(revoked, ['refresh-1']);
  assert.ok(warnings.some((w) => w.includes('revoke failed') && w.includes('500')), `Warnung erwartet, war: ${warnings.join(' | ')}`);
  const who = await (await fetch(`${base}/__test/whoami`, { headers: { cookie } })).json();
  assert.ok(who.userId);
});
