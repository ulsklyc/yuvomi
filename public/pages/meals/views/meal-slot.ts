/**
 * A slot of the week grid and the meal cards in it.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { externalHref } from '/utils/html.ts';
import { foreign, type Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { recipeThumbHtml } from '/utils/recipe-thumb.ts';
import { readRowHintHtml } from '/utils/read-row.ts';
import { dayLongName } from '../common.ts';
import { compareMealsByTime } from '/shared/meal-time.ts';
import { mealCanTransfer, readOnly } from '../access.ts';
import { mealCookMark } from '../cook.ts';
import type { Meal } from '../types.ts';
import type { mealTypeList } from '/utils/meal-types.ts';

type MealTypeEntry = ReturnType<typeof mealTypeList>[number];
import { isModuleDisabled } from '/shell/modules.ts';

/**
 * Ist das Rezeptmodul fuer diesen Haushalt ueberhaupt erreichbar?
 *
 * Ein Admin kann Rezepte abschalten und Mahlzeiten anlassen; bestehende Essen
 * behalten ihre `recipe_id`, aber `/recipes` leitet dann auf die Startseite um.
 * Ein Knopf, der dorthin zeigt, waere ein Versprechen ins Leere - und weil er
 * dem externen Link vorgeht, naehme er auch den noch mit (#936).
 */
function recipesReachable() {
  return !isModuleDisabled('recipes');
}

export function renderSlot(
  date: string,
  type: MealTypeEntry,
  mealsForDay: Meal[],
  dayCol: number,
  typeRow: number,
): Markup {
  // Several meals of one slot stand in the order of their real times (#2676).
  const meals = mealsForDay.filter((m) => m.meal_type === type.key).sort(compareMealsByTime);
  // Explizite Grid-Platzierung fürs Desktop-Board (day-column/day-slots werden
  // dort zu display:contents); mobil ohne Wirkung, da die Slots im Fluss liegen.
  const gridPos = `--day-col: ${dayCol}; --type-row: ${typeRow}`;
  // Bei `read` bleibt vom Platz der ZUSTAND - leer oder belegt -, jede Handlung
  // daran geht (Regel 2): die Plus-Knoepfe, der Ziehgriff und das Loeschen.
  const ro = readOnly();

  if (!meals.length) {
    if (ro) {
      return html`
      <div class="meal-slot meal-slot--empty meal-slot--static" data-date="${date}" data-type="${type.key}" style="${gridPos}">
        <div class="meal-slot__type-label"><span class="meal-slot__type-text">${type.label}</span></div>
      </div>
    `;
    }
    return html`
      <div class="meal-slot meal-slot--empty" data-date="${date}" data-type="${type.key}" style="${gridPos}">
        <div class="meal-slot__type-label"><span class="meal-slot__type-text">${type.label}</span></div>
        <button
          class="meal-slot__add-btn"
          data-action="add-meal"
          data-date="${date}"
          data-type="${type.key}"
          aria-label="${t('meals.addMealTypeOnDay', { type: type.label, day: dayLongName(date) })}"
        >
          <i data-lucide="plus" class="icon-md" aria-hidden="true"></i>
        </button>
      </div>
    `;
  }

  // Die Aktions-Labels NENNEN ihre Mahlzeit („Fluffige Pancakes loeschen"):
  // vorher trugen alle Karten dieselben drei Saetze, und ein Screenreader, der
  // die Woche durchgeht, hoerte 25x „Mahlzeit loeschen" ohne Bezug (Critique
  // 2026-08-27, Persona Sam). Dasselbe Muster wie im Einkauf („Brokkoli
  // abhaken", shopping.markDoneLabel).
  const cards = meals.map((meal) => mealCard(meal, type, ro));

  // DAS PLUS STEHT NUR IN LEEREN ZELLEN (Critique 2026-10-16, D5). Unter
  // jeder belegten Zelle lag eine gestrichelte „+"-Leiste: am Desktop
  // 28 Plus in einer Woche, eins je Zelle, belegt oder nicht. Eine
  // zweite Mahlzeit in denselben Platz legt der FAB - sein Dialog
  // fragt Tag und Mahlzeit.
  return html`
    <div class="meal-slot meal-slot--has-meal" data-date="${date}" data-type="${type.key}" style="${gridPos}">
      <div class="meal-slot__type-label"><span class="meal-slot__type-text">${type.label}</span></div>
      ${cards}
    </div>
  `;
}

