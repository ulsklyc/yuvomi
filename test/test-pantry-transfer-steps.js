/**
 * Unit & interaction tests for the step-by-step shopping -> pantry stock row chooser (#1630).
 * Uses Yuvomi's own fake-dom / stage harness (no external DOM library).
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-transfer-steps.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stage, settle, PlainEvent } from './overview-harness/stage.js';
import { withShopping, itemRow } from './shopping-harness.js';

// Assert elements as booleans (assert.ok), never with equal/deepEqual: a failure
// would make node format the whole fake DOM and run the machine out of memory.
const LOCATIONS = [
  { id: 1, name: 'Kühlschrank' },
  { id: 2, name: 'Vorratsschrank' },
];

/** @param {(s: ReturnType<typeof stage>) => unknown} fn */
async function withStepStage(fn) {
  const s = stage({});
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div id="page"></div></main><div id="bulk-pill-layer"></div>');
  try {
    await fn(s);
  } finally {
    s.restore();
  }
}

test('step session preselects exact match and adopts its unit when shopping item has no explicit unit', async () => {
  await withStepStage(async () => {
    const { PANTRY_UNITS } = await import('../public/shared/pantry-units.ts');
    const { pantryUnitWords } = await import('../public/pages/shopping/quantity.ts');
    const { createStepSession, buildStepPayload, hasExplicitUnitText } = await import('../public/pages/shopping/dialogs/pantry-transfer-steps.ts');
    const unitWords = pantryUnitWords(PANTRY_UNITS);

    assert.equal(hasExplicitUnitText('2', unitWords), false);
    assert.equal(hasExplicitUnitText('', unitWords), false);
    assert.equal(hasExplicitUnitText('500 g', unitWords), true);

    const pantry = {
      locations: LOCATIONS,
      items: [
        { id: 10, name: 'Hafermilch', unit: 'l', quantity: 1, location_id: 1, location_name: 'Kühlschrank', expires_on: null },
        { id: 11, name: 'Milch', unit: 'l', quantity: 2, location_id: 1, location_name: 'Kühlschrank', expires_on: '2027-02-01' },
      ],
    };
    const session = createStepSession(
      [itemRow({ id: 100, list_id: 1, name: 'Milch', quantity: '2', category: 'Milchprodukte', is_checked: 1 })],
      pantry,
      unitWords,
    );
    assert.deepEqual(session.choice, { kind: 'existing', itemId: 11 });
    assert.equal(session.entryUnit, 'l');
    assert.equal(session.entryQty, 2);

    const built = buildStepPayload(session, pantry);
    assert.ok('payload' in built);
    assert.equal(built.payload.target_item_id, 11);
    assert.equal(built.payload.unit, 'l');
    assert.equal(built.payload.quantity, 2);
  });
});

test('buildStepPayload blocks unit mismatch without converting and create_new stays explicit', async () => {
  await withStepStage(async () => {
    const { PANTRY_UNITS } = await import('../public/shared/pantry-units.ts');
    const { pantryUnitWords } = await import('../public/pages/shopping/quantity.ts');
    const { createStepSession, buildStepPayload } = await import('../public/pages/shopping/dialogs/pantry-transfer-steps.ts');
    const unitWords = pantryUnitWords(PANTRY_UNITS);

    const pantry = {
      locations: LOCATIONS,
      items: [
        { id: 20, name: 'Mehl', unit: 'kg', quantity: 1, location_id: 2, location_name: 'Vorratsschrank', expires_on: null },
      ],
    };
    const session = createStepSession(
      [itemRow({ id: 101, list_id: 1, name: 'Mehl', quantity: '500 g', category: 'Backwaren', is_checked: 1 })],
      pantry,
      unitWords,
    );
    // Incompatible explicit unit must NOT auto-preselect the kg row.
    assert.deepEqual(session.choice, { kind: 'new' });
    const newPayload = buildStepPayload(session, pantry);
    assert.ok('payload' in newPayload);
    assert.equal(newPayload.payload.create_new, true);
    assert.equal(newPayload.payload.unit, 'g');
    assert.equal(newPayload.payload.quantity, 500);

    // Explicitly picking the kg row produces a mismatch error (no conversion).
    session.choice = { kind: 'existing', itemId: 20 };
    const built = buildStepPayload(session, pantry);
    assert.ok('error' in built);
  });
});

