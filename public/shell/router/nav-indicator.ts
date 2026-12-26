import { isDesktopViewport } from './fab-dock.ts';
import { shellState } from './state.ts';

/** The token tells a later placement from the one whose frame is still pending. */
type NavIndicator = HTMLElement & { _placeToken?: number };

/**
 * Setzt einen Aktiv-Indikator. Die ERSTE Platzierung eines frisch gebauten
 * Indikators springt: er entsteht bei translate 0, also auf dem ersten Eintrag,
 * und glitt beim Laden (und nach jedem Neubau der Leiste) sichtbar vom ersten
 * Eintrag zum aktiven - gemessen 150ms von "Uebersicht" zu "Kalender". Gleiten
 * ist die Antwort auf einen Wechsel, nicht auf das Erscheinen.
 *
 * "Platziert" ist nur ein GEZEICHNETER Indikator. Die Sidebar ist unter 1024px
 * ausgeblendet, die Tab-Leiste darueber; der jeweils verborgene Indikator hat
 * keine Geometrie. Wurde er trotzdem markiert, glitt er beim Drehen eines
 * Tablets ueber die Schwelle aus der Nullposition herein (Codex-Review zu #2025).
 *
 * `instant` springt auch einen platzierten Indikator: im Seitentausch steht er
 * im Frame des neuen Inhalts am Ziel (Critique R22, D1).
 */
function placeNavIndicator(indicator: NavIndicator, apply: () => void, instant = false) {
  const first = instant || indicator.dataset.placed !== '1';
  if (first) indicator.style.transition = 'none';
  apply();
  if (!first) return;
  // DER SPRUNG BRAUCHT KEIN SOFORTIGES LAYOUT (Critique R24 S12): damit
  // `transition: none` gilt, genuegt EIN berechneter Stil mit dem neuen Wert -
  // den rechnet das naechste Bild ohnehin. Bis dahin las hier
  // `getBoundingClientRect()` und legte im Seitenwechsel die eben eingesetzte
  // Zielseite ein zweites Mal aus (4x CPU ~17 ms in der Rueckkehr zur
  // Uebersicht). Freigegeben wird nach dem gemalten Bild; markiert wird nur
  // ein Indikator mit gezeichneter Box.
  const token = (indicator._placeToken ?? 0) + 1;
  indicator._placeToken = token;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (indicator._placeToken !== token) return;
    indicator.style.transition = '';
    if (indicator.checkVisibility ? indicator.checkVisibility() : indicator.getClientRects().length) indicator.dataset.placed = '1';
  }));
}

/**
 * Laesst die Pille des gepinnten Eintrags von einer Bildschirmhoehe her an
 * ihren Platz gleiten (FLIP): erst ohne Uebergang auf den Startpunkt, dann
 * mit dem Uebergang der Pille (layout.css, reduced-motion schaltet ihn ab)
 * zurueck auf null. `fromTop` null heisst: ohne Weg einblenden.
 */
function glidePillFrom(pill: HTMLElement, fromTop: number | null, instant = false) {
  if (pill.style.opacity !== '0') return;
  if (fromTop != null && !instant) {
    pill.style.opacity = '';
    startGlideAt(pill, fromTop - pill.getBoundingClientRect().top);
  }
  pill.style.transform = '';
  pill.style.opacity = '';
}

/** Setzt eine Pille ohne Uebergang auf einen Startpunkt; der naechste Wert gleitet. */
function startGlideAt(pill: HTMLElement, y: number) {
  pill.style.transition = 'none';
  pill.style.transform = `translateY(${y}px)`;
  pill.getBoundingClientRect();
  pill.style.transition = '';
}

/**
 * Positioniert den morphenden Indikator in der Sidebar auf dem aktiven Nav-Item.
 */
