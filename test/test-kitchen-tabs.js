/**
 * Tests: Kitchen-Tabs Utility (pure functions)
 * Läuft mit: node --loader ./test-browser-loader.mjs test-kitchen-tabs.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { KITCHEN_ROUTES, KITCHEN_STORAGE_KEY, getLastKitchenRoute, isKitchenRoute } = await (async () => {
  global.window = { yuvomi: null };
  global.document = {
    createElement: () => ({
      className: '', dataset: {}, style: {},
      setAttribute() {}, appendChild() {},
      classList: { add() {}, toggle() {} },
      insertAdjacentElement() {},
      addEventListener() {},
    }),
  };
  const storage = {
    _d: {},
    getItem(k) { return this._d[k] ?? null; },
    setItem(k, v) { this._d[k] = v; },
  };
  global.sessionStorage = storage;
  global.t = (k) => k;
  return import('../public/utils/kitchen-tabs.js');
})();

test('KITCHEN_ROUTES enthält alle vier Sub-Routen in Kreislauf-Reihenfolge', () => {
  // planen → kochen → einkaufen → lagern (#596)
  assert.deepEqual(KITCHEN_ROUTES, ['/meals', '/recipes', '/shopping', '/pantry']);
});

test('KITCHEN_ROUTES ist eingefroren (kanonische Kitchen-Routen)', () => {
  assert.equal(Object.isFrozen(KITCHEN_ROUTES), true);
});

test('KITCHEN_STORAGE_KEY ist korrekt', () => {
  assert.equal(KITCHEN_STORAGE_KEY, 'yuvomi-kitchen-tab');
});

test('getLastKitchenRoute: Standardwert /meals wenn kein Storage-Eintrag', () => {
  global.sessionStorage._d = {};
  assert.equal(getLastKitchenRoute(), '/meals');
});

test('getLastKitchenRoute: gibt gespeicherte Route zurück', () => {
  global.sessionStorage._d = { 'yuvomi-kitchen-tab': '/recipes' };
  assert.equal(getLastKitchenRoute(), '/recipes');
});

test('getLastKitchenRoute: ignoriert ungültige gespeicherte Route', () => {
  global.sessionStorage._d = { 'yuvomi-kitchen-tab': '/admin' };
  assert.equal(getLastKitchenRoute(), '/meals');
});

test('isKitchenRoute: erkennt Kitchen-Routen', () => {
  assert.equal(isKitchenRoute('/meals'), true);
  assert.equal(isKitchenRoute('/recipes'), true);
  assert.equal(isKitchenRoute('/shopping'), true);
  assert.equal(isKitchenRoute('/pantry'), true);
});

test('isKitchenRoute: lehnt Nicht-Kitchen-Routen ab', () => {
  assert.equal(isKitchenRoute('/tasks'), false);
  assert.equal(isKitchenRoute('/'), false);
  assert.equal(isKitchenRoute('/calendar'), false);
  assert.equal(isKitchenRoute(''), false);
});

// --------------------------------------------------------
// Der geteilte Auswahl-Indikator (utils/segment-indicator.js, Re-Critique
// 2026-09-27, A1 P2-2): EINE Auswahl-Bewegung fuer jede Segment-Leiste, aus
// kitchen-tabs.js herausgeloest.
// --------------------------------------------------------
import { readFileSync } from 'node:fs';
import { pageSource } from './page-files.js';

const readSrc = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const seg = await import('../public/utils/segment-indicator.js');

/** Eine Leiste aus Attrappen: Eintraege mit fester Lage, eine Kapsel mit animate(). */
function fakeBar(items) {
  const animations = [];
  const attrs = (el) => {
    el._attrs = {};
    el.setAttribute = (k, v) => { el._attrs[k] = String(v); };
    el.removeAttribute = (k) => { delete el._attrs[k]; };
    el.hasAttribute = (k) => k in el._attrs;
    return el;
  };
  const children = items.map((it) => attrs({
    ...it,
    hidden: false,
    classList: new Set(it.active ? ['sub-tab', 'sub-tab--active'] : ['sub-tab']),
    matches(sel) { return sel.split(',').some((s) => s.trim() === '.sub-tab--active' && this.classList.has('sub-tab--active')); },
  }));
  const bar = {
    children,
    classList: { add() {}, remove() {} },
    querySelector: () => null,
    querySelectorAll: () => children,
    prepend(el) { this.indicator = el; },
    parentElement: null,
  };
  global.document.createElement = () => attrs({
    className: '',
    style: {},
    animate(frames, opts) { const a = { frames, opts, playState: 'running', cancel() { this.playState = 'idle'; } }; animations.push(a); return a; },
  });
  const handle = seg.attachSegmentIndicator(bar, { itemSelector: '.sub-tab' });
  const activate = (i) => children.forEach((c, k) => {
    if (k === i) c.classList.add('sub-tab--active'); else c.classList.delete('sub-tab--active');
  });
  return { bar, children, handle, animations, activate };
}

test('Indikator: steht beim Anhaengen unter dem aktiven Eintrag, ohne zu gleiten; der Eintrag gibt seine Flaeche ab', () => {
  const { handle, children, animations } = fakeBar([
    { offsetLeft: 10, offsetTop: 4, offsetWidth: 90, offsetHeight: 40, active: true },
    { offsetLeft: 104, offsetTop: 4, offsetWidth: 90, offsetHeight: 40 },
  ]);
  assert.equal(handle.indicator.style.transform, 'translate(10px, 4px)');
  assert.equal(handle.indicator.style.width, '90px');
  assert.equal(animations.length, 0, 'eine frische Leiste steht sofort');
  assert.ok(children[0].hasAttribute('data-seg-active'), 'der aktive Eintrag traegt die Marke, die ihm die Flaeche nimmt (sub-tabs.css)');
  assert.equal(handle.indicator.className, 'seg-indicator');
  assert.equal(handle.indicator._attrs['aria-hidden'], 'true');
});

