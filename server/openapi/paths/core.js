import { op, jsonBody, stringPathParam, withValidationRefusal } from '../helpers.js';
import { accepting, TEXT_OR_TEXTS } from '../lenient-query.js';

/**
 * `?download=1` at both addresses of the OpenAPI document (#2810, group 13):
 * only `1` sets the download header, so only `1` is accepted. `0`, `true`, an
 * empty value or the key twice used to fall back silently to the inline
 * answer; now they are a 400.
 */
const DOWNLOAD_PARAM = {
  name: 'download',
  in: 'query',
  required: false,
  description: '`1` sends the document with `Content-Disposition: attachment` as `openapi.json`. Without the parameter it is answered inline. Any other value is a 400.',
  schema: { type: 'string', enum: ['1'] },
};

const CHANGELOG_RELEASES_PARAM = accepting({
  name: 'releases',
  in: 'query',
  required: false,
  description: '`0` leaves `data.releases` (the release notes) out of the answer. Without the parameter, or with any other value, they are in it.',
  schema: { type: 'string', enum: ['0'] },
}, TEXT_OR_TEXTS);

/** Too many requests to the feeds: one count of 30 per minute and address for all seven. */
const FEED_RATE_LIMITED = { description: 'More than 30 feed requests per minute from this address, counted across all seven feeds.' };

