/**
 * Modul: Test - was `hidden` traegt, ist weg (#1340), und der Andock-Slot des Routers bleibt stehen.
 * Zweck: `hidden` ist im Browser nur `display: none` auf der untersten Ebene; JEDE Autorenregel mit
 *        `display` schlaegt es. Das Element steht dann da und nimmt Eingaben an, obwohl der Code es
 *        ausgeblendet hat - nichts wirft, nichts loggt (zuletzt PR #1257). reset.css holt es mit
 *        EINER Regel zurueck (D13, R21).
 * Ausfuehren: npm run test:hidden-cascade
 *
 * DAS URTEIL IST GERECHNET. Zu jedem Selektor, der irgendwo `display` setzt, wird das Element gebaut
 * und mit `hidden` durch die Kaskade seines Blatts geschickt, alle At-Bedingungen zugleich erfuellt:
 * auch eine Regel, die nur gedruckt oder in einem Container gilt, darf es nicht zeigen. Weil die
 * globale Regel jedes Element meint, braucht es dafuer keine Liste der Elemente, die der Code ausblendet.
 *
 * DER ANDOCK-SLOT BLEIBT EINE BAUMREGEL. Wer `.page-toolbar__actions` ausblendet oder leert, nimmt den
 * angedockten Neu-Knopf der Seite mit; das kann in jedem Handler jeder Seite geschehen, auch in einem
 * Zustand, den kein Harness zeichnet. Dafuer liest die Suite `hidden` und `replaceChildren()` im Quelltext:
 *   - `hidden` im Markup (index.html und jedes Literal unter `public/`), auch bedingt;
 *   - `X.hidden = ...`, `X.replaceChildren(...)`: X wird zurueckverfolgt (Bindung an DIESER Stelle,
 *     for-of und forEach, `createElement`, Selektoren) und im Markup-Index nachgeschlagen.
 * Was nicht aufloesbar ist (ein Parameter einer Hilfsfunktion), nennt die Diagnose, und der Anteil der
 * aufgeloesten Stellen bleibt ueber einer Schwelle. Jeder Leser wird auch an ERFUNDENER Eingabe geprueft:
 * ein Sammler, der nichts liefert, sieht am echten Baum aus wie ein Baum ohne Befund (#1324).
 * Grenze: Markup, das per `+` aus Stuecken entsteht, ist fuer den Markup-Leser kein Tag.
 * An der gezeichneten Seite misst den Slot test-recipes-fab-dock.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { parseHtml, stylesheet } from './css-cascade.js';
import { builtFrom } from './css-motion.js';
import { matchesComplex } from './fake-dom.js';
import { SHELL_SHEETS, freshCss, live } from './drawn-app.js';
import { withStage } from './overview-harness/stage.js';
import { withoutCommentsKeepingLines } from './source-text.js';
import { appSources, appSourceAsJs } from './app-sources.js';

const STYLES = new URL('../public/styles/', import.meta.url);

/* ===========================================================================
 * Literale und Klammern
 * ======================================================================== */

const IDENT = /[\w$]/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TEMPLATE_HOLE = /\$\{[^}]*\}/g;

/** Index hinter dem String-/Template-Literal ab `i`, samt `${...}` und Verschachtelung. */
function endOfLiteral(src, i) {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (c === quote) return j + 1;
    if (quote !== '`' && c === '\n') return j;
    if (quote === '`' && c === '$' && src[j + 1] === '{') { j = endOfSubstitution(src, j + 2); continue; }
    j += 1;
  }
  return src.length;
}

/** Index hinter der `}`, die eine bei `i` beginnende `${`-Ersetzung schliesst. */
function endOfSubstitution(src, i) {
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') { j = endOfLiteral(src, j); continue; }
    if (c === '{') depth += 1;
    else if (c === '}') { if (depth === 0) return j + 1; depth -= 1; }
    j += 1;
  }
  return src.length;
}

/** Index der passenden schliessenden Klammer zu `src[open]`. */
function closingBracket(src, open) {
  const close = { '(': ')', '[': ']', '{': '}' }[src[open]];
  let depth = 0;
  let j = open;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') { j = endOfLiteral(src, j); continue; }
    if (c === src[open]) depth += 1;
    else if (c === close && --depth === 0) return j;
    j += 1;
  }
  return src.length;
}

/** Index der passenden oeffnenden Klammer zu `src[close]`, rueckwaerts gelesen. */
function openingBracket(src, close) {
  const open = { ')': '(', ']': '[' }[src[close]];
  let depth = 0;
  for (let j = close; j >= 0; j -= 1) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') {
      j = src.lastIndexOf(c, j - 1);
      if (j < 0) return -1;
      continue;
    }
    if (c === src[close]) depth += 1;
    else if (c === open && --depth === 0) return j;
  }
  return -1;
}

/** Auf oberster Ebene an Kommas trennen (Klammern und Literale bleiben ganz). */
function topLevelSplit(text) {
  const parts = [];
  let depth = 0;
  let from = 0;
  let j = 0;
  while (j < text.length) {
    const c = text[j];
    if (c === '"' || c === "'" || c === '`') { j = endOfLiteral(text, j); continue; }
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (c === ',' && depth === 0) { parts.push(text.slice(from, j).trim()); from = j + 1; }
    j += 1;
  }
  parts.push(text.slice(from).trim());
  return parts.filter(Boolean);
}

/** Index des Anweisungsendes ab `from`: `;`, Zeilenende oder Komma auf oberster Ebene. */
function statementEnd(src, from) {
  let depth = 0;
  let j = from;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') { j = endOfLiteral(src, j); continue; }
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) { if (depth === 0) return j; depth -= 1; }
    else if (depth === 0 && (c === ';' || c === '\n' || c === ',')) return j;
    j += 1;
  }
  return src.length;
}

/** Zeilennummer (ab 1) zu einem Index - ueber die Zeilenanfaenge, nicht ueber `split` je Aufruf. */
function lineCounter(src) {
  const starts = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) starts.push(i + 1);
  return (at) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= at) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Der Inhalt aller String-Literale eines Ausdrucks; Template-Ersetzungen werden Leerraum. */
function stringContents(expr) {
  const out = [];
  let j = 0;
  while (j < expr.length) {
    const c = expr[j];
    if (c === '"' || c === "'" || c === '`') {
      const end = endOfLiteral(expr, j);
      const body = expr.slice(j + 1, end - 1);
      out.push(c === '`' ? body.replace(TEMPLATE_HOLE, ' ') : body);
      j = end;
      continue;
    }
    j += 1;
  }
  return out;
}

