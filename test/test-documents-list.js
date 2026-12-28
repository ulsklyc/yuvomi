/**
 * Tests: die Liste der Dokumente als Programm - Leerzustaende, Facetten,
 *        Filterzeile, Ordnerleiste, Kopf-Menue, Zeile und Karte, Auswahl.
 * Module: public/pages/documents/ (render() und seine Teile),
 *         public/styles/documents.css (ueber die Kaskade am gezeichneten Baum)
 *
 * Die Faelle zeichnen die echte Seite (test/documents-harness.js) und messen,
 * was dort steht und was ein Tipp ausloest; was ein Stylesheet zusagt, rechnet
 * test/css-cascade.js am gezeichneten Element aus. Bis Dokumente PR 3 hielt
 * test-documents-ux.js dieselben Zusagen als Schreibweise des Quelltexts.
 *
 * Ausfuehren: npm run test:documents-list
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withDocuments, documentRow, looseRejections, settle } from './documents-harness.js';
import { sheet, stylesheet, token, parseHtml, hasState, px, DESKTOP, PHONE } from './css-cascade.js';

const css = sheet('documents.css');
const shellCss = sheet('layout.css');
/** `:empty` rechnet die Kaskade nicht selbst; hier wie im Browser. @type {(el: FakeEl, name: string) => boolean} */
const emptyState = (el, name) => name === 'empty' && el.children.length === 0 && !String(el.textContent ?? '').trim();

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

/**
 * Der Text der Elemente, die `selector` in `root` trifft.
 * @param {FakeEl} root @param {string} selector
 */
const texts = (root, selector) => [...root.querySelectorAll(selector)].map((el) => el.textContent.replace(/\s+/g, ' ').trim());

/** @param {FakeEl} root @param {string} selector */
const ids = (root, selector) => [...root.querySelectorAll(selector)].map((el) => el.id);

const DOCS = [
  documentRow({ id: 1, name: 'Police Hausrat', original_name: 'a.pdf', category: 'insurance', folder_id: 10, folder_name: 'Versicherungen' }),
  documentRow({ id: 2, name: 'Kfz-Schein', original_name: 'b.pdf', category: 'vehicle', folder_id: 11, folder_name: 'Auto' }),
  documentRow({ id: 3, name: 'Arztbrief', original_name: 'c.pdf', description: 'Hausarzt Befund', category: 'medical', folder_id: null }),
  documentRow({ id: 4, name: 'Police Kfz', original_name: 'd.pdf', category: 'insurance', folder_id: 11, folder_name: 'Auto' }),
];
const FOLDERS = [
  { id: 10, name: 'Versicherungen', parent_id: null, created_by: 1 },
  { id: 11, name: 'Auto', parent_id: 10, created_by: 1 },
];

// ---------------------------------------------------------------------------
// Leerzustaende
// ---------------------------------------------------------------------------

test('der Leerzustand unterscheidet Erstnutzung, Suche, Filter und Archiv - je mit der Aktion, die ihn aufloest', async () => {
  // Vorher gab es EINEN Zustand: eine Suche ohne Treffer behauptete "Noch keine
  // Dokumente" und bot Hochladen an, waehrend der Ordner-Browser daneben 6 zaehlte.
  await withDocuments({ documents: [] }, ({ container }) => {
    const list = /** @type {FakeEl} */ (container.querySelector('#documents-list'));
    assert.deepEqual(texts(list, '.empty-state__title'), ['documents.emptyTitle'], 'Erstnutzung');
    assert.deepEqual(ids(list, '.empty-state__cta'), ['documents-empty-upload', 'documents-empty-folder']);
  });
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const list = /** @type {FakeEl} */ (page.container.querySelector('#documents-list'));
    await page.search('Kassenbon');
    assert.deepEqual(texts(list, '.empty-state__title'), ['common.searchNoResultsTitle'], 'die leere Suche');
    // Der Begriff steht roh, wie getippt - nicht in der Vergleichsform der Seite.
    assert.deepEqual(texts(list, '.empty-state__term-text'), ['Kassenbon']);
    assert.deepEqual(ids(list, '.empty-state__cta'), ['documents-empty-clear-search'], 'die Suche loest sich ueber das Leeren, nicht ueber Hochladen');
    await page.tap('#documents-empty-clear-search');
    assert.equal(/** @type {FakeEl} */ (page.container.querySelector('#documents-search')).value, '', 'das Feld ist leer');
    assert.equal(list.querySelectorAll('.document-row').length, 4, 'die Liste steht wieder ganz');
    assert.deepEqual(texts(page.container, '#documents-category [data-category=""] .filter-chip__count'), ['4'],
      'und die Zaehler auch: sie zaehlen unter der Suche, und Leeren ruft onQuery nicht');

    // Ein Filter ohne Treffer: "Kein Ordner" zeigt hier nur den Arztbrief - mit Kategorie Versicherung nichts.
    await page.tap('#documents-category [data-category="insurance"]');
    await page.tap('#documents-folder-browser [data-folder-select="__none"]');
    assert.deepEqual(texts(list, '.empty-state__title'), ['documents.emptyFilterTitle']);
    assert.deepEqual(ids(list, '.empty-state__cta'), ['documents-empty-reset', 'documents-empty-upload']);
    await page.tap('#documents-empty-reset');
    assert.equal(list.querySelectorAll('.document-row').length, 4, 'Zuruecksetzen hebt Ordner und Kategorie auf');
  });
  await withDocuments({ documents: DOCS, archived: [] }, async (page) => {
    await page.tap('#documents-status [data-tab-id="archived"]');
    const list = /** @type {FakeEl} */ (page.container.querySelector('#documents-list'));
    assert.deepEqual(texts(list, '.empty-state__title'), ['documents.emptyArchivedTitle'], 'das leere Archiv');
    assert.deepEqual(ids(list, '.empty-state__cta'), ['documents-empty-active'], 'es fuehrt zurueck in die aktive Liste');
    page.asked.length = 0;
    await page.tap('#documents-empty-active');
    assert.deepEqual(page.asked, ['/documents?status=active']);
    assert.equal(list.querySelectorAll('.document-row').length, 4);
  });
});

test('ein leerer Ordner ist ein Ort: er nennt sich und bietet Hochladen an, nie als Primaerknopf', async () => {
  await withDocuments({ documents: DOCS, folders: [...FOLDERS, { id: 12, name: 'Schule', parent_id: null, created_by: 1 }] }, async (page) => {
    await page.tap('#documents-folder-browser [data-folder-select="12"]');
    const list = /** @type {FakeEl} */ (page.container.querySelector('#documents-list'));
    assert.deepEqual(texts(list, '.empty-state__title'), ['documents.emptyFolderTitle{"name":"Schule"}'], 'ein Ort, kein Filter ohne Treffer');
    assert.deepEqual(ids(list, '.empty-state__cta'), ['documents-empty-upload']);
    assert.equal(list.querySelectorAll('.btn--primary').length, 0, 'kein Primaerknopf im Leerzustand: der FAB ist die Primaeraktion');
  });
  await withDocuments({ documents: [] }, ({ container }) => {
    assert.equal(container.querySelectorAll('#documents-list .btn--primary').length, 0, 'auch die Erstnutzung nicht');
  });
});

test('eine leere Suche bietet die andere Ansicht an - aber nur, wenn sie dort etwas findet', async () => {
  // Re-Critique 2026-09-25 (Alex): "in dieser Ansicht" stand da, ein Weg ins
  // Archiv nicht. Ein Weg in den naechsten Leerzustand waere schlechter als keiner.
  const archived = [documentRow({ id: 9, name: 'Kassenbon Fernseher', status: 'archived' })];
  await withDocuments({ documents: DOCS, archived }, async (page) => {
    await page.search('kassenbon');
    const list = /** @type {FakeEl} */ (page.container.querySelector('#documents-list'));
    assert.ok(page.asked.includes('/documents?status=archived'), 'der Leerzustand der Suche fragt die andere Ansicht');
    assert.deepEqual(ids(list, '.empty-state__cta'), ['documents-empty-clear-search', 'documents-empty-other-status']);
    assert.deepEqual(texts(list, '#documents-empty-other-status'), ['documents.searchArchivedAction']);
    await page.tap('#documents-empty-other-status');
    assert.equal(page.container.querySelector('#documents-status [data-tab-id="archived"]')?.getAttribute('aria-checked'), 'true', 'der Weg wechselt die Ansicht');
    assert.deepEqual(texts(list, '.document-row__title'), ['Kassenbon Fernseher']);
  });
  await withDocuments({ documents: DOCS, archived }, async (page) => {
    await page.search('gibt es nirgends');
    assert.deepEqual(ids(page.container, '#documents-list .empty-state__cta'), ['documents-empty-clear-search'], 'ohne Treffer drueben kein Weg');
  });
  // Eine Antwort, die erst nach einer neuen Suche ankommt, zaehlt nicht fuer sie.
  /** @type {((value: unknown) => void)[]} */
  const late = [];
  await withDocuments({ documents: DOCS, answers: { '/documents?status=archived': () => new Promise((resolve) => { late.push(resolve); }) } }, async (page) => {
    await page.search('kassenbon');
    await page.search('noch etwas anderes');
    assert.equal(late.length, 2, 'je Suchbegriff eine Probe');
    late[0]({ data: [documentRow({ id: 9, name: 'noch etwas anderes', status: 'archived' })] });
    await settle(20);
    assert.equal(Boolean(page.container.querySelector('#documents-empty-other-status')), false, 'die veraltete Antwort zaehlt nicht fuer die neue Suche');
    late[1]({ data: [documentRow({ id: 9, name: 'noch etwas anderes', status: 'archived' })] });
    await settle(20);
    assert.equal(Boolean(page.container.querySelector('#documents-empty-other-status')), true, 'die eigene Antwort zeichnet den Weg nach');
  });
  // Auch beim selben Begriff: zurueck auf "kassenbon" fragt neu, und die erste Antwort ist dann ueberholt.
  late.length = 0;
  await withDocuments({ documents: DOCS, answers: { '/documents?status=archived': () => new Promise((resolve) => { late.push(resolve); }) } }, async (page) => {
    await page.search('kassenbon');
    await page.search('etwas');
    await page.search('kassenbon');
    assert.equal(late.length, 3);
    late[0]({ data: archived });
    await settle(20);
    assert.equal(Boolean(page.container.querySelector('#documents-empty-other-status')), false, 'nur die juengste Probe zaehlt');
  });
});

// ---------------------------------------------------------------------------
// Facetten: Kategorie, Ordner, Fristen
// ---------------------------------------------------------------------------

test('Kategorie-Chips sind Facetten: nur belegte Kategorien, mit Trefferzahl, "Alle" getoent wie jede Wahl', async () => {
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const chips = () => [...page.container.querySelectorAll('#documents-category .filter-chip')]
      .map((el) => `${el.dataset.category}:${el.querySelector('.filter-chip__count')?.textContent}:${el.getAttribute('aria-pressed')}:${el.classList.contains('filter-chip--active')}`);
    assert.deepEqual(chips(), [':4:true:true', 'medical:1:false:false', 'insurance:2:false:false', 'vehicle:1:false:false'],
      'statt 15 fester Filter nur die belegten; "Alle" traegt aria-pressed und Tonung zugleich');
    assert.ok(page.container.querySelector('#documents-category .filter-chip--sm'), 'die geteilte Chip-Vokabel (filter-chip.css), keine eigene Kopie');
    page.asked.length = 0;
    await page.tap('#documents-category [data-category="insurance"]');
    assert.deepEqual(page.asked, [], 'die Kategorie filtert ohne Netz: die Zaehler brauchen den ganzen Bestand');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Police Hausrat', 'Police Kfz']);
    assert.deepEqual(chips()[0], ':4:false:false');
  });
});

test('Kategorie und Ordner zaehlen sich gegenseitig heraus, und beide zaehlen unter der Suche', async () => {
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const folderCount = (/** @type {string} */ id) => page.container.querySelector(`#documents-folder-browser [data-folder-select="${id}"] .documents-folder-item__count`)?.textContent;
    const categoryCount = (/** @type {string} */ id) => page.container.querySelector(`#documents-category [data-category="${id}"] .filter-chip__count`)?.textContent;
    assert.deepEqual(['', '__none', '10'].map(folderCount), ['4', '1', '3'], 'Ordner 10 zaehlt seinen Unterordner mit');
    await page.tap('#documents-folder-browser [data-folder-select="10"]');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Police Hausrat', 'Kfz-Schein', 'Police Kfz'], 'der Ordner zeigt seine Unterordner mit, wie seine Zahl');
    await page.tap('#documents-folder-browser [data-folder-select=""]');
    await page.tap('#documents-category [data-category="insurance"]');
    assert.deepEqual(['', '__none', '10', '11'].map(folderCount), ['2', '0', '2', '1'], 'die Ordner zaehlen unter der Kategorie');
    assert.equal(categoryCount('insurance'), '2', 'die Kategorie zaehlt nicht unter sich selbst');
    assert.equal(categoryCount('vehicle'), '1');
    await page.tap('#documents-folder-browser [data-folder-select="11"]');
    assert.deepEqual(['', 'insurance', 'vehicle'].map(categoryCount), ['2', '1', '1'], 'die Kategorien zaehlen unter dem Ordner');
    assert.equal(folderCount('11'), '1', 'der Ordner zaehlt unter der Kategorie, nicht unter sich');
    await page.tap('#documents-category [data-category=""]');
    await page.tap('#documents-folder-browser [data-folder-select=""]');
    // Bei "Keine Treffer" zaehlten Kategorien und Ordner weiter den Bestand.
    await page.search('police');
    assert.deepEqual(['', 'insurance', 'vehicle'].map(categoryCount), ['2', '2', '0']);
    assert.deepEqual(['', '__none', '10', '11'].map(folderCount), ['2', '0', '2', '1']);
    await page.search('haus');
    assert.deepEqual(['', '__none'].map(folderCount), ['2', '1'], 'Name UND Beschreibung zaehlen');
  });
});

