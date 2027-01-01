/**
 * Modul: Test-Infrastruktur - die Rezepte ohne Browser.
 * Zweck: Die echte `render()` aus public/pages/recipes/index.ts zeichnet in den
 *        Baum aus test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js,
 *        mit der Netzschicht und den Haken des Loaders (test/test-browser-loader.mjs)
 *        und dem ECHTEN Baustein utils/master-detail.ts. Gemessen wird in der
 *        Suite: was gezeichnet ist, was ein Tipp oeffnet, was an den Server geht.
 *
 * GRENZEN: Das Netz kennt genau die Pfade aus `answers`. Ein anderer WIRFT, und
 * weil die Lader der Seite jeden Fehler fangen, merkt sich `unknown` ihn dazu:
 * withRecipes() scheitert daran, auch wenn die Seite weiterlaeuft. Nur die Zahlen
 * der Kuechen-Leiste kommen von selbst (`summary`): sie fragt 200 ms nach dem
 * Zeichnen, also nur in einem Fall, der so lange laeuft. Ihr Abruf steht in
 * `background`, nicht in `asked` - er gehoert nicht zur Seite. Ob die
 * Detailspalte steht, entscheidet `split`. `opened` sammelt, was openModal()
 * bekam, `closed` die Optionen jedes Schliessens samt dem Dialog (`context`), `sheets` jede Leseansicht, `toasts` jeden Toast. Einen Dialog zeichnet
 * `openDialog()`. `disabled` nennt die abgeschalteten Module. Layout gibt es nicht.
 *
 * Ausfuehren: keine eigene Suite - Helfer von test-recipes-page.js (Loader
 * test/test-browser-loader.mjs).
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { installGlobals, settle, stage, PlainEvent, orCleanUp } from './overview-harness/stage.js';

export { settle };

// Die Seite zieht Web Components mit, die zur Ladezeit von HTMLElement ableiten.
globalThis.HTMLElement = globalThis.HTMLElement ?? /** @type {any} */ (class {});
globalThis.customElements = globalThis.customElements ?? /** @type {any} */ ({ define() {}, get() {} });

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */
/** @typedef {'none' | 'read' | 'write'} Access */

/**
 * Eine Zutat, wie GET /recipes sie liefert; ohne Produkt ist sie nicht zugeordnet.
 * @param {number} id @param {string} name @param {Record<string, unknown>} [over]
 */
export const ingredient = (id, name, over = {}) => ({
  id, name, quantity: null, category: 'Sonstiges', pantry_product_id: null, pantry_product_name: null, ...over,
});

/**
 * Ein eigenes Rezept, wie GET /recipes es liefert.
 * @param {number} id @param {string} title @param {Record<string, unknown>} [over]
 */
export const recipeRow = (id, title, over = {}) => ({
  id, title, source: 'native', notes: null, recipe_url: null, servings: null,
  meal_types: ['breakfast', 'lunch', 'dinner', 'snack'], has_own_image: 0, provider_has_image: 0,
  provider_updated_at: null, provider_account_name: null, ingredients: [], ...over,
});

/**
 * Drei Rezepte. Die Reihenfolge der Antwort ist weder die der IDs noch die der
 * Titel: wer die falsche nimmt, trifft ein anderes Rezept. Im Curry ist eine
 * von drei Zutaten zugeordnet, im Porridge jede, im Auflauf keine.
 */
export const RECIPES = [
  recipeRow(12, 'Linsencurry', {
    servings: 4, notes: 'Mit Limette servieren.', recipe_url: 'https://example.org/curry', meal_types: ['lunch', 'dinner'],
    ingredients: [
      ingredient(121, 'Linsen', { quantity: '200 g', pantry_product_id: 31, pantry_product_name: 'Rote Linsen' }),
      ingredient(122, 'Kokosmilch', { quantity: '1 Dose' }),
      ingredient(123, 'Limette', { quantity: '2' }),
    ],
  }),
  recipeRow(5, 'Porridge', {
    servings: 2, meal_types: ['breakfast'],
    ingredients: [ingredient(51, 'Hafer', { quantity: '80 g', pantry_product_id: 33, pantry_product_name: 'Haferflocken' })],
  }),
  recipeRow(8, 'Auflauf', { source: 'mealie', ingredients: [ingredient(81, 'Nudeln', { quantity: '500 g' })] }),
];

