/**
 * Modul: Swipe-Zeilen (utils/swipe-row.ts), Verhalten der Geste (#1804)
 * Zweck: Mitgehen 1:1 bis zur Aktionsbreite, Ausloesen per Weg ODER Flick,
 *        Auslauf der Aktionsflaeche - und alles, was eine Zeile in Ruhe
 *        lassen muss. Die Ereignisse tragen ihre Zeitstempel selbst, das Tempo
 *        haengt an keiner Uhr. Echte Beruehrungen: test-swipe-row-browser.js.
 * Ausfuehren: npm run test:swipe-row
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const g = /** @type {any} */ (globalThis);
const store = new Map();
g.localStorage = { getItem: (/** @type {string} */ k) => store.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => store.set(k, String(v)), removeItem: (/** @type {string} */ k) => store.delete(k) };
let reduced = false;
const root = { dir: 'ltr' };
g.document = { documentElement: root, getElementById: () => null };
g.window = {
  matchMedia: (/** @type {string} */ q) => ({ matches: q.includes('reduced-motion') ? reduced : false }),
};

const { wireSwipeRows, SWIPE_THRESHOLD } = await import('../public/utils/swipe-row.ts');

const PANEL = 195;

function classList() {
  const set = new Set();
  return { add: (/** @type {string} */ c) => set.add(c), remove: (/** @type {string} */ c) => set.delete(c), contains: (/** @type {string} */ c) => set.has(c) };
}

/**
 * Eine Zeile mit beiden Seiten; `ran` sammelt, welche Aktion lief.
 * @param {{ flyOut?: boolean, dir?: string, sides?: string[] }} [opts]
 */
function setup({ flyOut = false, dir = 'ltr', sides = ['leading', 'trailing'] } = {}) {
  root.dir = dir;
  reduced = false;
  /** @type {Record<string, (e: any) => any>} */
  const listeners = {};
  /** @type {string[]} */
  const ran = [];
  const panel = () => ({ offsetWidth: PANEL, style: /** @type {{ opacity?: string }} */ ({}), classList: classList() });
  const panels = { '.lead': panel(), '.trail': panel() };
  const card = { style: { transform: '' } };
  /** @type {any} */
  const row = {
    isConnected: true,
    dataset: { swipeId: '1' },
    classList: classList(),
    addEventListener: (/** @type {string} */ type, /** @type {(e: any) => any} */ fn) => { listeners[type] = fn; },
    querySelector: (/** @type {string} */ sel) => (sel === '.card' ? card : panels[/** @type {'.lead'} */ (sel)] ?? null),
    querySelectorAll: () => [],
  };
  const side = (/** @type {string} */ name, /** @type {string} */ reveal) => (sides.includes(name) ? { reveal, flyOut: flyOut && name === 'trailing', run: () => { ran.push(name); } } : null);
  wireSwipeRows({ querySelectorAll: () => [row] }, { card: '.card', leading: side('leading', '.lead'), trailing: side('trailing', '.trail') });

  let t = 1000;
  const touch = (/** @type {number} */ x, /** @type {number} */ y) => ({ clientX: x, clientY: y });
  const fire = (/** @type {string} */ type, /** @type {object[]} */ points, extra = {}) => listeners[type]?.({
    target: { closest: () => null }, touches: points, changedTouches: points.length ? points : [touch(last.x, last.y)],
    timeStamp: t, preventDefault() {}, ...extra,
  });
  const last = { x: 0, y: 0 };
  const api = {
    row, card, panels, ran, fire, touch,
    shift: () => Number(/translateX\((-?[\d.]+)(?:px|%)\)/.exec(card.style.transform)?.[1] ?? 0),
    down(x = 200, y = 100) { t += 1000; Object.assign(last, { x, y }); fire('touchstart', [touch(x, y)]); },
    /** @param {number} x */
    move(x, y = last.y, ms = 16) { t += ms; Object.assign(last, { x, y }); fire('touchmove', [touch(x, y)]); },
    async up(ms = 16) { t += ms; await fire('touchend', [], { changedTouches: [touch(last.x, last.y)] }); },
    /** Eine ganze Geste: `dx`/`dy` in `steps` Schritten von je `ms`, losgelassen nach `rest`. */
    async swipe(/** @type {number} */ dx, { dy = 0, steps = 4, ms = 16, rest = 16 } = {}) {
      api.down();
      for (let i = 1; i <= steps; i += 1) api.move(200 + (dx * i) / steps, 100 + (dy * i) / steps, ms);
      await api.up(rest);
    },
  };
  return api;
}

