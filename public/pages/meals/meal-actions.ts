/**
 * Moving, planning, deleting a meal and sending its ingredients to the shopping list.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { api } from '/api.js';
import { selectModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { resolveShoppingTarget, announceTransfer, transferMessage, nothingTransferredMessage, mayTransferMealToShopping } from '/utils/kitchen-transfer.ts';
import { mealPayloadFromRecipe } from '/utils/recipe-to-meal.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, mealsState, mealsHooks } from './state.ts';
import { readOnly, reminderAccess } from './access.ts';
import { loadWeek } from './data.ts';
import type { Meal, Recipe } from './types.ts';

/** The moves of one meal card under way: what the server last confirmed, and the queue. */
interface MealMoves {
  confirmed: { date: string; meal_type: string } | null;
  tail: Promise<unknown>;
  latest: number;
  pending: number;
  /** A move to another day was saved, and the server moved the reminder with it. */
  otherDay: boolean;
}

export async function addRecipeToSlot(recipe: Recipe, date: string, mealType: string, { replaceMeals = [] }: { replaceMeals?: Meal[] } = {}) {
  if (readOnly()) return;
  try {
    const payload = mealPayloadFromRecipe(recipe, date, mealType);
    if (replaceMeals.length) {
      const res = await api.post('/meals/apply-plan', { assignments: [payload], replace_existing: true });
      state.meals = state.meals.filter((entry) => !(entry.date === date && entry.meal_type === mealType));
      state.meals.push(...(res.data || []));
    } else {
      const res = await api.post('/meals', payload);
      state.meals.push(res.data);
    }
    mealsHooks.renderWeekGrid!();
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  }
}

/**
 * Eine Mahlzeit auf einen anderen Tag oder eine andere Mahlzeit ziehen.
 *
 * OPTIMISTISCH (Critique 2026-10-05, R16). Die Funktion wartete auf den Server
 * und baute erst danach neu: die Karte stand solange am alten Platz, das
 * Ablegen sah also aus, als haette es nicht geklappt. Und scheiterte der
 * Aufruf, baute die Woche still neu - die Karte war ohne ein Wort wieder da,
 * wo sie herkam. Jetzt zieht der Zustand sofort um; im Fehlerfall kehrt er
 * zurueck, und der Fehler wird gemeldet (dasselbe Muster wie beim Einplanen
 * weiter oben).
 *
 * ZWEI ZUEGE DERSELBEN KARTE vor der ersten Antwort (Review #1673): die
 * Aufrufe laufen je Karte NACHEINANDER, und zurueckgekehrt wird an den letzten
 * Platz, den der Server bestaetigt hat - nicht an den, an dem die Karte beim
 * Ziehen gerade stand (das war das unbestaetigte Ziel des ersten Zugs).
 * Zurueck setzt nur der JUENGSTE Zug: scheitert ein aelterer, gehoert der Platz
 * dem spaeteren.
 *
 * @param {number} mealId
 * @param {string} targetDate  YYYY-MM-DD
 * @param {string} targetType
 * @param {{ rerender?: () => void }} [opts]  nur fuer Tests
 */
const _mealMoves = new Map<number, MealMoves>(); // mealId -> its moves under way

