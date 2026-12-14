// The second home of the rule: the column here stays silent.
/** @param {any} row @returns {boolean} */
export const wasRemoved = (row) => row.deactivated_at != null;
