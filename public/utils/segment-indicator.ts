/**
 * Modul: Gleitender Auswahl-Indikator (geteilt) - EINE Auswahl-Bewegung fuer
 *        jede Segment- und Tab-Leiste.
 * Zweck: Eine Kapsel HINTER den Labels, die vom alten zum neuen Eintrag
 *        gleitet, waehrend die Worte stehen - Apples Segmented Control.
 *
 * WARUM GETEILT (Re-Critique 2026-09-27, A1 P2-2 / P1 #2): die Kueche hatte
 * die gleitende Kapsel (utils/kitchen-tabs.ts), Gesundheit und Schichtplan
 * nutzen dieselbe `.sub-tabs-bar` und sprangen nur per Farbwechsel, ebenso
 * Budget-Tabs, Kalender-Ansicht, Aufgaben Liste/Kanban und `.segmented`. Drei
 * Auswahl-Bewegungen in einer App. Der Baustein ist hier herausgeloest; die
 * Kueche ist sein erster Nutzer.
 *
 * WIE: `attachSegmentIndicator(bar)` einmal nach dem Rendern. Danach folgt
 * die Kapsel von selbst:
 *   - ein MutationObserver sieht, wenn der aktive Eintrag wechselt (Klasse
 *     oder `aria-selected`/`aria-pressed`/`aria-checked`/`aria-current`) -
 *     `wireTablist().setActive`, `selectSubTab` und handgeschriebene
 *     Klassenwechsel brauchen keinen eigenen Aufruf; die Kapsel gleitet;
 *   - ein ResizeObserver (Leiste als BORDER-Box, Eintraege, Elternteil)
 *     zieht sie nach Schrift, Badge, Breakpoint oder Seitenleiste nach.
 *     Die Border-Box ist der Punkt: beim Ein-/Ausklappen der Seitenleiste
 *     waechst die Leiste um ihr Polster (`--page-inline-pad` zentriert die
 *     Spalte), ihre Content-Box bleibt 1280px, und ein Beobachter der
 *     Content-Box meldete nichts - die Kuechen-Kapsel stand danach 16-20px
 *     neben ihrem Tab (A1 P2-1, gemessen 417 gegen 437).
 * Baut ein Modul seine Leiste bei jedem Wechsel NEU, gibt es `key` mit: die
 * neue Kapsel gleitet dann von der Stelle, an der die alte zuletzt stand.
 *
 * BEWEGUNG: `--duration-lg` + `--ease-out` (tokens.css), per Web Animations
 * (eine CSS-Transition bricht ab, wenn die Leiste beim Seitentausch neu
 * eingehaengt wird). Animiert wird NUR `transform` - auch ein Breitenwechsel:
 * die Kapsel steht sofort in ihrer Zielgroesse und startet als `scale()` auf
 * die alte (FLIP). Bis 2026-10-16 liefen Breite und Hoehe als eigene
 * Keyframes mit; die laufen auf dem Hauptthread, und im Kalender blockierte
 * der Wochenaufbau ihn 350ms - die Kapsel stand still und sprang (Critique
 * 2026-10-16, A5). Eine reine transform-Animation laeuft im Compositor weiter.
 * Preis: waehrend der 250ms ist die Rundung um den Breitenquotienten verzerrt
 * (Monat -> Tag am Desktop rund 0,7) - kaum sichtbar, ein Sprung war es.
 * Wer nach dem Wechsel teuer neu baut, wartet vorher `afterGlideStart()` ab:
 * erst dann ist die Bewegung beim Compositor angekommen.
 * Reduzierte Bewegung: die Kapsel springt.
 *
 * CSS (sub-tabs.css, global): `.seg-indicator` ist die Kapsel, die Leiste
 * bekommt `.has-seg-indicator`, der aktive Eintrag `[data-seg-active]` und
 * gibt dort seine eigene Flaeche ab - ohne JS bleibt alles wie vorher.
 */

export const SEGMENT_INDICATOR_CLASS = 'seg-indicator';

const DEFAULT_ACTIVE = [
  '.sub-tab--active',
  '.is-active',
  '[aria-selected="true"]',
  '[aria-pressed="true"]',
  '[aria-checked="true"]',
  '[aria-current="page"]',
].join(', ');

