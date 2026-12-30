/**
 * Test: Die offenen Artikel einer Liste an einen Webhook (#2502)
 * Zweck: Der Weg nach draussen hatte keine einzige Probe. Festgenagelt wird -
 *        - die Adresse ist admin-only im SCHREIBEN und im LESEN, ueber ihre
 *          eigene Route GET/PUT /api/v1/shopping/webhook, ausserhalb von
 *          /preferences (Review): eine Webhook-Adresse ist oft selbst der
 *          Zugang, und jedes Mitglied bekommt dort nur das Flag
 *          `shopping_webhook_configured`
 *        - sie wird validiert: keine Adresse, ein anderes Schema -> 400
 *        - `null`/`''` loescht sie
 *        - die Absagen der Route mit ihren Gruenden:
 *          `shopping_webhook_unconfigured`, `nothing_open` und
 *          `shopping_webhook_private_network`
 *        - die Form der Nutzlast: { list: {id,name}, items: [...], sentAt },
 *          und dass nur die OFFENEN Artikel darin stehen
 *        - der SSRF-Schutz greift wirklich: ein Ziel im eigenen Netz wird ohne
 *          NOTIFICATION_ALLOW_PRIVATE_NETWORK abgewiesen - gegen den echten
 *          Guard, nicht gegen einen eingesetzten Lookup
 *        - ein erreichtes Ziel, das selbst mit 4xx/5xx antwortet, ist 502 mit
 *          seinem eigenen Status in der Meldung, nicht demselben "nicht
 *          erreichbar" wie ein echter Netzwerkfehler
 * Ausführen: npm run test:shopping-webhook
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'shopping-webhook-test-secret';
process.env.DB_PATH = ':memory:';
// Der Guard liest zur Laufzeit; der Default dieser Probe ist AUS.
delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { register } from 'node:module';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

register('./test-browser-loader.mjs', import.meta.url);

const dbmod = await import('../server/db.js');
const { CASE_MESSAGES } = await import('../public/utils/friendly-error.ts');
const { default: shoppingRouter, __setWebhookTimeoutForTests, __test: shoppingInternals } = await import('../server/routes/shopping/index.ts');
const { default: preferencesRouter } = await import('../server/routes/preferences.js');
const { requireAuth } = await import('../server/auth.js');
const { tokenAccessRequirement, tokenAllows } = await import('../server/scopes.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const db = dbmod.get();

const ADMIN = db.prepare(
  "INSERT INTO users (username, display_name, password_hash, avatar_color, role) VALUES ('a','Admin','x','#FF3B30','admin')",
).run().lastInsertRowid;
const MEMBER = db.prepare(
  "INSERT INTO users (username, display_name, password_hash, avatar_color, role) VALUES ('m','Member','x','#34C759','member')",
).run().lastInsertRowid;

let actor = { id: ADMIN, role: 'admin' };
const app = express();
app.use(express.json());
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  req.session = { userId: actor.id, role: actor.role };
  next();
});
app.use('/api/v1/preferences', preferencesRouter);
app.use('/api/v1/shopping', shoppingRouter);
// validateRequest() refuses an undocumented body by throwing (HttpError), so
// the app needs the real error handler - without it, Express's own default
// HTML error page answers instead of the documented 400 JSON (#2509-Review,
// Punkt 2: {} on PUT jetzt abgewiesen, weil url Pflicht im Schema ist).
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}`)));

// Eine zweite App, echter Token-Pfad: `requireAuth` authentifiziert das
// Bearer-Token wirklich, und die Nachbildung von `tokenScopeGate`
// (server/index.js) prueft Modul-Scope VOR der Route - wie in Produktion.
// Zweck: die Adresse ist admin-only ueber `isAdminRequest` (Rolle), der
// Scope-Gate ist eine ZWEITE, unabhaengige Schranke (Modul `shopping`). Ein
// auf `shopping` beschraenktes Token loest die Rollenschranke nicht auf - es
// bleibt dabei, wer das Subjekt des Tokens ist.
const tokenApp = express();
tokenApp.use(express.json());
tokenApp.use(requireAuth);
tokenApp.use('/api/v1', (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
  if (req.authScopes == null) return next();
  const { moduleKey, access } = tokenAccessRequirement(req.path, req.method);
  if (tokenAllows(req.authScopes, moduleKey, access)) return next();
  return res.status(403).json({ error: 'Token scope does not permit this operation.', code: 403 });
});
tokenApp.use('/api/v1/shopping', shoppingRouter);
const tokenServer = tokenApp.listen(0, '127.0.0.1');
const tokenBaseUrl = await new Promise((r) => tokenServer.on('listening', () => r(`http://127.0.0.1:${/** @type {any} */ (tokenServer.address()).port}`)));

/** @param {string} credential @param {{ subject?: number, scopes?: string[]|null }} [opts] */
function mintToken(credential, { subject = ADMIN, scopes = null } = {}) {
  db.prepare(`
    INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id, scopes)
    VALUES (?, ?, 'yuvomi_test', ?, ?, ?)
  `).run(`token-${credential}`, crypto.createHash('sha256').update(credential).digest('hex'),
    ADMIN, subject, scopes === null ? null : JSON.stringify(scopes));
  return credential;
}

async function callWithToken(/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ credential, /** @type {any} */ body = undefined) {
  const res = await fetch(`${tokenBaseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${credential}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** Das Ziel des Webhooks: ein echter Server, der mitschreibt, was ankommt. */
/** @type {any[]} */
const received = [];
const target = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    received.push({ method: req.method, contentType: req.headers['content-type'], body });
    res.writeHead(200).end('ok');
  });
});
await new Promise((r) => target.listen(0, '127.0.0.1', r));
const targetUrl = `http://127.0.0.1:${/** @type {any} */ (target.address()).port}/hook`;

