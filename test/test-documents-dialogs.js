/**
 * Modul: Test - die Dialoge der Dokumentenseite als Programm.
 * Zweck: Anlegen und Bearbeiten, Ordner hochladen, DMS verknuepfen und Ordner
 *        loeschen laufen hier durch die echte Seite (test/documents-harness.js):
 *        der Dialog wird gezeichnet, bedient und abgeschickt, gemessen wird,
 *        was er zeigt und was er an den Server schickt. Ersetzt die
 *        Schreibweise-Bloecke aus test-documents-ux.js (Phase 4 Strang C, PR 3b).
 * Ausfuehren: npm run test:documents-dialogs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDocuments, documentRow, settle, typeInto } from './documents-harness.js';
import { sheet, px, at, hasState, PHONE, DESKTOP } from './css-cascade.js';
import { FakeElement } from './fake-dom.js';
import { markupOf, mountedMarkup } from './lit-markup.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

/** Ein FileReader, der jede Datei sofort als Data-URL liest. */
class InstantReader {
  /** @type {string | null} */
  result = null;
  /** @type {(() => void) | null} */
  onload = null;
  /** @param {{ name: string }} file */
  readAsDataURL(file) {
    this.result = `data:application/pdf;base64,${file.name}`;
    globalThis.setTimeout(() => this.onload?.(), 0);
  }
}

/**
 * Eine gewaehlte Datei.
 * @param {string} name
 * @param {number} [size]
 */
const file = (name, size = 1000) => ({ name, size, type: 'application/pdf' });

/**
 * Oeffnet "Neues Dokument" ueber den FAB und zeichnet den Dialog.
 * @param {any} page
 */
async function openUpload(page) {
  await page.tap('#fab-new-document');
  return page.openDialog();
}

/**
 * Oeffnet "Bearbeiten" ueber das Menue der Zeile `id`.
 * @param {any} page
 * @param {number} id
 */
async function openEdit(page, id) {
  await page.tap(`.document-row[data-id="${id}"] [data-action="menu"]`);
  /** @type {FakeEl} */ (page.doc.querySelector('#documents-context-menu [data-action="edit"]')).click();
  await settle();
  return page.openDialog();
}

/**
 * Waehlt `files` im Datei-Feld des Dialogs.
 * @param {FakeEl} panel
 * @param {unknown[]} files
 */
function choose(panel, files) {
  const input = /** @type {any} */ (panel.querySelector('#document-file'));
  input.files = files;
  input.dispatchEvent({ type: 'change', bubbles: true });
}

/**
 * Schickt das Formular ab und wartet, bis das Speichern durch ist.
 * @param {FakeEl} panel
 */
async function submit(panel) {
  const form = /** @type {FakeEl} */ (panel.querySelector('#document-form'));
  form.dispatchEvent({ type: 'submit', bubbles: true });
  // Das Speichern liest Datei fuer Datei (FileReader ueber einen Timer): warten, bis der Knopf wieder frei ist.
  for (let i = 0; i < 40; i += 1) {
    await settle(10);
    await new Promise((resolve) => { globalThis.setTimeout(resolve, 0); });
    if (!(/** @type {any} */ (panel.querySelector('#document-submit'))?.disabled)) return;
  }
}

test('Anlegen: die Datei kommt vor dem Namen, der Name ist frei, Sonstiges ist gewaehlt, die Sichtbarkeit steht offen', async () => {
  /** @type {string[]} */
  const advanced = [];
  const hooks = { __advancedSection: (/** @type {string} */ inner) => { advanced.push(inner); return ''; } };
  await withDocuments({ hooks }, async (page) => {
    const { panel } = await openUpload(page);
    const order = [...panel.querySelectorAll('#document-file, #document-name')].map((el) => el.id);
    assert.deepEqual(order, ['document-file', 'document-name'], 'die Datei liefert den Namen und steht davor');
    assert.equal(panel.querySelector('#document-name')?.hasAttribute('required'), false, 'ohne Namen greift der Dateiname');
    assert.equal(panel.querySelector('#document-category option[selected]')?.getAttribute('value'), 'other');
    assert.ok(panel.querySelector('#document-visibility'), 'die Sichtbarkeit steht im Formular');
    assert.equal(advanced.some((inner) => inner.includes('document-visibility')), false, 'nicht hinter "Weitere Einstellungen"');
  });
  await withDocuments({}, async (page) => {
    const { panel } = await openEdit(page, 1);
    assert.equal(panel.querySelector('#document-name')?.hasAttribute('required'), true, 'beim Bearbeiten fuehrt der Name');
    assert.equal(panel.querySelector('#document-file'), null, 'beim Bearbeiten gibt es keine Datei');
    assert.equal(panel.querySelector('#document-category option[selected]')?.getAttribute('value'), 'insurance', 'die gespeicherte Kategorie');
  });
});

test('die Dateiwahl nimmt mehrere Dateien und die Typen des Servers', async () => {
  await withDocuments({ options: { allowed_mime_types: ['image/png', 'application/pdf'] } }, async (page) => {
    const { panel } = await openUpload(page);
    const input = /** @type {FakeEl} */ (panel.querySelector('#document-file'));
    assert.equal(input.hasAttribute('multiple'), true);
    assert.equal(input.getAttribute('accept'), 'image/png,application/pdf');
  });
});

test('die Groessengrenze kommt vom Server und greift schon bei der Wahl und beim Absenden', async () => {
  /** @type {unknown[][]} */
  const reported = [];
  const hooks = { __reportFieldError: (/** @type {unknown[]} */ ...args) => { reported.push(args); } };
  await withDocuments({ hooks, options: { max_file_size: 2000 }, globals: { FileReader: InstantReader } }, async (page) => {
    const { panel } = await openUpload(page);
    choose(panel, [file('gross.pdf', 3000)]);
    await until(() => reported.length > 0);
    assert.equal(reported.length, 1, 'gleich bei der Wahl');
    assert.equal(reported[0][1], 'documents.fileTooLargeNamed{"name":"gross.pdf"}');
    await submit(panel);
    assert.equal(reported.length, 2, 'und noch einmal beim Absenden');
    assert.deepEqual(page.writesAsked(), [], 'nichts geht an den Server');
    choose(panel, [file('klein.pdf', 1500)]);
    // Die Meldung bei der Wahl kommt nach einem Timer: erst einen abwarten, dann zaehlen.
    await new Promise((resolve) => { globalThis.setTimeout(resolve, 5); });
    await settle(20);
    assert.equal(reported.length, 2, 'unter der Grenze kein Fehler');
  });
});

test('Hochladen: der Name kommt aus der Datei, mehrere Dateien zaehlen am Knopf mit', async () => {
  /** @type {string[]} */
  const labels = [];
  /** @type {FakeEl | null} */
  let shown = null;
  const writes = { post: () => { labels.push(String(shown?.querySelector('#document-submit')?.textContent)); return { data: {} }; } };
  await withDocuments({ writes, globals: { FileReader: InstantReader } }, async (page) => {
    const { panel } = await openUpload(page);
    shown = panel;
    choose(panel, [file('Mietvertrag 2026.pdf')]);
    await submit(panel);
    assert.equal(/** @type {any} */ (page.bodies.get('POST /documents'))?.name, 'Mietvertrag 2026', 'ohne Namen der Dateiname ohne Endung');
    assert.equal(/** @type {any} */ (page.bodies.get('POST /documents'))?.category, 'other');
  });
  await withDocuments({ writes, globals: { FileReader: InstantReader } }, async (page) => {
    const { panel } = await openUpload(page);
    shown = panel;
    labels.length = 0;
    choose(panel, [file('a.pdf'), file('b.pdf')]);
    await submit(panel);
    assert.deepEqual(labels, ['documents.uploadProgress{"current":1,"total":2}', 'documents.uploadProgress{"current":2,"total":2}']);
    assert.equal(panel.querySelector('#document-submit')?.textContent, 'documents.uploadAction', 'danach wieder der Knopf');
  });
});

test('der Speicherort steht als Satz nur fuer Admins, mit Glyphe und Namen des Ziels', async () => {
  await withDocuments({ options: { active_upload_backend: 'google_drive' } }, async (page) => {
    const { panel } = await openUpload(page);
    const target = panel.querySelectorAll('.document-storage-target');
    assert.equal(target.length, 1);
    assert.equal(target[0].querySelector('i')?.getAttribute('data-lucide'), 'cloud-upload');
    assert.equal(target[0].textContent.trim(), 'documents.activeUploadTarget{"target":"documents.storageGoogleDrive"}');
    assert.equal(target[0].querySelector('a'), null, 'kein Link aus dem halb ausgefuellten Dialog');
  });
  await withDocuments({ user: { id: 2, role: 'member', display_name: 'Bo' } }, async (page) => {
    const { panel } = await openUpload(page);
    assert.equal(panel.querySelector('.document-storage-target'), null, 'ein Mitglied kann den Ort nicht aendern');
  });
});

const PAPERLESS = { id: 3, name: 'Paperless', provider: 'paperless' };
const HITS = [{ id: 501, title: 'Steuerbescheid', filename: 'bescheid.pdf', url: 'https://dms.example/d/501' }];

/**
 * Oeffnet "Aus dem DMS verknuepfen" ueber den Kopfknopf.
 * @param {any} page
 */
async function openDms(page) {
  await page.tap('#documents-dms-link-btn');
  const dialog = page.openDialog();
  await settle(20);
  return dialog;
}

test('DMS: das Suchfeld hat eine sichtbare Zeile darueber und seinen Namen genau einmal', async () => {
  await withDocuments({ options: { dms_accounts: [PAPERLESS] }, answers: { '/documents/dms/search': { data: HITS } } }, async (page) => {
    const { panel } = await openDms(page);
    const root = /** @type {FakeEl} */ (panel.querySelector('#dms-modal-root'));
    const line = /** @type {FakeEl} */ (root.firstElementChild);
    assert.equal(line.textContent, 'documents.dmsSearchLabel', 'sichtbar ueber dem Feld');
    assert.equal(line.getAttribute('aria-hidden'), 'true', 'nur Beschriftung - das Feld hiesse sonst doppelt');
    const input = /** @type {FakeEl} */ (root.querySelector('#dms-search'));
    const label = root.querySelector('label[for="dms-search"]');
    assert.equal(label?.textContent.trim(), 'documents.dmsSearchLabel', 'das Feld traegt den Namen selbst');
    assert.ok(root.children.indexOf(line) < root.children.indexOf(/** @type {FakeEl} */ (input.closest('#dms-modal-root > *'))), 'die Zeile steht ueber dem Feld');
  });
});

test('DMS: Suchen, keine Treffer und Fehler sind drei Zustaende, und der Fehler bietet "Erneut"', async () => {
  /** @type {(value: unknown) => void} */
  let answer = () => {};
  let fail = false;
  const search = () => (fail ? Promise.reject(new Error('offline')) : new Promise((resolve) => { answer = resolve; }));
  await withDocuments({ options: { dms_accounts: [PAPERLESS] }, answers: { '/documents/dms/search': search } }, async (page) => {
    const { panel } = await openDms(page);
    const results = /** @type {FakeEl} */ (panel.querySelector('#dms-results'));
    assert.equal(results.textContent, 'documents.dmsSearching', 'waehrend die Antwort aussteht');
    assert.equal(results.getAttribute('aria-busy'), 'true');
    answer({ data: [] });
    await settle(20);
    assert.equal(results.textContent, 'documents.dmsNoResults', 'eine leere Antwort ist "keine Treffer"');
    assert.equal(results.getAttribute('aria-busy'), 'false');
    fail = true;
    const input = /** @type {any} */ (panel.querySelector('#dms-search'));
    await typeInto(input, 'x');
    const error = /** @type {FakeEl} */ (results.querySelector('.dms-results__error'));
    assert.ok(error, 'ein Fehler ist kein leeres Ergebnis');
    assert.equal(error.getAttribute('role'), 'alert');
    assert.match(error.textContent, /^documents\.dmsSearchError/);
    const retry = /** @type {FakeEl} */ (error.querySelector('button'));
    assert.equal(retry.textContent, 'common.retry');
    fail = false;
    const before = page.asked.filter((/** @type {string} */ a) => a.startsWith('/documents/dms/search')).length;
    retry.click();
    await settle(20);
    const again = page.asked.filter((/** @type {string} */ a) => a.startsWith('/documents/dms/search'));
    assert.equal(again.length, before + 1, 'Erneut fragt noch einmal');
    assert.match(String(again.at(-1)), /q=x$/, 'mit demselben Begriff');
  });
});

