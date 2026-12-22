/**
 * Module: quick-links manager in a real browser (Phase 3, P0 - measuring frame)
 * Purpose: characterise the manager behind the quick-link row
 *          (public/components/quick-links-manager.js) as it behaves today, so
 *          that the Vanilla-TS rebuild (P1) and the lit-html variant (P2) are
 *          measured against the same cases: list, add, edit, delete, keyboard
 *          reorder, focus after every change, Escape and the dirty guard, ARIA
 *          names - and the lifecycle error classes of the plan (K2, K3, K5, K7):
 *          (a) a late answer after the user moved on, (b) the newer open wish
 *          wins, (c) rebuilds per state change, (d) CSP violations, (e) render
 *          time (median of 50, reported, not asserted).
 * Run: npm run test:quick-links-browser (builds the test layout first, hangs in
 *      test:document-guards and in the CI job `renderer-browser`).
 *
 * Behaviour only: the suite reads no source text. It drives the module the
 * dashboard tile imports (`/components/quick-links-manager.js`) inside the
 * signed-in app served from dist/ in the module layout, against the real
 * server, API and database of test/document-guards-harness.js. Every case
 * starts from the snapshot after seed and sign-in (`harness.reset()`) and
 * creates its own links through the API, so the date the seed ran on does not
 * matter: the manager reads no date, no clock and no random value.
 *
 * Focus after a change (K3, changed on purpose in P1): the manager comes back
 * with the focus on the row the change came from - the edited or added row's
 * edit button, after a delete the row that took its place, then the one
 * before it, then "Add". Until P1 the rebuilt manager took its own first focus
 * (close button after add and edit, title after delete).
 */

import { test, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, openPage, clickPastDeadTime } from './document-guards-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const LOCALE = 'en';
const MANAGER = '#shared-modal-overlay #quick-link-manage-list';
const FORM = '#shared-modal-overlay .quick-link-form';
const NO_DIALOG = { overlays: 0, manager: false, form: false, title: null };
// Module paths travel into the page as arguments: inside page.evaluate they are
// browser URLs, not files the type checker could resolve.
const MODULE = '/components/quick-links-manager.js';
const API = '/api.js';
const I18N = '/i18n.js';
const MODAL = '/components/modal.js';

/** @typedef {import('puppeteer').Page} Page */
/** @typedef {import('puppeteer').HTTPRequest} HTTPRequest */

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** Console and page errors per page. @type {WeakMap<Page, string[]>} */
const pageErrors = new WeakMap();

before(async () => {
  harness = await startHarness();
});

// The runtime per case after the reset (server restart on the snapshot),
// for the comparison with test:component-harness.
let started = 0;
beforeEach(async () => {
  await harness.reset();
  started = performance.now();
});

afterEach((t) => {
  console.log(`# ${(performance.now() - started).toFixed(1)} ms: ${t.name}`);
});

after(async () => {
  await harness?.close();
});

// --------------------------------------------------------
// Page, probe and network helpers
// --------------------------------------------------------

/**
 * The request hook of test/document-guards-harness.js (`openPage`): a function
 * that answers or holds a request and returns true, or null.
 * @param {Page} page @param {((req: HTTPRequest) => boolean) | null} fn
 */
function intercept(page, fn) {
  /** @type {any} */ (page).__yuvomiRequestInterceptor = fn;
}

/**
 * Installs the probe on the open app page: CSP violations, rebuild counters
 * and the onChange counter. A rebuild is a list or form element the document
 * has not seen before - a node that is only moved (parked under a confirm
 * dialog and put back) does not count.
 * @param {Page} page
 */
