/**
 * Dokumente-Modul: UX-/UI-Audit-Verträge.
 *
 * Pinnt die Befunde des UX-Audits, damit sie nicht zurückfallen. Jeder Test
 * benennt das konkrete Fehlverhalten, das er verhindert — nicht nur die Regel.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { getSupportedLocales } from '../public/i18n.js';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { eachRule } from './css-rules.js';
import { documentsSource } from './page-files.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(HERE, rel), 'utf8');

const page = documentsSource();
const css = read('../public/styles/documents.css');
const chipCss = read('../public/styles/filter-chip.css');
const indexHtml = read('../public/index.html');
const de = JSON.parse(read('../public/locales/de.json'));

// --------------------------------------------------------
// P0 — Leerzustände
// --------------------------------------------------------

// --------------------------------------------------------
// P0 — Kategorie-Facette
// --------------------------------------------------------

// --------------------------------------------------------
// P1 — CSS-Reihenfolge, Fokus, Touch
// --------------------------------------------------------

test('die Dropzone zeigt den Tastaturfokus des versteckten Datei-Inputs', () => {
  // Der Input ist sr-only (1x1px, geclippt) aber tab-fokussierbar — ohne diese
  // Regel verschwand der Fokus beim Durchtabben spurlos.
  //
  // Die Dropzone stand bis Runde 6 / Phase 4e doppelt (calendar.css und
  // documents.css) und wohnt seitdem EINMAL in document-attach.css. Die Zusage
  // gilt der Komponente, nicht der Datei, in der sie zufällig lag.
  assert.match(read('../public/styles/document-attach.css'),
    /\.document-dropzone:focus-within\s*\{[^}]*outline:/);
});

test('kompakte Chips halten das Touch-Maß über die Zeigergenauigkeit, nicht die Breite', () => {
  // Ein Tablet im Hochformat (768–1023px) ist Touch und bekam über eine reine
  // max-width-Regel 32px-Chips — unter dem 44pt-Minimum. Die Dokumente tragen
  // die geteilte Chip-Klasse (test:documents-list zeichnet sie).
  assert.match(chipCss, /@media \(hover: none\)\s*\{[^}]*\.filter-chip--sm\s*\{[^}]*min-height:\s*var\(--target-base\)/);
});

// --------------------------------------------------------
// P1 — Upload-Modal
// --------------------------------------------------------

test('das Namensfeld erzwingt beim Anlegen nichts, damit der Dateiname-Fallback greift', () => {
  // `required` machte den vorhandenen Auto-Namen-Fallback unerreichbar.
  assert.match(page, /id="document-name"[^>]*\$\{isEdit \? 'required'/);
  assert.match(page, /file\.name\.replace\(\/\\\.\[\^\.\]\+\$\/, ''\)/);
});

test('die Datei steht im Anlege-Formular vor den Metadaten', () => {
  const form = page.slice(page.indexOf('<form id="document-form"'), page.indexOf('id="document-error"'));
  assert.ok(
    form.indexOf('${isEdit ? \'\' : fileFieldHtml}') < form.indexOf('id="document-name"'),
    'Die Datei muss vor dem Namensfeld stehen — sie liefert den Namen',
  );
});

test('Kategorie-Default ist "Sonstiges", nicht die erste Listenposition', () => {
  // Default war `medical` (erstes Element) — unaufmerksame Uploads landeten in
  // der sensibelsten Kategorie.
  assert.match(page, /\(doc\?\.category \|\| 'other'\) === category/);
});

test('der Upload akzeptiert mehrere Dateien und meldet Fortschritt', () => {
  assert.match(page, /id="document-file" type="file" multiple/);
  assert.match(page, /accept="\$\{esc\(state\.allowedMimeTypes\.join\(','\)\)\}"/);
  assert.ok(page.includes("t('documents.uploadProgress'"));
});

test('Grenzwerte kommen vom Server statt aus einer Client-Kopie', () => {
  assert.match(page, /state\.maxFileSize = Number\(res\.data\?\.max_file_size\)/);
  assert.match(page, /state\.allowedMimeTypes = Array\.isArray\(res\.data\?\.allowed_mime_types\)/);
});

test('die Sichtbarkeit liegt offen im Formular, nicht im Akkordeon', () => {
  // Sie ist das beworbene Kernversprechen ("steuere, wer jede Datei sehen darf").
  const advanced = page.slice(page.indexOf('const advancedFieldsHtml'), page.indexOf('const fileFieldHtml'));
  assert.doesNotMatch(advanced, /id="document-visibility"/);
  assert.match(page, /id="document-visibility"/);
});

// --------------------------------------------------------
// P2 — Konsistenz
// --------------------------------------------------------

test('die geteilte Chip-Vokabel steht EINMAL, in filter-chip.css', () => {
  // Die Dokumente zeichnen `.filter-chip filter-chip--sm` (test:documents-list).
  assert.match(indexHtml, /styles\/filter-chip\.css/);
  // Die Basis darf nur an einer Stelle definiert sein.
  const tasksCss = read('../public/styles/tasks.css');
  assert.doesNotMatch(tasksCss, /^\.filter-chip\s*\{/m);
  assert.match(chipCss, /^\.filter-chip\s*\{/m);
});

// --------------------------------------------------------
// P3 — Restbefunde
// --------------------------------------------------------

test('die DMS-Suche unterscheidet Fehler von "keine Treffer"', () => {
  // Ein toter DMS-Server sah vorher aus wie ein leeres Suchergebnis.
  assert.match(page, /const showSearchError = \(q\) =>/);
  assert.ok(page.includes("t('documents.dmsSearchError')"));
  assert.ok(page.includes("t('common.retry')"));
  assert.ok(page.includes("t('documents.dmsSearching')"));
});

test('das DMS-Suchfeld hat ein sichtbares Label', () => {
  // Seit Runde 5 (2026-09-26) ist das Feld das geteilte Suchfeld: renderPageSearch
  // benennt es ueber sein eigenes <label>; die sichtbare Zeile darueber traegt
  // denselben Text und ist aria-hidden, damit der Name nicht doppelt ankommt.
  const modal = page.slice(page.indexOf('function openDmsLinkModal('), page.indexOf('function renderDmsResults('));
  assert.match(modal, /searchLabel\.textContent = t\('documents\.dmsSearchLabel'\);/);
  assert.match(modal, /searchLabel\.setAttribute\('aria-hidden', 'true'\)/);
  assert.match(modal, /renderPageSearch\(\{\s*id: 'dms-search',\s*label: t\('documents\.dmsSearchLabel'\)/);
  assert.match(modal, /root\.append\(searchLabel, searchField,/);
});

test('die DMS-Verknüpfung erbt nicht stillschweigend das aktive Filter-Chip', () => {
  const linkCall = page.slice(page.indexOf("api.post('/documents/dms/link'"), page.indexOf("api.post('/documents/dms/link'") + 260);
  assert.match(linkCall, /category: 'other'/);
  assert.doesNotMatch(linkCall, /state\.category/);
});

test('Ordnerlöschung bietet Behalten oder Mitlöschen mit exakten Server-Zahlen an', () => {
  const block = page.slice(page.indexOf('function folderDeleteChoice('), page.indexOf('// `showSize`'));
  assert.match(block, /delete-impact/);
  assert.match(block, /modal-actions modal-actions--stack/);
  assert.match(block, /documents-folder-delete-unfile/);
  assert.match(block, /documents-folder-delete-documents/);
  assert.match(block, /can_delete_documents/);
  assert.match(block, /documents=\$\{choice\}/);
  assert.match(block, /expected_documents=\$\{impact\.documents\}/);
  assert.match(block, /expected_folders=\$\{impact\.removed_folders\}/);
  assert.match(block, /choice === 'delete'[\s\S]*expected_snapshot=\$\{encodeURIComponent\(impact\.snapshot\)\}/);
  assert.match(block, /const expectedSnapshot = choice === 'delete'[\s\S]*: '';/);
  assert.match(block, /handleError: \(err\) => handleFolderDeleteError\(err, folder, \{ delayed: true, owner \}\)/);
  assert.match(block, /catch \(err\) \{\s*await handleFolderDeleteError\(err, folder, \{ owner \}\);\s*\}/);
  assert.match(block, /function handleFolderDeleteError[\s\S]{0,260}handleFolderDeleteFailure\(\{/);
  assert.match(block, /result\.contents_changed[\s\S]*folderDeleteContentsChangedToast/);
  assert.match(block, /failed_documents[\s\S]*failure_stage !== 'concurrency'/);
  assert.match(block, /result\.folder_deleted === false && result\.contents_changed && hasNonConcurrencyFailure[\s\S]*folderDeleteContentsChangedWithFailuresToast/);
  assert.match(block, /linked_records/);
  for (const key of ['nav.calendar', 'nav.housekeeping', 'splitExpenses.title', 'nav.tasks', 'nav.budget', 'nav.inventory']) {
    assert.ok(block.includes(`t('${key}')`), `linked-record module label ${key} is missing`);
  }
  assert.ok(block.includes("t('documents.deleteFolderKeepDocuments'"));
  assert.ok(block.includes("t('documents.deleteFolderWithDocuments'"));
});

test('Ordner mit nur unsichtbaren Dokumenten erklärt die fehlende Löschoption', () => {
  const block = page.slice(page.indexOf('async function deleteFolder(folder)'), page.indexOf('\nfunction openFolderModal'));
  assert.match(block, /impact\.documents > 0\s*\|\|\s*!impact\.can_delete_documents/);
});

test('ein leerer Ordner bestätigt den exakten Null-Dokumente-Impact', () => {
  const start = page.indexOf('if (impact.documents > 0 || !impact.can_delete_documents)');
  const branch = page.slice(start, page.indexOf('if (!choice)', start));
  assert.match(branch, /deleteFolderImpact/);
  assert.match(branch, /documents:\s*0/);
  assert.doesNotMatch(branch, /deleteFolderConfirmDetail|deleteFolderSubtreeDetail/);
});

test('die DMS-Vorschau ist groß genug zum Erkennen und lässt sich vergrößern (#536)', () => {
  // 40x40 zeigte nur einen grauen Fleck: die Kachel steht jetzt im Seitenformat
  // und der Seitenkopf bleibt sichtbar, statt mittig weggeschnitten zu werden.
  const media = css.slice(css.indexOf('.dms-result__media {'), css.indexOf('.dms-result__media svg'));
  assert.match(media, /width:\s*72px/);
  assert.match(media, /height:\s*96px/);
  assert.match(css, /\.dms-result__thumb\s*\{[^}]*object-position:\s*top/);

  // Klick auf die Kachel öffnet die große Vorschau - kein zweites openModal,
  // weil das Modal-System genau ein Overlay hält.
  assert.match(page, /function openDmsPreview\(/);
  assert.ok(page.includes("t('documents.dmsPreviewOpen')"));
  const preview = page.slice(page.indexOf('function openDmsPreview('), page.indexOf('function readFileAsDataUrl'));
  assert.doesNotMatch(preview, /openSharedModal|openModal\(/);
  // Escape schließt zuerst nur die Vorschau (Capture-Phase vor dem Modal-Handler).
  assert.match(preview, /addEventListener\('keydown', onKey, true\)/);
  assert.match(preview, /e\.stopPropagation\(\)/);
  // Verknüpfen ist direkt aus der Vorschau möglich und teilt sich den Pfad mit der Liste.
  assert.ok(preview.includes("t('documents.dmsLinkBtn')"));
  assert.match(page, /async function linkDmsDocument\(/);
});

test('Google Drive has a distinct upload label and icon', () => {
  assert.match(page, /backend === 'google_drive'\) return t\('documents\.storageGoogleDrive'\)/);
  assert.match(page, /backend === 'google_drive'\) return 'cloud-upload'/);
});

test('Upload-Ziel nutzt die lesbare gemeinsame Formularsteuerung', () => {
  const storageSettings = read('../public/settings/pages/documents-storage.js');
  assert.match(storageSettings, /select\.className\s*=\s*(['"])form-input\1/);
  assert.doesNotMatch(storageSettings, /select\.className\s*=\s*(['"])form-select\1/);
});

test('nicht konfigurierte Upload-Ziele sind nicht auswählbar', () => {
  const storageSettings = read('../public/settings/pages/documents-storage.js');
  assert.match(storageSettings, /const availableBackends\s*=\s*new Set\(\[(['"])local\1\]\)/);
  assert.match(storageSettings, /data\.enabled\s*&&\s*data\.configured/);
  assert.match(storageSettings, /drive\.configured\s*&&\s*drive\.connected/);
  assert.match(storageSettings, /option\.disabled\s*=\s*!availableBackends\.has\(backend\)/);
});

test('R24 D4: der Auswahl-Dialog der Belege sperrt "Uebernehmen" nicht, ohne Wahl sagt er, was fehlt', () => {
  const attach = read('../public/components/document-attach.js');
  assert.match(attach, /<button class="btn btn--primary" type="button" data-picker-confirm>/, 'nie gesperrt');
  assert.doesNotMatch(attach, /confirmEl\.disabled/);
  assert.match(attach, /if \(!selected\.size\) \{\s*reasonEl\.textContent = t\('documentAttach\.pickNone'\);\s*reasonEl\.hidden = false;/);
});

test('der Speicherort steht als Satz fuer Admins - ohne Link aus dem halb ausgefuellten Dialog (R24)', () => {
  // Seit R10 (2026-09-27) ein Abschnitt im Modulblatt Dokumente; der Link
  // zielt direkt dorthin, nicht ueber die Umleitung der Alt-Adresse.
  // Seit R22 (D11) gehoert die ganze Auskunft dem Admin, nicht nur der Link:
  // "Neue Dateien werden gespeichert in: Lokal" stand fuer jedes Mitglied da.
  // Seit R24 (Critique G4-Dokumente-P3-2) ohne den Link "Speicher-Einstellungen":
  // er verliess das halb ausgefuellte Formular.
  assert.match(page, /\$\{state\.isAdmin \? `<p class="document-storage-target">[\s\S]*?documents\.activeUploadTarget[\s\S]*?<\/p>` : ''\}/);
  assert.doesNotMatch(page, /document-storage-target__link|documents\.storageSettingsLink/);
  assert.equal((page.match(/class="document-storage-target"/g) ?? []).length, 1, 'kein zweiter Weg zur Auskunft');
  const routes = read('../server/routes/documents/items.ts');
  assert.match(routes, /is_admin: isAdminRequest\(req\)/);
});

test('das Speichern referenziert den Submit-Button am Panel, nicht am Formular (#543)', () => {
  // Der Modal-Footer mit dem Submit-Button wird beim Öffnen ans Panel gehoben und
  // liegt außerhalb des Formular-DOM. form.querySelector('#document-submit') fände
  // dann null, und submit.disabled würfe einen unbehandelten TypeError, der als
  // generischer Fehler-Toast erscheint, statt das Dokument zu speichern.
  assert.match(page, /async function saveDocument\(event, doc, panel\)/);
  const save = page.slice(page.indexOf('async function saveDocument'), page.indexOf('async function saveDocument') + 1200);
  assert.match(save, /panel\.querySelector\('#document-submit'\)/);
  assert.doesNotMatch(save, /form\.querySelector\('#document-submit'\)/);
  // Der Submit-Handler reicht das Panel an saveDocument durch.
  assert.match(page, /saveDocument\(event, doc, panel\)/);
});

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

test('folder upload is a separate choice and does not change the regular multi-file input', () => {
  assert.match(page, /from '\/utils\/folder-upload\.js'/);
  assert.match(page, /id="document-file" type="file" multiple/);
  assert.match(page, /id="document-folder-input" type="file" webkitdirectory/);
  assert.match(page, /supportsDirectoryUpload,/);
  assert.match(page, /function canPickDirectory\(\)/);
  assert.match(page, /navigator\.maxTouchPoints/);
});

test('folder upload offers its secondary link only when the browser supports it', () => {
  // Since the 2026-09-25 critique the page head no longer carries a folder
  // action: the link below the drop zone is the one way, and it opens the
  // native picker within the same click (no timeout - browsers may block a
  // delayed programmatic click).
  const binding = page.slice(page.indexOf('function bindFolderUpload'), page.indexOf('function updateFolderUploadProgress'));
  assert.match(binding, /const directorySupported = canPickDirectory\(\)/);
  assert.match(binding, /folderChoice\.hidden = !directorySupported/);
  assert.match(binding, /folderChoice\?\.addEventListener\('click', \(\) => folderInput\.click\(\)\)/);
  assert.doesNotMatch(page, /initialUpload/);
  assert.ok(page.includes("t('documents.folderUpload.chooseFolder')"));
});

test('folder upload shows one preview with conflicts and rejected files before writing', () => {
  assert.match(page, /function renderFolderUploadPreview\(/);
  assert.match(page, /id="document-folder-upload-preview"/);
  assert.match(page, /data-folder-conflict-default/);
  assert.match(page, /data-file-conflict-default/);
  assert.match(page, /data-folder-conflict-key/);
  assert.doesNotMatch(page, /data-file-conflict-key/);
  assert.match(page, /folder-upload-tree/);
  assert.match(page, /role="list"/);
  assert.match(page, /role="listitem"/);
  assert.doesNotMatch(page, /role="tree"|role="treeitem"/);
  assert.match(page, /folder-upload-rejected/);
  assert.match(page, /panel\._folderUpload\.ready = false/);
  assert.match(page, /panel\._folderUpload\.ready = true/);
});

test('dropping files emits the ordinary input change path that clears a selected folder', () => {
  const drop = page.slice(page.indexOf("dropzone.addEventListener('drop'"), page.indexOf('const FOLDER_UPLOAD_REASON_KEYS'));
  assert.match(drop, /input\.dispatchEvent\(new Event\('change', \{ bubbles: true \}\)\)/);
  assert.doesNotMatch(drop, /syncSelectedFile\(\);/);
  const normalFileChange = page.slice(page.indexOf("fileInput.addEventListener('change'"), page.indexOf("folderInput.addEventListener('change'"));
  assert.match(normalFileChange, /submit\.textContent = t\('documents\.uploadAction'\)/);
});

test('folder conflict metadata reuses the already loaded status and fetches only its counterpart', () => {
  const loader = page.slice(page.indexOf('async function loadUploadConflictDocuments'), page.indexOf('function folderUploadTargetId'));
  assert.match(loader, /state\.allDocuments/);
  assert.match(loader, /state\.status === 'active' \? 'archived' : 'active'/);
  assert.doesNotMatch(loader, /Promise\.all/);
});

test('folder upload keeps sequential writes, exposes cancellation and preserves failures', () => {
  assert.match(page, /executeFolderUploadPlan\(/);
  assert.match(page, /function updateFolderUploadProgress\(/);
  assert.match(page, /function renderFolderUploadResult\(/);
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /data-folder-upload-cancel/);
  assert.match(page, /shouldCancel:/);
  assert.ok(page.includes("t('documents.folderUpload.failedTitle')"));
  assert.match(page, /await loadUploadConflictDocuments\(\)/);
  assert.match(page, /plan\.counts\.upload < 1 && plan\.counts\.createFolders < 1/);
});

test('running folder uploads freeze plan controls, cancel on modal close, and surface non-success outcomes', () => {
  const modal = page.slice(page.indexOf('function openDocumentModal'), page.indexOf('function bindDropzone'));
  assert.match(modal, /onClose\(\)\s*\{[\s\S]*requestFolderUploadCancel/);
  const binding = page.slice(page.indexOf('function bindFolderUpload'), page.indexOf('function updateFolderUploadProgress'));
  assert.match(binding, /if \(panel\._folderUpload\.running\) return/);
  const save = page.slice(page.indexOf('async function saveFolderUpload'), page.indexOf('async function saveDocument'));
  assert.match(save, /setFolderUploadControlsDisabled\(panel, true\)/);
  assert.match(save, /folderUploadOutcome\(result\)/);
  assert.match(save, /runRateLimitedOperation\([\s\S]*loadFolders\(\)[\s\S]*loadDocuments\(\)/);
  assert.match(save, /catch \(refreshError\)[\s\S]*folderUploadOutcome\(result\)/);
  assert.match(save, /outcome\.tone/);
  assert.doesNotMatch(save, /uploadedToast', \{ count: result\.uploaded\.length \}\), 'success'/);
  const result = page.slice(page.indexOf('function renderFolderUploadResult'), page.indexOf('async function saveFolderUpload'));
  assert.match(result, /result\.cancelled[\s\S]*documents\.folderUpload\.cancelledDetail/);
  assert.match(page, /'rate-limited': 'documents\.folderUpload\.reasonRateLimited'/);
});

test('folder preview avoids horizontal overflow on mobile', () => {
  assert.match(css, /\.document-upload-meta\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.folder-upload-preview\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.folder-upload-tree__item\s*\{[^}]*min-width:\s*0[^}]*padding-inline-start:\s*calc\(/);
  const mobileConflictRule = [...eachRule(css)].find((rule) =>
    rule.selector === '.folder-upload-conflict'
      && rule.at.includes('@media (max-width: 639px)'),
  );
  assert.ok(mobileConflictRule, 'the conflict rule must live inside the mobile media query');
  assert.match(mobileConflictRule.body, /grid-template-columns:\s*minmax\(0, 1fr\)/);
});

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
import { SHAREABLE_MIME, isShareableMime, fileShareSupport } from '../public/utils/web-share.js';
import { allowedPluralVariant } from './i18n-plural-keys.js';

test('die Teilbarkeit eines Typs wohnt in web-share.js und ist eine Teilmenge der Upload-Typen', () => {
  // Die Web Share API kennt keine Office-Formate. Wer die Liste im Viewer ein
  // zweites Mal ausschriebe, haette beim naechsten Upload-Typ zwei Wahrheiten.
  const server = read('../server/routes/documents/items.ts');
  const allowed = server.slice(server.indexOf('const ALLOWED_MIME'), server.indexOf(']);', server.indexOf('const ALLOWED_MIME')));
  for (const mime of SHAREABLE_MIME) {
    assert.ok(allowed.includes(`'${mime}'`), `${mime} ist teilbar, aber kein Upload-Typ - die Liste ist keine Teilmenge mehr`);
  }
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

test('Teilen gibt es nur im Viewer, gated ueber die eine Probe, nie ueber "share in navigator"', () => {
  assert.match(page, /import \{ fileShareSupport \} from '\/utils\/web-share\.js'/);
  assert.match(page, /const shareSupport = fileShareSupport\(doc\)/);
  assert.doesNotMatch(page, /'share' in navigator/, 'das ist auch dort wahr, wo nur Links teilbar sind');
  assert.doesNotMatch(page, /navigator\.share\b[^(]/, 'navigator.share wird aufgerufen, nicht abgefragt');
  // Der Knopf existiert nur bei 'ok'; sonst steht die Erklaerung, kein toter Knopf.
  // Seit R24 (G4-Dokumente-P3-3) ein Knopf mit Zeichen UND Wort.
  assert.match(page, /\$\{shareSupport === 'ok' \? `\s*<button type="button" class="btn btn--secondary btn--sm document-viewer__action" data-action="share"/);
  assert.match(page, /shareSupport !== 'ok' \? `<p class="document-viewer__note">\$\{t\(SHARE_NOTE_KEYS\[shareSupport\]\)\}<\/p>`/);
  // Die Zeile bleibt bei Ansehen/Download/Kebab.
  const actions = page.slice(page.indexOf('function renderActions(doc)'), page.indexOf('function renderSelectBox'));
  assert.doesNotMatch(actions, /share/i, 'kein Teilen in der Zeile - dort zaehlt der Klick sofort und die Datei ist noch nicht da');
});

test('die Datei wird beim Oeffnen geholt, der Klick muendet ohne await in navigator.share()', () => {
  const prep = page.slice(page.indexOf('function prepareShare(panel)'), page.indexOf('function renderViewerContent'));
  assert.match(prep, /fetch\(downloadUrl, \{ credentials: 'same-origin', signal: shareAbort\.signal \}\)/, 'derselbe authentifizierte Endpunkt, abbrechbar');
  assert.match(prep, /new File\(\[blob\], doc\.original_name \|\| doc\.name, \{ type: doc\.mime_type \}\)/);
  const click = prep.slice(prep.indexOf("btn.addEventListener('click'"));
  assert.doesNotMatch(click, /await|fetch\(/, 'zwischen Klick und share() darf nichts warten - iOS verbraucht sonst die Nutzeraktivierung');
  assert.match(click, /navigator\.canShare\(\{ files: \[shareFile\] \}\)/, 'der Browser entscheidet zuletzt, mit der echten Datei');
  assert.match(click, /navigator\.share\(\{ files: \[shareFile\], title: doc\.name \}\)/);
  assert.match(click, /err\?\.name === 'AbortError'\) return/, 'ein geschlossenes Teilen-Menue ist kein Fehler');
  // Beim Schliessen: Fetch abbrechen, Datei freigeben - der Viewer war bisher
  // die einzige Stelle, die nie ein Dokument in den Speicher holte.
  const close = page.slice(page.indexOf('onClose() {', page.indexOf('function openDocumentViewer')), page.indexOf('onSave(panel)', page.indexOf('function openDocumentViewer')));
  assert.match(close, /shareAbort\.abort\(\)/);
  assert.match(close, /shareFile = null/);
  // Der Knopf startet gesperrt und beschaeftigt, bis die Datei da ist.
  assert.match(page, /data-action="share" disabled aria-busy="true"/);
  assert.match(prep, /btn\.disabled = false;\s*btn\.removeAttribute\('aria-busy'\)/);
  for (const key of ['shareAction', 'sharePreparing', 'shareUnsupportedType', 'shareInsecure', 'shareBrowserUnsupported', 'shareFailed']) {
    assert.equal(typeof de.documents[key], 'string', `de.json: documents.${key} fehlt`);
  }
});

// --------------------------------------------------------
// Critique 2026-09-25 - Werkzeug-Last (Entscheidung 1)
// --------------------------------------------------------

const facets = await import('../public/utils/document-facets.js').catch(() => null);

test('die Facetten-Zaehler zaehlen unter der aktiven Suche (als Programm)', () => {
  // Bei "Keine Treffer" zaehlten Kategorien und Ordner weiter 9 - ein Zaehler,
  // der auf eine Liste zeigt, die es unter dieser Suche nicht gibt.
  assert.ok(facets, 'public/utils/document-facets.js fehlt');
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
  assert.ok(facets, 'public/utils/document-facets.js fehlt');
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

test('der Upload hat EINEN Weg zur Dateiwahl, einen Nebenweg zum Ordner und EINEN Groessenhinweis', () => {
  // Vorher vier Wege (Kopf "Ordner hochladen", "Dateien auswaehlen", "Ordner
  // auswaehlen", Drop-Zone) und zwei 5-MB-Hinweise untereinander.
  assert.doesNotMatch(page, /id="documents-upload-folder"/, 'kein Kopfknopf "Ordner hochladen"');
  assert.doesNotMatch(page, /document-upload-choices|document-upload-choice\b/, 'keine zwei Wahlknoepfe ueber der Drop-Zone');
  const modal = page.slice(page.indexOf('function openDocumentModal'), page.indexOf('function bindDropzone'));
  assert.equal((modal.match(/<label class="document-dropzone"[^>]*for="document-file"/g) || []).length, 1);
  assert.match(modal, /<button type="button" class="document-folder-link" id="document-folder-choice"[^>]*hidden>/);
  assert.equal((modal.match(/id="document-size-hint"/g) || []).length, 1);
  const sizeHints = (page.match(/t\('documents\.(fileHint|folderUpload\.limitHint|folderUpload\.adminLimitHint)'/g) || []);
  assert.ok(sizeHints.length >= 2, 'Datei- und Ordnermodus haben je ihren Text');
  assert.doesNotMatch(modal, /documents\.fileHint[\s\S]{0,200}documents\.folderUpload\.limitHint/, 'nicht beide Hinweise nebeneinander');
  const preview = page.slice(page.indexOf('function renderFolderUploadPreview'), page.indexOf('function canPickDirectory'));
  assert.doesNotMatch(preview, /folder-upload-preview__limit/, 'die Vorschau wiederholt den Hinweis nicht');
  const binding = page.slice(page.indexOf('function bindFolderUpload'), page.indexOf('function updateFolderUploadProgress'));
  assert.match(binding, /folderChoice\.hidden = !directorySupported/, 'ohne Ordnerwahl im Browser kein Nebenlink');
  assert.match(binding, /folderChoice\?\.addEventListener\('click', \(\) => folderInput\.click\(\)\)/);
  assert.match(binding, /setSizeHint\(panel, 'folder'/);
  assert.match(binding, /setSizeHint\(panel, 'files'\)/);
  assert.equal(typeof de.documents.folderUpload.chooseFolder, 'string');
  assert.match(de.documents.folderUpload.chooseFolder, /^oder /);
});

// --------------------------------------------------------
// Critique 2026-09-25, Entscheidung 3 - Ablauf mobil
// --------------------------------------------------------

const expiry = await import('../public/shared/document-expiry.js').catch(() => null);

test('Zeile und Viewer lesen den Ablauf aus EINER Regel (als Programm)', () => {
  assert.ok(expiry, 'public/shared/document-expiry.js fehlt');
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

test('der Viewer nennt das Ablaufdatum in seiner Meta-Zeile', () => {
  const viewer = page.slice(page.indexOf('<div class="document-viewer__meta">'), page.indexOf('<span class="document-viewer__actions">'));
  assert.match(viewer, /\$\{expiryViewerHtml\(doc\)\}/);
  const fn = page.slice(page.indexOf('function expiryViewerHtml('), page.indexOf('function storageBadgeHtml'));
  assert.match(fn, /expiryViewerSpec\(expiryStatusOf\(doc\)\)/);
  // Das Datum ist ein Tagesschluessel: dateText() liest ihn als Schluessel,
  // ein Umweg ueber new Date()/toISOString() kippte je nach Zone auf den Vortag.
  assert.match(fn, /dateText\(spec\.dateKey\)/);
  assert.doesNotMatch(fn, /new Date|toISOString/);
  assert.match(fn, /esc\(/);
});

// --------------------------------------------------------
// Critique 2026-09-25, Entscheidung 2 - Vorschaubilder lokaler Dokumente
// --------------------------------------------------------

const thumbs = await import('../public/utils/document-thumbs.js').catch(() => null);
const thumbsSrc = (() => {
  try { return read('../public/utils/document-thumbs.js'); } catch { return ''; }
})();

const MB = 1024 * 1024;
const localDoc = (over = {}) => ({
  id: 1, updated_at: '2026-09-25 10:00:00', storage_backend: 'local',
  mime_type: 'application/pdf', file_size: 120000, ...over,
});

test('eine Vorschau bekommen nur lokale Bilder und PDFs bis 10 MB (als Programm)', () => {
  assert.ok(thumbs, 'public/utils/document-thumbs.js fehlt');
  const kind = thumbs.documentThumbKind;
  assert.equal(kind(localDoc()), 'pdf');
  for (const mime of ['image/jpeg', 'image/png', 'image/webp', 'IMAGE/JPEG; charset=binary']) {
    assert.equal(kind(localDoc({ mime_type: mime })), 'image', mime);
  }
  // Andere Typen: nichts zu zeigen, und kein Abruf.
  for (const mime of ['text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/svg+xml', '', null]) {
    assert.equal(kind(localDoc({ mime_type: mime })), null, String(mime));
  }
  // Nur lokal: Paperless hat seinen eigenen Thumbnail-Pfad, WebDAV/Drive
  // kaemen ueber das Netz eines Dritten.
  for (const backend of ['dms', 'webdav', 'google_drive']) {
    assert.equal(kind(localDoc({ storage_backend: backend })), null, backend);
  }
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
  assert.ok(thumbs, 'public/utils/document-thumbs.js fehlt');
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

test('der Vorschau-Speicher lebt nur im Seitenspeicher', () => {
  // Arztbriefe und Ausweise: eine Kopie in IndexedDB, localStorage oder der
  // Cache-API laege unverschluesselt auf dem Geraet und ueberlebte die Abmeldung.
  assert.ok(thumbsSrc, 'public/utils/document-thumbs.js fehlt');
  const code = thumbsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const store of [/\blocalStorage\b/, /\bsessionStorage\b/, /\bindexedDB\b/, /\bcaches\s*\./, /\bCacheStorage\b/, /navigator\.storage/]) {
    assert.doesNotMatch(code, store, `document-thumbs.js benutzt ${store}`);
  }
  assert.match(code, /cache:\s*'no-store'/);
  assert.match(code, /new Map\(\)/, 'der Speicher ist eine Map');
  // Die Seite reicht den Speicher an nichts Persistentes weiter.
  const wiring = page.slice(page.indexOf('function wireLocalThumbs('), page.indexOf('function showLocalThumb('));
  assert.ok(wiring.length > 0, 'wireLocalThumbs fehlt');
  assert.doesNotMatch(wiring, /localStorage|sessionStorage|indexedDB|caches\./);
});

test('beim Verlassen der Seite faellt der Vorschau-Speicher (als Programm)', async () => {
  assert.ok(thumbs, 'public/utils/document-thumbs.js fehlt');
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
  assert.ok(thumbs, 'public/utils/document-thumbs.js fehlt');
  const pdfError = (name) => Object.assign(new Error(name), { name });
  const behaviours = {
    1: () => { throw pdfError('PasswordException'); },
    2: () => { throw pdfError('InvalidPDFException'); },
    3: () => { throw new TypeError('renderer is broken'); },
  };
  let fetches = 0;
  const store = thumbs.createDocumentThumbs({
    signal: new AbortController().signal,
    fetchImpl: async (url) => {
      fetches += 1;
      if (url.includes('/7/')) return { ok: false, status: 415 };
      if (url.includes('/8/')) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, blob: async () => ({ size: url.includes('/9/') ? 11 * MB : 10, arrayBuffer: async () => new ArrayBuffer(8) }) };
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

const roving = await import('../public/utils/roving-toolbar.js').catch(() => null);
const topRules = (source) => [...eachRule(source)].filter((rule) => rule.at.length === 0);
const fnBody = (name, next) => page.slice(page.indexOf(`function ${name}(`), page.indexOf(`function ${next}(`));
const LOCALES = readdirSync(resolve(HERE, '../public/locales')).filter((f) => f.endsWith('.json'));

test('Kategorie und Ordner sagen, wofuer sie stehen - im Dialog und im Filter', () => {
  // Zwei Ordnungsachsen nebeneinander ("Versicherung" und "Versicherungen"),
  // und nirgends stand, wann welche gilt (Critique H10). Option A: beide
  // bleiben, die Rolle steht dabei - Art des Dokuments gegen Ablageort.
  // Seit R24 (G4-Dokumente-P3-2) stehen die Saetze hinter "Mehr dazu" (hintFoldHtml)
  // statt unter jedem Feld.
  const modal = fnBody('openDocumentModal', 'bindDropzone');
  assert.match(modal, /<select class="input" id="document-category">/);
  assert.match(modal, /<select class="input" id="document-folder">/);
  assert.match(modal, /hintFoldHtml\(\{\s*className: 'document-form__help',\s*moreHtml: \[isEdit \? '' : t\('documents\.nameHint'\), t\('documents\.categoryHint'\), t\('documents\.folderHint'\)\]/);
  assert.doesNotMatch(modal, /id="document-(?:name|category|folder)-hint"/, 'kein Satz mehr unter jedem Feld');
  assert.match(modal, /initialFocus: isEdit \? 'edit' : 'none'/, 'Hochladen holt keine Tastatur fuer den Namen');
  assert.match(page, /id="documents-category" role="group" aria-label="\$\{t\('documents\.categoryFilterLabel'\)\}"/);
  assert.match(page, /<aside class="documents-folder-browser" aria-label="\$\{t\('documents\.folderFilterLabel'\)\}">/);
  assert.match(de.documents.categoryHint, /Art/);
  assert.match(de.documents.folderHint, /Ablageort/);
  assert.match(de.documents.categoryFilterLabel, /Art des Dokuments/);
  assert.match(de.documents.folderFilterLabel, /Ablageort/);
});

test('der Hinweis im Betrachter hat ein Lesemass', () => {
  // Gemessen 153 Zeichen auf 926px (Critique, Detektor line-length).
  const note = topRules(css).find((rule) => rule.selector === '.document-viewer__note');
  // Die volle Basis bricht den Hinweis in seine eigene Zeile; ein max-width
  // kappte sie mit, und er rueckte neben die Aktionen. Das Mass kommt deshalb
  // ueber die Polsterung jenseits von N ch.
  assert.match(note.body, /flex-basis:\s*100%/);
  assert.doesNotMatch(note.body, /max-width/);
  const m = note.body.match(/padding-inline-end:\s*max\(0px,\s*calc\(100% - (\d+)ch\)\)/);
  assert.ok(m, 'Lesemass in ch ueber padding-inline-end');
  assert.ok(Number(m[1]) <= 60);
  assert.match(note.body, /box-sizing:\s*border-box/);
});

test('Ordner gleich Kategorie steht einmal da - Regel und Betrachter (als Programm)', () => {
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
  const viewer = page.slice(page.indexOf('<div class="document-viewer__meta">'), page.indexOf('<span class="document-viewer__actions">'));
  assert.match(viewer, /doc\.folder_name && !folderRepeatsCategory\(doc\.folder_name, categoryLabel\)/);
});

test('die rovende Symbolleiste: ein Einstieg, Pfeile laufen nur ueber sichtbare Knoepfe (als Programm)', () => {
  // Sam: 3 Tab-Stopps je Dokument, 27 bei neun Dokumenten. Die Aktionsleiste
  // ist eine Symbolleiste mit rovingem tabindex (APG toolbar); dass die
  // Dokumentzeile sie traegt, misst test:documents-list.
  assert.ok(roving, 'public/utils/roving-toolbar.js fehlt');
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

test('der Betrachter schiebt ein zu hohes PDF nicht nach oben ueber die Meta-Zeile', () => {
  // Gemessen 375x812 (Gesamtpruefung 2026-09-25): der Rumpf ist flex:1 und zentriert,
  // der iframe fest 65vh. Wird der Rumpf kuerzer als 65vh (Ablaufzeile + Teilen-Hinweis
  // machen die Meta-Zeile hoch), laeuft der iframe zentriert nach BEIDEN Seiten ueber
  // und deckt den Hinweis ab (iframe-Oberkante 340px, Hinweis bis 392px). `safe center`
  // laesst den Ueberlauf nur nach unten zu, der Modal-Rumpf scrollt dann.
  const body = topRules(css).find((rule) => rule.selector === '.document-viewer__body');
  assert.ok(body, '.document-viewer__body fehlt');
  const values = [...body.body.matchAll(/align-items:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.equal(values.at(-1), 'safe center', 'die letzte align-items-Deklaration ist safe center');
  assert.ok(values.includes('center'), 'davor steht center als Rueckfall fuer Browser ohne safe');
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

test('der Ordner-Kebab nennt seinen Ordner - in jeder Sprache', () => {
  for (const file of LOCALES) {
    const docs = localeData(file).documents;
    assert.match(docs.folderActionsFor ?? '', /\{\{name\}\}/, `${file}: documents.folderActionsFor mit {{name}}`);
    assert.equal(docs.folderActions, undefined, `${file}: der namenlose Schluessel ist weg`);
  }
});

test('die Sprungmarke wird beim Tabben sichtbar und ist in jeder Sprache benannt', () => {
  assert.match(read('../public/styles/layout.css'), /\.sr-only:focus-visible\s*\{/);
  for (const file of LOCALES) assert.ok(localeData(file).documents.skipToDocuments?.trim(), `${file}: documents.skipToDocuments`);
});

test('der Teilen-Hinweis nennt die Ursache, die zutrifft - HTTPS nur, wenn es an der Verbindung liegt', () => {
  const viewer = fnBody('openDocumentViewer', 'renderViewerContent');
  assert.match(page, /const SHARE_NOTE_KEYS = \{\s*type: 'documents\.shareUnsupportedType',\s*insecure: 'documents\.shareInsecure',\s*browser: 'documents\.shareBrowserUnsupported',\s*\};/);
  assert.match(viewer, /t\(SHARE_NOTE_KEYS\[shareSupport\]\)/);
  for (const file of LOCALES) {
    const docs = localeData(file).documents;
    assert.match(docs.shareInsecure ?? '', /HTTPS/, `${file}: shareInsecure nennt die Verbindung`);
    assert.ok(docs.shareBrowserUnsupported?.trim(), `${file}: shareBrowserUnsupported fehlt`);
    assert.doesNotMatch(docs.shareBrowserUnsupported, /HTTPS|HTTP/, `${file}: der Browser-Fall schickt niemanden zu HTTPS`);
    assert.equal(docs.shareUnavailable, undefined, `${file}: der Sammel-Schluessel ist weg`);
  }
});

test('der Betrachter bietet Bearbeiten an, schliesst sich dafuer und gibt den Ausloeser weiter', () => {
  // Re-Critique (Alex): im Betrachter sah man den Fehler im Titel, musste aber
  // schliessen, die Zeile wiederfinden und ueber den Kebab gehen.
  const viewer = fnBody('openDocumentViewer', 'renderViewerContent');
  const actions = viewer.slice(viewer.indexOf('<span class="document-viewer__actions">'), viewer.indexOf('document-viewer__note'));
  // Die geteilte Zeilenaktion (Runde 5): Name mit Objekt, "<Dokument> bearbeiten".
  // Seit #1265 fragt der Stift das DOKUMENT (Modulrecht UND Besitzregel), nicht
  // nur das Modul; das Verhalten faehrt test-inventory-documents-readonly-ui.js.
  // Seit R24 (G4-Dokumente-P3-3) mit Wort; der Name nennt das Dokument.
  assert.match(actions, /\$\{mayManage\(doc\) \? `\s*<button type="button" class="btn btn--secondary btn--sm document-viewer__action" data-action="edit-document"\s+aria-label="\$\{esc\(t\('common\.editNamed', \{ name: doc\.name \}\)\)\}">\s*<i data-lucide="pencil" class="icon-md" aria-hidden="true"><\/i><span>\$\{t\('common\.edit'\)\}<\/span>/);
  assert.match(actions, /<a class="btn btn--primary btn--sm document-viewer__action" href="\$\{downloadUrl\}" download data-viewer-download>\s*<i data-lucide="download"[^>]*><\/i><span>\$\{t\('documents\.downloadAction'\)\}<\/span>/, 'Herunterladen mit Wort, der eine Primaerknopf');
  // Der Ausloeser des Betrachters wird VOR dem Oeffnen gemerkt; beim Wechsel
  // bekommt er den Fokus zurueck, damit der Bearbeiten-Dialog ihn als seinen
  // Ausloeser merkt (modal.js merkt document.activeElement). Mobil schliesst
  // der Betrachter animiert, und der Fokus stuende sonst auf einem Knopf, der
  // gleich aus dem DOM faellt. Nach einem Blaetterschritt ist es der Ausloeser
  // in der Liste, den der vorige Betrachter weiterreicht (Codex zu #2142; das
  // Verhalten faehrt test-documents-viewer-focus.js).
  assert.match(viewer.slice(0, viewer.indexOf('openSharedModal({')), /const trigger = document\.activeElement;\s*const opener = listOpener \?\? trigger;/);
  const edit = viewer.slice(viewer.indexOf("querySelector('[data-action=\"edit-document\"]')"));
  assert.match(edit, /if \(opener\?\.isConnected && opener !== document\.body\) opener\.focus\(\);\s*openDocumentModal\(doc\);/);
  assert.doesNotMatch(edit.slice(0, edit.indexOf('openDocumentModal(doc)')), /closeModal\(/, 'kein eigenes Schliessen: openModal ersetzt den Betrachter, EIN History-Marker');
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
  assert.equal(typeof facets?.folderRowLead, 'function', 'folderRowLead fehlt in utils/document-facets.js');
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

test('der Chip-Zaehler mischt aus der Tinte, nicht aus einer Zahl', () => {
  // Der Ordnerzaehler lag auf --color-surface-2, in Dark dunkler als die Buehne
  // ("schwarze Loecher"), waehrend die Chip-Zaehler currentColor mischen: zwei
  // Rezepte fuer dieselbe Sache (Re-Critique 2026-09-25).
  const bg = (source, selector) => {
    const rule = [...eachRule(source)].find((r) => r.at.length === 0 && r.selector === selector);
    assert.ok(rule, `${selector} fehlt`);
    return (/(?:^|;)\s*background:\s*([^;]+);/.exec(rule.body) || [])[1]?.trim();
  };
  const recipe = 'color-mix(in srgb, currentColor var(--tint-state), transparent)';
  assert.equal(bg(chipCss, '.filter-chip__count'), recipe, 'der Chip-Zaehler nennt die Stufe, nicht die Zahl');
});

test('der Dokument-Dialog fuehrt das Ablaufdatum offen und hat ein Abbrechen im Fuss', () => {
  // Re-Critique 2026-09-25: das Datum, das Erinnerung und Fristen-Filter
  // treibt, lag hinter "Weitere Einstellungen", und der Fuss hatte nur den
  // Primaerknopf - anders als die Dialoge von Inventar und Haushaltshilfe.
  const modal = page.slice(page.indexOf('function openDocumentModal('), page.indexOf('    onClose() {\n      requestFolderUploadCancel'));
  const advanced = modal.slice(modal.indexOf('const advancedFieldsHtml = `'), modal.indexOf('`;', modal.indexOf('const advancedFieldsHtml = `')));
  assert.doesNotMatch(advanced, /document-expires-at|document-expiry-reminder-days/, 'Ablauf gehoert nicht ins Akkordeon');
  assert.match(modal, /\$\{expiryFieldsHtml\}\s*\$\{advancedSection\(/, 'das Ablaufdatum steht vor dem Akkordeon');
  // Das zweite Raster haelt die Zeilenluft des ersten (12px), statt an dessen Hinweis zu stossen.
  const expiryGrid = [...eachRule(css)].find((r) => r.at.length === 0 && r.selector === '.document-expiry-grid');
  assert.ok(expiryGrid && /margin-top:\s*var\(--space-3\)/.test(expiryGrid.body), '.document-expiry-grid braucht den Rasterabstand');
  assert.match(modal, /class="modal-grid modal-grid--2 document-expiry-grid"/);
  assert.doesNotMatch(modal, /const advancedOpen = [^;]*expires_at/, 'das Datum oeffnet das Akkordeon nicht mehr');
  // Die Erinnerungstage erscheinen erst mit einem Datum - ohne Datum gibt es nichts zu erinnern.
  assert.match(modal, /id="document-expiry-reminder" \$\{doc\?\.expires_at \? '' : 'hidden'\}/);
  assert.match(page, /reminderGroup\.hidden = !expiresInput\.value/);
  assert.match(page, /expiry_reminder_days: expiresAt && form\.querySelector\('#document-expiry-reminder-days'\)\.value !== ''/);
  // Der Fuss: Abbrechen ueber den Schliessweg des Modals, dann der Primaerknopf.
  assert.match(modal, /<button type="button" class="btn btn--secondary" data-action="close-modal">\$\{t\('common\.cancel'\)\}<\/button>\s*<button type="submit" class="btn btn--primary" id="document-submit">/);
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

// Re-Critique 2026-09-27 (R11 H4, A6 P2-7): im Ordner-Rail stand „Gesund-heit"
// und „Versiche-rungen", auch bei 1440px - dem Namen blieben 73px. Die Regel:
// ein mitgelieferter Ordnername steht bei voller Leistenbreite auf EINER Zeile.
// Die Rechnung liest jede Laenge aus documents.css, list-row.css und
// tokens.css; nur die Wortbreite ist gemessen (de, 15px/600, Pane 2026-09-27:
// „Versicherungen" 113px, der laengste Name der deutschen Vorlage).
// Re-Critique 2026-09-28 (A6 P2-5, R14 P8): das Ablaufdatum war eines von fuenf
// nativen Datumsfeldern der App - im Dokument-Dialog direkt neben Feldern, die
// den eigenen Picker (`yuvomi-datepicker`) tragen. Ein Datum, ein Baustein.
test('das Ablaufdatum nutzt den Kanon-Datepicker statt eines nativen Datumsfelds', () => {
  assert.doesNotMatch(page, /<input[^>]*type="date"/, 'kein natives Datumsfeld im Dokumente-Modul');
  const picker = /<yuvomi-datepicker\b[^>]*\bid="document-expires-at"[^>]*>/.exec(page)?.[0] ?? '';
  assert.ok(picker, 'das Ablaufdatum ist ein yuvomi-datepicker');
  assert.match(picker, /\btype="date"/);
  assert.match(picker, /\blabel="\$\{esc\(t\('documents\.expiresAtLabel'\)\)\}"/, 'der Picker benennt sein inneres Feld selbst');
  // Beide Leser bleiben: das Einblenden der Erinnerungstage haengt am
  // input-Ereignis, das Speichern liest `.value` (ISO-Schluessel).
  assert.match(page, /expiresInput\.addEventListener\('input', \(\) => \{ reminderGroup\.hidden = !expiresInput\.value; \}\)/);
  assert.match(page, /form\.querySelector\('#document-expires-at'\)\.value \|\| null/);
});

// ── R17 Schritt 5 (Critique 2026-10-07, A6 P2): der Betrachter am Telefon ────
// Gemessen 390x844: Blatt 366x743 mit Rand, Dokument 332x460 (54 % der Hoehe),
// davor 172px Meta samt Dauerhinweis. Jetzt vollflaechig (Dokument 390x694),
// der Meta-Block ist eine Zeile, die aufklappt.
test('der Betrachter ist schmal vollflaechig, und der Meta-Block klappt hinter der Kategorie auf', () => {
  const rules = [...eachRule(css)].map((r) => ({ ...r, selector: r.selector.trim() }));
  const at = (r, re) => r.at.some((a) => re.test(a));
  const sheet = rules.find((r) => r.selector === '.modal-panel:has(.document-viewer)');
  assert.ok(sheet && at(sheet, /max-width:\s*767px/), 'vollflaechig nur dort, wo Dialoge Blaetter sind (unter 768px)');
  assert.match(sheet.body, /height:\s*100%/);
  assert.match(sheet.body, /max-height:\s*none/, 'die 88-%-Kappung des Blatts gilt hier nicht');
  assert.match(sheet.body, /border-radius:\s*0/);
  const overlay = rules.find((r) => r.selector === '.modal-overlay:has(.document-viewer)');
  assert.ok(overlay && at(overlay, /max-width:\s*767px/) && /padding:\s*0/.test(overlay.body), 'kein Rand um das Blatt');
  const head = rules.find((r) => r.selector === '.modal-panel:has(.document-viewer) > .modal-panel__header');
  assert.match(head?.body ?? '', /env\(safe-area-inset-top\)/, 'der Kopf weicht der Statusleiste');
  const pdf = rules.find((r) => r.selector === '.document-viewer__pdf' && at(r, /max-width:\s*767px/));
  assert.match(pdf?.body ?? '', /align-self:\s*stretch/, 'der PDF-Rahmen fuellt den Rest statt fester 65vh');

  // Der Knopf: ausserhalb der schmalen Breite unsichtbar.
  const base = rules.find((r) => r.at.length === 0 && r.selector.split(',').map((s) => s.trim()).includes('.document-viewer__info-toggle'));
  assert.match(base?.body ?? '', /display:\s*none/, 'ab 640px gibt es den Knopf nicht');
  const shown = rules.find((r) => r.selector === '.document-viewer__info-toggle' && at(r, /max-width:\s*639px/));
  assert.match(shown?.body ?? '', /display:\s*inline-flex/);
  assert.match(shown.body, /min-height:\s*var\(--target-base\)/, 'ein volles Ziel');
  const hidden = rules.find((r) => at(r, /max-width:\s*639px/) && /:not\(\.document-viewer--info-open\)/.test(r.selector));
  assert.ok(hidden && /display:\s*none/.test(hidden.body), 'eingeklappt blendet der Meta-Block aus');
  assert.match(hidden.selector, /\.document-viewer__note/, 'samt Teilen-Hinweis');
  assert.match(hidden.selector, /\.document-viewer__details/, 'und Lesezeilen');
  assert.match(hidden.selector, /> span:not\(\.document-viewer__actions\):not\(\.document-viewer__pager\):not\(\.document-viewer__more\):not\(\.doc-badge\)/,
    'die Aktionen (schmal: ihr Mehr-Menue, S10-F4), das Vor/Zurueck-Paar (R22) und ein Ablauf in Warnfarbe bleiben stehen');
  // Die Regeln stehen NACH den Grundregeln des Betrachters (gleiche Spezifitaet).
  assert.ok(css.lastIndexOf('.document-viewer__pdf {') > css.indexOf('height: 65vh'), 'die schmale Regel folgt der Grundregel');

  const viewer = fnBody('openDocumentViewer', 'renderViewerContent');
  assert.match(viewer, /<button type="button" class="btn btn--ghost btn--sm document-viewer__info-toggle"\s+aria-expanded="false" aria-controls="document-viewer-root"\s+aria-label="\$\{t\('common\.showDetails'\)\}"/,
    'der Knopf ist ein Aufklapper mit Namen');
  assert.match(viewer, /<div class="document-viewer" id="document-viewer-root">/);
  assert.match(viewer, /infoToggle\.setAttribute\('aria-expanded', String\(open\)\)/);
  assert.match(viewer, /classList\.toggle\('document-viewer--info-open', open\)/);
  // Der Hinweis bleibt im Markup: SPEC.md (D#1014) sagt ihn zu.
  assert.match(viewer, /class="document-viewer__note"/);
});

// --------------------------------------------------------
// R18 (2026-10-07): Betrachter ohne fremde Werkzeugleiste, Luft unter der Filterleiste

test('R18: der PDF-Betrachter am Desktop blendet die Leiste des Browsers aus, der neue Tab behaelt sie', () => {
  // R19: die ganze Seite statt der Breite (FitH zeigte am Desktop ~44 % der Seite).
  assert.match(page, /const PDF_EMBED_FRAGMENT = '#toolbar=0&navpanes=0&view=Fit&zoom=page-fit';/);
  const viewer = page.slice(page.indexOf('function renderViewerContent('), page.indexOf('function renderViewerContent(') + 2200);
  assert.match(viewer, /<iframe class="document-viewer__pdf" src="\$\{previewUrl\}\$\{PDF_EMBED_FRAGMENT\}"/,
    'das Fragment haengt an der Adresse des eingebetteten Betrachters');
  // "In neuem Tab oeffnen" traegt die nackte Adresse - dort bleiben Zoom und Druck des Browsers.
  assert.match(page, /<a class="btn btn--secondary btn--sm document-viewer__action" href="\$\{esc\(previewUrl\)\}" target="_blank"/);
  assert.equal((page.match(/PDF_EMBED_FRAGMENT/g) ?? []).length, 2, 'das Fragment steht nur am iframe, an keinem Link');
});

// Critique 2026-10-16 (P2 mobil): der Ordner-Umschalter stand unter 1024px als
// eigene 48px-Zeile zwischen Filterzeile und Liste (erstes Dokument y=216). Er
// ist jetzt der erste Chip der Chip-Spur; zugeklappt belegt die Ordnerauswahl
// keine Zeile (erstes Dokument y=152 bei 390x844).
// R21 S9b (Critique a4, D7): am Telefon standen drei Filterachsen in EINER
// Zeile - Status-Segment, Ordner-Chip und sechs Kategorie-Chips -, und bei
// 390px war keine Kategorie ganz im Bild (Spur 775px ueber). D7: beide
// Ordnungen bleiben, nur die Zeile ordnet sich. Unter 768px stehen die
// Kategorien als zweite Gruppe in der Auswahl, die der Ordner-Chip aufklappt;
// die Chips weichen dort, der Chip nennt die gewaehlte Kategorie.
/* Codex-Review zu #2142: unter 768px blieben die Zaehler der Kategorie-Gruppe
 * beim Suchen auf dem alten Stand. Suche und clearSearch() zeichnen die
 * Facetten ueber renderFacets() (die Verdrahtung halten die Proben weiter
 * oben), und das kannte die Gruppe nicht - nur renderAll() rief sie. EIN Leser
 * fuer beide Seiten: jede Facette, die renderAll() zeichnet, zeichnet auch
 * renderFacets(); eine morgen ergaenzte Facette faellt hier ebenso auf.
 */
