/**
 * Test helper: what the rows of tasks, events, shopping items and contacts carry for whom
 * Purpose: registers the cases on the server test-person-avatars.js has running,
 *          whose address rule stands at the same place of server/index.js. Every route is asked over HTTP, as
 *          a token, a paired display, a member with read rights and callers who
 *          may write; the fields of the connected account are for the last ones,
 *          the rule of GET /tasks/sync-targets and /calendar/sync-targets.
 * Run: imported by test/test-person-avatars.js, no suite of its own.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { copiedSyncTarget } from '../public/shared/sync-target.ts';

/** @typedef {(method: string, path: string, body?: unknown) => Promise<{ status: number, body: any }>} Call */

const MARK = 'https://dav.example.test/';
const FIELDS = {
  tasks: ['external_object_url', 'target_caldav_list_url'],
  calendar_events: ['external_object_url', 'target_caldav_calendar_url', 'outbound_move_to', 'target_google_calendar_id', 'target_outlook_calendar_id'],
  shopping_items: ['external_object_url'],
  contacts: ['carddav_addressbook_url'],
};

/**
 * Every place in an answer that holds one of the marked values.
 * @param {unknown} value
 * @param {string} [path]
 * @returns {string[]}
 */
function marked(value, path = '') {
  if (typeof value === 'string') return value.startsWith(MARK) ? [path] : [];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => marked(inner, Array.isArray(value) ? path : `${path}.${key}`));
}

/**
 * @param {{
 *   base: string,
 *   db: any,
 *   admin: Call,
 *   display: () => Call,
 *   signIn: (username: string, password: string) => Promise<Call>,
 * }} server
 */
