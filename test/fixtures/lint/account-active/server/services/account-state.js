// The home of the rule: the column is named here and stays silent.
/** @param {string} alias @returns {string} */
export function activeAccountSql(alias) { return `${alias}.deactivated_at IS NULL`; }