/** A meal card of a filled slot. */
function mealCard(meal: Meal, type: MealTypeEntry, ro: boolean): Markup {
  const ownCount    = meal.ingredients?.length ?? 0;
  const ingDone     = meal.ingredients?.filter((i) => i.on_shopping_list).length ?? 0;
  // Aus einem Rezept geplante Mahlzeiten haben noch keine eigenen Zutaten;
  // der Server liefert dafür die Zahl aus dem Rezept mit. Sonst bliebe der
  // Einkaufslisten-Button genau dort aus, wo die Zutaten längst bekannt sind
  // (Critique 2026-07-29: sichtbar auf 1 von 22 Karten). Der erste Transfer
  // materialisiert sie, danach zählt wieder ownCount.
  const recipeCount = ownCount === 0 ? (meal.recipe_ingredient_count ?? 0) : 0;
  const ingCount    = ownCount || recipeCount;
  const ingLabel    = ingCount > 0 ? t('meals.ingredientCount', { count: ingCount }) : '';
  const ingDoneLabel = ownCount > 0 && ingDone === ownCount ? ' ✓' : '';
  // Und nur, wenn der Server den Transfer annaehme: Pfad-Guard (`meals`) UND
  // Einkaufs-Recht (#1290). Ohne eines davon endete der Knopf im 403.
  const canTransfer  = mealCanTransfer(meal);
  // WER KOCHT, STEHT IN DER META-ZEILE, NICHT IM TITEL (#1679). Der Titel ist
  // an jeder Breite der knappste Platz der Karte - 148px am Board, eine
  // Zeile neben Griff und Aktionen am Telefon - und jedes Zeichen dort kostet
  // ihn Buchstaben. Die Zeile darunter traegt schon die Zutatenzahl und hat
  // Luft; der Avatar steht davor. Bei `read` bleibt er stehen: er ist
  // Zustand, keine Handlung (Regel 2).
  const cookMark = mealCookMark(meal);
  const recurrenceBadge = meal.recurrence_template_id
    ? html`<span class="meal-card__recurrence" aria-label="${t('meals.recurrenceBadge')}"><i data-lucide="repeat-2" class="icon-sm" aria-hidden="true"></i></span>`
    : nothing;
  const reminderBadge = meal.has_reminder
    ? html`<span class="meal-card__reminder" aria-label="${t('meals.reminderBadge')}" title="${t('meals.reminderBadge')}"><i data-lucide="bell" class="icon-sm" aria-hidden="true"></i></span>`
    : nothing;
  const withThumb = Boolean(meal.recipe_has_own_image || meal.recipe_has_image);

  // Die Karte ist bewusst KEIN Button: sie trägt Buttons und einen Link, und
  // interaktiver Inhalt in einem Button ist invalides HTML - Screenreader
  // verlieren dann die inneren Aktionen (Critique 2026-08-17). Das Öffnen
  // gehört der Titelfläche; die Aktionen stehen daneben, nicht darin.
  //
  // Der Ziehgriff (#1317) gehoert der schmalen Zeile. Dort liegt der
  // Wochenplan im vertikalen Scroller (.app-content, pan-y), und der Browser
  // nahm jeden Zug an der Karte als Scroll und brach den Pointer mit
  // pointercancel ab. Der Griff traegt als einzige Stelle `touch-action:
  // none` (meals.css), der Rest der Zeile bleibt dem Scrollen. Kein Button:
  // wie im Kategorie-Manager (role="img") ist er eine Zeigergeste ohne eigene
  // Tastaturhandlung - der Weg ohne Zeiger ist das Datum im Bearbeiten-
  // Dialog. Er steht AUSSERHALB von .meal-card__actions, die wireDragDrop
  // ausnimmt. Ausserhalb der schmalen Fassung ist er ausgeblendet: dort
  // greift die Maus weiter die ganze Karte.
  //
  // DER TYP STEHT ALS VORSATZ IM TITEL (R9 M6). Mobil ist eine Mahlzeit eine
  // Zeile im Tagestraeger, und das Typ-Label kostete dort eine eigene
  // Overline-Zeile ueber jeder Karte. `.meal-card__type` steht deshalb vor
  // dem Namen und ist nur in der schmalen Fassung sichtbar (meals.css); am
  // Board und am Tablet traegt weiter das Slot-Label den Typ. Nebenbei nennt
  // der Oeffnen-Knopf damit mobil auch die Mahlzeit, nicht nur das Gericht.
  //
  // DIE ZEICHEN NENNEN SICH UNTER DEM ZEIGER (R22 S9, Critique a2): Kochmuetze
  // und Wagen standen ohne Wort auf jeder Karte - ein Wort passt in die
  // 148px-Spalte nicht neben zwei Ziele, also traegt `title` den Namen,
  // den `aria-label` dem Vorleser schon gab.
  //
  // KEIN PAPIERKORB AUF DER KARTE (Entscheidung 2026-10-07, benannte
  // Ausnahme vom Mehr-Knopf): 27 Karten trugen als einziges
  // wiederkehrendes Zeichen einen Papierkorb. Loeschen lebt im
  // Dialog der Mahlzeit, links im Fuss - einen Tipp auf die Karte
  // entfernt und mobil seit R8 der einzige Weg. Ein Mehr-Knopf mit
  // einem Eintrag waere dieselbe Dichte fuer denselben Weg.
  return html`
      <div class="meal-card" data-meal-id="${meal.id}">
        <button type="button" class="meal-card__open${withThumb ? ' meal-card__open--with-thumb' : ''}"
           data-action="meal-details"
           data-meal-id="${meal.id}">
          ${withThumb ? foreign(recipeThumbHtml({
            recipeId: meal.recipe_id,
            hasImage: meal.recipe_has_image,
            hasOwnImage: meal.recipe_has_own_image,
            imageVersion: meal.recipe_image_version,
            className: 'meal-card__thumb',
          })) : nothing}
          <span class="meal-card__title"><span class="meal-card__type">${type.label}</span><span class="meal-card__title-text">${meal.title}</span>${recurrenceBadge}${reminderBadge}</span>
          ${ingLabel || cookMark !== nothing ? html`<span class="meal-card__meta">
            ${cookMark}${ingLabel ? html`<span class="meal-card__ingredients-count">${ingLabel}${ingDoneLabel}</span>` : nothing}
          </span>` : nothing}${ro ? foreign(readRowHintHtml()) : nothing}
        </button>
        ${ro ? nothing : html`<span class="meal-card__drag" role="img"
              aria-label="${t('meals.dragHandle', { title: meal.title })}">
          <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
        </span>`}
        <div class="meal-card__actions">
          ${recipeLink(meal)}
          ${canTransfer ? html`<button class="meal-card__action-btn meal-card__action-btn--shopping"
            data-action="transfer-meal"
            data-meal-id="${meal.id}"
            aria-label="${t('common.toShoppingListNamed', { title: meal.title })}"
            title="${t('common.toShoppingList')}"
          ><i data-lucide="shopping-cart" class="icon-md" aria-hidden="true"></i></button>` : nothing}
        </div>
      </div>
    `;
}

/** The link of a card to its recipe: the own recipe page, else the external recipe, else none. */
function recipeLink(meal: Meal): Markup {
  if (meal.recipe_id && recipesReachable()) {
    return html`<a class="meal-card__action-btn meal-card__action-btn--recipe"
            data-action="open-linked-recipe"
            href="/recipes?open=${encodeURIComponent(meal.recipe_id)}"
            aria-label="${t('meals.viewRecipeNamed', { title: meal.title })}"
            title="${t('meals.openRecipe')}"
          ><i data-lucide="chef-hat" class="icon-md" aria-hidden="true"></i></a>`;
  }
  const external = externalHref(meal.recipe_url);
  if (!external) return nothing;
  return html`<a class="meal-card__action-btn meal-card__action-btn--recipe"
            data-action="open-recipe"
            href=${safeUrl(external)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="${t('meals.openRecipeNamed', { title: meal.title })}"
            title="${t('meals.openRecipe')}"
          ><i data-lucide="link" class="icon-md" aria-hidden="true"></i></a>`;
}
