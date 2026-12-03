/**
 * Modul: Test-Isolation gegen streunende Datenbankdateien
 * Zweck: server/db.js ruft init() beim Import auf. Eine Suite, die das Modul
 *        (auch nur mittelbar) lädt, ohne DB_PATH zu setzen, öffnet damit die
 *        echte Datei im Repo-Wurzelverzeichnis: sie legt yuvomi.db an und
 *        nimmt in den nächsten Lauf mit, was der vorige hinterlassen hat.
 *        Dieser Test verfolgt die relativen Importe jeder Test-Suite und
 *        verlangt DB_PATH genau dort, wo db.js wirklich erreicht wird.
 *        Ein berechneter Import (`import(file)`, `import(\`../server/x.js?n=${i}\`)`)
 *        zaehlt mit (#3029: test:installer-schema oeffnete so die echte
 *        yuvomi.db): ein Template mit festem Pfad vor `?` oder `${` wird
 *        verfolgt (ein Verzeichnis davor mit allem darunter), `new URL('x',
 *        import.meta.url)` ebenso; jedes andere Ziel ist unbekannt und zaehlt,
 *        als erreiche es db.js. Blind: Code fuer einen Kindprozess (ein
 *        Import in einem String), dessen Umgebung die Suite selbst uebergibt.
 * Ausführen: node --test test/test-db-isolation.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdtempSync, rmSync, statSync, readdirSync } from 'node:fs';
import { dirname, resolve, relative, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DB_MODULE = resolve(ROOT, 'server/db.js');

const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));

// Nur relative Spezifizierer: alles andere zeigt auf node_modules oder
// Node-Builtins und kann db.js nicht ziehen.
const STATIC_IMPORT  = /\bfrom\s+['"](\.[^'"]+)['"]/g;        // import x from './y.js'
const DYNAMIC_IMPORT = /\bimport\s*\(\s*['"](\.[^'"]+)['"]/g; // await import('./y.js')

/**
 * Sammelt transitiv alle relativ importierten Dateien ab `entry`.
 * @param {boolean} staticOnly - nur statischen Importen folgen. Die laufen bei
 *   ESM vor jedem Anweisungscode des Moduls, weshalb eine Zuweisung an
 *   process.env dann zu spät käme.
 */
function reachableFiles(entry, staticOnly = false) {
  const seen = new Set();
  const queue = [entry];

  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const next of edgesOf(file, staticOnly)) {
      if (next === UNKNOWN) seen.add(UNKNOWN);
      else queue.push(next);
    }
  }
  return seen;
}

/** @type {Map<string, (string | typeof UNKNOWN)[]>} Kanten je Datei und Art, einmal gelesen. */
const EDGES = new Map();

/**
 * Wohin `file` importiert: relative statische (und dynamische) Ziele, ein Verzeichnis
 * als alle Dateien darunter, berechnete Ziele einer Testdatei (UNKNOWN, wo offen).
 * @param {string} file @param {boolean} staticOnly
 */
function edgesOf(file, staticOnly) {
  const cacheKey = `${staticOnly}:${file}`;
  const known = EDGES.get(cacheKey);
  if (known) return known;
  /** @type {(string | typeof UNKNOWN)[]} */
  const edges = [];
  if (!existsSync(file)) {
    // nichts
  } else if (statSync(file).isDirectory()) {
    for (const name of readdirSync(file, { recursive: true })) {
      if (/\.(m?js|ts)$/.test(String(name))) edges.push(join(file, String(name)));
    }
  } else {
    const src = readFileSync(file, 'utf8');
    const patterns = staticOnly ? [STATIC_IMPORT] : [STATIC_IMPORT, DYNAMIC_IMPORT];
    for (const pattern of patterns) {
      for (const match of src.matchAll(pattern)) edges.push(resolve(dirname(file), match[1]));
    }
    // Testcode: test/ und Dateien ausserhalb des Repos (die Fixtures dieser Suite im Temp-Verzeichnis).
    if (!staticOnly && (file.startsWith(TEST_DIR) || !file.startsWith(ROOT + sep))) {
      for (const { target } of computedImports(src)) {
        if (target === UNKNOWN) edges.push(UNKNOWN);
        else if (target) edges.push(resolve(dirname(file), target));
      }
    }
  }
  EDGES.set(cacheKey, edges);
  return edges;
}

