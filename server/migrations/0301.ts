// The change number per area, for GET /dashboard/versions (#2994), in the way
// of the shopping list (v196): triggers, because tasks and events are written by
// routes, MCP, CalDAV, ICS and the other calendar syncs alike.
//
// AN UPDATE COUNTS ONLY WHEN A WATCHED COLUMN MOVED. Every sync run writes its
// mirrored rows back, mostly unchanged, and the outbound push stamps its own
// bookkeeping (outbound_*, seen_on_server, the object URL, the stored feed
// original); trg_*_updated_at adds a second UPDATE to every change. A new
// column that a screen shows needs a migration that rebuilds its trigger
// (test:live-changes lists the ones that may stay out).
const WATCHED: Record<string, { area: 'tasks' | 'calendar'; columns: string }> = {
  tasks: {
    area: 'tasks',
    columns: `id title description category priority status due_date due_time assigned_to created_by
      is_recurring recurrence_rule parent_task_id created_at start_date external_uid external_source
      external_account_id points visibility recurrence_origin_id recurrence_from_completion archived_at
      target_caldav_account_id target_caldav_list_url countdown locked recurrence_series_id sort_order
      rotation_mode rotation_last_user rotation_last_position external_rrule`,
  },
  task_assignments: { area: 'tasks', columns: 'task_id user_id' },
  task_tags: { area: 'tasks', columns: 'task_id tag tag_key' },
  task_completions: { area: 'tasks', columns: 'id task_id series_id user_id completed_at done_by_user_id source' },
  reward_ledger: {
    area: 'tasks',
    columns: `id user_id delta type reason task_id redemption_id created_by created_at series_id reverses_id
      unit allowance_date currency decay_days base_points`,
  },
  calendar_events: {
    area: 'calendar',
    columns: `id title description start_datetime end_datetime all_day location color assigned_to created_by
      external_calendar_id external_source recurrence_rule subscription_id user_modified calendar_ref_id icon
      attachment_name attachment_mime attachment_size attachment_data target_caldav_account_id
      target_caldav_calendar_url created_at attachment_document_id target_google_calendar_id visibility tzid
      countdown target_outlook_account_id target_outlook_calendar_id color_modified recurrence_parent_id
      recurrence_id overridden_fields caldav_account_id local_calendar_id series_authored provider_status`,
  },
  event_assignments: { area: 'calendar', columns: 'event_id user_id' },
  calendar_event_exceptions: { area: 'calendar', columns: 'event_id exception_date created_at' },
};

const triggers = Object.entries(WATCHED).map(([table, { area, columns }]) => {
  const bump = `BEGIN UPDATE live_change_counters SET version = version + 1 WHERE area = '${area}'; END;`;
  const changed = columns.trim().split(/\s+/).map((column) => `NEW.${column} IS NOT OLD.${column}`).join(' OR ');
  return `
    CREATE TRIGGER trg_live_${table}_ai AFTER INSERT ON ${table} ${bump}
    CREATE TRIGGER trg_live_${table}_au AFTER UPDATE ON ${table} WHEN ${changed} ${bump}
    CREATE TRIGGER trg_live_${table}_ad AFTER DELETE ON ${table} ${bump}`;
});

export default {
  version: 301,
  description: 'change counter for tasks and calendar, fed by triggers, for live updates',
  up: `
    CREATE TABLE live_change_counters (
      area TEXT PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO live_change_counters (area) VALUES ('tasks'), ('calendar');
    ${triggers.join('\n')}
  `,
};
