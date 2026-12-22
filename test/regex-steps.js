/**
 * Test helper: counts the steps a piece of code spends searching text, so that a
 * suite can prove "linear" without a clock.
 *
 * `countSteps(fn)` runs `fn` with `RegExp.prototype.exec` and
 * `String.prototype.indexOf` wrapped. `test`, `match`, `replace` and `split`
 * reach `exec`, so they are counted too. Every regular expression is replayed by
 * the small backtracking matcher below, which works like the engine and counts
 * each character comparison; it has to find the same match as the engine, else
 * it throws - a count from a matcher that reads the pattern differently would
 * prove nothing.
 *
 * It knows what the ICS parser uses: literals, classes, `.`, `^`, `$`, groups,
 * lookahead, alternation, greedy and lazy quantifiers, flags `g i m y`.
 */

const LINE_END = /** @param {string|undefined} c */ (c) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';
/** @type {Record<string, (c: string) => boolean>} */
const ESCAPES = {
  d: (c) => c >= '0' && c <= '9',
  w: (c) => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_',
  s: (c) => c.trim() === '',
};
/** @type {Record<string, string>} */
const CONTROLS = { n: '\n', r: '\r', t: '\t' };

/** @typedef {{ type: string, test?: (c: string) => boolean, alts?: Node[][], index?: number, node?: Node, min?: number, max?: number, lazy?: boolean }} Node */

/**
 * @param {string} source
 * @param {string} flags
 * @returns {Node[][]}
 */
function parse(source, flags) {
  const fold = flags.includes('i');
  let at = 0;
  let groups = 0;
  /** @param {string} literal @returns {(c: string) => boolean} */
  const same = (literal) => (fold ? (c) => c.toUpperCase() === literal.toUpperCase() : (c) => c === literal);
  /** @returns {{ test: (c: string) => boolean, literal?: string }} */
  const escaped = () => {
    let c = source[at++];
    if (c === 'u') {
      const literal = String.fromCharCode(parseInt(source.slice(at, at + 4), 16));
      at += 4;
      return { test: same(literal), literal };
    }
    const known = ESCAPES[c.toLowerCase()];
    if (known) return { test: c === c.toLowerCase() ? known : (x) => !known(x) };
    if (/[A-Za-z0-9]/.test(c) && !CONTROLS[c]) throw new Error(`regex-steps: \\${c} is not supported`);
    c = CONTROLS[c] ?? c;
    return { test: same(c), literal: c };
  };
  const charClass = () => {
    const negated = source[at] === '^';
    if (negated) at++;
    /** @type {Array<(c: string) => boolean>} */
    const parts = [];
    while (source[at] !== ']') {
      let from;
      if (source[at] === '\\') { at++; from = escaped(); } else { const c = source[at++]; from = { test: same(c), literal: c }; }
      if (source[at] === '-' && source[at + 1] !== ']' && from.literal !== undefined) {
        at++;
        const low = from.literal;
        const high = source[at++];
        parts.push((c) => [c, ...(fold ? [c.toLowerCase(), c.toUpperCase()] : [])].some((x) => x >= low && x <= high));
      } else parts.push(from.test);
    }
    at++;
    return (/** @type {string} */ c) => parts.some((part) => part(c)) !== negated;
  };
  /** @returns {Node[][]} */
  const alternatives = () => {
    /** @type {Node[][]} */
    const alts = [[]];
    while (at < source.length && source[at] !== ')') {
      const c = source[at++];
      /** @type {Node} */
      let node;
      if (c === '|') { alts.push([]); continue; }
      if (c === '^') node = { type: 'start' };
      else if (c === '$') node = { type: 'end' };
      else if (c === '.') node = { type: 'char', test: (x) => !LINE_END(x) };
      else if (c === '[') node = { type: 'char', test: charClass() };
      else if (c === '\\') node = { type: 'char', test: escaped().test };
      else if (c === '(') {
        if (source.startsWith('?:', at)) { at += 2; node = { type: 'group', alts: alternatives() }; }
        else if (source.startsWith('?=', at)) { at += 2; node = { type: 'ahead', alts: alternatives() }; }
        else if (source.startsWith('?!', at)) { at += 2; node = { type: 'notAhead', alts: alternatives() }; }
        else if (source[at] === '?') throw new Error('regex-steps: this group is not supported');
        else { const index = ++groups; node = { type: 'group', index, alts: alternatives() }; }
        at++;
      } else node = { type: 'char', test: same(c) };
      const braces = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at, at + 12));
      const q = source[at];
      if (q === '*' || q === '+' || q === '?' || braces) {
        const [min, max] = braces
          ? [Number(braces[1]), braces[2] ? (braces[3] ? Number(braces[3]) : Infinity) : Number(braces[1])]
          : [q === '+' ? 1 : 0, q === '?' ? 1 : Infinity];
        at += braces ? braces[0].length : 1;
        const lazy = source[at] === '?';
        if (lazy) at++;
        node = { type: 'repeat', node, min, max, lazy };
      }
      alts[alts.length - 1].push(node);
    }
    return alts;
  };
  return alternatives();
}

