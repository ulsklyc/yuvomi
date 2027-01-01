/**
 * Modul: Bewegung der Shell - Seitenwechsel, Listen, Quittung, Blatt-Geste; dazu die Verbote ueber den Quellbaum
 * Zweck: Die Bewegungshelfer LAUFEN hier an Attrappen: swapPage/swapContent/swapRegion (utils/view-transition.ts,
 *        content-swap.ts), redrawList/collapseRow, acknowledgeCheck, wireSheetDrag, glideSidebar. Benannte Paare
 *        zweier Orte: `module-seal` (Siegel der Uebersichtskachel -> Siegel im Seitenkopf).
 *
 * Daneben stehen zehn Verbote, die fuer JEDE Datei gelten und deshalb Text lesen (Tabelle `RULES`). Jede Regel hat
 * ihren eigenen Fall, ihre Probe (was der Scanner treffen und was er lassen muss) und ihre Reichweite.
 *
 * Was am Element ankommt, steht nicht hier:
 *   - test:motion-computed   Kurven, Ausgaenge, reduzierte Bewegung, Hover und Druck, Glas, Dialoggrund
 *   - test:view-transition-cascade  Gruppen, Bilder und Namen einer View Transition
 *   - test:motion-cascade    Dauer und Druckstufe einzelner Bausteine
 *   - test:shell-motion      was die Shell beim Wechseln und Schliessen tut
 *   - test:motion-pages      ob die Seiten die Helfer benutzen
 *
 * Ausfuehren: npm run test:motion
 */

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';

import { eachRule } from './css-rules.js';
import { splitTop } from './fake-dom.js';
import { withoutCommentsKeepingLines } from './source-text.js';
import { appSources } from './app-sources.js';
import { readFileSync } from './read-source.js';

// --------------------------------------------------------------------------
// Verbote ueber den ganzen Quellbaum
//
// EINE KURVENFAMILIE (Critique R16): Interaktions-Motion nimmt Dauer und Kurve aus tokens.css. Vorher liefen Hover
// und Press auf `ease` neben `--ease-out`, dazu rund vierzig nackte Keywords und Literal-Dauern. Ausgenommen sind
// Endlos-Schleifen (`infinite`), Nullwerte ("aus") und die benannten Stellen je Regel. Eine Ausnahme, die nichts
// mehr trifft, macht ihre Regel rot: ein toter Eintrag deckt die naechste echte Stelle.
// --------------------------------------------------------------------------
/** @typedef {{ file: string, text: string }} Source */
/** @typedef {{ where: string, found: string }} Hit */

const PUBLIC = new URL('../public/', import.meta.url);
/** @type {() => Source[]} */
const SHEETS = () => readdirSync(new URL('styles/', PUBLIC)).filter((f) => f.endsWith('.css')).sort()
  .map((file) => ({ file, text: readFileSync(new URL(`styles/${file}`, PUBLIC), 'utf8') }));
/** @type {() => Source[]} */
const SCRIPTS = () => appSources().map((file) => ({ file, text: readFileSync(new URL(file, PUBLIC), 'utf8') }));
/** @type {() => Source[]} */
const OVERVIEW = () => SCRIPTS().filter(({ file }) => file.startsWith('pages/dashboard/'));

