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
async function speichern(/** @type {any} */ existing, /** @type {{ antwort?: string | null, werte?: Record<string, string>, an?: boolean, bucht?: boolean, frisch?: any, beimLaden?: (wechsle: (neu: string) => void, panel: any) => void, beimAntworten?: (wechsle: (neu: string) => void) => void }} */ { antwort = 'book', werte = WOCHE(), an = true, bucht = true, frisch = existing, beimLaden, beimAntworten } = {}) {
  const panel = form(werte);
  panel.querySelector('#subscription-auto-renew').checked = true;
  panel.querySelector('#subscription-enabled').checked = an;
  panel.querySelector('#subscription-book-expense').checked = bucht;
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

test('Frage: ohne Buchung gibt es keine, und wieder gebucht wird gefragt (#3788)', async () => {
  const ohne = await speichern(null, { bucht: false });
  assert.deepEqual([ohne.zahl, ohne.gesendet[0].book_expense, ohne.gesendet[0].missed], [[], false, undefined]);
  const wieder = await speichern(automatisch({ book_expense: false }));
  assert.deepEqual([wieder.zahl, wieder.gesendet[0].book_expense, wieder.gesendet[0].missed], [[4], true, 'book']);
});

test('Frage: ohne Buchung gezaehlte Tage werden gebucht und verbrauchen keine der restlichen Zahlungen (#3788)', async () => {
  const werte = { ...WOCHE(), '#subscription-end-type': 'after_count', '#subscription-end-count': '3' };
  const gezaehlt = await speichern(automatisch({ book_expense: false, occurrences_done: 2, counted_days: [tag(-24), tag(-17)] }), { werte });
  assert.deepEqual(gezaehlt.zahl, [3]);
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
    panel.querySelector('#subscription-book-expense').checked = true;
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

/** The dialog of the earlier payments on a page of its own; `answer` is the server. */
async function historyDialog(/** @type {any} */ entry, /** @type {(path: string, body?: any) => any} */ answer, /** @type {(dialog: any) => Promise<void>} */ fn) {
  const { stage, settle } = await import('./overview-harness/stage.js');
  const { openEarlierPaymentsDialog } = await import('../public/pages/subscriptions/dialogs/earlier-payments.ts');
  const before = { api: g.__apiStub, close: g.__closeModal, locale: g.__formatLocale };
  const s = stage({ yuvomi: { showToast: (/** @type {string} */ text) => { toasts.push(text); return true; } } });
  /** @type {any[]} */
  const panels = [];
  /** @type {any[]} */
  const sent = [];
  toasts.length = 0;
  g.__formatLocale = 'de-DE';
  g.__modalContextId = () => `dialog-${panels.length}`;
  g.__closeModal = () => true;
  g.__openModal = (/** @type {any} */ opts) => {
    const panel = s.doc.createElement('div');
    s.doc.body.append(panel);
    panels.push(panel);
    opts.mount(panel);
    opts.onSave(panel);
  };
  g.__apiStub = {
    get: async (/** @type {string} */ path) => answer(path),
    post: async (/** @type {string} */ path, /** @type {any} */ body) => { sent.push([path.split('/').at(-1), body]); return answer(path, body); },
  };
  try {
    openEarlierPaymentsDialog(entry);
    await fn({
      panels, sent,
      at: (/** @type {string} */ name) => panels.at(-1).querySelector(`#subscription-history-${name}`),
      /** @param {string} name @param {string} type */
      async fire(name, type) { panels.at(-1).querySelector(`#subscription-history-${name}`).dispatchEvent({ type, bubbles: true, preventDefault() {} }); await settle(20); },
    });
  } finally {
    g.__apiStub = before.api;
    g.__closeModal = before.close;
    g.__formatLocale = before.locale;
    delete g.__openModal;
    delete g.__modalContextId;
    s.restore();
  }
}
const previewOf = (/** @type {any} */ extra = {}) => ({ data: {
  account_id: null, rows: [{ date: '2025-01-15', status: 'new' }], amount: 1.234, currency: 'KWD', booking_currency: 'KWD',
  account_archived: false, remaining: null, completed: false, next_payment_date: '2030-01-15', ...extra,
} });

test('Earlier payments: the next period starts with a price the field accepts, in the notation of the region', async () => {
  const entry = subscription({ amount: 1.234, currency: 'KWD', next_payment_date: '2030-01-15' });
  const answer = (/** @type {string} */ path) => (path.endsWith('/preview') ? previewOf()
    : path.endsWith('/history') ? { data: { created: 1, subscription: entry } } : { data: { subscriptions: [entry] } });
  await historyDialog(entry, answer, async ({ at, fire, sent }) => {
    assert.equal(at('price').value, '1,234');
    at('from').value = '2025-01-01';
    at('to').value = '2025-01-31';
    await fire('form', 'submit');
    await fire('add', 'click');
    assert.equal(at('from').value, '2025-02-01', 'the next period is open');
    assert.equal(at('price').value, '1,234');
    await fire('form', 'submit');
    assert.deepEqual(sent.map((/** @type {any[]} */ entry) => entry[0]), ['preview', 'history', 'preview'], 'and it can be previewed as it stands');
  });
});

test('Earlier payments: the confirmation says what each row was shown as (#4079)', async () => {
  const entry = subscription({ next_payment_date: '2030-01-15' });
  const rows = [{ date: '2025-01-15', status: 'existing' }, { date: '2025-02-15', status: 'similar' }, { date: '2025-03-15', status: 'new' }];
  const answer = (/** @type {string} */ path) => (path.endsWith('/preview') ? previewOf({ rows, currency: 'EUR', booking_currency: 'EUR' })
    : path.endsWith('/history') ? { data: { created: 1, subscription: entry } } : { data: { subscriptions: [entry] } });
  await historyDialog(entry, answer, async ({ at, fire, sent }) => {
    at('from').value = '2025-01-01';
    at('to').value = '2025-03-31';
    await fire('form', 'submit');
    await fire('add', 'click');
    assert.deepEqual(sent[1][1].rows, [
      { date: '2025-02-15', status: 'skip', shown: 'similar', counted: false }, { date: '2025-03-15', status: 'paid', shown: 'new', counted: false },
    ]);
  });
});

test('Earlier payments: a day counted without booking says so and uses up nothing that is left (#3788)', async () => {
  const entry = subscription({ next_payment_date: '2030-01-15' });
  const rows = [{ date: '2025-01-15', status: 'counted', counted: true }, { date: '2025-02-15', status: 'new' }, { date: '2025-03-15', status: 'new' }];
  await historyDialog(entry, () => previewOf({ rows, remaining: 1, currency: 'EUR', booking_currency: 'EUR' }), async ({ at, fire, panels }) => {
    at('from').value = '2025-01-01';
    at('to').value = '2025-03-31';
    await fire('form', 'submit');
    assert.match(String(at('result').innerHTML), /historyCounted/);
    assert.doesNotMatch(String(at('result').innerHTML), /historySimilar/);
    const choose = (/** @type {number} */ index) => {
      const select = panels.at(-1).querySelectorAll('select')[index];
      select.value = 'paid';
      select.dispatchEvent({ type: 'change', bubbles: true, preventDefault() {} });
    };
    assert.equal(at('add').textContent, 'subscriptions.historyAdd{"count":1}', 'the counted one is left out at first');
    choose(0);
    assert.equal(at('add').disabled, false, 'both can be booked although one is left');
    choose(2);
    assert.equal(at('add').disabled, true, 'two that count are more than are left');
  });
});

test('Earlier payments: a price of another currency is sent with it, and a changed one starts the dialog again', async () => {
  const old = subscription({ amount: 10, next_payment_date: '2030-01-15' });
  const now = { ...old, amount: 12, currency: 'USD' };
  const answer = (/** @type {string} */ path, /** @type {any} */ body) => {
    if (!path.endsWith('/preview')) return { data: { subscriptions: [now] } };
    if (body.currency !== 'USD') throw Object.assign(new Error('changed'), { status: 409, data: { reason: 'subscriptions_history_changed' } });
    return previewOf({ amount: 12, currency: 'USD', booking_currency: 'USD' });
  };
  await historyDialog(old, answer, async ({ at, fire, sent, panels }) => {
    at('from').value = '2025-01-01';
    at('to').value = '2025-01-31';
    await fire('form', 'submit');
    assert.equal(sent[0][1].currency, 'EUR', 'the currency the price was entered in');
    assert.deepEqual([panels.length, toasts], [2, ['subscriptions.errorHistoryChanged']], 'a new form, and why');
    assert.deepEqual([at('from').value, at('to').value, at('price').value], ['2025-01-01', '2025-01-31', '12,00'], 'the range stays, the price is the one of the new currency');
    assert.match(String(panels[1].innerHTML), /historyPrice\{[^}]*USD/);
    await fire('form', 'submit');
    assert.equal(sent.at(-1)[1].currency, 'USD');
  });
});
