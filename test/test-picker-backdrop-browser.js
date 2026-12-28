/**
 * Module: backdrop presses on the pickers that build their own overlay (#3707)
 * Purpose: a mouse press closes one of these dialogs only when it starts and
 *          ends on the dimmed area. A press inside released outside, and a
 *          press outside released inside, leave it open. A click on that area
 *          still closes it, and so does a click without a pointer.
 * Run: npm run test:picker-backdrop-browser (builds the browser-test layout
 *      first; hangs in test:document-guards and in the CI job renderer-browser).
 *
 * The shared dialog already follows this rule (#3636). These four still closed
 * on the click alone, or on the press alone, so the same drag closed them.
 * The suite drives each dialog in the component harness and reads whether the
 * overlay is still in the page. It fails without the change.
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness, {
    locale: 'en',
    styles: [
      '/styles/tokens.css',
      '/styles/layout.css',
      '/styles/calendar.css',
      '/styles/subscriptions.css',
      '/styles/document-attach.css',
      '/styles/budget.css',
    ],
  });
});

afterEach(async () => {
  await components.page.evaluate(`(async () => {
    document.querySelectorAll('.event-icon-dialog, .subscriptions-logo-picker-modal, .doc-attach-picker, .budget-inline-modal').forEach((node) => node.remove());
    if (document.querySelector('dialog.modal-overlay')) {
      const { closeModal } = await import('/components/modal/index.js');
      await closeModal({ force: true });
    }
  })()`);
  await components.clear();
  assert.deepEqual(components.takeErrors(), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

/** Presses the mouse at one place and releases it at another. @param {[number, number]} from @param {[number, number]} to */
async function drag(from, to) {
  const { mouse } = components.page;
  await mouse.move(...from);
  await mouse.down();
  await mouse.move(...to, { steps: 3 });
  await mouse.up();
  await components.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
}

/**
 * The middle of the field and a point on the dimmed area of `overlaySel`.
 * @param {string} overlaySel
 * @param {string} fieldSel
 * @returns {Promise<{ field: [number, number], backdrop: [number, number] }>}
 */
async function places(overlaySel, fieldSel) {
  return components.page.evaluate((overlaySelector, fieldSelector) => {
    const overlay = document.querySelector(overlaySelector);
    const field = document.querySelector(fieldSelector);
    if (!(overlay instanceof HTMLElement) || !(field instanceof HTMLElement)) {
      throw new Error(`missing ${overlaySelector} or ${fieldSelector}`);
    }
    const box = field.getBoundingClientRect();
    const fieldPoint = /** @type {[number, number]} */ ([box.x + box.width / 2, box.y + box.height / 2]);
    const candidates = [[8, 8], [window.innerWidth - 8, 8], [8, window.innerHeight - 8], [window.innerWidth / 2, 8]];
    for (const [x, y] of candidates) {
      if (document.elementFromPoint(x, y) === overlay) return { field: fieldPoint, backdrop: /** @type {[number, number]} */ ([x, y]) };
    }
    throw new Error(`no backdrop point on ${overlaySelector}`);
  }, overlaySel, fieldSel);
}

/** @param {string} overlaySel */
async function isOpen(overlaySel) {
  return components.page.evaluate((selector) => Boolean(document.querySelector(selector)), overlaySel);
}

/**
 * Both drag directions leave the dialog open; a pointer click and a click
 * without a pointer each close it.
 * @param {string} name
 * @param {() => Promise<void>} open
 * @param {string} overlaySel
 * @param {string} fieldSel
 */
