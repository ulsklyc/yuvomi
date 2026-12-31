/**
 * Module: OpenAPI component schemas - pantry (#3346)
 * Purpose: the response schema of GET /api/v1/pantry (the request schemas of
 *          the other pantry operations live inline in
 *          server/openapi/paths/pantry.js) - until now the list answer had
 *          no 200 schema at all.
 */

/**
 * One pantry item (a batch) as GET /pantry and every write answer it
 * (server/routes/pantry.js, `getItem()`/`loadItems()`). `min_quantity` is
 * always its product's (#1448 step 3, deprecated - see the operation),
 * `location_name`/`location_icon` only on the list answer's join, null
 * without a location.
 */
const PANTRY_ITEM = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    quantity: { type: 'number' },
    unit: { type: 'string' },
    location_id: { type: ['integer', 'null'] },
    location_name: { type: ['string', 'null'] },
    location_icon: { type: ['string', 'null'] },
    category: { type: 'string' },
    expires_on: { type: ['string', 'null'], description: '`YYYY-MM-DD`, null without one.' },
    purchased_on: { type: ['string', 'null'], description: 'Purchase day `YYYY-MM-DD`, null when unknown.' },
    min_quantity: { type: ['number', 'null'], description: 'Deprecated, see the operation. The minimum of the product this item belongs to.' },
    notes: { type: ['string', 'null'] },
    created_by: { type: ['integer', 'null'], description: 'Null when the member who created it was later removed.' },
    created_at: { type: 'string' },
    updated_at: { type: 'string' },
    product_id: { type: ['integer', 'null'] },
    version: { type: 'integer', minimum: 1, description: 'Bumped on every write to this batch; pass as `expected_version` on `PATCH /api/v1/pantry/{itemId}` to refuse stale writes.' },
  },
  required: [
    'id', 'name', 'quantity', 'unit', 'location_id', 'location_name', 'location_icon',
    'category', 'expires_on', 'purchased_on', 'min_quantity', 'notes', 'created_by', 'created_at', 'updated_at', 'product_id', 'version',
  ],
};

/** A household product (`loadProducts()`), see the operation for the fields' meaning. */
const PANTRY_PRODUCT = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    unit: { type: 'string' },
    category: { type: 'string' },
    min_quantity: { type: ['number', 'null'] },
    batch_count: { type: 'integer' },
    total_quantity: { type: 'number' },
    match_count: { type: 'integer' },
  },
  required: ['id', 'name', 'unit', 'category', 'min_quantity', 'batch_count', 'total_quantity', 'match_count'],
};

const PANTRY_LOCATION = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    icon: { type: 'string' },
    sort_order: { type: 'integer' },
    created_at: { type: 'string' },
  },
  required: ['id', 'name', 'icon', 'sort_order', 'created_at'],
};

/** A shopping category, as read on `categories` (shared with Shopping). */
const PANTRY_CATEGORY = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    name: { type: 'string' },
    icon: { type: 'string' },
    sort_order: { type: 'integer' },
    created_at: { type: 'string' },
  },
  required: ['id', 'name', 'icon', 'sort_order', 'created_at'],
};

export const pantrySchemas = {
  // The product of `products` and of the answers of the product operations (#1448, step 5).
  PantryProduct: PANTRY_PRODUCT,
  PantryListResponse: {
    type: 'object',
    properties: {
      data: { type: 'array', items: PANTRY_ITEM },
      products: { type: 'array', items: PANTRY_PRODUCT },
      locations: { type: 'array', items: PANTRY_LOCATION },
      categories: { type: 'array', items: PANTRY_CATEGORY },
    },
    required: ['data', 'products', 'locations', 'categories'],
  },
};
