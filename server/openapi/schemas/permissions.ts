/**
 * Module: OpenAPI component schemas - permissions (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */

export const permissionsSchemas = {
  PermissionsInput: {
    type: 'object',
    description: 'The keys are the ids of the permission catalog (`GET /api/v1/permissions/catalog`); an unknown key answers 400.',
    properties: {
      modules: { type: 'object', additionalProperties: { type: 'string', enum: ['none', 'read', 'write'] }, description: 'Module key -> access level.' },
      widgets: { type: 'object', additionalProperties: { type: 'string', enum: ['none', 'allow'] }, description: 'Widget id -> `none` or `allow`.' },
      capabilities: { type: 'object', additionalProperties: { type: 'string', enum: ['none', 'allow'] }, description: 'Capability key -> `none` or `allow`. Present (even empty), it replaces the capability rows.' },
    },
  },
  ClientPermissions: {
    type: 'object',
    description: 'The resolved rights of the account, for hiding what it cannot reach. The server enforces them either way. A device is an ordinary member here, also for an administrator.',
    properties: {
      admin: { type: 'boolean' },
      modules: {
        type: 'object',
        description: 'Per module key. Extension modules bring their own keys.',
        additionalProperties: { type: 'string', enum: ['none', 'read', 'write'] },
      },
      widgets: {
        type: 'object',
        description: 'Per dashboard widget id.',
        additionalProperties: { type: 'string', enum: ['none', 'allow'] },
      },
      capabilities: {
        type: 'object',
        description: 'Per capability key.',
        additionalProperties: { type: 'string', enum: ['none', 'allow'] },
      },
    },
    required: ['admin', 'modules', 'widgets', 'capabilities'],
  },
};
