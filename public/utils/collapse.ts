/**
 * Rows and regions that open and close: collapseOut, expandIn, toggleRegion, and the hold that
 * lets neighbours glide into the gap. Relative import of flip: same module URL as /utils/flip.ts.
 */

import { flipSnapshotElements, flipPlayElements, flipStop } from './flip.ts';
import { durationToken, easingToken, settleAnimation, settle } from './motion-tokens.ts';

type MotionTiming = { duration: number; easing: string };
/** Die Zeilen, die gemeinsam schliessen, samt ihrer Blende und ihrer laufenden Bewegung. */
type CloseBatch = {
  items: HTMLElement[]; fades: Map<Element, Animation>; timing: MotionTiming;
  moves: GlideMove[]; closed: boolean; finish: () => void; done: Promise<void>; resolve: () => void;
};
/** Eine laufende Verschiebung; `prev` und `held` stehen erst nach dem Uebergang ins Inline-Style. */
type GlideMove = { el: HTMLElement; prop: 'transform' | 'clipPath'; value: string; anim: Animation; prev?: string; held?: string };

/** Die Blockmasse, die beim Einklappen mit auf null gehen: Hoehe, Innen- und Aussenabstand, Rahmen. */
const BLOCK_PROPS = ['height', 'paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'borderTopWidth', 'borderBottomWidth'];

function closedFrame(): Keyframe {
  const frame: Keyframe = { opacity: '0' };
  for (const p of BLOCK_PROPS) frame[p] = '0px';
  return frame;
}

/**
 * Eine Zeile oder Gruppe gehen lassen - der Austritt, nach dem die Nachbarn
 * nachruecken statt zu springen (Critique 2026-09-26, A3 P1-4).
 *
 * BLENDE UND NACHRUECKEN LAUFEN GLEICHZEITIG, in `--duration-md` - kuerzer
 * als das Oeffnen (`expandIn`, `--duration-lg`). Nacheinander (150ms Blende,
 * dann 250ms Nachruecken, #2297) stand die unsichtbare Zeile als Luecke da.
 *
 * KEINE HOEHENANIMATION (Critique R19): die Zeile blendet aus und wird ein
 * wenig kleiner, die Nachbarn gleiten per `transform` in die geschlossene Lage,
 * und dieselbe Strecke schneidet `clip-path` von der gehenden Zeile und von den
 * Karten um sie ab - so liegt nichts uebereinander (`glideThenClose`). Am Ende
 * faellt die Zeile in EINEM Frame auf null (gehalten mit `fill: 'forwards'`).
 * Unter `prefers-reduced-motion` blendet die Zeile nur aus, und die Nachbarn
 * blenden an ihrer neuen Stelle ein, statt hart um die Zeilenhoehe zu springen.
 *
 * DER VERTRAG BLEIBT: Das Element bleibt danach auf null stehen, der Aufrufer
 * zeichnet die Liste neu oder entfernt es; wer es zurueckholt, verwirft die
 * Animationen (`getAnimations().forEach(a => a.cancel())`) und setzt
 * `overflow` zurueck. Wird die Blende so abgebrochen, gleiten die Nachbarn
 * von dort zurueck, wo sie gerade stehen. Das Promise loest auch ohne `finish`
 * auf: im verdeckten Tab und an einem abgehaengten Element kommt das Ereignis
 * nicht zuverlaessig.
 *
 * Kurve fuer Blende und Nachruecken: das symmetrische `--ease-in-out` (Runde 3,
 * Entscheid 26.09.: `--ease-out` warf die Nachbarn in den ersten 60ms fast ganz
 * nach oben - ein Ruck statt eines Nachrueckens).
 *
 * NEBEN DEN ZEILEN GLEITET AUCH DIE KARTE (Critique R21, D3): schrumpfte sie
 * erst am Ende, stand unter den Zeilen ein leeres Band; schrumpfte sie sofort,
 * waren die Zeilen darunter abgeschnitten. Zeilen, die im selben Moment gehen
 * (Einkauf: mehrere Haken in einer Pause), schliessen gemeinsam.
 *
 * @param opts.duration - ms der ganzen Bewegung, Standard `--duration-md`
 */
export function collapseOut(el: Element | null | undefined, { duration = durationToken('--duration-md', 200) }: { duration?: number } = {}): Promise<void> {
  if (!el || typeof el.animate !== 'function') return Promise.resolve();
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const easing = easingToken('--ease-in-out', 'ease-in-out');
  const together = !reduced && canClipCards();
  // Nacheinander (reduziert: aus, dann an der neuen Stelle ein) teilen sich die
  // beiden Schritte die Zeit.
  const fadeMs = together ? duration : Math.round(duration / 2);
  const from = getComputedStyle(el).opacity;
  const leaving = el.animate(reduced
    ? [{ opacity: from }, { opacity: 0 }]
    : [{ opacity: from, transform: 'none' }, { opacity: 0, transform: 'scale(0.97)' }],
  { duration: fadeMs, easing, fill: 'forwards' });
  if (together) return closeTogether(el as HTMLElement, leaving, { duration, easing });
  return settleAnimation(leaving, fadeMs).then(() => {
    // Abgebrochen (eine Gegenbewegung hat die Zeile zurueckgeholt) oder
    // inzwischen ausgehaengt: kein zweiter Schritt.
    if (leaving.playState === 'idle' || el.isConnected === false) return undefined;
    const neighbours = followingNeighbours(el);
    const before = flipSnapshotElements(neighbours);
    (el as HTMLElement).style.overflow = 'hidden';
    el.animate([closedFrame(), closedFrame()], { duration: 1, fill: 'forwards' });
    if (!reduced) {
      flipPlayElements(before, { duration: fadeMs, easing });
      return settle(fadeMs);
    }
    const blendMs = fadeMs;
    for (const [n] of before) {
      if (typeof n.animate === 'function') n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: blendMs, easing });
    }
    return settle(blendMs);
  });
}

