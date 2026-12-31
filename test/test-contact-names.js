/**
 * Modul: Strukturierte Kontakt-Namen (#535)
 * Zweck: Der Anzeigename eines Kontakts wird aus den vCard-N-Komponenten
 *        abgeleitet, nicht aus der quellenabhängigen FN-Formatierung. Getestet
 *        werden der geteilte Helper (public/shared/contact-name.ts) und die
 *        HTTP-Schicht: POST/PUT leiten `name` aus Vor-/Nachname ab, GET / sortiert
 *        nach Nachname, der vCard-Export gibt echte N-Komponenten aus.
 * Ausführen: node test/test-contact-names.js
 */

import os from 'node:os';
import path from 'node:path';
import { createContactsMealsApp } from './contacts-meals-app.js';

import {
  composeDisplayName, normalizeNameParts, splitDisplayName, contactSortKey, shownContactName,
} from '../public/shared/contact-name.ts';

let passed = 0, failed = 0;
async function asyncTest(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${err.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion fehlgeschlagen'); }
function eq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg || 'Wert'}: ${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`);
}

console.log('\n[Contact-Names-Test] Strukturierte Namensteile (#535)\n');

import { freshTestDbPath } from './tmp-db.js';
freshTestDbPath('contact-names');
process.env.SESSION_SECRET = 'contact-names-test-secret-32bytes-long';

const db = await import('../server/db.js');
const { syncFamilyMemberArtifacts } = await import('../server/auth.js');
const { default: birthdaysRouter } = await import('../server/routes/birthdays.js');
const { default: splitRouter } = await import('../server/routes/split-expenses/index.ts');
const { runSearch } = await import('../server/services/search.js');
db.init();
const database = db.get();

// Am echten Praefix samt Fehlerhandler (#2810): validateRequest() findet die
// Operation ueber `req.baseUrl`.
const app = await createContactsMealsApp({
  mount: ['contacts'],
  auth: (req, _res, next) => { req.authUserId = 1; req.authRole = 'admin'; req.session = { userId: 1 }; next(); },
  after: [['/api/v1/birthdays', birthdaysRouter], ['/api/v1/split-expenses', splitRouter]],
});
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/v1/contacts`;

const jget = async (u) => { const r = await fetch(u); return { status: r.status, body: await r.json().catch(() => null) }; };
const jsend = async (u, method, body) => {
  const r = await fetch(u, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

try {
  // ------------------------------------------------------------------
  // Helper (isomorph, auch im Frontend im Einsatz)
  // ------------------------------------------------------------------

  await asyncTest('composeDisplayName baut "Vorname [Zweitname] Nachname" und lässt Titel weg', () => {
    eq(composeDisplayName({ firstName: 'Erika', lastName: 'Mustermann' }), 'Erika Mustermann');
    eq(composeDisplayName({ firstName: 'Hans', middleName: 'Peter', lastName: 'Müller' }), 'Hans Peter Müller');
    eq(composeDisplayName({ namePrefix: 'Dr.', firstName: 'Anna', lastName: 'Berg', nameSuffix: 'jr.' }), 'Anna Berg');
    eq(composeDisplayName({ lastName: 'Nurnachname' }), 'Nurnachname');
    eq(composeDisplayName({}), null, 'ohne Komponenten kein Name');
  });

  await asyncTest('normalizeNameParts trimmt und macht Leerstrings zu null', () => {
    const n = normalizeNameParts({ firstName: '  Anna ', lastName: '   ', middleName: undefined });
    eq(n.firstName, 'Anna');
    eq(n.lastName, null);
    eq(n.middleName, null);
  });

  await asyncTest('splitDisplayName trennt am letzten Namensteil und ist verlustfrei', () => {
    const a = splitDisplayName('Hans-Peter von Müller');
    eq(a.firstName, 'Hans-Peter von');
    eq(a.lastName, 'Müller');
    eq(composeDisplayName(a), 'Hans-Peter von Müller', 'Round-Trip verändert den Namen nicht');

    const single = splitDisplayName('Bäckerei');
    eq(single.firstName, 'Bäckerei');
    eq(single.lastName, null, 'ein einzelnes Wort ist kein Nachname');
  });

  await asyncTest('contactSortKey nimmt den Nachnamen, sonst den Anzeigenamen', () => {
    eq(contactSortKey({ name: 'Anna Zeller', last_name: 'Zeller' }), 'Zeller');
    eq(contactSortKey({ name: 'Bäckerei Schmidt', last_name: null }), 'Bäckerei Schmidt');
    eq(contactSortKey({}), '');
  });

  // ------------------------------------------------------------------
  // POST /contacts
  // ------------------------------------------------------------------

  await asyncTest('POST leitet name aus firstName/lastName ab (Komponenten schlagen ein mitgesendetes name)', async () => {
    const res = await jsend(base, 'POST', {
      name: 'Mustermann, Erika', firstName: 'Erika', lastName: 'Mustermann', category: 'misc',
    });
    eq(res.status, 201);
    eq(res.body.data.name, 'Erika Mustermann');
    eq(res.body.data.first_name, 'Erika');
    eq(res.body.data.last_name, 'Mustermann');
  });

  await asyncTest('POST ohne Komponenten bleibt abwärtskompatibel (name allein genügt)', async () => {
    const res = await jsend(base, 'POST', { name: 'Bäckerei Schmidt', category: 'misc' });
    eq(res.status, 201);
    eq(res.body.data.name, 'Bäckerei Schmidt');
    eq(res.body.data.first_name, null);
    eq(res.body.data.last_name, null);
  });

  await asyncTest('POST übernimmt Zweitname/Titel/Suffix, ohne sie anzuzeigen', async () => {
    const res = await jsend(base, 'POST', {
      firstName: 'Hans', middleName: 'Peter', lastName: 'Müller',
      namePrefix: 'Dr.', nameSuffix: 'jr.', category: 'misc',
    });
    eq(res.status, 201);
    eq(res.body.data.name, 'Hans Peter Müller');
    eq(res.body.data.name_prefix, 'Dr.');
    eq(res.body.data.name_suffix, 'jr.');
  });

  await asyncTest('POST ohne jeden Namen → 400', async () => {
    const res = await jsend(base, 'POST', { category: 'misc' });
    eq(res.status, 400);
  });

  await asyncTest('POST mit zu langem Nachnamen → 400', async () => {
    const res = await jsend(base, 'POST', { firstName: 'A', lastName: 'x'.repeat(500), category: 'misc' });
    eq(res.status, 400);
  });

  // ------------------------------------------------------------------
  // PUT /contacts/:id
  // ------------------------------------------------------------------

  await asyncTest('PUT mit Komponenten schreibt sie und rechnet name neu', async () => {
    const created = await jsend(base, 'POST', { firstName: 'Anna', lastName: 'Alt', category: 'misc' });
    const id = created.body.data.id;

    // Die fuenf Namensteile kommen zusammen (#2810).
    const res = await jsend(`${base}/${id}`, 'PUT', { firstName: 'Anna', lastName: 'Neu', middleName: null, namePrefix: null, nameSuffix: null });
    eq(res.status, 200);
    eq(res.body.data.name, 'Anna Neu');
    eq(res.body.data.last_name, 'Neu');
  });

  await asyncTest('PUT ohne Namensfelder lässt Name und Struktur unberührt', async () => {
    const created = await jsend(base, 'POST', { firstName: 'Bert', lastName: 'Bleibt', category: 'misc' });
    const id = created.body.data.id;

    const res = await jsend(`${base}/${id}`, 'PUT', { phone: '+49 30 1' });
    eq(res.status, 200);
    eq(res.body.data.name, 'Bert Bleibt');
    eq(res.body.data.first_name, 'Bert');
    eq(res.body.data.last_name, 'Bleibt');
  });

  await asyncTest('PUT kann den Nachnamen leeren (Struktur folgt der Eingabe)', async () => {
    const created = await jsend(base, 'POST', { firstName: 'Cem', lastName: 'Weg', category: 'misc' });
    const id = created.body.data.id;

    const res = await jsend(`${base}/${id}`, 'PUT', { firstName: 'Cem', lastName: '', middleName: null, namePrefix: null, nameSuffix: null });
    eq(res.status, 200);
    eq(res.body.data.name, 'Cem');
    eq(res.body.data.last_name, null);
  });

  // ------------------------------------------------------------------
  // GET / (Sortierung) + vCard-Export
  // ------------------------------------------------------------------

  await asyncTest('GET / sortiert nach Nachname, Kontakte ohne Struktur nach Anzeigename', async () => {
    database.prepare('DELETE FROM contacts').run();
    await jsend(base, 'POST', { firstName: 'Anna', lastName: 'Zeller', category: 'misc' });
    await jsend(base, 'POST', { firstName: 'Zoe', lastName: 'Albrecht', category: 'misc' });
    await jsend(base, 'POST', { name: 'Malerbetrieb Bunt', category: 'misc' });

    const res = await jget(base);
    eq(res.status, 200);
    const names = res.body.data.map((c) => c.name);
    assert(
      JSON.stringify(names) === JSON.stringify(['Zoe Albrecht', 'Malerbetrieb Bunt', 'Anna Zeller']),
      `Reihenfolge unerwartet: ${JSON.stringify(names)}`
    );
  });

  await asyncTest('vCard-Export gibt echte N-Komponenten aus', async () => {
    const created = await jsend(base, 'POST', {
      firstName: 'Erika', middleName: 'Maria', lastName: 'Mustermann',
      namePrefix: 'Dr.', nameSuffix: 'M.A.', category: 'misc',
    });
    const r = await fetch(`${base}/${created.body.data.id}/vcard`);
    const text = await r.text();
    assert(text.includes('N:Mustermann;Erika;Maria;Dr.;M.A.'), `N-Zeile fehlt:\n${text}`);
    assert(text.includes('FN:Erika Maria Mustermann'), `FN-Zeile fehlt:\n${text}`);
  });

  await asyncTest('vCard-Export ohne Struktur trägt den Anzeigenamen wie bisher', async () => {
    const created = await jsend(base, 'POST', { name: 'Malerbetrieb Bunt', category: 'misc' });
    const r = await fetch(`${base}/${created.body.data.id}/vcard`);
    const text = await r.text();
    assert(text.includes('N:Malerbetrieb Bunt;;;;'), `N-Fallback fehlt:\n${text}`);
  });

  // ------------------------------------------------------------------
  // Gespiegelte Familien-/Gast-Kontakte (server/auth.js, split-expenses.js)
  // ------------------------------------------------------------------

  await asyncTest('Familien-Spiegel leert veraltete Namensteile, wenn der Anzeigename wechselt', () => {
    const userId = database.prepare(`
      INSERT INTO users (username, display_name, password_hash, avatar_color, role)
      VALUES ('mirror-a', 'Anna Alt', 'x', '#007AFF', 'member')
    `).run().lastInsertRowid;

    syncFamilyMemberArtifacts(database, userId, { displayName: 'Anna Alt', actorUserId: 1 });
    const contactId = database.prepare('SELECT id FROM contacts WHERE family_user_id = ?').get(userId).id;
    database.prepare("UPDATE contacts SET first_name = 'Anna', last_name = 'Alt' WHERE id = ?").run(contactId);

    syncFamilyMemberArtifacts(database, userId, { displayName: 'Anna Neu', actorUserId: 1 });

    const c = database.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
    eq(c.name, 'Anna Neu');
    eq(c.last_name, null, 'alter Nachname darf nicht stehen bleiben');
    eq(contactSortKey(c), 'Anna Neu', 'Sortierung fällt auf den Anzeigenamen zurück');
  });

  await asyncTest('Familien-Spiegel lässt Namensteile stehen, wenn der Anzeigename gleich bleibt', () => {
    const userId = database.prepare(`
      INSERT INTO users (username, display_name, password_hash, avatar_color, role)
      VALUES ('mirror-b', 'Bea Bleibt', 'x', '#007AFF', 'member')
    `).run().lastInsertRowid;

    syncFamilyMemberArtifacts(database, userId, { displayName: 'Bea Bleibt', actorUserId: 1 });
    const contactId = database.prepare('SELECT id FROM contacts WHERE family_user_id = ?').get(userId).id;
    database.prepare("UPDATE contacts SET first_name = 'Bea', last_name = 'Bleibt' WHERE id = ?").run(contactId);

    syncFamilyMemberArtifacts(database, userId, { displayName: 'Bea Bleibt', phone: '+49 30 9', actorUserId: 1 });

    const c = database.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
    eq(c.last_name, 'Bleibt');
    eq(c.phone, '+49 30 9');
  });

  // ------------------------------------------------------------------
  // Fremde Kategorie (der Dialog dazu, die Dublettenpruefung des Imports, die
  // Sortierung nach dem Laden und die Namensteile beim Speichern: test:contacts-page)
  // ------------------------------------------------------------------

  await asyncTest('Fremde Kategorie überlebt eine Bearbeitung (PUT ohne category)', async () => {
    // Kontakt mit einer Kategorie, die nicht in contact_categories steht - so
    // entstanden durch Direktimporte in die DB. Der Dialog schickt sie nicht mit;
    // der Server muss sie dann per COALESCE behalten statt sie zu überschreiben.
    const id = database.prepare(
      "INSERT INTO contacts (name, category) VALUES ('Fremd Kategorie', 'legacy-import')"
    ).run().lastInsertRowid;

    const res = await jsend(`${base}/${id}`, 'PUT', { name: 'Fremd Kategorie', phone: '+49 30 5' });
    eq(res.status, 200);
    eq(res.body.data.category, 'legacy-import', 'Kategorie darf nicht stillschweigend wechseln');

    // Mitgeschickt würde sie zu Recht abgelehnt - deshalb lässt der Dialog sie weg.
    const rejected = await jsend(`${base}/${id}`, 'PUT', { category: 'legacy-import' });
    eq(rejected.status, 400);
  });

  // ------------------------------------------------------------------
  // Family name first (#3791): a household choice, applied only when shown
  // ------------------------------------------------------------------
  const setOrder = (/** @type {string} */ value) => database.prepare(
    "INSERT INTO sync_config (key, value) VALUES ('contact_name_order', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(value);
  const api = base.replace(/\/contacts$/, '');

  await asyncTest('shownContactName: turns the parts around, and only a name built from them (#3791)', () => {
    const row = { name: 'Taro Ken Yamada', first_name: 'Taro', middle_name: 'Ken', last_name: 'Yamada' };
    eq(shownContactName(row, 'family_first'), 'Yamada Taro Ken');
    eq(shownContactName(row, 'given_first'), 'Taro Ken Yamada');
    eq(shownContactName({ name: 'Old Entry' }, 'family_first'), 'Old Entry', 'no parts');
    eq(shownContactName({ ...row, name: 'Uncle Taro' }, 'family_first'), 'Uncle Taro', 'a name of its own');
    eq(shownContactName({ name: 'Yamada', last_name: 'Yamada' }, 'family_first'), 'Yamada', 'one part');
    eq(shownContactName({ ...row, family_user_id: 3 }, 'family_first'), 'Taro Ken Yamada', 'a household member');
    eq(shownContactName({ ...row, name_order: 'family_first' }, 'given_first'), 'Yamada Taro Ken', 'an order of its own');
    eq(shownContactName({ ...row, name_order: 'given_first' }, 'family_first'), 'Taro Ken Yamada', 'an order of its own');
    eq(shownContactName({ ...row, name_order: null }, 'family_first'), 'Yamada Taro Ken', 'the order of the household');
  });

  await asyncTest('Family name first: every answer that shows a contact follows it, nothing stored changes (#3791)', async () => {
    database.prepare("INSERT OR IGNORE INTO users (id, username, display_name, password_hash, avatar_color, role) VALUES (1, 'order-admin', 'Admin', 'x', '#007AFF', 'admin')").run();
    const created = (await jsend(base, 'POST', { firstName: 'Orderly', lastName: 'Aardvark', category: 'misc', birthday: '1990-05-04' })).body.data;
    const plain = (await jsend(base, 'POST', { firstName: 'Zoe', lastName: 'Aaron', category: 'misc' })).body.data;
    const group = database.prepare("INSERT INTO expense_groups (name, type, created_by) VALUES ('Order', 'general', 1)").run().lastInsertRowid;
    database.prepare("INSERT INTO expense_group_members (group_id, user_id, role) VALUES (?, 1, 'owner')").run(group);
    const birthday = database.prepare("INSERT INTO birthdays (name, birth_date, contact_id, created_by) VALUES ('Zoe Aaron', '1991-02-03', ?, 1)").run(plain.id).lastInsertRowid;
    const stored = () => JSON.stringify(database.prepare('SELECT * FROM contacts ORDER BY id').all());
    const before = stored();

    const shown = async () => {
      const list = (await jget(base)).body.data;
      const candidates = (await jget(`${api}/birthdays/import/candidates`)).body.data;
      const members = (await jget(`${api}/split-expenses/groups/${group}/member-candidates`)).body.data.filter((/** @type {any} */ c) => c.source === 'contact');
      return {
        list: list.find((/** @type {any} */ c) => c.id === created.id).display_name,
        detail: (await jget(`${base}/${created.id}`)).body.data.display_name,
        name: list.find((/** @type {any} */ c) => c.id === created.id).name,
        search: runSearch(database, 'Aardvark', 1).contacts.map((/** @type {any} */ c) => c.title).join(),
        withDate: candidates.withBirthday.find((/** @type {any} */ c) => c.id === created.id).name,
        withoutDate: candidates.withoutBirthday.find((/** @type {any} */ c) => c.id === plain.id).name,
        linked: (await jget(`${api}/birthdays`)).body.data.find((/** @type {any} */ b) => b.id === birthday).contact_name,
        birthday: (await jget(`${api}/birthdays`)).body.data.find((/** @type {any} */ b) => b.id === birthday).name,
        picker: members.filter((/** @type {any} */ c) => [created.id, plain.id].includes(c.contact_id)).map((/** @type {any} */ c) => c.display_name).join(),
      };
    };
    const same = (/** @type {unknown} */ actual, /** @type {unknown} */ expected) => eq(JSON.stringify(actual), JSON.stringify(expected));
    const given = {
      list: 'Orderly Aardvark', detail: 'Orderly Aardvark', name: 'Orderly Aardvark', search: 'Orderly Aardvark',
      withDate: 'Orderly Aardvark', withoutDate: 'Zoe Aaron', linked: 'Zoe Aaron', birthday: 'Zoe Aaron',
      picker: 'Orderly Aardvark,Zoe Aaron',
    };
    same(await shown(), given);
    setOrder('family_first');
    same(await shown(), {
      list: 'Aardvark Orderly', detail: 'Aardvark Orderly', name: 'Orderly Aardvark', search: 'Aardvark Orderly',
      withDate: 'Aardvark Orderly', withoutDate: 'Aaron Zoe', linked: 'Aaron Zoe', birthday: 'Zoe Aaron',
      picker: 'Aardvark Orderly,Aaron Zoe'.split(',').sort().join(),
    });
    const card = await (await fetch(`${base}/${created.id}/vcard`)).text();
    assert(/^FN:Orderly Aardvark\r?$/m.test(card), 'the vCard keeps the stored name');
    eq(stored(), before, 'showing writes nothing');
    setOrder('given_first');
    same(await shown(), given);
  });

  await asyncTest('One contact can have an order of its own, everywhere and until it is taken back (#3791)', async () => {
    const own = (await jsend(base, 'POST', { firstName: 'Zuri', lastName: 'Quill', category: 'misc', name_order: 'family_first' })).body.data;
    const other = (await jsend(base, 'POST', { firstName: 'Rafe', lastName: 'Quill', category: 'misc' })).body.data;
    eq(own.name, 'Zuri Quill', 'the stored name');
    eq(own.name_order, 'family_first');
    eq(other.name_order, null);
    const shown = async () => {
      const list = (await jget(base)).body.data;
      const candidates = (await jget(`${api}/birthdays/import/candidates`)).body.data.withoutBirthday
        .filter((/** @type {any} */ c) => [own.id, other.id].includes(c.id)).map((/** @type {any} */ c) => c.name);
      const search = runSearch(database, 'Quill', 1).contacts.map((/** @type {any} */ c) => c.title).sort();
      return [own.id, other.id].map((id) => list.find((/** @type {any} */ c) => c.id === id).display_name)
        .concat('|', candidates, '|', search).join();
    };
    // The pickers sort by what they show: Quill Zuri before Rafe Quill.
    eq(await shown(), 'Quill Zuri,Rafe Quill,|,Quill Zuri,Rafe Quill,|,Quill Zuri,Rafe Quill');
    setOrder('family_first');
    eq(await shown(), 'Quill Zuri,Quill Rafe,|,Quill Rafe,Quill Zuri,|,Quill Rafe,Quill Zuri');
    eq((await jsend(`${base}/${own.id}`, 'PUT', { name_order: 'given_first' })).body.data.display_name, 'Zuri Quill');
    eq((await jsend(`${base}/${own.id}`, 'PUT', { phone: '1' })).body.data.name_order, 'given_first', 'left out, it stays');
    eq((await jsend(`${base}/${own.id}`, 'PUT', { name_order: null })).body.data.display_name, 'Quill Zuri');
    setOrder('given_first');
    eq((await jsend(`${base}/${own.id}`, 'PUT', { name_order: 'reversed' })).status, 400);
    eq((await jsend(base, 'POST', { firstName: 'A', category: 'misc', name_order: 'reversed' })).status, 400);
    const card = await (await fetch(`${base}/${own.id}/vcard`)).text();
    assert(/^FN:Zuri Quill\r?$/m.test(card), 'the vCard keeps the stored name');
  });

  await asyncTest('Family name first: a free birthday still finds the contact of the same name (#3791)', async () => {
    setOrder('family_first');
    const contact = (await jsend(base, 'POST', { firstName: 'Match', lastName: 'Maker', category: 'misc' })).body.data;
    const id = database.prepare("INSERT INTO birthdays (name, birth_date, created_by) VALUES ('Match Maker', '1980-01-02', 1)").run().lastInsertRowid;
    const row = (await jget(`${api}/birthdays`)).body.data.find((/** @type {any} */ b) => b.id === id);
    eq(row.suggested_contact_id, contact.id);
    setOrder('given_first');
  });

} finally {
  server.close();
}

console.log(`\n[Contact-Names-Test] Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen\n`);
process.exit(failed > 0 ? 1 : 0);
