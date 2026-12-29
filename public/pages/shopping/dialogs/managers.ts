/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { t } from '/i18n.js';
import { openModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { categoryLabel } from '/utils/shopping-categories.ts';
import '/components/category-manager/index.ts';
import { navigate } from '/shell/navigation.ts';
import { shopHooks, state } from '../state.ts';
import { readOnly } from '../access.ts';
import { renderListContent } from '../views/list.ts';
import { updateItemsList } from '../views/placement.ts';
import { loadCategories, loadStores, loadItems } from '../data.ts';
import type { ShoppingItem } from '../types.ts';

// Hier stand `wireRenameKeydown`: eine Bindung, die „Enter" auf dem Listen-Titel
// in einen Klick übersetzte. Sie war nötig, weil der Titel ein `<span
// role="button" tabindex="0">` war - ein nachgebauter Knopf, dem der Browser
// keine Tastaturbedienung schenkt. Umbenennen ist jetzt ein echter `<button>` im
// Überlaufmenü und braucht dafür keine Zeile JS.

// --------------------------------------------------------
// Kategorie-Verwaltung (kanonischer Ort, früher in Settings)
// --------------------------------------------------------

/**
 * Öffnet den Kategorie-Manager in einem Modal. Reagiert auf
 * `category-manager-changed`, um den lokalen State und die aktive Liste
 * zu aktualisieren. Schließen navigiert zurück nach /shopping (Query entfernen).
 * @param {Element} container Seiten-Container
 * @param {object}  [opts]
 * @param {boolean} [opts.fromDeepLink] true, wenn via ?manage=categories geöffnet
 */
/**
 * Laeden verwalten (#1003) - derselbe Manager wie fuer die Kategorien.
 *
 * Eine eigene Komponente waere die zweite Bauart fuer dieselbe Sache: eine
 * kurze, benannte Liste anlegen, umbenennen, loeschen. Der Manager kann das
 * bereits und braucht nur einen anderen `basePath`; deshalb hat der Server oben
 * ein PUT bekommen, das die Form spricht, die diese Komponente erwartet.
 *
 * Er haengt im Listenmenue und nicht im Artikel-Dialog: das geteilte Modal
 * kennt kein Stacking, ein Manager ueber dem Formular raeumte es weg. Angelegt
 * wird ein Laden deshalb beim Speichern des Artikels (siehe Combobox oben),
 * umbenannt und geloescht hier.
 * @param {Element} container Seiten-Container
 */
export function openStoreManager(container: HTMLElement) {
  if (readOnly()) return;
  // Die Arbeit haengt am Ereignis, nicht am Schliessen: `confirmOverModal`
  // raeumt beim Loeschen das Modal darunter gleich mit ab, das
  // `category-manager-changed` kommt also erst DANACH. Ein in onClose
  // ausgewerteter Merker stuende hier auf false, und `state.stores` boete
  // weiter einen Laden an, den es nicht mehr gibt - die naechste Speicherung
  // liefe in die 400-Antwort des Servers (gemessen 08.09.).
  const onChanged = async () => {
    await Promise.all([loadStores(), loadItems(state.activeListId)]);
    updateItemsList(container);
  };

  openModal({
    title: t('shopping.manageStores'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      if (!manager) return;
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/shopping/stores',
        titleKey: 'shopping.manageStores',
        hintKey: 'shopping.storesHint',
        // Der Standard liest "Neue Kategorie" - in einem Dialog mit dem Titel
        // "Laeden verwalten" waere das derselbe Bruch wie beim Vorrat.
        addPlaceholderKey: 'shopping.addStore',
        // Frage UND Folgentext: der Standard fragte "Kategorie ... loeschen?"
        // in einem Dialog, der "Laeden verwalten" heisst. Der Fremdschluessel
        // steht ausserdem auf SET NULL, nicht auf einer Ersatzzuordnung wie bei
        // den Kategorien dieses Moduls.
        deleteConfirmKey: 'shopping.storeDeleteConfirm',
        deleteDetailKey: 'shopping.storeDeleteConfirmDetail',
        // Und was danach kommt (#1929): der Toast sagte "Kategorie geloescht",
        // der Loeschknopf hiess "Kategorie Rewe loeschen". Alle vier Texte, die
        // im Verwalter das Ding beim Namen nennen.
        addedKey: 'shopping.storeAdded',
        renamedKey: 'shopping.storeRenamed',
        deletedKey: 'shopping.storeDeleted',
        deleteNamedKey: 'shopping.storeDeleteNamed',
        // Nie der Satz des Servers (#1909): bekannter Fall oder der allgemeine.
        errorFallbackKey: 'common.errorGeneric',
        // Einen Laden loeschen, den jemand anderes schon geloescht hat: erledigt,
        // kein Fehler - wie beim Artikel (`isAlreadyDeleted`).
        alreadyDeletedReason: 'shopping_store_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet: gemessen kommt das
    // Ereignis des Loeschens erst, wenn das Element schon aus dem Dokument ist
    // (confirmOverModal raeumt das Modal darunter mit ab, api.delete laeuft
    // danach weiter). Wer beim Schliessen abmeldet, verpasst genau die
    // Aenderung, die state.stores veralten laesst - und der Artikel-Dialog boete
    // danach einen Laden an, den der Server nicht mehr kennt (400 beim
    // Speichern). Das Element entsteht je Oeffnen neu und wird mit dem Overlay
    // verworfen; der Listener geht mit ihm.
  });
}

export async function openCategoryManager(container: HTMLElement, { fromDeepLink = false } = {}) {
  // Regel 7: der Aufrufer versteckt den Ausloeser, die Komponente fragt nicht.
  if (readOnly()) return;
  // Kein `await import('/components/modal/index.ts')` mehr: das Modul ist oben schon
  // geladen, und das Warten darauf war nur ein Fenster, in dem der Nutzer einen
  // anderen Dialog oeffnen konnte, den dieser dann verdraengte (#1997).

  // Die geteilte Komponente (Audit F-15) dispatcht ohne Detail — der lokale
  // State wird nach jeder Mutation frisch vom Server geladen.
  //
  // Und wie beim Laden-Manager oben haengt die Auffrischung am Ereignis, nicht
  // am Schliessen: beim Loeschen raeumt `confirmOverModal` das Modal darunter
  // ab, bevor `api.delete` laeuft. Ein in onClose ausgewerteter `changed`-Merker
  // stuende genau dann auf false, und die sichtbare Liste behielte ihre
  // Gruppierung nach einer Kategorie, die es nicht mehr gibt.
  //
  // Und es reichen NICHT die Kategorien allein. Anders als Aufgaben, Kontakte
  // und Budget, die ueber einen stabilen `key` zeigen, steht die Kategorie im
  // Einkauf als NAME in `shopping_items.category` - der Server schreibt also in
  // die Artikelzeilen: Umbenennen per `UPDATE shopping_items SET category = ?`,
  // Loeschen weist sie der naechsten Kategorie zu. `loadCategories()` fasst
  // `state.items` nicht an, und `groupItemsByCategory` liest den Namen von dort;
  // die Zeilen landeten sonst unter der alten Ueberschrift am Listenende.
  const onCategoriesChanged = async () => {
    // Die Seite kann unter diesem Handler weggezogen sein. Kommt der Manager
    // aus dem Deep-Link `?manage=categories`, navigiert onClose sofort auf
    // /shopping - und weil diese Seite kein `update()` anbietet, baut der Router
    // sie ganz neu auf (`content.replaceChildren(...)` plus frisches
    // `render()`). Beim Loeschen laeuft dieser Handler erst DANACH: `container`
    // waere ein abgehaengter Knoten, und der neue Aufbau hat ohnehin schon
    // frisch geladen. Dieselbe Regel wie bei der Sammelaktions-Pille (#1039).
    if (!container.isConnected) return;
    await loadCategories();
    const listId = state.activeListId;
    if (listId) {
      try {
        await loadItems(listId);
        // Hat der Nutzer waehrenddessen die Liste gewechselt, gehoert das
        // Rendern `switchList` - `loadItems` hat den Stand oben schon
        // unangetastet gelassen.
        if (state.activeListId !== listId) return;
        state.itemsError = null;
      } catch (err) {
        // Ohne dieses catch bliebe eine unbeobachtete Rejection zurueck:
        // `_notifyChanged()` dispatcht synchron und sieht die Promise dieses
        // Listeners nie. Der Server hat die Artikel dann schon umgeschrieben,
        // und die Liste zeigte stillschweigend den alten Stand weiter - hier
        // stattdessen die Fehlerkarte mit Wiederholung, wie bei `switchList`.
        console.error('[Shopping] loadItems Fehler:', err);
        // Auch der Fehlerfall gehoert der Liste, fuer die geladen wurde: sonst
        // leerte ein Fehler der alten Liste die Artikel der neuen.
        if (state.activeListId !== listId) return;
        state.items      = [];
        state.itemsError = err;
      }
    }
    if (state.activeList) {
      renderListContent(container);
      shopHooks.wireListContentEvents!(container);
    }
    refocusAfterRender();
  };

  openModal({
    title: t('shopping.manageCategories'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      if (!manager) return;
      manager.addEventListener('category-manager-changed', onCategoriesChanged);
      manager.configure({
        basePath: '/shopping/categories',
        iconFallback: 'tag',
        // Die Reihenfolge als Zahlen (#2810), wie Vorrat und Inventar.
        numericKeys: true,
        labelResolver: (item: ShoppingItem) => categoryLabel(item.name),
        titleKey: 'shopping.manageCategories',
        hintKey: 'settings.shoppingCategoriesHint',
        // Anders als Budget/Tasks/Kontakte loescht der Einkauf auch belegte
        // Kategorien und schiebt die Artikel auf die naechste Kategorie.
        deleteDetailKey: 'shopping.categoryDeleteConfirmDetail',
        // Nie der Satz des Servers (#1909): bekannter Fall oder der allgemeine.
        errorFallbackKey: 'common.errorGeneric',
        // Eine Kategorie loeschen, die jemand anderes schon geloescht hat: erledigt,
        // kein Fehler - wie beim Artikel (`isAlreadyDeleted`).
        alreadyDeletedReason: 'shopping_category_not_found',
      });
    },
    // onClose traegt nur noch, was wirklich am Schliessen haengt. Kein
    // Listener-Abmelden: das liefe vor dem Loeschen, und das Element entsteht
    // je Oeffnen neu und geht mit dem Overlay.
    onClose: () => {
      // Deep-Link-Query entfernen, wenn der Manager über die URL geöffnet wurde.
      if (fromDeepLink && new URLSearchParams(window.location.search).has('manage')) {
        navigate('/shopping');
      }
    },
  });
}