test('die Seite zaehlt die Fristen unter der Suche, und Liste wie Zaehler folgen derselben Suchregel', async () => {
  // EINE Regel, zwei Leser: zaehlte der Fristen-Chip ohne die Suche, zeigte
  // er Treffer, die die Liste darunter nicht hat.
  const soon = documentRow({ id: 5, name: 'Reisepass', original_name: 'e.pdf', category: 'identity', expires_at: '2026-10-01' });
  const later = documentRow({ id: 6, name: 'Personalausweis', original_name: 'f.pdf', category: 'identity', expires_at: '2026-10-05' });
  await withDocuments({ documents: [...DOCS, soon, later], now: '2026-09-25T10:00:00' }, async (page) => {
    const count = () => page.container.querySelector('#documents-expiring-filter .filter-chip__count')?.textContent;
    assert.equal(count(), '2');
    await page.search('reisepass');
    assert.equal(count(), '1', 'die Fristen zaehlen unter der Suche');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Reisepass']);
    // Sichtbar nach Bestand, gezaehlt unter der Suche - wie die Kategorien:
    // der Chip springt beim Tippen nicht weg, er zeigt 0.
    await page.search('arztbrief');
    assert.equal(count(), '0', 'der Chip bleibt stehen und zaehlt 0');
    await page.search('');
    await page.tap('#documents-expiring-filter [data-expiring-toggle]');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Reisepass', 'Personalausweis']);
    assert.equal(page.container.querySelector('[data-expiring-toggle]')?.getAttribute('aria-pressed'), 'true');
  });
});

test('der Fristen-Chip steht vor den Kategorien, abgesetzt durch die Haarlinie - und fehlt ohne Fristen ganz', async () => {
  const soon = documentRow({ id: 5, name: 'Reisepass', original_name: 'e.pdf', category: 'identity', expires_at: '2026-10-01' });
  await withDocuments({ documents: [...DOCS, soon], now: '2026-09-25T10:00:00' }, async (page) => {
    const track = page.container.querySelector('.documents-filters__chips');
    const groups = [...(track?.children ?? [])].map((el) => el.id).filter(Boolean);
    assert.ok(groups.indexOf('documents-expiring-filter') >= 0 && groups.indexOf('documents-expiring-filter') < groups.indexOf('documents-category'),
      `Fristen vor den Kategorien: ${groups.join(',')}`);
    const host = /** @type {FakeEl} */ (page.container.querySelector('#documents-expiring-filter'));
    assert.equal(host.getAttribute('role'), 'group');
    assert.equal(host.getAttribute('aria-label'), 'documents.expiringFilterGroupLabel');
    assert.equal(host.querySelector('[data-expiring-toggle]')?.getAttribute('title'), 'documents.expiringFilterGroupLabel');
    const at = { env: DESKTOP, state: emptyState };
    assert.equal(css.value(host, 'border-inline-end-style', at), 'solid', 'dieselbe Haarlinie wie Segment und Spur');
    assert.equal(css.value(host, 'border-inline-end-color', at), token('--color-border'));
    assert.equal(css.value(host, 'padding-inline-end', at), token('--space-2'));
  });
  await withDocuments({ documents: DOCS, now: '2026-09-25T10:00:00' }, async (page) => {
    const host = /** @type {FakeEl} */ (page.container.querySelector('#documents-expiring-filter'));
    assert.equal(host.children.length, 0, 'ohne Frist kein Chip');
    assert.equal(css.value(host, 'border-inline-end-style', { env: DESKTOP, state: emptyState }) === 'solid', false, 'die leere Gruppe traegt keine Linie');
  });
});

// ---------------------------------------------------------------------------
// Kopf: Werkzeuge, Ansicht, Status
// ---------------------------------------------------------------------------

test('die Filterzeile traegt keine Werkzeuge - Sortierung, Richtung und Auswahl stehen im Kopf-Menue', async () => {
  // Mobil lag die Filterzeile bei 1267px auf 375px Viewport, Sortierung bei
  // x=1020 und Auswahl bei x=1203 - erreichbar nur per Wischen ins Ungewisse.
  await withDocuments({ documents: DOCS }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('.documents-filters'));
    assert.equal(row.querySelectorAll('select, .btn, [data-action="enter-select"]').length, 0, 'keine Sortier-Auswahl, kein Auswahl-Knopf in der Filterzeile');
    const toolbar = /** @type {FakeEl} */ (page.container.querySelector('.page-toolbar'));
    const trigger = /** @type {FakeEl} */ (toolbar.querySelector('.documents-tools-btn'));
    const menu = /** @type {FakeEl} */ (toolbar.querySelector('#documents-tools-menu'));
    assert.ok(trigger && menu, 'das Menue sitzt im Kopf');
    assert.deepEqual(['popovertarget', 'aria-haspopup', 'aria-expanded'].map((name) => trigger.getAttribute(name)), ['documents-tools-menu', 'menu', 'false']);
    assert.ok(trigger.classList.contains('page-tools-btn'), 'die Kennklasse des Kopf-Menues');
    assert.ok(trigger.querySelector('i[data-lucide="ellipsis"]'), 'die Ellipse wie in jedem Modul, nicht die Sortierpfeile');
    assert.equal(trigger.getAttribute('aria-label'), 'documents.toolsMenuLabel');
    assert.equal(menu.getAttribute('role'), 'menu');
    assert.ok(menu.hasAttribute('popover'));
    assert.equal(page.container.dataset.popoverMenus, 'true', 'Pfeiltasten und Fokus kommen aus dem geteilten Menue');
    const radios = (/** @type {string} */ attr) => [...menu.querySelectorAll(`[${attr}]`)].map((el) => `${el.getAttribute(attr)}:${el.getAttribute('role')}:${el.getAttribute('aria-checked')}`);
    assert.deepEqual(radios('data-sort'), ['updated:menuitemradio:true', 'name:menuitemradio:false', 'size:menuitemradio:false', 'expiring:menuitemradio:false']);
    assert.deepEqual(radios('data-sort-direction'), ['asc:menuitemradio:false', 'desc:menuitemradio:true'], 'die Richtung ist umkehrbar');
    assert.equal(menu.querySelector('[data-action="enter-select"]')?.getAttribute('role'), 'menuitem');

    // Die Wahl sortiert und wird gemerkt, je Schluessel mit seiner natuerlichen Richtung.
    await page.tap('#documents-tools-menu [data-sort="name"]');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Arztbrief', 'Kfz-Schein', 'Police Hausrat', 'Police Kfz']);
    assert.deepEqual([page.stage.localStore.getItem('yuvomi-documents-sort'), page.stage.localStore.getItem('yuvomi-documents-sort-dir')], ['name', 'asc']);
    assert.deepEqual(radios('data-sort-direction'), ['asc:menuitemradio:true', 'desc:menuitemradio:false']);
    await page.tap('#documents-tools-menu [data-sort-direction="desc"]');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Police Kfz', 'Police Hausrat', 'Kfz-Schein', 'Arztbrief']);
    assert.equal(page.stage.localStore.getItem('yuvomi-documents-sort-dir'), 'desc');
    assert.deepEqual(radios('data-sort').slice(0, 2), ['updated:menuitemradio:false', 'name:menuitemradio:true']);
  });
});

test('Aktiv/Archiviert ist ein Segment der Shell, kein Chip, und laedt die gewaehlte Ansicht', async () => {
  await withDocuments({ documents: DOCS, archived: [documentRow({ id: 8, name: 'Altvertrag', status: 'archived' })] }, async (page) => {
    const bar = /** @type {FakeEl} */ (page.container.querySelector('#documents-status'));
    assert.ok(bar.classList.contains('segmented'));
    assert.equal(bar.getAttribute('role'), 'radiogroup');
    const items = () => [...bar.querySelectorAll('[data-tab-id]')].map((el) => `${el.dataset.tabId}:${el.getAttribute('role')}:${el.getAttribute('aria-checked')}:${el.classList.contains('is-active')}`);
    assert.deepEqual(items(), ['active:radio:true:true', 'archived:radio:false:false']);
    assert.equal(bar.querySelectorAll('.filter-chip').length, 0, 'der Status ist kein Chip mehr');
    page.asked.length = 0;
    await page.tap('#documents-status [data-tab-id="archived"]');
    assert.deepEqual(page.asked, ['/documents?status=archived']);
    assert.deepEqual(items(), ['active:radio:false:false', 'archived:radio:true:true'], 'Auswahl, nicht Navigation: aria-checked statt aria-selected');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Altvertrag']);
  });
});

// ---------------------------------------------------------------------------
// Spur, Zeile, Menues
// ---------------------------------------------------------------------------

test('die Facetten-Spur bleibt einzeilig und scrollt quer, statt in die Hoehe zu wachsen', async () => {
  // Bei 375px stapelten sich 15 Chips auf 8 Zeilen (461px hoch), das erste
  // Dokument lag unter der Falz.
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const track = /** @type {FakeEl} */ (page.container.querySelector('.documents-filters__chips'));
    for (const env of [DESKTOP, PHONE]) {
      assert.equal(css.value(track, 'overflow-x', { env }), 'auto', `quer scrollen bei ${env.viewport}px`);
      assert.notEqual(css.value(track, 'flex-wrap', { env }), 'wrap', `kein Umbruch bei ${env.viewport}px`);
    }
  });
});

test('die Liste traegt Datum und Groesse als Spalte, schmal in der Metazeile - nie beides', async () => {
  await withDocuments({ documents: [documentRow({ id: 1, name: 'Police', file_size: 2048, updated_at: '2026-09-20T10:00:00' })] }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('.document-row'));
    const stats = /** @type {FakeEl} */ (row.querySelector('.document-row__stats'));
    const metaStats = /** @type {FakeEl} */ (row.querySelector('.document-row__meta > .document-row__meta-stats'));
    assert.ok(stats.querySelector('.document-row__date')?.textContent && stats.querySelector('.document-row__size')?.textContent, 'Datum und Groesse als eigene Spalte');
    assert.equal(metaStats.textContent?.includes(String(stats.querySelector('.document-row__size')?.textContent)), true, 'die schmale Fassung nennt dieselbe Groesse');
    const wide = { env: { ...DESKTOP, containers: { 'list-rows': 720 } } };
    const narrow = { env: { ...PHONE, containers: { 'list-rows': 358 } } };
    assert.deepEqual([css.value(stats, 'display', wide), css.value(metaStats, 'display', wide)], ['flex', 'none'], 'breit: die Spalte');
    assert.deepEqual([css.value(stats, 'display', narrow), css.value(metaStats, 'display', narrow)], ['none', 'inline-flex'], 'schmal (Zeile unter 30rem): die Metazeile');
  });
});

/** Das `toggle` der Popover-API; die Attrappe setzt nur den Zustand. @param {FakeEl} panel @param {'open' | 'closed'} newState */
function toggled(panel, newState) {
  const g = /** @type {any} */ (globalThis);
  const before = g.HTMLElement;
  g.HTMLElement = panel.constructor;
  try { panel.dispatchEvent({ type: 'toggle', newState }); } finally { g.HTMLElement = before; }
}

test('das Zeilen-Menue ist ein natives Popover, angekuendigt wie das Ordner-Menue, und "Bearbeiten" heisst so', async () => {
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const kebab = /** @type {FakeEl} */ (page.container.querySelector('.document-row [data-action="menu"]'));
    const folderKebab = /** @type {FakeEl} */ (page.container.querySelector('[data-folder-menu="10"]'));
    for (const [name, el] of /** @type {[string, FakeEl][]} */ ([['Zeile', kebab], ['Ordner', folderKebab]])) {
      assert.equal(el.getAttribute('aria-haspopup'), 'menu', `${name}: aria-haspopup`);
      assert.equal(el.getAttribute('aria-expanded'), 'false', `${name}: aria-expanded`);
    }
    kebab.click();
    await settle();
    const menu = /** @type {FakeEl} */ (page.doc.body.querySelector('#documents-context-menu'));
    assert.ok(menu, 'das Menue haengt im Body (Top-Layer), nicht in der Zeile');
    assert.equal(menu.getAttribute('popover'), 'auto', 'Light-Dismiss und Escape bringt die Plattform');
    assert.equal(menu.getAttribute('role'), 'menu');
    assert.equal(menu.hasAttribute('data-popover-open'), true, 'showPopover() oeffnet es');
    toggled(menu, 'open');
    assert.equal(kebab.getAttribute('aria-expanded'), 'true');
    const isOpen = (/** @type {FakeEl} */ el, /** @type {string} */ name) => name === 'popover-open' && el.hasAttribute('data-popover-open');
    assert.equal(menu.className, 'popover-menu', 'das geteilte Menue (#1506), keine eigene Bauart der Dokumente');
    assert.equal(shellCss.value(menu, 'display', { env: DESKTOP, state: isOpen }), 'flex', 'offen steht es als Spalte');
    const edit = /** @type {FakeEl} */ (menu.querySelector('[data-action="edit"]'));
    assert.equal(edit.textContent?.trim(), 'common.edit', 'Bearbeiten heisst wie ueberall, nicht "Einstellungen"');
    assert.equal(page.doc.activeElement === menu.querySelector('[data-action]'), true, 'der Fokus steht auf dem ersten Eintrag');
    const before = page.opened.length;
    edit.click();
    await settle();
    assert.equal(menu.hasAttribute('data-popover-open'), false, 'die Wahl schliesst das Menue');
    assert.equal(page.opened.length, before + 1, 'und oeffnet den Bearbeiten-Dialog');
    toggled(menu, 'closed');
    await settle();
    assert.equal(kebab.getAttribute('aria-expanded'), 'false');
    assert.equal(page.doc.body.querySelector('#documents-context-menu'), null, 'das Panel geht mit dem Schliessen');
  });
});

