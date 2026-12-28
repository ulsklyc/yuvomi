/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { t } from '/i18n.js';
import { pageToolsMenuHtml, pageToolsActionEl, installPopoverMenus } from '/utils/popover-menu.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { moduleAccess } from '/permissions.ts';
import { findPageFab } from '/utils/fab.ts';
import { BIRTHDAY_IMPORT_MARK } from '/utils/account-storage.ts';
import { splitViewDetailHtml } from '/utils/master-detail.ts';
import { html } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { appPageFrame, listSectionFrame, pageActionsFrame, pageBodyFrame, pageHeaderFrame, pageTitleFrame } from '/utils/page-frame.ts';
import { state } from './state.ts';
import { readOnly } from './common.ts';
import { renderList } from './views/list.ts';
import { deleteBirthday } from './delete.ts';
import { openBirthdayModal } from './dialogs/birthday-form.ts';
import { openImportModal } from './dialogs/import.ts';
import { openBirthdaySheet } from './views/detail.ts';

/**
 * Das Werkzeugmenue im Kopf mit dem Import - als eigene Funktion, weil der
 * Import ZWEI Rechtefragen traegt und nur eine davon bisher gestellt wurde.
 *
 * EIN MENUE STATT EINES TEXTKNOPFS (Critique 2026-09-26, Runde 5): am Desktop
 * stand "Aus Kontakten importieren" als 219px-Sekundaerknopf neben dem 139px
 * breiten Primaerknopf - die Gewichtung stand kopf -, mobil als loses
 * Download-Icon. Verwalten gehoert ins EINE Werkzeugmenue des Kopfs
 * (`pageToolsMenuHtml`, Vorbild Dokumente), wie in Kontakten und Notizen.
 * Ohne Import gibt es nichts zu verwalten und damit kein Menue.
 *
 * `POST /birthdays/import` LEGT GEBURTSTAGE AN UND LIEST KONTAKTE. Der
 * Pfad-Guard des Servers misst den Pfad als `calendar`
 * (`moduleForPath('/birthdays/import')`), die Route selbst verlangt zusaetzlich
 * Sicht auf `contacts` (`contactsHidden` in server/routes/birthdays.js). Beide
 * Fragen stehen deshalb hier: die FREMDE fuer das Lesen, die EIGENE fuer das
 * Schreiben.
 *
 * Die fremde stand seit #1241 da, die eigene fehlte: bei `calendar: read` blieb
 * ein voll bedienbarer Knopf stehen, dessen Auswahl-Dialog am 403 endete - und
 * das war der halbe Befund dieser Seite in #1265.
 */
export function importActionHtml() {
  if (readOnly() || moduleAccess('contacts') === 'none') return '';
  return pageToolsMenuHtml({
    id: 'birthdays-tools-menu',
    label: t('common.moreActions'),
    foldSearch: { input: 'birthdays-search', label: t('birthdays.searchPlaceholder') },
    items: [
      // `user-plus` statt `download` (Critique R22, D7): der Eintrag holt
      // Menschen aus dem Adressbuch, er laedt keine Datei herunter. Seit R23
      // (Critique G1 P3 "Import-Icon mehrdeutig") das Zeichen der Kontakte:
      // `user-plus` las sich wie "Person anlegen", nicht wie "aus Kontakten".
      { action: 'import-contacts', label: t('birthdays.importButton'), icon: 'book-user' },
    ],
  });
}

export function renderPage() {
  // Reference page for PAGE-COMPOSITION.md: geometry only via the page frame
  // (utils/page-frame.ts, the lit twin of the page-layout helpers).
  // Header and body sections share --layout-reading (PAGE-002).
  const tools = importActionHtml();
  draw(state._container!, appPageFrame({
    mode: 'reading',
    // Liste + Detail (R10 L5, A2): am Desktop liessen die Geburtstage rechts
    // 436px leer. Die Seitenwurzel ist der Container der Schwelle.
    className: 'birthdays-page app-page--list-detail app-page--fold-head',
    legacyAlias: false,
    header: pageHeaderFrame({
      wrap: true,
      narrow: true,
      titleTools: true,
      // Ohne Werkzeug gibt es kein "...", die Lupe bleibt dann stehen (#2443).
      foldSearch: Boolean(tools),
      className: 'birthdays-toolbar',
      title: pageTitleFrame(t('birthdays.title')),
      center: html`${foreign(renderPageSearch({
        id: 'birthdays-search',
        label: t('birthdays.searchPlaceholder'),
        placeholder: t('birthdays.searchPlaceholder'),
        value: state.query,
        clearLabel: t('common.searchClear'),
        className: 'birthdays-toolbar__search page-toolbar__center',
      }))}`,
      // Actions slot: Import + desktop-docked primary (dockFabIntoToolbar).
      // Welche zwei Rechte der Import-Knopf braucht, steht an
      // `importActionHtml()`; die Durchsetzung bleibt serverseitig.
      actions: pageActionsFrame(html`${foreign(tools)}`),
    }),
    body: pageBodyFrame({
      // Der Dauerhinweis „erscheint auch im Kalender" stand hier als 41px
      // ueber jeder Liste (R16). Er steht wortgleich im Dialog, an der
      // Stelle, an der die Entscheidung faellt.
      content: listSectionFrame({
        className: 'birthdays-list-section',
        content: html`
            ${state._userId != null ? html`
            <div class="birthdays-filters">
              <button type="button" class="filter-chip filter-chip--sm${state.onlyMine ? ' filter-chip--active' : ''}"
                      id="birthdays-only-mine" aria-pressed="${state.onlyMine ? 'true' : 'false'}">
                ${t('birthdays.onlyMine')}
              </button>
            </div>` : ''}
            <div class="split-view birthdays-split">
              <div class="split-view__list birthdays-split__list">
                <div class="row-carrier birthdays-list" id="birthdays-list"></div>
              </div>
              ${foreign(splitViewDetailHtml({
                id: 'birthdays',
                label: t('birthdays.detailPaneLabel'),
                empty: { icon: 'cake', title: t('birthdays.pickOne'), hint: t('birthdays.pickOneHint') },
              }))}
            </div>`,
      }),
    }),
    trailing: html`
      <button class="page-fab" id="fab-new-birthday" aria-label="${t('birthdays.addButton')}" data-dock-label="${t('newLabel.birthdays')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>`,
  }));

  renderList();
  if (window.lucide) window.lucide.createIcons({ el: state._container });
}

