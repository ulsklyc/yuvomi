/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { budgetChartCategory } from '/shared/budget-chart-category.ts';
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { redrawList, collapseRow } from '/utils/list-motion.ts';
import { todayKey } from '/shared/date.ts';
import { dayHeading } from '/utils/day-label.ts';
import { sortLedger } from '/utils/ledger-order.ts';
import { emptyStateHTML, searchEmptyHTML } from '/utils/empty-state.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { compareMembers, memberRanks, memberRankOf } from '/utils/member-order.ts';
import { state, budgetMod, budgetHooks } from '../state.ts';
import { searchingLedger } from '../tabs.ts';
import { readOnly } from '../read-only.ts';
import { categoryLabel, subcategoryLabel } from '../categories.ts';
import { accountName, sumText } from '../accounts.ts';
import { formatAmount, isForecastMonth } from '../format.ts';
import { responsibleFilterLabel } from '../responsible.ts';
import { loadLedgerSearch } from '../data.ts';
import { ledgerSort } from './ledger-tools.ts';
import { entryRows } from './entry-rows.ts';
import type { BudgetEntry, BudgetMember } from '../types.ts';

type ResponsiblePerson = { id: number; display_name?: string; [key: string]: any };

export async function runLedgerSearch(value: string | null | undefined): Promise<void> {
  const query = String(value ?? '').trim().slice(0, 100);
  state.ledgerQuery = query;
  if (!query) {
    budgetMod._ledgerSeq += 1;
    state.ledgerResults = null;
    state.ledgerError = null;
    paintLedger();
    return;
  }
  if (await loadLedgerSearch(query)) paintLedger();
}

/**
 * Hits come from every month, so the month's figures and its stepper step aside
 * while they stand (#1505). Nothing is rebuilt, the search field stays.
 */
function syncSearchScope(panel: HTMLElement): void {
  const searching = searchingLedger();
  panel.querySelectorAll<HTMLElement>('.budget-overview__aside, .budget-subcategory-breakdown').forEach((el) => { el.hidden = searching; });
  budgetHooks.syncPeriod!();
}

/**
 * Nur die Liste, die Statuszeile und der Monatsbezug neu - Kopf und Suchfeld bleiben stehen.
 * In one column the figures stand above the field; the panel scrolls with them, as far as it
 * can. Last, because the length of the new list decides how far that is.
 */
function paintLedger(): void {
  const panel = budgetMod._container?.querySelector<HTMLElement>('.budget-tab-panel--budget');
  const field = panel?.querySelector('#budget-ledger-search');
  const top = field?.getBoundingClientRect().top ?? 0;
  if (panel) syncSearchScope(panel);
  const list = budgetMod._container?.querySelector('#budget-list');
  if (list) draw(list, renderEntries());
  const status = budgetMod._container?.querySelector('#budget-ledger-status');
  if (status) status.textContent = ledgerStatusText();
  const moved = (field?.getBoundingClientRect().top ?? 0) - top;
  if (panel && moved) panel.scrollTop += moved;
}

export function ledgerStatusText() {
  if (state.ledgerQuery && state.ledgerResults && !state.ledgerError) {
    const count = state.ledgerResults.length;
    if (!count) return '';
    return state.ledgerTruncated
      ? t('budget.ledgerSearchTruncated', { limit: count })
      : t('budget.ledgerSearchCount', { count });
  }

  const hasFilter = state.accountFilterId != null
    || state.categoryFilter != null
    || state.subcategoryFilter != null
    || state.responsibleFilterId != null;
  if (!hasFilter) return '';

  const entries = visibleEntries();
  const sum = sumText(entries.filter((entry) => !entry.is_pending), 'balance');
  return t('budget.ledgerFilterSummary', { count: entries.length, sum });
}

const BUDGET_ENTRY = '#budget-list .budget-entry[data-id]';

/* DIE BUCHUNGSLISTE BEWEGT SICH WIE JEDE LISTE (R17, Bewegung): wer eine
 * Buchung angelegt, geloescht oder per "Rueckgaengig" zurueckgeholt hat,
 * zeichnet hierueber neu - die neue Zeile zieht auf, was die Stelle wechselt,
 * gleitet (utils/list-motion.ts). Traeger ist `#budget-body`: `#budget-list`
 * baut jeder renderBody() neu, wiedererkannt wird die Zeile an `data-id`.
 * Filter, Suche, Reiter und Monat zeichnen weiter ueber renderBody() bzw.
 * swapContent/swapPeriod - dort wechselt die Frage, nicht die Liste. */
