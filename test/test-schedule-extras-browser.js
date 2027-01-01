/**
 * Browser-Sonde: Zusatzschichten im Tagesblatt (public/pages/schedule/day-sheet.ts) - Bearbeiten und Loeschen wie in der
 * alten Planungsliste. Echter Chromium gegen die echten Quellmodule, die API ist ein Stub.
 * Dazu, was im Tagesblatt und in Tag, Woche, Monat nur ein echter Browser sieht.
 * Geprueft: Bearbeiten speichert (Gruppe: neue Zeilen zuerst, dann die alten loeschen) und laedt die Seite darunter neu,
 * Loeschen fragt, loescht JEDE Zeile der Gruppe und zeigt EINEN Toast (auch nach einem Fehler in der Mitte), Nur-Lesen sieht
 * die Karte ohne Aktionen.
 * Ausfuehren: npm run test:schedule-extras-browser
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';

const { default: express } = await import(/** @type {string} */ ('express'));

const PUBLIC = fileURLToPath(new URL('../dist', import.meta.url));
const TYPES = [
  { id: 1, name: 'Early', short_code: 'E', start_time: '06:00', end_time: '14:00', color: '#0891B2', fields: [{ id: 9, name: 'Ward' }] },
  { id: 2, name: 'On call', short_code: 'B', start_time: '18:00', end_time: '22:00', color: '#D97706', fields: [] },
];
// Drei aufeinanderfolgende Tage Bereitschaft = EINE Gruppe (ids 11-13); der 20. ist eine eigene.
const EXTRAS = /** @type {any[]} */ ([11, 12, 13].map((id, i) => ({ id, user_id: 1, date_key: `2026-12-0${i + 2}`, shift_type_id: 2, note: 'Pager', reminder_offset_minutes: null, field_values: {} })))
  .concat([{ id: 20, user_id: 1, date_key: '2026-12-20', shift_type_id: 2, note: 'Pager', reminder_offset_minutes: null, field_values: {} }])
  .concat([{ id: 30, user_id: 1, date_key: '2026-12-25', shift_type_id: 1, note: null, reminder_offset_minutes: null, field_values: {} }]);
const /** @type {any[]} */ calls = [];
const loads = { extras: 0 };
let /** @type {any} */ failDelete = null;
let failLoad = false;
let raceLoads = false;
let /** @type {any} */ timetable = false;
let /** @type {any} */ server;
let /** @type {any} */ baseUrl;
/** @type {any[]} What GET /schedule/overrides answers. */
let storedOverrides = [];
let /** @type {any} */ browser;

