/**
 * Modul: Test-Infrastruktur - die Testtuer der Schichtplan-Seite, ihre Renderer als Markup.
 * Zweck: Seit Schichtplan PR 2c (Phase 4) zeichnen die Renderer der Seite lit-html-
 *        Vorlagen. Die Suiten lesen, was sie zeichnen: jeder Renderer aus
 *        RENDERERS gibt hier das Markup zurueck (`markupOf`, test/lit-markup.js),
 *        wie bei der Budget-Tuer (test/budget-door.js). Die Tuer wird an Ort und
 *        Stelle umgestellt, damit jede Suite im Prozess dieselben Funktionen sieht.
 * Laden: nur ueber test/test-browser-loader.mjs (lit-html und die .ts-Teile).
 */
import { markupOf } from './lit-markup.js';

/** Die Renderer der Tuer, die eine Vorlage liefern. */
const RENDERERS = /** @type {const} */ ([
  'shiftTypeListHtml',
  'shiftTypeFieldsEditor',
  'shiftTypeRow',
  'patternRow',
  'patternDaysEditorHtml',
  'renderOverview',
  'overviewLaneHeader',
  'overviewEntryBlock',
  'planningPanel',
  'renderStatistics',
  'patternFields',
  'formField',
  'shiftFields',
  'reminderOffsetField',
  'userOptions',
  'emptyShiftTypesState',
  'emptyPatternState',
  'emptyOverrideState',
  'emptyExtraShiftsState',
  'emptyCustomFieldsState',
  'customFieldsSection',
]);

const { __test: door } = await import('../public/pages/schedule/index.ts');
const loose = /** @type {Record<string | symbol, unknown>} */ (/** @type {unknown} */ (door));
// Einmal je Prozess: eine zweite Suite, die diese Tuer laedt, wickelt nicht doppelt.
const WRAPPED = Symbol.for('yuvomi.test.scheduleDoorWrapped');
if (!loose[WRAPPED]) {
  loose[WRAPPED] = true;
  for (const name of RENDERERS) {
    const draw = loose[name];
    if (typeof draw !== 'function') throw new Error(`schedule-door: ${name} fehlt an der Testtuer`);
    loose[name] = (/** @type {unknown[]} */ ...args) => markupOf(draw(...args));
  }
}

/** @typedef {typeof door} Door */
/** @typedef {typeof RENDERERS[number]} RendererName */

/**
 * Die Testtuer der Schichtplan-Seite mit ihrem eigenen Typ; die Renderer aus
 * RENDERERS geben Markup als String zurueck.
 * @type {Omit<Door, RendererName> & { [K in RendererName]: (...args: Parameters<Door[K]>) => string }}
 */
export const scheduleDoor = /** @type {any} */ (door);
