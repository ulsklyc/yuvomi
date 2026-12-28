// Five more tables that open pages show (#3940, #3944, #3946, #3982), told through the
// counters of migration 307: a member's name, colour and picture, the order of a rotating
// task (which also passes over a member who left), a request for a reward or for money,
// the rewards on offer and who takes part. Its triggers stay as they are.
//
// THE RULES ARE COPIED from migration 307, as it copied them from authorize/ and
// moneyVisibleSql(): a migration must not change when another file does. A changed rule
// needs a migration that rebuilds the triggers here as well (test:live-changes asks
// what moved whose number).

export default {
  version: 311,
  description: 'change counters: members, rotation order, reward requests, catalogue and participants move the numbers for live updates',
  up(db: import('../authorize/index.ts').Database) {
    type Row = 'OLD' | 'NEW';

    /** A paired display reads as the wall (authorize/rows/reader.ts): only what everyone sees. */
    const person = 'NOT EXISTS (SELECT 1 FROM display_accounts d WHERE d.user_id = u.id)';
    const seesTask = (x: string) => `(${x}.visibility = 'all' OR ((${x}.created_by = u.id
      OR (${x}.visibility = 'assignees' AND EXISTS (
        SELECT 1 FROM task_assignments a WHERE a.task_id = ${x}.id AND a.user_id = u.id))) AND ${person}))`;
    const touched = (id: string) => `EXISTS (SELECT 1 FROM live_change_touched n WHERE n.area = 'tasks' AND n.row_id = ${id})`;
    /** A subtask is never more visible than its parent; a noted parent was counted before. */
    const task = (x: string) => `(${seesTask(x)} AND (${x}.parent_task_id IS NULL
      OR (NOT ${touched(`${x}.parent_task_id`)} AND EXISTS (
        SELECT 1 FROM tasks p WHERE p.id = ${x}.parent_task_id AND ${seesTask('p')}))))`;

    // No conflict clause: the one of the statement that fires the trigger would win.
    const bump = (area: string, audience: string) => `
      INSERT INTO live_change_counters (area, user_id) SELECT '${area}', u.id FROM users u
        WHERE ${audience} AND NOT EXISTS (
          SELECT 1 FROM live_change_counters c WHERE c.area = '${area}' AND c.user_id = u.id);
      UPDATE live_change_counters SET version = version + 1
        WHERE area = '${area}' AND user_id IN (SELECT u.id FROM users u WHERE ${audience});`;

    /** Counts for whoever sees the task until now, and notes it for those who see it afterwards. */
    const noteTask = (row: Row) => {
      const id = `${row}.task_id`;
      return `
        ${bump('tasks', `(NOT ${touched(id)} AND EXISTS (SELECT 1 FROM tasks x WHERE x.id = ${id} AND ${task('x')}))`)}
        INSERT INTO live_change_touched (area, row_id) SELECT 'tasks', ${id} WHERE NOT ${touched(id)};`;
    };

    /** A waiting reward is counted for everyone in the module; money is between its owner and the admins, never on a display. */
    const ofRequest = (row: Row) => `(${row}.kind = 'reward' OR ((u.id = ${row}.user_id OR u.role = 'admin') AND ${person}))`;

    /** A reward that is switched off stands only in the list of the admins (GET /rewards/catalog?all=1). */
    const ofReward = (row: Row) => `(${row}.is_active = 1 OR (u.role = 'admin' AND ${person}))`;
    /** A member who takes part stands in the ranking for everyone; an enrolment that is switched off stands nowhere. */
    const ofParticipant = (row: Row) => `${row}.enabled = 1`;

    const changed = (columns: string) => columns.trim().split(/\s+/).map((column) => `NEW.${column} IS NOT OLD.${column}`).join(' OR ');
    const trigger = (name: string, when: string, body: string) => `
      DROP TRIGGER IF EXISTS trg_live_${name};
      CREATE TRIGGER trg_live_${name} ${when} BEGIN ${body} END;`;

    db.exec([
      // The table is written for many reasons (password, role, feed tokens); names and
      // pictures stand on every task, event and reward, for everyone. A member who leaves
      // is passed over in a rotation and drops out of the rewards. A new account is
      // not told (one made with a picture still counts once: migration 251 writes the
      // key after it), and a deleted one takes its rows along through their own triggers.
      trigger('users_au', `AFTER UPDATE ON users WHEN ${changed('display_name avatar_color avatar_key deactivated_at')}`,
        ['tasks', 'calendar', 'rewards'].map((area) => bump(area, 'TRUE')).join('')),

      // In the way of task_tags.
      trigger('task_rotation_pool_ai', 'AFTER INSERT ON task_rotation_pool', noteTask('NEW')),
      trigger('task_rotation_pool_au', `BEFORE UPDATE ON task_rotation_pool WHEN ${changed('task_id user_id position')}`,
        noteTask('OLD') + noteTask('NEW')),
      trigger('task_rotation_pool_bd', 'BEFORE DELETE ON task_rotation_pool', noteTask('OLD')),

      // Not catalog_id: it goes empty when its reward is removed, which the catalogue tells;
      // the request keeps the name and icon it was made with.
      trigger('reward_redemptions_ai', 'AFTER INSERT ON reward_redemptions', bump('rewards', ofRequest('NEW'))),
      trigger('reward_redemptions_au', `AFTER UPDATE ON reward_redemptions WHEN ${changed(`id user_id reward_name
        reward_icon cost status note requested_by decided_by decided_at created_at decision_reason kind currency`)}`,
        bump('rewards', `(${ofRequest('OLD')} OR ${ofRequest('NEW')})`)),
      trigger('reward_redemptions_bd', 'BEFORE DELETE ON reward_redemptions', bump('rewards', ofRequest('OLD'))),

      trigger('reward_catalog_ai', 'AFTER INSERT ON reward_catalog', bump('rewards', ofReward('NEW'))),
      trigger('reward_catalog_au', `AFTER UPDATE ON reward_catalog WHEN ${changed('id name cost icon description is_active sort_order quantity')}`,
        bump('rewards', `(${ofReward('OLD')} OR ${ofReward('NEW')})`)),
      trigger('reward_catalog_bd', 'BEFORE DELETE ON reward_catalog', bump('rewards', ofReward('OLD'))),

      trigger('reward_participants_ai', 'AFTER INSERT ON reward_participants', bump('rewards', ofParticipant('NEW'))),
      trigger('reward_participants_au', `AFTER UPDATE ON reward_participants WHEN ${changed('user_id enabled goal_catalog_id')}`,
        bump('rewards', `(${ofParticipant('OLD')} OR ${ofParticipant('NEW')})`)),
      trigger('reward_participants_bd', 'BEFORE DELETE ON reward_participants', bump('rewards', ofParticipant('OLD'))),
    ].join('\n'));
  },
};