test('DMS: Verknuepfen legt "Sonstiges" an, nie die gerade gefilterte Kategorie', async () => {
  await withDocuments({ options: { dms_accounts: [PAPERLESS] }, answers: { '/documents/dms/search': { data: HITS } } }, async (page) => {
    await page.tap('#documents-category [data-category="insurance"]');
    const { panel } = await openDms(page);
    /** @type {FakeEl} */ (panel.querySelector('.dms-result .btn--primary')).click();
    await settle(20);
    assert.deepEqual(page.bodies.get('POST /documents/dms/link'), { account_id: 3, dms_document_id: 501, category: 'other', visibility: 'family' });
  });
});

test('DMS: die Vorschau ist gross genug zum Erkennen und oeffnet ueber der Auswahl, Escape schliesst nur sie', async () => {
  await withDocuments({ options: { dms_accounts: [PAPERLESS] }, answers: { '/documents/dms/search': { data: HITS } } }, async (page) => {
    const { panel } = await openDms(page);
    const media = /** @type {FakeEl} */ (panel.querySelector('.dms-result__media'));
    const css = sheet('documents.css');
    assert.equal(px(css.value(media, 'width')), 72);
    assert.equal(px(css.value(media, 'height')), 96);
    const thumb = /** @type {any} */ (media.querySelector('img[data-thumb]'));
    assert.match(css.value(thumb, 'object-position') ?? '', /^top\b/, 'der Kopf der Seite, nicht ihre Mitte');
    assert.equal(media.getAttribute('aria-label'), 'documents.dmsPreviewOpen');
    assert.ok(media.querySelector('.dms-result__glyph[data-thumb-icon] [data-lucide="file-text"]'), 'das Typzeichen steht, bis das Vorschaubild da ist');
    assert.ok(media.querySelector('.dms-result__open [data-lucide="zoom-in"]'), 'die Lupe sagt, dass die Vorschau groesser wird');
    assert.equal(css.value(thumb, 'visibility'), 'hidden', 'bis es geladen ist, bleibt das Bild unsichtbar');
    assert.equal(thumb.hidden, false, 'aber nie display: none, sonst laedt es nie (#4089)');
    thumb.removeAttribute('data-thumb-pending');
    const dialogs = page.opened.length;
    media.click();
    await settle();
    const layer = /** @type {FakeEl} */ (panel.querySelector('.dms-preview'));
    assert.ok(layer, 'die Vorschau liegt im offenen Dialog');
    assert.ok(layer.querySelector('.dms-preview__close [data-lucide="x"]'), 'Schliessen traegt sein Zeichen');
    assert.equal(page.opened.length, dialogs, 'kein zweites Modal');
    assert.equal(layer.querySelector('.dms-preview__actions .btn--primary')?.textContent, 'documents.dmsLinkBtn', 'verknuepfen geht auch aus der Vorschau');
    let modalSawEscape = false;
    page.doc.addEventListener('keydown', () => { modalSawEscape = true; });
    // Aus dem Dialog darunter: die Vorschau faengt Escape in der Erfassungsphase am Dokument ab.
    panel.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
    await settle();
    assert.equal(panel.querySelector('.dms-preview'), null, 'Escape schliesst die Vorschau');
    assert.equal(modalSawEscape, false, 'und erreicht die Auswahl darunter nicht');
  });
});

// ---------------------------------------------------------------------------
// Ordner loeschen
// ---------------------------------------------------------------------------

const FOLDERS = [{ id: 10, name: 'Versicherungen', parent_id: null, created_by: 1 }, { id: 11, name: 'Auto', parent_id: 10, created_by: 1 }];
const IMPACT = { documents: 3, removed_folders: 2, can_delete_documents: true, snapshot: 's/1', linked_records: { calendar: 1, tasks: 2 } };

/**
 * Tippt "Ordner loeschen" am Ordner 10 und wartet die Vorschau ab.
 * @param {any} page
 */
async function askToDelete(page) {
  const item = /** @type {FakeEl} */ (page.container.querySelector('#documents-folder-browser [data-folder-select="10"]')?.closest('.documents-folder-item'));
  /** @type {FakeEl} */ (item.querySelector('.documents-folder-item__menu')).click();
  await settle();
  /** @type {FakeEl} */ (page.doc.querySelector('#documents-context-menu [data-action="delete"]')).click();
  await settle(20);
}

/**
 * `fn` mit der Seite, den Ordnern und der Vorschau `impact`; Toasts landen in `toasts`.
 * @param {Record<string, unknown>} impact
 * @param {Record<string, unknown>} extra
 * @param {(page: any, toasts: unknown[][]) => Promise<void>} fn
 */
async function withFolderDelete(impact, extra, fn) {
  /** @type {unknown[][]} */
  const toasts = [];
  await withDocuments({
    folders: FOLDERS,
    answers: { '/documents/folders/10/delete-impact': { data: impact } },
    yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); } },
    ...extra,
  }, (page) => fn(page, toasts));
}

test('Ordner mit Dokumenten: Behalten oder Mitloeschen, mit den Zahlen des Servers und den verknuepften Eintraegen', async () => {
  await withFolderDelete(IMPACT, { writes: { delete: () => ({ data: { folder_deleted: true, deleted_documents: 0 } }) } }, async (page, toasts) => {
    await askToDelete(page);
    const { panel, config } = page.openDialog();
    assert.equal(config.title, 'documents.deleteFolderConfirm{"name":"Versicherungen"}');
    const details = [...panel.querySelectorAll('.modal-confirm__detail')].map((p) => p.textContent.replace(/\s+/g, ' ').trim());
    assert.deepEqual(details, [
      'documents.deleteFolderImpact{"documents":3,"folders":1}',
      'documents.deleteFolderLinkedRecordsnav.calendar: 1 · nav.tasks: 2',
    ], 'die Zahlen der Vorschau, ohne den Ordner selbst; nur Module mit Eintraegen');
    const stack = /** @type {FakeEl} */ (panel.querySelector('.modal-actions'));
    assert.equal(stack.classList.contains('modal-actions--stack'), true);
    assert.deepEqual([...stack.children].map((b) => b.id), ['documents-folder-delete-unfile', 'documents-folder-delete-documents', 'documents-folder-delete-cancel']);
    assert.equal(stack.children[0].textContent.trim(), 'documents.deleteFolderKeepDocuments{"count":3}');
    assert.equal(stack.children[1].textContent.trim(), 'documents.deleteFolderWithDocuments{"count":3}');
    assert.equal(stack.children[2].textContent.trim(), 'common.cancel');
    stack.children[0].click();
    await settle(20);
    assert.deepEqual(page.writesAsked(), ['DELETE /documents/folders/10?documents=unfile&expected_documents=3&expected_folders=2'], 'Behalten schickt keinen Schnappschuss');
    assert.deepEqual(toasts.map((t) => t[0]), ['documents.folderDeletedToast']);
  });
});

test('Mitloeschen geht ueber das Rueckgaengig-Fenster und schickt den Schnappschuss der Vorschau', async () => {
  /** @type {any[]} */
  const undos = [];
  await withFolderDelete(IMPACT, { hooks: { __undoStub: (/** @type {any} */ opts) => { undos.push(opts); } } }, async (page) => {
    await askToDelete(page);
    const { panel } = page.openDialog();
    /** @type {FakeEl} */ (panel.querySelector('#documents-folder-delete-documents')).click();
    await settle(20);
    assert.equal(undos.length, 1, 'erst nach dem Fenster');
    assert.equal(undos[0].message, 'documents.folderDeletedWithDocumentsToast{"count":3}');
    assert.deepEqual(page.writesAsked(), []);
    await undos[0].commit({ keepalive: false });
    await settle(20);
    assert.deepEqual(page.writesAsked(), ['DELETE /documents/folders/10?documents=delete&expected_documents=3&expected_folders=2&expected_snapshot=s%2F1']);
  });
});

test('nur unsichtbare Dokumente: der Dialog erklaert, warum Mitloeschen nicht geht', async () => {
  await withFolderDelete({ ...IMPACT, documents: 0, can_delete_documents: false, linked_records: {} }, {}, async (page) => {
    await askToDelete(page);
    const { panel } = page.openDialog();
    const reason = /** @type {FakeEl} */ (panel.querySelector('#documents-folder-delete-unavailable'));
    assert.equal(reason?.textContent.trim(), 'documents.deleteFolderDocumentsUnavailable');
    const del = /** @type {FakeEl} */ (panel.querySelector('#documents-folder-delete-documents'));
    assert.equal(del.hasAttribute('disabled'), true);
    assert.equal(del.getAttribute('aria-describedby'), 'documents-folder-delete-unavailable');
  });
});

test('ein leerer Ordner fragt nur, mit dem genauen Null-Dokumente-Impact', async () => {
  /** @type {any[]} */
  const asked = [];
  const hooks = { __confirmModal: (/** @type {unknown} */ title, /** @type {any} */ opts) => { asked.push([title, opts]); return true; } };
  await withFolderDelete({ ...IMPACT, documents: 0, removed_folders: 2, linked_records: {} }, { hooks }, async (page) => {
    const dialogs = page.opened.length;
    await askToDelete(page);
    assert.equal(page.opened.length, dialogs, 'keine Wahl, wo es nichts zu waehlen gibt');
    assert.equal(asked.length, 1);
    assert.equal(asked[0][0], 'documents.deleteFolderConfirm{"name":"Versicherungen"}');
    assert.equal(asked[0][1].detail, 'documents.deleteFolderImpact{"folders":1,"documents":0}');
    assert.equal(asked[0][1].danger, true);
    assert.deepEqual(page.writesAsked(), ['DELETE /documents/folders/10?documents=unfile&expected_documents=0&expected_folders=2']);
  });
});

test('die Antwort des Servers sagt, was wirklich geschah: geaendert, gescheitert, teilweise', async () => {
  const cases = [
    [{ folder_deleted: false, contents_changed: true, deleted_documents: 1, failed_documents: [{ failure_stage: 'storage' }] }, 'documents.folderDeleteContentsChangedWithFailuresToast'],
    [{ folder_deleted: false, contents_changed: true, deleted_documents: 1, failed_documents: [{ failure_stage: 'concurrency' }] }, 'documents.folderDeleteContentsChangedToast{"deleted":1}'],
    [{ folder_deleted: false, contents_changed: false, deleted_documents: 2, failed_documents: [{ failure_stage: 'storage' }] }, 'documents.folderDeletePartialToast{"deleted":2,"failed":1}'],
  ];
  for (const [result, toast] of cases) {
    await withFolderDelete(IMPACT, { writes: { delete: () => ({ data: result }) } }, async (page, toasts) => {
      await askToDelete(page);
      const { panel } = page.openDialog();
      /** @type {FakeEl} */ (panel.querySelector('#documents-folder-delete-unfile')).click();
      await settle(20);
      assert.deepEqual(toasts.map((t) => t[0]), [toast]);
      assert.deepEqual(toasts.map((t) => t[1]), ['warning']);
    });
  }
});

