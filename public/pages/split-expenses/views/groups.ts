/**
 * The group picker: head, switch row and the list.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { popoverMenuHtml } from '/utils/popover-menu.js';
import { renderPageSearch } from '/utils/page-search.js';
import { emptyStateHTML, searchEmptyHTML } from '/utils/empty-state.js';
import { state, splitState, splitHooks } from '../state.ts';
import { groupIcon, groupTypeLabel, isArchivedView, isSplitGuest, readOnly } from '../common.ts';
import { loadGroupData, loadGroups } from '../data.ts';
import { isGroupSearchMiss } from './summary.ts';

/**
 * Kopf der Gruppenliste: Titel mit Zahl, Suche und das "..." mit "Gruppe
 * anlegen" (`data-action="add-group"`, gebunden in `bindShell`). Eigene
 * Funktion, damit der Test das echte Markup liest statt eines Selektors,
 * den er sich selbst zurueckgibt (#2119).
 */
export function groupsPanelHead(embedded: boolean): Markup {
  const title = t('splitExpenses.groups');
  return html`
          <div class="split-panel-head section-toolbar">
            ${embedded
    ? html`<h3 class="split-panel-title u-section-title">${title}<span class="list-group__count split-panel-count" id="split-group-count"></span></h3>`
    : html`<h2 class="split-panel-title u-section-title">${title}<span class="list-group__count split-panel-count" id="split-group-count"></span></h2>`}
            ${foreign(renderPageSearch({
    id: 'split-group-search',
    label: t('splitExpenses.searchGroups'),
    placeholder: t('splitExpenses.searchGroups'),
    value: state.query,
    clearLabel: t('common.searchClear'),
    className: 'split-search',
  }))}
            ${readOnly() || isSplitGuest() ? nothing : foreign(popoverMenuHtml({
    id: 'split-section-tools',
    label: t('common.moreActions'),
    items: [{ icon: 'plus', label: t('splitExpenses.addGroup'), action: 'add-group' }],
    triggerClass: 'btn btn--secondary btn--icon btn--sm split-section-tools',
  }))}
          </div>`;
}

/**
 * Die eine Zeile der Gruppenwahl (schmal): aktive Gruppe mit Typ und
 * Mitgliederzahl, dahinter der Aufklapp-Pfeil. Ohne aktive Gruppe (leere
 * Liste, leeres Archiv, Suche ohne Treffer) steht die Liste offen - sonst
 * laegen Leerzustand, Suche und „+" hinter einem Knopf ohne Namen.
 */
export function syncGroupSwitch() {
  const panel = splitState._container!.querySelector('.split-groups-panel');
  const btn = splitState._container!.querySelector('#split-group-switch');
  // `classList` mitgeprueft, wie beim Aufklapper der Kennzahlen: ein Aufrufer
  // ohne gebaute Seite (Storno aus dem Verlauf im Test) hat hier nichts zu tun.
  if (!panel?.classList || !btn) return;
  const group = state.groups.find((g) => g.id === state.activeGroupId);
  const open = splitState._groupPickerOpen || !group;
  panel.classList.toggle('split-groups-panel--open', open);
  btn.setAttribute('aria-expanded', String(open));
  draw(btn, html`
    <span class="split-group__avatar budget-tile"><i data-lucide="${group ? groupIcon(group.type) : 'users-round'}" aria-hidden="true"></i></span>
    <span class="split-group__body">
      <span class="sr-only">${t('splitExpenses.groups')}: </span>
      <span class="split-group__name">${group ? group.name : t('splitExpenses.groups')}</span>
      ${group ? html`<span class="split-group__meta">${groupTypeLabel(group) ? `${groupTypeLabel(group)} · ` : ''}${group.member_count} ${t('splitExpenses.members')}${isArchivedView() ? ` · ${t('splitExpenses.statusArchived')}` : ''}</span>` : nothing}
    </span>
    <i data-lucide="chevron-down" class="icon-md split-group-switch__chevron" aria-hidden="true"></i>`);
  if (window.lucide) lucide.createIcons({ el: btn });
}

export function renderGroups() {
  syncGroupSwitch();
  const el = splitState._container!.querySelector('#split-groups')!;
  if (isGroupSearchMiss()) {
    draw(el, html`${foreign(searchEmptyHTML({ query: state.query, className: 'split-empty-inline', resetAttrs: { 'data-split-reset-search': '' } }))}`);
    el.querySelector('[data-split-reset-search]')?.addEventListener('click', async () => {
      splitState._groupSearch?.clear();
      state.query = '';
      await loadGroups();
      await loadGroupData();
      splitHooks.renderAll!();
      splitState._groupSearch?.input?.focus();
    });
    return;
  }
  if (!state.groups.length) {
    draw(el, html`${foreign(isArchivedView()
      ? emptyStateHTML({
        className: 'split-empty-inline',
        icon: 'archive',
        title: t('splitExpenses.emptyArchivedTitle'),
      })
      : emptyStateHTML({
        className: 'split-empty-inline',
        icon: 'receipt-text',
        title: t('splitExpenses.emptyGroupsTitle'),
        // „Erstelle eine Gruppe" beschreibt bei `budget: read` einen Weg, den es
        // nicht gibt - der Titel allein ist die Auskunft.
        description: readOnly() ? '' : t('splitExpenses.emptyGroupsText'),
      }))}`);
    return;
  }
  draw(el, html`${state.groups.map((group) => html`
    <button class="split-group ${group.id === state.activeGroupId ? 'split-group--active' : ''}" type="button" data-group-id="${group.id}">
      <span class="split-group__avatar budget-tile"><i data-lucide="${groupIcon(group.type)}" aria-hidden="true"></i></span>
      <span class="split-group__body">
        <span class="split-group__name">${group.name}</span>
        <span class="split-group__meta">${groupTypeLabel(group) ? `${groupTypeLabel(group)} · ` : ''}${group.member_count} ${t('splitExpenses.members')}</span>
      </span>
    </button>
  `)}`);
}
