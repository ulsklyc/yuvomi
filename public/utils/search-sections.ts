/**
 * Modul: Trefferarten der globalen Suche (Client)
 * Zweck: EINE Liste, welche Trefferart des Endpunkts GET /api/v1/search in
 *        welcher Reihenfolge, unter welcher Ueberschrift und mit welchem Ziel
 *        erscheint, dazu die Befehlspalette (Orte, Anlege-Aktionen, Markierung
 *        der Fundstelle; Abschnitt unten). Vorher standen die Sektionen als acht Einzelaufrufe
 *        im Router und die Kacheln als zweite, von Hand gepflegte Liste
 *        daneben; die Kacheln kannten die Entsorgung nicht, obwohl die Suche
 *        sie seit #1063 durchsuchte.
 * Abhaengigkeiten: keine - Uebersetzung und Datumsformat kommen als Helfer
 *        herein, damit test:search-permissions die Liste gegen die Antwort des
 *        Servers pruefen kann (dieselben Schluessel, keiner zu viel oder zu
 *        wenig).
 *
 * Ein Ziel ohne `?open=` fuehrt auf die Modulseite: Dokumente, Vorrat und
 * Budget kennen keinen Tiefenlink auf einen einzelnen Eintrag. Geburtstage
 * kennen ihn seit #1821 (`/birthdays?open=<id>`: Spalte oder Leseblatt).
 */

type SearchItem = {
  id?: string | number | null;
  title?: string;
  start_datetime?: string | null;
  all_day?: boolean | number | null;
  birthday_name?: string | null;
  birthday_event_kind?: string | null;
  list_id?: string | number | null;
  dosage_text?: string | null;
  brand?: string | null;
  model?: string | null;
  expires_on?: string | null;
  performed_at?: string | null;
  date?: string | null;
  archived_at?: string | null;
  due_date?: string | null;
  [key: string]: unknown;
};
type SearchFormat = {
  dateText?: (value: string) => string;
  formatTime?: (value: string) => string;
  activityLabel?: (item: SearchItem) => string;
  dateKey?: (value: string) => string;
  eventTitle?: (item: SearchItem) => string;
  archivedText?: () => string;
};
/**
 * @property bucket    Schluessel in der Antwort des Servers
 * @property labelKey  Ueberschrift (i18n)
 * @property module    Navigations-Modul: Siegel, Kachel, Sichtbarkeit
 */
type SearchSection = {
  bucket: string;
  labelKey: string;
  module: string;
  route: (item: SearchItem, fmt?: SearchFormat) => string;
  label?: (item: SearchItem, fmt?: SearchFormat) => string;
  meta?: (item: SearchItem, fmt: SearchFormat) => string;
};
type DateMetaField = 'expires_on' | 'performed_at' | 'date';
type NewAction = { module: string; route: string; labelKey: string };
type PaletteItem = {
  label?: string;
  route?: string;
  module?: string;
  icon?: string;
  context?: string;
  /** Another word for the target ("Stundenplan"): it finds the row, and the row then shows it. */
  alias?: string;
  verb?: string;
  create?: boolean;
  prefillTitle?: string;
  run?: () => unknown;
};
type PaletteCommandsInput = {
  places?: PaletteItem[];
  settings?: PaletteItem[];
  actions?: PaletteItem[];
  commands?: PaletteItem[];
  cap?: number;
};
type MarkSegment = { text: string; mark: boolean };
type RecentEntry = { route: string; module: string };
type RecentEntryLike = { route?: string; module?: string; [key: string]: unknown };
type RecentReadStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };
type RecentClearStorage = { length: number; key(index: number): string | null; removeItem(key: string): void };
type RecentResolved = { label: string; context?: string };

const dateMeta = (field: DateMetaField) => (item: SearchItem, fmt: SearchFormat): string => (item[field] ? fmt.dateText!(item[field]!) : '');

// An archived task is still a hit (the list reaches it through its archive
// filter), so the line has to say what it is before it says when it was due.
const taskMeta = (item: SearchItem, fmt: SearchFormat): string => [
  item.archived_at ? fmt.archivedText!() : '',
  item.due_date ? fmt.dateText!(item.due_date) : '',
].filter(Boolean).join(' · ');