async function checkBackdrop(name, open, overlaySel, fieldSel) {
  await open();
  await components.page.waitForSelector(fieldSel, { timeout: 5000 });
  await components.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 200); }));
  const { field, backdrop } = await places(overlaySel, fieldSel);

  await drag(field, backdrop);
  assert.equal(await isOpen(overlaySel), true, `${name}: open when the press began inside and ended on the backdrop`);

  await drag(backdrop, field);
  assert.equal(await isOpen(overlaySel), true, `${name}: open when the press began on the backdrop and ended inside`);

  await components.page.$eval(overlaySel, (overlay) => /** @type {HTMLElement} */ (overlay).click());
  await components.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
  assert.equal(await isOpen(overlaySel), false, `${name}: a click without a pointer closes it`);

  await open();
  await components.page.waitForSelector(fieldSel, { timeout: 5000 });
  await components.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 200); }));
  const again = await places(overlaySel, fieldSel);
  await components.page.mouse.click(...again.backdrop);
  await components.page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
  assert.equal(await isOpen(overlaySel), false, `${name}: a click on the backdrop closes it`);
}

test('the calendar icon picker closes only when the press starts and ends on the backdrop (#3707)', async () => {
  await checkBackdrop('icon picker', async () => {
    await components.render('/pages/calendar/icon-picker.js', (_root, mod) => {
      mod.openIconPickerDialog(null, () => {}, () => {});
    });
  }, '.event-icon-dialog', '#event-icon-dialog-search');
});

test('the subscription logo picker closes only when the press starts and ends on the backdrop (#3707)', async () => {
  await checkBackdrop('logo picker', async () => {
    await components.render('/pages/subscriptions/dialogs/logo-picker.js', (root, mod) => {
      const panel = document.createElement('div');
      root.append(panel);
      mod.openLogoPickerModal(panel, '', () => {});
    });
  }, '.subscriptions-logo-picker-modal', '#subscription-logo-search-input');
});

test('the document attach picker closes only when the press starts and ends on the backdrop (#3707)', async () => {
  components.stub('GET', '/api/v1/documents', { data: [] });
  await checkBackdrop('document picker', async () => {
    await components.render('/components/document-attach.js', async (root, mod) => {
      const { setPermissions } = await import(/** @type {any} */ ('/permissions.js'));
      setPermissions({ admin: true, modules: { budget: 'write', documents: 'write' }, widgets: {}, capabilities: {} });
      const { draw } = await import(/** @type {any} */ ('/utils/lit-draw.js'));
      draw(root, mod.renderDocumentAttachField());
      mod.bindDocumentAttachField(root);
    });
    await components.page.waitForSelector('[data-doc-attach-pick]', { timeout: 5000 });
    await components.page.$eval('[data-doc-attach-pick]', (button) => /** @type {HTMLElement} */ (button).click());
  }, '.doc-attach-picker', '#doc-attach-picker-search');
});

test('the budget name dialog closes only when the press starts and ends on the backdrop (#3707)', async () => {
  await checkBackdrop('budget name dialog', async () => {
    await components.page.evaluate(`(async () => {
      // A second open replaces the form. Close the one still open first, so the
      // name dialog is not removed with the panel it was drawn into.
      if (document.querySelector('dialog.modal-overlay')) {
        const { closeModal } = await import('/components/modal/index.js');
        await closeModal({ force: true });
        // closeModal resolves when the exit starts. The node leaves later, and
        // that close must not take the next name dialog with it.
        const started = Date.now();
        while (document.querySelector('dialog.modal-overlay') && Date.now() - started < 2000) {
          await new Promise((resolve) => { setTimeout(resolve, 20); });
        }
      }
      const { setPermissions } = await import('/permissions.js');
      setPermissions({ admin: true, modules: { budget: 'write', documents: 'write' }, widgets: {}, capabilities: {} });
      await import('/components/datepicker/index.js');
      const { openBudgetModal } = await import('/pages/budget/dialogs/entry-form.js');
      openBudgetModal({ mode: 'new' });
    })()`);
    await components.page.waitForSelector('#shared-modal-overlay:not(.modal-overlay--closing) #bm-add-category', { timeout: 5000 });
    await components.page.$eval('#bm-add-category', (button) => /** @type {HTMLElement} */ (button).click());
    await components.page.waitForSelector('.budget-inline-modal #budget-inline-name', { timeout: 5000 });
  }, '.budget-inline-modal', '#budget-inline-name');
});