const KEYWORD_CURVE = /(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out|linear)(?![\w(-])/;
/** Die Tokens, die Dauer UND Kurve tragen - gelesen, wo sie stehen: ein neues zaehlt von selbst mit. */
const SHORTHANDS = [...readFileSync(new URL('styles/tokens.css', PUBLIC), 'utf8').matchAll(/(--(?:transition|sheet)-[\w-]+)\s*:\s*([^;]+);/g)]
  .filter(([, , value]) => /var\(--duration-|\d(?:ms|s)\b/.test(value) && /var\(--ease-|cubic-bezier|steps\(|(?<![\w-])(?:ease|linear)(?![\w])/.test(value)).map(([, name]) => name);
/** Alles, was in einem Listenteil eine Kurve ist - auch ein Shorthand-Token, das seine mitbringt. */
const ANY_CURVE = new RegExp(String.raw`(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out|linear)(?![\w-])|cubic-bezier\(|steps\(|var\(--ease-[\w-]+\)|var\((?:${SHORTHANDS.join('|')})\)`, 'g');
const ENDLESS = /(?<![\w-])infinite(?![\w-])/;
/** Klassen, die einen ZUSTAND nennen - er steht, solange die Daten ihn tragen. */
const STATE_CLASS = /\.(?:[\w-]+--(?:checked|done|selected|active|current|open|expanded|completed|pinned|archived|collapsed|on)|(?:is|was|has)-[\w-]+)(?![\w-])/;

const flat = (/** @type {string} */ selector) => selector.replace(/\s+/g, ' ').trim();
/** Jede Regel eines Blatts mit ihrer Fundstelle. @param {Source} source */
const rulesOf = ({ file, text }) => [...eachRule(text)].map((rule) => ({ ...rule, where: `${file}: ${flat(rule.selector)}` }));
/** Jeder Listenteil jeder `transition*`/`animation*`-Deklaration. @param {Source} source */
const motionItems = (source) => rulesOf(source).flatMap(({ where, body }) => [...body.matchAll(/(?:^|;)\s*((transition|animation)(?:-[\w-]+)?)\s*:\s*([^;]+)/g)]
  .flatMap(([, prop, kind, value]) => splitTop(value).map((item) => ({ where, prop, kind, item: item.trim(), found: `${prop}: ${item.trim()}` }))));
/** Die Zeilen eines Skripts ohne Kommentare. @param {Source} source */
const codeLines = ({ file, text }) => withoutCommentsKeepingLines(text).split('\n').map((line, i) => ({ where: `${file}:${i + 1}`, found: line.trim() }));

/**
 * Je Regel: was sie liest (`of`), was ein Fund ist (`scan`), wie viele Stellen der Scanner mindestens ansehen muss
 * (`reach`), die Proben und der Weg, der stattdessen gilt (`canon`). `except`: Fundstelle -> Grund. `atMost`: ein
 * Bestand, der nur sinkt.
 * @type {Record<string, { of: () => Source[], scan: (source: Source, seen: (n?: number) => void) => Hit[], reach: number, bad: string[], good: string[], canon: string, except?: Record<string, string>, atMost?: number }>}
 */
const RULES = {
  // `--transition-fast` bringt seine Kurve mit; eine zweite macht die GANZE Deklaration ungueltig.
  'zwei Kurven in einem Listenteil': {
    of: SHEETS,
    scan: (source, seen) => motionItems(source).filter(({ item }) => {
      const curves = item.match(ANY_CURVE) ?? [];
      if (curves.some((c) => /--(?:transition|sheet)-/.test(c))) seen();
      return curves.length > 1;
    }),
    reach: 200,
    bad: ['.a { transition: color var(--transition-fast) var(--ease-out) }', '.a { animation: b var(--sheet-in) ease }', '.a { transition: opacity var(--sheet-fade-in) var(--ease-glass) }'],
    good: ['.a { transition: color var(--transition-fast), opacity var(--duration-sm) var(--ease-out) }', '.a { animation: b var(--duration-sm) var(--sheet-lift) }'],
    canon: 'die Deklaration faellt ganz weg - das Shorthand-Token allein',
  },
  'nackte Keyword-Kurve': {
    of: SHEETS,
    scan: (source, seen) => motionItems(source).filter(({ item }) => { seen(); return !ENDLESS.test(item) && KEYWORD_CURVE.test(item); }),
    reach: 570,
    bad: ['.a { transition: color var(--duration-sm) ease }', '@media (prefers-reduced-motion: reduce) { .a { animation: b var(--duration-sm) linear } }'],
    good: ['.a { animation: b var(--spin-period) linear infinite }', '.a { transition: color var(--duration-sm) var(--ease-out) }', '.a { animation-timing-function: linear(0, 1) }'],
    canon: 'var(--ease-out) oder var(--ease-in-out)',
    except: {
      'calendar.css: .cal-press-ghost': 'Fortschritt des Langdrucks: laeuft linear mit der Haltezeit (--cal-press-ms), keine Bewegungskurve',
      'layout.css: .search-overlay': '`visibility 0s linear <Verzoegerung>`: diskreter Schalter nach der Blende, keine Bewegung',
      'layout.css: .swipe-reveal': 'folgt dem Finger: die Deckkraft wird je Frame gesetzt, linear glaettet nur',
      'health.css: .cycle-ring__now': 'Hinweis-Puls am heutigen Tag (3 Wiederholungen), nicht im Arbeitsfluss',
      'screensaver.css: .photo-screensaver img, .photo-screensaver p': 'langsame Ueberblendung zwischen Fotos und das Abdunkeln um 22:00 (#1901)',
    },
  },
  'Literal-Dauer': {
    of: SHEETS,
    scan: (source, seen) => motionItems(source).filter(({ item }) => {
      seen();
      const times = [...item.replace(/cubic-bezier\([^)]*\)/g, '').matchAll(/(?<![\w.-])(\d*\.?\d+)(?:ms|s)\b/g)];
      return !ENDLESS.test(item) && times.some(([, n]) => Number.parseFloat(n) !== 0);
    }),
    reach: 570,
    bad: ['.a { transition: color 140ms var(--ease-out) }', '.a { animation-duration: .35s }'],
    good: ['.a { transition: none }', '.a { transition-duration: 0s }', '.a { animation: b 7s linear infinite }', '.a { transition: color var(--duration-sm) var(--ease-out) }'],
    canon: 'var(--duration-*)',
    except: {
      'dashboard.css: .dashboard-icon-btn--hint': 'einmaliger Hinweis-Puls (3 Wiederholungen), nicht im Arbeitsfluss',
      'health.css: .cycle-ring__now': 'Hinweis-Puls am heutigen Tag (3 Wiederholungen), nicht im Arbeitsfluss',
      'screensaver.css: .photo-screensaver img, .photo-screensaver p': 'langsame Ueberblendung zwischen Fotos und das Abdunkeln um 22:00 (#1901)',
    },
  },
  '`transition: all`': {
    of: SHEETS,
    scan: (source, seen) => motionItems(source).filter(({ prop, item }) => { const names = /^transition(?:-property)?$/.test(prop); if (names) seen(); return names && /^all\b/.test(item); }),
    reach: 400,
    bad: ['.a { transition: all var(--transition-fast) }', '.a { transition-property: opacity, all }'],
    good: ['.a { transition: opacity var(--transition-fast) }'],
    canon: 'die wechselnden Eigenschaften nennen',
  },
  // reset.css schaltet mit 0s ab; ein `0.01ms` daneben waere die zweite Schreibweise fuer "aus".
  'Bruchteil-Millisekunden als "aus"': {
    of: SHEETS,
    scan: (source, seen) => rulesOf(source).filter(({ body }) => { if (/\d(?:ms|s)\b/.test(body)) seen(); return /(?<![\w.-])0?\.\d+ms\b/.test(body); }).map(({ where, body }) => ({ where, found: body.trim() })),
    reach: 10,
    bad: ['.a { transition-duration: 0.01ms }', '.a { --x: .5ms }'],
    good: ['.a { transition-duration: 0s }', '.a { --x: 150ms }', '.a { --x: 0.5s }'],
    canon: '0s',
  },
  // Inline-Transitions und Schattenbaeume; die Web Animations API bekommt ihre Zahl aus utils/motion-tokens.ts.
  'Literal-Bewegung im Skript': {
    of: SCRIPTS,
    scan: (source, seen) => { seen(); return codeLines(source).filter(({ found }) => /(?:transform|opacity|background(?:-color)?|color|translate|box-shadow|border-color|filter|height|width)\s+\d*\.?\d+(?:ms|s)\b/.test(found) || /cubic-bezier\(\s*[\d.]/.test(found)); },
    reach: 900,
    bad: ["el.style.transition = 'transform 0.2s ease';", 'const css = `.a { transition: background 0.15s ease }`;', "const spring = 'cubic-bezier(0.2, 1, 0.3, 1)';"],
    good: ["el.style.transition = 'transform var(--duration-md) var(--ease-out)';", '// frueher: transform 0.2s ease', "el.animate(frames, { duration: durationToken('--duration-lg', 250) });"],
    canon: 'var(--duration-*)/var(--ease-*) oder durationToken()/easingToken()',
  },
  // Eine Animation an einer Zustandsklasse startet, sobald ein Knoten MIT der Klasse entsteht - bei jedem
  // Neuzeichnen: im Einkauf zuckten beim Anlegen alle laengst abgehakten Haken (R18, vorher #467).
  'Animation an einer Zustandsklasse': {
    of: SHEETS,
    scan: (source, seen) => [...eachRule(source.text)].flatMap(({ selector, body }) => {
      const value = body.match(/(?:^|;)\s*animation(?:-name)?\s*:\s*([^;]+)/)?.[1].trim();
      // Endlos-Schleifen (Spinner an `.is-loading`) SIND der Zustand.
      if (!value || /^none\b/.test(value) || ENDLESS.test(value)) return [];
      seen();
      return splitTop(selector).filter((part) => STATE_CLASS.test(part)).map((part) => ({ where: `${source.file}: ${flat(part)}`, found: value }));
    }),
    reach: 48,
    bad: ['.item-check--checked', '.task-status-btn--done', '.note-md-check.is-checked .note-md-box', '.a.was-collapsed:not(.is-collapsed) > .b'].map((sel) => `${sel} { animation: pop var(--duration-sm) }`),
    good: [...['.modal-panel--closing', '.toast--out', '.btn--shaking', '.detail-pane--enter', '.history-list'].map((sel) => `${sel} { animation: pop var(--duration-sm) }`), '.is-loading { animation: spin var(--spin-period) linear infinite }'],
    canon: 'im Handler ausloesen (acknowledgeCheck in utils/tactile.ts)',
    except: {
      'layout.css: .page-toolbar--capped.is-collapsed > .page-toolbar__title': 'Large Title: der Zustand folgt dem Scrollstand am selben, nie neu gezeichneten Knoten',
      'layout.css: .page-toolbar--capped.was-collapsed:not(.is-collapsed) > .page-toolbar__title': 'Rueckweg derselben Blende; `was-collapsed` faellt erst nach dem ersten Einklappen',
    },
  },
  // Auf Touch klebt :hover nach dem Tipp. Der Bestand sinkt nur.
  '`:hover` ausserhalb von (hover: hover)': {
    of: SHEETS,
    scan: (source, seen) => rulesOf(source).filter(({ selector, at }) => { const hover = /:hover/.test(selector); if (hover) seen(); return hover && !at.some((a) => /\(hover:\s*hover\)/.test(a)); }).map(({ where }) => ({ where, found: ':hover' })),
    reach: 240,
    bad: ['.a:hover { color: red }', '@media (min-width: 1px) { .a:hover { color: red } }'],
    good: ['@media (hover: hover) { .a:hover { color: red } }', '.a:active { color: red }'],
    canon: '@media (hover: hover), auf Touch :active',
    atMost: 192,
  },
  // Der Druck hat zwei Stufen (R22, D8); vorher standen sechs Literale.
  'Druckskala als Literal': {
    of: SHEETS,
    scan: (source, seen) => rulesOf(source).filter(({ selector }) => /:active(?!-view-transition)/.test(selector)).flatMap(({ where, body }) => {
      const transform = body.match(/(?:^|;)\s*transform:\s*([^;]+)/)?.[1] ?? '';
      return [...transform.matchAll(/scale\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)].map(([found, value]) => { seen(); return { where, found, value }; })
        .filter(({ value }) => !/^\s*var\(--press-scale-(?:sm|lg)\)\s*$/.test(value));
    }),
    reach: 15,
    bad: ['.a:active { transform: scale(0.96) }', '.a:active { transform: translateY(1px) scale(var(--x)) }'],
    good: ['.a:active { transform: scale(var(--press-scale-sm)) }', '.a:hover { transform: scale(1.02) }'],
    canon: 'var(--press-scale-sm) oder var(--press-scale-lg)',
  },
  // Die Kacheln gleiten auf --ease-out; auf der Glasfeder schossen sie 35/53 px uebers Ziel (DW-P2-2).
  'Glasfeder auf Inhalt der Uebersicht': {
    of: OVERVIEW,
    scan: (source, seen) => { seen(); return codeLines(source).filter(({ found }) => /--ease-glass|--transition-glass/.test(found)); },
    reach: 30,
    bad: ["easingToken('--ease-glass')", "el.style.transition = 'opacity var(--transition-glass)';"],
    good: ["easingToken('--ease-out', 'ease-out')", '// nicht --ease-glass'],
    canon: '--ease-out',
  },
};

for (const [name, rule] of Object.entries(RULES)) {
  test(`Verbot: ${name}`, () => {
    const probe = (/** @type {string} */ text) => rule.scan({ file: 'probe', text }, () => {}).length;
    for (const text of rule.bad) assert.ok(probe(text) > 0, `der Scanner uebersieht: ${text}`);
    for (const text of rule.good) assert.equal(probe(text), 0, `der Scanner meldet Erlaubtes: ${text}`);
    let seen = 0;
    const hits = rule.of().flatMap((source) => rule.scan(source, (n = 1) => { seen += n; }));
    assert.ok(seen >= rule.reach, `Reichweite: der Scanner sieht nur ${seen} Stellen (mindestens ${rule.reach})`);
    const except = rule.except ?? {};
    const open = hits.filter(({ where }) => !(where in except));
    const list = open.map(({ where, found }) => `${where} { ${found} }`).join('\n  ');
    if (rule.atMost == null) assert.equal(open.length, 0, `stattdessen: ${rule.canon}\n  ${list}`);
    else {
      assert.ok(open.length <= rule.atMost, `${open.length} statt hoechstens ${rule.atMost} - stattdessen: ${rule.canon}\n  ${list}`);
      assert.ok(open.length >= rule.atMost - 3, `nur noch ${open.length} - atMost senken`);
    }
    assert.deepEqual(Object.keys(except).filter((where) => !hits.some((hit) => hit.where === where)), [], 'Ausnahme trifft nichts mehr - streichen');
  });
}

// --------------------------------------------------------
// swapPage
// --------------------------------------------------------

function stubDocument({ api = true, visibility = 'visible' } = {}) {
  const toolbarOld = { style: {} };
  const toolbarNew = { style: {} };
  const content = { current: toolbarOld, querySelector: () => content.current };
  const log = [];
  const listeners = [];
  let resolveFinished;
  const doc = {
    visibilityState: visibility,
    addEventListener: (type, fn, opts) => listeners.push({ type, fn, capture: Boolean(opts?.capture) }),
    removeEventListener: (type, fn, opts) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === Boolean(opts?.capture));
      if (i >= 0) listeners.splice(i, 1);
    },
    startViewTransition: api
      ? (callback) => {
        log.push(`start old=${toolbarOld.style.viewTransitionName ?? ''}`);
        const updateCallbackDone = Promise.resolve().then(callback);
        return {
          updateCallbackDone,
          ready: updateCallbackDone,
          finished: new Promise((r) => { resolveFinished = r; }),
          skipTransition: () => { log.push('skip'); resolveFinished(); },
        };
      }
      : undefined,
  };
  return { doc, content, toolbarOld, toolbarNew, log, listeners, finish: () => resolveFinished() };
}

test('swapPage: tauscht im Callback der View Transition und benennt den Kopf nur fuer die Dauer', async () => {
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const env = stubDocument();
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    let swapped = false;
    const promise = swapPage(() => {
      swapped = true;
      env.log.push(`update old=${env.toolbarOld.style.viewTransitionName}`);
      env.content.current = env.toolbarNew;
    }, { content: env.content, from: '/shopping', animate: true });
    assert.equal(swapped, false, 'der Tausch wartet auf den Callback (erst das alte Bild, dann der Tausch)');
    const { transition, finished } = await promise;
    assert.equal(transition, true);
    assert.equal(swapped, true);
    assert.deepEqual(env.log, ['start old=page-toolbar', 'update old=']);
    assert.equal(env.toolbarNew.style.viewTransitionName, 'page-toolbar', 'der neue Kopf steht waehrend der Transition');
    env.finish();
    await finished;
    assert.equal(env.toolbarNew.style.viewTransitionName, '', 'danach ist der Name frei - er kollidierte sonst beim naechsten Wechsel');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

// --------------------------------------------------------
// Uebersichtskachel -> Modulkopf (#1803): das benannte Paar `module-seal`.
// --------------------------------------------------------

/** Ein Siegel mit Lage: was travelSeal liest (Rect) und schreibt (Name).
 * @param {number} left @param {number} top @param {number} size @returns {any} */
const sealAt = (left, top, size) => ({
  style: {}, isConnected: true,
  getBoundingClientRect: () => ({ left, top, width: size, height: size, right: left + size, bottom: top + size }),
});

/** Dokument mit Kacheln und Seitenkopf; `bearers` sind alle Siegel, die gerade den Namen tragen.
 * @param {{ reduce?: boolean, api?: boolean, headSeal?: any, dialog?: boolean }} [options] @returns {any} */
function sealEnv({ reduce = false, api = true, headSeal = sealAt(16, 20, 32), dialog = false } = {}) {
  const env = /** @type {any} */ (stubDocument({ api }));
  const tile = sealAt(200, 300, 24);
  const other = sealAt(200, 500, 24);
  const classes = new Set();
  const props = new Map();
  env.doc.documentElement = {
    classList: { add: (/** @type {string} */ c) => classes.add(c), remove: (/** @type {string} */ c) => classes.delete(c), contains: (/** @type {string} */ c) => classes.has(c) },
    style: { setProperty: (/** @type {string} */ k, /** @type {string} */ v) => props.set(k, v), removeProperty: (/** @type {string} */ k) => props.delete(k) },
  };
  env.doc.querySelector = () => (dialog ? {} : null);
  const content = { querySelector: (/** @type {string} */ sel) => (sel.includes('module-seal--head') ? env.head : null) };
  env.head = null;
  const all = [tile, other, headSeal].filter(Boolean);
  const bearers = () => all.filter((el) => el.style.viewTransitionName === 'module-seal');
  globalThis.document = env.doc;
  globalThis.innerWidth = 390;
  globalThis.innerHeight = 844;
  const globals = /** @type {any} */ (globalThis);
  globals.matchMedia = (/** @type {string} */ q) => ({ matches: reduce && /reduce/.test(q) });
  const restore = () => { delete globals.document; delete globals.matchMedia; delete globals.innerWidth; delete globals.innerHeight; };
  const arrive = () => { env.head = headSeal; };
  return { ...env, doc: env.doc, tile, other, headSeal, content, classes, props, bearers, arrive, restore, finish: env.finish };
}

test('Siegel-Paar module-seal: Kachel im alten Bild, Kopf im neuen, nie zwei Traeger, danach keiner', async () => {
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const env = sealEnv();
  try {
    let during;
    const promise = swapPage(() => { during = env.bearers(); env.arrive(); }, { content: env.content, seal: env.tile });
    assert.deepEqual(env.bearers(), [env.tile], 'das alte Bild traegt nur das angetippte Siegel, nicht das zweite derselben Seite');
    const { finished } = await promise;
    assert.deepEqual(during, [], 'im Tausch ist der Name frei');
    assert.deepEqual(env.bearers(), [env.headSeal]);
    assert.ok(env.classes.has('seal-travel'));
    // Vom Ort der Kachel zum Kopf: 200-16, 300-20, 24/32.
    assert.deepEqual([...env.props], [['--seal-travel-x', '184px'], ['--seal-travel-y', '280px'], ['--seal-travel-scale', '0.75']]);
    env.finish();
    await finished;
    assert.deepEqual(env.bearers(), []);
    assert.equal(env.classes.has('seal-travel'), false);
    assert.equal(env.props.size, 0);
  } finally {
    env.restore();
  }
});

test('Siegel-Paar module-seal: kein Siegel im neuen Kopf, offener Dialog oder ausserhalb des Bilds - keine Reise, kein Rest', async () => {
  const { swapPage } = await import('../public/utils/view-transition.ts');
  for (const [what, opts] of /** @type {[string, any][]} */ ([['ohne Kopf-Siegel', { headSeal: null }], ['Dialog ueber der neuen Seite', { dialog: true }], ['Kopf-Siegel ausserhalb', { headSeal: sealAt(16, -60, 32) }]])) {
    const env = sealEnv(opts);
    try {
      const { finished } = await swapPage(env.arrive, { content: env.content, seal: env.tile });
      assert.deepEqual(env.bearers(), [], what);
      assert.equal(env.classes.has('seal-travel'), false, what);
      env.finish();
      await finished;
    } finally {
      env.restore();
    }
  }
});

test('Siegel-Paar module-seal: reduzierte Bewegung, ohne API, Kachel ausserhalb - kein Name', async () => {
  const { swapPage } = await import('../public/utils/view-transition.ts');
  for (const [what, opts, seal] of /** @type {[string, any, any?][]} */ ([['reduzierte Bewegung', { reduce: true }], ['ohne API', { api: false }], ['Kachel aus dem Bild gescrollt', {}, sealAt(200, -10, 24)]])) {
    const env = sealEnv(opts);
    try {
      const from = seal ?? env.tile;
      const { finished } = await swapPage(env.arrive, { content: env.content, seal: from });
      assert.equal(from.style.viewTransitionName ?? '', '', what);
      assert.deepEqual(env.bearers(), [], what);
      assert.equal(env.classes.has('seal-travel'), false, what);
      if (opts.api !== false) env.finish();
      await finished;
    } finally {
      env.restore();
    }
  }
});

test('Siegel-Paar module-seal: abgebrochen, ueberholt oder gescheitert bleibt kein Name stehen', async () => {
  const { swapPage } = await import('../public/utils/view-transition.ts');
  // Ein Fehler der Seite im Tausch.
  let env = sealEnv();
  try {
    await assert.rejects(swapPage(() => { throw new Error('kaputt'); }, { content: env.content, seal: env.tile }), /kaputt/);
    env.finish();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(env.bearers(), []);
    assert.equal(env.classes.has('seal-travel'), false);
  } finally {
    env.restore();
  }
  // Ein zweiter Wechsel, bevor der erste aufgeraeumt hat: er raeumt ihn selbst ab, bevor er sein altes Bild nimmt.
  env = sealEnv();
  try {
    await swapPage(env.arrive, { content: env.content, seal: env.tile });
    const second = swapPage(() => {}, { content: env.content });
    assert.deepEqual(env.bearers(), [], 'der zweite Wechsel nimmt sonst den alten Namen mit ins Bild');
    assert.equal(env.classes.has('seal-travel'), false);
    const { finished } = await second;
    assert.deepEqual(env.bearers(), []);
    env.finish();
    await finished;
  } finally {
    env.restore();
  }
  // Ueberholt, waehrend der erste noch auf den Render wartet: er benennt danach nichts mehr.
  env = sealEnv();
  try {
    let release = () => {};
    const first = swapPage(() => { env.arrive(); return new Promise((r) => { release = () => r(undefined); }); }, { content: env.content, seal: env.tile });
    await new Promise((r) => setTimeout(r, 0));
    const { finished } = await swapPage(() => {}, { content: env.content });
    release();
    await first;
    assert.deepEqual(env.bearers(), []);
    assert.equal(env.classes.has('seal-travel'), false);
    env.finish();
    await finished;
  } finally {
    env.restore();
  }
});

test('Siegel-Paar module-seal: das Angebot gilt nur dem Ziel, das angetippt wurde, und faellt mit der naechsten Eingabe', async () => {
  const { offerSealTravel, takeSealTravel } = await import('../public/utils/view-transition.ts');
  const env = sealEnv();
  const fire = (/** @type {string} */ type) => { for (const l of env.listeners.filter((/** @type {any} */ x) => x.type === type)) l.fn({}); };
  try {
    offerSealTravel(env.tile, '/tasks');
    assert.equal(takeSealTravel('/tasks'), env.tile);
    assert.equal(takeSealTravel('/tasks'), null, 'ein Angebot gilt einmal');
    offerSealTravel(env.tile, '/tasks');
    assert.equal(takeSealTravel('/'), null, 'Umleitung: das Modul ist abgeschaltet');
    assert.equal(takeSealTravel('/tasks'), null, 'und das Angebot ist damit weg');
    for (const type of ['pointerdown', 'keydown']) {
      offerSealTravel(env.tile, '/tasks');
      fire(type);
      assert.equal(takeSealTravel('/tasks'), null, `nach ${type} will der Nutzer etwas anderes`);
    }
    offerSealTravel(env.tile, '/tasks');
    env.tile.isConnected = false;
    assert.equal(takeSealTravel('/tasks'), null, 'die Kachel wurde neu gezeichnet');
  } finally {
    env.restore();
  }
});

test('swapPage: der erste Tipp waehrend der Blende bricht sie ab, danach haengt kein Zuhoerer mehr', async () => {
  // Chromium trifft waehrend einer Wurzel-Transition jeden Zeiger nur auf <html>
  // (gemessen 2026-09-27, trotz `::view-transition { pointer-events: none }`):
  // Tipps bis zum Ende der Blende verpufften alle. Ein pointerdown in der
  // Capture-Phase beendet sie, damit der naechste Tipp die neue Seite erreicht.
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const env = stubDocument();
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const { finished } = await swapPage(() => { env.content.current = env.toolbarNew; }, { content: env.content, from: '/tasks', animate: true });
    const taps = env.listeners.filter((l) => l.type === 'pointerdown' && l.capture);
    assert.equal(taps.length, 1, 'waehrend der Blende wartet genau ein pointerdown-Zuhoerer in der Capture-Phase');
    taps[0].fn();
    assert.deepEqual(env.log.filter((e) => e === 'skip'), ['skip'], 'der Tipp bricht die Blende ab');
    await finished;
    assert.equal(env.listeners.filter((l) => l.type === 'pointerdown').length, 0, 'nach der Blende ist der Zuhoerer weg');

    // Ohne Tipp: endet die Blende von selbst, geht der Zuhoerer mit.
    const second = await swapPage(() => {}, { content: env.content, from: '/notes', animate: true });
    assert.equal(env.listeners.filter((l) => l.type === 'pointerdown').length, 1);
    env.finish();
    await second.finished;
    assert.equal(env.listeners.filter((l) => l.type === 'pointerdown').length, 0, 'ein Zuhoerer ueberlebte die Blende und braeche die naechste beim ersten Klick ab');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

test('swapPage R19: der Tipp, der die Blende abbricht, kommt nach ihrem Ende an seinem Ziel an', async () => {
  // Er traf <html>, sein `click` ebenfalls (gemeinsamer Vorfahr von Druck und
  // Loslassen) - in schneller Folge ging so etwa jeder achte Tipp verloren.
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const env = stubDocument();
  const html = { tag: 'html', classList: { add: () => {}, remove: () => {}, contains: () => false } };
  const clicked = [];
  const button = { click: () => clicked.push('nav') };
  env.doc.documentElement = html;
  env.doc.body = { tag: 'body' };
  env.doc.elementFromPoint = (x, y) => (x === 30 && y === 700 ? button : null);
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const { finished } = await swapPage(() => { env.content.current = env.toolbarNew; }, { content: env.content, from: '/tasks', animate: true });
    const down = env.listeners.find((l) => l.type === 'pointerdown' && l.capture);
    const click = env.listeners.find((l) => l.type === 'click' && l.capture);
    assert.ok(click, 'kein Zuhoerer fuer den verlorenen click');
    down.fn({ target: html, button: 0, isPrimary: true, clientX: 30, clientY: 700 });
    let stopped = false;
    click.fn({ target: html, preventDefault: () => {}, stopImmediatePropagation: () => { stopped = true; } });
    assert.ok(stopped, 'der click auf <html> geht nicht weiter');
    await finished;
    await Promise.resolve();
    assert.deepEqual(clicked, ['nav'], 'der Tipp kommt nicht am Element unter dem Finger an');
    assert.equal(env.listeners.filter((l) => l.type === 'click').length, 0, 'der Zuhoerer bleibt nach dem Nachreichen');

    // Fand der click sein Ziel selbst, wird nichts nachgereicht.
    const again = await swapPage(() => {}, { content: env.content, from: '/notes', animate: true });
    env.listeners.find((l) => l.type === 'pointerdown').fn({ target: html, button: 0, clientX: 30, clientY: 700 });
    env.listeners.find((l) => l.type === 'click').fn({ target: button, preventDefault: () => { throw new Error('angehalten'); } });
    await again.finished;
    await Promise.resolve();
    assert.deepEqual(clicked, ['nav'], 'ein click mit eigenem Ziel wurde ein zweites Mal ausgeloest');

    // Ohne click (gewischt): der Zuhoerer geht nach dem Fenster von selbst.
    const swipe = await swapPage(() => {}, { content: env.content, from: '/meals', animate: true });
    env.listeners.find((l) => l.type === 'pointerdown').fn({ target: html, button: 0, clientX: 30, clientY: 700 });
    await swipe.finished;
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(env.listeners.filter((l) => l.type === 'click').length, 0, 'ein Zuhoerer ohne click haengt weiter');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

test('swapPage R20: was ausfaehrt, steht vor dem alten Bild am Ende - kein Mehr-Blatt im Standbild', async () => {
  // Re-Critique 2026-10-17 P1: der Tipp auf ein Ziel im Mehr-Blatt startete
  // den Wechsel mitten in dessen Ausfahrt; das alte Bild fror das Blatt mit
  // Deckkraft 0,31-0,60 ueber der neuen Seite ein (100-400 ms Doppelbelichtung).
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const env = stubDocument();
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const { finished } = await swapPage(() => { env.log.push('update'); }, {
      content: env.content,
      from: '/',
      animate: true,
      settle: () => env.log.push('settle'),
    });
    assert.equal(env.log[0], 'settle', 'settle laeuft nicht VOR startViewTransition - das alte Bild faengt die Ausfahrt ein');
    assert.match(env.log[1], /^start /);
    env.finish();
    await finished;
    // Ohne Transition (Kaltstart, keine API) gibt es kein altes Bild und nichts zu beenden.
    const log = [];
    await swapPage(() => {}, { content: env.content, animate: false, settle: () => log.push('settle') });
    assert.deepEqual(log, []);
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

// Critique R21 (D1): das neue Bild zeigte das Skelett - 0 von 6 Wechseln mit
// Inhalt im neuen Bild, der echte Inhalt sprang 45-123 ms (4x CPU 139-245 ms)
// spaeter mitten in die Blende. Der Callback wartet jetzt auf den Render der
// Seite, hoechstens FIRST_RENDER_WAIT_MS.
test('swapPage D1: das neue Bild wartet auf den Render der Seite - hoechstens FIRST_RENDER_WAIT_MS', async () => {
  const vt = await import('../public/utils/view-transition.ts');
  const { swapPage } = vt;
  assert.equal(vt.FIRST_RENDER_WAIT_MS, 150, 'D1: die Frist ist 150 ms - laenger stuende das alte Bild wie ein Haenger');
  const env = stubDocument();
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    // 1. Der Render kommt nach 40 ms: das Bild wartet, und der Kopf, den die
    //    Seite mit ihren Daten baut, traegt den Namen - nicht der Zwischenstand.
    const interim = { style: {} };
    let t0 = Date.now();
    const first = await swapPage(() => {
      env.content.current = interim;
      return new Promise((resolve) => setTimeout(() => { env.content.current = env.toolbarNew; resolve(); }, 40));
    }, { content: env.content, from: '/tasks', animate: true });
    assert.ok(Date.now() - t0 >= 35, `das neue Bild wartete nicht auf den Render (${Date.now() - t0} ms)`);
    assert.equal(env.toolbarNew.style.viewTransitionName, 'page-toolbar', 'der Kopf nach dem Render traegt den Namen');
    assert.ok(!interim.style.viewTransitionName, 'der Zwischenkopf behielt den Namen - zwei Traeger verwerfen die Transition');
    env.finish();
    await first.finished;

    // 2. Ein Render, der nie fertig wird, haelt das alte Bild hoechstens die Frist.
    t0 = Date.now();
    const slow = await swapPage(() => new Promise(() => {}), { content: env.content, from: '/', animate: true });
    const waited = Date.now() - t0;
    assert.ok(waited >= vt.FIRST_RENDER_WAIT_MS - 10 && waited < vt.FIRST_RENDER_WAIT_MS + 200,
      `ein haengender Render hielt das alte Bild ${waited} ms (Frist ${vt.FIRST_RENDER_WAIT_MS})`);
    env.finish();
    await slow.finished;

    // 3. Ein Fehler der Seite haelt den Wechsel nicht an - er gehoert dem Router.
    const failing = await swapPage(() => Promise.reject(new Error('Seite kaputt')), { content: env.content, from: '/', animate: true });
    assert.equal(failing.transition, true);
    env.finish();
    await failing.finished;
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

test('swapPage D1: was laeuft, setzt nach dem Warten dort fort, wo das alte Bild stand', async () => {
  // Gemessen: die Pille der Kapsel gleitet seit dem Tipp; waehrend des Wartens
  // zeichnet der Browser nichts, die Zeitleiste steht - und mit dem ersten
  // Frame danach sprang sie 74px (100 -> 26). `pause()` und `currentTime`
  // wirkten dort nicht; der Start ruckt um die gewartete Zeit.
  const { swapPage, holdRunningAnimations } = await import('../public/utils/view-transition.ts');
  const running = { playState: 'running', startTime: 1000 };
  const paused = { playState: 'paused', startTime: 900 };
  const replaced = { playState: 'running', startTime: 950 };
  let clock = 2000;
  const resume = holdRunningAnimations({ getAnimations: () => [running, paused, replaced] }, () => clock);
  clock = 2096;
  replaced.playState = 'idle';
  resume();
  assert.equal(running.startTime, 1096, 'die laufende Animation setzt nicht an ihrer Stelle fort');
  assert.equal(paused.startTime, 900, 'eine pausierte Animation wurde verschoben');
  assert.equal(replaced.startTime, 950, 'eine ersetzte Animation wurde verschoben');
  // Eine eben gestartete (Start steht noch aus) - die Kuechen-Kapsel 10 ms vor
  // dem Wechsel: ihr Start loeste sonst rueckwirkend auf den letzten Frame auf
  // und sie stand nach dem Warten 33 ms weit (16 -> 64px).
  const fresh = { playState: 'running', startTime: null, pending: true };
  const resumeFresh = holdRunningAnimations({ getAnimations: () => [fresh], timeline: { currentTime: 500 } }, () => clock);
  assert.equal(fresh.startTime, 500, 'der ausstehende Start wird nicht auf den gezeichneten Frame festgelegt');
  clock += 60;
  resumeFresh();
  assert.equal(fresh.startTime, 560, 'die eben gestartete Animation setzt nicht an ihrer Stelle fort');

  // Und swapPage haelt sie wirklich - waehrend des Wartens auf den Render.
  const env = stubDocument();
  const pill = { playState: 'running', startTime: 10 };
  env.doc.getAnimations = () => [pill];
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.performance ??= { now: () => Date.now() };
  try {
    const done = await swapPage(() => new Promise((r) => setTimeout(r, 40)), { content: env.content, from: '/tasks', animate: true });
    assert.ok(pill.startTime >= 10 + 35, `die Pille setzte nach dem Warten nicht an ihrer Stelle fort (Start ${pill.startTime})`);
    env.finish();
    await done.finished;
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

// Critique R22 (D1, a1 P2): der Wechsel zwischen gleichrangigen Zielen blendete
// 200ms - gemessen 13-15 Frames Doppelbelichtung, die Pille stand nach rund
// 120ms am Ziel, der Inhalt erst nach 294-394ms deckend. Jetzt haelt die
// Transition nur das alte Bild bis zum ersten Render und schneidet dann; der
// eigene Typ `kitchen` (R21 D11, nur der Koerper blendete) ist darin aufgegangen.
test('swapPage D1: der Seitenwechsel schneidet - html.page-cut fuer die Dauer, keine Blende in Wurzel und Kopf', async () => {
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const classes = new Set();
  const env = stubDocument();
  const start = env.doc.startViewTransition;
  env.doc.documentElement = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } };
  const atStart = [];
  env.doc.startViewTransition = (a) => { atStart.push(classes.has('page-cut')); return start(a); };
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const first = await swapPage(() => {}, { content: env.content, from: '/tasks', animate: true });
    assert.deepEqual(atStart, [true], 'page-cut steht nicht, wenn der Browser das alte Bild aufnimmt');
    const finishFirst = env.finish;
    // Ein zweiter Wechsel vor dem Ende des ersten: das Ende des ersten nimmt
    // dem zweiten den Schnitt nicht weg.
    const env2 = stubDocument();
    env.doc.startViewTransition = (a) => { atStart.push(classes.has('page-cut')); return env2.doc.startViewTransition(a); };
    const second = await swapPage(() => {}, { content: env.content, from: '/notes', animate: true });
    finishFirst();
    await first.finished;
    assert.ok(classes.has('page-cut'), 'das Ende des ueberholten Wechsels nahm dem laufenden den Schnitt');
    env2.finish();
    await second.finished;
    assert.ok(!classes.has('page-cut'), 'page-cut bleibt nach dem Wechsel stehen - auch Theme-Wechsel schnitten dann');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

// Critique R22 (D1): Pille und Inhalt wechseln im selben Frame. Der Tausch
// selbst setzt die Navigation (`onSwap` im Update-Callback), die Pille springt;
// vorher setzte navigate() sie vor dem Laden und sie glitt 100-250ms vor dem
// Inhalt ans Ziel.
test('navigate D1: die Navigation wechselt im Tausch und springt - vorab nur, wenn das Laden die Frist reisst', async () => {
  const { createNavigateHarness } = await import('./router-navigate-harness.js');
  const { NAV_ACK_MS } = await import('../public/utils/router-navigate.ts');
  const { FIRST_RENDER_WAIT_MS } = await import('../public/utils/view-transition.ts');
  assert.equal(NAV_ACK_MS, FIRST_RENDER_WAIT_MS, 'die Frist der Quittung und die des alten Bildes laufen auseinander');

  const user = { id: 1, role: 'admin' };
  const fast = createNavigateHarness({ user });
  await fast.navigate('/', true);
  fast.setShell(true);
  const before = fast.log.nav.length;
  await fast.navigate('/tasks', true);
  const started = fast.log.renderStarted.at(-1);
  assert.equal(started.nav, before, 'die Navigation zeigte das Ziel, bevor die Seite getauscht war');
  const swapNav = fast.log.nav[before];
  assert.deepEqual(swapNav, { path: '/tasks', instant: true }, 'im Tausch springt die Pille nicht an ihr Ziel');

  // Ein langsames Seitenmodul (erster Besuch, langsames Netz): nach der Frist
  // quittiert die Navigation vorab, gleitend - und der Tausch setzt sie nicht doppelt.
  const slow = createNavigateHarness({ user, onRender: (route) => (route.path === '/budget' ? new Promise((r) => setTimeout(r, NAV_ACK_MS + 120)) : null) });
  await slow.navigate('/', true);
  slow.setShell(true);
  const mark = slow.log.nav.length;
  await slow.navigate('/budget', true);
  const during = slow.log.nav.slice(mark).filter((n) => n.path === '/budget');
  assert.equal(during[0]?.instant, false, 'ein Laden ueber die Frist laesst den Tipp ohne Antwort');
  assert.ok(!during.slice(1).some((n) => n.instant), 'der Tausch setzt die schon quittierte Navigation noch einmal');
});

test('swapPage: ein zweiter Wechsel vor dem Ende des ersten behaelt den Kopfnamen', async () => {
  // Zwei Tipps innerhalb der Transition: der Browser verwirft die erste, ihr
  // `finished` loest auf, waehrend die zweite ihr altes Bild noch nicht
  // aufgenommen hat. Bleibt der Kopf ueber den Wechsel derselbe Knoten, darf das
  // Aufraeumen der ersten ihm den Namen nicht mitten in der zweiten nehmen.
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const env = stubDocument();
  const finishers = [];
  const start = env.doc.startViewTransition;
  env.doc.startViewTransition = (callback) => {
    const tr = start(callback);
    let resolve;
    tr.finished = new Promise((r) => { resolve = r; });
    finishers.push(resolve);
    return tr;
  };
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    // Derselbe Kopf-Knoten in beiden Wechseln (Seite ersetzt ihn nicht).
    const first = await swapPage(() => {}, { content: env.content, from: '/meals', animate: true });
    const second = await swapPage(() => {}, { content: env.content, from: '/recipes', animate: true });
    finishers[0]();
    await first.finished;
    assert.equal(env.toolbarOld.style.viewTransitionName, 'page-toolbar',
      'das Ende des ersten Wechsels nimmt dem laufenden zweiten den Namen');
    finishers[1]();
    await second.finished;
    assert.equal(env.toolbarOld.style.viewTransitionName, '', 'nach dem letzten Wechsel ist der Name frei');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

test('swapPage: ohne API, verdeckt oder beim Kaltstart tauscht es direkt', async () => {
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const cases = [
    { name: 'ohne API', env: stubDocument({ api: false }), reduce: false, animate: true },
    { name: 'verdeckt', env: stubDocument({ visibility: 'hidden' }), reduce: false, animate: true },
    { name: 'Kaltstart', env: stubDocument(), reduce: false, animate: false },
  ];
  for (const { name, env, reduce, animate } of cases) {
    globalThis.document = env.doc;
    globalThis.matchMedia = () => ({ matches: reduce });
    try {
      let swapped = false;
      const promise = swapPage(() => { swapped = true; }, { content: env.content, animate });
      assert.equal(swapped, true, `${name}: synchron getauscht`);
      const { transition } = await promise;
      assert.equal(transition, false, name);
      assert.deepEqual(env.log, [], `${name}: keine Transition gestartet`);
    } finally {
      delete globalThis.document;
      delete globalThis.matchMedia;
    }
  }
});

test('reduzierte Bewegung: Theme-Wechsel und Regionen blenden - die Gruppen stehen, die Bilder blenden kurz', async () => {
  const { swapPage, swapTheme } = await import('../public/utils/view-transition.ts');
  for (const [name, run] of [['swapPage', (env) => swapPage(() => {}, { content: env.content })], ['swapTheme', () => swapTheme(() => {})]]) {
    const env = stubDocument();
    env.doc.documentElement = { classList: { add() {}, remove() {}, contains: () => false } };
    globalThis.document = env.doc;
    globalThis.matchMedia = () => ({ matches: true });
    try {
      const pending = run(env);
      await Promise.resolve(); await Promise.resolve();
      assert.equal(env.log.filter((l) => l.startsWith('start')).length, 1, `${name}: unter reduzierter Bewegung startet die Blende`);
      env.finish();
      await pending;
    } finally { delete globalThis.document; delete globalThis.matchMedia; }
  }
});

test('swapPage: die Chrome-Namen stehen nur waehrend des Wechsels (html.page-swapping)', async () => {
  // Der Name macht die Leiste zur Backdrop Root (Guard oben). Er muss schon beim
  // Aufnehmen des alten Bildes stehen - also VOR startViewTransition - und nach
  // dem letzten Wechsel wieder weg sein, sonst blurrt die Kapsel nie.
  const { swapPage } = await import('../public/utils/view-transition.ts');
  const env = stubDocument();
  const classes = new Set();
  env.doc.documentElement = {
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
  };
  const finishers = [];
  const start = env.doc.startViewTransition;
  env.doc.startViewTransition = (callback) => {
    env.log.push(`class=${classes.has('page-swapping')}`);
    const tr = start(callback);
    let resolve;
    tr.finished = new Promise((r) => { resolve = r; });
    finishers.push(resolve);
    return tr;
  };
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const first = await swapPage(() => {}, { content: env.content, from: '/tasks', animate: true });
    assert.equal(env.log[0], 'class=true', 'beim Aufnehmen des alten Bildes fehlte der Name - die Leiste blendete mit');
    const second = await swapPage(() => {}, { content: env.content, from: '/notes', animate: true });
    finishers[0]();
    await first.finished;
    assert.equal(classes.has('page-swapping'), true, 'das Ende des ersten Wechsels nimmt dem laufenden zweiten die Namen');
    finishers[1]();
    await second.finished;
    assert.equal(classes.has('page-swapping'), false, 'nach dem Wechsel bleibt die Leiste Backdrop Root - das Glas blurrt nie');

    await swapPage(() => {}, { content: env.content, animate: false });
    assert.equal(classes.has('page-swapping'), false, 'ohne Transition gibt es keinen Namen');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

/*
 * 11. DIE ZWEI GETEILTEN HELFER (Critique R16, P2 Bewegung): `swapContent`
 *     (utils/content-swap.ts) fuer "derselbe Traeger, neuer Inhalt" und
 *     `redrawList`/`collapseRow` (utils/list-motion.ts) fuer neu gezeichnete
 *     Listen. Gefahren werden die ECHTEN Module samt echtem collapse.ts, stagger.ts, motion-tokens.ts und flip.js -
 *     gestubbt sind nur DOM und Uhr. Drei Zusagen je Helfer:
 *       a) der Tausch laeuft immer, genau einmal und synchron;
 *       b) unter reduzierter Bewegung bewegt sich nichts;
 *       c) der Endzustand braucht weder rAF noch ein `finish`-Ereignis.
 */
function motionEnv({ reduced = false, visibility = 'visible', dir = '' } = {}) {
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
  };
  globalThis.window = { matchMedia: (q) => ({ matches: reduced && /prefers-reduced-motion/.test(q) }) };
  globalThis.document = { visibilityState: visibility, documentElement: { dir } };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: () => '',
    opacity: '1', paddingTop: '4px', paddingBottom: '4px', marginTop: '0px', marginBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px',
  });
  // (c): kein Helfer darf auf einen Frame warten - im verdeckten Tab kommt keiner.
  globalThis.requestAnimationFrame = () => { throw new Error('rAF darf fuer den Endzustand nicht noetig sein'); };
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  };
}

function motionEl(key, top = 0) {
  const el = {
    key,
    style: {},
    calls: [],
    cancelled: 0,
    top,
    getAttribute: (name) => (name === 'data-key' ? key : null),
    getBoundingClientRect: () => ({ left: 0, top: el.top, width: 300, height: 48 }),
    // `finished` loest NIE auf: wer darauf wartet, haengt (Zusage c).
    animate(keyframes, timing) {
      const anim = { keyframes, timing, finished: new Promise(() => {}), cancel: () => { el.cancelled += 1; } };
      el.calls.push(/** @type {never} */ (anim));
      return anim;
    },
  };
  return el;
}

/** Hat stagger diese Zeile angesetzt? Seit R19 eine Animation mit Startpunkt 0 und `fill: 'backwards'`. */
const staggered = (el) => el.calls.some((c) => c.keyframes[0]?.opacity === 0 && c.timing?.fill === 'backwards');
/** Animiert ein Aufruf Layout (Hoehe, Abstaende)? Die gehaltene geschlossene Form zaehlt nicht, sie bewegt nichts. */
const animatesLayout = (call) => call.keyframes.some((k) => 'height' in k) && call.keyframes[0]?.height !== call.keyframes.at(-1)?.height;

const motionHost = (rows) => {
  const host = motionEl('host');
  host.rows = rows;
  host.querySelectorAll = () => host.rows;
  host.closest = () => null;
  return host;
};

test('swapContent: der Tausch laeuft einmal und VOR der Blende, die Blende beginnt bei 0,4 ohne Versatz', async () => {
  const restore = motionEnv();
  try {
    const { swapContent, SWAP_FROM_OPACITY } = await import('../public/utils/content-swap.ts');
    const host = motionHost([]);
    const log = [];
    const origAnimate = host.animate;
    host.animate = (...args) => { log.push('animate'); return origAnimate.apply(host, args); };
    const anim = swapContent(host, () => log.push('update'));
    assert.deepEqual(log, ['update', 'animate']);
    assert.ok(anim, 'die Blende ist gestartet');
    assert.deepEqual(anim.keyframes, [{ opacity: SWAP_FROM_OPACITY }, { opacity: 1 }], 'nur Deckkraft, kein leerer Frame');
    assert.equal(anim.timing.duration, 200, '--duration-md (Rueckfall ohne Stylesheet)');
    assert.equal(anim.timing.fill, undefined, 'kein fill: am Ende gilt das Stylesheet');
    assert.deepEqual(host.style, {}, 'kein Inline-Stil am Traeger');
  } finally { restore(); }
});

test('swapContent: gerichtet kommt der Inhalt von der Seite, zu der man blaettert - in RTL gespiegelt', async () => {
  const { swapContent, SWAP_SHIFT_PX } = await import('../public/utils/content-swap.ts');
  for (const [dir, direction, expected] of [['', 1, SWAP_SHIFT_PX], ['', -1, -SWAP_SHIFT_PX], ['', 7, SWAP_SHIFT_PX], ['rtl', 1, -SWAP_SHIFT_PX], ['rtl', -1, SWAP_SHIFT_PX]]) {
    const restore = motionEnv({ dir });
    try {
      const anim = swapContent(motionHost([]), () => {}, { direction });
      assert.equal(anim.keyframes[0].transform, `translateX(${expected}px)`, `dir=${dir || 'ltr'} direction=${direction}`);
      assert.equal(anim.keyframes[1].transform, 'none');
    } finally { restore(); }
  }
});

test('swapContent: reduzierte Bewegung nimmt den Versatz, die kurze Blende bleibt', async () => {
  const restore = motionEnv({ reduced: true });
  try {
    const { swapContent } = await import('../public/utils/content-swap.ts');
    let ran = 0;
    const anim = swapContent(motionHost([]), () => { ran += 1; }, { direction: 1 });
    assert.equal(ran, 1);
    assert.equal(anim.keyframes[0].transform, undefined, 'kein translate');
    assert.equal(anim.keyframes[1].transform, undefined);
    assert.equal(anim.timing.duration, 150, '--duration-sm');
  } finally { restore(); }
});

test('swapContent: ohne Blende (verdeckt, kein animate, animate:false, kein Traeger) steht der Inhalt trotzdem', async () => {
  const { swapContent } = await import('../public/utils/content-swap.ts');
  const cases = [
    ['verdeckter Tab', { visibility: 'hidden' }, () => motionHost([]), {}],
    ['kein animate', {}, () => ({ style: {} }), {}],
    ['animate: false', {}, () => motionHost([]), { animate: false }],
    ['kein Traeger', {}, () => null, {}],
  ];
  for (const [name, env, makeHost, opts] of cases) {
    const restore = motionEnv(/** @type {Parameters<typeof motionEnv>[0]} */ (/** @type {unknown} */ (env)));
    try {
      const host = makeHost();
      let ran = 0;
      const anim = swapContent(host, () => { ran += 1; }, /** @type {Parameters<typeof swapContent>[2]} */ (/** @type {unknown} */ (opts)));
      assert.equal(ran, 1, `${name}: der Tausch laeuft`);
      assert.equal(anim, null, `${name}: keine Blende`);
      assert.equal(host?.calls?.length ?? 0, 0, `${name}: animate nicht gerufen`);
    } finally { restore(); }
  }
});

test('swapContent: ein neuer Aufruf bricht die laufende Blende ab; ein werfender Tausch startet keine', async () => {
  const restore = motionEnv();
  try {
    const { swapContent } = await import('../public/utils/content-swap.ts');
    const host = motionHost([]);
    swapContent(host, () => {});
    assert.equal(host.cancelled, 0);
    swapContent(host, () => {}, { direction: -1 });
    assert.equal(host.cancelled, 1, 'die erste Blende ist abgebrochen');
    assert.equal(host.calls.length, 2);
    // Ein anderer Traeger bleibt unberuehrt.
    const other = motionHost([]);
    swapContent(other, () => {});
    assert.equal(host.cancelled, 1);

    const broken = motionHost([]);
    assert.throws(() => swapContent(broken, () => { throw new Error('render kaputt'); }), /render kaputt/);
    assert.equal(broken.calls.length, 0, 'kein Einblenden eines halben Inhalts');
  } finally { restore(); }
});

test('redrawList: ein Aufbau aus dem Leeren staffelt - einmal je Traeger - und klappt nichts auf', async () => {
  const restore = motionEnv();
  try {
    const { redrawList } = await import('../public/utils/list-motion.ts');
    const host = motionHost([]);
    let renders = 0;
    const opts = { selector: '.row', keyAttr: 'data-key' };
    assert.deepEqual(redrawList(host, () => { renders += 1; }, opts), { first: false, entered: 0, moved: 0 }, 'leer: nichts zu bewegen');
    const a = motionEl('a', 0);
    const b = motionEl('b', 48);
    const drawn = redrawList(host, () => { renders += 1; host.rows = [a, b]; }, opts);
    assert.equal(renders, 2, 'render laeuft je Aufruf genau einmal');
    assert.equal(drawn.first, true);
    assert.ok(staggered(a), 'stagger hat die Zeilen angesetzt');
    assert.ok(!a.calls.some(animatesLayout), 'der Aufbau klappt nichts auf');

    // Derselbe Traeger zeigt zwischendurch etwas anderes (anderer Reiter) und
    // baut die Liste dann wieder auf: keine Zeile gilt als "neu", und das
    // gestaffelte Einblenden wiederholt sich nicht.
    host.rows = [];
    const a2 = motionEl('a', 0);
    const b2 = motionEl('b', 48);
    const again = redrawList(host, () => { host.rows = [a2, b2]; }, opts);
    assert.equal(again.entered, 0);
    assert.equal(a2.calls.length + b2.calls.length, 0, 'kein Aufklappen jeder Zeile beim Zurueckkehren');
    assert.ok(!staggered(a2), 'und kein zweites Staffeln');
  } finally { restore(); }
  // stagger raeumt seine Inline-Werte per Timer ab - abwarten, damit kein Test daran haengt.
  await new Promise((r) => setTimeout(r, 500));
});

test('redrawList: eine neue Zeile klappt ein (ohne FLIP darueber), eine reine Umsortierung gleitet', async () => {
  const restore = motionEnv();
  try {
    const { redrawList } = await import('../public/utils/list-motion.ts');
    const opts = { selector: '.row', keyAttr: 'data-key' };
    const host = motionHost([motionEl('a', 0), motionEl('b', 48)]);
    redrawList(host, () => {}, opts); // erster Aufbau

    // Neue Zeile "c" zwischen a und b: b rutscht im Layout nach unten.
    const a2 = motionEl('a', 0); const c2 = motionEl('c', 48); const b2 = motionEl('b', 96);
    const entered = redrawList(host, () => { host.rows = [a2, c2, b2]; }, opts);
    assert.deepEqual(entered, { first: false, entered: 1, moved: 0 });
    // Seit R19 ohne Hoehenanimation (expandIn, test:ux-utils): die neue Zeile
    // blendet ein, ihre Nachbarn im DOM gleiten per FLIP aus der Lage ohne sie.
    assert.equal(c2.calls.length, 1, 'die neue Zeile tritt ein');
    assert.equal(c2.calls[0].keyframes[0].opacity, 0);
    assert.ok(c2.calls[0].keyframes.every((f) => !('height' in f)), 'keine Hoehe in den Keyframes');
    assert.equal(b2.calls.length, 0, 'kein zweiter Versatz aus dem Listen-FLIP obendrauf');

    // Reine Umsortierung: b vor a.
    const b3 = motionEl('b', 0); const a3 = motionEl('a', 48); const c3 = motionEl('c', 96);
    host.rows = [a2, c2, b2];
    a2.top = 0; c2.top = 48; b2.top = 96;
    const moved = redrawList(host, () => { host.rows = [b3, a3, c3]; }, opts);
    assert.deepEqual(moved, { first: false, entered: 0, moved: 3 });
    assert.deepEqual(b3.calls[0].keyframes, [{ transform: 'translate(0px, 96px)' }, { transform: 'none' }]);
    assert.equal(b3.calls[0].timing.duration, 200, '--duration-md');
  } finally { restore(); }
  await new Promise((r) => setTimeout(r, 500));
});

test('redrawList/collapseRow: unter reduzierter Bewegung laeuft nur das Neuzeichnen', async () => {
  const restore = motionEnv({ reduced: true });
  try {
    const { redrawList, collapseRow } = await import('../public/utils/list-motion.ts');
    const opts = { selector: '.row', keyAttr: 'data-key' };
    const a = motionEl('a', 0);
    const host = motionHost([a]);
    redrawList(host, () => {}, opts);
    assert.equal(a.calls.length, 0, 'kein gestaffeltes Einblenden');
    const a2 = motionEl('a', 48); const n = motionEl('n', 0);
    let ran = 0;
    redrawList(host, () => { ran += 1; host.rows = [n, a2]; }, opts);
    assert.equal(ran, 1);
    // Seit R20 blendet die neue Zeile ein (expandIn unter reduzierter Bewegung) -
    // weiter ohne Aufklappen, ohne FLIP und ohne jede Bewegung.
    assert.equal(a2.calls.length, 0, 'kein FLIP der bestehenden Zeile');
    assert.ok(n.calls.every((c) => c.keyframes.every((k) => Object.keys(k).every((key) => key === 'opacity' || key === 'offset'))),
      'weder Aufklappen noch FLIP - die neue Zeile blendet nur');
    await collapseRow(a2);
    // R19: blenden statt springen. Die Zeile geht per opacity, danach haelt
    // sie die geschlossene Form - nichts davon bewegt sich.
    assert.ok(a2.calls.length > 0, 'die Zeile verschwindet ohne Blende');
    assert.ok(!a2.calls.some(animatesLayout), 'kein Ausklappen');
    assert.ok(a2.calls.every((c) => c.keyframes.every((k) => !('transform' in k))), 'keine Bewegung unter reduzierter Bewegung');
  } finally { restore(); }
});

test('collapseOut R19: nur transform und opacity - die Nachbarn gleiten per FLIP, unter reduzierter Bewegung blenden sie', async () => {
  for (const reduced of [false, true]) {
    const restore = motionEnv({ reduced });
    try {
      const { collapseOut } = await import('../public/utils/collapse.ts');
      const neighbour = motionEl('n', 48);
      const row = motionEl('row', 0);
      row.nextElementSibling = neighbour;
      // Die gehaltene geschlossene Form nimmt der Zeile ihren Platz: der
      // Nachbar steht danach 48px hoeher.
      const animate = row.animate.bind(row);
      row.animate = (keyframes, timing) => {
        if (keyframes.some((k) => k.height === '0px')) neighbour.top = 0;
        return animate(keyframes, timing);
      };
      await collapseOut(row);
      assert.ok(!row.calls.some(animatesLayout), `${reduced}: die Zeile animiert Layout`);
      assert.ok(row.calls.some((c) => c.keyframes.at(-1).height === '0px' && c.timing.fill === 'forwards'),
        `${reduced}: die Zeile bleibt nicht zu, bis die Liste neu gezeichnet ist`);
      assert.equal(neighbour.calls.length, 1, `${reduced}: der Nachbar springt`);
      const [{ keyframes }] = neighbour.calls;
      if (reduced) {
        assert.deepEqual(keyframes.map((k) => Object.keys(k)), [['opacity'], ['opacity']], 'reduziert: blenden, nicht gleiten');
      } else {
        assert.deepEqual(keyframes, [{ transform: 'translate(0px, 48px)' }, { transform: 'none' }], 'der Nachbar gleitet nur mit transform');
      }
    } finally { restore(); }
  }
});

/* R21 (Critique 2026-10-21, D3): fiel die Zeile sofort auf null, schrumpfte ihre
 * Karte im selben Frame, waehrend die Zeilen darunter erst noch heranglitten -
 * die letzte stand bis zu 64px abgeschnitten unter der Kartenkante, und zwischen
 * Karte und naechster Gruppe lag ein leeres Band derselben Hoehe (200ms,
 * Aufgaben und Einkauf). Jetzt: geschlossene Lage messen, Nachbarn DORTHIN
 * gleiten lassen, die Karte kuerzt ihre Unterkante im selben Takt per
 * clip-path, und erst am Ende schliesst die Zeile - alles, was sich dann
 * noch bewegt, steht schon dort. Die Attrappe rechnet Layout wie der Browser:
 * solange die Zeile geschlossen ist, stehen Nachbarn 48px hoeher und die
 * Karte ist 48px kuerzer. */
test('collapseOut R21 (D3): erst gleiten, dann schliessen - die Karte geht mit, kein Clip, kein Leerband', async () => {
  const saved = { window: globalThis.window, document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame, CSS: globalThis.CSS };
  const log = [];
  let closed = 0;
  const mk = (name, { top = 0, height = 48, styles = {} } = {}) => {
    const el = {
      name, style: {}, calls: [], parentElement: null, nextElementSibling: null, isConnected: true, styles,
      contains: (n) => { for (let x = n; x; x = x.parentElement) if (x === el) return true; return false; },
      getBoundingClientRect: () => {
        const shift = closed > 0 && el.movesUp ? 48 : 0;
        const shrink = closed > 0 && el.shrinks ? 48 : 0;
        return { left: 0, top: top - shift, width: 300, height: height - shrink };
      },
      animate(keyframes, timing) {
        const anim = { keyframes, timing, playState: 'running', finished: Promise.resolve(), cancel: () => { anim.playState = 'idle'; if (anim.closes) closed -= 1; log.push(`cancel ${name}`); } };
        if (keyframes.some((k) => k.height === '0px')) { anim.closes = true; closed += 1; }
        el.calls.push(/** @type {never} */ (anim));
        log.push(`animate ${name} ${Object.keys(keyframes.at(-1)).join(',')}`);
        return anim;
      },
    };
    return el;
  };
  const link = (parent, kids) => { kids.forEach((k, i) => { k.parentElement = parent; k.nextElementSibling = kids[i + 1] ?? null; }); };
  const scroller = mk('scroller', { styles: { overflowY: 'auto' } });
  const list = mk('list', { height: 400 });
  const group = mk('group', { height: 140 });
  const group2 = mk('group2', { top: 160 });
  const carrier = mk('carrier', { top: 40, height: 96, styles: { backgroundColor: 'rgb(255, 255, 255)', borderBottomRightRadius: '16px', borderBottomLeftRadius: '16px', boxShadow: 'none' } });
  const row = mk('row', { top: 40 });
  const row2 = mk('row2', { top: 88 });
  link(scroller, [list]); link(list, [group, group2]); link(group, [carrier]); link(carrier, [row, row2]);
  row2.movesUp = true; group2.movesUp = true; carrier.shrinks = true; group.shrinks = true; list.shrinks = true;
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.document = { visibilityState: 'visible', documentElement: {}, body: {} };
  globalThis.getComputedStyle = (el) => ({ getPropertyValue: () => '', opacity: '1', overflowY: 'visible', backgroundColor: 'rgba(0, 0, 0, 0)', boxShadow: 'none', borderBottomWidth: '0px', ...(el?.styles ?? {}) });
  globalThis.requestAnimationFrame = () => { throw new Error('rAF darf fuer den Endzustand nicht noetig sein'); };
  globalThis.CSS = { supports: () => true };
  try {
    const { collapseOut } = await import('../public/utils/collapse.ts');
    await collapseOut(row, { duration: 10 });
    const glide = row2.calls.find((c) => c.keyframes.some((k) => 'transform' in k));
    assert.ok(glide, 'die Zeile darunter gleitet nicht');
    assert.deepEqual(glide.keyframes, [{ transform: 'none' }, { transform: 'translate(0px, -48px)' }], 'sie gleitet von ihrer Lage in die geschlossene - nicht von unten heran');
    const glide2 = group2.calls.find((c) => c.keyframes.some((k) => 'transform' in k));
    assert.deepEqual(glide2?.keyframes.at(-1), { transform: 'translate(0px, -48px)' }, 'die naechste Gruppe folgt mit demselben Weg - kein Leerband');
    const clip = carrier.calls.find((c) => c.keyframes.some((k) => 'clipPath' in k));
    assert.ok(clip, 'die Karte kuerzt ihre Unterkante nicht mit - die letzte Zeile wird abgeschnitten');
    assert.match(clip.keyframes[0].clipPath, /^inset\(-2px -2px 0px -2px round 0px 0px 18px 18px\)$/);
    assert.match(clip.keyframes.at(-1).clipPath, /^inset\(-2px -2px 48px -2px round 0px 0px 18px 18px\)$/, 'die Karte endet dort, wo sie geschlossen endet');
    assert.ok(!group.calls.length && !list.calls.length, 'nur was eine Flaeche malt, wird gekappt');
    // Geschlossen wird ZULETZT: die Zeile geht erst auf null, wenn alles steht.
    const closeAt = log.lastIndexOf('animate row opacity,height,paddingTop,paddingBottom,marginTop,marginBottom,borderTopWidth,borderBottomWidth');
    assert.ok(closeAt > log.indexOf('animate row2 transform'), `die Zeile schliesst vor dem Gleiten: ${log.join(' | ')}`);
    assert.equal(row.calls.at(-1).timing.fill, 'forwards', 'die Zeile bleibt zu, bis die Liste neu gezeichnet ist');
    assert.equal(row.calls.at(-1).playState, 'running');
    assert.equal(glide.playState, 'idle', 'die Bewegung ist am Ende abgenommen');
    assert.equal(row2.style.transform, '', 'kein Inline-Halt bleibt stehen');
    assert.equal(carrier.style.clipPath, '', 'keine Kappe bleibt an der Karte');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
});

test('collapseRow: klappt die Zeile aus, mit der letzten Zeile die Gruppe - und loest auch ohne finish auf', async () => {
  const restore = motionEnv();
  try {
    const { collapseRow } = await import('../public/utils/list-motion.ts');
    await collapseRow(null); // nichts zu tun

    const row = motionEl('a');
    const started = Date.now();
    await collapseRow(row); // `finished` loest in motionEl NIE auf
    assert.ok(Date.now() - started < 1000, 'der Timer loest auf, nicht das Ereignis');
    // R19: erst die Blende (opacity + transform, Compositor), dann die
    // gehaltene geschlossene Form in einem Frame.
    assert.equal(row.calls.length, 2);
    assert.deepEqual(Object.keys(row.calls[0].keyframes[1]).sort(), ['opacity', 'transform']);
    assert.equal(row.calls[1].keyframes[1].height, '0px');
    assert.equal(row.calls[1].timing.fill, 'forwards', 'bleibt zu, bis die Liste neu gezeichnet ist');
    assert.equal(row.calls[0].timing.duration, 150, '60 % von --duration-lg');

    const group = motionEl('group');
    const only = motionEl('x');
    group.querySelectorAll = () => [only];
    await collapseRow(only, { group, selector: '.row' });
    assert.equal(only.calls.length, 0);
    assert.equal(group.calls.length, 2, 'die Gruppe geht mit ihrer letzten Zeile');

    const group2 = motionEl('group2');
    const one = motionEl('y');
    group2.querySelectorAll = () => [one, motionEl('z')];
    await collapseRow(one, { group: group2, selector: '.row' });
    assert.equal(one.calls.length, 2);
    assert.equal(group2.calls.length, 0);
  } finally { restore(); }
});

/*
 * 12. DER STANDARD HAELT NUR, WENN DIE MODULE IHN AUFRUFEN. Die Helfer oben
 *     sind getestet; ob eine Seite sie benutzt, sieht man ihnen nicht an. Das
 *     misst test:motion-pages: jede Seite gezeichnet und bedient.
 */

/** Skalierungen der Stuetzpunkte: `scale(1.16)` -> 1.16. */
const scalesOf = (keyframes) => keyframes.map((k) => Number(String(k.transform).match(/^scale\(([\d.]+)\)$/)?.[1]));

test('acknowledgeCheck: eine Quittung am beruehrten Element, ein Ueberschwinger, auch beim Zuruecknehmen', async () => {
  const restore = motionEnv();
  try {
    const { acknowledgeCheck } = await import('../public/utils/tactile.ts');
    const el = motionEl('haken');
    const started = Date.now();
    await acknowledgeCheck(el, { checked: true }); // `finished` loest in motionEl NIE auf
    assert.ok(Date.now() - started < 1000, 'der Timer loest auf, nicht das Ereignis - der Aufrufer wartet darauf vor dem Neuzeichnen');
    assert.equal(el.calls.length, 1, 'genau eine Animation');
    const up = scalesOf(el.calls[0].keyframes);
    assert.equal(up.length, 3, 'Ruhe - Ausschlag - Ruhe: ein Richtungswechsel, nicht vier');
    assert.equal(up[0], 1);
    assert.equal(up[2], 1);
    assert.ok(up[1] > 1 && up[1] <= 1.2, `Abhaken schwingt einmal ueber (${up[1]})`);
    assert.equal(el.calls[0].timing.duration, 200, '--duration-md');
    assert.equal(el.calls[0].timing.fill, undefined, 'kein fill: am Ende gilt das Stylesheet');
    assert.deepEqual(el.style, {}, 'kein Inline-Stil, keine Klasse');

    const back = motionEl('zurueck');
    await acknowledgeCheck(back, { checked: false });
    const down = scalesOf(back.calls[0].keyframes);
    assert.ok(down[1] < 1 && down[1] >= 0.85, `Zuruecknehmen gibt einmal nach (${down[1]})`);
    assert.equal(back.calls[0].timing.duration, 150, '--duration-sm: der Rueckweg ist kuerzer');

    // Ein zweiter Tipp auf denselben Haken bricht die laufende Quittung ab.
    const twice = motionEl('doppelt');
    acknowledgeCheck(twice, { checked: true });
    await acknowledgeCheck(twice, { checked: false });
    assert.equal(twice.cancelled, 1);
    assert.equal(twice.calls.length, 2);

    await acknowledgeCheck(null); // nichts zu tun
  } finally { restore(); }
});

test('acknowledgeCheck: reduzierte Bewegung und verdeckter Tab bewegen nichts und halten niemanden auf', async () => {
  for (const env of [{ reduced: true }, { visibility: 'hidden' }]) {
    const restore = motionEnv(env);
    try {
      const { acknowledgeCheck } = await import('../public/utils/tactile.ts');
      const el = motionEl('haken');
      await acknowledgeCheck(el, { checked: true });
      assert.equal(el.calls.length, 0, JSON.stringify(env));
    } finally { restore(); }
  }
});

test('R18: stagger startet nicht unter der Seitenblende - und holt es danach nicht nach', async () => {
  const restore = motionEnv();
  const classes = new Set(['page-swapping']);
  globalThis.document.documentElement.classList = { contains: (c) => classes.has(c) };
  try {
    const { stagger } = await import('../public/utils/stagger.ts');
    const host = motionEl('host');
    const rows = [motionEl('a'), motionEl('b')];
    stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (rows)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host })));
    assert.equal(rows[0].calls.length, 0, 'unter der Blende setzt nichts die Zeilen auf 0');
    // Die Blende WAR das Einblenden dieses Aufbaus: ein spaeteres Neuzeichnen staffelt nicht nach.
    classes.delete('page-swapping');
    const again = [motionEl('a'), motionEl('b')];
    stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (again)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host })));
    assert.equal(again[0].calls.length, 0, 'der Merker ist verbraucht');
    // Ohne Seitenwechsel (Kaltstart, Reiter im Modul) staffelt es wie bisher.
    const fresh = [motionEl('x')];
    stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (fresh)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host: motionEl('anderer') })));
    assert.ok(staggered(fresh[0]));
  } finally { restore(); }
  await new Promise((r) => setTimeout(r, 500));
});

// --------------------------------------------------------------------------
// R18, Bewegung: DIE BLATT-GESTE WIRD ZU ENDE GEFUEHRT.
//
// Nach einem Flick loeste sich das Blatt AM ORT auf: der Tipp-Ausgang
// (`sheet-out`: 24px + Deckkraft) lief dort los, wo der Finger es liess - rund
// 150px unter der Ruhelage. Das Tempo des Fingers entschied nur Ja/Nein und
// ging dann verloren, die Abdunklung blieb waehrend des Zugs voll.
//
// Die Guards (1) und (4) oben gelten den KEYFRAMES des Tipp- und Esc-Ausgangs
// (kurzer Hub, entschieden am 05.10.) - die bleiben. Der GESTEN-Ausgang ist ein
// eigener Fall: per Web Animations API auf `translate` (setzt sich mit dem
// `transform` der Keyframes zusammen), von der Lage des Fingers aus dem Bild.
// --------------------------------------------------------------------------
function gestureSheet({ height = 500, top = 300, animate = true } = {}) {
  const handlers = {};
  const attrs = {};
  const calls = [];
  let translate = '';
  let clock = 1000;
  const panel = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ top, height }),
    setAttribute: (k, v) => { attrs[k] = v; },
    removeAttribute: (k) => { delete attrs[k]; },
    getAttribute: (k) => attrs[k] ?? null,
    style: { get translate() { return translate; }, set translate(v) { translate = v; } },
  };
  if (animate) {
    panel.animate = (keyframes, timing) => {
      const anim = { keyframes, timing, cancelled: false, finished: new Promise(() => {}), cancel() { anim.cancelled = true; } };
      calls.push(anim);
      return anim;
    };
  }
  const at = (y, dt = 16) => { clock += dt; return { timeStamp: clock, touches: [{ clientY: y }], changedTouches: [{ clientY: y }] }; };
  return {
    panel, attrs, calls,
    get translate() { return translate; },
    start: (y) => handlers.touchstart(at(y, 0)),
    move: (y, dt) => handlers.touchmove(at(y, dt)),
    end: (y, dt) => handlers.touchend(at(y, dt)),
  };
}

function dimEl() {
  const props = new Map();
  const calls = [];
  return {
    props, calls,
    style: { setProperty: (k, v) => props.set(k, String(v)), removeProperty: (k) => props.delete(k) },
    animate: (keyframes, timing) => { calls.push({ keyframes, timing }); return { finished: new Promise(() => {}), cancel() {} }; },
  };
}

test('Blatt-Geste: nach dem Flick faehrt das Blatt von der Lage des Fingers aus dem Bild - Dauer aus Reststrecke und Tempo', async () => {
  const restore = motionEnv();
  globalThis.requestAnimationFrame = (fn) => fn();
  try {
    const { wireSheetDrag, travelDuration } = await import('../public/utils/sheet-drag.ts');
    let dismissed = 0;
    const sheet = gestureSheet({ height: 500 });
    wireSheetDrag(sheet.panel, { onDismiss: () => { dismissed += 1; } });
    // 60px in 32ms, dann los: 1,875px/ms. Versatz 50px (60 minus Schwelle).
    sheet.start(600);
    sheet.move(630, 16);
    sheet.move(660, 16);
    sheet.end(660, 1);
    assert.equal(dismissed, 1);
    assert.equal(sheet.calls.length, 1, 'genau ein Flug');
    const fly = sheet.calls[0];
    assert.deepEqual(fly.keyframes, [{ translate: '0px 50px', opacity: 1 }, { translate: '0px 500px', opacity: 1 }], 'von der Lage des Fingers ueber die eigene Hoehe hinaus - ohne Aufloesen');
    assert.equal(fly.timing.fill, 'forwards', 'bleibt draussen, bis das Blatt abgebaut bzw. zurueckgesetzt ist');
    // (500 - 50) / ~1,82 px/ms waeren rund 247ms -> geklemmt auf die Dauer des Ausgangs.
    assert.equal(fly.timing.duration, 200, 'hoechstens --duration-md: der Ausgang bleibt kuerzer als die Einfahrt (300ms)');
    // Die Klemme selbst.
    assert.equal(travelDuration(450, 3, { min: 120, max: 200 }), 150, 'Weg / Tempo');
    assert.equal(travelDuration(450, 30, { min: 120, max: 200 }), 120, 'nie kuerzer als --duration-xs');
    assert.equal(travelDuration(450, 0, { min: 120, max: 200 }), 200, 'ohne Tempo (langsam ueber die Schwelle gezogen) die volle Dauer');
    assert.equal(travelDuration(450, -2, { min: 120, max: 200 }), 200, 'ein Tempo gegen die Richtung beschleunigt nichts');
  } finally { delete globalThis.requestAnimationFrame; restore(); }
});

test('Blatt-Geste: ein schneller Flick an einem kurzen Blatt ist schneller draussen', async () => {
  const restore = motionEnv();
  globalThis.requestAnimationFrame = (fn) => fn();
  try {
    const { wireSheetDrag } = await import('../public/utils/sheet-drag.ts');
    const sheet = gestureSheet({ height: 300 });
    wireSheetDrag(sheet.panel, { onDismiss: () => {} });
    sheet.start(600);
    sheet.move(660, 16);
    sheet.move(720, 16);
    sheet.end(720, 1); // ~3,6px/ms, Rest 190px -> ~52ms -> geklemmt auf 120
    assert.equal(sheet.calls[0].timing.duration, 120);
  } finally { delete globalThis.requestAnimationFrame; restore(); }
});

test('Blatt-Geste: im touchend selbst schreibt nichts am Blatt - erst der naechste Frame raeumt auf', async () => {
  // DOM-Schreiben im touchend bricht auf iOS WebKit die Umwandlung in den Klick: Knoepfe im Blatt reagierten nicht mehr.
  for (const [way, y, onDismiss] of /** @type {[string, number, () => void | boolean][]} */ ([['unter der Schwelle', 650, () => {}], ['das Blatt lehnt ab', 1000, () => false]])) {
    const restore = motionEnv();
    /** @type {(() => void)[]} */
    const frames = [];
    globalThis.requestAnimationFrame = (fn) => frames.push(/** @type {any} */ (fn));
    try {
      const { wireSheetDrag } = await import('../public/utils/sheet-drag.ts');
      const sheet = gestureSheet({ height: 500 });
      wireSheetDrag(sheet.panel, { onDismiss });
      sheet.start(600);
      sheet.move(y - 20, 200);
      sheet.move(y, 200);
      const held = sheet.translate;
      assert.match(held, /px/, `${way}: Reichweite: das Blatt haengt am Finger`);
      sheet.end(y, 400);
      assert.deepEqual([sheet.translate, sheet.calls.length, frames.length], [held, 0, 1], way);
      frames[0]();
      assert.equal(sheet.translate, '', `${way}: nach dem Frame steht es zu Hause`);
    } finally { delete (/** @type {any} */ (globalThis)).requestAnimationFrame; restore(); }
  }
});

test('Blatt-Geste: unter der Schwelle federt es mit dem Tempo des Loslassens zurueck - der Endzustand haengt an keiner Animation', async () => {
  const restore = motionEnv();
  globalThis.requestAnimationFrame = (fn) => fn();
  try {
    const { wireSheetDrag } = await import('../public/utils/sheet-drag.ts');
    let dismissed = 0;
    const sheet = gestureSheet({ height: 500 });
    wireSheetDrag(sheet.panel, { onDismiss: () => { dismissed += 1; } });
    sheet.start(600);
    sheet.move(630, 200);
    sheet.move(650, 200);
    sheet.end(650, 400); // 50px, Finger steht: kein Schliessen
    assert.equal(dismissed, 0);
    assert.equal(sheet.translate, '', 'der Versatz ist sofort weg - die Feder liegt nur darueber');
    assert.equal(sheet.calls.length, 1);
    const back = sheet.calls[0];
    assert.deepEqual(back.keyframes, [{ translate: '0px 40px' }, { translate: '0px 0px' }]);
    assert.equal(back.timing.fill, undefined, 'kein fill: am Ende gilt das Stylesheet');
    assert.equal(back.timing.duration, 250, 'ohne Tempo --duration-lg, wie die Transition davor');
    assert.equal(sheet.attrs['data-sheet-drag'], 'drag', 'solange die Feder laeuft, schweigt die CSS-Transition darunter - sonst spraenge das Blatt an ihrem Ende');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(sheet.attrs['data-sheet-drag'], undefined, 'die Marke faellt per Timer, nicht per finish');
  } finally { delete globalThis.requestAnimationFrame; restore(); }
});

test('Blatt-Geste: die Abdunklung folgt dem Zug, kehrt beim Zurueckfedern zurueck und haelt beim Schliessen', async () => {
  const restore = motionEnv();
  globalThis.requestAnimationFrame = (fn) => fn();
  try {
    const { wireSheetDrag } = await import('../public/utils/sheet-drag.ts');
    const dim = dimEl();
    const sheet = gestureSheet({ height: 400 });
    const drag = wireSheetDrag(sheet.panel, { onDismiss: () => {}, dim: () => dim, resetAfterDismiss: true });
    sheet.start(600);
    sheet.move(710, 300); // Versatz 100px von 400px
    assert.equal(dim.props.get('--sheet-pull'), '0.25', 'Anteil des Zugs an der Blatthoehe - das Stylesheet macht daraus opacity');
    sheet.move(650, 300); // zurueck auf 40px
    assert.equal(dim.props.get('--sheet-pull'), '0.1');
    sheet.end(650, 400);
    assert.equal(dim.props.has('--sheet-pull'), false, 'zurueckgefedert: volle Abdunklung');
    assert.deepEqual(dim.calls[0]?.keyframes, [{ opacity: 0.9 }, { opacity: 1 }], 'und sie kehrt mit dem Blatt zurueck, nicht in einem Sprung');

    // Schliessen: der Wert bleibt, bis das Blatt zurueckgesetzt ist - sonst
    // spraenge die Abdunklung auf voll, waehrend das Blatt hinausfaehrt.
    sheet.start(600);
    sheet.move(760, 300);
    sheet.end(760, 100);
    assert.equal(dim.props.get('--sheet-pull'), '0.375');
    const fly = sheet.calls.at(-1);
    assert.equal(fly.timing.fill, 'forwards');
    drag.reset();
    assert.equal(dim.props.has('--sheet-pull'), false);
    assert.equal(fly.cancelled, true, 'das Mehr-Blatt bleibt im DOM: der Flug darf es beim naechsten Oeffnen nicht draussen halten');
  } finally { delete globalThis.requestAnimationFrame; restore(); }
});

test('Blatt-Geste: ohne animate oder unter reduzierter Bewegung bleibt es beim Ausgang des Stylesheets', async () => {
  for (const [name, env, opts] of [['reduzierte Bewegung', { reduced: true }, {}], ['kein animate', {}, { animate: false }]]) {
    const restore = motionEnv(/** @type {Parameters<typeof motionEnv>[0]} */ (/** @type {unknown} */ (env)));
    globalThis.requestAnimationFrame = (fn) => fn();
    try {
      const { wireSheetDrag } = await import('../public/utils/sheet-drag.ts');
      let dismissed = 0;
      const sheet = gestureSheet(/** @type {Parameters<typeof gestureSheet>[0]} */ (/** @type {unknown} */ (opts)));
      wireSheetDrag(sheet.panel, { onDismiss: () => { dismissed += 1; } });
      sheet.start(600); sheet.move(700, 16); sheet.end(700, 1);
      assert.equal(dismissed, 1, name);
      assert.equal(sheet.calls.length, 0, `${name}: kein Flug`);
      sheet.start(600); sheet.move(640, 300); sheet.end(640, 400);
      assert.equal(sheet.calls.length, 0, `${name}: keine Feder`);
      assert.equal(sheet.attrs['data-sheet-drag'], undefined, `${name}: die Transition des Stylesheets federt`);
    } finally { delete globalThis.requestAnimationFrame; restore(); }
  }
});

test('R18: der Theme-Wechsel blendet ueber die Wurzel - nur der gewaehlte, nicht der Nachtwechsel der Wand', async () => {
  const { swapTheme } = await import('../public/utils/view-transition.ts');
  // Mit API: der Tausch laeuft im Callback, die Klasse steht fuer die Dauer.
  const env = stubDocument();
  const classes = new Set();
  env.doc.documentElement = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } };
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    let ran = 0;
    const done = swapTheme(() => { ran += 1; assert.equal(classes.has('theme-swapping'), true); });
    assert.equal(ran, 0, 'erst das alte Bild, dann der Tausch');
    await Promise.resolve(); await Promise.resolve();
    assert.equal(ran, 1);
    assert.equal(classes.has('page-swapping'), false, 'kein Seitenwechsel: die Chrome-Namen bleiben aus');
    env.finish();
    await done;
    assert.equal(classes.has('theme-swapping'), false);
  } finally { delete globalThis.document; delete globalThis.matchMedia; }
  // Ohne API oder verdeckt: direkt und synchron. (Reduzierte Bewegung blendet
  // seit 2026-10-16 mit - siehe den Test "reduzierte Bewegung: der Seitenwechsel blendet".)
  for (const [name, e, reduce] of [['ohne API', stubDocument({ api: false }), false], ['verdeckt', stubDocument({ visibility: 'hidden' }), false]]) {
    globalThis.document = e.doc;
    globalThis.matchMedia = () => ({ matches: reduce });
    try {
      let ran = 0;
      swapTheme(() => { ran += 1; });
      assert.equal(ran, 1, `${name}: synchron`);
      assert.deepEqual(e.log, [], `${name}: keine Transition`);
    } finally { delete globalThis.document; delete globalThis.matchMedia; }
  }
  // Ein werfender Tausch (localStorage im Privatmodus) kommt beim Aufrufer an.
  globalThis.document = stubDocument({ api: false }).doc;
  globalThis.matchMedia = () => ({ matches: false });
  try { assert.throws(() => swapTheme(() => { throw new Error('quota'); }), /quota/); } finally { delete globalThis.document; delete globalThis.matchMedia; }
});