/** Kann der Browser eine Karte per `clip-path: inset(... round ...)` kuerzen? */
function canClipCards(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    && CSS.supports('clip-path', 'inset(0px round 1px)');
}

/**
 * Zeilen, die in derselben Aufgabe gehen, schliessen GEMEINSAM: ihre Nachbarn
 * gleiten einmal um die Summe, statt dass die zweite Messung die erste
 * ueberschreibt. Gesammelt wird bis zur naechsten Microtask. Geht eine weitere
 * Zeile, waehrend eine Bewegung laeuft, schliesst die laufende zuerst ab.
 */
let _closing: CloseBatch | null = null;
let _running: CloseBatch | null = null;

function newBatch(items: HTMLElement[], fades: Map<Element, Animation>, timing: MotionTiming): CloseBatch {
  let resolve!: () => void;
  const done = new Promise<void>((r) => { resolve = r; });
  return { items, fades, timing, moves: [], closed: false, finish: () => {}, done, resolve };
}

function closeTogether(el: HTMLElement, fade: Animation, timing: MotionTiming): Promise<void> {
  if (!_closing) {
    const batch = newBatch([], new Map(), timing);
    _closing = batch;
    void Promise.resolve().then(() => {
      if (_closing === batch) _closing = null;
      _running?.finish();
      glideThenClose(batch);
    });
  }
  const batch = _closing;
  batch.items.push(el);
  batch.fades.set(el, fade);
  // Von aussen abgebrochen (Rueckgaengig, wieder aufgeklappt).
  fade.finished?.catch(() => { if (_running?.fades.get(el) === fade) reopen(el); });
  return batch.done;
}

/**
 * Nimmt `el` aus der laufenden Bewegung; `at` haelt fest, wo die Nachbarn
 * gerade zu sehen sind.
 */
function stopGlide(el: Element): { batch: CloseBatch; at: Map<Element, { left: number; top: number }> } | null {
  const batch = _running;
  if (!batch || !batch.items.includes(el as HTMLElement)) return null;
  const at = flipSnapshotElements(batch.moves.filter((m) => m.prop === 'transform' && m.el !== el).map((m) => m.el));
  release(batch);
  batch.items = batch.items.filter((x) => x !== el);
  batch.fades.delete(el);
  return { batch, at };
}