async function instrument(page) {
  await page.evaluate(() => {
    /** @type {{ csp: string[], renders: Record<string, number>, changes: number, opened: Promise<unknown>[] }} */
    const probe = { csp: [], renders: { manager: 0, form: 0 }, changes: 0, opened: [] };
    /** @type {any} */ (window).__probe = probe;
    document.addEventListener('securitypolicyviolation', (event) => {
      probe.csp.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
    const seen = new WeakSet();
    const count = () => {
      for (const [kind, selector] of [['manager', '#quick-link-manage-list, .quick-link-manage-empty'], ['form', '.quick-link-form']]) {
        for (const el of document.querySelectorAll(selector)) {
          if (seen.has(el)) continue;
          seen.add(el);
          probe.renders[kind] += 1;
        }
      }
    };
    new MutationObserver(count).observe(document.body, { childList: true, subtree: true });
  });
}

/**
 * Where an edit form puts its first focus on this machine. modal.js
 * resolveInitialFocus('edit') gives a finger (`hover: none`) the sheet title,
 * so no keyboard covers the form, and a pointer the first field. Headless
 * Chromium on a CI runner has no pointing device and matches `hover: none`, a
 * desktop machine does not; neither CDP `Emulation.setEmulatedMedia` nor
 * Puppeteer's emulateMediaFeatures move `hover` (measured 01.12.: only touch
 * emulation does, and only towards the finger). So the case reads the state
 * the page reports and expects the branch that belongs to it.
 * @param {Page} page
 */
async function editEntryFocus(page) {
  const finger = await page.evaluate(() => matchMedia('(hover: none)').matches);
  return finger ? '#shared-modal-title' : '#quick-link-name';
}

/** Opens a signed-in app page with the probe installed and the error logs attached. */
async function appPage() {
  const page = await openPage(harness, { device: 'desktop', locale: LOCALE });
  await page.emulateTimezone('Europe/Berlin');
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (/** @type {Error} */ err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (/** @type {import('puppeteer').ConsoleMessage} */ msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  pageErrors.set(page, errors);
  await instrument(page);
  return page;
}

/**
 * Runs one case on a fresh page and checks what every case owes: no CSP
 * violation (K5) and no uncaught error.
 * @param {(page: Page) => Promise<void>} probe
 * @param {{ allowErrors?: RegExp | null }} [opts] console errors the case itself provokes
 */
async function withPage(probe, { allowErrors = null } = {}) {
  const page = await appPage();
  try {
    await probe(page);
    const csp = await page.evaluate(() => /** @type {any} */ (window).__probe?.csp ?? []);
    assert.deepEqual(csp, [], 'the manager caused CSP violations');
    const errors = (pageErrors.get(page) ?? []).filter((line) => !(allowErrors && allowErrors.test(line)));
    assert.deepEqual(errors, [], 'the page reported errors');
  } finally {
    intercept(page, null);
    await page.close();
  }
}

/**
 * Creates links through the real API in order and returns their ids.
 * @param {Page} page @param {{ name: string, url: string }[]} links
 */
async function seedLinks(page, links) {
  return page.evaluate(async (list, apiPath) => {
    const { api } = await import(apiPath);
    const ids = [];
    for (const link of list) {
      const { data } = await api.post('/quick-links', { visibility: 'all', ...link });
      ids.push(data.id);
    }
    return ids;
  }, links, API);
}

/** The names on the server, in its order. @param {Page} page */
async function serverNames(page) {
  return page.evaluate(async () => {
    const res = await fetch('/api/v1/quick-links', { credentials: 'same-origin' });
    return (await res.json()).data.map((/** @type {{ name: string }} */ link) => link.name);
  });
}

/**
 * Asks for the manager the way the dashboard tile does. The promise of the
 * call stays on the page (`__probe.opened`) so a case can wait for a late
 * answer to be handled.
 * @param {Page} page
 */
async function requestManager(page) {
  await page.evaluate((path) => {
    const probe = /** @type {any} */ (window).__probe;
    const call = import(path).then((m) => m.openQuickLinksManager({
      onChange: () => { probe.changes += 1; },
    }));
    probe.opened.push(call);
  }, MODULE);
}

/** @param {Page} page */
async function openManager(page) {
  await requestManager(page);
  await page.waitForSelector(`${MANAGER}, #shared-modal-overlay .quick-link-manage-empty`);
  await quiet(page);
}

/** Waits until every manager call made so far has returned. @param {Page} page */
async function managerCallsDone(page) {
  await page.evaluate(() => Promise.allSettled(/** @type {any} */ (window).__probe.opened));
}

/**
 * Lets the frame-delayed work of the modal layer run out: the initial focus
 * comes 50 ms after opening, refocusAfterRender in the next frame.
 * @param {Page} page
 */
async function quiet(page) {
  try {
    await page.waitForNetworkIdle({ idleTime: 100, timeout: 600 });
  } catch { /* a polling module never idles; the wait below still applies */ }
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)));
  }));
}

/** What holds the focus, in the words of this suite. @param {Page} page */
async function focusOf(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'body';
    const row = /** @type {HTMLElement | null} */ (el.closest('.quick-link-manage-row'));
    if (row && el.matches('[data-sortable-handle]')) return `handle:${row.dataset.name}`;
    if (row && el.matches('[data-edit]')) return `edit:${row.dataset.name}`;
    if (el.id) return `#${el.id}`;
    return `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`;
  });
}

/** The rows of the open manager with their accessible names. @param {Page} page */
async function rows(page) {
  return page.$$eval('#shared-modal-overlay .quick-link-manage-row', (items) => items.map((li) => ({
    name: li.querySelector('.quick-link-manage-row__name')?.textContent ?? '',
    host: li.querySelector('.quick-link-manage-row__host')?.textContent ?? '',
    edit: li.querySelector('[data-edit]')?.getAttribute('aria-label') ?? null,
    handle: li.querySelector('[data-sortable-handle]')?.getAttribute('aria-label') ?? null,
  })));
}

/**
 * Translates through the app's own i18n, so the suite reads no locale file.
 * @param {Page} page @param {string} key @param {Record<string, unknown>} [params]
 * @returns {Promise<string>}
 */
async function tr(page, key, params) {
  return page.evaluate(async (k, p, path) => (await import(path)).t(k, p), key, params ?? {}, I18N);
}

/** @param {Page} page @param {string} name @param {number} index @param {number} total */
async function handleLabel(page, name, index, total) {
  return `${await tr(page, 'shopping.reorderHandle', { name })}, ${await tr(page, 'shopping.reorderPosition', { index, total })}`;
}

/** @param {HTTPRequest} req @param {string} method @param {string} pathname */
const isApi = (req, method, pathname) => req.method() === method && new URL(req.url()).pathname === `/api/v1${pathname}`;

/**
 * Holds the next request that matches until the case releases it.
 * `release()` lets it through, `respond(status, body)` answers it instead.
 * @param {Page} page @param {string} method
 * @param {string | ((pathname: string) => boolean)} pathname below /api/v1, or a test on the full path
 */
function holdNext(page, method, pathname) {
  /** @type {HTTPRequest | null} */
  let held = null;
  /** @type {(req: HTTPRequest) => void} */
  let arrive = () => {};
  /** @type {Promise<HTTPRequest>} */
  const arrived = new Promise((resolve, reject) => {
    arrive = resolve;
    // A request that never comes fails the case instead of hanging the suite.
    setTimeout(() => reject(new Error(`${method} ${String(pathname)} never came`)), 15000).unref();
  });
  // A case that fails before it awaits `arrived` must not leave the timeout as
  // an unhandled rejection that lands in a later case; awaiting still throws.
  arrived.catch(() => {});
  intercept(page, (req) => {
    const path = new URL(req.url()).pathname;
    const match = typeof pathname === 'function' ? pathname(path) : path === `/api/v1${pathname}`;
    if (held || req.method() !== method || !match) return false;
    held = req;
    intercept(page, null);
    arrive(req);
    return true;
  });
  const request = () => {
    if (!held) throw new Error(`${method} ${String(pathname)} is not held`);
    return held;
  };
  return {
    arrived,
    release: () => request().continue(),
    /** @param {number} status @param {unknown} body */
    respond: (status, body) => request().respond({ status, contentType: 'application/json', body: JSON.stringify(body) }),
  };
}