export function positionSidebarIndicator(instant = false) {
  // NUR DIE SICHTBARE LEISTE MISST (Critique R22-F, F2.1): unter 1024px ist
  // die Seitenleiste `display: none` und ihr Indikator ohne Geometrie - das
  // Messen zwang trotzdem Stil und Layout der ganzen neuen Seite in den Frame
  // des Wechsels (Aufgaben mobil 4x CPU: 7-8 ms, je Aufruf). Wer die Schwelle
  // ueberquert, platziert ueber `resize`; placeNavIndicator markiert ohnehin
  // nur Gezeichnetes.
  if (!isDesktopViewport()) return;
  const container = document.querySelector('.nav-sidebar__items');
  const indicator = container?.querySelector<HTMLElement>('.nav-sidebar__indicator');
  if (!container || !indicator) return;
  const active = container.querySelector<HTMLElement>('.nav-item[aria-current="page"]');
  const pinnedPill = document.querySelector<HTMLElement>('.nav-sidebar > .nav-item--pinned-end > .nav-sidebar__indicator--pinned');
  if (!active) {
    // Der gepinnte Eintrag (Einstellungen) ist aktiv: seine eigene Pille
    // gleitet von dort her, wo die Listenpille gerade stand, und die
    // Listenpille tritt ab. Ohne sichtbare Vorgaengerin erscheint sie still.
    if (pinnedPill?.parentElement?.getAttribute('aria-current') === 'page') {
      const from = indicator.style.opacity !== '0' && indicator.getClientRects().length
        ? indicator.getBoundingClientRect().top : null;
      glidePillFrom(pinnedPill, from, instant);
    }
    indicator.style.opacity = '0';
    return;
  }
  // Zurueck in die Liste: die Listenpille startet an der Stelle der
  // gepinnten (unterhalb der Liste, vom Scroller beschnitten) und gleitet
  // herauf - dieselbe Bewegung in die Gegenrichtung.
  // Nur ein schon platzierter Indikator gleitet - die erste Platzierung
  // springt weiter (placeNavIndicator).
  if (!instant && pinnedPill && pinnedPill.style.opacity !== '0' && indicator.dataset.placed === '1') {
    startGlideAt(indicator, pinnedPill.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop);
  }
  if (pinnedPill) pinnedPill.style.opacity = '0';
  // Aktives Item in den Sichtbereich holen (Audit F-01): bei überlaufender
  // Liste lagen Item UND Pille sonst unsichtbar unterhalb der Falte — die
  // Navigation verlor ihren „Du bist hier"-Anker. Manuelles Scrollen statt
  // scrollIntoView, damit garantiert nur dieser Container scrollt. Nur wenn das
  // Item wirklich außerhalb liegt: rebuildNavigation() stellt die Scroll-Position
  // vorher wieder her, ein sichtbares Item wird also nie mehr verschoben.
  const margin = 8;
  const top = active.offsetTop;
  const bottom = top + active.offsetHeight;
  if (top < container.scrollTop + margin) {
    container.scrollTop = Math.max(0, top - margin);
  } else if (bottom > container.scrollTop + container.clientHeight - margin) {
    container.scrollTop = bottom - container.clientHeight + margin;
  }
  // Pille vertikal im Item zentrieren — aus realen Höhen, token-unabhängig.
  // offsetTop ist scroll-unabhängig relativ zum (position:relative) Container.
  const centerOffset = (active.offsetHeight - indicator.getBoundingClientRect().height) / 2;
  placeNavIndicator(indicator, () => {
    indicator.style.transform = `translateY(${top + centerOffset}px)`;
    indicator.style.opacity = '';
  }, instant);
}

// Seitliche Luft zur Slot-Kante und Maximalbreite der Aktiv-Kapsel. Eine
// slot-breite Pille lief im ersten/letzten Tab bis an die Bar-Kante, wo ihre
// Rundung gekappt wurde (#569-Nachtrag); begrenzt bleibt sie eine Kapsel hinter
// dem Icon statt einer randlosen Kachel.
const TAB_INDICATOR_INSET = 4;
const TAB_INDICATOR_MAX_WIDTH = 64;
interface TabGeometry { key: string; width: number; height: number; top: number; left: number }
const _tabGeom = new WeakMap<Element, TabGeometry>();

function tabGeometry(nav: Element, active: Element) {
  const key = `${shellState._tabGeomEpoch}|${nav.className}`;
  const cached = _tabGeom.get(active);
  if (cached?.key === key) return cached;
  const nr = nav.getBoundingClientRect();
  const ar = active.getBoundingClientRect();
  const well = active.querySelector('.nav-item__icon-well');
  const wr = well ? well.getBoundingClientRect() : ar;
  const width = Math.max(
    wr.width,
    Math.min(ar.width - TAB_INDICATOR_INSET * 2, TAB_INDICATOR_MAX_WIDTH),
  );
  const geometry = {
    key,
    width,
    height: wr.height,
    // clientTop: der Indikator sitzt in der Padding-Box der Bar, das Rect an der
    // Border-Kante - ohne den Abzug sitzt die Kapsel 1px zu tief.
    top: wr.top - nr.top - nav.clientTop,
    left: ar.left - nr.left + (ar.width - width) / 2,
  };
  _tabGeom.set(active, geometry);
  return geometry;
}

/** Misst das gedrueckte Ziel, solange das Layout noch das der alten Seite ist. */
export function warmTabGeometry(event: Event) {
  const item = (event.target as Element | null)?.closest?.('.nav-bottom__items .nav-item');
  const nav = item?.closest('.nav-bottom');
  if (item && nav && !isDesktopViewport()) tabGeometry(nav, item);
}

export function positionTabIndicator(instant = false) {
  // Dasselbe umgekehrt: ab 1024px ist die Tab-Leiste verborgen (layout.css).
  if (isDesktopViewport()) return;
  const nav = document.querySelector('.nav-bottom');
  const indicator = nav?.querySelector<HTMLElement>('.nav-bottom__indicator');
  if (!indicator || !nav) return;
  const active = document.querySelector(
    '.nav-bottom__items .nav-item[aria-current="page"], .nav-bottom__items .nav-item--active',
  );
  if (!active) {
    indicator.style.opacity = '0';
    return;
  }
  const { width, height, top, left } = tabGeometry(nav, active);
  placeNavIndicator(indicator, () => {
    indicator.style.width = `${width}px`;
    indicator.style.height = `${height}px`;
    indicator.style.transform = `translate(${left}px, ${top}px)`;
    indicator.style.opacity = '';
  }, instant);
}
