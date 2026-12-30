/**
 * Module: OpenAPI component schemas - shopping (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { MAX_SHOPPING_ITEMS } from '../array-limits.js';

export const shoppingSchemas = {
  ShoppingList: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      created_by: { type: 'integer' },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'name', 'created_by', 'created_at', 'updated_at'],
  },
  ShoppingListSummary: {
    description: 'A list with its counters, as `GET /shopping` carries it.',
    allOf: [
      { $ref: '#/components/schemas/ShoppingList' },
      {
        type: 'object',
        properties: {
          item_total: { type: 'integer', minimum: 0 },
          item_checked: { type: 'integer', minimum: 0 },
          accepts_new_items: {
            type: 'integer',
            enum: [0, 1],
            description: '0 on a list that mirrors a CalDAV reminder list which is read-only for its account.',
          },
        },
        required: ['item_total', 'item_checked', 'accepts_new_items'],
      },
    ],
  },
  ShoppingListCreateInput: {
    type: 'object',
    description: 'Fields the schema does not name are ignored.',
    properties: {
      name: { type: 'string', description: 'Trimmed before it is stored; empty after trimming or longer than 200 characters is the route\'s 400.' },
    },
    required: ['name'],
  },
  ShoppingListResponse: {
    type: 'object',
    properties: { data: { $ref: '#/components/schemas/ShoppingList' } },
    required: ['data'],
  },
  ShoppingListsResponse: {
    type: 'object',
    properties: { data: { type: 'array', items: { $ref: '#/components/schemas/ShoppingListSummary' } } },
    required: ['data'],
  },
  ShoppingListVersion: {
    type: 'object',
    properties: {
      list_id: { type: 'integer' },
      version: { type: 'integer', minimum: 0 },
    },
    required: ['list_id', 'version'],
  },
  ShoppingListVersionsResponse: {
    type: 'object',
    properties: { data: { type: 'array', items: { $ref: '#/components/schemas/ShoppingListVersion' } } },
    required: ['data'],
  },
  ShoppingListChange: {
    type: 'object',
    description: 'The change counter of a list around one write. When `before` equals the state a client holds, everything up to `after` is its own write. One write can move the counter by more than 1.',
    properties: {
      list_id: { type: 'integer' },
      before: { type: 'integer', minimum: 0 },
      after: { type: 'integer', minimum: 0 },
      estimates_moved: { type: 'boolean', description: 'Present when the write changed the estimated price of another unpriced item of this list: reload it.' },
    },
    required: ['list_id', 'before', 'after'],
  },
  ShoppingCategory: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      icon: { type: 'string' },
      sort_order: { type: 'integer' },
      created_at: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'name', 'icon', 'sort_order', 'created_at'],
  },
  ShoppingCategoriesResponse: {
    type: 'object',
    properties: { data: { type: 'array', items: { $ref: '#/components/schemas/ShoppingCategory' } } },
    required: ['data'],
  },
  ShoppingSuggestion: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      category: { type: ['string', 'null'] },
      quantity: { type: ['string', 'null'] },
    },
    required: ['name', 'category', 'quantity'],
  },
  ShoppingSuggestionsResponse: {
    type: 'object',
    properties: { data: { type: 'array', maxItems: 8, items: { $ref: '#/components/schemas/ShoppingSuggestion' } } },
    required: ['data'],
  },
  ShoppingItem: {
    type: 'object',
    description: 'The fields from `external_uid` on are the bookkeeping of the CalDAV sync. They come with every item and a client has no use for them, so they are not required.',
    properties: {
      id: { type: 'integer' },
      list_id: { type: 'integer' },
      name: { type: 'string' },
      quantity: { type: ['string', 'null'], description: 'Free text, there is no separate unit.' },
      category: { type: 'string', description: 'The name of a shopping category.' },
      is_checked: { type: 'integer', enum: [0, 1] },
      notes: { type: ['string', 'null'] },
      url: { type: ['string', 'null'] },
      price_cents: { type: ['integer', 'null'], description: 'What was paid, in whole cents.' },
      estimated_price_cents: { type: ['integer', 'null'], description: 'Estimated price based on the most recent purchase of an item with the same name, in cents.' },
      store_id: { type: ['integer', 'null'] },
      planned_store_id: { type: ['integer', 'null'], description: 'Planned shop where the household intends to buy this item (#2825). Never copied into store_id or purchase history.' },
      sort_order: { type: 'integer', description: 'Rank within the category of this list.' },
      added_from_meal: { type: ['integer', 'null'], description: 'The meal the item was transferred from.' },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' },
      external_uid: { type: ['string', 'null'] },
      external_source: { type: 'string', description: '`local`, or `caldav` on an item mirrored from a CalDAV list.' },
      external_account_id: { type: ['integer', 'null'] },
      external_object_url: { type: ['string', 'null'] },
      outbound_dirty: { type: 'integer' },
      outbound_attempts: { type: 'integer' },
      outbound_move: { type: 'integer' },
      outbound_move_attempts: { type: 'integer' },
      outbound_move_since: { type: ['string', 'null'], description: 'UTC as `YYYY-MM-DD HH:MM:SS`.' },
      outbound_move_by: { type: ['integer', 'null'] },
      seen_on_server: { type: 'integer' },
    },
    required: [
      'id', 'list_id', 'name', 'quantity', 'category', 'is_checked', 'notes', 'url', 'price_cents', 'store_id',
      'sort_order', 'added_from_meal', 'created_at', 'updated_at',
    ],
  },
  ShoppingListItem: {
    description: 'An item as a list delivers it. Only reading a list adds `tags`, the answers of the item writes do not carry them.',
    allOf: [
      { $ref: '#/components/schemas/ShoppingItem' },
      {
        type: 'object',
        properties: {
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'The CATEGORIES of the mirrored CalDAV object, separate from `category`. Empty on a local item.',
          },
        },
        required: ['tags'],
      },
    ],
  },
  ShoppingItemsResponse: {
    type: 'object',
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/ShoppingListItem' } },
      list: { $ref: '#/components/schemas/ShoppingList' },
      categories: { type: 'array', items: { $ref: '#/components/schemas/ShoppingCategory' } },
      version: { type: 'integer', minimum: 0, description: 'The change counter that belongs to exactly these items.' },
    },
    required: ['data', 'list', 'categories', 'version'],
  },
  ShoppingItemCreateInput: {
    type: 'object',
    description: 'Fields the schema does not name are ignored. Lengths are counted by the route after trimming: `name` up to 200 characters, `quantity` 100, `notes` 5000, `url` 2000.',
    properties: {
      name: { type: 'string', description: 'Trimmed before it is stored; empty after trimming is the route\'s 400.' },
      quantity: { type: ['string', 'null'], description: 'Free text. Empty means none.' },
      category: {
        type: ['string', 'null'],
        description: 'The name of an existing category, otherwise 400. Without it (or `null`, `""`), `Sonstiges` while the household has that category, else the last one in shop order.',
      },
      notes: { type: ['string', 'null'] },
      url: { type: ['string', 'null'], description: 'http or https only, checked by the route after trimming; `null` or `""` means none.' },
      planned_store_id: {
        anyOf: [{ type: ['integer', 'null'], minimum: 1 }, { type: 'string', pattern: '^(?:[1-9][0-9]*)?$' }],
        description: 'Optional planned shop id: a positive integer or a string of decimal digits without a leading zero. `null` or an empty string means none.',
      },
    },
    required: ['name'],
  },
  ShoppingItemUpdateInput: {
    type: 'object',
    description: 'Every field is optional, and one that is not sent stays as it is. Fields the schema does not name are ignored. `name`, `quantity`, `notes` and `url` have the limits of `ShoppingItemCreateInput`.',
    properties: {
      is_checked: {
        anyOf: [{ type: 'boolean' }, { type: 'integer', enum: [0, 1] }],
        description: '`true`/`false` or `1`/`0` (the app sends the numbers). Responses carry 0 or 1.',
      },
      readded: {
        type: 'boolean',
        description: 'Sent with `is_checked: 0` by the quick-add that brings a ticked item back: it counts as a use of the name. Unticking without it does not.',
      },
      name: { type: 'string', description: 'Empty after trimming is the route\'s 400.' },
      quantity: { type: ['string', 'null'] },
      category: { type: 'string', description: 'The name of an existing category. It cannot be cleared.' },
      notes: { type: ['string', 'null'] },
      url: { type: ['string', 'null'], description: 'http or https only, checked by the route after trimming; `null` or `""` clears it.' },
      price_cents: {
        type: ['integer', 'null'],
        minimum: 0,
        maximum: 100000000,
        description: 'Whole cents. `null` clears it. Up to v2.93 the route also read `""`, digit text, `true` and `[]` through `Number()`; they are a 400 now.',
      },
      store_id: {
        anyOf: [{ type: ['integer', 'null'], minimum: 1 }, { type: 'string', pattern: '^(?:[1-9][0-9]*)?$' }],
        description: 'A shop id: a positive integer or a string of decimal digits without a leading zero. `null` or an empty string clears it.',
      },
      planned_store_id: {
        anyOf: [{ type: ['integer', 'null'], minimum: 1 }, { type: 'string', pattern: '^(?:[1-9][0-9]*)?$' }],
        description: 'A planned shop id: a positive integer or a string of decimal digits without a leading zero. `null` or an empty string clears it. Never copied into `store_id` or purchase history.',
      },
      list_id: {
        anyOf: [{ type: ['integer', 'null'], minimum: 1 }, { type: 'string', pattern: '^[1-9][0-9]*$' }],
        description: 'Moves the item to this list: a positive integer or a string of decimal digits without a leading zero. `null` or the list it is on means no move.',
      },
    },
  },
  ShoppingItemResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/ShoppingItem' },
      list_change: { $ref: '#/components/schemas/ShoppingListChange' },
    },
    required: ['data', 'list_change'],
  },
  ShoppingItemDeleteResponse: {
    allOf: [
      { $ref: '#/components/schemas/OkResponse' },
      {
        type: 'object',
        properties: { list_change: { $ref: '#/components/schemas/ShoppingListChange' } },
        required: ['list_change'],
      },
    ],
  },
  ShoppingCheckedDeleteInput: {
    type: 'object',
    description: 'Fields the schema does not name are ignored.',
    properties: {
      ids: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_SHOPPING_ITEMS,
        items: { type: 'integer', minimum: 1 },
        description: 'Leaving the field out means every checked item. An empty array is refused with 400, not read as "all of them".',
      },
    },
  },
  ShoppingCheckedDeleteResponse: {
    type: 'object',
    properties: {
      deleted: { type: 'integer', minimum: 0 },
      list_change: {
        type: 'object',
        description: 'As in `ShoppingListChange`. `before` and `after` are null when the list does not exist.',
        properties: {
          list_id: { type: 'integer' },
          before: { type: ['integer', 'null'], minimum: 0 },
          after: { type: ['integer', 'null'], minimum: 0 },
          estimates_moved: { type: 'boolean' },
        },
        required: ['list_id', 'before', 'after'],
      },
    },
    required: ['deleted', 'list_change'],
  },
};
