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
 *           die UA-Regel `[popover] { display: none }` nach, und keine Regel
 *           schlaegt sie mit einem `display` an einer Popover-Klasse (#2107).
 *           Seit Phase 1a E oeffnen sie dort trotzdem: der Router laedt den
 *           Popover-Polyfill nur ohne die API, und jede Regel des offenen
 *           Zustands hat ihren Zwilling an `.\:popover-open` (5b).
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
 * Ausfuehren: node --test test/test-old-browser-fallbacks.js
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
 * Anfangswert (`max-height: none`), nicht auf den Zwilling. In aktuellem
 * Chromium mit einer unbekannten Einheit als Ersatz fuer dvh gemessen:
 * `max-height: calc(100vh - var(--x)); max-height: calc(100Xvh - var(--x))`
 * ergab `none`, ohne var() ergab derselbe Zwilling 100vh. Elf der sechzehn
 * dvh-Deklarationen trugen var(), darunter alle Hoehengrenzen der Dialoge.
 *
 * DESHALB DREI ERLAUBTE FORMEN, und der Leser unterscheidet sie:
 *   - ohne var()/env(): der vh-Zwilling davor in derselben Regel, gleiche
 *     Eigenschaft, gleicher Wert bis auf die Einheit. Dazwischen darf nur
 *     dieselbe Eigenschaft ohne dvh-Einheit stehen - so steht
 *     `height: -webkit-fill-available` zwischen 100vh und 100dvh, das ein
 *     Chromium ohne dvh (an der Untergrenze Chrome 105 bis 107) den Containing
 *     Block fuellen laesst, wo 100vh die grosse Hoehe waere (Review zu #1371). Jede andere Deklaration dazwischen bricht die Kette;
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
import { posix } from 'node:path';
import { eachRule, literalEnd, stripComments } from './css-rules.js';
import { moduleSpecifiers, withoutHtmlComments } from './source-text.js';
import { formatUnit, pickLocale } from '../public/i18n.js';
import { appSources } from './app-sources.js';
import { routerSource } from './page-files.js';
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
 * body und .app-shell tragen fuer `height` genau drei Zeilen, in genau dieser
 * Reihenfolge (Review zu #1371). Der Guard oben laesst fill-available zwischen
 * Zwilling und dvh-Zeile nur ZU - er verlangt es nicht, und ohne diesen Test
 * gingen Entfernen und Vertauschen beide gruen durch (gemessen). Jede Zeile
 * gilt fuer andere Browser: 100dvh wo dvh bekannt ist, -webkit-fill-available
 * wo nur das bekannt ist (an der Untergrenze Chrome 105 bis 107), 100vh wo
 * keins von beiden bekannt ist (an der Untergrenze kein Browser mehr - die
 * Zeile ist der letzte Halt). Vertauscht gewaenne die falsche Zeile.
 */
const IOS_HEIGHT_CHAIN = ['100vh', '-webkit-fill-available', '100dvh'];
const IOS_HEIGHT_CHAIN_CARRIERS = [
  { file: 'public/styles/reset.css', selector: 'body' },
  { file: 'public/styles/layout.css', selector: '.app-shell' },
];

test('body und .app-shell tragen die Hoehe als 100vh -> -webkit-fill-available -> 100dvh', () => {
  const wrong = [];
  for (const { file, selector } of IOS_HEIGHT_CHAIN_CARRIERS) {
    const rules = [...eachRule(read(file))].filter((rule) => rule.at.length === 0 && rule.selector === selector);
    assert.ok(rules.length > 0, `Reichweiten-Nachweis: keine Regel ${selector} in ${file} gelesen`);
    const heights = rules.flatMap((rule) => declarations(rule.body))
      .filter((decl) => decl.property === 'height')
      .map((decl) => norm(decl.value));
    if (JSON.stringify(heights) !== JSON.stringify(IOS_HEIGHT_CHAIN)) {
      wrong.push(`${file}: ${selector} { height: ${heights.join('; height: ') || '(keine)'} }`);
    }
  }
  assert.deepEqual(wrong, [],
    `body und .app-shell brauchen genau height: ${IOS_HEIGHT_CHAIN.join('; height: ')} - in dieser `
    + 'Reihenfolge. Chrome 105 bis 107 kennt -webkit-fill-available, aber kein dvh: fehlt die '
    + 'Zeile oder steht sie vor 100vh, gilt dort 100vh, auf dem Telefon die GROSSE Hoehe bei '
    + 'eingefahrener Adressleiste, und die untere Navigation liegt unter der Leiste. An beiden Stellen, weil '
    + 'fill-available sich am Containing Block misst - body mit 100vh gaebe der Shell wieder die '
    + 'grosse Hoehe:\n' + wrong.join('\n'));
});

test('die Ausnahmen haben ihren Anlass noch', () => {
  const lapsed = EXCEPTIONS.filter((ex) => !ex.stillValid());
  assert.deepEqual(lapsed.map((ex) => `${ex.file}: ${ex.selector} - ${ex.reason}`), [],
    'Der Grund dieser Ausnahme besteht nicht mehr - den Rueckfall ergaenzen und sie streichen');
});

test('--viewport-height ist 100vh und wird erst in @supports zu 100dvh', () => {
  const rules = [...eachRule(read('public/styles/tokens.css'))];
  const find = (supports) => rules.findIndex((rule) => rule.selector === ':root'
    && (supports ? rule.at.length === 1 && guardedBySupports(rule.at) : rule.at.length === 0)
    && declarations(rule.body).some((d) => d.property === '--viewport-height'));
  const base = find(false);
  const modern = find(true);
  assert.ok(base >= 0, 'tokens.css: kein --viewport-height auf :root ausserhalb von @-Bloecken');
  assert.ok(modern >= 0, 'tokens.css: kein --viewport-height in einem @supports, das dvh abfragt');
  const value = (index) => declarations(rules[index].body).find((d) => d.property === '--viewport-height').value;
  assert.equal(norm(value(base)), '100vh', 'der Grundwert ist der Rueckfall fuer Browser ohne dvh');
  assert.equal(norm(value(modern)), '100dvh');
  assert.ok(modern > base,
    'Die @supports-Regel muss HINTER dem :root-Block stehen - gleiche Spezifitaet, die spaetere gewinnt');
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
 * Der Guard liest deshalb den Stil und verlangt die dazu passende Hoehe: bei
 * `black-translucent` die lvh-Weiche, die die Kaskade gewinnt (in
 * `@media (display-mode: standalone)` hinter einem `@supports`, das lvh
 * abfragt, und in der Ladereihenfolge HINTER der Grundregel - eine lvh-Regel
 * in pwa.css verloere gegen `.app-shell { height: 100dvh }`), bei jedem
 * anderen Stil KEINE lvh-Regel im Standalone.
 */
const STANDALONE_FILL = [
  { selector: ':root', property: '--viewport-height', value: '100lvh' },
  { selector: 'body', property: 'height', value: '100lvh' },
  { selector: '.app-shell', property: 'height', value: '100lvh' },
  { selector: '.app-loading', property: 'min-height', value: '100lvh' },
];
const inStandalone = (at) => at.some((preamble) => /^@media\b/i.test(preamble)
  && /display-mode\s*:\s*standalone/i.test(preamble) && !/\bnot\b/i.test(preamble));
const guardedByLvh = (at) => at.some((preamble) => /^@supports\b/i.test(preamble)
  && !/\bnot\b/i.test(preamble) && /\d+lvh\b/i.test(preamble));

/** Der Wert von `apple-mobile-web-app-status-bar-style` in index.html, oder null. */
function statusBarStyle() {
  const html = withoutHtmlComments(read('public/index.html'));
  const tag = html.match(/<meta\b[^>]*\bname=["']apple-mobile-web-app-status-bar-style["'][^>]*>/i)?.[0];
  return tag?.match(/\bcontent=["']([^"']+)["']/i)?.[1]?.trim().toLowerCase() ?? null;
}

function indexStylesheets() {
  const html = withoutHtmlComments(read('public/index.html'));
  return [...html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi)]
    .map(([tag]) => tag.match(/\bhref=["']\/?([^"']+)["']/i)?.[1])
    .filter(Boolean)
    .map((href) => `public/${href}`);
}

test('die installierte App rechnet ihre Hoehe passend zur Statusleiste (#2417, #2390)', () => {
  const style = statusBarStyle();
  assert.ok(style, 'Reichweiten-Nachweis: index.html traegt kein apple-mobile-web-app-status-bar-style - liest der Meta-Leser noch?');
  const translucent = style === 'black-translucent';
  const files = indexStylesheets();
  assert.ok(files.includes('public/styles/layout.css'),
    'Reichweiten-Nachweis: index.html laedt layout.css nicht - liest der Link-Leser noch?');
  const sequence = files.flatMap((file) => [...eachRule(read(file))].map((rule) => ({ ...rule, file })));
  const problems = [];
  for (const { selector, property, value } of STANDALONE_FILL) {
    const carries = (rule) => rule.selector.split(',').map((s) => s.trim()).includes(selector)
      && declarations(rule.body).some((d) => d.property === property);
    let base = -1;
    let fill = -1;
    sequence.forEach((rule, index) => {
      if (!carries(rule)) return;
      const standalone = inStandalone(rule.at);
      const lvh = declarations(rule.body).find((d) => d.property === property && norm(d.value) === value);
      if (standalone && lvh) fill = index;
      else if (!standalone) base = index;
    });
    if (base < 0) {
      problems.push(`${selector} { ${property} }: keine Grundregel gelesen (Reichweiten-Nachweis)`);
    } else if (!translucent) {
      if (fill >= 0) {
        problems.push(`${selector} { ${property}: ${value} } in ${sequence[fill].file}: bei `
          + `status-bar-style "${style}" beginnt das Fenster unter der Statusleiste, lvh ist um deren Hoehe zu gross`);
      }
    } else if (fill < 0 || !guardedByLvh(sequence[fill].at)) {
      problems.push(`${selector} { ${property}: ${value} } fehlt in @media (display-mode: standalone) `
        + '> @supports (height: 100lvh)');
    } else if (fill < base) {
      problems.push(`${selector} { ${property}: ${value} } steht in ${sequence[fill].file} VOR der Grundregel `
        + `in ${sequence[base].file} und verliert die Kaskade`);
    }
  }
  assert.deepEqual(problems, [],
    `Statusleiste "${style}" und Fensterhoehe passen nicht zusammen (#2417, #2390):\n` + problems.join('\n'));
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

// DIE PILLE DER MOBILEN KAPSEL (R20, Review): sie verschiebt das aktive Ziel
// mit `translate` und schneidet mit `overflow: clip`. Ohne `translate`
// schrumpfte die Kapsel ohne den Versatz, und die Pille stuende leer. Jede
// Regel, die die Pille baut, steht deshalb in `@supports (translate: 0)`; ohne
// die Eigenschaft minimiert die Kapsel wie in R19. An der Untergrenze
// (Chrome 105, Firefox 115, Safari 15.4) kennt jeder Browser `translate`, die
// Weiche greift dort also immer; sie bleibt, weil sie die Pille an ihre
// Voraussetzung bindet statt an eine Versionsannahme.
test('die Pille der Kapsel steht nur dort, wo translate gilt', () => {
  const pillRules = [...eachRule(read('public/styles/layout.css'))].filter(({ selector, body }) => (
    /nav-item--pill/.test(selector)
    || /var\(--nav-(?:pill-width|pill-shift|item-width)/.test(body)
    || (/\.nav-bottom__items/.test(selector) && /overflow:\s*clip/.test(body))
  ));
  assert.ok(pillRules.length >= 4, `Reichweite: nur ${pillRules.length} Regeln der Pille gefunden`);
  const open = pillRules.filter(({ at }) => !at.some((a) => /^@supports \(translate: 0\)/.test(a)))
    .map(({ selector }) => selector);
  assert.deepEqual(open, [], 'Regeln der Pille ohne @supports (translate: 0)');
});

/* ──────────────────────────────────────────────────────────────────────────
 * Teil 5: Popover ohne Popover-API (#2107)
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Jedes Popover der App verlaesst sich fuer den geschlossenen Zustand auf das
 * UA-Blatt (`[popover] { display: none }`). Ein Browser ohne die API (Chrome
 * < 114, Firefox < 125, Safari < 17, also ueber der Untergrenze der Doku)
 * hat diese Regel nicht und verwirft jede Autorenregel mit
 * `:popover-open`, auch `.popover-menu:not(:popover-open)`. In einer WebView
 * mit Chrome 106 stand deshalb jedes Menue der Seite offen und fing die Klicks
 * darunter ab. reset.css reicht die UA-Regel in
 * `@supports not selector(:popover-open)` nach.
 *
 * Zwei Zusagen:
 *   1. der Rueckfall steht in einem Stylesheet, das index.html laedt;
 *   2. keine Regel, die in so einem Browser gilt, setzt `display` (ausser
 *      `none`) an einer Klasse, die im Markup ein `popover`-Attribut traegt.
 *      `[popover]` hat die Spezifitaet einer Klasse: eine spaeter geladene
 *      `.x-menu { display: flex }` schluege den Rueckfall still. Erlaubt ist
 *      `display` unter `:popover-open` (die Regel faellt dort weg) und in
 *      `@supports selector(:popover-open)`.
 */
const POPOVER_FALLBACK_AT = /^@supports not selector\(\s*:popover-open\s*\)$/;

// Selektorliste an Kommas ausserhalb von Klammern trennen.
function selectorParts(selector) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const c = selector[i];
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ',' && depth === 0) {
      parts.push(selector.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(selector.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

// Das Subjekt eines Selektors: der letzte zusammengesetzte Teil hinter dem
// letzten Kombinator. Klammerinhalte zaehlen nicht (`:not(.a .b)`).
function subjectCompound(part) {
  let flat = part;
  while (/\([^()]*\)/.test(flat)) flat = flat.replace(/\([^()]*\)/g, '');
  return flat.trim().split(/\s*[>+~]\s*|\s+/).pop();
}

/**
 * Klassen der Elemente, die ein `popover`-Attribut tragen - aus Markup in
 * Template-Literalen (`class="a b" ... popover`) und aus DOM-Code
 * (`el.className = 'a b'` vor `el.setAttribute('popover', ...)`).
 * `popovertarget` ist kein Popover.
 */
function popoverClasses(source) {
  const classes = new Set();
  const add = (list) => list.split(/\s+/)
    .filter((name) => /^[\w-]+$/.test(name))
    .forEach((name) => classes.add(name));
  for (const tag of source.matchAll(/<[a-z][\w-]*\s([^<>]*)>/gi)) {
    const attrs = tag[1];
    if (!/(?:^|\s)popover(?![\w-])/.test(attrs)) continue;
    const cls = attrs.match(/(?:^|\s)class="([^"]*)"/);
    if (cls) add(cls[1]);
  }
  for (const call of source.matchAll(/\b(\w+)\.setAttribute\(\s*['"]popover['"]/g)) {
    const before = source.slice(Math.max(0, call.index - 800), call.index);
    const assignments = [...before.matchAll(new RegExp(`\\b${call[1]}\\.className\\s*=\\s*(['"\`])([^'"\`]*)\\1`, 'g'))];
    if (assignments.length) add(assignments.at(-1)[2]);
  }
  return classes;
}

function popoverDisplayFindings(css, classes) {
  const findings = [];
  for (const { selector, body, at } of eachRule(css)) {
    if (at.some((a) => /^@supports selector\(\s*:popover-open\s*\)$/.test(a))) continue;
    const display = declarations(body).filter((d) => d.property === 'display' && !/^none\b/i.test(d.value));
    if (!display.length) continue;
    for (const part of selectorParts(selector)) {
      if (part.includes(':popover-open')) continue;
      const subject = subjectCompound(part);
      const hit = [...classes].find((name) => new RegExp(`\\.${name}(?![\\w-])`).test(subject));
      if (hit) findings.push({ selector: part, className: hit, value: display.at(-1).value });
    }
  }
  return findings;
}

const hasPopoverFallback = (css) => [...eachRule(css)].some(({ selector, body, at }) => (
  selector === '[popover]'
  && at.length === 1 && POPOVER_FALLBACK_AT.test(at[0])
  && declarations(body).some((d) => d.property === 'display' && /^none$/i.test(d.value))
));

test('Leser: Popover-Klassen aus Markup und DOM-Code, nicht aus popovertarget (erfundene Faelle)', () => {
  const names = (source) => [...popoverClasses(source)].sort();
  assert.deepEqual(names('<div class="popover-menu x-menu" id="${esc(id)}" popover role="menu">'), ['popover-menu', 'x-menu']);
  assert.deepEqual(names('<span class="tip" role="tooltip" popover="manual" hidden>'), ['tip']);
  assert.deepEqual(names('<button class="trigger" popovertarget="m">'), []);
  assert.deepEqual(names([
    "const menu = document.createElement('div');",
    "menu.className = 'ctx-menu';",
    "menu.setAttribute('role', 'menu');",
    "menu.setAttribute('popover', 'auto');",
    "button.className = 'not-a-popover';",
    "button.setAttribute('popovertarget', 'x');",
  ].join('\n')), ['ctx-menu']);
});

test('Leser: display an einer Popover-Klasse schlaegt den Rueckfall, unter :popover-open nicht (erfundene Faelle)', () => {
  const classes = new Set(['popover-menu', 'x-menu']);
  const hits = (css) => popoverDisplayFindings(css, classes).map((f) => f.selector);
  assert.deepEqual(hits('.popover-menu { display: flex }'), ['.popover-menu']);
  assert.deepEqual(hits('.page .x-menu, .other { display: grid }'), ['.page .x-menu']);
  assert.deepEqual(hits('@media (min-width: 768px) { .x-menu.is-wide { display: block } }'), ['.x-menu.is-wide']);
  assert.deepEqual(hits([
    '.popover-menu:popover-open { display: flex }',
    '.popover-menu:not(:popover-open) { display: block }',
    '.popover-menu { display: none }',
    '.popover-menu__item { display: flex }',
    '.popover-menu .row { display: flex }',
    '@supports selector(:popover-open) { .x-menu { display: flex } }',
    '.popover-menu { position: fixed }',
  ].join('\n')), []);
  assert.equal(hasPopoverFallback('@supports not selector(:popover-open) { [popover] { display: none; } }'), true);
  assert.equal(hasPopoverFallback('[popover] { display: none; }'), false);
  assert.equal(hasPopoverFallback('@supports selector(:popover-open) { [popover] { display: none; } }'), false);
  assert.equal(hasPopoverFallback('@supports not selector(:popover-open) { [popover] { opacity: 0; } }'), false);
});

test('ohne Popover-API bleibt jedes Popover zu: der Rueckfall steht im Basis-Blatt (#2107)', () => {
  const linked = [...read('public/index.html').matchAll(/<link\s[^>]*rel="stylesheet"[^>]*href="\/([^"]+\.css)"/g)]
    .map((m) => `public/${m[1]}`);
  const carriers = linked.filter((file) => hasPopoverFallback(read(file)));
  assert.ok(linked.length >= 5, `Reichweite: nur ${linked.length} Stylesheets in index.html gefunden`);
  assert.deepEqual(carriers, ['public/styles/reset.css'],
    'Genau ein von index.html geladenes Stylesheet traegt `@supports not selector(:popover-open) '
    + '{ [popover] { display: none } }` - sonst steht in einem Browser ohne Popover-API jedes Menue offen');
});

test('keine Regel setzt display an einem Popover ausserhalb von :popover-open (#2107)', () => {
  const classes = new Set();
  for (const file of appScripts()) popoverClasses(read(file)).forEach((name) => classes.add(name));
  // Reichweite: die bekannten Popover-Familien muessen gefunden werden, sonst
  // ist der Leser blind und der Test gruen ueber einer leeren Menge.
  for (const known of ['popover-menu', 'nav-sidebar__account-menu', 'documents-context-menu',
    'ydp-popover', 'note-category-overflow-tooltip', 'filter-popover', 'fasting-help__tooltip']) {
    assert.ok(classes.has(known), `Reichweite: Popover-Klasse ${known} nicht gefunden`);
  }
  const offenders = [];
  for (const file of appStylesheets()) {
    for (const f of popoverDisplayFindings(read(file), classes)) {
      offenders.push(`${file}: ${f.selector} { display: ${f.value} } (Popover-Klasse .${f.className})`);
    }
  }
  assert.deepEqual(offenders, [],
    'Diese Regel schlaegt in einem Browser ohne Popover-API den Rueckfall `[popover] { display: none }` '
    + '(reset.css) - das Panel stuende offen. `display` an einem Popover nur unter `:popover-open`:\n'
    + offenders.join('\n'));
});

/* ──────────────────────────────────────────────────────────────────────────
 * (5b) Der Popover-Polyfill (Phase 1a E, Entscheidung Ulas 09.11.2026)
 *
 * Wo die API fehlt (Chrome 105-113, Firefox 115-124, Safari 15.4-16), laedt
 * der Router `@oddbird/popover-polyfill` (utils/popover-support.ts). Zwei
 * Zusagen:
 *   1. Der Polyfill kommt NUR per dynamischem Import hinter der Probe - nie
 *      statisch, sonst laedt ihn jeder Browser (und Vite legte ihn in den
 *      Start-Chunk).
 *   2. Er kennt `:popover-open` in CSS nicht, sondern setzt die Klasse
 *      `.\:popover-open`. Jede Regel, die vom offenen Zustand abhaengt, hat
 *      ihren Zwilling an dieser Klasse im Rueckfall-Block von reset.css -
 *      sonst stuende das Menue offen, aber unsichtbar. "Jede" heisst (#2650):
 *      auch in `@media` (der Zwilling steht im selben `@media` im
 *      Rueckfall-Block, oder der Zwilling der Basisebene setzt denselben Wert),
 *      auch zusammengesetzt (`.a.b:popover-open`, `.a:popover-open .c`) und
 *      auch als Bedingung (`:has(:popover-open)`). Ein unbekannter Selektor
 *      macht die ganze Liste ungueltig - der Zwilling ist deshalb eine eigene
 *      Regel, nie ein Glied derselben Liste.
 *      Nicht verlangt: `:not(:popover-open)` allein (der geschlossene Zustand,
 *      den `[popover] { display: none }` traegt), `transition*` (ohne
 *      `@starting-style` blendet unter dem Polyfill nichts) und alles in
 *      `@starting-style` (Chrome 117, also nie zusammen mit dem Polyfill).
 * ────────────────────────────────────────────────────────────────────────── */
const POLYFILL = '@oddbird/popover-polyfill';
const NOT_OPEN_STATE = /^transition/;
// `:popover-open`, das nicht direkt in `:not(` steht.
const OPEN_PSEUDO = /(?<!:not\()(?<!\\):popover-open\b/g;

/**
 * Statische und dynamische Importe des Polyfills in einer Quelle.
 * @param {string} source
 */
function polyfillImports(source) {
  const { static: statics, dynamic } = moduleSpecifiers(source);
  const ofPolyfill = (/** @type {string} */ spec) => spec === POLYFILL || spec.startsWith(`${POLYFILL}/`);
  return { static: statics.filter(ofPolyfill), dynamic: dynamic.filter(ofPolyfill) };
}

/**
 * Schluessel aus At-Kette und Selektor: `@media (...) > .a.\:popover-open`.
 * @param {string[]} at
 * @param {string} selector
 */
const twinKey = (at, selector) => [...at.map(norm), norm(selector)].join(' > ');

/**
 * Was der Polyfill verliert: Zwilling-Schluessel -> Eigenschaft -> Wert, je
 * Regel, die vom offenen Zustand abhaengt. Der Schluessel nennt den Zwilling,
 * der verlangt ist (`:popover-open` -> `.\:popover-open`), samt `@media`-Kette.
 * @param {string} css
 */
function openStateRules(css) {
  /** @type {Map<string, Map<string, TwinValue>>} */
  const map = new Map();
  for (const { selector, body, at, layer } of eachRule(css)) {
    if (at.some((a) => /^@starting-style\b/i.test(a) || /^@supports\s+(?:not\s+)?selector\(\s*:popover-open\s*\)$/i.test(a))) continue;
    const props = declarations(body).filter((d) => !NOT_OPEN_STATE.test(d.property));
    if (!props.length) continue;
    for (const part of selectorParts(selector)) {
      if (!OPEN_PSEUDO.test(part)) continue;
      OPEN_PSEUDO.lastIndex = 0;
      const key = twinKey(at, part.replace(OPEN_PSEUDO, '.\\:popover-open'));
      const entry = map.get(key) ?? new Map();
      for (const d of props) entry.set(d.property, { value: norm(d.value), layer });
      map.set(key, entry);
    }
  }
  return map;
}

/**
 * Die Zwillinge im Rueckfall-Block, gleich verschluesselt (ohne die
 * `@supports`-Stufe selbst).
 * @param {string} css
 */
function polyfillTwins(css) {
  /** @type {Map<string, Map<string, TwinValue>>} */
  const map = new Map();
  for (const { selector, body, at, layer } of eachRule(css)) {
    if (!at.length || !POPOVER_FALLBACK_AT.test(at[0])) continue;
    for (const part of selectorParts(selector)) {
      if (!part.includes('.\\:popover-open')) continue;
      const key = twinKey(at.slice(1), part);
      const entry = map.get(key) ?? new Map();
      for (const d of declarations(body)) entry.set(d.property, { value: norm(d.value), layer });
      map.set(key, entry);
    }
  }
  return map;
}

/** @typedef {{ value: string, layer: string }} TwinValue */

/**
 * Das Ziel einer @import-Anweisung (ohne Kommentar, Leerraum normalisiert). Mit `layer(...)`,
 * `supports(...)` oder einer Medienangabe hinge die Schichtfolge am Kontext: das liest er nicht.
 * @param {string} stmt
 */
function importTarget(stmt) {
  const m = /^@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)|"([^"]*)"|'([^']*)')$/i.exec(stmt);
  if (!m) throw new Error(`Schichtfolge: nur "@import url(...);" ohne Zusatz ist lesbar, nicht "${stmt}"`);
  return (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
}

/**
 * Loest ein @import-Ziel relativ zum importierenden Blatt auf. Externe URLs,
 * data:-URIs und Pfade ausserhalb von public/ liefern null.
 * @param {string} fromFile
 * @param {string} target
 * @returns {string | null}
 */
function resolveImportPath(fromFile, target) {
  if (/^(?:https?:|data:|\/\/)/i.test(target)) return null;
  const clean = target.split(/[?#]/)[0];
  if (!clean) return null;
  const resolved = clean.startsWith('/')
    ? posix.normalize(`public/${clean.slice(1)}`)
    : posix.normalize(posix.join(posix.dirname(fromFile), clean));
  return resolved.startsWith('public/') ? resolved : null;
}

/**
 * Sammelt @layer-Deklarationen (Anweisungen und erste Bloecke) sowie @import-Regeln
 * eines Blatts in Quellreihenfolge. Kommentare, Strings und url(...) zaehlen nicht;
 * verschachtelte @layer-Regeln innerhalb einer Schicht sind Unter-Schichten und
 * fuehren keine neue Schicht auf oberster Ebene ein.
 *
 * Was er falsch einordnen wuerde, wirft: `@layer` unter @media/@supports/... (zaehlt im Browser
 * nur, wenn die Bedingung gilt) und ein `@import` hinter einem Block (verwirft der Browser).
 * @param {string} css
 * @returns {Array<{ kind: 'layer', name: string } | { kind: 'import', target: string }>}
 */
function scanLayerEvents(css) {
  const src = stripComments(css);
  /** @type {Array<{ kind: 'layer', name: string } | { kind: 'import', target: string }>} */
  const events = [];
  /** @type {boolean[]} */
  const blockIsLayer = [];
  let layerDepth = 0;
  let index = 0;
  let start = 0;
  let blockSeen = false;
  const unconditional = (/** @type {string} */ rule) => {
    if (layerDepth === 0 && blockIsLayer.length) throw new Error(`Schichtfolge: "${rule}" steht unter einer Bedingung`);
  };

  while (index < src.length) {
    const literal = literalEnd(src, index);
    if (literal > index) {
      index = literal;
      continue;
    }

    const ch = src[index];
    if (ch === ';') {
      const stmt = src.slice(start, index).trim().replace(/\s+/g, ' ');
      if (/^@import\b/i.test(stmt)) {
        if (blockSeen) throw new Error(`Schichtfolge: "${stmt}" steht hinter oder in einem Block`);
        events.push({ kind: 'import', target: importTarget(stmt) });
      } else if (layerDepth === 0) {
        if (/^@layer\s+/i.test(stmt)) {
          unconditional(stmt);
          for (const raw of stmt.slice(6).split(',')) {
            const top = raw.trim().split('.')[0].trim();
            if (top) events.push({ kind: 'layer', name: top });
          }
        }
      }
      index += 1;
      start = index;
      continue;
    }

    if (ch === '}') {
      if (blockIsLayer.pop()) layerDepth -= 1;
      index += 1;
      start = index;
      continue;
    }

    if (ch !== '{') {
      index += 1;
      continue;
    }

    blockSeen = true;
    const preamble = src.slice(start, index).trim().replace(/\s+/g, ' ');
    if (/^@layer\b/i.test(preamble)) {
      unconditional(preamble);
      const name = preamble.slice(6).trim();
      if (layerDepth === 0 && name) {
        const top = name.split('.')[0].trim();
        if (top) events.push({ kind: 'layer', name: top });
      }
      blockIsLayer.push(true);
      layerDepth += 1;
      index += 1;
      start = index;
      continue;
    }
    if (/^@(?:media|supports|container|scope|starting-style)\b/i.test(preamble)) {
      blockIsLayer.push(false);
      index += 1;
      start = index;
      continue;
    }

    let depth = 1;
    let end = index + 1;
    while (end < src.length && depth > 0) {
      const skip = literalEnd(src, end);
      if (skip > end) {
        end = skip;
        continue;
      }
      if (src[end] === '{') depth += 1;
      else if (src[end] === '}') depth -= 1;
      end += 1;
    }
    index = end;
    start = index;
  }

  return events;
}

/**
 * Die Schichten in der Reihenfolge der geladenen Stylesheets (CSS Cascade 5),
 * unten zuerst: jedes `@layer a, b;` und jeder erste `@layer x {`-Block in
 * Quellreihenfolge (mit `@import` an Ort und Stelle). Doppelte Namen behalten
 * ihre erste Position. Die Basisebene ohne Schicht steht ganz oben - eine
 * ungeschichtete Regel schlaegt jede benannte Schicht (im echten Bestand
 * verbietet sie test:layer-boundary).
 * @param {string[]} files
 * @param {(file: string) => string} readSheet
 * @returns {string[]}
 */
function layerOrderFromSheets(files, readSheet) {
  /** @type {string[]} */
  const order = [];
  /** @type {Set<string>} */
  const seenLayers = new Set();
  /** @type {Set<string>} */
  const visited = new Set();

  const addLayer = (/** @type {string} */ name) => {
    if (!name || seenLayers.has(name)) return;
    seenLayers.add(name);
    order.push(name);
  };

  const visit = (/** @type {string} */ file) => {
    if (visited.has(file)) return;
    visited.add(file);
    for (const event of scanLayerEvents(readSheet(file))) {
      if (event.kind === 'layer') {
        addLayer(event.name);
        continue;
      }
      const next = resolveImportPath(file, event.target);
      if (next) visit(next);
    }
  };

  for (const file of files) visit(file);
  order.push('');
  return order;
}

const loadedStylesheets = () => [...new Set([...indexStylesheets(), ...appStylesheets()])];
const LAYER_ORDER = layerOrderFromSheets(loadedStylesheets(), read);
/** Der Rang einer Schicht; ein unbekannter Name ist ein Fehler, kein stiller Rang -1. */
const layerRank = (/** @type {string} */ layer) => {
  const rank = LAYER_ORDER.indexOf(layer.split('.')[0]);
  if (rank < 0) throw new Error(`@layer ${layer} steht nicht in der berechneten Schichtfolge (${LAYER_ORDER.join(', ')})`);
  return rank;
};

/**
 * Was an den Zwillingen fehlt: `<Schluessel> { prop }` je fehlender Eigenschaft.
 * Eine Regel in `@media` ist gedeckt, wenn ihr Zwilling im selben `@media`
 * steht oder der Zwilling der Basisebene denselben Wert setzt. Und der
 * Zwilling steht in keiner tieferen Schicht als die Regel: steht ein
 * Seitenblatt in `@layer pages`, schlaegt seine geschlossene Grundregel einen
 * Zwilling aus `components` unabhaengig von der Spezifitaet.
 * @param {Map<string, Map<string, TwinValue>>} open
 * @param {Map<string, Map<string, TwinValue>>} twins
 */
function missingTwins(open, twins) {
  const missing = [];
  const covers = (/** @type {TwinValue | undefined} */ twin, /** @type {TwinValue} */ rule) => (
    twin !== undefined && layerRank(twin.layer) >= layerRank(rule.layer)
  );
  for (const [key, props] of open) {
    const baseKey = key.split(' > ').filter((step) => !step.startsWith('@')).join(' > ');
    for (const [prop, rule] of props) {
      if (covers(twins.get(key)?.get(prop), rule)) continue;
      const base = twins.get(baseKey)?.get(prop);
      if (baseKey !== key && base?.value === rule.value && covers(base, rule)) continue;
      missing.push(`${key} { ${prop} }`);
    }
  }
  return missing.sort();
}

test('Leser: Schichtfolge aus @layer-Anweisungen, Bloecken, @import und Kommentaren (erfundene Faelle)', () => {
  /** @param {Record<string, string>} map */
  const readerOf = (map) => (/** @type {string} */ file) => {
    if (!(file in map)) throw new Error(`unerwarteter Dateizugriff: ${file}`);
    return map[file];
  };
  const order = (/** @type {string[]} */ files, /** @type {Record<string, string>} */ map) => (
    layerOrderFromSheets(files, readerOf(map))
  );

  // Mehrere @layer-Anweisungen; doppelte Namen behalten ihre erste Position.
  assert.deepEqual(
    order(['public/styles/tokens.css'], {
      'public/styles/tokens.css': [
        '@layer first, second;',
        '@layer second, third, first;',
        '@layer fourth.sub, third.other;',
      ].join('\n'),
    }),
    ['first', 'second', 'third', 'fourth', ''],
  );

  // @layer-Block vor der Anweisung und in einem anderen geladenen Blatt;
  // verschachtelte Unter-Schichten zaehlen nicht.
  assert.deepEqual(
    order(['public/styles/early.css', 'public/styles/tokens.css', 'public/styles/late.css'], {
      'public/styles/early.css': '@layer extra { .a { color: red; } }',
      'public/styles/tokens.css': [
        '@layer pre { @layer nested { .b { color: blue; } } }',
        '@layer base, pre, components;',
        '@layer { .anon { color: green; } }',
      ].join('\n'),
      'public/styles/late.css': '@layer pages { .d { color: black; } }',
    }),
    ['extra', 'pre', 'base', 'components', 'pages', ''],
  );

  // @import wirkt an seiner Stelle, zyklisch und doppelt bricht ab.
  assert.deepEqual(
    order(['public/styles/tokens.css', 'public/styles/app.css'], {
      'public/styles/tokens.css': '@import url("/styles/imported.css");\n@layer after-import;',
      'public/styles/imported.css': '@import "./deep.css";\n@layer mid { .m { color: red; } }',
      'public/styles/deep.css': '@import "/styles/tokens.css";\n@layer deep;',
      'public/styles/app.css': [
        '@import url("https://example.com/ignored.css");',
        '@layer tail;',
      ].join('\n'),
    }),
    ['deep', 'mid', 'after-import', 'tail', ''],
  );

  // Block-Kommentare, /* in einem Block-Kommentar und Strings mit falschem @layer-Text zaehlen nicht.
  assert.deepEqual(
    order(['public/styles/tokens.css'], {
      'public/styles/tokens.css': [
        '/* @layer fake, also-fake; */',
        '/*',
        '  @layer multi-line { .x { color: red; } }',
        '*/',
        '/* outer /* @layer inside-open; */',
        '.a { content: "@layer in-string;"; }',
        '.b { content: "/*"; }',
        '@layer real;',
        '.c { content: "*/"; }',
      ].join('\n'),
    }),
    ['real', ''],
  );

  // Was von Bedingung, Kontext oder Platz abhaengt, wirft, statt eine falsche Folge zu nennen.
  for (const [css, message] of /** @type {Array<[string, RegExp]>} */ ([
    ['@media not all { @layer pages; }', /unter einer Bedingung/],
    ['@supports (zz: 1) { @layer pages { .a { color: red; } } }', /unter einer Bedingung/],
    ['@import url("/styles/x.css") layer(ext);', /ohne Zusatz/],
    ['@import url("/styles/x.css") layer;', /ohne Zusatz/],
    ['@import url("/styles/x.css") print;', /ohne Zusatz/],
    ['@layer first { } @import url("/styles/x.css");', /hinter oder in einem Block/],
    ['.a { color: red; } @import url("/styles/x.css");', /hinter oder in einem Block/],
    ['@media print { @import url("/styles/x.css"); }', /hinter oder in einem Block/],
  ])) {
    assert.throws(() => order(['public/styles/a.css'], { 'public/styles/a.css': css, 'public/styles/x.css': '' }), message, css);
  }
  assert.deepEqual(order(['public/styles/a.css'], {
    'public/styles/a.css': '@layer a { @media print { @layer sub { .a { color: red; } } } }',
  }), ['a', ''], 'eine Bedingung in einer Schicht bleibt erlaubt');
});

test('Leser: Polyfill-Importe und Zwillinge des offenen Zustands (erfundene Faelle)', () => {
  assert.deepEqual(polyfillImports("import '@oddbird/popover-polyfill';"), { static: [POLYFILL], dynamic: [] });
  assert.deepEqual(polyfillImports("const m = await import('@oddbird/popover-polyfill/fn');"), { static: [], dynamic: [`${POLYFILL}/fn`] });
  assert.deepEqual(polyfillImports("// import '@oddbird/popover-polyfill';\nimport x from '/x.js';"), { static: [], dynamic: [] });
  const open = openStateRules([
    '.a:popover-open { display: flex; transition: none }',
    '.b:popover-open, .c:popover-open { opacity: 1 }',
    '.d:not(:popover-open) { opacity: 0 }',
    '@media (max-width: 1px) { .a:popover-open { display: grid } .b:popover-open { opacity: 1 } }',
    '.f:popover-open { color: red }',
    '.g.h:popover-open { display: grid }',
    '.i:popover-open .j { opacity: 1 }',
    '.k:not(:has(:popover-open)) { translate: 0 -1px }',
    '@starting-style { .a:popover-open { opacity: 0 } }',
    '@supports selector(:popover-open) { .l:popover-open { opacity: 1 } }',
  ].join('\n'));
  assert.deepEqual([...open.keys()].sort(), [
    '.a.\\:popover-open', '.b.\\:popover-open', '.c.\\:popover-open', '.f.\\:popover-open',
    '.g.h.\\:popover-open', '.i.\\:popover-open .j', '.k:not(:has(.\\:popover-open))',
    '@media (max-width: 1px) > .a.\\:popover-open', '@media (max-width: 1px) > .b.\\:popover-open',
  ]);
  assert.deepEqual([...(open.get('.a.\\:popover-open')?.keys() ?? [])], ['display'], 'transition zaehlt nicht');
  const twins = polyfillTwins([
    '@supports not selector(:popover-open) {',
    '  .a.\\:popover-open, .b.\\:popover-open { display: flex; opacity: 1 }',
    '  .f.\\:popover-open { color: red } .g.h.\\:popover-open { display: grid }',
    '  .i.\\:popover-open .j { opacity: 1 }',
    '  @media (max-width: 1px) { .k:not(:has(.\\:popover-open)) { translate: 0 -1px } }',
    '}',
    '.c.\\:popover-open { opacity: 1 }',
  ].join('\n'));
  assert.deepEqual(missingTwins(open, twins), [
    '.c.\\:popover-open { opacity }',
    '.k:not(:has(.\\:popover-open)) { translate }',
    '@media (max-width: 1px) > .a.\\:popover-open { display }',
  ], 'ausserhalb des Rueckfall-Blocks zaehlt nichts; in @media deckt die Basis nur denselben Wert; '
    + 'ein Zwilling in einem anderen @media deckt nicht');
  // Schicht: die Regel steht in `pages`, ein Zwilling aus `components` verliert gegen ihre Grundregel.
  const inPages = openStateRules('@layer pages { .m { opacity: 0 } .m:popover-open { opacity: 1 } }');
  const twinIn = (/** @type {string} */ layer) => polyfillTwins(
    `@layer ${layer} { @supports not selector(:popover-open) { .m.\\:popover-open { opacity: 1 } } }`);
  assert.deepEqual(missingTwins(inPages, twinIn('components')), ['.m.\\:popover-open { opacity }'], 'ein tieferer Zwilling deckt nicht');
  assert.deepEqual(missingTwins(inPages, twinIn('pages')), [], 'derselbe Rang deckt');
  assert.deepEqual(missingTwins(openStateRules('@layer components { .m:popover-open { opacity: 1 } }'), twinIn('pages')), [], 'ein hoeherer deckt');
  const unlayered = polyfillTwins('@supports not selector(:popover-open) { .m.\\:popover-open { opacity: 1 } }');
  assert.deepEqual(missingTwins(inPages, unlayered), [], 'die Basisebene ohne Schicht steht ueber jeder Schicht');
  assert.deepEqual(missingTwins(openStateRules('.m:popover-open { opacity: 1 }'), twinIn('extensions')), ['.m.\\:popover-open { opacity }'],
    'gegen eine ungeschichtete Regel deckt keine Schicht');
  assert.throws(() => missingTwins(openStateRules('@layer pagez { .m:popover-open { opacity: 1 } }'), twinIn('pages')), /@layer pagez/,
    'ein unbekannter Schichtname faellt auf, statt den Rang still auszulassen');
});

test('der Popover-Polyfill laedt nur dynamisch und nur hinter der Probe', () => {
  const sites = [];
  for (const file of appScripts()) {
    const found = polyfillImports(read(file));
    if (found.static.length || found.dynamic.length) sites.push({ file, ...found });
  }
  assert.deepEqual(sites.map((x) => x.file), ['public/utils/popover-support.ts'], 'genau eine Stelle laedt den Polyfill');
  assert.deepEqual(sites[0].static, [], 'statisch geladen, laedt ihn jeder Browser');
  assert.deepEqual(sites[0].dynamic, [`${POLYFILL}/fn`]);
  const source = read('public/utils/popover-support.ts');
  const fn = source.slice(source.indexOf('export async function ensurePopoverApi('));
  const probe = fn.indexOf('if (!needsPopoverPolyfill()) return false;');
  assert.ok(probe > 0 && probe < fn.indexOf(`import('${POLYFILL}/fn')`), 'der Import steht hinter der Probe');
  // Der Router wartet vor dem ersten Seitenaufbau darauf.
  const router = routerSource();
  const ready = router.indexOf('const popoverReady = ensurePopoverApi();');
  const awaited = router.indexOf('await popoverReady;');
  assert.ok(ready > 0 && awaited > ready && awaited < router.indexOf('navigate(location.pathname, false)', awaited),
    'router.ts setzt den Polyfill vor der ersten Navigation');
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

test('jede Regel des offenen Popovers hat ihren Zwilling fuer den Polyfill in reset.css, in ihrer Schicht', () => {
  /** @type {Map<string, Map<string, TwinValue>>} */
  const open = new Map();
  const resetTwins = polyfillTwins(read('public/styles/reset.css'));
  /** @type {string[]} */
  const missing = [];
  for (const file of appStylesheets()) {
    // Je Blatt, damit jede Regel ihre eigene Schicht traegt: ein Seitenblatt in
    // `@layer pages` braucht seinen Zwilling in reset.css in `@layer pages`.
    const own = openStateRules(read(file));
    for (const [key, props] of own) open.set(key, new Map([...(open.get(key) ?? []), ...props]));
    missing.push(...missingTwins(own, resetTwins).map((m) => `${file}: ${m}`));
  }
  assert.deepEqual(LAYER_ORDER, [
    'popover-polyfill', 'tokens', 'reset', 'base', 'components',
    'pages', 'utilities', 'extensions', '',
  ], 'die berechnete Schichtfolge der echten Stylesheets entspricht der erwarteten Reihenfolge');
  for (const known of ['popover-menu', 'filter-popover', 'ydp-popover', 'documents-context-menu']) {
    assert.ok(open.has(`.${known}.\\:popover-open`), `Reichweite: keine Regel .${known}:popover-open gefunden`);
  }
  // Reichweite in @media und an einer Bedingung (#2650).
  assert.ok([...open.keys()].some((key) => key.startsWith('@media')), 'Reichweite: keine Regel in @media gelesen');
  assert.ok([...open.keys()].some((key) => key.includes(':has(.\\:popover-open)')), 'Reichweite: keine :has(:popover-open)-Regel gelesen');
  assert.deepEqual(missing.sort(), [],
    'Mit dem Popover-Polyfill traegt ein offenes Popover die Klasse `.\\:popover-open`, `:popover-open` gilt dort nicht. '
    + 'Diese Zwillinge fehlen im Block `@supports not selector(:popover-open)` in reset.css, in der Schicht ihres Blatts '
    + 'oder hoeher - das Menue stuende offen, aber unsichtbar');
  const base = [...eachRule(read('public/styles/reset.css'))]
    .find((r) => r.selector === '[popover].\\:popover-open' && r.at.length === 1 && POPOVER_FALLBACK_AT.test(r.at[0]));
  assert.ok(base, 'reset.css: `[popover].\\:popover-open` im Rueckfall-Block fehlt');
  assert.match(base.body, /z-index:\s*var\(--z-top-layer\)/, 'ohne Top-Layer hebt der z-index das offene Popover ueber Dialoge und Meldungen');
  assert.match(read('public/styles/tokens.css'), /--z-top-layer:\s*2147483647;/, 'tokens.css: --z-top-layer steht fuer die Top Layer, der groesste z-index');
});

/* ──────────────────────────────────────────────────────────────────────────
 * (6) Wand-Modus ohne dvh (#2183)
 *
 * Die Wand stand mit `min-height: 100dvh` da. Chrome < 108 verwirft die
 * Zeile, und ein vh-Zwilling ist auf der Wand verboten (test:frontend-audit,
 * Wand-Guard: auf dem Telefon ist 100vh die GROSSE Hoehe). Ergebnis auf einem
 * Wandrahmen mit Android-WebView 106: die Wand war so hoch wie ihr Inhalt, und
 * Datenstand, Kuechentimer und Ausstieg standen mitten im Bild.
 *
 * Die Shell hat die Hoehe schon, mit Rueckfallkette (100vh ->
 * -webkit-fill-available -> 100dvh), und `.page-transition` reicht sie als
 * `height: 100%` durch. Die Wand fuellt diesen Platz ueber `min-height: 100%`
 * an der Seite und Flex darunter - in jedem Browser, ohne Viewport-Einheit.
 * ────────────────────────────────────────────────────────────────────────── */
const wallRule = (css, selector) => [...eachRule(css)]
  .find((r) => !r.at.length && r.selector.replace(/\s+/g, ' ').trim() === selector);
const decl = (rule, property) => (rule ? declarations(rule.body).filter((d) => d.property === property).at(-1)?.value : undefined);

test('die Wand nimmt ihre Hoehe von der Shell, nicht vom Viewport (#2183)', () => {
  const css = read('public/styles/dashboard.css');
  const viewportHeight = /(?<![\w.])(?:\d*\.)?\d+[dsl]?vh\b/i;
  const wallHeights = [...eachRule(css)]
    .filter((r) => /(^|[\s,])\.wall(?![\w-])/.test(r.selector))
    .flatMap((r) => declarations(r.body)
      .filter((d) => /^(min-|max-)?height$/.test(d.property) && viewportHeight.test(d.value))
      .map((d) => `${r.selector.trim()} { ${d.text} }`));
  assert.deepEqual(wallHeights, [],
    'Die Wand-Flaeche haengt ihre Hoehe an eine Viewport-Einheit - ohne dvh (Chrome < 108) ist sie '
    + 'dann so hoch wie ihr Inhalt und der Fuss steht mitten im Bild:\n' + wallHeights.join('\n'));

  // Die Kette von der Shell bis zur Flaeche, Glied fuer Glied.
  assert.equal(decl(wallRule(read('public/styles/layout.css'), '.page-transition'), 'height'), '100%',
    '.page-transition reicht die Hoehe der Shell nicht mehr durch - min-height: 100% darunter griffe ins Leere');
  const page = wallRule(css, '.dashboard--wall');
  assert.equal(decl(page, 'min-height'), '100%', '.dashboard--wall fuellt die Hoehe der Shell nicht');
  const shell = wallRule(css, '.dashboard--wall .dashboard-shell');
  assert.equal(decl(shell, 'display'), 'flex', 'die Shell der Wand reicht die Hoehe nicht weiter (display: flex)');
  assert.equal(decl(shell, 'flex-direction'), 'column');
  assert.match(decl(shell, 'flex') || '', /^1\b/, 'die Shell der Wand waechst nicht in die Seite (flex: 1 ...)');
  assert.match(decl(wallRule(css, '.wall'), 'flex') || '', /^1\b/, 'die Wand-Flaeche waechst nicht in die Shell (flex: 1 ...)');
});

/* ──────────────────────────────────────────────────────────────────────────
 * (7) color-mix() ohne Unterstuetzung (#2184; Entscheidung 25.10.2026:
 *     gezielte Rueckfaelle)
 *
 * Chrome < 111, Firefox < 113, Safari < 16.2 kennen color-mix() nicht. Fast
 * jede Stelle traegt ein var(): die Deklaration gilt beim Parsen als gueltig,
 * gewinnt die Kaskade und faellt erst beim Berechnen auf ihren Anfangswert -
 * eine Flaeche wird durchsichtig, ein `border` verschwindet ganz. Ein Zwilling
 * davor (das dvh-Muster) wirkt deshalb nicht.
 *
 * Die meisten der rund 270 Stellen kosten dort nur Tonung, und das ist die
 * Zusage der Zeile "Starts, every screen opens, scrolls" in
 * docs/installation.md. Einen Rueckfall bekommt nur, was INFORMATION verliert:
 * Schrift, die ohne ihre Flaeche unlesbar wird (weiss auf durchsichtig), eine
 * Auswahl, die nur an der Tonung hing, eine Flaeche, die Inhalt verdecken muss,
 * eine vom Nutzer gewaehlte Farbe ohne andere Spur, eine leere Checkbox ohne
 * Rand. Alle Rueckfaelle stehen in EINEM Block in reset.css (neben dem
 * Popover-Rueckfall, im zweiten Blatt nach den Tokens) und nehmen nur
 * Token-Werte. Sie muessen die color-mix-Regeln der spaeter geladenen Blaetter
 * schlagen, also hoehere Spezifitaet (`:root ` davor).
 *
 * Bewusst ohne Rueckfall (Spur bleibt): Kalendertermine (farbige Kante),
 * Segment-Steuerungen und Unter-Reiter (eigene Flaeche + Schatten), Auswahl
 * mit Modulkante (Gesundheit, Widget-Groesse), Dialog-Hintergruende (der Dialog
 * hat seine eigene Flaeche), Skelette, Glyphen-Schimmer, Hover/Fokus/Drag.
 * ────────────────────────────────────────────────────────────────────────── */
const COLOR_MIX_FALLBACK_AT = /^@supports not \(color: color-mix\(in srgb, red, red\)\)$/;

/**
 * Was einen Rueckfall braucht. `selector` ist ein Teil der Quell-Selektorliste,
 * wortgleich; `property` die Eigenschaft der color-mix-Zeile dort. Bedingungen
 * aus `@media`/`@container` der Quelle muss der Rueckfall wiederholen.
 */
const COLOR_MIX_FALLBACKS = [
  // Schrift auf einer Fuellung: ohne sie unlesbar. (Der Primaerknopf fuellt sich
  // aus einem Token, eigener Test unten.)
  { file: 'public/styles/glass.css', selector: '.page-fab:not(.page-fab--docked)', property: 'background-color',
    why: 'das weisse Plus des Schnellknopfs auf durchsichtiger Flaeche' },
  { file: 'public/styles/glass.css', selector: '.toast:not(.toast--danger):not(.toast--warning)', property: 'background-color',
    why: 'Meldungstext (helle Schrift) ohne Grund ueber der Seite' },
  { file: 'public/styles/glass.css', selector: '.list-bulkbar', property: 'background-color',
    why: 'Sammelaktionen, dieselbe Glasregel wie die Meldung' },
  { file: 'public/styles/calendar.css', selector: '.month-day__holiday', property: 'background',
    why: 'Feiertagsname in --holi-ink (weiss) auf durchsichtiger Flaeche' },
  { file: 'public/styles/calendar.css', selector: '.allday-holiday', property: 'background',
    why: 'wie oben, Ganztagszeile der Woche und des Tags' },
  { file: 'public/styles/documents.css', selector: '.dms-result__open', property: 'background',
    why: 'Oeffnen-Zeichen in Flaechenfarbe auf dem Vorschaubild' },
  { file: 'public/styles/documents.css', selector: '.document-viewer__pdf-indicator', property: 'background',
    why: 'Seitenzahl ueber dem PDF ohne eigenen Grund' },
  // Flaechen, die Inhalt verdecken muessen.
  { file: 'public/styles/layout.css', selector: '.search-overlay', property: 'background-color',
    why: 'Suchergebnisse ueber der durchscheinenden Seite' },
  { file: 'public/styles/layout.css', selector: '.search-overlay', property: 'background-color',
    media: '@media (min-width: 768px)', why: 'am Desktop die Abblendung hinter dem Suchfeld' },
  // Auswahl, die nur an der Tonung hing.
  { file: 'public/styles/layout.css', selector: '.search-result[aria-selected="true"]', property: 'background-color',
    why: 'der Treffer, den Enter oeffnet' },
  { file: 'public/styles/layout.css', selector: '.split-view [data-md-id].is-selected', property: 'background-color',
    media: '@container module-surface (min-width: 65rem)', why: 'die Zeile, deren Detail daneben steht' },
  { file: 'public/styles/tasks.css', selector: '.tasks-page .task-card--selected > .task-card__main', property: 'background-color',
    why: 'die Aufgabe, deren Detail daneben steht' },
  { file: 'public/styles/contacts.css', selector: '.contact-item--selected', property: 'background-color',
    why: 'der gewaehlte Kontakt' },
  { file: 'public/styles/documents.css', selector: '.document-row.is-selected', property: 'background-color',
    why: 'das gewaehlte Dokument' },
  { file: 'public/styles/split-expenses.css', selector: '.split-group--active', property: 'background',
    why: 'die gewaehlte Gruppe' },
  { file: 'public/styles/budget.css', selector: '.budget-bar-row.is-category-selected', property: 'background',
    why: 'die Kategorie, nach der die Liste filtert' },
  { file: 'public/styles/filter-chip.css', selector: '.filter-chip--active', property: 'background-color',
    why: 'der aktive Filter - Flaeche, Kante und Schrift hingen alle an color-mix()' },
  { file: 'public/styles/documents.css', selector: '.documents-folder-chip[data-folder-active]', property: 'background-color',
    media: '@media (max-width: 1023px)', why: 'der offene Ordner als Chip' },
  { file: 'public/styles/documents.css', selector: '.documents-folder-chip[data-category-active]', property: 'background-color',
    media: '@media (max-width: 767px)', why: 'die gewaehlte Kategorie als Chip' },
  // Vom Nutzer gewaehlte Farbe ohne andere Spur.
  { file: 'public/styles/notes.css', selector: '.note-card', property: 'background',
    why: 'die Farbe der Notiz' },
  { file: 'public/styles/glass.css', selector: '.dashboard .note-item', property: 'background-color',
    why: 'die Farbe der Notiz auf der Uebersicht' },
  { file: 'public/styles/schedule.css', selector: '.schedule-overview__block', property: 'background',
    why: 'die Farbe der Schichtart - der Block hat keine Kante' },
  // Leerer Zustand ohne Rand.
  { file: 'public/styles/typography.css', selector: '.note-md-box', property: 'border',
    why: 'die offene Checkbox einer Notiz-Checkliste - `border` faellt ganz weg' },
];

// Spezifitaet (a, b, c) eines einzelnen Selektors. Reicht fuer die Formen der
// App: :not()/:is()/:has() zaehlen ihr Argument, :where() nichts.
function specificity(selector) {
  let s = selector;
  let a = 0; let b = 0; let c = 0;
  const add = ([x, y, z]) => { a += x; b += y; c += z; };
  for (;;) {
    const m = s.match(/:(not|is|has|where)\(([^()]*)\)/);
    if (!m) break;
    if (m[1] !== 'where') {
      const inner = selectorParts(m[2]).map(specificity)
        .sort((p, q) => (q[0] - p[0]) || (q[1] - p[1]) || (q[2] - p[2]))[0] || [0, 0, 0];
      add(inner);
    }
    s = s.replace(m[0], ' ');
  }
  s = s.replace(/"[^"]*"|'[^']*'/g, '');
  a += (s.match(/#[\w-]+/g) || []).length;
  b += (s.match(/\.[\w-]+/g) || []).length + (s.match(/\[[^\]]*\]/g) || []).length
    + (s.match(/(?<!:):(?!:)[\w-]+/g) || []).length;
  c += (s.match(/::[\w-]+/g) || []).length
    + (s.replace(/\[[^\]]*\]/g, '').match(/(?:^|[\s>+~(])([a-z][\w-]*)/gi) || []).length;
  return [a, b, c];
}
const higher = (p, q) => p[0] !== q[0] ? p[0] > q[0] : p[1] !== q[1] ? p[1] > q[1] : p[2] > q[2];
const family = (property) => (/^background(-color)?$/.test(property) ? 'background'
  : /^border(-color)?$/.test(property) ? 'border' : property);
const conditions = (at) => at.filter((a) => /^@(media|container)\b/.test(a)).map(norm);

/** Die Rueckfall-Regeln eines Blatts: nur im color-mix-@supports. */
function colorMixFallbackRules(css) {
  return [...eachRule(css)].filter(({ at }) => at.length
    && COLOR_MIX_FALLBACK_AT.test(at[0].replace(/\s+/g, ' ').trim()));
}

/** Wirkt ein Rueckfall fuer diesen Eintrag? Liefert den Grund, wenn nicht. */
function fallbackProblem(entry, fallbackRules) {
  const want = entry.media ? [norm(entry.media)] : [];
  const candidates = fallbackRules.filter((r) => JSON.stringify(conditions(r.at)) === JSON.stringify(want));
  for (const rule of candidates) {
    const part = selectorParts(rule.selector).find((p) => p.replace(/^:root\s+/, '') === entry.selector);
    if (!part) continue;
    const ds = declarations(rule.body).filter((d) => family(d.property) === family(entry.property));
    if (!ds.length) return `${part}: setzt ${entry.property} nicht`;
    if (ds.some((d) => /color-mix\(/i.test(d.value))) return `${part}: der Rueckfall nimmt selbst color-mix()`;
    if (entry.layer !== undefined && layerRank(rule.layer) < layerRank(entry.layer)) {
      return `${part}: steht in @layer ${rule.layer}, die Quelle in @layer ${entry.layer} - die Quelle gewinnt unabhaengig von der Spezifitaet`;
    }
    if (!higher(specificity(part), specificity(entry.selector))) {
      return `${part}: Spezifitaet (${specificity(part).join(",")}) schlaegt ${entry.selector} (${specificity(entry.selector).join(",")}) nicht`;
    }
    return null;
  }
  return 'kein Rueckfall' + (entry.media ? ` unter ${entry.media}` : '');
}

test('Leser: Spezifitaet und color-mix-Rueckfaelle (erfundene Faelle)', () => {
  assert.deepEqual(specificity('.a'), [0, 1, 0]);
  assert.deepEqual(specificity(':root .a'), [0, 2, 0]);
  assert.deepEqual(specificity('.a:not(.b):not(.c)'), [0, 3, 0]);
  assert.deepEqual(specificity('.a [data-x].b'), [0, 3, 0]);
  assert.deepEqual(specificity('.a > .b::before'), [0, 2, 1]);
  assert.deepEqual(specificity('dialog.a::backdrop'), [0, 1, 2]);
  assert.deepEqual(specificity('.a:where(.b, .c)'), [0, 1, 0]);
  assert.deepEqual(specificity('.a[aria-selected="true"]'), [0, 2, 0]);

  const entry = { selector: '.a', property: 'background-color' };
  const rules = (css) => colorMixFallbackRules(css);
  const at = '@supports not (color: color-mix(in srgb, red, red))';
  assert.equal(fallbackProblem(entry, rules(`${at} { :root .a { background-color: var(--x); } }`)), null);
  assert.equal(fallbackProblem(entry, rules(`${at} { :root .z, :root .a { background: var(--x); } }`)), null,
    'background und background-color sind dieselbe Familie, Selektorlisten zaehlen');
  assert.match(fallbackProblem(entry, rules(`${at} { .a { background-color: var(--x); } }`)), /Spezifitaet/);
  assert.match(fallbackProblem(entry, rules(`${at} { :root .a { color: red; } }`)), /setzt background-color nicht/);
  assert.match(fallbackProblem(entry, rules(`${at} { :root .a { background-color: color-mix(in srgb, red, blue); } }`)), /selbst color-mix/);
  assert.match(fallbackProblem(entry, rules(':root .a { background-color: var(--x); }')), /kein Rueckfall/);
  assert.match(fallbackProblem(entry, rules(`@supports (color: color-mix(in srgb, red, red)) { :root .a { background-color: var(--x); } }`)), /kein Rueckfall/);
  const media = { ...entry, media: '@media (min-width: 768px)' };
  assert.match(fallbackProblem(media, rules(`${at} { :root .a { background-color: var(--x); } }`)), /unter @media/);
  assert.equal(fallbackProblem(media, rules(`${at} { @media (min-width: 768px) { :root .a { background-color: var(--x); } } }`)), null);
  // Schicht: die Quelle steht in `pages`, ein Rueckfall aus `components` verliert unabhaengig von der Spezifitaet.
  const inPages = { ...entry, layer: 'pages' };
  assert.match(fallbackProblem(inPages, rules(`@layer components { ${at} { :root .a { background-color: var(--x); } } }`)) ?? 'kein Befund', /@layer components/);
  assert.equal(fallbackProblem(inPages, rules(`@layer pages { ${at} { :root .a { background-color: var(--x); } } }`)), null);
});

test('ohne color-mix() bleibt lesbar, was nur an der Tonung hing: die Rueckfaelle stehen im Basis-Blatt (#2184)', () => {
  const linked = [...read('public/index.html').matchAll(/<link\s[^>]*rel="stylesheet"[^>]*href="\/([^"]+\.css)"/g)]
    .map((m) => `public/${m[1]}`);
  const carriers = linked.filter((file) => colorMixFallbackRules(read(file)).length);
  assert.deepEqual(carriers, ['public/styles/reset.css'],
    'Genau ein von index.html geladenes Blatt traegt die color-mix-Rueckfaelle '
    + '(`@supports not (color: color-mix(in srgb, red, red))`) - verstreut verliert man den Ueberblick');
  // Und nirgends sonst: ein Modulblatt laedt spaeter und fiele aus der Liste.
  const elsewhere = appStylesheets().filter((file) => file !== 'public/styles/reset.css'
    && colorMixFallbackRules(read(file)).length);
  assert.deepEqual(elsewhere, [], 'color-mix-Rueckfaelle ausserhalb von reset.css');

  const fallbackRules = colorMixFallbackRules(read('public/styles/reset.css'));
  const problems = [];
  for (const entry of COLOR_MIX_FALLBACKS) {
    // Die Quelle besteht noch: sonst ist der Eintrag ueberfluessig.
    const source = [...eachRule(read(entry.file))].find((r) => selectorParts(r.selector).includes(entry.selector)
      && JSON.stringify(conditions(r.at)) === JSON.stringify(entry.media ? [norm(entry.media)] : [])
      && declarations(r.body).some((d) => d.property === entry.property && /color-mix\(/i.test(d.value)));
    if (!source) {
      problems.push(`${entry.file}: ${entry.selector} { ${entry.property}: color-mix(...) } besteht nicht mehr - Eintrag und Rueckfall streichen`);
      continue;
    }
    const problem = fallbackProblem({ ...entry, layer: source.layer }, fallbackRules);
    if (problem) problems.push(`${entry.file}: ${entry.selector}${entry.media ? ` (${entry.media})` : ''} - ${problem} (${entry.why})`);
  }
  assert.ok(COLOR_MIX_FALLBACKS.length >= 20, 'Reichweite: die Liste ist geschrumpft');
  assert.deepEqual(problems, [],
    'In einem Browser ohne color-mix() (Chrome < 111, Safari < 16.2) geht hier Information verloren, '
    + 'und der Rueckfall in reset.css fehlt oder wirkt nicht:\n' + problems.join('\n'));
});

/**
 * Der Sweep fuer neue Stellen: eine Regel, die ihre Schrift fuer eine Fuellung
 * waehlt (die Ink-Token auf Vollton, die Flaechenfarbe als Schrift) und die
 * Fuellung per color-mix() setzt, wird ohne color-mix() unlesbar. Ruhezustand
 * zaehlt; Hover/Fokus/Drag nicht.
 */
const INK_FOR_A_FILL = /var\(--(color-ink-on-vivid|color-text-on-accent|holi-ink|color-surface)\b/;
test('jede Schrift, die eine color-mix-Fuellung braucht, hat einen Rueckfall (#2184)', () => {
  const listed = new Set(COLOR_MIX_FALLBACKS.map((e) => `${e.file}|${e.selector}`));
  const offenders = [];
  let seen = 0;
  for (const file of appStylesheets()) {
    for (const { selector, body } of eachRule(read(file))) {
      if (/^@/.test(selector)) continue;
      const ds = declarations(body.replace(/\/\*[\s\S]*?\*\//g, ''));
      const fill = ds.find((d) => family(d.property) === 'background' && /color-mix\(/i.test(d.value));
      const ink = ds.find((d) => d.property === 'color' && INK_FOR_A_FILL.test(d.value));
      if (!fill || !ink) continue;
      for (const part of selectorParts(selector)) {
        if (/:(hover|focus|focus-visible|focus-within|active)\b|drag|sortable/.test(part)) continue;
        seen += 1;
        if (!listed.has(`${file}|${part}`)) offenders.push(`${file}: ${part} { ${fill.property}: color-mix(...); ${ink.text} }`);
      }
    }
  }
  assert.ok(seen >= 3, `Reichweite: nur ${seen} Schrift-auf-Fuellung-Regeln gefunden - greift der Leser noch?`);
  assert.deepEqual(offenders, [],
    'Ohne color-mix() steht diese Schrift auf einer durchsichtigen Flaeche. Rueckfall in reset.css '
    + 'und Eintrag in COLOR_MIX_FALLBACKS:\n' + offenders.join('\n'));
});

/**
 * Der Primaerknopf ist der wichtigste Fall und laeuft anders: ueber Tokens wie
 * --viewport-height. Ein Rueckfall in reset.css braeuchte fuer den Hover
 * `:root .btn--primary:hover` (0,3,0) und stiege damit ueber die
 * Rueckmelde-Zustaende `button.<zustand>:is(:enabled, :disabled)` (0,2,1,
 * test:frontend-audit, #2180) - ein gruener Erfolgsknopf waere unter dem
 * Zeiger wieder lila. Mit Token gibt es keinen Spezifitaetsstreit.
 */
test('der Primaerknopf fuellt sich aus einem Token: Vollton ohne color-mix(), Abdunklung im @supports (#2184)', () => {
  const tokens = [...eachRule(read('public/styles/tokens.css'))];
  const setters = (name) => tokens.flatMap((r) => declarations(r.body)
    .filter((d) => d.property === name).map((d) => ({ at: r.at.map((a) => a.replace(/\s+/g, ' ').trim()), selector: r.selector.trim(), value: d.value })));
  const plain = { '--btn-primary-fill': 'var(--color-accent)', '--btn-primary-fill-hover': 'var(--color-accent-hover)' };
  for (const [name, value] of Object.entries(plain)) {
    const all = setters(name);
    const base = all.filter((x) => !x.at.length && x.selector === ':root');
    const mixed = all.filter((x) => x.at.length === 1 && x.at[0] === '@supports (color: color-mix(in srgb, red, red))' && x.selector === ':root');
    assert.deepEqual(base.map((x) => x.value), [value],
      `${name}: an :root ohne Bedingung muss der Vollton stehen (${value}) - ohne color-mix() sonst keine Flaeche`);
    assert.equal(mixed.length, 1, `${name}: die Abdunklung gehoert in @supports (color: color-mix(in srgb, red, red))`);
    assert.match(mixed[0].value, /^color-mix\(/);
    assert.equal(all.length, 2, `${name}: weitere Stellen setzen den Token:\n${JSON.stringify(all, null, 1)}`);
  }
  const layout = read('public/styles/layout.css');
  assert.equal(decl(wallRule(layout, '.btn--primary'), 'background-color'), 'var(--btn-primary-fill)');
  assert.equal(decl(wallRule(layout, '.btn--primary:hover'), 'background-color'), 'var(--btn-primary-fill-hover)');
});

// Bewusst ohne Rueckfall, aber nur wegen EINER Spur: die Feiertage der
// Schichtplan-Uebersicht verlieren ohne color-mix() ihre getoente Flaeche, die
// Schrift ist neutral (--color-text-primary), und die vom Haushalt gewaehlte
// Farbe traegt der Vollton-Punkt vor dem Namen (--dot-color ohne color-mix()).
// Faellt der Punkt weg oder wird er selbst abgetoent, verliert der Feiertag
// seine Farbe ganz - dann braucht er einen Eintrag in COLOR_MIX_FALLBACKS wie
// .month-day__holiday (Schichtplan PR 3, Altlast 2).
test('die Feiertage der Schichtplan-Uebersicht behalten ihre Farbe ohne color-mix(): Vollton-Punkt, Schrift neutral (#2184)', () => {
  // Gerechnet, nicht abgeschrieben: die Farbe des Punkts wird ueber die
  // Custom Properties seiner Vorfahren (der Feiertag, dann :root der Tokens)
  // bis zu ihrem Ursprung aufgeloest; ebenso die Schrift des Feiertags.
  const unconditional = (/** @type {string} */ css) => [...eachRule(css)].filter((r) => r.at.every((/** @type {string} */ a) => /^@layer\b/.test(a.trim())));
  const rules = unconditional(read('public/styles/schedule.css'));
  const root = unconditional(read('public/styles/tokens.css')).filter((/** @type {any} */ r) => r.selector.trim() === ':root');
  const parts = (/** @type {{ selector: string }} */ r) => r.selector.split(',').map((x) => x.replace(/\s+/g, ' ').trim());
  const last = (/** @type {Array<{ body: string }>} */ list, /** @type {string} */ property) => list.flatMap((r) => declarations(r.body).filter((/** @type {any} */ d) => d.property === property).map((/** @type {any} */ d) => String(d.value))).at(-1);
  const host = rules.filter((r) => parts(r).includes('.schedule-overview__holiday'));
  const dot = rules.filter((r) => parts(r).some((x) => x.startsWith('.schedule-overview__holiday') && x.endsWith('::before')));
  // Loest var(--x) ueber die Kette Feiertag -> :root auf. `--holi-color` setzt
  // die Seite inline am Feiertag (views/overview.ts): dort endet die Kette.
  /** @type {(value: string | undefined, seen?: string[]) => string[]} */
  const resolve = (value, seen = []) => {
    const ref = /^var\((--[\w-]+)\)$/.exec(String(value ?? '').trim());
    if (!ref || ref[1] === '--holi-color') return [...seen, String(value)];
    const next = last(host, ref[1]) ?? last(root, ref[1]);
    return next === undefined ? [...seen, String(value)] : resolve(next, [...seen, String(value)]);
  };

  assert.ok(dot.length && last(dot, 'content') !== undefined && !/^none$/.test(last(dot, 'content') ?? ''), 'vor dem Namen steht ein Punkt');
  // Eine Flaeche: ein display, das Groessen annimmt (ein inline-Pseudo ist 0x0),
  // und beide Groessen gesetzt, ueber die Token-Kette zu einer Laenge > 0.
  assert.ok(['inline-block', 'block', 'inline-flex', 'flex', 'inline-grid', 'grid'].includes(String(last(dot, 'display'))), `der Punkt nimmt eine Groesse an: display ${last(dot, 'display')}`);
  for (const size of ['inline-size', 'block-size']) {
    const chain = resolve(last(dot, size));
    const length = /^([\d.]+)(px|rem|em)$/.exec(String(chain.at(-1)).trim());
    assert.ok(length && Number(length[1]) > 0, `der Punkt hat eine ${size} > 0: ${chain.join(' -> ')}`);
  }
  // Die Farbe traegt die Hintergrund-Deklaration, die in der Kaskade zuletzt
  // gewinnt (background oder background-color, in Reihenfolge), und nichts
  // blendet den Punkt aus oder um.
  const paints = dot.flatMap((r) => declarations(r.body).filter((/** @type {any} */ d) => d.property === 'background' || d.property === 'background-color').map((/** @type {any} */ d) => String(d.value)));
  for (const fade of ['opacity', 'filter', 'mix-blend-mode']) assert.equal(last(dot, fade), undefined, `der Punkt traegt kein ${fade}`);
  const dotChain = resolve(paints.at(-1));
  assert.equal(dotChain.at(-1), 'var(--holi-color)', `der Punkt traegt die Farbe des Feiertags: ${dotChain.join(' -> ')}`);
  assert.ok(!dotChain.some((v) => /color-mix\(/.test(v)), `ohne color-mix() bleibt der Punkt Vollton: ${dotChain.join(' -> ')}`);

  const inkChain = resolve(last(host, 'color'));
  assert.ok(!inkChain.some((v) => /--holi-(color|ink)\b/.test(v)), `die Schrift haengt nicht an der Feiertagsfarbe (sonst braeuchte sie die Flaeche): ${inkChain.join(' -> ')}`);
  assert.ok(inkChain.length > 1 && !/color-mix\(|^var\(/.test(inkChain.at(-1) ?? 'var('), `die Schrift loest zu einem festen Wert auf: ${inkChain.join(' -> ')}`);
});
