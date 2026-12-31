/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { readRowHtml } from '/utils/read-row.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldError } from '/components/form-feedback.ts';
import { categoryLabel } from '/utils/shopping-categories.ts';
import { iconOrFallback } from '/utils/lucide-icons.ts';
import { amountPlaceholder, centsToAmountInput, amountInputToCents } from '/utils/money.ts';
import { amountFieldError } from '/utils/amount-field.ts';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { shopState, state } from '../state.ts';
import { priceReadText } from '../prices.ts';
import { readOnly } from '../access.ts';
import { renderShoppingSummary } from '../views/summary.ts';
import { storeName, plannedStoreName } from '../views/item-row.ts';
import { updateItemRow, refreshItemName, updateItemsList } from '../views/placement.ts';
import { renderShopControlsSlot } from '../views/list.ts';
import { itemMovedAway } from '../data.ts';
import { acknowledgeOwnChange } from '../live.ts';
import { reportError } from '../errors.ts';
import { deleteItemUndoable } from '../item-actions.ts';
import type { ShoppingItem, ShoppingPageState } from '../types.ts';

type ShoppingList = ShoppingPageState['lists'][number];

/** A text row of the read view: the shared read row (utils/read-row.ts), which escapes its text. */
function readRow(row: { icon: string; label: string; value: string; multiline?: boolean }): Markup {
  return html`${foreign(readRowHtml(row))}`;
}

/**
 * The link row of the read view. ZWILLING VON readRowHtml (utils/read-row.ts)
 * fuer genau diese Zeile: ihr Wert ist ein Link, und als fertiges Markup
 * (`valueHtml`) muesste die Adresse wieder maskiert werden (esc). Dasselbe Markup,
 * dieselben Klassen; test-read-row.js vergleicht beide. Eine leere Adresse
 * zeichnet keine Zeile, wie das Original.
 */
export function linkReadRow(url: string): Markup {
  if (!url.trim()) return nothing;
  const value = /^https?:\/\//i.test(url)
    ? html`<a class="item-details__link" href=${safeUrl(url)} target="_blank" rel="noopener noreferrer">${url}</a>`
    : url;
  return html`
        <div class="detail-row">
          <i class="detail-row__icon" data-lucide="link" aria-hidden="true"></i>
          <div class="detail-row__text">
            <span class="detail-row__label">${t('shopping.urlLabel')}</span>
            <span class="detail-row__value">${value}</span>
          </div>
        </div>`;
}

/**
 * Der Artikel bei `shopping: read`: Leseansicht, sonst nichts (Regel 9,
 * Bauart `openNoteReadModal()` in notes.js). Alles, was der Bearbeiten-Dialog
 * zeigt - Menge, Kategorie, Preis, Laden, Link, Notiz -, als Wert statt als
 * Eingabe; der Name steht im Titel. Kein Fusszeilen-Knopf, das X schliesst.
 * Der Link bleibt ein Link: ihn zu oeffnen ist Lesen.
 */
export function itemReadMarkup(item: ShoppingItem): Markup {
  return html`
    <div class="item-details-read detail-view" data-view="read" data-item-id="${item.id}">
      <div class="detail-view__rows">
        ${readRow({ icon: 'hash', label: t('shopping.itemQtyLabel'), value: item.quantity || '' })}
        ${readRow({ icon: iconOrFallback(state.categories.find((c) => c.name === item.category)?.icon, 'tag'), label: t('shopping.categoryLabel'), value: item.category ? categoryLabel(item.category) : '' })}
        ${readRow({ icon: 'store', label: t('shopping.plannedStoreLabel'), value: plannedStoreName(item) })}
        ${readRow({ icon: 'receipt', label: t('shopping.priceLabel'), value: priceReadText(item.price_cents) })}
        ${readRow({ icon: 'store', label: t('shopping.storeLabel'), value: storeName(item) })}
        <div id="item-details-read-last-purchased" hidden></div>
        ${linkReadRow(String(item.url ?? '').trim())}
        ${readRow({ icon: 'align-left', label: t('shopping.notesLabel'), value: item.notes || '', multiline: true })}
      </div>
    </div>`;
}

