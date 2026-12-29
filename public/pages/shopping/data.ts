/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { clearBulkPill } from '/utils/bulk-pill.ts';
import { showToast } from '/utils/toast-show.ts';
import { shopState, shopHooks, state } from './state.ts';
import { intents, pendingRemovals, settledAt, _appliedLoad, beginLoad, endLoad, removalHides, clearItems, checkedOf, settleIntents } from './sync.ts';
import { loadTickedOpen, loadCollapsedCategories, loadShopFilter, sanitizeShopFilter, loadGroupMode } from './storage.ts';
import { renderTabs } from './views/tabs.ts';
import { resetPillMachine } from './bulk.ts';
import { renderListContent } from './views/list.ts';
import { resetPlacementHold, updateItemsList } from './views/placement.ts';
import type { ShoppingItem } from './types.ts';

export function updateListCounter(listId: number | null | undefined, totalDelta: number, checkedDelta: number) {
  const list = state.lists.find((l) => l.id === listId);
  if (list) {
    list.item_total   = (list.item_total   || 0) + totalDelta;
    list.item_checked = (list.item_checked || 0) + checkedDelta;
  }
}

/**
 * Der Artikel steht jetzt auf einer anderen Liste (#1700): er verlaesst den
 * Bestand der Liste, von der er kam, beide Zaehler in den Reitern folgen, und
 * eine Meldung sagt, wohin er gegangen ist - die Zeile ist ja einfach weg.
 *
 * `fromListId` kommt vom Oeffnen des Dialogs: waehrend er offen war, kann der
 * Zettel gewechselt worden sein, und dann gehoert `state.items` einer anderen
 * Liste. Der Zaehler der Herkunft zieht ab, was die Zeile GEZEIGT hat - eine
 * noch offene Abhak-Absicht ist damit abgegolten, wie beim Loeschen.
 */
export function itemMovedAway(container: HTMLElement, moved: ShoppingItem, fromListId: number) {
  const before = state.items.find((i) => i.id === moved.id);
  const shownChecked = before ? Boolean(checkedOf(before)) : Boolean(moved.is_checked);
  // DIE ABSICHT GEHT MIT DEM ARTIKEL. Sie haengt an der Liste, von der er kam
  // (`intent.listId`), und nur eine Ladeantwort DIESER Liste kann sie erfuellen
  // (`settleIntents`) - dort steht er aber nie wieder. Bliebe sie liegen,
  // ueberlagerte sie den Artikel auf seiner neuen Liste fuer immer: jemand
  // nimmt den Haken zurueck, und dieses Geraet zeigt ihn weiter abgehakt. Ihre
  // Buchung ist mit dem Abzug der ANZEIGE unten abgegolten.
  intents.delete(moved.id);

  updateListCounter(fromListId, -1, shownChecked ? -1 : 0);
  updateListCounter(moved.list_id, 1, moved.is_checked ? 1 : 0);
  if (before && state.activeListId === fromListId) {
    state.items = state.items.filter((i) => i.id !== moved.id);
    updateItemsList(container);
  }
  renderTabs(container);

  const target = state.lists.find((l) => l.id === moved.list_id);
  showToast(t('shopping.itemMovedToast', { name: moved.name, list: target?.name ?? '' }), 'info');

  // DIE BUCHUNG OBEN IST EINE ANNAHME, DER SERVER DIE WAHRHEIT. Landet eine
  // Live-Auffrischung zwischen dem Schreiben des Umzugs und seiner Antwort,
  // traegt `state.lists` die Zaehler von NACH dem Umzug schon, und die beiden
  // Abzuege oben zaehlen ihn ein zweites Mal - der Feed laedt danach nicht
  // mehr nach, er hat die Aenderung ja gesehen. Die Listenantwort enthaelt
  // keine Artikel, an ihr laesst sich also nicht ablesen, ob sie den Umzug
  // schon traegt. Deshalb wird nachgelesen: diese Antwort beginnt nach dem
  // Umzug und ersetzt jede fruehere (`loadLists`).
  return refreshListCounters(container);
}

/**
 * Die Zaehler der Reiter vom Server nachlesen, still: scheitert es, bleibt der
 * letzte Stand stehen (dieselbe Regel wie `refreshFromFeed`).
 */
async function refreshListCounters(container: HTMLElement) {
  const previous = state.lists;
  await loadLists();
  if (state.listsError) {
    state.listsError = null;
    state.lists = previous;
    return;
  }
  renderTabs(container);
}

// --------------------------------------------------------
// API-Aktionen
// --------------------------------------------------------

