/**
 * The week grid: drawing, the empty and error states, today in view and its events.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { stagger } from '/utils/stagger.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { recipeAllowsMealType } from '/shared/recipe-meal-types.ts';
import { mountEmptyState, mountLoadError } from '/utils/empty-state.ts';
import { zonedWeekday } from '/shared/timezone.ts';
import { wireRecipeThumbs } from '/utils/recipe-thumb.ts';
import { navigate } from '/shell/navigation.ts';
import { state, mealsState } from '../state.ts';
import { DAY_NAMES, MEAL_TYPES, addDays, dayLongName, formatDayDate, isToday } from '../common.ts';
import { READ_SAFE_ACTIONS, readOnly } from '../access.ts';
import { loadWeek } from '../data.ts';
import { updateWeekLabel } from './week-nav.ts';
import { addRecipeToSlot, transferMeal } from '../meal-actions.ts';
import { wireDragDrop } from '../drag.ts';
import { openMealReadModal } from '../dialogs/meal-read.ts';
import { openMealModal } from '../dialogs/meal.ts';
import { renderSlot } from './meal-slot.ts';

/**
 * Der Leerzustand der Woche. Bei `read` nur der ZUSTAND (Regel 9): Knopf,
 * Beschreibung („Plane ...") und Hinweis laden alle zu einer Handlung ein, die
 * es dann nicht gibt.
 */
export function emptyWeekOptions() {
  if (readOnly()) return { icon: 'utensils', title: t('meals.emptyTitle') };
  return {
    icon: 'utensils',
    title: t('meals.emptyTitle'),
    description: t('meals.emptyDescription'),
    hint: state.recipes.length ? t('meals.emptyHintRecipes') : t('emptyHint.meals'),
    action: {
      label: t('meals.emptyAction'),
      icon: 'plus',
      onClick: () => openMealModal({
        mode: 'create',
        date: state.currentWeek!,
        mealType: state.visibleMealTypes[0] ?? 'lunch',
      }),
    },
  };
}

