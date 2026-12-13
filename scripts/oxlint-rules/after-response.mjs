/**
 * Module: oxlint rules FLOATING-JOB, GET-LATE-WRITE and GET-AWAIT - work the restore cannot see
 * Purpose: The restore waits for admitted writing requests up to their `res.end()` and for jobs in
 *          `runExternalJob()` (server/utils/restore-state.js). Two kinds of work slip past it, and
 *          each can write into a locked, closed or already replaced database:
 *          - FLOATING-JOB (#1532): a promise that a route or a timer leaves running - a chain with
 *            `.catch/.then/.finally`, or a call of a function defined `async` somewhere under
 *            server/, whose result is neither awaited, returned nor assigned; also an async
 *            callback handed to a timer or an event. It must carry `runExternalJob(` at its head or
 *            call a function the scanner proves to be a wrapper (its body starts with
 *            `return runExternalJob(`, `return runSerialized(`, `return runSerializedDb(` or
 *            `return runDbJob(`, and every definition of that name is one). `runDbJob()`
 *            (server/utils/db-job.ts) is `runExternalJob()` that reads the connection after the
 *            restore check; `runSerializedDb()` (server/utils/sync-lock.js) queues such a job.
 *          - GET-LATE-WRITE and GET-AWAIT (#1551): GET does not count as a writing request, so a
 *            GET route whose handler writes after an await (directly, in a listener such as the
 *            Google `tokens` event, or through a function that does) carries
 *            `refuseWhileRestoring` (server/middleware/restore-gate.js). The call graph is
 *            resolved over imports (`import * as ns`, `import { a as b }`, `export { x } from`)
 *            and calls in the same file, not over bare names. It does not follow calls on objects
 *            built by factories (DMS and recipe adapters, clients); so every other GET route that
 *            awaits without the guard is GET-AWAIT, listed with why it writes nothing.
 *          The deliberate exceptions of all three stand in lint-baseline-reasons.json, one key per
 *          file with the number of places and their reasons (scripts/check-lint-baseline.ts,
 *          REASONED).
 *          The scanners read the source with comments and literals neutralised (a call in a
 *          comment or string is dead), and over the whole server/ tree next to the linted file
 *          (the async names and the call graph cross files); the tree is read once per lint run.
 *          Their self-tests on source strings are test/test-after-response-jobs.js, the rules on
 *          a tree the fixture test/fixtures/lint/after-response/.
 * Blind:   a promise passed as an argument to a function that drops it (`foo(x().catch(...))`)
 *          counts as consumed; a write through a factory object; SQL built elsewhere.
 * WHY: moved out of the text guard test/test-after-response-jobs.js (phase 2, F16): the
 *      allowlists with their counts became baseline keys with reasons.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { withoutCommentsKeepingLines } from '../../test/source-text.js';

/** Aufrufer, die ein uebergebenes Callback spaeter ohne Blick auf sein Ergebnis starten. */
const TIMER = /(?<![\w$.])(?:setTimeout|setInterval|setImmediate|queueMicrotask|process\.nextTick|cron\.schedule|\.on|\.once)\s*\(/g;

/** Woerter, hinter denen ein Aufruf verbraucht ist (oder gar keiner, sondern eine Definition). */
const VERBRAUCHT_NACH_WORT = new Set([
  'await', 'return', 'yield', 'throw', 'new', 'typeof', 'delete', 'in', 'of', 'instanceof',
  'case', 'function', 'async', 'get', 'set', 'static',
]);
/** Woerter, hinter denen eine Anweisung beginnt. */
const ANWEISUNG_NACH_WORT = new Set(['else', 'do', 'void']);

const IDENT = /[\w$#]/;

/** Index der zu `code[close]` passenden oeffnenden Klammer, rueckwaerts. */
function openerOf(/** @type {string} */ code, /** @type {number} */ close) {
  /** @type {Record<string, string>} */
  const pair = { ')': '(', ']': '[', '}': '{' };
  const want = pair[code[close]];
  let depth = 0;
  for (let i = close; i >= 0; i--) {
    const c = code[i];
    if (c === code[close]) depth++;
    else if (c === want && --depth === 0) return i;
  }
  return -1;
}

/** Index hinter der zu `code[open]` passenden schliessenden Klammer. */
function closerOf(/** @type {string} */ code, /** @type {number} */ open) {
  /** @type {Record<string, string>} */
  const pair = { '(': ')', '[': ']', '{': '}' };
  const want = pair[code[open]];
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === code[open]) depth++;
    else if (c === want && --depth === 0) return i + 1;
  }
  return code.length;
}

