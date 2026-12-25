/**
 * Tests: UX Utilities (stagger, vibrate)
 * Läuft im Node-Kontext - kein DOM verfügbar, daher nur Pure-Logic-Tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eachRule } from './css-rules.js';
import { pageSource, routerSource } from './page-files.js';
import { appSources } from './app-sources.js';
import { readFileSync } from './read-source.js';

// Minimales Window/Navigator-Mock für Node
const { stagger, vibrate, withBusy, scheduleUndoableDelete, wireSwipeToDismiss, wireCollapsingHeader, requestHeadCollapse, HEAD_COLLAPSE_EVENT, collapseOut, expandIn, watchNavCapsuleHeight, wireScrollFade, nextNavMinimized, NAV_MINIMIZE_DOWN, NAV_MINIMIZE_UP, bindNavMinimize, navPillGeometry, NAV_PILL_MAX_INNER, STAGGER_ROWS, durationToken, isImeComposing, drawIconsInSightOrder } = await (async () => {
  global.window = {
    matchMedia: () => /** @type {MediaQueryList} */ ({ matches: false }),
    addEventListener: () => {},
    yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast: () => {} })),
  };
  global.t = (k) => k;
  Object.defineProperty(global, 'navigator', {
    value: { vibrate: null },
    writable: true,
    configurable: true,
  });
  // The parts of the former utils/ux.js, as one object.
  const parts = await Promise.all([
    import('../public/utils/stagger.ts'),
    import('../public/utils/tactile.ts'),
    import('../public/utils/motion-tokens.ts'),
    import('../public/utils/collapse.ts'),
    import('../public/utils/chart-motion.ts'),
    import('../public/utils/undo-delete.ts'),
    import('../public/utils/scroll-fade.ts'),
    import('../public/utils/collapsing-header.ts'),
    import('../public/utils/dock-fold.ts'),
    import('../public/utils/swipe-dismiss.ts'),
    import('../public/utils/nav-minimize.ts'),
  ]);
  return Object.assign({}, ...parts);
})();

const dateStore = new Map();
global.localStorage = {
  getItem: (key) => dateStore.get(key) ?? null,
  setItem: (key, value) => dateStore.set(key, String(value)),
  removeItem: (key) => dateStore.delete(key),
};

const { parseDateInput, isDateInputValid, parseTimeInput, formatTimeInput } = await import('../public/i18n.js');

/** Eine Zeile, die ihre Animationen mitschreibt (stagger laeuft seit R19 ueber WAAPI). */
const animRow = (extra = {}) => {
  const el = { style: {}, calls: /** @type {{ keyframes: unknown; timing: Record<string, unknown> }[]} */ ([]), ...extra };
  el.animate = (keyframes, timing) => { el.calls.push({ keyframes, timing }); return { finished: Promise.resolve() }; };
  return el;
};

/*
 * WEB ANIMATIONS STATT TIMER-KETTE (Critique R19): je Zeile EINE Animation,
 * der Versatz ist ihr `delay`, `fill: 'backwards'` haelt sie bis zum Einsatz
 * unsichtbar. Nur der Startpunkt steht da - das Ziel ist das Stylesheet.
 * Kein Inline-Wert, kein Timer (vorher zwei setTimeout je Zeile).
 */
test('stagger: je Zeile eine Animation von opacity 0, mit Versatz als delay und ohne Inline-Wert', () => {
  const els = [animRow(), animRow(), animRow()];
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (els)), { delay: 30, duration: 200 });
  els.forEach((el, i) => {
    assert.equal(el.calls.length, 1, `Zeile ${i}: keine Animation`);
    const [{ keyframes, timing }] = el.calls;
    assert.deepEqual(keyframes, [{ opacity: 0, transform: 'translateY(8px)', offset: 0 }], 'nur der Start, das Ziel ist das Stylesheet');
    assert.equal(timing.delay, i * 30);
    assert.equal(timing.fill, 'backwards');
    assert.equal(timing.duration, 200);
    assert.equal(el.style.opacity, undefined, 'kein Inline-Wert');
  });
  const src = readFileSync(new URL('../public/utils/stagger.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export function stagger('));
  assert.doesNotMatch(body, /setTimeout\(/, 'stagger ist wieder eine Timer-Kette');
});

test('date inputs: accept slash, dot, and hyphen separators for DMY dates', () => {
  localStorage.setItem('yuvomi-date-format', 'dmy');
  assert.equal(parseDateInput('26/05/2026'), '2026-05-26');
  assert.equal(parseDateInput('26.05.2026'), '2026-05-26');
  assert.equal(parseDateInput('26-05-2026'), '2026-05-26');
  assert.equal(isDateInputValid('26-05-2026'), true);
});

test('date inputs: accept hyphen separators for YMD dates', () => {
  localStorage.setItem('yuvomi-date-format', 'ymd');
  assert.equal(parseDateInput('2026-5-6'), '2026-05-06');
  assert.equal(parseDateInput('2026/05/06'), '2026-05-06');
  assert.equal(parseDateInput('2026.05.06'), '2026-05-06');
});

test('task + recurrence date fields use the shared yuvomi-datepicker', () => {
  const tasksPage = pageSource('tasks');
  const rruleSource = readFileSync(new URL('../public/rrule-ui.ts', import.meta.url), 'utf8');
  // Freies Tippen (inkl. Trennzeichen, #442) lebt jetzt im Component; die
  // Formulare binden nur noch das gemeinsame Element ein.
  assert.match(tasksPage, /<yuvomi-datepicker type="date"[\s\S]*?name="start_date"/);
  assert.match(tasksPage, /<yuvomi-datepicker type="date"[\s\S]*?name="due_date"/);
  assert.match(tasksPage, /<yuvomi-datepicker type="time"[\s\S]*?name="due_time"/);
  assert.match(rruleSource, /<yuvomi-datepicker type="date"[\s\S]*?id="\$\{prefix\}-rrule-until"/);
  assert.doesNotMatch(tasksPage, /js-date-input|js-time-input/);
});

/*
 * DAS EINBLENDEN ENDET AUF DEM STYLESHEET, NICHT AUF EINEM INLINE-WERT.
 *
 * `stagger()` liess `opacity: 1`, `transform: translateY(0)` und die eigene
 * `transition` inline stehen. Das Inline-`opacity: 1` schlug jede Zustandsregel
 * der Zeile selbst: `.shopping-item--checked { opacity: 0.45 }` und
 * `.kanban-card--done { opacity: 0.6 }` griffen nur unter
 * prefers-reduced-motion (dort kehrt stagger frueh zurueck), sonst nie - zwei
 * Aussehen fuer denselben Zustand (Kontrastmessung nach dem HIG-Redesign,
 * #1230). Dasselbe Inline-Opacity hielt die Drag-Geister
 * (`.sortable-ghost { opacity: 0.4 }`) deckend.
 */
test('stagger: hinterlaesst nach dem Einblenden kein Inline-opacity, -transform oder -transition', async () => {
  const els = [{ style: {} }, { style: {} }, { style: {} }];
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (els)), { delay: 0, duration: 0 });
  await new Promise((r) => setTimeout(r, 40));
  els.forEach((el, i) => {
    assert.equal(el.style.opacity || '', '', `Element ${i}: Inline-opacity "${el.style.opacity}" ueberdeckt die Zustandsregeln der Zeile`);
    assert.equal(el.style.transform || '', '', `Element ${i}: Inline-transform "${el.style.transform}" bleibt stehen`);
    assert.equal(el.style.transition || '', '', `Element ${i}: Inline-transition "${el.style.transition}" ueberdeckt die Transitions des Stylesheets`);
  });
});

test('stagger: raeumt nur die eigenen Werte ab, nicht was inzwischen jemand anderes gesetzt hat', async () => {
  const el = { style: {} };
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ ([el])), { delay: 5, duration: 0 });
  // Eine Wischgeste setzt waehrend des Einblendens ihr eigenes transform.
  el.style.transform = 'translateX(-40px)';
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(el.style.transform, 'translateX(-40px)', 'stagger hat ein fremdes Inline-transform ueberschrieben');
});

test('stagger: tut nichts bei prefers-reduced-motion', () => {
  global.window.matchMedia = () => /** @type {MediaQueryList} */ ({ matches: true });
  const els = [{ style: {} }];
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (els)));
  assert.equal(els[0].style.opacity, undefined); // unverändert
  global.window.matchMedia = () => /** @type {MediaQueryList} */ ({ matches: false }); // reset
});

/*
 * DAS EINBLENDEN GEHOERT ZUM ERSTEN AUFBAU (Critique 2026-09-26, A3 P1-4).
 *
 * renderTaskList() rief stagger() bei jedem Neuzeichnen - nach dem Abhaken,
 * jedem Filter, jedem Tastendruck -, und die ganze Liste fuhr jedes Mal neu
 * ein. Die Zeilen sind nach dem Neuzeichnen neue Knoten; was bleibt, ist ihr
 * Traeger. Deshalb die Zeilen hier FRISCH je Aufruf, der Traeger derselbe.
 */
function fakeRows(host, n = 3) {
  return Array.from({ length: n }, () => animRow({ parentElement: host }));
}

test('stagger: blendet je Listentraeger nur beim ersten Aufbau ein, nicht bei jedem Neuzeichnen', () => {
  const host = { contains: () => true, parentElement: null };
  const first = fakeRows(host);
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (first)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host, delay: 0, duration: 0 })));
  assert.equal(first[0].calls.length, 1, 'Vorbedingung: der erste Aufbau blendet ein');
  const again = fakeRows(host);
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (again)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host, delay: 0, duration: 0 })));
  assert.equal(again[0].calls.length, 0,
    'das Neuzeichnen derselben Liste hat wieder eingeblendet - die Liste faehrt nach jedem Abhaken neu ein');
});

test('stagger: ohne host gilt der gemeinsame Vorfahr der Zeilen als Traeger', () => {
  const host = { contains: () => true, parentElement: null };
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (fakeRows(host))), { delay: 0, duration: 0 });
  const again = fakeRows(host);
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (again)), { delay: 0, duration: 0 });
  assert.equal(again[0].calls.length, 0, 'zweiter Aufruf am selben Vorfahr hat wieder eingeblendet');
});

test('stagger: ein Aufruf ohne Zeilen verbraucht den ersten Aufbau nicht (Skelett, Leerzustand)', () => {
  const host = { contains: () => true, parentElement: null };
  stagger([], /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host })));
  const rows = fakeRows(host);
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (rows)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host, delay: 0, duration: 0 })));
  assert.equal(rows[0].calls.length, 1, 'die erste echte Liste nach einem leeren Aufruf blendet nicht mehr ein');
});

test('stagger: ein neuer Traeger (Seite neu aufgebaut) blendet wieder ein', () => {
  const a = { contains: () => true, parentElement: null };
  const b = { contains: () => true, parentElement: null };
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (fakeRows(a))), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host: a, delay: 0, duration: 0 })));
  const rows = fakeRows(b);
  stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (rows)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host: b, delay: 0, duration: 0 })));
  assert.equal(rows[0].calls.length, 1);
});

/*
 * Jeder Aufrufer nennt seinen Traeger. Der Rueckfall (gemeinsamer Vorfahr)
 * trifft bei gruppierten Listen die Gruppe - und die ist nach jedem
 * Neuzeichnen neu, also blendete die Liste wieder bei jedem Aufruf ein.
 */
