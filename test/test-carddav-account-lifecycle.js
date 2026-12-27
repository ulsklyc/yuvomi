/**
 * Modul: CardDAV-Konto-Lebenszyklus (Critique-Nachlauf zu #534)
 * Zweck: Drei Lücken, die das Design-Review aufgedeckt hat:
 *        1. Sync-Teilfehler landeten nur im Server-Log - jetzt an `last_error`
 *           am Konto, damit die Karte sie zeigen kann.
 *        2. Es gab kein PUT auf Konten: ein rotiertes Passwort bedeutete löschen
 *           und neu anlegen, samt Verlust der Adressbuch-Auswahl.
 *        3. Sammelschalter „alle an/aus" fährt über dieselbe Toggle-Route.
 *        Gefahren werden die Routen und der Sync-Lauf mit einem nachgestellten
 *        CardDAV-Client. Was die Einstellungsseite daraus macht (Status, Ton,
 *        gescheiterte Zeile, Sammelschalter, Kontoformular), misst
 *        test:settings-sync-browser an der gezeichneten Karte.
 * Ausführen: node test/test-carddav-account-lifecycle.js
 */

import fs from 'node:fs';
import { createContactsMealsApp } from './contacts-meals-app.js';

let passed = 0, failed = 0;
async function asyncTest(/** @type {string} */ name, /** @type {() => unknown} */ fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${err.message}`); failed++; }
}
function assert(/** @type {unknown} */ cond, /** @type {string} */ msg) { if (!cond) throw new Error(msg || 'Assertion fehlgeschlagen'); }

console.log('\n[CardDAV-Konto-Lebenszyklus] Bearbeiten, Sammelschalter, sichtbare Sync-Fehler\n');

import { freshTestDbPath } from './tmp-db.js';
freshTestDbPath('cardav-lifecycle');
process.env.SESSION_SECRET = 'cardav-lifecycle-test-secret-32bytes';

const db = await import('../server/db.js');
const CardDAVSync = await import('../server/services/cardav-sync.js');
db.init();
const database = db.get();

const mkAccount = (name, url, user) => database.prepare(`
  INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES (?, ?, ?, 'geheim')
`).run(name, url, user).lastInsertRowid;

const accountId = mkAccount('SOGo Familie', 'https://dav.example.com/Contacts/', 'demo');
const otherId = mkAccount('Nextcloud', 'https://cloud.example.org/dav/', 'demo2');

const insertAb = database.prepare(`
  INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
  VALUES (?, ?, ?, ?)
`);
const abIds = [
  insertAb.run(accountId, 'https://dav.example.com/Contacts/a/', 'Familie', 1).lastInsertRowid,
  insertAb.run(accountId, 'https://dav.example.com/Contacts/b/', 'Verein', 0).lastInsertRowid,
  insertAb.run(accountId, 'https://dav.example.com/Contacts/c/', 'Arbeit', 0).lastInsertRowid,
];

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
const row = (id) => database.prepare('SELECT * FROM carddav_accounts WHERE id = ?').get(id);
const enabledCount = (id) => database
  .prepare('SELECT COUNT(*) c FROM carddav_addressbook_selection WHERE account_id = ? AND enabled = 1')
  .get(id).c;

try {
  // ------------------------------------------------------------------
  // Migration 92: Fehlerspalten am Konto
  // ------------------------------------------------------------------
  await asyncTest('carddav_accounts trägt last_error und last_error_at (Migration 92)', () => {
    const cols = database.prepare('PRAGMA table_info(carddav_accounts)').all().map((c) => c.name);
    assert(cols.includes('last_error'), 'last_error fehlt');
    assert(cols.includes('last_error_at'), 'last_error_at fehlt');
  });

  await asyncTest('GET /accounts liefert lastError und lastErrorAt, aber kein Passwort', async () => {
    database.prepare('UPDATE carddav_accounts SET last_error = ?, last_error_at = ? WHERE id = ?')
      .run('Verein: 501 Not Implemented', '2026-07-19T09:10:22Z', accountId);
    const { status, body } = await jget(`${base}/accounts`);
    assert(status === 200, `Status ${status}`);
    const acc = body.data.find((/** @type {{ id: number }} */ a) => a.id === accountId);
    assert(acc.lastError === 'Verein: 501 Not Implemented', `lastError: ${acc.lastError}`);
    assert(acc.lastErrorAt === '2026-07-19T09:10:22Z', 'lastErrorAt fehlt');
    assert(!('password' in acc), 'Passwort darf nicht ausgeliefert werden');
  });

  /** @typedef {{ url: string, name: string, cards: string[] | Error }} Book */
  /**
   * Ein CardDAV-Server mit diesen Adressbüchern: `cards` je Adressbuch, ein
   * Error darin scheitert beim Abruf. Ohne Buch scheitert schon die Liste.
   * @param {Book[]} books @param {string | null} [down]
   */
  const davServer = (books, down = null) => ({
    createClient: async () => ({
      fetchAddressBooks: async () => {
        if (down) throw new Error(down);
        return books.map(({ url, name }) => ({ url, displayName: name }));
      },
      fetchVCards: async (/** @type {{ addressBook: { url: string } }} */ { addressBook }) => {
        const cards = books.find((b) => b.url === addressBook.url)?.cards ?? [];
        if (cards instanceof Error) throw cards;
        return cards.map((uid) => ({ url: `${addressBook.url}${uid}.vcf`, data: ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, `FN:${uid}`, 'END:VCARD'].join('\r\n') }));
      },
    }),
  });
  const A = { url: 'https://dav.example.com/Contacts/a/', name: 'Familie', cards: ['anna'] };
  const B = { url: 'https://dav.example.com/Contacts/b/', name: 'Verein', cards: new Error('501 Not Implemented') };
  const shown = async () => {
    const account = (await jget(`${base}/accounts`)).body.data.find((/** @type {{ id: number }} */ a) => a.id === accountId);
    const books = (await jget(`${base}/accounts/${accountId}/addressbooks`)).body.data;
    return { account, rows: Object.fromEntries(books.map((/** @type {{ name: string, lastError: string | null }} */ b) => [b.name, b.lastError])) };
  };
  const select = (/** @type {number} */ id, /** @type {number} */ enabled) => database.prepare('UPDATE carddav_addressbook_selection SET enabled = ? WHERE id = ?').run(enabled, id);

  await asyncTest('Scheitert ein Adressbuch, steht der Fehler am Konto und an SEINER Zeile, die übrigen laufen durch', async () => {
    database.prepare('UPDATE carddav_accounts SET last_error = NULL, last_error_at = NULL WHERE id = ?').run(accountId);
    select(abIds[1], 1);
    const result = /** @type {{ synced: number, errors: number }} */ (await CardDAVSync.syncAccount(accountId, davServer([A, B])));
    assert(result.synced === 1 && result.errors === 1, `Ergebnis ${JSON.stringify(result)}`);
    const { account, rows } = await shown();
    assert(account.lastError === 'Verein: 501 Not Implemented', `lastError: ${account.lastError}`);
    assert(!Number.isNaN(Date.parse(account.lastErrorAt)), 'lastErrorAt fehlt');
    assert(rows.Verein === '501 Not Implemented' || rows.Verein === 'Verein: 501 Not Implemented', `Zeile Verein: ${rows.Verein}`);
    assert(rows.Familie === null, 'das gelungene Adressbuch trägt einen Fehler');
  });

  await asyncTest('Fällt der ganze Server aus, steht das am Konto', async () => {
    let thrown = null;
    try { await CardDAVSync.syncAccount(accountId, davServer([], 'HTTP 401')); } catch (err) { thrown = err; }
    assert(thrown, 'der Lauf meldet Erfolg');
    assert((await shown()).account.lastError === 'HTTP 401', 'Totalausfall wird nicht festgehalten');
  });

  await asyncTest('Ein sauberer Lauf löscht die Fehlermeldungen wieder', async () => {
    assert(row(accountId).last_error !== null, 'Vorbedingung: Fehler steht');
    await CardDAVSync.syncAccount(accountId, davServer([A, { ...B, cards: ['bert'] }]));
    const { account, rows } = await shown();
    assert(account.lastError === null && account.lastErrorAt === null, `am Konto blieb ${account.lastError}`);
    assert(rows.Verein === null, `an der Zeile blieb ${rows.Verein}`);
    select(abIds[1], 0);
  });

  // ------------------------------------------------------------------
  // PUT /accounts/:id - Bearbeiten statt Löschen-und-neu-Anlegen
  // ------------------------------------------------------------------
  await asyncTest('PUT /accounts/:id ändert Name, URL und Benutzer', async () => {
    // Ein neuer Benutzername verlangt das Passwort neu (test-carddav-admin-gate.js).
    const { status, body } = await jsend(`${base}/accounts/${accountId}`, 'PUT', {
      name: 'SOGo Haushalt', cardavUrl: 'https://dav.example.com/Contacts2/', username: 'demo-neu', password: 'geheim-neu',
    });
    assert(status === 200, `Status ${status}`);
    assert(body.data.name === 'SOGo Haushalt', 'Name nicht übernommen');
    assert(body.data.cardavUrl === 'https://dav.example.com/Contacts2/', 'URL nicht übernommen');
    assert(!('password' in body.data), 'Passwort darf nicht in der Antwort stehen');
  });

  await asyncTest('Die Adressbuch-Auswahl überlebt das Bearbeiten', () => {
    const abs = database.prepare('SELECT id, enabled FROM carddav_addressbook_selection WHERE account_id = ? ORDER BY id').all(accountId);
    assert(abs.length === 3, `3 Adressbücher erwartet, ${abs.length} vorhanden`);
    assert(abs[0].enabled === 1 && abs[1].enabled === 0, 'Auswahl verändert');
  });

  await asyncTest('Leeres Passwort lässt das gespeicherte unberührt', async () => {
    const { status } = await jsend(`${base}/accounts/${accountId}`, 'PUT', {
      name: 'SOGo Haushalt', cardavUrl: 'https://dav.example.com/Contacts2/', username: 'demo-neu', password: '   ',
    });
    assert(status === 200, `Status ${status}`);
    assert(row(accountId).password === 'geheim-neu', 'Passwort wurde überschrieben');
  });

  await asyncTest('Neues Passwort wird gesetzt und macht den alten Fehler gegenstandslos', async () => {
    database.prepare('UPDATE carddav_accounts SET last_error = ? WHERE id = ?').run('alter Fehler', accountId);
    const { status } = await jsend(`${base}/accounts/${accountId}`, 'PUT', {
      name: 'SOGo Haushalt', cardavUrl: 'https://dav.example.com/Contacts2/', username: 'demo-neu', password: 'neues-passwort',
    });
    assert(status === 200, `Status ${status}`);
    assert(row(accountId).password === 'neues-passwort', 'Passwort nicht gesetzt');
    assert(row(accountId).last_error === null, 'alter Fehler blieb stehen');
  });

  await asyncTest('Kollidierende URL+Benutzer → 409, Bestand unverändert', async () => {
    const { status } = await jsend(`${base}/accounts/${otherId}`, 'PUT', {
      name: 'Nextcloud', cardavUrl: 'https://dav.example.com/Contacts2/', username: 'demo-neu',
    });
    assert(status === 409, `Status ${status}`);
    assert(row(otherId).carddav_url === 'https://cloud.example.org/dav/', 'Konto wurde trotz Konflikt geändert');
  });

  await asyncTest('PUT auf unbekanntes Konto → 404, leerer Name → 400', async () => {
    assert((await jsend(`${base}/accounts/999999`, 'PUT', { name: 'X', cardavUrl: 'https://x/', username: 'u' })).status === 404, '404 erwartet');
    assert((await jsend(`${base}/accounts/${accountId}`, 'PUT', { name: '', cardavUrl: 'https://x/', username: 'u' })).status === 400, '400 erwartet');
  });

  // ------------------------------------------------------------------
  // Sammelschalter: fährt über die bestehende Toggle-Route
  // ------------------------------------------------------------------
  await asyncTest('Alle aktivieren/deaktivieren über PUT /addressbooks/:id', async () => {
    for (const id of abIds) await jsend(`${base}/addressbooks/${id}`, 'PUT', { enabled: true });
    assert(enabledCount(accountId) === 3, 'nicht alle aktiviert');
    for (const id of abIds) await jsend(`${base}/addressbooks/${id}`, 'PUT', { enabled: false });
    assert(enabledCount(accountId) === 0, 'nicht alle deaktiviert');
  });

  await asyncTest('Jede Absage trägt einen Code, den die Seite übersetzt, und keinen deutschen Klartext', async () => {
    const taken = { name: 'Doppelt', cardavUrl: 'https://dav.example.com/Contacts2/', username: 'demo-neu', password: 'x' };
    const refusals = [
      ['PUT', `accounts/${otherId}`, taken, 409, 'account_duplicate'],
      ['PUT', 'accounts/999999', taken, 404, 'account_not_found'],
      ['DELETE', 'accounts/999999', undefined, 404, 'account_not_found'],
      ['POST', 'accounts/999999/sync', undefined, 404, 'account_not_found'],
      ['POST', 'accounts/999999/test', undefined, 404, 'account_not_found'],
      ['POST', 'accounts/999999/addressbooks/refresh', undefined, 404, 'account_not_found'],
      ['PUT', 'addressbooks/999999', { enabled: true }, 404, 'addressbook_not_found'],
      ['PUT', 'accounts/0', taken, 400, 'invalid_id'],
    ];
    for (const [method, path, body, status, code] of refusals) {
      const res = await jsend(`${base}/${path}`, method, body);
      assert(res.status === status && res.body?.errorCode === code, `${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
      assert(!/Interner|gefunden|existiert|Ungültig/.test(res.body.error), `${method} ${path}: ${res.body.error}`);
    }
  });
} finally {
  server.close();
  try { fs.unlinkSync(process.env.DB_PATH); } catch { /* egal */ }
}

console.log(`\n[CardDAV-Konto-Lebenszyklus] Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen\n`);
process.exit(failed > 0 ? 1 : 0);
