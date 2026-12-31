/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { elementsOf, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { externalHref } from '/utils/html.ts';
import { categoryLabel } from '/utils/shopping-categories.ts';
import { mayTransferRecipeToShopping } from '/utils/kitchen-transfer.ts';
import { normalizeRecipeMealTypes } from '/shared/recipe-meal-types.ts';
import { scaleQuantityText } from '/utils/scale-quantity.ts';
import { wireServingsSteppers, servingsStepperHtml, setServingsValue } from '/utils/servings-stepper.ts';
import { recipeHeroEl } from '/utils/recipe-thumb.ts';
import { readOnly, mayPlanRecipe, mayTakeFromPantry, mayLogRecipe } from '../access.ts';
import { statedNutrients, nutritionListMarkup } from './nutrition.ts';
import { mealTypeOptions } from '../data.ts';
import { state, chosenFactor, chosenServings, recipesMod } from '../state.ts';
import { pantryMatchEl, pantryMatchBulkEl } from './pantry-match.ts';
import { usuallyAtHomeEl } from './usual-ingredient.ts';
import { recipeDetailStockSummaryEl } from './cookable-filter.ts';
import type { Recipe, RecipeIngredient } from '../types.ts';

/** Laufende Nummer fuer eindeutige IDs der Zutatengruppen-Ueberschriften (aria-labelledby). */
let groupHeadingSeq = 0;

/**
 * Der Inhalt eines Rezeptdetails: Mahlzeit-Chips, Zutaten samt Vorrats-
 * Zuordnung, Zubereitung, Notizen und die beiden Kreislauf-Ausgaenge. EINE Quelle fuer
 * zwei Orte - den Aufklapper der Zeile (unter der Schwelle) und die
 * Detailspalte (Liste + Detail), damit beide nie auseinanderlaufen.
 */
export function fillRecipeDetail(detail: HTMLElement, recipe: Recipe) {
  const ingredients = recipe.ingredients ?? [];
  const mealTypes = normalizeRecipeMealTypes(recipe.meal_types as string[] | string | null | undefined);
  // Das eigene Bild als Kopf des Details (R16) - ohne Bild kein Platzhalterblock
  // (utils/recipe-thumb.ts). OHNE BILD BEGINNT DAS DETAIL MIT SEINEM INHALT
  // (R20, Entscheidung Ulas 2026-10-17): das flache Band im Kuechenton aus R18
  // ist weg - am Desktop stand es als 480px breiter Stummel ueber den Zutaten,
  // und den Titel traegt der Kopf des Rahmens ohnehin. Scheitert ein Bild beim
  // Laden, nimmt es seinen Rahmen mit (keine Luecke, kein Ersatz).
  // Das Bild baut utils/recipe-thumb.ts als Knoten (samt Fehler-Zuhoerer): es
  // steht vor dem gezeichneten Inhalt, nicht als Wert darin.
  const hero = recipeHeroEl({ recipeId: recipe.id, hasOwnImage: recipe.has_own_image as boolean });
  if (hero) detail.appendChild(hero);

  // Chips nur, wenn sie unterscheiden: gilt ein Rezept für alle Mahlzeiten,
  // ist die volle Chip-Reihe reine Ornamentik (Audit A1-21). Das
  // Herkunfts-Badge sitzt jetzt schon in der Zeilenüberschrift (immer sichtbar,
  // nicht erst nach dem Aufklappen) und wird hier nicht noch einmal gezeigt.
  //
  // BEI `read` IMMER (Regel 9 in utils/module-access.ts): im Formular stehen
  // die Mahlzeiten als Chips, und wer es nicht oeffnen darf, saehe „gilt fuer
  // alle" sonst nur daran, dass hier nichts steht.
  const showMealTypeBadges = mealTypes.length && (readOnly() || mealTypes.length < mealTypeOptions().length);
  //
  // Keine Mahlzeit ist eine Aussage und braucht ein Wort: Das Rezept fällt
  // aus Menüplan und Zufallsauswahl heraus (#750). Ohne Hinweis wäre der
  // Zustand von „gilt für alle" nur daran zu unterscheiden, dass hier
  // nichts steht - und genau diese Stille war der gemeldete Fehler.
  let mealTypeBadges: Markup = nothing;
  if (showMealTypeBadges) {
    mealTypeBadges = html`<div class="recipe-card__meal-types">${mealTypeOptions()
      .filter((option) => mealTypes.includes(option.key))
      .map((option) => html`<span class="meal-type-badge meal-type-badge--${option.key}">${option.label}</span>`)}</div>`;
  } else if (!mealTypes.length) {
    mealTypeBadges = html`<div class="recipe-card__meal-types"><span class="meal-type-badge meal-type-badge--none">${t('recipes.mealTypeNone')}</span></div>`;
  }

  // VOLLSTÄNDIGE Zutatenliste, nicht die ersten vier: das Kürzen war nur
  // nötig, um die Kartenhöhe zu bändigen. Ein Detail, das sich öffnet, hat
  // keinen Grund, etwas zu verschweigen.
  const ingredientsPart = ingredients.length ? ingredientsSectionEl(recipe) : nothing;

  const preparation = recipe.preparation
    ? detailSection(t('recipes.preparationLabel'), html`<p class="recipe-detail__preparation">${recipe.preparation}</p>`)
    : nothing;

  const notes = recipe.notes
    ? detailSection(t('recipes.notesLabel'), html`<p class="recipe-detail__notes">${recipe.notes}</p>`)
    : nothing;

  // Werte je Portion (#1327): nur die angegebenen, ohne Angabe kein Abschnitt.
  const stated = statedNutrients(recipe).length > 0;
  const nutrition = stated ? detailSection(t('recipes.nutritionLabel'), nutritionListMarkup(recipe)) : nothing;

  // Die beiden Kreislauf-Ausgänge stehen im Detail, nicht in der Zeile, und
  // sind dort BESCHRIFTET. Grund: derselbe Weg hieß im Modul dreimal etwas
  // anderes - ein 24px-Glyph im Essensplan, ein 48px-Glyph im Vorrat, ein
  // 167px-Pill in den Rezepten (Critique 2026-07-30). Und man entscheidet
  // sich fürs Einplanen, nachdem man gesehen hat, was drin ist. Der Preis
  // ist ein zusätzlicher Tap für den häufigsten Weg; die Zeile bleibt dafür
  // scanbar und auf 393px ohne fünf konkurrierende Bedienelemente.
  //
  // `data-recipe-id` fuer syncPantryTakeButton(): die erste Zuordnung bringt
  // den Knopf mit.
  //
  // „In den Essensplan" legt eine Mahlzeit an - ohne Schreibrecht entfaellt
  // der Knopf (Regel 2), der Riegel dazu steht in planRecipe().
  // SEKUNDAER (R19): der Fuss von Leseblatt und Detailspalte traegt
  // Bearbeiten als den EINEN Primaerknopf (withPrimaryEdit); zwei gefuellte
  // Knoepfe in einer Ansicht stritten um die Hauptaktion.
  const addToMeals = mayPlanRecipe()
    ? html`<button class="btn btn--secondary" type="button" data-action="add-to-meals" data-id="${recipe.id}">${t('recipes.addToMeals')}</button>`
    : nothing;
  // Schreibt in das Gesundheits-Tagebuch, nicht in die Kueche: ohne dieses
  // Recht (oder ohne einen einzigen Wert) kein Knopf.
  const logEaten = stated && mayLogRecipe()
    ? html`<button class="btn btn--secondary" type="button" data-action="log-eaten" data-id="${recipe.id}">${t('recipes.logEaten')}</button>`
    : nothing;
  const addToShopping = shoppingTransferButton(recipe, ingredients);
  const takeFromPantry = pantryTakeButton(recipe, ingredients);
  const recipeHref = externalHref(recipe.recipe_url);
  const link = recipeHref
    ? html`<a class="btn btn--ghost" href=${safeUrl(recipeHref)} target="_blank" rel="noopener noreferrer"><i data-lucide="external-link" class="icon-md" aria-hidden="true"></i><span>${t('recipes.openLink')}</span></a>`
    : nothing;

  // Bei `read` ohne Einkaufsrecht und ohne Link bliebe eine leere Leiste.
  const actions = [addToMeals, addToShopping, takeFromPantry, logEaten, link].every((part) => part === nothing)
    ? nothing
    : html`<div class="recipe-detail__actions" data-recipe-id="${recipe.id}">${addToMeals}${addToShopping}${takeFromPantry}${logEaten}${link}</div>`;

  detail.append(...elementsOf(html`${mealTypeBadges}${ingredientsPart}${preparation}${nutrition}${notes}${actions}`, detail.ownerDocument));
  if (ingredients.length) {
    wireServingsSteppers(detail, (stepper: HTMLElement, value: number, factor: number) => {
      state.servingsChoice.set(recipe.id, value);
      rescaleIngredientSections(recipe, value, factor);
    });
  }
}

/* ABSCHNITTSKOEPFE, DIE MAN ANSPRINGEN KANN (Re-Critique 2026-09-27, W2).
 *
 * Zutaten und Notizen standen als zwei gleich graue 17px-Bloecke untereinander,
 * ohne Wort dafuer, was sie sind - das Detail las sich wie ein Formular-Nachdruck,
 * nicht wie ein Rezept, und die Ueberschriften-Navigation eines Screenreaders
 * fand darin nichts. Jetzt traegt jeder Abschnitt eine echte Ueberschrift in der
 * Bereichsrolle (`u-section-title u-compact`, typography.css). Eine Stufe unter
 * dem Rezepttitel: der ist im Aufklapper wie in der Detailspalte ein <h2>
 * (`recipe-row__heading`, `detailPaneHeaderEl`). Die Worte sind die Feldnamen
 * des Formulars - dieselbe Sache heisst an beiden Stellen gleich. */
function detailSection(title: string, content: Markup, { headExtraHtml = '', extraClass = '', recipeId = null }: {
  headExtraHtml?: string; extraClass?: string; recipeId?: number | null;
} = {}) {
  const heading = html`<h3 class="recipe-detail__section-title u-section-title u-compact">${title}</h3>`;
  // Ueberschrift plus Werkzeug in EINER Zeile (Portionen-Stepper, R24 E12).
  const head = headExtraHtml
    ? html`<div class="recipe-detail__section-head">${heading}${foreign(headExtraHtml)}</div>`
    : heading;
  return html`<section class="recipe-detail__section${extraClass}" data-recipe-id=${recipeId ?? nothing}>${head}${content}</section>`;
}

/**
 * Der Zutaten-Abschnitt als EIN Element mit Rezept-ID, damit eine geaenderte
 * Zuordnung ihn an beiden Orten (Aufklapper und Detailspalte) als Ganzes neu
 * bauen kann - samt Sammelknopf, dessen Zahl sich mitaendert.
 */
function ingredientsSectionEl(recipe: Recipe) {
  const ingredients = recipe.ingredients ?? [];
  // PORTIONEN NEBEN DER UEBERSCHRIFT (R24, E12): „Zutaten ... Portionen − 4 +".
  // Der Stepper rechnet die Mengen darunter live um; ohne gespeicherte
  // Portionen in Vielfachen (utils/servings-stepper.ts).
  const factor = chosenFactor(recipe);
  const headExtraHtml = servingsStepperHtml({
    id: `recipe-servings-${recipe.id}-${++recipesMod._stepperSeq}`,
    base: recipe.servings ?? null,
    value: chosenServings(recipe),
  });
  // DIE MENGE HAT IHRE EIGENE SPALTE (Critique R18): rechtsbuendig und in
  // gleich breiten Ziffern vor dem Namen, sodass "200 g", "1 EL" und "2"
  // an EINER Kante enden und die Namen an einer beginnen. Vorher stand sie
  // im selben Text ("200 g · Mehl") - jede Zeile begann woanders. Die Zelle
  // steht auch ohne Menge da (leer), damit der Name seine Spalte haelt.
  //
  // Die Einkaufskategorie steht sonst NUR im Formular. Bei `read` deshalb
  // hier, wo der Tipp landet (Regel 9) - als Text, nicht als Auswahl.
  // IM Namen statt als drittes Kind: die Zeile verteilt ihre Kinder auf die
  // beiden Raender (Zutat links, Zuordnung rechts, recipes.css).
  // Vorrats-Zuordnung und "meist zu Hause" (#3792) teilen sich die dritte Spalte:
  // beide koennen fehlen, eine kann, oder beide stehen zusammen - dann als EIN
  // Kind der Zeile, sonst wuerde ein viertes Kind das Subgrid aus drei Spalten
  // sprengen (siehe @supports weiter unten).
  const extras = (ing: RecipeIngredient) => {
    const pantry = pantryMatchEl(recipe, ing);
    const usual = usuallyAtHomeEl(recipe, ing);
    if (pantry === nothing) return usual;
    if (usual === nothing) return pantry;
    return html`<span class="recipe-detail__ingredient-extras">${pantry}${usual}</span>`;
  };
  const row = (ing: RecipeIngredient) => html`<li class="recipe-detail__ingredient"><span class="recipe-detail__ingredient-quantity" data-quantity="${ing.quantity ?? ''}">${scaleQuantityText(ing.quantity ?? '', factor) ?? ''}</span><span class="recipe-detail__ingredient-name">${ing.name}${readOnly() && ing.category
    ? html` <span class="recipe-detail__ingredient-category">${categoryLabel(ing.category)}</span>`
    : nothing}</span>${extras(ing)}</li>`;
  // Die Gruppe steht an ihrer ersten Zutat (#2822). Jede Gruppe ist eine eigene
  // Liste mit Ueberschrift davor statt ein <li>, damit Screenreader nur Zutaten
  // zaehlen (#4004); die Mengenspalte teilt der Rahmen per subgrid.
  const groups: Array<{ title: string | null; items: RecipeIngredient[] }> = [];
  for (const ing of ingredients) {
    const title = ing.group_title?.trim() || null;
    if (title || !groups.length) groups.push({ title, items: [ing] });
    else groups[groups.length - 1].items.push(ing);
  }
  const hasGroups = groups.some((group) => group.title !== null);
  const list = hasGroups
    ? html`<div class="recipe-detail__ingredients">${groups.map((group) => {
      if (!group.title) return html`<ul class="recipe-detail__ingredient-group" role="list">${group.items.map(row)}</ul>`;
      const headingId = `recipe-ingredient-group-${recipe.id}-${++groupHeadingSeq}`;
      return html`<h4 class="recipe-detail__ingredient-group-title" id="${headingId}">${group.title}</h4><ul class="recipe-detail__ingredient-group" role="list" aria-labelledby="${headingId}">${group.items.map(row)}</ul>`;
    })}</div>`
    : html`<ul class="recipe-detail__ingredients">${ingredients.map(row)}</ul>`;
  const summary = recipeDetailStockSummaryEl(recipe);
  const bulk = pantryMatchBulkEl(recipe);
  return detailSection(t('recipes.ingredientsLabel'),
    html`${summary}${list}${bulk}`,
    { headExtraHtml, extraClass: ' recipe-detail__ingredients-section', recipeId: recipe.id });
}

/**
 * Rechnet die Mengen jedes Zutaten-Abschnitts dieses Rezepts um (Spalte und
 * offenes Blatt) - im Platz, ohne Neubau: der Fokus bleibt auf dem Stepper.
 */
function rescaleIngredientSections(recipe: Recipe, value: number, factor: number) {
  const sel = `.recipe-detail__ingredients-section[data-recipe-id="${CSS.escape(String(recipe.id))}"]`;
  for (const section of document.querySelectorAll(sel)) {
    const stepper = section.querySelector<HTMLElement>('[data-servings-stepper]');
    if (stepper && Number(stepper.dataset.value) !== value) setServingsValue(stepper, value);
    for (const cell of section.querySelectorAll<HTMLElement>('.recipe-detail__ingredient-quantity')) {
      cell.textContent = scaleQuantityText(cell.dataset.quantity ?? '', factor) ?? '';
    }
  }
}

/** Baut jeden Zutaten-Abschnitt dieses Rezepts neu: in der Spalte und im offenen Blatt, das ausserhalb der Seite liegt. */
export function renderIngredientSections(recipe: Recipe) {
  const sections = document.querySelectorAll(
    `.recipe-detail__ingredients-section[data-recipe-id="${CSS.escape(String(recipe.id))}"]`);
  // Die Icons des neuen Abschnitts bringt elementsOf() mit (ingredientsSectionEl).
  for (const el of sections) el.replaceWith(...elementsOf(ingredientsSectionEl(recipe), el.ownerDocument));
  syncPantryTakeButton(recipe);
}

/**
 * „Aus dem Vorrat nehmen" steht nur da, wo eine Zutat zugeordnet ist
 * (pantryTakeButton). Die Zuordnung zeichnet aber nur die Zutatenliste neu,
 * nicht die Leiste darunter - ohne diesen Abgleich erschiene der Knopf nach der
 * ersten Zuordnung erst beim naechsten Oeffnen des Details (und ginge nach der
 * letzten nicht weg). Ein Knopf, der schon steht, bleibt (samt `disabled`).
 * @param {any} recipe
 */
function syncPantryTakeButton(recipe: Recipe) {
  const bars = document.querySelectorAll(
    `.recipe-detail__actions[data-recipe-id="${CSS.escape(String(recipe.id))}"]`);
  for (const bar of bars) {
    const current = bar.querySelector('[data-action="take-from-pantry"]');
    const markup = pantryTakeButton(recipe, recipe.ingredients ?? []);
    const wanted = markup === nothing ? null : elementsOf(markup, bar.ownerDocument)[0];
    if (current && !wanted) current.remove();
    if (current || !wanted) continue;
    // Vor dem Link zur Quelle, wie beim ersten Zeichnen (fillRecipeDetail).
    const link = bar.querySelector('a.btn');
    if (link) bar.insertBefore(wanted, link);
    else bar.appendChild(wanted);
  }
}

/**
 * Der Knopf „Auf die Einkaufsliste" im Rezeptdetail - oder `null`, wenn er
 * nichts ausloesen koennte: ohne Liste, ohne Zutaten, oder weil der Server ihn
 * abwiese. Das sind ZWEI Riegel (#1290): `/recipes` misst der Pfad-Guard als
 * `meals`, die Route verlangt dazu `shopping`. Mit `shopping: read` laedt
 * `state.lists` trotzdem - die Liste allein ist also keine Erlaubnis.
 */
export function shoppingTransferButton(recipe: Recipe, ingredients: RecipeIngredient[]) {
  if (!state.lists.length || !ingredients.length) return nothing;
  if (!mayTransferRecipeToShopping(recipe.id)) return nothing;
  return html`<button class="btn btn--secondary" type="button" data-action="to-shopping" data-id="${recipe.id}">${t('common.toShoppingList')}</button>`;
}

/**
 * Der Knopf „Aus dem Vorrat nehmen" im Rezeptdetail - oder `null`, wenn er
 * nichts ausloesen koennte: ohne Recht oder ohne eine einzige zugeordnete
 * Zutat (dann fuehrt der Weg erst ueber „mit dem Vorrat verknuepfen").
 * @param {{ id: number }} recipe
 * @param {{ pantry_product_id?: number | null }[]} ingredients
 */
function pantryTakeButton(recipe: Recipe, ingredients: RecipeIngredient[]) {
  if (!ingredients.some((ing) => ing.pantry_product_id)) return nothing;
  if (!mayTakeFromPantry(recipe.id)) return nothing;
  return html`<button class="btn btn--secondary" type="button" data-action="take-from-pantry" data-id="${recipe.id}">${t('recipes.takeFromPantry')}</button>`;
}
