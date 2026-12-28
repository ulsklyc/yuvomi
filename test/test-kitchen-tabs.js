/**
 * Tests: Kitchen-Tabs Utility (pure functions)
 * Was das Stylesheet an der gezeichneten Leiste ausrechnet, misst test-kitchen-cascade.js.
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
  return import('../public/utils/kitchen-tabs.ts');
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

test('getLastKitchenRoute: ohne Router gilt jedes Modul als an, mit ihm entscheidet der Haushalt', async () => {
  const { registerModules } = await import('../public/shell/modules.ts');
  global.sessionStorage._d = { 'yuvomi-kitchen-tab': '/recipes' };
  try {
    registerModules(/** @type {any} */ (null));
    assert.equal(getLastKitchenRoute(), '/recipes', 'ohne Router wirft nichts');
    registerModules(/** @type {any} */ ({ isModuleDisabled: (/** @type {string} */ m) => m === 'recipes' || m === 'meals' }));
    assert.equal(getLastKitchenRoute(), '/shopping', 'der abgeschaltete Merker und der abgeschaltete Essensplan fallen weg');
  } finally {
    registerModules(/** @type {any} */ (null));
  }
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
// Der geteilte Auswahl-Indikator (utils/segment-indicator.ts, Re-Critique
// 2026-09-27, A1 P2-2): EINE Auswahl-Bewegung fuer jede Segment-Leiste, aus
// kitchen-tabs.js herausgeloest.
// --------------------------------------------------------
const seg = await import('../public/utils/segment-indicator.ts');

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

test('Indikator: glideKeyframes animiert NUR transform - ein Groessenwechsel ist ein scale() am Start (Critique 2026-10-16, A5)', () => {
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
