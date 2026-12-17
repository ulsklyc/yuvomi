/**
 * Waiting for a pid that another process writes into a file (#3375).
 *
 * A file that exists is not yet a file that holds a pid: `echo $! > f` and
 * `writeFileSync(f, pid)` both create the file first and write afterwards. A
 * read in between gets '', `Number('')` is 0, and pid 0 reads as "gone" - a
 * zombie test timed out on it, and a process-group check passed on it without
 * looking at anything. So the wait ends only on a positive integer.
 */

import { readFileSync } from 'node:fs';

/** @param {number} ms */
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** @param {string} file */
function readOrEmpty(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return '';
    throw err;
  }
}

/**
 * Waits until `file` holds a pid and returns it, or throws after `ms`.
 * @param {string} file
 * @param {number} ms
 * @param {string} [what]
 * @returns {Promise<number>}
 */
export async function waitForPid(file, ms, what = file) {
  for (const deadline = Date.now() + ms; ; await pause(25)) {
    const text = readOrEmpty(file);
    if (/^[1-9]\d*\n?$/.test(text)) return Number(text);
    if (Date.now() > deadline) {
      throw new Error(`${what}: no pid in ${file} after ${ms} ms (read ${JSON.stringify(text)}), the test would check nothing`);
    }
  }
}
