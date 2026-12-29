/**
 * Modul: Gemerkte Aufgaben-Filter und ihre Veraltung
 * Zweck: Ein gespeichertes Filter-Set nennt Werte, die spaeter verschwinden
 *        koennen - eine geloeschte Kategorie, ein umbenannter oder
 *        zusammengefuehrter Tag, ein entferntes Haushaltsmitglied. Der Chip bot
 *        sie weiter an, und ein Klick schrieb den toten Wert zurueck in die
 *        Abfrage: dauerhaft leere Liste, und ein Neuladen half nicht, weil der
 *        Wert im localStorage steht.
 *
 *        Bereinigt wird LESEND (D#984): eine Stelle statt eines Nachlaufs an
 *        jedem Aenderungspfad, und richtig auch dann, wenn die Aenderung in
 *        einem anderen Tab passiert ist. Der Speicher bleibt unangetastet -
 *        das prueft dieser Test ausdruecklich mit, denn ein Lesefilter, der
 *        sich ueber `saveRecentFilter` festschreibt, waere genau der Weg, den
 *        die Entscheidung ausgeschlossen hat.
 *
 *        Deckt ab:
 *          - alle DREI veraltbaren Achsen, nicht nur Kategorien
 *          - ein Set ohne Rest verschwindet ganz
 *          - der Speicher wird nicht umgeschrieben
 *          - nach einem Ladefehler wird NICHT gefiltert
 *          - Kopfregel mobil: „Filter (n)" zaehlt, das Blatt bietet an, was
 *            vorher in der Chipzeile stand, und zieht sich nach, ohne seine
 *            Knoten zu tauschen (die Lehre aus #1373); das Werkzeugmenue
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-task-filters.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf } from './lit-markup.js';
import { litDocument } from './lit-document.mjs';
import { parseHtml, select } from './fake-dom.js';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };

// In-Memory-`localStorage`: tasks.js greift direkt aufs globale Objekt zu.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};

const { __test: tasks } = await import('../public/pages/tasks/index.ts');
// Das Filterblatt baut seine Gruppen seit Phase 4 (2c) mit lit-html und gibt
// sie als Markup weiter (views/filters.ts, sheetMarkup): dafuer braucht es ein
// Dokument, im Browser `document`, hier das von lit-html.
globalThis.document ??= /** @type {any} */ (litDocument);

const KEY = 'yuvomi:recentTaskFilters:1';
const emptySet = { status: [], priority: [], assigned_to: [], category: [], tags: [] };

/** Setzt den Bestand, gegen den die gemerkten Sets geprueft werden. */
function withKnown({ categories = [], tags = [], users = [], loadError = null, fromCache = false } = {}) {
  store.clear();
  tasks.state.currentUserId = 1;
  tasks.state.categories = categories.map((key) => ({ key, name: key, sort_order: 0 }));
  tasks.state.allTags = tags.map((tag) => ({ tag, count: 1 }));
  tasks.state.users = users.map((id) => ({ id, display_name: `U${id}` }));
  tasks.state.loadError = loadError;
  tasks.state.metaStale = { users: fromCache, categories: fromCache, tags: fromCache };
}

const put = (...sets) => store.set(KEY, JSON.stringify(sets.map((s) => ({ ...emptySet, ...s }))));
const raw = () => JSON.parse(store.get(KEY));

test('eine geloeschte Kategorie wird nicht mehr angeboten, der Rest des Sets bleibt', () => {
  withKnown({ categories: ['haushalt'] });
  put({ status: ['open'], category: ['garten', 'haushalt'] });

  const [set] = tasks.getRecentFilters();
  assert.deepEqual(set.category, ['haushalt'], 'der tote Key faellt weg');
  assert.deepEqual(set.status, ['open'], 'was noch gilt, bleibt stehen');
});

test('dieselbe Veraltung trifft Tags und Zustaendige, nicht nur Kategorien', () => {
  // Der halbe Sweep waere hier die Falle: die Kategorie ist behandelt, Tag und
  // Person nicht - und beide kommen aus derselben Verwaltung.
  withKnown({ categories: ['haushalt'], tags: ['Garten'], users: [3] });
  put({ category: ['haushalt'], tags: ['garten', 'urlaub'], assigned_to: ['3', '9'] });

  const [set] = tasks.getRecentFilters();
  assert.deepEqual(set.tags, ['garten'], 'der Tag-Vergleich ignoriert die Schreibweise');
  assert.deepEqual(set.assigned_to, ['3'], 'das entfernte Mitglied faellt weg');
});

test('ein Set, von dem nichts uebrig bleibt, verschwindet ganz', () => {
  withKnown({ categories: ['haushalt'] });
  put({ category: ['garten'] }, { status: ['open'] });

  const sets = tasks.getRecentFilters();
  assert.equal(sets.length, 1, 'ein leeres Set waere eine Pille, die alles zuruecksetzt');
  assert.deepEqual(sets[0].status, ['open']);
});

test('Status und Prioritaet veralten nicht - sie sind Konstanten dieser Datei', () => {
  withKnown({});
  put({ status: ['open', 'done'], priority: ['high'] });

  const [set] = tasks.getRecentFilters();
  assert.deepEqual(set.status, ['open', 'done']);
  assert.deepEqual(set.priority, ['high']);
});

test('der Speicher wird nicht umgeschrieben - auch nicht beim naechsten Sichern', () => {
  withKnown({ categories: ['haushalt'] });
  put({ category: ['garten'] });

  // Lesen allein aendert nichts.
  tasks.getRecentFilters();
  assert.deepEqual(raw()[0].category, ['garten'], 'Lesen darf nicht schreiben');

  // Und ein neues Set schreibt die UNGEFILTERTE Liste fort. Liefe `save` ueber
  // den Lesefilter, waere der tote Key hier weg - Bereinigen beim Schreiben
  // durch die Hintertuer, und eine wieder angelegte Kategorie kaeme nie zurueck.
  tasks.saveRecentFilter({ ...emptySet, status: ['done'] });
  const keys = raw().flatMap((f) => f.category);
  assert.ok(keys.includes('garten'), 'der gemerkte Wert ueberlebt das Sichern');

  // Wird die Kategorie wieder angelegt, ist ihr Chip zurueck.
  tasks.state.categories.push({ key: 'garten', name: 'Garten', sort_order: 1 });
  assert.ok(tasks.getRecentFilters().some((f) => f.category.includes('garten')));
});

test('nach einem Ladefehler wird NICHT gefiltert', () => {
  // Im catch-Zweig von render() stehen users/categories/allTags auf []. Wuerde
  // „leer" als „gibt es nicht" gelesen, naehme ein Serverfehler dem Nutzer
  // saemtliche gemerkten Filter weg - und das dauerhaft aussehend.
  withKnown({ loadError: new Error('500') });
  put({ category: ['garten'], tags: ['urlaub'], assigned_to: ['9'] });

  const [set] = tasks.getRecentFilters();
  assert.deepEqual(set.category, ['garten']);
  assert.deepEqual(set.tags, ['urlaub']);
  assert.deepEqual(set.assigned_to, ['9']);
});

test('zwei Sets, die nach dem Beschneiden gleich aussehen, geben EIN Chip', () => {
  // Codex-Befund P2 zu PR #1072: `{Offen + Garten}` und `{Offen}` fallen
  // zusammen, sobald „Garten" geloescht ist. Zwei sicht- und verhaltensgleiche
  // Pillen nebeneinander sind keine Auswahl, sondern ein Fehler - und
  // `saveRecentFilter` kann die doppelte nicht verdraengen, weil es die
  // UNGEFILTERTEN Schluessel vergleicht und die sich noch unterscheiden.
  withKnown({ categories: ['haushalt'] });
  put({ status: ['open'], category: ['garten'] }, { status: ['open'] });

  const sets = tasks.getRecentFilters();
  assert.equal(sets.length, 1, 'die Dublette gehoert weg');
  assert.deepEqual(sets[0].status, ['open']);

  // Der Speicher bleibt trotzdem unangetastet: kommt „Garten" zurueck, sind es
  // wieder zwei verschiedene Sets.
  assert.equal(raw().length, 2, 'entdoppelt wird die ANSICHT, nicht der Speicher');
  tasks.state.categories.push({ key: 'garten', name: 'Garten', sort_order: 1 });
  assert.equal(tasks.getRecentFilters().length, 2);
});

test('gegen Referenzlisten aus dem Offline-Cache wird NICHT gefiltert', () => {
  // `/tasks` steht in `API_CACHE_WHITELIST` (sw.js), also auch
  // `/tasks/meta/options`. Offline antwortet `networkFirstApi` mit dem Cache
  // und Status 200 - `state.loadError` bleibt null, die Listen sehen echt aus
  // und sind beliebig alt (Codex-Befund P2 zu PR #1072).
  //
  // Beide Richtungen sind falsch: eine nach dem Cache-Zeitpunkt angelegte
  // Kategorie fehlt dort und versteckte ein gueltiges Chip, eine danach
  // geloeschte stuende noch drin und boete ein totes an. Offline gilt deshalb
  // dasselbe wie beim Ladefehler.
  withKnown({ categories: ['haushalt'], fromCache: true });
  put({ category: ['garten'], tags: ['urlaub'], assigned_to: ['9'] });

  const [set] = tasks.getRecentFilters();
  assert.deepEqual(set.category, ['garten'], 'der Cache darf kein Chip wegnehmen');
  assert.deepEqual(set.tags, ['urlaub']);
  assert.deepEqual(set.assigned_to, ['9']);

  // Sobald die Listen netzfrisch sind, greift die Bereinigung wieder.
  tasks.state.metaStale = { users: false, categories: false, tags: false };
  assert.equal(tasks.getRecentFilters().length, 0, 'netzfrisch wird wieder beschnitten');
});