before(async () => {
  const app = express();
  app.use(express.json());
  app.get('/api/v1/schedule/entries', (/** @type {any} */ req, /** @type {any} */ res) => {
    const day = req.query.to; // das Blatt fragt Vortag bis Tag (die Fortsetzung von gestern)
    // Sam hat an jedem Tag sechs Stunden mit Fach und Raum, Alex die Fruehschicht; nach user_id gefiltert wie die echte Route.
    if (timetable === 'today' && req.query.from !== req.query.to) {
      const hours = [['08:00', '08:45', 'Mathe', 'R12'], ['08:50', '09:35', 'Deutsch', 'R3'], ['09:55', '10:40', 'Englisch', 'R7'], ['10:45', '11:30', 'Bio', 'R12'], ['11:50', '12:35', 'Kunst', 'NW1'], ['12:35', '13:20', 'Sport', 'Halle']];
      const fields = [{ id: 70, name: 'Fach', position: 0, show_in_overlay: 1 }, { id: 71, name: 'Raum', position: 1, show_in_overlay: 1 }];
      const out = [];
      for (let t = new Date(`${req.query.from}T12:00:00Z`); t <= new Date(`${req.query.to}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1)) {
        const date_key = [t.getUTCFullYear(), String(t.getUTCMonth() + 1).padStart(2, '0'), String(t.getUTCDate()).padStart(2, '0')].join('-');
        hours.forEach(([start_time, end_time, fach, raum], i) => out.push({ user_id: 2, date_key, source: 'pattern', pattern_id: 3, shift_type_id: 50 + i, shift_type: { id: 50 + i, name: `${i + 1}. Stunde`, short_code: String(i + 1), start_time, end_time, color: '#0E7490', fields }, note: null, field_values: { 70: fach, 71: raum } }));
        out.push({ user_id: 1, date_key, source: 'pattern', pattern_id: 4, shift_type_id: 1, shift_type: TYPES[0], note: null, field_values: { 9: '3B' } });
      }
      return res.json({ data: { entries: out.filter((e) => !req.query.user_id || Number(req.query.user_id) === e.user_id), warnings: [] } });
    }
    // Ein Stundenplan: Sam hat an jedem Tag der Spanne sechs Stunden (8-13:20), Alex einen Tag mit zwei Eintraegen.
    if (timetable && req.query.from !== req.query.to) {
      const hours = [['08:00', '08:45'], ['08:50', '09:35'], ['09:55', '10:40'], ['10:45', '11:30'], ['11:50', '12:35'], ['12:35', '13:20']];
      const /** @type {any[]} */ out = [];
      for (let t = new Date(`${req.query.from}T12:00:00Z`); t <= new Date(`${req.query.to}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1)) {
        const date_key = [t.getUTCFullYear(), String(t.getUTCMonth() + 1).padStart(2, '0'), String(t.getUTCDate()).padStart(2, '0')].join('-');
        hours.forEach(([start_time, end_time], i) => out.push({ user_id: 2, date_key, source: 'pattern', pattern_id: 3, shift_type_id: 50 + i, shift_type: { id: 50 + i, name: `${i + 1}. Stunde`, short_code: String(i + 1), start_time, end_time, color: '#0E7490', fields: [{ id: 70, position: 0, show_in_overlay: 1 }] }, note: null, field_values: { 70: 'Mathe' } }));
      }
      return res.json({ data: { entries: out, warnings: [] } });
    }
    const plan = (/** @type {any} */ dateKey, /** @type {any[]} */ ...types) => types.map((type) => ({ user_id: 1, date_key: dateKey, source: 'pattern', pattern_id: 3, shift_type_id: type.id, shift_type: type, note: null, field_values: type.id === 1 ? { 9: 'R3' } : {} }));
    if (day === '2026-12-07') return res.json({ data: { entries: plan(day, TYPES[0]), warnings: [] } });
    if (day === '2026-12-08') return res.json({ data: { entries: plan(day, TYPES[0], TYPES[1]), warnings: [] } });
    res.json({ data: { entries: EXTRAS.filter((e) => e.date_key >= req.query.from && e.date_key <= day).map((e) => ({ user_id: e.user_id, date_key: e.date_key, source: 'extra', extra_id: e.id, shift_type_id: e.shift_type_id, shift_type: TYPES.find((t) => t.id === e.shift_type_id), note: e.note, field_values: {} })), warnings: [] } });
  });
  app.get('/api/v1/schedule/extras', async (/** @type {any} */ _req, /** @type {any} */ res) => { loads.extras += 1; if (raceLoads) { const first = loads.extras === 1; if (first) await new Promise((r) => setTimeout(r, 500)); return res.json({ data: first ? [] : EXTRAS }); } if (failLoad) return res.status(500).json({ error: 'offline', code: 500 }); res.json({ data: EXTRAS }); });
  app.get('/api/v1/schedule/household-members', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Sam' }] }));
  app.get('/api/v1/schedule/shift-types', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: TYPES }));
  app.get('/api/v1/auth/users', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Sam' }] }));
  app.get('/api/v1/schedule/overrides', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: storedOverrides }));
  app.post('/api/v1/schedule/overrides/fill', (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['POST', '/overrides/fill', req.body]); res.json({ data: { written: 1 } }); });
  app.put('/api/v1/schedule/days/:date', (/** @type {any} */ req, /** @type {any} */ res) => {
    calls.push(['PUT', `/days/${req.params.date}`, req.body]);
    const old = storedOverrides.find((row) => row.date_key === req.params.date);
    const main = old ? { shift_type_id: old.shift_type_id, note: old.note, field_values: old.field_values } : null;
    res.json({ data: { entries: [], previous: { user_id: 1, main } } });
  });
  app.put('/api/v1/schedule/overrides/bulk', (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['PUT', '/overrides/bulk', req.body]); res.json({ data: { written: (req.body.days ?? []).length, cleared: (req.body.clear ?? []).length } }); });
  app.put('/api/v1/schedule/overrides/:date', (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['PUT', `/overrides/${req.params.date}`, req.body]); res.json({ data: { id: 1 } }); });
  app.post('/api/v1/schedule/extras', async (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['POST', '/extras', req.body]); await new Promise((r) => setTimeout(r, 400)); res.json({ data: { id: 99 } }); });
  app.post('/api/v1/schedule/patterns', async (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['POST', '/patterns', req.body]); await new Promise((r) => setTimeout(r, 400)); res.json({ data: { id: 77, ...req.body } }); });
  app.put('/api/v1/schedule/patterns/:id/days', (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['PUT', `/patterns/${req.params.id}/days`, req.body]); res.json({ data: [] }); });
  app.post('/api/v1/schedule/custom-fields', async (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['POST', '/custom-fields', req.body]); await new Promise((r) => setTimeout(r, 400)); res.json({ data: { id: 66, ...req.body } }); });
  app.post('/api/v1/schedule/shift-types', async (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['POST', '/shift-types', req.body]); await new Promise((r) => setTimeout(r, 400)); res.json({ data: { id: 98, ...req.body } }); });
  app.post('/api/v1/schedule/extras/fill', (/** @type {any} */ req, /** @type {any} */ res) => { calls.push(['POST', '/extras/fill', req.body]); res.json({ data: { written: 3 } }); });
  app.delete('/api/v1/schedule/extras/:id', (/** @type {any} */ req, /** @type {any} */ res) => {
    calls.push(['DELETE', `/extras/${req.params.id}`]);
    if (failDelete === Number(req.params.id)) return res.status(500).json({ error: 'boom', code: 500 });
    res.json({ data: {} });
  });
  app.use('/api/v1', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [] }));
  app.get('/__sheet-probe.html', (/** @type {any} */ _req, /** @type {any} */ res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">${['tokens', 'layout', 'typography', 'panel', 'schedule'].map((name) => `<link rel="stylesheet" href="/styles/${name}.css">`).join('')}</head>
<body><main id="c"></main><div id="toast-container-polite" aria-live="polite"></div><div id="toast-container-assertive" aria-live="assertive"></div><script type="module">
  import { initI18n } from '/i18n.js';
  import { setPermissions } from '/permissions.js';
  await initI18n();
  const params = new URLSearchParams(location.search);
  setPermissions({ admin: !params.get('ro'), modules: { schedule: params.get('ro') ? 'read' : 'write' }, widgets: {}, capabilities: {} });
  await import('/components/datepicker/index.js');
  const shared = await import('/pages/schedule/shared.js');
  shared.setState({ ...shared.state, types: ${JSON.stringify(TYPES)}, users: [{ id: 1, display_name: 'Alex' }], extras: ${JSON.stringify(EXTRAS)} });
  shared.setCurrentUserId(1);
  shared.setCanManageOthers(true);
  // Die echte Huelle (Dialoge, Speichern, Neuladen) - nur die Anzeige-Folgen zaehlt der Test am Server und am Toast.
  const page = await import('/pages/schedule/index.js');
  await page.render(document.getElementById('c'), { user: { id: 1, role: 'admin' } });
  window.__page = page;
  window.__shared = shared;
  window.__toasts = [];
  // Die App haelt EINEN Rueckmelde-Toast: ein neuer ersetzt den alten, der Fake bildet das nach.
  window.yuvomi = { showToast: (message, tone, _duration, action) => { window.__toasts = [[message, tone]]; window.__undo = typeof action === 'function' ? action : action?.onClick; return true; } };
  // Upstream's undo toast (utils/toast-show.ts) draws itself into the page instead of calling window.yuvomi.showToast: record those too.
  new MutationObserver((records) => {
    for (const node of records.flatMap((record) => [...record.addedNodes])) {
      const toast = node.nodeType === 1 && (node.matches('.toast') ? node : node.querySelector('.toast'));
      if (!toast) continue;
      window.__toasts = [[toast.querySelector('span').textContent, /toast--([a-z]+)/.exec(toast.className)?.[1]]];
      const button = toast.querySelector('.toast__undo');
      if (button) window.__undo = () => button.click();
    }
  }).observe(document.body, { childList: true, subtree: true });
  window.__open = async (dateKey) => {
    const { openDaySheet } = await import('/pages/schedule/day-sheet.js');
    window.__promise = openDaySheet({ userId: 1, dateKey });
  };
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

// Unter 720px ist das Tagesblatt ein Blatt, darueber die rechte Spalte.
async function withSheet(/** @type {any} */ dateKey, /** @type {any} */ probe, { readOnly = false, width = 390, twelveHour = false, locale = 'en', clock = null, dayMode = null, plan = false } = {}) {
  calls.length = 0;
  loads.extras = 0;
  failDelete = null;
  failLoad = false;
  raceLoads = false;
  timetable = plan;
  const page = await browser.newPage();
  await page.setViewport({ width, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem('yuvomi-locale', 'en'));
  if (locale !== 'en') await page.evaluateOnNewDocument((/** @type {any} */ l) => localStorage.setItem('yuvomi-locale', l), locale);
  // Eine feste Uhr (Mo 30.11.2026 um 09:58, UTC): kein Test haengt an der echten Tageszeit.
  if (clock) {
    await page.emulateTimezone('UTC');
    await page.evaluateOnNewDocument((/** @type {any} */ fixed) => {
      const Real = Date;
      const at = new Real(fixed).getTime();
      globalThis.Date = /** @type {any} */ (class extends Real { constructor(/** @type {any[]} */ ...args) { super(...(/** @type {[any]} */ (args.length ? args : [at]))); } static now() { return at; } });
    }, clock);
  }
  // Der Speicher gehoert dem ganzen Browser: jeder Test beginnt ohne gemerkte Ansicht, ausser er nennt eine.
  await page.evaluateOnNewDocument(() => { for (const key of ['view', 'day:mode', 'overview:people']) localStorage.removeItem(`yuvomi:schedule:${key}:1`); localStorage.removeItem('yuvomi-time-format'); });
  if (dayMode) await page.evaluateOnNewDocument((/** @type {any} */ value) => localStorage.setItem('yuvomi:schedule:day:mode:1', value), dayMode);
  if (twelveHour) await page.evaluateOnNewDocument(() => localStorage.setItem('yuvomi-time-format', '12h'));
  const /** @type {any[]} */ errors = [];
  page.on('pageerror', (/** @type {any} */ err) => errors.push(err.message));
  try {
    await page.goto(`${baseUrl}/__sheet-probe.html${readOnly ? '?ro=1' : ''}`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true);
    loads.extras = 0;
    await page.evaluate((/** @type {any} */ key) => /** @type {any} */ (window).__open(key), dateKey);
    await page.waitForSelector('.day-sheet');
    await probe(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

// Rueckfragen nehmen 350 ms lang keinen Zeigerklick an (POINTER_DEAD_TIME_MS).
const answer = async (/** @type {any} */ page, /** @type {any} */ label) => {
  await page.waitForFunction(() => document.querySelector('.modal-panel--confirm, .confirm-modal, .modal-panel [data-confirm], .modal-panel') !== null);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const clicked = await page.evaluate((/** @type {any} */ text) => {
    const button = [.../** @type {any} */ ([...document.querySelectorAll('.modal-panel')].at(-1)).querySelectorAll('button')].find((b) => b.textContent.trim() === text);
    button?.click();
    return Boolean(button);
  }, label);
  assert.equal(clicked, true, `Knopf "${label}"`);
};
const extraButtons = (/** @type {any} */ page) => page.$$eval('.day-sheet__extra-actions [data-panel]', (/** @type {any} */ list) => list.map((/** @type {any} */ b) => b.dataset.panel));
/** Ein Klick im DOM: ein Dock oder Toast darf ihn nicht abfangen. */
const tap = (/** @type {any} */ page, /** @type {any} */ selector) => page.$eval(selector, (/** @type {any} */ el) => el.click());
/** Das Blatt schliessen und eine Ansicht zeigen. */
const toView = async (/** @type {any} */ page, /** @type {any} */ view) => {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.day-sheet'));
  await page.evaluate((/** @type {any} */ v) => /** @type {any} */ (window).__page.update({ path: `/schedule/${v}` }), view);
  await page.waitForSelector(`.sv-root--${view}`);
};
/** Zurueck auf heute, falls die Ansicht auf einem anderen Tag steht. */
const toToday = async (/** @type {any} */ page) => { await page.evaluate(() => /** @type {any} */ (document.querySelector('[data-action="sv-today"]'))?.click()); };
const pause = (ms = 500) => new Promise((resolve) => setTimeout(resolve, ms));

test('Bearbeiten oeffnet den Gruppen-Dialog mit dem ganzen Bereich und speichert: neue Zeilen zuerst, dann die alten loeschen, Seite neu', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  assert.deepEqual(await extraButtons(page), ['extra-edit', 'extra-delete']);
  await page.click('[data-panel="extra-edit"]');
  await page.waitForSelector('form[data-form="extra-edit-range"]');
  assert.equal(await page.$eval('[name="ids"]', (/** @type {any} */ el) => el.value), '11,12,13', 'der ganze Bereich, nicht nur der Tag des Blatts');
  assert.equal(await page.$eval('[name="from"]', (/** @type {any} */ el) => el.value), '2026-12-02');
  assert.equal(await page.$eval('[name="to"]', (/** @type {any} */ el) => el.value), '2026-12-04');
  await page.$eval('form[data-form="extra-edit-range"] [name="note"]', (/** @type {any} */ el) => { el.value = 'Pager 2'; });
  await page.evaluate(() => /** @type {any} */ (document.querySelector('form[data-form="extra-edit-range"]')).requestSubmit());
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
  assert.deepEqual(calls.map((c) => c.slice(0, 2).join(' ')), ['POST /extras/fill', 'DELETE /extras/11', 'DELETE /extras/12', 'DELETE /extras/13']);
  assert.equal(calls[0][2].note, 'Pager 2');
  assert.deepEqual({ from: calls[0][2].from, to: calls[0][2].to, shift_type_id: calls[0][2].shift_type_id }, { from: '2026-12-02', to: '2026-12-04', shift_type_id: 2 });
  assert.equal(loads.extras, 1, 'die Seite darunter wurde neu geladen');
  assert.equal((await page.evaluate(() => /** @type {any} */ (window).__toasts))[0][1], 'success');
}));

test('Loeschen fragt zuerst; Abbrechen loescht nichts', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await page.click('[data-panel="extra-delete"]');
  await answer(page, 'Cancel');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(calls, []);
  assert.ok(await page.$('.day-sheet'), 'x3: Abbrechen laesst das Tagesblatt stehen');
}));

test('x5: eine einzelne Zusatzschicht fragt "Diese Zusatzschicht loeschen?", ein Bereich "Diesen Zeitraum?"', async () => {
  await withSheet('2026-12-20', async (/** @type {any} */ page) => {
    await page.click('[data-panel="extra-delete"]');
    await page.waitForFunction(() => document.querySelectorAll('.modal-panel').length > 1 || [...document.querySelectorAll('.modal-panel')].some((p) => /extra shift/i.test(p.textContent)));
    assert.match(await page.evaluate(() => /** @type {any} */ ([...document.querySelectorAll('.modal-panel')].at(-1)).textContent), /Delete this extra shift\?/);
  });
  await withSheet('2026-12-03', async (/** @type {any} */ page) => {
    await page.click('[data-panel="extra-delete"]');
    await page.waitForFunction(() => [...document.querySelectorAll('.modal-panel')].some((p) => /Delete this range\?/.test(p.textContent)));
  });
});

test('x3: Abbrechen im Bearbeiten-Dialog bringt das Tagesblatt zurueck', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await page.click('[data-panel="extra-edit"]');
  await page.waitForSelector('form[data-form="extra-edit-range"]');
  await page.evaluate(() => /** @type {any} */ (document.querySelector('.modal-panel [data-action="close-modal"]')).click());
  await page.waitForSelector('.day-sheet');
  assert.deepEqual(calls, [], 'nichts geschrieben');
}));