// #1705: die Person, um die es geht.
test('#1705: der Dialog fragt nach der Person vor dem Ablaufdatum, eine oder niemand', () => {
  const form = page.slice(page.indexOf('function openDocumentModal('), page.indexOf('function bindDropzone('));
  assert.ok(form.indexOf('${subjectPickerHtml(doc)}') > -1, 'das Feld steht im Hauptbereich');
  assert.ok(form.indexOf('${subjectPickerHtml(doc)}') < form.indexOf('${expiryFieldsHtml}'), 'direkt vor dem Ablaufdatum');
  assert.ok(form.indexOf('${subjectPickerHtml(doc)}') < form.indexOf('${advancedSection('), 'nicht hinter "Mehr Details"');
  assert.match(form, /bindUserMultiSelect\(panel, SUBJECT_INPUT, \{ single: true \}\)/);
  assert.match(page, /subject_user_id: getSelectedUserIds\(form, SUBJECT_INPUT\)\[0\] \?\? null/);
});

test('#1705: die Auswahl kommt aus der Mitgliederliste, eine gespeicherte Person bleibt darin', () => {
  const fn = page.slice(page.indexOf('function subjectPickerHtml('), page.indexOf('function syncSubjectAccess('));
  assert.match(fn, /withChosenPeople\(state\.members, person \? \[person\] : \[\]\)/);
  assert.match(fn, /isSoloHousehold\(\)/, 'im Solo-Haushalt verborgen wie "Wer kocht"');
});

