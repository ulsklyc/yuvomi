import { DEFAULT_LOCALE, getSupportedLocales } from '../utils/i18n.js';
import { TEXT } from './lenient-query.js';

function authSecurity() {
  return [{ bearerAuth: [] }, { apiKeyAuth: [] }, { cookieAuth: [] }];
}

function csrfHeaderParam() {
  return {
    name: 'X-CSRF-Token',
    in: 'header',
    required: false,
    description: 'Required for state-changing requests when using session/cookie authentication. Not required for API-token authentication.',
    schema: { type: 'string' },
  };
}

/**
 * Retry-Sicherheit fuer POST (#822). Steht als EIN Helfer hier und wird in
 * `buildOpenApiSpec` ueber alle POST-Operationen gelegt, statt an jeder
 * einzelnen wiederholt zu werden: die Middleware gilt fuer den ganzen
 * `/api/v1`-Namensraum, und eine handgepflegte Liste davon waere schon beim
 * naechsten neuen Endpoint unvollstaendig.
 */
function idempotencyHeaderParam() {
  return {
    name: 'Idempotency-Key',
    in: 'header',
    required: false,
    description: 'Optional client-generated key (printable ASCII, max 255 chars) that makes this POST retry-safe. Repeating the request with the same key and the same body returns the original response with `Idempotent-Replayed: true` instead of creating a second record. Reusing a key for a different body, or retrying while the first attempt is still running, answers 409. Keys are stored for 24 hours and survive a restart.',
    schema: { type: 'string', maxLength: 255 },
  };
}

// Belege gehoeren dem Dokumente-Modul (#1358, server/services/document-links.js):
// ein Text je Richtung, damit Budget, Ausgaben und Inventar dasselbe sagen.
const DOCUMENT_LINKS_READ_NOTE = 'Linked documents follow the Documents module: a document the caller cannot see is left out, and '
  + 'without access to the Documents module (for API tokens a `documents:read` scope) `attachments` is `null` - neither the documents '
  + 'nor their number are told, and a record with receipts looks the same as one without.';

const BUDGET_LINKS_READ_NOTE = 'Linked budget entries follow the Budget module: without access to it (for API tokens a '
  + '`budget:read` scope) `linked_entries` is empty and `linked_entries_total` is 0, and any request that looks up a budget entry '
  + 'answers 404 as for an unknown one. A linked entry on an account in another currency carries `currency`; the totals '
  + 'are then in the household currency, and `linked_entries_conversion` (`conversion` in the history) says what was converted '
  + 'or left out, as `conversion` of `GET /api/v1/budget/summary`.';

const DOCUMENT_LINK_REFUSAL = 'Linking a document needs access to the Documents module (for API tokens a `documents:read` scope). '
  + 'Without it, any document id - a stored one, a visible one or one that does not exist - is refused with this same 403, before any '
  + 'visibility or deletion check. An empty list or leaving the field out is not a link and changes nothing.';

/**
 * Haengt an jede Operation in `caseReasons` den Satz, welche `reason`-Werte
 * eine Absage dort traegt (#1909). EIN Helfer fuer alle Pfad-Dateien (#2002):
 * vorher stand er als Kopie in jeder, und die naechste Scheibe haette die
 * naechste angelegt. Dass jeder gesendete Grund an seiner Operation steht,
 * haelt test:openapi-reasons gegen die echten Routen.
 *
 * `caseReasons` ist `{ '<pfad>': { '<methode>': '<Satz ueber die Gruende>' } }`.
 * Eine Operation, die `paths` nicht kennt, ist ein Tippfehler im Pfad und
 * bricht den Aufbau der Spec ab, statt still nichts zu dokumentieren.
 */
function withCaseReasons(module, caseReasons, paths) {
  for (const [path, operations] of Object.entries(caseReasons)) {
    for (const [method, reasons] of Object.entries(operations)) {
      const operation = paths[path]?.[method];
      if (!operation) throw new Error(`openapi ${module}: ${method} ${path} is not documented`);
      const note = `A refusal a user can reach carries a \`reason\` next to \`error\` (#1909): ${reasons}.`;
      operation.description = operation.description ? `${operation.description}\n\n${note}` : note;
    }
  }
  return paths;
}

function jsonBody(schemaRef, description = 'JSON request body') {
  return {
    required: true,
    description,
    content: {
      'application/json': {
        schema: schemaRef ? { $ref: schemaRef } : { type: 'object', additionalProperties: true },
      },
    },
  };
}

/**
 * One operation of the document. Parameters, request body and responses are
 * plain OpenAPI objects; the type only says so, so that a path file can hand
 * them in without the checker reading `[]` and `null` as their only shape.
 * @param {{
 *   summary: string, operationId?: string, tag: string, description?: string,
 *   auth?: boolean, admin?: boolean, params?: Array<Record<string, unknown>>,
 *   requestBody?: Record<string, unknown> | null, responses?: Record<string, unknown> | null,
 *   stateChanging?: boolean, documentDeleteConflict?: boolean, documentLinkRefusal?: boolean,
 * }} options
 * @returns {Record<string, any> & { responses: Record<string, unknown> }}
 */
