/**
 * The import source list and the sentences for a failed fetch.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { dateRangeText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { redrawList } from '/utils/list-motion.js';
import { errorSentence } from '/utils/friendly-error.js';
import { state, wasteState, wasteHooks } from '../state.ts';
import { readOnly } from '../common.ts';
import type { WasteSource } from '../types.ts';

// -------------------------------------------------------------------------
// Import sources (#1063 Phase 3)
// -------------------------------------------------------------------------

/**
 * Pure: which health badge (if any) a source shows. needs_mapping takes
 * priority over error, which takes priority over needs-refresh (invariant
 * #6) - a URL source paused for a reviewed refresh is its own distinct
 * state, not merely "erroring" (the fetch itself succeeded).
 */
export function sourceHealthBadgeInfo(source: WasteSource) {
  if (source.needs_mapping) return { code: 'needs-mapping', labelKey: 'waste.sourceNeedsMappingBadge' };
  if (source.last_error) return { code: 'error', labelKey: 'waste.sourceErrorBadge' };
  if (source.needs_refresh) return { code: 'needs-refresh', labelKey: 'waste.sourceNeedsRefreshBadge' };
  return null;
}

export function sourceRowHtml(source: WasteSource) {
  const badge = sourceHealthBadgeInfo(source);
  const isUrl = source.kind === 'url';
  const coverage = source.coverage_start
    ? esc(dateRangeText(source.coverage_start, source.coverage_end))
    : esc(t('waste.sourceNoCoverage'));
  // A URL source's own row action is a manual refresh (fetch now) or, once
  // needs_mapping is set, a review action that opens the same mapping wizard
  // a file re-import uses - never the plain "re-import" action, which
  // implies picking a new file and has nothing to do with a subscription.
  const rowAction = isUrl
    ? (source.needs_mapping
      ? { action: 'review-source-mapping', icon: 'list-checks', labelKey: 'waste.reviewMappingAction' }
      : { action: 'refresh-source', icon: 'refresh-cw', labelKey: 'waste.refreshNowAction' })
    : { action: 'reimport-source', icon: 'refresh-cw', labelKey: 'waste.reimportAction' };
  // Diese Zeile hatte das staerkste Argument fuer das Menue: ihre eine Aktion
  // WECHSELT die Bedeutung (manuell abrufen / Zuordnung pruefen / neu
  // einlesen), und zwei der drei Faelle trugen dasselbe `refresh-cw`. Das
  // Icon allein konnte also gar nicht sagen, was passieren wird - die
  // Unterscheidung stand ausschliesslich im aria-label und war damit fuer
  // sehende Nutzer unsichtbar. Im Menue traegt jeder Fall seinen Satz.
  const menuId = `waste-source-menu-${source.id}`;
  return `
    <div class="list-row waste-row waste-source-row" data-source-id="${source.id}">
      <div class="list-row__main list-row__main--interactive" data-action="open-source" data-id="${source.id}" role="button" tabindex="0">
        <i data-lucide="${isUrl ? 'link' : 'file-text'}" aria-hidden="true"></i>
        <span class="list-row__body">
          <span class="list-row__name">${esc(source.name)} ${badge ? `<span class="waste-badge waste-badge--${badge.code}">${esc(t(badge.labelKey))}</span>` : ''}</span>
          <span class="list-row__meta">${coverage}</span>
        </span>
      </div>
      ${readOnly() ? '' : `
        <div class="row-actions">
          <button type="button" class="row-action" popovertarget="${menuId}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(t('common.moreActionsNamed', { name: source.name }))}">
            <i data-lucide="more-horizontal" aria-hidden="true"></i>
          </button>
          <div class="popover-menu" id="${menuId}" popover role="menu">
            <button type="button" role="menuitem" class="popover-menu__item" data-action="${rowAction.action}" data-id="${source.id}"><i data-lucide="${rowAction.icon}" aria-hidden="true"></i>${esc(t(rowAction.labelKey))}</button>
          </div>
        </div>`}
    </div>`;
}

export function renderSources() {
  const host = wasteState._container!.querySelector<HTMLElement>('#waste-sources-list');
  if (!host) return;
  redrawList(host, () => drawSources(host), { selector: '.waste-source-row[data-source-id]', keyAttr: 'data-source-id' });
}

function drawSources(host: HTMLElement) {
  if (state.loading) {
    host.replaceChildren();
    host.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 2, lines: 2 }));
    return;
  }
  if (!state.sources.length) {
    host.replaceChildren();
    // EIN VOLLER LEERZUSTAND JE SEITE (R18, 2026-10-07): die Seite fuehrt ihn
    // oben ("Noch nichts geplant" bzw. das Onboarding der Abfallarten). Die
    // Importquellen sind ein Nebenabschnitt mit eigenem Kopf und sagen es in
    // einem Satz - der Knopf darunter bleibt der Weg, den der Satz nennt.
    host.insertAdjacentHTML('beforeend', emptyStateHTML({
      compact: true,
      description: t('waste.emptySourcesDescription'),
      // Der Leerzustand NANNTE den Weg schon, ohne ihn anzubieten: seine
      // Beschreibung lautet woertlich „Importiere eine ICS-Datei deiner
      // Kommune..." - und liess den Leser dann allein damit, diese Datei
      // hinter dem unbeschrifteten „..." im Seitenkopf zu suchen. Der CTA
      // nimmt deshalb genau die Aktion, die der Satz darueber beschreibt
      // (`open-import`), nicht die URL-Quelle: ein Leerzustand, dessen Knopf
      // etwas anderes tut als sein eigener Text ankuendigt, ist schlimmer als
      // gar keiner.
      // Nur-lesen: derselbe Riegel wie beim Abfallart-Leerzustand darueber.
      // Sekundaer: der Primaerknopf der Seite ist der FAB ("Termin").
      action: readOnly() ? null : { label: t('waste.importFileAction'), icon: 'upload', tone: 'secondary', attrs: { id: 'waste-empty-add-source' } },
    }));
    host.querySelector('#waste-empty-add-source')?.addEventListener('click', () => wasteHooks.openImportWizard());
    if (window.lucide) window.lucide.createIcons({ el: host });
    return;
  }
  host.replaceChildren();
  host.insertAdjacentHTML('beforeend', state.sources.map(sourceRowHtml).join(''));
  if (window.lucide) window.lucide.createIcons({ el: host });
}

/**
 * Der Satz zu einem Abruf, der mit `outcome: 'error'` endete (#1909): der
 * Server nennt die Klasse des Fehlschlags in derselben Antwort (`reason`, dazu
 * `params`), die Seite sagt ihren Satz dafuer. Der gespeicherte Text der Quelle
 * (`last_error`) kommt nicht in den Toast.
 */
export function fetchFailureSentence(data: { reason?: string | null; params?: Record<string, unknown> | null } | null | undefined) {
  return errorSentence({ data: { reason: data?.reason, params: data?.params } }, 'waste.errorSourceFetch');
}

/**
 * Der Satz zum letzten gescheiterten Abruf einer Quelle (#1909): derselbe Fall,
 * den der Handabruf in seiner Antwort nennt, steht seit Migration 247 an der
 * Quelle (`last_error_reason`, `last_error_params`). `last_error` selbst ist der
 * englische Text des Servers und kommt nie in den Dialog; eine Quelle ohne
 * gespeicherten Fall (aelter als die Migration, oder ein Fehlschlag ohne
 * getypten Grund) bekommt den allgemeinen Satz.
 */
export function lastFailureSentence(source: WasteSource) {
  return fetchFailureSentence({ reason: source.last_error_reason, params: source.last_error_params });
}
