/**
 * Module: the dialog signal of components/modal.js in a real browser (Phase 3, P1)
 * Purpose: hold the lifecycle contract of the shared dialog: a late answer
 *          after the dialog closed renders nothing, the newer open wish wins
 *          in either answer order, a route change and a detached page root
 *          end what the old screen started. Two layers per case:
 *          - `token:` the check every caller has today
 *            (captureModalContext/captureOpenContext + isModalContextCurrent),
 *            characterised so the signal rebuild cannot change it;
 *          - `signal:` the AbortSignal the dialog hands to `content` and
 *            `onSave`, the open wish (`beginModalOpen()`) and the context
 *            (`ctx.signal`) - one mechanism behind both layers (plan E4).
 * Run: npm run test:modal-signal-browser (builds the test layout first, hangs
 *      in test:document-guards and in the CI job `renderer-browser`).
 *
 * WHY THE COMPONENT HARNESS (test/component-harness.js) AND NOT A PAGE SUITE:
 * the contract lives in one module and needs no app shell; a case here costs
 * tens of milliseconds against seconds per case in a page suite (P0 measure).
 * The app-level paths (router, dashboard tile, real save) stay in
 * test:quick-links-browser.
 *
 * Behaviour only: the suite reads no source text. Every page-side function
 * sees only its JSON arguments; the module is imported by its source path.
 */

import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DEVICES, startHarness, openPage, gotoRoute, closingDialogDone } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const MODAL = '/components/modal.js';
/** The part the router imports: page signal and route change. */
const LIFECYCLE = '/components/modal/lifecycle.js';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;
/** The harness page's own path, restored after a case moved the URL. */
let home = '';

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness);
  home = await components.page.evaluate(() => window.location.pathname);
  // The app hands every popstate to the overlay register (shell/router/global-events.ts), from the
  // start: the register counts the steps back it takes itself.
  await components.page.evaluate(async (module) => {
    const { handleBackNavigation } = await import(module);
    window.addEventListener('popstate', () => { void handleBackNavigation(); });
  }, '/utils/overlay-history.js');
});

let started = 0;
beforeEach(() => {
  started = performance.now();
});

