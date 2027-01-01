/**
 * Browser probe: the day sheet and the holiday panel of public/pages/schedule with a slow server. Real Chromium
 * with touch against the built modules; the API is a stub that STORES, so each case compares what is stored in the
 * end with what a person would expect.
 * Covered: closing or moving on while a tap is still saving, quick taps one after another, a change from another
 * device, typing while a save or a load is under way (the field keeps focus and cursor), a failed write, leaving
 * the page with typed text.
 * Run: npm run build && npm run test:schedule-day-browser
 */
import { readdirSync } from 'node:fs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';

const { default: express } = await import(/** @type {string} */ ('express'));

const PUBLIC = fileURLToPath(new URL('../dist', import.meta.url));
const WARD = { id: 9, name: 'Ward' };
const TYPES = [
  { id: 1, name: 'Early', short_code: 'E', start_time: '06:00', end_time: '14:00', color: '#0891B2', fields: [WARD] },
  { id: 2, name: 'Late', short_code: 'L', start_time: '14:00', end_time: '22:00', color: '#C026D3', fields: [WARD] },
  { id: 3, name: 'Night', short_code: 'N', start_time: '22:00', end_time: '06:00', color: '#2563EB', fields: [] },
];
const DAY = '2026-12-09';
const NEXT = '2026-12-10';
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the server holds: own entries by date. Every other day is the rotation: Early on ward R3. */
let /** @type {Map<string, any>} */ stored = new Map();
/** More than one: the week tests fill the household, everybody with a shift every day. */
let crowd = 0;
const NAMES = ['Alex', 'Oma Ingrid', 'Maximilian', 'Mia', 'Александра', 'Lea', 'Sam', 'Charlotte'];
const LONG = [
  { id: 11, name: 'Frühdienst', short_code: 'Früh', start_time: '06:00', end_time: '14:00', color: '#0891B2', fields: [] },
  { id: 12, name: 'Nachtdienst', short_code: 'Nacht', start_time: '22:00', end_time: '06:00', color: '#2563EB', fields: [] },
  { id: 13, name: 'Fortbildung', short_code: 'Fobi', start_time: '10:00', end_time: '15:30', color: '#D97706', fields: [] },
  { id: 15, name: 'Stundenplan 7b', short_code: '', start_time: '08:00', end_time: '13:20', color: '#0F766E', fields: [] },
  { id: 16, name: 'Schule', short_code: 'Schule', start_time: '08:00', end_time: '12:00', color: '#7C3AED', fields: [] },
  { id: 14, name: 'Urlaub', short_code: 'Urlaub', start_time: null, end_time: null, color: '#78808C', fields: [] },
];
/** Six people with plans of every category: a lesson that takes place, a cancelled one and one with a new room. */
let plans = false;
const CATEGORIES = ['school', 'university', 'vocational', 'self_employed', 'club', 'work'];
const planned = (/** @type {string} */ from, /** @type {string} */ to) => {
  const /** @type {any[]} */ out = [];
  for (let day = new Date(`${from}T12:00:00Z`); day <= new Date(`${to}T12:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) {
    for (const person of people()) {
      // The weekend is free; the night after a Friday shift makes a "free from" on the Saturday.
      if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
      const category = CATEGORIES[(person.id - 1) % CATEGORIES.length];
      const plan = { id: person.id, name: 'Job', category, kind: 'times' };
      const lesson = { user_id: person.id, date_key: dayKey(day), source: 'plan', plan_id: person.id, plan, note: null, field_values: {}, shift_type: { name: 'Ma', short_code: null, start_time: '00:00', end_time: '23:59', color: '#0F766E', fields: [] } };
      out.push({ ...lesson, item_id: 1 }, { ...lesson, item_id: 2, cancelled: true }, { ...lesson, item_id: 3, change: { room: 'R9' }, original: { room: 'R1' } });
      if (day.getUTCDay() === 5 && person.id === 2) out.push({ user_id: 2, date_key: dayKey(day), source: 'extra', extra_id: 1, shift_type_id: 12, shift_type: LONG[1], note: null, field_values: {} });
    }
  }
  return out;
};
const people = () => NAMES.slice(0, crowd || 1).map((display_name, index) => ({ id: index + 1, display_name }));
const crowded = (/** @type {string} */ from, /** @type {string} */ to) => {
  const /** @type {any[]} */ out = [];
  for (let day = new Date(`${from}T12:00:00Z`), n = 0; day <= new Date(`${to}T12:00:00Z`); day.setUTCDate(day.getUTCDate() + 1), n += 1) {
    for (const person of people()) {
      const type = LONG[(n + person.id) % LONG.length];
      const entry = { user_id: person.id, date_key: dayKey(day), source: 'override', shift_type_id: type.id, shift_type: type, note: null, field_values: {} };
      // The third person has lessons of a plan, one of them cancelled: the cell says so on a line of its own.
      if (person.id === 3) {
        const lesson = { ...entry, source: 'plan', plan_id: 1, plan: { id: 1, name: 'Klasse 7b', category: 'school' } };
        out.push({ ...lesson, item_id: 1 }, { ...lesson, item_id: 2, cancelled: true });
        continue;
      }
      out.push(entry);
      // One cell of a day carries a second entry: its "+ …" line.
      if (person.id === 2) out.push({ ...entry, source: 'extra', shift_type_id: LONG[1].id, shift_type: LONG[1] });
    }
  }
  return out;
};
const /** @type {any[]} */ writes = [];
let delay = 0;
let /** @type {(path: string) => boolean} */ fails = () => false;
let /** @type {any} */ server;
let baseUrl = '';
let /** @type {any} */ browser;

const dayKey = (/** @type {Date} */ day) => [day.getUTCFullYear(), String(day.getUTCMonth() + 1).padStart(2, '0'), String(day.getUTCDate()).padStart(2, '0')].join('-');
const own = (/** @type {string} */ date, /** @type {any} */ body) => ({ user_id: 1, date_key: date, shift_type_id: body.shift_type_id ?? null, note: body.note ?? null, field_values: body.field_values ?? {} });
const entriesOf = (/** @type {string} */ from, /** @type {string} */ to) => {
  const out = [];
  for (let day = new Date(`${from}T12:00:00Z`); day <= new Date(`${to}T12:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) {
    const date = dayKey(day);
    const row = stored.get(date);
    const typeId = row ? row.shift_type_id : 1;
    out.push({ user_id: 1, date_key: date, source: row ? 'override' : 'pattern', pattern_id: row ? undefined : 3, shift_type_id: typeId,
      shift_type: TYPES.find((type) => type.id === typeId) ?? null, note: row?.note ?? null, field_values: row ? row.field_values : { 9: 'R3' } });
  }
  return out;
};
/** The stored day in short: null = the rotation. */
const held = (/** @type {string} */ date) => {
  const row = stored.get(date);
  return row ? [row.shift_type_id, row.note, row.field_values[9] ?? null] : null;
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    void sleep(delay).then(() => {
      if (req.method !== 'GET') writes.push([req.method, req.path, req.body]);
      if (fails(`${req.method} ${req.path}`)) return res.status(500).json({ error: 'boom', code: 500 });
      next();
    });
  });
  app.get('/api/v1/schedule/entries', (/** @type {any} */ req, /** @type {any} */ res) => res.json({ data: { entries: plans ? planned(req.query.from, req.query.to) : crowd ? crowded(req.query.from, req.query.to) : entriesOf(req.query.from, req.query.to), warnings: [] } }));
  app.get('/api/v1/schedule/overrides', (/** @type {any} */ req, /** @type {any} */ res) => res.json({ data: [...stored.values()].filter((row) => !req.query.from || (row.date_key >= req.query.from && row.date_key <= req.query.to)) }));
  app.put('/api/v1/schedule/days/:date', (/** @type {any} */ req, /** @type {any} */ res) => {
    const date = req.params.date;
    const old = stored.get(date);
    const previous = { user_id: 1, main: old ? { shift_type_id: old.shift_type_id, note: old.note, field_values: old.field_values } : null };
    if (req.body.main === null) stored.delete(date);
    else stored.set(date, own(date, req.body.main));
    res.json({ data: { entries: entriesOf(date, date), previous } });
  });
  app.put('/api/v1/schedule/overrides/bulk', (/** @type {any} */ req, /** @type {any} */ res) => {
    for (const day of req.body.days ?? []) stored.set(day.date_key, own(day.date_key, { ...stored.get(day.date_key), shift_type_id: day.shift_type_id }));
    for (const date of req.body.clear ?? []) stored.delete(date);
    res.json({ data: {} });
  });
  app.put('/api/v1/schedule/overrides/:date', (/** @type {any} */ req, /** @type {any} */ res) => { stored.set(req.params.date, own(req.params.date, req.body)); res.json({ data: { id: 1 } }); });
  app.get('/api/v1/schedule/household-members', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: people() }));
  app.get('/api/v1/schedule/shift-types', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: TYPES }));
  app.get('/api/v1/schedule/custom-fields', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [WARD] }));
  app.get('/api/v1/auth/users', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: people() }));
  app.use('/api/v1', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [] }));
  app.get('/__day-probe.html', (/** @type {any} */ _req, /** @type {any} */ res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${['tokens', 'reset', 'layout', 'typography', 'panel', 'user-multi-select', 'schedule', 'schedule-views', 'schedule-dialogs'].map((name) => `<link rel="stylesheet" href="/styles/${name}.css">`).join('')}</head>
<body><main id="c"></main><div id="toast-container-polite" aria-live="polite"></div><div id="toast-container-assertive" aria-live="assertive"></div><script type="module">
  import { initI18n } from '/i18n.js';
  import { setPermissions } from '/permissions.js';
  await initI18n();
  setPermissions({ admin: true, modules: { schedule: 'write' }, widgets: {}, capabilities: {} });
  await import('/components/datepicker/index.js');
  const shared = await import('/pages/schedule/shared.js');
  shared.setCurrentUserId(1);
  shared.setCanManageOthers(true);
  const page = await import('/pages/schedule/index.js');
  const visit = new AbortController();
  await page.render(document.getElementById('c'), { user: { id: 1, role: 'admin' }, signal: visit.signal });
  // As the router does it: the signal first, then the next page's content.
  window.__leave = () => { visit.abort(); document.getElementById('c').replaceChildren(); };
  window.__shared = shared;
  window.__page = page;
  window.__open = (dateKey) => import('/pages/schedule/day-sheet.js').then((sheet) => sheet.openDaySheet({ userId: 1, dateKey }));
  window.__ready = true;
</script></body></html>`));
  app.use(express.static(PUBLIC));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** Opens the page, then makes the server slow. */
async function onPage(/** @type {number} */ ms, /** @type {(page: any) => Promise<void>} */ probe, { width = 390, open = true, locale = 'en' } = {}) {
  stored = new Map([['2026-12-01', own('2026-12-01', { shift_type_id: 1, field_values: { 9: '3B' } })]]);
  writes.length = 0;
  delay = 0;
  fails = () => false;
  const page = await browser.newPage();
  await page.setViewport({ width, height: 664, isMobile: width < 700, hasTouch: width < 700 });
  const /** @type {any[]} */ errors = [];
  page.on('pageerror', (/** @type {any} */ err) => errors.push(err.message));
  try {
    await page.evaluateOnNewDocument((/** @type {string} */ lang) => { localStorage.clear(); localStorage.setItem('yuvomi-locale', lang); }, locale);
    await page.goto(`${baseUrl}/__day-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true);
    if (open) {
      await page.evaluate((/** @type {string} */ date) => /** @type {any} */ (window).__open(date), DAY);
      await page.waitForSelector('.day-sheet');
      await sleep(400);
    }
    delay = ms;
    await probe(page);
    assert.deepEqual(errors, []);
  } finally {
    delay = 0;
    await page.close();
  }
}

