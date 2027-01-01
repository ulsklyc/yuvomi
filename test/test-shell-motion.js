/**
 * Tests: was die Shell beim Wechseln und Schliessen TUT (R8, Phase 4) - Seitentausch, FAB, Pillen,
 *        Mehr-Blatt, Theme, Kopf, Leerzustand, Dialogblatt, Kachelgleiten.
 * Module: public/shell/router/, public/utils/, public/components/modal/, public/pages/dashboard/rebuild.ts
 *
 * WARUM: Diese Zusagen standen als Regex auf Quelltext in test-motion.js: die Reihenfolge zweier Zeilen, der
 * Name eines Aufrufs. Hier laeuft die gezeichnete Shell (test/drawn-app.js), und gezaehlt wird, was dabei
 * herauskommt: was gemessen, gezeichnet, zu Ende gefahren wurde und was danach dasteht.
 *
 * GRENZE: kein Browser. Die Kaskade dazu misst test:motion-computed, die View Transitions selbst test:motion.
 *
 * Ausfuehren: npm run test:shell-motion
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DESKTOP, PHONE } from './css-cascade.js';
import { val } from './drawn-masters.js';
import { appCss, one, withShell } from './drawn-app.js';
import { until } from './overview-harness/stage.js';

// Der Loader der Suiten antwortet auf jedes Bewegungs-Token mit dem Rueckfall des Aufrufers - gleich, wonach er
// fragt. Hier zaehlt, WELCHES Token eine Bewegung liest: diese Suite nimmt den echten Leser.
const TOKENS = new URL('../public/utils/motion-tokens.ts', import.meta.url).href;
// Und der Router nimmt die echten Erinnerungen: die Attrappe kennt nur ihr `refresh`.
const REMINDERS = new URL('../public/reminders.ts', import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => {
  if (specifier === '/utils/motion-tokens.ts') return { url: TOKENS, shortCircuit: true };
  if (specifier === '/reminders.ts' && context.parentURL?.endsWith('/public/router.ts')) return { url: REMINDERS, shortCircuit: true };
  return next(specifier, context);
} });

/** @type {any} */
const G = globalThis;
/** `keys` fuer die Dauer von `fn` am globalen Objekt. @param {Record<string, any>} keys @param {() => unknown} fn */
async function withGlobals(keys, fn) {
  const before = Object.entries(keys).map(([k]) => /** @type {const} */ ([k, Object.getOwnPropertyDescriptor(G, k)]));
  for (const [k, value] of Object.entries(keys)) Object.defineProperty(G, k, { value, configurable: true, writable: true });
  try { return await fn(); } finally {
    for (const [k, was] of before) if (was) Object.defineProperty(G, k, was); else delete G[k];
  }
}
/** `matchMedia`, das nur die genannten Abfragen bejaht. @param {RegExp} yes */
const media = (yes) => (/** @type {string} */ query) => ({ matches: yes.test(query), media: query, addEventListener() {}, removeEventListener() {} });
const settle = async (turns = 12) => { for (let i = 0; i < turns; i += 1) await new Promise((r) => { setImmediate(r); }); };

// ------------------------------------------------------------------
// Der Seitentausch
// ------------------------------------------------------------------

const FAB = '<button type="button" class="page-fab" aria-label="Neu"><i data-lucide="plus"></i></button>';
// Die Seite des Falls: `render` steht am globalen Objekt, das Modul reicht nur durch.
const PAGE = `data:text/javascript,${encodeURIComponent('export const render = (el, ctx) => globalThis.__casePage(el, ctx);')}`;

/**
 * Ein Wechsel nach `/notes` durch den echten `renderPage()`, mit einem Browser, der View Transitions kann.
 * @param {any} doc @param {(el: any, ctx?: any) => unknown} render @param {{ from?: string | null, to?: string, scroll?: number, onStart?: () => void, finished?: Promise<unknown>, route?: Record<string, any> }} [opts]
 *   `onStart`: der Browser nimmt das alte Bild auf; `finished`: das Ende der Transition, sonst gleich nach dem Tausch
 */
