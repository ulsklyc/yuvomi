import { op, idParam, withCaseReasons, withValidationRefusal } from '../helpers.js';
import { MAX_PREPARATION, MAX_SHORT, MAX_TEXT, MAX_TITLE, MAX_URL } from '../../api/formats.ts';
import { MAX_NUTRIENT, RECIPE_NUTRITION_COLUMNS } from '../../services/health-fields.js';
import { HANDOVER_LIMIT_NOTE, MAX_INGREDIENTS, MAX_KEYS, MAX_PANTRY_TAKE_CHANGES } from '../array-limits.js';

// Dieselbe Form wie in paths/family.js.
const apiError = (description) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
});

// Die echten Statuscodes (#2810): POST antwortet 201, DELETE 204.
const CREATED = {
  201: { description: 'Recipe created' },
  400: { $ref: '#/components/responses/BadRequest' },
  401: { $ref: '#/components/responses/Unauthorized' },
  500: { $ref: '#/components/responses/InternalServerError' },
};
const NO_CONTENT = {
  204: { description: 'Recipe deleted' },
  400: { $ref: '#/components/responses/BadRequest' },
  401: { $ref: '#/components/responses/Unauthorized' },
  403: { $ref: '#/components/responses/Forbidden' },
  404: apiError('No such recipe'),
  500: { $ref: '#/components/responses/InternalServerError' },
};

const RECIPE_ID = 'Recipe ID, plain decimal digits.';

// The match fields on every ingredient (#1314, #1448 part 4), described on
// GET /recipes (the answers of POST and PUT carry the same fields).
const PANTRY_MATCH_FIELDS = 'Every ingredient carries `pantry_product_id` and `pantry_product_name`, the household\'s own confirmed match to one product of its pantry, both `null` when there is none, and `pantry_stock_status` (`in_stock`, `out_of_stock` or `unknown`). '
  + 'A match belongs to the household and is keyed by the ingredient wording (trimmed, case-insensitive, collapsed spaces): every recipe with the same wording shows the same product. '
  + 'It names the product, not a batch, so it stays when a batch is used up or deleted; a product without batches is still matched and reads `out_of_stock` (stock is the sum of its batches rounded to two decimals). '
  + 'An unmatched ingredient is `unknown`, never `out_of_stock`: nothing is guessed by name. In stock means more than zero; the recipe amount is not compared and expired batches count. '
  + 'Each recipe also carries `cookability`: `{ status, in_stock_count, out_of_stock_count, unknown_count }`, where `status` is `ready` (every ingredient confirmed in stock), `missing` (at least one confirmed out of stock), `unknown` (none confirmed out, at least one unmatched) or `no_ingredients`. '
  + '`pantry_item_id` and `pantry_item_name` are deprecated and will be removed in the first minor release on or after 2027-04-01: until then they name one batch of the matched product (the one with the lowest id), and are `null` when there is no match or the product has no batch left.';

// Die Grenze von validateRecipeImage() in server/routes/recipes.js (~5 MB Rohbild in base64).
const MAX_RECIPE_IMAGE_LENGTH = 6_990_507;

/**
 * The request body of POST /recipes and PUT /recipes/{id} (#2810): what the
 * route lives with - null for "no value" where it reads it so, `meal_types` as
 * a list or as comma text. The ingredient texts carry no length: the route
 * cuts them to 200/100/100 characters, and the app's forms have no limit there.
 * @param {{ replace: boolean }} options
 */
