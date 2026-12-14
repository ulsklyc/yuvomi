// FLOATING-JOB fixture (F16): two async functions and a proven wrapper (its body starts with
// `return runExternalJob(`), defined here and called from routes/things.js.
import { runExternalJob } from '../utils/restore-state.js';

/** @param {number} id */
export async function notify(id) {
  await Promise.resolve(id);
}

export async function tick() {
  await Promise.resolve();
}

/** @param {number} id */
export function wrapped(id) {
  return runExternalJob(() => notify(id));
}
