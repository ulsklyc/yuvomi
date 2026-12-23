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
import { DEVICES, startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const MODAL = '/components/modal.js';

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
    (await import(modalPath)).bindModalsToPage?.(null);
  }, home, MODAL);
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
    const modal = await import(${JSON.stringify(MODAL)});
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
  const { page } = components;
  await page.setViewport(DEVICES.mobile);
  try {
    await inPage(async (modal) => {
      const behind = document.createElement('button');
      behind.id = 'behind';
      behind.style.cssText = 'position:fixed;inset:0;width:100%;height:100%';
      behind.dataset.clicks = '0';
      behind.addEventListener('click', () => { behind.dataset.clicks = String(Number(behind.dataset.clicks) + 1); });
      document.body.append(behind);
      modal.openModal({ title: 'A', content: '<p>A</p>' });
      await new Promise((resolve) => { setTimeout(resolve, 400); });
    });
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
  } finally {
    await page.evaluate(() => document.getElementById('behind')?.remove());
    await page.setViewport(DEVICES.desktop);
  }
});
