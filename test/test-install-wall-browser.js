/**
 * Module: install banner, kitchen timer and photo screensaver in the browser (phase 4, R3)
 * Purpose: what the three shell components do over time - the promises that stood only as source
 *          text or nowhere, written against the old files before they are rebuilt.
 *          Install banner (components/yuvomi-install-prompt.ts): it comes after two clicks once
 *          the browser offers an installation, whichever comes first; the X keeps it away for 30
 *          days, a mere look for 24 hours; it leaves by itself after 15 seconds; iOS gets the
 *          sentence instead of a button; the installed app gets nothing; the space it takes is
 *          reported while it stands and given back when it goes, listeners included.
 *          Kitchen timer (components/wall-timer.ts): it rings once although the surface is wired
 *          twice and redrawn at the start, `data-wall-timer` on <html> stands exactly while it
 *          runs, and start, cancel and end are announced, the acknowledgement is not.
 *          Photo screensaver (components/photo-screensaver.ts): nothing before a session, then
 *          the photo over the whole window with its sheet, clock and caption in opposite corners,
 *          the next photo in the next corner; the press or tap that ends it stays off the button below;
 *          signing out takes it down. Its timing rules stand in test:screensaver-idle and
 *          test:screensaver-device, on stand-in nodes.
 * Run: npm run test:install-wall-browser (no build needed: the raw public/ tree through serveTs())
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { serveTs, publicFileResponse, LIT_IMPORT_MAP } from './serve-public.js';
import { readFileSync } from './read-source.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** The component's own waiting time, and what a test waits instead (see SETUP). */
const AUTO_HIDE_MS = 15_000;

/**
 * What the probe page puts on window.
 * @typedef {Window & { __ready?: boolean, __prompts: number, __choose: (outcome: string) => void, __prevented: boolean,
 *   __tones: number, __said: string[], __renders: number, __leave: () => void, __wire: () => void, __delays: number[],
 *   __arm: () => void, __disarm: () => void, __presses: number }} ProbeWindow
 */

const PROBE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">${LIT_IMPORT_MAP}
<link rel="stylesheet" href="/styles/tokens.css"></head>
<body>
  <button id="app" type="button">in the app</button>
  <div class="onboarding-overlay"><button id="tour" type="button">next</button></div>
  <main id="surface"></main>
<script type="module">
  import { initI18n } from '/i18n.js';
  await initI18n();
  await import('/components/yuvomi-install-prompt.ts');
  const timer = await import('/components/wall-timer.ts');
  window.__said = [];
  window.__renders = 0;
  // The surface as pages/dashboard/wall/surface.ts keeps it: every state change draws it anew
  // and wires the new nodes; leaving the wall aborts the one signal.
  const leave = new AbortController();
  window.__leave = () => leave.abort();
  const surface = document.getElementById('surface');
  const draw = () => {
    window.__renders += 1;
    const { display, controls } = timer.renderWallTimer();
    surface.replaceChildren();
    surface.insertAdjacentHTML('beforeend', '<section class="wall" data-wall-awake>' + display + controls + '</section>');
    window.__wire();
  };
  window.__wire = () => timer.wireWallTimer(surface.querySelector('.wall'), draw, leave.signal, { announce: (m) => window.__said.push(m) });
  draw();
  window.__renders = 0;
  window.__ready = true;
</script></body></html>`;

/** The page of the screensaver: a button in the middle, nobody signed in yet. */
const SAVER_PROBE = `<!doctype html>
<html lang="en" data-screensaver-idle="30"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${LIT_IMPORT_MAP}
<link rel="stylesheet" href="/styles/tokens.css"></head>
<body>
  <button id="under" type="button" style="position:fixed;inset:40% 20%">under it</button>
<script type="module">
  import { initI18n } from '/i18n.js';
  await initI18n();
  const saver = await import('/components/photo-screensaver.ts');
  window.__arm = saver.armScreensaver;
  window.__disarm = saver.disarmScreensaver;
  window.__presses = 0;
  document.getElementById('under').addEventListener('click', () => { window.__presses += 1; });
  window.__ready = true;
