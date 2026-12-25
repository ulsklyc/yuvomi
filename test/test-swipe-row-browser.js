/**
 * Modul: Wischzeilen mit echtem Finger (#1804) - Browser-Sonde
 * Zweck: Einkauf und Aufgaben, beide Seiten, 390px: die Karte folgt 1:1 bis zur
 *        Aktionsbreite, ein Flick loest aus, senkrechtes Wischen nie; die
 *        Flaeche laeuft zur vollen Breite, bevor die Zeile geht, und
 *        "Rueckgaengig" bringt die geloeschte Zeile heil zurueck.
 * Ausfuehren: npm run test:swipe-row-browser (haengt an test:document-guards)
 *
 * Die Beruehrungen gehen ueber CDP (`Input.dispatchTouchEvent`) MIT eigenem
 * Zeitstempel: das Tempo steht im Ereignis und haengt nicht an der Last der
 * Maschine.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, openPage, gotoRoute } from './document-guards-harness.js';

/** @typedef {import('puppeteer').Page} Page */
/** @typedef {{ id: string, sel: string, card: string, x: number, y: number, width: number }} Row */

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
before(async () => { harness = await startHarness(); });
after(async () => { await harness?.close(); });

const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** @param {Page} page */
async function finger(page) {
  const cdp = await page.createCDPSession();
  let at = Date.now() / 1000;
  let point = { x: 0, y: 0 };
  const send = (/** @type {'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel'} */ type, /** @type {{ x: number, y: number }[]} */ points, ms = 16) => {
    at += ms / 1000;
    return cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points, timestamp: at });
  };
  return {
    down: async (/** @type {number} */ x, /** @type {number} */ y) => { at += 1; point = { x, y }; await send('touchStart', [point], 0); },
    move: async (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ ms) => { point = { x, y }; await send('touchMove', [point], ms); },
    up: async (/** @type {number} */ ms) => { await send('touchEnd', [], ms); },
    cancel: async () => { await send('touchCancel', []); },
  };
}

/** Die erste Zeile, die `filter` erfuellt, in die Bildmitte holen und vermessen. */
/**
 * @param {Page} page
 * @param {string} rowSelector
 * @param {string} card
 * @returns {Promise<Row>}
 */
async function target(page, rowSelector, card) {
  const id = await page.evaluate((sel) => {
    const row = document.querySelector(sel);
    row?.scrollIntoView({ block: 'center' });
    return /** @type {HTMLElement | null} */ (row)?.dataset.swipeId ?? null;
  }, rowSelector);
  assert.ok(id, `keine Zeile: ${rowSelector}`);
  await wait(400);
  const sel = `.swipe-row[data-swipe-id="${id}"]`;
  const box = await page.$eval(sel, (row) => {
    const r = row.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width };
  });
  return { id, sel, card: `${sel} ${card}`, ...box };
}

const shift = (/** @type {Page} */ page, /** @type {Row} */ row) => page.$eval(row.card, (/** @type {Element} */ el) => {
  const match = /translateX\((-?[\d.]+)px\)/.exec(/** @type {HTMLElement} */ (el).style.transform);
  return match ? Number(match[1]) : 0;
});

/**
 * @param {Awaited<ReturnType<typeof finger>>} f
 * @param {Row} row
 * @param {number} dx
 */
async function flick(f, row, dx, dy = 0) {
  await f.down(row.x, row.y);
  for (let i = 1; i <= 3; i += 1) await f.move(row.x + (dx * i) / 3, row.y + (dy * i) / 3, 16);
  await f.up(16);
}

const PAGES = [
  { name: 'Aufgaben', route: '/tasks', card: '.task-card', rows: '#task-list .swipe-row[data-swipe-status="open"]' },
  { name: 'Einkauf', route: '/shopping', card: '.shopping-item', rows: '#items-list .swipe-row[data-swipe-checked="0"]' },
];