function recipeInput({ replace }) {
  return {
    required: true,
    description: 'JSON request body',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['title'],
          properties: {
            title: {
              type: 'string',
              maxLength: MAX_TITLE,
              description: `At most ${MAX_TITLE} characters as sent; empty after trimming spaces is refused.`,
            },
            notes: {
              type: ['string', 'null'],
              maxLength: MAX_TEXT,
              description: `Free text, at most ${MAX_TEXT} characters. \`null\` or \`""\` means none.${replace ? ' Left out, it is cleared.' : ''}`,
            },
            preparation: {
              type: ['string', 'null'],
              maxLength: MAX_PREPARATION,
              description: `How the dish is made: plain text, one step per line, no Markdown, at most ${MAX_PREPARATION} characters. \`null\` or \`""\` means none.${replace ? ' Left out, the stored value stays.' : ''}`,
            },
            recipe_url: {
              type: ['string', 'null'],
              maxLength: MAX_TEXT,
              description: `A link to the source, at most ${MAX_TEXT} characters; not checked as an address. \`null\` or \`""\` means none.${replace ? ' Left out, it is cleared.' : ''}`,
            },
            // Strict mode refuses a union type with `items`: one branch per shape.
            meal_types: {
              anyOf: [
                { type: 'array', maxItems: MAX_KEYS, items: { type: 'string' } },
                { type: 'string' },
                { type: 'null' },
              ],
              description: 'The meals the recipe suits (`breakfast`, `lunch`, `dinner`, `snack`), as a list or as comma-separated text. Unknown entries are dropped; an empty list or `""` means none. '
                + (replace ? 'Left out, the stored choice stays; `null` means all four.' : 'Left out or `null`, all four.'),
            },
            image_data: {
              type: ['string', 'null'],
              maxLength: MAX_RECIPE_IMAGE_LENGTH,
              description: `The recipe's own image as a data URL (PNG, JPEG, WebP or GIF in base64), at most ${MAX_RECIPE_IMAGE_LENGTH} characters; its content must match the declared type. Left out, the stored image stays; \`null\` or \`""\` removes it.`,
            },
            servings: {
              type: ['integer', 'null'],
              minimum: 1,
              maximum: 99,
              description: `How many portions the quantities are for, a whole number from 1 to 99; \`null\` means not stated.${replace ? ' Left out, the stored value stays.' : ''}`,
            },
            // The eight per-portion values (#1327), typed by the household.
            ...Object.fromEntries(RECIPE_NUTRITION_COLUMNS.map((column) => [column, {
              type: ['number', 'null'],
              minimum: 0,
              maximum: MAX_NUTRIENT,
              description: `Of ONE portion, as the household states it - never computed from ingredients. \`null\` means not stated and is not the same as 0.${replace ? ' Left out, the stored value stays.' : ''}`,
            }])),
            ingredients: {
              type: 'array',
              maxItems: MAX_INGREDIENTS,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'Trimmed and cut to 200 characters; a row without a name is skipped.' },
                  quantity: { type: ['string', 'null'], description: 'Free text such as "200 g", cut to 100 characters; `null` or `""` means none.' },
                  category: { type: ['string', 'null'], description: 'A shopping category name, cut to 100 characters; empty means `Sonstiges`.' },
                },
              },
              description: replace
                ? 'The whole ingredient list, a list of objects. Left out, the recipe has no ingredients afterwards: this is a full replace.'
                : 'The ingredient list, a list of objects; left out, the recipe has none.',
            },
          },
        },
      },
    },
  };
}

/**
 * POST /recipes/{id}/take-from-pantry (#3288). Its own function, so
 * recipesPaths() stays within the function length limit.
 */