function openItemReadModal(item: ShoppingItem) {
  const view = itemReadMarkup(item);
  openModal({
    title: item.name,
    size: 'md',
    mount: (body: HTMLElement) => draw(body, view),
    onSave(panel) {
      window.lucide?.createIcons({ el: panel });
      const target = panel.querySelector('#item-details-read-last-purchased');
      if (target) {
        api.get(`/shopping/price-history?name=${encodeURIComponent(item.name)}&exclude_item_id=${item.id}&limit=1`).then((res) => {
          const last = res.data?.[0];
          // Ohne Kauf faellt der Platzhalter weg, der Zeilenabstand bleibt wie vorher.
          if (!last) { target.remove(); return; }
          const date = dateText(last.purchased_at);
          const price = priceReadText(last.price_cents);
          const line = last.store_name
            ? t('shopping.lastPurchasedLine', { price, store: last.store_name, date })
            : t('shopping.lastPurchasedLineNoStore', { price, date });
          draw(target, readRow({ icon: 'history', label: t('shopping.lastPurchased'), value: line }), 'beforebegin');
          target.remove();
          window.lucide?.createIcons({ el: panel });
        }).catch(() => target.remove());
      }
    },
  });
}

/** The preview link under the URL field: only for an http(s) address. */
function linkPreview(value: string): Markup {
  const v = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(v)) return nothing;
  return html`
      <a class="item-details__link" href=${safeUrl(v)} target="_blank" rel="noopener noreferrer">
        <i data-lucide="external-link" class="icon-sm" aria-hidden="true"></i>${t('shopping.openLink')}
      </a>`;
}

/** What a store field opens with; empty also for a store this device does not know. */
const storeNameOf = (id: number | null | undefined) => state.stores.find((st) => st.id === id)?.name ?? '';

/**
 * Die Nebenfelder des Artikel-Dialogs (Preis, Laden, Link, Notiz) - der Inhalt
 * von „Weitere Angaben" (R24, G3-Quer-P2-1).
 *
 * PREIS UND LADEN (#1003).
 *
 * NICHT ALS ZWANGSDIALOG BEIM ABHAKEN. Das Ticket sagt "erfasst,
 * wenn man abhakt - da ist die Zahl bekannt", und das stimmt; ein
 * Dialog, der sich bei JEDEM Haken oeffnet, waere im Laden aber
 * unertraeglich: das Abhaken ist die schnellste Geste der App und
 * bleibt es. Die Felder stehen deshalb hier, wo der Artikel ohnehin
 * geoeffnet wird - nachtragen statt unterbrechen.
 *
 * Betont bei einem abgehakten Artikel: dann ist die Frage aktuell.
 *
 * Laden: COMBOBOX, KEIN SELECT (#1003).
 *
 * Eine reine Auswahlliste ist bei einem frischen Haushalt leer und
 * bleibt es: der erste Laden muesste anderswo entstehen. Ein Knopf
 * daneben hilft hier nicht - das geteilte Modal kennt bewusst kein
 * Stacking (siehe modal.js), ein Manager darueber raeumte dieses
 * Formular samt getippter Eingaben weg.
 *
 * Also tippen oder waehlen: die Liste kommt als datalist dazu, und
 * ein unbekannter Name legt beim Speichern den Laden an. Umbenennen
 * und Loeschen liegen im Listenmenue, wo der Manager ein Dialog
 * erster Ebene sein darf.
 */
function itemMoreDetailsMarkup(item: ShoppingItem): Markup {
  return html`
        <div class="form-pair">
          <div class="form-group">
            <label class="form-label" for="item-details-price">${t('shopping.priceLabel')}</label>
            <input class="form-input" type="text" id="item-details-price" inputmode="decimal"
                   placeholder="${amountPlaceholder(state.currency)}"
                   ${fieldDefault(item.price_cents != null ? centsToAmountInput(item.price_cents, state.currency) : '')}>
            <div id="item-details-last-purchased" class="form-hint item-details__last-purchased" hidden></div>
          </div>
          <div class="form-group">
            <label class="form-label" for="item-details-store">${t('shopping.storeLabel')}</label>
            <input class="form-input" type="text" id="item-details-store" list="item-details-store-options"
                   autocomplete="off" placeholder="${t('shopping.storePlaceholder')}"
                   ${fieldDefault(storeNameOf(item.store_id))}>
            <datalist id="item-details-store-options">
              ${state.stores.map((st) => html`<option value="${st.name}"></option>`)}
            </datalist>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="item-details-url">${t('shopping.urlLabel')}</label>
          <input class="form-input" type="url" id="item-details-url" inputmode="url"
                 placeholder="${t('shopping.urlPlaceholder')}" ${fieldDefault(item.url || '')}>
          <div class="item-details__link-wrap" id="item-details-link">${linkPreview(item.url ?? '')}</div>
        </div>
        <div class="form-group">
          <label class="form-label" for="item-details-notes">${t('shopping.notesLabel')}</label>
          <textarea class="form-input" id="item-details-notes" rows="4"
                    placeholder="${t('shopping.notesPlaceholder')}" .value=${item.notes || ''}></textarea>
        </div>
`;
}

