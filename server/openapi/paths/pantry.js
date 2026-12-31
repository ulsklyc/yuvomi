import { op, idParam, withCaseReasons, withValidationRefusal } from '../helpers.js';
import { MAX_SHORT, MAX_TEXT, MAX_TITLE } from '../../api/formats.ts';
import { OPTIONAL_DATE_PATTERN } from '../../utils/datetime-pattern.js';
import { PANTRY_UNITS, MAX_PANTRY_QUANTITY } from '../../../public/shared/pantry-units.ts';
import { MAX_ORDER_ROWS, MAX_PANTRY_TAKE_CHANGES, MAX_SHOPPING_ITEMS } from '../array-limits.js';

/**
 * `min_quantity` on a pantry item since #1448, step 3: the product's value,
 * written through to the product. Deprecated; the CHANGELOG names the version
 * in which the batch field goes.
 */
const MIN_QUANTITY_MIRROR = '`min_quantity` on a pantry item is deprecated: it returns the minimum of the product the item belongs to, and a write of it on a batch '
  + '(create with a number, replace or partial update when the field is sent; null clears) is written through to the product, so it applies to all its batches. '
  + 'A replace or create without the field leaves the minimum of the product alone. Read the minimum from `products` instead.';

/** @param {string} description */
const apiError = (description) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
});

/**
 * The answers of an operation with its real success status (#2810).
 * @param {number} status
 * @param {string} description
 * @param {Record<string, unknown>} [extra]
 */
const answers = (status, description, extra = {}) => ({
  [status]: { description },
  400: { $ref: '#/components/responses/BadRequest' },
  401: { $ref: '#/components/responses/Unauthorized' },
  500: { $ref: '#/components/responses/InternalServerError' },
  ...extra,
});

/**
 * A JSON body that must be sent.
 * @param {Record<string, unknown>} schema
 */
const body = (schema) => ({
  required: true,
  description: 'JSON request body',
  content: { 'application/json': { schema } },
});

// Ziffern-Text ist eine Altform (#2810): Service Worker aelterer App-Staende
// schicken die Lagerort-ID als Text. Die App schickt heute Zahlen.
const LOCATION_ID = {
  anyOf: [{ type: 'integer' }, { type: 'string', pattern: '^[0-9]+$' }, { type: 'null' }],
  description: 'The storage location, a whole number; `null` means none. Digit text is accepted as a legacy form (older app versions send it).',
};

/**
 * The fields of a pantry item (#2810). `unit` is the one list of
 * public/shared/pantry-units.ts; with `keepUnit`, `null` keeps the stored unit
 * (PUT and PATCH read it so). The category is a row of the shopping
 * categories and stays the route's check.
 * @param {{ keepUnit: boolean, partial: boolean }} options
 */
function itemProperties({ keepUnit, partial }) {
  return {
    name: { type: 'string', maxLength: MAX_TITLE, description: `At most ${MAX_TITLE} characters as sent; empty after trimming spaces is refused.` },
    quantity: {
      type: 'number',
      minimum: 0,
      description: partial
        ? 'Rounded to two decimals, at most 1,000,000.'
        : 'Rounded to two decimals, at most 1,000,000. Left out, 1.',
    },
    unit: keepUnit
      ? { type: ['string', 'null'], enum: [...PANTRY_UNITS, null], description: '`null` or left out keeps the stored unit.' }
      : { type: 'string', enum: [...PANTRY_UNITS], description: 'Left out, `pcs`.' },
    location_id: LOCATION_ID,
    category: { type: ['string', 'null'], description: 'A shopping category name; empty or `null` keeps the stored one or takes the last category.' },
    expires_on: {
      type: ['string', 'null'],
      pattern: OPTIONAL_DATE_PATTERN,
      description: 'Best-before day `YYYY-MM-DD`; a day that does not exist is refused. `""` or `null` means none.',
    },
    purchased_on: {
      type: ['string', 'null'],
      pattern: OPTIONAL_DATE_PATTERN,
      description: 'Purchase day `YYYY-MM-DD`; a day that does not exist or lies after the household\'s today is refused (a stored date sent back unchanged is kept). `""` or `null` means none. Left out, also on a replace, the stored date stays.',
    },
    min_quantity: { type: ['number', 'null'], minimum: 0, description: 'Deprecated, see the operation. `null` clears the product minimum.' },
    notes: { type: ['string', 'null'], maxLength: MAX_TEXT, description: `At most ${MAX_TEXT} characters. \`null\` or \`""\` means none.` },
  };
}