function takeFromPantryPath() {
  return {
    post: op({
      summary: 'Take recipe ingredients out of the pantry',
      tag: 'Recipes',
      description: 'Reduces the pantry by the ingredients of this recipe, for the household that has just cooked it. An `Idempotency-Key` header makes a repeated request answer with the first take instead of taking again (the app sends one per attempt and keeps it while the outcome is unknown). Only ingredients with a confirmed pantry match (`PUT /recipes/{id}/ingredient-match`) are touched - nothing is matched by name. A match names a household product; the amount is taken from that product\'s batches, the one that expires first first (batches without a best-before date last, then the older row). '
        + 'An ingredient is taken when its quantity starts with a number (decimal, fraction such as `1/2` or `1 1/2`, or `½`) and its written unit fits the unit of the matched product: the same unit, one that converts (g/kg, ml/l, and `cl`/`dl` as ml), a common written form of one (`Gramm`, `Dosen`, `Stück`, `bottles` ...), or no unit at all for a counting unit (`pcs`, `pkg`, `can`, `bottle`, `jar`, `bag`). A grouped number such as `1,000` or `1.000` is ambiguous (a thousand or one) and is skipped as `no_amount`, as is an amount below 0.01 in the product\'s unit. '
        + 'A batch never goes below 0: when all batches together hold too little, they are set to 0 and the ingredient is marked `short: true`. Several ingredients matched to the same product are taken one after the other. '
        + 'The response lists `taken` (`name`, `pantry_product_id`, `pantry_product_name`, `quantity_taken` and `remaining` across all batches in the product\'s `unit`, `short`), `skipped` (`name`, `reason`: `not_matched`, `no_amount` or `unit_mismatch`) and `changes` (`pantry_item_id`, `quantity_taken` per batch), which `POST /api/v1/pantry/take/undo` takes back in one request; a take whose matched products hold more than ' + MAX_PANTRY_TAKE_CHANGES + ' batches in stock is refused with 400 `pantry_take_too_large` (`params.limit`) before anything is written, so that its `changes` always fit. '
        + 'An optional `quantities` array works as in `POST /recipes/{id}/to-shopping-list`: one text (or `null`) per ingredient replaces the stored quantities, so a recipe viewed for another number of servings takes the scaled amounts; `ingredientIds` is then required, and when it no longer matches the recipe nothing is taken and the answer is 409 `recipes_ingredients_changed` with the current recipe in `recipe`. '
        + 'Writes the pantry, so it requires write access to the `pantry` module in addition to `meals` (which owns `/recipes`) - a credential without it is refused with 403, for any body. Then the body is checked against the schema, before the recipe is looked up.',
      params: [idParam('id', RECIPE_ID)],
      stateChanging: true,
      requestBody: {
        required: false,
        description: 'JSON request body; left out, the stored quantities are taken.',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                quantities: {
                  type: 'array',
                  maxItems: MAX_INGREDIENTS,
                  items: { type: ['string', 'null'], maxLength: MAX_SHORT },
                  description: `One text (at most ${MAX_SHORT} characters) or \`null\` per ingredient, in the order of \`ingredientIds\`.`,
                },
                ingredientIds: {
                  type: 'array',
                  maxItems: MAX_INGREDIENTS,
                  items: { type: 'integer', minimum: 1 },
                  description: 'The ingredient row ids the quantities belong to; required with `quantities`, ignored without.',
                },
              },
            },
          },
        },
      },
      responses: {
        200: { description: 'Successful response' },
        400: { $ref: '#/components/responses/BadRequest' },
        401: { $ref: '#/components/responses/Unauthorized' },
        403: { $ref: '#/components/responses/Forbidden' },
        404: { description: 'No such recipe' },
        409: { description: 'The recipe\'s ingredients changed since `ingredientIds` were loaded; `recipe` carries the current recipe' },
        500: { $ref: '#/components/responses/InternalServerError' },
      },
    }),
  };
}

