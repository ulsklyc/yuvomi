// CALDAV-WRAP fixture (F16): every line marked `wrap-N` must be reported once, every other line
// must stay silent. createCalDAVClient() hands its client through the object URL filter.
/** @param {any} tsdav */
export async function createCalDAVClient(tsdav) { // wrap-1
  return { client: tsdav, defaultAccountType: 'caldav' };
}

/** @param {any} client */
export function withCalendarObjectUrlFilter(client) { return client; }
