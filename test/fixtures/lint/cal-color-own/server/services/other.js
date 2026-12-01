// The rule is on in the four services that import events only: the same fallback here stays
// silent.
/** @param {any} ev @param {any} calColor */
export function otherColor(ev, calColor) { return ev.color || calColor; }