test('Loeschen nimmt jede Zeile der Gruppe, laedt neu und zeigt EINEN Erfolgs-Toast', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await page.click('[data-panel="extra-delete"]');
  await answer(page, 'Delete');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
  assert.deepEqual(calls.map((c) => c.join(' ')), ['DELETE /extras/11', 'DELETE /extras/12', 'DELETE /extras/13']);
  assert.equal(loads.extras, 1, 'die Seite darunter wurde neu geladen');
  assert.equal((await page.evaluate(() => /** @type {any} */ (window).__toasts))[0][1], 'success');
}));

test('Eine Zusatzschicht allein steht fuer sich: der 20. loescht nur seine Zeile', () => withSheet('2026-12-20', async (/** @type {any} */ page) => {
  await page.click('[data-panel="extra-delete"]');
  await answer(page, 'Delete');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
  assert.deepEqual(calls.map((c) => c.join(' ')), ['DELETE /extras/20']);
}));

test('Scheitert eine Zeile mitten im Loeschen und das Neuladen auch, bleibt EIN Fehler-Toast (Muster 13)', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  failDelete = 12;
  failLoad = true;
  await page.click('[data-panel="extra-delete"]');
  await answer(page, 'Delete');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts[0][1] === 'danger');
  assert.deepEqual(calls.map((c) => c.join(' ')), ['DELETE /extras/11', 'DELETE /extras/12'], 'nach dem Fehler wird nicht weiter geloescht');
  const [[message, tone]] = await page.evaluate(() => /** @type {any} */ (window).__toasts);
  assert.equal(tone, 'danger', 'zuletzt steht der Fehler, nicht ein Erfolg');
  // x1: die Meldung nennt den Fehler des Loeschens (der Satz zum 500 "boom") UND das gescheiterte Neuladen - nicht nur das eine.
  assert.match(message, /^An error occurred\./, 'zuerst der Fehler des Loeschens');
  assert.match(message, /view could not be refreshed/, 'dann das gescheiterte Neuladen');
  assert.equal(loads.extras, 1, 'trotzdem wurde neu geladen');
}));