/** A click in the DOM: a toast or a dock must not catch it. */
const tap = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {any} */ el) => el.click());
const shiftTile = (/** @type {number} */ id) => `[data-panel="change"][data-type-id="${id}"]`;
const chip = (/** @type {string} */ value) => `[data-panel="field"][data-value="${value}"]`;
const pressed = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {any} */ el) => el.getAttribute('aria-pressed'));
const type = async (/** @type {any} */ page, /** @type {string} */ selector, /** @type {string} */ text, ms = 0) => {
  await page.$eval(selector, (/** @type {any} */ el) => el.focus());
  await page.keyboard.type(text, { delay: ms });
};
const field = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {any} */ el) => ({ value: el.value, focused: el === document.activeElement, cursor: el.selectionStart }));
const close = async (/** @type {any} */ page) => {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.day-sheet'));
};
/** Until the writes have stopped coming. */
const settled = async () => {
  for (let seen = -1; seen !== writes.length;) { seen = writes.length; await sleep(delay * 4 + 300); }
};
const undo = async (/** @type {any} */ page) => {
  await page.waitForSelector('.toast__undo');
  await tap(page, '.toast__undo');
  await settled();
};

for (const ms of [100, 350, 600]) {
  test(`(${ms} ms) note, tap Late, close while it saves - the day ends on Late with the note, written once`, () => onPage(ms, async (page) => {
    await type(page, '[name="note"]', 'key');
    await tap(page, shiftTile(2));
    await sleep(400);
    await close(page);
    await settled();
    assert.deepEqual(held(DAY), [2, 'key', 'R3']);
    assert.equal(writes.length, 1);
  }));
}