test('hat sich der Inhalt geaendert: sofort fragt die Seite neu, nach dem Rueckgaengig-Fenster sagt sie es nur', async () => {
  const changed = () => { throw Object.assign(new Error('changed'), { name: 'ApiError', status: 409, data: { reason: 'FOLDER_CONTENT_CHANGED' } }); };
  const previews = (/** @type {any} */ page) => page.asked.filter((/** @type {string} */ a) => a.endsWith('/delete-impact')).length;
  await withFolderDelete(IMPACT, { writes: { delete: changed } }, async (page, toasts) => {
    await askToDelete(page);
    /** @type {FakeEl} */ (page.openDialog().panel.querySelector('#documents-folder-delete-unfile')).click();
    await settle(20);
    assert.equal(previews(page), 2, 'Behalten: eine frische Vorschau statt eines Fehlers');
    assert.deepEqual(toasts, []);
  });
  /** @type {any[]} */
  const undos = [];
  await withFolderDelete(IMPACT, { writes: { delete: changed }, hooks: { __undoStub: (/** @type {any} */ opts) => { undos.push(opts); } } }, async (page, toasts) => {
    await askToDelete(page);
    /** @type {FakeEl} */ (page.openDialog().panel.querySelector('#documents-folder-delete-documents')).click();
    await settle(20);
    // Wie das Rueckgaengig-Fenster: scheitert das Festschreiben, geht der Fehler an restore().
    await undos[0].commit({ keepalive: false }).catch((/** @type {unknown} */ err) => undos[0].restore(err));
    await settle(20);
    assert.equal(previews(page), 1, 'nach dem Fenster keine neue Frage, die der Nutzer nicht erwartet');
    assert.equal(toasts.length, 1, 'sondern ein Satz');
  });
});

// ---------------------------------------------------------------------------
// Ordner hochladen
// ---------------------------------------------------------------------------

/** Eine Datei aus einem gewaehlten Ordner. @param {string} path @param {number} [size] @param {string} [type] */
const inFolder = (path, size = 1000, type = 'application/pdf') => ({ name: path.split('/').at(-1), webkitRelativePath: path, size, type });
const STEUER = [{ id: 20, name: 'Steuer', parent_id: null, created_by: 1 }];
const IN_STEUER = documentRow({ id: 31, name: 'a', original_name: 'a.pdf', folder_id: 20, folder_name: 'Steuer' });
const PICKED = [inFolder('Steuer/a.pdf'), inFolder('Steuer/c.pdf'), inFolder('Steuer/b.exe', 1000, 'application/x-msdownload')];

/** Ein Ereignis, wie die Seite es baut (`new Event('change')`), als schlichtes Objekt fuer fake-dom. */
class PlainEvent {
  /** @param {string} type @param {{ bubbles?: boolean }} [init] */
  constructor(type, init = {}) { this.type = type; this.bubbles = Boolean(init.bubbles); }
}

/** Ein DataTransfer wie beim Ablegen: `items.add` sammelt, `files` liefert. */
class FakeTransfer {
  /** @type {unknown[]} */
  list = [];
  items = { add: (/** @type {unknown} */ f) => { this.list.push(f); } };
  get files() { return this.list; }
}

/**
 * Waehlt `files` als Ordner im Dialog.
 * @param {FakeEl} panel
 * @param {unknown[]} files
 */
async function chooseFolder(panel, files) {
  const input = /** @type {any} */ (panel.querySelector('#document-folder-input'));
  input.files = files;
  input.dispatchEvent({ type: 'change', bubbles: true });
  await settle(20);
}

test('Ordner: EIN Weg zur Dateiwahl, die Ordnerwahl als Nebenlink nur, wo der Browser sie kann, EIN Groessenhinweis', async () => {
  await withDocuments({}, async (page) => {
    assert.equal(page.container.querySelector('#documents-upload-folder'), null, 'kein Kopfknopf "Ordner hochladen"');
    const { panel } = await openUpload(page);
    assert.equal(panel.querySelectorAll('label.document-dropzone[for="document-file"]').length, 1, 'die Ablage IST die Dateiwahl');
    assert.equal(panel.querySelectorAll('.document-upload-choice, .document-upload-choices').length, 0, 'keine Wahlknoepfe darueber');
    assert.equal(panel.querySelectorAll('#document-size-hint').length, 1);
    assert.equal(panel.querySelector('#document-size-hint')?.textContent, 'documents.fileHint{"size":5}');
    const choice = /** @type {FakeEl} */ (panel.querySelector('#document-folder-choice'));
    assert.equal(choice.hidden, false);
    assert.equal(choice.textContent, 'documents.folderUpload.chooseFolder');
    const folderInput = /** @type {FakeEl} */ (panel.querySelector('#document-folder-input'));
    assert.equal(folderInput.hasAttribute('webkitdirectory'), true);
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-file')).hasAttribute('webkitdirectory'), false, 'die Dateiwahl bleibt eine Dateiwahl');
    let picked = 0;
    folderInput.addEventListener('click', () => { picked += 1; });
    choice.click();
    assert.equal(picked, 1, 'der Nebenlink oeffnet die Ordnerwahl im selben Tipp');
  });
  const ios = { platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5 };
  await withDocuments({ globals: { navigator: ios } }, async (page) => {
    const { panel } = await openUpload(page);
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-folder-choice')).hidden, true, 'kein Knopf, der nicht geht');
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-folder-input')).disabled, true);
  });
});

test('Ordner: die Vorschau zeigt Baum, Konflikte und Abgelehntes, bevor etwas geschrieben wird', async () => {
  await withDocuments({ folders: STEUER, documents: [IN_STEUER] }, async (page) => {
    const { panel } = await openUpload(page);
    const before = page.asked.length;
    await chooseFolder(panel, PICKED);
    assert.deepEqual(page.asked.slice(before), ['/documents?status=archived'], 'nur das Gegenstueck: die aktiven Dokumente sind schon geladen');
    assert.deepEqual(page.writesAsked(), [], 'noch nichts geschrieben');
    const preview = /** @type {FakeEl} */ (panel.querySelector('#document-folder-upload-preview'));
    assert.equal(preview.hidden, false);
    assert.equal(preview.getAttribute('aria-live'), 'polite');
    const tree = /** @type {FakeEl} */ (preview.querySelector('.folder-upload-tree'));
    assert.equal(tree.getAttribute('role'), 'list', 'eine Liste, kein Baum-Widget ohne Tastaturmodell');
    assert.ok(tree.querySelectorAll('[role="listitem"]').length > 0);
    assert.equal(preview.querySelectorAll('[role="tree"], [role="treeitem"]').length, 0);
    const status = (/** @type {string} */ path) => tree.querySelector(`[data-upload-path="${path}"] .folder-upload-tree__status`)?.textContent;
    assert.equal(status('Steuer'), 'documents.folderUpload.willMerge', 'der Ordner geht in den vorhandenen');
    assert.equal(status('Steuer/a.pdf'), 'documents.folderUpload.willSkip', 'die vorhandene Datei bleibt');
    assert.equal(status('Steuer/c.pdf'), 'documents.folderUpload.willUpload');
    assert.ok(preview.querySelector('[data-folder-conflict-default]'), 'Ordnerkonflikt: Vorgabe');
    assert.ok(preview.querySelector('[data-folder-conflict-key="Steuer"]'), 'und je Ordner');
    assert.ok(preview.querySelector('[data-file-conflict-default]'), 'Dateikonflikt: Vorgabe');
    assert.equal(preview.querySelector('[data-file-conflict-key]'), null, 'aber keine Wahl je Datei');
    assert.match(/** @type {FakeEl} */ (preview.querySelector('.folder-upload-rejected')).textContent, /Steuer\/b\.exe/);
    assert.equal(preview.querySelector('.folder-upload-preview__limit'), null, 'der Groessenhinweis steht einmal, unter der Ablage');
    assert.equal(panel.querySelector('#document-size-hint')?.textContent, 'documents.folderUpload.limitHint{"size":5}', 'der Hinweis spricht vom Ordner');
    assert.equal(panel.querySelector('#document-submit')?.textContent, 'documents.folderUpload.uploadAction{"count":1}');
    const nameGroup = /** @type {FakeEl | null} */ (panel.querySelector('#document-name'))?.closest('.form-group');
    assert.equal(nameGroup?.hidden, true, 'jede Datei traegt ihren Namen');
    // Die Wahl bleibt nach dem Neuzeichnen stehen, auch die zweite Option.
    const folderDefault = /** @type {FakeEl} */ (preview.querySelector('[data-folder-conflict-default]'));
    folderDefault.value = 'duplicate';
    folderDefault.dispatchEvent({ type: 'change', bubbles: true });
    await settle();
    assert.equal(/** @type {FakeEl} */ (preview.querySelector('[data-folder-conflict-default]')).hasAttribute('value'), false, 'neu gezeichnet');
    assert.equal(/** @type {FakeEl} */ (preview.querySelector('[data-folder-conflict-default]')).value, 'duplicate');
    assert.equal(/** @type {FakeEl} */ (preview.querySelector('[data-folder-conflict-key="Steuer"]')).value, 'duplicate', 'der Ordner folgt der Vorgabe');
  });
});

test('Ordner: eine zu grosse Datei nennt im Hinweis den Weg ueber den Admin', async () => {
  await withDocuments({}, async (page) => {
    const { panel } = await openUpload(page);
    await chooseFolder(panel, [inFolder('Steuer/a.pdf'), inFolder('Steuer/riesig.pdf', 6 * 1024 * 1024)]);
    assert.equal(panel.querySelector('#document-size-hint')?.textContent, 'documents.folderUpload.adminLimitHint{"size":5}');
  });
});

test('Ordner: eine Dateiwahl danach, gewaehlt oder abgelegt, nimmt den Ordner zurueck', async () => {
  await withDocuments({ globals: { DataTransfer: FakeTransfer, Event: PlainEvent, FileReader: InstantReader } }, async (page) => {
    const { panel } = await openUpload(page);
    await chooseFolder(panel, PICKED);
    choose(panel, [file('einzeln.pdf')]);
    await settle();
    const preview = /** @type {FakeEl} */ (panel.querySelector('#document-folder-upload-preview'));
    assert.equal(preview.hidden, true);
    assert.equal(/** @type {any} */ (panel.querySelector('#document-folder-input')).value, '');
    assert.equal(panel.querySelector('#document-submit')?.textContent, 'documents.uploadAction');
    assert.equal(panel.querySelector('#document-size-hint')?.textContent, 'documents.fileHint{"size":5}');
    await submit(panel);
    assert.deepEqual(page.writesAsked(), ['POST /documents'], 'hochgeladen wird die Datei, nicht der Ordner davor');
    await chooseFolder(panel, PICKED);
    assert.equal(preview.hidden, false);
    const dropzone = /** @type {FakeEl} */ (panel.querySelector('#document-dropzone'));
    dropzone.dispatchEvent({ type: 'drop', bubbles: true, dataTransfer: { files: [file('abgelegt.pdf')] } });
    await settle();
    assert.equal(preview.hidden, true, 'Ablegen geht denselben Weg wie die Wahl');
    assert.equal(panel.querySelector('#document-selected-file')?.textContent, 'documents.selectedFileLabel{"name":"abgelegt.pdf"}');
  });
});

/**
 * Wartet (Mikroaufgaben und Timer), bis `done()` stimmt.
 * @param {() => boolean} done
 */
async function until(done) {
  for (let i = 0; i < 40 && !done(); i += 1) {
    await settle(5);
    await new Promise((resolve) => { globalThis.setTimeout(resolve, 0); });
  }
}

