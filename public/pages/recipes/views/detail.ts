/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { t } from '/i18n.js';
import { externalHref } from '/utils/html.js';
import { categoryLabel } from '/utils/shopping-categories.js';
import { mayTransferRecipeToShopping } from '/utils/kitchen-transfer.js';
import { normalizeRecipeMealTypes } from '/shared/recipe-meal-types.js';
import { scaleQuantityText } from '/utils/scale-quantity.js';
import { wireServingsSteppers, servingsStepperHtml, setServingsValue } from '/utils/servings-stepper.js';
import { recipeHeroEl } from '/utils/recipe-thumb.js';
import { readOnly, mayPlanRecipe, mayTakeFromPantry } from '../access.ts';
import { mealTypeOptions } from '../data.ts';
import { state, chosenFactor, chosenServings, recipesMod } from '../state.ts';
import { pantryMatchEl, pantryMatchBulkEl } from './pantry-match.ts';
import type { Recipe, RecipeIngredient } from '../types.ts';

/**
 * Der Inhalt eines Rezeptdetails: Mahlzeit-Chips, Zutaten samt Vorrats-
 * Zuordnung, Notizen und die beiden Kreislauf-Ausgaenge. EINE Quelle fuer
 * zwei Orte - den Aufklapper der Zeile (unter der Schwelle) und die
 * Detailspalte (Liste + Detail), damit beide nie auseinanderlaufen.
 */