/**
 * The body of a take and of its undo (#1891): one amount in the unit of the
 * item, at least 0.01 (the smallest step a quantity keeps) and at most
 * MAX_PANTRY_QUANTITY.
 * @param {string} description
 */
const TAKE_BODY = (description) => ({
  type: 'object',
  required: ['amount'],
  properties: {
    amount: { type: 'number', minimum: 0.01, maximum: MAX_PANTRY_QUANTITY, description },
  },
});

const LOCATION_FIELDS = {
  name: { type: 'string', maxLength: MAX_SHORT, description: `At most ${MAX_SHORT} characters as sent.` },
  icon: { type: ['string', 'null'], maxLength: MAX_SHORT, description: 'A Lucide icon name of lowercase letters, digits and hyphens, at most 48 characters (checked by the route); `null` or `""` keeps the stored one (on create: `package`).' },
};

/**
 * POST /pantry/take/undo: the way back from POST /recipes/{id}/take-from-pantry.
 * Its own function, so pantryPaths() stays a list of operations.
 */
function takeUndoPath() {
  return {
    post: withValidationRefusal(op({
      summary: 'Undo taking recipe ingredients out of the pantry',
      description: 'Body: `{ changes }`, the `changes` of one `POST /api/v1/recipes/{id}/take-from-pantry` response. Each pantry item gets back exactly the amount that was taken from it. '
        + 'The amount is added, not written back, so a change someone made to the item in the meantime stays. Items that are gone, and entries without a positive `quantity_taken`, are skipped; `restored` reports how many items actually went back.',
      tag: 'Pantry',
      stateChanging: true,
      requestBody: body({
        type: 'object',
        required: ['changes'],
        properties: {
          changes: {
            type: 'array', maxItems: MAX_PANTRY_TAKE_CHANGES,
            items: {
              type: 'object',
              required: ['pantry_item_id', 'quantity_taken'],
              properties: {
                pantry_item_id: { type: 'integer' },
                quantity_taken: { type: 'number', minimum: 0 },
              },
            },
          },
        },
      }),
    })),
  };
}

// GET /api/v1/pantry: batches, their product and the products list (#1448).
// A constant of its own, like MIN_QUANTITY_MIRROR, so pantryPaths() stays a
// list of operations.
const PANTRY_LIST_DESCRIPTION =
  'Each pantry item is one batch (a quantity with its own location and best-before date). `product_id` names the household product the batch belongs to: '
  + 'batches with the same name, compared trimmed, case-insensitive and with collapsed whitespace, and the same unit share one product. '
  + 'The server sets it on every write that changes the name, unit or category, and moves the batch to another product when the name or unit no longer matches; '
  + 'a move that leaves its product without batches takes that product\'s minimum (when the target has none) and its recipe matches along; '
  + 'a `product_id` in a request body is ignored. Every pantry item response carries it. '
  + '`products` lists the household products (`id`, `name`, `unit`, `category`, `min_quantity`, `batch_count`, `total_quantity`, `match_count`), including products whose last batch is gone (`batch_count` 0, `total_quantity` 0). '
  + '`match_count` is the number of ingredient wordings the household has confirmed for the product (recipe matches, `pantry_product_id` on recipe ingredients); deleting the product deletes them. '
  + 'The minimum belongs to the product: a product is out of stock when `total_quantity` is 0 and running low when it is at or below `min_quantity`. '
  + MIN_QUANTITY_MIRROR;

export function pantryPaths() {
  return withCaseReasons('pantry', CASE_REASONS, { ...stockPaths(), ...itemPaths(), ...takePaths(), '/api/v1/pantry/take/undo': takeUndoPath() });
}

/**
 * POST /pantry/import-shopping: takes checked shopping items into the pantry.
 * Its own builder like takeUndoPath(), so stockPaths() keeps its length.
 */
