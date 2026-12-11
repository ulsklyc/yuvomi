/**
 * The list: metrics, chips, rows, empty states, the detail column offset, gone items and undoable delete.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { metricGlanceHtml } from '/utils/metric-glance.js';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.js';
import { emptyStateEl, searchEmptyOptions } from '/utils/empty-state.js';
import { formatMoney } from '/utils/money.js';
import { canSeeInventoryPrices } from '/permissions.js';
import { countUpcomingDeadlines } from '/utils/inventory-warranty.js';
import { scheduleUndoableDelete } from '/utils/ux.js';
import { redrawList, collapseRow } from '/utils/list-motion.js';
import { whenHistorySettled } from '/utils/overlay-history.js';
import { setNavBadge } from '/utils/nav-badges.js';
import { state, inventoryState, inventoryHooks, pendingItemDeletes } from '../state.ts';
import { readOnly, itemCategoryLabel, categoryLabel, mayChangeItem } from '../common.ts';
import { loadItems } from '../data.ts';
import { isShownCategory, writeFilterAddress, scrollListToTop, categoryChips, categoryFromAddress, visibleGroups } from '../filters.ts';
import { renderGroupedItems } from './item-row.ts';

/**
 * Der Klick auf einen Chip (`null` = „Alle"). Suche und Fristen-Filter
 * bleiben stehen: die drei Fragen kombinieren sich, statt einander zu
 * loeschen. Die Auswahl rechts folgt der Liste (renderList -> refresh): steht
 * ihre Zeile noch da, bleibt sie, sonst waehlt der Baustein die erste.
 */
export function selectCategory(key) {
  const next = isShownCategory(key) ? key : null;
  if (next === state.activeCategory) return;
  state.activeCategory = next;
  // ERST die Adresse, dann die Liste: der Neuaufbau schreibt die Auswahl
  // (`?open=`) ueber `mdAddress.href` NEBEN die Kategorie, die dann gilt.
  writeFilterAddress({ category: next, open: inventoryState._md?.selectedId?.() ?? null });
  renderList();
  scrollListToTop();
}
function categoryChipHtml({ key, name, count }, active) {
  return `
    <button type="button" class="filter-chip filter-chip--sm${active ? ' filter-chip--active' : ''}"
            data-category="${esc(key)}" aria-pressed="${active}">
      ${esc(name)}<span class="filter-chip__count">${count}</span>
    </button>`;
}

/**
 * Fuellt die Chip-Zeile neu - eigene Funktion statt Teil von renderListBody(),
 * weil die Zeile ausserhalb von #inventory-list liegt (gleiches Muster wie
 * public/pages/documents.js#renderCategoryChips): sie behaelt so ihren
 * Scrollstand, wenn die Liste darunter neu steht. Die Zaehler nennen den
 * BESTAND der Kategorie, nicht die Treffer der Suche - ein Chip ist ein Ort,
 * keine Trefferzahl.
 */
function updateFilterChips() {
  const host = inventoryState._container?.querySelector('#inventory-filters');
  if (!host) return;
  const chips = categoryChips();
  host.removeAttribute('data-pending');
  host.hidden = chips.length === 0;
  host.replaceChildren();
  if (!chips.length) return;
  host.insertAdjacentHTML('beforeend', `
    <button type="button" class="filter-chip filter-chip--sm${state.activeCategory == null ? ' filter-chip--active' : ''}"
            data-category="" aria-pressed="${state.activeCategory == null}">
      ${esc(t('common.all'))}<span class="filter-chip__count">${state.items.length}</span>
    </button>
    ${chips.map((chip) => categoryChipHtml(chip, chip.key === state.activeCategory)).join('')}`);
}

/**
 * Kennzahlen fuer die drei Karten oben auf der Liste - immer aus der
 * UNGEFILTERTEN Menge berechnet (wie budget-stats.js: eine Kennzahlzeile
 * bezieht sich auf den ganzen Bestand, nicht auf einen aktiven Filter).
 */
function computeMetrics(items) {
  // Summe der Kaufpreise, nicht eines Zeitwerts - siehe Diskussion #696:
  // eine manuell gepflegte Wertschaetzung veraltet unbemerkt, der Kaufpreis
  // ist und bleibt ein Fakt. Nur Items in der Haushaltswaehrung fliessen ein
  // - eine Fremdwaehrung ohne Umrechnung mitzusummieren waere schlicht
  // falsch, nicht nur ungenau. Seltener Randfall (die meisten Haushalte
  // fuehren Inventar in einer Waehrung), deshalb ausgeschlossen statt
  // umgerechnet.
  const totalValue = items.reduce((sum, item) => (
    item.purchase_price != null && item.currency === inventoryState._householdCurrency
      ? sum + item.purchase_price
      : sum
  ), 0);
  return {
    count: items.length,
    totalValue,
    needsAttention: countUpcomingDeadlines(items),
  };
}