test('die Karte folgt dem Finger 1:1 bis zur Aktionsbreite, dahinter gedaempft', () => {
  const s = setup();
  s.down();
  for (const dx of [40, 100, PANEL, -100, -PANEL]) {
    s.move(200 + dx);
    assert.equal(s.shift(), dx, `${dx}px Fingerweg`);
  }
  s.move(200 + PANEL + 50);
  assert.equal(s.shift(), PANEL + 10, 'hinter der Aktion geht ein Fuenftel mit');
  const wide = () => ['.lead', '.trail'].filter((sel) => s.panels[/** @type {'.lead'} */ (sel)].classList.contains('swipe-reveal--run'));
  assert.deepEqual(wide(), ['.lead'], 'hinter der halben Zeile deckt die Flaeche den Streifen, den die Karte freigibt');
  s.move(200 + PANEL);
  assert.deepEqual(wide(), [], 'davor steht sie in ihrer Breite');
  s.move(200 - PANEL - 50);
  assert.deepEqual(wide(), ['.trail'], 'auf der anderen Seite ebenso');
});

test('eine Seite ohne Aktion bleibt ab der Schwelle gedaempft', () => {
  const s = setup({ sides: ['trailing'] });
  s.down();
  s.move(300);
  assert.equal(s.shift(), SWIPE_THRESHOLD + 4);
});

test('ein kurzer Flick loest aus, in beide Richtungen und in RTL gespiegelt', async () => {
  /** @type {[string, number, string][]} */
  const ways = [['ltr', 60, 'leading'], ['ltr', -60, 'trailing'], ['rtl', 60, 'trailing'], ['rtl', -60, 'leading']];
  for (const [dir, dx, want] of ways) {
    const s = setup({ dir });
    await s.swipe(dx);
    assert.deepEqual(s.ran, [want], `${dir} ${dx}px in 64ms`);
  }
});

test('langsam ueber die Schwelle loest wie bisher aus, langsam darunter nicht', async () => {
  const over = setup();
  await over.swipe(SWIPE_THRESHOLD + 10, { ms: 100, rest: 200 });
  assert.deepEqual(over.ran, ['leading']);
  const under = setup();
  await under.swipe(60, { ms: 100, rest: 200 });
  assert.deepEqual(under.ran, []);
  assert.equal(under.card.style.transform, '');
});