function importShoppingPath() {
  return {
    post: withValidationRefusal(op({
      summary: 'Take checked shopping items into the pantry',
      description: 'Creates or increments pantry items from the checked items of a shopping list. Does not modify the shopping list itself - clear it separately via DELETE /api/v1/shopping/{listId}/items/checked (with `ids` for single items). '
        + 'With `target_item_id`, the quantity is added directly to that specific pantry row with no name matching and no unit conversion: if the row does not exist it answers 400 (`pantry_target_not_found`), and if its unit differs from `unit` it answers 400 (`pantry_unit_mismatch`). '
        + 'With `create_new: true`, a new pantry row is always inserted without matching an existing batch. Combining `target_item_id` and `create_new: true` answers 400 (`pantry_target_conflict`). '
        + 'Without either field, an item joins an existing batch when the name (trimmed, whitespace collapsed, case-insensitive), the storage location and the unit fit - the same unit, or one that converts (g/kg, ml/l; the amount is converted into the unit of the batch) - and the best-before dates are equal or one of them is empty. '
        + 'A new batch gets as `purchased_on` the household day of the last change to the ticked shopping item: the tick, or anything later that rewrites the row (an edit, sorting its category, renaming it). A batch with quantity 0 takes that day; a batch with stock keeps the older of the two days, and stays without one when it had none. '
        + 'The response lists `changes` per item (`added`, or `merged` with `quantity_added` and `expires_set`, plus `purchased_on`, `purchased_previous` and the `version` of the batch after the take-over when the purchase date changed), which `POST /api/v1/pantry/import-shopping/undo` takes back. '
        + 'Reads the shopping list, so it requires read access to the `shopping` module in addition to `pantry` - a credential without it is refused with 403 and `reason: "cross_module_access"`, for any body. '
        + 'Then the body is checked against the schema. A row whose shopping item is not checked (or gone) is skipped and counted in `skipped`; a row with a storage location that does not exist answers 400 `Location not found.` and nothing is taken over. '
        + 'An `expires_on` that is not a real day is dropped and the item still arrives.',
      tag: 'Pantry',
      stateChanging: true,
      requestBody: body({
        type: 'object',
        required: ['list_id'],
        properties: {
          list_id: { type: 'integer', description: 'The shopping list the checked items come from.' },
          items: {
            type: 'array', maxItems: MAX_SHOPPING_ITEMS,
            items: {
              type: 'object',
              properties: {
                shopping_item_id: { type: 'integer' },
                quantity: { type: 'number', description: 'Rounded to two decimals, below 0 is 0; left out, 1.' },
                unit: { type: 'string', enum: [...PANTRY_UNITS], description: 'Left out, `pcs`.' },
                location_id: LOCATION_ID,
                expires_on: { type: ['string', 'null'], description: 'Best-before day `YYYY-MM-DD`; anything else is dropped, the item still arrives.' },
                target_item_id: { type: ['integer', 'null'], minimum: 1, description: 'Specific pantry row ID to add into directly. Requires an exact unit match (no conversion).' },
                create_new: { type: 'boolean', description: 'When `true`, always insert a new pantry row instead of matching an existing batch.' },
              },
            },
            description: 'One entry per shopping item to take over; left out or empty, nothing happens.',
          },
        },
      }),
      responses: answers(200, 'Successful response', {
        403: apiError('No read access to the shopping list (`cross_module_access`)'),
        404: apiError('No such shopping list'),
      }),
    })),
  };
}

