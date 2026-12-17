/**
 * Tests: taking an amount from a pantry batch, its undo and the stepper beside it (#3307)
 * Modul: /public/pages/pantry/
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
import { test, mock } from 'node:test';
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

/** @type {Record<string, Function[]>} the window listeners the page bound, by event */
const windowListeners = {};
G.window = {
  matchMedia: () => ({ matches: false }),
  /** @param {string} type @param {Function} fn */
  addEventListener(type, fn) { (windowListeners[type] ??= []).push(fn); },
  yuvomi: {},
};
G.location = { pathname: '/pantry' };

/** localStorage of the page, a plain map (the outbox parks steps there, #3339/3). */
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    /** @param {string} k */
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    /** @param {string} k @param {string} v */
    setItem: (k, v) => { storage.set(k, String(v)); },
    /** @param {string} k */
    removeItem: (k) => { storage.delete(k); },
  },
});
const OUTBOX = 'yuvomi:pantry:outbox';
/** @returns {any[]} */
const parked = () => JSON.parse(storage.get(OUTBOX) ?? '[]');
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
const P = /** @type {any} */ ((await import('../public/pages/pantry/index.ts')).__test);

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
 * undo adds, a PATCH sets - as server/routes/pantry.js does - and a take with
 * a key it has seen answers with the first answer, as the idempotency layer
 * does. Per kind of request (`take`, `undo`, `patch`):
 *   - `hold[op]` keeps the next one in transit: it reaches the server only
 *     when released, so a later request can overtake it;
 *   - `holdAnswer[op]` books the next one at once and holds its ANSWER;
 *   - `lose[op]` books the next one, and its 200 body never arrives
 *     (apiFetch() returns null).
 * `hold.get` holds the next GET /pantry the same way; `offline` makes every
 * GET fail like a lost connection (status 0).
 * @param {number} quantity
 */
function stubServer(quantity) {
  const server = {
    quantity,
    /** @type {string[]} what reached the server, in order */
    log: /** @type {string[]} */ ([]),
    /** @type {Record<string, { promise: Promise<void>, release: () => void } | undefined>} */
    hold: {},
    /** @type {Record<string, { promise: Promise<void>, release: () => void } | undefined>} */
    holdAnswer: {},
    /** @type {Record<string, boolean>} */
    lose: {},
    /** @type {number} requests sent and not yet answered */
    open: 0,
    /** @type {string[]} the GETs that were answered */
    reads: /** @type {string[]} */ ([]),
    /** @type {string[]} the Idempotency-Key of every take, in order */
    keys: /** @type {string[]} */ ([]),
    offline: false,
    /** @type {Record<string, number>} the next request of that kind is refused with this status, nothing booked */
    refuse: /** @type {Record<string, number>} */ ({}),
  };
  /** @type {Map<string, any>} */
  const seenKeys = new Map();
  const row = () => ({ ...P.state.items.find((/** @type {any} */ i) => i.id === BUTTER_ID), quantity: server.quantity });
  /** @param {string} op */
  const transit = async (op) => {
    const held = server.hold[op];
    server.hold[op] = undefined;
    if (held) await held.promise;
  };
  /** @param {string} op @param {any} answer */
  const answerOf = async (op, answer) => {
    const held = server.holdAnswer[op];
    server.holdAnswer[op] = undefined;
    if (held) await held.promise;
    if (server.lose[op]) { server.lose[op] = false; return null; }
    return answer;
  };
  G.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {any} */ body, /** @type {any} */ opts) => {
      server.open += 1;
      try {
        if (path.endsWith('/take/undo')) {
          await transit('undo');
          server.quantity += body.amount;
          server.log.push(`undo +${body.amount} -> ${server.quantity}`);
          return await answerOf('undo', { data: row() });
        }
        await transit('take');
        if (server.refuse.take) {
          const status = server.refuse.take;
          delete server.refuse.take;
          throw Object.assign(new Error('refused'), { status, data: {} });
        }
        const key = opts?.headers?.['Idempotency-Key'];
        server.keys.push(key);
        if (key && seenKeys.has(key)) {
          server.log.push('take replayed');
          return await answerOf('take', seenKeys.get(key));
        }
        const taken = Math.min(server.quantity, body.amount);
        server.quantity -= taken;
        server.log.push(`take -${taken} -> ${server.quantity}`);
        const answer = { data: row(), taken };
        if (key) seenKeys.set(key, answer);
        return await answerOf('take', answer);
      } finally {
        server.open -= 1;
      }
    },
    get: async (/** @type {string} */ path) => {
      if (server.offline) throw Object.assign(new Error('offline'), { status: 0 });
      server.reads.push(path);
      // What the server holds when the request arrives; a held GET answers that later.
      const answer = { data: [row()], products: P.state.products, locations: [], categories: [] };
      await transit('get');
      return answer;
    },
    patch: async (/** @type {string} */ _path, /** @type {any} */ body, /** @type {any} */ opts) => {
      server.open += 1;
      try {
        await transit('patch');
        server.quantity = body.quantity;
        server.log.push(`patch ${body.quantity}${opts?.keepalive ? ' keepalive' : ''}`);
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
    isConnected: true,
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
  for (const intent of P.intents.values()) clearTimeout(intent.timer);
  P.intents.clear();
  P.resetLoadOrderForTest();
  P.state.items = [];
  P.state.products = [];
  P.setContainerForTest(null);
  P.setQuantityDebounceMsForTest(null);
  G.window.yuvomi = {};
  storage.clear();
  P.setUserForTest(null);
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
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150'],
      'the step waits for the undo pressed before it, and is moved by the 30 g it put back');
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
    // The listener starts submitTake() and returns nothing to wait for.
    on['#pantry-take-form submit']({ preventDefault() {} });
    await drain();
    assert.deepEqual(server.log, [], 'the take does not overtake the PATCH');
    patch.release();
    await until(quiet(server), 'the PATCH and the take to settle');
    assert.deepEqual(server.log, ['patch 150', 'take -30 -> 120']);
    assert.equal(butter().quantity, 120);
    assert.match(page.quantityEl.textContent, /^120\b/);
  } finally {
    cleanup();
  }
});

