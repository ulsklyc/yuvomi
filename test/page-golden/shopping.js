/**
 * Golden master page: the shopping page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 *
 * WHAT THE OVERVIEW SEED ALREADY HOLDS, AND WHY NO ITEM IS SEEDED HERE. The overview
 * seed (test/overview-golden-seed.js) writes 51 lists, `golden.list.01` first with one
 * open item; the page opens on it. Every further OPEN item moves other masters: the
 * kitchen tabs of the meals page count open items over all lists (GET /kitchen/summary,
 * "Einkauf: 12 offene Artikel"), the overview counts the open items of its chosen lists,
 * and a new list stands in the meal plan's choice of a list. The categories are read by
 * the meals page too. So the full list - categories, quantities, a note, a link, a price
 * and its store, mirrored tags, ticked items, a list that takes no new items - comes as
 * a stubbed answer of GET /api/v1/shopping and GET /api/v1/shopping/1/items, shaped like
 * the measured one (every column of `shopping_items`, the stamps of the seed clock).
 * Only the stores and the purchase history are seeded: nothing but this page reads
 * `shopping_stores` and `shopping_purchases` (GET /shopping/stores and
 * /shopping/price-history).
 * No GET route of the page writes (measured: server/routes/shopping/*.ts - lists,
 * items, categories, stores, price history, versions, send recipients only read; the
 * meal plan preview is a POST with `preview: true` that writes nothing).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 17;

const STAMP = '2026-03-09T09:30:10Z';

/** The stores of the seed below (the table is empty before it). */
const MARKET = 1;
const CORNER = 2;

/**
 * One list as GET /api/v1/shopping answers (measured on the golden server).
 * @param {Record<string, unknown>} fields
 */
const list = (fields) => ({
  created_by: 1, created_at: '2026-03-09T09:30:01Z', updated_at: '2026-03-09T09:30:01Z',
  item_total: 0, item_checked: 0, accepts_new_items: 1, ...fields,
});

/**
 * One item as GET /api/v1/shopping/:listId/items answers (measured): every column of
 * the row and its mirrored tags.
 * @param {Record<string, unknown>} fields the columns that differ from the defaults below
 */
const item = (fields) => ({
  list_id: 1, quantity: null, category: 'Sonstiges', is_checked: 0, added_from_meal: null,
  created_at: STAMP, updated_at: STAMP, external_uid: null, external_source: 'local',
  external_account_id: null, notes: null, url: null, external_object_url: null, outbound_dirty: 0,
  outbound_attempts: 0, sort_order: 0, price_cents: null, estimated_price_cents: null, store_id: null, outbound_move: 0,
  outbound_move_attempts: 0, outbound_move_since: null, outbound_move_by: null, seen_on_server: 0,
  tags: [], ...fields,
});

/** The categories as the server answers them (the defaults of the seed). */
const CATEGORIES = [
  ['Obst & Gemüse', 'apple'], ['Backwaren', 'wheat'], ['Milchprodukte', 'milk'], ['Fleisch & Fisch', 'beef'],
  ['Tiefkühl', 'snowflake'], ['Getränke', 'cup-soda'], ['Haushalt', 'spray-can'], ['Drogerie', 'pill'],
  ['Sonstiges', 'shopping-basket'],
].map(([name, icon], i) => ({ id: i + 1, name, icon, sort_order: i, created_at: `2026-03-09T09:30:0${i + 1}Z` }));

/**
 * Three lists: the full one first (the page opens on it), a second one (the item
 * dialog then offers a move), and one mirrored read only from a reminders list
 * (`accepts_new_items` 0, #2283), which the item dialog leaves out of its targets.
 */
const LISTS = {
  data: [
    list({ id: 1, name: 'golden.list.01', item_total: 7, item_checked: 2 }),
    list({ id: 2, name: 'golden.list.02', item_total: 1, created_at: '2026-03-09T09:30:02Z', updated_at: '2026-03-09T09:30:02Z' }),
    list({ id: 900, name: 'golden.list.mirror', accepts_new_items: 0, created_at: '2026-03-09T09:30:03Z', updated_at: '2026-03-09T09:30:03Z' }),
  ],
};

