/**
 * The bottom navigation capsule: its height for the layout, and minimizing on scroll.
 */

/**
 * DIE ECHTE HOEHE DER TAB-KAPSEL, NICHT DIE TOKEN-HOEHE (Review zu #1475).
 *
 * `.nav-bottom__items` traegt `min-height: var(--nav-height-mobile)` und darf
 * wachsen: lange Labels brechen auf engen Geraeten und in langen Sprachen auf
 * zwei Zeilen um, statt zu clippen (layout.css). Die Zone darunter - der
 * Nachlauf `--nav-tail`, und alles, was ueber der Leiste steht (Mehr-Blatt,
 * Toast- und Pillenstapel, Installationsbanner) - rechnete fest mit 60px. Die Kapsel wurde
 * hoeher als ihre Reserve, und die letzte Zeile jeder Seite lag teilweise
 * unter dem Glas.
 *
 * Gemessen, nicht gerechnet, aus demselben Grund wie beim Installationsbanner
 * (`--install-prompt-height`): ob ein Label umbricht, haengt an Text, Sprache
 * und Breite. `--nav-bottom-height` (tokens.css) liest den Wert mit der
 * Token-Hoehe als Rueckfall - ohne Messung (kein ResizeObserver, Kapsel nicht
 * gerendert) gilt wieder genau die alte Rechnung.
 *
 * @param items - die Kapsel `.nav-bottom__items`
 * @param root - Traeger der Variable
 */
export function watchNavCapsuleHeight(items: HTMLElement | null | undefined, root: HTMLElement = document.documentElement): ResizeObserver | null {
  if (!items || typeof ResizeObserver !== 'function') return null;
  const observer = new ResizeObserver(([entry]) => {
    // Eine ersetzte Kapsel (Neuaufbau der Navigation) meldet beim Abhaengen 0 -
    // sie darf den Wert ihrer Nachfolgerin nicht raeumen.
    if (!items.isConnected) {
      observer.disconnect();
      return;
    }
    // Minimiert (watchNavMinimize) oder auf dem Rueckweg zaehlt die Kapsel
    // nicht: die Zone darunter haelt die ausgefahrene Hoehe, sonst rueckten
    // Nachlauf und Toasts bei jedem Scroll um 8px.
    if (items.closest?.('.nav-bottom--minimized, .nav-bottom--settling')) return;
    const height = entry?.borderBoxSize?.[0]?.blockSize ?? (entry?.target as HTMLElement | undefined)?.offsetHeight ?? 0;
    // 0 heisst: nicht gerendert (Desktop mit Sidebar, Wand-Modus).
    // Ungerundet: aufgerundet reservierte die Zone bei 60,09px schon 61, und
    // jede Flaeche ueber der Leiste rueckte auf allen Telefonen 1px hoch.
    if (height > 0) root.style.setProperty('--nav-capsule-height', `${height}px`);
    else root.style.removeProperty('--nav-capsule-height');
  });
  observer.observe(items);
  return observer;
}

/**
 * DIE KAPSEL MACHT BEIM LESEN PLATZ (iOS-26-Muster, Critique R19 / Entscheidung
 * Ulas 2026-10-16). Wer im Inhalt abwaerts scrollt, liest: die Kapsel minimiert
 * sich - Labels blenden aus, sie wird flacher, der FAB bleibt. Aufwaerts, oben
 * und am Seitenende faehrt sie wieder aus; dort sucht man den naechsten Ort.
 *
 * Die Entscheidung ist eine reine Funktion, damit Schwellen und Ausnahmen ohne
 * DOM pruefbar sind. `travel` sammelt die Strecke in EINER Richtung - ein
 * Zittern von 3px gegen die Leserichtung setzt sie zurueck, statt die Kapsel
 * pendeln zu lassen.
 *   - oben (`top` <= 8) und am Ende (Rest <= 2): immer ausgefahren
 *   - abwaerts >= NAV_MINIMIZE_DOWN, und nur aus einer Nutzergeste (`gesture`):
 *     ein Scroll-Restore oder `scrollIntoView` liest nicht
 *   - nahe am Ende (Rest < NAV_MINIMIZE_REST) minimiert sie nicht mehr: ein
 *     kurzer Wisch hoch und runter klappte sie ein und am Ende sofort aus (#3577)
 *   - aufwaerts >= NAV_MINIMIZE_UP: ausgefahren, auch im Nachschwung ohne
 *     Geste - sonst bliebe die Kapsel nach einem Wisch an den Anfang klein
 */