test('stagger: jeder Aufruf in public/ nennt seinen Listentraeger (host)', () => {
  const offenders = [];
  for (const file of appSources().map((f) => `public/${f}`)) {
    if (file.endsWith('utils/stagger.ts')) continue;
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/\bstagger\(/g)) {
      // Bis zur schliessenden Klammer des Aufrufs: Klammern zaehlen.
      let depth = 0; let end = m.index + 'stagger'.length;
      for (; end < src.length; end++) {
        if (src[end] === '(') depth++;
        else if (src[end] === ')' && --depth === 0) break;
      }
      const call = src.slice(m.index, end + 1);
      // `stagger()` ohne Argument ist kein Aufruf, sondern die Nennung in einem Kommentar.
      if (call === 'stagger()') continue;
      if (!/\bhost\b/.test(call)) offenders.push(`${file}: ${call.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
  }
  assert.deepEqual(offenders, [], `stagger() ohne host:\n${offenders.join('\n')}`);
});

test('collapseOut/expandIn: loesen ohne Animation sofort auf; unter reduzierter Bewegung wird nur geblendet', async () => {
  await collapseOut(/** @type {Parameters<typeof collapseOut>[0]} */ (/** @type {unknown} */ (null)));
  await expandIn({ style: {} });
  const prevGcs = global.getComputedStyle;
  global.getComputedStyle = () => /** @type {CSSStyleDeclaration} */ (/** @type {unknown} */ ({ getPropertyValue: () => '', opacity: '1' }));
  global.window.matchMedia = () => /** @type {MediaQueryList} */ ({ matches: true });
  const frames = [];
  const el = { style: {}, animate: (k) => { frames.push(...k); return { finished: Promise.resolve() }; } };
  try {
    await expandIn(el);
    // R20: nicht mehr hart, sondern eine Blende - weiter ohne Hoehe und Skalierung.
    assert.ok(frames.length > 0, 'unter prefers-reduced-motion erscheint die Zeile ohne Blende');
    assert.ok(frames.every((f) => Object.keys(f).every((k) => k === 'opacity')), 'unter prefers-reduced-motion zieht etwas auf oder skaliert');
    await collapseOut(/** @type {Parameters<typeof collapseOut>[0]} */ (/** @type {unknown} */ (el)));
  } finally {
    global.window.matchMedia = () => /** @type {MediaQueryList} */ ({ matches: false });
    global.getComputedStyle = prevGcs;
  }
  // R19: blenden statt springen - die Zeile geht per opacity, und was danach
  // gilt, ist die gehaltene geschlossene Form (ein Frame, keine Bewegung).
  const moving = frames.filter((f) => !('height' in f));
  assert.ok(moving.length > 0, 'unter reduzierter Bewegung blendet die Zeile nicht einmal aus');
  assert.ok(moving.every((f) => Object.keys(f).every((k) => k === 'opacity')), 'unter reduzierter Bewegung bewegt sich etwas');
});

/**
 * Einklappen und Aufziehen laufen auf der SYMMETRISCHEN Kurve `--ease-in-out`
 * (Runde 3, Entscheid 26.09.): `--ease-out` nahm 80 % der Hoehe in den ersten
 * 60ms, die Nachbarn sprangen hinterher - ein Ruck statt eines Nachrueckens.
 * Gemessen wird ueber den AUFRUF (collapseOut/expandIn mit gestubtem
 * `animate`), die Kurve selbst aus tokens.css (x1 + x2 = 1, y1 + y2 = 1).
 */
test('collapseOut/expandIn: Blende, Nachruecken und Aufziehen laufen auf der symmetrischen Kurve --ease-in-out', async () => {
  const tokens = { '--ease-out': 'cubic-bezier(0.16, 1, 0.3, 1)', '--ease-in-out': 'cubic-bezier(0.42, 0, 0.58, 1)', '--duration-lg': '250ms' };
  const docEl = {};
  const prevDoc = global.document;
  const prevGcs = global.getComputedStyle;
  global.document = /** @type {Document} */ (/** @type {unknown} */ ({ documentElement: docEl }));
  global.getComputedStyle = (node) => (node === docEl
    ? { getPropertyValue: (name) => tokens[name] ?? '' }
    : { opacity: '1', paddingTop: '4px', paddingBottom: '4px', marginTop: '0px', marginBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' });
  const easings = [];
  const el = {
    style: {},
    getBoundingClientRect: () => ({ height: 40 }),
    animate: (frames, opts) => { if (frames.length > 1 && !('height' in frames[1] && frames[0].height === frames[1].height)) easings.push(opts.easing); return { finished: Promise.resolve() }; },
  };
  try {
    await collapseOut(/** @type {Parameters<typeof collapseOut>[0]} */ (/** @type {unknown} */ (el)), { duration: 10 });
    await expandIn(el);
  } finally {
    global.document = prevDoc;
    global.getComputedStyle = prevGcs;
  }
  // Blende (collapseOut, Schritt 1) und Aufziehen; die gehaltene geschlossene
  // Form ist keine Bewegung und hat keine Kurve.
  assert.deepEqual(easings, [tokens['--ease-in-out'], tokens['--ease-in-out']]);

  const css = readFileSync(new URL('../public/styles/tokens.css', import.meta.url), 'utf8');
  const m = css.match(/--ease-in-out:\s*cubic-bezier\(([^)]*)\)/);
  assert.ok(m, 'tokens.css definiert --ease-in-out nicht als cubic-bezier');
  const [x1, y1, x2, y2] = m[1].split(',').map(Number);
  assert.ok(Math.abs(x1 + x2 - 1) < 1e-9 && Math.abs(y1 + y2 - 1) < 1e-9,
    `--ease-in-out ist nicht symmetrisch: ${m[1]}`);
});

// R19 (Critique 2026-10-16, "expandIn ohne Hoehenanimation"): das Element
// steht sofort in voller Hoehe und blendet per opacity/transform ein; die
// Nachbarn gleiten per FLIP nur mit transform. Gemessen am Aufruf: kein
// Keyframe mit Hoehe oder Abstand, und die Nachbarn bekommen eine
// translate-Animation aus der Lage OHNE das Element (display: none).
test('expandIn R19: keine Hoehenanimation - Blende am Element, FLIP an den Nachbarn', async () => {
  const prevGcs = global.getComputedStyle;
  const prevDoc = global.document;
  global.document = /** @type {Document} */ (/** @type {unknown} */ ({ documentElement: {}, body: {} }));
  global.getComputedStyle = () => /** @type {CSSStyleDeclaration} */ (/** @type {unknown} */ ({ getPropertyValue: () => '', opacity: '1', overflowY: 'visible' }));
  const calls = [];
  const parent = { nextElementSibling: null, parentElement: null };
  const el = { style: {}, isConnected: true, parentElement: parent, animate: (k, o) => { calls.push({ who: 'el', k, o }); return { finished: Promise.resolve() }; } };
  let hiddenWhileMeasured = null;
  const neighbour = {
    style: {},
    nextElementSibling: null,
    getBoundingClientRect: () => {
      if (hiddenWhileMeasured === null) hiddenWhileMeasured = el.style.display === 'none';
      return { left: 0, top: el.style.display === 'none' ? 100 : 140, width: 300, height: 40 };
    },
    animate: (k, o) => { calls.push({ who: 'n', k, o }); return { finished: Promise.resolve(), cancel() {} }; },
    getAnimations: () => [],
  };
  el.nextElementSibling = neighbour;
  try {
    await expandIn(el, { duration: 10 });
  } finally {
    global.getComputedStyle = prevGcs;
    global.document = prevDoc;
  }
  const layoutKeys = ['height', 'paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'borderTopWidth', 'borderBottomWidth'];
  const own = calls.filter((c) => c.who === 'el');
  assert.equal(own.length, 1, 'eine Animation am Element');
  assert.ok(own[0].k.every((f) => Object.keys(f).every((key) => !layoutKeys.includes(key))), `keine Hoehe/Abstaende: ${JSON.stringify(own[0].k)}`);
  assert.equal(own[0].k[0].opacity, 0, 'blendet von 0 ein');
  assert.equal(hiddenWhileMeasured, true, 'die alte Lage der Nachbarn ist die ohne das Element');
  assert.equal(el.style.display, undefined, 'das Element steht danach wie vorher (kein display-Rest)');
  const glide = calls.filter((c) => c.who === 'n');
  assert.ok(glide.length >= 1, 'die Nachbarn gleiten');
  assert.ok(glide.every((c) => c.k.every((f) => Object.keys(f).every((key) => key === 'transform' || key === 'offset' || key === 'composite'))),
    `Nachbarn nur per transform: ${JSON.stringify(glide.map((c) => c.k))}`);
});

test('vibrate: tut nichts wenn API nicht vorhanden', () => {
  Object.defineProperty(global, 'navigator', { value: { vibrate: null }, writable: true, configurable: true });
  assert.doesNotThrow(() => vibrate(10));
});

// ---------------------------------------------------------------------------
// withBusy - Fokus-Rückgabe nach einer asynchronen Aktion (#534-Audit).
// `disabled` entzieht dem fokussierten Element den Fokus; ohne Rückgabe landet
// die Tastatur nach jedem Toggle wieder am Seitenanfang.
// ---------------------------------------------------------------------------

/** Minimales Control-Mock, das die relevanten DOM-Effekte nachbildet. */
function makeControl({ connected = true } = {}) {
  const classes = new Set();
  const attrs = new Map();
  const control = {
    isConnected: connected,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      has: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
    getAttribute: (k) => attrs.get(k) ?? null,
    focus: () => { global.document.activeElement = control; },
  };
  // Wie im Browser: disabled = true nimmt dem fokussierten Element den Fokus.
  let disabled = false;
  Object.defineProperty(control, 'disabled', {
    get: () => disabled,
    set: (value) => {
      disabled = value;
      if (value && global.document.activeElement === control) {
        global.document.activeElement = { tag: 'body' };
      }
    },
  });
  return control;
}

test('withBusy: gibt den Fokus nach der Aktion an das Control zurück', async () => {
  global.document = /** @type {Document} */ (/** @type {unknown} */ ({ activeElement: null }));
  const control = makeControl();
  global.document.activeElement = control;

  await withBusy(/** @type {Parameters<typeof withBusy>[0]} */ (/** @type {unknown} */ (control)), async () => {
    assert.equal(control.disabled, true, 'während der Aktion gesperrt');
    assert.equal(control.getAttribute('aria-busy'), 'true', 'aria-busy gesetzt');
    assert.notEqual(global.document.activeElement, control, 'disabled entzieht den Fokus');
  });

  assert.equal(control.disabled, false, 'danach wieder bedienbar');
  assert.equal(control.getAttribute('aria-busy'), null, 'aria-busy entfernt');
  assert.equal(global.document.activeElement, control, 'Fokus zurück auf dem Control');
});

test('withBusy: stiehlt keinen Fokus, wenn das Control ihn vorher nicht hatte', async () => {
  global.document = { activeElement: { tag: 'other' } };
  const control = makeControl();
  await withBusy(/** @type {Parameters<typeof withBusy>[0]} */ (/** @type {unknown} */ (control)), async () => {});
  assert.notEqual(global.document.activeElement, control);
});

test('withBusy: kein focus() auf abgehängten Controls (Re-Render)', async () => {
  global.document = /** @type {Document} */ (/** @type {unknown} */ ({ activeElement: null }));
  const control = makeControl({ connected: false });
  global.document.activeElement = control;
  await withBusy(/** @type {Parameters<typeof withBusy>[0]} */ (/** @type {unknown} */ (control)), async () => {});
  assert.notEqual(global.document.activeElement, control, 'abgehängtes Control bekommt keinen Fokus');
});

test('withBusy: räumt Lade-Klasse und Sperre auch im Fehlerfall auf', async () => {
  global.document = /** @type {Document} */ (/** @type {unknown} */ ({ activeElement: null }));
  const control = makeControl();
  await assert.rejects(
    () => withBusy(/** @type {Parameters<typeof withBusy>[0]} */ (/** @type {unknown} */ (control)), async () => { throw new Error('boom'); }, { loadingClass: 'btn--loading' }),
    /boom/,
  );
  assert.equal(control.disabled, false);
  assert.equal(control.classList.has('btn--loading'), false);
  assert.equal(control.getAttribute('aria-busy'), null);
});

test('withBusy: reicht den Rückgabewert der Aktion durch', async () => {
  global.document = /** @type {Document} */ (/** @type {unknown} */ ({ activeElement: null }));
  const control = makeControl();
  assert.equal(await withBusy(/** @type {Parameters<typeof withBusy>[0]} */ (/** @type {unknown} */ (control)), async () => 42), 42);
});

test('vibrate: ruft navigator.vibrate auf wenn vorhanden', () => {
  let called = null;
  Object.defineProperty(global, 'navigator', { value: { vibrate: (p) => { called = p; } }, writable: true, configurable: true });
  vibrate(15);
  assert.equal(called, 15);
});

test('readable text color selects a WCAG-safe ink for arbitrary card colors', async () => {
  const utilityUrl = new URL('../public/utils/color.ts', import.meta.url);
  assert.equal(existsSync(utilityUrl), true, 'expected a shared color contrast utility');

  const { getReadableTextColor } = await import(utilityUrl);
  assert.equal(getReadableTextColor('#F97316'), 'var(--color-ink-on-bright)');
  assert.equal(getReadableTextColor('#10B981'), 'var(--color-ink-on-bright)');
  assert.equal(getReadableTextColor('#6B7280'), 'var(--color-text-on-accent)');
  assert.equal(getReadableTextColor('#111827'), 'var(--color-text-on-accent)');
  assert.equal(getReadableTextColor('#FFFFFF'), 'var(--color-ink-on-bright)');
});

// Löschen mit Undo läuft ausschließlich über scheduleUndoableDelete: der
// Server-Delete wird bis zum Ablauf des Undo-Fensters zurückgehalten und bei
// pagehide per keepalive nachgereicht. Die frühere deleteWithUndo-API löschte
// sofort und überließ das Zurückholen dem Aufrufer — in Birthdays stellte das
// Undo nur den lokalen State wieder her, der Eintrag war serverseitig weg.
// Die Invariante, an der der alte Birthdays-Pfad scheiterte: dort lief der
// Server-Delete sofort und „Rückgängig" stellte nur den lokalen State her —
// der Eintrag kam sichtbar zurück und war beim nächsten Reload trotzdem weg.
test('scheduleUndoableDelete: Undo verhindert den Server-Delete', async () => {
  let committed = false;
  let restored = false;
  let capturedUndo = null;
  global.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast: (_msg, _type, _duration, undoFn) => { capturedUndo = undoFn; } }));

  scheduleUndoableDelete({
    message: 'Gelöscht',
    duration: 40,
    commit: async () => { committed = true; },
    restore: () => { restored = true; },
  });

  assert.ok(capturedUndo, 'der Undo-Toast muss eine Rückgängig-Aktion tragen');
  capturedUndo();
  await new Promise((resolve) => setTimeout(resolve, 90));

  assert.equal(committed, false, 'nach Undo darf kein DELETE an den Server gehen');
  assert.equal(restored, true, 'die UI muss zurückgesetzt werden');
});

test('scheduleUndoableDelete: ohne Undo läuft der Delete nach dem Fenster', async () => {
  let committed = false;
  let keepaliveFlag = null;
  global.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast: () => {} }));

  scheduleUndoableDelete({
    message: 'Gelöscht',
    duration: 20,
    commit: async ({ keepalive }) => { committed = true; keepaliveFlag = keepalive; },
  });

  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(committed, true, 'ohne Undo muss der Delete nach Ablauf des Fensters laufen');
  assert.equal(keepaliveFlag, false, 'der reguläre Commit läuft ohne keepalive');
});

test('scheduleUndoableDelete: pagehide-Fehler kann den optimistischen Zustand einmalig zurücksetzen', { timeout: 5000 }, async () => {
  const previousWindow = global.window;
  const listeners = new Map();
  let capturedUndo = null;
  global.window = {
    matchMedia: () => /** @type {MediaQueryList} */ ({ matches: false }),
    addEventListener: (type, handler) => { listeners.set(type, handler); },
    yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({
      showToast: (_message, _type, _duration, undo) => { capturedUndo = undo; },
    })),
  };

  try {
    const moduleUrl = new URL('../public/utils/undo-delete.ts', import.meta.url);
    moduleUrl.searchParams.set('pagehide-folder-test', String(Date.now()));
    const { scheduleUndoableDelete: freshSchedule } = await import(moduleUrl);
    const failure = new Error('keepalive failed');
    let restoreCount = 0;
    let restoredError = null;
    let resolveRestored;
    const restored = new Promise((resolve) => { resolveRestored = resolve; });

    freshSchedule({
      message: 'Gelöscht',
      duration: 10_000,
      restoreOnKeepaliveError: true,
      commit: async ({ keepalive }) => {
        assert.equal(keepalive, true);
        throw failure;
      },
      restore: (err) => {
        restoreCount += 1;
        restoredError = err;
        resolveRestored();
      },
    });

    assert.ok(listeners.get('pagehide'), 'der pagehide-Flush muss registriert sein');
    listeners.get('pagehide')();
    await restored;
    capturedUndo?.();

    assert.equal(restoreCount, 1, 'pagehide und ein späterer Undo-Klick dürfen nicht doppelt restoren');
    assert.equal(restoredError, failure);
  } finally {
    global.window = previousWindow;
  }
});

test('scheduleUndoableDelete: regulärer Commit-Fehler wird einmalig zurückgesetzt und gemeldet', { timeout: 5000 }, async () => {
  const previousWindow = global.window;
  const listeners = new Map();
  let capturedUndo = null;
  global.window = {
    matchMedia: () => /** @type {MediaQueryList} */ ({ matches: false }),
    addEventListener: (type, handler) => { listeners.set(type, handler); },
    yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({
      showToast: (_message, _type, _duration, undo) => { capturedUndo = undo; },
    })),
  };

  try {
    const moduleUrl = new URL('../public/utils/undo-delete.ts', import.meta.url);
    moduleUrl.searchParams.set('timeout-failure-test', String(Date.now()));
    const { scheduleUndoableDelete: freshSchedule } = await import(moduleUrl);
    const failure = new Error('regular commit failed');
    let restoreCount = 0;
    let restoredError = null;
    let resolveRestored;
    const restored = new Promise((resolve) => { resolveRestored = resolve; });

    freshSchedule({
      message: 'Gelöscht',
      duration: 5,
      commit: async ({ keepalive }) => {
        assert.equal(keepalive, false);
        throw failure;
      },
      restore: (err) => {
        restoreCount += 1;
        restoredError = err;
        resolveRestored();
      },
    });

    await restored;
    capturedUndo?.();
    listeners.get('pagehide')?.();
    await Promise.resolve();

    assert.equal(restoreCount, 1, 'Timeout, Undo und pagehide dürfen nicht doppelt restoren');
    assert.equal(restoredError, failure, 'der Aufrufer braucht denselben Fehler für den globalen Toast');
  } finally {
    global.window = previousWindow;
  }
});

test('scheduleUndoableDelete ist das einzige Undo-Löschmuster', () => {
  const ux = readFileSync(new URL('../public/utils/undo-delete.ts', import.meta.url), 'utf8');
  assert.ok(
    ux.includes('export function scheduleUndoableDelete'),
    'scheduleUndoableDelete muss die kanonische Undo-Lösch-API bleiben',
  );
  assert.ok(
    !ux.includes('deleteWithUndo'),
    'deleteWithUndo löscht sofort und ist ersatzlos entfernt — nicht wieder einführen',
  );

  // Aufruf oder Import — erklärende Kommentare dürfen den alten Namen nennen.
  const usage = /deleteWithUndo\s*\(|import\s*\{[^}]*\bdeleteWithUndo\b/;
  const offenders = appSources().filter((file) => usage.test(readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')));
  assert.deepEqual(offenders, [], 'deleteWithUndo darf nirgends mehr verwendet werden');
});

test('parseTimeInput: bare hour (24 h) expands to HH:00', () => {
  localStorage.setItem('yuvomi-time-format', '24h');
  assert.equal(parseTimeInput('15'), '15:00');
  assert.equal(parseTimeInput('9'),  '09:00');
  assert.equal(parseTimeInput('0'),  '00:00');
  assert.equal(parseTimeInput('23'), '23:00');
});

test('parseTimeInput: bare hour out-of-range returns empty string', () => {
  localStorage.setItem('yuvomi-time-format', '24h');
  assert.equal(parseTimeInput('24'), '');
  assert.equal(parseTimeInput('99'), '');
});

test('formatTimeInput: bare hour (12 h) formats with AM/PM', () => {
  localStorage.setItem('yuvomi-time-format', '12h');
  assert.equal(formatTimeInput('9'),  '9:00 AM');
  assert.equal(formatTimeInput('15'), '3:00 PM');
  localStorage.setItem('yuvomi-time-format', '24h');
});

test('parseDateInput: 8 raw digits (DMY)', () => {
  localStorage.setItem('yuvomi-date-format', 'dmy');
  assert.equal(parseDateInput('09062026'), '2026-06-09');
  assert.equal(parseDateInput('01012000'), '2000-01-01');
});

test('parseDateInput: 8 raw digits (MDY)', () => {
  localStorage.setItem('yuvomi-date-format', 'mdy');
  assert.equal(parseDateInput('09062026'), '2026-09-06');
});

test('parseDateInput: 8 raw digits (YMD)', () => {
  localStorage.setItem('yuvomi-date-format', 'ymd');
  assert.equal(parseDateInput('20260609'), '2026-06-09');
});

test('parseDateInput: 8 raw digits — invalid date returns empty string', () => {
  localStorage.setItem('yuvomi-date-format', 'dmy');
  assert.equal(parseDateInput('99992026'), '');
  assert.equal(parseDateInput('00000000'), '');
});

// --------------------------------------------------------
// Wischen zum Verwerfen (#821)
// --------------------------------------------------------

/* WARUM DIESE GESTE EINEN TEST BRAUCHT UND NICHT NUR EINEN BLICK:
 * Sie war app-weit kaputt, sah dabei aber heil aus. Der Toast trug seinen
 * „Rückgängig"-Knopf, der Knopf trug seinen Handler - nur erreichte ihn kein
 * Mausklick mehr, weil der Zeiger schon beim `pointerdown` eingefangen wurde
 * und der `click` damit ans einfangende Element ging. Per Tastatur und per
 * Touch löste derselbe Knopf weiterhin aus, also blieb der Bruch unter jeder
 * flüchtigen Prüfung. Gemessen an echtem Chrome, hier festgehalten. */

function swipeStub() {
  const handlers = {};
  const el = {
    style: {},
    captured: /** @type {unknown[]} */ ([]),
    addEventListener: (name, fn) => { (handlers[name] ??= []).push(fn); },
    setPointerCapture: (id) => { el.captured.push(id); },
  };
  const fire = (name, props = {}) => {
    for (const fn of handlers[name] ?? []) fn({ button: 0, pointerId: 1, clientX: 0, ...props });
  };
  return { el, fire };
}

test('wireSwipeToDismiss: blosses Drüberfahren verschiebt nichts', () => {
  const { el, fire } = swipeStub();
  wireSwipeToDismiss(/** @type {Parameters<typeof wireSwipeToDismiss>[0]} */ (/** @type {unknown} */ (el)), { onDismiss: () => {} });

  // Maus fährt über den Toast, ohne gedrückt zu sein: die Falle war, dass der
  // Startpunkt noch auf 0 stand und der Toast damit um die halbe Fensterbreite
  // wegrutschte - unsichtbar (opacity 0), bevor der Zeiger seinen Knopf erreichte.
  fire('pointermove', { clientX: 787 });

  assert.equal(el.style.transform, undefined, 'ohne gedrückte Taste darf sich nichts verschieben');
  assert.equal(el.style.opacity, undefined, 'ohne gedrückte Taste darf nichts ausgeblendet werden');
});

test('wireSwipeToDismiss: ein Klick fängt den Zeiger nicht ein', () => {
  const { el, fire } = swipeStub();
  let dismissed = false;
  wireSwipeToDismiss(/** @type {Parameters<typeof wireSwipeToDismiss>[0]} */ (/** @type {unknown} */ (el)), { onDismiss: () => { dismissed = true; } });

  fire('pointerdown', { clientX: 100 });
  fire('pointermove', { clientX: 104 }); // innerhalb der Klick-Toleranz
  fire('pointerup', { clientX: 104 });

  assert.deepEqual(el.captured, [], 'unterhalb der Wisch-Schwelle darf kein Pointer-Capture gesetzt werden');
  assert.equal(dismissed, false, 'ein Klick verwirft nicht');
});

test('wireSwipeToDismiss: aus dem Druck wird eine Wischgeste', () => {
  const { el, fire } = swipeStub();
  let dismissed = false;
  wireSwipeToDismiss(/** @type {Parameters<typeof wireSwipeToDismiss>[0]} */ (/** @type {unknown} */ (el)), { onDismiss: () => { dismissed = true; } });

  fire('pointerdown', { clientX: 100 });
  fire('pointermove', { clientX: 130 });
  assert.deepEqual(el.captured, [1], 'jenseits der Toleranz wird der Zeiger genau einmal eingefangen');
  assert.equal(el.style.transform, 'translateX(30px)');

  fire('pointermove', { clientX: 160 });
  assert.deepEqual(el.captured, [1], 'ein zweites Capture wäre überflüssig');

  fire('pointerup', { clientX: 160 });
  assert.equal(dismissed, true, 'jenseits der Schwelle wird verworfen');
  assert.equal(el.style.transform, '', 'der Versatz wird zurückgenommen');
  assert.equal(el.style.opacity, '');
});

test('wireSwipeToDismiss: ein zu kurzer Wisch federt zurück', () => {
  const { el, fire } = swipeStub();
  let dismissed = false;
  wireSwipeToDismiss(/** @type {Parameters<typeof wireSwipeToDismiss>[0]} */ (/** @type {unknown} */ (el)), { onDismiss: () => { dismissed = true; } });

  fire('pointerdown', { clientX: 100 });
  fire('pointermove', { clientX: 125 }); // über die Toleranz, unter der Schwelle
  fire('pointerup', { clientX: 125 });

  assert.equal(dismissed, false, 'unter der Schwelle bleibt der Toast stehen');
  assert.equal(el.style.transform, '', 'der Versatz wird zurückgenommen');
});

test('wireSwipeToDismiss: ein abgebrochener Zeiger lässt nichts verschoben zurück', () => {
  const { el, fire } = swipeStub();
  wireSwipeToDismiss(/** @type {Parameters<typeof wireSwipeToDismiss>[0]} */ (/** @type {unknown} */ (el)), { onDismiss: () => {} });

  // Übernimmt der Browser die Geste als Bildlauf, kommt `pointercancel` statt
  // `pointerup` - ohne diesen Pfad bliebe der Toast halbtransparent hängen.
  fire('pointerdown', { clientX: 100 });
  fire('pointermove', { clientX: 140 });
  fire('pointercancel');

  assert.equal(el.style.transform, '', 'nach dem Abbruch steht der Toast wieder gerade');
  assert.equal(el.style.opacity, '');

  fire('pointermove', { clientX: 400 });
  assert.equal(el.style.transform, '', 'der abgebrochene Druck zählt nicht weiter');
});

test('wireSwipeToDismiss: die Sekundärtaste startet keine Geste', () => {
  const { el, fire } = swipeStub();
  wireSwipeToDismiss(/** @type {Parameters<typeof wireSwipeToDismiss>[0]} */ (/** @type {unknown} */ (el)), { onDismiss: () => {} });

  fire('pointerdown', { clientX: 100, button: 2 });
  fire('pointermove', { clientX: 200 });

  assert.equal(el.style.transform, undefined, 'ein Rechtsklick ist keine Wischgeste');
});

test('der Toast überlässt die waagerechte Geste dem Script', () => {
  // Gegenstück zum Handler: ohne `touch-action` hält der Browser sich die
  // Deutung offen, übernimmt den waagerechten Wisch als Bildlauf und beendet
  // den Zeiger mit `pointercancel` - auf dem Telefon war der Wisch damit nie
  // auslösbar (gemessen in Chrome mit Touch-Emulation).
  const css = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const toastRule = [...eachRule(css)].find(
    (r) => r.selector === '.toast' && r.at.length === 0,
  );
  assert.ok(toastRule, '.toast muss eine Basisregel in layout.css haben');
  assert.match(
    toastRule.body,
    /touch-action:\s*pan-y/,
    '.toast braucht touch-action: pan-y, sonst frisst der Bildlauf die Wischgeste',
  );
});

test('showToast verdrahtet die Geste über den geteilten Helfer', () => {
  // Der Inline-Zwilling im Router war die Fassung mit den zwei Fallen. Bleibt
  // er weg, kann er sie nicht ein zweites Mal einsammeln.
  // showToast lebt seit 2026-09-28 in utils/toast-show.ts (Frist mit Pause);
  // der Router reicht sie nur weiter. Beide duerfen keinen Zwilling halten.
  const router = routerSource();
  const toastShow = readFileSync(new URL('../public/utils/toast-show.ts', import.meta.url), 'utf8');
  assert.match(router, /import \{ showToast(?:, \w+)* \} from '\/utils\/toast-show\.(?:js|ts)'/,
    'der Router muss showToast aus utils/toast-show.ts beziehen, sonst lebt ein Zwilling');
  assert.ok(
    toastShow.includes('wireSwipeToDismiss(toast'),
    'der Toast muss die Geste aus utils/swipe-dismiss.ts beziehen',
  );
  for (const [name, src] of [['router.js', router], ['utils/toast-show.ts', toastShow]]) {
    assert.ok(
      !src.includes('setPointerCapture'),
      `${name} darf keinen eigenen Wisch-Zwilling mit Pointer-Capture halten`,
    );
  }
});

/* DER KOPF KLAPPT NUR AUF EINEN SCROLL, DEN DER NUTZER FUEHRT (Re-Kritik
 * Kalender 2026-09-25, P2). Woche und Tag stellen ihr Raster beim Rendern auf
 * „jetzt"; gewertet wie ein Nutzer-Scroll, klappte der Tipp auf „Tag" den
 * Titel ein und zog die Ansichts-Tabs mobil von y 105 auf y 60. Die Attrappe
 * baut die gedeckelte Architektur nach: Shell (scrollt) > Modul-Root
 * (overflow hidden, traegt den Lauscher) > Kopf mit zwei Zeilen + innerer
 * Port. */
function collapsingStub() {
  class FakeEl {
    constructor(name, { overflowY = 'visible', rect = null } = {}) {
      this.name = name;
      this.cs = { overflowY, paddingBlockStart: '0', paddingInlineStart: '0', paddingInlineEnd: '0', columnGap: '0' };
      this.rect = rect;
      this.children = [];
      this.parentElement = null;
      this.dataset = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.handlers = {};
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this.clientHeight = 0;
      this.scrollWidth = 0;
      this.clientWidth = 360;
      const set = new Set();
      this.classList = {
        add: (...c) => c.forEach((x) => set.add(x)),
        remove: (...c) => c.forEach((x) => set.delete(x)),
        toggle: (c, on) => { if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c); },
        contains: (c) => set.has(c),
      };
    }
    append(...kids) { for (const k of kids) { k.parentElement = this; this.children.push(k); } return this; }
    contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
    querySelector() { return null; }
    addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
    removeEventListener() {}
    getBoundingClientRect() { const r = this.rect ?? { top: 0, bottom: 0 }; return { ...r, height: r.bottom - r.top, width: 100 }; }
    getClientRects() { return this.rect ? [this.rect] : []; }
    get offsetParent() { return this.rect ? this.parentElement : null; }
    get nextElementSibling() { const sib = this.parentElement?.children ?? []; return sib[sib.indexOf(this) + 1] ?? null; }
    get isConnected() { return true; }
  }
  const saved = {};
  for (const k of ['Element', 'getComputedStyle', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver']) saved[k] = global[k];
  global.Element = FakeEl;
  // Ohne Element (die Wurzel fuer Tokens wie --duration-md): keine Werte, die Rueckfaelle gelten.
  global.getComputedStyle = (el) => el?.cs ?? { getPropertyValue: () => '' };
  global.ResizeObserver = class { observe() {} disconnect() {} };
  global.MutationObserver = class { observe() {} disconnect() {} };
  global.IntersectionObserver = class { observe() {} disconnect() {} };
  const restore = () => { for (const [k, v] of Object.entries(saved)) global[k] = v; };

  const shell = new FakeEl('shell', { overflowY: 'auto' });
  const root = new FakeEl('root', { overflowY: 'hidden' });
  const toolbar = new FakeEl('toolbar', { rect: { top: 0, bottom: 90 } });
  const titleRow = new FakeEl('title', { rect: { top: 0, bottom: 40 } });
  const tab = new FakeEl('tab', { rect: { top: 50, bottom: 90 } });
  toolbar.append(titleRow, tab);
  const port = new FakeEl('port', { overflowY: 'auto' });
  const cell = new FakeEl('cell');
  port.append(cell);
  port.scrollHeight = 1600;
  port.clientHeight = 500;
  shell.append(root);
  root.append(toolbar, port);
  const fire = (type, target) => { for (const fn of root.handlers[type] ?? []) fn({ target }); };
  const scrollTo = (p, top) => { p.scrollTop = top; fire('scroll', p); };
  return { FakeEl, root, toolbar, tab, port, cell, fire, scrollTo, restore };
}

test('wireCollapsingHeader: ein Scroll, den die Seite selbst setzt, klappt den Kopf nicht ein', () => {
  const s = collapsingStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.ok(s.toolbar.classList.contains('page-toolbar--capped'), 'Attrappe muss die gedeckelte Architektur ergeben');
    // Der Tipp auf den Tab liegt im Kopf, danach stellt die Seite „jetzt" ein.
    s.fire('pointerdown', s.tab);
    s.scrollTo(s.port, 424);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false,
      'der Scroll auf „jetzt" ist keine Nutzergeste und darf die Tabs nicht verschieben');
    // Ganz ohne Geste (erster Render) ebenso.
    s.scrollTo(s.port, 500);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false);
  } finally { s.restore(); }
});

// R24 S12 (Critique G3-Quer-P2-2, G4-Budget-P3-8): ein Scroll, den keine
// Geste fuehrt, an einem ausgeklappten Kopf entscheidet nichts - er misst
// nichts. Vorher las jedes Ereignis zuerst scrollHeight/clientHeight und damit
// ein erzwungenes Layout (Vorrat 155 ms, Abos 139 ms bei 4x CPU).
test('wireCollapsingHeader R24: ein Scroll ohne Geste am ausgeklappten Kopf liest kein Layout', () => {
  const s = collapsingStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    let reads = 0;
    let height = 1600;
    Object.defineProperty(s.port, 'scrollHeight', { get: () => { reads += 1; return height; }, set: (v) => { height = v; }, configurable: true });
    s.scrollTo(s.port, 300);
    s.scrollTo(s.port, 600);
    assert.equal(reads, 0, 'ohne Geste und ausgeklappt: keine Messung');
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false);
    s.fire('touchstart', s.cell);
    s.scrollTo(s.port, 640);
    assert.ok(reads > 0, 'mit Geste wird gemessen');
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'und eingeklappt wie zuvor');
  } finally { s.restore(); }
});

test('wireCollapsingHeader: der Nutzer-Scroll klappt weiter ein und aus', () => {
  const s = collapsingStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.cell);
    s.scrollTo(s.port, 120);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'Wisch im Port klappt ein');
    s.scrollTo(s.port, 0);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false, 'zurueck oben klappt aus');
    s.fire('wheel', s.port);
    s.scrollTo(s.port, 200);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'Mausrad/Scrollbalken im Port klappt ein');
  } finally { s.restore(); }
});

// R20 (Re-Critique 2026-10-17 a6 P2): der Kopf klappte in EINEM Frame um, der
// Inhalt darunter sprang (CLS 0,06 in Kalender und Budget). Jetzt haelt ein
// Inline-transform den Port im Umschalt-Frame an seiner alten Lage, und zwei
// Frames spaeter gleitet er per Animation an die neue.
test('wireCollapsingHeader R20: der Inhalt unter dem Kopf springt nicht, er gleitet', () => {
  const s = collapsingStub();
  const frames = [];
  const savedRaf = global.requestAnimationFrame;
  global.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  try {
    // Eingeklappt ist der Kopf 50px kuerzer, der Port steht entsprechend hoeher.
    Object.defineProperty(s.port, 'rect', {
      get: () => (s.toolbar.classList.contains('is-collapsed') ? { top: 40, bottom: 540, left: 0 } : { top: 90, bottom: 590, left: 0 }),
      set: () => {},
    });
    const calls = [];
    s.port.animate = (keyframes) => { calls.push(keyframes); return { ready: Promise.resolve() }; };
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.cell);
    s.scrollTo(s.port, 120);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true);
    assert.equal(s.port.style.transform, 'translate(0px, 50px)', 'der Port steht im Umschalt-Frame nicht an seiner alten Lage - der Inhalt springt');
    assert.equal(calls.length, 0, 'die Animation startet nicht vor dem gemalten Halt (die Messung zaehlte den Sprung)');
    frames.shift()();
    frames.shift()();
    assert.deepEqual(calls[0], [{ transform: 'translate(0px, 50px)' }, { transform: 'none' }], 'der Port gleitet nicht von der alten an die neue Lage');
  } finally {
    global.requestAnimationFrame = savedRaf;
    s.restore();
  }
});

// R21 S7: der Browser legt einen Bruchteil gerundet ab (-147.1875px ->
// -147.188px). Gegen das geschriebene Literal verglichen gab die Freigabe den
// Haltewert nie frei - die Reiter der Haushaltshilfe standen nach dem Andocken
// dauerhaft 147px zu weit links, unter dem angedockten Titel.
test('wireCollapsingHeader R21: ein Versatz mit Bruchteil wird nach dem Gleiten freigegeben', async () => {
  const s = collapsingStub();
  const frames = [];
  const savedRaf = global.requestAnimationFrame;
  global.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  try {
    Object.defineProperty(s.port, 'rect', {
      get: () => (s.toolbar.classList.contains('is-collapsed') ? { top: 40, bottom: 540, left: 0 } : { top: 90.4375, bottom: 590, left: 0 }),
      set: () => {},
    });
    let stored = '';
    // Wie der Browser: Zahlen auf drei Stellen gerundet abgelegt.
    Object.defineProperty(s.port.style, 'transform', {
      get: () => stored,
      set: (v) => { stored = String(v).replace(/-?\d+\.\d+/g, (n) => String(Math.round(Number(n) * 1000) / 1000)); },
      configurable: true,
    });
    s.port.animate = () => ({ ready: Promise.resolve() });
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.cell);
    s.scrollTo(s.port, 120);
    assert.equal(s.port.style.transform, 'translate(0px, 50.438px)', 'Attrappe muss den gerundeten Haltewert ablegen');
    frames.shift()();
    frames.shift()();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(s.port.style.transform, '', 'nach dem Start der Animation steht kein Haltewert mehr');
  } finally {
    global.requestAnimationFrame = savedRaf;
    s.restore();
  }
});

// R22-F (F1 Punkt 4): der FLIP hielt nur die direkten Kinder des Kopfes. Beim
// Einklappen rueckt aber auch IN einer Zeile etwas - im Kalender der Zeitraum
// (x 64 -> 16) und die Ansichtswahl (x 282 -> 186), zwei, drei Ebenen tief:
// gemessen CLS 0,0047 je Umschalten in der Agenda, Tablet 0,051 je Scroll.
test('wireCollapsingHeader R22-F: auch ein Teil IN einer Zeile des Kopfes gleitet statt zu springen', () => {
  const s = collapsingStub();
  const frames = [];
  const savedRaf = global.requestAnimationFrame;
  global.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  try {
    const titleRow = s.toolbar.children[0];
    const label = new s.FakeEl('label');
    label.namespaceURI = 'http://www.w3.org/1999/xhtml';
    label.tagName = 'SPAN';
    Object.defineProperty(label, 'rect', {
      get: () => (s.toolbar.classList.contains('is-collapsed') ? { top: 8, bottom: 32, left: 16 } : { top: 8, bottom: 32, left: 64 }),
      set: () => {},
    });
    label.animate = () => ({ ready: Promise.resolve() });
    titleRow.append(label);
    const glyph = new s.FakeEl('glyph', { rect: { top: 8, bottom: 20, left: 0 } });
    glyph.namespaceURI = 'http://www.w3.org/2000/svg';
    glyph.tagName = 'svg';
    glyph.animate = () => ({ ready: Promise.resolve() });
    titleRow.append(glyph);
    s.toolbar.querySelectorAll = (sel) => (/:scope > \* > \*/.test(sel) ? [label, glyph] : []);
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.cell);
    s.scrollTo(s.port, 120);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true);
    assert.equal(label.style.transform, 'translate(48px, 0px)', 'der Zeitraum steht im Umschalt-Frame nicht an seiner alten Lage - er springt');
    assert.equal(glyph.style.transform, undefined, 'ein Zeichen geht mit seinem Knopf, es wird nicht selbst gehalten');
  } finally {
    global.requestAnimationFrame = savedRaf;
    s.restore();
  }
});

test('wireCollapsingHeader: ein Ansichtswechsel haelt den eingeklappten Kopf, wo der neue Port ihn tragen kann', () => {
  const s = collapsingStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.cell);
    s.scrollTo(s.port, 300);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true);
    // Tipp auf „Tag": neuer Port mit Reserve, die Seite stellt ihn auf „jetzt"
    // und nahe an den Anfang (frueher Morgen) - beides ohne Geste.
    s.fire('pointerdown', s.tab);
    const dayPort = new s.FakeEl('day-scroll', { overflowY: 'auto' });
    dayPort.scrollHeight = 1600;
    dayPort.clientHeight = 500;
    s.root.append(dayPort);
    s.scrollTo(dayPort, 4);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true,
      'ein Scroll ohne Geste darf den Kopf nicht aufklappen, wenn der Port ihn traegt');
  } finally { s.restore(); }
});

test('wireCollapsingHeader: ein Port, der den Kollaps nicht traegt, klappt auch ohne Geste auf', () => {
  // Die Gegenseite (Critique 2026-09-24): der Monat scrollt nicht. Bliebe der
  // Kopf der Woche dort eingeklappt, holte ihn kein Scroll mehr zurueck.
  const s = collapsingStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.cell);
    s.scrollTo(s.port, 300);
    s.fire('pointerdown', s.tab);
    const monthRows = new s.FakeEl('month-rows', { overflowY: 'auto' });
    s.root.append(monthRows);
    s.scrollTo(monthRows, 0);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false);
  } finally { s.restore(); }
});

/* R21 (Critique 2026-10-21, D9): der Telefon-Monat klappt sein Raster beim
 * Hochziehen der Tagesliste auf die Woche ein - der Kopf blieb bei 117px, weil
 * die Liste kaum Reserve hat. Jetzt faltet das Modul den Kopf mit seiner
 * Flaeche (requestHeadCollapse), und sein Port (`data-head-collapse="module"`)
 * urteilt nicht mehr selbst: weder klappt sein Scrollen den Kopf ein, noch
 * holt seine fehlende Reserve ihn wieder auf. */
test('wireCollapsingHeader R21: ein Modul faltet den Kopf mit seiner Flaeche, sein Port urteilt nicht', () => {
  const s = collapsingStub();
  try {
    s.toolbar.dispatchEvent = (ev) => { for (const fn of s.toolbar.handlers[ev.type] ?? []) fn(ev); };
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    const rows = new s.FakeEl('month-rows', { overflowY: 'auto' });
    rows.scrollHeight = 1600;
    rows.clientHeight = 500;
    rows.closest = (sel) => (/data-head-collapse="module"/.test(sel) ? rows : null);
    s.root.append(rows);
    s.fire('touchstart', rows);
    s.scrollTo(rows, 300);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false, 'der Port des Moduls klappt den Kopf nicht selbst ein');
    requestHeadCollapse(/** @type {Parameters<typeof requestHeadCollapse>[0]} */ (/** @type {unknown} */ (s.toolbar)), true);
    assert.equal(HEAD_COLLAPSE_EVENT, 'yuvomi:head-collapse');
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'das Modul faltet den Kopf mit seinem Raster');
    // Eingeklappt waechst die Liste und hat keine Reserve mehr - das darf den
    // Kopf nicht wieder aufholen, solange das Raster eingeklappt ist.
    rows.scrollHeight = 500;
    s.scrollTo(rows, 0);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'die fehlende Reserve des Modul-Ports klappt den Kopf nicht auf');
    requestHeadCollapse(/** @type {Parameters<typeof requestHeadCollapse>[0]} */ (/** @type {unknown} */ (s.toolbar)), false);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false, 'mit dem Raster klappt der Kopf wieder auf');
  } finally { s.restore(); }
});

/* R21 (D9, Beifang): nach dem ersten Ausklappen klappte der Kopf nie wieder
 * ein - gemessen in Woche und Monat. Der Kopf waechst, der ResizeObserver ruft
 * `update`, und die Zeilen stehen in diesem Moment per transform noch an ihrer
 * EINGEKLAPPTEN Lage (holdThenGlide): die Zeilenmessung sah eine Zeile, setzte
 * Lead 0 und nahm `--capped`. Gemessen wird jetzt nach dem Gleiten. */
test('wireCollapsingHeader R21: nach dem Ausklappen bleibt der Kopf faltbar - gemessen wird nach dem Gleiten', async () => {
  const s = collapsingStub();
  const frames = [];
  const savedRaf = global.requestAnimationFrame;
  global.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  const flush = async () => {
    while (frames.length) frames.shift()();
    await new Promise((r) => setTimeout(r, 260));
  };
  try {
    // Eingeklappt rueckt die zweite Zeile in die erste (der Zeitraum neben den Werkzeugen).
    const at = (el, open, closed) => Object.defineProperty(el, 'rect', {
      get: () => {
        const b = s.toolbar.classList.contains('is-collapsed') ? closed : open;
        const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform || '');
        const dy = m ? Number(m[2]) : 0;
        return { top: b.top + dy, bottom: b.bottom + dy, left: 0 };
      },
      set: () => {},
    });
    at(s.tab, { top: 50, bottom: 90 }, { top: 0, bottom: 40 });
    at(s.port, { top: 90, bottom: 590 }, { top: 40, bottom: 540 });
    for (const el of [s.tab, s.port]) el.animate = () => ({ ready: Promise.resolve() });
    const header = wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.ok(s.toolbar.classList.contains('page-toolbar--capped'));
    s.fire('touchstart', s.cell);
    s.scrollTo(s.port, 300);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true);
    await flush();
    s.scrollTo(s.port, 0);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false);
    // Der Kopf ist gewachsen - der ResizeObserver meldet sich mitten im Halt.
    header.update();
    await flush();
    assert.ok(s.toolbar.classList.contains('page-toolbar--capped'), 'nach dem Ausklappen hat der Kopf seine Lead-Zone verloren');
    s.scrollTo(s.port, 300);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'der zweite Scroll klappt den Kopf nicht mehr ein');
  } finally {
    global.requestAnimationFrame = savedRaf;
    s.restore();
  }
});

test('watchNavCapsuleHeight: die gemessene Kapselhoehe steht am Root, eine verborgene Kapsel raeumt sie (Review zu #1475)', () => {
  // Die Kapsel waechst mit umbrechenden Labels ueber 60px (lange Sprachen,
  // 320px). Der Nachlauf rechnete fest mit der Token-Hoehe, und die letzte
  // Zeile lag teilweise unter dem Glas. Gemessen, nicht gerechnet - wie das
  // Installationsbanner (`--install-prompt-height`).
  const saved = globalThis.ResizeObserver;
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.targets = []; this.disconnected = false; observers.push(this); }
    observe(target) { this.targets.push(target); }
    disconnect() { this.disconnected = true; }
  };
  const props = new Map();
  const root = { style: {
    setProperty: (k, v) => props.set(k, v),
    removeProperty: (k) => props.delete(k),
  } };
  const items = { isConnected: true };
  try {
    watchNavCapsuleHeight(/** @type {Parameters<typeof watchNavCapsuleHeight>[0]} */ (/** @type {unknown} */ (items)), /** @type {Parameters<typeof watchNavCapsuleHeight>[1]} */ (/** @type {unknown} */ (root)));
    assert.equal(observers.length, 1);
    assert.deepEqual(observers[0].targets, [items], 'beobachtet wird die Kapsel selbst');
    const fire = (blockSize) => observers[0].cb([{ target: items, borderBoxSize: [{ blockSize }] }]);
    fire(60);
    assert.equal(props.get('--nav-capsule-height'), '60px');
    fire(72.1875);
    assert.equal(props.get('--nav-capsule-height'), '72.1875px', 'zweizeilige Labels: die echte Hoehe, ungerundet');
    fire(0);
    assert.equal(props.has('--nav-capsule-height'), false,
      'ohne gerenderte Kapsel (Desktop, Wand-Modus) gilt wieder die Token-Hoehe');
    fire(74);
    items.isConnected = false;
    fire(0);
    assert.equal(props.get('--nav-capsule-height'), '74px',
      'eine ersetzte, abgehaengte Kapsel raeumt den Wert ihrer Nachfolgerin nicht');
    assert.equal(observers[0].disconnected, true, 'und ihr Beobachter endet');
  } finally {
    globalThis.ResizeObserver = saved;
  }
});

test('wireScrollFade: eine abgehaengte Leiste haengt ihre Beobachter selbst ab, eine noch lose bekommt ihren Fade (Critique 2026-09-26, Beifang R5)', () => {
  // sub-tabs.js baut bei jedem Eintritt eine neue Leiste und haelt `destroy`
  // nicht fest - jede alte liess ihren ResizeObserver am abgehaengten Knoten
  // (Sonde: vier Kuechen-Eintritte, vier lebende Observer). Der Observer
  // meldet sich, wenn sein Element das Dokument verlaesst; dort endet er.
  const savedRO = globalThis.ResizeObserver;
  const savedMO = globalThis.MutationObserver;
  const ros = [];
  const mos = [];
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.disconnected = false; ros.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  };
  globalThis.MutationObserver = class {
    constructor(cb) { this.cb = cb; this.disconnected = false; mos.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  };
  const bar = () => {
    const classes = new Set();
    const listeners = new Map();
    return {
      isConnected: true, scrollLeft: 0, scrollWidth: 500, clientWidth: 300,
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
      listeners,
    };
  };
  try {
    const el = bar();
    wireScrollFade(/** @type {Parameters<typeof wireScrollFade>[0]} */ (/** @type {unknown} */ (el)));
    assert.equal(el.classList.contains('has-fade-end'), true, 'ueberlaufende Leiste traegt den End-Fade');
    assert.equal(el.listeners.has('scroll'), true);
    el.isConnected = false;
    ros[0].cb([]);
    assert.equal(ros[0].disconnected, true, 'ResizeObserver endet mit der Leiste');
    assert.equal(mos[0].disconnected, true, 'MutationObserver auch');
    assert.equal(el.listeners.has('scroll'), false, 'und der Scroll-Hoerer');

    // Verdrahtet, BEVOR sie eingefuegt ist: kein Abbau, der Fade kommt mit dem Einhaengen.
    const loose = bar();
    loose.isConnected = false;
    wireScrollFade(/** @type {Parameters<typeof wireScrollFade>[0]} */ (/** @type {unknown} */ (loose)));
    assert.equal(ros[1].disconnected, false, 'eine noch lose Leiste wird nicht abgebaut');
    loose.isConnected = true;
    ros[1].cb([]);
    assert.equal(loose.classList.contains('has-fade-end'), true);
  } finally {
    globalThis.ResizeObserver = savedRO;
    globalThis.MutationObserver = savedMO;
  }
});

/**
 * NIE EIN KOPF OHNE ORTSANGABE (Re-Critique 2026-09-27, R9 M9, A1 P2-4).
 *
 * Die Attrappe baut die SCROLLENDE Architektur der Aufgaben bei 390px nach
 * (Innenbreite 358px): Titelzeile, darunter Lupe (48) + Aktionen (277) mit
 * Ansichts-Segment (104), Filter (117) und Werkzeugmenue (48). Gemessen liess
 * die Bar-Zeile dem angedockten Titel 17px - er fiel weg, angedockt stand kein
 * Wort, wo man ist.
 */
function dockStub({ withMenu = true, tabBar = false, padTop = 0, barTop = 57 } = {}) {
  const matchOne = (el, s) => {
    const m = s.match(/^([a-z0-9]*)((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)$/i);
    if (!m) throw new Error(`Attrappe kennt den Selektor nicht: ${s}`);
    const [, tag, cls, attrs] = m;
    if (tag && el.tag !== tag.toLowerCase()) return false;
    for (const c of cls.split('.').filter(Boolean)) if (!el.classes.has(c)) return false;
    for (const [, a, v] of attrs.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      if (!(a in el.attrs) || (v !== undefined && el.attrs[a] !== v)) return false;
    }
    return true;
  };
  const matches = (el, sel) => sel.split(',').map((s) => s.trim()).some((s) => matchOne(el, s));
  const all = (el) => el.children.flatMap((c) => [c, ...all(c)]);
  class El {
    constructor(tag, { cls = [], attrs = {}, rect = null, cs = {} } = {}) {
      this.tag = tag; this.classes = new Set(cls); this.attrs = { ...attrs }; this.rect = rect;
      this.children = []; this.parentElement = null; this.dataset = {}; this.handlers = {};
      this.cs = { overflowY: 'visible', paddingBlockStart: '0', paddingInlineStart: '0', paddingInlineEnd: '0', columnGap: '0', ...cs };
      this.props = new Map();
      this.style = { setProperty: (k, v) => this.props.set(k, v), removeProperty: (k) => this.props.delete(k) };
      this.clientWidth = rect ? rect.width : 0; this.textContent = ''; this.clicks = 0;
      const set = this.classes;
      this.classList = {
        add: (...c) => c.forEach((x) => set.add(x)), remove: (...c) => c.forEach((x) => set.delete(x)),
        toggle: (c, on) => { if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c); },
        contains: (c) => set.has(c),
      };
    }
    get id() { return this.attrs.id ?? ''; }
    set className(v) { this.classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classes.add(c)); }
    get nextElementSibling() { const s = this.parentElement?.children; return s ? s[s.indexOf(this) + 1] ?? null : null; }
    get offsetParent() { return this.visible() ? this.parentElement : null; }
    visible() { return Boolean(this.rect) && !this.attrs.hidden && !this.hiddenByCss?.(); }
    append(...kids) { for (const k of kids) { k.parentElement = this; this.children.push(k); } }
    prepend(...kids) { for (const k of kids.reverse()) { k.parentElement = this; this.children.unshift(k); } }
    insertBefore(k, ref) { k.remove(); k.parentElement = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(k); else this.children.splice(i, 0, k); }
    remove() { const p = this.parentElement; if (p) p.children.splice(p.children.indexOf(this), 1); this.parentElement = null; }
    matches(sel) { return matches(this, sel); }
    querySelectorAll(sel) {
      const scoped = sel.startsWith(':scope > ');
      const pool = scoped ? this.children : all(this);
      return pool.filter((c) => matches(c, scoped ? sel.slice(9) : sel));
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    hasAttribute(n) { return n in this.attrs; }
    getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    removeAttribute(n) { delete this.attrs[n]; }
    toggleAttribute(n, on) { if (on) this.attrs[n] = ''; else delete this.attrs[n]; }
    addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
    removeEventListener(type, fn) { this.handlers[type] = (this.handlers[type] ?? []).filter((f) => f !== fn); }
    click() { this.clicks += 1; for (const fn of this.handlers.click ?? []) fn({ target: this }); }
    focus() { this.focused = (this.focused ?? 0) + 1; global.document.activeElement = this; }
    getClientRects() { return this.visible() ? [this.rect] : []; }
    getBoundingClientRect() {
      const r = this.visible() ? this.rect : { top: 0, bottom: 0, left: 0, width: 0 };
      return { ...r, height: r.bottom - r.top, right: (r.left ?? 0) + r.width };
    }
  }
  const box = (top, bottom, width) => ({ top, bottom, left: 0, width });
  const scrollport = new El('main', { cs: { overflowY: 'auto' }, rect: box(0, 844, 390) });
  const toolbar = new El('div', { cls: ['page-toolbar'], rect: box(0, 112, 358) });
  toolbar.cs.columnGap = '8';
  toolbar.cs.paddingBlockStart = String(padTop);
  const title = new El('h1', { cls: ['page-toolbar__title'], rect: box(8, 49, 322) });
  title.textContent = 'Aufgaben';
  const search = new El('label', { cls: ['page-search', 'page-toolbar__center'], rect: box(60, 108, 48) });
  const actions = new El('div', { cls: ['page-toolbar__actions'], rect: box(57, 111, 277) });
  actions.cs.columnGap = '8';
  const seg = new El('div', { cls: ['group-toggle'], attrs: { role: 'group' }, rect: box(57, 111, 104) });
  const list = new El('button', { attrs: { 'aria-label': 'Listenansicht', 'aria-pressed': 'true' }, rect: box(59, 107, 48) });
  const kanban = new El('button', { attrs: { 'aria-label': 'Kanban-Ansicht', 'aria-pressed': 'false' }, rect: box(59, 107, 48) });
  seg.append(list, kanban);
  const filter = new El('button', { cls: ['btn', 'page-filter-btn'], attrs: { 'aria-label': '1 Filter aktiv' }, rect: box(60, 108, 117) });
  actions.append(seg, filter);
  let panel = null;
  if (withMenu) {
    const trigger = new El('button', { cls: ['btn', 'page-tools-btn', 'popover-menu__trigger'], attrs: { popovertarget: 'tasks-tools-menu' }, rect: box(60, 108, 48) });
    panel = new El('div', { cls: ['popover-menu'], attrs: { id: 'tasks-tools-menu', popover: '' } });
    panel.append(new El('button', { cls: ['popover-menu__item'], attrs: { role: 'menuitem' } }));
    actions.append(trigger, panel);
  }
  // Schichtplan, Haushaltshilfe, Belohnungen (R11 H1): die Bar-Zeile ist eine
  // Tab-Leiste ueber die ganze Innenbreite, kein Werkzeugmenue daneben.
  const tabs = new El('div', { cls: ['sub-tabs-bar'], attrs: { role: 'tablist' }, rect: box(barTop, barTop + 48, 358) });
  if (tabBar) {
    title.textContent = 'Schichtplan';
    toolbar.append(title, tabs);
  } else {
    toolbar.append(title, search, actions);
  }
  scrollport.append(toolbar);
  // Angedockt blendet das CSS die markierten Kontrollen aus.
  for (const el of [seg, filter]) {
    el.hiddenByCss = () => toolbar.classList.contains('page-toolbar--dock-fold')
      && toolbar.classList.contains('is-docked') && 'data-dock-fold' in el.attrs;
  }

  const saved = {};
  for (const k of ['Element', 'getComputedStyle', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'document']) saved[k] = global[k];
  global.Element = El;
  global.getComputedStyle = (el) => el.cs;
  global.ResizeObserver = class { observe() {} disconnect() {} };
  global.MutationObserver = class { observe() {} disconnect() {} };
  const ioOptions = [];
  global.IntersectionObserver = class { constructor(cb, opts) { ioOptions.push(opts); } observe() {} disconnect() {} };
  global.document = {
    body: null,
    createElement: (tag) => new El(tag, { rect: box(60, 87, 0) }),
    getElementById: () => null,
  };
  const restore = () => { for (const [k, v] of Object.entries(saved)) global[k] = v; };
  const dockTitle = () => toolbar.children.find((c) => c.classes.has('page-toolbar__dock-title')) ?? null;
  const toggleMenu = (newState) => { for (const fn of toolbar.handlers.beforetoggle ?? []) fn({ target: panel, newState }); };
  return { toolbar, actions, seg, filter, list, kanban, panel, title, tabs, ioOptions, dockTitle, toggleMenu, restore };
}

test('M9: laesst die Bar-Zeile dem Titel keine 88px, falten die Kontrollen und der Titel erscheint', () => {
  const s = dockStub();
  try {
    const header = wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.ok(s.toolbar.classList.contains('page-toolbar--stacked'), 'Attrappe muss einen gestapelten Kopf ergeben');
    assert.ok(s.toolbar.classList.contains('page-toolbar--dock-fold'), 'ohne Faltung stuende angedockt kein Titel');
    assert.equal(s.dockTitle()?.textContent, 'Aufgaben', 'der angedockte Titel nennt den Ort');
    assert.equal(s.dockTitle()?.nextElementSibling, s.actions, 'er steht vor den Aktionen, in der Bar-Zeile');
    assert.ok(s.seg.hasAttribute('data-dock-fold'), 'das Ansichts-Segment faltet');
    assert.ok(s.filter.hasAttribute('data-dock-fold'), 'der Filter faltet');
    const trigger = s.actions.querySelector(':scope > .page-tools-btn[popovertarget]');
    assert.equal(trigger.hasAttribute('data-dock-fold'), false, 'das „..." bleibt - dorthin wird gefaltet');
    assert.equal(s.toolbar.props.get('--dock-fold-bar-h'), '54px', 'die Bar-Zeile behaelt ihre Hoehe');

    // Angedockt sind die Kontrollen weg; eine neue Messung darf die Faltung
    // nicht zuruecknehmen, sonst pendelt der Kopf.
    s.toolbar.classList.add('is-docked');
    header.update();
    assert.ok(s.toolbar.classList.contains('page-toolbar--dock-fold'), 'gefaltet gemessen wird nicht neu entschieden');
    assert.ok(s.seg.hasAttribute('data-dock-fold'));
    header.destroy();
    assert.equal(s.seg.hasAttribute('data-dock-fold'), false, 'destroy raeumt die Markierung ab');
  } finally { s.restore(); }
});

test('M9: im Werkzeugmenue stehen die gefalteten Kontrollen, ein Eintrag klickt das Original', () => {
  const s = dockStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.toolbar.classList.add('is-docked');
    s.toggleMenu('open');
    const items = s.panel.children.filter((c) => c.classes.has('page-toolbar__fold-item'));
    assert.deepEqual(items.map((i) => [i.getAttribute('role'), i.getAttribute('aria-checked'), i.children.at(-1)?.textContent]), [
      ['menuitemradio', 'true', 'Listenansicht'],
      ['menuitemradio', 'false', 'Kanban-Ansicht'],
      ['menuitem', null, '1 Filter aktiv'],
      ['separator', null, undefined],
    ], 'Segment als Einfachauswahl mit dem Ist-Zustand, Filter als Eintrag, dann eine Trennlinie');
    assert.equal(s.panel.children.indexOf(items[0]), 0, 'oben im Menue');
    items[1].click();
    assert.equal(s.kanban.clicks, 1, 'der Eintrag loest die Aktion des Originals aus, keine zweite Kopie');
    // R17 Schritt 8: der gewaehlte Stellvertreter traegt den Fokus, wenn das
    // Menue schliesst - und faellt dabei aus dem DOM. Der Fokus muss VORHER
    // zum Ausloeser, sonst gibt ihn die Popover-API an niemanden zurueck.
    const trigger = s.actions.querySelector(':scope > .page-tools-btn[popovertarget]');
    items[1].focus();
    s.toggleMenu('closed');
    assert.equal(s.panel.children.filter((c) => c.classes.has('page-toolbar__fold-item')).length, 0, 'geschlossen: Stellvertreter wieder weg');
    assert.equal(global.document.activeElement, trigger, 'der Fokus steht am Ausloeser, nicht auf einem abgehaengten Eintrag');

    // Stand der Fokus woanders (Maus neben das Menue), bleibt er dort.
    s.toggleMenu('open');
    s.filter.focus();
    const before = trigger.focused;
    s.toggleMenu('closed');
    assert.equal(trigger.focused, before, 'ohne Fokus auf einem Stellvertreter wird nichts umgesetzt');

    s.toolbar.classList.remove('is-docked');
    s.toggleMenu('open');
    assert.equal(s.panel.children.filter((c) => c.classes.has('page-toolbar__fold-item')).length, 0,
      'ausgeklappt stehen die Kontrollen selbst da - keine Doppelung im Menue');
  } finally { s.restore(); }
});

test('M9: ohne Werkzeugmenue faltet nichts (eine Kontrolle verschwindet nie ersatzlos)', () => {
  const s = dockStub({ withMenu: false });
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.equal(s.toolbar.classList.contains('page-toolbar--dock-fold'), false);
    assert.equal(s.seg.hasAttribute('data-dock-fold'), false);
  } finally { s.restore(); }
});

// R20 (Aufraeumen, Ulas 2026-10-17): die Bauart "Band" ist entfallen. Seit R19
// stehen die Reiter von Schichtplan, Haushaltshilfe und Belohnungen unter
// 1024px in der Titelzeile; gemessen 2026-10-17 erreichte keine Route sie mehr.
test('R20: eine Tab-Leiste ohne Platz und ohne Menue bekommt keinen Band-Modus mehr', () => {
  const s = dockStub({ tabBar: true });
  try {
    const header = wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.ok(s.toolbar.classList.contains('page-toolbar--stacked'), 'Attrappe muss einen gestapelten Kopf ergeben');
    assert.equal(s.toolbar.classList.contains('page-toolbar--dock-fold'), false, 'ohne Menue faltet nichts');
    assert.equal(s.toolbar.classList.contains('page-toolbar--dock-band'), false);
    assert.equal(s.toolbar.props.has('--dock-band-h'), false);
    assert.equal(s.title.hasAttribute('data-dock-lead'), false);
    assert.equal(s.ioOptions.at(-1)?.rootMargin, '-1px 0px 0px 0px', 'die Schwelle rueckt um keinen Streifen');
    header.destroy();
  } finally { s.restore(); }
});

// R21 S7 (Leitlinie Ulas "mobil mehr Platz fuer Inhalt", R9 M9 "nie ein Kopf
// ohne Ortsangabe"): seit S6 stehen Schichtplan, Belohnungen und
// Haushaltshilfe mobil zweizeilig (121-129px). Angedockt blieb die
// Reiter-Zeile ohne ein Wort, wo man ist. Jetzt traegt sie den angedockten
// Titel VOR der Leiste - in derselben Zeile, ohne Band darunter.
test('R21 S7: angedockt nennt die Reiter-Zeile eines --tabs-title-Kopfes den Ort', () => {
  const s = dockStub({ tabBar: true });
  let ioCallback = null;
  global.IntersectionObserver = class { constructor(cb, opts) { ioCallback = cb; s.ioOptions.push(opts); } observe() {} disconnect() {} };
  try {
    s.toolbar.classList.add('page-toolbar--tabs-title');
    const tab = new s.title.constructor('button', { attrs: { role: 'tab', 'aria-selected': 'true' }, rect: { top: 57, bottom: 105, left: 0, width: 80 } });
    let shown = 0;
    tab.scrollIntoView = () => { shown += 1; };
    s.tabs.append(tab);
    // Die Reiter gleiten (holdThenGlide liest die Dauer am Wurzelelement).
    global.document.documentElement = { cs: { getPropertyValue: () => '' } };
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.ok(s.toolbar.classList.contains('page-toolbar--stacked'), 'Attrappe muss einen gestapelten Kopf ergeben');
    assert.ok(s.toolbar.classList.contains('page-toolbar--dock-tabs'), 'die Reiter-Zeile ist als Traeger des Titels markiert');
    assert.equal(s.dockTitle()?.textContent, 'Schichtplan', 'der angedockte Titel nennt den Ort');
    assert.equal(s.dockTitle()?.nextElementSibling, s.tabs, 'er steht vorn, vor der Leiste');
    assert.equal(s.toolbar.classList.contains('page-toolbar--dock-band'), false, 'kein Band: die Zeile bleibt eine');
    ioCallback([{ isIntersecting: false }]);
    assert.ok(s.toolbar.classList.contains('is-docked'), 'angedockt, sobald die erste Zeile den Port verlassen hat');
    assert.equal(shown, 1, 'der gewaehlte Reiter bleibt im Bild, auch wenn die Leiste jetzt scrollt');
    ioCallback([{ isIntersecting: true }]);
    assert.equal(s.toolbar.classList.contains('is-docked'), false);
  } finally { s.restore(); }
  // Ohne die Variante (Reiter in einer Bar-Zeile mit Platz) bleibt es beim alten Kopf.
  const plain = dockStub({ tabBar: true });
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (plain.toolbar)));
    assert.equal(plain.toolbar.classList.contains('page-toolbar--dock-tabs'), false);
    assert.equal(plain.dockTitle(), null);
  } finally { plain.restore(); }
});

test('H1: wo der Titel in die Bar-Zeile passt oder faltet, bleibt es beim alten Kopf ohne Band', () => {
  const s = dockStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.equal(s.toolbar.classList.contains('page-toolbar--dock-band'), false);
    assert.equal(s.toolbar.props.has('--dock-band-h'), false);
    assert.equal(s.ioOptions.at(-1)?.rootMargin, '-1px 0px 0px 0px');
  } finally { s.restore(); }
});

/**
 * DIE ERSTE ZEILE RAGT UM DIE DIFFERENZ AUS POLSTER UND LUECKE UNTER DIE
 * LEAD-ZONE (Dokument-Guards, Sonde 8, nach R11 H1). Die Attrappe oben hat
 * kein Polster; die Haushaltshilfe hat 8px oben und 4px Zeilenluecke: Titel
 * 8-49, Leiste ab 53, Lead-Zone 53 - 8 = 45. Geklebt steht der Kopf bei
 * -(45 - 27) = -18, der Titel reicht bis 31 - unter den alten 28px-Rahmen,
 * und der Kopf dockte nie an. Der Rahmen schrumpft um die 4px mit.
 */
test('H1: ragt die erste Zeile unter die Lead-Zone, rueckt die Andock-Schwelle mit', () => {
  const s = dockStub({ tabBar: true, padTop: 8, barTop: 53 });
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.equal(s.toolbar.props.get('--page-toolbar-lead'), '45px', 'Attrappe muss die gemessene Lead-Zone ergeben');
    // Seit R20 ohne Band-Streifen: nur der Ueberhang zaehlt.
    assert.equal(s.ioOptions.at(-1)?.rootMargin, '-5px 0px 0px 0px',
      'Ueberhang des Titels (49 - 45) + 1: erst dann hat die erste Zeile den Port verlassen');
  } finally { s.restore(); }
});

/**
 * EINE ZEILE HAT KEINE LEAD-ZONE (Dokument-Guards, Sonde 8, nach R9 M10).
 * Rezepte und Vorrat legen ihren Kopf mobil in die 56px-Zeile der
 * Kuechen-Leiste, ohne Polster; die 48px-Lupe sitzt mittig, also 4px tief.
 * Die Rechnung „Oberkante der letzten Zeile minus Polster" machte daraus 4px
 * Lead-Zone und ein `--stacked`, das die Trennlinie dauerhaft verbarg.
 */
test('wireCollapsingHeader: ein einzeiliger Kopf mit mittig versetztem Inhalt bekommt keine Lead-Zone', () => {
  const s = dockStub({ withMenu: false });
  try {
    // Nur die Lupe, 4px unter der Kopfkante - Titel und Aktionen tragen keine Hoehe.
    s.toolbar.children.splice(0, s.toolbar.children.length);
    const search = new s.title.constructor('label', { cls: ['page-search', 'page-toolbar__center'], rect: { top: 4, bottom: 52, left: 0, width: 48 } });
    s.toolbar.append(search);
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.equal(s.toolbar.props.get('--page-toolbar-lead'), '0px');
    assert.equal(s.toolbar.classList.contains('page-toolbar--stacked'), false,
      'ohne zweite Zeile kein --stacked: es verbirgt die Trennlinie, und nichts holt sie zurueck');
    assert.equal(s.toolbar.classList.contains('is-docked'), true, 'ohne Lead-Zone steht die Linie durchgehend');
  } finally { s.restore(); }
});

test('R20: weder Shell noch CSS kennen den Band-Modus noch', () => {
  const css = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /dock-band|data-dock-lead/);
  // The header is cut into parts, and any of them could bring the band back: all of utils/ is read.
  const offenders = appSources({ dirs: ['utils'] }).filter((file) => /dock-band|data-dock-lead/.test(
    readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')));
  assert.deepEqual(offenders, []);
});

test('M9: das CSS blendet nur angedockt und gefaltet aus und haelt die Zeilenhoehe', () => {
  const css = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const compact = [...eachRule(css)].filter((r) => r.at.some((a) => /max-width:\s*1023px/.test(a)));
  const body = (sel) => compact.find((r) => r.selector.trim() === sel)?.body ?? '';
  assert.match(body('.page-toolbar--stacked.page-toolbar--dock-fold.is-docked > .page-toolbar__actions > [data-dock-fold]'),
    /display:\s*none/);
  assert.match(body('.page-toolbar--stacked.page-toolbar--dock-fold.is-docked > .page-toolbar__actions'),
    /min-block-size:\s*var\(--dock-fold-bar-h/);
});

/* DIE KUECHEN-KONTEXTZEILE FALTET BEIM ANDOCKEN (R17 K1, A4 P2-4 / A8 P3-2).
 * Rezepte und Vorrat tragen unter der Kuechen-Leiste eine eigene Zeile, die
 * mobil nur Werkzeuge haelt (Lupe, "..."): 65px fuer ein bis zwei Icons. Sie
 * haengt jetzt an derselben Schwelle und Klasse wie der Kopf der gedeckelten
 * Module: ein Nutzer-Scroll im Port klappt sie ein (`is-collapsed`), zurueck
 * oben kommt sie wieder. Eine Kontextzeile, die etwas BENENNT (Wochenstepper
 * im Essensplan, Listen-Kapseln im Einkauf), bleibt stehen - wie der Zeitraum
 * im Kalender. Die Attrappe baut Shell > Seite (overflow hidden) > Kopf in
 * EINER Zeile + innerer Port. */
function kitchenFoldStub({ centerCls = ['page-search', 'page-toolbar__center'] } = {}) {
  class FakeEl {
    constructor(name, { overflowY = 'visible', rect = null, cls = [] } = {}) {
      this.name = name;
      this.cs = { overflowY, paddingBlockStart: '8', paddingInlineStart: '16', paddingInlineEnd: '16', columnGap: '8', borderBottomWidth: '1px' };
      this.rect = rect;
      this.children = [];
      this.parentElement = null;
      this.dataset = {};
      this.props = new Map();
      this.style = { setProperty: (k, v) => this.props.set(k, v), removeProperty: (k) => this.props.delete(k) };
      this.handlers = {};
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this.clientHeight = 0;
      this.scrollWidth = 0;
      this.clientWidth = 390;
      const set = new Set(cls);
      this.classList = {
        add: (...c) => c.forEach((x) => set.add(x)),
        remove: (...c) => c.forEach((x) => set.delete(x)),
        toggle: (c, on) => { if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c); },
        contains: (c) => set.has(c),
      };
    }
    append(...kids) { for (const k of kids) { k.parentElement = this; this.children.push(k); } return this; }
    contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
    removeEventListener() {}
    getBoundingClientRect() { const r = this.rect ?? { top: 0, bottom: 0 }; return { ...r, height: r.bottom - r.top, width: 48 }; }
    getClientRects() { return this.rect ? [this.rect] : []; }
    get offsetParent() { return this.rect ? this.parentElement : null; }
  }
  const saved = {};
  for (const k of ['Element', 'getComputedStyle', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver']) saved[k] = global[k];
  global.Element = FakeEl;
  global.getComputedStyle = (el) => el?.cs ?? { getPropertyValue: () => '' };
  global.ResizeObserver = class { observe() {} disconnect() {} };
  global.MutationObserver = class { observe() {} disconnect() {} };
  global.IntersectionObserver = class { observe() {} disconnect() {} };
  const restore = () => { for (const [k, v] of Object.entries(saved)) global[k] = v; };

  const shell = new FakeEl('shell', { overflowY: 'auto' });
  const page = new FakeEl('page', { overflowY: 'hidden' });
  // 8 Polster + 48 Lupe + 8 Polster + 1 Linie = 65px, wie gemessen (390x844).
  const toolbar = new FakeEl('toolbar', { rect: { top: 0, bottom: 65 }, cls: ['page-toolbar', 'page-toolbar--in-group'] });
  const center = new FakeEl('center', { rect: { top: 8, bottom: 56 }, cls: centerCls });
  const actions = new FakeEl('actions', { rect: { top: 8, bottom: 56 }, cls: ['page-toolbar__actions'] });
  toolbar.append(center, actions);
  const port = new FakeEl('port', { overflowY: 'auto' });
  const row = new FakeEl('row');
  port.append(row);
  port.scrollHeight = 2400;
  port.clientHeight = 723;
  shell.append(page);
  page.append(toolbar, port);
  const fire = (type, target) => { for (const fn of page.handlers[type] ?? []) fn({ target }); };
  const scrollTo = (top) => { port.scrollTop = top; fire('scroll', port); };
  return { toolbar, port, row, fire, scrollTo, restore };
}

test('K1: die Kuechen-Kontextzeile aus reinen Werkzeugen klappt beim Andocken ein und oben wieder aus', () => {
  const s = kitchenFoldStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    assert.equal(s.toolbar.classList.contains('page-toolbar--fold-row'), true, 'eine Werkzeugzeile unter der Leiste ist eine Faltzeile');
    assert.equal(s.toolbar.props.get('--fold-row-h'), '64px', 'gefaltet wird die Zeile ohne ihre Linie - die bleibt als Kante unter der Leiste');
    assert.equal(s.toolbar.props.get('--page-toolbar-lead') ?? '0px', '0px', 'keine Lead-Zone: der Kopf ist einzeilig (Sonde 8)');
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false, 'ungescrollt steht die Zeile wie bisher');
    // Ohne Geste (die Seite stellt etwas ein) klappt nichts.
    s.scrollTo(200);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false, 'nur ein Scroll des Nutzers faltet');
    s.fire('touchstart', s.row);
    s.scrollTo(120);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'angedockt faltet die Zeile ein');
    assert.equal(s.toolbar.classList.contains('is-docked'), true, 'die Linie bleibt - sie ist die Kante des angedockten Kopfes');
    s.scrollTo(0);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false, 'zurueck oben kommt sie wieder');
  } finally { s.restore(); }
});

// R22 D15 (Critique 2026-10-22, a2 P2): die Faltzeile der Kueche kam erst
// ganz oben zurueck - wer mitten im Einkauf die Liste wechseln oder suchen
// wollte, scrollte bis zum Anfang. Sie folgt jetzt der Richtung.
test('R22 D15: die Faltzeile kommt beim Hochscrollen zurueck, ein Zittern und ein Klemmen nicht', () => {
  const s = kitchenFoldStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.row);
    s.scrollTo(600);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'abwaerts faltet sie wie bisher');
    s.scrollTo(900);
    s.scrollTo(880);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, '20px zurueck sind ein Zittern, keine Absicht');
    s.scrollTo(855);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false, '45px aufwaerts ab dem Wendepunkt holen sie mitten in der Liste zurueck');
    s.scrollTo(870);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false, '15px abwaerts falten noch nicht');
    s.scrollTo(890);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, '24px abwaerts ab dem Wendepunkt falten wieder');
    // Gefaltet waechst der Port; am Listenende klemmt der Browser scrollTop
    // zurueck. Dieses Ereignis kommt ohne Finger und darf nichts entscheiden.
    s.port.clientHeight += 64;
    s.scrollTo(826);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'ein Klemmen nach dem Umbau holt die Zeile nicht zurueck');
  } finally { s.restore(); }
});

// #2346: auf iOS meldet `scrollTop` im Gummiband mehr als die Reserve. Gemessen in
// Safari: Reserve 268, Finger los bei 369, das Federn endet bei 268. Der Wendepunkt
// stand bei 369, die 101px Rueckfedern lasen sich als „aufwaerts" - die Zeile kam
// zurueck, der Port schrumpfte, und das Listenende rutschte hinter die Kapsel.
test('#2346: das Rueckfedern am Listenende holt die Faltzeile nicht zurueck, ein echter Rueckweg schon', () => {
  const s = kitchenFoldStub();
  try {
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.row);
    s.scrollTo(600);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'abwaerts faltet sie');
    s.port.clientHeight += 64;
    s.scrollTo(610);
    const end = s.port.scrollHeight - s.port.clientHeight;
    s.scrollTo(end);
    for (const over of [40, 101, 75, 30, 8, 0]) s.scrollTo(end + over);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true,
      'das Gummiband ist keine Richtung: die Zeile bleibt gefaltet, das Listenende bleibt stehen');
    s.scrollTo(end - 45);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), false,
      '45px Rueckweg ab dem Listenende holen sie weiter zurueck');
  } finally { s.restore(); }
});

// R17 Schritt 5 (Critique 2026-10-07): bis dahin blieben Wochenstepper
// (Mahlzeiten) und Listen-Kapseln (Einkauf) stehen - 121px Kopf in jedem
// Scrollstand, der Vorrat daneben 56. Jede Zeile unter der Leiste faltet.
test('K1: auch eine Kontextzeile, die etwas benennt, faltet - ein kurzer Port nicht', () => {
  for (const centerCls of [['page-toolbar__center', 'week-nav'], ['page-toolbar__center']]) {
    const named = kitchenFoldStub({ centerCls });
    try {
      wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (named.toolbar)));
      assert.equal(named.toolbar.classList.contains('page-toolbar--fold-row'), true,
        `Wochenstepper und Listen-Kapseln falten wie die Suche (${centerCls.join(' ')})`);
      assert.equal(named.toolbar.props.get('--fold-row-h'), '64px');
      named.fire('touchstart', named.row);
      named.scrollTo(120);
      assert.equal(named.toolbar.classList.contains('is-collapsed'), true, 'angedockt steht nur die Kuechen-Leiste');
      named.scrollTo(0);
      assert.equal(named.toolbar.classList.contains('is-collapsed'), false, 'zurueck oben kommen Woche und Liste wieder');
    } finally { named.restore(); }
  }
  const short = kitchenFoldStub();
  try {
    short.port.scrollHeight = short.port.clientHeight + 90;
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (short.toolbar)));
    short.fire('touchstart', short.row);
    short.scrollTo(60);
    assert.equal(short.toolbar.classList.contains('is-collapsed'), false,
      'ein Port, der die zurueckkehrende Zeile nicht traegt, faltet nicht - sonst pendelt beides');
  } finally { short.restore(); }
});

test('K1: das CSS faltet die Zeile nur eingeklappt, nie mit Fokus, Suchbegriff oder offenem Menue, und ohne Bewegung bei reduced motion', () => {
  const css = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const compact = rules.filter((r) => r.at.some((a) => /max-width:\s*1023px/.test(a)) && !r.at.some((a) => /reduce/.test(a)));
  const folded = compact.filter((r) => /\.page-toolbar--fold-row\.is-collapsed/.test(r.selector));
  assert.ok(folded.length, 'die Faltung haengt an der Dock-Klasse is-collapsed');
  const body = folded.map((r) => r.body).join(';');
  assert.match(body, /margin-block-end:\s*calc\(-1 \* var\(--fold-row-h/, 'die Zeile gibt ihre Hoehe frei');
  assert.match(body, /opacity:\s*0/, 'mit Blende');
  assert.match(body, /pointer-events:\s*none/);
  for (const r of folded) {
    assert.match(r.selector, /:not\(:focus-within\)/, `${r.selector}: wer darin steht, behaelt die Zeile`);
    assert.match(r.selector, /:not\(:has\(input:not\(:placeholder-shown\)\)\)/, `${r.selector}: ein Suchbegriff haelt die Zeile offen`);
    assert.match(r.selector, /:not\(:has\(:popover-open\)\)/, `${r.selector}: ein offenes Menue haelt seinen Knopf`);
  }
  // Die Blende haengt an den Kindern - seit R21 S8 beim Namen (`> :is(...)`), nicht `> *`.
  assert.doesNotMatch(folded.filter((r) => !/>\s*(?:\*|:is\([^)]*\))\s*$/.test(r.selector)).map((r) => r.body).join(';'), /opacity/,
    'die Zeile selbst blendet nicht aus - ihre Linie bleibt die Kante unter der Leiste');
  const base = compact.find((r) => r.selector.trim() === '.page-toolbar--fold-row');
  // Seit R20 gleitet nicht mehr der Rand (Layout je Frame, CLS 0,06), sondern die
  // Zeile per translate und die Liste darunter per FLIP (wireCollapsingHeader).
  assert.ok(base && /transition:[^;]*translate/.test(base.body), 'die Zeile gleitet hinter die Leiste');
  assert.doesNotMatch(base.body, /margin-block-end/, 'der Rand laeuft als Transition - die Liste wird in jedem Frame neu gelegt');
  const kids = compact.find((r) => r.selector.trim() === '.page-toolbar--fold-row > *');
  assert.ok(kids && /transition:\s*opacity/.test(kids.body), 'der Inhalt blendet');
  const reduced = rules.filter((r) => r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a))
    && /\.page-toolbar--fold-row/.test(r.selector));
  assert.ok(reduced.some((r) => /\.page-toolbar--fold-row\s*,|^\.page-toolbar--fold-row$/.test(r.selector.trim()) && /transition:\s*none/.test(r.body)),
    'reduzierte Bewegung: ohne Bewegung');
});

test('K1: die gefaltete Zeile misst die Reserve ausgeklappt - sonst pendelt sie bei knappen Listen', () => {
  // Gemessen an den Rezepten (390x844, ein Rezept aufgeklappt): 166px Reserve
  // ausgeklappt, 102px gefaltet. Gegen die gefaltete Reserve gemessen, fiele
  // die Zeile beim naechsten Scroll-Ereignis unter 64 + 48 und klappte aus -
  // und mit ihr wieder ein.
  const s = kitchenFoldStub();
  try {
    s.port.scrollHeight = s.port.clientHeight + 166;
    wireCollapsingHeader(/** @type {Parameters<typeof wireCollapsingHeader>[0]} */ (/** @type {unknown} */ (s.toolbar)));
    s.fire('touchstart', s.row);
    s.scrollTo(100);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true);
    // Gefaltet: der Port waechst um die Zeile, die Zeile traegt ihren negativen Rand.
    s.port.clientHeight += 64;
    s.toolbar.cs.marginBlockEnd = '-64px';
    s.scrollTo(101);
    assert.equal(s.toolbar.classList.contains('is-collapsed'), true, 'die Zeile bleibt gefaltet');
  } finally { s.restore(); }
});

/*
 * growBars (Critique R16, P2 Bewegung): die Budget-Balken tragen eine
 * Transition, die nie lief, weil `--bar-scale` schon am Endwert im Markup
 * steht. Der Helfer setzt kurz den Startwert und sofort wieder den Endwert.
 * Drei Zusagen: (a) der Endwert wird IMMER erreicht - per rAF oder per Timer,
 * wer zuerst kommt; (b) reduzierte Bewegung und verdeckter Tab fassen nichts
 * an; (c) ein unveraenderter Balken ruehrt sich beim Neuzeichnen nicht.
 */
function barEl(key, value) {
  const props = new Map([['--bar-scale', value]]);
  const el = {
    dataset: { barKey: key },
    writes: /** @type {string[]} */ ([]),
    offsetWidth: 100,
    style: {
      getPropertyValue: (name) => props.get(name) ?? '',
      setProperty: (name, v) => { props.set(name, String(v)); el.writes.push(String(v)); },
    },
    value: () => props.get('--bar-scale'),
  };
  return el;
}

async function withBarEnv({ reduced = false, visibility = 'visible', raf = 'never' }, fn) {
  const { growBars } = await import('../public/utils/chart-motion.ts');
  const saved = { matchMedia: global.window.matchMedia, document: global.document, raf: global.requestAnimationFrame };
  const frames = [];
  global.window.matchMedia = (q) => /** @type {MediaQueryList} */ ({ matches: reduced && /prefers-reduced-motion/.test(q) });
  global.document = { visibilityState: visibility };
  if (raf === 'missing') delete global.requestAnimationFrame;
  else global.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  try { return await fn(growBars, frames); } finally {
    global.window.matchMedia = saved.matchMedia;
    if (saved.document === undefined) delete global.document; else global.document = saved.document;
    if (saved.raf === undefined) delete global.requestAnimationFrame; else global.requestAnimationFrame = saved.raf;
  }
}

/*
 * drawChartOnce (Critique R17, Bewegung): Linie und Ring zeichnen sich EINMAL
 * ein. Geprueft wird das Programm: was animiert wird, womit, und dass es beim
 * zweiten Mal, unter reduzierter Bewegung und im verdeckten Tab still bleibt -
 * ohne den Merker zu verbrauchen.
 */
function chartMark(attrs = {}) {
  const el = {
    calls: /** @type {{ keyframes: unknown; timing: Record<string, unknown> }[]} */ ([]),
    getAttribute: (name) => attrs[name] ?? null,
    animate(keyframes, timing) { el.calls.push({ keyframes, timing }); return {}; },
  };
  return el;
}

async function withChartEnv({ reduced = false, visibility = 'visible' }, fn) {
  const saved = { window: globalThis.window, document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  globalThis.window = { matchMedia: (q) => /** @type {MediaQueryList} */ ({ matches: reduced && /prefers-reduced-motion/.test(q) }) };
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ visibilityState: visibility, documentElement: {} }));
  globalThis.getComputedStyle = () => /** @type {CSSStyleDeclaration} */ ({ getPropertyValue: (name) => ({ '--duration-xl': '300ms', '--ease-out': 'cubic-bezier(0.16, 1, 0.3, 1)' }[name] ?? '') });
  const { drawChartOnce } = await import('../public/utils/chart-motion.ts');
  try { return await fn(drawChartOnce); } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
}

test('drawChartOnce: Linie per clip-path, Ring per stroke-dasharray - aus Tokens, ohne fill, und nur einmal', async () => {
  await withChartEnv({}, async (drawChartOnce) => {
    const lines = chartMark();
    const arc = chartMark({ 'stroke-dasharray': '94.25 376.99', 'stroke-dashoffset': '-120.00' });
    assert.equal(drawChartOnce('test-once', { lines, arcs: [arc] }), 2);
    assert.deepEqual(lines.calls[0].keyframes, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }]);
    assert.deepEqual(arc.calls[0].keyframes, [
      { strokeDasharray: '0 376.99', strokeDashoffset: '0' },
      { strokeDasharray: '94.25 376.99', strokeDashoffset: '-120.00' },
    ], 'das Segment waechst von 12 Uhr an seine Stelle; Ziel ist der Wert aus dem Markup');
    for (const mark of [lines, arc]) {
      assert.deepEqual(mark.calls[0].timing, { duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }, 'Dauer und Kurve aus Tokens, kein fill');
    }
    // Zweiter Aufruf (Zeitraum geblaettert, Reiter neu betreten): nichts.
    const again = chartMark();
    assert.equal(drawChartOnce('test-once', { lines: again }), 0);
    assert.equal(again.calls.length, 0);
  });
});

test('drawChartOnce: Balken wachsen aus der Grundlinie (scaleY), aus Tokens und ohne fill', async () => {
  await withChartEnv({}, async (drawChartOnce) => {
    const bars = [chartMark(), chartMark()];
    assert.equal(drawChartOnce('test-bars', { bars }), 2);
    for (const bar of bars) {
      assert.deepEqual(bar.calls[0].keyframes, [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }]);
      assert.deepEqual(bar.calls[0].timing, { duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    }
    assert.equal(drawChartOnce('test-bars', { bars: [chartMark()] }), 0, 'einmal je Sitzung');
  });
});

test('drawChartOnce: reduzierte Bewegung blendet die Marken nur kurz ein - keine Bewegung (Critique 2026-10-16, A5)', async () => {
  await withChartEnv({ reduced: true }, async (drawChartOnce) => {
    const lines = chartMark();
    const bar = chartMark();
    const arc = chartMark({ 'stroke-dasharray': '94.25 376.99' });
    assert.equal(drawChartOnce('test-reduced', { lines, arcs: [arc], bars: [bar] }), 3);
    for (const mark of [lines, arc, bar]) {
      assert.equal(mark.calls.length, 1);
      assert.deepEqual(mark.calls[0].keyframes, [{ opacity: 0 }, { opacity: 1 }], 'nur Deckkraft - kein clip-path, kein scale, kein Strich');
      assert.equal(mark.calls[0].timing.duration, 150, '--duration-sm (Rueckfall)');
    }
  });
});

test('drawChartOnce: verdeckter Tab und ein leeres Diagramm verbrauchen den Merker nicht', async () => {
  await withChartEnv({ visibility: 'hidden' }, async (drawChartOnce) => {
    const lines = chartMark();
    assert.equal(drawChartOnce('test-held', { lines }), 0);
    assert.equal(lines.calls.length, 0);
  });
  await withChartEnv({}, async (drawChartOnce) => {
    assert.equal(drawChartOnce('test-held', { lines: null, arcs: [] }), 0, 'ohne Marken kein Lauf');
    assert.equal(drawChartOnce('test-held', { lines: {} }), 0, 'ohne animate kein Lauf');
    const lines = chartMark();
    assert.equal(drawChartOnce('test-held', { lines }), 1, 'der erste echte Aufruf zeichnet');
  });
});

test('growBars: startet bei 0, und der Endwert kommt auch OHNE rAF (Timer-Rueckfall)', async () => {
  await withBarEnv({ raf: 'never' }, async (growBars, frames) => {
    const a = barEl('a', '0.4000');
    const b = barEl('b', '1.0000');
    const root = { querySelectorAll: () => [a, b] };
    assert.equal(growBars(root, { selector: '.bar', memo: 'test-timer' }), 2);
    assert.equal(a.value(), '0', 'der Balken steht fuer einen Frame am Startwert');
    assert.equal(frames.length, 1, 'ein Frame ist angefragt');
    // rAF feuert NIE (verdeckter Tab nach dem Start): der Timer muss es richten.
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(a.value(), '0.4000');
    assert.equal(b.value(), '1.0000');
    // Ein spaet doch noch feuernder Frame schreibt nichts Falsches mehr.
    frames[0]();
    assert.deepEqual(a.writes, ['0', '0.4000']);
  });
});

test('growBars: mit rAF setzt der Frame den Endwert, der Timer danach nichts mehr', async () => {
  await withBarEnv({ raf: 'never' }, async (growBars, frames) => {
    const a = barEl('a', '0.2500');
    growBars({ querySelectorAll: () => [a] }, { selector: '.bar', memo: 'test-raf' });
    frames[0]();
    assert.equal(a.value(), '0.2500');
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(a.writes, ['0', '0.2500'], 'genau ein Zuruecksetzen, genau ein Endwert');
  });
});

test('growBars: reduzierte Bewegung, verdeckter Tab und fehlendes rAF fassen den Endwert nicht an', async () => {
  for (const env of [{ reduced: true }, { visibility: 'hidden' }, { raf: 'missing' }]) {
    await withBarEnv(env, async (growBars) => {
      const a = barEl('a', '0.7000');
      const moved = growBars({ querySelectorAll: () => [a] }, { selector: '.bar', memo: `test-still-${JSON.stringify(env)}` });
      assert.equal(moved, 0, JSON.stringify(env));
      assert.deepEqual(a.writes, [], `${JSON.stringify(env)}: der Balken bleibt am Wert aus dem Markup`);
    });
  }
  // Nichts zu tun, nichts kaputt.
  const { growBars } = await import('../public/utils/chart-motion.ts');
  assert.equal(growBars(null, { selector: '.bar', memo: 'x' }), 0);
});

test('growBars: ein unveraenderter Balken ruehrt sich beim Neuzeichnen nicht, ein geaenderter waechst vom alten Wert', async () => {
  await withBarEnv({ raf: 'never' }, async (growBars, frames) => {
    const memo = 'test-memo';
    growBars({ querySelectorAll: () => [barEl('a', '0.4000'), barEl('b', '0.6000')] }, { selector: '.bar', memo });
    frames.splice(0).forEach((cb) => cb());
    // Neuzeichnen: neue Knoten, a gleich, b geaendert, c neu.
    const a = barEl('a', '0.4000');
    const b = barEl('b', '0.9000');
    const c = barEl('c', '0.1000');
    assert.equal(growBars({ querySelectorAll: () => [a, b, c] }, { selector: '.bar', memo }), 2);
    assert.deepEqual(a.writes, [], 'gleich geblieben: keine Bewegung');
    assert.equal(b.value(), '0.6000', 'geaendert: startet am zuletzt gezeigten Wert');
    assert.equal(c.value(), '0', 'neu: startet bei 0');
    frames.splice(0).forEach((cb) => cb());
    assert.equal(b.value(), '0.9000');
    assert.equal(c.value(), '0.1000');
  });
});

/*
 * toggleRegion (R16, Bewegung): der Zustand ist `hidden`, nicht die Animation.
 * Auf faellt `hidden` sofort; zu setzt es NACH dem Einklappen - und auch dann,
 * wenn `finish` nie kommt. Ein Oeffnen, das ein Zuklappen ueberholt, gewinnt.
 */
function regionEl({ hidden = true, animates = true } = {}) {
  const el = {
    hidden,
    style: {},
    calls: /** @type {{ keyframes: unknown; timing: Record<string, unknown> }[]} */ ([]),
    cancelled: 0,
    getBoundingClientRect: () => ({ height: 120 }),
    getAnimations: () => el.calls.map(() => ({ cancel: () => { el.cancelled += 1; } })),
  };
  if (animates) el.animate = (keyframes, timing) => { el.calls.push({ keyframes, timing }); return { finished: new Promise(() => {}) }; };
  return el;
}

test('toggleRegion: auf faellt hidden sofort, zu erst nach dem Einklappen - auch ohne finish', async () => {
  const { toggleRegion } = await import('../public/utils/collapse.ts');
  const savedGcs = global.getComputedStyle;
  const savedDoc = global.document;
  global.getComputedStyle = () => /** @type {CSSStyleDeclaration} */ (/** @type {unknown} */ ({ getPropertyValue: () => '', opacity: '1', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' }));
  global.document = /** @type {Document} */ (/** @type {unknown} */ ({ documentElement: {} }));
  try {
    const region = regionEl({ hidden: true });
    const opening = toggleRegion(/** @type {Parameters<typeof toggleRegion>[0]} */ (/** @type {unknown} */ (region)), true);
    assert.equal(region.hidden, false, 'der Inhalt ist im selben Moment erreichbar');
    assert.equal(region.calls.length, 1, 'die Hoehe zieht auf');
    await opening;

    const closing = toggleRegion(/** @type {Parameters<typeof toggleRegion>[0]} */ (/** @type {unknown} */ (region)), false);
    assert.equal(region.hidden, false, 'solange es einklappt, steht die Region noch');
    await closing; // `finished` loest nie auf - der Timer muss es tun
    assert.equal(region.hidden, true, 'der Zustand kommt an');
    assert.ok(region.cancelled > 0, 'die gehaltene Hoehe 0 ist verworfen');

    // Zuklappen, sofort wieder oeffnen: das Oeffnen gewinnt.
    region.hidden = false;
    const late = toggleRegion(/** @type {Parameters<typeof toggleRegion>[0]} */ (/** @type {unknown} */ (region)), false);
    toggleRegion(/** @type {Parameters<typeof toggleRegion>[0]} */ (/** @type {unknown} */ (region)), true);
    await late;
    assert.equal(region.hidden, false, 'ein ueberholtes Zuklappen raeumt nicht ab');

    // Ohne animate (und damit auch unter reduzierter Bewegung): im selben Takt.
    const plain = regionEl({ hidden: false, animates: false });
    await toggleRegion(/** @type {Parameters<typeof toggleRegion>[0]} */ (/** @type {unknown} */ (plain)), false);
    assert.equal(plain.hidden, true);
    await toggleRegion(/** @type {Parameters<typeof toggleRegion>[0]} */ (/** @type {unknown} */ (plain)), true);
    assert.equal(plain.hidden, false);
    await toggleRegion(null, true);
  } finally {
    if (savedGcs === undefined) delete global.getComputedStyle; else global.getComputedStyle = savedGcs;
    if (savedDoc === undefined) delete global.document; else global.document = savedDoc;
  }
});

/*
 * R19 (Entscheidung Ulas 2026-10-16): DIE KAPSEL MINIMIERT BEIM LESEN.
 * Die Entscheidung ist eine reine Funktion - Schwellen, Richtung und die
 * Ausnahmen oben/Ende/ohne Geste stehen hier ohne DOM.
 */
test('nextNavMinimized: abwaerts aus einer Geste minimiert, aufwaerts, oben und am Ende faehrt sie aus', () => {
  const open = { minimized: false, travel: 0 };
  const step = (s, top, delta, { max = 2000, gesture = true } = {}) => nextNavMinimized(s, { top, max, delta, gesture });
  // Kleine Strecken summieren sich in einer Richtung.
  let s = step(open, 100, 10);
  assert.equal(s.minimized, false);
  s = step(s, 120, NAV_MINIMIZE_DOWN - 10);
  assert.equal(s.minimized, true, `ab ${NAV_MINIMIZE_DOWN}px abwaerts`);
  // Ein Zittern gegen die Richtung setzt die Strecke zurueck, faehrt aber nicht aus.
  s = step(s, 117, -3);
  assert.equal(s.minimized, true, 'drei Pixel zurueck sind kein Aufwaertsscrollen');
  s = step(s, 100, -(NAV_MINIMIZE_UP - 3));
  assert.equal(s.minimized, false, `ab ${NAV_MINIMIZE_UP}px aufwaerts`);
  // Ohne Geste (Scroll-Restore, scrollIntoView) minimiert nichts ...
  assert.equal(step(open, 500, 400, { gesture: false }).minimized, false, 'ein Restore liest nicht');
  // ... aber zurueck geht es immer, auch im Nachschwung ohne Finger.
  assert.equal(step({ minimized: true, travel: 40 }, 300, -40, { gesture: false }).minimized, false);
  // Oben und am Seitenende ist sie ganz da.
  assert.deepEqual(step({ minimized: true, travel: 80 }, 4, 0), open, 'oben');
  assert.deepEqual(step({ minimized: true, travel: 80 }, 1999, 30), open, 'am Ende');
  // Ohne Bewegung (waagerechte Leiste) aendert sich nichts.
  const held = { minimized: true, travel: 30 };
  assert.equal(step(held, 300, 0), held);
});

// #3577: am Ende faehrt die Kapsel aus. Ein kurzer Wisch hoch und wieder runter
// klappte sie ein, und das Ende klappte sie sofort wieder aus.
test('nextNavMinimized: ein kurzer Wisch am Seitenende laesst die Kapsel stehen', () => {
  const max = 2000;
  /** @type {(state: { minimized: boolean, travel: number }, tops: number[]) => { state: { minimized: boolean }, seen: boolean[] }} */
  const swipe = (state, tops) => {
    const seen = tops.slice(1).map((top, i) => {
      state = nextNavMinimized(state, { top, max, delta: top - tops[i], gesture: true });
      return state.minimized;
    });
    return { state, seen };
  };
  const atEnd = { minimized: false, travel: 0 };
  assert.deepEqual(swipe(atEnd, [2000, 1950, 1900, 1930, 1960, 2000]).seen, [false, false, false, false, false]);
  // Weiter oben wird wieder gelesen.
  assert.equal(swipe(atEnd, [1000, 1040]).state.minimized, true);
  // Die Grenze selbst, und eine schon kleine Kapsel bleibt bis zum Ende klein.
  assert.equal(nextNavMinimized(atEnd, { top: max - 240, max, delta: 40, gesture: true }).minimized, true);
  assert.equal(nextNavMinimized(atEnd, { top: max - 240 + 1, max, delta: 40, gesture: true }).minimized, false);
  assert.equal(swipe({ minimized: true, travel: 60 }, [1700, 1800, 1900]).state.minimized, true);
});

// Review #2049: renderAppShell() baut die Shell bei Logout/Login neu, mit einer
// NEUEN Kapsel. Der Router hielt den alten Minimierer (`!navMinimizer`), der an
// der abgehaengten Kapsel hing - die neue minimierte nie. bindNavMinimize haengt
// den alten ab und legt fuer die neue Kapsel einen neuen an.
test('bindNavMinimize: eine neue Kapsel bekommt einen neuen Minimierer, der alte haengt ab', () => {
  const savedElement = globalThis.Element;
  globalThis.Element = class {};
  const listeners = new Map();
  const classes = (set = new Set()) => ({
    set,
    contains: (c) => set.has(c),
    toggle: (c, on) => { if (on) set.add(c); else set.delete(c); return on; },
    remove: (c) => set.delete(c),
  });
  const doc = {
    documentElement: { classList: classes() },
    addEventListener: (type, fn) => listeners.set(`${type}`, [...(listeners.get(type) ?? []), fn]),
    removeEventListener: (type, fn) => listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn)),
  };
  const makeNav = () => ({ classList: classes(), getClientRects: () => [{}] });
  const port = Object.assign(new globalThis.Element(), {
    scrollTop: 100, scrollHeight: 3000, clientHeight: 800,
    closest: (sel) => (sel === '.app-content' ? {} : null),
  });
  const fire = (type, target) => (listeners.get(type) ?? []).forEach((fn) => fn({ target }));
  const readDown = () => {
    fire('wheel', port);
    fire('scroll', port);
    port.scrollTop += NAV_MINIMIZE_DOWN + 6;
    fire('scroll', port);
  };
  try {
    const oldNav = makeNav();
    const first = bindNavMinimize(null, /** @type {Parameters<typeof bindNavMinimize>[1]} */ (/** @type {unknown} */ (oldNav)), /** @type {Parameters<typeof bindNavMinimize>[2]} */ (/** @type {unknown} */ ({ doc })));
    readDown();
    assert.equal(oldNav.classList.contains('nav-bottom--minimized'), true, 'die erste Kapsel minimiert beim Lesen');
    assert.equal(doc.documentElement.classList.contains('nav-minimized'), true);
    assert.equal(bindNavMinimize(first, /** @type {Parameters<typeof bindNavMinimize>[1]} */ (/** @type {unknown} */ (oldNav)), /** @type {Parameters<typeof bindNavMinimize>[2]} */ (/** @type {unknown} */ ({ doc }))), first, 'dieselbe Kapsel behaelt ihren Minimierer');

    // Logout/Login: renderAppShell() setzt eine neue Kapsel ein.
    const newNav = makeNav();
    const second = bindNavMinimize(first, /** @type {Parameters<typeof bindNavMinimize>[1]} */ (/** @type {unknown} */ (newNav)), /** @type {Parameters<typeof bindNavMinimize>[2]} */ (/** @type {unknown} */ ({ doc })));
    assert.notEqual(second, first, 'die neue Kapsel bekommt einen eigenen Minimierer');
    assert.equal(listeners.get('scroll').length, 1, 'der alte hoert nicht mehr zu');
    assert.equal(doc.documentElement.classList.contains('nav-minimized'), false,
      'der Zustand der alten Kapsel bleibt nicht am Root haengen');
    port.scrollTop = 100;
    readDown();
    assert.equal(newNav.classList.contains('nav-bottom--minimized'), true, 'die neue Kapsel minimiert');
    second.expand();
    assert.equal(newNav.classList.contains('nav-bottom--minimized'), false, 'expand() trifft die neue Kapsel');
    second.destroy();
  } finally {
    globalThis.Element = savedElement;
  }
});

// R20 (Re-Critique 2026-10-17 a6 P2, 200+ Aufgaben bei 4x CPU): stagger las
// seinen Dauer-Default per getComputedStyle direkt nach dem Einsetzen der Liste
// (erzwungene Stilrechnung, 210 ms) und animierte jede der 200 Zeilen.
test('R20: Bewegungs-Tokens werden einmal gelesen, stagger animiert nur den Anfang der Liste', () => {
  const savedGcs = globalThis.getComputedStyle; const savedDoc = globalThis.document;
  let reads = 0;
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ documentElement: { classList: { contains: () => false } } }));
  globalThis.getComputedStyle = () => /** @type {CSSStyleDeclaration} */ ({ getPropertyValue: (name) => { reads += 1; return name === '--duration-md' ? '200ms' : ''; } });
  try {
    assert.equal(durationToken('--duration-md', 1), 200);
    assert.equal(durationToken('--duration-md', 1), 200);
    assert.equal(reads, 1, 'jeder Aufruf liest die Wurzel erneut - nach einem Neuzeichnen eine Stilrechnung des ganzen Dokuments');
    const rows = Array.from({ length: 200 }, () => animRow());
    stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (rows)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host: {} })));
    assert.equal(rows.filter((r) => r.calls.length).length, STAGGER_ROWS, 'alle 200 Zeilen bekommen eine Animation');
    assert.ok(STAGGER_ROWS >= 16 && STAGGER_ROWS <= 40, 'ein hoher Bildschirm voll, nicht mehr');
  } finally {
    globalThis.getComputedStyle = savedGcs; globalThis.document = savedDoc;
  }
});

// R20 (Entscheidung Ulas 2026-10-17): DIE MINIMIERTE KAPSEL IST EINE PILLE.
test('navPillGeometry: die Pille ist das aktive Ziel plus Polster, das Ziel wandert an den Anfang', () => {
  // 390px: fuenf Slots zu 62px ab x=17 (Kapsel 8 + Rand 1 + Polster 8), aktiv der dritte.
  const slot = (i) => ({ left: 17 + i * 62, right: 79 + i * 62, width: 62 });
  assert.deepEqual(navPillGeometry({ first: slot(0), active: slot(2), padStart: 8, border: 1 }),
    { width: 80, shift: -124, itemWidth: 62 });
  assert.deepEqual(navPillGeometry({ first: slot(0), active: slot(0), padStart: 8, border: 1 }).shift, 0,
    'ist das erste aktiv, bewegt sich nichts');
  // RTL: das erste Ziel steht rechts, das aktive wandert nach rechts.
  const rtl = (i) => ({ left: 311 - i * 62, right: 373 - i * 62, width: 62 });
  assert.equal(navPillGeometry({ first: rtl(0), active: rtl(3), padStart: 8, border: 1, rtl: true }).shift, 186);
  // Tablet: Slots ~99px - die Pille bleibt hoechstens 64px Inhalt breit, das Ziel mittig darin.
  const wide = (i) => ({ left: 146 + i * 99, right: 245 + i * 99, width: 99 });
  const g = navPillGeometry({ first: wide(0), active: wide(2), padStart: 8, border: 1 });
  assert.equal(g.width, 8 * 2 + NAV_PILL_MAX_INNER + 2);
  assert.equal(g.shift, -198 - (99 - NAV_PILL_MAX_INNER) / 2, 'das Ziel steht in der Mitte der Pille');
  assert.ok(NAV_PILL_MAX_INNER >= 48, 'sichtbar und tippbar bleibt mindestens ein 48px-Ziel');
});

test('watchNavMinimize R20: ein Tipp auf die Pille faehrt sie aus, statt zu navigieren', () => {
  const savedElement = globalThis.Element;
  globalThis.Element = class {};
  const docListeners = new Map();
  const navListeners = new Map();
  const classes = (set = new Set()) => ({
    set, contains: (c) => set.has(c),
    toggle: (c, on) => { if (on) set.add(c); else set.delete(c); return on; },
    remove: (c) => set.delete(c),
  });
  const add = (map) => (type, fn) => map.set(type, [...(map.get(type) ?? []), fn]);
  const doc = {
    documentElement: { classList: classes() },
    addEventListener: add(docListeners),
    removeEventListener: (type, fn) => docListeners.set(type, (docListeners.get(type) ?? []).filter((f) => f !== fn)),
  };
  const nav = {
    classList: classes(), getClientRects: () => [{}],
    addEventListener: add(navListeners),
    removeEventListener: (type, fn) => navListeners.set(type, (navListeners.get(type) ?? []).filter((f) => f !== fn)),
  };
  const port = Object.assign(new globalThis.Element(), {
    scrollTop: 100, scrollHeight: 3000, clientHeight: 800,
    closest: (sel) => (sel === '.app-content' ? {} : null),
  });
  const fire = (map, type, event) => (map.get(type) ?? []).forEach((fn) => fn(event));
  try {
    const m = bindNavMinimize(null, /** @type {Parameters<typeof bindNavMinimize>[1]} */ (/** @type {unknown} */ (nav)), /** @type {Parameters<typeof bindNavMinimize>[2]} */ (/** @type {unknown} */ ({ doc })));
    fire(docListeners, 'wheel', { target: port });
    fire(docListeners, 'scroll', { target: port });
    port.scrollTop += NAV_MINIMIZE_DOWN + 6;
    fire(docListeners, 'scroll', { target: port });
    assert.equal(nav.classList.contains('nav-bottom--minimized'), true);
    let prevented = false; let stopped = false;
    fire(navListeners, 'pointerdown', {});
    fire(navListeners, 'click', { detail: 1, target: null, preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; } });
    assert.equal(nav.classList.contains('nav-bottom--minimized'), false, 'die Pille faehrt nicht aus');
    assert.ok(prevented && stopped, 'der Tipp auf die Pille navigiert noch (oder fuehrt nach oben)');
    // Ausgefahren ist ein Tipp ein Tipp.
    prevented = false;
    fire(navListeners, 'pointerdown', {});
    fire(navListeners, 'click', { detail: 1, target: null, preventDefault: () => { prevented = true; }, stopPropagation: () => {} });
    assert.equal(prevented, false, 'ausgefahren wird ein Tipp abgefangen');
    m.destroy();
    assert.equal((navListeners.get('click') ?? []).length, 0, 'der Zuhoerer bleibt nach destroy()');
  } finally {
    globalThis.Element = savedElement;
  }
});

test('watchNavCapsuleHeight: minimiert oder auf dem Rueckweg misst die Kapsel nicht - die Zone steht still (R19)', () => {
  const saved = globalThis.ResizeObserver;
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe() {}
    disconnect() {}
  };
  const props = new Map();
  const root = { style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) } };
  let state = '';
  const items = { isConnected: true, closest: (sel) => (state && sel.includes(state) ? {} : null) };
  try {
    watchNavCapsuleHeight(/** @type {Parameters<typeof watchNavCapsuleHeight>[0]} */ (/** @type {unknown} */ (items)), /** @type {Parameters<typeof watchNavCapsuleHeight>[1]} */ (/** @type {unknown} */ (root)));
    const fire = (blockSize) => observers[0].cb([{ target: items, borderBoxSize: [{ blockSize }] }]);
    fire(64);
    state = 'nav-bottom--minimized';
    fire(56);
    assert.equal(props.get('--nav-capsule-height'), '64px', 'minimiert gilt die ausgefahrene Hoehe weiter');
    state = 'nav-bottom--settling';
    fire(60);
    assert.equal(props.get('--nav-capsule-height'), '64px', 'Zwischenhoehen auf dem Rueckweg zaehlen nicht');
    state = '';
    fire(72);
    assert.equal(props.get('--nav-capsule-height'), '72px', 'ausgefahren misst sie wieder');
  } finally {
    globalThis.ResizeObserver = saved;
  }
});

/* Enter bestaetigt bei japanischer, koreanischer oder chinesischer Eingabe
 * (IME) erst die Umwandlung. Ein eigener keydown-Handler, der auf Enter
 * absendet oder einen Vorschlag uebernimmt, speichert sonst einen halb
 * geschriebenen Text. Safari meldet das bestaetigende Enter teils schon mit
 * isComposing=false, aber keyCode 229 (WebKit-Bug 165004).
 */
test('isImeComposing erkennt das Enter einer laufenden IME-Umwandlung', () => {
  assert.equal(typeof isImeComposing, 'function', 'utils/tactile.ts exportiert isImeComposing');
  assert.equal(isImeComposing(/** @type {KeyboardEvent} */ (/** @type {unknown} */ ({ key: 'Enter', isComposing: true, keyCode: 13 }))), true);
  assert.equal(isImeComposing(/** @type {KeyboardEvent} */ (/** @type {unknown} */ ({ key: 'Enter', isComposing: false, keyCode: 229 }))), true, 'Safari');
  assert.equal(isImeComposing(/** @type {KeyboardEvent} */ (/** @type {unknown} */ ({ key: 'Enter', isComposing: false, keyCode: 13 }))), false);
  assert.equal(isImeComposing(/** @type {KeyboardEvent} */ (/** @type {unknown} */ ({}))), false);
});

test('jeder Enter-Handler eines Textfelds fragt isImeComposing', () => {
  // Ein Handler, der Enter OHNE Leertaste prueft, gehoert einem Textfeld;
  // Enter-oder-Leertaste ist die Tastaturbedienung eines Knopfs. Die
  // Listenzeile in master-detail.js ist kein Textfeld.
  const allowed = new Set(['utils/master-detail.ts']);
  const root = fileURLToPath(new URL('../public/', import.meta.url));
  const offenders = [];
  for (const rel of appSources()) {
    if (allowed.has(rel)) continue;
    const lines = readFileSync(root + rel, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/\.key\s*[!=]==\s*'Enter'/.test(line) || /'\s'/.test(line)) return;
      const handler = lines.slice(Math.max(0, i - 15), i + 1).join('\n');
      // palette-combobox.js prueft inline (laedt ohne Browser-Loader, kein Import).
      if (!/isImeComposing\(|keyCode === 229/.test(handler)) offenders.push(`${rel}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], 'Enter ohne IME-Pruefung');
});

