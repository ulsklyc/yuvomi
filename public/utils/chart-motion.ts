/**
 * Charts that draw themselves once: bars grow, lines draw.
 */

import { durationToken, easingToken } from './motion-tokens.ts';

/** Letzter gezeigter Wert je Balken, je Diagramm (`memo`) - ueberlebt das Neuzeichnen. */
const barMemo = new Map<string, Map<string, string>>();

/**
 * Laesst Balken an ihren Wert WACHSEN - vom zuletzt gezeigten Wert aus, beim
 * ersten Zeichnen von 0 (Critique R16, P2 Bewegung).
 *
 * DER ANLASS: die Budget-Balken tragen `transition: transform`, und sie lief
 * nie. Die Breite kommt aus `--bar-scale`, und der stand inline schon am
 * Endwert im Markup - ein Element, das mit seinem Endwert entsteht, hat keinen
 * Uebergang. Eine gebaute Bewegung, die nie zu sehen ist.
 *
 * DER ENDWERT STEHT IM MARKUP UND BLEIBT DORT DIE WAHRHEIT. Dieser Helfer
 * setzt den Balken nur kurz zurueck und sofort wieder vor; faellt er aus
 * (kein Skript, Fehler davor), steht der Balken richtig. Deshalb auch:
 *   - reduzierte Bewegung, verdeckter Tab: nichts anfassen - verdeckt feuert
 *     rAF nicht, der Balken bliebe auf dem Startwert stehen;
 *   - sonst rAF UND ein Timer: wer zuerst kommt, setzt den Endwert, der
 *     Zustand haengt an keinem Frame.
 * Ein Balken, dessen Wert sich gegenueber dem letzten Zeichnen NICHT geaendert
 * hat, ruehrt sich nicht: ein Neuzeichnen (Filter, Speichern) ist kein Anlass,
 * alle Balken neu wachsen zu lassen. Wiedererkannt wird er an `data-bar-key`.
 *
 * @param opts.selector  die Balken (tragen `--bar-scale` inline)
 * @param opts.memo      Name des Diagramms; Balken desselben Diagramms teilen ein Gedaechtnis
 * @returns wie viele Balken wachsen
 */
export function growBars(root: ParentNode | null | undefined, { selector, memo }: { selector: string; memo: string }): number {
  if (!root?.querySelectorAll) return 0;
  const seen = barMemo.get(memo) ?? new Map<string, string>();
  const next = new Map<string, string>();
  const moving: Array<[el: HTMLElement, from: string, value: string]> = [];
  let index = 0;
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    const value = el.style?.getPropertyValue?.('--bar-scale')?.trim() ?? '';
    const key = el.dataset?.barKey ?? `#${index}`;
    index += 1;
    if (value === '') continue;
    next.set(key, value);
    const from = seen.get(key) ?? '0';
    if (Number(from) !== Number(value)) moving.push([el, from, value]);
  }
  barMemo.set(memo, next);
  if (!moving.length) return 0;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 0;
  if (typeof requestAnimationFrame !== 'function') return 0;

  for (const [el, from] of moving) el.style.setProperty('--bar-scale', from);
  // Den Startwert EINMAL berechnen lassen - sonst faellt er mit dem Endwert in
  // denselben Frame, und es gibt wieder keinen Uebergang.
  const [firstBar] = moving[0];
  void firstBar.offsetWidth;
  let done = false;
  const settle = () => {
    if (done) return;
    done = true;
    for (const [el, , value] of moving) el.style.setProperty('--bar-scale', value);
  };
  requestAnimationFrame(settle);
  setTimeout(settle, 120);
  return moving.length;
}

/** Diagramme, die sich in dieser Sitzung schon eingezeichnet haben (`memo`). */
const drawnCharts = new Set<string>();

type ChartMarks = { lines?: Element | null; arcs?: Iterable<Element> | null; bars?: Iterable<Element> | null };

/**
 * Laesst ein Diagramm sich EINMAL einzeichnen - beim ersten Erscheinen in
 * dieser Sitzung, danach nie wieder (Critique R17, Bewegung). Das Geschwister
 * von `growBars`: dort wachsen Balken an ihren Wert, hier zeichnet sich eine
 * Linie von der Zeitachse her ein und ein Ring fuellt sich im Uhrzeigersinn.
 *
 * EINMAL, NICHT BEI JEDEM ZEITRAUM: wer blaettert, vergleicht - eine Kurve,
 * die sich bei jedem Schritt neu einzeichnet, hielte die Antwort 300ms zurueck
 * und waere beim dritten Mal Dekoration. Den Zeitraumwechsel traegt der
 * gerichtete Inhaltswechsel (utils/content-swap.ts). `memo` benennt das
 * Diagramm; ein Aufruf ohne Marken (leeres Diagramm) verbraucht ihn nicht.
 *
 * DER ENDZUSTAND STEHT IM MARKUP. Alle Bewegungen laufen ueber die Web
 * Animations API ohne `fill`: faellt sie aus (kein `animate`, verdeckter Tab),
 * steht das Diagramm fertig da. Nur Zeichnen, kein Layout: `clip-path` an der
 * Liniengruppe, `stroke-dasharray`/`-dashoffset` an den Ringsegmenten,
 * `transform: scaleY()` an Balken (Ursprung an der Grundlinie, `.chart__bar`
 * in panel.css).
 *
 * REDUZIERTE BEWEGUNG: keine Bewegung, aber eine kurze Blende der Marken
 * (`--duration-sm`) - dieselbe Ersatz-Regel wie `swapContent` und das
 * Mehr-Blatt (Critique 2026-10-16, A5: "Bewegung faellt weg, Ueberblenden
 * bleibt"). Raster und Achse stehen auch dort.
 *
 * @param memo  Name des Diagramms
 * @param marks.lines  Gruppe der Linien (zeichnet sich in Leserichtung der Zeitachse ein)
 * @param marks.arcs  Ringsegmente (`<circle>` mit stroke-dasharray "Laenge Umfang")
 * @param marks.bars  Balken (`.chart__bar`, wachsen aus der Grundlinie)
 * @returns wie viele Marken sich einzeichnen
 */
export function drawChartOnce(memo: string, { lines = null, arcs = [], bars = [] }: ChartMarks = {}): number {
  const segments = [...(arcs ?? [])].filter((el) => typeof el?.animate === 'function');
  const columns = [...(bars ?? [])].filter((el) => typeof el?.animate === 'function');
  const group = typeof lines?.animate === 'function' ? lines : null;
  if (!group && !segments.length && !columns.length) return 0;
  if (drawnCharts.has(memo)) return 0;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 0;
  drawnCharts.add(memo);
  const marks = [...(group ? [group] : []), ...segments, ...columns];
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    const fade = { duration: durationToken('--duration-sm', 150), easing: easingToken('--ease-out', 'ease-out') };
    for (const el of marks) el.animate([{ opacity: 0 }, { opacity: 1 }], fade);
    return marks.length;
  }
  const timing = { duration: durationToken('--duration-xl', 300), easing: easingToken('--ease-out', 'ease-out') };
  if (group) group.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], timing);
  for (const el of columns) el.animate([{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }], timing);
  for (const el of segments) {
    const dash = el.getAttribute('stroke-dasharray') ?? '';
    const total = dash.trim().split(/[\s,]+/)[1] ?? '0';
    el.animate([
      { strokeDasharray: `0 ${total}`, strokeDashoffset: '0' },
      { strokeDasharray: dash, strokeDashoffset: el.getAttribute('stroke-dashoffset') ?? '0' },
    ], timing);
  }
  return marks.length;
}