/* 12. GERICHTETER WECHSEL EINER REGION (R19, Critique 2026-10-16): der
 *     Kalender-Ansichtswechsel war eine reine Blende ohne raeumliche
 *     Fortfuehrung, der Drill-down (Einstellungen, Gesundheit) zeigte nur den
 *     neuen Inhalt. swapRegion (utils/content-swap.ts) nimmt das alte Bild per
 *     View Transition auf und gibt die Richtung als Typ an layout.css. */
function regionEnv({ api = true, types = true, modal = false } = {}) {
  const log = [];
  const classes = new Set();
  const listeners = [];
  let resolveFinished;
  const host = motionEl('region');
  host.isConnected = true;
  host.closest = () => null;
  const doc = {
    visibilityState: 'visible',
    documentElement: {
      dir: '',
      // add/remove: die Marke geht seit Review #2049 (Runde 2) ueber
      // holdPageSwapping() in utils/view-transition.ts, wie bei swapPage.
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    },
    querySelector: (sel) => (modal && sel === ':modal' ? { tagName: 'DIALOG' } : null),
    addEventListener: (type, fn, opts) => listeners.push({ type, fn, capture: Boolean(opts?.capture) }),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    startViewTransition: api ? (arg) => {
      log.push(`start name=${host.style.viewTransitionName} chrome=${classes.has('page-swapping')} types=${arg.types.join(',')}`);
      const updateCallbackDone = Promise.resolve().then(arg.update);
      return {
        updateCallbackDone,
        ready: updateCallbackDone,
        finished: new Promise((r) => { resolveFinished = r; }),
        skipTransition: () => { log.push('skip'); resolveFinished(); },
      };
    } : undefined,
  };
  const saved = { document: globalThis.document, CSS: globalThis.CSS, window: globalThis.window };
  globalThis.document = doc;
  globalThis.CSS = { supports: (q) => types && /active-view-transition-type/.test(q) };
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  return {
    host, log, classes, listeners,
    finish: () => resolveFinished(),
    restore: () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } },
  };
}