test('refreshTags haelt fest, ob die neue Tag-Liste nachweislich frisch ist', async () => {
  // `/tasks/tags` faellt unter das `/tasks`-Praefix der Whitelist, kann also aus
  // dem Cache kommen; und schlaegt der Aufruf fehl, bleibt die ALTE Liste
  // stehen. Beide Male ist sie nicht mehr autoritativ, und `getRecentFilters`
  // darf nicht dagegen beschneiden (Codex-Befund P2 zu PR #1072, siebte Runde).
  withKnown({ tags: ['garten'] });

  globalThis.__apiStub = { getWithSource: async () => ({ data: { data: [{ tag: 'garten', count: 1 }] }, fromCache: false }) };
  await tasks.refreshTags();
  assert.equal(tasks.state.metaStale.tags, false, 'netzfrisch');

  globalThis.__apiStub = { getWithSource: async () => ({ data: { data: [] }, fromCache: true }) };
  await tasks.refreshTags();
  assert.equal(tasks.state.metaStale.tags, true, 'aus dem Cache');

  globalThis.__apiStub = { getWithSource: async () => { throw new Error('offline'); } };
  tasks.state.metaStale = { users: false, categories: false, tags: false };
  const vorher = tasks.state.allTags;
  await tasks.refreshTags();
  assert.equal(tasks.state.metaStale.tags, true, 'ein Fehlschlag laesst die alte Liste stehen');
  assert.equal(tasks.state.allTags, vorher, 'und die alte Liste bleibt wirklich stehen');

  // UND NUR DIE TAGS. Ueber Kategorien und Mitglieder sagt dieser Rundlauf
  // nichts - als EIN gemeinsames Flag erklaerte er sie faelschlich fuer frisch,
  // und das Beschneiden warf ein Chip weg, das es noch gibt.
  tasks.state.metaStale = { users: true, categories: true, tags: true };
  globalThis.__apiStub = { getWithSource: async () => ({ data: { data: [] }, fromCache: false }) };
  await tasks.refreshTags();
  assert.deepEqual(tasks.state.metaStale, { users: true, categories: true, tags: false },
    'eine frische Tag-Auffrischung sagt nichts ueber die anderen beiden Listen');

  delete globalThis.__apiStub;
});

test('eine stale Achse beschneidet nicht, die frischen schon', () => {
  // Der Kern der Aufteilung: gecachte Kategorien duerfen kein Kategorie-Chip
  // wegnehmen, waehrend frische Tags ihres sehr wohl beschneiden.
  withKnown({ categories: ['haushalt'], tags: ['garten'], users: [3] });
  tasks.state.metaStale = { users: false, categories: true, tags: false };
  put({ category: ['weg'], tags: ['weg'], assigned_to: ['9'] });

  const [set] = tasks.getRecentFilters();
  assert.deepEqual(set.category, ['weg'], 'die stale Kategorienliste faellt kein Urteil');
  assert.deepEqual(set.tags, [], 'die frische Tag-Liste beschneidet');
  assert.deepEqual(set.assigned_to, [], 'die frische Mitgliederliste ebenso');
});

test('ein Tag mit Komma kollidiert nicht mit zwei Tags', () => {
  // Codex-Befund P2 zu PR #1072, am Code nachgemessen: `normalizeTags`
  // splittet nur eine STRING-Eingabe an Kommas, ein Array-Element behaelt
  // seines (`normalizeTags(['a,b'])` -> `['a,b']`), und die Route nimmt
  // Arrays. Der Schluessel verband die Achse aber mit `,` - der eine Tag
  // `a,b` und die zwei Tags `a` und `b` ergaben denselben.
  //
  // Zwei Schaeden aus einer Ursache, und beide werden hier gemessen: die
  // Ansicht verbarg den einen Chip als Dublette, und `saveRecentFilter`
  // verdraengte beim Speichern den jeweils anderen.
  withKnown({ tags: ['a,b', 'a', 'b'] });
  put({ tags: ['a,b'] }, { tags: ['a', 'b'] });

  assert.equal(tasks.getRecentFilters().length, 2,
    'zwei verschiedene Filter, zwei Chips');

  // Und die Speicherseite: das eine Set darf das andere nicht verdraengen.
  store.clear();
  tasks.saveRecentFilter({ ...emptySet, tags: ['a,b'] });
  tasks.saveRecentFilter({ ...emptySet, tags: ['a', 'b'] });
  assert.equal(raw().length, 2, 'beide Sets stehen im Speicher');
});

test('derselbe Filter verdraengt sich weiterhin selbst', () => {
  // Die Gegenrichtung, ohne die der Fix nur "alles ist verschieden" hiesse:
  // dieselben Werte in anderer Reihenfolge und Schreibweise bleiben EIN Set.
  withKnown({ tags: ['garten', 'urlaub'] });
  store.clear();
  tasks.saveRecentFilter({ ...emptySet, tags: ['garten', 'urlaub'] });
  tasks.saveRecentFilter({ ...emptySet, tags: ['Urlaub', 'Garten'] });

  assert.equal(raw().length, 1, 'Reihenfolge und Schreibweise machen kein neues Set');
  assert.equal(tasks.getRecentFilters().length, 1);
});

// ---------------------------------------------------------------------------
// Kopfregel mobil (2026-09-26): „Filter (n)" im Kopf, die Filter im Blatt.
//
// Unter dem Kopf stand eine Chipzeile (aktive Filter, „Mir zugewiesen",
// „Geplante", Gruppierung) und darunter ein Inline-Panel. Mobil kostete das
// 54px unter einem 176px-Kopf, die erste Aufgabe stand bei y=287 (A3 P1-2);
// am Desktop lief das Panel 1156px ueber einer 720px-Liste (A3 P2-8). Jetzt
// traegt der Kopf EINEN Knopf mit der ZAHL der wirkenden Filter, und alles
// andere steht beschriftet im Filterblatt (utils/filter-sheet.ts).
//
// Gemessen wird, WAS Knopf und Blatt anbieten und dass ein Filterwechsel ein
// offenes Blatt nachzieht, ohne seine Knoten zu tauschen - der Fokus bleibt
// auf dem getippten Chip. Das ist die Lehre aus #1373: dort fiel er nach jedem
// Rendern aufs Dokument, und Escape erreichte das Panel nicht mehr.
// ---------------------------------------------------------------------------

const { setPermissions, clearPermissions } = await import('../public/permissions.ts');

/** Ausgangslage: Liste, zwei Personen, Standardfilter „Offen" + „In Bearbeitung" (#4163). */
function baseState(overrides = {}) {
  withKnown({ users: [1, 2], categories: ['haushalt'], tags: ['garten'] });
  Object.assign(tasks.state, {
    viewMode: 'list',
    currentUserId: 1,
    showFuture: false,
    groupMode: 'category',
    bulkSelectMode: false,
    filterSheet: null,
    filters: { status: [...tasks.DEFAULT_STATUS_FILTER], priority: [], assigned_to: [], category: [], tags: [] },
    ...overrides,
  });
}

test('Filter (n): die Zahl nennt nur ABWEICHUNGEN vom Standard (R16)', () => {
  // „Filter 1" brannte im Ruhezustand: der Startwert „Offen" zaehlte mit, der
  // Knopf trug also immer eine Zahl und die Aktiv-Farbe - und sagte damit
  // nichts mehr (Critique 2026-10-05, R16).
  baseState();
  assert.equal(tasks.activeFilterCount(), 0, 'der Standard ist kein Filter');
  tasks.state.filters.priority = ['high', 'urgent'];
  tasks.state.filters.tags = ['garten'];
  assert.equal(tasks.activeFilterCount(), 3, 'jeder Wert jeder Achse zaehlt (#671)');
  tasks.state.showFuture = true;
  assert.equal(tasks.activeFilterCount(), 4,
    '„Geplante anzeigen" hatte einen eigenen Chip - ohne ihn traegt allein die Zahl, dass er an ist');
  tasks.state.viewMode = 'kanban';
  assert.equal(tasks.activeFilterCount(), 4,
    'im Brett wirkt der Status nicht (die Spalten SIND er) - mitgezaehlt behauptete die Zahl einen unsichtbaren Filter');
});

test('Filter (n): ein Status abseits von „Offen + In Bearbeitung" ist eine Abweichung - auch der leere (R16, #4163)', () => {
  baseState();
  tasks.state.filters.status = [];
  assert.equal(tasks.activeFilterCount(), 1, '„alle Status" zeigt mehr als der Standard und ist damit ein Filterzustand');
  tasks.state.filters.status = ['done'];
  assert.equal(tasks.activeFilterCount(), 1);
  tasks.state.filters.status = ['open', 'done'];
  assert.equal(tasks.activeFilterCount(), 2, 'jeder gewaehlte Wert zaehlt');
  // Der neue Standard selbst ist keine Abweichung mehr (#4163).
  tasks.state.filters.status = ['open', 'in_progress'];
  assert.equal(tasks.activeFilterCount(), 0);
  // „Bis heute faellig" weitet einen bewusst auf „Offen" allein verengten Status
  // wieder auf den Standard: das ist EIN Filter, nicht drei.
  baseState({ filters: { status: ['open'], priority: [], assigned_to: [], category: [], tags: [] } });
  tasks.setDueToday(true);
  assert.deepEqual(tasks.state.filters.status, ['open', 'in_progress']);
  assert.equal(tasks.activeFilterCount(), 1);
  tasks.setDueToday(false);
  assert.deepEqual(tasks.state.filters.status, ['open'], 'die eigene Verengung bleibt stehen');
  assert.equal(tasks.activeFilterCount(), 1, '"Offen" allein ist seit #4163 selbst eine Abweichung vom Standard');
});