/* ===========================================================================
 * Leser 1a: `X.hidden = ...` im JS
 * ======================================================================== */

/** Nach diesen Woertern ist eine Klammer eine Bedingung, kein Aufruf. */
const KEYWORDS = new Set([
  'if', 'while', 'for', 'switch', 'catch', 'return', 'typeof', 'await', 'case', 'do',
  'else', 'in', 'of', 'new', 'delete', 'void', 'yield', 'throw', 'instanceof',
]);

/**
 * Die Member-/Aufrufkette, die vor dem `.` bei `at` steht - `root.querySelector('.x')`
 * in `root.querySelector('.x').hidden`. Eine Klammer, die kein Aufruf ist, gehoert
 * nur dann dazu, wenn die Kette noch leer ist (`(a || b).hidden`); sonst ist sie
 * die Bedingung davor (`if (x) x.hidden = ...`) und beendet die Kette.
 */
function chainBefore(src, at) {
  let i = at - 1;
  let start = at;
  for (;;) {
    while (i >= 0 && /\s/.test(src[i])) i -= 1;
    if (i < 0) break;
    const c = src[i];
    if (c === ')' || c === ']') {
      const open = openingBracket(src, i);
      if (open < 0) break;
      let k = open - 1;
      while (k >= 0 && /\s/.test(src[k])) k -= 1;
      let word = '';
      for (let w = k; w >= 0 && IDENT.test(src[w]); w -= 1) word = src[w] + word;
      const isCall = k >= 0 && ((word && !KEYWORDS.has(word)) || src[k] === ')' || src[k] === ']');
      if (!isCall) {
        if (start === at) start = open;
        break;
      }
      start = open;
      i = open - 1;
    } else if (IDENT.test(c)) {
      while (i >= 0 && IDENT.test(src[i])) i -= 1;
      start = i + 1;
    } else if (c === '.') {
      i -= src[i - 1] === '?' ? 2 : 1;
      start = i + 1;
    } else {
      break;
    }
  }
  return src.slice(start, at).trim();
}

/**
 * Jede Schreibstelle `X.hidden = ...` (nicht `==`/`===`), mit Kette X - und
 * jedes `X.setAttribute('hidden', ...)` / `X.toggleAttribute('hidden', ...)`.
 *
 * DER ATTRIBUT-WEG WAR EIN BLINDER FLECK (Critique R21, a4). Die Dokument-
 * Vorschau blendet ihren Glyph mit `slot.querySelector('[data-thumb-icon]')
 * ?.setAttribute('hidden', '')` aus, `.document-thumb__glyph { display:
 * inline-flex }` hielt ihn sichtbar - als 3x32-px-Splitter neben jeder
 * Vorschau, und dieser Leser sah die Stelle nicht. Die Kette beginnt bei
 * einem `?.` am Fragezeichen, sonst fiele sie leer aus.
 */
