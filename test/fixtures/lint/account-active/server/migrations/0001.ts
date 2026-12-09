// A migration's SQL is frozen once applied (SCHEMA_HOME): silent.
export const sql = 'SELECT deactivated_at FROM users';
