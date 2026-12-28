/**
 * Modul: Guard - Kuechentimer der Wandflaeche (#844)
 * Zweck: Der Timer ist das erste Bedienelement auf einer Flaeche, die als
 *        "reine Anzeige" angelegt wurde. Er bricht die Zusage nicht, aber er
 *        markiert ihren Rand - und der Kopfkommentar von `utils/wall-mode.ts`
 *        haelt seit #844 eine AUFNAHMEREGEL statt einer Ausnahme fest. Diese
 *        Suite prueft die vier Bedingungen dieser Regel an der laufenden Wand und
 *        am Modul, nicht am Vorsatz:
 *          (a) navigiert nicht, (b) aendert nichts am Haushalt,
 *          (c) bleibt auf diesem Geraet, (d) ist aus zwei Metern bedienbar.
 *        Dazu die Zustandsableitung, die den ganzen Timer traegt: aus EINER
 *        gespeicherten Zahl - was die Flaeche ueberleben laesst, dass sie beim
 *        stillen Refresh neu gebaut wird.
 * Ausfuehren: npm run test:wall-timer
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DESKTOP, parseHtml, sheet, token } from './css-cascade.js';
import { withOverview } from './overview-harness/index.js';

register('./test-browser-loader.mjs', import.meta.url);

// Ein localStorage, das sich wie eines verhaelt - der Timer liest und schreibt
// nichts anderes. Muss VOR dem Import stehen: das Modul greift beim ersten
// Aufruf darauf zu.
const store = new Map();
global.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const {
  readWallTimer, startWallTimer, clearWallTimer, formatWallTimer,
  renderWallTimer, WALL_TIMER_PRESETS, wireWallTimer, extendWallTimer,
} = await import('../public/components/wall-timer.ts');

test.beforeEach(() => store.clear());

// --------------------------------------------------------
// Der Zustand ist eine Zahl
// --------------------------------------------------------

test('ohne Eintrag laeuft keiner', () => {
  assert.equal(readWallTimer().state, 'idle');
});

test('ein Zeitpunkt in der Zukunft laeuft, einer in der Vergangenheit ist fertig', () => {
  const now = 1_700_000_000_000;
  startWallTimer(5, now);
  assert.equal(readWallTimer(now).state, 'running');
  assert.equal(readWallTimer(now + 4 * 60_000).state, 'running', 'eine Minute vor Schluss laeuft er noch');
  assert.equal(readWallTimer(now + 5 * 60_000).state, 'done', 'auf die Sekunde genau ist er fertig');
  assert.equal(readWallTimer(now + 60 * 60_000).state, 'done', 'und bleibt es, bis jemand quittiert');
});

test('Abbrechen und Quittieren gehen denselben Weg', () => {
  startWallTimer(5);
  clearWallTimer();
  assert.equal(readWallTimer().state, 'idle');
});

test('ein unlesbarer Eintrag ist kein Timer, kein NaN in der Anzeige', () => {
  // Ein fremder Wert im Storage (Handarbeit, alte Version, halber Schreibvorgang)
  // darf nicht als "00:NaN" ueber die Wand laufen.
  global.localStorage.setItem('yuvomi-wall-timer', 'gestern');
  assert.equal(readWallTimer().state, 'idle');
});

test('der laufende Timer ueberlebt einen Neuaufbau der Flaeche', () => {
  // Die eigentliche Eigenschaft: der stille Refresh baut die Wand regelmaessig
  // neu. Ein Zustand im DOM oder im Modul waere dabei jedes Mal weg - deshalb
  // liest jede Ableitung aus dem Storage, nicht aus einer Variablen.
  const now = 1_700_000_000_000;
  startWallTimer(10, now);
  const ersteAnzeige = renderWallTimer(readWallTimer(now)).display;
  const zweiteAnzeige = renderWallTimer(readWallTimer(now + 1000)).display;
  assert.match(ersteAnzeige, /10:00/, 'frisch gestartet');
  assert.match(zweiteAnzeige, /09:59/, 'eine Sekunde spaeter, ohne dass etwas im DOM ueberlebt haette');
});

test('mm:ss rundet auf: ein angebrochener Rest ist fuer den Lesenden noch da', () => {
  assert.equal(formatWallTimer(0), '00:00');
  assert.equal(formatWallTimer(400), '00:01', 'vier Zehntel sind noch eine Sekunde');
  assert.equal(formatWallTimer(59_000), '00:59');
  assert.equal(formatWallTimer(60_000), '01:00');
  assert.equal(formatWallTimer(30 * 60_000), '30:00', 'die laengste Voreinstellung bleibt zweistellig');
  assert.equal(formatWallTimer(-5000), '00:00', 'ein negativer Rest ist keine negative Zeit');
});

// --------------------------------------------------------
// Die Aufnahmeregel aus wall-mode.js, am Markup geprueft
// --------------------------------------------------------

test('(a) der Timer navigiert nicht - kein Link, keine Route, kein Modal', () => {
  const now = 1_700_000_000_000;
  const stuecke = [
    renderWallTimer({ state: 'idle', remainingMs: 0 }),
    (startWallTimer(5, now), renderWallTimer(readWallTimer(now))),
    renderWallTimer({ state: 'done', remainingMs: 0 }),
  ];
  // Reichweite zuerst: ein Pruefer, der auf leeres Markup schaut, meldet sonst
  // fehlerfrei "keine Verstoesse".
  const markup = stuecke.map((s) => s.display + s.controls);
  assert.equal(markup.filter((m) => m.trim().length > 0).length, 3, 'drei Zustaende haben Markup');
  for (const m of markup) {
    assert.ok(!/<a\b|href=|data-route=|data-modal|openModal/.test(m),
      `ein Zustand des Timers fuehrt von der Wand weg: ${m.slice(0, 120)}`);
  }
});

test('(b) er aendert nichts am Haushalt, (c) er bleibt auf diesem Geraet: gespeichert wird EINE Zahl, geschickt nichts', async () => {
  await withWall({}, async (page) => {
    const before = [...page.localStore.map.keys()];
    const asked = page.asked.length;
    page.tap('[data-wall-timer-start="5"]');
    await page.settle();
    assert.deepEqual([...page.localStore.map.keys()].filter((k) => !before.includes(k)), ['yuvomi-wall-timer']);
    await page.click('wall-timer-stop');
    assert.deepEqual([...page.localStore.map.keys()], before, 'der Abbruch laesst nichts zurueck');
    // Die Flaeche baut sich neu und liest dabei ihre Daten; geschrieben wird nichts.
    const later = page.asked.slice(asked);
    assert.ok(later.length > 0, 'Reichweite: die Abrufe des Neuaufbaus stehen im Protokoll');
    assert.deepEqual(later.filter((/** @type {string} */ x) => !x.startsWith('/') || /timer/i.test(x)), []);
    assert.equal(page.sessionStore.map.size, 0);
  });
});

