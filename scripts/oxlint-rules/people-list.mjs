/**
 * Module: oxlint rules PEOPLE-LIST and PEOPLE-LIST-ACTIVE - every list of people from `users` goes
 *         through the one predicate (#1207, #1381)
 * Purpose: A `users` row is not a household member by itself (docs/DECISIONS.md, entry 4): a list
 *          that answers the question on its own shows the housekeeper, the guest or the display
 *          account where every other list hides them. So a list of people is built with
 *          `householdMemberSql()` from server/services/household-members.js; the places that see
 *          every row on purpose (user administration, sign-in, background jobs per account) stand
 *          in lint-baseline-reasons.json, one key per file with the number of lists and why
 *          (scripts/check-lint-baseline.ts, REASONED). The tag says what such a place does with a
 *          deactivated account (#1381): PEOPLE-LIST-ACTIVE when its query names
 *          `${activeAccountSql('<alias>')}` (as a filter, as `NOT` for the former accounts, or as a
 *          column that marks them), PEOPLE-LIST when it does not (it shows them, or the question
 *          does not arise there); the reason of the key says which. A list that loses or gains its
 *          activeAccountSql() moves to the other tag: a new key or a count that rises, red.
 *
 *          WHAT COUNTS AS A LIST OF PEOPLE is decided by its shape, not by a name: a
 *          `.prepare(...)` whose SQL reads `FROM users` at the top bracket level (users is the
 *          leading table - a `JOIN users` for the creator's name is a list of records with names),
 *          fetched as a list (`.all()`/`.iterate()`, or the statement is kept and used later).
 *          `.get()`/`.run()` are one row or a write.
 *
 *          WHAT COUNTS AS THE PREDICATE: a CALL of `householdMemberSql` imported from the predicate
 *          module, as a bare `${...}` in the SQL or as a constant that holds exactly that call - and
 *          only where it filters the list: in the WHERE clause of the top level, not right behind
 *          NOT, in a clause without a top-level OR, with the alias of the leading `users` table as a
 *          string. A token stream without comments is read, and strings are strings: a comment or
 *          the name as text in the SQL does not count.
 *
 *          SHADOWING: if the file binds the predicate's name or a constant holding it again
 *          (parameter, local, function, destructuring, or passes it on as a value), it never counts
 *          as the predicate in that file; scopes are not tracked - red rather than wrongly green.
 *
 * Blind (deliberately no SQL parser): SQL built at run time (a call, `let sql`, concatenation);
 *          `users` behind a schema (`main.users`), in a CTE, a derived table or a comma join, or
 *          quoted (`FROM "users"`); a binding inside a `${...}` of the SQL; logic beyond OR and a
 *          direct NOT (CASE, a comparison around the predicate); scopes of statement names (two
 *          `row` in one file are one statement); an identifier named like the internal marker
 *          `__member_<alias>__`. Counts (`COUNT(*) ... .get()`) are no list. The activeAccountSql()
 *          check reads the thirteen lines from the start of the statement.
 * WHY: moved out of the text guard test/test-household-member-guard.js (phase 2, F16); its
 *      self-tests on source strings stay there, the rule on a tree is the fixture
 *      test/fixtures/lint/people-list/.
 */
import { posix, relative } from 'node:path';

const PREDICATE_MODULE = 'server/services/household-members.js';
const PREDICATE_EXPORT = 'householdMemberSql';

// --------------------------------------------------------------------------
// Tokenizer: gerade genug JavaScript, um Kommentare, Zeichenketten, Template-
// Literale (mit verschachtelten `${}`) und Regex-Literale auseinanderzuhalten.
// --------------------------------------------------------------------------

const REGEX_AFTER_KEYWORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await']);

/**
 * Das Zeichen hinter einem Backslash, wie JavaScript es an SQLite gibt.
 *
 * `'SELECT id FROM\nusers'` kommt als echter Zeilenumbruch an. Wer nur den
 * Backslash wegwirft, liest `FROMnusers` und findet kein FROM users.
 */
const ESCAPED_WHITESPACE = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v' };
function unescaped(/** @type {string} */ ch) {
  return /** @type {Record<string, string>} */ (ESCAPED_WHITESPACE)[ch] ?? ch;
}