test('#1506: one row menu at a time - another button moves it, the same button, a resize and leaving the page close it', async () => {
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const kebab = /** @type {FakeEl} */ (page.container.querySelector('.document-row [data-action="menu"]'));
    const folderKebab = /** @type {FakeEl} */ (page.container.querySelector('[data-folder-menu="10"]'));
    const current = () => /** @type {FakeEl} */ (page.doc.body.querySelector('#documents-context-menu'));
    const isOpen = (/** @type {FakeEl | null} */ el) => Boolean(el?.hasAttribute('data-popover-open'));
    const open = async (/** @type {FakeEl} */ btn) => {
      btn.click();
      const focusedFirst = page.doc.activeElement === btn;
      const menu = current();
      toggled(menu, 'open');
      await settle();
      return { menu, focusedFirst };
    };
    const first = await open(kebab);
    assert.equal(first.focusedFirst, true, 'the button holds the focus when the menu opens: that is where the browser returns it');
    const second = await open(folderKebab);
    assert.equal(second.menu === first.menu, false, 'reach: a menu of its own');
    let faded = () => {};
    first.menu.getAnimations = /** @type {any} */ (() => [{ finished: new Promise((resolve) => { faded = () => resolve(undefined); }) }]);
    toggled(first.menu, 'closed');
    await settle();
    assert.equal(first.menu.isConnected, true, 'the closed menu stays until it has faded out');
    faded();
    await settle();
    assert.deepEqual([isOpen(first.menu), first.menu.isConnected, isOpen(second.menu)], [false, false, true], 'the late toggle of the first leaves the second alone');
    assert.equal(folderKebab.getAttribute('aria-expanded'), 'true');
    folderKebab.click();
    toggled(second.menu, 'closed');
    await settle();
    assert.equal(Boolean(current()), false, 'a second tap on the same button closes');
    const third = await open(kebab);
    window.dispatchEvent(/** @type {any} */ ({ type: 'resize' }));
    assert.equal(isOpen(third.menu), false, 'a turned phone closes it');
    toggled(third.menu, 'closed');
    await settle();
    const { docState } = await import('../public/pages/documents/state.ts');
    const fourth = await open(kebab);
    docState._pageController?.abort();
    assert.equal(isOpen(fourth.menu), false, 'leaving the page takes the menu along');
  });
});

test('der DMS-Knopf steht im Geruest der Seite und erscheint erst mit einem Konto', async () => {
  // Er wurde frueher erst nach dem await nachgehaengt und schob die
  // Ansichtswahl zur Seite; jetzt steht er versteckt im Geruest.
  const base = { is_admin: true, max_file_size: 5242880, allowed_mime_types: ['application/pdf'], active_upload_backend: 'local' };
  const shown = /** @type {boolean[]} */ ([]);
  for (const dms_accounts of [[], [{ id: 3, name: 'Paperless', provider: 'paperless' }]]) {
    await withDocuments({ documents: DOCS, options: { ...base, dms_accounts } }, async (page) => {
      const actions = [...(page.container.querySelector('.page-toolbar__actions')?.children ?? [])];
      assert.equal(actions[0]?.id, 'documents-dms-link-btn', 'erster Platz in der Kopfzeile, in jedem Fall');
      shown.push(!actions[0]?.hidden);
    });
  }
  assert.deepEqual(shown, [false, true], 'ohne Konto versteckt, mit Konto sichtbar');
});

test('mobil scrollt nur die Chip-Spur, nicht die Filterzeile - und die Spur zeigt, dass sie weitergeht', async () => {
  const faded = /** @type {string[]} */ ([]);
  await withDocuments({ documents: DOCS, folders: FOLDERS, globals: { __scrollFadeStub: (/** @type {FakeEl} */ el) => faded.push(String(el?.className)) } }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('.documents-filters'));
    const track = /** @type {FakeEl} */ (row.querySelector('.documents-filters__chips'));
    for (const env of [PHONE, DESKTOP]) {
      assert.deepEqual([css.value(row, 'overflow', { env }), css.value(row, 'overflow-x', { env })], ['hidden', null], `die Zeile selbst scrollt nicht (${env.viewport}px)`);
      assert.equal(css.value(track, 'min-width', { env }), '0', `die Spur darf schmaler werden als ihre Chips (${env.viewport}px)`);
    }
    assert.equal(faded.some((name) => name.split(/\s+/).includes('documents-filters__chips')), true, `der Scroll-Fade sitzt an der Spur: ${faded.join(' | ')}`);
  });
});

test('die Zeilen-Meta: Ablauf vorn, ganze Eintraege fallen statt in sich umzubrechen, das Icon bleibt quadratisch', async () => {
  const doc = documentRow({ id: 5, name: 'Reisepass', original_name: 'e.pdf', category: 'identity', expires_at: '2026-10-01', folder_id: 10, folder_name: 'Versicherungen' });
  await withDocuments({ documents: [doc], folders: FOLDERS, now: '2026-09-25T10:00:00' }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('.document-row'));
    const meta = /** @type {FakeEl} */ (row.querySelector('.document-row__meta'));
    const first = /** @type {FakeEl} */ (meta.children[0]);
    assert.equal(first.classList.contains('doc-badge'), true, `der Ablauf steht als ERSTES (${first.className}): rechts faellt er bei 375px aus der einzeiligen Meta`);
    assert.equal(meta.querySelectorAll('.doc-badge--expiring').length, 1, 'genau einmal');
    for (const env of [{ ...PHONE, containers: { 'list-rows': 358 } }, { ...DESKTOP, containers: { 'list-rows': 740 } }]) {
      const at = { env };
      assert.deepEqual(['flex-wrap', 'overflow', 'height'].map((prop) => css.value(meta, prop, at)), ['wrap', 'hidden', 'calc(1lh + 2px)'],
        'eine Zeile hoch, der Umbruch landet unsichtbar in Zeile zwei');
      for (const item of meta.children) assert.equal(css.value(/** @type {FakeEl} */ (item), 'white-space', at), 'nowrap', `${item.className || item.tagName}: bricht nicht in sich um`);
      assert.deepEqual(['display', 'max-width', 'text-overflow'].map((prop) => css.value(first, prop, at)), ['block', '100%', 'ellipsis'],
        'zu breit kuerzt der Chip mit Ellipse - text-overflow greift an keinem Flex-Container');
    }
  });
  await withDocuments({ documents: DOCS }, async (page) => {
    // Das Glyph am Zeilenanfang (ohne Auswahlmodus).
    const icon = /** @type {FakeEl} */ (page.container.querySelector('.document-row__icon'));
    for (const env of [PHONE, DESKTOP]) {
      assert.deepEqual(['width', 'height', 'flex-shrink'].map((prop) => css.value(icon, prop, { env })), ['42px', '42px', '0'], `quadratisch, schrumpft nicht mit (${env.viewport}px)`);
    }
  });
});

// ---------------------------------------------------------------------------
// Raster: Karte, Vorschau, Spalten
// ---------------------------------------------------------------------------

const PAPERLESS = documentRow({ id: 7, name: 'Kontoauszug', original_name: 'g.pdf', category: 'finance', storage_backend: 'dms', dms_account_id: 3, dms_provider: 'paperless', description: 'Maerz' });

/**
 * Die Seite in der Rasteransicht (ueber den Umschalter, wie ein Mensch).
 * @param {import('./documents-harness.js').DocumentsRenderOptions} opts
 * @param {(page: any) => Promise<void>} fn
 */
async function inGrid(opts, fn) {
  await withDocuments(opts, async (page) => {
    await page.tap('.documents-view-toggle__btn[data-view="grid"]');
    try { await fn(page); } finally { await page.tap('.documents-view-toggle__btn[data-view="list"]'); }
  });
}

test('die Rasterkarte folgt dem Kartenkanon: randlos, --radius-md, shadow-sm; die Auswahl ist ein Ring', async () => {
  await inGrid({ documents: DOCS }, async (page) => {
    const card = /** @type {FakeEl} */ (page.container.querySelector('.document-card'));
    for (const env of [PHONE, DESKTOP]) {
      const at = { env };
      assert.equal(css.value(card, 'border-radius', at), token('--radius-md'));
      assert.equal(css.value(card, 'box-shadow', at), token('--shadow-sm'));
      assert.equal(['none', null, '0'].includes(css.value(card, 'border-top-style', at)), true, 'keine Kante');
    }
    await page.tap('#documents-tools-menu [data-action="enter-select"]');
    await page.tap('.document-card [data-select-id="1"]');
    const picked = /** @type {FakeEl} */ (page.container.querySelector('.document-card[data-id="1"]'));
    assert.equal(picked.classList.contains('is-selected'), true);
    assert.equal(String(css.value(picked, 'box-shadow', { env: DESKTOP })).startsWith(`0 0 0 2px ${css.value(picked, '--module-accent', { env: DESKTOP })}`), true, 'ein Ring aus box-shadow im Modulton');
    assert.equal(['none', null].includes(css.value(picked, 'border-top-color', { env: DESKTOP })), true, 'keine Kantenfarbe an einer Karte ohne Kante');
  });
});

test('das Raster hat mobil zwei Spalten, bei 740px Listenbreite drei, und streckt keine Karte', async () => {
  await inGrid({ documents: DOCS }, async (page) => {
    const grid = /** @type {FakeEl} */ (page.container.querySelector('.documents-list--grid'));
    const cols = String(css.value(grid, 'grid-template-columns', { env: DESKTOP }));
    const m = /^repeat\(auto-fill, minmax\(min\((\d+)px, calc\(50% - (\d+)px \/ 2\)\), 1fr\)\)$/.exec(cols);
    assert.ok(m, `Spaltenformel: ${cols}`);
    const [n, gap] = [Number(m[1]), Number(m[2])];
    assert.equal(css.value(grid, 'gap', { env: DESKTOP }), `${gap}px`, 'dieselbe Fuge wie in der Formel');
    assert.ok(3 * n + 2 * gap <= 740, `bei 740px passen drei Spalten a ${n}px`);
    assert.ok(n >= 180, 'die Karte behaelt ihre Aktionszeile');
    // Mobil (358px Liste): min(n, 50% - gap/2) ergibt zwei Spalten.
    assert.ok(Math.min(n, 358 / 2 - gap / 2) * 2 + gap <= 358, 'nie weniger als zwei Spalten');
    assert.equal(css.value(grid, 'align-items', { env: DESKTOP }), 'start', 'die Aktionszeile schliesst an den Text an');
  });
});

