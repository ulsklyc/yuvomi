import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { relativeDateLabel } from '/utils/day-label.js';
import { dateText } from '/utils/date-format.js';
import { TILE_PARTS, fillMore, fillRows, listRowCap, tileSpan } from '../tile-grid.ts';
import { emptyRouteAction, widgetEmpty, widgetHeader, widgetRows } from '../tile-parts.ts';

// --------------------------------------------------------
// Waste-Widget (naechste Abholung je aktivem Typ)
// --------------------------------------------------------

/**
 * waste: { items: WasteNextPerTypeEntry[], needsRefresh } (haushaltsweit,
 * /waste/occurrences/next liefert schon ein Eintrag je aktivem Typ, sortiert
 * nach Typ-Reihenfolge - die Kachel sortiert selbst nach Datum um, das ist
 * eine Praesentationsfrage, keine API-Vertragsfrage) | null (Ladefehler,
 * rendert die geteilte Fehlerkachel ueber den bestehenden try/catch in
 * renderDashboardLayout) | undefined (Kachel versteckt, kein Request gelaufen).
 */
interface WasteType {
  id: number;
  name: string;
  color?: string | null;
  icon?: string | null;
  sort_order: number;
}

interface WasteNext {
  date_key: string;
  moved?: boolean;
  coalesced?: boolean;
  origins: { kind: string; original_date?: string | null }[];
  deep_link: string;
}

interface WasteEntry {
  type: WasteType;
  next: WasteNext | null;
}

export interface WasteData {
  items?: WasteEntry[];
  needsRefresh?: boolean;
}

export function renderWasteWidget(waste: WasteData | null | undefined, size: string) {
  if (waste === null) throw new Error('waste widget slice failed to load');
  const items = waste?.items ?? [];
  const cap = listRowCap(size);
  const fill = fillRows(items.length, cap);
  const span = tileSpan((s: string, k = 0) => ({ items: items.length, cap: listRowCap(s) + k, extra: waste?.needsRefresh ? TILE_PARTS.wasteWarning : 0 }), size, fill);

  if (!items.length) {
    return html`<div class="widget widget--waste" ${span}>
      ${widgetHeader('waste', t('nav.waste'), null, '/waste')}
      ${widgetEmpty(t('waste.emptyTypesTitle'), emptyRouteAction('/waste', t('common.add')), 'waste')}
    </div>`;
  }

  // Datum zuerst, Typ-Reihenfolge nur als Tie-Breaker - anders als die
  // API-Grundsortierung (Typ-Reihenfolge), die fuer andere Aufrufer (Token/MCP)
  // die richtige Vorgabe bleibt.
  const sorted = [...items].sort((a, b) => {
    const ad = a.next?.date_key ?? null;
    const bd = b.next?.date_key ?? null;
    if (ad && bd && ad !== bd) return ad < bd ? -1 : 1;
    if (ad && !bd) return -1;
    if (!ad && bd) return 1;
    return (a.type.sort_order - b.type.sort_order) || (a.type.id - b.type.id);
  });
  const earliestDate = sorted.find((e) => e.next)?.next!.date_key ?? null;
  const upcomingCount = items.filter((e) => e.next).length;

  const capped = sorted.slice(0, cap + fill);
  const rows = capped.map((entry, index) => {
    const type = entry.type;
    const next = entry.next;
    const accent = type.color || 'var(--color-border)';
    const icon = type.icon ? html`<i data-lucide="${type.icon}" class="waste-widget-row__icon" aria-hidden="true"></i>` : nothing;

    if (!next) {
      return html`
        <div class="list-row waste-widget-row" data-route=${`/waste?type=${encodeURIComponent(String(type.id))}`} role="button" tabindex="0" ?data-fill-row=${index >= cap}>
          <span class="list-row__lead" aria-hidden="true"><span class="waste-widget-row__dot" style="--waste-color:${accent}"></span></span>
          <span class="list-row__main"><span class="list-row__name waste-widget-row__name">${icon}${type.name}</span></span>
          <span class="list-row__end waste-widget-row__date waste-widget-row__date--none">${t('waste.noUpcomingPickup')}</span>
        </div>`;
    }

    // Dieselbe Herkunfts-Extraktion wie originBadges() (pages/waste.js): der
    // Beleg fuer "verschoben" ist der Ursprungstermin des Schedule-Origins, nicht
    // ein eigenes Feld auf der Occurrence.
    const movedOriginal = next.moved
      ? next.origins.find((o) => o.kind === 'schedule' && o.original_date)?.original_date
      : null;
    const moved = next.moved
      ? html`<i data-lucide="move" class="waste-widget-row__flag" aria-label="${t('waste.movedFromBadge', { date: movedOriginal ? dateText(movedOriginal) : '' })}"></i>`
      : nothing;
    const coalesced = next.coalesced
      ? html`<i data-lucide="layers" class="waste-widget-row__flag" aria-label="${t('waste.coalescedHint')}"></i>`
      : nothing;
    const emphasize = next.date_key === earliestDate ? ' waste-widget-row__date--next' : '';

    return html`
      <div class="list-row waste-widget-row" data-route=${`/waste${next.deep_link}`} role="button" tabindex="0" ?data-fill-row=${index >= cap}>
        <span class="list-row__lead" aria-hidden="true"><span class="waste-widget-row__dot" style="--waste-color:${accent}"></span></span>
        <span class="list-row__main"><span class="list-row__name waste-widget-row__name">${icon}${type.name}${moved}${coalesced}</span></span>
        <span class="list-row__end waste-widget-row__date${emphasize}">${relativeDateLabel(next.date_key)}</span>
      </div>`;
  });

  const rest = Math.max(0, sorted.length - Math.min(capped.length, cap));
  const more = rest > 0
    ? html`<p class="waste-widget-more" ${fillMore(fill, rest, 'dashboard.wasteMore')}>${t('dashboard.wasteMore', { count: rest })}</p>`
    : nothing;
  // Quelle-braucht-Auffrischung (invariant #6) ist ein Source-, kein
  // Occurrence-Feld - eigener Fetch auf /waste/sources in ensureWasteSlice(),
  // dieselbe Badge-Bedeutung wie auf der Waste-Seite selbst (sourceHealthBadgeInfo).
  const refreshWarning = waste?.needsRefresh
    ? html`<div class="waste-widget__refresh-warning">
        <i data-lucide="alert-triangle" aria-hidden="true"></i>
        <span>${t('waste.sourceNeedsRefreshBadge')}</span>
      </div>`
    : nothing;

  return html`<div class="widget widget--waste" ${span}>
    ${widgetHeader('waste', t('nav.waste'), upcomingCount, '/waste')}
    <div class="widget__body widget__body--rows">
      ${widgetRows(rows, { className: 'waste-widget' })}${more}
      ${refreshWarning}
    </div>
  </div>`;
}