test('a ward chip, then close while it saves - written once, and undo takes it back', () => onPage(350, async (page) => {
  await tap(page, chip('3B'));
  await sleep(100);
  await close(page);
  await settled();
  assert.deepEqual(held(DAY), [1, null, '3B']);
  assert.equal(writes.length, 1);
  await undo(page);
  assert.equal(held(DAY), null, 'back to the rotation');
}));

test('note, Save, close while it saves - written once, and undo takes it back', () => onPage(350, async (page) => {
  await type(page, '[name="note"]', 'key');
  await tap(page, '[data-note-save]');
  await sleep(100);
  await close(page);
  await settled();
  assert.deepEqual(held(DAY), [1, 'key', 'R3']);
  assert.equal(writes.length, 1);
  await undo(page);
  assert.equal(held(DAY), null);
}));

test('another device changes the shift while the sheet is open - typing a note does not put the old one back', () => onPage(150, async (page) => {
  stored.set(DAY, own(DAY, { shift_type_id: 3 }));
  await type(page, '[name="note"]', 'key');
  await close(page);
  await settled();
  assert.deepEqual(held(DAY), [3, 'key', null]);
}));

test('moving to the next day while a tap saves writes nothing for the old day a second time', () => onPage(350, async (page) => {
  await type(page, '[name="note"]', 'key');
  await tap(page, shiftTile(2));
  await sleep(50);
  await tap(page, '[data-panel="day-next"]');
  await settled();
  assert.deepEqual([held(DAY), held(NEXT)], [[2, 'key', 'R3'], null]);
  assert.equal(writes.length, 1);
}));