test('Indikator: gleitet per transform mit --duration-lg/--ease-out; auch ein Breitenwechsel nur per transform', () => {
  const same = fakeBar([
    { offsetLeft: 10, offsetTop: 4, offsetWidth: 90, offsetHeight: 40, active: true },
    { offsetLeft: 104, offsetTop: 4, offsetWidth: 90, offsetHeight: 40 },
  ]);
  same.activate(1);
  same.handle.place({ glide: true });
  assert.equal(same.animations.length, 1);
  assert.deepEqual(same.animations[0].frames, [{ transform: 'translate(10px, 4px)' }, { transform: 'translate(104px, 4px)' }],
    'gleich breite Segmente gleiten rein per transform - kein width/height');
  assert.equal(same.animations[0].opts.duration, 250, 'Rueckfall = --duration-lg');
  assert.ok(same.children[1].hasAttribute('data-seg-active') && !same.children[0].hasAttribute('data-seg-active'));

  const wide = fakeBar([
    { offsetLeft: 10, offsetTop: 4, offsetWidth: 90, offsetHeight: 40, active: true },
    { offsetLeft: 104, offsetTop: 4, offsetWidth: 130, offsetHeight: 40 },
  ]);
  wide.activate(1);
  wide.handle.place({ glide: true });
  assert.deepEqual(wide.animations[0].frames.map((f) => Object.keys(f)), [['transform'], ['transform']],
    'die Breite laeuft als scale() im transform, nicht als width auf dem Hauptthread');
  assert.equal(wide.animations[0].frames[0].transform, 'translate(10px, 4px) scale(0.6923, 1)');
  assert.equal(wide.handle.indicator.style.width, '130px', 'die Kapsel steht sofort in der Zielbreite');
});

// Critique R21 (D11): die Kuechen-Kapsel war mobil ein 58x48-Fast-Kreis mit
// rund 3px Luft ums Wort - sie trug die Masse der Trefferflaeche. Eine Leiste
// gibt ihr jetzt per CSS eine eigene Form: `--seg-pill-outset` (waagerecht ueber
// den Eintrag hinaus) und `--seg-pill-block` (eigene Hoehe, mittig).
test('Indikator D11: eine Leiste gibt der Kapsel ihre eigene Form - breiter als der Eintrag, niedriger als das Ziel', () => {
  const prev = global.getComputedStyle;
  const shape = { '--seg-pill-outset': ' 4px', '--seg-pill-block': ' 40px' };
  global.getComputedStyle = (el) => ({
    borderRadius: '9999px',
    getPropertyValue: (name) => (el?.querySelectorAll ? shape[name] ?? '' : ''),
  });
  try {
    const { handle, activate, animations } = fakeBar([
      { offsetLeft: 16, offsetTop: 4, offsetWidth: 58, offsetHeight: 48, active: true },
      { offsetLeft: 74, offsetTop: 4, offsetWidth: 71, offsetHeight: 48 },
    ]);
    assert.equal(handle.indicator.style.transform, 'translate(12px, 8px)', 'die Kapsel steht nicht 4px ueber dem Eintrag und mittig im Ziel');
    assert.equal(handle.indicator.style.width, '66px');
    assert.equal(handle.indicator.style.height, '40px', 'die Kapsel traegt die Hoehe der Trefferflaeche statt ihrer eigenen');
    activate(1);
    handle.place({ glide: true });
    assert.deepEqual(animations.at(-1).frames.map((f) => f.transform), ['translate(12px, 8px) scale(0.8354, 1)', 'translate(70px, 8px) scale(1, 1)'],
      'die geformte Kapsel gleitet wie jede andere nur per transform');
    // Ohne die Eigenschaften misst sie den Eintrag wie bisher.
    shape['--seg-pill-outset'] = '';
    shape['--seg-pill-block'] = '';
    const plain = fakeBar([{ offsetLeft: 16, offsetTop: 4, offsetWidth: 58, offsetHeight: 48, active: true }]);
    assert.equal(plain.handle.indicator.style.transform, 'translate(16px, 4px)');
    assert.equal(plain.handle.indicator.style.height, '48px');
  } finally {
    global.getComputedStyle = prev;
  }
});

