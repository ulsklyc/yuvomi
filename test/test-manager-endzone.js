/**
 * Test: Verwalter-Dialoge in der D10-Zeilen-Endzone (#2152)
 * Zweck: Rendert die Zeilen der Verwalter - Kategorien (geteilte Komponente
 *        fuer Budget, Aufgaben, Kontakte, Einkauf, Vorrat, Inventar, Notizen),
 *        Tags, Abo-Kategorien und Zahlungsarten, Schnelllinks, Familie, seit
 *        #2180 die Modulreihenfolge in Einstellungen > Navigation - und
 *        prueft am Markup, was DESIGN.md D10 verlangt:
 *          - am Zeilenende [hoechstens EINE sichtbare Handlung][Mehr][Griff],
 *            der Griff zuletzt und nur in sortierbaren Listen;
 *          - Umbenennen/Bearbeiten und Loeschen stehen im Mehr-Menue, das
 *            Loeschen mit `danger`; kein sichtbarer Papierkorb;
 *          - der Griff ist ein Knopf mit Objekt im Namen, und die Pfeiltasten
 *            am Griff verschieben die Zeile ueber denselben Weg wie das Menue.
 *        test:control-dialect zaehlt dieselben Regeln als Text ueber alle
 *        Module; diese Suite rendert die echten Zeilen mit echten Daten.
 * Ausfuehren: npm run test:manager-endzone
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf } from './lit-markup.js';

globalThis.HTMLElement = globalThis.HTMLElement ?? class HTMLElement extends EventTarget {};
globalThis.CustomEvent = globalThis.CustomEvent ?? class CustomEvent extends Event {
  constructor(type, init = {}) { super(type, init); this.detail = init.detail; }
};
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
globalThis.CSS = globalThis.CSS ?? { escape: String };
const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();
globalThis.window = globalThis.window ?? {};
globalThis.window.yuvomi = { ...globalThis.window.yuvomi, showToast() {} };
globalThis.window.matchMedia = globalThis.window.matchMedia ?? (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const defined = new Map();
globalThis.customElements = {
  define(name, ctor) { defined.set(name, ctor); },
  get(name) { return defined.get(name); },
};

await import('../public/components/category-manager/index.ts');
const { groupSection } = await import('../public/components/category-manager/markup.ts');
const { moveCategory } = await import('../public/components/category-manager/reorder.ts');
await import('../public/components/tag-manager.ts');
const CategoryManager = defined.get('yuvomi-category-manager');
const TagManager = defined.get('yuvomi-tag-manager');
// The test hooks take partial rows and fake nodes on purpose, as they did when the page was untyped JS; the parts themselves are typed.
const { __test: subscriptions } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
// The quick-links manager renders with lit-html since Phase 3, P2: lit-html needs a real DOM
// (TreeWalker, <template>) and does not load on test/mini-dom.js. Its cases here moved to the
// browser (test:quick-links-browser, test:component-harness) - see each former case below.
const { sortableSet } = await import('../public/utils/sortable.ts');
const { memberRow } = await import('../public/settings/pages/admin-family/members.ts');
const { inviteRow } = await import('../public/settings/pages/admin-family/invites.ts');

// ---------------------------------------------------------------------------
// Lesen des Markups
// ---------------------------------------------------------------------------

/** Jedes `<li ...>` bis zum naechsten `<li` derselben Ebene ist eine Zeile; Unterlisten trennt `cat-sublist`. */
function rowsOf(html, rowClass) {
  const re = new RegExp(`<li class="${rowClass}[" ]`, 'g');
  const starts = [...html.matchAll(re)].map((m) => m.index);
  return starts.map((start, i) => {
    const end = starts[i + 1] ?? html.length;
    const row = html.slice(start, end);
    // Die Unterliste gehoert nicht zur Endzone der Elternzeile.
    const sub = row.indexOf('<ul class="cat-sublist"');
    return sub === -1 ? row : row.slice(0, sub);
  });
}

/**
 * Die sichtbaren Bedienziele am Zeilenende, in Reihenfolge: `more` (der
 * Mehr-Knopf), `handle` (der Griff), `action` (jede andere `.row-action`).
 * Menue-Eintraege stehen im Popover und zaehlen nicht.
 */
function endzone(row) {
  const out = [];
  for (const m of row.matchAll(/<button\b[^>]*>/g)) {
    const tag = m[0];
    if (/popover-menu__item/.test(tag)) continue;
    const cls = (tag.match(/class="([^"]*)"/) || [])[1] ?? '';
    if (/\bpopover-menu__trigger\b/.test(cls)) out.push('more');
    else if (/\b(?:list-row|settings-member)__drag\b/.test(cls)) out.push('handle');
    else if (/\brow-action\b/.test(cls)) out.push('action');
  }
  return out;
}

/** Die Eintraege des Mehr-Menues: `{ action, danger, disabled, attrs }`. */
function menuItems(row) {
  return [...row.matchAll(/<button\b[^>]*class="popover-menu__item[^"]*"[^>]*>/g)].map((m) => ({
    action: (m[0].match(/data-action="([^"]*)"/) || [])[1],
    danger: /popover-menu__item--danger/.test(m[0]),
    disabled: /\sdisabled[\s>]/.test(m[0]),
    tag: m[0],
  }));
}

