// The change numbers per area and account, for GET /dashboard/versions (#2994),
// in the way of the shopping list (v196): triggers, because tasks and events are
// written by routes, MCP, CalDAV, ICS and the other calendar syncs alike.
//
// ONE NUMBER PER ACCOUNT, NOT ONE PER HOUSEHOLD: a shared number would tell a
// member that somebody's private task or event was just written. A row moves
// only the numbers of the accounts that see it, before or after the write.
//
// THE VISIBILITY RULE IS COPIED HERE (authorize/rows/assignees.ts, tasks.ts and
// ics-subscriptions.ts): a trigger cannot call it, and a migration must not
// change when the rule does. A changed rule needs a migration that rebuilds these
// triggers (test:live-changes asks what moved whose number).
//
// AN UPDATE COUNTS ONLY WHEN A WATCHED COLUMN MOVED. Every sync run writes its
// mirrored rows back, mostly unchanged, and the outbound push stamps its own
// bookkeeping (outbound_dirty and the like, seen_on_server, the object URL of an event, the stored
// feed original); trg_*_updated_at adds a second UPDATE to every change. The object
// URL of a task is watched: it says which reminder list the task names (#3800). So is
// outbound_move_to: an event waiting to move is shown under its target (#3939). A new
// column that a screen shows needs a migration that rebuilds its trigger
// (test:live-changes lists the ones that may stay out).

