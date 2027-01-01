/**
 * Modul: Heute-Blatt - Bewegung und Lagen im gerenderten Dokument (#2297)
 * Zweck: was am Blatt „Heute wichtig" nur ein Browser messen kann: das
 *        Schliessen (collapseOut) Bild fuer Bild, die Stunde unter der
 *        Jetzt-Pille in Pixeln, wohin der Tipp aufs Bild scrollt, wo „+N
 *        weitere" nach dem Aufklappen steht und ob zwei Ringe sich beruehren.
 *        Die Uhr der Seite ist festgestellt und laeuft von dort weiter.
 * Ausfuehren: npm run test:today-sheet-browser (haengt an test:document-guards)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, openPage, gotoRoute, DEVICES } from './document-guards-harness.js';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
before(async () => { harness = await startHarness(); });
after(async () => { await harness?.close(); });

const sleep = (/** @type {number} */ ms) => new Promise((r) => { setTimeout(r, ms); });

/** @typedef {import('puppeteer').Page} Page */
/** @typedef {{ t: number, card: number, cardShown: number, shown: number }} Frame */

/**
 * Die Uebersicht in `width` x `height`, mit der Uhr der Seite auf heute `time`.
 * @param {{ width: number, height: number, time?: string, reduced?: boolean }} opts
 */
async function sheet({ width, height, time = '10:00', reduced = false }) {
  await harness.reset();
  const touch = width < 1024;
  const page = await openPage(harness, { device: touch ? 'mobile' : 'desktop', theme: 'light', locale: 'de' });
  await page.setViewport({ ...DEVICES[touch ? 'mobile' : 'desktop'], width, height, deviceScaleFactor: 1 });
  await page.emulateMediaFeatures([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' },
  ]);
  await page.evaluateOnNewDocument((/** @type {string} */ clock) => {
    const Real = Date;
    const [hours, minutes] = clock.split(':').map(Number);
    const start = new Real();
    start.setHours(hours, minutes, 0, 0);
    const offset = start.getTime() - Real.now();
    class Shifted extends Real {
      /** @param {any[]} args */
      constructor(...args) { super(.../** @type {[number]} */ (args.length ? args : [Real.now() + offset])); }
      static now() { return Real.now() + offset; }
    }
    globalThis.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (Shifted));
  }, time);
  await gotoRoute(page, '/');
  await page.waitForSelector('.today-cockpit__grid .today-timeline');
  await sleep(600);
  return page;
}

/**
 * Klickt `trigger` und liest je Bild, was `region` zeigt und wo die naechste
 * Kachel steht. `during` laeuft nach `after` ms einmal mitten in der Bewegung.
 * @param {Page} page
 * @param {{ trigger: string, region: string, during?: 'again' | 'remove' | null, after?: number }} opts
 */