/**
 * DIE LISTE IST EINE EIGENE FORMULARZEILE (#1700, Entscheidung 2026-10-08),
 * unter Menge und Kategorie - die beiden bleiben nebeneinander, wie sie
 * waren, und der Dialog sieht mit einer Liste genauso aus wie mit fuenf,
 * nur ohne diese Zeile: mit einer Liste gibt es nichts zu waehlen. Sie
 * spricht die Zielform des Hauses (utils/form-row.ts, DESIGN.md
 * "Formularzeile"): Etikett links, der Wert rechts als randlose Auswahl.
 * Kein eigener "Verschieben"-Weg und kein Ziehen: der Dialog ist ohnehin der
 * Ort, an dem man einen Artikel umhaengt.
 *
 * ZWILLING VON formRowsHtml(formRowHtml({ label, labelFor, field: true, control }))
 * (utils/form-row.ts) fuer genau diese Zeile: dasselbe Markup, die Auswahl als
 * Vorlage statt als String; test-shopping-move-ui.js vergleicht beide.
 */
export function listFormRow(label: string, control: Markup): Markup {
  return html`<div class="form-rows"><div class="form-row form-field"><div class="form-row__copy"><label class="form-row__label" for="item-details-list">${label}</label></div><div class="form-row__control">${control}</div></div></div>`;
}

/** Die Zielliste, wenn es eine Wahl gibt. */
function listRowMarkup(targets: ShoppingList[], fromListId: number | null): Markup {
  if (targets.length <= 1) return nothing;
  return listFormRow(t('shopping.itemListLabel'), html`<select class="form-input" id="item-details-list">
              ${targets.map((l) => html`<option value="${l.id}" ?selected=${l.id === fromListId}>${l.name}</option>`)}
            </select>`);
}

/**
 * Das Formular des Artikel-Dialogs.
 *
 * KATEGORIE NICHT HALB (R24, G3-Quer-P2-1): am Telefon stand
 * „Obst & Gemue..." abgeschnitten in der halben Zeile. `--wide`
 * stapelt das Paar, sobald zwei Spalten unter 11rem fielen.
 *
 * PREIS, LADEN, LINK, NOTIZ HINTER „WEITERE ANGABEN" (R24, Critique
 * G3-Quer-P2-1): der Artikel-Dialog zeigte als einziger der Kueche
 * alles offen; Vorrat, Mahlzeit und Rezept falten ihre Nebenfelder.
 * Offen, sobald eines davon einen Wert traegt.
 *
 * LOESCHEN OHNE WISCHGESTE (A4 P1-1, WCAG 2.5.1). Am Touchgeraet
 * blendet shopping.css den Papierkorb der Zeile aus; einziger Weg
 * war das Wischen, das VoiceOver abfaengt. Jetzt links im Fuss wie
 * bei Mahlzeit und Rezept, und derselbe Weg wie Wisch und Knopf
 * (`deleteItemUndoable`: sofort weg, fuenf Sekunden Rueckgaengig).
 */
