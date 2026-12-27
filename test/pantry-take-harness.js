/**
 * Harness of the pantry take suites (test-pantry-take.js, test-pantry-parked.js):
 * the stub globals the page reads, the real page code behind its test door, a
 * stub server with a quantity of its own, and the helpers that drive a take,
 * its undo and the stepper beside it. Import it before anything of the page:
 * it sets the globals the page modules read when they load.
 */
import assert from 'node:assert/strict';
import { litDocument } from './lit-markup.js';
import { MAX_PANTRY_QUANTITY } from '../public/shared/pantry-units.ts';

/** The stubs read globals; untyped on purpose, like the API answers they stand for. */
export const G = /** @type {any} */ (globalThis);

G.HTMLElement = class HTMLElement {};
G.customElements = { define() {}, get() { return undefined; } };

/** A generic node: enough for the row the page refreshes in place. */
export function makeNode() {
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
export const windowListeners = {};
G.window = {
  matchMedia: () => ({ matches: false }),
  /** @param {string} type @param {Function} fn */
  addEventListener(type, fn) { (windowListeners[type] ??= []).push(fn); },
  yuvomi: {},
};
G.location = { pathname: '/pantry' };

/** localStorage of the page, a plain map (the outbox parks steps there, #3339/3). */
export const storage = new Map();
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
export const OUTBOX = 'yuvomi:pantry:outbox';
/** @returns {any[]} */
export const parked = () => JSON.parse(storage.get(OUTBOX) ?? '[]');
/** @type {Record<string, Function[]>} the document listeners the page bound, by event */
export const documentListeners = {};
G.document = {
  // The page draws with lit-html (utils/lit-draw.ts): its nodes come from lit's document.
  createElement: (/** @type {string} */ tag) => litDocument.createElement(tag),
  createDocumentFragment: () => litDocument.createDocumentFragment(),
  importNode: (/** @type {any} */ node, /** @type {boolean} */ deep) => litDocument.importNode(node, deep),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  /** @param {string} type @param {Function} fn */
  addEventListener(type, fn) { (documentListeners[type] ??= []).push(fn); },
  documentElement: { lang: 'de' },
  activeElement: null,
};

/** The page's test handle, untyped: its state holds plain API rows. */
export const P = /** @type {any} */ ((await import('../public/pages/pantry/index.ts')).__test);

export const BUTTER_ID = 7;

/**
 * Waits until `ready()` holds, one timer turn at a time, so a debounced write
 * and every answer queued behind it can run. Fails after a bounded number of
 * turns instead of hanging.
 * @param {() => boolean} ready
 * @param {string} what
 */
export async function until(ready, what) {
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
export const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Every gate a case opened: cleanup() releases them, so a failed case cannot block the batch's write queue for the next. */
/** @type {Array<() => void>} */
const openGates = [];

/** @returns {{ promise: Promise<void>, release: () => void }} */
export function gate() {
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
 * does; asked `withReplay`, it says so as api.js does. Per kind of request (`take`, `undo`, `patch`):
 *   - `hold[op]` keeps the next one in transit: it reaches the server only
 *     when released, so a later request can overtake it;
 *   - `holdAnswer[op]` books the next one at once and holds its ANSWER;
 *   - `lose[op]` books the next one, and its 200 body never arrives
 *     (apiFetch() returns null);
 *   - `cut.patch` books the next PATCH, and the connection breaks before its
 *     answer (status 0, as api.js reports it).
 * `hold.get` holds the next GET /pantry the same way; `offline` makes every
 * GET fail like a lost connection (status 0).
 * @param {number} quantity
 */
export function stubServer(quantity, version = 1) {
  const server = {
    quantity,
    version,
    /** When true, omits `version` on responses and skips `expected_version` checks (legacy server). */
    unversioned: false,
    /** @type {string[]} what reached the server, in order */
    log: /** @type {string[]} */ ([]),
    /** @type {Record<string, { promise: Promise<void>, release: () => void } | undefined>} */
    hold: {},
    /** @type {Record<string, { promise: Promise<void>, release: () => void } | undefined>} */
    holdAnswer: {},
    /** @type {Record<string, boolean>} */
    lose: {},
    /** @type {Record<string, boolean>} */
    cut: {},
    /** @type {number} requests sent and not yet answered */
    open: 0,
    /** @type {string[]} the GETs that were answered */
    reads: /** @type {string[]} */ ([]),
    /** @type {string[]} the Idempotency-Key of every take, in order */
    keys: /** @type {string[]} */ ([]),
    offline: false,
    /** a held GET reads the stock when released, not when it arrived */
    readLate: false,
    /** @type {Record<string, number>} the next request of that kind is refused with this status, nothing booked */
    refuse: /** @type {Record<string, number>} */ ({}),
  };
  /** @type {Map<string, any>} */
  const seenKeys = new Map();
  const row = () => {
    const base = { ...P.state.items.find((/** @type {any} */ i) => i.id === BUTTER_ID), quantity: server.quantity };
    if (server.unversioned) delete base.version;
    else base.version = server.version;
    return base;
  };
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
  /** @param {any} data @param {boolean} replayed @param {any} opts */
  const takeAnswer = (data, replayed, opts) => (opts?.withReplay ? { data, replayed } : data);
  G.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {any} */ body, /** @type {any} */ opts) => {
      server.open += 1;
      try {
        if (path.endsWith('/take/undo')) {
          await transit('undo');
          server.quantity = Math.min(MAX_PANTRY_QUANTITY, server.quantity + body.amount);
          server.version += 1;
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
          return takeAnswer(await answerOf('take', seenKeys.get(key)), true, opts);
        }
        const taken = Math.min(server.quantity, body.amount);
        server.quantity = Math.round((server.quantity - taken) * 100) / 100;
        server.version += 1;
        server.log.push(`take -${taken} -> ${server.quantity}`);
        const answer = { data: row(), taken };
        if (key) seenKeys.set(key, answer);
        return takeAnswer(await answerOf('take', answer), false, opts);
      } finally {
        server.open -= 1;
      }
    },
    get: async (/** @type {string} */ path) => {
      if (server.offline) throw Object.assign(new Error('offline'), { status: 0 });
      server.reads.push(path);
      // What the server holds when the request arrives; a held GET answers that later.
      // With `readLate`, a held GET reads when it is released (it was slow on the server's side).
      const read = () => ({ data: [row()], products: P.state.products, locations: [], categories: [] });
      const answer = read();
      await transit('get');
      return server.readLate ? read() : answer;
    },
    patch: async (/** @type {string} */ _path, /** @type {any} */ body, /** @type {any} */ opts) => {
      server.open += 1;
      try {
        await transit('patch');
        if (server.refuse.patch != null) {
          const status = server.refuse.patch;
          delete server.refuse.patch;
          throw Object.assign(new Error('refused'), { status, data: {} });
        }
        if (!server.unversioned && body.expected_version !== undefined && body.expected_version !== server.version) {
          server.log.push(`patch ${body.quantity}${opts?.keepalive ? ' keepalive' : ''} (409)`);
          throw Object.assign(new Error('The pantry item changed since you last read it.'), {
            status: 409,
            data: { error: 'The pantry item changed since you last read it.', code: 409, reason: 'pantry_item_changed', data: row() },
          });
        }
        server.quantity = body.quantity;
        server.version += 1;
        server.log.push(`patch ${body.quantity}${opts?.keepalive ? ' keepalive' : ''}`);
        if (server.cut.patch) {
          server.cut.patch = false;
          throw Object.assign(new Error('connection lost'), { status: 0, data: {} });
        }
        return await answerOf('patch', { data: row() });
      } finally {
        server.open -= 1;
      }
    },
  };
  return server;
}

/** The row of the batch: the two places refreshRowQuantity touches, and its stepper. */
export function makeRow(step = 100) {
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
export function takePanel(values = {}) {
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
export function takeHandle(closed) {
  return {
    signal: new AbortController().signal,
    isOpen: () => true,
    close: async (/** @type {any} */ opts) => { closed.push(opts); return true; },
  };
}

/** Butter, 250 g, one batch on a stub page with its row and live region. */
export function stage(quantity = 250, version = 1) {
  P.intents.clear();
  P.resetLoadOrderForTest();
  P.state.items = [{
    id: BUTTER_ID, product_id: 70, name: 'Butter', quantity, unit: 'g', version,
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

export function cleanup() {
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

export const butter = () => P.state.items.find((/** @type {any} */ i) => i.id === BUTTER_ID);

/**
 * Takes `amount` through the real dialog, waits for the answer and returns
 * the undo of its toast.
 * @param {ReturnType<typeof stage>} page
 * @param {string} amount
 */
export async function take(page, amount) {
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
export const quiet = (/** @type {{ open: number }} */ server) => () => server.open === 0 && P.intents.size === 0;
