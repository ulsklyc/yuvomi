/**
 * The tools menu, the layout of the page and the wiring of the week stepper.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { foreign, type Markup } from '/utils/lit-draw.ts';
import { swapPeriod, wirePeriodArrowKeys } from '/utils/period-stepper.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { todayKey } from '/shared/date.ts';
import { pageToolsMenuHtml } from '/utils/popover-menu.ts';
import { state, mealsState } from '../state.ts';
import { addDays, getWeekStartOf } from '../common.ts';
import { readOnly } from '../access.ts';
import { loadWeek } from '../data.ts';
import { openRandomizeModal } from '../dialogs/randomize.ts';
import { renderWeekGrid } from './week-grid.ts';

/**
 * Das EINE Werkzeugmenue des Wochenplans (Kopfregel mobil, DESIGN.md).
 *
 * „Plan zufaellig fuellen" kann 28 Slots umschreiben und ist eine seltene
 * Handlung - im Menue steht sie mit Label, statt als Textknopf eine eigene
 * Kopfzeile zu kosten. Der Schalter der Rezept-Spalte ist ein
 * `menuitemcheckbox`: der Haken zeigt, ob die Spalte steht. Die Spalte gibt es
 * nur ab 1024px, darunter blendet meals.css den Eintrag aus (dieselbe
 * Schwelle wie `.meals-layout`); der Anfangszustand wird von
 * `wireRailToggle()` nachgezogen, sobald die Messung steht.
 */
export function mealsToolsMenuMarkup(): Markup {
  // Bei `read` bleibt kein Eintrag: der Zufallsplan schreibt, und die
  // Rezept-Spalte, die der zweite schaltet, gibt es dann nicht (readOnly()).
  // Ein Menue ohne Eintraege waere ein Knopf, der nichts oeffnet.
  if (readOnly()) return nothing;
  return html`${foreign(pageToolsMenuHtml({
    id: 'meals-tools-menu',
    label: t('common.moreActions'),
    items: [
      { action: 'randomize-plan', label: t('meals.randomizePlan'), icon: 'shuffle' },
      // Hidden until wireImportPlan() knows an active Mealie connection (#1411).
      { action: 'import-plan', label: t('meals.importPlan'), icon: 'download', attrs: { hidden: true } },
      { action: 'toggle-rail', label: t('meals.showRecipes'), icon: 'panel-bottom', checked: true },
    ],
  }))}`;
}

/**
 * Board, Rezept-Spalte und FAB. Bei `read` ohne Spalte und ohne FAB (siehe
 * readOnly()): die Spalte plant ein, der FAB legt an. `--rail-hidden` gibt dem
 * Board dann die Breite, die sonst die Spalte belegte - dieselbe Klasse, die
 * der Schalter im Werkzeugmenue setzt.
 */
export function mealsLayoutMarkup(): Markup {
  const ro = readOnly();
  return html`<div class="meals-layout${ro ? ' meals-layout--rail-hidden' : ''}">
        <div class="week-grid page-scrollport" data-scroll-port="meals" id="week-grid">
          <div style="grid-column:1/-1">${foreign(renderSkeletonList({ rows: 5, lines: 2 }))}</div>
        </div>
        ${ro ? nothing : html`<aside class="recipe-sidebar" id="recipe-sidebar"></aside>`}
      </div>
      ${ro ? nothing : html`<button class="page-fab" id="fab-new-meal" aria-label="${t('meals.addMealTitle')}" data-dock-label="${t('newLabel.meals')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>`}`;
}

// --------------------------------------------------------
// Event-Delegation
// --------------------------------------------------------

function setWeekBusy() {
  // Sichtbares Lade-Feedback beim Wochenwechsel (dimmt das Raster via CSS,
  // meldet Screenreadern „busy"), bis renderWeekGrid das Attribut wieder entfernt.
  mealsState._container!.querySelector('#week-grid')?.setAttribute('aria-busy', 'true');
}

/* Die neue Woche kommt von der Seite, zu der man blaettert (swapPeriod,
 * utils/period-stepper.ts) - vorher ein harter Schnitt nach dem Laden. */
function swapWeek(step: number) {
  swapPeriod(mealsState._container?.querySelector('#week-grid') ?? null, step, renderWeekGrid);
}

export function wireNav() {
  // Links/Rechts blaettern am Stepper (utils/period-stepper.ts, Critique R21).
  wirePeriodArrowKeys(mealsState._container!.querySelector('#week-prev')?.parentElement ?? null);
  mealsState._container!.querySelector('#week-prev')?.addEventListener('click', async () => {
    setWeekBusy();
    await loadWeek(addDays(state.currentWeek!, -7));
    swapWeek(-1);
  });

  mealsState._container!.querySelector('#week-next')?.addEventListener('click', async () => {
    setWeekBusy();
    await loadWeek(addDays(state.currentWeek!, 7));
    swapWeek(1);
  });

  mealsState._container!.querySelector('#week-today')?.addEventListener('click', async () => {
    const weekBegin = getWeekStartOf(todayKey());
    if (weekBegin === state.currentWeek) return;
    // "Heute" kommt von dort, wo die laufende Woche liegt (Schluessel als Text).
    const towards = weekBegin < state.currentWeek! ? -1 : 1;
    setWeekBusy();
    await loadWeek(weekBegin);
    swapWeek(towards);
  });

  // Bei `read` steht der Eintrag nicht im Markup; openRandomizeModal() traegt
  // den Riegel fuer einen Knoten, den ein Rechtewechsel ueberholt hat.
  mealsState._container!.querySelector('[data-action="randomize-plan"]')?.addEventListener('click', openRandomizeModal);
}
