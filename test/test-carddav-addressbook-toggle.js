/**
 * Modul: CardDAV-Adressbuch-Umschaltung (#534)
 * Zweck: Pinnt den Vertrag zwischen Settings-Seite und cardav-Router. Der Bug war eine
 *        Route-Diskrepanz: das Frontend rief POST /accounts/:id/addressbooks/toggle
 *        (existiert nicht → HTTP 404), während der Router PUT /addressbooks/:id anbietet.
 *        Zusätzlich: unbekannte Adressbuch-ID → 404 statt 500, und die Leseliste liefert
 *        `name` (nicht `display_name`), worauf das Frontend zugreifen muss.
 * Ausführen: npm run test:carddav-addressbook-toggle
 */

import fs from 'node:fs';
import { createContactsMealsApp } from './contacts-meals-app.js';
import { hooks, settle, until, withStage } from './overview-harness/stage.js';

let passed = 0, failed = 0;
async function asyncTest(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${err.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion fehlgeschlagen'); }
const equal = (/** @type {unknown} */ actual, /** @type {unknown} */ expected, msg = '') => assert(actual === expected, `${msg}: ${actual} statt ${expected}`);

console.log('\n[CardDAV-Adressbuch-Toggle] Frontend↔Router-Vertrag (#534)\n');

import { freshTestDbPath } from './tmp-db.js';
freshTestDbPath('cardav-toggle');
process.env.SESSION_SECRET = 'cardav-toggle-test-secret-32bytes-long';

const db = await import('../server/db.js');
db.init();
const database = db.get();

const accountId = database.prepare(`
  INSERT INTO carddav_accounts (name, carddav_url, username, password, last_sync)
  VALUES ('Test-Konto', 'https://dav.example.com/', 'user', 'secret', '2026-10-01T08:00:00Z')
`).run().lastInsertRowid;

const insertAb = database.prepare(`
  INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
  VALUES (?, ?, ?, 1)
`);
const personalId = insertAb.run(accountId, 'https://dav.example.com/Contacts/personal/', 'Personal').lastInsertRowid;
const sharedId = insertAb.run(accountId, 'https://dav.example.com/Contacts/shared/', '').lastInsertRowid;

// Am echten Praefix samt Fehlerhandler (#2810): validateRequest() findet die
// Operation ueber `req.baseUrl`.
const app = await createContactsMealsApp({
  mount: ['cardav'],
  auth: (req, _res, next) => { req.authUserId = 1; req.authRole = 'admin'; req.session = { userId: 1 }; next(); },
});
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/v1/contacts/cardav`;

const jget = async (u) => { const r = await fetch(u); return { status: r.status, body: await r.json().catch(() => null) }; };
const jsend = async (u, method, body) => {
  const r = await fetch(u, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const enabledOf = (id) => database
  .prepare('SELECT enabled FROM carddav_addressbook_selection WHERE id = ?')
  .get(id).enabled;

/**
 * Das Blatt "Kontakt-Sync", gezeichnet; seine API ist der Router oben.
 * @param {(sheet: { container: any, toasts: string[] }) => unknown} fn
 */
const withSheet = (fn) => {
  /** @type {string[]} */
  const toasts = [];
  return withStage({ yuvomi: { showToast: (/** @type {string} */ text, /** @type {string} */ tone) => { toasts.push(`${text} ${tone}`); return true; } } }, async ({ doc }) => {
    const send = (/** @type {string} */ method) => async (/** @type {string} */ url, /** @type {unknown} */ body) => {
      const { status, body: answer } = await jsend(`${base.replace('/contacts/cardav', '')}${url}`, method, body);
      if (status >= 400) throw Object.assign(new Error(answer?.error ?? `HTTP ${status}`), { status, data: answer });
      return answer;
    };
    hooks.__apiStub = { get: send('GET'), put: send('PUT') };
    try {
      const { render } = await import('../public/settings/pages/sync-contacts.ts');
      const container = /** @type {any} */ (doc.createElement('div'));
      doc.body.append(container);
      await render(container, { user: { id: 1, role: 'admin' } });
      await until(() => container.querySelector('.cardav-addressbook-checkbox'), 'die Adressbuecher');
      await fn({ container, toasts });
      await settle();
    } finally { delete hooks.__apiStub; }
  });
};

try {
  // ------------------------------------------------------------------
  // Regression #534: das Blatt gegen den ECHTEN Router. Jede Anfrage der Seite geht ueber HTTP
  // hinaus; eine Route oder ein Feld, das es nicht gibt, faellt hier auf.
  // ------------------------------------------------------------------
  await asyncTest('die Karte nennt Adressbuch, Adresse und letzten Abgleich aus den Antworten der API', () => withSheet(({ container }) => {
    // Der Router sortiert nach Namen: das Buch ohne Namen steht vorn.
    const [second, first] = container.querySelectorAll('.caldav-calendar-name');
    equal(first.textContent, 'Personal', 'der Name, den der Router liefert');
    equal(second.textContent, 'https://dav.example.com/Contacts/shared/'.repeat(2), 'ohne Namen steht die Adresse da, als Name und als Herkunft');
    equal(container.querySelector('.settings-status-summary__title').textContent, 'Test-Konto');
    const [lastSync, address, ...rest] = container.querySelectorAll('.settings-status-summary__details li').map((/** @type {any} */ li) => li.textContent);
    assert(lastSync.startsWith('settings.lastSyncValue'), `letzter Abgleich fehlt: ${lastSync}`);
    equal(address, 'https://dav.example.com/', 'die Kontoadresse, wie die API sie liefert');
    equal(rest.length, 0, 'sonst keine Zeile');
  }));

  await asyncTest('ein Haken schaltet genau dieses Adressbuch in der Datenbank um, und zurueck (#534)', () => withSheet(async ({ container, toasts }) => {
    const [, box] = container.querySelectorAll('.cardav-addressbook-checkbox');
    for (const enabled of [false, true]) {
      box.checked = enabled;
      box.dispatchEvent({ type: 'change', bubbles: true });
      await until(() => toasts.length === (enabled ? 2 : 1), 'die Quittung');
      equal(enabledOf(personalId), Number(enabled), `personal: ${enabled}`);
      equal(enabledOf(sharedId), 1, 'shared bleibt unangetastet');
    }
    equal(toasts.join(), 'settings.addressbookDisabled success,settings.addressbookEnabled success');
  }));

  await asyncTest('lehnt der Server ab, springt der Haken zurueck und die Seite sagt es', () => withSheet(async ({ container, toasts }) => {
    const [, box] = container.querySelectorAll('.cardav-addressbook-checkbox');
    hooks.__apiStub.put = async () => { throw Object.assign(new Error('x'), { status: 500 }); };
    box.checked = false;
    box.dispatchEvent({ type: 'change', bubbles: true });
    await until(() => toasts.length === 1, 'die Absage');
    assert(toasts[0].endsWith(' danger'), toasts[0]);
    equal(box.checked, true, 'der Haken steht wieder wie gespeichert');
    equal(enabledOf(personalId), 1, 'unveraendert');
  }));

  await asyncTest('"alle aus" und "alle an" erreichen jedes Adressbuch', () => withSheet(async ({ container, toasts }) => {
    const [on, off] = container.querySelectorAll('.caldav-bulk-actions button');
    for (const [button, enabled] of /** @type {[any, number][]} */ ([[off, 0], [on, 1]])) {
      button.click();
      await until(() => toasts.length === 1 + enabled, 'die Quittung');
      equal([enabledOf(personalId), enabledOf(sharedId)].join(), `${enabled},${enabled}`);
    }
    equal(toasts.join(), 'settings.allAddressbooksDisabled success,settings.allAddressbooksEnabled success');
  }));

  await asyncTest('GET /accounts liefert cardavUrl und lastSync', async () => {
    const { status, body } = await jget(`${base}/accounts`);
    assert(status === 200, `Status ${status}`);
    const acc = body.data.find((a) => a.id === accountId);
    assert(acc, 'Testkonto nicht in der Liste');
    assert('cardavUrl' in acc && 'lastSync' in acc, 'cardavUrl/lastSync fehlen');
    assert(!('password' in acc), 'Passwort darf nicht ausgeliefert werden');
  });

  // ------------------------------------------------------------------
  // Leseliste: Feldvertrag (id/url/name/enabled)
  // ------------------------------------------------------------------
  await asyncTest('GET /accounts/:id/addressbooks liefert id, url, name, enabled', async () => {
    const { status, body } = await jget(`${base}/accounts/${accountId}/addressbooks`);
    assert(status === 200, `Status ${status}`);
    assert(body.data.length === 2, `2 Adressbücher erwartet, ${body.data.length} erhalten`);
    for (const ab of body.data) {
      for (const key of ['id', 'url', 'name', 'enabled']) {
        assert(key in ab, `Feld ${key} fehlt`);
      }
    }
  });

  // ------------------------------------------------------------------
  // Toggle-Verhalten
  // ------------------------------------------------------------------
  await asyncTest('PUT /addressbooks/:id { enabled: false } deaktiviert genau ein Adressbuch', async () => {
    const { status, body } = await jsend(`${base}/addressbooks/${personalId}`, 'PUT', { enabled: false });
    assert(status === 200, `Status ${status}`);
    assert(body.data.enabled === false, 'Antwort meldet enabled=false');
    assert(enabledOf(personalId) === 0, 'personal ist deaktiviert');
    assert(enabledOf(sharedId) === 1, 'shared bleibt unangetastet');
  });

  await asyncTest('PUT /addressbooks/:id { enabled: true } aktiviert wieder', async () => {
    const { status } = await jsend(`${base}/addressbooks/${personalId}`, 'PUT', { enabled: true });
    assert(status === 200, `Status ${status}`);
    assert(enabledOf(personalId) === 1, 'personal ist wieder aktiv');
  });

  await asyncTest('PUT /addressbooks/:id ohne enabled → 400', async () => {
    const { status } = await jsend(`${base}/addressbooks/${personalId}`, 'PUT', {});
    assert(status === 400, `Status ${status}`);
  });

  await asyncTest('PUT /addressbooks/:id für unbekannte ID → 404 (nicht 500)', async () => {
    const { status } = await jsend(`${base}/addressbooks/999999`, 'PUT', { enabled: false });
    assert(status === 404, `Status ${status}`);
  });
} finally {
  server.close();
  try { fs.unlinkSync(process.env.DB_PATH); } catch { /* egal */ }
}

console.log(`\n[CardDAV-Adressbuch-Toggle] Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen\n`);
process.exit(failed > 0 ? 1 : 0);