/**
 * The dialogs as they stand once no dialog is still leaving.
 *
 * A DIALOG THAT CLOSES STAYS IN THE DOCUMENT UNTIL ITS EXIT HAS RUN (#3327).
 * closeModal() marks the overlay `modal-overlay--closing`, hands the page
 * back at once, and removes the node on `animationend` of the panel (a 400 ms
 * net in modal.js catches an end that never comes). "Discard" in the
 * unsaved-changes confirm runs two exits one after the other: the confirm
 * leaves first (~200 ms), only then the form (~360 ms in all). `quiet()`
 * waits for time, not for that: with the network idle it is ~340 ms, and the
 * discarded form was read as still open (CI run 49515123264; reproduced with
 * quiet() at its idle-network length, and every time once the exits also ran
 * into their 400 ms nets). So the read waits for the close itself - no
 * overlay in its exit - and only then looks. A dialog that never starts to close, or a
 * manager that comes back, is no `--closing` overlay and is read as it is.
 * @param {Page} page
 */
async function dialogState(page) {
  await page.waitForFunction(() => !document.querySelector('dialog.modal-overlay--closing'), { timeout: 5000 })
    .catch(() => { /* still leaving after 5 s: read what is there, the assertion says the rest */ });
  return page.evaluate(() => ({
    overlays: document.querySelectorAll('dialog.modal-overlay').length,
    manager: Boolean(document.querySelector('#quick-link-manage-list, .quick-link-manage-empty')),
    form: Boolean(document.querySelector('.quick-link-form')),
    title: document.querySelector('#shared-modal-title')?.textContent ?? null,
  }));
}

/** SPA navigation the way a link in the app does it. @param {Page} page @param {string} path */
async function navigate(page, path) {
  await page.evaluate((p) => /** @type {any} */ (window).yuvomi.navigate(p), path);
  await page.waitForFunction((p) => window.location.pathname === p, {}, path);
  await quiet(page);
}

/** @param {Page} page @param {string} selector */
async function clickIn(page, selector) {
  await page.$eval(selector, (el) => /** @type {HTMLElement} */ (el).click());
}

/** @param {Page} page @param {string} name */
async function clickEdit(page, name) {
  await clickIn(page, `#shared-modal-overlay .quick-link-manage-row[data-name="${name}"] [data-edit]`);
  await page.waitForSelector(FORM);
  await quiet(page);
}

/** @param {Page} page @param {string} selector @param {string} value */
async function setValue(page, selector, value) {
  await page.$eval(selector, (el, v) => {
    const input = /** @type {HTMLInputElement} */ (el);
    input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

/** @param {Page} page @param {string} selector */
async function valueOf(page, selector) {
  return page.$eval(selector, (el) => /** @type {HTMLInputElement} */ (el).value);
}

/** @param {Page} page @param {string} name */
async function focusHandle(page, name) {
  await page.$eval(`${MANAGER} .quick-link-manage-row[data-name="${name}"] [data-sortable-handle]`, (el) => /** @type {HTMLElement} */ (el).focus());
}

/**
 * @param {Page} page
 * @returns {Promise<{ renders: { manager: number, form: number }, changes: number }>}
 */
async function probeState(page) {
  return page.evaluate(() => {
    const probe = /** @type {any} */ (window).__probe;
    return { renders: { ...probe.renders }, changes: probe.changes };
  });
}

/** @param {Page} page */
async function rowNames(page) {
  return (await rows(page)).map((r) => r.name);
}

/** @param {Page} page @param {number} count */
async function waitForRows(page, count) {
  await page.waitForFunction((n) => document.querySelectorAll('#shared-modal-overlay #quick-link-manage-list .quick-link-manage-row').length === n, {}, count);
}

const THREE = [
  { name: 'Alpha', url: 'https://alpha.example' },
  { name: 'Bravo', url: 'https://bravo.example/path' },
  { name: 'Charlie', url: 'https://charlie.example' },
];

// --------------------------------------------------------
// Behaviour: list, add, edit, delete, reorder, Escape
// --------------------------------------------------------

test('list: empty state, then rows in server order with host, edit and handle names', async () => {
  await withPage(async (page) => {
    await openManager(page);
    const empty = await page.$eval('#shared-modal-overlay .quick-link-manage-empty', (el) => el.textContent?.trim());
    assert.equal(empty, await tr(page, 'quickLinks.emptyManage'));
    assert.equal(await page.$('#shared-modal-overlay [data-sortable-handle]'), null);
    assert.equal((await dialogState(page)).title, await tr(page, 'quickLinks.manageTitle'));
    await page.keyboard.press('Escape');
    await quiet(page);

    await seedLinks(page, [THREE[0]]);
    await openManager(page);
    const single = await rows(page);
    assert.equal(single.length, 1);
    assert.equal(single[0].handle, null, 'a single link has no order and no handle');

    await seedLinks(page, THREE.slice(1));
    await page.keyboard.press('Escape');
    await quiet(page);
    await openManager(page);
    const expected = [];
    for (const [i, link] of THREE.entries()) {
      expected.push({
        name: link.name,
        host: new URL(link.url).host,
        edit: await tr(page, 'quickLinks.editOne', { name: link.name }),
        handle: await handleLabel(page, link.name, i + 1, THREE.length),
      });
    }
    assert.deepEqual(await rows(page), expected);
    assert.equal(
      await page.$eval('#shared-modal-overlay .modal-panel__close', (el) => el.getAttribute('aria-label')),
      await tr(page, 'modal.closeLabel'),
    );
  });
});

test('add: the form opens on the name field, saving reopens the manager with the new row last', async () => {
  await withPage(async (page) => {
    await seedLinks(page, [THREE[0]]);
    await openManager(page);
    await clickIn(page, '#quick-link-add');
    await page.waitForSelector(FORM);
    await quiet(page);
    assert.equal((await dialogState(page)).title, await tr(page, 'quickLinks.addTitle'));
    assert.equal(await focusOf(page), '#quick-link-name');
    assert.equal(
      await page.$eval('#quick-link-icon-trigger', (el) => el.getAttribute('aria-label')),
      await tr(page, 'quickLinks.iconChoose'),
    );

    await setValue(page, '#quick-link-name', 'Router');
    await setValue(page, '#quick-link-url', 'https://router.example');
    await clickIn(page, '#quick-link-save');
    await waitForRows(page, 2);
    await quiet(page);

    assert.deepEqual(await rowNames(page), ['Alpha', 'Router']);
    assert.deepEqual(await serverNames(page), ['Alpha', 'Router']);
    assert.equal((await probeState(page)).changes, 1);
    assert.equal(await focusOf(page), 'edit:Router', 'the focus is on the row that was added');
  });
});

test('edit: the form opens prefilled, saving reopens the manager with the new name', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    await clickEdit(page, 'Bravo');
    assert.equal((await dialogState(page)).title, await tr(page, 'quickLinks.editTitle'));
    assert.equal(await valueOf(page, '#quick-link-name'), 'Bravo');
    assert.equal(await valueOf(page, '#quick-link-url'), 'https://bravo.example/path');
    assert.equal(await focusOf(page), await editEntryFocus(page));

    await setValue(page, '#quick-link-name', 'Bravo Two');
    await clickIn(page, '#quick-link-save');
    await page.waitForSelector(`${MANAGER} .quick-link-manage-row[data-name="Bravo Two"]`);
    await quiet(page);

    assert.deepEqual(await rowNames(page), ['Alpha', 'Bravo Two']);
    assert.deepEqual(await serverNames(page), ['Alpha', 'Bravo Two']);
    assert.equal((await probeState(page)).changes, 1);
    assert.equal(await focusOf(page), 'edit:Bravo Two', 'the focus is back on the row that was edited');
  });
});

