// SYNC-WIRING fixture (F16): runSync() calls every sync service. Here holidays.sync() is
// missing, so the function is reported on its first line (one finding per missing service).
/** @type {any} */
const googleCalendar = {};
/** @type {any} */
const appleCalendar = {};
/** @type {any} */
const icsSubscription = {};
/** @type {any} */
const caldavReminders = {};
/** @type {any} */
const carddavSync = {};
/** @type {any} */
const caldavSync = {};
/** @type {any} */
const holidays = {};

async function runSync() { // wiring-1
  googleCalendar.sync().catch(() => {});
  appleCalendar.sync().catch(() => {});
  icsSubscription.sync().catch(() => {});
  caldavReminders.sync().catch(() => {});
  carddavSync.sync().catch(() => {});
  caldavSync.sync().catch(() => {});
  // holidays.sync() in a comment does not count.
  holidays.status();
}

// Another function that calls everything stays silent.
function other() { return [caldavSync.sync(), holidays.sync()]; }
export { runSync, other };