/** Die Bewegung abnehmen, ohne zu schliessen. */
function release(batch: CloseBatch): void {
  batch.closed = true;
  if (_running === batch) _running = null;
  for (const m of batch.moves) {
    if (m.held !== undefined && m.el.style[m.prop] === m.held) m.el.style[m.prop] = m.prev!;
    m.anim.cancel();
  }
}

/** Die abgebrochene Zeile kommt zurueck: die Nachbarn gleiten von dort, wo sie stehen. */
function reopen(el: Element): void {
  const stopped = stopGlide(el);
  if (!stopped) return;
  const { batch, at } = stopped;
  const next = newBatch(batch.items, batch.fades, batch.timing);
  void next.done.then(batch.resolve);
  glideThenClose(next, at);
}

/** Luft der Kartenkappe nach aussen, damit Schatten und Haarlinie der Karte stehen bleiben. */
const CARD_CLIP_BLEED = 2;

/**
 * Die Vorfahren bis zum Scrollbereich, die eine sichtbare Flaeche malen
 * (Hintergrund, Schatten, Unterkante) - die Karten, deren Unterkante mit den
 * Zeilen hochgehen muss. Dieselbe Grenze wie `followingNeighbours`.
 */
function paintedAncestors(el: Element, limit: number = 4): HTMLElement[] {
  const out: HTMLElement[] = [];
  let node = el.parentElement;
  for (let depth = 0; node && node !== document.body && depth < limit; depth += 1) {
    const cs = getComputedStyle(node);
    if (/^(auto|scroll)$/.test(cs.overflowY || '')) break;
    const bg = cs.backgroundColor || '';
    const paints = (bg && bg !== 'transparent' && !/,\s*0\)$/.test(bg))
      || (cs.boxShadow && cs.boxShadow !== 'none')
      || parseFloat(cs.borderBottomWidth) > 0;
    if (paints) out.push(node);
    node = node.parentElement;
  }
  return out;
}

/** Die Kappe einer Karte, `bottom` px von unten gekuerzt, mit ihren unteren Ecken. */
function cardClip(cs: CSSStyleDeclaration, bottom: number): string {
  const b = CARD_CLIP_BLEED;
  const r = (v: string): number => { const n = parseFloat(v) || 0; return n > 0 ? n + b : 0; };
  return `inset(${-b}px ${-b}px ${bottom}px ${-b}px round 0px 0px ${r(cs.borderBottomRightRadius)}px ${r(cs.borderBottomLeftRadius)}px)`;
}

/**
 * Die Bewegung von collapseOut fuer eine oder mehrere Zeilen: die geschlossene
 * Lage messen, dorthin gleiten (Nachbarn per transform, Karten und die Zeilen
 * selbst per clip-path), dann in EINEM Frame schliessen und die Bewegung
 * abnehmen. `from` sind sichtbare Lagen, von denen aus weitergeglitten wird.
 */
