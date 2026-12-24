/**
 * Motion tokens read from the stylesheet (duration, easing), and the two ways to wait for a
 * motion: a plain delay and an animation with a deadline.
 */

/**
 * Wert eines Dauer-Tokens (`--duration-*`) in ms, fuer die Web Animations API.
 * Die kennt keine Custom Properties in `duration` - die Skala bleibt trotzdem
 * die in tokens.css, der Rueckfall greift nur ohne Stylesheet (Node-Tests).
 */
export function durationToken(name: string, fallback: number): number {
  const raw = rootToken(name);
  const ms = raw.endsWith('ms') ? parseFloat(raw) : raw.endsWith('s') ? parseFloat(raw) * 1000 : NaN;
  return Number.isFinite(ms) ? ms : fallback;
}

/** Wert eines Kurven-Tokens (`--ease-*`); WAAPI nimmt `cubic-bezier(...)` direkt. */
export function easingToken(name: string, fallback: string = 'ease-out'): string {
  return rootToken(name) || fallback;
}

/**
 * DIE BEWEGUNGS-TOKENS WERDEN EINMAL GELESEN (R20, Re-Critique 2026-10-17 a6
 * P2). `getComputedStyle(root).getPropertyValue()` erzwingt eine Stilrechnung
 * des ganzen Dokuments, wenn es seit dem letzten Frame geaendert wurde - und
 * genau das ist es direkt nach einem Neuzeichnen: `stagger` las seinen
 * Default nach dem Einsetzen von 200 Aufgaben und kostete so 210 ms (4x CPU).
 * Dauer und Kurven haengen an keinem Theme und keiner Media Query
 * (tokens.css), also reicht der erste gelesene Wert. Leer wird nicht gemerkt
 * (das Stylesheet kann noch fehlen). Ein anderes `getComputedStyle`
 * (Node-Test mit eigenem Stub) beginnt einen neuen Speicher.
 */
let _tokenCache: { source: typeof getComputedStyle | null; values: Map<string, string> } = { source: null, values: new Map() };

function rootToken(name: string): string {
  if (typeof getComputedStyle !== 'function' || typeof document === 'undefined') return '';
  if (_tokenCache.source !== getComputedStyle) _tokenCache = { source: getComputedStyle, values: new Map() };
  const known = _tokenCache.values.get(name);
  if (known !== undefined) return known;
  const raw = getComputedStyle(document.documentElement)?.getPropertyValue?.(name)?.trim?.() ?? '';
  if (raw) _tokenCache.values.set(name, raw);
  return raw;
}

export const settle = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function settleAnimation(anim: Animation, duration: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    anim.finished.then(finish, finish);
    setTimeout(finish, duration + 60);
  });
}
