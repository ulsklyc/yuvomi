import { navItems } from './ports.ts';
import { rememberRecent, markSegments, searchResultCount, SEARCH_SECTIONS } from '/utils/search-sections.ts';
import { safeLocalStorage, routerState } from './state.ts';
import { findSettingsLeaf, settingsLeafLabel } from '/settings/registry.ts';
import { t, formatTime } from '/i18n.js';
import { MODULE_ICON, moduleIconEl } from '/nav-icons.ts';
import { moduleAccentVar } from '/utils/module-accent.ts';
import { navModuleAccess } from '/permissions.ts';
import { emptyHintEl } from '/utils/empty-state.ts';
import { activityType } from '/utils/health-activity.ts';
import { navigate } from '/shell/navigation.ts';
import { dateText } from '/utils/date-format.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { localizeBirthdayEvent } from '/utils/birthday-event.ts';
import { triggerPageFab } from '/utils/fab.ts';
import type { paletteCommands } from '/utils/search-sections.ts';
import type { NavItem } from './state.ts';
import type { ShellRoute } from './routes.ts';

/** A place, a command or a create action of the palette. */
export type PaletteItem = ReturnType<typeof paletteCommands>['places'][number];
type SearchSection = (typeof SEARCH_SECTIONS)[number];
/** One hit of `/search`. */
type SearchHit = Parameters<SearchSection['route']>[0];
/** The answer of `/search`: one list per bucket (SEARCH_SECTIONS). */
type SearchAnswer = Record<string, unknown>;

/** Wie viele Anlege-Befehle die leere Palette zeigt (R22 D16: vier bis sechs). */
export const PALETTE_EMPTY_ACTIONS = 5;

/**
 * ZULETZT BESUCHT (R22 D16): jeder Modulbesuch landet in der Liste der leeren
 * Palette, nicht nur ein Ort, der aus ihr geoeffnet wurde. Gemerkt wird das
 * Navigationsziel (der Eintrag der Seitenleiste), nie ein `?open=` oder ein
 * Datensatz - dieselbe Zusage wie in R19: nur Ziel und Modul. Die Uebersicht
 * ist der Ausgangspunkt, kein Ziel; Einstellungen merkt sich das Blatt selbst
 * ueber die Palette.
 */
export function rememberVisitedPlace(route: ShellRoute | null | undefined) {
  if (!route?.module || route.module === 'dashboard' || route.module === 'settings') return;
  const target = navItems().find((nav) => nav.module === route.module);
  if (!target) return;
  const item = { route: target.navHref ?? target.path, module: target.module };
  rememberRecent(safeLocalStorage(), routerState.currentUser?.id, { route: item.route, module: item.module });
}

/**
 * Der Name eines gemerkten Orts, frisch aus dem, was der Betrachter JETZT
 * sehen darf: ein Navigationsziel aus `targets` (navItems), ein
 * Einstellungsblatt ueber `findSettingsLeaf` (prueft die Sichtbarkeit). Was
 * nicht aufloest, liefert null und faellt aus der Liste.
 */
