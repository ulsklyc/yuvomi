/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { mayWritePath } from '/utils/module-access.ts';
import { mayTransferShoppingToPantry } from '/utils/kitchen-transfer.ts';
import { isModuleDisabled } from '/shell/modules.ts';

// --------------------------------------------------------
// Nur-lesen (#1265 P4)
// --------------------------------------------------------

/**
 * Darf dieses Konto in den Einkauf schreiben? Regel 1 in utils/module-access.ts:
 * `!mayWritePath('/shopping')` ist dasselbe Urteil wie
 * `isNavModuleReadOnly('shopping')`. Als Funktion, damit jedes Neuzeichnen neu
 * fragt - ein Rechtewechsel kommt ohne Neuladen an.
 *
 * WAS BEI `read` BLEIBT: die Listen-Reiter, das Auf- und Zuklappen der
 * Kategorien, der Haken als ZEICHEN (`.item-check--static`, gesetzt oder offen
 * - beides ist ein Zustand des Datensatzes) und, wo der Artikel mehr traegt als
 * die Zeile zeigt, eine Leseansicht (Regel 9). WAS GEHT: Quick-Add und FAB,
 * neue Liste, das ganze Listenmenue, Griff, Loeschen, Bearbeiten und beide
 * Wischgesten - die zwei letzten haben kein Markup und bleiben deshalb
 * unverdrahtet (Regel 3).
 *
 * KEIN WANDTABLETT: ein Display fuehrt `shopping` nicht in seiner Scope-Liste
 * (server/display-scopes.js) und erreicht diese Seite nicht; ein
 * `actingAsDisplay()` davor braucht es hier nicht.
 */
export function readOnly() {
  return !mayWritePath('/shopping');
}

/**
 * Die `data-action`s dieser Seite, die NICHT schreiben - eine Positivliste wie
 * in waste.js: eine morgen ergaenzte Schreib-Aktion ist bei `read` damit zu,
 * bis sie hier ausdruecklich eingetragen wird. Das Klappen der Kategorien laeuft
 * ueber `data-category-toggle`, nicht ueber `data-action`, und steht davor.
 */
export const READ_SAFE_ACTIONS = new Set<string | undefined>(['switch-list', 'item-details']);

/** Der Riegel im delegierten Handler: laesst bei `read` nur die Positivliste durch. */
export function readOnlyBlocks(action: string | undefined) {
  return readOnly() && !READ_SAFE_ACTIONS.has(action);
}

export function shouldIgnoreShoppingRowToggle(target: EventTarget | null) {
  return Boolean((target as Element | null)?.closest?.<HTMLElement>('button, a, input, select, textarea, [data-no-row-toggle]'));
}

/** Steht das Element im Bild - weder selbst noch ueber einen Vorfahren `hidden`? */
export function shown(el: HTMLElement | null | undefined) {
  return Boolean(el) && !el!.closest<HTMLElement>('[hidden]');
}

/**
 * Steht der Weg „In den Vorrat" auf dieser Seite? Der Vorrat muss eingeschaltet
 * sein und der Betrachter dort schreiben duerfen (#1265). Die Kapsel und der
 * Hinweis im Leerzustand fragen beide hier.
 */
export function pantryTransferOffered() {
  return !isModuleDisabled('pantry') && mayTransferShoppingToPantry();
}