function glideThenClose(batch: CloseBatch, from: Map<Element, { left: number; top: number }> = new Map()): void {
  const { duration, easing } = batch.timing;
  // Schon zurueckgeholt oder ausgehaengt: die Zeile schliesst nicht.
  const items = batch.items.filter((x) => x.isConnected !== false && batch.fades.get(x)?.playState !== 'idle');
  batch.items = items;
  if (!items.length && !from.size) { batch.resolve(); return; }
  const inLeaving = (n: Element): boolean => items.some((x) => x === n || x.contains?.(n));
  const neighbours = [...new Set([...items.flatMap((el) => followingNeighbours(el)), ...from.keys()])]
    .filter((n) => !inLeaving(n) && n.isConnected !== false);
  const cards = [...new Set(items.flatMap((el) => paintedAncestors(el)))].filter((c) => !inLeaving(c));
  // Wer noch vom Aufklappen faehrt (`expandIn`), gleitet von dort weiter, wo er
  // zu sehen ist - sonst spraenge er erst in die offene Lage.
  const seenNow = flipSnapshotElements(neighbours);
  neighbours.forEach(flipStop);
  for (const [n, at] of flipSnapshotElements(neighbours)) {
    const seen = seenNow.get(n)!;
    if (!from.has(n) && (Math.abs(seen.top - at.top) >= 1 || Math.abs(seen.left - at.left) >= 1)) from.set(n, seen);
  }
  const before = flipSnapshotElements([...neighbours, ...items]);
  const heights = cards.map((c) => c.getBoundingClientRect().height);
  const itemHeights = items.map((el) => el.getBoundingClientRect().height);
  // Die geschlossene Lage nur MESSEN: dieselbe Aufgabe nimmt sie wieder zurueck,
  // dazwischen wird kein Frame gemalt.
  const probes = items.map((el) => {
    el.style.overflow = 'hidden';
    return el.animate([closedFrame(), closedFrame()], { duration: 1, fill: 'forwards' });
  });
  const delta = new Map<Element, { dx: number; dy: number }>();
  for (const [n, prev] of before) {
    const now = n.getBoundingClientRect();
    delta.set(n, { dx: now.left - prev.left, dy: now.top - prev.top });
  }
  const shrink = cards.map((c, i) => heights[i] - c.getBoundingClientRect().height);
  const cardStyles = cards.map((c) => getComputedStyle(c));
  probes.forEach((p) => p.cancel());

  // Je Bewegung: Element, Eigenschaft und Endwert - am Ende haelt der
  // Inline-Wert genau diese Lage, bis die Zeile geschlossen ist.
  const moves = batch.moves;
  for (const [n, d] of delta) {
    // Ein Nachbar IN einem gleitenden Nachbarn faehrt dessen Weg schon mit.
    let up = n.parentElement;
    while (up && !delta.has(up)) up = up.parentElement;
    const base = up ? delta.get(up)! : { dx: 0, dy: 0 };
    const dx = d.dx - base.dx;
    const dy = d.dy - base.dy;
    const seen = from.get(n);
    const at = before.get(n)!;
    const offX = seen ? seen.left - at.left : 0;
    const offY = seen ? seen.top - at.top : 0;
    if ([dx, dy, offX, offY].every((v) => Math.abs(v) < 1) || typeof n.animate !== 'function') continue;
    const start = seen ? `translate(${offX}px, ${offY}px)` : 'none';
    const to = `translate(${dx}px, ${dy}px)`;
    moves.push({ el: n as HTMLElement, prop: 'transform', value: to, anim: n.animate([{ transform: start }, { transform: to }], { duration, easing, fill: 'forwards' }) });
  }
  cards.forEach((c, i) => {
    if (shrink[i] < 1 || typeof c.animate !== 'function') return;
    const to = cardClip(cardStyles[i], shrink[i]);
    moves.push({ el: c, prop: 'clipPath', value: to, anim: c.animate([{ clipPath: cardClip(cardStyles[i], 0) }, { clipPath: to }], { duration, easing, fill: 'forwards' }) });
  });
  // Die gehende Zeile endet, wo die nachrueckende beginnt - sonst laegen sie
  // waehrend der Blende uebereinander.
  items.forEach((el, i) => {
    if (itemHeights[i] < 1) return;
    const cs = getComputedStyle(el);
    const to = cardClip(cs, itemHeights[i]);
    moves.push({ el, prop: 'clipPath', value: to, anim: el.animate([{ clipPath: cardClip(cs, 0) }, { clipPath: to }], { duration, easing, fill: 'forwards' }) });
  });
  _running = batch;
  const close = () => {
    for (const el of items) {
      if (batch.fades.get(el)?.playState === 'idle') continue;
      el.style.overflow = 'hidden';
      el.animate([closedFrame(), closedFrame()], { duration: 1, fill: 'forwards' });
    }
  };
  batch.finish = () => {
    if (batch.closed) return;
    close();
    release(batch);
    batch.resolve();
  };
  // Ein Neuzeichnen hat die Zeilen ersetzt: was stehen bleibt, steht schon
  // richtig und darf nicht weiter versetzt sein.
  const watch = () => {
    if (batch.closed) return;
    if (items.length && items.every((x) => x.isConnected === false)) batch.finish();
    else requestAnimationFrame(watch);
  };
  try { requestAnimationFrame(watch); } catch { /* ohne Frames entscheidet das Ende */ }
  const lead = moves[0]?.anim ?? batch.fades.get(items[0])!;
  // Zurueckgeholt, und niemand steht versetzt: nichts zu fahren.
  if (!lead) { batch.finish(); return; }
  void settleAnimation(lead, duration).then(() => {
    if (batch.closed) return;
    // ERST DIE ENDLAGE ALS INLINE-WERT, EINEN FRAME SPAETER SCHLIESSEN. Die
    // Messung der Layout-Verschiebung sieht vom Compositor gefahrene Werte
    // nicht (holdThenGlide, R20): schloss die Zeile im selben Frame, in dem die
    // Bewegung endete, zaehlte sie den ganzen Weg als Sprung (gemessen CLS
    // 0,06). Mit dem gemalten Inline-Halt davor steht alles schon dort, wo das
    // Layout es hinlegt. Im verdeckten Tab kommt kein Frame - dort sofort.
    for (const m of moves) {
      m.prev = m.el.style[m.prop] || '';
      m.el.style[m.prop] = m.value;
      // Der Browser schreibt den Wert in seiner eigenen Form zurueck - verglichen
      // wird beim Abnehmen mit DIESER, sonst bliebe der Halt stehen.
      m.held = m.el.style[m.prop];
      m.anim.cancel();
    }
    if (document.visibilityState === 'hidden' || typeof requestAnimationFrame !== 'function') { batch.finish(); return; }
    setTimeout(batch.finish, 500);
    try {
      requestAnimationFrame(() => requestAnimationFrame(batch.finish));
    } catch {
      batch.finish();
    }
  });
}