/**
 * The full list: four categories in aisle order, a quantity, a note, a link, prices at
 * both stores, two mirrored tags (one shown, `+1`), two ticked items at the end (#1816).
 * The coffee has a purchase history in the seed below.
 */
const ITEMS = {
  data: [
    item({ id: 901, name: 'golden.item.apples', quantity: '1 kg', category: 'Obst & Gemüse', sort_order: 1 }),
    item({ id: 902, name: 'golden.item.bananas', category: 'Obst & Gemüse', notes: 'golden.item.note', sort_order: 2 }),
    item({ id: 903, name: 'golden.item.milk', quantity: '2 l', category: 'Milchprodukte', price_cents: 129, store_id: MARKET, tags: ['golden.tag.a', 'golden.tag.b'], external_source: 'caldav', external_uid: 'golden-uid-903', sort_order: 1 }),
    item({ id: 904, name: 'golden.item.coffee', category: 'Getränke', price_cents: 899, store_id: CORNER, url: 'https://example.org/coffee', sort_order: 1 }),
    item({ id: 905, name: 'golden.item.batteries', quantity: '4', tags: ['golden.tag.a'], sort_order: 1 }),
    item({ id: 906, name: 'golden.item.butter', quantity: '250 g', category: 'Milchprodukte', is_checked: 1, sort_order: 2 }),
    item({ id: 907, name: 'golden.item.water', quantity: '6', category: 'Getränke', is_checked: 1, price_cents: 299, store_id: MARKET, sort_order: 2 }),
  ],
  list: { id: 1, name: 'golden.list.01', created_by: 1, created_at: '2026-03-09T09:30:01Z', updated_at: '2026-03-09T09:30:01Z' },
  categories: CATEGORIES,
  version: 4,
};

/** @type {Array<[string, string, unknown, number]>} */
const FULL = [
  ['GET', '/api/v1/shopping', LISTS, 200],
  ['GET', '/api/v1/shopping/1/items', ITEMS, 200],
];

/**
 * The full list with estimates (#1003): the bananas (open) and the butter (ticked) have
 * no price of their own but a last purchase of the same name, so the row, the cart and
 * the total carry "~". The other states keep the plain list, their masters show typed
 * prices only.
 */
/** @type {Map<number, number>} */
const ESTIMATED = new Map([[902, 149], [906, 219]]);
/** @type {Array<[string, string, unknown, number]>} */
const FULL_ESTIMATED = [
  ['GET', '/api/v1/shopping', LISTS, 200],
  ['GET', '/api/v1/shopping/1/items', {
    ...ITEMS,
    data: ITEMS.data.map((row) => {
      const estimate = ESTIMATED.get(/** @type {{ id: number }} */ (/** @type {unknown} */ (row)).id);
      return estimate == null ? row : { ...row, estimated_price_cents: estimate };
    }),
  }, 200],
];

/**
 * The menu of a row is drawn when it opens (rowMenuHtml `defer`): open it, then the entry.
 * @param {number} id
 */