export function redrawEntries(): void {
  const body = budgetMod._container?.querySelector('#budget-body');
  if (!body) return;
  redrawList(body, budgetHooks.renderBody!, { selector: BUDGET_ENTRY, keyAttr: 'data-id' });
}

/**
 * Die Zeile einer Buchung klappt aus, bevor die Liste ohne sie neu steht; mit
 * der letzten ihres Tages oder ihrer Person geht deren Kopf mit.
 */
export function collapseEntryThenRedraw(id: number | string): void {
  const owner = budgetMod._container;
  const row = owner?.querySelector(`#budget-list .budget-entry[data-id="${id}"]`) ?? null;
  const group = row?.closest('.budget-day-group, .budget-responsible-group');
  collapseRow(row, { group, selector: '.budget-entry' }).then(() => { if (budgetMod._container === owner) redrawEntries(); });
}

// Der leere Schluessel ist die Zeile "Ohne Unterkategorie" und hat kein eigenes Label.
export function categoryFilterLabel() {
  if (state.subcategoryFilter == null) return categoryLabel(state.categoryFilter);
  const key = state.subcategoryFilter.key;
  const sub = key ? subcategoryLabel(key) : t('budget.withoutSubcategory');
  return `${categoryLabel(state.categoryFilter)} › ${sub}`;
}

/* DIE LISTE NACH ZUSTAENDIGEN (#1057).
 *
 * EINE BUCHUNG KANN IN ZWEI GRUPPEN STEHEN, und das ist kein Fehler: "die
 * Versicherung laeuft auf uns beide" ist der Fall, fuer den es das Feld gibt.
 * Die Gruppen sind deshalb ausdruecklich NICHT disjunkt, ihre Summen addieren
 * sich nicht zum Monat, und die Ueberschrift sagt "mitzustaendig" statt
 * "zustaendig". Eine Gesamtsumme ueber die Gruppen waere doppelt gezaehlt -
 * es gibt hier bewusst keine.
 *
 * "Niemand" ist eine eigene Gruppe und steht am Ende: eine Buchung, um die sich
 * niemand kuemmert, ist die interessanteste Zeile der Ansicht, aber nicht die
 * erste, die jemand sucht.
 */
function groupEntriesByResponsible(entries: BudgetEntry[], members: BudgetMember[] = state.members): Array<{ person: ResponsiblePerson | null; entries: BudgetEntry[] }> {
  const groups = new Map<number, { person: ResponsiblePerson; entries: BudgetEntry[] }>();
  const unassigned: BudgetEntry[] = [];
  for (const e of entries) {
    const people = e.responsible_users ?? [];
    if (!people.length) { unassigned.push(e); continue; }
    for (const person of people) {
      if (!groups.has(person.id)) groups.set(person.id, { person, entries: [] });
      groups.get(person.id)!.entries.push(e);
    }
  }
  // In der Haushaltsreihenfolge (#1644). Die Person an einer Buchung traegt
  // keine Position, die Mitgliederliste schon - der Rang kommt deshalb von
  // dort. Wer nicht (mehr) Mitglied ist, steht hinter den Mitgliedern, nach Name.
  const ranks = memberRanks(members);
  const ordered: Array<{ person: ResponsiblePerson | null; entries: BudgetEntry[] }> = [...groups.values()].sort((a, b) =>
    memberRankOf(ranks, a.person!.id) - memberRankOf(ranks, b.person!.id) || compareMembers(a.person!, b.person!));
  if (unassigned.length) ordered.push({ person: null, entries: unassigned });
  return ordered;
}

export function visibleEntries({ ignoreSubcategory = false }: { ignoreSubcategory?: boolean } = {}): BudgetEntry[] {
  return state.entries.filter((entry) => {
    const matchesResponsible = state.responsibleFilterId == null
      || (entry.responsible_users ?? []).some(
        (user) => user.id === state.responsibleFilterId
      );

    const matchesCategory = state.categoryFilter == null || budgetChartCategory(entry) === state.categoryFilter;

    const filter = state.subcategoryFilter;
    const matchesSubcategory = ignoreSubcategory
      || !filter
      || (entry.category === filter.category
        && !entry.details_hidden
        && (entry.subcategory ?? '') === filter.key);

    return matchesResponsible && matchesCategory && matchesSubcategory;
  });
}