for (const width of [390, 1280]) {
  test(`(${width}px) typing while a shift is being saved keeps focus, cursor and every letter`, () => onPage(500, async (page) => {
    await tap(page, shiftTile(2));
    await sleep(100);
    await type(page, '[name="note"]', 'am Samstag frueh, Schluessel mitbringen', 70);
    assert.deepEqual(await field(page, '[name="note"]'), { value: 'am Samstag frueh, Schluessel mitbringen', focused: true, cursor: 39 });
    await settled();
    assert.deepEqual(await field(page, '[name="note"]'), { value: 'am Samstag frueh, Schluessel mitbringen', focused: true, cursor: 39 });
    await page.keyboard.press('Enter');
    await settled();
    assert.deepEqual(held(DAY), [2, 'am Samstag frueh, Schluessel mitbringen', 'R3']);
  }, { width }));

  test(`(${width}px) the holiday note keeps focus, cursor and every letter while the days load`, () => onPage(600, async (page) => {
    await page.evaluate(() => /** @type {any} */ (window).__shared.openDialog('absence', { userId: 1, from: null }));
    await page.waitForSelector('.sv-absence');
    // The calendar opens on the current month.
    const month = dayKey(new Date()).slice(0, 7);
    await tap(page, `[data-panel="day"][data-date="${month}-14"]`);
    await tap(page, `[data-panel="day"][data-date="${month}-18"]`);
    await type(page, '[name="absence_note"]', 'Skiurlaub in Tirol', 90);
    assert.deepEqual(await field(page, '[name="absence_note"]'), { value: 'Skiurlaub in Tirol', focused: true, cursor: 18 });
  }, { width, open: false }));
}