test('Kueche mobil D11: Kapsel 36-40px hoch, 12px Luft ums Wort, der Zaehler mit Abstand (Critique R21)', async () => {
  const { eachRule } = await import('./css-rules.js');
  const tokens = readSrc('../public/styles/tokens.css');
  const tok = (name) => Number(tokens.match(new RegExp(`--${name}:\\s*([\\d.]+)px`))?.[1]);
  const px = (value) => tok(String(value ?? '').match(/^var\(--([\w-]+)\)$/)?.[1]);
  const narrow = [...eachRule(readSrc('../public/styles/kitchen-tabs.css'))].filter((r) => r.at.some((a) => /\(max-width:\s*639px\)/.test(a)));
  const decl = (sel, prop) => narrow.filter((r) => r.selector.trim() === sel).map((r) => r.body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`))?.[1]?.trim()).filter(Boolean).at(-1);
  const block = px(decl('.kitchen-tabs-bar', '--seg-pill-block'));
  assert.ok(block >= 36 && block <= 40, `die aktive Kapsel ist ${block}px hoch - D11 verlangt 36-40`);
  const air = px(decl('.kitchen-tabs-bar .sub-tab', 'padding-inline')) + px(decl('.kitchen-tabs-bar', '--seg-pill-outset'));
  assert.equal(air, 12, `${air}px Luft ums Wort in der aktiven Kapsel - D11 verlangt 12`);
  assert.ok(px(decl('.kitchen-tabs-bar .sub-tab', 'gap')) >= 4, 'der Zaehler klebt am Wort ("Vorrat11")');
  assert.ok(px(decl('.kitchen-tabs-bar .sub-tab__badge', 'padding-inline')) >= 4, 'der Zaehler hat keine Luft in seiner Marke');
});

test('Indikator: reduzierte Bewegung springt', () => {
  global.matchMedia = (q) => ({ matches: /reduced-motion/.test(q) });
  try {
    const bar = fakeBar([
      { offsetLeft: 0, offsetTop: 0, offsetWidth: 80, offsetHeight: 40, active: true },
      { offsetLeft: 90, offsetTop: 0, offsetWidth: 80, offsetHeight: 40 },
    ]);
    bar.activate(1);
    bar.handle.place({ glide: true });
    assert.equal(bar.animations.length, 0);
    assert.equal(bar.handle.indicator.style.transform, 'translate(90px, 0px)');
  } finally {
    delete global.matchMedia;
  }
});

test('Indikator: eine ersetzte Leiste haengt ihre Observer selbst ab - Neurendern haeuft keine an', () => {
  // Codex an #1483: Schichtplan, Gesundheit und Verlauf bauen ihre Leiste bei
  // jedem Wechsel neu und verwerfen den Handle. Der ResizeObserver beobachtet
  // auch den STABILEN Elternknoten - jede ersetzte Leiste blieb damit
  // lebendig, hielt ihren abgehaengten Baum und rechnete bei jedem Resize
  // weiter. Gezaehlt werden die lebenden Observer nach N Neuaufbauten.
  const live = new Set();
  global.ResizeObserver = class {
    constructor(cb) { this.cb = cb; live.add(this); }
    observe() {}
    disconnect() { live.delete(this); }
  };
  const createElement = global.document.createElement;
  global.document.createElement = () => ({
    className: '', style: {}, hidden: false,
    setAttribute() {}, removeAttribute() {}, remove() { this.removed = true; },
  });
  try {
    const parent = {};
    const mkBar = () => {
      const item = {
        hidden: false, offsetLeft: 10, offsetTop: 4, offsetWidth: 90, offsetHeight: 40,
        matches: (sel) => sel.includes('.sub-tab--active'),
        setAttribute() {}, removeAttribute() {},
      };
      const children = [item];
      return {
        isConnected: true, parentElement: parent, children,
        classList: { add() {}, remove() {} },
        querySelector: () => null,
        querySelectorAll: () => children,
        prepend(el) { this.indicator = el; },
      };
    };
    const RENDERS = 6;
    let bar = null;
    let handle = null;
    const replaced = [];
    for (let i = 0; i < RENDERS; i++) {
      if (bar) { bar.isConnected = false; replaced.push(handle); }
      bar = mkBar();
      handle = seg.attachSegmentIndicator(bar, { itemSelector: '.sub-tab' });
      // Ein Resize des Elternteils: jeder noch lebende Observer meldet sich.
      for (const ro of [...live]) ro.cb([]);
    }
    assert.equal(live.size, 1, `nach ${RENDERS} Neuaufbauten lebt nur der Observer der aktuellen Leiste, waren ${live.size}`);
    assert.ok(replaced.every((h) => h.indicator.removed), 'die Kapsel einer ersetzten Leiste geht mit');
    assert.equal(handle.indicator.style.transform, 'translate(10px, 4px)', 'die aktuelle Leiste steht weiter');
    assert.ok(!handle.indicator.removed);
  } finally {
    delete global.ResizeObserver;
    global.document.createElement = createElement;
  }
});

test('Indikator: eine fehlende Leiste ist ein No-op wie bei wireTablist/wireScrollFade - der Aufrufer bleibt heil', () => {
  // Seiten verdrahten ihre Leiste nach dem Rendern in einer Reihe
  // (wireTablist -> attachSegmentIndicator -> wireScrollFade). Die beiden
  // Nachbarn schlucken ein null; warf der Indikator, riss er alles hinter sich
  // mit (Haushaltshilfe: Riegel, Scroll-Fade, Inhalt).
  const handle = seg.attachSegmentIndicator(null, { key: 'probe' });
  assert.equal(typeof handle.place, 'function');
  assert.equal(typeof handle.destroy, 'function');
  assert.doesNotThrow(() => { handle.place({ glide: true }); handle.destroy(); });
});

test('Indikator: keine Regel stellt eine Segment-/Tab-Leiste auf position: static - sonst misst die Kapsel gegen den Kopf und steht in gescrollten Leisten daneben', async () => {
  // Der Bezugsrahmen der Kapsel ist der von `offsetLeft` der Eintraege: die
  // Leiste selbst, solange sie positioniert ist. `:where(.has-seg-indicator)`
  // traegt Spezifitaet 0 - jede Regel, die eine Leiste auf `static` setzt,
  // schlaegt es, offsetParent wird der Kopf, und in einer gescrollten Leiste
  // (Gesundheit mobil auf "Fasten") steht die Kapsel um scrollLeft daneben.
  const { eachRule } = await import('./css-rules.js');
  const { readdirSync } = await import('node:fs');
  const BAR = /^(?:sub-tabs-bar|segmented|group-toggle|documents-view-toggle|kitchen-tabs-bar|has-seg-indicator|[\w-]+-tabs|[\w-]+-toggle|[\w-]+__views|[\w-]+__ranges|[\w-]*-?mode-?switch|[\w-]+modeswitch)$/;
  const dir = new URL('../public/styles/', import.meta.url);
  const hits = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.css'))) {
    for (const r of eachRule(readSrc(`../public/styles/${f}`))) {
      if (!/(?:^|;)\s*position\s*:\s*static\b/.test(r.body)) continue;
      for (const sel of r.selector.split(',')) {
        const subject = sel.trim().split(/\s*[>+~]\s*|\s+/).pop().replace(/::?[\w-]+(\([^)]*\))?/g, '');
        const classes = [...subject.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
        if (classes.some((c) => BAR.test(c))) hits.push(`${f}: ${sel.trim()}`);
      }
    }
  }
  assert.deepEqual(hits, [], 'eine Leiste im Kopf gibt sticky ab, aber nicht den Bezugsrahmen: position: relative statt static');
});

test('Indikator: glideKeyframes animiert NUR transform - ein Groessenwechsel ist ein scale() am Start (Critique 2026-10-16, A5)', async () => {
  // Breite/Hoehe als Keyframes liefen auf dem Hauptthread: im Kalender
  // blockierte der Wochenaufbau ihn 350ms, die Kapsel sprang statt zu gleiten.
  const a = { x: 0, y: 0, w: 50, h: 30 };
  assert.deepEqual(seg.glideKeyframes(a, { ...a, x: 60 }), [
    { transform: 'translate(0px, 0px)' }, { transform: 'translate(60px, 0px)' },
  ], 'gleich gross: reines translate');
  const grown = seg.glideKeyframes(a, { x: 60, y: 0, w: 100, h: 40 });
  assert.deepEqual(grown.map(Object.keys), [['transform'], ['transform']], 'keine width-/height-Keyframes');
  assert.equal(grown[0].transform, 'translate(0px, 0px) scale(0.5, 0.75)', 'Start in der alten Groesse, gemessen an der Zielgroesse');
  assert.equal(grown[1].transform, 'translate(60px, 0px) scale(1, 1)');
  const { eachRule } = await import('./css-rules.js');
  const base = [...eachRule(readSrc('../public/styles/sub-tabs.css'))].find((r) => r.selector === '.seg-indicator' && !r.at.length);
  assert.match(base?.body ?? '', /transform-origin:\s*0 0/, 'scale() setzt an der Ecke an, an der translate() misst');
});

test('Indikator: afterGlideStart loest nach einem Frame auf - und ohne Frames ueber den Timer', async () => {
  const realRaf = globalThis.requestAnimationFrame;
  try {
    let rafs = 0;
    globalThis.requestAnimationFrame = (cb) => { rafs += 1; setTimeout(cb, 1); return 1; };
    await seg.afterGlideStart();
    assert.equal(rafs, 1);
    globalThis.requestAnimationFrame = () => 1; // verdeckter Tab: rAF feuert nie
    const t0 = Date.now();
    await seg.afterGlideStart();
    assert.ok(Date.now() - t0 < 500, 'der Aufbau haengt nie an einem Frame');
  } finally {
    if (realRaf) globalThis.requestAnimationFrame = realRaf; else delete globalThis.requestAnimationFrame;
  }
});

test('Indikator: beobachtet die Leiste als BORDER-Box - sonst steht die Kuechen-Kapsel nach dem Einklappen der Seitenleiste daneben (A1 P2-1)', () => {
  // Gemessen 2026-09-27: nach dem Einklappen Kapsel x=417, Tab x=437. Die
  // Leiste wuchs um ihr Polster (`--page-inline-pad` zentriert die Spalte),
  // ihre Content-Box blieb 1280px, und der ResizeObserver meldete nichts.
  const src = readSrc('../public/utils/segment-indicator.js');
  assert.match(src, /\.observe\(bar,\s*\{\s*box:\s*'border-box'\s*\}\)/);
});

test('Kueche: nutzt den geteilten Indikator und baut keinen eigenen mehr', () => {
  const src = readSrc('../public/utils/kitchen-tabs.js');
  assert.match(src, /attachSegmentIndicator\(_bar/);
  assert.doesNotMatch(src, /\.animate\(|new ResizeObserver|kitchen-tabs-bar__indicator/,
    'Gleiten und Nachziehen stehen im Helfer, nicht in der Kueche');
  const css = readSrc('../public/styles/kitchen-tabs.css');
  assert.doesNotMatch(css, /__indicator\s*\{/, 'die Kapsel-Regeln stehen in sub-tabs.css');
  const sub = readSrc('../public/styles/sub-tabs.css');
  assert.match(sub, /\.seg-indicator\s*\{[^}]*z-index:\s*-1/);
  assert.match(sub, /\.has-seg-indicator \[data-seg-active\]\[data-seg-active\]\s*\{[^}]*background-color:\s*transparent/);
});

test('Seitenleiste: Pille <= 300ms aus Tokens, Hover-Absicht 150-250ms aus einem Token (A1 P2-2 / P3-1)', () => {
  const layout = readSrc('../public/styles/layout.css');
  const tokens = readSrc('../public/styles/tokens.css');
  // JEDE Regel, deren Subjekt das Element ist, nicht nur die erste: seit der
  // Druck-Regel der Sidebar (Nav-Polish 2026-10-15) steht vor der Grundregel
  // von .nav-sidebar__hover eine zweite mit eigener transition, und indexOf
  // las nur sie.
  const transitionsOf = (sel) => {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rules = [...layout.matchAll(new RegExp(`${esc}\\s*\\{([^}]*)\\}`, 'g'))]
      .map((m) => m[1].match(/transition:([^;]*);/)?.[1])
      .filter(Boolean);
    assert.ok(rules.length, `${sel}: keine Regel mit transition`);
    return rules;
  };
  for (const sel of ['.nav-sidebar__indicator', '.nav-sidebar__hover']) {
    for (const transition of transitionsOf(sel)) {
      assert.doesNotMatch(transition, /\d+m?s\b/, `${sel}: keine Literal-Dauer (vorher 450ms/280ms/180ms)`);
      const durs = [...transition.matchAll(/var\(--duration-(\w+)\)/g)].map((m) => m[1]);
      assert.ok(durs.length && durs.every((d) => ['2xs', 'xs', 'sm', 'md', 'lg', 'xl'].includes(d)), `${sel}: Dauern <= --duration-xl (${durs})`);
    }
  }
  const intent = Number(tokens.match(/--sidebar-hover-intent:\s*(\d+)ms/)?.[1]);
  assert.ok(intent >= 150 && intent <= 250, `--sidebar-hover-intent ${intent}ms`);
  assert.match(layout, /\.nav-sidebar:hover:not\(:focus-within\)\s*\{\s*transition:\s*width var\(--duration-xl\) var\(--ease-out\) var\(--sidebar-hover-intent\)/,
    'das Ausklappen per Zeiger wartet die Absicht ab, mit der Kurve der Shell');
});

// --------------------------------------------------------
// EINE REGEL FUER DEN KUECHENKOPF MOBIL (Issue #2043 / Re-Critique 2026-09-28 P7).
// R9 M10 hatte Werkzeuge in der Leiste, schrumpfte aber Zaehler zu Punkten.
// R19 (2026-09-28) verschob Werkzeuge in die Kontextzeile. Issue #2043 (2026-10):
// Suchschalter wieder in die Leiste (Trailing-Zone mit sticky), Kontextzeile
// startet auf Mobilgeraeten eingeklappt. Keine --kitchen-tools-CSS-Variable mehr,
// kein transparenter Zaehler, kein negatives margin-block-start.
// --------------------------------------------------------
test('Kueche mobil: die Leiste traegt Tabs mit Zahlen und einen Suchschalter in der Trailing-Zone', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readSrc('../public/styles/kitchen-tabs.css'))];
  const narrow = rules.filter((r) => r.at.some((a) => /\(max-width:\s*639px\)/.test(a)));
  assert.ok(narrow.some((r) => /\.kitchen-tabs-bar \.module-seal/.test(r.selector) && /display:\s*none/.test(r.body)),
    'mobil kostet das Siegel 26px, und die untere Leiste fuehrt dasselbe Besteck als aktiven Eintrag');
  assert.deepEqual(narrow.filter((r) => /--kitchen-tools/.test(r.body) || /--kitchen-tools/.test(r.selector)).map((r) => r.selector), [],
    'keine Werkzeuge mehr in der Leiste');
  assert.deepEqual(narrow.filter((r) => /margin-block-start:\s*calc\(-1 \* var\(--kitchen-tabs-height\)\)/.test(r.body)).map((r) => r.selector), [],
    'keine Seite rueckt mehr in die Zeile der Leiste - ihr Kopf ist die Kontextzeile darunter');
  assert.deepEqual(narrow.filter((r) => /\.sub-tab__badge/.test(r.selector) && /color:\s*transparent/.test(r.body)).map((r) => r.selector), [],
    'kein Zaehler schrumpft je Tab zum Punkt - die Zahl bleibt in allen vier Tabs');
});

// --------------------------------------------------------
// R9 (Hauptsession-Entscheid nach k9): die Leiste passt auch bei 375px ohne
// Scrollen. Gemessen vorher (375x812, de): Rezepte 3px, Vorrat 9px Ueberlauf.
// Die Rechnung liest jede Laenge aus den Stylesheets und tokens.css; nur die
// Wortbreiten sind gemessen (de, --text-sm, Pane 2026-09-27) - Deutsch ist
// die laengste Locale, fuer die die Leiste ausgelegt ist (siehe Kopf von
// kitchen-tabs.css). Werkzeuge mit --target-lg (Finger), wie auf dem Telefon.
// --------------------------------------------------------
test('Kueche mobil: die Leiste passt bei 375px in allen vier Tabs ohne Scrollen (R9)', async () => {
  const { eachRule } = await import('./css-rules.js');
  const tokens = readSrc('../public/styles/tokens.css');
  const tok = (name) => {
    const m = tokens.match(new RegExp(`--${name}:\\s*([\\d.]+)px`));
    assert.ok(m, `Token --${name} nicht gefunden`);
    return Number(m[1]);
  };
  const px = (v) => {
    const s = String(v ?? '').trim();
    if (s === '0') return 0;
    const lit = s.match(/^(-?[\d.]+)px$/);
    if (lit) return Number(lit[1]);
    const neg = s.match(/^calc\(-1 \* var\(--([\w-]+)\)\)$/);
    if (neg) return -tok(neg[1]);
    const m = s.match(/^var\(--([\w-]+)\)$/);
    assert.ok(m, `Laenge nicht lesbar: "${s}"`);
    return tok(m[1]);
  };
  const narrow = (r) => r.at.some((a) => /\(max-width:\s*639px\)/.test(a));
  const kitchen = [...eachRule(readSrc('../public/styles/kitchen-tabs.css'))].filter(narrow);
  const base = [...eachRule(readSrc('../public/styles/sub-tabs.css'))].filter((r) => !r.at.length);
  // Komma nur auf oberster Ebene trennen - `:is(a, b)` ist EIN Selektor.
  const topLevel = (sel) => {
    const out = []; let depth = 0; let cur = '';
    for (const ch of sel) {
      if (ch === '(') depth += 1;
      if (ch === ')') depth -= 1;
      if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
    }
    return [...out, cur].map((x) => x.trim().replace(/\s+/g, ' '));
  };
  const decl = (rules, sel, prop) => {
    let out;
    for (const r of rules) {
      if (!topLevel(r.selector).includes(sel)) continue;
      const m = r.body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`));
      if (m) out = m[1].trim();
    }
    return out;
  };
  const kitchenAll = [...eachRule(readSrc('../public/styles/kitchen-tabs.css'))];
  const kitchenBase = kitchenAll.filter((r) => !r.at.length);
  const barGap = px(decl(kitchen, '.kitchen-tabs-bar', 'gap'));
  const tabPad = px(decl(kitchen, '.kitchen-tabs-bar .sub-tab', 'padding-inline'));
  const tabGap = px(decl(kitchen, '.kitchen-tabs-bar .sub-tab', 'gap'));
  const badgeMargin = px(decl(kitchen, '.kitchen-tabs-bar .sub-tab__badge', 'margin-inline-start') ?? decl(base, '.sub-tab__badge', 'margin-inline-start'));
  const badgePad = px(decl(kitchen, '.kitchen-tabs-bar .sub-tab__badge', 'padding-inline') ?? decl(base, '.sub-tab__badge', 'padding').split(/\s+/)[1]);
  const badgeMin = px(decl(base, '.sub-tab__badge', 'min-width'));
  // Trailing-Zone: Rezepte und Vorrat fuellen sie mit einer Lupe (Suchschalter).
  // Auf Telefonen ist der Schalter 24px breit (WCAG 2.5.8 >= 24px) - und zwar
  // aus der Shell: `.btn--icon.btn--icon-tight` in layout.css. Hier stand
  // einmal `max-width` aus kitchen-tabs.css, was NICHTS gedeckelt hat, weil
  // `min-width` aus `.btn--icon` dagegen gewinnt; die Rechnung las 24 und der
  // Knopf war 48 breit. Deshalb wird die Variante gelesen, nicht das Modul,
  // und die gerenderte Breite misst test:kitchen-tabs-fit-browser.
  // Ein ::before vergrossert die Trefferflaeche auf --target-base Hoehe.
  // Ein negativer Rand (-2px) auf der Zone ergibt netto 22px Layoutbreite,
  // damit vier Tabs mit --space-2 Polster in 375px passen (#2043).
  // Am Desktop ist die Zone ganz ausgeblendet.
  // layout.css, nicht sub-tabs.css: `base` oben ist die Basisleiste.
  const shell = [...eachRule(readSrc('../public/styles/layout.css'))].filter((r) => !r.at.length);
  const tightW = decl(shell, '.btn--icon.btn--icon-tight', 'min-width');
  assert.ok(tightW, '.btn--icon.btn--icon-tight braucht eine min-width in layout.css - '
    + 'die Zielgroesse des Schalters gehoert der Shell');
  const iconMaxW = decl(kitchen, '.kitchen-tabs-bar__trailing .btn--icon', 'max-width');
  assert.equal(iconMaxW, undefined,
    'kitchen-tabs.css darf den Schalter nicht mit max-width deckeln: min-width aus '
    + '.btn--icon gewinnt, die Deklaration wirkt nicht und verdeckt genau das.');
  const trailingMargin = decl(kitchen, '.kitchen-tabs-bar__trailing', 'margin-inline-start');
  const trailingPad = px(decl(kitchen, '.kitchen-tabs-bar__trailing', 'padding-inline-start') ?? decl(kitchenBase, '.kitchen-tabs-bar__trailing', 'padding-inline-start') ?? '0');
  const trailingBtn = px(tightW);
  const trailingZoneW = (trailingMargin ? px(trailingMargin) : 0) + trailingPad + trailingBtn;
  // WCAG 2.5.8: Suchschalter mind. 24px breit.
  assert.ok(trailingBtn >= 24, `Suchschalter ${trailingBtn}px breit - WCAG 2.5.8 braucht 24px`);
  const beforeInsetBlock = decl(kitchen, '.kitchen-tabs-bar__trailing .btn--icon::before', 'inset-block');
  assert.ok(beforeInsetBlock, '.btn--icon::before hat eine inset-block-Regel fuer die Trefferflaeche');
  // Seit der Re-Critique 2026-09-28 (P7) stehen keine Werkzeuge mehr in der
  // Leiste und kein Zaehler wird zum Punkt - die Rechnung hat vier Tabs mit
  // Zahlen und das Seitenpolster an beiden Enden.
  // Gemessene Wortbreiten (inaktiv / aktiv, der aktive Tab ist fetter) und die Zahl im Zaehler.
  const WORD = { meals: [72, 73.7], recipes: [53.9, 55], shopping: [48.8, 50.2], pantry: [40.9, 42] };
  const DIGITS = 15.8;
  const PAGE_PAD = tok('space-4');
  const W = 375;
  const numeric = Math.max(badgeMin, DIGITS + 2 * badgePad);
  // Rezepte und Vorrat: Trailing-Zone ersetzt das rechte Seitenpolster.
  // Mahlzeiten und Einkauf: leere Zone (padding-inline-start:0, box-shadow:none),
  // das normale rechte Seitenpolster schliesst die Leiste ab.
  const width = ({ active, badges }) => {
    const tabs = Object.keys(WORD).map((id) => WORD[id][id === active ? 1 : 0] + 2 * tabPad
      + (badges.includes(id) && id !== active ? tabGap + badgeMargin + numeric : 0));
    const right = (active === 'recipes' || active === 'pantry') ? trailingZoneW : PAGE_PAD;
    return PAGE_PAD + tabs.reduce((a, b) => a + b, 0) + (tabs.length - 1) * barGap + right;
  };
  // Einkauf und Vorrat tragen Zaehler; der aktive Tab zeigt seinen nicht.
  for (const tab of Object.keys(WORD)) {
    const need = width({ active: tab, badges: ['shopping', 'pantry'] });
    assert.ok(need <= W, `${tab}: die Leiste braucht ${need.toFixed(1)}px von ${W} - sie scrollt fuer vier Tabs`);
  }
  assert.ok(numeric >= badgeMin, 'der Zaehler bleibt eine Pille');
  assert.ok(tabPad >= tok('space-1'), 'die Kapsel des aktiven Tabs laesst dem Wort weiter 4px je Seite');
});