test('(d) er ist aus zwei Metern bedienbar - wenige grosse Ziele, kein Eingabefeld', () => {
  const { controls } = renderWallTimer({ state: 'idle', remainingMs: 0 });
  const knoepfe = controls.match(/<button/g) ?? [];
  assert.equal(knoepfe.length, WALL_TIMER_PRESETS.length, 'ein Knopf je Voreinstellung');
  assert.ok(WALL_TIMER_PRESETS.length <= 6, 'mehr als eine Handvoll trifft aus zwei Metern niemand');
  assert.ok(!/<input|<select|contenteditable/.test(controls),
    'ein Tastenfeld ist aus zwei Metern nicht bedienbar');
  // Und ohne Auswahl-Ebene davor: ein Tipp startet, nicht zwei.
  assert.ok(!/<details|aria-expanded|data-popover/.test(controls),
    'ein Menue waere ein zweiter Tipp - und sein offener Zustand ueberlebte den stillen Refresh nicht');
});

// --------------------------------------------------------
// Der Timer auf der laufenden Wand
// --------------------------------------------------------
// Dass der Foto-Screensaver `data-wall-timer` liest und dann nur verschiebt,
// misst test:screensaver-idle ("a running kitchen timer postpones ...").

/** Die Toene, ueber die Faelle hinweg EINE Liste: das Modul behaelt seinen Audiokontext. @type {number[]} */
const rung = [];

/**
 * Die Uebersicht im Wandmodus. Der Sekundentakt laeuft nur mit `second()`, jeder
 * Ton der drei Schlaege steht in `rung`.
 * @param {Record<string, unknown>} options
 * @param {(page: any) => Promise<void>} fn
 */