export function bindEvents() {
  // Den FAB blendet CSS aus (html[data-module-readonly]); der Handler bleibt
  // trotzdem gesperrt - ausgeblendet ist nicht unerreichbar.
  findPageFab('fab-new-birthday')!.addEventListener('click', () => openBirthdayModal({ mode: 'create' }));
  // Werkzeugmenue: der Eintrag laeuft ueber data-action (popover-menu.js
  // schliesst das Panel in der Capture-Phase, bevor der Dialog aufgeht).
  installPopoverMenus(state._container!);
  state._container!.querySelector('.birthdays-toolbar')?.addEventListener('click', (e) => {
    const item = pageToolsActionEl(e.target, 'import-contacts');
    if (item && !readOnly()) openImportModal();
  });

  // Deep-Link aus dem Kontakt-Import („Zu Geburtstagen"): Kandidaten-Modal direkt
  // öffnen, statt den Nutzer den Import-Button selbst suchen zu lassen.
  try {
    if (sessionStorage.getItem(BIRTHDAY_IMPORT_MARK)) {
      sessionStorage.removeItem(BIRTHDAY_IMPORT_MARK);
      // Dieselbe Bedingung wie am Knopf: ein stehen gebliebenes Flag oeffnete
      // sonst ein Modal, das nur noch einen 403-Toast zeigen kann.
      if (!readOnly() && moduleAccess('contacts') !== 'none') openImportModal();
    }
  } catch { /* sessionStorage evtl. nicht verfügbar */ }

  state._search = wirePageSearch(state._container!, {
    id: 'birthdays-search',
    delay: 0,
    onQuery: (value: string) => {
      state.query = value;
      renderList();
    },
  });

  state._container!.querySelector('#birthdays-only-mine')?.addEventListener('click', (e) => {
    state.onlyMine = !state.onlyMine;
    const btn = e.currentTarget as HTMLElement;
    btn.classList.toggle('filter-chip--active', state.onlyMine);
    btn.setAttribute('aria-pressed', String(state.onlyMine));
    renderList();
  });

  (state._container!.querySelector('#birthdays-list') as HTMLElement).addEventListener('click', onListClick);
}

/**
 * Der delegierte Klick der Liste - benannt, damit sich messen laesst, wohin
 * ein Tipp bei `read` fuehrt (der Handler haengt sonst am Seitencontainer).
 *
 * `data-open` ist der EINE lesende Weg und steht deshalb VOR dem Riegel: er
 * fuehrt durch `openBirthdayModal`, und das oeffnet bei `read` die
 * Leseansicht statt des Editors, mit Schreibrecht den Editor. Die Textspalte
 * traegt ihn fuer beide (birthdayItemHtml, H8); Wisch und Stift bleiben
 * zusaetzliche Wege.
 */
export async function onListClick(e: MouseEvent) {
  const open = (e.target as Element).closest<HTMLElement>('[data-open]');
  if (open) {
    // Ab der Schwelle waehlt der Tipp aus (Detailspalte), darunter oeffnet er
    // das Leseblatt (R17, E7; bei Nur-lesen die Leseansicht) - das entscheidet
    // der Baustein.
    if (state._md) { state._md.open(open.dataset.open, open); return; }
    const birthday = state.birthdays.find((item) => item.id === Number(open.dataset.open));
    if (birthday) openBirthdaySheet(birthday);
    return;
  }
  const action = (e.target as Element).closest<HTMLElement>('[data-action]');
  if (!action) return;
  // Beide `data-action` dieser Liste schreiben; eine Positivliste haette
  // nichts aufzunehmen. Das Markup nimmt die Affordanz, das hier die Wirkung.
  if (readOnly()) return;
  const id = Number(action.dataset.id);
  const birthday = state.birthdays.find((item) => item.id === id);
  if (!birthday) return;
  if (action.dataset.action === 'edit') {
    openBirthdayModal({ mode: 'edit', birthday });
    return;
  }
  if (action.dataset.action === 'delete') {
    deleteBirthday(id);
  }
}