// --------------------------------------------------------
// Critique R22 (D1): Kapsel und Koerper wechseln im selben Frame. Die Kapsel
// glitt seit dem Tipp (Auswahl beim Klick + Beobachter + placeIndicator) und
// stand am Ziel, bevor der Koerper wechselte. Jetzt bleibt die Auswahl beim
// Klick stehen, und die naechste Kuechen-Seite zieht sie beim Wiedereinhaengen
// nach - synchron und ohne Gleiten, im Update-Callback des Seitenwechsels.
// --------------------------------------------------------
test('Kueche D1: die Auswahl wechselt erst mit dem Inhalt - nicht beim Tipp, und dann ohne Gleiten', () => {
  const kitchen = readSrc('../public/utils/kitchen-tabs.js');
  const subTabs = readSrc('../public/utils/sub-tabs.js');
  assert.match(kitchen, /markOnNavigate: false,\s*onChange: onTabChosen,/, 'die Kuechen-Leiste markiert den Reiter weiter beim Tipp');
  const chosen = kitchen.slice(kitchen.indexOf('function onTabChosen('), kitchen.indexOf('export function renderKitchenTabsBar('));
  assert.doesNotMatch(chosen.replace(/\/\/.*$/gm, ''), /placeIndicator|applyBadges|_activeRoute =/, 'der Tipp bewegt Kapsel oder Zahlen vor dem Inhalt');
  const reuse = kitchen.slice(kitchen.indexOf('if (_bar && isKitchenRoute(navigationFrom())'), kitchen.indexOf('// Eine frische Leiste'));
  assert.match(reuse, /selectSubTab\(_bar, activeRoute\);[\s\S]*placeIndicator\(\);/, 'die wiedereingehaengte Leiste zieht die Kapsel nicht synchron nach');
  assert.doesNotMatch(reuse, /placeIndicator\(\{ glide: true \}\)/, 'im Tausch gleitet die Kapsel noch - sie stuende erst nach dem Inhalt am Ziel');
  assert.match(subTabs, /if \(isNav && !markOnNavigate\) \{\s*onChange\(tabId\);\s*return;\s*\}/, 'renderSubTabs ehrt markOnNavigate nicht');
});

