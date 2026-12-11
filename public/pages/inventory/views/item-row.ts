/**
 * One item row and the groups of rows.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { formatMoney } from '/utils/money.js';
import { canSeeInventoryPrices } from '/permissions.js';
import { deadlineChipSpec } from '/utils/inventory-warranty.js';
import { statusLabel } from '../common.ts';

/** Geteilte Gruppen-Grammatik (styles/list-row.css), identisch zu
 *  public/pages/shopping.js#renderItems. Nimmt bereits gruppierte Daten
 *  entgegen (groupItemsByCategory ODER groupItemsByLocation), rendert beide
 *  gleich - die Gruppierungsstrategie ist Sache des Aufrufers. */
export function renderGroupedItems(groups) {
  return groups.map((g) => `
    <div class="list-group" data-group-key="${esc(g.key)}">
      <div class="list-group__title">
        ${esc(g.name)}
        <span class="list-group__count">${g.items.length}</span>
      </div>
      <div class="row-carrier">
        ${g.items.map(renderItemRow).join('')}
      </div>
    </div>`).join('');
}

/**
 * Fristen-Chip der Zeile - derselbe Baustein wie der Ablauf-Chip in Dokumente
 * (`.doc-badge`, list-row.css), damit eine Frist app-weit gleich aussieht.
 * Vorher stand hier ein 12px-`shield-alert` mit einem sr-only-Satz, der weder
 * Frist noch Datum nannte (Critique 2026-09-26). Welche Frist er zeigt und in
 * welchem Ton, entscheidet deadlineChipSpec() - dieselbe Regel, aus der Filter,
 * Kennzahl und Nav-Badge zaehlen. Die Garantie nennt ihr Enddatum ("bis"),
 * eine getrackte Frist den Abstand ("TUeV in 12 Tagen"); das Datum steht
 * zusaetzlich im title.
 */
function deadlineChipHtml(item) {
  const spec = deadlineChipSpec(item);
  if (!spec) return '';
  const date = dateText(spec.endDateKey);
  let text;
  if (spec.kind === 'warranty') {
    text = spec.state === 'expired' ? t('inventory.warrantyChipExpired') : t('inventory.warrantyChipUntil', { date });
  } else if (spec.state === 'expired') {
    text = t('inventory.deadlineChipOverdue', { label: spec.label });
  } else {
    text = spec.days === 0
      ? t('inventory.deadlineChipToday', { label: spec.label })
      : t('inventory.deadlineChipInDays', { label: spec.label, count: spec.days });
  }
  return `<span class="doc-badge doc-badge--${spec.tone}" title="${esc(date)}"><i data-lucide="calendar-clock" aria-hidden="true"></i>${esc(text)}</span>`;
}

/**
 * Zeile ueber die geteilte Grammatik (styles/list-row.css) statt eigener
 * Geometrie: .list-row traegt Flaeche/Trennlinie/Hoehe, .list-row__main
 * (--interactive) den Klickbereich, .list-row__name/.list-row__meta Name und
 * Ort - exakt wie pantry.js#rowEl, damit Inventar optisch nicht vom Vorrat
 * abweicht (Groesse, Abstand, Trennlinie sind app-weit EIN Wert, nicht
 * modulweise nachgebaut). Nur Statusbadge und Kaufpreis sind Inventar-eigen
 * (Vorrat hat kein Aequivalent zu beidem).
 *
 * Der Status steht nur, wenn er vom Normalfall abweicht: „Vorhanden" in jeder
 * Zeile war Rauschen, das die Ausnahmen (Verkauft, Verloren) verdeckte (R10 L3,
 * A6 P3-3). Die Detailansicht nennt ihn weiter immer.
 */
export function renderItemRow(item) {
  const hasAttachments = (item.attachments?.length ?? 0) > 0;
  const hasBookings = (item.linked_entries?.length ?? 0) > 0;
  return `
    <div class="list-row" data-id="${item.id}" data-md-id="${item.id}">
      <button type="button" class="list-row__main list-row__main--interactive" data-action="open-detail" data-md-focus>
        <span class="inventory-row__headline">
          <span class="list-row__name">${esc(item.name)}</span>
          ${hasAttachments ? `<i data-lucide="paperclip" class="icon-sm" aria-hidden="true"></i><span class="sr-only">${esc(t('inventory.hasAttachmentsLabel'))}</span>` : ''}
          ${hasBookings ? `<i data-lucide="receipt" class="icon-sm" aria-hidden="true"></i><span class="sr-only">${esc(t('inventory.hasBookingsLabel'))}</span>` : ''}
          ${item.status !== 'active' ? `<span class="inventory-status-badge inventory-status-badge--${esc(item.status)}">${esc(statusLabel(item.status))}</span>` : ''}
          ${deadlineChipHtml(item)}
        </span>
        ${item.location_path ? `<span class="list-row__meta">${esc(item.location_path)}</span>` : ''}
      </button>
      ${canSeeInventoryPrices() ? `<span class="inventory-row__value">${item.purchase_price != null ? esc(formatMoney(item.purchase_price, item.currency)) : ''}</span>` : ''}
    </div>`;
}
