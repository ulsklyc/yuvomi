import { t } from '/i18n.js';
import { navSectionLabelKey, navSectionEntryCounts } from '/shell/module-order.ts';
import { moreItemEl } from './nav-elements.ts';
import { secondaryMobileItems } from './nav-items.ts';
import type { NavItem } from './state.ts';
import { showHelpModal, confirmAndLogout, refreshModuleCounts } from './ports.ts';
import { showChangelogModal } from './changelog.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { createFocusTrap, setOverlayInteractive, returnFocus } from './focus.ts';
import { pushOverlay, dropOverlay } from '/utils/overlay-history.ts';
import { inertOutside } from '/utils/background-inert.ts';
import { paintMoreSheetBadges } from './nav-counts.ts';
import { shellState } from './state.ts';
import { wireSheetDrag } from '/utils/sheet-drag.ts';

// System-/Utility-Zeilen unter dem App-Launcher-Grid: Einstellungen (Route),
// Hilfe und Änderungen (Overlays). Vollbreite Listenzeilen — der ruhige,
// monochrome System-Cluster, klar abgesetzt vom farbigen Modul-Grid.
// `route` → navigierender <a> (aria-current-fähig); sonst Overlay-<button>.
function moreActionEl({ labelKey, icon, className = '', onClick, route, navHref }: {
  labelKey: string;
  icon: string;
  className?: string;
  onClick?: () => void;
  route?: string;
  navHref?: string;
}) {
  const label = t(labelKey);
  let el: HTMLAnchorElement | HTMLButtonElement;
  if (route) {
    el = document.createElement('a');
    el.href = navHref || route;
    el.dataset.route = route;
    if (navHref) el.dataset.navHref = navHref;
  } else {
    el = document.createElement('button');
    el.type = 'button';
  }
  el.className = `more-action ${className}`.trim();
  el.setAttribute('aria-label', label);
  if (onClick) el.addEventListener('click', onClick);

  const iconEl = document.createElement('i');
  iconEl.dataset.lucide = icon;
  iconEl.className = 'more-action__icon';
  iconEl.setAttribute('aria-hidden', 'true');

  const labelEl = document.createElement('span');
  labelEl.className = 'more-action__label';
  labelEl.textContent = label;
  el.append(iconEl, labelEl);
  return el;
}

/**
 * Baut den dynamischen Body des „Mehr“-Sheets: die Module als gruppierte
 * Zeilenliste in den Sektionen der Seitenleiste und darunter die monochrome
 * System-Reihe (Einstellungen · Hilfe · Änderungen · Abmelden).
 *
 * EINE ZEILENLISTE WIE IN DEN iOS-EINSTELLUNGEN, KEIN RASTER MEHR (R19, Ulas
 * 2026-10-16). Das Vierer-Raster je Sektion liess Luecken: Planen trug zwei
 * Kacheln, Finanzen eine, und das Blatt mass bei 390x844 724px (86 % des
 * Schirms) fuer zwoelf Ziele, von denen jede Gruppe ihre Reihe nur halb
 * fuellte. Eine Liste hat keine leeren Zellen: jede Gruppe ist so hoch, wie
 * sie Eintraege hat, der Name steht in voller Laenge auf einer Zeile (keine
 * Silbentrennung „Haushalts-hilfe" mehr), und das Zaehlbadge sitzt am Ende der
 * Zeile, wo der Blick es auf iOS sucht. Die Gruppen sind dieselben wie in der
 * Seitenleiste, mit derselben Regel fuer den Kopf (navSectionLabelKey: ueber
 * nur einem Eintrag steht keiner).
 *
 * Die System-Reihe bleibt eine Reihe aus vier Zielen: sie ist voll besetzt
 * (keine Luecke), monochrom (Meta, nicht Modul) und kostet als Reihe 64px
 * statt vier Zeilen.
 *
 * Gibt ZWEI Knoten in einem Array zurück (`.more-sheet__body`, der Scroller,
 * und `.more-sheet__foot`, die feste Systemreihe darunter, R21 S7); beide
 * Aufrufer spreizen das Ergebnis und bleiben davon unberührt.
 *
 * EINE Quelle der Wahrheit für renderAppShell() UND rebuildNavigation() —
 * beide Pfade müssen dieselbe Struktur erzeugen, sonst zerstört ein
 * Sprachwechsel / Modul-Toggle / Settings-Besuch das Layout.
 * Handle + Suchleiste bleiben davon unberührt (sie tragen Event-Wiring).
 */