/** GET /pantry: drei Produkte; die Reihenfolge ist weder die der IDs noch die der Namen. */
export const PANTRY = {
  data: [
    { id: 901, product_id: 34, name: 'Kokosmilch', quantity: 3, unit: 'pcs', location_id: null, location_name: null },
    { id: 902, product_id: 31, name: 'Rote Linsen', quantity: 1, unit: 'kg', location_id: null, location_name: null },
  ],
  products: [
    { id: 34, name: 'Kokosmilch', unit: 'pcs', total_quantity: 3, batch_count: 1 },
    { id: 31, name: 'Rote Linsen', unit: 'kg', total_quantity: 1, batch_count: 1 },
    { id: 33, name: 'Haferflocken', unit: 'g', total_quantity: 0, batch_count: 0 },
  ],
};

/**
 * @typedef {{
 *   recipes?: Record<string, unknown>[],
 *   meals?: Record<string, unknown>[],
 *   pantry?: Record<string, unknown>,
 *   lists?: Record<string, unknown>[],
 *   search?: string,
 *   split?: boolean,
 *   access?: { meals?: Access, pantry?: Access, shopping?: Access },
 *   disabled?: string[],
 *   summary?: { shopping?: { open?: number }, pantry?: { attention?: number } },
 *   preset?: Record<string, unknown>,
 *   answers?: Record<string, unknown | ((path: string, body?: any) => unknown)>,
 *   confirm?: boolean,
 * } & StageOptions} RecipesRenderOptions
 */

/** Der Modulzustand, wie das Laden der Seite ihn setzt. */
const freshState = () => ({
  recipes: [], categories: [], lists: [], query: '', loadError: null, sourceFilter: 'all',
  cookableOnly: false, plannedRecipeIds: new Set(), servingsChoice: new Map(), usualIngredients: new Map(),
});

/**
 * Zeichnet die Rezepte unter `/recipes${search}`. `preset` setzt Felder des
 * Modulzustands VOR render() - so, wie ein frueherer Besuch sie hinterliess.
 * `answers` beantwortet je `METHODE pfad` (GET ohne Methode), `asked` und
 * `bodies` schreiben jeden Abruf in seiner Reihenfolge mit.
 * @param {RecipesRenderOptions} [options]
 */