function skipSpaceBack(/** @type {string} */ code, /** @type {number} */ i) {
  while (i > 0 && /\s/.test(code[i - 1])) i--;
  return i;
}

/**
 * Anfang der Aufrufkette, die bei `pos` einen Bezeichner oder `.name` hat:
 * rueckwaerts ueber Bezeichner, Punkte (auch `?.`) und geklammerte Gruppen.
 */
function chainStart(/** @type {string} */ code, /** @type {number} */ pos, { atName = false } = {}) {
  let i = pos;
  // Steht `pos` auf einem Namen, kommt davor nur noch ein Punkt in Frage -
  // ein Wort davor (`await`, `return`, `else`) gehoert nicht zur Kette.
  let expectDot = atName;
  for (;;) {
    let j = skipSpaceBack(code, i);
    if (expectDot) {
      if (j > 0 && code[j - 1] === '.') {
        i = j - 1;
        if (i > 0 && code[i - 1] === '?') i--;
        expectDot = false;
        continue;
      }
      return i;
    }
    if (j > 0 && (code[j - 1] === ')' || code[j - 1] === ']')) {
      const open = openerOf(code, j - 1);
      if (open < 0) return i;
      i = open;
      continue;
    }
    if (j > 0 && IDENT.test(code[j - 1])) {
      while (j > 0 && IDENT.test(code[j - 1])) j--;
      i = j;
      expectDot = true;
      continue;
    }
    return i;
  }
}

/**
 * Was steht vor dem Kettenanfang? 'anweisung' (das Ergebnis faellt weg),
 * 'pfeil' (Rumpf eines Pfeils ohne Block), 'verbraucht' oder 'definition'.
 */
function position(/** @type {string} */ code, /** @type {number} */ start) {
  const j = skipSpaceBack(code, start);
  if (j === 0) return 'anweisung';
  const c = code[j - 1];
  if (c === '>' && code[j - 2] === '=') return 'pfeil';
  if (';{}'.includes(c)) return 'anweisung';
  if (c === ')') return 'anweisung'; // `if (x) foo()`, `for (...) foo()`
  if (IDENT.test(c)) {
    let k = j;
    while (k > 0 && IDENT.test(code[k - 1])) k--;
    const word = code.slice(k, j);
    if (ANWEISUNG_NACH_WORT.has(word)) return 'anweisung';
    if (VERBRAUCHT_NACH_WORT.has(word)) return 'verbraucht';
    return 'verbraucht';
  }
  return 'verbraucht';
}