afterEach(async (t) => {
  console.log(`# ${(performance.now() - started).toFixed(1)} ms: ${t.name}`);
  await components.page.evaluate(async (path, modalPath) => {
    if (window.location.pathname !== path) history.replaceState(null, '', path);
    document.getElementById('main-content')?.remove();
    // A case that bound a page signal and failed before unbinding it must not
    // leave every later context aborted.
    (await import(modalPath)).bindModalsToPage(null);
  }, home, LIFECYCLE);
  await components.clear();
  assert.deepEqual(components.takeErrors(), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

/**
 * Runs `fn(modal, ...args)` in the page with modal.js imported.
 * @template T
 * @param {(modal: any, ...args: any[]) => T | Promise<T>} fn
 * @param {...any} args JSON
 * @returns {Promise<T>}
 */
function inPage(fn, ...args) {
  // A CDP expression like components.render(): the app's CSP forbids eval in
  // the page, and the harness keeps that CSP.
  const expression = `(async () => {
    const modal = { ...await import(${JSON.stringify(MODAL)}), ...await import(${JSON.stringify(LIFECYCLE)}) };
    return (${fn.toString()})(modal, ...${JSON.stringify(args)});
  })()`;
  return /** @type {Promise<T>} */ (components.page.evaluate(expression));
}

// --------------------------------------------------------
// 1. A late answer after the dialog closed renders nothing
// --------------------------------------------------------

test('token: a context taken in a dialog stays current after that dialog closes, until another opens', async () => {
  const seen = await inPage(async (modal) => {
    modal.openModal({ title: 'A', content: '<p id="a">A</p>' });
    const ctx = modal.captureModalContext();
    await modal.closeModal({ force: true });
    const afterClose = modal.isModalContextCurrent(ctx);
    modal.openModal({ title: 'B', content: '<p id="b">B</p>' });
    return { afterClose, afterOther: modal.isModalContextCurrent(ctx) };
  });
  assert.deepEqual(seen, { afterClose: true, afterOther: false });
});

test('signal: content and onSave get the dialog signal, and it aborts when the dialog closes', async () => {
  const seen = await inPage(async (modal) => {
    /** @type {AbortSignal[]} */
    const got = [];
    modal.openModal({
      title: 'A',
      content: (/** @type {any} */ arg) => { got.push(arg?.signal); return '<p id="a">A</p>'; },
      onSave: (/** @type {HTMLElement} */ _panel, /** @type {any} */ arg) => { got.push(arg?.signal); },
    });
    const kinds = got.map((s) => s instanceof AbortSignal);
    const same = got[0] === got[1];
    const openAborted = got[0]?.aborted;
    await modal.closeModal({ force: true });
    return { kinds, same, openAborted, closedAborted: got[0]?.aborted };
  });
  assert.deepEqual(seen, { kinds: [true, true], same: true, openAborted: false, closedAborted: true });
});

test('signal: a late answer after the dialog closed renders nothing', async () => {
  const seen = await inPage(async (modal) => {
    /** @type {(value: string) => void} */
    let answer = () => {};
    const pending = new Promise((resolve) => { answer = resolve; });
    /** @type {Promise<void> | null} */
    let work = null;
    modal.openModal({
      title: 'A',
      content: '<p id="a">A</p><ul id="late-list"></ul>',
      onSave(/** @type {HTMLElement} */ panel, /** @type {any} */ { signal }) {
        work = pending.then((text) => {
          if (signal.aborted) return;
          panel.querySelector('#late-list')?.insertAdjacentHTML('beforeend', `<li>${text}</li>`);
        });
      },
    });
    const panel = document.querySelector('#shared-modal-overlay .modal-panel');
    await modal.closeModal({ force: true });
    answer('late');
    await work;
    return panel?.querySelectorAll('#late-list li').length ?? -1;
  });
  assert.equal(seen, 0);
});

test('signal: a parked dialog keeps its signal, a dialog that replaces it aborts it', async () => {
  const seen = await inPage(async (modal) => {
    /** @type {AbortSignal | undefined} */
    let signal;
    modal.openModal({ title: 'A', content: '<p>A</p>', onSave: (/** @type {any} */ _p, /** @type {any} */ arg) => { signal = arg?.signal; } });
    // A question over the open dialog parks it (it comes back on cancel).
    const asked = modal.confirmOverModal('Sure?');
    const parked = signal?.aborted;
    document.querySelector('#confirm-modal-cancel')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await asked;
    const resumed = signal?.aborted;
    modal.openModal({ title: 'B', content: '<p>B</p>' });
    return { parked, resumed, replaced: signal?.aborted };
  });
  assert.deepEqual(seen, { parked: false, resumed: false, replaced: true });
});

// --------------------------------------------------------
// 2. The newer open wish wins, in either answer order
// --------------------------------------------------------

for (const order of [['first', 'second'], ['second', 'first']]) {
  test(`token: of two open wishes only the newer opens (answers ${order.join(' then ')})`, async () => {
    const opened = await inPage(async (modal, answerOrder) => {
      /** @type {Record<string, (value?: unknown) => void>} */
      const answer = {};
      /** @type {string[]} */
      const titles = [];
      const wish = (/** @type {string} */ name) => {
        const ctx = modal.captureOpenContext();
        return new Promise((resolve) => { answer[name] = resolve; }).then(() => {
          if (!modal.isModalContextCurrent(ctx)) return;
          modal.openModal({ title: name, content: `<p>${name}</p>` });
          titles.push(name);
        });
      };
      const runs = [wish('first'), wish('second')];
      for (const name of answerOrder) { answer[name](); await runs[name === 'first' ? 0 : 1]; }
      return titles;
    }, order);
    assert.deepEqual(opened, ['second']);
  });

  test(`signal: of two open wishes only the newer opens (answers ${order.join(' then ')})`, async () => {
    const seen = await inPage(async (modal, answerOrder) => {
      /** @type {Record<string, (value?: unknown) => void>} */
      const answer = {};
      /** @type {string[]} */
      const titles = [];
      /** @type {Record<string, AbortSignal>} */
      const signals = {};
      const wish = (/** @type {string} */ name) => {
        const signal = modal.beginModalOpen();
        signals[name] = signal;
        return new Promise((resolve) => { answer[name] = resolve; }).then(() => {
          if (signal.aborted) return;
          modal.openModal({ title: name, content: `<p>${name}</p>` });
          titles.push(name);
        });
      };
      const runs = [wish('first'), wish('second')];
      const firstAbortedAtOnce = signals.first.aborted;
      for (const name of answerOrder) { answer[name](); await runs[name === 'first' ? 0 : 1]; }
      return { titles, firstAbortedAtOnce };
    }, order);
    assert.deepEqual(seen, { titles: ['second'], firstAbortedAtOnce: true });
  });
}

test('signal: the context of captureOpenContext() carries the wish signal, and a newer wish aborts it', async () => {
  const seen = await inPage((modal) => {
    const older = modal.captureOpenContext();
    const newer = modal.beginModalOpen();
    return { isSignal: older.signal instanceof AbortSignal, aborted: older.signal?.aborted, newer: newer?.aborted, current: modal.isModalContextCurrent(older) };
  });
  assert.deepEqual(seen, { isSignal: true, aborted: true, newer: false, current: false });
});

test('signal: any dialog opened after the wish aborts it (the slot changed hands)', async () => {
  const seen = await inPage((modal) => {
    const wish = modal.beginModalOpen();
    const ctx = modal.captureModalContext();
    modal.openModal({ title: 'Other', content: '<p>Other</p>' });
    return { wish: wish?.aborted, ctx: ctx.signal?.aborted };
  });
  assert.deepEqual(seen, { wish: true, ctx: true });
});

// --------------------------------------------------------
// 3. A route change ends what the old screen started
// --------------------------------------------------------

test('token: a route change makes the context stale', async () => {
  const seen = await inPage((modal) => {
    const ctx = modal.captureOpenContext();
    const before = modal.isModalContextCurrent(ctx);
    history.pushState(null, '', '/tasks');
    return { before, after: modal.isModalContextCurrent(ctx) };
  });
  assert.deepEqual(seen, { before: true, after: false });
});

test('signal: the page signal the router hands over aborts wish, context and open dialog', async () => {
  const seen = await inPage((modal) => {
    const page = new AbortController();
    modal.bindModalsToPage(page.signal);
    const wish = modal.beginModalOpen();
    const ctx = modal.captureModalContext();
    /** @type {AbortSignal | undefined} */
    let dialog;
    modal.openModal({ title: 'A', content: '<p>A</p>', onSave: (/** @type {any} */ _p, /** @type {any} */ arg) => { dialog = arg?.signal; } });
    const wishCtx = modal.captureOpenContext();
    const before = [wishCtx.signal?.aborted, dialog?.aborted];
    page.abort();
    modal.bindModalsToPage(null);
    return { before, after: [wish.aborted, ctx.signal.aborted, wishCtx.signal.aborted, dialog?.aborted], current: modal.isModalContextCurrent(wishCtx) };
  });
  assert.deepEqual(seen, { before: [false, false], after: [true, true, true, true], current: false });
});

for (const part of ['mount', 'content']) {
  test(`open: a ${part} that throws leaves no dialog, no scroll lock and an aborted signal`, async () => {
    const seen = await inPage(async (modal, which) => {
      /** @type {AbortSignal | undefined} */
      let signal;
      const boom = (/** @type {any} */ a, /** @type {any} */ b) => { signal = (which === 'mount' ? b : a)?.signal; throw new Error('probe'); };
      let thrown = '';
      try {
        modal.openModal(which === 'mount' ? { title: 'T', mount: boom } : { title: 'T', content: boom });
      } catch (error) { thrown = /** @type {Error} */ (error).message; }
      await new Promise((resolve) => setTimeout(resolve, 400));
      const after = {
        thrown,
        overlays: document.querySelectorAll('dialog.modal-overlay').length,
        overflow: document.body.style.overflow,
        aborted: signal?.aborted ?? null,
      };
      modal.openModal({ title: 'Next', content: '<p id="next-dialog">Next</p>' });
      const next = Boolean(document.querySelector('#next-dialog'));
      await modal.closeModal({ force: true });
      return { ...after, next };
    }, part);
    assert.deepEqual(seen, { thrown: 'probe', overlays: 0, overflow: '', aborted: true, next: true });
  });
}
test('signal: a navigation that begins ends wish, context and open dialog before the page signal falls', async () => {
  const seen = await inPage(async (modal) => {
    const page = new AbortController();
    modal.bindModalsToPage(page.signal);
    /** @type {AbortSignal | undefined} */
    let dialog;
    modal.openModal({ title: 'A', content: '<p id="route-a">A</p>', onSave: (/** @type {any} */ _p, /** @type {any} */ arg) => { dialog = arg?.signal; } });
    // After the dialog: opening one changes the slot and ends what came before.
    const wish = modal.beginModalOpen();
    const ctx = modal.captureModalContext();
    const before = [wish.aborted, ctx.signal.aborted, dialog?.aborted];
    modal.leaveModalRoute();
    const after = [wish.aborted, ctx.signal.aborted, dialog?.aborted, page.signal.aborted];
    await new Promise((resolve) => setTimeout(resolve, 600));
    const open = document.querySelectorAll('dialog.modal-overlay').length;
    const fresh = modal.beginModalOpen();
    modal.bindModalsToPage(null);
    return { before, after, open, fresh: fresh.aborted };
  });
  assert.deepEqual(seen, { before: [false, false, false], after: [true, true, true, false], open: 0, fresh: false });
});

test('signal: a context taken on a page that is already left starts aborted', async () => {
  const seen = await inPage((modal) => {
    const page = new AbortController();
    page.abort();
    modal.bindModalsToPage(page.signal);
    const wish = modal.beginModalOpen();
    modal.bindModalsToPage(null);
    return wish.aborted;
  });
  assert.equal(seen, true);
});

test('signal: a URL the router never announced still ends the context, as an abort', async () => {
  const seen = await inPage((modal) => {
    const ctx = modal.captureModalContext();
    history.pushState(null, '', '/tasks');
    const current = modal.isModalContextCurrent(ctx);
    return { current, aborted: ctx.signal?.aborted, reason: ctx.signal?.reason?.name };
  });
  assert.deepEqual(seen, { current: false, aborted: true, reason: 'AbortError' });
});

// --------------------------------------------------------
// 4. A detached page root ends what the old page started
// --------------------------------------------------------

test('token: a detached page root makes the context stale', async () => {
  const seen = await inPage((modal) => {
    document.body.insertAdjacentHTML('beforeend', '<div id="main-content"><section id="page-a"></section></div>');
    const ctx = modal.captureModalContext();
    const before = modal.isModalContextCurrent(ctx);
    document.getElementById('page-a')?.remove();
    return { before, after: modal.isModalContextCurrent(ctx) };
  });
  assert.deepEqual(seen, { before: true, after: false });
});

test('signal: a detached page root aborts the context signal when it is checked', async () => {
  const seen = await inPage((modal) => {
    document.body.insertAdjacentHTML('beforeend', '<div id="main-content"><section id="page-a"></section></div>');
    const ctx = modal.captureModalContext();
    document.getElementById('page-a')?.remove();
    modal.isModalContextCurrent(ctx);
    return ctx.signal?.aborted;
  });
  assert.equal(seen, true);
});

// --------------------------------------------------------
// #1997 stays: a late close only closes its own dialog
// --------------------------------------------------------

test('token: closeModal({ context }) of a replaced dialog leaves the newer one open', async () => {
  const seen = await inPage(async (modal) => {
    modal.openModal({ title: 'A', content: '<p id="a">A</p>' });
    const ctx = modal.captureModalContext();
    modal.openModal({ title: 'B', content: '<p id="b">B</p>' });
    const own = modal.isOwnModalOpen(ctx);
    await modal.closeModal({ force: true, context: ctx });
    return { own, title: document.querySelector('#shared-modal-overlay #shared-modal-title')?.textContent };
  });
  assert.deepEqual(seen, { own: false, title: 'B' });
});

// --------------------------------------------------------
// The dialog handle (phase 4, B3, decision E2): openModal() returns
// { signal, close(), isOpen() }, the successor of captureModalContext(),
// isOwnModalOpen() and closeModal({ context }).
// --------------------------------------------------------

test('handle: openModal returns the dialog signal, and isOpen() follows close()', async () => {
  const seen = await inPage(async (modal) => {
    /** @type {AbortSignal | undefined} */
    let fromContent;
    const dialog = modal.openModal({
      title: 'A',
      content: (/** @type {any} */ arg) => { fromContent = arg?.signal; return '<p id="a">A</p>'; },
    });
    const keys = Object.keys(dialog ?? {}).sort();
    const same = dialog?.signal === fromContent;
    const openBefore = dialog?.isOpen?.();
    const closed = await dialog?.close?.({ force: true });
    return { keys, same, openBefore, closed, openAfter: dialog?.isOpen?.(), aborted: dialog?.signal?.aborted };
  });
  assert.deepEqual(seen, { keys: ['close', 'isOpen', 'signal'], same: true, openBefore: true, closed: true, openAfter: false, aborted: true });
});

test('handle: close() of a replaced dialog leaves the newer one open', async () => {
  const seen = await inPage(async (modal) => {
    const a = modal.openModal({ title: 'A', content: '<p id="a">A</p>' });
    const b = modal.openModal({ title: 'B', content: '<p id="b">B</p>' });
    const aOpen = a?.isOpen?.();
    await a?.close?.({ force: true });
    return {
      aOpen,
      aAborted: a?.signal?.aborted,
      bOpen: b?.isOpen?.(),
      title: document.querySelector('#shared-modal-overlay #shared-modal-title')?.textContent,
    };
  });
  assert.deepEqual(seen, { aOpen: false, aAborted: true, bOpen: true, title: 'B' });
});

test('handle: a dialog opened from onSave does not become the handle of the opener', async () => {
  const seen = await inPage(async (modal) => {
    /** @type {any} */
    let b;
    const a = modal.openModal({
      title: 'A',
      content: '<p id="a">A</p>',
      onSave() { b = modal.openModal({ title: 'B', content: '<p id="b">B</p>' }); },
    });
    const aOpen = a?.isOpen?.();
    await a?.close?.({ force: true });
    return {
      aOpen,
      aAborted: a?.signal?.aborted,
      bOpen: b?.isOpen?.(),
      title: document.querySelector('#shared-modal-overlay #shared-modal-title')?.textContent,
    };
  });
  assert.deepEqual(seen, { aOpen: false, aAborted: true, bOpen: true, title: 'B' });
});

test('handle: isOpen() is false while the dialog closes', async () => {
  const seen = await inPage(async (modal) => {
    const dialog = modal.openModal({ title: 'A', content: '<p id="a">A</p>' });
    const closing = dialog?.close?.({ force: true });
    const during = dialog?.isOpen?.();
    await closing;
    return { during };
  });
  assert.deepEqual(seen, { during: false });
});

test('handle: close() without force asks before it throws away changes, like closeModal()', async () => {
  const seen = await inPage(async (modal) => {
    const dialog = modal.openModal({ title: 'A', content: '<form><input id="a-field" name="a" value=""></form>' });
    await new Promise((r) => setTimeout(r, 200)); // the dirty base is taken after 150 ms
    const field = /** @type {HTMLInputElement} */ (document.getElementById('a-field'));
    field.value = 'typed';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    const closing = dialog?.close?.();
    await new Promise((r) => setTimeout(r, 50));
    const stillOwn = dialog?.signal?.aborted;
    return { stillOwn, pending: closing instanceof Promise };
  });
  assert.equal(seen.pending, true);
  assert.equal(seen.stillOwn, false, 'the dialog is not gone before the answer');
});

// --------------------------------------------------------
// A tap behind the dialog (#3574)
// --------------------------------------------------------

test('a tap behind a dialog closes it and does not reach the page under it (#3574)', async () => {
  // A page of its own: a change of the touch mode reloads the shared one.
  const { page } = await openComponentPage(harness);
  await page.setViewport(DEVICES.mobile);
  try {
    await page.evaluate(async (path) => {
      const modal = await import(path);
      const behind = document.createElement('button');
      behind.id = 'behind';
      behind.style.cssText = 'position:fixed;inset:0;width:100%;height:100%';
      behind.dataset.clicks = '0';
      behind.addEventListener('click', () => { behind.dataset.clicks = String(Number(behind.dataset.clicks) + 1); });
      document.body.append(behind);
      modal.openModal({ title: 'A', content: '<p>A</p>' });
      await new Promise((resolve) => { setTimeout(resolve, 400); });
    }, MODAL);
    const state = () => page.evaluate(() => ({
      open: Boolean(document.querySelector('.modal-overlay')),
      clicks: document.getElementById('behind')?.dataset.clicks,
    }));
    assert.deepEqual(await state(), { open: true, clicks: '0' });
    const top = await page.evaluate(() => document.querySelector('.modal-panel')?.getBoundingClientRect().top ?? 0);
    assert.ok(top > 40, `room above the sheet to tap on (${top}px)`);
    await page.touchscreen.tap(DEVICES.mobile.width / 2, top / 2);
    await page.waitForFunction(() => !document.querySelector('.modal-overlay'));
    assert.deepEqual(await state(), { open: false, clicks: '0' });
    await page.touchscreen.tap(DEVICES.mobile.width / 2, top / 2);
    await page.waitForFunction(() => document.getElementById('behind')?.dataset.clicks === '1');
  } finally { await page.close(); }
});

// --------------------------------------------------------
// The dialog in use (R3, before modal.js is cut into a folder): what a person
// meets, on real nodes with real keys and a real history.
// --------------------------------------------------------

/** Waits until `fn(...args)` is true in the page. @param {(...args: any[]) => any} fn @param {...any} args */
const until = (fn, ...args) => components.page.waitForFunction(fn, { timeout: 5000 }, ...args);
const noDialog = () => until(() => !document.querySelector('dialog.modal-overlay'));
/** The question lies above a parked form. */
const question = () => until(() => document.querySelector('#confirm-modal-ok') !== null);
/** Presses a button of the question; it takes no pointer for its first 350 ms, a key always. @param {string} id */
async function answer(id) {
  await components.page.focus(`#${id}`);
  await components.page.keyboard.press('Enter');
}
/** Opens a form with one field and waits for its dirty base (taken after 150 ms). */
async function openForm() {
  await inPage(async (modal) => {
    modal.openModal({ title: 'A', content: '<form><label>Name <input id="a-field" value="old"></label><div class="modal-panel__footer"><button type="submit" id="a-save">Save</button></div></form>' });
    await new Promise((r) => { setTimeout(r, 200); });
  });
  await components.page.focus('#a-field');
}

test('in use: a question over a form hands it back with its text, its focus and its dirty base', async () => {
  await openForm();
  await components.page.keyboard.type('er');
  await components.page.keyboard.press('Escape');
  await question();
  await answer('confirm-modal-cancel');
  await until(() => document.querySelectorAll('dialog.modal-overlay').length === 1 && document.activeElement?.id === 'a-field');
  assert.match(await components.page.$eval('#a-field', (el) => /** @type {HTMLInputElement} */ (el).value), /er/);
  await components.page.keyboard.press('Escape');
  await question();
  await answer('confirm-modal-ok');
  await noDialog();
});

test('in use: a form without a change closes without a question', async () => {
  await openForm();
  await components.page.keyboard.press('Escape');
  await noDialog();
});

/** Presses the mouse at one place and releases it at another. @param {[number, number]} from @param {[number, number]} to */
async function drag(from, to) {
  const { mouse } = components.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 3 });
  await mouse.up();
  await components.page.evaluate(() => new Promise((r) => { setTimeout(r, 100); }));
}
/** The middle of the field and a place on the backdrop. @returns {Promise<{ field: [number, number], backdrop: [number, number] }>} */
const places = () => components.page.evaluate(/** @returns {{ field: [number, number], backdrop: [number, number] }} */ () => {
  const field = /** @type {HTMLElement} */ (document.querySelector('#a-field')).getBoundingClientRect();
  const panel = /** @type {HTMLElement} */ (document.querySelector('.modal-panel')).getBoundingClientRect();
  return { field: [field.x + field.width / 2, field.y + field.height / 2], backdrop: [panel.x / 2, panel.y + panel.height / 2] };
});
/** A dialog on its way out does not count. */
const openDialogs = () => components.page.evaluate(() => document.querySelectorAll('dialog.modal-overlay:not(.modal-overlay--closing)').length);

test('in use: a press in the dialog released on the backdrop leaves it open, a click on the backdrop closes it (#3636)', async () => {
  await openForm();
  // The panel has to stand still: the places are read once.
  await components.page.evaluate(() => new Promise((r) => { setTimeout(r, 400); }));
  const { field, backdrop } = await places();
  await drag(field, backdrop);
  assert.equal(await openDialogs(), 1, 'open without a change');
  await drag(backdrop, field);
  assert.equal(await openDialogs(), 1, 'open when the press began on the backdrop and ended in the dialog');
  await components.page.focus('#a-field');
  await components.page.keyboard.type('er');
  await drag(field, backdrop);
  assert.equal(await openDialogs(), 1, 'open with a change, and no question');
  await components.page.mouse.click(...backdrop);
  await question();
  await answer('confirm-modal-ok');
  await noDialog();
});

test('in use: going back closes the dialog and stays on the page, a changed form asks first, every time', async () => {
  const path = () => components.page.evaluate(() => window.location.pathname);
  await openForm();
  await components.page.keyboard.type('er');
  for (const id of ['confirm-modal-cancel', 'confirm-modal-ok']) {
    // The dialog registers its history entry a tick late.
    await components.page.evaluate(() => new Promise((r) => { setTimeout(r, 100); }));
    await components.page.evaluate(() => { history.back(); });
    await question();
    assert.equal(await path(), home);
    await answer(id);
    if (id === 'confirm-modal-cancel') await until(() => !document.querySelector('#confirm-modal-ok') && document.querySelector('#a-field'));
  }
  await noDialog();
  assert.equal(await path(), home);
});

test('in use: Save in the lifted footer still submits its form, Delete there is named after the entry', async () => {
  const seen = await inPage(async (modal) => {
    let sent = 0;
    modal.openModal({
      title: 'A',
      content: `<form><input id="a-field" type="text" value="Milk"><div class="modal-panel__footer">
        <button type="button" class="btn btn--danger-outline" id="a-delete">Delete</button><button type="submit" id="a-save">Save</button></div></form>`,
      onSave(/** @type {HTMLElement} */ panel) {
        panel.querySelector('form')?.addEventListener('submit', (e) => { e.preventDefault(); sent++; });
      },
    });
    const footer = document.querySelector('.modal-panel > .modal-panel__footer');
    document.getElementById('a-save')?.click();
    const remove = document.getElementById('a-delete');
    return { lifted: Boolean(footer), sent, name: remove?.getAttribute('aria-label'), word: remove?.textContent?.trim() };
  });
  const named = await components.page.evaluate(async (path) => (await import(path)).t('common.deleteNamed', { name: 'Milk' }), '/i18n.js');
  assert.deepEqual(seen, { lifted: true, sent: 1, name: named, word: 'Delete' });
});

test('in use: a question takes no pointer in its first moment, then it does', async () => {
  await inPage((modal) => { void modal.confirmModal('Really?').then((/** @type {boolean} */ yes) => { /** @type {any} */ (window).__yes = yes; }); });
  const early = await components.page.evaluate(() => {
    document.getElementById('confirm-modal-ok')?.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, detail: 1, pointerType: 'touch' }));
    return Boolean(document.getElementById('confirm-modal-ok'));
  });
  assert.equal(early, true);
  await components.page.evaluate(() => new Promise((r) => { setTimeout(r, 400); }));
  await components.page.click('#confirm-modal-ok');
  await until(() => /** @type {any} */ (window).__yes === true);
  await noDialog();
});