export const SEARCH_SECTIONS: ReadonlyArray<SearchSection> = Object.freeze([
  { bucket: 'tasks', labelKey: 'nav.tasks', module: 'tasks',
    route: (i) => `/tasks?open=${i.id}`, meta: taskMeta },
  { bucket: 'events', labelKey: 'nav.calendar', module: 'calendar',
    // DER LINK TRAEGT DEN TAG DES TREFFERS (#1607). Ohne ihn faellt der Kalender
    // auf den Start der Stammzeile zurueck - bei einem Geburtstag das
    // Geburtsjahr. Der Server liefert fuer eine Serie ihren naechsten Termin
    // (`eventSearchWindow`), und genau dessen Tag oeffnet der Link.
    route: (i, fmt) => {
      const day = i.start_datetime && fmt?.dateKey ? fmt.dateKey(i.start_datetime) : '';
      return day ? `/calendar?open=${i.id}&date=${day}` : `/calendar?open=${i.id}`;
    },
    // Ein Geburtstagstermin heisst in der Zeile "Birthday: <Name>" (#524); der
    // Server liefert `birthday_name`, und `fmt.eventTitle` uebersetzt ihn wie
    // Kalender und Uebersicht (R24, Critique G0 P1-1).
    label: (i, fmt) => (fmt?.eventTitle ? fmt.eventTitle(i) : i.title!),
    meta: (i, fmt) => (i.start_datetime
      ? `${fmt.dateText!(i.start_datetime)}${i.all_day ? '' : ` · ${fmt.formatTime!(i.start_datetime)}`}`
      : '') },
  { bucket: 'notes', labelKey: 'nav.notes', module: 'notes', route: (i) => `/notes?open=${i.id}` },
  { bucket: 'contacts', labelKey: 'nav.contacts', module: 'contacts', route: (i) => `/contacts?open=${i.id}` },
  { bucket: 'items', labelKey: 'nav.shopping', module: 'shopping',
    route: (i) => `/shopping?list=${i.list_id}&highlight=${i.id}` },
  { bucket: 'recipes', labelKey: 'nav.recipes', module: 'recipes', route: (i) => `/recipes?open=${i.id}` },
  { bucket: 'pantry', labelKey: 'nav.pantry', module: 'pantry', route: () => '/pantry', meta: dateMeta('expires_on') },
  { bucket: 'meds', labelKey: 'health.tabs.meds', module: 'health',
    route: () => '/health/meds', meta: (i) => i.dosage_text || '' },
  { bucket: 'activities', labelKey: 'health.tabs.activity', module: 'health',
    route: () => '/health/activity', label: (i, fmt) => fmt!.activityLabel!(i), meta: dateMeta('performed_at') },
  { bucket: 'documents', labelKey: 'nav.documents', module: 'documents', route: () => '/documents' },
  { bucket: 'inventory', labelKey: 'nav.inventory', module: 'inventory',
    route: (i) => `/inventory?open=${i.id}`, meta: (i) => [i.brand, i.model].filter(Boolean).join(' ') },
  { bucket: 'birthdays', labelKey: 'nav.birthdays', module: 'birthdays', route: (i) => `/birthdays?open=${i.id}` },
  { bucket: 'budget', labelKey: 'nav.budget', module: 'budget', route: () => '/budget?tab=budget', meta: dateMeta('date') },
  { bucket: 'waste', labelKey: 'nav.waste', module: 'waste', route: (i) => `/waste?type=${i.id}` },
]);

/**
 * Die durchsuchten Module: jedes einmal, in der Reihenfolge der Sektionen, und
 * nur die, die der Betrachter hat (`isAvailable(module)`). Bis 2026-09-28 waren
 * das auch die Kacheln im Leerzustand - denen fehlten damit Schichtplan,
 * Haushaltshilfe, Belohnungen und Mahlzeiten (keine Daten in der Suche). Die
 * Kacheln sind jetzt die sichtbaren Navigationsziele (shell/router/nav-items.ts).
 * @param isAvailable
 * @returns Navigations-Module
 */
export function searchScopeModules(isAvailable: (module: string) => boolean = () => true): string[] {
  return [...new Set(SEARCH_SECTIONS.map((s) => s.module))].filter((m) => isAvailable(m));
}

/** Alle Treffer einer Antwort gezaehlt - ueber die Liste, nicht ueber eine zweite Aufzaehlung. */
export function searchResultCount(data: Record<string, unknown>): number {
  return SEARCH_SECTIONS.reduce((sum, s) => sum + (Array.isArray(data?.[s.bucket]) ? (data[s.bucket] as unknown[]).length : 0), 0);
}

