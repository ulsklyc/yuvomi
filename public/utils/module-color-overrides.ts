/**
 * applyModuleColorOverrides — shared between shell/router/session-sync.ts (on login/session-start)
 * and the personal-appearance settings page (immediate preview on colour change).
 *
 * Injects or updates a <style id="module-color-overrides"> block in <head>
 * that sets per-theme --module-* custom property overrides. Calling with null,
 * undefined, or an empty object removes the block.
 */
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

// Eine Kennung, die als `--module-<id>` in den Block darf: dieselbe Form wie
// MODULE_ORDER_RE am Server (eingebaut kleingeschrieben, Drittmodul mit
// `third-party-`). Der Server filtert schon; der Block ist CSS, also prueft der
// Client noch einmal, bevor eine Kennung im Stylesheet landet.
const MODULE_ID_RE = /^[a-z][a-z0-9-]{0,80}$/;

/**
 * @param colors
 *   je Modul ein Ton je Theme; ein fehlender folgt dem Token (Uebernahme #2406)
 */
export function applyModuleColorOverrides(colors: Record<string, { light?: string; dark?: string }> | null | undefined): void {
  const existing = document.getElementById('module-color-overrides');
  const entries = colors && typeof colors === 'object'
    ? Object.entries(colors).filter(([id, v]) => MODULE_ID_RE.test(id) && v && typeof v === 'object')
    : [];
  /** @param side */
  const decls = (side: 'light' | 'dark'): string[] => entries
    .filter(([, v]) => typeof v[side] === 'string' && HEX_RE.test(v[side] as string))
    .flatMap(([id, v]) => moduleColorTokens(id).map((tok) => `  --module-${tok}: ${v[side]};`));
  const lightDecls = decls('light');
  const darkDecls = decls('dark');
  if (!lightDecls.length && !darkDecls.length) {
    if (existing) existing.remove();
    return;
  }
  // JEDE SEITE NUR IN IHREM DESIGN (Codex auf #2406). Eine Seite ohne eigene
  // Wahl folgt dem Token - das gelingt nur, wenn die andere Seite dort nicht
  // greift: die Dark-Bloecke in tokens.css setzen allein `--_family-*` neu, ein
  // unbedingter `:root`-Block hielte die helle Wahl also auch im Dunkeln fest.
  // Dunkel ist, was tokens.css dunkel macht (beides nur auf `screen`); alles
  // andere ist hell, der Druck eingeschlossen, der bewusst helle Tokens nimmt.
  const blocks: string[] = [];
  if (lightDecls.length) {
    const body = lightDecls.join('\n');
    blocks.push(`@media print { :root {\n${body}\n} }`);
    blocks.push(`@media not screen and (prefers-color-scheme: dark) { :root:not([data-theme="dark"]) {\n${body}\n} }`);
    blocks.push(`@media screen and (prefers-color-scheme: dark) { :root[data-theme="light"] {\n${body}\n} }`);
  }
  if (darkDecls.length) {
    const body = darkDecls.join('\n');
    blocks.push(`@media screen and (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {\n${body}\n} }`);
    blocks.push(`@media screen { :root[data-theme="dark"] {\n${body}\n} }`);
  }
  const style = existing ?? document.createElement('style');
  style.id = 'module-color-overrides';
  // Directly in `extensions`: a normal rule here beats every sublayer, so the chosen colour wins
  // over the sheet of an extension (`extensions.sheet`, shell/router/page-style.ts) whatever its
  // selector and however late it arrives.
  style.textContent = `@layer extensions {\n${blocks.join('\n')}\n}`;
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

/**
 * Eingebaute Module mit eigener Farbe je Person (#1115), in der Reihenfolge der
 * Navigation. Die Kueche ist EINE Zeile: Navigation, Akzent und Statusleiste
 * kennen sie als ein Modul (--module-kitchen, tokens.css); Erinnerungen haben
 * keine eigene Seite und keinen Schalter und stehen nicht in der Liste.
 */
export const BUILTIN_COLOR_MODULES = Object.freeze([
  'dashboard', 'tasks', 'calendar', 'schedule', 'kitchen',
  'notes', 'contacts', 'birthdays', 'budget', 'documents', 'housekeeping', 'waste',
  'rewards', 'health', 'inventory',
]);

/**
 * Welche Tokens eine Zeile mitfaerbt, ausser ihrem eigenen (Koordination #2406:
 * keine Zeile ohne Wirkung). Die vier Kuechen-Tokens faerben Dashboard-Kacheln
 * und Erinnerungs-Siegel, die Kostenteilung ist ein Tab unter Budget.
 */
const COLOR_TOKEN_GROUPS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  kitchen: Object.freeze(['meals', 'recipes', 'shopping', 'pantry']),
  budget: Object.freeze(['split-expenses']),
});

