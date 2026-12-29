import { navItems, showHelpModal } from './ports.ts';
import { routerState, safeLocalStorage } from './state.ts';
import { searchSettings, settingsLeafLabel, settingsSectionUrl, settingsOptionUrl } from '/settings/registry.ts';
import { t } from '/i18n.js';
import { NEW_ACTIONS, paletteCommands, visibleRecent, readRecent, RECENT_MAX, paletteStatusText } from '/utils/search-sections.ts';
import { navModuleAccess } from '/permissions.ts';
import { showChangelogModal } from './changelog.ts';
import { wirePaletteCombobox } from '/utils/palette-combobox.ts';
import { emptyHintEl } from '/utils/empty-state.ts';
import { recentPlace, paletteRowsSection, PALETTE_EMPTY_ACTIONS, renderSearchResults } from './search-results.ts';
import { navigate } from '/shell/navigation.ts';
import { triggerPageFab } from '/utils/fab.ts';
import { pushOverlay, dropOverlay } from '/utils/overlay-history.ts';
import { setOverlayInteractive, createFocusTrap, returnFocus } from './focus.ts';
import { inertOutside } from '/utils/background-inert.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { api } from '/api.js';
import type { PaletteItem } from './search-results.ts';

/**
 * Initialisiert die Suchfunktion (Overlay + API-Calls).
 */
// Die Palette hinter ⌘K (Re-Critique 2026-09-28, A1 P2-1): zuerst ORTE und
// HANDLUNGEN, dann Daten. Die Orte sind genau die Ziele der Navigation
// (navItems - abgeschaltet, gesperrt oder ausgeblendet faellt heraus), dazu die
// Einstellungsblaetter aus derselben Suche wie in den Einstellungen; die
// Handlungen sind die Anlege-Aktionen (utils/search-sections.ts NEW_ACTIONS),
// nur wo der Betrachter schreiben darf.
function paletteLocal(q: string) {
  const targets = navItems();
  const places = targets.map((item) => ({
    label: item.label, route: item.navHref ?? item.path, module: item.module, icon: item.icon,
    // A school timetable belongs into the schedule, and its name does not say so (#3795).
    alias: item.module === 'schedule' ? t('search.scheduleTimetable') : undefined,
  }));
  const settings: PaletteItem[] = [];
  if (routerState.currentUser && targets.some((item) => item.module === 'settings')) {
    const found = searchSettings(q, { user: routerState.currentUser, translate: t });
    const settingsLabel = t('nav.settings');
    found.leaves.forEach((leaf) => settings.push({
      label: settingsLeafLabel(leaf, t), route: leaf.path, context: settingsLabel, module: 'settings',
      alias: leaf.synonyms ? t(leaf.synonyms) : undefined,
    }));
    found.sections.forEach(({ leaf, section, label }) => settings.push({
      label, route: settingsSectionUrl(leaf, section.id), context: settingsLeafLabel(leaf, t), module: 'settings',
    }));
    found.options.forEach(({ leaf, key, label }) => settings.push({
      label, route: settingsOptionUrl(leaf, key), context: settingsLeafLabel(leaf, t), module: 'settings',
    }));
  }
  const visible = new Set(targets.map((item) => item.module));
  const verb = t('search.newSection');
  const actions = NEW_ACTIONS
    .filter((action) => visible.has(action.module) && navModuleAccess(action.module) === 'write')
    .map((action) => ({
      label: t(action.labelKey), route: action.route, module: action.module,
      context: t(`nav.${action.module}`), verb, create: true,
    }));
  // Hilfe hat keine Seite, nur ein Blatt - am Desktop lag sie hinter dem
  // Avatar (R14, A1 P3-6). Die Tastenkombinationen stehen im Hilfeblatt.
  const commands = [
    { label: t('nav.help'), run: () => showHelpModal() },
    { label: t('shortcuts.help'), run: () => showHelpModal() },
    { label: t('nav.changelog'), run: () => showChangelogModal() },
  ];
  return paletteCommands(q, { places, settings, actions, commands });
}

