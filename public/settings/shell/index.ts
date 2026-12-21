/**
 * The settings shell: navigation, overview and leaf in one page, the split layout and its watchers.
 */
import { swapRegion } from '/utils/content-swap.js';
import { resetPreferencesCache } from '../preferences-cache.ts';
import { filterSettingsDomains, findSettingsLeaf, firstSettingsSheet } from '../registry.ts';
import { hydrateIcons } from './common.ts';
import { createNavigation, revealActiveNavigationLink, updateNavigationActiveState } from './navigation.ts';
import { renderOverview, revealOverviewSection } from './overview.ts';
import { renderToolbar } from './leaf-header.ts';
import { SECTION_WAIT_MS, awaitSections, renderLeafContent, revealSectionsInOrder } from './leaf.ts';

/**
 * LISTE + DETAIL AB DER SPLIT-SCHWELLE (S3). Ob die Seitenleiste steht,
 * entscheidet das CSS (settings.css, `@container settings-surface`), nicht
 * diese Datei - wie beim Baustein (utils/master-detail.js): `matchMedia`
 * kennt keine Container Queries, und eine zweite Schwelle hier liefe der im
 * Stylesheet davon. Gefragt wird die gerechnete Darstellung der Seitenleiste.
 */
function isSplit(shell) {
  const navigation = shell?.querySelector(':scope > .settings-shell__navigation');
  return Boolean(navigation?.isConnected) && getComputedStyle(navigation).display !== 'none';
}

let splitObserver = null;

/**
 * DAS ERSTE BLATT VORWAEHLEN (S3, L2): am Desktop gibt es keine Wurzel-Liste
 * neben der Seitenleiste - die WAERE dieselbe Liste zweimal. Ohne Blatt in der
 * Adresse zeigt die rechte Spalte deshalb das erste Blatt (des Bereichs aus
 * `?view=domain&domain=x`, sonst Konto). `replaceState`, kein neuer
 * History-Eintrag, kein Fokuswechsel; mobil nie - dort IST die Liste die Seite.
 */
function preselectSheet(container, { user, domainId }) {
  const sheet = firstSettingsSheet(user, domainId);
  if (!sheet) return false;
  history.replaceState({ ...(history.state ?? {}), path: sheet.path }, '', sheet.path);
  renderSettingsShell(container, { user, leaf: sheet, incremental: true })
    .catch((error) => console.error('[Settings] Preselect failed:', error));
  return true;
}

/**
 * Wird das Fenster breiter, waehrend die Wurzel-Liste steht, rutscht sie in
 * die Seitenleiste - und rechts gehoert ein Blatt hin. Umgekehrt bleibt das
 * Blatt stehen: mobil ist ein Blatt mit Zurueck genau die Push-Navigation.
 */
function watchSplit(container, page, { user, domainId }) {
  splitObserver?.disconnect();
  splitObserver = null;
  if (typeof ResizeObserver !== 'function') return;
  splitObserver = new ResizeObserver(() => {
    if (!page.isConnected) {
      splitObserver?.disconnect();
      splitObserver = null;
      return;
    }
    if (page.classList.contains('settings-page--leaf')) return;
    if (isSplit(page.querySelector('.settings-shell'))) preselectSheet(container, { user, domainId });
  });
  splitObserver.observe(page);
}

/**
 * DIE SEITENLEISTE KLEBT UNTER DEM KOPF, NICHT DARUNTER (Re-Critique
 * 2026-10-16). Seit der Kopf am Desktop den Modulnamen traegt (D8), klebt er
 * 69px hoch ueber dem Scrollport. Die Leiste klebte weiter bei `--space-4`:
 * gescrollt lagen ihre ersten 53px unter dem Kopf, in Ruhe ragte sie 69px
 * unter das Fenster, und der aktive Link eines Modul-Blatts stand bei y=929
 * von 900 - `revealActiveNavigationLink` hielt ihn nur in der Leiste sichtbar,
 * nicht im Fenster. Gemessen statt als Token, wie im Inventar: der Kopf
 * bricht in langen Locales um und ist unter 1024px ein anderer.
 */
