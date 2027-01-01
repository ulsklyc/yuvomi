/**
 * Browser probe: changes to single lessons and own times of a shift, in the day sheet and the right-hand column.
 * Real Chromium against the built modules; the API is a stub that STORES like the server, so each case compares
 * what is stored in the end with what a person would expect.
 * Covered: cancel and hold again in quick succession with a slow server, the note that stays, a change from another
 * device, typed text when a view is left, substitute (own subject and a typed one), "cancel from here", a failed
 * write, own times with the rest of the day as an absence, what another shift takes with it, lessons that survive a
 * note on the day's shift, the keyboard in the column.
 * Run: npm run build:browser-tests && npm run test:schedule-changes-browser
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';

const { default: express } = await import(/** @type {string} */ ('express'));

const PUBLIC = fileURLToPath(new URL('../dist', import.meta.url));
const TYPES = [
  { id: 1, name: 'Office', short_code: 'O', start_time: '08:00', end_time: '16:00', color: '#0891B2', fields: [] },
  { id: 2, name: 'Late', short_code: 'L', start_time: '14:00', end_time: '22:00', color: '#C026D3', fields: [] },
  { id: 4, name: 'Sick', short_code: 'K', start_time: null, end_time: null, color: '#DC2626', fields: [] },
];
const LESSONS = [
  { id: 11, name: 'Maths', start: '08:00', end: '08:45', room: 'A1' },
  { id: 12, name: 'German', start: '08:50', end: '09:35', room: 'N2' },
  { id: 13, name: 'Sport', start: '09:55', end: '10:40', room: 'Hall' },
];
/** A date of another plan on the same day. */
const CLUB = { id: 20, name: 'Handball', start: '17:00', end: '18:00', room: 'Court', plan_id: 9 };
let club = false;
const NEXT = '2026-12-10';
/** What the day after holds. */
let /** @type {any[]} */ elsewhere = [];
const SUBJECTS = [{ id: 5, user_id: 1, name: 'English', room: 'B12', teacher: 'Lind' }];
const DAY = '2026-12-09';
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the server holds. */
let /** @type {Map<number, any>} */ changes = new Map();
let /** @type {any} */ override = null;
/** A rotation shift beside the lessons, while the day has no entry of its own. */
let rotation = false;
let /** @type {any[]} */ extras = [];
const /** @type {any[]} */ writes = [];
let delay = 0;
let /** @type {(path: string) => boolean} */ fails = () => false;
let /** @type {any} */ server;
let baseUrl = '';
let /** @type {any} */ browser;