test('swapRegion: altes Bild per View Transition, Richtung als Typ, Name nur fuer die Dauer', async () => {
  const env = regionEnv();
  try {
    const { swapRegion, regionSwapType } = await import('../public/utils/content-swap.ts');
    assert.deepEqual([1, -1, 0, 3, -2].map(regionSwapType), ['region-forward', 'region-back', 'region-fade', 'region-forward', 'region-back']);
    let ran = 0;
    const { transition, finished } = await swapRegion(env.host, () => { ran += 1; env.log.push('update'); }, { direction: 1 });
    assert.equal(transition, true);
    assert.equal(ran, 1, 'der Tausch laeuft genau einmal');
    assert.deepEqual(env.log, ['start name=region-swap chrome=true types=region-forward', 'update'],
      'Name und stehendes Chrome VOR dem alten Bild, der Tausch im Callback');
    assert.equal(env.host.calls.length, 0, 'keine zweite Blende per WAAPI obendrauf');
    // Ein Tipp waehrend des Wechsels beendet ihn.
    env.listeners.find((l) => l.type === 'pointerdown' && l.capture)?.fn();
    await finished;
    assert.ok(env.log.includes('skip'), 'der erste Tipp bricht den Wechsel ab');
    assert.equal(env.host.style.viewTransitionName, '', 'danach ist der Name frei');
    assert.equal(env.classes.has('page-swapping'), false, 'und das Glas der Kapsel blurrt wieder');
    assert.equal(env.listeners.length, 0, 'kein Zuhoerer bleibt haengen');
  } finally {
    env.restore();
  }
});