test('in use: a staged dialog stands before its form, and closing it first never wires the form', async () => {
  const seen = await inPage(async (modal) => {
    const frame = () => new Promise((r) => { setTimeout(r, 250); });
    let wired = 0;
    const open = () => modal.openModal({ title: 'A', staged: true, content: () => '<input id="a-field">', onSave: () => { wired++; } });
    open();
    const first = [Boolean(document.querySelector('dialog.modal-overlay')), Boolean(document.getElementById('a-field')), wired];
    await frame();
    const then = [Boolean(document.getElementById('a-field')), wired];
    await modal.closeModal({ force: true });
    // A dialog on its way out counts as open, and over an open one nothing is staged.
    while (document.querySelector('dialog.modal-overlay')) await frame();
    const again = open();
    void again.close({ force: true });
    await frame();
    return { first, then, wired };
  });
  assert.deepEqual(seen, { first: [true, false, 0], then: [true, 1], wired: 1 });
});

// --------------------------------------------------------
// The components that ask whether their dialog or page still stands (K7)
// --------------------------------------------------------

const FAST_PATH = '/api/v1/health/fasting/5';
const FAST = { id: 5, revision: 2, start_at: '2026-01-01T06:00:00Z', end_at: '2026-01-01T08:00:00Z', start_tzid: 'UTC', visibility: 'private' };
const STATE = { acknowledged: true, server_now: '2026-01-01T10:00:00Z', settings: { default_goal_minutes: 960 } };

