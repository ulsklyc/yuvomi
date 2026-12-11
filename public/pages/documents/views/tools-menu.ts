/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
import { foldSearchItem, installPopoverMenus } from '/utils/popover-menu.js';
import { defaultSortDirection } from '/utils/document-facets.js';
import { docState, docHooks, state, SORTS } from '../state.ts';
import { readOnly, mayManage } from '../access.ts';
import { applyFilters } from '../filters.ts';
import { renderDocuments } from './list.ts';

/**
 * Das Kopf-Menue fuer Sortierung und Auswahl (Critique 2026-09-25, P1).
 *
 * WARUM EIN MENUE UND NICHT DIE FILTERZEILE: Sortieren und Auswaehlen sind
 * Werkzeuge, keine Filter - sie aendern nicht, WELCHE Dokumente man sieht. In
 * der Filterzeile standen sie mobil ausserhalb des Bilds (x=1020 und x=1203
 * auf 375px). Im Kopf stehen sie auf jeder Breite an derselben Stelle.
 *
 * Das geteilte popover-menu-Vokabular (utils/popover-menu.js) bringt Top-Layer,
 * Light-Dismiss, Esc, Pfeiltasten und den Fokus aufs gewaehlte Element mit.
 * Die Sortierung ist eine Einfachauswahl mit Haken (menuitemradio) wie der
 * Rezepte-Quellenfilter; die Richtung eine zweite, weil "Name" absteigend
 * etwas anderes ist als "Name" - der alte Zusatz "(A-Z)" war damit eine
 * Falschauskunft und ist aus dem Label gewichen.
 */