async function turnTo(doc, render, { from = '/tasks', to = '/notes', scroll = 0, onStart = () => {}, finished, route = {} } = {}) {
  const { renderPage } = await import('../public/shell/router/render-page.ts');
  const { shellState } = await import('../public/shell/router/state.ts');
  // Die Shell steht schon, gebaut fuer das angemeldete Konto (drawn-app.js).
  shellState._navBuiltForUserId = 1;
  const main = one(doc.documentElement, '#main-content');
  /** Der Stand am Ende des Update-Callbacks: das neue Bild. @type {any} */
  let picture = null;
  doc.startViewTransition = (/** @type {any} */ arg) => {
    const update = typeof arg === 'function' ? arg : arg.update;
    onStart();
    const done = Promise.resolve().then(update).then(() => {
      picture = { types: arg.types ?? [], html: main.innerHTML, scroll: /** @type {any} */ (main).scrollTop, fab: doc.querySelectorAll('#fab-layer .page-fab').length };
    });
    return { updateCallbackDone: done, ready: done, finished: finished ?? done, skipTransition() {} };
  };
  doc.visibilityState = 'visible';
  // Der Browser kennt Uebergangstypen: sonst reicht swapPage keinen durch, und ein eigener Typ fiele hier nie auf.
  const css = { escape: G.CSS?.escape ?? String, supports: () => true };
  await withGlobals({ __casePage: render, CSS: css, matchMedia: media(/^$/), location: { pathname: to, search: '', hash: '', href: `http://localhost${to}` } }, () => renderPage(/** @type {any} */ ({ path: to, page: PAGE, module: null, requiresAuth: true, ...route }), from, scroll));
  await settle();
  return picture;
}

test('R18: der FAB steht ueber den Wechsel - gefragt wird nach dem alten, bevor Inhalt und Ebene geraeumt sind', async () => {
  // Der schwebende faellt mit der Ebene, der angedockte (Desktop) mit dem Inhalt: danach gefragt, poppte jeder.
  /** @type {[string, string, string, boolean][]} */
  const cases = [
    ['schwebend', FAB, '', true],
    ['im Kopf angedockt', '', `<div class="page-toolbar">${FAB}</div>`, true],
    ['ohne Vorgaenger', '', '', false],
    ['verborgener Vorgaenger', FAB.replace('type=', 'hidden type='), '', false],
  ];
  for (const [name, floating, docked, steady] of cases) {
    await withShell({ page: `<div class="page-transition"><p id="alt">alt</p>${docked}</div>` }, async ({ doc, app }) => {
      one(app, '#fab-layer').insertAdjacentHTML('beforeend', floating);
      const html = /** @type {any} */ (doc.documentElement);
      html.classList.toggle('fab-steady', !steady);
      let during = null;
      await turnTo(doc, (el) => { during = html.classList.contains('fab-steady'); el.insertAdjacentHTML('beforeend', `<p id="neu">neu</p>${FAB}`); });
      assert.equal(during, steady, `${name}: die neue Seite sieht die Marke nicht`);
      assert.equal(html.classList.contains('fab-steady'), steady, name);
      assert.equal(app.querySelector('#alt'), null, 'Gegenprobe: die alte Seite ist gegangen');
      assert.equal(app.querySelectorAll('#fab-layer .page-fab').length, 1, `${name}: genau der neue FAB steht in der Ebene`);
    });
  }
});

test('D1: das neue Bild wartet auf den Render der Seite - samt gemerktem Scrollstand und nachgereichtem FAB', async () => {
  await withShell({}, async ({ doc }) => {
    const picture = await turnTo(doc, async (el) => {
      el.insertAdjacentHTML('beforeend', '<p class="skeleton">laedt</p>');
      await new Promise((r) => { setTimeout(r, 20); });
      el.replaceChildren();
      el.insertAdjacentHTML('beforeend', `<p id="neu">Inhalt</p>${FAB}`);
    }, { scroll: 240 });
    assert.ok(picture, 'Reichweite: der Wechsel lief als View Transition');
    assert.match(picture.html, /Inhalt/, 'das neue Bild zeigt das Skelett');
    assert.deepEqual([picture.scroll, picture.fab], [240, 1], 'Scrollstand und FAB kommen nach dem Bild');
  });
});