function handleTag(row) {
  return (row.match(/<button\b[^>]*list-row__drag[^>]*>/) || [])[0] ?? '';
}

/** D10 als eine Aussage: hoechstens eine Handlung, dann Mehr, der Griff zuletzt. */
function assertD10(zone, { sortable }, where) {
  const actions = zone.filter((k) => k === 'action');
  assert.ok(actions.length <= 1, `${where}: ${actions.length} sichtbare Handlungen (${zone.join(', ')})`);
  const more = zone.indexOf('more');
  if (more !== -1) assert.ok(!zone.slice(more + 1).includes('action'), `${where}: Handlung hinter dem Mehr-Knopf (${zone.join(', ')})`);
  if (sortable) assert.equal(zone.at(-1), 'handle', `${where}: der Griff steht nicht zuletzt (${zone.join(', ')})`);
  else assert.ok(!zone.includes('handle'), `${where}: Griff in einer Liste ohne Reihenfolge`);
}

// ---------------------------------------------------------------------------
// Kategorien-Verwalter (eine Komponente fuer alle Module)
// ---------------------------------------------------------------------------

function categoryManager(cats, opts = {}) {
  const manager = new CategoryManager();
  manager._renderShell = () => {};
  manager._load = () => {};
  manager.configure({ basePath: '/budget/categories', ...opts });
  manager._cats = cats;
  return manager;
}

test('Kategorien: Zeile endet [Mehr][Griff], Umbenennen/Auf/Ab/Loeschen im Menue, Loeschen danger', () => {
  const manager = categoryManager([{ key: 'a', name: 'Lebensmittel' }, { key: 'b', name: 'Wohnen' }, { key: 'c', name: 'Freizeit' }]);
  const rows = rowsOf(markupOf(groupSection(manager, { key: '', labelKey: '' })), 'cat-row');
  assert.equal(rows.length, 3);
  rows.forEach((row, i) => {
    const zone = endzone(row);
    assertD10(zone, { sortable: true }, `Zeile ${i + 1}`);
    assert.deepEqual(zone, ['more', 'handle']);
    const items = menuItems(row);
    assert.deepEqual(items.map((x) => x.action), ['rename', 'up', 'down', 'delete']);
    assert.deepEqual(items.filter((x) => x.danger).map((x) => x.action), ['delete']);
    assert.equal(items[1].disabled, i === 0, 'Nach oben am Listenanfang gesperrt');
    assert.equal(items[2].disabled, i === rows.length - 1, 'Nach unten am Listenende gesperrt');
    assert.doesNotMatch(row, /<span class="cat-row__handle"/, 'kein role="img"-Griff vor der Zeile');
  });
  // Der Griff nennt Objekt und Position.
  assert.match(handleTag(rows[1]), /aria-label="shopping\.reorderHandle\{&quot;name&quot;:&quot;Wohnen&quot;\}, shopping\.reorderPosition\{&quot;index&quot;:2,&quot;total&quot;:3\}"/);
  assert.match(handleTag(rows[1]), /data-reorder-handle/);
});

test('Kategorien: Unterkategorien tragen dieselbe Endzone', () => {
  const manager = categoryManager([{ key: 'a', name: 'Haushalt', type: 'expense', subcategories: [{ key: 's1', name: 'Strom' }, { key: 's2', name: 'Wasser' }] }],
    { supportsSubcategories: true, groups: [{ key: 'expense', labelKey: 'x', subcategories: true }] });
  const html = markupOf(groupSection(manager, { key: 'expense', labelKey: 'x', subcategories: true }));
  const subRows = rowsOf(html, 'cat-subrow');
  assert.equal(subRows.length, 2);
  for (const row of subRows) {
    assert.deepEqual(endzone(row), ['more', 'handle']);
    assert.deepEqual(menuItems(row).map((x) => x.action), ['sub-rename', 'sub-up', 'sub-down', 'sub-delete']);
    assert.match(handleTag(row), /cat-subrow__handle/);
  }
});

/**
 * Ein Kategorien-Verwalter mit Attrappen-Zeilen: je Schluessel ein Griff und
 * ein Mehr-Knopf, die sich ins Protokoll `focused` eintragen. Gespeichert wird
 * ueber den echten `_move`/`_persistOrder`; die Antwort des Servers haelt der
 * Test in der Hand (`answers`), damit er zwei Schritte ueberlappen lassen kann.
 */
