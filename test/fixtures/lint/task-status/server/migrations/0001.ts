// TASK-STATUS fixture (F16): a migration is frozen and books no history, the rule is off here.
export const up = "UPDATE tasks SET status = 'done' WHERE status = 'closed'";
