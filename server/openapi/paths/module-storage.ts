/**
 * Module: OpenAPI paths - settings storage of third-party modules (#4279)
 * Purpose: the operations of server/routes/module-storage.ts, composed into the
 *          document by server/openapi/paths/index.js.
 */

import { jsonBody, op, stringPathParam } from '../helpers.js';

type Response = Record<string, unknown>;

const STORAGE_ID = stringPathParam('id', 'Module ID');
const STORAGE_KEY = stringPathParam('key', 'Name of the value: 1 to 64 letters, digits, `.`, `_` and `-`, starting with a letter or digit', '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$');
const STORAGE_NOTE = 'Only for an enabled module that declares `"capabilities": { "storage": true }` in module.json; otherwise 404 `module_storage_unavailable`. One set of values per account and module: a request reaches only the values of its own account, also as an administrator. The right is `ext:<module-id>` for members and for token scopes: `read` reads, `write` writes.';
const apiError = () => ({ 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } });

function storageResponses(success: Response, extra: Record<number, Response> = {}) {
  return {
    200: success,
    400: { $ref: '#/components/responses/BadRequest' },
    401: { $ref: '#/components/responses/Unauthorized' },
    403: { description: 'No access to this module (`module_access_denied`), only read access (`module_read_only`), or the token scope does not cover it', content: apiError() },
    404: { description: 'The module has no storage, is disabled or is not installed (`module_storage_unavailable`)', content: apiError() },
    500: { $ref: '#/components/responses/InternalServerError' },
    ...extra,
  };
}

const storageEntry = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ModuleStorageEntryResponse' } } },
});

const storageDeleted = (description: string, deleted: { type: string }) => ({
  description,
  content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'object', properties: { deleted }, required: ['deleted'] } }, required: ['data'] } } },
});

export function moduleStoragePaths() {
  return {
    '/api/v1/extensions/{id}/storage': {
      get: op({
        summary: 'Read all values a module stored for the calling account',
        tag: 'Modules',
        description: `${STORAGE_NOTE} Without stored values \`data\` is an empty object, so this is also the way to find out whether the server has a storage at all: a version without it answers 404 without a \`reason\`.`,
        params: [STORAGE_ID],
        responses: storageResponses({
          description: 'Key -> value',
          content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'object', additionalProperties: true } }, required: ['data'] } } },
        }),
      }),
      delete: op({
        summary: 'Delete the values a module stored for every account',
        tag: 'Modules',
        admin: true,
        stateChanging: true,
        description: `Resets a module for the household. The values themselves are not shown. ${STORAGE_NOTE}`,
        params: [STORAGE_ID],
        responses: storageResponses(
          storageDeleted('Deleted; `deleted` is the number of values', { type: 'integer' }),
        ),
      }),
    },
    '/api/v1/extensions/{id}/storage/{key}': {
      get: op({
        summary: 'Read one value a module stored for the calling account',
        tag: 'Modules',
        description: STORAGE_NOTE,
        params: [STORAGE_ID, STORAGE_KEY],
        responses: storageResponses(storageEntry('The stored value'), {
          404: { description: 'Nothing is stored under this key (`module_storage_key_not_found`), or the module has no storage, is disabled or is not installed (`module_storage_unavailable`)', content: apiError() },
        }),
      }),
      put: op({
        summary: 'Store one value of a module for the calling account',
        tag: 'Modules',
        stateChanging: true,
        description: `Creates the value or replaces it as a whole. At most 16 KB per value and 64 KB per module and account, counted in UTF-8 bytes of the JSON text; the names of the keys count towards the 64 KB. Not for secrets: the browser code of the module reads every value. ${STORAGE_NOTE}`,
        params: [STORAGE_ID, STORAGE_KEY],
        requestBody: jsonBody('#/components/schemas/ModuleStorageWriteRequest'),
        responses: storageResponses(storageEntry('The value as stored'), {
          413: { description: 'The value is larger than 16 KB (`module_storage_value_too_large`), or the values of this module would exceed 64 KB for this account (`module_storage_full`). Nothing was changed.', content: apiError() },
        }),
      }),
      delete: op({
        summary: 'Delete one value a module stored for the calling account',
        tag: 'Modules',
        stateChanging: true,
        description: STORAGE_NOTE,
        params: [STORAGE_ID, STORAGE_KEY],
        responses: storageResponses(
          storageDeleted('Done; `deleted` is false when nothing was stored under the key', { type: 'boolean' }),
        ),
      }),
    },
  };
}