function hiddenWrites(src) {
  const assigns = [...src.matchAll(/\.hidden\s*=(?!=)/g)].map((m) => ({ index: m.index, expr: chainBefore(src, m.index), via: 'assign' }));
  const attrs = [...src.matchAll(/\??\.(?:setAttribute|toggleAttribute)\s*\(\s*(['"`])hidden\1/g)]
    .map((m) => ({ index: m.index, expr: chainBefore(src, m.index), via: 'attribute' }));
  return [...assigns, ...attrs].sort((a, b) => a.index - b.index);
}

/** Umschliesst der Block, in dem `from` steht, noch die Stelle `to`? */
function blockEncloses(src, from, to) {
  let depth = 0;
  let j = from;
  while (j < to) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') { j = endOfLiteral(src, j); continue; }
    if (c === '{') depth += 1;
    else if (c === '}' && --depth < 0) return false;
    j += 1;
  }
  return true;
}

/** Rumpf ab `from`: `{...}` oder ein Ausdruck bis zum Anweisungsende. */
function bodyRange(src, from) {
  let j = from;
  while (j < src.length && /\s/.test(src[j])) j += 1;
  return src[j] === '{' ? [j, closingBracket(src, j)] : [j, statementEnd(src, j)];
}

/**
 * Alle Bindungen eines Namens. `value`: Deklaration oder Zuweisung, gilt bis zum
 * Ende ihres Blocks. `item`: ein Element einer Liste (for-of, forEach-Parameter),
 * gilt nur im Rumpf der Schleife.
 */
function bindingsOf(src, name) {
  const n = escapeRe(name);
  const out = [];
  const valueRe = new RegExp(`(?:^|[;{}(\\s])(?:(?:const|let|var)\\s+)?(?<![\\w$.])${n}\\s*=(?![=>])\\s*`, 'g');
  for (const m of src.matchAll(valueRe)) {
    const from = m.index + m[0].length;
    out.push({ kind: 'value', index: m.index, init: src.slice(from, statementEnd(src, from)).trim() });
  }
  for (const m of src.matchAll(new RegExp(`for\\s*\\(\\s*(?:const|let|var)\\s+${n}\\s+of\\s+`, 'g'))) {
    const open = src.indexOf('(', m.index);
    const close = closingBracket(src, open);
    out.push({ kind: 'item', index: m.index, list: src.slice(m.index + m[0].length, close).trim(), body: bodyRange(src, close + 1) });
  }
  const forEachRe = new RegExp(`\\.forEach\\(\\s*(?:\\(\\s*${n}\\s*(?:,[^)]*)?\\)|${n})\\s*=>`, 'g');
  for (const m of src.matchAll(forEachRe)) {
    out.push({ kind: 'item', index: m.index, list: chainBefore(src, m.index), body: bodyRange(src, m.index + m[0].length) });
  }
  return out;
}

/**
 * Die Bindung von `name`, die an der Stelle `at` gilt: die naechste davor, deren
 * Geltungsbereich `at` noch umschliesst. Ein Name kann in einer Datei zwanzigmal
 * gebunden sein (`host`, `form`, `hint`) - die Vereinigung aller Bindungen meldete
 * ein Element, das an dieser Stelle nie gemeint war.
 */
function bindingAt(src, name, at) {
  return bindingsOf(src, name)
    .filter((b) => b.index < at && (b.kind === 'value'
      ? blockEncloses(src, b.index, at)
      : b.body[0] <= at && at <= b.body[1]))
    .sort((a, b) => b.index - a.index)[0] ?? null;
}

/** Der letzte Aufruf einer Kette: `a.b.querySelector('.x')[0]` -> querySelector + Argumente. */
function lastCall(expr) {
  const e = expr.trim().replace(/\s*\[\s*\d+\s*\]$/, '');
  if (!e.endsWith(')')) return null;
  const open = openingBracket(e, e.length - 1);
  if (open <= 0) return null;
  const before = e.slice(0, open).trimEnd();
  const callee = /[\w$]+$/.exec(before)?.[0];
  if (!callee) return null;
  return {
    callee,
    receiver: before.slice(0, -callee.length).replace(/\.\s*$/, '').trim(),
    args: topLevelSplit(e.slice(open + 1, -1)),
  };
}

const SELECTOR_CALLS = new Set(['getElementById', 'querySelector', 'querySelectorAll', 'closest', '$', '$$']);

function unquoteLiteral(/** @type {string} */ text, { allowTemplate = true } = {}) {
  const quote = text[0];
  if (text.length < 2 || (quote !== '"' && quote !== "'" && (!allowTemplate || quote !== '`'))) return null;
  if (text.at(-1) !== quote || endOfLiteral(text, 0) !== text.length) return null;
  return text.slice(1, -1);
}

/**
 * Die moeglichen Stringwerte eines Ausdrucks, oder null. Liest Literale,
 * Bindungen auf Literale und ein Element einer Literal-Liste
 * (`['#a', '#b'].forEach((sel) => ...)`). Ein Template mit Ersetzung liefert
 * seine Form mit `${}` als Platzhalter - so trifft `#${prefix}-rrule-details`
 * das Markup `id="${prefix}-rrule-details"`.
 */
function stringValues(expr, src, at, seen = new Set()) {
  const e = expr.trim();
  const literal = unquoteLiteral(e);
  if (literal !== null) return [literal.replace(TEMPLATE_HOLE, '${}')];
  if (!/^[\w$]+$/.test(e) || seen.has(e)) return null;
  seen.add(e);
  const binding = bindingAt(src, e, at);
  if (!binding) return null;
  if (binding.kind === 'value') return stringValues(binding.init, src, binding.index, seen);
  const list = /^\[([\s\S]*)\]$/.exec(binding.list);
  if (!list) return null;
  const values = topLevelSplit(list[1]).map((item) => unquoteLiteral(item, { allowTemplate: false }));
  return values.every((v) => v !== null) ? values : null;
}

/**
 * Worauf zeigt ein Ausdruck? Liefert `{ selector }` oder `{ node }` (fuer ein per
 * createElement gebautes Element), oder null, wenn es statisch nicht zu sagen ist.
 */
function targetsOf(expr, src, at, seen = new Set()) {
  let e = expr.trim().replace(/\?\./g, '.').replace(/\s*\[\s*\d+\s*\]$/, '');
  while (e.startsWith('(') && closingBracket(e, 0) === e.length - 1) e = e.slice(1, -1).trim();
  if (!e || seen.has(e)) return null;
  seen.add(e);
  const spread = /^\[\s*\.\.\.([\s\S]+)\]$/.exec(e);
  if (spread) return targetsOf(spread[1], src, at, seen);
  const call = lastCall(e);
  if (call) {
    if (call.callee === 'from' && /(?:^|\.)Array$/.test(call.receiver)) return targetsOf(call.args[0] ?? '', src, at, seen);
    if (!SELECTOR_CALLS.has(call.callee)) return null;
    const values = stringValues(call.args[0] ?? '', src, at);
    if (!values) return null;
    return values.map((v) => ({ selector: call.callee === 'getElementById' ? `#${v}` : v }));
  }
  if (!/^[\w$]+$/.test(e)) return null;
  const binding = bindingAt(src, e, at);
  if (!binding) return null;
  if (binding.kind === 'item') return targetsOf(binding.list, src, binding.index, seen);
  if (lastCall(binding.init)?.callee === 'createElement') return [{ node: createdNode(src, e, binding) }];
  return targetsOf(binding.init, src, binding.index, seen);
}

/**
 * Ein per `document.createElement` gebautes Element: Tag aus dem Aufruf, Klassen
 * und ID aus den Schreibstellen, an denen DIESE Bindung gilt.
 */
function createdNode(src, name, binding) {
  const tag = stringValues(lastCall(binding.init)?.args[0] ?? '', src, binding.index)?.[0]?.toLowerCase() ?? null;
  const node = { tag, id: null, classes: [], attrs: null, ancestors: null, hidden: false, origin: 'createElement', at: binding.index };
  const writes = new RegExp(`(?<![\\w$.])${escapeRe(name)}\\s*\\.\\s*(className|id|classList\\s*\\.\\s*(?:add|toggle))\\s*(=(?!=)|\\()`, 'g');
  for (const m of src.matchAll(writes)) {
    if (m.index < binding.index || bindingAt(src, name, m.index)?.index !== binding.index) continue;
    const from = m.index + m[0].length;
    const rhs = m[2] === '(' ? src.slice(from, closingBracket(src, from - 1)) : src.slice(from, statementEnd(src, from));
    if (m[1] === 'id') {
      const id = stringValues(rhs, src, m.index)?.[0];
      if (id && /^(?:[\w-]|\$\{\})+$/.test(id)) node.id = id;
    } else {
      const args = m[1].endsWith('toggle') ? topLevelSplit(rhs).slice(0, 1) : [rhs];
      for (const token of args.flatMap(stringContents).flatMap((s) => s.split(/\s+/))) {
        if (/^[\w-]+$/.test(token) && !node.classes.includes(token)) node.classes.push(token);
      }
    }
  }
  return node;
}

/* ===========================================================================
 * Leser 1b: Markup
 * ======================================================================== */

const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/** Oeffnende und schliessende Tags einer Markup-Quelle, in Reihenfolge. */
function scanTags(src) {
  const tags = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) break;
    const head = src.slice(lt, lt + 64);
    const closing = /^<\/([a-zA-Z][\w-]*)\s*>/.exec(head);
    if (closing) {
      tags.push({ closing: closing[1].toLowerCase(), index: lt });
      i = lt + closing[0].length;
      continue;
    }
    const open = /^<([a-zA-Z][\w-]*)/.exec(head);
    if (!open) { i = lt + 1; continue; }
    let j = lt + open[0].length;
    while (j < src.length && src[j] !== '>' && src[j] !== '<') {
      if (src[j] === '$' && src[j + 1] === '{') { j = endOfSubstitution(src, j + 2); continue; }
      if (src[j] === '"' || src[j] === "'") {
        const q = src.indexOf(src[j], j + 1);
        j = q < 0 ? src.length : q + 1;
        continue;
      }
      j += 1;
    }
    if (src[j] !== '>') { i = lt + 1; continue; }
    tags.push({ tag: open[1].toLowerCase(), attrs: src.slice(lt + open[0].length, j), index: lt, selfClosing: src[j - 1] === '/' });
    i = j + 1;
  }
  return tags;
}

/** Wert eines Attributs, Template-Ersetzungen eingeschlossen; null, wenn es fehlt. */
function attrValue(attrs, name) {
  const re = new RegExp(`(?:^|[\\s"'\`])${name}\\s*=\\s*(["'])((?:\\$\\{[^}]*\\}|(?!\\1)[\\s\\S])*?)\\1`, 'i');
  return re.exec(attrs)?.[2] ?? null;
}

/** Klassen aus einem class-Wert: die statischen Teile und jeder String in einer Ersetzung. */
function classTokens(value) {
  if (!value) return [];
  const tokens = value.replace(TEMPLATE_HOLE, ' ').split(/\s+/);
  for (const hole of value.match(TEMPLATE_HOLE) ?? []) tokens.push(...stringContents(hole).flatMap((s) => s.split(/\s+/)));
  return [...new Set(tokens.filter((t) => /^[\w-]+$/.test(t)))];
}

/**
 * Traegt der Attributtext ein `hidden`? Auch bedingt: `${x ? '' : 'hidden'}` und
 * `${x ? '' : ' hidden'}`, und ueber eine Variable (`${hidden}` mit
 * `const hidden = aktiv ? '' : 'hidden'`) - `resolveHole` liefert deren Strings.
 * Nicht: `aria-hidden`, `data-hidden`, eine Klasse namens `hidden` oder das Wort
 * in einem Attributwert.
 */
function hasHiddenAttr(attrs, resolveHole = () => []) {
  const flat = attrs.replace(TEMPLATE_HOLE, (hole) => {
    const ident = /^\$\{\s*([\w$]+)\s*\}$/.exec(hole)?.[1];
    return ` ${[...stringContents(hole), ...(ident ? resolveHole(ident) : [])].join(' ')} `;
  });
  const bare = flat.replace(/=\s*(["'])[\s\S]*?\1/g, '=');
  return /(?:^|[^\w-])hidden(?![\w-])/.test(bare);
}

/** Bereiche, in denen Markup stehen kann: jedes aeussere Literal einer JS-Datei mit einem `<`. */
function literalRanges(src) {
  const ranges = [];
  let j = 0;
  while (j < src.length) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') {
      const end = endOfLiteral(src, j);
      if (src.slice(j, end).includes('<')) ranges.push([j, end]);
      j = end;
      continue;
    }
    j += 1;
  }
  return ranges;
}

/**
 * Jedes Element im Markup einer Quelle, mit seinen Vorfahren. Die Vorfahren
 * zaehlen nur innerhalb DESSELBEN aeusseren Literals: ein Template, das ein
 * `<div>` oeffnet, das ein anderes schliesst, darf nicht jedes spaetere
 * Element der Datei zu seinem Kind machen - das waere ein erfundener Vorfahr,
 * und ein erfundener Vorfahr ist eine erfundene Rettung.
 */
function markupNodes(src, file, { html = false } = {}) {
  const nodes = [];
  const lineOf = lineCounter(src);
  const ranges = html ? [[0, src.length]] : literalRanges(src);
  for (const [from, to] of ranges) {
    const stack = [];
    for (const t of scanTags(src.slice(from, to))) {
      if (t.closing) {
        const k = stack.findLastIndex((s) => s.tag === t.closing);
        if (k >= 0) stack.length = k;
        continue;
      }
      const rawId = attrValue(t.attrs, 'id');
      const id = rawId && /^(?:[\w-]|\$\{[^}]*\})+$/.test(rawId) ? rawId.replace(TEMPLATE_HOLE, '${}') : null;
      const node = {
        file,
        line: lineOf(from + t.index),
        tag: t.tag,
        id,
        classes: classTokens(attrValue(t.attrs, 'class')),
        attrs: t.attrs,
        hidden: hasHiddenAttr(t.attrs, (ident) => {
          const binding = bindingAt(src, ident, from + t.index);
          return binding?.kind === 'value' ? stringContents(binding.init) : [];
        }),
        ancestors: stack.map(({ tag, id: aid, classes, attrs }) => ({ tag, id: aid, classes, attrs })),
        origin: 'markup',
      };
      nodes.push(node);
      if (!VOID_ELEMENTS.has(t.tag) && !t.selfClosing) stack.push(node);
    }
  }
  return nodes;
}

/* ===========================================================================
 * Leser 2 und 3: Stylesheets
 * ======================================================================== */

/** Selektor in seine Compounds zerlegen, an Kombinatoren ausserhalb von Klammern. */
function compoundsOf(selector) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const c = selector[i];
    if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') depth -= 1;
    else if (depth === 0 && /[\s>+~]/.test(c)) {
      if (i > from) parts.push(selector.slice(from, i));
      while (i + 1 < selector.length && /[\s>+~]/.test(selector[i + 1])) i += 1;
      from = i + 1;
    }
  }
  if (from < selector.length) parts.push(selector.slice(from));
  return parts;
}

