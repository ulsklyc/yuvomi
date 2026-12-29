/**
 * Dokumente-Modul: UX-/UI-Audit-Verträge.
 *
 * Pinnt die Befunde des UX-Audits, damit sie nicht zurückfallen. Jeder Test
 * benennt das konkrete Fehlverhalten, das er verhindert — nicht nur die Regel.
 *
 * Seit Phase 4 Strang C (PR 3b) liest diese Suite keine Datei der
 * Dokumentenseite mehr: was die Seite zeichnet und tut, misst
 * test:documents-dialogs (und list, errors) am laufenden Programm. Hier stehen
 * nur noch die Zusagen an fremde Dateien - Hilfsmodule, Server, Texte und
 * geteilte Stylesheets - und die Programme dieser Hilfsmodule.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { getSupportedLocales } from '../public/i18n.js';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { COMPONENT_SHEETS, SHELL_SHEETS, appCss, live } from './drawn-app.js';
import { withGlobals } from './overview-harness/stage.js';
import { DESKTOP, PHONE, at, elementOf } from './css-cascade.js';
import { drawing, len, token, val } from './drawn-masters.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(HERE, rel), 'utf8');

const de = JSON.parse(read('../public/locales/de.json'));

// --------------------------------------------------------
// P1 — CSS-Reihenfolge, Fokus, Touch
// --------------------------------------------------------

test('die Dropzone zeigt den Tastaturfokus des versteckten Datei-Inputs, auf jeder Seite, die eine traegt', () => {
  // Der Input ist sr-only (1x1px, geclippt), aber mit Tab erreichbar: ohne den Ring an der Zone
  // verschwand der Fokus beim Durchtabben spurlos.
  const pages = new Set();
  for (const { m, css, els } of drawing('.document-dropzone')) {
    pages.add(m.page);
    const [zone] = els;
    const outline = (/** @type {Map<any, Set<string>>} */ states) => len(val(css, zone, 'outline-width', DESKTOP, { state: live(states) }) ?? '0px');
    assert.equal(outline(new Map()), 0, `${m.page}: in Ruhe kein Ring`);
    assert.ok(outline(new Map([[zone, new Set(['focus-within'])]])) > 0, `${m.page}: der Ring bei Fokus darin`);
  }
  assert.ok(pages.has('calendar') && pages.has('documents'), `Reichweite: ${[...pages]}`);
});

test('kompakte Chips halten das Touch-Maß über die Zeigergenauigkeit, nicht die Breite', () => {
  // Ein Tablet im Hochformat (768-1023px) ist Touch und bekam über eine reine
  // max-width-Regel 32px-Chips - unter dem 44pt-Minimum.
  const chip = elementOf('<button class="filter-chip filter-chip--sm"></button>', 'button');
  const height = (/** @type {any} */ env) => len(val(appCss(), chip, 'min-height', env));
  for (const width of [390, 800, 1024, 1280]) {
    assert.ok(height(at(PHONE, { width })) >= 44, `${width}px am Finger: ${height(at(PHONE, { width }))}px`);
    assert.equal(height(at(DESKTOP, { width })), len(token('--target-md')), `${width}px am Zeiger: das kompakte Maß`);
  }
});

// --------------------------------------------------------
// P2 — Konsistenz
// --------------------------------------------------------

test('die geteilte Chip-Vokabel: kein Seitenblatt zeichnet den Chip anders als die Shell', () => {
  // Die Dokumente zeichnen `.filter-chip filter-chip--sm` (test:documents-list).
  const LOOK = ['display', 'min-height', 'padding-left', 'padding', 'gap', 'border-radius', 'border', 'border-top-width', 'border-top-color', 'background-color', 'color', 'font-size', 'font-weight'];
  const chips = ['filter-chip', 'filter-chip filter-chip--sm', 'filter-chip filter-chip--active'].map((cls) => elementOf(`<button class="${cls}"></button>`, 'button'));
  const look = (/** @type {string} */ own) => [DESKTOP, PHONE].flatMap((env) => chips.map((chip) => LOOK.map((prop) => val(appCss(own), chip, prop, env))));
  const shell = look('');
  assert.ok(shell.every((chip) => chip.filter((v) => v != null).length >= 6), 'Reichweite: die Shell allein zeichnet ihn');
  for (const sheet of readdirSync(resolve(HERE, '../public/styles')).filter((f) => f.endsWith('.css') && !SHELL_SHEETS.includes(f) && !COMPONENT_SHEETS.includes(f))) {
    assert.deepEqual(look(sheet), shell, `${sheet} zeichnet den Chip anders`);
  }
});

// --------------------------------------------------------
// P3 — Restbefunde
// --------------------------------------------------------

// Welche Upload-Ziele zur Wahl stehen, haelt test-settings-sync-browser.js.

test('alle unterstützten Sprachen enthalten die Optionen für die Ordnerlöschung', () => {
  const localeDir = resolve(HERE, '../public/locales');
  const files = readdirSync(localeDir).filter((file) => file.endsWith('.json'));
  const keys = [
    'deleteFolderImpact',
    'deleteFolderKeepDocuments',
    'deleteFolderKeepDocuments_one',
    'deleteFolderWithDocuments',
    'deleteFolderWithDocuments_one',
    'deleteFolderDocumentsUnavailable',
    'deleteFolderLinkedRecords',
    'folderDeletedWithDocumentsToast',
    'folderDeletedWithDocumentsToast_one',
    'folderDeletePartialToast',
    'folderDeleteContentsChangedBeforeCommitToast',
    'folderDeleteContentsChangedToast',
    'folderDeleteContentsChangedWithFailuresToast',
    'folderDeleteInProgressToast',
  ];

  for (const file of files) {
    const documents = JSON.parse(read(`../public/locales/${file}`)).documents;
    for (const key of keys) {
      assert.equal(typeof documents?.[key], 'string', `${file}: ${key} fehlt`);
      assert.notEqual(documents[key].trim(), '', `${file}: ${key} ist leer`);
    }
    assert.equal('deleteFolderConfirmDetail' in documents, false,
      `${file}: deleteFolderConfirmDetail wird nicht mehr verwendet`);
    assert.equal('deleteFolderSubtreeDetail' in documents, false,
      `${file}: deleteFolderSubtreeDetail wird nicht mehr verwendet`);
    assert.equal('deleteFolderSubtreeDetail_one' in documents, false,
      `${file}: deleteFolderSubtreeDetail_one wird nicht mehr verwendet`);
  }

  const english = JSON.parse(read('../public/locales/en.json')).documents;
  assert.match(english.deleteFolderLinkedRecords, /^If you also delete the documents,/);
});

// --------------------------------------------------------
// Folder tree upload
// --------------------------------------------------------