test('leaving the page with text typed in the right-hand column saves it, once and without touching the shift', () => onPage(200, async (page) => {
  await type(page, '[name="note"]', 'key');
  await page.evaluate(() => /** @type {any} */ (window).__leave());
  await settled();
  assert.deepEqual(held(DAY), [1, 'key', 'R3']);
  assert.equal(writes.length, 1);
}, { width: 1280 }));

test('leaving the page with nothing typed writes nothing', () => onPage(200, async (page) => {
  await page.evaluate(() => /** @type {any} */ (window).__leave());
  await settled();
  assert.equal(writes.length, 0);
}, { width: 1280 }));

test('a tap marks its tile at once, the next tap is taken and both are stored', () => onPage(600, async (page) => {
  await tap(page, shiftTile(2));
  assert.equal(await pressed(page, shiftTile(2)), 'true', 'marked before any answer');
  await tap(page, chip('3B'));
  assert.equal(await pressed(page, chip('3B')), 'true');
  await settled();
  assert.deepEqual(held(DAY), [2, null, '3B']);
  assert.equal(writes.length, 2);
}));

test('a failed save takes the mark back, says so and keeps the typed note', () => onPage(200, async (page) => {
  fails = (call) => call.startsWith('PUT');
  await type(page, '[name="note"]', 'key');
  await tap(page, shiftTile(2));
  await page.waitForFunction(() => /Not saved/.test(document.querySelector('.toast')?.textContent ?? ''));
  assert.equal(await pressed(page, shiftTile(2)), 'false');
  assert.equal(await pressed(page, shiftTile(1)), 'true');
  assert.equal((await field(page, '[name="note"]')).value, 'key');
  assert.equal(held(DAY), null);
}));

test('a note alone is named as a note, and the toast leaves the note field free', () => onPage(0, async (page) => {
  await type(page, '[name="note"]', 'key');
  await tap(page, '[data-note-save]');
  await page.waitForSelector('.toast__undo');
  assert.match(await page.$eval('.toast', (/** @type {any} */ el) => el.textContent), /Note for \w[^{}]* saved/);
  const covered = await page.evaluate(() => {
    const note = /** @type {Element} */ (document.querySelector('[name="note"]')).getBoundingClientRect();
    const toast = /** @type {Element} */ (document.querySelector('.toast')).getBoundingClientRect();
    return toast.top < note.bottom && toast.bottom > note.top;
  });
  assert.equal(covered, false, 'the toast does not lie on the note field');
}));

test('when the next day cannot be loaded the sheet says so and offers to try again', () => onPage(0, async (page) => {
  fails = (call) => call.startsWith('GET /schedule/entries');
  await tap(page, '[data-panel="day-next"]');
  await page.waitForSelector('[data-panel="retry"]');
  assert.doesNotMatch(await page.$eval('.day-sheet', (/** @type {any} */ el) => el.textContent), /Nothing|Loading/);
  fails = () => false;
  await tap(page, '[data-panel="retry"]');
  await page.waitForSelector(shiftTile(2));
}));

// Paging with the arrows: the finger stays where the button is, whatever the day says about itself.
for (const width of [390, 320, 1200]) {
  test(`the day stepper does not move while paging, at ${width}px`, () => onPage(0, async (page) => {
    // Days whose text differs in length: from a rhythm with a long name, and one entered by hand.
    stored.set('2027-01-01', own('2027-01-01', { shift_type_id: 2 }));
    await page.evaluate(() => {
      const shared = /** @type {any} */ (window).__shared;
      shared.setState({ ...shared.state, patterns: [{ id: 3, user_id: 1, name: 'The very long rotation of the intensive care ward, second floor, winter', cycle_length: 7, is_active: 1, days: [] }] });
    });
    await page.evaluate(() => /** @type {any} */ (window).__open('2026-12-30'));
    await page.waitForSelector('.day-sheet[data-date="2026-12-30"] .day-sheet__person');
    await sleep(500);
    const where = () => page.evaluate(() => {
      const box = (/** @type {string} */ s) => /** @type {any} */ (document.querySelector(s)).getBoundingClientRect();
      const [next, prev, person] = [box('[data-panel="day-next"]'), box('[data-panel="day-prev"]'), box('.day-sheet__person')];
      return { next: [Math.round(next.x), Math.round(next.y)], prev: [Math.round(prev.x), Math.round(prev.y)], sameRow: Math.abs((person.y + person.height / 2) - (next.y + next.height / 2)) < next.height / 2 };
    });
    const first = await where();
    const told = () => page.$eval('.day-sheet__origin', (/** @type {any} */ el) => Math.round(el.getBoundingClientRect().height));
    const heights = new Set([await told()]);
    // Into the next year and on: the year appears under the date, the arrows stay.
    for (const day of ['2026-12-31', '2027-01-01', '2027-01-02']) {
      await tap(page, '[data-panel="day-next"]');
      await page.waitForSelector(`.day-sheet[data-date="${day}"] [data-panel="change"]`);
      assert.deepEqual(await where(), first, day);
      heights.add(await told());
    }
    assert.ok(heights.size > 1, `the text about the day changes its height: ${[...heights]}`);
    assert.equal(first.sameRow, width === 390, width === 390 ? 'person and stepper share the row' : 'the stepper has its own row on a narrow phone');
  }, { width, open: false }));
}

