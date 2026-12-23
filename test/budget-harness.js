/**
 * Modul: Test-Infrastruktur - die Budget-Seite ohne Browser.
 * Zweck: Die Budget-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/budget/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders
 *        (test/test-browser-loader.mjs). Gemessen wird in der Suite: was
 *        gezeichnet ist, was ein Tipp laedt, was die Kaskade
 *        (test/css-cascade.js) am gezeichneten Element ausrechnet.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst aus den Vorgaben unten: `/budget` mit `entries`
 * (je Monat ueber `entries` als Funktion), `/budget/summary` mit `summary`,
 * `/budget/accounts` mit `accounts`, `/budget/meta` mit den Kategorien des
 * Schemas (dieselbe Abfrage wie loadBudgetMeta() im Server), sonst
 * `{ data: [] }`. Eine Antwort darf ein Promise sein: so haelt ein Fall eine
 * Ladung fest und laesst sie in seiner Reihenfolge antworten. Ein Wurf aus
 * einer Antwort ist der Fehler des Abrufs. Ein Schreibweg antwortet ueber
 * `write(method, path, body)`, sonst mit `{ data: {} }`. `asked` schreibt jeden
 * Abruf mit (GET als Pfad, sonst `METHODE pfad`). `opened` sammelt, was
 * openModal() bekam, `toasts` showToast, `undos` scheduleUndoableDelete,
 * `confirms` die Rueckfragen, `details` die Optionen jedes Leseblatts (openDetailView), `fieldErrors` jede
 * Meldung am Feld (reportFieldErrors, `{ field: id, message }`). Layout gibt es nicht (Breite nur fuer matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Budget-Suiten; sie registrieren
 * test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { installGlobals, settle, stage, frozenDate, PlainEvent } from './overview-harness/stage.js';
import { budgetMeta } from './budget-meta.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

const STAMP = '2026-10-01T08:00:00Z';

/** Die Kategorien, wie GET /budget/meta sie liefert (test/budget-meta.js). */
export const META = budgetMeta();

/**
 * Eine Buchung, wie GET /budget sie liefert (die Spalten aus test/page-golden/budget.js).
 * @param {Record<string, unknown>} [over]
 */
export const entryRow = (over = {}) => ({
  id: 1, title: 'Miete', amount: -950, category: 'housing', date: '2026-10-05',
  subcategory: '', is_recurring: 0, recurrence_rule: null, created_by: 1, created_at: STAMP, updated_at: STAMP,
  recurrence_parent_id: null, recurrence_interval: 'monthly', recurrence_virtual: 0, recurrence_full_amount: null,
  account_id: null, owner_id: 1, visibility: 'shared', recurrence_interval_count: 1, recurrence_confirm: 0, is_pending: 0,
  transfer_entry_id: null, creator_name: 'Admin', transfer_account_id: null, loan_payment_id: null, loan_id: null,
  loan_installment_number: null, loan_title: null, loan_borrower: null, responsible_users: [], attachments: [], ...over,
});

/**
 * Ein Konto, wie GET /budget/accounts?include_archived=1 es liefert.
 * @param {Record<string, unknown>} [over]
 */
export const accountRow = (over = {}) => ({
  id: 1, name: 'Girokonto', type: 'checking', starting_balance: 0, current_balance: 0, projected_balance: 0,
  currency: null, color: null, archived: 0, sort_order: 0, created_by: 1, created_at: STAMP, updated_at: STAMP,
  credit_bank: null, credit_limit: null, available_limit: null, entry_count: 0, ...over,
});

/**
 * Die Monatsbilanz, wie GET /budget/summary?month= sie liefert - aus den Buchungen gerechnet.
 * @param {string} month
 * @param {Record<string, any>[]} entries
 */
export function summaryOf(month, entries) {
  const booked = entries.filter((e) => !e.is_pending && !e.transfer_entry_id);
  const income = booked.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0);
  const expenses = booked.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0);
  /** @type {Map<string, { category: string, income: number, expenses: number, total: number }>} */
  const byCategory = new Map();
  for (const e of booked) {
    const row = byCategory.get(e.category) ?? { category: e.category, income: 0, expenses: 0, total: 0 };
    if (e.amount > 0) row.income += e.amount; else row.expenses += e.amount;
    row.total += e.amount;
    byCategory.set(e.category, row);
  }
  return {
    month, income, expenses, balance: income + expenses, byCategory: [...byCategory.values()],
    transfers: 0, pending: { count: 0, income: 0, expenses: 0 },
  };
}