test('#3307: a reload that lands between the booked take and its answer does not swallow the shift of a waiting step', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // -100 g: the row shows 150, the PATCH waits.
    P.adjustQuantity(butter(), -1, page.row);
    const answer = gate();
    server.holdAnswer.take = answer;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 1, 'the take to be booked');
    // A reload outside the queue (another item saved, the location manager)
    // answers now, and its rows already hold the 220 the take left.
    await P.loadPantry();
    assert.equal(butter().quantity, 220);
    answer.release();
    await until(quiet(server), 'the take and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120'], 'the step moves by the 30 g the take reports, not by a difference to the state');
    assert.equal(butter().quantity, 120);
    assert.match(page.quantityEl.textContent, /^120\b/);
  } finally {
    cleanup();
  }
});

test('#3307: an undo whose answer never arrived drops the waiting step instead of letting it write over the undo, and reloads', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // -100 g on 220: the row shows 120, the PATCH waits.
    P.adjustQuantity(butter(), -1, page.row);
    server.lose.undo = true;
    const before = page.toasts.length;
    await undo();
    await until(() => quiet(server)() && butter().quantity === 250, 'the reload after the open undo');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250'],
      'no PATCH counted from before the undo: it would erase what may have been put back');
    assert.deepEqual(server.reads, ['/pantry'], 'the stock is unknown, so the list asks the server');
    assert.equal(page.toasts.length, before + 1);
    assert.equal(page.toasts.at(-1).type, 'danger', 'and the user hears that it is open');
  } finally {
    cleanup();
  }
});

test('#3307: a take whose answer never arrived drops the waiting step; the retry with the same key is the same take', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // -100 g: the row shows 150, the PATCH waits.
    P.adjustQuantity(butter(), -1, page.row);
    server.lose.take = true;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && quiet(server)(), 'the open take to settle');
    assert.deepEqual(server.log, ['take -30 -> 220'], 'the step counted before the open take does not write over it');
    assert.deepEqual(page.closed, [], 'the dialog stays');
    assert.equal(page.toasts[0].type, 'danger');

    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && quiet(server)(), 'the retry to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'take replayed'], 'booked once');
    assert.equal(server.quantity, 220);
    assert.equal(butter().quantity, 220, 'the state says what the server holds');
    assert.deepEqual(page.closed, [{ force: true }]);
  } finally {
    cleanup();
  }
});

