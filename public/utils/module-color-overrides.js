/**
 * applyModuleColorOverrides — shared between router.js (on login/session-start)
 * and the personal-appearance settings page (immediate preview on colour change).
 *
 * Injects or updates a <style id="module-color-overrides"> block in <head>
 * that sets per-theme --module-* custom property overrides. Calling with null,
 * undefined, or an empty object removes the block.
 */
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** @param {Record<string, {light: string, dark: string}> | null | undefined} colors */
export function applyModuleColorOverrides(colors) {
  const existing = document.getElementById('module-color-overrides');
  if (!colors || typeof colors !== 'object' || !Object.keys(colors).length) {
    if (existing) existing.remove();
    return;
  }
  const entries = Object.entries(colors).filter(
    ([, v]) => v && typeof v === 'object' && HEX_RE.test(v.light) && HEX_RE.test(v.dark)
  );
  if (!entries.length) { if (existing) existing.remove(); return; }
  const lightDecls = entries.map(([id, v]) => `  --module-${id}: ${v.light};`).join('\n');
  const darkDecls  = entries.map(([id, v]) => `  --module-${id}: ${v.dark};`).join('\n');
  const style = existing ?? document.createElement('style');
  style.id = 'module-color-overrides';
  style.textContent = [
    `:root {\n${lightDecls}\n}`,
    `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {\n${darkDecls}\n} }`,
    `:root[data-theme="dark"] {\n${darkDecls}\n}`,
  ].join('\n');
  if (!existing) document.head.appendChild(style);
}

// ---------------------------------------------------------------------------
// DIE STANDARDFARBEN KOMMEN AUS tokens.css (Uebernahme #2406). Die Waehler
// brauchen je Modul einen Startwert je Theme und die Kontrastpruefung die
// Flaechen, auf denen die Farbe steht. Eine Hex-Kopie in der Seite driftet beim
// naechsten Token-Wechsel; deshalb liest die Seite die Deklarationen aus dem
// CSSOM. Light ist der `:root`-Block ohne Bedingung, Dark der Block
// `[data-theme="dark"]` (unter `@media screen`), der nur die `--_family-*`- und
// Flaechen-Toene ueberschreibt - `--module-*` loest sich dort gegen die
// Dark-Familie auf, genau wie im Browser. Der eigene Override-Block bleibt
// draussen, sonst laese die Seite die gewaehlte Farbe als "Standard" zurueck.
// ---------------------------------------------------------------------------

/** Eingebaute Module mit eigener Farbe je Person (#1115), in der Reihenfolge der Navigation. */
export const BUILTIN_COLOR_MODULES = Object.freeze([
  'dashboard', 'tasks', 'calendar', 'schedule', 'meals', 'recipes', 'shopping', 'pantry',
  'notes', 'contacts', 'birthdays', 'budget', 'documents', 'housekeeping', 'waste',
  'rewards', 'health', 'inventory',
]);

/** Die Flaechen, auf denen Modulfarben stehen (Grund und Karte), je Theme. */
const SURFACE_TOKENS = ['--color-bg', '--color-surface'];
const DARK_SELECTOR = '[data-theme="dark"]';
const VAR_RE = /^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/;

/**
 * @typedef {{ selector: string, conditions: string[], decls: Iterable<[string, string]> }} TokenRule
 * @typedef {{ light: Map<string, string>, dark: Map<string, string> }} ThemeMaps
 */

/**
 * Sammelt die Custom Properties des Light- und des Dark-Blocks.
 * @param {Iterable<TokenRule>} rules
 * @returns {ThemeMaps}
 */
export function themeDeclarations(rules) {
  /** @type {ThemeMaps} */
  const maps = { light: new Map(), dark: new Map() };
  for (const { selector, conditions, decls } of rules) {
    const target = selector === ':root' && conditions.length === 0 ? maps.light
      : selector === DARK_SELECTOR && conditions.every((c) => c === 'screen') ? maps.dark
        : null;
    if (!target) continue;
    for (const [name, value] of decls) target.set(name, value);
  }
  return maps;
}