function itemEditMarkup(item: ShoppingItem, targets: ShoppingList[], fromListId: number | null): Markup {
  return html`
      <form id="item-details-form" class="item-details-form form-stack" novalidate autocomplete="off">
        <div class="form-group">
          <label class="form-label" for="item-details-name">${t('common.nameLabel')}${foreign(REQUIRED_MARK)}</label>
          <input class="form-input" type="text" id="item-details-name" required
                 ${fieldDefault(item.name)}>
        </div>
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="item-details-qty">${t('shopping.itemQtyLabel')}</label>
            <input class="form-input" type="text" id="item-details-qty"
                   placeholder="${t('shopping.itemQtyPlaceholder')}" ${fieldDefault(item.quantity || '')}>
          </div>
          <div class="form-group">
            <label class="form-label" for="item-details-cat">${t('shopping.categoryLabel')}</label>
            <select class="form-input" id="item-details-cat">
              ${state.categories.map((c) => html`<option value="${c.name}" ?selected=${c.name === item.category}>${categoryLabel(c.name)}</option>`)}
            </select>
          </div>
        </div>
        ${listRowMarkup(targets, fromListId)}
        <div class="form-group">
          <label class="form-label" for="item-details-planned-store">${t('shopping.plannedStoreLabel')}</label>
          <input class="form-input" type="text" id="item-details-planned-store" list="item-details-planned-store-options"
                 autocomplete="off" placeholder="${t('shopping.plannedStorePlaceholder')}"
                 ${fieldDefault(storeNameOf(item.planned_store_id))}>
          <datalist id="item-details-planned-store-options">
            ${state.stores.map((st) => html`<option value="${st.name}"></option>`)}
          </datalist>
        </div>
        ${advancedSectionMarkup(itemMoreDetailsMarkup(item), {
          open: item.price_cents != null || item.store_id != null || !!item.url || !!item.notes,
          hint: t('shopping.moreDetailsHint'),
        })}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--danger-outline" id="item-details-delete" data-delete-name="${item.name}"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>
          <button type="button" class="btn btn--secondary" id="item-details-cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.save')}</button>
        </div>
      </form>`;
}

export function openItemDetails(itemId: number, container: HTMLElement) {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  // Der Riegel steht VOR jeder Vorbereitung: bei `read` geht die Leseansicht auf.
  if (readOnly()) {
    openItemReadModal(item);
    return;
  }

  const fromListId = state.activeListId;
  // Ziel ist nur eine Liste, die neue Artikel annimmt (#2283): eine nur lesbar
  // gespiegelte wiese den Upload ab. Die eigene bleibt immer stehen - sie ist
  // kein Umzug. Ohne das Feld (ältere Antwort) gilt eine Liste als offen.
  const targets = state.lists.filter((l) => l.id === fromListId || l.accepts_new_items !== 0);
  const view = itemEditMarkup(item, targets, fromListId);

  openModal({
    title: t('common.editItem'),
    size: 'md',
    // Die Zeile oeffnen holt am Finger keine Tastatur (R23 D13; R24
    // G3-Quer-P2-1: Name fokussiert, Tastatur ueber dem halben Blatt).
    initialFocus: 'edit',
    mount: (body: HTMLElement) => draw(body, view),
    // Der Dialog meldet sich ab, wenn er zugeht (siehe `reloadAfterGone`).
    onClose: () => { if (shopState._itemDialog?.id === item.id) shopState._itemDialog = null; },
    onSave: (panel) => {
      // `context`: das Nachladen nach "gibt es nicht mehr" schliesst genau
      // diesen Dialog, nicht einen, der inzwischen offen ist (#1997).
      shopState._itemDialog = { id: item.id, panel, context: captureModalContext() };
      showLastPurchasedHint(panel, item);
      wireItemDetails(panel, item, container, fromListId);
    },
  });
}

/** Der letzte Kauf unter dem Preisfeld - und „Weitere Angaben" geht dafuer auf. */
function showLastPurchasedHint(panel: HTMLElement, item: ShoppingItem) {
  const hint = panel.querySelector<HTMLElement>('#item-details-last-purchased');
  if (!hint) return;
  api.get(`/shopping/price-history?name=${encodeURIComponent(item.name)}&exclude_item_id=${item.id}&limit=1`).then((res) => {
    const last = res.data?.[0];
    if (!last) return;
    const date = dateText(last.purchased_at);
    const price = priceReadText(last.price_cents);
    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'history');
    icon.className = 'icon-sm';
    icon.setAttribute('aria-hidden', 'true');
    const span = document.createElement('span');
    span.textContent = last.store_name
      ? t('shopping.lastPurchasedLine', { price, store: last.store_name, date })
      : t('shopping.lastPurchasedLineNoStore', { price, date });
    hint.replaceChildren(icon, span);
    hint.hidden = false;
    const details = panel.querySelector<HTMLDetailsElement>('.form-advanced');
    if (details) details.open = true;
    window.lucide?.createIcons({ el: hint });
  }).catch(() => {});
}