function reorderRig(keys) {
  const manager = categoryManager(keys.map((key) => ({ key, name: key.toUpperCase() })));
  manager._renderGroup = () => {};
  const focused = [];
  const rows = new Map();
  for (const key of keys) {
    const rowEl = { dataset: { key } };
    const handle = { focus: () => focused.push(`${key}:handle`) };
    const more = { focus: () => focused.push(`${key}:more`) };
    handle.closest = (sel) => (sel === '[data-reorder-handle]' ? handle : sel === '.cat-row' ? rowEl : sel.includes('cat-row') ? rowEl : null);
    more.closest = () => rowEl;
    rowEl.querySelector = () => null;
    rowEl.querySelectorAll = (sel) => (sel === '[data-reorder-handle]' ? [handle] : sel === '.row-action--more' ? [more] : []);
    rows.set(key, { rowEl, handle });
  }
  manager._groupsEl = { querySelector: (sel) => rows.get((sel.match(/data-key="([^"]*)"/) || [])[1])?.rowEl ?? null };
  const answers = [];
  globalThis.__apiStub = {
    patch: (_path, body) => new Promise((resolve, reject) => {
      const answer = () => resolve({ data: body.order.map((key) => ({ key, name: key.toUpperCase() })) });
      answer.fail = () => { const err = new Error('offline'); err.status = 500; err.data = {}; reject(err); };
      answers.push(answer);
    }),
  };
  const press = (key, arrow) => manager._onKeydown({ key: arrow, target: rows.get(key).handle, preventDefault() {} });
  return { manager, focused, answers, press };
}

test('Kategorien: Pfeiltasten am Griff verschieben die Zeile, der Fokus bleibt auf dem Griff', { timeout: 5000 }, async () => {
  const { manager, focused, answers, press } = reorderRig(['a', 'b']);
  try {
    const run = press('b', 'ArrowUp');
    await new Promise((r) => setImmediate(r));
    assert.equal(answers.length, 1, 'genau eine Speicheranfrage');
    answers[0]();
    await run;
    assert.deepEqual(manager._cats.map((c) => c.key), ['b', 'a']);
    assert.deepEqual(focused, ['b:handle']);
    // Derselbe Schritt aus dem Menue gibt den Fokus an den Mehr-Knopf.
    const menu = moveCategory(manager, 'b', 1);
    await new Promise((r) => setImmediate(r));
    answers[1]();
    await menu;
    assert.deepEqual(focused, ['b:handle', 'b:more']);
    // Andere Tasten und andere Ziele bleiben unberuehrt.
    await manager._onKeydown({ key: 'Enter', target: { closest: () => ({}) }, preventDefault() { throw new Error('nicht abfangen'); } });
    await manager._onKeydown({ key: 'ArrowDown', target: { closest: () => null }, preventDefault() { throw new Error('nicht abfangen'); } });
    assert.equal(answers.length, 2);
  } finally {
    delete globalThis.__apiStub;
  }
});

test('Kategorien: ein Zug zur Zeit - ein zweiter Schritt waehrend der Anfrage entfaellt, ein gezogener wird zurueckgenommen (Codex an #2177)', { timeout: 5000 }, async () => {
  // Bis zum Fix liefen zwei Schritte nebeneinander: der zweite rechnete auf
  // dem unbestaetigten Stand des ersten, und scheiterte der erste, stand eine
  // Folge da, die es nirgends gab.
  const { manager, focused, answers, press } = reorderRig(['a', 'b', 'c']);
  try {
    const first = press('a', 'ArrowDown');
    const second = press('c', 'ArrowUp');
    await new Promise((r) => setImmediate(r));
    assert.equal(answers.length, 1, 'der zweite Schritt startet keine Anfrage');
    assert.equal(manager._reorderBusy, true);
    answers[0].fail();
    await first;
    await second;
    assert.deepEqual(manager._cats.map((c) => c.key), ['a', 'b', 'c'], 'gescheitert: der gespeicherte Stand bleibt');
    assert.equal(manager._reorderBusy, false);
    // Nach der Antwort zaehlt der naechste Druck wieder, und der Fokus bleibt am Griff.
    const third = press('c', 'ArrowUp');
    await new Promise((r) => setImmediate(r));
    assert.equal(answers.length, 2);
    answers[1]();
    await third;
    assert.deepEqual(manager._cats.map((c) => c.key), ['a', 'c', 'b']);
    assert.deepEqual(focused, ['c:handle']);
  } finally {
    delete globalThis.__apiStub;
  }
});

// ---------------------------------------------------------------------------
// Tag-Verwalter
// ---------------------------------------------------------------------------

test('Tags: Zeile endet [Mehr] ohne Griff, Umbenennen und Entfernen (danger) im Menue', () => {
  const manager = new TagManager();
  const row = markupOf(manager._rowMarkup('einkauf', 4, 0));
  const zone = endzone(row);
  assertD10(zone, { sortable: false }, 'Tag-Zeile');
  assert.deepEqual(zone, ['more']);
  const items = menuItems(row);
  assert.deepEqual(items.map((x) => x.action), ['tag-rename', 'tag-delete']);
  assert.match(items[0].tag, /data-rename-start="einkauf"/);
  assert.match(items[1].tag, /data-delete-start="einkauf"/);
  assert.ok(items[1].danger && !items[0].danger);
  assert.doesNotMatch(row, /row-action--danger/);
  assert.match(row, /aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;einkauf&quot;\}"/);
});

test('Tags: nach Entfernen geht der Fokus an den Mehr-Knopf der Zeile an ihrem Platz', () => {
  const manager = new TagManager();
  const focused = [];
  const rowOf = (tag) => ({ dataset: { tag }, querySelector: (sel) => (sel === '.row-action--more' ? { focus: () => focused.push(tag) } : null) });
  manager._listEl = { querySelectorAll: () => [rowOf('a'), rowOf('c')], querySelector: () => null };
  manager._focusAfter = { tag: null, fallbackIndex: 1 };
  manager._restoreFocus();
  assert.deepEqual(focused, ['c']);
  // Umbenennen: die Zeile unter ihrem neuen Namen.
  manager._focusAfter = { tag: 'a', fallbackIndex: 1 };
  manager._restoreFocus();
  assert.deepEqual(focused, ['c', 'a']);
  // Die letzte Zeile entfernt: an die davor.
  manager._focusAfter = { tag: null, fallbackIndex: 5 };
  manager._restoreFocus();
  assert.deepEqual(focused, ['c', 'a', 'c']);
});

test('Tags: Escape im Umbenennen bricht nur die Zeile ab, nicht den Dialog', () => {
  const manager = new TagManager();
  manager._tags = [{ tag: 'a', count: 1 }, { tag: 'b', count: 2 }];
  manager._open = { tag: 'b', mode: 'rename' };
  let rendered = 0;
  manager._renderList = () => { rendered += 1; };
  // Esc waehrend einer IME-Umwandlung gehoert der Umwandlung (Codex an #2177):
  // das Feld bleibt offen, der Name ungespeichert, aber nicht verworfen.
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    manager._onKeydown({ key: 'Escape', ...composing, target: { closest: () => ({}) }, preventDefault() { throw new Error('nicht abfangen'); }, stopPropagation() { throw new Error('nicht abfangen'); } });
  }
  assert.deepEqual(manager._open, { tag: 'b', mode: 'rename' });
  assert.equal(rendered, 0);
  let stopped = false;
  let prevented = false;
  manager._onKeydown({ key: 'Escape', target: { closest: () => ({}) }, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(manager._open, null);
  assert.equal(rendered, 1);
  assert.ok(stopped && prevented, 'der Dialog darunter bekommt das Escape nicht');
  assert.deepEqual(manager._focusAfter, { tag: 'b', fallbackIndex: 1 });
  // Ohne offene Zeile gehoert Escape dem Dialog.
  manager._onKeydown({ key: 'Escape', target: { closest: () => ({}) }, preventDefault() { throw new Error('nicht abfangen'); }, stopPropagation() { throw new Error('nicht abfangen'); } });
});

// ---------------------------------------------------------------------------
// Abo-Verwalter (Kategorien und Zahlungsarten)
// ---------------------------------------------------------------------------

test('Abos: Zeile endet [Mehr][Griff], Bearbeiten/Auf/Ab/Loeschen im Menue, Loeschen danger', () => {
  const cats = [{ id: 1, name: 'Streaming', color: '#123456' }, { id: 2, name: 'Software', color: '#654321' }];
  for (const [items, kind] of [[cats, 'categories'], [[{ id: 7, name: 'Karte' }, { id: 8, name: 'Konto' }], 'methods']]) {
    const rows = rowsOf(markupOf(subscriptions.metadataRows(items, kind)).replace(/<li data-id/g, '<li class="meta" data-id'), 'meta');
    assert.equal(rows.length, 2);
    rows.forEach((row, i) => {
      const zone = endzone(row.split('subscriptions-metadata-row__edit')[0]);
      assertD10(zone, { sortable: true }, `${kind} ${i + 1}`);
      assert.deepEqual(zone, ['more', 'handle']);
      const entries = menuItems(row);
      assert.deepEqual(entries.map((x) => x.action), ['meta-edit', 'meta-up', 'meta-down', 'meta-delete']);
      assert.deepEqual(entries.filter((x) => x.danger).map((x) => x.action), ['meta-delete']);
      assert.match(entries[0].tag, /data-act="edit"/);
      assert.match(entries.at(-1).tag, /data-act="delete"/);
      assert.equal(entries[1].disabled, i === 0);
      assert.equal(entries[2].disabled, i === 1);
      assert.doesNotMatch(row, /row-action--danger/);
      assert.match(handleTag(row), /data-meta-handle/);
      assert.match(handleTag(row), /aria-label="shopping\.reorderHandle/);
    });
  }
});

test('Abos: eine einzelne Zeile hat weder Griff noch Auf/Ab', () => {
  const [row] = rowsOf(markupOf(subscriptions.metadataRows([{ id: 1, name: 'Streaming', color: '#123456' }], 'categories')).replace(/<li data-id/g, '<li class="meta" data-id'), 'meta');
  assert.deepEqual(endzone(row), ['more']);
  assert.deepEqual(menuItems(row).map((x) => x.action), ['meta-edit', 'meta-delete']);
});

// ---------------------------------------------------------------------------
// Schnelllinks-Verwalter
// ---------------------------------------------------------------------------

// Schnelllinks: [Bearbeiten][Griff] - held in the browser since Phase 3, P2
// (test:component-harness, "the row ends [edit][handle] ...").

// ---------------------------------------------------------------------------
// Familie (Mitglieder, Einladungen)
// ---------------------------------------------------------------------------

const member = (id, name, extra = {}) => ({
  id, username: `u${id}`, display_name: name, role: 'member', family_role: 'other', avatar_color: '#123456',
  sort_order: 1, is_household_member: true, is_worker: false, deactivated_at: null, ...extra,
});

test('Familie: Mitgliedszeile endet [Mehr][Griff], der Zeilentipp bearbeitet, Entfernen danger im Menue (R22 D13)', () => {
  const row = markupOf(memberRow(member(2, 'Zoe', { birth_date: '2010-04-05', phone: '0170 1', email: 'z@x.de' }), 1, { orderable: true, aligned: true }));
  const zone = endzone(row);
  assertD10(zone, { sortable: true }, 'Mitglied');
  assert.deepEqual(zone, ['more', 'handle'], 'kein Stift neben Mehr und Griff');
  // Der Name ist der Knopf der Zeile: er traegt Bearbeiten, seine Flaeche deckt die Zeile (settings.css).
  assert.match(row, /<button type="button" class="settings-member__name settings-member__open" data-member-name data-edit-user="2" aria-label="[^"]*Zoe[^"]*">Zoe<\/button>/);
  assert.doesNotMatch(row, /edit-2|pencil/, 'kein Stift-Zeichen');
  // Der Geburtstag steht nicht in der Zeile, Telefon und Adresse schon.
  assert.doesNotMatch(row, /05\.04|2010|memberBirthday/);
  assert.match(row, /z@x\.de/);
  const items = menuItems(row);
  assert.deepEqual(items.map((x) => x.action), ['reset-member-layout', 'remove-member']);
  assert.ok(!items[0].danger);
  assert.match(items[0].tag, /data-reset-layout="2"/);
  assert.match(items[0].tag, /data-name="Zoe"/);
  assert.ok(items[1].danger);
  assert.match(items[1].tag, /data-delete-user="2"/);
  assert.match(items[1].tag, /data-name="Zoe"/);
  assert.doesNotMatch(row, /row-action--danger/);
});

test('Familie: die eigene Zeile hat Layout zuruecksetzen im Mehr-Menue, der Griff bleibt zuletzt', () => {
  const row = markupOf(memberRow(member(1, 'Mara', { role: 'admin' }), 1, { orderable: true, aligned: true }));
  assert.deepEqual(endzone(row), ['more', 'handle']);
  assert.deepEqual(menuItems(row).map((x) => x.action), ['reset-member-layout']);
  assert.match(row, /data-edit-user="1"/, 'auch die eigene Zeile oeffnet per Tipp');
  assert.ok(row.indexOf('popover-menu__trigger') < row.indexOf('settings-member__drag'), 'das Mehr-Menue steht vor dem Griff');
  // Ehemalig: kein Bearbeiten, kein Layout-Zuruecksetzen, aber Reaktivieren und Entfernen, der Platzhalter des Griffs am Ende.
  const former = markupOf(memberRow(member(3, 'Alt', { deactivated_at: '2026-01-01T00:00:00Z' }), 1, { orderable: false, aligned: true }));
  assert.deepEqual(endzone(former), ['more']);
  assert.deepEqual(menuItems(former).map((x) => x.action), ['reactivate-member', 'remove-member']);
  assert.doesNotMatch(former, /data-edit-user/, 'Ehemalige lassen sich nicht bearbeiten');
  assert.ok(former.indexOf('popover-menu__trigger') < former.indexOf('settings-member__drag--none'));
});

test('Familie: Einladung widerrufen steht im Mehr-Menue (danger)', () => {
  const row = markupOf(inviteRow({ id: 9, display_name: 'Oma', family_role: 'other', role: 'member', expires_at: '2026-12-01T00:00:00Z' }));
  assert.deepEqual(endzone(row), ['more']);
  const items = menuItems(row);
  assert.deepEqual(items.map((x) => x.action), ['revoke-invite']);
  assert.ok(items[0].danger);
  assert.match(items[0].tag, /data-revoke-invite="9"/);
});

// ---------------------------------------------------------------------------
// Sortable-Instanzen der sich neu aufbauenden Dialoge (Codex an #2177)
// ---------------------------------------------------------------------------

test('sortableSet: clear() gibt alle frei, eine nach dem Schliessen fertige Instanz stirbt sofort', async () => {
  assert.equal(typeof sortableSet, 'function', 'utils/sortable.ts exportiert sortableSet');
  const destroyed = [];
  let release;
  const late = new Promise((r) => { release = r; });
  const make = (name) => ({ name, destroy: () => destroyed.push(name) });
  const queue = [Promise.resolve(make('erste')), late];
  const set = sortableSet({ create: () => queue.shift() });
  const list = { isConnected: true };
  await set.add(list, {});
  assert.equal(set.size(), 1);
  const pending = set.add(list, {});
  set.clear();
  assert.deepEqual(destroyed, ['erste']);
  release(make('spaet'));
  assert.equal(await pending, null);
  assert.deepEqual(destroyed, ['erste', 'spaet'], 'die spaete Instanz wird zerstoert statt zu verwaisen');
  assert.equal(set.size(), 0);
  // Eine Liste, die schon aus dem Dokument ist, bekommt keine Instanz.
  const gone = sortableSet({ create: async () => make('weg') });
  assert.equal(await gone.add({ isConnected: false }, {}), null);
  assert.equal(destroyed.at(-1), 'weg');
});

test('Abos: der Verwalten-Dialog gibt seine Sortable-Instanzen beim Schliessen und Neuaufbau frei', async () => {
  /** @type {any[]} */
  const opened = [];
  globalThis.__openModal = (opts) => { opened.push(opts); };
  globalThis.__apiStub = { get: async () => ({ data: [] }) };
  try {
    subscriptions.openMetadataModal();
  } finally {
    delete globalThis.__openModal;
    delete globalThis.__apiStub;
  }
  assert.equal(opened.length, 1, 'der Dialog geht auf');
  for (const opts of opened) assert.equal(typeof opts.onClose, 'function', `${opts.title}: kein onClose, die Instanzen verwaisen`);
  // The quick-links manager is held by behaviour since Phase 3, P1 (test:quick-links-browser,
  // "sortable: a rebuilt manager frees the instance of the old list ..."), and since P2 it
  // does not load here at all (lit-html needs a real DOM). The subscriptions manager is held
  // by behaviour since subscriptions PR 3: the loader's sortableSet writes 'add' and 'clear'
  // in their order (globalThis.__sortableSetLog), makeSortable writes each instance it makes
  // (globalThis.__sortableCalls).
  const [{ onClose, onSave }] = opened;
  /** @type {string[]} */
  const log = [];
  /** @type {{ el: { id: string } }[]} */
  const made = [];
  const hooks = /** @type {any} */ (globalThis);
  hooks.__sortableSetLog = log;
  hooks.__sortableCalls = made;
  try {
    onClose();
    assert.deepEqual(log, ['clear'], 'onClose gibt die Instanzen frei');
    log.length = 0;
    // Two drawn rebuilds: each frees the instances of the one before it, before it adds.
    onSave(metadataPanel());
    onSave(metadataPanel());
    assert.deepEqual(log, ['clear', 'add', 'add', 'clear', 'add', 'add'], 'der Neuaufbau gibt erst frei, dann legt er an');
    await new Promise((resolve) => setTimeout(resolve, 0)); // a lazy instance past the set shows up too
    assert.equal(made.length, 4, 'jede Instanz geht durch den Merker, keine an ihm vorbei');
    assert.deepEqual(made.map(({ el }) => el.id),
      ['subscription-category-list', 'subscription-method-list', 'subscription-category-list', 'subscription-method-list']);
  } finally {
    delete hooks.__sortableSetLog;
    delete hooks.__sortableCalls;
  }
});

/**
 * The panel of the subscriptions manager as onSave() wires it: an element for every selector,
 * and the two lists with two rows each, so both get a sortable instance (fewer than two rows
 * get none). lit-html does not draw on test/mini-dom.js, so the panel is a stand-in.
 */
function metadataPanel() {
  /** @param {string} [id] @returns {any} */
  const element = (id = '') => ({
    id, value: '', hidden: false, dataset: {}, children: [], isConnected: true,
    addEventListener() {}, removeEventListener() {},
    querySelector: () => element(), querySelectorAll: () => [], closest: () => element(),
  });
  const lists = ['subscription-category-list', 'subscription-method-list'].map((id) => ({ ...element(id), children: [element(), element()] }));
  return {
    ...element('panel'),
    querySelectorAll: (/** @type {string} */ selector) => (selector === '#subscription-category-list, #subscription-method-list' ? lists : []),
  };
}

// ---------------------------------------------------------------------------
// Ein Zug, der nicht gespeichert werden kann, nimmt sich zurueck (Codex an #2177)
// ---------------------------------------------------------------------------

/** Eine Liste, die Kinder umhaengen kann - mehr braucht der Rueckweg nicht. */
function fakeList(ids, extra = {}) {
  const list = {
    children: [],
    appendChild(row) { this.remove(row); this.children.push(row); row.parentElement = this; return row; },
    insertBefore(row, ref) {
      this.remove(row);
      const at = ref ? this.children.indexOf(ref) : -1;
      if (at < 0) this.children.push(row); else this.children.splice(at, 0, row);
      row.parentElement = this;
      return row;
    },
    remove(row) { const i = this.children.indexOf(row); if (i >= 0) this.children.splice(i, 1); },
    querySelectorAll() { return [...this.children]; },
    order() { return this.children.map((row) => row.dataset.id); },
    ...extra,
  };
  for (const id of ids) list.appendChild({ dataset: { id: String(id) } });
  return list;
}

test('restoreOrder: haengt die Zeilen in die gespeicherte Folge zurueck', async () => {
  const { restoreOrder } = await import('../public/utils/sortable.ts');
  assert.equal(typeof restoreOrder, 'function', 'utils/sortable.ts exportiert restoreOrder');
  const list = fakeList([2, 1, 3]);
  restoreOrder(list, [1, 2, 3], (row) => row.dataset.id);
  assert.deepEqual(list.order(), ['1', '2', '3']);
});

test('Abos: scheitert das Speichern eines Zugs, steht wieder die gespeicherte Reihenfolge da', { timeout: 5000 }, async () => {
  const saved = subscriptions.state.meta.categories;
  subscriptions.state.meta.categories = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }];
  // So steht die Liste nach dem Ziehen: SortableJS hat 2 schon vor 1 gehaengt.
  const list = fakeList([2, 1, 3], { id: 'subscription-category-list' });
  globalThis.__apiStub = { put: async () => { const err = new Error('boom'); err.status = 500; err.data = {}; throw err; } };
  try {
    const ok = await subscriptions.persistMetaOrder(list, [2, 1, 3]);
    assert.equal(ok, false);
    assert.deepEqual(list.order(), ['1', '2', '3'], 'der ungespeicherte Zug ist zurueckgenommen');
  } finally {
    delete globalThis.__apiStub;
    subscriptions.state.meta.categories = saved;
  }
});

test('Abos: ein Zug zur Zeit - ein Zug waehrend der Anfrage wird zurueckgenommen, scheitert der erste, steht der gespeicherte Stand da (Codex an #2177)', { timeout: 5000 }, async () => {
  const saved = subscriptions.state.meta.categories;
  subscriptions.state.meta.categories = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }];
  const list = fakeList([2, 1, 3], { id: 'subscription-category-list' });
  const answers = [];
  globalThis.__apiStub = {
    put: () => new Promise((_resolve, reject) => { answers.push(() => { const err = new Error('boom'); err.status = 500; err.data = {}; reject(err); }); }),
  };
  try {
    const first = subscriptions.persistMetaOrder(list, [2, 1, 3]);
    // Waehrenddessen zieht jemand die dritte Zeile nach oben.
    list.insertBefore(list.children[2], list.children[0]);
    assert.equal(await subscriptions.persistMetaOrder(list, [3, 2, 1]), null);
    assert.equal(answers.length, 1, 'kein zweiter Schreibversuch');
    assert.deepEqual(list.order(), ['2', '1', '3'], 'der zweite Zug ist zurueckgenommen');
    answers[0]();
    assert.equal(await first, false);
    assert.deepEqual(list.order(), ['1', '2', '3'], 'angezeigt ist, was gespeichert ist');
  } finally {
    delete globalThis.__apiStub;
    subscriptions.state.meta.categories = saved;
  }
});