test('edit on a finger: the form gives the sheet title the first focus', async () => {
  await withPage(async (page) => {
    // Touch emulation is the one lever that moves `hover` (towards the
    // finger), so this branch holds on every machine; the case above checks
    // whichever branch the machine itself reports.
    // Switching touch on reloads the page, which drops the probe: install it again.
    const viewport = page.viewport();
    assert.ok(viewport, 'the page has no viewport');
    await page.setViewport({ ...viewport, hasTouch: true });
    await instrument(page);
    assert.equal(await page.evaluate(() => matchMedia('(hover: none)').matches), true, 'touch emulation did not apply');
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    await clickEdit(page, 'Bravo');
    assert.equal(await focusOf(page), '#shared-modal-title');
  });
});

test('delete: confirming removes the link and reopens the manager without it', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    await clickEdit(page, 'Alpha');
    await clickIn(page, '#quick-link-delete');
    await clickPastDeadTime(page, '#confirm-modal-ok');
    await waitForRows(page, 1);
    await quiet(page);

    assert.deepEqual(await rowNames(page), ['Bravo']);
    assert.deepEqual(await serverNames(page), ['Bravo']);
    assert.equal((await probeState(page)).changes, 1);
    assert.equal(await focusOf(page), 'edit:Bravo', 'the focus is on the row that took the deleted one\'s place');
  });
});

test('focus after delete: the row before the last one, then "Add" when the list is empty', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    await clickEdit(page, 'Bravo');
    await clickIn(page, '#quick-link-delete');
    await clickPastDeadTime(page, '#confirm-modal-ok');
    await waitForRows(page, 1);
    await quiet(page);
    assert.equal(await focusOf(page), 'edit:Alpha', 'the last row is gone: the one before it');

    await clickEdit(page, 'Alpha');
    await clickIn(page, '#quick-link-delete');
    await clickPastDeadTime(page, '#confirm-modal-ok');
    await page.waitForSelector('#shared-modal-overlay .quick-link-manage-empty');
    await quiet(page);
    assert.equal(await focusOf(page), '#quick-link-add', 'no row left: the way to add one');
  });
});

test('reorder: arrow keys on the handle move the row, keep the focus and save the order', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE);
    await openManager(page);
    await focusHandle(page, 'Alpha');
    const saved = page.waitForResponse((res) => isApi(res.request(), 'PUT', '/quick-links/order'));
    await page.keyboard.press('ArrowDown');
    assert.equal((await saved).status(), 200);
    await quiet(page);

    assert.deepEqual(await rowNames(page), ['Bravo', 'Alpha', 'Charlie']);
    assert.equal(await focusOf(page), 'handle:Alpha');
    assert.equal((await rows(page))[1].handle, await handleLabel(page, 'Alpha', 2, 3));
    assert.deepEqual(await serverNames(page), ['Bravo', 'Alpha', 'Charlie']);
    assert.equal((await probeState(page)).changes, 1);

    // A new manager reads the saved order back from the server.
    await page.keyboard.press('Escape');
    await quiet(page);
    await openManager(page);
    assert.deepEqual(await rowNames(page), ['Bravo', 'Alpha', 'Charlie']);
  });
});

test('Escape: a clean form closes at once, a dirty one asks first and keeps the input on cancel', async () => {
  await withPage(async (page) => {
    await seedLinks(page, [THREE[0]]);
    await openManager(page);
    await clickIn(page, '#quick-link-add');
    await page.waitForSelector(FORM);
    await quiet(page);
    await page.keyboard.press('Escape');
    await quiet(page);
    assert.deepEqual(await dialogState(page), NO_DIALOG, 'a clean form closes, and the manager it replaced does not come back');

    await openManager(page);
    await clickIn(page, '#quick-link-add');
    await page.waitForSelector(FORM);
    await quiet(page);
    await page.type('#quick-link-name', 'Half typed');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#confirm-modal-cancel');
    assert.equal(
      await page.$eval('#confirm-modal-cancel', (el) => el.closest('dialog')?.querySelector('h2, .modal-confirm__message, p')?.textContent?.trim()),
      await tr(page, 'modal.unsavedChanges'),
    );
    await clickPastDeadTime(page, '#confirm-modal-cancel');
    await page.waitForSelector(FORM);
    await quiet(page);
    assert.equal(await valueOf(page, '#quick-link-name'), 'Half typed');
    assert.equal(await focusOf(page), '#quick-link-name', 'cancel puts the focus back where the typing was');

    await page.keyboard.press('Escape');
    await clickPastDeadTime(page, '#confirm-modal-ok');
    await quiet(page);
    assert.deepEqual(await dialogState(page), NO_DIALOG);
    assert.deepEqual(await serverNames(page), ['Alpha'], 'discarding saved nothing');
  });
});