export function renderEntries(): Markup {
  if (state.ledgerQuery && state.ledgerResults) {
    if (state.ledgerError) {
      return html`${foreign(emptyStateHTML({ icon: 'cloud-off', title: t('budget.ledgerSearchError') }))}`;
    }
    if (!state.ledgerResults.length) {
      // Der geteilte Leerzustand der Suche (Critique R23, Q4): Begriff als
      // Chip und "Suche zuruecksetzen", wie in jeder anderen Liste.
      return html`${foreign(searchEmptyHTML({ query: state.ledgerQuery, resetAttrs: { 'data-budget-reset-search': '' } }))}`;
    }
    // Treffer aus vielen Monaten: die Zeile nennt das volle Datum.
    return html`${entryRows(sortLedger(state.ledgerResults, ledgerSort()) as BudgetEntry[], { fullDate: true })}`;
  }
  if (!state.entries.length) {
    // BEI `budget: read` BLEIBT NUR DER TITEL. Beschreibung und Hinweis sind
    // Anleitungen zum Anlegen („ueber den + Button"), und der CTA klickt den
    // FAB per `.click()` - das erreicht auch ein Element mit `display: none`.
    // „Keine Eintraege diesen Monat" ist die Auskunft; der Rest fuehrte ins 403.
    //
    // EIN SATZ UND DER WEG (Critique 2026-09-25): Titel, Beschreibung („ueber
    // den + Button") und Hinweis sagten dreimal dasselbe, und der mittlere
    // verwies auf ein Bedienelement, das auf dem Desktop anders aussieht und
    // unter dem Satz ohnehin als Knopf steht.
    const ro = readOnly();
    return html`${foreign(emptyStateHTML({
      // Das Zeichen des Moduls, keine Waehrung: der Haushalt rechnet nicht immer in Dollar (#1689).
      icon: 'wallet',
      title: t('budget.emptyTitle'),
      action: ro ? null : { tone: 'secondary', label: t('budget.emptyAction'), icon: 'plus', attrs: { id: 'empty-cta-budget' } },
    }))}`;
  }

  const rows = sortLedger(visibleEntries(), ledgerSort()) as BudgetEntry[];
  if (!rows.length) {
    const activeFilters = [];
    if (state.categoryFilter != null) {
      activeFilters.push(categoryFilterLabel());
    }
    if (state.responsibleFilterId != null) {
      activeFilters.push(responsibleFilterLabel(state) || t('budget.responsibleLabel'));
    }
    if (state.accountFilterId != null) {
      activeFilters.push(accountName(state.accountFilterId) || t('budget.accountLabel'));
    }
    const filterLabel = activeFilters.join(', ');

    // Gefiltert und nichts uebrig: der Leerzustand muss den FILTER benennen,
    // nicht "noch keine Buchungen" behaupten - sonst sieht es aus, als waere
    // der Monat leer.
    return html`${foreign(emptyStateHTML({
      variant: 'no-results',
      icon: 'filter-x',
      title: t('budget.filterEmptyTitle', { filter: filterLabel }),
      action: {
        label: t('budget.clearFilters'),
        icon: 'x',
        attrs: { 'data-clear-budget-filters': '' },
      },
    }))}`;
  }

  if (state.groupByResponsible) {
    return html`${groupEntriesByResponsible(rows).map((group) => html`
      <div class="budget-responsible-group">
        <div class="budget-responsible-group__head">
          ${group.person
            ? html`${foreign(renderAvatarStack([group.person], { size: 20, maxVisible: 1 }))}<span>${group.person.display_name ?? ''}</span>`
            : html`<span>${t('budget.responsibleNobody')}</span>`}
          <span class="budget-responsible-group__count">${group.entries.length}</span>
        </div>
        ${entryRows(group.entries)}
      </div>`)}`;
  }

  return ledgerSections(rows);
}

/* DIE GEBUCHTEN ZEILEN NACH TAGEN (#1889).
 *
 * Gerechnet aus den Zeilen, die darunter stehen - ein Filter aendert also auch
 * die Summen. Eine Umbuchung steht in ihrem Tag, zaehlt aber weder als Einnahme
 * noch als Ausgabe, wie in den Karten des Monats (GET /budget/summary).
 * Geplantes und Erwartetes kommt hier nicht an (splitLedger). Die Zeilen
 * behalten innerhalb des Tags die gewaehlte Sortierung, die Tage laufen immer
 * vom neuesten zum aeltesten. */
