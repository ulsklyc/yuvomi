/**
 * The recipe rail under the plan and its switch.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { wireScrollFade } from '/utils/scroll-fade.ts';
import { t } from '/i18n.js';
import { todayKey } from '/shared/date.ts';
import { normalizeRecipeMealTypes } from '/shared/recipe-meal-types.ts';
import { emptyStateEl } from '/utils/empty-state.ts';
import { syncPopoverMenuItem } from '/utils/popover-menu.ts';
import { nowFields } from '/shared/timezone.ts';
import { recipeThumbHtml, wireRecipeThumbs } from '/utils/recipe-thumb.ts';
import { navigate } from '/shell/navigation.ts';
import { state, mealsState } from '../state.ts';
import { recipeMealTypeOptions } from '../common.ts';
import { readOnly } from '../access.ts';
import { railRecipeTarget } from '../plan-model.ts';
import { openMealModal } from '../dialogs/meal.ts';
import { clearRecipeDropTargets, revealToday } from './week-grid.ts';

/** Rezept aus der Spalte in den Dialog "Mahlzeit hinzufuegen" (Klick/Enter). */
export function planRecipeFromRail(recipeId: string | number | undefined) {
  if (readOnly()) return;
  const recipe = state.recipes.find((r) => r.id === Number(recipeId));
  if (!recipe) return;
  const { date, mealType } = railRecipeTarget({
    recipe,
    weekStart: state.currentWeek!,
    today: todayKey(),
    hour: nowFields()?.hour ?? 12,
    visibleMealTypes: state.visibleMealTypes,
    meals: state.meals,
  });
  openMealModal({ mode: 'create', date, mealType, recipeId: recipe.id });
}

// --------------------------------------------------------
// Rezept-Spalte ein-/ausklappen
// --------------------------------------------------------

const RAIL_STORAGE_KEY = 'yuvomi-meals-rail';

/**
 * Blendet die Rezept-Leiste unter dem Plan aus und ein. Bis R23 war sie eine
 * Spalte rechts (272-320px) und kostete die Woche ihren sechsten und siebten
 * Tag (Critique 2026-07-29); seit D13 steht sie unter dem Plan und nimmt ihm
 * keine Breite. Der Schalter bleibt fuer alle, die den Platz in der Hoehe
 * lieber dem Plan geben.
 */
export function wireRailToggle() {
  // Der Schalter ist ein Eintrag im Werkzeugmenue (Kopfregel mobil) - vorher
  // ein loses Icon im Kopf. Der Haken traegt den Zustand, den dort das
  // Icon-Paar panel-right-open/-close trug.
  const item = mealsState._container!.querySelector('.popover-menu__item[data-action="toggle-rail"]');
  const layout = mealsState._container!.querySelector('.meals-layout');
  if (!item || !layout) {
    // Ohne Schalter keine Entscheidung - die Breite steht trotzdem fest.
    mealsState._railSettled = true;
    revealToday(mealsState._container!.querySelector('#week-grid'));
    return;
  }
  const toolbar = mealsState._container!.querySelector('.meals-toolbar')!;

  const apply = (hidden: boolean) => {
    layout.classList.toggle('meals-layout--rail-hidden', hidden);
    syncPopoverMenuItem(toolbar, 'toggle-rail', !hidden);
  };

  // Default: gemessen, nicht per Breakpoint.
  //
  // Die Rezept-Spalte kostet 272-320px - genau die Breite, die dem Board für
  // die letzten Tage fehlt. Mit ihr zeigte das Board gemessen 4 von 7 Tagen
  // (Critique 2026-07-30). Eine px-Schwelle wäre hier die falsche Antwort: die
  // Zahl der Spalten hängt an den sichtbaren Mahlzeitstypen, und Zoom sowie
  // Schriftgröße verschieben sie zusätzlich. Stattdessen die Frage stellen, um
  // die es geht - passt die Woche mit offener Spalte? -, und nur dann
  // einklappen. Eine bewusste Entscheidung des Nutzers überschreibt den
  // Default dauerhaft (localStorage).
  //
  // SEIT R23 (D13) STEHT DIE LEISTE UNTER DEM PLAN und nimmt der Woche keine
  // Breite mehr - die Messung oben hat nichts mehr zu entscheiden: offen,
  // solange niemand sie bewusst geschlossen hat.
  //
  // NIEDRIGE FENSTER (R24, G3-Mahlzeiten-P2-1): unter 800px Hoehe nahm die
  // Leiste der Woche so viel, dass sie zum eigenen 2D-Scroller wurde und die
  // Snack-Reihe unter der Leiste lag (1024x768). Dort beginnt sie
  // eingeklappt; das Werkzeugmenue blendet sie ein, und eine bewusste Wahl
  // gilt weiter vor dem Vorgabewert.
  let hidden = window.matchMedia?.('(max-height: 799px)')?.matches ?? false;
  let gespeichert = null;
  try { gespeichert = localStorage.getItem(RAIL_STORAGE_KEY); } catch { /* ignore */ }
  if (gespeichert) hidden = gespeichert === 'hidden';
  apply(hidden);
  // Jetzt steht die Breite des Boards fest - erst jetzt die Frage, ob „heute"
  // verdeckt ist (revealToday).
  mealsState._railSettled = true;
  revealToday(mealsState._container!.querySelector('#week-grid'));

  item.addEventListener('click', () => {
    hidden = !layout.classList.contains('meals-layout--rail-hidden');
    apply(hidden);
    try { localStorage.setItem(RAIL_STORAGE_KEY, hidden ? 'hidden' : 'shown'); } catch { /* ignore */ }
  });
}