export function documentsToolsMenuMarkup(): Markup {
  const label = t('documents.toolsMenuLabel');
  const sortLabels: Record<string, string> = {
    updated: t('documents.sortUpdated'),
    name: t('documents.sortName'),
    size: t('documents.sortSize'),
    expiring: t('documents.sortExpiring'),
  };
  const check = (on: boolean) => html`<i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>`;
  const directions = [
    ['asc', t('documents.sortAscending'), 'arrow-up-narrow-wide'],
    ['desc', t('documents.sortDescending'), 'arrow-down-wide-narrow'],
  ];
  return html`
    <button type="button" class="documents-local-only btn btn--secondary btn--icon page-tools-btn documents-tools-btn popover-menu__trigger"
            popovertarget="documents-tools-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${label}" title="${label}">
      ${/* EIN ZEICHEN FUER DAS MENUE DES KOPFS (R24, G4-Quer-P2-1): die
           Ellipse wie in jedem anderen Modul. Die Pfeile nannten nur einen der
           drei Inhalte (Ansicht, Sortierung, Auswahl) und standen am selben
           Platz wie das „..." von Inventar und Kontakten. */ nothing}
      <i data-lucide="ellipsis" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu documents-tools-menu" id="documents-tools-menu" popover role="menu" aria-label="${label}">
      ${/* DIE LUPE UNTER 390px (#2443): dieses Menue ist von Hand gebaut, der
           Eintrag kommt trotzdem aus dem Baustein. */ nothing}
      ${(() => {
        const fold = foldSearchItem({ input: 'documents-search', label: t('documents.searchPlaceholder') });
        return html`<button type="button" role="menuitem" class="popover-menu__item" data-action="${fold.action}" data-fold-search="${fold.attrs['data-fold-search']}">
          <i data-lucide="${fold.icon}" class="icon-md" aria-hidden="true"></i><span>${fold.label}</span>
        </button>`;
      })()}
      ${/* ANSICHT IM MENUE, NUR UNTER 768px (R16, Kopfregel mobil 1a). Der
           Ansichts-Umschalter ist ein Segment und hielt damit eine eigene
           Werkzeugzeile; als Einfachauswahl im Menue (wie die Ansichtswahl
           des Kalenders) bleiben Lupe und Menue uebrig, und die stehen in
           der Titelzeile. documents.css blendet je Breite EINEN der beiden
           Wege aus. */ nothing}
      <div class="popover-menu__group documents-tools-menu__view" role="group" aria-labelledby="documents-tools-view-label">
        <div class="popover-menu__label" id="documents-tools-view-label">${t('documents.viewToggle')}</div>
        ${[['grid', t('documents.gridView'), 'layout-grid'], ['list', t('documents.listView'), 'list']].map(([view, text, icon]) => {
          const on = state.view === view;
          return html`
        <button type="button" role="menuitemradio" aria-checked="${on}" class="popover-menu__item" data-view-choice="${view}">
          ${check(on)}<span>${text}</span><i data-lucide="${icon}" class="icon-md popover-menu__item-trail" aria-hidden="true"></i>
        </button>`;
        })}
      </div>
      <div class="popover-menu__separator documents-tools-menu__view" role="separator"></div>
      <div class="popover-menu__group" role="group" aria-labelledby="documents-tools-sort-label">
        <div class="popover-menu__label" id="documents-tools-sort-label">${t('documents.sortLabel')}</div>
        ${SORTS.map((sort) => {
          const on = state.sort === sort;
          return html`
        <button type="button" role="menuitemradio" aria-checked="${on}" class="popover-menu__item" data-sort="${sort}">
          ${check(on)}<span>${sortLabels[sort]}</span>
        </button>`;
        })}
      </div>
      <div class="popover-menu__separator" role="separator"></div>
      <div class="popover-menu__group" role="group" aria-labelledby="documents-tools-direction-label">
        <div class="popover-menu__label" id="documents-tools-direction-label">${t('documents.sortDirectionLabel')}</div>
        ${directions.map(([direction, text, icon]) => {
          const on = state.sortDirection === direction;
          return html`
        <button type="button" role="menuitemradio" aria-checked="${on}" class="popover-menu__item" data-sort-direction="${direction}">
          ${check(on)}<span>${text}</span><i data-lucide="${icon}" class="icon-md popover-menu__item-trail" aria-hidden="true"></i>
        </button>`;
        })}
      </div>
      ${/* DIE MEHRFACHAUSWAHL IST NUR FUER HANDLUNGEN DA (Verschieben,
           Archivieren, Loeschen) und faellt bei `read` samt Trennlinie weg
           (#1265). Mit Schreibrecht, aber ohne ein eigenes Dokument in der
           Ansicht blendet syncToolsMenu den Einstieg aus. */ nothing}
      ${readOnly() ? nothing : html`
      <div class="popover-menu__separator" role="separator" data-select-separator></div>
      <button type="button" role="menuitem" class="popover-menu__item" data-action="enter-select">
        <i data-lucide="list-checks" class="icon-md" aria-hidden="true"></i><span>${t('documents.selectLabel')}</span>
      </button>
      ${/* Waehrend der Auswahl: was nicht in die einzeilige Pille passt
           (syncToolsMenu blendet es ein, wie Ablegen in den Aufgaben). */ nothing}
      <button type="button" role="menuitem" class="popover-menu__item" data-action="select-all" hidden>
        <i data-lucide="check-check" class="icon-md" aria-hidden="true"></i><span>${t('documents.selectAll')}</span>
      </button>
      <button type="button" role="menuitem" class="popover-menu__item" data-action="select-archive" hidden>
        <i data-lucide="archive" class="icon-md" aria-hidden="true"></i><span>${t('documents.archiveAction')}</span>
      </button>`}
    </div>`;
}

