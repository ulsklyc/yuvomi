/**
 * Modul: Test-Infrastruktur - die Testtuer der Schichtplan-Seite.
 * Zweck: Die Renderer der Seite geben Markup als String zurueck; die Suiten, die
 *        nur zeichnen lassen, holen sie hier.
 * Laden: nur ueber test/test-browser-loader.mjs (die .ts-Teile).
 */
const { __test } = await import('../public/pages/schedule/index.ts');

export const scheduleDoor = __test;
