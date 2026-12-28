/**
 * Module: a stylesheet cut into parts, joined back into one file (phase 4, R6)
 * Purpose: A large sheet is cut in the source only: public/styles/<name>.css is the LIST
 *          of its parts under public/styles/<name>/, one `@import` a part, in cascade
 *          order. The browser still loads ONE file per sheet: the build and every test
 *          that reads a sheet as text get the parts joined here. Loading the 25 parts of
 *          layout.css one by one moved the first paint from 436 ms to 704 ms (measured
 *          2026-12-23, 4x CPU, 60 ms latency). A probe that serves the raw public/ tree
 *          and the dev server load the list as it is; the browser follows its imports.
 *
 * This code stands on the way of every rule the app ships, so it THROWS on whatever it
 * does not know instead of guessing: an import with a condition or layer(), a part of
 * another sheet, a part listed twice, missing or not listed, a rule in the list, an
 * import inside a part, a rule of a part outside `@layer <name> { ... }`.
 *
 * WHAT A LIST MAY HOLD, in this order: the `@layer a, b;` order statement (tokens.css),
 * imports of whole shared sheets (they stay imports), then the parts. Comments anywhere.
 * A PART is comments and `@layer <name> { ... }` blocks. Blocks of the same layer that
 * follow each other become one; comments of a part outside its blocks stay in the source.
 * Dependencies: node:fs, node:path
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

/** Is `rel` (relative to public/) a part of a cut sheet? Parts are joined into their sheet, never shipped. */
export const isStylePart = (rel: string): boolean => /^styles\/[^/]+\/.*\.css$/.test(rel);

/** Throws on a part whose sheet does not exist: nothing would list it, and nothing would ship it. */
export function assertPartsHaveSheet(files: readonly string[]): void {
  const known = new Set(files);
  for (const rel of files) {
    if (!isStylePart(rel)) continue;
    const sheet = `styles/${rel.split('/')[1]}.css`;
    if (!known.has(sheet)) throw new Error(`${rel}: there is no ${sheet} that lists this part`);
  }
}

interface Piece { text: string; start: number; end: number; block: boolean }