test('das Blatt: Filter zuerst, Kategorie und Tag eingeklappt, „Ansicht" abgesetzt am Ende (R16)', () => {
  baseState();
  const groups = () => tasks.filterSheetGroups();
  const headingsOf = () => groups().map((g) => g.heading);
  const groupOf = (heading) => groups().find((g) => g.heading === heading) ?? {};
  const htmlOf = (heading) => groupOf(heading).html ?? '';

  assert.deepEqual(headingsOf(), [
    'tasks.filterGroupShow', 'tasks.filterGroupStatus', 'tasks.filterGroupPriority',
    'tasks.filterGroupPerson', 'tasks.categoryLabel', 'tasks.filterGroupTag', 'tasks.viewToggleLabel',
  ]);
  const show = htmlOf('tasks.filterGroupShow');
  assert.match(show, /role="switch"[^>]*data-filter-due-today/, '„Bis heute faellig" ist ein Schalter (D2), kein Haken');
  assert.doesNotMatch(show, /data-filter-future/, '„Geplante anzeigen" ist eine Ansichtsoption, kein Filter der ersten Gruppe');
  // D2 (Critique 2026-10-16): „Mir zugewiesen" steht wie im Kalender als
  // erster Schalter der Personengruppe, darueber nichts, darunter die Chips.
  const person = htmlOf('tasks.filterGroupPerson');
  assert.match(person, /role="switch"[^>]*data-filter-mine/, '„Mir zugewiesen" ist ein Schalter in der Personengruppe');
  assert.ok(person.indexOf('data-filter-mine') < person.indexOf('data-filter="assigned_to"'), 'der Schalter steht vor den Personen-Chips');
  assert.doesNotMatch(show, /data-filter-mine/, 'nicht mehr unter „Anzeigen"');

  // „Ansicht": Gruppierung und „Geplante anzeigen", abgesetzt.
  const view = groupOf('tasks.viewToggleLabel');
  assert.equal(view.variant, 'view');
  assert.match(view.html, /role="radiogroup"/, 'die Gruppierung ist EINE Wahl aus zwei, kein Paar von Schaltern');
  assert.match(view.html, /data-tab-id="category"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-tab-id="category"/);
  assert.match(view.html, /role="switch"[^>]*data-filter-future/);
  assert.match(htmlOf('tasks.filterGroupStatus'), /data-filter="status" data-value="open" aria-pressed="true"/,
    'der gewaehlte Status traegt seinen Zustand als aria-pressed');

  // Kategorie und Tag: eingeklappt, solange nichts gewaehlt ist - offen, sobald etwas wirkt.
  assert.deepEqual([groupOf('tasks.categoryLabel').fold, groupOf('tasks.filterGroupTag').fold], ['closed', 'closed']);
  assert.equal(groupOf('tasks.filterGroupStatus').fold, undefined, 'die haeufigen Achsen bleiben offen');
  tasks.state.filters.category = ['haushalt'];
  tasks.state.filters.tags = ['garten'];
  assert.deepEqual([groupOf('tasks.categoryLabel').fold, groupOf('tasks.filterGroupTag').fold], ['open', 'open'],
    'eine gesetzte Wahl ist nie hinter einem Aufklapper versteckt');

  // Das Brett: kein Status (die Spalten sind er), keine Gruppierung - „Geplante" bleibt.
  baseState();
  tasks.state.viewMode = 'kanban';
  assert.ok(!headingsOf().includes('tasks.filterGroupStatus'));
  assert.doesNotMatch(htmlOf('tasks.viewToggleLabel'), /radiogroup/);
  assert.match(htmlOf('tasks.viewToggleLabel'), /data-filter-future/);

  // Allein im Haushalt: keine Personenachse und kein „Mir zugewiesen".
  baseState();
  tasks.state.users = [{ id: 1, display_name: 'U1' }];
  assert.ok(!headingsOf().includes('tasks.filterGroupPerson'));
  assert.doesNotMatch(htmlOf('tasks.filterGroupShow'), /data-filter-mine/);
  assert.match(htmlOf('tasks.viewToggleLabel'), /data-filter-future/, '„Geplante" bleibt - es haengt an niemandem');
});