export async function moveMeal(
  mealId: number,
  targetDate: string,
  targetType: string,
  { rerender = mealsHooks.renderWeekGrid! }: { rerender?: () => void } = {},
) {
  // Zweite Linie hinter der fehlenden Verdrahtung (wireGrid): der Zug ist
  // optimistisch - ohne diesen Riegel spraenge die Karte um und nach dem 403
  // zurueck.
  if (readOnly()) return;
  const meal = state.meals.find((m) => m.id === mealId);
  let moves = _mealMoves.get(mealId);
  if (!moves) {
    moves = {
      confirmed: meal ? { date: meal.date, meal_type: meal.meal_type } : null,
      tail: Promise.resolve(),
      latest: 0,
      pending: 0,
      otherDay: false,
    };
    _mealMoves.set(mealId, moves);
  }
  const turn = ++moves.latest;
  moves.pending += 1;
  if (meal) {
    meal.date = targetDate;
    meal.meal_type = targetType;
    rerender();
  }
  const send = () => api.put(`/meals/${mealId}`, { date: targetDate, meal_type: targetType });
  // Der Normalfall (kein Zug dieser Karte unterwegs) geht sofort raus.
  const request = moves.pending > 1 ? moves.tail.then(send) : send();
  moves.tail = request.catch(() => {});
  try {
    await request;
    if (moves.confirmed?.date !== targetDate) moves.otherDay = true;
    moves.confirmed = { date: targetDate, meal_type: targetType };
    if (!meal) rerender();
  } catch (err) {
    if (meal && moves.confirmed && moves.latest === turn) {
      meal.date = moves.confirmed.date;
      meal.meal_type = moves.confirmed.meal_type;
    }
    rerender();
    showToast(errorSentence(err), 'danger');
  } finally {
    if (moves.otherDay && moves.latest === turn) await refreshBell(mealId, moves, turn, rerender);
    moves.pending -= 1;
    if (moves.pending === 0) _mealMoves.delete(mealId);
  }
}

/**
 * The bell after a drag (#1702): a dismissed reminder that a move puts back into
 * the future is active again, and card and dialog go by `has_reminder`. The last
 * move of a card asks, also when it failed itself. The move is saved either way,
 * so a failed answer only leaves the bell as it was.
 */
async function refreshBell(mealId: number, moves: MealMoves, turn: number, rerender: () => void) {
  if (reminderAccess() === 'none') return;
  try {
    const res = await api.get(`/reminders?entity_type=meal&entity_id=${mealId}`);
    const meal = state.meals.find((m) => m.id === mealId);
    const has = Boolean(res?.data);
    if (!meal || moves.latest !== turn || Boolean(meal.has_reminder) === has) return;
    meal.has_reminder = has;
    rerender();
  } catch (err) {
    console.error('[Meals] refreshBell error:', err);
  }
}

// --------------------------------------------------------
// Mahlzeit löschen
// --------------------------------------------------------

/**
 * Die Umfangs-Frage einer Serien-Mahlzeit als Argumente fuer selectModal():
 * Einzeltermin, alles ab hier oder ganze Serie. Der Editor stellt sie ueber
 * sich selbst (askOverModal), die Karte direkt.
 */
export function mealDeleteScopeQuestion(): Parameters<typeof selectModal> {
  return [t('meals.deleteRecurringTitle'), [
    { value: 'single', label: t('meals.deleteScopeSingle') },
    { value: 'future', label: t('meals.deleteScopeFuture') },
    { value: 'series', label: t('meals.deleteScopeSeries') },
  ]];
}

/**
 * Loescht eine Mahlzeit. `scope` ist der schon erfragte Umfang einer Serie
 * (der Editor fragt ihn ueber sich selbst, bevor er schliesst); ohne ihn
 * fragt die Funktion selbst.
 */