/* --------------------------------------------------------------------------
 * BEFEHLSPALETTE (Re-Critique 2026-09-28, A1 P2-1/P2-2)
 *
 * ⌘K war eine reine Datensuche, und der Hinweis darueber versprach "alle
 * Bereiche": "Schichtplan" ergab "Keine Ergebnisse", und die Kacheln kannten
 * vier Module nicht. Die Palette fuehrt jetzt zuerst zu ORTEN ("Gehe zu":
 * sichtbare Navigationsziele und Einstellungsblaetter), dann zu HANDLUNGEN
 * ("Neu anlegen": die Primaeraktion eines Moduls), und erst danach zu Daten.
 * Die Orte und Handlungen kennt der Client selbst; sie erscheinen ab dem
 * ersten Zeichen, die Daten ab zweien (Server).
 * -------------------------------------------------------------------------- */

/**
 * Die Module, deren Seite beim Betreten eine Anlege-Aktion als FAB traegt -
 * `labelKey` ist das Nomen, das der FAB angedockt zeigt (`newLabel.*`). Die
 * Palette oeffnet die Seite und loest ihren FAB aus (triggerPageFab), genau
 * wie der Kurzbefehl `n`. Nicht dabei sind die Kontext-FABs, deren Aktion dem
 * Tab folgt (Gesundheit, Haushaltshilfe, Schichtplan) - ihr Nomen staende auf
 * dem Einstiegs-Tab nicht fest.
 */
export const NEW_ACTIONS: ReadonlyArray<NewAction> = Object.freeze([
  { module: 'tasks', route: '/tasks', labelKey: 'newLabel.tasks' },
  { module: 'calendar', route: '/calendar', labelKey: 'newLabel.calendar' },
  { module: 'notes', route: '/notes', labelKey: 'newLabel.notes' },
  { module: 'shopping', route: '/shopping', labelKey: 'newLabel.shopping' },
  { module: 'meals', route: '/meals', labelKey: 'newLabel.meals' },
  { module: 'recipes', route: '/recipes', labelKey: 'newLabel.recipes' },
  { module: 'pantry', route: '/pantry', labelKey: 'newLabel.pantry' },
  { module: 'contacts', route: '/contacts', labelKey: 'newLabel.contacts' },
  { module: 'birthdays', route: '/birthdays', labelKey: 'newLabel.birthdays' },
  { module: 'documents', route: '/documents', labelKey: 'newLabel.documents' },
  { module: 'inventory', route: '/inventory', labelKey: 'newLabel.inventory' },
  { module: 'budget', route: '/budget', labelKey: 'newLabel.budget' },
  { module: 'waste', route: '/waste', labelKey: 'newLabel.waste' },
  { module: 'rewards', route: '/rewards', labelKey: 'newLabel.rewards' },
]);

/**
 * Die Faltung des Servers (services/search.js foldSearchText): klein, ohne
 * Akzente, ß -> ss. Je Zeichen, damit eine Fundstelle im gefalteten Text auf
 * den Originaltext zurueckfuehrt.
 */
function foldChar(ch: string): string {
  return ch.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ß/g, 'ss');
}

/** Die Woerter der Eingabe, gefaltet - wie der Server sie sieht. */
export function paletteTokens(query: string | null | undefined): string[] {
  return String(query ?? '')
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}_]+/gu, ''))
    .filter(Boolean)
    .map((w) => [...w].map(foldChar).join(''))
    .filter(Boolean);
}

/** Trifft die Eingabe diesen Text? Jedes Wort muss darin stehen (UND). */
export function paletteMatches(query: string, ...texts: Array<string | null | undefined>): boolean {
  const tokens = paletteTokens(query);
  if (!tokens.length) return false;
  const hay = [...texts.filter(Boolean).join(' ')].map(foldChar).join('');
  return tokens.every((tok) => hay.includes(tok));
}

/**
 * Zerlegt `text` in Stuecke, markiert, wo ein Suchwort steht - ueber dieselbe
 * Faltung wie der Server, also findet "muller" das "Müller" und markiert es im
 * Original. Ueberlappende Fundstellen verschmelzen.
 * @param text
 * @param query
 * @returns
 */