/** The pantry items, locations, products and the take-over from Shopping. */
function stockPaths() {
  return {
    '/api/v1/pantry': {
      get: op({
        summary: 'List pantry items with storage locations and categories',
        description: PANTRY_LIST_DESCRIPTION,
        tag: 'Pantry',
        responses: {
          200: { description: 'Pantry items, products, locations and categories', content: { 'application/json': { schema: { $ref: '#/components/schemas/PantryListResponse' } } } },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      post: op({
        summary: 'Create pantry item',
        description: `${MIN_QUANTITY_MIRROR} A body outside the schema (a text field that is not text, a quantity as text, a unit outside the list) answers 400 with \`fields\`. An unknown location answers 400 \`Location not found.\`.`,
        tag: 'Pantry',
        stateChanging: true,
        requestBody: body({ type: 'object', required: ['name'], properties: itemProperties({ keepUnit: false, partial: false }) }),
        responses: answers(201, 'Pantry item created'),
      }),
    },
    '/api/v1/pantry/locations': {
      get: op({ summary: 'List storage locations', tag: 'Pantry' }),
      post: op({
        summary: 'Create storage location',
        tag: 'Pantry',
        stateChanging: true,
        requestBody: body({ type: 'object', required: ['name'], properties: LOCATION_FIELDS }),
        responses: answers(201, 'Storage location created', { 409: apiError('A storage location with this name already exists') }),
      }),
    },
    '/api/v1/pantry/locations/reorder': {
      patch: withValidationRefusal(op({
        summary: 'Reorder storage locations',
        description: 'Body: `{ order }`, the location ids in the wanted order. Ids that do not exist are skipped.',
        tag: 'Pantry',
        stateChanging: true,
        requestBody: body({
          type: 'object',
          required: ['order'],
          properties: {
            order: {
              type: 'array',
              minItems: 1, maxItems: MAX_ORDER_ROWS,
              items: { anyOf: [{ type: 'integer' }, { type: 'string', pattern: '^[0-9]+$' }] },
              description: 'Location ids as whole numbers. Digit text is accepted as a legacy form (older app versions send it).',
            },
          },
        }),
      })),
    },
    '/api/v1/pantry/locations/{locId}': {
      put: withValidationRefusal(op({
        summary: 'Update storage location',
        description: 'Takes `name`, `icon` or both; `icon` alone renames nothing. The body is checked against the schema before the location is looked up.',
        tag: 'Pantry',
        params: [idParam('locId', 'Storage location ID, plain decimal digits.')],
        stateChanging: true,
        requestBody: body({
          type: 'object',
          properties: LOCATION_FIELDS,
          minProperties: 1,
        }),
      })),
      delete: op({
        summary: 'Delete storage location',
        description: 'Items keep their stock and become location-less; the last remaining location cannot be deleted. The answer is `{ ok: true, orphaned }`, the number of items that lost their location - not wrapped in `data`.',
        tag: 'Pantry',
        params: [idParam('locId', 'Storage location ID, plain decimal digits.')],
        stateChanging: true,
        responses: answers(200, 'Location deleted', {
          200: {
            description: 'Location deleted',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ok', 'orphaned'],
                  properties: {
                    ok: { type: 'boolean' },
                    orphaned: { type: 'integer', description: 'How many items lost their location.' },
                  },
                },
              },
            },
          },
          404: apiError('No such storage location'),
        }),
      }),
    },
    '/api/v1/pantry/import-shopping': importShoppingPath(),
    '/api/v1/pantry/import-shopping/undo': {
      post: withValidationRefusal(op({
        summary: 'Undo a take-over from a shopping list',
        description: 'Body: `{ changes }`, the `changes` of one `POST /api/v1/pantry/import-shopping` response. A batch the take-over created is deleted; a batch it topped up is reduced by exactly the amount it added, and a best-before date the take-over set is cleared again. '
          + 'A purchase date the take-over changed goes back to `purchased_previous`, unless someone has changed it since; with `version`, a later day comes back only if the batch has not been written to since. '
          + 'The amount is subtracted, not written back, so a change someone made to the batch in the meantime stays. Batches that are gone are skipped; `removed` and `reduced` report what actually went back. '
          + 'A `merged` entry without `quantity_added` is skipped.',
        tag: 'Pantry',
        stateChanging: true,
        requestBody: body({
          type: 'object',
          required: ['changes'],
          properties: {
            changes: {
              type: 'array', maxItems: MAX_SHOPPING_ITEMS,
              items: {
                type: 'object',
                required: ['pantry_item_id', 'kind'],
                properties: {
                  pantry_item_id: { type: 'integer' },
                  kind: { type: 'string', enum: ['added', 'merged'] },
                  quantity_added: { type: 'number' },
                  expires_set: { type: 'boolean' },
                  purchased_on: { type: ['string', 'null'] },
                  purchased_previous: { type: ['string', 'null'] },
                  version: { type: 'integer', description: 'As the take-over returned it. Without it only the date is compared.' },
                },
              },
            },
          },
        }),
      })),
    },
    ...productPaths(),
  };
}

/**
 * A product answer: the product as `products` of `GET /api/v1/pantry` lists it.
 * @param {string} description
 * @param {Record<string, unknown>} [extra] further properties beside `data`
 */
const PRODUCT_ANSWER = (description, extra = {}) => ({
  description,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['data', ...Object.keys(extra)],
        properties: { data: { $ref: '#/components/schemas/PantryProduct' }, ...extra },
      },
    },
  },
});