test('#3307: pagehide while an undo is in transit sends the waiting step once, behind the undo and moved by it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    const back = gate();
    server.hold.undo = back;
    undo();
    await until(() => server.open === 1, 'the undo to be sent');
    // One step down on the 220 shown: 120, and the debounce runs out behind
    // the undo: with a debounce of 0 its timer is the first in line, so one
    // macrotask turn later it has fired and its write waits in the queue.
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    // The page goes into the background: the flush must not overtake the undo,
    // and the write already queued must not go out a second time.
    P.intents.get(BUTTER_ID).flush();
    await drain();
    assert.deepEqual(server.log, ['take -30 -> 220'], 'nothing overtakes the undo in transit');
    back.release();
    await until(quiet(server), 'the undo and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150 keepalive'],
      'one PATCH, after the undo, with the 30 g put back, and with keepalive since the page may be gone');
    assert.equal(butter().quantity, 150);
  } finally {
    cleanup();
  }
});

test('#3307: after an open take the list reads the server, and a replayed receipt does not overwrite a step confirmed since', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    server.lose.take = true;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && quiet(server)() && butter().quantity === 220, 'the reload after the open take');
    assert.deepEqual(server.reads, ['/pantry'], 'the stock is unknown, so the list asks the server: the take was booked');
    // A step from what the server holds: 220 - 100 = 120, confirmed.
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.equal(server.quantity, 120);
    // The retry with the same key: the server answers with the first receipt, 220 from before the step.
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && quiet(server)() && server.reads.length === 2, 'the retry and its reload');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120', 'take replayed']);
    assert.equal(butter().quantity, 120, 'the receipt of a retry may be a replay from before the step; the list says what the server holds');
    assert.deepEqual(page.closed, [{ force: true }]);
    assert.match(page.toasts[1].msg, /^pantry\.taken\{/, 'the receipt still says what was taken, and its undo puts that back');
  } finally {
    cleanup();
  }
});

test('#3339/1: pagehide while the step\'s own PATCH is on its way sends the same value once more, with keepalive', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const patch = gate();
    server.hold.patch = patch;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    // The page goes: the PATCH on its way has no keepalive and dies with the
    // document. The same absolute value again, with keepalive, is safe -
    // nothing waits behind the step.
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.log.includes('patch 150 keepalive'), 'the keepalive resend to land');
    // A second pagehide (or the queued send of the timer) sends nothing a third time.
    P.intents.get(BUTTER_ID)?.flush();
    patch.release();
    await until(quiet(server), 'both PATCHes to settle');
    await drain();
    assert.deepEqual(server.log.sort(), ['patch 150', 'patch 150 keepalive'], 'the step once, and once more with keepalive');
    assert.equal(butter().quantity, 150);
  } finally {
    cleanup();
  }
});

test('#3339/1: a write queued while the keepalive resend is on its way waits for it as well', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const first = gate();
    server.hold.patch = first;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    const resend = gate();
    // The resend is the next PATCH to reach the stub: it is held as well.
    server.hold.patch = resend;
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.open === 2, 'the keepalive resend to be sent');
    first.release();
    await until(() => server.log.length === 1, 'the first PATCH to land');
    // The page stays after all (back from the background): a take now must
    // not overtake the resend still on its way, or the resend writes 150 over it.
    const took = take(page, '30');
    await drain();
    assert.deepEqual(server.log, ['patch 150'], 'the take waits for the resend');
    resend.release();
    await took;
    await until(quiet(server), 'everything to settle');
    assert.deepEqual(server.log, ['patch 150', 'patch 150 keepalive', 'take -30 -> 120']);
    assert.equal(butter().quantity, 120);
  } finally {
    cleanup();
  }
});

test('#3339/1: pagehide while the step\'s PATCH runs and a take waits behind it resends nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const patch = gate();
    server.hold.patch = patch;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    const took = take(page, '30');
    await drain();
    // A resend now could land after the take and write 150 over its 120.
    P.intents.get(BUTTER_ID)?.flush();
    await drain();
    assert.equal(server.open, 1, 'no resend while a write waits behind the step');
    patch.release();
    await took;
    await until(quiet(server), 'everything to settle');
    assert.deepEqual(server.log, ['patch 150', 'take -30 -> 120']);
  } finally {
    cleanup();
  }
});

