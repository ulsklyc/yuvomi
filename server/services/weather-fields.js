/**
 * Module: weather fields
 * Purpose: the bounds of the place search (GET /weather/geocode), read by the
 *          route and by its OpenAPI operation alike. Plain data without
 *          imports: server/openapi.js must load without node_modules.
 */

// Grenzen des Suchworts der Ortssuche, nach trim in UTF-16-Einheiten gezaehlt.
// Ein Zeichen liefert beim Anbieter nichts, also fragen wir ihn gar nicht erst.
export const GEOCODE_MIN_CHARS = 2;
export const GEOCODE_MAX_CHARS = 100;