/**
 * Die Module des Mehr-Blatts, gruppiert nach `section` in der gelieferten
 * Reihenfolge: je Sektion EINE Liste (`.more-sheet__list`), benannt wie in der
 * Seitenleiste. Ob eine Sektion einen Kopf bekommt, entscheidet ihre Groesse
 * IM BLATT (`labelCounts`, R23 D13): erst ab zwei Eintraegen gliedert ein Kopf
 * etwas. Die Favoriten der unteren Leiste fehlen hier; steht von „Planen" nur
 * noch ein Ziel im Blatt, steht es ohne Kopf da wie Budget.
 *
 * @param modules  bereits nach Sektion sortiert
 * @param labelCounts  Eintraege je Sektion im Blatt
 */
function moreSheetSections(modules: NavItem[], labelCounts: Map<number, number>) {
  const out: HTMLElement[] = [];
  let current: number | null | undefined;
  let list: HTMLElement | null = null;
  for (const item of modules) {
    const section = item.section ?? null;
    if (!list || section !== current) {
      current = section;
      list = document.createElement('div');
      list.className = 'more-sheet__list';
      const group = document.createElement('div');
      group.className = 'more-sheet__group';
      // EIN KOPF ERST AB ZWEI EINTRAEGEN - GEZAEHLT IM BLATT (R23, D13;
      // Critique G0 S-P2-3). R22 (D14) gab jeder Sektion ihren Namen, damit
      // Budget nicht als vierter Eintrag von „Menschen" las; der Kopf
      // „Finanzen" ueber genau einem Ziel kostete aber die Zeile, die Budget
      // bei 390x844 unter die Falz schob (y 703-751, Koerper endet 671). Jetzt
      // gilt dieselbe Regel wie in der Seitenleiste, gemessen an DIESER Liste:
      // ein einzelner Eintrag steht ohne Kopf, und der Abstand zwischen den
      // Gruppen (`.more-sheet__group + .more-sheet__group`) trennt ihn von der
      // Gruppe davor.
      const labelKey = section == null ? null : navSectionLabelKey(section, labelCounts.get(section));
      if (labelKey) {
        group.setAttribute('role', 'group');
        const labelId = `more-section-${section}`;
        group.setAttribute('aria-labelledby', labelId);
        const label = document.createElement('div');
        label.className = 'more-sheet__section-label';
        label.id = labelId;
        label.textContent = t(labelKey);
        group.append(label);
      }
      group.append(list);
      out.push(group);
    }
    list.appendChild(moreItemEl(item));
  }
  return out;
}