export const NAV_MINIMIZE_DOWN = 24;

type NavMinimizeState = { minimized: boolean; travel: number };
type NavMinimizeStep = { top: number; max: number; delta: number; gesture: boolean };
type NavPillInput = {
  first: { left: number; right: number };
  active: { left: number; right: number; width: number };
  padStart: number;
  border?: number;
  rtl?: boolean;
};
type NavMinimizeOptions = { doc?: Document; settleMs?: number };
type NavMinimizeHandle = { nav: HTMLElement; expand: () => void; destroy: () => void };


export const NAV_MINIMIZE_UP = 16;
export const NAV_MINIMIZE_REST = 240;

export function nextNavMinimized(state: NavMinimizeState, { top, max, delta, gesture }: NavMinimizeStep): NavMinimizeState {
  if (top <= 8 || max - top <= 2) return { minimized: false, travel: 0 };
  if (!delta) return state;
  const travel = Math.sign(delta) === Math.sign(state.travel) ? state.travel + delta : delta;
  if (travel <= -NAV_MINIMIZE_UP) return { minimized: false, travel };
  if (travel >= NAV_MINIMIZE_DOWN && gesture && max - top >= NAV_MINIMIZE_REST) return { minimized: true, travel };
  return { minimized: state.minimized, travel };
}

/**
 * DIE MINIMIERTE KAPSEL IST EINE PILLE (R20, Entscheidung Ulas 2026-10-17,
 * Messlatte iOS 26 Tab-Bar-Minimize). R19 machte sie nur flacher und gewann
 * 8px; jetzt schrumpft sie an ihrer Startkante auf das aktive Ziel: die
 * anderen Tabs blenden aus, das aktive gleitet per `translate` an den Anfang,
 * die Kapsel wird so breit wie dieses eine Ziel plus ihr Polster rundum. Der
 * FAB bleibt an seinem Platz.
 *
 * Reine Rechnung, damit sie ohne DOM pruefbar ist. Alle Werte stammen aus der
 * AUSGEFAHRENEN Kapsel (gemessen vor dem Umschalten):
 *   - `width`: Polster + Ziel (hoechstens 64px) + Polster + Rand (Border-Box)
 *   - `shift`: wie weit das aktive Ziel zum ersten wandert (in RTL nach rechts)
 *   - `itemWidth`: die Breite, auf der die Tabs waehrenddessen stehen bleiben -
 *     schrumpfte ihr Flex-Slot mit, wanderten sie (und das aktive verzoege)
 */
export const NAV_PILL_MAX_INNER = 64;

export function navPillGeometry({ first, active, padStart, border = 0, rtl = false }: NavPillInput): { width: number; shift: number; itemWidth: number } {
  // Am Tablet ist ein Slot ~100px breit; die Pille bleibt trotzdem eine
  // Pille (hoechstens NAV_PILL_MAX_INNER Inhalt), das Ziel steht mittig darin
  // und ragt seitlich unter die Kante - sichtbar und tippbar bleiben 64px.
  const inner = Math.min(active.width, NAV_PILL_MAX_INNER);
  const centre = (active.width - inner) / 2;
  const shift = rtl ? first.right - active.right + centre : first.left - active.left - centre;
  return {
    width: padStart * 2 + inner + border * 2,
    shift,
    itemWidth: active.width,
  };
}

/** Ein Ziel der Kapsel, das gerade gezeichnet wird (der Kuechen-Tab fehlt je nach Modulen). */
const isShownNavItem = (el: Element): boolean => Boolean(el?.classList?.contains('nav-item') && el.getClientRects?.().length);

/**
 * Misst die Pille an der ausgefahrenen Kapsel und schreibt sie als Variablen
 * an `.nav-bottom` (layout.css liest sie im minimierten Zustand). Das aktive
 * Ziel traegt `.nav-item--pill`. Ohne aktives Ziel (Einstellungen ueber Mehr
 * ohne Markierung) steht das erste in der Pille.
 */
