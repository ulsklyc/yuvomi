/**
 * Module: answers - the fields of a row that name a connected account's server
 * Purpose: a task, an event, a shopping item and a contact carry where they
 *          live at the account behind them and which calendar there they go to.
 *          At most the edit dialogs read that, so an answer carries it for callers
 *          who may write the module of the row, the rule of GET
 *          /tasks/sync-targets and GET /calendar/sync-targets, and null for
 *          everyone else.
 *
 * ONE PLACE FOR EVERY ANSWER. server/index.js puts it in front of all routers,
 * next to the avatar rule for tokens: the overview answers rows of two modules,
 * and a route added later is covered without a filter of its own.
 *
 * The keys stay in the row (null), so a client that expects them keeps working.
 *
 * Dependencies: authorize/. Erasable TS syntax only.
 */

import { mayWriteModule } from '../authorize/index.ts';

const ACCOUNT_FIELDS = new Set([
  'external_object_url', 'target_caldav_list_url', 'target_caldav_calendar_url', 'outbound_move_to',
  // The id of a main Google calendar is the address of its account.
  'target_google_calendar_id', 'target_outlook_calendar_id',
  'carddav_addressbook_url',
]);

const ROW_MODULES = ['tasks', 'calendar', 'shopping', 'contacts'];

type Row = Record<string, unknown>;
type Caller = Parameters<typeof mayWriteModule>[0];

/** Whose row this is, by a column only that table has; null when no column says it. */
function moduleOfRow(row: Row): string | null {
  if ('start_datetime' in row || 'target_caldav_calendar_url' in row) return 'calendar';
  if ('target_caldav_list_url' in row) return 'tasks';
  if ('list_id' in row) return 'shopping';
  if ('carddav_addressbook_url' in row) return 'contacts';
  return null;
}

/**
 * What an answer turns into for this caller, or null when it stays as it is:
 * a caller who may write all these modules is asked once and nothing is walked.
 * A row of no known module keeps the fields only for that caller.
 */
function connectedAccountFilter(req: Caller): ((payload: unknown) => unknown) | null {
  const writable = new Set(ROW_MODULES.filter((moduleKey) => mayWriteModule(req, moduleKey)));
  if (writable.size === ROW_MODULES.length) return null;

  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;
    // A Date or a Buffer is no row. A row may come without a prototype (Object.groupBy).
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) return value;
    const row = value as Row;
    const keeps = writable.has(moduleOfRow(row) ?? '');
    const out: Row = {};
    for (const [key, inner] of Object.entries(row)) {
      out[key] = !keeps && ACCOUNT_FIELDS.has(key) ? null : visit(inner);
    }
    return out;
  };
  return visit;
}

/** Express middleware: every JSON answer behind it goes through the filter of its caller. */
export function connectedAccountFields(req: Caller, res: { json: (body: unknown) => unknown }, next: () => void): void {
  const filter = connectedAccountFilter(req);
  if (filter) {
    const json = res.json.bind(res);
    res.json = (body) => json(filter(body));
  }
  next();
}