test('die Karte: Blatt ganz in fester Mulde, Titel zweizeilig, Meta einzeilig, Beschreibung nur wenn es eine gibt', async () => {
  await inGrid({ documents: [...DOCS, PAPERLESS], options: { dms_accounts: [{ id: 3, name: 'Paperless', provider: 'paperless' }] } }, async (page) => {
    const card = /** @type {FakeEl} */ (page.container.querySelector('.document-card[data-id="7"]'));
    const media = /** @type {FakeEl} */ (card.querySelector('.document-card__media'));
    // Bei 1280px stehen zwei Karten zu 362px nebeneinander, am Telefon zwei zu rund 170px.
    const at = { env: { ...DESKTOP, containers: { 'document-card': 362 } } };
    assert.deepEqual(['aspect-ratio', 'padding-top', 'background-color', 'border-radius'].map((prop) => css.value(media, prop, at)),
      ['4 / 3', token('--space-3'), token('--color-fill-well'), token('--radius-sm')], 'feste Form: ein spaet ankommendes Bild schiebt nichts');
    // Der Paperless-Pfad: das Vorschaubild kommt vom Server und oeffnet die Vorschau.
    const img = /** @type {FakeEl} */ (media.querySelector('img.document-thumb__img'));
    assert.deepEqual([img.getAttribute('src'), img.dataset.thumb, img.hasAttribute('hidden')], ['/api/v1/documents/7/thumbnail', 'clickable', false]);
    // Wartend: unsichtbar, aber mit der Flaeche des Rahmens - sonst laedt ein lazy-Bild nie (#4089).
    assert.deepEqual(['visibility', 'position', 'width', 'height'].map((prop) => css.value(img, prop, at)), ['hidden', 'absolute', '100%', '100%']);
    const loaded = /** @type {FakeEl} */ (parseHtml('<div class="document-card"><div class="document-card__media document-thumb"><img class="document-thumb__img" data-thumb="clickable"></div></div>').querySelector('img'));
    assert.equal(css.value(loaded, 'visibility', at), null, 'geladen steht es sichtbar da');
    assert.deepEqual(['object-fit', 'width', 'max-width', 'max-height', 'box-shadow', 'opacity'].map((prop) => css.value(loaded, prop, at)),
      ['contain', 'auto', '100%', '100%', token('--shadow-sm'), token('--media-sheet-opacity')], 'das ganze Blatt mit Schatten am Blattrand');
    assert.equal(css.value(img, 'filter', at), null, 'kein filter: .app-content * setzt ihn per !important zurueck');
    // Einblenden nur frisch angekommen und ohne abbestellte Bewegung. Die
    // Kaskade merkt sich ihr Ergebnis je Element: das alte Bild ist ein
    // eigener Knoten mit demselben Markup ohne die Markierung.
    const motion = (/** @type {string} */ pref) => ({ env: { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-reduced-motion': pref } } });
    const sheetOf = (/** @type {boolean} */ fresh) => /** @type {FakeEl} */ (parseHtml(`<div class="document-card"><div class="document-card__media document-thumb"><img class="document-thumb__img" data-thumb="clickable"${fresh ? ' data-thumb-fresh' : ''}></div></div>`).querySelector('img'));
    assert.equal(css.value(sheetOf(false), 'animation', motion('no-preference')), null, 'ein Bild aus dem Seitenspeicher blendet nicht ein');
    assert.match(String(css.value(sheetOf(true), 'animation', motion('no-preference'))), /^document-thumb-in /);
    assert.equal(css.value(sheetOf(true), 'animation', motion('reduce')), null, 'nicht bei reduzierter Bewegung');
    const title = /** @type {FakeEl} */ (card.querySelector('.document-card__title'));
    assert.deepEqual([title.textContent, title.getAttribute('title'), css.value(title, '-webkit-line-clamp', at)], ['Kontoauszug', 'Kontoauszug', '2']);
    assert.equal(css.value(title, '-webkit-line-clamp', { env: { ...PHONE, containers: { 'document-card': 170 } } }), '3', 'die schmale Karte gibt dem Titel eine dritte Zeile');
    const meta = /** @type {FakeEl} */ (card.querySelector('.document-card__meta'));
    assert.deepEqual(['flex-wrap', 'overflow', 'height'].map((prop) => css.value(meta, prop, at)), ['wrap', 'hidden', 'calc(1lh + 2px)'], 'die Einzeilen-Mechanik der Zeile');
    assert.equal(card.querySelector('.document-card__description')?.textContent, 'Maerz');
    const plain = /** @type {FakeEl} */ (page.container.querySelector('.document-card[data-id="1"]'));
    assert.equal(plain.querySelector('.document-card__description'), null, 'ohne Beschreibung kein Absatz - der Dateiname wiederholte nur den Titel');
    assert.equal(plain.querySelector('img[data-thumb]') === null, true, 'kein Serverbild ohne Paperless');
  });
});

test('Vorschauen haengen am Seitenleben: nur Karten melden lokale Kandidaten an, die Zeile traegt das Kategorie-Zeichen', async () => {
  const observed = /** @type {string[]} */ ([]);
  let disconnected = 0;
  class Observer {
    observe(/** @type {FakeEl} */ el) { observed.push(String(el.closest('[data-id]')?.dataset.id)); }
    unobserve() {}
    disconnect() { disconnected += 1; }
  }
  await withDocuments({ documents: DOCS, globals: { IntersectionObserver: Observer } }, async (page) => {
    assert.deepEqual(observed, [], 'die Zeile laedt keine Vorschau');
    const glyph = /** @type {FakeEl} */ (page.container.querySelector('.document-row[data-id="3"] .document-row__icon'));
    assert.equal(glyph.querySelector('i')?.getAttribute('data-lucide'), 'heart-pulse', 'das Zeichen der Kategorie');
    assert.equal(glyph.querySelector('[data-local-thumb], .document-thumb') === null && !glyph.classList.contains('document-thumb'), true, 'und kein Vorschau-Rahmen');
    await page.tap('.documents-view-toggle__btn[data-view="grid"]');
    assert.deepEqual(observed.sort(), ['1', '2', '3', '4'], 'jede lokale PDF meldet sich erst im Blick an');
    assert.equal(page.container.querySelectorAll('.document-card__media[data-local-thumb]').length, 4);
    const before = disconnected;
    await page.tap('.documents-view-toggle__btn[data-view="list"]');
    assert.ok(disconnected > before, 'neu gezeichnet: der alte Observer faellt');
  });
});

// ---------------------------------------------------------------------------
// Ordnerleiste, Hover, Etiketten, Tastatur
// ---------------------------------------------------------------------------

test('die Ordnerzeile: Polster plus 14px je Ebene, Name zweizeilig mit ganzem title, Kebab immer sichtbar in voller Zielgroesse', async () => {
  const deep = [...FOLDERS, { id: 12, name: 'Eine sehr lange Ablage fuer Hausratversicherungen', parent_id: null }];
  await withDocuments({ documents: DOCS, folders: deep }, async (page) => {
    await page.tap('#documents-folder-browser [data-folder-select="10"]');
    const item = (/** @type {string} */ id) => /** @type {FakeEl} */ (page.container.querySelector(`#documents-folder-browser [data-folder-select="${id}"]`)?.closest('.documents-folder-item'));
    const pad = (/** @type {string} */ id) => css.value(item(id), 'padding-inline-start', { env: DESKTOP });
    const space3 = token('--space-3');
    assert.equal(pad('10'), `calc(${space3} + 0 * 14px)`, 'Tiefe 0 startet beim Polster von .list-row, nicht an der Kante');
    assert.equal(pad('11'), `calc(${space3} + 1 * 14px)`, 'je Ebene 14px');
    assert.equal(pad(''), `calc(${space3} + 0 * 14px)`, '"Alle Dokumente" klebt nicht an der Kante');
    const name = /** @type {FakeEl} */ (item('12').querySelector('.documents-folder-item__name'));
    assert.equal(name.getAttribute('title'), 'Eine sehr lange Ablage fuer Hausratversicherungen', 'der ganze Name, auch gekuerzt');
    assert.equal(css.value(name, '-webkit-line-clamp', { env: DESKTOP }), '2');
    assert.notEqual(css.value(name, 'white-space', { env: DESKTOP }), 'nowrap');
    const kebab = /** @type {FakeEl} */ (item('12').querySelector('.documents-folder-item__menu'));
    for (const env of [PHONE, DESKTOP]) {
      const hovered = { env, state: (/** @type {FakeEl} */ el, /** @type {string} */ n) => n === 'hover' };
      for (const at of [{ env }, hovered]) {
        assert.notEqual(css.value(kebab, 'opacity', at), '0', 'nicht erst beim Hover');
        assert.notEqual(css.value(kebab, 'pointer-events', at), 'none');
      }
      assert.equal(css.value(kebab, 'color', { env }), token('--color-text-tertiary'), 'ruhig durch Kontrast, nicht durch Ausblenden');
      const side = [css.value(kebab, 'width', { env }), css.value(kebab, 'height', { env })].map((v) => Number.parseFloat(String(v)));
      assert.ok(side.every((v) => v >= Number.parseFloat(token('--target-md'))), `ein Einzelziel in voller Groesse (${env.viewport}px: ${side})`);
    }
    assert.deepEqual([css.value(kebab, 'width', { env: DESKTOP }), css.value(kebab, 'height', { env: DESKTOP })], [token('--target-md'), token('--target-md')], 'am Zeiger --target-md, nicht --target-sm');
  });
});

test('die Karte hebt sich beim Hover leise (1px, shadow-md, keine Flaeche) und nie bei reduzierter Bewegung', async () => {
  await inGrid({ documents: DOCS }, async (page) => {
    const card = /** @type {FakeEl} */ (page.container.querySelector('.document-card'));
    const hover = (/** @type {string} */ motion) => ({ env: { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-reduced-motion': motion } }, state: (/** @type {FakeEl} */ el, /** @type {string} */ n) => n === 'hover' && el === card });
    assert.deepEqual(['transform', 'box-shadow', 'background-color'].map((prop) => css.value(card, prop, hover('no-preference'))),
      ['translateY(-1px)', token('--shadow-md'), token('--color-surface')], 'das Mass der Notizkarte, kein Flaechenwechsel');
    assert.equal(css.value(card, 'transform', hover('reduce')), 'none');
    const media = /** @type {FakeEl} */ (card.querySelector('.document-card__media'));
    assert.equal(/scale\(/.test(String(css.value(media, 'transform', hover('no-preference')))), false, 'kein Zoom der Vorschau');
  });
});

test('Speicher-Etiketten sind Ortsangaben: neutrale Kapsel, unterschieden durch Glyphe und Text', async () => {
  const docs = [
    documentRow({ id: 21, name: 'A', original_name: 'a1.pdf', storage_backend: 'dms', dms_account_id: 3, dms_provider: 'paperless' }),
    documentRow({ id: 22, name: 'B', original_name: 'b1.pdf', storage_backend: 'webdav' }),
    documentRow({ id: 23, name: 'C', original_name: 'c1.pdf', storage_backend: 'google_drive' }),
    documentRow({ id: 24, name: 'D', original_name: 'd1.pdf', storage_backend: 'local', storage_key: 'scans/d1.pdf' }),
  ];
  const rowCss = sheet('list-row.css');
  await withDocuments({ documents: docs, options: { dms_accounts: [{ id: 3, name: 'Paperless', provider: 'paperless' }] } }, async (page) => {
    const badges = ['dms', 'webdav', 'google-drive', 'folder'].map((mod) => /** @type {FakeEl} */ (page.container.querySelector(`.doc-badge--${mod}`)));
    assert.equal(badges.every(Boolean), true, 'jeder Ort hat sein Etikett');
    const glyphs = badges.map((badge) => badge.querySelector('i')?.getAttribute('data-lucide'));
    assert.equal(new Set(glyphs).size, 4, `vier verschiedene Glyphen: ${glyphs.join(',')}`);
    assert.deepEqual(badges.map((badge) => badge.textContent?.trim()), ['documents.storageDms', 'documents.storageWebdav', 'documents.storageGoogleDrive', 'documents.storageLocalFolder']);
    for (const badge of badges) {
      assert.equal(rowCss.value(badge, 'border-radius', { env: DESKTOP }), token('--radius-full'), 'die Kapsel aus list-row.css');
      assert.deepEqual([css.value(badge, 'background-color', { env: DESKTOP }), css.value(badge, 'color', { env: DESKTOP })],
        [token('--color-fill-well'), token('--color-text-secondary')], `${badge.className}: neutral, keine Statusstimme`);
    }
  });
});

test('vor "Loeschen" steht in beiden Kontextmenues ein Trenner, und die Pfeiltasten laufen nur ueber Eintraege', async () => {
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    for (const selector of ['.document-row [data-action="menu"]', '[data-folder-menu="10"]']) {
      /** @type {FakeEl} */ (page.container.querySelector(selector)).click();
      await settle();
      const menu = /** @type {FakeEl} */ (page.doc.body.querySelector('#documents-context-menu'));
      const kids = [...menu.children];
      const del = kids.findIndex((el) => el.getAttribute('data-action') === 'delete');
      assert.equal(del, kids.length - 1, `${selector}: Loeschen steht zuletzt`);
      assert.equal(kids[del - 1].getAttribute('role'), 'separator', `${selector}: davor der Trenner`);
      assert.equal(kids[del].classList.contains('popover-menu__item--danger'), true);
      const items = [...menu.querySelectorAll('[data-action]')];
      items.at(-1)?.focus();
      /** @type {FakeEl} */ (page.doc.activeElement).dispatchEvent({ type: 'keydown', key: 'ArrowDown', bubbles: true, preventDefault() {} });
      assert.equal(page.doc.activeElement === items[0], true, `${selector}: vom letzten Eintrag zum ersten, nie auf den Trenner`);
      /** @type {FakeEl} */ (page.doc.activeElement).dispatchEvent({ type: 'keydown', key: 'ArrowUp', bubbles: true, preventDefault() {} });
      assert.equal(page.doc.activeElement === items.at(-1), true);
      /** @type {FakeEl} */ (page.doc.activeElement).dispatchEvent({ type: 'keydown', key: 'ArrowUp', bubbles: true, preventDefault() {} });
      assert.equal(page.doc.activeElement === items.at(-2), true, `${selector}: ueber den Trenner hinweg`);
    }
  });
});

test('ein Dokument ist EIN Tab-Stopp, seine Aktionen sind eine Symbolleiste mit Namen', async () => {
  await withDocuments({ documents: DOCS }, async (page) => {
    for (const row of page.container.querySelectorAll('.document-row')) {
      const bar = /** @type {FakeEl} */ (row.querySelector('.document-row__actions'));
      assert.equal(bar.getAttribute('role'), 'toolbar');
      assert.equal(bar.getAttribute('aria-label'), `documents.actionsFor${JSON.stringify({ name: row.querySelector('.document-row__title')?.textContent })}`);
      const stops = [...bar.querySelectorAll('a, button')].map((el) => el.getAttribute('tabindex'));
      assert.deepEqual(stops, ['0', '-1', '-1'], 'genau ein Einstieg je Dokument');
    }
  });
});

test('der Ablauf-Chip hat eine Kurzform fuer schmale Zeilen und Karten, die Langform bleibt fuer Screenreader', async () => {
  const soon = documentRow({ id: 5, name: 'Reisepass', original_name: 'e.pdf', category: 'identity', expires_at: '2026-10-01' });
  await withDocuments({ documents: [soon], now: '2026-09-25T10:00:00' }, async (page) => {
    const chip = /** @type {FakeEl} */ (page.container.querySelector('.document-row__meta > .doc-badge'));
    const full = /** @type {FakeEl} */ (chip.querySelector('.doc-badge__full'));
    const short = /** @type {FakeEl} */ (chip.querySelector('.doc-badge__short'));
    assert.equal(chip.getAttribute('title'), full.textContent, 'der volle Satz im title');
    assert.equal(short.getAttribute('aria-hidden'), 'true');
    const wide = { env: { ...DESKTOP, containers: { 'list-rows': 720 } } };
    const narrow = { env: { ...PHONE, containers: { 'list-rows': 358 } } };
    assert.deepEqual([css.value(short, 'display', wide), css.value(full, 'clip-path', wide)], ['none', null], 'breit: die Langform');
    assert.equal(String(css.value(short, 'display', narrow)).startsWith('inline'), true, 'schmal: die Kurzform');
    assert.deepEqual([css.value(full, 'display', narrow) === 'none', css.value(full, 'clip-path', narrow)], [false, 'inset(50%)'], 'visuell weg, fuer Screenreader da');
  });
  await inGrid({ documents: [soon], now: '2026-09-25T10:00:00' }, async (page) => {
    const card = /** @type {FakeEl} */ (page.container.querySelector('.document-card'));
    assert.equal(css.value(card, 'container-name', { env: DESKTOP }), 'document-card', 'die Karte ist ihr eigener Container');
    assert.equal(css.value(card, 'container-type', { env: DESKTOP }), 'inline-size');
    const short = /** @type {FakeEl} */ (card.querySelector('.doc-badge__short'));
    const full = /** @type {FakeEl} */ (card.querySelector('.doc-badge__full'));
    const tight = { env: { ...DESKTOP, containers: { 'document-card': 180 } } };
    assert.equal(String(css.value(short, 'display', tight)).startsWith('inline'), true, 'Karte unter 12rem: die Kurzform');
    assert.equal(css.value(full, 'clip-path', tight), 'inset(50%)');
    assert.equal(css.value(short, 'display', { env: { ...DESKTOP, containers: { 'document-card': 240 } } }), 'none');
  });
});

// ---------------------------------------------------------------------------
// Zeile oeffnet, Sprungmarke, Auswahl-Pille, schmale Karte
// ---------------------------------------------------------------------------

test('Zeile: kein Auge in jeder Breite, die Zeile oeffnet den Betrachter, und das Menue traegt "Ansehen", wenn das Auge fehlt', async () => {
  await withDocuments({ documents: DOCS }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('.document-row[data-id="1"]'));
    const eye = /** @type {FakeEl} */ (row.querySelector('[data-action="view"]'));
    for (const env of [PHONE, DESKTOP, { ...DESKTOP, containers: { 'list-rows': 900 } }]) assert.equal(css.value(eye, 'display', { env }), 'none', `kein Auge (${env.viewport}px)`);
    const before = page.opened.length;
    /** @type {FakeEl} */ (row.querySelector('.document-row__title')).click();
    await settle();
    assert.equal(page.opened.length, before + 1, 'ein Tipp auf die Zeile oeffnet den Betrachter');
    eye.getClientRects = () => [];
    /** @type {FakeEl} */ (row.querySelector('[data-action="menu"]')).click();
    await settle();
    const menu = /** @type {FakeEl} */ (page.doc.body.querySelector('#documents-context-menu'));
    const first = /** @type {FakeEl} */ (menu.querySelector('[data-action]'));
    assert.equal(first.getAttribute('data-action'), 'view', 'wer per Tastatur kommt, landet auf dem Kebab - und dort steht Ansehen');
    first.click();
    await settle();
    assert.equal(page.opened.length, before + 2, 'und oeffnet den Betrachter');
  });
  // Ohne Kebab (nur lesen) bleibt das Auge stehen, der Download geht.
  await withDocuments({ documents: DOCS, access: 'read' }, async (page) => {
    const bar = /** @type {FakeEl} */ (page.container.querySelector('.document-row__actions'));
    assert.equal(bar.hasAttribute('data-read-bar'), true);
    assert.notEqual(css.value(/** @type {FakeEl} */ (bar.querySelector('[data-action="view"]')), 'display', { env: DESKTOP }), 'none', 'das Auge der Leseleiste bleibt');
    assert.equal(css.value(/** @type {FakeEl} */ (bar.querySelector('a[download]')), 'display', { env: DESKTOP }), 'none');
  });
});

test('der Ordner-Kebab nennt seinen Ordner, und feste Zeilen fluchten mit dem Baum', async () => {
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const kebab = /** @type {FakeEl} */ (page.container.querySelector('[data-folder-menu="10"]'));
    const named = 'documents.folderActionsFor{"name":"Versicherungen"}';
    assert.deepEqual([kebab.getAttribute('aria-label'), kebab.getAttribute('title')], [named, named]);
    const lead = (/** @type {string} */ selector) => page.container.querySelector(selector)?.closest('.documents-folder-item')?.firstElementChild?.className ?? '';
    assert.match(lead('#documents-folder-browser [data-folder-select=""]'), /documents-folder-item__twisty--leaf/, 'feste Zeile neben einem Baum: der Platzhalter');
    assert.match(lead('#documents-folder-browser [data-folder-select="10"]'), /documents-folder-item__twisty(?!--leaf)/, 'ein Ast: sein Pfeil');
    assert.match(lead('#documents-category-browser [data-category=""]'), /documents-folder-item__twisty--leaf/, 'die Kategorien der Auswahl fluchten mit dem Baum darueber');
  });
  await withDocuments({ documents: DOCS, folders: [] }, async (page) => {
    const first = page.container.querySelector('#documents-folder-browser [data-folder-select=""]')?.closest('.documents-folder-item')?.firstElementChild;
    assert.equal(first?.classList.contains('documents-folder-item__twisty'), false, 'ohne eigene Ordner ruecken die festen Zeilen nicht ein');
    const cat = page.container.querySelector('#documents-category-browser [data-category=""]')?.closest('.documents-folder-item')?.firstElementChild;
    assert.equal(cat?.classList.contains('documents-folder-item__twisty'), false, 'auch die Kategorien nicht');
  });
});

test('eine Sprungmarke fuehrt an Werkzeugen, Filtern und Ordnern vorbei zum ersten Dokument', async () => {
  await withDocuments({ documents: DOCS }, async (page) => {
    const skip = /** @type {FakeEl} */ (page.container.querySelector('[data-documents-skip]'));
    assert.deepEqual([skip.tagName.toLowerCase(), skip.getAttribute('href'), skip.classList.contains('sr-only'), skip.textContent], ['a', '#documents-list', true, 'documents.skipToDocuments']);
    let prevented = false;
    skip.dispatchEvent({ type: 'click', bubbles: true, preventDefault() { prevented = true; } });
    await settle();
    assert.equal(prevented, true, 'kein Hash in der Adresse, kein Router-Lauf');
    const target = /** @type {FakeEl} */ (page.doc.activeElement);
    assert.equal(target.closest('.document-row')?.getAttribute('data-id'), String(page.container.querySelector('.document-row')?.getAttribute('data-id')), 'der Fokus steht im ersten Dokument');
    assert.equal(target.getAttribute('tabindex'), '0', 'auf seinem Einstieg');
  });
  await withDocuments({ documents: [] }, async (page) => {
    /** @type {FakeEl} */ (page.container.querySelector('[data-documents-skip]')).dispatchEvent({ type: 'click', bubbles: true, preventDefault() {} });
    await settle();
    const list = /** @type {FakeEl} */ (page.container.querySelector('#documents-list'));
    assert.deepEqual([page.doc.activeElement === list, list.getAttribute('tabindex')], [true, '-1'], 'ohne Dokument faengt die Liste den Fokus');
  });
});

test('Sichtbarkeit nur bei Abweichung, und im gewaehlten Ordner nennt die Zeile ihn nicht noch einmal', async () => {
  const docs = [
    documentRow({ id: 31, name: 'Privat', original_name: 'p.pdf', visibility: 'private', folder_id: 10, folder_name: 'Versicherungen' }),
    documentRow({ id: 32, name: 'Familie', original_name: 'f.pdf', visibility: 'family', folder_id: 11, folder_name: 'Auto' }),
  ];
  await withDocuments({ documents: docs, folders: FOLDERS }, async (page) => {
    const glyphs = (/** @type {string} */ id) => [...page.container.querySelectorAll(`.document-row[data-id="${id}"] .document-row__meta i`)].map((el) => el.getAttribute('data-lucide'));
    assert.equal(glyphs('31').includes('lock'), true, 'privat steht dran');
    assert.equal(glyphs('32').some((g) => g === 'user-check' || g === 'users'), false, 'der Standard steht nicht an jedem Dokument');
    assert.equal(glyphs('31').filter((g) => g === 'folder').length, 1, 'in "Alle Dokumente" steht der Ordner');
    await page.tap('#documents-folder-browser [data-folder-select="10"]');
    assert.equal(glyphs('31').includes('folder'), false, 'im eigenen Ordner nicht');
    assert.equal(glyphs('32').includes('folder'), true, 'der Unterordner bleibt sichtbar');
    await page.tap('#documents-folder-browser [data-folder-select=""]');
  });
});

test('Selbstprobe: die Kaskade liest Pseudoklassen mit zweifach geschachtelten Klammern', () => {
  // `:not(:has(.a:not(.b)))` - die leere Chip-Spur unten haengt daran. Bis
  // Dokumente PR 3 kannte test/fake-dom.js nur eine Ebene, und die Regel
  // traf nie.
  const root = parseHtml('<div class="t"><b class="a b"></b></div>');
  const t = /** @type {FakeEl} */ (root.querySelector('.t'));
  const probe = stylesheet('probe.css', '.t { display: flex } .t:not(:has(.a:not(.b))) { display: none }');
  assert.equal(probe.value(t, 'display', { env: DESKTOP, state: hasState() }), 'none');
  /** @type {FakeEl} */ (t.querySelector('b')).classList.remove('b');
  assert.equal(stylesheet('probe.css', '.t { display: flex } .t:not(:has(.a:not(.b))) { display: none }').value(t, 'display', { env: DESKTOP, state: hasState() }), 'flex');
});

test('Selbstprobe: haengt der gefragte Wert an einem Container, den der Aufrufer nicht nennt, wirft die Kaskade', () => {
  const root = parseHtml('<div class="t"></div>');
  const t = /** @type {FakeEl} */ (root.querySelector('.t'));
  const probe = stylesheet('probe.css', `.t { display: flex; width: 1px; height: 1px; --gap: 1px; gap: var(--gap) }
    @container budget-page (min-width: 40rem) { .t { width: 2px; --gap: 2px } .t:hover { height: 2px } }
    @container (min-width: 40rem) { .t { padding-left: 2px } }
    @media print { @container budget-page (min-width: 40rem) { .t { display: none } } }
    .t.t { height: 3px }`);
  assert.throws(() => probe.value(t, 'width', { env: DESKTOP }), /width haengt an "@container budget-page/);
  assert.throws(() => probe.value(t, 'gap', { env: DESKTOP }), /--gap haengt an/, 'auch ueber var()');
  assert.throws(() => probe.value(t, 'padding-left', { env: DESKTOP }), /padding-left haengt an "@container \(min-width/, 'der namenlose Container');
  assert.throws(() => probe.value(t, 'width', { env: { ...DESKTOP, containers: { andere: 900 } } }), /haengt an/, 'ein anderer Container ist keine Antwort');
  // Mit einer Antwort rechnet sie, und `null` heisst: diesen Container gibt es hier nicht.
  const width = (/** @type {number | null} */ w) => probe.value(t, 'width', { env: { ...DESKTOP, containers: { 'budget-page': w } } });
  assert.deepEqual([width(700), width(600), width(null)], ['2px', '1px', '1px']);
  // Was nicht daran haengt, bleibt ohne Antwort abfragbar.
  assert.equal(probe.value(t, 'display', { env: DESKTOP }), 'flex', 'eine andere Bedingung derselben Regel gilt schon nicht');
  assert.equal(probe.value(t, 'height', { env: DESKTOP }), '3px', 'die Regel unterlaege ohnehin');
});

test('Zaehler folgen EINEM Rezept, und eine Ansicht ohne Dokument traegt keine Facetten-Moebel', async () => {
  const recipe = 'color-mix(in srgb, currentColor var(--tint-state), transparent)';
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const count = /** @type {FakeEl} */ (page.container.querySelector('.documents-folder-item__count'));
    assert.equal(css.value(count, 'background-color', { env: DESKTOP }), css.resolve(recipe, count, { env: DESKTOP }), 'der Ordnerzaehler mischt wie der Chip-Zaehler');
    const active = /** @type {FakeEl} */ (page.container.querySelector('.documents-folder-item--active .documents-folder-item__count'));
    assert.equal(css.value(active, 'background-color', { env: DESKTOP }), css.resolve(recipe, active, { env: DESKTOP }), 'aktiv toent die Tinte, die Fuellung folgt ihr');
  });
  await withDocuments({ documents: [], folders: FOLDERS }, async (page) => {
    assert.equal(page.container.querySelectorAll('#documents-category .filter-chip').length, 0, 'keine Kategorie-Chips');
    assert.equal(page.container.querySelectorAll('.documents-folder-item__count').length, 0, 'keine Zaehler an den Ordnern');
    const track = /** @type {FakeEl} */ (page.container.querySelector('.documents-filters__chips'));
    assert.equal(css.value(track, 'display', { env: DESKTOP, state: hasState() }), 'none', 'die leere Spur geht samt Haarlinie');
  });
  await withDocuments({ documents: DOCS }, async (page) => {
    const track = /** @type {FakeEl} */ (page.container.querySelector('.documents-filters__chips'));
    assert.notEqual(css.value(track, 'display', { env: DESKTOP, state: hasState() }), 'none');
  });
});

test('in der schmalen Rasterkarte passt der Titel: Subheadline und bis zu drei Zeilen', async () => {
  await inGrid({ documents: DOCS }, async (page) => {
    const title = /** @type {FakeEl} */ (page.container.querySelector('.document-card__title'));
    const at = (/** @type {number} */ w) => ({ env: { ...DESKTOP, containers: { 'document-card': w } } });
    assert.deepEqual([css.value(title, '-webkit-line-clamp', at(180)), css.value(title, 'line-clamp', at(180)), css.value(title, 'font-size', at(180))],
      ['3', '3', token('--type-secondary')], 'unter 12rem: kleiner, bis zu drei Zeilen');
    assert.equal(css.value(title, '-webkit-line-clamp', at(260)), '2', 'breit bleiben es zwei');
  });
});

test('Mehrfachauswahl ist opt-in, ihre Leiste ist die Pille der Shell: ohne Wahl nur der Ausstieg, Loeschen fragt in der Pille', async () => {
  await withDocuments({ documents: DOCS }, async (page) => {
    const pill = () => /** @type {FakeEl | null} */ (page.doc.querySelector('.list-bulkbar'));
    const labels = () => [...(pill()?.querySelectorAll('.list-bulkbar__action') ?? [])].map((el) => el.textContent?.trim());
    const menuItem = (/** @type {string} */ action) => /** @type {FakeEl} */ (page.container.querySelector(`#documents-tools-menu [data-action="${action}"]`));
    assert.equal(pill(), null, 'ausserhalb der Auswahl keine Pille');
    assert.equal(page.container.querySelectorAll('.select-circle, .documents-selectbar').length, 0, 'keine Kreise, keine eigene Leiste');
    assert.deepEqual([menuItem('select-all').hidden, menuItem('select-archive').hidden], [true, true], 'Sammelwege nur waehrend der Auswahl');
    await page.tap('#documents-tools-menu [data-action="enter-select"]');
    assert.equal(pill()?.querySelector('.list-bulkbar__subject')?.textContent, 'documents.selectCount{"count":0}');
    assert.deepEqual(labels(), ['documents.selectDone'], 'ohne Dokument nur der Ausstieg');
    assert.deepEqual([menuItem('select-all').hidden, menuItem('select-archive').hidden, menuItem('select-archive').disabled], [false, false, true], 'Archivieren braucht eine Wahl');
    await page.tap('.document-row [data-select-id="1"]');
    assert.equal(labels().length, 3, `Verschieben, Loeschen, Fertig: ${labels().join(',')}`);
    assert.equal(labels().at(-1), 'documents.selectDone', 'der sichtbare Ausstieg steht zuletzt');
    assert.equal(menuItem('select-archive').disabled, false);
    const del = /** @type {FakeEl} */ ([...(pill()?.querySelectorAll('.list-bulkbar__action') ?? [])].find((el) => el.textContent?.includes('common.delete')));
    assert.equal(del.querySelector('.list-bulkbar__action-count')?.textContent, '1', 'Loeschen traegt die Zahl');
    del.click();
    await settle();
    assert.equal(pill()?.querySelector('.list-bulkbar__subject')?.textContent, 'documents.bulkDeleteConfirm{"count":1}', 'die Rueckfrage steht in der Pille, kein Modal');
    assert.equal(pill()?.querySelector('.list-bulkbar__detail')?.textContent, 'documents.bulkDeleteConfirmDetail', 'samt dem Satz, dass es keinen Papierkorb gibt');
    assert.equal(page.opened.length, 0);
    // Abbrechen, Fertig - und danach zeichnet jede Filterwahl ohne Pille.
    /** @type {FakeEl} */ ([...(pill()?.querySelectorAll('button') ?? [])].find((el) => el.textContent?.trim() === 'common.cancel')).click();
    await settle();
    /** @type {FakeEl} */ ([...(pill()?.querySelectorAll('.list-bulkbar__action') ?? [])].find((el) => el.textContent?.includes('documents.selectDone'))).click();
    await settle();
    assert.equal(pill()?.children.length ?? 0, 0, 'Fertig raeumt die Pille');
    await page.tap('#documents-category [data-category="insurance"]');
    await page.search('police');
    assert.equal(pill()?.children.length ?? 0, 0, 'ausserhalb der Auswahl zeichnet kein Filter die Pille zurueck');
  });
  await withDocuments({ documents: [], archived: DOCS.map((doc) => ({ ...doc, status: 'archived' })) }, async (page) => {
    await page.tap('#documents-status [data-tab-id="archived"]');
    await page.tap('#documents-tools-menu [data-action="enter-select"]');
    assert.equal(page.container.querySelector('#documents-tools-menu [data-action="select-archive"] span')?.textContent, 'documents.restoreAction', 'im Archiv heisst es Wiederherstellen');
  });
});

// ---------------------------------------------------------------------------
// Kopf und Auswahl unter 1024px: Ansicht, Ordner-Chip, Kategorie-Gruppe
// ---------------------------------------------------------------------------

const TABLET = { ...DESKTOP, viewport: 900 };

test('Liste ist der Standard, der Ansichtsumschalter ist das Kanon-Segment ohne eigene Pille, der FAB traegt ein Plus', async () => {
  await withDocuments({ documents: DOCS }, async (page) => {
    assert.ok(page.container.querySelector('.document-row') && !page.container.querySelector('.document-card'), 'ohne gespeicherte Wahl die Liste');
    const toggle = /** @type {FakeEl} */ (page.container.querySelector('.documents-view-toggle'));
    assert.deepEqual([toggle.classList.contains('segmented'), toggle.classList.contains('segmented--icons'), toggle.getAttribute('role')], [true, true, 'group']);
    const items = [...toggle.querySelectorAll('.documents-view-toggle__btn')].map((el) => `${el.dataset.view}:${el.classList.contains('segmented__item')}:${el.classList.contains('is-active')}:${el.getAttribute('aria-pressed')}`);
    assert.deepEqual(items, ['grid:true:false:false', 'list:true:true:true']);
    for (const el of [toggle, ...toggle.querySelectorAll('.documents-view-toggle__btn')]) {
      for (const prop of ['background-color', 'box-shadow', 'border-radius', 'padding-top', 'width', 'height']) {
        assert.equal(css.value(/** @type {FakeEl} */ (el), prop, { env: DESKTOP }), null, `${el.className}: keine eigene ${prop} - Pille und Hoehe kommen aus panel.css`);
      }
    }
    const btn = /** @type {FakeEl} */ (toggle.querySelector('.documents-view-toggle__btn'));
    // Aussen so hoch wie ein Kopfknopf: panel.css zieht Naht und Rand vom Ziel ab.
    const seams = (/** @type {string} */ target) => `calc(${target} - 4 * ${token('--space-px')})`;
    assert.equal(sheet('panel.css').value(btn, 'min-height', { env: PHONE }), seams(token('--target-base')), 'am Finger');
    assert.equal(sheet('panel.css').value(btn, 'min-height', { env: DESKTOP }), seams(token('--target-md')), 'am Zeiger');
    assert.equal(page.doc.querySelector('#fab-new-document i')?.getAttribute('data-lucide'), 'plus');
    await page.tap('.documents-view-toggle__btn[data-view="grid"]');
    assert.equal(page.stage.localStore.getItem('yuvomi-documents-view'), 'grid', 'die Wahl wird gemerkt');
    await page.tap('.documents-view-toggle__btn[data-view="list"]');
  });
});

test('Datum und Groesse stehen schmal VOR der Kategorie - die nennt das Zeichen am Zeilenanfang schon', async () => {
  await withDocuments({ documents: [documentRow({ id: 1, name: 'Police', category: 'insurance' })] }, async (page) => {
    const meta = [...(page.container.querySelector('.document-row__meta')?.children ?? [])];
    const stats = meta.findIndex((el) => el.classList.contains('document-row__meta-stats'));
    const category = meta.findIndex((el) => el.querySelector('i')?.getAttribute('data-lucide') === 'shield-check');
    assert.ok(stats >= 0 && category > stats, `Reihenfolge: ${meta.map((el) => el.className || el.querySelector('i')?.getAttribute('data-lucide')).join(',')}`);
  });
});

test('Luft unter der Filterleiste, und der Ordnername bekommt in der Leiste genug Breite fuer eine Zeile', async () => {
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const layout = /** @type {FakeEl} */ (page.container.querySelector('.documents-browser-layout'));
    assert.equal(css.value(layout, 'padding-top', { env: DESKTOP }), token('--space-4'), 'Ordnerspalte und erste Reihe beginnen nicht auf der Trennlinie');
    // Die Breite, die dem Namen bleibt, aus den Werten am gezeichneten Ordner.
    const rowCss = sheet('list-row.css');
    const at = { env: DESKTOP };
    const len = (/** @type {string | null} */ v) => px(String(v));
    const rail = Number(/^minmax\(\s*[\d.]+px\s*,\s*([\d.]+)px\s*\)/.exec(String(css.value(layout, 'grid-template-columns', at)))?.[1]);
    assert.ok(rail > 0, 'Leistenbreite lesbar');
    const item = /** @type {FakeEl} */ (page.container.querySelector('#documents-folder-browser [data-folder-select="10"]')?.closest('.documents-folder-item'));
    const value = (/** @type {FakeEl} */ el, /** @type {string} */ prop) => css.value(el, prop, at) ?? rowCss.value(el, prop, at);
    const padStart = len(value(item, 'padding-inline-start'));
    const padEnd = len(value(item, 'padding-inline-end'));
    const gap = len(value(item, 'column-gap') ?? value(item, 'gap'));
    const twisty = len(value(/** @type {FakeEl} */ (item.querySelector('.documents-folder-item__twisty')), 'inline-size'));
    const kebab = /** @type {FakeEl} */ (item.querySelector('.documents-folder-item__menu'));
    const menu = len(value(kebab, 'width')) + len(value(kebab, 'margin-right') ?? '0px');
    const select = /** @type {FakeEl} */ (item.querySelector('.documents-folder-item__select'));
    const selectGap = len(value(select, 'gap'));
    const svg = /** @type {FakeEl} */ (parseHtml('<span class="documents-folder-item__icon"><svg></svg></span>').querySelector('svg'));
    const icon = len(css.value(svg, 'width', at));
    const count = len(value(/** @type {FakeEl} */ (item.querySelector('.documents-folder-item__count')), 'min-width'));
    const name = rail - padStart - twisty - 2 * gap - menu - padEnd - icon - count - 2 * selectGap;
    assert.ok(name >= 113, `dem Ordnernamen bleiben ${name}px, „Versicherungen" braucht 113px - er bricht um`);
  });
});

