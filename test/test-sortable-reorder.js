/**
 * Tests: Sortieren per Ziehen - der Wrapper um SortableJS (public/utils/sortable.ts)
 *        und die Stellen, die ueber ihn ziehen: Verwalter-Zeilen, Aufgabenboard,
 *        Uebersicht.
 *
 * Statt SortableJS steht eine Attrappe, die nur faengt, womit `Sortable.create()`
 * gerufen wird: der Wrapper laeuft echt, gemessen werden die Optionen, die bei der
 * Bibliothek ankommen, und was nach einem Drop geschieht. Das Board laeuft als
 * gezeichnete Aufgaben-Seite (test/tasks-harness.js), Stylesheets ueber die kleine
 * Kaskade. Das Ziehen selbst messen test:managers-browser und
 * test:quick-links-browser im Browser.
 * Ausfuehren: npm run test:sortable-reorder
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { html } from 'lit-html';
import { getSupportedLocales } from '../public/i18n.js';
import { at, DESKTOP, PHONE, elementOf, parseHtml, sheet, token } from './css-cascade.js';
import { markupOf } from './lit-markup.js';
import { installGlobals } from './overview-harness/stage.js';
import { readFileSync } from './read-source.js';
import { taskRow, withTasks } from './tasks-harness.js';

const read = (/** @type {string} */ path) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** @type {Record<string, any>} */
const seen = /** @type {any} */ (globalThis);

// `sortablejs` wird zur Attrappe. Beide zaehlen mit, sobald sie geladen sind: das
// Paket und der Wrapper, unter jeder Schreibweise des Imports.
register(`data:text/javascript,${encodeURIComponent(`
  const js = (code) => ({ shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) });
  export async function resolve(specifier, context, nextResolve) {
    if (specifier === 'sortablejs') return js('globalThis.__packageLoaded = true; export default { create: (el, options) => { globalThis.__created.push({ el, options }); return { destroy() {} }; } };');
    const found = await nextResolve(specifier, context);
    if (!found.url.endsWith('/public/utils/sortable.ts') || specifier === found.url) return found;
    return js('globalThis.__sortableLoaded = true; export * from ' + JSON.stringify(found.url) + ';');
  }
`)}`);

seen.HTMLElement ??= class {};
seen.customElements ??= { define() {}, get() {} };

// Vor jeder anderen Seite: danach steht der Zaehler schon.
const { __test: dashboard } = await import('../public/pages/dashboard/index.ts');
const loadedWithDashboard = Boolean(seen.__sortableLoaded);

const { makeSortable } = await import('../public/utils/sortable.ts');
const packageWithWrapper = Boolean(seen.__packageLoaded);

/**
 * Ruft den echten Wrapper und liefert, was bei SortableJS ankam.
 * @param {Parameters<typeof makeSortable>[1]} options
 * @param {{ reduced?: boolean }} [env]
 */
async function created(options, { reduced = false } = {}) {
  /** @type {unknown[]} */
  const vibrated = [];
  const restore = installGlobals({
    __created: [],
    window: { matchMedia: (/** @type {string} */ query) => ({ matches: reduced && query.includes('prefers-reduced-motion') }) },
    navigator: { vibrate: (/** @type {unknown} */ pattern) => { vibrated.push(pattern); return true; } },
  });
  const list = {};
  await makeSortable(list, options);
  const calls = seen.__created;
  assert.equal(calls.length, 1, 'der Wrapper ruft Sortable.create() des npm-Pakets einmal');
  assert.equal(calls[0].el, list);
  return { options: calls[0].options, vibrated, restore };
}

// -------------------------------------------------------------- der Wrapper

test('makeSortable: ohne Liste oder ohne onEnd entsteht nichts (der Persistenz-Weg ist Pflicht)', async () => {
  assert.equal(await makeSortable(null, { onEnd: () => {} }), null);
  assert.equal(await makeSortable({}, {}), null);
});

test('makeSortable: ein Finger zieht erst nach kurzem Halten, die Maus sofort', async () => {
  const { options, restore } = await created({ onEnd() {} });
  restore();
  assert.ok(options.delay >= 100, `Haltezeit ${options.delay} ms - ohne sie naehme Scrollen die Zeile mit`);
  assert.equal(options.delayOnTouchOnly, true);
  assert.equal(options.forceFallback, true, 'kein natives Drag-and-Drop daneben');
});

