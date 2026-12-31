// The change numbers per area and account, for GET /dashboard/versions (#2994),
// in the way of the shopping list (v196): triggers, because tasks and events are
// written by routes, MCP, CalDAV, ICS and the other calendar syncs alike.
//
// ONE NUMBER PER ACCOUNT, NOT ONE PER HOUSEHOLD: a shared number would tell a
// member that somebody's private task or event was just written. A row moves
// only the numbers of the accounts that see it, before or after the write.
//
// WHO SEES IT AFTERWARDS IS NOT ASKED HERE. A route writes the visibility and the
// people of a task or event one after the other, and between the two the row can be
// open to somebody who sees it neither before nor after. So the first write to a row
// counts for those who saw it until then and notes the row in `live_change_touched`;
// services/live-versions.ts counts for those who see it now, on committed rows, when
// a number is read, and empties the notes.
//
// THE VISIBILITY RULE IS COPIED HERE (authorize/rows/assignees.ts, tasks.ts,
// ics-subscriptions.ts and reader.ts): a trigger cannot call it, and a migration must not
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

    /** A paired display reads as the wall (authorize/rows/reader.ts): only what everyone sees. */
    const person = 'NOT EXISTS (SELECT 1 FROM display_accounts d WHERE d.user_id = u.id)';
    /**
     * all / assignees / private of the task or event `x`, asked for account `u`.
     * `but`: an assignment that was not there before this write.
     */
    const sees = (x: string, assignments: string, key: string, but: string) => `(${x}.visibility = 'all' OR ((${x}.created_by = u.id
      OR (${x}.visibility = 'assignees' AND EXISTS (
        SELECT 1 FROM ${assignments} a WHERE a.${key} = ${x}.id AND a.user_id = u.id${but}))) AND ${person}))`;
    const seesTask = (x: string, but = '') => sees(x, 'task_assignments', 'task_id', but);
    const touched = (area: string, id: string) => `EXISTS (SELECT 1 FROM live_change_touched n WHERE n.area = '${area}' AND n.row_id = ${id})`;
    /**
     * A subtask is never more visible than its parent. A parent that is noted may be
     * half written, and whoever saw it before was counted then.
     */
    const seesParent = (x: string) => `(${x}.parent_task_id IS NULL OR (NOT ${touched('tasks', `${x}.parent_task_id`)} AND EXISTS (
      SELECT 1 FROM tasks p WHERE p.id = ${x}.parent_task_id AND ${seesTask('p')})))`;
    const task = (x: string, but = '') => `(${seesTask(x, but)} AND ${seesParent(x)})`;
    /** An event of an unshared feed is only its owner's, assigned or not. */
    const seesFeed = (x: string) => `(${x}.external_source <> 'ics' OR EXISTS (SELECT 1 FROM ics_subscriptions s
      WHERE s.id = ${x}.subscription_id AND (s.shared = 1 OR (s.created_by = u.id AND ${person}))))`;
    const event = (x: string, but = '') => `(${sees(x, 'event_assignments', 'event_id', but)} AND ${seesFeed(x)})`;

    /** Points are listed for everyone; allowance money is between its owner and the admins, never on a display. */
    const ofLedger = (row: Row) => `(${row}.unit <> 'money' OR ((u.id = ${row}.user_id OR u.role = 'admin') AND ${person}))`;
    const ofFeed = (row: Row) => `(${row}.shared = 1 OR (u.id = ${row}.created_by AND ${person}))`;
    /**
     * Whoever sees an event that this synced calendar is the source of, or that takes its
     * name and colour (calendar_ref_id). The source as in SOURCE_CALENDAR_JOIN
     * (services/calendar-events.js): the first that exists of the pending move, the
     * reference, the Google target, the CalDAV target. A noted event is counted anyway.
     */
    const exists = (source: string, id: string) => `EXISTS (SELECT 1 FROM external_calendars c WHERE c.source = ${source} AND c.external_id = ${id})`;
    const ofSyncedCalendar = (row: Row) => {
      const is = (source: string, id: string) => `(${row}.source = ${source} AND ${row}.external_id = ${id})`;
      return `EXISTS (SELECT 1 FROM calendar_events e
        WHERE (e.calendar_ref_id = ${row}.id
          OR ${is('e.external_source', 'e.outbound_move_to')}
          OR (e.calendar_ref_id IS NULL AND NOT ${exists('e.external_source', 'e.outbound_move_to')}
            AND (${is("'google'", 'e.target_google_calendar_id')}
              OR (${is("'caldav'", 'e.target_caldav_calendar_url')} AND NOT ${exists("'google'", 'e.target_google_calendar_id')}))))
          AND NOT ${touched('calendar', 'e.id')} AND ${event('e')})`;
    };

    type Watch = { columns: string } & (
      // A row whose readers stand in the row itself: counted at once.
      | { area: 'calendar' | 'rewards'; audience: (row: Row) => string }
      // A task or event, or a row that hangs on one by the column `of`.
      | { area: 'tasks' | 'calendar'; of: 'id' | 'task_id' | 'event_id'; people?: true }
    );

    const WATCHED: Record<string, Watch> = {
      tasks: {
        area: 'tasks',
        of: 'id',
        columns: `id title description category priority status due_date due_time assigned_to created_by
          is_recurring recurrence_rule parent_task_id created_at start_date external_uid external_source
          external_account_id external_object_url points visibility recurrence_origin_id recurrence_from_completion archived_at
          target_caldav_account_id target_caldav_list_url countdown locked recurrence_series_id sort_order
          rotation_mode rotation_last_user rotation_last_position external_rrule is_routine`,
      },
      task_assignments: { area: 'tasks', of: 'task_id', people: true, columns: 'task_id user_id' },
      task_tags: { area: 'tasks', of: 'task_id', columns: 'task_id tag tag_key' },
      task_completions: {
        area: 'tasks',
        of: 'task_id',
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
        of: 'id',
        columns: `id title description start_datetime end_datetime all_day location color assigned_to created_by
          external_calendar_id external_source recurrence_rule subscription_id user_modified calendar_ref_id icon
          attachment_name attachment_mime attachment_size attachment_data target_caldav_account_id
          target_caldav_calendar_url created_at attachment_document_id target_google_calendar_id visibility tzid
          countdown target_outlook_account_id target_outlook_calendar_id color_modified recurrence_parent_id
          recurrence_id overridden_fields caldav_account_id local_calendar_id series_authored provider_status
          outbound_move_to`,
      },
      event_assignments: { area: 'calendar', of: 'event_id', people: true, columns: 'event_id user_id' },
      calendar_event_exceptions: { area: 'calendar', of: 'event_id', columns: 'event_id exception_date created_at' },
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

    /** The first write to a task or event: counts for its readers until now (a new one has none), and notes it. */
    const note = (area: 'tasks' | 'calendar', id: string, readers?: string) => `
      ${readers ? bump(area, `(NOT ${touched(area, id)} AND ${readers})`) : ''}
      INSERT INTO live_change_touched (area, row_id) SELECT '${area}', ${id} WHERE NOT ${touched(area, id)};`;

    const triggers = Object.entries(WATCHED).map(([table, watch]) => {
      const { area, columns } = watch;
      const changed = columns.trim().split(/\s+/).map((column) => `NEW.${column} IS NOT OLD.${column}`).join(' OR ');
      const on = (name: string, when: string, body: string) => `
        CREATE TRIGGER trg_live_${table}_${name} ${when} BEGIN ${body} END;`;
      // AFTER INSERT, because BEFORE also runs for a row that OR IGNORE then skips.
      // BEFORE DELETE: the assignments that say who saw the row are still there.
      const insert = `AFTER INSERT ON ${table}`;
      const remove = `BEFORE DELETE ON ${table}`;
      if ('audience' in watch) {
        const { audience } = watch;
        return on('ai', insert, bump(area, audience('NEW')))
          + on('au', `AFTER UPDATE ON ${table} WHEN ${changed}`, bump(area, `(${audience('OLD')} OR ${audience('NEW')})`))
          + on('bd', remove, bump(area, audience('OLD')));
      }
      const rule = area === 'tasks' ? task : event;
      if (watch.of === 'id') {
        return on('ai', insert, note(watch.area, 'NEW.id'))
          + on('au', `AFTER UPDATE ON ${table} WHEN ${changed}`, note(watch.area, 'OLD.id', rule('OLD')))
          + on('bd', remove, note(watch.area, 'OLD.id', rule('OLD')));
      }
      const owner = area === 'tasks' ? 'tasks' : 'calendar_events';
      const noteOwner = (row: Row, but = '') => note(watch.area, `${row}.${watch.of}`,
        `EXISTS (SELECT 1 FROM ${owner} x WHERE x.id = ${row}.${watch.of} AND ${rule('x', but)})`);
      return on('ai', insert, noteOwner('NEW', watch.people ? ' AND a.user_id <> NEW.user_id' : ''))
        + on('au', `BEFORE UPDATE ON ${table} WHEN ${changed}`, noteOwner('OLD') + noteOwner('NEW'))
        + on('bd', remove, noteOwner('OLD'));
    });

    db.exec(`
      CREATE TABLE live_change_counters (
        area    TEXT    NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        version INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (area, user_id)
      );
      CREATE TABLE live_change_touched (
        area   TEXT    NOT NULL,
        row_id INTEGER NOT NULL,
        PRIMARY KEY (area, row_id)
      );
      ${triggers.join('\n')}
    `);
  },
};