function record(page, { trigger, region, during = null, after: at = 80 }) {
  return page.evaluate((/** @type {{ trigger: string, region: string, during: 'again' | 'remove' | null, at: number }} */ opts) => new Promise((done) => {
    // Als Name statt als Code: die Seite verbietet eval.
    const find = (/** @type {string} */ selector) => /** @type {HTMLElement} */ (document.querySelector(selector));
    const act = {
      again: () => find(opts.trigger).click(),
      remove: () => find(opts.region).remove(),
    };
    const box = find(opts.region);
    const card = find('#dashboard-widget-grid .widget-wrapper');
    const shown = (/** @type {Element} */ el) => { let o = 1; for (let n = /** @type {Element | null} */ (el); n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; };
    const frames = /** @type {Frame[]} */ ([]);
    const start = performance.now();
    const read = () => frames.push({ t: performance.now() - start, card: card.getBoundingClientRect().top, cardShown: shown(card), shown: box.isConnected ? shown(box) : 0 });
    let ran = false;
    read();
    find(opts.trigger).click();
    const tick = () => {
      const t = performance.now() - start;
      if (opts.during && !ran && t >= opts.at) { ran = true; act[opts.during](); }
      read();
      if (t < 800) requestAnimationFrame(tick);
      else {
        done({
          frames,
          hidden: box.hidden,
          leftover: [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.today-cockpit *, #dashboard-widget-grid, .dashboard-shell > *'))]
            .filter((el) => el.style.transform || el.style.clipPath).map((el) => el.className),
          animations: document.getAnimations().filter((a) => /** @type {KeyframeEffect} */ (a.effect)?.target?.closest('.today-cockpit, #dashboard-widget-grid') && a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity).length,
          focus: document.activeElement?.className ?? '',
        });
      }
    };
    requestAnimationFrame(tick);
  }), { trigger, region, during, at });
}

const BLOCK = '.today-timeline__event--upnext';
const DETAIL = '#today-timeline-detail';

/** @param {Page} page */
async function openDetail(page) {
  await page.$eval(BLOCK, (el) => { const block = /** @type {HTMLElement} */ (el); block.focus(); block.click(); });
  await sleep(600);
}

/** @param {Frame[]} frames */
const lastMove = (frames) => {
  const end = frames[frames.length - 1].card;
  return [...frames].reverse().find((f) => Math.abs(f.card - end) > 0.5)?.t ?? 0;
};
const biggestStep = (/** @type {Frame[]} */ frames) => Math.max(...frames.slice(1).map((f, i) => Math.abs(f.card - frames[i].card)));

test('closing: the row below starts while the row still fades, and everything stands after about 200ms', async () => {
  const page = await sheet({ width: 1440, height: 900 });
  await openDetail(page);
  const run = await record(page, { trigger: BLOCK, region: DETAIL });
  const first = run.frames[0].card;
  const moving = run.frames.find((/** @type {Frame} */ f) => first - f.card > 2);
  assert.ok(moving && moving.shown > 0.2, `the next card starts only when the row is at opacity ${moving?.shown}`);
  assert.ok(lastMove(run.frames) < 320, `the next card still moves at ${Math.round(lastMove(run.frames))}ms`);
  assert.equal(run.hidden, true);
  assert.deepEqual(run.leftover, []);
  assert.match(run.focus, /today-timeline__event--upnext/, 'focus stays on the block that closed the row');
  await page.close();
});

test('closing under reduced motion: nothing glides, and the card moves while it cannot be seen', async () => {
  const page = await sheet({ width: 1440, height: 900, reduced: true });
  await openDetail(page);
  const { frames } = await record(page, { trigger: BLOCK, region: DETAIL });
  const moved = frames.findIndex((/** @type {Frame} */ f) => Math.abs(f.card - frames[0].card) > 0.5);
  assert.ok(frames[moved].cardShown < 0.2, `the card jumps at opacity ${frames[moved].cardShown}`);
  assert.equal(lastMove(frames.slice(moved)), 0, 'the card moves once');
  assert.ok(/** @type {Frame} */ (frames.find((/** @type {Frame} */ f, /** @type {number} */ i) => i > moved && f.cardShown > 0.99)).t < 280, 'the card is back within about 200ms');
  await page.close();
});

test('opened again while it closes: the card turns round where it is, nothing stays shifted', async () => {
  const page = await sheet({ width: 1440, height: 900 });
  await openDetail(page);
  const top = await page.$eval('#dashboard-widget-grid .widget-wrapper', (/** @type {HTMLElement} */ el) => el.getBoundingClientRect().top);
  const run = await record(page, { trigger: BLOCK, region: DETAIL, during: 'again', after: 90 });
  assert.equal(run.hidden, false);
  assert.ok(Math.abs(run.frames.at(-1).card - top) < 0.5, 'the card ends where it began');
  assert.ok(biggestStep(run.frames) < 30, `the card jumps ${biggestStep(run.frames).toFixed(1)}px in one frame`);
  assert.deepEqual(run.leftover, []);
  assert.equal(run.animations, 0);
  await page.close();
});

test('closed again while it still opens: the card turns round where it is', async () => {
  const page = await sheet({ width: 1440, height: 900 });
  const top = await page.$eval('#dashboard-widget-grid .widget-wrapper', (/** @type {HTMLElement} */ el) => el.getBoundingClientRect().top);
  const run = await record(page, { trigger: BLOCK, region: DETAIL, during: 'again', after: 90 });
  assert.equal(run.hidden, true);
  assert.ok(Math.abs(run.frames.at(-1).card - top) < 0.5, 'the card ends where it began');
  assert.ok(biggestStep(run.frames) < 30, `the card jumps ${biggestStep(run.frames).toFixed(1)}px in one frame`);
  assert.deepEqual(run.leftover, []);
  await page.close();
});

test('a redraw in the middle of closing leaves nothing shifted', async () => {
  const page = await sheet({ width: 1440, height: 900 });
  await openDetail(page);
  const run = await record(page, { trigger: BLOCK, region: DETAIL, during: 'remove', after: 80 });
  const settled = run.frames.filter((/** @type {Frame} */ f) => f.t > 130).map((/** @type {Frame} */ f) => f.card);
  assert.ok(Math.max(...settled) - Math.min(...settled) < 0.5, 'the card still moves after the row is gone');
  assert.deepEqual(run.leftover, []);
  await page.close();
});

test('tapped open and shut in quick succession: the last tap wins and nothing is left behind', async () => {
  const page = await sheet({ width: 1440, height: 900 });
  await openDetail(page);
  for (let i = 0; i < 6; i += 1) {
    await page.$eval(BLOCK, (/** @type {HTMLElement} */ el) => el.click());
    await sleep(40);
  }
  await page.$eval(BLOCK, (/** @type {HTMLElement} */ el) => el.click());
  await sleep(700);
  const state = await page.$eval(DETAIL, (/** @type {HTMLElement} */ el) => ({
    hidden: el.hidden,
    height: el.getBoundingClientRect().height,
    shifted: [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.today-cockpit *, #dashboard-widget-grid'))].filter((n) => n.style.transform || n.style.clipPath).length,
  }));
  assert.deepEqual(state, { hidden: true, height: 0, shifted: 0 });
  await page.close();
});

/** Die Stunden der Kurzfassung, die zu sehen sind und die Jetzt-Pille beruehren. */
const underPill = (/** @type {Page} */ page) => page.$eval('.today-timeline--mini', (timeline) => {
  const pill = /** @type {Element} */ (timeline.querySelector('.today-timeline__now-time')).getBoundingClientRect();
  return [...timeline.querySelectorAll('.today-timeline__axis > span')]
    .filter((hour) => getComputedStyle(hour).visibility !== 'hidden')
    .filter((hour) => {
      const box = hour.getBoundingClientRect();
      return box.right > pill.left && box.left < pill.right;
    })
    .map((hour) => hour.textContent);
});

test('mini timeline: no visible hour mark lies under the now pill', async () => {
  for (const [width, time] of /** @type {Array<[number, string]>} */ ([[320, '08:30'], [320, '11:25'], [320, '15:25'], [320, '20:35'], [390, '20:35']])) {
    const page = await sheet({ width, height: 844, time });
    assert.deepEqual(await underPill(page), [], `${width}px at ${time}`);
    await page.close();
  }
});

test('mini timeline: the marks are measured again when the card gets narrower', async () => {
  const page = await sheet({ width: 390, height: 844, time: '11:25' });
  await page.setViewport({ ...DEVICES.mobile, width: 320, height: 844, deviceScaleFactor: 1 });
  await sleep(500);
  assert.deepEqual(await underPill(page), []);
  await page.close();
});

test('the button over the mini timeline says what the next tap does', async () => {
  const page = await sheet({ width: 390, height: 844 });
  const read = () => page.$eval('#today-cockpit-peek', (/** @type {HTMLElement} */ el) => [el.getAttribute('aria-expanded'), el.getAttribute('aria-label')]);
  assert.deepEqual(await read(), ['false', 'Ganzen Tag zeigen']);
  await page.$eval('#today-cockpit-peek', (/** @type {HTMLElement} */ el) => el.click());
  assert.deepEqual(await read(), ['true', 'Weniger anzeigen']);
  await sleep(500);
  await page.$eval('#today-cockpit-peek', (/** @type {HTMLElement} */ el) => el.click());
  assert.deepEqual(await read(), ['false', 'Ganzen Tag zeigen']);
  await page.close();
});

test('the row a tap on the mini timeline leads to ends exactly above the capsule or the window edge', async () => {
  for (const [width, height] of [[390, 560], [320, 560], [1024, 500]]) {
    const page = await sheet({ width, height, time: '13:00' });
    await page.$eval('#today-cockpit-peek', (/** @type {HTMLElement} */ el) => el.click());
    await sleep(1500);
    const got = await page.evaluate(() => {
      const scroller = /** @type {Element} */ (document.querySelector('.app-content'));
      const edge = scroller.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(scroller).scrollPaddingBlockEnd) || 0);
      return { edge, bottom: /** @type {Element} */ (document.activeElement).getBoundingClientRect().bottom, scrolled: scroller.scrollTop };
    });
    assert.ok(got.scrolled > 0, `${width}x${height}: the tap did not scroll`);
    assert.ok(Math.abs(got.edge - got.bottom) < 1.5, `${width}x${height}: the row ends ${(got.edge - got.bottom).toFixed(1)}px from the edge`);
    await page.close();
  }
});

test('wide stage: "+N more" stays under the pointer when it opens', async () => {
  for (const width of [1280, 1440]) {
    const page = await sheet({ width, height: 900 });
    const spot = await page.$eval('button[data-today-more]', (/** @type {HTMLElement} */ el) => {
      const box = el.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page.mouse.click(spot.x, spot.y);
    await sleep(600);
    const after = await page.$eval('button[data-today-more]', (/** @type {HTMLElement} */ el, /** @type {{ x: number, y: number }} */ at) => ({
      y: el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2,
      under: el.contains(document.elementFromPoint(at.x, at.y)),
      open: el.getAttribute('aria-expanded'),
    }), spot);
    assert.equal(after.open, 'true');
    assert.ok(Math.abs(after.y - spot.y) < 1, `${width}px: the button moved ${(after.y - spot.y).toFixed(1)}px`);
    assert.ok(after.under, `${width}px: the pointer is no longer on the button`);
    await page.close();
  }
});

test('the ring of the selected block and the focus ring of its neighbour do not touch', async () => {
  const page = await sheet({ width: 1440, height: 900 });
  const pairs = await page.evaluate(async () => {
    const blocks = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.today-timeline__track .today-timeline__event'))];
    // Wie weit ein Ring ueber den Kasten hinausreicht.
    const reach = (/** @type {HTMLElement} */ el) => {
      const style = getComputedStyle(el);
      const outline = style.outlineStyle === 'none' ? 0 : parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const shadows = style.boxShadow === 'none' ? [] : style.boxShadow.split(/,(?![^(]*\))/);
      const spread = shadows.filter((s) => !s.includes('inset')).map((s) => Number(s.match(/(-?[\d.]+)px\s*$/)?.[1] ?? 0));
      return Math.max(0, outline, ...spread);
    };
    const found = [];
    for (const selected of blocks) {
      for (const other of blocks) {
        const a = selected.getBoundingClientRect();
        const b = other.getBoundingClientRect();
        const gap = Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
        if (selected === other || gap > 12) continue;
        selected.setAttribute('aria-expanded', 'true');
        other.focus({ focusVisible: true });
        found.push({ visible: other.matches(':focus-visible'), left: gap - reach(selected) - reach(other) });
        selected.setAttribute('aria-expanded', 'false');
      }
    }
    return found;
  });
  assert.ok(pairs.length > 0, 'no neighbouring blocks to measure');
  for (const pair of pairs) {
    assert.ok(pair.visible, 'the neighbour shows no focus ring');
    assert.ok(pair.left >= 1, `${pair.left.toFixed(1)}px between the two rings`);
  }
  await page.close();
});