test('makeSortable: SortableJS kommt erst mit der ersten Liste, nicht mit dem Wrapper', async () => {
  assert.equal(packageWithWrapper, false, 'der Import des Wrappers laedt das Paket nicht mit');
  (await created({ onEnd() {} })).restore();
  assert.equal(seen.__packageLoaded, true, 'Reichweite: der Zaehler springt an');
});

test('makeSortable: die Nachbarn weichen sichtbar aus, bei reduzierter Bewegung sofort', async () => {
  const moving = await created({ onEnd() {} });
  moving.restore();
  assert.ok(moving.options.animation > 0);
  const still = await created({ onEnd() {} }, { reduced: true });
  still.restore();
  assert.equal(still.options.animation, 0);
});

// Critique R23 (N3): das mitgefuehrte Abbild stand mit SortableJS' eigenen 80 % halb da, die Nachbarn federten mit --ease-glass.
test('makeSortable: das Ziehbild ist deckend, auch wenn es ein paar Bilder spaeter kommt; die Nachbarn weichen auf --ease-out aus', async () => {
  /** @type {(() => void)[]} */
  const frames = [];
  const clone = { style: { opacity: '0.8' } };
  let shown = false;
  const { options, restore } = await created({ onEnd() {} });
  const undo = installGlobals({
    requestAnimationFrame: (/** @type {() => void} */ fn) => { frames.push(fn); return frames.length; },
    document: { querySelector: (/** @type {string} */ sel) => (shown && sel === '.sortable-drag' ? clone : null) },
  });
  try {
    options.onStart({ item: {} });
    frames.shift()?.();
    assert.equal(clone.style.opacity, '0.8', 'Vorbedingung: noch steht kein Abbild');
    shown = true;
    frames.shift()?.();
    assert.equal(clone.style.opacity, '', 'die Inline-Deckung von SortableJS ist zurueckgenommen');
    assert.equal(frames.length, 0, 'danach fragt nichts mehr nach');
  } finally { undo(); restore(); }
  // Welche Kurve gilt, sagt das Token: der Wrapper fragt genau dieses.
  /** @type {string[]} */
  const asked = [];
  const tokens = installGlobals({
    document: { documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: (/** @type {string} */ name) => { asked.push(name); return name === '--ease-out' ? 'ease-aus-dem-token' : ''; } }),
  });
  try {
    const drawn = await created({ onEnd() {} });
    drawn.restore();
    assert.equal(drawn.options.easing, 'ease-aus-dem-token', `gefragt: ${asked}`);
  } finally { tokens(); }
});

test('makeSortable: group und sort kommen bei SortableJS an, sort steht sonst auf wahr', async () => {
  const board = await created({ onEnd() {}, group: 'brett', sort: false });
  board.restore();
  assert.equal(board.options.group, 'brett');
  assert.equal(board.options.sort, false);
  const list = await created({ onEnd() {} });
  list.restore();
  assert.equal(list.options.sort, true);
  assert.equal(list.options.group, undefined);
});

test('makeSortable: Filtern heisst nicht ziehen, nicht: nicht bedienen', async () => {
  // SortableJS ruft mit seinem Standard ein preventDefault() auf dem
  // Aufsetz-Ereignis; auf Touch nimmt das dem gefilterten Knopf auch den Klick.
  const { options, restore } = await created({ onEnd() {}, filter: '.knopf' });
  restore();
  assert.equal(options.filter, '.knopf');
  assert.equal(options.preventOnFilter, false);
});

