import { getNumberFormat, t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { EXPIRY_SOON_DAYS, pantryExpiryTone, pantryExpiryPhrase } from '/utils/pantry-status.js';
import { locationLabel } from '/utils/pantry-locations.js';
import { pantryQuantityLabel } from '/shared/pantry-units.js';
import { hasIcon } from '/utils/lucide-icons.js';
import { fillMoreAttrs, fillRowAttr, fillRows, listRowCap, tileSpanAttrs } from '../tile-grid.ts';
import { widgetEmptyHtml, widgetHeader, widgetRows } from '../tile-parts.ts';

// --------------------------------------------------------
// Vorrat-Widget „Laeuft bald ab" (Critique 2026-09-23)
// --------------------------------------------------------

interface PantryItem {
  name: string;
  quantity: number | string;
  unit: string;
  days_left: number | string;
  location_icon?: string | null;
  location_name?: string | null;
}

export interface PantryData {
  items?: PantryItem[];
  total?: number | string | null;
}

/** Menge knapp: 2 bleibt "2", 2,5 wird lokalisiert - wie auf der Vorratsseite,
 *  und ueber denselben Helfer, damit die Einheit mitflektiert („6 Dosen"). */
function pantryQuantityText(item: PantryItem) {
  const nf = getNumberFormat({ maximumFractionDigits: 2 });
  return pantryQuantityLabel(item.quantity, item.unit, { t, formatNumber: (n) => nf.format(n) });
}

/**
 * pantryExpiring: { items, todayItems, total, expiredCount, todayCount } aus
 * GET /dashboard (services/pantry-expiring.js) | null (Ladefehler, rendert die
 * geteilte Fehlerkachel ueber den try/catch in renderDashboardLayout).
 *
 * EINE ZEILE IST EINE CHARGE, nicht ein Produkt: zwei Packungen Milch mit zwei
 * Daten sind zwei Zeilen, wie auf der Vorratsseite. Das Haushalts-Produkt ueber
 * der Charge (#1448) steht noch aus, und eine Gruppierung nach Namen waere
 * hier eine zweite, eigene Vorstellung davon.
 *
 * DIE RESTTAGE KOMMEN VOM SERVER (`days_left`), gerechnet am Haushaltstag
 * derselben Antwort, aus der auch Badge und Zaehler stammen. Eine zweite
 * Rechnung hier kippte kurz nach Mitternacht gegen die Badge daneben.
 *
 * Der Ton spricht nur in der Resttage-Zeile, und nur, wo es etwas zu tun gibt:
 * abgelaufen im Gefahrenton, heute und morgen im Warnton, alles Weitere im
 * Sekundaerton. Eine Liste, die jede Zeile rot faerbt, sagt nichts mehr.
 *
 * Reine Anzeige - kein Knopf, der schreibt. Wer nur lesen darf, sieht dieselbe
 * Kachel; die Zeilen fuehren in den passend gefilterten Vorrat.
 */
export function renderPantryWidget(pantry: PantryData | null | undefined, size: string) {
  if (pantry === null || pantry === undefined) throw new Error('pantry widget slice failed to load');
  const title = t('dashboard.pantryExpiringTitle');
  const items = Array.isArray(pantry.items) ? pantry.items : [];
  const pantryTotal = Number.isFinite(Number(pantry.total)) ? Number(pantry.total) : items.length;
  const cap = listRowCap(size);
  const fill = fillRows(items.length, cap);
  const span = tileSpanAttrs((s: string, k = 0) => ({ items: items.length, total: pantryTotal, cap: listRowCap(s) + k }), size, fill);

  if (!items.length) {
    return `<div class="widget widget--pantry"${span}>
      ${widgetHeader('pantry', title, null, '/pantry')}
      ${widgetEmptyHtml(t('dashboard.pantryExpiringEmpty', { count: EXPIRY_SOON_DAYS }))}
    </div>`;
  }

  const shown = items.slice(0, cap + fill);
  const rows = shown.map((item, index) => {
    const days = Number(item.days_left);
    const tone = pantryExpiryTone(days);
    const phrase = pantryExpiryPhrase(days);
    const label = phrase.count === undefined ? t(phrase.key) : t(phrase.key, { count: phrase.count });
    const icon = item.location_icon && hasIcon(item.location_icon) ? item.location_icon : 'package';
    const meta = [pantryQuantityText(item), item.location_name ? locationLabel(item.location_name) : '']
      .filter(Boolean).join(' · ');
    const filter = tone === 'expired' ? 'expired' : 'soon';
    return `
      <div class="list-row pantry-widget-row" data-route="/pantry?filter=${filter}" role="button" tabindex="0"${fillRowAttr(index, cap)}>
        <span class="list-row__lead pantry-widget-row__icon" aria-hidden="true"><i data-lucide="${esc(icon)}"></i></span>
        <div class="list-row__main pantry-widget-row__body">
          <div class="list-row__name pantry-widget-row__name">${esc(item.name)}</div>
          <div class="list-row__meta pantry-widget-row__meta">${esc(meta)}</div>
        </div>
        <div class="list-row__end pantry-widget-row__days pantry-widget-row__days--${tone}">${esc(label)}</div>
      </div>`;
  }).join('');

  // Gezaehlt gegen die SERVER-Gesamtzahl: der Server deckelt die Liste selbst,
  // und eine Fussnote aus der geladenen Laenge verschwiege genau diesen Schnitt
  // (dieselbe Lehre wie beim Countdown, #647).
  const total = Number.isFinite(Number(pantry.total)) ? Number(pantry.total) : items.length;
  const rest = Math.max(0, total - Math.min(shown.length, cap));
  const more = rest > 0
    ? `<p class="pantry-widget-more"${fillMoreAttrs(fill, rest, 'dashboard.pantryExpiringMore')}>${esc(t('dashboard.pantryExpiringMore', { count: rest }))}</p>`
    : '';

  return `<div class="widget widget--pantry"${span}>
    ${widgetHeader('pantry', title, total, '/pantry')}
    <div class="widget__body widget__body--rows">${widgetRows(rows)}${more}</div>
  </div>`;
}