/** Haken und aria-checked im offenen Menue nachziehen, ohne es neu zu bauen. */
export function syncToolsMenu(): void {
  const menu = docState._container?.querySelector<HTMLElement>('#documents-tools-menu');
  if (!menu) return;
  const paint = (item: HTMLElement, on: boolean) => {
    item.setAttribute('aria-checked', String(on));
    item.querySelector('.popover-menu__item-check')?.classList.toggle('popover-menu__item-check--hidden', !on);
  };
  menu.querySelectorAll<HTMLElement>('[data-view-choice]').forEach((item) => paint(item, item.dataset.viewChoice === state.view));
  menu.querySelectorAll<HTMLElement>('[data-sort]').forEach((item) => paint(item, item.dataset.sort === state.sort));
  menu.querySelectorAll<HTMLElement>('[data-sort-direction]').forEach((item) => paint(item, item.dataset.sortDirection === state.sortDirection));
  const select = menu.querySelector<HTMLButtonElement>('[data-action="enter-select"]');
  if (select) {
    select.disabled = state.selectMode;
    // Ohne ein Dokument, das diese Person verwalten darf, gaebe es nichts
    // auszuwaehlen (Besitzregel, mayManage) - dann kein Einstieg.
    const nothingToSelect = !state.selectMode && !state.allDocuments.some(mayManage);
    select.hidden = nothingToSelect;
    const separator = menu.querySelector<HTMLElement>('[data-select-separator]');
    if (separator) separator.hidden = nothingToSelect;
  }
  // Die Sammel-Eintraege gibt es nur waehrend der Auswahl; Archivieren erst
  // mit einem Dokument darin, und im Archiv heisst es Wiederherstellen.
  const all = menu.querySelector<HTMLElement>('[data-action="select-all"]');
  if (all) all.hidden = !state.selectMode;
  const archive = menu.querySelector<HTMLButtonElement>('[data-action="select-archive"]');
  if (archive) {
    archive.hidden = !state.selectMode;
    archive.disabled = !state.selectMode || state.selected.size === 0;
    const archived = state.status === 'archived';
    const text = t(archived ? 'documents.restoreAction' : 'documents.archiveAction');
    const span = archive.querySelector('span');
    if (span && span.textContent !== text) span.textContent = text;
  }
}

function setSort(sort: string, direction?: string): void {
  state.sort = SORTS.includes(sort) ? sort : 'updated';
  state.sortDirection = direction === 'asc' || direction === 'desc' ? direction : defaultSortDirection(state.sort);
  try {
    localStorage.setItem('yuvomi-documents-sort', state.sort);
    localStorage.setItem('yuvomi-documents-sort-dir', state.sortDirection);
  } catch {
    // Voller oder gesperrter Speicher: die Wahl gilt bis zum naechsten Laden.
  }
  syncToolsMenu();
  applyFilters();
  renderDocuments();
}

export function bindToolsMenu(): void {
  installPopoverMenus(docState._container!);
  const menu = docState._container!.querySelector<HTMLElement>('#documents-tools-menu');
  menu?.addEventListener('click', (e) => {
    const item = (e.target as Element).closest<HTMLButtonElement>('.popover-menu__item');
    if (!item || item.disabled) return;
    if (item.dataset.viewChoice) {
      // Derselbe Weg wie der Umschalter im Kopf: sein Klick-Handler haelt
      // Zustand, Speicher und Zeichnung an EINER Stelle.
      if (item.dataset.viewChoice !== state.view) {
        docState._container!.querySelector<HTMLElement>(`.documents-view-toggle [data-view="${item.dataset.viewChoice}"]`)?.click();
      }
      syncToolsMenu();
    } else if (item.dataset.sort) {
      // Ein neuer Schluessel beginnt in seiner natuerlichen Richtung.
      if (item.dataset.sort !== state.sort) setSort(item.dataset.sort);
    } else if (item.dataset.sortDirection) {
      if (item.dataset.sortDirection !== state.sortDirection) setSort(state.sort, item.dataset.sortDirection);
    } else if (readOnly()) {
      // Ansicht und Sortierung oben sind Lesen; alles ab hier ist die Auswahl.
    } else if (item.dataset.action === 'enter-select') {
      docHooks.enterSelectMode!();
    } else if (item.dataset.action === 'select-all') {
      docHooks.toggleSelectAll!();
    } else if (item.dataset.action === 'select-archive') {
      docHooks.archiveSelected!();
    }
  });
}