test('der FAB steht, bevor die Daten da sind, und der einer verlassenen Seite geht auch dann, wenn die neue keinen hat', async () => {
  await withShell({}, async ({ doc, app }) => {
    const count = () => app.querySelectorAll('#fab-layer .page-fab').length;
    /** @type {(value?: unknown) => void} */
    let loaded = () => {};
    const data = new Promise((r) => { loaded = r; });
    const turn = turnTo(doc, (el) => { el.insertAdjacentHTML('beforeend', FAB); return data; });
    for (let i = 0; i < 100 && !count(); i += 1) await new Promise((r) => { setTimeout(r, 5); });
    assert.equal(count(), 1, 'eine langsame Antwort haelt die Primaeraktion nicht zurueck');
    loaded();
    await turn;
    await turnTo(doc, () => {}, { from: '/notes', to: '/tasks' });
    assert.equal(count(), 0, 'sonst legte er auf der naechsten Seite noch eine Notiz an');
  });
});

test('PAGE-012: was das Manifest einer Erweiterung zu ihrer Seite sagt, steht an ihrer Wurzel - ein fremder Modus wird keine Klasse', async () => {
  /** @type {[Record<string, unknown> | undefined, string, string | undefined][]} */
  const cases = [
    [{ composition: 'data', width: 'wide' }, 'data', 'wide'],
    [{ composition: 'full' }, 'full', undefined],
    [{ composition: 'x" onclick="' }, 'reading', undefined],
  ];
  for (const [page, mode, width] of cases) {
    await withShell({}, async ({ doc, app }) => {
      /** @type {any[]} */
      const calls = [];
      await turnTo(doc, (el, ctx) => { calls.push([el, ctx]); }, { route: { thirdPartyModule: { id: 'demo', label: 'Demo', page } } });
      assert.equal(calls.length, 1, 'die Seite der Erweiterung zeichnet');
      const [root, context] = calls[0];
      assert.ok(one(app, '#main-content').contains(root));
      assert.deepEqual([root.classList.contains('app-page'), root.className.match(/app-page--\S+/g), root.dataset.composition, root.dataset.pageWidth], [true, [`app-page--${mode}`], mode, width], JSON.stringify(page));
      assert.deepEqual(context.page, page, 'das Modul erfaehrt, was es erklaert hat');
      assert.ok(context.signal instanceof AbortSignal, 'und bekommt das Signal seines Aufbaus (#976)');
    });
  }
});

test('jeder Seitenaufbau bekommt ein eigenes Signal, und das vorige ist abgebrochen, bevor der naechste zeichnet (#976)', async () => {
  await withShell({}, async ({ doc }) => {
    /** @type {any[]} */
    const calls = [];
    const draw = (/** @type {any} */ _el, /** @type {any} */ ctx) => { calls.push({ signal: ctx.signal, before: calls.map((c) => c.signal.aborted) }); };
    await turnTo(doc, draw);
    // Auch derselbe Pfad noch einmal ist ein neuer Aufbau.
    await turnTo(doc, draw);
    await turnTo(doc, draw, { from: '/notes', to: '/tasks' });
    assert.deepEqual(calls.map((c) => c.before), [[], [true], [true, true]], 'Timer der verlassenen Seite liefen in die neue hinein');
    assert.equal(new Set(calls.map((c) => c.signal)).size, 3);
    assert.equal(calls[2].signal.aborted, false);
  });
});

test('D1: zwischen zwei Kuechen-Reitern schneidet der Wechsel wie ueberall - kein eigener Typ', async () => {
  await withShell({}, async ({ doc }) => {
    const picture = await turnTo(doc, () => {}, { from: '/shopping', to: '/pantry' });
    assert.ok(picture, 'Reichweite: der Wechsel lief als View Transition');
    assert.deepEqual(picture.types, []);
  });
});

test('R19: der Tipp, der den Wechsel abbricht, kommt erst an, wenn die Navigation durch ist', async () => {
  // navigate() verwirft jeden Aufruf, solange `isNavigating` steht: zu frueh nachgereicht ging er wieder verloren.
  const { routerState } = await import('../public/shell/router/state.ts');
  await withShell({}, async ({ doc, app }) => {
    const html = /** @type {any} */ (doc.documentElement);
    const target = one(app, '.nav-bottom .nav-item');
    let taps = 0;
    target.addEventListener('click', () => { taps += 1; });
    /** @type {any} */ (doc).elementFromPoint = () => target;
    /** @type {(value?: unknown) => void} */
    let end = () => {};
    const finished = new Promise((r) => { end = r; });
    routerState.isNavigating = true;
    try {
      await turnTo(doc, () => {}, { finished });
      const tap = { target: html, button: 0, isPrimary: true, clientX: 30, clientY: 700, bubbles: true, preventDefault() {}, stopImmediatePropagation() {}, stopPropagation() {} };
      html.dispatchEvent({ ...tap, type: 'pointerdown' });
      html.dispatchEvent({ ...tap, type: 'click' });
      end();
      await new Promise((r) => { setTimeout(r, 40); });
      assert.equal(taps, 0, 'nachgereicht, waehrend die Navigation noch laeuft');
    } finally { routerState.isNavigating = false; }
    await new Promise((r) => { setTimeout(r, 60); });
    assert.equal(taps, 1, 'der Tipp ging verloren');
  });
});