export async function loadLists() {
  // In der Ladeordnung, weil die Schwebe der Loeschungen wissen muss, ob diese
  // Antwort vor oder nach einem DELETE begonnen hat (siehe `pendingRemovals`).
  const startedAt = beginLoad();
  try {
    const data   = await api.get('/shopping');
    // EINE AELTERE ANTWORT ERSETZT KEINE JUENGERE. Zwei Listenantworten koennen
    // sich ueberholen (eine Live-Auffrischung und das Nachladen nach einem
    // Umzug, #1700): die frueher begonnene hat den Server frueher gelesen und
    // truege die Zaehler von vor dem Umzug nach - und sie blieben, weil die
    // Quittung den Feed schon vorgerueckt hat. Dieselbe Regel wie
    // `_appliedLoad` bei den Artikeln.
    if (startedAt < shopState._appliedListsLoad) return;
    shopState._appliedListsLoad = startedAt;
    state.lists  = data.data ?? [];
    // Der Zaehler im Reiter zeigt, was die Zeilen zeigen: ein Artikel im
    // Undo-Fenster ist fuer den Server noch da, fuer die Anzeige nicht mehr
    // (`pendingRemovals`) - sonst zaehlte die Auffrischung ihn wieder mit, und
    // das Zuruecknehmen buchte ihn ein zweites Mal dazu. Dasselbe fuer eine
    // Antwort, die vor dem DELETE losging: der Server zaehlte ihn da noch.
    for (const entry of pendingRemovals.values()) {
      if (removalHides(entry, startedAt)) updateListCounter(entry.listId, -1, entry.checked ? -1 : 0);
    }
    state.listsError = null;
  } catch (err) {
    // Auch eine GESCHEITERTE aeltere Antwort ersetzt keine juengere: ihr
    // Fehler sagt nichts mehr ueber den Stand, den die Seite schon zeigt.
    if (startedAt < shopState._appliedListsLoad) return;
    // Und sie ist selbst die juengste: eine noch aeltere Antwort, die erst
    // danach eintrifft, traegt einen Stand von davor und kommt nicht mehr zum Zug.
    shopState._appliedListsLoad = startedAt;
    console.error('[Shopping] loadLists Fehler:', err);
    state.lists = [];
    // Fehler statt Toast: der Toast verging, während darunter „Keine Listen ·
    // [Neue Liste erstellen]" stehen blieb - bei 31 vorhandenen Artikeln
    // (Critique P0, 2026-07-30).
    state.listsError = err;
  } finally {
    endLoad(startedAt);
  }
}

export async function loadCategories({ keepOnError = false } = {}) {
  try {
    const data       = await api.get('/shopping/categories');
    state.categories = data.data ?? [];
  } catch {
    // `keepOnError`: ein stilles Nachladen behaelt den letzten Stand, statt
    // aus einem Netzfehler "es gibt keine" zu machen (`reloadAfterGone`).
    if (!keepOnError) state.categories = [];
  }
}

/* Laeden und Waehrung fuer das Preisfeld (#1003).
 *
 * Beide Ausfaelle sind still und harmlos: ohne Laeden bleibt die Auswahl leer
 * (der Preis laesst sich trotzdem eintragen), ohne Waehrung gilt EUR. Ein
 * Einkaufszettel, der wegen eines Nebenfeldes gar nicht aufgeht, waere der
 * schlechtere Tausch. */
//
// NEBENEINANDER, NICHT NACHEINANDER (Critique R22, D22): die Waehrung wartete
// auf die Laeden, obwohl sie nichts von ihnen braucht - eine ganze Runde mehr
// vor den Artikeln (400 ms Latenz: Artikel erst nach 2,1 s).
export async function loadStores({ keepOnError = false } = {}) {
  const [stores, prefs] = await Promise.allSettled([api.get('/shopping/stores'), api.get('/preferences')]);
  if (stores.status === 'fulfilled') {
    state.stores = stores.value.data ?? [];
    state.shopFilter = sanitizeShopFilter(state.shopFilter, state.stores);
  } else if (!keepOnError) {
    state.stores = [];
    state.shopFilter = sanitizeShopFilter(state.shopFilter, state.stores);
  }
  if (prefs.status === 'fulfilled') state.currency = prefs.value.data?.currency ?? 'EUR';
}