// R24 E3 (Ulas 2026-10-28): der aktive Reiter ist in beiden Themes EINE
// getoente Kapsel im Modulton, ohne Ring - hell war er die weisse
// Segment-Pille mit grauem Ring auf dem Seitengrund und las sich als
// Umrandungs-Knopf, dunkel eine graue Platte. Das Segment (Ansichtswahl)
// behaelt Daumen und Kante; Reiter und Segment bleiben unterscheidbar.
test('R24 E3: der aktive Reiter ist eine getoente Kapsel ohne Ring, das Segment behaelt den Daumen', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readSrc('../public/styles/sub-tabs.css'))].filter((r) => !r.at.length);
  const tint = /background-color:\s*color-mix\(in srgb,\s*var\(--active-module-accent, var\(--color-accent\)\) var\(--tint-state\),\s*transparent\)/;
  for (const selector of ['.sub-tab--active', '.has-seg-indicator:has(> .sub-tab) > .seg-indicator']) {
    const rule = rules.find((r) => r.selector === selector);
    assert.ok(rule, `${selector} steht in sub-tabs.css`);
    assert.match(rule.body, tint, `${selector}: Flaeche = Modulton auf --tint-state`);
    assert.match(rule.body, /box-shadow:\s*none/, `${selector}: kein Ring, kein Schatten`);
    assert.doesNotMatch(rule.body, /--seg-active-(?:bg|shadow)/, `${selector}: nicht der Segment-Daumen`);
  }
  // Die Listen-Kapseln des Einkaufs sind Reiter (welche Liste) direkt unter
  // der Kuechen-Leiste: dieselbe Flaeche, sonst zwei Zustandsbilder uebereinander.
  const list = [...eachRule(readSrc('../public/styles/shopping.css'))].find((r) => !r.at.length && r.selector === '.list-tab--active');
  assert.match(list.body, /background-color:\s*color-mix\(in srgb,\s*var\(--module-accent, var\(--color-accent\)\) var\(--tint-state\),\s*transparent\)/);
  assert.match(list.body, /box-shadow:\s*none/, 'Listen-Kapsel ohne Ring');
  const base = rules.find((r) => r.selector === '.seg-indicator');
  assert.match(base.body, /background-color:\s*var\(--seg-active-bg\)/, 'das Segment behaelt den Daumen');
  assert.match(base.body, /box-shadow:\s*var\(--seg-active-shadow\)/, 'und seine 3:1-Kante');
});

