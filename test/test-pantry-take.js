/**
 * Tests: taking an amount from a pantry batch, its undo and the stepper beside it (#3307)
 * Modul: /public/pages/pantry.js
 *
 * Three edge cases Codex found on #2850, each driven through the real page
 * code against a stub server that keeps a quantity of its own:
 *
 *   1. A take, its undo and the debounced stepper write of the same batch run
 *      one after another, and a step still waiting for its write is rebased by
 *      what the take or undo changed. The stepper writes an absolute quantity
 *      computed from what the row showed; a take and its undo are deltas on
 *      the server. Before, an undo pressed while a step waited wrote 120 g
 *      where 150 g were meant (250 - 30 taken, -100 stepped, +30 undone).
 *   2. A 200 whose body never arrived is an open outcome, not a refusal: the
 *      take may be booked, so the dialog stays and keeps its Idempotency-Key.
 *   3. The take dialog that waits for the item dialog's closing animation
 *      opens only if nothing else took the dialog slot or the page meanwhile.
 *
 * Timing: the stepper's debounce is shortened through the page's test hook,
 * and every wait is on a condition (`until`), never a fixed sleep.
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-take.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** The stubs read globals; untyped on purpose, like the API answers they stand for. */
const G = /** @type {any} */ (globalThis);

G.HTMLElement = class HTMLElement {};
G.customElements = { define() {}, get() { return undefined; } };

/** A generic node: enough for the row the page refreshes in place. */
function makeNode() {
  /** @type {Map<string, string>} */
  const attrs = new Map();
  /** @type {any} */
  const node = {
    style: {}, dataset: {}, children: [], html: '',
    className: '', textContent: '', type: '', hidden: false, disabled: false,
    isConnected: true,
    classList: { add() {}, remove() {}, toggle() {} },
    /** @param {string} name @param {unknown} value */
    setAttribute(name, value) { attrs.set(name, String(value)); },
    /** @param {string} name */
    removeAttribute(name) { attrs.delete(name); },
    /** @param {string} name */
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    /** @param {any} child */
    appendChild(child) { node.children.push(child); return child; },
    /** @param {any[]} kids */
    append(...kids) { node.children.push(...kids); },
    /** @param {any[]} kids */
    prepend(...kids) { node.children.unshift(...kids); },
    replaceChildren() { node.children = []; },
    replaceWith() {},
    /** @param {string} _where @param {string} html */
    insertAdjacentHTML(_where, html) { node.html += html; },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {},
  };
  return node;
}

G.window = { matchMedia: () => ({ matches: false }), addEventListener() {}, yuvomi: {} };
G.location = { pathname: '/pantry' };
G.document = {
  createElement: () => makeNode(),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  documentElement: { lang: 'de' },
  activeElement: null,
};

/** The page's test handle, untyped: its state holds plain API rows. */
const P = /** @type {any} */ ((await import('../public/pages/pantry.js')).__test);

const BUTTER_ID = 7;

/**
 * Waits until `ready()` holds, one timer turn at a time, so a debounced write
 * and every answer queued behind it can run. Fails after a bounded number of
 * turns instead of hanging.
 * @param {() => boolean} ready
 * @param {string} what
 */
async function until(ready, what) {
  for (let turn = 0; turn < 2000; turn += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail(`timed out waiting for: ${what}`);
}

/**
 * One macrotask turn: every promise chain already started has run to its end.
 * For the cases that assert something did NOT happen - the continuation under
 * test is a microtask chain, so after this turn it has either acted or not.
 */
const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Every gate a case opened: cleanup() releases them, so a failed case cannot block the batch's write queue for the next. */
/** @type {Array<() => void>} */
const openGates = [];

/** @returns {{ promise: Promise<void>, release: () => void }} */
function gate() {
  /** @type {() => void} */
  let release = () => {};
  const promise = new Promise((resolve) => { release = () => resolve(undefined); });
  openGates.push(release);
  return { promise, release };
}

/**
 * A stub server with a quantity of its own. A take subtracts (down to 0), an
 * undo adds, a PATCH sets - as server/routes/pantry.js does. `hold[op]` keeps
 * the next request of that kind in transit: it reaches the server only when
 * released, so a later request can overtake it.
 * @param {number} quantity
 */
function stubServer(quantity) {
  const server = {
    quantity,
    /** @type {string[]} what reached the server, in order */
    log: /** @type {string[]} */ ([]),
    /** @type {Record<string, { promise: Promise<void>, release: () => void } | undefined>} */
    hold: {},
    /** @type {number} requests sent and not yet answered */
    open: 0,
  };
  const row = () => ({ ...P.state.items.find((/** @type {any} */ i) => i.id === BUTTER_ID), quantity: server.quantity });
  /** @param {string} op */
  const transit = async (op) => {
    const held = server.hold[op];
    server.hold[op] = undefined;
    if (held) await held.promise;
  };
  G.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {any} */ body) => {
      server.open += 1;
      try {
        if (path.endsWith('/take/undo')) {
          await transit('undo');
          server.quantity += body.amount;
          server.log.push(`undo +${body.amount} -> ${server.quantity}`);
          return { data: row() };
        }
        await transit('take');
        const taken = Math.min(server.quantity, body.amount);
        server.quantity -= taken;
        server.log.push(`take -${taken} -> ${server.quantity}`);
        return { data: row(), taken };
      } finally {
        server.open -= 1;
      }
    },
    patch: async (/** @type {string} */ _path, /** @type {any} */ body) => {
      server.open += 1;
      try {
        await transit('patch');
        server.quantity = body.quantity;
        server.log.push(`patch ${body.quantity}`);
        return { data: row() };
      } finally {
        server.open -= 1;
      }
    },
  };
  return server;
}