// R21 S7: beim Andocken rueckt die Reiter-Leiste um die Breite des Titels.
// Gehalten wurden zuerst ihre Reiter - der Kasten der Leiste selbst sprang und
// zaehlte als Layout-Shift (0,0091 beim Scrollen der Haushaltshilfe, 390px).
// Die Leiste wird als Ganzes gehalten und gleitet: 0.
test('R21 S7: angedockt gleitet die Leiste als Ganzes, nicht nur ihre Reiter', async () => {
  const { readFileSync } = await import('./read-source.js');
  const src = readFileSync(new URL('../public/utils/collapsing-header.ts', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('const setDocked = '), src.indexOf('const onModuleCollapse'));
  assert.match(fn, /flipSnapshotElements\(\[tabs\]\)/, 'der Kasten der Leiste wird gehalten');
  assert.doesNotMatch(fn, /flipSnapshotElements\(\[\.\.\.tabs\.children\]\)/);
  assert.match(fn, /holdThenGlide\(before\)/);
});

/**
 * R22 (Critique a2 P2 "lange Listen", D22): DIE ZEICHEN KOMMEN JE ZEILE IN
 * SICHT-REIHENFOLGE. Die Aufgaben zeichneten je GRUPPE (R20): eine Gruppe mit
 * 120 Aufgaben bekam alle Zeichen im Frame des Wechsels, und der Einkauf
 * ersetzte gleich alle. Sofort: was ausserhalb der Zeilen steht und die ersten
 * `rowsNow` Zeilen; der Rest in eigenen Tasks, ein neueres Zeichnen bricht ab.
 */
test('R22 D22: drawIconsInSightOrder zeichnet je Zeile, der Rest folgt in eigenen Tasks', async () => {
  const replaced = [];
  global.window.lucide = { createIcons: (/** @type {any} */ { el }) => replaced.push(el.id) };
  try {
    const rows = Array.from({ length: 40 }, (_, i) => ({ i }));
    const nodes = [{ id: 'kopf', closest: () => null },
      ...rows.map((row) => ({ id: `z${row.i}`, isConnected: row.i !== 39, closest: (sel) => (sel === '.swipe-row' ? row : null) }))];
    const listEl = { querySelectorAll: (sel) => (sel === '.swipe-row' ? rows : sel === 'i[data-lucide]' ? nodes : []) };
    drawIconsInSightOrder(listEl, { rowSelector: '.swipe-row', rowsNow: 30, chunk: 4 });
    assert.equal(replaced.length, 31, 'im selben Frame: der Kopf und die ersten 30 Zeilen, auch wenn sie in EINER Gruppe stehen');
    assert.ok(replaced.includes('kopf') && !replaced.includes('z30'));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(replaced.length, 40, 'der Rest folgt in Happen; was nicht mehr haengt, bleibt liegen');
    assert.ok(!replaced.includes('z39'));

    replaced.length = 0;
    drawIconsInSightOrder(listEl, { rowSelector: '.swipe-row', rowsNow: 30, chunk: 4 });
    drawIconsInSightOrder(listEl, { rowSelector: '.swipe-row', rowsNow: 30, chunk: 4 });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(replaced.filter((id) => id === 'z31').length, 1, 'ein neueres Zeichnen bricht den alten Nachlauf ab');
  } finally {
    delete global.window.lucide;
  }
});

/**
 * Critique R22-F (F2.1): LANGE LISTEN - ERST WAS IM BILD STEHT, DER REST IN
 * HAPPEN (utils/row-fill.ts). Der Wechsel in die Aufgaben mit 261 Eintraegen
 * hielt das alte Bild 276 ms (mobil, 4x CPU), der Einkauf 216 ms, am Laptop
 * 315 bzw. 396 ms - fast alles fuer Zeilen, die niemand sah.
 *
 * Gefahren wird der Baustein an einer kleinen DOM-Attrappe mit Geometrie:
 * jede Zeile und jeder Platzhalter ist 50px hoch, das Fenster 200px - im
 * Bild stehen also vier Zeilen, mit dem Vorlauf (ein Viertel) fuenf.
 */
const ROW_H = 50;
class FakeEl {
  constructor(attrs = {}) {
    this.attrs = { ...attrs };
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.root = false;
  }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n.root; }
  get className() { return this.attrs.class ?? ''; }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
  get previousElementSibling() { const s = this.parentNode?.children ?? []; return s[s.indexOf(this) - 1] ?? null; }
  get nextElementSibling() { const s = this.parentNode?.children ?? []; const i = s.indexOf(this); return i < 0 ? null : s[i + 1] ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  remove() { if (!this.parentNode) return; this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
  closest() { return null; }
  /** Nur das Markup dieser Tests: `<div a="b" ...></div>` hintereinander. */
  insertAdjacentHTML(where, html) {
    if (where !== 'beforebegin' && where !== 'beforeend') throw new Error(`unerwartet: ${where}`);
    const made = [...html.matchAll(/<div ([^>]*)><\/div>/g)].map(([, a]) => {
      const el = new FakeEl(Object.fromEntries([...a.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v])));
      return el;
    });
    const parent = where === 'beforeend' ? this : this.parentNode;
    const at = where === 'beforeend' ? parent.children.length : parent.children.indexOf(this);
    for (const el of made) el.parentNode = parent;
    parent.children.splice(at, 0, ...made);
  }
  /**
   * Knoten vor diesen setzen - wie eine lit-Seite ihre Zeilen uebergibt (`elementsOf`).
   * @param {...FakeEl} nodes
   */
  before(...nodes) {
    const parent = this.parentNode;
    const at = parent.children.indexOf(this);
    for (const el of nodes) el.parentNode = parent;
    parent.children.splice(at, 0, ...nodes);
  }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) {
    const m = sel.match(/^\.([\w-]+)\[([\w-]+)\]$/);
    if (!m) throw new Error(`unerwarteter Selektor: ${sel}`);
    return this.all().filter((el) => el.className.split(' ').includes(m[1]) && m[2] in el.attrs);
  }
  /** Zeilen stehen untereinander, jede 50px, in DOM-Reihenfolge des Wirts. */
  getBoundingClientRect() {
    let host = this; while (host.parentNode && !host.root) host = host.parentNode;
    const leaves = host.all().filter((el) => !el.children.length);
    const i = leaves.indexOf(this);
    const top = i < 0 ? 0 : i * ROW_H;
    return { top, bottom: top + ROW_H, height: ROW_H };
  }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn); }
  fire(type) { for (const fn of [...(this.listeners[type] ?? [])]) fn({ type }); }
}