/** Ein Compound in Tag, IDs, Klassen, Attribute und Pseudoklassen. */
function parseCompound(raw) {
  const c = { raw, tag: null, ids: [], classes: [], attrs: [], pseudos: [], pseudoElement: false };
  let i = 0;
  const name = () => {
    const m = /^(?:[\w-]|\$\{\})+/.exec(raw.slice(i))?.[0] ?? '';
    i += m.length;
    return m;
  };
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '.') { i += 1; c.classes.push(name()); }
    else if (ch === '#') { i += 1; c.ids.push(name()); }
    else if (ch === '[') {
      const end = raw.indexOf(']', i);
      c.attrs.push(raw.slice(i + 1, end).trim());
      i = end + 1;
    } else if (ch === ':') {
      if (raw[i + 1] === ':') { c.pseudoElement = true; i += 1; }
      i += 1;
      const pseudo = { name: name(), args: null };
      if (raw[i] === '(') {
        const end = closingBracket(raw, i);
        pseudo.args = raw.slice(i + 1, end);
        i = end + 1;
      }
      c.pseudos.push(pseudo);
    } else if (ch === '*') {
      i += 1;
      c.tag ??= '*';
    } else if (/[\w-]/.test(ch)) {
      // Erst lesen, dann zuweisen: `c.tag ??= name()` liesse den Namen ungelesen,
      // sobald ein Tag steht, und die Schleife kaeme nie vom Fleck.
      const tag = name().toLowerCase();
      c.tag ??= tag;
    } else {
      i += 1;
    }
  }
  return c;
}