for (const width of [390, 1200]) test(`after "more shift types" the focus is on the first tile it brought, at ${width}px`, () => onPage(0, async (page) => {
  await page.evaluate(() => {
    const shared = /** @type {any} */ (window).__shared;
    shared.setState({ ...shared.state, patterns: [{ id: 8, user_id: 1, name: 'Old', cycle_length: 7, is_active: 0, days: [{ position: 0, shift_type_id: 3 }] }], overrides: [], extras: [] });
  });
  await page.evaluate((/** @type {string} */ date) => /** @type {any} */ (window).__open(date), DAY);
  await page.waitForSelector('[data-panel="all-types"]');
  await sleep(400);
  await tap(page, '[data-panel="all-types"]');
  await page.waitForSelector('[data-panel="change"][data-type-id="3"]');
  assert.equal(await page.evaluate(() => /** @type {any} */ (document.activeElement)?.dataset?.typeId), '3');
}, { open: false, width }));

// ------------------------------------------------------------------ the week on a phone

/** The week view of `count` people at `width`, everybody with an entry every day. */
async function onWeek(/** @type {number} */ count, /** @type {number} */ width, /** @type {(page: any) => Promise<void>} */ probe, { school = false } = {}) {
  crowd = count;
  plans = school;
  try {
    await onPage(0, async (page) => {
      // No router in the probe: the page is told its new address, as the router would.
      await page.evaluate(() => /** @type {any} */ (window).__page.update({ path: '/schedule/week' }));
      await page.waitForSelector('.sv-week--days .sv-cell');
      await sleep(400);
      await probe(page);
    }, { width, open: false });
  } finally {
    crowd = 0;
    plans = false;
  }
}

const week = (/** @type {any} */ page) => page.evaluate(() => {
  const wrap = /** @type {any} */ (document.querySelector('.sv-weekwrap'));
  const box = wrap.getBoundingClientRect();
  const heads = [...wrap.querySelectorAll('thead .sv-person')];
  const over = [];
  for (const cell of wrap.querySelectorAll('.sv-cell, thead .sv-person')) {
    const edge = cell.getBoundingClientRect();
    for (const text of cell.querySelectorAll('.sv-word, .sv-cell__time, .sv-cell__free, .sv-cell__change, .sv-person__name, .sv-person__hours')) {
      const inside = text.getBoundingClientRect();
      if (text.scrollWidth > text.clientWidth + 1 || inside.right > edge.right + 1 || inside.left < edge.left - 1) over.push(`${text.className}: ${text.textContent}`);
    }
  }
  const last = heads.at(-1).getBoundingClientRect();
  return {
    cut: [...wrap.querySelectorAll('.sv-cell .sv-word')].filter((word) => word.scrollHeight > word.clientHeight + 1).map((word) => word.textContent),
    // Each stretch between two places to break stands on one line.
    bare: [...wrap.querySelectorAll('.sv-cell .sv-word')].flatMap((word) => [...(word.firstChild?.textContent ?? '').matchAll(/[^\s\u00AD-]+/g)].filter((part) => {
      const range = document.createRange();
      // Letter by letter: a range next to a break also reports an empty box on the line before.
      return new Set([...part[0]].map((/** @type {string} */ _, /** @type {number} */ i) => {
        range.setStart(word.firstChild, part.index + i);
        range.setEnd(word.firstChild, part.index + i + 1);
        return Math.round(/** @type {DOMRect} */ ([...range.getClientRects()].at(-1)).top);
      })).size > 1;
    }).map((part) => part[0])),
    disc: Math.round(wrap.querySelector('thead .sv-person__in > :first-child').getBoundingClientRect().width),
    columns: heads.length, scroll: wrap.scrollWidth, client: wrap.clientWidth, over, more: wrap.classList.contains('has-more'),
    lastInside: last.right <= Math.min(box.right, window.innerWidth) + 0.5,
    lowest: Math.min(...[...wrap.querySelectorAll('.sv-cell')].map((cell) => cell.getBoundingClientRect().height)),
    day: Math.round(wrap.querySelector('tbody .sv-daycell').getBoundingClientRect().x),
  };
});