test('#3307: a step tapped while the stock is unknown after an open undo counts from what the server holds', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // The undo is booked (250), its answer is lost, and the reload it starts is slow.
    server.lose.undo = true;
    const slowRead = gate();
    server.hold.get = slowRead;
    await undo();
    await until(() => server.reads.length === 1, 'the reload to be sent');
    // The row still shows 220: one step down is 120 against that.
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150'],
      'the step reads the stock before it writes, and moves by what it finds: 250 - 100');
    assert.equal(butter().quantity, 150);
    assert.match(page.quantityEl.textContent, /^150\b/);
    slowRead.release();
    await drain();
    assert.equal(butter().quantity, 150, 'the slow reload from before the step does not turn it back');
  } finally {
    cleanup();
  }
});

test('#3307: a reload that lands before the step is sent moves it at once, and the step then needs no read of its own', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    const slowRead = gate();
    server.hold.get = slowRead;
    await undo();
    await until(() => server.reads.length === 1, 'the reload to be sent');
    // A debounce that does not run out by itself: the flush sends the step below.
    P.setQuantityDebounceMsForTest(60_000);
    P.adjustQuantity(butter(), -1, page.row);
    assert.match(page.quantityEl.textContent, /^120\b/, 'counted from the 220 shown');
    slowRead.release();
    await until(() => butter().quantity === 250, 'the reload to land');
    assert.equal(P.quantityOf(butter()), 150, 'the waiting step moves by what the reload found');
    assert.match(page.quantityEl.textContent, /^150\b/, 'and the row says so before anything is sent');
    P.intents.get(BUTTER_ID).flush();
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.reads, ['/pantry'], 'the stock is known again: no second read');
    assert.equal(server.log.at(-1), 'patch 150 keepalive');
  } finally {
    cleanup();
  }
});

test('#3307: a take on a batch whose stock is unknown settles it from its answer, and a waiting step counts from there', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.hold.get = gate();
    await undo();
    await until(() => server.reads.length === 1, 'the reload to be sent');
    // 220 shown, one step down: 120, waiting. Then 30 taken from the 120 shown.
    P.setQuantityDebounceMsForTest(60_000);
    P.adjustQuantity(butter(), -1, page.row);
    await take(page, '30');
    assert.equal(butter().quantity, 220, 'the answer of the take: 250 put back, 30 taken');
    assert.equal(P.quantityOf(butter()), 120, 'the step moves by the distance between that and the 220 it was counted from: none');
    P.intents.get(BUTTER_ID).flush();
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'take -30 -> 220', 'patch 120 keepalive'],
      '250 - 100 - 30, and no read of its own: the answer settled the stock');
  } finally {
    cleanup();
  }
});

test('#3307: a step replaced while it reads the unknown stock sends nothing; the newer step writes once', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // The first step's write reads the stock first, and that read is slow.
    const slowRead = gate();
    server.hold.get = slowRead;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.reads.length === 1, 'the first step to read the stock');
    // A second step replaces the first while it reads: 220 - 200 = 20 shown.
    P.setQuantityDebounceMsForTest(60_000);
    P.adjustQuantity(butter(), -1, page.row);
    slowRead.release();
    await drain();
    P.intents.get(BUTTER_ID).flush();
    await until(quiet(server), 'the steps to settle');
    assert.deepEqual(server.log.filter((l) => l.startsWith('patch')), ['patch 50 keepalive'],
      'one PATCH, of the newer step, moved by the 30 g put back: 250 - 200');
  } finally {
    cleanup();
  }
});

test('#3307: a take refused by the rate limit (429) books nothing and keeps the waiting step', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.adjustQuantity(butter(), -1, page.row);
    server.refuse.take = 429;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && quiet(server)(), 'the refusal and the step to settle');
    assert.deepEqual(server.log, ['patch 150'], 'the step still writes: the limit answered before the route');
    assert.deepEqual(server.reads, [], 'the stock is known, nothing to read');
  } finally {
    cleanup();
  }
});

test('#3307: offline after an open undo, a step does not write a stock nobody confirmed', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    const before = page.toasts.length;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => quiet(server)() && page.toasts.length > before, 'the step to give up');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250'], 'no PATCH from a stock that could not be read');
    assert.equal(page.toasts.at(-1).type, 'danger', 'the user hears it');
    assert.equal(P.intents.size, 0, 'the step falls like a failed write');
    // Online again: the next step reads first, then writes.
    server.offline = false;
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the next step to settle');
    assert.deepEqual(server.log.at(-1), 'patch 150');
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 2. a lost success body is an open outcome
// --------------------------------------------------------