/** Trifft ein Compound ein Element? Unbekanntes am Element zaehlt als Treffer. */
function compoundMatches(c, el, { strictTag = false } = {}) {
  if (c.classes.some((x) => !el.classes.includes(x))) return false;
  if (c.ids.some((x) => x !== el.id)) return false;
  if (c.tag && c.tag !== '*' && (el.tag ? el.tag !== c.tag : strictTag)) return false;
  if (el.attrs != null) {
    for (const attr of c.attrs) {
      const attrName = /^[\w-]+/.exec(attr)?.[0];
      if (attrName && attrName !== 'hidden' && !new RegExp(`(?:^|[\\s"'\`])${attrName}(?![\\w-])`).test(el.attrs)) return false;
    }
  }
  for (const p of c.pseudos) {
    if (p.name !== 'not' || !p.args) continue;
    const inner = p.args.trim();
    if (/^\.[\w-]+$/.test(inner) && el.classes.includes(inner.slice(1))) return false;
    if (/^#[\w-]+$/.test(inner) && el.id === inner.slice(1)) return false;
  }
  return true;
}

const describe = (el) => `${el.tag ?? '?'}${el.id ? `#${el.id}` : ''}${el.classes.map((c) => `.${c}`).join('')}`;
const elementKey = (el) => `${el.file}:${el.line ?? ''}|${describe(el)}`;

/* ===========================================================================
 * Der Baum
 * ======================================================================== */

/** HTML-Kommentare durch Leerraum ersetzen - die Zeilennummern bleiben stehen. */
const blankHtmlComments = (src) => src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));

function publicSources() {
  return appSources({ html: true }).map((file) => {
    // The tracing patterns read JavaScript: `const el: HTMLElement | null = ...` and `(el as X).hidden` hide the
    // variable from them. appSourceAsJs() puts spaces in place of the types, so lines and offsets stay.
    const raw = appSourceAsJs(file);
    const html = file.endsWith('.html');
    return { file, html, src: html ? blankHtmlComments(raw) : withoutCommentsKeepingLines(raw) };
  });
}

/**
 * Sammelt aus dem Baum: jedes ausgeblendete Element (mit der Stelle, die es
 * ausblendet), jede nicht aufloesbare Schreibstelle und alle Regeln.
 */