test('Abos: die Sperre gilt je Liste - ein Zahlungsart-Zug neben einem haengenden Kategorie-Zug wird nicht mit fremder Folge zurueckgenommen (Codex an #2177)', { timeout: 5000 }, async () => {
  const saved = { categories: subscriptions.state.meta.categories, payment_methods: subscriptions.state.meta.payment_methods };
  subscriptions.state.meta.categories = [{ id: 1, name: 'A' }, { id: 2, name: 'B' }];
  subscriptions.state.meta.payment_methods = [{ id: 7, name: 'Karte' }, { id: 8, name: 'Konto' }];
  const cats = fakeList([2, 1], { id: 'subscription-category-list' });
  const methods = fakeList([8, 7], { id: 'subscription-method-list' });
  const answers = [];
  globalThis.__apiStub = {
    put: (_path, body) => new Promise((resolve, reject) => {
      answers.push({ body, ok: () => resolve({ data: true }), fail: () => { const err = new Error('boom'); err.status = 500; err.data = {}; reject(err); } });
    }),
  };
  try {
    const catMove = subscriptions.persistMetaOrder(cats, [2, 1]);
    const methodMove = subscriptions.persistMetaOrder(methods, [8, 7]);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(answers.map((a) => Object.keys(a.body)[0]), ['categories', 'payment_methods'], 'die Zahlungsarten speichern neben den Kategorien');
    assert.deepEqual(methods.order(), ['8', '7'], 'der Zahlungsart-Zug bleibt stehen, solange er speichert');
    answers[0].fail();
    assert.equal(await catMove, false);
    assert.deepEqual(cats.order(), ['1', '2'], 'die Kategorien aus IHRER gespeicherten Folge');
    assert.deepEqual(methods.order(), ['8', '7'], 'die Zahlungsarten unberuehrt');
    answers[1].fail();
    assert.equal(await methodMove, false);
    assert.deepEqual(methods.order(), ['7', '8'], 'die Zahlungsarten aus IHRER gespeicherten Folge');
  } finally {
    delete globalThis.__apiStub;
    subscriptions.state.meta.categories = saved.categories;
    subscriptions.state.meta.payment_methods = saved.payment_methods;
  }
});