/**
 * Der Hex-Wert eines Tokens im Theme, var()-Ketten aufgeloest; null, wenn es
 * keinen gibt oder er kein #RRGGBB ist.
 * @param {ThemeMaps} maps
 * @param {string} name
 * @param {'light'|'dark'} theme
 * @returns {string|null}
 */
export function resolveThemeColor(maps, name, theme) {
  let current = name;
  for (let depth = 0; depth < 10; depth++) {
    const raw = (theme === 'dark' ? maps.dark.get(current) : undefined) ?? maps.light.get(current);
    if (!raw) return null;
    const ref = VAR_RE.exec(raw);
    if (!ref) return HEX_RE.test(raw) ? raw : null;
    current = ref[1];
  }
  return null;
}

/**
 * @param {ThemeMaps} maps
 * @returns {Record<string, { light: string|null, dark: string|null }>}
 */
export function builtinModuleColors(maps) {
  return Object.fromEntries(BUILTIN_COLOR_MODULES.map((id) => [id, {
    light: resolveThemeColor(maps, `--module-${id}`, 'light'),
    dark: resolveThemeColor(maps, `--module-${id}`, 'dark'),
  }]));
}

/**
 * @param {ThemeMaps} maps
 * @returns {{ light: string[], dark: string[] }}
 */
export function surfaceColors(maps) {
  /** @param {'light'|'dark'} theme */
  const of = (theme) => SURFACE_TOKENS.map((n) => resolveThemeColor(maps, n, theme)).filter((v) => v !== null);
  return { light: of('light'), dark: of('dark') };
}

/**
 * Die Regeln der Stylesheets der Seite, ohne den eigenen Override-Block.
 * Fremde Stylesheets ohne lesbare Regeln werden uebersprungen.
 * @param {Document} [doc]
 * @returns {ThemeMaps}
 */
export function readThemeDeclarations(doc = document) {
  /** @type {TokenRule[]} */
  const out = [];
  /**
   * @param {CSSRuleList} list
   * @param {string[]} conditions
   */
  const walk = (list, conditions) => {
    for (const rule of Array.from(list)) {
      const anyRule = /** @type {any} */ (rule);
      if (typeof anyRule.selectorText === 'string' && anyRule.style) {
        const style = /** @type {CSSStyleDeclaration} */ (anyRule.style);
        const decls = Array.from(style).filter((p) => p.startsWith('--'))
          .map((p) => /** @type {[string, string]} */ ([p, style.getPropertyValue(p).trim()]));
        out.push({ selector: anyRule.selectorText.trim(), conditions, decls });
      }
      if (anyRule.cssRules) {
        const cond = typeof anyRule.conditionText === 'string' ? [anyRule.conditionText.trim()] : [];
        walk(anyRule.cssRules, [...conditions, ...cond]);
      }
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    if (/** @type {Element|null} */ (sheet.ownerNode)?.id === 'module-color-overrides') continue;
    try { walk(sheet.cssRules, []); } catch { /* fremdes Stylesheet: nicht lesbar */ }
  }
  return themeDeclarations(out);
}

// WCAG relative luminance and contrast ratio for the contrast check (#1115).
/** @param {string} hex */
function luminance(hex) {
  /** @param {number} c */
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * @param {string} hex1
 * @param {string} hex2
 */
export function contrastRatio(hex1, hex2) {
  const l1 = luminance(hex1);
  const l2 = luminance(hex2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Der Kontrast gegen die schwaechste der Flaechen; Infinity ohne Flaeche.
 * @param {string} hex
 * @param {string[]} surfaces
 */
export function lowestContrast(hex, surfaces) {
  return Math.min(...surfaces.map((s) => contrastRatio(hex, s)));
}