export function renderRecipeSidebar() {
  const sidebar = mealsState._container!.querySelector('#recipe-sidebar');
  if (!sidebar) return;
  sidebar.replaceChildren();

  const title = document.createElement('h2');
  // Abschnittstitel der Flaeche (20/600, typography.css) - die Leiste ist ein
  // Abschnitt unter dem Plan, kein eigener Seitenkopf (R24, G3-Mahlzeiten-P2-1).
  title.className = 'recipe-sidebar__title u-section-title';
  title.textContent = t('nav.recipes');
  sidebar.appendChild(title);

  // Der Drag-Hinweis erscheint nur, wenn es etwas zu ziehen gibt. Vorher stand
  // „Ziehe Rezepte auf Essens-Slots" unbedingt da - bei leerem Haushalt direkt
  // über „Noch keine Rezepte", also eine Anleitung für etwas, das es nicht gibt.
  // Das war der einzige Text auf dem ersten Screen des Moduls und widersprach
  // sich selbst (Critique P0, 2026-07-29).
  if (!state.recipes.length) {
    // Geteilter Renderer statt nacktem Satz: das Panel war die fünfte Leerfläche
    // im Modul und die einzige, die den Renderer umging - ohne Icon, ohne CTA,
    // direkt neben dem gestalteten Leerzustand des Boards (Critique 2026-07-30).
    sidebar.appendChild(emptyStateEl({
      icon: 'book-text',
      title: t('recipes.emptyTitle'),
      description: t('recipes.emptyDescription'),
      action: {
        tone: 'secondary',
        label: t('recipes.emptyAction'),
        icon: 'plus',
        onClick: () => navigate('/recipes'),
      },
    }));
    if (window.lucide) window.lucide.createIcons({ el: sidebar });
    return;
  }

  const hint = document.createElement('p');
  hint.className = 'recipe-sidebar__hint';
  // Antippen ODER Ziehen (Re-Kritik 2026-09-28): der alte Satz nannte nur das
  // Ziehen, und genau das geht per Tastatur und fuer viele Haende nicht.
  hint.textContent = t('recipes.railHint');
  sidebar.appendChild(hint);

  const list = document.createElement('div');
  list.className = 'recipe-sidebar__list';

  state.recipes.forEach((recipe) => {
    const card = document.createElement('article');
    card.className = 'recipe-sidebar__card';
    card.draggable = true;
    card.dataset.recipeId = String(recipe.id);

    // DIE KARTE IST EIN KNOPF (Re-Kritik 2026-09-28, A4 P1-1). Sie war nur zu
    // ziehen: ohne Fokus, ohne Klick - per Tastatur kam kein Rezept in den
    // Plan, und ein Tipp auf die Karte tat nichts. Der Knopf fuellt die Karte
    // und oeffnet "Mahlzeit hinzufuegen" mit gesetztem Rezept
    // (planRecipeFromRail); das Ziehen bleibt am `article` als Beschleuniger.
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'recipe-sidebar__card-open';
    open.dataset.action = 'plan-recipe';
    open.dataset.recipeId = String(recipe.id);
    open.setAttribute('aria-label', t('meals.planRecipeNamed', { name: recipe.title }));
    card.appendChild(open);

    // BILD UND ZUTATENZAHL (R24, G3-Mahlzeiten-P2-1): die Kachel war nur ein
    // Name - was man einplant, liest man am Bild, und wie viel man dafuer
    // einkauft, an der Zahl. Ein Bild nur, wo es eins gibt (die Regel der
    // Rezeptzeile, rowShowsThumb in recipes.js): eine Kachel ohne Bild bleibt
    // eine Textkachel, kein Platzhalterblock.
    if (recipe.has_own_image || (recipe.source !== 'native' && recipe.provider_has_image)) {
      open.insertAdjacentHTML('beforeend', recipeThumbHtml({
        recipeId: recipe.id,
        hasImage: recipe.provider_has_image,
        hasOwnImage: recipe.has_own_image,
        imageVersion: recipe.provider_updated_at,
        className: 'recipe-sidebar__thumb',
      }));
    }
    const text = document.createElement('span');
    text.className = 'recipe-sidebar__card-text';
    const titleEl = document.createElement('span');
    titleEl.className = 'recipe-sidebar__card-title';
    titleEl.textContent = recipe.title;
    text.appendChild(titleEl);
    const count = recipe.ingredients?.length ?? 0;
    if (count) {
      const meta = document.createElement('span');
      meta.className = 'recipe-sidebar__card-meta';
      meta.textContent = t('meals.ingredientCount', { count });
      text.appendChild(meta);
    }
    open.appendChild(text);

    if (recipe.source !== 'native') {
      const sourceBadgeEl = document.createElement('span');
      sourceBadgeEl.className = `source-badge source-badge--${recipe.source}`;
      sourceBadgeEl.textContent = t(`recipes.source${recipe.source![0].toUpperCase()}${recipe.source!.slice(1)}`);
      if (recipe.provider_account_name) sourceBadgeEl.title = recipe.provider_account_name;
      open.appendChild(sourceBadgeEl);
    }

    // Mahlzeiten-Chips nur bei echter Teilmenge: ein Rezept, das zu allen Typen
    // passt, trägt mit "überall"-Chips null Information und ist dann das
    // lauteste Element der Karte (Audit P2, Muster wie recipes.js showBadges).
    // Der leere Fall ist seit #750 die Gegenprobe und keine Teilmenge mehr: Er
    // sagt „nur von Hand", denn der Zufallsvorschlag übergeht dieses Rezept.
    const recipeTypes = normalizeRecipeMealTypes(recipe.meal_types);
    const allTypeOptions = recipeMealTypeOptions();
    if (recipeTypes.length && recipeTypes.length < allTypeOptions.length) {
      const types = document.createElement('div');
      types.className = 'recipe-sidebar__card-types';
      allTypeOptions
        .filter((option) => recipeTypes.includes(option.key))
        .forEach((option) => {
          const badge = document.createElement('span');
          badge.className = `meal-type-badge meal-type-badge--${option.key}`;
          badge.textContent = option.label;
          types.appendChild(badge);
        });
      open.appendChild(types);
    } else if (!recipeTypes.length) {
      const types = document.createElement('div');
      types.className = 'recipe-sidebar__card-types';
      const badge = document.createElement('span');
      badge.className = 'meal-type-badge meal-type-badge--none';
      badge.textContent = t('recipes.mealTypeNone');
      types.appendChild(badge);
      open.appendChild(types);
    }

    list.appendChild(card);
  });

  sidebar.appendChild(list);
  wireRecipeThumbs(list);
  // Die Leiste scrollt quer (R23, D13): der Anriss sagt, dass rechts weitere
  // Rezepte liegen.
  wireScrollFade(list);
}

export function wireRecipeSidebar() {
  const sidebar = mealsState._container!.querySelector<HTMLElement>('#recipe-sidebar');
  if (!sidebar || sidebar.dataset.eventsWired) return;
  sidebar.dataset.eventsWired = 'true';

  sidebar.addEventListener('dragstart', (e) => {
    const card = (e.target as Element).closest<HTMLElement>('.recipe-sidebar__card');
    if (!card) return;
    mealsState._dragRecipeId = Number(card.dataset.recipeId);
    card.classList.add('recipe-sidebar__card--dragging');
    e.dataTransfer!.effectAllowed = 'copy';
    e.dataTransfer!.setData('text/plain', card.dataset.recipeId!);
  });

  sidebar.addEventListener('click', (e) => {
    const open = (e.target as Element).closest<HTMLElement>('[data-action="plan-recipe"]');
    if (open) planRecipeFromRail(open.dataset.recipeId);
  });

  sidebar.addEventListener('dragend', (e) => {
    (e.target as Element).closest('.recipe-sidebar__card')?.classList.remove('recipe-sidebar__card--dragging');
    mealsState._dragRecipeId = null;
    clearRecipeDropTargets();
  });
}