/**
 * Wartet auf einen Zustand, den ein dynamischer `import()` erst herstellt
 * (pdf.js): dessen Dauer haengt am Laeufer, nicht an einer Zahl von Runden.
 * Die Grenze ist Wanduhrzeit; der Zustand selbst beendet das Warten.
 * @param {() => boolean} done
 * @param {number} [ms]
 */
async function untilLoaded(done, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) {
    await settle(5);
    await new Promise((resolve) => { globalThis.setTimeout(resolve, 10); });
  }
  return done();
}

/**
 * Ein Schreiben, das wartet, bis der Test es freigibt; `inFlight` zaehlt die offenen.
 */
function gate() {
  /** @type {(() => void)[]} */
  const waiting = [];
  const g = {
    inFlight: 0,
    most: 0,
    /** @param {string} path */
    post: (path) => {
      if (path === '/documents/folders') return { data: { id: 40 } };
      g.inFlight += 1;
      g.most = Math.max(g.most, g.inFlight);
      return new Promise((resolve) => { waiting.push(() => { g.inFlight -= 1; resolve({ data: {} }); }); });
    },
    release: async () => {
      for (let round = 0; round < 5; round += 1) {
        while (waiting.length) { /** @type {() => void} */ (waiting.shift())(); await settle(20); }
        await until(() => waiting.length > 0);
      }
    },
  };
  return g;
}

test('Ordner hochladen: Ordner zuerst, Dateien nacheinander, Fortschritt und Ergebnis im Dialog', async () => {
  const writes = gate();
  /** @type {unknown[][]} */
  const toasts = [];
  await withDocuments({ writes, globals: { FileReader: InstantReader }, yuvomi: { showToast: (/** @type {unknown[]} */ ...a) => { toasts.push(a); } } }, async (page) => {
    const { panel } = await openUpload(page);
    await chooseFolder(panel, [inFolder('Neu/x.pdf'), inFolder('Neu/y.pdf')]);
    const form = /** @type {FakeEl} */ (panel.querySelector('#document-form'));
    form.dispatchEvent({ type: 'submit', bubbles: true });
    await until(() => writes.inFlight > 0);
    await settle(20);
    assert.deepEqual(page.writesAsked(), ['POST /documents/folders', 'POST /documents'], 'der Ordner, dann die erste Datei - nicht alle auf einmal');
    for (const sel of ['#document-file', '#document-folder-input', '#document-folder-choice', '#document-folder']) {
      assert.equal(/** @type {FakeEl} */ (panel.querySelector(sel)).disabled, true, `${sel} steht still, solange der Plan laeuft`);
    }
    const cancel = /** @type {FakeEl} */ (panel.querySelector('[data-folder-upload-cancel]'));
    assert.equal(cancel.hidden, false, 'Abbrechen steht bereit');
    assert.match(String(panel.querySelector('#folder-upload-progress')?.textContent), /^documents\.folderUpload\.progress/);
    await writes.release();
    await until(() => Boolean(panel.querySelector('.folder-upload-result')));
    assert.equal(writes.most, 1, 'nie zwei Dateien zugleich');
    const result = /** @type {FakeEl} */ (panel.querySelector('.folder-upload-result'));
    assert.equal(result.getAttribute('role'), 'status');
    assert.equal(result.querySelector('h3')?.textContent, 'documents.folderUpload.completed');
    assert.deepEqual(toasts.at(-1), ['documents.folderUpload.uploadedToast{"count":2}', 'success']);
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-submit')).hidden, true, 'danach traegt das Ergebnis den Knopf');
  });
});

test('Ordner hochladen: Abbrechen und Schliessen halten den Plan an, und ein Fehler ist kein Erfolg', async () => {
  for (const stop of ['cancel', 'close']) {
    const writes = gate();
    /** @type {unknown[][]} */
    const toasts = [];
    await withDocuments({ writes, globals: { FileReader: InstantReader }, yuvomi: { showToast: (/** @type {unknown[]} */ ...a) => { toasts.push(a); } } }, async (page) => {
      const { panel, config } = await openUpload(page);
      await chooseFolder(panel, [inFolder('Neu/x.pdf'), inFolder('Neu/y.pdf')]);
      /** @type {FakeEl} */ (panel.querySelector('#document-form')).dispatchEvent({ type: 'submit', bubbles: true });
      await until(() => writes.inFlight > 0);
      if (stop === 'cancel') /** @type {FakeEl} */ (panel.querySelector('[data-folder-upload-cancel]')).click();
      else config.onClose();
      await writes.release();
      await until(() => Boolean(panel.querySelector('.folder-upload-result')));
      assert.deepEqual(page.writesAsked(), ['POST /documents/folders', 'POST /documents'], `${stop}: die zweite Datei geht nicht mehr los`);
      assert.match(String(panel.querySelector('.folder-upload-result')?.textContent), /documents\.folderUpload\.cancelledDetail/);
      assert.deepEqual(toasts.at(-1), ['documents.folderUpload.cancelled', 'warning']);
    });
  }
  /** @type {unknown[][]} */
  const toasts = [];
  const failing = { post: (/** @type {string} */ path) => {
    if (path === '/documents/folders') return { data: { id: 40 } };
    throw Object.assign(new Error('x'), { name: 'ApiError', status: 400, data: { reason: 'documents_file_type' } });
  } };
  await withDocuments({ writes: failing, globals: { FileReader: InstantReader }, yuvomi: { showToast: (/** @type {unknown[]} */ ...a) => { toasts.push(a); } } }, async (page) => {
    const { panel } = await openUpload(page);
    await chooseFolder(panel, [inFolder('Neu/x.pdf')]);
    await submit(panel);
    for (let i = 0; i < 10 && !panel.querySelector('.folder-upload-result'); i += 1) await settle(20);
    const result = /** @type {FakeEl} */ (panel.querySelector('.folder-upload-result'));
    assert.equal(result.querySelector('h3')?.textContent, 'documents.folderUpload.completedWithErrors');
    assert.equal(result.querySelector('.folder-upload-result__failures h4')?.textContent, 'documents.folderUpload.failedTitle');
    assert.equal(result.querySelector('.folder-upload-result__failures li span')?.textContent, 'Neu/x.pdf', 'der Fehler nennt die Datei');
    assert.deepEqual(toasts.at(-1), ['documents.folderUpload.completedWithErrors', 'warning'], 'nie "hochgeladen" in Gruen');
  });
});

test('Ordner hochladen: scheitert danach nur das Nachladen, bleibt der Upload ein Erfolg', async () => {
  /** @type {unknown[][]} */
  const toasts = [];
  let uploaded = false;
  const answers = { '/documents/folders': () => { if (uploaded) throw new Error('reload'); return { data: [] }; } };
  const writes = { post: (/** @type {string} */ path) => { if (path === '/documents') uploaded = true; return { data: { id: 40 } }; } };
  await withDocuments({ answers, writes, globals: { FileReader: InstantReader }, yuvomi: { showToast: (/** @type {unknown[]} */ ...a) => { toasts.push(a); } } }, async (page) => {
    const { panel } = await openUpload(page);
    await chooseFolder(panel, [inFolder('Neu/x.pdf')]);
    await submit(panel);
    for (let i = 0; i < 10 && !toasts.length; i += 1) await settle(20);
    assert.deepEqual(toasts.at(-1), ['documents.folderUpload.uploadedToast{"count":1}', 'success']);
  });
});

test('die Vorschau laeuft am Telefon nicht quer aus dem Dialog', async () => {
  await withDocuments({ folders: STEUER, documents: [IN_STEUER] }, async (page) => {
    const { panel } = await openUpload(page);
    await chooseFolder(panel, PICKED);
    const css = sheet('documents.css');
    const meta = /** @type {FakeEl} */ (panel.querySelector('.document-upload-meta'));
    assert.equal(css.value(meta, 'display', { env: PHONE }), 'flex');
    assert.equal(css.value(meta, 'flex-wrap', { env: PHONE }), 'wrap', 'Hinweis und Nebenlink brechen um');
    const preview = /** @type {FakeEl} */ (panel.querySelector('.folder-upload-preview'));
    assert.equal(px(css.value(preview, 'min-width', { env: PHONE })), 0);
    assert.equal(css.value(preview, 'overflow-wrap', { env: PHONE }), 'anywhere', 'lange Pfade brechen');
    const item = /** @type {FakeEl} */ (panel.querySelector('.folder-upload-tree__item'));
    assert.equal(px(css.value(item, 'min-width', { env: PHONE })), 0);
    assert.match(String(css.value(item, 'padding-inline-start', { env: PHONE })), /^calc\(/, 'eingerueckt nach Tiefe');
    const conflict = /** @type {FakeEl} */ (panel.querySelector('.folder-upload-conflict'));
    assert.equal(css.value(conflict, 'grid-template-columns', { env: PHONE }), 'minmax(0, 1fr)', 'am Telefon eine Spalte');
    assert.notEqual(css.value(conflict, 'grid-template-columns', { env: DESKTOP }), 'minmax(0, 1fr)');
  });
});

// ---------------------------------------------------------------------------
// Betrachter
// ---------------------------------------------------------------------------

/**
 * Oeffnet den Betrachter ueber das Auge der Zeile `id` und zeichnet ihn.
 * @param {any} page
 * @param {number} [id]
 */
async function openViewer(page, id = 1) {
  await page.tap(`[data-action="view"][data-id="${id}"]`);
  const opened = page.openDialog();
  await settle(20);
  return opened;
}

/** Eine Datei wie der Browser sie baut: Name und Typ. */
class FakeFile {
  /** @param {unknown[]} parts @param {string} name @param {{ type?: string }} [opts] */
  constructor(parts, name, opts = {}) { this.parts = parts; this.name = name; this.type = opts.type ?? ''; }
}

/**
 * Ein Browser, der Dateien teilen kann. `canShareAtClick` entscheidet, was
 * canShare() mit der echten Datei sagt; `shareResult` ist, was share() tut.
 * `fetched` sammelt jeden Abruf mit seinen Optionen.
 * @param {{ canShareAtClick?: boolean, shareResult?: () => Promise<void>, fetchFails?: boolean }} [opts]
 */
function sharingBrowser({ canShareAtClick = true, shareResult = async () => {}, fetchFails = false } = {}) {
  /** @type {{ url: string, init: any }[]} */
  const fetched = [];
  /** @type {any[]} */
  const shared = [];
  const navigator = {
    pdfViewerEnabled: true,
    canShare: (/** @type {{ files: FakeFile[] }} */ data) => (data.files[0].parts.length === 0 ? true : canShareAtClick),
    share: (/** @type {unknown} */ data) => { shared.push(data); return shareResult(); },
  };
  const fetch = async (/** @type {string} */ url, /** @type {any} */ init) => {
    // The head of the PDF is read next to it (#1511); these cases are about the file to share.
    if (url.endsWith('/preview')) return { ok: true, status: 200, body: null };
    fetched.push({ url, init });
    if (fetchFails) return { ok: false, status: 500, blob: async () => null };
    return { ok: true, status: 200, blob: async () => ({ size: 3 }) };
  };
  return { globals: { navigator, fetch, File: FakeFile, isSecureContext: true }, fetched, shared };
}

test('Betrachter: Teilen holt die Datei beim Oeffnen und gibt den Knopf erst frei, wenn sie da ist', async () => {
  const browser = sharingBrowser();
  /** @type {unknown[][]} */
  const toasts = [];
  await withDocuments({ globals: browser.globals, yuvomi: { showToast: (/** @type {unknown[]} */ ...a) => { toasts.push(a); } } }, async (page) => {
    await page.tap('[data-action="view"][data-id="1"]');
    const config = page.opened.at(-1);
    assert.match(mountedMarkup(config), /data-action="share" disabled aria-busy="true"/, 'beim Oeffnen gesperrt und beschaeftigt');
    assert.match(mountedMarkup(config), /data-action="share"[^>]*title="documents\.sharePreparing"/, 'der Hinweis sagt, dass die Datei noch kommt');
    const { panel } = page.openDialog();
    await settle(20);
    assert.deepEqual(browser.fetched.map((f) => f.url), ['/api/v1/documents/1/download']);
    assert.equal(browser.fetched[0].init.credentials, 'same-origin', 'derselbe angemeldete Weg wie der Download');
    const btn = /** @type {FakeEl} */ (panel.querySelector('[data-action="share"]'));
    assert.equal(btn.disabled, false);
    assert.equal(btn.hasAttribute('aria-busy'), false);
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-viewer-more-menu [data-action="viewer-share"]')).disabled, false, 'der Menue-Eintrag wird mit frei');
    assert.equal(panel.querySelector('.document-viewer__note'), null, 'wo Teilen geht, kein Hinweis');
    btn.click();
    // Noch im Klick, vor jedem Takt: ein await davor verbraucht auf iOS die
    // transiente Nutzeraktivierung, und share() wird abgelehnt.
    assert.equal(browser.shared.length, 1, 'der Klick muendet ohne Umweg in share()');
    await settle();
    const data = /** @type {any} */ (browser.shared[0]);
    assert.equal(data.title, 'Police Hausrat');
    assert.equal(data.files[0].name, 'scan.pdf', 'die Datei traegt ihren Originalnamen');
    assert.deepEqual(toasts, []);
    assert.equal(browser.fetched[0].init.signal.aborted, false);
    config.onClose();
    assert.equal(browser.fetched[0].init.signal.aborted, true, 'Schliessen bricht das Holen ab');
  });
});

test('Betrachter: ein geschlossenes Teilen-Menue ist kein Fehler, ein abgelehntes schon', async () => {
  for (const [name, browser, expected] of /** @type {const} */ ([
    ['Abbruch', sharingBrowser({ shareResult: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); } }), []],
    ['Fehler', sharingBrowser({ shareResult: async () => { throw new Error('x'); } }), [['documents.shareFailed', 'danger']]],
    ['canShare nein', sharingBrowser({ canShareAtClick: false }), [['documents.shareFailed', 'danger']]],
  ])) {
    /** @type {unknown[][]} */
    const toasts = [];
    await withDocuments({ globals: browser.globals, yuvomi: { showToast: (/** @type {unknown[]} */ ...a) => { toasts.push(a); } } }, async (page) => {
      const { panel } = await openViewer(page);
      /** @type {FakeEl} */ (panel.querySelector('[data-action="share"]')).click();
      await settle(20);
      assert.deepEqual(toasts, expected, name);
      if (name === 'canShare nein') assert.equal(browser.shared.length, 0, 'der Browser entscheidet zuletzt, mit der echten Datei');
    });
  }
});

