/**
 * Modul: Test - die Browser-Untergrenze ist sichtbar (Phase 1a, Abschnitt E)
 * Zweck: Ein Browser unter der Untergrenze (vite.config.ts `build.target`,
 *        Chrome 105 / Firefox 115 / Safari und iOS 15.4) sah bis hierhin eine
 *        leere App: das gebaute Buendel scheitert dort beim Laden, und nichts
 *        sagte, warum. Jetzt fragt eine ES5-Probe im <head> zuerst
 *        (`public/browser-floor.js`: `CSSLayerBlockRule` und `Object.hasOwn`)
 *        und schickt einen zu alten Browser auf die statische Seite
 *        `public/browser-too-old.html`. Diese Suite haelt:
 *   1. die Probe steht in index.html und offline.html VOR jedem anderen Skript,
 *      ist klassisch (kein Modul, kein async/defer) und ES5 - sie laeuft genau
 *      auf dem Browser, der neuere Syntax nicht versteht;
 *   2. die Probe als Programm: fehlt eine der beiden APIs, ersetzt sie die
 *      Adresse durch die Hinweisseite, sonst nicht;
 *   3. die Hinweisseite und offline.html sind statisch (kein Modul, kein
 *      App-Stylesheet), laden nur ES5-Skripte, tragen ihre Texte de und en, und
 *      jeder Text ist der Wert eines Schluessels in de.json bzw. en.json -
 *      die dokumentierte Ausnahme von "UI-Text nur ueber t()" fuer genau diese
 *      zwei Seiten (Ticket 14), an genau diese zwei Seiten gebunden;
 *   4. die Mindestversionen auf der Seite sind die von `build.target`;
 *   5. beide Seiten stehen mit precache auf der Kopierliste;
 *   6. ihre gespiegelten Token-Werte sind die von tokens.css (die Ausnahme
 *      "Werte inline" hat ein Verfallsdatum an beiden Enden: der Anlass - kein
 *      App-Stylesheet - und die Gleichheit der Werte);
 *   7. die Skripte der Hinweisseite und der blockierende Kopf von index.html
 *      laufen in einer ES5-Welt (node:vm ohne jede API ueber ES5) bis zum Ende
 *      durch - die Syntax haelt acorn, die APIs dieser Lauf.
 *   8. das Beispiel in docs/wall-page-example.md (#3796): das Programm aus dem
 *      Codeblock laeuft gegen einen nachgebauten Server, und die Seite, die es
 *      ausliefert, liest auch ein Browser an der ES5-Grenze.
 * Ausfuehren: npm run test:browser-floor-page
 * Abhaengigkeiten: acorn (devDependency), ein frischer Build (`npm run build`:
 *        ein veralteter faellt nicht auf); die Seiten kommen als Baum aus dem
 *        ausgelieferten Stand, die Skripte laufen in node:vm
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { parse } from 'acorn';
import { eachRule } from './css-rules.js';
import { DESKTOP, parseHtml, stylesheet } from './css-cascade.js';
import { readDist } from './dist-build.js';
import { COPY_LIST, copyEntryFor } from '../scripts/build/static-files.ts';
import { readFileSync } from './read-source.js';
import { tempDir } from './tmp-dir.js';

const REPO = new URL('../', import.meta.url);
/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @param {string} rel */
const read = (rel) => readFileSync(new URL(rel, REPO), 'utf8');
const PROBE = 'public/browser-floor.js';
const NOTICE = 'public/browser-too-old.html';
const NOTICE_URL = '/browser-too-old.html';
/** Der Schalter am <html> der Hinweisseite: die Probe laeuft dort andersherum (#2651). */
const NOTICE_FLAG = 'data-browser-floor-notice';
/** Die beiden statischen Seiten mit fester de/en-Fassung (Ticket 14). */
const STATIC_PAGES = ['public/browser-too-old.html', 'public/offline.html'];

/* ──────────────────────────────────────────────────────────────────────────
 * Leser: ES5 oder nicht
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Ein Browser an der ES5-Grenze parst nur ES5. acorn mit `ecmaVersion: 5`
 * ist genau dieser Parser (devDependency mit exaktem Pin): klein, ohne
 * Abhaengigkeiten, das Standardwerkzeug fuer eine ES-Versionspruefung. Er
 * meldet die erste Stelle, die ein ES5-Parser nicht versteht, mit Zeile und
 * Spalte - jede Form, auch die Kurzform-Eigenschaft `{ a }`, die eine
 * Naeherung ueber den Text nie ganz traf.
 * @param {string} source
 * @returns {string[]}  leer, oder die eine Stelle als "Zeile:Spalte Meldung"
 */
function es5Findings(source) {
  try {
    parse(source, { ecmaVersion: 5, sourceType: 'script' });
    return [];
  } catch (error) {
    assert.ok(error instanceof SyntaxError, `acorn warf etwas anderes als einen Syntaxfehler: ${String(error)}`);
    return [error.message];
  }
}

test('Leser: acorn ecmaVersion 5 lehnt jede ES2015+-Form ab, ES5 und ihre Doppelgaenger nicht (erfundene Faelle)', () => {
  const ES2015 = [
    'var f = (x) => x;',
    'const a = 1;',
    'let a = 1;',
    'class A {}',
    'f(...xs);',
    'var b = [...xs];',
    'for (var x of xs) {}',
    'async function g() {}',
    'function* g() {}',
    'import x from "/x.js";',
    'var a = import("/x.js");',
    'var s = `a`;',
    'var v = a?.b;',
    'var v = a ?? b;',
    'var x = 2 ** 3;',
    'var n = 1n;',
    'var r = /a/u;',
    'var f = function (a = 1) {};',
    'var o = { m() { return 1; } };',
    'var o = { [k]: 1 };',
    'var o = { a };',
    'var {b} = o;',
    'var [x, y] = list;',
    'function h({ a }) { return a; }',
    // Der Mutant aus dem Review auf #2640, als Ganzes.
    '(function (a = 1) { var o = { m() {} }; var {b} = o; })();',
  ];
  for (const source of ES2015) {
    const found = es5Findings(source);
    assert.equal(found.length, 1, `${source}: als ES5 durchgegangen`);
    assert.match(found[0], /\(\d+:\d+\)$/, `${source}: ohne Stelle: ${found[0]}`);
  }
  assert.deepEqual(es5Findings('var s = 1;\nconst a = 2;'), ["The keyword 'const' is reserved (2:0)"]);
  // Erlaubt: dieselben Zeichen in Kommentaren, Strings und Regex-Literalen,
  // der Ternaer-Operator mit einer Zahl, `letter` als Bezeichner, ES5-Getter.
  assert.deepEqual(es5Findings([
    '// const a = () => `x`;',
    '/* class A { ...b } */',
    "var s = 'a => b, const, `tick`, ...rest';",
    'var r = /=>/.test(s);',
    'var v = ok ?.5 : 1;',
    'var letter = 1; letter = 2;',
    'function k(a, b) { if (a == b) { return a !== b; } for (var i = 0; i < 1; i++) { while (b) { b = 0; } } }',
    'var o = { a: 1, b: [1, 2], c: function () {}, "d-e": 3, 4: 5 }; var g = { get x() { return 1; } };',
    'var list = [1, 2]; list[0] = 3; o.a = { x: 1 };',
    'try { k(); } catch (e) { k(); }',
    'var w = { from: from, to: to };',
  ].join('\n')), []);
});

/* ──────────────────────────────────────────────────────────────────────────
 * Die Probe
 * ────────────────────────────────────────────────────────────────────────── */

