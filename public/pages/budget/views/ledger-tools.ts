/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { safeUrl } from '/utils/safe-url.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { LEDGER_SORTS, DEFAULT_LEDGER_SORT, normalizeLedgerSort } from '/utils/ledger-order.ts';
import { LEDGER_SORT_KEY } from '../constants.ts';
import { state } from '../state.ts';
import { accountTypeLabel, groupAccountsByType } from '../accounts.ts';
import { readOnly } from '../read-only.ts';
import { isForecastMonth, isUpcomingEntry } from '../format.ts';
import { namedAttr } from '../attrs.ts';

/* EIN WERKZEUG-MENUE FUER DIE BUCHUNGSLISTE (Critique 2026-09-25, P1; Muster
 * „one tools menu" der Dokumente, #1469). Kategorien verwalten, CSV-Export und
 * die Gruppierung nach Zustaendigen standen als bis zu drei beschriftete
 * Knoepfe neben „Transaktionen" und brachen mobil in eine zweite und dritte
 * Zeile um (Listenkopf 124px). Sie aendern nicht, WELCHE Buchungen man sieht -
 * sie sind Werkzeuge, und die stehen auf jeder Breite an derselben Stelle.
 *
 * Die Gruppierung ist ein Umschalter (menuitemcheckbox mit Haken), der Export
 * ein Link: der Server liefert die Datei, das Menue schliesst beim Klick
 * (popover-menu.js). Ohne einen einzigen Eintrag (Nur-lesen, leerer Monat,
 * niemand zustaendig) gibt es auch keinen Knopf. */
/**
 * Die gewaehlte Sortierung des Hauptbuchs (Critique R19, Persona Alex) - wie
 * loanSort(): beim ersten Zeichnen aus dem Geraetespeicher, danach aus dem State.
 */
export function ledgerSort(): string {
  if (state.ledgerSort == null) {
    let stored = null;
    try { stored = localStorage.getItem(LEDGER_SORT_KEY); } catch { /* Private-Mode: Voreinstellung */ }
    state.ledgerSort = normalizeLedgerSort(stored);
  }
  return state.ledgerSort;
}

const LEDGER_SORT_LABELS: Record<string, string> = {
  date: 'budget.ledgerSortDate',
  amount: 'budget.ledgerSortAmount',
};

/**
 * Die leise Zeile im Listenkopf, solange nicht nach Datum sortiert ist - dasselbe
 * Muster wie die Sortierzeile der Darlehen (loanSortNote): die Wahl wird
 * gemerkt, die Zeile sagt, wonach, und ein Tipp oeffnet das Menue.
 */
export function ledgerSortNote(): Markup {
  const sort = ledgerSort();
  if (sort === DEFAULT_LEDGER_SORT) return nothing;
  return html`<button type="button" class="budget-list-header__filter budget-ledger-sort-note" id="budget-ledger-sort-note"
                  aria-haspopup="menu" aria-controls="budget-list-tools-menu">${t('budget.ledgerSortActive', { sort: t(LEDGER_SORT_LABELS[sort]) })}</button>`;
}

/** Ein Eintrag einer Einfachauswahl im Werkzeug-Menue, mit Haken. */
export function menuRadio({ on, attr, value, label }: {
  on: boolean;
  attr: string;
  value: string | number;
  label: string;
}): Markup {
  return html`
        <button type="button" role="menuitemradio" aria-checked="${on ? 'true' : 'false'}" class="popover-menu__item" ${namedAttr(attr, String(value))}>
          <i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i><span>${label}</span>
        </button>`;
}

/** Ein Umschalter im Werkzeug-Menue, mit Haken. */
function menuToggle(id: string, on: boolean, label: string): Markup {
  return html`
      <button type="button" role="menuitemcheckbox" aria-checked="${on ? 'true' : 'false'}"
              class="popover-menu__item" id="${id}">
        <i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>
        <span>${label}</span>
      </button>`;
}

/**
 * SORTIEREN UND KONTO IM KOPF DER LISTE (Critique R19, Persona Alex: "Das
 * Hauptbuch hat weder Sortierung noch Kontofilter"). Beides steht im
 * Werkzeug-Menue des Listenkopfs, als Einfachauswahl mit Haken wie die
 * Sortierung der Darlehen und der Abos - kein neuer Bedienstil. Der Kontofilter
 * ist derselbe Zustand wie der Drilldown aus dem Reiter Konten
 * (`accountFilterId`, Chip mit x im Kopf); bis R19 kam man nur ueber jenen Umweg
 * an einen Kontoauszug. Beides ordnet bzw. filtert nur und bleibt bei
 * `budget: read` stehen.
 */