test('unter 1024px ist der Ordner-Umschalter der erste Chip der Filterzeile und klappt Ordner UND Kategorien auf', async () => {
  await withDocuments({ documents: DOCS, folders: FOLDERS }, async (page) => {
    const track = /** @type {FakeEl} */ (page.container.querySelector('.documents-filters__chips'));
    const chip = /** @type {FakeEl} */ (track.querySelector('#documents-folder-toggle'));
    assert.equal(track.children[0] === chip, true, 'als erster Chip');
    assert.equal(page.container.querySelectorAll('#documents-folder-toggle').length, 1, 'genau EIN Ausloeser');
    assert.deepEqual([chip.classList.contains('filter-chip'), chip.classList.contains('filter-chip--sm'), chip.getAttribute('aria-expanded'), chip.getAttribute('aria-controls')],
      [true, true, 'false', 'documents-folder-browser documents-category-browser']);
    const aside = /** @type {FakeEl} */ (page.container.querySelector('.documents-folder-browser'));
    const cats = /** @type {FakeEl} */ (aside.querySelector('#documents-category-browser'));
    const folders = /** @type {FakeEl} */ (aside.querySelector('#documents-folder-browser'));
    assert.ok([...aside.querySelectorAll('ul')].indexOf(folders) < [...aside.querySelectorAll('ul')].indexOf(cats), 'Ordner zuerst, dann Kategorien');
    assert.deepEqual([cats.getAttribute('aria-labelledby'), cats.classList.contains('row-carrier')], ['documents-category-browser-title', true]);
    // Wo was steht: Desktop die Spalte und die Chips, Tablet der Chip, Telefon die Gruppe.
    assert.equal(css.value(chip, 'display', { env: DESKTOP }), 'none', 'am Desktop kein Ordner-Chip - dort steht die Spalte');
    assert.equal(css.value(chip, 'display', { env: TABLET }), 'inline-flex');
    assert.equal(css.value(aside, 'display', { env: TABLET }), 'none', 'zugeklappt belegt die Auswahl keine Zeile');
    assert.equal(css.value(cats, 'display', { env: TABLET }), 'none', 'ab 768px keine Kategorie-Gruppe - dort stehen die Chips');
    const categoryChips = /** @type {FakeEl} */ (page.container.querySelector('#documents-category'));
    assert.equal(css.value(categoryChips, 'display', { env: PHONE }), 'none', 'am Telefon weichen die Kategorie-Chips');
    chip.click();
    await settle();
    assert.deepEqual([chip.getAttribute('aria-expanded'), aside.classList.contains('documents-folder-browser--open')], ['true', true]);
    assert.notEqual(css.value(aside, 'display', { env: PHONE }), 'none', 'aufgeklappt steht die Auswahl');
    assert.equal(css.value(cats, 'display', { env: PHONE }), 'block', 'samt Kategorie-Gruppe');
    // Die Gruppe filtert wie der Chip, zaehlt unter der Suche und klappt zu.
    const catCount = (/** @type {string} */ id) => cats.querySelector(`[data-category="${id}"] .documents-folder-item__count`)?.textContent;
    assert.deepEqual([catCount('insurance'), catCount('vehicle')], ['2', '1']);
    await page.search('hausrat');
    assert.deepEqual([catCount('insurance'), catCount('vehicle')], ['1', '0'], 'die Suche frischt die Zaehler der Gruppe mit auf');
    await page.search('');
    /** @type {FakeEl} */ (cats.querySelector('[data-category="vehicle"]')).click();
    await settle();
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Kfz-Schein']);
    assert.deepEqual([chip.getAttribute('aria-expanded'), chip.hasAttribute('data-category-active')], ['false', true], 'gewaehlt: zu, und der Chip zeigt die Wahl');
    await page.tap('#documents-category [data-category=""]');
    await page.tap('#documents-folder-browser [data-folder-select="10"]');
    await page.tap('#documents-folder-browser [data-folder-select="11"]');
    assert.equal(chip.hasAttribute('data-folder-active'), true, 'ein gewaehlter Ordner zeigt sich am Chip');
    assert.equal(chip.querySelector('.documents-folder-browser__toggle-label')?.textContent, 'Auto');
    await page.tap('#documents-folder-browser [data-folder-select=""]');
  });
});

