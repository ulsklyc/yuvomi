/**
 * Modul: Test - alte Browser auf den kritischen Pfaden (#1276).
 * Zweck: Zwei Zusagen an einen Browser, der aelter ist als die App. Anlass war
 *        ein Chromebook mit Chrome 91, auf dem der Hauptbereich nicht scrollte.
 *
 *        1. FENSTERHOEHE. `dvh`/`svh`/`lvh` kennt Chrome erst ab 108 (Safari ab
 *           15.4). Ein aelterer Browser verwirft jede Deklaration damit, und an
 *           diesen Deklarationen hing die Hoehe von Body und Shell: ohne sie
 *           waechst #main-content auf Inhaltshoehe, und nichts scrollt. Dialoge
 *           verloren ebenso ihre Hoehengrenze. Jede solche Deklaration braucht
 *           deshalb einen Rueckfall, der in einem alten Browser auch WIRKT.
 *        2. START. Was vor dem ersten Bild laeuft, darf kein `Object.hasOwn`
 *           rufen (Chrome erst ab 93): `pickLocale()` tat es, und jeder ohne
 *           gespeicherte Sprache landete auf der Fehlerseite des Routers.
 *           Seit #1369 dasselbe fuer jede API, die neuer ist als die
 *           dokumentierte Mindestversion (Liste STARTUP_FORBIDDEN).
 *        3. SYNTAX. Kein Modul der App traegt Syntax, die neuer ist als die
 *           Mindestversion - ein Syntaxfehler toetet die ganze Datei, im
 *           Startpfad also die App, sonst einen ganzen Bildschirm (#1369).
 *        4. GANZE BLOECKE. Kein Stylesheet nutzt ein Konstrukt, bei dem ein
 *           Browser an der Mindestversion einen ganzen Block verwirft
 *           (`@scope`, Nesting, Media-Bereichssyntax; `@layer` bis Phase 1a E) (#1369).
 *        5. POPOVER. Ohne Popover-API bleibt jedes Popover zu: reset.css reicht
 *           die UA-Regel `[popover] { display: none }` nach (#2107). Offen zeigt
 *           es sich mit dem Polyfill wie mit der API.
 *
 *        Teil 1, 5, 6 und 7 messen am gezeichneten Markup die Kaskade, wie sie
 *        ein alter Browser liest (`cssOf`).
 *
 * DIE MINDESTVERSION steht in docs/installation.md, Abschnitt "Browser
 * Support", in der Zeile "Starts, every screen opens, scrolls" - erst
 * gemessen am 21.09.2026 (#1369: Chrome 87, Firefox 79, Safari 14.1), seit
 * Phase 1a E (09.11.2026) die eine Matrix = `build.target` (Chrome 105,
 * Firefox 115, Safari/iOS 15.4). Mit der Anhebung fielen aus den Listen:
 * `Object.hasOwn`, `.at()`, `findLast`/`findLastIndex`, `structuredClone`,
 * `crypto.randomUUID`, private Klassenglieder und `@layer`. Von den
 * Rueckfaellen fuer die alte Grenze fiel pickLocale ohne Object.hasOwn (#2649:
 * ohne die API laesst browser-floor.js keinen Browser durch); formatUnit ohne
 * findLastIndex bleibt samt Programm-Test, weil die Probe Firefox 97 bis 103
 * durchlaesst und findLastIndex dort fehlt (Teil 2). Die Suite
 * liest sie dort und prueft jeden Eintrag ihrer Verbotslisten dagegen: ein
 * Eintrag, den die Mindestversion schon kann, ist ueberfluessig. Hebt jemand
 * die Mindestversion, meldet die Suite genau die Eintraege, die dann fallen.
 * Ausfuehren: npm run test:old-browser-fallbacks (braucht den Loader aus test-browser-loader.mjs)
 *
 * DIE ENTSCHEIDUNG (21.09.2026) lautet: alte Browser nur auf kritischen Pfaden
 * stuetzen. Diese Suite haelt genau diese Pfade und keinen weiteren - die
 * anderen `Object.hasOwn`-Stellen (Einstellungen, Notizen, Fasten ...) laufen
 * erst nach dem Start in einzelnen Seiten und bleiben bewusst stehen.
 *
 * WARUM DER vh-ZWILLING NICHT UEBERALL REICHT - GEMESSEN, NICHT GERATEN.
 * `height: 100vh; height: 100dvh` ist der uebliche Rueckfall: wer dvh nicht
 * kennt, verwirft die zweite Zeile beim Parsen und behaelt die erste. Das gilt
 * aber nur fuer eine Deklaration OHNE var() oder env(). Mit var() gilt die
 * Deklaration beim Parsen als gueltig, verdraengt den Zwilling in der Kaskade
 * und wird erst beim Berechnen ungueltig - dann faellt der Wert auf seinen
 * Anfangswert (`max-height: none`), nicht auf den Zwilling (in Chromium mit
 * einer unbekannten Einheit gemessen). So auch in der Kaskade unten (`lost`).
 *
 * DESHALB DREI ERLAUBTE FORMEN, und der Leser unterscheidet sie:
 *   - ohne var()/env(): der vh-Zwilling davor in derselben Regel, gleiche
 *     Eigenschaft, gleicher Wert bis auf die Einheit. Dazwischen darf nur
 *     dieselbe Eigenschaft ohne dvh-Einheit stehen - so steht
 *     `height: -webkit-fill-available` zwischen 100vh und 100dvh, das ein
 *     Chromium ohne dvh (an der Untergrenze Chrome 105 bis 107) den Containing
 *     Block fuellen laesst. Jede andere Deklaration dazwischen bricht die Kette;
 *   - mit var()/env(): gar keine dvh-Einheit, sondern `var(--viewport-height)`
 *     aus tokens.css (dort 100vh, in `@supports (height: 100dvh)` 100dvh);
 *   - innerhalb eines `@supports`, das die Einheit selbst abfragt: nichts, denn
 *     ein Browser ohne die Einheit sieht den Block gar nicht erst. Nur so darf
 *     eine Custom Property eine dvh-Einheit tragen - ihr Wert wird erst beim
 *     Einsetzen geprueft, ein Zwilling davor waere dort genauso wirkungslos.
 *
 * ZWEI LESER, EIN VERGLEICH. Die Deklarationen kommen aus `eachRule()`
 * (test/css-rules.js), nie aus einem eigenen Regel-Regex. Dessen bekannte
 * Grenze ist `@keyframes`: er ueberspringt es. Eine dvh-Einheit in einer
 * Animationsstufe waere also ungeprueft. Deshalb zaehlt ein zweiter, bewusst
 * anders gebauter Leser die Einheiten im blossen Text (ohne Kommentare und
 * At-Praeambeln), und beide Zahlen muessen gleich sein.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { register } from 'node:module';
import { posix } from 'node:path';
import { eachRule } from './css-rules.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml, px } from './css-cascade.js';
import { color, eachTheme } from './css-color.js';
import { freshCss, live, masters, nameOf, snapshot, within, withShell } from './drawn-app.js';
import { parseComplex, parseCompound } from './fake-dom.js';
import { PlainEvent, stage } from './overview-harness/stage.js';
import { composite, contrastRatio } from './text-contrast.js';
import { moduleSpecifiers, withoutHtmlComments } from './source-text.js';
import { formatUnit, pickLocale } from '../public/i18n.js';
import { appSources } from './app-sources.js';
import { packageFiles } from '../scripts/build/vite-plugins.ts';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from './read-source.js';
import { isStylePart } from '../scripts/build/css-parts.ts';

const REPO = new URL('../', import.meta.url);
const PUBLIC = new URL('../public/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, REPO), 'utf8');

/* ──────────────────────────────────────────────────────────────────────────
 * Teil 1: Fensterhoehe
 * ────────────────────────────────────────────────────────────────────────── */

// Die ganze Familie aus Chrome 108: dynamisch, klein, gross - Hoehe, Breite,
// min, max. Gross- und Kleinschreibung sind in CSS-Einheiten egal.
const UNIT = String.raw`(?:\d*\.)?\d+[dsl]v(?:h|w|min|max)\b`;
const countUnits = (text) => (text.match(new RegExp(UNIT, 'gi')) || []).length;
const hasUnit = (text) => new RegExp(UNIT, 'i').test(text);
const norm = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();
// Der Wert, den der Zwilling tragen muss: dieselbe Zahl in der alten Einheit.
const twinValue = (value) => value.replace(new RegExp(UNIT, 'gi'), (m) => m.replace(/[dsl](?=v)/i, ''));

/**
 * Deklarationen eines Regelrumpfs, getrennt an `;` ausserhalb von Strings und
 * Klammern - ein `;` in `url("data:...;base64,...")` trennt nichts.
 */
function declarations(body) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ';' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean).map((text) => {
    const colon = text.indexOf(':');
    return {
      text,
      property: (colon < 0 ? text : text.slice(0, colon)).trim().toLowerCase(),
      value: colon < 0 ? '' : text.slice(colon + 1).trim(),
    };
  });
}

// Ein `@supports`, das die Einheit selbst abfragt und nicht verneint: wer die
// Einheit nicht kennt, sieht den Block nicht, braucht also keinen Rueckfall.
const guardedBySupports = (at) => at.some(
  (preamble) => /^@supports\b/i.test(preamble) && !/\bnot\b/i.test(preamble) && hasUnit(preamble),
);

/**
 * Steht der vh-Zwilling vor der Deklaration an `index`? Rueckwaerts gelesen
 * darf dazwischen nur dieselbe Eigenschaft OHNE dvh-Einheit stehen - etwa
 * `-webkit-fill-available` fuer Chromium ohne dvh. Eine andere Eigenschaft
 * oder eine weitere dvh-Zeile beendet die Suche.
 */
function twinBefore(decls, index, property, expected) {
  for (let j = index - 1; j >= 0; j -= 1) {
    const candidate = decls[j];
    if (candidate.property !== property || hasUnit(candidate.text)) return false;
    if (norm(candidate.value) === norm(expected)) return true;
  }
  return false;
}

/**
 * Jede Deklaration mit einer dvh-Einheit, die in einem Browser ohne diese
 * Einheit keinen wirksamen Rueckfall hat. `seen` zaehlt die Einheiten, die der
 * Leser in Deklarationen gesehen hat - fuer den Abgleich mit dem Textleser.
 */