/** @returns {{ tokens: any[], end: number }} */
function tokenize(/** @type {string} */ src, start = 0, untilBrace = false) {
  /** @type {any[]} */
  const tokens = [];
  let i = start;
  let depth = 0;
  const prevSignificant = () => tokens[tokens.length - 1];
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      let j = i + 1;
      let value = '';
      while (j < src.length && src[j] !== ch) {
        if (src[j] === '\\') { value += unescaped(src[j + 1]); j += 2; continue; }
        value += src[j];
        j += 1;
      }
      tokens.push({ type: 'string', value, start: i });
      i = j + 1;
      continue;
    }
    if (ch === '`') {
      const quasis = [];
      const exprs = [];
      let cur = '';
      let j = i + 1;
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '\\') { cur += unescaped(src[j + 1]); j += 2; continue; }
        if (src[j] === '$' && src[j + 1] === '{') {
          quasis.push(cur);
          cur = '';
          /** @type {{ tokens: any[], end: number }} */
          const inner = tokenize(src, j + 2, true);
          exprs.push(inner.tokens);
          j = inner.end + 1;
          continue;
        }
        cur += src[j];
        j += 1;
      }
      quasis.push(cur);
      tokens.push({ type: 'template', quasis, exprs, start: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[\w$]/.test(src[j])) j += 1;
      tokens.push({ type: 'ident', value: src.slice(i, j), start: i });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[\w.]/.test(src[j])) j += 1;
      tokens.push({ type: 'number', value: src.slice(i, j), start: i });
      i = j;
      continue;
    }
    if (ch === '/') {
      const prev = prevSignificant();
      const division = prev && (
        prev.type === 'number' || prev.type === 'string' || prev.type === 'template' || prev.type === 'regex'
        || (prev.type === 'ident' && !REGEX_AFTER_KEYWORD.has(prev.value))
        || (prev.type === 'punct' && (prev.value === ')' || prev.value === ']'))
      );
      if (!division) {
        let j = i + 1;
        let inClass = false;
        while (j < src.length) {
          const c = src[j];
          if (c === '\\') { j += 2; continue; }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) break;
          else if (c === '\n') break;
          j += 1;
        }
        j += 1;
        while (j < src.length && /[a-z]/i.test(src[j])) j += 1;
        tokens.push({ type: 'regex', start: i });
        i = j;
        continue;
      }
    }
    if (untilBrace) {
      if (ch === '{') depth += 1;
      if (ch === '}') {
        if (depth === 0) return { tokens, end: i };
        depth -= 1;
      }
    }
    tokens.push({ type: 'punct', value: ch, start: i });
    i += 1;
  }
  return { tokens, end: i };
}

const isPunct = (/** @type {any} */ tok, /** @type {string} */ value) => tok?.type === 'punct' && tok.value === value;
const isIdent = (/** @type {any} */ tok, /** @type {string | undefined} */ value = undefined) => tok?.type === 'ident' && (value === undefined || tok.value === value);

function bracketPairs(/** @type {any[]} */ tokens) {
  const pairs = new Map();
  /** @type {number[]} */
  const stack = [];
  const open = { '(': ')', '[': ']', '{': '}' };
  tokens.forEach((/** @type {any} */ tok, /** @type {number} */ idx) => {
    if (tok.type !== 'punct') return;
    if (/** @type {Record<string, string>} */ (open)[tok.value]) stack.push(idx);
    else if (tok.value === ')' || tok.value === ']' || tok.value === '}') {
      const from = stack.pop();
      if (from !== undefined) pairs.set(from, idx);
    }
  });
  return pairs;
}

// --------------------------------------------------------------------------
// Datei-Analyse
// --------------------------------------------------------------------------

/** Die Token-Stellen der import-Anweisungen: dort ist ein Name gebunden, aber vertraut. */
function importRanges(/** @type {any[]} */ tokens) {
  /** @type {[number, number][]} */
  const ranges = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (!isIdent(tokens[i], 'import') || isPunct(tokens[i - 1], '.')
      || isPunct(tokens[i + 1], '(') || isPunct(tokens[i + 1], '.')) continue;
    let j = i + 1;
    while (j < tokens.length && tokens[j].type !== 'string') j += 1;
    ranges.push([i, j]);
    i = j;
  }
  return (/** @type {number} */ idx) => ranges.some(([from, to]) => from <= idx && idx <= to);
}