test('makeSortable: der Drop verfaellt nur, wenn Liste UND Platz gleich bleiben - und er ist zu spueren', async () => {
  // #808: Platz 0 in "Offen" ist nicht Platz 0 in "Erledigt". Eine Bedingung nur
  // ueber den Index haette den haeufigsten Zug verschluckt.
  const [a, b] = [{ name: 'a' }, { name: 'b' }];
  for (const [from, to, oldIndex, newIndex, counts] of /** @type {const} */ ([[a, a, 0, 0, false], [a, a, 0, 1, true], [a, b, 0, 0, true], [a, b, 0, 2, true]])) {
    /** @type {unknown[]} */
    const dropped = [];
    const { options, vibrated, restore } = await created({ onEnd: (evt) => { dropped.push(evt); } });
    const evt = { item: {}, from, to, oldIndex, newIndex };
    options.onEnd(evt);
    restore();
    const what = `${from.name}[${oldIndex}] -> ${to.name}[${newIndex}]`;
    assert.deepEqual(dropped, counts ? [evt] : [], what);
    assert.equal(vibrated.length, counts ? 1 : 0, `${what}: die Rueckmeldung folgt dem Drop`);
  }
});

// ------------------------------------------- das Bild der gezogenen Zeile

/** Eine Verwalter-Zeile, wie SortableJS sie markiert - die Klassen nennt der Wrapper. */
async function draggedRow(/** @type {'ghostClass' | 'chosenClass' | 'dragClass'} */ mark, /** @type {string} */ row) {
  const { options, restore } = await created({ onEnd() {} });
  restore();
  assert.ok(options[mark], `der Wrapper nennt ${mark}`);
  return elementOf(`<ul style="--active-module-accent: #123456"><li class="${row} ${options[mark]}"><button class="${row}__handle"></button></li></ul>`, `.${row}`);
}

