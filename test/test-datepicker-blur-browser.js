/**
 * Issue #3453: Blur loest change ohne Wertaenderung aus
 * Zweck: `<yuvomi-datepicker>` feuerte bei JEDEM Blur `input`+`change`, auch
 *        ohne dass sich der ISO-Wert oder die Gueltigkeit geaendert hatten -
 *        ein Pfeil-runter aus dem Feld in den Kalender (Fokus wechselt, kein
 *        Tippen) feuerte schon ein `change` mit dem alten (hier leeren) Wert.
 *        Gemessen wird hier am ECHTEN Custom Element im Browser, nicht am
 *        Quelltext: was auf `addEventListener('change', ...)` tatsaechlich
 *        ankommt.
 * Ausfuehren: npm run test:datepicker-blur-browser (haengt an test:document-guards)
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';
import { serveTs, LIT_IMPORT_MAP } from './serve-public.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));

/** @type {import('node:http').Server} */
let server;
/** @type {string} */
let baseUrl;
/** @type {import('puppeteer').Browser} */
let browser;
/** @type {import('puppeteer').Page} */
let page;

before(async () => {
  const app = express();
  app.get('/__datepicker-probe.html', (/** @type {any} */ _req, /** @type {any} */ res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">${LIT_IMPORT_MAP}<link rel="stylesheet" href="/styles/tokens.css"></head>
<body>
<yuvomi-datepicker id="dp" type="date"></yuvomi-datepicker>
<button id="after">weiter</button>
<script type="module">
  import { initI18n } from '/i18n.js';
  import '/components/datepicker.js';
  await initI18n();
  // Nur Ereignisse AM Custom Element selbst: der innere native Textinput
  // feuert sein eigenes natives 'change' beim Blur (normales Browser-
  // Verhalten jedes <input>), das ueber ihn hinaus blubbert und sonst
  // mitgezaehlt wuerde - gemessen wird hier, was _emit() dispatcht.
  window.__events = [];
  const dp = document.getElementById('dp');
  dp.addEventListener('input', (e) => { if (e.target === dp) window.__events.push('input'); });
  dp.addEventListener('change', (e) => { if (e.target === dp) window.__events.push('change'); });
  window.__ready = true;
</script></body></html>`));
  app.use(serveTs(PUBLIC));
  app.use(express.static(PUBLIC));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', resolve));
  baseUrl = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function freshPage() {
  if (page) await page.close();
  page = await browser.newPage();
  await page.goto(`${baseUrl}/__datepicker-probe.html`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true');
  return page;
}

test('ein Blur ohne Wertaenderung (leer -> leer) feuert weder input noch change', async () => {
  const p = await freshPage();
  await p.focus('#dp .ydp__input');
  await p.click('#after'); // laesst das Feld blur werden, ohne zu tippen
  const events = await p.evaluate(() => /** @type {any} */ (window).__events);
  assert.deepEqual(events, [], 'ein blankes Feld, das ungetippt verlaesst, darf nichts feuern');
});

test('ein vollstaendig getippter, gueltiger Wert emittiert schon beim letzten Tastendruck - der Blur, der ihn nur noch anzeigt-normalisiert, feuert kein weiteres Mal', async () => {
  const p = await freshPage();
  await p.focus('#dp .ydp__input');
  // Default-Format ist dmy (DEFAULT_DATE_FORMAT, public/i18n.js) ohne
  // gespeicherte Praeferenz: der letzte Tastendruck macht den Wert schon
  // gueltig und live-tippen emittiert laengst (#3453 betrifft das nicht -
  // "Live-Tippen" oben). Gemessen wird nur, was der BLUR selbst noch drauflegt.
  await p.type('#dp .ydp__input', '15/03/2027');
  const iso = await p.evaluate(() => /** @type {any} */ (document.getElementById('dp')).value);
  assert.equal(iso, '2027-03-15', 'der letzte Tastendruck liefert schon den vollen ISO-Wert');

  await p.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  await p.evaluate(() => { /** @type {any} */ (window).__events.length = 0; });
  await p.click('#after');
  const afterBlur = await p.evaluate(() => /** @type {any} */ (window).__events);
  assert.deepEqual(afterBlur, [],
    'der Blur normalisiert nur noch die Anzeige (15/03/2027 -> 15.03.2027); der ISO-Wert und die Gueltigkeit aendern sich dabei nicht, also feuert er nichts mehr');
  const display = await p.$eval('#dp .ydp__input', (/** @type {any} */ el) => el.value);
  assert.equal(display, '15.03.2027', 'die Anzeige wurde trotzdem normalisiert');

  // Zurueck ins Feld und ohne weitere Aenderung erneut heraus: derselbe Wert,
  // also wieder kein Ereignis - das ist der eigentliche Fehler (#3453).
  await p.evaluate(() => { /** @type {any} */ (window).__events.length = 0; });
  await p.focus('#dp .ydp__input');
  await p.click('#after');
  const events = await p.evaluate(() => /** @type {any} */ (window).__events);
  assert.deepEqual(events, [], 'erneutes Blur desselben, schon normalisierten Werts feuert nichts');
});

test('eine ungueltige Eingabe markiert sich bei Blur genau einmal (keine Doppel-Emission), ein weiterer Blur danach nichts mehr', async () => {
  const p = await freshPage();
  await p.focus('#dp .ydp__input');
  await p.type('#dp .ydp__input', 'keine-datum');
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  await p.evaluate(() => { /** @type {any} */ (window).__events.length = 0; });
  await p.click('#after');
  const invalid = await p.$eval('#dp .ydp__sub', (/** @type {any} */ el) => el.classList.contains('is-invalid'));
  assert.equal(invalid, true, 'eine unlesbare Eingabe bleibt am Blur ungueltig markiert');
  const afterBlur = await p.evaluate(() => /** @type {any} */ (window).__events);
  assert.deepEqual(afterBlur, ['input', 'change'], 'der Wechsel in den ungueltigen Zustand feuert genau einmal');

  await p.evaluate(() => { /** @type {any} */ (window).__events.length = 0; });
  await p.focus('#dp .ydp__input');
  await p.click('#after');
  const events = await p.evaluate(() => /** @type {any} */ (window).__events);
  assert.deepEqual(events, [], 'erneutes Blur derselben ungueltigen Eingabe feuert nichts mehr');
});
