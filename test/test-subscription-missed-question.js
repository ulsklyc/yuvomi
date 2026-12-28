/**
 * Test: the question about missed payments before a subscription renews
 *       automatically (#3858, #3876), and the dialog of the earlier payments
 *       that follows a save (#1056)
 * Module: public/pages/subscriptions/dialogs/missed-payments.ts, earlier-payments.ts, subscription-save.ts
 *
 * The real save handler and the real question run over the browser loader's api
 * and modal stubs; the number it names is read from the dialog it draws.
 *
 * Run: npm run test:subscription-missed-question
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const g = /** @type {any} */ (globalThis);
g.HTMLElement = g.HTMLElement ?? class {};
g.customElements = g.customElements ?? { define() {}, get() {} };
g.localStorage = g.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();
/** @type {string[]} */
const toasts = [];
g.window.yuvomi = { ...g.window.yuvomi, showToast: (/** @type {string} */ text) => { toasts.push(text); return true; } };
g.window.matchMedia = g.window.matchMedia ?? (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const { __test: page } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
const { todayKey, addLocalDays } = await import('../public/shared/date.ts');
const { markupOf, mountedMarkup, litDocument } = await import('./lit-markup.js');

/** A form control that keeps what the handler reads and sets. */
const field = (value = '') => ({
  value, checked: false, disabled: false, files: [], ownerDocument: litDocument,
  focus() {}, replaceChildren() {}, after() {}, addEventListener() {}, setAttribute() {}, removeAttribute() {},
  closest: () => null, contains: () => false,
});
/** The dialog form: one control per selector, made on first use. */
function form(/** @type {Record<string, string>} */ values) {
  const fields = new Map();
  return {
    ownerDocument: litDocument, append() {}, querySelectorAll: () => [],
    querySelector(/** @type {string} */ selector) {
      if (!fields.has(selector)) fields.set(selector, field(values[selector]));
      return fields.get(selector);
    },
  };
}

const FORM = {
  '#subscription-currency': 'EUR', '#subscription-end-type': 'never', '#subscription-amount': '12.99',
  '#subscription-name': 'Netflix', '#subscription-reminder': '3',
};
const subscription = (/** @type {Record<string, any>} */ extra = {}) => ({
  id: 3, name: 'Netflix', amount: 12.99, currency: 'EUR', enabled: true, status: 'active', ...extra,
});
const problem = (/** @type {number} */ status) => Object.assign(new Error('Server sentence'), { status, data: {} });


const tag = (/** @type {number} */ offset) => addLocalDays(todayKey(), offset);
/** Ein automatisches Abo im Takt von 7 Tagen, seit 24 Tagen faellig: 4 Tage sind vergangen. */
const WOCHE = () => ({ ...FORM, '#subscription-next-date': tag(-24), '#subscription-cycle': 'daily', '#subscription-interval': '7' });
const automatisch = (/** @type {Record<string, any>} */ extra = {}) => subscription({ auto_renew: 1, never_started: 0, billing_cycle: 'daily', cycle_interval: 7, next_payment_date: tag(-24), occurrences_done: 0, paid_days: [], ...extra });

/**
 * Speichert das Formular und antwortet auf die Frage mit `antwort`.
 * `fragen` sind die gezeigten Saetze, `gesendet` die Koerper der Schreibanfragen.
 */
async function speichern(/** @type {any} */ existing, /** @type {{ antwort?: string | null, werte?: Record<string, string>, an?: boolean, frisch?: any, beimLaden?: (wechsle: (neu: string) => void, panel: any) => void, beimAntworten?: (wechsle: (neu: string) => void) => void }} */ { antwort = 'book', werte = WOCHE(), an = true, frisch = existing, beimLaden, beimAntworten } = {}) {
  const panel = form(werte);
  panel.querySelector('#subscription-auto-renew').checked = true;
  panel.querySelector('#subscription-enabled').checked = an;
  /** @type {string[]} */
  const fragen = [];
  /** @type {any[]} */
  const gesendet = [];
  let kontext = 'abo';
  const wechsle = (/** @type {string} */ neu) => { kontext = neu; };
  g.__modalContextId = () => kontext;
  g.__askOverModal = async (/** @type {() => Promise<unknown>} */ ask) => {
    g.__openModal = (/** @type {unknown} */ opts) => { fragen.push(String(mountedMarkup(/** @type {any} */ (opts)))); };
    try { void ask(); } finally { delete g.__openModal; }
    beimAntworten?.(wechsle);
    return antwort;
  };
  const write = async (/** @type {string} */ _path, /** @type {any} */ body) => { gesendet.push(body); return { data: {} }; };
  /** @type {any[]} */
  const closed = [];
  const before = { api: g.__apiStub, close: g.__closeModal };
  g.__closeModal = (/** @type {any} */ opts) => { closed.push(opts ?? {}); return true; };
  g.__apiStub = {
    get: async (/** @type {string} */ path) => {
      if (path !== '/budget/subscriptions') return { data: { subscriptions: [], summary: null, rates: null } };
      beimLaden?.(wechsle, panel);
      return { data: { subscriptions: frisch ? [frisch] : [] } };
    },
    put: write, post: write,
  };
  toasts.length = 0;
  try {
    await page.saveSubscription(panel, existing);
    for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r));
  } finally {
    g.__apiStub = before.api;
    g.__closeModal = before.close;
    delete g.__modalContextId;
    delete g.__askOverModal;
  }
  const zahl = fragen.map((html) => Number(/pastDetail\{(?:"|&quot;)count(?:"|&quot;):(\d+)/.exec(html)?.[1]));
  return { zahl, gesendet, closed };
}

