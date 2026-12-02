import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { TILE_GEOMETRY } from '/utils/dashboard-widgets.js';
import { MODULE_ICON } from '/nav-icons.js';
import { TILE_PARTS, emptySpanAttrs, listMoreLine, listTotal, tileSpanAttrs } from '../tile-grid.ts';
import { emptyRouteAction, widgetEmptyHtml, widgetHeader, widgetRows } from '../tile-parts.ts';

// --------------------------------------------------------
// Shopping-Widget
// --------------------------------------------------------

/**
 * Was die Einkaufs-Kachel aus der Antwort liest (#1818). Mit einer Auswahl
 * liefert die Route `shoppingTile` - die gewaehlten Listen, die offenen Artikel
 * darin und wie viele gewaehlte Listen es gibt. Ohne Auswahl (oder wenn das
 * Feld fehlt) gelten die Felder, die auch das Heute-Blatt und die Wand lesen.
 * Die Kachel ist der EINZIGE Leser von `shoppingTile`.
 */
interface ShoppingItem {
  name: string;
  quantity?: string | null;
}

interface ShoppingList {
  id: number;
  name: string;
  total_count: number;
  open_count: number;
  items: ShoppingItem[];
}

interface ShoppingData {
  shoppingTile?: { lists?: ShoppingList[]; openCount?: number | null; listCount?: number | null } | null;
  shoppingLists?: ShoppingList[];
  shoppingOpenCount?: number | null;
  shoppingOpenLists?: number | null;
}

export function renderShoppingTile(data: ShoppingData | null | undefined, size = '2x1') {
  const tile = data?.shoppingTile;
  if (tile && Array.isArray(tile.lists)) {
    return renderShoppingLists(tile.lists, tile.openCount, tile.listCount, size);
  }
  return renderShoppingLists(data?.shoppingLists ?? [], data?.shoppingOpenCount, data?.shoppingOpenLists, size);
}

export function renderShoppingLists(lists: ShoppingList[], openTotal: number | null = null, listTotalCount: number | null = null, size = '2x1') {
  if (!lists.length) {
    return `<div class="widget widget--shopping"${emptySpanAttrs(size)}>
      ${widgetHeader('shopping', t('nav.shopping'), 0, '/shopping')}
      ${widgetEmptyHtml(t('dashboard.noShoppingLists'), emptyRouteAction('/shopping', t('common.add')), 'shopping')}
    </div>`;
  }

  // Der Server liefert hoechstens drei Listen und zaehlt daneben, woraus sie
  // geschnitten sind (listTotal): ohne Auswahl ueber alle Listen mit Offenem
  // (`shoppingOpenCount`, `shoppingOpenLists`), mit Auswahl ueber die
  // gewaehlten (`shoppingTile.openCount`, `.listCount`). Ohne die Zahlen
  // bleibt es bei der Summe der geladenen Listen.
  const totalOpen = listTotal(openTotal, lists.reduce((sum, l) => sum + l.open_count, 0));
  // "+n weitere Listen" nennt, was der Deckel abschneidet. OHNE Auswahl sind
  // das Listen mit Offenem, und jede gezeigte hat welches. MIT Auswahl (#1818)
  // ist es JEDE gewaehlte Liste, auch eine fertig gekaufte: "eine gewaehlte
  // Liste bleibt stehen" haelt nur, wenn die abgeschnittene als "+1" da ist.
  const moreLists = listTotal(listTotalCount, lists.length) - lists.length;

  const listsHtml = lists.map((list) => {
    const progress = list.total_count > 0
      ? Math.round(((list.total_count - list.open_count) / list.total_count) * 100)
      : 0;

    const itemsHtml = list.items.map((item) => `
      <div class="shopping-widget-item">
        <span class="shopping-widget-item__name">${esc(item.name)}</span>
        ${item.quantity ? `<span class="shopping-widget-item__qty">${esc(item.quantity)}</span>` : ''}
      </div>
    `).join('');

    const moreCount = list.open_count - list.items.length;

    // JEDE ZEILE MEINT EINE LISTE, also fuehrt sie auch dorthin. Ein blankes
    // `/shopping` oeffnet die erste Liste der Einkaufsseite (die aelteste),
    // waehrend die Kachel die zuletzt geaenderte zuerst zeigt - der Tipp auf
    // "Drogerie" landete im Wocheneinkauf. Der Kachelkopf bleibt beim blanken
    // Pfad: er zaehlt ueber mehrere Listen (alle, oder die gewaehlten) und ist
    // der Sammelverweis. Eine inzwischen geloeschte id faellt
    // auf der Einkaufsseite auf die erste Liste zurueck.
    const listRoute = `/shopping?list=${encodeURIComponent(String(list.id))}`;

    return `
      <div class="list-row shopping-widget-list" data-route="${esc(listRoute)}" role="button" tabindex="0">
        <span class="list-row__lead shopping-widget-list__icon" aria-hidden="true"><i data-lucide="${MODULE_ICON.shopping}"></i></span>
        <div class="list-row__main">
        <div class="shopping-widget-list__header">
          <span class="list-row__name shopping-widget-list__name">${esc(list.name)}</span>
          <span class="list-row__end shopping-widget-list__count">${list.total_count - list.open_count}/${list.total_count}</span>
        </div>
        <div class="shopping-widget-list__progress">
          <div class="shopping-widget-list__bar" style="--progress-scale:${progress / 100}"></div>
        </div>
        <div class="shopping-widget-list__items">
          ${itemsHtml}
          ${listMoreLine('dashboard.shoppingMore', moreCount)}
          ${/* Eine AUSGEWAEHLTE Liste steht auch ohne Offenes da (#1818): die
                Zeile bleibt der Weg zu ihr und sagt, warum sie leer ist. */ ''}
          ${list.open_count === 0 ? `<div class="shopping-widget-item shopping-widget-item--more">${esc(t('dashboard.shoppingListNothingOpen'))}</div>` : ''}
        </div>
        </div>
      </div>
    `;
  }).join('');

  /* Je Liste eine zusammengesetzte Zeile (U11): Name und Zahl, Balken, die
   * Artikel in je einer Zeile, ggf. "+N weitere" bzw. "nichts offen". */
  const listPx = (list: ShoppingList) => {
    const n = list.items.length;
    return TILE_PARTS.shoppingList + n * TILE_PARTS.shoppingItem + Math.max(0, n - 1) * TILE_PARTS.shoppingItemGap
      + (list.open_count - n > 0 ? TILE_PARTS.shoppingMore : 0) + (list.open_count === 0 ? TILE_PARTS.shoppingNothing : 0);
  };
  const listsPx = lists.reduce((sum, list, i) => sum + listPx(list) + (i ? 1 : 0), 0);
  const span = tileSpanAttrs(() => ({
    body: TILE_GEOMETRY.rowsPad + listsPx + (moreLists > 0 ? TILE_GEOMETRY.more : 0),
  }), size);
  return `<div class="widget widget--shopping"${span}>
    ${widgetHeader('shopping', t('nav.shopping'), totalOpen, '/shopping')}
    <div class="widget__body widget__body--rows">${widgetRows(listsHtml)}${listMoreLine('dashboard.shoppingMoreLists', moreLists)}</div>
  </div>`;
}

// --------------------------------------------------------
// Wetter-Widget
// --------------------------------------------------------

export const WEATHER_ICON_BASE = '/api/v1/weather/icon/';