const rowFill = await import('../public/utils/row-fill.ts');
const scrollRestore = await import('../public/utils/scroll-restore.ts');

/** Ein Wirt mit EINEM Zeilentraeger, wie `#task-list > .task-group > .row-carrier`. */
function fillHost() {
  const host = new FakeEl({ id: 'liste' });
  host.root = true;
  host.insertAdjacentHTML('beforeend', '<div class="row-carrier"></div>');
  return { host, carrier: host.children[0] };
}

async function withViewport(fn) {
  const saved = { innerHeight: global.window.innerHeight, raf: global.requestAnimationFrame, doc: global.document };
  global.window.innerHeight = 200;
  global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  global.document = /** @type {Document} */ (/** @type {unknown} */ ({ visibilityState: 'visible' }));
  try { await fn(); } finally {
    if (saved.innerHeight === undefined) delete global.window.innerHeight; else global.window.innerHeight = saved.innerHeight;
    if (saved.raf === undefined) delete global.requestAnimationFrame; else global.requestAnimationFrame = saved.raf;
    if (saved.doc === undefined) delete global.document; else global.document = saved.doc;
  }
}

const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0)); };
const ids = (carrier) => carrier.children.map((c) => c.getAttribute('data-id') ?? 'P');

test('R22-F F2.1: der erste Aufbau zeichnet nur, was im Bild steht - der Rest kommt nach dem Bild', async () => {
  await withViewport(async () => {
    const { host, carrier } = fillHost();
    const items = Array.from({ length: 20 }, (_, i) => i);
    const rendered = [];
    const render = (i) => { rendered.push(i); return `<div class="row" data-id="${i}"></div>`; };
    const fill = rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (host)));
    assert.equal(fill.lazy, true, 'der erste Aufbau eines Traegers ist der aufgeschobene');
    carrier.insertAdjacentHTML('beforeend', fill.rows(items, render));
    assert.equal(rendered.length, 0, 'Platzhalter kosten kein Zeilen-Markup');
    assert.equal(carrier.children.length, 20, 'jede Zeile hat ihren Platzhalter - die Laenge des Bildlaufs stimmt');

    const drawn = [];
    fill.start({ onRows: (rows) => drawn.push(...rows.map((r) => r.getAttribute('data-id'))) });
    assert.deepEqual(ids(carrier).slice(0, 6), ['0', '1', '2', '3', '4', 'P'], 'im selben Frame: das Bild und ein Viertel darunter');
    assert.deepEqual(drawn, ['0', '1', '2', '3', '4'], 'die neuen Zeilen gehen an onRows (Zeichen, Wischgeste)');

    await settle();
    assert.deepEqual(ids(carrier), items.map(String), 'danach in Happen der Rest, in Reihenfolge und ohne Platzhalter');
    assert.equal(rendered.length, 20, 'jede Zeile genau einmal gebaut');
    assert.equal(drawn.length, 20);
    assert.deepEqual(host.listeners.pointerdown, [], 'fertig gefuellt: kein Zuhoerer bleibt haengen');
  });
});

