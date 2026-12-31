/**
 * Modul: Push-Scheduler
 * Zweck: Kompatibilitaets-Scheduler fuer faellige Reminder-Notifications.
 *        Im selben Takt danach die persoenliche Tagesuebersicht (#3798).
 * Abhängigkeiten: server/services/notifications.js, server/services/daily-summary.ts
 */
import { runDbJob } from '../utils/db-job.ts';
import { createLogger } from '../logger.js';
import { processDueNotifications } from './notifications.js';
import { processDailySummaries } from './daily-summary.ts';

const log = createLogger('PushScheduler');

/**
 * @param {any} database - the connection of the run, read once at its entry (S-E3)
 * @param {Parameters<typeof processDueNotifications>[1]} [options]
 */
export async function processDuePushes(database, options = {}) {
  const result = await processDueNotifications(database, options);
  return { ...result, pushed: result.sent + result.skipped };
}

/**
 * Ein Takt: Restore-Riegel pruefen, dann die Verbindung einmal lesen (S-E3).
 * @param {Parameters<typeof processDueNotifications>[1]} [options]
 */
export function runDuePushes(options) {
  return runDbJob(async (database) => {
    try {
      return await processDuePushes(database, options);
    } finally {
      // Its own failure: neither run takes the other one down.
      await processDailySummaries(database, /** @type {any} */ (options))
        .catch((err) => log.error('Daily summary run failed:', err?.message || err));
    }
  });
}

/** @param {{ job?: () => Promise<unknown> }} [opts] - `job` is for tests. */
export function startScheduler({ job = runDuePushes } = {}) {
  // Versendet nach aussen und vermerkt es danach: waehrend eines Restores
  // beginnt kein Lauf, ein laufender wird abgewartet (Codex-Befund in #1431).
  // Ein Lauf zur Zeit (#2942): dauert einer laenger als das Intervall (ein
  // langsamer Push-Dienst oder Kanal), laesst der naechste Tick ihn zu Ende
  // laufen, statt dieselben Zustellungen noch einmal anzufangen.
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    new Promise((resolve) => { resolve(job()); })
      .catch((err) => log.error('Push scheduler run failed:', err?.message || err))
      .finally(() => { running = false; });
  };
  setTimeout(run, 10_000).unref();
  setInterval(run, 60_000).unref();
  log.info('Push scheduler active (every 60s).');
}
