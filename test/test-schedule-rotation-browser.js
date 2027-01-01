/**
 * Modul: Rotations-Editor, Browser-Sonde (Schichtplan)
 * Zweck: Ein Blick auf einen Tag darf ihn nie ueberschreiben. Gemessen am echten Editor in echtem Chrome: ein Tipp,
 *        Pfeiltasten und Enter auf eine Zelle mit zwei Eintraegen und Feldwerten (Stundenplan) lassen den Zyklus
 *        unveraendert und zeigen den Tag im Tagesblatt; erst ein SCHARFER Pinsel malt, ein zweiter Druck auf ihn
 *        legt ihn weg. Die reinen Teile misst test:schedule-rotation - ob der Editor sie beim Klick auch
 *        AUFRUFT, sieht nur der Browser (ein Fehler dort blieb unter jsdom gruen).
 * Ausfuehren: npm run test:schedule-rotation-browser (haengt an test:document-guards)
 * AUFBAU: die echte Seitenquelle aus public/ ueber express.static, eine Sonde-Seite ruft openRotationEditor() mit
 *        einem Stundenplan; keine Anmeldung, kein Server-Router (der Editor schreibt hier nichts).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';

const { default: express } = await import(/** @type {string} */ ('express'));

const PUBLIC = fileURLToPath(new URL('../dist', import.meta.url));
let /** @type {any} */ server;
let /** @type {any} */ baseUrl;
let /** @type {any} */ browser;

