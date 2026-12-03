// RRULE-LINE fixture (F16): every line marked `rrule-N` must be reported once, every other line
// must stay silent. An RRULE line goes through rruleValue()/rruleLine() (#761).
import { rruleValue, rruleLine } from './recurrence.js';
import * as rec from './recurrence.js';

/** @param {string} rule @param {(s: string) => string} f */
export function wrong(rule, f) {
  const a = `RRULE:${rule}`; // rrule-1
  const b = `DTSTART:x\nRRULE:${f(rule)}`; // rrule-2
  return [a, b];
}

/** @param {string} rule @param {(s: string) => string} f */
export function right(rule, f) {
  return [
    `RRULE:${rruleValue(rule)}`,
    `RRULE:${f(rruleValue(rule))}`,
    `RRULE:${rec.rruleValue(rule)}`,
    `${rruleLine(rule)}`,
    `RRULE:FREQ=YEARLY;BYMONTH=${f(rule)}`,
    'RRULE:' + rule, // concatenation: blind by design, see the generator
  ];
}
