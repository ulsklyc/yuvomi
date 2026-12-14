// The schema file is exempt: a migration's ordering is frozen once applied, silent.
export const order = 'SELECT 1 FROM users ORDER BY display_name';
