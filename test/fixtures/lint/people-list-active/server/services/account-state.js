// PEOPLE-LIST-ACTIVE fixture (F16): the home of the active check, imported by the lists and itself
// silent.
/** @param {string} alias @returns {string} */
export const activeAccountSql = (alias) => `${alias}.is_active = 1`;