export function initSearch(container: HTMLElement): (() => void) | null {
  const searchClose = container.querySelector('#search-close');
  const overlay      = container.querySelector<HTMLElement>('#search-overlay')!;
  const input        = container.querySelector<HTMLInputElement>('#search-input')!;
  const results      = container.querySelector<HTMLElement>('#search-results')!;
  const status       = container.querySelector('#search-status');
  if (!overlay || !input || !results) return null;

  // Das Feld ist eine Combobox ueber der Trefferliste (Re-Critique
  // 2026-09-28, A1 P1-1): Enter oeffnet die markierte Zeile, Pfeiltasten
  // bewegen nur die Markierung, der Fokus bleibt im Feld. Nach jedem Rendern
  // liest `combo.refresh()` die Zeilen neu ein (utils/palette-combobox.ts).
  const combo = wirePaletteCombobox({ input, listbox: results } as unknown as Parameters<typeof wirePaletteCombobox>[0]);

  function setStatus(text: string) {
    if (status) status.textContent = text || '';
  }

  // Leichtgewichtiger Focus Trap für das Search Overlay.
  // Eigenständig (kein modal.js), da modul-globale Variablen in modal.js
  // bei gleichzeitig offenem Modal überschrieben würden.
  let _searchTrapHandler: ReturnType<typeof createFocusTrap> | null = null;
  let lastFocusedBeforeSearch: HTMLElement | null = null;

  // Leerzustand mit Erwartungshilfe + Direktsprung: statt einer leeren Fläche
  // erklärt die Lead-Zeile, was ab 2 Zeichen durchsucht wird, und darunter
  // führen Scope-Kacheln direkt ins jeweilige Modul (Critique P1: der leere
  // Zustand war der wertvollste, aber ungenutzte Moment der Palette).
  function renderSearchHint() {
    results.replaceChildren();
    results.removeAttribute('aria-busy');
    setStatus('');
    results.appendChild(emptyHintEl(t('search.emptyHint')));

    // ZULETZT BESUCHT UND NEU ANLEGEN STATT 19 KACHELN (R22 D16). Die leere
    // Palette zeigte jedes Ziel der Seitenleiste als Kachel - dieselbe Liste
    // ein zweites Mal, 442px am Laptop, 771px am Telefon. Die Palette ist fuer
    // den Wiederholer da: oben die zuletzt besuchten Orte (hoechstens fuenf,
    // lokal je Konto, der offene Ort nicht), darunter die haeufigsten
    // Anlege-Befehle. Beides als Zeilen in der Bauart der Treffer
    // (paletteRowsSection), mit dem Siegel ihres Moduls. Noch nichts besucht
    // (erste Sitzung): die ersten Ziele der Navigation, als „Gehe zu".
    const targets = navItems();
    const here = routerState._renderedModuleName;
    const recent = visibleRecent(readRecent(safeLocalStorage(), routerState.currentUser?.id), recentPlace(targets))
      .filter((item) => item.module !== here)
      .slice(0, RECENT_MAX);
    const fallback = recent.length ? [] : targets
      .filter((item) => item.module !== 'dashboard' && item.module !== here)
      .slice(0, RECENT_MAX)
      .map((item) => ({ label: item.label, route: item.navHref ?? item.path, module: item.module, context: '' }));
    const close = () => closeSearch({ restoreFocus: false });
    if (recent.length || fallback.length) {
      results.appendChild(paletteRowsSection(t(recent.length ? 'search.recentLabel' : 'search.goTo'), recent.length ? recent : fallback, {
        title: (item) => item.label,
        meta: (item) => item.context,
        go: (item) => navigate(item.route),
      }, close));
    }
    const visible = new Set(targets.map((item) => item.module));
    const actions = NEW_ACTIONS
      .filter((action) => visible.has(action.module) && navModuleAccess(action.module) === 'write')
      .slice(0, PALETTE_EMPTY_ACTIONS)
      .map((action) => ({ label: t(action.labelKey), route: action.route, module: action.module }));
    if (actions.length) {
      results.appendChild(paletteRowsSection(t('search.newSection'), actions, {
        title: (item) => item.label,
        go: async (item) => { await navigate(item.route); triggerPageFab(); },
        remember: false,
      }, close));
    }
    // Die Zeilen sind per Pfeil erreichbar, aber nichts ist vorgewaehlt:
    // Enter auf ein leeres Feld oeffnet keine.
    combo.refresh({ preselect: false });
    // Auch aus dem input-Handler (< 2 Zeichen) aufgerufen, wo openSearch die
    // Icons nicht nachzieht — daher hier selbst rendern.
    window.lucide?.createIcons({ el: results });
  }

  // Der Marker der Zurueck-Geste, solange die Suche offen ist (#871).
  let searchOverlayToken: ReturnType<typeof pushOverlay> | null = null;
  let releaseSearchBackground: (() => void) | null = null;

  function openSearch() {
    // SCHON OFFEN: nur zurueck ins Feld. ⌘K gilt auch aus Eingabefeldern,
    // also auch aus dem Suchfeld selbst - ein zweiter Durchlauf merkte sich
    // das Suchfeld als Ausloeser (Fokus ginge beim Schliessen ins Leere) und
    // haengte einen zweiten Focus-Trap an, den closeSearch() nie abnimmt.
    if (overlay.classList.contains('search-overlay--visible')) {
      input.focus();
      input.select();
      return;
    }
    if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });
    lastFocusedBeforeSearch = document.activeElement as HTMLElement | null;
    if (searchOverlayToken === null) searchOverlayToken = pushOverlay(() => closeSearch());
    setOverlayInteractive(overlay, true);
    // Die Seite hinter der Suche ist gesperrt, solange sie offen ist
    // (utils/background-inert.ts).
    releaseSearchBackground?.();
    releaseSearchBackground = inertOutside(overlay);
    overlay.classList.add('search-overlay--visible');
    if (!input.value.trim()) renderSearchHint();
    setTimeout(() => input.focus(), 50);
    if (window.lucide) window.lucide.createIcons({ el: overlay });

    _searchTrapHandler = createFocusTrap(overlay);
    overlay.addEventListener('keydown', _searchTrapHandler);
  }

  function closeSearch({ restoreFocus = true }: { restoreFocus?: boolean } = {}) {
    if (searchOverlayToken !== null) {
      const token = searchOverlayToken;
      searchOverlayToken = null;
      dropOverlay(token);
    }
    // Laufenden Debounce abbrechen: sonst feuert ein noch offener Timer nach dem
    // Schließen ins versteckte Overlay und macht eine Phantom-Live-Ansage.
    clearTimeout(searchTimer);
    setOverlayInteractive(overlay, false);
    releaseSearchBackground?.();
    releaseSearchBackground = null;
    overlay.classList.remove('search-overlay--visible');
    if (_searchTrapHandler) {
      overlay.removeEventListener('keydown', _searchTrapHandler);
      _searchTrapHandler = null;
    }
    input.value = '';
    results.replaceChildren();
    results.removeAttribute('aria-busy');
    combo.clear();
    setStatus('');
    if (restoreFocus) returnFocus(lastFocusedBeforeSearch);
  }

  if (searchClose) searchClose.addEventListener('click', () => closeSearch());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('search-overlay--visible')) {
      closeSearch();
    }
  });

  // Pfeiltasten und Enter gehoeren dem Feld selbst (Combobox oben): die
  // Pfeile schoben frueher den Fokus in die Treffer, und Enter im Feld tat
  // nichts (A1 P1-1).

  const announceCount = (count: number, opts?: { createLabel?: string | null }) => setStatus(paletteStatusText(count, opts, t));

  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (q.length < 1) {
      renderSearchHint();
      return;
    }
    // ORTE UND HANDLUNGEN SOFORT, ohne Server und ab dem ersten Zeichen: sie
    // kennt der Client selbst. Die Daten kommen ab zwei Zeichen dazu.
    const local = paletteLocal(q);
    const onClose = () => closeSearch({ restoreFocus: false });
    if (q.length < 2) {
      // Ohne Ort und ohne Aktion bliebe die Flaeche leer: der Server wird
      // unter zwei Zeichen nicht gefragt, sein "Keine Ergebnisse" kommt nie.
      // Dann steht weiter der Hinweis mit den Kacheln.
      const localCount = local.places.length + local.actions.length;
      if (localCount === 0) {
        renderSearchHint();
        return;
      }
      renderSearchResults(results, null, onClose, { local, query: q });
      combo.refresh();
      results.setAttribute('aria-busy', 'false');
      announceCount(localCount);
      return;
    }
    renderSearchResults(results, null, onClose, { local, query: q });
    combo.refresh();
    searchTimer = setTimeout(async () => {
      // Ladezustand erst wenn der Fetch wirklich startet (nach dem Debounce):
      // Skeletons + „Suche läuft…" unter den Orten statt einer eingefroren
      // wirkenden Fläche auf langsamem Home-Server (Critique P1).
      results.setAttribute('aria-busy', 'true');
      results.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 4, lines: 2 }));
      setStatus(t('search.loading'));
      try {
        const data = await api.get(`/search?q=${encodeURIComponent(q)}`);
        const { count, createLabel } = renderSearchResults(results, data, onClose, { local, query: q });
        // Die Daten kommen UNTER die Orte: eine schon bewegte Markierung
        // bleibt, wo sie ist; war noch keine gesetzt, steht sie jetzt oben.
        combo.refresh({ keep: true });
        results.setAttribute('aria-busy', 'false');
        announceCount(count, { createLabel });
      } catch {
        // Fehler nicht verschlucken: sichtbare Meldung statt „wirkt wie 0 Treffer".
        // Die Ansage besitzt #search-status; der sichtbare Text bleibt rein
        // visuell (kein role=status), sonst läse der Screenreader ihn doppelt.
        // Die Orte bleiben stehen - sie brauchen den Server nicht.
        renderSearchResults(results, null, onClose, { local, query: q, silent: true });
        results.setAttribute('aria-busy', 'false');
        results.appendChild(emptyHintEl(t('search.error')));
        combo.refresh({ keep: true });
        setStatus(t('search.error'));
      }
    }, 300);
  });

  return openSearch;
}