const WATCHED_ATTRS = ['class', 'aria-selected', 'aria-pressed', 'aria-checked', 'aria-current', 'hidden'];

type SegBox = { x: number; y: number; w: number; h: number };
type SegmentItem = Element & {
  hidden: boolean;
  offsetLeft: number;
  offsetTop: number;
  offsetWidth: number;
  offsetHeight: number;
};
type SegmentPlaceOptions = { glide?: boolean };
type SegmentIndicatorHandle = {
  place: (o?: SegmentPlaceOptions) => void;
  destroy: () => void;
  indicator: SegmentIndicatorElement | null;
};
type SegmentIndicatorActiveHandle = {
  place: (o?: SegmentPlaceOptions) => void;
  destroy: () => void;
  indicator: SegmentIndicatorElement;
};
type SegmentIndicatorElement = HTMLSpanElement & {
  _segHandle?: SegmentIndicatorHandle;
  _attrs: Record<string, string>;
  removed: boolean;
};
type SegmentExisting = SegmentItem & { _segHandle?: SegmentIndicatorHandle };
type SegmentIndicatorOptions = {
  itemSelector?: string | null;
  activeSelector?: string;
  className?: string;
  key?: string;
};
type SegmentBarLike = {
  querySelector(selector: string): unknown;
  querySelectorAll(selector: string): Iterable<unknown> & ArrayLike<unknown>;
  children: Iterable<unknown> & ArrayLike<unknown>;
  prepend(...nodes: unknown[]): void;
  classList: { add(...tokens: string[]): void; remove(...tokens: string[]): void };
  isConnected?: boolean;
  parentElement?: unknown;
};

/** Letzter Stand je `key` - fuer Leisten, die ein Modul bei jedem Wechsel neu baut. */
const _lastBoxByKey = new Map<string, SegBox>();

function tokenValue(name: string, fallback: string): string {
  if (typeof getComputedStyle !== 'function' || typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function tokenMs(name: string, fallback: number): number {
  const value = parseFloat(tokenValue(name, ''));
  return Number.isFinite(value) ? value : fallback;
}

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const sameBox = (a: SegBox | null | undefined, b: SegBox | null | undefined): boolean => !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * Die Keyframes einer Gleitbewegung: NUR `transform`. Die Kapsel hat schon die
 * Groesse des Ziels; eine andere Ausgangsgroesse ist ein `scale()` am Start
 * (Ursprung oben links, `.seg-indicator` in sub-tabs.css). Rein, damit der
 * Test die Regel pruefen kann.
 * @param from
 * @param to
 */
export function glideKeyframes(from: SegBox, to: SegBox): Keyframe[] {
  const round = (n: number): number => Math.round(n * 1e4) / 1e4;
  const sx = to.w ? round(from.w / to.w) : 1;
  const sy = to.h ? round(from.h / to.h) : 1;
  const scale = sx !== 1 || sy !== 1 ? ` scale(${sx}, ${sy})` : '';
  return [
    { transform: `translate(${from.x}px, ${from.y}px)${scale}` },
    { transform: `translate(${to.x}px, ${to.y}px)${scale ? ' scale(1, 1)' : ''}` },
  ];
}

/**
 * Wartet, bis eine eben gestartete Gleitbewegung beim Compositor ist: ein
 * Frame (rAF) und danach ein Task. Wer nach einem Segmentwechsel den
 * Hauptthread lange belegt (Kalender: Wochenaufbau), ruft das vorher - sonst
 * faellt der Start der Bewegung in denselben langen Frame, und die Kapsel
 * springt trotzdem. Ohne Frames (verdeckter Tab) loest ein Timer auf; der
 * Aufbau haengt nie an einer Animation.
 * @returns
 */
export function afterGlideStart(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      setTimeout(resolve, 0);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
    setTimeout(go, 50);
  });
}

/**
 * Haengt die gleitende Kapsel an eine Leiste.
 *
 * @param bar  die Leiste; sie muss positioniert sein (sticky
 *   oder relative) - sonst setzt der Helfer `position: relative` per Klasse.
 * @param [opts]
 * @param [opts.itemSelector]   die Eintraege (Standard: direkte
 *   Kinder ausser der Kapsel)
 * @param [opts.activeSelector] woran der aktive Eintrag zu erkennen ist
 * @param [opts.className]      zusaetzliche Klasse der Kapsel
 *   (z. B. `kitchen-tabs-bar__indicator` fuer bestehende Regeln)
 * @param [opts.key]            Leisten gleichen Schluessels gleiten
 *   ineinander ueber, auch wenn der Knoten neu ist
 * @returns
 */
