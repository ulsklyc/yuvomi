/**
 * Test helper: every source file of the auth layer as text (#2810, section G)
 * Purpose: section G cuts server/auth.js into modules under server/auth/ (the
 *          facade server/auth.js keeps every export). A scanner that forbids
 *          or counts a pattern across the auth layer must read all of it, not
 *          one file and not a slice between two markers of that file: a plain
 *          move of a function would make it blind or red without any change
 *          in behaviour. Behaviour is checked over HTTP; only a rule that no
 *          request can reach (a future sign-in path that forgets a check)
 *          stays a scanner, and it reads through this helper.
 *
 *          Returns server/auth.js plus every .js/.ts/.mts file below
 *          server/auth/ (if that directory exists), sorted by path, each as
 *          `{ path, text }` with `path` relative to the repository root.
 * Run: imported by the auth suites, no suite of its own.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FACADE = join(ROOT, 'server', 'auth.js');
const MODULE_DIR = join(ROOT, 'server', 'auth');
const SOURCE = /\.(?:js|ts|mts)$/;

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.isFile() && SOURCE.test(entry.name) ? [full] : [];
  });
}

/**
 * @returns {Array<{ path: string, text: string }>}
 */
export function readAuthSources() {
  const files = [FACADE, ...(existsSync(MODULE_DIR) ? walk(MODULE_DIR) : [])];
  return files
    .map((file) => ({ path: relative(ROOT, file).split('\\').join('/'), text: readFileSync(file, 'utf8') }))
    .sort((a, b) => a.path.localeCompare(b.path));
}
