/**
 * Test: Tote API-Tokens und widerrufene Geraete lassen sich entfernen (D#1672)
 *
 * Zweck: `DELETE /auth/api-tokens/:id` widerruft nur, und die Liste zeigte jede
 *        Zeile fuer immer - mit einem gesperrten Knopf daneben. Dasselbe bei den
 *        Wandtabletts: jede neue Kopplung widerruft das Geraet davor, und dessen
 *        Zeile blieb. Gemessen wird die Regel, nicht die Route:
 *          - was NICHT mehr gilt (widerrufen, abgelaufen), geht endgueltig;
 *          - was noch gilt, bleibt stehen, die Absage nennt ihren Grund, und
 *            das Credential funktioniert danach weiter;
 *          - wer nicht widerrufen darf, darf auch nicht entfernen;
 *          - `DELETE` heisst weiterhin "widerrufen" und loescht nichts.
 *        Und an der Oberflaeche: zwei Abschnitte, der Knopf "Entfernen" nur an
 *        toten Zeilen, "Widerrufen" nur an lebenden.
 *
 * Der echte Server (test/server-ready.js), weil Rechte, CSRF und der Riegel
 * des Auth-Routers Teil der Zusage sind - ein selbst eingehaengter Router
 * waere eine Kopie der Kette.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-api-token-remove.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { settingsLeafSource } from './page-files.js';

import { startTestServer, cookieHeader } from './server-ready.js';
import { installMiniDom, MiniElement } from './mini-dom.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'api-token-remove',
  env: {
    SESSION_SECRET: 'test-api-token-remove-secret-min32chars',
    RATE_LIMIT_MAX_ATTEMPTS: '40',
    RATE_LIMIT_WINDOW_MS: '60000',
  },
});
const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { DISPLAY_COOKIE } = await import('../server/services/display-accounts.js');
const { buildOpenApiSpec } = await import('../server/openapi.js');

await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});

async function login(username, password) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${BASE}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  return { cookie, csrfToken: me.csrfToken };
}

async function send(headers, method, path, body) {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const as = (session) => (method, path, body) => send(
  { Cookie: session.cookie, 'X-CSRF-Token': session.csrfToken }, method, path, body,
);
const withToken = (token) => (method, path, body) => send({ Authorization: `Bearer ${token}` }, method, path, body);

const adminSession = await login('admin', 'adminpass123');
const admin = as(adminSession);
{
  const created = await admin('POST', '/auth/users', { username: 'mitglied', display_name: 'Mitglied', password: 'memberpass123' });
  assert.equal(created.status, 201, 'das Mitglied fuer die Rechteprobe entsteht');
}
const member = as(await login('mitglied', 'memberpass123'));

const tokenRow = (id) => db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id);

async function mint(name, extra = {}) {
  const res = await admin('POST', '/auth/api-tokens', { name, ...extra });
  assert.equal(res.status, 201, `Token ${name} entsteht`);
  return { id: res.body.data.id, token: res.body.token };
}
/** Ablauf in die Vergangenheit: die Route selbst nimmt nur ein kuenftiges Datum an. */
function expire(id) {
  db.prepare("UPDATE api_tokens SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(id);
}

// --------------------------------------------------------
// API-Tokens
// --------------------------------------------------------
test('ein AKTIVES Token wird nicht entfernt: 409 mit Grund, die Zeile bleibt, das Token gilt weiter', async () => {
  const { id, token } = await mint('Lebt noch');
  const res = await admin('POST', `/auth/api-tokens/${id}/remove`, {});
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, 'api_token_active');
  assert.equal(res.body.code, 409);
  assert.ok(tokenRow(id), 'die Zeile steht noch');
  assert.equal(tokenRow(id).revoked_at, null, 'und sie ist nicht nebenbei widerrufen worden');
  assert.equal((await withToken(token)('GET', '/auth/api-tokens')).status, 200, 'das Credential gilt weiter');
});

test('die Liste nennt je Token das Urteil des Servers, und genau die mit active:false lassen sich entfernen', async () => {
  const live = await mint('Urteil lebt');
  const revoked = await mint('Urteil widerrufen');
  const expired = await mint('Urteil abgelaufen', { expires_at: '2999-01-01T00:00:00.000Z' });
  assert.equal((await admin('POST', '/auth/api-tokens', { name: 'Urteil neu' })).body.data.active, true, 'schon die Antwort des Anlegens traegt es');
  await admin('DELETE', `/auth/api-tokens/${revoked.id}`);
  expire(expired.id);

  const { data } = (await admin('GET', '/auth/api-tokens')).body;
  const verdict = (id) => data.find((row) => row.id === id).active;
  assert.equal(verdict(live.id), true);
  assert.equal(verdict(revoked.id), false);
  assert.equal(verdict(expired.id), false);
  for (const row of data) assert.equal(typeof row.active, 'boolean', `Token ${row.id}`);

  // Feld und Route urteilen gleich: active:true -> 409, active:false -> weg.
  assert.equal((await admin('POST', `/auth/api-tokens/${live.id}/remove`, {})).status, 409);
  assert.equal((await admin('POST', `/auth/api-tokens/${revoked.id}/remove`, {})).status, 200);
  assert.equal((await admin('POST', `/auth/api-tokens/${expired.id}/remove`, {})).status, 200);
});

test('ein Token mit KUENFTIGEM Ablauf gilt als aktiv', async () => {
  const { id } = await mint('Laeuft erst ab', { expires_at: '2999-01-01T00:00:00.000Z' });
  const res = await admin('POST', `/auth/api-tokens/${id}/remove`, {});
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, 'api_token_active');
  assert.ok(tokenRow(id));
});

