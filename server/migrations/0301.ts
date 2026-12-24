export default {
    version: 301,
    description: 'tasks: routines, a kind of task with its own tab, out of the calendar (#1713)',
    // A routine is a choice on the task. It repeats like any recurring task
    // (server/services/routines.ts holds what is different about it). The index
    // serves the one question asked on every request: which routines are behind.
    up: `
      ALTER TABLE tasks ADD COLUMN is_routine INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_tasks_routine_due ON tasks(due_date) WHERE is_routine = 1;
    `,
  };