test('#3307: a take whose 200 body never arrived keeps the dialog and its key; the retry is the same take', async () => {
  const page = stage(250);
  const server = stubServer(250);
  // The first take is booked, but apiFetch() could not read its body.
  server.lose.take = true;
  try {
    P.openTakeModal(butter());
    const { panel, fields, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened[0].onSave(panel);
    await on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && quiet(server)() && server.reads.length === 1, 'the open take and the reload');
    assert.deepEqual(page.closed, [], 'the dialog stays: the take may be booked');
    assert.equal(fields['#pantry-take-submit'].disabled, false, 'and can be sent again');
    assert.equal(page.toasts[0].type, 'danger');
    assert.equal(page.toasts[0].action, undefined, 'no undo for a take nobody confirmed');
    await until(() => butter().quantity === 220, 'the stock the server holds');

    await on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && quiet(server)(), 'the answer of the retry');
    assert.equal(server.keys.length, 2);
    assert.equal(server.keys[1], server.keys[0], 'the retry carries the same Idempotency-Key, so it is not booked twice');
    assert.deepEqual(server.log, ['take -30 -> 220', 'take replayed']);
    assert.deepEqual(page.closed, [{ force: true }], 'the confirmed take closes the dialog');
    await until(() => server.reads.length === 2 && butter().quantity === 220, 'the list read again after the retry');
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

// --------------------------------------------------------
// 4. the edge cases of #3339, on the write queue (write-queue.ts)
// --------------------------------------------------------

/**
 * Gives the staged page its filter bar, which `renderFilters` paints as HTML.
 * @param {ReturnType<typeof stage>} page
 */
function withFilterBar(page) {
  const bar = makeNode();
  bar.contains = () => false;
  bar.replaceChildren = () => { bar.html = ''; };
  const live = makeNode();
  P.setContainerForTest({
    /** @param {string} sel */
    querySelector: (sel) => {
      if (sel === '#pantry-filters') return bar;
      if (sel === '#pantry-live') return live;
      if (sel === `.pantry-row[data-id="${BUTTER_ID}"]`) return page.row;
      return null;
    },
    querySelectorAll: () => [],
    isConnected: true,
  });
  return bar;
}

test('#3339/5: a step that falls after an open undo takes its chip with it, also when the list cannot be read', async () => {
  const page = stage(250);
  const server = stubServer(250);
  const bar = withFilterBar(page);
  // Low below 200 g: the step down to 120 makes the butter low.
  P.state.products[0].min_quantity = 200;
  try {
    const undo = await take(page, '30');
    P.adjustQuantity(butter(), -1, page.row);
    assert.match(bar.html, /data-filter="low"/, 'the step shows 120 g: the butter is low');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    assert.equal(P.intents.size, 0, 'the step fell');
    assert.doesNotMatch(bar.html, /data-filter="low"/,
      'the row is back on 220 g, and the chip "low" does not count a step that is gone');
  } finally {
    cleanup();
  }
});

const WQ = /** @type {any} */ (await import('../public/pages/pantry/write-queue.ts'));

test('#3339/2: a step whose PATCH never answers gives up after the timeout, the list asks the server, and the batch writes again', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(20);
  try {
    // Held and never released: a request that never settles.
    server.hold.patch = gate();
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => page.toasts.length === 1, 'the step to give up');
    assert.equal(page.toasts[0].type, 'danger');
    assert.equal(page.toasts[0].msg, 'common.errorTimeout', 'the user hears that it took too long, not that they are offline');
    assert.equal(P.intents.size, 0, 'the step falls');
    await until(() => server.reads.length === 1, 'the list to be read');
    // Written or not, nobody knows: the next step of the batch is not held behind the hanging one.
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 1, 'the next step to be written');
    assert.deepEqual(server.log, ['patch 150']);
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/2: an undo that never answers gives up after the timeout like an open outcome: the waiting step falls, the list reads', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    WQ.setWriteTimeoutMsForTest(20);
    server.hold.undo = gate();
    P.adjustQuantity(butter(), -1, page.row);
    const before = page.toasts.length;
    await undo();
    await until(() => server.reads.length === 1, 'the list to be read');
    assert.equal(P.intents.size, 0, 'the step counted from before the undo falls');
    assert.deepEqual(server.log, ['take -30 -> 220'], 'no PATCH counted from a stock nobody knows');
    assert.equal(page.toasts.length, before + 1, 'one toast, from the undo');
    assert.equal(page.toasts.at(-1).msg, 'common.errorTimeout');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/2: a take that never answers keeps its dialog like any open outcome, and the retry is not held behind it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(20);
  try {
    server.hold.take = gate();
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1, 'the take to give up');
    assert.equal(page.toasts[0].msg, 'common.errorTimeout');
    assert.deepEqual(page.closed, [], 'the dialog stays');
    await until(() => server.reads.length === 1, 'the list to be read');
    // The retry goes out at once, not behind the hanging try.
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2, 'the retry to be answered');
    assert.deepEqual(server.log, ['take -30 -> 220']);
    assert.deepEqual(page.closed, [{ force: true }]);
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/4: back online after an open undo, the list reads the batch nobody knew, and the next step needs no read of its own', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    assert.deepEqual(server.reads, [], 'offline: the reload after the open undo found nothing');
    assert.equal(butter().quantity, 220, 'the row still shows the stock before the undo');
    server.offline = false;
    for (const fn of windowListeners.online ?? []) fn();
    await until(() => server.reads.length === 1 && butter().quantity === 250, 'the read when the connection is back');
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.reads, ['/pantry'], 'the batch is known again: the step writes without reading first');
    assert.equal(server.log.at(-1), 'patch 150');
  } finally {
    cleanup();
  }
});

