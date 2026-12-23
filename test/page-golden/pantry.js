/**
 * Golden master page: the pantry page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`) and the rows only it reads (`seed`).
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 *
 * WHAT OTHER PAGES READ OF THE PANTRY, AND WHY THE SEED IS PLAIN.
 *   - GET /kitchen/summary (the kitchen tabs of every meals and shopping master) counts
 *     the products and orphan batches that are expired, out or running low. Today that
 *     count is 0 and the pantry tab carries no badge; one such row of the seed would put
 *     one on ~30 masters of other pages.
 *   - GET /dashboard (the overview's "expires soon" card) reads batches with a
 *     best-before date within 7 days and a quantity above 0.
 *   - The notification scheduler (services/notifications.js, its first tick 10 s after
 *     the start) writes an expiry reminder for every batch with a best-before date: in
 *     the middle of a run, and reminders are read by the calendar and the overview.
 *   - The shopping page's "checked to pantry" dialog (shopping/admin-pantry-transfer)
 *     reads GET /pantry for the storage places and matches its items by name.
 * So the seed writes products and batches that are none of these: no best-before date,
 * no minimum above the stock, no batch at 0, no new storage place (the five of the
 * migration stay), no name of a shopping item. Expired, out and running low come as a
 * stubbed answer of GET /api/v1/pantry, shaped like the measured one; "expires today"
 * and "soon" stand on the page anyway, from the overview seed (`goldkiwi pantry a`
 * today, `golden.pantry.soon` in three days).
 * No GET route of the page writes (measured: server/routes/pantry.js GET / reads items,
 * products, places and categories; GET /kitchen/summary only counts; GET /shopping,
 * read on the way to the shopping list, only reads).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 18;

/** The rows of the seed below (the overview seed holds batches 1-10, no product). */
const RICE = '.pantry-product[data-product-key="p1"]';
const BEANS = '.pantry-row[data-id="13"]';

const STAMP = '2026-01-05T08:00:00Z';

/** The five storage places of migration 108, as GET /api/v1/pantry answers (measured). */
const LOCATIONS = [
  ['Vorratsschrank', 'archive'], ['Kühlschrank', 'refrigerator'], ['Gefrierschrank', 'snowflake'],
  ['Keller', 'warehouse'], ['Sonstiges', 'package'],
].map(([name, icon], i) => ({ id: i + 1, name, icon, sort_order: i, created_at: `2026-03-09T09:30:0${i + 1}Z` }));

/** The categories as the server answers them (the defaults of the seed, measured). */
const CATEGORIES = [
  ['Obst & Gemüse', 'apple'], ['Backwaren', 'wheat'], ['Milchprodukte', 'milk'], ['Fleisch & Fisch', 'beef'],
  ['Tiefkühl', 'snowflake'], ['Getränke', 'cup-soda'], ['Haushalt', 'spray-can'], ['Drogerie', 'pill'],
  ['Sonstiges', 'shopping-basket'],
].map(([name, icon], i) => ({ id: i + 1, name, icon, sort_order: i, created_at: `2026-03-09T09:30:0${i + 1}Z` }));

/**
 * One batch as GET /api/v1/pantry answers (measured): every column of `pantry_items`,
 * the product's minimum in place of its own, and the place's name and icon.
 * @param {Record<string, unknown>} fields the columns that differ from the defaults below
 */
const batch = (fields) => {
  const row = {
    id: 0, name: '', quantity: 1, unit: 'pcs', location_id: null, category: 'Sonstiges', expires_on: null,
    min_quantity: null, notes: null, created_by: 1, created_at: STAMP, updated_at: STAMP, product_id: null, version: 1,
    ...fields,
  };
  const place = LOCATIONS.find((loc) => loc.id === row.location_id);
  return { ...row, location_name: place?.name ?? null, location_icon: place?.icon ?? null };
};

/**
 * One product as GET /api/v1/pantry answers (measured), its total from its batches.
 * @param {Record<string, unknown>} fields
 * @param {Array<Record<string, unknown>>} batches
 */
const product = (fields, batches) => {
  const mine = batches.filter((b) => b.product_id === fields.id);
  const { match_count: matches = 0, ...own } = fields;
  return {
    id: 0, name: '', unit: 'pcs', category: 'Sonstiges', min_quantity: null, ...own,
    batch_count: mine.length,
    total_quantity: Math.round(mine.reduce((sum, b) => sum + Number(b.quantity), 0) * 100) / 100,
    match_count: matches,
  };
};

/**
 * What needs attention, as a stubbed answer: in the seed, every one of these would put a
 * badge on the pantry tab of ~30 meals and shopping masters (see the head of this file).
 * Milk in the fridge over two dates (one expired), the coffee running low, the oats used
 * up, the flour a product without batches (out), the seed's beans as they are.
 */
