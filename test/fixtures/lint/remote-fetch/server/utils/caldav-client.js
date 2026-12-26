// REMOTE-FETCH fixture: every line marked `remote-N` must be reported once, every other line must stay silent.
export const read = () => globalThis.fetch; // remote-1
/** @param {any} make @param {any} client */
export function pass(make, client) {
  const { fetch } = make(client);
  return { fetch, call: client.fetch('x') };
}