/** `/health` to `/api/v1/version`. */
function coreProbePaths() {
  return {
    '/health': {
      get: op({
        summary: 'Health check',
        tag: 'System',
        auth: false,
        responses: {
          200: {
            description: 'Service health status',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/HealthResponse' } } },
          },
        },
      }),
    },
    '/readyz': {
      get: op({
        summary: 'Readiness check',
        operationId: 'getReadiness',
        tag: 'System',
        auth: false,
        description: 'Whether this instance can serve right now. Unlike `/health`, which only says that the process answers and stays 200 during a restore, this answers 503 with a `reason` while a restore is running, the database connection is closed, the applied schema is behind this build, or the data directory is not writable. It does not write to the database. Point a load balancer or an uptime monitor here; keep a container healthcheck on `/health`, or the container is restarted in the middle of a restore.',
        responses: /** @type {any} */ ({
          200: {
            description: 'The instance is ready',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ReadinessResponse' } } },
          },
          503: {
            description: 'The instance is not ready; `reason` says why',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/NotReadyResponse' } } },
          },
        }),
      }),
    },
    '/api/v1/system/diagnostics': {
      get: op({
        summary: 'Get system diagnostics',
        operationId: 'getSystemDiagnostics',
        tag: 'System',
        admin: true,
        description: 'What this installation runs on, for a bug report or a look at the last backup: version, runtime, schema, sizes, backup status, readiness. Never a key, a path, a hostname, the value of an environment variable or anything about a member. A single value that cannot be read is `null` (`schema_version`: 0) and does not fail the answer. Not cached.',
        responses: /** @type {any} */ ({
          200: {
            description: 'Diagnostics of this installation',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SystemDiagnosticsResponse' } } },
          },
        }),
      }),
    },
    '/api/v1/version': {
      get: op({
        summary: 'Get application version',
        operationId: 'getVersion',
        tag: 'System',
        auth: false,
        description: 'Public bootstrap metadata for login/setup, including `product` and `client_api`, which let a client recognise an instance and tell whether it is new enough before anyone signs in. When a valid session or API token is supplied, the response also includes the exact app version and `max_upload_bytes`. A client probing an instance sends no credential: an invalid one answers 401.',
        responses: {
          200: {
            description: 'Application version',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/VersionResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
        },
      }),
    },
  };
}

/** `/api/v1/openapi.json` to `/docs`. */
function coreDocsPaths() {
  return {
    '/api/v1/openapi.json': {
      get: withValidationRefusal(op({
        summary: 'Get OpenAPI specification',
        tag: 'System',
        admin: true,
        description: 'Use `?download=1` to receive the OpenAPI document as a downloadable file; `download` takes no other value.',
        params: [DOWNLOAD_PARAM],
      })),
    },
    '/api/v1/changelog': {
      get: op({
        summary: 'Get release changelog',
        tag: 'System',
        description: 'Returns the current installed version, latest upstream release version, and sanitized release notes from the Yuvomi GitHub releases feed.',
        params: [CHANGELOG_RELEASES_PARAM],
      }),
    },
    '/openapi.json': {
      get: withValidationRefusal(op({
        summary: 'Get OpenAPI specification',
        tag: 'System',
        admin: true,
        description: 'Alias for `/api/v1/openapi.json`. Use `?download=1` to download the JSON file; `download` takes no other value.',
        params: [DOWNLOAD_PARAM],
      })),
    },
    '/docs': {
      get: op({
        summary: 'API documentation',
        tag: 'System',
        admin: true,
        responses: { 200: { description: 'API documentation response' } },
      }),
    },
  };
}

/** `/feed/calendar/{token}.ics` to `/feed/birthdays/{token}.ics`. */
function coreFeedPaths() {
  return {
    '/feed/calendar/{token}.ics': {
      get: op({
        summary: 'Download personal calendar ICS feed',
        tag: 'Calendar',
        auth: false,
        description: 'Token-protected read-only ICS feed generated by `/api/v1/calendar/feed/regenerate`. The URL token is the secret.',
        params: [stringPathParam('token', 'Calendar feed token')],
        responses: {
          200: {
            description: 'ICS calendar feed',
            content: {
              'text/calendar': {
                schema: { type: 'string' },
              },
            },
          },
          404: { description: 'Feed token not found' },
          429: FEED_RATE_LIMITED,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/feed/inventory-deadlines/{token}.ics': {
      get: op({
        summary: 'Download inventory deadlines ICS feed',
        tag: 'Inventory',
        auth: false,
        description: 'Token-protected read-only ICS feed of warranty end dates and tracked item dates, generated by `/api/v1/inventory/deadlines-feed/regenerate`. The URL token is the secret and belongs to one user, so it can be revoked individually; the feed content itself is household-wide.',
        params: [stringPathParam('token', 'Inventory deadlines feed token')],
        responses: {
          200: {
            description: 'ICS calendar feed',
            content: {
              'text/calendar': {
                schema: { type: 'string' },
              },
            },
          },
          404: { description: 'Feed token not found' },
          429: FEED_RATE_LIMITED,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/feed/cycle/{token}.ics': {
      get: op({
        summary: 'Download predicted-cycle ICS feed',
        tag: 'Health',
        auth: false,
        description: 'Token-protected read-only ICS feed of logged and predicted periods (plus ovulation/fertile window when tracked), generated by `/api/v1/health/cycle/feed/regenerate`. Unlike the inventory deadlines feed, the feed CONTENT is personal, not just the token - it reflects only the token owner\'s own cycle data, with no household aggregation.',
        params: [stringPathParam('token', 'Cycle feed token')],
        responses: {
          200: {
            description: 'ICS calendar feed',
            content: {
              'text/calendar': {
                schema: { type: 'string' },
              },
            },
          },
          404: { description: 'Feed token not found' },
          429: FEED_RATE_LIMITED,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/feed/waste/{token}.ics': {
      get: op({
        summary: 'Download waste collection ICS feed',
        tag: 'Waste',
        auth: false,
        description: 'Token-protected read-only ICS feed of upcoming (and recently past) waste pickups, generated by `/api/v1/waste/feed/regenerate`. The feed content is household-wide; the token is personal so it can be revoked individually. An optional type selection (set via `/api/v1/waste/feed/types`) filters the feed to the chosen collection types.',
        params: [stringPathParam('token', 'Waste feed token')],
        responses: {
          200: {
            description: 'ICS waste collection feed',
            content: {
              'text/calendar': {
                schema: { type: 'string' },
              },
            },
          },
          404: { description: 'Feed token not found' },
          429: FEED_RATE_LIMITED,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/feed/meals/{token}.ics': {
      get: op({
        summary: 'Download meal plan ICS feed',
        tag: 'Meals',
        auth: false,
        description: 'Token-protected read-only ICS feed of the planned meals from 30 days back to 365 days ahead, one event per meal - at its start time when it has one of its own, otherwise all-day - with cook, notes, ingredients, preparation and recipe link in the description. Generated by `/api/v1/meals/feed/regenerate`. Includes the upcoming occurrences of weekly meals; meal types hidden from the meal plan are left out. The feed content is household-wide; the token is personal so it can be revoked individually.',
        params: [stringPathParam('token', 'Meal plan feed token')],
        responses: {
          200: {
            description: 'ICS meal plan feed',
            content: {
              'text/calendar': {
                schema: { type: 'string' },
              },
            },
          },
          404: { description: 'Feed token not found' },
          429: FEED_RATE_LIMITED,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/feed/schedule/{token}.ics': {
      get: op({
        summary: 'Download personal schedule ICS feed',
        tag: 'Schedule',
        auth: false,
        description: 'Token-protected read-only ICS feed of the token owner\'s own resolved shift schedule, generated by `/api/v1/schedule/feed/regenerate`. Unlike the waste and inventory feeds, the feed CONTENT is personal - it reflects only the token owner\'s own shifts.',
        params: [stringPathParam('token', 'Schedule feed token')],
        responses: {
          200: {
            description: 'ICS schedule feed',
            content: {
              'text/calendar': {
                schema: { type: 'string' },
              },
            },
          },
          404: { description: 'Feed token not found' },
          429: FEED_RATE_LIMITED,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/feed/birthdays/{token}.ics': {
      get: op({
        summary: 'Download birthdays and name days ICS feed',
        tag: 'Birthdays',
        auth: false,
        description: 'Token-protected read-only ICS feed of all saved birthdays and name days, generated by `/api/v1/birthdays/feed/regenerate`. Includes all saved dated records regardless of reminder settings. The calendar feed has a separate "Include birthdays" toggle; subscribing to both feeds and disabling that toggle avoids duplicates.',
        params: [stringPathParam('token', 'Birthday feed token')],
        responses: {
          200: {
            description: 'ICS birthdays feed',
            content: {
              'text/calendar': {
                schema: { type: 'string' },
              },
            },
          },
          404: { description: 'Feed token not found' },
          429: FEED_RATE_LIMITED,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

/** `/mcp`. */
function coreMcpPaths() {
  return {
    '/mcp': {
      get: op({
        summary: 'MCP endpoint method hint',
        tag: 'MCP',
        description: 'Returns 405 JSON-RPC guidance; use POST for MCP JSON-RPC requests.',
        responses: {
          400: { description: 'Unsupported MCP-Protocol-Version header' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { description: 'Origin header of a foreign site' },
          405: { description: 'Method not allowed; use POST' },
        },
      }),
      delete: op({
        summary: 'MCP endpoint method hint for ending a session',
        tag: 'MCP',
        description: 'Returns 405 JSON-RPC guidance: the endpoint is stateless, there is no session to end.',
        responses: {
          400: { description: 'Unsupported MCP-Protocol-Version header' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { description: 'Origin header of a foreign site' },
          405: { description: 'Method not allowed; use POST' },
        },
      }),
      post: op({
        summary: 'Send MCP JSON-RPC request',
        tag: 'MCP',
        description: 'Stateless MCP Streamable HTTP endpoint. Intended for Bearer API-token authentication; session auth is also accepted by the shared auth middleware. While AI connections are switched on it also accepts the access token of a connected AI app, and a 401 carries `WWW-Authenticate` with the address of the protected-resource metadata (and `error="invalid_token"` if a Bearer value was sent). An Origin header must be the origin of BASE_URL or name the host of the request; an MCP-Protocol-Version header must name a supported version, except on `initialize`.',
        requestBody: jsonBody(null, 'JSON-RPC 2.0 request body'),
        responses: {
          200: { description: 'JSON-RPC response' },
          202: { description: 'JSON-RPC notification accepted' },
          400: { description: 'Invalid JSON-RPC request body, or unsupported MCP-Protocol-Version header' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { description: 'Origin header of a foreign site, or a connected AI app calls a tool whose scope it was not given (`WWW-Authenticate` with `error="insufficient_scope"` and the scopes to ask for)' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

export function corePaths() {
  return {
    ...coreProbePaths(),
    ...coreDocsPaths(),
    ...coreFeedPaths(),
    ...coreMcpPaths(),
  };
}