for (const locale of ['de', 'ar']) {
  for (const spec of PAGES) {
    test(`${spec.name} (${locale}): folgt 1:1, senkrecht nie, Flick loest beide Seiten aus`, async () => {
      const page = await openPage(harness, { device: 'mobile', locale });
      /** @type {string[]} */
      const writes = [];
      page.on('request', (/** @type {import('puppeteer').HTTPRequest} */ req) => { if (!['GET', 'HEAD'].includes(req.method())) writes.push(`${req.method()} ${new URL(req.url()).pathname}`); });
      await gotoRoute(page, spec.route);
      const f = await finger(page);
      // Die Fingerrichtung zum Zeilenanfang hin (fuehrende Aktion).
      const lead = locale === 'ar' ? -1 : 1;
      const row = await target(page, spec.rows, spec.card);
      const half = row.width / 2;

      for (const sign of [1, -1]) {
        await f.down(row.x, row.y);
        for (const way of [40, 100, Math.floor(half) - 4]) {
          await f.move(row.x + sign * way, row.y, 100);
          assert.ok(Math.abs((await shift(page, row)) - sign * way) < 1, `${way}px Finger, Karte bei ${await shift(page, row)}`);
        }
        // Langsam zurueck unter die Schwelle und stillhalten: nichts passiert.
        await f.move(row.x + sign * 30, row.y, 500);
        await f.up(300);
        await wait(500);
        assert.equal(await shift(page, row), 0);

        // Weit ueber die Aktionsbreite hinaus: kein Streifen ohne Farbe neben der Karte.
        const from = row.x - sign * 150;
        await f.down(from, row.y);
        await f.move(from + sign * 40, row.y, 100);
        await f.move(from + sign * (Math.floor(half) + 100), row.y, 100);
        const [open, covered] = [Math.abs(await shift(page, row)), await page.$eval(row.sel, (/** @type {Element} */ el) => Math.max(...[...el.querySelectorAll('.swipe-reveal')]
          .filter((/** @type {any} */ p) => p.style.opacity === '1').map((p) => p.getBoundingClientRect().width)))];
        assert.ok(open > half + 10 && covered >= open, `${open}px offen, ${covered}px gedeckt`);
        await f.move(from + sign * 30, row.y, 500);
        await f.up(300);
        await wait(500);
        assert.equal(await shift(page, row), 0);
      }

      await flick(f, row, 30, -200);
      await flick(f, row, -30, 200);
      await flick(f, row, 60, 50);
      await f.down(row.x, row.y);
      await f.move(row.x + 100, row.y, 16);
      await f.cancel();
      await wait(600);
      assert.equal(writes.join(', '), '', 'bis hierher hat keine Geste etwas geschrieben');
      assert.ok(await page.$(row.sel), 'die Zeile steht');
      assert.equal(await page.$('#shared-modal-overlay'), null);

      // Zeilenende: Aufgaben oeffnen das Detail, der Einkauf loescht.
      const end = await target(page, spec.rows, spec.card);
      // Der Auslauf dauert 200ms: gemessen wird in der Seite, sobald er beginnt.
      await page.$eval(end.sel, (/** @type {Element} */ el) => {
        new MutationObserver((_, watcher) => {
          const panel = el.querySelector('.swipe-reveal--run');
          if (!panel) return;
          watcher.disconnect();
          /** @type {any} */ (window).runGap = Math.round(panel.getBoundingClientRect().width - el.getBoundingClientRect().width);
        }).observe(el, { subtree: true, attributes: true, attributeFilter: ['class'] });
      });
      await flick(f, end, -lead * 60);
      if (spec.name === 'Aufgaben') {
        await page.waitForSelector('#shared-modal-overlay', { timeout: 5000 });
        await wait(800);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.getElementById('shared-modal-overlay'), { timeout: 5000 });
      } else {
        // Die Flaeche nimmt die ganze Zeile, waehrend die Karte hinausfaehrt.
        await page.waitForFunction(() => 'runGap' in window, { timeout: 5000 });
        assert.equal(await page.evaluate(() => /** @type {any} */ (window).runGap), 0, 'die Loeschflaeche ist so breit wie die Zeile');
        await page.waitForFunction((/** @type {string} */ sel) => !document.querySelector(sel), { timeout: 5000 }, end.sel);
        await page.waitForSelector('.toast__undo', { timeout: 5000 });
        await page.click('.toast__undo');
        await page.waitForSelector(end.sel, { timeout: 5000 });
        await wait(600);
        assert.equal(await shift(page, end), 0, 'die zurueckgeholte Zeile steht in Ruhe');
        assert.equal(await page.$(`${end.sel} .swipe-reveal--run`), null);
        assert.equal(writes.filter((w) => w.startsWith('DELETE')).length, 0, 'zurueckgenommen heisst nie geloescht');
      }

      // Zeilenanfang: abhaken.
      const start = await target(page, spec.rows, spec.card);
      writes.length = 0;
      await flick(f, start, lead * 60);
      await page.waitForFunction((/** @type {string} */ sel) => !document.querySelector(sel) || /** @type {HTMLElement} */ (document.querySelector(sel)).dataset.swipeStatus === 'done'
        || /** @type {HTMLElement} */ (document.querySelector(sel)).dataset.swipeChecked === '1', { timeout: 5000 }, start.sel);
      assert.equal(writes.filter((w) => w.startsWith('PATCH')).length, 1, `ein Schreibvorgang: ${writes.join(', ')}`);
      await page.close();
    });
  }
}

test('reduzierte Bewegung: ein Flick loescht ohne Ausfahrt, Rueckgaengig bleibt', async () => {
  const page = await openPage(harness, { device: 'mobile' });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await gotoRoute(page, '/shopping');
  const f = await finger(page);
  const row = await target(page, PAGES[1].rows, '.shopping-item');
  await flick(f, row, -60);
  assert.equal(await page.$('.swipe-reveal--run'), null);
  await page.waitForSelector('.toast__undo', { timeout: 5000 });
  await page.click('.toast__undo');
  await page.waitForSelector(row.sel, { timeout: 5000 });
  await page.close();
});