let headObserver = null;

function watchHeadBlock(page, toolbar) {
  headObserver?.disconnect();
  headObserver = null;
  const sync = () => page.style.setProperty('--settings-head-block', `${toolbar.offsetHeight}px`);
  sync();
  if (typeof ResizeObserver !== 'function') return;
  headObserver = new ResizeObserver(() => {
    if (!page.isConnected) {
      headObserver?.disconnect();
      headObserver = null;
      return;
    }
    sync();
  });
  headObserver.observe(toolbar);
}

/**
 * @param {HTMLElement} container
 * @param {{ user: any, leaf?: ReturnType<typeof findSettingsLeaf>, view?: string | null, domainId?: string | null, query?: URLSearchParams, incremental?: boolean }} options
 */
export async function renderSettingsShell(container, {
  user,
  leaf = null,
  view = null,
  domainId = null,
  query = new URLSearchParams(),
  incremental = false,
}) {
  const domains = filterSettingsDomains(user);
  const activeLeaf = leaf?.path ? findSettingsLeaf(leaf.path, user) : null;

  // Inkrementell: Wenn bereits eine Shell montiert ist, bleiben Seitenkopf und
  // Sidebar stehen - wir tauschen nur den Aktivzustand und den Detailbereich.
  const existingShell = incremental ? container.querySelector('.settings-shell') : null;
  let shell;
  let content;

  if (existingShell) {
    shell = existingShell;
    content = shell.querySelector('.settings-shell__content');
    updateNavigationActiveState(
      shell.querySelector('.settings-shell__navigation'),
      activeLeaf,
    );
  } else {
    // Frische Shell: der geteilte Preferences-Cache gilt genau fuer einen
    // Settings-Besuch.
    resetPreferencesCache();

    // Kopf und Koerper sind Geschwister: der Kopf ist full-bleed und polstert
    // sich ueber --page-inline-pad selbst (#577), der Koerper traegt dieselbe
    // Kante. Die Seite ist der Container, an dem die Split-Schwelle misst.
    const page = document.createElement('div');
    page.className = 'settings-page';

    const toolbar = document.createElement('div');
    toolbar.className = 'page-toolbar settings-shell-header';

    const body = document.createElement('div');
    body.className = 'settings-page__body';

    shell = document.createElement('div');
    shell.className = 'settings-shell';
    const navigation = createNavigation(domains, user, activeLeaf);
    content = document.createElement('div');
    content.className = 'settings-shell__content';
    content.id = 'settings-sheet';
    shell.append(navigation, content);
    body.appendChild(shell);
    page.append(toolbar, body);
    container.replaceChildren(page);
    watchHeadBlock(page, toolbar);
    // Sidebar-Icons einmalig bei der Montage hydrieren; die Detail-Icons werden
    // pro Render separat (nur im Content-Bereich) hydriert.
    hydrateIcons(navigation);
    requestAnimationFrame(() => revealActiveNavigationLink(navigation));
  }

  const page = shell.closest('.settings-page');
  const wasLeaf = Boolean(page?.classList.contains('settings-page--leaf'));
  // Die Ebene markieren (Titelhierarchie, Kopf). Beim Drill-down erst IM
  // Wechsel (Critique R21): vorher stand die Marke schon im alten Bild.
  const markLeaf = () => page?.classList.toggle('settings-page--leaf', Boolean(activeLeaf));
  // DRILL-DOWN MIT RICHTUNG (Critique R18, Bewegung). Ohne Seitenleiste ist die
  // Uebersicht die Seite und ein Blatt eine Ebene tiefer - der Wechsel war ein
  // harter Schnitt (gemessen mobil: 0 Animationen, der Soft-Update-Zweig des
  // Routers startet keine View Transition). Hinein kommt das Blatt von der
  // Seite, zu der man geht (+1), zurueck die Uebersicht von der anderen (-1);
  // der Helfer spiegelt in RTL und laesst unter reduzierter Bewegung nur die
  // Blende. Neben der Seitenleiste (Split) gibt es keine Ebene: dort bleibt die
  // Blattwechsel-Blende aus renderLeafContent. Der erste Aufbau kommt mit der
  // Seitenblende des Routers.
  const drill = existingShell && !isSplit(shell) && wasLeaf !== Boolean(activeLeaf)
    ? (activeLeaf ? 1 : -1)
    : 0;
  if (!drill) markLeaf();
  const toolbar = page?.querySelector(':scope > .page-toolbar');

  const focusDomain = view === 'domain'
    ? domains.find((entry) => entry.id === domainId)
    : null;
  // Die Wurzel am Desktop: erstes Blatt statt einer zweiten Liste (S3).
  if (!activeLeaf && page && isSplit(shell) && preselectSheet(container, { user, domainId: focusDomain?.id ?? null })) return;

  const leafDomain = activeLeaf
    ? domains.find((entry) => entry.id === activeLeaf.domainId)
    : null;
  if (activeLeaf && !leafDomain) {
    console.error(
      `[Settings] Cannot render ${activeLeaf.id}: domain "${activeLeaf.domainId}" is not available.`,
    );
  }

  if (activeLeaf && leafDomain) {
    // Kopf zuerst: der Rueckweg steht, bevor das Blatt geladen ist.
    // Die Bewegung haengt am TRAEGER und startet vor dem Laden: der synchrone
    // Teil von renderLeafContent setzt Kopf und Blatt noch in diesem Takt ein,
    // das Blatt gleitet also mit seinem Geruest herein, nicht erst nach den
    // Abschnitten.
    //
    // SEIT R19 MIT ALTEM BILD (swapRegion, utils/content-swap.js): hinein
    // schiebt sich das Blatt ueber die Uebersicht, zurueck schiebt es sich
    // hinaus - vorher kam nur das neue Bild 8px von der Seite, die alte Ebene
    // war schlagartig weg. Der synchrone Teil laeuft im Wechsel, das Laden
    // danach wie bisher.
    //
    // SEIT R21 OHNE ZWISCHENBILD: das neue Bild wartet auf das Blatt
    // (hoechstens FIRST_RENDER_WAIT_MS, swapRegion), und der Kopf blendet an
    // Ort und Stelle ueber (`fade`). Vorher stand im ersten Frame schon
    // "< Einstellungen" ueber der auf zwei Zeilen gekappten Uebersicht.
    if (drill) {
      let loading = null;
      await swapRegion(content, () => {
        markLeaf();
        if (toolbar) renderToolbar(toolbar, content, { activeLeaf, domain: leafDomain });
        loading = renderLeafContent(content, activeLeaf, leafDomain, user, query);
        return loading;
      }, { direction: drill, fade: toolbar });
      await loading;
      return;
    }
    if (toolbar) renderToolbar(toolbar, content, { activeLeaf, domain: leafDomain });
    await renderLeafContent(content, activeLeaf, leafDomain, user, query);
    return;
  }
  const paintOverview = () => {
    renderOverview(content, domains, user);
    hydrateIcons(content);
    if (toolbar) renderToolbar(toolbar, content, {});
  };
  if (drill) {
    await swapRegion(content, () => {
      markLeaf();
      paintOverview();
    }, { direction: drill, fade: toolbar });
  } else paintOverview();
  revealOverviewSection(content, focusDomain?.id);
  if (page) watchSplit(container, page, { user, domainId: focusDomain?.id ?? null });
}

/** Nur fuer Tests (test-settings-navigation.js). */
export const __test = { awaitSections, SECTION_WAIT_MS, revealActiveNavigationLink, renderLeafContent, revealSectionsInOrder };
