/**
 * Test helper: `node server/index.js` as a process of its own
 * Purpose: a few suites need the whole app as it starts in production - the
 *          order of the routers in server/index.js, what the start does before
 *          the socket accepts requests - but run against a router of their
 *          own and a database they already opened. Importing server/index.js
 *          into such a suite would start a second app on the same module
 *          cache. Here the server runs in a child process against a fresh
 *          temp database, the caller gets its base URL and its log, and the
 *          process is killed after the suite.
 * Run: imported by suites, no suite of its own.
 */
import { after } from 'node:test';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../tmp-dir.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SERVER = join(ROOT, 'server', 'index.js');

/** How long a start may take before the suite gives up instead of hanging. */
const START_TIMEOUT_MS = 30_000;

const children = new Set();
after(() => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

/**
 * Starts the server and waits for `Server running on port N`.
 * @param {{ env?: Record<string, string> }} [options] values on top of the test defaults
 * @returns {Promise<{ baseUrl: string, output: () => string, stop: () => Promise<void> }>}
 */
export async function startServerProcess({ env = {} } = {}) {
  /** @type {Record<string, string | undefined>} */
  const childEnv = {
    ...process.env,
    DB_PATH: join(tempDir('yuvomi-server-process-'), 'yuvomi.db'),
    SESSION_SECRET: 'test-server-process-secret-min-32-chars',
    SESSION_SECURE: 'false',
    PORT: '0',
    BIND_ADDRESS: '127.0.0.1',
    BACKUP_ENABLED: 'false',
    DB_ENCRYPTION_AUTO_KEY: 'false',
    ...env,
    // The start is recognised by an info line; a LOG_LEVEL of warn or error
    // from the runner's environment would swallow it.
    LOG_LEVEL: 'info',
  };
  delete childEnv.DB_ENCRYPTION_KEY;
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv.NODE_OPTIONS;
  const child = spawn(process.execPath, [SERVER], { cwd: ROOT, env: childEnv });
  children.add(child);
  let output = '';
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const port = await new Promise((resolve, reject) => {
    const check = () => {
      const found = output.match(/Server running on port (\d+)/)?.[1];
      if (found) resolve(Number(found));
    };
    child.stdout.on('data', (chunk) => { output += chunk; check(); });
    child.stderr.on('data', (chunk) => { output += chunk; check(); });
    exited.then(({ code, signal }) => reject(
      new Error(`server ended before it listened (code ${code}, signal ${signal}):\n${output}`),
    ));
    child.once('error', (err) => reject(new Error(`server could not be started: ${err.message}`)));
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`server did not listen within ${START_TIMEOUT_MS} ms:\n${output}`));
    }, START_TIMEOUT_MS);
    timer.unref();
  }).finally(() => clearTimeout(timer));
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    output: () => output,
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
    },
  };
}
