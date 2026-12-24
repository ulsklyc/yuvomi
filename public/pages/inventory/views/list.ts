/**
 * The list: item rows and their groups, metrics, chips, empty states, the detail column offset,
 * gone items and undoable delete.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { metricGlanceHtml } from '/utils/metric-glance.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { emptyStateEl, searchEmptyOptions } from '/utils/empty-state.ts';
import { formatMoney } from '/utils/money.ts';
import { canSeeInventoryPrices } from '/permissions.ts';
import { countUpcomingDeadlines, deadlineChipSpec } from '/utils/inventory-warranty.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { redrawList, collapseRow } from '/utils/list-motion.ts';
import { whenHistorySettled } from '/utils/overlay-history.ts';
import { setNavBadge } from '/utils/nav-badges.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, inventoryState, inventoryHooks, pendingItemDeletes } from '../state.ts';
import { readOnly, itemCategoryLabel, categoryLabel, mayChangeItem, statusLabel } from '../common.ts';
import { loadItems } from '../data.ts';
import { isShownCategory, writeFilterAddress, scrollListToTop, categoryChips, categoryFromAddress, visibleGroups } from '../filters.ts';
import type { InventoryItem, ItemGroup } from '../types.ts';
import { dateText } from '/utils/date-format.ts';
import { repeat } from 'lit-html/directives/repeat.js';

/** Geteilte Gruppen-Grammatik (styles/list-row.css), identisch zu
 *  public/pages/shopping.js#renderItems. Nimmt bereits gruppierte Daten
 *  entgegen (groupItemsByCategory ODER groupItemsByLocation), rendert beide
 *  gleich - die Gruppierungsstrategie ist Sache des Aufrufers. */