before(async () => {
  const app = express();
  app.use('/api/v1', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [] }));
  app.get('/__rotation-probe.html', (/** @type {any} */ _req, /** @type {any} */ res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/styles/tokens.css"></head>
<body><main id="c"></main><script type="module">
  import { initI18n } from '/i18n.js';
  import { setPermissions } from '/permissions.js';
  import '/components/datepicker/index.js';
  await initI18n();
  setPermissions({ admin: false, modules: { schedule: new URLSearchParams(location.search).get('ro') ? 'read' : 'write' }, widgets: {}, capabilities: {} });
  const shared = await import('/pages/schedule/shared.js');
  const types = [
    { id: 1, name: 'Frueh', short_code: 'F', color: '#0891B2', start_time: '06:00', end_time: '14:00', fields: [] },
    { id: 4, name: 'Mathe', short_code: 'M', color: '#16A34A', start_time: '08:00', end_time: '08:45', fields: [{ id: 9, name: 'Raum' }] },
    { id: 6, name: 'Buero', short_code: 'B', color: '#0E7490', start_time: '08:00', end_time: '17:00', fields: [] },
    { id: 5, name: 'Deutsch', short_code: 'D', color: '#D946EF', start_time: '09:00', end_time: '09:45', fields: [{ id: 9, name: 'Raum' }] },
  ];
  shared.setState({ ...shared.state, types, users: [{ id: 7, display_name: 'Ada' }], patterns: [] });
  shared.setCurrentUserId(7);
  const { openRotationEditor } = await import('/pages/schedule/rotation-editor.js');
  if (new URLSearchParams(location.search).get('new')) openRotationEditor({ pattern: null, userId: 7 });
  else openRotationEditor({ pattern: { id: 5, user_id: 7, name: 'Stundenplan', anchor_date: '2026-11-30', cycle_length: 7, is_active: 1, days: [
    { position: 1, shift_type_id: 4, field_values: { 9: 'R12' } },
    { position: 1, shift_type_id: 5, field_values: { 9: 'R3' } },
  ] } });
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

test('Tippen, Pfeiltasten und Enter auf einen Stundenplan-Tag aendern nichts; ein scharfer Pinsel malt', async () => {
  const page = await browser.newPage();
  const /** @type {any[]} */ errors = [];
  page.on('pageerror', (/** @type {any} */ e) => errors.push(e.message));
  try {
    await page.setViewport({ width: 1200, height: 1400 });
    await page.goto(`${baseUrl}/__rotation-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true && document.querySelector('.rotation-form [data-pos="1"]'), { timeout: 20000 });
    const sig = () => page.$eval('[name="cells_sig"]', (/** @type {any} */ el) => el.value);
    const entries = () => page.$$eval('[data-entry-row]', (/** @type {any} */ rows) => rows.length);
    const before = await sig();
    assert.match(before, /"R12"/);
    assert.match(before, /"R3"/);

    // Tipp auf den Tag: gewaehlt, Tagesblatt mit BEIDEN Eintraegen, Zyklus unveraendert.
    await page.click('[data-pos="1"]');
    assert.equal(await sig(), before, 'ein Tipp ueberschreibt den Tag nicht');
    assert.equal(await entries(), 2, 'das Tagesblatt zeigt beide Eintraege');
    // Ein anderer Tag und zurueck.
    await page.click('[data-pos="3"]');
    assert.equal(await entries(), 0);
    await page.click('[data-pos="1"]');
    // Tastatur: Pfeile wechseln den Tag (und das Tagesblatt), Enter malt ohne Pinsel nichts.
    await page.focus('[data-pos="1"]');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await entries(), 2, 'die Pfeiltasten folgen im Tagesblatt');
    assert.equal(await sig(), before, 'Pfeile und Enter ueberschreiben nichts');

    // Scharfer Pinsel: der Tipp malt (ersetzt), der zweite Druck auf den Pinsel legt ihn weg.
    await page.click('[data-brush="1"]');
    await page.click('[data-pos="1"]');
    const painted = await sig();
    assert.notEqual(painted, before);
    assert.deepEqual(JSON.parse(painted).filter((/** @type {any} */ row) => row.position === 1).map((/** @type {any} */ row) => row.shift_type_id), [1]);
    await page.click('[data-brush="1"]');
    await page.click('[data-pos="2"]');
    assert.equal(await sig(), painted, 'ein abgelegter Pinsel malt nicht mehr');
    assert.deepEqual(errors, [], 'keine Fehler in der Seite');
  } finally {
    await page.close();
  }
});

// <yuvomi-datepicker> hat keine `name`-Eigenschaft; der change-Zweig des Editors las `target.name` und lief nie.
// Eine Wochentags-Vorlage ("Buerowoche Mo-Fr") speicherte dann auf anderen Wochentagen als gezeigt. Der Beginn wird hier ueber
// den Datepicker geaendert (sein change-Event), nicht ueber `.value`.
test('ein neuer Beginn ueber den Datepicker dreht die scharfe Wochentags-Vorlage mit - Mo-Fr bleibt Mo-Fr', async () => {
  const page = await browser.newPage();
  const /** @type {any[]} */ errors = [];
  page.on('pageerror', (/** @type {any} */ e) => errors.push(e.message));
  try {
    await page.setViewport({ width: 1200, height: 1400 });
    await page.goto(`${baseUrl}/__rotation-probe.html?new=1`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true && document.querySelector('[data-template="office-week"]'), { timeout: 20000 });
    await page.click('[data-template="office-week"]');
    const positions = async () => JSON.parse(await page.$eval('[name="cells_sig"]', (/** @type {any} */ el) => el.value)).map((/** @type {any} */ row) => row.position).sort((/** @type {any} */ a, /** @type {any} */ b) => a - b);
    const weekday = (/** @type {any} */ iso) => new Date(`${iso}T12:00:00`).getDay();
    const start = await page.$eval('yuvomi-datepicker[name="anchor_date"]', (/** @type {any} */ el) => el.value);
    const delta = (3 - weekday(start) + 7) % 7; // der naechste Mittwoch
    // Die Vorlage liegt ab dem Beginn auf Mo-Fr; erwartet werden die Zyklustage der Wochentage Mo-Fr.
    const expectOffice = (/** @type {any} */ anchor) => [0, 1, 2, 3, 4, 5, 6].filter((position) => { const day = (weekday(anchor) + position) % 7; return day >= 1 && day <= 5; });
    assert.deepEqual(await positions(), expectOffice(start), 'Vorbedingung: Mo-Fr ab dem Standardbeginn');
    const next = new Date(`${start}T12:00:00`);
    next.setDate(next.getDate() + delta + (delta === 0 ? 0 : 0));
    const iso = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
    await page.$eval('yuvomi-datepicker[name="anchor_date"]', (/** @type {any} */ el, /** @type {any} */ value) => {
      el.value = value;
      el._emit(); // der Weg, den der Datepicker nach jeder Wahl nimmt: change vom HOST, nicht vom Eingabefeld
    }, iso);
    assert.equal(await page.$eval('yuvomi-datepicker[name="anchor_date"]', (/** @type {any} */ el) => el.value), iso, 'Vorbedingung: der Datepicker hat den neuen Beginn');
    assert.deepEqual(await positions(), expectOffice(iso), 'Mo-Fr bleibt Mo-Fr, auch ab einem Mittwoch');
    assert.equal(await page.$eval('[data-template="office-week"]', (/** @type {any} */ el) => el.getAttribute('aria-pressed')), 'true', 'die Vorlage bleibt scharf');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

// Stundenplan, Entscheidung 4: "Kopieren nach ..." im Tagesblatt des Rotations-Editors.
test('Kopieren nach: alle Eintraege samt Feldwerten auf die angehakten Tage; ein belegtes Ziel fragt, Abbrechen aendert nichts', async () => {
  const page = await browser.newPage();
  const /** @type {any[]} */ errors = [];
  page.on('pageerror', (/** @type {any} */ e) => errors.push(e.message));
  try {
    await page.setViewport({ width: 1200, height: 1400 });
    await page.goto(`${baseUrl}/__rotation-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true && document.querySelector('.rotation-form [data-pos="1"]'), { timeout: 20000 });
    const rows = async () => JSON.parse(await page.$eval('[name="cells_sig"]', (/** @type {any} */ el) => el.value));
    const at = async (/** @type {any} */ position) => (await rows()).filter((/** @type {any} */ row) => row.position === position);
    await page.click('[data-pos="1"]');
    await page.click('[data-action="rotation-copy-open"]');
    await page.waitForSelector('[data-copy-panel]');
    assert.equal(await page.$('[data-copy-target="1"]'), null, 'der Quelltag ist kein Ziel');
    assert.equal(await page.$$eval('[data-copy-target]', (/** @type {any} */ boxes) => boxes.length), 6);
    const before = await rows();
    await page.click('[data-copy-target="3"]');
    await page.click('[data-copy-target="4"]');
    await page.click('[data-action="rotation-copy-apply"]');
    await page.waitForFunction(() => !document.querySelector('[data-copy-panel]'));
    assert.deepEqual((await at(3)).map((/** @type {any} */ row) => [row.shift_type_id, row.field_values]), [[4, { 9: 'R12' }], [5, { 9: 'R3' }]], 'beide Eintraege samt Feldwerten');
    assert.equal((await at(4)).length, 2);
    assert.notDeepEqual(await rows(), before, 'der Zyklus ist geaendert (Verwerfen-Wacht, Stunden, Vorschau)');
    assert.equal(await page.$$eval('[data-pos="3"] .schedule-shift', (/** @type {any} */ units) => units.length), 2, 'die Zelle zeigt die Kopie');
    // Ziel belegt: eine Rueckfrage nennt die Zahl; Abbrechen laesst alles, wie es ist.
    await page.click('[data-pos="1"]');
    await page.click('[data-action="rotation-copy-open"]');
    await page.click('[data-copy-target="3"]');
    await page.click('[data-action="rotation-copy-apply"]');
    await page.waitForFunction(() => [...document.querySelectorAll('.modal-panel')].some((panel) => /1/.test(panel.textContent) && /Replace/.test(panel.textContent)));
    const snapshot = await rows();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await page.evaluate(() => /** @type {any} */ ([.../** @type {any} */ ([...document.querySelectorAll('.modal-panel')].at(-1)).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel')).click());
    await page.waitForSelector('.rotation-form');
    assert.deepEqual(await rows(), snapshot, 'Abbrechen aendert nichts');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('Kopieren nach: wer nur lesen darf, sieht es nicht', async () => {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1200, height: 1400 });
    await page.goto(`${baseUrl}/__rotation-probe.html?ro=1`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true && document.querySelector('.rotation-form [data-pos="1"]'), { timeout: 20000 });
    await page.click('[data-pos="1"]');
    assert.equal(await page.$('[data-action="rotation-copy-open"]'), null);
  } finally { await page.close(); }
});

// The footer is lifted out of the form by the modal (#543): only the real dialog shows where the button ends up.
test('the delete button of the dialog asks before it deletes', async () => {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 390, height: 800, isMobile: true, hasTouch: true });
    await page.goto(`${baseUrl}/__rotation-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true && document.querySelector('[data-delete-rotation]'), { timeout: 20000 });
    const overlays = () => page.$$eval('.modal-panel', (/** @type {any[]} */ all) => all.length);
    const before = await overlays();
    await page.$eval('[data-delete-rotation]', (/** @type {any} */ el) => el.click());
    await page.waitForFunction((/** @type {number} */ n) => document.querySelectorAll('.modal-panel').length > n || /Stundenplan/.test(document.querySelector('.modal-panel')?.textContent ?? ''), { timeout: 5000 }, before);
    assert.ok(await page.$('.modal-panel [data-action="confirm-ok"], .modal-panel .btn--danger'), 'a question with a red answer');
  } finally { await page.close(); }
});