// Schnelllinks: a refused move goes back - held in the browser since Phase 3, P2
// (test:quick-links-browser, "reorder refused: ...").

// Schnelllinks: one move at a time - held in the browser since Phase 3, P2
// (test:quick-links-browser, "reorder: one move at a time ...").

// ---------------------------------------------------------------------------
// Einstellungen > Navigation: Reihenfolge der Module (#2180)
// ---------------------------------------------------------------------------

const navRows = await import('../public/settings/pages/modules-navigation/rows.ts');
const { groupRows } = await import('../public/settings/pages/modules-navigation/view.ts');

/** Die Zeilen einer Gruppe als Markup, wie das Blatt sie zeichnet. @param {any[]} rows */
const sectionRowsHtml = (rows) => markupOf(groupRows(rows, { rows, mobile: [], busyId: null, savingPlaces: false }));

/** @returns {any} */
function navRow(id, label, extra = {}) {
  return { type: 'built-in', id, orderId: id, section: 1, label, icon: 'calendar', enabled: true, hidden: false, locked: false, sortable: true, ...extra };
}

/** Jede `<div class="settings-module-row ...">` bis zur naechsten ist eine Zeile. */
function navRowsOf(html) {
  const starts = [...html.matchAll(/<div class="settings-module-row[" ]/g)].map((m) => m.index);
  return starts.map((start, i) => html.slice(start, starts[i + 1] ?? html.length));
}