test('Betrachter: scheitert das Holen, gehen Knopf und Eintrag, und ein Satz sagt es', async () => {
  const browser = sharingBrowser({ fetchFails: true });
  await withDocuments({ globals: browser.globals }, async (page) => {
    const { panel } = await openViewer(page);
    assert.equal(panel.querySelector('[data-action="share"]'), null);
    assert.equal(panel.querySelector('#document-viewer-more-menu [data-action="viewer-share"]'), null);
    assert.equal(panel.querySelector('.document-viewer__meta .document-viewer__note')?.textContent, 'documents.shareFailed');
  });
});

test('Betrachter: geht Teilen nicht, nennt der Hinweis die Ursache, die zutrifft', async () => {
  const insecure = sharingBrowser();
  const noShare = { navigator: { pdfViewerEnabled: true }, isSecureContext: true, File: FakeFile };
  for (const [name, globals, docs, key] of /** @type {[string, Record<string, unknown>, Record<string, unknown>[] | undefined, string][]} */ ([
    ['ohne HTTPS', { ...insecure.globals, isSecureContext: false }, undefined, 'documents.shareInsecure'],
    ['ohne Web Share', noShare, undefined, 'documents.shareBrowserUnsupported'],
    ['fremde Dateiart', insecure.globals, [documentRow({ mime_type: 'application/zip', original_name: 'a.zip' })], 'documents.shareUnsupportedType'],
  ])) {
    await withDocuments({ globals, ...(docs ? { documents: docs } : {}) }, async (page) => {
      const { panel } = await openViewer(page);
      assert.equal(panel.querySelector('[data-action="share"]'), null, `${name}: kein Knopf`);
      // Ungefragt steht der Hinweis nicht da (#1511): breit im Titel, schmal hinter dem Aufklapper.
      const note = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__note'));
      assert.equal(note.textContent, key, name);
      assert.equal(/** @type {FakeEl} */ (panel.querySelector('[data-viewer-download]')).getAttribute('title'), key, `${name}: Titel am Herunterladen`);
      const css = sheet('documents.css');
      const narrow = at(PHONE, { width: 390 });
      const state = hasState();
      assert.equal(css.value(note, 'display', { env: DESKTOP, state }), 'none', `${name}: breit keine Zeile`);
      assert.equal(css.value(note, 'display', { env: narrow, state }), 'none', `${name}: schmal eingeklappt`);
      /** @type {FakeEl} */ (panel.querySelector('.document-viewer__info-toggle')).click();
      assert.equal(css.value(note, 'display', { env: narrow, state }), 'block', `${name}: schmal nach dem Tipp`);
    });
  }
  assert.deepEqual(insecure.fetched, [], 'ohne Teilen wird nichts vorab geholt');
});

test('Betrachter: die Meta-Zeile nennt das Ablaufdatum, und der Ordner steht nur, wenn er mehr sagt als die Kategorie', async () => {
  const docs = [
    documentRow({ id: 1, expires_at: '2027-04-13', folder_id: 5, folder_name: 'Steuer' }),
    documentRow({ id: 2, folder_id: 6, folder_name: 'documents.category.insurance' }),
  ];
  await withDocuments({ documents: docs, now: '2026-12-10T12:00:00' }, async (page) => {
    let { panel } = await openViewer(page, 1);
    const meta = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__meta'));
    const expiry = /** @type {FakeEl} */ (meta.querySelector('[data-lucide="calendar-clock"]')?.closest('span'));
    assert.ok(expiry, 'das Ablaufdatum steht im Betrachter');
    assert.match(expiry.textContent, /^documents\.expiryValidUntil\{"date":".+"\}$/, 'mit Satz und Datum');
    assert.equal(expiry.classList.contains('doc-badge'), false, 'gueltig ist keine Statusmeldung');
    assert.ok([...meta.querySelectorAll('span')].some((s) => s.textContent === 'Steuer'), 'ein eigener Ordner steht da');
    ({ panel } = await openViewer(page, 2));
    const meta2 = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__meta'));
    assert.equal(meta2.querySelector('[data-lucide="folder"]'), null, 'Ordner gleich Kategorie steht einmal');
    assert.equal(meta2.querySelector('[data-lucide="calendar-clock"]'), null, 'ohne Datum keine Zeile');
  });
  await withDocuments({ documents: [documentRow({ id: 3, expires_at: '2026-11-01' })], now: '2026-12-10T12:00:00' }, async (page) => {
    const { panel } = await openViewer(page, 3);
    const expiry = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__meta [data-lucide="calendar-clock"]')?.closest('span'));
    assert.equal(expiry?.getAttribute('class'), 'doc-badge doc-badge--unavailable', 'abgelaufen traegt den Ton');
    assert.match(expiry.textContent, /^documents\.expiryEndedOn\{"date":".+"\}$/);
  });
});

test('Betrachter: Bearbeiten oeffnet den Dialog, Herunterladen ist ein Download, der Kopf klappt schmal auf', async () => {
  await withDocuments({}, async (page) => {
    const { panel } = await openViewer(page);
    const download = /** @type {FakeEl} */ (panel.querySelector('a[data-viewer-download]'));
    assert.equal(download.hasAttribute('download'), true);
    assert.equal(download.getAttribute('href'), '/api/v1/documents/1/download');
    const toggle = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__info-toggle'));
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.getAttribute('aria-controls'), 'document-viewer-root');
    toggle.click();
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-viewer-root')).classList.contains('document-viewer--info-open'), true);
    toggle.click();
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-viewer-root')).classList.contains('document-viewer--info-open'), false);
    const before = page.opened.length;
    /** @type {FakeEl} */ (panel.querySelector('[data-action="edit-document"]')).click();
    await settle();
    assert.equal(page.opened.length, before + 1);
    assert.match(mountedMarkup(page.opened.at(-1)), /id="document-form"/, 'der Bearbeiten-Dialog ersetzt den Betrachter');
  });
});

test('Betrachter: das eingebettete PDF ohne fremde Leiste, der neue Tab mit', async () => {
  await withDocuments({ globals: { navigator: { pdfViewerEnabled: true } } }, async (page) => {
    const { panel } = await openViewer(page);
    const frame = /** @type {FakeEl} */ (panel.querySelector('iframe.document-viewer__pdf'));
    assert.equal(frame.getAttribute('src'), '/api/v1/documents/1/preview#toolbar=0&navpanes=0&view=Fit&zoom=page-fit');
    assert.equal(frame.getAttribute('title'), 'Police Hausrat', 'der Rahmen nennt das Dokument');
    const tab = /** @type {FakeEl} */ (panel.querySelector('a.document-viewer__action[target="_blank"]'));
    assert.equal(tab.getAttribute('href'), '/api/v1/documents/1/preview', 'der Tab behaelt die Leiste des Browsers');
  });
});

test('#1511: the built-in viewer cannot show the file - the dialog says so instead of an empty stage', async () => {
  const bytes = (/** @type {string[]} */ ...parts) => new Response(new ReadableStream({
    start(c) { for (const part of parts) c.enqueue(new TextEncoder().encode(part)); c.close(); },
  }), { status: 200 });
  const cases = /** @type {[string, () => Promise<Response>, boolean][]} */ ([
    ['a PDF', async () => bytes('%PDF-1.7\n'), true],
    ['a PDF whose signature arrives late and in two pieces', async () => bytes(' '.repeat(900), '%PD', 'F-1.4'), true],
    ['another file with the ending .pdf', async () => bytes('PK\u0003\u0004 a zip'), false],
    ['an empty file', async () => bytes(), false],
    ['a file the storage has lost', async () => new Response('{"error":"gone"}', { status: 404 }), false],
    ['too many requests: nothing is known either', async () => new Response('{}', { status: 429 }), true],
    ['no connection: nothing is known about the file', async () => { throw new TypeError('offline'); }, true],
  ]);
  for (const [name, answer, stays] of cases) {
    const fetch = async () => answer();
    await withDocuments({ globals: { fetch, navigator: { pdfViewerEnabled: true } } }, async (page) => {
      const { panel } = await openViewer(page);
      assert.equal(Boolean(panel.querySelector('iframe.document-viewer__pdf')), stays, name);
      const card = panel.querySelector('.document-viewer__unsupported[role="alert"]');
      assert.equal(/documents\.viewerPdfFallbackHint/.test(String(card?.textContent ?? '')), !stays, name);
    });
  }
});

test('#1511: a dialog closed before the answer stays as it is, and the request ends with it', async () => {
  /** @type {any} */
  let init;
  /** @type {(res: Response) => void} */
  let answer = () => {};
  const fetch = (/** @type {string} */ _url, /** @type {any} */ options) => { init = options; return new Promise((resolve) => { answer = resolve; }); };
  await withDocuments({ globals: { fetch, navigator: { pdfViewerEnabled: true } } }, async (page) => {
    const { panel } = await openViewer(page);
    page.opened.at(-1).onClose();
    assert.equal(init.signal.aborted, true);
    answer(new Response('{}', { status: 404 }));
    await settle(20);
    assert.ok(panel.querySelector('iframe.document-viewer__pdf'));
  });
});

