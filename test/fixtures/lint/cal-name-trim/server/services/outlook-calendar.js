// The rule is not on here: outlook-calendar.js reads a Graph profile, not a collection.
/** @param {any} profile */
export function title(profile) { return profile.displayName || 'Outlook'; }