test('ein WIDERRUFENES Token wird entfernt - und nur dieses', async () => {
  const keep = await mint('Nachbar');
  const { id, token } = await mint('Widerrufen');
  assert.equal((await admin('DELETE', `/auth/api-tokens/${id}`)).status, 200);
  assert.ok(tokenRow(id).revoked_at, 'DELETE widerruft und laesst die Zeile stehen');

  const res = await admin('POST', `/auth/api-tokens/${id}/remove`, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(tokenRow(id), undefined, 'die Zeile ist weg');
  assert.ok(tokenRow(keep.id), 'der Nachbar steht noch');
  assert.equal((await withToken(token)('GET', '/auth/api-tokens')).status, 401, 'das entfernte Token meldet niemanden an');

  const listed = await admin('GET', '/auth/api-tokens');
  assert.ok(!listed.body.data.some((row) => row.id === id), 'und es steht nicht mehr in der Liste');
});

test('ein ABGELAUFENES Token wird entfernt, ohne je widerrufen worden zu sein', async () => {
  const { id } = await mint('Abgelaufen', { expires_at: '2999-01-01T00:00:00.000Z' });
  expire(id);
  assert.equal(tokenRow(id).revoked_at, null);
  const res = await admin('POST', `/auth/api-tokens/${id}/remove`, {});
  assert.equal(res.status, 200);
  assert.equal(tokenRow(id), undefined);
});

test('zweimal entfernen: beim zweiten Mal gibt es die Zeile nicht mehr', async () => {
  const { id } = await mint('Doppelt');
  await admin('DELETE', `/auth/api-tokens/${id}`);
  assert.equal((await admin('POST', `/auth/api-tokens/${id}/remove`, {})).status, 200);
  assert.equal((await admin('POST', `/auth/api-tokens/${id}/remove`, {})).status, 404);
});

test('eine unbekannte Id ist 404, eine Id, die keine Zahl ist, 400 - und nichts verschwindet', async () => {
  const { id } = await mint('Zeuge');
  await admin('DELETE', `/auth/api-tokens/${id}`);
  const before = db.prepare('SELECT count(*) AS n FROM api_tokens').get().n;
  assert.equal((await admin('POST', '/auth/api-tokens/987654/remove', {})).status, 404);
  // `parseInt` laese hier die Id des Zeugen heraus und loeschte ihn.
  assert.equal((await admin('POST', `/auth/api-tokens/${id}abc/remove`, {})).status, 400);
  assert.equal(db.prepare('SELECT count(*) AS n FROM api_tokens').get().n, before);
});

test('wer nicht widerrufen darf, entfernt auch nicht', async () => {
  const { id } = await mint('Fremdes');
  await admin('DELETE', `/auth/api-tokens/${id}`);

  // Die Gegenstuecke zuerst: dieselben Aufrufer scheitern auch am Widerruf.
  assert.equal((await member('DELETE', `/auth/api-tokens/${id}`)).status, 403);
  assert.equal((await member('POST', `/auth/api-tokens/${id}/remove`, {})).status, 403, 'Mitglied');
  assert.equal((await send({}, 'POST', `/auth/api-tokens/${id}/remove`, {})).status, 401, 'ohne Anmeldung');
  assert.equal(
    (await send({ Cookie: adminSession.cookie }, 'POST', `/auth/api-tokens/${id}/remove`, {})).status, 403,
    'Administrator ohne CSRF-Token',
  );
  // Ein gescoptes Token erreicht den Auth-Router gar nicht (GHSA-xcv5-6w6x-x5q2).
  const scoped = await mint('Nur Notizen', { scopes: ['notes:read'] });
  assert.equal((await withToken(scoped.token)('POST', `/auth/api-tokens/${id}/remove`, {})).status, 403, 'gescoptes Token');
  assert.ok(tokenRow(id), 'nach vier Absagen steht die Zeile noch');

  // Ein ungescoptes Administrator-Token darf widerrufen, also auch entfernen.
  const full = await mint('Voller Zugriff');
  assert.equal((await withToken(full.token)('POST', `/auth/api-tokens/${id}/remove`, {})).status, 200);
  assert.equal(tokenRow(id), undefined);
});

test('DELETE heisst weiterhin widerrufen: die Zeile bleibt, auch beim zweiten Aufruf', async () => {
  const { id } = await mint('Zusage');
  assert.equal((await admin('DELETE', `/auth/api-tokens/${id}`)).status, 200);
  const first = tokenRow(id).revoked_at;
  assert.ok(first);
  assert.equal((await admin('DELETE', `/auth/api-tokens/${id}`)).status, 200);
  assert.equal(tokenRow(id).revoked_at, first, 'der Zeitpunkt verschiebt sich nicht');
});

// --------------------------------------------------------
// Geraete eines Wandtabletts
// --------------------------------------------------------
async function pairedDisplay(name) {
  const created = await admin('POST', '/displays', { display_name: name });
  assert.equal(created.status, 201);
  const displayId = created.body.data.id;
  const pair = async () => {
    const issued = await admin('POST', `/displays/${displayId}/pairing-code`, {});
    const res = await fetch(`${BASE}/api/v1/displays/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: issued.body.data.code }),
    });
    assert.equal(res.status, 201, 'Kopplung');
    const match = String(res.headers.get('set-cookie') || '').match(new RegExp(`${DISPLAY_COOKIE}=([^;]+)`));
    return decodeURIComponent(match[1]);
  };
  const devices = async () => (await admin('GET', '/displays')).body.data.find((d) => d.id === displayId).devices;
  return { displayId, pair, devices };
}
const deviceRow = (id) => db.prepare('SELECT * FROM display_devices WHERE id = ?').get(id);

test('ein GEKOPPELTES Geraet wird nicht entfernt: 409 mit Grund, und das Tablett laeuft weiter', async () => {
  const { displayId, pair, devices } = await pairedDisplay('Kueche');
  const cookie = await pair();
  const [device] = await devices();

  const res = await admin('POST', `/displays/${displayId}/devices/${device.id}/remove`, {});
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, 'display_device_active');
  assert.ok(deviceRow(device.id));
  assert.equal(deviceRow(device.id).revoked_at, null);
  assert.equal((await send({ Cookie: `${DISPLAY_COOKIE}=${cookie}` }, 'GET', '/tasks')).status, 200, 'das Tablett liest weiter');
});

test('das von einer neuen Kopplung widerrufene Geraet wird entfernt, das neue bleibt', async () => {
  const { displayId, pair, devices } = await pairedDisplay('Flur');
  await pair();
  await pair();
  const list = await devices();
  assert.equal(list.length, 2, 'zwei Zeilen: genau die Luecke aus der Discussion');
  const dead = list.find((d) => d.revoked_at);
  const alive = list.find((d) => !d.revoked_at);

  const res = await admin('POST', `/displays/${displayId}/devices/${dead.id}/remove`, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, { id: dead.id, removed: true });
  assert.equal(deviceRow(dead.id), undefined);
  assert.ok(deviceRow(alive.id), 'das gekoppelte Geraet steht noch');
  assert.deepEqual((await devices()).map((d) => d.id), [alive.id]);
  assert.equal((await admin('POST', `/displays/${displayId}/devices/${dead.id}/remove`, {})).status, 404, 'zweimal: weg ist weg');
});

test('das Geraet muss zu DIESEM Display gehoeren, und nur ein Administrator entfernt', async () => {
  const one = await pairedDisplay('Eins');
  const two = await pairedDisplay('Zwei');
  await one.pair();
  const [device] = await one.devices();
  assert.equal((await admin('POST', `/displays/${one.displayId}/devices/${device.id}/revoke`, {})).status, 200);

  assert.equal((await admin('POST', `/displays/${two.displayId}/devices/${device.id}/remove`, {})).status, 404, 'falsches Display');
  assert.equal((await admin('POST', `/displays/${one.displayId}/devices/987654/remove`, {})).status, 404, 'unbekanntes Geraet');
  assert.equal((await member('POST', `/displays/${one.displayId}/devices/${device.id}/remove`, {})).status, 403, 'Mitglied');
  assert.equal(
    (await send({ Cookie: adminSession.cookie }, 'POST', `/displays/${one.displayId}/devices/${device.id}/remove`, {})).status, 403,
    'Administrator ohne CSRF-Token',
  );
  assert.ok(deviceRow(device.id), 'nach vier Absagen steht die Zeile noch');
  assert.equal((await admin('POST', `/displays/${one.displayId}/devices/${device.id}/remove`, {})).status, 200);
});

// --------------------------------------------------------
// Katalog
// --------------------------------------------------------
test('der Katalog nennt beide Routen mit ihrer Absage, und DELETE bleibt der Widerruf', () => {
  const { paths } = buildOpenApiSpec({}, 'test');
  const token = paths['/api/v1/auth/api-tokens/{id}/remove']?.post;
  assert.ok(token, 'Token-Route fehlt im Katalog');
  assert.match(token.responses[409].description, /api_token_active/);
  assert.ok(token.responses[403] && token.responses[404]);
  assert.deepEqual(token.parameters.filter((p) => p.in === 'path').map((p) => p.name), ['id']);

  const device = paths['/api/v1/displays/{id}/devices/{deviceId}/remove']?.post;
  assert.ok(device, 'Geraete-Route fehlt im Katalog');
  assert.match(device.responses[409].description, /display_device_active/);
  assert.deepEqual(device.parameters.filter((p) => p.in === 'path').map((p) => p.name), ['id', 'deviceId']);

  assert.equal(paths['/api/v1/auth/api-tokens/{id}'].delete.summary, 'Revoke API token');
  assert.equal(buildOpenApiSpec({}, 'test').components.schemas.ApiToken.properties.active.type, 'boolean');
});

// --------------------------------------------------------
// Oberflaeche: API-Zugang
// --------------------------------------------------------
const restoreDom = installMiniDom();
test.after(restoreDom);
const page = await import('../public/settings/pages/admin-api.ts');

const NOW = Date.parse('2026-10-06T12:00:00Z');
const TOKENS = [
  { id: 1, name: 'Aktiv', token_prefix: 'yuvomi_aaaa', scopes: null, expires_at: null, revoked_at: null, last_used_at: null },
  { id: 2, name: 'Laeuft noch', token_prefix: 'yuvomi_bbbb', scopes: null, expires_at: '2026-10-07T12:00:00Z', revoked_at: null, last_used_at: null },
  { id: 3, name: 'Widerrufen', token_prefix: 'yuvomi_cccc', scopes: null, expires_at: null, revoked_at: '2026-10-01T08:00:00Z', last_used_at: null },
  { id: 4, name: 'Abgelaufen', token_prefix: 'yuvomi_dddd', scopes: null, expires_at: '2026-10-05T12:00:00Z', revoked_at: null, last_used_at: null },
  // Widerrufen UND noch nicht abgelaufen: der Widerruf entscheidet.
  { id: 5, name: 'Beides', token_prefix: 'yuvomi_eeee', scopes: null, expires_at: '2999-01-01T00:00:00Z', revoked_at: '2026-10-01T08:00:00Z', last_used_at: null },
];

/**
 * Ein Container, der genau die Knoten kennt, die der Renderer anfasst.
 * @returns {any}
 */
function fakeContainer({ withInactive = true } = {}) {
  const nodes = {
    '#api-token-list': new MiniElement('ul'),
    ...(withInactive ? {
      '#api-token-inactive-section': Object.assign(new MiniElement('section'), { hidden: true }),
      '#api-token-inactive-list': new MiniElement('ul'),
    } : {}),
  };
  return { nodes, querySelector: (selector) => nodes[selector] ?? null };
}
const ids = (html, attr) => [...html.matchAll(new RegExp(`${attr}="(\\d+)"`, 'g'))].map((m) => Number(m[1]));

test('isApiTokenActive: widerrufen und abgelaufen gelten nicht mehr, der Rest schon', () => {
  assert.deepEqual(TOKENS.map((token) => page.isApiTokenActive(token, NOW)), [true, true, false, false, false]);
  // Genau am Ablaufzeitpunkt ist es vorbei - wie am Server (`expires_at > jetzt`).
  assert.equal(page.isApiTokenActive({ expires_at: '2026-10-06T12:00:00Z', revoked_at: null }, NOW), false);
});

test('die Liste teilt sich: aktive oben mit Widerrufen, tote im zweiten Abschnitt mit Entfernen', () => {
  const realNow = Date.now;
  Date.now = () => NOW;
  try {
    const container = fakeContainer();
    page.renderApiTokenList(container, TOKENS);
    const active = container.nodes['#api-token-list'].innerHTML;
    const inactive = container.nodes['#api-token-inactive-list'].innerHTML;

    assert.deepEqual(ids(active, 'data-api-token-id'), [1, 2]);
    assert.deepEqual(ids(inactive, 'data-api-token-id'), [3, 4, 5]);
    assert.equal(container.nodes['#api-token-inactive-section'].hidden, false, 'der zweite Abschnitt steht da');

    // Der Knopf folgt dem Zustand - in BEIDE Richtungen.
    assert.deepEqual(ids(active, 'data-revoke-api-token'), [1, 2]);
    assert.deepEqual(ids(active, 'data-remove-api-token'), [], 'kein Entfernen an einem aktiven Token');
    assert.deepEqual(ids(inactive, 'data-remove-api-token'), [3, 4, 5]);
    assert.deepEqual(ids(inactive, 'data-revoke-api-token'), [], 'kein Widerrufen an einem toten Token');
    assert.doesNotMatch(active + inactive, /<button[^>]*\sdisabled/, 'kein gesperrter Knopf mehr als Platzhalter');

    // Der Kanon der Zeilenaktion (utils/row-action.ts), und der Name nennt das Token.
    assert.match(active, /<button type="button" class="row-action" aria-label="settings\.apiTokenRevoke" data-revoke-api-token="1" data-name="Aktiv"><i data-lucide="ban" aria-hidden="true"><\/i><\/button>/);
    assert.doesNotMatch(active, /btn--danger-outline|btn--icon/);
    // #1800: Entfernen steht als Eintrag im Mehr-Knopf der Zeile, der das Token nennt.
    assert.doesNotMatch(inactive, /row-action--danger/, 'kein dauerhaft sichtbarer Papierkorb');
    assert.match(inactive, /class="row-action row-action--more popover-menu__trigger"[\s\S]*?aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;Widerrufen&quot;\}"/);
    assert.match(inactive, /<button type="button" role="menuitem"\s+class="popover-menu__item popover-menu__item--danger"\s+data-action="remove-api-token" data-remove-api-token="3"/);
    assert.match(active, /aria-label="settings\.apiTokenRevoke"/);
    // Der Zustand steht weiter in der Zeile: der Abschnitt sagt "nicht mehr", die Zeile sagt warum.
    assert.match(inactive, /settings\.apiTokenRevoked/);
    assert.match(inactive, /settings\.apiTokenExpired/);
    assert.doesNotMatch(inactive, /settings\.apiTokenActive/);
  } finally {
    Date.now = realNow;
  }
});

test('das Urteil des Servers schlaegt die Uhr des Geraets - in beide Richtungen', () => {
  // Die Uhr des Browsers geht vor: fuer sie ist das Token abgelaufen, der Server
  // meldet es noch an. Es muss unter "Widerrufen" stehen, sonst kaeme niemand
  // mehr heran - Entfernen antwortet 409, und Widerrufen stuende nirgends.
  const stillValid = { ...TOKENS[3], id: 7, active: true };
  // Und umgekehrt: fuer die nachgehende Uhr laeuft es noch, am Server ist es vorbei.
  const alreadyOver = { ...TOKENS[1], id: 8, active: false };
  assert.equal(page.isApiTokenActive(stillValid, NOW), true);
  assert.equal(page.isApiTokenActive(alreadyOver, NOW), false);
  // Ein Widerruf, den die Seite selbst gerade eingetragen hat, schlaegt ein altes `active`.
  assert.equal(page.isApiTokenActive({ ...TOKENS[0], active: true, revoked_at: '2026-10-06T11:00:00Z' }, NOW), false);

  const realNow = Date.now;
  Date.now = () => NOW;
  try {
    const container = fakeContainer();
    page.renderApiTokenList(container, [stillValid, alreadyOver]);
    assert.deepEqual(ids(container.nodes['#api-token-list'].innerHTML, 'data-revoke-api-token'), [7]);
    assert.deepEqual(ids(container.nodes['#api-token-inactive-list'].innerHTML, 'data-remove-api-token'), [8]);
    assert.match(container.nodes['#api-token-list'].innerHTML, /settings\.apiTokenActive/);
    assert.match(container.nodes['#api-token-inactive-list'].innerHTML, /settings\.apiTokenExpired/);
  } finally {
    Date.now = realNow;
  }
});

test('ohne tote Tokens gibt es keinen zweiten Abschnitt, ohne aktive einen Satz dafuer', () => {
  const realNow = Date.now;
  Date.now = () => NOW;
  try {
    const onlyActive = fakeContainer();
    page.renderApiTokenList(onlyActive, TOKENS.slice(0, 2));
    assert.equal(onlyActive.nodes['#api-token-inactive-section'].hidden, true);
    assert.equal(onlyActive.nodes['#api-token-inactive-list'].innerHTML, '');

    const onlyDead = fakeContainer();
    page.renderApiTokenList(onlyDead, TOKENS.slice(2));
    assert.match(onlyDead.nodes['#api-token-list'].innerHTML, /settings\.apiTokensNoneActive/);
    assert.doesNotMatch(onlyDead.nodes['#api-token-list'].innerHTML, /settings\.apiTokensEmpty/,
      '"noch keine Tokens" waere falsch: es gibt welche, nur keine aktiven');
    assert.equal(onlyDead.nodes['#api-token-inactive-section'].hidden, false);

    const none = fakeContainer();
    page.renderApiTokenList(none, []);
    assert.match(none.nodes['#api-token-list'].innerHTML, /settings\.apiTokensEmpty/);
    assert.equal(none.nodes['#api-token-inactive-section'].hidden, true);

    // Nach dem Entfernen des letzten toten Tokens verschwindet der Abschnitt wieder.
    const shrinking = fakeContainer();
    page.renderApiTokenList(shrinking, TOKENS);
    page.renderApiTokenList(shrinking, TOKENS.slice(0, 2));
    assert.equal(shrinking.nodes['#api-token-inactive-section'].hidden, true);
  } finally {
    Date.now = realNow;
  }
});

test('ein Tokenname mit Markup bleibt Text, auch am Entfernen-Knopf', () => {
  const container = fakeContainer();
  page.renderApiTokenList(container, [{ ...TOKENS[2], name: '"><img src=x onerror=alert(1)>' }]);
  const html = container.nodes['#api-token-inactive-list'].innerHTML;
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /data-remove-api-token="3"/);
});

const read = (rel) => settingsLeafSource(rel);

test('die Seite: zwei Abschnitte mit Titel, Entfernen fragt vorher und liest den Grund der Absage', () => {
  const source = read('../public/settings/pages/admin-api.ts');
  const section = source.slice(source.indexOf('id="api-token-inactive-section"'));
  assert.match(section, /^id="api-token-inactive-section" hidden>\s*<h2 class="settings-section__title">\$\{t\('settings\.apiTokensInactiveTitle'\)\}<\/h2>/,
    'der zweite Abschnitt traegt den Abschnittstitel der Einstellungsseiten und startet verborgen');
  assert.equal(source.match(/<section class="settings-section"/g).length, 2);

  const handler = source.slice(source.indexOf("closest('[data-remove-api-token]')"));
  const call = handler.slice(handler.indexOf('confirmModal('), handler.indexOf('api.post('));
  assert.match(call, /settings\.apiTokenRemoveConfirm/);
  assert.match(call, /danger: true/);
  assert.match(call, /detail: t\('settings\.apiTokenRemoveDetail'\)/);
  assert.match(handler, /api\.post\(`\/auth\/api-tokens\/\$\{id\}\/remove`/);
  assert.match(handler, /reason === 'api_token_active'/);
  assert.match(handler, /settings\.apiTokenRemoveActive/);
  // Kein Rueckgaengig: die Zeile samt Hash ist weg.
  assert.doesNotMatch(handler, /scheduleUndoableDelete|undo/i);
});

test('die Wandtablett-Seite: Entfernen nur an der widerrufenen Zeile, mit Rueckfrage und Grund', async () => {
  const displaysPage = await import('../public/settings/pages/admin-displays.ts');
  const display = { id: 8, display_name: 'Flur' };
  const pairedHtml = displaysPage.__test.renderDevice(display, { id: 1, label: 'Kueche', last_seen_at: null, revoked_at: null });
  const revokedHtml = displaysPage.__test.renderDevice(display, { id: 2, label: 'Alt', last_seen_at: null, revoked_at: '2026-10-01T08:00:00Z' });

  assert.match(pairedHtml, /class="settings-member"/);
  assert.match(pairedHtml, /class="settings-member__info"/);
  assert.match(pairedHtml, /<button type="button" class="row-action" aria-label="settings\.displayRevokeDevice" data-display-revoke="8" data-device="1"><i data-lucide="ban" aria-hidden="true"><\/i><\/button>/);
  assert.doesNotMatch(pairedHtml, /data-display-remove-device|btn--secondary|btn--ghost|settings-members__item/);

  assert.match(revokedHtml, /class="settings-member"/);
  assert.match(revokedHtml, /class="row-action row-action--more/);
  assert.match(revokedHtml, /data-display-remove-device="8"/);
  assert.match(revokedHtml, /data-device="2"/);
  assert.match(revokedHtml, /popover-menu__item--danger/);
  assert.doesNotMatch(revokedHtml, /data-display-revoke|btn--secondary|btn--ghost|settings-members__item/);

  const source = read('../public/settings/pages/admin-displays.ts');
  const handler = source.slice(source.indexOf("closest('[data-display-remove-device]')"), source.indexOf("closest('[data-display-delete]')"));
  const call = handler.slice(handler.indexOf('confirmModal('), handler.indexOf('api.post('));
  assert.match(call, /danger: true/);
  assert.match(call, /detail: t\('settings\.displayRemoveDeviceDetail'\)/);
  assert.match(handler, /\/devices\/\$\{remove\.dataset\.device\}\/remove`/);
  assert.match(handler, /reason === 'display_device_active'/);
  assert.match(handler, /settings\.displayRemoveDeviceActive/);
  assert.match(source, /installPopoverMenus\(list\)/);
  assert.match(source, /class="settings-members row-divided"/);
});

test('earliestActiveTokenExpiry: waehlt den naechsten kuenftigen Ablauf aktiver Tokens', () => {
  assert.equal(typeof page.earliestActiveTokenExpiry, 'function');
  assert.equal(page.MAX_TIMEOUT_MS, 2_147_483_647);
  const items = [
    { id: 1, expires_at: null, revoked_at: null, active: true },
    { id: 2, expires_at: '2026-10-06T12:00:00Z', revoked_at: null, active: true },
    { id: 3, expires_at: '2026-10-06T12:05:00Z', revoked_at: '2026-10-06T11:00:00Z', active: false },
    { id: 4, expires_at: '2026-10-06T12:02:00Z', revoked_at: null, active: false },
    { id: 5, expires_at: '2026-10-06T12:10:00Z', revoked_at: null, active: true },
    { id: 6, expires_at: '2026-10-06T12:03:00Z', revoked_at: null, active: true },
    { id: 7, expires_at: 'not-a-date', revoked_at: null, active: true },
  ];
  assert.equal(page.earliestActiveTokenExpiry(items, NOW), Date.parse('2026-10-06T12:03:00Z'));
  assert.equal(page.earliestActiveTokenExpiry(items.slice(0, 4), NOW), null);
});

test('bindTokenFreshness: Timer, 32-Bit-Clamp, visibilitychange, Cleanup und Stale-Guard', async () => {
  assert.equal(typeof page.__test.bindTokenFreshness, 'function');
  /**
   * @param {any[]} initial
   * @param {(path: string) => Promise<any>} apiGet
   */
  const makeHarness = (initial, apiGet) => {
    const container = fakeContainer();
    const list = /** @type {MiniElement & { isConnected: boolean }} */ (container.nodes['#api-token-list']);
    list.isConnected = true;
    let currentTime = NOW;
    let tokens = [...initial];
    let nextTimerId = 1;
    /** @type {Map<number, { fn: () => void, delay: number }>} */
    const timers = new Map();
    /** @type {Map<string, () => void>} */
    const listeners = new Map();
    const doc = {
      visibilityState: 'hidden',
      addEventListener: (/** @type {string} */ type, /** @type {() => void} */ fn) => { listeners.set(type, fn); },
      removeEventListener: (/** @type {string} */ type, /** @type {() => void} */ fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
    };
    const ctrl = page.__test.bindTokenFreshness(container, {
      list,
      getTokens: () => tokens,
      setTokens: (/** @type {any[]} */ next) => { tokens = next; },
      apiGet,
      doc,
      now: () => currentTime,
      schedule: (/** @type {() => void} */ fn, /** @type {number} */ delay) => {
        const id = nextTimerId++;
        timers.set(id, { fn, delay });
        return id;
      },
      cancel: (/** @type {unknown} */ id) => { timers.delete(/** @type {number} */ (id)); },
    });
    return {
      container,
      list,
      doc,
      timers,
      listeners,
      ctrl,
      getTokens: () => tokens,
      setTokens: (/** @type {any[]} */ next) => { tokens = next; },
      setTime: (/** @type {number} */ value) => { currentTime = value; },
    };
  };

  // Far-future expiry is clamped to MAX_TIMEOUT_MS and reschedules without fetching.
  const farExpiry = new Date(NOW + page.MAX_TIMEOUT_MS + 10_000).toISOString();
  let calls = 0;
  const far = makeHarness([{ ...TOKENS[0], id: 10, expires_at: farExpiry, active: true }], async () => {
    calls += 1;
    return { data: [] };
  });
  assert.equal(far.timers.size, 1);
  const firstFar = [...far.timers.values()][0];
  assert.equal(firstFar.delay, page.MAX_TIMEOUT_MS);
  far.setTime(NOW + page.MAX_TIMEOUT_MS);
  far.timers.clear();
  firstFar.fn();
  assert.equal(calls, 0);
  assert.equal([...far.timers.values()][0].delay, 10_000);
  far.ctrl.dispose();
  assert.equal(far.timers.size, 0);
  assert.equal(far.listeners.size, 0);

  // Exact expiry refreshes, moves token to inactive, and skips clock-skewed <= now tokens.
  const soonIso = new Date(NOW + 5_000).toISOString();
  const nextIso = new Date(NOW + 20_000).toISOString();
  let step = 0;
  const expiry = makeHarness([
    { ...TOKENS[0], id: 20, name: 'Bald', expires_at: soonIso, active: true },
    { ...TOKENS[0], id: 21, name: 'Spaeter', expires_at: nextIso, active: true },
  ], async () => {
    step += 1;
    return {
      data: [
        { ...TOKENS[0], id: 20, name: 'Bald', expires_at: soonIso, active: false },
        { ...TOKENS[0], id: 21, name: 'Spaeter', expires_at: nextIso, active: true },
      ],
    };
  });
  assert.equal([...expiry.timers.values()][0].delay, 5_000);
  expiry.setTime(NOW + 5_000);
  const soonTimer = [...expiry.timers.values()][0];
  expiry.timers.clear();
  soonTimer.fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(step, 1);
  assert.deepEqual(ids(expiry.container.nodes['#api-token-list'].innerHTML, 'data-api-token-id'), [21]);
  assert.deepEqual(ids(expiry.container.nodes['#api-token-inactive-list']?.innerHTML ?? '', 'data-api-token-id'), [20]);
  assert.equal([...expiry.timers.values()][0].delay, 15_000);
  expiry.ctrl.dispose();

  // Browser clock ahead of server (active: true with expires_at <= now): asked again, but never in a tight loop.
  let skewCalls = 0;
  const skewed = makeHarness([
    { ...TOKENS[0], id: 22, expires_at: soonIso, active: true },
  ], async () => {
    skewCalls += 1;
    return { data: [{ ...TOKENS[0], id: 22, expires_at: soonIso, active: true }] };
  });
  skewed.setTime(NOW + 5_000);
  const skewTimer = [...skewed.timers.values()][0];
  skewed.timers.clear();
  skewTimer.fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(skewCalls, 1);
  /** @type {number[]} */
  const waits = [];
  for (let time = NOW + 5_000; skewed.timers.size; ) {
    const [retry] = skewed.timers.values();
    waits.push(retry.delay);
    skewed.timers.clear();
    skewed.setTime(time += retry.delay);
    retry.fn();
    await new Promise((r) => setImmediate(r));
  }
  assert.deepEqual(waits, Array(page.MAX_RETRIES).fill(page.RETRY_MS));
  assert.equal(skewCalls, 1 + page.MAX_RETRIES);
  skewed.ctrl.dispose();

  // A failed read is tried again, and an open row menu waits for the next read instead of being drawn away.
  let reads = 0;
  const late = makeHarness([{ ...TOKENS[0], id: 23, expires_at: soonIso, active: true }], async () => {
    reads += 1;
    if (reads === 1) throw new Error('offline');
    return { data: [{ ...TOKENS[0], id: 23, expires_at: soonIso, active: false }] };
  });
  const fire = async () => {
    const [timer] = late.timers.values();
    late.timers.clear();
    late.setTime(NOW + 5_000 + reads * page.RETRY_MS);
    timer.fn();
    await new Promise((r) => setImmediate(r));
  };
  await fire();
  late.container.nodes[':popover-open'] = /** @type {any} */ ({});
  await fire();
  assert.equal(late.getTokens()[0].active, true, 'the open menu keeps its row');
  delete late.container.nodes[':popover-open'];
  let kept = 0;
  /** @type {any} */ (globalThis).__renderKeepingFocus = () => { kept += 1; };
  // The focus sits on "Revoke" of the row that is about to move to the other list.
  let rowFocus = 0;
  /** @type {any} */ (late.doc).activeElement = { closest: () => ({ dataset: { apiTokenId: '23' } }) };
  late.container.nodes['[data-api-token-id="23"] button'] = /** @type {any} */ ({ focus: () => { rowFocus += 1; } });
  await fire();
  delete /** @type {any} */ (globalThis).__renderKeepingFocus;
  assert.equal(kept, 1, 'the redraw carries the focus');
  assert.equal(rowFocus, 1, 'a row that moved keeps the focus on its own button');
  assert.equal(reads, 3);
  assert.equal(late.getTokens()[0].active, false);
  assert.equal(late.timers.size, 0);
  late.ctrl.dispose();

  // visibilitychange only fetches when visible, and out-of-order responses lose to newer ones.
  /** @type {Array<(value: any) => void>} */
  const pending = [];
  const vis = makeHarness([{ ...TOKENS[0], id: 30, expires_at: null, active: true }], () => new Promise((resolve) => {
    pending.push(resolve);
  }));
  vis.doc.visibilityState = 'hidden';
  vis.listeners.get('visibilitychange')?.();
  assert.equal(pending.length, 0);
  vis.doc.visibilityState = 'visible';
  vis.listeners.get('visibilitychange')?.();
  vis.listeners.get('visibilitychange')?.();
  assert.equal(pending.length, 2);
  pending[1]({ data: [{ ...TOKENS[0], id: 31, name: 'Neu', expires_at: null, active: true }] });
  await new Promise((r) => setImmediate(r));
  pending[0]({ data: [{ ...TOKENS[0], id: 32, name: 'Alt', expires_at: null, active: true }] });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ids(vis.container.nodes['#api-token-list'].innerHTML, 'data-api-token-id'), [31]);

  // Local mutation sync invalidates an in-flight GET.
  vis.listeners.get('visibilitychange')?.();
  assert.equal(pending.length, 3);
  vis.setTokens([{ ...TOKENS[0], id: 33, name: 'Lokal', expires_at: null, active: true }]);
  vis.ctrl.sync();
  pending[2]({ data: [{ ...TOKENS[0], id: 34, name: 'Veraltet', expires_at: null, active: true }] });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(vis.getTokens().map((t) => t.id), [33]);

  // Detached container cleans up and ignores late responses.
  vis.listeners.get('visibilitychange')?.();
  assert.equal(pending.length, 4);
  vis.list.isConnected = false;
  pending[3]({ data: [{ ...TOKENS[0], id: 35, name: 'Weg', expires_at: null, active: true }] });
  await new Promise((r) => setImmediate(r));
  assert.equal(vis.listeners.size, 0);
  assert.deepEqual(vis.getTokens().map((t) => t.id), [33]);
});

/**
 * Harness for the #3709 freshness gaps. Timers and the document are stand-ins,
 * same as the suite above.
 * @param {any[]} initial
 * @param {(path: string) => Promise<any>} apiGet
 */
function freshnessHarness(initial, apiGet) {
  const container = fakeContainer();
  const list = /** @type {MiniElement & { isConnected: boolean }} */ (container.nodes['#api-token-list']);
  list.isConnected = true;
  /** @type {Map<string, Set<(event?: any) => void>>} */
  const containerListeners = new Map();
  container.addEventListener = (/** @type {string} */ type, /** @type {(event?: any) => void} */ fn) => {
    if (!containerListeners.has(type)) containerListeners.set(type, new Set());
    containerListeners.get(type)?.add(fn);
  };
  container.removeEventListener = (/** @type {string} */ type, /** @type {(event?: any) => void} */ fn) => {
    containerListeners.get(type)?.delete(fn);
  };
  let currentTime = NOW;
  let tokens = [...initial];
  let nextTimerId = 1;
  /** @type {Map<number, { fn: () => void, delay: number }>} */
  const timers = new Map();
  /** @type {Map<string, Set<() => void>>} */
  const listeners = new Map();
  const body = { id: '' };
  const doc = {
    visibilityState: 'visible',
    activeElement: /** @type {any} */ (null),
    body,
    overlay: /** @type {any} */ (null),
    querySelector(/** @type {string} */ selector) {
      return selector === '.modal-overlay' ? this.overlay : null;
    },
    addEventListener: (/** @type {string} */ type, /** @type {() => void} */ fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(fn);
    },
    removeEventListener: (/** @type {string} */ type, /** @type {() => void} */ fn) => {
      listeners.get(type)?.delete(fn);
    },
  };
  const ctrl = page.__test.bindTokenFreshness(container, {
    list,
    getTokens: () => tokens,
    setTokens: (/** @type {any[]} */ next) => { tokens = next; },
    apiGet,
    doc,
    now: () => currentTime,
    schedule: (/** @type {() => void} */ fn, /** @type {number} */ delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    cancel: (/** @type {unknown} */ id) => { timers.delete(/** @type {number} */ (id)); },
  });
  return {
    container,
    containerListeners,
    doc,
    timers,
    ctrl,
    getTokens: () => tokens,
    setTime: (/** @type {number} */ value) => { currentTime = value; },
    fireContainer(/** @type {string} */ type, /** @type {any} */ event) {
      for (const fn of containerListeners.get(type) ?? []) fn(event);
    },
    fireDoc(/** @type {string} */ type) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
}

test('bindTokenFreshness: a replaced retry timer does not spend the budget (#3709)', async () => {
  const soonIso = new Date(NOW + 5_000).toISOString();
  let calls = 0;
  const harness = freshnessHarness([
    { ...TOKENS[0], id: 40, expires_at: soonIso, active: true },
  ], async () => {
    calls += 1;
    return { data: [{ ...TOKENS[0], id: 40, expires_at: soonIso, active: true }] };
  });
  // The browser clock is already past the expiry, and the server still calls the token active.
  harness.setTime(NOW + 5_000);
  harness.ctrl.sync();
  assert.equal(harness.timers.size, 1);
  assert.equal([...harness.timers.values()][0].delay, page.RETRY_MS);
  for (let i = 0; i < page.MAX_RETRIES; i += 1) harness.ctrl.sync();
  assert.equal(calls, 0, 'replacing the timer sends no request');
  assert.equal(harness.timers.size, 1, 'the retry is still planned after local changes');
  const [retry] = harness.timers.values();
  harness.timers.clear();
  harness.setTime(NOW + 5_000 + retry.delay);
  retry.fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 1, 'the retry runs once the timer actually fires');
  harness.ctrl.dispose();
});

test('bindTokenFreshness: a change held back by an open row menu is read again (#3709)', async () => {
  let reads = 0;
  const harness = freshnessHarness([
    { ...TOKENS[0], id: 50, expires_at: null, active: true },
  ], async () => {
    reads += 1;
    return {
      data: [
        { ...TOKENS[0], id: 50, expires_at: null, active: true },
        { ...TOKENS[0], id: 51, name: 'Neu', expires_at: null, active: true },
      ],
    };
  });
  harness.container.nodes[':popover-open'] = /** @type {any} */ ({});
  harness.fireDoc('visibilitychange');
  await new Promise((r) => setImmediate(r));
  assert.equal(reads, 1);
  assert.deepEqual(harness.getTokens().map((token) => token.id), [50], 'the open menu keeps the list');
  assert.equal(harness.timers.size, 1, 'a held-back change plans another read');
  delete harness.container.nodes[':popover-open'];
  const [retry] = harness.timers.values();
  harness.timers.clear();
  harness.setTime(NOW + retry.delay);
  retry.fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(reads, 2);
  assert.deepEqual(harness.getTokens().map((token) => token.id), [50, 51]);
  harness.ctrl.dispose();
});

test('bindTokenFreshness: cancelling a confirmation after a redraw returns focus to the row (#3709)', async () => {
  const soonIso = new Date(NOW + 5_000).toISOString();
  const harness = freshnessHarness([
    { ...TOKENS[0], id: 60, name: 'Bald', expires_at: soonIso, active: true },
  ], async () => ({
    data: [{ ...TOKENS[0], id: 60, name: 'Bald', expires_at: soonIso, active: false }],
  }));
  let rowFocus = 0;
  harness.container.nodes['[data-api-token-id="60"] button'] = /** @type {any} */ ({
    focus: () => { rowFocus += 1; },
  });
  // The confirmation opened from this row. Focus then moved into the dialog.
  harness.fireContainer('focusin', {
    target: { closest: () => ({ dataset: { apiTokenId: '60' } }) },
  });
  harness.doc.overlay = {};
  harness.doc.activeElement = { closest: () => null };
  harness.doc.visibilityState = 'visible';
  harness.fireDoc('visibilitychange');
  await new Promise((r) => setImmediate(r));
  assert.equal(harness.getTokens()[0].active, false);
  assert.equal(rowFocus, 0, 'the open dialog keeps the focus');
  // Cancel restores the remembered button, which the redraw removed, so focus falls to the page root.
  harness.doc.overlay = null;
  harness.doc.activeElement = { id: 'main-content' };
  harness.fireDoc('focusin');
  assert.equal(rowFocus, 1, 'cancelling returns the focus to the row');
  harness.ctrl.dispose();
});

test('jeder neue Satz steht in jeder Sprache, uebersetzt und ohne Gedankenstrich', () => {
  const KEYS = [
    'apiTokensInactiveTitle', 'apiTokensInactiveHint', 'apiTokensNoneActive', 'apiTokenRemove',
    'apiTokenRemoveConfirm', 'apiTokenRemoveDetail', 'apiTokenRemovedToast', 'apiTokenRemoveActive',
    'displayRemoveDevice', 'displayRemoveDeviceConfirm', 'displayRemoveDeviceDetail', 'displayRemoveDeviceActive',
  ];
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 26, `zu wenige Sprachdateien gelesen (${files.length})`);
  const settings = Object.fromEntries(files.map((name) => [name, JSON.parse(readFileSync(new URL(name, dir), 'utf8')).settings]));
  for (const key of KEYS) {
    for (const name of files) {
      const text = settings[name][key];
      assert.ok(typeof text === 'string' && text.trim(), `${name}: settings.${key} fehlt`);
      assert.doesNotMatch(text, /[–—]|\[de:/, `${name}: settings.${key}`);
      if (name === 'de.json' || name === 'en.json') continue;
      assert.notEqual(text, settings['de.json'][key], `${name}: settings.${key} ist der deutsche Satz`);
      assert.notEqual(text, settings['en.json'][key], `${name}: settings.${key} ist der englische Satz`);
    }
    // Die Rueckfrage nennt das Token beim Namen - in jeder Sprache.
    if (key === 'apiTokenRemoveConfirm') {
      for (const name of files) assert.match(settings[name][key], /\{\{name\}\}/, `${name}: {{name}} fehlt`);
    }
  }
});