</script></body></html>`;
const PHOTOS = [
  { id: 'one', city: 'Lisbon', country: 'Portugal', takenAt: null },
  { id: 'two', city: 'Oslo', country: 'Norway', takenAt: null },
];
/** The shortest idle time and the time a photo stands, as the component asks for them. */
const IDLE_MS = 30_000;
const SLIDE_MS = 20_000;
/** @type {string[]} the requests of the screensaver, in order */
const asked = [];

/** @type {import('node:http').Server | undefined} */
let server;
let baseUrl = '';
/** @type {import('puppeteer').Browser | undefined} */
let browser;

before(async () => {
  const ts = serveTs(PUBLIC);
  const listening = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://probe').pathname;
    /** @param {number} status @param {string} type @param {string | Buffer} body */
    const send = (status, type, body) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    if (path === '/__probe.html') return send(200, 'text/html', PROBE);
    if (path === '/__saver.html') return send(200, 'text/html', SAVER_PROBE);
    if (path.startsWith('/api/v1/screensaver/photos')) {
      asked.push(path);
      if (path.endsWith('/photos')) return send(200, 'application/json', JSON.stringify({ data: { enabled: true, photos: PHOTOS } }));
      return send(200, 'image/png', readFileSync(join(PUBLIC, 'icons/icon-192.png')));
    }
    ts({ method: req.method ?? 'GET', path }, { type: (type) => ({ send: (body) => send(200, type, body) }) }, () => {
      const file = join(PUBLIC, normalize(path));
      if (!file.startsWith(PUBLIC + sep) || !existsSync(file) || !statSync(file).isFile()) return send(404, 'text/plain', '');
      const { contentType, body } = publicFileResponse(file, MIME);
      send(200, contentType, body);
    });
  }).listen(0, '127.0.0.1');
  server = listening;
  await new Promise((resolve) => listening.on('listening', resolve));
  const address = listening.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/**
 * A fresh probe page with an empty storage except `stored`.
 * @param {(page: import('puppeteer').Page) => Promise<void>} probe
 * @param {{ stored?: Record<string, string>, ios?: boolean, installed?: boolean, reduced?: boolean, autoHide?: number, probe?: string, touch?: boolean, fast?: Record<number, number> }} [opts]
 *   `autoHide`: how long the 15 seconds of the banner take here; `probe`: the page;
 *   `fast`: other waiting times of a component, by their length, and what they take here
 */
async function withPage(probe, { stored = {}, ios = false, installed = false, reduced = false, autoHide = AUTO_HIDE_MS, probe: address = '/__probe.html', touch = false, fast = {} } = {}) {
  assert.ok(browser);
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  try {
    await page.setViewport({ width: 390, height: 844, hasTouch: touch, isMobile: touch });
    if (ios) await page.setUserAgent({ userAgent: IPHONE });
    if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.evaluateOnNewDocument((setup) => {
      const w = /** @type {ProbeWindow} */ (/** @type {unknown} */ (window));
      // English, fixed before any script runs (#2147).
      localStorage.setItem('yuvomi-locale', 'en');
      for (const [key, value] of Object.entries(setup.stored)) localStorage.setItem(key, value);
      if (setup.installed) Object.defineProperty(navigator, 'standalone', { value: true });
      const later = window.setTimeout.bind(window);
      w.__delays = [];
      window.setTimeout = /** @type {typeof setTimeout} */ ((/** @type {TimerHandler} */ fn, /** @type {number} */ ms, /** @type {any[]} */ ...args) => {
        w.__delays.push(ms);
        return later(fn, setup.waits[ms] ?? ms, ...args);
      });
      const every = window.setInterval.bind(window);
      window.setInterval = /** @type {typeof setInterval} */ ((/** @type {TimerHandler} */ fn, /** @type {number} */ ms, /** @type {any[]} */ ...args) => every(fn, setup.waits[ms] ?? ms, ...args));
      w.__tones = 0;
      // A sound card that counts instead of playing.
      class Ctx {
        currentTime = 0;
        destination = {};
        resume() { return Promise.resolve(); }
        createOscillator() {
          return { frequency: {}, connect: (/** @type {unknown} */ to) => to, start: () => { w.__tones += 1; }, stop() {} };
        }
        createGain() {
          return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect: (/** @type {unknown} */ to) => to };
        }
      }
      Object.defineProperty(window, 'AudioContext', { value: Ctx });
    }, { stored, installed, waits: /** @type {Record<number, number>} */ ({ [AUTO_HIDE_MS]: autoHide, ...fast }) });
    await page.goto(`${baseUrl}${address}`);
    await page.waitForFunction(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__ready === true);
    await probe(page);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

// ── Install banner ──────────────────────────────────────────────────────────

/** Puts the element into the page, as index.html carries it. @param {import('puppeteer').Page} page */
const mount = (page) => page.evaluate(() => { document.body.append(document.createElement('yuvomi-install-prompt')); });

/** The browser offers the installation. @param {import('puppeteer').Page} page */
const offer = (page) => page.evaluate(() => {
  const w = /** @type {ProbeWindow} */ (/** @type {unknown} */ (window));
  w.__prompts = 0;
  const userChoice = new Promise((resolve) => { w.__choose = (outcome) => resolve({ outcome }); });
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt() { w.__prompts += 1; }, userChoice });
  window.dispatchEvent(event);
  w.__prevented = event.defaultPrevented;
});

/** What stands there, or null without a banner. @param {import('puppeteer').Page} page */
const banner = (page) => page.evaluate(() => {
  const host = document.querySelector('yuvomi-install-prompt');
  const el = host?.shadowRoot?.querySelector('.banner');
  if (!host || !el) return null;
  return {
    shown: host.hasAttribute('data-shown'),
    role: el.getAttribute('role'),
    title: el.querySelector('.title')?.textContent,
    subtitle: el.querySelector('.subtitle')?.textContent,
    share: !!el.querySelector('.share-icon'),
    install: el.querySelector('.btn-install')?.textContent ?? null,
    dismiss: el.querySelector('.btn-dismiss')?.getAttribute('aria-label'),
  };
});
/** @param {import('puppeteer').Page} page */
const waitForBanner = (page) => page.waitForFunction(() => document.querySelector('yuvomi-install-prompt')?.shadowRoot?.querySelector('.banner--visible'), { timeout: 5000 });
/** @param {import('puppeteer').Page} page */
const waitForLeave = (page) => page.waitForFunction(() => !document.querySelector('yuvomi-install-prompt'), { timeout: 5000 });
/** Clicks a button of the banner. @param {import('puppeteer').Page} page @param {string} selector */
const press = (page, selector) => page.evaluate((sel) => {
  const btn = document.querySelector('yuvomi-install-prompt')?.shadowRoot?.querySelector(sel);
  /** @type {HTMLElement} */ (btn).click();
}, selector);
/** @param {import('puppeteer').Page} page @param {string} key */
const stored = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
/** @param {import('puppeteer').Page} page */
const reserved = (page) => page.evaluate(() => document.documentElement.style.getPropertyValue('--install-prompt-height'));
/** Long enough for a banner that should not come. @param {import('puppeteer').Page} page */
const settle = (page) => page.evaluate(() => new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100)));
}));

const READY = { 'yuvomi-install-interactions': '2' };

test('banner: it comes with the second click in the app when the browser offered before', async () => {
  await withPage(async (page) => {
    await offer(page);
    assert.equal(await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__prevented), true, 'the browser keeps its own bar back');
    await mount(page);
    await page.click('#app');
    await settle(page);
    assert.equal(await banner(page), null, 'one click is not enough');
    await page.click('#tour');
    await settle(page);
    assert.equal(await banner(page), null, 'a click in the tour does not count');
    await page.click('#app');
    await waitForBanner(page);
    const got = await banner(page);
    assert.deepEqual({ shown: got?.shown, role: got?.role, share: got?.share }, { shown: true, role: 'alert', share: false });
    assert.ok(got?.install && got.dismiss && got.title && got.subtitle, 'title, text, install and dismiss have words');
    assert.ok(!/^install\./.test(got.title), 'translated, not the bare key');
  });
});

test('banner: it comes with the offer when the clicks were there before', async () => {
  await withPage(async (page) => {
    await mount(page);
    await settle(page);
    assert.equal(await banner(page), null, 'without an offer there is nothing to show');
    await offer(page);
    await waitForBanner(page);
  }, { stored: READY });
});

test('banner: it reports the space it takes and gives it back with the X', async () => {
  await withPage(async (page) => {
    await offer(page);
    await mount(page);
    await waitForBanner(page);
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--install-prompt-height') !== '');
    const height = await page.evaluate(() => document.querySelector('yuvomi-install-prompt')?.shadowRoot?.querySelector('.banner')?.getBoundingClientRect().height ?? 0);
    assert.ok(height > 0);
    assert.equal(await reserved(page), `${Math.ceil(height)}px`);

    await press(page, '.btn-dismiss');
    await waitForLeave(page);
    assert.equal(await reserved(page), '', 'the space is given back');
    assert.ok(Date.now() - Number(await stored(page, 'yuvomi-install-dismissed')) < 60_000, 'the refusal is remembered');
    assert.equal(await stored(page, 'yuvomi-install-interactions'), null, 'the clicks start again');

    await page.click('#app');
    assert.equal(await stored(page, 'yuvomi-install-interactions'), null, 'no counter stays behind on the document');
  }, { stored: READY });
});

test('banner: taken away while it still counts, it leaves no counter behind', async () => {
  await withPage(async (page) => {
    await mount(page);
    await page.click('#app');
    assert.equal(await stored(page, 'yuvomi-install-interactions'), '1');
    await page.evaluate(() => document.querySelector('yuvomi-install-prompt')?.remove());
    await page.click('#app');
    assert.equal(await stored(page, 'yuvomi-install-interactions'), '1');
  });
});

test('banner: the X holds 30 days, a mere look 24 hours', async () => {
  /** @type {[string, number, boolean][]} */
  const cases = [
    ['yuvomi-install-dismissed', 29 * DAY, false],
    ['yuvomi-install-dismissed', 31 * DAY, true],
    ['yuvomi-install-seen', 23 * HOUR, false],
    ['yuvomi-install-seen', 25 * HOUR, true],
  ];
  for (const [key, ago, comes] of cases) {
    await withPage(async (page) => {
      await offer(page);
      await mount(page);
      if (comes) await waitForBanner(page);
      else {
        await settle(page);
        assert.equal(await banner(page), null, `${key}, ${ago / HOUR} hours ago`);
      }
    }, { stored: { ...READY, [key]: String(Date.now() - ago) } });
  }
});

test('banner: only a banner that stood starts the 24 hours', async () => {
  await withPage(async (page) => {
    await mount(page);
    await settle(page);
    assert.equal(await stored(page, 'yuvomi-install-seen'), null, 'mounted without an offer: not seen');
    await offer(page);
    await waitForBanner(page);
    assert.ok(Date.now() - Number(await stored(page, 'yuvomi-install-seen')) < 60_000);
  }, { stored: READY });
});

test('banner: it leaves by itself, and that is no refusal', async () => {
  await withPage(async (page) => {
    await offer(page);
    await mount(page);
    await waitForBanner(page);
    await waitForLeave(page);
    assert.equal(await stored(page, 'yuvomi-install-dismissed'), null);
    const delays = await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__delays);
    assert.ok(delays.includes(AUTO_HIDE_MS), `15 seconds in: ${delays.join(', ')}`);
  }, { stored: READY, autoHide: 600 });
});

test('banner: installing asks the browser once; accepted it leaves, declined it stays', async () => {
  for (const outcome of ['accepted', 'dismissed']) {
    await withPage(async (page) => {
      await offer(page);
      await mount(page);
      await waitForBanner(page);
      await press(page, '.btn-install');
      await page.evaluate((o) => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__choose(o), outcome);
      if (outcome === 'accepted') await waitForLeave(page);
      else {
        await new Promise((resolve) => { setTimeout(resolve, 600); });
        assert.ok(await banner(page), 'declined: the banner stays');
      }
      assert.equal(await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__prompts), 1);
    }, { stored: READY });
  }
});

test('banner: iOS gets the way through the share menu instead of a button, without an offer', async () => {
  await withPage(async (page) => {
    await mount(page);
    await waitForBanner(page);
    const got = await banner(page);
    assert.equal(got?.install, null);
    assert.equal(got?.share, true, 'the share icon stands in the sentence');
    assert.ok(got?.subtitle && got.subtitle.length > 10);
  }, { stored: READY, ios: true });
});

test('banner: the installed app shows none and counts no clicks', async () => {
  await withPage(async (page) => {
    await offer(page);
    await mount(page);
    await page.click('#app');
    await page.click('#app');
    await settle(page);
    assert.equal(await banner(page), null);
    assert.equal(await stored(page, 'yuvomi-install-interactions'), null);
  }, { installed: true });
});

test('banner: a change of language draws the words anew, once', async () => {
  await withPage(async (page) => {
    await offer(page);
    await mount(page);
    await waitForBanner(page);
    const before = await banner(page);
    await page.evaluate(async () => {
      const path = '/i18n.js';
      const { setLocale } = await import(path);
      await setLocale('de');
    });
    await page.waitForFunction((old) => {
      const title = document.querySelector('yuvomi-install-prompt')?.shadowRoot?.querySelector('.title')?.textContent;
      return title && title !== old;
    }, { timeout: 5000 }, before?.title);
    assert.equal(await page.evaluate(() => document.querySelector('yuvomi-install-prompt')?.shadowRoot?.querySelectorAll('.banner').length), 1);
  }, { stored: READY });
});

test('banner: with reduced motion nothing slides, and it still leaves', async () => {
  await withPage(async (page) => {
    await offer(page);
    await mount(page);
    await waitForBanner(page);
    const seconds = await page.evaluate(() => {
      const el = document.querySelector('yuvomi-install-prompt')?.shadowRoot?.querySelector('.banner');
      return el ? getComputedStyle(el).transitionDuration : null;
    });
    assert.equal(seconds, '0s');
    await press(page, '.btn-dismiss');
    await waitForLeave(page); // no transitionend comes: the deadline takes it away
  }, { stored: READY, reduced: true });
});

// ── Kitchen timer ───────────────────────────────────────────────────────────

/** @param {import('puppeteer').Page} page */
const timerState = (page) => page.evaluate(() => {
  const w = /** @type {ProbeWindow} */ (/** @type {unknown} */ (window));
  const el = document.querySelector('.wall__timer');
  return {
    attr: document.documentElement.hasAttribute('data-wall-timer'),
    state: el?.getAttribute('data-state') ?? 'idle',
    value: el?.querySelector('.wall__timer-value')?.textContent ?? null,
    presets: document.querySelectorAll('[data-wall-timer-start]').length,
    tones: w.__tones,
    said: [...w.__said],
    renders: w.__renders,
  };
});
/** Lets the running timer end in `ms`. @param {import('puppeteer').Page} page @param {number} ms */
const endIn = (page, ms) => page.evaluate((left) => localStorage.setItem('yuvomi-wall-timer', String(Date.now() + left)), ms);
/** @param {import('puppeteer').Page} page */
const waitForDone = (page) => page.waitForFunction(() => document.querySelector('.wall__timer[data-state="done"]'), { timeout: 8000 });

test('timer: started, it counts down, stands on <html> and is announced once', async () => {
  await withPage(async (page) => {
    assert.deepEqual(await timerState(page), { attr: false, state: 'idle', value: null, presets: 5, tones: 0, said: [], renders: 0 });
    await page.click('[data-wall-timer-start="5"]');
    const started = await timerState(page);
    assert.deepEqual([started.attr, started.state, started.presets, started.said.length], [true, 'running', 0, 1]);
    assert.match(started.said[0], /5/);
    assert.equal(started.value, '05:00');
    await page.waitForFunction(() => document.querySelector('.wall__timer-value')?.textContent === '04:58', { timeout: 5000 });
    assert.equal((await timerState(page)).renders, 1, 'the seconds write one text, they do not redraw the wall');
  });
});

test('timer: it rings once at the end although the wall was wired twice', async () => {
  await withPage(async (page) => {
    await page.click('[data-wall-timer-start="3"]');
    // The loading surface wires it, the arriving data wire it again.
    await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__wire());
    await endIn(page, 900);
    await waitForDone(page);
    await new Promise((resolve) => { setTimeout(resolve, 1500); }); // a second tick would ring by now
    const done = await timerState(page);
    assert.equal(done.tones, 3, 'three tones: the sound survives the redraw of the start, and only one tick runs');
    assert.equal(done.renders, 2, 'one redraw for the start, one for the end');
    assert.equal(done.attr, false, 'the screensaver may come again without an acknowledgement');
    assert.equal(done.said.length, 2, 'start and end');

    await page.click('#wall-timer-stop');
    const idle = await timerState(page);
    assert.deepEqual([idle.state, idle.presets, idle.said.length], ['idle', 5, 2], 'acknowledged without a word');
  });
});

test('timer: cancelling is announced and stays silent', async () => {
  await withPage(async (page) => {
    await page.click('[data-wall-timer-start="10"]');
    await page.click('#wall-timer-stop');
    const got = await timerState(page);
    assert.deepEqual([got.attr, got.state, got.tones, got.said.length], [false, 'idle', 0, 2]);
    assert.equal(await stored(page, 'yuvomi-wall-timer'), null);
  });
});

test('timer: leaving the wall takes the mark off <html> and stops the tick, the time runs on', async () => {
  await withPage(async (page) => {
    await page.click('[data-wall-timer-start="3"]');
    const until = await stored(page, 'yuvomi-wall-timer');
    await page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__leave());
    assert.equal((await timerState(page)).attr, false, 'otherwise no screensaver comes for the rest of the session');
    assert.equal(await stored(page, 'yuvomi-wall-timer'), until);
    await endIn(page, 0);
    await new Promise((resolve) => { setTimeout(resolve, 1500); });
    assert.equal((await timerState(page)).tones, 0, 'nothing rings where no wall is');
  });
});

// ── Photo screensaver ───────────────────────────────────────────────────────

/** @typedef {{ box: number[], photo: string, opacity: string, texts: { text: string, corner: string }[] }} Saver */
/** What the screensaver shows, or null. @param {import('puppeteer').Page} page @returns {Promise<Saver | null>} */
const saver = (page) => page.evaluate(() => {
  const el = document.querySelector('.photo-screensaver');
  const image = el?.querySelector('img');
  if (!el || !image) return null;
  const { x, y, width, height } = el.getBoundingClientRect();
  return {
    box: [x, y, width, height],
    photo: decodeURIComponent(image.src.split('/').pop() ?? ''),
    opacity: getComputedStyle(image).opacity,
    texts: [...el.querySelectorAll('p')].map((p) => {
      const at = p.getBoundingClientRect();
      const corner = `${at.y + at.height / 2 < height / 2 ? 'top' : 'bottom'} ${at.x + at.width / 2 < width / 2 ? 'left' : 'right'}`;
      return { text: p.textContent ?? '', corner };
    }),
  };
});
/** @param {import('puppeteer').Page} page @param {'__arm' | '__disarm'} what */
const session = (page, what) => page.evaluate((name) => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window))[name](), what);
/** The photo stands, loaded and faded in. @param {import('puppeteer').Page} page */
const waitForPhoto = (page) => page.waitForFunction(() => {
  const image = document.querySelector('.photo-screensaver img');
  return image && getComputedStyle(image).opacity === '1';
}, { timeout: 8000 });
/** From now on the idle time is a quarter of an hour. @param {import('puppeteer').Page} page */
const idleLong = (page) => page.evaluate(() => { document.documentElement.dataset.screensaverIdle = '900'; });
const presses = (/** @type {import('puppeteer').Page} */ page) => page.evaluate(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__presses);

test('screensaver: nothing before a session, then photo, clock and caption over the whole window', async () => {
  asked.length = 0;
  await withPage(async (page) => {
    await settle(page);
    assert.equal(asked.length, 0, 'nobody is signed in: no request');
    await session(page, '__arm');
    await waitForPhoto(page);
    const shown = await saver(page);
    assert.ok(shown);
    assert.deepEqual(shown.box, [0, 0, 390, 844], 'its own sheet is there: it covers the window');
    const [caption, clock] = shown.texts;
    const photo = PHOTOS.find((p) => p.id === shown.photo);
    assert.equal(caption.text, `${photo?.city}, ${photo?.country}`);
    assert.match(clock.text, /^\d{1,2}:\d{2}/);
    const opposite = (/** @type {string} */ corner) => corner.replace(/top|bottom|left|right/g, (w) => ({ top: 'bottom', bottom: 'top', left: 'right', right: 'left' })[w] ?? w);
    assert.equal(clock.corner, opposite(caption.corner));
    assert.equal(asked.filter((path) => path.endsWith('/photos')).length, 1);
  }, { probe: '/__saver.html', fast: { [IDLE_MS]: 150 } });
});

test('screensaver: the next photo follows, and its caption moves to the next corner', async () => {
  await withPage(async (page) => {
    await session(page, '__arm');
    await waitForPhoto(page);
    const first = await saver(page);
    await page.waitForFunction((before) => {
      const image = document.querySelector('.photo-screensaver img');
      return image?.getAttribute('src')?.endsWith(`/${before}`) === false;
    }, { timeout: 8000 }, first?.photo);
    const next = await saver(page);
    assert.ok(first && next);
    assert.notEqual(next.texts[0].text, first.texts[0].text);
    assert.notEqual(next.texts[0].corner, first.texts[0].corner);
    assert.notEqual(next.texts[1].corner, first.texts[1].corner);
  }, { probe: '/__saver.html', fast: { [IDLE_MS]: 150, [SLIDE_MS]: 2500 } });
});

test('screensaver: the mouse button that ends it stays off the button under it, the next one reaches it', async () => {
  await withPage(async (page) => {
    // The mouse rests there already: a move would end the screensaver before the button does.
    await page.mouse.move(195, 422);
    await session(page, '__arm');
    await waitForPhoto(page);
    await idleLong(page);
    await page.mouse.down();
    await page.mouse.up();
    await settle(page);
    assert.equal(await saver(page), null, 'the press takes it down');
    assert.equal(await presses(page), 0);
    await page.focus('#under');
    await page.keyboard.press('Enter');
    assert.equal(await presses(page), 1, 'a key is no part of that press');
    await page.mouse.down();
    await page.mouse.up();
    assert.equal(await presses(page), 2, 'reach: the button lies under that point');
  }, { probe: '/__saver.html', fast: { [IDLE_MS]: 150 } });
});

test('screensaver: the tap that ends it stays off the button under it, the next one reaches it', async () => {
  await withPage(async (page) => {
    await session(page, '__arm');
    await waitForPhoto(page);
    await idleLong(page);
    await page.touchscreen.tap(195, 422);
    await settle(page);
    assert.equal(await saver(page), null, 'the tap takes it down');
    assert.equal(await presses(page), 0);
    await page.touchscreen.tap(195, 422);
    await page.waitForFunction(() => /** @type {ProbeWindow} */ (/** @type {unknown} */ (window)).__presses === 1, { timeout: 3000 });
  }, { probe: '/__saver.html', touch: true, fast: { [IDLE_MS]: 150 } });
});

test('screensaver: signing out takes it down, and it stays away', async () => {
  await withPage(async (page) => {
    await session(page, '__arm');
    await waitForPhoto(page);
    await session(page, '__disarm');
    assert.equal(await saver(page), null);
    asked.length = 0;
    await page.mouse.click(195, 422);
    await new Promise((resolve) => { setTimeout(resolve, 600); });
    assert.deepEqual([await saver(page), asked.length], [null, 0], 'four idle times later, after a press');
  }, { probe: '/__saver.html', fast: { [IDLE_MS]: 150 } });
});