test('bulk dialog remains default and exposes step-by-step chooser mode button', async () => {
  await withShopping({
    items: [itemRow({ id: 200, name: 'Milch', quantity: '3 l', category: 'Milchprodukte', is_checked: 1 })],
    answers: {
      '/pantry': {
        data: [
          { id: 31, name: 'Bio Milch', unit: 'l', quantity: 1, location_id: 1, location_name: 'Kühlschrank', expires_on: '2027-01-15' },
          { id: 32, name: 'H-Milch', unit: 'l', quantity: 2, location_id: 2, location_name: 'Vorratsschrank', expires_on: null },
        ],
        locations: LOCATIONS,
      },
    },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    const { panel } = await page.openDialog();
    assert.ok(panel.querySelector('#pantry-transfer-confirm'), 'bulk dialog is the default');
    assert.ok(panel.querySelector('#pantry-transfer-location'), 'bulk "All to" select stays unchanged');
    assert.ok(panel.querySelector('#pantry-transfer-clear'), 'bulk clear-list switch stays unchanged');
    assert.ok(panel.querySelector('#pantry-transfer-stepwise'), 'switch to step-by-step mode is offered');
  });
});

test('step-by-step splitting across multiple rows books each step and deletes shopping item only when finished', async () => {
  /** @type {Array<{ method: string, path: string, body: any }>} */
  const calls = [];
  await withShopping({
    items: [itemRow({ id: 200, name: 'Milch', quantity: '3 l', category: 'Milchprodukte', is_checked: 1 })],
    answers: {
      '/pantry': {
        data: [
          { id: 31, name: 'Bio Milch', unit: 'l', quantity: 1, location_id: 1, location_name: 'Kühlschrank', expires_on: '2027-01-15' },
          { id: 32, name: 'H-Milch', unit: 'l', quantity: 2.5, location_id: 2, location_name: 'Vorratsschrank', expires_on: null },
          { id: 33, name: 'Apfelsaft', unit: 'l', quantity: 1, location_id: 2, location_name: 'Vorratsschrank', expires_on: null },
        ],
        locations: LOCATIONS,
      },
    },
    write: (method, path, body) => {
      calls.push({ method, path, body });
      if (method === 'POST' && path === '/pantry/import-shopping') {
        const entry = /** @type {any} */ (body).items[0];
        if (entry.create_new) {
          return { data: { added: 1, merged: 0, skipped: 0, changes: [{ pantry_item_id: 99, kind: 'added' }] } };
        }
        return { data: { added: 0, merged: 1, skipped: 0, changes: [{ pantry_item_id: entry.target_item_id, kind: 'merged', quantity_added: entry.quantity, expires_set: false }] } };
      }
      return { ok: true };
    },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    const { panel: bulkPanel } = await page.openDialog();
    const beforeSteps = page.opened.length;
    /** @type {any} */ (bulkPanel.querySelector('#pantry-transfer-stepwise')).click();
    await settle(5);
    assert.equal(page.opened.length, beforeSteps + 1, 'step-by-step dialog opened');
    const stepCfg = page.opened.at(-1);
    assert.equal(stepCfg.dirtyGuard, false);
    assert.equal(typeof stepCfg.beforeClose, 'function');

    const { panel } = await page.openDialog();
    /** @type {unknown[]} */
    const lifted = [];
    /** @type {any} */ (globalThis).__mountFooter = (/** @type {unknown} */ target) => { lifted.push(target); };
    // Plain word filter shows Bio Milch and H-Milch, hides Apfelsaft.
    assert.ok(panel.querySelector('.pantry-step__radio[value="31"]'), 'Bio Milch listed');
    assert.ok(panel.querySelector('.pantry-step__radio[value="32"]'), 'H-Milch listed');
    assert.ok(!panel.querySelector('.pantry-step__radio[value="33"]'), 'unrelated Apfelsaft filtered out');

    // Search field reveals everything else.
    const search = /** @type {any} */ (panel.querySelector('#pantry-step-search'));
    search.value = 'apfel';
    search.dispatchEvent(new PlainEvent('input'));
    await settle(3);
    assert.ok(panel.querySelector('.pantry-step__radio[value="33"]'), 'search reveals Apfelsaft');
    assert.ok(panel.querySelector('#pantry-step-search') === search, 'typing does not redraw the field');
    const searchClear = /** @type {any} */ (panel.querySelector('#pantry-step-search'));
    searchClear.value = '';
    searchClear.dispatchEvent(new PlainEvent('input'));
    await settle(3);

    // Select Bio Milch (row 31) and book 1 l of 3 l.
    const row31 = /** @type {any} */ (panel.querySelector('.pantry-step__radio[value="31"]'));
    row31.checked = true;
    row31.dispatchEvent(new PlainEvent('change'));
    await settle(3);
    const qty1 = /** @type {any} */ (panel.querySelector('#pantry-step-qty'));
    qty1.value = '1';
    qty1.dispatchEvent(new PlainEvent('input'));
    /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
    await page.quiet();

    assert.equal(calls.length, 1);
    assert.ok(lifted.length === 1 && lifted[0] === panel, 'the redrawn footer replaces the one on the panel');
    delete (/** @type {any} */ (globalThis)).__mountFooter;
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].path, '/pantry/import-shopping');
    assert.equal(calls[0].body.items[0].target_item_id, 31);
    assert.equal(calls[0].body.items[0].quantity, 1);
    assert.ok(panel.querySelector('.pantry-step__split-status'), 'shows split status with remaining amount');
    assert.match(panel.querySelector('[data-row-id="32"] .pantry-step__option-meta')?.textContent ?? '', /2,5\s/, 'amounts stand in the number format of the region');
    assert.equal(/** @type {any} */ (panel.querySelector('#pantry-step-unit')).disabled, true,
      'the unit is fixed while a remainder is open: nothing converts');

    // Book remaining 2 l into H-Milch (row 32).
    const row32 = /** @type {any} */ (panel.querySelector('.pantry-step__radio[value="32"]'));
    row32.checked = true;
    row32.dispatchEvent(new PlainEvent('change'));
    await settle(3);
    assert.equal(/** @type {any} */ (panel.querySelector('#pantry-step-qty')).value, '2', 'defaults to remaining quantity');
    /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
    await page.quiet();

    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].body.items[0].target_item_id, 32);
    assert.equal(calls[1].body.items[0].quantity, 2);
    assert.equal(calls[2].method, 'DELETE');
    assert.equal(calls[2].path, '/shopping/1/items/checked', 'the path that keeps the purchase history');
    assert.deepEqual(JSON.parse(calls[2].body.body), { ids: [200] });
    assert.equal(calls.some((c) => c.method === 'PATCH'), false, 'never writes reduced quantity back');
  });
});