// --------------------------------------------------------
// Trailing-Zone (Issue #2043, reviewer-Feedback 2026-10-18)
// --------------------------------------------------------

test('Trailing-Zone: Desktop-Hide >= 640px via CSS, RTL-sicheres Sticky', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readSrc('../public/styles/kitchen-tabs.css'))];
  const wide = rules.filter((r) => r.at.some((a) => /\(min-width:\s*640px\)/.test(a)));
  assert.ok(
    wide.some((r) => /\.kitchen-tabs-bar__trailing/.test(r.selector) && /display:\s*none/.test(r.body)),
    'ab 640px ist die Trailing-Zone ausgeblendet - auf dem Desktop steht die Suche im Kontext-Kopf',
  );
  const base = rules.filter((r) => !r.at.length);
  const trailing = base.find((r) => /^\.kitchen-tabs-bar__trailing$/.test(r.selector.trim()));
  assert.ok(trailing, '.kitchen-tabs-bar__trailing hat eine Basis-Regel');
  assert.doesNotMatch(trailing.body, /(?:^|;)\s*right\s*:/, 'physisches right: 0 ist RTL-unsicher - bitte inset-inline-end');
  assert.match(trailing.body, /inset-inline-end/, 'inset-inline-end macht die Zone RTL-sicher');
});

