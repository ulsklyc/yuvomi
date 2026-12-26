/**
 * Modul: Die Startkette (Critique R19, optimize)
 * Zweck: Was index.html vor dem ersten Bild anfordert, ist gemessen und bleibt so.
 * Ausfuehren: node --test test/test-startup-preload.js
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
import { existsSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';
import { moduleSpecifiers, withoutHtmlComments, withoutCommentsKeepingLines } from './source-text.js';
import { eachRule } from './css-rules.js';
import { distManifest, isPrecachedSource, readDist } from './dist-build.js';
import { appSources } from './app-sources.js';
import { routerSource } from './page-files.js';
import { readFileSync } from './read-source.js';

const PUBLIC = new URL('../public/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel.replace(/^\//, ''), PUBLIC), 'utf8');
const html = withoutHtmlComments(read('index.html'));
const head = html.slice(0, html.indexOf('</head>'));

/** Statischer Importgraph ab `entries`, in Breitensuche; ohne die schon bekannten. */
function closure(entries, known = new Set()) {
  const out = [];
  const queue = [];
  for (const entry of entries) {
    if (known.has(entry)) continue;
    known.add(entry);
    out.push(entry);
    queue.push(entry);
  }
  while (queue.length) {
    const current = queue.shift();
    assert.ok(existsSync(new URL(current.replace(/^\//, ''), PUBLIC)), `${current} existiert nicht`);
    for (const spec of moduleSpecifiers(read(current)).static) {
      const dep = spec.startsWith('/') ? spec : posix.resolve(posix.dirname(current), spec);
      if (known.has(dep)) continue;
      known.add(dep);
      out.push(dep);
      queue.push(dep);
    }
  }
  return out;
}

const moduleScripts = [...html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);

test('public/index.html traegt keine Vorab-Ladung von Hand: die schreibt der Build', () => {
  assert.ok(moduleScripts.includes('/router.ts') && moduleScripts.includes('/api.js'), 'index.html laedt router.ts/api.js nicht mehr als Modul');
  const raw = read('index.html');
  const byHand = raw.split('\n').filter((line) => /modulepreload/i.test(line));
  assert.deepEqual(byHand, [], 'modulepreload in public/index.html - Vite schreibt die Liste aus dem Graphen, eine Hand-Zeile zeigt auf eine ungebaute Datei');
});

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
  const preloads = [...builtHead.matchAll(/<link rel="modulepreload"([^>]*)>/g)]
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
 * Die Adresse, die das Vorwaermen in `link.href` schreibt, kommt aus DOM-Text
 * (#yuvomi-page-urls). Angenommen wird nur, was wie ein gebauter Chunk aussieht;
 * alles andere faellt auf den Quellpfad der Route zurueck (CodeQL auf #2631).
 */
test('pageModuleUrl nimmt aus der Liste nur gebaute Chunks, nie eine fremde Adresse', () => {
  const router = routerSource();
  const start = router.indexOf('function pageModuleUrl(');
  assert.ok(start > 0, 'pageModuleUrl fehlt in shell/router/page-loader.ts');
  const fn = router.slice(start, router.indexOf('\n}\n', start) + 2);
  /**
   * @param {Record<string, string>} table
   * @param {boolean} [dev] true = `vite dev`, which serves the sources
   */
  const make = (table, dev = false) => new Function('document', `let _pageUrls = null;\nconst VITE_DEV_SERVER = ${dev};\n${fn}\nreturn pageModuleUrl;`)({
    getElementById: () => ({ textContent: JSON.stringify(table) }),
  });
  const pick = make({
    '/pages/tasks.js': '/assets/tasks-B4py-J9e.js',
    '/pages/a.js': 'javascript:alert(1)',
    '/pages/b.js': '//evil.example/x.js',
    '/pages/c.js': 'https://evil.example/assets/x.js',
    '/pages/d.js': '/assets/../api/v1/x.js',
    '/pages/e.js': '/assets/x.js?y=1',
  });
  assert.equal(pick('/pages/tasks.js'), '/assets/tasks-B4py-J9e.js');
  for (const page of ['/pages/a.js', '/pages/b.js', '/pages/c.js', '/pages/d.js', '/pages/e.js']) {
    assert.equal(pick(page), page, `${page}: eine fremde Adresse landete im href`);
  }
  assert.equal(pick('/api/v1/modules/assets/x/index.js'), '/api/v1/modules/assets/x/index.js', 'Drittmodule laufen unveraendert durch');
  // The test layout (build:browser-tests) has no list and keeps the source
  // paths, compiled: a page folder's index.ts is index.js there. Only
  // `vite dev` serves the .ts itself.
  const layout = make({});
  assert.equal(layout('/pages/dashboard/index.ts'), '/pages/dashboard/index.js', 'built app without a list warms the compiled entry, not the source');
  assert.equal(layout('/pages/tasks.js'), '/pages/tasks.js');
  assert.equal(layout('/pages/x/../index.ts'), '/pages/x/../index.ts', 'only a page folder entry is renamed');
  assert.equal(make({}, true)('/pages/dashboard/index.ts'), '/pages/dashboard/index.ts', 'vite dev serves the source');
  // Die Muster muessen zu dem passen, was der Build schreibt.
  const built = Object.values(JSON.parse(readDist('index.html').match(/<script type="application\/json" id="yuvomi-page-urls">(.*?)<\/script>/)?.[1] ?? '{}'));
  assert.ok(built.length >= 25, `nur ${built.length} gebaute Seiten in der Liste`);
  const real = make(Object.fromEntries(built.map((url, i) => [`/p${i}`, url])));
  assert.deepEqual(built.filter((url, i) => real(`/p${i}`) !== url), [], 'gebaute Adressen werden abgewiesen - Muster und vite.config passen nicht zusammen');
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
  const deferred = [...head.matchAll(/<script\b[^>]*\bdefer\b[^>]*>/g)].map((m) => m[0]);
  assert.ok(deferred.length >= 2, 'lucide.min.js und lucide-scope.js nicht mehr als defer im Kopf');
  for (const tag of deferred) assert.match(tag, /fetchpriority="high"/, `${tag}: ohne hohe Prioritaet laedt es hinter allen modulepreloads`);
});

// --------------------------------------------------------
// 2. Komponenten-Blaetter
// --------------------------------------------------------

const LAZY = {
  datepicker: ['/components/datepicker/index.ts'],
  'category-manager': ['/components/category-manager/index.ts', '/components/category-manager/scope-help.ts', '/components/tag-manager.ts'],
  'icon-picker': ['/components/icon-picker.ts'],
  'document-attach': ['/components/document-attach.ts'],
  screensaver: ['/components/photo-screensaver.ts'],
};

test('die Blaetter geteilter Komponenten stehen nicht im Start, ihr Platz schon', () => {
  const linked = [...head.matchAll(/<link rel="stylesheet" href="\/styles\/([\w-]+)\.css"/g)].map((m) => m[1]);
  for (const name of [...Object.keys(LAZY), 'auth']) assert.ok(!linked.includes(name), `${name}.css steht wieder in index.html`);
  const slot = head.match(/<meta name="component-styles" content="([^"]*)"/);
  assert.ok(slot, 'der Platzhalter <meta name="component-styles"> fehlt - nachgeladene Blaetter stuenden hinter Seitenblatt und typography.css');
  assert.deepEqual(slot[1].split(/\s+/).sort(), Object.keys(LAZY).sort());
  // Die Kaskade: der Platz liegt, wo die Links standen - vor detail-view und typography.
  assert.ok(slot.index < head.indexOf('/styles/typography.css') && slot.index < head.indexOf('/styles/detail-view.css'));
});

test('jede dieser Komponenten stellt ihr Blatt selbst sicher', () => {
  for (const [name, files] of Object.entries(LAZY)) {
    for (const file of files) {
      const src = withoutHtmlComments(read(file));
      const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      assert.match(code, /from '\/utils\/component-style\.(?:js|ts)'/, `${file} importiert component-style.js nicht`);
      assert.ok(code.includes(`/styles/${name}.css`), `${file} nennt /styles/${name}.css nicht`);
      assert.match(code, /\b(ensureStyle|holdUntilStyled)\(/, `${file} wartet nicht auf sein Blatt`);
    }
  }
});

/*
 * NICHT NUR DIE KOMPONENTE RENDERT IHRE KLASSEN. Kalender, Dokumente und
 * Hauswirtschaft bauen die Ablage `.document-dropzone` selbst, der
 * Notizen-Editor den Knopf `.category-scope-help` - die Regeln dafuer stehen im
 * Blatt der Komponente. Der Guard oben sah nur die Komponente; auf /documents
 * stand die Ablage danach ohne Rahmen und Polster da, solange kein
 * Anhangsfeld das Blatt zufaellig vorher geladen hatte (test:calendar fand es
 * am Termin-Dialog). Deshalb: jede Datei, die eine Klasse rendert, die NUR in
 * einem nachgeladenen Blatt eine Regel hat, ruft einen Halter dieses Blatts
 * auf - `ensureStyle`/`holdUntilStyled` mit seinem Pfad oder einen der
 * benannten Halter der Komponente, die ihrerseits `holdUntilStyled` rufen.
 */
const HOLDERS = {
  'document-attach': ['holdDocumentAttachStyle'],
  'category-manager': ['wireCategoryScopeHelp'],
};

test('wer Klassen eines nachgeladenen Blatts rendert, stellt das Blatt sicher', () => {
  // Eigen sind Klassen, die AUSSER im Blatt der Komponente nirgends eine Regel
  // haben - weder in einem Startblatt noch in einem Seitenblatt (`is-today`
  // gestaltet health.css auch fuer seinen eigenen Zykluskalender).
  const others = readdirSync(new URL('styles/', PUBLIC)).filter((f) => f.endsWith('.css') && !(f.slice(0, -4) in LAZY));
  const always = new Set();
  for (const file of others) {
    for (const { selector } of eachRule(read(`styles/${file}`))) {
      for (const m of selector.matchAll(/\.([\w-]+)/g)) always.add(m[1]);
    }
  }
  const sources = appSources().map((file) => `/${file}`);
  const code = new Map(sources.map((f) => [f, withoutCommentsKeepingLines(read(f))]));

  // Die Halter selbst muessen halten - sonst ist der Name nur ein Versprechen.
  for (const [name, holders] of Object.entries(HOLDERS)) {
    for (const holder of holders) {
      const owner = LAZY[name].map((f) => code.get(f)).find((src) => new RegExp(`export function ${holder}\\b`).test(src));
      assert.ok(owner, `${holder} ist in ${LAZY[name].join('/')} nicht exportiert`);
      const body = owner.slice(owner.search(new RegExp(`export function ${holder}\\b`)));
      const fn = body.slice(0, body.indexOf('\n}') + 2);
      assert.match(fn, /holdUntilStyled\(/, `${holder} haelt sein Element nicht, bis ${name}.css da ist`);
    }
  }

  const missing = [];
  for (const [name, owners] of Object.entries(LAZY)) {
    // A component that is a folder (an owner index.ts plus its parts): the parts draw only
    // inside the element, and the element holds itself until its sheet is there. Only the
    // direct siblings of an owner index.ts count; a file in a subfolder or outside does not.
    const folders = owners.filter((f) => f.endsWith('/index.ts')).map((f) => f.slice(0, -'index.ts'.length));
    const part = (/** @type {string} */ file) => folders.some((dir) => file.startsWith(dir) && !file.slice(dir.length).includes('/'));
    const own = new Set();
    for (const { selector } of eachRule(read(`styles/${name}.css`))) {
      for (const m of selector.matchAll(/\.([\w-]+)/g)) if (!always.has(m[1])) own.add(m[1]);
    }
    for (const [file, src] of code) {
      if (owners.includes(file) || part(file) || file === '/utils/component-style.ts') continue;
      const used = [...own].filter((cls) => new RegExp(`['"\`\\s.]${cls}(?![\\w-])`).test(src));
      if (!used.length) continue;
      const ensures = src.includes(`/styles/${name}.css`) && /\b(ensureStyle|holdUntilStyled)\(/.test(src);
      const holds = (HOLDERS[name] ?? []).some((h) => new RegExp(`\\b${h}\\(`).test(src));
      if (!ensures && !holds) missing.push(`${file}: ${used.join(', ')} (${name}.css)`);
    }
  }
  assert.deepEqual(missing, [], 'diese Dateien rendern Klassen eines nachgeladenen Blatts, ohne es sicherzustellen - ohne das Blatt fallen sie auf Browser-Vorgaben zurueck');
});

test('auth.css ist das Seitenblatt jeder Zugangsseite', () => {
  const router = routerSource();
  assert.match(router, /const AUTH_STYLE = '\/styles\/auth\.css';/);
  for (const path of ['/login', '/setup', '/forgot-password', '/reset-password', '/join', '/pair']) {
    const row = router.match(new RegExp(`\\{ path: '${path}',[^}]*\\}`))?.[0] ?? '';
    assert.match(row, /style: AUTH_STYLE/, `${path} laedt auth.css nicht mehr`);
  }
});

test('der Service Worker haelt jedes nachgeladene Blatt offline bereit', () => {
  for (const name of [...Object.keys(LAZY), 'auth']) assert.ok(isPrecachedSource(`/styles/${name}.css`), `${name}.css fehlt im Precache`);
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

test('das Haltezeichen hat eine Regel im globalen Blatt', () => {
  const layout = read('styles/layout.css');
  assert.match(layout, /\[data-style-pending\]\s*\{\s*visibility:\s*hidden;\s*\}/);
  assert.ok(head.includes('href="/styles/layout.css"'));
});

// --------------------------------------------------------
// 3. Sprache
// --------------------------------------------------------

test('die Sprachdateien kommen mit dem Start und gleichzeitig', () => {
  assert.match(head, /<link rel="preload" href="\/locales\/de\.json" as="fetch" crossorigin \/>/, 'die Rueckfallsprache wird nicht vorab angefordert');
  assert.match(readDist('index.html'), /<link rel="preload" href="\/locales\/de\.json\?v=[\w-]{12}" as="fetch" crossorigin\s*\/>/, 'die gebaute Fassung fragt die Rueckfallsprache nicht mehr unter ihrem Pfad an (markNonModuleTags in scripts/build/vite-plugins.ts)');
  const lang = read('lang-init.js');
  assert.match(lang, /hint\.rel = 'preload';[\s\S]*?hint\.as = 'fetch';[\s\S]*?hint\.crossOrigin = 'anonymous';[\s\S]*?'\/locales\/' \+ locale \+ '\.json'/);
  const i18n = read('i18n.ts');
  const init = i18n.slice(i18n.indexOf('export async function initI18n'), i18n.indexOf('export function whenI18nReady'));
  assert.ok(init.indexOf('loadLocale(currentLocale)') < init.indexOf('await loadLocale(DEFAULT_LOCALE)'),
    'die eigene Sprache wird erst nach der Rueckfallsprache angefragt - eine Rundreise mehr fuer jede Sprache ausser Deutsch');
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

test('lendPageStyle: Termin und Notiz leihen ihr Seitenblatt, bevor ihr Formular ueber einer fremden Seite aufgeht', () => {
  for (const [file, fn, href] of [['pages/calendar/detail.ts', 'openNewEvent', '/styles/calendar.css'], ['pages/notes/index.ts', 'openNewNote', '/styles/notes.css']]) {
    const src = read(file);
    const at = src.indexOf(`export async function ${fn}(`);
    assert.ok(at >= 0, `${file} exportiert ${fn} nicht`);
    const body = src.slice(at, src.indexOf('\n}\n', at));
    assert.ok(body.includes(`lendPageStyle('${href}', signal)`), `${fn} leiht ${href} nicht - das Formular stuende ueber der Uebersicht ohne seine Regeln`);
  }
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
