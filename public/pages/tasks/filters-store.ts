/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { todayKey } from '/shared/date.ts';
import { accountKey } from '/utils/account-storage.ts';
import { taskHooks, state, RECENT_FILTERS_KEY, RECENT_FILTERS_MAX, ASSIGNED_TO_ME_KEY, GROUP_MODE_KEY, GROUP_MODES, ROUTINE_SORT_KEY, ROUTINE_SORTS } from './state.ts';
import { actingAsDisplay } from './access.ts';
import type { Task, TaskFilters } from './types.ts';

/**
 * `?due=today` in der Adresse? Andere Werte kennt die Seite (noch) nicht und
 * laesst sie still fallen, statt eine leere Liste zu zeigen.
 */
export function dueTodayFromSearch(search: string) {
  return new URLSearchParams(search || '').get('due') === 'today';
}

/**
 * „Bis heute faellig" an- oder ausschalten - der EINE Weg fuer beide Einstiege,
 * die Adresse beim Betreten und den Schalter im Blatt. Beim Einschalten weitet
 * der Statusfilter sich vom Standard „Offen" auf „Offen" + „In Bearbeitung":
 * die Heute-Liste der Uebersicht zeigt begonnene Aufgaben mit, und der Link
 * verspricht genau diese Zeilen. Die zwei Chips stehen sichtbar im Blatt, die
 * Zahl am Knopf zaehlt sie - nichts wird still umgestellt. Einen vom Nutzer
 * gesetzten Statusfilter laesst der Filter stehen. Beim Ausschalten nimmt er
 * nur die EIGENE Weitung zurueck, und nur, solange niemand den Status seither
 * geaendert hat.
 *
 * Vorher weitete nur die Adresse; der Schalter im Blatt filterte bloss die
 * geladene Liste. Derselbe Filter zeigte dann je Einstieg andere Zeilen, und
 * ein Neuladen der geschriebenen Adresse vergroesserte die Liste (Review R11).
 * Nachladen muss der Aufrufer: der Seitenaufbau laedt ohnehin gleich danach.
 */
export function setDueToday(on: boolean) {
  state.dueToday = !!on;
  const status = state.filters.status;
  if (state.dueToday) {
    if (status.length === 1 && status[0] === 'open') {
      state.filters.status = ['open', 'in_progress'];
      state.dueTodayWidened = true;
    }
    // Sonst bleibt die Marke, wie sie ist: aus dem Aus-Zustand kommend ist sie
    // schon false, und ein zweites Einschalten ueber einer eigenen Weitung
    // (erneuter Besuch mit ?due=today) behaelt sie.
    return;
  }
  if (state.dueTodayWidened && status.length === 2 && status[0] === 'open' && status[1] === 'in_progress') {
    state.filters.status = ['open'];
  }
  state.dueTodayWidened = false;
}

/** Die Adresse beim Betreten lesen - ueber denselben Weg wie das Blatt. */
export function applyDueTodayFromAddress(search: string) {
  setDueToday(dueTodayFromSearch(search));
}

/**
 * Offen und bis heute faellig - UEBERFAELLIGES eingeschlossen, wie die
 * Heute-Liste der Uebersicht, auf die der Link verweist, und wie „Heute" in
 * Apples Erinnerungen. Der Tag kommt aus `todayKey()` (Haushaltszone), der
 * Vergleich ist ein reiner Schluesselvergleich YYYY-MM-DD.
 */
export function isDueByToday(task: Task, today: string = todayKey()) {
  return task.status !== 'done' && !!task.due_date && String(task.due_date).slice(0, 10) <= today;
}

/**
 * Den Filter in die Adresse schreiben bzw. herausnehmen - per replaceState,
 * wie der Budget-Reiter: ein Filter ist kein Ort, zu dem „Zurueck" einzeln
 * fuehren soll. `path` im State, weil der Router ihn bei popstate liest.
 */
export function writeDueTodayToUrl(on: boolean) {
  const loc = globalThis.location;
  const hist = globalThis.history;
  if (!loc || typeof hist?.replaceState !== 'function') return;
  const params = new URLSearchParams(loc.search || '');
  if (on) params.set('due', 'today');
  else params.delete('due');
  const search = params.toString() ? `?${params}` : '';
  if (search === (loc.search || '')) return;
  const path = `${loc.pathname}${search}${loc.hash || ''}`;
  hist.replaceState({ ...(hist.state ?? {}), path }, '', path);
}