/** The fields the save reads, looked up once when the dialog is wired. */
type ItemFields = Record<'nameEl' | 'qtyEl' | 'catEl' | 'urlEl' | 'notesEl', any>
  & { openedWith: Record<'store_id' | 'planned_store_id', string> };

function wireItemDetails(panel: HTMLElement, item: ShoppingItem, container: HTMLElement, fromListId: number | null) {
  const form    = panel.querySelector('#item-details-form');
  const nameEl  = panel.querySelector('#item-details-name');
  const qtyEl   = panel.querySelector('#item-details-qty');
  const catEl   = panel.querySelector('#item-details-cat');
  const urlEl   = panel.querySelector<HTMLInputElement>('#item-details-url');
  const notesEl = panel.querySelector('#item-details-notes');
  const preview = panel.querySelector<HTMLElement>('#item-details-link')!;
  const openedWith = { store_id: storeNameOf(item.store_id), planned_store_id: storeNameOf(item.planned_store_id) };

  panel.querySelector('#item-details-cancel')?.addEventListener('click', () => closeModal());
  panel.querySelector('#item-details-delete')?.addEventListener('click', () => {
    // Der Dialog kann vor einem Rechtewechsel aufgegangen sein.
    if (readOnly()) return;
    // force: getippte, ungespeicherte Aenderungen gehen mit dem Artikel -
    // eine Rueckfrage "Verwerfen?" vor dem Loeschen fragte das Falsche.
    closeModal({ force: true });
    deleteItemUndoable(item.id, container);
  });

  urlEl?.addEventListener('input', () => {
    draw(preview, linkPreview(urlEl.value));
  });

  form?.addEventListener('submit', async (e: Event) => {
    e.preventDefault();
    // Der Dialog kann vor einem Rechtewechsel aufgegangen sein.
    if (readOnly()) return;
    await saveItemDetails(panel, item, container, fromListId, { nameEl, qtyEl, catEl, urlEl, notesEl, openedWith });
  });
}

/**
 * The store of a field, for the PATCH: only a field somebody changed goes along.
 * A store this device does not know (added elsewhere, or `/shopping/stores`
 * failed) stands there empty, and saving another field would clear it (#2825).
 */
async function changedStore(key: 'store_id' | 'planned_store_id', el: HTMLInputElement | null, before: string): Promise<Record<string, unknown>> {
  if (!el || el.value === before) return {};
  return { [key]: await resolveOrCreateStoreId(el.value) };
}

async function resolveOrCreateStoreId(rawName: string): Promise<number | null> {
  const name = rawName.trim();
  if (!name) return null;
  const known = state.stores.find((st) => st.name.toLowerCase() === name.toLowerCase());
  if (known) return known.id;
  const created = await api.post('/shopping/stores', { name });
  if (!state.stores.some((st) => st.id === created.data.id)) state.stores.push(created.data);
  return created.data.id;
}