function collectTree() {
  const sources = publicSources();
  const index = [];
  for (const { file, html, src } of sources) {
    index.push(...markupNodes(src, file, { html }));
    if (html) continue;
    const lineOf = lineCounter(src);
    for (const m of src.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*document\s*\.\s*createElement\s*\(/g)) {
      const binding = bindingAt(src, m[1], m.index + m[0].length);
      if (!binding) continue;
      const node = { ...createdNode(src, m[1], binding), file, line: lineOf(m.index) };
      if (node.id || node.classes.length) index.push(node);
    }
  }

  const byId = new Map();
  for (const node of index) if (node.id) byId.set(node.id, [...(byId.get(node.id) ?? []), node]);

  /**
   * Die Elemente im Index, die ein Selektor meint - oder null, wenn er keines
   * benennt. Traegt die Datei der Schreibstelle selbst passendes Markup, gilt
   * nur dieses: `[data-picker-list]` steht in inventory.js UND in
   * document-attach.ts, und `listEl.hidden` in inventory.js meint das eigene.
   * Erst ohne Treffer in der Datei zaehlt der ganze Baum (geteilte Komponenten).
   */
  const nodesFor = (selector, file) => {
    const subject = parseCompound(compoundsOf(selector.trim()).at(-1) ?? '');
    const matches = (n) => compoundMatches(subject, n, { strictTag: true });
    let found;
    if (subject.ids.length) found = (byId.get(subject.ids[0]) ?? []).filter(matches);
    else if (subject.classes.length) found = index.filter(matches);
    // Nur nach Attribut gesucht: nur Markup kennt seine Attribute. Ein per
    // createElement gebautes Element (attrs null) passte sonst auf JEDEN
    // Attributselektor.
    else if (subject.attrs.length) found = index.filter((n) => n.attrs != null && matches(n));
    else return null;
    const local = found.filter((n) => n.file === file);
    return local.length ? local : found;
  };

  /** Die Elemente, die eine Kette an der Stelle `at` meint - leer, wenn nicht aufloesbar. */
  const resolveChain = (file, src, lineOf, expr, at) => {
    const resolved = [];
    for (const target of targetsOf(expr, src, at) ?? []) {
      if (target.node) {
        // Das Element steht dort, wo es gebaut wird, nicht dort, wo es
        // ausgeblendet wird - sonst zaehlte jede Schreibstelle als eigenes.
        resolved.push({ ...target.node, file, line: lineOf(target.node.at) });
        continue;
      }
      const found = nodesFor(target.selector, file);
      if (found?.length) {
        resolved.push(...found);
      } else if (found) {
        // Der Selektor benennt ein Element, das kein Markup im Baum traegt
        // (etwa per Hilfsfunktion gebaut): es geht mit dem ins Urteil, was
        // der Selektor selbst sagt.
        const s = parseCompound(compoundsOf(target.selector.trim()).at(-1));
        resolved.push({ tag: s.tag, id: s.ids[0] ?? null, classes: s.classes, attrs: null, ancestors: null, file, line: lineOf(at), origin: 'selector' });
      }
    }
    return resolved;
  };

  const elements = [];
  const unresolved = [];
  const cleared = [];
  let writes = 0;
  for (const node of index) {
    if (node.hidden) elements.push({ el: node, site: `${node.file}:${node.line} (hidden im Markup)` });
  }
  for (const { file, html, src } of sources) {
    if (html) continue;
    const lineOf = lineCounter(src);
    for (const w of hiddenWrites(src)) {
      writes += 1;
      const site = `${file}:${lineOf(w.index)} (\`${w.expr.replace(/\s+/g, ' ')}${w.via === 'attribute' ? ".setAttribute('hidden')" : '.hidden = ...'}\`)`;
      const resolved = resolveChain(file, src, lineOf, w.expr, w.index);
      if (!resolved.length) { unresolved.push(site); continue; }
      for (const el of resolved) elements.push({ el, site });
    }
    // Wer die Kinder eines Knotens ersetzt, nimmt auch mit, was ein anderer
    // hineingehaengt hat - fuer den Andock-Slot des Routers der FAB.
    for (const m of src.matchAll(/\.replaceChildren\s*\(/g)) {
      const expr = chainBefore(src, m.index);
      const site = `${file}:${lineOf(m.index)} (\`${expr.replace(/\s+/g, ' ')}.replaceChildren(...)\`)`;
      for (const el of resolveChain(file, src, lineOf, expr, m.index)) cleared.push({ el, site });
    }
  }

  return { elements, unresolved, writes, index, cleared };
}

/* ===========================================================================
 * Der Andock-Slot des Routers
 * ======================================================================== */

/**
 * DER SLOT, IN DEN DER ROUTER DEN FAB DOCKT, GEHOERT NICHT DEM MODUL ALLEIN.
 *
 * Auf dem Desktop haengt dockFabIntoToolbar() (shell/router/fab-dock.ts) den Page-FAB in den
 * ersten `.page-toolbar__actions` unter #main-content. Blendet ein Modul diesen
 * Knoten aus, blendet es seine Primaeraktion mit aus; ersetzt es seine Kinder,
 * wirft es den FAB aus dem DOM, und kein spaeterer Router-Schritt holt ihn
 * zurueck. Beides hat die Rezepte-Seite getan, weil ihr Quellenfilter der Slot
 * WAR (Review zu #1347): ohne gespiegelte Rezepte stand der "Neues
 * Rezept"-Knopf in einem `hidden`-Container - sichtbar nur, weil
 * `.page-toolbar__actions { display: flex }` das UA-`[hidden]` schlug, und die
 * erste Rettungsregel dieser Suite fuer die Klasse hat ihn versteckt. Mit
 * gespiegelten Rezepten nahm `replaceChildren()` ihn mit, schon auf main.
 *
 * Dass der Router WIRKLICH diesen Knoten waehlt, misst der Fall mit dem echten `adoptPageFab()` unten.
 */
const DOCK_SLOT = 'page-toolbar__actions';

/* ===========================================================================
 * Leser an erfundener Eingabe
 * ======================================================================== */

test('Markup-Leser: hidden bedingt und unbedingt, nie aria-hidden, Klassen samt Vorfahren', () => {
  const src = [
    'const a = `',
    '<section class="zz-shell">',
    '  <div class="zz-row zz-row--wide" id="zz-group" hidden></div>',
    "  <p class=\"zz-note\" ${open ? '' : 'hidden'}>x</p>",
    '  <i class="zz-icon" aria-hidden="true"></i>',
    '  <span class="hidden zz-label" data-hidden="1" title="hidden"></span>',
    "  <b class=\"zz-b ${on ? 'zz-on' : ''}\"${lastDay ? '' : ' hidden'}></b>",
    '</section>`;',
  ].join('\n');
  const nodes = markupNodes(src, 'x.js');
  const pick = (cls) => nodes.find((n) => n.classes.includes(cls));
  assert.equal(pick('zz-row').hidden, true);
  assert.equal(pick('zz-row').id, 'zz-group');
  assert.deepEqual(pick('zz-row').classes, ['zz-row', 'zz-row--wide']);
  assert.deepEqual(pick('zz-row').ancestors.map((a) => a.classes), [['zz-shell']]);
  assert.equal(pick('zz-row').line, 3);
  assert.equal(pick('zz-note').hidden, true, 'bedingtes hidden in einer Ersetzung');
  assert.equal(pick('zz-icon').hidden, false, 'aria-hidden ist kein hidden');
  assert.equal(pick('zz-label').hidden, false, 'Klasse, data- und Attributwert namens hidden zaehlen nicht');
  assert.equal(pick('zz-b').hidden, true, 'hidden mit fuehrendem Leerzeichen in der Ersetzung');
  assert.deepEqual(pick('zz-b').classes, ['zz-b', 'zz-on'], 'bedingte Klasse aus der Ersetzung');
});

test('Markup-Leser: hidden ueber eine Variable, die an DIESER Stelle gilt', () => {
  const src = [
    'function a(on) {',
    "  const hidden = on ? '' : 'hidden';",
    '  return `<section class="zz-panel" ${hidden}></section>`;',
    '}',
    'function b() {',
    "  const hidden = 'data-x';",
    '  return `<section class="zz-other" ${hidden}></section>`;',
    '}',
  ].join('\n');
  const nodes = markupNodes(src, 'x.js');
  assert.equal(nodes.find((n) => n.classes.includes('zz-panel')).hidden, true);
  assert.equal(nodes.find((n) => n.classes.includes('zz-other')).hidden, false);
});

test('Markup-Leser: ein Vorfahr aus einem ANDEREN Literal ist keiner', () => {
  const src = 'const open = `<div class="zz-outer">`;\nconst inner = `<span class="zz-inner" hidden></span>`;\n';
  const inner = markupNodes(src, 'x.js').find((n) => n.classes.includes('zz-inner'));
  assert.deepEqual(inner.ancestors, []);
});

test('JS-Leser: Kette, Bindung an der Stelle, Liste, createElement', () => {
  const src = [
    'function a(root) {',
    "  const zzHost = root.querySelector('#zz-a');",
    '  zzHost.hidden = true;',
    '}',
    'function b(root) {',
    "  const zzHost = root.querySelector('.zz-b');",
    '  if (zzHost) zzHost.hidden = false;',
    "  root.querySelector('.zz-c').querySelector('.zz-d').hidden = true;",
    "  document.getElementById('zz-e').hidden = true;",
    "  ['#zz-f', '#zz-g'].forEach((sel) => { const el = root.querySelector(sel); el.hidden = true; });",
    "  for (const row of root.querySelectorAll('.zz-h')) row.hidden = true;",
    "  const box = document.createElement('div');",
    "  box.className = 'zz-box zz-box--wide';",
    "  box.id = 'zz-box';",
    '  box.hidden = true;',
    '}',
    'function c(el) { el.hidden = true; }',
    'function d(root) {',
    "  let zzEl = root.querySelector('.zz-early');",
    '  zzEl.hidden = true;',
    "  zzEl = root.querySelector('.zz-late');",
    '  zzEl.hidden = true;',
    '}',
  ].join('\n');
  const resolved = hiddenWrites(src).map((w) => targetsOf(w.expr, src, w.index));
  assert.deepEqual(resolved.slice(0, 6).map((t) => t && t.map((x) => x.selector)), [
    ['#zz-a'], ['.zz-b'], ['.zz-d'], ['#zz-e'], ['#zz-f', '#zz-g'], ['.zz-h'],
  ], 'jede Schreibstelle meint den Selektor ihrer EIGENEN Bindung');
  assert.deepEqual(resolved[6].map((t) => ({ tag: t.node.tag, id: t.node.id, classes: t.node.classes })),
    [{ tag: 'div', id: 'zz-box', classes: ['zz-box', 'zz-box--wide'] }]);
  assert.equal(resolved[7], null, 'ein Funktionsparameter ist nicht aufloesbar - und wird nicht erfunden');
  assert.deepEqual(resolved.slice(8).map((t) => t && t.map((x) => x.selector)), [['.zz-early'], ['.zz-late']],
    'nach einer Neuzuweisung gilt die NAECHSTE Bindung davor, nicht die erste');
});

test('JS-Leser: setAttribute und toggleAttribute zaehlen wie `.hidden =` - auch hinter `?.` (Critique R21)', () => {
  const src = [
    'function e(slot) {',
    "  slot.querySelector('[data-zz-icon]')?.setAttribute('hidden', '');",
    "  document.getElementById('zz-t').toggleAttribute(\"hidden\", true);",
    "  slot.querySelector('.zz-shown').removeAttribute('hidden');",
    "  slot.querySelector('.zz-other').setAttribute('aria-hidden', 'true');",
    '}',
  ].join('\n');
  const writes = hiddenWrites(src);
  assert.deepEqual(writes.map((w) => w.via), ['attribute', 'attribute'],
    'zwei Stellen blenden aus; removeAttribute zeigt, aria-hidden ist kein hidden');
  assert.deepEqual(writes.map((w) => targetsOf(w.expr, src, w.index)?.map((x) => x.selector)),
    [['[data-zz-icon]'], ['#zz-t']], 'die Kette beginnt vor dem `?.`, nicht dahinter');
});

test('TS reader: typed declarations, generic calls, `as` casts, `!` assertions and inner-quoted selectors resolve', () => {
  const tsSrc = [
    'function render(root: HTMLElement) {',
    '  const zzPanel: HTMLElement | null = root.querySelector<HTMLElement>(\'[data-role="zz-panel"]\');',
    '  if (zzPanel) zzPanel.hidden = true;',
    '  (root.querySelector(\'#zz-cast\') as HTMLElement).hidden = true;',
    '  root.querySelector<HTMLElement>(\'.zz-bang\')!.hidden = true;',
    '  (root.querySelector(\'[data-zz="quoted"]\') as HTMLElement).hidden = false;',
    '  [\'[data-zz="a"]\', \'[data-zz="b"]\'].forEach((sel: string) => {',
    '    root.querySelector<HTMLElement>(sel)!.hidden = true;',
    '  });',
    '  (root.querySelector(\'#zz-attr\') as HTMLElement).setAttribute(\'hidden\', \'\');',
    '  const zzWrapped = (root.querySelector(\'#zz-wrap\') as HTMLElement | null);',
    '  zzWrapped!.hidden = true;',
    '}',
  ].join('\n');
  const src = stripTypeScriptTypes(tsSrc, { mode: 'strip' });
  const resolved = hiddenWrites(src).map((w) => targetsOf(w.expr, src, w.index)?.map((x) => ('selector' in x ? x.selector : null)));
  assert.deepEqual(resolved, [
    ['[data-role="zz-panel"]'],
    ['#zz-cast'],
    ['.zz-bang'],
    ['[data-zz="quoted"]'],
    ['[data-zz="a"]', '[data-zz="b"]'],
    ['#zz-attr'],
    ['#zz-wrap'],
  ]);
});

test('Markup reader: lit-html static `hidden` and `?hidden=` bindings, never `?aria-hidden=`', () => {
  const tsSrc = [
    'const view = (open: boolean, wide: boolean, count: number, items: Array<{ open: boolean }>) => html`',
    '<section class="zz-lit-shell">',
    '  <div class="zz-lit-static" hidden></div>',
    '  <div class="zz-lit-bound" id="zz-bound" ?hidden=${!open}></div>',
    '  <div class="zz-lit-style" style=${wide ? `--cols:${count}` : nothing} ?hidden=${!open}></div>',
    '  <i class="zz-lit-aria" ?aria-hidden=${!open}></i>',
    '  <button class="zz-lit-btn" @click=${(e: Event) => { e.preventDefault(); }} ?hidden=${!open}></button>',
    '  ${items.map((item) => html`<article class="zz-lit-item" ?hidden=${!item.open}></article>`)}',
    '</section>`;',
  ].join('\n');
  const src = stripTypeScriptTypes(tsSrc, { mode: 'strip' });
  const nodes = markupNodes(src, 'zz.ts');
  const pick = (/** @type {string} */ cls) => nodes.find((n) => n.classes.includes(cls));
  assert.equal(pick('zz-lit-static').hidden, true);
  assert.equal(pick('zz-lit-bound').hidden, true);
  assert.equal(pick('zz-lit-bound').id, 'zz-bound');
  assert.equal(pick('zz-lit-style').hidden, true);
  assert.equal(pick('zz-lit-aria').hidden, false, '?aria-hidden= is not hidden');
  assert.equal(pick('zz-lit-btn').hidden, true);
  assert.equal(pick('zz-lit-item').hidden, true);
  assert.deepEqual(pick('zz-lit-item').ancestors.map((/** @type {{ classes: string[] }} */ a) => a.classes), [['zz-lit-shell']]);
});

/* ===========================================================================
 * Das Urteil
 * ======================================================================== */

/** Ein Selektor eines Pseudo-Elements: das hat kein `hidden`. */
const isPart = (/** @type {string} */ selector) => /::|:(?:before|after)\b/.test(selector);
/** Die eine Regel in reset.css. */
const GLOBAL = '[hidden]:not([hidden="until-found"])';

/**
 * Jedes Blatt in seiner Kaskade, auf die Regeln verengt, die `display` setzen, und jede At-Bedingung erfuellt.
 * @returns {Generator<{ file: string, css: any, rules: any[] }>} `rules`: die eigenen des Blatts
 */
function* displayCascades() {
  for (const file of readdirSync(STYLES).filter((f) => f.endsWith('.css'))) {
    const css = freshCss(SHELL_SHEETS.includes(file) ? '' : file);
    const own = stylesheet(`../public/styles/${file}`).rules;
    const keys = new Set(own.map((r) => `${r.selector}|${r.body}|${r.at}`));
    const rules = css.rules.filter((r) => keys.has(`${r.selector}|${r.body}|${r.at}`));
    css.rules.splice(0, Infinity, ...css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => d.prop === 'display')));
    for (const rule of css.rules) rule.at = [];
    yield { file, css, rules: rules.filter((r) => css.rules.includes(r)) };
  }
}

