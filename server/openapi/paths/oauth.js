import { AI_SCOPE_MODULES } from '../../scopes.js';
import { idParam, op, stringPathParam, withCaseReasons } from '../helpers.js';

const TAG = 'AI connections';
const BROWSER = 'Only with a signed-in browser session, never with an API token or a signed-in device.';
const OFF = `${BROWSER} While AI app connections are switched off, or \`BASE_URL\` is no https origin, this address answers 404 like an unknown one.`;
const ALWAYS = `${BROWSER} Answers whether AI app connections are switched on or off.`;

const requestIdParam = stringPathParam('id', 'Id of the request, from `/connect?request=<id>`.', '^[A-Za-z0-9_-]{16,64}$');

/** @param {Record<string, unknown>} schema @param {string} [description] */
const answer = (schema, description = 'Successful response') => ({
  description,
  content: { 'application/json': { schema: { type: 'object', required: ['data'], properties: { data: schema } } } },
});
const time = { type: 'string', format: 'date-time' };
const refusals = {
  400: { $ref: '#/components/responses/BadRequest' },
  401: { $ref: '#/components/responses/Unauthorized' },
  403: { $ref: '#/components/responses/Forbidden' },
  500: { $ref: '#/components/responses/InternalServerError' },
};
const endedId = { type: 'object', required: ['id'], properties: { id: { type: 'integer' } } };
/** @param {string} description */
const levels = (description) => ({
  type: 'object',
  description,
  propertyNames: { enum: [...AI_SCOPE_MODULES] },
  additionalProperties: { type: 'string', enum: ['read', 'write'] },
});
const app = {
  type: 'object',
  required: ['name', 'host'],
  properties: {
    name: { type: 'string', description: 'What the app calls itself. Nobody checked it: show it together with `host`.' },
    host: { type: ['string', 'null'], description: 'Where the app describes itself; `null` for one an administrator registered.' },
  },
};

function requestPaths() {
  return {
    '/api/v1/oauth/requests/{id}': {
      get: op({
        summary: 'Read what an AI app asks for',
        tag: TAG,
        params: [requestIdParam],
        description: `${OFF} Reads a request opened at \`/oauth/authorize\`, only in the browser it was opened in (a signed cookie carries the same id). A request of another browser, an answered and an expired one answer 404. \`grantable\` is what of \`requested\` the signed-in person may give right now.`,
        responses: {
          200: answer({
            type: 'object',
            required: ['id', 'app', 'redirect_host', 'loopback', 'requested', 'grantable', 'person'],
            properties: {
              id: { type: 'string' },
              app,
              redirect_host: { type: 'string', description: 'Where the answer goes.' },
              loopback: { type: 'boolean', description: 'The answer goes to a program on this very computer.' },
              requested: levels('Module -> level the app asks for.'),
              grantable: levels('Module -> highest level this person can give. A module that is missing cannot be given.'),
              person: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' } } },
            },
          }),
          ...refusals,
          404: { description: 'No open request with this id in this browser' },
        },
      }),
    },
    '/api/v1/oauth/requests/{id}/decision': {
      post: op({
        summary: 'Agree to or refuse the request of an AI app',
        tag: TAG,
        stateChanging: true,
        params: [requestIdParam],
        requestBody: {
          required: true,
          description: 'JSON request body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['decision', 'person_id'],
                additionalProperties: false,
                properties: {
                  decision: { type: 'string', enum: ['approve', 'refuse'] },
                  person_id: { type: 'integer', description: 'The `person.id` the request was read with. If another account is signed in by now, nothing is decided.' },
                  modules: levels('Module -> level, for `approve`. What was not asked for or is not within the rights of the person is left out.'),
                },
              },
            },
          },
        },
        description: `${OFF} Counts once. Go to \`redirect_to\` afterwards: always a path under \`/oauth/\`, from there the browser returns to the app. A refusal also works while the app cannot be reached.`,
        responses: {
          200: answer({
            type: 'object',
            required: ['status', 'redirect_to'],
            properties: { status: { type: 'string', enum: ['approved', 'refused'] }, redirect_to: { type: 'string' } },
          }),
          ...refusals,
          404: { description: 'No open request with this id in this browser' },
          409: { description: 'Nothing was decided; the reason says why' },
        },
      }),
    },
  };
}