test('Frage: bezahlte Tage zaehlen nicht, auch wenn sie erst nach dem Oeffnen bezahlt wurden', async () => {
  assert.deepEqual((await speichern(null)).zahl, [4], 'neu: alle vergangenen Tage');
  const offen = automatisch({ auto_renew: 0, paid_days: [tag(-24)] });
  assert.deepEqual((await speichern(offen)).zahl, [3]);
  const danach = automatisch({ auto_renew: 0, paid_days: [tag(-24), tag(-17)] });
  assert.deepEqual((await speichern(offen, { frisch: danach })).zahl, [2], 'der Stand beim Fragen, nicht beim Oeffnen');
});

test('Frage: ist nichts zu buchen, gibt es keine - und ein Ende in der Vergangenheit wird trotzdem gespeichert', async () => {
  const paid = [tag(-24), tag(-17), tag(-10), tag(-3)];
  const alles = await speichern(automatisch({ auto_renew: 0, paid_days: paid }));
  assert.deepEqual([alles.zahl, alles.gesendet.length, alles.gesendet[0]?.missed], [[], 1, undefined]);
  const werte = { ...WOCHE(), '#subscription-end-type': 'on_date', '#subscription-end-date': tag(-2) };
  const vorbei = await speichern(automatisch({ auto_renew: 0, paid_days: paid }), { werte });
  assert.deepEqual([vorbei.zahl, vorbei.gesendet[0]?.missed], [[], 'book'], 'weiterzaehlen laege hinter dem Ende');
});

test('Frage: angelegt und nie gelaufen fragt beim Einschalten, eine echte Pause nicht; Abbrechen speichert nichts', async () => {
  const nie = automatisch({ enabled: false, status: 'paused', never_started: 1 });
  const gefragt = await speichern(nie, { antwort: 'skip' });
  assert.deepEqual([gefragt.zahl, gefragt.gesendet[0]?.missed], [[4], 'skip']);
  const pause = await speichern(automatisch({ enabled: false, status: 'paused' }));
  assert.deepEqual([pause.zahl, pause.gesendet.length, pause.gesendet[0]?.missed], [[], 1, undefined]);
  assert.deepEqual((await speichern(nie, { an: false })).zahl, [], 'bleibt es pausiert, fragt niemand');
  assert.deepEqual((await speichern(nie, { antwort: null })).gesendet, []);
});

test('Frage: oeffnet ein anderer Dialog, waehrend sie zugeht, behaelt er seine Eingaben (#3876)', async () => {
  const { gesendet, closed } = await speichern(null, { beimAntworten: (wechsle) => wechsle('ein-anderer-dialog') });
  assert.equal(gesendet.length, 1, 'die beantwortete Frage wird gespeichert');
  assert.deepEqual(closed.map((/** @type {any} */ opts) => opts.context), ['abo'], 'geschlossen wird nur der eigene Dialog');
});