test('R22-F: im Wechsel misst nur die sichtbare Leiste ihre Pille', async () => {
  const { positionSidebarIndicator, positionTabIndicator } = await import('../public/shell/router/nav-indicator.ts');
  for (const [width, visible, hidden] of /** @type {const} */ ([[390, '.nav-bottom', '.nav-sidebar'], [1280, '.nav-sidebar', '.nav-bottom']])) {
    await withShell({ width }, ({ doc, app, updateNav }) => {
      // Vor dem Wechsel: die Leiste merkt sich je Ziel, was sie einmal gemessen hat.
      /** @type {any[]} */
      const measured = [];
      doc.rectOf = (/** @type {any} */ el) => { measured.push(el); return { left: 0, top: 0, width: 40, height: 40 }; };
      updateNav('/');
      positionSidebarIndicator(true);
      positionTabIndicator(true);
      const inside = (/** @type {string} */ sel) => measured.filter((el) => one(app, sel).contains(el)).length;
      assert.ok(inside(visible) > 0, `${width}: ${visible} misst nicht`);
      assert.equal(inside(hidden), 0, `${width}: ${hidden} ist verborgen und legt trotzdem die Seite aus`);
    });
  }
});

test('R22-F: updateNav zeichnet nur, was noch nicht gezeichnet ist', async () => {
  await withShell({}, async ({ doc, app, updateNav }) => {
    one(app, '#main-content').insertAdjacentHTML('beforeend', '<div id="seite"><svg data-lucide="star"></svg><i data-lucide="plus"></i></div>');
    /** @type {any[]} */
    const drawn = [];
    const window = G.window;
    const before = window.lucide;
    window.lucide = { createIcons: (/** @type {any} */ opts) => drawn.push(opts?.el ?? doc) };
    try { updateNav('/tasks'); } finally { window.lucide = before; }
    assert.ok(drawn.includes(one(app, '#seite i')), 'Reichweite: das offene Zeichen der Seite wird gezeichnet');
    for (const el of drawn) assert.equal(`${el.tag}${el.querySelector('svg[data-lucide]') ? ' mit fertigen Zeichen' : ''}`, 'i', 'ein fertiges Zeichen wird noch einmal geklont');
  });
});

// ------------------------------------------------------------------
// Das Mehr-Blatt
// ------------------------------------------------------------------

/** @param {any} app */
const openMore = (app) => { const more = one(app, '#more-btn'); more.click(); assert.equal(one(app, '#more-sheet').getAttribute('aria-hidden') === 'true', false, 'Reichweite: das Mehr-Blatt geht auf'); };

test('R20: der Wechsel aus dem Mehr-Blatt beendet dessen Ausfahrt, bevor der Browser das alte Bild aufnimmt', async () => {
  // Sonst fror das alte Bild das Blatt mit halber Deckkraft ueber der neuen Seite ein.
  await withShell({}, async ({ doc, app }) => {
    /** @type {string[]} */
    const log = [];
    for (const sel of ['#more-sheet', '.more-backdrop']) /** @type {any} */ (one(app, sel)).getAnimations = () => [{ finish: () => log.push(sel) }];
    openMore(app);
    /** @type {any} */ (one(app, '.more-backdrop')).click();
    await turnTo(doc, () => {}, { onStart: () => log.push('altes Bild') });
    assert.deepEqual([log.slice(0, -1).sort(), log.at(-1)], [['#more-sheet', '.more-backdrop'], 'altes Bild']);
  });
});