test('alle fuenf klassischen Skripte, die auf der Hinweisseite oder vor ihr laufen, sind ES5', () => {
  const notice = scripts(page(NOTICE)).map(srcOf);
  assert.deepEqual(notice, ['/browser-floor.js', '/night-hours.js', '/theme-init.js', '/lang-init.js', '/static-page-title.js'],
    'die Skripte der Hinweisseite - eine neue Datei hier gehoert in diese Pruefung');
  for (const src of notice) {
    assert.deepEqual(es5Findings(read(`public${src}`)), [], `${src} traegt Syntax ueber ES5`);
  }
});

test('die Probe ist eine klassische ES5-Datei, die node parst', () => {
  assert.ok(existsSync(new URL(PROBE, REPO)), `${PROBE} fehlt`);
  const check = spawnSync(process.execPath, ['--check', fileURLToPath(new URL(PROBE, REPO))], { encoding: 'utf8' });
  assert.equal(check.status, 0, `node --check ${PROBE}: ${check.stderr}`);
  assert.deepEqual(es5Findings(read(PROBE)), [], `${PROBE} traegt Syntax, die ein zu alter Browser nicht parst`);
});

/**
 * Fuehrt die Probe aus und liefert die Adressen, auf die sie ersetzt hat.
 * `notice`: das Dokument ist die Hinweisseite (`data-browser-floor-notice` am
 * <html>, #2651).
 */
function runProbe({ layerRule = true, hasOwn = true, notice = false } = {}) {
  /** @type {string[]} */
  const replaced = [];
  const documentElement = { hasAttribute: (/** @type {string} */ name) => notice && name === NOTICE_FLAG };
  const context = createContext({
    location: { replace: (/** @type {string} */ url) => replaced.push(url) },
    document: { documentElement },
  });
  // Die Eingriffe in den Intrinsics des Kontexts, wie ein alter Browser sie nie hatte.
  if (!hasOwn) runInContext('delete Object.hasOwn;', context);
  if (layerRule) runInContext('this.CSSLayerBlockRule = function CSSLayerBlockRule() {};', context);
  runInContext(read(PROBE), context);
  return replaced;
}

test('die Probe als Programm: ohne CSSLayerBlockRule oder Object.hasOwn geht es auf die Hinweisseite', () => {
  assert.deepEqual(runProbe(), [], 'ein Browser mit beiden APIs bleibt in der App');
  assert.deepEqual(runProbe({ layerRule: false }), [NOTICE_URL], 'ohne CSSLayerBlockRule (Chrome < 99, Firefox < 97, Safari < 15.4)');
  assert.deepEqual(runProbe({ hasOwn: false }), [NOTICE_URL], 'ohne Object.hasOwn (Chrome < 93, Firefox < 92, Safari < 15.4)');
  assert.deepEqual(runProbe({ layerRule: false, hasOwn: false }), [NOTICE_URL], 'einmal, nicht zweimal');
});

test('die Probe auf der Hinweisseite: ein faehiger Browser geht zurueck zur App, ein zu alter bleibt (#2651)', () => {
  assert.deepEqual(runProbe({ notice: true }), ['/'], 'mit beiden APIs zurueck auf /');
  assert.deepEqual(runProbe({ notice: true, layerRule: false }), [], 'ohne CSSLayerBlockRule bleibt die Seite stehen');
  assert.deepEqual(runProbe({ notice: true, hasOwn: false }), [], 'ohne Object.hasOwn bleibt die Seite stehen');
  assert.deepEqual(runProbe({ notice: true, layerRule: false, hasOwn: false }), [], 'ohne beide ebenso');
});

test('keine Umleitungsschleife: jeder Browser kommt nach hoechstens einem Sprung zur Ruhe (#2651)', () => {
  // Dieselbe Datei, dasselbe Praedikat, zwei Richtungen: was auf / zur
  // Hinweisseite geht, bleibt dort, und was die Hinweisseite zurueckschickt,
  // bleibt auf /. Gelaufen ab beiden Seiten fuer jeden der vier Zustaende.
  for (const layerRule of [true, false]) {
    for (const hasOwn of [true, false]) {
      const capable = layerRule && hasOwn;
      for (const start of ['/', NOTICE_URL]) {
        /** @type {string[]} */
        const path = [start];
        for (let hop = 0; hop < 4; hop += 1) {
          const next = runProbe({ layerRule, hasOwn, notice: path[path.length - 1] === NOTICE_URL });
          if (!next.length) break;
          path.push(next[0]);
        }
        assert.ok(path.length <= 2, `layerRule=${layerRule} hasOwn=${hasOwn} ab ${start}: ${path.join(' -> ')}`);
        assert.equal(path[path.length - 1], capable ? '/' : NOTICE_URL,
          `layerRule=${layerRule} hasOwn=${hasOwn} ab ${start}: endet auf ${path[path.length - 1]}`);
      }
    }
  }
});