for (const [count, width] of [[5, 320], [5, 375], [5, 393], [5, 430], [6, 320], [6, 375], [6, 393], [6, 430]]) {
  test(`week: ${count} people fit a ${width}px phone without scrolling`, () => onWeek(count, width, async (page) => {
    const found = await week(page);
    assert.equal(found.columns, count);
    assert.equal(found.scroll, found.client, 'nothing to scroll to');
    assert.ok(found.lastInside, 'the last person is fully in sight');
    assert.deepEqual(found.over, [], 'no text wider than its cell');
    assert.deepEqual(found.cut, [], 'no word loses a line');
    assert.deepEqual(found.bare, [], 'no word breaks inside without a hyphen');
    assert.ok(found.lowest >= 44, `a cell is a tap target: ${found.lowest}`);
    assert.equal(found.more, false);
  }));
}

for (const [count, width] of [[3, 320], [3, 360], [3, 375], [3, 393], [4, 360], [4, 375], [4, 393], [4, 430]]) {
  test(`week: ${count} people on a ${width}px phone, no name cut`, () => onWeek(count, width, async (page) => {
    const found = await week(page);
    assert.equal(found.columns, count);
    assert.equal(found.disc, 24, 'the head is laid out as in the app');
    assert.equal(found.scroll, found.client, 'nothing to scroll to');
    assert.deepEqual(found.over.filter((/** @type {string} */ text) => text.startsWith('sv-person')), [], 'no name cut');
    assert.equal(await page.$('.sv-week--dense'), null);
  }));
}

test('week: up to four people the columns stay as they were', () => onWeek(4, 393, async (page) => {
  assert.equal(await page.$('.sv-week--dense'), null);
}));

for (const [count, width] of [[8, 393], [7, 320]]) {
  test(`week: ${count} people at ${width}px scroll, the edge says so and the day stays`, () => onWeek(count, width, async (page) => {
    const before = await week(page);
    assert.ok(before.scroll > before.client, 'wider than the screen');
    assert.equal(before.more, true, 'the far edge fades');
    await page.$eval('.sv-weekwrap', (/** @type {any} */ el) => { el.scrollLeft = el.scrollWidth; });
    await sleep(200);
    const after = await week(page);
    assert.equal(after.more, false, 'nothing more at the end');
    assert.ok(Math.abs(after.day - before.day) <= 4, `the day column stays at the start: ${before.day} -> ${after.day}`);
  }));
}

/* The app's own words in narrow places, in every language. */

const LOCALES = readdirSync(new URL('../public/locales', import.meta.url)).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5)).sort();

/**
 * The words inside `selector` that break in the middle without a hyphen, or are cut. A break at a space, a hyphen or a
 * soft hyphen is fine, and so is one between the characters of Chinese, Japanese and Korean. Where the word would fit a
 * line of its own and the browser may hyphenate, a split is the browser's hyphenation, with its hyphen.
 */
