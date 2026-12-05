/**
 * Module: lenient query parameters (#3035)
 * Purpose: a query parameter whose route promises to read an unknown, empty
 *          or repeated value as its default documents in `schema` what a
 *          client should send - the enum, the bounds, the format a generated
 *          client and the MCP bridge (get_api_operation) read - and names in
 *          `x-accepts` the schema validateRequest() checks in its place
 *          (server/api/validate-request.ts). The two never drift apart
 *          silently: test:openapi-ajv holds that every `x-accepts` compiles,
 *          documents less than its `schema` and takes every value `schema`
 *          names.
 *          Plain data without imports: server/openapi.js must load without
 *          node_modules.
 */

/** One value, read as text. */
export const TEXT = { type: 'string' };

/** One value that may come repeated (Express makes a list of it), read as text. */
export const TEXT_OR_TEXTS = { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] };

/** A repeatable value, each read as text. */
export const TEXTS = { type: 'array', items: { type: 'string' } };

/**
 * The parameter with `x-accepts` beside its documented `schema`.
 * @template {Record<string, unknown>} P
 * @param {P} parameter
 * @param {Record<string, unknown>} accepts
 * @returns {P & { 'x-accepts': Record<string, unknown> }}
 */
export function accepting(parameter, accepts) {
  return { ...parameter, 'x-accepts': accepts };
}
