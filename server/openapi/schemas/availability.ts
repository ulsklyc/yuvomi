/**
 * Module: OpenAPI component schemas - availability (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */

export const availabilitySchemas = {
  AvailabilityInput: {
    type: 'object',
    required: ['state', 'expires_at'],
    properties: {
      state: { type: 'string', enum: ['available', 'busy', 'do_not_disturb', 'away'] },
      note: { type: ['string', 'null'], maxLength: 200 },
      expires_at: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$', description: 'ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SSZ), must be in the future' },
    },
  },
};