/**
 * Zaehler-Badge am Inventar-Nav-Icon - gleiches Muster wie
 * public/pages/tasks.js#updateOverdueBadge. Rein clientseitig aus der schon
 * geladenen Item-Liste berechnet, keine eigene Abfrage.
 */
export function updateAttentionBadge() {
  // Ablaufende Frist = Warnung, nicht Alarm (Valenz siehe nav-badges.js).
  setNavBadge('/inventory', countUpcomingDeadlines(state.items),
    (count) => (count > 0 ? t('inventory.navLabelAttention', { count }) : t('nav.inventory')),
    'warning');
}

/* DIE KENNZAHL IST EINE KURZZEILE IN JEDER BREITE (R24, E2; Critique
 * G4-Inventar-P3-1). Am Desktop standen zwei plus eine Kachel (150px vor der
 * ersten Zeile), und "Braucht Aufmerksamkeit 1" war eine Kachel, kein Weg zu
 * dem einen Gegenstand. Jetzt die Zeile oben (Gegenstaende, Wert) und
 * darunter - nur wenn es Fristen gibt oder der Filter steht - ein Filterchip
 * "Braucht Aufmerksamkeit 1", derselbe Baustein wie "Laeuft bald ab" in den
 * Dokumenten: ein Tipp zeigt genau diese Gegenstaende. */
function renderMetrics() {
  const { count, totalValue, needsAttention } = computeMetrics(state.items);
  const attention = needsAttention > 0 || state.filterAttention
    ? `<div class="page-chip-row inventory-attention" role="group" aria-label="${esc(t('inventory.metricAttentionLabel'))}">
        <button type="button" class="filter-chip filter-chip--sm${state.filterAttention ? ' filter-chip--active' : ''}"
                data-action="toggle-attention-filter" aria-pressed="${state.filterAttention}">
          <i data-lucide="calendar-clock" class="icon-md" aria-hidden="true"></i>${esc(t('inventory.metricAttentionLabel'))}<span class="filter-chip__count">${needsAttention}</span>
        </button>
      </div>`
    : '';
  return `
    ${metricGlanceHtml({
    label: t('inventory.metricItemsLabel'),
    value: String(count),
    everywhere: true,
    flows: [
      // Ohne Preisrecht (R23) gibt es keinen Wert - die Antwort traegt keine Preise.
      canSeeInventoryPrices() ? { label: t('inventory.metricValueLabel'), amount: formatMoney(totalValue, inventoryState._householdCurrency) } : null,
    ],
  })}
    ${attention}`;
}
/**
 * Suchfeld-Text passend zum Geltungsbereich - sonst signalisiert nichts,
 * dass die Suche unter einem gewaehlten Kategorie-Chip nur INNERHALB dieser
 * Kategorie greift, obwohl sie sich global anfuehlt. Placeholder UND sr-only-Label, nicht nur
 * der sichtbare Platzhaltertext - sonst haert eine Screenreader-Nutzerin den
 * globalen Anspruch weiter.
 */
function updateSearchScope(text) {
  if (!inventoryState._search?.input) return;
  inventoryState._search.input.placeholder = text;
  const label = inventoryState._search.input.closest('.page-search')?.querySelector('.page-search__label');
  if (label) label.textContent = text;
}

function wireItemRows(list) {
  list.querySelectorAll('[data-action="open-detail"]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = Number(button.closest('.list-row')?.dataset.id);
      const item = state.items.find((i) => i.id === id);
      if (!item) return;
      // Ab der Schwelle waehlt der Klick aus (Detailspalte), darunter oeffnet
      // er das Sheet wie bisher - das entscheidet der Baustein, nicht wir.
      if (inventoryState._md) inventoryState._md.open(String(item.id), button);
      else inventoryHooks.openItemDetail(item);
    });
  });
}

/** Verdrahtet Klicks auf Gegenstands-Zeilen. */
const INVENTORY_ITEM_ROW = '.list-row[data-id]';

