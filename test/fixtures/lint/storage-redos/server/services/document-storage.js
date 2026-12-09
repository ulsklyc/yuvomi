// STORAGE-REDOS fixture (F16): every line marked `redos-N` must be reported once, every other
// line must stay silent. A regex that strips a trailing run backtracks quadratically.
/** @param {string} path */
export function wrong(path) {
  const a = path.replace(/\/+$/, ''); // redos-1
  const b = path.replace(/-+$/g, ''); // redos-2
  return [a, b];
}

// The module fetches stored URLs, so SSRF-BOUND holds here as well: import and call.
import { isBlockedAddress } from '../utils/ssrf.js';

/** @param {string} slug */
export function right(slug) {
  isBlockedAddress(slug);
  return [
    slug.replace(/^-|-$/g, ''),
    slug.replace(/\/+/g, '/'),
    slug.replace('-+$', ''),
    // /\/+$/ in a comment stays silent.
  ];
}