/**
 * Die `--module-*`-Namen (ohne Praefix), die die Wahl fuer diese Zeile setzt.
 * @param id
 * @returns
 */
export function moduleColorTokens(id: string): string[] {
  return [id, ...(Object.hasOwn(COLOR_TOKEN_GROUPS, id) ? COLOR_TOKEN_GROUPS[id] : [])];
}

/** Die Flaechen, auf denen Modulfarben stehen (Grund, Karte, erhoehte Kachel), je Theme. */
const SURFACE_TOKENS = ['--color-bg', '--color-surface', '--color-surface-raised'];
const DARK_SELECTOR = '[data-theme="dark"]';
const VAR_RE = /^var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)$/;

type TokenRule = { selector: string; conditions: string[]; decls: Iterable<[string, string]> };
type ThemeMaps = { light: Map<string, string>; dark: Map<string, string> };

/**
 * Sammelt die Custom Properties des Light- und des Dark-Blocks.
 * @param rules
 * @returns
 */
export function themeDeclarations(rules: Iterable<TokenRule>): ThemeMaps {
  const maps: ThemeMaps = { light: new Map(), dark: new Map() };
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
 * @param maps
 * @param name
 * @param theme
 * @returns
 */
export function resolveThemeColor(maps: ThemeMaps, name: string, theme: 'light' | 'dark'): string | null {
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
 * @param maps
 * @returns
 */
export function builtinModuleColors(maps: ThemeMaps): Record<string, { light: string | null; dark: string | null }> {
  return Object.fromEntries(BUILTIN_COLOR_MODULES.map((id) => [id, {
    light: resolveThemeColor(maps, `--module-${id}`, 'light'),
    dark: resolveThemeColor(maps, `--module-${id}`, 'dark'),
  }]));
}

/**
 * @param maps
 * @returns
 */
export function surfaceColors(maps: ThemeMaps): { light: string[]; dark: string[] } {
  /** @param theme */
  const of = (theme: 'light' | 'dark'): string[] => SURFACE_TOKENS.map((n) => resolveThemeColor(maps, n, theme)).filter((v): v is string => v !== null);
  return { light: of('light'), dark: of('dark') };
}

/**
 * Die Regeln der Stylesheets der Seite, ohne den eigenen Override-Block.
 * Fremde Stylesheets ohne lesbare Regeln werden uebersprungen.
 * @param [doc]
 * @returns
 */
export function readThemeDeclarations(doc: Document = document): ThemeMaps {
  const maps: ThemeMaps = { light: new Map(), dark: new Map() };
  const walk = (list: CSSRuleList, conditions: string[]): void => {
    for (let i = 0; i < list.length; i++) {
      const anyRule = list[i] as CSSRule & { selectorText?: string; style?: CSSStyleDeclaration; cssRules?: CSSRuleList; conditionText?: string };
      const rawSelector = anyRule.selectorText;
      if (typeof rawSelector === 'string' && anyRule.style && (rawSelector.includes(':root') || rawSelector.includes('[data-theme'))) {
        const selector = rawSelector.trim();
        const target = selector === ':root' && conditions.length === 0 ? maps.light
          : selector === DARK_SELECTOR && conditions.every((c) => c === 'screen') ? maps.dark
            : null;
        if (target) {
          const style = anyRule.style;
          for (let j = 0; j < style.length; j++) {
            const prop = style[j];
            if (prop.startsWith('--')) target.set(prop, style.getPropertyValue(prop).trim());
          }
        }
      }
      const hasCond = typeof anyRule.conditionText === 'string';
      const cond = hasCond ? anyRule.conditionText!.trim() : '';
      // themeDeclarations() only accepts unconditional :root or screen-only [data-theme="dark"];
      // skip @media/@supports/@container blocks that can never match before touching their cssRules.
      if (hasCond && cond !== 'screen') continue;
      if (anyRule.cssRules) {
        walk(anyRule.cssRules, hasCond ? [...conditions, cond] : conditions);
      }
    }
  };
  // Ohne Stylesheets (Test-DOM, Dokument im Aufbau) gibt es keine Standardwerte:
  // die Waehler starten dann leer, statt dass die Seite mit einem Fehler abbricht.
  const sheets = doc?.styleSheets;
  if (!sheets) return maps;
  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i];
    if ((sheet.ownerNode as Element | null)?.id === 'module-color-overrides') continue;
    try { walk(sheet.cssRules, []); } catch { /* fremdes Stylesheet: nicht lesbar */ }
  }
  return maps;
}