/* `motion: true` setzt, wer einen GEGENSTAND angelegt, gespeichert oder
 * geloescht hat: seine Zeile zieht auf, und was dadurch die Stelle wechselt,
 * gleitet (utils/list-motion.js). Die Bewegung haengt an zwei Dingen: dem
 * Traeger `#inventory-list` (er bleibt ueber jedes Zeichnen stehen) und
 * `data-id` an der Zeile des Gegenstands (renderItemRow). Chip, Suche und
 * Fristen-Filter zeichnen ohne Bewegung neu - dort wechselt die Frage, nicht
 * die Liste.
 *
 * `repaint` nach einer Datenaenderung (Speichern, Loeschen, Frist erledigt):
 * die Detailspalte zeichnet den ausgewaehlten Gegenstand neu. Ohne (Suche,
 * Filter) bleibt sie stehen - jeder Tastendruck in der Suche holte sonst den
 * Verlauf neu. */
export function renderList({ repaint = false, motion = false } = {}) {
  const host = motion ? inventoryState._container?.querySelector('#inventory-list') : null;
  if (host) redrawList(host, renderListBody, { selector: INVENTORY_ITEM_ROW, keyAttr: 'data-id' });
  else renderListBody();
  // Wie in Mail: verschwindet die ausgewaehlte Zeile aus der Liste (anderer
  // Ordner, Suche, geloescht), faellt die Spalte auf den Leerzustand zurueck.
  inventoryState._md?.refresh({ repaint });
  // Die Chip-Zeile kommt und geht mit dem Bestand - die Spalte darunter misst neu.
  const page = inventoryState._container?.querySelector('.inventory-page');
  syncDetailTop(page, page?.querySelector('.split-view__detail'));
}

/**
 * DIE DETAILSPALTE MISST, WO SIE STEHT (Runde 5, 2026-09-26).
 *
 * Ihre Hoehe rechnete nur den Kopf (`--inventory-head-block`). In Ruhe steht
 * unter dem Kopf aber noch die Filterzeile der Kategorie-Ebene, und die Spalte
 * ragte um deren Hoehe unter den Falz - gemessen bei 1440x900: Oberkante 133,
 * Hoehe 803, Unterkante 936. Beim Kleben ist die Filterzeile weggescrollt und
 * die alte Rechnung stimmt; dazwischen liegt jeder Zwischenstand. Statt die
 * Zustaende zu raten, setzt die Seite die gemessene Oberkante der Spalte als
 * `--inventory-detail-top`, und inventory.css rechnet die Hoehe von dort bis
 * zur Luft ueber dem Fensterrand. Eine ausgeblendete Spalte (unter der
 * Schwelle) misst nichts und laesst den Wert stehen.
 *
 * @param {HTMLElement|null|undefined} page    `.inventory-page`
 * @param {HTMLElement|null|undefined} detail  `.split-view__detail`
 */
export function syncDetailTop(page, detail) {
  if (!page || !detail || !detail.getClientRects().length) return;
  page.style.setProperty('--inventory-detail-top', `${Math.round(detail.getBoundingClientRect().top)}px`);
}

/**
 * Der Leerzustand der Seite. Bei `read` nur die Auskunft: die Beschreibung
 * („Trage ein, was du besitzt ...") laedt zu der Handlung ein, die der Knopf
 * darunter meint, und faellt mit ihm weg (Regel 9).
 */
export function emptyInventoryState() {
  if (readOnly()) return { title: t('inventory.emptyTitle') };
  return {
    title: t('inventory.emptyTitle'),
    description: t('inventory.emptyDescription'),
    action: { label: t('inventory.addItem'), icon: 'plus', onClick: () => inventoryHooks.openItemModal('create') },
  };
}
function resetFilters() {
  state.query = '';
  state.filterAttention = false;
  inventoryState._search?.clear();
  renderList();
}

/**
 * Die EINE Liste: Kennzahlen, dann alle Gegenstaende nach Kategorie gruppiert.
 * Unter einem gewaehlten Chip steht nur dessen Kategorie - dann nach ORT
 * gruppiert, weil der Kategoriename als Gruppentitel nur den Chip
 * wiederholte. Suche und Fristen-Filter greifen in dem, was der Chip zeigt.
 */
