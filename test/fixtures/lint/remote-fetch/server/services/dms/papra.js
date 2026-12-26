// The document adapters: the global fetch() by its name and through global.
/** @param {string} url */
export const get = (url) => fetch(url); // remote-1
/** @param {string} url */
export const other = (url) => global['fetch'](url); // remote-2
/** @param {string} url @param {any} send */
export const good = (url, send) => send(url);