/**
 * Was nachrueckt, wenn `el` auf null faellt: die folgenden Geschwister, und
 * die seiner Vorfahren bis zum naechsten Scrollbereich (eine Zeile in einer
 * Gruppe schiebt auch die Gruppen darunter). Gedeckelt - weiter unten liegt,
 * was ohnehin niemand sieht.
 */
/**
 * DIE TEILE IN DEN ZEILEN DES KOPFES GLEITEN MIT (R22-F, F1 Punkt 4). Der
 * FLIP beim Ein- und Ausklappen hielt nur die direkten Kinder des Kopfes -
 * aber beim Umordnen rueckt auch IN einer Zeile etwas: im Kalender der
 * Zeitraum (x 64 -> 16, die Pfeile treten zurueck) und die Ansichtswahl
 * (x 282 -> 186), beide zwei, drei Ebenen tief. Gemessen mobil in der Agenda
 * CLS 0,0047 je Umschalten. Die Ebenen zwei und drei gleiten jetzt mit; sie
 * stehen in Dokumentreihenfolge HINTER ihren Vorfahren, und holdThenGlide
 * misst jedes Element erst, nachdem sein Vorfahr schon gehalten ist - der
 * Versatz eines Kindes ist damit nur noch sein eigener Weg in der Zeile, und
 * beide laufen mit derselben Kurve, also ist die Summe der alte Weg.
 * Nur was gerade gezeichnet ist (ein verborgenes Element hat keine alte Lage)
 * und keine Zeichen (SVG, `<i>`): sie gehen mit ihrem Knopf, und ein Zeichen
 * mit eigener `transform`-Transition (der Pfeil der Ansichtswahl) liefe sonst
 * ueber die Transition statt zu springen - gemessen schlechter (0,0001).
 */
export function nestedHeadParts(toolbar: Element | null | undefined): Element[] {
  if (typeof toolbar?.querySelectorAll !== 'function') return [];
  return [...toolbar.querySelectorAll(':scope > * > *, :scope > * > * > *')]
    .filter((el) => el.namespaceURI === 'http://www.w3.org/1999/xhtml' && el.tagName !== 'I'
      && el.getClientRects().length > 0);
}

export function followingNeighbours(el: Element, limit: number = 60): Element[] {
  const out: Element[] = [];
  let node: Element = el;
  for (let depth = 0; node && depth < 4 && out.length < limit; depth += 1) {
    for (let s = node.nextElementSibling; s && out.length < limit; s = s.nextElementSibling) out.push(s);
    const parent = node.parentElement;
    if (!parent || parent === document.body || /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) break;
    node = parent;
  }
  return out;
}