// WCAG relative luminance and contrast ratio for the contrast check (#1115).
/** @param hex */
function luminance(hex: string): number {
  /** @param c */
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * @param hex1
 * @param hex2
 */
export function contrastRatio(hex1: string, hex2: string): number {
  const l1 = luminance(hex1);
  const l2 = luminance(hex2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Der Kontrast gegen die schwaechste der Flaechen; Infinity ohne Flaeche.
 * @param hex
 * @param surfaces
 */
export function lowestContrast(hex: string, surfaces: string[]): number {
  return Math.min(...surfaces.map((s) => contrastRatio(hex, s)));
}

/** Text auf Grund und Karte: WCAG 1.4.3. */
const TEXT_CONTRAST = 4.5;
/** Icon, Siegel, Punkt auf jeder der drei Flaechen: WCAG 1.4.11. */
const ICON_CONTRAST = 3;

/**
 * Ob eine Modulfarbe in einem Theme traegt (#2406). --module-* ist an vielen
 * Stellen Textfarbe, deshalb gilt fuer die Wahl derselbe Vertrag wie fuer die
 * eigenen Toene in tokens.css: 4,5:1 auf den Flaechen, auf denen Text steht
 * (Grund, Karte - die ersten beiden aus surfaceColors()), und 3:1 auf allen
 * dreien fuer Icons. Jeder eingebaute Standardton erfuellt beides.
 * @param hex
 * @param surfaces  surfaceColors()[theme]: Grund, Karte, erhoehte Kachel
 */
export function moduleColorReadable(hex: string, surfaces: string[]): boolean {
  if (!HEX_RE.test(hex) || surfaces.length === 0) return true;
  return lowestContrast(hex, surfaces.slice(0, 2)) >= TEXT_CONTRAST && lowestContrast(hex, surfaces) >= ICON_CONTRAST;
}

/**
 * Eine Reihe fuer Speicherungen (Codex auf #2406): jede Antwort von PUT
 * /preferences traegt die ganze Farbkarte und ersetzt das ganze Override-Blatt.
 * Liefen zwei Speicherungen nebeneinander, nahm eine spaete aeltere Antwort die
 * neuere Wahl zurueck. In der Reihe beginnt die naechste erst nach der Antwort
 * der vorigen, ein Fehler haelt die Reihe nicht an.
 * @returns
 */
export function oneAfterAnother(): (task: () => Promise<void>) => Promise<void> {
  let tail: Promise<void> = Promise.resolve();
  return (task) => {
    const run = tail.then(task, task);
    tail = run.catch(() => {});
    return run;
  };
}