test('Verwalter: die aufgenommene Zeile traegt den Modulton, das Ziehbild Flaeche und Schatten, der Platz ist der geteilte (R23, N3)', async () => {
  const manager = (/** @type {any} */ el, /** @type {string} */ prop) => sheet('category-manager.css').value(el, prop, { env: DESKTOP });
  for (const row of ['cat-row', 'cat-subrow']) {
    const chosen = await draggedRow('chosenClass', row);
    assert.match(manager(chosen, 'background-color') ?? '', /#123456/, `${row}: der Ton des Moduls, keine feste Farbe`);
    assert.equal(manager(elementOf(chosen, 'button'), 'cursor'), 'grabbing');

    const image = await draggedRow('dragClass', row);
    assert.equal(manager(image, 'background-color'), token('--color-surface-elevated'), `${row}: deckend`);
    assert.equal(manager(image, 'box-shadow'), token('--shadow-md'), `${row}: gehoben`);

    // Der leere Schlitz steht EINMAL in layout.css: Inhalt weg, Umriss da, und
    // das Blatt des Verwalters redet nicht hinein.
    const ghost = await draggedRow('ghostClass', row);
    const plain = elementOf(`<ul><li class="${row}"></li></ul>`, `.${row}`);
    assert.equal(sheet('layout.css').value(elementOf(ghost, 'button'), 'visibility', { env: DESKTOP }), 'hidden');
    assert.match(sheet('layout.css').value(ghost, 'outline', { env: DESKTOP }) ?? '', /dashed/);
    for (const prop of ['opacity', 'outline', 'background-color', 'box-shadow']) assert.equal(manager(ghost, prop), manager(plain, prop), `${row}: ${prop} des Platzes kommt aus layout.css`);
  }
});

test('Verwalter: bei reduzierter Bewegung steht die Zeile ohne Uebergang', () => {
  const reduced = { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-reduced-motion': 'reduce' } };
  for (const row of ['cat-row', 'cat-subrow']) {
    const el = elementOf(`<ul><li class="${row}"></li></ul>`, `.${row}`);
    assert.notEqual(sheet('category-manager.css').value(el, 'transition', { env: DESKTOP }) ?? 'none', 'none', `Reichweite: ${row} hat sonst einen`);
    assert.equal(sheet('category-manager.css').value(el, 'transition', { env: reduced }), 'none');
  }
});

// --------------------------------------------------------
// i18n: reorderAnnounce in allen Locales
// --------------------------------------------------------

// Aus SUPPORTED_LOCALES statt als Liste: die Liste hier kannte 23 Sprachen,
// `fil` (v1.78.0) und `pt-BR` (#1437) kamen dazu, ohne dass sie mitwuchs.
const LOCALES = getSupportedLocales();

// `category.dragHandle` ist seit #2177 ungelesen (der Griff heisst nach
// `shopping.reorderHandle`) und mit #2180 aus allen Locales gegangen; der
// Test haelt, dass er nicht als toter Key zurueckkommt.
test('locales: category.reorderAnnounce existiert in allen Sprachen, category.dragHandle nirgends', () => {
  const missing = [];
  for (const lang of LOCALES) {
    const data = JSON.parse(read(`../public/locales/${lang}.json`));
    if (data.category && 'dragHandle' in data.category) {
      missing.push(`${lang}: dragHandle ist zurueck`);
    }
    if (typeof data.category?.reorderAnnounce !== 'string' || !data.category.reorderAnnounce.length) {
      missing.push(`${lang}: reorderAnnounce`);
    }
  }
  assert.deepEqual(missing, []);
});

test('locales: reorderAnnounce interpoliert {{name}}, {{position}} und {{total}}', () => {
  for (const lang of LOCALES) {
    const data = JSON.parse(read(`../public/locales/${lang}.json`));
    const msg = data.category.reorderAnnounce;
    assert.match(msg, /\{\{name\}\}/, `${lang} fehlt {{name}}`);
    assert.match(msg, /\{\{position\}\}/, `${lang} fehlt {{position}}`);
    assert.match(msg, /\{\{total\}\}/, `${lang} fehlt {{total}}`);
  }
});

// --------------------------------------------------------
// Aufgabenboard: Ziehen und Knopf, ein Weg (#808)
// --------------------------------------------------------

/** Das gezeichnete Brett mit einer offenen Karte; `calls` sind die Aufrufe des Wrappers je Spalte. */
async function onBoard(/** @type {(ctx: { page: any, calls: any[], writes: unknown[] }) => unknown} */ fn) {
  /** @type {any[]} */
  const calls = seen.__sortableCalls = [];
  /** @type {unknown[]} */
  const writes = [];
  try {
    await withTasks({
      search: '?view=kanban', tasks: [taskRow({ id: 7, status: 'open' })],
      write: (method, path, body) => { writes.push({ method, path, body }); return { data: {} }; },
    }, async (page) => {
      await page.quiet();
      assert.ok(calls.length >= 3, `Reichweite: ${calls.length} Spalten haengen am Wrapper`);
      await fn({ page, calls: [...calls], writes });
    });
  } finally {
    delete seen.__sortableCalls;
  }
}

test('Board: Karten wechseln die Spalte, eine Reihenfolge in der Spalte gibt es nicht', async () => {
  await onBoard(({ page, calls }) => {
    const card = elementOf(page.container, '.kanban-card');
    const hint = elementOf(page.container, '.kanban-col__empty');
    for (const { el, opts } of calls) {
      const zone = el.dataset.dropZone;
      assert.equal(opts.sort, false, `${zone}: einen Rang speichert das Board nicht, also bietet es keinen an`);
      assert.ok(opts.group, `${zone}: zwischen den Spalten bleibt der Zug erlaubt`);
      assert.equal(opts.group, calls[0].opts.group, `${zone}: derselbe Verbund`);
      assert.ok(card.matches(opts.draggable), `${zone}: die Karte zieht`);
      assert.ok(!hint.matches(opts.draggable), `${zone}: der Leerzustands-Hinweis nicht`);
      // Ohne Filter naehme ein langer Druck auf den Weiterschalt-Knopf - den
      // Tastaturweg des Boards - die Karte auf (Review zu #808).
      assert.ok(elementOf(card, '.kanban-card__status-btn').matches(opts.filter), `${zone}: der Knopf ist kein Griff`);
      assert.ok(!elementOf(card, '.kanban-card__title').matches(opts.filter), `${zone}: am Titel nimmt man die Karte auf`);
    }
  });
});

test('Board: kein zweiter Drag daneben - weder nativ noch ueber eigene Touch-Zuhoerer', async () => {
  // Die eigene Touch-Simulation nahm beim Scrollen Karten mit; das native
  // `draggable` nimmt SortableJS die Geste.
  await onBoard(({ page }) => {
    const nodes = [page.doc, page.doc.body, page.container, ...page.container.querySelectorAll('*')];
    assert.deepEqual(nodes.filter((el) => el.getAttribute?.('draggable') != null).map((el) => el.className), []);
    const heard = new Set(nodes.flatMap((el) => [...(el.listeners?.entries() ?? [])].filter(([, list]) => list.length).map(([type]) => type)));
    assert.ok(heard.has('click'), 'Reichweite: die Zuhoerer sind lesbar');
    assert.deepEqual([...heard].filter((type) => /^(drag|drop$|touch)/.test(type)), []);
  });
});

test('Board: Ablegen und Weiterschalt-Knopf schicken dasselbe', async () => {
  /** @type {unknown[][]} */
  const sent = [];
  await onBoard(async ({ page, calls, writes }) => {
    const target = calls.find((c) => c.el.dataset.dropZone === 'in_progress');
    target.opts.onEnd({ item: elementOf(page.container, '.kanban-card'), to: target.el });
    await page.quiet();
    sent.push(writes);
  });
  await onBoard(async ({ page, writes }) => {
    elementOf(page.container, '.kanban-card__status-btn').click();
    await page.quiet();
    sent.push(writes);
  });
  assert.deepEqual(sent[0], [{ method: 'PATCH', path: '/tasks/7/status', body: { status: 'in_progress' } }]);
  assert.deepEqual(sent[1], sent[0]);
  // Zurueck auf die eigene Spalte ist kein Zug.
  await onBoard(async ({ page, calls, writes }) => {
    const own = calls.find((c) => c.el.dataset.dropZone === 'open');
    own.opts.onEnd({ item: elementOf(page.container, '.kanban-card'), to: own.el });
    await page.quiet();
    assert.deepEqual(writes, []);
  });
});

// --------------------------------------------------------
// Uebersicht: Ziehen nach N3 (DW-P2-3, Polish Dashboard-Widgets p5)
//
// Dass Ablegen, Hoch/Runter und Pfeiltaste dieselbe Ordnung legen, ohne die
// Uebersicht neu zu bauen, und womit sie den Wrapper ruft, haelt test:dashboard
// ("DW-P2-1: eine Anpassen-Geste ruft rebuildDashboard nicht").
// --------------------------------------------------------

const tile = () => parseHtml(markupOf(dashboard.renderWidgetWrapper({ id: 'notes', size: '1x1', visible: true }, html`<div class="widget"></div>`, { editing: true, index: 0, total: 2 })));

test('Uebersicht: jede Kachel traegt genau einen Griff, der zugleich der Tastaturweg ist, und nichts Natives', () => {
  const root = tile();
  const handles = root.querySelectorAll('[data-widget-drag-handle]');
  assert.equal(handles.length, 1);
  assert.equal(handles[0].tagName, 'BUTTON');
  assert.equal(handles[0].getAttribute('aria-keyshortcuts'), 'ArrowUp ArrowDown');
  assert.equal(root.querySelectorAll('[draggable]').length, 0, 'das DOM-Attribut nimmt SortableJS die Geste');
});

test('Uebersicht: der Startgraph laedt den Wrapper nicht mit', () => {
  assert.equal(loadedWithDashboard, false, 'erst der Anpassen-Modus holt utils/sortable.ts');
  assert.equal(seen.__sortableLoaded, true, 'Reichweite: der Zaehler springt an, sobald jemand ihn laedt');
});

test('Uebersicht: der Griff steht und zieht auch am Finger, in jeder Breite', () => {
  // Bis p5 blendete `@media (pointer: coarse)` ihn aus; ohne `touch-action:
  // none` nimmt der Browser den Zug am Finger als Scroll.
  for (const env of [DESKTOP, PHONE, at(PHONE, { width: 320 }), at(PHONE, { width: 768 }), at(PHONE, { width: 1024 })]) {
    const handle = elementOf(tile(), '[data-widget-drag-handle]');
    const asked = { env: { ...env, containers: { 'dashboard-grid': env.viewport, widget: 300 } } };
    assert.notEqual(sheet('dashboard.css').value(handle, 'display', asked), 'none', `${env.viewport}px`);
    assert.equal(sheet('dashboard.css').value(handle, 'touch-action', asked), 'none', `${env.viewport}px`);
  }
});
