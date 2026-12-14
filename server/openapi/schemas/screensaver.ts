/**
 * Module: OpenAPI component schemas - screensaver (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */

export const screensaverSchemas = {
  // Checked by validateRequest() (#2810). Only what agrees with the route:
  // a field that is not text answered `immich_url_invalid` /
  // `immich_album_id_invalid` there too (it was read through String());
  // the URL scheme, the album UUID and the length after trimming stay the
  // route's, it trims and lets `""` clear a value. An API key over 1000
  // characters is `immich_api_key_invalid` on both sides (Ajv counts code
  // points, the route UTF-16 units, so the route keeps its own check).
  ScreensaverConfigInput: {
    type: 'object',
    description: 'Only the fields that are sent change. A field set by an environment variable is not read.',
    properties: {
      url: {
        type: 'string',
        maxLength: 2048,
        'x-reason': 'immich_url_invalid',
        description: 'The Immich server, `http://` or `https://`, at most 2048 characters. `""` clears it.',
      },
      albumId: {
        type: 'string',
        'x-reason': 'immich_album_id_invalid',
        description: 'The album to show, a UUID. `""` shows the whole library.',
      },
      apiKey: {
        type: 'string',
        maxLength: 1000,
        'x-reason': { maxLength: 'immich_api_key_invalid' },
        description: 'Write-only. At most 1000 characters; `""` keeps the stored key.',
      },
      clearApiKey: { type: 'boolean', description: '`true` removes the stored API key when no new one is sent.' },
    },
  },
};
