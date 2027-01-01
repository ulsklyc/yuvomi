/**
 * Test: the delete dialog of a series in a CalDAV calendar that takes single
 * deletions (#1711): the question it asks and the requests it sends.
 *
 * Run: npm run test:calendar-occurrence-scope
 */
import test from 'node:test';
import assert from 'node:assert/strict';

/** @typedef {import('../public/pages/calendar/event-form.ts').CalendarEventDetail} CalendarEventDetail */
/** @typedef {Parameters<typeof import('../public/utils/undo-delete.ts').scheduleUndoableDelete>[0]} UndoOptions */
/** @typedef {Required<Pick<UndoOptions, 'commit' | 'restore'>>} ScheduledDelete */

// What test/test-browser-loader.mjs reads from globalThis.
const stubs = /** @type {{ __apiStub?: object, __undoStub?: (options: ScheduledDelete) => void }} */ (
  /** @type {unknown} */ (globalThis));
globalThis.window = globalThis.window ?? {};
globalThis.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {unknown} */ ({ showToast: () => {} }));

const { __test: calendar } = await import('../public/pages/calendar/index.ts');
const { scopeQuestion, settles } = await import('./calendar-scope-question.js');
// A delete redraws the view; this page has nothing to draw into.
calendar.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ isConnected: true, querySelector: () => null })));

const EXTERNAL = {
  id: 55, title: 'Vereinstraining', series_id: 55, recurrence_id: '2026-10-02',
  recurrence_rule: 'FREQ=WEEKLY', is_local_recurring_series: false, external_source: 'caldav',
  calendar_ref_id: 3, start_datetime: '2026-10-02T18:00', end_datetime: '2026-10-02T19:30',
  all_day: 0, created_by: 1, assigned_users: [],
};
// A changed occurrence of it: a row of its own, with no rule.
const FOREIGN_OCCURRENCE = /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({
  ...EXTERNAL, id: 56, series_id: undefined, recurrence_id: undefined, title: 'Verlegt', recurrence_rule: null,
}));

// A series in a CalDAV calendar that takes single deletions (#1711).
const CALDAV_SERIES = /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({
  ...EXTERNAL, id: 55, series_id: 55, recurrence_id: '2026-10-02T16:00:00Z', can_delete_synced_occurrence: true,
}));

/**
 * Deletes over the real entry, answers the scope question and returns the
 * requests the undo window sends.
 * @param {any} event @param {string} answer @param {Record<string, unknown>} [answers]
 */
async function syncedDelete(event, answer, answers = {}) {
  const question = scopeQuestion(answer);
  /** @type {ScheduledDelete[]} */
  const deletes = [];
  /** @type {string[]} */
  const calls = [];
  stubs.__undoStub = (options) => { deletes.push(options); };
  stubs.__apiStub = {
    delete: async (/** @type {string} */ path) => { calls.push(path); return { data: null }; },
    get: async (/** @type {string} */ path) => ({ data: answers[path] ?? [] }),
  };
  try {
    await settles(calendar.requestDeleteEvent(event), 'Loeschen');
    for (const scheduled of deletes) await settles(scheduled.commit({ keepalive: true }), 'Abschicken');
  } finally {
    question.uninstall();
    delete stubs.__undoStub;
    delete stubs.__apiStub;
  }
  return calls;
}

test('a synced series that takes single deletions asks for the reach and sends the chosen route', async () => {
  const key = encodeURIComponent('2026-10-02T16:00:00Z');
  assert.deepEqual(await syncedDelete(CALDAV_SERIES, 'this'), [`/calendar/55/occurrences/${key}`]);
  assert.deepEqual(await syncedDelete(CALDAV_SERIES, 'following'), [`/calendar/55/occurrences/${key}/following`]);
  assert.deepEqual(await syncedDelete(CALDAV_SERIES, 'series'), ['/calendar/55']);
  assert.deepEqual(await syncedDelete(CALDAV_SERIES, 'cancel'), []);
});

test('a changed occurrence of such a series offers the same three, by the day it replaces', async () => {
  const child = { ...FOREIGN_OCCURRENCE, external_calendar_id: 's@t::2026-10-02' };
  const answers = {
    '/calendar/56': { ...child, foreign_series_occurrence: true, foreign_series_id: 55 },
    '/calendar/55': CALDAV_SERIES,
  };
  assert.deepEqual(await syncedDelete(child, 'this', answers), ['/calendar/55/occurrences/2026-10-02']);
  assert.deepEqual(await syncedDelete(child, 'following', answers), ['/calendar/55/occurrences/2026-10-02/following']);
  assert.deepEqual(await syncedDelete(child, 'series', answers), ['/calendar/55']);
});