/**
 * Wie oft bindet die Datei `name` ausserhalb eines Imports? Gezaehlt wird
 * konservativ jedes Vorkommen im Code (nicht in `${...}` eines Templates), das
 * weder ein Aufruf (`name(`), noch ein Eigenschaftszugriff (`.name`), noch ein
 * Objektschluessel (`name:`) ist: Deklaration, Parameter, Destrukturierung -
 * aber auch ein bloss weitergereichter Wert. Keine Verfolgung von
 * Gueltigkeitsbereichen; lieber rot als falsch gruen.
 */
function bindingCount(/** @type {any[]} */ tokens, /** @type {string} */ name, /** @type {any} */ inImport) {
  let count = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!isIdent(tokens[i], name) || inImport(i)) continue;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    if (isPunct(prev, '.')) continue;
    if (isPunct(next, ':') && !isPunct(prev, '?')) continue;
    if (isPunct(next, '(') && !isIdent(prev, 'function')) continue;
    count += 1;
  }
  return count;
}

/**
 * Die Namen, unter denen das Praedikat in dieser Datei vertraut ist: importiert
 * aus dem Praedikat-Modul (im Modul selbst: seine eine Deklaration) - und von der
 * Datei nirgends sonst gebunden. Ein Parameter, eine lokale Funktion oder eine
 * Destrukturierung gleichen Namens verschattet den Import; der Guard verfolgt
 * keine Gueltigkeitsbereiche und nimmt den Namen dann in der ganzen Datei nicht.
 */
function importedPredicateNames(/** @type {any[]} */ tokens, /** @type {string} */ file, /** @type {any} */ inImport) {
  const names = new Set();
  if (file === PREDICATE_MODULE) names.add(PREDICATE_EXPORT);
  for (let i = 0; i < tokens.length; i += 1) {
    if (!isIdent(tokens[i], 'import') || !isPunct(tokens[i + 1], '{')) continue;
    let j = i + 2;
    const local = [];
    while (j < tokens.length && !isPunct(tokens[j], '}')) {
      if (isIdent(tokens[j], PREDICATE_EXPORT)) {
        local.push(isIdent(tokens[j + 1], 'as') ? tokens[j + 2].value : PREDICATE_EXPORT);
      }
      j += 1;
    }
    if (!isIdent(tokens[j + 1], 'from') || tokens[j + 2]?.type !== 'string') continue;
    const spec = tokens[j + 2].value;
    if (!spec.startsWith('.')) continue;
    const target = posix.normalize(posix.join(posix.dirname(file), spec));
    if (target === PREDICATE_MODULE) local.forEach((name) => names.add(name));
  }
  const ownDeclarations = (/** @type {string} */ name) => (file === PREDICATE_MODULE && name === PREDICATE_EXPORT ? 1 : 0);
  return new Set([...names].filter((name) => bindingCount(tokens, name, inImport) <= ownDeclarations(name)));
}

/**
 * Dateiweite Tabelle `const NAME = <Initialisierer>`. Sie kennt keine
 * Gueltigkeitsbereiche; ein zweimal deklarierter Name steht deshalb zusaetzlich
 * in `duplicates` und zaehlt nie als Praedikat.
 */
function constInitializers(/** @type {any[]} */ tokens, /** @type {Map<number, any>} */ pairs) {
  const consts = new Map();
  const duplicates = new Set();
  for (let i = 0; i < tokens.length; i += 1) {
    if (!isIdent(tokens[i], 'const') || !isIdent(tokens[i + 1]) || !isPunct(tokens[i + 2], '=')) continue;
    let j = i + 3;
    const init = [];
    while (j < tokens.length && !isPunct(tokens[j], ';')) {
      if (pairs.has(j)) {
        const end = pairs.get(j);
        init.push(...tokens.slice(j, end + 1));
        j = end + 1;
        continue;
      }
      if (isPunct(tokens[j], ')') || isPunct(tokens[j], '}') || isPunct(tokens[j], ']')) break;
      init.push(tokens[j]);
      j += 1;
    }
    if (consts.has(tokens[i + 1].value)) duplicates.add(tokens[i + 1].value);
    consts.set(tokens[i + 1].value, init);
  }
  return { consts, duplicates };
}