test('mid-split beforeClose asks once with create-remainder option and never patches shopping item', async () => {
  /** @type {Array<{ method: string, path: string, body: any }>} */
  const calls = [];
  await withShopping({
    items: [itemRow({ id: 300, name: 'Joghurt', quantity: '4 pcs', category: 'Milchprodukte', is_checked: 1 })],
    answers: {
      '/pantry': {
        data: [
          { id: 41, name: 'Joghurt', unit: 'pcs', quantity: 2, location_id: 1, location_name: 'Kühlschrank', expires_on: '2027-01-20' },
        ],
        locations: LOCATIONS,
      },
    },
    write: (method, path, body) => {
      calls.push({ method, path, body });
      if (method === 'POST' && path === '/pantry/import-shopping') {
        const entry = /** @type {any} */ (body).items[0];
        if (entry.create_new) {
          return { data: { added: 1, merged: 0, skipped: 0, changes: [{ pantry_item_id: 77, kind: 'added' }] } };
        }
        return { data: { added: 0, merged: 1, skipped: 0, changes: [{ pantry_item_id: entry.target_item_id, kind: 'merged', quantity_added: entry.quantity, expires_set: false }] } };
      }
      return { ok: true };
    },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    const { panel: bulkPanel } = await page.openDialog();
    /** @type {any} */ (bulkPanel.querySelector('#pantry-transfer-stepwise')).click();
    await settle(5);
    const stepCfg = page.opened.at(-1);
    const { panel } = await page.openDialog();

    // Before booking anything, beforeClose returns true immediately without prompting.
    const openedBefore = page.opened.length;
    assert.equal(await stepCfg.beforeClose(), true);
    assert.equal(page.opened.length, openedBefore, 'no mid-split prompt when nothing placed yet');

    // Place 1 of 4 into exact match row 41.
    const qty = /** @type {any} */ (panel.querySelector('#pantry-step-qty'));
    qty.value = '1';
    qty.dispatchEvent(new PlainEvent('input'));
    /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
    assert.equal(await stepCfg.beforeClose(), false, 'no closing while a booking is on its way');
    await page.quiet();

    // Mid-split close -> "Keep placing".
    const keepPromise = stepCfg.beforeClose();
    await settle(5);
    const { panel: keepPanel } = await page.openDialog();
    /** @type {any} */ (keepPanel.querySelector('[data-midsplit="keep"]')).click();
    assert.equal(await keepPromise, false, 'keeps dialog open');

    // Mid-split close -> "Close without placing" leaves shopping item untouched.
    const closePromise = stepCfg.beforeClose();
    await settle(5);
    const { panel: closePanel } = await page.openDialog();
    /** @type {any} */ (closePanel.querySelector('[data-midsplit="close"]')).click();
    assert.equal(await closePromise, true, 'closes without placing remainder');
    assert.equal(calls.length, 1, 'no extra booking or delete');
    assert.equal(calls.some((c) => c.method === 'PATCH'), false);

    // Mid-split close -> "Create remainder as new row" books 3 pcs with create_new and deletes item.
    const createPromise = stepCfg.beforeClose();
    await settle(5);
    const { panel: createPanel } = await page.openDialog();
    /** @type {any} */ (createPanel.querySelector('[data-midsplit="create-new"]')).click();
    assert.equal(await createPromise, true, 'closes after creating remainder');
    await page.quiet();

    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].path, '/pantry/import-shopping');
    assert.equal(calls[1].body.items[0].create_new, true);
    assert.equal(calls[1].body.items[0].quantity, 3);
    assert.equal(calls[2].method, 'DELETE');
    assert.equal(calls[2].path, '/shopping/1/items/checked');
    assert.deepEqual(JSON.parse(calls[2].body.body), { ids: [300] });
    assert.equal(calls.some((c) => c.method === 'PATCH'), false, 'never writes reduced quantity back');
  });
});