export default {
  version: 307,
  description: 'change counters for tasks, calendar and rewards per account, fed by triggers, for live updates',
  up(db: import('../authorize/index.ts').Database) {
    type Row = 'OLD' | 'NEW';

    /** all / assignees / private of the task or event `x`, asked for account `u`. */
    const sees = (x: string, assignments: string, key: string) => `(${x}.visibility = 'all' OR ${x}.created_by = u.id
      OR (${x}.visibility = 'assignees' AND EXISTS (
        SELECT 1 FROM ${assignments} a WHERE a.${key} = ${x}.id AND a.user_id = u.id)))`;
    const seesTask = (x: string) => sees(x, 'task_assignments', 'task_id');
    /** A subtask is never more visible than its parent. */
    const seesParent = (x: string) => `(${x}.parent_task_id IS NULL OR EXISTS (
      SELECT 1 FROM tasks p WHERE p.id = ${x}.parent_task_id AND ${seesTask('p')}))`;
    const task = (x: string) => `(${seesTask(x)} AND ${seesParent(x)})`;
    /** An event of an unshared feed is only its owner's, assigned or not. */
    const seesFeed = (x: string) => `(${x}.external_source <> 'ics' OR EXISTS (SELECT 1 FROM ics_subscriptions s
      WHERE s.id = ${x}.subscription_id AND (s.shared = 1 OR s.created_by = u.id)))`;
    const event = (x: string) => `(${sees(x, 'event_assignments', 'event_id')} AND ${seesFeed(x)})`;

    /** For a row that hangs on a task: whoever sees that task. */
    const ofTask = (row: Row) => `EXISTS (SELECT 1 FROM tasks t WHERE t.id = ${row}.task_id AND ${task('t')})`;
    const ofEvent = (row: Row) => `EXISTS (SELECT 1 FROM calendar_events e WHERE e.id = ${row}.event_id AND ${event('e')})`;
    // Whoever is taken off an 'assignees' row no longer sees it, and has to learn that.
    const ofTaskAssignment = (row: Row) => `EXISTS (SELECT 1 FROM tasks t WHERE t.id = ${row}.task_id
      AND (${seesTask('t')} OR (t.visibility = 'assignees' AND u.id = ${row}.user_id)) AND ${seesParent('t')})`;
    const ofEventAssignment = (row: Row) => `(${ofEvent(row)} OR EXISTS (SELECT 1 FROM calendar_events e
      WHERE e.id = ${row}.event_id AND e.visibility = 'assignees' AND u.id = ${row}.user_id AND ${seesFeed('e')}))`;
    /** Points are listed for everyone; allowance money is between its owner and the admins. */
    const ofLedger = (row: Row) => `(${row}.unit <> 'money' OR u.id = ${row}.user_id OR u.role = 'admin')`;
    const ofFeed = (row: Row) => `(${row}.shared = 1 OR u.id = ${row}.created_by)`;
    /** Whoever sees an event shown under this synced calendar (SOURCE_CALENDAR_JOIN). */
    const ofSyncedCalendar = (row: Row) => `EXISTS (SELECT 1 FROM calendar_events e
      WHERE (e.calendar_ref_id = ${row}.id
        OR ${row}.external_id IN (e.outbound_move_to, e.target_google_calendar_id, e.target_caldav_calendar_url))
        AND ${event('e')})`;

    type Watch = {
      area: 'tasks' | 'calendar' | 'rewards';
      audience: (row: Row) => string;
      columns: string;
    };

    const WATCHED: Record<string, Watch> = {
      tasks: {
        area: 'tasks',
        audience: task,
        columns: `id title description category priority status due_date due_time assigned_to created_by
          is_recurring recurrence_rule parent_task_id created_at start_date external_uid external_source
          external_account_id external_object_url points visibility recurrence_origin_id recurrence_from_completion archived_at
          target_caldav_account_id target_caldav_list_url countdown locked recurrence_series_id sort_order
          rotation_mode rotation_last_user rotation_last_position external_rrule is_routine`,
      },
      task_assignments: { area: 'tasks', audience: ofTaskAssignment, columns: 'task_id user_id' },
      task_tags: { area: 'tasks', audience: ofTask, columns: 'task_id tag tag_key' },
      task_completions: {
        area: 'tasks',
        audience: ofTask,
        columns: 'id task_id series_id user_id completed_at done_by_user_id source',
      },
      reward_ledger: {
        area: 'rewards',
        audience: ofLedger,
        columns: `id user_id delta type reason task_id redemption_id created_by created_at series_id reverses_id
          unit allowance_date currency decay_days base_points`,
      },
      calendar_events: {
        area: 'calendar',
        audience: event,
        columns: `id title description start_datetime end_datetime all_day location color assigned_to created_by
          external_calendar_id external_source recurrence_rule subscription_id user_modified calendar_ref_id icon
          attachment_name attachment_mime attachment_size attachment_data target_caldav_account_id
          target_caldav_calendar_url created_at attachment_document_id target_google_calendar_id visibility tzid
          countdown target_outlook_account_id target_outlook_calendar_id color_modified recurrence_parent_id
          recurrence_id overridden_fields caldav_account_id local_calendar_id series_authored provider_status
          outbound_move_to`,
      },
      event_assignments: { area: 'calendar', audience: ofEventAssignment, columns: 'event_id user_id' },
      calendar_event_exceptions: { area: 'calendar', audience: ofEvent, columns: 'event_id exception_date created_at' },
      // Sharing a feed, or taking it back, shows or hides its events.
      ics_subscriptions: { area: 'calendar', audience: ofFeed, columns: 'name color shared created_by' },
      // An event takes its name and colour from its calendar. The household's own
      // calendars are listed for everyone.
      local_calendars: { area: 'calendar', audience: () => 'TRUE', columns: 'name color is_default' },
      external_calendars: { area: 'calendar', audience: ofSyncedCalendar, columns: 'source external_id name color' },
    };

    // No conflict clause: the one of the statement that fires the trigger would win.
    const bump = (area: string, audience: string) => `
      INSERT INTO live_change_counters (area, user_id) SELECT '${area}', u.id FROM users u
        WHERE ${audience} AND NOT EXISTS (
          SELECT 1 FROM live_change_counters c WHERE c.area = '${area}' AND c.user_id = u.id);
      UPDATE live_change_counters SET version = version + 1
        WHERE area = '${area}' AND user_id IN (SELECT u.id FROM users u WHERE ${audience});`;

    const triggers = Object.entries(WATCHED).map(([table, { area, audience, columns }]) => {
      const changed = columns.trim().split(/\s+/).map((column) => `NEW.${column} IS NOT OLD.${column}`).join(' OR ');
      // BEFORE DELETE: the assignments that say who saw the row are still there.
      return `
        CREATE TRIGGER trg_live_${table}_ai AFTER INSERT ON ${table} BEGIN ${bump(area, audience('NEW'))} END;
        CREATE TRIGGER trg_live_${table}_au AFTER UPDATE ON ${table} WHEN ${changed}
          BEGIN ${bump(area, `(${audience('OLD')} OR ${audience('NEW')})`)} END;
        CREATE TRIGGER trg_live_${table}_bd BEFORE DELETE ON ${table} BEGIN ${bump(area, audience('OLD'))} END;`;
    });

    db.exec(`
      CREATE TABLE live_change_counters (
        area    TEXT    NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        version INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (area, user_id)
      );
      ${triggers.join('\n')}
    `);
  },
};
