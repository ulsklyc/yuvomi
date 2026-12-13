// The rule holds in server/routes/ and server/settings/ only: a service keeps German text, silent.
/** @param {string} message @returns {{ error: string }} */
export const failure = (message) => ({ error: 'Interner Fehler' });