export function attachSegmentIndicator(bar: Element, opts?: SegmentIndicatorOptions): SegmentIndicatorActiveHandle;
export function attachSegmentIndicator(bar: Element | null | undefined, opts?: SegmentIndicatorOptions): SegmentIndicatorHandle;
export function attachSegmentIndicator(bar: SegmentBarLike, opts?: SegmentIndicatorOptions): SegmentIndicatorActiveHandle;
export function attachSegmentIndicator(bar: SegmentBarLike | null | undefined, {
  itemSelector = null,
  activeSelector = DEFAULT_ACTIVE,
  className = '',
  key = '',
}: SegmentIndicatorOptions = {}): SegmentIndicatorHandle {
  // Wie wireTablist/wireScrollFade: eine fehlende Leiste ist ein No-op, damit
  // die Verdrahtung dahinter (Riegel, Scroll-Fade, Inhalt) nicht mitreisst.
  if (!bar) return { place() {}, destroy() {}, indicator: null };
  const existing = bar.querySelector(`:scope > .${SEGMENT_INDICATOR_CLASS}`) as SegmentExisting | null;
  if (existing?._segHandle) return existing._segHandle;

  const indicator = document.createElement('span') as SegmentIndicatorElement;
  indicator.className = [SEGMENT_INDICATOR_CLASS, className].filter(Boolean).join(' ');
  indicator.setAttribute('aria-hidden', 'true');
  bar.prepend(indicator);
  bar.classList.add('has-seg-indicator');

  const items = (): SegmentItem[] => {
    const list = itemSelector
      ? ([...bar.querySelectorAll(itemSelector)] as SegmentItem[])
      : ([...bar.children].filter((el) => el !== indicator) as SegmentItem[]);
    return list.filter((el) => !el.hidden);
  };
  const activeItem = (): SegmentItem | null => items().find((el) => el.matches(activeSelector)) ?? null;

  let marked: SegmentItem | null = null;
  let glide: Animation | null = null;
  let box: SegBox | null = null;
  let destroyed = false;
  let wasConnected = false;

  // DIE KAPSEL IST NICHT DIE TREFFERFLAECHE (Critique R21, D11). Eine Leiste
  // kann der Kapsel per CSS eine eigene Form geben: `--seg-pill-outset` legt
  // sie waagerecht ueber den Eintrag hinaus (in dessen Polster zum Nachbarn),
  // `--seg-pill-block` gibt ihr eine eigene Hoehe, mittig im Eintrag. Die
  // Kueche hielt so mobil 48px hohe Ziele, aber ihre Kapsel war ein 58x48-
  // Fast-Kreis mit 3px Luft ums Wort. Ohne die Eigenschaften (alle anderen
  // Leisten) misst sie den Eintrag wie bisher.
  const pillShape = (): { outset: number; block: number } => {
    if (typeof getComputedStyle !== 'function') return { outset: 0, block: 0 };
    const style = getComputedStyle(bar as Element);
    const read = (name: string): number => {
      const value = parseFloat(style.getPropertyValue(name));
      return Number.isFinite(value) && value > 0 ? value : 0;
    };
    return { outset: read('--seg-pill-outset'), block: read('--seg-pill-block') };
  };
  const measure = (el: SegmentItem | null): SegBox | null => {
    if (!el || !el.offsetWidth) return null;
    const { outset, block } = pillShape();
    const h = block ? Math.min(block, el.offsetHeight) : el.offsetHeight;
    return { x: el.offsetLeft - outset, y: el.offsetTop + (el.offsetHeight - h) / 2, w: el.offsetWidth + 2 * outset, h };
  };

  /** Wo die Kapsel GERADE zu sehen ist - mitten in einer Bewegung nicht ihr Ziel. */
  const visibleBox = (): SegBox | null => {
    if (!box) return key ? _lastBoxByKey.get(key) ?? null : null;
    if (glide?.playState !== 'running') return box;
    const style = getComputedStyle(indicator);
    const matrix = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform);
    // Die Groesse steckt mitten im Gleiten im scale() (glideKeyframes).
    return { x: matrix.m41, y: matrix.m42, w: parseFloat(style.width) * matrix.a, h: parseFloat(style.height) * matrix.d };
  };

  function place({ glide: wantGlide = false }: SegmentPlaceOptions = {}): void {
    // DIE LEISTE RAEUMT SICH SELBST AB, sobald sie aus dem Dokument ist
    // (Codex an #1483; dasselbe Muster wie `wireScrollFade` in utils/scroll-fade.ts).
    // Kein Aufrufer mit wiederholtem Rendern haelt den Handle fest -
    // `schedule.renderPage()`, `renderVitalsShell()`, `wireHistoryPeople()`
    // bauen die Leiste neu und verwerfen ihn. Der ResizeObserver beobachtet
    // aber auch den STABILEN Elternknoten: ohne diesen Riegel blieb jede
    // ersetzte Leiste lebendig, hielt ihren abgehaengten Baum und rechnete bei
    // jedem Resize weiter - einer mehr je Neuaufbau. Ein Resize des Elternteils
    // oder der Leiste selbst (sie faellt beim Abhaengen auf 0x0) landet hier.
    // NUR NACH DEM ERSTEN EINHAENGEN: wer die Leiste vor dem Einfuegen
    // verdrahtet, bekaeme sonst gar keine Kapsel.
    if (destroyed) return;
    if (bar!.isConnected) wasConnected = true;
    else if (wasConnected) { destroy(); return; }
    const el = activeItem();
    if (marked !== el) {
      marked?.removeAttribute('data-seg-active');
      el?.setAttribute('data-seg-active', '');
      marked = el;
      // Die Kapsel traegt die Form des Eintrags (Kapsel an Sub-Tabs,
      // Segment-Ecke an `.segmented__item`), nicht eine eigene.
      if (el && typeof getComputedStyle === 'function') indicator.style.borderRadius = getComputedStyle(el).borderRadius;
    }
    const to = measure(el);
    indicator.hidden = !to;
    if (!to || sameBox(box, to)) return;

    const from = visibleBox();
    glide?.cancel();
    glide = null;
    indicator.style.transform = `translate(${to.x}px, ${to.y}px)`;
    indicator.style.width = `${to.w}px`;
    indicator.style.height = `${to.h}px`;
    box = to;
    if (key) _lastBoxByKey.set(key, to);

    if (!wantGlide || !from || sameBox(from, to) || reducedMotion() || typeof indicator.animate !== 'function') return;
    glide = indicator.animate(glideKeyframes(from, to), {
      duration: tokenMs('--duration-lg', 250),
      easing: tokenValue('--ease-out', 'ease-out'),
    });
  }

  // Aktiver Eintrag gewechselt: gleiten. Die Kapsel selbst zu beobachten
  // waere eine Schleife (sie schreibt ihren eigenen Stil).
  const mo = typeof MutationObserver === 'function'
    ? new MutationObserver((records) => {
      if (records.every((r) => r.target === indicator)) return;
      place({ glide: true });
    })
    : null;
  mo?.observe(bar as Element, { subtree: true, childList: true, attributes: true, attributeFilter: WATCHED_ATTRS });

  // Lage oder Groesse geaendert: nachziehen - mitten in einer Bewegung
  // gleitend, sonst ohne.
  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => place({ glide: glide?.playState === 'running' }))
    : null;
  if (ro) {
    ro.observe(bar as Element, { box: 'border-box' });
    if (bar.parentElement) ro.observe(bar.parentElement as Element, { box: 'border-box' });
    for (const el of items()) ro.observe(el);
  }

  // Beim Anhaengen: eine Leiste mit Vorgaenger gleichen Schluessels gleitet
  // von dessen letzter Stelle, eine frische steht sofort.
  place({ glide: !!(key && _lastBoxByKey.has(key)) });

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    mo?.disconnect();
    ro?.disconnect();
    glide?.cancel();
    marked?.removeAttribute('data-seg-active');
    indicator.remove();
    bar!.classList.remove('has-seg-indicator');
  }

  const handle = { indicator, place, destroy };
  indicator._segHandle = handle;
  return handle;
}