export function renderWeekGrid() {
  const grid = mealsState._container!.querySelector<HTMLElement>('#week-grid');
  if (!grid) return;

  updateWeekLabel();

  // Fehlgeschlagene Woche: Fehlerzustand statt Leerzustand. Muss VOR der
  // Leer-Prüfung stehen - `state.meals` ist nach einem Fehler ebenfalls leer,
  // und die Reihenfolge ist das Einzige, was die beiden Fälle trennt.
  if (state.loadError) {
    grid.removeAttribute('aria-busy');
    mountLoadError(grid, {
      title: t('meals.loadError'),
      description: t('common.loadErrorDescription'),
      error: state.loadError,
      retryLabel: t('common.retry'),
      onRetry: async () => {
        grid.setAttribute('aria-busy', 'true');
        await loadWeek(state.currentWeek!);
        renderWeekGrid();
      },
    });
    return;
  }

  // Leere Woche: Leerzustand statt Slot-Raster.
  //
  // Der Essensplan ist die Default-Landung des Küchen-Moduls und war bis hierher
  // der einzige der vier Tabs ohne Leerzustand - ein neuer Haushalt sah bis zu
  // 28 gestrichelte Kästen ohne ein Wort, während die drei Geschwister je einen
  // vollständigen Leerzustand mit CTA hatten (Critique P0, 2026-07-29).
  //
  // Der Hinweis richtet sich danach, was der Haushalt schon hat: ohne Rezepte
  // nennt er die nächste Station des Kreislaufs (der Plan füllt die
  // Einkaufsliste), mit Rezepten den schnelleren Weg (Rezept direkt einplanen).
  // Die Wochennavigation im Kopf bleibt erreichbar - der Leerzustand ersetzt nur
  // das Raster, nicht die Seite.
  if (!state.meals.length) {
    grid.removeAttribute('aria-busy');
    mountEmptyState(grid, emptyWeekOptions());
    return;
  }

  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(state.currentWeek!, i));
  const dayNames = DAY_NAMES();
  // Default-Typ für den mobilen Per-Tag-Add-Button (Modal lässt den Typ ändern).
  const firstType = state.visibleMealTypes[0] ?? 'lunch';
  const visibleTypes = MEAL_TYPES().filter((type) => state.visibleMealTypes.includes(type.key));
  const ro = readOnly();

  // Desktop-Board: Typ-Label EINMAL pro Zeile in der linken Gutter-Spalte statt
  // in jedem der bis zu 28 Slots (Critique P1: 21 redundante, silbengetrennte
  // Labels pro Woche). Mobil unsichtbar (display:none); die Slot-eigenen Labels
  // bleiben dort sichtbar und am Desktop als Screenreader-Text erhalten —
  // darum ist die Gutter-Spalte fürs Accessibility-Tree ein reines Duplikat
  // und wird mit aria-hidden ausgeblendet.
  const gutter = visibleTypes.map((type, ti) => html`
    <div class="week-gutter-label" data-type="${type.key}" style="--type-row: ${ti + 2}" aria-hidden="true">
      <span class="week-gutter-label__text">${type.label}</span>
    </div>
  `);

  const days = weekDays.map((date, dayIndex) => {
    const mealsForDay = state.meals.filter((m) => m.date === date);
    const todayClass  = isToday(date) ? 'day-header--today' : '';
    // zonedWeekday statt `new Date(key + 'T00:00:00').getDay()`: derselbe Wert,
    // aber ohne den Umweg ueber ein Date der Browser-Zone (#829 Teil 3).
    const dayNameIndex = ((zonedWeekday(date) as number) + 6) % 7;
    // Spalte 1 ist die Gutter-Spalte, Zeile 1 die Kopfzeile — Inhalte ab 2.
    const dayCol = dayIndex + 2;

    return html`
      <div class="day-column">
        <div class="day-header ${todayClass}" style="--day-col: ${dayCol}">
          <span class="day-header__name">${dayNames[dayNameIndex]}</span>
          <span class="day-header__date">${formatDayDate(date)}</span>
          ${ro ? nothing : html`<button class="day-add" data-action="add-meal" data-date="${date}" data-type="${firstType}" aria-label="${t('meals.addMealOnDay', { day: dayLongName(date) })}">
            <i data-lucide="plus" class="icon-md" aria-hidden="true"></i>
            <span class="day-add__label">${t('meals.addMealTitle')}</span>
          </button>`}
        </div>
        <div class="day-slots">
          ${visibleTypes.map((type, ti) => renderSlot(date, type, mealsForDay, dayCol, ti + 2))}
        </div>
      </div>
    `;
  });

  draw(grid, html`${gutter}${days}`);

  grid.removeAttribute('aria-busy');
  // Vorschaubilder brauchen ihren Platzhalter-Ruecksturz per Listener (#1059) -
  // ein `onerror` im Markup waere ein Inline-Handler und CSP-verboten.
  wireRecipeThumbs(grid);
  stagger(grid.querySelectorAll('.meal-card'), { host: grid });
  wireGrid(grid);

  // Scroll-Affordance des Desktop-Boards: End-Anriss signalisiert verborgene
  // Tage rechts (Critique-Folgebefund; Muster wie Tab-Leisten/Chip-Zeilen).
  // Einmal binden — der MutationObserver von wireScrollFade deckt spätere
  // replaceChildren-Rerenders ab.
  if (!grid.dataset.fadeWired) {
    grid.dataset.fadeWired = 'true';
    wireScrollFade(grid);
  }

  revealToday(grid);
}


/**
 * Holt den heutigen Tag in den Blick - schmal per Stapel-Scroll, am Board nur,
 * wenn er verdeckt ist.
 *
 * ERST NACH DER REZEPT-SPALTE (Critique 2026-09-26, A4 P1). Die Spalte kostet
 * 272-320px, und ob sie steht, entscheidet wireRailToggle() GEMESSEN am schon
 * gezeichneten Board. Lief die Frage „heute verdeckt?" vorher, sah sie das
 * Board bei offener Spalte (~820px), zentrierte den Samstag, und erst danach
 * klappte die Spalte zu - `scrollLeft` klemmte bei 1440px auf 52px, und der
 * Montag lag unter der Gutter-Spalte, ohne dass jemand gescrollt hatte. Vor
 * der Entscheidung tut diese Funktion deshalb nichts; wireRailToggle() ruft
 * sie danach selbst.
 */
