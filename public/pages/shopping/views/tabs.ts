/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { promptModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { mayImportMealPlan } from '/utils/kitchen-transfer.ts';
import { pageToolsMenuHtml } from '/utils/popover-menu.ts';
import { shopState, shopHooks, state } from '../state.ts';
import { checkedOf } from '../sync.ts';
import { readOnly, readOnlyBlocks, pantryTransferOffered } from '../access.ts';

// --------------------------------------------------------
// Render-Bausteine
// --------------------------------------------------------

/**
 * Die Eintraege des Werkzeugmenues der gewaehlten Liste, in vier Gruppen:
 * Abgehakt | Liste | Stammdaten | Loeschen.
 *
 * DIE ABGEHAKT-GRUPPE (Critique 2026-10-05, R16). "In den Vorrat" und
 * "Abgehakt loeschen" lebten nur in der Sammel-Pille: fuenf Sekunden nach dem
 * ersten Abhaken eines Batches, danach unterdrueckt, bis die Zahl auf 0 faellt
 * (#1039). Wer im Laden zwanzig Artikel abhakt und zu Hause einraeumt, fand
 * den Weg in den Vorrat nicht wieder. Die Pille bleibt die Abkuerzung im
 * Moment des Abhakens; der DAUERHAFTE Ort ist dieses Menue - mit denselben
 * Handlern und denselben Rechtefragen (`pantryTransferOffered`, #1265).
 * Bei `read` entfaellt das ganze Menue (renderTabs), also auch die Gruppe.
 */
export function listToolsItems() {
  const list = state.activeList;
  if (!list) return [];
  const checkedCount = state.items.filter((i) => checkedOf(i)).length;
  const checkedGroup = checkedCount ? [{
    group: t('shopping.checkedHint', { count: checkedCount }),
    items: [
      ...(pantryTransferOffered()
        ? [{ action: 'checked-to-pantry', label: t('shopping.toPantry'), icon: 'archive' }]
        : []),
      { action: 'clear-checked', label: t('shopping.clearChecked', { count: checkedCount }), icon: 'list-x', danger: true },
    ],
  }, { separator: true }] : [];
  return [
    ...checkedGroup,
    { action: 'rename-list', label: t('shopping.renameListLabel'), icon: 'pencil', id: list.id },
    { action: 'duplicate-list', label: t('shopping.duplicateListLabel'), icon: 'copy' },
    // Die Uebernahme schreibt auch in den Essensplan (`on_shopping_list`),
    // und die Route verlangt dafuer `meals: write` - schon fuer die
    // Vorschau (#1290). Ohne das endete der Eintrag im 403.
    ...(mayImportMealPlan(list.id)
      ? [{ action: 'import-meals', label: t('shopping.importMeals'), icon: 'utensils' }]
      : []),
    { action: 'send-list', label: t('shopping.sendList'), icon: 'mail' },
    ...(state.shoppingWebhookConfigured
      ? [{ action: 'send-webhook', label: t('shopping.sendWebhook'), icon: 'webhook' }]
      : []),
    { separator: true },
    // Nur am Finger (layout.css): holt die Griffe der Handsortierung zurueck,
    // die dort sonst neben dem Mehr-Knopf an der Daumenkante lagen (R23, D13,
    // list-row.css).
    { action: 'sort-mode', label: t('common.sortMode'), icon: 'arrow-up-down', checked: shopState.sortingMode },
    { action: 'manage-categories', label: t('shopping.manageCategories'), icon: 'tags' },
    { action: 'manage-stores', label: t('shopping.manageStores'), icon: 'store' },
    { action: 'manage-usual-ingredients', label: t('shopping.manageUsualIngredients'), icon: 'house' },
    { separator: true },
    { action: 'delete-list', label: t('shopping.deleteListLabel'), icon: 'trash', id: list.id, danger: true },
  ];
}

export function renderTabs(container: HTMLElement) {
  const bar = container.querySelector<HTMLElement>('#list-tabs-bar');
  if (!bar) return;
  // DIE LEISTE SAGT, DASS SIE WEITERGEHT (R23, D13; Critique G3 "Listen-Chips:
  // + Neue Liste unter ..."). Mit zwei Listen lief sie am Telefon ueber, und
  // der Neu-Knopf stand angeschnitten hinter dem Werkzeugmenue - ohne Anriss
  // sah die Leiste vollstaendig aus. Einmal je Leiste verdrahtet (die Leiste
  // bleibt, nur ihr Inhalt wechselt).
  if (bar.dataset && !bar.dataset.fadeWired) {
    bar.dataset.fadeWired = '1';
    wireScrollFade(bar);
  }

  const tabs = state.lists.map((list) => {
    const unchecked = list.item_total - list.item_checked;
    // Der Zähler ist aria-hidden, sonst klebt er am Buttonnamen („Einkauf23");
    // die Ansage steht als aria-label auf dem Tab selbst - dasselbe Muster wie
    // setSubTabBadge. „0 offene Artikel" deckt auch den ✓-Zustand ehrlich ab.
    //
    // DIE WAHL WIRD ANGESAGT, NICHT NUR GEFAERBT (R8 H11): bis dahin trug nur
    // `list-tab--active` den Zustand, und ein Screenreader las fuenf gleiche
    // Knoepfe. Die Leiste ist `role="group"` (sie haelt auch „Neue Liste"),
    // kein Tablist - `aria-selected` waere dort ungueltig, `aria-current`
    // sagt genau „das ist die gezeigte Liste".
    const active = list.id === state.activeListId;
    return html`
      <button type="button" class="list-tab ${active ? 'list-tab--active' : ''}"
              data-action="switch-list" data-id="${list.id}" aria-current="${active ? 'true' : nothing}"
              aria-label="${list.item_total > 0 ? `${list.name}, ${t('nav.shoppingOpen', { count: unchecked })}` : nothing}">
        ${list.name}
        ${list.item_total > 0 ? html`<span class="list-tab__count" aria-hidden="true">${unchecked > 0 ? unchecked : '✓'}</span>` : nothing}
      </button>`;
  });

  // Führender Listen-Marker: signalisiert „das hier sind Listen" und grenzt die
  // Leiste sichtbar von den Küchen-Modul-Tabs darüber ab (dekorativ, aria-hidden).
  //
  // Am hinteren Ende die Aktionen der GEWÄHLTEN Liste. Sie standen bis 2026-08-11
  // in einem eigenen Kopf darunter, der den Namen der aktiven Liste ein zweites
  // Mal zeigte - der aktive Chip trägt ihn schon (Keine-sichtbare-
  // Titelwiederholung-Regel, DESIGN.md). Der Chip IST der Titel; was der Kopf
  // sonst noch trug, ist genau dieses Menü.
  //
  // Der Trigger klebt am rechten Rand (sticky), während die Chips darunter
  // durchscrollen - das Gegenstück zum Marker links. Sein Panel läuft über die
  // native Popover-API im Top-Layer und wird deshalb vom `overflow-x: auto`
  // dieser Leiste nicht geclippt; ein absolut positioniertes Eigenbau-Menü wäre
  // hier abgeschnitten worden.
  // Bei `read` entfaellt das GANZE Menue: jeder Eintrag schreibt (umbenennen,
  // duplizieren, uebernehmen, senden - ein POST -, verwalten, loeschen), und
  // ein Ausloeser ohne Eintraege waere ein Knopf, der nichts oeffnet.
  const ro = readOnly();
  const actions = state.activeList && !ro ? html`
      ${foreign(pageToolsMenuHtml({
        id: 'list-actions-menu',
        // Der Name muss die Liste nennen: der Trigger steht nicht mehr neben
        // einer Überschrift, die den Bezug herstellt. „Mehr" allein ließe offen,
        // worauf sich „Löschen" bezieht - und das löscht die Liste des Haushalts.
        label: t('shopping.listActionsLabel', { name: state.activeList.name }),
        items: listToolsItems(),
      }))}` : nothing;

  draw(bar, html`
    ${tabs}
    ${ro ? nothing : html`<button class="list-tab__new" data-action="new-list" aria-label="${t('shopping.newListButton')}">
      <i data-lucide="plus" class="icon-md" aria-hidden="true"></i>
    </button>`}
  `);
  // Die gewaehlte Liste steht im Bild, auch wenn sie weiter rechts liegt -
  // nur wenn sie WECHSELT: ein Zaehlerstand baut die Leiste auch neu, und der
  // Daumen, der sie gerade quer geschoben hat, soll sie dort finden.
  if (bar.dataset && bar.dataset.activeList !== String(state.activeListId)) {
    bar.dataset.activeList = String(state.activeListId);
    const active = bar.querySelector<HTMLElement>('.list-tab--active');
    if (active && bar.scrollWidth > bar.clientWidth) {
      const a = active.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      if (a.left < b.left || a.right > b.right) bar.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
    }
  }

  // KUECHENKOPF (Kopfregel mobil, 2026-09-26): das Menue der gewaehlten Liste
  // ist das EINE Werkzeugmenue des Kopfs und steht im __actions-Slot - wie im
  // Essensplan und im Vorrat -, nicht mehr klebend am Ende der Chip-Leiste.
  // Eigener Traeger im Slot, weil der Router am Desktop den Primaerknopf in
  // denselben Slot dockt: ein replaceChildren() am Slot warfe ihn hinaus
  // (dieselbe Lehre wie #recipes-source-filter, test:hidden-cascade).
  const tools = container.querySelector<HTMLElement>('#shopping-tools');
  if (tools) {
    draw(tools, actions);
  }
}

// --------------------------------------------------------
// Event-Verdrahtung
// --------------------------------------------------------

export function wireTabBar(container: HTMLElement) {
  container.querySelector<HTMLElement>('#list-tabs-bar')?.addEventListener('click', async (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!target) return;

    if (target.dataset.action === 'switch-list') {
      await shopHooks.switchList!(Number(target.dataset.id), container);
    }

    // Derselbe Riegel wie im Inhalt: nur die Positivliste kommt durch.
    if (readOnlyBlocks(target.dataset.action)) return;

    if (target.dataset.action === 'new-list') {
      const name = await promptModal(t('shopping.newListPrompt'));
      if (!name) return;
      try {
        const data = await api.post('/shopping', { name });
        state.lists.push({ ...data.data, item_total: 0, item_checked: 0 });
        await shopHooks.switchList!(data.data.id, container);
        refocusAfterRender();
      } catch (err) {
        shopHooks.reportError!(err, container);
      }
    }
  });
}
