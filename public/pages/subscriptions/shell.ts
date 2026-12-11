/**
 * The page shell: drawing the content and wiring the toolbar and the list.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { maybeShowSwipeHint } from '/utils/swipe-row.js';
import { redrawList } from '/utils/list-motion.js';
import { wirePageSearch } from '/utils/page-search.js';
import { state, subsState } from './state.ts';
import type { RenderContentOptions, SortKey } from './types.ts';
import { READ_SAFE_ACTIONS, readOnly, setHtml } from './common.ts';
import { reload, sortedSubscriptions } from './data.ts';
import { openFilterSheet } from './dialogs/filter-sheet.ts';
import { removeFilter, resetFilters, setSort } from './filter-actions.ts';
import { deleteSubscription, renewSubscription } from './actions.ts';
import { renderOverBudgetNote, renderSummary, showMostExpensive } from './views/summary.ts';
import { renderAnalytics } from './views/analytics.ts';
import { renderCard, renderEmpty, wireSubscriptionSwipe } from './views/card.ts';
import { openSubscriptionReadView } from './dialogs/read-view.ts';
import { openSubscriptionModal } from './dialogs/subscription.ts';
import { openSettingsModal } from './dialogs/settings.ts';
import { openMetadataModal } from './dialogs/metadata.ts';

export function bindToolbar() {
  // 250ms wie vorher: die Suche ist ein SERVER-Filter (`?q=`), kein Client-Filter.
  subsState.searchField = wirePageSearch(subsState.container!, {
    id: 'subscriptions-search',
    delay: 250,
    onQuery: async (value) => {
      state.query = value.trim();
      await reload();
    },
  });
  subsState.container!.querySelector('#subscriptions-filters')?.addEventListener('click', openFilterSheet);
  subsState.container!.querySelector('#subscriptions-active-filters')?.addEventListener('click', (event) => {
    const chip = (event.target as Element).closest<HTMLElement>('[data-remove-filter]');
    if (chip) { removeFilter(chip.dataset.removeFilter); return; }
    if ((event.target as Element).closest('#subscriptions-reset-filters')) resetFilters();
  });
  subsState.container!.querySelector('#subscriptions-tools-menu')?.addEventListener('click', (event) => {
    const item = (event.target as Element).closest<HTMLElement>('.popover-menu__item');
    if (!item) return;
    if (item.dataset.sort) setSort(item.dataset.sort as SortKey);
    else if (item.id === 'subscriptions-manage') openMetadataModal();
    else if (item.id === 'subscriptions-settings') openSettingsModal();
  });
}

const SUBSCRIPTION_ROW = '.swipe-row[data-swipe-id]';

/* `motion: true` setzt, wer die DATEN geaendert hat (Abo angelegt, gespeichert,
 * verlaengert, geloescht): die neue Zeile zieht auf, und was dadurch die
 * Stelle wechselt, gleitet (utils/list-motion.js). Traeger ist
 * `#subscriptions-content` - `#subscriptions-list` darin baut jedes Zeichnen
 * neu. Filter und Sortierung zeichnen ohne Bewegung neu - dort wechselt die
 * Frage, nicht die Liste. */
export function renderContent({ motion = false }: RenderContentOptions = {}) {
  const content = subsState.container!.querySelector('#subscriptions-content');
  if (motion && content) redrawList(content, drawContent, { selector: SUBSCRIPTION_ROW, keyAttr: 'data-swipe-id' });
  else drawContent();
}