function measureNavPill(nav: HTMLElement): void {
  const items = nav.querySelector?.('.nav-bottom__items');
  if (!items) return;
  const tabs = [...items.children].filter(isShownNavItem);
  if (!tabs.length) return;
  const active = tabs.find((el) => el.matches('[aria-current="page"], .nav-item--active')) ?? tabs[0];
  const cs = getComputedStyle(items);
  const rtl = cs.direction === 'rtl';
  const g = navPillGeometry({
    first: tabs[0].getBoundingClientRect(),
    active: active.getBoundingClientRect(),
    padStart: parseFloat(rtl ? cs.paddingRight : cs.paddingLeft) || 0,
    border: parseFloat(cs.borderLeftWidth) || 0,
    rtl,
  });
  nav.style.setProperty('--nav-pill-width', `${g.width}px`);
  nav.style.setProperty('--nav-pill-shift', `${g.shift}px`);
  nav.style.setProperty('--nav-item-width', `${g.itemWidth}px`);
  for (const tab of tabs) tab.classList.toggle('nav-item--pill', tab === active);
  // FLACHER PER `scale` (R21, layout.css): der Faktor von der ausgefahrenen
  // auf die minimierte Hoehe und sein Kehrwert fuer die Ziele.
  const flat = navFlatScale(items.getBoundingClientRect().height, flatCapsuleHeight(nav));
  if (flat) {
    nav.style.setProperty('--nav-flat-scale', String(flat.scale));
    nav.style.setProperty('--nav-flat-unscale', String(flat.unscale));
  }
}

/**
 * Der Stauchfaktor der minimierten Kapsel (R21). Rein, damit der Test die
 * Rechnung pruefen kann. Null, wenn nichts zu stauchen ist.
 * @param full  ausgefahrene Hoehe (px)
 * @param flat  minimierte Hoehe (px)
 */
export function navFlatScale(full: number, flat: number): { scale: number; unscale: number } | null {
  if (!(full > 0) || !(flat > 0) || flat >= full) return null;
  const round = (n: number): number => Math.round(n * 1e4) / 1e4;
  return { scale: round(flat / full), unscale: round(full / flat) };
}

/**
 * Die minimierte Hoehe in px - aus `--nav-height-minimized`, aufgeloest am
 * Browser statt in JS nachgerechnet (der Token ist ein calc() aus Zielgroesse
 * und Abstand). Ein unsichtbarer Messfuehler in der Zone, einmal je Kapsel.
 */
function flatCapsuleHeight(nav: HTMLElement): number {
  let probe = nav.querySelector?.(':scope > .nav-bottom__probe');
  if (!probe && nav.ownerDocument?.createElement) {
    probe = nav.ownerDocument.createElement('span');
    probe.className = 'nav-bottom__probe';
    probe.setAttribute('aria-hidden', 'true');
    nav.appendChild(probe);
  }
  if (!probe || typeof getComputedStyle !== 'function') return 0;
  return parseFloat(getComputedStyle(probe).minHeight) || 0;
}

/**
 * Verdrahtet `nextNavMinimized` an die Bottom-Nav. Zugehoert wird jedem
 * senkrechten Scrollport im Inhalt (`.app-content` und die eigenen Ports der
 * gedeckelten Module) - Dialoge, Blaetter und Popover zaehlen nicht, sie
 * liegen ueber der Seite. Waagerechte Leisten aendern `scrollTop` nicht und
 * fallen damit von selbst heraus.
 *
 * KEIN LAYOUT-SHIFT: die Kapsel liegt ausser Fluss, und ihre Hoehe zaehlt nur
 * ausgefahren - `watchNavCapsuleHeight` misst nicht, solange sie minimiert ist
 * oder zurueckgleitet (`--settling`). Nachlauf, Toasts und Mehr-Blatt stehen
 * also still; nur der FAB rueckt in die flachere Kapsel nach (layout.css).
 *
 * @param nav - `.nav-bottom`
 */