// Critique R21 (a5, Einstellungs-Drill): der erste Frame zeigte schon den Kopf
// "< Einstellungen" (die Wurzel zeigt im Regionswechsel nur ihr neues Bild)
// und die Uebersicht auf zwei Zeilen gekappt - die Gruppe schnitt das alte
// Bild auf die 124px des Blatt-Geruests. Jetzt wartet der Callback auf die
// neue Ebene (D1), und ein Kopf blendet auf Wunsch an Ort und Stelle.
test('swapRegion D1: das neue Bild wartet auf die Ebene, der Kopf blendet an Ort und Stelle', async () => {
  const env = regionEnv();
  try {
    const { swapRegion } = await import('../public/utils/content-swap.ts');
    const head = { style: {}, isConnected: true };
    let named = null;
    const t0 = Date.now();
    const { finished } = await swapRegion(env.host, () => {
      named = head.style.viewTransitionName;
      return new Promise((r) => setTimeout(r, 40));
    }, { direction: 1, fade: head });
    assert.ok(Date.now() - t0 >= 35, `das neue Bild wartete nicht auf die Ebene (${Date.now() - t0} ms)`);
    assert.equal(named, 'page-toolbar', 'der Kopf blendet nicht - im ersten Frame stuende schon der neue');
    env.finish();
    await finished;
    assert.equal(head.style.viewTransitionName, '', 'danach ist der Kopfname frei');

    // Ein Laden, das haengt, haelt das alte Bild hoechstens die Frist.
    const t1 = Date.now();
    const slow = await swapRegion(env.host, () => new Promise(() => {}), { direction: -1 });
    assert.ok(Date.now() - t1 < 400, 'ein haengendes Blatt hielt das alte Bild ueber die Frist');
    env.finish();
    await slow.finished;
  } finally {
    env.restore();
  }
});