test('was `hidden` traegt, ist weg - gleich welche Regel ihm ein display gibt', () => {
  const shown = new Set();
  const unbuilt = new Set();
  let asked = 0;
  for (const { file, css, rules } of displayCascades()) {
    for (const selector of new Set(rules.filter((r) => r.decls.some((/** @type {any} */ d) => d.prop === 'display' && !['none', 'revert-layer'].includes(d.value))).flatMap((r) => r.selectors))) {
      if (isPart(selector)) continue;
      const { el, states } = builtFrom(selector);
      // `:has()` baut builtFrom() nicht nach: hier gilt es, und unter `:not()` nicht.
      const state = (/** @type {any} */ node, /** @type {string} */ name) => (name === 'has' ? !selector.includes(':not(:has(') : Boolean(states.get(node)?.has(name)));
      const display = () => css.value(el, 'display', { state });
      if (display() == null) { unbuilt.add(selector); continue; }
      asked += 1;
      el.setAttribute('hidden', '');
      if (display() !== 'none') shown.add(`${file}: ${selector} zeigt ein ausgeblendetes Element als ${display()}`);
    }
  }
  assert.ok(asked > 1000, `Reichweite: nur ${asked} Selektoren gefragt`);
  assert.deepEqual([...unbuilt], [], 'Reichweite: diese Selektoren treffen das Element nicht, das builtFrom() zu ihnen baut');
  assert.deepEqual([...shown], [], 'gegen `display: none !important` aus reset.css gewinnt nur ein anderes !important');
});