test('R22-F F2.1, Phase 4 2c: eine lit-Seite uebergibt ihre Zeilen als Knoten - sie fuellen wie Markup', async () => {
  // Aufgaben zeichnen mit lit-html und reichen jede Zeile als ihre Elemente
  // (`elementsOf`, tasks/views/list.ts); Einkauf und Kalender bleiben beim
  // Markup-String des Falls darueber.
  await withViewport(async () => {
    const { host, carrier } = fillHost();
    const items = Array.from({ length: 12 }, (_, i) => i);
    /** @param {number} i @returns {Node[]} */
    const render = (i) => /** @type {Node[]} */ (/** @type {unknown} */ ([new FakeEl({ class: 'row', 'data-id': String(i) })]));
    const fill = rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (host)));
    carrier.insertAdjacentHTML('beforeend', fill.rows(items, render));
    /** @type {(string | null)[]} */
    const drawn = [];
    fill.start({ onRows: (rows) => drawn.push(...rows.map((r) => r.getAttribute('data-id'))) });
    assert.deepEqual(ids(carrier).slice(0, 6), ['0', '1', '2', '3', '4', 'P'], 'im selben Frame: das Bild und ein Viertel darunter');
    await settle();
    assert.deepEqual(ids(carrier), items.map(String), 'die Knoten stehen in Reihenfolge, kein Platzhalter bleibt');
    assert.deepEqual(drawn, items.map(String), 'jede Knoten-Zeile geht an onRows');
  });
});

