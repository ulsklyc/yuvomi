// HOUSEHOLD-ZONE fixture (F16): every line marked `zone-N` must be reported once, every other
// line must stay silent. The household zone is householdTimeZone(db) / todayKey(db).
import * as tz from '../utils/timezone.js';
import { serverTimeZone, householdTimeZone, todayKey } from '../utils/timezone.js';

/** @param {any} db */
export function wrong(db) {
  const a = serverTimeZone(); // zone-1
  const b = tz.serverTimeZone(); // zone-2
  const c = householdTimeZone(null); // zone-3
  const d = todayKey(null, 1); // zone-4
  const e = tz.todayKey(null); // zone-5
  const f = 'Europe/Berlin'; // zone-6
  const g = "America/New_York"; // zone-7
  const h = new Date().toISOString().slice(0, 7); // zone-8
  return [a, b, c, d, e, f, g, h, db];
}

/** A null as a default parameter keeps a pure export callable without a connection. */
export function dueField(date = '', zone = householdTimeZone(null), day = todayKey(null)) {
  // serverTimeZone() and 'Europe/Berlin' in a comment stay silent.
  return [date, zone, day, 'UTC', 'Europe', 'serverTimeZone()'];
}

/** @param {any} db */
export function right(db) {
  const month = new Date(Date.UTC(2026, 0, 1)).toISOString().slice(0, 7);
  return [householdTimeZone(db), todayKey(db), month, new Date().toISOString().slice(0, 4)];
}
