/**
 * Tests: dialog context and page owner around the missed-payments question (#3876).
 * Module: public/pages/subscriptions/dialogs/subscription-save.ts
 *
 * saveSubscription() must capture captureModalContext() and pageOwner() before
 * awaiting missedPaymentsChoice(), so leaving the page or opening another dialog
 * while the question closes cannot make the confirmed save close the new dialog
 * or reload the new page.
 *
 * Run: npm run test:subscriptions-errors
 */
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();
globalThis.window.yuvomi = { ...globalThis.window.yuvomi, showToast: () => true };
globalThis.window.matchMedia = globalThis.window.matchMedia
  ?? (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const { setPermissions } = await import('../public/permissions.ts');
const { __test: page } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
const { todayKey } = await import('../public/shared/date.ts');
const { addCycle } = await import('../public/shared/interval-date.ts');
const { litDocument } = await import('./lit-markup.js');

setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });

const META = {
  categories: [{ id: 6, name: 'Media', sort_order: 0 }],
  payment_methods: [{ id: 8, name: 'Card', sort_order: 0 }],
  billing_cycles: [{ value: 'weekly' }, { value: 'monthly' }],
};

/** @param {string} offset */
const day = (offset) => addCycle(todayKey(), 'daily', Number(offset));

/** @param {string} [value] */
function field(value = '') {
  return {
    value,
    checked: false,
    disabled: false,
    hidden: false,
    files: /** @type {File[]} */ ([]),
    validity: { valid: true },
    focus() {},
    replaceChildren() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

/** @param {Record<string, string>} [values] */
function makePanel(values = {}) {
  const cached = new Map();
  const panel = {
    ownerDocument: litDocument,
    querySelectorAll: () => [],
    /** @param {string} selector */
    querySelector(selector) {
      if (!cached.has(selector)) {
        const el = field(values[selector] ?? '');
        cached.set(selector, el);
      }
      return cached.get(selector);
    },
  };
  return panel;
}

function makeContainer() {
  const content = field();
  let draws = 0;
  content.replaceChildren = () => { draws += 1; };
  return {
    isConnected: true,
    ownerDocument: litDocument,
    get draws() { return draws; },
    /** @param {string} sel */
    querySelector: (sel) => (sel === '#subscriptions-content' ? content : null),
    querySelectorAll: () => [],
  };
}

/** @param {Record<string, unknown>} [extra] */
const abo = (extra = {}) => ({
  id: 12,
  name: 'Netflix',
  amount: 12.99,
  currency: 'EUR',
  billing_cycle: 'weekly',
  cycle_interval: 1,
  next_payment_date: day('-15'),
  enabled: true,
  status: 'active',
  category_id: 6,
  payment_method_id: 8,
  ...extra,
});

/**
 * @typedef {object} ClosingActions
 * @property {() => void} openOtherDialog
 * @property {() => void} leavePage
 */

/**
 * @param {{
 *   existing?: Record<string, unknown> | null,
 *   answer?: 'skip' | 'book' | 'cancel',
 *   onClosing?: (actions: ClosingActions) => void,
 *   onAskError?: Error | null,
 *   apiAnswer?: (() => unknown) | null,
 * }} [options]
 */
async function runSave({ existing = null, answer = 'skip', onClosing = () => {}, onAskError = null, apiAnswer = null } = {}) {
  const host = /** @type {any} */ (globalThis);
  const panel = makePanel({
    '#subscription-next-date': day('-15'),
    '#subscription-currency': 'EUR',
    '#subscription-end-type': 'never',
    '#subscription-amount': '12.99',
    '#subscription-name': 'Netflix',
    '#subscription-cycle': 'weekly',
    '#subscription-interval': '1',
    '#subscription-reminder': '3',
    '#subscription-category': '6',
    '#subscription-method': '8',
  });
  panel.querySelector('#subscription-auto-renew').checked = true;
  panel.querySelector('#subscription-enabled').checked = true;

  const oldContainer = makeContainer();
  const newContainer = makeContainer();
  const prevState = { ...page.state };
  const prevApi = host.__apiStub;
  const prevClose = host.__closeModal;
  const prevOpen = host.__openModal;
  const prevAsk = host.__askOverModal;
  const prevCtx = host.__modalContextId;
  const prevRefocus = host.__refocusAfterRender;

  let context = 'abo-dialog';
  let refocus = 0;
  let afterQuestion = false;
  /** @type {any[]} */
  const sent = [];
  /** @type {string[]} */
  const gets = [];
  /** @type {any[]} */
  const saveClosed = [];

  Object.assign(page.state, {
    subscriptions: [abo()],
    meta: structuredClone(META),
    settings: { monthly_budget: 0, base_currency: 'EUR' },
    query: '',
    categoryId: '',
    paymentMethodId: '',
    status: 'all',
  });
  page.setContainerForTest?.(oldContainer);

  host.__modalContextId = () => context;
  host.__refocusAfterRender = () => { refocus += 1; };
  host.__closeModal = (/** @type {any} */ opts) => {
    if (afterQuestion) saveClosed.push(opts ?? {});
    return true;
  };
  host.__openModal = (/** @type {any} */ opts) => {
    const button = (/** @type {string} */ name) => ({
      dataset: { resume: name },
      addEventListener: (/** @type {string} */ _e, /** @type {() => void} */ fn) => {
        if (name === answer) queueMicrotask(fn);
      },
    });
    opts.onSave({ querySelectorAll: () => [button('skip'), button('book')], querySelector: () => button('cancel') });
  };
  host.__askOverModal = async (/** @type {() => Promise<unknown>} */ ask) => {
    if (onAskError) throw onAskError;
    const result = await ask();
    onClosing({
      openOtherDialog: () => { context = 'other-dialog'; },
      leavePage: () => {
        oldContainer.isConnected = false;
        page.setContainerForTest?.(newContainer);
      },
    });
    afterQuestion = true;
    return result;
  };
  const write = async (/** @type {string} */ _path, /** @type {any} */ body) => {
    sent.push(body);
    if (apiAnswer) return apiAnswer();
    return { data: existing || abo() };
  };
  host.__apiStub = {
    get: async (/** @type {string} */ path) => {
      gets.push(path);
      if (path === '/budget/subscriptions/meta') return { data: structuredClone(META) };
      if (path === '/budget/subscriptions/settings') return { data: { monthly_budget: 0, base_currency: 'EUR' } };
      return { data: { subscriptions: [], summary: null, rates: null } };
    },
    post: write,
    put: write,
  };

  let thrown = null;
  try {
    await page.saveSubscription(panel, existing);
    for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r));
  } catch (err) {
    thrown = err;
  } finally {
    Object.assign(page.state, prevState);
    page.setContainerForTest?.(null);
    host.__apiStub = prevApi;
    host.__closeModal = prevClose;
    host.__openModal = prevOpen;
    host.__askOverModal = prevAsk;
    host.__modalContextId = prevCtx;
    host.__refocusAfterRender = prevRefocus;
    setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });
  }
  return { sent, gets, saveClosed, refocus, newContainer, panel, thrown };
}