async function withWall(options, fn) {
  /** @type {Map<object, () => void>} */
  const ticks = new Map();
  rung.length = 0;
  const param = () => ({ setValueAtTime() {}, linearRampToValueAtTime() {} });
  class AudioContext {
    currentTime = 0;
    destination = {};
    createOscillator() { return { frequency: {}, connect: (/** @type {unknown} */ x) => x, start: (/** @type {number} */ at) => { rung.push(at); }, stop() {} }; }
    createGain() { return { gain: param(), connect: (/** @type {unknown} */ x) => x }; }
  }
  const [every, drop] = [globalThis.setInterval, globalThis.clearInterval];
  await withOverview({
    wall: true, user: { id: 1, role: 'admin', display_name: 'Anna' }, ...options,
    globals: {
      setInterval: (/** @type {() => void} */ run, /** @type {number} */ ms) => {
        if (ms !== 1000) { const h = every(run, ms); h.unref(); return h; }
        const handle = {}; ticks.set(handle, run); return handle;
      },
      clearInterval: (/** @type {any} */ h) => { if (!ticks.delete(h)) drop(h); },
    },
    before: () => { /** @type {any} */ (globalThis.window).AudioContext = AudioContext; },
  }, async (page) => {
    await fn(Object.assign(page, {
      ticks, rung,
      running: () => page.doc.documentElement.hasAttribute('data-wall-timer'),
      shows: () => page.container.querySelector('.wall__timer-value')?.textContent.trim() ?? null,
      second: () => { for (const run of [...ticks.values()]) run(); },
      /** Die Zeit ist um. */
      expire: () => page.localStore.setItem('yuvomi-wall-timer', String(Date.now() - 1)),
      /** Ein Tipp auf die wache Wand. */
      tap: (/** @type {string} */ selector) => {
        page.container.querySelector('.wall')?.setAttribute('data-wall-awake', '');
        const btn = page.container.querySelector(selector);
        assert.ok(btn, `${selector} steht auf der Wand`);
        btn.dispatchEvent({ type: 'pointerdown', bubbles: true });
        btn.dispatchEvent({ type: 'click', detail: 1, bubbles: true });
      },
    }));
  });
}

const RUNNING = /** @type {[string, string][]} */ ([['yuvomi-onboarded', '1'], ['yuvomi-wall-timer', String(Date.now() + 5 * 60_000)]]);

test('gestartet, gezaehlt, gelaeutet: der Ton vom Startknopf ueberlebt den Neuaufbau, und der Schlag kommt einmal', async () => {
  await withWall({}, async (page) => {
    assert.equal(page.running(), false);
    page.tap('[data-wall-timer-start="5"]');
    assert.equal(page.shows(), '05:00', 'die Flaeche ist neu gebaut');
    assert.equal(page.running(), true, 'der Screensaver legt sich nicht darueber');
    page.localStore.setItem('yuvomi-wall-timer', String(Date.now() + 61_000));
    page.second();
    assert.match(page.shows(), /^01:0[01]$/, 'der Takt schreibt den Rest in die Anzeige');
    assert.deepEqual(page.rung, []);
    page.expire();
    page.second();
    assert.equal(page.rung.length, 3, 'drei Toene, einmal');
    assert.equal(page.running(), false, 'mit dem Laeuten faellt das Attribut, nicht erst beim Quittieren');
    assert.match(page.shows(), /wallTimerDone/);
    page.second();
    assert.equal(page.rung.length, 3, 'nicht jede Sekunde');
  });
});

test('das Laeuten wiederholt sich in ruhigem Abstand, bis jemand ausschaltet (#2571)', async () => {
  await withWall({}, async (page) => {
    const seconds = (/** @type {number} */ n) => { for (let i = 0; i < n; i++) page.second(); };
    page.tap('[data-wall-timer-start="5"]');
    page.expire();
    page.second();
    assert.equal(page.rung.length, 3);
    seconds(9);
    assert.equal(page.rung.length, 3, 'dazwischen ist Ruhe');
    seconds(1);
    assert.equal(page.rung.length, 6, 'nach zehn Sekunden noch einmal');
    seconds(20);
    assert.equal(page.rung.length, 12, 'und weiter');
    assert.equal(page.running(), false, 'der Screensaver bleibt dabei frei');
    page.tap('#wall-timer-stop');
    assert.equal(page.ticks.size, 0, 'ausgeschaltet laeuft kein Takt mehr');
    seconds(20);
    assert.equal(page.rung.length, 12);
  });
});

