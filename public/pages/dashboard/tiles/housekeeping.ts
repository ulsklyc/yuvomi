import { t } from '/i18n.js';
import { housekeepingSinceLabel } from '/utils/day-label.js';
import { esc } from '/utils/html.js';
import { formatCurrency } from '../format.ts';
import { TILE_PARTS, emptySpanAttrs, tileSpanAttrs } from '../tile-grid.ts';
import { emptyRouteAction, widgetEmptyHtml, widgetHeader } from '../tile-parts.ts';
import { earnedWhenLabel } from './rewards.ts';

// --------------------------------------------------------
// Haushaltshilfe-Widget (Anwesenheit + offene Zahlung)
// --------------------------------------------------------

export interface HousekeepingStatus {
  configured?: boolean;
  present?: boolean;
  workerName?: string | null;
  presentSince?: string | null;
  unpaidAmount?: number | null;
  visitsThisMonth?: number | null;
  lastVisit?: string | null;
}

export function renderHousekeepingWidget(hk: HousekeepingStatus | null | undefined, currency: string, size = '1x1') {
  if (!hk?.configured) {
    return `<div class="widget widget--housekeeping"${emptySpanAttrs(size)}>
      ${widgetHeader('housekeeping', t('nav.housekeeping'), null, '/housekeeping')}
      ${widgetEmptyHtml(t('dashboard.housekeepingNone'), emptyRouteAction('/housekeeping', t('common.add')), 'housekeeping')}
    </div>`;
  }

  const unpaid = Number(hk.unpaidAmount) || 0;
  const visits = Number(hk.visitsThisMonth) || 0;
  const present = Boolean(hk.present);

  const statusBlock = present
    ? `<div class="housekeeping-widget__status housekeeping-widget__status--present">
        <span class="housekeeping-widget__dot" aria-hidden="true"></span>
        <div class="housekeeping-widget__lines">
          <div class="housekeeping-widget__state">${t('dashboard.housekeepingPresent')}</div>
          <div class="housekeeping-widget__sub">${hk.workerName ? `${esc(hk.workerName)} · ` : ''}${hk.presentSince ? t('dashboard.housekeepingSince', { time: housekeepingSinceLabel(hk.presentSince) }) : ''}</div>
        </div>
      </div>`
    : `<div class="housekeeping-widget__status">
        <span class="housekeeping-widget__dot housekeeping-widget__dot--idle" aria-hidden="true"></span>
        <div class="housekeeping-widget__lines">
          <div class="housekeeping-widget__state">${hk.lastVisit ? t('dashboard.housekeepingLastVisit', { date: earnedWhenLabel(hk.lastVisit) }) : t('dashboard.housekeepingNoVisits')}</div>
          <div class="housekeeping-widget__sub">${t('dashboard.housekeepingVisitsMonth', { count: visits })}</div>
        </div>
      </div>`;

  const unpaidChip = unpaid > 0
    ? `<div class="housekeeping-widget__unpaid"><i data-lucide="banknote" aria-hidden="true"></i><span>${t('dashboard.housekeepingUnpaid', { amount: formatCurrency(unpaid, currency) })}</span></div>`
    : '';

  const span = tileSpanAttrs(() => ({
    body: TILE_PARTS.statusPad + TILE_PARTS.housekeepingStatus + (unpaid > 0 ? TILE_PARTS.statusChip : 0),
  }), size);
  return `<div class="widget widget--housekeeping"${span}>
    ${widgetHeader('housekeeping', t('nav.housekeeping'), null, '/housekeeping')}
    <div class="widget__body">
      <div class="housekeeping-widget">${statusBlock}${unpaidChip}</div>
    </div>
  </div>`;
}