test('Nur-Lesen sieht die Zusatzschicht ohne Aktionen', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  assert.equal(await page.$$eval('.day-sheet__cards .day-sheet__shift', (/** @type {any} */ l) => l.length), 1, 'die Karte steht');
  assert.deepEqual(await extraButtons(page), []);
}, { readOnly: true }));

// Die Personenwahl stand auf dem Desktop NIRGENDS. In jeder Breite ist sie sichtbar, ueber dem Inhalt.
for (const width of [390, 768, 1024, 1100, 1280, 1440]) {
  test(`Die Personenwahl ist bei ${width}px auf Monat und Statistik im ersten Bild und ueber dem Inhalt`, () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
    // "Sichtbar" heisst: im ersten Viewport und oberhalb des Monatsrasters bzw. der Kennzahlen - nicht bloss eine Groesse ungleich 0.
    const place = (/** @type {any} */ below) => page.evaluate((/** @type {any} */ belowSelector) => {
      const chips = [...document.querySelectorAll('.sv-people button, [data-action="stats-who"]')].filter((el) => el.getClientRects().length > 0);
      const anchor = document.querySelector(belowSelector);
      const top = Math.min(...chips.map((el) => el.getBoundingClientRect().top));
      return { count: chips.length, top, anchorTop: anchor?.getBoundingClientRect().top ?? null, height: window.innerHeight };
    }, below);
    if (width < 720) await toView(page, 'month');
    else await page.evaluate(() => /** @type {any} */ (window).__page.update({ path: '/schedule/month' }));
    await page.waitForSelector('.sv-month');
    let found = await place('.sv-month');
    assert.ok(found.count >= 2, `Monat: Personen da bei ${width}px`);
    assert.ok(found.top < found.height, `Monat: Personen im ersten Bild (${found.top} < ${found.height})`);
    assert.ok(found.top < found.anchorTop, `Monat: Personen ueber dem Monatsraster (${found.top} < ${found.anchorTop})`);
    await page.evaluate(() => /** @type {any} */ (window).__page.update({ path: '/schedule/statistics' }));
    await page.waitForSelector('[data-action="stats-who"]');
    found = await place('.schedule-stat-metrics, .schedule-stat-people-cards, .schedule-stat-card');
    // Statistics: one button in the head names the person, as elsewhere.
    assert.equal(found.count, 1, `Statistik: Personenwahl da bei ${width}px`);
    assert.ok(found.top < found.height, `Statistik: Personenwahl im ersten Bild`);
    if (found.anchorTop != null) assert.ok(found.top < found.anchorTop, 'Statistik: Personenwahl ueber den Kennzahlen');
  }, { width }));
}

