/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { formRowsHtml, formRowHtml } from '/utils/form-row.js';
import { readRowHtml } from '/utils/read-row.js';
import { openModal, closeModal, captureModalContext, reportFieldError, advancedSection } from '/components/modal.js';
import { categoryLabel } from '/utils/shopping-categories.js';
import { amountPlaceholder, centsToAmountInput, amountInputToCents } from '/utils/money.js';
import { amountFieldError } from '/utils/amount-field.js';
import { shopState, state } from '../state.ts';
import { priceReadText } from '../prices.ts';
import { readOnly } from '../access.ts';
import { renderShoppingSummary } from '../views/summary.ts';
import { storeName } from '../views/item-row.ts';
import { updateItemRow, refreshItemName, updateItemsList } from '../views/placement.ts';
import { itemMovedAway } from '../data.ts';
import { acknowledgeOwnChange } from '../live.ts';
import { reportError } from '../errors.ts';
import { deleteItemUndoable } from '../item-actions.ts';
import type { ShoppingItem } from '../types.ts';

/**
 * Der Artikel bei `shopping: read`: Leseansicht, sonst nichts (Regel 9,
 * Bauart `openNoteReadModal()` in notes.js). Alles, was der Bearbeiten-Dialog
 * zeigt - Menge, Kategorie, Preis, Laden, Link, Notiz -, als Wert statt als
 * Eingabe; der Name steht im Titel. Kein Fusszeilen-Knopf, das X schliesst.
 * Der Link bleibt ein Link: ihn zu oeffnen ist Lesen.
 */
export function itemReadHtml(item: ShoppingItem) {
  const url = String(item.url ?? '').trim();
  const link = /^https?:\/\//i.test(url)
    ? `<a class="item-details__link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`
    : esc(url);
  return `
    <div class="item-details-read detail-view" data-view="read" data-item-id="${item.id}">
      <div class="detail-view__rows">
        ${readRowHtml({ icon: 'hash', label: t('shopping.itemQtyLabel'), value: item.quantity || '' })}
        ${readRowHtml({ icon: 'tag', label: t('shopping.categoryLabel'), value: item.category ? categoryLabel(item.category) : '' })}
        ${readRowHtml({ icon: 'receipt', label: t('shopping.priceLabel'), value: priceReadText(item.price_cents) })}
        ${readRowHtml({ icon: 'store', label: t('shopping.storeLabel'), value: storeName(item) })}
        <div id="item-details-read-last-purchased" hidden></div>
        ${readRowHtml({ icon: 'link', label: t('shopping.urlLabel'), valueHtml: link })}
        ${readRowHtml({ icon: 'align-left', label: t('shopping.notesLabel'), value: item.notes || '', multiline: true })}
      </div>
    </div>`;
}

function openItemReadModal(item: ShoppingItem) {
  openModal({
    title: item.name,
    size: 'md',
    content: itemReadHtml(item),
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
          target.insertAdjacentHTML('beforebegin', readRowHtml({ icon: 'history', label: t('shopping.lastPurchased'), value: line }));
          target.remove();
          window.lucide?.createIcons({ el: panel });
        }).catch(() => target.remove());
      }
    },
  });
}

/**
 * Die Nebenfelder des Artikel-Dialogs (Preis, Laden, Link, Notiz) - der Inhalt
 * von „Weitere Angaben" (R24, G3-Quer-P2-1).
 */
function itemMoreDetailsHtml(item: ShoppingItem, linkPreview: any) {
  return `
        ${/* PREIS UND LADEN (#1003).
            *
            * NICHT ALS ZWANGSDIALOG BEIM ABHAKEN. Das Ticket sagt "erfasst,
            * wenn man abhakt - da ist die Zahl bekannt", und das stimmt; ein
            * Dialog, der sich bei JEDEM Haken oeffnet, waere im Laden aber
            * unertraeglich: das Abhaken ist die schnellste Geste der App und
            * bleibt es. Die Felder stehen deshalb hier, wo der Artikel ohnehin
            * geoeffnet wird - nachtragen statt unterbrechen.
            *
            * Betont bei einem abgehakten Artikel: dann ist die Frage aktuell. */ ''}
        <div class="form-pair">
          <div class="form-group">
            <label class="form-label" for="item-details-price">${t('shopping.priceLabel')}</label>
            <input class="form-input" type="text" id="item-details-price" inputmode="decimal"
                   placeholder="${esc(amountPlaceholder(state.currency))}"
                   value="${item.price_cents != null ? esc(centsToAmountInput(item.price_cents, state.currency)) : ''}">
            <div id="item-details-last-purchased" class="form-hint item-details__last-purchased" hidden></div>
          </div>
          <div class="form-group">
            <label class="form-label" for="item-details-store">${t('shopping.storeLabel')}</label>
            ${/* COMBOBOX, KEIN SELECT (#1003).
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
                * erster Ebene sein darf. */ ''}
            <input class="form-input" type="text" id="item-details-store" list="item-details-store-options"
                   autocomplete="off" placeholder="${esc(t('shopping.storePlaceholder'))}"
                   value="${esc(state.stores.find((st) => st.id === item.store_id)?.name ?? '')}">
            <datalist id="item-details-store-options">
              ${state.stores.map((st) => `<option value="${esc(st.name)}"></option>`).join('')}
            </datalist>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="item-details-url">${t('shopping.urlLabel')}</label>
          <input class="form-input" type="url" id="item-details-url" inputmode="url"
                 placeholder="${t('shopping.urlPlaceholder')}" value="${esc(item.url || '')}">
          <div class="item-details__link-wrap" id="item-details-link">${linkPreview(item.url)}</div>
        </div>
        <div class="form-group">
          <label class="form-label" for="item-details-notes">${t('shopping.notesLabel')}</label>
          <textarea class="form-input" id="item-details-notes" rows="4"
                    placeholder="${t('shopping.notesPlaceholder')}">${esc(item.notes || '')}</textarea>
        </div>
`;
}