test('Trailing-Zone: Rezepte und Vorrat fuellen die Zone, Mahlzeiten und Einkauf leeren sie', () => {
  const recipes  = readSrc('../public/pages/recipes.js');
  const pantry   = readSrc('../public/pages/pantry.js');
  const meals    = pageSource('meals');
  const shopping = readSrc('../public/pages/shopping.js');

  assert.match(recipes,  /mountKitchenSearchTrailing\b/, 'Rezepte: mountKitchenSearchTrailing setzt den Suchschalter in die Zone');
  assert.match(pantry,   /mountKitchenSearchTrailing\b/, 'Vorrat: mountKitchenSearchTrailing setzt den Suchschalter in die Zone');
  assert.doesNotMatch(meals,    /mountKitchenSearchTrailing\b/, 'Mahlzeiten: kein Suchschalter in der Zone');
  assert.doesNotMatch(shopping, /mountKitchenSearchTrailing\b/, 'Einkauf: kein Suchschalter in der Zone');
  assert.match(meals,    /setKitchenTabsTrailing\(null\)/, 'Mahlzeiten: leert die Zone explizit');
  assert.match(shopping, /setKitchenTabsTrailing\(null\)/, 'Einkauf: leert die Zone explizit');
});

test('Trailing-Zone: der geteilte Helfer steckt den Schalter und klappt Zeile 2 erst beim Laden ein', () => {
  const src = readSrc('../public/utils/kitchen-tabs.js');
  const helper = src.slice(src.indexOf('export function mountKitchenSearchTrailing('));
  assert.ok(helper.length > 0, 'mountKitchenSearchTrailing ist exportiert');
  assert.match(helper, /setKitchenTabsTrailing\(btn\)/, 'der Helfer setzt den Knopf in die Trailing-Zone');
  // Die Browser-Probe (test:kitchen-tabs-fit-browser) baut ihr eigenes Markup und
  // misst die Klasse, nicht diesen Aufrufort: ohne diese Zeile bliebe ein Helfer
  // ohne `btn--icon-tight` gruen und die Leiste bei 375px wieder zu breit (#2050).
  assert.match(helper, /btn\.className\s*=\s*`[^`]*\bbtn--icon-tight\b[^`]*`/,
    'der Suchschalter traegt btn--icon-tight, sonst ist er 48px statt 24px breit');
  assert.match(helper, /MutationObserver/, 'der Helfer beobachtet die Klasse, um Zeile 2 beim Laden einzuklappen');
  assert.match(helper, /is-collapsed/, 'der Helfer ergaenzt is-collapsed sobald --fold-row gesetzt ist');
  assert.match(helper, /mo\.disconnect\(\)/, 'der Observer laeuft nur einmal und haengt sich selbst ab');
  // Kein doppelter Observer auf dem Desktop: matchMedia-Guard muss vorhanden sein
  assert.match(helper, /matchMedia.*639/, 'der Collapse-Observer laeuft nur auf Mobilgeraeten (<= 639px)');
});