function connectionPaths() {
  return {
    '/api/v1/oauth/connections': {
      get: op({
        summary: 'List connected AI apps',
        tag: TAG,
        description: `${ALWAYS} \`own\` holds the connections of the signed-in person. \`others\` holds person and app for the connections of the other members, never what the app may do; \`id\` is only there for an administrator. An account that is no household member gets two empty lists. A connection is left out once it ended, is over or holds no code or token that can still be used.`,
        responses: {
          200: answer({
            type: 'object',
            required: ['own', 'others', 'may_connect', 'paused', 'mcp_url'],
            properties: {
              may_connect: { type: 'boolean', description: 'This account may connect an AI app right now.' },
              paused: { type: 'boolean', description: 'AI apps cannot connect in this household at the moment; the connections stay, but do nothing.' },
              mcp_url: { type: ['string', 'null'], description: 'The address to enter in the AI app; `null` while paused.' },
              own: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['id', 'app', 'redirect_host', 'scopes', 'created_at', 'last_used_at'],
                  properties: {
                    id: { type: 'integer' },
                    app,
                    redirect_host: { type: 'string' },
                    scopes: { type: 'array', items: { type: 'string' }, description: '`module:read` and `module:write`.' },
                    created_at: time,
                    last_used_at: { type: ['string', 'null'], format: 'date-time' },
                  },
                },
              },
              others: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['person', 'app'],
                  properties: {
                    id: { type: 'integer', description: 'Only for an administrator.' },
                    person: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' } } },
                    app,
                  },
                },
              },
            },
          }),
          401: refusals[401],
          403: refusals[403],
          500: refusals[500],
        },
      }),
      delete: op({
        summary: 'End the connections of all AI apps',
        tag: TAG,
        admin: true,
        stateChanging: true,
        description: `${ALWAYS} Ends every connection of the household. The apps registered by hand stay registered. \`ended\` counts the connections that could still be used.`,
        responses: {
          200: answer({ type: 'object', required: ['ended'], properties: { ended: { type: 'integer' } } }, 'Every connection is ended'),
          401: refusals[401],
          500: refusals[500],
        },
      }),
    },
    '/api/v1/oauth/status': {
      get: op({
        summary: 'Read the state of the AI app connections',
        tag: TAG,
        admin: true,
        description: ALWAYS,
        responses: {
          200: answer({
            type: 'object',
            required: ['enabled', 'blocked_reason', 'active_connections'],
            properties: {
              enabled: { type: 'boolean', description: 'The household switch `ai_connect_enabled`.' },
              blocked_reason: {
                type: ['string', 'null'],
                enum: ['base_url_missing', 'base_url_not_https', 'base_url_not_origin', null],
                description: 'Why AI apps cannot connect although the switch may be on: `BASE_URL` is not set, does not start with https, or is more than an origin.',
              },
              active_connections: { type: 'integer', description: 'How many connections act while the switch is on: not over, with a usable code or token, of a person who may use AI apps, and with a shared module that person still reaches.' },
            },
          }),
          401: refusals[401],
          500: refusals[500],
        },
      }),
    },
    '/api/v1/oauth/connections/{id}': {
      delete: op({
        summary: 'End the connection of an AI app',
        tag: TAG,
        stateChanging: true,
        params: [idParam('id', 'Connection ID')],
        description: `${ALWAYS} Ends one's own connection, or any as an administrator. The tokens of the app stop working at once. A connection of somebody else answers a member like one that does not exist.`,
        responses: { 200: answer(endedId, 'The connection is ended'), ...refusals, 404: { description: 'No such connection for this person, or ended before' } },
      }),
    },
  };
}