test('a row that already has a best-before takes none: field hidden, nothing sent', async () => {
  await withStepStage(async () => {
    const { PANTRY_UNITS } = await import('../public/shared/pantry-units.ts');
    const { pantryUnitWords } = await import('../public/pages/shopping/quantity.ts');
    const { createStepSession, buildStepPayload } = await import('../public/pages/shopping/dialogs/pantry-transfer-steps.ts');
    const pantry = {
      locations: LOCATIONS,
      items: [
        { id: 50, name: 'Quark', unit: 'pcs', quantity: 1, location_id: 1, location_name: 'Kühlschrank', expires_on: '2027-01-02' },
        { id: 51, name: 'Quark', unit: 'pcs', quantity: 1, location_id: 2, location_name: 'Vorratsschrank', expires_on: null },
      ],
    };
    const session = createStepSession(
      [itemRow({ id: 400, list_id: 1, name: 'Quark', quantity: '1', category: 'Milchprodukte', is_checked: 1 })],
      pantry,
      pantryUnitWords(PANTRY_UNITS),
    );
    session.expiresOn = '2027-03-01';
    const sent = (/** @type {number} */ itemId) => {
      session.choice = { kind: 'existing', itemId };
      const built = buildStepPayload(session, pantry);
      return 'payload' in built ? built.payload.expires_on : built.error;
    };
    assert.equal(sent(50), null);
    assert.equal(sent(51), '2027-03-01');
  });
});

