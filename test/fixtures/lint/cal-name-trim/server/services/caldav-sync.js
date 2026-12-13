// CAL-NAME-TRIM fixture (F16): every line marked `name-N` must be reported once, every other
// line must stay silent. A collection name is read through calendarDisplayName().
/** @param {any} cal */
export function wrong(cal) {
  const a = cal.displayName || 'Untitled'; // name-1
  const b = cal?.displayName || 'Untitled'; // name-2
  return [a, b];
}

/** @param {any} cal */
export function right(cal) {
  return [
    calendarDisplayName(cal),
    cal.displayName ?? 'Untitled',
    cal.name || 'Untitled',
    // cal.displayName || 'Untitled' in a comment stays silent.
  ];
}

/** @param {any} cal */
function calendarDisplayName(cal) { return (cal.displayName ?? '').trim(); }
