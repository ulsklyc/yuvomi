// Household routine areas (#2400): a flat ordered list of areas a routine can
// belong to, independent of `tasks.category`. Deleting an area sets `area_id`
// to NULL on its tasks instead of blocking or deleting the tasks.
//
// `trg_live_tasks_au` is rebuilt from migration 307 so changing `area_id`
// advances the tasks live-update counter, also when deleting an area clears it
// (the SET NULL action of the foreign key fires the trigger). Its visibility rules
// are copied verbatim because a migration must not change when authorize/ does.

export default {
  version: 336,
  description: 'tasks: household routine areas table and nullable tasks.area_id (#2400)',
  up(db: import('../authorize/index.ts').Database) {
    const person = 'NOT EXISTS (SELECT 1 FROM display_accounts d WHERE d.user_id = u.id)';
    const seesTask = (x: string) => `(${x}.visibility = 'all' OR ((${x}.created_by = u.id
      OR (${x}.visibility = 'assignees' AND EXISTS (
        SELECT 1 FROM task_assignments a WHERE a.task_id = ${x}.id AND a.user_id = u.id))) AND ${person}))`;
    const touched = (id: string) => `EXISTS (SELECT 1 FROM live_change_touched n WHERE n.area = 'tasks' AND n.row_id = ${id})`;
    const seesParent = (x: string) => `(${x}.parent_task_id IS NULL OR (NOT ${touched(`${x}.parent_task_id`)} AND EXISTS (
      SELECT 1 FROM tasks p WHERE p.id = ${x}.parent_task_id AND ${seesTask('p')})))`;
    const task = (x: string) => `(${seesTask(x)} AND ${seesParent(x)})`;

    const bump = (area: string, audience: string) => `
      INSERT INTO live_change_counters (area, user_id) SELECT '${area}', u.id FROM users u
        WHERE ${audience} AND NOT EXISTS (
          SELECT 1 FROM live_change_counters c WHERE c.area = '${area}' AND c.user_id = u.id);
      UPDATE live_change_counters SET version = version + 1
        WHERE area = '${area}' AND user_id IN (SELECT u.id FROM users u WHERE ${audience});`;

    const note = (id: string, readers: string) => `
      ${bump('tasks', `(NOT ${touched(id)} AND ${readers})`)}
      INSERT INTO live_change_touched (area, row_id) SELECT 'tasks', ${id} WHERE NOT ${touched(id)};`;

    const watchedColumns = `id title description category priority status due_date due_time assigned_to created_by
      is_recurring recurrence_rule parent_task_id created_at start_date external_uid external_source
      external_account_id external_object_url points visibility recurrence_origin_id recurrence_from_completion archived_at
      target_caldav_account_id target_caldav_list_url countdown locked recurrence_series_id sort_order
      rotation_mode rotation_last_user rotation_last_position external_rrule is_routine area_id`;
    const changed = watchedColumns.trim().split(/\s+/).map((col) => `NEW.${col} IS NOT OLD.${col}`).join(' OR ');

    db.exec(`
      CREATE TABLE routine_areas (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT    NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT    NOT NULL DEFAULT (datetime('now'))
      );

      ALTER TABLE tasks ADD COLUMN area_id INTEGER REFERENCES routine_areas(id) ON DELETE SET NULL;
      CREATE INDEX idx_tasks_area_id ON tasks(area_id) WHERE area_id IS NOT NULL;

      DROP TRIGGER IF EXISTS trg_live_tasks_au;
      CREATE TRIGGER trg_live_tasks_au AFTER UPDATE ON tasks WHEN ${changed} BEGIN
        ${note('OLD.id', task('OLD'))}
      END;
    `);
  },
};