export function openItemDetails(itemId: number, container: HTMLElement) {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  // Der Riegel steht VOR jeder Vorbereitung: bei `read` geht die Leseansicht auf.
  if (readOnly()) {
    openItemReadModal(item);
    return;
  }

  const linkPreview = (value: string) => {
    const v = String(value ?? '').trim();
    if (!/^https?:\/\//i.test(v)) return '';
    return `
      <a class="item-details__link" href="${esc(v)}" target="_blank" rel="noopener noreferrer">
        <i data-lucide="external-link" class="icon-sm" aria-hidden="true"></i>${t('shopping.openLink')}
      </a>`;
  };

  // DIE LISTE IST EINE EIGENE FORMULARZEILE (#1700, Entscheidung 2026-10-08),
  // unter Menge und Kategorie - die beiden bleiben nebeneinander, wie sie
  // waren, und der Dialog sieht mit einer Liste genauso aus wie mit fuenf,
  // nur ohne diese Zeile: mit einer Liste gibt es nichts zu waehlen. Sie
  // spricht die Zielform des Hauses (utils/form-row.js, DESIGN.md
  // "Formularzeile"): Etikett links, der Wert rechts als randlose Auswahl.
  // Kein eigener "Verschieben"-Weg und kein Ziehen: der Dialog ist ohnehin der
  // Ort, an dem man einen Artikel umhaengt.
  const fromListId = state.activeListId;
  // Ziel ist nur eine Liste, die neue Artikel annimmt (#2283): eine nur lesbar
  // gespiegelte wiese den Upload ab. Die eigene bleibt immer stehen - sie ist
  // kein Umzug. Ohne das Feld (ältere Antwort) gilt eine Liste als offen.
  const targets = state.lists.filter((l) => l.id === fromListId || l.accepts_new_items !== 0);
  const listRow = targets.length > 1 ? formRowsHtml(formRowHtml({
    label: t('shopping.itemListLabel'),
    labelFor: 'item-details-list',
    field: true,
    control: `<select class="form-input" id="item-details-list">
              ${targets.map((l) => `<option value="${l.id}" ${l.id === fromListId ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}
            </select>`,
  })) : '';

  openModal({
    title: t('common.editItem'),
    size: 'md',
    // Die Zeile oeffnen holt am Finger keine Tastatur (R23 D13; R24
    // G3-Quer-P2-1: Name fokussiert, Tastatur ueber dem halben Blatt).
    initialFocus: 'edit',
    content: `
      <form id="item-details-form" class="item-details-form form-stack" novalidate autocomplete="off">
        <div class="form-group">
          <label class="form-label" for="item-details-name">${t('common.nameLabel')}${REQUIRED_MARK}</label>
          <input class="form-input" type="text" id="item-details-name" required
                 value="${esc(item.name)}">
        </div>
        ${/* KATEGORIE NICHT HALB (R24, G3-Quer-P2-1): am Telefon stand
            * „Obst & Gemue..." abgeschnitten in der halben Zeile. `--wide`
            * stapelt das Paar, sobald zwei Spalten unter 11rem fielen. */ ''}
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="item-details-qty">${t('shopping.itemQtyLabel')}</label>
            <input class="form-input" type="text" id="item-details-qty"
                   placeholder="${t('shopping.itemQtyPlaceholder')}" value="${esc(item.quantity || '')}">
          </div>
          <div class="form-group">
            <label class="form-label" for="item-details-cat">${t('shopping.categoryLabel')}</label>
            <select class="form-input" id="item-details-cat">
              ${state.categories.map((c) => `<option value="${esc(c.name)}" ${c.name === item.category ? 'selected' : ''}>${esc(categoryLabel(c.name))}</option>`).join('')}
            </select>
          </div>
        </div>
        ${listRow}
        ${/* PREIS, LADEN, LINK, NOTIZ HINTER „WEITERE ANGABEN" (R24, Critique
            * G3-Quer-P2-1): der Artikel-Dialog zeigte als einziger der Kueche
            * alles offen; Vorrat, Mahlzeit und Rezept falten ihre Nebenfelder.
            * Offen, sobald eines davon einen Wert traegt. */ ''}
        ${advancedSection(itemMoreDetailsHtml(item, linkPreview), {
          open: item.price_cents != null || item.store_id != null || !!item.url || !!item.notes,
          hint: t('shopping.moreDetailsHint'),
        })}
        ${/* LOESCHEN OHNE WISCHGESTE (A4 P1-1, WCAG 2.5.1). Am Touchgeraet
            * blendet shopping.css den Papierkorb der Zeile aus; einziger Weg
            * war das Wischen, das VoiceOver abfaengt. Jetzt links im Fuss wie
            * bei Mahlzeit und Rezept, und derselbe Weg wie Wisch und Knopf
            * (`deleteItemUndoable`: sofort weg, fuenf Sekunden Rueckgaengig). */ ''}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--danger-outline" id="item-details-delete" data-delete-name="${esc(item.name)}"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${esc(t('common.delete'))}</button>
          <button type="button" class="btn btn--secondary" id="item-details-cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.save')}</button>
        </div>
      </form>`,
    // Der Dialog meldet sich ab, wenn er zugeht (siehe `reloadAfterGone`).
    onClose: () => { if (shopState._itemDialog?.id === item.id) shopState._itemDialog = null; },
    onSave: (panel) => {
      // `context`: das Nachladen nach "gibt es nicht mehr" schliesst genau
      // diesen Dialog, nicht einen, der inzwischen offen ist (#1997).
      shopState._itemDialog = { id: item.id, panel, context: captureModalContext() };
      const hint = panel.querySelector('#item-details-last-purchased');
      if (hint) {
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
          const details = panel.querySelector('.form-advanced');
          if (details) details.open = true;
          window.lucide?.createIcons({ el: hint });
        }).catch(() => {});
      }
      const form    = panel.querySelector('#item-details-form');
      const nameEl  = panel.querySelector('#item-details-name');
      const qtyEl   = panel.querySelector('#item-details-qty');
      const catEl   = panel.querySelector('#item-details-cat');
      const urlEl   = panel.querySelector('#item-details-url');
      const notesEl = panel.querySelector('#item-details-notes');
      const preview = panel.querySelector('#item-details-link');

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
        preview.replaceChildren();
        const html = linkPreview(urlEl.value);
        if (html) {
          preview.insertAdjacentHTML('beforeend', html);
          if (window.lucide) window.lucide.createIcons({ el: preview });
        }
      });

      form?.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        // Der Dialog kann vor einem Rechtewechsel aufgegangen sein.
        if (readOnly()) return;
        const name = nameEl.value.trim();
        if (!name) {
          reportFieldError(nameEl, t('common.nameRequired'));
          return;
        }
        const priceEl = panel.querySelector('#item-details-price');
        const storeEl = panel.querySelector('#item-details-store');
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
          const storeName = storeEl?.value.trim() ?? '';
          let storeId = null;
          if (storeName) {
            const bekannt = state.stores.find((st) => st.name.toLowerCase() === storeName.toLowerCase());
            if (bekannt) {
              storeId = bekannt.id;
            } else {
              const angelegt = await api.post('/shopping/stores', { name: storeName });
              state.stores.push(angelegt.data);
              storeId = angelegt.data.id;
            }
          }
          const payload: Record<string, unknown> = {
            name,
            quantity: qtyEl.value.trim() || null,
            category: catEl.value,
            notes: notesEl.value.trim() || null,
            url: urlEl.value.trim() || null,
            price_cents: priceCents,
            store_id: storeId,
          };
          // Die Zielliste reist nur mit, wenn sie eine andere ist (#1700):
          // ein gewöhnliches Speichern bleibt ein gewöhnliches Speichern.
          const targetListId = Number(panel.querySelector('#item-details-list')?.value) || fromListId;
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
          Object.assign(aktuell, data.data);
          renderShoppingSummary(container);
          // force: der Dirty-Guard vergleicht gegen den Snapshot vom Öffnen und
          // sähe die gerade gespeicherten Felder als ungespeicherte Änderungen.
          // Ohne das fragte Speichern „Änderungen verwerfen?" (Issue #625).
          closeModal({ force: true, context: modalContext });
          // Ein Kategoriewechsel verschiebt die Zeile in eine andere Gruppe - das
          // kann keine Zeilen-Auffrischung leisten, dafür muss die Liste neu
          // gruppiert werden. Sonst genügt der schonende Weg, der die
          // Swipe-Closures und die Scroll-Position erhält (Issue #276).
          if (categoryChanged) {
            updateItemsList(container);
          } else {
            updateItemRow(container, aktuell);
            refreshItemName(container, aktuell);
          }
        } catch (err) {
          reportError(err, container);
        }
      });
    },
  });
}
