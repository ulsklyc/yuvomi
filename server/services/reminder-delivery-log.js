/**
 * Module: reminder delivery log
 * Purpose: The delivery log (`notification_deliveries`) is kept per reminder row, and a
 *          target once marked `sent` or `skipped` is never sent again. Whoever moves a
 *          row's `remind_at` in place to a time still ahead calls this, or the new time
 *          stays silent. No imports: the sender's module pulls in half the services.
 */

/**
 * A delivery that is being sent right now loses its row too: its later note hits
 * nothing, because the ids are AUTOINCREMENT and never handed out again.
 *
 * @param {any} database
 * @param {number} reminderId
 */
export function forgetReminderDeliveries(database, reminderId) {
  database.prepare('DELETE FROM notification_deliveries WHERE reminder_id = ?').run(reminderId);
}