function dayGroups(rows: BudgetEntry[], level: 3 | 4): Markup[] {
  const days = new Map<string, BudgetEntry[]>();
  for (const entry of rows) {
    if (!days.has(entry.date)) days.set(entry.date, []);
    days.get(entry.date)!.push(entry);
  }
  return [...days].sort(([a], [b]) => (a < b ? 1 : -1)).map(([day, entries]) => {
    const counted = entries.filter((entry) => !entry.transfer_entry_id);
    const income = counted.filter((entry) => entry.amount > 0);
    const expenses = counted.filter((entry) => !(entry.amount > 0));
    const { relative, full } = dayHeading(day);
    const title = relative || full;
    const sum = (key: string, items: BudgetEntry[]) => html`<div class="budget-day-group__sum"><dt>${t(key)}</dt><dd>${sumText(items, 'total')}</dd></div>`;
    return html`
      <div class="budget-day-group" data-day="${day}">
        <div class="budget-day-group__head">
          ${level === 3 ? html`<h3 class="budget-day-group__title">${title}</h3>` : html`<h4 class="budget-day-group__title">${title}</h4>`}
          <dl class="budget-day-group__sums">
            ${state.expensesOnly ? nothing : sum('budget.income', income)}
            ${sum('budget.expenses', expenses)}
          </dl>
        </div>
        ${entryRows(entries)}
      </div>`;
  });
}

/* Wie viele geplante Zeilen eingeklappt stehen. */
export const PLANNED_PREVIEW_ROWS = 3;

/**
 * Pure: teilt die Buchungen eines Monats in GEPLANT und GEBUCHT (Entscheidung
 * R17, E4).
 *
 * Geplant ist, was noch keine Tatsache ist: eine Zeile mit einem Datum nach
 * heute (isUpcomingEntry() - meist eine Serie, die der Server fuer den Monat
 * schon angelegt hat) und eine erwartete Buchung, die noch niemand verbucht
 * hat (`is_pending`, #637). Gebucht ist der Rest, in der Reihenfolge der Liste.
 *
 * GEPLANT STEHT AUFSTEIGEND, das Naechste zuerst: der Abschnitt zeigt
 * eingeklappt nur drei Zeilen, und das sollen die sein, die als Naechstes
 * kommen - nicht die vom Monatsende, mit denen die absteigende Liste begann.
 * Eine erwartete Buchung mit einem Datum von gestern steht damit ganz vorn:
 * sie wartet auf ihr Haekchen. Stabil sortiert; `today` als Parameter, damit
 * ein Test den Tag festnagelt.
 */
export function splitLedger(rows: BudgetEntry[], today = todayKey()): { planned: BudgetEntry[]; booked: BudgetEntry[] } {
  const planned: BudgetEntry[] = [];
  const booked: BudgetEntry[] = [];
  for (const entry of rows) {
    if (entry.is_pending || entry.date > today) planned.push(entry);
    else booked.push(entry);
  }
  planned.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { planned, booked };
}

export function plannedToggleLabel(expanded: boolean, count: number): string {
  return expanded ? t('budget.showFewerCategories') : t('budget.showAllPlanned', { count });
}

/**
 * Die Liste der Uebersicht als zwei Abschnitte: "Geplant · n" und "Gebucht".
 *
 * Bis R17 EINE absteigende Liste: im laufenden Monat standen die Zeilen mit
 * einem Datum nach heute oben - 11 von 23 in der Demo, die erste gebuchte
 * Buchung bei y=878 von 800 (1280x800) und y=990 von 844 (390). Das erste Bild
 * eines Haushaltsbuchs zeigte keine einzige Tatsache, und der Unterschied zur
 * Prognose war ein Ring statt eines Punkts.
 *
 * OHNE GEPLANTE ZEILE BLEIBT ES EINE LISTE OHNE ZWISCHENTITEL (vergangener
 * Monat, Kontoauszug ohne Ausstehendes): ein einzelner Abschnitt "Gebucht"
 * unter dem Titel der Liste saegte nur eine Zeile ab. Ein Prognose-Monat ist
 * ganz geplant - dort sagt es der Titel der Bilanz (isForecastMonth()), und
 * der Abschnitt klappte 20 von 23 Zeilen weg.
 *
 * Der Aufklapp-Zustand gilt fuer den Monat, in dem er gesetzt wurde
 * (`plannedExpandedMonth`), und wird nicht gespeichert.
 */