/**
 * Ist dieser `${...}`-Ausdruck GENAU der Praedikatsaufruf - direkt, oder als
 * Konstante, die nichts anderes haelt? Dann der Alias, den er als Zeichenkette
 * nennt ('?' fuer einen Alias, der keine Zeichenkette ist), sonst null. Ein
 * Ausdruck, der den Aufruf nur enthaelt (`pred('u') + ' OR 1'`), ist es nicht.
 */
function predicateAlias(/** @type {any[]} */ exprTokens, /** @type {any} */ ctx, seen = new Set()) {
  const first = exprTokens[0];
  if (exprTokens.length === 1 && isIdent(first) && ctx.consts.has(first.value)
    && !ctx.duplicates.has(first.value) && !seen.has(first.value)) {
    seen.add(first.value);
    return predicateAlias(ctx.consts.get(first.value), ctx, seen);
  }
  if (!isIdent(first) || !ctx.predicateNames.has(first.value) || !isPunct(exprTokens[1], '(')) return null;
  if (bracketPairs(exprTokens).get(1) !== exprTokens.length - 1) return null;
  const arg = exprTokens[2];
  return arg?.type === 'string' && /^[A-Za-z_]\w*$/.test(arg.value) ? arg.value.toLowerCase() : '?';
}

/** Platzhalter fuer ein `${...}` im gelesenen SQL: Praedikat samt Alias, oder irgendein Ausdruck. */
function exprMarker(/** @type {any[]} */ exprTokens, /** @type {any} */ ctx) {
  const alias = predicateAlias(exprTokens, ctx);
  if (alias === null) return '__expr__';
  return '__member_' + (alias === '?' ? '0' : alias) + '__';
}

function sqlText(/** @type {any[]} */ exprTokens, /** @type {any} */ ctx, seen = new Set()) {
  let text = '';
  for (let i = 0; i < exprTokens.length; i += 1) {
    const tok = exprTokens[i];
    if (tok.type === 'string') text += ' ' + tok.value + ' ';
    else if (tok.type === 'template') {
      /** @type {any[]} */
      const parts = [];
      tok.quasis.forEach((/** @type {any} */ quasi, /** @type {string} */ k) => {
        parts.push(quasi);
        if (k < tok.exprs.length) parts.push(exprMarker(tok.exprs[k], ctx));
      });
      text += ' ' + parts.join(' ') + ' ';
    } else if (tok.type === 'ident' && ctx.consts.has(tok.value) && !seen.has(tok.value) && !isPunct(exprTokens[i - 1], '.')) {
      const init = ctx.consts.get(tok.value);
      if (init.length === 1 && (init[0].type === 'string' || init[0].type === 'template')) {
        seen.add(tok.value);
        text += sqlText(init, ctx, seen);
      }
    }
  }
  return text;
}

/**
 * SQL ohne Kommentare und mit maskierten Zeichenketten - in EINEM Durchgang.
 *
 * Nacheinander geht es in beide Richtungen schief: erst die Kommentare weg,
 * und `'--'` frisst als "Kommentar" den Rest der Zeile samt Praedikat oder OR;
 * erst die Zeichenketten weg, und das Apostroph in `-- it's` oeffnet eine, die
 * nie endet. Der Scanner nimmt, was zuerst kommt.
 *
 * Danach fallen Klammern weg, die NUR das Praedikat umschliessen: `(pred)` und
 * `((pred))` filtern genau wie `pred`. Ein NOT davor bleibt stehen. Die
 * Klammern eines Funktionsaufrufs bleiben: aus `NOT likely(pred)` wuerde sonst
 * `NOT likely pred`, und das NOT stuende nicht mehr direkt vor dem Praedikat.
 * Vor der Klammer darf deshalb nur ein Schluesselwort oder kein Wort stehen.
 */
const PAREN_KEYWORDS = new Set(['where', 'and', 'or', 'not', 'on']);

function cleanSql(/** @type {string} */ sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") break;
        j += 1;
      }
      out += "''";
      i = j + 1;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  let previous;
  do {
    previous = out;
    out = out.replace(/\(\s*(__member_\w+__)\s*\)/g, (match, name, offset, whole) => {
      const word = /([A-Za-z_]\w*)\s*$/.exec(whole.slice(0, offset));
      return word && !PAREN_KEYWORDS.has(word[1].toLowerCase()) ? match : ` ${name} `;
    });
  } while (out !== previous);
  return out;
}