/**
 * DIE ARTIKEL LAUFEN MIT DER LISTE LOS, WENN IHRE ID SCHON BEKANNT IST
 * (Critique R22, D22). Der Aufbau wartete auf `/shopping`, um die erste Liste
 * zu kennen, und fragte erst dann nach ihren Artikeln - eine Runde mehr als
 * die Aufgaben. Bekannt ist die Id aus `?list=`, aus dem letzten Besuch in
 * dieser Sitzung oder, nach einem Neuladen, aus dem Merker des Geraets
 * (`firstListStorageKey`). Die Anfrage beginnt in der Ladeordnung wie jede
 * andere (`beginLoad`); `loadItems` nimmt sie, wenn die Liste die gewaehlte
 * ist, sonst laeuft sie ins Leere und schliesst nur ihre Nummer ab
 * (`dropItemsPrefetch`). Die Wahl der Liste selbst aendert sich nicht.
 */
const FIRST_LIST_VERSION = 1;

export function firstListStorageKey(userId: number | null) {
  return `yuvomi:shopping:firstList:v${FIRST_LIST_VERSION}:${userId ?? 'anon'}`;
}

function rememberedFirstList(userId: number | null) {
  try {
    return parseInt(localStorage.getItem(firstListStorageKey(userId))!, 10) || null;
  } catch {
    return null;
  }
}

function rememberFirstList(userId: number | null, listId: number) {
  try {
    if (listId) localStorage.setItem(firstListStorageKey(userId), String(listId));
    else localStorage.removeItem(firstListStorageKey(userId));
  } catch { /* Privatmodus: dann eben eine Runde mehr */ }
}

function prefetchItems(listId: number) {
  if (!listId) return null;
  const startedAt = beginLoad();
  const response = api.getWithSource(`/shopping/${listId}/items`);
  // Wer sie nie abholt, soll keine unbehandelte Ablehnung hinterlassen.
  response.catch(() => {});
  return { listId, startedAt, response };
}

function dropItemsPrefetch(prefetched: any) {
  if (!prefetched) return;
  const done = () => endLoad(prefetched.startedAt);
  prefetched.response.then(done, done);
}

/**
 * Holt die Laeden nach, wenn ein Artikel einen nennt, den dieses Geraet nicht
 * kennt (#2825, auf einem anderen angelegt): ohne seine Zeile fehlten Label,
 * Chip und Gruppe. Sagt, ob frische Laeden da sind.
 */
async function loadUnknownStores() {
  const before = state.stores;
  const known = new Set(before.map((st) => st.id));
  if (!state.items.some((i) => i.planned_store_id != null && !known.has(i.planned_store_id))) return false;
  await loadStores({ keepOnError: true });
  return state.stores !== before;
}

