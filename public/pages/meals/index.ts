/**
 * Entry of the meals page: render(). The parts are ordered from the bottom up (a part
 * imports only parts before it): state, shared helpers, data, models, actions, dialogs,
 * views, this entry. A lower part that has to draw a higher one calls it through `mealsHooks`.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { releaseAddressOnClose } from '/utils/master-detail.ts';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { renderKitchenTabsBar, setKitchenTabsTrailing } from '/utils/kitchen-tabs.ts';
import { todayKey } from '/shared/date.ts';
import { findPageFab } from '/utils/fab.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { state, mealsState, mealsHooks } from './state.ts';
import { getWeekStartOf } from './common.ts';
import { loadCategories, loadLists, loadMembers, loadRecipes, loadWeek } from './data.ts';
import { startWeek, syncTodayButton, updateWeekLabel, weekNavHtml } from './views/week-nav.ts';
import { openMealModal } from './dialogs/meal.ts';
import { renderWeekGrid } from './views/week-grid.ts';
import { renderRecipeSidebar, wireRailToggle, wireRecipeSidebar } from './views/recipe-rail.ts';
import { mealsLayoutMarkup, mealsToolsMenuMarkup, wireNav } from './views/frame.ts';

// The hooks of state.ts (mealsHooks): lower parts reload and draw an area through them.
mealsHooks.renderWeekGrid = renderWeekGrid;
mealsHooks.renderRecipeSidebar = renderRecipeSidebar;
mealsHooks.openMealModal = openMealModal;

export { __test } from './test-hooks.ts';

export async function render(container: HTMLElement, { user }: { user?: { id?: number; display_name?: string; username?: string; role?: string } | null }) {
  mealsState._container = container;
  mealsState._userId = user?.id ?? null;
  mealsState._userName = user?.display_name ?? user?.username ?? null;
  mealsState._railSettled = false;
  draw(container, html`
    <div class="meals-page">
      <h1 class="sr-only">${t('nav.meals')}</h1>
      <!-- Kanonischer Kopf, Gruppen-Variante (.page-toolbar--in-group in
           layout.css): Akzentstreifen und oberste Sticky-Position bleiben bei
           der .kitchen-tabs-bar darüber. Vorher war das hier eine eigene
           .week-nav-Grammatik, eine von vier im Modul (Critique 2026-07-29).

           Die Datums-Navigation liegt geschlossen im __center-Slot. Vorher
           standen „<" und „>" an den beiden Enden der Zeile, mit dem gesamten
           Aktionsblock dazwischen - mobil gemessen 80px und 705px, einhändig
           also nie beide erreichbar. -->
      <div class="page-toolbar page-toolbar--in-group meals-toolbar">
        <div class="page-toolbar__center week-nav">${foreign(weekNavHtml())}</div>
        <div class="page-toolbar__actions">
          <!-- KUECHENKOPF (Kopfregel mobil, 2026-09-26): Zeile 1 ist die
               Kuechen-Leiste, Zeile 2 der Kontext des Tabs - hier der
               Wochenstepper - und am Ende EIN Werkzeugmenue. Zufallsplan und
               Rezept-Spalte standen hier als loser Textknopf und loses Icon;
               mobil brach der Textknopf auf eine eigene 48px-Zeile um (Kopf
               177px). Den Primaerknopf dockt der Router am Desktop dahinter an. -->
          ${mealsToolsMenuMarkup()}
        </div>
      </div>
      ${mealsLayoutMarkup()}
    </div>
  `);

  renderKitchenTabsBar(container, '/meals');
  setKitchenTabsTrailing(null);
  installPopoverMenus(container.querySelector<HTMLElement>('.meals-toolbar')!);

  const today = todayKey();
  // Standardwochenanfang (Montag) als sofortiger Platzhalter, bevor die
  // Präferenz geladen ist - verhindert das Aufblitzen des „Heute"-Knopfs
  // (PR #1200 Review, Befund 5). startWeek() korrigiert beides nach dem Laden.
  state.currentWeek = getWeekStartOf(today);
  syncTodayButton();
  // Der Wert steht vom ersten Bild an (R23 S11): leer schob der Stepper „›"
  // beim ersten renderWeekGrid() um die Breite des Labels nach rechts
  // (Load-Shift #week-next 0,0019 mobil, 4x CPU).
  updateWeekLabel();

  // Listenressourcen parallel zu loadPreferences() starten; loadWeek()
  // wartet, bis startWeek() den korrekten Wochenanfang gesetzt hat.
  const rest = Promise.all([loadLists(), loadCategories(), loadRecipes(), loadMembers()]);
  const weekBegin = await startWeek(today);
  // A link to one meal (a reminder) names its day: it may be in another week.
  // Read once and taken off the address: a reload would jump back to that week.
  const url = new URL(window.location.href);
  const linked = url.searchParams.get('date');
  if (linked) {
    url.searchParams.delete('date');
    const path = `${url.pathname}${url.search}`;
    history.replaceState({ ...history.state, path }, '', path);
  }
  await Promise.all([loadWeek(linked && /^\d{4}-\d{2}-\d{2}$/.test(linked) ? getWeekStartOf(linked) : weekBegin), rest]);
  renderWeekGrid();
  renderRecipeSidebar();
  wireNav();
  wireRecipeSidebar();
  wireRailToggle();
  openMealFromQuery();

  // `?.`: bei `read` steht kein FAB im Markup. Der Riegel selbst sitzt in
  // openMealModal() - dort muenden alle Anlegewege.
  findPageFab('fab-new-meal')?.addEventListener('click', () => {
    const firstType = state.visibleMealTypes[0] ?? 'lunch';
    openMealModal({ mode: 'create', date: today, mealType: firstType });
  });
}

/**
 * `/meals?open=<id>` - DIE MAHLZEIT AUS DER UEBERSICHT (Critique R22, D3).
 * Die Zeile im Heute-Blatt fuehrte auf die Wurzel des Essensplans, und die
 * Mahlzeit, von der sie sprach, musste man darin erst finden. Jetzt steht ihre
 * Karte im Bild und ihr Blatt geht auf - derselbe Weg wie ein Tipp auf die
 * Karte (Bearbeiten, bei `read` die Leseansicht). Ein eigenes Blatt UEBER der
 * Uebersicht gibt es fuer Mahlzeiten nicht (kein Einzelabruf, das Formular
 * haengt an Listen und Mitgliedern dieser Seite) - deshalb das Modul mit
 * Fokus. Der Parameter geht mit dem Blatt (R22, D2).
 */
function openMealFromQuery() {
  const raw = new URLSearchParams(window.location.search).get('open');
  if (!raw || !/^\d+$/.test(raw)) return;
  const btn = mealsState._container?.querySelector<HTMLElement>(`.meal-card__open[data-meal-id="${raw}"]`);
  if (!btn) return;
  btn.closest('.meal-card')?.scrollIntoView({ block: 'nearest' });
  btn.click();
  releaseAddressOnClose('open', raw);
}