/* Review #2049, Runde 2: swapRegion und swapPage teilen `html.page-swapping`.
 * Tippt jemand waehrend eines Regionswechsels (Einstellungen, Kalender) in
 * die Navigation, bricht der pointerdown den Regionswechsel ab, und der click
 * startet swapPage - das dieselbe Klasse setzt. Das spaete `finally` des
 * Regionswechsels nahm sie dem laufenden Seitenwechsel wieder weg:
 * Navigation, Seitenleiste und FAB verloren mitten im Wechsel ihre Namen.
 * Die Marke gehoert jetzt allen Haltern zugleich und faellt mit dem letzten. */
test('swapRegion und swapPage: wer zuerst endet, nimmt dem anderen die Chrome-Namen nicht', async () => {
  for (const order of [['region', 'page'], ['page', 'region']]) {
    const env = regionEnv();
    const classes = env.classes;
    const finishers = {};
    globalThis.document.startViewTransition = (arg) => {
      const update = typeof arg === 'function' ? arg : arg.update;
      const updateCallbackDone = Promise.resolve().then(update);
      let resolve;
      const finished = new Promise((r) => { resolve = r; });
      finishers[typeof arg === 'function' ? 'page' : 'region'] = resolve;
      return { updateCallbackDone, ready: updateCallbackDone, finished, skipTransition: () => resolve() };
    };
    try {
      const { swapRegion } = await import('../public/utils/content-swap.ts');
      const { swapPage } = await import('../public/utils/view-transition.ts');
      const content = { querySelector: () => null };
      const started = {};
      for (const which of order) {
        started[which] = which === 'region'
          ? await swapRegion(env.host, () => {}, { direction: 1 })
          : await swapPage(() => {}, { content, from: '/settings', animate: true });
        assert.equal(started[which].transition, true, `${which} laeuft als View Transition`);
      }
      assert.equal(classes.has('page-swapping'), true);
      finishers[order[0]]();
      await started[order[0]].finished;
      assert.equal(classes.has('page-swapping'), true,
        `${order.join(' -> ')}: das Ende von ${order[0]} nimmt dem laufenden ${order[1]} die Chrome-Namen`);
      finishers[order[1]]();
      await started[order[1]].finished;
      assert.equal(classes.has('page-swapping'), false, `${order.join(' -> ')}: nach dem letzten Wechsel bleibt die Marke stehen`);
    } finally {
      env.restore();
    }
  }
});