/** The row of the batch: the two places refreshRowQuantity touches, and its stepper. */
function makeRow(step = 100) {
  const quantityEl = makeNode();
  const minus = makeNode();
  const stepper = makeNode();
  stepper.dataset.step = String(step);
  const row = makeNode();
  row.querySelector = (/** @type {string} */ sel) => {
    if (sel === '.pantry-row__quantity') return quantityEl;
    if (sel === '[data-action="decrease"]') return minus;
    if (sel === '.pantry-stepper') return stepper;
    return null;
  };
  return { row, quantityEl };
}

/**
 * A take-dialog panel whose fields are plain objects; listeners are kept per selector and event.
 * @param {Record<string, string>} [values]
 */
function takePanel(values = {}) {
  /** @type {Record<string, any>} */
  const fields = {};
  /** @type {Record<string, any>} */
  const on = {};
  const panel = {
    /** @param {string} sel */
    querySelector: (sel) => {
      fields[sel] ??= {
        value: values[sel] ?? '', dataset: {}, hidden: false, disabled: false, textContent: '',
        /** @param {string} type @param {Function} fn */
        addEventListener(type, fn) { on[`${sel} ${type}`] = fn; },
      };
      return fields[sel];
    },
    querySelectorAll: () => [],
  };
  return { panel, fields, on };
}

/** @param {any[]} closed */
function takeHandle(closed) {
  return {
    signal: new AbortController().signal,
    isOpen: () => true,
    close: async (/** @type {any} */ opts) => { closed.push(opts); return true; },
  };
}

/** Butter, 250 g, one batch on a stub page with its row and live region. */
function stage(quantity = 250) {
  P.intents.clear();
  P.resetLoadOrderForTest();
  P.state.items = [{
    id: BUTTER_ID, product_id: 70, name: 'Butter', quantity, unit: 'g',
    min_quantity: null, expires_on: null, category: 'Sonstiges', location_id: null,
  }];
  P.state.products = [{ id: 70, name: 'Butter', unit: 'g', category: 'Sonstiges', min_quantity: null }];
  P.state.locations = [];
  P.state.categories = [];
  P.state.filter = 'all';
  P.state.query = '';
  const live = makeNode();
  const { row, quantityEl } = makeRow();
  P.setContainerForTest({
    /** @param {string} sel */
    querySelector: (sel) => {
      if (sel === '#pantry-live') return live;
      if (sel === `.pantry-row[data-id="${BUTTER_ID}"]`) return row;
      return null;
    },
    querySelectorAll: () => [],
  });
  P.setQuantityDebounceMsForTest(5);
  /** @type {any[]} */
  const toasts = [];
  G.window.yuvomi = {
    showToast: (/** @type {string} */ msg, /** @type {string} */ type, /** @type {number} */ _d, /** @type {any} */ action) => {
      toasts.push({ msg, type, action });
      return true;
    },
  };
  /** @type {any[]} */
  const closed = [];
  /** @type {any[]} */
  const opened = [];
  G.__openModal = (/** @type {any} */ opts) => { opened.push(opts); return takeHandle(closed); };
  G.__closeModal = () => true;
  return { row, quantityEl, toasts, closed, opened };
}

function cleanup() {
  for (const release of openGates.splice(0)) release();
  P.intents.clear();
  P.resetLoadOrderForTest();
  P.state.items = [];
  P.state.products = [];
  P.setContainerForTest(null);
  P.setQuantityDebounceMsForTest(null);
  G.window.yuvomi = {};
  for (const key of ['__apiStub', '__openModal', '__closeModal', '__whenModalClosed', '__modalContextId']) delete G[key];
}