export async function renderRecipes({
  recipes = RECIPES, meals = [], pantry = PANTRY, lists = [], search = '', split = true,
  access = {}, disabled = [], summary = {}, preset = {}, answers = {}, confirm = true, ...stageOptions
} = {}) {
  /** @type {Array<[string, string]>} */
  const toasts = [];
  const s = stage({
    ...stageOptions,
    yuvomi: {
      isModuleDisabled: (/** @type {string} */ name) => disabled.includes(name),
      showToast: (/** @type {string} */ message, /** @type {string} */ type) => { toasts.push([message, type]); return true; },
      ...stageOptions.yuvomi,
    },
    computed: (el) => (/** @type {any} */ (el)?.classList?.contains?.('split-view__detail') ? { display: split ? 'flex' : 'none' } : {}),
    globals: { Event: PlainEvent, ...stageOptions.globals },
  });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/recipes';
    loc.search = search;
    loc.href = `http://localhost/recipes${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string, body?: any) => unknown)>} */
  const all = {
    '/recipes': { data: recipes },
    '/meals': { data: meals },
    '/pantry': pantry,
    '/preferences': { data: {} },
    '/shopping': { data: lists },
    '/shopping/categories': { data: [{ name: 'Sonstiges' }, { name: 'Haushalt' }] },
    '/shopping/usual-ingredients': { data: [] },
    ...answers,
  };
  /** @type {string[]} */
  const asked = [];
  /** @type {unknown[]} */
  const bodies = [];
  /** @type {string[]} */
  const unknown = [];
  /** @type {string[]} */
  const background = [];
  /** @param {string} method */
  const call = (method) => async (/** @type {string} */ path, /** @type {unknown} */ body) => {
    const name = method === 'GET' ? String(path) : `${method} ${path}`;
    if (name.startsWith('/kitchen/summary?')) {
      background.push(name);
      return { data: structuredClone(summary) };
    }
    asked.push(name);
    bodies.push(body);
    if (!(name in all)) {
      unknown.push(name);
      throw new Error(`recipes-harness: keine Antwort fuer ${name}`);
    }
    const hit = all[name];
    return typeof hit === 'function' ? hit(String(path), body) : structuredClone(hit);
  };
  /** @type {any[]} */
  const opened = [];
  /** @type {any[]} */
  const closed = [];
  /** @type {any[]} */
  const sheets = [];
  /** @type {unknown[]} */
  const docked = [];
  /** @type {Array<[any, string]>} */
  const fieldErrors = [];
  // Die ECHTE Kuechen-Leiste (relativ geladen, am Stub des Loaders vorbei).
  const kitchenTabs = await import('../public/utils/kitchen-tabs.ts');
  /** Die Rueckfragen ueber dem offenen Dialog, beantwortet mit `confirm`. @type {Array<{ question: string, opts: any }>} */
  const confirms = [];
  const restoreHooks = installGlobals({
    __confirmOverModal: async (/** @type {string} */ question, /** @type {any} */ opts) => { confirms.push({ question, opts }); return confirm; },
    __renderKitchenTabsBar: kitchenTabs.renderKitchenTabsBar,
    __mountKitchenSearchTrailing: kitchenTabs.mountKitchenSearchTrailing,
    __apiStub: { get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), delete: call('DELETE') },
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __closeModal: (/** @type {unknown} */ opts) => { closed.push(opts ?? {}); return true; },
    __openDetailView: (/** @type {unknown} */ opts) => { sheets.push(opts); },
    __dockNextModal: (/** @type {unknown} */ el) => { docked.push(el); },
    __reportFieldError: (/** @type {unknown} */ el, /** @type {string} */ message) => { fieldErrors.push([el, message]); },
  });
  /** @type {any} */
  let state = null;
  const controller = new AbortController();
  const restore = () => {
    controller.abort();
    if (state) Object.assign(state, freshState());
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  const page = await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules: { meals: 'write', pantry: 'write', shopping: 'write', ...access }, widgets: {}, capabilities: {} });
    const page = await import('../public/pages/recipes/index.ts');
    state = page.__test.state;
    Object.assign(state, freshState(), preset);
    // Ein Loeschen, dessen Frist kein Fall abwartet, verbirgt sein Rezept sonst im naechsten.
    const { _pendingDeleteIds } = await import('../public/pages/recipes/state.ts');
    _pendingDeleteIds.clear();
    await page.render(/** @type {any} */ (container), { user: { id: 1 }, signal: controller.signal });
    await settle();
    return page;
  });

  return {
    container, doc: s.doc, asked, bodies, background, unknown, opened, closed, sheets, docked, fieldErrors, toasts, confirms, state, recipes: page.__test,
    /** Die Titel der Liste in ihrer Reihenfolge. */
    rows: () => container.querySelectorAll('.recipe-row-item .list-row__name').map((/** @type {FakeElement} */ el) => el.textContent),
    /** Die Detailspalte. */
    pane: () => /** @type {FakeElement} */ (container.querySelector('#recipes-detail')),
    /**
     * Tippt auf das erste Element, das `selector` in `root` trifft - Pflicht.
     * Wie im Browser steigt der Klick bis zur Huelle der Seite auf.
     * @param {string} selector @param {FakeElement} [root]
     */
    async tap(selector, root = container) {
      const el = /** @type {FakeElement | null} */ (root.querySelector(selector));
      if (!el) throw new Error(`nichts zum Tippen: ${selector}`);
      el.dispatchEvent({ type: 'click', target: el, bubbles: true, preventDefault() {}, stopPropagation() {} });
      await settle();
      return el;
    },
    /** Zeichnet den zuletzt geoeffneten Dialog wie das Modal (mount, dann onSave) in ein Panel am Dokument. */
    async openDialog() {
      const config = opened.at(-1);
      if (typeof config?.mount !== 'function') throw new Error('kein Dialog geoeffnet');
      s.doc.querySelector('#shared-modal-overlay')?.remove();
      s.doc.body.insertAdjacentHTML('beforeend', '<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body"></div></div></div>');
      const panel = /** @type {FakeElement} */ (s.doc.querySelector('#shared-modal-overlay .modal-panel'));
      config.mount(panel.querySelector('.modal-panel__body'));
      config.onSave?.(panel);
      await settle();
      return { panel, config };
    },
    restore,
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt. Ein Pfad ohne Antwort
 * laesst den Fall scheitern, auch wenn die Seite den Fehler gefangen hat.
 * @template T
 * @param {RecipesRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderRecipes>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withRecipes(options, fn) {
  const page = await renderRecipes(options);
  try {
    const result = await fn(page);
    if (page.unknown.length) throw new Error(`recipes-harness: Pfade ohne Antwort: ${page.unknown.join(', ')}`);
    return result;
  } finally {
    page.restore();
  }
}