test('R22-F: ein Wechsel fragt nur nach laufenden Ausfahrten, wenn das Mehr-Blatt gerade geschlossen hat - und beendet sie', async () => {
  const { settleClosingOverlays } = await import('../public/shell/router/scroll-ports.ts');
  let now = 50_000;
  await withGlobals({ performance: { now: () => now } }, () => withShell({}, async ({ app }) => {
    let asked = 0;
    let finished = 0;
    for (const sel of ['#more-sheet', '.more-backdrop']) /** @type {any} */ (one(app, sel)).getAnimations = () => { asked += 1; return [{ finish: () => { finished += 1; } }]; };
    settleClosingOverlays();
    assert.equal(asked, 0, 'ohne fahrendes Blatt zwingt die Frage nur Stil in den Frame');
    openMore(app);
    now += 5_000;
    /** @type {any} */ (one(app, '.more-backdrop')).click();
    assert.equal(one(app, '#more-sheet').getAttribute('aria-hidden'), 'true', 'Reichweite: das Blatt schliesst');
    now += 100;
    settleClosingOverlays();
    assert.deepEqual([asked, finished], [2, 2], 'Blatt und Abdunklung stehen noch im alten Bild');
    now += 1_500;
    settleClosingOverlays();
    assert.equal(asked, 2, 'nach der Ausfahrt gibt es nichts zu fragen');
  }));
});

/** Ein Zug am Blatt nach unten; loslassen kann, was zurueckkommt. @param {any} sheet */
function pull(sheet) {
  let clock = 1000;
  const touch = (/** @type {string} */ type, /** @type {number} */ y) => {
    const at = [{ clientX: 100, clientY: y, identifier: 1 }];
    sheet.dispatchEvent(Object.assign({ type, bubbles: true, cancelable: true, preventDefault() {}, stopPropagation() {}, timeStamp: clock += 16, touches: at, changedTouches: at }));
  };
  touch('touchstart', 300);
  touch('touchmove', 330);
  touch('touchmove', 360);
  return touch;
}

test('Blatt-Geste: beide Blaetter reichen ihren Grund durch - er verblasst mit dem Zug', async () => {
  await withShell({}, async ({ doc, app }) => {
    openMore(app);
    const [sheet, backdrop] = [one(app, '#more-sheet'), one(app, '.more-backdrop')];
    doc.rectOf = (/** @type {any} */ el) => (el === sheet ? { left: 0, top: 300, width: 390, height: 500 } : null);
    pull(sheet);
    assert.ok(Number(/** @type {any} */ (backdrop).style.getPropertyValue('--sheet-pull')) > 0, 'Mehr-Blatt: die Abdunklung bleibt beim Zug voll stehen');
    // Der Zug schreibt `translate`; ein `transform` schluege die gefuellte Einfahrt.
    assert.match(String(/** @type {any} */ (sheet).style.translate), /px/);
    assert.ok(!/** @type {any} */ (sheet).style.transform, 'der Zug schreibt transform');

    const { _wireSheetSwipe } = await import('../public/components/modal/dialog.ts');
    doc.body.insertAdjacentHTML('beforeend', '<dialog class="modal-overlay" open><div class="modal-overlay__scrim"></div><div class="modal-panel"><div class="modal-panel__body">x</div></div></dialog>');
    const panel = /** @type {any} */ (one(doc.body, '.modal-panel'));
    doc.rectOf = (/** @type {any} */ el) => (el === panel ? { left: 0, top: 300, width: 390, height: 500 } : null);
    _wireSheetSwipe(panel);
    pull(panel);
    assert.ok(Number(/** @type {any} */ (one(doc.body, '.modal-overlay__scrim')).style.getPropertyValue('--sheet-pull')) > 0, 'Dialog: der Grund bleibt beim Zug voll stehen');
  });
});