test('reload fails after a save: no dialog stays, the focus lands on the page root', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    await clickEdit(page, 'Alpha');
    const list = holdNext(page, 'GET', '/quick-links');
    await setValue(page, '#quick-link-name', 'Alpha Two');
    await clickIn(page, '#quick-link-save');
    await list.arrived;
    await list.respond(500, { error: 'probe', code: 500 });
    await managerCallsDone(page);
    await quiet(page);
    assert.deepEqual(await dialogState(page), NO_DIALOG);
    assert.deepEqual(await serverNames(page), ['Alpha Two', 'Bravo'], 'the save itself went through');
    const focus = await focusOf(page);
    console.log(`# focus after a failed reload: ${focus}`);
    // Today the modal layer's own refocus lands on the page root; removing
    // refocusAfterRender() from the manager changes nothing here (P0 finding).
    assert.equal(focus, '#main-content');
  }, { allowErrors: /status of 500/ });
});

// --------------------------------------------------------
// Error class (a): a late answer after the user moved on
// --------------------------------------------------------

test('late answer: the reload list arriving after another dialog came and went opens nothing', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    await clickEdit(page, 'Alpha');
    const list = holdNext(page, 'GET', '/quick-links');
    await setValue(page, '#quick-link-name', 'Alpha Two');
    await clickIn(page, '#quick-link-save');
    await list.arrived;
    await quiet(page);
    await page.evaluate(async (path) => {
      const { openModal } = await import(path);
      openModal({ title: 'Another dialog', content: '<p id="another-dialog">Another</p>' });
    }, MODAL);
    await page.waitForSelector('#another-dialog');
    await quiet(page);
    await page.keyboard.press('Escape');
    await quiet(page);
    const before = await probeState(page);

    await list.release();
    await managerCallsDone(page);
    await quiet(page);
    assert.deepEqual(await dialogState(page), NO_DIALOG);
    assert.equal((await probeState(page)).renders.manager, before.renders.manager, 'the late list rendered');
  });
});

test('late answer: the first list arriving after a route change opens nothing', async () => {
  await withPage(async (page) => {
    await seedLinks(page, [THREE[0]]);
    const list = holdNext(page, 'GET', '/quick-links');
    await requestManager(page);
    await list.arrived;
    await navigate(page, '/tasks');

    await list.release();
    await managerCallsDone(page);
    await quiet(page);
    assert.deepEqual(await dialogState(page), NO_DIALOG);
    assert.equal((await probeState(page)).renders.manager, 0);
  });
});

// pr-reviewer, Phase 3 P3: an order save that answers after a form came back
// wrote its old ids over the list the form had just loaded; a later refused
// move then went back to that old list, and the new row was gone.
test('order: a save still running when a form comes back keeps the new row on a later refusal', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE);
    await openManager(page);
    const first = holdNext(page, 'PUT', '/quick-links/order');
    await focusHandle(page, 'Alpha');
    await page.keyboard.press('ArrowDown');
    await first.arrived;
    await clickIn(page, '#quick-link-add');
    await page.waitForSelector(FORM);
    await quiet(page);
    await setValue(page, '#quick-link-name', 'Router');
    await setValue(page, '#quick-link-url', 'https://router.example');
    const created = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/quick-links');
    await clickIn(page, '#quick-link-save');
    await created;
    // Room for the reload after the form, which must not overtake the save.
    await new Promise((resolve) => setTimeout(resolve, 400));
    await first.release();
    await waitForRows(page, 4);
    await quiet(page);
    assert.deepEqual(await rowNames(page), ['Bravo', 'Alpha', 'Charlie', 'Router']);

    const refused = holdNext(page, 'PUT', '/quick-links/order');
    await focusHandle(page, 'Router');
    await page.keyboard.press('ArrowUp');
    await refused.arrived;
    await refused.respond(500, { error: 'probe', code: 500 });
    await quiet(page);
    assert.deepEqual(await rowNames(page), ['Bravo', 'Alpha', 'Charlie', 'Router'], 'the refused move took the new row away');
  }, { allowErrors: /status of 500/ });
});

// The gap between the new address and the new page (pr-reviewer, Phase 3 P3):
// the router pushes the address at once, but the page signal only falls once the
// next page's module and stylesheet have loaded. A list that answers in between must not open
// the manager over the page that is leaving. The stylesheet request is held (the
// module itself is warmed in idle time and may never ask the network), so the
// answer lands right inside that gap.
test('late answer: a list arriving while the next page still loads opens nothing', async () => {
  await withPage(async (page) => {
    await seedLinks(page, [THREE[0]]);
    const list = holdNext(page, 'GET', '/quick-links');
    await requestManager(page);
    await list.arrived;
    const next = holdNext(page, 'GET', (p) => p === '/styles/tasks.css');
    await page.evaluate(() => { void (/** @type {any} */ (window).yuvomi.navigate('/tasks')); });
    await next.arrived;
    await page.waitForFunction(() => window.location.pathname === '/tasks');

    await list.release();
    await managerCallsDone(page);
    await quiet(page);
    const during = await dialogState(page);
    await next.release();
    await page.waitForFunction(() => Boolean(document.querySelector('#main-content [data-page="tasks"], #main-content .tasks-page, #main-content > *')));
    await quiet(page);
    assert.deepEqual(during, NO_DIALOG, 'the manager opened over the leaving page');
    assert.deepEqual(await dialogState(page), NO_DIALOG);
    assert.equal((await probeState(page)).renders.manager, 0);
  });
});

