/**
 * Test helper: what the running auth layer offers, asked in a process of its own (#2810, section G)
 * Purpose: a doc guard (README, homepage) only needs an anchor in the code:
 *          "this route exists", "this function is exported", "the server
 *          refuses this secret at start". Section G cuts server/auth.js into
 *          modules under server/auth/, so the anchor comes from the running
 *          program, not from the text of one file: the facade's router stack
 *          (method and path of every route, `build*Routes` included), the
 *          names the facade exports, and whether loading it with a given
 *          SESSION_SECRET throws the placeholder refusal.
 *
 *          The auth layer is loaded in a child process with an in-memory
 *          database, so a suite that has no database of its own (and no
 *          SESSION_SECRET) can ask, and nothing it loads stays behind.
 *          Behaviour behind an anchor is tested where the route is driven
 *          (test-sso-only.js, test-two-factor.js, test-session-secret-guard.js).
 *
 *          probeAuth({ secrets }) returns
 *            routes:  Set of 'METHOD /path' (path relative to /api/v1/auth)
 *            exports: Set of the names server/auth.js exports
 *            refused: one boolean per entry of `secrets`: true when loading
 *                     server/auth.js with it as SESSION_SECRET throws the
 *                     placeholder refusal
 * Run: imported by the doc suites, no suite of its own.
 */
import { spawnSync } from 'node:child_process';

const AUTH_URL = new URL('../../server/auth.js', import.meta.url).href;

const CHILD = `
  const auth = process.env.PROBE_AUTH;
  const mod = await import(auth);
  const routes = [];
  for (const layer of mod.router.stack) {
    if (!layer.route) continue;
    for (const [method, on] of Object.entries(layer.route.methods)) {
      if (on && method !== '_all') routes.push(method.toUpperCase() + ' ' + layer.route.path);
    }
  }
  const refused = [];
  let n = 0;
  for (const secret of JSON.parse(process.env.PROBE_SECRETS)) {
    process.env.SESSION_SECRET = secret;
    try { await import(auth + '?probe-secret=' + (++n)); refused.push(false); }
    catch (err) { refused.push(/still the placeholder/.test(String(err && err.message))); }
  }
  process.stdout.write('\\nPROBE ' + JSON.stringify({ routes, exports: Object.keys(mod), refused }) + '\\n');
  process.exit(0);
`;

/** @type {Map<string, { routes: Set<string>, exports: Set<string>, refused: boolean[] }>} */
const cache = new Map();

/**
 * @param {{ secrets?: string[] }} [options]
 * @returns {{ routes: Set<string>, exports: Set<string>, refused: boolean[] }}
 */
export function probeAuth({ secrets = [] } = {}) {
  const key = JSON.stringify(secrets);
  const hit = cache.get(key);
  if (hit) return hit;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DB_PATH: ':memory:',
      SESSION_SECRET: 'auth-probe-session-secret-0123456789abcdef',
      LOG_LEVEL: 'error',
      PROBE_AUTH: AUTH_URL,
      PROBE_SECRETS: key,
    },
  });
  const line = String(run.stdout).split('\n').find((l) => l.startsWith('PROBE '));
  if (run.status !== 0 || !line) throw new Error(`auth probe failed (exit ${run.status}): ${run.stderr}`);
  const raw = JSON.parse(line.slice('PROBE '.length));
  const result = { routes: new Set(raw.routes), exports: new Set(raw.exports), refused: raw.refused };
  cache.set(key, result);
  return result;
}