const broken = (/** @type {any} */ page, /** @type {string} */ selector) => page.evaluate((/** @type {string} */ sel) => {
  const /** @type {string[]} */ found = [];
  const range = document.createRange();
  for (const box of document.querySelectorAll(sel)) {
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const owner = /** @type {HTMLElement} */ (node.parentElement);
      if (owner.closest('.sr-only')) continue;
      if (getComputedStyle(owner).overflow !== 'visible' && owner.scrollWidth > owner.clientWidth + 1) found.push(`cut: ${owner.textContent}`);
      for (const part of (node.textContent ?? '').matchAll(/[^\s\u00AD\-\u2013/.\u00B7]+/g)) {
        if (!/\p{L}/u.test(part[0]) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(part[0])) continue;
        const tops = [...part[0]].map((_, i) => {
          range.setStart(node, part.index + i);
          range.setEnd(node, part.index + i + 1);
          return [...range.getClientRects()].at(-1)?.top;
        }).filter((top) => top !== undefined);
        if (Math.max(...tops) - Math.min(...tops) <= 6) continue;
        let block = owner;
        while (getComputedStyle(block).display === 'inline') block = /** @type {HTMLElement} */ (block.parentElement);
        const style = getComputedStyle(owner);
        const ruler = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
        ruler.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        if (style.hyphens !== 'auto' || ruler.measureText(part[0]).width > block.clientWidth) found.push(part[0]);
      }
    }
  }
  return [...new Set(found)];
}, selector);

/** Every language, one after the other: what `look` finds, by language. */
async function everywhere(/** @type {number} */ width, /** @type {string} */ path, /** @type {string} */ ready, /** @type {(page: any) => Promise<string[]>} */ look) {
  const /** @type {Record<string, string[]>} */ bad = {};
  plans = true;
  crowd = 6;
  try {
    for (const locale of LOCALES) {
      await onPage(0, async (page) => {
        await page.evaluate((/** @type {string} */ to) => /** @type {any} */ (window).__page.update({ path: to }), path);
        await page.waitForSelector(ready);
        await sleep(200);
        const found = await look(page);
        if (found.length) bad[locale] = found;
      }, { width, open: false, locale });
    }
  } finally {
    plans = false;
    crowd = 0;
  }
  return bad;
}

for (const width of [375, 393]) {
  test(`words: a ${width}px week of six breaks no word of the app in any language`, async () => {
    assert.equal(LOCALES.length, 28);
    assert.deepEqual(await everywhere(width, '/schedule/week', '.sv-week--days .sv-cell', (page) => broken(page, '.sv-week--dense .sv-cell')), {});
  });
}

test('words: the day card in the side panel breaks no word in any language', async () => {
  assert.deepEqual(await everywhere(1440, '/schedule/day', '.sv-rail .sv-row', (page) => broken(page, '.sv-rail .sv-row__title, .sv-rail .sv-row__sub, .sv-rail .sv-row__time, .sv-rail .sv-row__state')), {});
});

test('words: a change in a close week is a sign and a number, the words stay for a screen reader', () => onWeek(6, 393, async (page) => {
  const changes = await page.$$eval('.sv-week--dense .sv-cell__change', (/** @type {Element[]} */ list) => list.map((el) => [el.querySelectorAll('svg, [data-lucide]').length, el.querySelector('[aria-hidden]:not(svg):not(i)')?.textContent, el.querySelector('.sr-only')?.textContent]));
  assert.deepEqual(changes[0], [1, '1', '1 cancelled']);
  const apart = await page.$$eval('.sv-week--dense .sv-cell__change', (/** @type {Element[]} */ list) => list.filter((el) => {
    // The probe page draws no icons: put the svg the app has in the place of its placeholder.
    const holder = el.querySelector('i.sv-month__sign');
    if (holder) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', holder.getAttribute('class') ?? '');
      holder.replaceWith(svg);
    }
    const [sign, number] = [el.querySelector('.sv-month__sign'), el.querySelector('span[aria-hidden]')].map((part) => part?.getBoundingClientRect());
    return !sign || !number || sign.right > number.left + 1 || sign.bottom < number.top + 1;
  }).length);
  assert.equal(apart, 0, 'the sign and its number share a line');
}, { school: true }));

for (const width of [375, 393]) {
  test(`words: the timeline of a ${width}px phone cuts no name`, async () => {
    crowd = 6;
    try {
      await onPage(0, async (page) => {
        await page.evaluate(() => /** @type {any} */ (window).__page.update({ path: '/schedule/day' }));
        await page.waitForSelector('.sv-mode [data-mode="timeline"]');
        await tap(page, '.sv-mode [data-mode="timeline"]');
        await page.waitForSelector('.sv-col__head');
        await sleep(300);
        assert.deepEqual(await page.$$eval('.sv-col__name', (/** @type {HTMLElement[]} */ names) => names.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent)), []);
      }, { width, open: false });
    } finally {
      crowd = 0;
    }
  });
}