export function watchNavMinimize(nav: HTMLElement | null | undefined, { doc = document, settleMs = 450 }: NavMinimizeOptions = {}): NavMinimizeHandle | null {
  if (!nav) return null;
  const last = new WeakMap<Element, number>();
  let state: NavMinimizeState = { minimized: false, travel: 0 };
  let gestureAt = -Infinity;
  let settleTimer: ReturnType<typeof setTimeout> | number = 0;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const apply = (minimized: boolean): void => {
    if (minimized === nav.classList.contains('nav-bottom--minimized')) return;
    clearTimeout(settleTimer);
    // Gemessen wird ausgefahren - im Rueckweg (`--settling`) stehen die Tabs
    // noch auf der alten Breite, das ist dieselbe Geometrie.
    if (minimized) measureNavPill(nav);
    nav.classList.toggle('nav-bottom--minimized', minimized);
    doc.documentElement.classList.toggle('nav-minimized', minimized);
    // Zurueck gleitet sie ueber Zwischenhoehen - die duerfen die Zone nicht
    // verschieben. Nach der Transition gilt wieder die Messung.
    nav.classList.toggle('nav-bottom--settling', !minimized);
    if (!minimized) settleTimer = setTimeout(() => nav.classList.remove('nav-bottom--settling'), settleMs);
  };

  const inContent = (el: unknown): el is Element => el instanceof Element
    && Boolean(el.closest('.app-content'))
    && !el.closest('dialog, [popover], .modal-overlay, .more-sheet');

  const onGesture = (e: Event): void => { if (inContent(e.target)) gestureAt = now(); };
  const onScroll = (e: Event): void => {
    const port = e.target;
    if (!inContent(port)) return;
    // Nur wo die Kapsel steht (unter 1024px); am Desktop gibt es nichts zu minimieren.
    if (!nav.getClientRects().length) return;
    const top = port.scrollTop;
    const prev = last.get(port) ?? top;
    last.set(port, top);
    state = nextNavMinimized(state, {
      top,
      max: port.scrollHeight - port.clientHeight,
      delta: top - prev,
      gesture: now() - gestureAt < 1200,
    });
    apply(state.minimized);
  };
  const GESTURES = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'];
  doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
  for (const type of GESTURES) doc.addEventListener(type, onGesture, { capture: true, passive: true });

  const expand = () => { state = { minimized: false, travel: 0 }; apply(false); };
  // EIN TIPP AUF DIE PILLE FAEHRT SIE AUS - er navigiert nicht und fuehrt
  // auch nicht nach oben (das taete der Tipp auf den aktiven Tab). Gemerkt
  // beim Druck: der Fokus, den der Browser dabei setzt, faehrt die Kapsel per
  // `:focus-within` schon aus, bevor der `click` kommt.
  let pillTap = false;
  const onPillDown = () => { pillTap = nav.classList.contains('nav-bottom--minimized'); };
  const onPillClick = (e: MouseEvent): void => {
    if (!pillTap) return;
    pillTap = false;
    e.preventDefault();
    e.stopPropagation();
    expand();
    // Bliebe der Fokus im Tab, haelt `:focus-within` die Kapsel offen, und
    // sie minimierte beim naechsten Lesen nicht mehr.
    if (e.detail > 0) (e.target as Element | null)?.closest?.<HTMLElement>('.nav-item')?.blur?.();
  };
  nav.addEventListener?.('pointerdown', onPillDown, { capture: true, passive: true });
  nav.addEventListener?.('click', onPillClick, { capture: true });

  return {
    nav,
    expand,
    destroy: () => {
      clearTimeout(settleTimer);
      doc.removeEventListener('scroll', onScroll, { capture: true });
      for (const type of GESTURES) doc.removeEventListener(type, onGesture, { capture: true });
      nav.removeEventListener?.('pointerdown', onPillDown, { capture: true });
      nav.removeEventListener?.('click', onPillClick, { capture: true });
      // Der Root-Zustand gehoert der Kapsel, die ihn gesetzt hat; eine
      // Nachfolgerin beginnt ausgefahren.
      doc.documentElement.classList.remove('nav-minimized');
    },
  };
}

/**
 * Haelt die Minimierung an DER Kapsel, die gerade steht (Review #2049).
 * renderAppShell() baut die Shell bei Logout/Login neu; der Minimierer der
 * alten Kapsel hing an einem abgehaengten Knoten, und die neue minimierte nie.
 * Dieselbe Kapsel behaelt ihren Minimierer, eine neue bekommt einen neuen,
 * der alte haengt ab.
 *
 * @param nav - die aktuelle `.nav-bottom`
 */
export function bindNavMinimize(current: NavMinimizeHandle | null | undefined, nav: HTMLElement | null | undefined, opts?: NavMinimizeOptions): NavMinimizeHandle | null {
  if (current && current.nav === nav) return current;
  if (current) current.destroy();
  return watchNavMinimize(nav, opts);
}