/** End of the string, comment, unquoted `url(` or escape that begins at `i`; `i` itself when none does. */
function skipLiteral(css: string, i: number, where: string): number {
  const ch = css[i];
  if (ch === '\\') return i + 2;
  if (css.startsWith('/*', i)) {
    const close = css.indexOf('*/', i + 2);
    if (close < 0) throw new Error(`${where}: a comment does not end`);
    return close + 2;
  }
  let close = '';
  if (ch === '"' || ch === "'") close = ch;
  else if (ch === '(' && /(?:^|[^\w-])url$/i.test(css.slice(Math.max(0, i - 4), i)) && !/^\s*["']/.test(css.slice(i + 1, i + 40))) close = ')';
  if (!close) return i;
  for (let j = i + 1; j < css.length; j += 1) {
    if (css[j] === '\\') j += 1;
    else if (css[j] === close) return j + 1;
    else if (css[j] === '\n' && close !== ')') break;
  }
  throw new Error(`${where}: a string does not end`);
}

/** The top level of a sheet: statements (`...;`) and blocks (`... { ... }`), comments between them left out. */
function topLevel(css: string, where: string): Piece[] {
  const out: Piece[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < css.length;) {
    const ch = css[i]!;
    if (start < 0 && css.startsWith('/*', i)) { i = skipLiteral(css, i, where); continue; }
    if (start < 0 && /\s/.test(ch)) { i += 1; continue; }
    if (start < 0) start = i;
    const next = skipLiteral(css, i, where);
    if (next > i) { i = next; continue; }
    i += 1;
    if (ch === '{') depth += 1;
    if (ch === '}') depth -= 1;
    if (depth < 0) throw new Error(`${where}: a "}" without its "{"`);
    if (depth === 0 && (ch === '}' || ch === ';')) {
      out.push({ text: css.slice(start, i), start, end: i, block: ch === '}' });
      start = -1;
    }
  }
  if (start >= 0) throw new Error(`${where}: the last rule does not end`);
  return out;
}

const ORDER = /^@layer\s+[\w-]+(?:\s*,\s*[\w-]+)+\s*;$/;
const IMPORT = /^@import url\('\/styles\/([\w-]+)(?:\/([\w-]+))?\.css'\);$/;
const LAYER_BLOCK = /^@layer ([\w-]+) \{/;

/** The layer blocks of one part, in order. */
function partBlocks(css: string, where: string): Array<{ layer: string; body: string }> {
  const blocks = topLevel(css, where).map((piece) => {
    const layer = piece.block ? LAYER_BLOCK.exec(piece.text) : null;
    if (!layer) throw new Error(`${where}: a part holds only "@layer <name> { ... }" blocks, found: ${piece.text.slice(0, 60)}`);
    const body = piece.text.slice(layer[0].length, -1);
    const nested = topLevel(body, where).find((inner) => /^@(?:import|layer|charset|namespace)\b/i.test(inner.text));
    if (nested) throw new Error(`${where}: not allowed inside the layer of a part: ${nested.text.slice(0, 60)}`);
    return { layer: layer[1]!, body };
  });
  if (!blocks.length) throw new Error(`${where}: an empty part`);
  return blocks;
}

/**
 * The text of a sheet with its parts in place of the list. A sheet that is not cut comes
 * back as it is. `file` is the path of public/styles/<name>.css.
 */
export function readStylesheet(file: string): string {
  const css = readFileSync(file, 'utf8');
  const name = basename(file, '.css');
  const dir = join(file, '..', name);
  const cut = existsSync(dir);
  const where = `styles/${name}.css`;
  if (!cut && !/@import[^;]*\/styles\/[^/;'")]+\//.test(css.replace(/\/\*[\s\S]*?\*\//g, ' '))) return css;

  const listed: string[] = [];
  let kept = 0;
  let first = -1;
  for (const piece of topLevel(css, where)) {
    const imported = IMPORT.exec(piece.text);
    if (ORDER.test(piece.text) && kept === 0 && first < 0) { kept += 1; continue; }
    if (!imported) throw new Error(`${where}: the list of a cut sheet holds only "@import url('/styles/...');" lines, found: ${piece.text.slice(0, 80)}`);
    const [, sheet, part] = imported;
    if (!part) {
      if (first >= 0) throw new Error(`${where}: the shared sheet ${sheet}.css is imported after a part - an import must stand before every rule`);
      kept += 1;
      continue;
    }
    if (sheet !== name) throw new Error(`${where}: ${sheet}/${part}.css is a part of another sheet`);
    if (listed.includes(part)) throw new Error(`${where}: ${part}.css is listed twice`);
    if (first < 0) first = piece.start;
    listed.push(part);
  }
  const present = cut ? readdirSync(dir, { withFileTypes: true }) : [];
  for (const entry of present) {
    if (!entry.isFile() || !entry.name.endsWith('.css')) throw new Error(`${where}: ${name}/${entry.name} is no part - the folder of a cut sheet holds only .css files`);
    if (!listed.includes(entry.name.slice(0, -4))) throw new Error(`${where}: ${name}/${entry.name} is not in the list and would not reach the app`);
  }

  const joined: Array<{ layer: string; body: string }> = [];
  for (const part of listed) {
    const path = join(dir, `${part}.css`);
    if (!existsSync(path)) throw new Error(`${where}: ${name}/${part}.css is in the list and does not exist`);
    for (const block of partBlocks(readFileSync(path, 'utf8'), `styles/${name}/${part}.css`)) {
      const last = joined.at(-1);
      // Each body begins with the line break after its "{": keep one of the two.
      if (last?.layer === block.layer) last.body += block.body.replace(/^\n/, '');
      else joined.push({ ...block });
    }
  }
  return `${css.slice(0, first)}${joined.map((b) => `@layer ${b.layer} {${b.body}}`).join('\n')}\n`;
}
