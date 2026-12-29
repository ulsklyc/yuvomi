/**
 * Module: Budget subscriptions
 * Purpose: Recurring subscription tracking, budgeting, analytics, and renewal reminders.
 *
 * Entry of the subscriptions page: render() and the names budget.js uses (openSubscriptionModal,
 * clearSubscriptionFilters). The parts are ordered from the bottom up (a part imports only parts
 * before it): state, shared helpers, dates, loading, filters, toolbar, errors, actions, views,
 * dialogs, the shell, the test hooks, this entry. A lower part redraws or opens a dialog of a
 * higher one through `subsHooks` (state.ts), which this entry installs.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { mountLoadError } from '/utils/empty-state.ts';
import { renderPageSearch } from '/utils/page-search.ts';
import { metricGlanceSkeletonHtml } from '/utils/metric-glance.ts';
import { state, subsState, subsHooks, pageOwner, isCurrentOwner } from './state.ts';
import { setHtml } from './common.ts';
import { load } from './data.ts';
import { renderFilters, toolsMenuHtml } from './views/toolbar.ts';
import { resetFilters } from './filter-actions.ts';
import { openSubscriptionModal } from './dialogs/subscription.ts';
import { openMetadataModal } from './dialogs/metadata.ts';
import { bindToolbar, renderContent } from './shell.ts';
import type { SubscriptionsPageState } from './types.ts';

// The hooks of state.ts (subsHooks): lower parts reload and draw through them.
subsHooks.renderContent = renderContent;
subsHooks.renderFilters = renderFilters;
subsHooks.openSubscriptionModal = openSubscriptionModal;
subsHooks.openMetadataModal = openMetadataModal;
subsHooks.resetFilters = resetFilters;

export { __test } from './test-hooks.ts';
export { openSubscriptionModal } from './dialogs/subscription.ts';
export { clearSubscriptionFilters } from './filter-actions.ts';

export async function render(target: HTMLElement, { user, budgetMonthStart = state.budgetMonthStart }: { user?: SubscriptionsPageState['user']; budgetMonthStart?: number } = {}) {
  subsState.container = target;
  subsState.pageGeneration += 1;
  const owner = pageOwner();
  state.user = user || null;
  state.budgetMonthStart = budgetMonthStart;
  // `full`, nicht `reading`: die Seite ist nicht auf das Mass migriert. Ihr
  // Analytik-Raster (drei Spalten, zusammen mindestens 724px) und die Liste
  // kennen kein Lesemass; als `reading` haette nur das Kennzahlenband die
  // 720px angenommen und den Sprung zu den Diagrammen darunter erzeugt - als
  // Budget-Reiter wie als Gast-Route. Zielmodus ist `dashboard`, sobald
  // Werkzeugzeile, Raster und Liste dasselbe Mass lesen.
  setHtml(subsState.container!, html`
    <div class="subscriptions-page app-page app-page--full" data-composition="full" aria-busy="true">
      <!-- EINE WERKZEUGZEILE STATT VIER SELECTS (Critique 2026-09-25, P2).
           Hier standen Suche, vier beschriftete Selects, Zuruecksetzen und zwei
           Icon-Knoepfe - mobil 213px hoch, die erste Abo-Zeile bei y=1123.
           Die Zeile fuehrt jetzt die Grammatik der anderen Module: Suche,
           EIN Filterknopf mit der Zahl der aktiven Filter (Blatt wie im
           Kalender), EIN Werkzeug-Menue (Sortierung + Verwaltung wie in den
           Dokumenten und der Buchungsliste). Was gerade einschraenkt, steht
           darunter als abwaehlbarer Chip - nur dann, sonst kostet es nichts.

           IM KOPF DER LISTE, DIE SIE FILTERT (R14 P8, A5 P2-7): die Zeile
           stand als eigene Werkzeugzeile ueber allem, die Suche 448px breit
           und mobil als volles Feld. Jetzt ist sie der Abschnittskopf wie im
           Hauptbuch (.section-toolbar): Titel links, Suche mit
           --page-search-width, mobil in der Icon-Form. Kennzahlen stehen
           davor, damit Kopf und Liste zusammen bleiben; der Kopf wird nie neu
           gebaut, sonst verloere die Suche beim Tippen ihren Fokus.

           AUF DER BUEHNE, NICHT IN DER KARTE (R16 Schritt 2b, Reiter-Skelett
           des Budgets): der Kopf stand samt Titel IN der weissen Flaeche der
           Liste, waehrend "Transaktionen" und "Kategorie-Budgets" nebenan
           ueber ihrem Traeger stehen. Jetzt h2.u-section-title mit den
           Werkzeugen rechts, darunter der Zeilentraeger (.row-carrier). -->
      <div class="subscriptions-summary" id="subscriptions-summary">${/* Der Kennzahl-Slot steht ab dem ersten Bild in seiner Form (R22, D4). */ nothing}${foreign(metricGlanceSkeletonHtml({ lead: true, controls: false, flows: 2, everywhere: true }))}
      </div>
      <section class="subscriptions-list-section" aria-labelledby="subscriptions-list-title">
        <div class="subscriptions-section-head section-toolbar">
          <div class="subscriptions-section-head__lead">
            <h2 class="u-section-title" id="subscriptions-list-title" tabindex="-1">${t('subscriptions.listTitle')}</h2>
            <span class="list-group__count" id="subscriptions-list-count"></span>
          </div>
          <span class="subscriptions-rates-slot" id="subscriptions-rates-slot"></span>
          ${foreign(renderPageSearch({
    id: 'subscriptions-search',
    label: t('subscriptions.searchLabel'),
    placeholder: t('subscriptions.searchPlaceholder'),
    value: state.query,
    clearLabel: t('common.searchClear'),
    className: 'subscriptions-search',
  }))}
          <button type="button" class="btn btn--secondary subscriptions-filter-btn" id="subscriptions-filters" aria-haspopup="dialog" aria-label="${t('subscriptions.filters')}">
            <i data-lucide="sliders-horizontal" class="icon-md" aria-hidden="true"></i>
            <span class="subscriptions-filter-btn__label">${t('subscriptions.filters')}</span>
            <span class="subscriptions-filter-btn__count" aria-hidden="true" hidden></span>
          </button>
          ${toolsMenuHtml()}
        </div>
        <div class="subscriptions-active-filters" id="subscriptions-active-filters" role="group" aria-label="${t('subscriptions.activeFiltersLabel')}" hidden></div>
        <div id="subscriptions-content">${foreign(renderSkeletonList({ rows: 5, lines: 2 }))}</div>
      </section>
      <div id="subscriptions-analytics"></div>
    </div>
  `);
  if (window.lucide) window.lucide.createIcons({ el: subsState.container });
  try {
    // Ein Ergebnis, das nicht uebernommen wurde, oder eine Seite, die
    // inzwischen verlassen oder neu aufgebaut ist: nichts zeichnen, nichts
    // binden (Review zu #2003).
    if (!await load() || !isCurrentOwner(owner)) return;
    renderFilters();
    renderContent();
    bindToolbar();
  } catch (err) {
    console.error('[Subscriptions] load error:', err);
    // Vorher stand hier ein Leerzustands-Markup ohne Rolle und ohne CTA: der
    // Fehler war fuer Screenreader stumm und die Seite eine Sackgasse - neu
    // laden ging nur ueber den Browser. `mountLoadError` erzwingt beides.
    mountLoadError(subsState.container!.querySelector<HTMLElement>('#subscriptions-content')!, {
      title: t('subscriptions.loadError'),
      description: t('common.loadErrorDescription'),
      error: err,
      retryLabel: t('common.retry'),
      onRetry: () => render(subsState.container!, { user: state.user }),
    });
  } finally {
    subsState.container!.querySelector('.subscriptions-page')?.setAttribute('aria-busy', 'false');
    if (window.lucide) window.lucide.createIcons({ el: subsState.container });
  }
}