/**
 * @param {string} source
 * @param {string} flags
 * @param {string} text
 * @param {number} from
 * @returns {{ index: number, end: number, steps: number }}  index -1: no match
 */
function search(source, flags, text, from) {
  const program = parse(source, flags);
  const multi = flags.includes('m');
  let steps = 0;
  /** @param {Node[]} nodes @param {number} n @param {number} pos @param {(end: number) => number} next @returns {number} */
  const run = (nodes, n, pos, next) => {
    if (n === nodes.length) return next(pos);
    const node = nodes[n];
    const rest = (/** @type {number} */ end) => run(nodes, n + 1, end, next);
    steps++;
    if (node.type === 'char') return pos < text.length && node.test?.(text[pos]) ? rest(pos + 1) : -1;
    if (node.type === 'start') return pos === 0 || (multi && LINE_END(text[pos - 1])) ? rest(pos) : -1;
    if (node.type === 'end') return pos === text.length || (multi && LINE_END(text[pos])) ? rest(pos) : -1;
    if (node.type === 'group') return any(node.alts ?? [], pos, rest);
    if (node.type === 'ahead') return any(node.alts ?? [], pos, (end) => end) >= 0 ? rest(pos) : -1;
    if (node.type === 'notAhead') return any(node.alts ?? [], pos, (end) => end) >= 0 ? -1 : rest(pos);
    const { node: inner = { type: 'end' }, min = 0, max = Infinity, lazy = false } = node;
    if (inner.type !== 'char') return repeat(inner, min, max, lazy, 0, pos, rest);
    // One character per round: a loop, because a recursion would not survive a long text.
    const fits = (/** @type {number} */ end) => { steps++; return end < text.length && inner.test?.(text[end]) === true; };
    let count = 0;
    while (count < min) { if (!fits(pos + count)) return -1; count++; }
    if (lazy) {
      for (;;) {
        const end = rest(pos + count);
        if (end >= 0) return end;
        if (count >= max || !fits(pos + count)) return -1;
        count++;
      }
    }
    while (count < max && fits(pos + count)) count++;
    for (; count >= min; count--) { const end = rest(pos + count); if (end >= 0) return end; }
    return -1;
  };
  /** @param {Node[][]} alts @param {number} pos @param {(end: number) => number} next */
  const any = (alts, pos, next) => {
    for (const alt of alts) { const end = run(alt, 0, pos, next); if (end >= 0) return end; }
    return -1;
  };
  /** @param {Node} inner @param {number} min @param {number} max @param {boolean} lazy @param {number} count @param {number} pos @param {(end: number) => number} next @returns {number} */
  const repeat = (inner, min, max, lazy, count, pos, next) => {
    const more = () => (count < max
      ? run([inner], 0, pos, (end) => (end === pos && count >= min ? -1 : repeat(inner, min, max, lazy, count + 1, end, next)))
      : -1);
    if (count < min) return more();
    const [first, second] = lazy ? [() => next(pos), more] : [more, () => next(pos)];
    const end = first();
    return end >= 0 ? end : second();
  };
  const last = flags.includes('y') ? from : text.length;
  for (let index = from; index <= last; index++) {
    const end = any(program, index, (e) => e);
    if (end >= 0) return { index, end, steps };
  }
  return { index: -1, end: -1, steps };
}

/**
 * @param {() => unknown} fn
 * @returns {number}
 */
export function countSteps(fn) {
  const { exec } = RegExp.prototype;
  const { indexOf } = String.prototype;
  let steps = 0;
  let inside = false;
  RegExp.prototype.exec = function countingExec(/** @type {string} */ text) {
    const from = this.global || this.sticky ? this.lastIndex : 0;
    const match = exec.call(this, text);
    if (inside) return match;
    inside = true;
    try {
      const found = search(this.source, this.flags, String(text), from);
      const end = match ? match.index + match[0].length : -1;
      if (found.index !== (match ? match.index : -1) || found.end !== end) {
        throw new Error(`regex-steps: ${this} read differently (${found.index}-${found.end} instead of ${match?.index ?? -1}-${end})`);
      }
      steps += found.steps;
    } finally {
      inside = false;
    }
    return match;
  };
  String.prototype.indexOf = function countingIndexOf(/** @type {string} */ needle, /** @type {number} */ from = 0) {
    const at = indexOf.call(this, needle, from);
    if (!inside) steps += 1 + Math.max(0, (at < 0 ? this.length : at) - from);
    return at;
  };
  try {
    fn();
  } finally {
    RegExp.prototype.exec = exec;
    String.prototype.indexOf = indexOf;
  }
  return steps;
}