// "Notiz" auf einem Rotationstag oeffnete das Formular auf "Freier Tag"; Speichern loeschte die Schicht.
test('Notiz behaelt die Schicht des Tages; ein Stundenplan-Tag mit zwei Eintraegen bietet keine Notiz an', async () => {
  await withSheet('2026-12-07', async (/** @type {any} */ page) => {
    await page.type('.day-sheet [name="note"]', 'Tausch');
    await tap(page, '.day-sheet [data-note-save]');
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
    const put = calls.find((c) => c[0] === 'PUT' && c[1] === '/days/2026-12-07')?.[2].main;
    assert.deepEqual([put?.shift_type_id, put?.note, put?.field_values], [1, 'Tausch', { 9: 'R3' }], 'Schicht und Feldwert des Tages werden mitgespeichert');
  });
  await withSheet('2026-12-08', async (/** @type {any} */ page) => {
    assert.equal(await page.$('.day-sheet [name="note"]'), null, 'eine Ausnahme kann nicht beide Eintraege halten');
    assert.ok(await page.$('.day-sheet [data-panel="extra"]'), 'die uebrigen Aktionen bleiben');
  });
});

// Enter ruft den Absenden-Knopf per click() an der Modal-Sperre vorbei, ein Doppelklick ebenso - zwei Zusatzschichten
// oder Schichtarten waren die Folge. Hier wird zweimal in Folge abgesendet, waehrend die erste Anfrage noch laeuft.
test('zweimal Absenden schreibt einmal - Zusatzschicht und Schichtart', async () => {
  await withSheet('2026-12-07', async (/** @type {any} */ page) => {
    await tap(page, '[data-panel="extra"]');
    await page.waitForSelector('#schedule-create-form');
    await page.evaluate(() => { const form = document.getElementById('schedule-create-form'); /** @type {any} */ (form).requestSubmit(); /** @type {any} */ (form).requestSubmit(); });
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
    assert.equal(calls.filter((c) => c[1] === '/extras').length, 1, 'eine Zusatzschicht, nicht zwei');
  });
  await withSheet('2026-12-07', async (/** @type {any} */ page) => {
    await page.evaluate(() => /** @type {any} */ (window).__page.__test.openTypeDialogForTest?.() ?? import(/** @type {string} */ ('/pages/schedule/type-dialog.js')).then((m) => m.openTypeDialog()));
    await page.waitForSelector('form[data-form="shift-create"]');
    await page.$eval('form[data-form="shift-create"] [name="name"]', (/** @type {any} */ el) => { el.value = 'Spaet'; });
    await page.evaluate(() => { const form = document.querySelector('form[data-form="shift-create"]'); /** @type {any} */ (form).requestSubmit(); /** @type {any} */ (form).requestSubmit(); });
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
    assert.equal(calls.filter((c) => c[1] === '/shift-types').length, 1, 'eine Schichtart, nicht zwei');
  });
});

// (Rotation und eigenes Feld): derselbe Doppelabsender fuer die beiden uebrigen Speicherwege.
test('zweimal Absenden schreibt einmal - Rotation und eigenes Feld', async () => {
  await withSheet('2026-12-07', async (/** @type {any} */ page) => {
    await page.keyboard.press('Escape');
    await page.evaluate(() => /** @type {any} */ (window).__shared.openDialog('pattern-edit', null, { userId: 1 }));
    await page.waitForSelector('.rotation-form');
    await page.$eval('.rotation-form [name="name"]', (/** @type {any} */ el) => { el.value = 'Doppelt'; });
    await page.evaluate(() => { const form = document.querySelector('.rotation-form'); /** @type {any} */ (form).requestSubmit(); /** @type {any} */ (form).requestSubmit(); });
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
    assert.equal(calls.filter((c) => c[0] === 'POST' && c[1] === '/patterns').length, 1, 'eine Rotation, nicht zwei');
  });
  await withSheet('2026-12-07', async (/** @type {any} */ page) => {
    await page.keyboard.press('Escape');
    await page.evaluate(() => /** @type {any} */ (window).__shared.openDialog('custom-field'));
    await page.waitForSelector('#schedule-custom-field-form');
    await page.$eval('#schedule-custom-field-form [name="name"]', (/** @type {any} */ el) => { el.value = 'Station'; });
    await page.evaluate(() => { const form = document.getElementById('schedule-custom-field-form'); /** @type {any} */ (form).requestSubmit(); /** @type {any} */ (form).requestSubmit(); });
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
    assert.equal(calls.filter((c) => c[1] === '/custom-fields').length, 1, 'ein Feld, nicht zwei');
  });
});