/** Eine ausgelieferte Seite als Baum: `dist/` ist, was der alte Browser bekommt. @param {string} file `public/<name>.html` */
const page = (file) => parseHtml(readDist(file.replace(/^public\//, '')));
/** Die Skripte eines Dokuments in Reihenfolge. @param {FakeElement} doc */
const scripts = (doc) => doc.querySelectorAll('script');
/** Die Adresse ohne die Version, die der Build anhaengt. @param {FakeElement} el */
const srcOf = (el) => el.getAttribute('src')?.split('?')[0] ?? null;
/** Ein klassisches, blockierendes Skript mit Adresse - mehr als `src` traegt es nicht. @param {FakeElement} el */
const isBlocking = (el) => Boolean(srcOf(el)) && ['type', 'async', 'defer', 'nomodule'].every((name) => !el.hasAttribute(name));
/** Das Wurzelelement. Nicht per Selektor: der Baum-Leser kennt keinen Rohtext und macht aus einem `<html>` im CSS-Kommentar ein Element. @param {FakeElement} doc */
const rootOf = (doc) => { assert.equal(doc.children[0]?.tagName, 'HTML'); return doc.children[0]; };
/** @param {FakeElement} doc @param {string} selector */
const one = (doc, selector) => {
  const found = doc.querySelectorAll(selector);
  assert.equal(found.length, 1, `Reichweite: genau ein ${selector}`);
  return found[0];
};

/* ──────────────────────────────────────────────────────────────────────────
 * Unter der Untergrenze: die Skripte als Programm in einer ES5-Welt
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Was eine ES5-Engine (samt ECMA-402 erster Ausgabe) kennt, je Objekt die
 * eigenen Namen. Alles andere entfernt der Lauf unten aus dem node:vm-Kontext,
 * bevor ein Skript laeuft: Map, Set, WeakMap, Promise, Symbol, Proxy, Reflect,
 * globalThis, Array.from/of, Object.assign/entries/values/hasOwn,
 * [].includes/find, ''.includes/startsWith/padStart, formatToParts ... Ein
 * Skript, das eines davon braucht, wirft dort - wie im alten Browser.
 * Syntax prueft acorn oben; das hier prueft die APIs.
 */
const ES5_OWN = {
  '': ['NaN', 'Infinity', 'undefined', 'eval', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'decodeURI',
    'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape', 'Object', 'Function', 'Array',
    'String', 'Boolean', 'Number', 'Math', 'Date', 'RegExp', 'Error', 'EvalError', 'RangeError', 'ReferenceError',
    'SyntaxError', 'TypeError', 'URIError', 'JSON', 'Intl'],
  Object: ['length', 'name', 'prototype', 'getPrototypeOf', 'getOwnPropertyDescriptor', 'getOwnPropertyNames', 'create',
    'defineProperty', 'defineProperties', 'seal', 'freeze', 'preventExtensions', 'isSealed', 'isFrozen', 'isExtensible', 'keys'],
  'Object.prototype': ['constructor', 'toString', 'toLocaleString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf',
    'propertyIsEnumerable', '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'],
  Function: ['length', 'name', 'prototype'],
  'Function.prototype': ['length', 'name', 'constructor', 'toString', 'apply', 'call', 'bind', 'arguments', 'caller'],
  Array: ['length', 'name', 'prototype', 'isArray'],
  'Array.prototype': ['length', 'constructor', 'toString', 'toLocaleString', 'concat', 'join', 'pop', 'push', 'reverse',
    'shift', 'slice', 'sort', 'splice', 'unshift', 'indexOf', 'lastIndexOf', 'every', 'some', 'forEach', 'map', 'filter',
    'reduce', 'reduceRight'],
  String: ['length', 'name', 'prototype', 'fromCharCode'],
  'String.prototype': ['length', 'constructor', 'toString', 'valueOf', 'charAt', 'charCodeAt', 'concat', 'indexOf',
    'lastIndexOf', 'localeCompare', 'match', 'replace', 'search', 'slice', 'split', 'substring', 'substr', 'toLowerCase',
    'toLocaleLowerCase', 'toUpperCase', 'toLocaleUpperCase', 'trim'],
  Boolean: ['length', 'name', 'prototype'],
  'Boolean.prototype': ['constructor', 'toString', 'valueOf'],
  Number: ['length', 'name', 'prototype', 'MAX_VALUE', 'MIN_VALUE', 'NaN', 'NEGATIVE_INFINITY', 'POSITIVE_INFINITY'],
  'Number.prototype': ['constructor', 'toString', 'toLocaleString', 'valueOf', 'toFixed', 'toExponential', 'toPrecision'],
  Math: ['E', 'LN10', 'LN2', 'LOG2E', 'LOG10E', 'PI', 'SQRT1_2', 'SQRT2', 'abs', 'acos', 'asin', 'atan', 'atan2', 'ceil',
    'cos', 'exp', 'floor', 'log', 'max', 'min', 'pow', 'random', 'round', 'sin', 'sqrt', 'tan'],
  Date: ['length', 'name', 'prototype', 'parse', 'UTC', 'now'],
  'Date.prototype': ['constructor', 'toString', 'toDateString', 'toTimeString', 'toLocaleString', 'toLocaleDateString',
    'toLocaleTimeString', 'valueOf', 'getTime', 'getFullYear', 'getUTCFullYear', 'getMonth', 'getUTCMonth', 'getDate',
    'getUTCDate', 'getDay', 'getUTCDay', 'getHours', 'getUTCHours', 'getMinutes', 'getUTCMinutes', 'getSeconds',
    'getUTCSeconds', 'getMilliseconds', 'getUTCMilliseconds', 'getTimezoneOffset', 'setTime', 'setMilliseconds',
    'setUTCMilliseconds', 'setSeconds', 'setUTCSeconds', 'setMinutes', 'setUTCMinutes', 'setHours', 'setUTCHours',
    'setDate', 'setUTCDate', 'setMonth', 'setUTCMonth', 'setFullYear', 'setUTCFullYear', 'toUTCString', 'toISOString',
    'toJSON', 'getYear', 'setYear', 'toGMTString'],
  RegExp: ['length', 'name', 'prototype'],
  // source/global/ignoreCase/multiline waren in ES5 Eigenschaften der Instanz, heute Getter am Prototyp.
  'RegExp.prototype': ['constructor', 'exec', 'test', 'toString', 'compile', 'source', 'global', 'ignoreCase', 'multiline'],
  JSON: ['parse', 'stringify'],
  Intl: ['Collator', 'NumberFormat', 'DateTimeFormat'],
  'Intl.DateTimeFormat': ['length', 'name', 'prototype', 'supportedLocalesOf'],
  'Intl.DateTimeFormat.prototype': ['constructor', 'format', 'resolvedOptions'],
  'Intl.NumberFormat': ['length', 'name', 'prototype', 'supportedLocalesOf'],
  'Intl.NumberFormat.prototype': ['constructor', 'format', 'resolvedOptions'],
  'Intl.Collator': ['length', 'name', 'prototype', 'supportedLocalesOf'],
  'Intl.Collator.prototype': ['constructor', 'compare', 'resolvedOptions'],
};

/**
 * Laeuft im Kontext, bevor ein Skript laeuft: entfernt, was ES5_OWN nicht
 * nennt, und legt danach die Stubs der Seite an - mit den Intrinsics, die
 * dann noch da sind (ein Stub aus dem Wirt braechte dessen Array.prototype
 * mit includes und Co. mit).
 */
const STRIP_TO_ES5 = `(function (g, own) {
  function path(name) { var o = g; var parts = name ? name.split('.') : []; for (var i = 0; i < parts.length; i++) o = o[parts[i]]; return o; }
  var names = Object.keys(own);
  // Tiefe zuerst: 'Intl.DateTimeFormat.prototype' vor 'Intl', solange der Weg noch steht.
  names.sort(function (a, b) { return b.split('.').length - a.split('.').length; });
  for (var n = 0; n < names.length; n++) {
    var target = path(names[n]);
    var keep = own[names[n]];
    var props = Object.getOwnPropertyNames(target);
    for (var p = 0; p < props.length; p++) {
      if (keep.indexOf(props[p]) === -1 && props[p] !== '__STUBS__') delete target[props[p]];
    }
  }
})(this, __ES5_OWN__);`;

/**
 * Die Seite fuer die Skripte: <html> mit Attributen, ein Storage, Metas,
 * navigator, location. Alles ES5, im Kontext gebaut. `calls` sammelt, was die
 * Skripte taten, als Nachweis, dass sie bis zum Ende liefen.
 */
const PAGE_STUBS = `(function (g, page) {
  var calls = [];
  function attrs(initial) {
    var a = {};
    for (var k in initial) a[k] = initial[k];
    return {
      hasAttribute: function (n) { return Object.prototype.hasOwnProperty.call(a, n); },
      getAttribute: function (n) { return Object.prototype.hasOwnProperty.call(a, n) ? a[n] : null; },
      setAttribute: function (n, v) { a[n] = String(v); calls.push('attr ' + n + '=' + String(v)); },
      removeAttribute: function (n) { delete a[n]; calls.push('attr -' + n); },
    };
  }
  function storage(initial) {
    var data = {}; var keys = [];
    for (var k in initial) { data[k] = initial[k]; keys.push(k); }
    return {
      get length() { return keys.length; },
      key: function (i) { return i < keys.length ? keys[i] : null; },
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { if (!Object.prototype.hasOwnProperty.call(data, k)) keys.push(k); data[k] = String(v); calls.push('set ' + k); },
      removeItem: function (k) { delete data[k]; var i = keys.indexOf(k); if (i !== -1) keys.splice(i, 1); calls.push('remove ' + k); },
    };
  }
  var html = attrs(page.htmlAttrs);
  html.lang = page.lang;
  html.dir = '';
  var themeMetas = [attrs({ content: '#F5F3ED' }), attrs({ content: '#191816' })];
  var copies = [attrs({ lang: 'de', 'data-title': 'Browser zu alt' }), attrs({ lang: 'en', 'data-title': 'Browser too old' })];
  var colorScheme = attrs({ content: 'light dark' });
  var doc = {
    documentElement: html,
    title: '',
    head: { appendChild: function (el) { calls.push('head ' + el.rel + ' ' + el.href); } },
    createElement: function (tag) { return { tagName: tag }; },
    querySelector: function (sel) { return sel === 'meta[name="color-scheme"]' ? colorScheme : null; },
    querySelectorAll: function (sel) {
      if (sel === 'meta[name="theme-color"]') return themeMetas;
      if (sel === '.copy[data-title]') return copies;
      return [];
    },
  };
  g.window = g;
  g.document = doc;
  g.location = { pathname: page.pathname, replace: function (url) { calls.push('replace ' + url); } };
  g.navigator = { languages: page.languages, language: page.languages[0] };
  g.localStorage = storage(page.storage);
  g.sessionStorage = storage({});
  g.__STUBS__ = { calls: calls, html: html, doc: doc };
})(this, __PAGE__);`;

/**
 * Laedt Skripte nacheinander in einer ES5-Welt, wie ein alter Browser die Seite.
 * Wirft eines, scheitert der Lauf mit Datei und Meldung.
 * @param {string[]} scripts  Pfade unter public/, in der Reihenfolge der Seite
 * @param {{ pathname: string, htmlAttrs: Record<string, string>, lang: string, languages: string[], storage: Record<string, string> }} page
 * @returns {{ calls: string[], lang: string, title: string }}
 */
function runBelowFloor(scripts, page) {
  const context = createContext({});
  // Ersatz als Funktion: ein `$` im JSON waere sonst ein Ersetzungsmuster.
  runInContext(STRIP_TO_ES5.replace('__ES5_OWN__', () => JSON.stringify(ES5_OWN)), context);
  runInContext(PAGE_STUBS.replace('__PAGE__', () => JSON.stringify(page)), context);
  // Die Welt ist wirklich ES5 - sonst prueft der Lauf nichts.
  const leaks = runInContext(`[typeof Map, typeof Set, typeof WeakMap, typeof Promise, typeof Symbol, typeof Proxy,
    typeof Reflect, typeof globalThis, typeof Array.from, typeof Object.assign, typeof Object.entries, typeof Object.hasOwn,
    typeof [].includes, typeof [].find, typeof ''.includes, typeof ''.startsWith,
    typeof Intl.DateTimeFormat.prototype.formatToParts, typeof Intl.NumberFormat.prototype.formatToParts,
    typeof Intl.PluralRules, typeof fetch].join()`, context);
  assert.equal(leaks, Array(20).fill('undefined').join(), 'der Kontext traegt noch APIs ueber ES5');
  for (const src of scripts) {
    try {
      runInContext(read(`public/${src}`), context, { filename: src });
    } catch (error) {
      assert.fail(`${src} wirft in einem Browser unter der Untergrenze: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
    }
  }
  /** @type {{ calls: string[], html: { lang: string }, doc: { title: string } }} */
  const stubs = runInContext('__STUBS__', context);
  return { calls: [...stubs.calls], lang: stubs.html.lang, title: stubs.doc.title };
}

/** Ein Geraet, das jeden Zweig der Skripte nimmt: Altschluessel, Thema, Wand, Schoner. */
const BUSY_STORAGE = {
  'oikos-theme': 'dark',
  'yuvomi-theme': 'dark',
  'yuvomi-wall-mode': '1',
  'yuvomi-night-hours': '22-6',
  'yuvomi-timezone': 'Europe/Berlin',
  'yuvomi-screensaver-idle': '300',
};

test('unter der Untergrenze: die Skripte der Hinweisseite laufen ohne jede API ueber ES5 durch', () => {
  // Die Hinweisseite ist genau fuer diese Browser da: dort laufen alle fuenf.
  const notice = scripts(page(NOTICE)).map(srcOf).map((src) => String(src).slice(1));
  const run = runBelowFloor(notice, {
    pathname: NOTICE_URL,
    htmlAttrs: { [NOTICE_FLAG]: '', 'data-no-locale-preload': '' },
    lang: 'en',
    languages: ['de-AT', 'en'],
    storage: BUSY_STORAGE,
  });
  assert.equal(run.lang, 'de', 'lang-init lief bis zum Ende');
  assert.equal(run.title, 'Browser zu alt', 'static-page-title lief bis zum Ende');
  assert.ok(run.calls.includes('attr data-theme=dark'), `theme-init lief bis zum Ende: ${run.calls.join(', ')}`);
  assert.ok(run.calls.includes('attr data-screensaver-idle=300'), 'theme-init lief bis zum letzten Block');
  assert.ok(!run.calls.some((c) => c.startsWith('replace ')), 'die Probe bleibt auf der Hinweisseite stehen');
});

test('unter der Untergrenze: der Kopf von index.html laeuft durch, bis die Probe umleitet', () => {
  // Bis die Navigation greift, laufen die Skripte danach weiter: night-hours,
  // theme-init, lang-init, boot-fetch (ohne fetch kehrt es um). Werfen darf keines.
  // Ausgenommen nur, was ein alter Browser nicht oder erst spaeter ausfuehrt; alles andere muss in die Liste.
  const early = scripts(page('public/index.html'))
    .filter((el) => !el.hasAttribute('defer') && !['module', 'application/json'].includes(el.getAttribute('type') ?? ''));
  for (const el of early) assert.ok(isBlocking(el), `index.html: ${srcOf(el) ?? 'ein Inline-Skript'} ist kein klassisches Skript mit Adresse`);
  const head = early.map((el) => String(srcOf(el)).slice(1));
  assert.deepEqual(head, ['browser-floor.js', 'night-hours.js', 'theme-init.js', 'lang-init.js', 'boot-fetch.js'],
    'die blockierenden Skripte von index.html - ein neues gehoert in diesen Lauf');
  // Sie laufen im alten Browser, also muessen sie dort auch parsen: boot-fetch
  // steht nur hier, auf keiner der statischen Seiten (Review auf #3444).
  for (const src of head) assert.deepEqual(es5Findings(read(`public/${src}`)), [], `index.html laedt ${src} vor der Umleitung, und das traegt Syntax ueber ES5`);
  const run = runBelowFloor(head, { pathname: '/', htmlAttrs: {}, lang: 'de', languages: ['fr-CA'], storage: BUSY_STORAGE });
  assert.deepEqual(run.calls.filter((c) => c.startsWith('replace ')), [`replace ${NOTICE_URL}`], 'die Probe leitet genau einmal um');
  assert.ok(run.calls.includes('attr data-wall-mode='), `theme-init nahm den Wand-Zweig: ${run.calls.join(', ')}`);
  assert.ok(run.calls.includes('head preload /locales/fr.json'), `lang-init lief bis zum Vorab-Hinweis: ${run.calls.join(', ')}`);
  assert.equal(run.lang, 'fr');
});

test('index.html und offline.html laden die Probe vor jedem anderen Skript, klassisch und blockierend', () => {
  for (const file of ['public/index.html', 'public/offline.html']) {
    const doc = page(file);
    const all = scripts(doc);
    assert.ok(all.length >= 2, `${file}: Reichweiten-Nachweis, nur ${all.length} Skripte gelesen`);
    assert.equal(srcOf(all[0]), '/browser-floor.js', `${file}: die Probe muss vor allem laufen, was ein alter Browser nicht versteht`);
    assert.ok(isBlocking(all[0]), `${file}: klassisch und blockierend`);
    assert.ok(all[0].closest('head'), `${file}: die Probe steht im <head>`);
    assert.equal(all.filter((el) => srcOf(el) === '/browser-floor.js').length, 1, `${file}: die Probe genau einmal`);
    // theme-init.js ruft die Nachtrechnung, die night-hours.js bereitlegt (#2234).
    const night = all.findIndex((el) => srcOf(el) === '/night-hours.js');
    const theme = all.findIndex((el) => srcOf(el) === '/theme-init.js');
    assert.ok(night > 0 && night < theme && isBlocking(all[night]) && isBlocking(all[theme]), `${file}: night-hours.js vor theme-init.js, beide blockierend`);
  }
});

/* ──────────────────────────────────────────────────────────────────────────
 * Die statischen Seiten: Hinweisseite und offline.html
 * ────────────────────────────────────────────────────────────────────────── */

test('die Hinweisseite ist statisch: kein Modul, kein App-Stylesheet, die Probe nur andersherum, nur ES5-Skripte', () => {
  for (const file of STATIC_PAGES) {
    const doc = page(file);
    assert.equal(doc.querySelectorAll('link').filter((el) => /\bstylesheet\b/i.test(el.getAttribute('rel') ?? '')).length, 0,
      `${file}: ein App-Stylesheet (tokens.css) ist auf einem alten Browser nicht garantiert`);
    assert.doesNotMatch(one(doc, 'style').textContent, /@import\b/, `${file}: kein @import`);
    for (const el of scripts(doc)) {
      const src = srcOf(el);
      assert.ok(src, `${file}: kein Inline-Skript (CSP script-src 'self')`);
      assert.ok(isBlocking(el), `${file}: ${src} laeuft klassisch und blockierend (kein Modul, kein async/defer)`);
      assert.deepEqual(es5Findings(read(`public${src}`)), [], `${file} laedt ${src}, und das traegt Syntax ueber ES5`);
    }
  }
  // Die Hinweisseite laedt die Probe als erstes Skript, aber nur mit dem
  // Schalter am <html>: ohne ihn schickte sie sich auf sich selbst (#2651).
  assert.equal(srcOf(scripts(page(NOTICE))[0]), '/browser-floor.js', 'die Probe ist das erste Skript der Hinweisseite');
  for (const file of [NOTICE, 'public/index.html', 'public/offline.html']) {
    assert.equal(rootOf(page(file)).hasAttribute(NOTICE_FLAG), file === NOTICE, `${file}: ${NOTICE_FLAG} traegt nur die Hinweisseite`);
  }
});

/**
 * Die Untergrenze aus `build.target` in vite.config.ts.
 * @returns {{ chrome: string, firefox: string, safari: string, ios: string }}
 */
function buildTarget() {
  const list = read('vite.config.ts').match(/\btarget:\s*\[([^\]]+)\]/)?.[1] ?? '';
  const of = (/** @type {string} */ engine) => list.match(new RegExp(`['"]${engine}([\\d.]+)['"]`))?.[1] ?? '';
  const floor = { chrome: of('chrome'), firefox: of('firefox'), safari: of('safari') };
  assert.ok(floor.chrome && floor.firefox && floor.safari, `build.target in vite.config.ts nicht lesbar: ${list}`);
  return { ...floor, ios: floor.safari };
}

/**
 * Wert eines Punkt-Schluessels in einer Locale, `{{x}}` aus `vars` ersetzt.
 * @param {any} locale
 * @param {string} key
 * @param {Record<string, string>} [vars]
 * @returns {string | undefined}
 */
function valueOf(locale, key, vars = {}) {
  const value = key.split('.').reduce((/** @type {any} */ node, part) => node?.[part], locale);
  if (typeof value !== 'string') return undefined;
  return value.replace(/\{\{(\w+)\}\}/g, (all, name) => (name in vars ? vars[name] : all));
}

/** Der Text eines Knotens, Leerraum zu einem Zeichen. @param {{ textContent: string }} el */
const plainText = (el) => el.textContent.split(/\s+/).filter(Boolean).join(' ');

/**
 * Die Sprachbloecke einer Seite: `<div class="copy" lang="xx" data-title="...">`
 * mit ihren `data-key`-Elementen. Ein Text ohne Schluessel waere eine Stelle,
 * an der die Seite und die Locale auseinanderlaufen koennen.
 * @param {FakeElement} doc
 */
function copyBlocks(doc) {
  return doc.querySelectorAll('.copy').map((block) => {
    const keys = block.querySelectorAll('[data-key]').map((el) => ({ key: el.getAttribute('data-key'), text: plainText(el) }));
    const found = { lang: block.getAttribute('lang'), title: block.getAttribute('data-title'), keys, loose: '' };
    for (const el of block.querySelectorAll('[data-key]')) el.remove();
    return { ...found, loose: plainText(block) };
  });
}

test('Leser: die Sprachbloecke (erfundene Faelle)', () => {
  const blocks = copyBlocks(parseHtml([
    '<div class="copy" lang="de" data-title="T - Yuvomi" dir="ltr">',
    '  <h1 data-key="a.title">Titel</h1> lose <p data-key="a.body">Satz <b>fett</b></p>',
    '</div>',
    '<div class="copy" lang="en" data-title="E - Yuvomi"><h1 data-key="a.title">Title</h1></div>',
  ].join('\n')));
  assert.deepEqual(blocks, [
    { lang: 'de', title: 'T - Yuvomi', keys: [{ key: 'a.title', text: 'Titel' }, { key: 'a.body', text: 'Satz fett' }], loose: 'lose' },
    { lang: 'en', title: 'E - Yuvomi', keys: [{ key: 'a.title', text: 'Title' }], loose: '' },
  ]);
});

/** Was jede der beiden Seiten mindestens sagt: Titel, Satz, Aktion. @type {Record<string, string[]>} */
const REQUIRED_KEYS = {
  'public/browser-too-old.html': ['browserTooOld.title', 'browserTooOld.body', 'browserTooOld.versions', 'browserTooOld.action', 'common.retry'],
  'public/offline.html': ['common.sessionUnreachableTitle', 'offline.unreachableBody', 'common.retry'],
};
/** @type {Record<string, string>} */
const DOC_TITLE_KEY = {
  'public/browser-too-old.html': 'browserTooOld.pageTitle',
  'public/offline.html': 'common.sessionUnreachableTitle',
};

test('beide statischen Seiten sprechen de und en, und jeder Text ist ein Schluessel in de.json/en.json (Ticket 14)', () => {
  /** @type {Record<string, any>} */
  const locales = { de: JSON.parse(read('public/locales/de.json')), en: JSON.parse(read('public/locales/en.json')) };
  const vars = buildTarget();
  for (const file of STATIC_PAGES) {
    const doc = page(file);
    assert.equal(rootOf(doc).getAttribute('lang'), 'en', `${file}: Englisch ist der Rueckfall, bevor lang-init.js die Sprache setzt`);
    // Der statische <title> ist der englische - der Rueckfall ohne Skript.
    assert.equal(one(doc, 'head > title').textContent, `${valueOf(locales.en, DOC_TITLE_KEY[file])} - Yuvomi`, `${file}: <title> ist die englische Fassung`);
    // Die Auswahl: lang-init.js setzt <html lang>, das Stylesheet zeigt den Block.
    const srcs = scripts(doc).map(srcOf);
    assert.ok(srcs.includes('/lang-init.js'), `${file}: lang-init.js setzt die Sprache (gespeichert vor navigator.language)`);
    assert.ok(srcs.includes('/static-page-title.js'), `${file}: static-page-title.js setzt den <title> der Sprache`);
    const blocks = copyBlocks(doc);
    assert.deepEqual(blocks.map((b) => b.lang).sort(), ['de', 'en'], `${file}: genau ein Block je Sprache`);
    for (const { lang, title, keys, loose } of blocks) {
      assert.equal(loose, '', `${file} (${lang}): Text ohne Schluessel: "${loose}"`);
      assert.deepEqual(keys.map((k) => k.key), REQUIRED_KEYS[file], `${file} (${lang}): Schluessel und Reihenfolge`);
      for (const { key, text } of keys) {
        const expected = valueOf(locales[String(lang)], String(key), vars);
        assert.ok(expected, `${key} fehlt in ${lang}.json`);
        assert.doesNotMatch(expected, /\{\{/, `${key} (${lang}): ein Platzhalter blieb offen`);
        assert.equal(text, expected, `${file} (${lang}): ${key} weicht von ${lang}.json ab`);
      }
      assert.equal(title, `${valueOf(locales[String(lang)], DOC_TITLE_KEY[file])} - Yuvomi`, `${file} (${lang}): data-title`);
    }
  }
});

test('die Mindestversionen auf der Hinweisseite sind die von build.target', () => {
  const floor = buildTarget();
  assert.deepEqual(floor, { chrome: '105', firefox: '115', safari: '15.4', ios: '15.4' },
    'die beschlossene Untergrenze (Entscheidung 11) - aendert sich build.target, aendert sich die Seite mit');
  const text = plainText(one(page(NOTICE), 'body'));
  for (const version of [floor.chrome, floor.firefox, floor.safari]) {
    assert.ok(text.includes(version), `die Hinweisseite nennt ${version} nicht`);
  }
});

test('EINE Matrix: die Zeile in docs/installation.md und die READMEs nennen build.target', () => {
  const floor = buildTarget();
  const row = read('docs/installation.md').split('\n').find((line) => line.startsWith('| **Starts, every screen opens, scrolls** |'));
  assert.equal(row, `| **Starts, every screen opens, scrolls** | ${floor.chrome} | ${floor.firefox} | ${floor.safari} | ${floor.ios} |`,
    'die dokumentierte Untergrenze (test:old-browser-fallbacks misst gegen sie) ist build.target');
  assert.doesNotMatch(read('docs/installation.md'), /\*\*Everything as designed\*\*/, 'keine zweite Zeile mehr');
  for (const [file, label] of [['README.md', '- **Browsers** - '], ['README.de.md', '- **Browser** - ']]) {
    const line = read(file).split('\n').find((l) => l.startsWith(label)) ?? '';
    assert.ok(line.includes(`Chrome und Edge ${floor.chrome}`) || line.includes(`Chrome and Edge ${floor.chrome}`), `${file}: ${line}`);
    assert.ok(line.includes(`Firefox ${floor.firefox}`) && line.includes(`Safari ${floor.safari}`) && line.includes(`iOS ${floor.ios}`), `${file}: ${line}`);
  }
});

/** Welcher Block sichtbar ist, an der Kaskade des Stylesheets der Seite. */
test('das Stylesheet zeigt den Block der Seitensprache, Englisch sonst', () => {
  for (const file of STATIC_PAGES) {
    const doc = page(file);
    const css = stylesheet(`${file} <style>`, one(doc, 'style').textContent);
    for (const [lang, shown] of [['de', 'de'], ['de-AT', 'de'], ['en', 'en'], ['fr', 'en'], ['', 'en']]) {
      // `:lang(de)` trifft de und de-*, nicht dek: die Sprache des Elements oder seines naechsten Vorfahren.
      const state = (/** @type {any} */ el, /** @type {string} */ name, /** @type {string} */ arg = '') => {
        if (name === 'root') return el.tagName === 'HTML';
        if (name !== 'lang') return false;
        const own = el.tagName === 'HTML' ? lang : String(el.closest('[lang]')?.getAttribute('lang') ?? '');
        return own === arg || own.startsWith(`${arg}-`);
      };
      const visible = doc.querySelectorAll('.copy').filter((el) => css.value(el, 'display', { env: DESKTOP, state }) !== 'none').map((el) => el.getAttribute('lang'));
      assert.deepEqual(visible, [shown], `${file}: <html lang="${lang}">`);
    }
  }
});

/**
 * Fuehrt static-page-title.js gegen erfundene Bloecke aus.
 * @param {string} lang
 */
function runTitle(lang) {
  const blocks = [
    { lang: 'de', title: 'Browser zu alt - Yuvomi' },
    { lang: 'en', title: 'Browser too old - Yuvomi' },
  ].map((b) => ({ getAttribute: (/** @type {string} */ name) => (name === 'lang' ? b.lang : name === 'data-title' ? b.title : null) }));
  const document = {
    title: 'Browser too old - Yuvomi',
    documentElement: { lang },
    querySelectorAll: (/** @type {string} */ selector) => (selector === '.copy[data-title]' ? blocks : []),
  };
  runInContext(read('public/static-page-title.js'), createContext({ document }));
  return document.title;
}

test('static-page-title.js als Programm: Deutsch fuer de und de-*, sonst Englisch', () => {
  assert.equal(runTitle('de'), 'Browser zu alt - Yuvomi');
  assert.equal(runTitle('de-AT'), 'Browser zu alt - Yuvomi');
  assert.equal(runTitle('en'), 'Browser too old - Yuvomi');
  assert.equal(runTitle('fr'), 'Browser too old - Yuvomi', 'jede andere Sprache bekommt den englischen Rueckfall');
  assert.equal(runTitle(''), 'Browser too old - Yuvomi');
  assert.equal(runTitle('dek'), 'Browser too old - Yuvomi', 'nur de als Sprach-Subtag');
});

/* ──────────────────────────────────────────────────────────────────────────
 * Kopierliste und Service Worker
 * ────────────────────────────────────────────────────────────────────────── */

test('Probe, Hinweisseite und ihre Skripte stehen mit precache auf der Kopierliste', () => {
  for (const rel of ['browser-floor.js', 'browser-too-old.html', 'offline.html', 'static-page-title.js', 'lang-init.js', 'theme-init.js', 'night-hours.js']) {
    const entry = copyEntryFor(rel);
    assert.ok(entry, `${rel} steht nicht auf der Kopierliste (scripts/build/static-files.ts)`);
    assert.equal(entry.precache, true, `${rel}: precache - ein zu alter Browser mit einem Worker von gestern bekommt die Seite auch ohne Netz`);
  }
  assert.ok(COPY_LIST.length >= 10, 'Reichweiten-Nachweis: Kopierliste nicht gelesen');
});

test('die Hinweisseite kommt als Datei, nie als Shell: Server-Rueckfall und Worker unterscheiden per Endung', () => {
  // server/index.js: eine Adresse mit Endung ist Datei oder 404, nie index.html.
  const server = read('server/index.js');
  assert.match(server, /if \(req\.path\.startsWith\('\/assets\/'\) \|\| \/\\\.\[a-z0-9\]\+\$\/i\.test\(lastSegment\)\) \{\s*return res\.status\(404\)/);
  // sw.js: isAppRouteNavigation() legt die Shell nur unter Adressen ohne Endung.
  const sw = read('public/sw.js');
  const navStart = sw.indexOf('function isAppRouteNavigation(');
  const nav = sw.slice(navStart, sw.indexOf('\n}\n', navStart));
  assert.match(nav, /return !\/\\\.\[a-z0-9\]\+\$\/i\.test\(pathname\);/);
  assert.ok(/\.[a-z0-9]+$/i.test(NOTICE_URL), 'die Hinweisseite traegt eine Endung');
  // isShellInsteadOfFile() prueft nur js/css/json - eine .html-Antwort wird gecacht.
  const shellCheck = sw.slice(sw.indexOf('function isShellInsteadOfFile('), sw.indexOf('function networkFirst('));
  assert.match(shellCheck, /if \(!\/\\\.\(m\?js\|css\|json\)\$\/i\.test\(pathname\)\) return false;/);
});

/* ──────────────────────────────────────────────────────────────────────────
 * Gespiegelte Token: Anlass und Gleichheit
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Namen der Seiten, die in tokens.css anders heissen. Jeder andere gespiegelte
 * Name muss in tokens.css stehen - ein Literal ohne Gegenstueck prueft niemand.
 */
/** @type {Record<string, string>} */
const TOKEN_ALIASES = {
  '--color-text': '--color-text-primary',
  '--type-sender': '--type-section-title',
  '--type-title': '--type-toolbar-title',
};

const tokensCss = () => read('public/styles/tokens.css');
/**
 * @param {string} css
 * @param {string} wanted
 * @param {(at: string[]) => boolean} atOk
 */
const propsOf = (css, wanted, atOk) => {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const { selector, body, at } of eachRule(css)) {
    if (selector !== wanted || !atOk(at)) continue;
    for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) map.set(name, value.trim());
  }
  return map;
};
/** @param {string[]} at */
const screenOnly = (at) => at.every((a) => /^@media\s+screen$/.test(a.trim()));
/** @param {string[]} at */
const darkMedia = (at) => at.length === 1 && /prefers-color-scheme:\s*dark/.test(at[0]);

/** Die Farbwelten von tokens.css: hell (:root) und dunkel (beide Wege). */
function tokenScopes() {
  const css = tokensCss();
  const light = propsOf(css, ':root', screenOnly);
  const dark = new Map([
    ...light,
    ...propsOf(css, ':root:not([data-theme="light"])', darkMedia),
    ...propsOf(css, '[data-theme="dark"]', screenOnly),
  ]);
  return { light, dark };
}

/**
 * Loest `var()`-Ketten auf und rechnet `calc(a * b)` mit zwei Zahlen aus.
 * @param {Map<string, string>} scope
 * @param {string} value
 * @param {number} [depth]
 * @returns {string}
 */
function resolveToken(scope, value, depth = 0) {
  if (depth > 12) return value;
  return value
    .replace(/var\(\s*(--[\w-]+)\s*\)/g, (/** @type {string} */ all, /** @type {string} */ name) => (scope.has(name) ? resolveToken(scope, scope.get(name) ?? '', depth + 1) : all))
    .replace(/calc\(\s*([\d.]+)\s*\*\s*([\d.]+)\s*\)/g, (_all, /** @type {string} */ a, /** @type {string} */ b) => String(Number((Number(a) * Number(b)).toFixed(4))));
}
/** @param {string} v */
const normValue = (v) => v.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').trim().toUpperCase();

/**
 * Abweichungen der Spiegel einer Seite von tokens.css.
 * @param {string} style das Stylesheet der Seite
 * @param {{ light: Map<string, string>, dark: Map<string, string> }} scopes
 */
function mirrorDrift(style, scopes) {
  const drift = [];
  let checked = 0;
  /** @type {[string, string, (at: string[]) => boolean, Map<string, string>][]} */
  const worlds = [
    ['hell', ':root', (at) => at.length === 0, scopes.light],
    ['dunkel (System)', ':root:not([data-theme="light"])', darkMedia, scopes.dark],
    ['dunkel (Wahl)', ':root[data-theme="dark"]', (at) => at.length === 0, scopes.dark],
  ];
  for (const [label, selector, atOk, scope] of worlds) {
    const declared = propsOf(style, selector, atOk);
    if (label !== 'hell' && declared.size === 0) drift.push(`${label}: kein Block`);
    for (const [name, value] of declared) {
      const token = TOKEN_ALIASES[name] ?? name;
      if (!scope.has(token)) { drift.push(`${label}: ${name} hat kein Gegenstueck in tokens.css`); continue; }
      const expected = resolveToken(scope, scope.get(token) ?? '');
      checked += 1;
      if (normValue(expected) !== normValue(value)) drift.push(`${label}: ${name} ist ${value}, tokens.css ${token} ${expected}`);
    }
  }
  return { drift, checked };
}

test('Leser: Spiegel-Abgleich findet abweichende und unbekannte Werte (erfundene Faelle)', () => {
  const scopes = {
    light: new Map([['--a', '#111111'], ['--b', 'var(--a)'], ['--color-text-primary', '#222222'], ['--s', '2'], ['--i', 'inset 0 rgba(0, 0, 0, calc(0.5 * var(--s)))']]),
    dark: new Map([['--a', '#333333'], ['--b', 'var(--a)'], ['--color-text-primary', '#444444']]),
  };
  const page = (/** @type {string} */ light, /** @type {string} */ dark) => `:root { ${light} } @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${dark} } } :root[data-theme="dark"] { ${dark} }`;
  assert.deepEqual(mirrorDrift(page('--b: #111111; --color-text: #222222; --i: inset 0 rgba(0,0,0,1);', '--b: #333333;'), scopes).drift, []);
  assert.deepEqual(mirrorDrift(page('--b: #999999;', '--b: #333333;'), scopes).drift, ['hell: --b ist #999999, tokens.css --b #111111']);
  assert.deepEqual(mirrorDrift(page('--erfunden: 1px;', '--b: #333333;'), scopes).drift, ['hell: --erfunden hat kein Gegenstueck in tokens.css']);
  assert.deepEqual(mirrorDrift(page('--b: #111111;', ''), scopes).drift, ['dunkel (System): kein Block', 'dunkel (Wahl): kein Block']);
});

test('die Werte der beiden statischen Seiten sind die von tokens.css (Ausnahme "inline" mit Verfallsdatum an beiden Enden)', () => {
  const scopes = tokenScopes();
  assert.ok(scopes.light.size > 100 && scopes.dark.size > scopes.light.size - 1, 'tokens.css nicht gelesen');
  for (const file of STATIC_PAGES) {
    const doc = page(file);
    // Ende 1, der Anlass: die Seite laedt kein App-Stylesheet (oben geprueft).
    // Laedt sie tokens.css eines Tages doch, entfaellt der Spiegel - dieser
    // Test meldet es, weil die Seite dann keinen :root-Block mehr braucht.
    assert.equal(doc.querySelectorAll('link').filter((el) => /tokens/.test(el.getAttribute('href') ?? '')).length, 0, `${file}: laedt tokens.css - dann die Spiegel streichen`);
    // Ende 2, die Gleichheit.
    const { drift, checked } = mirrorDrift(one(doc, 'style').textContent, scopes);
    assert.ok(checked >= 20, `${file}: Reichweiten-Nachweis, nur ${checked} Werte verglichen`);
    assert.deepEqual(drift, [], `${file}: die gespiegelten Werte weichen von tokens.css ab`);
  }
});

/* ── Das Beispiel fuer eine Wandseite auf alten Tablets (#3796) ─────────── */

const WALL_GUIDE = 'docs/wall-page-example.md';
/** Was Safari 12 im Stylesheet nicht kennt oder anders liest. */
const NEWER_CSS = /var\(|:has\(|:is\(|:where\(|@(?:container|layer|supports)|\b(?:gap|inset|aspect-ratio)\s*:|\b(?:clamp|min|max)\(|color-mix|display:\s*(?:grid|flex)|\b(?:margin|padding|border|inset)-(?:inline|block)\b/;

/**
 * Startet das Programm der Anleitung gegen einen nachgebauten Yuvomi-Server.
 * @param {(url: string) => unknown} answer  JSON je Adresse, oder ein Status als Zahl
 * @param {(page: string, seen: import('node:http').IncomingMessage[]) => Promise<void>} check
 */
async function withWallPage(answer, check) {
  const block = /```js\n([\s\S]*?)```/.exec(read(WALL_GUIDE));
  assert.ok(block, `${WALL_GUIDE}: kein Codeblock`);
  const file = join(tempDir('yuvomi-wall-guide-'), 'wall.mjs');
  writeFileSync(file, block[1]);
  /** @type {import('node:http').IncomingMessage[]} */
  const seen = [];
  const api = createServer((req, res) => {
    seen.push(req);
    const body = answer(String(req.url));
    if (typeof body === 'number') res.writeHead(body).end('{}');
    else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  const free = createServer();
  api.listen(0, '127.0.0.1');
  free.listen(0, '127.0.0.1');
  await Promise.all([once(api, 'listening'), once(free, 'listening')]);
  const port = (/** @type {import('node:http').Server} */ server) => /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const own = port(free);
  free.close();
  await once(free, 'close');
  const child = spawn(process.execPath, [file], {
    env: { PATH: process.env.PATH, YUVOMI_URL: `http://127.0.0.1:${port(api)}/`, YUVOMI_TOKEN: 'secret-token', TIME_ZONE: 'Europe/Berlin', PORT: String(own) },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    await once(child.stdout, 'data');
    await check(`http://127.0.0.1:${own}/`, seen);
  } finally {
    child.kill();
    api.close();
  }
}

/** Das eine Skript der Seite, klassisch und ohne Attribute. @param {string} html */
function onlyScript(html) {
  assert.equal(html.toLowerCase().split('<script').length, 2, 'genau ein Skript');
  const [, rest] = html.split('<script>');
  assert.ok(rest, 'klassisch und in der Seite');
  return rest.split('</script>')[0];
}

/** Der Kalendertag in Berlin, `shift` Tage weiter. @param {number} [shift] */
const berlinDay = (shift = 0) => {
  const day = new Date(`${new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + shift);
  return day.toISOString().split('T')[0];
};

test('#3796: das Beispiel zeigt heute, liest nur, und die Seite versteht ein Browser an der ES5-Grenze', async () => {
  const event = (/** @type {string} */ title, /** @type {string} */ start, /** @type {string | null} */ end, all_day = 0) => ({ title, start_datetime: start, end_datetime: end, all_day });
  const instant = `${berlinDay()}T10:00:00Z`;
  const shown = new Date(instant).toLocaleTimeString('sv-SE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
  await withWallPage((url) => (url.startsWith('/api/v1/weather')
    ? { data: { city: 'Berlin', current: { temp: 7 } } }
    : {
      upcomingEvents: [
        event('<img src=x onerror=alert(1)>', `${berlinDay()}T18:30`, null),
        event('Moment', instant, null),
        event('Holiday', berlinDay(-1), berlinDay(1), 1),
        event('Night train', `${berlinDay(-1)}T22:00`, `${berlinDay()}T06:15`),
        event('Ended at midnight', `${berlinDay(-1)}T20:00`, `${berlinDay()}T00:00`),
        event('Tomorrow', `${berlinDay(1)}T09:00`, null),
      ],
      users: [{ id: 4, display_name: 'Mia & Ben' }],
      wallTasks: [{ user_id: 4, open_count: 3, open: [{ id: 1, title: 'Bins', due_date: berlinDay() }], done: [{ id: 2, title: 'Done already' }] }],
    }), async (page, seen) => {
    const res = await fetch(page);
    const html = await res.text();
    assert.equal(res.status, 200);

    assert.match(html, /18:30<\/b> &#60;img src=x onerror=alert\(1\)&#62;/, 'der Titel ist Text');
    assert.ok(html.includes(`${shown}</b> Moment`), `ein Zeitpunkt steht in der Zone des Haushalts: ${shown}`);
    assert.match(html, /All day<\/b> Holiday/);
    assert.match(html, /until 06:15<\/b> Night train/);
    assert.doesNotMatch(html, /Ended at midnight|Tomorrow|Done already/);
    assert.match(html, /Mia &#38; Ben<\/b> Bins/);
    assert.match(html, /Mia &#38; Ben<\/b> 2 more<\/li>/, 'der Server kuerzt die Liste, die Seite sagt es');
    assert.match(html, /7&deg; Berlin/);

    assert.deepEqual(seen.map((req) => req.method), ['GET', 'GET']);
    assert.match(String(seen[0].url), /audience=household/, 'nie die persoenliche Fassung');
    assert.ok(!html.includes('secret-token'), 'das Token bleibt im Programm');

    const script = onlyScript(html);
    assert.deepEqual(es5Findings(script), []);
    assert.doesNotMatch(script, /\bfetch\b|\bPromise\b/);
    const css = String(/<style>([\s\S]*?)<\/style>/.exec(html)?.[1]);
    assert.ok(css.length > 100);
    assert.equal(NEWER_CSS.exec(css), null);
  });
});

test('#3796: ohne Wetter bleibt die Seite stehen, ohne Yuvomi antwortet sie mit einem Fehler statt mit einem leeren Tag', async () => {
  const day = { upcomingEvents: [], users: [], wallTasks: [] };
  await withWallPage((url) => (url.startsWith('/api/v1/weather') ? { data: null } : day), async (page) => {
    const html = await (await fetch(page)).text();
    assert.match(html, /Nothing today/);
    assert.doesNotMatch(html, /class="weather"/);
  });
  await withWallPage(() => 401, async (page) => {
    const res = await fetch(page);
    assert.equal(res.status, 502);
    assert.doesNotMatch(await res.text(), /Nothing today/);
  });
});

test('#3796: die Seite laedt sich aus der gelesenen Antwort neu und versucht es nach einem Fehler weiter', async () => {
  const day = { upcomingEvents: [], users: [], wallTasks: [] };
  let answer = /** @type {unknown} */ (day);
  await withWallPage((url) => (url.startsWith('/api/v1/weather') ? { data: null } : answer), async (page) => {
    const script = onlyScript(await (await fetch(page)).text());
    /** @type {(() => void)[]} */
    const timers = [];
    /** @type {any[]} */
    const requests = [];
    /** @type {string[]} */
    const written = [];
    class Request {
      constructor() { requests.push(this); }
      open() {}
      send() {}
    }
    const later = (/** @type {() => void} */ run) => { timers.push(run); };
    runInContext(script, createContext({
      setTimeout: later, setInterval: later, XMLHttpRequest: Request,
      location: { href: page, reload() { written.push('second request'); } },
      document: { open() {}, write: (/** @type {string} */ html) => { written.push(html); }, close() {} },
    }));
    const round = (/** @type {object} */ result) => {
      const run = timers.pop();
      assert.ok(run, 'der naechste Versuch ist eingeplant');
      run();
      const request = requests.at(-1);
      Object.assign(request, result);
      if (request.status) request.onload?.();
      else request.onerror?.();
      request.onloadend?.();
    };
    round({ status: 502, responseText: 'error' });
    round({ status: 0, responseText: '' });
    assert.deepEqual(written, [], 'ohne Antwort bleibt die letzte Seite');
    round({ status: 200, responseText: '<p>new</p>' });
    assert.deepEqual(written, ['<p>new</p>']);
  });
  answer = 503;
  await withWallPage(() => answer, async (page) => {
    assert.match(await (await fetch(page)).text(), /<meta http-equiv="refresh" content="60">/, 'auch die Fehlerseite versucht es weiter');
  });
});
