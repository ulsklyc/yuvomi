/**
 * The waste type select of the schedule, pickup and import dialogs, and keeping a dialog open when its chosen type is gone.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';
import { isSelectedTypeGone } from '../data.ts';
import { reloadAndRender } from '../page-mode.ts';

/** Die Optionen einer Abfallart-Auswahl: die aktiven, dazu `keepArchivedId`, wenn die Auswahl eine archivierte schon traegt. */
export function typeOptionsHtml(selectedId: number | null = null, keepArchivedId: number | null = null): Markup[] {
  return state.types.filter((t2) => !t2.archived || t2.id === keepArchivedId)
    .map((t2) => html`<option value=${t2.id} ?selected=${selectedId === t2.id}>${t2.name}</option>`);
}

/**
 * Baut eine Abfallart-Auswahl aus dem frischen Bestand neu. Gibt es die
 * gewaehlte Art nicht mehr, steht danach KEINE andere an ihrer Stelle: eine
 * leere Aufforderung ("Abfallart waehlen"), an der Speichern haelt - sonst
 * laege der Termin nach einem zweiten Druck auf Speichern still bei der Art,
 * die zufaellig als erste in der Liste steht.
 */
function refillTypeSelect(select: HTMLSelectElement, keepArchivedId: number | null = null) {
  const chosen = Number(select.value);
  const stillThere = state.types.some((t2) => t2.id === chosen && (!t2.archived || t2.id === keepArchivedId));
  draw(select, html`${stillThere ? '' : html`<option value="" disabled selected>${t('waste.typeSelectPlaceholder')}</option>`}${typeOptionsHtml(stillThere ? chosen : null, keepArchivedId)}`);
  if (stillThere) select.removeAttribute('aria-invalid');
  else select.setAttribute('aria-invalid', 'true');
}

/**
 * SPEICHERN SCHEITERT NUR AN DER GEWAEHLTEN ABFALLART (#1909): jemand anderes
 * im Haushalt hat sie geloescht, waehrend der Dialog offen war. Der Dialog
 * bleibt, die Eingaben bleiben; die Seite holt den frischen Stand, die Auswahl
 * zeigt ihn, und der Fokus steht auf ihr. Der Satz sagt, was los ist.
 *
 * Ohne Auswahl im Dialog (ein Termin, der aus der Zeile SEINER Abfallart
 * angelegt wird) ist das kein Fall fuer hier: dann fehlt, worum der Dialog
 * geht, und `reportError` schliesst ihn wie bisher.
 *
 * @returns {Promise<boolean>} true: behandelt, der Aufrufer meldet nichts mehr
 */
export async function keepDialogForMissingType(err: unknown, select: HTMLSelectElement | null, keepArchivedId: number | null = null) {
  if (!select || !isSelectedTypeGone(err)) return false;
  showToast(errorSentence(err), 'danger');
  await reloadAndRender({ warn: false });
  refillTypeSelect(select, keepArchivedId);
  select.focus();
  return true;
}
