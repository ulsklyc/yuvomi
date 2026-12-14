// PEOPLE-LIST-ACTIVE fixture (F16): the home of the predicate, imported by the lists and itself
// silent.
/** @param {string} alias @returns {string} */
export const householdMemberSql = (alias) => `${alias}.is_household_member = 1`;