// Stundenplan, Entscheidung 3: ein Tipp auf einen Typ ersetzt ALLE Eintraege des Tages - bei zwei oder mehr fragt er vorher, nennt die
// Zahl und schreibt erst nach der Bestaetigung; ein Tag mit einem Eintrag aendert sich sofort.
test('quick change on a multi-entry day asks first (cancel writes nothing, confirm writes once, Undo clears the override)', async () => {
  await withSheet('2026-12-08', async (/** @type {any} */ page) => {
    await page.click('[data-panel="change"][data-type-id="2"]');
    await page.waitForFunction(() => [...document.querySelectorAll('.modal-panel')].some((p) => /Replaces all 2 entries of this day with/.test(p.textContent)));
    await answer(page, 'Cancel');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(calls.filter((c) => c[0] === 'PUT'), [], 'Abbrechen schreibt nichts');
    assert.ok(await page.$('.day-sheet'), 'das Blatt kommt zurueck');
    await page.click('[data-panel="change"][data-type-id="2"]');
    await answer(page, 'Replace');
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1 && typeof /** @type {any} */ (window).__undo === 'function');
    assert.deepEqual(calls.filter((c) => c[0] === 'PUT').map((c) => [c[1], c[2].main.shift_type_id]), [['/days/2026-12-08', 2]], 'nach der Bestaetigung ein Schreibvorgang');
    await page.evaluate(() => /** @type {any} */ (window).__undo());
    await page.waitForFunction(() => true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(calls.filter((c) => c[0] === 'PUT').at(-1)[2].main, null, 'Rueckgaengig nimmt die Ausnahme weg: alle Eintraege der Rotation sind wieder da');
  });
  await withSheet('2026-12-07', async (/** @type {any} */ page) => {
    await page.click('[data-panel="change"][data-type-id="2"]');
    await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
    assert.equal(calls.filter((c) => c[0] === 'PUT').length, 1, 'ein Tag mit einem Eintrag: sofort, ohne Rueckfrage');
  });
});

// "+ Eintrag" auf dem Plan von Sam waehlte mich vor, waehrend derselbe Bildschirm Sam zeigte.
test('"+ Eintrag" traegt die Person vor, deren Plan offen steht', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await toView(page, 'week');
  await tap(page, '.sv-people__one[data-id="2"]');
  await page.waitForSelector('.sv-people__one.is-only[data-id="2"]');
  await tap(page, '#schedule-fab');
  await page.waitForSelector('[data-choice="day"]');
  await tap(page, '[data-choice="day"]');
  await page.waitForSelector('.day-sheet');
  assert.equal(await page.$eval('.day-sheet', (/** @type {any} */ el) => el.dataset.userId), '2');
}));

// Ein Tipp ueber einen Override mit Notiz darf sie nicht still verlieren.
test('ein Tipp ueber einen Override mit Notiz behaelt die Notiz, Rueckgaengig stellt den alten Tag her', () => withSheet('2026-12-07', async (/** @type {any} */ page) => {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.day-sheet'));
  storedOverrides = [{ id: 5, user_id: 1, date_key: '2026-12-07', shift_type_id: 1, note: 'Tausch mit Kim', field_values: {} }];
  await page.evaluate((/** @type {any} */ rows) => {
    const state = /** @type {any} */ (window).__shared.state;
    /** @type {any} */ (window).__shared.setState({ ...state, overrides: rows });
    return /** @type {any} */ (window).__open('2026-12-07');
  }, storedOverrides);
  await page.waitForSelector('.day-sheet [data-panel="change"][data-type-id="2"]');
  // Die Notiz der Karte kommt aus den Eintraegen; das Feld traegt sie erst, wenn der Eintrag sie hat.
  await page.$eval('.day-sheet [name="note"]', (/** @type {any} */ el) => { el.value = 'Tausch mit Kim'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await tap(page, '.day-sheet [data-panel="change"][data-type-id="2"]');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1 && typeof /** @type {any} */ (window).__undo === 'function');
  assert.equal(calls.find((c) => c[0] === 'PUT')[2].main.note, 'Tausch mit Kim');
  await page.evaluate(() => /** @type {any} */ (window).__undo());
  await pause(300);
  const restored = calls.filter((c) => c[0] === 'PUT').at(-1);
  assert.deepEqual([restored[1], restored[2].main.shift_type_id, restored[2].main.note], ['/days/2026-12-07', 1, 'Tausch mit Kim']);
  storedOverrides = [];
}));

// Ein aelterer, spaeter eintreffender Ladevorgang ueberschrieb den juengeren (kein Request-Zaehler in load()).
test('die juengere Antwort gewinnt, auch wenn die aeltere spaeter eintrifft', () => withSheet('2026-12-07', async (/** @type {any} */ page) => {
  await page.keyboard.press('Escape');
  raceLoads = true;
  loads.extras = 0;
  await page.evaluate(async () => {
    const first = /** @type {any} */ (window).__shared.requestReload(); // langsam, alter Stand
    await new Promise((r) => setTimeout(r, 50));
    const second = /** @type {any} */ (window).__shared.requestReload(); // schnell, neuer Stand
    await Promise.all([first, second]);
  });
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__shared.state.extras.length), EXTRAS.length, 'der neue Stand steht, der alte hat ihn nicht ueberschrieben');
}));

// x4: gelang das Loeschen und scheiterte danach nur das Neuladen, stand "Geloescht." da, waehrend die Zusatzschicht noch in der Liste stand.
test('x4: Loeschen gelungen, Neuladen gescheitert: EIN Toast sagt, dass die Ansicht nicht aktuell ist', () => withSheet('2026-12-20', async (/** @type {any} */ page) => {
  failLoad = true;
  await page.click('[data-panel="extra-delete"]');
  await answer(page, 'Delete');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1);
  const [[message, tone]] = await page.evaluate(() => /** @type {any} */ (window).__toasts);
  assert.deepEqual(calls.map((c) => c.join(' ')), ['DELETE /extras/20']);
  assert.notEqual(message, 'Deleted.', 'nicht das nackte "Geloescht."');
  assert.match(message, /view could not be refreshed/);
  assert.equal(tone, 'warning');
}));

// R3-m9: "+ Eintrag" oeffnete den laufenden Monat und heute, auch wenn ein anderer Zeitraum offen steht.
test('R3-m9: "+ Eintrag" nimmt den angesehenen Monat', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await toView(page, 'month');
  for (let i = 0; i < 2; i += 1) { await tap(page, '[data-action="sv-step"][data-direction="next"]'); await pause(); }
  await tap(page, '#schedule-fab');
  await page.waitForSelector('[data-choice="month"]');
  await tap(page, '[data-choice="month"]');
  await page.waitForSelector('.sv-fill [data-date]');
  const first = await page.$eval('.sv-fill [data-date]:not(.is-outside)', (/** @type {any} */ el) => el.dataset.date);
  const expected = await page.evaluate(async () => { const { todayKey } = await import(/** @type {string} */ ('/shared/date.js')); const [y, m] = todayKey().split('-').map(Number); const month = String(((m + 1) % 12) + 1).padStart(2, '0'); return `${y + Math.floor((m + 1) / 12)}-${month}-01`; });
  assert.equal(first, expected, 'der angesehene Monat, nicht der laufende');
}));