/** Holds the answer of one path back until `release()`; the page keeps running. @param {string} path */
async function hold(path) {
  await components.page.evaluate((p) => {
    const w = /** @type {any} */ (window);
    w.__held ??= new Map();
    if (!w.__fetch) {
      w.__fetch = window.fetch;
      window.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        await w.__held.get(new URL(url, window.location.href).pathname)?.promise;
        return w.__fetch(input, init);
      };
    }
    /** @type {() => void} */
    let open = () => {};
    const promise = new Promise((r) => { open = () => r(undefined); });
    w.__held.set(p, { promise, open });
  }, path);
  return () => components.page.evaluate((p) => {
    const w = /** @type {any} */ (window);
    w.__held.get(p).open();
    w.__held.delete(p);
    return new Promise((r) => { setTimeout(r, 150); });
  }, path);
}

/** Runs `fn(fasting, modal)` with a page root in place and every refresh counted. @param {(f: any, modal: any, args: any) => any} fn @param {any} [args] */
function withFasting(fn, args) {
  const expression = `(async () => {
    const w = window;
    w.__refreshed = 0; w.__done = false;
    for (const id of ['toast-container-polite', 'toast-container-assertive']) {
      document.getElementById(id)?.remove();
      document.body.append(Object.assign(document.createElement('div'), { id, className: 'toast-container' }));
    }
    if (!document.getElementById('main-content')) document.body.insertAdjacentHTML('beforeend', '<div id="main-content"><section class="page-a"></section></div>');
    const modal = { ...await import(${JSON.stringify(MODAL)}), ...await import(${JSON.stringify(LIFECYCLE)}) };
    const fasting = await import('/components/fasting-controls.js');
    return (${fn.toString()})(fasting, modal, ${JSON.stringify(args ?? null)});
  })()`;
  return components.page.evaluate(expression);
}
const editorOpen = () => components.page.evaluate(() => Boolean(document.querySelector('[data-fasting-edit-form]')));
const refreshed = () => components.page.evaluate(() => /** @type {any} */ (window).__refreshed);

