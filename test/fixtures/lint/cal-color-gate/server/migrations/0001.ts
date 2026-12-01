// A migration's statement is frozen once applied (SCHEMA_HOME): the wrong gate stays silent.
export const sql = 'UPDATE calendar_events SET color = CASE WHEN user_modified = 0 THEN ? ELSE color END WHERE id = ?';