/** Woerter der SQL mit ihrer Klammertiefe. */
function sqlWords(/** @type {string} */ sql) {
  const clean = cleanSql(sql);
  let depth = 0;
  const words = [];
  const re = /[()]|[A-Za-z_][\w]*/g;
  let m;
  while ((m = re.exec(clean))) {
    if (m[0] === '(') depth += 1;
    else if (m[0] === ')') depth -= 1;
    else words.push({ word: m[0].toLowerCase(), depth });
  }
  return words;
}

const COMPOUND = new Set(['union', 'intersect', 'except']);

/**
 * Die Arme einer zusammengesetzten Abfrage. Jedes UNION (auch UNION ALL),
 * INTERSECT oder EXCEPT auf oberster Ebene beginnt einen neuen - und jeder Arm,
 * der FROM users liest, ist eine Liste fuer sich: ein gefiltertes WHERE vorn
 * filtert kein `UNION ALL SELECT id FROM users` dahinter.
 */
function compoundParts(/** @type {any[]} */ words) {
  /** @type {any[][]} */
  const parts = [[]];
  for (const w of words) {
    if (w.depth === 0 && COMPOUND.has(w.word)) {
      parts.push([]);
      continue;
    }
    parts[parts.length - 1].push(w);
  }
  return parts;
}

const topLevelFromUsers = (/** @type {any[]} */ words) => words.findIndex((/** @type {any} */ w, /** @type {number} */ idx) => w.depth === 0 && w.word === 'from'
  && words[idx + 1]?.word === 'users' && words[idx + 1].depth === 0);

/** Liest die SQL `FROM users` auf oberster Klammerebene, in irgendeinem Arm? */
export function drivesFromUsers(/** @type {string} */ sql) {
  return compoundParts(sqlWords(sql)).some((part) => topLevelFromUsers(part) !== -1);
}

const NOT_AN_ALIAS = new Set(['where', 'join', 'left', 'right', 'inner', 'outer', 'cross', 'full', 'natural',
  'on', 'using', 'order', 'group', 'limit', 'having', 'window', 'all']);
const END_OF_WHERE = new Set(['group', 'order', 'limit', 'having', 'window', 'returning']);

/** Filtert das Praedikat diesen einen Arm? */
function partFiltered(/** @type {any[]} */ words) {
  const from = topLevelFromUsers(words);
  let next = words[from + 2];
  if (next?.depth === 0 && next.word === 'as') next = words[from + 3];
  const alias = next && next.depth === 0 && !NOT_AN_ALIAS.has(next.word) && !next.word.startsWith('__')
    ? next.word
    : 'users';
  const where = words.findIndex((/** @type {any} */ w, /** @type {number} */ idx) => idx > from && w.depth === 0 && w.word === 'where');
  if (where === -1) return false;
  let end = words.findIndex((/** @type {any} */ w, /** @type {number} */ idx) => idx > where && w.depth === 0 && END_OF_WHERE.has(w.word));
  if (end === -1) end = words.length;
  const clause = words.slice(where + 1, end);
  if (clause.some((/** @type {any} */ w) => w.depth === 0 && w.word === 'or')) return false;
  const marker = '__member_' + alias + '__';
  return clause.some((/** @type {any} */ w, /** @type {number} */ idx) => w.depth === 0 && w.word === marker && clause[idx - 1]?.word !== 'not');
}

/**
 * Filtert das Praedikat die Liste wirklich? Fuer JEDEN Arm, der FROM users
 * liest: das Praedikat steht in dessen WHERE-Klausel der obersten Ebene, dort
 * auf oberster Ebene (Klammern nur um das Praedikat zaehlen nicht) und nicht
 * direkt hinter NOT, die Klausel hat auf oberster Ebene kein OR, und der Alias
 * ist der der fuehrenden users-Tabelle. Kein SQL-Parser: was darueber
 * hinausgeht, steht im Kopf unter GRENZEN.
 */
export function filteredByPredicate(/** @type {string} */ sql) {
  const reading = compoundParts(sqlWords(sql)).filter((part) => topLevelFromUsers(part) !== -1);
  return reading.length > 0 && reading.every(partFiltered);
}

