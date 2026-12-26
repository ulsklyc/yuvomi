// Only ZONE-FORMATTER is off here.
export const hourIn = (/** @type {string} */ zone) => new Intl.DateTimeFormat('en-US', { timeZone: zone });
export const year = () => new Date().getFullYear(); // clock-13