test('swapRegion: ohne Typen-Unterstuetzung oder API faellt es auf swapContent zurueck', async () => {
  for (const opts of [{ types: false }, { api: false }]) {
    const env = regionEnv(opts);
    try {
      const { swapRegion } = await import('../public/utils/content-swap.ts');
      let ran = 0;
      const { transition } = await swapRegion(env.host, () => { ran += 1; }, { direction: -1 });
      assert.equal(transition, false, JSON.stringify(opts));
      assert.equal(ran, 1, 'der Inhalt steht trotzdem');
      assert.equal(env.host.calls.length, 1, 'die 8px-Einblende in Schrittrichtung');
      assert.equal(env.host.style.viewTransitionName ?? '', '', 'kein Name ohne Transition');
    } finally {
      env.restore();
    }
  }
});

/* Der Kalender startet den Wechsel erst, wenn die Daten der neuen Ansicht da
 * sind. Wer in der Zeit schon "Neuer Termin" tippt, hat den Dialog offen, wenn
 * die Transition beginnt - sie liefe hinter ihm, und solange sie laeuft, trifft
 * Chromium nur <html>: der erste Tipp im Dialog (Speichern) verpuffte. Gesehen
 * im document-guards-Handlauf R19 ("neue Serie bleibt sichtbar", beide
 * Varianten), nachgestellt mit Playwright: Speichern 3 von 3 Mal geschluckt. */
