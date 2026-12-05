// CAL-COLOR-OWN fixture (F16): every line marked `own-N` must be reported once, every other
// line must stay silent. The inherited calendar colour does not go into calendar_events.color.
const DEFAULT_COLOR = '#3949ab';

/** @param {any} ev @param {any} cal @param {any} calColor */
export function wrong(ev, cal, calColor) {
  return [
    ev.color || calColor, // own-1
    ev.color || cal.calendarColor, // own-2
    ev.color || DEFAULT_COLOR, // own-3
  ];
}

/** @param {any} ev @param {any} cal @param {any} calColor @param {any} fallbackColor */
export function right(ev, cal, calColor, fallbackColor) {
  return [
    // The colour a person chose for one import: silent.
    ev.color || fallbackColor,
    ev.color || null,
    ev.title || calColor,
    // Another operator: silent.
    ev.color ?? calColor,
  ];
}
