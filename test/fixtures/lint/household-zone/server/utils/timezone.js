// The home of the zone rules: the fallback lives here and stays silent.
export function serverTimeZone() { return process.env.TZ || 'Europe/Berlin'; }
/** @param {any} db */
export function householdTimeZone(db) { return db ? 'x' : serverTimeZone(); }
/** @param {any} db @param {any} [from] */
export function todayKey(db, from) { return [householdTimeZone(null), db, from].join(); }