test('was die Zeile in Ruhe laesst', async (t) => {
  /** @type {Record<string, (s: ReturnType<typeof setup>) => unknown>} */
  const cases = {
    'Flick zurueck zum Start, schon hinter der Schwelle': async (s) => {
      s.down(); s.move(320, 100, 100); s.move(350, 100, 100); s.move(300); await s.up();
    },
    'winziges schnelles Zittern': (s) => s.swipe(20, { steps: 1, ms: 8, rest: 8 }),
    'vorwiegend senkrechter Flick': (s) => s.swipe(50, { dy: 90 }),
    'erst waagerecht, dann senkrecht weg': async (s) => {
      s.down(); s.move(240); s.move(260, 160); await s.up();
    },
    'der Finger haelt still und laesst dann los': (s) => s.swipe(60, { rest: 300 }),
    'zweiter Finger': async (s) => {
      s.down(); s.move(300);
      s.fire('touchstart', [s.touch(300, 100), s.touch(100, 200)]);
      s.move(330); await s.up();
    },
    'zweiter Finger ausserhalb der Zeile, waehrend der erste zieht': async (s) => {
      s.down(); s.move(260);
      s.fire('touchmove', [s.touch(300, 100), s.touch(100, 400)]);
      await s.up();
    },
    'touchcancel': async (s) => {
      s.down(); s.move(300); s.fire('touchcancel', []); await s.up();
    },
    'die Liste scrollt schon (nicht abbrechbare Bewegung)': async (s) => {
      s.down(); s.fire('touchmove', [s.touch(260, 100)], { cancelable: false }); await s.up();
    },
    'die Zeile wurde unter dem Finger ausgehaengt': async (s) => {
      s.down(); s.move(300); s.row.isConnected = false; await s.up();
    },
    'der Knoten traegt unter dem Finger einen anderen Eintrag': async (s) => {
      s.down(); s.move(300); s.row.dataset.swipeId = '2'; await s.up();
    },
  };
  for (const [name, act] of Object.entries(cases)) {
    await t.test(name, async () => {
      const s = setup();
      await act(s);
      assert.deepEqual(s.ran, []);
      assert.equal(s.card.style.transform, '', 'die Karte steht wieder');
      assert.equal(s.row.classList.contains('swipe-row--swiping'), false);
    });
  }
});

test('wer die Zeile entfernt: die Flaeche laeuft zur vollen Breite, erst dann die Aktion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup({ flyOut: true });
  let collapsed = () => {};
  s.row.getAnimations = () => (s.ran.length ? [{ finished: new Promise((r) => { collapsed = () => r(undefined); }) }] : []);
  await s.swipe(-60);
  assert.equal(s.panels['.trail'].classList.contains('swipe-reveal--run'), true, 'die Flaeche geht auf volle Breite');
  assert.equal(s.panels['.trail'].style.opacity, '1');
  assert.equal(s.card.style.transform, 'translateX(-110%)');
  assert.deepEqual(s.ran, [], 'noch nichts geloescht');

  s.down(); s.move(300); await s.up();
  assert.equal(s.card.style.transform, 'translateX(-110%)', 'ein zweiter Griff im Auslauf aendert nichts');

  t.mock.timers.tick(1000);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.ran, ['trailing']);
  assert.equal(s.card.style.transform, 'translateX(-110%)', 'beim Zusammenklappen bleibt die Karte draussen');

  collapsed();
  await new Promise((r) => setImmediate(r));
  assert.equal(s.card.style.transform, '', 'danach ist nichts liegengeblieben (Rueckgaengig holt die Zeile ganz)');
  assert.equal(s.panels['.trail'].classList.contains('swipe-reveal--run'), false);
  assert.equal(s.panels['.trail'].style.opacity, '0');
});

test('reduzierte Bewegung: keine Ausfahrt, dieselbe Aktion', async () => {
  const s = setup({ flyOut: true });
  reduced = true;
  await s.swipe(-60);
  assert.deepEqual(s.ran, ['trailing']);
  assert.equal(s.card.style.transform, '');
  assert.equal(s.panels['.trail'].classList.contains('swipe-reveal--run'), false);
});

test('R22-F F2.1: eine Zeile, die nach jedem Happen erneut verdrahtet wird, bekommt ihre Zuhoerer einmal', () => {
  /** @type {Record<string, number>} */
  const bound = {};
  const row = /** @type {any} */ ({ dataset: {}, classList: classList(), addEventListener: (/** @type {string} */ type) => { bound[type] = (bound[type] ?? 0) + 1; }, querySelector: () => null, querySelectorAll: () => [] });
  const list = { querySelectorAll: () => [row] };
  const wire = () => wireSwipeRows(list, { card: '.card', trailing: { reveal: '.trail', run: () => {} } });
  wire();
  assert.deepEqual(bound, {}, 'ein Platzhalter ohne Karte bleibt offen');
  row.querySelector = () => ({ style: {} });
  wire();
  wire();
  assert.ok(bound.touchstart, 'Reichweite');
  assert.deepEqual([...new Set(Object.values(bound))], [1]);
});