test('im Raster nimmt der Leerzustand die ganze Breite, und ein einzeiliger Titel haelt die zweite Zeile frei', async () => {
  await inGrid({ documents: DOCS }, async (page) => {
    const title = /** @type {FakeEl} */ (page.container.querySelector('.document-card__title'));
    assert.equal(css.value(title, 'min-block-size', { env: DESKTOP }), '2lh');
    await page.search('nichtsda');
    const empty = /** @type {FakeEl} */ (page.container.querySelector('.documents-list--grid > .documents-empty-state'));
    assert.ok(empty, 'der Leerzustand steht im Raster');
    assert.equal(css.value(empty, 'grid-column-start', { env: DESKTOP }) ?? css.value(empty, 'grid-column', { env: DESKTOP }), '1');
    assert.equal(css.value(empty, 'grid-column-end', { env: DESKTOP }), '-1');
    await page.search('');
  });
});

// ---------------------------------------------------------------------------
// Person, Vorlauf, ?open=, Rueckgaengig
// ---------------------------------------------------------------------------

test('der Personenfilter ist EIN Chip mit Menue nach Bestand, gilt fuer Liste und Fristen und kommt beim Zuruecksetzen mit', async () => {
  const people = [
    documentRow({ id: 41, name: 'Pass Ada', original_name: 'pa.pdf', subject_user_id: 1, subject_name: 'Ada', expires_at: '2026-10-01' }),
    documentRow({ id: 42, name: 'Pass Bo', original_name: 'pb.pdf', subject_user_id: 2, subject_name: 'Bo', expires_at: '2026-10-02' }),
    documentRow({ id: 43, name: 'Mietvertrag', original_name: 'mv.pdf' }),
  ];
  await withDocuments({ documents: DOCS, now: '2026-09-25T10:00:00' }, async (page) => {
    assert.equal(page.container.querySelector('#documents-person-filter')?.children.length, 0, 'ohne Person an einem Dokument kein Chip');
  });
  await withDocuments({ documents: people, archived: [documentRow({ id: 44, name: 'Altvertrag', original_name: 'av.pdf', status: 'archived' })], now: '2026-09-25T10:00:00' }, async (page) => {
    const host = /** @type {FakeEl} */ (page.container.querySelector('#documents-person-filter'));
    const chip = /** @type {FakeEl} */ (host.querySelector('.filter-chip'));
    assert.deepEqual([host.querySelectorAll('.filter-chip').length, chip.getAttribute('popovertarget'), chip.getAttribute('aria-haspopup')], [1, 'documents-person-menu', 'menu'], 'EIN Chip, kein Chip je Person');
    const menu = /** @type {FakeEl} */ (host.querySelector('#documents-person-menu'));
    const choices = () => [...menu.querySelectorAll('[data-person-choice]')].map((el) => `${el.getAttribute('data-person-choice')}:${el.getAttribute('role')}:${el.getAttribute('aria-checked')}`);
    assert.deepEqual(choices(), [':menuitemradio:true', '1:menuitemradio:false', '2:menuitemradio:false']);
    await page.tap('#documents-person-menu [data-person-choice="2"]');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Pass Bo'], 'die Liste folgt der Person');
    assert.equal(page.container.querySelector('#documents-expiring-filter .filter-chip__count')?.textContent, '1', 'der Fristen-Zaehler auch');
    const again = /** @type {FakeEl} */ (page.container.querySelector('#documents-person-filter .filter-chip'));
    assert.deepEqual([again.classList.contains('filter-chip--active'), again.getAttribute('aria-label')], [true, 'documents.personFilterLabel: Bo']);
    // Die gewaehlte Person bleibt im Archiv stehen; ohne Treffer dort ist sie
    // ein aktiver Filter, und Zuruecksetzen nimmt sie mit.
    await page.tap('#documents-status [data-tab-id="archived"]');
    assert.equal(page.container.querySelectorAll('.document-row').length, 0);
    assert.equal(page.container.querySelector('#documents-person-filter .filter-chip')?.classList.contains('filter-chip--active'), true, 'die Wahl bleibt, sonst gaebe es keinen Weg zurueck');
    const reset = /** @type {FakeEl} */ (page.container.querySelector('#documents-empty-reset'));
    assert.ok(reset, 'die Person zaehlt als aktiver Filter');
    reset.click();
    await settle();
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Altvertrag'], 'Zuruecksetzen nimmt die Person mit');
    await page.tap('#documents-status [data-tab-id="active"]');
  });
});

