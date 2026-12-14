// The rule is not on here: the same regex in another service stays silent.
/** @param {string} path */
export const strip = (path) => path.replace(/\/+$/, '');