/** Die Endzone der Zeile; der Ausblenden-Knopf zaehlt als ihre eine sichtbare Handlung. */
function navEndzone(row) {
  const at = row.indexOf('settings-module-row__end');
  if (at === -1) return [];
  // Die eine Handlung ist seit R24 der Schalter "In meiner Navigation"
  // (`input role="switch"` in der geteilten Schalterzeile) - er zaehlt als
  // Handlung, wie vorher der Ausblenden-Knopf.
  return endzone(row.slice(at).replace(/<input type="checkbox" role="switch"/g, '<button class="row-action settings-module-hide"'));
}

test('Navigation: Zeile endet [Ausblenden][Mehr][Griff], kein sichtbares Auf/Ab-Paar mehr (#2180)', () => {
  const html = sectionRowsHtml([
    navRow('dashboard', 'Uebersicht', { locked: true, sortable: false }),
    navRow('calendar', 'Kalender'),
    navRow('tasks', 'Aufgaben'),
    navRow('notes', 'Notizen'),
  ]);
  // Bis #2180 stand ein Paar `.settings-module-move` je Zeile, dazu ein Griff
  // vor dem Symbol mit nativem `draggable="true"` (kein Touch, kein Tastaturweg).
  assert.doesNotMatch(html, /settings-module-move|data-module-move|draggable="true"|settings-module-drag/);
  const [locked, ...rows] = navRowsOf(html);
  assert.deepEqual(navEndzone(locked), [], 'eine gesperrte Zeile hat keine Endzone');
  rows.forEach((row, i) => {
    const zone = navEndzone(row);
    assertD10(zone, { sortable: true }, `Navigationszeile ${i + 1}`);
    assert.deepEqual(zone, ['action', 'more', 'handle']);
    assert.match(row, /<label class="toggle-row toggle-row--switch settings-module-hide">[\s\S]*?<input type="checkbox" role="switch" data-module-hide="\w+"/,
      'die eine Handlung ist der Schalter "In meiner Navigation" (R24)');
    assert.doesNotMatch(row, /eye-off|aria-pressed/, 'kein durchgestrichenes Auge, kein Umschaltknopf mehr');
    const items = menuItems(row);
    assert.deepEqual(items.map((x) => x.action), ['module-move-up', 'module-move-down']);
    assert.equal(items[0].disabled, i === 0, 'Nach oben in der ersten Zeile gesperrt');
    assert.equal(items[1].disabled, i === rows.length - 1, 'Nach unten in der letzten Zeile gesperrt');
    const handle = handleTag(row);
    assert.match(handle, /data-module-handle/);
    assert.match(handle, /aria-keyshortcuts="ArrowUp ArrowDown"/);
    assert.match(handle, /shopping\.reorderHandle\{&quot;name&quot;:&quot;\w+&quot;\}, shopping\.reorderPosition\{&quot;index&quot;:\d,&quot;total&quot;:3\}/);
    assert.equal(handle.match(/&quot;index&quot;:(\d)/)[1], String(i + 1), 'das Label nennt die Position');
  });
});