export function markSegments(text: string, query: string): MarkSegment[] {
  const source = String(text ?? '');
  const tokens = paletteTokens(query);
  if (!source || !tokens.length) return source ? [{ text: source, mark: false }] : [];
  let folded = '';
  const map: number[] = [];
  let offset = 0;
  for (const ch of source) {
    const f = foldChar(ch);
    for (let i = 0; i < f.length; i += 1) map.push(offset);
    folded += f;
    offset += ch.length;
  }
  map.push(offset);
  const ranges: Array<[number, number]> = [];
  for (const tok of tokens) {
    for (let at = folded.indexOf(tok); at >= 0; at = folded.indexOf(tok, at + 1)) {
      ranges.push([map[at], map[at + tok.length]]);
    }
  }
  if (!ranges.length) return [{ text: source, mark: false }];
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: number[][] = [ranges[0].slice()];
  for (const [from, to] of ranges.slice(1)) {
    const last = merged[merged.length - 1];
    if (from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const out: MarkSegment[] = [];
  let cursor = 0;
  for (const [from, to] of merged) {
    if (from > cursor) out.push({ text: source.slice(cursor, from), mark: false });
    out.push({ text: source.slice(from, to), mark: true });
    cursor = to;
  }
  if (cursor < source.length) out.push({ text: source.slice(cursor), mark: false });
  return out;
}

/**
 * Die Orte und Handlungen zu einer Eingabe - ohne Server, sofort.
 *
 * @param query
 * @param input
 * @param input.places
 *        sichtbare Navigationsziele (shell/router/nav-items.ts navItems)
 * @param [input.settings]
 *        Treffer aus der Einstellungssuche (settings/registry.ts searchSettings)
 * @param [input.actions]
 *        die Anlege-Aktionen, die der Betrachter ausfuehren darf
 * @param [input.commands]
 *        Befehle ohne eigene Seite - Hilfe, Tastenkombinationen, Neuigkeiten
 *        (R14, A1 P3-6: am Desktop lagen sie nur hinter dem Avatar). Sie
 *        stehen mit den Orten unter "Gehe zu", weil sie wie ein Ort an EINE
 *        Stelle fuehren; `run` statt `route`.
 * @param [input.cap=6] hoechstens so viele je Abschnitt
 * @returns
 */
/**
 * Wie gut `label` zur Eingabe passt - kleiner ist besser (R20, Re-Critique
 * 2026-10-17 A1 P2-4). Die Palette sortierte nach der Reihenfolge der
 * Navigation, und „ge" stellte „Belohnungen" (enthaelt „ge") vor
 * „Geburtstage" (beginnt damit). Wer tippt, tippt einen Anfang:
 *   0  der Name beginnt mit dem ersten Wort der Eingabe,
 *   1  ein Wort darin beginnt damit,
 *   2  es steht irgendwo darin.
 * Gleichstand behaelt die Reihenfolge der Navigation (Array.sort ist stabil).
 */
export function paletteRank(query: string, label: string | null | undefined): number {
  const [first] = paletteTokens(query);
  if (!first) return 2;
  const folded = [...String(label ?? '')].map(foldChar).join('');
  if (folded.startsWith(first)) return 0;
  return folded.split(/[^\p{L}\p{N}_]+/u).some((word) => word.startsWith(first)) ? 1 : 2;
}

const byRank = (query: string) => (a: PaletteItem, b: PaletteItem): number => paletteRank(query, a.label) - paletteRank(query, b.label);

/**
 * Trifft die Eingabe das Verb der Anlege-Befehle („Neu anlegen")? Nur, wenn
 * jedes Wort ein Wortanfang des Verbs ist und mindestens drei Zeichen hat.
 * Vorher reichte ein Teilstueck: „an" oder „ne" holte alle vierzehn Befehle
 * in die Palette, und die Datentreffer rutschten bei 1280x800 unter die Falz.
 */
function matchesVerb(query: string, verb: string | undefined): boolean {
  const tokens = paletteTokens(query);
  if (!verb || !tokens.length || tokens.some((tok) => tok.length < 3)) return false;
  const words = [...String(verb)].map(foldChar).join('').split(/[^\p{L}\p{N}_]+/u);
  return tokens.every((tok) => words.some((word) => word.startsWith(tok)));
}

/**
 * Unter drei Zeichen zaehlt fuer Orte und Einstellungen nur ein WORTANFANG
 * (R23, D14; Critique G0 S-P2-4). "Le" traf "Belohnungen", "Geburtstage
 * erstellen" und ein halbes Dutzend Einstellungen mitten im Wort und schob
 * die Datentreffer unter die Falz - wer zwei Buchstaben tippt, meint einen
 * Anfang ("Le" -> "Leo", "Lebensmittel"). Ab drei Zeichen gilt wieder jede
 * Fundstelle: "geld" findet "Taschengeld". Jedes Wort der Eingabe muss
 * einen Wortanfang treffen.
 */
export const PALETTE_INFIX_MIN = 3;

export function paletteMatchesPlace(query: string, label: string | null | undefined): boolean {
  const tokens = paletteTokens(query);
  if (!tokens.length) return false;
  if (tokens.join('').length >= PALETTE_INFIX_MIN) return paletteMatches(query, label);
  const words = [...String(label ?? '')].map(foldChar).join('').split(/[^\p{L}\p{N}_]+/u);
  return tokens.every((tok) => words.some((word) => word.startsWith(tok)));
}

/** The rows found by their name, or by their other word - which then stands beside the name as the reason. */
function hitsByName(query: string, items: PaletteItem[]): PaletteItem[] {
  return items.flatMap((item) => {
    if (paletteMatchesPlace(query, item.label)) return [item];
    if (!item.alias || !paletteMatchesPlace(query, item.alias)) return [];
    return [{ ...item, context: [item.context, item.alias].filter(Boolean).join(' · ') }];
  });
}

export function paletteCommands(query: string, { places = [], settings = [], actions = [], commands = [], cap = 6 }: PaletteCommandsInput = {}): { places: PaletteItem[]; actions: PaletteItem[] } {
  if (!paletteTokens(query).length) return { places: [], actions: [] };
  const hitPlaces = hitsByName(query, [...places, ...commands]).sort(byRank(query));
  // Nur Einstellungen, deren NAME passt: die Einstellungssuche trifft auch
  // Beschreibungen, und ein Treffer ohne sichtbaren Grund ("sch" -> "Budget")
  // ist genau das, was die Markierung abschaffen soll.
  const hitSettings = hitsByName(query, settings).sort(byRank(query))
    .slice(0, Math.max(0, cap - hitPlaces.length));
  const hitActions = actions
    .filter((a) => paletteMatches(query, a.label, a.context) || matchesVerb(query, a.verb))
    .sort(byRank(query));
  return {
    places: [...hitPlaces, ...hitSettings].sort(byRank(query)).slice(0, cap),
    actions: hitActions.slice(0, cap),
  };
}

/* ── Zuletzt geoeffnet (R19, Critique 2026-10-16, Alex) ──
 * ⌘K mit leerem Feld zeigte nur die Modul-Kacheln. Eine Palette ist fuer den
 * Wiederholer da: was man gerade geoeffnet hat, will man als Naechstes wieder
 * oeffnen (Raycast, Linear, Spotlight).
 *
 * GEMERKT WIRD NUR EIN ZIEL, NIE SEIN NAME (Sicherheits-Review R19). Die erste
 * Fassung legte Titel und Kontext von Datentreffern im localStorage ab -
 * Gesundheit, Dokumente, private Notizen - und die ueberlebten das Abmelden;
 * am geteilten Familien-Tablett oder Wand-Display las sie der Naechste. Jetzt
 * stehen dort nur `route` und `module`, und gemerkt werden nur ORTE (Ziele
 * der Navigation, Einstellungsblaetter), keine Datentreffer: deren Namen
 * liessen sich beim Anzeigen nicht frisch und mit Rechtepruefung holen, ohne
 * je Art eine eigene Abfrage. Den Namen ermittelt die Anzeige aus der
 * aktuellen Navigation bzw. den Einstellungsblaettern (`resolve` in
 * visibleRecent); was dort nicht mehr steht (abgeschaltet, kein Recht),
 * faellt weg. Und beim Abmelden gehen alle Listen (forgetAllRecent).
 *
 * Je Konto und Geraet, hoechstens RECENT_MAX Eintraege, der neueste zuerst,
 * je Ziel einmal. Der Speicher ist eine Zugabe: wirft er (Safari privat,
 * voll), bleibt die Liste leer, nichts bricht. */
export const RECENT_MAX = 5;
export const RECENT_KEY_PREFIX = 'yuvomi-palette-recent:';

/** Speicher-Schluessel je Konto - ein geteiltes Tablett mischt sonst Familien. */
export function recentStorageKey(userId: number | string | null | undefined): string {
  return `${RECENT_KEY_PREFIX}${userId ?? 'anon'}`;
}

/** Ein Eintrag ist brauchbar, wenn er ein Ziel IN der App und ein Modul hat. */
function isRecentEntry(entry: RecentEntryLike | null | undefined): entry is RecentEntryLike & RecentEntry {
  return Boolean(entry)
    && typeof entry!.module === 'string' && entry!.module !== ''
    && typeof entry!.route === 'string' && entry!.route.startsWith('/') && !entry!.route.startsWith('//');
}

/**
 * Die Liste nach dem Oeffnen von `entry`: vorn eingereiht, das alte Vorkommen
 * desselben Ziels entfernt, auf RECENT_MAX gekuerzt. Behalten werden NUR
 * `route` und `module` - was der Aufrufer sonst mitgibt (Titel, Kontext),
 * landet nie im Speicher. Reine Funktion.
 */
export function pushRecent(list: RecentEntryLike[] | null | undefined, entry: RecentEntryLike | null | undefined, max: number = RECENT_MAX): RecentEntry[] {
  const prior: RecentEntry[] = Array.isArray(list) ? list.filter(isRecentEntry).map(({ route, module }) => ({ route, module })) : [];
  if (!isRecentEntry(entry)) return prior.slice(0, max);
  const clean: RecentEntry = { route: entry.route, module: entry.module };
  return [clean, ...prior.filter((e) => e.route !== clean.route)].slice(0, max);
}

/** Liest die Liste; alles Unlesbare ist eine leere Liste. */
export function readRecent(storage: RecentReadStorage | null | undefined, userId: number | string | null | undefined): RecentEntry[] {
  try {
    const parsed = JSON.parse(storage?.getItem(recentStorageKey(userId)) ?? '[]');
    return pushRecent(Array.isArray(parsed) ? parsed : [], null);
  } catch {
    return [];
  }
}

/** Merkt ein geoeffnetes Ziel; ein werfender Speicher ist kein Fehler. */
export function rememberRecent(storage: RecentReadStorage | null | undefined, userId: number | string | null | undefined, entry: RecentEntryLike | null | undefined): RecentEntry[] {
  const next = pushRecent(readRecent(storage, userId), entry);
  try { storage?.setItem(recentStorageKey(userId), JSON.stringify(next)); } catch { /* nur Zugabe */ }
  return next;
}

/**
 * Vergisst ALLE Listen auf diesem Geraet (jedes Konto) - beim Abmelden und
 * wenn die Sitzung ablaeuft (forgetSessionState im Router).
 */
export function forgetAllRecent(storage: RecentClearStorage | null | undefined): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < (storage?.length ?? 0); i++) {
      const key = storage!.key(i);
      if (typeof key === 'string' && key.startsWith(RECENT_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage!.removeItem(key);
  } catch { /* nur Zugabe */ }
}

/**
 * Die Liste zum Anzeigen: jeder Eintrag bekommt seinen Namen JETZT aus
 * `resolve(entry)` (aktuelle Navigation, Einstellungsblaetter) - liefert der
 * nichts (Modul abgeschaltet, ausgeblendet, kein Recht, Blatt weg), faellt
 * der Eintrag heraus, statt auf eine Tuer zu zeigen, die nicht mehr aufgeht.
 * @param list
 * @param resolve
 */
export function visibleRecent(list: RecentEntryLike[] | null | undefined, resolve: (entry: RecentEntry) => RecentResolved | null): Array<RecentEntry & { label: string; context: string }> {
  return (Array.isArray(list) ? list : []).filter(isRecentEntry).flatMap((entry) => {
    const found = typeof resolve === 'function' ? resolve(entry) : null;
    return found?.label ? [{ ...entry, label: found.label, context: found.context || '' }] : [];
  });
}

/**
 * Die Ansage der Palette zu ihren Zeilen. `count` zaehlt jede waehlbare Zeile.
 * Steht ohne jeden Treffer allein „als Aufgabe anlegen" da (`createLabel`),
 * waere „1 Ergebnis" falsch und „Keine Ergebnisse" verschwiege die waehlbare
 * Zeile (Codex-Review PR #2053): dann sagt sie beides, wie es dasteht.
 * @param count
 * @param opts
 * @param tr
 */
export function paletteStatusText(count: number, { createLabel = null }: { createLabel?: string | null } = {}, tr: (key: string, params?: { count?: number }) => string): string {
  if (createLabel) return `${tr('search.noResults')} ${createLabel}`;
  if (count === 0) return tr('search.noResults');
  return count === 1 ? tr('search.resultCountOne', { count }) : tr('search.resultCountMany', { count });
}
