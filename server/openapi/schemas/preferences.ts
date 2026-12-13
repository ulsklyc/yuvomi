/**
 * Module: OpenAPI component schemas - preferences (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */

export const preferencesSchemas = {
  // Group 11b (#2810): the preferences and push bodies.
  PreferencesUpdateInput: {
    type: 'object',
    // No properties here (decision 9): the settings registry
    // (server/settings/registry.ts) is the one place that knows every
    // field, its shape, its range and who may write it. A second copy
    // here would drift, and checking a field before the registry would
    // answer 400 where the registry answers 403 to a member.
    additionalProperties: true,
    description: 'A patch of preferences, validated per field by the settings registry: every key the route knows is checked for shape, range and write right, unknown and read-only keys are ignored, and the first refused field answers 400 or 403 with nothing of the patch written.',
  },
};