test('`hidden="until-found"` bleibt fuer die Seitensuche im Fluss (D13)', () => {
  const css = freshCss();
  const [found, gone] = parseHtml('<div><p hidden="until-found"></p><p hidden></p></div>').querySelectorAll('p');
  assert.equal(css.value(gone, 'display'), 'none');
  assert.notEqual(css.value(found, 'display'), 'none');
});

/* KEINE DOPPELTE RETTUNG (R21 S9a). Seit der globalen Regel war jede
 * `.x[hidden] { display: none }` eines Modulblatts doppelt - 55 Stueck, und
 * jede neue Klasse lud zur 56. ein. Doppelt ist eine Regel, die ihr Element
 * nur trifft, solange es `hidden` traegt, und ihm nichts als `display: none` gibt. */
test('keine Modulregel wiederholt die globale [hidden]-Regel (R21 S9a)', () => {
  const repeated = new Set();
  let global = 0;
  for (const { file, rules } of displayCascades()) {
    for (const rule of rules) {
      if (rule.selector.trim() === GLOBAL) { global += 1; continue; }
      if (!rule.decls.every((/** @type {any} */ d) => d.prop === 'display' && d.value === 'none')) continue;
      const onlyHidden = rule.selectors.every((/** @type {string} */ selector) => {
        const { el, states } = builtFrom(selector);
        const hits = () => matchesComplex(selector, el, /** @type {any} */ (live(states)));
        if (isPart(selector) || !el.hasAttribute('hidden') || !hits()) return false;
        el.removeAttribute('hidden');
        return !hits();
      });
      if (onlyHidden) repeated.add(`${file}: ${rule.selector.trim()}`);
    }
  }
  assert.equal(global, 1, 'Reichweite: die globale Regel steht genau einmal da');
  assert.deepEqual([...repeated], [], 'reset.css blendet jedes [hidden] aus - die Regel ist doppelt');
});

/* ===========================================================================
 * Der Andock-Slot
 * ======================================================================== */

test('der Router dockt den Neu-Knopf in den Slot, den die Baumregel unten schuetzt', async () => {
  const { adoptPageFab } = await import('../public/shell/router/fab-dock.ts');
  await withStage({ width: 1280 }, ({ doc }) => {
    doc.body.insertAdjacentHTML('beforeend', `<div id="fab-layer"></div><main id="main-content"><header class="page-toolbar"><div class="page-toolbar__title"></div>
      <div class="${DOCK_SLOT}"></div></header><button class="page-fab" aria-label="Neu" data-dock-label="Neu"></button></main>`);
    adoptPageFab();
    assert.equal(doc.querySelector('.page-fab')?.parentElement?.className, DOCK_SLOT);
  });
});

test('der Andock-Slot des Routers wird nie ausgeblendet und nie geleert', (t) => {
  const tree = collectTree();

  // REICHWEITE VOR DEM URTEIL. Die Liste unten ist leer, wenn der Baum sauber
  // ist - und genauso leer, wenn ein Leser nichts mehr liefert. Die Schwellen
  // liegen unter den gemessenen Werten der Diagnose, damit ein Umbau nicht rot
  // wird, und hoch genug, dass ein halbierter Leser es wird.
  const unique = new Set(tree.elements.map(({ el }) => elementKey(el)));
  const share = (tree.writes - tree.unresolved.length) / tree.writes;
  t.diagnostic(`${unique.size} ausgeblendete Elemente, ${tree.writes} Schreibstellen \`.hidden =\`, ${tree.unresolved.length} davon nicht aufloesbar`);
  for (const site of tree.unresolved) t.diagnostic(`nicht aufloesbar: ${site}`);
  assert.ok(unique.size >= 150, `Nur ${unique.size} ausgeblendete Elemente gefunden - der Sammler greift nicht mehr`);
  assert.ok(share >= 0.6, `Nur ${Math.round(share * 100)} % der \`.hidden =\`-Stellen aufgeloest - die Rueckverfolgung greift nicht mehr`);
  const slots = tree.index.filter((n) => n.classes.includes(DOCK_SLOT));
  assert.ok(slots.length >= 5, `Nur ${slots.length} Knoten mit .${DOCK_SLOT} im Baum - der Markup-Leser greift nicht mehr`);
  assert.ok(tree.cleared.length >= 100,
    `Nur ${tree.cleared.length} aufgeloeste replaceChildren-Ziele - die Rueckverfolgung greift nicht mehr`);

  const hits = (list, what) => [...new Set(list
    .filter(({ el }) => el.classes.includes(DOCK_SLOT))
    .map(({ el, site }) => `${describe(el)} (${el.file}:${el.line}) ${what}: ${site}`))];
  const found = [...hits(tree.elements, 'ausgeblendet'), ...hits(tree.cleared, 'geleert')];
  assert.deepEqual(found, [],
    `In .${DOCK_SLOT} dockt der Router auf dem Desktop den FAB an (dockFabIntoToolbar in shell/router/fab-dock.ts). `
    + 'Ausgeblendet verschwindet die Primaeraktion der Seite mit, geleert fliegt sie aus dem DOM. '
    + 'Eigenen Inhalt in einen eigenen Container IM Slot legen und nur den schalten '
    + `(wie #recipes-source-filter in recipes.js):\n  ${found.join('\n  ')}`);
});
