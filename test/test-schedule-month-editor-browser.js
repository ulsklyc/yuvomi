/**
 * Browser-Sonde des Monats-Fuellens in "Monat" (public/pages/schedule/fill.ts): die
 * Verdrahtung, die kein Unit-Test sieht - Moduswechsel, Pinsel, Malen, Tastatur,
 * Speichern (ein Bulk-PUT, Neuladen + Neuzeichnen der Seite, Toast), Teilfehler,
 * Verwerfen-Wacht. Echter Chromium gegen die echte Seite aus public/, die API ist
 * ein Stub (kein Server-Zustand noetig).
 * Ausfuehren: npm run test:schedule-month-editor-browser
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';

const { default: express } = await import(/** @type {string} */ ('express'));

const PUBLIC = fileURLToPath(new URL('../dist', import.meta.url));

const TYPES = [
  { id: 1, name: 'Early', short_code: 'E', start_time: '06:00', end_time: '14:00', color: '#0891B2' },
  { id: 2, name: 'Late', short_code: 'L', start_time: '14:00', end_time: '22:00', color: '#D946EF' },
  { id: 3, name: 'Vacation', short_code: 'V', start_time: null, end_time: null, color: '#78808C' },
  { id: 4, name: 'Day', short_code: 'D', start_time: '08:00', end_time: '16:00', color: '#16A34A' },
];
const /** @type {any[]} */ writes = [];
let /** @type {any} */ failUser = null;
let slowSave = false;
let failReload = false;
let loads = 0;
let /** @type {any} */ server;
let /** @type {any} */ baseUrl;
let /** @type {any} */ browser;