test('every supported locale contains the complete folder-upload text set', () => {
  const localeDir = resolve(HERE, '../public/locales');
  const files = readdirSync(localeDir).filter((file) => file.endsWith('.json'));
  const reference = JSON.parse(read('../public/locales/de.json')).documents.folderUpload;
  const expectedKeys = Object.keys(reference || {}).sort();
  assert.ok(expectedKeys.length > 0, 'de.json must define documents.folderUpload');

  for (const file of files) {
    const strings = JSON.parse(read(`../public/locales/${file}`)).documents?.folderUpload;
    assert.ok(strings, `${file}: documents.folderUpload is missing`);
    // Pluralvarianten der eigenen Sprache (cs `uploadAction_few`) sind erlaubt, alle
    // anderen Abweichungen nicht - dieselbe Regel wie test:i18n (#1473).
    const reference = new Set(expectedKeys);
    const own = Object.keys(strings)
      .filter((key) => reference.has(key) || !allowedPluralVariant(key, reference, file.replace(/\.json$/, '')))
      .sort();
    assert.deepEqual(own, expectedKeys, `${file}: key set does not match`);
    for (const key of expectedKeys) {
      assert.equal(typeof strings[key], 'string', `${file}: ${key} is not a string`);
      assert.notEqual(strings[key].trim(), '', `${file}: ${key} is empty`);
    }
  }
});

test('folder-upload count labels have singular forms in every supported locale', () => {
  const localeDir = resolve(HERE, '../public/locales');
  const countKeys = ['selectedFolder', 'uploadAction', 'uploadedToast'];

  for (const file of readdirSync(localeDir).filter((entry) => entry.endsWith('.json'))) {
    const strings = JSON.parse(read(`../public/locales/${file}`)).documents.folderUpload;
    for (const key of countKeys) {
      assert.equal(typeof strings[`${key}_one`], 'string', `${file}: ${key}_one is missing`);
      assert.notEqual(strings[`${key}_one`].trim(), '', `${file}: ${key}_one is empty`);
    }
  }
});

test('new folder-upload locale copy does not introduce em or en dashes', () => {
  for (const file of ['ru.json', 'uk.json']) {
    const strings = JSON.parse(read(`../public/locales/${file}`)).documents.folderUpload;
    for (const value of Object.values(strings)) {
      assert.doesNotMatch(value, /[—–]/, `${file}: folder-upload copy must use hyphens`);
    }
  }
});

// --------------------------------------------------------
// Teilen ueber das Teilen-Menue des Geraets (D#1014)
// --------------------------------------------------------
import { isShareableMime, fileShareSupport } from '../public/utils/web-share.ts';
import { allowedPluralVariant } from './i18n-plural-keys.js';
import { readFileSync } from './read-source.js';

test('die Teilbarkeit eines Typs wohnt in web-share.ts', () => {
  // Die Web Share API kennt keine Office-Formate. Wer die Liste im Viewer ein
  // zweites Mal ausschriebe, haette beim naechsten Upload-Typ zwei Wahrheiten.
  // Dass jeder teilbare Typ auch hochladbar ist, misst test:document-storage an der Antwort des Servers.
  assert.equal(isShareableMime('application/pdf'), true);
  assert.equal(isShareableMime('image/jpeg; charset=binary'), true, 'MIME-Parameter duerfen die Antwort nicht kippen');
  for (const office of [
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ]) {
    assert.equal(isShareableMime(office), false, `${office} steht nicht auf der Liste der Web Share API`);
  }
});

