/**
 * The sentence of an error, and what a gone row or category does to the page (#1909).
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { closeModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { isCurrentOwner, state } from './state.ts';
import type { ApiErrorLike, ModalContext, PageOwner } from './types.ts';
import { reload } from './data.ts';
import { syncFilterSheet } from './dialogs/filter-sheet.ts';

/**
 * Eine Pruefung der Seite selbst (Logo-Datei: Typ, Groesse, nicht lesbar):
 * traegt ihren schon uebersetzten Satz. Ein eigener Typ, damit die Fehlerstelle
 * ihn von einer Antwort des Servers unterscheidet, ohne den Text irgendeines
 * Fehlers zu lesen.
 */
export class PageProblem extends Error {
  declare sentence: string;
  constructor(sentence: string) {
    super(sentence);
    this.name = 'PageProblem';
    this.sentence = sentence;
  }
}

/**
 * DER SATZ EINES FEHLERS IN DEN ABOS (#1909). Die eigene Pruefung sagt ihren
 * Satz; alles andere den Satz der App (`errorSentence`): den Fall, den der
 * Server mit `reason` nennt, sonst den allgemeinen der Stelle. Der Text des
 * Servers kommt nie an.
 */
export function errorText(err: unknown, fallbackKey: string = 'common.unknownError') {
  if (err instanceof PageProblem) return err.sentence;
  return errorSentence(err, fallbackKey);
}

// Welche Gruende eine Kategorie oder Zahlungsart meinen, die es nicht mehr gibt.
const GONE_META = new Map<string | undefined, 'categoryId' | 'paymentMethodId'>([
  ['subscriptions_category_not_found', 'categoryId'],
  ['subscriptions_selected_category_not_found', 'categoryId'],
  ['subscriptions_payment_method_not_found', 'paymentMethodId'],
  ['subscriptions_selected_payment_method_not_found', 'paymentMethodId'],
]);

/**
 * Steht der Filter auf der Kategorie oder Zahlungsart, die es nicht mehr gibt,
 * geht er VOR dem Laden auf "alle" zurueck - sonst fragte das Laden mit der
 * geloeschten id und die Liste stuende leer unter einem toten Filter.
 *
 * @param {string} reason
 * @param {number|string|null|undefined} id - die id, die der Aufrufer kennt
 */
export function resetGoneFilter(reason: string | undefined, id: number | string | null | undefined) {
  const filterKey = GONE_META.get(reason);
  if (!filterKey || id === null || id === undefined || id === '') return;
  if (state[filterKey] !== '' && Number(state[filterKey]) === Number(id)) {
    state[filterKey] = '';
    syncFilterSheet();
  }
}

/**
 * EIN WEG FUER DIE FEHLER-TOASTS DER SEITE (#1909). Sagt der Grund, dass es das
 * Ziel der Handlung nicht mehr gibt (ein anderes Haushaltsmitglied hat das Abo,
 * die Kategorie oder die Zahlungsart geloescht), laedt die Seite ueber das
 * normale Laden mit Ladenummer neu - Liste, Kennzahlen und Filter rechnet der
 * Server (Zuschnitt vom 15.10.: kein lokales Nachbauen). `owner` ist die
 * Seiteninstanz, VOR dem Request festgehalten. `dialog` ist der Modal-Kontext
 * der Handlung (`captureModalContext()` vor der Anfrage): geschlossen wird nur,
 * wenn genau dieser Dialog noch offen ist (Codex an #1994). `reopen` baut ihn
 * neu auf (Verwalten-Dialog), aber erst, wenn das neueste Laden angewandt ist.
 * Nach jedem await fragt die Seite, ob sie noch dieselbe ist.
 */
export async function reportError(
  err: unknown,
  { fallbackKey = 'common.unknownError', owner = null, dialog = null, goneId = null, reopen = null }: {
    fallbackKey?: string;
    owner?: PageOwner | null;
    dialog?: ModalContext | null;
    goneId?: number | string | null;
    reopen?: (() => void) | null;
  } = {},
) {
  showToast(errorText(err, fallbackKey), 'danger');
  if (!isGone(err)) return;
  // Ohne die vor dem Request festgehaltene Instanz wird nichts nachgezogen.
  if (!isCurrentOwner(owner)) return;
  const wasOpen = Boolean(dialog?.isOpen());
  if (wasOpen) await closeModal({ force: true, context: dialog });
  if (!isCurrentOwner(owner)) return;
  resetGoneFilter((err as ApiErrorLike).data!.reason!, goneId);
  // Ein scheiterndes Laden meldet nichts weiter - der Satz steht schon da.
  if (!await reload(undefined, { owner, quiet: true })) return;
  refocusAfterRender();
  if (wasOpen && reopen) reopen();
}

const SELECTED_META_GONE = new Map([
  ['subscriptions_selected_category_not_found', 'subscription-category'],
  ['subscriptions_selected_payment_method_not_found', 'subscription-method'],
]);
export const selectedMetaGone = (err: unknown) => (isGone(err) ? SELECTED_META_GONE.get((err as ApiErrorLike).data!.reason!) : undefined);
