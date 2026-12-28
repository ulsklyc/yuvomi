/**
 * The cook picker of the meal dialog.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { html } from 'lit-html';
import { swapFieldsKeepingDirtyBase } from '/components/modal/index.ts';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { renderUserMultiSelect, getSelectedUserIds, bindUserMultiSelect } from '/components/user-multi-select.ts';
import { withChosenPeople } from '/utils/people-picker.ts';
import { isSoloHousehold } from '/utils/household.ts';
import { state } from '../state.ts';
import { loadMembers } from '../data.ts';
import { mealCook } from '../cook.ts';
import type { Meal } from '../types.ts';

/** Name des Koch-Wahlfelds im Mahlzeit-Dialog (`data-ms-name`). */
const COOK_INPUT = 'meal_cook';

/**
 * Die Koch-Auswahl des Dialogs (#1679): die Personenauswahl des
 * Aufgabendialogs, auf eine Person begrenzt (`bindUserMultiSelect(..., {
 * single })` in openMealModal).
 *
 * WER SCHON KOCHT, STEHT IN DER AUSWAHL, auch wenn er kein Mitglied (mehr) ist
 * - `withChosenPeople()`. Fehlte er, bekaeme er kein Haekchen, und das naechste
 * Speichern naehme ihn still heraus, obwohl der Server einen gespeicherten Koch
 * ausdruecklich weiter annimmt.
 *
 * IM SOLO-HAUSHALT VERBORGEN, NICHT ENTFERNT (utils/household.ts): eine Reihe
 * aus der Nutzerin selbst und "Niemand" fragt nach etwas mit einer einzigen
 * Antwort. Das Feld bleibt im DOM und behaelt seinen Wert, der Absende-Pfad
 * liest es unveraendert - dieselbe Regel wie "Zugewiesen an" bei den Aufgaben.
 */
export function cookPicker(meal: Meal | null | undefined): Markup {
  const cook = mealCook(meal);
  const people = withChosenPeople(state.members, cook ? [cook] : []);
  const hidden = isSoloHousehold() && people.length <= 1;
  return html`
    <div class="form-group meal-modal__cook" ?hidden=${hidden}>
      ${foreign(renderUserMultiSelect(people as Parameters<typeof renderUserMultiSelect>[0], cook ? [cook.id] : [], COOK_INPUT, 'meals.cookLabel', 'userMultiSelect.nobody'))}
    </div>`;
}

/** Die im Dialog gewaehlte Koch-id oder null ("Niemand"). */
export function selectedCookId(overlay: Element) {
  return getSelectedUserIds(overlay, COOK_INPUT)[0] ?? null;
}

/**
 * Verdrahtet die Koch-Auswahl des Dialogs.
 *
 * Eine Mahlzeit hat EINEN Koch: dieselbe Auswahl wie bei den Zustaendigen einer
 * Aufgabe, aber eine neue Wahl loest die vorige ab (#1679).
 *
 * DER BERUEHRT-MERKER (`state.modal.cookTouched`). Der Dialog zeigt beim Oeffnen
 * den Koch DIESER Mahlzeit; "ganze Serie" schreibt einen mitgeschickten Koch
 * aber auf die Vorlage und auf JEDE Mahlzeit der Serie. Aus den gespeicherten
 * Staenden laesst sich nicht lesen, ob der gezeigte Koch GEWAEHLT oder nur
 * GEZEIGT ist: "Ben bewusst fuer die ganze Serie" und "nur den Titel geaendert,
 * waehrend an dieser Woche Ben steht" ergeben dieselben Werte (Review zu
 * #1739: eine Titelaenderung machte aus Anna/Ben/Carla dreimal Ben, und von
 * einer Woche ohne Koch aus leerte sie die ganze Serie samt Vorlage). Also
 * zaehlt, was der Nutzer GETAN hat: ein `change` an der Auswahl. Das
 * programmatische Umstellen in showCookForScope() loest kein Ereignis aus und
 * setzt den Merker nicht.
 */
export function wireCookPicker(panel: HTMLElement) {
  bindUserMultiSelect(panel, COOK_INPUT, { single: true });
  panel.querySelector(`.user-ms[data-ms-name="${COOK_INPUT}"]`)?.addEventListener('change', () => {
    if (state.modal) state.modal.cookTouched = true;
  });
}

/**
 * Der Koch, den die Auswahl im gewaehlten Umfang ZEIGT, solange niemand
 * gewaehlt hat: bei "nur diese Mahlzeit" der Koch der Mahlzeit, bei "ganze
 * Serie" der Koch der Vorlage (`recurrence_cook_user_id`). Sonst stuende im
 * Serien-Umfang ein Name da, den die Serie gar nicht hat.
 *
 * NUR, WENN ES DIE PERSON IN DER AUSWAHL GIBT. Ein Koch der Vorlage, der kein
 * Mitglied (mehr) ist, hat keine Zeile - die Auswahl nennt neben den
 * Mitgliedern nur den gespeicherten Koch DIESER Mahlzeit. Dann bleibt stehen,
 * was da stand; gesendet wird ohne Beruehrung ohnehin nichts.
 *
 * Eine beruehrte Auswahl bleibt beim Wechsel des Umfangs, wie sie ist. Setzt
 * `checked` direkt und loest kein `change` aus - siehe wireCookPicker().
 */
export function showCookForScope(panel: HTMLElement, meal: Meal | null | undefined) {
  if (!meal?.recurrence_template_id || state.modal?.cookTouched) return;
  const scope = panel.querySelector<HTMLSelectElement>('#modal-edit-scope')?.value || 'single';
  const shown = (scope === 'series' ? meal.recurrence_cook_user_id : meal.cook_user_id) ?? null;
  const boxes = [...panel.querySelectorAll<HTMLInputElement>(`[data-ms-input="${COOK_INPUT}"]`)];
  const isNone = (box: HTMLInputElement) => box.classList.contains('user-ms__none');
  if (shown !== null && !boxes.some((box) => !isNone(box) && Number(box.value) === shown)) return;
  for (const box of boxes) box.checked = isNone(box) ? shown === null : Number(box.value) === shown;
}

/**
 * Reicht dem offenen Dialog die Auswahl nach, wenn die Mitgliederliste beim
 * Oeffnen leer war (gescheiterter Abruf, siehe loadMembers()). Ersetzt wird nur,
 * wenn derselbe Dialog noch offen ist und niemand gewaehlt hat - eine Wahl aus
 * der unvollstaendigen Liste ("Niemand") ueberschriebe das neue Markup sonst.
 *
 * DER TAUSCH IST KEINE EINGABE (#1784). Die neuen Checkboxen kennt die Basis
 * des Verwerfen-Waechters nicht: das Schliessen des unberuehrten Dialogs
 * fragte "Aenderungen verwerfen?". Die Basis einfach neu aufzunehmen waere die
 * andere Luege - sie froere mit ein, was bis dahin getippt wurde. Der Tausch
 * laeuft deshalb ueber swapFieldsKeepingDirtyBase(), samt der Vorauswahl aus
 * showCookForScope(): sie gehoert zum Ausgangsstand der neuen Felder.
 */
export async function refreshCookPicker(panel: HTMLElement, meal: Meal | null | undefined) {
  const opened = state.modal;
  await loadMembers();
  if (!state.members.length || state.modal !== opened || opened!.cookTouched) return;
  const old = panel.querySelector('.meal-modal__cook');
  if (!old) return;
  swapFieldsKeepingDirtyBase(panel, () => {
    draw(old, cookPicker(meal), 'afterend');
    old.remove();
    wireCookPicker(panel);
    showCookForScope(panel, meal);
  });
}
