/**
 * Motion tokens read from the stylesheet (duration, easing), and the two ways to wait for a
 * motion: a plain delay and an animation with a deadline.
 */

/**
 * Wert eines Dauer-Tokens (`--duration-*`) in ms, fuer die Web Animations API.
 * Die kennt keine Custom Properties in `duration` - die Skala bleibt trotzdem
 * die in tokens.css, der Rueckfall greift nur ohne Stylesheet (Node-Tests).
 */
export function durationToken(name, fallback) {
  const raw = rootToken(name);
  const ms = raw.endsWith('ms') ? parseFloat(raw) : raw.endsWith('s') ? parseFloat(raw) * 1000 : NaN;
  return Number.isFinite(ms) ? ms : fallback;
}

/** Wert eines Kurven-Tokens (`--ease-*`); WAAPI nimmt `cubic-bezier(...)` direkt. */
export function easingToken(name, fallback = 'ease-out') {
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
let _tokenCache = { source: null, values: new Map() };

function rootToken(name) {
  if (typeof getComputedStyle !== 'function' || typeof document === 'undefined') return '';
  if (_tokenCache.source !== getComputedStyle) _tokenCache = { source: getComputedStyle, values: new Map() };
  const known = _tokenCache.values.get(name);
  if (known !== undefined) return known;
  const raw = getComputedStyle(document.documentElement)?.getPropertyValue?.(name)?.trim?.() ?? '';
  if (raw) _tokenCache.values.set(name, raw);
  return raw;
}

export const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function settleAnimation(anim, duration) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    anim.finished.then(finish, finish);
    setTimeout(finish, duration + 60);
  });
}