function siteRanges(/** @type {any[]} */ tokens, /** @type {Map<number, any>} */ pairs) {
  /** @type {{ name: string, from: number, to: number }[]} */
  const ranges = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    // router.get('/path', ...)
    if (isIdent(tok) && /router$/i.test(tok.value) && isPunct(tokens[i + 1], '.')
      && isIdent(tokens[i + 2]) && /^(get|post|put|patch|delete)$/.test(tokens[i + 2].value)
      && isPunct(tokens[i + 3], '(') && tokens[i + 4]?.type === 'string' && pairs.has(i + 3)) {
      ranges.push({ name: `${tokens[i + 2].value.toUpperCase()} ${tokens[i + 4].value}`, from: i + 3, to: pairs.get(i + 3) });
      continue;
    }
    // function name(...) { ... }
    if (isIdent(tok, 'function') && isIdent(tokens[i + 1]) && isPunct(tokens[i + 2], '(') && pairs.has(i + 2)) {
      const bodyStart = pairs.get(i + 2) + 1;
      if (isPunct(tokens[bodyStart], '{') && pairs.has(bodyStart)) {
        ranges.push({ name: tokens[i + 1].value, from: i, to: pairs.get(bodyStart) });
      }
      continue;
    }
    // const name = (...) => { ... } / const name = async function (...) { ... }
    if ((isIdent(tok, 'const') || isIdent(tok, 'let')) && isIdent(tokens[i + 1]) && isPunct(tokens[i + 2], '=')) {
      let j = i + 3;
      if (isIdent(tokens[j], 'async')) j += 1;
      if (isIdent(tokens[j], 'function')) {
        j += 1;
        if (isIdent(tokens[j])) j += 1;
      }
      if (isPunct(tokens[j], '(') && pairs.has(j)) j = pairs.get(j) + 1;
      else if (isIdent(tokens[j])) j += 1;
      else continue;
      if (isPunct(tokens[j], '=') && isPunct(tokens[j + 1], '>')) j += 2;
      if (isPunct(tokens[j], '{') && pairs.has(j)) {
        ranges.push({ name: tokens[i + 1].value, from: i, to: pairs.get(j) });
      }
    }
  }
  return ranges;
}

/**
 * Wie wird ein Statement abgeholt? Folgt der Methodenkette hinter `prepare(...)`.
 * @returns {'list'|'row'|'kept'}
 */
function fetchKind(/** @type {any[]} */ tokens, /** @type {Map<number, any>} */ pairs, /** @type {number} */ from) {
  let j = from;
  while (isPunct(tokens[j], '.') && isIdent(tokens[j + 1]) && isPunct(tokens[j + 2], '(') && pairs.has(j + 2)) {
    const method = tokens[j + 1].value;
    if (method === 'all' || method === 'iterate') return 'list';
    if (method === 'get' || method === 'run') return 'row';
    j = pairs.get(j + 2) + 1;
  }
  return 'kept';
}

/**
 * Ein aufgehobenes Statement (`const stmt = db.prepare(...)`): wie wird die
 * Variable in der Datei benutzt? Irgendein `.all()`/`.iterate()` macht es zur
 * Liste; nur `.get()`/`.run()` zur Einzelzeile. Nicht auffindbar zaehlt als
 * Liste - im Zweifel lieber rot.
 */
function keptStatementKind(/** @type {any[]} */ tokens, /** @type {Map<number, any>} */ pairs, /** @type {number} */ dotIndex) {
  let k = dotIndex - 1;
  // Rueckwaerts ueber den Empfaenger: `db.get()`, `database`, `this.db` ...
  while (k >= 0) {
    if (isPunct(tokens[k], ')')) {
      const open = [...pairs.entries()].find(([, close]) => close === k)?.[0];
      if (open === undefined) break;
      k = open - 1;
    } else if (isIdent(tokens[k]) || isPunct(tokens[k], '.')) {
      k -= 1;
    } else break;
  }
  if (!isPunct(tokens[k], '=') || !isIdent(tokens[k - 1]) || !(isIdent(tokens[k - 2], 'const') || isIdent(tokens[k - 2], 'let'))) {
    return 'list';
  }
  const name = tokens[k - 1].value;
  const uses = new Set();
  for (let i = 0; i < tokens.length; i += 1) {
    if (isIdent(tokens[i], name) && !isPunct(tokens[i - 1], '.') && isPunct(tokens[i + 1], '.') && isIdent(tokens[i + 2])) {
      uses.add(fetchKind(tokens, pairs, i + 1));
    }
  }
  if (uses.has('list') || uses.has('kept') || uses.size === 0) return 'list';
  return 'row';
}