test('#3339/4: back online with every batch known, the list reads nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    await take(page, '30');
    for (const fn of windowListeners.online ?? []) fn();
    await drain();
    assert.deepEqual(server.reads, []);
  } finally {
    cleanup();
  }
});

test('#3339/4: back online after the page was left, the list reads nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // Another page took the view: the pantry's container is detached, but still set.
    P.setContainerForTest({ querySelector: () => null, querySelectorAll: () => [], isConnected: false });
    for (const fn of windowListeners.online ?? []) fn();
    await drain();
    assert.deepEqual(server.reads, [], 'no read for a page nobody sees');
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 5. the later edge cases of #3339 (7-12)
// --------------------------------------------------------

test('#3339/12: the retry after a 429 is no possible replay: the waiting step keeps its place and the list reads nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    server.refuse.take = 429;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1, 'the refusal');
    // A step down while the dialog is still open, waiting for its debounce.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && quiet(server)(), 'the retry and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120'],
      'the rate limit answered before the route: the retry is the first take, and the step moves by it');
    assert.deepEqual(server.reads, [], 'nothing was open, nothing to read');
  } finally {
    cleanup();
  }
});

test('#3339/7+11: a reload that started before the batch became unknown again does not settle it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.openTakeModal(butter());
    const { panel, on, fields } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    // Take A: booked (250 -> 220), its answer lost. The reload R1 it starts is held.
    const r1 = gate();
    server.hold.get = r1;
    server.lose.take = true;
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && server.reads.length === 1, 'take A to stay open and R1 to start');
    // Take B, another amount and so another take: booked (220 -> 180), its answer lost too. R2 is held.
    const r2 = gate();
    server.hold.get = r2;
    server.lose.take = true;
    fields['#pantry-take-amount'].value = '40';
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && server.reads.length === 2, 'take B to stay open and R2 to start');
    // R1 lands first, with 220: older than take B, it must not settle the batch.
    r1.release();
    await until(() => butter().quantity === 220, 'R1 to land');
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'take -40 -> 180', 'patch 80'],
      'the step reads before it writes and keeps take B: 220 - 100 shown, moved by the 40 taken since');
  } finally {
    cleanup();
  }
});

test('#3339/7: a reload that holds a take still waiting for its answer does not count the take twice', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // The undo is booked (220 -> 250), its answer lost, and the reload fails offline: the batch is unknown.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // A step down on the 220 shown, waiting for its debounce: 120.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    // Take B: booked at once (250 -> 220), its answer held.
    const answer = gate();
    server.holdAnswer.take = answer;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 3, 'take B to be booked');
    // Back online: the reload reads 220, take B included, and lands before take B's answer.
    for (const fn of windowListeners.online ?? []) fn();
    await until(() => server.reads.length === 1, 'the reload to be read');
    await drain();
    answer.release();
    await until(() => quiet(server)() && server.log.length === 4, 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'take -30 -> 220', 'patch 120'],
      '220 after take B, one step of 100 down: the take counts once');
  } finally {
    cleanup();
  }
});