export function fillRecipeDetail(detail: HTMLElement, recipe: Recipe) {
  const ingredients = recipe.ingredients ?? [];
  const mealTypes = normalizeRecipeMealTypes(recipe.meal_types as string[] | string | null | undefined);
  // Das eigene Bild als Kopf des Details (R16) - ohne Bild kein Platzhalterblock
  // (utils/recipe-thumb.js). OHNE BILD BEGINNT DAS DETAIL MIT SEINEM INHALT
  // (R20, Entscheidung Ulas 2026-10-17): das flache Band im Kuechenton aus R18
  // ist weg - am Desktop stand es als 480px breiter Stummel ueber den Zutaten,
  // und den Titel traegt der Kopf des Rahmens ohnehin. Scheitert ein Bild beim
  // Laden, nimmt es seinen Rahmen mit (keine Luecke, kein Ersatz).
  const hero = recipeHeroEl({ recipeId: recipe.id, hasOwnImage: recipe.has_own_image as boolean });
  if (hero) detail.appendChild(hero);

  // Chips nur, wenn sie unterscheiden: gilt ein Rezept für alle Mahlzeiten,
  // ist die volle Chip-Reihe reine Ornamentik (Audit A1-21). Das
  // Herkunfts-Badge sitzt jetzt schon in der Zeilenüberschrift (immer sichtbar,
  // nicht erst nach dem Aufklappen) und wird hier nicht noch einmal gezeigt.
  //
  // BEI `read` IMMER (Regel 9 in utils/module-access.js): im Formular stehen
  // die Mahlzeiten als Chips, und wer es nicht oeffnen darf, saehe „gilt fuer
  // alle" sonst nur daran, dass hier nichts steht.
  const showMealTypeBadges = mealTypes.length && (readOnly() || mealTypes.length < mealTypeOptions().length);
  if (showMealTypeBadges) {
    const badges = document.createElement('div');
    badges.className = 'recipe-card__meal-types';
    badges.append(...mealTypeOptions()
      .filter((option) => mealTypes.includes(option.key))
      .map((option) => {
        const badge = document.createElement('span');
        badge.className = `meal-type-badge meal-type-badge--${option.key}`;
        badge.textContent = option.label;
        return badge;
      }));
    detail.appendChild(badges);
  } else if (!mealTypes.length) {
    // Keine Mahlzeit ist eine Aussage und braucht ein Wort: Das Rezept fällt
    // aus Menüplan und Zufallsauswahl heraus (#750). Ohne Hinweis wäre der
    // Zustand von „gilt für alle" nur daran zu unterscheiden, dass hier
    // nichts steht - und genau diese Stille war der gemeldete Fehler.
    const none = document.createElement('div');
    none.className = 'recipe-card__meal-types';
    const badge = document.createElement('span');
    badge.className = 'meal-type-badge meal-type-badge--none';
    badge.textContent = t('recipes.mealTypeNone');
    none.appendChild(badge);
    detail.appendChild(none);
  }

  // VOLLSTÄNDIGE Zutatenliste, nicht die ersten vier: das Kürzen war nur
  // nötig, um die Kartenhöhe zu bändigen. Ein Detail, das sich öffnet, hat
  // keinen Grund, etwas zu verschweigen.
  if (ingredients.length) {
    detail.appendChild(ingredientsSectionEl(recipe));
    wireServingsSteppers(detail, (stepper: HTMLElement, value: number, factor: number) => {
      state.servingsChoice.set(recipe.id, value);
      rescaleIngredientSections(recipe, value, factor);
    });
  }

  if (recipe.notes) {
    const section = detailSectionEl(t('recipes.notesLabel'));
    const notes = document.createElement('p');
    notes.className = 'recipe-detail__notes';
    notes.textContent = recipe.notes;
    section.appendChild(notes);
    detail.appendChild(section);
  }

  // Die beiden Kreislauf-Ausgänge stehen im Detail, nicht in der Zeile, und
  // sind dort BESCHRIFTET. Grund: derselbe Weg hieß im Modul dreimal etwas
  // anderes - ein 24px-Glyph im Essensplan, ein 48px-Glyph im Vorrat, ein
  // 167px-Pill in den Rezepten (Critique 2026-07-30). Und man entscheidet
  // sich fürs Einplanen, nachdem man gesehen hat, was drin ist. Der Preis
  // ist ein zusätzlicher Tap für den häufigsten Weg; die Zeile bleibt dafür
  // scanbar und auf 393px ohne fünf konkurrierende Bedienelemente.
  const detailActions = document.createElement('div');
  detailActions.className = 'recipe-detail__actions';
  // Fuer syncPantryTakeButton(): die erste Zuordnung bringt den Knopf mit.
  detailActions.dataset.recipeId = String(recipe.id);

  // „In den Essensplan" legt eine Mahlzeit an - ohne Schreibrecht entfaellt
  // der Knopf (Regel 2), der Riegel dazu steht in planRecipe().
  // SEKUNDAER (R19): der Fuss von Leseblatt und Detailspalte traegt
  // Bearbeiten als den EINEN Primaerknopf (withPrimaryEdit); zwei gefuellte
  // Knoepfe in einer Ansicht stritten um die Hauptaktion.
  if (mayPlanRecipe()) {
    const addToMeals = document.createElement('button');
    addToMeals.className = 'btn btn--secondary';
    addToMeals.type = 'button';
    addToMeals.dataset.action = 'add-to-meals';
    addToMeals.dataset.id = String(recipe.id);
    addToMeals.textContent = t('recipes.addToMeals');
    detailActions.appendChild(addToMeals);
  }

  const addToShopping = shoppingTransferButton(recipe, ingredients);
  if (addToShopping) detailActions.appendChild(addToShopping);

  const takeFromPantry = pantryTakeButton(recipe, ingredients);
  if (takeFromPantry) detailActions.appendChild(takeFromPantry);

  const recipeHref = externalHref(recipe.recipe_url);
  if (recipeHref) {
    const link = document.createElement('a');
    link.className = 'btn btn--ghost';
    link.href = recipeHref;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.insertAdjacentHTML('beforeend',
      '<i data-lucide="external-link" class="icon-md" aria-hidden="true"></i>');
    const linkLabel = document.createElement('span');
    linkLabel.textContent = t('recipes.openLink');
    link.appendChild(linkLabel);
    detailActions.appendChild(link);
  }

  // Bei `read` ohne Einkaufsrecht und ohne Link bliebe eine leere Leiste.
  if (detailActions.childNodes.length) detail.appendChild(detailActions);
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
function detailSectionEl(title: string, { headExtraHtml = '' }: { headExtraHtml?: string } = {}) {
  const section = document.createElement('section');
  section.className = 'recipe-detail__section';
  const heading = document.createElement('h3');
  heading.className = 'recipe-detail__section-title u-section-title u-compact';
  heading.textContent = title;
  if (!headExtraHtml) {
    section.appendChild(heading);
    return section;
  }
  // Ueberschrift plus Werkzeug in EINER Zeile (Portionen-Stepper, R24 E12).
  const head = document.createElement('div');
  head.className = 'recipe-detail__section-head';
  head.appendChild(heading);
  head.insertAdjacentHTML('beforeend', headExtraHtml);
  section.appendChild(head);
  return section;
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
  // Portionen in Vielfachen (utils/servings-stepper.js).
  const factor = chosenFactor(recipe);
  const section = detailSectionEl(t('recipes.ingredientsLabel'), {
    headExtraHtml: servingsStepperHtml({
      id: `recipe-servings-${recipe.id}-${++recipesMod._stepperSeq}`,
      base: recipe.servings ?? null,
      value: chosenServings(recipe),
    }),
  });
  section.classList.add('recipe-detail__ingredients-section');
  section.dataset.recipeId = String(recipe.id);
  const ul = document.createElement('ul');
  ul.className = 'recipe-detail__ingredients';
  for (const ing of ingredients) {
    const item = document.createElement('li');
    item.className = 'recipe-detail__ingredient';
    const label = document.createElement('span');
    label.className = 'recipe-detail__ingredient-name';
    // DIE MENGE HAT IHRE EIGENE SPALTE (Critique R18): rechtsbuendig und in
    // gleich breiten Ziffern vor dem Namen, sodass "200 g", "1 EL" und "2"
    // an EINER Kante enden und die Namen an einer beginnen. Vorher stand sie
    // im selben Text ("200 g · Mehl") - jede Zeile begann woanders. Die Zelle
    // steht auch ohne Menge da (leer), damit der Name seine Spalte haelt.
    const quantity = document.createElement('span');
    quantity.className = 'recipe-detail__ingredient-quantity';
    quantity.dataset.quantity = ing.quantity ?? '';
    quantity.textContent = scaleQuantityText(ing.quantity ?? '', factor) ?? '';
    item.appendChild(quantity);
    label.textContent = ing.name;
    item.appendChild(label);
    // Die Einkaufskategorie steht sonst NUR im Formular. Bei `read` deshalb
    // hier, wo der Tipp landet (Regel 9) - als Text, nicht als Auswahl.
    // IM Namen statt als drittes Kind: die Zeile verteilt ihre Kinder auf die
    // beiden Raender (Zutat links, Zuordnung rechts, recipes.css).
    if (readOnly() && ing.category) {
      const category = document.createElement('span');
      category.className = 'recipe-detail__ingredient-category';
      category.textContent = categoryLabel(ing.category);
      label.append(' ', category);
    }
    item.appendChild(pantryMatchEl(recipe, ing));
    ul.appendChild(item);
  }
  section.appendChild(ul);
  const bulk = pantryMatchBulkEl(recipe);
  if (bulk) section.appendChild(bulk);
  return section;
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

/** Baut jeden Zutaten-Abschnitt dieses Rezepts neu (Aufklapper + Spalte). */
export function renderIngredientSections(recipe: Recipe) {
  const sections = recipesMod._container?.querySelectorAll(
    `.recipe-detail__ingredients-section[data-recipe-id="${CSS.escape(String(recipe.id))}"]`) ?? [];
  for (const el of sections) el.replaceWith(ingredientsSectionEl(recipe));
  if (sections.length && window.lucide) window.lucide.createIcons({ el: recipesMod._container });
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
  const bars = recipesMod._container?.querySelectorAll(
    `.recipe-detail__actions[data-recipe-id="${CSS.escape(String(recipe.id))}"]`) ?? [];
  for (const bar of bars) {
    const current = bar.querySelector('[data-action="take-from-pantry"]');
    const wanted = pantryTakeButton(recipe, recipe.ingredients ?? []);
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
  if (!state.lists.length || !ingredients.length) return null;
  if (!mayTransferRecipeToShopping(recipe.id)) return null;
  const btn = document.createElement('button');
  btn.className = 'btn btn--secondary';
  btn.type = 'button';
  btn.dataset.action = 'to-shopping';
  btn.dataset.id = String(recipe.id);
  btn.textContent = t('common.toShoppingList');
  return btn;
}

/**
 * Der Knopf „Aus dem Vorrat nehmen" im Rezeptdetail - oder `null`, wenn er
 * nichts ausloesen koennte: ohne Recht oder ohne eine einzige zugeordnete
 * Zutat (dann fuehrt der Weg erst ueber „mit dem Vorrat verknuepfen").
 * @param {{ id: number }} recipe
 * @param {{ pantry_product_id?: number | null }[]} ingredients
 */
function pantryTakeButton(recipe: Recipe, ingredients: RecipeIngredient[]) {
  if (!ingredients.some((ing) => ing.pantry_product_id)) return null;
  if (!mayTakeFromPantry(recipe.id)) return null;
  const btn = document.createElement('button');
  btn.className = 'btn btn--secondary';
  btn.type = 'button';
  btn.dataset.action = 'take-from-pantry';
  btn.dataset.id = String(recipe.id);
  btn.textContent = t('recipes.takeFromPantry');
  return btn;
}