for (const outcome of ['saved', 'refused']) {
  test(`late answer: a reorder ${outcome} after the manager closed opens nothing`, async () => {
    await withPage(async (page) => {
      await seedLinks(page, THREE);
      await openManager(page);
      const order = holdNext(page, 'PUT', '/quick-links/order');
      await focusHandle(page, 'Alpha');
      await page.keyboard.press('ArrowDown');
      await order.arrived;
      await page.keyboard.press('Escape');
      await quiet(page);
      const before = await probeState(page);

      if (outcome === 'saved') await order.release();
      else await order.respond(500, { error: 'probe', code: 500 });
      await quiet(page);
      assert.deepEqual(await dialogState(page), NO_DIALOG);
      assert.equal((await probeState(page)).renders.manager, before.renders.manager);
      assert.deepEqual(await serverNames(page), outcome === 'saved' ? ['Bravo', 'Alpha', 'Charlie'] : ['Alpha', 'Bravo', 'Charlie']);
    }, { allowErrors: /status of 500/ });
  });
}

// Red on main (P0 finding, held as `todo` until P1): the reload after a save
// captured its open context only after the save, on the new route.
test('late answer: a save finishing after a route change does not open the manager on the new page', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    await clickEdit(page, 'Alpha');
    const save = holdNext(page, 'PUT', (p) => /^\/api\/v1\/quick-links\/\d+$/.test(p));
    await setValue(page, '#quick-link-name', 'Alpha Two');
    await clickIn(page, '#quick-link-save');
    await save.arrived;
    await navigate(page, '/tasks');
    const before = await probeState(page);

    await save.release();
    await page.waitForFunction((n) => /** @type {any} */ (window).__probe.changes > n, {}, before.changes);
    await managerCallsDone(page);
    await quiet(page);
    assert.equal((await dialogState(page)).manager, false, 'the manager opened on /tasks after the user had left');
  });
});

for (const leave of ['another dialog', 'Escape']) {
  // Red on main: the reload after the save captured its open context after
  // the save, so the manager came back over whatever the user did meanwhile.
  test(`late answer: a save answering after ${leave} took the form away does not reopen the manager, the overview still reloads`, async () => {
    await withPage(async (page) => {
      await seedLinks(page, THREE.slice(0, 2));
      await openManager(page);
      await clickEdit(page, 'Alpha');
      const save = holdNext(page, 'PUT', (p) => /^\/api\/v1\/quick-links\/\d+$/.test(p));
      // Escape closes only a clean form at once (a dirty one asks first), so
      // that variant saves the name unchanged.
      if (leave === 'another dialog') await setValue(page, '#quick-link-name', 'Alpha Two');
      await clickIn(page, '#quick-link-save');
      await save.arrived;
      if (leave === 'another dialog') {
        await page.evaluate(async (path) => {
          const { openModal } = await import(path);
          openModal({ title: 'Another dialog', content: '<p id="another-dialog">Another</p>' });
        }, MODAL);
        await page.waitForSelector('#another-dialog');
        await quiet(page);
      }
      await page.keyboard.press('Escape');
      await quiet(page);
      const before = await probeState(page);

      await save.release();
      await page.waitForFunction((n) => /** @type {any} */ (window).__probe.changes > n, {}, before.changes);
      await managerCallsDone(page);
      await quiet(page);
      assert.deepEqual(await dialogState(page), NO_DIALOG);
      assert.equal((await probeState(page)).renders.manager, before.renders.manager, 'the manager came back after the user left it');
      assert.deepEqual(await serverNames(page), [leave === 'another dialog' ? 'Alpha Two' : 'Alpha', 'Bravo'], 'the save itself went through');
    });
  });
}

// --------------------------------------------------------
// Error class (b): the newer open wish wins
// --------------------------------------------------------

test('newer wish wins: a stale first list arriving after the second opened is dropped', async () => {
  await withPage(async (page) => {
    await seedLinks(page, [THREE[0]]);
    const first = holdNext(page, 'GET', '/quick-links');
    await requestManager(page);
    await first.arrived;
    await openManager(page);
    const panel = await page.$('#shared-modal-overlay .modal-panel');
    const before = await probeState(page);

    await first.respond(200, { data: [{ id: 9999, name: 'Stale', url: 'https://stale.example', color: null, visibility: 'all', can_edit: true }] });
    await managerCallsDone(page);
    await quiet(page);
    assert.deepEqual(await rowNames(page), ['Alpha']);
    assert.equal((await probeState(page)).renders.manager, before.renders.manager, 'the stale list rendered');
    assert.equal(await page.evaluate((el) => Boolean(el?.isConnected), panel), true, 'the open manager was replaced');
  });
});

// --------------------------------------------------------
// Error class (c): rebuilds per state change (K3)
// --------------------------------------------------------

test('rebuild count: add, edit and delete rebuild the manager once, reorder not at all', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    /** @type {Record<string, { manager: number, form: number }>} */
    const counts = {};
    /** @param {string} name @param {() => Promise<void>} act */
    const step = async (name, act) => {
      const before = await probeState(page);
      await act();
      await quiet(page);
      const now = await probeState(page);
      counts[name] = {
        manager: now.renders.manager - before.renders.manager,
        form: now.renders.form - before.renders.form,
      };
    };

    await step('reorder', async () => {
      await focusHandle(page, 'Alpha');
      const saved = page.waitForResponse((res) => isApi(res.request(), 'PUT', '/quick-links/order'));
      await page.keyboard.press('ArrowDown');
      await saved;
    });
    await step('add', async () => {
      await clickIn(page, '#quick-link-add');
      await page.waitForSelector(FORM);
      await quiet(page);
      await setValue(page, '#quick-link-name', 'Delta');
      await setValue(page, '#quick-link-url', 'https://delta.example');
      await clickIn(page, '#quick-link-save');
      await page.waitForSelector(`${MANAGER} .quick-link-manage-row[data-name="Delta"]`);
    });
    await step('edit', async () => {
      await clickEdit(page, 'Delta');
      await setValue(page, '#quick-link-name', 'Echo');
      await clickIn(page, '#quick-link-save');
      await page.waitForSelector(`${MANAGER} .quick-link-manage-row[data-name="Echo"]`);
    });
    await step('delete', async () => {
      await clickEdit(page, 'Echo');
      await clickIn(page, '#quick-link-delete');
      await clickPastDeadTime(page, '#confirm-modal-ok');
      await waitForRows(page, 2);
    });
    console.log(`# rebuilds per change: ${JSON.stringify(counts)}`);
    assert.deepEqual(counts, {
      reorder: { manager: 0, form: 0 },
      add: { manager: 1, form: 1 },
      edit: { manager: 1, form: 1 },
      delete: { manager: 1, form: 1 },
    });
  });
});