/**
 * Der Ersteller-Filter, so weit er WIRKT (#2451): nur bei eingeschalteter
 * Einstellung. Sonst steht keine Ersteller-Gruppe im Blatt - ein Filter, der
 * vor dem Ausschalten gesetzt wurde, engte die Liste sonst unsichtbar ein,
 * ohne "Alle"-Chip als Weg zurueck.
 * @returns {number | null}
 */
export function activeCreatorFilter() {
  return state.showCreator ? state.filters.creator : null;
}

// Die Gruppierung gehoert wie die Ansicht (`yuvomi-tasks-view`) dem Geraet, nicht
// dem Konto (D#2397). Ein unbekannter Wert faellt auf den Standard zurueck.
export function restoreGroupMode() {
  let saved: string | null = null;
  try { saved = localStorage.getItem(GROUP_MODE_KEY); } catch {}
  state.groupMode = GROUP_MODES.includes(saved as string) ? saved! : 'category';
}

export function setGroupMode(container: HTMLElement, mode: string) {
  state.groupMode = mode;
  try { localStorage.setItem(GROUP_MODE_KEY, mode); } catch {}
  taskHooks.renderTaskList!(container);
}

export function restoreRoutineSort() {
  let saved: string | null = null;
  try { saved = localStorage.getItem(ROUTINE_SORT_KEY); } catch {}
  state.routineSort = ROUTINE_SORTS.includes(saved as string) ? saved! : 'due';
}

export function setRoutineSort(container: HTMLElement, mode: string) {
  state.routineSort = ROUTINE_SORTS.includes(mode) ? mode : 'due';
  try { localStorage.setItem(ROUTINE_SORT_KEY, state.routineSort); } catch {}
  taskHooks.renderTaskList!(container);
}

// „Mir zugewiesen" ist ein Schnellzugriff auf den assigned_to-Filter mit der
// eigenen User-ID. Wird je Konto gemerkt und beim Laden aus dem gespeicherten
// assigned_to-Wert (== eigene ID) abgeleitet, damit Panel-Auswahl und Chip synchron bleiben.
export function isAssignedToMe() {
  return state.currentUserId != null && hasFilter('assigned_to', state.currentUserId);
}

/**
 * „Mir zugewiesen" je Konto wiederherstellen (setzt assigned_to auf die eigene ID).
 *
 * NICHT AM WANDTABLETT (#1808): dort hiesse „mir" das Display-Konto - die Liste
 * bliebe leer.
 */
export function restoreAssignedToMe() {
  if (actingAsDisplay()) return;
  try {
    const key = accountKey(ASSIGNED_TO_ME_KEY, state.currentUserId);
    if (key && localStorage.getItem(key) === '1') {
      if (!hasFilter('assigned_to', state.currentUserId)) {
        state.filters.assigned_to = [...state.filters.assigned_to, String(state.currentUserId)];
      }
    }
  } catch {}
}

export function persistAssignedToMe() {
  // Am Display nie schreiben: der Filter ist dort nie gesetzt.
  if (actingAsDisplay()) return;
  const key = accountKey(ASSIGNED_TO_ME_KEY, state.currentUserId);
  if (!key) return;
  try { localStorage.setItem(key, isAssignedToMe() ? '1' : '0'); } catch {}
}

/** Ist dieser Tag gerade gefiltert? Schreibweise zählt dabei nicht. */
export function hasTagFilter(tag: string) {
  const key = String(tag).toLowerCase();
  return state.filters.tags.some((active) => active.toLowerCase() === key);
}

/**
 * Tag im Filter an- oder abwählen. Mehrere Tags engen UND-verknüpft ein, also
 * fügt ein Klick hinzu statt zu ersetzen.
 */
export async function toggleTagFilter(tag: string, container: HTMLElement) {
  const key = String(tag).toLowerCase();
  state.filters.tags = hasTagFilter(tag)
    ? state.filters.tags.filter((active) => active.toLowerCase() !== key)
    : [...state.filters.tags, tag];
  if (state.filters.tags.length) saveRecentFilter(state.filters);
  taskHooks.renderFilters!(container);
  await taskHooks.loadTasks!(container);
}

