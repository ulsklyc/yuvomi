/**
 * Modul: Test-Infrastruktur - die Belohnungen ohne Browser.
 * Zweck: Die Belohnungen-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/rewards/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders
 *        (test/test-browser-loader.mjs). Gemessen wird in der Suite: was
 *        gezeichnet ist (Kopf, Reiter, Kontext-FAB samt Nomen), was ein Tipp
 *        tut, was die Kaskade (test/css-cascade.js) am gezeichneten Element
 *        ausrechnet.
 *
 * GRENZEN: Das Netz antwortet je Pfad ohne Query: `/rewards/overview` mit
 * `overview`, `/rewards/catalog` mit `catalog`, `/rewards/ledger` mit `ledger`,
 * `/rewards/money` mit `money`, `/rewards/redemptions` mit `redemptions`; jeder
 * andere Pfad mit einer leeren Liste. Der Seitenzustand ist ein Modul-Singleton:
 * vor jedem Zeichnen setzt der Harness Reiter, Filter und Daten zurueck. Layout
 * gibt es nicht (Breite nur fuer matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Belohnungen-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { apiStub, installGlobals, settle, stage, orCleanUp } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * @typedef {{
 *   user?: Record<string, unknown> | null,
 *   access?: 'write' | 'read',
 *   path?: string,
 *   overview?: Record<string, unknown>,
 *   catalog?: Record<string, unknown>[],
 *   ledger?: Record<string, unknown>[],
 *   money?: Record<string, unknown> | null,
 *   redemptions?: Record<string, unknown>[],
 *   participants?: Record<string, unknown>[],
 *   patch?: (path: string, body?: unknown) => unknown,
 *   put?: (path: string, body?: any) => unknown,
 * } & StageOptions} RewardsRenderOptions
 */

/**
 * Zeichnet die Belohnungen fuer `user` mit Modulrecht `access` unter der Adresse
 * `path`. `asked` schreibt jeden Abruf mit, `sent` jeden PATCH und PUT samt Koerper;
 * `patch` und `put` antworten darauf (Vorgabe `{ data: null }` und `{ data: {} }`). `restore()` raeumt alles ab.
 * @param {RewardsRenderOptions} [options]
 */
export async function renderRewards({
  user = { id: 1, role: 'admin' }, access = 'write', path = '/rewards',
  overview = { me: 1, balances: [], catalog: [] }, catalog = [], ledger = [], money = null, redemptions = [], participants = [],
  patch = () => ({ data: null }), put = () => ({ data: {} }), ...stageOptions
} = {}) {
  const s = stage(stageOptions);
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = path;
    loc.search = '';
    loc.href = `http://localhost${path}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown>} */
  const all = {
    '/rewards/overview': { data: overview },
    '/rewards/catalog': { data: catalog },
    '/rewards/ledger': { data: ledger },
    '/rewards/money': { data: money },
    '/rewards/redemptions': { data: redemptions },
    '/rewards/participants': { data: participants },
  };
  /** @param {string} p */
  const answer = (p) => {
    const hit = all[p.split('?')[0]];
    return hit === undefined ? { data: [] } : structuredClone(hit);
  };
  /** @type {{ path: string, body: unknown }[]} */
  const sent = [];
  const api = apiStub({ get: async (p) => answer(p), patch: async (p, body) => { sent.push({ path: p, body }); return patch(p, body); }, put: async (p, body) => { sent.push({ path: p, body }); return put(p, body); } });
  const restoreHooks = installGlobals({
    __apiStub: { ...api.stub, delete: async () => ({ data: {} }) },
    __openModal: () => {},
  });
  const restore = () => {
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  const { update, __test } = await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules: { rewards: access }, widgets: {}, capabilities: {} });
    const { render, update, __test } = /** @type {any} */ (await import('../public/pages/rewards/index.ts'));
    Object.assign(__test.state, {
      tab: 'overview', ledgerFilter: null, overview: null, catalog: [], ledger: [], recentLedger: null,
      redemptions: [], money: null, prevBalances: new Map(), displayPeople: [],
    });
    await render(/** @type {any} */ (container), { user });
    await settle(40);
    return { update, __test };
  });
  return {
    container, doc: s.doc, asked: api.asked, sent, stage: s, state: __test.state, update,
    /** Der Kontext-FAB der Seite (Pflicht). */
    fab() {
      const fab = /** @type {FakeElement | null} */ (container.querySelector('#rewards-fab'));
      if (!fab) throw new Error('kein Kontext-FAB #rewards-fab');
      return fab;
    },
    /**
     * Tippt auf das erste Element, das `selector` in der Seite trifft (Pflicht), und laesst die Seite nachziehen.
     * @param {string} selector
     */
    async tap(selector) {
      const el = container.querySelector(selector) ?? s.doc.querySelector(selector);
      if (!el) throw new Error(`nichts zum Tippen: ${selector}`);
      el.click();
      await settle(40);
      return /** @type {FakeElement} */ (el);
    },
    restore,
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {RewardsRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderRewards>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withRewards(options, fn) {
  const page = await renderRewards(options);
  try {
    return await fn(page);
  } finally {
    page.restore();
  }
}