/** What may happen between an answer and the dialog that would follow it. @type {Record<string, (modal: any) => void>} */
const MEANWHILE = {
  'another dialog opened': (modal) => { modal.openModal({ title: 'B', content: '<p id="b">B</p>' }); },
  // As the router does it: one step, the page root and the page signal together.
  'the page was replaced': (modal) => {
    document.getElementById('main-content')?.replaceChildren(document.createElement('section'));
    modal.leaveModalRoute();
  },
};

test('fasting: the review opens after finishing although the overview drew itself anew meanwhile', async () => {
  components.stub('POST', `${FAST_PATH}/finish`, { data: FAST });
  await withFasting((f) => f.finishFasting({ id: 5, revision: 1 }, async () => {
    /** @type {any} */ (window).__refreshed++;
    document.getElementById('main-content')?.replaceChildren(document.createElement('section'));
  }));
  assert.deepEqual([await editorOpen(), await refreshed()], [true, 1]);
});

for (const [name, happen] of Object.entries(MEANWHILE)) {
  test(`fasting: no review when ${name} while finishing was sent or the page refreshed`, async () => {
    components.stub('POST', `${FAST_PATH}/finish`, { data: FAST });
    const release = await hold(`${FAST_PATH}/finish`);
    await withFasting((f) => { void f.finishFasting({ id: 5, revision: 1 }, async () => { /** @type {any} */ (window).__refreshed++; }); });
    await inPage(happen);
    await release();
    assert.deepEqual([await editorOpen(), await refreshed()], [false, 1], 'while it was sent');

    await inPage((modal) => modal.closeModal({ force: true }));
    const drop = await hold('/api/v1/__test/refresh');
    components.stub('GET', '/api/v1/__test/refresh', {});
    await withFasting((f) => { void f.finishFasting({ id: 5, revision: 1 }, () => fetch('/api/v1/__test/refresh')); });
    await components.page.evaluate(() => new Promise((r) => { setTimeout(r, 100); }));
    await inPage(happen);
    await drop();
    assert.equal(await editorOpen(), false, 'while the page refreshed');
  });

  for (const way of ['startFasting', 'openFastingCreator']) {
    test(`fasting: ${way} stops when ${name} before the state answered`, async () => {
      const release = await begin(way);
      await inPage(happen);
      await release();
      assert.deepEqual(await outcome(), { done: true, sent: 0, editor: false });
    });
  }
}