const CHANGE = { cancelled: false, subject_id: null, title: null, room: null, teacher: null, start_time: null, end_time: null, note: null };
const typeOf = (/** @type {number} */ id) => TYPES.find((type) => type.id === id);
function shiftEntry(/** @type {any} */ row, /** @type {string} */ source, /** @type {any} */ more) {
  const type = typeOf(row.shift_type_id) ?? null;
  const own = Boolean(row.start_time);
  return {
    user_id: 1, date_key: DAY, source, shift_type_id: row.shift_type_id, note: row.note ?? null, field_values: row.field_values ?? {}, ...more,
    shift_type: type && own ? { ...type, start_time: row.start_time, end_time: row.end_time } : type,
    ...(own ? { own_times: true, absence: !type?.start_time, type_times: { start_time: type?.start_time ?? null, end_time: type?.end_time ?? null } } : {}),
  };
}
function lessonEntry(/** @type {any} */ lesson) {
  const change = changes.get(lesson.id);
  const active = change && !change.cancelled ? change : null;
  const subject = SUBJECTS.find((item) => item.id === active?.subject_id);
  const name = active?.title ?? subject?.name ?? lesson.name;
  return {
    user_id: 1, date_key: DAY, source: 'plan', plan_id: /** @type {any} */ (lesson).plan_id ?? 4, plan_item_id: lesson.id, plan: { name: 'Class 7b', category: 'school', kind: 'timetable' },
    lesson: { subject_id: subject?.id ?? null, title: name, room: active?.room ?? (subject ? subject.room : lesson.room), teacher: active?.teacher ?? subject?.teacher ?? null, period: lesson.id - 10 },
    shift_type: { id: null, name, short_code: name.slice(0, 2), color: '#2563EB', start_time: active?.start_time ?? lesson.start, end_time: active?.end_time ?? lesson.end, fields: [] },
    cancelled: Boolean(change?.cancelled), note: change?.note ?? null, change: change ? { id: lesson.id, ...change } : null,
    original: change ? { name: lesson.name, room: lesson.room, teacher: null, start_time: lesson.start, end_time: lesson.end } : null, field_values: {},
  };
}
const entries = () => [
  ...(override ? [shiftEntry(override, 'override', {})] : rotation ? [shiftEntry({ shift_type_id: 1 }, 'pattern', { pattern_id: 3 })] : []),
  ...(!override || override.keep_lessons ? [...(club ? [CLUB] : []), ...LESSONS].map(lessonEntry) : []),
  ...extras.map((row) => shiftEntry(row, 'extra', { extra_id: row.id })),
];
/** A lesson's stored change in short: only what differs from nothing. */
const held = (/** @type {number} */ id) => {
  const change = changes.get(id);
  return change ? Object.fromEntries(Object.entries(change).filter(([, value]) => value !== null && value !== false)) : null;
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
  app.get('/api/v1/schedule/entries', (/** @type {any} */ req, /** @type {any} */ res) => res.json({ data: { entries: [...(req.query.from <= DAY && req.query.to >= DAY ? entries() : []), ...(req.query.from <= NEXT && req.query.to >= NEXT ? elsewhere : [])], warnings: [] } }));
  app.get('/api/v1/schedule/overrides', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: override ? [override] : [] }));
  app.put('/api/v1/schedule/day-changes', (/** @type {any} */ req, /** @type {any} */ res) => {
    const previous = [];
    for (const { item_id, date_key, ...change } of req.body.changes ?? []) {
      previous.push({ item_id, date_key, change: changes.get(item_id) ?? null });
      changes.set(item_id, { ...CHANGE, ...change });
    }
    for (const { item_id, date_key } of req.body.clear ?? []) {
      if (!changes.has(item_id)) continue;
      previous.push({ item_id, date_key, change: changes.get(item_id) });
      changes.delete(item_id);
    }
    res.json({ data: { previous } });
  });
  app.put('/api/v1/schedule/days/:date', (/** @type {any} */ req, /** @type {any} */ res) => {
    const /** @type {any} */ previous = { user_id: 1 };
    const { main, extras: ops } = req.body;
    if (main !== undefined) {
      previous.main = override ? { ...override } : null;
      override = main && { start_time: null, end_time: null, ...main, user_id: 1, date_key: DAY, keep_lessons: main.keep_lessons ?? Boolean(main.start_time) };
    }
    if (ops) {
      const removed = extras.filter((row) => ops.remove?.includes(row.id));
      extras = extras.filter((row) => !ops.remove?.includes(row.id));
      const added = (ops.add ?? []).map((/** @type {any} */ row, /** @type {number} */ i) => ({ ...row, id: 100 + writes.length * 10 + i }));
      extras.push(...added);
      previous.extras = { add: removed.map(({ id: _id, ...row }) => row), update: [], remove: added.map((/** @type {any} */ row) => row.id) };
    }
    res.json({ data: { entries: entries(), previous } });
  });
  app.get('/api/v1/schedule/subjects', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: SUBJECTS }));
  app.get('/api/v1/schedule/household-members', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [{ id: 1, display_name: 'Alex' }] }));
  app.get('/api/v1/schedule/shift-types', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: TYPES }));
  app.get('/api/v1/auth/users', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [{ id: 1, display_name: 'Alex' }] }));
  app.use('/api/v1', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [] }));
  app.get('/__changes-probe.html', (/** @type {any} */ _req, /** @type {any} */ res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${['tokens', 'reset', 'layout', 'typography', 'panel', 'schedule', 'schedule-views', 'schedule-dialogs'].map((name) => `<link rel="stylesheet" href="/styles/${name}.css">`).join('')}</head>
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
  window.__open = (dateKey, lesson) => import('/pages/schedule/day-sheet.js').then((sheet) => sheet.openDaySheet({ userId: 1, dateKey, lesson }));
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

/** Opens the day (or one lesson of it), then makes the server slow. */
async function onPage(/** @type {number} */ ms, /** @type {(page: any) => Promise<void>} */ probe, { width = 390, lesson = /** @type {number | null} */ (null), setup = () => {} } = {}) {
  changes = new Map();
  override = null;
  extras = [];
  rotation = false;
  club = false;
  elsewhere = [];
  setup();
  writes.length = 0;
  delay = 0;
  fails = () => false;
  const page = await browser.newPage();
  await page.setViewport({ width, height: 664, isMobile: width < 700, hasTouch: width < 700 });
  const /** @type {any[]} */ errors = [];
  page.on('pageerror', (/** @type {any} */ err) => errors.push(err.message));
  try {
    await page.evaluateOnNewDocument(() => { localStorage.clear(); localStorage.setItem('yuvomi-locale', 'en'); });
    await page.goto(`${baseUrl}/__changes-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true);
    await page.evaluate((/** @type {string} */ date, /** @type {number | null} */ id) => /** @type {any} */ (window).__open(date, id), DAY, lesson);
    await page.waitForSelector('.day-sheet');
    await sleep(400);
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
const panel = (/** @type {string} */ name) => `[data-panel="${name}"]`;
const fill = (/** @type {any} */ page, /** @type {string} */ selector, /** @type {string} */ value) => page.$eval(selector, (/** @type {any} */ el, /** @type {string} */ text) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
const save = (/** @type {any} */ page, /** @type {string} */ form) => tap(page, `[data-form="${form}"] [type="submit"]`);
const text = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {any} */ el) => el.textContent.replace(/\s+/g, ' ').trim());
/** Until the writes have stopped coming. */
const settled = async () => {
  for (let seen = -1; seen !== writes.length;) { seen = writes.length; await sleep(delay * 4 + 300); }
};
/** The newest undo: an older toast may still stand above it. */
const undo = async (/** @type {any} */ page) => {
  await page.waitForSelector('.toast__undo');
  await page.$$eval('.toast__undo', (/** @type {any[]} */ all) => all.at(-1).click());
  await settled();
};
const officeDay = () => { override = { user_id: 1, date_key: DAY, shift_type_id: 1, note: null, field_values: {}, start_time: null, end_time: null, keep_lessons: true }; };

test('cancel is one tap, shows at once, and undo takes it back', () => onPage(400, async (page) => {
  await tap(page, panel('lesson-cancel'));
  assert.match(await text(page, '.day-lesson__card'), /cancelled/, 'before the server answered');
  await settled();
  assert.deepEqual(held(11), { cancelled: true });
  await undo(page);
  assert.equal(held(11), null);
}, { lesson: 11 }));

test('cancel, then "takes place" while the first tap still saves: nothing is stored in the end', () => onPage(500, async (page) => {
  await tap(page, panel('lesson-cancel'));
  await tap(page, panel('lesson-hold'));
  await settled();
  assert.equal(held(11), null);
  assert.equal(writes.length, 2);
}, { lesson: 11 }));

test('a note another device wrote stays when the room is changed here', () => onPage(150, async (page) => {
  changes.set(11, { ...CHANGE, note: 'class test' });
  await tap(page, panel('mode-room'));
  await fill(page, '[data-form="room"] [name="room"]', 'C3');
  await save(page, 'room');
  await settled();
  assert.deepEqual(held(11), { room: 'C3', note: 'class test' });
}, { lesson: 11 }));

test('a typed note is saved when the lesson is left, together with nothing else', () => onPage(300, async (page) => {
  await fill(page, '[data-form="lesson-note"] [name="note"]', 'bring gym shoes');
  await tap(page, panel('lesson-back'));
  await settled();
  assert.deepEqual([held(11), override, writes.length], [{ note: 'bring gym shoes' }, null, 1]);
}, { lesson: 11 }));

test('substitute: an own subject brings its usual room, a typed one stands as typed', () => onPage(0, async (page) => {
  await tap(page, panel('mode-substitute'));
  await page.waitForSelector(panel('subject'));
  await tap(page, panel('subject'));
  assert.equal(await page.$eval('[data-form="substitute"] [name="room"]', (/** @type {any} */ el) => el.value), 'B12');
  await save(page, 'substitute');
  await settled();
  assert.deepEqual(held(11), { subject_id: 5, room: 'B12' });
  await tap(page, panel('mode-substitute'));
  await page.waitForSelector(panel('subject'));
  await fill(page, '[data-form="substitute"] [name="subject"]', 'First aid');
  await save(page, 'substitute');
  await settled();
  assert.equal(held(11)?.title, 'First aid');
  assert.equal(held(11)?.subject_id, undefined);
}, { lesson: 11 }));

test('cancel from here takes the later lessons in one call; undo restores what each was', () => onPage(250, async (page) => {
  await tap(page, panel('lesson-cancel-from'));
  await settled();
  assert.deepEqual([held(11), held(12), held(13)], [null, { cancelled: true, room: 'X9' }, { cancelled: true }]);
  assert.equal(writes.length, 1);
  await undo(page);
  assert.deepEqual([held(11), held(12), held(13)], [null, { room: 'X9' }, null]);
}, { lesson: 12, setup: () => { changes.set(12, { ...CHANGE, room: 'X9' }); } }));

test('a failed save takes the mark back and leaves the filled form', () => onPage(100, async (page) => {
  fails = (path) => path === 'PUT /schedule/day-changes';
  await tap(page, panel('mode-room'));
  await fill(page, '[data-form="room"] [name="room"]', 'C3');
  await save(page, 'room');
  await settled();
  assert.equal(held(11), null);
  assert.equal(await page.$eval('[data-form="room"] [name="room"]', (/** @type {any} */ el) => el.value), 'C3');
  assert.doesNotMatch(await text(page, '.day-lesson__card'), /new room/);
}, { lesson: 11 }));

const leaveEarly = async (/** @type {any} */ page) => {
  await tap(page, panel('mode-times'));
  await fill(page, '[data-form="times"] [name="end"]', '09:00');
  await tap(page, '[data-form="times"] [name="rest"][value="4"]');
  await save(page, 'times');
  await settled();
};

test('own times with "the rest is sick": one write, lessons stay, those in the time off can be cancelled', () => onPage(250, async (page) => {
  await leaveEarly(page);
  assert.equal(writes.length, 1);
  assert.deepEqual([override.start_time, override.end_time, override.keep_lessons], ['08:00', '09:00', true]);
  assert.deepEqual(extras.map((row) => [row.shift_type_id, row.start_time, row.end_time]), [[4, '09:00', '16:00']]);
  await tap(page, panel('cancel-off'));
  await settled();
  assert.deepEqual([held(11), held(12), held(13)], [null, { cancelled: true }, { cancelled: true }]);
  await undo(page);
  assert.deepEqual([held(12), held(13)], [null, null]);
}, { setup: officeDay }));

test('another shift drops the own times and the absence for the rest; undo brings both back', () => onPage(150, async (page) => {
  await leaveEarly(page);
  await tap(page, '[data-panel="change"][data-type-id="2"]');
  await page.waitForSelector('.modal-panel .btn--primary, .modal-panel .btn--danger');
  await page.evaluate(() => /** @type {any} */ ([.../** @type {any} */ ([...document.querySelectorAll('.modal-panel')].at(-1)).querySelectorAll('button')].find((button) => button.textContent.trim() === 'Replace')).click());
  await settled();
  assert.deepEqual([override.shift_type_id, extras.length], [2, 0]);
  await undo(page);
  assert.deepEqual([override.shift_type_id, override.end_time, extras.length], [1, '09:00', 1]);
}, { setup: officeDay }));

test('a note on the shift of a lesson day from the rotation keeps the lessons', () => onPage(100, async (page) => {
  await fill(page, '[data-form="note"] [name="note"]', 'key');
  await save(page, 'note');
  await settled();
  assert.deepEqual([override.note, override.keep_lessons], ['key', true]);
}, { setup: () => { rotation = true; } }));

test('keyboard in the right-hand column: the room field gets the focus, a cancel keeps it on a button', () => onPage(200, async (page) => {
  await page.$eval(panel('mode-room'), (/** @type {any} */ el) => el.focus());
  await page.keyboard.press('Enter');
  await sleep(100);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.type('C3');
  await page.keyboard.press('Enter');
  await settled();
  assert.equal(held(11)?.room, 'C3');
  await page.$eval(panel('lesson-cancel'), (/** @type {any} */ el) => el.focus());
  await page.keyboard.press('Space');
  await settled();
  assert.deepEqual(held(11), { cancelled: true, room: 'C3' });
  assert.equal(await page.evaluate(() => /** @type {any} */ (document.activeElement).dataset.panel), 'lesson-hold');
}, { width: 1280, lesson: 11 }));

const toasts = (/** @type {any} */ page) => page.$$eval('.toast', (/** @type {any[]} */ all) => all.map((toast) => toast.textContent.replace(/\s+/g, ' ')).join(' | '));
/** The button of the dialog on top that reads `label`. */
const answer = async (/** @type {any} */ page, /** @type {string} */ label) => {
  await page.waitForFunction((/** @type {string} */ wanted) => [...document.querySelectorAll('.modal-panel button')].some((button) => button.textContent?.trim() === wanted), {}, label);
  await page.evaluate((/** @type {string} */ wanted) => /** @type {any} */ ([...document.querySelectorAll('.modal-panel button')].reverse().find((button) => button.textContent?.trim() === wanted)).click(), label);
  await sleep(400);
};

test('"takes place" brings back the substitute, room, time and note a cancelled lesson had', () => onPage(100, async (page) => {
  const before = { subject_id: 5, room: 'Lab', start_time: '07:00', end_time: '07:45', note: 'coat' };
  await tap(page, panel('lesson-cancel'));
  await settled();
  assert.deepEqual(held(11), { cancelled: true, ...before });
  await tap(page, panel('lesson-hold'));
  await settled();
  assert.deepEqual(held(11), before);
}, { lesson: 11, setup: () => { changes.set(11, { ...CHANGE, subject_id: 5, room: 'Lab', start_time: '07:00', end_time: '07:45', note: 'coat' }); } }));

test('a day note whose save failed does not swallow the next tap on a lesson', () => onPage(300, async (page) => {
  fails = (path) => path.startsWith('PUT /schedule/days/');
  await fill(page, '[data-form="note"] [name="note"]', 'key');
  await tap(page, '[data-panel="lesson"][data-item="11"]');
  await settled();
  fails = () => false;
  await tap(page, panel('lesson-cancel'));
  await settled();
  assert.deepEqual([held(11), override?.note], [{ cancelled: true }, 'key']);
}, { setup: () => { rotation = true; } }));

test('lesson notes whose save failed come back, each on its lesson, also after the sheet was closed', () => onPage(150, async (page) => {
  const note = '[data-form="lesson-note"] [name="note"]';
  const open = async (/** @type {number} */ id) => { await tap(page, `[data-panel="lesson"][data-item="${id}"]`); await sleep(150); };
  fails = (path) => path === 'PUT /schedule/day-changes';
  for (const [id, words] of /** @type {const} */ ([[11, 'ruler'], [12, 'poem']])) {
    await open(id);
    await fill(page, note, words);
    await tap(page, panel('lesson-back'));
    await settled();
  }
  await open(11);
  assert.equal(await page.$eval(note, (/** @type {any} */ el) => el.value), 'ruler');
  // Leaving saves it, fails again, and it is still there; so is the other one.
  await tap(page, panel('lesson-back'));
  await settled();
  await page.keyboard.press('Escape');
  await settled();
  await page.evaluate((/** @type {string} */ date) => /** @type {any} */ (window).__open(date, null), DAY);
  await page.waitForSelector('.day-sheet');
  await sleep(1200);
  for (const [id, words] of /** @type {const} */ ([[12, 'poem'], [11, 'ruler']])) {
    if (!(await page.$('[data-panel="lesson"][data-item="11"]'))) await tap(page, panel('lesson-back'));
    await sleep(200);
    await open(id);
    assert.equal(await page.$eval(note, (/** @type {any} */ el) => el.value), words);
  }
}));

test('"cancel from here" keeps to the plan of the lesson, and says the number while a club date remains', () => onPage(150, async (page) => {
  assert.match(await text(page, panel('lesson-cancel-from')), /3 lessons/);
  await tap(page, panel('lesson-cancel-from'));
  await settled();
  assert.deepEqual([held(11), held(12), held(13), held(20)], [{ cancelled: true }, { cancelled: true }, { cancelled: true }, null]);
}, { lesson: 11, setup: () => { club = true; } }));

test('times chosen for a shift that somebody changed meanwhile are not stored; the day is read again', () => onPage(150, async (page) => {
  await tap(page, panel('mode-times'));
  await fill(page, '[data-form="times"] [name="end"]', '09:00');
  override = { ...override, shift_type_id: 2 };
  await save(page, 'times');
  await settled();
  assert.deepEqual([override.shift_type_id, override.start_time, writes.length], [2, null, 0]);
  assert.match(await toasts(page), /changed in the meantime/);
  assert.equal(await page.$('[data-form="times"]'), null);
  assert.equal(await page.$eval('[data-panel="change"][data-type-id="2"]', (/** @type {any} */ el) => el.getAttribute('aria-pressed')), 'true');
}, { setup: officeDay }));

test('a part-day absence entered by hand is named as replaced; the one the times made is not', () => onPage(100, async (page) => {
  await leaveEarly(page);
  assert.match(await toasts(page), /Replaced: Sick/);
}, { setup: () => { officeDay(); extras = [{ id: 7, user_id: 1, date_key: DAY, shift_type_id: 4, start_time: '12:00', end_time: '14:00', note: 'dentist' }]; } }));

test('own times changed twice name nothing as replaced', () => onPage(100, async (page) => {
  await leaveEarly(page);
  await tap(page, panel('mode-times'));
  await fill(page, '[data-form="times"] [name="end"]', '10:00');
  await save(page, 'times');
  await settled();
  assert.equal(override.end_time, '10:00');
  assert.doesNotMatch(await toasts(page), /Replaced/);
}, { setup: officeDay }));

test('in the column an open, filled form asks before another view, module or date takes it', () => onPage(0, async (page) => {
  const ask = () => page.evaluate(() => { void import(/** @type {string} */ ('/utils/leave-guard.js')).then((guard) => guard.mayLeave('/tasks')).then((may) => { /** @type {any} */ (window).__may = may; }); });
  const may = () => page.evaluate(() => /** @type {any} */ (window).__may);
  await tap(page, panel('mode-room'));
  await fill(page, '[data-form="room"] [name="room"]', 'C3');
  await ask();
  await answer(page, 'Cancel');
  assert.equal(await may(), false);
  await tap(page, '[data-action="sv-step"][data-direction="next"]');
  await answer(page, 'Cancel');
  assert.equal(await page.$eval('[data-form="room"] [name="room"]', (/** @type {any} */ el) => el.value), 'C3');
  await ask();
  await answer(page, 'Discard');
  assert.equal(await may(), true);
}, { width: 1280, lesson: 11 }));

for (const [width, expected] of /** @type {const} */ ([[1280, ['inline', 'none']], [390, ['none', 'inline']]])) {
  test(`the dashboard tile says what changed at ${width}px: beside the name on a wide screen, as lines on a phone`, () => onPage(0, async (page) => {
    const shown = await page.evaluate(async () => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/styles/dashboard.css';
      const loaded = new Promise((resolve, reject) => { link.onload = resolve; link.onerror = reject; });
      document.head.append(link);
      await loaded;
      return ['schedule-widget-row__aside', 'schedule-widget-row__sub schedule-widget-row__change'].map((names) => {
        const line = document.body.appendChild(document.createElement('div')).appendChild(document.createElement('span'));
        line.className = names;
        return getComputedStyle(line).display;
      });
    });
    assert.deepEqual(shown, expected);
  }, { width }));
}

const valueOf = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {any} */ el) => el.value);
const shown = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {any} */ el) => (getComputedStyle(el).display === 'none' ? '' : el.textContent.trim()));
const typeTimes = async (/** @type {any} */ page) => {
  await tap(page, panel('mode-times'));
  await fill(page, '[data-form="times"] [name="start"]', '07:00');
  await fill(page, '[data-form="times"] [name="end"]', '10:00');
};

test('a shift chosen in the sheet while the times form is open is nobody else\'s change: the typed times are saved on it', () => onPage(100, async (page) => {
  await typeTimes(page);
  await tap(page, '[data-panel="change"][data-type-id="2"]');
  await answer(page, 'Replace');
  await settled();
  await save(page, 'times');
  await settled();
  assert.deepEqual([override.shift_type_id, override.start_time, override.end_time], [2, '07:00', '10:00']);
  assert.doesNotMatch(await toasts(page), /changed in the meantime/);
}, { setup: officeDay }));

test('times that came back from a failed save keep their shift, whatever form was opened on another day', () => onPage(100, async (page) => {
  await typeTimes(page);
  fails = (path) => path.startsWith('PUT /schedule/days/');
  await save(page, 'times');
  // Away before the answer: the failure finds another day in the sheet.
  await tap(page, panel('day-next'));
  await settled();
  fails = () => false;
  await tap(page, panel('mode-times'));
  await tap(page, panel('mode-times'));
  await tap(page, panel('day-prev'));
  await settled();
  assert.equal(await valueOf(page, '[data-form="times"] [name="end"]'), '10:00');
  await save(page, 'times');
  await settled();
  assert.deepEqual([override.shift_type_id, override.start_time], [1, '07:00']);
}, { setup: () => { officeDay(); elsewhere = [{ ...shiftEntry({ shift_type_id: 2 }, 'pattern', { pattern_id: 3 }), date_key: NEXT }]; } }));

test('a new start moves the end of a lesson along; an end set by hand stays, and one before the start is asked for', () => onPage(0, async (page) => {
  const start = '[data-form="time"] [name="start"]';
  const end = '[data-form="time"] [name="end"]';
  const hint = '[data-form="time"] .day-lesson__overnight';
  await tap(page, panel('mode-time'));
  await fill(page, start, '10:00');
  assert.deepEqual([await valueOf(page, end), await shown(page, hint)], ['10:45', '']);
  await fill(page, end, '09:00');
  assert.match(await shown(page, hint), /before the start/);
  await save(page, 'time');
  await settled();
  assert.deepEqual([writes.length, held(11)], [0, null]);
  await fill(page, start, '08:20');
  assert.deepEqual([await valueOf(page, end), await shown(page, hint)], ['09:00', '']);
  await save(page, 'time');
  await settled();
  assert.deepEqual(held(11), { start_time: '08:20', end_time: '09:00' });
}, { lesson: 11 }));

test('a night shift is one field: the end moves with the start and is said to be on the next day', () => onPage(0, async (page) => {
  await tap(page, panel('mode-times'));
  await fill(page, '[data-form="times"] [name="start"]', '22:00');
  assert.equal(await valueOf(page, '[data-form="times"] [name="end"]'), '06:00');
  assert.match(await shown(page, '[data-form="times"] .day-lesson__overnight'), /next day/);
  await save(page, 'times');
  await settled();
  assert.deepEqual([override.start_time, override.end_time], ['22:00', '06:00']);
}, { setup: officeDay }));

test('the lessons and dates of a day stand by their start', () => onPage(0, async (page) => {
  const names = await page.$$eval('.day-sheet__cards [data-panel="lesson"], .day-sheet__cards .day-sheet__shift', (/** @type {any[]} */ all) => all.map((el) => el.textContent));
  const at = ['Maths', 'German', 'Sport', 'Handball'].map((name) => names.findIndex((/** @type {string} */ text) => text.includes(name)));
  assert.deepEqual(at, [...at].sort((a, b) => a - b), String(at));
  assert.ok(at.every((index) => index >= 0));
}, { setup: () => { club = true; } }));

test('what was typed into one lesson form is still there after another was saved, and after the whole day', () => onPage(100, async (page) => {
  const subject = '[data-form="substitute"] [name="subject"]';
  await tap(page, panel('mode-substitute'));
  await page.waitForSelector(panel('subject'));
  await fill(page, subject, 'Film');
  await tap(page, panel('mode-time'));
  await fill(page, '[data-form="time"] [name="start"]', '10:00');
  await save(page, 'time');
  await settled();
  assert.deepEqual(held(11), { start_time: '10:00', end_time: '10:45' });
  assert.equal(await valueOf(page, subject), 'Film', 'shown again, not saved');
  await tap(page, panel('mode-room'));
  await fill(page, '[data-form="room"] [name="room"]', 'C3');
  await tap(page, panel('lesson-back'));
  await tap(page, '[data-panel="lesson"][data-item="11"]');
  await tap(page, panel('mode-room'));
  assert.equal(await valueOf(page, '[data-form="room"] [name="room"]'), 'C3');
  await tap(page, panel('mode-substitute'));
  assert.equal(await valueOf(page, subject), 'Film');
  await save(page, 'substitute');
  await settled();
  assert.deepEqual([held(11)?.title, held(11)?.start_time], ['Film', '10:00']);
}, { lesson: 11 }));

test('a shift change taken back while the times form is open is nobody else\'s change either', () => onPage(100, async (page) => {
  await typeTimes(page);
  await tap(page, '[data-panel="change"][data-type-id="2"]');
  await answer(page, 'Replace');
  await settled();
  await undo(page);
  await save(page, 'times');
  await settled();
  assert.deepEqual([override.shift_type_id, override.start_time], [1, '07:00']);
}, { setup: officeDay }));

test('times that came back still say so when somebody else changed the shift since', () => onPage(100, async (page) => {
  await typeTimes(page);
  fails = (path) => path.startsWith('PUT /schedule/days/');
  await save(page, 'times');
  await tap(page, panel('day-next'));
  await settled();
  fails = () => false;
  override = { ...override, shift_type_id: 2 };
  await tap(page, panel('day-prev'));
  await settled();
  writes.length = 0;
  await save(page, 'times');
  await settled();
  assert.deepEqual([writes.length, override.start_time], [0, null]);
  assert.match(await toasts(page), /changed in the meantime/);
}, { setup: officeDay }));