/** Editing, merging and deleting a household product (#1448, step 5). */
function productPaths() {
  const productId = idParam('productId', 'Product ID, plain decimal digits.');
  return {
    '/api/v1/pantry/products/{productId}': {
      patch: withValidationRefusal(op({
        summary: 'Edit pantry product',
        description: 'Changes a household product once for all its batches: only the fields sent change, `{}` changes nothing. '
          + 'A `name`, `unit` or `category` that differs from the product\'s is written to every batch of the product as well (the batch name mirrors the product; '
          + 'a new category puts every batch into it); a field not sent, or sent unchanged, leaves the batches as they are, so `{ "min_quantity": 5 }` writes no batch; '
          + 'each batch whose fields change gets a new `version`, so a `PATCH /api/v1/pantry/{itemId}` with an older `expected_version` is refused. '
          + 'Quantities stay as they are: a unit change relabels, it does not convert. `min_quantity` sets the minimum of the product, `null` clears it. '
          + 'A `name` empty after trimming spaces, or a category that is not a shopping category, answers 400. '
          + 'A name (compared trimmed, case-insensitive, with collapsed whitespace) and unit that belong to another product are refused with 409 '
          + 'and `reason` `pantry_product_exists`, with that other product in `data`: that would merge the two, which `POST /api/v1/pantry/products/{productId}/merge` does on request.',
        tag: 'Pantry',
        params: [productId],
        stateChanging: true,
        requestBody: body({
          type: 'object',
          properties: {
            name: { type: 'string', maxLength: MAX_TITLE, description: `At most ${MAX_TITLE} characters as sent; empty after trimming spaces is refused.` },
            unit: { type: 'string', enum: [...PANTRY_UNITS] },
            category: { type: 'string', description: 'A shopping category name.' },
            min_quantity: { type: ['number', 'null'], minimum: 0, description: 'Rounded to two decimals, at most 1,000,000; `null` clears the minimum.' },
          },
        }),
        responses: answers(200, 'Product updated', {
          200: PRODUCT_ANSWER('The product afterwards'),
          404: apiError('No such product'),
          409: {
            description: 'Another product has this name and unit (`pantry_product_exists`); `data` carries it, as `products` of `GET /api/v1/pantry` lists it.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['error', 'code', 'reason', 'data'],
                  properties: {
                    error: { type: 'string' },
                    code: { type: 'integer' },
                    reason: { type: 'string', enum: ['pantry_product_exists'] },
                    data: { $ref: '#/components/schemas/PantryProduct' },
                  },
                },
              },
            },
          },
        }),
      })),
      delete: withValidationRefusal(op({
        summary: 'Delete pantry product',
        description: 'Without `batches`: deletes a household product whose last batch is gone (`batch_count` 0 in `GET /api/v1/pantry`); '
          + 'a product that still has batches is refused with 409 and `reason` `pantry_product_has_batches`, its batches are never deleted along with it. '
          + 'With `batches`: deletes the product together with its batches, but only when it has exactly that many; '
          + 'otherwise 409 and `reason` `pantry_product_batches_changed`, and nothing is deleted. Each batch goes like `DELETE /api/v1/pantry/{itemId}`, with its expiry reminder. '
          + 'The household\'s recipe matches that name the product (`pantry_product_id` on recipe ingredients) are deleted with it; the ingredients stay in their recipes, unmatched.',
        tag: 'Pantry',
        params: [productId, {
          name: 'batches',
          in: 'query',
          required: false,
          description: 'The number of batches the product has, as last read (`batch_count`): sent, the product goes with its batches when the number still holds.',
          schema: { type: 'integer', minimum: 0 },
        }],
        stateChanging: true,
        responses: {
          204: { description: 'Product deleted' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'Product not found' },
          409: { description: 'The product still has batches (`pantry_product_has_batches`, without `batches`) or a different number of them (`pantry_product_batches_changed`); `count` is the number of batches.' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      })),
    },
    '/api/v1/pantry/products/{productId}/merge': {
      post: withValidationRefusal(op({
        summary: 'Merge pantry product into another',
        description: 'Body: `{ into }`, the product that stays. All batches of the product in the path move to it and take its name and category; '
          + 'their quantities, places and best-before dates stay, and each one gets a new `version`. '
          + 'The household\'s recipe matches move along, the product that stays keeps its minimum and takes the other one\'s only when it has none, '
          + 'and the product in the path is deleted. Both products must have the same unit: otherwise 409 and `reason` `pantry_product_unit_mismatch` '
          + '(change the unit of one first). A product into itself answers 400 with `reason` `pantry_product_merge_same`. '
          + 'The answer carries the product that stays, `batches` (how many moved) and `matches` (how many recipe matches moved).',
        tag: 'Pantry',
        params: [productId],
        stateChanging: true,
        requestBody: body({
          type: 'object',
          required: ['into'],
          properties: {
            into: { type: 'integer', minimum: 1, maximum: 9007199254740991, description: 'The product that stays.' },
          },
        }),
        responses: answers(200, 'Products merged', {
          200: PRODUCT_ANSWER('The product that stays, afterwards', {
            batches: { type: 'integer', description: 'How many batches moved.' },
            matches: { type: 'integer', description: 'How many recipe matches moved.' },
          }),
          404: apiError('One of the two products does not exist'),
          409: apiError('The two products have different units (`pantry_product_unit_mismatch`)'),
        }),
      })),
    },
  };
}

