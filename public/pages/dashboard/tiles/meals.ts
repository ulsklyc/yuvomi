import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { renderAvatarStack } from '/components/user-multi-select.js';
import { recipeThumbHtml } from '/utils/recipe-thumb.js';
import { MEAL_ICONS, MEAL_LABELS, MEAL_ORDER, normalizeVisibleMealTypes } from '../format.ts';
import { TILE_PARTS, tileColumns, tileSpan } from '../tile-grid.ts';
import { foreign } from '../markup.ts';
import { widgetHeader } from '../tile-parts.ts';
import type { Member } from './family.ts';
import type { OverviewMeal, OverviewMember } from '../state.ts';

type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export interface MealEntry {
  meal_type: MealType;
  recipe_id: number | null;
  title: string;
  recipe_has_image?: boolean;
  recipe_has_own_image?: boolean;
  recipe_image_version?: number | null;
  cook_user_id?: number | null;
  cook_name?: string | null;
  cook_color?: string | null;
}

export function renderTodayMeals(meals: MealEntry[] | null | undefined, visibleMealTypes = MEAL_ORDER, users: Member[] = [], size = '2x1') {
  const mealLabels = MEAL_LABELS();
  const safeMeals = Array.isArray(meals) ? meals : [];
  const slots = (normalizeVisibleMealTypes(visibleMealTypes) as MealType[]).map((type: MealType) => {
    const meal = safeMeals.find((m) => m.meal_type === type);
    // WER KOCHT (#1679): der Avatar steht in der Kopfzeile des Slots, vor dem
    // Symbol der Mahlzeitenart - dort ist neben dem kurzen Typ-Label Platz,
    // waehrend der Titel darunter seine zwei Zeilen fuer das Gericht braucht.
    // Der Name geht als sr-only-Satz mit: die Scheibe traegt ihn sonst nur als
    // `title`. Ohne Koch steht nichts da, der Slot sieht aus wie bisher.
    const cook = mealCookPerson(meal, users);
    const cookMark = cook
      ? html`<span class="meal-slot__cook">${foreign(renderAvatarStack([cook], { size: 20, maxVisible: 1 }))}<span class="sr-only">${t('meals.cookNamed', { name: cook.display_name })}</span></span>`
      : nothing;
    return html`
      <div class="meal-slot ${meal ? 'meal-slot--filled' : ''}" data-type="${type}" data-route="/meals" role="button" tabindex="0">
        <div class="meal-slot__header">
          <span class="meal-slot__type">${mealLabels[type]}</span>
          ${cookMark}<i data-lucide="${MEAL_ICONS[type]}" class="meal-slot__icon" aria-hidden="true"></i>
        </div>
        <div class="meal-slot__title${meal ? '' : ' meal-slot__title--empty'}">${meal
          // NUR MIT BILD, anders als im Planer (#1059). Der Slot traegt oben
          // rechts schon ein Symbol fuer seine Mahlzeitenart; ein zweites,
          // gleich aussehendes Platzhalter-Symbol daneben waere Unruhe ohne
          // Aussage. Die Hoehe der Kachel haengt nicht daran - das Bild sitzt
          // in der Titelzeile und ist so hoch wie sie.
          ? html`${(meal.recipe_has_own_image || meal.recipe_has_image) ? foreign(recipeThumbHtml({
              recipeId: meal.recipe_id,
              hasImage: meal.recipe_has_image,
              hasOwnImage: meal.recipe_has_own_image,
              imageVersion: meal.recipe_image_version,
              className: 'meal-slot__thumb',
            })) : nothing}<span class="meal-slot__title-text">${meal.title}</span>`
          : '-'}</div>
      </div>
    `;
  });

  // Zwei Slots je Zeile; der Gerichtname steht breit in einer, schmal in zwei
  // Zeilen (dashboard.css, "MIT SPALTEN IST DIE ZEILE EIN TAKT").
  const slotRows = Math.ceil(normalizeVisibleMealTypes(visibleMealTypes).length / 2);
  const span = tileSpan((s: string) => {
    const slot = tileColumns(s) >= 2 ? TILE_PARTS.mealSlot : TILE_PARTS.mealSlotTwoLines;
    return { body: TILE_PARTS.mealsPad + slotRows * slot + Math.max(0, slotRows - 1) * TILE_PARTS.mealGap };
  }, size);
  return html`<div class="widget widget--meals" ${span}>
    ${widgetHeader('meals', t('dashboard.todayMeals'), null, '/meals', t('dashboard.weekLink'))}
    <div class="meals-widget">
      <div class="meal-slots">${slots}</div>
    </div>
  </div>`;
}


/**
 * Tagesprogramm (Seele-Paket): heutige Termine, fällige Aufgaben und die nächste
 * Mahlzeit als EINE chronologische Erzählung statt drei Modul-Aggregaten.
 * Sortiert wird über einen HH:MM-Schlüssel; Zeitloses ordnet sich bewusst ein:
 * Überfälliges zuerst (00:00, es ist schon zu spät), dann Ganztägiges (00:01),
 * dann heute Fälliges ohne Uhrzeit (00:02). upcomingEvents liefert nur „ab
 * jetzt" - Vergangenes verschwindet also von selbst aus dem Programm.
 */
/**
 * Der Koch einer Mahlzeit als Person (#1679) - oder null. `todayMeals` traegt
 * ihn flach neben der Mahlzeit (`cook_user_id`, `cook_name`, `cook_color`);
 * Avatar-Stapel und Ueberlappungszeichen lesen eine Person mit `display_name`,
 * `color` und `avatar_data`.
 *
 * DAS BILD KOMMT AUS `users` DER DASHBOARD-ANTWORT, nicht aus der Mahlzeit:
 * dieselbe Liste, aus der "Wer heute dran ist" seine Gesichter nimmt - sie
 * geht mit jeder Antwort von `/dashboard` mit, auch an ein Wandtablett. Ein
 * Koch, der kein Mitglied (mehr) ist, steht dort nicht und zeigt Initialen.
 */
export function mealCookPerson(meal: OverviewMeal | null | undefined, users: Member[] | null | undefined): OverviewMember | null {
  if (!meal?.cook_user_id) return null;
  return {
    id: meal.cook_user_id,
    display_name: meal.cook_name ?? '',
    color: meal.cook_color ?? null,
    avatar_data: (Array.isArray(users) ? users : []).find((user) => user.id === meal.cook_user_id)?.avatar_data ?? null,
  };
}