test('Navigation: allein in der Gruppe - weder Griff noch Menue, aber der Platz bleibt (Augen in einer Spur)', () => {
  const [row] = navRowsOf(sectionRowsHtml([navRow('budget', 'Budget')]));
  assert.deepEqual(navEndzone(row), ['action']);
  assert.equal(menuItems(row).length, 0);
  assert.equal((row.match(/settings-module-row__slot/g) || []).length, 2, 'Platzhalter fuer Mehr und Griff');
});

test('Navigation: ein Drittmodul ohne Ausblenden endet [Mehr][Griff]', () => {
  const html = sectionRowsHtml([
    navRow('third-party-a', 'Alpha', { type: 'third-party', status: 'x', accent: '' }),
    navRow('third-party-b', 'Beta', { type: 'third-party', status: 'x', accent: '' }),
  ]);
  const rows = navRowsOf(html);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual(navEndzone(row), ['more', 'handle']);
});

// Pfeiltasten, Mehr-Menue, Fokus, ein Speichern zur Zeit und der Rueckfall bei einem Fehler:
// test:settings-module-lists-browser. Hier die Rechnung dahinter.
test('Navigation: ein Schritt bleibt in seiner Gruppe und geht nie ueber eine gesperrte Zeile hinweg (#2180)', () => {
  const rows = [
    navRow('dashboard', 'Uebersicht', { locked: true, sortable: false }),
    navRow('budget', 'Budget', { section: 2 }),
    ...['calendar', 'tasks', 'notes'].map((id) => navRow(id, id)),
  ];
  const order = (/** @type {any[]} */ list) => list.map((row) => row.id);
  assert.deepEqual(order(navRows.stepRow(rows, 'tasks', -1)), ['dashboard', 'budget', 'tasks', 'calendar', 'notes']);
  assert.deepEqual(order(navRows.stepRow(rows, 'calendar', 1)), ['dashboard', 'budget', 'tasks', 'calendar', 'notes']);
  for (const [id, delta] of /** @type {Array<[string, number]>} */ ([['calendar', -1], ['notes', 1], ['budget', 1], ['dashboard', 1], ['gone', 1]])) {
    assert.equal(navRows.stepRow(rows, id, delta), rows, `${id}: kein Zug, also auch kein Speichern`);
  }
  // Ziehen zaehlt unter den Zeilen der Gruppe, die gesperrte eingeschlossen.
  assert.deepEqual(order(navRows.moveRow(rows, 1, 3, 1)), ['dashboard', 'budget', 'notes', 'calendar', 'tasks']);
  assert.deepEqual(navRows.shownOrder(rows), ['calendar', 'tasks', 'notes', 'budget'], 'gespeichert wird ohne die gesperrte');
});