/** Ziel eines berechneten Imports, das der Verfolger nicht ausrechnen kann. */
const UNKNOWN = Symbol('berechneter Import');
const TEST_DIR = resolve(ROOT, 'test') + sep;
const COMPUTED_IMPORT = /\bimport\s*\(\s*(?=[\w$`])([^\n]*)/g;

/**
 * Steht `index` in einem String? Ungerade Zahl von Backticks davor (Template ueber
 * Zeilen), oder von ' bzw. " davor auf derselben Zeile. Grob, aber ein Import im
 * String ist Code fuer einen Kindprozess, kein Import dieser Datei.
 * @param {string} code @param {number} index @param {number[]} ticks - Stellen der Backticks
 */
function inString(code, index, ticks) {
  if (ticks.filter((t) => t < index).length % 2 === 1) return true;
  const line = code.slice(code.lastIndexOf('\n', index) + 1, index);
  return ['\'', '"'].some((q) => (line.match(new RegExp(`(?<!\\\\)${q}`, 'g')) ?? []).length % 2 === 1);
}

/**
 * Die berechneten Importe einer Testdatei, Kommentare ausgenommen, je mit Ziel:
 * ein relativer Pfad (Datei oder Verzeichnis), UNKNOWN, oder null fuer Code
 * eines Kindprozesses (`import(${...})` in einem String).
 * @param {string} src
 * @returns {{ index: number, target: string | typeof UNKNOWN | null }[]}
 */
function computedImports(src) {
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/^\s*\/\/.*$/gm, (c) => ' '.repeat(c.length));
  const ticks = [...code.matchAll(/`/g)].map((t) => t.index);
  return [...code.matchAll(COMPUTED_IMPORT)].map((m) => {
    const arg = m[1];
    if (arg.startsWith('${') || inString(code, m.index, ticks)) return { index: m.index, target: null };
    const url = /^new URL\(\s*['"](\.[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/.exec(arg);
    if (url) return { index: m.index, target: url[1] };
    const tpl = /^`(\.[^`$?]*)(\?|\$\{)/.exec(arg);
    if (tpl && (tpl[2] === '?' || tpl[1].endsWith('/'))) return { index: m.index, target: tpl[1] };
    return { index: m.index, target: UNKNOWN };
  });
}

/** Erreicht `entry` server/db.js, oder einen Import, dessen Ziel offen ist? @param {string} entry */
function reachesDb(entry) {
  const seen = reachableFiles(entry);
  return seen.has(DB_MODULE) || seen.has(UNKNOWN);
}

/** Statisch importierte Nachbardateien samt der Namen, die von dort kommen. */
const STATIC_BINDINGS = /^\s*import\s+([^;]+?)\s+from\s+['"](\.[^'"]+)['"]/gm;

function staticHelpers(entry) {
  const src = readFileSync(entry, 'utf8');
  const helpers = [];
  for (const match of src.matchAll(STATIC_BINDINGS)) {
    const clause = match[1];
    const names = [
      // `import { a, b as c } from …` - gebunden wird der rechte Name.
      ...(clause.match(/\{([^}]*)\}/)?.[1] ?? '')
        .split(',')
        .map((part) => part.trim().split(/\s+as\s+/).pop())
        .filter(Boolean),
      // `import x from …` - der Default steht vor der Klammer.
      ...(clause.replace(/\{[^}]*\}/g, '').split(',').map((n) => n.trim()).filter((n) => /^\w+$/.test(n))),
    ];
    helpers.push({ file: resolve(dirname(entry), match[2]), names });
  }
  return helpers;
}