export function revealToday(grid: HTMLElement | null | undefined) {
  if (!mealsState._railSettled || !grid) return;
  // Auf schmalen Viewports (gestapelte Tage) den heutigen Tag in den Blick scrollen.
  if (window.matchMedia?.('(max-width: 639px)').matches) {
    grid.querySelector('.day-header--today')?.closest('.day-column')
      ?.scrollIntoView({ block: 'start' });
  } else if (grid.scrollWidth > grid.clientWidth + 1) {
    // Desktop-Board mit horizontalem Scroll-Fenster: heutigen Tag in den Blick
    // holen - aber NUR, wenn er nicht ohnehin sichtbar ist.
    //
    // Vorher zentrierte diese Zeile unbedingt und erzeugte damit `scrollLeft`
    // von 156px, obwohl heute (Mittwoch) längst im Fenster lag. Der erste
    // Wochentag rutschte dadurch hinter die sticky Gutter-Spalte, deren
    // opaker Hintergrund ihn vollständig verdeckte: Montag war bei jedem Laden
    // reproduzierbar unsichtbar, ohne jeden Hinweis (Critique 2026-07-30).
    // Die Woche beginnt jetzt bei Montag, solange heute im Blick ist.
    const todayHeader = grid.querySelector('.day-header--today');
    if (todayHeader) {
      const gridBox = grid.getBoundingClientRect();
      const todayBox = todayHeader.getBoundingClientRect();
      // Die Breite der TYPSPALTE, nicht des Labels: unter 72rem steht der Typ
      // als Zeilenkopf ueber seinen Plaetzen (meals.css, R23 D13), die Spalte
      // misst dann 0.
      const cols = typeof getComputedStyle === 'function' ? getComputedStyle(grid).gridTemplateColumns : '';
      const gutter = cols
        ? (parseFloat(cols) || 0)
        : (grid.querySelector('.week-gutter-label')?.getBoundingClientRect().width ?? 0);
      const verdeckt = todayBox.left < gridBox.left + gutter || todayBox.right > gridBox.right;
      if (verdeckt) todayHeader.scrollIntoView({ inline: 'center', block: 'nearest' });
    }
  }
}

export function wireGrid(grid: HTMLElement) {
  // Delegation am stabilen #week-grid nur EINMAL binden. renderWeekGrid läuft bei
  // jedem Wochenwechsel erneut, ersetzt aber nur die Kinder (replaceChildren) —
  // ohne Guard akkumulierten click/keydown/pointerdown-Listener und feuerten
  // add-/delete-/transfer-meal mehrfach (Muster wie shopping.js#wireListContentEvents).
  if (!grid.dataset.eventsWired) {
    grid.dataset.eventsWired = 'true';
    grid.addEventListener('click', onGridClick);
  }

  // Regel 3 in utils/module-access.ts: Ziehen hat kein Markup, das man
  // wegnehmen koennte - bei `read` bleibt die VERDRAHTUNG aus, fuer das Rezept
  // aus der Spalte (dragover/drop) wie fuer die Karte (wireDragDrop).
  //
  // EIN EIGENER MERKER, NACH DER RECHTEFRAGE GESETZT. Die Rechte koennen im
  // Lauf einer Sitzung wechseln (jedes `/auth/me` schreibt den Store neu,
  // api.js), und alles andere auf dieser Seite fragt je Zeichnen. Hing das
  // Ziehen am Merker des Klicks, blieb ein Gitter, das zuerst bei `read`
  // gezeichnet wurde, bis zum Seitenwechsel ohne Ziehen. So zieht das naechste
  // Zeichnen nach. Die Gegenrichtung - verdrahtet, dann faellt das Recht weg -
  // fangen die drei Handler selbst am ANFANG der Geste (onGridDragOver,
  // onGridDrop, `pointerdown` in wireDragDrop): ein Riegel erst im Ende-Handler
  // kaeme zu spaet, dann haette die Karte schon einen Geist und der Platz
  // seinen Zielrahmen.
  if (readOnly() || grid.dataset.dragWired) return;
  grid.dataset.dragWired = 'true';

  grid.addEventListener('dragover', onGridDragOver);
  grid.addEventListener('drop', onGridDrop);

  wireDragDrop(grid);
}