/** `storesLater`: der Aufrufer zeichnet zuerst und holt unbekannte Laeden selbst nach. */
export async function loadItems(listId: number | null, { prefetched = null, storesLater = false }: { prefetched?: ReturnType<typeof prefetchItems>; storesLater?: boolean } = {}) {
  const own = prefetched?.listId === listId ? prefetched : null;
  const startedAt = own ? own.startedAt : beginLoad();
  // try/finally um den ganzen Rundlauf: die Ladeordnung schliesst ihn ab, ob
  // er angewandt, verworfen oder gescheitert ist (siehe `endLoad`).
  try {
    // `getWithSource`, weil dieser Pfad in der Offline-Whitelist des Service
    // Workers steht (`API_CACHE_WHITELIST` in sw.js): faellt das Netz aus, kommt
    // die zuletzt gecachte Antwort mit Status 200 zurueck, und die ist von einer
    // frischen sonst nicht zu unterscheiden.
    const { data, fromCache } = await (own ? own.response : api.getWithSource(`/shopping/${listId}/items`));
    // Ein Rundlauf kann von einem Listenwechsel ueberholt werden. Alle sechs
    // Aufrufer laden die GERADE aktive Liste - `switchList` setzt
    // `state.activeListId` sogar vor dem Warten -, die Antworten kommen aber in
    // beliebiger Reihenfolge zurueck. Wer nicht mehr die aktive Liste ist, darf
    // den globalen Stand nicht mehr anfassen: sonst stuenden die Artikel der
    // alten Liste unter dem neuen Reiter, und die naechste Bearbeitung traefe
    // die falschen. Das Fenster ist seit #1066 breiter geworden, weil die
    // Auffrischung des Kategorie-Managers laeuft, waehrend die Seite wieder
    // bedienbar ist.
    if (state.activeListId !== listId) return;
    // Wer aelter ist als das, was schon steht, fasst den Stand nicht mehr an.
    // Die Wache darueber deckt das nicht ab: dieselbe Liste, zwei Rundlaeufe.
    // Nur eine netzfrische Antwort setzt die Marke - bei wackligem Netz scheitert
    // die spaeter begonnene Anfrage oft zuerst und wird aus dem Cache bedient.
    if (startedAt < (_appliedLoad.get(listId!) ?? 0)) return;
    // EINE GECACHTE ANTWORT ERSETZT KEINEN FRISCHEREN STAND. Sie ist beliebig
    // alt; steht fuer diese Liste schon etwas Netzfrisches, waere sie ein
    // Rueckschritt - offline gehoert der zuletzt bekannte Stand auf den Schirm,
    // nicht ein aelterer. Nur wenn noch gar nichts geladen wurde, ist sie das
    // Beste, was es gibt.
    // ... aber nur, wenn `state.items` diese Liste ueberhaupt zeigt. Gehoert der
    // Bestand einer anderen, ist die gecachte Antwort das Beste, was es gibt -
    // und allemal besser als die Artikel der falschen Liste.
    if (fromCache && _appliedLoad.has(listId!) && shopState._itemsListId === listId) return;
    if (!fromCache) _appliedLoad.set(listId!, startedAt);

    // `state.items` traegt NUR den Serverstand - die Absichten liegen daneben und
    // ueberlagern beim Zeichnen. Deshalb wird hier nichts aufgetragen; es faellt
    // nur, was die Antwort erfuellt hat.
    // EIN BESTAETIGTER ARTIKEL WIRD VON EINER AELTEREN ANTWORT NICHT
    // ZURUECKGEDREHT. Die Antwort selbst bleibt gueltig - ihre uebrigen Artikel,
    // die Liste und die Kategorien werden gebraucht -, nur der eine Wert, von
    // dem wir sicher wissen, dass er juenger ist, bleibt stehen.
    const vorherige = new Map(state.items.map((i) => [i.id, i]));
    // EIN LOKAL GELOESCHTER ARTIKEL KOMMT NICHT ZURUECK, solange sein Undo-Fenster
    // laeuft: der Server hat ihn noch, die Anzeige nicht mehr (`pendingRemovals`).
    // Nur so ist der Bestand nach einer Auffrischung "Serverstand ohne die
    // schwebenden Loeschungen" - und die Quittung des spaeteren DELETE stimmt.
    // Und auch nicht aus einer Antwort, die VOR dem DELETE losging und erst
    // danach eintrifft: sie hat den Server gelesen, als er den Artikel noch hatte.
    const frisch = (data.data ?? []).filter((i: ShoppingItem) => {
      const entry = pendingRemovals.get(i.id);
      return !entry || !removalHides(entry, startedAt);
    });
    for (const item of frisch) {
      const bestaetigt = settledAt.get(item.id);
      if (bestaetigt != null && bestaetigt >= startedAt) {
        const alt = vorherige.get(item.id);
        if (alt) item.is_checked = alt.is_checked;
      }
    }
    state.items = frisch;
    shopState._itemsListId = listId;
    settleIntents(state.items, listId!, { fromCache, startedAt });
    state.activeList = data.list ?? null;
    // Dem Feed sagen, welchen Stand die Seite jetzt haelt: die Antwort traegt
    // die Laufnummer, zu der ihre Artikel gehoeren. Auch eine gecachte - sie
    // IST der Stand, den die Seite zeigt, und liegt er unter der Laufnummer,
    // ist das Nachladen bei der naechsten Abfrage genau richtig.
    shopState._liveFeed?.hold(listId, data.version);
    // Kategorien aus API-Antwort übernehmen wenn vorhanden (immer aktuell)
    if (data.categories?.length) state.categories = data.categories;
  } finally {
    endLoad(startedAt);
  }
  // Hier, weil jeder Weg zu frischen Artikeln hier durchgeht. Nach `endLoad`:
  // die Ladeordnung gehoert den Artikeln, nicht den Laeden.
  if (!storesLater) await loadUnknownStores();
}