function op({
  summary,
  operationId,
  tag,
  description,
  auth = true,
  admin = false,
  params = [],
  requestBody = null,
  responses = null,
  stateChanging = false,
  documentDeleteConflict = false,
  documentLinkRefusal = false,
}) {
  /** @type {Record<string, any> & { responses: Record<string, unknown> }} */
  const operation = {
    tags: [tag],
    summary,
    ...(operationId ? { operationId } : {}),
    responses: responses ?? {
      200: { description: 'Successful response' },
      401: { $ref: '#/components/responses/Unauthorized' },
      500: { $ref: '#/components/responses/InternalServerError' },
    },
  };

  if (description) operation.description = description;
  if (auth) operation.security = authSecurity();
  if (admin) {
    operation.description = `${operation.description ? `${operation.description}\n\n` : ''}Admin-only endpoint.`;
    operation.responses[403] = { $ref: '#/components/responses/Forbidden' };
  }
  if (documentDeleteConflict) {
    operation.responses[409] = {
      description: 'A requested document is being deleted. Retry after the operation finishes. The response body reason is `DOCUMENT_DELETE_IN_PROGRESS`.',
    };
  }
  if (documentLinkRefusal) {
    operation.responses[403] = { description: DOCUMENT_LINK_REFUSAL };
  }
  if (params.length || stateChanging) {
    operation.parameters = [...params];
    if (stateChanging) operation.parameters.push(csrfHeaderParam());
  }
  if (requestBody) operation.requestBody = requestBody;
  return operation;
}

/**
 * An operation of `op()` that also answers the 400 of validateRequest() (#2810):
 * a path parameter or body outside its schema, with `reason: 'validation'`.
 * For operations that keep the default answers of `op()` otherwise.
 * @template {{ responses: Record<string, unknown> }} T
 * @param {T} operation
 * @returns {T}
 */
function withValidationRefusal(operation) {
  operation.responses[400] = { $ref: '#/components/responses/BadRequest' };
  return operation;
}

/**
 * Upper bound of a numeric path id (#2810): Number.MAX_SAFE_INTEGER. Above it
 * a JavaScript number no longer holds every integer, so the id a handler reads
 * is not the one the client sent. No lower bound: `0` and a negative id stay
 * the route's own answer.
 */
const MAX_PATH_ID = 9007199254740991;

function idParam(name = 'id', description = 'Resource ID') {
  return {
    name,
    in: 'path',
    required: true,
    description,
    schema: { type: 'integer', maximum: MAX_PATH_ID },
  };
}

/**
 * A path parameter that is text, optionally held to a `pattern` (#2810,
 * group 11b: the country and region codes of the holiday routes).
 * @param {string} name @param {string} description @param {string} [pattern]
 */
function stringPathParam(name, description, pattern) {
  return {
    name,
    in: 'path',
    required: true,
    description,
    schema: pattern ? { type: 'string', pattern } : { type: 'string' },
  };
}

// Die Werte kommen aus den Locale-Dateien (getSupportedLocales), dieselbe Quelle,
// aus der die Route ihren `lang` aufloest. Bis #1523 stand hier eine Liste mit
// 15 Codes, und jede spaeter hinzugekommene Sprache war als ungueltig
// dokumentiert, obwohl die Route sie bediente.
//
// `fallback` sagt, was ohne brauchbares `lang` gilt, denn das ist je Route
// verschieden: 'household' fuer die Budget-Kategorien (#1859, die Sprache des
// Haushalts - ein fester `default` waere dort gelogen, er haengt an einer
// Einstellung), sonst Englisch.
function langParam({ fallback = 'default' } = {}) {
  const locales = getSupportedLocales();
  const supported = `Language code for localized labels. Supported values: ${locales.join(', ')}.`;
  if (fallback === 'household') {
    return {
      name: 'lang',
      in: 'query',
      required: false,
      description: `${supported} Without it, or with a value that is not supported, the labels come in the household language (the \`language\` preference, else derived from \`region\`, else ${DEFAULT_LOCALE}). The response names the language it used in \`lang\`.`,
      // The enum is documentation only (#3035): the tolerance this
      // description promises (#1859) checks `x-accepts`.
      schema: { type: 'string', enum: locales },
      'x-accepts': TEXT,
    };
  }
  return {
    name: 'lang',
    in: 'query',
    required: false,
    description: `${supported} Defaults to ${DEFAULT_LOCALE}; a value that is not supported falls back to ${DEFAULT_LOCALE} as well.`,
    // The enum is documentation only (#3035): the holiday route promises
    // English for an unsupported value (#1723), so it checks `x-accepts`.
    schema: { type: 'string', enum: locales, default: DEFAULT_LOCALE },
    'x-accepts': TEXT,
  };
}

export {
  authSecurity, csrfHeaderParam, idempotencyHeaderParam, jsonBody, op, idParam, stringPathParam, langParam,
  withCaseReasons, DOCUMENT_LINKS_READ_NOTE, DOCUMENT_LINK_REFUSAL, BUDGET_LINKS_READ_NOTE,
  withValidationRefusal,
};