before(async () => {
  const app = express();
  app.use(express.json());
  const people = [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Sam' }];
  app.get('/api/v1/auth/users', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: people }));
  // Die Schichtarten holt nur das volle Laden der Seite: daran zaehlt und scheitert das Neuladen.
  app.get('/api/v1/schedule/shift-types', (/** @type {any} */ _req, /** @type {any} */ res) => { loads += 1; if (failReload) return res.status(500).json({ error: 'offline', code: 500 }); res.json({ data: TYPES }); });
  app.get('/api/v1/schedule/household-members', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: people }));
  app.get('/api/v1/schedule/entries', (/** @type {any} */ req, /** @type {any} */ res) => res.json({ data: { entries: Number(req.query.user_id ?? 1) === 1
    ? [{ user_id: 1, date_key: '2026-12-02', source: 'override', shift_type_id: 2, note: null, field_values: {} },
      { user_id: 1, date_key: '2026-12-03', source: 'override', shift_type_id: 1, note: null, field_values: { 5: 'Station 3' } },
      { user_id: 1, date_key: '2026-12-04', source: 'override', shift_type_id: 1, note: 'Tausch mit Kim', field_values: {} },
      // Eine Zusatzschicht und ein Stundenplan-Tag mit zwei Zeilen: die Zaehler der Pinsel muessen beides mitzaehlen.
      { user_id: 1, date_key: '2026-12-10', source: 'extra', shift_type_id: 1, note: null, field_values: {} },
      { user_id: 1, date_key: '2026-12-11', source: 'pattern', shift_type_id: 1, note: null, field_values: {} },
      { user_id: 1, date_key: '2026-12-11', source: 'pattern', shift_type_id: 2, note: null, field_values: {} },
      // Der 30.11. steht als Randtag im Dezember-Raster: Notiz und Zusatzschicht dort bleiben unsichtbar.
      { user_id: 1, date_key: '2026-11-30', source: 'override', shift_type_id: 1, note: 'Randtag', field_values: {} },
      { user_id: 1, date_key: '2026-11-30', source: 'extra', shift_type_id: 2, note: null, field_values: {} }] : [], warnings: [] } }));
  app.put('/api/v1/schedule/overrides/bulk', async (/** @type {any} */ req, /** @type {any} */ res) => {
    writes.push(req.body);
    if (slowSave) await new Promise((resolve) => setTimeout(resolve, 600));
    if (failUser === req.body.user_id) return res.status(500).json({ error: 'boom', code: 500 });
    res.json({ data: { written: req.body.days.length, cleared: req.body.clear.length } });
  });
  app.use('/api/v1', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [] }));
  app.get('/__fill-probe.html', (/** @type {any} */ _req, /** @type {any} */ res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">${['tokens', 'layout', 'typography', 'panel', 'schedule'].map((name) => `<link rel="stylesheet" href="/styles/${name}.css">`).join('')}</head>
<body><main id="c"></main><div id="toast-container-polite" aria-live="polite"></div><div id="toast-container-assertive" aria-live="assertive"></div><script type="module">
  import { initI18n } from '/i18n.js';
  import { setPermissions } from '/permissions.js';
  await initI18n();
  setPermissions({ admin: true, modules: { schedule: 'write' }, widgets: {}, capabilities: {} });
  const shared = await import('/pages/schedule/shared.js');
  const page = await import('/pages/schedule/index.js');
  await page.render(document.getElementById('c'), { user: { id: 1, role: 'admin' } });
  await page.update({ path: '/schedule/month' });
  window.__toasts = [];
  // Die App haelt EINEN Rueckmelde-Toast: ein neuer ersetzt den alten, der Fake bildet das nach.
  window.yuvomi = { showToast: (message, tone) => { window.__toasts = [[message, tone]]; } };
  // The page's toast (utils/toast-show.ts) draws itself into the page instead of calling window.yuvomi.showToast: record those too.
  new MutationObserver((records) => {
    for (const node of records.flatMap((record) => [...record.addedNodes])) {
      const toast = node.nodeType === 1 && (node.matches('.toast') ? node : node.querySelector('.toast'));
      if (!toast) continue;
      window.__toasts = [[toast.querySelector('span').textContent, /toast--([a-z]+)/.exec(toast.className)?.[1]]];
    }
  }).observe(document.body, { childList: true, subtree: true });
  window.__open = (options) => shared.openDialog('fill', options);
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

async function withProbe(/** @type {any} */ probe) {
  writes.length = 0;
  failUser = null;
  failReload = false;
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('yuvomi-locale', 'en');
    for (const key of ['view', 'day:mode', 'overview:people']) localStorage.removeItem(`yuvomi:schedule:${key}:1`);
  });
  const /** @type {any[]} */ errors = [];
  page.on('pageerror', (/** @type {any} */ err) => errors.push(err.message));
  try {
    await page.goto(`${baseUrl}/__fill-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true);
    await probe(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function withFill(/** @type {any} */ probe) {
  await withProbe(async (/** @type {any} */ page) => {
    await page.evaluate(() => /** @type {any} */ (window).__open({ userId: 1, month: '2026-12' }));
    await page.waitForSelector('.sv-fill [data-date="2026-12-08"]');
    loads = 0;
    await probe(page);
  });
}

const cell = (/** @type {any} */ day) => `.sv-fill [data-date="${day}"]`;
/** Die ungespeicherten Tage der gezeigten Person. */
const pendingCount = (/** @type {any} */ page) => page.$$eval('.sv-fill .is-pending', (/** @type {any} */ list) => list.length);
const text = (/** @type {any} */ page, /** @type {any} */ selector) => page.$eval(selector, (/** @type {any} */ el) => el.textContent.trim());
const focusedDay = (/** @type {any} */ page) => page.evaluate(() => /** @type {any} */ (document.activeElement)?.dataset?.date ?? null);
const closed = (/** @type {any} */ page) => page.waitForFunction(() => !document.querySelector('.sv-fill') && !document.querySelector('.sv-fill__bar'));
/** Zu einer anderen Person wechseln und auf deren Raster warten. */
const person = async (/** @type {any} */ page, /** @type {any} */ id) => {
  await page.click(`[data-fill-person="${id}"]`);
  await page.waitForSelector(`[data-fill-person="${id}"][aria-pressed="true"]`);
};
const save = '[data-fill="save"]';

test('Palette: Einrichten-Reihenfolge (mit Uhrzeit nach Beginn, dann ganztaegig), Ziffern an den Pinseln', () => withFill(async (/** @type {any} */ page) => {
  const brushes = await page.$$eval('[data-brush]', (/** @type {any} */ list) => list.map((/** @type {any} */ el) => [el.dataset.brush, el.querySelector('.sv-brush__key')?.textContent ?? '']));
  // "Free" and "clear" stand first; the number keys still follow the order of the shift types.
  assert.deepEqual(brushes, [['free', '0'], ['clear', ''], ['type:1', '1'], ['type:4', '2'], ['type:2', '3'], ['type:3', '4']]);
}));

test('Sofort "Cancel" nach dem Beginnen fragt nicht nach "Aenderungen verwerfen" (Dirty-Basis stimmt)', () => withFill(async (/** @type {any} */ page) => {
  assert.equal(await pendingCount(page), 0);
  await page.click('[data-fill="cancel"]');
  await closed(page);
  assert.equal(await page.$('.modal-panel'), null);
}));

test('Moduswechsel und Pinsel: Segment, Hinweis und aria-pressed folgen', () => withFill(async (/** @type {any} */ page) => {
  assert.equal(await page.$eval('[data-mode="paint"]', (/** @type {any} */ el) => el.classList.contains('is-active')), true);
  await page.click('[data-brush="type:2"]');
  assert.equal(await page.$eval('[data-brush="type:2"]', (/** @type {any} */ el) => el.getAttribute('aria-pressed')), 'true');
  const paintHint = await text(page, '[data-hint]');
  await page.click('[data-mode="sequence"]');
  assert.equal(await page.$eval('[data-mode="sequence"]', (/** @type {any} */ el) => el.classList.contains('is-active')), true);
  assert.notEqual(await text(page, '[data-hint]'), paintHint);
  assert.equal(await page.$eval('[data-brush="type:2"]', (/** @type {any} */ el) => el.getAttribute('aria-pressed')), 'false', 'in Tag fuer Tag ist kein Pinsel gewaehlt');
}));

test('Malen: Pinsel, Tag antippen; gleicher Wert wie gespeichert tut nichts; Ctrl+Z nimmt zurueck', () => withFill(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08'));
  assert.equal(await pendingCount(page), 1);
  assert.match(await text(page, '[data-summary]'), /Unsaved: 1\b/);
  await page.click('[data-brush="type:2"]');
  await page.click(cell('2026-12-02')); // schon als Late gespeichert
  assert.equal(await pendingCount(page), 1);
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  assert.equal(await pendingCount(page), 0);
}));

test('Tag fuer Tag: Pinsel fuellt den Cursor-Tag und rueckt weiter', () => withFill(async (/** @type {any} */ page) => {
  await page.click('[data-mode="sequence"]');
  await page.click(cell('2026-12-08'));
  await page.click('[data-brush="type:1"]');
  await page.click('[data-brush="free"]');
  assert.equal(await pendingCount(page), 2);
  assert.match(await page.$eval(cell('2026-12-09'), (/** @type {any} */ el) => el.getAttribute('aria-label')), /Free day/);
  assert.equal(await page.$eval(cell('2026-12-10'), (/** @type {any} */ el) => el.classList.contains('is-next')), true);
}));

test('Tastatur: 1-9 setzt die Schicht und rueckt den Fokus, 0 frei, Backspace verwirft', () => withFill(async (/** @type {any} */ page) => {
  await page.focus(cell('2026-12-21'));
  await page.keyboard.press('1');
  assert.equal(await focusedDay(page), '2026-12-22');
  await page.keyboard.press('0');
  assert.equal(await pendingCount(page), 2);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  assert.equal(await pendingCount(page), 1, 'Leeren eines ungespeicherten Tags nimmt ihn wieder heraus');
}));

test('Nach einer Mausgeste, die auf einem anderen Tag endet, malt das naechste Enter auf der Tastatur', () => withFill(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  const centre = async (/** @type {any} */ day) => { const b = await (await page.$(cell(day))).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const [x1, y1] = await centre('2026-12-08');
  const [x2, y2] = await centre('2026-12-09');
  await page.mouse.move(x1, y1); await page.mouse.down(); await page.mouse.move(x2, y2, { steps: 4 }); await page.mouse.up();
  assert.equal(await pendingCount(page), 2, 'der Zug malt beide Tage');
  await page.focus(cell('2026-12-15'));
  await page.keyboard.press('Enter');
  assert.equal(await pendingCount(page), 3, 'das erste Enter wird nicht verschluckt');
}));

test('Speichern: EIN Bulk-PUT, Seite neu geladen UND neu gezeichnet, Toast mit Zahl, das Fuellen endet', () => withFill(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08')); await page.click(cell('2026-12-09'));
  await page.click('[data-brush="free"]');
  await page.click(cell('2026-12-10'));
  await page.click('[data-brush="clear"]');
  await page.click(cell('2026-12-02'));
  await page.click(save);
  await closed(page);
  assert.deepEqual(writes, [{ user_id: 1, days: [{ date_key: '2026-12-08', shift_type_id: 1 }, { date_key: '2026-12-09', shift_type_id: 1 }, { date_key: '2026-12-10', shift_type_id: null }], clear: ['2026-12-02'] }]);
  assert.equal(loads, 1, 'die Seite wurde neu geladen');
  assert.ok(await page.$('.sv-month [data-action="sv-month-day"]'), 'und der Monat neu gezeichnet');
  // The toast offers undo, which gives it no success tone.
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts), [['4 days saved', null]]);
}));

test('Speichern ohne Aenderung beendet nur, ohne Anfrage', () => withFill(async (/** @type {any} */ page) => {
  await page.click(save);
  await closed(page);
  assert.deepEqual(writes, []);
}));

test('Verwerfen-Wacht: "Cancel" mit ungespeicherten Tagen fragt, "Discard" beendet, die Frage haelt das Fuellen offen', () => withFill(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08'));
  await page.click('[data-fill="cancel"]');
  await page.waitForSelector('.modal-panel .btn--danger');
  assert.ok(await page.$('.sv-fill'), 'das Raster steht noch');
  // Rueckfragen nehmen 350 ms lang keinen Zeigerklick an (POINTER_DEAD_TIME_MS).
  await new Promise((resolve) => setTimeout(resolve, 500));
  await page.click('.modal-panel .btn--danger');
  await closed(page);
  assert.deepEqual(writes, []);
}));

test('Teilfehler: die Gespeicherte verlaesst den Ungespeichert-Stand, die Zeile oben zaehlt den Rest, der Toast nennt beide', () => withFill(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08'));
  await person(page, 2);
  await page.click('[data-brush="type:2"]');
  await page.click(cell('2026-12-09'));
  await person(page, 1);
  failUser = 2;
  await page.click(save);
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1 && /** @type {any} */ (window).__toasts[0][1] === 'danger');
  const toasts = await page.evaluate(() => /** @type {any} */ (window).__toasts);
  assert.match(toasts[0][0], /Alex/, 'ein Toast nennt, wer gespeichert ist');
  assert.match(toasts[0][0], /Sam/, 'und wer offen bleibt');
  await page.waitForFunction(() => { const button = /** @type {any} */ (document.querySelector('[data-fill="save"]')); return button && !button.disabled; });
  assert.ok(await page.$('.sv-fill'), 'das Fuellen bleibt fuer den Rest offen');
  assert.equal(loads, 1);
  assert.match(await text(page, '[data-summary]'), /Unsaved: 1\b/, 'Sams Tag zaehlt noch');
  assert.equal(await pendingCount(page), 0, 'Alex ist gespeichert');
  assert.equal(await page.$eval('[data-undo]', (/** @type {any} */ el) => el.disabled), false, 'Sams Strich ist noch rueckgaengig');
  await page.click('[data-undo]');
  await page.waitForSelector('[data-fill-person="2"][aria-pressed="true"]');
  assert.doesNotMatch(await text(page, '[data-summary]'), /Unsaved/);
}));

test('Teilfehler mit gescheitertem Neuladen: EIN Toast nennt die Gespeicherte, den Offenen, den Fehler und das Neuladen', () => withFill(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08'));
  await person(page, 2);
  await page.click('[data-brush="type:2"]');
  await page.click(cell('2026-12-09'));
  await person(page, 1);
  failUser = 2;
  failReload = true;
  await page.click(save);
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1 && /** @type {any} */ (window).__toasts[0][1] === 'danger');
  const [[message, tone]] = await page.evaluate(() => /** @type {any} */ (window).__toasts);
  assert.equal(tone, 'danger', 'der zuletzt gezeigte Toast ist der kombinierte, nicht die Warnung des Neuladens');
  assert.match(message, /Alex/, 'er nennt, wer gespeichert ist');
  assert.match(message, /Sam/, 'wer offen bleibt');
  assert.match(message, /reload|refresh/i, 'und dass das Neuladen scheiterte');
}));

const answer = async (/** @type {any} */ page, /** @type {any} */ label) => {
  await page.waitForSelector('.modal-panel');
  // Rueckfragen nehmen 350 ms lang keinen Zeigerklick an (POINTER_DEAD_TIME_MS).
  await new Promise((resolve) => setTimeout(resolve, 500));
  const clicked = await page.evaluate((/** @type {any} */ text) => {
    const panels = [...document.querySelectorAll('.modal-panel')];
    const button = [.../** @type {any} */ (panels.at(-1)).querySelectorAll('button')].find((b) => b.textContent.trim() === text);
    button?.click();
    return Boolean(button);
  }, label);
  assert.equal(clicked, true, `Knopf "${label}" in der Rueckfrage`);
};

test('Notiz/Feldwerte: Abbrechen schickt nichts und laesst alles ungespeichert, "Save" speichert genau einmal', () => withFill(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:2"]');
  await page.click(cell('2026-12-03')); // Early mit Feldwert -> Late: Feldwerte gehen verloren
  await page.click('[data-brush="clear"]');
  await page.click(cell('2026-12-04')); // Override mit Notiz leeren: Notiz geht verloren
  assert.equal(await page.$eval(cell('2026-12-04'), (/** @type {any} */ el) => /note|Note/i.test(el.getAttribute('aria-label'))), true, 'der Tag traegt den Notiz-Hinweis im Namen');
  await page.click(save);
  await answer(page, 'Cancel');
  await page.waitForSelector('.sv-fill');
  assert.deepEqual(writes, [], 'Abbrechen schickt keine Anfrage');
  assert.equal(await pendingCount(page), 2, 'die Aenderungen bleiben ungespeichert im Raster');
  await new Promise((resolve) => setTimeout(resolve, 600));
  await page.click(save);
  await answer(page, 'Save');
  await closed(page);
  assert.deepEqual(writes, [{ user_id: 1, days: [{ date_key: '2026-12-03', shift_type_id: 2 }], clear: ['2026-12-04'] }], 'genau eine Anfrage');
  assert.equal(loads, 1);
}));

test('Zaehler der Pinsel zaehlen wie die Summen (Zusatz-/Mehrfachzeilen), nicht nur den ersten Eintrag', () => withFill(async (/** @type {any} */ page) => {
  const count = (/** @type {any} */ brush) => page.$eval(`[data-brush="${brush}"] [data-count]`, (/** @type {any} */ el) => el.textContent);
  assert.equal(await count('type:1'), '4', 'Dec 3, Dec 4, die Zusatzschicht am 10. und die erste Zeile des 11.');
  assert.equal(await count('type:2'), '2', 'Dec 2 und die zweite Zeile des 11.');
}));

test('Tage ausserhalb des Monats tragen weder Notiz- noch Zusatzmarke und keine Schicht', () => withFill(async (/** @type {any} */ page) => {
  assert.equal(await page.$eval(cell('2026-11-30'), (/** @type {any} */ el) => el.classList.contains('is-outside')), true, 'Vorbedingung: der 30.11. ist ein Randtag');
  assert.equal(await page.$eval(cell('2026-11-30'), (/** @type {any} */ el) => el.querySelectorAll('.sv-fill__note, .sv-fill__extra, .sv-word').length), 0);
  assert.equal(await page.$eval(cell('2026-12-04'), (/** @type {any} */ el) => el.querySelectorAll('.sv-fill__note').length), 1, 'ein Tag im Monat zeigt seine Notizmarke weiter');
}));

// Das Raster blieb waehrend des Speicherns bedienbar; ein Strich dort wurde vom Schreibvorgang geloescht oder verworfen.
test('Waehrend des Speicherns ist das Raster gesperrt und nimmt keinen Strich an', () => withFill(async (/** @type {any} */ page) => {
  slowSave = true;
  try {
    await page.click('[data-brush="type:1"]');
    await page.click(cell('2026-12-08'));
    await page.click(save);
    await page.waitForFunction(() => document.querySelector('[data-grid]')?.hasAttribute('inert'));
    await page.$eval(cell('2026-12-09'), (/** @type {any} */ el) => el.click());
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
    await closed(page);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].days.map((/** @type {any} */ day) => day.date_key), ['2026-12-08'], 'der Strich waehrend des Speicherns gehoert nicht dazu');
  } finally { slowSave = false; }
}));

// Ein Randtag nennt in seinem Namen keine Schicht, und eine Person ohne Schreibrecht oeffnet nie still den eigenen Monat.
test('Randtag: der Name nennt nur das Datum', () => withFill(async (/** @type {any} */ page) => {
  const label = await page.$eval(cell('2026-11-30'), (/** @type {any} */ el) => el.getAttribute('aria-label'));
  assert.doesNotMatch(label, /Early|Late|Randtag|Note/i, label);
}));

test('Fuellen fuer eine Person ohne Schreibrecht oeffnet nichts', () => withProbe(async (/** @type {any} */ page) => {
  await page.evaluate(() => /** @type {any} */ (window).__open({ userId: 99, month: '2026-12' }));
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(await page.$('.sv-fill'), null);
  assert.ok(await page.$('.sv-month'), 'der Monat steht unveraendert');
}));

test('On a phone the navigation is gone while filling, every brush can be tapped, and it is back afterwards', () => withProbe(async (/** @type {any} */ page) => {
  await page.setViewport({ width: 393, height: 710 });
  // The probe page has no shell: the capsule stands in for it. iOS Safari draws it over a fixed bar whatever the z-index says.
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<nav class="nav-bottom"><div class="nav-bottom__items">x</div></nav>'));
  const navShown = () => page.$eval('.nav-bottom', (/** @type {any} */ el) => getComputedStyle(el).display !== 'none');
  assert.equal(await navShown(), true);
  await page.evaluate(() => /** @type {any} */ (window).__open({ userId: 1, month: '2026-12' }));
  await page.waitForSelector('.sv-fill [data-date="2026-12-08"]');
  assert.equal(await navShown(), false);
  const covered = await page.$$eval('[data-brush]', (/** @type {any[]} */ list) => list.filter((el) => el.offsetParent).filter((el) => {
    el.scrollIntoView({ block: 'nearest' });
    const box = el.getBoundingClientRect();
    return !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }).map((el) => el.textContent.trim()));
  assert.deepEqual(covered, []);
  await page.click('[data-fill="cancel"]');
  await closed(page);
  assert.equal(await navShown(), true);
}));