export function recentPlace(targets: NavItem[]) {
  const byRoute = new Map(targets.map((item) => [item.navHref ?? item.path, item]));
  const visible = new Set(targets.map((item) => item.module));
  return ({ route, module }: { route: string; module: string }) => {
    if (!visible.has(module)) return null;
    const place = byRoute.get(route);
    if (place) return { label: place.label };
    if (module !== 'settings') return null;
    const leaf = findSettingsLeaf(route.split(/[?#]/)[0]!, routerState.currentUser);
    return leaf ? { label: settingsLeafLabel(leaf, t), context: t('nav.settings') } : null;
  };
}

/**
 * Eine Gruppe Palettenzeilen ohne Suchwort - dieselbe Bauart wie die Treffer
 * (`.search-section` + `.search-result`), damit Combobox, Pfeiltasten und
 * Haut dieselben sind (utils/palette-combobox.ts zaehlt `.search-result`).
 */
export function paletteRowsSection<T extends { route?: string; module?: string }>(label: string, items: T[], { title, meta, go, remember = true }: {
  title: (item: T) => string;
  meta?: (item: T) => string;
  go: (item: T) => unknown;
  remember?: boolean;
}, onClose: () => void) {
  const section = document.createElement('div');
  section.className = 'search-section';
  const heading = document.createElement('h3');
  heading.className = 'search-section__heading';
  heading.textContent = label;
  const rows = document.createElement('div');
  rows.className = 'search-section__rows';
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-result';
    // Das Siegel des Ziels, wie unter „Gehe zu" (R20): die Gruppe mischt Module.
    if (item.module && MODULE_ICON[item.module]) {
      btn.classList.add('search-result--sealed');
      const sealEl = document.createElement('span');
      sealEl.className = 'module-seal module-seal--sm search-result__seal';
      sealEl.setAttribute('aria-hidden', 'true');
      sealEl.style.setProperty('--seal-accent', moduleAccentVar(item.module));
      sealEl.appendChild(moduleIconEl(MODULE_ICON[item.module]!));
      btn.appendChild(sealEl);
    }
    const titleEl = document.createElement('span');
    titleEl.className = 'search-result__title';
    titleEl.textContent = title(item);
    btn.appendChild(titleEl);
    const metaText = meta?.(item) || '';
    if (metaText) {
      const metaEl = document.createElement('span');
      metaEl.className = 'search-result__meta';
      metaEl.textContent = metaText;
      btn.appendChild(metaEl);
    }
    btn.addEventListener('click', () => {
      onClose();
      if (remember) rememberRecent(safeLocalStorage(), routerState.currentUser?.id, { route: item.route, module: item.module });
      go(item);
    });
    rows.appendChild(btn);
  }
  section.append(heading, rows);
  return section;
}

/**
 * Der Befehl fuer „kein Treffer": die Eingabe als neue Aufgabe - oder null,
 * wo Aufgaben fehlen (abgeschaltet, ausgeblendet) oder nur zu lesen sind.
 */
function createTaskFromQuery(query: string): (PaletteItem & { label: string }) | null {
  const title = String(query ?? '').trim();
  if (!title) return null;
  if (!navItems().some((item) => item.module === 'tasks') || navModuleAccess('tasks') !== 'write') return null;
  return {
    label: t('search.createTaskNamed', { title }), route: '/tasks', module: 'tasks',
    context: t('nav.tasks'), create: true, prefillTitle: title,
  };
}

/**
 * Traegt den gesuchten Titel ins Formular „Neue Aufgabe", das triggerPageFab
 * gerade oeffnet. Das Formular entsteht asynchron (Seitenaufbau, Modal);
 * gewartet wird hoechstens eine Sekunde, und ein Feld, in das schon jemand
 * tippt, bleibt, wie es ist.
 */
function prefillNewTaskTitle(title: string, { frames = 60 } = {}) {
  let left = frames;
  const step = () => {
    const input = document.querySelector<HTMLInputElement>('#shared-modal-overlay #task-title');
    if (input) {
      if (!input.value) {
        input.value = title;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    if (--left > 0) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Text mit markierten Fundstellen als Knoten (`<mark>`), ohne innerHTML. */
function appendMarked(el: HTMLElement, text: string, query: string) {
  for (const seg of markSegments(text, query)) {
    if (seg.mark) {
      const mark = document.createElement('mark');
      mark.className = 'search-result__hit';
      mark.textContent = seg.text;
      el.appendChild(mark);
    } else {
      el.appendChild(document.createTextNode(seg.text));
    }
  }
}

/**
 * Rendert die Palette: Orte und Aktionen (lokal) vor den Datentreffern.
 * `data` ist null, solange der Server nicht geantwortet hat (oder unter zwei
 * Zeichen gar nicht gefragt wird).
 * @returns Zahl aller waehlbaren
 *   Zeilen fuer die Ansage - die Zeile „als Aufgabe anlegen" zaehlt mit, und
 *   ihr Text steht in `createLabel`, damit die Ansage sie nennt.
 */
export function renderSearchResults(container: HTMLElement, data: SearchAnswer | null, onClose: () => void, { local = { places: [], actions: [] }, query = '', silent = false }: {
  local?: ReturnType<typeof paletteCommands>;
  query?: string;
  silent?: boolean;
} = {}): { count: number; createLabel: string | null } {
  container.replaceChildren();
  const localCount = local.places.length + local.actions.length;
  const total = localCount + (data ? searchResultCount(data) : 0);

  // KEIN TREFFER IST EIN ANFANG (R20, Re-Critique 2026-10-17 A1 P2-4): wer
  // etwas sucht, das es nicht gibt, will es oft gerade anlegen. Unter dem
  // Leerzustand steht dann EIN Befehl, „<Eingabe>" als Aufgabe anzulegen -
  // nur, wo der Betrachter Aufgaben schreiben darf, und erst, wenn der Server
  // geantwortet hat (vorher waere „nichts gefunden" eine Vermutung).
  const createTask = total === 0 && data && !silent ? createTaskFromQuery(query) : null;
  if (total === 0 && !createTask) {
    if (data && !silent) container.appendChild(emptyHintEl(t('search.noResults')));
    return { count: 0, createLabel: null };
  }

  // Aktivitätstyp lokalisieren (Preset via labelKey, Freitext unverändert).
  const activityLabel = (item: SearchHit): string => {
    const preset = activityType(item.title);
    return preset ? t(preset.labelKey) : item.title!;
  };

  // Die Suche ist DIE Mischstelle der App (Herkunfts-Regel, Block 2): jede
  // Sektion traegt das Markensiegel ihres Herkunftsmoduls im Kopf; innerhalb
  // der Sektion ist die Herkunft damit selbstverstaendlich, die Zeilen
  // bleiben siegelfrei. Die Zeilen selbst liegen in GENAU EINEM Traeger
  // (Zeilenlisten-Regel) statt als Karte pro Treffer.
  function makeSection<T extends PaletteItem | SearchHit>(label: string, sealModule: string | null, items: T[], { title, meta, go, remember = false, rowSeals = false }: {
    title: (item: T) => string;
    meta?: ((item: T) => string) | null;
    go: (item: T) => unknown;
    remember?: boolean;
    rowSeals?: boolean;
  }) {
    if (!items.length) return;
    const section = document.createElement('div');
    section.className = 'search-section';
    const heading = document.createElement('h3');
    heading.className = 'search-section__heading';
    if (sealModule) {
      const sealEl = document.createElement('span');
      sealEl.className = 'module-seal module-seal--sm';
      sealEl.setAttribute('aria-hidden', 'true');
      sealEl.style.setProperty('--seal-accent', moduleAccentVar(sealModule));
      sealEl.appendChild(moduleIconEl(MODULE_ICON[sealModule]!));
      heading.appendChild(sealEl);
    }
    heading.appendChild(document.createTextNode(label));
    section.appendChild(heading);
    const rows = document.createElement('div');
    rows.className = 'search-section__rows';
    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'search-result';
      // DAS SIEGEL AN DER ZEILE, WO DIE SEKTION GEMISCHT IST (R20): unter
      // „Gehe zu" und „Neu anlegen" stehen Ziele aus vielen Modulen, und ohne
      // Siegel sah „Neuer Termin" aus wie „Neue Aufgabe". Datensektionen
      // tragen es weiter im Kopf - dort ist die Herkunft eine.
      const place = item as PaletteItem;
      if (rowSeals && place.module && MODULE_ICON[place.module]) {
        btn.classList.add('search-result--sealed');
        const sealEl = document.createElement('span');
        sealEl.className = 'module-seal module-seal--sm search-result__seal';
        sealEl.setAttribute('aria-hidden', 'true');
        sealEl.style.setProperty('--seal-accent', moduleAccentVar(place.module));
        sealEl.appendChild(moduleIconEl(MODULE_ICON[place.module]!));
        btn.appendChild(sealEl);
      }
      const titleEl = document.createElement('span');
      titleEl.className = 'search-result__title';
      appendMarked(titleEl, title(item), query);
      btn.appendChild(titleEl);
      // Zweitzeile: Datum/Detail (Audit A1-14) und - steht das Suchwort nicht
      // im Titel - der Ausschnitt, in dem es steht (A1 P2-2). Ohne ihn las sich
      // "sch" -> "Klavier üben" wie ein Zufall.
      const metaText = meta?.(item) || '';
      const excerpt = (item as SearchHit & { excerpt?: string }).excerpt || '';
      if (metaText || excerpt) {
        const metaEl = document.createElement('span');
        metaEl.className = 'search-result__meta';
        appendMarked(metaEl, [metaText, excerpt].filter(Boolean).join(' · '), query);
        btn.appendChild(metaEl);
      }
      btn.addEventListener('click', () => {
        onClose();
        // Gemerkt wird ein ZIEL (Ort, Einstellung, Datentreffer), kein Befehl
        // und keine Anlege-Aktion - die Liste heisst "Zuletzt geoeffnet".
        // NUR ORTE, nur Ziel und Modul - nie ein Name, nie ein Datentreffer
        // (Sicherheits-Review R19, utils/search-sections.ts).
        if (remember && !place.run && place.route) {
          rememberRecent(safeLocalStorage(), routerState.currentUser?.id, { route: place.route, module: place.module });
        }
        go(item);
      });
      rows.appendChild(btn);
    });
    section.appendChild(rows);
    container.appendChild(section);
  }

  if (createTask) container.appendChild(emptyHintEl(t('search.noResults')));

  // 1. GEHE ZU - Navigationsziele und Einstellungsblaetter.
  makeSection(t('search.goTo'), null, local.places, {
    remember: true,
    rowSeals: true,
    title: (item) => item.label!,
    meta: (item) => item.context || '',
    go: (item) => (item.run ? item.run() : navigate(item.route!)),
  });

  // 2. DATEN - Reihenfolge, Ueberschrift, Ziel und Zweitzeile je Trefferart:
  // utils/search-sections.ts (test:search-permissions prueft sie gegen die
  // Antwort des Servers). SIE STEHEN VOR DEN ANLEGE-BEFEHLEN (R20, Re-Critique
  // 2026-10-17, Alex): wer „Zahnarzt" tippt, sucht den Termin, nicht „Neuer
  // Termin" - bei 1280x800 lagen die Treffer unter sechs Befehlen und der Falz.
  // `dateKey` ist der Kalendertag in der ANZEIGEZONE: der Termin-Treffer baut
  // daraus den Tag seines Links (#1607), und ein synchronisierter Termin liegt
  // als Instant in der Zeile - sein UTC-Tag waere der falsche.
  const fmt = {
    dateText, formatTime, activityLabel, dateKey: zonedDateKey,
    eventTitle: (item: SearchHit) => localizeBirthdayEvent(item).title!,
    archivedText: () => t('tasks.statusArchived'),
  };
  if (data) {
    SEARCH_SECTIONS.forEach((section) => {
      const answered = data[section.bucket];
      const hits: SearchHit[] = Array.isArray(answered) ? answered : [];
      const { meta } = section;
      makeSection(t(section.labelKey), section.module, hits, {
        go: (item) => navigate(section.route(item, fmt)),
        title: (item) => (section.label ? section.label(item, fmt) : item.title!),
        meta: meta ? (item) => meta(item, fmt) : null,
      });
    });
  }

  // 3. NEU ANLEGEN - die Seite oeffnen und ihre Primaeraktion ausloesen, genau
  //    wie der Kurzbefehl `n` (triggerPageFab: nichts, wo kein FAB zu sehen ist).
  //    Ohne jeden Treffer steht hier allein „als Aufgabe anlegen".
  makeSection(t('search.newSection'), null, createTask ? [createTask] : local.actions, {
    rowSeals: true,
    title: (item) => item.label!,
    meta: (item) => item.context || '',
    go: async (item) => {
      await navigate(item.route!);
      triggerPageFab();
      if (item.prefillTitle) prefillNewTaskTitle(item.prefillTitle);
    },
  });

  // Die Siegel-Icons kommen als data-lucide-Platzhalter; der Treffer-Pfad
  // rendert sie selbst (der Leerzustands-Pfad tut es bereits genauso).
  window.lucide?.createIcons({ el: container });

  return createTask ? { count: 1, createLabel: createTask.label } : { count: total, createLabel: null };
}
