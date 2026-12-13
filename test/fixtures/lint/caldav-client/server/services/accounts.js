// CALDAV-CLIENT fixture (F16): every line marked `client-N` must be reported once, every other
// line must stay silent. Only server/utils/caldav-client.js builds a CalDAV client.
/** @param {any} server */
export function wrong(server) {
  const a = { serverUrl: server, defaultAccountType: 'caldav' }; // client-1
  const b = { 'defaultAccountType': 'caldav', serverUrl: server }; // client-2
  const c = { defaultAccountType: 'carddav', serverUrl: server };
  return [a, b, c];
}