test('"+ Eintrag" in der Woche: der Tag liegt in der angesehenen Woche', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await toView(page, 'week');
  for (let i = 0; i < 3; i += 1) { await tap(page, '[data-action="sv-step"][data-direction="next"]'); await pause(); }
  await tap(page, '#schedule-fab');
  await page.waitForSelector('[data-choice="day"]');
  await tap(page, '[data-choice="day"]');
  await page.waitForSelector('.day-sheet');
  const expected = await page.evaluate(async () => { const { todayKey, addLocalDays } = await import(/** @type {string} */ ('/shared/date.js')); return addLocalDays(todayKey(), 21); });
  assert.equal(await page.$eval('.day-sheet', (/** @type {any} */ el) => el.dataset.date), expected);
}));

// Review: die Spanne eines Stundenplan-Tags wird nie gekuerzt - die Zeit ist der Zweck der Zelle. Sie darf umbrechen, nicht ueberlaufen.
for (const [width, twelveHour] of /** @type {[number, boolean?][]} */ ([[390], [1024], [1280], [1440], [1024, true], [1280, true]])) {
  test(`Woche: the span of a timetable cell is not clipped at ${width}px${twelveHour ? ' in 12-hour time' : ''}`, () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
    timetable = true;
    await page.keyboard.press('Escape');
    // Die Seitenleiste der App nimmt dem Inhalt 240 px: nur so ist die Zelle so schmal wie in der echten Seite.
    if (width >= 1024) await page.evaluate(() => { /** @type {any} */ (document.getElementById('c')).style.marginInlineStart = '240px'; });
    await page.evaluate(() => /** @type {any} */ (window).__page.update({ path: '/schedule/week' }));
    await page.waitForSelector('.sv-week .sv-cell__time');
    const result = await page.evaluate(() => [...document.querySelectorAll('.sv-week .sv-cell[data-user="2"] .sv-cell__time')].map((span) => {
      const cell = /** @type {any} */ (span.closest('button')).getBoundingClientRect();
      const rect = span.getBoundingClientRect();
      return { text: span.textContent, clipped: span.scrollWidth > span.clientWidth + 0.5 || rect.right > cell.right + 0.5 || rect.left < cell.left - 0.5 || rect.bottom > cell.bottom + 0.5 };
    }));
    assert.ok(result.length >= 5, 'the timetable days stand in the week');
    assert.deepEqual(result.filter((/** @type {any} */ r) => r.clipped), [], `no span is clipped (${result[0].text})`);
    assert.match(result[0].text, twelveHour ? /^8 AM[\u2013-]1:20 PM$/ : /^8[\u2013-]13:20$/, 'the whole span stands there');
  }, { width, twelveHour }));
}

// Die Feldzeile im Schichtart-Dialog - der Name wird nie gekuerzt oder vom Schalter ueberdeckt, schmal hat er eine eigene Zeile.
for (const locale of ['de', 'pt']) {
  for (const width of [390, 768, 1440]) {
    test(`Schichtart-Dialog: the field row keeps its name whole and clear of the toggle at ${width}px in ${locale}`, () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
      await page.keyboard.press('Escape');
      await page.evaluate(async () => {
        const { openTypeDialog } = await import(/** @type {string} */ ('/pages/schedule/type-dialog.js'));
        /** @type {any} */ (window).__shared.state.customFields = [{ id: 70, name: 'Raum' }, { id: 71, name: 'Klassenarbeit am Nachmittag' }];
        openTypeDialog({ id: 50, name: '1. Stunde', short_code: '1', color: '#0e7490', start_time: '08:00', end_time: '08:45', fields: [{ id: 70, name: 'Raum', position: 0, show_in_overlay: 1 }, { id: 71, name: 'Klassenarbeit am Nachmittag', position: 1, show_in_overlay: 0 }] });
      });
      await page.waitForSelector('.schedule-type-field-row');
      const rows = await page.evaluate(() => [...document.querySelectorAll('.schedule-type-field-row')].map((row) => {
        const box = (/** @type {any} */ el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width }; };
        const name = row.querySelector('.schedule-type-field-row__name');
        return { text: /** @type {any} */ (name).textContent, name: box(name), row: box(row), overlay: box(row.querySelector('.schedule-type-field-row__overlay')), buttons: [...row.querySelectorAll(':scope > .btn, :scope > .row-action, :scope > [data-action]')].map(box), clipped: /** @type {any} */ (name).scrollWidth > /** @type {any} */ (name).clientWidth + 0.5 || /** @type {any} */ (name).scrollHeight > /** @type {any} */ (name).clientHeight + 0.5, ellipsis: getComputedStyle(/** @type {any} */ (name)).textOverflow };
      }));
      const apart = (/** @type {any} */ a, /** @type {any} */ b) => a.r <= b.l + 0.5 || b.r <= a.l + 0.5 || a.b <= b.t + 0.5 || b.b <= a.t + 0.5;
      for (const row of rows) {
        assert.equal(row.clipped, false, `${row.text} is not clipped`);
        assert.notEqual(row.ellipsis, 'ellipsis');
        assert.ok(apart(row.name, row.overlay), `${row.text}: the toggle does not overlap the name`);
        assert.equal(row.buttons.length, 3, `${row.text}: up, down, remove`);
        assert.ok(row.buttons.every((/** @type {any} */ button) => apart(row.name, button)), `${row.text}: the buttons do not overlap the name`);
        // Upstream's #3314 layout (kept by the port) has no fixed minimum width, so a short name may sit below 100px.
        assert.ok(row.name.w >= 70, `${row.text}: the name keeps a usable width (${row.name.w})`);
        if (width === 390) assert.ok(row.overlay.t >= row.name.b - 0.5 && row.buttons.every((/** @type {any} */ button) => button.t >= row.name.b - 0.5), `${row.text}: toggle and buttons sit below the name on a phone`);
      }
    }, { width, locale }));
  }
}