test('ein Neuaufbau der Flaeche faengt den Abstand nicht von vorn an, und anderswo quittiert ist quittiert', () => {
  withWallGlobals((/** @type {AbortSignal} */ signal) => {
    startWallTimer(0, Date.now() - 1);
    let renders = 0;
    /** @type {(() => void)[]} */
    const ticks = [];
    const every = globalThis.setInterval;
    globalThis.setInterval = /** @type {any} */ ((/** @type {() => void} */ run) => { ticks.push(run); return ticks.length; });
    const wall = /** @type {any} */ (fakeWall({ awake: true }).wall);
    const value = { textContent: '' };
    wall.querySelector = (/** @type {string} */ sel) => (sel === '.wall__timer-value' ? value : null);
    try {
      wireWallTimer(wall, () => { renders += 1; }, signal);
      const before = rung.length;
      for (let i = 0; i < 6; i++) ticks[0]();
      wireWallTimer(wall, () => { renders += 1; }, signal);
      for (let i = 0; i < 4; i++) ticks[1]();
      assert.equal(rung.length, before + 3, 'sechs Sekunden vor und vier nach dem Neuaufbau');
      assert.equal(renders, 0, 'das Laeuten zeichnet nichts neu');
      clearWallTimer();
      ticks[1]();
      assert.equal(renders, 1, 'die Flaeche folgt dem Geraet');
    } finally { globalThis.setInterval = every; }
  });
});

test('ein laufender Timer nimmt eine Minute mehr: 6 sind 5 plus ein Tipp (#2571)', async () => {
  const now = 1_700_000_000_000;
  startWallTimer(5, now);
  extendWallTimer(now);
  assert.equal(readWallTimer(now).remainingMs, 6 * 60_000);
  extendWallTimer(now + 7 * 60_000);
  assert.equal(readWallTimer(now + 7 * 60_000).remainingMs, 60_000, 'gerade abgelaufen: eine Minute ab jetzt');
  clearWallTimer();
  extendWallTimer(now);
  assert.equal(readWallTimer(now).state, 'idle', 'ohne Timer entsteht keiner');
  assert.ok(!renderWallTimer({ state: 'done', remainingMs: 0 }).controls.includes('wall-timer-extend'), 'nur der laufende hat den Schritt');

  await withWall({}, async (page) => {
    page.tap('[data-wall-timer-start="5"]');
    page.tap('#wall-timer-extend');
    assert.match(page.shows(), /^0(6:00|5:59)$/, 'die Anzeige folgt sofort');
    page.tap('#wall-timer-extend');
    assert.match(page.shows(), /^0(7:00|6:59)$/, 'derselbe Knopf nimmt den naechsten Tipp');
    assert.equal(page.running(), true);
    page.second();
    assert.deepEqual(page.rung, []);
  });
});

test('Takt und Attribut stehen, bevor die Daten da sind, und mit den Daten laeuft weiter EIN Takt', async () => {
  await withWall({ hold: true, local: RUNNING }, async (page) => {
    assert.equal(page.running(), true, 'eine haengende Anfrage laesst den Timer nicht stillstehen');
    assert.equal(page.ticks.size, 1);
    page.localStore.setItem('yuvomi-wall-timer', String(Date.now() + 61_000));
    page.second();
    assert.match(page.shows(), /^01:0[01]$/);
    await page.loaded();
    assert.equal(page.running(), true);
    assert.equal(page.ticks.size, 1, 'zwei Takte laeuteten beide');
  });
});

test('wer die Seite oder die Wand mit laufendem Timer verlaesst, nimmt Takt und Attribut mit', async () => {
  await withWall({ local: RUNNING }, async (page) => {
    assert.equal(page.running(), true);
    page.restore();
    assert.deepEqual([page.running(), page.ticks.size], [false, 0], 'Seite verlassen: der Screensaver bliebe sonst ueberall aus');
  });
  await withWall({ local: RUNNING }, async (page) => {
    await page.click('wall-exit');
    assert.equal(page.container.querySelector('.wall'), null, 'Vorbedingung: die Uebersicht steht');
    assert.deepEqual([page.running(), page.ticks.size], [false, 0], 'Wand verlassen');
  });
});