test('Betrachter: das Mehr-Menue loest den Knopf der Leiste aus', async () => {
  await withDocuments({ globals: { Element: FakeElement, HTMLElement: FakeElement } }, async (page) => {
    const { panel } = await openViewer(page);
    let downloads = 0;
    /** @type {FakeEl} */ (panel.querySelector('a[data-viewer-download]')).addEventListener('click', () => { downloads += 1; });
    /** @type {FakeEl} */ (panel.querySelector('#document-viewer-more-menu [data-action="viewer-download"]')).click();
    assert.equal(downloads, 1, 'im selben Tipp');
  });
});

/**
 * Legt der gezeichneten Seite einen eigenen Vorschauspeicher unter (setDocumentThumbs,
 * state.ts) und gibt den Rueckweg. Erst nach dem Zeichnen rufen: state.ts liest beim
 * Laden den Speicher der Buehne.
 * @param {{ peek: (doc: { id: number }) => string | undefined, load?: (doc: { id: number }) => Promise<string | null> }} store
 */
async function useThumbs(store) {
  const { setDocumentThumbs } = await import('../public/pages/documents/state.ts');
  return setDocumentThumbs(/** @type {any} */ ({ load: async () => null, ...store }));
}

test('Betrachter: das Poster der Kachel steht sofort da - beim Bild und auf der ersten PDF-Seite', async () => {
  const thumbs = (/** @type {string} */ url) => useThumbs({ peek: () => url });
  const image = documentRow({ id: 1, mime_type: 'image/jpeg', original_name: 'a.jpg' });
  await withDocuments({ documents: [image] }, async (page) => {
    // Der Stub sitzt im Modulzustand: auch eine gescheiterte Pruefung gibt ihn zurueck.
    let undo = await thumbs('data:image/png;base64,AA');
    try {
      let { panel } = await openViewer(page);
      const stage = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__stage'));
      assert.equal(stage.querySelector('.document-viewer__poster')?.getAttribute('src'), 'data:image/png;base64,AA');
      assert.equal(stage.querySelector('.document-viewer__poster')?.getAttribute('aria-hidden'), 'true');
      undo();
      undo = await thumbs('blob:http://localhost/x');
      ({ panel } = await openViewer(page));
      assert.equal(panel.querySelector('.document-viewer__stage .document-viewer__poster'), null, 'nur ein gerastertes Bild ist ein Poster');
    } finally {
      undo();
    }
  });
  const pdfjs = {
    getDocument: () => ({
      onProgress: null,
      promise: Promise.resolve({
        numPages: 2,
        // Die erste Seite misst das Format; jede weitere bleibt im Laden haengen,
        // so steht der Stapel so da, wie bevor pdf.js die Seite gezeichnet hat.
        getPage: (() => {
          let calls = 0;
          return () => { calls += 1; return calls === 1 ? Promise.resolve({ getViewport: () => ({ width: 100, height: 140 }) }) : new Promise(() => {}); };
        })(),
        destroy() {},
      }),
    }),
  };
  await withDocuments({ globals: { navigator: { pdfViewerEnabled: false } }, hooks: { __pdfjs: pdfjs } }, async (page) => {
    const undo = await thumbs('data:image/png;base64,PP');
    try {
      await page.tap('[data-action="view"][data-id="1"]');
      assert.match(mountedMarkup(page.opened.at(-1)), /<img class="document-viewer__poster document-viewer__poster--page"[^>]*\ssrc="data:image\/png;base64,PP"/, 'die erste Seite steht als Poster da');
      const { panel } = page.openDialog();
      // Die Seiten entstehen erst nach dem import() von pdf.js - auf den Zustand
      // warten, nicht auf Runden (CI-Wackler auf #3197, Node 26: 200 Runden reichten nicht).
      assert.ok(await untilLoaded(() => Boolean(panel.querySelector('.document-viewer__pdf-page[data-page="1"]'))), 'pdf.js legt die Seiten an');
      const first = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__pdf-page[data-page="1"]'));
      assert.equal(first.querySelector('.document-viewer__poster--page')?.getAttribute('src'), 'data:image/png;base64,PP', 'das Poster zieht in den Platz der ersten Seite');
    } finally {
      undo();
    }
  });
});

// ---------------------------------------------------------------------------
// Person, Ablaufdatum und Hilfen im Dokument-Dialog
// ---------------------------------------------------------------------------

/**
 * Die Haken der Personen-Auswahl: `drawn` haelt, was gezeichnet wurde,
 * `bound` die Optionen der Bindung, `chosen` ist die Auswahl, die der Dialog liest.
 */
function peoplePicker() {
  const picker = {
    /** @type {number[]} */
    chosen: [],
    /** @type {{ people: number[], selected: number[], name: string }[]} */
    drawn: [],
    /** @type {unknown[]} */
    bound: [],
    hooks: {
      __renderUserMultiSelect: (/** @type {{ id: number }[]} */ people, /** @type {number[]} */ selected, /** @type {string} */ name) => {
        picker.drawn.push({ people: people.map((p) => p.id), selected, name });
        return `<div class="user-ms" data-name="${name}"></div>`;
      },
      __getSelectedUserIds: () => picker.chosen,
      __bindUserMultiSelect: (/** @type {unknown} */ _panel, /** @type {string} */ name, /** @type {unknown} */ opts) => { picker.bound.push({ name, opts }); },
    },
  };
  return picker;
}

test('Dokument-Dialog: Person und Ablaufdatum stehen offen vor "Mehr Details", Abbrechen steht im Fuss', async () => {
  const picker = peoplePicker();
  await withDocuments({ hooks: picker.hooks }, async (page) => {
    const { panel, config } = await openUpload(page);
    assert.equal(config.initialFocus, 'none', 'Hochladen holt keine Tastatur fuer den Namen');
    const form = /** @type {FakeEl} */ (panel.querySelector('#document-form'));
    const order = [...form.querySelectorAll('.document-subject, .document-expiry-grid, .advanced-section, [data-advanced]')]
      .map((el) => (el.classList.contains('document-subject') ? 'person' : el.classList.contains('document-expiry-grid') ? 'ablauf' : 'mehr'));
    assert.deepEqual(order.slice(0, 2), ['person', 'ablauf'], 'die Person direkt vor dem Ablaufdatum');
    assert.equal(panel.querySelector('.document-subject')?.closest('details, [data-advanced]'), null, 'nicht hinter "Mehr Details"');
    assert.deepEqual(picker.bound.map((b) => /** @type {any} */ (b).opts), [{ single: true }], 'eine Person oder niemand');
    const picked = /** @type {FakeEl} */ (panel.querySelector('#document-expires-at'));
    assert.equal(picked.tagName.toLowerCase(), 'yuvomi-datepicker', 'der Kanon-Datepicker statt eines nativen Felds');
    assert.equal(picked.getAttribute('label'), 'documents.expiresAtLabel', 'er benennt sein inneres Feld selbst');
    const reminder = /** @type {FakeEl} */ (panel.querySelector('#document-expiry-reminder'));
    assert.equal(reminder.hidden, true, 'ohne Datum keine Erinnerung');
    picked.setAttribute('value', '2027-04-13');
    picked.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(reminder.hidden, false, 'mit Datum steht die Erinnerung da');
    picked.setAttribute('value', '');
    picked.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(reminder.hidden, true);
    const footer = /** @type {FakeEl} */ (panel.querySelector('.modal-panel__footer'));
    const buttons = [...footer.querySelectorAll('button')];
    assert.deepEqual(buttons.map((b) => b.getAttribute('data-action') ?? b.id), ['close-modal', 'document-submit'], 'Abbrechen vor dem Hauptknopf');
    assert.equal(buttons[0].textContent, 'common.cancel');
    const help = /** @type {FakeEl} */ (panel.querySelector('.document-form__help'));
    const fold = /** @type {FakeEl} */ (help.querySelector('details'));
    assert.deepEqual([...fold.querySelectorAll('.form-hint')].map((p) => p.textContent), ['documents.nameHint', 'documents.categoryHint', 'documents.folderHint'], 'die Hilfen einen Tipp entfernt');
    assert.equal(help.querySelectorAll('.form-hint').length, 3, 'kein Satz offen unter jedem Feld');
  });
  await withDocuments({}, async (page) => {
    const { panel, config } = await openEdit(page, 1);
    assert.equal(config.initialFocus, 'edit');
    assert.equal([...panel.querySelectorAll('.document-form__help .form-hint')].some((p) => p.textContent === 'documents.nameHint'), false, 'beim Bearbeiten kein Namenshinweis');
  });
});

test('Dokument-Dialog: gespeichert wird die eine Person und eine Erinnerung nur mit Datum', async () => {
  for (const [name, date, expected] of /** @type {const} */ ([['mit Datum', '2027-04-13', 7], ['ohne Datum', '', null]])) {
    const picker = peoplePicker();
    picker.chosen = [2];
    await withDocuments({ hooks: picker.hooks }, async (page) => {
      const { panel } = await openEdit(page, 1);
      /** @type {FakeEl} */ (panel.querySelector('#document-expires-at')).setAttribute('value', date);
      /** @type {FakeEl} */ (panel.querySelector('#document-expiry-reminder-days')).setAttribute('value', '7');
      await submit(panel);
      const body = /** @type {any} */ ([...page.bodies.values()].at(-1));
      assert.equal(body.subject_user_id, 2, name);
      assert.equal(body.expiry_reminder_days, expected, `${name}: das versteckte Feld schickt keinen alten Wert`);
    });
  }
});

test('Dokument-Dialog: die Auswahl kommt aus den Mitgliedern, eine gespeicherte Person bleibt, im Solo-Haushalt verborgen', async () => {
  const { setHouseholdSize, clearHouseholdSize } = await import('../public/utils/household.ts');
  const picker = peoplePicker();
  const stored = documentRow({ subject_user_id: 9, subject_name: 'Cem' });
  await withDocuments({ documents: [stored], hooks: picker.hooks }, async (page) => {
    await openEdit(page, 1);
    assert.deepEqual(picker.drawn.at(-1)?.people, [1, 2, 9], 'wer nicht mehr Mitglied ist, bleibt waehlbar');
    assert.deepEqual(picker.drawn.at(-1)?.selected, [9]);
  });
  const solo = [{ id: 1, display_name: 'Ada', role: 'admin' }];
  await withDocuments({ members: solo, hooks: peoplePicker().hooks }, async (page) => {
    setHouseholdSize(1);
    try {
      const { panel } = await openUpload(page);
      assert.equal(/** @type {FakeEl} */ (panel.querySelector('.document-subject')).hidden, true, 'eine Frage mit einer einzigen Antwort');
    } finally { clearHouseholdSize(); }
  });
  await withDocuments({ members: solo, documents: [documentRow({ subject_user_id: 2, subject_name: 'Bo' })], hooks: peoplePicker().hooks }, async (page) => {
    setHouseholdSize(1);
    try {
      const { panel } = await openEdit(page, 1);
      assert.equal(/** @type {FakeEl} */ (panel.querySelector('.document-subject')).hidden, false, 'eine gespeicherte zweite Person zeigt das Feld');
    } finally { clearHouseholdSize(); }
  });
});