function ledgerViewMenu(): Markup[] {
  const sort = ledgerSort();
  const groups = [html`
      <div class="popover-menu__group" role="group" aria-labelledby="budget-ledger-sort-label">
        <div class="popover-menu__label" id="budget-ledger-sort-label">${t('budget.ledgerSortLabel')}</div>
        ${LEDGER_SORTS.map((id) => menuRadio({ on: sort === id, attr: 'data-ledger-sort', value: id, label: t(LEDGER_SORT_LABELS[id]) }))}
      </div>`];
  const accounts = (state.accounts ?? []).filter((a) => !a.archived || a.id === state.accountFilterId);
  if (accounts.length) {
    // The same grouping switch as on the Accounts tab (#3320), one stored key
    // for both. The account list scrolls on its own, so the tools below it
    // ("Manage categories") stay within reach however many accounts there are.
    const accountOption = (a: (typeof accounts)[number]) =>
      menuRadio({ on: state.accountFilterId === a.id, attr: 'data-ledger-account', value: a.id, label: a.name });
    const accountList = state.groupAccountsByType
      ? groupAccountsByType(accounts).map((group) => html`
          <div class="popover-menu__group" role="group" aria-label="${accountTypeLabel(group.type)}">
            <div class="popover-menu__label">${accountTypeLabel(group.type)}</div>
            ${group.accounts.map(accountOption)}
          </div>`)
      : accounts.map(accountOption);
    groups.push(html`
      <div class="popover-menu__group" role="group" aria-labelledby="budget-ledger-account-label">
        <div class="popover-menu__label" id="budget-ledger-account-label">${t('budget.accountLabel')}</div>
        ${menuToggle('budget-ledger-group-account-type', state.groupAccountsByType, t('budget.accountViewGroupByType'))}
        <div class="budget-ledger-accounts">
          ${menuRadio({ on: state.accountFilterId == null, attr: 'data-ledger-account', value: '', label: t('budget.ledgerAccountsAll') })}
          ${accountList}
        </div>
      </div>`);
  }
  return groups;
}

export function listToolsMenu(): Markup {
  const items: Array<Markup | Markup[]> = [ledgerViewMenu()];
  if (state.entries.some((e) => e.responsible_users?.length)) {
    items.push(menuToggle('budget-group-responsible', state.groupByResponsible, t('budget.groupByResponsible')));
  }
  // Gruppiert wird nur Gebuchtes (#1889): ein Monat ohne das bietet es nicht an.
  if (!isForecastMonth(state.month) && state.entries.some((e) => !e.is_pending && !isUpcomingEntry(e))) {
    items.push(menuToggle('budget-group-day', state.groupByDay, t('budget.groupByDay')));
  }
  if (!readOnly()) {
    items.push(html`
      <button type="button" role="menuitem" class="popover-menu__item budget-manage-categories" id="budget-manage-categories">
        <i data-lucide="tags" class="icon-md" aria-hidden="true"></i>
        <span>${t('budget.manageCategories')}</span>
      </button>`);
    items.push(html`
      <button type="button" role="menuitem" class="popover-menu__item" id="budget-import-csv">
        <i data-lucide="upload" class="icon-md" aria-hidden="true"></i>
        <span>${t('budget.importCsv')}</span>
      </button>`);
  }
  if (state.entries.length) {
    const href = `/api/v1/budget/export?month=${encodeURIComponent(state.month)}${state.budgetMode === 'personal' ? `&scope=${encodeURIComponent(state.scope)}` : ''}`;
    items.push(html`
      <a role="menuitem" class="popover-menu__item budget-csv-export" href="${safeUrl(href)}">
        <i data-lucide="download" class="icon-md" aria-hidden="true"></i>
        <span>${t('budget.csvExport')}</span>
      </a>`);
  }
  // Ansicht (Sortierung, Konto) und Werkzeuge getrennt, wie im Dokumente-Menue.
  if (items.length > 1) items.splice(1, 0, html`<div class="popover-menu__separator" role="separator"></div>`);
  const label = t('common.moreActions');
  return html`
    <button type="button" class="btn btn--secondary btn--icon budget-list-tools popover-menu__trigger"
            popovertarget="budget-list-tools-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${label}" title="${label}">
      <i data-lucide="ellipsis" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu budget-list-tools-menu" id="budget-list-tools-menu" popover role="menu" aria-label="${label}">
      ${items}
    </div>`;
}