// --------------------------------------------------------
// Behaviour cases that replace source-text readers (P1)
// --------------------------------------------------------

/**
 * Whether SortableJS holds an instance on the element: `Sortable.get()` of the
 * vendored build the app loads; destroy() empties it.
 * @param {Page} page @param {import('puppeteer').ElementHandle<Element>} list
 */
async function hasSortable(page, list) {
  return page.evaluate(async (el, path) => Boolean((await import(path)).default.get(el)), list, '/vendor/sortablejs/sortable.esm.min.js');
}

// Was a regex on the source in test-manager-endzone.js (`onClose: () =>
// manageSortables.clear()`, clear before add).
test('sortable: a rebuilt manager frees the instance of the old list, closing frees the last one', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE.slice(0, 2));
    await openManager(page);
    const first = /** @type {import('puppeteer').ElementHandle<Element>} */ (await page.$(MANAGER));
    await page.waitForFunction(async (el, path) => Boolean((await import(path)).default.get(el)), {}, first, '/vendor/sortablejs/sortable.esm.min.js');

    await clickIn(page, '#quick-link-add');
    await page.waitForSelector(FORM);
    await quiet(page);
    await setValue(page, '#quick-link-name', 'Charlie');
    await setValue(page, '#quick-link-url', 'https://charlie.example');
    await clickIn(page, '#quick-link-save');
    await waitForRows(page, 3);
    await quiet(page);
    const second = /** @type {import('puppeteer').ElementHandle<Element>} */ (await page.$(MANAGER));
    assert.equal(await hasSortable(page, first), false, 'the list of the first manager still holds its instance');
    assert.equal(await hasSortable(page, second), true, 'the rebuilt list has no instance');

    await page.keyboard.press('Escape');
    await quiet(page);
    assert.equal(await hasSortable(page, second), false, 'closing left the instance behind');
  });
});

// Was a regex on the source in test-icon-picker-request.js (every
// openIconPicker() call names its `owner`).
test('icon picker: a symbol list that is ready only after the form closed opens nothing', async () => {
  await withPage(async (page) => {
    await seedLinks(page, [THREE[0]]);
    await openManager(page);
    await clickEdit(page, 'Alpha');
    const sheet = holdNext(page, 'GET', (p) => p === '/styles/icon-picker.css');
    await clickIn(page, '#quick-link-icon-symbol');
    await sheet.arrived;
    await page.keyboard.press('Escape');
    await quiet(page);
    assert.deepEqual(await dialogState(page), NO_DIALOG);

    await sheet.release();
    await quiet(page);
    assert.equal(await page.$('dialog.icon-picker'), null, 'the symbol list opened over a page whose form was gone');
  });
});

// --------------------------------------------------------
// Reorder in memory, drawn by the renderer (P2: the first two
// were Node cases on fake lists in test-manager-endzone.js
// until lit-html, which needs a real DOM)
// --------------------------------------------------------

/** The order on screen and what holds the focus. @param {Page} page */
async function orderState(page) {
  return { rows: await rowNames(page), focus: await focusOf(page) };
}

test('reorder refused: the rows go back to the saved order, the focus stays on the handle and the labels follow', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE);
    await openManager(page);
    const order = holdNext(page, 'PUT', '/quick-links/order');
    await focusHandle(page, 'Alpha');
    await page.keyboard.press('ArrowDown');
    await order.arrived;
    assert.deepEqual(await orderState(page), { rows: ['Bravo', 'Alpha', 'Charlie'], focus: 'handle:Alpha' }, 'the step shows at once');

    await order.respond(500, { error: 'probe', code: 500 });
    await quiet(page);
    assert.deepEqual(await orderState(page), { rows: ['Alpha', 'Bravo', 'Charlie'], focus: 'handle:Alpha' });
    assert.equal((await rows(page))[0].handle, await handleLabel(page, 'Alpha', 1, 3));
    assert.deepEqual(await serverNames(page), ['Alpha', 'Bravo', 'Charlie']);
    assert.equal((await probeState(page)).changes, 0, 'a refused order is no change');
  }, { allowErrors: /status of 500/ });
});

test('reorder: one move at a time - a step while the first saves is dropped, a refused first leaves the saved order', async () => {
  await withPage(async (page) => {
    await seedLinks(page, THREE);
    await openManager(page);
    /** @type {string[]} */
    const sent = [];
    page.on('request', (req) => { if (isApi(req, 'PUT', '/quick-links/order')) sent.push(req.postData() ?? ''); });
    const order = holdNext(page, 'PUT', '/quick-links/order');
    await focusHandle(page, 'Alpha');
    await page.keyboard.press('ArrowDown');
    await order.arrived;
    await focusHandle(page, 'Charlie');
    await page.keyboard.press('ArrowUp');
    await quiet(page);
    assert.deepEqual(await orderState(page), { rows: ['Bravo', 'Alpha', 'Charlie'], focus: 'handle:Charlie' }, 'the second step is dropped, not queued');

    await order.respond(500, { error: 'probe', code: 500 });
    await quiet(page);
    assert.deepEqual(await rowNames(page), ['Alpha', 'Bravo', 'Charlie'], 'what shows is what is saved');
    assert.equal(sent.length, 1, `only the first step was sent (${JSON.stringify(sent)})`);
  }, { allowErrors: /status of 500/ });
});

/**
 * Drags the row `name` by its handle onto the row `target` with the mouse
 * (SortableJS runs in fallback mode: pointer events, no native DnD).
 * @param {Page} page @param {string} name @param {string} target
 */
