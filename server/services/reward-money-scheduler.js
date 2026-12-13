/**
 * Modul: Taschengeld-Lauf (#1734)
 * Zweck: Bucht die faelligen Gutschriften nach Plan - kurz nach dem Start und
 *        danach stuendlich.
 * Abhängigkeiten: server/utils/db-job.ts, services/reward-money.js.
 *
 * KURZ NACH DEM START, NICHT ERST NACH EINER STUNDE: der Fall, fuer den der
 * Lauf nachbucht, ist der Server, der aus war. Wer ihn morgens einschaltet,
 * soll die Gutschrift nicht erst eine Stunde spaeter sehen.
 */

import { runDbJob } from '../utils/db-job.ts';
import { createLogger } from '../logger.js';
import { creditDueAllowances } from './reward-money.js';

const log = createLogger('RewardMoneyScheduler');

/** @param {ReturnType<typeof import('../db.js').get>} database - die Verbindung des Laufs, einmal gelesen in runDbJob (S-E3) */
function creditRun(database) {
  const result = creditDueAllowances(database, {
    onError: (plan, err) => log.error(`Allowance plan ${plan.id} failed:`, err),
  });
  if (result.credited || result.paused || result.failed) {
    log.info(`Pocket money: ${result.credited} credited, ${result.paused} paused, ${result.failed} failed.`);
  }
  return result;
}

/**
 * Ein Takt. Rein lokal und ohne await, aber waehrend eines Restores gesperrt:
 * runDbJob laesst den Lauf aus statt am Riegel zu scheitern, der naechste holt
 * nach. Der Timer hat kein eigenes catch: ein Fehler, auch beim Lesen der
 * Verbindung, wird hier geloggt, und der Takt liefert null.
 */
export function runDueAllowances() {
  return runDbJob(creditRun).catch((err) => {
    log.error('Pocket money credit run failed:', err);
    return null;
  });
}

export function startRewardMoneyScheduler() {
  setTimeout(runDueAllowances, 15_000).unref();
  setInterval(runDueAllowances, 60 * 60 * 1000).unref();
}