const butter = () => P.state.items.find((/** @type {any} */ i) => i.id === BUTTER_ID);

/**
 * Takes `amount` through the real dialog, waits for the answer and returns
 * the undo of its toast.
 * @param {ReturnType<typeof stage>} page
 * @param {string} amount
 */
async function take(page, amount) {
  const before = page.toasts.length;
  P.openTakeModal(butter());
  const { panel, on } = takePanel({ '#pantry-take-amount': amount });
  page.opened.at(-1).onSave(panel);
  await on['#pantry-take-form submit']({ preventDefault() {} });
  await until(() => page.toasts.length > before, 'the take toast');
  const undo = page.toasts.at(-1).action;
  assert.equal(typeof undo, 'function', 'the take toast carries its undo');
  return /** @type {() => Promise<void>} */ (undo);
}

/** Everything sent has an answer and no step waits for its write. */
const quiet = (/** @type {{ open: number }} */ server) => () => server.open === 0 && P.intents.size === 0;

// --------------------------------------------------------
// 1. take, undo and the stepper write one after another
// --------------------------------------------------------

test('#3307: undo pressed while a step waits for its write: the step lands on the restored stock (150, not 120)', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    assert.equal(server.quantity, 220);
    // -100 g on the row: it shows 120, the PATCH waits behind the debounce.
    P.adjustQuantity(butter(), -1, page.row);
    assert.equal(P.quantityOf(butter()), 120);
    // Undo before the debounce fires.
    await undo();
    await until(quiet(server), 'the step and the undo to settle');
    assert.equal(server.quantity, 150, `30 back and one step down from 250 - server saw: ${server.log.join(', ')}`);
    assert.equal(butter().quantity, 150, 'the state says what the server holds');
    assert.match(page.quantityEl.textContent, /^150\b/, 'and so does the row');
  } finally {
    cleanup();
  }
});

test('#3307: undo pressed while the step\'s PATCH is still in transit waits for it instead of overtaking it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    const patch = gate();
    server.hold.patch = patch;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    const undone = undo();
    // Every chance to go out: it must not while the PATCH runs.
    await drain();
    assert.deepEqual(server.log, ['take -30 -> 220'], 'nothing reached the server behind the PATCH in transit');
    assert.equal(server.open, 1, 'only the PATCH is out; the undo waits for its answer');
    patch.release();
    await undone;
    await until(quiet(server), 'the PATCH and the undo to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120', 'undo +30 -> 150'], 'the undo follows the write it was pressed after');
    assert.equal(butter().quantity, 150);
    assert.match(page.quantityEl.textContent, /^150\b/);
  } finally {
    cleanup();
  }
});

test('#3307: a step pressed while the undo is in transit is rebased onto what the undo restored', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    const back = gate();
    server.hold.undo = back;
    const undone = undo();
    await until(() => server.open === 1, 'the undo to be sent');
    // The row still shows 220: one step down is 120 against that.
    P.adjustQuantity(butter(), -1, page.row);
    assert.equal(P.quantityOf(butter()), 120);
    back.release();
    await undone;
    await until(quiet(server), 'the undo and the step to settle');
    assert.equal(server.quantity, 150, `the 30 g put back count - server saw: ${server.log.join(', ')}`);
    assert.equal(butter().quantity, 150);
    assert.match(page.quantityEl.textContent, /^150\b/);
  } finally {
    cleanup();
  }
});

test('#3307: a take while a step waits for its write subtracts from what the row showed', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // -100 g: the row shows 150, the PATCH waits.
    P.adjustQuantity(butter(), -1, page.row);
    await take(page, '30');
    await until(quiet(server), 'the take and the step to settle');
    assert.equal(server.quantity, 120, `150 shown, 30 taken - server saw: ${server.log.join(', ')}`);
    assert.equal(butter().quantity, 120);
    assert.match(page.quantityEl.textContent, /^120\b/);
  } finally {
    cleanup();
  }
});