/**
 * FLIP, das auch der Layout-Shift-Messung standhaelt (R20). Eine Animation,
 * die der Compositor faehrt, zeigt im Umschalt-Frame zwar die alte Lage -
 * die Messung des Browsers sieht aber nur den Wert des Hauptthreads, und der
 * ist dort noch `none`: gemessen blieb CLS 0,055 trotz Gleiten. Deshalb haelt
 * ein Inline-`transform` die alte Lage im Umschalt-Frame, und erst im
 * naechsten Frame uebernimmt die Animation von genau dort. Reduzierte
 * Bewegung: kein Halten, kein Gleiten - der Wechsel steht.
 *
 * Liefert ein Promise, das aufloest, wenn das Gleiten vorbei ist (sonst
 * `null`): solange stehen die Elemente per transform an ihrer ALTEN Lage, und
 * wer in dieser Zeit misst (getBoundingClientRect), misst den alten Zustand.
 * @param before - flipSnapshotElements()
 */
export function holdThenGlide(before: Map<Element, { left: number; top: number }> | null | undefined): Promise<void> | null {
  if (!before?.size || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;
  const duration = durationToken('--duration-md', 200);
  const easing = easingToken('--ease-out', 'ease-out');
  const held: Array<[HTMLElement, string]> = [];
  for (const [el, prev] of before as Map<HTMLElement, { left: number; top: number }>) {
    if (!el.isConnected || typeof el.animate !== 'function') continue;
    const now = el.getBoundingClientRect();
    const dx = prev.left - now.left;
    const dy = prev.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    // Der Vergleich beim Freigeben braucht den Wert, wie der Browser ihn
    // ablegt: er rundet Bruchteile (-147.1875px -> -147.188px), und gegen das
    // geschriebene Literal verglichen blieb der Versatz nach dem Gleiten
    // stehen (R21 S7, Reiter-Zeile beim Andocken um 147px verschoben).
    held.push([el, el.style.transform]);
  }
  if (!held.length) return null;
  // ZWEI Frames Halt: der Wechsel kommt aus einem Scroll-Ereignis, das im
  // selben Frame VOR den rAF-Rueckrufen laeuft - ein einfaches rAF raeumte
  // ihn, bevor der Frame gemalt war. Eine sofort gestartete Animation zaehlt
  // die Messung nicht (gemessen: CLS 0,055). Danach uebernimmt die Animation;
  // der Inline-Wert geht erst, wenn sie laeuft (`ready`) - sonst stuende ein
  // Frame lang die neue Lage ohne Versatz da.
  return new Promise<void>((resolve) => {
    // Rueckfall fuer den verdeckten Tab, in dem kein rAF kommt.
    const fallback = setTimeout(resolve, duration + 500);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const [el, from] of held) {
        const anim = el.animate([{ transform: from }, { transform: 'none' }], { duration, easing });
        const release = () => { if (el.style.transform === from) el.style.transform = ''; };
        Promise.resolve(anim.ready).then(release, release);
      }
      setTimeout(() => { clearTimeout(fallback); resolve(); }, duration);
    }));
  });
}

/**
 * Das Gegenstueck: ein gerade eingesetztes Element erscheinen lassen
 * (aufgeklappte Gruppe, eine per „Rueckgaengig" zurueckgekehrte Zeile, eine
 * Feldmeldung). Ohne `fill` - am Ende gilt wieder das Stylesheet.
 *
 * OHNE HOEHENANIMATION (R19, Critique 2026-10-16), gespiegelt zu collapseOut:
 * bis hierher zog die Hoehe samt Innen- und Aussenabstand per Web Animations
 * von null auf ihr Mass - Layout in jedem Frame fuer das Element und alles
 * darunter. Jetzt steht das Element sofort in seiner vollen Hoehe und blendet
 * mit einer kleinen Skalierung ein (opacity, transform); die Nachbarn gleiten
 * per FLIP (utils/flip.ts) nur mit `transform` von dort, wo sie ohne das
 * Element standen, an ihre neue Stelle. Die alte Lage misst EIN Frame mit
 * `display: none` am Element - darin faellt auch der `gap` des Traegers weg,
 * den die alte Option `absorbGap` von Hand mitnehmen musste.
 * `interpolate-size`/`calc-size()` (Guide animate-to-intrinsic-sizes) waere
 * wieder eine Hoehenanimation und damit Layout je Frame.
 *
 * Unter `prefers-reduced-motion` blendet das Element nur ein (`--duration-sm`).
 */
