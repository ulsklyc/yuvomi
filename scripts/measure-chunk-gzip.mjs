#!/usr/bin/env node
/**
 * Module: chunk sizes of a build, raw and gzipped (Phase 3, criterion K4)
 * Purpose: report the size of every JavaScript and CSS chunk in dist/ so two
 *          builds made the same way can be compared (bundle delta of the
 *          renderer probe). Reports only; no budget, no exit code for size.
 *
 * Source of the chunk list: dist/.vite/manifest.json of the shipped build
 * (`npm run build`) - each entry names its source module and its file. The
 * browser test layout (`npm run build:browser-tests`) writes no such manifest;
 * then every .js/.css file under dist/ counts, keyed by its own path.
 *
 * gzip uses node:zlib at level 9, the closest stand-in for what a reverse proxy
 * sends; source maps are left out.
 *
 * Usage:
 *   node scripts/measure-chunk-gzip.mjs                 # table, largest gzip first
 *   node scripts/measure-chunk-gzip.mjs --json          # the same rows as JSON
 *   node scripts/measure-chunk-gzip.mjs --entry components/quick-links-manager.js
 *       # only the chunk of that source module (`public/` prefix optional),
 *       # plus the chunks it imports statically and their sum
 *   node scripts/measure-chunk-gzip.mjs --dist <dir>    # another build directory
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)));

/**
 * @typedef {{ file: string, src?: string, imports?: string[], css?: string[] }} ManifestEntry
 * @typedef {{ key: string, file: string, raw: number, gzip: number }} Row
 */

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { json: false, entry: /** @type {string|null} */ (null), dist: join(REPO, 'dist') };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--entry') opts.entry = String(argv[++i] ?? '');
    else if (arg === '--dist') opts.dist = resolve(String(argv[++i] ?? ''));
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write('node scripts/measure-chunk-gzip.mjs [--json] [--entry <source path>] [--dist <dir>]\n');
      process.exit(0);
    } else {
      process.stderr.write(`unknown argument: ${arg}\n`);
      process.exit(2);
    }
  }
  if (opts.entry !== null && !opts.entry) {
    process.stderr.write('--entry needs a source path, e.g. components/quick-links-manager.js\n');
    process.exit(2);
  }
  return opts;
}

/** @param {string} dist @param {string} file @returns {{ raw: number, gzip: number }} */
function sizeOf(dist, file) {
  const bytes = readFileSync(join(dist, file));
  return { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
}

/** @param {string} dir @param {string} root @returns {string[]} */
function walk(dir, root) {
  /** @type {string[]} */
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, root));
    else if (/\.(?:js|mjs|css)$/.test(name)) out.push(relative(root, full).split(sep).join('/'));
  }
  return out;
}

/** @param {string} dist @returns {Record<string, ManifestEntry> | null} */
function readManifest(dist) {
  const path = join(dist, '.vite', 'manifest.json');
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * One row per emitted file: the manifest names JS chunks; CSS files hang off
 * their chunk (`css`) and get a row of their own under their file name.
 * @param {string} dist @param {Record<string, ManifestEntry>} manifest @returns {Row[]}
 */
function rowsFromManifest(dist, manifest) {
  /** @type {Map<string, Row>} */
  const byFile = new Map();
  for (const [key, entry] of Object.entries(manifest)) {
    if (!byFile.has(entry.file)) byFile.set(entry.file, { key: entry.src ?? key, file: entry.file, ...sizeOf(dist, entry.file) });
    for (const css of entry.css ?? []) {
      if (!byFile.has(css)) byFile.set(css, { key: css, file: css, ...sizeOf(dist, css) });
    }
  }
  return [...byFile.values()];
}

/**
 * The chunk of one source module and the chunks it pulls in statically
 * (`imports`, transitively) - what loading that module costs on top of nothing.
 * @param {Record<string, ManifestEntry>} manifest @param {string} entry @returns {string[]} manifest keys
 */
function closureOf(manifest, entry) {
  const wanted = entry.replace(/^\.?\/?(?:public\/)?/, '');
  const start = Object.keys(manifest).find((key) => key === wanted || manifest[key].src === wanted);
  if (!start) {
    process.stderr.write(`no chunk for ${entry} in the manifest - is it a module of public/?\n`);
    process.exit(1);
  }
  /** @type {string[]} */
  const order = [];
  const seen = new Set();
  /** @param {string} key */
  const visit = (key) => {
    if (seen.has(key) || !manifest[key]) return;
    seen.add(key);
    order.push(key);
    for (const next of manifest[key].imports ?? []) visit(next);
  };
  visit(start);
  return order;
}

/** @param {number} n */
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

/** @param {Row[]} rows @param {string} title */
function printTable(rows, title) {
  const width = Math.max(5, ...rows.map((r) => r.key.length));
  const line = (/** @type {string} */ key, /** @type {string} */ raw, /** @type {string} */ gz) => `${key.padEnd(width)}  ${raw.padStart(10)}  ${gz.padStart(10)}`;
  process.stdout.write(`${title}\n${line('chunk', 'raw', 'gzip')}\n`);
  for (const r of rows) process.stdout.write(`${line(r.key, kb(r.raw), kb(r.gzip))}\n`);
  const raw = rows.reduce((s, r) => s + r.raw, 0);
  const gzip = rows.reduce((s, r) => s + r.gzip, 0);
  process.stdout.write(`${line(`total (${rows.length} files)`, kb(raw), kb(gzip))}\n`);
  process.stdout.write(`bytes: raw ${raw}, gzip ${gzip}\n`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.dist)) {
    process.stderr.write(`${opts.dist} does not exist - run npm run build first\n`);
    process.exit(1);
  }
  const manifest = readManifest(opts.dist);
  if (opts.entry && !manifest) {
    process.stderr.write('--entry needs dist/.vite/manifest.json - run npm run build (not build:browser-tests)\n');
    process.exit(1);
  }

  /** @type {Row[]} */
  let rows;
  let title;
  if (manifest && opts.entry) {
    const keys = closureOf(manifest, opts.entry);
    rows = keys.map((key) => ({ key: manifest[key].src ?? key, file: manifest[key].file, ...sizeOf(opts.dist, manifest[key].file) }));
    title = `${opts.entry}: its chunk first, then its static imports`;
  } else if (manifest) {
    rows = rowsFromManifest(opts.dist, manifest).sort((a, b) => b.gzip - a.gzip);
    title = `${relative(REPO, opts.dist) || opts.dist}: chunks from .vite/manifest.json`;
  } else {
    rows = walk(opts.dist, opts.dist).map((file) => ({ key: file, file, ...sizeOf(opts.dist, file) })).sort((a, b) => b.gzip - a.gzip);
    title = `${relative(REPO, opts.dist) || opts.dist}: no manifest (module layout?), every .js/.css file`;
  }

  if (opts.json) process.stdout.write(`${JSON.stringify({ dist: opts.dist, entry: opts.entry, rows }, null, 2)}\n`);
  else printTable(rows, title);
}

main();
