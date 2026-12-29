/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { readDetailsLabel } from '/utils/read-row.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { state } from '../state.ts';
import { checkedOf } from '../sync.ts';
import { priceReadText, itemPriceCents } from '../prices.ts';
import { readOnly } from '../access.ts';
import { estimatedPrice } from './summary.ts';
import { deferredReveal } from '/utils/swipe-reveal.ts';
import type { ShoppingPriceItem, ShoppingItem } from '../types.ts';

/**
 * Dezente Inline-Indikatoren (Progressive Disclosure): zeigen an, dass ein
 * Artikel zusätzliche Details (Link/Notiz) trägt, ohne die Zeile zu überladen.
 * Rein visuell (aria-hidden) — der Zugang läuft über den beschrifteten Details-Button.
 */
export function renderItemMeta(item: ShoppingItem): Markup {
  if (!item.url && !item.notes) return nothing;
  return html`<span class="item-meta">${item.url ? html`<i data-lucide="link" class="item-meta__icon" aria-hidden="true"></i>` : nothing}${item.notes ? html`<i data-lucide="sticky-note" class="item-meta__icon" aria-hidden="true"></i>` : nothing}</span>`;
}

// Wie viele Tags eine Zeile zeigt, bevor sie zusammenfasst - wie auf den
// Aufgabenkarten, die am 12.08.2026 aus demselben Grund von drei auf EINEN
// gegangen sind: die Etiketten standen dort in einer Metazeile, die umbrach,
// hier auf einer dritten Zeile. Beides macht aus einer 64px-Zeile eine mit 91.
const ITEM_TAGS_VISIBLE = 1;

/**
 * Gespiegelte VTODO-CATEGORIES eines Einkaufspostens (#586).
 *
 * Anzeige, keine Bedienung: die Etiketten gehören der CalDAV-Quellliste, Yuvomi
 * verwaltet sie hier nicht und schreibt sie auch nicht zurück. Deshalb <span>
 * statt Button - anders als in den Aufgaben, wo ein Klick danach filtert.
 */
export function renderItemTags(tags: string[] | null | undefined): Markup {
  if (!tags?.length) return nothing;
  const shown = tags.slice(0, ITEM_TAGS_VISIBLE);
  const rest  = tags.length - shown.length;
  const chips: Markup[] = shown.map((tag: string) => html`<span class="tag list-row__tag">${tag}</span>`);
  if (rest > 0) {
    chips.push(html`<span class="tag list-row__tag list-row__tag--more"
                      title="${tags.slice(ITEM_TAGS_VISIBLE).join(', ')}">+${rest}</span>`);
  }
  // KEIN eigener Block mehr: die Etiketten stehen in der Metazeile neben der
  // Menge, nicht als dritte Zeile darunter. Als Block kosteten sie 27px in
  // jeder Zeile, die welche hat - gemessen 90,9px gegen 64px, und das war die
  // ganze Streuung des Einkaufs.
  return html`${chips}`;
}

/**
 * Traegt der Artikel etwas, das NUR im Bearbeiten-Dialog steht? Name, Menge,
 * Etiketten und (ueber die Gruppe) die Kategorie zeigt die Zeile selbst; Preis,
 * Laden, Link und Notiz nicht. Nur dann hat die Leseansicht bei `read` etwas zu
 * sagen, und nur dann bekommt die Zeile ihren Knopf - die Antwort folgt dem
 * DATENSATZ (Regel 2), ein Knopf ohne neuen Inhalt sagte nichts, was die Zeile
 * nicht schon sagt.
 */
function hasReadDetails(item: ShoppingItem) {
  return item.price_cents != null || Boolean(storeName(item)) || Boolean(item.url) || Boolean(item.notes);
}

/** Name des Ladens eines Artikels, leer, wenn keiner (mehr) gesetzt ist. */
export function storeName(item: ShoppingItem) {
  if (item?.store_id == null) return '';
  return state.stores.find((st) => st.id === item.store_id)?.name ?? '';
}

/** Name des geplanten Ladens eines Artikels (#2825), leer, wenn keiner (mehr) gesetzt ist. */
export function plannedStoreName(item: ShoppingItem) {
  if (item?.planned_store_id == null) return '';
  return state.stores.find((st) => st.id === item.planned_store_id)?.name ?? '';
}

