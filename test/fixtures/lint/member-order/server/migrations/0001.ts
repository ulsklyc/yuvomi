// A migration's ordering is frozen once applied (SCHEMA_HOME): silent.
export const sql = 'SELECT 1 FROM users ORDER BY display_name';