function renderGroupedItems(groups: ItemGroup[]): Markup {
  return html`${repeat(groups, (g) => g.key, (g) => html`
    <div class="list-group" data-group-key=${g.key}>
      <div class="list-group__title">
        ${g.name}
        <span class="list-group__count">${g.items.length}</span>
      </div>
      <div class="row-carrier">
        ${repeat(g.items, (item) => item.id, renderItemRow)}
      </div>
    </div>`)}`;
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
function deadlineChip(item: InventoryItem): Markup {
  const spec = deadlineChipSpec(item);
  if (!spec) return nothing;
  const date = dateText(spec.endDateKey);
  let text: string;
  if (spec.kind === 'warranty') {
    text = spec.state === 'expired' ? t('inventory.warrantyChipExpired') : t('inventory.warrantyChipUntil', { date });
  } else if (spec.state === 'expired') {
    text = t('inventory.deadlineChipOverdue', { label: spec.label });
  } else {
    text = spec.days === 0
      ? t('inventory.deadlineChipToday', { label: spec.label })
      : t('inventory.deadlineChipInDays', { label: spec.label, count: spec.days });
  }
  return html`<span class="doc-badge doc-badge--${spec.tone}" title="${date}"><i data-lucide="calendar-clock" aria-hidden="true"></i>${text}</span>`;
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
export function renderItemRow(item: InventoryItem): Markup {
  const hasAttachments = (item.attachments?.length ?? 0) > 0;
  const hasBookings = (item.linked_entries?.length ?? 0) > 0;
  return html`
    <div class="list-row" data-id=${item.id} data-md-id=${item.id}>
      <button type="button" class="list-row__main list-row__main--interactive" data-action="open-detail" data-md-focus>
        <span class="inventory-row__headline">
          <span class="list-row__name">${item.name}</span>
          ${hasAttachments ? html`<i data-lucide="paperclip" class="icon-sm" aria-hidden="true"></i><span class="sr-only">${t('inventory.hasAttachmentsLabel')}</span>` : nothing}
          ${hasBookings ? html`<i data-lucide="receipt" class="icon-sm" aria-hidden="true"></i><span class="sr-only">${t('inventory.hasBookingsLabel')}</span>` : nothing}
          ${item.status !== 'active' ? html`<span class="inventory-status-badge inventory-status-badge--${item.status}">${statusLabel(item.status)}</span>` : nothing}
          ${deadlineChip(item)}
        </span>
        ${item.location_path ? html`<span class="list-row__meta">${item.location_path}</span>` : nothing}
      </button>
      ${canSeeInventoryPrices() ? html`<span class="inventory-row__value">${item.purchase_price != null ? formatMoney(item.purchase_price, item.currency) : ''}</span>` : nothing}
    </div>`;
}

/**
 * Der Klick auf einen Chip (`null` = „Alle"). Suche und Fristen-Filter
 * bleiben stehen: die drei Fragen kombinieren sich, statt einander zu
 * loeschen. Die Auswahl rechts folgt der Liste (renderList -> refresh): steht
 * ihre Zeile noch da, bleibt sie, sonst waehlt der Baustein die erste.
 */
export function selectCategory(key: string | null) {
  const next = isShownCategory(key) ? key : null;
  if (next === state.activeCategory) return;
  state.activeCategory = next;
  // ERST die Adresse, dann die Liste: der Neuaufbau schreibt die Auswahl
  // (`?open=`) ueber `mdAddress.href` NEBEN die Kategorie, die dann gilt.
  writeFilterAddress({ category: next, open: inventoryState._md?.selectedId?.() ?? null });
  renderList();
  scrollListToTop();
}
function categoryChip({ key, name, count }: { key: string; name: string; count: number }, active: boolean): Markup {
  return html`
    <button type="button" class="filter-chip filter-chip--sm${active ? ' filter-chip--active' : ''}"
            data-category="${key}" aria-pressed="${active}">
      ${name}<span class="filter-chip__count">${count}</span>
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
  const host = inventoryState._container?.querySelector<HTMLElement>('#inventory-filters');
  if (!host) return;
  const chips = categoryChips();
  host.removeAttribute('data-pending');
  host.hidden = chips.length === 0;
  if (!chips.length) {
    host.replaceChildren();
    return;
  }
  draw(host, html`
    <button type="button" class="filter-chip filter-chip--sm${state.activeCategory == null ? ' filter-chip--active' : ''}"
            data-category="" aria-pressed="${state.activeCategory == null}">
      ${t('common.all')}<span class="filter-chip__count">${state.items.length}</span>
    </button>
    ${chips.map((chip) => categoryChip(chip, chip.key === state.activeCategory))}`);
}

/**
 * Kennzahlen fuer die drei Karten oben auf der Liste - immer aus der
 * UNGEFILTERTEN Menge berechnet (wie budget/stats.ts: eine Kennzahlzeile
 * bezieht sich auf den ganzen Bestand, nicht auf einen aktiven Filter).
 */
function computeMetrics(items: InventoryItem[]) {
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
    (count: number) => (count > 0 ? t('inventory.navLabelAttention', { count }) : t('nav.inventory')),
    'warning');
}

/* DIE KENNZAHL IST EINE KURZZEILE IN JEDER BREITE (R24, E2; Critique
 * G4-Inventar-P3-1). Am Desktop standen zwei plus eine Kachel (150px vor der
 * ersten Zeile), und "Braucht Aufmerksamkeit 1" war eine Kachel, kein Weg zu
 * dem einen Gegenstand. Jetzt die Zeile oben (Gegenstaende, Wert) und
 * darunter - nur wenn es Fristen gibt oder der Filter steht - ein Filterchip
 * "Braucht Aufmerksamkeit 1", derselbe Baustein wie "Laeuft bald ab" in den
 * Dokumenten: ein Tipp zeigt genau diese Gegenstaende. */
function renderMetrics(): Markup {
  const { count, totalValue, needsAttention } = computeMetrics(state.items);
  const attention = needsAttention > 0 || state.filterAttention
    ? html`<div class="page-chip-row inventory-attention" role="group" aria-label="${t('inventory.metricAttentionLabel')}">
        <button type="button" class="filter-chip filter-chip--sm${state.filterAttention ? ' filter-chip--active' : ''}"
                data-action="toggle-attention-filter" aria-pressed="${state.filterAttention}">
          <i data-lucide="calendar-clock" class="icon-md" aria-hidden="true"></i>${t('inventory.metricAttentionLabel')}<span class="filter-chip__count">${needsAttention}</span>
        </button>
      </div>`
    : nothing;
  return html`
    ${foreign(metricGlanceHtml({
    label: t('inventory.metricItemsLabel'),
    value: String(count),
    everywhere: true,
    // Ohne Preisrecht (R23) gibt es keinen Wert - die Antwort traegt keine Preise.
    flows: canSeeInventoryPrices() ? [{ label: t('inventory.metricValueLabel'), amount: formatMoney(totalValue, inventoryState._householdCurrency) }] : [],
  }))}
    ${attention}`;
}
/**
 * Suchfeld-Text passend zum Geltungsbereich - sonst signalisiert nichts,
 * dass die Suche unter einem gewaehlten Kategorie-Chip nur INNERHALB dieser
 * Kategorie greift, obwohl sie sich global anfuehlt. Placeholder UND sr-only-Label, nicht nur
 * der sichtbare Platzhaltertext - sonst haert eine Screenreader-Nutzerin den
 * globalen Anspruch weiter.
 */
function updateSearchScope(text: string) {
  if (!inventoryState._search?.input) return;
  inventoryState._search.input.placeholder = text;
  const label = inventoryState._search.input.closest('.page-search')?.querySelector('.page-search__label');
  if (label) label.textContent = text;
}

function wireItemRows(list: HTMLElement) {
  list.querySelectorAll<HTMLElement>('[data-action="open-detail"]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = Number(button.closest<HTMLElement>('.list-row')?.dataset.id);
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
 * gleitet (utils/list-motion.ts). Die Bewegung haengt an zwei Dingen: dem
 * Traeger `#inventory-list` (er bleibt ueber jedes Zeichnen stehen) und
 * `data-id` an der Zeile des Gegenstands (renderItemRow). Chip, Suche und
 * Fristen-Filter zeichnen ohne Bewegung neu - dort wechselt die Frage, nicht
 * die Liste.
 *
 * `repaint` nach einer Datenaenderung (Speichern, Loeschen, Frist erledigt):
 * die Detailspalte zeichnet den ausgewaehlten Gegenstand neu. Ohne (Suche,
 * Filter) bleibt sie stehen - jeder Tastendruck in der Suche holte sonst den
 * Verlauf neu. */
export function renderList({ repaint = false, motion = false }: { repaint?: boolean; motion?: boolean } = {}) {
  const host = motion ? inventoryState._container?.querySelector<HTMLElement>('#inventory-list') : null;
  if (host) redrawList(host, renderListBody, { selector: INVENTORY_ITEM_ROW, keyAttr: 'data-id' });
  else renderListBody();
  // Wie in Mail: verschwindet die ausgewaehlte Zeile aus der Liste (anderer
  // Ordner, Suche, geloescht), faellt die Spalte auf den Leerzustand zurueck.
  inventoryState._md?.refresh({ repaint });
  // Die Chip-Zeile kommt und geht mit dem Bestand - die Spalte darunter misst neu.
  const page = inventoryState._container?.querySelector<HTMLElement>('.inventory-page');
  syncDetailTop(page, page?.querySelector<HTMLElement>('.split-view__detail'));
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
export function syncDetailTop(page: HTMLElement | null | undefined, detail: HTMLElement | null | undefined) {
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
  const list = inventoryState._container?.querySelector<HTMLElement>('#inventory-list');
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
      ?? { key: state.activeCategory, name: itemCategoryLabel(state.items.find((i) => i.category === state.activeCategory)!) };
  updateSearchScope(category
    ? t('inventory.searchInCategoryPlaceholder', { category: categoryLabel(category) })
    : t('inventory.searchPlaceholder'));

  draw(list, renderMetrics());
  list.querySelector('[data-action="toggle-attention-filter"]')?.addEventListener('click', () => {
    state.filterAttention = !state.filterAttention;
    renderList();
  });

  const groups = visibleGroups();
  if (!groups.length) {
    list.appendChild(emptyStateEl((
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
          }
    ) as Parameters<typeof emptyStateEl>[0]));
    if (window.lucide) window.lucide.createIcons({ el: list });
    return;
  }

  draw(list, renderGroupedItems(groups), 'beforeend');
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
export async function applyGone(err: { data?: { reason?: string } } | null | undefined, itemId: number, owner: HTMLElement | null) {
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
export async function removeItem(item: InventoryItem) {
  if (!mayChangeItem(item)) return;
  const id = item.id;
  pendingItemDeletes.add(id);
  state.items = state.items.filter((entry) => entry.id !== id);
  // Die Zeile klappt aus, die Nachbarn ruecken nach - erst dann steht die
  // Liste ohne sie neu (ohne Bewegung loest collapseRow sofort auf).
  await collapseRow(inventoryState._container?.querySelector<HTMLElement>(`#inventory-list .list-row[data-id="${id}"]`) ?? null);
  await whenHistorySettled();
  renderList({ repaint: true, motion: true });
  updateAttentionBadge();
  scheduleUndoableDelete({
    commit: async ({ keepalive }: { keepalive?: boolean } = {}) => {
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
    restore: async (err?: unknown) => {
      pendingItemDeletes.delete(id);
      if (err) showToast(errorSentence(err), 'danger');
      try { await loadItems(); } catch { /* der Stand von eben bleibt */ }
      if (!inventoryState._container?.isConnected) return;
      renderList({ repaint: true, motion: true });
      updateAttentionBadge();
    },
    message: t('common.deletedNamed', { name: item.name }),
  });
}