/** Kleines Label fuer den geplanten Laden auf der Artikelzeile (#2825). */
export function renderPlannedStoreLabel(item: ShoppingItem): Markup {
  const name = plannedStoreName(item);
  if (!name) return nothing;
  return html`<span class="shopping-item__planned-store"><i data-lucide="store" class="shopping-item__planned-store-icon" aria-hidden="true"></i><span>${name}</span></span>`;
}

/**
 * Der Haken als ZEICHEN (#1265 P4, Bauart `.task-status-btn--static`): ein
 * `span role="img"`, dessen Beschriftung den Zustand nennt, statt eines
 * deaktivierten Knopfs, der „abhaken" verspraeche. Kein `data-action`: der
 * Zeilenklick sucht den Knopf ueber genau dieses Attribut und findet so nichts.
 */
export function itemStateLabel(item: ShoppingItem) {
  return `${item.name}: ${t(checkedOf(item) ? 'shopping.itemStateChecked' : 'shopping.itemStateOpen')}`;
}

function renderItemCheck(item: ShoppingItem, isDone: boolean): Markup {
  if (readOnly()) {
    return html`
        <span class="item-check item-check--static ${isDone ? 'item-check--checked' : ''}"
              role="img" aria-label="${itemStateLabel(item)}">
          <i data-lucide="check" class="item-check__icon" aria-hidden="true"></i>
        </span>`;
  }
  return html`
        <button class="item-check ${isDone ? 'item-check--checked' : ''}"
                data-action="toggle-item" data-id="${item.id}" data-checked="${checkedOf(item)}"
                aria-label="${isDone ? t('shopping.markUndoneLabel', { name: item.name }) : t('shopping.markDoneLabel', { name: item.name })}">
          <i data-lucide="check" class="item-check__icon" aria-hidden="true"></i>
        </button>`;
}

/**
 * Die Bedienzone bei `read`: hoechstens der Knopf zur Leseansicht, und nur,
 * wenn es dort etwas zu lesen gibt. Der Container bleibt auch leer stehen,
 * damit die Zeile ihre Form behaelt.
 */
function renderReadActions(item: ShoppingItem): Markup {
  if (!hasReadDetails(item)) return nothing;
  return html`
          <button class="row-action" data-action="item-details" data-id="${item.id}"
                  aria-label="${readDetailsLabel(item.name)}">
            <i data-lucide="info" class="icon-md" aria-hidden="true"></i>
          </button>`;
}

