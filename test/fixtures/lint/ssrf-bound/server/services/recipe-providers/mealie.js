// The import of ssrf.js stands, but nothing calls isBlockedAddress or createGuardedLookup. // ssrf-1
import { isBlockedAddress } from '../../utils/ssrf.js';
/** @param {string} url */
export const get = (url) => [fetch(url), isBlockedAddress];