/** Calls a way into fasting and holds the state it asks for. @param {string} way */
async function begin(way) {
  components.stub('GET', '/api/v1/health/fasting/state', { data: STATE });
  components.stub('GET', '/api/v1/health/visibility-defaults', { data: { defaults: { fasting: 'private' } } });
  components.stub('POST', '/api/v1/health/fasting', { data: FAST });
  const release = await hold('/api/v1/health/fasting/state');
  await withFasting((f, _modal, name) => {
    const w = /** @type {any} */ (window);
    performance.clearResourceTimings();
    void f[name](async () => {}).then(() => { w.__done = true; });
  }, way);
  return release;
}
const outcome = () => components.page.evaluate(() => ({
  done: /** @type {any} */ (window).__done,
  sent: performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname === '/api/v1/health/fasting').length,
  editor: Boolean(document.querySelector('[data-fasting-edit-form]')),
}));

test('fasting: left alone, starting sends the fast and adding opens its form', async () => {
  let release = await begin('startFasting');
  await release();
  assert.deepEqual(await outcome(), { done: true, sent: 1, editor: false });
  release = await begin('openFastingCreator');
  await release();
  assert.deepEqual(await outcome(), { done: true, sent: 0, editor: true });
});

test('fasting: the choice of a goal gets the focus back after saving', async () => {
  components.stub('PUT', '/api/v1/health/fasting/settings', { data: { default_goal_minutes: 960 } });
  await withFasting(async (f, _modal, drawPath) => {
    const root = document.querySelector('.page-a');
    if (!root) throw new Error('no page');
    (await import(drawPath)).draw(root, f.fastingGoalHtml({}, { compact: true }));
    f.wireFastingPreferences(root, {});
  }, '/utils/lit-draw.js');
  await components.page.focus('[data-fasting-preset="16"]');
  await components.page.keyboard.press('Enter');
  await until(() => document.activeElement?.getAttribute('data-fasting-preset') === '16' && document.activeElement.getAttribute('aria-checked') === 'true');
});