test('Dokument-Dialog: der Hinweis folgt Sichtbarkeit, Freigabe und Person', async () => {
  const picker = peoplePicker();
  await withDocuments({ hooks: picker.hooks }, async (page) => {
    const { panel } = await openUpload(page);
    const form = /** @type {FakeEl} */ (panel.querySelector('#document-form'));
    const note = /** @type {FakeEl} */ (panel.querySelector('#document-subject-access'));
    const visibility = /** @type {FakeEl} */ (panel.querySelector('#document-visibility'));
    const change = () => form.dispatchEvent({ type: 'change', bubbles: true });
    assert.equal(note.hidden, true, 'niemand gewaehlt: kein Hinweis');
    picker.chosen = [2];
    visibility.setAttribute('value', 'private');
    change();
    assert.equal(note.hidden, false, 'Bo darf ein privates Dokument nicht oeffnen');
    assert.equal(note.textContent, 'documents.subjectNoAccess{"name":"Bo"}');
    visibility.setAttribute('value', 'family');
    change();
    assert.equal(note.hidden, true, 'die Familie sieht es');
    visibility.setAttribute('value', 'restricted');
    change();
    assert.equal(note.hidden, false, 'freigegeben nur fuer andere');
    picker.chosen = [1];
    change();
    assert.equal(note.hidden, true, 'wer hochlaedt, sieht es immer');
  });
});

test('die Filter der Seite sagen, wofuer sie stehen', async () => {
  await withDocuments({ folders: FOLDERS }, async (page) => {
    assert.equal(page.container.querySelector('#documents-category')?.getAttribute('aria-label'), 'documents.categoryFilterLabel');
    assert.equal(page.container.querySelector('.documents-folder-browser')?.getAttribute('aria-label'), 'documents.folderFilterLabel');
  });
});

// ---------------------------------------------------------------------------
// Die Kaskade an Dialog und Betrachter
// ---------------------------------------------------------------------------

test('Dokument-Dialog: die Ablage sagt am Finger "tippen", das Ablaufraster hat seinen Abstand', async () => {
  await withDocuments({}, async (page) => {
    const { panel } = await openUpload(page);
    const zone = /** @type {FakeEl} */ (panel.querySelector('.document-dropzone'));
    const pointer = /** @type {FakeEl} */ (zone.querySelector('.u-pointer-only'));
    const touch = /** @type {FakeEl} */ (zone.querySelector('.u-touch-only'));
    assert.equal(pointer.textContent, 'documents.dropzoneTitle');
    assert.equal(touch.textContent, 'documents.dropzoneTitleTouch');
    const reset = sheet('reset.css');
    assert.equal(reset.value(touch, 'display', { env: DESKTOP }), 'none', 'am Zeiger kein Touch-Satz');
    assert.equal(reset.value(pointer, 'display', { env: PHONE }), 'none', 'am Finger kein Zeiger-Satz');
    assert.equal(reset.value(touch, 'display', { env: PHONE }), 'inline');
    const grid = /** @type {FakeEl} */ (panel.querySelector('.document-expiry-grid'));
    assert.ok(px(sheet('documents.css').value(grid, 'margin-top', { env: DESKTOP })) > 0, 'das Raster klebt nicht am Feld darueber');
  });
});

test('Betrachter: schmal vollflaechig, der Kopf klappt hinter der Kategorie auf, das Menue ersetzt die Knopfzeile', async () => {
  await withDocuments({ globals: { navigator: { pdfViewerEnabled: true } } }, async (page) => {
    const { panel } = await openViewer(page);
    panel.insertAdjacentHTML('afterbegin', '<div class="modal-panel__header"></div>');
    const css = sheet('documents.css');
    // `:has()` am gezeichneten Baum beantwortet; ohne Merker, der Kopf klappt unten auf.
    const H = hasState();
    const narrow = at(PHONE, { width: 390 });
    const tablet = at(DESKTOP, { width: 700 });
    const overlay = /** @type {FakeEl} */ (panel.closest('.modal-overlay'));
    assert.equal(px(css.value(overlay, 'padding-top', { env: narrow, state: H })), 0, 'kein Rand um das Blatt');
    assert.equal(css.value(panel, 'height', { env: narrow, state: H }), '100%');
    assert.equal(css.value(panel, 'max-height', { env: narrow, state: H }), 'none', 'die Kappung des Blatts gilt hier nicht');
    assert.equal(px(css.value(panel, 'border-radius', { env: narrow, state: H })), 0);
    assert.notEqual(css.value(panel, 'height', { env: DESKTOP, state: H }), '100%', 'breit bleibt es ein Dialog');
    assert.match(String(css.value(/** @type {FakeEl} */ (panel.querySelector('.modal-panel__header')), 'padding-top', { env: narrow, state: H })), /safe-area-inset-top/, 'der Kopf weicht der Statusleiste');
    const pdf = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__pdf'));
    assert.equal(css.value(pdf, 'align-self', { env: narrow, state: H }), 'stretch', 'der PDF-Rahmen fuellt den Rest');
    assert.equal(css.value(pdf, 'height', { env: DESKTOP, state: H }), '65vh');

    const toggle = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__info-toggle'));
    assert.equal(css.value(toggle, 'display', { env: DESKTOP, state: H }), 'none', 'breit gibt es den Knopf nicht');
    assert.equal(css.value(toggle, 'display', { env: tablet, state: H }), 'none');
    assert.equal(css.value(toggle, 'display', { env: narrow, state: H }), 'inline-flex');
    assert.ok(px(css.value(toggle, 'min-height', { env: narrow, state: H })) >= 44, 'ein volles Ziel');
    const meta = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__meta'));
    const size = /** @type {FakeEl} */ ([...meta.children].find((el) => el.tagName.toLowerCase() === 'span' && !el.className));
    const actions = /** @type {FakeEl} */ (meta.querySelector('.document-viewer__actions'));
    const more = /** @type {FakeEl} */ (meta.querySelector('.document-viewer__more'));
    assert.equal(css.value(size, 'display', { env: narrow, state: H }), 'none', 'eingeklappt sind die Lesezeilen weg');
    assert.equal(css.value(actions, 'display', { env: narrow, state: H }), 'none', 'schmal keine zweite Knopfzeile');
    assert.equal(css.value(more, 'display', { env: narrow, state: H }), 'inline-flex', 'schmal das Menue');
    assert.equal(css.value(more, 'display', { env: DESKTOP, state: H }), 'none', 'breit kein Menue');
    assert.notEqual(css.value(actions, 'display', { env: DESKTOP, state: H }), 'none', 'breit steht die Leiste');
    toggle.click();
    assert.notEqual(css.value(size, 'display', { env: narrow, state: H }), 'none', 'aufgeklappt stehen sie da');
  });
});

test('Betrachter: der Hinweis hat ein Lesemass, und ein hohes PDF laeuft nur nach unten ueber', async () => {
  await withDocuments({ globals: { navigator: { pdfViewerEnabled: true } } }, async (page) => {
    const { panel } = await openViewer(page);
    const css = sheet('documents.css');
    const note = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__note'));
    assert.equal(css.value(note, 'flex-basis', { env: DESKTOP }), '100%', 'eine eigene Zeile');
    assert.equal(css.value(note, 'box-sizing', { env: DESKTOP }), 'border-box');
    assert.ok([null, 'none'].includes(css.value(note, 'max-width', { env: DESKTOP })), 'kein max-width, das die Basis kappt');
    const measure = /calc\(100% - (\d+)ch\)/.exec(String(css.value(note, 'padding-inline-end', { env: DESKTOP })));
    assert.ok(measure && Number(measure[1]) <= 60, 'Lesemass in ch ueber die Polsterung');
    assert.equal(css.value(/** @type {FakeEl} */ (panel.querySelector('.document-viewer__body')), 'align-items', { env: DESKTOP }), 'safe center');
  });
});

test('Betrachter: die Buehne legt Poster, Bild und Ladezeichen uebereinander und raeumt nach dem Laden ab', async () => {
  const image = documentRow({ mime_type: 'image/jpeg', original_name: 'a.jpg' });
  await withDocuments({ documents: [image] }, async (page) => {
    const undo = await useThumbs({ peek: () => 'data:image/png;base64,AA' });
    try {
      const { panel } = await openViewer(page);
      const css = sheet('documents.css');
      // Ohne Merker (`state`): die Kaskade merkt sich Treffer je Element, hier wechselt das Attribut.
      const LIVE = { env: DESKTOP, state: new Map() };
      const stage = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__stage'));
      const poster = /** @type {FakeEl} */ (stage.querySelector('.document-viewer__poster'));
      const img = /** @type {FakeEl} */ (stage.querySelector('.document-viewer__image:not(.document-viewer__poster)'));
      const status = /** @type {FakeEl} */ (stage.querySelector('.document-viewer__stage-status'));
      for (const el of [poster, img, status]) assert.equal(css.value(el, 'grid-area', LIVE), '1 / 1', 'alle in einer Zelle');
      stage.setAttribute('data-stage-loading', '');
      assert.equal(css.value(img, 'opacity', LIVE), '0', 'das noch leere Bild deckt das Poster nicht zu');
      assert.notEqual(css.value(poster, 'opacity', LIVE), '0');
      assert.notEqual(css.value(status, 'display', LIVE), 'none');
      stage.removeAttribute('data-stage-loading');
      assert.equal(css.value(poster, 'opacity', LIVE), '0', 'nach dem Laden tritt das Poster zurueck');
      assert.notEqual(css.value(img, 'opacity', LIVE), '0');
      assert.equal(css.value(status, 'display', LIVE), 'none');
    } finally {
      undo();
    }
  });
});

test('#4091: das Bild einer Paperless-Karte steht nach einem Neuzeichnen sofort wieder da', async () => {
  class SeenAtOnce {
    /** @param {(entries: { isIntersecting: boolean, target: unknown }[], observer: SeenAtOnce) => void} cb */
    constructor(cb) { this.cb = cb; }
    /** @param {unknown} target */
    observe(target) { this.cb([{ isIntersecting: true, target }], this); }
    unobserve() {}
    disconnect() {}
  }
  const { createDocumentThumbs } = await import('../public/utils/document-thumbs.ts');
  const scan = documentRow({ id: 7, name: 'Scan', storage_backend: 'dms', dms_account_id: 3, dms_provider: 'paperless' });
  await withDocuments({ documents: [scan], globals: { IntersectionObserver: SeenAtOnce } }, async (page) => {
    /** @type {string[]} */
    const asked = [];
    const undo = await useThumbs(/** @type {any} */ (createDocumentThumbs({
      fetchImpl: async (url) => {
        asked.push(url);
        return { ok: true, status: 200, blob: async () => ({ size: 10, type: 'image/webp', arrayBuffer: async () => new ArrayBuffer(0) }) };
      },
      renderers: { image: () => 'data:image/webp;base64,ZZ', pdf: () => null },
    })));
    const shown = () => /** @type {any} */ (page.container.querySelector('.document-card[data-id="7"] .document-card__media img'))?.src;
    try {
      await page.tap('.documents-view-toggle__btn[data-view="grid"]');
      await settle(20);
      assert.equal(shown(), 'data:image/webp;base64,ZZ');
      const card = page.container.querySelector('.document-card[data-id="7"]');
      await page.tap('.documents-view-toggle__btn[data-view="list"]');
      page.container.querySelector('.documents-view-toggle__btn[data-view="grid"]')?.click();
      assert.equal(page.container.querySelector('.document-card[data-id="7"]') === card, false, 'precondition: a new card');
      assert.equal(shown(), 'data:image/webp;base64,ZZ', 'ohne Warten');
      await settle(20);
      assert.deepEqual(asked, ['/api/v1/documents/7/thumbnail'], 'und ohne zweiten Abruf');
    } finally {
      undo();
    }
  });
});