export async function deleteMeal(mealId: number, { scope }: { scope?: string } = {}) {
  // Vor der Serienfrage und vor dem Ausblenden der Karte: sonst verschwaende
  // sie, und das Rueckgaengig-Fenster endete im 403.
  if (readOnly()) return;
  const meal = state.meals.find((m) => m.id === mealId);

  // Wiederkehrende Mahlzeit: Einzeltermin, alles ab hier oder ganze Serie löschen.
  // „Ab hier" ist der Ausweg, wenn die Serie in der Vergangenheit sinnvoll war und
  // nur nach vorn enden soll - ohne ihn blieb nur, jedes künftige Vorkommen
  // einzeln zu löschen, während die nächste Woche schon wieder eines erzeugte (#619).
  if (meal?.recurrence_template_id) {
    const choice = scope ?? await selectModal(...mealDeleteScopeQuestion());
    if (choice === null) return;

    if (choice === 'series' || choice === 'future') {
      try {
        await api.delete(`/meals/${mealId}?scope=${choice}`);
        await loadWeek(state.currentWeek!);
        mealsHooks.renderWeekGrid!();
        refocusAfterRender();
        showToast(
          choice === 'future' ? t('meals.seriesEndedToast') : t('meals.seriesDeletedToast'),
          'success',
        );
      } catch (err) {
        showToast(errorSentence(err), 'danger');
      }
      return;
    }
    // choice === 'single' → weiter mit der Undo-Löschung unten
  }

  const itemEl = mealsState._container!.querySelector<HTMLElement>(`.meal-card[data-meal-id="${mealId}"]`);
  if (itemEl) itemEl.style.display = 'none';

  scheduleUndoableDelete({
    message: t('meals.deletedToast'),
    commit: async ({ keepalive }) => {
      await api.delete(`/meals/${mealId}`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      state.meals = state.meals.filter((m) => m.id !== mealId);
      mealsHooks.renderWeekGrid!();
    },
    restore: (err) => {
      if (itemEl) itemEl.style.display = '';
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}

// --------------------------------------------------------
// Zutaten → Einkaufsliste (Quick-Transfer vom Slot aus)
// --------------------------------------------------------

export async function transferMeal(mealId: number, btn: HTMLButtonElement | null) {
  // Zweite Linie hinter dem Markup (Regel 2 in utils/module-access.ts): der
  // Knopf fehlt ohne beide Rechte, und der Handler loest den Aufruf dann auch
  // nicht aus.
  if (!mayTransferMealToShopping(mealId)) return;
  // Vorprüfung, Listenwahl und die Antwort auf „es gibt keine Liste" liegen im
  // geteilten Baustein (utils/kitchen-transfer.ts).
  const target = await resolveShoppingTarget(state.lists);
  if (!target) return;

  if (btn) btn.disabled = true;
  try {
    const res = await api.post(`/meals/${mealId}/to-shopping-list`, { listId: target.id });
    if (res.data.transferred > 0 || res.data.updated > 0) {
      await reloadAfterSave(() => loadWeek(state.currentWeek!));
      mealsHooks.renderWeekGrid!();
      // Der Toast nennt die ZIEL-Liste. „5 Zutaten übernommen." sagte nicht, wohin -
      // und bei mehreren Listen ist genau das die Frage, die offen bleibt (Critique
      // 2026-07-30, P1). Der Kreislauf endet nicht mit „übernommen", sondern in
      // einer bestimmten Liste.
      //
      // `onUndone` zeichnet die Woche neu: die Rücknahme setzt serverseitig auch
      // `on_shopping_list` zurück, die Zutaten sind danach wieder offen - und die
      // Kachel zeigt den Übernahme-Knopf wieder an.
      announceTransfer({
        message: transferMessage('meals.transferSuccess', {
          added: res.data.transferred, updated: res.data.updated ?? 0, skipped: res.data.skipped ?? 0, usual: res.data.usual_skipped ?? 0, list: target.name,
        }),
        addedIds: res.data.added_ids ?? [],
        ingredientIds: res.data.ingredient_ids ?? [],
        updatedItems: res.data.updated_items ?? [],
        reopenedItems: res.data.reopened_items ?? [],
        onUndone: async () => {
          await loadWeek(state.currentWeek!);
          mealsHooks.renderWeekGrid!();
        },
      });
    } else {
      // Alles stand schon darauf (R23, D2) - die Kachel zeigt danach keinen
      // Uebernahme-Knopf mehr, die Zutaten gelten als uebernommen.
      if (res.data.skipped > 0) {
        await reloadAfterSave(() => loadWeek(state.currentWeek!));
        mealsHooks.renderWeekGrid!();
      }
      showToast(nothingTransferredMessage({ skipped: res.data.skipped, usual: res.data.usual_skipped }), 'info');
    }
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  } finally {
    // Die Kachel wird nach einem Erfolg neu gezeichnet; der Knopf hier ist dann
    // schon ersetzt. Das Zurücksetzen gilt dem Fehlerfall und dem Nichts-zu-tun-Fall.
    if (btn?.isConnected) btn.disabled = false;
  }
}