test('#1705: der Hinweis folgt Sichtbarkeit, Freigabe und Person, nicht nur dem Oeffnen des Dialogs', () => {
  const form = page.slice(page.indexOf('function openDocumentModal('), page.indexOf('function bindDropzone('));
  assert.match(form, /form\.addEventListener\('change', \(\) => syncSubjectAccess\(panel, doc\)\)/);
  const fn = page.slice(page.indexOf('function syncSubjectAccess('), page.indexOf('function documentVisibilityFieldHtml('));
  assert.match(fn, /visibility === 'family'/);
  assert.match(fn, /doc\?\.created_by \?\? state\.currentUserId/);
  assert.match(fn, /t\('documents\.subjectNoAccess'/);
});

// Re-Critique 2026-10-17 (A4 P2-3, P3): im Raster klemmte die leere Suche in
// einer Zelle (203px von 860 bei 1440), und ein zweizeiliger Titel liess die
// Karten einer Reihe in Stufen enden (394/414px).
/* "DATEI HIER ABLEGEN" AUF DEM TELEFON (Critique R21, a4). Jede Ablage sagte
 * auch auf Touch "ablegen" - dort gibt es nichts abzulegen, man tippt. Jede
 * Ablage traegt jetzt ihren Satz fuer den Zeiger UND seinen Zwilling fuer den
 * Finger; welcher steht, entscheidet `hover: none` (reset.css). */
test('jede Ablage sagt auf Touch "tippen" statt "ablegen" - zwei Fassungen, eine Medienabfrage (Critique R21)', () => {
  const sites = [
    ['../public/pages/documents/dialogs/document.ts', 'documents.dropzoneTitle'],
    ['../public/pages/calendar/event-form.ts', 'documents.dropzoneTitle'],
    ['../public/settings/pages/admin-backup.js', 'settings.backupDropzoneTitle'],
    ['../public/settings/pages/modules-install.js', 'settings.installModuleDropzoneTitle'],
  ];
  for (const [file, key] of sites) {
    const src = read(file);
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(src, new RegExp(`<span class="u-pointer-only">\\$\\{(?:esc\\()?t\\('${esc}'\\)\\)?\\}</span><span class="u-touch-only">\\$\\{(?:esc\\()?t\\('${esc}Touch'\\)\\)?\\}</span>`),
      `${file}: ${key} ohne Touch-Zwilling`);
  }
  const reset = read('../public/styles/reset.css');
  const rules = [...eachRule(reset)];
  const base = rules.find((r) => r.selector.trim() === '.u-touch-only' && r.at.length === 0);
  assert.match(base?.body ?? '', /display:\s*none/, 'der Touch-Satz ist am Zeiger weg');
  const touch = rules.filter((r) => r.at.some((a) => /\(hover:\s*none\)/.test(a)));
  assert.match(touch.find((r) => r.selector.trim() === '.u-pointer-only')?.body ?? '', /display:\s*none/, 'der Zeiger-Satz ist am Finger weg');
  assert.match(touch.find((r) => r.selector.trim() === '.u-touch-only')?.body ?? '', /display:\s*inline/, 'und der Touch-Satz steht da');
  const de = JSON.parse(read('../public/locales/de.json'));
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

test('R21 S8: der Betrachter zeigt sofort das Poster der Kachel und ein Ladezeichen, nie eine leere Buehne', () => {
  const content = fnBody('renderViewerContent', 'renderViewerFallback');
  const image = content.slice(content.indexOf("if (kind === 'image')"), content.indexOf("if (kind === 'text')"));
  assert.match(image, /const poster = viewerPoster\(doc\);/, 'das Bild nimmt das Poster der Kachel');
  assert.match(image, /class="document-viewer__stage" data-stage-loading/);
  assert.match(image, /class="document-viewer__image document-viewer__poster" src="\$\{esc\(poster\)\}" alt="" aria-hidden="true"/,
    'das Poster traegt die Masse des Bildes (dieselbe Klasse) und schweigt fuer den Screenreader');
  assert.match(image, /\$\{viewerStageStatusHtml\(\)\}/);
  assert.doesNotMatch(image, /loading="lazy"/);
  // Das Poster kommt aus dem Seitenspeicher der Kacheln, nie aus einem Abruf.
  const poster = fnBody('viewerPoster', 'viewerStageStatusHtml');
  assert.match(poster, /_thumbs\?\.peek\(doc\)/);
  assert.match(poster, /startsWith\('data:image\/'\)/, 'nur ein gerastertes Bild (data:-URL) ist ein Poster');
  // Das PDF am Telefon zeigt seine erste Seite, bis pdf.js sie gezeichnet hat.
  const pdf = content.slice(content.indexOf('const pdfPoster = viewerPoster(doc);'), content.indexOf("if (kind === 'image')"));
  assert.match(pdf, /document-viewer__poster document-viewer__poster--page/);
  const pages = page.slice(page.indexOf('function renderPdfPages('));
  assert.match(pages, /const poster = content\.querySelector\('\.document-viewer__poster--page'\);/);
  assert.match(pages, /if \(n === 1 && poster\) wrap\.appendChild\(poster\);/, 'das Poster zieht in den Platz der ersten Seite');
  // Die Buehne ist eine Zelle: Poster, Bild und Ladezeichen liegen uebereinander.
  const rules = [...eachRule(css)];
  const cell = rules.find((r) => r.selector.trim() === '.document-viewer__stage > *');
  assert.match(cell?.body ?? '', /grid-area:\s*1 \/ 1/);
  const hide = rules.find((r) => r.selector.includes('.document-viewer__stage[data-stage-loading] > .document-viewer__image:not(.document-viewer__poster)'));
  assert.match(hide?.body ?? '', /opacity:\s*0/, 'das noch leere Bild deckte das Poster zu');
  assert.ok(hide.selector.includes('.document-viewer__stage:not([data-stage-loading]) > .document-viewer__poster'),
    'nach dem Laden tritt das Poster zurueck (ein Bild mit Transparenz liesse es sonst durchscheinen)');
  const status = rules.find((r) => r.selector.trim() === '.document-viewer__stage:not([data-stage-loading]) > .document-viewer__stage-status');
  assert.match(status?.body ?? '', /display:\s*none/);
});

// Critique R22 (D11, a4): Desktop-Standard ist die Liste, mobil traegt die Zeile
// Datum und Groesse, und der FAB zeigt "+" wie jeder Anlegen-Knopf.
// R23 S10 (Critique G4 P3): eine zu grosse Datei meldet sich bei der Wahl,
// nicht erst beim Absenden.
test('R23: die Ablage prueft die Groesse gleich bei der Wahl', () => {
  const fn = page.slice(page.indexOf('function bindDropzone('), page.indexOf('function reportDropzoneError('));
  assert.match(fn, /const tooBig = files\.find\(\(file\) => file\.size > maxSize\);/);
  assert.match(fn, /setTimeout\(\(\) => reportDropzoneError\(form, t\('documents\.fileTooLargeNamed', \{ name: tooBig\.name \}\)\), 0\)/);
});

// R24 S10-F4 (Ulas 28.10.): schmal stehen die Handlungen des Betrachters im
// Mehr-Menue, der Kopf ist EINE Zeile (Kategorie, Blaettern, Menue). Gemessen
// 390px: Vorschau ab y206 -> y150. Die Eintraege loesen die Knoepfe der
// breiten Leiste aus (ein Weg je Handlung, Teilen bleibt im Tipp).
test('R24 S10-F4: schmal ein Mehr-Menue statt einer zweiten Knopfzeile, breit bleibt die Leiste', () => {
  const viewer = fnBody('openDocumentViewer', 'renderViewerContent');
  assert.match(viewer, /<span class="document-viewer__more">\$\{popoverMenuHtml\(\{\s*id: 'document-viewer-more-menu'/, 'ein Menue am Ende der Meta-Zeile');
  for (const action of ['viewer-open-tab', 'viewer-edit', 'viewer-share', 'viewer-download']) {
    assert.match(viewer, new RegExp(`action: '${action}'`), `${action} steht im Menue`);
  }
  assert.match(viewer, /bindViewerMenu\(panel\)/, 'der Betrachter bindet das Menue');
  const menu = fnBody('bindViewerMenu', 'openDocumentViewer');
  assert.match(menu, /'viewer-download': '\[data-viewer-download\]'/, 'der Eintrag loest den Knopf der Leiste aus');
  assert.match(menu, /target\.click\(\);/, 'synchron im Tipp (Teilen, Herunterladen)');
  const css = readFileSync(new URL('../public/styles/documents.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const narrow = (r) => r.at.some((a) => /max-width:\s*639px/.test(a));
  assert.match(rules.find((r) => !r.at.length && r.selector.trim() === '.document-viewer__meta > .document-viewer__more')?.body ?? '', /display:\s*none/, 'breit kein Menue');
  assert.match(rules.find((r) => narrow(r) && r.selector.trim() === '.document-viewer__meta > .document-viewer__more')?.body ?? '', /display:\s*inline-flex/, 'schmal das Menue');
  assert.match(rules.find((r) => narrow(r) && r.selector.trim() === '.document-viewer__meta > .document-viewer__actions')?.body ?? '', /display:\s*none/, 'schmal keine zweite Knopfzeile');
});