export function renderListBody() {
  const list = inventoryState._container?.querySelector('#inventory-list');
  if (!list) return;

  // Die gewaehlte Kategorie kann verschwunden sein (ihr letzter Gegenstand
  // geloescht oder umgehaengt, die Kategorie selbst geloescht - der Server
  // haengt ihre Gegenstaende auf 'other' um): dann gilt wieder „Alle".
  if (state.activeCategory != null && !isShownCategory(state.activeCategory)) {
    state.activeCategory = null;
    writeFilterAddress({ category: null, open: inventoryState._md?.selectedId?.() ?? null });
  }
  updateFilterChips();

  if (!state.items.length) {
    if (categoryFromAddress()) writeFilterAddress({ category: null });
    updateSearchScope(t('inventory.searchPlaceholder'));
    list.replaceChildren(emptyStateEl(emptyInventoryState()));
    return;
  }

  const category = state.activeCategory == null
    ? null
    : state.categories.find((c) => c.key === state.activeCategory)
      ?? { key: state.activeCategory, name: itemCategoryLabel(state.items.find((i) => i.category === state.activeCategory)) };
  updateSearchScope(category
    ? t('inventory.searchInCategoryPlaceholder', { category: categoryLabel(category) })
    : t('inventory.searchPlaceholder'));

  list.replaceChildren();
  list.insertAdjacentHTML('beforeend', renderMetrics());
  list.querySelector('[data-action="toggle-attention-filter"]')?.addEventListener('click', () => {
    state.filterAttention = !state.filterAttention;
    renderList();
  });

  const groups = visibleGroups();
  if (!groups.length) {
    list.appendChild(emptyStateEl(
      state.query
        // Der EINE Leerzustand einer leeren Suche (R19): Begriff und Filter als Chips.
        ? searchEmptyOptions({
          query: state.query,
          filters: state.filterAttention ? [t('inventory.metricAttentionLabel')] : [],
          onReset: resetFilters,
        })
        : {
            variant: 'no-results',
            title: t('inventory.attentionEmptyTitle'),
            description: t('inventory.attentionEmptyDescription'),
            action: { label: t('inventory.clearAttentionFilter'), onClick: resetFilters },
          },
    ));
    if (window.lucide) window.lucide.createIcons({ el: list });
    return;
  }

  list.insertAdjacentHTML('beforeend', renderGroupedItems(groups));
  wireItemRows(list);
  if (window.lucide) window.lucide.createIcons({ el: list });
}
/**
 * "GIBT ES NICHT MEHR" (#1909): ein anderes Haushaltsmitglied war schneller.
 * Der Gegenstand selbst ist weg -> er faellt aus dem Stand, ohne die Liste neu
 * zu holen. Eine Frist fehlt -> der Gegenstand hat sich geaendert, er kommt
 * frisch. Gezeichnet wird nur, solange die Seite, von der die Anfrage kam,
 * noch die gezeigte ist (`owner`, vor der Anfrage genommen).
 */
export async function applyGone(err, itemId, owner) {
  if (err?.data?.reason === 'inventory_item_not_found') {
    state.items = state.items.filter((i) => i.id !== itemId);
  } else if (err?.data?.reason === 'inventory_tracked_date_not_found') {
    try {
      await loadItems();
    } catch {
      return;
    }
  } else {
    return;
  }
  if (!owner || inventoryState._container !== owner) return;
  renderList({ repaint: true });
  updateAttentionBadge();
}


// LOESCHEN MIT RUECKGAENGIG STATT RUECKFRAGE (Critique R23, D6). Ein Gegenstand
// ist kein Behaelter: was an ihm haengt (Fristen, Wartungsbuch, Verknuepfungen),
// geht mit ihm, und bis die Frist des Toasts endet, ist am Server nichts davon
// geschehen (`scheduleUndoableDelete`).
export async function removeItem(item) {
  if (!mayChangeItem(item)) return;
  const id = item.id;
  pendingItemDeletes.add(id);
  state.items = state.items.filter((entry) => entry.id !== id);
  // Die Zeile klappt aus, die Nachbarn ruecken nach - erst dann steht die
  // Liste ohne sie neu (ohne Bewegung loest collapseRow sofort auf).
  await collapseRow(inventoryState._container?.querySelector(`#inventory-list .list-row[data-id="${id}"]`) ?? null);
  await whenHistorySettled();
  renderList({ repaint: true, motion: true });
  updateAttentionBadge();
  scheduleUndoableDelete({
    commit: async ({ keepalive } = {}) => {
      try {
        await api.delete(`/inventory/items/${id}`, { keepalive });
      } catch (err) {
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): ein anderes Haushaltsmitglied
        // war schneller. Gegenstaende haben keine Sichtbarkeit - die 404 heisst
        // nur "gibt es nicht mehr". Alles andere bleibt ein Fehler.
        if (!isAlreadyDeleted(err, 'inventory_item_not_found')) throw err;
      }
      pendingItemDeletes.delete(id);
    },
    restore: async (err) => {
      pendingItemDeletes.delete(id);
      if (err) window.yuvomi?.showToast(errorSentence(err), 'danger');
      try { await loadItems(); } catch { /* der Stand von eben bleibt */ }
      if (!inventoryState._container?.isConnected) return;
      renderList({ repaint: true, motion: true });
      updateAttentionBadge();
    },
    message: t('common.deletedNamed', { name: item.name }),
  });
}
