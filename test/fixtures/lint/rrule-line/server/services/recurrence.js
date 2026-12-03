// The home of the rule: the prefix is written here and stays silent.
/** @param {string} rule */
export function rruleValue(rule) { return rule.replace(/^RRULE:/, ''); }
/** @param {string} rule */
export function rruleLine(rule) { return `RRULE:${rule.replace(/^RRULE:/, '')}`; }