test('#3339/10: a step tapped after a reload that already holds the take is not moved by the take again', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // Take 30: booked at once (250 -> 220), its answer held.
    const answer = gate();
    server.holdAnswer.take = answer;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 1, 'the take to be booked');
    // A reload from outside the queue (a save, the location manager) lands first: 220, the take included.
    await P.loadPantry();
    assert.equal(butter().quantity, 220);
    // One step down from the 220 shown: 120.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    answer.release();
    await until(() => quiet(server)() && server.log.length === 2, 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120'], 'the take counts once (Codex on #3335: PATCH 90)');
  } finally {
    cleanup();
  }
});

test('#3339/8: a second tap after a load that did not settle the unknown batch keeps the base of the first', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // The undo is booked (220 -> 250), its answer lost, and the reload fails offline: unknown, the row shows 220.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    assert.equal(P.quantityOf(butter()), 120);
    // A load from outside (a save) lands and does not settle: the state says 250, the row 120.
    await P.loadPantry();
    // A second step down: 20 shown, two steps of 100 from the 220 the first one counted from.
    P.adjustQuantity(butter(), -1, page.row);
    assert.equal(P.quantityOf(butter()), 20);
    await until(() => quiet(server)() && server.log.length === 3, 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 50'],
      'the step reads 250 and writes two steps below it, not 20');
  } finally {
    cleanup();
  }
});


// --------------------------------------------------------
// 6. the step the page could not send before it ended (#3339/3)
// --------------------------------------------------------

/**
 * Butter after a take of 30 (220), its undo of 30 held in transit, and one step
 * of 100 down whose write waits behind the undo; then the page goes (pagehide).
 * @returns {Promise<{ page: ReturnType<typeof stage>, server: ReturnType<typeof stubServer>, back: { release: () => void } }>}
 */
async function parkBehindUndo() {
  const page = stage(250);
  const server = stubServer(250);
  P.setUserForTest(4);
  const undo = await take(page, '30');
  const back = gate();
  server.hold.undo = back;
  undo();
  await until(() => server.open === 1, 'the undo to be sent');
  P.setQuantityDebounceMsForTest(0);
  P.adjustQuantity(butter(), -1, page.row);
  await drain();
  P.intents.get(BUTTER_ID).flush();
  return { page, server, back };
}

test('#3339/3: pagehide with an undo in front of the step parks it, with ids and amounts only', async () => {
  try {
    const { server } = await parkBehindUndo();
    const list = parked();
    assert.equal(list.length, 1, 'one step parked');
    const { at, ...entry } = list[0];
    assert.equal(typeof at, 'number');
    assert.deepEqual(entry, { batch: BUTTER_ID, base: 220, net: -100, booking: { kind: 'undo', amount: 30 }, user: 4 });
    assert.deepEqual(server.log, ['take -30 -> 220'], 'nothing overtakes the undo');
  } finally {
    cleanup();
  }
});

test('#3339/3: the page lives on (back from the background): the step goes out as before and the parked one is void', async () => {
  try {
    const { server, back } = await parkBehindUndo();
    back.release();
    await until(quiet(server), 'the undo and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150 keepalive']);
    assert.deepEqual(parked(), [], 'the step went out alive: nothing left for the next load');
  } finally {
    cleanup();
  }
});

/**
 * The next load of the page after a pagehide that ended it: the parked entry
 * as the last page left it, the server at `quantity`, the list loaded.
 * @param {number} quantity
 * @param {Record<string, unknown>} [over]
 */
async function nextLoad(quantity, over = {}) {
  const page = stage(220);
  const server = stubServer(quantity);
  P.setUserForTest(4);
  storage.set(OUTBOX, JSON.stringify([{ batch: BUTTER_ID, base: 220, net: -100, booking: { kind: 'undo', amount: 30 }, at: 1_000_000, user: 4, ...over }]));
  await P.loadPantry();
  return { page, server };
}

test('#3339/3: next load, the undo landed and nothing else moved the batch: the step goes out on top of it', async () => {
  try {
    const { page, server } = await nextLoad(250);
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.log.length === 1 && quiet(server)(), 'the parked step to be written');
    assert.deepEqual(server.log, ['patch 150'], '250 after the undo, one step of 100 down');
    assert.equal(butter().quantity, 150);
    assert.deepEqual(parked(), []);
    assert.deepEqual(page.toasts, [], 'it went as meant: nothing to say');
  } finally {
    cleanup();
  }
});