test('fasting: a late save leaves the dialog that replaced the form alone', async () => {
  components.stub('PATCH', FAST_PATH, { data: FAST });
  const release = await hold(FAST_PATH);
  await withFasting((f, modal, row) => {
    f.openFastingEditor(row, async () => { /** @type {any} */ (window).__refreshed++; });
    /** @type {HTMLFormElement | null} */ (document.querySelector('[data-fasting-edit-form]'))?.requestSubmit();
    modal.openModal({ title: 'B', content: '<p id="b">B</p>' });
  }, FAST);
  await release();
  assert.equal(await components.page.$('#b') !== null, true);
  assert.equal(await refreshed(), 0);
});

test('fasting: undoing the end closes its review', async () => {
  components.stub('POST', `${FAST_PATH}/finish`, { data: FAST });
  components.stub('PATCH', FAST_PATH, { data: { ...FAST, end_at: null } });
  await withFasting((f) => f.finishFasting({ id: 5, revision: 1 }, async () => { /** @type {any} */ (window).__refreshed++; }));
  assert.equal(await editorOpen(), true);
  await components.page.$eval('.toast__undo', (el) => /** @type {HTMLElement} */ (el).click());
  await noDialog();
  assert.equal(await refreshed(), 2);
});

test('fasting: undoing the end leaves a dialog alone that opened after the review', async () => {
  components.stub('POST', `${FAST_PATH}/finish`, { data: FAST });
  components.stub('PATCH', FAST_PATH, { data: { ...FAST, end_at: null } });
  await withFasting(async (f, modal) => {
    await f.finishFasting({ id: 5, revision: 1 }, async () => { /** @type {any} */ (window).__refreshed++; });
    modal.openModal({ title: 'B', content: '<p id="b">B</p>' });
    /** @type {HTMLElement | null} */ (document.querySelector('.toast__undo'))?.click();
  });
  await until(() => /** @type {any} */ (window).__refreshed === 2);
  assert.equal(await components.page.$('#b') !== null, true);
});

test('fasting: a save that arrives under the discard question closes the form once the question is answered', async () => {
  components.stub('PATCH', FAST_PATH, { data: FAST });
  const release = await hold(FAST_PATH);
  await withFasting(async (f, _modal, row) => {
    f.openFastingEditor(row, async () => { /** @type {any} */ (window).__refreshed++; });
    await new Promise((r) => { setTimeout(r, 200); });
    const note = /** @type {HTMLTextAreaElement} */ (document.getElementById('fast-note'));
    note.value = 'typed';
    note.form?.requestSubmit();
  }, FAST);
  await components.page.keyboard.press('Escape');
  await question();
  await release();
  await answer('confirm-modal-cancel');
  await noDialog();
  await until(() => /** @type {any} */ (window).__refreshed === 1);
});

const TAG_PATH = '/documents/paperless-test/tags';
const CATALOGUE = '/api/v1/documents/dms/paperless/tags';