test('a search never hides the chosen row, a split counts one item, an unticked item is passed over', async () => {
  /** @type {Array<{ method: string, path: string, body: any }>} */
  const calls = [];
  await withShopping({
    items: [
      itemRow({ id: 500, name: 'Milch', quantity: '2 l', category: 'Milchprodukte', is_checked: 1 }),
      itemRow({ id: 501, name: 'Butter', quantity: '1', category: 'Milchprodukte', is_checked: 1 }),
    ],
    answers: {
      '/pantry': {
        data: [{ id: 61, name: 'Milch', unit: 'l', quantity: 1, location_id: 1, location_name: 'Kühlschrank', expires_on: null }],
        locations: LOCATIONS,
      },
    },
    write: (method, path, body) => {
      calls.push({ method, path, body });
      if (method !== 'POST') return { ok: true };
      const entry = /** @type {any} */ (body).items[0];
      return { data: { added: 0, merged: 1, skipped: 0, changes: [{ pantry_item_id: entry.target_item_id, kind: 'merged', quantity_added: entry.quantity, expires_set: false }] } };
    },
  }, async (page) => {
    /** @type {unknown[]} */
    const toasts = [];
    const { state } = await import('../public/pages/shopping/state.ts');
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    const { panel: bulkPanel } = await page.openDialog();
    /** @type {any} */ (bulkPanel.querySelector('#pantry-transfer-stepwise')).click();
    await settle(5);
    const { panel } = await page.openDialog();

    const search = /** @type {any} */ (panel.querySelector('#pantry-step-search'));
    search.value = 'zzz';
    search.dispatchEvent(new PlainEvent('input'));
    await settle(3);
    assert.ok(panel.querySelector('.pantry-step__radio[value="61"]'), 'the preselected row stays visible');

    // Another device unticks the butter.
    const butter = state.items.find((i) => i.id === 501);
    assert.ok(butter);
    butter.is_checked = 0;

    const qty = /** @type {any} */ (panel.querySelector('#pantry-step-qty'));
    qty.value = '1';
    qty.dispatchEvent(new PlainEvent('input'));
    /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
    await page.quiet();
    /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
    await page.quiet();

    toasts.push(...page.toasts);
    assert.deepEqual(calls.map((c) => c.method), ['POST', 'POST', 'DELETE']);
    assert.equal(panel.querySelector('.pantry-step')?.getAttribute('data-item-id'), '500', 'no step for the unticked item');
    assert.equal(toasts.length, 1);
    assert.match(String(toasts[0]), /\b1\b/);
  });
});

for (const [way, quantity] of [['the last booking', '1'], ['the remainder prompt', '3']]) {
  test(`a failed delete after ${way} says the item is in stock but still listed`, async () => {
    await withShopping({
      items: [itemRow({ id: 600, name: 'Reis', quantity, category: 'Backwaren', is_checked: 1 })],
      answers: { '/pantry': { data: [], locations: LOCATIONS } },
      write: (method) => {
        if (method === 'DELETE') throw Object.assign(new Error('offline'), { status: 500 });
        return { data: { added: 1, merged: 0, skipped: 0, changes: [{ pantry_item_id: 90, kind: 'added' }] } };
      },
    }, async (page) => {
      page.menu('list-actions-menu');
      await page.tap('[data-action="checked-to-pantry"]');
      const { panel: bulkPanel } = await page.openDialog();
      /** @type {any} */ (bulkPanel.querySelector('#pantry-transfer-stepwise')).click();
      await settle(5);
      const stepCfg = page.opened.at(-1);
      const { panel } = await page.openDialog();
      const qty = /** @type {any} */ (panel.querySelector('#pantry-step-qty'));
      qty.value = '1';
      qty.dispatchEvent(new PlainEvent('input'));
      /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
      await page.quiet();
      if (quantity !== '1') {
        const closing = stepCfg.beforeClose();
        await settle(5);
        const { panel: ask } = await page.openDialog();
        /** @type {any} */ (ask.querySelector('[data-midsplit="create-new"]')).click();
        assert.equal(await closing, true);
        await page.quiet();
      }
      const messages = page.toasts.map((args) => String(args[0]));
      assert.ok(messages.some((m) => m.includes('toPantryStepStillListed') || /Reis.*Einkaufsliste/.test(m)),
        `no warning in ${JSON.stringify(messages)}`);
      assert.equal(page.toasts.length, 1, 'no success message on top of it: it would clear the warning');
    });
  });
}