export async function onGridClick(e: MouseEvent) {
  const btn = (e.target as Element).closest<HTMLElement>('[data-action]');
  if (!btn) return;

  const action = btn.dataset.action!;

  // Der eine Riegel fuer alle Aktionen darunter (siehe READ_SAFE_ACTIONS): das
  // Markup nimmt die Affordanz, die Positivliste den Effekt - auch fuer einen
  // Knoten, der einen Rechtewechsel ueberlebt hat.
  if (readOnly() && !READ_SAFE_ACTIONS.has(action)) return;

  if (action === 'meal-details') {
    const meal = state.meals.find((m) => m.id === parseInt(btn.dataset.mealId!, 10));
    if (meal) openMealReadModal(meal, btn);
    return;
  }

  if (action === 'add-meal') {
    openMealModal({ mode: 'create', date: btn.dataset.date, mealType: btn.dataset.type, fromSlot: true });
    return;
  }

  if (action === 'open-recipe') {
    // Link öffnet sich nativ - nur Bubbling stoppen damit kein Edit-Modal aufgeht
    e.stopPropagation();
    return;
  }

  // Sprung ins eigene Rezept (#936). Ein `<a href>` und kein Knopf, aus dem
  // Grund, den der Dashboard-Kopf schon nennt: ein Knopf, der navigiert,
  // nimmt dem Nutzer Cmd-Klick, Mittelklick und "Link kopieren". Deshalb
  // faengt der Handler den Klick nur ab, wenn der Browser ihn nicht selbst
  // besser bedient - sonst waere der href ein Versprechen, das der Handler
  // bricht.
  if (action === 'open-linked-recipe') {
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(btn.getAttribute('href')!);
    return;
  }

  if (action === 'edit-meal') {
    const mealId = parseInt(btn.dataset.mealId!, 10);
    const meal   = state.meals.find((m) => m.id === mealId);
    if (meal) openMealModal({ mode: 'edit', meal, date: meal.date, mealType: meal.meal_type });
    return;
  }

  if (action === 'transfer-meal') {
    await transferMeal(parseInt(btn.dataset.mealId!, 10), btn as HTMLButtonElement);
  }
}

function onGridDragOver(e: DragEvent) {
  if (!mealsState._dragRecipeId || readOnly()) return;
  const slot = (e.target as Element).closest<HTMLElement>('.meal-slot');
  if (!slot) return;
  const recipe = state.recipes.find((entry) => entry.id === mealsState._dragRecipeId);
  // Ziehen ist eine Entscheidung des Nutzers, nicht der Automatik: ein Rezept
  // ohne erklärte Mahlzeit bleibt hier ablegbar (#750, recipeAllowsMealType).
  if (!recipe || !recipeAllowsMealType(recipe, slot.dataset.type)) return;
  e.preventDefault();
  clearRecipeDropTargets();
  slot.classList.add('meal-slot--drop-target');
}

async function onGridDrop(e: DragEvent) {
  if (readOnly()) { mealsState._dragRecipeId = null; return; }
  if (!mealsState._dragRecipeId) return;
  const slot = (e.target as Element).closest<HTMLElement>('.meal-slot');
  const recipeId = mealsState._dragRecipeId;
  mealsState._dragRecipeId = null;
  clearRecipeDropTargets();
  if (!slot) return;
  const recipe = state.recipes.find((entry) => entry.id === recipeId);
  if (!recipe || !recipeAllowsMealType(recipe, slot.dataset.type)) return;
  e.preventDefault();
  const slotMeals = state.meals.filter((meal) => meal.date === slot.dataset.date && meal.meal_type === slot.dataset.type);
  if (slotMeals.length) {
    const confirmed = await confirmModal(t('meals.replaceExistingConfirm'), { confirmLabel: t('common.confirm') });
    if (!confirmed) return;
  }
  await addRecipeToSlot(recipe, slot.dataset.date!, slot.dataset.type!, { replaceMeals: slotMeals });
  // Nur nach der Rueckfrage: in einen leeren Platz gezogen schliesst kein
  // Dialog, und das Nachfassen griffe auf den Merker eines frueheren zurueck (#1083).
  if (slotMeals.length) refocusAfterRender();
}

export function clearRecipeDropTargets() {
  mealsState._container!.querySelectorAll('.meal-slot--drop-target').forEach((slot) => slot.classList.remove('meal-slot--drop-target'));
}