const editItem = (id) => [`[popovertarget="shopping-item-menu-${id}"]`, `#shopping-item-menu-${id} [data-action="item-details"]`];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/shopping/index.js',
  style: '/styles/shopping.css',
  states: {
    // The seed as it is: 51 list tabs, the first list with its one item, the tools menu
    // of the list, quick add and the add button. The member, the child and the caregiver
    // draw this page byte for byte, markup and styles, on the seed and on the full list
    // (measured): every one of them writes the household's lists. No display state: a
    // display has no shopping scope (server/display-scopes.js).
    'admin': { role: 'admin' },
    // The full list on a phone: quick add folded behind the add button, the ticked
    // section closed.
    'admin-mobile': { role: 'admin', device: 'mobile', stubs: FULL },
    // The full list between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet', stubs: FULL },
    // Reads only (#1265 P4): no quick add, no add button, no new list, no tools menu, the
    // tick as a sign, a read view button only on rows that carry more than they show.
    'member-read': { role: 'member_read', stubs: FULL },
    // No shopping right: the reads answer 403, render() logs and draws its own error card
    // (it does not reject).
    'member-none': {
      role: 'member_none',
      console: [/^\[Shopping\] loadLists Fehler: ApiError: Du hast keinen Zugriff auf dieses Modul\.$/],
    },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/shopping', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Shopping\] loadLists Fehler: ApiError: Internal server error\.$/],
    },
    // No list at all: the empty state and its call to make one.
    'admin-no-lists': { role: 'admin', stubs: [['GET', '/api/v1/shopping', { data: [] }, 200]] },
    // The full list with its ticked section opened.
    'admin-rich': { role: 'admin', stubs: FULL_ESTIMATED, actions: ['[data-ticked-toggle]'] },
    // A list without items (list 06 of the seed): the empty list and its hint.
    'admin-empty-list': { role: 'admin', actions: ['.list-tab[data-id="6"]'] },
    // The page's own dialogs (plan E3).
    // The coffee: price, store, link, the move to the second list (not to the mirrored
    // one), the last purchase from the seeded history.
    'admin-item-edit': { role: 'admin', stubs: FULL, actions: editItem(904) },
    'member-read-item': { role: 'member_read', stubs: FULL, actions: ['[data-action="item-details"][data-id="904"]'] },
    'admin-send': {
      role: 'admin',
      // Nobody in the matrix seed has a mail address the route accepts (measured: an
      // empty answer, the dialog then stays closed with a toast).
      stubs: [...FULL, ['GET', '/api/v1/shopping/send-recipients', { data: [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'member' }] }, 200]],
      actions: ['.popover-menu__item[data-action="send-list"]'],
    },
    'admin-duplicate': { role: 'admin', stubs: FULL, actions: ['.popover-menu__item[data-action="duplicate-list"]'] },
    // The router registers <yuvomi-datepicker> (public/router.ts imports it), the harness
    // does not: both fields stay empty elements, so the preview (a POST with
    // `preview: true`) never runs and its line stays empty - as in every page's master
    // with a date field.
    'admin-meal-import': { role: 'admin', actions: ['.popover-menu__item[data-action="import-meals"]'] },
    'admin-pantry-transfer': { role: 'admin', stubs: FULL, actions: ['.popover-menu__item[data-action="checked-to-pantry"]'] },
    // The address `?manage=categories` opens the category manager at once (the deep
    // link of the settings); the tools menu opens the same dialog.
    'admin-categories': { role: 'admin', path: '/__component-harness?manage=categories' },
    // Not drawn (the cap of 15 states): the store manager (the same shared
    // yuvomi-category-manager in the same modal, other base path), a 500 on the items
    // of the list (a second mountLoadError card, the same shared renderer as admin-error),
    // rename, new list and delete (the shared prompt and confirm dialogs), the
    // clear-checked confirmation of the tools menu (the shared confirmModal).
  },
};

/**
 * The id SQLite gave the row just inserted (the seed's `run()` is typed `unknown`).
 * @param {unknown} result
 */
const rowId = (result) => Number(/** @type {{ lastInsertRowid: number | bigint }} */ (result).lastInsertRowid);

/**
 * Two stores and the purchase history of the coffee. Fixed stamps, not SQLite's clock.
 * @param {import('../page-golden-pages.js').SeedOptions} options
 */
export function seed({ db, ids }) {
  const store = db.prepare(`INSERT INTO shopping_stores (name, created_by, created_at) VALUES (?, ?, '2026-01-05T08:00:00Z')`);
  const market = rowId(store.run('golden.store.market', ids.admin));
  const corner = rowId(store.run('golden.store.corner', ids.admin));
  if (market !== MARKET || corner !== CORNER) throw new Error(`shopping seed: stores got ids ${market}/${corner}, the stubs name ${MARKET}/${CORNER}`);
  const purchase = db.prepare(`
    INSERT INTO shopping_purchases (item_name, price_cents, store_id, shopping_item_id, purchased_at, created_at)
    VALUES (?, ?, ?, NULL, ?, ?)
  `);
  purchase.run('golden.item.coffee', 849, market, '2026-02-14T10:00:00Z', '2026-02-14T10:00:00Z');
  purchase.run('golden.item.coffee', 799, corner, '2026-03-02T17:30:00Z', '2026-03-02T17:30:00Z');
}
