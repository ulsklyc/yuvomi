// FLOATING-JOB fixture (F16): every line marked `job-N` must be reported once, every other line
// must stay silent. A promise left running after the response goes through runExternalJob().
import { notify, tick, wrapped } from '../services/notify.js';
import { runExternalJob } from '../utils/restore-state.js';

const log = console;

/** @param {any} res */
export function wrong(res) {
  res.json({});
  notify(1).catch(log.error); // job-1
  notify(2); // job-2
  setInterval(tick, 1000); // job-3
  setTimeout(async () => { await notify(3); }, 10); // job-4
}

/** @param {any} res */
export async function right(res) {
  res.json({});
  // Consumed: awaited, returned, assigned, an argument.
  await notify(4);
  const kept = notify(5).catch(log.error);
  await Promise.all([notify(6).catch(() => null)]);
  // A job: runExternalJob at the head, or the proven wrapper.
  runExternalJob(() => notify(7)).catch(log.error);
  wrapped(8).catch(log.error);
  setInterval(() => runExternalJob(tick).catch(log.error), 1000);
  // Dead: a comment or a string.
  // notify(9).catch(log.error);
  log.info('notify(10).catch(log.error)');
  return kept;
}