test('der Ausstieg geht schon auf der Ladeflaeche und nach jedem Neuaufbau', async () => {
  const left = (/** @type {any} */ page) => !page.doc.documentElement.hasAttribute('data-wall-mode') && !page.container.querySelector('.wall');
  await withWall({ hold: true }, async (page) => {
    assert.ok(page.container.querySelector('#wall-exit'), 'der Knopf ist waehrend des Ladens zu sehen');
    await page.click('wall-exit');
    assert.equal(page.doc.documentElement.hasAttribute('data-wall-mode'), false, 'eine haengende Anfrage haelt niemanden in der Wand');
    await page.loaded();
    assert.ok(left(page));
  });
  await withWall({}, async (page) => {
    page.tap('[data-wall-timer-start="3"]');
    await page.click('wall-exit');
    assert.ok(left(page), 'nach dem Neuaufbau durch den Timer');
  });
});

// --------------------------------------------------------
// Keine unsichtbare aktive Flaeche (Critique 2026-09-23, P2)
// --------------------------------------------------------

/** Was ein Startknopf auf der schlafenden Wand traegt. @param {string} property */
function resting(property) {
  const root = parseHtml(`<main class="app-content"><section class="wall">${renderWallTimer({ state: 'idle', remainingMs: 0 }).controls}</section></main>`);
  const button = root.querySelector('.wall__timer-preset');
  assert.ok(button, 'der Startknopf ist gezeichnet');
  return sheet('dashboard.css').value(button, property, { env: { ...DESKTOP, containers: { wall: 1180 } } });
}

test('die Startknoepfe ruhen sichtbar - ein unsichtbarer Knopf ist eine Falle', () => {
  // Im Ruhezustand waren Text, Rand und Flaeche `transparent`, klickbar blieben
  // sie trotzdem: ein Tipp auf die schlafende Wand startete einen Timer, den
  // niemand gesehen hatte (Critique 2026-09-23, dort passiert).
  // `.impeccable/critique/ignore.md` nennt unsichtbare, klickbare Baender als
  // Defektklasse dieses Repos; Ruhe entsteht durch Kontrast, nicht durch
  // Unsichtbarkeit - der Ausstieg daneben zeigt sein Zeichen in Sekundaerfarbe.
  const color = resting('color');
  assert.ok([token('--color-text-secondary'), token('--color-text-tertiary')].includes(color ?? ''),
    `leise heisst eine Textstufe aus tokens.css, keine erfundene Deckkraft und nicht transparent: ${color}`);
  const opacity = resting('opacity');
  assert.ok(opacity == null || Number(opacity) > 0, `opacity: ${opacity} waere dieselbe Falle`);
});

// R24, Critique G1-Wand-P3-1: „3 Min" ... „30 Min" standen als 15px-Text ohne
// Rand im Fuss - aus zwei Metern kaum zu lesen und kaum als Ziel zu erkennen.
test('R24: die Startknoepfe ruhen als Kapsel in Body-Groesse', () => {
  assert.equal(resting('border'), `1px solid ${token('--color-border')}`, 'die Kapsel hat ihre Haarlinie schon im Ruhezustand');
  assert.equal(resting('font-size'), token('--type-body'), 'Body 17, nicht Sekundaertext 15');
  assert.equal(resting('min-height'), token('--target-lg'));
});

// Eine Wand aus dem, was wireWallTimer anfasst - kein DOM-Nachbau, sondern die
// Methoden, die das Modul aufruft. EventTarget ist echt (Node), damit die
// Reihenfolge pointerdown -> click so laeuft wie im Browser.
function fakeWall({ awake = false } = {}) {
  const attrs = new Set(awake ? ['data-wall-awake'] : []);
  const presets = WALL_TIMER_PRESETS.map((minutes) => {
    const btn = new EventTarget();
    btn.dataset = { wallTimerStart: String(minutes) };
    return btn;
  });
  const wall = {
    hasAttribute: (name) => attrs.has(name),
    setAttribute: (name) => attrs.add(name),
    removeAttribute: (name) => attrs.delete(name),
    querySelectorAll: (sel) => (sel === '[data-wall-timer-start]' ? presets : []),
    querySelector: () => null,
  };
  return { wall, presets };
}

