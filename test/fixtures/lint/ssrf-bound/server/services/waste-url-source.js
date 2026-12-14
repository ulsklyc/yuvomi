// Import and call: silent.
import { createGuardedLookup } from '../utils/ssrf.js';
/** @param {string} url */
export const get = (url) => fetch(url, /** @type {any} */ ({ lookup: createGuardedLookup() }));