test('paperless tags: an answer that arrives under the discard question leaves the dialog usable', async () => {
  components.stub('GET', `/api/v1${TAG_PATH}`, { data: { tag_ids: [1], tags: [{ id: 1, name: 'a' }], account_id: 1, can_edit: true } });
  components.stub('GET', CATALOGUE, { data: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }], meta: { has_more: true } });
  await components.page.evaluate(async (module, path) => { (await import(module)).openPaperlessTags({ path, title: 'Bill' }); }, '/components/paperless-tags.js', TAG_PATH);
  await until(() => document.querySelectorAll('[data-pl-tag-list] input').length === 2 && !document.querySelector('.paperless-tags__choices')?.hasAttribute('disabled'));
  await components.page.evaluate(() => new Promise((r) => { setTimeout(r, 200); }));
  await components.page.click('[data-pl-tag-list] input[value="2"]');
  const release = await hold(CATALOGUE);
  await components.page.click('[data-pl-tag-more]');
  await components.page.keyboard.press('Escape');
  await question();
  await release();
  await answer('confirm-modal-cancel');
  await until(() => !document.querySelector('#confirm-modal-ok') && document.querySelector('#paperless-tags-form'));
  assert.deepEqual(await components.page.$$eval('.paperless-tags__choices, [data-pl-tag-reload], [data-pl-tag-more], .modal-panel [type="submit"]', (els) => els.map((el) => el.hasAttribute('disabled'))), [false, false, false, false]);
});

test('paperless folders: a refusal that arrives under the discard question is shown, and Save works again', async () => {
  const folder = { id: 7, name: 'Bills', visibility: 'private', can_manage: true, allowed_member_ids: [] };
  components.stub('GET', '/api/v1/documents/dms/paperless/folders', { data: [folder] });
  components.stub('PUT', '/api/v1/documents/dms/paperless/folders/7', { error: 'no', code: 500 }, 500);
  await components.page.evaluate(async (module) => {
    document.body.insertAdjacentHTML('beforeend', '<div id="main-content"><section><div class="side"></div><div class="content"></div></section></div>');
    const mod = await import(module);
    await mod.mountPaperlessFolders({
      sidebar: document.querySelector('.side'), content: document.querySelector('.content'),
      accounts: [{ id: 1, name: 'P' }], members: [], userId: 1, canManage: true, onActiveChange: () => {},
    });
  }, '/components/paperless-folders.js');
  await components.page.click('[data-pl-edit="7"]');
  await until(() => document.querySelector('#pl-name'));
  await components.page.evaluate(() => new Promise((r) => { setTimeout(r, 250); }));
  const release = await hold('/api/v1/documents/dms/paperless/folders/7');
  await components.page.evaluate(() => {
    const name = /** @type {HTMLInputElement} */ (document.getElementById('pl-name'));
    name.value = 'Bills 2';
    name.form?.requestSubmit();
  });
  await components.page.keyboard.press('Escape');
  await question();
  await release();
  await answer('confirm-modal-cancel');
  await until(() => !document.querySelector('#confirm-modal-ok') && document.querySelector('#paperless-folder-form'));
  const seen = await components.page.evaluate(() => ({
    error: document.getElementById('pl-error')?.hidden,
    save: document.querySelector('.modal-panel [type="submit"]')?.hasAttribute('disabled'),
  }));
  assert.deepEqual(seen, { error: false, save: false });
  components.takeErrors(); // the browser reports the 500 itself
});

// --------------------------------------------------------
// gotoRoute() after a dialog (test/document-guards-harness.js, #3624)
// --------------------------------------------------------
// The dialog gives its history entry back once it is gone. The answer of the new page is held
// here until that step back has long run, so a gotoRoute() that starts too early loses each time.

/**
 * A signed-in page on /tasks with an open dialog; the document of /notes answers after 1.5 s.
 * @returns {Promise<import('puppeteer').Page>}
 */
async function pageWithDialog() {
  const page = await openPage(harness, { device: 'desktop', requestInterceptor: (/** @type {import('puppeteer').HTTPRequest} */ request) => {
    if (!request.isNavigationRequest() || new URL(request.url()).pathname !== '/notes') return false;
    setTimeout(() => { request.continue().catch(() => {}); }, 1500);
    return true;
  } });
  await gotoRoute(page, '/tasks');
  await page.evaluate(async (/** @type {string} */ path) => { (await import(path)).openModal({ title: 'Probe', content: '<p>Probe</p>' }); }, MODAL);
  await page.waitForFunction(() => Boolean(document.querySelector('.modal-overlay') && history.state?.overlay));
  return page;
}
const pathOf = (/** @type {import('puppeteer').Page} */ page) => new URL(page.url()).pathname;

test('gotoRoute: a dialog that is closing gives its history entry back first', async () => {
  const page = await pageWithDialog();
  try {
    await page.evaluate(async (path) => { void (await import(path)).closeModal({ force: true }); }, MODAL);
    await gotoRoute(page, '/notes');
    assert.equal(pathOf(page), '/notes');
  } finally { await page.close(); }
});

test('gotoRoute: a dialog that stays open does not hold the change up', async () => {
  const page = await pageWithDialog();
  try {
    // A deadline of 0 leaves no time to wait: it passes only if there is nothing to wait for.
    await closingDialogDone(page, { timeout: 0 });
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.modal-overlay'))), true, 'the dialog is still open');
    await gotoRoute(page, '/notes');
    assert.equal(pathOf(page), '/notes');
  } finally { await page.close(); }
});

test('gotoRoute: a dialog that never finishes closing fails with the address of the page', async () => {
  const page = await pageWithDialog();
  try {
    await page.evaluate(() => { document.querySelector('.modal-overlay')?.classList.add('modal-overlay--closing'); });
    await assert.rejects(closingDialogDone(page, { timeout: 100 }), /still closing after 100 ms on http:\/\/[^/]+\/tasks/);
  } finally { await page.close(); }
});