export function buildMoreSheetBody() {
  /* EIN scrollender Körper zwischen Griff und Suche und dem Blattrand.
   *
   * Das Blatt ist `position: fixed; bottom: 0` und hatte weder Obergrenze noch
   * Scroller: es wuchs nach OBEN aus dem Schirm. Gemessen bei 320x568 lag seine
   * Oberkante bei -142,6px, das Suchfeld komplett ausserhalb (-105,6 bis -67,0)
   * - fokussierbar per Tab, aber nicht ins Bild zu holen (Critique
   * 2026-08-13, P0). Der Deckel gehoert ans Blatt, das Scrollen an den Koerper:
   * so bleiben Griff und Suche stehen, wo die Hand sie sucht, und nur die
   * Gruppen wandern. Ein Sticky-Kopf haette dieselbe Wirkung, aber zwei
   * Hintergruende mehr zu verwalten. */
  const body = document.createElement('div');
  body.className = 'more-sheet__body';
  const nodes: HTMLElement[] = [];

  // Der Katalog-Hinweis („Alle Module … in den Einstellungen") lebt jetzt in
  // der Hilfe (buildHelpRows), nicht mehr als Dauer-Zeile über dem Grid — das
  // hält das Sheet ruhig und kompakt.

  // Einstellungen ist ein System-Ziel, kein Inhalts-Modul — es wandert aus dem
  // farbigen Grid in den System-Cluster, damit das Grid sauber aufgeht.
  const secondary = secondaryMobileItems();
  const settingsItem = secondary.find((item) => item.module === 'settings');

  // Je Sektion der Seitenleiste EIN Raster unter ihrem Namen. Die Sortierung
  // nach Sektion steckt schon in secondaryMobileItems() (sortNavigationItems);
  // hier wird sie nachgezeichnet, wie die Seitenleiste es tut - eine benannte
  // Gruppe (role="group" + aria-labelledby), damit die Ordnung auch hoerbar ist.
  const modules = secondary.filter((item) => item.module !== 'settings');
  const labelCounts = navSectionEntryCounts(modules);
  nodes.push(...moreSheetSections(modules, labelCounts));

  // DER FUSS STEHT FEST, NICHT IM SCROLLER (R21 S7, D7: "Mehr-Blatt mit
  // festem Fuss"). Einstellungen, Hilfe, Neuigkeiten und Abmelden lagen am
  // Ende des Koerpers: bei 390x844 stand die Reihe bei y 753-802 unter dem
  // Blattende (764), bei 375x667 ganz ausserhalb - erreichbar nur durch
  // Scrollen in einem Blatt, das nicht nach Scrollen aussieht. Sie stehen
  // jetzt als eigener Abschnitt unter dem Koerper; nur die Module scrollen.
  const foot = document.createElement('div');
  foot.className = 'more-sheet__foot';
  const divider = document.createElement('div');
  divider.className = 'more-sheet__divider';
  divider.setAttribute('aria-hidden', 'true');
  foot.appendChild(divider);

  // System-Reihe im selben Vierer-Raster (Icon-über-Label, monochrom).
  const system = document.createElement('div');
  system.className = 'more-sheet__system';
  if (settingsItem) {
    system.appendChild(moreActionEl({
      labelKey: 'nav.settings',
      icon: settingsItem.icon || 'settings',
      route: settingsItem.path,
      navHref: settingsItem.navHref,
    }));
  }
  system.appendChild(moreActionEl({
    labelKey: 'nav.help',
    icon: 'circle-help',
    className: 'more-item--help',
    onClick: () => {
      if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });
      showHelpModal();
    },
  }));
  system.appendChild(moreActionEl({
    labelKey: 'nav.changelog',
    icon: 'history',
    className: 'more-item--changelog',
    onClick: () => {
      if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });
      showChangelogModal();
    },
  }));
  /* Abmelden ist das vierte Ziel der Reihe, nicht mehr eine Zeile darunter.
   *
   * DER ANLASS FUER DIE EIGENE ZEILE IST WEG, NICHT NUR ALT. Gemessen bei
   * 390x844 lag der Mehr-Knopf bei x 266,6-329,0 / y 776,9-835,0, und
   * `elementFromPoint` lieferte an seinem MITTELPUNKT nach dem Oeffnen
   * `.more-item--logout` - derselbe Pixel oeffnete das Blatt und beendete die
   * Sitzung (Critique 2026-08-13, P0). Behoben hat das die Unterkante des
   * Blattes: seit `bottom: --nav-bottom-height` (layout.css) liegt ueber der
   * Leiste ueberhaupt kein Bedienelement des Blattes mehr. Die eigene Zeile war
   * die zweite Naht ueber derselben Wunde und kostet 60px Hoehe fuer eine
   * Ueberlappung, die es geometrisch nicht mehr geben kann.
   *
   * Es bleibt das LETZTE Ziel der Reihe, und das ist kein Zufall: es ist die
   * terminale Aktion, sie steht am Ende der Leserichtung, und der
   * Bestaetigungsdialog bleibt davor. */
  system.appendChild(moreActionEl({
    labelKey: 'settings.logout',
    icon: 'log-out',
    className: 'more-item--logout',
    onClick: () => {
      if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });
      // #more-btn synchron fokussieren, BEVOR das Modal öffnet: openModal
      // erfasst document.activeElement als previouslyFocused. Sonst landet der
      // Fokus nach „Abbrechen" auf <body> (das Sheet-Item ist dann inert).
      document.getElementById('more-btn')?.focus();
      confirmAndLogout();
    },
  }));

  // Die Spaltenzahl folgt der Besetzung: ohne Einstellungen (Modul abgeschaltet)
  // sind es drei Ziele, und drei Ziele in vier Spalten lassen eine Lücke, die
  // wie ein fehlendes Element aussieht.
  system.style.setProperty('--more-system-cols', String(system.children.length || 1));
  foot.appendChild(system);

  body.append(...nodes);
  // DER KOERPER SAGT, DASS ER WEITERGEHT (R22 D14). Bei 390x844 lagen 97px,
  // bei 375x667 287px Module unter der Kante - mit Haarlinie und fester
  // Systemreihe darunter sah das Blatt vollstaendig aus. Dieselbe Kantenblende
  // wie die Seitenleiste (has-fade-start/-end, layout.css).
  wireScrollFade(body, { axis: 'y' });
  return [body, foot];
}