function clientPaths() {
  return {
    '/api/v1/oauth/clients': {
      get: op({
        summary: 'List AI apps registered by hand',
        tag: TAG,
        admin: true,
        description: `${OFF} Newest first, revoked ones included, never a secret.`,
        responses: {
          200: answer({
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'client_id', 'name', 'redirect_uris', 'auth_method', 'created_by', 'created_at', 'revoked_at'],
              properties: {
                id: { type: 'integer' },
                client_id: { type: 'string' },
                name: { type: 'string' },
                redirect_uris: { type: 'array', items: { type: 'string' } },
                auth_method: { type: 'string', enum: ['none', 'client_secret_basic', 'client_secret_post'] },
                created_by: { type: ['integer', 'null'] },
                created_at: time,
                revoked_at: { type: ['string', 'null'], format: 'date-time' },
              },
            },
          }),
          401: refusals[401],
          500: refusals[500],
        },
      }),
      post: op({
        summary: 'Register an AI app by hand',
        tag: TAG,
        admin: true,
        stateChanging: true,
        requestBody: {
          required: true,
          description: 'JSON request body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'redirect_uris', 'auth_method'],
                additionalProperties: false,
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 120 },
                  redirect_uris: {
                    type: 'array', minItems: 1, maxItems: 10,
                    items: { type: 'string', maxLength: 2000 },
                    description: 'Exact addresses the app may be answered at: https, or http to `localhost`, `127.0.0.1` or `[::1]`. No fragment, no user info.',
                  },
                  auth_method: { type: 'string', enum: ['none', 'client_secret_basic', 'client_secret_post'], description: '`none` for an app that cannot keep a secret.' },
                },
              },
            },
          },
        },
        description: `${OFF} For an app that does not describe itself at an address of its own. **The secret is in this answer and is never shown again.** It is therefore not kept for a repeated request with the same \`Idempotency-Key\`: a repeat registers a second app.`,
        responses: {
          201: answer({
            type: 'object',
            required: ['id', 'client_id', 'client_secret'],
            properties: {
              id: { type: 'integer' }, client_id: { type: 'string' },
              client_secret: { type: ['string', 'null'], description: '`null` with `auth_method: "none"`.' },
            },
          }, 'The app is registered'),
          400: refusals[400],
          401: refusals[401],
          500: refusals[500],
        },
      }),
    },
    '/api/v1/oauth/clients/{id}': {
      delete: op({
        summary: 'Revoke an AI app registered by hand',
        tag: TAG,
        admin: true,
        stateChanging: true,
        params: [idParam('id', 'ID of the registered app')],
        description: `${OFF} Ends every connection made with it. The row stays, so the revocation stays on record.`,
        responses: { 200: answer(endedId, 'The app is revoked'), 400: refusals[400], 401: refusals[401], 500: refusals[500], 404: { description: 'No such app, or revoked before' } },
      }),
    },
  };
}

const GONE = '`ai_request_not_found` (404, the request is answered, expired or was opened in another browser)';
const NOT_ALLOWED = '`ai_connect_not_allowed` (403, this account may not connect AI apps)';
const CASE_REASONS = {
  '/api/v1/oauth/requests/{id}': { get: `${GONE}, ${NOT_ALLOWED}` },
  '/api/v1/oauth/requests/{id}/decision': {
    post: `${GONE}, ${NOT_ALLOWED}, `
      + '`ai_connect_account_changed` (409, another account is signed in than the one the request was read with), '
      + '`ai_connect_nothing_granted` (409, nothing of the choice can be shared), '
      + '`ai_connect_app_unreachable` (409, the description of the app could not be loaded; the request stays open)',
  },
  '/api/v1/oauth/connections/{id}': { delete: '`ai_connection_not_found` (404, no such connection for this person)' },
  '/api/v1/oauth/clients': {
    post: '`ai_client_name_required` (400, the name is empty), `ai_client_redirect_uri_invalid` (400, an address is neither https nor http to this computer)',
  },
  '/api/v1/oauth/clients/{id}': { delete: '`ai_client_not_found` (404, no such app, or revoked before)' },
};

export function oauthPaths() {
  return withCaseReasons('oauth', CASE_REASONS, { ...requestPaths(), ...connectionPaths(), ...clientPaths() });
}