function viewportUnitFindings(css) {
  const findings = [];
  let seen = 0;
  for (const { selector, body, at } of eachRule(css)) {
    const decls = declarations(body);
    decls.forEach((decl, index) => {
      const units = countUnits(decl.text);
      if (!units) return;
      seen += units;
      if (guardedBySupports(at)) return;
      const where = { selector, at, declaration: decl.text };
      if (decl.property.startsWith('--')) {
        findings.push({ ...where, kind: 'custom-property' });
        return;
      }
      if (/\b(?:var|env)\s*\(/i.test(decl.value)) {
        findings.push({ ...where, kind: 'computed-time' });
        return;
      }
      const expected = twinValue(decl.value);
      if (!twinBefore(decls, index, decl.property, expected)) {
        findings.push({ ...where, kind: 'twin-missing', expected: `${decl.property}: ${expected}` });
      }
    });
  }
  return { findings, seen };
}

// Der zweite Leser: blosser Text ohne Kommentare und ohne At-Praeambeln (die
// Bedingung von `@supports (height: 100dvh)` ist keine Deklaration).
const unitsInText = (css) => countUnits(
  css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@[a-z-]+[^{};]*[{;]/gi, ''),
);

const HINTS = {
  'twin-missing': 'vh-Zwilling davor fehlt (dazwischen darf nur dieselbe Eigenschaft ohne dvh stehen)',
  'computed-time': 'traegt var()/env() - ein vh-Zwilling davor hilft hier NICHT, der Wert faellt '
    + 'beim Berechnen auf seinen Anfangswert; var(--viewport-height) nehmen',
  'custom-property': 'Custom Property - ihr Wert wird erst beim Einsetzen geprueft; die Weiche '
    + 'gehoert in ein @supports, das die Einheit abfragt (wie --viewport-height in tokens.css)',
};

/**
 * Bewusst ohne Rueckfall. Jede Ausnahme nennt ihren Grund und wird an beiden
 * Enden geprueft: der Verstoss muss noch bestehen (sonst ist sie ueberfluessig)
 * und der Anlass auch (sonst gehoert der Rueckfall hinein).
 */
// Leer seit #2183. Hier stand `.wall { min-height: 100dvh }` (Wand-Modus):
// ohne dvh war die Wand so hoch wie ihr Inhalt, und auf einem Wandrahmen mit
// WebView 106 sass der Fuss mitten im Bild. Die Wand nimmt ihre Hoehe jetzt
// von der Shell (eigener Test unten), eine Viewport-Einheit braucht sie nicht.
const EXCEPTIONS = [];
const isException = (file, finding) => EXCEPTIONS.some((ex) => ex.file === file
  && ex.selector === finding.selector && norm(ex.declaration) === norm(finding.declaration));

// Jedes Stylesheet der App, nicht nur public/styles/ - ein neues unter
// public/settings/ oder daneben soll nicht ungesehen bleiben. Vendor-Code ist
// fremd und wird nicht angefasst.
function appStylesheets() {
  return readdirSync(PUBLIC, { recursive: true })
    .map((entry) => String(entry).split('\\').join('/'))
    .filter((entry) => entry.endsWith('.css') && !entry.startsWith('vendor/') && !isStylePart(entry))
    .sort()
    .map((entry) => `public/${entry}`);
}

test('Leser: erkennt fehlende, falsche und wirkungslose Rueckfaelle (erfundene Faelle)', () => {
  const kinds = (css) => viewportUnitFindings(css).findings.map((f) => f.kind);

  // Richtig: Zwilling davor, auch in anderer Schreibweise und Familie.
  assert.deepEqual(kinds('.a { height: 100vh; height: 100dvh; }'), []);
  assert.deepEqual(kinds('.a { width: 50vw; width: 50DVW }'), []);
  assert.deepEqual(kinds('.a { max-height: min(88vh, 90vh); max-height: min(88svh, 90lvh); }'), []);
  assert.deepEqual(kinds('@supports (height: 100dvh) { :root { --h: 100dvh; } }'), []);
  assert.deepEqual(kinds('@media (min-width: 1px) { @supports (height: 1svh) { .a { height: calc(100svh - var(--x)); } } }'), []);
  // Ein `;` in einem String trennt keine Deklaration.
  assert.deepEqual(kinds('.a { height: 100vh; height: 100dvh; background: url("data:a;b") }'), []);
  // Zwischen Zwilling und dvh-Zeile: dieselbe Eigenschaft ohne dvh - die iOS-Kette.
  assert.deepEqual(kinds('.a { height: 100vh; height: -webkit-fill-available; height: 100dvh; }'), []);
  assert.deepEqual(kinds('.a { height: 100vh; height: -webkit-fill-available; height: stretch; height: 100dvh }'), []);

  // Falsch: kein Zwilling, fremde Deklaration dazwischen, anderer Wert, andere Eigenschaft.
  assert.deepEqual(kinds('.a { height: 100dvh }'), ['twin-missing']);
  assert.deepEqual(kinds('.a { height: 100vh; color: red; height: 100dvh; }'), ['twin-missing']);
  assert.deepEqual(kinds('.a { height: 50vh; height: 100dvh; }'), ['twin-missing']);
  assert.deepEqual(kinds('.a { min-height: 100vh; height: 100dvh; }'), ['twin-missing']);
  assert.deepEqual(kinds('.a { background: url("x;y"); height: 100dvh; }'), ['twin-missing']);
  // fill-available allein ist kein Zwilling, und eine dvh-Zeile dazwischen
  // beendet die Suche: dann fehlt beiden der eigene Zwilling.
  assert.deepEqual(kinds('.a { height: -webkit-fill-available; height: 100dvh; }'), ['twin-missing']);
  assert.deepEqual(kinds('.a { height: 100vh; height: 50svh; height: 100dvh; }'), ['twin-missing', 'twin-missing']);
  assert.deepEqual(kinds('.a { height: 100vh; width: 10px; height: -webkit-fill-available; height: 100dvh; }'), ['twin-missing']);
  assert.deepEqual(kinds('@media (min-width: 768px) { .a { max-height: 100svh; } }'), ['twin-missing']);

  // Wirkungslos: der Zwilling steht da, und trotzdem faellt der Wert auf none.
  assert.deepEqual(kinds('.a { max-height: calc(100vh - var(--x)); max-height: calc(100dvh - var(--x)); }'), ['computed-time']);
  assert.deepEqual(kinds('.a { max-height: calc(100dvh - env(safe-area-inset-top)); }'), ['computed-time']);
  assert.deepEqual(kinds(':root { --h: 100vh; --h: 100dvh; }'), ['custom-property']);
  assert.deepEqual(kinds('@supports not (height: 100dvh) { .a { height: 100dvh } }'), ['twin-missing']);

  // Der Zwilling-Vorschlag nennt die richtige Zeile.
  assert.equal(viewportUnitFindings('.a { max-height: min(88dvh, 50px) }').findings[0].expected,
    'max-height: min(88vh, 50px)');
});

test('Textleser: sieht, was eachRule() ueberspringt (erfundene Faelle)', () => {
  // Kommentare und die Bedingung von @supports zaehlen nicht.
  const plain = '/* 100dvh */ @supports (height: 100dvh) { .a { height: 100vh; height: 100dvh; } }';
  assert.equal(unitsInText(plain), 1);
  assert.equal(viewportUnitFindings(plain).seen, 1);
  // @keyframes: eachRule() ueberspringt es, der Textleser nicht - der Abgleich
  // der beiden Zahlen ist genau fuer diesen Fall da.
  const keyframes = '@keyframes slide { to { transform: translateY(100dvh); } }';
  assert.equal(unitsInText(keyframes), 1);
  assert.equal(viewportUnitFindings(keyframes).seen, 0);
});

test('jede dvh-Deklaration in den Stylesheets hat einen Rueckfall, der in Chrome 105 wirkt (#1276)', () => {
  const files = appStylesheets();
  const offenders = [];
  const matchedExceptions = new Set();
  let rules = 0;
  let seen = 0;
  let inText = 0;

  for (const file of files) {
    const css = read(file);
    rules += [...eachRule(css)].length;
    const result = viewportUnitFindings(css);
    seen += result.seen;
    inText += unitsInText(css);
    for (const finding of result.findings) {
      if (isException(file, finding)) {
        matchedExceptions.add(EXCEPTIONS.find((ex) => ex.file === file && ex.selector === finding.selector));
        continue;
      }
      const context = finding.at.length ? `${finding.at.join(' > ')} > ` : '';
      offenders.push(`${file}: ${context}${finding.selector} { ${finding.declaration} } - ${HINTS[finding.kind]}`
        + (finding.expected ? ` (\`${finding.expected};\` davor)` : ''));
    }
  }

  // Reichweiten-Nachweis: der Regelscanner greift, und die beiden Leser sehen
  // dieselben Einheiten.
  assert.ok(files.includes('public/styles/layout.css') && files.includes('public/styles/tokens.css'),
    `Stylesheet-Suche greift nicht: ${files.join(', ')}`);
  assert.ok(rules >= 2000, `Reichweiten-Nachweis: nur ${rules} Regeln gelesen - greift eachRule() noch?`);
  assert.ok(seen > 0, 'Reichweiten-Nachweis: keine einzige dvh-Einheit gelesen - greift der Leser noch?');
  assert.equal(seen, inText,
    `Der Deklarationsleser sah ${seen} dvh-Einheiten, der Textleser ${inText}. Die Differenz steht an `
    + 'einer Stelle, die eachRule() nicht liefert (z.B. @keyframes) - dort prueft dieser Guard nichts.');

  assert.deepEqual(offenders, [],
    'Ein Browser ohne dvh (an der Untergrenze Chrome 105 bis 107) verwirft diese Deklarationen, und der '
    + 'Rueckfall fehlt oder wirkt nicht:\n' + offenders.join('\n'));

  const stale = EXCEPTIONS.filter((ex) => !matchedExceptions.has(ex));
  assert.deepEqual(stale.map((ex) => `${ex.file}: ${ex.selector} { ${ex.declaration} }`), [],
    'Diese Ausnahme trifft keinen Verstoss mehr - aus EXCEPTIONS streichen');
});

/**
 * EIN ALTER BROWSER ALS KASKADE. Er verwirft beim Lesen eine Deklaration, deren Wert er nicht
 * kennt, und eine Regel, in deren Selektorliste ein unbekannter Selektor steht; `@supports`
 * beantwortet er nach dem, was er kann. Eine Deklaration mit var()/env() behaelt er dagegen: sie
 * gewinnt und wird erst beim Berechnen ungueltig - `lost()` sagt, ob das geschehen ist. Ebenso eine
 * Custom Property. Grenze: die Langform einer so verlorenen Kurzform liest sich noch heil.
 * @typedef {{ dvh: boolean, fill: boolean, popover: boolean, mix: boolean, translate: boolean }} Knows
 */
const EVERYTHING = { dvh: true, fill: true, popover: true, mix: true, translate: true };
const NO_DVH = { ...EVERYTHING, dvh: false };
const NO_POPOVER = { ...EVERYTHING, popover: false };
const NO_MIX = { ...EVERYTHING, mix: false };
const OPEN_PSEUDO = /(?<!\\):popover-open\b/;

/** @type {Map<string, ReturnType<typeof freshCss>>} */
const browsers = new Map();
/** Die Kaskade der Shell samt dem Seitenblatt `own`, gelesen von diesem Browser. @param {Knows} knows @param {string} [own] */
function cssOf(knows, own = '') {
  const key = `${own}|${JSON.stringify(knows)}`;
  let css = browsers.get(key);
  if (!css) {
    css = freshCss(own);
    const drops = (/** @type {string} */ value) => !/\b(?:var|env)\s*\(/i.test(value)
      && ((!knows.dvh && hasUnit(value)) || (!knows.mix && /color-mix\(/i.test(value)) || (!knows.fill && /-webkit-fill-available/.test(value)));
    for (const rule of css.rules) rule.decls = rule.decls.filter((d) => d.prop.startsWith('--') || !drops(d.value));
    if (!knows.popover) css.rules.splice(0, css.rules.length, ...css.rules.filter((r) => !r.selectors.some((s) => OPEN_PSEUDO.test(s))));
    browsers.set(key, css);
  }
  return css;
}

/** Je Browser EINE Funktion: die Kaskade merkt sich ihre Antworten an ihr. @type {Map<Knows, (condition: string) => boolean>} */
const supports = new Map();
/** `base` in diesem Browser. @param {Knows} knows @param {typeof DESKTOP} [base] */
function envOf(knows, base = DESKTOP) {
  if (!supports.has(knows)) {
    supports.set(knows, (condition) => (hasUnit(condition) ? knows.dvh
      : /:popover-open/.test(condition) ? knows.popover
        : /color-mix\(/.test(condition) ? knows.mix
          : /translate:/.test(condition) ? knows.translate : true));
  }
  return { ...base, supports: supports.get(knows) };
}

/** Faellt der Wert in diesem Browser beim Berechnen auf seinen Anfangswert? @param {Knows} knows @param {string | null} value */
const lost = (knows, value) => value != null && ((!knows.dvh && hasUnit(value)) || (!knows.mix && /color-mix\(/i.test(value)));

/**
 * Was in diesem Browser am Element gilt; `null`, wo nichts oder nur Ungueltiges steht.
 * @param {Knows} knows @param {string} own @param {any} el @param {string} prop
 * @param {{ base?: any, state?: any, pseudo?: string }} [query]
 */
function shown(knows, own, el, prop, { base = DESKTOP, state = live(), pseudo } = {}) {
  const css = cssOf(knows, own);
  const value = css.value(el, prop, { env: within(css, envOf(knows, base), base.containers), state, pseudo });
  return lost(knows, value) ? null : value;
}

/**
 * Die Hoehe von body und .app-shell je Browser (Review zu #1371): 100dvh, wo dvh bekannt ist;
 * -webkit-fill-available, wo nur das bekannt ist (an der Untergrenze Chrome 105 bis 107) - dort waere
 * 100vh die GROSSE Hoehe bei eingefahrener Adressleiste, und die untere Navigation laege unter der
 * Leiste; 100vh, wo keins von beiden bekannt ist (der letzte Halt). An beiden Stellen, weil
 * fill-available sich am Containing Block misst.
 */
test('body und .app-shell sind in jedem Browser so hoch wie das Fenster, das er kennt', async () => {
  await withShell({ width: 390 }, ({ doc, app }) => {
    for (const [name, knows, height] of /** @type {[string, Knows, string][]} */ ([
      ['mit dvh', EVERYTHING, '100dvh'], ['ohne dvh', NO_DVH, '-webkit-fill-available'],
      ['ohne dvh und fill-available', { ...NO_DVH, fill: false }, '100vh'],
    ])) {
      for (const el of [doc.body, app]) assert.equal(shown(knows, '', el, 'height', { base: PHONE }), height, `${name}: ${nameOf(el)}`);
      assert.equal(shown(knows, '', app, '--viewport-height', { base: PHONE }), knows.dvh ? '100dvh' : '100vh', `${name}: --viewport-height`);
    }
  });
});

test('die Ausnahmen haben ihren Anlass noch', () => {
  const lapsed = EXCEPTIONS.filter((ex) => !ex.stillValid());
  assert.deepEqual(lapsed.map((ex) => `${ex.file}: ${ex.selector} - ${ex.reason}`), [],
    'Der Grund dieser Ausnahme besteht nicht mehr - den Rueckfall ergaenzen und sie streichen');
});

/**
 * DIE INSTALLIERTE APP FUELLT DAS FENSTER (#2417, #2390). Wie hoch das Fenster
 * einer vom Home-Bildschirm gestarteten Web-App ist, haengt am Statusleisten-
 * Stil in index.html:
 *
 * - `black-translucent`: die Seite liegt UNTER der Statusleiste. iOS 27 meldet
 *   dort ein `100dvh`, dem genau der obere Inset fehlt (812 statt 874 auf einem
 *   iPhone 17, gemessen im Simulator); Shell und Tab-Leiste enden um so viel
 *   ueber dem Rand. `100lvh` ist dann die volle Fensterhoehe.
 * - `default`: iOS zeichnet die Statusleiste als eigene, deckende Flaeche in
 *   der `theme-color`, und das Fenster der Seite beginnt DARUNTER. `100dvh` ist
 *   genau dieses Fenster; `100lvh` meldet weiter die volle Bildschirmhoehe, die
 *   App wird um die Hoehe der Statusleiste zu hoch und die Tab-Leiste rutscht
 *   unter den Rand (gemessen im Simulator, iPhone 17 Pro, iOS 27, 01.12.2026).
 *
 * Der Fall liest deshalb den Stil und misst, was im Standalone gilt: bei `black-translucent` die
 * volle Hoehe `100lvh`, bei jedem anderen Stil dieselbe Hoehe wie im Browser-Tab.
 */
test('die installierte App rechnet ihre Hoehe passend zur Statusleiste (#2417, #2390)', async () => {
  const index = parseHtml(read('public/index.html'));
  const style = elementOf(index, 'meta[name="apple-mobile-web-app-status-bar-style"]').getAttribute('content');
  const mode = (/** @type {string} */ display) => ({ ...PHONE, media: { ...PHONE.media, 'display-mode': display } });
  await withShell({ width: 390 }, ({ doc, app }) => {
    const measured = [[app, '--viewport-height'], [doc.body, 'height'], [app, 'height'], [elementOf(index, '.app-loading'), 'min-height']];
    for (const [el, prop] of /** @type {[any, string][]} */ (measured)) {
      const tab = shown(EVERYTHING, '', el, prop, { base: mode('browser') });
      assert.ok(tab, `Reichweite: ${nameOf(el)} traegt ${prop}`);
      assert.equal(shown(EVERYTHING, '', el, prop, { base: mode('standalone') }), style === 'black-translucent' ? '100lvh' : tab,
        `status-bar-style "${style}": ${prop} an ${nameOf(el)}`);
    }
  });
});

/* ──────────────────────────────────────────────────────────────────────────
 * Teil 2: der Start bis zum ersten Bild
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Statische Importe einer Quelle, als Specifier. Jede Schreibweise, die der
 * Browser laedt: benannt, Standard, Namensraum, Seiteneffekt, Re-Export, ueber
 * mehrere Zeilen, mit einfachen UND doppelten Anfuehrungszeichen (die
 * Einstellungsseite fuer Dokumentenspeicher nutzt doppelte). Dynamisches
 * `import()` bleibt draussen - es laeuft erst, wenn der Code es ruft.
 *
 * Der Leser ist `moduleSpecifiers()` aus source-text.js - derselbe, mit dem
 * test-sw-precache.js den Modulgraph liest. Dort kannte eine eigene Kopie nur
 * einfache Anfuehrungszeichen und sah documents-storage.ts als importfrei.
 * HTML-Kommentare schneidet `withoutHtmlComments()` von dort; ein Kommentar,
 * der nicht geschlossen wird, gilt wie im Browser bis zum Dateiende.
 */
const staticImports = (source) => moduleSpecifiers(source).static;

/** Die `<script>`-Tags eines HTML-Dokuments, ohne die auskommentierten. */
function scriptEntries(html) {
  const tags = [...withoutHtmlComments(html).matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
  return tags.map((tag) => ({
    path: tag.match(/\bsrc=["']([^"']+)["']/i)?.[1],
    module: /\btype=["']module["']/i.test(tag),
  }));
}

const { dependencies, devDependencies } = JSON.parse(read('package.json'));
const DEPENDENCIES = { ...dependencies, ...devDependencies };

/**
 * Die Datei eines Pakets, die der Build fuer einen nackten Specifier nimmt: der
 * `exports`-Eintrag des Pakets fuer den Browser, ohne die Entwicklungsfassung.
 * `null` fuer alles, was package.json nicht nennt (gebuendelter Fremdcode steht
 * dort unter devDependencies) oder das
 * Paket nicht freigibt - das bleibt ein unaufgeloester Rest.
 * @param {string} spec
 * @returns {string | null}
 */
function packageFile(spec) {
  const [, name, sub] = spec.match(/^((?:@[^/]+\/)?[^/]+)(?:\/(.+))?$/) ?? [];
  if (!name || !Object.hasOwn(DEPENDENCIES, name)) return null;
  const entry = JSON.parse(read(`node_modules/${name}/package.json`)).exports?.[sub ? `./${sub}` : '.'];
  const target = typeof entry === 'string' ? entry : entry?.browser?.default ?? entry?.default;
  return typeof target === 'string' ? posix.join('/node_modules', name, target) : null;
}

/** Was der Build aus einem Paket kopiert (das Icon-Buendel), liegt nicht unter public/. */
const PACKAGE_FILES = packageFiles(fileURLToPath(REPO));
/**
 * Wo ein Pfad des Startgraphen auf der Platte liegt: unter public/ oder in einem Paket.
 * @param {string} path
 */
const startupUrl = (path) => {
  const packageFile = PACKAGE_FILES.get(path.slice(1));
  return packageFile ? pathToFileURL(packageFile) : new URL(path.replace(/^\//, ''), path.startsWith('/node_modules/') ? REPO : PUBLIC);
};

/**
 * Was vor dem ersten Bild laeuft: jedes Skript aus index.html (klassisch und als
 * Modul) und transitiv alles, was die Module statisch importieren. modulepreload
 * zaehlt nicht - es laedt, fuehrt aber nichts aus. Fremdcode aus einem Paket
 * gehoert dazu (lit-html, seit der Datepicker damit zeichnet): er laeuft auf
 * demselben alten Browser.
 */
function startupFiles() {
  const entries = scriptEntries(read('public/index.html'));
  const files = new Map();
  const unresolved = [];
  const queue = [];
  for (const entry of entries) {
    if (!entry.path) { unresolved.push('<script> ohne src - Inline-Code wird hier nicht gelesen'); continue; }
    files.set(entry.path, entry.path.startsWith('/vendor/') ? 'vendor' : 'index.html');
    if (entry.module) queue.push(entry.path);
  }
  while (queue.length) {
    const current = queue.shift();
    const file = startupUrl(current);
    if (!existsSync(file)) { unresolved.push(`${current} existiert nicht`); continue; }
    for (const spec of staticImports(readFileSync(file, 'utf8'))) {
      const bare = !spec.startsWith('/') && !spec.startsWith('.');
      const dep = bare ? packageFile(spec) : posix.resolve(posix.dirname(current), spec);
      if (!dep) { unresolved.push(`${current}: nackter Specifier '${spec}'`); continue; }
      if (files.has(dep)) continue;
      files.set(dep, current);
      queue.push(dep);
    }
  }
  return { files, unresolved };
}

/* ──────────────────────────────────────────────────────────────────────────
 * Die dokumentierte Mindestversion
 * ────────────────────────────────────────────────────────────────────────── */

const ENGINES = ['chrome', 'firefox', 'safari'];
const ENGINE_NAMES = { chrome: 'Chrome', firefox: 'Firefox', safari: 'Safari' };
// "14.1" -> [14, 1]; verglichen wird Stelle fuer Stelle, nicht als Dezimalzahl
// (15.10 ist neuer als 15.4).
const parseVersion = (text) => String(text).trim().split('.').map(Number);
const newer = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
};
const describeSince = (since) => ENGINES.map((e) => `${ENGINE_NAMES[e]} ${since[e]}`).join(', ');

/**
 * Die Zeile der Tabelle in docs/installation.md ("Starts, every screen
 * opens, scrolls"): Chrome, Firefox, Safari (macOS), iOS. Gelesen und nicht
 * abgeschrieben - sonst stuende dieselbe Zahl an zwei Stellen, und nur eine
 * davon waere die gepruefte.
 */
function documentedFloor(markdown) {
  const row = markdown.split('\n').find((line) => /^\|\s*\*\*Starts, every screen opens, scrolls\*\*\s*\|/.test(line));
  if (!row) return null;
  const cells = row.split('|').slice(2, 6).map((cell) => cell.trim());
  if (cells.length !== 4 || !cells.every((cell) => /^\d+(?:\.\d+)?$/.test(cell))) return null;
  return { chrome: cells[0], firefox: cells[1], safari: cells[2], ios: cells[3] };
}

const FLOOR = documentedFloor(read('docs/installation.md'));

// Ein Eintrag einer Verbotsliste ist nur dann sinnvoll, wenn mindestens eine
// Engine an der Mindestversion ihn NICHT kann.
const aboveFloor = (since) => ENGINES.some((e) => newer(parseVersion(since[e]), parseVersion(FLOOR[e])));

test('die Mindestversion steht lesbar in docs/installation.md', () => {
  assert.ok(FLOOR, 'docs/installation.md: keine Zeile "| **Starts, every screen opens, scrolls** | <Chrome> | '
    + '<Firefox> | <Safari> | <iOS> |" - die Verbotslisten dieser Suite messen gegen genau diese Zeile');
  assert.equal(documentedFloor('| **Starts, every screen opens, scrolls** | 87 | 79 | 14.1 | 14.5 |').safari, '14.1');
  assert.equal(documentedFloor('| **Starts, every screen opens, scrolls** | 87 | 79 | 14.1 |'), null);
  assert.ok(newer(parseVersion('15.10'), parseVersion('15.4')) && !newer(parseVersion('14.1'), parseVersion('14.1')));
});

/* ──────────────────────────────────────────────────────────────────────────
 * Teil 2 (Fortsetzung): APIs auf dem Startpfad
 * ────────────────────────────────────────────────────────────────────────── */

// APIs, die neuer sind als die Mindestversion und die man leicht hinschreibt.
// Versionen aus MDN browser-compat-data 8.1.2 (#1369). Seit der Anhebung auf
// 105/115/15.4 (Phase 1a E) gestrichen, weil die Grenze sie kann: Object.hasOwn,
// .at(), findLast/findLastIndex, structuredClone, crypto.randomUUID. Eine Liste von Hand und
// keine vollstaendige Pruefung: sie haelt die haeufigen Griffe fest, nicht
// jede denkbare API.
const STARTUP_FORBIDDEN = [
  {
    api: 'Array.prototype.toSorted / toReversed / toSpliced',
    since: { chrome: '110', firefox: '115', safari: '16' },
    instead: '[...list].sort() usw.',
    patterns: [/\.\s*to(?:Sorted|Reversed|Spliced)\s*\(/],
  },
  {
    api: 'Object.groupBy / Map.groupBy',
    since: { chrome: '117', firefox: '119', safari: '17.4' },
    instead: 'reduce() in ein Objekt oder eine Map',
    patterns: [/\b(?:Object|Map)\s*\.\s*groupBy\b/],
  },
  {
    api: 'Promise.withResolvers',
    since: { chrome: '119', firefox: '121', safari: '17.4' },
    instead: 'new Promise((resolve, reject) => ...)',
    patterns: [/\bPromise\s*\.\s*withResolvers\b/],
  },
  {
    api: 'AbortSignal.timeout',
    since: { chrome: '124', firefox: '100', safari: '16' },
    instead: 'AbortController plus setTimeout',
    patterns: [/\bAbortSignal\s*\.\s*timeout\b/],
  },
  {
    api: 'AbortSignal.any',
    since: { chrome: '116', firefox: '124', safari: '17.4' },
    instead: 'ein eigener AbortController, der auf beide Signale hoert',
    patterns: [/\bAbortSignal\s*\.\s*any\b/],
  },
  {
    api: 'Array.fromAsync',
    since: { chrome: '121', firefox: '115', safari: '16.4' },
    instead: 'for await in ein Array',
    patterns: [/\bArray\s*\.\s*fromAsync\b/],
  },
];

/**
 * Treffer im Startpfad, die bewusst stehen bleiben. Jede Ausnahme wird an
 * beiden Enden geprueft: der Treffer muss noch da sein, und ihr Grund auch.
 */
const STARTUP_EXCEPTIONS = [
  // Leer seit dem Fix zu formatUnit(): dessen findLastIndex war die einzige
  // Ausnahme und ist eine Schleife geworden. Eine neue braucht `path`, `api`,
  // die EINE `line`, einen `reason` und ein `stillValid`, das den Grund prueft.
];

// Zeilen, die Code sind: Kommentarzeilen zaehlen nicht, ein Hinweis wie "statt
// Object.hasOwn" darf den Guard nicht rot machen.
const codeLines = (source) => source.split('\n')
  .map((line, index) => ({ line, number: index + 1 }))
  .filter(({ line }) => !/^\s*(?:\/\/|\/\*|\*)/.test(line));

function forbiddenCalls(source) {
  const hits = [];
  for (const { line, number } of codeLines(source)) {
    for (const rule of STARTUP_FORBIDDEN) {
      if (rule.patterns.some((pattern) => pattern.test(line))) hits.push({ rule, number, line: line.trim() });
    }
  }
  return hits;
}

test('Leser: statische Importe in jeder Schreibweise, dynamische nicht (erfundene Faelle)', () => {
  const source = [
    "import { a } from '/a.js';",
    'import b from "./b.js";',
    "import * as c from '../c.js';",
    "import '/side-effect.js';",
    'import d, {',
    '  e,',
    '  f as g,',
    "} from '/multi.js';",
    "export * from './re.js';",
    'export { h } from "/re2.js";',
    "const lazy = await import('/lazy.js');",
    "// import x from '/commented.js';",
    "export const label = 'from';",
    'export function f() { return import.meta.url; }',
  ].join('\n');
  assert.deepEqual(staticImports(source),
    ['/a.js', './b.js', '../c.js', '/side-effect.js', '/multi.js', './re.js', '/re2.js']);
});

test('Leser: auskommentierte Skripte zaehlen nicht, auch hinter einem offenen Kommentar (erfundene Faelle)', () => {
  const html = [
    '<script src="/classic.js"></script>',
    '<!-- <script src="/commented.js"></script> -->',
    '<script type="module" src="/module.js"></script>',
    '<!-- <!-- verschachtelt --> <script src="/after-first-close.js"></script>',
    '<!-- nie geschlossen',
    '<script type="module" src="/after-open-comment.js"></script>',
  ].join('\n');
  assert.deepEqual(scriptEntries(html), [
    { path: '/classic.js', module: false },
    { path: '/module.js', module: true },
    // Ein Kommentar endet am ERSTEN `-->`, wie im Browser.
    { path: '/after-first-close.js', module: false },
  ]);
});

test('Leser: findet die neueren APIs, nicht ihre aelteren Namensvettern (erfundene Faelle)', () => {
  const apis = (source) => forbiddenCalls(source).map((hit) => hit.rule.api);
  assert.deepEqual(apis('const s = list.toSorted();'), ['Array.prototype.toSorted / toReversed / toSpliced']);
  assert.deepEqual(apis('const g = Object.groupBy(xs, f);'), ['Object.groupBy / Map.groupBy']);
  assert.deepEqual(apis('const { promise } = Promise.withResolvers();'), ['Promise.withResolvers']);
  assert.deepEqual(apis('fetch(u, { signal: AbortSignal.timeout(5000) });'), ['AbortSignal.timeout']);
  assert.deepEqual(apis('const s = AbortSignal.any([a, b]);'), ['AbortSignal.any']);
  assert.deepEqual(apis('const xs = await Array.fromAsync(it);'), ['Array.fromAsync']);
  // Die aelteren Nachbarn bleiben erlaubt, und was die Grenze seit 105/115/15.4
  // kann, ebenso.
  assert.deepEqual(apis([
    'if (Object.hasOwn(o, k)) {} const last = parts.at(-1);',
    'const i = parts.findLastIndex((p) => p); const id = crypto.randomUUID();',
    'const i = parts.findIndex((p) => p);',
    'const d = new Date(at); const v = row.attr; const c = item.atTop;',
    'list.sort(); list.reverse(); list.splice(1, 1); list.toString();',
    'const ids = crypto.getRandomValues(new Uint8Array(4));',
    'new AbortController().signal;',
    'Array.from(xs);',
  ].join('\n')), []);
});

test('jeder Eintrag der Start-Verbotsliste ist neuer als die dokumentierte Mindestversion', () => {
  const stale = STARTUP_FORBIDDEN.filter((rule) => !aboveFloor(rule.since));
  assert.deepEqual(stale.map((rule) => `${rule.api} (${describeSince(rule.since)})`), [],
    `Die Mindestversion (${describeSince(FLOOR)}) kann diese APIs schon - der Eintrag verbietet nichts mehr `
    + 'und gehoert gestrichen');
});

function startupSources() {
  const { files, unresolved } = startupFiles();
  const sources = [...files].map(([path, via]) => ({
    path,
    via,
    source: readFileSync(startupUrl(path), 'utf8'),
  }));
  return { files, unresolved, sources };
}

test('der Startpfad ruft keine API, die neuer ist als die Mindestversion (#1276, #1369)', () => {
  const { files, unresolved, sources } = startupSources();
  assert.deepEqual(unresolved, [], 'Der Startpfad liess sich nicht vollstaendig aufloesen');
  // Reichweiten-Nachweis an den Dateien, um die es geht: der Router, der den
  // Start fuehrt, und i18n.js, in dem der Fehler von #1276 stand.
  // Dazu das Paket, mit dem der Datepicker der Shell zeichnet.
  for (const must of ['/router.ts', '/i18n.js', '/i18n.ts', '/api.js', '/api.ts', '/theme-init.js', '/lang-init.js', '/node_modules/lit-html/lit-html.js']) {
    assert.ok(files.has(must), `Reichweiten-Nachweis: ${must} fehlt im Startpfad - greift der Leser noch?`);
  }

  const offenders = [];
  const matchedExceptions = new Set();
  for (const { path, via, source } of sources) {
    for (const hit of forbiddenCalls(source)) {
      const exception = STARTUP_EXCEPTIONS.find((ex) => ex.path === path && ex.api === hit.rule.api
        && hit.line === ex.line);
      if (exception) { matchedExceptions.add(exception); continue; }
      offenders.push(`${path}:${hit.number} (geladen von ${via}): ${hit.line}\n    ${hit.rule.api} erst ab `
        + `${describeSince(hit.rule.since)} - stattdessen ${hit.rule.instead}`);
    }
  }
  assert.deepEqual(offenders, [],
    `Diese Stellen laufen vor dem ersten Bild. Die dokumentierte Mindestversion (${describeSince(FLOOR)}) `
    + 'kennt die API nicht, wirft dort und zeigt nur die Fehlerseite des Routers:\n' + offenders.join('\n'));

  const stale = STARTUP_EXCEPTIONS.filter((ex) => !matchedExceptions.has(ex));
  assert.deepEqual(stale.map((ex) => `${ex.path}: ${ex.api}`), [],
    'Diese Ausnahme trifft keinen Aufruf mehr - aus STARTUP_EXCEPTIONS streichen');
});

test('ein Paket im Startpfad traegt keine Syntax, die neuer ist als die Mindestversion', () => {
  // Teil 3 liest nur public/. Den Lookbehind senkt auch der Build nicht.
  const packages = startupSources().sources.filter(({ path }) => path.startsWith('/node_modules/'));
  assert.ok(packages.length >= 1, 'Reichweiten-Nachweis: kein Paket im Startpfad gelesen');
  assert.deepEqual(packages.flatMap(({ path, source }) => syntaxHits(source).map((hit) => `${path}: ${hit.rule.syntax}`)), []);
});

test('Leser: ein nackter Specifier fuehrt zur Browserfassung des Pakets, ein fremder nirgendwohin', () => {
  assert.equal(packageFile('lit-html'), '/node_modules/lit-html/lit-html.js');
  assert.equal(packageFile('lit-html/directives/repeat.js'), '/node_modules/lit-html/directives/repeat.js');
  assert.equal(packageFile('lit-html/nirgends.js'), null, 'nicht im exports-Eintrag');
  assert.equal(packageFile('left-pad'), null, 'nicht in package.json');
});

test('die Ausnahmen des Startpfads haben ihren Anlass noch', () => {
  const { sources } = startupSources();
  const lapsed = STARTUP_EXCEPTIONS.filter((ex) => !ex.stillValid(sources));
  assert.deepEqual(lapsed.map((ex) => `${ex.path}: ${ex.api} - ${ex.reason}`), [],
    'Der Grund dieser Ausnahme besteht nicht mehr: der Aufruf laeuft jetzt beim Start. Die API ersetzen '
    + 'und die Ausnahme streichen');
});

test('formatUnit() laeuft ohne findLastIndex - als Programm, nicht nur als Text', () => {
  // Nicht im Startpfad, aber auf dem Schirm: die Leseansicht eines Geburtstags
  // mit eigener Erinnerungsfrist, die Fastendauern, Groessen und Fristen in den
  // Einstellungen. findLastIndex kennt Firefox erst ab 104, und browser-floor.js
  // laesst Firefox 97 bis 103 bewusst durch (docs/installation.md: "single
  // screens can stay empty"); dort wuerfe der Aufruf die ganze Ansicht um.
  // Erwartet wird dasselbe Ergebnis wie mit der API.
  const cases = [[2, 'day'], [1, 'week'], [1.5, 'hour'], [-3, 'minute'], [1234.5, 'hour']];
  const format = () => cases.flatMap(([value, unit]) => ['short', 'long']
    .map((unitDisplay) => formatUnit(value, unit, { unitDisplay })));
  const expected = format();
  const saved = Object.getOwnPropertyDescriptor(Array.prototype, 'findLastIndex');
  delete Array.prototype.findLastIndex;
  let results;
  try {
    results = format();
  } finally {
    if (saved) Object.defineProperty(Array.prototype, 'findLastIndex', saved);
  }
  assert.deepEqual(results, expected);
});

/* ──────────────────────────────────────────────────────────────────────────
 * Teil 3: Syntax in jedem Modul der App (#1369)
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Syntax, die neuer ist als die Mindestversion. Anders als eine fehlende API
 * wirft sie nicht erst beim Aufruf: der Browser verwirft die GANZE Datei beim
 * Laden. Im Startpfad heisst das keine App, in einer Seite kein Bildschirm -
 * deshalb gilt diese Liste fuer jedes Modul, nicht nur fuer den Start.
 *
 * Erhoben wurde die Syntax aller Module mit einem echten Parser (acorn,
 * ecmaVersion-Leiter, #1369): das Neueste in der App ist `||=`/`??=`
 * und ein statisches Klassenfeld, beides seit der Untergrenze 105/115/15.4
 * weit unter ihr. Private Klassenglieder, statische Initialisierungsbloecke
 * und Lookbehind stehen nur im vendorten PDF.js. Die Muster hier sind Text und
 * damit eine Naeherung: sie treffen die Schreibweise, mit der die Konstrukte
 * tatsaechlich benutzt werden (`this.#x`, `static {`, `(?<=`).
 */
const MODULE_SYNTAX_FORBIDDEN = [
  {
    syntax: 'statischer Initialisierungsblock (static { ... })',
    since: { chrome: '94', firefox: '93', safari: '16.4' },
    patterns: [/\bstatic\s*\{/],
  },
  {
    syntax: 'Lookbehind im regulaeren Ausdruck ((?<= ...) / (?<! ...))',
    since: { chrome: '62', firefox: '78', safari: '16.4' },
    patterns: [/\(\?<[=!]/],
  },
];

function syntaxHits(source) {
  const hits = [];
  for (const { line, number } of codeLines(source)) {
    for (const rule of MODULE_SYNTAX_FORBIDDEN) {
      if (rule.patterns.some((pattern) => pattern.test(line))) hits.push({ rule, number, line: line.trim() });
    }
  }
  return hits;
}

// Jedes Skript der App: Module, klassische Skripte und der Service Worker.
// TypeScript modules count too: type stripping keeps their syntax as written, so a folder
// page (pages/calendar/, pages/dashboard/) reaches the browser with the same constructs.
// Vendor-Code ist fremd und steht fuer sich (PDF.js braucht mehr, das steht in
// docs/installation.md); lucide.min.js ebenso.
function appScripts() {
  return appSources().map((entry) => `public/${entry}`);
}

test('Leser: erkennt neuere Syntax, nicht ihre Doppelgaenger in Strings (erfundene Faelle)', () => {
  const kinds = (source) => syntaxHits(source).map((hit) => hit.rule.syntax.split(' ')[0]);
  assert.deepEqual(kinds('class A { static { init(); } }'), ['statischer']);
  assert.deepEqual(kinds('const re = /(?<=\\$)\\d+/;'), ['Lookbehind']);
  assert.deepEqual(kinds("const re = new RegExp('(?<!a)b');"), ['Lookbehind']);
  // Erlaubt: Hex-Farben, Anker, IDs, statische Felder und Methoden, benannte
  // Gruppen und private Klassenglieder (die Untergrenze kann sie seit Phase 1a E).
  assert.deepEqual(kinds([
    'class A { #n = 0; get n() { return this.#n; } }',
    "el.style.color = '#fff'; const sel = '#main-content'; location.hash = '#top';",
    'const css = `.x { color: #1a1a18; }`;',
    'class B { static formAssociated = true; static get observedAttributes() { return []; } }',
    'const m = /(?<year>\\d{4})-(?:\\d\\d)/.exec(s);',
    '// this.#privat im Kommentar',
  ].join('\n')), []);
});

test('jeder Eintrag der Syntax-Verbotsliste ist neuer als die dokumentierte Mindestversion', () => {
  const stale = MODULE_SYNTAX_FORBIDDEN.filter((rule) => !aboveFloor(rule.since));
  assert.deepEqual(stale.map((rule) => `${rule.syntax} (${describeSince(rule.since)})`), [],
    `Die Mindestversion (${describeSince(FLOOR)}) versteht diese Syntax schon - der Eintrag gehoert gestrichen`);
});

test('kein Modul der App traegt Syntax, die neuer ist als die Mindestversion (#1369)', () => {
  const files = appScripts();
  // Reichweiten-Nachweis: Start, Seiten, Einstellungen und der Service Worker.
  for (const must of ['public/router.ts', 'public/pages/tasks/index.ts', 'public/pages/calendar/index.ts', 'public/pages/dashboard/index.ts', 'public/settings/shell/index.ts', 'public/sw.js']) {
    assert.ok(files.includes(must), `Reichweiten-Nachweis: ${must} fehlt in der Dateiliste`);
  }
  assert.ok(files.length >= 150, `Reichweiten-Nachweis: nur ${files.length} Skripte gefunden`);

  const offenders = [];
  for (const file of files) {
    for (const hit of syntaxHits(read(file))) {
      offenders.push(`${file}:${hit.number}: ${hit.line}\n    ${hit.rule.syntax} erst ab ${describeSince(hit.rule.since)}`);
    }
  }
  assert.deepEqual(offenders, [],
    `Ein Browser an der Mindestversion (${describeSince(FLOOR)}) verwirft die ganze Datei beim Laden - `
    + 'im Startpfad die App, sonst den Bildschirm:\n' + offenders.join('\n'));
});

/* ──────────────────────────────────────────────────────────────────────────
 * Teil 4: Konstrukte, die einen ganzen CSS-Block kosten (#1369)
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Eine unbekannte Eigenschaft kostet eine Zeile; diese Konstrukte kosten einen
 * ganzen Block, und darin kann die Hoehe der Shell, die Lage der Navigation
 * oder ein Dialog stehen. Heute nutzt kein Stylesheet der App eines davon.
 *   - `@scope`: der Block faellt weg, samt allem darin (`@layer` stand hier
 *     bis zur Anhebung auf 105/115/15.4, die es kann);
 *   - Nesting: die verschachtelte Regel faellt weg;
 *   - Bereichssyntax in `@media` (`width >= 768px`): die Bedingung ist
 *     ungueltig, der Block greift nie - die responsive Regel ist weg.
 * `@container` gehoert NICHT hierher: Container-Abfragen sind eine bewusste
 * Verfeinerung oberhalb der Mindestversion (docs/installation.md).
 */
const CSS_BLOCK_DROPPERS = [
  { construct: '@scope', since: { chrome: '118', firefox: '146', safari: '26.4' } },
  { construct: 'CSS-Nesting', since: { chrome: '120', firefox: '117', safari: '17.2' } },
  { construct: 'Bereichssyntax in @media', since: { chrome: '104', firefox: '102', safari: '16.4' } },
];
const dropper = (name) => CSS_BLOCK_DROPPERS.find((d) => d.construct === name);

// Ein Medienmerkmal in Klammern, das <, > oder = traegt und keinen Doppelpunkt:
// `(width >= 768px)`, `(400px < width < 800px)`, nicht `(min-width: 768px)`.
const RANGE_FEATURE = /\([^():]*[<>=][^():]*\)/;

function blockDropperFindings(css) {
  const findings = [];
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of plain.matchAll(/@(scope)\b/gi)) {
    findings.push({ construct: `@${match[1].toLowerCase()}`, where: plain.slice(match.index, match.index + 60).split('\n')[0] });
  }
  for (const { selector, body, at } of eachRule(css)) {
    // eachRule() steigt in @media/@supports/@container ab; was sonst einen
    // Block im Rumpf traegt, ist eine verschachtelte Regel. At-Regeln mit
    // eigenem Rumpf (@starting-style, @font-face) sind kein Nesting.
    if (!selector.startsWith('@') && body.includes('{')) {
      findings.push({ construct: 'CSS-Nesting', where: selector });
    }
    for (const preamble of at) {
      if (/^@media\b/i.test(preamble) && RANGE_FEATURE.test(preamble)) {
        findings.push({ construct: 'Bereichssyntax in @media', where: preamble });
      }
    }
  }
  // Dieselbe @media-Praeambel steht vor jeder ihrer Regeln - einmal reicht.
  return findings.filter((f, i) => findings.findIndex((g) => g.construct === f.construct && g.where === f.where) === i);
}

test('Leser: erkennt die Block-Konstrukte, nicht ihre harmlosen Nachbarn (erfundene Faelle)', () => {
  const kinds = (css) => blockDropperFindings(css).map((f) => f.construct);
  assert.deepEqual(kinds('@scope (.card) { img { border: 0 } }'), ['@scope']);
  assert.deepEqual(kinds('.a { color: red; .b { color: blue } }'), ['CSS-Nesting']);
  assert.deepEqual(kinds('.a { &:hover { color: blue } }'), ['CSS-Nesting']);
  assert.deepEqual(kinds('@media (width >= 768px) { .a { display: flex } .b { gap: 0 } }'), ['Bereichssyntax in @media']);
  assert.deepEqual(kinds('@media (400px < width < 800px) { .a { display: flex } }'), ['Bereichssyntax in @media']);
  // Erlaubt: klassische Media-Merkmale, @supports und @container, @starting-style,
  // @keyframes, und `@layer` (die Untergrenze kann es seit Phase 1a E; ob ein
  // Blatt es nutzt, entscheidet DECISIONS 14).
  assert.deepEqual(kinds([
    '@layer base { .a { color: red } }',
    '@layer base, theme;',
    '/* frueher @layer base */',
    '@media (min-width: 768px) and (max-height: 499px) { .a { display: flex } }',
    '@supports (height: 100dvh) { :root { --h: 100dvh } }',
    '@container (min-width: 560px) { .a { display: grid } }',
    '@starting-style { .p:popover-open { opacity: 0 } }',
    '@keyframes k { from { opacity: 0 } to { opacity: 1 } }',
    '.a[data-x="a=b"] { color: red }',
  ].join('\n')), []);
});

test('jeder Eintrag der Block-Verbotsliste ist neuer als die dokumentierte Mindestversion', () => {
  const stale = CSS_BLOCK_DROPPERS.filter((d) => !aboveFloor(d.since));
  assert.deepEqual(stale.map((d) => `${d.construct} (${describeSince(d.since)})`), [],
    `Die Mindestversion (${describeSince(FLOOR)}) versteht dieses Konstrukt schon - der Eintrag gehoert gestrichen`);
});

test('kein Stylesheet nutzt ein Konstrukt, das an der Mindestversion einen ganzen Block kostet (#1369)', () => {
  const files = appStylesheets();
  const offenders = [];
  for (const file of files) {
    for (const finding of blockDropperFindings(read(file))) {
      offenders.push(`${file}: ${finding.where}\n    ${finding.construct} erst ab ${describeSince(dropper(finding.construct).since)}`);
    }
  }
  assert.ok(files.length >= 40, `Reichweiten-Nachweis: nur ${files.length} Stylesheets gefunden`);
  assert.deepEqual(offenders, [],
    `Ein Browser an der Mindestversion (${describeSince(FLOOR)}) verwirft hier einen ganzen Block. `
    + 'Die Regel ohne das Konstrukt schreiben (klassische min-/max-width-Merkmale, Selektoren '
    + 'ausschreiben):\n' + offenders.join('\n'));
});

// DIE PILLE DER MOBILEN KAPSEL (R20, Review): sie verschiebt das aktive Ziel mit `translate` und
// schneidet mit `overflow: clip`. Ohne `translate` schrumpfte die Kapsel ohne den Versatz, und die
// Pille stuende leer; dann minimiert die Kapsel wie in R19. An der Untergrenze (Chrome 105, Firefox
// 115, Safari 15.4) kennt jeder Browser `translate`; die Weiche bindet die Pille an ihre
// Voraussetzung statt an eine Versionsannahme.
test('die Pille der Kapsel steht nur dort, wo translate gilt', async () => {
  await withShell({ width: 390 }, ({ $ }) => {
    $('.nav-bottom').classList.add('nav-bottom--minimized');
    const [active, idle] = [$('.nav-bottom__items .nav-item'), $('.nav-bottom__items .nav-item:last-child')];
    active.classList.add('nav-item--pill');
    $('.nav-bottom').setAttribute('style', '--nav-pill-width: 91px; --nav-pill-shift: 37px; --nav-item-width: 53px; --nav-flat-scale: 0.83; --nav-flat-unscale: 1.21');
    const pill = (/** @type {Knows} */ knows) => {
      const of = (/** @type {any} */ el, /** @type {string} */ prop) => shown(knows, '', el, prop, { base: PHONE });
      return { width: of($('.nav-bottom__items'), 'inline-size'), clip: of($('.nav-bottom__items'), 'overflow') === 'clip', shift: of(active, 'translate'), slot: of(idle, 'inline-size'),
        hidden: of(idle, 'visibility') === 'hidden' || of(idle, 'opacity') === '0', noIndicator: of($('.nav-bottom__indicator'), 'opacity') === '0', flat: of($('.nav-bottom__items'), 'scale'), unflat: of(active, 'scale') };
    };
    assert.deepEqual(pill(EVERYTHING), { width: '91px', clip: true, shift: '37px 0', slot: '53px', hidden: true, noIndicator: true, flat: '1 0.83', unflat: '1 1.21' }, 'Reichweite: mit translate steht die Pille');
    const without = pill({ ...EVERYTHING, translate: false });
    assert.deepEqual({ ...without, width: without.width === '91px', slot: without.slot === '53px' },
      { width: false, clip: false, shift: null, slot: false, hidden: false, noIndicator: false, flat: null, unflat: null }, 'ohne translate bleibt nichts von ihr');
  });
});

/* ──────────────────────────────────────────────────────────────────────────
 * Teil 5: Popover ohne Popover-API (#2107)
 *
 * Jedes Popover der App verlaesst sich fuer den geschlossenen Zustand auf das UA-Blatt
 * (`[popover] { display: none }`). Ein Browser ohne die API (Chrome < 114, Firefox < 125,
 * Safari < 17, also ueber der Untergrenze der Doku) hat diese Regel nicht und verwirft jede
 * Autorenregel mit `:popover-open`, auch `.popover-menu:not(:popover-open)`. In einer WebView mit
 * Chrome 106 stand deshalb jedes Menue offen und fing die Klicks darunter ab. reset.css reicht die
 * UA-Regel nach; eine spaeter geladene `.x-menu { display: flex }` schluege sie still.
 *
 * SEIT PHASE 1a E (Entscheidung Ulas 09.11.2026) oeffnen sie dort trotzdem: der Router laedt
 * `@oddbird/popover-polyfill` (utils/popover-support.ts). Der kennt `:popover-open` in CSS nicht,
 * sondern setzt die Klasse `.\:popover-open`; jede Regel des offenen Zustands braucht ihren Zwilling
 * an dieser Klasse in reset.css, in ihrer Schicht oder hoeher - auch in `@media` und als Bedingung
 * (`:has(:popover-open)`, #2650). Gemessen wird am Ergebnis: offen gilt mit dem Polyfill an jedem
 * Element dasselbe wie mit der API. Nicht verlangt: `transition*` (ohne `@starting-style` blendet
 * unter dem Polyfill nichts).
 * ────────────────────────────────────────────────────────────────────────── */
const OPEN_CLASS = ':popover-open';

/** Popover, die kein Abzug zeigt: das Kontextmenue der Dokumente und der Hinweis auf uebrige Notiz-Kategorien. */
const UNDRAWN = /** @type {[string, string][]} */ ([
  ['documents.css', '<div class="documents-context-menu" popover="auto"></div>'],
  ['notes.css', '<span class="note-category-overflow-tooltip" popover="manual"></span>'],
]);

/** Jedes gezeichnete Popover, je Seitenblatt, Breite und Klasse einmal. @returns {Promise<{ where: string, own: string, env: any, root: any, el: any }[]>} */
async function popovers() {
  const seen = new Set();
  const out = [];
  for (const m of await masters(() => true)) {
    for (const el of m.root.querySelectorAll('[popover]')) {
      const key = `${m.sheet}|${m.width}|${el.className}`;
      if (!seen.has(key)) out.push({ where: `${m.page}/${m.state}: ${nameOf(el)}`, own: m.sheet, env: m.env, root: m.root, el });
      seen.add(key);
    }
  }
  for (const [own, html] of UNDRAWN) {
    const root = parseHtml(`<html><body>${html}</body></html>`);
    out.push({ where: `ohne Abzug: ${html}`, own, env: DESKTOP, root, el: elementOf(root, '[popover]') });
  }
  for (const known of ['popover-menu', 'nav-sidebar__account-menu', 'ydp-popover', 'filter-popover', 'fasting-help__tooltip']) {
    assert.ok(out.some(({ el }) => el.classList.contains(known)), `Reichweite: ein Abzug zeigt .${known}`);
  }
  return out;
}

test('ohne Popover-API bleibt jedes Popover zu (#2107)', async () => {
  const open = [];
  for (const { where, own, env, el } of await popovers()) {
    for (const width of [390, 834, 1280]) {
      const display = shown(NO_POPOVER, own, el, 'display', { base: at(env, { width }), state: snapshot() });
      if (display !== 'none') open.push(`${where} bei ${width}px: display ${display}`);
    }
  }
  assert.deepEqual(open, [], 'in einem Browser ohne Popover-API staende dieses Panel offen');
});

/** Die Eigenschaften, die eine Regel des offenen Zustands setzt, ohne `transition*`. @param {string} own */
const openProps = (own) => [...new Set(cssOf(EVERYTHING, own).rules.filter((r) => r.selectors.some((s) => OPEN_PSEUDO.test(s)))
  .flatMap((r) => r.decls.map((d) => d.prop)))].filter((prop) => !/^transition|^--/.test(prop));

/**
 * OFFENER FUND: das Kontextmenue der Dokumente behaelt mit dem Polyfill `z-index: var(--z-dropdown)`.
 * Seine Grundregel steht in `@layer pages` und schlaegt `--z-top-layer` aus `components`; der Zwilling
 * in `pages` setzt keinen z-index. Der Fall unten verlangt, dass der Fund noch besteht.
 */
const LOW_MENU = 'documents-context-menu';

/** @type {Record<string, string>} */
const INITIAL = { opacity: '1', 'pointer-events': 'auto', transform: 'none', translate: 'none', visibility: 'visible' };
/**
 * Wo sich ein offenes Popover mit dem Polyfill anders zeigt als mit der API: am Popover, an seinen
 * Nachfahren, seinen Vorfahren und deren Kindern. Jedes andere Popover ist zu (eigener Fall).
 * @param {{ own: string, env: any, root: any, el: any }} popover
 * @param {[any, Set<string>][]} [more] weitere Zustaende, etwa ein leeres Suchfeld
 */
function polyfillGaps({ own, env, el }, more = []) {
  const around = new Set([el, ...el.descendants()]);
  for (let up = el.parentElement; up && up.tag !== '#root'; up = up.parentElement) [up, ...up.children].forEach((n) => { if (n === el || !n.hasAttribute('popover')) around.add(n); });
  const props = openProps(own);
  const read = (/** @type {Knows} */ knows, /** @type {any} */ state) => [...around].flatMap((n) => props.map((prop) => {
    const value = shown(knows, own, n, prop, { base: env, state });
    // Ein offenes Popover ohne eigenes `display` ist mit der API ein Block (UA-Blatt).
    return `${nameOf(n)} ${prop}: ${value ?? (n === el && prop === 'display' ? 'block' : INITIAL[prop] ?? null)}`;
  }));
  const native = read(EVERYTHING, Object.assign(live(new Map([...more, [el, new Set(['popover-open'])]])), { snapshot: true }));
  el.classList.add(OPEN_CLASS);
  try {
    const state = Object.assign(live(new Map(more)), { snapshot: true });
    const polyfilled = read(NO_POPOVER, state);
    const z = shown(NO_POPOVER, own, el, 'z-index', { base: env, state });
    // Ohne Top-Layer hebt nur der z-index das offene Popover ueber Dialoge und Meldungen: der groesste, den es gibt.
    return [...(z === '2147483647' || el.classList.contains(LOW_MENU) ? [] : [`z-index ${z}`]), ...native.flatMap((line, i) => (line.replace(` ${OPEN_CLASS}`, '') === polyfilled[i].replace(` ${OPEN_CLASS}`, '') ? [] : [`mit API ${line}, mit Polyfill ${polyfilled[i]}`]))];
  } finally {
    el.classList.remove(OPEN_CLASS);
  }
}

test('offen zeigt sich jedes Popover mit dem Polyfill wie mit der API, und ueber allem', async () => {
  const gaps = [];
  for (const popover of await popovers()) {
    const { el, own, env } = popover;
    el.removeAttribute('hidden'); // der Fasten-Hinweis nimmt es beim Oeffnen selbst weg
    assert.notEqual(shown(EVERYTHING, own, el, 'display', { base: env, state: live(new Map([[el, new Set(['popover-open'])]])) }), 'none', `Reichweite: ${popover.where} oeffnet`);
    gaps.push(...polyfillGaps(popover).map((gap) => `${popover.where}: ${gap}`));
  }
  assert.deepEqual(gaps, [], 'dem Zwilling an `.\\:popover-open` in reset.css fehlt etwas, oder er steht in einer tieferen Schicht');
});

test('die Ausnahme fuer das Kontextmenue der Dokumente hat ihren Anlass noch', async () => {
  const popover = (await popovers()).find(({ el }) => el.classList.contains(LOW_MENU));
  assert.ok(popover, 'Reichweite');
  popover.el.classList.add(OPEN_CLASS);
  assert.notEqual(shown(NO_POPOVER, popover.own, popover.el, 'z-index'), '2147483647', 'behoben: LOW_MENU streichen');
});

test('die Faltzeile haelt mit offenem Menue still und faltet mit geschlossenem - mit dem Polyfill wie mit der API (#2650)', async () => {
  const rows = (await masters(() => true)).flatMap((m) => m.root.querySelectorAll('.page-toolbar').filter((row) => row.querySelector('[popover]')).map((row) => ({ m, row })))
    .filter(({ m }, i, all) => all.findIndex((other) => other.m.sheet === m.sheet) === i);
  assert.ok(rows.length >= 3, `Reichweite: nur ${rows.length} Faltzeilen mit Menue`);
  for (const { m, row } of rows) {
    const el = row.querySelector('[popover]');
    row.classList.add('page-toolbar--fold-row', 'is-collapsed');
    row.setAttribute('style', '--fold-row-h: 48px');
    // Ein Suchfeld im Kopf ist leer.
    const more = /** @type {[any, Set<string>][]} */ (row.querySelectorAll('input').map((/** @type {any} */ input) => [input, new Set(['placeholder-shown'])]));
    const folds = (/** @type {Knows} */ knows, /** @type {any} */ state) => shown(knows, m.sheet, row, 'translate', { base: PHONE, state });
    for (const knows of [EVERYTHING, NO_POPOVER]) assert.equal(folds(knows, live(new Map(more))), '0 calc(-1 * 48px)', `${m.page}/${m.state}: geschlossen faltet sie`);
    assert.equal(folds(EVERYTHING, live(new Map([...more, [el, new Set(['popover-open'])]]))), null, `${m.page}/${m.state}: offen steht sie`);
    assert.deepEqual(polyfillGaps({ own: m.sheet, env: PHONE, root: m.root, el }, more), [], `${m.page}/${m.state}`);
  }
});

const POLYFILL = '@oddbird/popover-polyfill';

/**
 * Statische und dynamische Importe des Polyfills in einer Quelle.
 * @param {string} source
 */
function polyfillImports(source) {
  const { static: statics, dynamic } = moduleSpecifiers(source);
  const ofPolyfill = (/** @type {string} */ spec) => spec === POLYFILL || spec.startsWith(`${POLYFILL}/`);
  return { static: statics.filter(ofPolyfill), dynamic: dynamic.filter(ofPolyfill) };
}

test('Leser: statische und dynamische Importe des Polyfills (erfundene Faelle)', () => {
  assert.deepEqual(polyfillImports("import '@oddbird/popover-polyfill';"), { static: [POLYFILL], dynamic: [] });
  assert.deepEqual(polyfillImports("const m = await import('@oddbird/popover-polyfill/fn');"), { static: [], dynamic: [`${POLYFILL}/fn`] });
  assert.deepEqual(polyfillImports("// import '@oddbird/popover-polyfill';\nimport x from '/x.js';"), { static: [], dynamic: [] });
});

// Statisch geladen, laege er im Start-Chunk und jeder Browser zahlte dafuer.
test('der Popover-Polyfill haengt an genau einem dynamischen Import', () => {
  const sites = [];
  for (const file of appScripts()) {
    const found = polyfillImports(read(file));
    if (found.static.length || found.dynamic.length) sites.push({ file, ...found });
  }
  assert.deepEqual(sites.map((x) => x.file), ['public/utils/popover-support.ts'], 'genau eine Stelle laedt den Polyfill');
  assert.deepEqual(sites[0].static, [], 'statisch geladen, laedt ihn jeder Browser');
  assert.deepEqual(sites[0].dynamic, [`${POLYFILL}/fn`]);
});

test('der Router zeichnet die erste Seite erst, wenn der Polyfill steht', async () => {
  // router.ts laeuft echt; nur die Probe haelt der Test in der Hand, und die Anmeldeseite ist ein leeres <main>.
  register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) {
    if (specifier.endsWith('/pages/login/index.ts')) return { url: 'data:text/javascript,export const render = (box) => { box.append(document.createElement("main")); }', shortCircuit: true };
    if (!specifier.startsWith('/') || !context.parentURL?.startsWith('${PUBLIC.href}')) return next(specifier, context);
    if (specifier === '/utils/popover-support.ts') return { url: 'data:text/javascript,export const ensurePopoverApi = () => globalThis.__popoverReady', shortCircuit: true };
    return next('${PUBLIC.href}' + specifier.slice(1), context);
  }`)}`);
  /** @type {(applied: boolean) => void} */
  let ready = () => {};
  const popoverReady = new Promise((resolve) => { ready = resolve; });
  const answer = (/** @type {string} */ body) => new Response(body, { headers: { 'Content-Type': 'application/json' } });
  const s = stage({ width: 390, globals: {
    __popoverReady: popoverReady, customElements: { define() {}, get() {} }, HTMLElement: class {}, Element: class {}, Event: PlainEvent, CustomEvent: PlainEvent,
    fetch: async (/** @type {any} */ url) => {
      const locale = /\/locales\/[\w-]+\.json/.exec(String(url?.url ?? url))?.[0];
      return answer(locale ? read(`public${locale}`) : '{}');
    },
  } });
  try {
    history.replaceState(null, '', '/login');
    const app = s.doc.createElement('div');
    app.id = 'app';
    s.doc.body.append(app);
    // Das Blatt der Seite ist sofort da.
    const append = s.doc.head.appendChild.bind(s.doc.head);
    s.doc.head.appendChild = (/** @type {any} */ node) => { queueMicrotask(() => node.onload?.()); return append(node); };
    await import('../public/router.ts');
    const drawn = async () => { for (let i = 0; i < 40 && !app.children.length; i += 1) await new Promise((resolve) => { setTimeout(resolve, 5); }); return Boolean(app.querySelector('main')); };
    assert.equal(await drawn(), false, 'ohne den Polyfill steht noch keine Seite');
    ready(true);
    assert.equal(await drawn(), true, 'danach zeichnet der Router');
  } finally {
    s.restore();
  }
});

test('ensurePopoverApi() als Programm: laedt nur ohne die API, und ein Ladefehler haelt den Start nicht auf', async () => {
  const { needsPopoverPolyfill, ensurePopoverApi } = await import('../public/utils/popover-support.ts');
  assert.equal(needsPopoverPolyfill({}), true, 'ohne popover und showPopover');
  assert.equal(needsPopoverPolyfill({ popover: null }), true, 'ohne showPopover');
  assert.equal(needsPopoverPolyfill({ popover: null, showPopover() {} }), false);
  assert.equal(needsPopoverPolyfill(null), false, 'ohne DOM (Node) nichts');
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  /** @type {string[]} */
  const calls = [];
  const load = async () => { calls.push('load'); return { apply: () => calls.push('apply') }; };
  try {
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, writable: true, value: { prototype: { popover: null, showPopover() {} } } });
    assert.equal(await ensurePopoverApi(load), false);
    assert.deepEqual(calls, [], 'ein Browser mit der API laedt nichts');
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, writable: true, value: { prototype: {} } });
    assert.equal(await ensurePopoverApi(load), true);
    assert.deepEqual(calls, ['load', 'apply']);
    const warn = console.warn;
    console.warn = () => {};
    try {
      assert.equal(await ensurePopoverApi(async () => { throw new Error('offline'); }), false, 'ein Ladefehler wirft nicht');
    } finally {
      console.warn = warn;
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, 'HTMLElement', saved);
    else delete (/** @type {any} */ (globalThis)).HTMLElement;
  }
});

/* ──────────────────────────────────────────────────────────────────────────
 * (6) Wand-Modus ohne dvh (#2183)
 *
 * Die Wand stand mit `min-height: 100dvh` da. Chrome < 108 verwirft die Zeile, und ein vh-Zwilling
 * ist auf der Wand verboten (auf dem Telefon ist 100vh die GROSSE Hoehe). Ergebnis auf einem
 * Wandrahmen mit Android-WebView 106: der Ausstieg stand mitten im Bild. Die Shell hat die Hoehe
 * schon, mit Rueckfallkette, und `.page-transition` reicht sie durch; die Wand fuellt diesen Platz.
 * ────────────────────────────────────────────────────────────────────────── */
test('die Wand nimmt ihre Hoehe von der Shell, nicht vom Viewport (#2183)', async () => {
  const [wall] = await masters((state) => state === 'admin-wall');
  await withShell({ width: 1280, wall: true, page: '<div class="page-transition"></div>' }, ({ $ }) => {
    assert.equal(shown(NO_DVH, 'dashboard.css', $('.page-transition'), 'height'), '100%', '.page-transition reicht die Hoehe der Shell durch');
  });
  const el = (/** @type {string} */ sel) => elementOf(/** @type {any} */ (wall.root), sel);
  const chain = ['.dashboard--wall', '.dashboard-shell', '.wall'].map(el);
  const of = (/** @type {any} */ node, /** @type {string} */ prop) => shown(NO_DVH, 'dashboard.css', node, prop, { base: wall.env });
  for (const node of chain) {
    for (const prop of ['height', 'min-height', 'max-height', 'block-size', 'min-block-size']) {
      const value = cssOf(EVERYTHING, 'dashboard.css').value(node, prop, { env: within(cssOf(EVERYTHING, 'dashboard.css'), envOf(EVERYTHING, wall.env)), state: live() });
      assert.doesNotMatch(String(value), /\d[dsl]?v(?:h|b)\b/i, `${nameOf(node)}: ${prop} haengt am Viewport`);
    }
  }
  const [page, shell, surface] = chain;
  assert.equal(of(page, 'min-height'), '100%', 'die Seite fuellt die Hoehe der Shell');
  // Von der Seite bis zur Flaeche waechst jedes Glied in einer Spalte.
  for (const [parent, child] of [[page, shell], [shell, surface]]) {
    assert.equal(child.parentElement, parent, 'Reichweite: die Glieder liegen direkt ineinander');
    assert.deepEqual([of(parent, 'display'), of(parent, 'flex-direction')], ['flex', 'column'], nameOf(parent));
    assert.ok(Number(of(child, 'flex-grow')) >= 1, `${nameOf(child)} waechst nicht`);
  }
});

/* ──────────────────────────────────────────────────────────────────────────
 * (7) color-mix() ohne Unterstuetzung (#2184; Entscheidung 25.10.2026: gezielte Rueckfaelle)
 *
 * Chrome < 111, Firefox < 113, Safari < 16.2 kennen color-mix() nicht. Fast jede Stelle traegt ein
 * var(): die Deklaration gewinnt die Kaskade und faellt erst beim Berechnen auf ihren Anfangswert -
 * eine Flaeche wird durchsichtig, ein `border` verschwindet ganz. Ein Zwilling davor (das
 * dvh-Muster) wirkt deshalb nicht.
 *
 * Die meisten der rund 270 Stellen kosten dort nur Tonung, und das ist die Zusage der Zeile
 * "Starts, every screen opens, scrolls" in docs/installation.md. Einen Rueckfall bekommt nur, was
 * INFORMATION verliert: Schrift, die ohne ihre Flaeche unlesbar wird, eine Auswahl, die nur an der
 * Tonung hing, eine Flaeche, die Inhalt verdecken muss, eine vom Nutzer gewaehlte Farbe ohne andere
 * Spur, eine leere Checkbox ohne Rand. Die Rueckfaelle stehen in reset.css.
 *
 * Bewusst ohne Rueckfall (Spur bleibt): Kalendertermine (farbige Kante), Segment-Steuerungen und
 * Unter-Reiter (eigene Flaeche + Schatten), Auswahl mit Modulkante (Gesundheit, Widget-Groesse),
 * Dialog-Hintergruende (der Dialog hat seine eigene Flaeche), Skelette, Glyphen-Schimmer,
 * Hover/Fokus/Drag.
 * ────────────────────────────────────────────────────────────────────────── */
/** Die Farben, die Haushalt und Seite inline setzen. */
const CHOSEN = '#b3261e';
const INLINE = ['--note-color', '--holi-color', '--schedule-color'].map((name) => `${name}: ${CHOSEN}`).join('; ');

/**
 * Das kleinste Markup, das `selector` trifft, in der Shell: je Glied ein Element, `:not()` bleibt weg.
 * @param {string} selector
 * @returns {any} das getroffene Element
 */
function drawn(selector) {
  const root = parseHtml(`<html><body><div class="app-shell"><div class="app-content"></div></div></body></html>`);
  /** @type {any} */
  let node = elementOf(root, '.app-content');
  for (const { combinator, compound } of parseComplex(selector)) {
    const parts = parseCompound(compound);
    const el = parseHtml(`<${parts.find((p) => p.type === 'tag')?.name ?? 'div'}></div>`).children[0];
    for (const part of parts) {
      if (part.type === 'class') el.classList.add(part.name);
      if (part.type === 'attr') el.setAttribute(part.name, part.value ?? '');
    }
    (/[+~]/.test(combinator) ? node.parentElement : node).append(el);
    node = el;
  }
  node.setAttribute('style', INLINE);
  return node;
}

/**
 * Was einen Rueckfall braucht: das Element, die Eigenschaft und was daran haengt. `width`: das Fenster
 * (Vorgabe 1280). `keeps`: `ink` - die Schrift steht lesbar darauf; `covers` - die Flaeche verdeckt; `dims` - sie blendet ab;
 * `selected` - der Zustand ohne die genannte Klasse oder das Attribut sieht anders aus; `chosen` - die
 * gewaehlte Farbe ist zu sehen; `line` - die Kante steht.
 */
const COLOR_MIX_FALLBACKS = /** @type {{ own: string, selector: string, keeps: string, why: string, width?: number, state?: string }[]} */ ([
  { own: '', selector: '.page-fab:not(.page-fab--docked)', keeps: 'ink',
    why: 'das weisse Plus des Schnellknopfs auf durchsichtiger Flaeche' },
  { own: '', selector: '.toast:not(.toast--danger):not(.toast--warning)', keeps: 'ink',
    why: 'Meldungstext (helle Schrift) ohne Grund ueber der Seite' },
  { own: '', selector: '.list-bulkbar', keeps: 'ink',
    why: 'Sammelaktionen, dieselbe Glasregel wie die Meldung' },
  { own: 'calendar.css', selector: '.month-day__holiday', keeps: 'ink',
    why: 'Feiertagsname in --holi-ink (weiss) auf durchsichtiger Flaeche' },
  { own: 'calendar.css', selector: '.allday-holiday', keeps: 'ink',
    why: 'wie oben, Ganztagszeile der Woche und des Tags' },
  { own: 'documents.css', selector: '.dms-result__open', keeps: 'ink',
    why: 'Oeffnen-Zeichen in Flaechenfarbe auf dem Vorschaubild' },
  { own: 'documents.css', selector: '.document-viewer__pdf-indicator', keeps: 'ink',
    why: 'Seitenzahl ueber dem PDF ohne eigenen Grund' },
  { own: '', selector: '.search-overlay', keeps: 'covers', width: 390,
    why: 'Suchergebnisse ueber der durchscheinenden Seite' },
  { own: '', selector: '.search-overlay', keeps: 'dims',
    why: 'am Desktop die Abblendung hinter dem Suchfeld' },
  { own: '', selector: '.search-result[aria-selected="true"]', keeps: 'selected', state: 'aria-selected',
    why: 'der Treffer, den Enter oeffnet' },
  { own: '', selector: '.split-view [data-md-id].is-selected', keeps: 'selected', state: 'is-selected',
    why: 'die Zeile, deren Detail daneben steht' },
  { own: 'tasks.css', selector: '.tasks-page .task-card--selected > .task-card__main', keeps: 'selected', state: 'task-card--selected',
    why: 'die Aufgabe, deren Detail daneben steht' },
  { own: 'contacts.css', selector: '.contact-item--selected', keeps: 'selected', state: 'contact-item--selected',
    why: 'der gewaehlte Kontakt' },
  { own: 'documents.css', selector: '.document-row.is-selected', keeps: 'selected', state: 'is-selected',
    why: 'das gewaehlte Dokument' },
  { own: 'split-expenses.css', selector: '.split-group--active', keeps: 'selected', state: 'split-group--active',
    why: 'die gewaehlte Gruppe' },
  { own: 'budget.css', selector: '.budget-bar-row.is-category-selected', keeps: 'selected', state: 'is-category-selected',
    why: 'die Kategorie, nach der die Liste filtert' },
  { own: '', selector: '.filter-chip--active', keeps: 'selected', state: 'filter-chip--active',
    why: 'der aktive Filter - Flaeche, Kante und Schrift hingen alle an color-mix()' },
  { own: 'documents.css', selector: '.documents-folder-chip[data-folder-active]', keeps: 'selected', state: 'data-folder-active', width: 1023,
    why: 'der offene Ordner als Chip' },
  { own: 'documents.css', selector: '.documents-folder-chip[data-category-active]', keeps: 'selected', state: 'data-category-active', width: 767,
    why: 'die gewaehlte Kategorie als Chip' },
  { own: 'notes.css', selector: '.note-card', keeps: 'chosen',
    why: 'die Farbe der Notiz' },
  { own: 'dashboard.css', selector: '.dashboard .note-item', keeps: 'chosen',
    why: 'die Farbe der Notiz auf der Uebersicht' },
  { own: 'schedule.css', selector: '.schedule-overview__block', keeps: 'chosen',
    why: 'die Farbe der Schichtart - der Block hat keine Kante' },
  { own: 'notes.css', selector: '.note-md-box', keeps: 'line',
    why: 'die offene Checkbox einer Notiz-Checkliste - `border` faellt ganz weg' },
]);

/** Der Vollton einer Farbe auf Weiss. @param {string | null} value */
const solid = (value) => composite(color(value), [255, 255, 255]);

for (const { own, selector, keeps, why, width = 1280, state } of COLOR_MIX_FALLBACKS) {
  test(`ohne color-mix() bleibt: ${why} (#2184)`, () => {
    const el = drawn(selector);
    const base = at(width < 1024 ? PHONE : DESKTOP, { width });
    eachTheme(el.closest('html'), base, (env, theme) => {
      const of = (/** @type {Knows} */ knows, /** @type {string} */ prop) => shown(knows, own, el, prop, { base: env });
      const where = `${theme}: ${selector}`;
      if (keeps === 'line') {
        assert.match(String(of(EVERYTHING, 'border')), /color-mix\(/, `${where}: haengt nicht mehr an color-mix() - Eintrag und Rueckfall streichen`);
        assert.equal(of(NO_MIX, 'border-top-style'), 'solid', where);
        assert.ok(px(of(NO_MIX, 'border-top-width')) >= 1 && color(of(NO_MIX, 'border-top-color'))[3] === 1, where);
        return;
      }
      assert.match(String(of(EVERYTHING, 'background-color')), /color-mix\(/, `${where}: haengt nicht mehr an color-mix() - Eintrag und Rueckfall streichen`);
      const fill = of(NO_MIX, 'background-color');
      assert.ok(fill && color(fill)[3] > 0, `${where}: ohne color-mix() bleibt die Flaeche durchsichtig (${fill})`);
      if (keeps === 'ink') {
        const ink = of(NO_MIX, 'color') ?? 'var(--color-text-primary)';
        const ratio = contrastRatio(solid(cssOf(NO_MIX, own).resolve(ink, el, { env: envOf(NO_MIX, env), state: live() })), solid(fill));
        assert.ok(ratio >= 3, `${where}: Schrift ${ink} auf ${fill} nur ${ratio.toFixed(2)}:1`);
      }
      if (keeps === 'covers') assert.equal(color(fill)[3], 1, `${where}: die Flaeche deckt nicht`);
      if (keeps === 'chosen') assert.match(`${fill} ${of(NO_MIX, 'box-shadow')}`, new RegExp(CHOSEN), `${where}: von der gewaehlten Farbe ist nichts zu sehen`);
      if (keeps === 'selected') {
        const holder = el.closest(`.${state}, [${state}]`);
        const had = holder.getAttribute(state);
        if (had == null) holder.classList.remove(state); else holder.removeAttribute(state);
        try {
          assert.notEqual(of(NO_MIX, 'background-color'), fill, `${where}: gewaehlt sieht aus wie nicht gewaehlt`);
        } finally {
          if (had == null) holder.classList.add(state); else holder.setAttribute(state, had);
        }
      }
    });
  });
}

/**
 * Der Sweep fuer neue Stellen: eine Regel, die ihre Schrift fuer eine Fuellung waehlt (die Ink-Token
 * auf Vollton, die Flaechenfarbe als Schrift) und die Fuellung per color-mix() setzt, wird ohne
 * color-mix() unlesbar. Der Ruhezustand zaehlt; Hover/Fokus/Drag nicht.
 */
const INK_FOR_A_FILL = /var\(--(color-ink-on-vivid|color-text-on-accent|holi-ink|color-surface)\b/;
test('jede Schrift, die eine color-mix-Fuellung braucht, behaelt ohne color-mix() eine Flaeche (#2184)', () => {
  const bare = [];
  let seen = 0;
  for (const own of readdirSync(new URL('styles/', PUBLIC)).filter((f) => f.endsWith('.css')).sort()) {
    for (const rule of cssOf(EVERYTHING, own).rules) {
      if (!rule.decls.some((d) => d.prop === 'background-color' && /color-mix\(/i.test(d.value)) || !rule.decls.some((d) => d.prop === 'color' && INK_FOR_A_FILL.test(d.value))) continue;
      for (const selector of rule.selectors) {
        if (/:(hover|focus|focus-visible|focus-within|active)\b|drag|sortable|::/.test(selector)) continue;
        seen += 1;
        const fill = shown(NO_MIX, own, drawn(selector), 'background-color', { base: { ...DESKTOP, viewport: /max-width/.test(rule.at.join()) ? 390 : 1280 } });
        if (!fill || !color(fill)[3]) bare.push(`${own}: ${selector} (${fill})`);
      }
    }
  }
  assert.ok(seen >= 3, `Reichweite: nur ${seen} Schrift-auf-Fuellung-Regeln gefunden`);
  assert.deepEqual([...new Set(bare)], [], 'Ohne color-mix() steht diese Schrift auf einer durchsichtigen Flaeche: Rueckfall in reset.css');
});

/**
 * Der Primaerknopf laeuft ueber Tokens wie --viewport-height. Ein Rueckfall in reset.css braeuchte fuer
 * den Hover `:root .btn--primary:hover` und stiege damit ueber die Rueckmelde-Zustaende
 * `button.<zustand>:is(:enabled, :disabled)` (#2180) - ein gruener Erfolgsknopf waere unter dem Zeiger
 * wieder lila.
 */
test('der Primaerknopf ist ohne color-mix() der Vollton, und seine Rueckmeldung bleibt unter dem Zeiger stehen (#2184)', () => {
  const el = drawn('button.btn.btn--primary');
  const under = (/** @type {string[]} */ ...names) => live(new Map([[el, new Set(['enabled', ...names])]]));
  const fill = (/** @type {Knows} */ knows, /** @type {any} */ state) => shown(knows, '', el, 'background-color', { state });
  const token = (/** @type {string} */ name) => cssOf(NO_MIX).resolve(`var(${name})`, el, { env: envOf(NO_MIX), state: live() });
  assert.equal(fill(NO_MIX, under()), token('--color-accent'));
  assert.equal(fill(NO_MIX, under('hover')), token('--color-accent-hover'));
  for (const state of [under(), under('hover')]) assert.match(String(fill(EVERYTHING, state)), /^color-mix\(/, 'mit color-mix() ist er abgedunkelt');
  assert.notEqual(fill(EVERYTHING, under()), fill(EVERYTHING, under('hover')), 'und unter dem Zeiger staerker');
  for (const feedback of ['btn--success', 'btn--error-static']) {
    el.classList.add(feedback);
    for (const knows of [EVERYTHING, NO_MIX]) {
      const rest = fill(knows, under());
      assert.ok(rest && rest !== token('--color-accent'), `Reichweite: ${feedback} hat eine eigene Flaeche`);
      assert.equal(fill(knows, under('hover')), rest, `${feedback} wird unter dem Zeiger wieder zum Primaerknopf`);
    }
    el.classList.remove(feedback);
  }
});

// Bewusst ohne Rueckfall, aber nur wegen EINER Spur: die Feiertage der Schichtplan-Uebersicht verlieren
// ohne color-mix() ihre getoente Flaeche, die Schrift ist neutral, und die vom Haushalt gewaehlte Farbe
// traegt der Vollton-Punkt vor dem Namen. Faellt der Punkt weg oder wird er selbst abgetoent, verliert
// der Feiertag seine Farbe ganz (Schichtplan PR 3, Altlast 2).
test('die Feiertage der Schichtplan-Uebersicht behalten ihre Farbe ohne color-mix(): Vollton-Punkt, Schrift neutral (#2184)', () => {
  const name = drawn('.schedule-overview__holiday > span');
  name.parentElement.setAttribute('style', INLINE);
  name.removeAttribute('style');
  eachTheme(name.closest('html'), DESKTOP, (env, theme) => {
    const dot = (/** @type {string} */ prop) => shown(NO_MIX, 'schedule.css', name, prop, { base: env, pseudo: 'before' });
    assert.ok(![null, 'none'].includes(dot('content')), `${theme}: vor dem Namen steht ein Punkt`);
    assert.match(String(dot('display')), /^(?:inline-)?(?:block|flex|grid)$/, `${theme}: er nimmt eine Groesse an`);
    for (const size of ['inline-size', 'block-size']) assert.ok(px(dot(size)) > 0, `${theme}: ${size}`);
    assert.equal(dot('background-color'), CHOSEN, `${theme}: er traegt die Farbe des Feiertags`);
    for (const fade of ['opacity', 'filter', 'mix-blend-mode']) assert.ok([null, '1', 'none', 'normal'].includes(dot(fade)), `${theme}: nichts blendet ihn aus`);
    const ink = shown(NO_MIX, 'schedule.css', name.parentElement, 'color', { base: env });
    assert.ok(ink && ink !== CHOSEN && color(ink)[3] === 1, `${theme}: die Schrift haengt an keiner Flaeche (${ink})`);
  });
});