test('R22-F F2.1: jeder weitere Aufbau und jeder Rueckweg zeichnet ganz', async () => {
  await withViewport(async () => {
    const { host } = fillHost();
    rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (host)));
    const again = rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (host)));
    assert.equal(again.lazy, false, 'Schreiben, Suche, Filter: die Wege danach suchen ihre Zeile sofort');
    assert.equal(again.rows([1, 2], (i) => `<div class="row" data-id="${i}"></div>`), '<div class="row" data-id="1"></div><div class="row" data-id="2"></div>');

    scrollRestore.noteRestoringScroll(true);
    try {
      const back = rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (fillHost().host)));
      assert.equal(back.lazy, false, 'der Rueckweg braucht die echte Hoehe der Zeilen ueber dem Ziel (D2)');
    } finally {
      scrollRestore.noteRestoringScroll(false);
    }
    assert.equal(rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (fillHost().host)), { progressive: false }).lazy, false);
  });
});

test('R22-F F2.1: eine Eingabe vor dem Ende fuellt sofort, ein neuer Aufbau beendet den alten', async () => {
  await withViewport(async () => {
    const { host, carrier } = fillHost();
    const render = (i) => `<div class="row" data-id="${i}"></div>`;
    const fill = rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (host)));
    carrier.insertAdjacentHTML('beforeend', fill.rows(Array.from({ length: 12 }, (_, i) => i), render));
    fill.start();
    assert.ok(ids(carrier).includes('P'));
    host.fire('pointerdown');
    assert.deepEqual(ids(carrier), Array.from({ length: 12 }, (_, i) => String(i)), 'der Tipp findet jede Zeile');

    const second = fillHost();
    const calls = [];
    const f2 = rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (second.host)));
    second.carrier.insertAdjacentHTML('beforeend', f2.rows(Array.from({ length: 12 }, (_, i) => i), (i) => { calls.push(i); return render(i); }));
    f2.start();
    const before = calls.length;
    // Der naechste Aufbau ersetzt die Zeilen - was der alte noch fuellen wollte, faellt weg.
    rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (second.host)));
    second.carrier.children.splice(0);
    await settle();
    assert.equal(calls.length, before, 'kein Happen nach dem neuen Aufbau');

    // flushRowFill: ein Weg, der eine bestimmte Zeile braucht (Deep-Link).
    const third = fillHost();
    const f3 = rowFill.beginRowFill(/** @type {Parameters<typeof rowFill.beginRowFill>[0]} */ (/** @type {unknown} */ (third.host)));
    third.carrier.insertAdjacentHTML('beforeend', f3.rows(Array.from({ length: 12 }, (_, i) => i), render));
    f3.start();
    rowFill.flushRowFill(/** @type {Parameters<typeof rowFill.flushRowFill>[0]} */ (/** @type {unknown} */ (third.host)));
    assert.ok(!ids(third.carrier).includes('P'));
  });
});