/**
 * @typedef {{
 *   access?: 'write' | 'read',
 *   entries?: Record<string, unknown>[] | ((month: string) => Record<string, unknown>[]),
 *   accounts?: Record<string, unknown>[],
 *   preferences?: Record<string, unknown>,
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   write?: (method: string, path: string, body?: unknown) => unknown,
 *   confirm?: boolean,
 *   user?: Record<string, unknown>,
 *   search?: string,
 *   now?: string,
 *   tab?: string,
 *   waitForRender?: boolean,
 * } & StageOptions} BudgetRenderOptions
 */

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Die Modulzaehler aus budget/state.ts (`budgetMod`), wie das Laden des Moduls
 * sie setzt: aus einer eigenen, nie gezeichneten Instanz desselben Moduls
 * (Anfrage-Zusatz in der URL), nicht aus einer Liste hier. Ein neuer Zaehler in
 * state.ts wird damit ohne Zutun zurueckgesetzt; der Guard in
 * test-budget-page.js ("Abraeumen: jeder Modulzaehler ...") haelt das.
 * @returns {Promise<Record<string, unknown>>}
 */
export async function pristineBudgetMod() {
  const fresh = await import(/** @type {string} */ (`../public/pages/budget/state.ts?pristine`));
  return structuredClone({ ...fresh.budgetMod });
}

/**
 * Zeichnet die Budget-Seite mit Modulrecht `access`. `restore()` raeumt alles ab.
 * @param {BudgetRenderOptions} [options]
 */