test('#3307: a take submitted while the step\'s PATCH is in transit waits for it instead of overtaking it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const patch = gate();
    server.hold.patch = patch;
    // -100 g: the row shows 150, the PATCH goes out and is held on the way.
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    const submitted = on['#pantry-take-form submit']({ preventDefault() {} });
    await drain();
    assert.deepEqual(server.log, [], 'the take does not overtake the PATCH');
    patch.release();
    await submitted;
    await until(quiet(server), 'the PATCH and the take to settle');
    assert.deepEqual(server.log, ['patch 150', 'take -30 -> 120']);
    assert.equal(butter().quantity, 120);
    assert.match(page.quantityEl.textContent, /^120\b/);
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 2. a lost success body is an open outcome
// --------------------------------------------------------

test('#3307: a take whose 200 body never arrived keeps the dialog and its key; the retry is the same take', async () => {
  const page = stage(250);
  /** @type {Array<{ key: string, amount: number }>} */
  const sent = [];
  let booked = 0;
  G.__apiStub = {
    post: async (/** @type {string} */ _path, /** @type {any} */ body, /** @type {any} */ opts) => {
      const key = opts?.headers?.['Idempotency-Key'];
      sent.push({ key, amount: body.amount });
      // The first request is booked, but apiFetch() could not read its body.
      if (sent.length === 1) { booked = body.amount; return null; }
      // The server's idempotency layer answers the same key with the first take.
      return { data: { ...butter(), quantity: 250 - booked }, taken: booked };
    },
  };
  try {
    P.openTakeModal(butter());
    const { panel, fields, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened[0].onSave(panel);
    await on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1, 'the answer of the first take');
    assert.deepEqual(page.closed, [], 'the dialog stays: the take may be booked');
    assert.equal(fields['#pantry-take-submit'].disabled, false, 'and can be sent again');
    assert.equal(page.toasts[0].type, 'danger');
    assert.equal(page.toasts[0].action, undefined, 'no undo for a take nobody confirmed');
    assert.equal(butter().quantity, 250, 'nothing is written into the state from an answer that was not read');

    await on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2, 'the answer of the retry');
    assert.equal(sent.length, 2);
    assert.equal(sent[1].key, sent[0].key, 'the retry carries the same Idempotency-Key, so it is not booked twice');
    assert.deepEqual(page.closed, [{ force: true }], 'the confirmed take closes the dialog');
    assert.equal(butter().quantity, 220);
    assert.match(page.toasts[1].msg, /^pantry\.taken\{/);
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 3. the delayed take dialog belongs to the request that opened it
// --------------------------------------------------------

/**
 * The item dialog of Butter with its "Take an amount" wired; the item dialog's
 * closing animation is held until `closing.release()`. Every dialog that opens
 * takes the slot, as openModal() does (a new context id).
 * @param {ReturnType<typeof stage>} page
 */
function itemDialogClosingSlowly(page) {
  let slot = 1;
  G.__modalContextId = () => `slot-${slot}`;
  G.__openModal = (/** @type {any} */ opts) => { slot += 1; page.opened.push(opts); return takeHandle(page.closed); };
  const closing = gate();
  G.__whenModalClosed = () => closing.promise;
  P.openItemModal('edit', butter());
  const { panel, on } = takePanel();
  page.opened.at(-1).onSave(panel);
  return {
    closing,
    clickTake: () => on['#pantry-take click'](),
    /** The page leaves: the router ends every modal context (leaveModalRoute). */
    navigateAway: () => { slot += 1; },
  };
}

test('#3307: another item opened during the closing animation wins; the old take dialog never opens', async () => {
  const page = stage(250);
  P.state.items.push({ ...butter(), id: 8, product_id: 71, name: 'Milch', unit: 'l', quantity: 2 });
  try {
    const flow = itemDialogClosingSlowly(page);
    await flow.clickTake();
    P.openItemModal('edit', P.state.items[1]);
    const milk = page.opened.at(-1);
    flow.closing.release();
    await drain();
    assert.equal(page.opened.at(-1), milk, 'the newer dialog stays on top');
    assert.equal(page.opened.filter((/** @type {any} */ o) => /pantry\.takeTitle/.test(o.title)).length, 0, 'no take dialog for Butter');
  } finally {
    cleanup();
  }
});

test('#3307: leaving the page during the closing animation drops the take dialog; staying opens it', async () => {
  const page = stage(250);
  try {
    const left = itemDialogClosingSlowly(page);
    await left.clickTake();
    left.navigateAway();
    left.closing.release();
    await drain();
    assert.equal(page.opened.filter((/** @type {any} */ o) => /pantry\.takeTitle/.test(o.title)).length, 0, 'nothing opens over the next page');

    // The control: nothing happens in between, and the take dialog opens.
    page.opened.length = 0;
    const stayed = itemDialogClosingSlowly(page);
    await stayed.clickTake();
    stayed.closing.release();
    await until(() => page.opened.some((/** @type {any} */ o) => /pantry\.takeTitle/.test(o.title)), 'the take dialog');
  } finally {
    cleanup();
  }
});