test('a remainder the server skips keeps the dialog open and says nothing was booked', async () => {
  let posts = 0;
  /** @type {string[]} */
  const calls = [];
  await withShopping({
    items: [itemRow({ id: 700, name: 'Reis', quantity: '3', category: 'Backwaren', is_checked: 1 })],
    answers: { '/pantry': { data: [], locations: LOCATIONS } },
    write: (method) => {
      calls.push(method);
      posts += 1;
      if (posts > 1) return { data: { added: 0, merged: 0, skipped: 1, changes: [] } };
      return { data: { added: 1, merged: 0, skipped: 0, changes: [{ pantry_item_id: 90, kind: 'added' }] } };
    },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    const { panel: bulkPanel } = await page.openDialog();
    /** @type {any} */ (bulkPanel.querySelector('#pantry-transfer-stepwise')).click();
    await settle(5);
    const stepCfg = page.opened.at(-1);
    const { panel } = await page.openDialog();
    const qty = /** @type {any} */ (panel.querySelector('#pantry-step-qty'));
    qty.value = '1';
    qty.dispatchEvent(new PlainEvent('input'));
    /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
    await page.quiet();
    const closing = stepCfg.beforeClose();
    await settle(5);
    const { panel: ask } = await page.openDialog();
    /** @type {any} */ (ask.querySelector('[data-midsplit="create-new"]')).click();
    assert.equal(await closing, false, 'the dialog stays open');
    assert.equal(panel.querySelector('.pantry-step__error')?.hidden, false);
    assert.deepEqual(calls, ['POST', 'POST'], 'the shopping item is not removed');
  });
});

test('a chosen row that is gone is no longer offered and the step falls back to a new row', async () => {
  await withShopping({
    items: [itemRow({ id: 800, name: 'Milch', quantity: '1 l', category: 'Milchprodukte', is_checked: 1 })],
    answers: {
      '/pantry': {
        data: [{ id: 81, name: 'Milch', unit: 'l', quantity: 1, location_id: 1, location_name: 'Kühlschrank', expires_on: null }],
        locations: LOCATIONS,
      },
    },
    write: () => {
      throw Object.assign(new Error('gone'), { status: 400, data: { reason: 'pantry_target_not_found' } });
    },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    const { panel: bulkPanel } = await page.openDialog();
    /** @type {any} */ (bulkPanel.querySelector('#pantry-transfer-stepwise')).click();
    await settle(5);
    const { panel } = await page.openDialog();
    /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
    await page.quiet();
    assert.ok(!panel.querySelector('.pantry-step__radio[value="81"]'), 'the gone row is still offered');
    assert.equal(panel.querySelector('.pantry-step__error')?.hidden, false);
  });
});

/** @param {string} quantity @param {(session: any, setEntryUnit: (session: any, unit: string) => void) => void} fn */
async function withSession(quantity, fn) {
  await withStepStage(async () => {
    const { PANTRY_UNITS } = await import('../public/shared/pantry-units.ts');
    const { pantryUnitWords } = await import('../public/pages/shopping/quantity.ts');
    const { createStepSession, setEntryUnit } = await import('../public/pages/shopping/dialogs/pantry-transfer-steps.ts');
    fn(createStepSession([itemRow({ id: 900, list_id: 1, name: 'Mehl', quantity, category: 'Backwaren', is_checked: 1 })],
      { locations: LOCATIONS, items: [] }, pantryUnitWords(PANTRY_UNITS)), setEntryUnit);
  });
}

test('another unit takes the remainder along: converted, by number, or unknown until the first booking', async () => {
  const seen = (/** @type {any} */ s) => [s.entryUnit, s.entryQty, s.remainingQty, s.remainderUnknown];
  await withSession('500 g', (s, setEntryUnit) => {
    setEntryUnit(s, 'kg');
    assert.deepEqual(seen(s), ['kg', 0.5, 0.5, false], 'converted, not 500 kg');
    s.entryQty = 0.2;
    setEntryUnit(s, 'g');
    assert.deepEqual(seen(s), ['g', 0.2, 500, false], 'a typed amount stays');
    setEntryUnit(s, 'pcs');
    assert.equal(s.remainderUnknown, true, 'grams say nothing about pieces');
    setEntryUnit(s, 'g');
    assert.deepEqual([s.remainingQty, s.remainderUnknown], [500, false]);
  });
  await withSession('4 g', (s, setEntryUnit) => {
    setEntryUnit(s, 'kg');
    assert.equal(s.entryQty, 0, 'too little for the new unit: never 4 kg');
  });
  await withSession('2', (s, setEntryUnit) => {
    setEntryUnit(s, 'l');
    assert.deepEqual(seen(s), ['l', 2, 2, false], 'the item named no unit: the number stands');
  });
});