function drawContent() {
  const content = subsState.container!.querySelector('#subscriptions-content');
  const rows = sortedSubscriptions();
  // Kurs-Status/-Aktion nur, wenn überhaupt ein Abo in Fremdwährung läuft -
  // sonst ist „Wechselkurse nicht verfügbar" eine Dauerwarnung ohne Anlass.
  const baseCurrency = state.summary?.base_currency || state.settings.base_currency;
  const hasForeignCurrency = rows.some((s) => s.currency && s.currency !== baseCurrency);
  // DIE LISTE VOR DER AUSWERTUNG (Critique 2026-09-25): mobil stand die erste
  // Abo-Zeile bei y=1123, hinter Kennzahlen UND drei Diagrammen (592px). Die
  // Liste ist, woran man handelt (verlaengern, bearbeiten); die Diagramme sind
  // die Auswertung dazu und folgen ihr - auf jeder Breite in derselben
  // Reihenfolge, damit Fokus- und Lesereihenfolge dem Bild entsprechen.
  const summary = subsState.container!.querySelector('#subscriptions-summary');
  if (summary) setHtml(summary, renderSummary());
  const count = subsState.container!.querySelector('#subscriptions-list-count');
  if (count) count.textContent = String(rows.length);
  const rates = subsState.container!.querySelector('#subscriptions-rates-slot');
  if (rates) {
    setHtml(rates, !hasForeignCurrency ? nothing
      : state.rates?.source === 'unavailable'
        ? html`<span class="subscriptions-rate-status subscriptions-rate-status--warning">${t('subscriptions.ratesUnavailable')}</span>`
        : html`<button class="btn btn--secondary" id="subscriptions-refresh-rates">
          <i data-lucide="refresh-cw" aria-hidden="true"></i>${t('subscriptions.refreshRates')}
        </button>`);
  }
  setHtml(content!, html`
      ${renderOverBudgetNote()}
      <div class="subscriptions-list row-carrier" id="subscriptions-list">
        ${rows.length ? rows.map(renderCard) : renderEmpty()}
      </div>
  `);
  const analytics = subsState.container!.querySelector('#subscriptions-analytics');
  if (analytics) setHtml(analytics, renderAnalytics());
  bindContent();
  if (window.lucide) window.lucide.createIcons({ el: subsState.container!.querySelector('.subscriptions-page') ?? content });
}

function bindContent() {
  subsState.container!.querySelector('#subscriptions-refresh-rates')?.addEventListener('click', () => reload({ refreshRates: true }));
  subsState.container!.querySelector('#subscriptions-empty-add')?.addEventListener('click', () => openSubscriptionModal());
  subsState.container!.querySelector('#subscriptions-empty-reset')?.addEventListener('click', resetFilters);
  subsState.container!.querySelector('#subscriptions-over-budget-action')?.addEventListener('click', showMostExpensive);
  const list = subsState.container!.querySelector('#subscriptions-list');
  list?.addEventListener('click', async (event) => {
    const action = (event.target as Element).closest<HTMLElement>('[data-action]');
    const card = (event.target as Element).closest<HTMLElement>('.subscription-card');
    const subscription = state.subscriptions.find((row) => row.id === Number(card?.dataset.id));
    if (!subscription) return;

    if (!action) return;
    // Der Riegel vor der ersten Aktion: das Markup nimmt die Affordanz, das hier
    // auch einem Knoten aus einem aelteren Render die Wirkung.
    if (readOnly() && !READ_SAFE_ACTIONS.has(action.dataset.action!)) return;
    // Der Zeilenkoerper OEFFNET das Bearbeiten und ist dafuer ein echter
    // `<button>` (`.list-row__main--interactive`, das app-weite Vokabular fuer
    // eine klickbare Zeile). Ein blosser Tap-Handler auf dem `<article>` haette
    // den Bearbeiten-Knopf entfernt, ohne einen Tastaturweg an seine Stelle zu
    // setzen - das waere kein Aufraeumen, sondern ein Regress.
    if (action.dataset.action === 'view') openSubscriptionReadView(subscription, { editable: !readOnly() });
    if (action.dataset.action === 'edit') openSubscriptionModal(subscription);
    if (action.dataset.action === 'renew') await renewSubscription(subscription);
    if (action.dataset.action === 'delete') await deleteSubscription(subscription);
  });
  // Wischen hat kein Markup, das man wegnehmen koennte (Regel 3 in
  // utils/module-access.js): bei `read` bleibt die VERDRAHTUNG aus - ein Riegel
  // im Ende-Handler kaeme erst, wenn die Zeile schon verschoben ist. Und ohne
  // Geste auch kein Hinweis auf eine.
  if (list && !readOnly()) {
    wireSubscriptionSwipe(list);
    maybeShowSwipeHint(list);
  }
}
