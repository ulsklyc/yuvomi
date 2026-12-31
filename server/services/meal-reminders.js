/**
 * What a moved meal does to its reminders (#1702).
 */
import { householdTimeZone, localToUTCPrecise, shiftDateKey, utcToWall } from '../utils/timezone.js';

/**
 * A meal moved to another day takes everyone's reminders with it: the same
 * number of days, at the same household wall-clock time (also across a clock
 * change). "Thaw the beef" the day before stays the day before.
 *
 * A time that is still ahead afterwards is a new reminder: a new row, so it is
 * not sent, not dismissed, has no delivery on record, and an open app that
 * showed the old one shows it again. A time now in the past keeps its row, so
 * nothing that already went out is sent a second time.
 *
 * @param {any} database
 * @param {number} mealId
 * @param {string} oldDate  YYYY-MM-DD
 * @param {string} newDate  YYYY-MM-DD
 * @param {number} [nowMs]
 */
export function moveMealReminders(database, mealId, oldDate, newDate, nowMs = Date.now()) {
  const days = Math.round((Date.parse(newDate) - Date.parse(oldDate)) / 86400000);
  if (!days) return;
  const zone = householdTimeZone(database);
  const rows = database.prepare(
    `SELECT id, remind_at, created_by, note FROM reminders WHERE entity_type = 'meal' AND entity_id = ?`,
  ).all(mealId);
  for (const row of rows) {
    const wall = utcToWall(`${row.remind_at}Z`, zone);
    if (!wall) continue;
    // The precise conversion, which reads a skipped hour like the dialog does.
    const next = localToUTCPrecise(`${shiftDateKey(wall.date, days)}T${wall.time}`, zone).slice(0, 19);
    if (Date.parse(`${next}Z`) <= nowMs) {
      database.prepare('UPDATE reminders SET remind_at = ? WHERE id = ?').run(next, row.id);
      continue;
    }
    database.prepare('DELETE FROM reminders WHERE id = ?').run(row.id);
    database.prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, note)
      VALUES ('meal', ?, ?, ?, ?)
    `).run(mealId, next, row.created_by, row.note);
  }
}