/** Opens the step dialog for one item without stock. @param {any} page */
async function openSteps(page) {
  page.menu('list-actions-menu');
  await page.tap('[data-action="checked-to-pantry"]');
  const { panel: bulkPanel } = await page.openDialog();
  /** @type {any} */ (bulkPanel.querySelector('#pantry-transfer-stepwise')).click();
  await settle(5);
  return (await page.openDialog()).panel;
}
const setField = (/** @type {any} */ field, /** @type {string} */ value, /** @type {string} */ event) => {
  field.value = value;
  field.dispatchEvent(new PlainEvent(event));
};
const ADDED = { data: { added: 1, merged: 0, skipped: 0, changes: [{ pantry_item_id: 90, kind: 'added' }] } };

test('packs booked as kilos are one whole booking: no remainder in the wrong unit', async () => {
  /** @type {Array<{ method: string, body: any }>} */
  const calls = [];
  await withShopping({
    items: [itemRow({ id: 901, name: 'Reis', quantity: '3 pkg', category: 'Backwaren', is_checked: 1 })],
    answers: { '/pantry': { data: [], locations: LOCATIONS } },
    write: (method, _path, body) => { calls.push({ method, body }); return method === 'POST' ? ADDED : { deleted: 1 }; },
  }, async (page) => {
    const panel = await openSteps(page);
    setField(panel.querySelector('#pantry-step-unit'), 'kg', 'change');
    setField(panel.querySelector('#pantry-step-qty'), '1.5', 'input');
    /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click();
    await page.quiet();
    assert.deepEqual(calls.map((c) => c.method), ['POST', 'DELETE']);
    assert.deepEqual([calls[0].body.items[0].quantity, calls[0].body.items[0].unit], [1.5, 'kg']);
  });
});

test('a booking whose answer never came is sent again with the same key, a changed one with a new key', async () => {
  /** @type {any[]} */
  const keys = [];
  let failures = 2;
  await withShopping({
    items: [itemRow({ id: 902, name: 'Reis', quantity: '3', category: 'Backwaren', is_checked: 1 })],
    answers: { '/pantry': { data: [], locations: LOCATIONS } },
    write: (method, _path, _body, /** @type {any} */ opts) => {
      if (method !== 'POST') return { deleted: 1 };
      keys.push(opts?.headers?.['Idempotency-Key']);
      if (failures-- > 0) throw Object.assign(new Error('gone'), { status: 0 });
      return ADDED;
    },
  }, async (page) => {
    const panel = await openSteps(page);
    const book = async () => { /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click(); await page.quiet(); };
    await book();
    await book();
    setField(panel.querySelector('#pantry-step-qty'), '1', 'input');
    await book();
    await book();
    assert.ok(keys[0]);
    assert.equal(keys[1], keys[0], 'the same booking again');
    assert.equal(new Set(keys).size, 3, 'another amount and the next booking are new ones');
  });
});

test('an answer without a readable receipt keeps the key, and the fields rest while a booking is on its way', async () => {
  /** @type {any[]} */
  const keys = [];
  /** @type {any} */
  let panel;
  /** @type {unknown[]} */
  const inert = [];
  await withShopping({
    items: [itemRow({ id: 903, name: 'Reis', quantity: '3', category: 'Backwaren', is_checked: 1 })],
    answers: { '/pantry': { data: [], locations: LOCATIONS } },
    write: (method, _path, _body, /** @type {any} */ opts) => {
      if (method !== 'POST') return { deleted: 1 };
      inert.push(panel.querySelector('.pantry-step').inert);
      keys.push(opts?.headers?.['Idempotency-Key']);
      return keys.length === 1 ? null : ADDED;
    },
  }, async (page) => {
    panel = await openSteps(page);
    setField(panel.querySelector('#pantry-step-qty'), '1', 'input');
    for (let i = 0; i < 2; i += 1) {
      panel.querySelector('#pantry-step-confirm').click();
      await page.quiet();
    }
    assert.equal(keys[1], keys[0]);
    assert.deepEqual(inert, [true, true]);
    assert.ok(!panel.querySelector('.pantry-step').inert, 'free again for the remainder');
  });
});

