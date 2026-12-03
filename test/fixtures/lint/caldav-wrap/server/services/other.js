// The rule is not on here: a correct createCalDAVClient() in a service stays silent.
/** @param {any} tsdav */
export function createCalDAVClient(tsdav) {
  return withCalendarObjectUrlFilter({ client: tsdav });
}

/** @param {any} client */
function withCalendarObjectUrlFilter(client) { return client; }