async function saveItemDetails(panel: HTMLElement, item: ShoppingItem, container: HTMLElement, fromListId: number | null,
  { nameEl, qtyEl, catEl, urlEl, notesEl, openedWith }: ItemFields) {
  const name = nameEl.value.trim();
  if (!name) {
    reportFieldError(nameEl, t('common.nameRequired'));
    return;
  }
  const priceEl = panel.querySelector<HTMLInputElement>('#item-details-price');
  const storeEl = panel.querySelector<HTMLInputElement>('#item-details-store');
  const plannedStoreEl = panel.querySelector<HTMLInputElement>('#item-details-planned-store');
  // Der Preis kommt als Text herein und geht als ganze Cent hinaus: Geld
  // als Gleitkomma summiert sich sichtbar falsch, und die Historie, die
  // spaeter darauf aufbaut, addiert genau solche Zahlen. Ein leeres Feld
  // heisst "kein Preis", nicht "null Cent".
  // Der Grund steht benannt am Feld (D1): "1.200" unter de ist gruppiert,
  // nicht "ungueltig". 0 ist erlaubt (gratis), leer heisst "kein Preis".
  const priceProblem = amountFieldError(priceEl, state.currency, { sign: 'nonNegative' });
  if (priceProblem) {
    reportFieldError(...priceProblem);
    return;
  }
  const priceRoh = priceEl?.value.trim() ?? '';
  const priceCents = priceRoh === '' ? null : amountInputToCents(priceRoh, state.currency);
  const modalContext = captureModalContext();
  try {
    // Der Laden kommt als Name herein, die Zeile speichert eine ID. Ein
    // Name, den es noch nicht gibt, entsteht hier - der Server gibt bei
    // einem schon vorhandenen Namen dieselbe Zeile zurueck (COLLATE
    // NOCASE), zwei Schreibweisen werden also nicht zu zwei Laeden.
    // Geplanter Laden (#2825) bleibt streng getrennt von store_id.
    const stores = {
      ...await changedStore('store_id', storeEl, openedWith.store_id),
      ...await changedStore('planned_store_id', plannedStoreEl, openedWith.planned_store_id),
    };
    const payload: Record<string, unknown> = {
      name,
      quantity: qtyEl.value.trim() || null,
      category: catEl.value,
      notes: notesEl.value.trim() || null,
      url: urlEl.value.trim() || null,
      price_cents: priceCents,
      ...stores,
    };
    // Die Zielliste reist nur mit, wenn sie eine andere ist (#1700):
    // ein gewöhnliches Speichern bleibt ein gewöhnliches Speichern.
    const targetListId = Number(panel.querySelector<HTMLSelectElement>('#item-details-list')?.value) || fromListId;
    if (targetListId !== fromListId) payload.list_id = targetListId;
    const data = await api.patch(`/shopping/items/${item.id}`, payload);
    acknowledgeOwnChange(data);
    // Umgezogen ist er, wenn die Antwort die erbetene Liste traegt.
    if (payload.list_id !== undefined && data.data.list_id === payload.list_id) {
      closeModal({ force: true, context: modalContext });
      itemMovedAway(container, data.data, fromListId!);
      return;
    }
    // DER ARTIKEL WIRD BEIM SPEICHERN NACHGESCHLAGEN, nicht beim Oeffnen
    // festgehalten: waehrend der Dialog offen war, kann eine
    // Live-Auffrischung `state.items` ersetzt haben - dann ist `item` ein
    // Objekt, das nirgends mehr haengt, und die Bearbeitung landete dort
    // statt in der Liste. Die Zeile zeigte weiter den alten Namen, und
    // weil die Quittung die Marke vorrueckt, holte auch keine Abfrage
    // das nach. Fehlt der Artikel ganz (jemand hat ihn inzwischen
    // geloescht, oder er ist noch nicht wieder geladen), bleibt der
    // Neuaufbau aus dem Bestand.
    const aktuell = state.items.find((i) => i.id === item.id);
    if (!aktuell) {
      closeModal({ force: true, context: modalContext });
      updateItemsList(container);
      return;
    }
    const categoryChanged = data.data.category !== aktuell.category;
    const plannedStoreChanged = (data.data.planned_store_id ?? null) !== (aktuell.planned_store_id ?? null);
    Object.assign(aktuell, data.data);
    renderShoppingSummary(container);
    // force: der Dirty-Guard vergleicht gegen den Snapshot vom Öffnen und
    // sähe die gerade gespeicherten Felder als ungespeicherte Änderungen.
    // Ohne das fragte Speichern „Änderungen verwerfen?" (Issue #625).
    closeModal({ force: true, context: modalContext });
    // Ein Kategoriewechsel (oder ein Wechsel des geplanten Ladens in der
    // Laden-Ansicht bzw. bei aktivem Filter) verschiebt die Zeile in eine
    // andere Gruppe - dafür muss die Liste neu gruppiert werden. Sonst genügt
    // der schonende Weg, der Swipe-Closures und Scroll-Position erhält (#276).
    if (categoryChanged || (plannedStoreChanged && (state.groupMode === 'shop' || state.shopFilter !== 'all'))) {
      updateItemsList(container);
    } else {
      updateItemRow(container, aktuell);
      // Der erste (oder letzte) Plan eines Ladens bringt (nimmt) seinen Chip.
      if (plannedStoreChanged) renderShopControlsSlot(container);
      refreshItemName(container, aktuell);
    }
  } catch (err) {
    reportError(err, container);
  }
}
