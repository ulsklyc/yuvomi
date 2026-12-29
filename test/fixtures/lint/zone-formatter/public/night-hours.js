// Runs before every module: ZONE-FORMATTER is off here, BROWSER-CLOCK is not.
export const hourIn = (/** @type {string} */ zone) => new Intl.DateTimeFormat('en-US', { timeZone: zone });