export function renderItem(item: ShoppingItem): Markup {
  const isDone = Boolean(checkedOf(item));
  const ro = readOnly();
  const meta = renderItemDetailsMeta(item);
  const plannedLabel = renderPlannedStoreLabel(item);
  // ZWEI SICHTBAR, DER REST IM MEHR-KNOPF (Entscheidung 2026-10-07,
  // utils/row-action.ts): Stift und Papierkorb standen in jeder der 23 Zeilen -
  // drei Dauer-Aktionen neben dem Haken. Bearbeiten und Loeschen sind jetzt
  // Eintraege mit Wort; Loeschen bleibt widerrufbar (Undo-Toast) und per
  // Wischen erreichbar.
  // MEHR VOR DEM GRIFF (R21, D10 Zeilen-Endzone): der Griff steht in jeder
  // sortierbaren Liste ganz rechts, wie in den Aufgaben - hier stand er als
  // einziges Modul vor dem Mehr-Knopf.
  const actions = ro ? renderReadActions(item) : html`
          ${foreign(rowMenuHtml({
            id: `shopping-item-menu-${item.id}`,
            label: t('common.moreActionsNamed', { name: item.name }),
            defer: true,
            items: [
              { action: 'item-details', id: item.id, icon: 'pencil', label: t('common.edit') },
              { action: 'delete-item', id: item.id, icon: 'trash-2', label: t('common.delete'), danger: true },
            ],
          }))}
          <!-- Griff für die Handsortierung (#678). Ein BUTTON, kein role="img"
               wie im Kategorie-Manager: dort steht daneben ein Auf/Ab-Paar als
               Tastaturpfad, hier trägt der Griff ihn selbst (Pfeiltasten bei
               Fokus). Die Einkaufszeile hat schon Abhaken, Details, Löschen und
               zwei Wischgesten - zwei weitere Knöpfe hätten die Bedienzone auf
               dem Handy zugestellt. -->
          <button class="row-action list-row__drag" data-action="reorder-handle" data-id="${item.id}"
                  aria-label="${t('shopping.reorderHandle', { name: item.name })}"
                  title="${t('shopping.reorderHandleHint')}">
            <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
          </button>
`;
  return html`
    <div class="swipe-row${ro ? ' swipe-row--static' : ''}" data-swipe-id="${item.id}" data-swipe-checked="${checkedOf(item)}">
      ${ro ? nothing : html`<div class="swipe-reveal swipe-reveal--done swipe-reveal--leading" aria-hidden="true">${deferredReveal(doneRevealContent(isDone))}
      </div>
      <div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">${deferredReveal(html`
        <i data-lucide="trash-2" class="icon-xl" aria-hidden="true"></i>
        <span>${t('shopping.swipeDelete')}</span>`)}
      </div>`}
      <div class="list-row shopping-item ${isDone ? 'shopping-item--checked' : ''}${ro ? ' shopping-item--static' : ''}"
           data-item-id="${item.id}">
        ${renderItemCheck(item, isDone)}
        <div class="list-row__main">
          <div class="list-row__name">${item.name}${renderItemMeta(item)}</div>
          ${meta !== nothing || plannedLabel !== nothing || item.tags?.length ? html`<div class="list-row__meta">
            ${meta}
            ${plannedLabel}
            ${renderItemTags(item.tags)}
          </div>` : nothing}
        </div>
        <!-- Geteilte .row-action-Grammatik aus layout.css (app-weit von sieben
             Modulen genutzt), gruppiert in der geteilten .list-row__actions -
             vorher hingen die zwei Buttons als direkte Flex-Kinder in der Zeile,
             wodurch die Bedienzone in jedem Tab anders zusammengesetzt war. -->
        <div class="list-row__actions">
          ${actions}
        </div>
      </div>
    </div>`;
}

/**
 * Der Inhalt des Abhak-Panels der Wischgeste: er folgt dem Zustand der Zeile
 * (`updateItemRow` zeichnet ihn nach dem Abhaken neu).
 */
export function doneRevealContent(isDone: boolean): Markup {
  return html`
        <i data-lucide="${isDone ? 'rotate-ccw' : 'check'}" class="icon-xl" aria-hidden="true"></i>
        <span>${isDone ? t('shopping.swipeBack') : t('shopping.swipeCheck')}</span>`;
}

/**
 * Baut die kombinierte Metazeile aus Menge und Zeilenpreis (#1003):
 * z.B. "3 · 30,00 €" in einheitlicher Typografie.
 * @param {ShoppingPriceItem} item
 */
export function renderItemDetailsMeta(item: ShoppingPriceItem): Markup {
  const qtyText = String(item.quantity ?? '').trim();
  const price = itemPriceCents(item);
  let priceMarkup: Markup = nothing;

  if (price != null) {
    const isEstimated = item.price_cents == null && item.estimated_price_cents != null;
    const formatted = priceReadText(price);
    if (isEstimated) {
      priceMarkup = html`<span class="shopping-item__price shopping-item__price--estimated">${estimatedPrice(formatted)}</span>`;
    } else {
      priceMarkup = html`<span class="shopping-item__price">${formatted}</span>`;
    }
  }

  const parts: Markup[] = [];
  if (qtyText) {
    parts.push(html`<span class="shopping-item__quantity">${qtyText}</span>`);
  }
  if (priceMarkup !== nothing) {
    parts.push(priceMarkup);
  }

  if (!parts.length) return nothing;
  const separator = html`<span class="shopping-item__dot" aria-hidden="true">${t('shopping.metaSeparator')}</span>`;
  return html`<span class="shopping-item__subtotal-group">${parts.map((part, i) => (i ? html`${separator}${part}` : part))}</span>`;
}