function lineOf(/** @type {string} */ src, /** @type {number} */ offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (src[i] === '\n') line += 1;
  return line;
}

/**
 * Alle Personenlisten aus `users` ohne das Praedikat in einer Quelle.
 * @returns {Array<{ file: string, site: string, line: number }>}
 */
export function unfilteredPeopleLists(/** @type {string} */ src, /** @type {string} */ file) {
  const { tokens } = tokenize(src);
  const pairs = bracketPairs(tokens);
  const { consts, duplicates } = constInitializers(tokens, pairs);
  const inImport = importRanges(tokens);
  // Eine Konstante, deren Name die Datei noch einmal bindet (Parameter, lokale
  // Variable, Destrukturierung), ist nicht sicher dieselbe - wie ein doppelt
  // deklarierter Name zaehlt sie nie als Praedikat.
  for (const name of consts.keys()) {
    if (bindingCount(tokens, name, inImport) > 1) duplicates.add(name);
  }
  const ctx = { predicateNames: importedPredicateNames(tokens, file, inImport), consts, duplicates };
  const ranges = siteRanges(tokens, pairs);
  const findings = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (!isPunct(tokens[i], '.') || !isIdent(tokens[i + 1], 'prepare') || !isPunct(tokens[i + 2], '(')) continue;
    const close = pairs.get(i + 2);
    if (close === undefined) continue;
    const arg = tokens.slice(i + 3, close);
    const sql = sqlText(arg, ctx);
    // Nur Lesen: ein `INSERT ... SELECT ... FROM users` schreibt, es zeigt niemanden.
    // Entschieden wird am bereinigten SQL: ein fuehrender Kommentar versteckt kein SELECT.
    if (!/^\s*(select|with)\b/i.test(cleanSql(sql)) || !drivesFromUsers(sql)) continue;

    let kind = fetchKind(tokens, pairs, close + 1);
    if (kind === 'kept') kind = keptStatementKind(tokens, pairs, i);
    if (kind === 'row') continue;
    if (filteredByPredicate(sql)) continue;

    const enclosing = ranges
      .filter((r) => r.from <= i && i <= r.to)
      .sort((a, b) => (a.to - a.from) - (b.to - b.from))[0];
    findings.push({ file, site: enclosing?.name ?? '<module>', line: lineOf(src, tokens[i].start) });
  }
  return findings;
}

/** Does the statement that starts on `line` carry `${activeAccountSql('<alias>')}`? */
function excludesFormer(/** @type {string} */ src, /** @type {number} */ line) {
  const statement = src.split('\n').slice(line - 1, line + 12).join('\n');
  return /\$\{activeAccountSql\('[A-Za-z_]+'\)\}/.test(statement);
}

/** @param {boolean} active - the rule for lists that leave former accounts out */
function peopleRule(active) {
  return {
    create(/** @type {any} */ context) {
      const file = relative(context.cwd, context.filename).split('\\').join('/');
      if (!file.startsWith('server/')) return {};
      return {
        Program() {
          const src = context.sourceCode.text;
          for (const f of unfilteredPeopleLists(src, file)) {
            if (excludesFormer(src, f.line) !== active) continue;
            const message = active
              ? `PEOPLE-LIST-ACTIVE: ${f.site} builds a list of people from users without ${PREDICATE_EXPORT}() from ${PREDICATE_MODULE} (its query names activeAccountSql()); use the predicate, or list the file in lint-baseline-reasons.json with why this list must see staff, guests and displays, and what it does with a deactivated account.`
              : `PEOPLE-LIST: ${f.site} builds a list of people from users without ${PREDICATE_EXPORT}() from ${PREDICATE_MODULE}, and its query does not name activeAccountSql(); use the predicate, or list the file in lint-baseline-reasons.json with why this list must see every row, deactivated accounts included.`;
            context.report({ loc: { start: { line: f.line, column: 0 }, end: { line: f.line, column: 1 } }, message });
          }
        },
      };
    },
  };
}

export const peopleList = peopleRule(false);
export const peopleListActive = peopleRule(true);
