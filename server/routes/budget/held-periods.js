/**
 * Zeitraeume, die eine Zahlung einer Serie schon abdeckt (`covers_until`, #3489):
 * darin legt ein neuer Rhythmus nichts an, solange es die Zahlung gibt.
 *
 * Je Serie einmal gelesen und dann im Speicher gefragt. Als Bedingung in der
 * Abfrage je Tag las sie jedes Mal alle frueheren Buchungen der Serie, und das
 * Einfrieren einer langen Wochenserie hielt den Server viele Sekunden an.
 * Nur fuer einen Durchgang: wer `covers_until` schreibt, fragt danach neu.
 * @param {any} database
 * @returns {(parentId: number, date: string) => boolean}
 */
export function heldPeriods(database) {
  const stmt = database.prepare(`
    SELECT COALESCE(due_date, date) AS due, covers_until AS until FROM budget_entries
     WHERE recurrence_parent_id = ? AND covers_until IS NOT NULL ORDER BY due
  `);
  /** @type {Map<number, { due: string, until: string }[]>} */
  const bySeries = new Map();
  return (parentId, date) => {
    let periods = bySeries.get(parentId);
    if (!periods) {
      // `until` ist das spaeteste Ende bis hierher: dann genuegt ein Eintrag je Frage.
      let latest = '';
      periods = stmt.all(parentId).map((/** @type {{ due: string, until: string }} */ row) => {
        if (row.until > latest) latest = row.until;
        return { due: row.due, until: latest };
      });
      bySeries.set(parentId, /** @type {{ due: string, until: string }[]} */ (periods));
    }
    const list = /** @type {{ due: string, until: string }[]} */ (periods);
    // Der letzte Zeitraum, der vor `date` beginnt.
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid].due < date) low = mid + 1; else high = mid;
    }
    return low > 0 && list[low - 1].until > date;
  };
}