/**
 * Ein gespeichertes Filter-Set auf die aktuelle Form bringen.
 *
 * Einzelne Strings stammen aus Einträgen, die vor der jeweiligen Mehrfachauswahl
 * im localStorage gelandet sind - `tag` vor der Tag-Auswahl, `status`,
 * `priority` und `assigned_to` vor #671. Ohne die Umschreibung wären das dort
 * keine Arrays, und der erste `.includes` darauf risse die Seite auf, für Werte,
 * die niemand mehr absichtlich gesetzt hat.
 */
export function normalizeFilterSet(f: Record<string, any> = {}): TaskFilters {
  const { creator } = /** @type {{ creator?: number | string | null }} */ (f);
  const asList = (value: any) => (Array.isArray(value) ? value : (value ? [value] : [])).filter(Boolean).map(String);
  return {
    status:      asList(f.status),
    priority:    asList(f.priority),
    assigned_to: asList(f.assigned_to),
    category:    asList(f.category),
    tags:        asList(Array.isArray(f.tags) ? f.tags : (f.tag ? [f.tag] : [])),
    synced_list: asList(f.synced_list),
    creator:     creator ? Number(creator) : null,
  };
}

/** Ist dieser Wert in der Achse gerade gewählt? */
export function hasFilter(key: string, value: unknown) {
  return ((state.filters as Record<string, Array<number | string>>)[key] || []).includes(String(value));
}

/**
 * Wert einer ODER-Achse an- oder abwählen. Ein Klick ergänzt, statt zu
 * ersetzen - sonst bliebe es bei einem Wert pro Reihe (#671).
 */
export async function toggleValueFilter(key: string, value: unknown, container: HTMLElement) {
  const current = (state.filters as Record<string, Array<number | string>>)[key] || [];
  const next = String(value);
  (state.filters as Record<string, Array<number | string>>)[key] = current.includes(next)
    ? current.filter((v) => v !== next)
    : [...current, next];
  if ((state.filters as Record<string, Array<number | string>>)[key].length) saveRecentFilter(state.filters);
  taskHooks.renderFilters!(container);
  await taskHooks.loadTasks!(container);
}

/**
 * Die gemerkten Sets, wie sie im Speicher STEHEN - ohne Veraltungsfilter.
 *
 * Getrennt von `getRecentFilters()`, weil `saveRecentFilter()` sonst die
 * gefilterte Fassung zurueckschriebe: das waere Bereinigen beim Schreiben durch
 * die Hintertuer, und ein einmal unvollstaendiger Referenzbestand (Ladefehler,
 * noch nicht geladene Tags) haette die Chips fuer immer entfernt.
 */
export function storedRecentFilters(): TaskFilters[] {
  const key = accountKey(RECENT_FILTERS_KEY, state.currentUserId);
  if (!key) return [];
  try {
    return JSON.parse(localStorage.getItem(key) ?? '[]').map(normalizeFilterSet);
  } catch { return []; }
}

/**
 * Die gemerkten Sets, wie sie ANGEBOTEN werden duerfen.
 *
 * Was ein Set nennt, kann verschwinden, nachdem es gespeichert wurde: eine
 * geloeschte Kategorie, ein umbenannter oder zusammengefuehrter Tag, ein
 * entferntes Haushaltsmitglied. Bliebe der Wert im Chip, brachte ein Klick ihn
 * in `state.filters` zurueck, die Liste filterte auf etwas, das es nicht mehr
 * gibt - dauerhaft leer, und ein Neuladen aenderte nichts, weil der Wert im
 * localStorage steht.
 *
 * Lesend statt beim Schreiben (#984, read-side transformation): so gilt die
 * Regel an EINER Stelle und stimmt nach jeder Auffrischung von selbst, auch
 * wenn die Aenderung in einem anderen Tab oder auf einem anderen Geraet
 * passiert ist. Der Speicher bleibt unangetastet - eine wieder angelegte
 * Kategorie bringt ihr Chip mit.
 *
 * Status und Prioritaet stehen bewusst nicht drin: das sind feste Konstanten
 * dieser Datei, sie koennen nicht veralten.
 */