const ATTENTION_BATCHES = [
  batch({ id: 13, name: 'golden.pantry.beans', quantity: 4, unit: 'can', location_id: 1, min_quantity: 2, notes: 'golden.pantry.beans.notes', product_id: 2 }),
  batch({ id: 21, name: 'golden.pantry.coffee', quantity: 1, unit: 'pkg', location_id: 1, category: 'Getränke', min_quantity: 2, product_id: 11 }),
  batch({ id: 22, name: 'golden.pantry.milk', quantity: 1, unit: 'l', location_id: 2, category: 'Milchprodukte', expires_on: '2026-03-08', product_id: 12 }),
  batch({ id: 23, name: 'golden.pantry.milk', quantity: 2, unit: 'l', location_id: 2, category: 'Milchprodukte', expires_on: '2026-04-20', product_id: 12 }),
  batch({ id: 24, name: 'golden.pantry.oats', quantity: 0, unit: 'g', location_id: 4, product_id: 13 }),
];
/** @type {Array<[string, string, unknown, number]>} */
const ATTENTION = [['GET', '/api/v1/pantry', {
  data: ATTENTION_BATCHES,
  products: [
    product({ id: 2, name: 'golden.pantry.beans', unit: 'can', min_quantity: 2 }, ATTENTION_BATCHES),
    product({ id: 11, name: 'golden.pantry.coffee', unit: 'pkg', category: 'Getränke', min_quantity: 2 }, ATTENTION_BATCHES),
    product({ id: 14, name: 'golden.pantry.flour', unit: 'kg', category: 'Backwaren', min_quantity: 1, match_count: 1 }, ATTENTION_BATCHES),
    product({ id: 12, name: 'golden.pantry.milk', unit: 'l', category: 'Milchprodukte' }, ATTENTION_BATCHES),
    product({ id: 13, name: 'golden.pantry.oats', unit: 'g' }, ATTENTION_BATCHES),
  ],
  locations: LOCATIONS,
  categories: CATEGORIES,
}, 200]];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/pantry/index.js',
  style: '/styles/pantry.css',
  states: {
    // The seed as it is: the overview's batches (one expires today, one in three days)
    // and the products below - the rice folded over two places, the beans and the peas
    // as one row each. The chips: all, soon, and one per place. The member, the child
    // and the caregiver draw this page byte for byte, markup and styles, on the seed and
    // on the stubbed attention list (measured): every one of them writes the pantry. No
    // display state: a display has no pantry scope (server/display-scopes.js).
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // Reads only: no tools, no steppers, no add button; a row opens the read view.
    'member-read': { role: 'member_read' },
    // No pantry right: GET /pantry answers 403.
    'member-none': { role: 'member_none' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/pantry', { error: 'Internal server error.', code: 500 }, 500]],
    },
    // Nothing in stock: the empty state and its call to add the first item.
    'admin-empty': {
      role: 'admin',
      stubs: [['GET', '/api/v1/pantry', { data: [], products: [], locations: LOCATIONS, categories: CATEGORIES }, 200]],
    },
    // What needs attention: expired, out of stock, running low, a product without batches.
    'admin-attention': { role: 'admin', stubs: ATTENTION },
    // The chip "Running low" lists products, flat and without headings.
    'admin-filter-low': { role: 'admin', stubs: ATTENTION, actions: ['.pantry-filters [data-filter="low"]'] },
    // A product over two places, unfolded: its batches titled by place.
    'admin-product-open': { role: 'admin', actions: [`${RICE} [data-action="toggle-product"]`] },
    // The page's own dialogs (plan E3): add (the units of #3306), edit, take (#2850),
    // the storage places.
    'admin-new': { role: 'admin', actions: ['#fab-new-pantry-item'] },
    'admin-edit': { role: 'admin', actions: [`${BEANS} [data-action="edit"]`] },
    'admin-take': { role: 'admin', actions: [`${BEANS} [data-action="edit"]`, '#pantry-take'] },
    'admin-locations': { role: 'admin', actions: ['[data-action="manage-locations"]'] },
    // The read view of a batch, for a member who only reads.
    'member-read-details': { role: 'member_read', actions: [`${BEANS} [data-action="details"]`] },
  },
};

/**
 * The id SQLite gave the row just inserted (the seed's `run()` is typed `unknown`).
 * @param {unknown} result
 */
const rowId = (result) => Number(/** @type {{ lastInsertRowid: number | bigint }} */ (result).lastInsertRowid);

/**
 * Products and their batches: none expired, out or low, none with a best-before date
 * (see the head of this file). The five storage places of migration 108.
 * @param {import('../page-golden-pages.js').SeedOptions} options
 */
export function seed({ db, ids }) {
  const { admin, member } = ids;
  const CUPBOARD = 1;
  const FREEZER = 3;
  const CELLAR = 4;

  const product = db.prepare(`
    INSERT INTO pantry_products (name, name_key, unit, category, created_by, min_quantity, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '${STAMP}', '${STAMP}')
  `);
  const batch = db.prepare(`
    INSERT INTO pantry_items
      (name, quantity, unit, location_id, category, expires_on, min_quantity, notes, created_by, product_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, '${STAMP}', '${STAMP}')
  `);

  // Two batches in two places: the product row folds them, its total is 1.25 kg.
  const rice = rowId(product.run('golden.pantry.rice', 'golden pantry rice', 'g', 'Sonstiges', admin, 200));
  batch.run('golden.pantry.rice', 500, 'g', CUPBOARD, 'Sonstiges', null, admin, rice);
  batch.run('golden.pantry.rice', 750, 'g', CELLAR, 'Sonstiges', null, member, rice);
  // One batch with a minimum below its stock and a note: the edit and the take dialog.
  const beans = rowId(product.run('golden.pantry.beans', 'golden pantry beans', 'can', 'Sonstiges', admin, 2));
  batch.run('golden.pantry.beans', 4, 'can', CUPBOARD, 'Sonstiges', 'golden.pantry.beans.notes', admin, beans);
  // A fraction of a bag in the freezer, no minimum.
  const peas = rowId(product.run('golden.pantry.peas', 'golden pantry peas', 'bag', 'Tiefkühl', member, null));
  batch.run('golden.pantry.peas', 1.5, 'bag', FREEZER, 'Tiefkühl', null, member, peas);
}