test('swapRegion: hinter einem offenen Dialog kein Wechsel per View Transition', async () => {
  const env = regionEnv({ modal: true });
  try {
    const { swapRegion } = await import('../public/utils/content-swap.ts');
    let ran = 0;
    const { transition } = await swapRegion(env.host, () => { ran += 1; }, { direction: 1 });
    assert.equal(transition, false, 'ein Dialog liegt ueber der Region - keine Transition, die seine Tipps schluckt');
    assert.equal(env.log.filter((l) => l.startsWith('start')).length, 0, 'startViewTransition wird nicht gerufen');
    assert.equal(ran, 1, 'der Inhalt steht trotzdem');
    assert.equal(env.host.calls.length, 1, 'die Region tauscht per swapContent (sperrt keine Eingabe)');
    assert.equal(env.classes.has('page-swapping'), false, 'kein stehendes Chrome ohne Wechsel');
    assert.equal(env.listeners.length, 0, 'kein Tipp-Zuhoerer');
  } finally {
    env.restore();
  }
});

test('easingToken reicht eine linear()-Kurve unveraendert durch', async () => {
  const restore = motionEnv();
  const value = 'linear(0, 0.4 13.75%, 0.91 40.25%, 1)';
  const prev = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => (name === '--ease-sheet' ? ` ${value} ` : '') });
  try {
    const { easingToken } = await import('../public/utils/motion-tokens.ts');
    assert.equal(easingToken('--ease-sheet', 'ease-out'), value);
  } finally { globalThis.getComputedStyle = prev; restore(); }
});

// R24 S12 (Critique G0-Shell-P3-7): die Seitenleiste klappte per 400 ms
// `width` + `margin-left` - der ganze Inhalt wurde in jedem Frame neu ausgelegt
// (gemessen 17 Breiten je Umschalten). Jetzt EIN Layout und eine View
// Transition: Namen nur waehrend des Wechsels, Bilder nicht gestaucht, Dauer
// und Kurve aus Tokens, reduzierte Bewegung ohne Transition.
test('R24 S12: die Seitenleiste klappt in einem Layout, die Kanten gleiten per View Transition', async () => {
  const { glideSidebar } = await import('../public/utils/sidebar-glide.ts');
  const classes = new Set();
  const log = [];
  const doc = (reduce) => ({
    documentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } },
    defaultView: { matchMedia: () => ({ matches: reduce }) },
    visibilityState: 'visible',
    querySelector: () => ({ getClientRects: () => [1] }),
    startViewTransition: (update) => { log.push(`vt:${classes.has('sidebar-gliding')}`); update(); return { ready: Promise.resolve(), finished: Promise.resolve() }; },
  });
  await glideSidebar(() => log.push('apply'), { doc: doc(false) });
  assert.deepEqual(log, ['vt:true', 'apply'], 'die Namen stehen, bevor das alte Bild genommen wird');
  assert.equal(classes.has('sidebar-gliding'), false, 'und gehen danach');
  log.length = 0;
  await glideSidebar(() => log.push('apply'), { doc: doc(true) });
  assert.deepEqual(log, ['apply'], 'reduzierte Bewegung: der Wechsel steht');
});