test.after(() => { server.close(); target.close(); tokenServer.close(); });

const asAdmin  = { id: ADMIN,  role: 'admin' };
const asMember = { id: MEMBER, role: 'member' };

/** Die Versandschranke gilt je IP, und in dieser Suite kommen alle Faelle von derselben (test-shopping-send.js). */
function resetSendLimiter() {
  for (const key of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    try { shoppingInternals.sendListLimiter.resetKey(key); } catch { /* Schluessel unbekannt */ }
  }
}

async function call(/** @type {any} */ method, /** @type {any} */ path, { as, body } = {}) {
  if (as) actor = as;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const setUrl = (/** @type {any} */ value, as = asAdmin) =>
  call('PUT', '/api/v1/shopping/webhook', { as, body: { url: value } });

/** Eine Liste mit den angegebenen Artikeln; `checked` kommt abgehakt hinein. */
function seedList(/** @type {any} */ name, /** @type {any} */ items) {
  const listId = db.prepare('INSERT INTO shopping_lists (name, created_by) VALUES (?, ?)').run(name, ADMIN).lastInsertRowid;
  for (const [i, item] of items.entries()) {
    db.prepare(`
      INSERT INTO shopping_items (list_id, name, quantity, category, is_checked, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(listId, item.name, item.quantity ?? null, item.category ?? 'Sonstiges',
      item.checked ? 1 : 0, i);
  }
  return listId;
}

// --------------------------------------------------------
// Die Adresse: ihre eigene Route, ausserhalb von /preferences
// --------------------------------------------------------

test('GET/PUT /shopping/webhook: ein Mitglied darf weder lesen noch schreiben', async () => {
  const putR = await call('PUT', '/api/v1/shopping/webhook', { as: asMember, body: { url: 'https://example.com/hook' } });
  assert.equal(putR.status, 403);
  assert.equal(putR.body.reason, 'admin_required');

  const getR = await call('GET', '/api/v1/shopping/webhook', { as: asMember });
  assert.equal(getR.status, 403);
  assert.equal(getR.body.reason, 'admin_required');

  const after = await call('GET', '/api/v1/shopping/webhook', { as: asAdmin });
  assert.equal(after.body.data.url, null, 'der abgewiesene PUT hat nichts geschrieben');
});

// --------------------------------------------------------
// Ein auf `shopping` beschraenktes Token (Review #2509)
// --------------------------------------------------------

test('ein auf shopping:write beschraenktes Token eines Mitglieds erreicht die Adresse trotzdem nicht', async () => {
  // Der Scope-Gate (server/index.js) prueft nur das Modul - `shopping:write`
  // deckt /shopping/webhook formal ab. Die Rollenschranke der Route
  // (isAdminRequest) ist eine ZWEITE, unabhaengige Grenze: das Subjekt des
  // Tokens ist hier ein Mitglied, also bleibt es bei 403 admin_required, genau
  // wie am Session-Pfad oben.
  const credential = mintToken('shopping-member-token', { subject: MEMBER, scopes: ['shopping:write'] });
  const putR = await callWithToken('PUT', '/api/v1/shopping/webhook', credential, { url: 'https://example.com/hook' });
  assert.equal(putR.status, 403);
  assert.equal(putR.body.reason, 'admin_required');

  const getR = await callWithToken('GET', '/api/v1/shopping/webhook', credential);
  assert.equal(getR.status, 403);
  assert.equal(getR.body.reason, 'admin_required');
});

test('ein auf shopping:write beschraenktes Token der Adminperson erreicht die Adresse trotzdem nicht', async () => {
  // Gegenprobe zur vorherigen Runde (#2509-Review, Punkt 5): ein Token mit
  // `shopping:write` ist typischerweise fuer eine Integration ausgestellt, die
  // Artikel abhakt - nicht fuer die Verwaltung des Haushalts. Es soll die
  // Home-Assistant- oder n8n-Adresse weder lesen noch umbiegen koennen, auch
  // wenn das Token auf die Adminperson lautet. Anders als beim Mitglied oben
  // greift hier nicht die Rollenschranke (`admin_required`), sondern die
  // 'administer'-Regel selbst (server/authorize/modules.ts): ein gescoptes
  // Token eines Admin-Accounts bekommt `scope` - requireAdmin blockt es also
  // schon vor dem Handler, mit der Absage des allgemeinen Scope-Gates.
  const credential = mintToken('shopping-admin-token', { subject: ADMIN, scopes: ['shopping:write'] });
  const putR = await callWithToken('PUT', '/api/v1/shopping/webhook', credential, { url: 'https://example.com/hook' });
  assert.equal(putR.status, 403);
  assert.equal(putR.body.error, 'Token scope does not permit this operation.');

  const getR = await callWithToken('GET', '/api/v1/shopping/webhook', credential);
  assert.equal(getR.status, 403);
  assert.equal(getR.body.error, 'Token scope does not permit this operation.');
});

test('ein auf shopping:read beschraenktes Token der Adminperson liest die Adresse trotzdem nicht', async () => {
  // Dieselbe Absage wie bei shopping:write oben, jetzt am LESENDEN Scope: ein
  // `shopping:read`-Token deckt GET /shopping/webhook am Scope-Gate formal ab,
  // bleibt aber ein Integrations-Token, kein Verwaltungszugang - requireAdmin
  // blockt es mit derselben allgemeinen Scope-Absage.
  const credential = mintToken('shopping-read-admin-token', { subject: ADMIN, scopes: ['shopping:read'] });
  const getR = await callWithToken('GET', '/api/v1/shopping/webhook', credential);
  assert.equal(getR.status, 403);
  assert.equal(getR.body.error, 'Token scope does not permit this operation.');
});

test('ein auf health:write beschraenktes Token der Adminperson erreicht die Adresse gar nicht erst', async () => {
  // Die Gegenprobe zu beiden Faellen oben: ein falsches Modul wird schon am
  // Scope-Gate abgewiesen, bevor die Rollenschranke der Route ueberhaupt
  // gefragt wird.
  const credential = mintToken('health-admin-token', { subject: ADMIN, scopes: ['health:write'] });
  const putR = await callWithToken('PUT', '/api/v1/shopping/webhook', credential, { url: 'https://example.com/hook' });
  assert.equal(putR.status, 403);
  assert.equal(putR.body.error, 'Token scope does not permit this operation.');
});

test('GET /shopping/webhook: nur die Adminperson bekommt die Adresse; GET /preferences gibt jedem nur das Flag', async () => {
  await setUrl('https://example.com/hook', asAdmin);

  const admin = await call('GET', '/api/v1/shopping/webhook', { as: asAdmin });
  assert.equal(admin.status, 200);
  assert.equal(admin.body.data.url, 'https://example.com/hook');

  // DAS IST DER PUNKT: eine Webhook-Adresse ist oft selbst das Geheimnis, und
  // /preferences traegt sie unter keiner Rolle - nur die Tatsache.
  const adminPrefs = await call('GET', '/api/v1/preferences', { as: asAdmin });
  assert.ok(!('shopping_webhook_url' in adminPrefs.body.data), '/preferences traegt die Adresse auch der Adminperson nicht mehr');
  assert.equal(adminPrefs.body.data.shopping_webhook_configured, true);

  const memberPrefs = await call('GET', '/api/v1/preferences', { as: asMember });
  assert.ok(!('shopping_webhook_url' in memberPrefs.body.data));
  assert.equal(memberPrefs.body.data.shopping_webhook_configured, true,
    'die Tatsache bekommt es: nur daran haengt der Menuepunkt der Liste');
});

test('PUT /shopping/webhook: ungueltige Adressen werden abgewiesen', async () => {
  await setUrl('https://example.com/hook', asAdmin);
  for (const invalid of ['keine-adresse', 'ftp://example.com/hook', 'javascript:alert(1)']) {
    const r = await setUrl(invalid, asAdmin);
    assert.equal(r.status, 400, `${invalid} muss 400 sein`);
  }
  const after = await call('GET', '/api/v1/shopping/webhook', { as: asAdmin });
  assert.equal(after.body.data.url, 'https://example.com/hook', 'unveraendert');
});

test('PUT /shopping/webhook: die abgewiesene Adresse nennt ihren Grund (#1909)', async () => {
  // DER SERVER BENENNT DEN FALL, DIE APP BESITZT DEN SATZ. Ohne `reason` bliebe
  // der Oberflaeche nur der Allgemeinsatz - und den Text des Servers zu zeigen
  // verbietet test:frontend-audit (die Seite steht dort auf 0). Der Grund hat
  // in CASE_MESSAGES (utils/friendly-error.ts) seinen Schluessel.
  const r = await setUrl('keine-adresse', asAdmin);
  assert.equal(r.status, 400);
  assert.equal(r.body.reason, 'shopping_webhook_url_invalid');

  assert.equal(CASE_MESSAGES.get('shopping_webhook_url_invalid'), 'settings.shoppingWebhookUrlInvalid',
    'der Grund braucht seinen Satz in CASE_MESSAGES, sonst zeigt die Seite den Allgemeinsatz');

  const { readFileSync } = await import('node:fs');
  const locale = JSON.parse(readFileSync('public/locales/en.json', 'utf8'));
  assert.ok(locale.settings.shoppingWebhookUrlInvalid, 'und den Schluessel in den Sprachdateien');
});

test('PUT /shopping/webhook: null und der leere String loeschen die Adresse', async () => {
  for (const clearing of [null, '']) {
    await setUrl('https://example.com/hook', asAdmin);
    const r = await setUrl(clearing, asAdmin);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.url, null);
    const after = await call('GET', '/api/v1/shopping/webhook', { as: asAdmin });
    assert.equal(after.body.data.url, null,
      `${JSON.stringify(clearing)} loescht die Adresse, und GET antwortet null (nicht '')`);
    const prefs = await call('GET', '/api/v1/preferences', { as: asAdmin });
    assert.equal(prefs.body.data.shopping_webhook_configured, false);
  }
});

test('PUT /shopping/webhook: {} loescht die Adresse nicht - url ist Pflicht im Schema (#2509-Review, Punkt 2)', async () => {
  // Vorher antwortete ein Tippfehler im Feldnamen ("urll" statt "url") mit 200
  // und loeschte die Adresse: { url: rawUrl } = req.body destrukturierte zu
  // undefined, und das zaehlte als "loeschen". `url` ist jetzt im OpenAPI-
  // Schema Pflicht, also weist validateRequest() einen Koerper ohne das Feld
  // schon vorher mit 400 ab.
  await setUrl('https://example.com/hook', asAdmin);
  const r = await call('PUT', '/api/v1/shopping/webhook', { as: asAdmin, body: {} });
  assert.equal(r.status, 400);
  const after = await call('GET', '/api/v1/shopping/webhook', { as: asAdmin });
  assert.equal(after.body.data.url, 'https://example.com/hook', 'unveraendert');
});

test('PUT /shopping/webhook: ein Mitglied mit ungueltigem Koerper bekommt 403, nicht 400 (#2509-Review, Punkt 1)', async () => {
  // requireAdmin steht jetzt vor validateRequest() - ein Mitglied darf nicht
  // erst aus dem Inhalt seines Koerpers lernen, dass die Route admin-only ist.
  const r = await call('PUT', '/api/v1/shopping/webhook', { as: asMember, body: { url: 123 } });
  assert.equal(r.status, 403);
  assert.equal(r.body.reason, 'admin_required');
});

// --------------------------------------------------------
// Die Absagen der Route
// --------------------------------------------------------

test('POST send-webhook: ohne eingerichtete Adresse 422 shopping_webhook_unconfigured', async () => {
  await setUrl(null, asAdmin);
  const listId = seedList('ohne Ziel', [{ name: 'Milch' }]);
  const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
  assert.equal(r.status, 422);
  assert.equal(r.body.reason, 'shopping_webhook_unconfigured');
});

test('POST send-webhook: ohne offene Artikel 422 nothing_open', async () => {
  process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK = 'true';
  try {
    await setUrl(targetUrl, asAdmin);
    const listId = seedList('alles abgehakt', [{ name: 'Milch', checked: true }]);
    const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
    assert.equal(r.status, 422);
    assert.equal(r.body.reason, 'nothing_open');
  } finally {
    delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;
  }
});

test('POST send-webhook: eine unbekannte Liste ist 404', async () => {
  await setUrl(targetUrl, asAdmin);
  const r = await call('POST', '/api/v1/shopping/999999/send-webhook', { as: asMember, body: {} });
  assert.equal(r.status, 404);
  assert.equal(r.body.reason, 'shopping_list_not_found');
});

// --------------------------------------------------------
// Der SSRF-Schutz
// --------------------------------------------------------

test('POST send-webhook: ein Ziel im eigenen Netz wird abgewiesen, mit eigenem Grund', async () => {
  // GEGEN DEN ECHTEN GUARD, nicht gegen einen eingesetzten Lookup: die Route
  // ruft guardedFetch ohne `lookup`, also entscheidet createGuardedLookup -
  // und 127.0.0.1 ist eine blockierte Adresse (utils/ssrf.js).
  assert.equal(process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK, undefined,
    'die Vorbedingung dieser Probe: der Schalter ist AUS');
  await setUrl(targetUrl, asAdmin);
  const listId = seedList('LAN-Ziel', [{ name: 'Milch' }]);

  const before = received.length;
  const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
  assert.equal(r.status, 422);
  assert.equal(r.body.reason, 'shopping_webhook_private_network',
    'der haeufigste Fall braucht seinen eigenen Grund - als 502 "nicht erreichbar" '
    + 'sucht der Admin den Fehler beim Ziel');
  assert.equal(received.length, before, 'und es wurde nichts gesendet');
});

test('POST send-webhook: mit dem Opt-in geht derselbe Aufruf durch', async () => {
  // Die Gegenprobe zum Test darueber: ohne sie saehe eine Route, die das Ziel
  // aus einem anderen Grund nie erreicht, genauso aus.
  process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK = 'true';
  try {
    await setUrl(targetUrl, asAdmin);
    const listId = seedList('LAN-Ziel erlaubt', [{ name: 'Milch' }]);
    const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.sent, true);
  } finally {
    delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;
  }
});

// --------------------------------------------------------
// Die Nutzlast
// --------------------------------------------------------

test('POST send-webhook: die Nutzlast traegt nur die offenen Artikel, in der Form der Doku', async () => {
  process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK = 'true';
  try {
    await setUrl(targetUrl, asAdmin);
    const listId = seedList('Wocheneinkauf', [
      { name: 'Milch', quantity: '2 l', category: 'Molkerei' },
      { name: 'Brot', quantity: null, category: 'Backwaren', checked: true },
      { name: 'Apfel', quantity: '6 Stk', category: 'Obst' },
    ]);

    const before = received.length;
    const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.items, 2, 'gezaehlt werden die gesendeten, nicht alle Artikel');
    assert.equal(received.length, before + 1, 'genau eine Anfrage am Ziel');

    const got = received.at(-1);
    assert.equal(got.method, 'POST');
    assert.match(got.contentType, /application\/json/);

    const payload = JSON.parse(got.body);
    assert.deepEqual(payload.list, { id: listId, name: 'Wocheneinkauf' });
    assert.deepEqual(payload.items, [
      { name: 'Milch', quantity: '2 l', category: 'Molkerei' },
      { name: 'Apfel', quantity: '6 Stk', category: 'Obst' },
    ], 'das abgehakte Brot steht NICHT darin, und jeder Artikel traegt genau die drei Felder');
    assert.match(payload.sentAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, 'sentAt ist ein ISO-Zeitpunkt');
  } finally {
    delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;
  }
});

test('POST send-webhook: die Nutzlast folgt der Kategorie-Reihenfolge, nicht nur sort_order (#2509-Review, Should change)', async () => {
  // Die echten, vorab angelegten Kategorien (server/migrations/baseline.sql):
  // 'Backwaren' steht vor 'Tiefkühl'. Die Artikel stehen hier in der
  // umgekehrten Reihenfolge angelegt (Tiefkühl zuerst, sort_order 0), damit
  // ein reines ORDER BY sort_order sie falsch herum sendete.
  process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK = 'true';
  try {
    await setUrl(targetUrl, asAdmin);
    const listId = seedList('Kategorie-Reihenfolge', [
      { name: 'Fischstaebchen', category: 'Tiefkühl' },
      { name: 'Brot', category: 'Backwaren' },
    ]);
    const before = received.length;
    const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const payload = JSON.parse(received[before].body);
    assert.deepEqual(payload.items.map((i) => i.name), ['Brot', 'Fischstaebchen'],
      'Backwaren (sort_order 1) kommt vor Tiefkühl (sort_order 4), trotz spaeterer Anlage');
  } finally {
    delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;
  }
});

test('POST send-webhook: eine Anfrage ganz ohne Koerper wird angenommen (#2509-Review, Should change)', async () => {
  // Die Route liest nie einen Koerper - das Schema verlangte trotzdem einen
  // (jsonBody(null)), und ein echter, bodyloser POST (wie ihn /send-webhook
  // nie braucht, anders als /send mit seinem userId) waere am Schema
  // gescheitert, bevor die Route ueberhaupt lief.
  process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK = 'true';
  try {
    await setUrl(targetUrl, asAdmin);
    const listId = seedList('ohne Koerper', [{ name: 'Milch' }]);
    const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  } finally {
    delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;
  }
});

test('der Aufruf traegt ein Zeitlimit', async () => {
  // Gegen ein echtes, stummes Ziel statt gegen den Quelltext: `safeRequest`
  // bringt von sich aus kein Zeitlimit mit, und ohne eines haelt ein Ziel, das
  // nie antwortet, den Request offen. `__setWebhookTimeoutForTests` setzt die
  // sonst 8 Sekunden lange Frist auf wenige Millisekunden herunter, damit der
  // Test nicht selbst 8 Sekunden braucht.
  const slow = http.createServer(() => { /* nie antworten, nie enden */ });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const slowUrl = `http://127.0.0.1:${/** @type {any} */ (slow.address()).port}/hook`;
  process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK = 'true';
  __setWebhookTimeoutForTests(20);
  try {
    const listId = seedList('Zeitlimit', [{ name: 'Brot' }]);
    await setUrl(slowUrl, asAdmin);
    const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
    assert.equal(r.status, 502, 'ein nie antwortendes Ziel darf den Request nicht offen halten');
  } finally {
    __setWebhookTimeoutForTests();
    delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;
    await new Promise((r) => slow.close(r));
    await setUrl(targetUrl, asAdmin);
  }
});

test('ein Ziel, das selbst mit 4xx/5xx antwortet, ist 502 mit seinem eigenen Status, nicht "nicht erreichbar"', async () => {
  // Gegen ein echtes Ziel, das eine abgelehnte Nutzlast meldet (z.B. der
  // Webhook-Dienst selbst lehnt den Request ab) statt gegen den Quelltext:
  // `response.ok` ist hier false, obwohl das Ziel durchaus erreicht wurde -
  // der Code ist 502 (der Versand ist fehlgeschlagen), aber die Meldung
  // nennt den tatsaechlichen Status des Ziels statt eines generischen Satzes.
  const rejecting = http.createServer((req, res) => { res.writeHead(403).end('forbidden'); });
  await new Promise((resolve) => rejecting.listen(0, '127.0.0.1', () => resolve(undefined)));
  const rejectingUrl = `http://127.0.0.1:${/** @type {any} */ (rejecting.address()).port}/hook`;
  process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK = 'true';
  resetSendLimiter();
  try {
    const listId = seedList('Ziel lehnt ab', [{ name: 'Brot' }]);
    await setUrl(rejectingUrl, asAdmin);
    const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /403/, 'die Meldung nennt den Status, mit dem das Ziel selbst geantwortet hat');
  } finally {
    delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;
    await new Promise((r) => rejecting.close(r));
    await setUrl(targetUrl, asAdmin);
  }
});

test('ein Ziel, das mit 500 antwortet, ist ebenso 502 mit seinem Status', async () => {
  const erroring = http.createServer((req, res) => { res.writeHead(500).end('boom'); });
  await new Promise((resolve) => erroring.listen(0, '127.0.0.1', () => resolve(undefined)));
  const erroringUrl = `http://127.0.0.1:${/** @type {any} */ (erroring.address()).port}/hook`;
  process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK = 'true';
  resetSendLimiter();
  try {
    const listId = seedList('Ziel 500', [{ name: 'Brot' }]);
    await setUrl(erroringUrl, asAdmin);
    const r = await call('POST', `/api/v1/shopping/${listId}/send-webhook`, { as: asMember, body: {} });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /500/);
  } finally {
    delete process.env.NOTIFICATION_ALLOW_PRIVATE_NETWORK;
    await new Promise((r) => erroring.close(r));
    await setUrl(targetUrl, asAdmin);
  }
});
