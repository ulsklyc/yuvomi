// SSRF-BOUND fixture (F16): every line marked `ssrf-N` must be reported once, every other line must stay silent. A module that fetches a stored URL imports server/utils/ssrf.js and checks the address. Here the import is missing. // ssrf-1
/** @param {string} url @param {any} isBlockedAddress */
export async function fetchAvatar(url, isBlockedAddress) {
  if (isBlockedAddress(url)) return null;
  return fetch(url);
}