export async function switchList(listId: number, container: HTMLElement) {
  // Die Pille gehoert zur Teilmenge EINER Liste (dieselbe Regel wie beim
  // Seitenwechsel in shell/router/render-page.ts) - eine laufende Frist der alten Liste darf die
  // neue nicht treffen (#1039).
  resetPillMachine();
  clearBulkPill();
  // Die Pause gehoert den Zeilen der alten Liste (#1816).
  resetPlacementHold();
  // Eine andere Liste verteilt ihre Spalten neu (Spaltenumbruch, freezeLanes).
  shopState.laneBreak = { listId: null, key: null };
  state.activeListId = listId;
  state.collapsedCategories = loadCollapsedCategories(state.currentUserId, listId);
  state.collapsedShops = new Set();
  const storedShopFilter = loadShopFilter(state.currentUserId, listId);
  state.shopFilter = sanitizeShopFilter(storedShopFilter, state.stores);
  state.groupMode = loadGroupMode(state.currentUserId, listId);
  state.tickedOpen = loadTickedOpen(state.currentUserId, listId);
  renderTabs(container);
  // Lade-Feedback beim Listenwechsel: dimmt den alten Inhalt (CSS), meldet
  // Screenreadern „busy" — bis renderListContent den neuen Inhalt setzt.
  container.querySelector<HTMLElement>('#list-content')?.setAttribute('aria-busy', 'true');
  // Der gemerkte Filter kann einen Laden nennen, den ein anderes Geraet seither
  // geloescht hat (#4148): oben wird er noch gegen den alten `state.stores`
  // geprueft, und der geloeschte Laden "besteht" die Pruefung trotzdem, weil
  // dieses Geraet ihn lokal noch kennt. Nur eine frische Ladenliste deckt das
  // auf - parallel zu den Artikeln angefragt, damit der Wechsel nicht
  // zusaetzlich wartet. `loadStores` sanitisiert `state.shopFilter` selbst
  // erneut, sobald sie eintrifft.
  const storesRefresh = typeof storedShopFilter === 'number' ? loadStores({ keepOnError: true }) : null;
  // Inzwischen weitergewechselt: Fehlerstand und Zeichnen gehoeren dem juengeren Wechsel.
  try {
    await loadItems(listId, { storesLater: true });
    if (state.activeListId !== listId) return;
    state.itemsError = null;
  } catch (err) {
    if (state.activeListId !== listId) return;
    console.error('[Shopping] loadItems Fehler:', err);
    clearItems();
    state.activeList = state.lists.find((l) => l.id === listId) ?? null;
    state.itemsError = err;
  }
  if (storesRefresh) await storesRefresh;
  if (state.activeListId !== listId) return;
  renderListContent(container);
  shopHooks.wireListContentEvents!(container);
  // Erst die Zeilen, dann ein unbekannter Laden - und ohne darauf zu warten: das
  // Loeschen einer Liste merkt sein DELETE erst nach diesem Wechsel vor.
  loadUnknownStores().then((fresh) => {
    if (fresh && container.isConnected && state.activeListId === listId && shopState._itemsListId === listId) {
      shopHooks.updateItemsList!(container);
    }
  }).catch((err) => console.warn('[Shopping] Laeden nachladen fehlgeschlagen:', err));
}
/**
 * Die Daten des Seitenaufbaus: Kategorien, Laeden samt Waehrung und Listen
 * nebeneinander, die Artikel der gewaehlten Liste - und, wenn deren Id schon
 * bekannt ist, ebenfalls gleich mit (`prefetchItems`). Eigene Funktion, damit
 * die Reihenfolge der Anfragen ohne Seitenaufbau pruefbar ist
 * (test:shopping-gone-reload, R22).
 */
export async function loadPageData() {
  state.itemsError = null;
  try {
    // loadCategories() und loadLists() fangen selbst; der äußere catch ist das
    // Netz für alles Unerwartete und bildet es auf denselben Fehlerzustand ab,
    // statt die Ausnahme in den globalen Fehlerbildschirm laufen zu lassen.
    const listParam = parseInt(new URLSearchParams(window.location.search).get('list')!, 10) || null;
    const prefetched = prefetchItems(listParam ?? state.lists[0]?.id ?? rememberedFirstList(state.currentUserId));
    await Promise.all([loadCategories(), loadStores(), loadLists()]);
    if (!state.listsError) rememberFirstList(state.currentUserId, state.lists[0]?.id);
    if (!state.listsError && state.lists.length) {
      const target = listParam && state.lists.find((l) => l.id === listParam);
      state.activeListId = target ? target.id : state.lists[0].id;
      state.collapsedCategories = loadCollapsedCategories(state.currentUserId, state.activeListId);
      state.collapsedShops = new Set();
      state.shopFilter = sanitizeShopFilter(loadShopFilter(state.currentUserId, state.activeListId), state.stores);
      state.groupMode = loadGroupMode(state.currentUserId, state.activeListId);
      state.tickedOpen = loadTickedOpen(state.currentUserId, state.activeListId);
      if (prefetched?.listId !== state.activeListId) dropItemsPrefetch(prefetched);
      try {
        await loadItems(state.activeListId, { prefetched });
      } catch (err) {
        console.error('[Shopping] loadItems Fehler:', err);
        clearItems();
        state.activeList = state.lists.find((l) => l.id === state.activeListId) ?? null;
        state.itemsError = err;
      }
    } else {
      dropItemsPrefetch(prefetched);
    }
  } catch (err) {
    console.error('[Shopping] Ladefehler:', err);
    state.listsError = err;
  }
}