test('Chip, Filter und Zeile lesen den Ablauf ueber den Vorlauf des Dokuments', async () => {
  // 40 Tage bis zum Ablauf: mit dem Standard (30) noch keine Frist, mit 60
  // Tagen Vorlauf schon - in Zeile, Zaehler und Filter gleich.
  const docs = [
    documentRow({ id: 51, name: 'Standard', original_name: 's.pdf', expires_at: '2026-11-04' }),
    documentRow({ id: 52, name: 'Frueh', original_name: 'fr.pdf', expires_at: '2026-11-04', expiry_reminder_days: 60 }),
  ];
  await withDocuments({ documents: docs, now: '2026-09-25T10:00:00' }, async (page) => {
    const badge = (/** @type {string} */ id) => Boolean(page.container.querySelector(`.document-row[data-id="${id}"] .doc-badge--expiring`));
    assert.deepEqual([badge('51'), badge('52')], [false, true], 'die Zeile');
    assert.equal(page.container.querySelector('#documents-expiring-filter .filter-chip__count')?.textContent, '1', 'der Zaehler');
    await page.tap('#documents-expiring-filter [data-expiring-toggle]');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Frueh'], 'der Filter');
    await page.tap('#documents-expiring-filter [data-expiring-toggle]');
  });
});

test('?open= oeffnet das Dokument aus der Kachel im Betrachter', async () => {
  await withDocuments({ documents: DOCS, route: '/documents?open=3' }, async (page) => {
    assert.equal(page.opened.length, 1, 'genau ein Betrachter');
    assert.match(JSON.stringify(page.opened[0]), /Arztbrief/, 'fuer das verlinkte Dokument');
  });
  await withDocuments({ documents: DOCS, route: '/documents?open=99' }, async (page) => {
    assert.equal(page.opened.length, 0, 'ein unbekanntes Dokument oeffnet nichts');
  });
});

test('die Seite wird verlassen, waehrend die geloeschte Zeile einklappt - in die abgehaengte Seite wird nichts gezeichnet (#3192)', async () => {
  for (const leave of [true, false]) {
    /** @type {string[]} */
    const collapsing = [];
    /** @type {any} */
    let shown = null;
    await withDocuments({ documents: DOCS, hooks: {
      __motionStub: (/** @type {string} */ name) => {
        if (name !== 'collapseRow') return;
        collapsing.push(name);
        if (leave) shown.container.remove();
      },
    } }, async (page) => {
      shown = page;
      const before = page.container.querySelectorAll('.document-row').length;
      /** @type {FakeEl} */ (page.container.querySelector('.document-row[data-id="1"] [data-action="menu"]')).click();
      await settle();
      /** @type {FakeEl} */ (page.doc.body.querySelector('#documents-context-menu [data-action="delete"]')).click();
      await settle(20);
      assert.equal(collapsing.length, 1, 'die Zeile klappt ein');
      assert.equal(page.container.querySelectorAll('.document-row').length, leave ? before : before - 1,
        leave ? 'die verlassene Seite wurde neu gezeichnet' : 'ohne Verlassen zeichnet die Liste neu');
    });
  }
});

test('Rueckgaengig nach dem Loeschen stellt die Sortierung der Liste wieder her, nicht die Namensfolge', async () => {
  const docs = [
    documentRow({ id: 61, name: 'Zebra', original_name: 'z.pdf', updated_at: '2026-09-03T10:00:00' }),
    documentRow({ id: 62, name: 'Apfel', original_name: 'ap.pdf', updated_at: '2026-09-02T10:00:00' }),
    documentRow({ id: 63, name: 'Mango', original_name: 'mg.pdf', updated_at: '2026-09-01T10:00:00' }),
  ];
  /** @type {any[]} */
  const undos = [];
  await withDocuments({ documents: docs, hooks: { __undoStub: (/** @type {any} */ opts) => undos.push(opts) } }, async (page) => {
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Zebra', 'Apfel', 'Mango'], 'Neueste zuerst');
    /** @type {FakeEl} */ (page.container.querySelector('.document-row[data-id="62"] [data-action="menu"]')).click();
    await settle();
    /** @type {FakeEl} */ (page.doc.body.querySelector('#documents-context-menu [data-action="delete"]')).click();
    await settle(20);
    assert.equal(undos.length, 1, 'das Loeschen ist rueckgaengig zu machen');
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Zebra', 'Mango']);
    undos[0].restore();
    await settle();
    assert.deepEqual(texts(page.container, '.document-row__title'), ['Zebra', 'Apfel', 'Mango'], 'zurueck an seinen Platz, nicht nach Namen');
  });
});

test('die Probe auf die andere Ansicht schluckt eine API-Antwort, aber keinen Programmierfehler', async () => {
  const apiError = Object.assign(new Error('offline'), { name: 'ApiError', status: 503 });
  await withDocuments({ documents: DOCS, answers: { '/documents?status=archived': () => { throw apiError; } } }, async (page) => {
    await page.search('kassenbon');
    await settle(20);
    assert.equal(page.container.querySelector('#documents-empty-other-status'), null, 'ohne Antwort kein Angebot');
    assert.ok(page.container.querySelector('#documents-list .empty-state, #documents-list [class*="empty"]'), 'der Leerzustand der Suche steht');
    await page.search('');
  });
  const loose = await looseRejections(() => withDocuments({ documents: DOCS, answers: { '/documents?status=archived': () => { throw new TypeError('kaputt'); } } }, async (page) => {
    await page.search('kassenbon');
    await settle(20);
    await page.search('');
  }));
  assert.equal(loose.some((reason) => reason instanceof TypeError), true, 'ein Programmierfehler bleibt sichtbar');
});

