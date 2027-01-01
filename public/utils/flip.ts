/**
 * Modul: FLIP fuer neu gezeichnete Listen (Re-Critique 2026-09-28, P11 Kueche)
 * Zweck: Eine Liste, die ihre Zeilen neu baut (Einkauf nach dem Abgleich,
 *        Vorrat nach einer Mengenaenderung), liess jede Zeile an ihre neue
 *        Stelle SPRINGEN - ein abgehakter Artikel war ploetzlich am Gruppenende,
 *        ohne dass das Auge den Weg sah (A4 P2-8). FLIP (First, Last, Invert,
 *        Play) haelt die Lage VOR dem Neubau fest, misst danach und laesst jede
 *        Zeile, die sich bewegt hat, von ihrer alten Stelle an die neue gleiten.
 *
 * WARUM UEBER EINEN SCHLUESSEL UND NICHT UEBER DAS ELEMENT: die Listen bauen
 * neue Knoten (`insertAdjacentHTML`), das alte Element gibt es danach nicht
 * mehr. Wiedererkannt wird eine Zeile an ihrem Datenattribut (z.B.
 * `data-swipe-id`); eine Zeile ohne Vorher-Lage (neu hinzugekommen) bewegt
 * sich nicht - fuer sie gibt es die Einblendung des Aufrufers.
 *
 * Nur `transform`, Dauer und Kurve aus den Tokens (`--duration-md`,
 * `--ease-out`); unter `prefers-reduced-motion` springt die Liste wie bisher.
 */
// Relativ (wie utils/sortable.ts): dieselbe Modul-URL im Browser, ladbar ohne Loader.
import { durationToken, easingToken } from './motion-tokens.ts';

type FlipRect = { left: number; top: number };
type FlipLookup<K> = { readonly size?: number; get(key: K): FlipRect | undefined };
type FlipOptions = { duration?: number; easing?: string };

/**
 * Erste Messung: die Lage jeder Zeile vor dem Neubau.
 * @param root
 * @param selector - welche Elemente wandern (z.B. '.swipe-row[data-swipe-id]')
 * @param keyAttr - das Attribut, an dem die Zeile wiedererkannt wird
 */
export function flipSnapshot(root: ParentNode | null, selector: string, keyAttr: string): Map<string, FlipRect> {
  const rects = new Map<string, FlipRect>();
  if (!root?.querySelectorAll) return rects;
  for (const el of root.querySelectorAll(selector)) {
    const key = el.getAttribute?.(keyAttr);
    if (key == null || key === '') continue;
    const r = el.getBoundingClientRect();
    rects.set(key, { left: r.left, top: r.top });
  }
  return rects;
}

/**
 * Zweite Messung und Abspielen: jede wiedererkannte Zeile, die sich um
 * mindestens einen Pixel bewegt hat, gleitet von der alten Lage in die neue.
 * @param root
 * @param selector
 * @param keyAttr
 * @param before - aus flipSnapshot()
 * @param [opts]
 */
export function flipPlay(root: ParentNode | null, selector: string, keyAttr: string, before: FlipLookup<string | null>, {
  duration = durationToken('--duration-md', 200),
  easing = easingToken('--ease-out', 'ease-out'),
}: FlipOptions = {}): number {
  if (!root?.querySelectorAll || !before?.size) return 0;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0;
  let moved = 0;
  for (const el of root.querySelectorAll(selector)) {
    if (glide(el, before.get(el.getAttribute?.(keyAttr)), { duration, easing })) moved += 1;
  }
  return moved;
}

/** Die laufende Fahrt je Element. */
const gliding = new WeakMap<Element, Animation>();

/** Die Fahrt eines Elements abnehmen: danach misst es wieder an seinem Platz im Layout. */
export function flipStop(el: Element): void {
  gliding.get(el)?.cancel?.();
  gliding.delete(el);
}

/** Eine Zeile von ihrer alten Lage gleiten lassen; false, wenn sie stillsteht. */
function glide(el: Element, prev: FlipRect | undefined, { duration, easing }: { duration: number; easing: string }): boolean {
  if (!prev || typeof el.animate !== 'function') return false;
  const now = el.getBoundingClientRect();
  const dx = prev.left - now.left;
  const dy = prev.top - now.top;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return false;
  gliding.set(el, el.animate([
    { transform: `translate(${dx}px, ${dy}px)` },
    { transform: 'none' },
  ], { duration, easing }));
  return true;
}

/**
 * Dasselbe fuer Elemente, die bleiben, wie sie sind - ohne Schluessel: die
 * Nachbarn einer Zeile, die ausklappt (`collapseOut` in collapse.ts). Erste Messung.
 * @param elements
 */
export function flipSnapshotElements(elements: Element[]): Map<Element, FlipRect> {
  const rects = new Map<Element, FlipRect>();
  for (const el of elements ?? []) {
    if (typeof el?.getBoundingClientRect !== 'function') continue;
    const r = el.getBoundingClientRect();
    rects.set(el, { left: r.left, top: r.top });
  }
  return rects;
}

/**
 * Zweite Messung und Abspielen fuer `flipSnapshotElements`. Nur `transform`.
 * @param before
 * @param [opts]
 */
export function flipPlayElements(before: Map<Element, FlipRect>, {
  duration = durationToken('--duration-md', 200),
  easing = easingToken('--ease-out', 'ease-out'),
}: FlipOptions = {}): number {
  if (!before?.size) return 0;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0;
  let moved = 0;
  for (const [el, prev] of before) if (glide(el, prev, { duration, easing })) moved += 1;
  return moved;
}