test('Rasteransicht: eine Vorschau steht im Bild und nirgends im Speicher des Browsers', async () => {
  /** Ein Observer, der jeden Rahmen sofort im Blick meldet. */
  class SeenAtOnce {
    /** @param {(entries: { isIntersecting: boolean, target: unknown }[], observer: SeenAtOnce) => void} cb */
    constructor(cb) { this.cb = cb; }
    /** @param {unknown} target */
    observe(target) { this.cb([{ isIntersecting: true, target }], this); }
    unobserve() {}
    disconnect() {}
  }
  /** @type {string[]} */
  const touched = [];
  const trap = (/** @type {string} */ name) => new Proxy({}, { get: (_t, key) => { touched.push(`${name}.${String(key)}`); return () => {}; } });
  const image = documentRow({ mime_type: 'image/jpeg', original_name: 'a.jpg' });
  const url = 'data:image/png;base64,ZZ';
  await withDocuments({ documents: [image], globals: { IntersectionObserver: SeenAtOnce, indexedDB: trap('indexedDB'), caches: trap('caches') } }, async (page) => {
    /** @type {Map<number, string>} */
    const memory = new Map();
    const undo = await useThumbs({
      peek: (d) => memory.get(d.id),
      load: async (d) => { memory.set(d.id, url); return url; },
    });
    try {
      await page.tap('.documents-view-toggle__btn[data-view="grid"]');
      await settle(20);
      const slot = /** @type {FakeEl} */ (page.container.querySelector('[data-local-thumb]'));
      assert.equal(/** @type {any} */ (slot.querySelector('.document-thumb__img'))?.src, url, 'die Vorschau steht in der Karte');
      const stored = [...page.stage.localStore.map.values(), ...page.stage.sessionStore.map.values()];
      assert.equal(stored.some((v) => String(v).includes('data:image')), false, 'kein Bild im local- oder sessionStorage');
      assert.deepEqual(touched, [], 'weder IndexedDB noch Cache Storage');
    } finally {
      undo();
    }
  });
});

// --------------------------------------------------------
// Die Faltungen (Phase 4, Dokumente 2c-2)
// --------------------------------------------------------
// Der Dokument-Dialog zeichnet "Weitere Angaben" und "Mehr dazu" mit den
// Zwillingen aus utils/fold-markup.ts; modal.js und hint-fold.js bleiben ohne
// lit-html. Diese Probe haelt jedes Paar gleich - gegen das echte Original,
// nicht gegen den Stub des Testladers.
test('die Faltungen: fold-markup zeichnet dasselbe wie advancedSection und hintFoldHtml', async () => {
  const { advancedSection } = await import('../public/components/modal/advanced-section.ts');
  const { hintFoldHtml } = await import('../public/utils/hint-fold.ts');
  const { advancedSectionMarkup, hintFoldMarkup } = await import('../public/utils/fold-markup.ts');
  const { html } = await import('lit-html');
  const { parseHtml } = await import('./fake-dom.js');
  // Leerraum am Rand eines Textes zeigt der Browser nicht (Block-Elemente); er faellt hier weg.
  const norm = (/** @type {string} */ markup) => parseHtml(`<div>${markup}</div>`).children[0].innerHTML.replace(/>\s+/g, '>').replace(/\s+</g, '<');
  const abschnitte = /** @type {Array<[string, { label?: string, open?: boolean, hint?: string }]>} */ ([
    ['ohne Optionen', {}],
    ['mit Label', { label: 'Details & <mehr>' }],
    ['offen', { label: 'Details', open: true }],
    ['mit Hinweis', { label: 'Details', hint: 'Muster "und" Verlauf' }],
    ['offen mit Hinweis', { open: true, hint: 'Hinweis' }],
  ]);
  for (const [fall, optionen] of abschnitte) {
    const original = norm(advancedSection('<p class="form-hint">Inhalt</p>', optionen));
    assert.match(original, /form-advanced/, `${fall}: das Original ist gezeichnet`);
    assert.equal(norm(markupOf(advancedSectionMarkup(html`<p class="form-hint">Inhalt</p>`, optionen))), original, `Weitere Angaben, ${fall}`);
  }
  const hinweise = /** @type {Array<[string, { lead?: string, className?: string }]>} */ ([
    ['ohne Vorspann', {}],
    ['mit Vorspann', { lead: 'Erst <das> & dann' }],
    ['mit Klasse', { lead: 'Vorspann', className: 'document-hint' }],
  ]);
  for (const [fall, optionen] of hinweise) {
    const original = norm(hintFoldHtml({ ...optionen, moreHtml: '<p class="form-hint">Mehr</p>' }));
    assert.match(original, /settings-hint-fold__more/, `${fall}: das Original ist gezeichnet`);
    assert.equal(norm(markupOf(hintFoldMarkup({ ...optionen, more: html`<p class="form-hint">Mehr</p>` }))), original, `Mehr dazu, ${fall}`);
  }
});

// --------------------------------------------------------
// Werte, die der Dialog vorbelegt (Phase 4, Dokumente 2c-2)
// --------------------------------------------------------
// Seit lit-html setzt der Dialog Auswahl und Feldwerte ueber Bindungen
// (`?selected`, `.value`, fieldDefault). Diese Proben lesen, was danach im
// Formular steht - die Mutanten auf jeder Bindung fallen hier.

test('Bearbeiten: der Dialog steht auf den gespeicherten Werten des Dokuments', async () => {
  const doc = documentRow({
    description: 'Unterschrieben am 3. Mai', visibility: 'restricted', status: 'archived',
    expires_at: '2030-01-01', expiry_reminder_days: 14, folder_id: 20, folder_name: 'Steuer',
  });
  await withDocuments({ documents: [doc], folders: STEUER }, async (page) => {
    const { panel } = await openEdit(page, 1);
    const value = (/** @type {string} */ sel) => /** @type {FakeEl} */ (panel.querySelector(sel)).value;
    assert.equal(value('#document-name'), 'Police Hausrat');
    assert.equal(value('#document-description'), 'Unterschrieben am 3. Mai');
    assert.equal(value('#document-visibility'), 'restricted');
    assert.equal(value('#document-status'), 'archived');
    assert.equal(value('#document-folder'), '20');
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-expires-at')).getAttribute('value'), '2030-01-01');
    assert.equal(value('#document-expiry-reminder-days'), '14');
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-expiry-reminder')).hidden, false, 'mit Datum steht die Erinnerung');
  });
});

test('Hochladen im Ordner: der Ordner der Ansicht ist vorgewaehlt, Unterordner bekommt seinen Elternordner', async () => {
  await withDocuments({ folders: FOLDERS }, async (page) => {
    page.state.folderId = '11';
    const { panel } = await openUpload(page);
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-folder')).value, '11', 'das Ziel ist der Ordner, in dem man steht');
  });
  await withDocuments({ folders: FOLDERS }, async (page) => {
    const item = /** @type {FakeEl} */ (page.container.querySelector('#documents-folder-browser [data-folder-select="10"]')?.closest('.documents-folder-item'));
    /** @type {FakeEl} */ (item.querySelector('.documents-folder-item__menu')).click();
    await settle();
    /** @type {FakeEl} */ (page.doc.querySelector('#documents-context-menu [data-action="subfolder"]')).click();
    await settle();
    const { panel } = page.openDialog();
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#document-folder-parent')).value, '10', 'der neue Ordner haengt unter dem gewaehlten');
  });
});

test('Betrachter: Paperless-Schlagworte und der Link ins DMS stehen am verknuepften Dokument', async () => {
  const dms = documentRow({ storage_backend: 'dms', dms_provider: 'paperless', external_url: 'https://dms.example/d/9' });
  await withDocuments({ documents: [dms] }, async (page) => {
    const { panel } = await openViewer(page);
    assert.ok(panel.querySelector('[data-action="paperless-tags"]'), 'Schlagworte bearbeiten');
    assert.equal(panel.querySelector('a.doc-viewer__dms-link')?.getAttribute('href'), 'https://dms.example/d/9');
  });
});

test('Betrachter: das Bild laedt die Vorschau und nennt das Dokument', async () => {
  const image = documentRow({ mime_type: 'image/jpeg', original_name: 'a.jpg' });
  await withDocuments({ documents: [image] }, async (page) => {
    const { panel } = await openViewer(page);
    const img = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__stage img.document-viewer__image:not(.document-viewer__poster)'));
    assert.equal(img.getAttribute('src'), '/api/v1/documents/1/preview');
    assert.equal(img.getAttribute('alt'), 'Police Hausrat');
  });
});

test('Betrachter: Text kommt als Text, und scheitert das Holen, steht die Ersatzkarte', async () => {
  const text = documentRow({ mime_type: 'text/plain', original_name: 'notiz.txt' });
  for (const [fall, fetch] of /** @type {const} */ ([
    ['geladen', async () => ({ ok: true, text: async () => '<b>Hallo</b>' })],
    ['gescheitert', async () => { throw new Error('offline'); }],
  ])) {
    await withDocuments({ documents: [text], globals: { fetch } }, async (page) => {
      await page.tap('[data-action="view"][data-id="1"]');
      assert.match(mountedMarkup(page.opened.at(-1)), /class="document-viewer__loading" role="status"><i[^>]*><\/i>\s*notiz\.txt\s*<\/div>/, `${fall}: das Warten nennt die Datei`);
      const { panel } = page.openDialog();
      await settle(20);
      const body = /** @type {FakeEl} */ (panel.querySelector('#document-viewer-body'));
      if (fall === 'geladen') {
        assert.equal(body.querySelector('pre.document-viewer__text')?.textContent, '<b>Hallo</b>', 'als Text, nie als Markup');
      } else {
        assert.equal(body.querySelector('.document-viewer__unsupported-title')?.textContent, 'notiz.txt');
        assert.equal(body.querySelector('.document-viewer__unsupported-hint')?.textContent, 'documents.viewerDownloadHint');
      }
    });
  }
});

test('Betrachter mit pdf.js: der Stapel nennt das Dokument, eine kaputte Seite und ein kaputtes PDF sagen es', async () => {
  /** @param {(n: number) => Promise<unknown>} getPage @param {boolean} [broken] */
  const pdfjs = (getPage, broken = false) => ({
    getDocument: () => ({
      onProgress: null,
      promise: broken ? Promise.reject(new Error('kaputt')) : Promise.resolve({ numPages: 1, getPage, destroy() {} }),
    }),
  });
  let calls = 0;
  // Der erste Abruf misst das Format, der zweite zeichnet - und scheitert.
  const pageFails = pdfjs(() => { calls += 1; return calls === 1 ? Promise.resolve({ getViewport: () => ({ width: 100, height: 140 }) }) : Promise.reject(new Error('Seite')); });
  await withDocuments({ globals: { navigator: { pdfViewerEnabled: false } }, hooks: { __pdfjs: pageFails } }, async (page) => {
    await page.tap('[data-action="view"][data-id="1"]');
    assert.match(mountedMarkup(page.opened.at(-1)), /data-pdf-pages tabindex="0" role="region" aria-label="Police Hausrat"/, 'die Region nennt das Dokument');
    const { panel } = page.openDialog();
    assert.ok(await untilLoaded(() => Boolean(panel.querySelector('.document-viewer__pdf-page-error'))), 'die Seite meldet ihren Fehler');
    assert.equal(panel.querySelector('.document-viewer__pdf-page-error span')?.textContent, 'documents.viewerPdfPageError');
  });
  await withDocuments({ globals: { navigator: { pdfViewerEnabled: false } }, hooks: { __pdfjs: pdfjs(async () => ({}), true) } }, async (page) => {
    const { panel } = await openViewer(page);
    assert.ok(await untilLoaded(() => Boolean(panel.querySelector('.document-viewer__unsupported'))), 'das PDF meldet seinen Fehler');
    const card = /** @type {FakeEl} */ (panel.querySelector('.document-viewer__unsupported'));
    assert.equal(card.getAttribute('role'), 'alert');
    assert.equal(card.querySelector('.document-viewer__unsupported-hint')?.textContent, 'documents.viewerPdfFallbackHint');
  });
});
