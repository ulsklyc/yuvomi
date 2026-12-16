/**
 * Modul: Bewegung der Shell - Ausgaenge, Transitions, Seitenwechsel
 * Zweck: Die Zusagen aus der Runde "animate" (Critique 2026-09-26) halten, die
 *        man einem Stylesheet nicht ansieht, weil sie erst aus dem Zusammenspiel
 *        mehrerer Dateien entstehen.
 *
 *  1. JEDER AUSGANG SCHLAEGT SEINE EINFAHRT. `.modal-panel--closing` stand in
 *     layout.css, die Einfahrt `.modal-panel { animation: glass-sheet-in }` in
 *     glass.css - gleiche Spezifitaet, glass.css laedt spaeter, also gewann die
 *     Einfahrt. Die Tafel stand beim Schliessen 400ms still und verschwand hart.
 *     Keine Datei fuer sich ist falsch; falsch ist die Kaskade. Deshalb rechnet
 *     dieser Guard sie nach: fuer jede Ausgangsklasse (`--closing`, `--out`) und
 *     jede Breite, auf der eine Ausgangsregel gilt, muss die gewinnende
 *     `animation` aus einer Regel MIT der Ausgangsklasse kommen.
 *  2. KEIN SHORTHAND-TOKEN MIT ZWEITER KURVE. `--transition-fast` ist schon
 *     "150ms ease"; `var(--transition-fast) var(--ease-out)` hat zwei Kurven
 *     und macht die GANZE Deklaration ungueltig - die Transition lief nie.
 *  3. KEINE FEDER UND KEIN VERSATZ AUF DEM SEITENINHALT. Der Rueckfall des
 *     Seitenwechsels ist eine reine Blende; glass.css hatte ihm die Glas-Feder
 *     gegeben (Inhalt schwang 2px ueber).
 *  4. DIE SHEET-EINFAHRT AUF DER GLASFEDER HEBT 24px, NICHT 40 %. Den vollen
 *     Weg faehrt nur die kritisch gedaempfte Blattfeder (#1802).
 *  5. swapPage (utils/view-transition.js): Tausch im Callback, Kopf benannt
 *     und danach wieder frei, ohne API ein direkter Tausch.
 *  6. DIE KUECHEN-LEISTE STEHT IM NEUEN BILD. Der Browser nimmt das neue Bild
 *     gleich nach dem synchronen Teil von render() auf. Setzt eine Kuechen-
 *     Seite ihre Leiste erst nach einem `await` ein, fehlt sie dort: die
 *     Leiste blendete beim Wechsel Mahlzeiten -> Einkauf aus und kam nach den
 *     Daten zurueck (in der sichtbaren Pane gemessen, Integration Runde 3).
 *
 * Ausfuehren: node --test test/test-motion.js
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

import { eachRule } from './css-rules.js';
import { withoutCommentsKeepingLines } from './source-text.js';
import { pageSource as pageText, overviewBuildSource, calendarSource, healthSource, budgetPartSource } from './page-files.js';

const stylesDir = new URL('../public/styles/', import.meta.url);
const indexHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const css = (name) => readFileSync(new URL(name, stylesDir), 'utf8');

/** Ladereihenfolge wie im Browser: die globalen Blaetter aus index.html, danach die Modul-Blaetter. */
const globalSheets = [...indexHtml.matchAll(/<link rel="stylesheet" href="\/styles\/([\w-]+\.css)"/g)].map((m) => m[1]);
const allSheets = readdirSync(stylesDir).filter((f) => f.endsWith('.css')).sort();
const sheetOrder = [...globalSheets, ...allSheets.filter((f) => !globalSheets.includes(f))];

function keyframeNames() {
  const names = new Set();
  for (const file of allSheets) {
    for (const m of css(file).matchAll(/@keyframes\s+([\w-]+)/g)) names.add(m[1]);
  }
  return names;
}

function keyframesBody(name) {
  for (const file of allSheets) {
    const src = css(file).replace(/\/\*[\s\S]*?\*\//g, '');
    const at = src.search(new RegExp(`@keyframes\\s+${name}\\s*\\{`));
    if (at === -1) continue;
    let i = src.indexOf('{', at) + 1;
    let depth = 1;
    const start = i;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') depth -= 1;
      i += 1;
    }
    return src.slice(start, i - 1);
  }
  return /** @type {string} */ (/** @type {unknown} */ (null));
}

/**
 * Wertet eine At-Kette fuer eine Breite aus. Nur, was fuer Bewegung zaehlt:
 * Breiten, `@supports` (gilt), reduzierte Bewegung (gilt NICHT - geprueft wird
 * der Normalfall). Alles andere zaehlt als nicht zutreffend.
 */
function atMatches(at, width) {
  return at.every((rule) => {
    if (rule.startsWith('@supports')) return true;
    if (!rule.startsWith('@media')) return false;
    if (/prefers-reduced-motion:\s*no-preference/.test(rule)) return true;
    const features = [...rule.matchAll(/\(([^()]+)\)/g)].map((m) => m[1].trim());
    if (!features.length) return false;
    return features.every((f) => {
      const min = f.match(/^min-width:\s*(\d+)px$/);
      if (min) return width >= Number(min[1]);
      const max = f.match(/^max-width:\s*(\d+)px$/);
      if (max) return width <= Number(max[1]);
      return false;
    });
  });
}

/** `.a.b:not(.c)` -> { has: [a, b], not: [c], specificity: 3 }; alles Komplexere -> null. */
function parseCompound(selector) {
  const s = selector.trim();
  if (!/^(?:\.[\w-]+|:not\(\.[\w-]+\))+$/.test(s)) return null;
  const has = [...s.replace(/:not\(\.[\w-]+\)/g, '').matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const not = [...s.matchAll(/:not\(\.([\w-]+)\)/g)].map((m) => m[1]);
  return { has, not, specificity: has.length + not.length };
}

/** Alle Regeln mit `animation`-Shorthand, in Kaskadenreihenfolge. */
function animationRules() {
  const rules = [];
  let order = 0;
  for (const file of sheetOrder) {
    for (const rule of eachRule(css(file))) {
      const decl = rule.body.match(/(?:^|;)\s*animation\s*:\s*([^;]+)/);
      if (!decl) continue;
      for (const part of rule.selector.split(',')) {
        const compound = parseCompound(part);
        if (compound) rules.push({ file, at: rule.at, selector: part.trim(), value: decl[1].trim(), order: order++, ...compound });
      }
    }
  }
  return rules;
}

function winner(rules, classes, width) {
  const hits = rules.filter((r) => atMatches(r.at, width)
    && r.has.every((c) => classes.includes(c))
    && r.not.every((c) => !classes.includes(c)));
  hits.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  return hits.at(-1) ?? null;
}

test('jeder Ausgang schlaegt seine Einfahrt - auf jeder Breite, ueber alle Stylesheets', () => {
  const rules = animationRules();
  const names = keyframeNames();
  const exitClasses = [...new Set(rules.flatMap((r) => r.has).filter((c) => /--(closing|out)$/.test(c)))];
  assert.ok(exitClasses.includes('modal-panel--closing'), 'Vorbedingung: der Scanner sieht die Schliess-Regel der Tafel');

  const failures = [];
  let checked = 0;
  for (const exit of exitClasses) {
    const base = exit.replace(/--(closing|out)$/, '');
    for (const width of [390, 767, 768, 1024, 1440]) {
      const exitRules = rules.filter((r) => r.has.includes(exit) && atMatches(r.at, width));
      if (!exitRules.length) continue;
      const win = winner(rules, [base, exit], width);
      checked += 1;
      if (!win?.has.includes(exit)) {
        const name = win?.value.split(/\s+/).find((tok) => names.has(tok)) ?? win?.value;
        failures.push(`.${base}.${exit} @${width}px spielt "${name}" aus ${win?.file} (${win?.selector}) statt der Ausgangs-Animation`);
      }
    }
  }
  assert.ok(checked >= 2, 'Vorbedingung: mindestens Tafel mobil und Desktop geprueft');
  assert.deepEqual(failures, [], `Einfahrt schlaegt Ausgang:\n  ${failures.join('\n  ')}`);
});

test('die Tafel und ihr Overlay haben auf JEDER Breite einen Ausgang', () => {
  const rules = animationRules();
  for (const width of [390, 1024]) {
    const panel = winner(rules, ['modal-panel', 'modal-panel--closing'], width);
    assert.ok(panel?.has.includes('modal-panel--closing'), `Tafel ohne Ausgang bei ${width}px`);
    const overlay = winner(rules, ['modal-overlay', 'modal-overlay--closing'], width);
    assert.ok(overlay?.has.includes('modal-overlay--closing'), `Overlay ohne Ausgang bei ${width}px`);
  }
});

/** Ein Wert auf oberster Ebene an Kommas trennen - `cubic-bezier(a, b, c, d)` nicht zerteilen. */
function splitCommas(value) {
  const items = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { items.push(cur); cur = ''; } else cur += ch;
  }
  items.push(cur);
  return items.map((item) => item.trim()).filter(Boolean);
}

/**
 * Jede `transition`-/`animation`-Deklaration aller Stylesheets, je Listeneintrag:
 * `{ file, selector, prop, item, reduced }`. EIN Leser fuer alle Motion-Guards.
 */
function motionItems() {
  const out = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      const reduced = rule.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a));
      for (const decl of rule.body.matchAll(/(?:^|;)\s*((transition|animation)(?:-[\w-]+)?)\s*:\s*([^;]+)/g)) {
        for (const item of splitCommas(decl[3])) {
          out.push({ file, selector: rule.selector, prop: decl[1], kind: decl[2], item, reduced });
        }
      }
    }
  }
  return out;
}