export function ledgerSections(rows: BudgetEntry[]): Markup {
  // „Geplant" und „Gebucht" sind UNTERTITEL von „Transaktionen" (R17): beide
  // standen als 20px-Abschnittstitel 17px unter einem 20px-Abschnittstitel -
  // zwei gleich grosse Ueberschriften uebereinander. `u-compact` ist die Stufe
  // darunter (typography.css, Kartentitel).
  if (isForecastMonth(state.month)) return html`${entryRows(rows)}`;
  // Auch nach Betrag bleiben Geplant und Gebucht getrennt (Re-Critique
  // 2026-10-17): sortLedger() hat die Zeilen schon geordnet, und splitLedger()
  // behaelt sie fuer "Gebucht"; "Geplant" ordnet es nach Datum und wird
  // deshalb nach Betrag noch einmal sortiert.
  const split = splitLedger(rows);
  const booked = split.booked;
  const planned = ledgerSort() === 'amount' ? sortLedger(split.planned, 'amount') as BudgetEntry[] : split.planned;
  if (!planned.length) return html`${state.groupByDay ? dayGroups(rows, 3) : entryRows(rows)}`;
  const expanded = state.plannedExpandedMonth === state.month;
  const more = planned.length - PLANNED_PREVIEW_ROWS;
  const toggle = more > 0 ? html`
        <button type="button" class="budget-planned-toggle" data-action="toggle-planned"
                aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="budget-planned-rows">
          <i data-lucide="chevron-down" class="icon-sm budget-planned-toggle__icon" aria-hidden="true"></i>
          <span class="budget-planned-toggle__label">${plannedToggleLabel(expanded, planned.length)}</span>
        </button>` : nothing;
  return html`
      <section class="budget-ledger-section budget-ledger-section--planned${expanded ? ' is-expanded' : ''}" aria-labelledby="budget-planned-title">
        <h3 class="u-section-title u-compact budget-ledger-section__title" id="budget-planned-title">${t('budget.plannedTitle')} <span class="budget-ledger-section__count">· ${planned.length}</span></h3>
        <div class="budget-ledger-section__rows" id="budget-planned-rows">
          ${entryRows(planned.slice(0, PLANNED_PREVIEW_ROWS))}
          ${entryRows(planned.slice(PLANNED_PREVIEW_ROWS), { rowClass: 'budget-entry--more' })}${toggle}
        </div>
      </section>
      ${booked.length ? html`
      <section class="budget-ledger-section budget-ledger-section--booked" aria-labelledby="budget-booked-title">
        <h3 class="u-section-title u-compact budget-ledger-section__title" id="budget-booked-title">${t('budget.bookedTitle')}</h3>
        <div class="budget-ledger-section__rows">
          ${state.groupByDay ? dayGroups(booked, 4) : entryRows(booked)}
        </div>
      </section>` : nothing}`;
}

/* Auf- und Zuklappen ohne Neuaufbau (wie toggleCategoryChart()): der Knopf
 * behaelt Fokus und Position, nur Klasse, aria-expanded und Beschriftung
 * ziehen nach. */
export function togglePlanned(button: Element): void {
  const section = button.closest('.budget-ledger-section--planned');
  if (!section) return;
  const expanded = !section.classList.contains('is-expanded');
  state.plannedExpandedMonth = expanded ? state.month : null;
  section.classList.toggle('is-expanded', expanded);
  button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  const label = button.querySelector('.budget-planned-toggle__label');
  const count = section.querySelectorAll('.budget-entry').length;
  if (label) label.textContent = plannedToggleLabel(expanded, count);
}

/**
 * Der Kreditrahmen im Kopf des Kontoauszugs (#1265 P7).
 *
 * Er ist der eine Wert des Konto-Dialogs, den weder die Karte (sie rechnet ihn
 * in „verfuegbar" um) noch der Auszug zeigte - bei `budget: read` war er damit
 * nirgends zu lesen. Er steht dort, wo der Tipp auf die Karte ohnehin landet,
 * statt hinter einem neuen Knopf. IN BEIDEN MODI: der Auszug ist eine Leseflaeche,
 * der Dialog ein eigener Schritt - der Wert steht damit nie zweimal auf
 * demselben Bildschirm, und eine Sonderregel je Recht waere eine zweite Wahrheit
 * ueber dasselbe Konto. Nur fuer Kreditkarten: der Dialog zeigt und speichert das
 * Feld nur dort (am-credit-fields).
 */
export function statementCreditLimit(): Markup {
  const account = (state.accounts ?? []).find((a) => a.id === state.accountFilterId);
  if (!account) return nothing;
  const currency = account.currency || state.currency;
  // Der Startsaldo stand bis R24 in jeder Kontozeile; im Auszug des Kontos
  // gehoert er an den Anfang (Critique G4-Budget-P3-1).
  const start = html`<div class="budget-list-header__filter">${`${t('budget.startingBalanceShort')} ${formatAmount(account.starting_balance ?? 0, currency)}`}</div>`;
  if (account.type !== 'credit' || account.credit_limit == null) return start;
  return html`${start}<div class="budget-list-header__filter">${`${t('budget.creditLimitLabel')} ${formatAmount(account.credit_limit, currency)}`}</div>`;
}