test('Blatt-Geste: das Mehr-Blatt schliesst per Zug und steht beim naechsten Oeffnen wieder in Ruhelage; ein kurzer Zug federt zurueck', async () => {
  await withShell({}, async ({ doc, app }) => {
    const sheet = /** @type {any} */ (one(app, '#more-sheet'));
    // Ohne Web Animations federt es ueber die Transition auf `translate`, mit Dauer und Kurve der Tokens.
    const [ms, curve] = ['--duration-lg', '--ease-out'].map((name) => appCss().resolve(`var(${name})`));
    const springs = () => [PHONE, { ...PHONE, supports: false }].every((env) => val(appCss(), sheet, 'transition', env)?.includes(`translate ${ms} ${curve}`));
    assert.ok(springs(), 'das geschlossene Blatt');
    doc.rectOf = (/** @type {any} */ el) => (el === sheet ? { left: 0, top: 300, width: 390, height: 500 } : null);
    for (const [weg, zu] of /** @type {[number, boolean][]} */ ([[375, false], [500, true]])) {
      openMore(app);
      assert.ok(springs(), 'das offene Blatt');
      const touch = pull(sheet);
      // Langsam zu Ende gezogen: der Weg entscheidet, nicht das Tempo.
      for (let i = 0; i < 10; i += 1) touch('touchmove', weg);
      touch('touchend', weg);
      assert.equal(sheet.getAttribute('aria-hidden') === 'true', zu, `Zug bis ${weg}`);
      // Die Marke des Zugs faellt mit dem Ende der Feder; bis dahin steht die Transition still.
      await until(() => !sheet.style.translate && !sheet.hasAttribute('data-sheet-drag'), `Zug bis ${weg}: das Blatt behaelt seinen Versatz`);
      if (!zu) one(app, '#more-btn').click();
    }
  });
});

test('#1801: unter reduzierter Bewegung blenden Grund und Tafel, nie der Dialog selbst', async () => {
  const { _fade } = await import('../public/components/modal/top-layer.ts');
  await withShell({}, ({ doc }) => {
    doc.body.insertAdjacentHTML('beforeend', '<dialog class="modal-overlay" open><div class="modal-overlay__scrim"></div><div class="modal-panel"></div></dialog>');
    const from = doc.animations.length;
    _fade(/** @type {any} */ (one(doc.body, 'dialog')), 1, 0);
    const played = /** @type {any[]} */ (doc.animations.slice(from));
    assert.deepEqual(played.map((a) => a.el.className), ['modal-overlay__scrim', 'modal-panel'], 'Deckkraft am Dialog macht ihn zur Backdrop Root');
    for (const a of played) assert.deepEqual([a.keyframes, a.timing.fill], [[{ opacity: 1 }, { opacity: 0 }], 'forwards']);
  });
});

// ------------------------------------------------------------------
// Theme, Kopf, Leerzustand
// ------------------------------------------------------------------

test('R18: der gewaehlte Theme-Wechsel blendet ueber die Wurzel, der Nachtwechsel der Wand nicht', async () => {
  const { applyChosenTheme } = await import('../public/shell/router/page-style.ts');
  const { enterWallMode } = await import('../public/utils/wall-mode.ts');
  await withShell({}, async ({ doc }) => {
    const html = /** @type {any} */ (doc.documentElement);
    /** @type {string[]} */
    const seen = [];
    /** @type {any} */ (doc).startViewTransition = (/** @type {any} */ arg) => {
      seen.push(`alt:${html.getAttribute('data-theme')}`);
      const done = Promise.resolve().then(typeof arg === 'function' ? arg : arg.update).then(() => { seen.push(`neu:${html.getAttribute('data-theme')}`); });
      return { updateCallbackDone: done, ready: done, finished: done, skipTransition() {} };
    };
    /** @type {any} */ (doc).visibilityState = 'visible';
    const store = new Map([['yuvomi-theme', 'light']]);
    const localStorage = { getItem: (/** @type {string} */ k) => store.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => store.set(k, String(v)), removeItem: (/** @type {string} */ k) => store.delete(k) };
    await withGlobals({ matchMedia: media(/^$/), localStorage, location: { pathname: '/', search: '', hash: '', href: 'http://localhost/' } }, async () => {
      html.setAttribute('data-theme', 'light');
      applyChosenTheme('dark');
      await settle();
      assert.deepEqual(seen, ['alt:light', 'neu:dark'], 'der sichtbare Wechsel laeuft nicht in der Blende');
      assert.equal(store.get('yuvomi-theme'), 'dark');
      seen.length = 0;
      html.setAttribute('data-theme', 'light');
      mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 10, 23, 30) });
      try { enterWallMode(); } finally { mock.timers.reset(); }
      assert.equal(html.getAttribute('data-theme'), 'dark', 'Reichweite: die Wand schaltet nachts um');
      await settle();
      assert.deepEqual(seen, [], 'die Wand blendet nachts');
    });
  });
});