/** @param {number} status @param {string} reason */
const apiError = (status, reason) => Object.assign(new Error('Server sentence.'), { status, data: { status, reason } });

test('missed payments: another dialog opened while the question closes is not closed by save (#3876)', async () => {
  const result = await runSave({
    onClosing: ({ openOtherDialog }) => openOtherDialog(),
  });
  assert.equal(result.thrown, null);
  assert.deepEqual(result.sent.map((body) => body.missed), ['skip']);
  assert.deepEqual(result.saveClosed, [{ force: true, context: 'abo-dialog' }]);
  assert.equal(result.panel.querySelector('[type="submit"]').disabled, false);
});

test('missed payments: leaving the page and opening another dialog while the question closes touches neither (#3876)', async () => {
  const result = await runSave({
    answer: 'book',
    onClosing: ({ openOtherDialog, leavePage }) => {
      leavePage();
      openOtherDialog();
    },
  });
  assert.equal(result.thrown, null);
  assert.deepEqual(result.sent.map((body) => body.missed), ['book']);
  assert.deepEqual(result.saveClosed, [{ force: true, context: 'abo-dialog' }]);
  assert.deepEqual(result.gets, []);
  assert.equal(result.newContainer.draws, 0);
  assert.equal(result.refocus, 0);
  assert.equal(result.panel.querySelector('[type="submit"]').disabled, false);
});

test('missed payments: 404 after switching dialogs while the question closes does not close the new dialog (#3876)', async () => {
  const result = await runSave({
    existing: abo(),
    onClosing: ({ openOtherDialog }) => openOtherDialog(),
    apiAnswer: () => { throw apiError(404, 'subscriptions_subscription_not_found'); },
  });
  assert.equal(result.thrown, null);
  assert.equal(result.sent.length, 1);
  assert.deepEqual(result.saveClosed, []);
  assert.equal(result.panel.querySelector('[type="submit"]').disabled, false);
});

test('missed payments: 404 after leaving the page and switching dialogs reloads nothing and closes nothing (#3876)', async () => {
  const result = await runSave({
    existing: abo(),
    onClosing: ({ openOtherDialog, leavePage }) => {
      leavePage();
      openOtherDialog();
    },
    apiAnswer: () => { throw apiError(404, 'subscriptions_subscription_not_found'); },
  });
  assert.equal(result.thrown, null);
  assert.equal(result.sent.length, 1);
  assert.deepEqual(result.saveClosed, []);
  assert.deepEqual(result.gets, []);
  assert.equal(result.newContainer.draws, 0);
  assert.equal(result.refocus, 0);
  assert.equal(result.panel.querySelector('[type="submit"]').disabled, false);
});

test('missed payments: cancel, read-only transition and question failure re-enable submit without saving (#3876)', async () => {
  const cancelled = await runSave({ answer: 'cancel' });
  assert.equal(cancelled.thrown, null);
  assert.equal(cancelled.sent.length, 0);
  assert.deepEqual(cancelled.saveClosed, []);
  assert.equal(cancelled.panel.querySelector('[type="submit"]').disabled, false);

  const readOnly = await runSave({
    onClosing: () => setPermissions({ admin: false, modules: { budget: 'read' }, widgets: {}, capabilities: {} }),
  });
  assert.equal(readOnly.thrown, null);
  assert.equal(readOnly.sent.length, 0);
  assert.deepEqual(readOnly.saveClosed, []);
  assert.equal(readOnly.panel.querySelector('[type="submit"]').disabled, false);

  const boom = new Error('question failed');
  const failed = await runSave({ onAskError: boom });
  assert.equal(failed.thrown, boom);
  assert.equal(failed.sent.length, 0);
  assert.deepEqual(failed.saveClosed, []);
  assert.equal(failed.panel.querySelector('[type="submit"]').disabled, false);
});
