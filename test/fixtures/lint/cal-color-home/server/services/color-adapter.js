// CAL-COLOR-HOME fixture (F16): every line marked `color-N` must be reported once, every other
// line must stay silent. normalizeCalColor() lives once, in server/utils/calendar-meta.js.
import { normalizeCalColor } from '../utils/calendar-meta.js';

/** @param {any} cal */
export function colorOf(cal) {
  return [normalizeCalColor(cal.color), typeof normalizeCalColor];
}
