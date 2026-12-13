// The home of the order: the column list behind memberOrderSql() stays silent.
/** @param {string} alias @returns {string} */
export const memberOrderSql = (alias) => `${alias}.member_order, ${alias}.display_name`;