/** Single-batch item operations (`/api/v1/pantry/{itemId}`). */
function itemPaths() {
  return {
    '/api/v1/pantry/{itemId}': {
      put: withValidationRefusal(op({
        summary: 'Replace pantry item',
        description: `${MIN_QUANTITY_MIRROR} A full replace: only \`name\` is required; \`quantity\` left out is 1, \`location_id\`, \`expires_on\` and \`notes\` left out are cleared, \`unit\`, \`category\` and \`purchased_on\` left out stay. The body is checked against the schema before the item is looked up.`,
        tag: 'Pantry',
        params: [idParam('itemId', 'Item ID, plain decimal digits.')],
        stateChanging: true,
        requestBody: body({ type: 'object', required: ['name'], properties: itemProperties({ keepUnit: true, partial: false }) }),
      })),
      patch: withValidationRefusal(op({
        summary: 'Partially update pantry item',
        description: `${MIN_QUANTITY_MIRROR} Only the fields sent change; \`{}\` changes nothing, a missing body is refused. \`location_id\`, \`expires_on\`, \`purchased_on\` and \`notes\` sent as \`null\` clear, \`unit\` and \`category\` sent as \`null\` keep the stored value. Pass \`expected_version\` (optional, the batch's \`version\` as last read) to guard against stale absolute writes: if the batch changed in the meantime, the server refuses with 409 (\`pantry_item_changed\`) and returns the current batch in \`data\`.`,
        tag: 'Pantry',
        params: [idParam('itemId', 'Item ID, plain decimal digits.')],
        stateChanging: true,
        requestBody: body({
          type: 'object',
          properties: {
            ...itemProperties({ keepUnit: true, partial: true }),
            expected_version: {
              type: 'integer',
              minimum: 1,
              description: 'Optional optimistic-concurrency guard: the batch\'s `version` as last read. If the stored version differs, the write is refused with 409 (`pantry_item_changed`) and `data` carries the current batch.',
            },
          },
        }),
        responses: answers(200, 'Pantry item updated', {
          404: apiError('No such pantry item'),
          409: apiError('The pantry item changed since `expected_version` was read (`pantry_item_changed`); `data` carries the current batch.'),
        }),
      })),
      delete: op({
        summary: 'Delete pantry item',
        tag: 'Pantry',
        params: [idParam('itemId', 'Item ID, plain decimal digits.')],
        stateChanging: true,
        responses: answers(204, 'Pantry item deleted', { 404: apiError('No such pantry item') }),
      }),
    },
  };
}

/**
 * Taking an amount from a pantry item and its undo (#1891).
 */
