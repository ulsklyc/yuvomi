/**
 * Modul: Job mit einer Verbindung (runDbJob, Strang 4S, S-E3)
 * Zweck: Der Einstieg fuer Jobs, die lesen, nach aussen warten und dann
 *        schreiben (Scheduler-Takt, Sync-Lauf, "jetzt synchronisieren"). Er
 *        prueft zuerst den Restore-Riegel (runExternalJob) und liest DANACH
 *        die Verbindung genau einmal; der Job bekommt sie als Parameter und
 *        reicht sie durch.
 *
 * Warum hier und nicht im Dienst: ein Dienst nimmt die Verbindung als ersten
 * Parameter (Lint DB-SINGLETON unter server/services/), gelesen wird sie am
 * Einstieg der Arbeitseinheit - bei einer Anfrage in der Route, bei einem Job
 * hier.
 *
 * Warum die Reihenfolge zaehlt: waehrend eines Restores ist die Verbindung zu,
 * und `db.get()` wirft (server/db/restore.ts setzt sie auf null). Laese der
 * Aufrufer sie VOR dem Riegel, wuerfe ein Takt mitten im Tausch, statt
 * auszusetzen. Nach dem Riegel ist sie dieselbe, die der Job bis zum Ende
 * benutzt: der Restore wartet laufende Jobs ab, bevor er tauscht.
 *
 * Abhängigkeiten: server/db.js, server/utils/restore-state.js
 */

import { get } from '../db.js';
import { runExternalJob } from './restore-state.js';

type Connection = ReturnType<typeof get>;

/**
 * Den Job `run` mit der Verbindung starten - oder, waehrend eines Restores,
 * nicht starten (dann liefert er SKIPPED_FOR_RESTORE).
 */
export function runDbJob<T>(run: (db: Connection) => T | Promise<T>) {
  return runExternalJob(() => run(get()));
}