test('#3339/3: next load, the undo never landed: nothing is written, and the user hears it', async () => {
  try {
    const { page, server } = await nextLoad(220);
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, [], 'a step counted from before the undo is not written over a stock without it');
    assert.deepEqual(parked(), []);
    assert.equal(page.toasts.length, 1);
    assert.equal(page.toasts[0].msg, 'pantry.parkedStepDropped{"name":"Butter"}');
    assert.equal(page.toasts[0].type, 'warning');
  } finally {
    cleanup();
  }
});

test('#3339/3: next load, another device changed the batch: nothing is written, and the user hears it', async () => {
  try {
    const { page, server } = await nextLoad(260);
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, []);
    assert.equal(page.toasts.length, 1);
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3339/3: next load, a step parked by another user or more than a day ago is dropped without a word', async () => {
  try {
    for (const [over, now] of /** @type {const} */ ([[{ user: 5 }, 1_000_000 + 60_000], [{}, 1_000_000 + 24 * 60 * 60 * 1000 + 1]])) {
      const { page, server } = await nextLoad(250, over);
      P.replayParkedSteps(now);
      await drain();
      assert.deepEqual(server.log, [], JSON.stringify(over));
      assert.deepEqual(page.toasts, []);
      assert.deepEqual(parked(), [], 'and it is gone');
      cleanup();
    }
  } finally {
    cleanup();
  }
});

test('#3339/3: several writes in front of the step, or a stock unknown: a notice is parked, and the next load says so without writing', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    const undo = await take(page, '30');
    // The undo is booked, its answer lost, and the reload fails offline: the batch is unknown.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // Take B held in transit, a step behind it, and the page goes.
    const answer = gate();
    server.holdAnswer.take = answer;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 3, 'take B to be booked');
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    P.intents.get(BUTTER_ID).flush();
    const list = parked();
    assert.equal(list.length, 1, 'the step is not lost without a word');
    const { at, ...entry } = list[0];
    assert.equal(typeof at, 'number');
    assert.deepEqual(entry, { batch: BUTTER_ID, notice: true, user: 4 }, 'no amounts: it is never written');
    // The page lives on after all: take B and the step settle, and the notice is void.
    answer.release();
    await until(quiet(server), 'take B and the step to settle');
    assert.deepEqual(parked(), []);
    cleanup();

    const next = await nextLoad(250, { notice: true, base: undefined, net: undefined, booking: undefined });
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(next.server.log, [], 'a notice writes nothing, even where the stock would fit');
    assert.equal(next.page.toasts.length, 1);
    assert.equal(next.page.toasts[0].msg, 'pantry.parkedStepDropped{"name":"Butter"}');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3339/3: render() takes the signed-in user from the router: a step parked by another user is never written', async () => {
  const { MiniElement, installMiniDom } = await import('./mini-dom.js');
  const pantry = await import('../public/pages/pantry/index.ts');
  /** @param {number} userId */
  const openAs = async (userId) => {
    stage(220);
    const server = stubServer(250);
    storage.set(OUTBOX, JSON.stringify([{ batch: BUTTER_ID, base: 220, net: -100, booking: { kind: 'undo', amount: 30 }, at: 1_000_000, user: 4 }]));
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 + 60_000 });
    const restore = installMiniDom();
    const prevWindow = G.window;
    G.window = /** @type {any} */ ({
      ...prevWindow, lucide: undefined, location: { search: '', pathname: '/pantry' },
      yuvomi: { ...prevWindow.yuvomi, isModuleDisabled: () => false }, matchMedia: () => ({ matches: false }),
      addEventListener() {}, removeEventListener() {},
    });
    try {
      await pantry.render(/** @type {any} */ (new MiniElement('main')), /** @type {any} */ ({ user: { id: userId } }));
      await until(quiet(server), 'the page to settle');
      await drain();
      return server.log;
    } finally {
      mock.timers.reset();
      G.window = prevWindow;
      restore();
      cleanup();
    }
  };
  assert.deepEqual(await openAs(5), [], 'another user on this device does not write the step of user 4');
  assert.deepEqual(await openAs(4), ['patch 150'], 'the user who parked it gets it decided');
});