// "Notiz & Felder" schreibt einen Wert OHNE die Rueckfrage "Diesen Zeitraum fuellen?" - und die Felder stehen vor der Notiz.
const fieldsBeforeNote = (/** @type {any} */ page, /** @type {any} */ formSelector) => page.$eval(formSelector, (/** @type {any} */ form) => {
  const fields = form.querySelector('[data-day-row-fields]');
  const note = form.querySelector('[name="note"]');
  return Boolean(fields && note && (fields.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING));
});

test('a field value of the day saves without a confirm; the fields come before the note', () => withSheet('2026-12-07', async (/** @type {any} */ page) => {
  const before = await page.$eval('.day-sheet', (/** @type {any} */ sheet) => Boolean(sheet.querySelector('[data-panel="field-other"]').compareDocumentPosition(sheet.querySelector('[name="note"]')) & Node.DOCUMENT_POSITION_FOLLOWING));
  assert.equal(before, true, 'fields before the note');
  await tap(page, '.day-sheet [data-panel="field-other"][data-field="9"]');
  await page.waitForSelector('.day-sheet [data-form="field"] input');
  await page.$eval('.day-sheet [data-form="field"] input', (/** @type {any} */ el) => { el.value = 'R7'; });
  await page.evaluate(() => /** @type {any} */ (document.querySelector('.day-sheet [data-form="field"]')).requestSubmit());
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1, { timeout: 4000 });
  assert.equal(await page.$$eval('.modal-panel', (/** @type {any} */ list) => list.some((/** @type {any} */ el) => /Delete|Replace/.test(el.textContent))), false, 'no confirm was shown');
  assert.deepEqual(calls.filter((c) => c[0] === 'PUT').map((c) => [c[1], c[2].main.shift_type_id, c[2].main.field_values]), [['/days/2026-12-07', 1, { 9: 'R7' }]]);
}));

test('the extra edit form puts the fields before the note', () => withSheet('2026-12-25', async (/** @type {any} */ page) => {
  await page.click('[data-panel="extra-edit"]');
  await page.waitForSelector('form[data-form="extra-edit-range"] [data-day-row-fields]');
  assert.equal(await fieldsBeforeNote(page, 'form[data-form="extra-edit-range"]'), true, 'extra edit: fields before the note');
}));

// ---------------------------------------------------------------------------
// Tag und Monat auf dem Telefon - feste Uhr Mo 30.11.2026 09:58.
// ---------------------------------------------------------------------------
const NOW_FIXED = '2026-11-30T09:58:00Z';

test('Tag: on a phone the list stands by default, with the strip, a row per person and the running lesson', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await toView(page, 'day');
  await toToday(page);
  await page.waitForSelector('.sv-lesson.is-now');
  assert.equal(await page.$eval('.sv-mode .is-active', (/** @type {any} */ el) => el.dataset.mode), 'list');
  assert.equal(await page.$$eval('.sv-strip__day', (/** @type {any} */ list) => list.length), 7);
  const sam = await page.$eval('.sv-list [data-user="2"][data-date="2026-11-30"]', (/** @type {any} */ el) => el.textContent.replace(/\s+/g, ' '));
  assert.match(sam, /Englisch[^]*R7/, 'Sam: now Englisch, room R7');
  assert.equal(await page.$$eval('.sv-lesson', (/** @type {any} */ list) => list.length), 6, 'six lessons in the list');
  assert.equal(await page.$$eval('.sv-lesson.is-now', (/** @type {any} */ list) => list.length), 1, 'one running lesson');
  // Nichts abgeschnitten: Fach und Raum stehen in ihren Zeilen.
  assert.equal(await page.$$eval('.sv-lesson__name', (/** @type {any} */ list) => list.some((/** @type {any} */ el) => el.scrollWidth > el.clientWidth + 0.5)), false, 'no name is clipped');
  await tap(page, '.sv-list [data-user="2"][data-date="2026-11-30"]');
  await page.waitForSelector('.day-sheet');
}, { clock: /** @type {any} */ (NOW_FIXED), plan: /** @type {any} */ ('today') }));

test('Tag: a stored timeline choice wins; away from today the now line is gone', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await toView(page, 'day');
  await toToday(page);
  await page.waitForSelector('.sv-timeline .sv-nowline');
  assert.equal(await page.$('.sv-list'), null, 'the stored choice is not overridden by the phone default');
  await tap(page, '[data-action="sv-step"][data-direction="next"]');
  await page.waitForFunction(() => !document.querySelector('.sv-nowline'));
  assert.ok(await page.$('.sv-timeline .sv-block'), 'tomorrow has its blocks');
  assert.equal(await page.evaluate(() => localStorage.getItem('yuvomi:schedule:day:mode:1')), 'timeline', 'the choice is remembered');
}, { clock: /** @type {any} */ (NOW_FIXED), plan: /** @type {any} */ ('today'), dayMode: /** @type {any} */ ('timeline') }));

test('Monat at 390px: no word of a single person\'s cells is cut off, the subject stays in the screen-reader name', () => withSheet('2026-12-03', async (/** @type {any} */ page) => {
  await toView(page, 'month');
  await tap(page, '.sv-people__one[data-id="2"]');
  await page.waitForSelector('.sv-month--single .sv-month__word');
  const result = await page.evaluate(() => ({
    words: [...document.querySelectorAll('.sv-month--single .sv-month__word')].map((el) => ({ text: el.textContent, clipped: el.scrollWidth > el.clientWidth + 0.5 })),
    name: document.querySelector('.sv-month__day[data-date="2026-11-30"]')?.getAttribute('aria-label') ?? '',
  }));
  assert.deepEqual(result.words.filter((/** @type {any} */ word) => word.clipped), [], 'no clipped word');
  assert.match(result.name, /Mathe/, 'the screen-reader name keeps the subject');
}, { clock: /** @type {any} */ (NOW_FIXED), plan: /** @type {any} */ ('today') }));