/**
 * Setzt die Suite DB_PATH selbst - und zwar wirksam? Verlangt einen nicht
 * leeren Wert (db.js behandelt '' wie nicht gesetzt) und eine Zuweisung, die
 * vor jedem dynamischen Import steht, über den db.js geladen wird.
 * Erreicht ein statischer Import db.js, kann keine Zuweisung mehr helfen.
 */
function setsDbPathInTime(entry, seen = new Set()) {
  if (seen.has(entry) || !existsSync(entry)) return false;
  seen.add(entry);
  if (reachableFiles(entry, true).has(DB_MODULE)) return false;

  const src = readFileSync(entry, 'utf8');

  // Ab welcher Stelle steht DB_PATH? Es gibt drei Formen, und alle drei sind
  // dieselbe Regel - "gesetzt, bevor db.js lädt" - nur verschieden weit weg.
  const from = [];

  // ERSTE FORM: die Zuweisung hier. Die rechte Seite ist oft ein berechneter
  // Pfad (join(os.tmpdir(), …)), nicht bloß ein Literal. Abgelehnt wird nur
  // der nachweislich wirkungslose Fall: der leere String, den db.js wie
  // "nicht gesetzt" behandelt.
  //
  // ZWEITE FORM: `freshTestDbPath()` aus test/tmp-db.js. Sie setzt DB_PATH
  // ebenfalls, nur eine Datei weiter - und räumt zusätzlich die Datei eines
  // abgebrochenen Vorlaufs weg, bevor sie sie öffnet. Dieser Guard prüfte
  // vorher die SCHREIBWEISE und nicht die Regel: als die neun Datei-Suiten auf
  // den Helfer umzogen, meldete er sie alle als Verstoß, obwohl sie DB_PATH
  // strenger setzen als zuvor.
  const assignment = /process\.env\.DB_PATH\s*=\s*([^;\n]+)|freshTestDbPath\s*\(\s*['"][^'"]+['"]\s*\)/.exec(src);
  const emptyValue = assignment?.[1] !== undefined && /^(['"])\s*\1$/.test(assignment[1].trim());
  if (assignment && !emptyValue) from.push(assignment.index);

  // DRITTE FORM: ein statisch importierter Helfer erledigt beides - er setzt
  // DB_PATH und lädt db.js danach selbst (test/server-ready.js startet so den
  // ganzen Server). Dann steht hier kein DB_PATH mehr, und der Guard meldete
  // die Suite als Verstoß, obwohl die Reihenfolge im Helfer stimmt. Geprüft
  // wird sie deshalb dort - mit derselben Funktion, eine Ebene tiefer.
  for (const helper of staticHelpers(entry)) {
    if (!setsDbPathInTime(helper.file, seen)) continue;
    for (const name of helper.names) {
      const call = new RegExp(`\\b${name}\\s*\\(`).exec(src);
      if (call) from.push(call.index);
    }
  }

  if (!from.length) return false;
  const first = Math.min(...from);

  const loadPositions = [
    ...[...src.matchAll(DYNAMIC_IMPORT)]
      .filter((m) => reachesDb(resolve(dirname(entry), m[1])))
      .map((m) => m.index),
    ...computedImports(src)
      .filter(({ target }) => target === UNKNOWN || (target && reachesDb(resolve(dirname(entry), target))))
      .map(({ index }) => index),
  ];

  return loadPositions.every((pos) => first < pos);
}

/**
 * Jeder einzelne Node-Aufruf einer Test-Datei in einem npm-Skript.
 * Das Sammelskript `test` verkettet Suiten mit &&, teils über `npm run`,
 * teils direkt als `node …/test-x.js` - beide Formen müssen geprüft werden,
 * denn das Env-Prefix gilt in einer Kette immer nur für seinen eigenen Befehl.
 */
function nodeInvocations(command) {
  return command
    .split('&&')
    .map((segment) => segment.trim())
    .filter((segment) => /(^|\s)node\s/.test(segment))
    .map((segment) => {
      const match = segment.match(/(test\/[\w.-]+\.m?js)/);
      return match ? { segment, entry: resolve(ROOT, match[1]) } : null;
    })
    .filter(Boolean);
}

test('jede Suite, die server/db.js lädt, setzt DB_PATH', () => {
  const offenders = [];

  for (const [name, command] of Object.entries(pkg.scripts)) {
    if (name !== 'test' && !name.startsWith('test:')) continue;

    for (const { segment, entry } of nodeInvocations(command)) {
      if (!reachesDb(entry)) continue;

      // Zwei gleichwertige Wege: als Env-Prefix vor dem Aufruf, oder in der
      // Suite selbst gesetzt, bevor sie db.js lädt.
      if (/\bDB_PATH=[^\s'"]/.test(segment)) continue;
      if (setsDbPathInTime(entry)) continue;

      offenders.push(`${name} → ${relative(ROOT, entry)}`);
    }
  }

  assert.deepStrictEqual(
    offenders, [],
    'Diese Suiten laden server/db.js ohne DB_PATH und legen dadurch eine echte '
    + `yuvomi.db im Repo an. Setze DB_PATH=:memory: davor:\n  ${offenders.join('\n  ')}`
  );
});

test('die Reihenfolgeprüfung erkennt wirkungslose Zuweisungen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuvomi-dbguard-'));
  const dbPath = relative(dir, DB_MODULE).replaceAll('\\', '/');
  const write = (name, body) => {
    const file = join(dir, name);
    writeFileSync(file, body);
    return file;
  };

  try {
    // Statischer Import: läuft bei ESM vor jeder Anweisung, die Zuweisung
    // danach kommt zu spät und darf die Suite nicht freisprechen.
    const tooLate = write('too-late.js',
      `import * as db from '${dbPath}';\nprocess.env.DB_PATH = ':memory:';\n`);
    assert.strictEqual(setsDbPathInTime(tooLate), false, 'statischer Import zuerst');

    // Dynamischer Import nach der Zuweisung: so ist es richtig.
    const inTime = write('in-time.js',
      `process.env.DB_PATH = ':memory:';\nconst db = await import('${dbPath}');\n`);
    assert.strictEqual(setsDbPathInTime(inTime), true, 'Zuweisung vor dem Laden');

    // Dynamischer Import vor der Zuweisung: ebenfalls zu spät.
    const wrongOrder = write('wrong-order.js',
      `const db = await import('${dbPath}');\nprocess.env.DB_PATH = ':memory:';\n`);
    assert.strictEqual(setsDbPathInTime(wrongOrder), false, 'Zuweisung nach dem Laden');

    // Leerer Wert: db.js behandelt ihn wie nicht gesetzt.
    const empty = write('empty.js',
      `process.env.DB_PATH = '';\nconst db = await import('${dbPath}');\n`);
    assert.strictEqual(setsDbPathInTime(empty), false, 'leerer Wert ist wirkungslos');

    // Berechneter Pfad: gängige Form in den Route-Tests, muss zählen.
    const computed = write('computed.js',
      `process.env.DB_PATH = join(tmpdir(), 'x.db');\nconst db = await import('${dbPath}');\n`);
    assert.strictEqual(setsDbPathInTime(computed), true, 'berechneter Pfad zählt');

    // Der Helfer setzt DB_PATH eine Datei weiter - er zählt genauso, sonst
    // meldet der Guard eine Suite als Verstoß, die es strenger macht als die
    // Form, die er kennt.
    const viaHelper = write('helper.js',
      `import { freshTestDbPath } from './tmp-db.js';\nfreshTestDbPath('x');\nconst db = await import('${dbPath}');\n`);
    assert.strictEqual(setsDbPathInTime(viaHelper), true, 'freshTestDbPath zählt');

    // Aber auch er hilft nicht, wenn db.js schon statisch geladen wurde.
    const helperTooLate = write('helper-late.js',
      `import * as db from '${dbPath}';\nimport { freshTestDbPath } from './tmp-db.js';\nfreshTestDbPath('x');\n`);
    assert.strictEqual(setsDbPathInTime(helperTooLate), false, 'statischer Import schlägt auch den Helfer');

    // DRITTE FORM: der Helfer setzt DB_PATH und lädt db.js selbst - in der
    // Suite steht dann nur noch sein Aufruf. So arbeitet test/server-ready.js.
    write('good-helper.js',
      `process.env.DB_PATH = ':memory:';\nexport async function boot() { return import('${dbPath}'); }\n`);
    const viaBoot = write('via-boot.js',
      `import { boot } from './good-helper.js';\nawait boot();\n`);
    assert.strictEqual(setsDbPathInTime(viaBoot), true, 'Helfer, der DB_PATH setzt und db.js lädt, zählt');

    // Und die Gegenprobe dazu: derselbe Aufbau, nur setzt der Helfer DB_PATH
    // erst NACH seinem eigenen Import. Dann darf auch der Aufruf nichts retten.
    write('bad-helper.js',
      `const db = await import('${dbPath}');\nprocess.env.DB_PATH = ':memory:';\nexport function boot() {}\n`);
    const viaBadBoot = write('via-bad-boot.js',
      `import { boot } from './bad-helper.js';\nboot();\n`);
    assert.strictEqual(setsDbPathInTime(viaBadBoot), false, 'ein Helfer mit falscher Reihenfolge zählt nicht');

    // Der Aufruf muss VOR dem eigenen db.js-Import der Suite stehen.
    const callTooLate = write('call-late.js',
      `import { boot } from './good-helper.js';\nconst db = await import('${dbPath}');\nawait boot();\n`);
    assert.strictEqual(setsDbPathInTime(callTooLate), false, 'Helferaufruf nach dem eigenen Import zählt nicht');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('der Importverfolger erkennt db.js überhaupt', () => {
  // Schutz gegen einen Guard, der nur deshalb grün ist, weil er nichts findet:
  // eine Suite, die db.js nachweislich lädt, muss auch als solche erkannt werden.
  const known = resolve(ROOT, 'test/test-holidays.js');
  assert.ok(existsSync(known), 'Referenz-Suite fehlt');
  assert.ok(
    reachableFiles(known).has(DB_MODULE),
    'test-holidays.js importiert server/db.js, der Verfolger sieht es aber nicht'
  );
});

test('der Verfolger sieht berechnete Importe (#3029)', () => {
  const targets = (/** @type {string} */ src) => computedImports(src).map(({ target }) => (target === UNKNOWN ? 'UNKNOWN' : target));
  // So oeffnete test:installer-schema die echte yuvomi.db: das Ziel kommt aus einer Liste.
  assert.deepEqual(targets('const mods = await Promise.all(files.map((f) => import(f)));'), ['UNKNOWN']);
  assert.deepEqual(targets('await import(`../server/db.js?scenario=${++n}`);'), ['../server/db.js']);
  assert.deepEqual(targets('await import(`../server/routes/${file}`);'), ['../server/routes/']);
  assert.deepEqual(targets("await import(new URL('../server/db.js', import.meta.url));"), ['../server/db.js']);
  // Code fuer einen Kindprozess und Kommentare zaehlen nicht.
  assert.deepEqual(targets('const child = `const m = await import(auth);`;'), [null]);
  assert.deepEqual(targets("spawn(node, ['-e', 'await import(process.env.X)']);"), [null]);
  assert.deepEqual(targets('// import(file) nur im Kommentar\n/* import(x) */'), []);
  // Ein unbekanntes Ziel zaehlt, als erreiche es db.js.
  const dir = mkdtempSync(join(tmpdir(), 'yuvomi-dbguard-'));
  try {
    const suite = join(dir, 'computed.js');
    writeFileSync(suite, 'for (const f of list) await import(f);\n');
    assert.ok(reachesDb(suite), 'ein offenes Ziel zaehlt als db.js');
    assert.strictEqual(setsDbPathInTime(suite), false, 'ohne DB_PATH');
    const set = join(dir, 'computed-set.js');
    writeFileSync(set, "process.env.DB_PATH = ':memory:';\nfor (const f of list) await import(f);\n");
    assert.strictEqual(setsDbPathInTime(set), true, 'DB_PATH vor dem offenen Import');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
