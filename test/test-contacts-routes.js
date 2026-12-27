/**
 * Modul: Kontakt-Routen-Test
 * Zweck: HTTP-Schicht von server/routes/contacts.js, soweit test-contact-categories.js
 *        (Kategorien-CRUD) und test-family-contacts.js sie nicht abdecken: Multi-Value-
 *        Felder (phones/emails/addresses) bei POST/PUT inkl. Replacement-Semantik,
 *        GET /-Filter (category + q), vCard-Export mit Escaping, validateAddresses-
 *        Feldzweige, sowie die 404/403-Pfade (GET/:id, DELETE/:id family, Kategorie-404).
 * Ausführen: node test/test-contacts-routes.js
 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createContactsMealsApp } from './contacts-meals-app.js';
import { buildOpenApiSpec } from '../server/openapi.js';
import { responseValidator } from './openapi-response-validator.js';
import { parseVCards } from '../public/utils/vcard.ts';

let passed = 0, failed = 0;
async function asyncTest(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${err.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion fehlgeschlagen'); }

console.log('\n[Contacts-Routes-Test] HTTP-Schicht der Kontakt-Routen\n');

import { freshTestDbPath } from './tmp-db.js';
freshTestDbPath('contacts-routes');
process.env.SESSION_SECRET = 'contacts-routes-test-secret-32bytes-long';

const db = await import('../server/db.js');
const { validateAddresses } = await import('../server/routes/contacts.js');
db.init();
const database = db.get();

// Ein Nutzer für den family_user_id-Bezug (Familienmitglied-Kontakt, Lösch-Schutz 403).
const famUserId = database.prepare(
  "INSERT INTO users (username, display_name, password_hash, avatar_color, role) VALUES ('contacts-fam', 'Fam Mitglied', 'x', '#007AFF', 'member')"
).run().lastInsertRowid;

// Ein Ehemaliger (#1381, #3402): deaktiviert statt geloescht, kein Mitglied mehr -
// sein Adressbuch-Eintrag ist loeschbar wie jeder ohne family_user_id.
const deactivatedUserId = database.prepare(
  "INSERT INTO users (username, display_name, password_hash, avatar_color, role, deactivated_at) VALUES ('contacts-ex', 'Ehemaliges Mitglied', 'x', '#FF9500', 'member', ?)"
).run(new Date().toISOString()).lastInsertRowid;

// Am echten Praefix samt Fehlerhandler (#2810): validateRequest() findet die
// Operation ueber `req.baseUrl`.
const app = await createContactsMealsApp({
  mount: ['contacts'],
  auth: (req, _res, next) => { req.authUserId = 1; req.authRole = 'admin'; req.session = { userId: 1 }; next(); },
});
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/v1/contacts`;

// #3283: ohne diesen Pruefer koennten die Antworten vom Dokument abweichen,
// ohne dass ein Test es merkt - genau das Problem, das die Goldmaster (#3282)
// bei ihren Stubs fand (postal_code statt postalCode, ein carddav_origin,
// den der Server nie schreibt).
const spec = buildOpenApiSpec({}, 'test');
const validate = responseValidator(spec);

const jget = async (u) => { const r = await fetch(u); return { status: r.status, body: await r.json().catch(() => null) }; };
const jsend = async (u, method, body) => {
  const r = await fetch(u, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const tget = async (u) => {
  const r = await fetch(u);
  return { status: r.status, text: await r.text(), contentType: r.headers.get('content-type'), disposition: r.headers.get('content-disposition') };
};

try {
  // ------------------------------------------------------------------
  // validateAddresses: Feldzweige (exportiert) - city/state/postalCode/country
  // ------------------------------------------------------------------
  await asyncTest('validateAddresses lehnt ungültige Feldtypen/-längen ab', () => {
    assert(validateAddresses([{ label: 'Home', city: 123 }]).valid === false, 'city Nicht-String → invalid');
    assert(validateAddresses([{ label: 'Home', state: 'x'.repeat(256) }]).valid === false, 'state zu lang → invalid');
    assert(validateAddresses([{ label: 'Home', postalCode: 42 }]).valid === false, 'postalCode Nicht-String → invalid');
    assert(validateAddresses([{ label: 'Home', country: 'y'.repeat(256) }]).valid === false, 'country zu lang → invalid');
    // Gültige, vollständige Adresse passiert.
    const ok = validateAddresses([{ label: 'Home', street: 'Weg 1', city: 'Berlin', state: 'BE', postalCode: '10115', country: 'DE', isPrimary: true }]);
    assert(ok.valid === true, 'vollständig gültige Adresse ist valide');
  });

  // ------------------------------------------------------------------
  // GET /meta
  // ------------------------------------------------------------------
  await asyncTest('GET /meta liefert Kategorien-Liste', async () => {
    const { status, body } = await jget(`${base}/meta`);
    assert(status === 200, `Status ${status}`);
    assert(Array.isArray(body.data.categories) && body.data.categories.length > 0, 'Kategorien vorhanden');
  });

  // ------------------------------------------------------------------
  // POST / mit Multi-Value-Feldern
  // ------------------------------------------------------------------
  let contactId;
  await asyncTest('POST / legt Kontakt mit phones/emails/addresses an (201, Response mit Multi-Values)', async () => {
    const { status, body } = await jsend(`${base}`, 'POST', {
      name: 'Erika Muster',
      category: 'misc',
      phone: '030-111',
      email: 'erika@example.com',
      phones: [
        { label: 'Mobil', value: '0170-1', isPrimary: true },
        { label: 'Büro', value: '030-2' },
      ],
      emails: [{ label: 'Privat', value: 'erika@example.com', isPrimary: true }],
      addresses: [
        { label: 'Zuhause', street: 'Hauptstr 1', city: 'Berlin', postalCode: '10115', country: 'DE', isPrimary: true },
        // Adresse mit nur Label → optionale Felder werden zu NULL gespeichert.
        { label: 'Nur Label' },
      ],
    });
    assert(status === 201, `Status ${status}`);
    assert(body.data.name === 'Erika Muster', 'Name gespeichert');
    assert(body.data.phones.length === 2, `2 Telefonnummern, war ${body.data.phones.length}`);
    // Primär-Sortierung: is_primary DESC → das primäre Mobil steht vorn.
    assert(body.data.phones[0].isPrimary === true && body.data.phones[0].label === 'Mobil', 'primäres Telefon zuerst, isPrimary bool');
    assert(body.data.emails.length === 1 && body.data.emails[0].isPrimary === true, 'eine E-Mail, primär');
    assert(body.data.addresses.length === 2, `2 Adressen, war ${body.data.addresses.length}`);
    // Primär-Sortierung: die vollständige (isPrimary) Adresse steht vorn.
    assert(body.data.addresses[0].postalCode === '10115' && body.data.addresses[0].country === 'DE', 'vollständige Adresse zuerst, Felder gemappt');
    const labelOnly = body.data.addresses.find((a) => a.label === 'Nur Label');
    assert(labelOnly && labelOnly.street === null && labelOnly.city === null && labelOnly.country === null, 'Label-Only-Adresse: optionale Felder NULL');
    contactId = body.data.id;
  });

  await asyncTest('POST / mit ungültigen emails → 400', async () => {
    const { status, body } = await jsend(`${base}`, 'POST', { name: 'Bad Email', emails: [{ label: 'X', value: 'keine-email' }] });
    assert(status === 400, `Status ${status}`);
    assert(/email/i.test(body.error), 'Fehlermeldung nennt E-Mail');
  });

  await asyncTest('POST / mit ungültigen addresses → 400', async () => {
    const { status } = await jsend(`${base}`, 'POST', { name: 'Bad Addr', addresses: [{ street: 'ohne Label' }] });
    assert(status === 400, `Status ${status}`);
  });

  // ------------------------------------------------------------------
  // GET /:id
  // ------------------------------------------------------------------
  await asyncTest('GET /:id liefert Kontakt mit Multi-Values', async () => {
    const { status, body } = await jget(`${base}/${contactId}`);
    assert(status === 200, `Status ${status}`);
    assert(body.data.id === contactId, 'richtige ID');
    assert(body.data.phones.length === 2 && body.data.emails.length === 1, 'Multi-Values geladen');
  });

  await asyncTest('GET /:id für unbekannte ID → 404', async () => {
    const { status } = await jget(`${base}/99999`);
    assert(status === 404, `Status ${status}`);
  });

  // ------------------------------------------------------------------
  // GET / Filter (category + q)
  // ------------------------------------------------------------------
  await asyncTest('GET / ohne Filter enthält den Kontakt', async () => {
    const { status, body } = await jget(`${base}`);
    assert(status === 200, `Status ${status}`);
    assert(body.data.some((c) => c.id === contactId), 'Kontakt in ungefilterter Liste');
  });

  await asyncTest('GET /?category= filtert nach Kategorie', async () => {
    const { status, body } = await jget(`${base}?category=misc`);
    assert(status === 200, `Status ${status}`);
    assert(body.data.every((c) => c.category === 'misc'), 'nur misc-Kontakte');
    assert(body.data.some((c) => c.id === contactId), 'unser misc-Kontakt enthalten');
  });

  await asyncTest('GET /?q= sucht in name/phone/email', async () => {
    const byName = await jget(`${base}?q=Erika`);
    assert(byName.status === 200 && byName.body.data.some((c) => c.id === contactId), 'Treffer über Name');
    const byPhone = await jget(`${base}?q=030-111`);
    assert(byPhone.body.data.some((c) => c.id === contactId), 'Treffer über Telefon');
    const none = await jget(`${base}?q=GibtEsNichtXYZ`);
    assert(none.body.data.length === 0, 'kein Treffer für Unsinns-Query');
  });

  // ------------------------------------------------------------------
  // PUT /:id - Multi-Value-Replacement + Validierung + 404
  // ------------------------------------------------------------------
  await asyncTest('PUT /:id ersetzt Multi-Values (delete + insert) und Skalare', async () => {
    const { status, body } = await jsend(`${base}/${contactId}`, 'PUT', {
      name: 'Erika Neu',
      notes: 'aktualisiert',
      phones: [{ label: 'Nur eins', value: '0800-1' }],
      emails: [],
      addresses: [{ label: 'Neu', city: 'Hamburg' }],
    });
    assert(status === 200, `Status ${status}`);
    assert(body.data.name === 'Erika Neu' && body.data.notes === 'aktualisiert', 'Skalare aktualisiert');
    assert(body.data.phones.length === 1 && body.data.phones[0].value === '0800-1', 'Telefone ersetzt (1)');
    assert(body.data.emails.length === 0, 'E-Mails geleert (Replacement mit leerem Array)');
    assert(body.data.addresses.length === 1 && body.data.addresses[0].city === 'Hamburg', 'Adresse ersetzt');
  });

  await asyncTest('PUT /:id mit ungültigen emails → 400', async () => {
    const { status } = await jsend(`${base}/${contactId}`, 'PUT', { emails: [{ label: 'X', value: 'kaputt' }] });
    assert(status === 400, `Status ${status}`);
  });

  await asyncTest('PUT /:id mit ungültigen addresses → 400', async () => {
    const { status } = await jsend(`${base}/${contactId}`, 'PUT', { addresses: [{ label: 'X', country: 12345 }] });
    assert(status === 400, `Status ${status}`);
  });

  await asyncTest('PUT /:id für unbekannte ID → 404', async () => {
    const { status } = await jsend(`${base}/99999`, 'PUT', { name: 'X' });
    assert(status === 404, `Status ${status}`);
  });

  // ------------------------------------------------------------------
  // GET /:id/vcard - vollständige vCard + Escaping + 404
  // ------------------------------------------------------------------
  await asyncTest('GET /:id/vcard exportiert vCard 3.0 mit Escaping', async () => {
    // Kontakt mit Sonderzeichen für den Escaping-Pfad (Komma/Semikolon/Backslash/Newline).
    const created = await jsend(`${base}`, 'POST', {
      name: 'Meyer, Hans; A\\B',
      category: 'misc',
      phone: '030-999',
      email: 'hans@example.com',
      address: 'Weg 2, Etage 3',
      notes: 'Zeile1\nZeile2',
    });
    const vId = created.body.data.id;
    const { status, text, contentType, disposition } = await tget(`${base}/${vId}/vcard`);
    assert(status === 200, `Status ${status}`);
    assert(/text\/vcard/.test(contentType), `Content-Type vcard, war ${contentType}`);
    assert(/attachment; filename=".*\.vcf"/.test(disposition), 'Content-Disposition mit .vcf-Dateiname');
    assert(text.startsWith('BEGIN:VCARD\r\nVERSION:3.0'), 'vCard-Kopf mit CRLF');
    assert(text.includes('FN:Meyer\\, Hans\\; A\\\\B'), 'Name escaped (Komma/Semikolon/Backslash)');
    assert(text.includes('TEL;TYPE=VOICE:030-999'), 'Telefonzeile');
    assert(text.includes('EMAIL:hans@example.com'), 'E-Mail-Zeile');
    assert(text.includes('NOTE:Zeile1\\nZeile2'), 'Notiz mit escaptem Zeilenumbruch');
    assert(text.includes('CATEGORIES:misc'), 'Kategorie-Zeile');
    assert(text.trim().endsWith('END:VCARD'), 'vCard-Ende');
  });

  await asyncTest('GET /:id/vcard für unbekannte ID → 404', async () => {
    const { status } = await tget(`${base}/99999/vcard`);
    assert(status === 404, `Status ${status}`);
  });

  // ------------------------------------------------------------------
  // Geburtstag (birthday): POST speichert, GET liefert, vCard exportiert BDAY,
  // ungültiges Format → 400. Speist den #518-Geburtstags-Import.
  // ------------------------------------------------------------------
  await asyncTest('POST / speichert birthday, GET liefert es, vCard exportiert BDAY', async () => {
    const created = await jsend(`${base}`, 'POST', {
      name: 'Geburtstagskind', category: 'misc', birthday: '1990-07-18',
    });
    assert(created.status === 201, `Status ${created.status}`);
    assert(created.body.data.birthday === '1990-07-18', `birthday in Response, war ${created.body.data.birthday}`);
    const bId = created.body.data.id;

    const got = await jget(`${base}/${bId}`);
    assert(got.body.data.birthday === '1990-07-18', 'birthday via GET');

    const { text } = await tget(`${base}/${bId}/vcard`);
    assert(text.includes('BDAY:1990-07-18'), 'vCard enthält BDAY');
  });

  // Der Weg des vCard-Imports von der Karte bis zur Antwort: der Server weist
  // einen Kontakt ganz ab, wenn EIN Listeneintrag nicht passt - der Parser darf
  // ihm also keinen solchen geben.
  await asyncTest('POST /import speichert alle Werte einer geparsten vCard', async () => {
    const tels = Array.from({ length: 25 }, (_, i) => `TEL:${1000 + i}`);
    const contacts = parseVCards([
      'BEGIN:VCARD', 'FN:Ada Import', 'TEL;TYPE=CELL:111', 'item1.TEL;TYPE=WORK:222',
      'item2.EMAIL;TYPE=INTERNET:ada@example.com', 'item2.X-ABLabel:', 'EMAIL:kein-at', 'END:VCARD',
      'BEGIN:VCARD', 'ORG:Import GmbH', `TEL;TYPE=${'x'.repeat(80)}:1`, ...tels, `TEL:${'9'.repeat(101)}`, 'END:VCARD',
    ].join('\r\n')).map(({ birthdayYearUnknown: _unused, ...fields }) => fields);
    const { status, body } = await jsend(`${base}/import`, 'POST', { contacts });
    assert(status === 201, `Status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.failed.length === 0, `abgewiesen: ${JSON.stringify(body.data.failed)}`);
    const [ada, firma] = body.data.created;
    assert(ada.phones.map((/** @type {any} */ p) => `${p.label}:${p.value}`).join() === 'cell:111,work:222', JSON.stringify(ada.phones));
    assert(ada.emails.map((/** @type {any} */ e) => e.value).join() === 'ada@example.com', JSON.stringify(ada.emails));
    assert(firma.name === 'Import GmbH' && firma.phones.length === 20, `${firma.name}, ${firma.phones.length} Nummern`);
  });

  await asyncTest('POST / mit ungültigem birthday-Format → 400', async () => {
    const { status, body } = await jsend(`${base}`, 'POST', { name: 'Bad BDay', birthday: '18.07.1990' });
    assert(status === 400, `Status ${status}`);
    // Seit #2810 weist das Schema die Form vor der Route ab, mit dem Grund der
    // Route (`contacts_birthday_invalid`) und dem Feld.
    assert(body.reason === 'contacts_birthday_invalid', `reason ${body.reason}`);
    assert(body.fields?.some((/** @type {any} */ f) => f.path === 'body/birthday'), 'das Feld ist benannt');
  });

  // PUT: birthday setzen/ändern (Audit R2: Feld ist jetzt im Kontakt-Formular),
  // Weglassen lässt den Wert unangetastet, leerer Wert löscht ihn.
  await asyncTest('PUT /:id setzt, erhält und löscht birthday', async () => {
    const created = await jsend(`${base}`, 'POST', { name: 'BDay Edit', category: 'misc' });
    const bId = created.body.data.id;

    const set = await jsend(`${base}/${bId}`, 'PUT', { birthday: '1985-03-02' });
    assert(set.status === 200, `Status ${set.status}`);
    assert(set.body.data.birthday === '1985-03-02', `birthday gesetzt, war ${set.body.data.birthday}`);

    const untouched = await jsend(`${base}/${bId}`, 'PUT', { notes: 'nur Notiz' });
    assert(untouched.body.data.birthday === '1985-03-02', 'birthday bleibt ohne Feld unangetastet');

    const cleared = await jsend(`${base}/${bId}`, 'PUT', { birthday: '' });
    assert(cleared.body.data.birthday === null, `leerer Wert löscht birthday, war ${cleared.body.data.birthday}`);

    const bad = await jsend(`${base}/${bId}`, 'PUT', { birthday: '02.03.1985' });
    assert(bad.status === 400, `ungültiges Format → 400, war ${bad.status}`);
  });

  // #2095: ein Geburtstag ohne Jahr. Das Datum traegt das Platzhalterjahr 2000,
  // die Marke sagt, dass es keines ist; der Export schreibt Apples Form, damit
  // Apple (und der eigene Import) kein Jahr 1604 oder 2000 als echtes sehen.
  await asyncTest('birthday_year_unknown: speichern, exportieren, mit Jahr abnehmen (#2095)', async () => {
    const created = await jsend(`${base}`, 'POST', {
      name: 'Ohne Jahr', category: 'misc', birthday: '1987-02-29', birthday_year_unknown: true,
    });
    assert(created.status === 201, `Status ${created.status} ${JSON.stringify(created.body)}`);
    assert(created.body.data.birthday === '2000-02-29', `Platzhalterjahr, war ${created.body.data.birthday}`);
    assert(created.body.data.birthday_year_unknown === 1, 'Marke gesetzt');
    const bId = created.body.data.id;

    const { text } = await tget(`${base}/${bId}/vcard`);
    assert(text.includes('BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-29'), `Apple-Form im Export: ${text}`);
    assert(!text.includes('BDAY:2000'), 'kein Platzhalterjahr als echtes Jahr');

    const untouched = await jsend(`${base}/${bId}`, 'PUT', { notes: 'nur Notiz' });
    assert(untouched.body.data.birthday_year_unknown === 1, 'Marke bleibt ohne Feld');

    const noYear = await jsend(`${base}/${bId}`, 'PUT', { birthday_year_unknown: false });
    assert(noYear.status === 400, `Abnehmen ohne Jahr → 400, war ${noYear.status}`);

    const withYear = await jsend(`${base}/${bId}`, 'PUT', { birthday_year_unknown: false, birthday: '1988-02-29' });
    assert(withYear.status === 200, `Status ${withYear.status}`);
    assert(withYear.body.data.birthday === '1988-02-29' && withYear.body.data.birthday_year_unknown === 0, 'mit Jahr');

    const cleared = await jsend(`${base}/${bId}`, 'PUT', { birthday: '', birthday_year_unknown: true });
    assert(cleared.body.data.birthday === null && cleared.body.data.birthday_year_unknown === 0, 'ohne Datum keine Marke');
  });

  // ------------------------------------------------------------------
  // Identitaetsfarbe eines verknuepften Mitglieds (Vollton-Regel, DESIGN.md)
  //
  // Die Kontaktzeile zeigte fuer JEDES Mitglied dieselbe Scheibe im Modulton,
  // waehrend dieselben Menschen auf dem Dashboard, im Kalender und in den
  // Aufgaben ihre eigene Farbe tragen. Sie konnte gar nicht anders: die Antwort
  // fuehrte nur `family_user_id`.
  //
  // Geprueft werden LISTE UND DETAIL, weil beide denselben Kontakt liefern -
  // laege der Join nur in der Liste, spraeche die geoeffnete Karte wieder den
  // Modulton (die Reichweite einer Korrektur ist nicht ihre Datei).
  // ------------------------------------------------------------------
  await asyncTest('Liste und Detail liefern die Identitaet eines verknuepften Mitglieds', async () => {
    const linkedId = database.prepare(
      "INSERT INTO contacts (name, category, family_user_id) VALUES ('Mitglied Kontakt', 'misc', ?)"
    ).run(famUserId).lastInsertRowid;

    const list = await jsend(`${base}`, 'GET');
    const row = list.body.data.find((c) => c.id === linkedId);
    assert(row, 'Kontakt steht in der Liste');
    assert(row.family_avatar_color === '#007AFF', `Liste: Farbe ${row.family_avatar_color}`);
    assert(row.family_display_name === 'Fam Mitglied', `Liste: Name ${row.family_display_name}`);

    const detail = await jsend(`${base}/${linkedId}`, 'GET');
    assert(detail.body.data.family_avatar_color === '#007AFF', 'Detail: dieselbe Farbe');

    // Ein Kontakt OHNE Verknuepfung bringt keine fremde Identitaet mit - sonst
    // wuerde die Marke eine Person behaupten, die es nicht gibt.
    const plain = list.body.data.find((c) => !c.family_user_id);
    assert(plain, 'es gibt einen unverknuepften Kontakt');
    assert(plain.family_avatar_color === null, `unverknuepft: ${plain.family_avatar_color}`);

    database.prepare('DELETE FROM contacts WHERE id = ?').run(linkedId);
  });

  // ------------------------------------------------------------------
  // #3283: GET / und GET /:id gegen das eigene Dokument (ContactsResponse/
  // ContactResponse) - mit phones/emails/addresses, einer Geburtstags-
  // Verknuepfung UND einem Vorschlag, damit jeder optionale Zweig mitlaeuft.
  // ------------------------------------------------------------------
  await asyncTest('GET / und GET /:id entsprechen ihrem Schema, auch mit Verknuepfung und Vorschlag', async () => {
    const created = await jsend(`${base}`, 'POST', {
      name: 'Schema Kontakt', category: 'misc', birthday: '1988-04-12',
      phones: [{ value: '+4930555000', label: 'mobile', isPrimary: true }],
      emails: [{ value: 'schema@example.org', label: 'home', isPrimary: true }],
      addresses: [{ label: 'Zuhause', street: 'Hauptstr. 1', city: 'Berlin', postalCode: '10115', country: 'DE', isPrimary: true }],
    });
    assert(created.status === 201, `POST: ${created.status}`);
    const contactId = created.body.data.id;

    const birthdayId = database.prepare(
      "INSERT INTO birthdays (name, birth_date, created_by, contact_id) VALUES ('Schema Kontakt', '1988-04-12', ?, ?)"
    ).run(famUserId, contactId).lastInsertRowid;

    // Ein zweiter, unverknuepfter Geburtstag mit anderem Namen aber demselben
    // Tag loest den Vorschlag "by date" an einem EIGENEN Kontakt aus -
    // `withBirthdaySuggestion` greift nicht, solange der Kontakt schon
    // verknuepft ist (birthday_id).
    const suggestedId = database.prepare(
      "INSERT INTO birthdays (name, birth_date, created_by) VALUES ('Anderer Name', '1990-09-30', ?)"
    ).run(famUserId).lastInsertRowid;
    const suggestedContact = await jsend(`${base}`, 'POST', {
      name: 'Noch ein Kontakt', category: 'misc', birthday: '1990-09-30',
    });
    assert(suggestedContact.status === 201, `POST (Vorschlag): ${suggestedContact.status}`);

    try {
      const list = await jget(`${base}`);
      assert(list.status === 200, `GET /: ${list.status}`);
      const listErrors = validate({ $ref: '#/components/schemas/ContactsResponse' }, list.body);
      assert(listErrors.length === 0, `GET / entspricht ContactsResponse: ${listErrors.join('; ')}`);

      const detail = await jget(`${base}/${contactId}`);
      assert(detail.status === 200, `GET /:id: ${detail.status}`);
      assert(detail.body.data.birthday_id === birthdayId, 'Detail traegt die Verknuepfung');
      const detailErrors = validate({ $ref: '#/components/schemas/ContactResponse' }, detail.body);
      assert(detailErrors.length === 0, `GET /:id entspricht ContactResponse: ${detailErrors.join('; ')}`);

      const suggestedDetail = await jget(`${base}/${suggestedContact.body.data.id}`);
      assert(suggestedDetail.body.data.suggested_birthday_id === suggestedId, 'Detail traegt den Vorschlag');
      const suggestedErrors = validate({ $ref: '#/components/schemas/ContactResponse' }, suggestedDetail.body);
      assert(suggestedErrors.length === 0, `GET /:id (Vorschlag) entspricht ContactResponse: ${suggestedErrors.join('; ')}`);
    } finally {
      database.prepare('DELETE FROM birthdays WHERE id IN (?, ?)').run(birthdayId, suggestedId);
      database.prepare('DELETE FROM contacts WHERE id IN (?, ?)').run(contactId, suggestedContact.body.data.id);
    }
  });

  // ------------------------------------------------------------------
  // DELETE /:id - Familienmitglied-Schutz (403), Erfolg (204), 404
  // ------------------------------------------------------------------
  await asyncTest('DELETE /:id eines Familienmitglied-Kontakts → 403 mit Grund', async () => {
    const famContactId = database.prepare(
      "INSERT INTO contacts (name, category, family_user_id) VALUES ('Fam Kontakt', 'misc', ?)"
    ).run(famUserId).lastInsertRowid;
    const { status, body } = await jsend(`${base}/${famContactId}`, 'DELETE');
    assert(status === 403, `Status ${status}`);
    assert(body.reason === 'family_member_contact', 'die Absage nennt ihren Grund');
    assert(/household member/.test(body.error), 'Fehlermeldung nennt das Haushaltsmitglied');
    // Kontakt bleibt bestehen.
    assert(database.prepare('SELECT 1 FROM contacts WHERE id = ?').get(famContactId), 'Familien-Kontakt nicht gelöscht');
  });

  await asyncTest('DELETE /:id eines Kontakts eines Ehemaligen → 204, die users-Zeile bleibt (#1381, #3402)', async () => {
    const exContactId = database.prepare(
      "INSERT INTO contacts (name, category, family_user_id) VALUES ('Ex Kontakt', 'misc', ?)"
    ).run(deactivatedUserId).lastInsertRowid;
    // Die Seite liest daran ab, ob sie Loeschen anbietet - in der Liste wie im Einzelabruf.
    const memberId = Number(database.prepare("INSERT INTO contacts (name, category, family_user_id) VALUES ('Aktiv Kontakt', 'misc', ?)").run(
      database.prepare("INSERT INTO users (username, display_name, password_hash, avatar_color, role) VALUES ('contacts-aktiv', 'Aktiv', 'x', '#007AFF', 'member')").run().lastInsertRowid,
    ).lastInsertRowid);
    const list = /** @type {{ id: number, family_active: number }[]} */ ((await jget(base)).body.data);
    for (const [cid, active] of [[Number(exContactId), 0], [memberId, 1]]) {
      assert(list.find((c) => c.id === cid)?.family_active === active, `Liste: family_active von ${cid}`);
      assert((await jget(`${base}/${cid}`)).body.data.family_active === active, `Detail: family_active von ${cid}`);
    }
    const { status } = await jsend(`${base}/${exContactId}`, 'DELETE');
    assert(status === 204, `Status ${status}`);
    assert(!database.prepare('SELECT 1 FROM contacts WHERE id = ?').get(exContactId), 'Kontakt des Ehemaligen nicht gelöscht');
    assert(database.prepare('SELECT 1 FROM users WHERE id = ?').get(deactivatedUserId), 'die users-Zeile des Ehemaligen ist weg');
  });

  await asyncTest('DELETE /:id eines normalen Kontakts → 204', async () => {
    const { status } = await jsend(`${base}/${contactId}`, 'DELETE');
    assert(status === 204, `Status ${status}`);
    assert(!database.prepare('SELECT 1 FROM contacts WHERE id = ?').get(contactId), 'Kontakt gelöscht');
  });

  await asyncTest('DELETE /:id für unbekannte ID → 404', async () => {
    const { status } = await jsend(`${base}/99999`, 'DELETE');
    assert(status === 404, `Status ${status}`);
  });

  // ------------------------------------------------------------------
  // Ein abgewiesenes Feld nennt seinen Fall (#1909): der vCard-Import zeigte
  // bis dahin den englischen Servertext, weil nur der das Feld nannte. Jetzt
  // traegt die Antwort `reason` und die Grenze als `params.limit`.
  // ------------------------------------------------------------------
  await asyncTest('POST / mit zu langem Feld nennt Grund und Grenze (#1909)', async () => {
    for (const [field, value, reason, limit] of [
      ['name', 'N'.repeat(201), 'contacts_name_too_long', 200],
      ['lastName', 'L'.repeat(201), 'contacts_name_too_long', 200],
      ['namePrefix', 'P'.repeat(101), 'contacts_name_too_long', 100],
      ['phone', '1'.repeat(101), 'contacts_phone_too_long', 100],
      ['email', `${'e'.repeat(200)}@x.de`, 'contacts_email_too_long', 200],
      ['address', 'A'.repeat(5001), 'contacts_address_too_long', 5000],
      ['notes', 'n'.repeat(5001), 'contacts_notes_too_long', 5000],
    ]) {
      const body = field === 'name' ? { name: value } : { name: 'Import Fall', [field]: value };
      const { status, body: res } = await jsend(base, 'POST', body);
      assert(status === 400, `${field}: Status ${status}`);
      assert(res.reason === reason, `${field}: reason ${res.reason}`);
      assert(res.params?.limit === limit, `${field}: limit ${JSON.stringify(res.params)}`);
      assert(typeof res.error === 'string' && res.error.length > 0, `${field}: error bleibt fuer API-Clients`);
    }
  });

  await asyncTest('POST / mit ungueltigem Geburtstag nennt den Fall, ohne Zahl (#1909)', async () => {
    const { status, body } = await jsend(base, 'POST', { name: 'Import Fall', birthday: '1990-02-30' });
    assert(status === 400, `Status ${status}`);
    assert(body.reason === 'contacts_birthday_invalid', `reason ${body.reason}`);
    assert(body.params === undefined, 'keine Zahl am Datumsfall');
  });

  await asyncTest('POST / ohne Namen bleibt ohne Grund - fehlt ist nicht zu lang (#1909)', async () => {
    const { status, body } = await jsend(base, 'POST', { phone: '123' });
    assert(status === 400, `Status ${status}`);
    assert(body.reason === undefined, `reason ${body.reason}`);
  });

  await asyncTest('POST / mit zwei Befunden nennt das erste Feld, die geloeschte Kategorie nur allein (#1909)', async () => {
    const two = await jsend(base, 'POST', { name: 'Import Fall', phone: '1'.repeat(101), notes: 'n'.repeat(5001) });
    assert(two.body.reason === 'contacts_phone_too_long', `reason ${two.body.reason}`);
    const withCategory = await jsend(base, 'POST', { name: 'Import Fall', category: 'gibt-es-nicht', phone: '1'.repeat(101) });
    assert(withCategory.body.reason === 'contacts_phone_too_long', `reason ${withCategory.body.reason}`);
    const onlyCategory = await jsend(base, 'POST', { name: 'Import Fall', category: 'gibt-es-nicht' });
    assert(onlyCategory.body.reason === 'contacts_selected_category_not_found', `reason ${onlyCategory.body.reason}`);
  });

  await asyncTest('PUT /:id mit zu langem Feld nennt Grund und Grenze (#1909)', async () => {
    const created = await jsend(base, 'POST', { name: 'Fall Bearbeiten' });
    const id = created.body.data.id;
    const notes = await jsend(`${base}/${id}`, 'PUT', { notes: 'n'.repeat(5001) });
    assert(notes.status === 400, `Status ${notes.status}`);
    assert(notes.body.reason === 'contacts_notes_too_long' && notes.body.params?.limit === 5000,
      `notes: ${JSON.stringify(notes.body)}`);
    const birthday = await jsend(`${base}/${id}`, 'PUT', { birthday: '2001-13-01' });
    assert(birthday.body.reason === 'contacts_birthday_invalid', `birthday: ${birthday.body.reason}`);
  });

  // ------------------------------------------------------------------
  // Die Mehrfachfelder nennen ihren Fall (#1909): das Kontaktformular schickt
  // jede Nummer und E-Mail-Adresse als Eintrag, und eine Adresse ohne @ oder
  // eine zu lange Nummer bekam bis dahin nur den allgemeinen Satz. Jede
  // Absage traegt jetzt `reason`, eine Grenze als `params.limit`; der englische
  // `error` bleibt wortgleich fuer API-Clients.
  // ------------------------------------------------------------------
  // Was die Gestalt verletzt (keine Liste, kein Objekt, ohne Bezeichnung oder
  // Wert, kein Text, `isPrimary` kein Boolean), weist seit #2810 das Schema vor
  // der Route ab: mit seinem festen Satz, `fields` und - fuer "keine Liste" -
  // dem Grund des Feldes, sonst `validation`. Der Rest bleibt Fall der Route.
  const SCHEMA = 'The request does not match the documented schema.';
  const MV_CASES = [
    // [Feld, Wert, Grund, Grenze, error]
    ['phones', 'keine Liste', 'contacts_phone_entry_invalid', undefined, SCHEMA],
    ['phones', Array.from({ length: 21 }, (_, i) => ({ label: 'm', value: `0${i}` })), 'contacts_phones_too_many', 20, 'Too many phone entries (max 20)'],
    ['phones', [null], 'validation', undefined, SCHEMA],
    ['phones', [{ label: 'Mobil' }], 'validation', undefined, SCHEMA],
    ['phones', [{ label: '   ', value: '0800' }], 'contacts_phone_entry_invalid', undefined, 'Phone label invalid or too long'],
    ['phones', [{ label: 'L'.repeat(51), value: '0800' }], 'contacts_phone_label_too_long', 50, 'Phone label invalid or too long'],
    ['phones', [{ label: 'Mobil', value: 12345 }], 'validation', undefined, SCHEMA],
    ['phones', [{ label: 'Mobil', value: '1'.repeat(101) }], 'contacts_phone_too_long', 100, 'Phone value invalid or too long'],
    ['phones', [{ label: 'Mobil', value: '0800', isPrimary: 'ja' }], 'validation', undefined, SCHEMA],
    ['emails', {}, 'contacts_email_entry_invalid', undefined, SCHEMA],
    ['emails', Array.from({ length: 21 }, (_, i) => ({ label: 'p', value: `a${i}@x.de` })), 'contacts_emails_too_many', 20, 'Too many email entries (max 20)'],
    ['emails', ['a@x.de'], 'validation', undefined, SCHEMA],
    ['emails', [{ value: 'a@x.de' }], 'validation', undefined, SCHEMA],
    ['emails', [{ label: 'L'.repeat(51), value: 'a@x.de' }], 'contacts_email_label_too_long', 50, 'Email label invalid or too long'],
    ['emails', [{ label: 'Privat', value: `${'e'.repeat(251)}@x.de` }], 'contacts_email_too_long', 255, 'Email value invalid or too long'],
    ['emails', [{ label: 'Privat', value: 'kein-at-zeichen' }], 'contacts_email_invalid', undefined, 'Email value must be a valid email address'],
    ['emails', [{ label: 'Privat', value: 'a@x.de', isPrimary: 1 }], 'validation', undefined, SCHEMA],
    ['addresses', 'keine Liste', 'contacts_address_entry_invalid', undefined, SCHEMA],
    ['addresses', Array.from({ length: 21 }, () => ({ label: 'h' })), 'contacts_addresses_too_many', 20, 'Too many address entries (max 20)'],
    ['addresses', [42], 'validation', undefined, SCHEMA],
    ['addresses', [{ city: 'Berlin' }], 'validation', undefined, SCHEMA],
    ['addresses', [{ label: 'L'.repeat(51) }], 'contacts_address_label_too_long', 50, 'Address label invalid or too long'],
    ['addresses', [{ label: 'Zuhause', street: 'S'.repeat(256) }], 'contacts_address_part_too_long', 255, 'Address street invalid or too long'],
    ['addresses', [{ label: 'Zuhause', postalCode: 12345 }], 'validation', undefined, SCHEMA],
    ['addresses', [{ label: 'Zuhause', country: 'C'.repeat(256) }], 'contacts_address_part_too_long', 255, 'Address country invalid or too long'],
    ['addresses', [{ label: 'Zuhause', isPrimary: 'ja' }], 'validation', undefined, SCHEMA],
  ];
  const expectMvCase = (where, res, [field, , reason, limit, error]) => {
    assert(res.status === 400, `${where} ${field} ${reason}: Status ${res.status}`);
    assert(res.body.reason === reason, `${where} ${field}: reason ${res.body.reason}, erwartet ${reason}`);
    assert(JSON.stringify(res.body.params) === JSON.stringify(limit === undefined ? undefined : { limit }),
      `${where} ${field} ${reason}: params ${JSON.stringify(res.body.params)}`);
    assert(res.body.error === error, `${where} ${field} ${reason}: error ${res.body.error}`);
  };

  await asyncTest('POST / mit abgewiesenem Mehrfachfeld nennt Grund und Grenze, error bleibt (#1909)', async () => {
    for (const c of MV_CASES) {
      expectMvCase('POST', await jsend(base, 'POST', { name: 'Mehrfach Fall', [c[0]]: c[1] }), c);
    }
  });

  await asyncTest('PUT /:id mit abgewiesenem Mehrfachfeld nennt Grund und Grenze, error bleibt (#1909)', async () => {
    const created = await jsend(base, 'POST', { name: 'Mehrfach Bearbeiten' });
    const id = created.body.data.id;
    for (const c of MV_CASES) {
      expectMvCase('PUT', await jsend(`${base}/${id}`, 'PUT', { [c[0]]: c[1] }), c);
    }
  });

  await asyncTest('Mehrfachfelder: der erste scheiternde Eintrag wird benannt, Einzelfelder vorher, gueltige gehen durch (#1909)', async () => {
    // Zwei Befunde in einer Liste: der erste Eintrag.
    const twoInList = await jsend(base, 'POST', { name: 'Mehrfach Fall',
      emails: [{ label: 'Privat', value: 'ohne-at' }, { label: 'L'.repeat(51), value: 'a@x.de' }] });
    assert(twoInList.body.reason === 'contacts_email_invalid', `reason ${twoInList.body.reason}`);
    // Zwei Felder: phones vor emails vor addresses.
    const twoFields = await jsend(base, 'POST', { name: 'Mehrfach Fall',
      addresses: [{ label: 'L'.repeat(51) }], emails: [{ label: 'Privat', value: 'ohne-at' }],
      phones: [{ label: 'Mobil', value: '1'.repeat(101) }] });
    assert(twoFields.body.reason === 'contacts_phone_too_long' && twoFields.body.params?.limit === 100,
      `phones zuerst: ${JSON.stringify(twoFields.body)}`);
    // Ein Einzelfeld scheitert vorher und wird benannt, wie in der ersten Scheibe.
    const single = await jsend(base, 'POST', { name: 'Mehrfach Fall', notes: 'n'.repeat(5001),
      phones: [{ label: 'Mobil', value: '1'.repeat(101) }] });
    assert(single.body.reason === 'contacts_notes_too_long', `Einzelfeld zuerst: ${single.body.reason}`);
    // Die geloeschte Kategorie als einziger Befund der Einzelfelder bleibt ihr Fall.
    const category = await jsend(base, 'POST', { name: 'Mehrfach Fall', category: 'gibt-es-nicht',
      emails: [{ label: 'Privat', value: 'ohne-at' }] });
    assert(category.body.reason === 'contacts_selected_category_not_found', `Kategorie: ${category.body.reason}`);
    // Genau an der Grenze geht es durch.
    const ok = await jsend(base, 'POST', { name: 'Mehrfach Grenze',
      phones: [{ label: 'L'.repeat(50), value: '1'.repeat(100) }],
      emails: [{ label: 'Privat', value: `${'e'.repeat(250)}@x.de` }],
      addresses: [{ label: 'Zuhause', street: 'S'.repeat(255) }] });
    assert(ok.status === 201, `Grenze: ${ok.status} ${JSON.stringify(ok.body)}`);
  });

  await asyncTest('Telefon: Einzelfeld und Liste haben dieselbe Grenze, wie das Formular beide schickt (#1909)', async () => {
    // Das Formular schickt die erste Nummer als `phone` UND als ersten Eintrag
    // von `phones`. Bis hierher liess das Einzelfeld 100 Zeichen zu, die Liste
    // 50: 101 Zeichen hiessen "hoechstens 100", nach dem Kuerzen auf 60
    // "hoechstens 50".
    const formBody = (value) => ({ phone: value, phones: [{ label: 'other', value, isPrimary: true }] });
    for (const length of [60, 100]) {
      const value = '1'.repeat(length);
      const created = await jsend(base, 'POST', { name: `Telefon ${length}`, ...formBody(value) });
      assert(created.status === 201, `POST ${length}: ${created.status} ${JSON.stringify(created.body)}`);
      const id = created.body.data.id;
      const updated = await jsend(`${base}/${id}`, 'PUT', formBody('2'.repeat(length)));
      assert(updated.status === 200, `PUT ${length}: ${updated.status} ${JSON.stringify(updated.body)}`);
      // Die Liste allein, ohne Einzelfeld davor.
      const listOnly = await jsend(`${base}/${id}`, 'PUT', { phones: [{ label: 'other', value: '3'.repeat(length) }] });
      assert(listOnly.status === 200, `PUT nur Liste ${length}: ${listOnly.status} ${JSON.stringify(listOnly.body)}`);
    }
    const tooLong = '1'.repeat(101);
    const expectLimit = (where, res) => {
      assert(res.status === 400, `${where}: Status ${res.status}`);
      assert(res.body.reason === 'contacts_phone_too_long', `${where}: reason ${res.body.reason}`);
      assert(res.body.params?.limit === 100, `${where}: params ${JSON.stringify(res.body.params)}`);
    };
    expectLimit('POST Formular', await jsend(base, 'POST', { name: 'Telefon 101', ...formBody(tooLong) }));
    expectLimit('POST nur Liste', await jsend(base, 'POST', { name: 'Telefon 101', phones: [{ label: 'other', value: tooLong }] }));
    const created = await jsend(base, 'POST', { name: 'Telefon Bearbeiten' });
    expectLimit('PUT Formular', await jsend(`${base}/${created.body.data.id}`, 'PUT', formBody(tooLong)));
    expectLimit('PUT nur Liste', await jsend(`${base}/${created.body.data.id}`, 'PUT', { phones: [{ label: 'other', value: tooLong }] }));
  });

  // ------------------------------------------------------------------
  // Kategorie-404-Pfade (Ergänzung zu test-contact-categories.js)
  // ------------------------------------------------------------------
  await asyncTest('PUT /categories/:key für unbekannten Key → 404', async () => {
    const { status } = await jsend(`${base}/categories/gibt-es-nicht`, 'PUT', { name: 'Egal' });
    assert(status === 404, `Status ${status}`);
  });

  await asyncTest('DELETE /categories/:key für unbekannten Key → 404', async () => {
    const { status } = await jsend(`${base}/categories/gibt-es-nicht`, 'DELETE');
    assert(status === 404, `Status ${status}`);
  });
  // ------------------------------------------------------------------
  // D7 (Critique R21): der Weg vom Kontakt zu seinem Geburtstag. Die
  // Verbindung steht seit Migration 90 im Datenmodell (birthdays.contact_id,
  // der Import), die Kontaktseite kannte sie aber nicht.
  // ------------------------------------------------------------------
  await asyncTest('GET / und GET /:id nennen den verknuepften Geburtstag (birthday_id), sonst null', async () => {
    const linked = await jsend(base, 'POST', { name: 'Tante Verknuepft', birthday: '1970-05-04' });
    const loose = await jsend(base, 'POST', { name: 'Onkel Lose', birthday: '1968-02-01' });
    const bid = database.prepare("INSERT INTO birthdays (name, birth_date, created_by, contact_id) VALUES ('Tante Verknuepft', '1970-05-04', 1, ?)")
      .run(linked.body.data.id).lastInsertRowid;
    const list = (await jget(base)).body.data;
    assert(list.find((c) => c.id === linked.body.data.id)?.birthday_id === Number(bid), `Liste: birthday_id ${JSON.stringify(list.find((c) => c.id === linked.body.data.id))}`);
    assert(list.find((c) => c.id === loose.body.data.id)?.birthday_id === null, 'ohne Verknuepfung null');
    const one = (await jget(`${base}/${linked.body.data.id}`)).body.data;
    assert(one.birthday_id === Number(bid), `Detail: birthday_id ${one.birthday_id}`);
  });

  // ------------------------------------------------------------------
  // #2981 / #2906: Sammel-Loeschen und Sammel-Import. Je Kontakt eine
  // Anfrage lief bei ~1100 Kontakten in das Limit von 300 Anfragen pro
  // Minute; ein Teil blieb stehen, der Rest scheiterte mit 429.
  // ------------------------------------------------------------------
  await asyncTest('DELETE / mit { ids } loescht die genannten Kontakte in einer Anfrage, Haushaltsmitglieder bleiben', async () => {
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await jsend(base, 'POST', { name: `Sammel ${i}` })).body.data.id);
    const bulkFamUser = database.prepare(
      "INSERT INTO users (username, display_name, password_hash, avatar_color, role) VALUES ('contacts-bulk-fam', 'Sammel Familie', 'x', '#007AFF', 'member')"
    ).run().lastInsertRowid;
    const famId = Number(database.prepare("INSERT INTO contacts (name, category, family_user_id) VALUES ('Sammel Familie', 'misc', ?)").run(bulkFamUser).lastInsertRowid);
    // Ein Ehemaliger ist kein Mitglied mehr (#1381, #3402): sein Kontakt
    // loescht sich mit, bleibt nicht in `kept` stehen.
    const exId = Number(database.prepare("INSERT INTO contacts (name, category, family_user_id) VALUES ('Sammel Ehemalig', 'misc', ?)").run(deactivatedUserId).lastInsertRowid);
    const keepId = (await jsend(base, 'POST', { name: 'Sammel bleibt' })).body.data.id;
    const gone = 999999;
    const res = await jsend(base, 'DELETE', { ids: [...ids, famId, exId, gone] });
    assert(res.status === 200, `Status ${res.status} ${JSON.stringify(res.body)}`);
    assert(res.body.data.deleted === 4, `deleted ${JSON.stringify(res.body.data)}`);
    assert(JSON.stringify(res.body.data.kept) === JSON.stringify([famId]), `kept ${JSON.stringify(res.body.data.kept)}`);
    const left = database.prepare('SELECT id FROM contacts WHERE id IN (?, ?, ?, ?, ?, ?)').all(...ids, famId, exId, keepId).map((/** @type {any} */ r) => r.id);
    assert(JSON.stringify(left.sort((/** @type {number} */ a, /** @type {number} */ b) => a - b)) === JSON.stringify([famId, keepId].sort((a, b) => a - b)), `uebrig ${JSON.stringify(left)}`);
    assert(database.prepare('SELECT 1 FROM users WHERE id = ?').get(deactivatedUserId), 'die users-Zeile des Ehemaligen ist weg');
  });

  await asyncTest('DELETE / ohne ids oder mit mehr als 500 ids -> 400', async () => {
    assert((await jsend(base, 'DELETE', {})).status === 400, 'ohne ids');
    assert((await jsend(base, 'DELETE', { ids: [] })).status === 400, 'leere Liste');
    const many = Array.from({ length: 501 }, (_, i) => i + 1);
    assert((await jsend(base, 'DELETE', { ids: many })).status === 400, '501 ids');
  });

  await asyncTest('POST /import legt viele Kontakte in einer Anfrage an und nennt Fehler je Eintrag', async () => {
    const res = await jsend(`${base}/import`, 'POST', { contacts: [
      { name: 'Import Eins', birthday: '1980-01-02', phones: [{ label: 'mobile', value: '+491701234567', isPrimary: true }] },
      { name: 'x'.repeat(5000) },
      { firstName: 'Import', lastName: 'Zwei', birthday: '2000-03-04', birthday_year_unknown: true },
      { name: 'Import Drei', category: 'gibt-es-nicht' },
    ] });
    assert(res.status === 201, `Status ${res.status} ${JSON.stringify(res.body)}`);
    const { created, failed } = res.body.data;
    assert(created.length === 2, `created ${created.length}`);
    assert(created[0].name === 'Import Eins' && created[0].phones?.length === 1, `erster ${JSON.stringify(created[0])}`);
    assert(created[1].name === 'Import Zwei' && created[1].birthday_year_unknown === 1, `zweiter ${JSON.stringify(created[1])}`);
    assert(JSON.stringify(failed.map((/** @type {any} */ f) => f.index)) === '[1,3]', `failed ${JSON.stringify(failed)}`);
    assert(failed[0].reason === 'contacts_name_too_long' && failed[0].params?.limit > 0, `Grund ${JSON.stringify(failed[0])}`);
    assert(typeof failed[1].error === 'string', `Fehlertext ${JSON.stringify(failed[1])}`);
    const stored = database.prepare("SELECT COUNT(*) AS n FROM contacts WHERE name IN ('Import Eins', 'Import Zwei')").get().n;
    assert(stored === 2, `gespeichert ${stored}`);
  });

  await asyncTest('POST /import ohne contacts oder mit mehr als 200 -> 400', async () => {
    assert((await jsend(`${base}/import`, 'POST', {})).status === 400, 'ohne contacts');
    const many = Array.from({ length: 201 }, (_, i) => ({ name: `Viele ${i}` }));
    assert((await jsend(`${base}/import`, 'POST', { contacts: many })).status === 400, '201 Kontakte');
  });

  // ------------------------------------------------------------------
  // #2128: Kontakt-Fotos.
  // Vor diesem Fix: CONTACT_SELECT enthielt contacts.photo in jeder
  // Listen-Antwort; POST/PUT ignorierten das Feld; GET /:id/photo
  // existierte nicht; vCard-4-PHOTO wurde beim CardDAV-Sync fallen gelassen.
  // ------------------------------------------------------------------
  await asyncTest('GET / liefert has_photo, aber kein photo-Feld (#2128)', async () => {
    const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const created = await jsend(base, 'POST', { name: 'Foto-Kontakt', photo: PHOTO });
    const id = created.body.data.id;
    const list = (await jget(base)).body.data;
    const item = list.find((/** @type {Record<string, any>} */ c) => c.id === id);
    assert(item?.has_photo === 1, `Liste: has_photo sollte 1 sein, ist ${item?.has_photo}`);
    assert(!('photo' in (item ?? {})), `Liste: photo darf nicht im Payload stehen`);
    const detail = (await jget(`${base}/${id}`)).body.data;
    // AUCH DAS DETAIL FUEHRT DIE BYTES NICHT MEHR (Review zu #2128). Vorher
    // stand hier `detail.photo === PHOTO`: die Karte setzte den Spaltenwert
    // direkt in ihr `src`, und bei einer vor #2128 synchronisierten Zeile sind
    // das nackte Base64-Zeichen - kein Bild. Jede Antwort sagt nur, OB es ein
    // Foto gibt; das Bild kommt ueber GET /:id/photo.
    assert(detail.has_photo === 1, `Detail: has_photo sollte 1 sein, ist ${detail.has_photo}`);
    assert(!('photo' in detail), 'Detail: photo darf nicht im Payload stehen');
  });

  await asyncTest('ein vor #2128 synchronisiertes Foto (nackte Base64) wird ueberall gelesen', async () => {
    // DER FALL, DER JEDE BESTANDSINSTALLATION TRIFFT. Bis #2128 schrieb der
    // CardDAV-Sync `vcard.photo = value`, also die nackten Base64-Zeichen ohne
    // `data:`-Praefix, und `maybeUpdate()` schreibt eine belegte Spalte nie neu.
    // Vor dem Fix beantwortete GET /:id/photo genau diese Zeilen mit 500 und die
    // Karte setzte den Spaltenwert als `src` - also kein Bild.
    const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const created = await jsend(base, 'POST', { name: 'Altbestand-Foto' });
    const id = created.body.data.id;
    // Am Router vorbei in die Spalte, so wie der alte Sync es hinterliess.
    db.get().prepare('UPDATE contacts SET photo = ? WHERE id = ?').run(PNG_B64, id);

    const item = (await jget(base)).body.data.find((/** @type {Record<string, any>} */ c) => c.id === id);
    assert(item?.has_photo === 1, `Liste: has_photo sollte 1 sein, ist ${item?.has_photo}`);
    assert(!('photo' in (item ?? {})), 'Liste: photo darf nicht im Payload stehen');

    const detail = (await jget(`${base}/${id}`)).body.data;
    assert(detail.has_photo === 1, `Detail: has_photo sollte 1 sein, ist ${detail.has_photo}`);
    assert(!('photo' in detail), 'Detail: photo darf nicht im Payload stehen');

    const res = await fetch(`${base}/${id}/photo`);
    assert(res.status === 200, `Status ${res.status} - eine Bestandszeile muss gelesen werden`);
    // Der Typ wird an der Signatur ERKANNT: der alte Sync nahm pauschal jpeg an,
    // die Bytes sind aber ein PNG.
    assert(res.headers.get('content-type') === 'image/png',
      `Content-Type: ${res.headers.get('content-type')} - der Typ kommt aus den Bytes, nicht aus einer Annahme`);
    assert((await res.arrayBuffer()).byteLength > 0, 'Kein Inhalt');
  });

  await asyncTest('ein Spaltenwert, der kein Bild ist, ist 422 mit Grund - nicht 500', async () => {
    const created = await jsend(base, 'POST', { name: 'Kaputtes Foto' });
    const id = created.body.data.id;
    db.get().prepare('UPDATE contacts SET photo = ? WHERE id = ?').run('nicht-einmal-base64!!!', id);
    const res = await fetch(`${base}/${id}/photo`);
    assert(res.status === 422, `Status ${res.status} - ein unlesbarer Spaltenwert ist kein Serverfehler`);
    const body = await res.json();
    assert(body.reason === 'contacts_photo_unreadable', `reason: ${body.reason}`);
    // Und die Liste laeuft weiter, sie faellt nicht mit der einen Zeile.
    const item = (await jget(base)).body.data.find((/** @type {Record<string, any>} */ c) => c.id === id);
    assert(item?.has_photo === 1, 'die Liste nennt das Foto weiter - nur das Bild selbst fehlt');
  });

  await asyncTest('das Schema prueft photo: Typ, Gestalt und Laenge, mit dem Grund der Route (#2128)', async () => {
    // Eingaben prueft das Schema, nicht der Handler: die Ablehnung nennt das Feld.
    for (const [photo, reason] of /** @type {Array<[unknown, string]>} */ ([
      ['kein-bild', 'contacts_photo_not_an_image'],
      [42, 'contacts_photo_not_an_image'],
      ['data:image/svg+xml;base64,PHN2Zz4=', 'contacts_photo_not_an_image'],
    ])) {
      const res = await jsend(base, 'POST', { name: 'Schema-Foto', photo });
      assert(res.status === 400, `${JSON.stringify(photo)}: Status ${res.status}`);
      assert(res.body.reason === reason, `${JSON.stringify(photo)}: reason ${res.body.reason}`);
      assert(res.body.fields?.some((/** @type {any} */ f) => f.path === 'body/photo'), `${JSON.stringify(photo)}: das Feld ist nicht benannt`);
    }
    // null und "" heissen "kein Foto" und gehen durch.
    for (const photo of [null, '']) {
      const res = await jsend(base, 'POST', { name: 'Ohne Foto', photo });
      assert(res.status === 201 || res.status === 200, `${JSON.stringify(photo)}: Status ${res.status}`);
    }
  });

  await asyncTest('der Content-Type kommt nur aus der Allowlist, nie aus dem Spaltenwert (#2128)', async () => {
    // Ein SVG aus derselben Origin waere ein Skript-Traeger; der Leser darf den
    // deklarierten Typ einer data-URL nicht ungeprueft in den Kopf schreiben.
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
    const created = await jsend(base, 'POST', { name: 'SVG-Foto' });
    const id = created.body.data.id;
    db.get().prepare('UPDATE contacts SET photo = ? WHERE id = ?').run(`data:image/svg+xml;base64,${svg}`, id);
    const res = await fetch(`${base}/${id}/photo`);
    assert(res.status === 422, `Status ${res.status}, Content-Type ${res.headers.get('content-type')} - SVG darf nie ausgeliefert werden`);

    // Ein falsches Etikett (PNG-Bytes als jpeg, wie ein vCard ohne TYPE=) wird
    // an der Signatur erkannt statt abgewiesen.
    const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const mislabeled = (await jsend(base, 'POST', { name: 'Falsches Etikett' })).body.data.id;
    db.get().prepare('UPDATE contacts SET photo = ? WHERE id = ?').run(`data:image/jpeg;base64,${PNG_B64}`, mislabeled);
    const res2 = await fetch(`${base}/${mislabeled}/photo`);
    assert(res2.status === 200 && res2.headers.get('content-type') === 'image/png',
      `Status ${res2.status}, Content-Type ${res2.headers.get('content-type')} - der Typ kommt aus den Bytes`);
  });

  await asyncTest('der ETag ist ein Inhalts-Hash, nicht die Laenge (#2128)', async () => {
    // Vorher war der ETag die Bytelaenge: zwei verschiedene Bilder gleicher
    // Groesse galten als dasselbe, und `If-None-Match` beantwortete das eine
    // mit dem anderen. Zwei 1x1-PNGs unterschiedlicher Farbe sind genau so ein Paar.
    const A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAcc5G2wAAAABJRU5ErkJggg==';
    const a = (await jsend(base, 'POST', { name: 'ETag A', photo: A })).body.data.id;
    const b = (await jsend(base, 'POST', { name: 'ETag B', photo: B })).body.data.id;

    const resA = await fetch(`${base}/${a}/photo`);
    const resB = await fetch(`${base}/${b}/photo`);
    const etagA = resA.headers.get('etag');
    const etagB = resB.headers.get('etag');
    assert(etagA && etagB, 'beide Antworten brauchen einen ETag');
    // Die Vorbedingung der Probe: gleich lang, verschiedener Inhalt.
    assert(A.length === B.length, 'die Probe braucht zwei gleich lange Bilder');
    assert(etagA !== etagB, `gleich lange, verschiedene Bilder brauchen verschiedene ETags (${etagA})`);

    // Der bedingte GET trifft noch, und der Kopf sagt nachfragen statt ein Jahr behalten.
    const again = await fetch(`${base}/${a}/photo`, { headers: { 'If-None-Match': etagA ?? '' } });
    assert(again.status === 304, `derselbe Inhalt muss 304 sein, war ${again.status}`);
    // Die 304 traegt den Validator und dieselbe Politik wie die 200 (RFC 9110
    // 15.4.5): sonst setzt server/index.js `no-store` darauf, und der Browser
    // verwirft das gerade bestaetigte Bild. Vorbild: /people/:id/avatar.
    assert(again.headers.get('etag') === etagA, `die 304 muss den ETag tragen, war ${again.headers.get('etag')}`);
    assert(again.headers.get('cache-control') === 'private, no-cache',
      `die 304 muss private, no-cache tragen, war ${again.headers.get('cache-control')}`);
    assert(/\bprivate\b/.test(resA.headers.get('cache-control') ?? ''), 'die 200 muss private sein');
    const cc = resA.headers.get('cache-control') ?? '';
    assert(/no-cache/.test(cc), `Cache-Control muss nachfragen lassen, ist: ${cc}`);
    assert(!/immutable|max-age=31536000/.test(cc),
      `eine Adresse, die sich nie aendert, darf nicht ein Jahr unveraenderlich sein: ${cc}`);
  });

  await asyncTest('GET /:id/photo liefert Bild-Bytes mit ETag (#2128)', async () => {
    const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const created = await jsend(base, 'POST', { name: 'Foto-Endpoint', photo: PHOTO });
    const id = created.body.data.id;
    const res = await fetch(`${base}/${id}/photo`);
    assert(res.status === 200, `Status ${res.status}`);
    assert(res.headers.get('content-type')?.startsWith('image/png'), `Content-Type: ${res.headers.get('content-type')}`);
    assert(res.headers.get('etag'), `ETag fehlt`);
    const buf = await res.arrayBuffer();
    assert(buf.byteLength > 0, `Kein Inhalt`);
  });

  await asyncTest('PUT /:id kann photo setzen und entfernen (#2128)', async () => {
    const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const created = await jsend(base, 'POST', { name: 'Foto-PUT' });
    const id = created.body.data.id;
    // AUCH DIE PUT-ANTWORT FUEHRT DIE BYTES NICHT (#3329). Hier stand
    // `withPhoto.body.data.photo === PHOTO`: PUT gab `CONTACT_SELECT` ungefiltert
    // zurueck. Ob das Foto gesetzt ist, sagt `has_photo`; die Bytes liest das
    // Detail ueber GET /:id/photo.
    const withPhoto = await jsend(`${base}/${id}`, 'PUT', { photo: PHOTO });
    assert(withPhoto.body.data.has_photo === 1, `nach PUT: has_photo sollte 1 sein, ist ${withPhoto.body.data.has_photo}`);
    assert(!('photo' in withPhoto.body.data), 'nach PUT: photo darf nicht im Payload stehen');
    assert((await fetch(`${base}/${id}/photo`)).status === 200, 'nach PUT: das Bild liegt unter /:id/photo');
    const removed = await jsend(`${base}/${id}`, 'PUT', { photo: null });
    assert(removed.body.data.has_photo === 0, `nach Entfernen: has_photo sollte 0 sein, ist ${removed.body.data.has_photo}`);
    assert(!('photo' in removed.body.data), 'nach Entfernen: photo darf nicht im Payload stehen');
  });

  await asyncTest('POST / und POST /import antworten mit has_photo, ohne photo (#3329)', async () => {
    // Vor dem Fix las `createdContact()` `SELECT * FROM contacts`: die Bytes
    // standen in der Antwort, `has_photo` fehlte, und ein API-Client bekam
    // eine andere Gestalt als von Liste und Detail.
    const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const created = (await jsend(base, 'POST', { name: 'Foto-POST', photo: PHOTO })).body.data;
    assert(created.has_photo === 1, `POST: has_photo sollte 1 sein, ist ${created.has_photo}`);
    assert(!('photo' in created), 'POST: photo darf nicht im Payload stehen');
    // Dieselbe Gestalt wie das Detail: jedes Feld des Details steht auch in
    // der Antwort des Anlegens (und umgekehrt).
    const detail = (await jget(`${base}/${created.id}`)).body.data;
    assert(JSON.stringify(Object.keys(created).sort()) === JSON.stringify(Object.keys(detail).sort()),
      `POST und Detail tragen verschiedene Felder: ${Object.keys(created).sort()} / ${Object.keys(detail).sort()}`);
    const plain = (await jsend(base, 'POST', { name: 'Ohne-Foto-POST' })).body.data;
    assert(plain.has_photo === 0, `POST ohne Foto: has_photo sollte 0 sein, ist ${plain.has_photo}`);
    assert(!('photo' in plain), 'POST ohne Foto: photo darf nicht im Payload stehen');
    const imported = (await jsend(`${base}/import`, 'POST', { contacts: [{ name: 'Foto-Import', photo: PHOTO }] })).body.data.created[0];
    assert(imported.has_photo === 1, `Import: has_photo sollte 1 sein, ist ${imported.has_photo}`);
    assert(!('photo' in imported), 'Import: photo darf nicht im Payload stehen');
  });

  await asyncTest('POST / mit ungültigem Foto → 400 (#2128)', async () => {
    const { status } = await jsend(base, 'POST', { name: 'Foto-Invalid', photo: 'not-a-data-url' });
    assert(status === 400, `Status ${status}`);
  });
} finally {
  server.close();
  try { fs.unlinkSync(process.env.DB_PATH); } catch { /* egal */ }
}

console.log(`\n[Contacts-Routes-Test] Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen\n`);
process.exit(failed > 0 ? 1 : 0);