test('gemerkte Sets stehen zuerst im Blatt, als Aktion ohne Ein/Aus-Zustand', () => {
  baseState();
  put({ priority: ['high'], tags: ['garten'] });
  const [first] = tasks.filterSheetGroups();
  assert.equal(first.heading, 'tasks.filterGroupRecent');
  assert.match(first.html, /data-recent-filter="/);
  assert.doesNotMatch(first.html, /aria-pressed/, 'ein Set anwenden ist eine Aktion, kein Schalter');
  assert.match(first.html, /garten/, 'die Tags gehoeren in die Beschriftung, weil der Chip sie mitsetzt (#586)');
});

test('Phase 4 (2c): der Chip eines gemerkten Sets traegt genau sein Set, der Name bleibt Text', () => {
  // Die Gruppe entsteht mit lit-html und geht als Markup an openFilterSheet
  // (views/filters.ts, sheetMarkup): was der Klick liest, muss das Set sein,
  // und ein Tag mit spitzen Klammern bleibt Beschriftung statt Markup.
  baseState();
  const tag = '<img src=x onerror=alert(1)>';
  withKnown(/** @type {any} */ ({ users: [1, 2], categories: ['haushalt'], tags: [tag] }));
  put({ priority: ['high'], tags: [tag] });
  const [first] = tasks.filterSheetGroups();
  const [chip] = select(parseHtml(first.html), 'button.filter-chip--recent');
  assert.ok(chip, 'der Chip des gemerkten Sets steht im Blatt');
  const set = JSON.parse(chip.getAttribute('data-recent-filter') ?? '');
  assert.deepEqual(set.priority, ['high']);
  assert.deepEqual(set.tags, [tag], 'das Set kommt unversehrt zurueck, auch mit spitzen Klammern');
  assert.equal(select(parseHtml(first.html), 'img').length, 0, 'der Tag zeichnet kein Bild');
  assert.ok(chip.textContent.includes(tag), 'der Tag steht als Text in der Beschriftung');
});

test('Phase 4 (2c): der Seitenrahmen vor dem ersten Laden zeigt die gewaehlte Ansicht', () => {
  // Der Rahmen gilt nur bis zum ersten Laden (danach zieht views/chrome.ts
  // Ansicht und Spaltenform nach), deshalb sieht ihn kein Golden-Zustand.
  baseState();
  const frame = (/** @type {string} */ mode) => {
    tasks.state.viewMode = mode;
    return parseHtml(markupOf(tasks.pageSkeleton({ isKanban: mode === 'kanban', isHistory: mode === 'history' })));
  };
  const pressed = (/** @type {any} */ root) => Object.fromEntries(select(root, '#view-toggle [data-view]')
    .map((b) => [b.getAttribute('data-view'), b.getAttribute('aria-pressed')]));
  const list = frame('list');
  assert.deepEqual(pressed(list), { list: 'true', kanban: 'false', history: 'false', routines: 'false' });
  assert.ok(select(list, '.tasks-page')[0].className.includes('app-page--list-detail'), 'die Liste steht in der Spaltenform');
  assert.equal(select(list, '#task-list .widget-skeleton').length, 3, 'drei Platzhalter, bis die Aufgaben da sind');
  const board = frame('kanban');
  assert.deepEqual(pressed(board), { list: 'false', kanban: 'true', history: 'false', routines: 'false' });
  assert.ok(!select(board, '.tasks-page')[0].className.includes('app-page--list-detail'), 'das Brett hat keine Detailspalte');
  assert.deepEqual(pressed(frame('history')), { list: 'false', kanban: 'false', history: 'true', routines: 'false' });
  tasks.state.viewMode = 'list';
});

/** Ein Knoten mit genau dem, was das Blatt anfasst. */
class SheetEl {
  constructor({ dataset = {}, checked = false } = {}) {
    this.dataset = dataset;
    this.checked = checked;
    this.attrs = new Map();
    this.cls = new Set();
    this.classList = {
      toggle: (c, on) => { if (on) this.cls.add(c); else this.cls.delete(c); },
      contains: (c) => this.cls.has(c),
    };
  }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  matches(sel) {
    const m = sel.match(/^\[data-([a-z-]+)\]$/);
    const key = m?.[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return key !== undefined && this.dataset[key] !== undefined;
  }
  closest(sel) { return this.matches(sel) ? this : null; }
}

function mountSheet() {
  const chips = [
    new SheetEl({ dataset: { filter: 'status', value: 'open' } }),
    new SheetEl({ dataset: { filter: 'priority', value: 'high' } }),
    new SheetEl({ dataset: { filter: 'tag', value: 'Garten' } }),
  ];
  const mine = new SheetEl({ dataset: { filterMine: 'true' } });
  const future = new SheetEl({ dataset: { filterFuture: 'true' } });
  const panel = {
    isConnected: true,
    querySelectorAll: (sel) => (sel === '[data-filter]' ? chips : []),
    querySelector: (sel) => ({ '[data-filter-mine]': mine, '[data-filter-future]': future })[sel] ?? null,
  };
  // Kein Seiten-DOM: Knopf und Liste fehlen, renderFilters und loadTasks
  // laufen dann nur ueber den Zustand und das offene Blatt.
  const container = { querySelector: () => null, querySelectorAll: () => [] };
  tasks.state.filterSheet = panel;
  return { chips, mine, future, panel, container };
}

test('ein Chip im Blatt schaltet seinen Wert und bleibt DERSELBE Knoten (Lehre aus #1373)', async () => {
  baseState();
  const { chips, container } = mountSheet();
  const high = chips[1];
  await tasks.onFilterSheetClick(/** @type {any} */ ({ target: /** @type {any} */ (high) }), container);
  assert.deepEqual(tasks.state.filters.priority, ['high']);
  assert.equal(high.getAttribute('aria-pressed'), 'true', 'der getippte Knoten traegt den neuen Zustand selbst');
  assert.equal(high.classList.contains('filter-chip--active'), true);
  assert.equal(chips[0].getAttribute('aria-pressed'), 'true', 'die anderen Chips werden mit abgeglichen');

  // Tags vergleichen ohne Schreibweise - der Chip heisst „Garten", der Filter „garten".
  tasks.state.filters.tags = ['garten'];
  tasks.renderFilters(/** @type {any} */ (container));
  assert.equal(chips[2].getAttribute('aria-pressed'), 'true');

  await tasks.onFilterSheetClick(/** @type {any} */ ({ target: /** @type {any} */ (high) }), container);
  assert.deepEqual(tasks.state.filters.priority, [], 'ein zweiter Tipp nimmt den Wert wieder heraus');
  assert.equal(high.getAttribute('aria-pressed'), 'false');
});

// Review PR #1673: Kategorie und Tag stehen im Blatt eingeklappt, solange
// nichts gewaehlt ist. Ein gemerktes Set setzt sie bei OFFENEM Blatt - der Chip
// wurde aktiv, seine Falte blieb zu, und ein wirkender Filter war verborgen.
test('ein gemerktes Set klappt die Falte seiner Achse auf - derselbe Knoten, nichts klappt zu', async () => {
  baseState();
  const { chips, panel, container } = mountSheet();
  const fold = (open) => ({ open });
  const withFold = (dataset, f) => {
    const chip = new SheetEl({ dataset });
    chip.closest = (sel) => (sel === 'details.filter-sheet__fold' ? f : SheetEl.prototype.closest.call(chip, sel));
    return chip;
  };
  const tagFold = fold(false);
  const catFold = fold(false);
  const tagChip = withFold({ filter: 'tag', value: 'Garten' }, tagFold);
  const catChip = withFold({ filter: 'category', value: 'household' }, catFold);
  chips.push(tagChip, catChip);
  tasks.state.filterSheet = panel;

  const recent = new SheetEl({ dataset: {
    recentFilter: JSON.stringify({ status: ['open'], priority: [], assigned_to: [], category: [], tags: ['garten'] }),
  } });
  await tasks.onFilterSheetClick(/** @type {any} */ ({ target: /** @type {any} */ (recent) }), container);
  assert.deepEqual(tasks.state.filters.tags, ['garten']);
  assert.equal(tagChip.getAttribute('aria-pressed'), 'true');
  assert.equal(tagFold.open, true, 'die Falte mit dem wirkenden Tag steht offen');
  assert.equal(catFold.open, false, 'eine Achse ohne Wahl bleibt zu');

  // Faellt die Wahl wieder weg, bleibt die Falte offen: zuklappen naehme dem
  // Chip, auf dem der Fokus steht, den Boden.
  await tasks.onFilterSheetClick(/** @type {any} */ ({ target: /** @type {any} */ (tagChip) }), container);
  assert.deepEqual(tasks.state.filters.tags, []);
  assert.equal(tagFold.open, true);
});

test('die Schalter im Blatt: „Mir zugewiesen" ist die eigene ID in der Personenachse', async () => {
  baseState({ filters: { status: ['open'], priority: [], assigned_to: ['2'], category: [], tags: [] } });
  const { mine, future, container } = mountSheet();
  await tasks.onFilterSheetChange(/** @type {any} */ (mine), /** @type {any} */ (container));
  assert.deepEqual(tasks.state.filters.assigned_to, ['2', '1'],
    'eine schon gewaehlte zweite Person bleibt stehen (#671)');
  assert.equal(mine.checked, true, 'der Schalter wird aus dem Zustand nachgezogen');

  future.checked = true;
  await tasks.onFilterSheetChange(/** @type {any} */ (future), /** @type {any} */ (container));
  assert.equal(tasks.state.showFuture, true);
  assert.equal(store.get('yuvomi:taskShowFuture'), '1', 'pro Geraet gemerkt wie vorher der Chip');
});

test('„Filter zuruecksetzen" stellt den Standard her, keinen dritten Zustand (R16)', async () => {
  // „Alle Filter aufheben" leerte auch den Status: das zeigte Erledigtes mit,
  // war also weder der Ruhezustand noch das, was vorher eingestellt war.
  baseState({ showFuture: true });
  tasks.state.filters.priority = ['high'];
  tasks.state.filters.status = ['done'];
  const { container } = mountSheet();
  await tasks.resetTaskFilters(/** @type {any} */ (container));
  assert.deepEqual(tasks.state.filters, { status: ['open', 'in_progress'], priority: [], assigned_to: [], category: [], tags: [], creator: null });
  assert.equal(tasks.state.showFuture, false);
  assert.equal(tasks.activeFilterCount(), 0);
});

test('das Werkzeugmenue: Verwalten nur mit Schreibrecht, Auswahl nur in der Liste', () => {
  baseState();
  const byAction = () => Object.fromEntries(tasks.toolsMenuItems().filter((i) => i.action).map((i) => [i.action, i]));
  // R19: der Verlauf ist keine Schalter-Zeile mehr, sondern die dritte Wahl
  // der Ansichtsgruppe (view-history, neben Liste und Kanban).
  const views = () => Object.fromEntries(tasks.toolsMenuItems().find((i) => i.group)?.items.map((/** @type {any} */ i) => [i.action, i]) ?? []);
  assert.deepEqual(Object.keys(views()), ['view-list', 'view-kanban', 'view-history', 'view-routines']);
  assert.deepEqual(Object.keys(byAction()), ['open-filters', 'bulk-select', 'sort-mode', 'bulk-archive', 'bulk-tag-add', 'bulk-tag-remove', 'manage-categories', 'manage-tags'],
    'alles, was vorher als loses Icon im Kopf stand, steht beschriftet im Menue (R23 D13: dazu der Sortiermodus am Finger; #2425: der Filter unter 390px)');
  assert.equal(byAction()['bulk-select'].disabled, false);
  // Ablegen und die Tag-Sammelaktionen passen nicht in die einzeilige Pille
  // (D5): sie stehen im Menue, gesperrt, bis eine Auswahl sie freigibt.
  assert.equal(byAction()['bulk-archive'].disabled, true);
  assert.equal(byAction()['bulk-tag-add'].disabled, true);
  assert.equal(byAction()['bulk-tag-remove'].disabled, true);
  assert.equal(views()['view-history'].checked, false);

  tasks.state.viewMode = 'kanban';
  assert.equal(byAction()['bulk-select'].disabled, true, 'im Brett gibt es keine Mehrfachauswahl');
  tasks.state.viewMode = 'history';
  assert.equal(views()['view-history'].checked, true, 'der Verlauf ist die gewaehlte Ansicht');
  assert.equal(views()['view-list'].checked, false);

  setPermissions({ admin: false, modules: { tasks: 'read' }, widgets: {}, capabilities: {} });
  try {
    assert.deepEqual(Object.keys(byAction()), ['open-filters'],
      'bei Nur-lesen bleibt nur, was zeigt (#467) - Auswahl fuehrt nur zu schreibenden Sammelaktionen');
    assert.deepEqual(Object.keys(views()), ['view-list', 'view-kanban', 'view-history', 'view-routines'], 'die Ansichten bleiben');
  } finally {
    clearPermissions();
  }
});

// ---------------------------------------------------------------------------
// `?due=today` (Re-Critique 2026-09-27, S2): „+n weitere heute" in der
// Uebersicht zeigt auf die Aufgabenliste, und die Liste muss dann die Zeilen
// zeigen, die dort verdeckt waren - offen und bis heute faellig, das
// Ueberfaellige eingeschlossen. Der Filter kommt aus der Adresse, zaehlt am
// Knopf mit, steht im Blatt als Schalter und nimmt beim Ausschalten auch die
// Adresse wieder mit - sonst stuende er nach dem Neuladen wieder da.
// ---------------------------------------------------------------------------
const { todayKey: dueTodayKey, toLocalDateKey } = await import('../public/shared/date.ts');

function dayOffset(days) {
  const d = new Date(`${dueTodayKey()}T12:00:00`);
  d.setDate(d.getDate() + days);
  return toLocalDateKey(d);
}

test('die Adresse setzt „Bis heute faellig" - nur mit genau diesem Wert', () => {
  assert.equal(tasks.dueTodayFromSearch('?due=today'), true);
  assert.equal(tasks.dueTodayFromSearch('?open=4&due=today'), true, 'neben anderen Parametern');
  assert.equal(tasks.dueTodayFromSearch('?due=tomorrow'), false, 'ein unbekannter Wert filtert nicht still leer');
  assert.equal(tasks.dueTodayFromSearch(''), false);
});

test('„Bis heute faellig" zeigt Offenes von heute UND Ueberfaelliges, sonst nichts', () => {
  baseState();
  tasks.state.searchQuery = '';
  tasks.state.tasks = [
    { id: 1, title: 'gestern', status: 'open', due_date: dayOffset(-1) },
    { id: 2, title: 'heute', status: 'in_progress', due_date: dueTodayKey() },
    { id: 3, title: 'morgen', status: 'open', due_date: dayOffset(1) },
    { id: 4, title: 'ohne', status: 'open', due_date: null },
    { id: 5, title: 'erledigt', status: 'done', due_date: dueTodayKey() },
  ];
  tasks.state.dueToday = false;
  assert.equal(tasks.filteredTasks().length, 5, 'ohne den Filter alles');
  tasks.state.dueToday = true;
  assert.deepEqual(tasks.filteredTasks().map((task) => task.id), [1, 2]);
  assert.equal(tasks.activeFilterCount(), 1, 'nur dieser zaehlt - der Standard „Offen" ist seit R16 kein Filter mehr');
  tasks.state.searchQuery = 'gest';
  assert.deepEqual(tasks.filteredTasks().map((task) => task.id), [1], 'die Suche engt weiter ein');
  tasks.state.searchQuery = '';
  tasks.state.dueToday = false;
});

test('im Blatt ein Schalter; Ausschalten nimmt ihn aus Zustand UND Adresse, Aufheben ebenso', async () => {
  const replaced = [];
  const prevLocation = globalThis.location;
  const prevHistory = globalThis.history;
  globalThis.location = /** @type {any} */ ({ pathname: '/tasks', search: '?due=today', hash: '' });
  globalThis.history = /** @type {any} */ ({
    state: null,
    replaceState: (/** @type {any} */ _s, /** @type {any} */ _t, /** @type {any} */ path) => {
      replaced.push(path);
      const [, search = ''] = path.split('?');
      globalThis.location.search = search ? `?${search}` : '';
    },
  });
  try {
    baseState({ dueToday: true });
    const show = tasks.filterSheetGroups().find((g) => g.heading === 'tasks.filterGroupShow').html;
    assert.match(show, /type="checkbox"[^>]*checked[^>]*data-filter-due-today|data-filter-due-today[^>]*checked/,
      'der Schalter steht an, wenn die Adresse ihn gesetzt hat');

    const { container } = mountSheet();
    const input = new SheetEl({ dataset: { filterDueToday: 'true' }, checked: false });
    await tasks.onFilterSheetChange(/** @type {any} */ (input), /** @type {any} */ (container));
    assert.equal(tasks.state.dueToday, false);
    assert.deepEqual(replaced, ['/tasks'], 'die Adresse verliert ?due=today');

    input.checked = true;
    await tasks.onFilterSheetChange(/** @type {any} */ (input), /** @type {any} */ (container));
    assert.equal(tasks.state.dueToday, true);
    assert.equal(replaced.at(-1), '/tasks?due=today', 'und bekommt ihn beim Einschalten zurueck');

    await tasks.resetTaskFilters(/** @type {any} */ (container));
    assert.equal(tasks.state.dueToday, false, '„Alle Filter aufheben" nimmt ihn mit');
    assert.equal(replaced.at(-1), '/tasks');
    assert.equal(tasks.activeFilterCount(), 0);
  } finally {
    globalThis.location = prevLocation;
    globalThis.history = prevHistory;
  }
});

test('?due=today weitet den Standard-Status auf „In Bearbeitung" - einen eigenen laesst es stehen', () => {
  baseState();
  tasks.applyDueTodayFromAddress('?due=today');
  assert.equal(tasks.state.dueToday, true);
  assert.deepEqual(tasks.state.filters.status, ['open', 'in_progress'],
    'die Heute-Liste der Uebersicht zeigt begonnene Aufgaben mit - der Link muss sie auch zeigen');
  assert.match(tasks.taskQuery(), /status=open&status=in_progress/, 'und der Server bekommt beide');

  baseState({ filters: { status: ['done'], priority: [], assigned_to: [], category: [], tags: [] } });
  tasks.applyDueTodayFromAddress('?due=today');
  assert.deepEqual(tasks.state.filters.status, ['done'], 'ein bewusst gesetzter Status bleibt');

  baseState();
  tasks.applyDueTodayFromAddress('');
  assert.equal(tasks.state.dueToday, false);
  assert.deepEqual(tasks.state.filters.status, ['open', 'in_progress'], 'ohne die Adresse aendert sich nichts');
  tasks.state.dueToday = false;
});

// Review R11: der Schalter im Blatt filterte nur die geladene Liste, die
// Adresse weitete dazu den Status und lud nach. Derselbe Filter zeigte je
// Einstieg andere Zeilen, und das Neuladen der vom Blatt geschriebenen Adresse
// vergroesserte die Liste. Beide Einstiege muessen denselben Zustand UND
// dieselbe Abfrage ergeben; Ausschalten nimmt die eigene Weitung zurueck.
// Der Test bringt Adresse, Verlauf und Server-Stub selbst mit und raeumt ab.
test('„Bis heute faellig": Blatt und Adresse ergeben denselben Status und dieselbe Abfrage', async () => {
  const prevLocation = globalThis.location;
  const prevHistory = globalThis.history;
  const prevStub = globalThis.__apiStub;
  const abfragen = [];
  globalThis.location = /** @type {any} */ ({ pathname: '/tasks', search: '', hash: '' });
  globalThis.history = /** @type {any} */ ({
    state: null,
    replaceState: (/** @type {any} */ _s, /** @type {any} */ _t, /** @type {any} */ path) => {
      const [, search = ''] = path.split('?');
      globalThis.location.search = search ? `?${search}` : '';
    },
  });
  globalThis.__apiStub = { get: async (url) => { abfragen.push(url); return { data: [] }; } };
  // Eine eigene Verengung auf „Offen" allein (#4163: der Standard selbst ist
  // seit dem Fix schon „Offen" + „In Bearbeitung" und weitet sich nicht mehr).
  const narrowedToOpen = { status: ['open'], priority: [], assigned_to: [], category: [], tags: [] };
  try {
    // Einstieg ueber die Adresse: der Massstab.
    baseState({ dueToday: false, dueTodayWidened: false, filters: { ...narrowedToOpen } });
    tasks.applyDueTodayFromAddress('?due=today');
    const perAdresse = { status: [...tasks.state.filters.status], query: tasks.taskQuery() };

    // Einstieg ueber das Blatt, vom selben Ausgangszustand.
    baseState({ dueToday: false, dueTodayWidened: false, filters: { ...narrowedToOpen } });
    const { container } = mountSheet();
    const input = new SheetEl({ dataset: { filterDueToday: 'true' }, checked: true });
    await tasks.onFilterSheetChange(/** @type {any} */ (input), /** @type {any} */ (container));
    assert.equal(tasks.state.dueToday, true);
    assert.deepEqual(tasks.state.filters.status, perAdresse.status,
      'das Blatt weitet den Status wie die Adresse - sonst zeigt derselbe Filter andere Zeilen');
    assert.equal(abfragen.at(-1), `/tasks${perAdresse.query}`, 'und laedt mit derselben Abfrage nach');

    // Neuladen der geschriebenen Adresse aendert nichts mehr.
    const vorReload = [...tasks.state.filters.status];
    tasks.applyDueTodayFromAddress(globalThis.location.search);
    assert.deepEqual(tasks.state.filters.status, vorReload, 'ein Neuladen der Adresse vergroessert die Liste nicht');

    // Ausschalten nimmt die eigene Weitung zurueck und laedt wieder.
    const vorAus = abfragen.length;
    input.checked = false;
    await tasks.onFilterSheetChange(/** @type {any} */ (input), /** @type {any} */ (container));
    assert.equal(tasks.state.dueToday, false);
    assert.deepEqual(tasks.state.filters.status, ['open'], 'zurueck auf den Standard');
    assert.ok(abfragen.length > vorAus, 'und laedt ohne „In Bearbeitung" nach');
    assert.equal(abfragen.at(-1), '/tasks?status=open');

    // Ueber die Adresse eingeschaltet, im Blatt ausgeschaltet: ebenso zurueck.
    baseState({ dueToday: false, dueTodayWidened: false, filters: { ...narrowedToOpen } });
    tasks.applyDueTodayFromAddress('?due=today');
    await tasks.onFilterSheetChange(/** @type {any} */ (input), /** @type {any} */ (container));
    assert.deepEqual(tasks.state.filters.status, ['open']);

    // Ein bewusst gesetzter Status bleibt in beide Richtungen stehen.
    baseState({ dueToday: false, dueTodayWidened: false,
      filters: { status: ['open', 'in_progress'], priority: [], assigned_to: [], category: [], tags: [] } });
    input.checked = true;
    await tasks.onFilterSheetChange(/** @type {any} */ (input), /** @type {any} */ (container));
    input.checked = false;
    await tasks.onFilterSheetChange(/** @type {any} */ (input), /** @type {any} */ (container));
    assert.deepEqual(tasks.state.filters.status, ['open', 'in_progress'],
      'eine selbst gewaehlte Auswahl ist keine Weitung des Filters');
  } finally {
    globalThis.location = prevLocation;
    globalThis.history = prevHistory;
    if (prevStub === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = prevStub;
    tasks.state.dueToday = false;
    tasks.state.dueTodayWidened = false;
    tasks.state.filterSheet = null;
  }
});

// ---------------------------------------------------------------------------
// E13 (Critique R17): am Desktop ein Popover am Filterknopf statt des Blatts
// ---------------------------------------------------------------------------
// Das Blatt ist eine Modal-Schicht (Overlay, Unschaerfe, zentriert) und
// verdeckte am Desktop die Liste, die ein Chip darin live filtert. Ab 1024px
// haengen die Filter am Knopf, schmaler bleibt das Blatt. GEFAHREN am echten
// Baustein (utils/filter-sheet.ts), mit einem Popover-Knoten, der mitschreibt.

class PopEl {
  constructor() { this.attrs = {}; this.style = {}; this.listeners = {}; this.html = ''; this.calls = []; this.offsetWidth = 360; this.inside = true; this.isConnected = true; this.resetBtn = new PopEl.Btn(); }
  static Btn = class { constructor() { this.listeners = {}; } addEventListener(type, fn) { this.listeners[type] = fn; } focus() { this.focused = true; } };
  set id(v) { this.attrs.id = v; }
  get id() { return this.attrs.id; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  insertAdjacentHTML(_pos, html) { this.html += html; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  fire(type, event) { for (const fn of this.listeners[type] ?? []) fn(event); }
  querySelector(sel) { return sel === '[data-filter-sheet-reset]' ? this.resetBtn : (sel === 'button, input, summary' ? this.resetBtn : null); }
  contains() { return this.inside; }
  showPopover() { this.calls.push('show'); }
  hidePopover() { this.calls.push('hide'); this.fire('beforetoggle', { newState: 'closed' }); this.fire('toggle', { newState: 'closed' }); }
  remove() { this.calls.push('remove'); this.isConnected = false; }
}

async function withFilterEnv({ wide, popoverApi = true }, fn) {
  const saved = {
    HTMLElement: globalThis.HTMLElement, window: globalThis.window, document: globalThis.document,
    openModal: globalThis.__openModal, closeModal: globalThis.__closeModal, setTimeout: globalThis.setTimeout,
  };
  const pop = new PopEl();
  const env = { pop, appended: [], modals: [], closes: 0, queries: [], modalPanel: new PopEl() };
  globalThis.HTMLElement = class {};
  if (popoverApi) globalThis.HTMLElement.prototype.popover = null;
  // `env.wide` laesst sich im Test umstellen (Fenster schmaler ziehen), und
  // die Fenster-Lauscher schreiben mit, damit ein Test `resize` feuern kann.
  env.wide = wide;
  env.windowListeners = {};
  globalThis.window = {
    innerWidth: 1280, innerHeight: 800,
    matchMedia: (q) => { env.queries.push(q); return { matches: env.wide }; },
    addEventListener: (type, fn) => { (env.windowListeners[type] ??= new Set()).add(fn); },
    removeEventListener: (type, fn) => { env.windowListeners[type]?.delete(fn); },
  };
  env.resize = () => { for (const fn of [...(env.windowListeners.resize ?? [])]) fn(); };
  globalThis.document = {
    activeElement: /** @type {any} */ ({}),
    getElementById: () => null,
    createElement: () => pop,
    // Die Gruppen des Blatts entstehen mit lit-html (sheetMarkup) - in dessen Dokument.
    createDocumentFragment: () => /** @type {any} */ (litDocument.createDocumentFragment()),
    importNode: (/** @type {any} */ node, /** @type {boolean} */ deep) => litDocument.importNode(node, deep),
    body: { appendChild: (el) => env.appended.push(el) },
    querySelector: (sel) => (sel === '#shared-modal-overlay .modal-panel' ? env.modalPanel : null),
  };
  globalThis.__openModal = (opts) => { env.modals.push(opts); };
  globalThis.__closeModal = () => { env.closes += 1; };
  // Das Aufraeumen des Knotens haengt an einem Timer; der Test wartet nicht darauf.
  globalThis.setTimeout = (cb) => { env.timer = cb; return 0; };
  try { return await fn(env); } finally {
    globalThis.HTMLElement = saved.HTMLElement;
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    globalThis.__openModal = saved.openModal;
    globalThis.__closeModal = saved.closeModal;
    globalThis.setTimeout = saved.setTimeout;
  }
}

const filterAnchor = () => {
  const el = { attrs: {}, focused: 0, setAttribute(k, v) { this.attrs[k] = v; }, focus() { this.focused += 1; },
    getBoundingClientRect: () => ({ right: 1057, bottom: 54, left: 966, top: 14 }) };
  return el;
};

test('E13: ab 1024px oeffnen die Filter als Popover am Knopf - keine Modal-Schicht, die Liste bleibt frei', async () => {
  const { openFilterSheet } = await import('/utils/filter-sheet.ts');
  await withFilterEnv({ wide: true }, async (env) => {
    const anchor = filterAnchor();
    const changes = [];
    let resets = 0;
    const panel = openFilterSheet({
      anchor: () => anchor,
      groups: [{ heading: 'Status', html: '<button data-filter="status">Offen</button>' }],
      onChange: (target) => changes.push(target),
      onReset: () => { resets += 1; },
    });
    assert.equal(panel, env.pop, 'der Aufrufer bekommt das Popover als Panel (derselbe Vertrag wie das Blatt)');
    assert.deepEqual(env.modals, [], 'kein openModal: kein Overlay, keine Unschaerfe');
    assert.deepEqual(env.queries, ['(min-width: 1024px)'], 'die Desktop-Schwelle des Kopfs');
    assert.equal(env.pop.attrs.popover, 'auto', 'natives Popover: Esc und Tipp daneben schliessen');
    assert.equal(env.pop.attrs.role, 'dialog');
    assert.equal(env.pop.attrs.class ?? env.pop.className, 'filter-popover');
    assert.match(env.pop.html, /class="filter-sheet"/, 'dieselben Gruppen wie im Blatt');
    assert.match(env.pop.html, /data-filter-sheet-reset/);
    assert.deepEqual(env.appended, [env.pop]);
    assert.equal(env.pop.calls[0], 'show');
    // Verankert: rechtsbuendig unter dem Knopf, 4px Abstand.
    assert.equal(env.pop.style.left, `${1057 - 360}px`);
    assert.equal(env.pop.style.top, '58px');
    assert.equal(env.pop.style.transformOrigin, '360px 0', 'es waechst aus der Ecke am Knopf');
    assert.equal(anchor.attrs['aria-expanded'], 'true');
    assert.equal(env.pop.resetBtn.focused, true, 'der Fokus geht ins Popover');

    // Live: ein Schalter meldet sich, das Popover bleibt offen.
    const input = new globalThis.HTMLElement();
    env.pop.fire('change', { target: input });
    assert.deepEqual(changes, [input]);
    assert.ok(!env.pop.calls.includes('hide'));

    // Zuruecksetzen schliesst das POPOVER (nicht ein Modal), der Fokus geht
    // VOR dem Schliessen an den Knopf zurueck.
    env.pop.resetBtn.listeners.click();
    assert.equal(resets, 1);
    assert.ok(env.pop.calls.includes('hide'));
    assert.equal(env.closes, 0, 'closeModal schloesse ein fremdes Blatt');
    assert.equal(anchor.focused, 1, 'Fokus zurueck zum Filterknopf');
    assert.equal(anchor.attrs['aria-expanded'], 'false');
    assert.ok(!env.pop.calls.includes('remove'), 'der Knoten bleibt fuer den Ausgang im Baum');
    env.timer();
    assert.ok(env.pop.calls.includes('remove'));

    // Der Knopf ist ein Umschalter: der Klick, der per Light-Dismiss gerade
    // geschlossen hat, oeffnet nicht im selben Zug wieder.
    assert.equal(openFilterSheet({ anchor: () => anchor, groups: [{ heading: 'x', html: 'y' }] }), null);
  });
});

/* #1775: das Popover wurde EINMAL platziert. Beim Schmalerziehen aenderte sich
 * seine Breite per CSS, `left` blieb stehen - rechts verankert ragte es aus
 * dem Fenster. Gefahren am echten Baustein: Fenster und Knopf wandern, dann
 * `resize`. */
test('#1775: das Filter-Popover zieht bei einer Fensteraenderung mit, unter der Schwelle schliesst es', async () => {
  const { openFilterSheet } = await import('/utils/filter-sheet.ts');
  const groups = [{ heading: 'Status', html: '<button data-filter="status">Offen</button>' }];
  const realNow = Date.now;
  let clock = realNow() + 60_000;
  Date.now = () => clock;          // der Umschalter-Riegel der Nachbartests ist abgelaufen
  try {
    await withFilterEnv({ wide: true }, async (env) => {
      const rect = { right: 1257, bottom: 54, left: 1166, top: 14 };
      const anchor = { ...filterAnchor(), getBoundingClientRect: () => rect };
      openFilterSheet({ anchor: () => anchor, groups });
      assert.equal(env.pop.style.left, `${1257 - 360}px`, 'Vorbedingung: rechtsbuendig unter dem Knopf');
      assert.equal(env.windowListeners.resize?.size, 1, 'solange es offen ist, hoert es auf das Fenster');

      // Das Fenster wird schmaler (bleibt ueber der Schwelle), der Knopf wandert mit.
      globalThis.window.innerWidth = 1040;
      globalThis.window.innerHeight = 600;
      Object.assign(rect, { right: 1017, left: 926 });
      env.resize();
      assert.equal(env.pop.style.left, `${1017 - 360}px`, 'neu platziert: wieder unter dem Knopf');
      assert.ok(Number.parseInt(env.pop.style.left, 10) + 360 <= 1040 - 8, 'und ganz im Fenster');
      assert.equal(env.pop.style.maxHeight, `${600 - 58 - 8}px`, 'die Hoehe folgt dem Fenster');
      assert.ok(!env.pop.calls.includes('hide'), 'ueber der Schwelle bleibt es offen');

      // Unter 1024px gibt es das Popover nicht - es schliesst, der Lauscher geht.
      globalThis.window.innerWidth = 900;
      env.wide = false;
      env.resize();
      assert.ok(env.pop.calls.includes('hide'), 'unter der Schwelle schliesst es');
      assert.equal(env.windowListeners.resize.size, 0, 'geschlossen hoert nichts mehr auf das Fenster');
    });

    // Der Seitenwechsel entfernt den Knoten OHNE `toggle` (dismissFilterPopovers):
    // der Lauscher geht SOFORT mit, nicht erst beim naechsten `resize` - sonst
    // hielte das Fenster das abgehaengte Popover samt der alten Seite fest
    // (Review auf #1779).
    clock += 60_000;
    await withFilterEnv({ wide: true }, async (env) => {
      const { dismissFilterPopovers } = await import('/utils/filter-sheet.ts');
      const anchor = filterAnchor();
      openFilterSheet({ anchor: () => anchor, groups });
      const before = env.pop.style.left;
      assert.equal(env.windowListeners.resize.size, 1);
      dismissFilterPopovers();
      assert.equal(env.windowListeners.resize.size, 0, 'der Seitenwechsel haengt den Lauscher ab, ohne auf ein resize zu warten');
      env.pop.isConnected = false;
      globalThis.window.innerWidth = 1100;
      env.resize();
      assert.equal(env.pop.style.left, before, 'ein abgehaengtes Popover wird nicht mehr platziert');
      assert.ok(!env.pop.calls.includes('hide'));
      assert.equal(env.windowListeners.resize.size, 0);
      // Der Umschalter-Riegel merkt sich die Schliesszeit im Modul. Dieser Test
      // hat sie mit seiner vorgestellten Uhr gesetzt - zurueck auf "lange her",
      // sonst oeffnete das Popover des naechsten Tests nicht.
      Date.now = () => 0;
      env.pop.fire('toggle', { newState: 'closed' });
    });
  } finally {
    Date.now = realNow;
  }
});

test('E13: unter der Schwelle, ohne Anker oder ohne Popover-API bleibt es das Blatt', async () => {
  const { openFilterSheet } = await import('/utils/filter-sheet.ts');
  const groups = [{ heading: 'Status', html: '<button>Offen</button>' }];
  await withFilterEnv({ wide: false }, async (env) => {
    const panel = openFilterSheet({ anchor: () => filterAnchor(), groups });
    assert.equal(env.modals.length, 1, 'mobil das Blatt');
    assert.equal(panel, env.modalPanel);
    assert.deepEqual(env.appended, []);
    env.modalPanel.resetBtn.listeners.click();
    assert.equal(env.closes, 1, 'Zuruecksetzen schliesst das Blatt');
  });
  await withFilterEnv({ wide: true }, async (env) => {
    openFilterSheet({ groups });
    assert.equal(env.modals.length, 1, 'ohne Anker gibt es nichts, woran es haengen koennte');
  });
  await withFilterEnv({ wide: true, popoverApi: false }, async (env) => {
    openFilterSheet({ anchor: () => filterAnchor(), groups });
    assert.equal(env.modals.length, 1, 'ein Browser ohne `popover` behaelt das Blatt');
  });
});

test('E13: die Aufgaben reichen ihren Filterknopf als Anker herein', async () => {
  await withFilterEnv({ wide: true }, async (env) => {
    const btn = filterAnchor();
    const container = { querySelector: (sel) => (sel === '#tasks-filter-btn' ? btn : null) };
    // Der Umschalter-Riegel des vorigen Tests ist abgelaufen, sobald die Uhr weiter ist.
    const realNow = Date.now;
    Date.now = () => realNow() + 1000;
    let panel;
    try { panel = tasks.openTaskFilters(/** @type {any} */ (container)); } finally { Date.now = realNow; tasks.state.filterSheet = null; }
    assert.equal(panel, env.pop, 'openTaskFilters oeffnet am Desktop das Popover');
    assert.equal(btn.attrs['aria-expanded'], 'true', 'am Knopf #tasks-filter-btn');
    assert.match(env.pop.html, /data-filter-sheet-reset>common\.filtersResetDefault</, 'der eine Reset-Text aller Blaetter (D2)');
    assert.deepEqual(env.modals, []);
  });
});

// ---------------------------------------------------------------------------
// R17: die neue Aufgabe kommt an
// ---------------------------------------------------------------------------
// Nach dem Anlegen zeichnete die Liste hart neu; die Zeile stand irgendwo, bei
// einer langen Liste unter dem Falz, in einer zugeklappten Gruppe gar nicht,
// und rechts blieb die vorher gewaehlte Aufgabe stehen.

// R20 (Re-Critique 2026-10-17 a6 P2): nach dem Abhaken zeichnete die Liste alle
// Zeilen neu (200 Aufgaben: ein Frame von 497 ms bei 4x CPU). Ist sonst alles
// gleich, faellt nur die Zeile bzw. ihre letzte Gruppe heraus.
function patchEnv(layout) {
  const removed = [];
  const groups = layout.map(([groupId, ids]) => {
    const group = { dataset: { groupId }, count: { textContent: String(ids.length) } };
    group.rows = ids.map((id) => ({
      dataset: { swipeId: String(id) },
      closest: (sel) => (sel === '.task-group' ? group : null),
      contains: (x) => x === group.rows?.find((r) => r.dataset.swipeId === String(id)),
      remove: () => removed.push(`row:${id}`),
    }));
    group.querySelectorAll = (sel) => (sel === '.swipe-row' ? group.rows : []);
    group.querySelector = (sel) => (sel === ':scope > .list-group__title > .list-group__count' ? group.count : null);
    group.remove = () => removed.push(`group:${groupId}`);
    return group;
  });
  const listEl = {
    querySelectorAll: (sel) => (sel === ':scope > .task-group' ? groups : []),
    querySelector: () => null,
  };
  const container = {
    isConnected: false,
    querySelector: (sel) => (sel === '#task-list' ? listEl : null),
    querySelectorAll: (sel) => (sel === '#task-list .swipe-row' ? groups.flatMap((g) => g.rows) : []),
  };
  return { container, groups, removed };
}

test('R20: abgehakt faellt nur die Zeile heraus, die Zaehler ziehen nach - sonst zeichnet die Liste neu', () => {
  const prev = { tasks: tasks.state.tasks, search: tasks.state.searchQuery, collapsed: tasks.state.collapsedGroups };
  baseState();
  tasks.state.searchQuery = '';
  tasks.state.collapsedGroups = new Set();
  try {
    // Nach dem Neuladen ist 2 erledigt - der Server liefert unter dem
    // Statusfilter „offen" nur noch 1 und 3.
    tasks.state.tasks = [
      { id: 1, title: 'A', category: 'haushalt', status: 'open', priority: 'none', tags: [] },
      { id: 3, title: 'C', category: 'haushalt', status: 'open', priority: 'none', tags: [] },
    ];
    const ok = patchEnv([['haushalt', [1, 2, 3]]]);
    assert.equal(tasks.patchRowRemoval(/** @type {any} */ (ok.container), 2), true, 'die Liste zeichnet alles neu, obwohl nur eine Zeile ging');
    assert.deepEqual(ok.removed, ['row:2']);
    assert.equal(ok.groups[0].count.textContent, '2', 'der Zaehler der Gruppe zieht nicht nach');

    // Die Folge der uebrigen hat sich geaendert (hier: 3 vor 1 im DOM) -> neu zeichnen.
    const moved = patchEnv([['haushalt', [3, 2, 1]]]);
    assert.equal(tasks.patchRowRemoval(/** @type {any} */ (moved.container), 2), false, 'eine geaenderte Folge wird gepatcht statt neu gezeichnet');
    assert.deepEqual(moved.removed, []);

    // Die letzte Zeile einer Gruppe nimmt die Gruppe mit.
    tasks.state.tasks = [
      { id: 1, title: 'A', category: 'haushalt', status: 'open', priority: 'none', tags: [] },
    ];
    const alone = patchEnv([['haushalt', [1]], ['garten', [2]]]);
    assert.equal(tasks.patchRowRemoval(/** @type {any} */ (alone.container), 2), true);
    assert.deepEqual(alone.removed, ['group:garten']);
  } finally {
    tasks.state.tasks = prev.tasks;
    tasks.state.searchQuery = prev.search;
    tasks.state.collapsedGroups = prev.collapsed;
  }
});

/**
 * R22 (Critique a2 P2 "lange Listen", D22): EINE ZEILE BAUT NUR, WAS MAN
 * SIEHT. 161 Aufgaben waren 13.700 Knoten (83 je Zeile): Mehr-Menue und
 * "Wer hat erledigt?" samt Eintraegen und Zeichen, dazu zwei Aufdeck-Flaechen
 * mit grossem Zeichen - geoeffnet bzw. gewischt wird fast nie. Eintraege und
 * Flaecheninhalt liegen jetzt als `<template>` im Panel bzw. in der Flaeche
 * (popover-menu.js `defer`, swipe-row.js `deferredRevealHtml`); ausserhalb
 * stehen nur noch Haken, die beiden Ausloeser und der Griff als Zeichen.
 */
test('R22 D22: Menues und Aufdeck-Flaechen einer Aufgabenzeile entstehen erst bei Bedarf', () => {
  const prev = { users: tasks.state.users, groupMode: tasks.state.groupMode, viewMode: tasks.state.viewMode };
  tasks.state.users = [{ id: 1, display_name: 'Linda' }, { id: 2, display_name: 'Leo' }];
  try {
    const html = markupOf(tasks.renderTaskGroups([
      { id: 5, title: 'Muell rausbringen', status: 'open', priority: 'none', category: 'household', visibility: 'all', tags: [], subtasks: [], assigned_users: [] },
    ], 'category'));
    const outside = html.replace(/<template[\s\S]*?<\/template>/g, '');
    assert.match(html, /<div class="popover-menu" id="task-menu-5" popover role="menu"><template data-popover-entries>[\s\S]*data-action="edit-task"/, 'die Eintraege des Mehr-Menues stehen im Baum');
    assert.match(html, /role="menu"><template data-popover-entries>[\s\S]*data-action="pick-doer"/, 'die Personenauswahl steht im Baum');
    assert.equal((html.match(/class="swipe-reveal [^"]*" aria-hidden="true"><template data-swipe-reveal>/g) ?? []).length, 2, 'die Aufdeck-Flaechen tragen ihren Inhalt im Baum');
    // Und der Inhalt steht wirklich darin: seit Phase 4 (2c) baut eine
    // Direktive das <template> als Knoten und zeichnet Zeichen und Wort hinein.
    const reveals = [...html.matchAll(/<template data-swipe-reveal>([\s\S]*?)<\/template>/g)].map((m) => m[1]);
    assert.match(reveals[0] ?? '', /data-lucide="check"[\s\S]*tasks\.swipeDone/, 'die fuehrende Flaeche: Haken und Wort');
    assert.match(reveals[1] ?? '', /data-lucide="eye"[\s\S]*tasks\.swipeView/, 'die folgende Flaeche: Auge und Wort');
    assert.doesNotMatch(outside, /popover-menu__item|data-lucide="(?:eye|pencil|archive|user-round)"/, 'ausserhalb der Templates steht noch ein Eintrag');
    assert.ok((outside.match(/data-lucide=/g) ?? []).length <= 5, `zu viele Zeichen je Zeile: ${(outside.match(/data-lucide="[^"]+"/g) ?? []).join(' ')}`);
  } finally {
    Object.assign(tasks.state, prev);
  }
});

function revealEnv({ rowFor = () => true } = {}) {
  const env = { expanded: [], scrolled: [], selected: [], order: /** @type {string[]} */ ([]) };
  const row = { dataset: { swipeId: '9' }, scrollIntoView: (opts) => { env.scrolled.push(opts); env.order.push('scroll'); } };
  env.row = row;
  env.container = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '#task-list .swipe-row' && rowFor() ? [row] : []),
  };
  env.md = { split: true, isSplit() { return this.split; }, select: (id, opts) => env.selected.push([id, opts]) };
  return env;
}

async function withReveal(fn) {
  const prev = { expand: globalThis.__expandIn, tasks: tasks.state.tasks, search: tasks.state.searchQuery, collapsed: tasks.state.collapsedGroups };
  baseState();
  tasks.state.tasks = [
    { id: 1, title: 'Alt', category: 'haushalt', status: 'open', priority: 'none', tags: [] },
    { id: 9, title: 'Neu', category: 'haushalt', status: 'open', priority: 'none', tags: [] },
  ];
  tasks.state.searchQuery = '';
  tasks.state.collapsedGroups = new Set();
  try { return await fn(); } finally {
    globalThis.__expandIn = prev.expand;
    tasks.state.tasks = prev.tasks;
    tasks.state.searchQuery = prev.search;
    tasks.state.collapsedGroups = prev.collapsed;
    tasks.useTaskMd(null);
  }
}

test('R17: die neue Aufgabe zieht ein, rollt ins Bild und ist in der Spaltenform ausgewaehlt', async () => {
  await withReveal(() => {
    const env = revealEnv();
    globalThis.__expandIn = (el) => { env.expanded.push(el); env.order.push('expand'); };
    tasks.useTaskMd(env.md);
    assert.equal(tasks.revealCreatedTask(env.container, 9), true);
    assert.deepEqual(env.expanded, [env.row], 'die Zeile tritt mit der Listenbewegung ein (expandIn)');
    assert.deepEqual(env.order, ['scroll', 'expand'], 'ins Bild VOR dem Einziehen: danach ist die Zeile 0px hoch');
    assert.deepEqual(env.scrolled, [{ block: 'nearest' }], 'und rollt ins Bild');
    assert.deepEqual(env.selected, [['9', { history: 'push' }]], 'die Detailspalte zeigt die neue Aufgabe');
  });
});

test('R17: mobil (keine Spalte) wird nichts ausgewaehlt - Zeile und Bild folgen trotzdem', async () => {
  await withReveal(() => {
    const env = revealEnv();
    globalThis.__expandIn = (el) => env.expanded.push(el);
    env.md.split = false;
    tasks.useTaskMd(env.md);
    assert.equal(tasks.revealCreatedTask(env.container, 9), true);
    assert.equal(env.expanded.length, 1);
    assert.equal(env.scrolled.length, 1);
    assert.deepEqual(env.selected, []);
  });
});

test('R17: eine zugeklappte Gruppe geht fuer ihre neue Aufgabe auf', async () => {
  await withReveal(() => {
    tasks.state.collapsedGroups = new Set(['category:haushalt']);
    // Die Zeile steht erst im Bestand der Liste, wenn die Gruppe offen ist.
    const env = revealEnv({ rowFor: () => !tasks.state.collapsedGroups.has('category:haushalt') });
    tasks.useTaskMd(env.md);
    assert.equal(tasks.revealCreatedTask(env.container, 9), true);
    assert.equal(tasks.state.collapsedGroups.has('category:haushalt'), false, 'die Gruppe ist offen');
    assert.equal(env.selected.length, 1);
  });
});

test('R17: erreicht die neue Aufgabe die Ansicht nicht (Filter, Brett, fremde Seite), bleibt es beim Toast', async () => {
  await withReveal(() => {
    const env = revealEnv();
    tasks.useTaskMd(env.md);
    // Was der Server-Filter ausschliesst, steht gar nicht im Bestand; die Suche filtert hier.
    tasks.state.searchQuery = 'zahnarzt';
    assert.equal(tasks.revealCreatedTask(env.container, 9), false, 'die Suche schliesst sie aus');
    tasks.state.searchQuery = '';
    assert.equal(tasks.revealCreatedTask(env.container, 77), false, 'nicht im (gefilterten) Bestand');
    tasks.state.viewMode = 'kanban';
    assert.equal(tasks.revealCreatedTask(env.container, 9), false, 'das Brett hat keine Zeilen');
    tasks.state.viewMode = 'list';
    assert.equal(tasks.revealCreatedTask(null, 9), false, 'ohne Container steht diese Seite nicht');
    assert.deepEqual(env.selected, []);
    assert.deepEqual(env.scrolled, []);
  });
});

// --------------------------------------------------------
// #1808: ein Wandtablett hat kein „mir"
// --------------------------------------------------------
test('am Display: kein Schalter „Mir zugewiesen", und ein gespeicherter Wert wird uebergangen (#1808)', () => {
  // Im Browser gemessen: ein gespeicherter Wert liess die Seite `assigned_to=<Display-Id>` - eine leere
  // Liste bei fuenfzehn offenen Aufgaben.
  const KEY = 'yuvomi:taskAssignedToMe:1';
  const WALL_KEY = 'yuvomi:taskAssignedToMe:9';
  const vorher = tasks.state.user;
  const showHtml = () => tasks.filterSheetGroups().find((g) => g.heading === 'tasks.filterGroupPerson')?.html ?? '';
  try {
    // DER MENSCH ZUERST - sonst waeren beide Abwesenheiten unten auch dann
    // gruen, wenn der Schalter oder das Wiederherstellen ganz verschwunden ist.
    baseState();
    tasks.state.user = { id: 1 };
    store.set(KEY, '1');
    assert.match(showHtml(), /data-filter-mine/, 'der Mensch behaelt den Schalter');
    tasks.restoreAssignedToMe();
    assert.deepEqual(tasks.state.filters.assigned_to, ['1'], 'und seine gespeicherte Wahl gilt');

    baseState({ currentUserId: 9 });
    tasks.state.user = { id: 9, access_scope: 'display' };
    store.set(WALL_KEY, '1');
    assert.doesNotMatch(showHtml(), /data-filter-mine/, 'am Display wird der Schalter nicht angeboten');
    tasks.restoreAssignedToMe();
    assert.deepEqual(tasks.state.filters.assigned_to, [], 'der gespeicherte Wert filtert nicht auf das Display-Konto');
    assert.equal(tasks.taskQuery().includes('assigned_to'), false, 'und die Abfrage traegt keine Person');
    assert.equal(store.get(WALL_KEY), '1', 'der Speicher bleibt stehen - das Display schreibt nicht darueber');
    // Der Bestandsabruf schreibt den Schalter bei jedem Laden zurueck. Am Display
    // ist er nie gesetzt - ohne Riegel stuende nach dem ersten Laden '0' im Speicher.
    tasks.persistAssignedToMe();
    assert.equal(store.get(WALL_KEY), '1', 'auch das Zurueckschreiben beim Laden laesst den Wert stehen');
    // Gegenstueck: beim Menschen schreibt derselbe Aufruf weiter.
    baseState();
    tasks.state.user = { id: 1 };
    tasks.persistAssignedToMe();
    assert.equal(store.get(KEY), '0', 'der Mensch ohne Filter schreibt seine Abwahl');
  } finally {
    tasks.state.user = vorher;
    store.clear();
  }
});

// --------------------------------------------------------
// Die Gruppierung bleibt pro Geraet stehen (D#2397)
// --------------------------------------------------------
// Wie `yuvomi-tasks-view`: die Wahl gehoert dem Geraet, nicht dem Konto. Der
// Aufruf des Lesers im Seitenaufbau steht in test:display-task-entry-points.
const GROUP_KEY = 'yuvomi-tasks-group';

test('die Gruppierung im Blatt wird gemerkt und nach einem Neuladen wiederhergestellt', () => {
  const button = (tabId) => {
    const b = new SheetEl({ dataset: { tabId } });
    b.closest = () => b;
    return b;
  };
  try {
    baseState();
    store.clear();
    tasks.state.groupMode = 'category';
    const buttons = [button('category'), button('due')];
    const heard = {};
    // Die Leiste traegt schon eine Kapsel: attachSegmentIndicator kehrt dann
    // mit ihr zurueck, gemessen wird nur die Verdrahtung des Umschalters.
    const bar = {
      querySelectorAll: () => buttons,
      querySelector: () => ({ _segHandle: {} }),
      addEventListener: (type, fn) => { heard[type] = fn; },
      getBoundingClientRect: () => ({ left: 0, right: 0 }),
    };
    const panel = { querySelector: (sel) => (sel === '#group-mode-toggle' ? bar : null) };
    const container = { querySelector: () => null, querySelectorAll: () => [] };

    tasks.wireGroupMode(/** @type {any} */ (panel), /** @type {any} */ (container));
    heard.click({ target: buttons[1] });
    assert.equal(tasks.state.groupMode, 'due', 'die Wahl gilt sofort');
    assert.equal(store.get(GROUP_KEY), 'due', 'und steht im Speicher dieses Geraets');

    tasks.state.groupMode = 'category';
    tasks.restoreGroupMode();
    assert.equal(tasks.state.groupMode, 'due', 'der naechste Aufbau startet mit ihr');
  } finally {
    tasks.state.groupMode = 'category';
    store.clear();
  }
});

test('ein ungueltiger oder fehlender Wert faellt auf „Kategorie" zurueck', () => {
  try {
    for (const wert of ['bogus', '', 'constructor', null]) {
      store.clear();
      if (wert !== null) store.set(GROUP_KEY, wert);
      tasks.state.groupMode = 'due';
      tasks.restoreGroupMode();
      assert.equal(tasks.state.groupMode, 'category', `gespeichert: ${JSON.stringify(wert)}`);
    }
  } finally {
    tasks.state.groupMode = 'category';
    store.clear();
  }
});

test('ein gesperrter Speicher bricht weder das Merken noch das Wiederherstellen', () => {
  const echt = globalThis.localStorage;
  globalThis.localStorage = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  try {
    tasks.state.groupMode = 'due';
    assert.doesNotThrow(() => tasks.restoreGroupMode());
    assert.equal(tasks.state.groupMode, 'category', 'ohne Speicher gilt der Standard');
    assert.doesNotThrow(() => tasks.setGroupMode(
      /** @type {any} */ ({ querySelector: () => null, querySelectorAll: () => /** @type {any} */ ([]) }), 'due'));
    assert.equal(tasks.state.groupMode, 'due', 'die Wahl gilt trotzdem in dieser Sitzung');
  } finally {
    globalThis.localStorage = echt;
    tasks.state.groupMode = 'category';
  }
});

// ---------------------------------------------------------------------------
// The reminder list a synced task comes from (#3800)
// ---------------------------------------------------------------------------

const LISTS = [{ id: 4, name: 'Garten', account_name: null }, { id: 7, name: 'Privat', account_name: 'Arbeit' }, { id: 9, name: 'Privat', account_name: 'Zuhause' }];
/** The group of the reminder lists, or undefined. */
const listGroup = () => tasks.filterSheetGroups().find((group) => group.heading === 'tasks.syncTargetLabel');

test('the sheet offers the reminder lists, folded until one is chosen, and nothing without a sync (#3800)', () => {
  baseState({ syncedLists: [] });
  assert.equal(listGroup(), undefined, 'a household without a sync sees no new group');

  tasks.state.syncedLists = LISTS;
  assert.equal(listGroup().fold, 'closed');
  const chips = select(parseHtml(listGroup().html), '[data-filter="synced_list"]');
  assert.deepEqual(chips.map((chip) => [chip.getAttribute('data-value'), chip.textContent.trim()]),
    [['4', 'Garten'], ['7', 'Privat · Arbeit'], ['9', 'Privat · Zuhause']]);

  tasks.state.filters.synced_list = ['7'];
  assert.equal(listGroup().fold, 'open', 'what filters is never hidden behind a fold');
  assert.equal(tasks.activeFilterCount(), 1);
  assert.deepEqual(new URLSearchParams(tasks.taskQuery().slice(1)).getAll('synced_list'), ['7']);
});

test('a saved set keeps its list, two lists of one name stay two sets, a list that is gone leaves it (#3800)', () => {
  baseState({ syncedLists: LISTS });
  tasks.saveRecentFilter({ ...emptySet, synced_list: ['7'] });
  tasks.saveRecentFilter({ ...emptySet, synced_list: ['9'] });
  assert.equal(raw().length, 2);
  const [first] = tasks.filterSheetGroups();
  assert.equal(first.heading, 'tasks.filterGroupRecent');
  assert.match(first.html, /Privat · Zuhause/);

  tasks.state.syncedLists = LISTS.slice(0, 2);
  assert.deepEqual(tasks.getRecentFilters().map((set) => set.synced_list), [['7']]);
  assert.equal(raw().length, 2, 'the storage stays as it is');
  tasks.state.metaStale.syncedLists = true;
  assert.equal(tasks.getRecentFilters().length, 2, 'an old copy of the lists takes nothing away');
  put({ status: ['open'], synced_list: ['9'] });
  assert.equal(tasks.filterSheetGroups().some((group) => group.heading === 'tasks.filterGroupRecent'), false,
    'but a chip never sets a list it cannot name');
  tasks.state.metaStale.syncedLists = false;
  put({ status: ['open'] });
  assert.deepEqual(tasks.getRecentFilters()[0].synced_list, [], 'a set saved before the axis existed');
});

// #4163: a started task used to drop out of the default list. "Due by today"
// and the Routines tab already treat "in_progress" as still to do; the
// default status filter itself did not, and nothing persisted the "In
// progress" chip across a reload - so the task came back after any reload.
test('#4163: der Standard-Statusfilter ist Offen + In Bearbeitung, nicht nur Offen', () => {
  assert.deepEqual(tasks.DEFAULT_STATUS_FILTER, ['open', 'in_progress'],
    'eine begonnene Aufgabe gehoert weiter zum "noch zu tun" wie in der Heute-Liste und bei den Routinen');
  assert.deepEqual(tasks.defaultFilters().status, ['open', 'in_progress']);
});

test('#4163: ein frisch geladener Statusfilter zeigt eine begonnene Aufgabe', () => {
  baseState({ filters: tasks.defaultFilters() });
  tasks.state.tasks = [
    { id: 1, title: 'offen', status: 'open' },
    { id: 2, title: 'begonnen', status: 'in_progress' },
    { id: 3, title: 'erledigt', status: 'done' },
  ];
  assert.match(tasks.taskQuery(), /status=open&status=in_progress/,
    'der Server bekommt beide Status, nicht nur "open"');
  // Der Knopf zeigt im Ruhezustand keine Zahl - der neue Standard ist "kein Filter".
  assert.equal(tasks.activeFilterCount(), 0);
});

test('#4163: "Filter zuruecksetzen" fuehrt zum neuen Standard, nicht zu "Offen" allein', async () => {
  baseState({ filters: { status: ['done'], priority: ['high'], assigned_to: [], category: [], tags: [] } });
  const { container } = mountSheet();
  await tasks.resetTaskFilters(container);
  assert.deepEqual(tasks.state.filters.status, ['open', 'in_progress']);
  assert.equal(tasks.activeFilterCount(), 0);
});