export async function renderBudget({
  access = 'write', entries = [], accounts = [], preferences = {}, answers = {}, write = () => ({ data: {} }),
  confirm = true, user = { id: 1, role: 'admin' }, search = '', now = '2026-10-14T12:00:00', tab = 'budget', waitForRender = true, ...stageOptions
} = {}) {
  /** @type {unknown[][]} */
  const toasts = [];
  const s = stage({
    ...stageOptions,
    globals: { Date: frozenDate(now), ...stageOptions.globals },
    yuvomi: { ...stageOptions.yuvomi, showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); } },
  });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/budget';
    loc.search = search;
    loc.href = `http://localhost/budget${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @param {string} month */
  const monthEntries = (month) => structuredClone(typeof entries === 'function' ? entries(month) : entries.filter((e) => String(e.date ?? '').startsWith(month)));
  /** @param {string} path */
  const monthOf = (path) => new URL(path, 'http://x').searchParams.get('month') ?? '';
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/budget': (/** @type {string} */ path) => {
      const q = new URL(path, 'http://x').searchParams.get('q');
      if (q != null) {
        const all = typeof entries === 'function' ? [] : entries;
        return { data: structuredClone(all.filter((e) => String(e.title ?? '').toLowerCase().includes(q.toLowerCase()))), meta: { truncated: false } };
      }
      return { data: monthEntries(monthOf(path)) };
    },
    '/budget/summary': (/** @type {string} */ path) => ({ data: summaryOf(monthOf(path), monthEntries(monthOf(path))) }),
    '/budget/loans': { data: { loans: [], summary: { active_count: 0, remaining_amount: 0, remaining_installments: 0 } } },
    '/budget/accounts': () => ({ data: { accounts: structuredClone(accounts), net_worth: accounts.reduce((sum, a) => sum + Number(a.current_balance ?? 0), 0) } }),
    '/budget/meta': { data: META },
    '/budget/plans': { data: { plans: [], savings: null, isCurrentMonth: true } },
    '/budget/stats': (/** @type {string} */ path) => {
      const anchor = new URL(path, 'http://x').searchParams.get('anchor') ?? '';
      return { data: { from: `${anchor.slice(0, 7)}-01`, to: `${anchor.slice(0, 7)}-28`, series: [], totals: { income: 0, expenses: 0 }, categories: [] } };
    },
    '/preferences': { data: { currency: 'EUR', ...preferences } },
    '/family/members': { data: [{ id: 1, display_name: 'Admin' }] },
    // Die zwei eingebetteten Seiten (Abos, Aufteilung), leer in der Form ihrer Routen.
    '/budget/subscriptions': { data: { subscriptions: [], summary: { active_count: 0, base_currency: 'EUR', monthly_total: 0, monthly_budget: 0, remaining_budget: null, by_category: [], by_payment_method: [] }, rates: null } },
    '/budget/subscriptions/meta': { data: { categories: [], payment_methods: [], billing_cycles: ['weekly', 'monthly', 'quarterly', 'yearly'], accounts: [] } },
    '/budget/subscriptions/settings': { data: { monthly_budget: 0, base_currency: 'EUR' } },
    '/split-expenses/meta': { data: { default_currency: 'EUR', currencies: ['EUR', 'USD'], group_types: ['household', 'trip', 'other'] } },
    '/split-expenses/dashboard': { data: { total_owed: [], total_owing: [] } },
    '/split-expenses/groups': { data: [] },
    ...answers,
  };
  /** Pfade, fuer die kein Fall eine Antwort nennt. @type {string[]} */
  const unknown = [];
  /**
   * EIN UNBEKANNTER PFAD WIRFT. Frueher kam still `{ data: [] }` zurueck, und der
   * Fall mass den Leerzustand, waehrend er "mit Daten" sagte. Die Seite faengt den
   * Fehler womoeglich selbst ab, deshalb meldet withBudget() ihn am Ende noch einmal.
   * @param {string} path
   */
  const answer = (path) => {
    const bare = path.split('?')[0];
    if (!(path in all) && !(bare in all)) {
      unknown.push(path);
      throw new Error(`budget-harness: keine Antwort fuer GET ${path} (in \`answers\` nennen)`);
    }
    const hit = path in all ? all[path] : all[bare];
    return typeof hit === 'function' ? hit(path) : structuredClone(hit);
  };
  /** @type {string[]} */
  const asked = [];
  /** @type {Array<[string, string, unknown]>} */
  const bodies = [];
  let inflight = 0;
  let lastAsk = performance.now();
  /** @template T @param {() => T | Promise<T>} fn @returns {Promise<T>} */
  const track = async (fn) => {
    inflight += 1;
    lastAsk = performance.now();
    try { return await fn(); } finally { inflight -= 1; lastAsk = performance.now(); }
  };
  /** @param {string} method */
  const writer = (method) => (/** @type {string} */ path, /** @type {unknown} */ body) => track(() => {
    asked.push(`${method} ${path}`);
    bodies.push([method, String(path), body]);
    return write(method, String(path), body);
  });
  const apiStub = {
    get: (/** @type {string} */ path) => track(() => { asked.push(String(path)); return answer(String(path)); }),
    getWithSource: (/** @type {string} */ path) => track(async () => {
      asked.push(String(path));
      return { data: await answer(String(path)), fromCache: false };
    }),
    post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
  };
  /** @type {any[]} */
  const opened = [];
  /** @type {any[]} */
  const undos = [];
  /** @type {string[]} */
  const confirms = [];
  /** @type {any[]} */
  const details = [];
  /** @type {Array<{ field: string, message: string }>} */
  const fieldErrors = [];
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __confirmModal: async (/** @type {string} */ question) => { confirms.push(question); return confirm; },
    __undoStub: (/** @type {unknown} */ opts) => { undos.push(opts); },
    __openDetailView: (/** @type {unknown} */ opts) => { details.push(opts); },
    __reportFieldError: (/** @type {any} */ el, /** @type {string} */ message) => { fieldErrors.push({ field: String(el?.id ?? ''), message }); },
    Event: PlainEvent,
  });
  setPermissions({ admin: false, modules: { budget: access }, widgets: {}, capabilities: {} });
  /** @type {any} */
  let page;
  /** @type {any} */
  let budgetMod = null;
  /** @type {Record<string, unknown> | null} */
  let budgetStart = null;
  /** @type {Promise<void>} */
  let rendered = Promise.resolve();
  /** Geloeschte, deren Rueckgaengig noch offen ist (Abos, Aufteilung): Modulzustand wie budgetMod. @type {Set<number>[]} */
  let pending = [];
  const undo = () => {
    for (const set of pending) set.clear();
    if (pageState && pageStart) Object.assign(pageState, structuredClone(pageStart));
    if (budgetMod && budgetStart) Object.assign(budgetMod, structuredClone(budgetStart));
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  try {
    const g = /** @type {any} */ (globalThis);
    g.HTMLElement ??= class {};
    g.customElements ??= { define() {}, get() {} };
    page = await import('../public/pages/budget/index.ts');
    ({ budgetMod } = await import('../public/pages/budget/state.ts'));
    budgetStart = await pristineBudgetMod();
    pending = [
      (await import('../public/pages/subscriptions/state.ts')).pendingDeletes,
      (await import('../public/pages/split-expenses/data.ts')).pendingExpenseDeletes,
    ];
    pageState = page.__test.state;
    pageStart ??= structuredClone(pageState);
    Object.assign(pageState, structuredClone(pageStart), { activeTab: tab });
    rendered = page.render(/** @type {any} */ (container), { user });
    if (waitForRender) {
      await rendered;
      await settle(20);
    }
  } catch (err) {
    undo();
    throw err;
  }
  return {
    container, doc: s.doc, asked, unknown, bodies, opened, toasts, undos, confirms, details, fieldErrors, stage: s, state: pageState, door: page.__test,
    /** Der Aufbau der Seite (mit `waitForRender: false` noch unterwegs). */
    rendered,
    /** Betritt die Seite noch einmal, wie der Router beim Zurueckkommen (render() in denselben Container). */
    async reenter() {
      await page.render(/** @type {any} */ (container), { user });
      await settle(20);
    },
    /**
     * Tippt auf das erste Element, das `selector` in der Seite trifft (Pflicht), und laesst die Seite nachziehen.
     * @param {string} selector
     */
    async tap(selector) {
      const el = container.querySelector(selector) ?? s.doc.querySelector(selector);
      if (!el) throw new Error(`nichts zum Tippen: ${selector}`);
      el.click();
      await settle(20);
      return /** @type {FakeElement} */ (el);
    },
    /**
     * Haengt die aufgeschobenen Eintraege eines Popover-Menues ein, wie es das Oeffnen tut
     * (expandPopoverMenu in utils/popover-menu.ts), und gibt das Panel zurueck.
     * @param {string} id die id des Panels
     */
    menu(id) {
      const panel = /** @type {FakeElement} */ (container.querySelector(`#${id}`));
      if (!panel) throw new Error(`kein Menue #${id}`);
      const tpl = /** @type {any} */ (panel.querySelector('template[data-popover-entries]'));
      if (tpl) tpl.replaceWith(tpl.content);
      return panel;
    },
    /** Wartet, bis die Seite 150 ms lang nichts gefragt hat und kein Abruf mehr laeuft (hoechstens 3 s). */
    async quiet() {
      const until = performance.now() + 3000;
      while (performance.now() < until) {
        await settle(10);
        if (inflight === 0 && performance.now() - lastAsk > 150) return;
        await new Promise((resolve) => { setTimeout(resolve, 25); });
      }
      throw new Error('die Seite kommt nicht zur Ruhe');
    },
    /**
     * Zeichnet den letzten Dialog (openModal) in ein Panel am Dokument, wie das
     * Modal es tut: `mount(body)` oder `content`. Getippt wird danach ueber
     * `tap`, das auch im Dokument sucht. Gibt das Panel zurueck.
     */
    async dialog() {
      const config = opened.at(-1);
      if (!config) throw new Error('kein Dialog geoeffnet');
      const content = typeof config.mount === 'function' ? '' : String(config.content ?? '');
      // Ein Overlay wie das echte Modal: ein zweiter Aufruf ersetzt das vorige.
      s.doc.querySelector('#shared-modal-overlay')?.remove();
      s.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body">${content}</div></div></div>`);
      const panel = /** @type {FakeElement} */ ([...s.doc.querySelectorAll('.modal-panel')].at(-1));
      if (typeof config.mount === 'function') config.mount(panel.querySelector('.modal-panel__body'), { signal: new AbortController().signal });
      // `onSave` ist der Verdrahtungshaken des Modals: er laeuft nach dem Zeichnen.
      await config.onSave?.(panel);
      await settle(20);
      return panel;
    },
    restore: undo,
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {BudgetRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderBudget>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withBudget(options, fn) {
  const page = await renderBudget(options);
  try {
    const result = await fn(page);
    await page.quiet();
    if (page.unknown.length) throw new Error(`budget-harness: keine Antwort fuer GET ${[...new Set(page.unknown)].join(', ')} (in \`answers\` nennen)`);
    return result;
  } finally {
    page.restore();
  }
}

/** Ein Versprechen, das der Fall von aussen einloest: `{ promise, resolve, reject }`. */
export function deferred() {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  /** @type {(reason?: unknown) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/**
 * Tippt `value` in ein Suchfeld und wartet die Entprellung (250 ms) ab.
 * @param {FakeElement} input
 * @param {string} value
 */
export async function typeSearch(input, value) {
  /** @type {any} */ (input).value = value;
  input.dispatchEvent(new PlainEvent('input', { target: input, bubbles: true }));
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  await settle(20);
}

export { settle };

/**
 * Die Leisten, die eine Seite oder ein Dialog gezeichnet hat: jede Wahl (Sicht oder Wert) und jede
 * Sammelgruppe.
 * @param {import('./fake-dom.js').FakeElement} root
 */
export const barsOf = (root) => [...root.querySelectorAll('[role="tablist"], [role="radiogroup"]')];

/**
 * Pfeil nach rechts auf dem gewaehlten Eintrag einer Leiste; liefert, welcher Eintrag
 * danach gewaehlt ist (aria-selected bei einer Sicht, aria-checked bei einem Wert).
 * @param {import('./fake-dom.js').FakeElement} bar
 */
export async function arrowRight(bar) {
  const items = [...bar.querySelectorAll('[role="tab"], [role="radio"]')];
  const attr = bar.getAttribute('role') === 'tablist' ? 'aria-selected' : 'aria-checked';
  const chosen = () => items.findIndex((i) => i.getAttribute(attr) === 'true');
  const before = chosen();
  const from = items[before] ?? items[0];
  bar.dispatchEvent(new PlainEvent('keydown', { key: 'ArrowRight', target: from, bubbles: true, preventDefault() {} }));
  await settle(20);
  return { before, after: chosen(), count: items.length };
}