export function getRecentFilters(): TaskFilters[] {
  // Ersteller nur bei eingeschalteter Einstellung (#2451): sonst nennte der
  // Chip ihn und setzte einen Filter, den keine Gruppe im Blatt zeigt. Lesend
  // wie der Rest hier - der Speicher behaelt ihn fuer das Wiedereinschalten.
  const sets = state.showCreator
    ? storedRecentFilters()
    : storedRecentFilters().map((f) => ({ ...f, creator: null }));
  // Nach einem Ladefehler stehen `users`, `categories` und `allTags` auf `[]`
  // (siehe den catch-Zweig in render()). „Leer" hiesse dann „gibt es nicht",
  // und ein Serverfehler naehme dem Nutzer seine gemerkten Filter weg - genau
  // die Verwechslung aus dem Leer-Zweig, die der Ladefehler-Zustand behebt.
  //
  // Und ebenso wenig gegen Referenzlisten, die nicht nachweislich frisch sind -
  // aus dem Offline-Cache oder von einer fehlgeschlagenen Auffrischung: die
  // koennen beliebig alt sein. Vor dem Cache-Zeitpunkt angelegte Werte fehlten dort und
  // versteckten ein gueltiges Chip; danach geloeschte staenden noch drin und
  // boeten weiter einen toten an. Offline gilt dasselbe wie beim Ladefehler -
  // nichts wegnehmen, was jemand gespeichert hat.
  if (state.loadError) return sets;

  // JE ACHSE: eine Liste, die gerade nicht nachweislich frisch ist, beschneidet
  // nicht - die beiden anderen schon. `null` heisst hier „kein Urteil".
  const stale = state.metaStale;
  const knownCategories = stale.categories ? null : new Set(state.categories.map((c) => c.key));
  const knownTags       = stale.tags       ? null : new Set(state.allTags.map((entry) => entry.tag.toLowerCase()));
  const knownLists      = stale.syncedLists ? null : new Set(state.syncedLists.map((list) => String(list.id)));
  const knownUsers      = stale.users      ? null : new Set(state.users.map((u) => String(u.id)));
  // Ersteller bleibt ein Ersteller, auch wenn das Mitglied deaktiviert wurde -
  // `/tasks/meta/options` nennt nur AKTIVE Mitglieder, aber die Aufgaben eines
  // deaktivierten Erstellers stehen weiter mit seiner `created_by`. Dieselbe
  // geladene Liste, aus der die Chips selbst ihre Namen ziehen, zaehlt deshalb
  // mit: nur wer dort GAR NICHT auftaucht, UND kein aktives Mitglied ist, ist
  // wirklich geloescht (Codex-Review zu #2451).
  const knownCreators = new Set(
    state.tasks.map((t) => t.created_by).filter(Boolean).map(String),
  );

  const beschnitten = sets
    .map((f) => ({
      ...f,
      assigned_to: knownUsers ? f.assigned_to.filter((id) => knownUsers.has(String(id))) : f.assigned_to,
      category:    knownCategories ? f.category.filter((key) => knownCategories.has(key)) : f.category,
      // Tag-Vergleich kleingeschrieben, wie ueberall sonst in dieser Datei
      // (`hasTagFilter`): der Server behaelt die Schreibweise des Anlegens.
      tags:        knownTags ? f.tags.filter((tag) => knownTags.has(String(tag).toLowerCase())) : f.tags,
      synced_list: knownLists ? f.synced_list?.filter((id) => knownLists.has(id)) : f.synced_list,
      creator:     knownUsers && f.creator != null
        && !knownUsers.has(String(f.creator)) && !knownCreators.has(String(f.creator))
        ? null : f.creator,
    }))
    // Ein Set, von dem nichts uebrig bleibt, ist kein Chip mehr. Es bliebe
    // sonst als leere Pille stehen und setzte beim Klick alle Filter zurueck.
    .filter((f) => f.status.length || f.priority.length || f.assigned_to.length
      || f.category.length || f.tags.length || f.synced_list?.length || f.creator);

  // Und was nach dem Beschneiden gleich AUSSIEHT, ist auch gleich: „Offen +
  // Garten" faellt mit „Offen" zusammen, sobald es Garten nicht mehr gibt.
  // Zwei sicht- und verhaltensgleiche Pillen nebeneinander sind keine Auswahl.
  // `saveRecentFilter` kann die Dublette nicht verdraengen - es vergleicht die
  // UNGEFILTERTEN Schluessel, und die gehen ja gerade noch auseinander.
  // Entdoppelt wird deshalb die ANSICHT, nicht der Speicher: kommt Garten
  // zurueck, sind es wieder zwei verschiedene Sets.
  const gesehen = new Set();
  return beschnitten.filter((f) => {
    const key = recentFilterKey(f);
    if (gesehen.has(key)) return false;
    gesehen.add(key);
    return true;
  });
}