/** Die erste aufgerufene Funktion der Kette ab `start`, z. B. `pushService.sendPushToUser`. */
function firstCallee(/** @type {string} */ code, /** @type {number} */ start) {
  const m = code.slice(start).match(/^[\w$#.?\s]*?(?=\s*\()/);
  return (m ? m[0] : '').replace(/\s+/g, '').replace(/\?\./g, '.');
}

/** Alle Definitionen je Name, und ob sie eine Huelle sind. */
function collectDefinitions(/** @type {Map<string, string>} */ sources) {
  const asyncNames = new Set();
  const defs = new Map(); // name -> [{ file, wrapper }]
  const add = (/** @type {string} */ name, /** @type {string} */ file, /** @type {boolean} */ wrapper) => {
    if (!defs.has(name)) defs.set(name, []);
    defs.get(name).push({ file, wrapper });
  };
  const huelle = (/** @type {string} */ body) => /^\s*return\s+(?:runExternalJob|runSerializedDb|runSerialized|runDbJob)\s*\(/.test(body);
  for (const [file, code] of sources) {
    for (const m of code.matchAll(/(?<![\w$.])(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[2];
      if (m[1]) asyncNames.add(name);
      const open = m.index + m[0].length - 1;
      const afterParams = closerOf(code, open);
      const brace = code.indexOf('{', afterParams);
      add(name, file, huelle(code.slice(brace + 1)));
    }
    for (const m of code.matchAll(/(?<![\w$.])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(async\b)?\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*/g)) {
      const name = m[1];
      if (m[2]) asyncNames.add(name);
      const rest = code.slice(m.index + m[0].length);
      add(name, file, /^(?:runExternalJob|runSerializedDb|runSerialized|runDbJob)\s*\(/.test(rest) || (rest.startsWith('{') && huelle(rest.slice(1))));
    }
    for (const m of code.matchAll(/(?<![\w$.])async\s+(?!function\b)(#?[A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[1].replace(/^#/, '');
      asyncNames.add(name);
      const open = m.index + m[0].length - 1;
      const brace = code.indexOf('{', closerOf(code, open));
      add(name, file, huelle(code.slice(brace + 1)));
    }
  }
  return { asyncNames, defs };
}

/**
 * Schwimmende Promises in `sources` (Map datei -> Quelltext, bereits ohne
 * Kommentare und Literale).
 * @returns {{ file: string, line: number, callee: string, ok: boolean, form: string }[]}
 */
export function floatingPromises(/** @type {Map<string, string>} */ sources) {
  const { asyncNames, defs } = collectDefinitions(sources);
  const isHuelle = (/** @type {string} */ callee) => {
    const last = callee.split('.').pop();
    if (last === 'runExternalJob' || last === 'runDbJob') return true;
    const list = defs.get(last);
    return !!list && list.length > 0 && list.every((/** @type {any} */ d) => d.wrapper);
  };
  const found = [];
  for (const [file, code] of sources) {
    const seen = new Set();
    const lineOf = (/** @type {number} */ i) => code.slice(0, i).split('\n').length;
    const report = (/** @type {number} */ start, /** @type {string} */ form) => {
      if (seen.has(start)) return;
      seen.add(start);
      const callee = firstCallee(code, start);
      found.push({ file, line: lineOf(start), callee, ok: isHuelle(callee), form });
    };
    // 1) Ketten mit .catch/.then/.finally als Anweisung oder Pfeilrumpf.
    for (const m of code.matchAll(/\.\s*(?:catch|then|finally)\s*\(/g)) {
      const start = chainStart(code, m.index);
      const where = position(code, start);
      if (where === 'anweisung' || where === 'pfeil') report(start, `.${m[0].replace(/[.\s(]/g, '')}`);
    }
    // 2) Aufruf einer async-Funktion als Anweisung.
    for (const m of code.matchAll(/(?<![\w$#])(#?[A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[1].replace(/^#/, '');
      if (!asyncNames.has(name)) continue;
      const open = m.index + m[0].length - 1;
      const after = code.slice(closerOf(code, open)).match(/^\s*(\S)/);
      if (after && after[1] === '{') continue; // Methodendefinition
      const start = chainStart(code, m.index, { atName: true });
      // Die Express-Objekte sind nie ein Promise: `res.send()` heisst nur so wie
      // die async-Methode `send()` der Benachrichtigungskanaele.
      if (/^(?:res|req|app|router)\./.test(firstCallee(code, start))) continue;
      if (position(code, start) === 'anweisung') report(start, 'async-Aufruf');
    }
    // 3) async-Funktion oder async-Pfeil als Callback eines Timers/Ereignisses.
    for (const m of code.matchAll(TIMER)) {
      const args = code.slice(m.index + m[0].length, closerOf(code, m.index + m[0].length - 1) - 1);
      for (const arg of args.split(',').map((/** @type {any} */ a) => a.trim())) {
        if (/^async\b/.test(arg)) {
          found.push({ file, line: lineOf(m.index), callee: 'async-Callback', ok: false, form: 'timer' });
        } else if (/^[A-Za-z_$][\w$.]*$/.test(arg) && asyncNames.has(arg.split('.').pop())) {
          found.push({ file, line: lineOf(m.index), callee: arg, ok: isHuelle(arg), form: 'timer' });
        }
      }
    }
  }
  return found;
}


const SCHLUESSELWORT = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'typeof', 'await', 'new', 'super', 'import',
  'export', 'do', 'else', 'try', 'with', 'yield', 'delete', 'void', 'in', 'of', 'instanceof', 'case', 'throw',
]);
const DB_SCHREIBT = /\.\s*run\s*\(|(?:\bdb|\bdatabase|\bconn|\))\s*\.\s*exec\s*\(/;
const RUECKRUF = /(?:\.\s*(?:on|once|then|catch|finally)\s*(?:\?\.\s*)?|(?<![\w$.])(?:setTimeout|setInterval|setImmediate|queueMicrotask|process\.nextTick)\s*)\(/g;

/** Ende eines Pfeilrumpfs ohne Block: bis `;` oder `,` auf Tiefe 0 oder die schliessende Klammer. */
function ausdrucksEnde(/** @type {string} */ code, /** @type {number} */ i) {
  let depth = 0;
  for (; i < code.length; i++) {
    const c = code[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (--depth < 0) return i; }
    else if ((c === ';' || c === ',') && depth === 0) return i;
  }
  return i;
}

/** Die Argumente von `runExternalJob(...)`/`runSerialized(...)`/`runSerializedDb(...)`/`runDbJob(...)` leeren: der Restore sieht diese Arbeit. */
function ohneJobs(/** @type {string} */ text) {
  let out = text;
  for (const m of text.matchAll(/(?<![\w$.])(?:runExternalJob|runSerializedDb|runSerialized|runDbJob)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const end = closerOf(text, open);
    out = out.slice(0, open + 1) + ' '.repeat(Math.max(0, end - open - 2)) + out.slice(end - 1);
  }
  return out;
}

/** Der Text hinter dem ersten `await` samt seinem Operanden - erst dort hat die Funktion nachgegeben. */
function nachDemErstenAwait(/** @type {string} */ text) {
  const m = text.match(/(?<![\w$])await\b\s*/);
  if (!m) return null;
  let i = (m.index ?? 0) + m[0].length;
  const start = i;
  for (;;) {
    const rest = text.slice(i);
    const name = rest.match(/^\s*(?:\?\.\s*|\.\s*)?#?[A-Za-z_$][\w$]*/);
    if (name && (i === start || /^\s*\??\./.test(rest))) { i += name[0].length; continue; }
    const group = rest.match(/^\s*(?:\?\.\s*)?[([]/);
    if (group) { i = closerOf(text, i + group[0].length - 1); continue; }
    return text.slice(i);
  }
}

/**
 * Spaet schreibende Funktionen und GET-Routen in `files` (Map datei ->
 * `{ code, raw }`: ohne Kommentare, `code` zusaetzlich ohne Literale).
 */
export function lateWrites(/** @type {Map<string, { code: string, raw: string }>} */ files) {
  const defs = new Map(); // datei|name -> [{ file, body }]
  const imports = new Map(); // datei -> { ns, named }
  const reexports = new Map(); // datei -> name -> [datei, name]
  const resolveSpec = (/** @type {string} */ file, /** @type {string} */ spec) => {
    if (!spec.startsWith('.')) return null;
    const target = posix.normalize(posix.join(posix.dirname(file), spec));
    return files.has(target) ? target : null;
  };
  const addDef = (/** @type {string} */ file, /** @type {string} */ name, /** @type {number} */ start, /** @type {number} */ end) => {
    const key = `${file}|${name}`;
    if (!defs.has(key)) defs.set(key, []);
    defs.get(key).push({ file, start, end });
  };
  for (const [file, { code, raw }] of files) {
    // Rumpf ab der Parameterliste: ein Standardwert (`client = loadAuthorizedClient()`) gehoert dazu.
    for (const m of code.matchAll(/(?<![\w$.])(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      addDef(file, m[1], open, closerOf(code, code.indexOf('{', closerOf(code, open))));
    }
    for (const m of code.matchAll(/(?<![\w$.])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\b)?\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*/g)) {
      const s = m.index + m[0].length;
      addDef(file, m[1], m.index, code[s] === '{' ? closerOf(code, s) : ausdrucksEnde(code, s));
    }
    for (const m of code.matchAll(/^[ \t]*(?:static\s+)?(?:async\s+)?(#?[A-Za-z_$][\w$]*)\s*\(/gm)) {
      const name = m[1].replace(/^#/, '');
      if (SCHLUESSELWORT.has(name)) continue;
      const open = m.index + m[0].length - 1;
      const close = closerOf(code, open);
      const brace = code.slice(close).match(/^\s*\{/);
      if (brace) addDef(file, name, open, closerOf(code, close + brace[0].length - 1));
    }
    const ns = new Map();
    const named = new Map();
    for (const m of raw.matchAll(/(?<![\w$.])import\s+([^'";]*?)\s*from\s*['"]([^'"]+)['"]/g)) {
      const target = resolveSpec(file, m[2]);
      if (!target) continue;
      const star = m[1].match(/\*\s+as\s+([\w$]+)/);
      if (star) ns.set(star[1], target);
      const standard = m[1].match(/^([\w$]+)\s*(?:,|$)/);
      if (standard) ns.set(standard[1], target);
      const braces = m[1].match(/\{([^}]*)\}/);
      for (const part of braces ? braces[1].split(',') : []) {
        const [orig, local] = part.trim().split(/\s+as\s+/);
        if (orig) named.set((local || orig).trim(), [target, orig.trim()]);
      }
    }
    const rex = new Map();
    for (const m of raw.matchAll(/(?<![\w$.])export\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      const target = resolveSpec(file, m[2]);
      for (const part of target ? m[1].split(',') : []) {
        const [orig, local] = part.trim().split(/\s+as\s+/);
        if (orig) rex.set((local || orig).trim(), [target, orig.trim()]);
      }
    }
    imports.set(file, { ns, named });
    reexports.set(file, rex);
  }
  /** @type {(file: string, name: string, depth?: number) => string | null} */
  const keyOf = (file, name, depth = 0) => {
    const key = `${file}|${name}`;
    if (defs.has(key)) return key;
    const via = reexports.get(file)?.get(name);
    return via && depth < 5 ? keyOf(via[0], via[1], depth + 1) : null;
  };
  const resolveName = (/** @type {string} */ file, /** @type {string} */ name) => {
    const local = keyOf(file, name);
    if (local) return local;
    const imported = imports.get(file).named.get(name);
    return imported ? keyOf(imported[0], imported[1]) : null;
  };
  // Aufrufe in `text`, aufgeloest: `f()`, `this.f()`, `ns.f()`. Andere Objekte bleiben offen.
  const callsIn = (/** @type {string} */ file, /** @type {string} */ text) => {
    const out = [];
    for (const m of text.matchAll(/(?<![\w$#.])(?:([A-Za-z_$][\w$]*)\s*\??\.\s*)?(#?[A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[2].replace(/^#/, '');
      if (SCHLUESSELWORT.has(name)) continue;
      const obj = m[1];
      let key = null;
      if (!obj) key = resolveName(file, name);
      else if (obj === 'this') key = keyOf(file, name);
      else if (imports.get(file).ns.has(obj)) key = keyOf(imports.get(file).ns.get(obj), name);
      if (key) out.push(key);
    }
    return out;
  };
  for (const list of defs.values()) {
    for (const d of list) d.body = ohneJobs((files.get(d.file)?.code ?? '').slice(d.start, d.end));
  }

  const writers = new Set();
  const writesIn = (/** @type {string} */ file, /** @type {string} */ text) => {
    if (DB_SCHREIBT.test(text)) return 'direkt';
    return callsIn(file, text).find((key) => writers.has(key)) ?? null;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const [key, list] of defs) {
      if (!writers.has(key) && list.some((/** @type {any} */ d) => writesIn(d.file, d.body))) { writers.add(key); changed = true; }
    }
  }

  const late = new Map();
  const lateIn = (/** @type {string} */ file, /** @type {string} */ text) => {
    const rest = nachDemErstenAwait(text);
    const afterAwait = rest === null ? null : writesIn(file, rest);
    if (afterAwait) return `schreibt nach await (${afterAwait})`;
    for (const m of text.matchAll(RUECKRUF)) {
      const open = m.index + m[0].length - 1;
      const inCallback = writesIn(file, text.slice(open, closerOf(text, open)));
      if (inCallback) return `Rueckruf ${m[0].replace(/\s/g, '')} schreibt (${inCallback})`;
    }
    const callee = callsIn(file, text).find((key) => late.has(key));
    return callee ? `ruft ${callee}` : null;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const [key, list] of defs) {
      if (late.has(key)) continue;
      for (const d of list) {
        const why = lateIn(d.file, d.body);
        if (why) { late.set(key, why); changed = true; break; }
      }
    }
  }

  const routes = [];
  for (const [file, { code, raw }] of files) {
    for (const m of code.matchAll(/(?<![\w$])[A-Za-z_$][\w$]*\s*\.\s*get\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const first = raw.slice(open + 1).trimStart();
      if (!/^['"`[]/.test(first)) continue;
      const args = code.slice(open + 1, closerOf(code, open) - 1);
      if (!args.includes(',')) continue; // `map.get('x')`, kein Handler
      const path = first.startsWith('[') ? first.slice(0, first.indexOf(']') + 1) : first.match(/^(['"`])(.*?)\1/)?.[2];
      const text = ohneJobs(args);
      // Handler, die als Name uebergeben werden, gehoeren mit zum Text.
      const handlers = [...text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?=,|$)/g)]
        .map((h) => resolveName(file, h[1])).filter(Boolean);
      let why = lateIn(file, text);
      if (!why) {
        const handler = handlers.find((key) => late.has(key));
        if (handler) why = `Handler ${handler}`;
      }
      routes.push({
        file,
        line: code.slice(0, m.index).split('\n').length,
        path,
        guarded: /(?<![\w$.])refuseWhileRestoring(?![\w$])/.test(args),
        why,
        awaits: /(?<![\w$])await\b/.test(text)
          || handlers.some((key) => defs.get(key).some((/** @type {any} */ d) => /(?<![\w$])await\b/.test(d.body))),
      });
    }
  }
  return { late, routes };
}


/** @param {string} dir @returns {string[]} the .js and .ts files below `dir` */
function jsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...jsFiles(full));
    // .ts too: server/authorize/ is TypeScript, and applyDocumentAccess() (rows/documents.ts)
    // writes - a caller after an await must still count as a late writer (B3).
    else if (/\.(js|ts)$/.test(name)) out.push(full);
  }
  return out;
}

/**
 * Source strings as the scanners read them: `code` without comments and literals, `raw` without
 * comments only (the import specifiers and route paths live in literals).
 * @param {Record<string, string>} entries file (`server/...`) -> source
 */
export function scanFiles(entries) {
  return new Map(Object.entries(entries).map(([file, src]) => [file, {
    code: withoutCommentsKeepingLines(src, { blankLiterals: true }),
    raw: withoutCommentsKeepingLines(src),
  }]));
}

/** @type {Map<string, { floating: ReturnType<typeof floatingPromises>, routes: ReturnType<typeof lateWrites>['routes'] }>} */
const TREES = new Map();

/** The findings of the server/ tree under `root`, computed once per lint run. @param {string} root */
function treeFindings(root) {
  let found = TREES.get(root);
  if (!found) {
    const files = scanFiles(Object.fromEntries(jsFiles(join(root, 'server'))
      .map((full) => [relative(root, full).split('\\').join('/'), readFileSync(full, 'utf8')])));
    const codes = new Map([...files].map(([file, { code }]) => [file, code]));
    found = { floating: floatingPromises(codes), routes: lateWrites(files).routes };
    TREES.set(root, found);
  }
  return found;
}

/**
 * One rule over the tree: `pick` names the findings of the linted file.
 * @param {(found: ReturnType<typeof treeFindings>, file: string) => { line: number, message: string }[]} pick
 */
function treeRule(pick) {
  return {
    create(/** @type {any} */ context) {
      const file = relative(context.cwd, context.filename).split('\\').join('/');
      if (!file.startsWith('server/')) return {};
      return {
        Program() {
          for (const { line, message } of pick(treeFindings(context.cwd), file)) {
            context.report({ loc: { start: { line, column: 0 }, end: { line, column: 1 } }, message });
          }
        },
      };
    },
  };
}

export const floatingJob = treeRule((found, file) => found.floating
  .filter((f) => f.file === file && !f.ok)
  .map((f) => ({ line: f.line, message: `FLOATING-JOB: ${f.callee} (${f.form}) keeps running after the response outside runExternalJob(), and a restore does not wait for it (#1532); wrap it in runExternalJob(), or list the file in lint-baseline-reasons.json with why it touches no database.` })));

export const getLateWrite = treeRule((found, file) => found.routes
  .filter((r) => r.file === file && !r.guarded && r.why)
  .map((r) => ({ line: r.line, message: `GET-LATE-WRITE: GET ${r.path} writes after an await (${r.why}) without refuseWhileRestoring (#1551); put refuseWhileRestoring before the handler, or list the file in lint-baseline-reasons.json with why the restore waits for it anyway.` })));

export const getAwait = treeRule((found, file) => found.routes
  .filter((r) => r.file === file && !r.guarded && !r.why && r.awaits)
  .map((r) => ({ line: r.line, message: `GET-AWAIT: GET ${r.path} awaits without refuseWhileRestoring, and the call graph finds no write after it (#1551); put refuseWhileRestoring before the handler if it writes, or list the file in lint-baseline-reasons.json with why it writes nothing to the database after the await.` })));