function takePaths() {
  return {
    '/api/v1/pantry/{itemId}/take': {
      post: op({
        summary: 'Take an amount from a pantry item',
        description: 'Body: `{ amount }`, how much was taken, in the unit of the item (#1891). An `Idempotency-Key` header makes a repeated request answer with the first take instead of taking again (the app sends one per dialog). '
          + 'The server subtracts it from the quantity stored at that moment, so two takes from the same item both count, whatever quantity each sender last saw. '
          + 'More than the item holds sets it to 0 instead of being refused; `taken` in the answer says how much was really taken (then less than `amount`). '
          + 'The amount is rounded to two decimals like every quantity; 0, a negative amount and one that is not a number answer 400 with `fields` (`reason` `validation`). '
          + 'An item taken to 0 loses its best-before reminder, as with a partial update to 0. '
          + '`PATCH /api/v1/pantry/{itemId}` with `quantity` still sets the quantity as a whole. `POST /api/v1/pantry/{itemId}/take/undo` puts a take back.',
        tag: 'Pantry',
        params: [idParam('itemId', 'Item ID, plain decimal digits.')],
        stateChanging: true,
        requestBody: body(TAKE_BODY('How much was taken, in the unit of the item. Rounded to two decimals.')),
        responses: answers(200, 'Amount taken', {
          200: {
            description: 'Amount taken: the item afterwards and the amount really taken',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data', 'taken'],
                  properties: {
                    data: { type: 'object', description: 'The pantry item after the take, as in `GET /api/v1/pantry`.' },
                    taken: { type: 'number', description: 'How much was taken: `amount`, or what the item held when that was less.' },
                  },
                },
              },
            },
          },
          404: apiError('No such pantry item'),
        }),
      }),
    },
    '/api/v1/pantry/{itemId}/take/undo': {
      post: op({
        summary: 'Undo a take from a pantry item',
        description: 'Body: `{ amount }`. Adds the given amount to the item, whatever it is: meant for the `taken` of one `POST /api/v1/pantry/{itemId}/take` answer, '
          + 'but it checks no take, so it needs the same pantry write access as `PATCH` with `quantity` and nothing more. '
          + 'The amount is added to the quantity stored at that moment (at most 1,000,000), not written back as the old quantity, so a change someone made in between stays. '
          + 'An item that comes back from 0 gets its best-before reminder again. The answer is `{ data }`, the item afterwards.',
        tag: 'Pantry',
        params: [idParam('itemId', 'Item ID, plain decimal digits.')],
        stateChanging: true,
        requestBody: body(TAKE_BODY('The amount to put back: the `taken` of the take.')),
        responses: answers(200, 'Take undone', {
          200: {
            description: 'Take undone: the item afterwards',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: {
                    data: { type: 'object', description: 'The pantry item after the amount was put back, as in `GET /api/v1/pantry`.' },
                  },
                },
              },
            },
          },
          404: apiError('No such pantry item'),
        }),
      }),
    },
  };
}

// #1909: was der Lagerort-Verwalter erreicht.
const LOCATION_EXISTS = '`pantry_location_exists` (409, a storage location with this name already exists)';
const LOCATION_GONE = '`pantry_location_not_found` (404, the storage location does not exist - deleted)';
const ITEM_CHANGED = '`pantry_item_changed` (409, the pantry item changed since `expected_version` was read; `data` carries the current batch)';
const CASE_REASONS = {
  '/api/v1/pantry/import-shopping': {
    post: '`pantry_target_not_found` (400, the target pantry row does not exist), `pantry_unit_mismatch` (400, `unit` differs from the target row\'s unit), `pantry_target_conflict` (400, `target_item_id` and `create_new: true` combined)',
  },
  '/api/v1/pantry/locations': { post: LOCATION_EXISTS },
  '/api/v1/pantry/locations/{locId}': {
    put: `${LOCATION_GONE}, ${LOCATION_EXISTS}`,
    delete: `${LOCATION_GONE}, \`pantry_location_last\` (400, the last storage location cannot be deleted)`,
  },
  '/api/v1/pantry/{itemId}': {
    patch: ITEM_CHANGED,
  },
  // #1448, step 5: editing, merging and deleting a product.
  '/api/v1/pantry/products/{productId}': {
    patch: '`pantry_product_exists` (409, another product has this name and unit; `data` carries it, merge instead)',
    delete: '`pantry_product_has_batches` (409, the product still has batches and `batches` was not sent), '
      + '`pantry_product_batches_changed` (409, the product has a different number of batches than `batches` says)',
  },
  '/api/v1/pantry/products/{productId}/merge': {
    post: '`pantry_product_unit_mismatch` (409, the two products have different units), `pantry_product_merge_same` (400, a product into itself)',
  },
};
