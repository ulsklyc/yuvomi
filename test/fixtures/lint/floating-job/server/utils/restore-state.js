// FLOATING-JOB fixture (F16): the job wrapper the restore waits for. Its own body returns the
// promise it starts, so nothing here floats.
/** @param {() => Promise<unknown>} fn */
export function runExternalJob(fn) {
  return Promise.resolve().then(fn);
}
