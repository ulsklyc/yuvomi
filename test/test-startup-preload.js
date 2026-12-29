/**
 * Modul: Die Startkette (Critique R19, optimize)
 * Zweck: Was index.html vor dem ersten Bild anfordert, ist gemessen und bleibt so.
 * Ausfuehren: npm run test:startup-preload (liest dist/, vorher npm run build)
 *
 * 1. MODULEPRELOAD IST DER GRAPH, NICHT EINE SCHAETZUNG. Ohne die Liste fand der
 *    Browser die Module Ebene fuer Ebene (sieben Rundreisen bis zur Uebersicht,
 *    gemessen am Telefon mit 4x CPU und Fast 4G). Seit dem Build (Phase 1a,
 *    Abschnitt D) schreibt Vite die Liste: public/index.html traegt keine Zeile
 *    mehr von Hand (bis dahin 128, gegen den Graphen nachgerechnet), und die
 *    gebaute dist/index.html laedt genau den statischen Importgraph des
 *    Eintrags vor, dazu den der Startseite (/pages/dashboard.js) mit niedriger
 *    Prioritaet hinter der Shell, damit die ersten API-Abrufe nicht hinter ihr
 *    warten - alles hinter Blaettern und Startskripten.
 * 2. KOMPONENTEN-BLAETTER STEHEN NICHT IM START. Datumsfeld, Kategorien,
 *    Symbolauswahl, Dokumentanhang und Bildschirmschoner laden ihr Blatt selbst
 *    (utils/component-style.ts) und warten darauf; auth.css ist das
 *    Seitenblatt der Zugangsseiten. Geprueft wird, dass der AUFRUFER es tut,
 *    nicht nur, dass die Funktion es kann - und das Verhalten der Funktion an
 *    einem kleinen Dokument.
 * 3. DIE SPRACHE KOMMT MIT DEM START, nicht nach dem Modulgraphen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { runInNewContext } from 'node:vm';
import { DESKTOP, parseHtml, stylesheet } from './css-cascade.js';
import { distManifest, isPrecachedSource, readDist } from './dist-build.js';
import { masters, one } from './drawn-app.js';
import { markupOf } from './lit-markup.js';
import { awayPage, settle, withStage } from './overview-harness/index.js';

// `vite dev` setzt import.meta.env.DEV; in Node fehlt es. `?vite-dev` laedt die Datei ganz, mit dem Schalter davor.
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    return url.includes('?vite-dev=') ? { ...loaded, source: `import.meta.env = { DEV: true };${String(loaded.source)}` } : loaded;
  },
});

const PUBLIC = new URL('../public/', import.meta.url);
/** Der Kopf der ausgelieferten Seite, gelesen wie im Browser: was darin auskommentiert ist, steht nicht da. */
const builtDocument = () => /** @type {any} */ (parseHtml(readDist('index.html')));
/** Der Pfad einer Adresse ohne die Version, die der Build anhaengt. @param {any} el @param {string} attr */
const plain = (el, attr) => String(el.getAttribute(attr) ?? '').split('?')[0];

/**
 * Die gebaute Fassung. `imports` im Manifest sind die statischen Kanten eines
 * Chunks; der Eintrag ist index.html, die Startseite ihr dynamischer Eintrag.
 */