async function dragRow(page, name, target) {
  /** @param {string} selector */
  const box = async (selector) => {
    const b = await (await page.$(selector))?.boundingBox();
    if (!b) throw new Error(`${selector} has no box`);
    return b;
  };
  const from = await box(`${MANAGER} .quick-link-manage-row[data-name="${name}"] [data-sortable-handle]`);
  const to = await box(`${MANAGER} .quick-link-manage-row[data-name="${target}"]`);
  const x = from.x + from.width / 2;
  const startY = from.y + from.height / 2;
  const endY = to.y + (to.y > from.y ? to.height * 0.8 : to.height * 0.2);
  await page.mouse.move(x, startY);
  await page.mouse.down();
  const steps = 15;
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(x, startY + ((endY - startY) * i) / steps);
    await new Promise((r) => setTimeout(r, 30));
  }
  await new Promise((r) => setTimeout(r, 250));
  await page.mouse.up();
}

test('drag: a dropped row lands where it was dropped, and the next keyboard step and drag move the right rows', async () => {
  await withPage(async (page) => {
    await seedLinks(page, [...THREE, { name: 'Delta', url: 'https://delta.example' }]);
    await openManager(page);
    const list = /** @type {import('puppeteer').ElementHandle<Element>} */ (await page.$(MANAGER));
    await page.waitForFunction(async (el, path) => Boolean((await import(path)).default.get(el)), {}, list, '/vendor/sortablejs/sortable.esm.min.js');

    let saved = page.waitForResponse((res) => isApi(res.request(), 'PUT', '/quick-links/order'));
    await dragRow(page, 'Alpha', 'Charlie');
    assert.equal((await saved).status(), 200);
    await quiet(page);
    const afterDrag = await rowNames(page);
    assert.deepEqual(afterDrag, await serverNames(page), 'the screen shows the saved order');
    assert.notEqual(afterDrag[0], 'Alpha', 'the drag moved nothing');

    // The rows must still be where lit-html thinks they are: a keyboard step
    // and a second drag move exactly the rows they name.
    saved = page.waitForResponse((res) => isApi(res.request(), 'PUT', '/quick-links/order'));
    await focusHandle(page, 'Delta');
    await page.keyboard.press('ArrowUp');
    await saved;
    await quiet(page);
    const expected = [...afterDrag];
    const at = expected.indexOf('Delta');
    expected.splice(at - 1, 0, ...expected.splice(at, 1));
    assert.deepEqual(await orderState(page), { rows: expected, focus: 'handle:Delta' });
    assert.deepEqual(await serverNames(page), expected);

    saved = page.waitForResponse((res) => isApi(res.request(), 'PUT', '/quick-links/order'));
    const last = expected[expected.length - 1];
    await dragRow(page, last, expected[0]);
    await saved;
    await quiet(page);
    const screen = await rowNames(page);
    assert.deepEqual(screen, await serverNames(page), 'the second drag shows the saved order');
    assert.equal(screen[0], last, 'the second drag moved the row it held');
    assert.equal(await page.$$eval(`${MANAGER} > li`, (items) => items.length), 4, 'no row doubled or lost');
    const labels = (await rows(page)).map((r) => r.handle);
    const want = [];
    for (const [i, name] of screen.entries()) want.push(await handleLabel(page, name, i + 1, 4));
    assert.deepEqual(labels, want);
  });
});

test('form: typed values survive a redraw - the URL stays after a colour pick, the name drives the monogram', async () => {
  await withPage(async (page) => {
    await seedLinks(page, [THREE[0]]);
    await openManager(page);
    await clickEdit(page, 'Alpha');
    await setValue(page, '#quick-link-url', 'https://typed.example/path');
    await setValue(page, '#quick-link-name', 'Zulu');
    // A colour pick draws the form again (the face takes the colour).
    await clickIn(page, '#shared-modal-overlay .color-picker .color-swatch:not(.color-swatch--active)');
    await quiet(page);
    assert.equal(await valueOf(page, '#quick-link-url'), 'https://typed.example/path');
    assert.equal(await valueOf(page, '#quick-link-name'), 'Zulu');
    assert.equal(await page.$eval('#quick-link-icon-trigger', (el) => el.textContent?.trim()), 'Z');

    await clickIn(page, '#quick-link-save');
    await page.waitForSelector(`${MANAGER} .quick-link-manage-row[data-name="Zulu"]`);
    const [row] = await rows(page);
    assert.equal(row.host, 'typed.example');
  });
});

// --------------------------------------------------------
// Error class (e): render time, reported (K7)
// --------------------------------------------------------

test('render time: median of 50 manager renders with ten links (reported, not asserted)', async () => {
  await withPage(async (page) => {
    await seedLinks(page, Array.from({ length: 10 }, (_, i) => ({ name: `Link ${i + 1}`, url: `https://link${i + 1}.example` })));
    await openManager(page);
    const result = await page.evaluate(async (path, modalPath) => {
      const { openQuickLinksManager } = await import(path);
      const { closeModal } = await import(modalPath);
      /** @type {number[]} */
      const samples = [];
      let rowsSeen = 0;
      for (let i = 0; i < 50; i += 1) {
        performance.mark('ql-render-start');
        await openQuickLinksManager({ onChange: () => {} });
        performance.mark('ql-render-end');
        samples.push(performance.measure('ql-render', 'ql-render-start', 'ql-render-end').duration);
        rowsSeen = document.querySelectorAll('#shared-modal-overlay #quick-link-manage-list .quick-link-manage-row').length;
      }
      await closeModal({ force: true });
      samples.sort((a, b) => a - b);
      return { median: (samples[24] + samples[25]) / 2, min: samples[0], max: samples[49], rows: rowsSeen };
    }, MODULE, MODAL);
    console.log(`# manager render (GET + openModal), 10 links, 50 runs: median ${result.median.toFixed(2)} ms, min ${result.min.toFixed(2)}, max ${result.max.toFixed(2)}`);
    assert.equal(result.rows, 10, 'the measured renders did not draw the list');
  });
});