export function expandIn(el: Element | null | undefined, { duration = durationToken('--duration-lg', 250) }: { duration?: number } = {}): Promise<void> {
  if (!el || typeof el.animate !== 'function') return Promise.resolve();
  // Reduzierte Bewegung: keine Groesse, kein Nachruecken - aber eine Blende
  // (R20, Re-Critique 2026-10-17 a6 P3; vorher stand die Zeile hart da,
  // waehrend collapseOut dort ausblendet).
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const fadeMs = durationToken('--duration-sm', 150);
    const opacity = getComputedStyle(el).opacity || '1';
    return settleAnimation(el.animate([{ opacity: 0 }, { opacity }], { duration: fadeMs, easing: easingToken('--ease-out', 'ease-out') }), fadeMs);
  }
  const easing = easingToken('--ease-in-out', 'ease-in-out');
  const neighbours = (el as HTMLElement).style && el.isConnected !== false ? followingNeighbours(el) : [];
  // Mitten im Schliessen zurueckgeholt: die Nachbarn kommen von dort, wo sie
  // gerade zu sehen sind, nicht aus der geschlossenen Lage.
  const stopped = stopGlide(el);
  stopped?.batch.resolve();
  let before: ReturnType<typeof flipSnapshotElements> | null = stopped?.at ?? null;
  if (!before && neighbours.length) {
    const prevDisplay = (el as HTMLElement).style.display;
    (el as HTMLElement).style.display = 'none';
    before = flipSnapshotElements(neighbours);
    (el as HTMLElement).style.display = prevDisplay;
  }
  const opacity = getComputedStyle(el).opacity || '1';
  const anim = el.animate([
    { opacity: 0, transform: 'scale(0.97)' },
    { opacity, transform: 'none' },
  ], { duration, easing });
  if (before) flipPlayElements(before, { duration, easing });
  return settleAnimation(anim, duration);
}

/** Letzte Absicht je Region (offen/zu): ein Zuklappen, das ein Oeffnen ueberholt hat, raeumt nicht ab. */
const regionIntent = new WeakMap<Element, boolean>();

/**
 * Klappt eine per `hidden` geschaltete Region auf oder zu - mit Bewegung, wo
 * es eine gibt (Critique R16, P2 Bewegung: "+N weitere" und die Sammelzeile
 * der Uebersicht schalteten nur `hidden`, der Rest der Kachel sprang).
 *
 * DER ZUSTAND IST `hidden`, NICHT DIE ANIMATION. Auf: `hidden` faellt sofort
 * (Tastatur und Screenreader erreichen den Inhalt im selben Moment), danach
 * zieht die Hoehe auf. Zu: erst klappt die Hoehe ein, dann setzt `hidden` -
 * und `collapseOut` loest auch ohne `finish` auf, der Zustand kommt also
 * immer an. Wo nichts animiert (kein `animate`, reduzierte Bewegung), schaltet
 * es im selben Takt wie vorher.
 *
 * @returns aufgeloest, wenn der Zustand steht
 */
export function toggleRegion(region: HTMLElement | null | undefined, open: boolean): Promise<void> {
  if (!region) return Promise.resolve();
  regionIntent.set(region, Boolean(open));
  const settle = () => {
    // collapseOut haelt die Hoehe 0 (fill: forwards) - verwerfen.
    region.getAnimations?.().forEach((anim) => anim.cancel());
    if (region.style) region.style.overflow = '';
  };
  if (open) {
    settle();
    const wasHidden = region.hidden;
    region.hidden = false;
    return wasHidden ? expandIn(region) : Promise.resolve();
  }
  if (region.hidden) return Promise.resolve();
  return collapseOut(region).then(() => {
    if (regionIntent.get(region)) return; // inzwischen wieder geoeffnet
    region.hidden = true;
    settle();
  });
}