function builtStart() {
  const manifest = distManifest();
  const built = readDist('index.html');
  const builtHead = built.slice(0, built.indexOf('</head>'));
  /** @param {string} key */
  const staticClosure = (key) => {
    const out = [];
    const queue = [key];
    const seen = new Set(queue);
    while (queue.length) {
      const k = /** @type {string} */ (queue.shift());
      out.push(`/${manifest[k].file}`);
      for (const dep of manifest[k].imports ?? []) if (!seen.has(dep)) { seen.add(dep); queue.push(dep); }
    }
    return out;
  };
  const entry = manifest['index.html'];
  assert.ok(entry?.isEntry, 'index.html ist kein Eintrag im Manifest');
  assert.ok(manifest['pages/dashboard/index.ts'], 'die Startseite fehlt im Manifest');
  const shell = staticClosure('index.html').slice(1);
  const dashboard = staticClosure('pages/dashboard/index.ts').filter((f) => !shell.includes(f) && f !== `/${entry.file}`);
  const preloads = [...builtHead.matchAll(/<link\b([^>]*\bmodulepreload\b[^>]*)>/gi)]
    .map((m) => ({ href: m[1].match(/\bhref="([^"]+)"/)?.[1] ?? '', low: /fetchpriority="low"/.test(m[1]), index: m.index }));
  return { entry, builtHead, shell, dashboard, preloads };
}

test('die gebaute index.html laedt genau den Startgraphen vor: Eintrag und Uebersicht', () => {
  const { entry, builtHead, shell, dashboard, preloads } = builtStart();
  assert.ok(builtHead.includes(`<script type="module" crossorigin src="/${entry.file}"></script>`), 'der gebaute Eintrag steht nicht im <head>');
  const expected = new Set([...shell, ...dashboard]);
  const listed = new Set(preloads.map((p) => p.href));
  assert.ok(shell.length >= 3 && dashboard.length >= 3, `Startgraph zu klein (${shell.length}/${dashboard.length}) - das Manifest wird nicht mehr gelesen`);
  assert.deepEqual([...expected].filter((href) => !listed.has(href)), [], 'diese Chunks laedt der Start, ohne dass dist/index.html sie vorab nennt');
  assert.deepEqual([...listed].filter((href) => !expected.has(href)), [], 'diese Vorab-Ladungen gehoeren nicht zum Start');
  assert.equal(preloads.length, listed.size, 'ein Chunk steht doppelt in der Liste');
});

/**
 * Was `prefetchRoute()` fuer diese Adressen in den Kopf haengt, mit `table` als #yuvomi-page-urls.
 * @param {Record<string, string>} table
 * @param {string[]} paths
 * @param {{ modules?: object[], dev?: boolean }} [options] `dev`: wie `vite dev`, das die Quellen ausliefert
 * @returns {Promise<(string | undefined)[]>} je Adresse die vorgewaermte Datei
 */
async function warmed(table, paths, { modules = [], dev = false } = {}) {
  return withStage({ globals: { setInterval: () => 0 } }, async ({ doc }) => {
    doc.head.insertAdjacentHTML('beforeend', '<script type="application/json" id="yuvomi-page-urls"></script>');
    one(doc.head, '#yuvomi-page-urls').textContent = JSON.stringify(table);
    const { shellState } = await import('../public/shell/router/state.ts');
    const before = shellState._thirdPartyModules;
    shellState._thirdPartyModules = /** @type {any} */ (modules);
    try {
      // Eine frische Fassung je Liste: das Modul merkt sich Liste und Vorgewaermtes.
      const { prefetchRoute } = await import(/** @type {any} */ (`../public/shell/router/page-loader.ts?${dev ? 'vite-dev' : 'built'}=${warmed.runs += 1}`));
      return paths.map((path) => {
        const known = doc.head.querySelectorAll('link').length;
        prefetchRoute(path);
        return doc.head.querySelectorAll('link').slice(known).filter((l) => l.rel === 'modulepreload').map((l) => l.href)[0];
      });
    } finally { shellState._thirdPartyModules = before; }
  });
}
warmed.runs = 0;

/**
 * Die Adresse, die das Vorwaermen in `link.href` schreibt, kommt aus DOM-Text
 * (#yuvomi-page-urls). Angenommen wird nur, was wie ein gebauter Chunk aussieht;
 * alles andere faellt auf den Quellpfad der Route zurueck (CodeQL auf #2631).
 */
test('das Vorwaermen nimmt aus der Liste nur gebaute Chunks, nie eine fremde Adresse', async () => {
  const table = {
    '/pages/tasks/index.ts': '/assets/tasks-B4py-J9e.js',
    '/pages/notes/index.ts': 'javascript:alert(1)',
    '/pages/budget/index.ts': '//evil.example/x.js',
    '/pages/contacts/index.ts': 'https://evil.example/assets/x.js',
    '/pages/documents/index.ts': '/assets/../api/v1/x.js',
    '/pages/inventory/index.ts': '/assets/x.js?y=1',
  };
  const module = { id: 'x', enabled: true, status: 'enabled', route: { path: '/m/x', entry: '/api/v1/modules/assets/x/index.js' } };
  // Ohne gueltigen Eintrag bleibt der Pfad der Seite, als `.js`: so liegt sie in der Testanordnung
  // (build:browser-tests), die keine Liste hat und kompiliert.
  assert.deepEqual(await warmed(table, ['/tasks', '/notes', '/budget', '/contacts', '/documents', '/inventory', '/', '/m/x'], { modules: [module] }), [
    '/assets/tasks-B4py-J9e.js', '/pages/notes/index.js', '/pages/budget/index.js', '/pages/contacts/index.js', '/pages/documents/index.js',
    '/pages/inventory/index.js', '/pages/dashboard/index.js', '/api/v1/modules/assets/x/index.js',
  ]);
  assert.deepEqual(await warmed({}, ['/tasks'], { dev: true }), ['/pages/tasks/index.ts'], 'vite dev serves the source');
  // Die Muster muessen zu dem passen, was der Build schreibt.
  const built = JSON.parse(one(builtDocument(), '#yuvomi-page-urls').textContent);
  assert.ok(Object.keys(built).length >= 25, `nur ${Object.keys(built).length} gebaute Seiten in der Liste`);
  const routes = await routeTable();
  const byPage = new Map(routes.filter((r) => r.page in built).map((r) => [r.page, r.path]));
  assert.ok(byPage.size >= 25, `nur ${byPage.size} Seiten mit Adresse`);
  assert.deepEqual(await warmed(built, [...byPage.values()]), [...byPage.keys()].map((page) => built[page]), 'gebaute Adressen werden abgewiesen - Muster und vite.config passen nicht zusammen');
});

test('der Teil der Uebersicht laedt mit niedriger Prioritaet, hinter dem der Shell', () => {
  const { shell, dashboard, preloads } = builtStart();
  const dash = new Set(dashboard);
  const wrongPriority = preloads.filter((p) => (dash.has(p.href) ? !p.low : p.low)).map((p) => p.href);
  assert.deepEqual(wrongPriority, [], 'Shell hoch, Uebersicht niedrig - sonst warten /auth/me und /preferences hinter der Uebersicht');
  const lastShell = Math.max(...preloads.filter((p) => shell.includes(p.href)).map((p) => p.index));
  const firstDashboard = Math.min(...preloads.filter((p) => dash.has(p.href)).map((p) => p.index));
  assert.ok(lastShell < firstDashboard, 'die Shell steht vor der Uebersicht');
});

test('die Vorab-Ladungen stehen hinter den Blaettern und den Startskripten', () => {
  const { builtHead, preloads } = builtStart();
  const firstPreload = Math.min(...preloads.map((p) => p.index));
  const lastSheet = Math.max(...[...builtHead.matchAll(/<link rel="stylesheet"/g)].map((m) => m.index));
  const lastScript = Math.max(...[...builtHead.matchAll(/<script\b(?![^>]*type="(?:module|application\/json)")/g)].map((m) => m.index));
  assert.ok(firstPreload > lastSheet, 'eine modulepreload-Zeile steht vor einem Stylesheet und draengelt sich davor');
  assert.ok(firstPreload > lastScript, 'eine modulepreload-Zeile steht vor einem Startskript - theme-init/lang-init blockieren den Parser');
});

test('die defer-Skripte im Kopf laden mit hoher Prioritaet - die Modulskripte warten auf sie', () => {
  const deferred = builtDocument().querySelectorAll('head script[defer]');
  // Die Reihenfolge ist die Zusage: lucide-scope.js biegt das createIcons des Bundles um und steigt still aus,
  // wenn es davor laeuft - dann durchsucht jeder `createIcons({ el })` wieder das ganze Dokument.
  assert.deepEqual(deferred.map((/** @type {any} */ el) => plain(el, 'src')), ['/lucide.min.js', '/lucide-scope.js']);
  assert.deepEqual(deferred.filter((/** @type {any} */ el) => el.getAttribute('async') !== null), [], '`async` schlaegt `defer` und gibt die Reihenfolge auf');
  const every = [...builtDocument().querySelectorAll('script[src]')].map((/** @type {any} */ el) => plain(el, 'src'));
  for (const src of ['/lucide.min.js', '/lucide-scope.js']) assert.equal(every.filter((s) => s === src).length, 1, `${src}: ein zweites Bundle ueberschreibt den Patch`);
  const early = every.slice(0, every.indexOf('/lucide-scope.js'));
  assert.ok(every.filter((s) => /^\/assets\//.test(s)).every((s) => !early.includes(s)), 'ein Modul vor dem Patch zeichnet noch mit dem ungepatchten Bundle');
  for (const el of deferred) assert.equal(el.getAttribute('fetchpriority'), 'high', `${plain(el, 'src')}: ohne hohe Prioritaet laedt es hinter allen modulepreloads`);
});

// --------------------------------------------------------
// 2. Komponenten-Blaetter
// --------------------------------------------------------

const LAZY = ['datepicker', 'category-manager', 'icon-picker', 'document-attach', 'screensaver'];

test('die Blaetter geteilter Komponenten stehen nicht im Start, ihr Platz schon', () => {
  const order = builtDocument().querySelectorAll('head link[rel="stylesheet"], head meta[name="component-styles"]');
  const names = order.map((/** @type {any} */ el) => (el.getAttribute('content') !== null ? 'PLATZ' : plain(el, 'href').replace(/^.*\/|\.css$/g, '')));
  assert.ok(names.length > 10, `nur ${names.length} Blaetter im Start`);
  assert.deepEqual(names.filter((/** @type {string} */ name) => [...LAZY, 'auth'].includes(name)), [], 'diese Blaetter stehen wieder in index.html');
  const slot = names.indexOf('PLATZ');
  assert.ok(slot >= 0, 'der Platzhalter <meta name="component-styles"> fehlt - nachgeladene Blaetter stuenden hinter Seitenblatt und typography.css');
  assert.deepEqual(order[slot].getAttribute('content').split(/\s+/).sort(), [...LAZY].sort());
  // Die Kaskade: der Platz liegt, wo die Links standen - vor detail-view und typography.
  assert.ok(slot < names.indexOf('typography') && slot < names.indexOf('detail-view'));
});

/**
 * `fn` auf einer Buehne, deren Kopf kein Blatt laedt; liefert die Blaetter, die es dort anfordert.
 * @param {(doc: any) => unknown} fn
 * @param {Record<string, unknown>} [globals]
 */
async function requested(fn, globals = {}) {
  return withStage({ globals: { HTMLElement: BareElement, customElements: { get() {}, define: (/** @type {string} */ name, /** @type {any} */ C) => elements.set(name, C) }, ...globals } }, async ({ doc }) => {
    await fn(doc);
    await settle(5);
    const links = doc.head.querySelectorAll('link').filter((l) => l.rel === 'stylesheet');
    const hrefs = links.map((l) => l.href.replace(/^\/styles\/|\.css$/g, ''));
    doc.body.replaceChildren(); // die Seite ist gegangen: wer auf sein Blatt wartet, gibt auf
    // Das Modul merkt sich offene Abrufe ueber die Buehne hinaus: mit einem Fehler gibt es sie frei.
    for (const link of links) link.dispatchEvent(/** @type {any} */ ({ type: 'error' }));
    await settle(2);
    return hrefs;
  });
}
/** @type {Map<string, any>} */
const elements = new Map();
/** Das Noetigste eines Elements: Attribute. */
class BareElement extends EventTarget {
  attrs = new Map();
  setAttribute(/** @type {string} */ k, /** @type {string} */ v) { this.attrs.set(k, v); }
  removeAttribute(/** @type {string} */ k) { this.attrs.delete(k); }
  getAttribute(/** @type {string} */ k) { return this.attrs.get(k) ?? null; }
  hasAttribute(/** @type {string} */ k) { return this.attrs.has(k); }
}
const hidden = (/** @type {any} */ el) => el.hasAttribute('data-style-pending');

test('jede dieser Komponenten stellt ihr Blatt selbst sicher und zeigt sich nicht davor', async () => {
  /** Ein eigenes Element; was es zeichnet, ist hier nicht die Frage. @param {string} name @param {string} file @param {(el: any) => void} mount */
  const custom = (name, file, mount) => async () => {
    await import(`../public/components/${file}.ts`);
    const C = elements.get(name);
    assert.ok(C, `${name} meldet sich an`);
    const el = new C();
    for (const draw of ['_render', '_renderShell', '_load', 'load', '_syncDisabled']) if (typeof el[draw] === 'function') el[draw] = async () => {};
    mount(el);
    assert.ok(hidden(el), `${name} zeigt sich vor seinem Blatt`);
  };
  /** @type {Record<string, [string, (doc: any) => unknown, Record<string, unknown>?]>} */
  const ways = {
    Datumsfeld: ['datepicker', custom('yuvomi-datepicker', 'datepicker/index', (el) => el.connectedCallback())],
    Kategorien: ['category-manager', custom('yuvomi-category-manager', 'category-manager/index', (el) => el.configure({ basePath: '/x' }))],
    Schlagworte: ['category-manager', custom('yuvomi-tag-manager', 'tag-manager', (el) => el.connectedCallback())],
    Bereichshilfe: ['category-manager', async (doc) => {
      const { wireCategoryScopeHelp } = await import('../public/components/category-manager/scope-help.ts');
      doc.body.insertAdjacentHTML('beforeend', '<div id="r"><button class="category-scope-help"></button></div>');
      wireCategoryScopeHelp(doc.querySelector('#r'));
      assert.ok(hidden(one(doc, '.category-scope-help')));
    }],
    Dokumentanhang: ['document-attach', async (doc) => {
      const { renderDocumentAttachField, bindDocumentAttachField } = await import('../public/components/document-attach.ts');
      doc.body.insertAdjacentHTML('beforeend', `<div id="r">${markupOf(renderDocumentAttachField())}</div>`);
      bindDocumentAttachField(/** @type {any} */ (doc.querySelector('#r')));
      assert.ok(hidden(one(doc, '[data-doc-attach]')));
    }],
    Symbolauswahl: ['icon-picker', async (doc) => {
      /** @type {any} */ (globalThis.window).lucide = { icons: { Star: [['path', { d: 'M0 0' }]] }, createIcons() {} };
      const { openIconPicker } = await import('../public/components/icon-picker.ts');
      void openIconPicker(null, { owner: doc.body.appendChild(doc.createElement('button')) });
    }],
    Bildschirmschoner: ['screensaver', async (doc) => {
      const { preview } = await import('../public/components/photo-screensaver.ts');
      /** @type {any} */ (globalThis).__apiStub = { get: async () => ({ data: { enabled: true, photos: [{ url: '/x.jpg' }] } }) };
      void preview();
      await settle(5);
      assert.equal(doc.querySelectorAll('.photo-screensaver').length, 0, 'wartet auf sein Blatt');
    }],
  };
  for (const [name, [sheet, open, globals]] of Object.entries(ways)) {
    try { assert.deepEqual(await requested(open, globals), [sheet], name); } finally { delete /** @type {any} */ (globalThis).__apiStub; }
  }
  assert.deepEqual([...new Set(Object.values(ways).map(([sheet]) => sheet))].sort(), [...LAZY].sort(), 'jedes nachgeladene Blatt hat seinen Weg');
});

/*
 * NICHT NUR DIE KOMPONENTE RENDERT IHRE KLASSEN. Kalender, Dokumente und
 * Hauswirtschaft bauen die Ablage `.document-dropzone` selbst - die Regeln
 * dafuer stehen im Blatt der Komponente. Auf /documents stand die Ablage
 * danach ohne Rahmen und Polster da, solange kein Anhangsfeld das Blatt
 * zufaellig vorher geladen hatte (test:calendar fand es am Termin-Dialog).
 * Grenze: gefragt werden die drei Dialoge und jeder Abzug des Seiten-Golden-Masters. Ein neuer Dialog
 * ohne Abzug, der sich Klassen leiht, gehoert in BORROWERS.
 */
/**
 * Wer eine Klasse eines nachgeladenen Blatts ausserhalb der Komponente zeichnet, und wie sein Dialog aufgeht.
 * VON HAND: ein neuer Dialog, der sich solche Klassen leiht, gehoert in diese Liste. Der Fall darunter
 * findet ihn nur, wenn ein Abzug des Seiten-Golden-Masters ihn zeigt.
 */
const BORROWERS = /** @type {Record<string, () => Promise<any>>} */ ({
  '#modal-attachment-dropzone': async () => {
    const { openEventModal } = await import('../public/pages/calendar/event-form.ts');
    return dialogOf(() => openEventModal(/** @type {any} */ ({ mode: 'create', date: '2026-10-08' })));
  },
  '#document-dropzone': async () => {
    const { openDocumentModal } = await import('../public/pages/documents/dialogs/document.ts');
    return dialogOf(() => openDocumentModal());
  },
  '#housekeeping-receipt-dropzone': async () => {
    const { openVisitEditModal } = await import('../public/pages/housekeeping/dialogs/visit-edit.ts');
    return dialogOf(() => openVisitEditModal(/** @type {any} */ ({ id: 1, check_in: '2026-10-08T08:00', check_out: '2026-10-08T10:00', can_edit: true, daily_rate: 10, extras: 0 }), null));
  },
});
/** Das Panel des Dialogs, den `open` oeffnet, gezeichnet und verdrahtet wie im Modal. @param {() => unknown} open */
function dialogOf(open) {
  const g = /** @type {any} */ (globalThis);
  /** @type {any} */
  let panel = null;
  // Gezeichnet wird im Aufruf selbst: der Einsatz-Dialog greift gleich danach nach seinem Panel.
  g.__openModal = (/** @type {any} */ dialog) => {
    g.document.body.insertAdjacentHTML('beforeend', `<div class="modal-panel"><div class="modal-panel__body">${typeof dialog.mount === 'function' ? '' : dialog.content}</div></div>`);
    panel = g.document.querySelectorAll('.modal-panel').at(-1);
    if (typeof dialog.mount === 'function') dialog.mount(one(panel, '.modal-panel__body'), { signal: new AbortController().signal });
    dialog.onSave?.(panel);
  };
  try { open(); } finally { delete g.__openModal; }
  assert.ok(panel, 'der Dialog geht auf');
  return panel;
}

test('wer Klassen eines nachgeladenen Blatts selbst zeichnet, stellt das Blatt sicher', async () => {
  for (const [selector, open] of Object.entries(BORROWERS)) {
    const sheets = await requested(async () => { assert.ok(hidden(one(await open(), selector)), `${selector} steht ohne sein Blatt da`); });
    assert.ok(sheets.includes('document-attach'), `${selector}: ${sheets}`);
  }
});

test('kein anderes gezeichnetes Element leiht sich Klassen eines nachgeladenen Blatts', async () => {
  // Eigen sind Klassen, die AUSSER im Blatt der Komponente nirgends eine Regel
  // haben - weder in einem Startblatt noch in einem Seitenblatt (`is-today`
  // gestaltet health.css auch fuer seinen eigenen Zykluskalender).
  const classesOf = (/** @type {string[]} */ files) => new Set(files.flatMap((file) => stylesheet(`../public/styles/${file}`).rules
    .flatMap((rule) => rule.selectors.flatMap((/** @type {string} */ sel) => [...sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1])))));
  const others = classesOf(readdirSync(new URL('styles/', PUBLIC)).filter((f) => f.endsWith('.css') && !LAZY.includes(f.slice(0, -4))));
  const own = classesOf(LAZY.map((name) => `${name}.css`)).difference(others);
  assert.ok(own.size > 40, `nur ${own.size} eigene Klassen`);
  /** Was das Blatt haelt: die Komponente selbst oder eine der Ablagen oben. */
  const held = ['yuvomi-datepicker', '.ydp-popover', 'yuvomi-category-manager', 'yuvomi-tag-manager', '[data-doc-attach]', '.doc-attach-picker', '.icon-picker', '.photo-screensaver', ...Object.keys(BORROWERS)].join(', ');
  const found = new Set();
  const strays = new Set();
  for (const { page, state, root } of await masters(() => true)) {
    for (const el of root.querySelectorAll('[class]')) {
      const used = [...el.classList].filter((name) => own.has(name));
      if (!used.length) continue;
      used.forEach((name) => found.add(name));
      if (!el.closest(held)) strays.add(`${page}/${state}: ${used.join(', ')}`);
    }
  }
  assert.ok(found.size > 20, `Reichweite: nur ${found.size} dieser Klassen in den Abzuegen`);
  assert.deepEqual([...strays], [], 'hier fehlt der Halter - ohne das Blatt fallen sie auf Browser-Vorgaben zurueck');
});

/** Die Routentabelle des Routers. */
const routeTable = () => withStage({ globals: { setInterval: () => 0 } }, async () => (await import('../public/shell/router/routes.ts')).allRoutes());

test('auth.css ist das Seitenblatt jeder Zugangsseite', async () => {
  const routes = await routeTable();
  for (const path of ['/login', '/setup', '/forgot-password', '/reset-password', '/join', '/pair']) {
    assert.equal(routes.find((r) => r.path === path)?.style, '/styles/auth.css', `${path} laedt auth.css nicht mehr`);
  }
});

test('der Service Worker haelt jedes nachgeladene Blatt offline bereit', () => {
  for (const name of [...LAZY, 'auth']) assert.ok(isPrecachedSource(`/styles/${name}.css`), `${name}.css fehlt im Precache`);
  assert.ok(isPrecachedSource('/utils/component-style.ts'));
});

// Ein kleines Dokument: genau das, was component-style.js anfasst.
function fakeDocument() {
  const children = [];
  const make = (tag) => {
    const listeners = {};
    const el = {
      tagName: tag.toUpperCase(), rel: '', href: '', sheet: null, dataset: {}, attrs: {}, isConnected: false,
      getAttribute(name) { return name === 'href' ? this.href : this.attrs[name] ?? null; },
      setAttribute(name, value) { this.attrs[name] = value; },
      removeAttribute(name) { delete this.attrs[name]; },
      hasAttribute(name) { return name in this.attrs; },
      addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
      fire(type) { if (type === 'load') this.sheet = {}; for (const fn of listeners[type] ?? []) fn(); },
      before(node) { children.splice(children.indexOf(this), 0, node); node.isConnected = true; },
      remove() { const at = children.indexOf(this); if (at >= 0) children.splice(at, 1); this.isConnected = false; },
    };
    return el;
  };
  const slot = make('meta');
  slot.attrs.name = 'component-styles';
  slot.isConnected = true;
  const typography = make('link');
  typography.rel = 'stylesheet';
  typography.href = '/styles/typography.css';
  typography.sheet = {};
  children.push(slot, typography);
  const head = {
    querySelector: (sel) => (sel === 'meta[name="component-styles"]' ? slot : null),
    appendChild(node) { children.push(node); node.isConnected = true; },
  };
  return {
    children, head, createElement: make,
    querySelectorAll: (sel) => (sel === 'link[rel="stylesheet"]' ? children.filter((c) => c.tagName === 'LINK' && c.rel === 'stylesheet') : []),
  };
}

test('ensureStyle: einmal je Blatt, vor dem Platzhalter, aufgeloest bei load und bei error', async () => {
  const doc = fakeDocument();
  globalThis.document = doc;
  try {
    const { ensureStyle, holdUntilStyled, isStyleReady } = await import(`../public/utils/component-style.ts?t=${Date.now()}`);
    const a = ensureStyle('/styles/datepicker.css');
    const b = ensureStyle('/styles/datepicker.css');
    assert.equal(a, b, 'derselbe Abruf zweimal');
    const links = doc.children.filter((c) => c.href === '/styles/datepicker.css');
    assert.equal(links.length, 1);
    assert.ok(doc.children.indexOf(links[0]) < doc.children.findIndex((c) => c.tagName === 'META'), 'nicht vor dem Platzhalter - die Kaskade kippt');
    assert.equal(isStyleReady('/styles/datepicker.css'), false);

    const field = doc.createElement('yuvomi-datepicker');
    const held = holdUntilStyled(field, '/styles/datepicker.css');
    assert.ok(field.hasAttribute('data-style-pending'), 'das Feld zeigt sich vor seinem Blatt');
    links[0].fire('load');
    await held;
    assert.equal(field.hasAttribute('data-style-pending'), false, 'das Feld bleibt nach dem Laden unsichtbar');
    assert.equal(isStyleReady('/styles/datepicker.css'), true);

    const later = doc.createElement('yuvomi-datepicker');
    holdUntilStyled(later, '/styles/datepicker.css');
    assert.equal(later.hasAttribute('data-style-pending'), false, 'ein Blatt, das schon da ist, haelt nichts auf');

    const broken = ensureStyle('/styles/icon-picker.css');
    doc.children.find((c) => c.href === '/styles/icon-picker.css').fire('error');
    await broken; // ein fehlendes Blatt laesst den Dialog trotzdem auf
  } finally {
    delete globalThis.document;
  }
});

/*
 * Review #2049, Runde 2: ein Ladefehler war endgueltig. `ready` loeste auf,
 * der kaputte Link blieb haengen, und jeder spaetere ensureStyle() bekam das
 * erledigte Versprechen - Datumsfelder, Symbolauswahl und Bildschirmschoner
 * blieben bis zum Neuladen ungestylt, auch nachdem das Netz wieder da war.
 */
test('ensureStyle: nach einem Ladefehler versucht der naechste Aufruf es neu', async () => {
  const doc = fakeDocument();
  globalThis.document = doc;
  try {
    const { ensureStyle, holdUntilStyled, isStyleReady } = await import(`../public/utils/component-style.ts?t=${Date.now()}-retry`);
    const href = '/styles/icon-picker.css';
    const field = doc.createElement('yuvomi-icon-picker');
    const held = holdUntilStyled(field, href);
    const first = doc.children.find((c) => c.href === href);
    first.fire('error');
    await held;
    assert.equal(field.hasAttribute('data-style-pending'), false, 'der Halter bleibt nach dem Fehler nicht haengen');
    assert.equal(first.isConnected, false, 'der kaputte Link bleibt im Dokument');
    assert.equal(doc.children.filter((c) => c.href === href).length, 0);

    const again = ensureStyle(href);
    const links = doc.children.filter((c) => c.href === href);
    assert.equal(links.length, 1, 'der zweite Aufruf laedt das Blatt nicht neu');
    assert.notEqual(links[0], first);
    assert.ok(doc.children.indexOf(links[0]) < doc.children.findIndex((c) => c.tagName === 'META'), 'auch der neue Versuch steht vor dem Platzhalter');
    links[0].fire('load');
    await again;
    assert.equal(isStyleReady(href), true);
    assert.equal(ensureStyle(href) instanceof Promise, true);
    assert.equal(doc.children.filter((c) => c.href === href).length, 1, 'nach dem Erfolg bleibt es bei einem Link');
  } finally {
    delete globalThis.document;
  }
});

test('was auf sein Blatt wartet, ist unsichtbar - schon mit den Blaettern des Starts', () => {
  const start = builtDocument().querySelectorAll('head link[rel="stylesheet"]').map((/** @type {any} */ el) => plain(el, 'href').replace('/styles/', ''));
  const css = stylesheet('../public/styles/layout.css');
  assert.ok(start.includes('layout.css'));
  const [waiting, ready] = parseHtml('<div><div class="document-dropzone" data-style-pending></div><div class="document-dropzone"></div></div>').querySelectorAll('.document-dropzone');
  assert.equal(css.value(waiting, 'visibility', { env: DESKTOP }), 'hidden');
  assert.notEqual(css.value(ready, 'visibility', { env: DESKTOP }), 'hidden');
});

// --------------------------------------------------------
// 3. Sprache
// --------------------------------------------------------

test('die eigene Sprachdatei kommt mit dem Start, die deutsche nicht daneben', () => {
  // Die gebaute Datei jeder Sprache ist vollstaendig (scripts/build/locale-files.ts):
  // ein Vorablink auf de.json kostete jede andere Sprache 100 KB.
  const links = builtDocument().querySelectorAll('link').map((/** @type {any} */ el) => plain(el, 'href'));
  assert.ok(links.length > 10);
  assert.deepEqual(links.filter((/** @type {string} */ href) => href.startsWith('/locales/')), []);
  // lang-init.js laeuft ganz, wie im <head>. Welche Sprache und welche Adresse: test:lang-init. Hier,
  // dass der Browser den Hinweis fuer fetch() der i18n.js wiederverwenden kann (sonst zweimal 100 KB).
  /** @type {any[]} */
  const hints = [];
  runInNewContext(readDist('lang-init.js'), {
    document: { documentElement: { hasAttribute: () => false }, createElement: (/** @type {string} */ tag) => ({ tag }), head: { appendChild: (/** @type {any} */ el) => hints.push(el) } },
    navigator: { languages: ['fr'] },
    localStorage: { getItem: () => null },
  });
  assert.deepEqual(hints.map((h) => ({ ...h })), [{ tag: 'link', rel: 'preload', as: 'fetch', crossOrigin: 'anonymous', href: '/locales/fr.json' }]);
  for (const file of readdirSync(new URL('../dist/locales/', import.meta.url))) {
    if (file !== 'de.json') assert.equal(JSON.parse(readDist(`locales/${file}`))._complete, true, `${file} ist nicht als vollstaendig markiert`);
  }
});

/*
 * U2 (DW p5b): "+ Neu" legt Termin und Notiz ueber der Uebersicht an. Ihre
 * Formulare tragen Regeln aus calendar.css bzw. notes.css, und der Router
 * laedt nur das Blatt der Seite, die steht. Geliehen wird das Blatt so lange,
 * wie die Uebersicht steht - am Ende von <head> wie im Modul, und mit ihrem
 * Signal wieder weg, sonst laege es fuer den Rest der Sitzung auf jeder Seite.
 */
test('lendPageStyle: am Ende von <head>, einmal je Blatt, geht mit dem Signal der Seite', async () => {
  const doc = fakeDocument();
  globalThis.document = doc;
  try {
    const { lendPageStyle } = await import(`../public/utils/component-style.ts?t=${Date.now()}-lend`);
    const page = new AbortController();
    const a = lendPageStyle('/styles/calendar.css', page.signal);
    const b = lendPageStyle('/styles/calendar.css', page.signal);
    assert.equal(a, b, 'zweimal geoeffnet, einmal geladen');
    const links = doc.children.filter((c) => c.href === '/styles/calendar.css');
    assert.equal(links.length, 1);
    assert.equal(doc.children.at(-1), links[0], 'hinter typography.css und dem Seitenblatt - wie auf der Kalenderseite');
    links[0].fire('load');
    await a;
    page.abort();
    assert.equal(links[0].isConnected, false, 'die Uebersicht ist weg, ihr geliehenes Blatt auch');

    // Steht das Blatt schon (die Seite des Moduls selbst), wird nichts geliehen.
    const own = doc.createElement('link');
    own.rel = 'stylesheet';
    own.href = '/styles/notes.css';
    own.sheet = {};
    doc.children.push(own);
    await lendPageStyle('/styles/notes.css', new AbortController().signal);
    assert.equal(doc.children.filter((c) => c.href === '/styles/notes.css').length, 1);

    // Ein gescheitertes Blatt (Netz kurz weg) geht wieder raus, wie bei
    // ensureStyle: sonst haelt der tote Link jedes weitere Oeffnen auf dem
    // alten Versprechen fest, und das Formular bleibt bis zum Seitenwechsel
    // ohne seine Regeln (Codex-Review #2344).
    const stay = new AbortController();
    const failed = lendPageStyle('/styles/calendar.css', stay.signal);
    const broken = doc.children.find((c) => c.href === '/styles/calendar.css');
    broken.fire('error');
    await failed;
    assert.equal(broken.isConnected, false, 'der kaputte Link bleibt im Dokument');
    const retry = lendPageStyle('/styles/calendar.css', stay.signal);
    assert.notEqual(retry, failed, 'das naechste Oeffnen bekommt das alte, schon aufgeloeste Versprechen');
    const fresh = doc.children.filter((c) => c.href === '/styles/calendar.css');
    assert.equal(fresh.length, 1, 'genau ein neuer Versuch');
    assert.notEqual(fresh[0], broken);
    fresh[0].fire('load');
    await retry;
  } finally {
    delete globalThis.document;
  }
});

test('Termin und Notiz leihen ihr Seitenblatt, bevor ihr Formular ueber einer fremden Seite aufgeht', async () => {
  const away = awayPage({ get: (/** @type {string} */ path) => (path === '/preferences' ? { data: {} } : { data: [], meta: {} }) });
  try {
    const { openNewEvent } = await import('../public/pages/calendar/index.ts');
    const { openNewNote } = await import('../public/pages/notes/index.ts');
    for (const [open, href] of /** @type {const} */ ([[openNewEvent, '/styles/calendar.css'], [openNewNote, '/styles/notes.css']])) {
      away.modals.length = 0;
      const page = new AbortController();
      const opened = open({ user: /** @type {any} */ ({ id: 1, role: 'admin' }), signal: page.signal });
      await settle(20);
      const lent = away.head.filter((/** @type {any} */ el) => el.href === href);
      assert.equal(lent.length, 1, `${href} haengt einmal im Kopf`);
      assert.equal(away.modals.length, 0, `${href}: das Formular wartet - es stuende sonst ohne seine Regeln ueber der Uebersicht`);
      lent[0].dispatchEvent({ type: 'load', bubbles: false });
      await opened;
      assert.equal(away.modals.length, 1, `${href}: dann geht es auf`);
      page.abort();
      assert.equal(lent[0].isConnected, false, `${href}: mit der Seite geht das geliehene Blatt`);
    }
  } finally { away.restore(); }
});

test('warming a page names every chunk its opening waits for', () => {
  const manifest = distManifest();
  const { entry, shell, dashboard } = builtStart();
  const started = new Set([`/${entry.file}`, ...shell, ...dashboard]);
  const html = readDist('index.html');
  const block = (/** @type {string} */ id) => JSON.parse(html.match(new RegExp(`<script type="application/json" id="${id}">(.*?)</script>`))?.[1] ?? '{}');
  const urls = block('yuvomi-page-urls');
  const { files, pages } = block('yuvomi-page-imports');
  assert.deepEqual(Object.keys(pages).sort(), Object.keys(urls).sort());
  let named = 0;
  for (const [page, url] of Object.entries(urls)) {
    const listed = new Set(pages[page].map((/** @type {number} */ at) => files[at]));
    named += listed.size;
    const key = Object.keys(manifest).find((k) => `/${manifest[k].file}` === url);
    const queue = [String(key)];
    for (const at of queue) {
      for (const dep of manifest[at].imports ?? []) if (!queue.includes(dep)) queue.push(dep);
    }
    const needed = queue.slice(1).map((k) => `/${manifest[k].file}`).filter((file) => !started.has(file));
    assert.deepEqual([...listed].sort(), needed.sort(), page);
  }
  assert.ok(named > 20, `only ${named} imports named`);
});

/**
 * Laedt den Seitenlader frisch und gibt zurueck, was `run` in den Kopf haengt.
 * @param {(loader: any) => unknown} run
 * @param {{ imports?: object, stage?: object }} [options]
 */
async function headLinks(run, { imports = {}, stage: stageOptions = {} } = {}) {
  return withStage({ ...stageOptions, globals: { setInterval: () => 0, .../** @type {any} */ (stageOptions).globals } }, async ({ doc }) => {
    doc.head.insertAdjacentHTML('beforeend', '<script type="application/json" id="yuvomi-page-imports"></script>');
    one(doc.head, '#yuvomi-page-imports').textContent = JSON.stringify(imports);
    const loader = await import(/** @type {any} */ (`../public/shell/router/page-loader.ts?head=${warmed.runs += 1}`));
    await run(loader);
    return doc.head.querySelectorAll('link').map((/** @type {any} */ l) => ({ rel: l.rel, as: l.as, href: String(l.href).split('?')[0], priority: l.fetchPriority || null }));
  });
}

test('das Vorwaermen im Leerlauf laedt mit niedriger Prioritaet, samt Importen, einen geteilten einmal; eine Absicht nicht', async () => {
  const imports = { files: ['/assets/shared-AAAAAAAA.js', '/assets/tasks-part-BBBBBBBB.js'], pages: { '/pages/tasks/index.ts': [0, 1], '/pages/notes/index.ts': [0], '/pages/budget/index.ts': [0] } };
  /** @type {(() => void)[]} */
  const idle = [];
  const { registerRouterPorts } = await import('../public/shell/router/ports.ts');
  registerRouterPorts(/** @type {any} */ ({ navItems: () => [{ path: '/tasks' }, { path: '/notes' }, { path: '/budget' }] }));
  const warm = await headLinks((loader) => {
    /** @type {any} */ (window).requestIdleCallback = /** @type {any} */ (globalThis).requestIdleCallback = (/** @type {() => void} */ fn) => { idle.push(fn); };
    loader.warmPrimaryRoutes();
    assert.equal(idle.length, 1, 'erst im Leerlauf');
    idle[0]();
  }, { imports });
  const modules = warm.filter((l) => l.rel === 'modulepreload');
  assert.ok(modules.filter((l) => l.href.startsWith('/pages/')).length === 3, `Reichweite: ${modules.map((l) => l.href)}`);
  assert.deepEqual([...new Set(modules.map((l) => l.priority))], ['low'], 'nichts davon verdraengt, was die offene Seite braucht');
  assert.equal(modules.filter((l) => l.href === '/assets/shared-AAAAAAAA.js').length, 1);
  assert.ok(modules.some((l) => l.href === '/assets/tasks-part-BBBBBBBB.js'));
  const intent = await headLinks((loader) => loader.prefetchRoute('/budget'), { imports });
  assert.deepEqual(intent.filter((l) => l.rel === 'modulepreload').map((l) => [l.href, l.priority]), [['/pages/budget/index.js', null], ['/assets/shared-AAAAAAAA.js', null]], 'Zeiger und Fokus bleiben beim Standard');
});

test('ein @import kostet keine eigene Rundreise: das Seitenblatt und die Startroute laden jeden gleich mit', async () => {
  // Der Browser sieht einen @import erst, wenn das Blatt darueber gelesen ist (Modern-Web-Guidance-Audit, Befund 12).
  const sheets = readdirSync(new URL('../dist/styles/', import.meta.url)).filter((f) => f.endsWith('.css'));
  let seen = 0;
  for (const file of sheets) {
    const wanted = [...readDist(`styles/${file}`).matchAll(/@import\s*(?:url\()?["']([^"'?]+)/g)].map((m) => m[1]);
    const got = await withStage({ globals: { setInterval: () => 0 } }, async ({ doc }) => {
      const { loadPageStyle } = await import(/** @type {any} */ (`../public/shell/router/page-style.ts?style=${warmed.runs += 1}`));
      loadPageStyle(null, `/styles/${file}`);
      return doc.head.querySelectorAll('link').filter((/** @type {any} */ l) => l.rel === 'preload').map((/** @type {any} */ l) => String(l.href).split('?')[0]);
    });
    assert.deepEqual(got, wanted, file);
    seen += wanted.length;
  }
  assert.ok(seen >= 6, `Reichweite: ${seen} @import`);
  const start = await headLinks((loader) => loader.prefetchRoute('/budget', { now: true }));
  assert.deepEqual(start.filter((l) => l.as === 'style').map((l) => l.href), ['/styles/budget.css', '/styles/split-expenses.css', '/styles/subscriptions.css']);
});