export function recipesPaths() {
  return withCaseReasons('recipes', CASE_REASONS, {
    '/api/v1/recipes': {
      get: op({ summary: 'List recipes', tag: 'Recipes', description: `${PANTRY_MATCH_FIELDS} They name a product and stock of the \`pantry\` module although this path belongs to \`meals\`, so all five ingredient fields and \`cookability\` are \`null\` for a member whose pantry access is \`none\` and for a token that carries no pantry scope - the ingredient itself stays, simply unmatched and without stock info. An ingredient also carries \`group_title\`, the heading of the group that starts with it, or \`null\`; only the sync of a recipe provider sets it, and a write ignores it.` }),
      post: op({
        summary: 'Create recipe',
        tag: 'Recipes',
        stateChanging: true,
        requestBody: recipeInput({ replace: false }),
        description: '`servings` (optional, a whole number from 1 to 99, or `null`) says how many portions the ingredient quantities are for; `null` means not stated. The app scales the quantities from it and never invents a number for a recipe that has none. '
          + 'A body outside the schema (a text field that is not text, `ingredients` that is not a list of objects, `servings` as text) answers 400 with `fields`. Unknown fields are ignored.',
        responses: CREATED,
      }),
    },
    '/api/v1/recipes/from-url': {
      post: withValidationRefusal(op({
        summary: 'Import a recipe draft from a web page (schema.org JSON-LD)',
        tag: 'Recipes',
        stateChanging: false,
        description: 'Fetches one web page once through the SSRF guard (private, loopback, link-local, and reserved addresses are refused) with strict limits on size (2 MB HTML, 5 MB image), timeout (10 s HTML, 8 s image), redirects (5), and content type (`text/html` or `application/xhtml+xml`). '
          + 'Extracts the first schema.org `Recipe` JSON-LD block (including inside `@graph`), mapping `name` to `title`, `recipeIngredient` to whole `ingredients[].name` lines with `quantity: null`, `recipeInstructions` (strings, `HowToStep`, `HowToSection`) to `preparation`, the best-effort fetched `image` (also one named by `@id` in the same document) to `image_data`, and the URL to `recipe_url`. '
          + '`recipeYield` becomes `servings` when it names one whole number of servings from 1 to 99, else `null`. `nutrition` holds the eight values of one portion (`energy_kcal` ... `fiber_g`, each a number or `null`), read only when `servingSize` names one portion and each value carries its unit; `salt_g` is `sodiumContent` times 2.5. '
          + 'Never writes to the database: returns draft data for review before saving with `POST /api/v1/recipes`, plus `duplicate` naming any existing recipe with the same source URL (or `null`) and `truncated`, the fields of which the page held more than was taken (`preparation`, `ingredients`; empty when nothing is missing). '
          + 'Returns 422 `recipes_import_no_recipe` when no `Recipe` block is found. Requires write access to the `meals` module.',
        requestBody: {
          required: true,
          description: 'JSON request body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['url'],
                properties: {
                  url: {
                    type: 'string',
                    maxLength: MAX_URL,
                    description: `Absolute http:// or https:// URL of the recipe page, at most ${MAX_URL} characters.`,
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Parsed recipe draft (not saved) plus optional `duplicate` match' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { description: 'More than 30 imports in 10 minutes for this account' },
          422: apiError('Page is not HTML, is too large, or contains no schema.org Recipe'),
          502: apiError('The remote website could not be reached or returned a non-2xx HTTP status'),
          504: apiError('Fetching the remote website timed out'),
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      })),
    },
    '/api/v1/recipes/{id}': {
      put: withValidationRefusal(op({
        summary: 'Update recipe',
        tag: 'Recipes',
        description: 'Replaces the recipe including its whole ingredient list - the ingredient rows are deleted and reinserted, so their ids change on every save. Confirmed pantry matches belong to the household and are keyed by the ingredient wording, not by a recipe or a row, so they survive that, and a save never deletes one: an ingredient renamed to a wording the household has confirmed elsewhere shows that match, and one renamed back shows its old one again. The response follows the same pantry-access rule as the list. `servings` behaves like the image: left out it stays as stored, `null` clears it, otherwise a whole number from 1 to 99. '
          + 'A full replace: only `title` is required, and `notes`, `recipe_url` and `ingredients` left out are cleared; `image_data`, `servings`, `meal_types` and the eight `nutrition_*` values left out stay. '
          + 'The body is checked against the schema before the recipe is looked up, so a malformed body for a missing or mirrored recipe answers 400, not 404 or 403.',
        params: [idParam('id', RECIPE_ID)],
        stateChanging: true,
        requestBody: recipeInput({ replace: true }),
      })),
      delete: op({ summary: 'Delete recipe', tag: 'Recipes', params: [idParam('id', RECIPE_ID)], stateChanging: true, responses: NO_CONTENT }),
    },
    '/api/v1/recipes/{id}/to-shopping-list': {
      post: op({
        summary: 'Transfer recipe ingredients to shopping list',
        tag: 'Recipes',
        description: 'An open (unchecked) item of the same name on the list - compared trimmed, with whitespace collapsed and case-insensitive - means the ingredient is skipped and counted in `skipped` instead of being added twice; rows of one name in one transfer become one item. This is the one rule of every kitchen path to the shopping list (recipe, meal, meal-plan import, pantry). Ingredient names marked as usually at home (#3792) are left out; when at least one is left out, `usual_skipped` carries their count. ' + 'An optional `quantities` array - one text (or `null`) per ingredient - replaces the stored quantities for this transfer, so a recipe viewed for another number of servings hands over the scaled amounts; names and categories stay the recipe\'s. With `quantities`, `ingredientIds` is required: the `id` of each ingredient as `GET /recipes` returned it, one per quantity in the same order; a missing or malformed list answers 400. Saving a recipe or syncing it from a provider recreates its ingredient rows, so when the ids no longer match the recipe as it is now, nothing is transferred and the answer is 409 `recipes_ingredients_changed` with the current recipe in `recipe`, instead of putting amounts on the wrong ingredients. Without `quantities` the stored amounts are used and `ingredientIds` is ignored (when sent it must still be a list of whole numbers from 1). ' + 'Creates shopping items, so it requires write access to the `shopping` module in addition to `meals` (which owns `/recipes`) - a credential scoped to the recipes alone is refused with 403, for any body. Then the body is checked against the schema (`listId` a whole number, `quantities` a list of texts or null, `ingredientIds` a list of whole numbers), before the recipe and the list are looked up.' + HANDOVER_LIMIT_NOTE,
        params: [idParam('id', RECIPE_ID)],
        stateChanging: true,
        requestBody: {
          required: true,
          description: 'JSON request body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['listId'],
                properties: {
                  listId: { type: 'integer', description: 'The shopping list to add to.' },
                  quantities: {
                    type: 'array',
                    maxItems: MAX_INGREDIENTS,
                    items: { type: ['string', 'null'], maxLength: MAX_SHORT },
                    description: `One text (at most ${MAX_SHORT} characters) or \`null\` per ingredient, in the order of \`ingredientIds\`.`,
                  },
                  ingredientIds: {
                    type: 'array',
                    maxItems: MAX_INGREDIENTS,
                    items: { type: 'integer', minimum: 1 },
                    description: 'The ingredient row ids the quantities belong to; required with `quantities`, ignored without.',
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Successful response' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'The recipe\'s ingredients changed since `ingredientIds` were loaded; `recipe` carries the current recipe' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/recipes/{id}/take-from-pantry': takeFromPantryPath(),
    '/api/v1/recipes/{id}/ingredient-match': {
      put: op({
        summary: 'Confirm which household product a recipe ingredient means',
        tag: 'Recipes',
        description: 'Stores the household\'s own confirmed statement that an ingredient wording means one product of its pantry, or clears it. Body: `{ name, pantryProductId }`. '
          + 'The statement belongs to the household, not to this recipe: it is keyed by the ingredient name compared trimmed, case-insensitive and with collapsed spaces, so every recipe with the same wording reads it, a later confirmation from any recipe replaces it, and clearing it clears it for every recipe. '
          + 'It names a product, not a batch, so using up or deleting a batch keeps it; deleting the product removes it. The ingredient has to be in this recipe: that is where the household confirms it. '
          + 'Nothing else in Yuvomi ever writes this link - no import, no recipe save, and no name similarity: a guessed identity would be a product catalogue built one inference at a time, which is declined (see #714). '
          + 'It requires write access to the `pantry` module in addition to `meals` (which owns `/recipes`) - a credential scoped to the recipes alone is refused with 403, for any body. '
          + 'Then the body is checked against the schema (`name` text of at most 200 characters, `pantryProductId` and `pantryItemId` each a whole number or null), before the recipe is looked up. '
          + 'With neither `pantryProductId` nor `pantryItemId` (left out or `null`) the match is cleared; with a number in both the answer is 400 `Send pantryProductId or pantryItemId, not both.`. '
          + '`pantryItemId` is deprecated and will be removed in the first minor release on or after 2027-04-01: it names a batch and confirms the product that batch belongs to. '
          + 'The answer carries `name` (the ingredient as written in this recipe), `ingredient_key` and the five match fields of `GET /recipes`. '
          + '404 when the recipe, the ingredient, the product or the batch does not exist.',
        params: [idParam('id', RECIPE_ID)],
        stateChanging: true,
        requestBody: {
          required: true,
          description: 'JSON request body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string', maxLength: MAX_TITLE, description: 'The ingredient as named in the recipe; compared trimmed, case-insensitive, with collapsed spaces.' },
                  pantryProductId: { type: ['integer', 'null'], description: 'The household product (`id` in `products` of `GET /api/v1/pantry`); `null` or left out, together with no `pantryItemId`, clears the match.' },
                  pantryItemId: { type: ['integer', 'null'], deprecated: true, description: 'Deprecated, removed in the first minor release on or after 2027-04-01: a pantry batch, which confirms the product it belongs to. Send `pantryProductId` instead; not together with it.' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Successful response' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'No such recipe, no such ingredient in it, or no such pantry product or batch' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/recipes/{id}/image': {
      get: withValidationRefusal(op({ summary: "Fetch a recipe's own uploaded image", tag: 'Recipes', params: [idParam('id', RECIPE_ID)], description: "Returns the image stored on the recipe itself, for recipes typed into Yuvomi rather than mirrored from a provider. It is a route and not a field on the recipe: the column holds a data URL of up to 5 MB, and shipping that with every row of a recipe list or a week of meals would dwarf the rest of the response for a 32-pixel preview. The lists carry a `has_own_image` flag instead. 404 when the recipe has no image of its own." })),
    },
    '/api/v1/recipes/{id}/provider-thumbnail': {
      get: op({
        summary: 'Fetch the image of an imported recipe',
        tag: 'Recipes',
        params: [
          idParam('id', RECIPE_ID),
          {
            name: 'v',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'The image version: `provider_updated_at` of the recipe (meal rows carry it as `recipe_image_version`). Keeps the address unique per version; the response is the same with or without it. Given at most once.',
          },
        ],
        description: 'Proxies the bytes from the recipe provider. A direct <img src> to the provider is not possible: its media route wants the same bearer token as every other endpoint, and that token must never reach the client. Same arrangement as the DMS preview proxy. '
          + 'The response carries `Cache-Control: private, no-cache` and an `ETag` derived from the image version, so a client revalidates on every use (through authentication and the module gate) and `If-None-Match` answers `304` without a request to the provider. Errors stay `no-store`.',
        responses: {
          200: {
            description: 'The image',
            content: {
              'image/png': { schema: { type: 'string', format: 'binary' } },
              'image/jpeg': { schema: { type: 'string', format: 'binary' } },
              'image/webp': { schema: { type: 'string', format: 'binary' } },
            },
          },
          304: { description: 'Unchanged since the given ETag; no request to the provider' },
          400: apiError('The recipe ID is not plain decimal digits, or `v` is given twice (`fields` names it, `reason: \'validation\'`)'),
          401: { $ref: '#/components/responses/Unauthorized' },
          404: apiError('Not an imported recipe, or no image at the provider'),
          415: apiError('The provider returned no image or a type outside PNG, JPEG and WebP'),
          502: apiError('The provider could not be reached'),
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  });
}

// #1909: die Faelle, die ein Nutzer erreicht, tragen einen `reason` neben dem
// englischen `error` - je Operation der Satz, der sie nennt.
const RECIPE_GONE = '`recipes_recipe_not_found` (404, the recipe does not exist - deleted, or removed by the sync with its recipe provider)';
const MIRRORED = '`recipe_mirrored` (403, the recipe comes from a connected recipe provider and is changed there)';
const SHOPPING_WRITE_REQUIRED = '`cross_module_access` (403, the caller has no write access to the shopping module - for API tokens a `shopping:write` scope)';
const PANTRY_WRITE_REQUIRED = '`cross_module_access` (403, the caller has no write access to the pantry module - for API tokens a `pantry:write` scope)';
const CASE_REASONS = {
  '/api/v1/recipes/from-url': {
    post: '`recipes_import_url_invalid` (400, missing, malformed, too long, or non-http(s) URL), '
      + '`recipes_import_blocked` (400, URL points to a private, loopback, link-local, or blocked address), '
      + '`recipes_import_no_recipe` (422, no schema.org Recipe block found on the page), '
      + '`recipes_import_not_html` (422, response Content-Type is not text/html or application/xhtml+xml), '
      + '`recipes_import_too_large` (422, HTML response exceeds the 2 MB limit), '
      + '`recipes_import_http_status` (502, remote site returned a non-2xx status; `params.status`), '
      + '`recipes_import_timeout` (504, fetching the remote page timed out), '
      + '`recipes_import_unreachable` (502, network, DNS, TLS, or redirect error)',
  },
  '/api/v1/recipes/{id}': { put: `${RECIPE_GONE}, ${MIRRORED}`, delete: `${RECIPE_GONE}, ${MIRRORED}` },
  '/api/v1/recipes/{id}/to-shopping-list': {
    post: `${RECIPE_GONE}, \`shopping_list_not_found\` (404, the chosen shopping list does not exist), \`recipes_ingredients_changed\` (409, the ingredients changed since \`ingredientIds\` were loaded; \`recipe\` carries the current recipe), ${SHOPPING_WRITE_REQUIRED}`,
  },
  '/api/v1/recipes/{id}/take-from-pantry': {
    post: `${RECIPE_GONE}, \`recipes_ingredients_changed\` (409, the ingredients changed since \`ingredientIds\` were loaded; \`recipe\` carries the current recipe), \`pantry_take_too_large\` (400, the matched products hold more than ${MAX_PANTRY_TAKE_CHANGES} batches in stock, so the undo would not fit into one request; \`params.limit\`, nothing is written), ${PANTRY_WRITE_REQUIRED}`,
  },
  '/api/v1/recipes/{id}/ingredient-match': {
    put: `${RECIPE_GONE}, \`recipes_ingredient_not_found\` (404, the recipe no longer has this ingredient), \`recipes_selected_pantry_item_not_found\` (404, the chosen pantry product, or the batch named by \`pantryItemId\`, does not exist), ${PANTRY_WRITE_REQUIRED}`,
  },
};
