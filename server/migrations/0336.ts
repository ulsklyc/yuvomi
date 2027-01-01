export default {
    version: 336,
    description: 'reminders: default reminder for tasks - its own rows and the removals (#1036)',
    // `from_default` marks a row the app keeps from the default setting. A row a
    // person writes by hand has 0 and is never moved or removed by the default.
    // `task_reminder_optouts` holds "this person removed the reminder of this
    // task", which no row can say once it is deleted.
    up: `
      ALTER TABLE reminders ADD COLUMN from_default INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE IF NOT EXISTS task_reminder_optouts (
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (task_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_task_reminder_optouts_user ON task_reminder_optouts(user_id);
    `,
  };