test('Frage: ein Dialog, der waehrend des Nachladens kam, bekommt keine Frage; scheitert das Nachladen, wird nichts gespeichert', async () => {
  const offen = automatisch({ auto_renew: 0 });
  const gewechselt = await speichern(offen, { beimLaden: (wechsle) => wechsle('ein-anderer-dialog') });
  assert.deepEqual([gewechselt.zahl, gewechselt.gesendet], [[], []]);
  const gescheitert = await speichern(offen, { beimLaden: () => { throw problem(500); } });
  assert.deepEqual([gescheitert.zahl, gescheitert.gesendet], [[], []]);
  assert.deepEqual(toasts, ['common.unknownError']);
});

test('Frage: was waehrend des Nachladens im Formular geaendert wird, aendert nicht, worauf die Antwort gilt', async () => {
  const { zahl, gesendet } = await speichern(automatisch({ auto_renew: 0 }), {
    beimLaden: (_wechsle, panel) => {
      panel.querySelector('#subscription-next-date').value = tag(-94);
      panel.querySelector('#subscription-interval').value = '1';
    },
  });
  assert.deepEqual(zahl, [4]);
  const [{ next_payment_date: date, cycle_interval: interval, billing_cycle: cycle, auto_renew: auto, enabled, missed }] = gesendet;
  assert.deepEqual([date, interval, cycle, auto, enabled, missed], [tag(-24), 7, 'daily', true, true, 'book'], 'gebucht wird, was die Frage nannte');
});

test('Earlier payments: with an account the preview says that they move its balance', async () => {
  const { resultMarkup } = await import('../public/pages/subscriptions/dialogs/earlier-payments.ts');
  const preview = (/** @type {number | null} */ account) => /** @type {any} */ ({
    account_id: account, rows: [{ date: '2025-01-15', status: 'new' }], amount: 5, currency: 'EUR', booking_currency: 'EUR',
    account_archived: false, remaining: null, completed: false, next_payment_date: '2030-01-15',
  });
  const text = (/** @type {number | null} */ account) => String(markupOf(resultMarkup(preview(account), new Map([['2025-01-15', 'paid']]), () => {})));
  assert.match(text(4), /subscriptions\.historyBalance/);
  assert.doesNotMatch(text(null), /subscriptions\.historyBalance/);
  const recorded = { ...preview(null), rows: [{ date: '2025-01-15', status: 'existing' }] };
  assert.doesNotMatch(String(markupOf(resultMarkup(recorded, new Map(), () => {}))), /5[.,]00/, 'a recorded one may have had another price');
  assert.match(text(null), /5[.,]00/);
});

test('Earlier payments: the dialog follows a save, but not one whose form is no longer open', async () => {
  const save = async (anotherOpens = false) => {
    const panel = form({ ...FORM, '#subscription-next-date': '2030-01-15', '#subscription-cycle': 'monthly', '#subscription-interval': '1' });
    panel.querySelector('#subscription-enabled').checked = true;
    panel.querySelector('#subscription-add-history').checked = true;
    /** @type {string[]} */
    const opened = [];
    let context = 'form';
    const before = { api: g.__apiStub, close: g.__closeModal };
    g.__modalContextId = () => context;
    g.__closeModal = () => true;
    g.__openModal = (/** @type {any} */ opts) => { opened.push(opts.title); };
    g.__apiStub = {
      get: async () => ({ data: { subscriptions: [], summary: null, rates: null } }),
      post: async () => { if (anotherOpens) context = 'another-dialog'; return { data: subscription({ next_payment_date: '2030-01-15' }) }; },
    };
    try {
      await page.saveSubscription(panel, null);
      for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r));
    } finally {
      g.__apiStub = before.api;
      g.__closeModal = before.close;
      delete g.__modalContextId;
      delete g.__openModal;
    }
    return opened;
  };
  assert.deepEqual(await save(), ['subscriptions.historyTitle']);
  assert.deepEqual(await save(true), [], 'the other dialog keeps what was typed into it');
});
