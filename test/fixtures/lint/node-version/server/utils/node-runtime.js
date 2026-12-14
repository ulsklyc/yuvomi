// NODE-VERSION fixture (F16): every line marked `version-N` must be reported once, every other
// line must stay silent. The runtime gate reads the supported versions from package.json engines.
/** @param {string} version */
export function wrong(version) {
  const a = version === '22.14.0'; // version-1
  const b = `Node ${version} or 22.12.0`; // version-2
  // 22.12.0 in a comment stays silent.
  const c = '22.14';
  const d = 22.14;
  return [a, b, c, d];
}
