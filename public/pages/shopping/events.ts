/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { promptModal, confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { isAlreadyDeleted } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { shopState, state } from './state.ts';
import { clearItems, checkedOf } from './sync.ts';
import { tickedOpenStorageKey, collapsedCategoriesStorageKey, shopFilterStorageKey, groupModeStorageKey, saveShopFilter, saveGroupMode } from './storage.ts';
import { readOnly, readOnlyBlocks, shouldIgnoreShoppingRowToggle, pantryTransferOffered } from './access.ts';
import { renderTabs } from './views/tabs.ts';
import { clearCheckedUndoable } from './bulk.ts';
import { toggleCategoryCollapse, toggleShopGroupCollapse, toggleTickedSection, renderListContent } from './views/list.ts';
import { updateItemsList } from './views/placement.ts';
import { switchList } from './data.ts';
import { openMealPlanImport } from './dialogs/meal-import.ts';
import { openItemDetails } from './dialogs/item-details.ts';
import { openDuplicateListDialog } from './dialogs/duplicate.ts';
import { openStoreManager, openCategoryManager } from './dialogs/managers.ts';
import { openUsualIngredientsManager } from './dialogs/usual-ingredients.ts';
import { reportError, reloadAfterGone } from './errors.ts';
import { openSendListDialog } from './dialogs/send.ts';
import { openPantryTransfer } from './dialogs/pantry-transfer.ts';
import { toggleShoppingItem, deleteItemUndoable } from './item-actions.ts';

// Ein Riegel pro Liste (#2509-Review, Should change), nicht pro Element: das
// Ueberlaufmenue wird bei jedem Oeffnen neu gezeichnet, ein zweiter Klick nach
// dem Schliessen und erneuten Oeffnen traefe also ein neues Element, an dem
// nichts von der laufenden Anfrage stuende. Die bis zu 8 Sekunden, die
// `send-webhook` braucht, sind sonst ohne jede Rueckmeldung, und ein erneuter
// Klick in der Zwischenzeit sendet ein zweites Mal.
const sendingWebhookListIds = new Set<number>();

export function wireListContentEvents(container: HTMLElement) {
  // Delegations-Wurzel ist der Modul-Root, nicht #list-content: die Aktionen der
  // Liste (rename-list, import-meals, manage-categories, delete-list) stehen im
  // Überlaufmenü der Chip-Leiste und liegen damit außerhalb des Inhalts.
  // .shopping-page ist der nächste gemeinsame Vorfahre und wird - genau wie
  // #list-content vorher - pro render() genau einmal erzeugt, womit die
  // Einmal-Bindung unten weiter gilt.
  const root = container.querySelector<HTMLElement>('.shopping-page');
  if (!root) return;

  // Die Klick-Delegation nur EINMAL anhängen. renderListContent ersetzt lediglich
  // die Kinder (replaceChildren), nicht das Element selbst - würde der Listener
  // bei jedem switchList/rename erneut gebunden, feuerte ein Toggle-Klick
  // mehrfach und höbe sich auf (Issue #398).
  // Positionierung und Schließen der Überlaufmenüs. Idempotent, hängt an
  // derselben stabilen Wurzel wie die Klick-Delegation.
  installPopoverMenus(root);

  if (root.dataset.eventsWired) return;
  root.dataset.eventsWired = 'true';

  root.addEventListener('click', async (e) => {
    // ---- Kategorie auf-/zuklappen (#1039) ----
    // Eigener, frueher Zweig statt eines weiteren [data-action]-Falls: die
    // uebrigen Aktionen loesen serverseitige Aenderungen aus, dieser hier
    // toggelt nur lokal sichtbares DOM - kein `await`, kein try/catch noetig.
    const catToggle = (e.target as HTMLElement).closest<HTMLElement>('[data-category-toggle]');
    if (catToggle) {
      toggleCategoryCollapse(catToggle);
      return;
    }
    // ---- Laden-Gruppe auf-/zuklappen (#2825): ebenfalls lokal.
    const shopToggle = (e.target as HTMLElement).closest<HTMLElement>('[data-shop-toggle]');
    if (shopToggle) {
      toggleShopGroupCollapse(shopToggle);
      return;
    }
    // ---- Laden-Filter (#2825): Geraetezustand je Mitglied und Liste.
    const shopFilterBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-shop-filter]');
    if (shopFilterBtn) {
      const raw = shopFilterBtn.dataset.shopFilter;
      state.shopFilter = raw === 'none' ? 'none' : raw === 'all' ? 'all' : Number(raw);
      saveShopFilter(state.currentUserId, state.activeListId, state.shopFilter);
      shopState.laneBreak = { listId: null, key: null };
      updateItemsList(container);
      return;
    }
    // ---- Gruppierung „Nach Gang" / „Nach Laden" (#2825): Geraetezustand je Mitglied und Liste.
    const groupModeBtn = (e.target as HTMLElement).closest<HTMLElement>('[data-group-mode]');
    if (groupModeBtn) {
      const mode = groupModeBtn.dataset.groupMode === 'shop' ? 'shop' : 'aisle';
      if (mode !== state.groupMode) {
        state.groupMode = mode;
        saveGroupMode(state.currentUserId, state.activeListId, mode);
        shopState.laneBreak = { listId: null, key: null };
        updateItemsList(container);
      }
      return;
    }
    // ---- Abschnitt „Abgehakt" auf-/zuklappen (#1816): ebenso nur lokal, und
    // deshalb auch bei `read` offen.
    const tickedToggle = (e.target as HTMLElement).closest<HTMLElement>('[data-ticked-toggle]');
    if (tickedToggle) {
      toggleTickedSection(tickedToggle);
      return;
    }

    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!target) {
      // Der Zeilenklick hakt ab - bei `read` gibt es nichts abzuhaken.
      if (readOnly()) return;
      if (shouldIgnoreShoppingRowToggle(e.target)) return;
      const row = (e.target as HTMLElement).closest<HTMLElement>('.shopping-item');
      if (!row) return;
      const toggle = row.querySelector<HTMLElement>('[data-action="toggle-item"]');
      if (!toggle) return;
      await toggleShoppingItem(Number(row.dataset.itemId), Number(toggle.dataset.checked), container);
      return;
    }
    const action = target.dataset.action;

    // Der eine Riegel fuer alle Aktionen darunter (siehe READ_SAFE_ACTIONS):
    // das Markup nimmt die Affordanz, diese Zeile den Effekt eines Knotens,
    // der trotzdem stehen geblieben ist.
    if (readOnlyBlocks(action)) return;

    // ---- Artikel abhaken ----
    if (action === 'toggle-item') {
      const id      = Number(target.dataset.id);
      const checked = Number(target.dataset.checked);
      await toggleShoppingItem(id, checked, container);
    }

    // ---- Artikel-Details (URL/Notiz) bearbeiten ----
    if (action === 'item-details') {
      openItemDetails(Number(target.dataset.id), container);
    }

    // ---- Artikel löschen (mit Undo, 5s Fenster) ----
    if (action === 'delete-item') {
      deleteItemUndoable(Number(target.dataset.id), container);
    }

    // ---- Kategorien verwalten ----
    if (action === 'manage-categories') {
      openCategoryManager(container);
    }

    // ---- Laeden verwalten (#1003) ----
    if (action === 'manage-stores') {
      openStoreManager(container);
    }

    // ---- Usually-at-home ingredients (#3792) ----
    if (action === 'manage-usual-ingredients') {
      openUsualIngredientsManager(container);
    }

    // ---- Sortiermodus am Finger (R23, D13) ----
    if (action === 'sort-mode') {
      shopState.sortingMode = !shopState.sortingMode;
      container.querySelector<HTMLElement>('.shopping-page')?.classList.toggle('is-sorting', shopState.sortingMode);
      renderTabs(container);
    }

    if (action === 'import-meals') {
      openMealPlanImport(container);
    }

    // ---- Abgehakt-Gruppe des Werkzeugmenues (R16): dieselben Handler wie
    // die Sammel-Pille. Die Rueckfrage vor dem Sammel-Loeschen bleibt
    // (Critique 2026-08-13, P0) - hier als Dialog, weil ein Menue keine
    // zweite Stufe in sich traegt.
    if (action === 'checked-to-pantry') {
      if (pantryTransferOffered()) await openPantryTransfer(container);
    }

    if (action === 'clear-checked') {
      const count = state.items.filter((i) => checkedOf(i)).length;
      if (!count) return;
      // Ohne `danger`: das Loeschen ist fuenf Sekunden lang ruecknehmbar,
      // der Dialog droht also mit nichts Unwiederbringlichem.
      const confirmed = await confirmModal(
        t('shopping.clearCheckedConfirm', { count }),
        { confirmLabel: t('common.delete') },
      );
      if (confirmed) clearCheckedUndoable(container);
    }

    if (action === 'send-list') {
      await openSendListDialog(container);
    }

    if (action === 'send-webhook') {
      const listId = state.activeListId;
      if (listId == null) return;
      if (sendingWebhookListIds.has(listId)) return;
      sendingWebhookListIds.add(listId);
      try {
        const result = await api.post(`/shopping/${listId}/send-webhook`, {});
        showToast(t('shopping.sendWebhookSent', { count: result.data?.items ?? 0 }), 'default');
      } catch (err: any) {
        // `err.data`, NICHT `err.body` (Review zu #2502): ApiError legt die
        // Antwort unter `data` ab (public/api.js). Ueber `body` gelesen war der
        // Grund immer undefined, und "nichts offen" wie "nicht eingerichtet"
        // bekamen beide den allgemeinen Satz. Gleiche Form wie der
        // Mail-Versand oben.
        const byReason: Record<string, string> = {
          nothing_open: 'shopping.sendListEmpty',
          shopping_webhook_unconfigured: 'shopping.sendWebhookUnconfigured',
          shopping_webhook_private_network: 'shopping.sendWebhookPrivateNetwork',
        };
        showToast(t(byReason[err.data?.reason] ?? 'shopping.sendWebhookError'), 'warning');
      } finally {
        sendingWebhookListIds.delete(listId);
      }
    }

    // ---- Liste duplizieren (#1103) ----
    if (action === 'duplicate-list') {
      await openDuplicateListDialog(container);
    }

    // ---- Liste umbenennen ----
    if (action === 'rename-list') {
      const newName = await promptModal(t('shopping.renameListPrompt'), state.activeList?.name ?? '');
      if (!newName || newName === state.activeList?.name) return;
      try {
        const data = await api.put(`/shopping/${state.activeListId}`, { name: newName });
        const idx  = state.lists.findIndex((l) => l.id === state.activeListId);
        if (idx >= 0) state.lists[idx].name = data.data.name;
        state.activeList = data.data;
        renderTabs(container);
        renderListContent(container);
        wireListContentEvents(container);
        refocusAfterRender();
      } catch (err) {
        reportError(err, container);
      }
    }

    // ---- Liste löschen (deleteActiveList) ----
    if (action === 'delete-list') {
      await deleteActiveList(container);
    }
  });
}