export function registerAnswerRowCases({ base, db, admin, display, signIn }) {
  /** @type {Record<string, string>} */
  let paths = {};
  /** @type {{ task: number, event: number }} */
  let ids;

  /** @param {string[]} scopes @returns {Promise<Call>} */
  const withToken = async (scopes) => {
    const made = await admin('POST', '/auth/api-tokens', { name: scopes.join(), scopes });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return async (method, path, body) => {
      const res = await fetch(`${base}/api/v1${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${made.body.token}` },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
  };

  /** Fields found per route, only routes with a hit. @param {Call} call @param {string[]} names */
  const found = async (call, names = Object.keys(paths)) => {
    /** @type {Record<string, string[]>} */
    const out = {};
    for (const name of names) {
      const res = await call('GET', paths[name]);
      assert.equal(res.status, 200, `${name}: ${JSON.stringify(res.body)}`);
      const hits = [...new Set(marked(res.body).map((path) => path.replace(/^\.data/, '')))].sort();
      if (hits.length) out[name] = hits;
    }
    return out;
  };

  const NO_SHOPPING = ['tasks', 'task', 'events', 'upcoming', 'search', 'event', 'dashboard', 'household dashboard'];
  const TASK_ROW = ['.external_object_url', '.target_caldav_list_url'];
  const EVENT_ROW = ['.external_object_url', '.outbound_move_to', '.target_caldav_calendar_url', '.target_google_calendar_id', '.target_outlook_calendar_id'];
  const inside = (/** @type {string} */ key, /** @type {string[]} */ row) => row.map((field) => `.${key}${field}`);

  test('answer rows: seeds one task, event, shopping item and contact with the fields of a connected account', async () => {
    const day = new Date().toLocaleDateString('sv-SE');
    // Tomorrow, so /calendar/upcoming still lists it when the suite runs late in the evening.
    const next = new Date(`${day}T12:00:00`);
    next.setDate(next.getDate() + 1);
    const eventDay = next.toLocaleDateString('sv-SE');
    const task = await admin('POST', '/tasks', { title: 'Rowcheck', due_date: day });
    const event = await admin('POST', '/calendar', { title: 'Rowcheck', start_datetime: `${eventDay}T12:00:00`, end_datetime: `${eventDay}T12:30:00` });
    const list = await admin('POST', '/shopping', { name: 'Rowcheck' });
    const item = await admin('POST', `/shopping/${list.body.data.id}/items`, { name: 'Milch' });
    const contact = await admin('POST', '/contacts', { name: 'Rowcheck' });
    for (const res of [task, event, list, item, contact]) assert.equal(res.status, 201, JSON.stringify(res.body));
    const rows = { tasks: task.body.data.id, calendar_events: event.body.data.id, shopping_items: item.body.data.id, contacts: contact.body.data.id };
    for (const [table, fields] of Object.entries(FIELDS)) {
      for (const field of fields) db.prepare(`UPDATE ${table} SET ${field} = ? WHERE id = ?`).run(`${MARK}${field}`, rows[/** @type {keyof typeof rows} */ (table)]);
    }
    ids = { task: rows.tasks, event: rows.calendar_events };
    paths = {
      tasks: '/tasks', task: `/tasks/${ids.task}`,
      events: `/calendar?from=${eventDay}&to=${eventDay}`, upcoming: '/calendar/upcoming', search: '/calendar/search?q=Rowcheck', event: `/calendar/${ids.event}`,
      dashboard: '/dashboard', 'household dashboard': '/dashboard?audience=household',
      items: `/shopping/${list.body.data.id}/items`,
      contacts: '/contacts', contact: `/contacts/${rows.contacts}`,
    };
  });

  test('answer rows: whoever may write keeps every field, the edit dialog reads them', async () => {
    const dashboard = [...inside('upcomingEvents', EVENT_ROW), ...inside('urgentTasks', TASK_ROW)];
    assert.deepEqual(await found(admin), {
      tasks: TASK_ROW, task: TASK_ROW, events: EVENT_ROW, upcoming: EVENT_ROW, search: EVENT_ROW, event: EVENT_ROW,
      dashboard, 'household dashboard': dashboard, items: ['.external_object_url'],
      contacts: ['.carddav_addressbook_url'], contact: ['.carddav_addressbook_url'],
    });
  });

  test('answer rows: a token with read scopes gets the rows without them', async () => {
    const reader = await withToken(['tasks:read', 'calendar:read', 'shopping:read', 'dashboard:read', 'contacts:read']);
    assert.deepEqual(await found(reader), {});
    const row = (await reader('GET', paths.task)).body.data;
    assert.equal(row.title, 'Rowcheck');
    for (const field of FIELDS.tasks) assert.equal(row[field], null, `${field} stays in the row, empty`);
  });

  test('answer rows: a paired display gets the rows without them', async () => {
    assert.deepEqual(await found(display(), NO_SHOPPING), {});
  });

  test('answer rows: a member with read rights gets the rows without them', async () => {
    const made = await admin('POST', '/auth/users', { username: 'rowreader', display_name: 'Reader', password: 'readerpass123', role: 'member' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = (made.body.user ?? made.body.data ?? made.body).id;
    const put = await admin('PUT', `/permissions/user/${id}`, { modules: { tasks: 'read', calendar: 'read', shopping: 'read', contacts: 'read' } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual(await found(await signIn('rowreader', 'readerpass123')), {});
  });

  test('answer rows: each module answers for its own rows, also on the overview', async () => {
    const mixed = await withToken(['tasks:write', 'calendar:read', 'shopping:read', 'dashboard:read', 'contacts:read']);
    const dashboard = inside('urgentTasks', TASK_ROW);
    assert.deepEqual(await found(mixed), { tasks: TASK_ROW, task: TASK_ROW, dashboard, 'household dashboard': dashboard });
    const shopper = await withToken(['tasks:read', 'calendar:read', 'shopping:write', 'dashboard:read', 'contacts:read']);
    assert.deepEqual(await found(shopper), { items: ['.external_object_url'] });
    const all = await withToken(['tasks:write', 'calendar:write', 'shopping:write', 'dashboard:read', 'contacts:read']);
    assert.deepEqual(await found(all, ['contacts', 'contact']), {});
  });

  test('answer rows: a copy of an event finds the calendar of its original for whoever may write the calendar', async () => {
    // Writes the calendar and nothing else, so its answers do go through the filter.
    const writer = await withToken(['tasks:read', 'calendar:write', 'shopping:read']);
    const row = (await writer('GET', paths.event)).body.data;
    const value = (/** @type {string} */ field) => `${MARK}${field}`;
    const targets = /** @type {any} */ ({
      google: [{ id: value('target_google_calendar_id'), name: 'G' }],
      caldav: [{ accountId: 5, accountName: 'C', calendarUrl: value('target_caldav_calendar_url'), calendarName: 'C' }],
      outlook: [{ accountId: 6, accountName: 'O', calendarId: value('target_outlook_calendar_id'), calendarName: 'O' }],
    });
    // The ids of the accounts are never taken out; no account stands behind this row, so they are set here.
    const from = { ...row, target_caldav_account_id: 5, target_outlook_account_id: 6 };
    assert.equal(copiedSyncTarget({ ...targets, caldav: [], outlook: [] }, from), `google:${value('target_google_calendar_id')}`);
    assert.equal(copiedSyncTarget({ ...targets, google: [], outlook: [] }, from), `caldav:5|${value('target_caldav_calendar_url')}`);
    assert.equal(copiedSyncTarget({ ...targets, google: [], caldav: [] }, from), `outlook:6|${value('target_outlook_calendar_id')}`);
    for (const field of ['external_source', 'source_calendar_ref_id', 'caldav_account_id', 'target_caldav_account_id', 'target_outlook_account_id']) {
      assert.ok(field in row, `${field} is in the answer`);
    }
  });
}