test('Trailing-Zone: der Rand neben dem Suchschalter kommt aus der Abstandsskala', () => {
  const css = readSrc('../public/styles/kitchen-tabs.css');
  const margins = [...css.matchAll(/\.kitchen-tabs-bar__trailing\s*\{([^}]*)\}/g)]
    .map(m => m[1].match(/margin-inline-start:\s*([^;]+);/)?.[1].trim())
    .filter(Boolean);
  assert.equal(margins.length, 1, 'genau eine Regel der Zone setzt margin-inline-start (die Telefon-Regel)');
  assert.equal(margins[0], 'calc(-1 * var(--space-0h))',
    'der negative Rand ist --space-0h aus tokens.css, kein Pixelwert (#2050)');
});

test('Trailing-Zone: Tabs sind text-only, kein Werkzeugknopf direkt in renderKitchenTabsBar', () => {
  const kitchen = readSrc('../public/utils/kitchen-tabs.js');
  // Nur der Leisten-Baustein selbst darf keine Icon-Knoepfe einbauen;
  // mountKitchenSearchTrailing (der Helfer dahinter) darf sie weiterhin nutzen.
  const start = kitchen.indexOf('export function renderKitchenTabsBar(');
  const end   = kitchen.indexOf('\nexport function setKitchenTabsTrailing(');
  const bar = kitchen.slice(start, end);
  assert.doesNotMatch(bar, /btn--icon|btn--ghost/, 'kein Icon-Knopf mehr im Leisten-HTML selbst');
});