function withWallGlobals(fn) {
  const prevDoc = global.document;
  const prevWin = global.window;
  global.document = { documentElement: { toggleAttribute() {} } };
  global.window = {};
  const ctrl = new AbortController();
  try {
    return fn(ctrl.signal);
  } finally {
    ctrl.abort();
    global.document = prevDoc;
    global.window = prevWin;
  }
}

/** Ein Zeiger-Klick: pointerdown, dann click (detail 1) - wie im Browser. */
function tap(btn) {
  btn.dispatchEvent(new Event('pointerdown'));
  const click = new Event('click');
  click.detail = 1;
  btn.dispatchEvent(click);
}

test('der erste Zeiger auf einer schlafenden Wand weckt nur - er startet nichts', () => {
  withWallGlobals((signal) => {
    const { wall, presets } = fakeWall({ awake: false });
    let renders = 0;
    wireWallTimer(wall, () => { renders += 1; }, signal);
    tap(presets[1]);
    assert.equal(readWallTimer().state, 'idle',
      'ein Tipp auf die schlafende Wand hat einen Timer gestartet, den niemand gesehen hat');
    assert.equal(renders, 0, 'und nichts neu gezeichnet');

    // Die Wand ist wach (das Wecken setzt das Attribut, siehe wireWallSurface):
    // jetzt ist derselbe Tipp gemeint.
    wall.setAttribute('data-wall-awake');
    tap(presets[1]);
    assert.equal(readWallTimer().state, 'running', 'auf der wachen Wand startet der Knopf');
    assert.equal(renders, 1);
  });
});

test('auf der wachen Wand startet der erste Tipp, per Tastatur immer', () => {
  withWallGlobals((signal) => {
    const { wall, presets } = fakeWall({ awake: true });
    wireWallTimer(wall, () => {}, signal);
    tap(presets[0]);
    assert.equal(readWallTimer().state, 'running', 'eine wache Wand verlangt keinen zweiten Tipp');
  });
  store.clear();
  withWallGlobals((signal) => {
    // Tastatur: Enter/Leertaste erzeugen einen click OHNE pointerdown
    // (detail 0). Wer per Tastatur fokussiert, sieht den Knopf ohnehin voll
    // (:focus-visible) - fuer ihn gibt es nichts zu wecken.
    const { wall, presets } = fakeWall({ awake: false });
    wireWallTimer(wall, () => {}, signal);
    const click = new Event('click');
    click.detail = 0;
    presets[2].dispatchEvent(click);
    assert.equal(readWallTimer().state, 'running', 'die Tastatur startet auch auf der schlafenden Wand');
  });
});

// --------------------------------------------------------
// Screenreader: der Takt spricht nicht, die Wechsel schon
// --------------------------------------------------------

test('die laufende Anzeige ist ein timer, kein status - sie spraeche jede Sekunde', () => {
  // `role="status"` ist eine hoefliche Live-Region: jeder Sekundentakt waere
  // eine Ansage („09:59", „09:58", …). `role="timer"` ist die Rolle genau
  // dafuer und hat aria-live="off".
  for (const state of ['running', 'done']) {
    const { display } = renderWallTimer({ state, remainingMs: 60_000 });
    assert.match(display, /role="timer"/, `${state}: die Anzeige traegt role="timer"`);
    assert.ok(!/role="status"|aria-live="(polite|assertive)"/.test(display),
      `${state}: und keine Live-Region, die mitzaehlt`);
  }
});

test('der Start wird angesagt - ueber die Region, die der Aufrufer haelt', () => {
  withWallGlobals((signal) => {
    const { wall, presets } = fakeWall({ awake: true });
    const said = [];
    wireWallTimer(wall, () => {}, signal, { announce: (msg) => said.push(msg) });
    tap(presets[1]);
    assert.equal(said.length, 1, 'der Start wird genau einmal angesagt');
    assert.match(said[0], /wallTimerStarted|5/, `angesagt: ${said[0]}`);
  });
});