/**
 * Öffnet/schließt das More-Sheet und die Backdrop.
 */
export function initMoreSheet(container: HTMLElement, openSearch: (() => void) | null) {
  const moreBtn  = container.querySelector<HTMLElement>('#more-btn')!;
  const backdrop = container.querySelector<HTMLElement>('#more-backdrop')!;
  const sheet    = container.querySelector<HTMLElement>('#more-sheet')!;
  if (!moreBtn || !backdrop || !sheet) return;
  let lastFocusedBeforeSheet: HTMLElement | null = null;
  const moreSheetTrap = createFocusTrap(sheet);
  const currentMoreBtn = () => container.querySelector<HTMLElement>('#more-btn') || moreBtn;

  // Der Marker der Zurueck-Geste, solange das Blatt offen ist (#871).
  let sheetOverlayToken: ReturnType<typeof pushOverlay> | null = null;
  // Die Seite hinter dem Blatt ist gesperrt, solange es offen ist
  // (utils/background-inert.ts). Abdunklung und Mehr-Knopf bleiben bedienbar:
  // beide schliessen das Blatt.
  let releaseSheetBackground: (() => void) | null = null;

  function openSheet() {
    lastFocusedBeforeSheet = document.activeElement as HTMLElement | null;
    sheetOverlayToken = pushOverlay(() => closeSheet());
    setOverlayInteractive(sheet, true);
    releaseSheetBackground?.();
    releaseSheetBackground = inertOutside(sheet, { keep: [backdrop, currentMoreBtn()] });
    sheet.addEventListener('keydown', moreSheetTrap);
    backdrop.classList.add('more-backdrop--visible');
    currentMoreBtn().setAttribute('aria-expanded', 'true');
    sheet.querySelector<HTMLElement>('#more-sheet-search, [data-route]')?.focus();
    if (window.lucide) window.lucide.createIcons({ el: sheet });
    /* ZUERST AUS DEM SPEICHER, DANN NACHZIEHEN.
     *
     * Der Speicher ist beim Oeffnen in der Regel schon warm: seit #868 holt
     * ihn der Shell-Aufbau, weil die Nav-Badges daran haengen. Ohne die erste
     * Zeile faenden die Kacheln davon nichts - `refreshModuleCounts()` gaebe
     * innerhalb seiner TTL `false` zurueck („nichts Neues"), und die Wache
     * darunter uebersprang das Zeichnen. Die Kacheln blieben dann bis zu 60
     * Sekunden nach dem Anmelden leer, obwohl die Zahlen im Speicher lagen -
     * derselbe Fehler, den dieser Fix fuer die Nav-Badges behebt, nur eine
     * Ebene versetzt.
     *
     * Das Nachziehen bleibt: das Sheet steht sofort, frische Zahlen kommen,
     * sobald die Antwort da ist. */
    paintMoreSheetBadges(sheet);
    refreshModuleCounts().then((fresh) => {
      if (fresh && sheet.getAttribute('aria-hidden') !== 'true') paintMoreSheetBadges(sheet);
    });
  }

  function closeSheet({ restoreFocus = true }: { restoreFocus?: boolean } = {}) {
    if (sheet.getAttribute('aria-hidden') === 'true') return;
    if (sheetOverlayToken !== null) {
      const token = sheetOverlayToken;
      sheetOverlayToken = null;
      dropOverlay(token);
    }
    setOverlayInteractive(sheet, false);
    shellState._sheetClosingSince = performance.now();
    releaseSheetBackground?.();
    releaseSheetBackground = null;
    sheet.removeEventListener('keydown', moreSheetTrap);
    backdrop.classList.remove('more-backdrop--visible');
    currentMoreBtn().setAttribute('aria-expanded', 'false');
    if (restoreFocus) returnFocus(lastFocusedBeforeSheet || currentMoreBtn());
  }

  container.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('#more-btn')) return;
    e.preventDefault();
    const isOpen = sheet.getAttribute('aria-hidden') === 'false';
    if (isOpen) closeSheet();
    else openSheet();
  });

  backdrop.addEventListener('click', () => closeSheet());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sheet.getAttribute('aria-hidden') === 'false') {
      closeSheet();
    }
  });

  /* WISCHEN SCHLIESST NUR VOM ANFANG DER LISTE AUS - ODER VOM GRIFF.
   *
   * Vorher schloss jede Abwaertsbewegung ueber 60px das Blatt, egal wo sie
   * begann. Seit `.more-sheet__body` scrollt (die Obergrenze gegen den
   * Blattueberstand bei 320px), IST diese Geste auch das Zurueckscrollen in den
   * Gruppen: wer unten steht und nach oben zurueckwischt, bewegt den Finger
   * abwaerts und schloss damit das Blatt (PR-Review #754). Der Stand wird beim
   * BEGINN der Geste gemerkt, nicht am Ende.
   *
   * Die Geste selbst ist seit der Re-Critique 2026-09-27 dieselbe wie am
   * Dialog-Sheet (utils/sheet-drag.ts): das Blatt geht 1:1 mit, schliesst ab
   * 80px ODER bei einem Flick, federt sonst zurueck. Vorher entschied erst
   * `touchend` ab 60px, und das Blatt stand waehrenddessen still. */
  wireSheetDrag(sheet, {
    scroller: () => sheet.querySelector('.more-sheet__body'),
    onDismiss: () => closeSheet(),
    resetAfterDismiss: true,
    // Die Abdunklung folgt dem Zug (R18): der Backdrop ist ein eigenes Element.
    dim: () => backdrop,
  });

  sheet.addEventListener('click', (e) => {
    if ((e.target as Element).closest('[data-route]')) closeSheet({ restoreFocus: false });
  });

  const moreSearchBar = sheet.querySelector('#more-sheet-search');
  if (moreSearchBar && openSearch) {
    const triggerSearch = () => {
      // Sheet sofort (ohne Slide-Animation) schließen, damit nur eine Animation abläuft
      sheet.style.transition = 'none';
      closeSheet({ restoreFocus: false });
      requestAnimationFrame(() => {
        openSearch();
        sheet.style.transition = '';
      });
    };
    moreSearchBar.addEventListener('click', triggerSearch);
  }

  window._closeMoreSheet = closeSheet;
}
