/**
 * Modul: Test-Infrastruktur - die Testtuer der Budget-Seite, ihre Renderer als Markup.
 * Zweck: Seit Budget PR 2c (Phase 4) zeichnen die Renderer der Seite lit-html-
 *        Vorlagen. Die Suiten lesen, was sie zeichnen: jeder Renderer aus
 *        RENDERERS gibt hier das Markup zurueck (`markupOf`, test/lit-markup.js),
 *        so wie die Abo-Suiten es mit `rendered()` tun. Die Tuer wird an Ort und
 *        Stelle umgestellt, damit jede Suite im Prozess dieselben Funktionen sieht.
 * Laden: nur ueber test/test-browser-loader.mjs (lit-html und die .ts-Teile).
 */
import { markupOf } from './lit-markup.js';

/** Die Renderer der Tuer, die eine Vorlage liefern. */
const RENDERERS = /** @type {const} */ ([
  'renderAccountsPage',
  'entryRows',
  'renderEntries',
  'ledgerSectionsHtml',
  'renderTrend',
  'renderCategoryBars',
  'balanceGlanceHtml',
  'renderSubcategoryBreakdowns',
  'renderLoansPage',
  'renderLoanCard',
  'renderLoanPaymentEntry',
  'renderLoanTransactions',
  'listToolsMenuHtml',
  'monthNavHtml',
  'budgetChipHtml',
  'transferSummaryHtml',
  'responsiblePickerHtml',
]);

const { __test: door } = await import('../public/pages/budget/index.ts');
const loose = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (door));
for (const name of RENDERERS) {
  const draw = loose[name];
  if (typeof draw !== 'function') throw new Error(`budget-door: ${name} fehlt an der Testtuer`);
  loose[name] = (/** @type {unknown[]} */ ...args) => markupOf(draw(...args));
}

/** @typedef {typeof door} Door */
/** @typedef {typeof RENDERERS[number]} RendererName */

/**
 * Die Testtuer der Budget-Seite mit ihrem eigenen Typ (die Suiten behalten ihre
 * Kontexttypen); die Renderer aus RENDERERS geben Markup als String zurueck.
 * @type {Omit<Door, RendererName> & { [K in RendererName]: (...args: Parameters<Door[K]>) => string }}
 */
export const budgetDoor = /** @type {any} */ (door);