test('a chosen row whose unit changed elsewhere is read again, and the step says why nothing was booked', async () => {
  const milk = { id: 82, name: 'Milch', unit: 'l', quantity: 1, location_id: 1, location_name: 'Kühlschrank', expires_on: null };
  const pantry = { data: [milk], locations: LOCATIONS };
  let posts = 0;
  await withShopping({
    items: [itemRow({ id: 904, name: 'Milch', quantity: '1 l', category: 'Milchprodukte', is_checked: 1 })],
    answers: { '/pantry': pantry },
    write: () => {
      posts += 1;
      pantry.data = [{ ...milk, unit: 'ml', quantity: 1000 }];
      throw Object.assign(new Error('unit'), { status: 400, data: { reason: 'pantry_unit_mismatch' } });
    },
  }, async (page) => {
    const panel = await openSteps(page);
    const book = async () => { /** @type {any} */ (panel.querySelector('#pantry-step-confirm')).click(); await page.quiet(); };
    await book();
    const row = /** @type {any} */ (panel.querySelector('.pantry-step__radio[value="82"]'));
    assert.ok(row?.closest('.pantry-step__option--mismatch'), 'the row stays, with its new unit');
    assert.match(panel.querySelector('.pantry-step__error')?.textContent ?? '', /UnitMismatch|Einheit/);
    await book();
    assert.equal(posts, 1, 'no new row behind the back of the user');
  });
});

test('while the bulk transfer is on its way the step mode cannot be opened, after a refusal it can again', async () => {
  /** @type {any} */
  let bulk;
  /** @type {unknown[]} */
  const during = [];
  await withShopping({
    items: [itemRow({ id: 905, name: 'Reis', quantity: '3', category: 'Backwaren', is_checked: 1 })],
    answers: { '/pantry': { data: [], locations: LOCATIONS } },
    write: () => {
      during.push(bulk.querySelector('#pantry-transfer-stepwise').disabled);
      throw Object.assign(new Error('no'), { status: 500 });
    },
  }, async (page) => {
    page.menu('list-actions-menu');
    await page.tap('[data-action="checked-to-pantry"]');
    ({ panel: bulk } = await page.openDialog());
    bulk.querySelector('#pantry-transfer-confirm').click();
    await page.quiet();
    assert.deepEqual(during, [true]);
    assert.ok(!bulk.querySelector('#pantry-transfer-stepwise').disabled, 'usable again');
  });
});

test('the remainder is booked once, also when "Book" is pressed while the item leaves the list', async () => {
  /** @type {any} */
  let panel;
  /** @type {number[]} */
  const booked = [];
  await withShopping({
    items: [itemRow({ id: 906, name: 'Reis', quantity: '3', category: 'Backwaren', is_checked: 1 })],
    answers: { '/pantry': { data: [], locations: LOCATIONS } },
    write: (method, _path, body) => {
      if (method === 'POST') booked.push(/** @type {any} */ (body).items[0].quantity);
      else if (booked.length === 2) panel.querySelector('#pantry-step-confirm').click();
      return method === 'POST' ? ADDED : { deleted: 1 };
    },
  }, async (page) => {
    panel = await openSteps(page);
    const step = page.opened.at(-1);
    setField(panel.querySelector('#pantry-step-qty'), '1', 'input');
    panel.querySelector('#pantry-step-confirm').click();
    await page.quiet();
    const closing = step.beforeClose();
    await settle(5);
    /** @type {any} */ ((await page.openDialog()).panel.querySelector('[data-midsplit="create-new"]')).click();
    assert.equal(await closing, true);
    await page.quiet();
    assert.deepEqual(booked, [1, 2]);
  });
});