// ---- Liste löschen ----
//
// Der Sicherheitsgradient war invertiert (Critique 2026-07-30, P2): ein
// einzelner Artikel hatte Undo und keine Rückfrage, die ganze Liste des
// Haushalts hatte eine Rückfrage und kein Undo - und die Rückfrage nannte nicht
// einmal, wie viel sie vernichtet („Liste \"Weekly Shop\" und alle Artikel
// löschen?" - wie viele?).
//
// Jetzt BEIDES, und in dieser Reihenfolge: die Rückfrage nennt die Artikelzahl,
// danach läuft der Commit über dieselbe 5s-Rücknahme wie jede andere Löschung im
// Modul. Redundant ist das nicht - eine Rückfrage schützt vor dem Fehlgriff, ein
// Undo vor dem falschen Entschluss, und hier hängen die Artikel eines ganzen
// Haushalts dran.
async function deleteActiveList(container: HTMLElement) {
  const deletedListId = state.activeListId;
  const snapshot = {
    list: state.activeList ? { ...state.activeList } : null,
    listEntry: state.lists.find((l) => l.id === deletedListId),
    items: state.items.map((i) => ({ ...i })),
    index: state.lists.findIndex((l) => l.id === deletedListId),
  };
  // Bei 0 Artikeln eine eigene Fassung: „und 0 Artikel löschen?" ist zwar
  // richtig, liest sich aber wie ein Fehler.
  const confirmed = await confirmModal(
    state.items.length
      ? t('shopping.deleteListConfirm', { name: state.activeList?.name ?? '', count: state.items.length })
      : t('shopping.deleteListConfirmEmpty', { name: state.activeList?.name ?? '' }),
    { danger: true, confirmLabel: t('common.delete'), detail: t('shopping.deleteListConfirmDetail') },
  );
  if (!confirmed) return;

  // Optimistisch aus der Leiste nehmen und auf die Nachbarliste wechseln.
  state.lists = state.lists.filter((l) => l.id !== deletedListId);
  state.activeListId = state.lists[0]?.id ?? null;
  if (state.activeListId) {
    await switchList(state.activeListId, container);
    refocusAfterRender();
  } else {
    clearItems();
    state.activeList = null;
    renderTabs(container);
    renderListContent(container);
    wireListContentEvents(container);
  }

  scheduleUndoableDelete({
    message: t('shopping.deletedListToast'),
    commit: async ({ keepalive }) => {
      let alreadyGone = false;
      try {
        await api.delete(`/shopping/${deletedListId}`, { keepalive });
      } catch (err) {
        // JEMAND ANDERES HAT DIE LISTE SCHON GELOESCHT: das Ziel ist
        // erreicht, also gilt das als Erfolg wie beim Artikel
        // (`isAlreadyDeleted`) - kein Toast, und `restore` holt die Liste
        // nicht fuer einen Augenblick zurueck. Alles andere ist ein Fehler.
        alreadyGone = isAlreadyDeleted(err, 'shopping_list_not_found');
        if (!alreadyGone) throw err;
      }
      // Erst wenn das Loeschen wirklich feststeht (Undo-Fenster verstrichen):
      // ein rueckgaengig gemachtes Loeschen soll den Klapp-Zustand behalten.
      // BEIDE Eintraege der Liste (#1929): der Abschnitt "Abgehakt" merkt
      // sich seit #1816 einen zweiten, und der blieb fuer immer liegen.
      try {
        localStorage.removeItem(collapsedCategoriesStorageKey(state.currentUserId, deletedListId));
        localStorage.removeItem(tickedOpenStorageKey(state.currentUserId, deletedListId));
        localStorage.removeItem(shopFilterStorageKey(state.currentUserId, deletedListId));
        localStorage.removeItem(groupModeStorageKey(state.currentUserId, deletedListId));
      } catch { /* Privatmodus/Quota - unschaedlich, die Zeile war ohnehin verwaist */ }
      // Der Stand der Seite war veraltet, also holt sie den frischen -
      // still. Nicht beim Verlassen der Seite (`keepalive`): da zeichnet
      // niemand mehr.
      if (alreadyGone && !keepalive) reloadAfterGone(container);
    },
    restore: async (err) => {
      // Der Server hat nichts gelöscht (der Commit war aufgeschoben) - die Liste
      // muss also nur zurück in den State und an ihren alten Platz in der Leiste.
      if (snapshot.listEntry) {
        state.lists.splice(Math.max(0, snapshot.index), 0, snapshot.listEntry);
      }
      state.activeListId = deletedListId;
      state.activeList = snapshot.list;
      state.items = snapshot.items;
      renderTabs(container);
      renderListContent(container);
      wireListContentEvents(container);
      if (err) reportError(err, container, 'common.unknownError');
    },
  });
}