/** Shorthand-Token aus tokens.css: Dauer UND Kurve in einem Wert. */
function shorthandTokens() {
  const tokens = css('tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...tokens.matchAll(/(--(?:transition|sheet)-[\w-]+)\s*:\s*([^;]+);/g)]
    .filter(([, , value]) => /\d(?:ms|s)\b|var\(--duration-[\w-]+\)/.test(value)
      && /(?<![\w-])(?:ease|linear|ease-in|ease-out|ease-in-out)(?![\w-])|cubic-bezier|steps\(|var\(--ease-[\w-]+\)/.test(value))
    .map(([, name, value]) => ({ name, value: value.trim() }));
}

test('kein Shorthand-Token mit einer zweiten Kurve in einer Transition oder Animation', () => {
  // Welche Token Shorthands sind (Dauer UND Kurve), steht in tokens.css - nicht
  // in diesem Test.
  const names = shorthandTokens().map((tok) => tok.name);
  for (const expected of ['--transition-fast', '--transition-base', '--transition-slow', '--transition-glass', '--sheet-in', '--sheet-out']) {
    assert.ok(names.includes(expected), `Vorbedingung: ${expected} ist als Shorthand erkannt (gefunden: ${names})`);
  }

  const curve = /(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out|linear)(?![\w-])|cubic-bezier\(|steps\(|var\(--ease-[\w-]+\)|var\(--(?:transition|sheet)-[\w-]+\)/g;
  const failures = [];
  let seen = 0;
  for (const { file, selector, prop, item } of motionItems()) {
    const used = names.filter((tok) => item.includes(`var(${tok})`));
    if (!used.length) continue;
    seen += 1;
    const curves = (item.match(curve) ?? []).filter((c) => !/^var\(--sheet-lift\)$/.test(c));
    if (curves.length > 1) failures.push(`${file}: ${selector} { ${prop}: ${item} }`);
  }
  assert.ok(seen > 200, `der Scanner sieht die Shorthand-Nutzungen nicht (${seen}) - der Guard waere blind`);
  assert.deepEqual(failures, [], `Ungueltige Deklarationen (zwei Kurven - die ganze Deklaration faellt weg):\n  ${failures.join('\n  ')}`);
});

/*
 * 9. EINE KURVENFAMILIE (Critique R16, P2 Bewegung). Die drei Shorthands
 *    fuehrten `ease` (307 Nutzungen) neben `--ease-out` (69): Hover und Press
 *    liefen auf einer anderen Kurve als Seiten, Dialoge und Listen. Dazu rund
 *    vierzig Deklarationen mit nacktem Keyword, 3x `transition: all` und
 *    Literal-Dauern (140ms, 0.15s, 420ms, 0.35s ...).
 *
 *    Die Regel: Interaktions-Motion nimmt Dauer und Kurve aus tokens.css.
 *    AUSGENOMMEN sind nur
 *      - Endlos-Schleifen (`infinite`): Wetter, Spinner, Shimmer - dort
 *        ist `linear`/`ease-in-out` die Aussage und die Periode kein UI-Tempo;
 *      - die benannten Stellen unten, jede mit ihrem Grund;
 *      - Nullwerte (`0s`, `none`) - kein Tempo, sondern "aus".
 *    Eine Ausnahme, die nichts mehr trifft, macht den Guard rot: eine Liste
 *    mit toten Eintraegen deckt die naechste echte Stelle.
 */
const KEYWORD_CURVE = /(?<![\w-])(ease|ease-in|ease-out|ease-in-out|linear)(?![\w(-])/;
const LITERAL_TIME = /(?<![\w.-])(\d*\.?\d+)(ms|s)\b/g;

/** `datei: selektor` -> Grund. Gilt fuer Keyword-Kurve UND Literal-Dauer der Stelle. */
const MOTION_EXCEPTIONS = new Map([
  ['calendar.css: .cal-press-ghost', 'Fortschritt des Langdrucks: laeuft linear mit der Haltezeit (--cal-press-ms), keine Bewegungskurve'],
  ['layout.css: .search-overlay', '`visibility 0s linear <Verzoegerung>`: diskreter Schalter nach der Blende, keine Bewegung'],
  ['layout.css: .swipe-reveal', 'folgt dem Finger: die Deckkraft wird je Frame gesetzt, linear glaettet nur'],
  ['dashboard.css: .dashboard-icon-btn--hint', 'einmaliger Hinweis-Puls (3 Wiederholungen), nicht im Arbeitsfluss'],
  ['health.css: .cycle-ring__now', 'Hinweis-Puls am heutigen Tag (3 Wiederholungen), nicht im Arbeitsfluss'],
  ['screensaver.css: .photo-screensaver img, .photo-screensaver p', 'Bildschirmschoner: langsame Ueberblendung zwischen Fotos und das Abdunkeln um 22:00 (#1901), kein Bedienmoment'],
]);

function motionViolations() {
  const used = new Set();
  const keyword = [];
  const literal = [];
  const all = [];
  let loops = 0;
  for (const { file, selector, prop, kind, item, reduced } of motionItems()) {
    const where = `${file}: ${selector}`;
    if (kind === 'transition' && /^(?:transition|transition-property)$/.test(prop) && /^all\b/.test(item)) {
      all.push(`${where} { ${prop}: ${item} }`);
    }
    const kw = KEYWORD_CURVE.test(item);
    const lits = [...item.replace(/cubic-bezier\([^)]*\)/g, '').matchAll(LITERAL_TIME)]
      .filter((m) => parseFloat(m[1]) !== 0);
    if (!kw && !lits.length) continue;
    if (/(?<![\w-])infinite(?![\w-])/.test(item)) { loops += 1; continue; }
    if (MOTION_EXCEPTIONS.has(where)) { used.add(where); continue; }
    // Unter reduzierter Bewegung steht kein Tempo, nur "aus" - ein Keyword
    // dort ist trotzdem eins, eine Literal-Dauer auch.
    if (kw) keyword.push(`${where} { ${prop}: ${item} }${reduced ? ' [reduced-motion]' : ''}`);
    if (lits.length) literal.push(`${where} { ${prop}: ${item} }${reduced ? ' [reduced-motion]' : ''}`);
  }
  return { keyword, literal, all, used, loops };
}

test('eine Kurvenfamilie: die Shorthands und das Sheet-Paar bestehen aus Tokens', () => {
  const byName = new Map(shorthandTokens().map((tok) => [tok.name, tok.value]));
  for (const name of ['--transition-fast', '--transition-base', '--transition-slow']) {
    assert.match(byName.get(name) ?? '', /^var\(--duration-[\w-]+\) var\(--ease-out\)$/, `${name}: Dauer-Token + --ease-out, kein Keyword und kein Literal`);
  }
  assert.match(byName.get('--transition-glass') ?? '', /^var\(--duration-[\w-]+\) var\(--ease-glass\)$/);
  // Die Blattfeder (#1802): ohne linear() die Glasfeder, mit ihr kritisch gedaempft.
  assert.match(byName.get('--sheet-in') ?? '', /^var\(--duration-[\w-]+\) var\(--ease-sheet\)$/, 'der Eintritt des Blatts federt');
  assert.match(byName.get('--sheet-out') ?? '', /^var\(--duration-[\w-]+\) var\(--ease-out\)$/, 'der Austritt hat keinen Ueberschwinger');
  const ms = (name) => parseFloat(css('tokens.css').match(new RegExp(`${name}:\\s*(\\d+)ms`))?.[1] ?? 'NaN');
  const dur = (name) => ms(byName.get(name).match(/var\((--duration-[\w-]+)\)/)[1]);
  assert.ok(dur('--sheet-out') < dur('--sheet-in'), 'der Austritt ist kuerzer als der Eintritt');
  assert.ok(dur('--sheet-in') <= 300, 'keine Bewegung ueber 300ms im Arbeitsfluss');
});

test('ein Blatt von unten: Dialog-Sheet, Mehr-Blatt und mobile Suche fahren aus EINEM Token-Paar', () => {
  const items = motionItems().filter((m) => !m.reduced);
  const uses = (selector, token) => items.some((m) => m.selector === selector && m.item.includes(`var(${token})`));
  // Eintritt
  assert.ok(items.some((m) => m.file === 'glass.css' && /^\.modal-panel:not\(\.modal-panel--closing\)$/.test(m.selector) && /glass-sheet-in var\(--sheet-in\)/.test(m.item)), 'Dialog-Sheet: Einfahrt aus --sheet-in');
  assert.ok(uses('.more-sheet[aria-hidden="false"]', '--sheet-in'), 'Mehr-Blatt: Einfahrt aus --sheet-in');
  assert.ok(uses('.search-overlay--visible', '--sheet-in'), 'Suche: Einfahrt aus --sheet-in');
  // Austritt
  assert.ok(items.some((m) => m.selector === '.modal-panel.modal-panel--closing' && /sheet-out var\(--sheet-out\)/.test(m.item)), 'Dialog-Sheet: Ausgang aus --sheet-out');
  assert.ok(uses('.more-sheet', '--sheet-out'), 'Mehr-Blatt: Ausgang aus --sheet-out');
  assert.ok(uses('.search-overlay', '--sheet-out'), 'Suche: Ausgang aus --sheet-out');
  // Der Hub: kein Vollhub mehr - die Feder wuerfe ihn ueber die Ruhelage.
  const layout = [...eachRule(css('layout.css'))];
  for (const sel of ['.more-sheet', '.search-overlay']) {
    const body = layout.find((r) => r.selector === sel && !r.at.length)?.body ?? '';
    assert.match(body, /transform:\s*translateY\(var\(--sheet-lift\)\)/, `${sel}: kurzer Hub`);
    assert.doesNotMatch(body, /translateY\((?:calc\()?100%/, `${sel}: kein Vollhub`);
  }
  // Die tote zweite Einfahrt in layout.css bleibt weg.
  assert.doesNotMatch(css('layout.css').replace(/\/\*[\s\S]*?\*\//g, ''), /modal-sheet-in|modal-slide-up|modal-scale-in/);
});

test('eine Kurvenfamilie: keine nackte Keyword-Kurve in Interaktions-Motion', () => {
  const { keyword, loops } = motionViolations();
  assert.ok(loops >= 8, `der Scanner sieht die Endlos-Schleifen nicht (${loops}) - der Guard waere blind`);
  assert.deepEqual(keyword, [], `Keyword-Kurve statt var(--ease-out)/var(--ease-in-out):\n  ${keyword.join('\n  ')}`);
});

test('keine Literal-Dauer und kein `transition: all` in Interaktions-Motion', () => {
  const { literal, all } = motionViolations();
  assert.deepEqual(all, [], `transition: all - die wechselnden Eigenschaften nennen:\n  ${all.join('\n  ')}`);
  assert.deepEqual(literal, [], `Literal-Dauer statt var(--duration-*):\n  ${literal.join('\n  ')}`);
});

test('die Ausnahmeliste der Motion-Guards hat keinen toten Eintrag', () => {
  const { used } = motionViolations();
  const dead = [...MOTION_EXCEPTIONS.keys()].filter((key) => !used.has(key));
  assert.deepEqual(dead, [], `Ausnahme trifft nichts mehr - streichen:\n  ${dead.join('\n  ')}`);
});

test('reduzierte Bewegung hat EINE "aus"-Konvention: 0s aus reset.css, kein 0.01ms daneben', () => {
  const offenders = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      if (/(?<![\w.-])0?\.\d+ms\b/.test(rule.body)) offenders.push(`${file}: ${rule.selector}`);
    }
  }
  assert.deepEqual(offenders, [], `Bruchteil-Millisekunden als "aus":\n  ${offenders.join('\n  ')}`);
});

/*
 * 10. BEWEGUNG AUS SKRIPTEN NIMMT DIESELBEN TOKENS. Eine Inline-Transition
 *     darf auf Custom Properties zeigen (`transform var(--duration-md)
 *     var(--ease-out)`), die Web Animations API bekommt ihre Zahl aus
 *     `durationToken()`/`easingToken()` (utils/ux.js). Literale standen in
 *     swipe-row.js (`0.2s ease`), sortable.js (die Federkurve als zweite
 *     Quelle) und im Shadow Tree des Installationsbanners (0.35s, 0.15s).
 */
function frontendScripts(dir = new URL('../public/', import.meta.url)) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'vendor' || entry.name === 'locales') continue;
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
    if (entry.isDirectory()) out.push(...frontendScripts(url));
    else if (/\.(js|ts)$/.test(entry.name)) out.push(url);
  }
  return out;
}

test('Skripte: keine Literal-Dauer, kein Keyword und keine Literal-Kurve in Transition-Texten', () => {
  const scripts = frontendScripts();
  assert.ok(scripts.length > 100, 'Vorbedingung: der Scanner findet die Frontend-Skripte');
  const offenders = [];
  // Eine Eigenschaft, dann eine Literal-Dauer: `transform 0.2s ease`,
  // `transition: background 0.15s ease` (auch in CSS-Texten eines Shadow Trees).
  const timed = /(?:transform|opacity|background(?:-color)?|color|translate|box-shadow|border-color|filter|height|width)\s+\d*\.?\d+(?:ms|s)\b/;
  const bezier = /cubic-bezier\(\s*[\d.]/;
  for (const url of scripts) {
    const lines = readFileSync(url, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '');
      if (/^\s*(?:\*|\/\*)/.test(code)) return;
      if (timed.test(code) || bezier.test(code)) offenders.push(`${url.pathname.split('/public/')[1]}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `Literal-Motion im Skript - var(--duration-*)/var(--ease-*) oder durationToken()/easingToken():\n  ${offenders.join('\n  ')}`);
});

test('der Seiteninhalt blendet nur - keine Feder, kein Versatz', () => {
  const failures = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      if (!/\.page-transition--/.test(rule.selector)) continue;
      if (/--ease-glass|--transition-glass/.test(rule.body)) failures.push(`${file}: ${rule.selector} - Feder auf Inhalt`);
      const anim = rule.body.match(/(?:^|;)\s*animation(?:-name)?\s*:\s*([^;]+)/);
      const name = anim?.[1].trim().split(/\s+/)[0];
      if (name && name !== 'none') {
        const body = keyframesBody(name);
        assert.ok(body, `@keyframes ${name} fehlt`);
        if (/translate/.test(body)) failures.push(`${file}: ${rule.selector} - @keyframes ${name} versetzt den Inhalt`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

// BENANNTE ENTSCHEIDUNG (#1802): der kurze Hub gilt der Einfahrt auf der
// Back-Out-Feder (`glass-sheet-in`, der Rueckfall ohne linear()). Den vollen
// Weg faehrt nur `sheet-rise` auf der kritisch gedaempften Blattfeder - der
// Guard "Federn #1802: das Blatt steigt ..." unten haelt diese Seite.
test('die Sheet-Einfahrt auf der Glasfeder hebt hoechstens 24px - der Vollhub nur ohne Ueberschwinger', () => {
  const names = [...keyframeNames()].filter((n) => /sheet-in$/.test(n));
  assert.ok(names.includes('glass-sheet-in'), 'Vorbedingung: die Glas-Einfahrt ist gefunden');
  for (const name of names) {
    const from = keyframesBody(name).match(/from\s*\{([^}]*)\}/)?.[1] ?? '';
    const hub = from.match(/translateY\(([^)]+)\)/)?.[1]?.trim();
    assert.ok(hub, `${name}: kein translateY im Start`);
    assert.match(hub, /^\d+px$/, `${name}: Hub in px, nicht relativ zur Tafelhoehe (gefunden: ${hub})`);
    assert.ok(parseFloat(hub) <= 24, `${name}: ${hub} Hub - die Feder wirft die Tafel sonst ueber ihre Ruhelage`);
  }
});

// --------------------------------------------------------
// swapPage
// --------------------------------------------------------

function stubDocument({ api = true, visibility = 'visible' } = {}) {
  const toolbarOld = { style: {} };
  const toolbarNew = { style: {} };
  const content = { current: toolbarOld, querySelector: () => content.current };
  const log = [];
  const listeners = [];
  let resolveFinished;
  const doc = {
    visibilityState: visibility,
    addEventListener: (type, fn, opts) => listeners.push({ type, fn, capture: Boolean(opts?.capture) }),
    removeEventListener: (type, fn, opts) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === Boolean(opts?.capture));
      if (i >= 0) listeners.splice(i, 1);
    },
    startViewTransition: api
      ? (callback) => {
        log.push(`start old=${toolbarOld.style.viewTransitionName ?? ''}`);
        const updateCallbackDone = Promise.resolve().then(callback);
        return {
          updateCallbackDone,
          ready: updateCallbackDone,
          finished: new Promise((r) => { resolveFinished = r; }),
          skipTransition: () => { log.push('skip'); resolveFinished(); },
        };
      }
      : undefined,
  };
  return { doc, content, toolbarOld, toolbarNew, log, listeners, finish: () => resolveFinished() };
}

test('swapPage: tauscht im Callback der View Transition und benennt den Kopf nur fuer die Dauer', async () => {
  const { swapPage } = await import('../public/utils/view-transition.js');
  const env = stubDocument();
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    let swapped = false;
    const promise = swapPage(() => {
      swapped = true;
      env.log.push(`update old=${env.toolbarOld.style.viewTransitionName}`);
      env.content.current = env.toolbarNew;
    }, { content: env.content, from: '/shopping', animate: true });
    assert.equal(swapped, false, 'der Tausch wartet auf den Callback (erst das alte Bild, dann der Tausch)');
    const { transition, finished } = await promise;
    assert.equal(transition, true);
    assert.equal(swapped, true);
    assert.deepEqual(env.log, ['start old=page-toolbar', 'update old=']);
    assert.equal(env.toolbarNew.style.viewTransitionName, 'page-toolbar', 'der neue Kopf steht waehrend der Transition');
    env.finish();
    await finished;
    assert.equal(env.toolbarNew.style.viewTransitionName, '', 'danach ist der Name frei - er kollidierte sonst beim naechsten Wechsel');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

test('swapPage: der erste Tipp waehrend der Blende bricht sie ab, danach haengt kein Zuhoerer mehr', async () => {
  // Chromium trifft waehrend einer Wurzel-Transition jeden Zeiger nur auf <html>
  // (gemessen 2026-09-27, trotz `::view-transition { pointer-events: none }`):
  // Tipps bis zum Ende der Blende verpufften alle. Ein pointerdown in der
  // Capture-Phase beendet sie, damit der naechste Tipp die neue Seite erreicht.
  const { swapPage } = await import('../public/utils/view-transition.js');
  const env = stubDocument();
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const { finished } = await swapPage(() => { env.content.current = env.toolbarNew; }, { content: env.content, from: '/tasks', animate: true });
    const taps = env.listeners.filter((l) => l.type === 'pointerdown' && l.capture);
    assert.equal(taps.length, 1, 'waehrend der Blende wartet genau ein pointerdown-Zuhoerer in der Capture-Phase');
    taps[0].fn();
    assert.deepEqual(env.log.filter((e) => e === 'skip'), ['skip'], 'der Tipp bricht die Blende ab');
    await finished;
    assert.equal(env.listeners.filter((l) => l.type === 'pointerdown').length, 0, 'nach der Blende ist der Zuhoerer weg');

    // Ohne Tipp: endet die Blende von selbst, geht der Zuhoerer mit.
    const second = await swapPage(() => {}, { content: env.content, from: '/notes', animate: true });
    assert.equal(env.listeners.filter((l) => l.type === 'pointerdown').length, 1);
    env.finish();
    await second.finished;
    assert.equal(env.listeners.filter((l) => l.type === 'pointerdown').length, 0, 'ein Zuhoerer ueberlebte die Blende und braeche die naechste beim ersten Klick ab');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

test('swapPage R19: der Tipp, der die Blende abbricht, kommt nach ihrem Ende an seinem Ziel an', async () => {
  // Er traf <html>, sein `click` ebenfalls (gemeinsamer Vorfahr von Druck und
  // Loslassen) - in schneller Folge ging so etwa jeder achte Tipp verloren.
  const { swapPage } = await import('../public/utils/view-transition.js');
  const env = stubDocument();
  const html = { tag: 'html', classList: { add: () => {}, remove: () => {}, contains: () => false } };
  const clicked = [];
  const button = { click: () => clicked.push('nav') };
  env.doc.documentElement = html;
  env.doc.body = { tag: 'body' };
  env.doc.elementFromPoint = (x, y) => (x === 30 && y === 700 ? button : null);
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const { finished } = await swapPage(() => { env.content.current = env.toolbarNew; }, { content: env.content, from: '/tasks', animate: true });
    const down = env.listeners.find((l) => l.type === 'pointerdown' && l.capture);
    const click = env.listeners.find((l) => l.type === 'click' && l.capture);
    assert.ok(click, 'kein Zuhoerer fuer den verlorenen click');
    down.fn({ target: html, button: 0, isPrimary: true, clientX: 30, clientY: 700 });
    let stopped = false;
    click.fn({ target: html, preventDefault: () => {}, stopImmediatePropagation: () => { stopped = true; } });
    assert.ok(stopped, 'der click auf <html> geht nicht weiter');
    await finished;
    await Promise.resolve();
    assert.deepEqual(clicked, ['nav'], 'der Tipp kommt nicht am Element unter dem Finger an');
    assert.equal(env.listeners.filter((l) => l.type === 'click').length, 0, 'der Zuhoerer bleibt nach dem Nachreichen');

    // Fand der click sein Ziel selbst, wird nichts nachgereicht.
    const again = await swapPage(() => {}, { content: env.content, from: '/notes', animate: true });
    env.listeners.find((l) => l.type === 'pointerdown').fn({ target: html, button: 0, clientX: 30, clientY: 700 });
    env.listeners.find((l) => l.type === 'click').fn({ target: button, preventDefault: () => { throw new Error('angehalten'); } });
    await again.finished;
    await Promise.resolve();
    assert.deepEqual(clicked, ['nav'], 'ein click mit eigenem Ziel wurde ein zweites Mal ausgeloest');

    // Ohne click (gewischt): der Zuhoerer geht nach dem Fenster von selbst.
    const swipe = await swapPage(() => {}, { content: env.content, from: '/meals', animate: true });
    env.listeners.find((l) => l.type === 'pointerdown').fn({ target: html, button: 0, clientX: 30, clientY: 700 });
    await swipe.finished;
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(env.listeners.filter((l) => l.type === 'click').length, 0, 'ein Zuhoerer ohne click haengt weiter');

    // Der Router reicht erst nach, wenn seine Navigation durch ist: navigate()
    // verwirft jeden Aufruf, solange `isNavigating` steht (im Browser gemessen:
    // ohne das kam der erste Tipp einer Runde nicht an).
    const router = readFileSync(new URL('../public/router.js', import.meta.url), 'utf8');
    assert.match(router, /await swapPage\(swap, \{[^}]*whenSettled: navigationIdle,/);
    assert.match(router, /function navigationIdle\(\) \{[\s\S]*?routerState\.isNavigating/);
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

test('swapPage R20: was ausfaehrt, steht vor dem alten Bild am Ende - kein Mehr-Blatt im Standbild', async () => {
  // Re-Critique 2026-10-17 P1: der Tipp auf ein Ziel im Mehr-Blatt startete
  // den Wechsel mitten in dessen Ausfahrt; das alte Bild fror das Blatt mit
  // Deckkraft 0,31-0,60 ueber der neuen Seite ein (100-400 ms Doppelbelichtung).
  const { swapPage } = await import('../public/utils/view-transition.js');
  const env = stubDocument();
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const { finished } = await swapPage(() => { env.log.push('update'); }, {
      content: env.content,
      from: '/',
      animate: true,
      settle: () => env.log.push('settle'),
    });
    assert.equal(env.log[0], 'settle', 'settle laeuft nicht VOR startViewTransition - das alte Bild faengt die Ausfahrt ein');
    assert.match(env.log[1], /^start /);
    env.finish();
    await finished;
    // Ohne Transition (Kaltstart, keine API) gibt es kein altes Bild und nichts zu beenden.
    const log = [];
    await swapPage(() => {}, { content: env.content, animate: false, settle: () => log.push('settle') });
    assert.deepEqual(log, []);
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
  const router = readFileSync(new URL('../public/router.js', import.meta.url), 'utf8');
  assert.match(router, /await swapPage\(swap, \{[^}]*settle: settleClosingOverlays,/, 'der Router reicht das Beenden der Ausfahrt nicht an swapPage');
  assert.match(router, /function settleClosingOverlays\(\) \{[\s\S]*?\.more-sheet, \.more-backdrop[\s\S]*?anim\.finish\(\)/,
    'settleClosingOverlays beendet die Ausfahrt von Mehr-Blatt und Abdunklung nicht');
});

/**
 * Critique R22-F (F2.1): DER FRAME DES WECHSELS RECHNET NUR, WAS ER BRAUCHT.
 * Gemessen im Frame jedes Wechsels (mobil, 4x CPU): `getAnimations()` am
 * Mehr-Blatt 16-20 ms Stil auch ohne Blatt, die verborgene Seitenleiste bzw.
 * Tab-Leiste 7-8 ms Layout fuer einen Indikator ohne Geometrie, und
 * `createIcons` ueber `#app` klonte jedes schon gezeichnete Zeichen des
 * neuen Skeletts noch einmal (lucide-scope.js waehlt `[data-lucide]`).
 */
test('R22-F F2.1: Seitenwechsel ohne Ausfahrt-Stil, ohne verborgene Indikatoren, ohne zweites Zeichnen', () => {
  const router = readFileSync(new URL('../public/router.js', import.meta.url), 'utf8');
  const settle = router.slice(router.indexOf('function settleClosingOverlays()'), router.indexOf('// Modul-Cache'));
  assert.match(settle, /if \(performance\.now\(\) - _sheetClosingSince > SHEET_SETTLE_WINDOW_MS\) return;\n\s*document\.querySelectorAll\('\.more-sheet, \.more-backdrop'\)/,
    'settleClosingOverlays fragt getAnimations() auch ohne fahrendes Blatt');
  assert.match(router.slice(router.indexOf('function closeSheet(')), /setOverlayInteractive\(sheet, false\);\n\s*_sheetClosingSince = performance\.now\(\);/,
    'das Schliessen merkt sich nicht, wann die Ausfahrt begann');
  const fn = (name) => router.slice(router.indexOf(`function ${name}(`), router.indexOf('\n}\n', router.indexOf(`function ${name}(`)));
  assert.match(fn('positionSidebarIndicator'), /^function positionSidebarIndicator\(instant = false\) \{[\s\S]*?if \(!isDesktopViewport\(\)\) return;\n\s*const container/,
    'die Seitenleiste misst auch unter 1024px');
  assert.match(fn('positionTabIndicator'), /^function positionTabIndicator\(instant = false\) \{[\s\S]*?if \(isDesktopViewport\(\)\) return;\n\s*const nav/,
    'die Tab-Leiste misst auch ab 1024px');
  const nav = fn('updateNav');
  assert.match(nav, /for \(const node of navRoot\.querySelectorAll\('i\[data-lucide\]'\)\) window\.lucide\.createIcons\(\{ el: node \}\);/,
    'updateNav zeichnet mehr als die offenen Platzhalter');
  assert.doesNotMatch(nav, /createIcons\(navRoot \? \{ el: navRoot \}/);
});

// Critique R21 (D1): das neue Bild zeigte das Skelett - 0 von 6 Wechseln mit
// Inhalt im neuen Bild, der echte Inhalt sprang 45-123 ms (4x CPU 139-245 ms)
// spaeter mitten in die Blende. Der Callback wartet jetzt auf den Render der
// Seite, hoechstens FIRST_RENDER_WAIT_MS.
test('swapPage D1: das neue Bild wartet auf den Render der Seite - hoechstens FIRST_RENDER_WAIT_MS', async () => {
  const vt = await import('../public/utils/view-transition.js');
  const { swapPage } = vt;
  assert.equal(vt.FIRST_RENDER_WAIT_MS, 150, 'D1: die Frist ist 150 ms - laenger stuende das alte Bild wie ein Haenger');
  const env = stubDocument();
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    // 1. Der Render kommt nach 40 ms: das Bild wartet, und der Kopf, den die
    //    Seite mit ihren Daten baut, traegt den Namen - nicht der Zwischenstand.
    const interim = { style: {} };
    let t0 = Date.now();
    const first = await swapPage(() => {
      env.content.current = interim;
      return new Promise((resolve) => setTimeout(() => { env.content.current = env.toolbarNew; resolve(); }, 40));
    }, { content: env.content, from: '/tasks', animate: true });
    assert.ok(Date.now() - t0 >= 35, `das neue Bild wartete nicht auf den Render (${Date.now() - t0} ms)`);
    assert.equal(env.toolbarNew.style.viewTransitionName, 'page-toolbar', 'der Kopf nach dem Render traegt den Namen');
    assert.ok(!interim.style.viewTransitionName, 'der Zwischenkopf behielt den Namen - zwei Traeger verwerfen die Transition');
    env.finish();
    await first.finished;

    // 2. Ein Render, der nie fertig wird, haelt das alte Bild hoechstens die Frist.
    t0 = Date.now();
    const slow = await swapPage(() => new Promise(() => {}), { content: env.content, from: '/', animate: true });
    const waited = Date.now() - t0;
    assert.ok(waited >= vt.FIRST_RENDER_WAIT_MS - 10 && waited < vt.FIRST_RENDER_WAIT_MS + 200,
      `ein haengender Render hielt das alte Bild ${waited} ms (Frist ${vt.FIRST_RENDER_WAIT_MS})`);
    env.finish();
    await slow.finished;

    // 3. Ein Fehler der Seite haelt den Wechsel nicht an - er gehoert dem Router.
    const failing = await swapPage(() => Promise.reject(new Error('Seite kaputt')), { content: env.content, from: '/', animate: true });
    assert.equal(failing.transition, true);
    env.finish();
    await failing.finished;
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
  // Der Router gibt den Render zurueck - samt Scrollstand des Rueckwegs und
  // nachzueglerndem FAB, die zum ersten Bild gehoeren.
  const router = stripComments(readFileSync(new URL('../public/router.js', import.meta.url), 'utf8'));
  const swap = router.match(/const swap = \(\) => \{([\s\S]*?)\n {4}\};/)?.[1] ?? '';
  assert.ok(swap, 'der Tausch im Router ist nicht mehr zu finden - der Guard liest nichts');
  assert.match(swap, /return Promise\.resolve\(renderPromise\)\.then\(\(\) => \{[\s\S]*?scrollTarget[\s\S]*?adoptPageFab\(\)/,
    'der Tausch gibt den Render nicht an swapPage zurueck - das neue Bild zeigt wieder das Skelett');
});

test('swapPage D1: was laeuft, setzt nach dem Warten dort fort, wo das alte Bild stand', async () => {
  // Gemessen: die Pille der Kapsel gleitet seit dem Tipp; waehrend des Wartens
  // zeichnet der Browser nichts, die Zeitleiste steht - und mit dem ersten
  // Frame danach sprang sie 74px (100 -> 26). `pause()` und `currentTime`
  // wirkten dort nicht; der Start ruckt um die gewartete Zeit.
  const { swapPage, holdRunningAnimations } = await import('../public/utils/view-transition.js');
  const running = { playState: 'running', startTime: 1000 };
  const paused = { playState: 'paused', startTime: 900 };
  const replaced = { playState: 'running', startTime: 950 };
  let clock = 2000;
  const resume = holdRunningAnimations({ getAnimations: () => [running, paused, replaced] }, () => clock);
  clock = 2096;
  replaced.playState = 'idle';
  resume();
  assert.equal(running.startTime, 1096, 'die laufende Animation setzt nicht an ihrer Stelle fort');
  assert.equal(paused.startTime, 900, 'eine pausierte Animation wurde verschoben');
  assert.equal(replaced.startTime, 950, 'eine ersetzte Animation wurde verschoben');
  // Eine eben gestartete (Start steht noch aus) - die Kuechen-Kapsel 10 ms vor
  // dem Wechsel: ihr Start loeste sonst rueckwirkend auf den letzten Frame auf
  // und sie stand nach dem Warten 33 ms weit (16 -> 64px).
  const fresh = { playState: 'running', startTime: null, pending: true };
  const resumeFresh = holdRunningAnimations({ getAnimations: () => [fresh], timeline: { currentTime: 500 } }, () => clock);
  assert.equal(fresh.startTime, 500, 'der ausstehende Start wird nicht auf den gezeichneten Frame festgelegt');
  clock += 60;
  resumeFresh();
  assert.equal(fresh.startTime, 560, 'die eben gestartete Animation setzt nicht an ihrer Stelle fort');

  // Und swapPage haelt sie wirklich - waehrend des Wartens auf den Render.
  const env = stubDocument();
  const pill = { playState: 'running', startTime: 10 };
  env.doc.getAnimations = () => [pill];
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.performance ??= { now: () => Date.now() };
  try {
    const done = await swapPage(() => new Promise((r) => setTimeout(r, 40)), { content: env.content, from: '/tasks', animate: true });
    assert.ok(pill.startTime >= 10 + 35, `die Pille setzte nach dem Warten nicht an ihrer Stelle fort (Start ${pill.startTime})`);
    env.finish();
    await done.finished;
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

// Critique R22 (D1, a1 P2): der Wechsel zwischen gleichrangigen Zielen blendete
// 200ms - gemessen 13-15 Frames Doppelbelichtung, die Pille stand nach rund
// 120ms am Ziel, der Inhalt erst nach 294-394ms deckend. Jetzt haelt die
// Transition nur das alte Bild bis zum ersten Render und schneidet dann; der
// eigene Typ `kitchen` (R21 D11, nur der Koerper blendete) ist darin aufgegangen.
test('swapPage D1: der Seitenwechsel schneidet - html.page-cut fuer die Dauer, keine Blende in Wurzel und Kopf', async () => {
  const { swapPage } = await import('../public/utils/view-transition.js');
  const classes = new Set();
  const env = stubDocument();
  const start = env.doc.startViewTransition;
  env.doc.documentElement = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } };
  const atStart = [];
  env.doc.startViewTransition = (a) => { atStart.push(classes.has('page-cut')); return start(a); };
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const first = await swapPage(() => {}, { content: env.content, from: '/tasks', animate: true });
    assert.deepEqual(atStart, [true], 'page-cut steht nicht, wenn der Browser das alte Bild aufnimmt');
    const finishFirst = env.finish;
    // Ein zweiter Wechsel vor dem Ende des ersten: das Ende des ersten nimmt
    // dem zweiten den Schnitt nicht weg.
    const env2 = stubDocument();
    env.doc.startViewTransition = (a) => { atStart.push(classes.has('page-cut')); return env2.doc.startViewTransition(a); };
    const second = await swapPage(() => {}, { content: env.content, from: '/notes', animate: true });
    finishFirst();
    await first.finished;
    assert.ok(classes.has('page-cut'), 'das Ende des ueberholten Wechsels nahm dem laufenden den Schnitt');
    env2.finish();
    await second.finished;
    assert.ok(!classes.has('page-cut'), 'page-cut bleibt nach dem Wechsel stehen - auch Theme-Wechsel schnitten dann');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }

  const rules = [...eachRule(css('layout.css'))];
  const plain = rules.filter((r) => !r.at.length);
  const bodiesOf = (sel) => plain.filter((r) => selectorList(r.selector).some((x) => x.replace(/\s+/g, '') === sel)).map((r) => r.body).join(';');
  for (const img of ['old(root)', 'old(page-toolbar)']) {
    assert.match(bodiesOf(`html.page-cut::view-transition-${img}`), /display:\s*none/, `${img}: das alte Bild blendet weiter aus - Doppelbelichtung`);
  }
  for (const img of ['new(root)', 'new(page-toolbar)', 'group(root)']) {
    assert.match(bodiesOf(`html.page-cut::view-transition-${img}`), /animation:\s*none/, `${img}: das neue Bild blendet weiter ein`);
  }
  // Der Schnitt ist eine Klasse, kein Typ: er gilt auch, wo der Browser
  // `:active-view-transition-type()` nicht kennt.
  assert.deepEqual(rules.filter((r) => /active-view-transition-type\(kitchen\)/.test(r.selector)).map((r) => r.selector), [],
    'der Typ kitchen ist im Schnitt aufgegangen');
  assert.deepEqual(rules.filter((r) => /\.page-transition--in/.test(r.selector)).map((r) => r.selector), [],
    'kein Rueckfall blendet die Seite ohne View Transition');
  const router = readFileSync(new URL('../public/router.js', import.meta.url), 'utf8');
  assert.doesNotMatch(router, /types: isKitchenRoute/, 'der Router setzt noch einen eigenen Typ fuer die Kueche');
});

// Critique R22 (D1): Pille und Inhalt wechseln im selben Frame. Der Tausch
// selbst setzt die Navigation (`onSwap` im Update-Callback), die Pille springt;
// vorher setzte navigate() sie vor dem Laden und sie glitt 100-250ms vor dem
// Inhalt ans Ziel.
test('navigate D1: die Navigation wechselt im Tausch und springt - vorab nur, wenn das Laden die Frist reisst', async () => {
  const { createNavigateHarness } = await import('./router-navigate-harness.js');
  const { NAV_ACK_MS } = await import('../public/utils/router-navigate.js');
  const { FIRST_RENDER_WAIT_MS } = await import('../public/utils/view-transition.js');
  assert.equal(NAV_ACK_MS, FIRST_RENDER_WAIT_MS, 'die Frist der Quittung und die des alten Bildes laufen auseinander');

  const user = { id: 1, role: 'admin' };
  const fast = createNavigateHarness({ user });
  await fast.navigate('/', true);
  fast.setShell(true);
  const before = fast.log.nav.length;
  await fast.navigate('/tasks', true);
  const started = fast.log.renderStarted.at(-1);
  assert.equal(started.nav, before, 'die Navigation zeigte das Ziel, bevor die Seite getauscht war');
  const swapNav = fast.log.nav[before];
  assert.deepEqual(swapNav, { path: '/tasks', instant: true }, 'im Tausch springt die Pille nicht an ihr Ziel');

  // Ein langsames Seitenmodul (erster Besuch, langsames Netz): nach der Frist
  // quittiert die Navigation vorab, gleitend - und der Tausch setzt sie nicht doppelt.
  const slow = createNavigateHarness({ user, onRender: (route) => (route.path === '/budget' ? new Promise((r) => setTimeout(r, NAV_ACK_MS + 120)) : null) });
  await slow.navigate('/', true);
  slow.setShell(true);
  const mark = slow.log.nav.length;
  await slow.navigate('/budget', true);
  const during = slow.log.nav.slice(mark).filter((n) => n.path === '/budget');
  assert.equal(during[0]?.instant, false, 'ein Laden ueber die Frist laesst den Tipp ohne Antwort');
  assert.ok(!during.slice(1).some((n) => n.instant), 'der Tausch setzt die schon quittierte Navigation noch einmal');
});

test('swapPage: ein zweiter Wechsel vor dem Ende des ersten behaelt den Kopfnamen', async () => {
  // Zwei Tipps innerhalb der Transition: der Browser verwirft die erste, ihr
  // `finished` loest auf, waehrend die zweite ihr altes Bild noch nicht
  // aufgenommen hat. Bleibt der Kopf ueber den Wechsel derselbe Knoten, darf das
  // Aufraeumen der ersten ihm den Namen nicht mitten in der zweiten nehmen.
  const { swapPage } = await import('../public/utils/view-transition.js');
  const env = stubDocument();
  const finishers = [];
  const start = env.doc.startViewTransition;
  env.doc.startViewTransition = (callback) => {
    const tr = start(callback);
    let resolve;
    tr.finished = new Promise((r) => { resolve = r; });
    finishers.push(resolve);
    return tr;
  };
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    // Derselbe Kopf-Knoten in beiden Wechseln (Seite ersetzt ihn nicht).
    const first = await swapPage(() => {}, { content: env.content, from: '/meals', animate: true });
    const second = await swapPage(() => {}, { content: env.content, from: '/recipes', animate: true });
    finishers[0]();
    await first.finished;
    assert.equal(env.toolbarOld.style.viewTransitionName, 'page-toolbar',
      'das Ende des ersten Wechsels nimmt dem laufenden zweiten den Namen');
    finishers[1]();
    await second.finished;
    assert.equal(env.toolbarOld.style.viewTransitionName, '', 'nach dem letzten Wechsel ist der Name frei');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

test('swapPage: ohne API, verdeckt oder beim Kaltstart tauscht es direkt', async () => {
  const { swapPage } = await import('../public/utils/view-transition.js');
  const cases = [
    { name: 'ohne API', env: stubDocument({ api: false }), reduce: false, animate: true },
    { name: 'verdeckt', env: stubDocument({ visibility: 'hidden' }), reduce: false, animate: true },
    { name: 'Kaltstart', env: stubDocument(), reduce: false, animate: false },
  ];
  for (const { name, env, reduce, animate } of cases) {
    globalThis.document = env.doc;
    globalThis.matchMedia = () => ({ matches: reduce });
    try {
      let swapped = false;
      const promise = swapPage(() => { swapped = true; }, { content: env.content, animate });
      assert.equal(swapped, true, `${name}: synchron getauscht`);
      const { transition } = await promise;
      assert.equal(transition, false, name);
      assert.deepEqual(env.log, [], `${name}: keine Transition gestartet`);
    } finally {
      delete globalThis.document;
      delete globalThis.matchMedia;
    }
  }
});

// --------------------------------------------------------
// Critique 2026-10-16 (A5): die Blende laeuft auf dem Token - auch die Gruppe -
// und blendet unter reduzierter Bewegung, statt hart zu schneiden.
// --------------------------------------------------------
test('View Transition: die Gruppen laufen auf --duration-md/--ease-out, nicht auf dem UA-Default', () => {
  // Gemessen vorher: ::view-transition-group(root) 250ms (UA), die Bilder
  // 200ms - die Transition stand 306-316ms und schluckte so lange Tipps.
  const top = [...eachRule(css('layout.css'))].filter((r) => !r.at.length);
  const bySel = (needle) => top.filter((r) => selectorList(r.selector).some((x) => x.replace(/\s+/g, '') === needle));
  const groups = bySel('::view-transition-group(*)');
  assert.ok(groups.some((r) => /animation-duration:\s*var\(--duration-md\)/.test(r.body) && /animation-timing-function:\s*var\(--ease-out\)/.test(r.body)), 'jede Gruppe auf dem Token');
  // Die Bilder erben von ihrer Gruppe: eine Dauer an `(*)` liesse die stehenden
  // Namen (Gruppe `animation: none` = 0s) mit sich selbst blenden.
  for (const img of ['::view-transition-old(*)', '::view-transition-new(*)']) {
    assert.ok(bySel(img).every((r) => !/animation-duration/.test(r.body)), `${img}: keine eigene Dauer`);
  }
});

// Critique R21 (a1 P2, Frame-Serie): beim Ankommen auf / stand der alte Kopf
// ("Aufgaben") 5 von 5 Mal einen Frame lang deckend ueber dem Gruss. Die
// Gruppe `page-toolbar` steht (`animation: none`) - und der Shorthand setzt
// dabei auch `animation-fill-mode` auf `none`, das die Bilder erben. Das alte
// Kopfbild war nach 200ms fertig, die Transition lebte noch einen Frame (die
// Wurzel haelt ihr Ende per `both` aus dem UA-Stylesheet), und ohne Fuellung
// sprang das Bild dort auf Deckkraft 1 zurueck (gemessen: old(page-toolbar) 1,
// old(root) 0 im letzten Frame).
test('View Transition: ein Bild, das unter einer stehenden Gruppe blendet, haelt sein Ende (fill both)', () => {
  const rules = [...eachRule(css('layout.css'))];
  const REDUCE = /prefers-reduced-motion:\s*reduce/;
  const contexts = [
    { name: 'Basis', applies: (r) => !r.at.length },
    { name: 'reduce', applies: (r) => !r.at.length || r.at.every((a) => REDUCE.test(a)) },
  ];
  const PLAIN = /^::view-transition-(group|old|new)\(([\w-]+|\*)\)$/;
  for (const { name, applies } of contexts) {
    const decls = new Map();
    for (const rule of rules.filter(applies)) {
      for (const sel of selectorList(rule.selector)) {
        const m = sel.replace(/\s+/g, '').match(PLAIN);
        if (!m) continue;
        const key = `${m[1]}(${m[2]})`;
        decls.set(key, `${decls.get(key) ?? ''};${rule.body}`);
      }
    }
    const stands = (vtName) => [`group(${vtName})`, 'group(*)'].some((k) => /(^|;)\s*animation:\s*none/.test(decls.get(k) ?? ''));
    let checked = 0;
    for (const [key, body] of decls) {
      const m = key.match(/^(old|new)\(([\w-]+)\)$/);
      if (!m || !/animation-duration:/.test(body) || /animation:\s*none|display:\s*none/.test(body)) continue;
      if (!stands(m[2])) continue;
      checked += 1;
      assert.match(body, /animation-fill-mode:\s*(both|forwards)/,
        `${name}: ::view-transition-${key} blendet unter einer stehenden Gruppe ohne Fuellung - im letzten Frame der Transition steht es wieder deckend (Geisterframe)`);
    }
    assert.ok(checked >= 2, `${name}: der Guard prueft kein Bild mehr (${checked}) - liest er noch layout.css?`);
  }
});

test('reduzierte Bewegung: Theme-Wechsel und Regionen blenden - die Gruppen stehen, die Bilder blenden kurz', async () => {
  const { swapPage, swapTheme } = await import('../public/utils/view-transition.js');
  for (const [name, run] of [['swapPage', (env) => swapPage(() => {}, { content: env.content })], ['swapTheme', () => swapTheme(() => {})]]) {
    const env = stubDocument();
    env.doc.documentElement = { classList: { add() {}, remove() {}, contains: () => false } };
    globalThis.document = env.doc;
    globalThis.matchMedia = () => ({ matches: true });
    try {
      const pending = run(env);
      await Promise.resolve(); await Promise.resolve();
      assert.equal(env.log.filter((l) => l.startsWith('start')).length, 1, `${name}: unter reduzierter Bewegung startet die Blende`);
      env.finish();
      await pending;
    } finally { delete globalThis.document; delete globalThis.matchMedia; }
  }
  const reduced = [...eachRule(css('layout.css'))].filter((r) => r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a)));
  const bySel = (needle) => reduced.filter((r) => selectorList(r.selector).some((x) => x.replace(/\s+/g, '') === needle));
  assert.ok(bySel('::view-transition-group(*)').some((r) => /animation:\s*none\s*!important/.test(r.body)), 'die Gruppen tragen Lage und Groesse - sie stehen');
  for (const img of ['::view-transition-old(root)', '::view-transition-new(root)', '::view-transition-old(page-toolbar)', '::view-transition-new(page-toolbar)']) {
    const rules = bySel(img);
    assert.ok(rules.length && rules.every((r) => !/animation:\s*none/.test(r.body)), `${img}: blendet weiter`);
    assert.ok(rules.some((r) => /animation-duration:\s*var\(--duration-sm\)/.test(r.body)), `${img}: kurze Ersatz-Blende`);
  }
  assert.deepEqual([...bySel('::view-transition-old(*)'), ...bySel('::view-transition-new(*)')], [], 'die stehenden Namen erben weiter 0s');
});

/** Quelltext ohne Kommentare - ein "Daten-await" in einem Kommentar ist kein Warten. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('jede Kuechen-Seite setzt ihre Leiste vor dem ersten await ein', () => {
  const offenders = [];
  for (const page of ['meals', 'recipes', 'shopping', 'pantry']) {
    // Seit dem Ordnerschnitt (Mahlzeiten PR 2) steht render() einer Ordnerseite in index.ts.
    const entry = existsSync(new URL(`../public/pages/${page}/index.ts`, import.meta.url)) ? `${page}/index.ts` : `${page}.js`;
    const src = stripComments(readFileSync(new URL(`../public/pages/${entry}`, import.meta.url), 'utf8'));
    const start = src.indexOf('export async function render(');
    assert.ok(start >= 0, `${page}.js: render() nicht gefunden - der Guard liest nichts mehr`);
    const body = src.slice(start);
    const bar = body.indexOf('renderKitchenTabsBar(');
    const wait = body.search(/(^|[^\w-])await\s/m);
    assert.ok(bar >= 0, `${page}.js: render() setzt keine Kuechen-Leiste ein`);
    if (wait >= 0 && wait < bar) offenders.push(`${page}.js: erstes await vor renderKitchenTabsBar()`);
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

/*
 * 7. DIE ERSATZ-BLENDEN LEBEN AUCH BEI REDUZIERTER BEWEGUNG (Re-Critique
 *    2026-09-27, C5). reset.css setzte dort `transition-duration: 0s
 *    !important` auf JEDES Element - auch auf die Opacity-Blenden, die als
 *    bewegungsfreier Ersatz fuer Slides gebaut waren (Mehr-Blatt, Such-
 *    Overlay). Sie liefen nie; aus der Blende wurde ein harter Schnitt. Apple
 *    ersetzt Bewegung durch Ueberblenden, es schaltet sie nicht ab.
 *    Die Regel: Bewegung bleibt global aus, eine Blende meldet sich per
 *    `--motion-fade` davon ab - und NUR eine Blende darf das.
 */
function reducedMotionRules() {
  const out = [];
  for (const file of readdirSync(stylesDir).filter((f) => f.endsWith('.css'))) {
    const css = readFileSync(new URL(file, stylesDir), 'utf8');
    for (const rule of eachRule(css)) {
      if (!rule.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a))) continue;
      out.push({ file, selectors: rule.selector.split(',').map((s) => s.trim()), body: rule.body });
    }
  }
  return out;
}

/** `opacity 150ms, opacity .2s` -> nur Opacity? Dauer unter 1ms zaehlt als Schnitt.
 *  `visibility` darf MITLAUFEN: sie ist diskret und bewegt nichts, haelt aber
 *  eine ausblendende Flaeche bis zum Ende der Blende sichtbar (ohne sie kippte
 *  der Mehr-Backdrop im ersten Frame auf hidden, Codex-Review zu #2025). Eine
 *  Blende braucht trotzdem mindestens einen Opacity-Teil. */
function opacityFade(value) {
  const parts = value.split(/,(?![^(]*\))/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length || !parts.every((p) => /^(opacity|visibility|overlay|display)\b/.test(p))) return false;
  const fades = parts.filter((p) => /^opacity\b/.test(p));
  if (!fades.length) return false;
  return !fades.every((p) => /\b0?\.0\dms\b|\b0s\b/.test(p));
}

test('reduzierte Bewegung R20: Menue und Faltzeile blenden auch im Ausgang bzw. Rueckweg', () => {
  const layout = css('layout.css');
  const rm = [...eachRule(layout)].filter((r) => r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a)));
  const menu = rm.find((r) => r.selector.trim() === '.popover-menu');
  assert.ok(menu, 'die Regel fuer das Menue unter reduzierter Bewegung fehlt');
  assert.match(menu.body, /display var\(--duration-xs\) allow-discrete/, 'das Menue schliesst hart: ohne display im Uebergang faellt es sofort weg');
  assert.match(menu.body, /overlay var\(--duration-xs\) allow-discrete/);
  const fold = rm.find((r) => r.selector.trim() === '.page-toolbar--fold-row > *');
  assert.match(fold?.body ?? '', /transition:\s*opacity/, 'der Inhalt der Faltzeile springt statt zu blenden');
});

test('reduzierte Bewegung: die globale Sperre laesst Blenden durch, Bewegung nicht', () => {
  const reset = readFileSync(new URL('reset.css', stylesDir), 'utf8');
  const globalRule = [...eachRule(reset)].find((r) =>
    r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a)) && /^\*\s*,/.test(r.selector.trim()));
  assert.ok(globalRule, 'die globale Regel fuer reduzierte Bewegung fehlt');
  assert.match(globalRule.body, /--motion-fade:\s*0s/, 'ohne Abmeldung bleibt jede Transition bei 0s');
  assert.match(globalRule.body, /transition-duration:\s*var\(--motion-fade\)\s*!important/);
  // Seit R20 meldet sich auch eine ANIMATION ab, die nur blendet (`--motion-blend`,
  // der Large Title der gedeckelten Koepfe); alle anderen stehen bei 0s.
  assert.match(globalRule.body, /--motion-blend:\s*0s/, 'ohne Abmeldung bleibt jede Animation bei 0s');
  assert.match(globalRule.body, /animation-duration:\s*var\(--motion-blend\)\s*!important/, 'Animationen bleiben aus');
  // Seit R21 meldet sich mit `var(--spin-period)` auch die Statusdrehung ab
  // (eigener Guard: "Spinner D12") - sie ist keine Blende und steht nicht hier.
  const blendRules = [...eachRule(reset)].filter((r) => r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a))
    && /--motion-blend:\s*var\(/.test(r.body) && !/--motion-blend:\s*var\(--spin-period\)/.test(r.body));
  assert.deepEqual(blendRules.map((r) => r.selector.trim()), ['.page-toolbar--capped > .page-toolbar__title', '.period-swipe-in--fade'],
    'eine neue Abmeldung fuer Animationen: nur fuer Elemente, deren einzige Animation eine Blende ist (hier nachtragen und pruefen)');
  // R21 (D2): der Zeitraum-Wisch blendet unter reduzierter Bewegung ein - geprueft:
  // seine einzige Animation ist `period-swipe-fade`, und die aendert nur die Deckkraft.
  const layoutCss = css('layout.css');
  const fade = [...eachRule(layoutCss)].find((r) => r.selector.trim() === '.period-swipe-in--fade');
  assert.match(fade?.body ?? '', /animation:\s*period-swipe-fade var\(--duration-sm\) var\(--ease-out\)/);
  const frames = layoutCss.match(/@keyframes period-swipe-fade\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  assert.ok(/opacity/.test(frames) && !/transform|translate|scale/.test(frames), `period-swipe-fade bewegt mehr als die Deckkraft: ${frames}`);
  for (const name of ['page-title-settle', 'page-title-settle-back']) {
    const body = keyframesBody(name);
    assert.ok(body, `@keyframes ${name} fehlt`);
    const props = [...body.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(props)], ['opacity'], `${name} bewegt etwas - unter reduzierter Bewegung kaeme Bewegung zurueck`);
  }

  const rules = reducedMotionRules();
  const fades = new Set();
  for (const r of rules) {
    const m = r.body.match(/(?:^|;)\s*transition\s*:\s*([^;]+)/);
    if (m && opacityFade(m[1])) r.selectors.forEach((s) => fades.add(s));
  }
  assert.ok(fades.size >= 2, `der Scanner findet die Ersatz-Blenden nicht (${[...fades]}) - der Guard waere blind`);
  const optedIn = new Map();
  for (const r of rules) {
    const m = r.body.match(/(?:^|;)\s*--motion-fade\s*:\s*([^;]+)/);
    if (!m || /^0s$/.test(m[1].trim())) continue;
    r.selectors.forEach((s) => optedIn.set(s, `${r.file}: ${m[1].trim()}`));
  }
  for (const sel of fades) {
    assert.ok(optedIn.has(sel), `${sel}: Ersatz-Blende ohne --motion-fade - die globale Sperre schneidet sie ab`);
  }
  for (const [sel, where] of optedIn) {
    if (sel === '*' || sel.startsWith('*')) continue;
    assert.ok(fades.has(sel), `${sel} (${where}): meldet sich von der Sperre ab, blendet aber nicht nur - Bewegung kaeme zurueck`);
  }
  // Ausserhalb reduzierter Bewegung hat die Abmeldung nichts zu suchen.
  for (const file of readdirSync(stylesDir).filter((f) => f.endsWith('.css'))) {
    const css = readFileSync(new URL(file, stylesDir), 'utf8');
    for (const rule of eachRule(css)) {
      if (!/--motion-fade\s*:/.test(rule.body)) continue;
      assert.ok(rule.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a)), `${file}: ${rule.selector} setzt --motion-fade ausserhalb reduzierter Bewegung`);
    }
  }
});

/*
 * 8. GLAS SIEHT NUR BIS ZUR NAECHSTEN BACKDROP ROOT (Re-Critique 2026-09-28,
 *    A1 P1-1). `view-transition-name: nav-bottom` stand dauerhaft an
 *    `.nav-bottom` und machte die Zone zur Backdrop Root: der `backdrop-filter`
 *    der Kapsel `.nav-bottom__items` sah nur den transparenten Elternknoten,
 *    Schrift lief scharf zwischen den Tab-Labels durch. Dieselbe Falle stand an
 *    `.nav-sidebar` ueber `.nav-sidebar__indicator`. Backdrop Root wird ein
 *    Element mit `view-transition-name`, `opacity < 1`, `filter` oder `mask`.
 *    Der Guard sucht jedes Glas-Element (Regel mit `backdrop-filter`), leitet
 *    seine Vorfahren ab (Shell-Wurzeln, BEM-Block, Nachfahren-Selektor und die
 *    Schichten, in die router.js es haengt) und verlangt: keine dauerhafte Regel
 *    gibt einem Vorfahren eine dieser Eigenschaften. Waehrend eines
 *    Seitenwechsels (`html.page-swapping`, gesetzt von swapPage) ist der Name
 *    erlaubt - dort steht die Kapsel als eigenes Bild ohnehin still.
 *    `opacity: 0` ist ein versteckter Zustand und kein Befund.
 */
const SHELL_ROOTS = ['html', 'body', 'app', 'app-shell'];
// Schichten, in die router.js (und dashboard.js fuer den Speed-Dial) die
// Glas-Elemente haengt - nicht aus dem Klassennamen ablesbar.
const SHELL_PARENTS = {
  'page-fab': ['fab-layer', 'page-fab-group'],
  'fab-action': ['fab-actions', 'page-fab-group', 'fab-layer'],
  'fab-backdrop': ['page-fab-group', 'fab-layer'],
  'list-bulkbar': ['bulk-pill-layer'],
  toast: ['toast-container'],
};
// Namen, die nur fuer die Dauer EINES Wechsels stehen (Seitenwechsel, seit
// R24 S12 auch das Ein-/Ausklappen der Seitenleiste): waehrenddessen steht das
// Glas ohnehin als eigenes Bild.
const TRANSIENT_GATE = /\.(?:page-swapping|sidebar-gliding)\b/;

function splitTop(src, isSep) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of src) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (depth === 0 && isSep(ch)) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const selectorList = (sel) => splitTop(sel, (ch) => ch === ',');
const compoundsOf = (sel) => splitTop(sel, (ch) => /[\s>+~]/.test(ch));
/** Kennung eines Compounds: erste Klasse, sonst ID, sonst Tag (`:root` = html). */
function compoundKey(compound) {
  const c = compound.replace(/::[\w-]+(\([^)]*\))?/g, '');
  if (/^:root\b/.test(c)) return 'html';
  const cls = c.match(/[.#]([\w-]+)/);
  if (cls) return cls[1];
  const tag = c.match(/^([a-z][\w-]*)/i);
  return tag ? tag[1].toLowerCase() : null;
}
function declValue(body, prop) {
  const m = body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+)`));
  return m ? m[1].replace(/!important/, '').trim() : null;
}

function glassAncestors() {
  const glass = new Map();
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      const v = declValue(rule.body, 'backdrop-filter') ?? declValue(rule.body, '-webkit-backdrop-filter');
      if (!v || v === 'none') continue;
      for (const sel of selectorList(rule.selector)) {
        const parts = compoundsOf(sel);
        const subject = /** @type {string} */ (parts.at(-1));
        const own = compoundKey(subject);
        const ancestors = new Set(SHELL_ROOTS);
        parts.slice(0, -1).map(compoundKey).filter(Boolean).forEach((k) => ancestors.add(k));
        // Ein Pseudo-Element (body::after) hat seinen Wirt als Vorfahren.
        if (/::/.test(subject) && own) ancestors.add(own);
        const block = own?.includes('__') ? own.split('__')[0] : null;
        if (block) ancestors.add(block);
        for (const k of [own, block]) (SHELL_PARENTS[k] ?? []).forEach((p) => ancestors.add(p));
        if (!/::/.test(subject)) ancestors.delete(own);
        glass.set(`${file}: ${sel}`, ancestors);
      }
    }
  }
  return glass;
}

/** Was eine Regel am Element zur Backdrop Root macht (null = nichts). */
function backdropRootCause(body) {
  const vtn = declValue(body, 'view-transition-name');
  if (vtn && vtn !== 'none') return `view-transition-name: ${vtn}`;
  const filter = declValue(body, 'filter');
  if (filter && filter !== 'none') return `filter: ${filter}`;
  for (const prop of ['mask', '-webkit-mask', 'mask-image', '-webkit-mask-image']) {
    const v = declValue(body, prop);
    if (v && v !== 'none') return `${prop}: ${v}`;
  }
  const opacity = declValue(body, 'opacity');
  if (opacity && /^[\d.]+%?$/.test(opacity)) {
    const n = opacity.endsWith('%') ? parseFloat(opacity) / 100 : parseFloat(opacity);
    if (n > 0 && n < 1) return `opacity: ${opacity}`;
  }
  return null;
}

test('Glas: kein Vorfahre eines backdrop-filter-Elements ist dauerhaft eine Backdrop Root', () => {
  const glass = glassAncestors();
  assert.ok(glass.size >= 8, `der Scanner findet die Glas-Elemente nicht (${glass.size}) - der Guard waere blind`);
  const kapsel = [...glass].find(([k]) => k.endsWith('.nav-bottom__items'));
  assert.ok(kapsel && kapsel[1].has('nav-bottom'), 'die Kapsel und ihr Vorfahre .nav-bottom muessen erkannt sein');

  const offenders = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      const cause = backdropRootCause(rule.body);
      if (!cause) continue;
      for (const sel of selectorList(rule.selector)) {
        if (sel.includes('::view-transition') || TRANSIENT_GATE.test(sel)) continue;
        const subject = /** @type {string} */ (compoundsOf(sel).at(-1));
        if (/::/.test(subject)) continue;
        const key = compoundKey(subject);
        for (const [glassSel, ancestors] of glass) {
          if (ancestors.has(key)) offenders.push(`${file}: ${sel} { ${cause} } nimmt ${glassSel} den Hintergrund`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('swapPage: die Chrome-Namen stehen nur waehrend des Wechsels (html.page-swapping)', async () => {
  // Der Name macht die Leiste zur Backdrop Root (Guard oben). Er muss schon beim
  // Aufnehmen des alten Bildes stehen - also VOR startViewTransition - und nach
  // dem letzten Wechsel wieder weg sein, sonst blurrt die Kapsel nie.
  const { swapPage } = await import('../public/utils/view-transition.js');
  const env = stubDocument();
  const classes = new Set();
  env.doc.documentElement = {
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
  };
  const finishers = [];
  const start = env.doc.startViewTransition;
  env.doc.startViewTransition = (callback) => {
    env.log.push(`class=${classes.has('page-swapping')}`);
    const tr = start(callback);
    let resolve;
    tr.finished = new Promise((r) => { resolve = r; });
    finishers.push(resolve);
    return tr;
  };
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const first = await swapPage(() => {}, { content: env.content, from: '/tasks', animate: true });
    assert.equal(env.log[0], 'class=true', 'beim Aufnehmen des alten Bildes fehlte der Name - die Leiste blendete mit');
    const second = await swapPage(() => {}, { content: env.content, from: '/notes', animate: true });
    finishers[0]();
    await first.finished;
    assert.equal(classes.has('page-swapping'), true, 'das Ende des ersten Wechsels nimmt dem laufenden zweiten die Namen');
    finishers[1]();
    await second.finished;
    assert.equal(classes.has('page-swapping'), false, 'nach dem Wechsel bleibt die Leiste Backdrop Root - das Glas blurrt nie');

    await swapPage(() => {}, { content: env.content, animate: false });
    assert.equal(classes.has('page-swapping'), false, 'ohne Transition gibt es keinen Namen');
  } finally {
    delete globalThis.document;
    delete globalThis.matchMedia;
  }
});

/*
 * 11. DIE ZWEI GETEILTEN HELFER (Critique R16, P2 Bewegung): `swapContent`
 *     (utils/content-swap.js) fuer "derselbe Traeger, neuer Inhalt" und
 *     `redrawList`/`collapseRow` (utils/list-motion.js) fuer neu gezeichnete
 *     Listen. Gefahren werden die ECHTEN Module samt echtem ux.js und flip.js -
 *     gestubbt sind nur DOM und Uhr. Drei Zusagen je Helfer:
 *       a) der Tausch laeuft immer, genau einmal und synchron;
 *       b) unter reduzierter Bewegung bewegt sich nichts;
 *       c) der Endzustand braucht weder rAF noch ein `finish`-Ereignis.
 */
function motionEnv({ reduced = false, visibility = 'visible', dir = '' } = {}) {
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
  };
  globalThis.window = { matchMedia: (q) => ({ matches: reduced && /prefers-reduced-motion/.test(q) }) };
  globalThis.document = { visibilityState: visibility, documentElement: { dir } };
  globalThis.getComputedStyle = () => ({
    getPropertyValue: () => '',
    opacity: '1', paddingTop: '4px', paddingBottom: '4px', marginTop: '0px', marginBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px',
  });
  // (c): kein Helfer darf auf einen Frame warten - im verdeckten Tab kommt keiner.
  globalThis.requestAnimationFrame = () => { throw new Error('rAF darf fuer den Endzustand nicht noetig sein'); };
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  };
}

function motionEl(key, top = 0) {
  const el = {
    key,
    style: {},
    calls: [],
    cancelled: 0,
    top,
    getAttribute: (name) => (name === 'data-key' ? key : null),
    getBoundingClientRect: () => ({ left: 0, top: el.top, width: 300, height: 48 }),
    // `finished` loest NIE auf: wer darauf wartet, haengt (Zusage c).
    animate(keyframes, timing) {
      const anim = { keyframes, timing, finished: new Promise(() => {}), cancel: () => { el.cancelled += 1; } };
      el.calls.push(/** @type {never} */ (anim));
      return anim;
    },
  };
  return el;
}

/** Hat stagger diese Zeile angesetzt? Seit R19 eine Animation mit Startpunkt 0 und `fill: 'backwards'`. */
const staggered = (el) => el.calls.some((c) => c.keyframes[0]?.opacity === 0 && c.timing?.fill === 'backwards');
/** Animiert ein Aufruf Layout (Hoehe, Abstaende)? Die gehaltene geschlossene Form zaehlt nicht, sie bewegt nichts. */
const animatesLayout = (call) => call.keyframes.some((k) => 'height' in k) && call.keyframes[0]?.height !== call.keyframes.at(-1)?.height;

const motionHost = (rows) => {
  const host = motionEl('host');
  host.rows = rows;
  host.querySelectorAll = () => host.rows;
  host.closest = () => null;
  return host;
};

test('swapContent: der Tausch laeuft einmal und VOR der Blende, die Blende beginnt bei 0,4 ohne Versatz', async () => {
  const restore = motionEnv();
  try {
    const { swapContent, SWAP_FROM_OPACITY } = await import('../public/utils/content-swap.js');
    const host = motionHost([]);
    const log = [];
    const origAnimate = host.animate;
    host.animate = (...args) => { log.push('animate'); return origAnimate.apply(host, args); };
    const anim = swapContent(host, () => log.push('update'));
    assert.deepEqual(log, ['update', 'animate']);
    assert.ok(anim, 'die Blende ist gestartet');
    assert.deepEqual(anim.keyframes, [{ opacity: SWAP_FROM_OPACITY }, { opacity: 1 }], 'nur Deckkraft, kein leerer Frame');
    assert.equal(anim.timing.duration, 200, '--duration-md (Rueckfall ohne Stylesheet)');
    assert.equal(anim.timing.fill, undefined, 'kein fill: am Ende gilt das Stylesheet');
    assert.deepEqual(host.style, {}, 'kein Inline-Stil am Traeger');
  } finally { restore(); }
});

test('swapContent: gerichtet kommt der Inhalt von der Seite, zu der man blaettert - in RTL gespiegelt', async () => {
  const { swapContent, SWAP_SHIFT_PX } = await import('../public/utils/content-swap.js');
  for (const [dir, direction, expected] of [['', 1, SWAP_SHIFT_PX], ['', -1, -SWAP_SHIFT_PX], ['', 7, SWAP_SHIFT_PX], ['rtl', 1, -SWAP_SHIFT_PX], ['rtl', -1, SWAP_SHIFT_PX]]) {
    const restore = motionEnv({ dir });
    try {
      const anim = swapContent(motionHost([]), () => {}, { direction });
      assert.equal(anim.keyframes[0].transform, `translateX(${expected}px)`, `dir=${dir || 'ltr'} direction=${direction}`);
      assert.equal(anim.keyframes[1].transform, 'none');
    } finally { restore(); }
  }
});

test('swapContent: reduzierte Bewegung nimmt den Versatz, die kurze Blende bleibt', async () => {
  const restore = motionEnv({ reduced: true });
  try {
    const { swapContent } = await import('../public/utils/content-swap.js');
    let ran = 0;
    const anim = swapContent(motionHost([]), () => { ran += 1; }, { direction: 1 });
    assert.equal(ran, 1);
    assert.equal(anim.keyframes[0].transform, undefined, 'kein translate');
    assert.equal(anim.keyframes[1].transform, undefined);
    assert.equal(anim.timing.duration, 150, '--duration-sm');
  } finally { restore(); }
});

test('swapContent: ohne Blende (verdeckt, kein animate, animate:false, kein Traeger) steht der Inhalt trotzdem', async () => {
  const { swapContent } = await import('../public/utils/content-swap.js');
  const cases = [
    ['verdeckter Tab', { visibility: 'hidden' }, () => motionHost([]), {}],
    ['kein animate', {}, () => ({ style: {} }), {}],
    ['animate: false', {}, () => motionHost([]), { animate: false }],
    ['kein Traeger', {}, () => null, {}],
  ];
  for (const [name, env, makeHost, opts] of cases) {
    const restore = motionEnv(/** @type {Parameters<typeof motionEnv>[0]} */ (/** @type {unknown} */ (env)));
    try {
      const host = makeHost();
      let ran = 0;
      const anim = swapContent(host, () => { ran += 1; }, /** @type {Parameters<typeof swapContent>[2]} */ (/** @type {unknown} */ (opts)));
      assert.equal(ran, 1, `${name}: der Tausch laeuft`);
      assert.equal(anim, null, `${name}: keine Blende`);
      assert.equal(host?.calls?.length ?? 0, 0, `${name}: animate nicht gerufen`);
    } finally { restore(); }
  }
});

test('swapContent: ein neuer Aufruf bricht die laufende Blende ab; ein werfender Tausch startet keine', async () => {
  const restore = motionEnv();
  try {
    const { swapContent } = await import('../public/utils/content-swap.js');
    const host = motionHost([]);
    swapContent(host, () => {});
    assert.equal(host.cancelled, 0);
    swapContent(host, () => {}, { direction: -1 });
    assert.equal(host.cancelled, 1, 'die erste Blende ist abgebrochen');
    assert.equal(host.calls.length, 2);
    // Ein anderer Traeger bleibt unberuehrt.
    const other = motionHost([]);
    swapContent(other, () => {});
    assert.equal(host.cancelled, 1);

    const broken = motionHost([]);
    assert.throws(() => swapContent(broken, () => { throw new Error('render kaputt'); }), /render kaputt/);
    assert.equal(broken.calls.length, 0, 'kein Einblenden eines halben Inhalts');
  } finally { restore(); }
});

test('redrawList: ein Aufbau aus dem Leeren staffelt - einmal je Traeger - und klappt nichts auf', async () => {
  const restore = motionEnv();
  try {
    const { redrawList } = await import('../public/utils/list-motion.js');
    const host = motionHost([]);
    let renders = 0;
    const opts = { selector: '.row', keyAttr: 'data-key' };
    assert.deepEqual(redrawList(host, () => { renders += 1; }, opts), { first: false, entered: 0, moved: 0 }, 'leer: nichts zu bewegen');
    const a = motionEl('a', 0);
    const b = motionEl('b', 48);
    const drawn = redrawList(host, () => { renders += 1; host.rows = [a, b]; }, opts);
    assert.equal(renders, 2, 'render laeuft je Aufruf genau einmal');
    assert.equal(drawn.first, true);
    assert.ok(staggered(a), 'stagger hat die Zeilen angesetzt');
    assert.ok(!a.calls.some(animatesLayout), 'der Aufbau klappt nichts auf');

    // Derselbe Traeger zeigt zwischendurch etwas anderes (anderer Reiter) und
    // baut die Liste dann wieder auf: keine Zeile gilt als "neu", und das
    // gestaffelte Einblenden wiederholt sich nicht.
    host.rows = [];
    const a2 = motionEl('a', 0);
    const b2 = motionEl('b', 48);
    const again = redrawList(host, () => { host.rows = [a2, b2]; }, opts);
    assert.equal(again.entered, 0);
    assert.equal(a2.calls.length + b2.calls.length, 0, 'kein Aufklappen jeder Zeile beim Zurueckkehren');
    assert.ok(!staggered(a2), 'und kein zweites Staffeln');
  } finally { restore(); }
  // stagger raeumt seine Inline-Werte per Timer ab - abwarten, damit kein Test daran haengt.
  await new Promise((r) => setTimeout(r, 500));
});

test('redrawList: eine neue Zeile klappt ein (ohne FLIP darueber), eine reine Umsortierung gleitet', async () => {
  const restore = motionEnv();
  try {
    const { redrawList } = await import('../public/utils/list-motion.js');
    const opts = { selector: '.row', keyAttr: 'data-key' };
    const host = motionHost([motionEl('a', 0), motionEl('b', 48)]);
    redrawList(host, () => {}, opts); // erster Aufbau

    // Neue Zeile "c" zwischen a und b: b rutscht im Layout nach unten.
    const a2 = motionEl('a', 0); const c2 = motionEl('c', 48); const b2 = motionEl('b', 96);
    const entered = redrawList(host, () => { host.rows = [a2, c2, b2]; }, opts);
    assert.deepEqual(entered, { first: false, entered: 1, moved: 0 });
    // Seit R19 ohne Hoehenanimation (expandIn, test:ux-utils): die neue Zeile
    // blendet ein, ihre Nachbarn im DOM gleiten per FLIP aus der Lage ohne sie.
    assert.equal(c2.calls.length, 1, 'die neue Zeile tritt ein');
    assert.equal(c2.calls[0].keyframes[0].opacity, 0);
    assert.ok(c2.calls[0].keyframes.every((f) => !('height' in f)), 'keine Hoehe in den Keyframes');
    assert.equal(b2.calls.length, 0, 'kein zweiter Versatz aus dem Listen-FLIP obendrauf');

    // Reine Umsortierung: b vor a.
    const b3 = motionEl('b', 0); const a3 = motionEl('a', 48); const c3 = motionEl('c', 96);
    host.rows = [a2, c2, b2];
    a2.top = 0; c2.top = 48; b2.top = 96;
    const moved = redrawList(host, () => { host.rows = [b3, a3, c3]; }, opts);
    assert.deepEqual(moved, { first: false, entered: 0, moved: 3 });
    assert.deepEqual(b3.calls[0].keyframes, [{ transform: 'translate(0px, 96px)' }, { transform: 'none' }]);
    assert.equal(b3.calls[0].timing.duration, 200, '--duration-md');
  } finally { restore(); }
  await new Promise((r) => setTimeout(r, 500));
});

test('redrawList/collapseRow: unter reduzierter Bewegung laeuft nur das Neuzeichnen', async () => {
  const restore = motionEnv({ reduced: true });
  try {
    const { redrawList, collapseRow } = await import('../public/utils/list-motion.js');
    const opts = { selector: '.row', keyAttr: 'data-key' };
    const a = motionEl('a', 0);
    const host = motionHost([a]);
    redrawList(host, () => {}, opts);
    assert.equal(a.calls.length, 0, 'kein gestaffeltes Einblenden');
    const a2 = motionEl('a', 48); const n = motionEl('n', 0);
    let ran = 0;
    redrawList(host, () => { ran += 1; host.rows = [n, a2]; }, opts);
    assert.equal(ran, 1);
    // Seit R20 blendet die neue Zeile ein (expandIn unter reduzierter Bewegung) -
    // weiter ohne Aufklappen, ohne FLIP und ohne jede Bewegung.
    assert.equal(a2.calls.length, 0, 'kein FLIP der bestehenden Zeile');
    assert.ok(n.calls.every((c) => c.keyframes.every((k) => Object.keys(k).every((key) => key === 'opacity' || key === 'offset'))),
      'weder Aufklappen noch FLIP - die neue Zeile blendet nur');
    await collapseRow(a2);
    // R19: blenden statt springen. Die Zeile geht per opacity, danach haelt
    // sie die geschlossene Form - nichts davon bewegt sich.
    assert.ok(a2.calls.length > 0, 'die Zeile verschwindet ohne Blende');
    assert.ok(!a2.calls.some(animatesLayout), 'kein Ausklappen');
    assert.ok(a2.calls.every((c) => c.keyframes.every((k) => !('transform' in k))), 'keine Bewegung unter reduzierter Bewegung');
  } finally { restore(); }
});

test('collapseOut R19: nur transform und opacity - die Nachbarn gleiten per FLIP, unter reduzierter Bewegung blenden sie', async () => {
  for (const reduced of [false, true]) {
    const restore = motionEnv({ reduced });
    try {
      const { collapseOut } = await import('../public/utils/ux.js');
      const neighbour = motionEl('n', 48);
      const row = motionEl('row', 0);
      row.nextElementSibling = neighbour;
      // Die gehaltene geschlossene Form nimmt der Zeile ihren Platz: der
      // Nachbar steht danach 48px hoeher.
      const animate = row.animate.bind(row);
      row.animate = (keyframes, timing) => {
        if (keyframes.some((k) => k.height === '0px')) neighbour.top = 0;
        return animate(keyframes, timing);
      };
      await collapseOut(row);
      assert.ok(!row.calls.some(animatesLayout), `${reduced}: die Zeile animiert Layout`);
      assert.ok(row.calls.some((c) => c.keyframes.at(-1).height === '0px' && c.timing.fill === 'forwards'),
        `${reduced}: die Zeile bleibt nicht zu, bis die Liste neu gezeichnet ist`);
      assert.equal(neighbour.calls.length, 1, `${reduced}: der Nachbar springt`);
      const [{ keyframes }] = neighbour.calls;
      if (reduced) {
        assert.deepEqual(keyframes.map((k) => Object.keys(k)), [['opacity'], ['opacity']], 'reduziert: blenden, nicht gleiten');
      } else {
        assert.deepEqual(keyframes, [{ transform: 'translate(0px, 48px)' }, { transform: 'none' }], 'der Nachbar gleitet nur mit transform');
      }
    } finally { restore(); }
  }
});

/* R21 (Critique 2026-10-21, D3): fiel die Zeile sofort auf null, schrumpfte ihre
 * Karte im selben Frame, waehrend die Zeilen darunter erst noch heranglitten -
 * die letzte stand bis zu 64px abgeschnitten unter der Kartenkante, und zwischen
 * Karte und naechster Gruppe lag ein leeres Band derselben Hoehe (200ms,
 * Aufgaben und Einkauf). Jetzt: geschlossene Lage messen, Nachbarn DORTHIN
 * gleiten lassen, die Karte kuerzt ihre Unterkante im selben Takt per
 * clip-path, und erst am Ende schliesst die Zeile - alles, was sich dann
 * noch bewegt, steht schon dort. Die Attrappe rechnet Layout wie der Browser:
 * solange die Zeile geschlossen ist, stehen Nachbarn 48px hoeher und die
 * Karte ist 48px kuerzer. */
test('collapseOut R21 (D3): erst gleiten, dann schliessen - die Karte geht mit, kein Clip, kein Leerband', async () => {
  const saved = { window: globalThis.window, document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame, CSS: globalThis.CSS };
  const log = [];
  let closed = 0;
  const mk = (name, { top = 0, height = 48, styles = {} } = {}) => {
    const el = {
      name, style: {}, calls: [], parentElement: null, nextElementSibling: null, isConnected: true, styles,
      contains: (n) => { for (let x = n; x; x = x.parentElement) if (x === el) return true; return false; },
      getBoundingClientRect: () => {
        const shift = closed > 0 && el.movesUp ? 48 : 0;
        const shrink = closed > 0 && el.shrinks ? 48 : 0;
        return { left: 0, top: top - shift, width: 300, height: height - shrink };
      },
      animate(keyframes, timing) {
        const anim = { keyframes, timing, playState: 'running', finished: Promise.resolve(), cancel: () => { anim.playState = 'idle'; if (anim.closes) closed -= 1; log.push(`cancel ${name}`); } };
        if (keyframes.some((k) => k.height === '0px')) { anim.closes = true; closed += 1; }
        el.calls.push(/** @type {never} */ (anim));
        log.push(`animate ${name} ${Object.keys(keyframes.at(-1)).join(',')}`);
        return anim;
      },
    };
    return el;
  };
  const link = (parent, kids) => { kids.forEach((k, i) => { k.parentElement = parent; k.nextElementSibling = kids[i + 1] ?? null; }); };
  const scroller = mk('scroller', { styles: { overflowY: 'auto' } });
  const list = mk('list', { height: 400 });
  const group = mk('group', { height: 140 });
  const group2 = mk('group2', { top: 160 });
  const carrier = mk('carrier', { top: 40, height: 96, styles: { backgroundColor: 'rgb(255, 255, 255)', borderBottomRightRadius: '16px', borderBottomLeftRadius: '16px', boxShadow: 'none' } });
  const row = mk('row', { top: 40 });
  const row2 = mk('row2', { top: 88 });
  link(scroller, [list]); link(list, [group, group2]); link(group, [carrier]); link(carrier, [row, row2]);
  row2.movesUp = true; group2.movesUp = true; carrier.shrinks = true; group.shrinks = true; list.shrinks = true;
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.document = { visibilityState: 'visible', documentElement: {}, body: {} };
  globalThis.getComputedStyle = (el) => ({ getPropertyValue: () => '', opacity: '1', overflowY: 'visible', backgroundColor: 'rgba(0, 0, 0, 0)', boxShadow: 'none', borderBottomWidth: '0px', ...(el?.styles ?? {}) });
  globalThis.requestAnimationFrame = () => { throw new Error('rAF darf fuer den Endzustand nicht noetig sein'); };
  globalThis.CSS = { supports: () => true };
  try {
    const { collapseOut } = await import('../public/utils/ux.js');
    await collapseOut(row, { duration: 10 });
    const glide = row2.calls.find((c) => c.keyframes.some((k) => 'transform' in k));
    assert.ok(glide, 'die Zeile darunter gleitet nicht');
    assert.deepEqual(glide.keyframes, [{ transform: 'none' }, { transform: 'translate(0px, -48px)' }], 'sie gleitet von ihrer Lage in die geschlossene - nicht von unten heran');
    const glide2 = group2.calls.find((c) => c.keyframes.some((k) => 'transform' in k));
    assert.deepEqual(glide2?.keyframes.at(-1), { transform: 'translate(0px, -48px)' }, 'die naechste Gruppe folgt mit demselben Weg - kein Leerband');
    const clip = carrier.calls.find((c) => c.keyframes.some((k) => 'clipPath' in k));
    assert.ok(clip, 'die Karte kuerzt ihre Unterkante nicht mit - die letzte Zeile wird abgeschnitten');
    assert.match(clip.keyframes[0].clipPath, /^inset\(-2px -2px 0px -2px round 0px 0px 18px 18px\)$/);
    assert.match(clip.keyframes.at(-1).clipPath, /^inset\(-2px -2px 48px -2px round 0px 0px 18px 18px\)$/, 'die Karte endet dort, wo sie geschlossen endet');
    assert.ok(!group.calls.length && !list.calls.length, 'nur was eine Flaeche malt, wird gekappt');
    // Geschlossen wird ZULETZT: die Zeile geht erst auf null, wenn alles steht.
    const closeAt = log.lastIndexOf('animate row opacity,height,paddingTop,paddingBottom,marginTop,marginBottom,borderTopWidth,borderBottomWidth');
    assert.ok(closeAt > log.indexOf('animate row2 transform'), `die Zeile schliesst vor dem Gleiten: ${log.join(' | ')}`);
    assert.equal(row.calls.at(-1).timing.fill, 'forwards', 'die Zeile bleibt zu, bis die Liste neu gezeichnet ist');
    assert.equal(row.calls.at(-1).playState, 'running');
    assert.equal(glide.playState, 'idle', 'die Bewegung ist am Ende abgenommen');
    assert.equal(row2.style.transform, '', 'kein Inline-Halt bleibt stehen');
    assert.equal(carrier.style.clipPath, '', 'keine Kappe bleibt an der Karte');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
});

test('collapseRow: klappt die Zeile aus, mit der letzten Zeile die Gruppe - und loest auch ohne finish auf', async () => {
  const restore = motionEnv();
  try {
    const { collapseRow } = await import('../public/utils/list-motion.js');
    await collapseRow(null); // nichts zu tun

    const row = motionEl('a');
    const started = Date.now();
    await collapseRow(row); // `finished` loest in motionEl NIE auf
    assert.ok(Date.now() - started < 1000, 'der Timer loest auf, nicht das Ereignis');
    // R19: erst die Blende (opacity + transform, Compositor), dann die
    // gehaltene geschlossene Form in einem Frame.
    assert.equal(row.calls.length, 2);
    assert.deepEqual(Object.keys(row.calls[0].keyframes[1]).sort(), ['opacity', 'transform']);
    assert.equal(row.calls[1].keyframes[1].height, '0px');
    assert.equal(row.calls[1].timing.fill, 'forwards', 'bleibt zu, bis die Liste neu gezeichnet ist');
    assert.equal(row.calls[0].timing.duration, 150, '60 % von --duration-lg');

    const group = motionEl('group');
    const only = motionEl('x');
    group.querySelectorAll = () => [only];
    await collapseRow(only, { group, selector: '.row' });
    assert.equal(only.calls.length, 0);
    assert.equal(group.calls.length, 2, 'die Gruppe geht mit ihrer letzten Zeile');

    const group2 = motionEl('group2');
    const one = motionEl('y');
    group2.querySelectorAll = () => [one, motionEl('z')];
    await collapseRow(one, { group: group2, selector: '.row' });
    assert.equal(one.calls.length, 2);
    assert.equal(group2.calls.length, 0);
  } finally { restore(); }
});

/*
 * 12. DER STANDARD HAELT NUR, WENN DIE MODULE IHN AUFRUFEN. Die Helfer oben
 *     sind getestet; ob eine Seite sie benutzt, sieht man ihnen nicht an. Die
 *     Listen unten sind das Inventar: jede Zeile ist ein Traeger, dessen
 *     Inhaltswechsel bzw. Listenaenderung vor R16 ein harter Schnitt war (oder
 *     eine eigene Einzelloesung trug). Wer einen davon wieder direkt neu
 *     zeichnet, macht den Guard rot.
 */
const pageSource = (name) => pageText(name);

test('Inhaltswechsel: Reiter, Zeitraeume und Bereiche tauschen ueber swapContent/swapPeriod', () => {
  const carriers = [
    ['rewards', /swapContent\(el, draw, \{ direction/, 'Reiterwechsel'],
    ['housekeeping', /swapContent\(content, \(\) => \{/, 'Reiterwechsel'],
    ['housekeeping', /swapPeriod\(content, towards, \(\) => renderReports\(content\)\)/, 'Berichtsmonat'],
    ['budget', /swapContent\(_container\.querySelector\('#budget-body'\), renderBody, \{ direction \}\)/, 'Reiterwechsel'],
    ['budget', /swapPeriod\(bodyEl\(\), dir,/, 'Monat/Berichtszeitraum'],
    ['budget', /swapContent\((?:body|bodyEl\(\)), renderBody\)/, 'Aufloesung der Statistik (seit R24 am Zeitraum, changeStatsRange)'],
    ['calendar', /swapPeriod\(_container\?\.querySelector<HTMLElement>\('#cal-body'\), dir, renderView\)/, 'Blaettern per Pfeil und Kuerzel'],
    ['calendar', /swapPeriod\(_container\?\.querySelector<HTMLElement>\('#cal-body'\), towardsToday, renderView\)/, 'Heute'],
    ['meals', /swapPeriod\(mealsState\._container\?\.querySelector\('#week-grid'\) \?\? null, step, renderWeekGrid\)/, 'Woche'],
    ['schedule', /swapContent\(bodyEl\(\), renderPage, \{ direction \}\)/, 'Reiterwechsel'],
    ['schedule', /swapPeriod\(bodyEl\(\), step, renderPage\)/, 'Woche/Tag der Uebersicht'],
    ['health', /swapContent\(panel, null, \{ direction \}\)/, 'Bereichswechsel in jeder Breite (schmal mit Richtung, R18)'],
  ];
  const missing = carriers.filter(([name, pattern]) => !pattern.test(name === 'calendar' ? calendarSource() : pageSource(name))).map(([name, , what]) => `${name}.js: ${what}`);
  assert.deepEqual(missing, [], `Traeger ohne den geteilten Uebergang:\n  ${missing.join('\n  ')}`);
  // Der Wisch im Kalender bringt sein eigenes Hereingleiten mit - kein zweiter Uebergang darueber.
  // Seit R21 (D2) ueber stepFromSwipe, das die Uhrzeit des Nachbarn behaelt.
  assert.match(pageSource('calendar'), /onStep: \(step\) => stepFromSwipe\(bodyEl, step\)/);
  assert.match(pageSource('calendar'), /async function stepFromSwipe\(bodyEl: HTMLElement, step: number\) \{[\s\S]*?await navigate\(step, \{ swap: false \}\);/);
  // Die zwei Einzelloesungen sind im Helfer aufgegangen.
  for (const file of ['budget.css', 'health.css']) {
    assert.ok(![...eachRule(css(file))].some((r) => /--entering\b/.test(r.selector)), `${file}: eigene Einblend-Klasse`);
  }
});

test('Listenbewegung: Module, die ihre Zeilen neu bauen, nutzen list-motion bzw. die Bausteine dahinter', () => {
  const modules = [
    ['housekeeping', /redrawList\(content, \(\) => drawTasks\(content\)/, 'Aufgabenliste'],
    ['housekeeping', /collapseRow\(row\)\.then\(repaint\)/, 'geloeschte Aufgabe klappt aus'],
    ['rewards', /await collapseRow\(rowEl, \{ group:/, 'entschiedene Anfrage klappt aus'],
    ['waste', /redrawList\(host, \(\) => drawUpcoming\(host\)/, 'Abholungen'],
    ['waste', /redrawList\(host, \(\) => drawTypes\(host\)/, 'Abfallarten'],
    ['waste', /redrawList\(host, \(\) => drawSources\(host\)/, 'Quellen'],
    ['pantry', /redrawList\(list, \(\) => drawList\(list\)/, 'Vorrat nach Datenaenderung'],
    ['pantry', /collapseOut\(rowEl_\)/, 'geloeschter Artikel klappt aus'],
    ['shopping', /flipPlay\(listEl,/, 'Einkauf (Bestand)'],
    ['tasks', /await collapseOut\(lastInGroup \? group : row\)/, 'Aufgaben (Bestand)'],
  ];
  const missing = modules.filter(([name, pattern]) => !pattern.test(pageSource(name))).map(([name, , what]) => `${name}.js: ${what}`);
  assert.deepEqual(missing, [], `Liste ohne Bewegung:\n  ${missing.join('\n  ')}`);
  // Belohnungen: das Skelett steht nur beim ersten Aufbau, nicht bei jedem Wechsel.
  const rewards = pageSource('rewards');
  const fn = rewards.slice(rewards.indexOf('async function renderCurrentTab('), rewards.indexOf('async function renderCurrentTab(') + 900);
  assert.match(fn, /if \(first\) \{\s*draw\(el, html`\$\{foreign\(renderSkeletonList/, 'Skelett nur unter `first`');
});

/* R21 (Critique 2026-10-21, D3): der Zaehler einer Gruppe zog erst nach dem
 * Austritt nach - gemessen ~900ms (Aufgaben) bzw. ~1,7s (Einkauf) nach dem
 * Haken, 400ms nachdem die Zeile zu gehen begann. Der neue Stand steht vor dem
 * Austritt fest; die Zaehler nehmen ihn im Frame an, in dem die Zeile
 * ausblendet (gemessen danach: @497 bzw. @1257ms, Blende ab 513 bzw. 1264). */
test('D3 (R21): der Zaehler wechselt im Frame des Austritts, nicht nach ihm - Aufgaben und Einkauf', () => {
  const tasks = pageSource('tasks');
  const reload = tasks.slice(tasks.indexOf('async function reloadWithRowMotion('), tasks.indexOf('function previewGroupCounts('));
  assert.match(reload, /previewGroupCounts\(container\);\s*await collapseOut\(lastInGroup \? group : row\)/, 'Aufgaben: die Zaehler stehen erst nach dem Austritt');
  const preview = tasks.slice(tasks.indexOf('function previewGroupCounts('), tasks.indexOf('function patchRowRemoval('));
  assert.match(preview, /groupBy\(filteredTasks\(\), state\.groupMode\)/, 'Aufgaben: die Vorschau rechnet aus dem neuen Bestand, wie patchRowRemoval');
  const shopping = pageSource('shopping');
  const settle = shopping.slice(shopping.indexOf('function settleItemPlacements('), shopping.indexOf('function updateItemRow('));
  assert.match(settle, /if \(closingRows\.length\) previewGroupCounts\(listEl, first\);\s*const closing = closingRows\.map\(\(row\) => collapseOut\(row\)\);/, 'Einkauf: die Zaehler stehen erst nach dem Umzug');
});

/* R17, Bewegung: "das System steht, die Abdeckung fehlt". Acht Seiten bauten
 * ihre Liste nach Anlegen und Loeschen hart neu. Jede Zeile hier ist eine
 * Stelle, an der die DATEN sich aendern - nicht die Frage (Filter, Suche). */
test('Listenbewegung R17: Notizen, Dokumente, Kontakte, Budget, Inventar, Abos, Aufteilung und Geburtstage zeichnen ueber list-motion', () => {
  const modules = [
    ['notes', /redrawList\(grid, \(\) => drawGrid\(grid\), \{ selector: NOTE_CARD, keyAttr: 'data-id' \}\)/, 'Raster'],
    ['notes', /state\.notes = state\.notes\.filter\(\(n\) => n\.id !== id\);\s*renderNotesAndFilters\(\{ motion: true \}\)/, 'geloeschte Notiz'],
    ['notes', /closeSavedEditorWhenActive\(\);\s*renderNotesAndFilters\(\{ motion: true \}\)/, 'gespeicherte Notiz'],
    ['documents', /redrawList\(list, drawDocuments, \{ selector: DOCUMENT_ITEM, keyAttr: 'data-id' \}\)/, 'Liste und Raster'],
    ['documents', /Promise\.all\(leaving\.map\(\(row\) => collapseRow\(row\)\)\)\.then\(/, 'geloeschte Zeile klappt aus'],
    ['contacts', /redrawList\(container, \(\) => drawList\(container, \{ animate \}\), \{ selector: CONTACT_ROW, keyAttr: 'data-id' \}\)/, 'Liste'],
    ['contacts', /collapseRow\(row, \{ group: row\?\.closest\('\.contact-group'\), selector: CONTACT_ROW \}\)/, 'geloeschter Kontakt klappt aus, mit dem letzten die Gruppe'],
    ['budget', /redrawList\(body, renderBody, \{ selector: BUDGET_ENTRY, keyAttr: 'data-id' \}\)/, 'Buchungsliste'],
    ['budget', /summaryWith\(state\.summary, \[entry\], -1\);[\s\S]{0,260}collapseEntryThenRedraw\(id\);/, 'geloeschte Buchung klappt aus'],
    // Seit Stufe C (Budget PR 2b) kommt showToast als Import aus utils/toast-show.js.
    ['budget', /closeModal\(\{ force: true, context: modalContext \}\);\s*redrawEntries\(\);\s*showToast\(t\('budget\.addedToast'\)/, 'neue Buchung zieht auf'],
    ['inventory', /redrawList\(host, renderListBody, \{ selector: INVENTORY_ITEM_ROW, keyAttr: 'data-id' \}\)/, 'Gegenstaende'],
    // Seit dem Schnitt (Inventar PR 2) liest der Teil `inventoryState._container` und fragt typisiert.
    ['inventory', /await collapseRow\(inventoryState\._container\?\.querySelector<HTMLElement>\(`#inventory-list \.list-row\[data-id="\$\{id\}"\]`\)/, 'geloeschter Gegenstand klappt aus'],
    ['subscriptions', /redrawList\(content, drawContent, \{ selector: SUBSCRIPTION_ROW, keyAttr: 'data-swipe-id' \}\)/, 'Abos'],
    ['subscriptions', /await collapseRow\((?:subsState\.)?container!?\.querySelector\(`#subscriptions-list \.swipe-row\[data-swipe-id=/, 'geloeschtes Abo klappt aus'],
    ['split-expenses', /redrawList\(main, \(\) => drawMain\(main\), \{ selector: SPLIT_ROW, keyAttr: 'data-row-key' \}\)/, 'Ausgaben und Serien'],
    // Seit dem Schnitt (Geteilte Ausgaben PR 2) zeichnet ein Teil ueber `splitHooks.renderAll!` und liest `splitState._container`.
    ['split-expenses', /await collapseSplitRow\(`expense-\$\{id\}`\);\s*splitHooks\.renderAll!\(\{ motion: true \}\)/, 'geloeschte Ausgabe klappt aus'],
    ['split-expenses', /await collapseSplitRow\(`recurring-\$\{recurring!\.id\}`\);\s*splitHooks\.renderAll!\(\{ motion: true \}\)/, 'geloeschte Serie klappt aus'],
    ['split-expenses', /splitHooks\.renderAll!\(\);[\s\S]{0,260}swapContent\(splitState\._container\?\.querySelector\(`#split-main \[data-row-key="recurring-\$\{id\}"\]`\) \?\? null, null\);/, 'Pausieren/Fortsetzen blendet die Serienzeile'],
    // Die Geburtstage misst die gezeichnete Seite (Geburtstage PR 3):
    // test-birthdays-page.js, 'Loeschen: die Zeile klappt aus ...'.
  ];
  const missing = modules.filter(([name, pattern]) => !pattern.test(pageSource(name))).map(([name, , what]) => `${name}.js: ${what}`);
  assert.deepEqual(missing, [], `Liste ohne Bewegung:\n  ${missing.join('\n  ')}`);
  // Die Zeile muss das Attribut auch TRAGEN, an dem die Bewegung sie
  // wiedererkennt - ein Selektor ohne Treffer zeichnet still ohne Bewegung.
  const carried = [
    ['notes', /class="note-card \$\{[^}]+\}"\s+data-id="\$\{note\.id\}"/],
    ['documents', /<article class="document-card\$\{[^}]+\}" data-id="\$\{doc\.id\}">/],
    ['documents', /<article class="list-row document-row\$\{[^}]+\}" data-id="\$\{doc\.id\}">/],
    // Seit Kontakte PR 2 eine lit-Vorlage: das Attribut ist gebunden, ohne Anfuehrungszeichen.
    ['contacts', /contact-item" data-id=\$\{c\.id\}/],
    // Die erwartete Abo-Zeile (#1844) hat keine Buchung und damit keine id;
    // jede Zeile MIT Buchung traegt sie weiter.
    // Seit Budget PR 2c eine lit-Vorlage: das Attribut setzt die Direktive optionalAttr.
    ['budget', /const rowInteraction = masked \? optionalAttr\('', ''\)\s*: fromSubscription \? optionalAttr\('data-open-subscription', [^\n]+\)\s*: optionalAttr\('data-id', String\(e\.id\)\);/],
    // Seit Inventar PR 2 eine lit-Vorlage: das Attribut ist gebunden, ohne Anfuehrungszeichen.
    ['inventory', /<div class="list-row" data-id=\$\{item\.id\} data-md-id=/],
    ['subscriptions', /data-swipe-id="\$\{subscription\.id\}"/],
    ['split-expenses', /data-expense-id="\$\{expense\.id\}" data-row-key="expense-\$\{expense\.id\}"/],
    ['split-expenses', /data-expense-view="\$\{expense\.id\}" data-row-key="expense-\$\{expense\.id\}"/],
    ['split-expenses', /split-recurring-row\$\{[^}]+\}" data-row-key="recurring-\$\{recurring\.id\}"/],
  ];
  const bare = carried.filter(([name, pattern]) => !pattern.test(pageSource(name))).map(([name, pattern]) => `${name}.js: ${pattern}`);
  assert.deepEqual(bare, [], `Zeile ohne Wiedererkennungs-Attribut:\n  ${bare.join('\n  ')}`);
});

const publicSource = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');

test('Liste + Detail: ein Wechsel der Auswahl blendet die Detailspalte, ein Neuzeichnen derselben nicht', () => {
  const md = publicSource('utils/master-detail.js');
  // Nur select() mit einer ANDEREN Auswahl blendet ...
  assert.match(md, /if \(!same \|\| bodyEl\.hidden\) paint\(selected, \{ swap: !same \}\);/);
  // ... und zwar NACH dem Zeichnen, ohne Richtung (nur opacity: ein transform
  // machte die Spalte zum Bezugsrahmen ihres klebenden Kopfes).
  const paint = md.slice(md.indexOf('async function paint('), md.indexOf('function showLoadError('));
  assert.match(paint, /createIcons\(\{ el: bodyEl \}\);[\s\S]{0,260}if \(swap\) swapContent\(bodyEl, null\);\n  \}/);
  assert.ok(paint.indexOf('await renderDetail') < paint.indexOf('swapContent(bodyEl'), 'erst zeichnen, dann blenden');
  // refresh({ repaint }) zeichnet dieselbe Auswahl neu - ohne Blende.
  assert.match(md, /if \(repaint && selected != null && isSplit\(\)\) paint\(selected\);/);
  assert.equal((md.match(/swap: /g) ?? []).length, 1, 'genau eine Stelle setzt swap');
});

const ruleBodies = (file, selector) => [...eachRule(css(file))]
  .filter((r) => r.selector.replace(/\s+/g, ' ').trim() === selector)
  .map((r) => r.body);

test('Large Title: der Titel blendet in seinen neuen Schnitt, Layout wird nicht animiert', () => {
  const settle = ruleBodies('layout.css', '.page-toolbar--capped.is-collapsed > .page-toolbar__title').join(';');
  assert.match(settle, /animation:\s*page-title-settle var\(--duration-xs\) var\(--ease-out\)/, 'Einklappen blendet');
  const back = ruleBodies('layout.css', '.page-toolbar--capped.was-collapsed:not(.is-collapsed) > .page-toolbar__title').join(';');
  assert.match(back, /animation:\s*page-title-settle-back var\(--duration-xs\) var\(--ease-out\)/, 'Ausklappen blendet');
  // Nur Deckkraft: ein Keyframe mit Groesse, Abstand oder Versatz animierte Layout im klebenden Kopf.
  for (const name of ['page-title-settle', 'page-title-settle-back']) {
    const body = keyframesBody(name);
    assert.ok(body, `@keyframes ${name} fehlt`);
    const props = [...body.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(props)], ['opacity'], `${name} animiert mehr als opacity`);
  }
  // Der Rueckweg haengt am Merker, nicht an `--capped` allein: sonst blendete
  // jeder Seitenaufbau seinen Titel ein, sobald die Messung die Klasse setzt.
  const titleRules = [...eachRule(css('layout.css'))].filter((r) => /page-title-settle/.test(r.body));
  assert.equal(titleRules.length, 2);
  for (const r of titleRules) assert.match(r.selector, /\.is-collapsed|\.was-collapsed/, `${r.selector}: Blende ohne Zustand`);
  const ux = publicSource('utils/ux.js');
  // Seit R20 schaltet setCollapsed (Einklappen mit FLIP) - der Merker faellt dort.
  assert.match(ux, /if \(top > 24\) setCollapsed\(true, states\);/, 'der Merker faellt beim ersten Einklappen');
  assert.match(ux, /if \(on\) toolbar\.classList\.add\(\.\.\.states, 'was-collapsed'\);/, 'der Merker faellt beim ersten Einklappen');
  assert.match(ux, /classList\.remove\('page-toolbar--stacked', 'page-toolbar--capped', 'is-collapsed', 'is-docked', 'was-collapsed',/, 'und geht mit dem Abbau');
  // Weiterhin keine font-size-Transition am Titel (R16).
  for (const file of ['layout.css', 'typography.css']) {
    for (const r of eachRule(css(file))) {
      if (!/page-toolbar__title/.test(r.selector)) continue;
      assert.doesNotMatch(r.body, /transition[^;]*font-size/, `${file}: ${r.selector} animiert font-size`);
    }
  }
  // Der angedockte Titel blendet ein und aus (Muster des Popover-Menues).
  const dock = ruleBodies('layout.css', '.page-toolbar--stacked > .page-toolbar__dock-title').join(';');
  assert.match(dock, /opacity:\s*0/);
  assert.match(dock, /transition:\s*opacity var\(--duration-xs\) var\(--ease-out\),\s*display var\(--duration-xs\) allow-discrete/);
  assert.match(css('layout.css'), /@starting-style \{\s*\.page-toolbar--stacked\.is-docked > \.page-toolbar__dock-title \{\s*opacity: 0;/);
  assert.match(ruleBodies('layout.css', '.page-toolbar--stacked.is-docked > .page-toolbar__dock-title').join(';'), /opacity:\s*1/);
});

test('Zeitraum-Wisch: das Budget blaettert seine Monats-Reiter wie der Kalender, ohne zweiten Uebergang', () => {
  const budget = pageSource('budget');
  assert.match(budget, /import \{ wirePeriodSwipe \} from '\/utils\/period-swipe\.js';/);
  const wire = budget.slice(budget.indexOf('wirePeriodSwipe(bodyEl(), {'), budget.indexOf('wirePeriodSwipe(bodyEl(), {') + 260);
  assert.match(wire, /enabled: \(\) => Boolean\(tabCaps\(\)\.month\) && !state\.loadError,/, 'nur Reiter mit Zeitachse (TAB_CAPS.month)');
  assert.match(wire, /ignore: PERIOD_SWIPE_IGNORE,/);
  assert.match(wire, /onStep: \(step\) => stepPeriod\(step, \{ swap: false \}\),/, 'derselbe Stepper wie die Pfeile; der Wisch gleitet selbst herein');
  // Was selbst waagerecht arbeitet, behaelt seinen Finger.
  const ignore = budget.match(/const PERIOD_SWIPE_IGNORE = '([^']+)';/)?.[1] ?? '';
  for (const sel of ['.u-scroll-fade', '.budget-stats__points', 'input']) {
    assert.ok(ignore.split(',').map((s) => s.trim()).includes(sel), `${sel} fehlt in PERIOD_SWIPE_IGNORE`);
  }
  assert.match(budgetPartSource('stats.ts'), /class="budget-stats__points"/, 'die Diagrammflaeche heisst noch so');
  // Senkrecht scrollt, waagerecht gehoert dem Wisch - wie #cal-body.
  assert.match(ruleBodies('budget.css', '#budget-body').join(';'), /touch-action:\s*pan-y pinch-zoom/);
  // Das Hereingleiten steht im geteilten Blatt: calendar.css laedt nur mit dem Kalender.
  assert.ok(globalSheets.includes('layout.css'));
  assert.ok([...eachRule(css('layout.css'))].some((r) => /\.period-swipe-in--next/.test(r.selector) && /animation:\s*period-swipe-in var\(--duration-md\) var\(--ease-out\)/.test(r.body)));
  assert.match(css('layout.css'), /@keyframes period-swipe-in\b/);
  assert.doesNotMatch(css('calendar.css').replace(/\/\*[\s\S]*?\*\//g, ''), /period-swipe-in/, 'keine zweite Fassung im Modul-Blatt');
});

test('Kalender: das Filter-Popover ist das geteilte - Ein- und Ausgang aus layout.css (D2)', () => {
  // Bis zum EINEN Filterblatt-Baustein (Critique 2026-10-16) trug der Kalender
  // eine Kopie (`.cal-filters-popover`, eigene Ein-/Ausgangs-Regeln). Die
  // Bewegung des geteilten `.filter-popover` haelt test:mobile-chrome.
  assert.equal(ruleBodies('calendar.css', '.cal-filters-popover').length, 0, 'keine zweite Popover-Bewegung im Modul-Blatt');
  const cal = calendarSource();
  assert.doesNotMatch(cal, /pop\.showPopover\(\)/, 'kein eigenes Popover im Kalender');
  assert.match(cal, /openFilterSheet\(\{[\s\S]{0,200}anchor: \(\) => _container\?\.querySelector\('#cal-filters'\)/, 'der Kalender verankert das geteilte Popover am Knopf');
});

test('Erststart: die Karte steht, der Schritt wechselt ueber swapContent mit fester Hoehe', () => {
  const dash = overviewBuildSource();
  const fn = dash.slice(dash.indexOf('function showOnboarding('), dash.indexOf('function maybeHintCustomize('));
  assert.doesNotMatch(fn, /overlay\.replaceChildren\(\)/, 'die Karte wird nicht mehr je Schritt neu gebaut');
  // Seit R24 (G6-Rundgang-P3-1) ueber focusStep: Hauptknopf nach Tastatur, Titel nach Tipp.
  assert.match(fn, /swapContent\(stepEl, \(\) => \{ next = fillStep\(\); \}, \{ direction: 1 \}\);\s*focusStep\(next\);/, 'Tausch, dann Fokus in den neuen Schritt');
  assert.match(fn, /function fitSteps\(\) \{[\s\S]{0,420}tallest = Math\.max\(tallest, stepEl\.offsetHeight\);[\s\S]{0,200}stepEl\.style\.minBlockSize = `\$\{tallest\}px`;/, 'die Hoehe ist die des hoechsten Schritts');
  assert.match(fn, /appContainer\.appendChild\(overlay\);[\s\S]{0,120}fitSteps\(\);/, 'gemessen wird im Baum');
  const step = ruleBodies('dashboard.css', '.onboarding-step').join(';');
  assert.match(step, /display:\s*flex/);
  assert.match(ruleBodies('dashboard.css', '.onboarding-step > .onboarding-body').join(';'), /flex:\s*1 0 auto/, 'der Text nimmt den Rest, Punkte und Knoepfe stehen');
});

test('Diagramme: Kurven und Ring der Berichte zeichnen sich einmal ein (drawChartOnce)', () => {
  const stats = budgetPartSource('stats.ts');
  assert.match(stats, /import \{ growBars, drawChartOnce \} from '\/utils\/ux\.js';/);
  // Die Kurven stehen in EINER Gruppe - an ihr haengt der Beschnitt, Raster und Achse bleiben stehen.
  // Seit R17 (Zukunft punktiert) stehen bis zu vier Linien in der Gruppe - alle zeichnen sich mit ein.
  // Seit R18 dazu die Flaeche unter den Einnahmen und der Punkt mit Wert - auch sie in der Gruppe.
  assert.match(stats, /<g class="budget-stats__lines">\s*<polygon[\s\S]{0,200}<polyline[\s\S]{0,400}<polyline[\s\S]{0,1400}<\/g>/);
  assert.match(stats, /drawChartOnce\('budget-stats-trend', \{ lines: host\.querySelector\('\.budget-stats__lines'\) \}\);/);
  assert.match(stats, /drawChartOnce\('budget-stats-donut', \{ arcs: host\.querySelectorAll\('\.budget-stats__donut circle'\) \}\);/);
  // Das Ringsegment traegt "Laenge Umfang" - daraus liest der Helfer den Startwert.
  // R19: je Segment 2 Einheiten Fuge (DONUT_GAP), der Strich bleibt ein Bogen.
  assert.match(stats, /const dasharray = `\$\{Math\.max\(frac \* C - gap, 0\.5\)\.toFixed\(2\)\} \$\{C\.toFixed\(2\)\}`;/);
  assert.match(stats, /stroke-dasharray="\$\{dasharray\}"/);
  // Der Helfer selbst: ohne fill (Endzustand = Markup), einmal je Sitzung.
  const ux = publicSource('utils/ux.js');
  const fn = ux.slice(ux.indexOf('export function drawChartOnce('), ux.indexOf('function settleAnimation('));
  assert.doesNotMatch(fn, /fill:/, 'kein fill - faellt die Animation aus, steht das Diagramm');
  assert.match(fn, /prefers-reduced-motion: reduce/);
  assert.match(fn, /durationToken\('--duration-xl', 300\), easing: easingToken\('--ease-out'/);
});

test('Schichtplan: Laden zeigt das geteilte Skelett, Blaettern haelt den Inhalt bis zur Antwort', () => {
  const schedule = pageSource('schedule');
  assert.doesNotMatch(schedule, /card card--padded schedule-stat-loading/, 'keine Textkarte "Laedt..." mehr');
  assert.match(schedule, /function scheduleLoadingHtml\([^)]*\) \{[\s\S]{0,200}renderSkeletonList\(/);
  const fn = schedule.slice(schedule.indexOf('async function activateView('), schedule.indexOf('async function activateView(') + 1500);
  assert.match(fn, /const hold = step !== null && !overview\.loading && !overview\.error;/);
  assert.match(fn, /if \(hold\) swapPeriod\(bodyEl\(\), step, renderPage\);/);
});

// --------------------------------------------------------------------------
// R18: KEINE DREHUNG AUF EINEM KNOTEN, DER TEXT TRAEGT.
//
// `.page-fab[aria-expanded="true"] { transform: rotate(45deg) }` (dashboard.css)
// sollte aus dem Plus ein X machen und drehte den ganzen Knopf. Am runden FAB
// faellt das nicht auf; dieselbe Klasse traegt am Desktop aber die Kapsel
// "+ Neu" (`.page-fab--docked`), und die kippte samt Wort um 45 Grad.
//
// Knoepfe sind die Knoten, die ein Etikett tragen KOENNEN: `.page-fab`
// (angedockt beschriftet), `.btn`, der Popover-Ausloeser. Eine Drehung gehoert
// an das Icon darin, nie an den Knopf - gleich in welcher Datei.
// --------------------------------------------------------------------------
const LABEL_BEARERS = ['page-fab', 'btn', 'popover-menu__trigger', 'toolbar-new-btn'];

/** Der letzte zusammengesetzte Selektor - der Knoten, den die Regel trifft. */
function subjectOf(selector) {
  return selector.trim().split(/\s*[>+~]\s*|\s+/).pop();
}

function rotatedLabelBearers() {
  const hits = [];
  for (const file of allSheets) {
    for (const { selector, body } of eachRule(css(file))) {
      if (!/(?:^|[;\s])(?:transform|rotate)\s*:[^;]*(?:rotate[XYZ]?\(|\d(?:deg|turn|rad))/.test(body)) continue;
      for (const part of selector.split(',')) {
        const subject = subjectOf(part);
        // Ein Pseudo-Element ist ein eigener Kasten ohne Text - das darf drehen.
        if (/::|:(?:before|after)\b/.test(subject)) continue;
        const classes = (subject.match(/\.[\w-]+/g) ?? []).map((c) => c.slice(1));
        if (classes.some((c) => LABEL_BEARERS.includes(c))) hits.push(`${file}: ${part.trim()}`);
      }
    }
  }
  return hits;
}

test('R18: keine Drehung auf einem Knopf, der Text tragen kann - es dreht das Icon', () => {
  assert.deepEqual(rotatedLabelBearers(), [],
    'eine Drehung am Knopf kippt seine Beschriftung mit (Kapsel "+ Neu" am Desktop)');

  // Reichweite: das Plus-zu-X gibt es weiterhin, am Icon.
  const dash = [...eachRule(css('dashboard.css'))];
  const turn = dash.find((r) => r.selector.split(',').some((s) => s.trim() === '.page-fab[aria-expanded="true"] > svg'));
  assert.ok(turn, 'die Regel fuer das gedrehte Icon fehlt');
  assert.match(turn.body, /transform:\s*rotate\(45deg\)/);

  // Das Grau des offenen Speed-Dials erreicht die angedockte Kapsel nicht.
  const grey = dash.filter((r) => /\.page-fab\[aria-expanded="true"\]/.test(r.selector) && /background(?:-color)?\s*:/.test(r.body));
  assert.ok(grey.length > 0, 'Reichweite: der offene Speed-Dial faerbt sich weiterhin um');
  for (const r of grey) {
    assert.match(r.selector, /:not\(\.page-fab--docked\)/, `${r.selector} wuerde die violette Kapsel ergrauen lassen`);
  }
});

// --------------------------------------------------------------------------
// R18, Bewegung: DIE QUITTUNG HAENGT AN DER BERUEHRUNG, NICHT AM ZUSTAND.
//
// `check-pop` stand als `animation` an `.item-check--checked`,
// `.task-status-btn--done`, `.subtask-item__checkbox--done` und
// `.note-md-check.is-checked`. Eine Animation an einer Zustandsklasse startet
// jedes Mal, wenn ein Knoten MIT der Klasse entsteht - also bei jedem
// Neuzeichnen. Gemessen im Einkauf: beim Anlegen, Loeschen und beim Aufklappen
// einer Gruppe zuckten alle laengst abgehakten Haken. Das Projekt kannte die
// Fehlerklasse (#467, das Zustandszeichen) und hatte sie je Stelle mit einer
// Gegenregel geflickt.
//
// Die Regel: eine Zustandsklasse traegt Aussehen, keine Animation. Die
// Quittung startet der Handler (`acknowledgeCheck` in utils/ux.js), am
// beruehrten Element, einmal.
// --------------------------------------------------------------------------

/** Klassen, die einen ZUSTAND nennen - er steht, solange die Daten ihn tragen. */
const STATE_CLASS = /\.(?:[\w-]+--(?:checked|done|selected|active|current|open|expanded|completed|pinned|archived|collapsed|on)|(?:is|was|has)-[\w-]+)(?![\w-])/;

/** `datei: selektor` -> Grund. Ein Eintrag, der nichts mehr trifft, macht den Guard rot. */
const STATE_ANIMATION_EXCEPTIONS = new Map([
  ['layout.css: .page-toolbar--capped.is-collapsed > .page-toolbar__title', 'Large Title: der Zustand folgt dem Scrollstand am selben, nie neu gezeichneten Knoten; die Blende ist sein Uebergang (Guard "Large Title")'],
  ['layout.css: .page-toolbar--capped.was-collapsed:not(.is-collapsed) > .page-toolbar__title', 'Rueckweg derselben Blende; `was-collapsed` faellt erst nach dem ersten Einklappen, ein Seitenaufbau spielt sie nicht'],
]);

function stateAnimations() {
  const hits = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      const decl = rule.body.match(/(?:^|;)\s*animation(?:-name)?\s*:\s*([^;]+)/);
      if (!decl || /^none\b/.test(decl[1].trim())) continue;
      // Endlos-Schleifen (Spinner an `.is-loading`) SIND der Zustand.
      if (/(?<![\w-])infinite(?![\w-])/.test(decl[1])) continue;
      for (const part of selectorList(rule.selector)) {
        if (STATE_CLASS.test(part)) hits.push(`${file}: ${part.replace(/\s+/g, ' ')}`);
      }
    }
  }
  return hits;
}

test('R18: keine Animation an einer Zustandsklasse - ein Neuzeichnen spielte sie an unberuehrten Zeilen', () => {
  // Reichweite des Musters, an Text geprueft.
  for (const sel of ['.item-check--checked', '.task-status-btn--done', '.note-md-check.is-checked .note-md-box', '.a.was-collapsed:not(.is-collapsed) > .b']) {
    assert.match(sel, STATE_CLASS, `${sel} muss als Zustand gelten`);
  }
  for (const sel of ['.modal-panel--closing', '.toast--out', '.btn--shaking', '.detail-pane--enter', '.history-list']) {
    assert.doesNotMatch(sel, STATE_CLASS, `${sel} ist ein kurzlebiger Moment, kein Zustand`);
  }
  const hits = stateAnimations();
  const offenders = hits.filter((hit) => !STATE_ANIMATION_EXCEPTIONS.has(hit));
  assert.deepEqual(offenders, [], `Animation an einer Zustandsklasse - im Handler ausloesen (acknowledgeCheck) oder benannt ausnehmen:\n  ${offenders.join('\n  ')}`);
  const dead = [...STATE_ANIMATION_EXCEPTIONS.keys()].filter((key) => !hits.includes(key));
  assert.deepEqual(dead, [], `Ausnahme trifft nichts mehr - streichen:\n  ${dead.join('\n  ')}`);
  // Die alte Kurve (fuenf Stuetzpunkte, vier Richtungswechsel in 200ms) ist weg.
  assert.ok(!keyframeNames().has('check-pop'), '@keyframes check-pop ist in acknowledgeCheck aufgegangen');
});

/** Skalierungen der Stuetzpunkte: `scale(1.16)` -> 1.16. */
const scalesOf = (keyframes) => keyframes.map((k) => Number(String(k.transform).match(/^scale\(([\d.]+)\)$/)?.[1]));

test('acknowledgeCheck: eine Quittung am beruehrten Element, ein Ueberschwinger, auch beim Zuruecknehmen', async () => {
  const restore = motionEnv();
  try {
    const { acknowledgeCheck } = await import('../public/utils/ux.js');
    const el = motionEl('haken');
    const started = Date.now();
    await acknowledgeCheck(el, { checked: true }); // `finished` loest in motionEl NIE auf
    assert.ok(Date.now() - started < 1000, 'der Timer loest auf, nicht das Ereignis - der Aufrufer wartet darauf vor dem Neuzeichnen');
    assert.equal(el.calls.length, 1, 'genau eine Animation');
    const up = scalesOf(el.calls[0].keyframes);
    assert.equal(up.length, 3, 'Ruhe - Ausschlag - Ruhe: ein Richtungswechsel, nicht vier');
    assert.equal(up[0], 1);
    assert.equal(up[2], 1);
    assert.ok(up[1] > 1 && up[1] <= 1.2, `Abhaken schwingt einmal ueber (${up[1]})`);
    assert.equal(el.calls[0].timing.duration, 200, '--duration-md');
    assert.equal(el.calls[0].timing.fill, undefined, 'kein fill: am Ende gilt das Stylesheet');
    assert.deepEqual(el.style, {}, 'kein Inline-Stil, keine Klasse');

    const back = motionEl('zurueck');
    await acknowledgeCheck(back, { checked: false });
    const down = scalesOf(back.calls[0].keyframes);
    assert.ok(down[1] < 1 && down[1] >= 0.85, `Zuruecknehmen gibt einmal nach (${down[1]})`);
    assert.equal(back.calls[0].timing.duration, 150, '--duration-sm: der Rueckweg ist kuerzer');

    // Ein zweiter Tipp auf denselben Haken bricht die laufende Quittung ab.
    const twice = motionEl('doppelt');
    acknowledgeCheck(twice, { checked: true });
    await acknowledgeCheck(twice, { checked: false });
    assert.equal(twice.cancelled, 1);
    assert.equal(twice.calls.length, 2);

    await acknowledgeCheck(null); // nichts zu tun
  } finally { restore(); }
});

test('acknowledgeCheck: reduzierte Bewegung und verdeckter Tab bewegen nichts und halten niemanden auf', async () => {
  for (const env of [{ reduced: true }, { visibility: 'hidden' }]) {
    const restore = motionEnv(env);
    try {
      const { acknowledgeCheck } = await import('../public/utils/ux.js');
      const el = motionEl('haken');
      await acknowledgeCheck(el, { checked: true });
      assert.equal(el.calls.length, 0, JSON.stringify(env));
    } finally { restore(); }
  }
});

test('R18: jeder Abhak-Handler quittiert selbst - die Zeilen-Auffrischung nicht', () => {
  const shopping = pageSource('shopping');
  const toggle = shopping.slice(shopping.indexOf('async function toggleShoppingItem('), shopping.indexOf('async function toggleShoppingItem(') + 2600);
  assert.match(toggle, /updateItemRow\(container, item\);[\s\S]{0,400}acknowledgeCheck\(checkOf\(container, id\), \{ checked: newVal === 1 \}\);/, 'Einkauf: Quittung im Tipp');
  // updateItemRow laeuft auch fuer fremde Aenderungen (Live-Auffrischung) und
  // beim Zuruecksetzen nach einem Fehler: dort hat niemand etwas beruehrt.
  const refresh = shopping.slice(shopping.indexOf('function updateItemRow('), shopping.indexOf('function refreshItemName('));
  assert.doesNotMatch(stripComments(refresh), /acknowledgeCheck/);

  const tasks = pageSource('tasks');
  assert.match(tasks, /const settled = acknowledgeCheck\(target, \{ checked: nextStatus === 'done' \}\);/, 'Aufgabe: Quittung laeuft neben dem Roundtrip');
  // Seit R24 laeuft die Anfrage neben der Quittung (`pending`), das Neuzeichnen wartet auf beide.
  assert.match(tasks, /const pending = toggleTaskStatus\(id, status\);[\s\S]{0,200}await pending;\s*await settled;/, 'und das Neuzeichnen wartet auf sie');
  assert.match(tasks, /const settled = acknowledgeCheck\(target, \{ checked: subtaskDone \}\);[\s\S]{0,200}await toggleSubtaskStatus\(id, target\.dataset\.status\);\s*await settled;/, 'Teilaufgabe ebenso');
  assert.match(pageSource('housekeeping'), /const settled = acknowledgeCheck\(button, \{ checked: true \}\);/);
  assert.match(pageSource('notes'), /paintCheck\(noteId, line, checked\);\s*acknowledgeCheck\(box, \{ checked \}\);/, 'Notiz-Checkliste: am angetippten Kasten, nicht an jeder Ansicht');
  assert.match(publicSource('components/task-detail.js'), /paint\(checked\);\s*acknowledgeCheck\(box, \{ checked \}\);/, 'Checkliste in der Aufgabenbeschreibung');
  // Der alte Warter hing an `animationend` - das feuert die Web Animations API nicht.
  assert.doesNotMatch(publicSource('utils/ux.js'), /export function animationSettled/);
});

// --------------------------------------------------------------------------
// R18, Bewegung: "NEUE AUFGABE" SCHLIESST SOFORT. Der Dialog zeigte nach dem
// Speichern 700ms einen Haken im Knopf und schloss dann (gemessen: Ausgang
// beginnt 739-750ms nach dem Klick, Zeile sichtbar nach 887-901ms; Notizen
// schliessen in 25ms). Die Quittung einer angelegten Aufgabe ist die Zeile,
// die aufzieht - nicht ein Knopf, hinter dem sie wartet.
// --------------------------------------------------------------------------
test('R18: der Aufgaben-Dialog schliesst mit dem Speichern - die aufziehende Zeile ist die Quittung', () => {
  const tasks = stripComments(pageSource('tasks'));
  const save = tasks.slice(tasks.indexOf("const res = await api.post('/tasks', body);"), tasks.indexOf('async function handleRenameSubtask('));
  assert.ok(save.length > 500, 'Vorbedingung: der Speicherpfad ist gefunden');
  assert.doesNotMatch(save, /btnSuccess\(/, 'kein Haken im Knopf eines Dialogs, der schliesst');
  assert.doesNotMatch(save, /setTimeout\(\(\) => closeModal/, 'kein verzoegertes Schliessen');
  // Das Neuzeichnen steht in einem eigenen try: sein Fehler gehoert auf die
  // Seite, nicht an den geschlossenen Dialog (Review zu #1794, Test weiter unten).
  assert.match(save, /closeModal\(\{ force: true, context: dialog \}\);\s*try \{\s*await refreshTags\(\);\s*await onChanged\(\);/, 'schliessen, dann neu zeichnen');
  // Die Reihenfolge der Enthuellung bleibt: erst der Dialog weg, dann die
  // History wieder bei der Seite, dann die Zeile (sonst traegt `back()` die
  // alte Adresse wieder herein).
  assert.match(save, /whenModalClosed\(\)\s*\.then\(\(\) => whenHistorySettled\(\)\)\s*\.then\(\(\) => \{\s*revealCreatedTask\(container, savedTaskId\);\s*refocusAfterRender\(\);\s*\}\);/);
  // Der Dialog ist jetzt vor dem Neuzeichnen zu - der Fokus-Rueckweg muss nachgezogen werden.
  assert.match(save, /await onChanged\(\);\s*refocusAfterRender\(\);/);
  // Der Fehlerpfad der Dokument-Verknuepfung haelt das Formular weiter offen.
  assert.match(save, /resetSubmit\(t\('tasks\.documentsLinkFailed'\)\);\s*btnError\(submitBtn\);/);
  // btnSuccess bleibt als Baustein fuer Formulare, die OFFEN bleiben.
  // Since phase 4, B3 it lives in form-feedback.ts; modal.js re-exports it.
  assert.match(publicSource('components/form-feedback.ts'), /export function btnSuccess\(/);
  assert.match(publicSource('components/modal.js'), /^export \{[^}]*\bbtnSuccess,[^}]*\} from '\/components\/form-feedback\.ts';/m);
});

// --------------------------------------------------------------------------
// R18, Bewegung: DRILL-DOWN HAT EINE RICHTUNG. Einstellungen mobil, Uebersicht
// <-> Blatt: 0 Animationen in drei Messungen (der Soft-Update-Zweig des
// Routers ruft `startViewTransition` nie). Gesundheit, Bereich hin und
// zurueck: nur die richtungslose Blende.
//
// BENANNTE AUSNAHME zur Regel "der Seiteninhalt blendet nur - kein Versatz"
// (Guard weiter oben): die gilt dem TAB-WECHSEL - Geschwister ohne Raumbezug,
// das Chrome steht. Ein Drill-down ist eine Ebene tiefer im SELBEN Modul; dort
// sagt die Richtung, wohin Zurueck fuehrt. Er laeuft nicht ueber
// `.page-transition--*`, sondern ueber `swapContent(host, ..., { direction })`:
// 8px, RTL-fest, unter reduzierter Bewegung nur die Blende (alles oben am
// Helfer getestet). Hinein +1, zurueck -1 - und nur dort, wo die Ebenen
// einander ERSETZEN: neben der Seitenleiste bzw. in der Split-Ansicht bleibt
// es bei der Blende.
// --------------------------------------------------------------------------
const DRILL_DOWN_HOSTS = [
  ['settings/shell.js', /const drill = existingShell && !isSplit\(shell\) && wasLeaf !== Boolean\(activeLeaf\)\s*\? \(activeLeaf \? 1 : -1\)\s*: 0;/, 'Einstellungen: Uebersicht <-> Blatt, nur ohne Seitenleiste'],
  // R19: mit ALTEM Bild (swapRegion) - hinein schiebt sich das Blatt darueber,
  // zurueck schiebt es sich hinaus; der synchrone Teil laeuft im Wechsel.
  // R21: der Wechsel wartet hoechstens FIRST_RENDER_WAIT_MS auf das Blatt
  // (D1) - gestartet wird er weiter vor dem Laden.
  ['settings/shell.js', /await swapRegion\(content, \(\) => \{\s*markLeaf\(\);\s*if \(toolbar\) renderToolbar\(toolbar, content, \{ activeLeaf, domain: leafDomain \}\);\s*loading = renderLeafContent\(content, activeLeaf, leafDomain, user, query\);\s*return loading;\s*\}, \{ direction: drill, fade: toolbar \}\);\s*await loading;/, 'Einstellungen: das Blatt gleitet mit seinem Geruest herein - vor dem Laden gestartet, nicht danach'],
  ['settings/shell.js', /if \(drill\) \{\s*await swapRegion\(content, \(\) => \{\s*markLeaf\(\);\s*paintOverview\(\);\s*\}, \{ direction: drill, fade: toolbar \}\);/, 'Einstellungen: zurueck zur Uebersicht'],
  ['pages/health/areas-nav.ts', /const drill = !narrow \? 0 : id === HEALTH_OVERVIEW_ID \? -1 : previous === HEALTH_OVERVIEW_ID \? 1 : 0;\s*if \(previous && previous !== id\) markAreaEntering\(route, drill\);/, 'Gesundheit: Uebersicht <-> Bereich, nur schmal'],
  ['pages/health/areas-nav.ts', /if \(panel\) swapContent\(panel, null, \{ direction \}\);/, 'Gesundheit: ueber den geteilten Helfer'],
];

test('R18: Drill-down gleitet mit Richtung - hinein +1, zurueck -1, ueber swapContent', () => {
  const missing = DRILL_DOWN_HOSTS.filter(([file, pattern]) => !pattern.test(publicSource(file))).map(([file, , what]) => `${file}: ${what}`);
  assert.deepEqual(missing, [], `Drill-down ohne Richtung:\n  ${missing.join('\n  ')}`);
  // Die Ausnahme oeffnet die Tab-Regel nicht: keine `.page-transition--*`-Regel
  // versetzt, und kein Drill-down haengt eine solche Klasse an.
  for (const [file] of DRILL_DOWN_HOSTS) assert.doesNotMatch(publicSource(file), /page-transition--/, `${file} greift in die Seitenblende`);
  // Kein Doppel: das Blatt, das hereingleitet, traegt nicht zusaetzlich die Blattwechsel-Blende.
  assert.match(publicSource('settings/shell.js'), /const swapping = Boolean\(content\.querySelector\(':scope > \.settings-leaf'\)\);/);
});

// --------------------------------------------------------------------------
// R18, Bewegung: ZEILEN UND KARTEN QUITTIEREN DEN TIPP, UND HOVER KLEBT NICHT.
//
// Gemessen: keine `:active`-Regel an Listenzeilen, Aufgabenkarten, Heute-
// Karten, Einstellungszeilen; rund 250 `:hover`-Regeln, davon 5 unter
// `@media (hover: hover)`. Auf einem Touch-Geraet bleibt `:hover` nach dem
// Tipp am Element haengen, bis woanders getippt wird - die Zeile sah nach dem
// Loslassen weiter "beruehrt" aus und hatte waehrenddessen nichts gezeigt.
//
// Die Regel fuer die GETEILTEN Bausteine (nicht fuer alle 250 Stellen):
//   - ihre Hover-Flaeche steht unter `@media (hover: hover)`;
//   - sie tragen ein `:active` - ueber den einen Press-Baustein in
//     list-row.css oder (Karten mit eigenem Druckbild) ueber eine eigene Regel.
// Fuer den Rest gilt ein Ratchet: die Zahl der ungeschuetzten `:hover`-Regeln
// darf nicht steigen.
// --------------------------------------------------------------------------
const SHARED_PRESSABLE = [
  // [Selektor des Bausteins, Selektor im Press-Baustein | 'own' fuer eine eigene :active-Regel]
  ['.list-row', 'a.list-row'],
  ['.task-card', '.task-card'],
  ['.tasks-page .task-card', '.task-card'],
  ['.shopping-page .shopping-item', '.shopping-item:not(.shopping-item--static)'],
  ['.today-cockpit-card[data-route]', '.today-cockpit-card[data-route]'],
  ['.today-cockpit-card--group', '.today-cockpit-card--group'],
  ['.today-cockpit__more--link', '.today-cockpit__more--link'],
  ['.quick-link-tile', '.quick-link-tile'],
  ['.widget__link', '.widget__link'],
  ['.settings-shell__navigation-link', '.settings-shell__navigation-link'],
  ['.settings-overview__row', '.settings-overview__row'],
  ['.metric-card--tile', 'own'],
  ['.card--interactive', 'own'],
  ['.more-item', 'own'],
];
/** Hoechststand der `:hover`-Regeln ausserhalb von `@media (hover: hover)`. Nur senken. */
const UNGUARDED_HOVER_MAX = 196;

function hoverRules() {
  const out = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      if (!/:hover/.test(rule.selector)) continue;
      out.push({ file, selectors: selectorList(rule.selector), guarded: rule.at.some((a) => /\(hover:\s*hover\)/.test(a)) });
    }
  }
  return out;
}

function pressRule() {
  return [...eachRule(css('list-row.css'))].find((r) => /^:is\(/.test(r.selector.trim()) && /:active/.test(r.selector) && /--duration-2xs/.test(r.body));
}

test('R18: geteilte Zeilen und Karten tragen Hover nur unter (hover: hover) und quittieren den Druck', () => {
  const hovers = hoverRules();
  const press = pressRule();
  assert.ok(press, 'der Press-Baustein in list-row.css fehlt');
  const pressSelectors = selectorList(press.selector.trim().replace(/^:is\(/, '').replace(/\):active[\s\S]*$/, ''));
  const failures = [];
  for (const [base, via] of SHARED_PRESSABLE) {
    const own = hovers.filter((h) => h.selectors.includes(`${base}:hover`));
    if (!own.length) failures.push(`${base}: keine Hover-Regel mehr - Eintrag streichen`);
    for (const h of own) if (!h.guarded) failures.push(`${h.file}: ${base}:hover steht ausserhalb von @media (hover: hover)`);
    if (via === 'own') {
      const leaf = base.split(/\s+/).pop();
      const has = allSheets.some((file) => [...eachRule(css(file))].some((r) => selectorList(r.selector).some((s) => s.replace(/\s+/g, ' ') === `${leaf}:active`)));
      if (!has) failures.push(`${base}: keine eigene :active-Regel`);
    } else if (!pressSelectors.includes(via)) {
      failures.push(`${base}: ${via} fehlt im Press-Baustein`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('R18: der Press-Baustein - vorhandene Zustandsflaeche, hinein 80ms, nie unter dem Wisch und nie fuer ein inneres Ziel', () => {
  const press = pressRule();
  assert.match(press.body, /background-color:\s*var\(--color-surface-hover\)/, 'die vorhandene neutrale Zustandsstufe - ihre Kontraste sind gehalten, keine neue Zahl');
  assert.match(press.body, /transition-duration:\s*var\(--duration-2xs\)/, 'hinein schnell; heraus gilt die Dauer der Ruhe-Regel');
  assert.match(press.selector, /:not\(\.swipe-row--swiping \*\)/, 'eine gezogene Wischzeile sieht nicht gedrueckt aus');
  assert.match(press.selector, /:not\(:has\(:is\([^)]*button[^)]*\):not\(\.u-row-title\):active\)\)/, 'ein Knopf IN der Zeile drueckt die Zeile nicht mit - ausser ihr Titel');
  // Zurueckgenommene Zeilen behalten ihre Flaeche (#1230) - der Baustein schluege sie sonst mit (0,4,1).
  for (const word of ['done', 'checked', 'archived', 'paused', 'inactive', 'completed']) {
    assert.ok(press.selector.includes(`[class*="--${word}"]`), `--${word} ist nicht vom Druckbild ausgenommen`);
  }
  // Heraus langsamer: die Bausteine tragen in Ruhe eine laengere Dauer.
  const out = ruleBodies('list-row.css', '.list-row').join(';');
  assert.match(out, /transition:\s*background-color var\(--transition-fast\)/);
  const tokens = css('tokens.css');
  const ms = (name) => Number(tokens.match(new RegExp(`${name}:\\s*(\\d+)ms`))?.[1]);
  assert.ok(ms('--duration-2xs') < ms('--duration-sm'), 'Druck schneller als Loslassen');
  // Keine Bewegung: reduzierte Bewegung braucht keinen eigenen Zweig.
  assert.doesNotMatch(press.body, /transform|scale|translate/);
});

// DW-P3-11: der Speed-Dial schloss so langsam, wie er aufging (250 ms beide
// Wege, gemessen) - DESIGN.md Motion: "Austritt ist kuerzer". Die Regel des
// geschlossenen Zustands fuehrt das Schliessen, die des offenen das Oeffnen.
test('DW-P3-11: der Speed-Dial der Uebersicht schliesst schneller, als er aufgeht', () => {
  const rules = [...eachRule(css('dashboard.css'))].filter((r) => !r.at.length);
  const body = (sel) => rules.filter((r) => selectorList(r.selector).includes(sel)).map((r) => r.body).join(';');
  const tokens = css('tokens.css');
  const ms = (decl) => {
    const name = /var\((--(?:duration|transition)-[\w-]+)\)/.exec(decl ?? '')?.[1];
    assert.ok(name, `keine Token-Dauer in "${decl}"`);
    const value = /** @type {string} */ (tokens.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1].trim());
    if (/^\d+ms$/.test(value)) return Number.parseInt(value, 10);
    const inner = /var\((--duration-[\w-]+)\)/.exec(value)?.[1];
    return Number.parseInt(/** @type {string} */ (tokens.match(new RegExp(`${inner}:\\s*(\\d+)ms`))?.[1]), 10);
  };
  const exit = /transition:\s*([^;]+)/.exec(body('.fab-actions'))?.[1];
  const enter = /transition:\s*([^;]+)/.exec(body('.fab-actions--visible'))?.[1];
  assert.ok(exit && enter, 'beide Zustaende tragen ihre Transition');
  assert.ok(ms(exit) <= 150, `der Austritt dauert ${ms(exit)}ms (Ziel <= 150)`);
  assert.ok(ms(exit) < ms(enter), `Austritt ${ms(exit)}ms ist nicht kuerzer als Eintritt ${ms(enter)}ms`);
  assert.match(exit, /var\(--ease-out\)/, 'ohne Ueberschwinger');
});

// DW-P3-10: sechs Balken der Uebersicht trugen eine Transition, die nie lief -
// der Endwert steht im Markup, die Flaeche wird neu gezeichnet (ux.js,
// growBars: "eine gebaute Bewegung, die nie zu sehen ist"). Ein Balken der
// Uebersicht bewegt sich nur, wenn dashboard.js ihn ueber growBars waechst.
test('DW-P3-10: kein Balken der Uebersicht traegt eine Transition, die nie laeuft', () => {
  const page = overviewBuildSource();
  const grows = /growBars\(/.test(page);
  const bars = ['.shopping-widget-list__bar', '.budget-widget__share-saved', '.budget-widget__goal-fill', '.rewards-goal__fill', '.health-widget__bar-fill', '.cycle-widget__ring-arc', '.nutrition-widget__fill'];
  const stray = [];
  let seen = 0;
  for (const rule of eachRule(css('dashboard.css'))) {
    const hit = selectorList(rule.selector).some((sel) => bars.some((bar) => sel.trim().endsWith(bar)));
    if (!hit) continue;
    seen += 1;
    if (/(?:^|;)\s*transition(?:-property)?\s*:/.test(rule.body) && !/transition\s*:\s*none/.test(rule.body)) stray.push(rule.selector.trim());
  }
  assert.ok(seen >= 6, `Reichweite: nur ${seen} Balken-Regeln gesehen`);
  if (!grows) assert.deepEqual(stray, [], `tote Transition an einem Balken ohne growBars:\n${stray.join('\n')}`);
});

test('R18: die Zahl der ungeschuetzten :hover-Regeln steigt nicht (Ratchet)', () => {
  const open = hoverRules().filter((h) => !h.guarded);
  assert.ok(open.length <= UNGUARDED_HOVER_MAX,
    `${open.length} :hover-Regeln ausserhalb von @media (hover: hover), erlaubt sind ${UNGUARDED_HOVER_MAX}. Neue Hover-Flaechen gehoeren unter (hover: hover) - auf Touch klebt :hover nach dem Tipp.`);
  // Wer aufraeumt, senkt die Zahl mit: ein zu hoher Deckel liesse neue Stellen durch.
  assert.ok(open.length >= UNGUARDED_HOVER_MAX - 3, `nur noch ${open.length} ungeschuetzt - UNGUARDED_HOVER_MAX auf ${open.length} senken`);
});

// --------------------------------------------------------------------------
// R18, Bewegung: DAS CHROME STEHT BEIM SEITENWECHSEL (mobil gemessen).
//
//  a) Die Kapsel verlor fuer die Dauer der Blende ihr Glas: der Name
//     `nav-bottom` sass am ELTERNKNOTEN `.nav-bottom`, der damit Backdrop Root
//     war - der `backdrop-filter` der Kapsel darin sah nur noch Transparenz,
//     Zeilentext lief scharf durch sie hindurch (Zwischenbild bei 67ms).
//     Jetzt traegt das GLAS-ELEMENT selbst den Namen: der Browser uebernimmt
//     dessen `backdrop-filter` an die Gruppe des Uebergangs, und die blurrt
//     das Wurzelbild darunter. Die Pille daneben bekommt ihren eigenen Namen,
//     sonst laege sie im Wurzelbild UNTER dem Glas.
//  b) Der FAB poppte bei JEDEM Tab-Wechsel neu herein (`fab-in`, 4 von 4): er
//     ist ein neuer Knoten je Seite. Jetzt steht er wie der Kopf (eigener Name
//     nur fuer die Dauer), und `fab-in` spielt nur, wenn die Vorseite keinen
//     hatte - also auch beim Kaltstart.
//  c) Die Tab-Leiste sprang, wenn die Zielseite ihren FAB erst nach den Daten
//     anlegt: die FAB-Reserve der Kapsel fiel dazwischen weg. Sie haelt jetzt
//     bis zum Ende des Aufbaus.
//  d) Das gestaffelte Einblenden der Zeilen lief UNTER der Blende mit - zwei
//     Einblendungen fuer einen Wechsel. Waehrend `html.page-swapping` staffelt
//     nichts; die Blende traegt die Zeilen.
// --------------------------------------------------------------------------
const namedRules = () => {
  const out = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      const name = declValue(rule.body, 'view-transition-name');
      if (!name || name === 'none') continue;
      for (const sel of selectorList(rule.selector)) out.push({ file, selector: sel.replace(/\s+/g, ' '), name });
    }
  }
  return out;
};

test('R18: die Kapsel behaelt ihr Glas - der Name sitzt am Glas-Element, nicht an seinem Elternknoten', () => {
  const named = namedRules();
  const byName = (name) => named.filter((r) => r.name === name).map((r) => r.selector);
  assert.deepEqual(byName('nav-bottom'), ['html.page-swapping .nav-bottom__items'], 'genau EIN Traeger je Name - ein doppelter verwirft die ganze Transition');
  assert.deepEqual(byName('nav-bottom-indicator'), ['html.page-swapping .nav-bottom__indicator']);
  assert.deepEqual(byName('page-fab'), ['html.page-swapping .fab-layer .page-fab'], 'nur der schwebende FAB der Ebene: dort steht hoechstens einer');
  // Das benannte Element IST das Glas (sonst haette die Gruppe nichts zu uebernehmen).
  const glass = [...glassAncestors().keys()];
  assert.ok(glass.some((k) => k.endsWith(': .nav-bottom__items')), 'die Kapsel traegt den backdrop-filter selbst');
  // Jeder Name nur waehrend des Wechsels.
  for (const r of named.filter((n) => /^(?:nav-|page-fab)/.test(n.name))) assert.match(r.selector, TRANSIENT_GATE, `${r.selector} traegt ${r.name} dauerhaft`);

  // Die Gruppen stehen (kein Gleiten), das alte Bild entfaellt, das neue lebt ohne Blende.
  const layout = [...eachRule(css('layout.css'))];
  const rule = (needle) => layout.filter((r) => selectorList(r.selector).some((s) => s.replace(/\s+/g, ' ') === needle));
  for (const name of ['nav-bottom', 'nav-bottom-indicator', 'page-fab']) {
    assert.ok(rule(`::view-transition-group(${name})`).some((r) => /animation:\s*none/.test(r.body)), `Gruppe ${name} gleitet`);
    assert.ok(rule(`::view-transition-old(${name}):not(:only-child)`).some((r) => /display:\s*none/.test(r.body)), `altes Bild von ${name} bleibt als Geist stehen`);
    assert.ok(rule(`::view-transition-new(${name}):not(:only-child)`).some((r) => /animation:\s*none/.test(r.body)), `neues Bild von ${name} blendet`);
  }
  // Der backdrop-filter der Gruppe folgt ihrem Kasten: ohne Radius blurrte ein
  // Rechteck ueber die Rundung der Kapsel hinaus (im Zwischenbild gesehen).
  for (const name of ['nav-bottom', 'page-fab']) {
    assert.ok(rule(`::view-transition-group(${name})`).some((r) => /border-radius:\s*var\(--radius-full\)/.test(r.body)), `Gruppe ${name} ohne Rundung`);
  }
  assert.match(ruleBodies('layout.css', '.nav-bottom__items').join(';'), /border-radius:\s*var\(--radius-full\)/, 'die Kapsel selbst ist voll gerundet - sonst passt die Gruppe nicht');
});

test('R18: der FAB steht ueber den Wechsel, poppt nur ohne Vorgaenger, und seine Reserve haelt bis zum Ende des Aufbaus', () => {
  const router = stripComments(publicSource('router.js'));
  const swap = router.slice(router.indexOf('const swap = () => {'), router.indexOf('await swapPage(swap,'));
  assert.ok(swap.length > 300, 'Vorbedingung: der Tausch-Callback ist gefunden');
  // VOR dem Tausch gefragt - danach gibt es den alten FAB nicht mehr: der
  // schwebende faellt mit clearPageFab(), der im Kopf angedockte (Desktop)
  // schon mit `content.replaceChildren()`. (Im Browser gesehen: an der zweiten
  // Stelle gefragt, poppte die Kapsel "+ Neu" am Desktop weiter bei jedem Wechsel.)
  const held = swap.indexOf('holdFabAcrossSwap(');
  assert.ok(held >= 0 && held < swap.indexOf('content.replaceChildren(pageWrapper)') && held < swap.indexOf('clearPageFab();'), 'der Vorgaenger wird vor dem Inhaltstausch festgehalten');
  const hold = router.slice(router.indexOf('function holdFabAcrossSwap('), router.indexOf('function holdFabAcrossSwap(') + 700);
  assert.match(hold, /classList\.toggle\('fab-steady', /, 'fab-in nur ohne Vorgaenger');
  // Seit der Re-Kritik 2026-10-17 steht die FAB-Reserve der Kapsel immer
  // (layout.css) - es gibt nichts mehr ueber den Aufbau zu halten.
  assert.doesNotMatch(router, /fab-holding|releaseFabHold/, 'kein Halten der Reserve mehr');

  assert.match(ruleBodies('layout.css', 'html.fab-steady .page-fab').join(';'), /animation:\s*none/);
  const reserve = [...eachRule(css('layout.css'))].find((r) => /padding-inline-end:\s*calc\(var\(--fab-size\)/.test(r.body) && /\.nav-bottom__items/.test(r.selector));
  assert.ok(reserve, 'die FAB-Reserve der Kapsel fehlt');
  assert.equal(reserve.selector.trim(), '.nav-bottom__items', 'die Reserve haengt an keiner Bedingung - sie steht auch im Aufbau');
  // Kaltstart: die Einfahrt gibt es weiter.
  assert.match(ruleBodies('layout.css', '.page-fab').join(';'), /animation:\s*fab-in var\(--duration-xl\) var\(--ease-out\) backwards/);
});

test('R18: stagger startet nicht unter der Seitenblende - und holt es danach nicht nach', async () => {
  const restore = motionEnv();
  const classes = new Set(['page-swapping']);
  globalThis.document.documentElement.classList = { contains: (c) => classes.has(c) };
  try {
    const { stagger } = await import('../public/utils/ux.js');
    const host = motionEl('host');
    const rows = [motionEl('a'), motionEl('b')];
    stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (rows)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host })));
    assert.equal(rows[0].calls.length, 0, 'unter der Blende setzt nichts die Zeilen auf 0');
    // Die Blende WAR das Einblenden dieses Aufbaus: ein spaeteres Neuzeichnen staffelt nicht nach.
    classes.delete('page-swapping');
    const again = [motionEl('a'), motionEl('b')];
    stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (again)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host })));
    assert.equal(again[0].calls.length, 0, 'der Merker ist verbraucht');
    // Ohne Seitenwechsel (Kaltstart, Reiter im Modul) staffelt es wie bisher.
    const fresh = [motionEl('x')];
    stagger(/** @type {Parameters<typeof stagger>[0]} */ (/** @type {unknown} */ (fresh)), /** @type {Parameters<typeof stagger>[1]} */ (/** @type {unknown} */ ({ host: motionEl('anderer') })));
    assert.ok(staggered(fresh[0]));
  } finally { restore(); }
  await new Promise((r) => setTimeout(r, 500));
});

// --------------------------------------------------------------------------
// R18, Bewegung: DIE BLATT-GESTE WIRD ZU ENDE GEFUEHRT.
//
// Nach einem Flick loeste sich das Blatt AM ORT auf: der Tipp-Ausgang
// (`sheet-out`: 24px + Deckkraft) lief dort los, wo der Finger es liess - rund
// 150px unter der Ruhelage. Das Tempo des Fingers entschied nur Ja/Nein und
// ging dann verloren, die Abdunklung blieb waehrend des Zugs voll.
//
// Die Guards (1) und (4) oben gelten den KEYFRAMES des Tipp- und Esc-Ausgangs
// (kurzer Hub, entschieden am 05.10.) - die bleiben. Der GESTEN-Ausgang ist ein
// eigener Fall: per Web Animations API auf `translate` (setzt sich mit dem
// `transform` der Keyframes zusammen), von der Lage des Fingers aus dem Bild.
// --------------------------------------------------------------------------
function gestureSheet({ height = 500, top = 300, animate = true } = {}) {
  const handlers = {};
  const attrs = {};
  const calls = [];
  let translate = '';
  let clock = 1000;
  const panel = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ top, height }),
    setAttribute: (k, v) => { attrs[k] = v; },
    removeAttribute: (k) => { delete attrs[k]; },
    getAttribute: (k) => attrs[k] ?? null,
    style: { get translate() { return translate; }, set translate(v) { translate = v; } },
  };
  if (animate) {
    panel.animate = (keyframes, timing) => {
      const anim = { keyframes, timing, cancelled: false, finished: new Promise(() => {}), cancel() { anim.cancelled = true; } };
      calls.push(anim);
      return anim;
    };
  }
  const at = (y, dt = 16) => { clock += dt; return { timeStamp: clock, touches: [{ clientY: y }], changedTouches: [{ clientY: y }] }; };
  return {
    panel, attrs, calls,
    get translate() { return translate; },
    start: (y) => handlers.touchstart(at(y, 0)),
    move: (y, dt) => handlers.touchmove(at(y, dt)),
    end: (y, dt) => handlers.touchend(at(y, dt)),
  };
}

function dimEl() {
  const props = new Map();
  const calls = [];
  return {
    props, calls,
    style: { setProperty: (k, v) => props.set(k, String(v)), removeProperty: (k) => props.delete(k) },
    animate: (keyframes, timing) => { calls.push({ keyframes, timing }); return { finished: new Promise(() => {}), cancel() {} }; },
  };
}

test('Blatt-Geste: nach dem Flick faehrt das Blatt von der Lage des Fingers aus dem Bild - Dauer aus Reststrecke und Tempo', async () => {
  const restore = motionEnv();
  globalThis.requestAnimationFrame = (fn) => fn();
  try {
    const { wireSheetDrag, travelDuration } = await import('../public/utils/sheet-drag.js');
    let dismissed = 0;
    const sheet = gestureSheet({ height: 500 });
    wireSheetDrag(sheet.panel, { onDismiss: () => { dismissed += 1; } });
    // 60px in 32ms, dann los: 1,875px/ms. Versatz 50px (60 minus Schwelle).
    sheet.start(600);
    sheet.move(630, 16);
    sheet.move(660, 16);
    sheet.end(660, 1);
    assert.equal(dismissed, 1);
    assert.equal(sheet.calls.length, 1, 'genau ein Flug');
    const fly = sheet.calls[0];
    assert.deepEqual(fly.keyframes, [{ translate: '0px 50px', opacity: 1 }, { translate: '0px 500px', opacity: 1 }], 'von der Lage des Fingers ueber die eigene Hoehe hinaus - ohne Aufloesen');
    assert.equal(fly.timing.fill, 'forwards', 'bleibt draussen, bis das Blatt abgebaut bzw. zurueckgesetzt ist');
    // (500 - 50) / ~1,82 px/ms waeren rund 247ms -> geklemmt auf die Dauer des Ausgangs.
    assert.equal(fly.timing.duration, 200, 'hoechstens --duration-md: der Ausgang bleibt kuerzer als die Einfahrt (300ms)');
    // Die Klemme selbst.
    assert.equal(travelDuration(450, 3, { min: 120, max: 200 }), 150, 'Weg / Tempo');
    assert.equal(travelDuration(450, 30, { min: 120, max: 200 }), 120, 'nie kuerzer als --duration-xs');
    assert.equal(travelDuration(450, 0, { min: 120, max: 200 }), 200, 'ohne Tempo (langsam ueber die Schwelle gezogen) die volle Dauer');
    assert.equal(travelDuration(450, -2, { min: 120, max: 200 }), 200, 'ein Tempo gegen die Richtung beschleunigt nichts');
  } finally { delete globalThis.requestAnimationFrame; restore(); }
});

test('Blatt-Geste: ein schneller Flick an einem kurzen Blatt ist schneller draussen', async () => {
  const restore = motionEnv();
  globalThis.requestAnimationFrame = (fn) => fn();
  try {
    const { wireSheetDrag } = await import('../public/utils/sheet-drag.js');
    const sheet = gestureSheet({ height: 300 });
    wireSheetDrag(sheet.panel, { onDismiss: () => {} });
    sheet.start(600);
    sheet.move(660, 16);
    sheet.move(720, 16);
    sheet.end(720, 1); // ~3,6px/ms, Rest 190px -> ~52ms -> geklemmt auf 120
    assert.equal(sheet.calls[0].timing.duration, 120);
  } finally { delete globalThis.requestAnimationFrame; restore(); }
});

test('Blatt-Geste: unter der Schwelle federt es mit dem Tempo des Loslassens zurueck - der Endzustand haengt an keiner Animation', async () => {
  const restore = motionEnv();
  globalThis.requestAnimationFrame = (fn) => fn();
  try {
    const { wireSheetDrag } = await import('../public/utils/sheet-drag.js');
    let dismissed = 0;
    const sheet = gestureSheet({ height: 500 });
    wireSheetDrag(sheet.panel, { onDismiss: () => { dismissed += 1; } });
    sheet.start(600);
    sheet.move(630, 200);
    sheet.move(650, 200);
    sheet.end(650, 400); // 50px, Finger steht: kein Schliessen
    assert.equal(dismissed, 0);
    assert.equal(sheet.translate, '', 'der Versatz ist sofort weg - die Feder liegt nur darueber');
    assert.equal(sheet.calls.length, 1);
    const back = sheet.calls[0];
    assert.deepEqual(back.keyframes, [{ translate: '0px 40px' }, { translate: '0px 0px' }]);
    assert.equal(back.timing.fill, undefined, 'kein fill: am Ende gilt das Stylesheet');
    assert.equal(back.timing.duration, 250, 'ohne Tempo --duration-lg, wie die Transition davor');
    assert.equal(sheet.attrs['data-sheet-drag'], 'drag', 'solange die Feder laeuft, schweigt die CSS-Transition darunter - sonst spraenge das Blatt an ihrem Ende');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(sheet.attrs['data-sheet-drag'], undefined, 'die Marke faellt per Timer, nicht per finish');
  } finally { delete globalThis.requestAnimationFrame; restore(); }
});

test('Blatt-Geste: die Abdunklung folgt dem Zug, kehrt beim Zurueckfedern zurueck und haelt beim Schliessen', async () => {
  const restore = motionEnv();
  globalThis.requestAnimationFrame = (fn) => fn();
  try {
    const { wireSheetDrag } = await import('../public/utils/sheet-drag.js');
    const dim = dimEl();
    const sheet = gestureSheet({ height: 400 });
    const drag = wireSheetDrag(sheet.panel, { onDismiss: () => {}, dim: () => dim, resetAfterDismiss: true });
    sheet.start(600);
    sheet.move(710, 300); // Versatz 100px von 400px
    assert.equal(dim.props.get('--sheet-pull'), '0.25', 'Anteil des Zugs an der Blatthoehe - das Stylesheet macht daraus opacity');
    sheet.move(650, 300); // zurueck auf 40px
    assert.equal(dim.props.get('--sheet-pull'), '0.1');
    sheet.end(650, 400);
    assert.equal(dim.props.has('--sheet-pull'), false, 'zurueckgefedert: volle Abdunklung');
    assert.deepEqual(dim.calls[0]?.keyframes, [{ opacity: 0.9 }, { opacity: 1 }], 'und sie kehrt mit dem Blatt zurueck, nicht in einem Sprung');

    // Schliessen: der Wert bleibt, bis das Blatt zurueckgesetzt ist - sonst
    // spraenge die Abdunklung auf voll, waehrend das Blatt hinausfaehrt.
    sheet.start(600);
    sheet.move(760, 300);
    sheet.end(760, 100);
    assert.equal(dim.props.get('--sheet-pull'), '0.375');
    const fly = sheet.calls.at(-1);
    assert.equal(fly.timing.fill, 'forwards');
    drag.reset();
    assert.equal(dim.props.has('--sheet-pull'), false);
    assert.equal(fly.cancelled, true, 'das Mehr-Blatt bleibt im DOM: der Flug darf es beim naechsten Oeffnen nicht draussen halten');
  } finally { delete globalThis.requestAnimationFrame; restore(); }
});

test('Blatt-Geste: ohne animate oder unter reduzierter Bewegung bleibt es beim Ausgang des Stylesheets', async () => {
  for (const [name, env, opts] of [['reduzierte Bewegung', { reduced: true }, {}], ['kein animate', {}, { animate: false }]]) {
    const restore = motionEnv(/** @type {Parameters<typeof motionEnv>[0]} */ (/** @type {unknown} */ (env)));
    globalThis.requestAnimationFrame = (fn) => fn();
    try {
      const { wireSheetDrag } = await import('../public/utils/sheet-drag.js');
      let dismissed = 0;
      const sheet = gestureSheet(/** @type {Parameters<typeof gestureSheet>[0]} */ (/** @type {unknown} */ (opts)));
      wireSheetDrag(sheet.panel, { onDismiss: () => { dismissed += 1; } });
      sheet.start(600); sheet.move(700, 16); sheet.end(700, 1);
      assert.equal(dismissed, 1, name);
      assert.equal(sheet.calls.length, 0, `${name}: kein Flug`);
      sheet.start(600); sheet.move(640, 300); sheet.end(640, 400);
      assert.equal(sheet.calls.length, 0, `${name}: keine Feder`);
      assert.equal(sheet.attrs['data-sheet-drag'], undefined, `${name}: die Transition des Stylesheets federt`);
    } finally { delete globalThis.requestAnimationFrame; restore(); }
  }
});

test('Blatt-Geste: Verdrahtung - das Mehr-Blatt reicht seinen Backdrop durch, dessen Deckkraft folgt der Custom Property', () => {
  assert.match(publicSource('router.js'), /wireSheetDrag\(sheet, \{[\s\S]{0,200}resetAfterDismiss: true,[\s\S]{0,160}dim: \(\) => backdrop,/);
  // Der Zug wirkt am OFFENEN Backdrop; geschlossen steht er auf 0 (Nav-Polish 2026-10-15).
  const backdrop = ruleBodies('layout.css', '.more-backdrop--visible').join(';');
  assert.match(backdrop, /opacity:\s*calc\(1 - var\(--sheet-pull, 0\)\)/, 'nur opacity - kein Layout, kein Neuzeichnen der Flaeche');
  // Der Tipp-/Esc-Ausgang bleibt der kurze Hub (Entscheidung 05.10.).
  assert.match(keyframesBody('sheet-out'), /translateY\(var\(--sheet-lift\)\)/);
  // Der Helfer schreibt weiter `translate`, nie `transform` (eine gefuellte Einfahrt schluege es).
  const src = stripComments(publicSource('utils/sheet-drag.js'));
  assert.doesNotMatch(src, /transform/);
  // Und er mutiert das DOM nicht im touchend: Marke und Versatz fallen im rAF.
  const end = src.slice(src.indexOf('const end = (e) => {'), src.indexOf("sheet.addEventListener('touchend', end);"));
  assert.match(end, /raf\(\(\) => settle\(/);
});

test('mobiler Tab-Indikator gleitet wie jede Kapsel einer Leiste: --duration-lg + --ease-out', () => {
  // DESIGN.md, Bedien-Tabelle "Auswahl in einer Segment-/Tab-Leiste zeigen".
  // Die Pille der Tab-Leiste lief mit --duration-md als einzige schneller
  // (Nav-Polish 2026-10-15, M3).
  const ind = ruleBodies('layout.css', '.nav-bottom__indicator').join(';');
  assert.match(ind, /transition:\s*transform var\(--duration-lg\) var\(--ease-out\),\s*opacity var\(--transition-fast\)/);
});

test('Mehr-Blatt: der Backdrop blendet mit dem Blatt aus, statt im ersten Frame zu verschwinden', () => {
  // Nav-Polish 2026-10-15 (M2). `display: none` am geschlossenen Backdrop schnitt
  // die Abdunklung beim Schliessen sofort ab, waehrend das Blatt noch
  // `--sheet-out` lang ausfuhr. Geschlossen: unsichtbar per Deckkraft und
  // visibility, ohne Zeiger; der Ausgang laeuft im Paar des Blatts.
  const closed = ruleBodies('layout.css', '.more-backdrop').join(';');
  assert.doesNotMatch(closed, /display:\s*none/, 'kein display:none - es schneidet die Blende ab');
  assert.match(closed, /opacity:\s*0\s*(;|$)/);
  assert.match(closed, /visibility:\s*hidden/);
  assert.match(closed, /pointer-events:\s*none/, 'geschlossen faengt er keinen Tipp ab');
  assert.match(closed, /transition:\s*opacity var\(--sheet-out\),\s*visibility var\(--sheet-out\)/, 'Ausgang = Ausgang des Blatts');
  const open = ruleBodies('layout.css', '.more-backdrop--visible').join(';');
  assert.match(open, /visibility:\s*visible/);
  assert.match(open, /pointer-events:\s*auto/);
  assert.match(open, /visibility 0s/, 'beim Oeffnen sofort sichtbar');
  assert.doesNotMatch(open, /animation:/);
  // Waehrend des Zugs folgt die Deckkraft dem Finger ohne Transition.
  assert.match(css('layout.css'), /html:has\(\.more-sheet\[data-sheet-drag="drag"\]\) \.more-backdrop \{\s*transition: none;/);
});

test('Mehr-Blatt: auch unter reduzierter Bewegung blendet der Backdrop aus, statt im ersten Frame zu verschwinden', () => {
  // Codex-Review zu #2025: die Ersatz-Blende stand als `transition: opacity ...`
  // fuer beide Zustaende; beim Schliessen kippte visibility sofort auf hidden,
  // und die Abdunklung war weg, waehrend das Blatt noch ausblendete.
  const rm = reducedMotionRules().filter((r) => r.file === 'layout.css');
  const closed = rm.filter((r) => r.selectors.includes('.more-backdrop')).map((r) => r.body).join(';');
  const open = rm.filter((r) => r.selectors.includes('.more-backdrop--visible')).map((r) => r.body).join(';');
  assert.match(closed, /transition:\s*opacity var\(--transition-fast\),\s*visibility var\(--transition-fast\)/,
    'geschlossen laeuft visibility mit der Blende, statt sofort zu kippen');
  assert.match(open, /transition:\s*opacity var\(--transition-fast\),\s*visibility 0s/, 'geoeffnet sofort sichtbar');
});

// --------------------------------------------------------------------------
// R18, Bewegung: KLEINE HARTE KANTEN.
// --------------------------------------------------------------------------
test('R18: das Backdrop des FAB-Menues blendet ein und aus - und liegt in Ruhe weiter nicht im Baum (#166)', () => {
  const base = ruleBodies('dashboard.css', '.fab-backdrop').join(';');
  // #166: kein dauerhaft fixiertes Vollbild-Overlay - in Ruhe `display: none`.
  assert.match(base, /display:\s*none/);
  assert.match(base, /opacity:\s*0/);
  const transitions = [...base.matchAll(/transition:\s*([^;]+)/g)].map((m) => m[1]);
  assert.equal(transitions.length, 2, 'zwei Deklarationen: die erste ist der Rueckfall ohne allow-discrete');
  assert.doesNotMatch(transitions[0], /allow-discrete/);
  assert.match(transitions[1], /opacity var\(--duration-xs\) var\(--ease-out\),\s*display var\(--duration-xs\) allow-discrete/, 'der Ausgang haelt es fuer seine Dauer im Baum');
  const open = ruleBodies('dashboard.css', '.fab-backdrop--visible').join(';');
  assert.match(open, /display:\s*block/);
  assert.match(open, /opacity:\s*1/);
  assert.match(open, /opacity var\(--duration-md\) var\(--ease-out\)/, 'die Einfahrt ist laenger als der Ausgang');
  assert.match(css('dashboard.css'), /@starting-style \{\s*\.fab-backdrop--visible \{\s*opacity: 0;/);
});

test('R18: das Detail-Popover hat einen Ausgang - in der Grammatik des Popover-Menues', () => {
  const rules = animationRules();
  const exit = winner(rules, ['detail-popover', 'detail-popover--closing'], 1024);
  assert.ok(exit?.has.includes('detail-popover--closing'), 'der Ausgang schlaegt die Einfahrt');
  assert.match(exit.value, /^detail-popover-out var\(--duration-xs\) var\(--ease-out\) forwards$/);
  const out = keyframesBody('detail-popover-out');
  assert.match(out, /opacity:\s*0/);
  assert.match(out, /transform:\s*scale\(0\.96\)/, 'nimmt die 4 % zurueck wie das Menue');
  // Die Einfahrt bleibt die Blende: die Karte wird im selben Takt VERMESSEN
  // (positionPopover), und eine Startskalierung verfaelschte ihre Masse um 4 %.
  const enter = ruleBodies('detail-view.css', '.detail-popover').join(';');
  assert.match(enter, /animation:\s*detail-pane-enter var\(--duration-sm\) var\(--ease-out\)/, 'Einfahrt (150ms) laenger als der Ausgang (120ms)');
  assert.match(ruleBodies('detail-view.css', '.detail-popover.detail-popover--closing').join(';'), /pointer-events:\s*none/, 'der Ausgang nimmt keinen Zeiger mehr');
  // Der Ursprung kommt mit der Position aus JS - die Karte waechst vom Anker aus.
  const dv = publicSource('components/detail-view.js');
  assert.match(dv, /popover\.style\.transformOrigin = /);
  // Schliessen: Zustand sofort (Marker, Fokus, onClose), der Knoten geht nach dem Ausgang.
  const close = dv.slice(dv.indexOf('export function closeDetailView('), dv.indexOf('export function closeDetailView(') + 1800);
  assert.match(close, /leavePopover\(el\);/);
  assert.doesNotMatch(stripComments(close), /^\s*el\.remove\(\);/m, 'ein sofortiges remove() schnitte den Ausgang ab');
  const leave = dv.slice(dv.indexOf('function leavePopover('), dv.indexOf('function leavePopover(') + 900);
  assert.match(leave, /el\.removeAttribute\('id'\);/, 'die Kennung ist sofort frei - das naechste Popover traegt sie');
  assert.match(leave, /setTimeout\(\(\) => el\.remove\(\), durationToken\('--duration-xs', 120\) \+ 40\);/);
});

test('R18: der Leerzustand bleibt in der 300-ms-Regel - keine Verzoegerung am Knopf', () => {
  const tokens = css('tokens.css');
  const ms = (name) => Number(tokens.match(new RegExp(`${name}:\\s*(\\d+)ms`))?.[1]);
  const items = motionItems().filter((m) => !m.reduced && /^\.empty-state(?:__[\w-]+)?$/.test(m.selector) && m.kind === 'animation' && m.item !== 'none');
  assert.ok(items.some((m) => m.selector === '.empty-state'), 'Vorbedingung: der Leerzustand blendet weiter ein');
  for (const m of items) {
    const durations = [...m.item.matchAll(/var\((--duration-[\w-]+)\)/g)].map((d) => ms(d[1]));
    assert.ok(durations.length >= 1, `${m.selector}: Dauer aus einem Token`);
    assert.ok(durations.reduce((a, b) => a + b, 0) <= 300, `${m.selector}: ${m.item} - Dauer plus Verzoegerung ueber 300ms`);
  }
});

test('R18: die Vitalwert-Kurven zeichnen sich einmal ein (drawChartOnce), Raster und Achse stehen', () => {
  const health = healthSource();
  assert.match(health, /import \{[^}]*\bdrawChartOnce\b[^}]*\} from '\/utils\/ux\.js';/);
  const chart = health.slice(health.indexOf('function chartMarkup(metric, series'), health.indexOf('// Erfassungs-Modal'));
  assert.match(chart, /\$\{grid\}\s*<g class="health-chart__lines">\s*\$\{area\}\s*\$\{seriesSvg\}\s*<\/g>\s*\$\{xLabels\}/, 'Flaeche und Kurven in EINER Gruppe - an ihr haengt der Beschnitt');
  assert.match(health, /drawChartOnce\(`health-vitals-\$\{metric\.type\}`, \{ lines: host\.querySelector\('\.health-chart__lines'\) \}\);/, 'einmal je Messgroesse und Sitzung');
});

test('R18: der Theme-Wechsel blendet ueber die Wurzel - nur der gewaehlte, nicht der Nachtwechsel der Wand', async () => {
  const router = publicSource('router.js');
  // Seit B2 (Phase 4) ist der Wechsel die benannte Funktion, die der Router bei public/shell/theme.ts registriert.
  assert.match(router, /registerTheme\(\{[\s\S]*?\bapplyTheme: applyChosenTheme,/, 'die Shell bekommt den gewaehlten Wechsel');
  assert.ok(router.includes('function applyChosenTheme(value) {'), 'applyChosenTheme fehlt');
  const apply = router.slice(router.indexOf('function applyChosenTheme(value) {'), router.indexOf('function applyChosenTheme(value) {') + 2600);
  assert.match(apply, /swapTheme\(\(\) => \{/, 'der sichtbare Wechsel laeuft im Callback');
  assert.doesNotMatch(publicSource('utils/wall-mode.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''), /swapTheme|startViewTransition/, 'die Wand schaltet nachts ohne Blende');

  const { swapTheme } = await import('../public/utils/view-transition.js');
  // Mit API: der Tausch laeuft im Callback, die Klasse steht fuer die Dauer.
  const env = stubDocument();
  const classes = new Set();
  env.doc.documentElement = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } };
  globalThis.document = env.doc;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    let ran = 0;
    const done = swapTheme(() => { ran += 1; assert.equal(classes.has('theme-swapping'), true); });
    assert.equal(ran, 0, 'erst das alte Bild, dann der Tausch');
    await Promise.resolve(); await Promise.resolve();
    assert.equal(ran, 1);
    assert.equal(classes.has('page-swapping'), false, 'kein Seitenwechsel: die Chrome-Namen bleiben aus');
    env.finish();
    await done;
    assert.equal(classes.has('theme-swapping'), false);
  } finally { delete globalThis.document; delete globalThis.matchMedia; }
  // Ohne API oder verdeckt: direkt und synchron. (Reduzierte Bewegung blendet
  // seit 2026-10-16 mit - siehe den Test "reduzierte Bewegung: der Seitenwechsel blendet".)
  for (const [name, e, reduce] of [['ohne API', stubDocument({ api: false }), false], ['verdeckt', stubDocument({ visibility: 'hidden' }), false]]) {
    globalThis.document = e.doc;
    globalThis.matchMedia = () => ({ matches: reduce });
    try {
      let ran = 0;
      swapTheme(() => { ran += 1; });
      assert.equal(ran, 1, `${name}: synchron`);
      assert.deepEqual(e.log, [], `${name}: keine Transition`);
    } finally { delete globalThis.document; delete globalThis.matchMedia; }
  }
  // Ein werfender Tausch (localStorage im Privatmodus) kommt beim Aufrufer an.
  globalThis.document = stubDocument({ api: false }).doc;
  globalThis.matchMedia = () => ({ matches: false });
  try { assert.throws(() => swapTheme(() => { throw new Error('quota'); }), /quota/); } finally { delete globalThis.document; delete globalThis.matchMedia; }
});

// --------------------------------------------------------
// Der Dialog ist zu - ein Fehler danach braucht einen Ort, den man sieht
// --------------------------------------------------------
// Seit "Neue Aufgabe" sofort schliesst, laeuft das Neuladen der Liste NACH dem
// Schliessen. Scheitert es, fing es der aeussere catch und schrieb die Meldung
// an Knopf und Fehlerzeile eines Dialogs, den es nicht mehr gibt: oben stand
// der gruene Toast "angelegt", die Liste blieb alt, und niemand erfuhr es
// (Codex zu #1794). Gespeichert IST die Aufgabe - deshalb eine Meldung auf der
// Seite und kein zweiter Versuch am Formular.
test('tasks: a failing reload after the dialog closed is reported on the page, not on the closed dialog', async () => {
  const src = pageText('tasks');
  const submit = src.slice(src.indexOf('async function handleFormSubmit('));
  const closed = submit.indexOf('closeModal({ force: true, context: dialog });');
  assert.ok(closed > 0, 'der Dialog schliesst vor dem Neuladen');
  const after = submit.slice(closed, submit.indexOf('\n  } catch (err) {\n    resetSubmit(err.message);', closed));
  const reload = after.match(/try \{\s*await refreshTags\(\);\s*await onChanged\(\);[\s\S]*?\n    \} catch \((\w+)\) \{([\s\S]*?)\n    \}/);
  assert.ok(reload, 'das Neuladen nach dem Schliessen hat einen eigenen catch');
  assert.match(reload[2], /showToast\([\s\S]*?'danger'\)/, 'der Fehler steht als Toast auf der Seite');
  assert.doesNotMatch(reload[2], /resetSubmit|btnError/, 'nicht an Bedienelementen des geschlossenen Dialogs');
  assert.match(reload[2], /return;/, 'ohne frische Liste wird keine neue Zeile gesucht');
});

// --------------------------------------------------------
// Kein toter Keyframe (Critique 2026-10-16, A5): `list-item-in` stand mit
// einem Kommentar, der einen Nutzer behauptete, den es nicht gab.
// --------------------------------------------------------
// Critique R21 (D12): drei Spinner drehten in drei Tempi (Knopf 550ms,
// Anmeldung 700ms, Dokumentvorschau 800ms), und unter reduzierter Bewegung
// standen sie - ein laufender Vorgang sah aus wie ein haengender.
test('Spinner D12: eine Statusdrehung in einem Tempo - und unter reduzierter Bewegung dreht sie weiter', () => {
  assert.match(css('tokens.css'), /--spin-period:\s*\d+ms;/, 'das Tempo-Token fehlt');
  // Jede Endlos-Drehung um sich selbst ist ein Spinner - ausser dem Wetter-Dekor.
  const DECOR = new Set(['weather-rays']);
  const spins = new Set([...keyframeNames()].filter((name) => {
    const body = (keyframesBody(name) ?? '').replace(/\s+/g, '');
    return /^to\{transform:rotate\((360deg|1turn)\);?\}$/.test(body);
  }));
  const spinners = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      const m = rule.body.match(/(?:^|;)\s*animation\s*:\s*([^;]+)/);
      if (!m || !/\binfinite\b/.test(m[1])) continue;
      const name = m[1].split(/\s+/).find((w) => spins.has(w));
      if (!name || DECOR.has(name)) continue;
      assert.equal(name, 'status-spin', `${file}: ${rule.selector} dreht mit einer eigenen Drehung (${name})`);
      assert.match(m[1], /var\(--spin-period\)/, `${file}: ${rule.selector} dreht in einem eigenen Tempo (${m[1].trim()})`);
      spinners.push(rule.selector.trim());
    }
  }
  assert.deepEqual(spinners.sort(), ['.auth-spinner', '.btn--loading::after', '.document-viewer__spinner'],
    'ein neuer Spinner: hier und in der Ausnahme von reset.css eintragen');
  assert.deepEqual([...spins].filter((n) => !DECOR.has(n)), ['status-spin'], 'mehr als eine Statusdrehung');
  // Unter reduzierter Bewegung: genau diese drehen weiter, nichts haelt sie an.
  const reduced = reducedMotionRules();
  // Ueber die Abmeldung der globalen Sperre (`--motion-blend`), ohne !important.
  const keep = reduced.find((r) => r.file === 'reset.css' && /--motion-blend:\s*var\(--spin-period\)/.test(r.body));
  assert.deepEqual(keep?.selectors.slice().sort(), spinners, 'unter reduzierter Bewegung friert ein Spinner ein');
  for (const r of reduced) {
    for (const sel of r.selectors) {
      if (spinners.includes(sel)) assert.doesNotMatch(r.body, /animation(?:-name)?:\s*none/, `${r.file}: ${sel} haelt unter reduzierter Bewegung an`);
    }
  }
});

// Critique R21 (D1): die Glasfeder ist eine Back-Out-Bezier - das Blatt hing
// gemessen 117ms sichtbar ueber der Ruhelage (Gipfel -2,33px bei +162ms der
// 300ms). Wo `linear()` gilt, laeuft dieselbe Bewegung als gedaempfte Feder:
// gleicher Gipfel, gleiche Dauer, frueher in Ruhe (danach 64-67ms, Gipfel
// -2,16px bei +95-103ms).
test('Glasfeder D1: linear()-Feder nur als @supports-Verfeinerung, gleicher Gipfel, Endwert 1', () => {
  const rules = [...eachRule(css('tokens.css'))];
  const base = rules.find((r) => !r.at.length && /--ease-glass:/.test(r.body));
  assert.match(base?.body ?? '', /--ease-glass:\s*cubic-bezier\(0\.34, 1\.56, 0\.64, 1\);/, 'der Rueckfall ist nicht mehr die Bezier');
  const spring = rules.filter((r) => r.at.some((a) => /@supports \(transition-timing-function: linear\(0, 1\)\)/.test(a))
    && /--ease-glass:/.test(r.body));
  assert.equal(spring.length, 1, 'die Feder steht nicht (oder nicht nur) im @supports-Rahmen');
  assert.ok(rules.every((r) => !/--ease-glass:\s*linear\(/.test(r.body) || r.at.some((a) => /@supports/.test(a))),
    'eine linear()-Feder ohne @supports macht in alten Browsern jede Transition ungueltig');
  const value = spring[0].body.match(/--ease-glass:\s*linear\(([^)]*)\)/)?.[1] ?? '';
  const stops = value.split(',').map((s) => parseFloat(s.trim()));
  assert.equal(stops[0], 0, 'die Feder beginnt nicht bei 0');
  assert.equal(stops.at(-1), 1, 'die Feder endet nicht bei 1');
  // Derselbe Gipfel wie die Bezier (1,098): keine neue Bewegung, nur eine andere Zeit.
  const peak = Math.max(...stops);
  assert.ok(Math.abs(peak - 1.098) <= 0.01, `Gipfel ${peak} - die Feder schwingt anders weit als --ease-glass`);
  // Und sie haengt nicht: ab 60 % steht sie innerhalb von 1 %.
  const late = value.split(',').map((s) => s.trim().split(/\s+/)).filter(([, at]) => parseFloat(at) >= 60).map(([v]) => parseFloat(v));
  assert.ok(late.length && late.every((v) => Math.abs(v - 1) <= 0.01), 'die Feder steht nach 60 % nicht in Ruhe');
});

test('jede @keyframes hat einen Nutzer - im Stylesheet oder im Skript', () => {
  const stripCss = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '');
  const sheets = allSheets.map((f) => stripCss(css(f)).replace(/@keyframes\s+[\w-]+/g, ''));
  const scripts = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const url = new URL(ent.name + (ent.isDirectory() ? '/' : ''), dir);
      if (ent.isDirectory()) { if (ent.name !== 'vendor') walk(url); } else if (/\.(?:js|ts|html)$/.test(ent.name)) scripts.push(readFileSync(url, 'utf8'));
    }
  };
  walk(new URL('../public/', import.meta.url));
  const used = (name) => {
    const word = new RegExp(`(?<![\\w-])${name}(?![\\w-])`);
    return sheets.some((s) => word.test(s)) || scripts.some((s) => word.test(s));
  };
  const dead = [...keyframeNames()].filter((name) => !used(name));
  assert.deepEqual(dead, [], 'Keyframes ohne Nutzer - loeschen statt mit einem Kommentar am Leben halten');
});

test('Mehr-Blatt und Suche: der Hub federt, die Blende der Einfahrt nicht (Critique 2026-10-16, A5)', () => {
  const tokens = shorthandTokens();
  assert.match(tokens.find((tok) => tok.name === '--sheet-fade-in')?.value ?? '', /^var\(--duration-xl\) var\(--ease-out\)$/, 'Dauer wie --sheet-in, ruhige Kurve');
  // Die Grundregeln (mobil: das Blatt von unten); die Desktop-Palette der Suche blendet nur.
  const base = [...eachRule(css('layout.css'))].filter((r) => !r.at.length);
  for (const sel of ['.more-sheet[aria-hidden="false"]', '.search-overlay--visible']) {
    const body = base.find((r) => r.selector === sel && /transition\s*:/.test(r.body))?.body ?? '';
    const opacity = splitCommas(body.match(/transition\s*:\s*([^;]+)/)?.[1] ?? '').filter((item) => /^opacity\b/.test(item));
    assert.ok(opacity.length, `${sel}: Blende gefunden`);
    for (const item of opacity) assert.match(item, /var\(--sheet-fade-in\)/, `${sel}: ${item} - die Deckkraft federt nicht`);
  }
  // Unter reduzierter Bewegung: ein eigener Shorthand. `transition-property:
  // opacity` allein nahm Dauer und Kurve vom ersten Listeneintrag der offenen
  // Regel - dem federnden Hub.
  const reduced = [...eachRule(css('layout.css'))].filter((r) => r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a)) && r.selector === '.more-sheet[aria-hidden="false"]');
  assert.ok(reduced.length, 'Vorbedingung: die Regel ist gefunden');
  for (const r of reduced) {
    assert.doesNotMatch(r.body, /transition-property\s*:/, 'keine Eigenschaft ohne eigene Kurve');
    assert.match(r.body, /transition:\s*opacity var\(--transition-fast\)/);
  }
});

test('Diagramme der Gesundheit zeichnen sich einmal ein: Mini-Trends, Aktivitaet, Laborwerte, Zyklus-Trends (Critique 2026-10-16, A5)', () => {
  const health = healthSource();
  // Der Helfer: Linien an `.health-chart__lines`, Balken an `.chart__bar`, Merker = Diagrammname.
  const helper = health.slice(health.indexOf('function drawHealthCharts('), health.indexOf('function sparklineMarkup('));
  assert.match(helper, /drawChartOnce\(`\$\{prefix\}:\$\{svg\.getAttribute\('aria-label'\)/);
  assert.match(helper, /lines: svg\.querySelector\('\.health-chart__lines'\)/);
  assert.match(helper, /bars: svg\.querySelectorAll\('\.chart__bar'\)/);
  // Jeder Bereich ruft ihn nach dem Einsetzen seines Markups.
  for (const [fn, prefix] of [['function wireLabs()', 'health-labs'], ['function wireLabsDetail()', 'health-labs'], ['function wireCycle()', 'health-cycle']]) {
    const body = health.slice(health.indexOf(fn), health.indexOf(fn) + 200);
    assert.match(body, new RegExp(`drawHealthCharts\\((?:labs|cycle)\\.root, '${prefix}'\\)`), `${fn}: zeichnet ein`);
  }
  assert.match(health, /createIcons\(\{ el: activity\.root \}\);\s*drawHealthCharts\(activity\.root, 'health-activity'\);/);
  assert.match(health, /\.metric-card__spark'\)\.forEach\(\(spark\) =>\s*drawChartOnce\(`health-spark-/, 'die Mini-Trends der Kacheln');
  // Die Marken stehen in Gruppen bzw. tragen die Balkenklasse.
  const labs = health.slice(health.indexOf('function labTrendChart('), health.indexOf('const FLAG_DOT_COLORS'));
  assert.match(labs, /<g class="health-chart__lines">\s*<polyline[\s\S]*?\$\{dots\}\s*<\/g>/);
  const simple = health.slice(health.indexOf('function simpleLineChartMarkup('), health.indexOf('function cycleLengthTrendChartMarkup('));
  assert.match(simple, /<g class="health-chart__lines">\s*\$\{area\}\s*\$\{polylines\}\s*\$\{dots\}\s*<\/g>/);
  assert.equal((health.match(/<rect class="chart__bar"/g) ?? []).length, 2, 'Zykluslaenge und Blutungslast');
  assert.match(health, /class="health-activity-chart__bar\$\{[^}]+\} chart__bar"/);
  // Der Balken waechst aus seiner Grundlinie.
  const bar = [...eachRule(css('panel.css'))].find((r) => r.selector === '.chart__bar' && !r.at.length)?.body ?? '';
  assert.match(bar, /transform-box:\s*fill-box/);
  assert.match(bar, /transform-origin:\s*50% 100%/);
});

test('Leerzustand: unter der Seitenblende spielt empty-state-in nicht noch einmal (Critique 2026-10-16, A5)', () => {
  // Textguard; der Lauf steht im Browserbeleg (impl-G5/measure-after.json:
  // /tasks nach dem Wechsel `animationName: none`, vorher `empty-state-in`).
  const src = publicSource('utils/empty-state.js');
  const el = src.slice(src.indexOf('export function emptyStateEl('), src.indexOf('export function mountEmptyState('));
  assert.match(el, /classList\?\.contains\('page-swapping'\)\)\s*\{\s*box\.style\.animationName = 'none';/,
    'entsteht der Leerzustand unter der Seitenblende, ist sie sein Einblenden');
  // Die Regel ist dieselbe wie bei stagger - und die Grundregel blendet weiter.
  assert.match(publicSource('utils/ux.js'), /classList\?\.contains\('page-swapping'\)\) return;/);
  const base = [...eachRule(css('layout.css'))].find((r) => r.selector === '.empty-state' && !r.at.length)?.body ?? '';
  assert.match(base, /animation:\s*empty-state-in var\(--duration-lg\) var\(--ease-out\) both/);
});

test('Kalender: die Ansicht baut erst, wenn die Kapsel gleitet (afterGlideStart vor dem Neuladen)', () => {
  const src = pageSource('calendar');
  assert.match(src, /import \{[^}]*\bafterGlideStart\b[^}]*\} from '\/utils\/segment-indicator\.js';/);
  const change = src.slice(src.indexOf('viewTabs = wireTablist('), src.indexOf("attachSegmentIndicator(bar.querySelector('.cal-toolbar__views')"));
  const glide = change.indexOf('await afterGlideStart();');
  assert.ok(glide > -1, 'der Wechsel wartet den Start der Gleitbewegung ab');
  assert.ok(glide < change.indexOf('await reloadForView();') && glide < change.indexOf('renderView();'), 'vor dem teuren Aufbau, nicht danach');
});

// --------------------------------------------------------------------------
// R19, Bewegung unter Last: DAS SKELETT KOMMT SPAET UND SCHIMMERT AUF DEM
// COMPOSITOR. Der Schimmer lief ueber `background-position` (Paint in jedem
// Frame, auf jeder Linie, genau waehrend des Starts), und die Linien standen
// ab dem ersten Frame da - auch wenn der Inhalt 80ms spaeter kam.
// --------------------------------------------------------------------------
test('R19: das Skelett blendet nach --duration-sm ein und schimmert nur mit transform', () => {
  const layout = [...eachRule(css('layout.css'))];
  const base = layout.find((r) => r.selector.trim() === '.skeleton' && r.at.length === 0);
  assert.ok(base, '.skeleton hat keine Basisregel in layout.css');
  assert.match(base.body, /animation:\s*skeleton-in\s+var\(--duration-\w+\)\s+var\(--ease-[\w-]+\)\s+var\(--duration-sm\)\s+backwards/,
    'die Linien stehen ab dem ersten Frame - ein Aufblitzen fuer 80ms ist Flackern, kein Status');
  assert.doesNotMatch(base.body, /background-size|background-position/);
  const sheen = layout.find((r) => r.selector.trim() === '.skeleton::after' && r.at.length === 0);
  assert.ok(sheen, 'kein Schimmer-Band als ::after');
  assert.match(sheen.body, /animation:\s*skeleton-shimmer\b/);
  const frames = keyframesBody('skeleton-shimmer');
  assert.match(frames, /transform:/);
  assert.doesNotMatch(frames, /background-position/, 'der Schimmer malt wieder in jedem Frame');
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      if (/(^|[\s,])\.skeleton(?![\w-])/.test(rule.selector)) {
        assert.doesNotMatch(rule.body, /background-(size|position)/, `${file}: ${rule.selector} bringt den alten Schimmer zurueck`);
      }
    }
  }
  const reduced = layout.find((r) => r.selector.trim() === '.skeleton::after' && r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a)));
  assert.ok(reduced && /animation:\s*none/.test(reduced.body), 'unter reduzierter Bewegung schimmert es weiter');
});

test('R19: die Uebersicht blendet vom Skelett zum Inhalt ueber swapContent', () => {
  const src = overviewBuildSource();
  assert.match(src, /const fromSkeleton = Boolean\(shell\.querySelector\('\.widget-skeleton'\)\)\s*&& !document\.documentElement\.classList\.contains\('page-swapping'\);/);
  // Seit R21 (D5) misst der Rueckruf nach dem Zeichnen noch das Heute-Blatt
  // (measurePhoneProgram) - im selben Rueckruf, also unter derselben Blende.
  // Seit DW-P1-2 kommt das Markup aus dashboardShellHtml() (der stille Abgleich
  // liest daraus voraus, welche Zeilen gehen) - gezeichnet wird es hier,
  // seit Schritt 2c als lit-Vorlage ueber draw().
  assert.match(src, /const shellMarkup = dashboardShellHtml\(displayCfg,/);
  assert.match(src, /swapContent\(shell, \(\) => \{\s*draw\(shell, shellMarkup\);[\s\S]{0,1600}?\}, \{ animate: fromSkeleton \}\);/);
});

/* 12. GERICHTETER WECHSEL EINER REGION (R19, Critique 2026-10-16): der
 *     Kalender-Ansichtswechsel war eine reine Blende ohne raeumliche
 *     Fortfuehrung, der Drill-down (Einstellungen, Gesundheit) zeigte nur den
 *     neuen Inhalt. swapRegion (utils/content-swap.js) nimmt das alte Bild per
 *     View Transition auf und gibt die Richtung als Typ an layout.css. */
function regionEnv({ api = true, types = true, modal = false } = {}) {
  const log = [];
  const classes = new Set();
  const listeners = [];
  let resolveFinished;
  const host = motionEl('region');
  host.isConnected = true;
  host.closest = () => null;
  const doc = {
    visibilityState: 'visible',
    documentElement: {
      dir: '',
      // add/remove: die Marke geht seit Review #2049 (Runde 2) ueber
      // holdPageSwapping() in utils/view-transition.js, wie bei swapPage.
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    },
    querySelector: (sel) => (modal && sel === ':modal' ? { tagName: 'DIALOG' } : null),
    addEventListener: (type, fn, opts) => listeners.push({ type, fn, capture: Boolean(opts?.capture) }),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    startViewTransition: api ? (arg) => {
      log.push(`start name=${host.style.viewTransitionName} chrome=${classes.has('page-swapping')} types=${arg.types.join(',')}`);
      const updateCallbackDone = Promise.resolve().then(arg.update);
      return {
        updateCallbackDone,
        ready: updateCallbackDone,
        finished: new Promise((r) => { resolveFinished = r; }),
        skipTransition: () => { log.push('skip'); resolveFinished(); },
      };
    } : undefined,
  };
  const saved = { document: globalThis.document, CSS: globalThis.CSS, window: globalThis.window };
  globalThis.document = doc;
  globalThis.CSS = { supports: (q) => types && /active-view-transition-type/.test(q) };
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  return {
    host, log, classes, listeners,
    finish: () => resolveFinished(),
    restore: () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } },
  };
}

test('swapRegion: altes Bild per View Transition, Richtung als Typ, Name nur fuer die Dauer', async () => {
  const env = regionEnv();
  try {
    const { swapRegion, regionSwapType } = await import('../public/utils/content-swap.js');
    assert.deepEqual([1, -1, 0, 3, -2].map(regionSwapType), ['region-forward', 'region-back', 'region-fade', 'region-forward', 'region-back']);
    let ran = 0;
    const { transition, finished } = await swapRegion(env.host, () => { ran += 1; env.log.push('update'); }, { direction: 1 });
    assert.equal(transition, true);
    assert.equal(ran, 1, 'der Tausch laeuft genau einmal');
    assert.deepEqual(env.log, ['start name=region-swap chrome=true types=region-forward', 'update'],
      'Name und stehendes Chrome VOR dem alten Bild, der Tausch im Callback');
    assert.equal(env.host.calls.length, 0, 'keine zweite Blende per WAAPI obendrauf');
    // Ein Tipp waehrend des Wechsels beendet ihn.
    env.listeners.find((l) => l.type === 'pointerdown' && l.capture)?.fn();
    await finished;
    assert.ok(env.log.includes('skip'), 'der erste Tipp bricht den Wechsel ab');
    assert.equal(env.host.style.viewTransitionName, '', 'danach ist der Name frei');
    assert.equal(env.classes.has('page-swapping'), false, 'und das Glas der Kapsel blurrt wieder');
    assert.equal(env.listeners.length, 0, 'kein Zuhoerer bleibt haengen');
  } finally {
    env.restore();
  }
});

// Critique R21 (a5, Einstellungs-Drill): der erste Frame zeigte schon den Kopf
// "< Einstellungen" (die Wurzel zeigt im Regionswechsel nur ihr neues Bild)
// und die Uebersicht auf zwei Zeilen gekappt - die Gruppe schnitt das alte
// Bild auf die 124px des Blatt-Geruests. Jetzt wartet der Callback auf die
// neue Ebene (D1), und ein Kopf blendet auf Wunsch an Ort und Stelle.
test('swapRegion D1: das neue Bild wartet auf die Ebene, der Kopf blendet an Ort und Stelle', async () => {
  const env = regionEnv();
  try {
    const { swapRegion } = await import('../public/utils/content-swap.js');
    const head = { style: {}, isConnected: true };
    let named = null;
    const t0 = Date.now();
    const { finished } = await swapRegion(env.host, () => {
      named = head.style.viewTransitionName;
      return new Promise((r) => setTimeout(r, 40));
    }, { direction: 1, fade: head });
    assert.ok(Date.now() - t0 >= 35, `das neue Bild wartete nicht auf die Ebene (${Date.now() - t0} ms)`);
    assert.equal(named, 'page-toolbar', 'der Kopf blendet nicht - im ersten Frame stuende schon der neue');
    env.finish();
    await finished;
    assert.equal(head.style.viewTransitionName, '', 'danach ist der Kopfname frei');

    // Ein Laden, das haengt, haelt das alte Bild hoechstens die Frist.
    const t1 = Date.now();
    const slow = await swapRegion(env.host, () => new Promise(() => {}), { direction: -1 });
    assert.ok(Date.now() - t1 < 400, 'ein haengendes Blatt hielt das alte Bild ueber die Frist');
    env.finish();
    await slow.finished;
  } finally {
    env.restore();
  }
  // Die Einstellungen geben ihr Laden zurueck, markieren die Ebene erst im
  // Wechsel und lassen den Kopf blenden - hinein wie zurueck.
  const shell = stripComments(readFileSync(new URL('../public/settings/shell.js', import.meta.url), 'utf8'));
  assert.match(shell, /await swapRegion\(content, \(\) => \{\s*markLeaf\(\);[\s\S]*?loading = renderLeafContent\([^)]*\);\s*return loading;\s*\}, \{ direction: drill, fade: toolbar \}\);/,
    'der Drill hinein wartet nicht auf das Blatt oder blendet den Kopf nicht');
  assert.match(shell, /await swapRegion\(content, \(\) => \{\s*markLeaf\(\);\s*paintOverview\(\);\s*\}, \{ direction: drill, fade: toolbar \}\);/,
    'der Drill zurueck markiert die Ebene nicht im Wechsel oder blendet den Kopf nicht');
  assert.match(shell, /if \(!drill\) markLeaf\(\);/, 'ohne Drill wird die Ebene nicht mehr markiert');
  // Laedt das Blatt laenger als die Frist, ist die neue Ebene kurz - die
  // Gruppe schneidet nur waagerecht, senkrecht laeuft das alte Bild aus.
  const group = [...eachRule(css('layout.css'))].find((r) => !r.at.length && r.selector.replace(/\s+/g, '') === '::view-transition-group(region-swap)');
  assert.match(group?.body ?? '', /overflow:\s*clip visible/,
    'die Gruppe schneidet die alte Ebene auf die Hoehe der neuen - im ersten Frame stuende die Uebersicht gekappt');
});

/* Review #2049, Runde 2: swapRegion und swapPage teilen `html.page-swapping`.
 * Tippt jemand waehrend eines Regionswechsels (Einstellungen, Kalender) in
 * die Navigation, bricht der pointerdown den Regionswechsel ab, und der click
 * startet swapPage - das dieselbe Klasse setzt. Das spaete `finally` des
 * Regionswechsels nahm sie dem laufenden Seitenwechsel wieder weg:
 * Navigation, Seitenleiste und FAB verloren mitten im Wechsel ihre Namen.
 * Die Marke gehoert jetzt allen Haltern zugleich und faellt mit dem letzten. */
test('swapRegion und swapPage: wer zuerst endet, nimmt dem anderen die Chrome-Namen nicht', async () => {
  for (const order of [['region', 'page'], ['page', 'region']]) {
    const env = regionEnv();
    const classes = env.classes;
    const finishers = {};
    globalThis.document.startViewTransition = (arg) => {
      const update = typeof arg === 'function' ? arg : arg.update;
      const updateCallbackDone = Promise.resolve().then(update);
      let resolve;
      const finished = new Promise((r) => { resolve = r; });
      finishers[typeof arg === 'function' ? 'page' : 'region'] = resolve;
      return { updateCallbackDone, ready: updateCallbackDone, finished, skipTransition: () => resolve() };
    };
    try {
      const { swapRegion } = await import('../public/utils/content-swap.js');
      const { swapPage } = await import('../public/utils/view-transition.js');
      const content = { querySelector: () => null };
      const started = {};
      for (const which of order) {
        started[which] = which === 'region'
          ? await swapRegion(env.host, () => {}, { direction: 1 })
          : await swapPage(() => {}, { content, from: '/settings', animate: true });
        assert.equal(started[which].transition, true, `${which} laeuft als View Transition`);
      }
      assert.equal(classes.has('page-swapping'), true);
      finishers[order[0]]();
      await started[order[0]].finished;
      assert.equal(classes.has('page-swapping'), true,
        `${order.join(' -> ')}: das Ende von ${order[0]} nimmt dem laufenden ${order[1]} die Chrome-Namen`);
      finishers[order[1]]();
      await started[order[1]].finished;
      assert.equal(classes.has('page-swapping'), false, `${order.join(' -> ')}: nach dem letzten Wechsel bleibt die Marke stehen`);
    } finally {
      env.restore();
    }
  }
});

test('swapRegion: ohne Typen-Unterstuetzung oder API faellt es auf swapContent zurueck', async () => {
  for (const opts of [{ types: false }, { api: false }]) {
    const env = regionEnv(opts);
    try {
      const { swapRegion } = await import('../public/utils/content-swap.js');
      let ran = 0;
      const { transition } = await swapRegion(env.host, () => { ran += 1; }, { direction: -1 });
      assert.equal(transition, false, JSON.stringify(opts));
      assert.equal(ran, 1, 'der Inhalt steht trotzdem');
      assert.equal(env.host.calls.length, 1, 'die 8px-Einblende in Schrittrichtung');
      assert.equal(env.host.style.viewTransitionName ?? '', '', 'kein Name ohne Transition');
    } finally {
      env.restore();
    }
  }
});

/* Der Kalender startet den Wechsel erst, wenn die Daten der neuen Ansicht da
 * sind. Wer in der Zeit schon "Neuer Termin" tippt, hat den Dialog offen, wenn
 * die Transition beginnt - sie liefe hinter ihm, und solange sie laeuft, trifft
 * Chromium nur <html>: der erste Tipp im Dialog (Speichern) verpuffte. Gesehen
 * im document-guards-Handlauf R19 ("neue Serie bleibt sichtbar", beide
 * Varianten), nachgestellt mit Playwright: Speichern 3 von 3 Mal geschluckt. */
test('swapRegion: hinter einem offenen Dialog kein Wechsel per View Transition', async () => {
  const env = regionEnv({ modal: true });
  try {
    const { swapRegion } = await import('../public/utils/content-swap.js');
    let ran = 0;
    const { transition } = await swapRegion(env.host, () => { ran += 1; }, { direction: 1 });
    assert.equal(transition, false, 'ein Dialog liegt ueber der Region - keine Transition, die seine Tipps schluckt');
    assert.equal(env.log.filter((l) => l.startsWith('start')).length, 0, 'startViewTransition wird nicht gerufen');
    assert.equal(ran, 1, 'der Inhalt steht trotzdem');
    assert.equal(env.host.calls.length, 1, 'die Region tauscht per swapContent (sperrt keine Eingabe)');
    assert.equal(env.classes.has('page-swapping'), false, 'kein stehendes Chrome ohne Wechsel');
    assert.equal(env.listeners.length, 0, 'kein Tipp-Zuhoerer');
  } finally {
    env.restore();
  }
});

test('swapRegion CSS: vorwaerts schiebt herein, zurueck schiebt hinaus, reduzierte Bewegung blendet nur', () => {
  const rules = [...eachRule(css('layout.css'))];
  const top = rules.filter((r) => !r.at.length);
  const find = (sel) => top.find((r) => r.selector.replace(/\s+/g, ' ').trim() === sel);
  assert.match(find('html:active-view-transition-type(region-forward)::view-transition-new(region-swap)')?.body ?? '', /animation-name:\s*region-arrive/);
  assert.match(find('html:active-view-transition-type(region-back)::view-transition-old(region-swap)')?.body ?? '', /animation-name:\s*region-leave[\s\S]*z-index:\s*1/,
    'zurueck liegt die alte Ebene oben und schiebt sich hinaus');
  assert.match(find('::view-transition-group(region-swap)')?.body ?? '', /overflow:\s*clip/, 'nichts gleitet ueber die Region hinaus');
  assert.match(find('::view-transition-old(region-swap), ::view-transition-new(region-swap)')?.body ?? '', /mix-blend-mode:\s*normal/);
  assert.match(find('html:active-view-transition-type(region-forward, region-back, region-fade)::view-transition-old(root)')?.body ?? '', /display:\s*none/,
    'die Wurzel zeigt nur ihr lebendes Bild - keine eingefrorene Segment-Kapsel');
  const reduced = rules.filter((r) => r.at.some((a) => /prefers-reduced-motion:\s*reduce/.test(a)) && /region-swap/.test(r.selector));
  assert.equal(reduced.length, 2, 'reduzierte Bewegung: alte und neue Ebene');
  for (const r of reduced) assert.match(r.body, /animation-name:\s*region-fade-(in|out)/, `nur Blende: ${r.body}`);
  const keyframes = css('layout.css');
  assert.match(keyframes, /@keyframes region-fade-in \{\s*from \{ opacity: 0; \}/, 'die Blende hat keinen Versatz');
});

// R22 (S4): Der Hover der Buchung im Budget-Journal schaltet, er blendet nicht.
// Gemessen am 1280er Journal beim Mausrad-Scrollen mit dem Zeiger ueber der
// Liste: mit der 150-ms-Blende der Zeile 11-22 von 300 Frames ueber 33 ms,
// ohne sie 0. Am Zeiger traegt die Zeile deshalb keine Transition; am Finger
// bleibt der Press-Baustein unveraendert.
test('R22: die Buchungszeile traegt am Zeiger keine Hover-Blende', () => {
  const rules = [...eachRule(css('budget.css'))].filter((r) => r.at.some((a) => /\(hover:\s*hover\)/.test(a))
    && r.selector.split(',').some((s) => s.trim() === '.budget-entry.list-row'));
  assert.ok(rules.some((r) => /(?:^|;)\s*transition:\s*none/.test(r.body)),
    'unter @media (hover: hover) fehlt `.budget-entry.list-row { transition: none }` - jede Zeile unter dem Zeiger blendet beim Scrollen');
});

// R22 (S4, D8): DER DRUCKZUSTAND HAT ZWEI STUFEN. Vorher standen sechs
// Literale (0.92 FAB, 0.94 Zeilenaktion, 0.96 Reiter, 0.98 Knopf und Karte,
// 0.985 Suchfeld im Mehr-Blatt), und Chips, Segmente, Menueeintraege, Notiz-
// und Mahlzeitkarte quittierten den Druck gar nicht.
const PRESS_SCALE = { '--press-scale-sm': '0.95', '--press-scale-lg': '0.98' };
// [Datei, Selektor der :active-Regel (Anfang), Stufe]
const PRESSABLE = [
  ['filter-chip.css', '.filter-chip:active', 'sm'],
  ['panel.css', '.segmented__item:active', 'sm'],
  ['sub-tabs.css', '.sub-tab:active', 'sm'],
  ['layout.css', '.popover-menu__item:active', 'sm'],
  ['layout.css', '.btn--icon:active', 'sm'],
  ['layout.css', '.row-action:active', 'sm'],
  ['layout.css', '.page-fab:active', 'sm'],
  ['layout.css', '.btn:active', 'lg'],
  ['layout.css', '.card--interactive:active', 'lg'],
  ['panel.css', '.metric-card--tile:active', 'lg'],
  ['notes.css', '.note-card:active', 'lg'],
  ['meals.css', '.meal-card:active', 'lg'],
];

test('R22: die zwei Druckstufen stehen als Token in tokens.css', () => {
  const tokens = css('tokens.css');
  for (const [name, value] of Object.entries(PRESS_SCALE)) {
    assert.match(tokens, new RegExp(`${name}:\\s*${value.replace('.', '\\.')};`), `${name} fehlt oder traegt nicht ${value}`);
  }
});

test('R22: kein :active setzt eine Skala als Literal - nur ueber --press-scale-sm/-lg', () => {
  const offenders = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      if (!/:active(?!-view-transition)/.test(rule.selector)) continue;
      const transform = rule.body.match(/(?:^|;)\s*transform:\s*([^;]+)/)?.[1] ?? '';
      for (const m of transform.matchAll(/scale\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)) {
        if (!/^\s*var\(--press-scale-(?:sm|lg)\)\s*$/.test(m[1])) offenders.push(`${file}: ${rule.selector.replace(/\s+/g, ' ').slice(0, 80)} -> scale(${m[1]})`);
      }
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('R22: Chips, Segmente, Menueeintraege und Karten quittieren den Druck mit ihrer Stufe', () => {
  const failures = [];
  for (const [file, start, step] of PRESSABLE) {
    const rule = [...eachRule(css(file))].find((r) => r.at.length === 0
      && r.selector.split(',').some((s) => s.trim().startsWith(start)));
    if (!rule) { failures.push(`${file}: keine :active-Regel fuer ${start}`); continue; }
    if (!new RegExp(`transform:[^;]*scale\\(var\\(--press-scale-${step}\\)\\)`).test(rule.body)) {
      failures.push(`${file}: ${start} gibt nicht die Stufe ${step} nach`);
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

// R23 S11 (Critique G0 S-P3-3): Schimmer und Wisch-Hinweis standen als
// Literale in layout.css (1.5s, 800ms, 1200ms) - auch die Schleife traegt
// ihre Zeit aus tokens.css, wie der Spinner (--spin-period).
test('R23: Lade-Schimmer und Wisch-Hinweis lesen ihre Zeiten aus Tokens', () => {
  const layout = [...eachRule(css('layout.css'))];
  const shimmer = layout.filter((r) => /skeleton-shimmer/.test(r.body));
  const nudge = layout.filter((r) => /swipe-nudge/.test(r.body) && /animation:/.test(r.body));
  assert.ok(shimmer.length && nudge.length, 'beide Stellen gefunden');
  for (const r of [...shimmer, ...nudge]) {
    const anim = /animation:\s*([^;]+)/.exec(r.body)?.[1] ?? '';
    assert.doesNotMatch(anim, /(?<![\w.-])\d*\.?\d+m?s\b/, `${r.selector}: Literal-Zeit in "${anim}"`);
  }
  for (const name of ['--shimmer-period', '--hint-nudge', '--hint-delay']) {
    assert.match(css('tokens.css'), new RegExp(`${name}:\\s*\\d*\\.?\\d+m?s;`), `${name} fehlt in tokens.css`);
  }
});

// --------------------------------------------------------
// #1801: die Abdunklung des Dialog-Blatts folgt dem Zug
// --------------------------------------------------------

/**
 * DER GRUND IST EIN EIGENER KNOTEN UNTER DER TAFEL (#1801, Entscheidung Ulas
 * 26.10.). Das Overlay war Abdunklung UND Elternknoten der Tafel - seine
 * Deckkraft naehme die Tafel mit, deshalb blieb der Grund beim Ziehen voll.
 * Jetzt traegt `.modal-overlay__scrim` (erstes Kind des Dialogs, vor der Tafel)
 * Toenung und Blur, und seine Deckkraft folgt per `--sheet-pull` dem Finger
 * wie der Backdrop des Mehr-Blatts.
 */
test('Dialog-Blatt #1801: der Grund ist ein eigener Knoten unter der Tafel, seine Deckkraft folgt dem Zug', () => {
  const modal = stripComments(publicSource('components/modal.js'));
  assert.match(modal, /<dialog class="modal-overlay"[^>]*>\s*<div class="modal-overlay__scrim" aria-hidden="true"><\/div>\s*<div class="modal-panel/,
    'der Grund steht als erstes Kind VOR der Tafel - kein Pseudo-Element, nicht ihr Elternknoten');
  const wire = modal.slice(modal.indexOf('function _wireSheetSwipe('), modal.indexOf('function _awaitOverlayRemoval('));
  assert.match(wire, /dim: \(\) => [\s\S]{0,80}\.modal-overlay__scrim/, 'das Dialog-Blatt reicht seinen Grund an die Geste durch');

  const scrim = ruleBodies('layout.css', '.modal-overlay__scrim').join(';');
  assert.match(scrim, /opacity:\s*calc\(1 - var\(--sheet-pull, 0\)\)/, 'nur opacity folgt dem Zug - wie am Mehr-Blatt');
  assert.match(scrim, /pointer-events:\s*none/, 'ein Tipp daneben trifft weiter den Dialog (schliesst wie bisher)');
  assert.match(scrim, /backdrop-filter:\s*var\(--blur-xs\)/, 'der Grund traegt den Blur, nicht der Dialog');
  // Eine gefuellte Einblendung schluege die Deckkraft aus dem Zug.
  const enter = scrim.match(/animation:\s*([^;]+)/)?.[1] ?? '';
  assert.match(enter, /^modal-overlay-in\b/, 'der Grund blendet ein');
  assert.doesNotMatch(enter, /forwards|both/, 'ohne fill - sonst haelt die Einblendung opacity bei 1 fest');
  // Der Ausgang beginnt, wo der Zug den Grund liess: Keyframes ohne Start.
  const out = ruleBodies('layout.css', '.modal-overlay--closing > .modal-overlay__scrim').join(';');
  assert.match(out, /animation:\s*modal-scrim-out\b/);
  assert.doesNotMatch(keyframesBody('modal-scrim-out'), /from|0%/, 'kein Startwert - der Grund springt beim Loslassen nicht auf voll');

  // Der Dialog selbst blendet nie: Deckkraft unter 1 an einem Vorfahren macht
  // ihn zur Backdrop Root, und der Blur des Grunds saehe die Seite nicht mehr.
  for (const sel of ['dialog.modal-overlay', 'dialog.modal-overlay.modal-overlay--closing']) {
    assert.match(ruleBodies('layout.css', sel).join(';'), /animation:\s*none/, `${sel}: keine Blende am Elternknoten des Grunds`);
  }
  const reduced = stripComments(publicSource('components/modal.js'));
  const fade = reduced.slice(reduced.indexOf('function _fade('), reduced.indexOf('function _onCancel('));
  assert.match(fade, /\.modal-overlay__scrim/, 'unter reduzierter Bewegung blenden Grund und Tafel, nicht der Dialog');
  assert.match(fade, /\.modal-panel/);
  assert.doesNotMatch(fade, /overlay\.animate\(/, 'kein _fade auf dem ganzen Dialog');
  // ::backdrop traegt nichts mehr - sonst laege die Abdunklung doppelt.
  const backdrop = ruleBodies('layout.css', 'dialog.modal-overlay::backdrop').join(';');
  assert.match(backdrop, /background-color:\s*transparent/);
});

// --------------------------------------------------------
// #1802: Federn per linear(), das Blatt steigt ueber seine volle Hoehe
// --------------------------------------------------------

const easeStops = (value) => value.split(',').map((s) => s.trim().split(/\s+/)).map(([v, at]) => ({ v: parseFloat(v), at: at == null ? null : parseFloat(at) }));

test('Federn #1802: die Blattfeder ist kritisch gedaempft - linear() nur als @supports-Verfeinerung, sonst die Glasfeder von heute', () => {
  const rules = [...eachRule(css('tokens.css'))];
  const base = rules.find((r) => !r.at.length && /--ease-sheet:/.test(r.body))?.body ?? '';
  assert.match(base, /--ease-sheet:\s*var\(--ease-glass\);/, 'ohne linear() bleibt die Kurve von heute');
  assert.match(base, /--sheet-in:\s*var\(--duration-xl\) var\(--ease-sheet\);/, 'die Einfahrt liest die Blattfeder');
  const spring = rules.filter((r) => r.at.some((a) => /@supports \(transition-timing-function: linear\(0, 1\)\)/.test(a)) && /--ease-sheet:/.test(r.body));
  assert.equal(spring.length, 1, 'die Blattfeder steht genau einmal im @supports-Rahmen');
  const stops = easeStops(spring[0].body.match(/--ease-sheet:\s*linear\(([^)]*)\)/)?.[1] ?? '');
  assert.equal(stops[0].v, 0);
  assert.equal(stops.at(-1).v, 1);
  // Kritisch gedaempft: kein Ueberschwinger - die volle Hoehe flogt nicht ueber die Ruhelage.
  assert.ok(stops.every((s) => s.v <= 1), 'die Blattfeder schwingt ueber 1 - ueber die volle Hoehe waere das sichtbar');
  assert.ok(stops.every((s, i) => i === 0 || s.v >= stops[i - 1].v), 'monoton: das Blatt kehrt nie um');
  // Und sie kommt an: ab 75 % innerhalb von 1 % (die Reststrecke eines 740px-Blatts unter 8px).
  assert.ok(stops.filter((s) => s.at >= 75).every((s) => s.v >= 0.99), 'die Feder haengt am Ende');
});

test('Federn #1802: die Sidebar-Pille gleitet auf einer linear()-Feder mit dem Gipfel ihrer Bezier', () => {
  const rules = [...eachRule(css('tokens.css'))];
  const base = rules.find((r) => !r.at.length && /--ease-sidebar-glide:/.test(r.body))?.body ?? '';
  assert.match(base, /--ease-sidebar-glide:\s*cubic-bezier\(0\.28, 1\.25, 0\.36, 1\);/, 'der Rueckfall bleibt die Bezier');
  const spring = rules.filter((r) => r.at.some((a) => /@supports \(transition-timing-function: linear\(0, 1\)\)/.test(a)) && /--ease-sidebar-glide:/.test(r.body));
  assert.equal(spring.length, 1, 'die Feder der Pille steht nicht im @supports-Rahmen');
  assert.ok(rules.every((r) => !/--ease-[\w-]+:\s*linear\(/.test(r.body) || r.at.some((a) => /@supports/.test(a))),
    'eine linear()-Kurve ohne @supports macht in alten Browsern jede Transition ungueltig');
  const stops = easeStops(spring[0].body.match(/--ease-sidebar-glide:\s*linear\(([^)]*)\)/)?.[1] ?? '');
  assert.equal(stops[0].v, 0);
  assert.equal(stops.at(-1).v, 1);
  const peak = Math.max(...stops.map((s) => s.v));
  assert.ok(Math.abs(peak - 1.0204) <= 0.01, `Gipfel ${peak} - die Pille schoesse anders weit als ihre Bezier`);
  assert.ok(stops.filter((s) => s.at >= 60).every((s) => Math.abs(s.v - 1) <= 0.01), 'die Pille steht nach 60 % nicht');
});

test('Federn #1802: das Blatt steigt ueber seine volle Hoehe ohne Blende - nur mit linear(), nur ohne reduzierte Bewegung', () => {
  // Die Keyframes: der volle Weg aus `--sheet-rise`, keine Deckkraft.
  const rise = keyframesBody('sheet-rise') ?? '';
  assert.match(rise, /from\s*\{\s*transform:\s*translateY\(var\(--sheet-rise\)\);?\s*\}/, 'Start unter dem unteren Rand');
  assert.doesNotMatch(rise, /opacity/, 'das Blatt blendet nicht - es steigt');
  assert.match(css('tokens.css'), /--sheet-rise:\s*calc\(100% \+ [^;]+\);/, 'die volle Hoehe plus der Abstand zum Rand');

  const users = [];
  for (const file of allSheets) {
    for (const rule of eachRule(css(file))) {
      if (/(?:^|[;\s])animation\s*:\s*sheet-rise\b/.test(rule.body)) users.push({ file, ...rule });
    }
  }
  const sels = users.flatMap((u) => u.selector.split(',').map((sel) => sel.replace(/\s+/g, ' ').trim()));
  for (const want of ['.modal-panel:not(.modal-panel--closing)', 'dialog.dialog-surface:not(.dialog-surface--closing)', '.more-sheet[aria-hidden="false"]', '.search-overlay--visible']) {
    assert.ok(sels.includes(want), `${want}: steigt nicht ueber die volle Hoehe`);
  }
  for (const u of users) {
    const at = u.at.join(' ');
    assert.match(at, /@supports \(transition-timing-function: linear\(0, 1\)\)/, `${u.selector}: ohne linear() bekaeme ein alter Browser den Vollhub auf der Back-Out-Bezier`);
    assert.match(at, /prefers-reduced-motion: no-preference/, `${u.selector}: unter reduzierter Bewegung kein Weg`);
    assert.match(at, /max-width: 767px/, `${u.selector}: nur das Blatt am Telefon`);
    assert.match(u.body, /sheet-rise var\(--sheet-in\)/, `${u.selector}: aus dem Token-Paar`);
    // Die Transition-Blaetter: keine Blende in der Einfahrt.
    const transition = u.body.match(/(?:^|;)\s*transition\s*:\s*([^;]+)/)?.[1];
    if (transition) assert.doesNotMatch(transition, /(?:^|,)\s*opacity\b/, `${u.selector}: die Einfahrt blendet`);
  }
  // Der Rueckfall ist die Einfahrt von heute: 24px Hub (siehe oben), die
  // Glasfeder, die Blende - und der Ausgang bleibt der kurze Hub.
  assert.match(keyframesBody('glass-sheet-in'), /translateY\(24px\)/);
  assert.match(keyframesBody('sheet-out'), /translateY\(var\(--sheet-lift\)\)/);
});

test('easingToken reicht eine linear()-Kurve unveraendert durch', async () => {
  const restore = motionEnv();
  const value = 'linear(0, 0.4 13.75%, 0.91 40.25%, 1)';
  const prev = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => (name === '--ease-sheet' ? ` ${value} ` : '') });
  try {
    const { easingToken } = await import('../public/utils/ux.js');
    assert.equal(easingToken('--ease-sheet', 'ease-out'), value);
  } finally { globalThis.getComputedStyle = prev; restore(); }
});

// DW-P2-2 (PLAN p4): die Kacheln der Uebersicht liefen beim Ordnen auf der
// Glasfeder (`motionTiming` las --ease-glass) und schossen 35/53 px uebers
// Ziel. Die Feder gehoert dem Glas, das man greift - auf der Uebersicht nur
// dem Eintritt eines Blatts (--sheet-in, sheet.css); Inhalt, der sich ordnet,
// laeuft auf --ease-out. Gelesen wird der CODE, nicht die Kommentare, die
// den Befund erzaehlen.
test('DW-P2-2: dashboard.js liest keine Glasfeder - ausser dem Blatt-Eintritt', () => {
  const src = overviewBuildSource();
  const code = withoutCommentsKeepingLines(src);
  const offenders = code.split('\n')
    .map((line, i) => ({ line, at: i + 1 }))
    .filter(({ line }) => /--ease-glass|--transition-glass/.test(line));
  assert.deepEqual(offenders.map(({ at, line }) => `dashboard.js:${at}: ${line.trim()}`), [],
    'Feder auf Inhalt - die Kacheln gleiten auf --ease-out (playTileFlip, playGridShift)');
  // Und die Kacheln lesen ihre Kurve tatsaechlich aus --ease-out.
  // Abgespielt wird in startTileFlip (playTileFlip = messen + abspielen).
  const at = code.indexOf('function startTileFlip(');
  assert.ok(at > -1, 'startTileFlip nicht gefunden');
  const flip = code.slice(at, code.indexOf('\n}\n', at));
  assert.match(flip, /easingToken\('--ease-out'/, 'die Kacheln lesen --ease-out');
  assert.match(flip, /durationToken\('--duration-lg'/, 'die Kacheln laufen --duration-lg wie das Raster');
  assert.match(flip, /durationToken\('--duration-sm'/, 'unter reduzierter Bewegung blendet es in --duration-sm');
});

// DW-P3-12: Ablage und Kachelleisten standen beim Betreten des Anpassen-Modus
// im ersten Frame, waehrend das Raster glitt. Sie blenden per @starting-style
// ein - nur Deckkraft, Dauer und Kurve aus Tokens.
test('DW-P3-12: Ablage, Chips und Kachelleisten blenden per @starting-style ein', () => {
  const rules = [...eachRule(css('dashboard.css'))];
  // eachRule liest in @starting-style nicht hinein (wie die Guards darueber:
  // per Block). Je Block die Selektorliste seiner Regel mit opacity: 0.
  const starting = [...css('dashboard.css').matchAll(/@starting-style\s*\{\s*([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => /opacity:\s*0\s*;/.test(m[2]))
    .map((m) => m[1].split(',').map((sel) => sel.trim()));
  for (const sel of ['.widget-restore', '.widget-restore-chip-group', '.widget-restore__chips > .widget-restore-chip', '.widget-edit-controls']) {
    assert.ok(starting.some((list) => list.includes(sel)), `${sel}: kein @starting-style mit opacity 0`);
    const timed = rules.find((r) => !r.at.length && r.selector.split(',').map((s) => s.trim()).includes(sel)
      && /transition[^;]*opacity var\(--duration-md\) var\(--ease-out\)/.test(r.body));
    assert.ok(timed, `${sel}: blendet nicht in --duration-md auf --ease-out`);
  }
});

// R24 S12 (Critique G0-Shell-P3-7): die Seitenleiste klappte per 400 ms
// `width` + `margin-left` - der ganze Inhalt wurde in jedem Frame neu ausgelegt
// (gemessen 17 Breiten je Umschalten). Jetzt EIN Layout und eine View
// Transition: Namen nur waehrend des Wechsels, Bilder nicht gestaucht, Dauer
// und Kurve aus Tokens, reduzierte Bewegung ohne Transition.
test('R24 S12: die Seitenleiste klappt in einem Layout, die Kanten gleiten per View Transition', async () => {
  const css = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const appContent = rules.filter((r) => r.selector.split(',').some((x) => x.trim() === '.app-content'));
  assert.ok(appContent.length > 0);
  for (const r of appContent) assert.doesNotMatch(r.body, /transition:[^;]*margin/, 'kein Rand, der Frame fuer Frame laeuft');
  const gliding = (sel) => rules.find((r) => r.selector.trim() === sel)?.body ?? '';
  assert.match(gliding('html.sidebar-gliding .nav-sidebar'), /view-transition-name:\s*sidebar-panel/);
  assert.match(gliding('html.sidebar-gliding .nav-sidebar'), /transition:\s*none/, 'die Breite springt im neuen Bild');
  assert.match(gliding('html.sidebar-gliding #main-content'), /view-transition-name:\s*sidebar-content/);
  const group = rules.find((r) => /::view-transition-group\(sidebar-panel\)/.test(r.selector) && /animation-duration/.test(r.body))?.body ?? '';
  assert.match(group, /animation-duration:\s*var\(--duration-[a-z0-9]+\)/, 'Dauer aus Token');
  assert.match(group, /animation-timing-function:\s*var\(--ease-out\)/, 'Kurve aus Token');
  const images = rules.find((r) => /::view-transition-new\(sidebar-content\)/.test(r.selector))?.body ?? '';
  assert.match(images, /object-fit:\s*none/, 'nichts wird gestaucht');

  const { glideSidebar } = await import('../public/utils/sidebar-glide.js');
  const classes = new Set();
  const log = [];
  const doc = (reduce) => ({
    documentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } },
    defaultView: { matchMedia: () => ({ matches: reduce }) },
    visibilityState: 'visible',
    querySelector: () => ({ getClientRects: () => [1] }),
    startViewTransition: (update) => { log.push(`vt:${classes.has('sidebar-gliding')}`); update(); return { ready: Promise.resolve(), finished: Promise.resolve() }; },
  });
  await glideSidebar(() => log.push('apply'), { doc: doc(false) });
  assert.deepEqual(log, ['vt:true', 'apply'], 'die Namen stehen, bevor das alte Bild genommen wird');
  assert.equal(classes.has('sidebar-gliding'), false, 'und gehen danach');
  log.length = 0;
  await glideSidebar(() => log.push('apply'), { doc: doc(true) });
  assert.deepEqual(log, ['apply'], 'reduzierte Bewegung: der Wechsel steht');
});