// ---------------------------------------------------------------------------
// Was die Vorlagen beim Neuzeichnen tragen (Dokumente 2c-1: lit-html). Der
// Tipp im Auswahlmodus und der Chip schalten Klassen auch direkt; diese Faelle
// zeichnen danach neu und messen, was die Vorlage selbst setzt.
// ---------------------------------------------------------------------------

test('neu gezeichnet traegt die Auswahl Kreis, Namen und Markierung - in Zeile und Karte', async () => {
  await withDocuments({ documents: DOCS }, async (page) => {
    await page.tap('#documents-tools-menu [data-action="enter-select"]');
    await page.tap('.document-row [data-select-id="1"]');
    await page.search('police');
    const row = /** @type {FakeEl} */ (page.container.querySelector('.document-row[data-id="1"]'));
    const circle = /** @type {FakeEl} */ (row.querySelector('[data-select-id="1"]'));
    assert.deepEqual([row.classList.contains('is-selected'), circle.classList.contains('select-circle--on'), circle.getAttribute('aria-pressed')], [true, true, 'true'], 'die Zeile aus der Vorlage');
    assert.equal(circle.getAttribute('aria-label'), 'documents.selectDocument{"name":"Police Hausrat"}', 'der Kreis nennt sein Dokument');
    assert.equal(page.container.querySelector('.document-row[data-id="4"]')?.classList.contains('is-selected'), false, 'nur das gewaehlte');
    await page.tap('.documents-view-toggle__btn[data-view="grid"]');
    const card = /** @type {FakeEl} */ (page.container.querySelector('.document-card[data-id="1"]'));
    assert.deepEqual([card.classList.contains('is-selected'), card.querySelector('[data-select-id="1"]')?.classList.contains('select-circle--on')], [true, true], 'die Karte aus der Vorlage');
    await page.tap('.documents-view-toggle__btn[data-view="list"]');
  });
});

test('eine gespeicherte Rasterwahl steht beim Aufbau gedrueckt im Segment', async () => {
  await withDocuments({ documents: DOCS }, async (page) => {
    // Die Wahl liest state.ts beim Laden des Moduls; hier steht sie im Zustand, und die Seite baut neu auf.
    page.state.view = 'grid';
    const { render } = await import('../public/pages/documents/index.ts');
    await render(/** @type {any} */ (page.container), { user: /** @type {any} */ ({ id: 1, role: 'admin', display_name: 'Ada' }) });
    await settle(40);
    const pressed = [...page.container.querySelectorAll('.documents-view-toggle__btn')].map((el) => `${el.dataset.view}:${el.getAttribute('aria-pressed')}`);
    assert.deepEqual(pressed, ['grid:true', 'list:false']);
    await page.tap('.documents-view-toggle__btn[data-view="list"]');
  });
});

test('in der Karte steht die Glyphe als Platzhalter vor dem Vorschaubild - lokal wie bei Paperless', async () => {
  const dms = documentRow({ id: 7, name: 'Scan', original_name: 's.pdf', storage_backend: 'dms', dms_account_id: 3, dms_provider: 'paperless' });
  await withDocuments({ documents: [dms, DOCS[0]] }, async (page) => {
    await page.tap('.documents-view-toggle__btn[data-view="grid"]');
    const media = /** @type {FakeEl} */ (page.container.querySelector('.document-card[data-id="7"] .document-card__media'));
    const glyph = /** @type {FakeEl} */ (media.querySelector('.document-thumb__glyph[data-thumb-icon]'));
    assert.ok(glyph?.querySelector('i[data-lucide]'), 'die Glyphe im Platzhalter');
    assert.equal(media.querySelector('img.document-thumb__img')?.getAttribute('src'), '/api/v1/documents/7/thumbnail');
    const local = /** @type {FakeEl} */ (page.container.querySelector('.document-card[data-id="1"] .document-card__media'));
    assert.ok(local.querySelector('.document-thumb__glyph[data-thumb-icon] i[data-lucide]'), 'die lokale PDF: die Glyphe, die ihr Bild spaeter verdeckt');
    assert.equal(local.querySelector('img'), null, 'ihr Bild bringt erst wireLocalThumbs()');
    await page.tap('.documents-view-toggle__btn[data-view="list"]');
  });
});

test('im Raster bekommen Drive-Bilder und -PDFs eine Vorschau wie lokale, WebDAV bleibt bei der Glyphe (#2061)', async () => {
  const stored = (/** @type {Record<string, unknown>} */ over) => documentRow({ storage_provider: 'external', ...over });
  const drive = stored({ id: 7, name: 'Scan', original_name: 's.pdf', storage_backend: 'google_drive' });
  const text = stored({ id: 8, name: 'Notiz', original_name: 'n.txt', mime_type: 'text/plain', storage_backend: 'google_drive' });
  const dav = stored({ id: 9, name: 'Plan', original_name: 'p.pdf', storage_backend: 'webdav' });
  await withDocuments({ documents: [drive, text, dav] }, async (page) => {
    await page.tap('.documents-view-toggle__btn[data-view="grid"]');
    const media = (/** @type {number} */ id) => /** @type {FakeEl} */ (page.container.querySelector(`.document-card[data-id="${id}"] .document-card__media`));
    assert.deepEqual([7, 8, 9].map((id) => media(id).hasAttribute('data-local-thumb')), [true, false, false]);
    assert.ok(media(7).querySelector('.document-thumb__glyph[data-thumb-icon]'), 'die Glyphe, bis das Bild da ist');
    assert.equal(page.container.querySelector('.document-card__media img'), null, 'kein <img>, das selbst eine Route anfragt');
    await page.tap('.documents-view-toggle__btn[data-view="list"]');
  });
});

test('Kategorie- und Fristen-Chip tragen ihre Wahl aus der Vorlage, der Ordner-Chip nennt Ordner und Kategorie', async () => {
  const expiring = documentRow({ id: 9, name: 'Ausweis', original_name: 'aw.pdf', category: 'insurance', folder_id: 10, folder_name: 'Versicherungen', expires_at: '2026-10-01' });
  await withDocuments({ documents: [...DOCS, expiring], folders: FOLDERS, now: '2026-09-25T10:00:00' }, async (page) => {
    await page.tap('#documents-category [data-category="insurance"]');
    const chip = /** @type {FakeEl} */ (page.container.querySelector('#documents-category [data-category="insurance"]'));
    assert.deepEqual([chip.getAttribute('aria-pressed'), page.container.querySelector('#documents-category [data-category="vehicle"]')?.getAttribute('aria-pressed')], ['true', 'false']);
    const facet = /** @type {FakeEl} */ (page.container.querySelector('#documents-folder-chip-facet'));
    assert.notEqual(facet.querySelector('.documents-folder-chip__facet-name')?.textContent?.trim() ?? '', '', 'die Kategorie mit Namen');
    assert.equal(facet.textContent?.includes('·'), false, 'ohne Ordner kein Trenner');
    await page.tap('#documents-folder-browser [data-folder-select="10"]');
    assert.equal(page.container.querySelector('#documents-folder-chip-facet')?.textContent?.includes('·'), true, 'hinter dem Ordner der Trenner');
    await page.tap('#documents-expiring-filter [data-expiring-toggle]');
    const toggle = /** @type {FakeEl} */ (page.container.querySelector('#documents-expiring-filter [data-expiring-toggle]'));
    assert.deepEqual([toggle.classList.contains('filter-chip--active'), toggle.getAttribute('aria-pressed')], [true, 'true']);
    await page.tap('#documents-expiring-filter [data-expiring-toggle]');
    await page.tap('#documents-folder-browser [data-folder-select=""]');
    await page.tap('#documents-category [data-category=""]');
  });
});

test('der gewaehlte Personen-Chip zeigt den Avatar der Person statt des Zeichens', async () => {
  const people = [
    documentRow({ id: 41, name: 'Pass Ada', original_name: 'pa.pdf', subject_user_id: 1, subject_name: 'Ada' }),
    documentRow({ id: 42, name: 'Pass Bo', original_name: 'pb.pdf', subject_user_id: 2, subject_name: 'Bo' }),
  ];
  // Der Loader ersetzt renderAvatarStack durch einen Haken; hier zeichnet er eine Scheibe.
  const hooks = { __renderAvatarStack: (/** @type {{ display_name: string }[]} */ users) => `<span class="avatar-stack">${users[0].display_name}</span>` };
  await withDocuments({ documents: people, hooks }, async (page) => {
    await page.tap('#documents-person-menu [data-person-choice="2"]');
    const chip = /** @type {FakeEl} */ (page.container.querySelector('#documents-person-filter .filter-chip'));
    const avatar = /** @type {FakeEl} */ (chip.querySelector('span[aria-hidden="true"]'));
    assert.equal(avatar?.querySelector('.avatar-stack')?.textContent, 'Bo', 'der Avatar der gewaehlten Person steht im Chip');
    assert.equal(chip.querySelector('[data-lucide="user-round"]'), null);
    await page.tap('#documents-person-menu [data-person-choice=""]');
  });
});

test('der gewaehlte Personen-Chip traegt im Archiv die Mitglieds-, nicht die Ersatzfarbe (#3190)', async () => {
  const people = [
    documentRow({ id: 41, name: 'Pass Bo', original_name: 'pb.pdf', subject_user_id: 2, subject_name: 'Bo' }),
  ];
  /** @type {{ color: unknown }[]} */
  const seen = [];
  // Der Loader ersetzt renderAvatarStack durch einen Haken; hier merkt er sich nur die Farbe.
  const hooks = { __renderAvatarStack: (/** @type {{ color: unknown }[]} */ users) => { seen.push(users[0]); return '<span class="avatar-stack"></span>'; } };
  await withDocuments({
    documents: people,
    archived: [documentRow({ id: 44, name: 'Altvertrag', original_name: 'av.pdf', status: 'archived' })],
    members: [{ id: 1, display_name: 'Ada', role: 'admin' }, { id: 2, display_name: 'Bo', role: 'member', avatar_color: '#34C759' }],
    hooks,
  }, async (page) => {
    await page.tap('#documents-person-menu [data-person-choice="2"]');
    // Im Archiv kommt Bo nicht mehr aus documentSubject(), sondern als rohes
    // state.members-Objekt mit avatar_color statt color (facets.ts, #3190).
    await page.tap('#documents-status [data-tab-id="archived"]');
    assert.equal(page.container.querySelector('#documents-person-filter .filter-chip')?.classList.contains('filter-chip--active'), true, 'die Wahl bleibt');
    assert.equal(seen.at(-1)?.color, '#34C759', 'die Farbe des Mitglieds, nicht die Ersatzfarbe');
    await page.tap('#documents-status [data-tab-id="active"]');
  });
});

test('der Statuswechsel zeigt das Skelett, bis die andere Liste da ist', async () => {
  /** @type {(value: unknown) => void} */
  let release = () => {};
  const pending = new Promise((resolve) => { release = resolve; });
  await withDocuments({ documents: DOCS, answers: { '/documents?status=archived': () => pending } }, async (page) => {
    /** @type {FakeEl} */ (page.container.querySelector('#documents-status [data-tab-id="archived"]')).click();
    await settle(5);
    const list = /** @type {FakeEl} */ (page.container.querySelector('#documents-list'));
    assert.deepEqual([list.getAttribute('aria-busy'), list.querySelectorAll('.skeleton-list').length], ['true', 1]);
    release({ data: [] });
    await settle(20);
    assert.equal(list.querySelector('.skeleton-list'), null, 'danach die Liste');
    await page.tap('#documents-status [data-tab-id="active"]');
  });
});

test('das Zeilen-Menue: Wiederherstellen im Archiv, An DMS senden nur fuer lokale Dokumente mit Konto', async () => {
  const menuOf = async (/** @type {any} */ page) => {
    /** @type {FakeEl} */ (page.container.querySelector('.document-row [data-action="menu"]')).click();
    await settle();
    return /** @type {FakeEl} */ (page.doc.body.querySelector('#documents-context-menu'));
  };
  const base = { is_admin: true, max_file_size: 5242880, allowed_mime_types: ['application/pdf'], active_upload_backend: 'local' };
  await withDocuments({ documents: DOCS, options: { ...base, dms_accounts: [{ id: 3, name: 'Paperless', provider: 'paperless' }] } }, async (page) => {
    const menu = await menuOf(page);
    assert.equal(menu.querySelector('[data-action="push-dms"]')?.textContent?.trim(), 'documents.pushToDms');
    const archive = /** @type {FakeEl} */ (menu.querySelector('[data-action="archive"]'));
    assert.deepEqual([archive.querySelector('i')?.getAttribute('data-lucide'), archive.textContent?.trim()], ['archive', 'documents.archiveAction']);
  });
  await withDocuments({ documents: [], archived: DOCS.map((doc) => ({ ...doc, status: 'archived' })) }, async (page) => {
    await page.tap('#documents-status [data-tab-id="archived"]');
    const menu = await menuOf(page);
    assert.equal(menu.querySelector('[data-action="push-dms"]'), null, 'ohne Konto kein DMS-Eintrag');
    const archive = /** @type {FakeEl} */ (menu.querySelector('[data-action="archive"]'));
    assert.deepEqual([archive.querySelector('i')?.getAttribute('data-lucide'), archive.textContent?.trim()], ['archive-restore', 'documents.restoreAction']);
    await page.tap('#documents-status [data-tab-id="active"]');
  });
});