test('Leerzustand: unter der Seitenblende spielt seine Einfahrt nicht noch einmal, sonst schon', async () => {
  const { emptyStateEl } = await import('../public/utils/empty-state.ts');
  await withShell({}, async ({ doc, app }) => {
    const html = /** @type {any} */ (doc.documentElement);
    const css = appCss();
    const played = (/** @type {string} */ cls) => {
      html.classList.toggle('page-swapping', cls === 'page-swapping');
      const el = /** @type {any} */ (emptyStateEl({ title: 'Nichts da' }));
      one(app, '#main-content').append(el);
      const run = el.style.animationName || css.value(el, 'animation', { env: DESKTOP })?.split(' ')[0];
      el.remove();
      return run;
    };
    assert.equal(played('page-swapping'), 'none', 'die Seitenblende ist sein Einblenden');
    assert.equal(played(''), 'empty-state-in');
  });
});

// ------------------------------------------------------------------
// Kacheln der Uebersicht
// ------------------------------------------------------------------

test('DW-P2-2: Kacheln und Raster gleiten auf --ease-out und den Dauer-Tokens - nie auf der Glasfeder', async () => {
  const { playGridShift, startTileFlip } = await import('../public/pages/dashboard/rebuild.ts');
  /** @type {Record<string, string>} */
  const tokens = { '--duration-lg': '251ms', '--duration-sm': '151ms', '--ease-out': 'cubic-bezier(0, 0, 0.1, 1)', '--ease-glass': 'cubic-bezier(9, 9, 9, 9)' };
  await withShell({}, ({ doc }) => withGlobals({ getComputedStyle: () => ({ getPropertyValue: (/** @type {string} */ name) => tokens[name] ?? '', borderTopLeftRadius: '0px' }) }, () => {
    const tile = doc.createElement('div');
    for (const [reduced, duration] of /** @type {const} */ ([[false, 251], [true, 151]])) {
      const from = doc.animations.length;
      startTileFlip(/** @type {any} */ ({ reduced, plans: [{ tile, dx: 10, dy: 0, dw: 0, dh: 0, radius: '0px' }] }));
      const [played] = /** @type {any[]} */ (doc.animations.slice(from));
      assert.deepEqual(played?.timing, { duration, easing: tokens['--ease-out'] }, reduced ? 'reduziert' : 'gleitend');
    }
    // Das Raster (Anpassen betreten und verlassen) laeuft im selben Takt.
    const root = doc.createElement('div');
    root.insertAdjacentHTML('beforeend', '<div id="dashboard-widget-grid"></div>');
    const from = doc.animations.length;
    playGridShift(/** @type {any} */ (root), one(root, '#dashboard-widget-grid').getBoundingClientRect().top + 40, { reduced: false });
    const [shift] = /** @type {any[]} */ (doc.animations.slice(from));
    assert.deepEqual(shift?.timing, { duration: 251, easing: tokens['--ease-out'] }, 'Raster');
  }));
});

// ------------------------------------------------------------------
// Der Router selbst. Zuletzt: er bleibt danach mit seinen Teilen verbunden.
// ------------------------------------------------------------------

test('jedes Sitzungsende am Router leert den Offline-Cache, das gemeldete wie das eigene', async () => {
  let cleared = 0;
  await withShell({}, async () => {
    // Der Router startet beim Laden: ein Server, der niemanden kennt, laesst ihn auf der Anmeldung stehen.
    const nobody = async () => ({ status: 401, ok: false, headers: { get: () => null, has: () => false }, json: async () => ({}) });
    await withGlobals({ fetch: nobody, __clearApiCache: () => { cleared += 1; } }, async () => {
      await import('../public/router.ts');
      const { clearSession } = await import('../public/shell/navigation.ts');
      await settle();
      cleared = 0;
      // Aufbau der Shell und Sitzungsende melden sich, bevor die Seite geht: nur mit dem ganzen Router zu pruefen.
      /** @type {string[]} */
      const said = [];
      for (const name of ['yuvomi:session-start', 'yuvomi:session-end']) G.window.addEventListener(name, () => said.push(name));
      const { renderAppShell } = await import('../public/shell/router/app-shell.ts');
      renderAppShell(G.document.createElement('div'));
      assert.deepEqual(said, ['yuvomi:session-start']);
      said.length = 0;
      clearSession();
      assert.equal(cleared, 1, 'die Seite beendet die Sitzung (Abmelden)');
      G.window.dispatchEvent({ type: 'auth:expired' });
      assert.equal(cleared, 2, 'der Server beendet sie (401)');
      assert.deepEqual(said, ['yuvomi:session-end', 'yuvomi:session-end']);
      await settle();
    });
  });
});