test('fileShareSupport unterscheidet Typ, Kontext und Browser - und fragt canShare mit einer leeren Probe', () => {
  // Seit der Re-Critique 2026-09-25 (P2) sind "kein sicherer Kontext" und "der
  // Browser kann es nicht" zwei Antworten: der Hinweis nannte in einem
  // sicheren Kontext ohne navigator.share HTTPS als moegliche Ursache.
  const seen = [];
  const nav = { share() {}, canShare(data) { seen.push(data); return true; } };
  class FakeFile {
    constructor(parts, name, opts) { this.parts = parts; this.name = name; this.type = opts?.type; }
  }
  const pdf = { name: 'pass.pdf', mime_type: 'application/pdf' };
  assert.equal(fileShareSupport({ name: 'x.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, { navigator: nav, secure: true, FileCtor: FakeFile }), 'type');
  assert.equal(fileShareSupport(pdf, { navigator: nav, secure: false, FileCtor: FakeFile }), 'insecure', 'ohne sicheren Kontext gibt es navigator.share() nicht');
  assert.equal(fileShareSupport(pdf, { navigator: { share() {} }, secure: true, FileCtor: FakeFile }), 'browser', 'share ohne canShare reicht nicht');
  assert.equal(fileShareSupport(pdf, { navigator: { canShare: () => true }, secure: true, FileCtor: FakeFile }), 'browser', "'share' in navigator ist nicht die Frage");
  assert.equal(fileShareSupport(pdf, { navigator: { share() {}, canShare: () => false }, secure: true, FileCtor: FakeFile }), 'browser', 'der Browser hat das letzte Wort');
  assert.equal(fileShareSupport(pdf, { navigator: nav, secure: true, FileCtor: FakeFile }), 'ok');
  // Die Probe traegt den Typ und keinen Inhalt: gefragt wird, BEVOR geladen ist.
  const probe = seen.at(-1).files[0];
  assert.equal(probe.type, 'application/pdf');
  assert.deepEqual(probe.parts, []);
  assert.equal(fileShareSupport(pdf, { navigator: { share() {}, canShare() { throw new TypeError('nope'); } }, secure: true, FileCtor: FakeFile }), 'browser', 'ein werfendes canShare ist ein Nein, kein Absturz');
  // Ohne sicheren Kontext entscheidet der Kontext, auch wenn der Browser es koennte.
  assert.equal(fileShareSupport(pdf, { navigator: { share() {}, canShare: () => false }, secure: false, FileCtor: FakeFile }), 'insecure');
});

test('die Texte des Teilens stehen in de.json', () => {
  for (const key of ['shareAction', 'sharePreparing', 'shareUnsupportedType', 'shareInsecure', 'shareBrowserUnsupported', 'shareFailed']) {
    assert.equal(typeof de.documents[key], 'string', `de.json: documents.${key} fehlt`);
  }
});

// --------------------------------------------------------
// Critique 2026-09-25 - Werkzeug-Last (Entscheidung 1)
// --------------------------------------------------------

const facets = await import('../public/utils/document-facets.ts').catch(() => null);

test('die Facetten-Zaehler zaehlen unter der aktiven Suche (als Programm)', () => {
  // Bei "Keine Treffer" zaehlten Kategorien und Ordner weiter 9 - ein Zaehler,
  // der auf eine Liste zeigt, die es unter dieser Suche nicht gibt.
  assert.ok(facets, 'public/utils/document-facets.ts fehlt');
  const docs = [
    { id: 1, name: 'Police Hausrat', category: 'insurance', folder_id: 10, original_name: 'a.pdf' },
    { id: 2, name: 'Kfz-Schein', category: 'vehicle', folder_id: 11, original_name: 'b.pdf' },
    { id: 3, name: 'Arztbrief', description: 'Hausarzt Befund', category: 'medical', folder_id: null, original_name: 'c.pdf' },
    { id: 4, name: 'Police Kfz', category: 'insurance', folder_id: 11, original_name: 'd.pdf' },
  ];
  const folders = [{ id: 10, parent_id: null }, { id: 11, parent_id: 10 }];
  const subtreeOf = (id) => new Set(id === 10 ? [10, 11] : [id]);

  const cat = facets.categoryFacetCounts(docs, { query: 'police' });
  assert.equal(cat.get(''), 2);
  assert.equal(cat.get('insurance'), 2);
  assert.equal(cat.get('vehicle'), undefined, 'Kfz-Schein trifft "police" nicht');

  const none = facets.categoryFacetCounts(docs, { query: 'gibt es nicht' });
  assert.equal(none.get(''), 0, 'eine Suche ohne Treffer zaehlt 0, nicht den Bestand');

  const fold = facets.folderFacetCounts(docs, folders, { query: 'haus', subtreeOf });
  assert.equal(fold.get(''), 2, 'Name UND Beschreibung zaehlen');
  assert.equal(fold.get('__none'), 1);
  assert.equal(fold.get('10'), 1, 'Teilbaum: nur der Treffer in 10 selbst');
  assert.equal(fold.get('11'), 0);

  // Die andere Achse greift weiter zusammen mit der Suche.
  const scoped = facets.folderFacetCounts(docs, folders, {
    query: 'police', inScope: (doc) => doc.category === 'insurance', subtreeOf,
  });
  assert.equal(scoped.get('10'), 2, 'Ordner 10 zaehlt die Police aus seinem Unterordner mit');
});

test('die Sortierung ist umkehrbar und kennt je Schluessel ihre natuerliche Richtung (als Programm)', () => {
  assert.ok(facets, 'public/utils/document-facets.ts fehlt');
  const docs = [
    { name: 'b', updated_at: '2026-01-02', file_size: 5, expires_at: '2026-03-01' },
    { name: 'a', updated_at: '2026-01-03', file_size: 1, expires_at: null },
    { name: 'c', updated_at: '2026-01-01', file_size: 9, expires_at: '2026-02-01' },
  ];
  const names = (list) => list.map((d) => d.name).join('');
  assert.equal(names(facets.sortDocuments(docs, { sort: 'name' })), 'abc');
  assert.equal(names(facets.sortDocuments(docs, { sort: 'name', direction: 'desc' })), 'cba');
  assert.equal(names(facets.sortDocuments(docs, { sort: 'updated' })), 'abc', 'Neueste zuerst');
  assert.equal(names(facets.sortDocuments(docs, { sort: 'updated', direction: 'asc' })), 'cba');
  assert.equal(names(facets.sortDocuments(docs, { sort: 'size' })), 'cba', 'Groesste zuerst');
  assert.equal(names(facets.sortDocuments(docs, { sort: 'expiring' })), 'cba');
  assert.equal(names(facets.sortDocuments(docs, { sort: 'expiring', direction: 'desc' })), 'bca',
    'ohne Ablaufdatum bleibt in beiden Richtungen am Ende');
  assert.equal(facets.defaultSortDirection('name'), 'asc');
  assert.equal(facets.defaultSortDirection('updated'), 'desc');
});

test('der Nebenweg zum Ordner hat seinen Text in de.json', () => {
  assert.equal(typeof de.documents.folderUpload.chooseFolder, 'string');
  assert.match(de.documents.folderUpload.chooseFolder, /^oder /);
});

// --------------------------------------------------------
// Critique 2026-09-25, Entscheidung 3 - Ablauf mobil
// --------------------------------------------------------

const expiry = await import('../public/shared/document-expiry.ts').catch(() => null);

test('Zeile und Viewer lesen den Ablauf aus EINER Regel (als Programm)', () => {
  assert.ok(expiry, 'public/shared/document-expiry.ts fehlt');
  const status = (state, days) => ({ state, days, endDateKey: '2026-09-30' });
  // Zeile: nur wenn es Aufmerksamkeit braucht.
  assert.equal(expiry.expiryChipSpec(null), null);
  assert.equal(expiry.expiryChipSpec(status('valid', 200)), null);
  assert.deepEqual(expiry.expiryChipSpec(status('expiring', 5)),
    { tone: 'expiring', key: 'documents.expiringInDays', params: { count: 5 }, shortKey: 'documents.expiringShort' });
  assert.deepEqual(expiry.expiryChipSpec(status('expired', -10)),
    { tone: 'unavailable', key: 'documents.expiredDays', params: { count: 10 }, shortKey: 'documents.expiredShort' });
  // Viewer: immer, wenn ein Datum gesetzt ist - auch weit in der Zukunft.
  assert.equal(expiry.expiryViewerSpec(null), null);
  assert.deepEqual(expiry.expiryViewerSpec(status('valid', 200)),
    { tone: null, key: 'documents.expiryValidUntil', dateKey: '2026-09-30' });
  assert.deepEqual(expiry.expiryViewerSpec(status('expiring', 5)),
    { tone: 'expiring', key: 'documents.expiryEndsOn', dateKey: '2026-09-30' });
  assert.deepEqual(expiry.expiryViewerSpec(status('expired', -10)),
    { tone: 'unavailable', key: 'documents.expiryEndedOn', dateKey: '2026-09-30' });
  for (const key of ['expiryValidUntil', 'expiryEndsOn', 'expiryEndedOn']) {
    assert.match(de.documents[key] || '', /\{\{date\}\}/, `documents.${key} traegt {{date}}`);
  }
});

// --------------------------------------------------------
// Critique 2026-09-25, Entscheidung 2 - Vorschaubilder lokaler Dokumente
// --------------------------------------------------------

const thumbs = await import('../public/utils/document-thumbs.ts').catch(() => null);

const MB = 1024 * 1024;
const localDoc = (over = {}) => ({
  id: 1, updated_at: '2026-09-25 10:00:00', storage_backend: 'local',
  mime_type: 'application/pdf', file_size: 120000, ...over,
});

test('eine Vorschau bekommen nur lokale Bilder und PDFs bis 10 MB (als Programm)', () => {
  assert.ok(thumbs, 'public/utils/document-thumbs.ts fehlt');
  const kind = thumbs.documentThumbKind;
  assert.equal(kind(localDoc()), 'pdf');
  for (const mime of ['image/jpeg', 'image/png', 'image/webp', 'IMAGE/JPEG; charset=binary']) {
    assert.equal(kind(localDoc({ mime_type: mime })), 'image', mime);
  }
  // Andere Typen: nichts zu zeigen, und kein Abruf.
  for (const mime of ['text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/svg+xml', '', null]) {
    assert.equal(kind(localDoc({ mime_type: mime })), null, String(mime));
  }
  // Paperless liefert ein Vorschaubild (#4091), aber nur mit bestehendem Konto
  // und nur Paperless; eine WebDAV-Datei kaeme ganz ueber das Netz eines Dritten.
  const paperless = { storage_backend: 'dms', dms_account_id: 3, dms_provider: 'paperless', mime_type: null, file_size: null };
  assert.equal(kind(localDoc(paperless)), 'image');
  assert.equal(kind(localDoc({ ...paperless, dms_account_id: null })), null, 'das Konto ist geloescht');
  assert.equal(kind(localDoc({ ...paperless, dms_provider: 'papra' })), null, 'Papra kennt kein Vorschaubild');
  for (const backend of ['dms', 'webdav']) {
    assert.equal(kind(localDoc({ storage_backend: backend })), null, backend);
  }
  // Drive liefert sein eigenes Vorschaubild (#2061): ein Bild, auch zu einer
  // PDF, und ohne Groessengrenze - die Datei wird nicht gelesen.
  for (const size of [120000, 40 * MB, null]) {
    assert.equal(kind(localDoc({ storage_backend: 'google_drive', file_size: size })), 'image', `Drive ${size}`);
  }
  assert.equal(kind(localDoc({ storage_backend: 'google_drive', mime_type: 'text/plain' })), null);
  assert.equal(kind(localDoc({ storage_backend: undefined, storage_provider: 'external' })), null, 'Altzeile eines DMS-Links');
  assert.equal(kind(localDoc({ storage_backend: undefined, storage_provider: 'local' })), 'pdf', 'Altzeile lokal');
  // Grenze: 10 MB gerade noch, darueber die Glyphe; unbekannte Groesse nie.
  assert.equal(kind(localDoc({ file_size: 10 * MB })), 'pdf');
  assert.equal(kind(localDoc({ file_size: 10 * MB + 1 })), null);
  for (const size of [0, -1, null, undefined, 'viel']) {
    assert.equal(kind(localDoc({ file_size: size })), null, `Groesse ${size}`);
  }
  assert.equal(kind(null), null);
});

/** Ein Abruf, der erst auf Zuruf antwortet - so laesst sich die Nebenlaeufigkeit zaehlen. */
function deferredFetch() {
  const calls = [];
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    calls.push({ url, init, resolve, reject });
  });
  const ok = (size = 1000) => ({ ok: true, status: 200, blob: async () => ({ size, type: 'application/pdf', arrayBuffer: async () => new ArrayBuffer(8) }) });
  return { calls, fetchImpl, ok };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('Vorschauen laden hoechstens zwei gleichzeitig und ohne HTTP-Cache (als Programm)', async () => {
  assert.ok(thumbs, 'public/utils/document-thumbs.ts fehlt');
  const net = deferredFetch();
  const ac = new AbortController();
  const store = thumbs.createDocumentThumbs({
    signal: ac.signal,
    fetchImpl: net.fetchImpl,
    renderers: { pdf: async () => 'data:image/jpeg;base64,AA', image: async () => 'data:image/webp;base64,AA' },
  });
  const loads = [1, 2, 3, 4, 5].map((id) => store.load(localDoc({ id })));
  await tick();
  assert.equal(net.calls.length, 2, 'zwei Abrufe, drei warten');
  assert.equal(store.queued, 3);
  // Jede Datei wird ohne HTTP-Cache geholt: keine Kopie auf der Platte.
  for (const call of net.calls) {
    assert.equal(call.init.cache, 'no-store');
    assert.equal(call.init.credentials, 'same-origin');
    assert.equal(call.init.signal, ac.signal, 'der Abruf faellt mit der Seite');
    assert.match(call.url, /^\/api\/v1\/documents\/\d+\/preview$/);
  }
  net.calls[0].resolve(net.ok());
  await tick(); await tick(); await tick();
  assert.equal(net.calls.length, 3, 'ein freier Platz zieht genau einen nach');
  net.calls.slice(1).forEach((call) => call.resolve(net.ok()));
  await tick(); await tick(); await tick();
  net.calls.slice(3).forEach((call) => call.resolve(net.ok()));
  assert.deepEqual(await Promise.all(loads), Array(5).fill('data:image/jpeg;base64,AA'));
  assert.equal(net.calls.length, 5);
  // Zweiter Blick: aus dem Seitenspeicher, ohne neuen Abruf.
  assert.equal(store.peek(localDoc({ id: 3 })), 'data:image/jpeg;base64,AA');
  assert.equal(await store.load(localDoc({ id: 3 })), 'data:image/jpeg;base64,AA');
  assert.equal(net.calls.length, 5);
  // Eine ersetzte Datei (neues updated_at) ist eine neue Vorschau.
  assert.equal(store.peek(localDoc({ id: 3, updated_at: '2026-09-26 08:00:00' })), undefined);
  // Ohne Anspruch kein Abruf.
  assert.equal(await store.load(localDoc({ id: 9, file_size: 11 * MB })), null);
  assert.equal(net.calls.length, 5);
});

test('#4088: ein haengendes Drive haelt die Vorschauen lokaler Dateien nicht auf, auch Paperless nicht', async () => {
  assert.ok(thumbs, 'public/utils/document-thumbs.ts fehlt');
  const net = deferredFetch();
  const store = thumbs.createDocumentThumbs({
    signal: new AbortController().signal,
    fetchImpl: net.fetchImpl,
    renderers: { pdf: async () => 'pdf', image: async () => 'image' },
  });
  const drive = [1, 2, 3].map((id) => localDoc({ id, storage_backend: 'google_drive' }));
  const paperless = [4, 5, 6].map((id) => localDoc({ id, storage_backend: 'dms', dms_account_id: 3, dms_provider: 'paperless' }));
  for (const doc of [...drive, ...paperless]) store.load(doc);
  const local = store.load(localDoc({ id: 7 }));
  await tick();
  assert.deepEqual(net.calls.map((call) => call.url.split('/documents/')[1]),
    ['1/thumbnail', '2/thumbnail', '4/thumbnail', '5/thumbnail', '7/preview'], 'je Quelle zwei');
  assert.equal(store.queued, 2);
  net.calls[4].resolve(net.ok());
  assert.equal(await local, 'pdf');
  store.clear();
  assert.equal(store.queued, 0);
});

test('ein Raster aus Drive-Dateien holt nur Vorschaubilder, nie eine Datei (#2061)', async () => {
  const net = deferredFetch();
  assert.ok(thumbs, 'public/utils/document-thumbs.ts fehlt');
  const store = thumbs.createDocumentThumbs({
    signal: new AbortController().signal,
    fetchImpl: net.fetchImpl,
    renderers: { pdf: async () => 'pdf-renderer', image: async () => 'data:image/webp;base64,AA' },
  });
  const drive = (/** @type {number} */ id) => localDoc({ id, storage_backend: 'google_drive', file_size: 40 * MB });
  const loads = [drive(1), drive(2), localDoc({ id: 3, storage_backend: 'webdav' })].map((doc) => store.load(doc));
  await tick();
  assert.deepEqual(net.calls.map((call) => call.url), [1, 2].map((id) => `/api/v1/documents/${id}/thumbnail`));
  assert.deepEqual(net.calls.map((call) => call.init.cache), ['no-store', 'no-store'], 'keine Kopie im Browser-Cache');
  net.calls[0].resolve(net.ok());
  net.calls[1].resolve({ ok: false, status: 415 });
  assert.deepEqual(await Promise.all(loads), ['data:image/webp;base64,AA', null, null]);
  await store.load(drive(2));
  assert.equal(net.calls.length, 2, 'ohne Vorschaubild: kein zweiter Versuch');
});

test('der Vorschau-Speicher lebt nur im Seitenspeicher', async () => {
  // Arztbriefe und Ausweise: eine Kopie in IndexedDB, localStorage oder der
  // Cache-API laege unverschluesselt auf dem Geraet und ueberlebte die Abmeldung.
  const { createDocumentThumbs } = /** @type {NonNullable<typeof thumbs>} */ (thumbs);
  /** @type {string[]} */
  const touched = [];
  const watched = (/** @type {string} */ name) => new Proxy({}, { get: (_, key) => { touched.push(`${name}.${String(key)}`); return () => {}; } });
  await withGlobals({
    ...Object.fromEntries(['localStorage', 'sessionStorage', 'indexedDB', 'caches'].map((name) => [name, watched(name)])),
    navigator: new Proxy({}, { get: (_, key) => { touched.push(`navigator.${String(key)}`); return undefined; } }),
  }, async () => {
    const net = deferredFetch();
    const store = createDocumentThumbs({
      signal: new AbortController().signal, fetchImpl: net.fetchImpl,
      renderers: { pdf: async () => 'data:image/jpeg;base64,AA', image: async () => 'x', dispose() {} },
    });
    const docs = [localDoc(), localDoc({ id: 2, mime_type: 'image/png' }), localDoc({ id: 3, storage_backend: 'google_drive' })];
    for (const [i, doc] of docs.entries()) {
      const first = store.load(doc);
      await tick();
      assert.equal(net.calls[i].init.cache, 'no-store', 'auch der HTTP-Cache des Browsers behaelt keine Kopie');
      net.calls[i].resolve(net.ok());
      const shown = await first;
      assert.ok(shown, `Reichweite: Dokument ${doc.id} hat eine Vorschau`);
      assert.equal(await store.load(doc), shown);
      assert.equal(net.calls.length, i + 1, 'der zweite Blick kommt aus dem Speicher der Seite');
    }
    store.clear();
  });
  assert.deepEqual(touched, []);
});

test('beim Verlassen der Seite faellt der Vorschau-Speicher (als Programm)', async () => {
  assert.ok(thumbs, 'public/utils/document-thumbs.ts fehlt');
  const net = deferredFetch();
  const ac = new AbortController();
  let disposed = 0;
  const store = thumbs.createDocumentThumbs({
    signal: ac.signal,
    fetchImpl: net.fetchImpl,
    renderers: { pdf: async () => 'data:image/jpeg;base64,AA', image: async () => 'x', dispose: () => { disposed += 1; } },
  });
  const first = store.load(localDoc({ id: 1 }));
  await tick();
  net.calls[0].resolve(net.ok());
  assert.equal(await first, 'data:image/jpeg;base64,AA');
  assert.equal(store.size, 1);
  // Zwei laufen, zwei warten - dann verlaesst man die Seite.
  const running = [2, 3].map((id) => store.load(localDoc({ id })));
  const waiting = store.load(localDoc({ id: 4 }));
  const late = store.load(localDoc({ id: 5 }));
  await tick();
  assert.equal(store.queued, 2);
  ac.abort();
  assert.equal(store.size, 0, 'nichts bleibt im Speicher');
  assert.equal(store.queued, 0, 'die Warteschlange ist leer');
  assert.equal(disposed, 1, 'der pdf.js-Worker wird beendet');
  assert.equal(await waiting, null, 'ein wartender Auftrag haengt nicht ewig');
  assert.equal(await late, null);
  // Der abgebrochene Abruf endet still, auch wenn er noch eine Datei liefert.
  net.calls[1].reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  net.calls[2].resolve(net.ok());
  assert.deepEqual(await Promise.all(running), [null, null]);
  assert.equal(store.size, 0, 'was nach dem Verlassen ankommt, wird nicht mehr gespeichert');
  // Und danach loest nichts mehr einen Abruf aus.
  const calls = net.calls.length;
  assert.equal(await store.load(localDoc({ id: 6 })), null);
  assert.equal(net.calls.length, calls);
});

test('kaputte und geschuetzte Dateien enden in der Glyphe, Programmierfehler nicht (als Programm)', async () => {
  assert.ok(thumbs, 'public/utils/document-thumbs.ts fehlt');
  const pdfError = (name) => Object.assign(new Error(name), { name });
  const behaviours = {
    1: () => { throw pdfError('PasswordException'); },
    2: () => { throw pdfError('InvalidPDFException'); },
    3: () => { throw new TypeError('renderer is broken'); },
  };
  let fetches = 0;
  const store = thumbs.createDocumentThumbs({
    signal: new AbortController().signal,
    fetchImpl: async (/** @type {string} */ url) => {
      fetches += 1;
      if (url.includes('/7/')) return { ok: false, status: 415 };
      if (url.includes('/8/')) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, blob: async () => ({ size: url.includes('/9/') ? 11 * MB : 10, type: 'application/pdf', arrayBuffer: async () => new ArrayBuffer(8) }) };
    },
    renderers: { pdf: async () => behaviours[currentId](), image: async () => 'x' },
  });
  let currentId = 0;
  for (const id of [1, 2]) {
    currentId = id;
    assert.equal(await store.load(localDoc({ id })), null, `Fall ${id} -> Glyphe`);
    assert.equal(store.peek(localDoc({ id })), null, 'gemerkt: kein zweiter Versuch');
  }
  assert.equal(await store.load(localDoc({ id: 7 })), null, 'HTTP 415');
  assert.equal(await store.load(localDoc({ id: 8 })), null, 'offline');
  assert.equal(await store.load(localDoc({ id: 9 })), null, 'Antwort groesser als angegeben');
  const before = fetches;
  await store.load(localDoc({ id: 1 }));
  assert.equal(fetches, before, 'ein gescheitertes Dokument wird nicht erneut geholt');
  currentId = 3;
  await assert.rejects(store.load(localDoc({ id: 3 })), /renderer is broken/, 'ein TypeError im eigenen Code wird nicht verschluckt');
  assert.equal(thumbs.isExpectedThumbError(new ReferenceError('x')), false);
  assert.equal(thumbs.isExpectedThumbError(pdfError('UnknownErrorException')), true);
});

// --------------------------------------------------------
// Critique 2026-09-25, Entscheidungen 4 und 5 - Rollen, Kanon, Polish
// --------------------------------------------------------

const roving = await import('../public/utils/roving-toolbar.ts').catch(() => null);
const LOCALES = readdirSync(resolve(HERE, '../public/locales')).filter((f) => f.endsWith('.json'));

test('Kategorie und Ordner sagen in de.json, wofuer sie stehen', () => {
  // Zwei Ordnungsachsen nebeneinander ("Versicherung" und "Versicherungen"),
  // und nirgends stand, wann welche gilt (Critique H10). Option A: beide
  // bleiben, die Rolle steht dabei - Art des Dokuments gegen Ablageort.
  // Seit R24 (G4-Dokumente-P3-2) stehen die Saetze hinter "Mehr dazu" (hintFoldHtml)
  // statt unter jedem Feld.
  assert.match(de.documents.categoryHint, /Art/);
  assert.match(de.documents.folderHint, /Ablageort/);
  assert.match(de.documents.categoryFilterLabel, /Art des Dokuments/);
  assert.match(de.documents.folderFilterLabel, /Ablageort/);
});

test('Ordner gleich Kategorie steht einmal da - die Regel (als Programm)', () => {
  assert.equal(typeof facets?.folderRepeatsCategory, 'function', 'folderRepeatsCategory fehlt in document-facets.js');
  assert.equal(facets.folderRepeatsCategory('Schule', 'Schule'), true);
  assert.equal(facets.folderRepeatsCategory(' schule ', 'Schule'), true);
  // Die Pluralform der Kategorie sagt dasselbe (Re-Critique 2026-09-25:
  // "Versicherung · Versicherungen"). Sprachneutral ueber eine kurze Endung.
  assert.equal(facets.folderRepeatsCategory('Versicherungen', 'Versicherung'), true, 'Plural der Kategorie');
  assert.equal(facets.folderRepeatsCategory('Reise', 'Reisen'), true, 'Singular der Kategorie');
  assert.equal(facets.folderRepeatsCategory('Tax', 'Taxes'), true);
  assert.equal(facets.folderRepeatsCategory('Okullar', 'Okul'), true, 'tr: -lar');
  assert.equal(facets.folderRepeatsCategory('Steuererklaerungen', 'Steuern'), false, 'ein eigenes Wort bleibt sichtbar');
  assert.equal(facets.folderRepeatsCategory('Schulbus', 'Schule'), false, 'kein Praefix, keine Dopplung');
  assert.equal(facets.folderRepeatsCategory('Arbeitsvertrag', 'Arbeit'), false, 'lange Endung = anderes Wort');
  assert.equal(facets.folderRepeatsCategory('Ev', 'Evler'), false, 'zu kurzer Stamm traegt keine Aussage');
  assert.equal(facets.folderRepeatsCategory('', 'Schule'), false);
  assert.equal(facets.folderRepeatsCategory(null, 'Schule'), false);
  assert.equal(facets.folderRepeatsCategory('', ''), false, 'kein Ordner ist keine Dopplung');
  assert.equal(facets.showsFolderChip({ folder_id: 1, folder_name: 'Schule' }, 'Schule', ''), false);
});

test('die rovende Symbolleiste: ein Einstieg, Pfeile laufen nur ueber sichtbare Knoepfe (als Programm)', () => {
  // Sam: 3 Tab-Stopps je Dokument, 27 bei neun Dokumenten. Die Aktionsleiste
  // ist eine Symbolleiste mit rovingem tabindex (APG toolbar); dass die
  // Dokumentzeile sie traegt, misst test:documents-list.
  assert.ok(roving, 'public/utils/roving-toolbar.ts fehlt');
  const { rovingIndex } = roving;
  assert.equal(rovingIndex('ArrowRight', 0, 3), 1);
  assert.equal(rovingIndex('ArrowRight', 2, 3), 0, 'am Ende zurueck an den Anfang');
  assert.equal(rovingIndex('ArrowLeft', 0, 3), 2);
  assert.equal(rovingIndex('Home', 2, 3), 0);
  assert.equal(rovingIndex('End', 0, 3), 2);
  assert.equal(rovingIndex('ArrowDown', 0, 3), null, 'Hoch/Runter bleibt dem Scrollen');
  assert.equal(rovingIndex('Tab', 0, 3), null);
  assert.equal(rovingIndex('ArrowRight', 0, 0), null);
  // Ausgeblendete Aktionen (Herunterladen unter 30rem) zaehlen nicht mit -
  // sonst liefe der Pfeil auf ein unsichtbares Ziel und der Fokus verschwaende.
  const item = (name, shown) => ({ name, getClientRects: () => (shown ? [{}] : []) });
  const bar = { querySelectorAll: () => [item('view', true), item('download', false), item('menu', true)] };
  assert.deepEqual(roving.toolbarItems(bar).map((el) => el.name), ['view', 'menu']);
  assert.match(de.documents.actionsFor, /\{\{name\}\}/);
});

test('der Ablauf-Chip hat eine Kurzform: Regel und Texte (als Programm)', () => {
  // Mobil stand "Seit 10 Tagen abge..." - die Zahl, um die es geht, fiel weg.
  const status = (state, days) => ({ state, days, endDateKey: '2026-09-30' });
  assert.deepEqual(expiry.expiryChipSpec(status('expiring', 5)),
    { tone: 'expiring', key: 'documents.expiringInDays', params: { count: 5 }, shortKey: 'documents.expiringShort' });
  assert.deepEqual(expiry.expiryChipSpec(status('expired', -10)),
    { tone: 'unavailable', key: 'documents.expiredDays', params: { count: 10 }, shortKey: 'documents.expiredShort' });
  assert.equal(de.documents.expiredShort, 'Abgelaufen');
  assert.match(de.documents.expiringShort, /\{\{count\}\}/);
});

test('kein Gedankenstrich in den Dokument- und Beleg-Texten, in keiner Sprache', () => {
  for (const file of LOCALES) {
    const data = JSON.parse(read(`../public/locales/${file}`));
    const name = data.inventory?.attachmentDocumentName ?? '';
    assert.doesNotMatch(name, /[\u2013\u2014]/, `${file}: inventory.attachmentDocumentName`);
    for (const [key, value] of Object.entries(data.documents || {})) {
      if (typeof value === 'string') assert.doesNotMatch(value, /[\u2013\u2014]/, `${file}: documents.${key}`);
    }
  }
});

// --------------------------------------------------------
// Runde 2 nach der Re-Critique 2026-09-25 (30/40)
// --------------------------------------------------------

const localeData = (file) => JSON.parse(read(`../public/locales/${file}`));

test('Fristen: der Ablauf-Chip heisst nach dem, was er zaehlt - in jeder Sprache', () => {
  assert.equal(de.documents.expiringFilterLabel, 'Fristen');
  assert.notEqual(localeData('en.json').documents.expiringFilterLabel, 'Expiring soon', 'en sagt nicht mehr "bald"');
  for (const file of LOCALES) {
    const docs = localeData(file).documents;
    assert.ok(docs.expiringFilterGroupLabel?.trim(), `${file}: documents.expiringFilterGroupLabel fehlt`);
    if (file !== 'de.json') assert.notEqual(docs.expiringFilterGroupLabel, de.documents.expiringFilterGroupLabel, `${file}: uebersetzt`);
  }
});

test('der Tab-Stopp einer Leiste liegt nie auf einem ausgeblendeten Knopf - auch nach einer Groessenaenderung (als Programm)', () => {
  // Das Auge traegt im Markup den Einstieg. Unter 30rem ist es ausgeblendet,
  // und ein Einstieg auf display: none nimmt die ganze Leiste aus der Tab-Kette.
  const item = (name, shown, tabIndex) => ({ name, shown, tabIndex, getClientRects() { return this.shown ? [{}] : []; } });
  const view = item('view', false, 0);
  const download = item('download', false, -1);
  const kebab = item('menu', true, -1);
  const items = [view, download, kebab];
  const toolbar = {
    querySelector: (sel) => (sel === '[tabindex="0"]' ? items.find((el) => el.tabIndex === 0) ?? null : null),
    querySelectorAll: () => items,
  };
  const root = () => ({ dataset: {}, addEventListener() {}, querySelectorAll: () => [toolbar] });
  roving.repairRovingStops(root());
  assert.deepEqual(items.map((el) => el.tabIndex), [-1, -1, 0], 'der Kebab ist der erste sichtbare Eintrag');
  assert.equal(roving.firstRovingStop(root()), kebab, 'die Sprungmarke findet genau diesen Einstieg');
  assert.equal(roving.firstRovingStop({ querySelectorAll: () => [] }), null);

  // Breit angefangen, dann schmal geworden (Drehen, Fenster, Ordnerleiste):
  // die Leiste muss ihren Einstieg nachziehen, ohne neu gezeichnet zu werden.
  view.shown = true;
  view.tabIndex = 0;
  kebab.tabIndex = -1;
  const observed = [];
  let onResize = null;
  const before = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { constructor(fn) { onResize = fn; } observe(el) { observed.push(el); } disconnect() {} };
  try {
    const list = root();
    roving.wireRovingToolbars(list);
    assert.deepEqual(observed, [list], 'die Liste wird beobachtet');
    view.shown = false;
    onResize([]);
    assert.deepEqual(items.map((el) => el.tabIndex), [-1, -1, 0]);
  } finally {
    globalThis.ResizeObserver = before;
  }
});

test('gleiche Leisten werden einmal gemessen, andere Saetze fuer sich', () => {
  // getClientRects() in einer aufgeschobenen Zeile (content-visibility) legt
  // deren Layout nach - je Zeile gefragt, war die Liste doppelt so langsam.
  /** @type {number[]} */
  const asked = [];
  const item = (/** @type {number} */ row, /** @type {string} */ action, /** @type {boolean} */ shown, /** @type {number} */ tabIndex) => ({
    tabIndex,
    tagName: 'BUTTON',
    hidden: false,
    getAttribute: (/** @type {string} */ name) => (name === 'data-action' ? action : null),
    getClientRects() { asked.push(row); return shown ? [1] : []; },
  });
  const bar = (/** @type {number} */ row, /** @type {boolean} */ readBar) => {
    // Verwaltbar: Auge aus, Kebab da. Nur lesen: umgekehrt.
    const items = [item(row, 'view', readBar, 0), item(row, 'menu', !readBar, -1)];
    return {
      items,
      hasAttribute: (/** @type {string} */ name) => name === 'data-read-bar' && readBar,
      querySelector: () => items.find((el) => el.tabIndex === 0) ?? null,
      querySelectorAll: () => items,
    };
  };
  const bars = [bar(0, false), bar(1, false), bar(2, true), bar(3, false), bar(4, true)];
  assert.ok(roving);
  roving.repairRovingStops({ querySelectorAll: () => bars });
  assert.deepEqual(bars.map((b) => b.items.map((el) => el.tabIndex).join()), ['-1,0', '-1,0', '0,-1', '-1,0', '0,-1']);
  assert.deepEqual([...new Set(asked)], [0, 2], 'gemessen wird nur die erste Leiste jedes Satzes');
});

test('der Ordner-Kebab nennt seinen Ordner - in jeder Sprache', () => {
  for (const file of LOCALES) {
    const docs = localeData(file).documents;
    assert.match(docs.folderActionsFor ?? '', /\{\{name\}\}/, `${file}: documents.folderActionsFor mit {{name}}`);
    assert.equal(docs.folderActions, undefined, `${file}: der namenlose Schluessel ist weg`);
  }
});

test('die Sprungmarke wird beim Tabben sichtbar und ist in jeder Sprache benannt', () => {
  const hits = drawing('a.sr-only', (m) => m.page === 'documents');
  assert.ok(hits.length > 0, 'Reichweite: die Dokumente zeichnen eine Sprungmarke');
  for (const { m, css, els } of hits) {
    const shown = (/** @type {string[]} */ ...states) => ['clip', 'width', 'overflow'].map((prop) => val(css, els[0], prop, DESKTOP, { state: live(new Map([[els[0], new Set(states)]])) }));
    assert.deepEqual(shown(), ['rect(0, 0, 0, 0)', '1px', 'hidden'], `${m.state}: in Ruhe unsichtbar`);
    assert.deepEqual(shown('focus', 'focus-visible'), ['auto', 'auto', 'visible'], `${m.state}: beim Tabben im Bild`);
  }
  for (const file of LOCALES) assert.ok(localeData(file).documents.skipToDocuments?.trim(), `${file}: documents.skipToDocuments`);
});

test('der Teilen-Hinweis nennt in jeder Sprache die Ursache - HTTPS nur, wenn es an der Verbindung liegt', () => {
  for (const file of LOCALES) {
    const docs = localeData(file).documents;
    assert.match(docs.shareInsecure ?? '', /HTTPS/, `${file}: shareInsecure nennt die Verbindung`);
    assert.ok(docs.shareBrowserUnsupported?.trim(), `${file}: shareBrowserUnsupported fehlt`);
    assert.doesNotMatch(docs.shareBrowserUnsupported, /HTTPS|HTTP/, `${file}: der Browser-Fall schickt niemanden zu HTTPS`);
    assert.equal(docs.shareUnavailable, undefined, `${file}: der Sammel-Schluessel ist weg`);
  }
});

test('der Kategorie-Hinweis nennt echte Kategorien als Beispiele, in jeder Sprache ihre eigenen', () => {
  // Re-Critique P3: "Rechnung, Vertrag oder Ausweis" sind keine Kategorien.
  for (const file of LOCALES) {
    const docs = localeData(file).documents;
    for (const category of ['finance', 'insurance', 'school']) {
      assert.ok(docs.categoryHint.includes(docs.category[category]), `${file}: categoryHint nennt "${docs.category[category]}"`);
    }
  }
});

test('die festen Ordnerzeilen fluchten mit dem Baum: die Regel (als Programm)', () => {
  // "Alle Dokumente" und "Kein Ordner" hatten keinen Pfeil-Platz, ihre Symbole
  // standen 32px links von denen der eigenen Ordner (Re-Critique 2026-09-25).
  assert.equal(typeof facets?.folderRowLead, 'function', 'folderRowLead fehlt in utils/document-facets.ts');
  const { folderRowLead } = facets;
  assert.equal(folderRowLead({ managed: false }, true), 'slot', 'feste Zeile neben einem Baum bekommt den Platzhalter');
  assert.equal(folderRowLead({ managed: false }, false), 'none', 'ohne eigene Ordner ruecken die festen Zeilen nicht ein');
  assert.equal(folderRowLead({ managed: true, branch: true }, true), 'toggle');
  assert.equal(folderRowLead({ managed: true, branch: false }, true), 'slot');
});

test('die Sichtbarkeit steht nur an Dokumenten, die vom Standard abweichen: die Regel (als Programm)', () => {
  // "Ganze Familie" stand auf JEDER Zeile (Re-Critique 2026-09-25) - der
  // Standard als Rauschen, das die Ausnahmen (privat, ausgewaehlte Personen)
  // unsichtbar machte. Eine Angabe, die ueberall gleich ist, sagt nichts.
  assert.equal(facets?.DOCUMENT_DEFAULT_VISIBILITY, 'family', 'der Standard steht an EINER Stelle');
  assert.equal(typeof facets?.showsVisibility, 'function', 'showsVisibility fehlt in document-facets.js');
  assert.equal(facets.showsVisibility('family'), false);
  assert.equal(facets.showsVisibility('private'), true);
  assert.equal(facets.showsVisibility('restricted'), true);
});

test('Chip-Zaehler und Ordnerzaehler mischen aus derselben Tinte', () => {
  // Der Ordnerzaehler lag auf --color-surface-2, in Dark dunkler als die Buehne
  // ("schwarze Loecher"), waehrend die Chip-Zaehler currentColor mischen: zwei
  // Rezepte fuer dieselbe Sache (Re-Critique 2026-09-25).
  const css = appCss('documents.css');
  const ground = (/** @type {string} */ cls) => val(css, elementOf(`<span class="${cls}"></span>`, 'span'), 'background-color', DESKTOP);
  assert.equal(ground('filter-chip__count'), `color-mix(in srgb, currentColor ${token('--tint-state')}, transparent)`);
  const [folder] = drawing('.documents-folder-item__count', (m) => m.page === 'documents');
  assert.ok(folder, 'Reichweite: ein Ordnerzaehler ist gezeichnet');
  assert.equal(val(folder.css, folder.els[0], 'background-color', DESKTOP), ground('filter-chip__count'));
});

test('das Sammel-Loeschen sagt, dass es keinen Papierkorb gibt - in jeder Sprache (R11)', () => {
  // Mit dem Umzug in die Pille (R11 H4) fiel der Detailsatz der alten Leiste
  // weg: von Yuvomi gespeicherte Dateien verschwinden aus dem Speicher, einen
  // Papierkorb gibt es nicht. Die Pille haette danach nur noch "3 Dokumente
  // loeschen?" gefragt - und das liest sich wie jede andere Rueckfrage.
  assert.match(de.documents.bulkDeleteConfirmDetail ?? '', /Papierkorb/);
  assert.match(de.documents.bulkDeleteConfirmDetail ?? '', /endgültig/);
  const dir = resolve(HERE, '../public/locales');
  const locales = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(locales.length, getSupportedLocales().length);
  for (const file of locales) {
    const value = JSON.parse(readFileSync(resolve(dir, file), 'utf8')).documents?.bulkDeleteConfirmDetail;
    assert.ok(typeof value === 'string' && value.trim().length > 0, `${file}: documents.bulkDeleteConfirmDetail fehlt`);
    assert.doesNotMatch(value, /\{\{count\}\}/, `${file}: die Detailzeile zaehlt nicht, sie hat keine Pluralform`);
  }
});

test('im gewaehlten Ordner nennt die Zeile den Ordner nicht noch einmal: die Regel (als Programm)', () => {
  // Re-Critique 2026-09-25: im Ordner "Belege" trug jede Zeile den Chip
  // "Belege" - das sagt die Breadcrumb schon. Dokumente aus UNTERordnern
  // (der Ordnerfilter zeigt sie mit) behalten ihren Ordner: das ist dort Auskunft.
  assert.equal(typeof facets?.showsFolderChip, 'function', 'showsFolderChip fehlt in document-facets.js');
  const { showsFolderChip } = facets;
  const doc = { folder_id: 7, folder_name: 'Belege' };
  assert.equal(showsFolderChip(doc, 'Finanzen', ''), true, 'in "Alle Dokumente" steht der Ordner');
  assert.equal(showsFolderChip(doc, 'Finanzen', '7'), false, 'im eigenen Ordner nicht');
  assert.equal(showsFolderChip(doc, 'Finanzen', 7), false, 'Zahl oder Text - dieselbe Auswahl');
  assert.equal(showsFolderChip({ folder_id: 9, folder_name: 'Kassenbons' }, 'Finanzen', '7'), true, 'Unterordner bleibt sichtbar');
  assert.equal(showsFolderChip({ folder_id: 3, folder_name: 'Versicherungen' }, 'Versicherung', ''), false, 'die Dopplungsregel gilt weiter');
  assert.equal(showsFolderChip({ folder_id: null, folder_name: null }, 'Finanzen', '__none'), false, 'ohne Ordner kein Chip');
});

test('die andere Ansicht der leeren Suche ist in jeder Sprache benannt', () => {
  for (const file of readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'))) {
    const locale = JSON.parse(read(`../public/locales/${file}`));
    for (const key of ['searchArchivedAction', 'searchActiveAction']) {
      assert.equal(typeof locale.documents?.[key], 'string', `${file}: documents.${key} fehlt`);
    }
  }
});

/* "DATEI HIER ABLEGEN" AUF DEM TELEFON (Critique R21, a4). Jede Ablage sagte
 * auch auf Touch "ablegen" - dort gibt es nichts abzulegen, man tippt. Jede
 * Ablage traegt jetzt ihren Satz fuer den Zeiger UND seinen Zwilling fuer den
 * Finger. Beide Saetze und welcher steht, messen die Suiten an der gezeichneten Ablage:
 * test:documents-dialogs, test:calendar-page, test:settings-copy (Modul hochladen) und
 * test:settings-admin-backup-browser. */
test('der Satz fuer den Finger sagt an jeder Ablage "tippen", kein Wort des Zeigers (Critique R21)', () => {
  for (const key of ['documents.dropzoneTitleTouch', 'settings.backupDropzoneTitleTouch', 'settings.installModuleDropzoneTitleTouch']) {
    const value = key.split('.').reduce((o, k) => o?.[k], de);
    assert.match(value ?? '', /^Tippen/, `${key}: der Finger tippt`);
    assert.doesNotMatch(value, /ablegen|ziehen|klicken/, `${key}: kein Wort des Zeigers`);
  }
});

// R21 S7 (Critique a4): die Rasterkarte war 417px hoch (Rahmen 3:4), bei
// 1440x900 stand die zweite Reihe nur halb im Bild. Quadratischer Rahmen, das
// Blatt darin ganz (`contain`): Karte 357px, zwei Reihen (1920: 463 -> 393).
// R22 (D11): das Raster ist nicht mehr Standard, die Vorschau kleiner - 4:3.
// --------------------------------------------------------
// R21 S8 (Critique a4): die Vorschau zeigt sofort das Poster der Kachel

// Critique R22 (D11, a4): Desktop-Standard ist die Liste, mobil traegt die Zeile
// Datum und Groesse, und der FAB zeigt "+" wie jeder Anlegen-Knopf.
// R23 S10 (Critique G4 P3): eine zu grosse Datei meldet sich bei der Wahl,
// nicht erst beim Absenden.
// R24 S10-F4 (Ulas 28.10.): schmal stehen die Handlungen des Betrachters im
// Mehr-Menue, der Kopf ist EINE Zeile (Kategorie, Blaettern, Menue). Gemessen
// 390px: Vorschau ab y206 -> y150. Die Eintraege loesen die Knoepfe der
// breiten Leiste aus (ein Weg je Handlung, Teilen bleibt im Tipp).