/**
 * Kennung eines Filter-Sets.
 *
 * Jede Achse gehört mit allen ihren Werten hinein: sonst verdrängte
 * „Offen + Garten" den Eintrag „Offen + Haus", weil beide auf dieselbe Kennung
 * fielen - seit #671 gilt dasselbe für zwei Prioritäten statt einer.
 *
 * EINE Formel für zwei Verwendungen: `saveRecentFilter` verdrängt damit den
 * gleichen Eintrag im Speicher, `getRecentFilters` entdoppelt damit die
 * Ansicht. Zwei Kopien davon liefen genau dann auseinander, wenn eine neue
 * Achse dazukommt - und dann still.
 */
function recentFilterKey(f: TaskFilters) {
  // STRUKTURELL KODIERT, NICHT MIT TRENNZEICHEN VERKETTET.
  //
  // Hier stand `join(',')` INNERHALB einer Achse, und das Komma darf in einem
  // Wert vorkommen: `normalizeTags` splittet nur eine STRING-Eingabe an
  // Kommas, ein Array-Element behaelt seines (`normalizeTags(['a,b'])` ->
  // `['a,b']`), und die Route nimmt Arrays. Damit ergaben der eine Tag `a,b`
  // und die zwei Tags `a` und `b` denselben Schluessel: `getRecentFilters`
  // verbarg den einen Chip als Dublette, und `saveRecentFilter` verdraengte
  // beim Speichern den jeweils anderen.
  //
  // Das `join('|')` DARUEBER war dagegen in Ordnung, auch wenn ein Tag ein
  // `|` tragen darf: die Achsenzahl ist fest, also bleibt jede Position
  // eindeutig. Eine Probe dafuer stand hier kurz und wurde wieder entfernt -
  // sie blieb gruen, wenn man den alten Trenner zuruecknahm, und maass damit
  // nichts. Ersetzt wird er trotzdem mit, weil eine Formel mit zwei Regeln
  // schwerer zu halten ist als eine ohne.
  //
  // Der Server hat dieselbe Frage schon beantwortet und begruendet
  // (`tagsKey` in server/utils/task-tags.js trennt mit U+0000, "weil ein Tag
  // Leerzeichen enthalten darf"). JSON braucht die Frage gar nicht erst zu
  // stellen: es kodiert die Achsen als Struktur, also kann kein Wert seinen
  // eigenen Trenner tragen. Der Schluessel wird bei jedem Aufruf neu gerechnet
  // und nirgends gespeichert - die geaenderte Form braucht keine Migration.
  const axis = (values: Array<number | string>) => [...values].map((v) => String(v).toLowerCase()).sort();
  // Ersteller ist eine Achse mit einem Wert statt mehreren (#2451) - kein
  // `axis()` noetig, aber mit in der Struktur, sonst faellt "Offen + von Max"
  // mit "Offen" zusammen.
  return JSON.stringify([...[f.status, f.priority, f.assigned_to, f.category, f.tags, f.synced_list ?? []].map(axis), f.creator ?? null]);
}

export function saveRecentFilter(filters: TaskFilters) {
  const set = normalizeFilterSet(filters);
  if (!set.status.length && !set.priority.length && !set.assigned_to.length && !set.category.length && !set.tags.length && !set.synced_list?.length && !set.creator) return;
  const key = recentFilterKey(set);
  const recent = storedRecentFilters().filter((f) => recentFilterKey(f) !== key);
  recent.unshift(set);
  const storageKey = accountKey(RECENT_FILTERS_KEY, state.currentUserId);
  if (!storageKey) return;
  try { localStorage.setItem(storageKey, JSON.stringify(recent.slice(0, RECENT_FILTERS_MAX))); } catch {}
}
