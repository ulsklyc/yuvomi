/**
 * Test: the stubbed answers of the page golden master are the answers of the routes
 *       (test/fixtures/page-golden-stubs/, Phase 4 R3)
 * Purpose: a golden state that needs rows the seed does not have takes a stubbed answer.
 *          A route that changes its answer leaves such a stub behind, and the master then
 *          draws an answer nobody sends. Here every stub file is written again on the same
 *          household the states draw on (test/golden-server.js): the writes go through the
 *          real routes, and the read has to give the stub, field by field.
 *
 *          task-tags.json is held the same way in test/test-task-tags.js.
 *
 * PAPERLESS. No Paperless server runs here. The routes run with their real adapter
 * (server/services/dms/paperless.js); only the request to the account's address is answered from
 * UPSTREAM below, in the shape of the Paperless-ngx API. So the stub is held against what
 * adapter and routes make of an upstream answer; UPSTREAM itself is written by hand, as in
 * test/test-paperless-folders.js.
 *
 * WHAT IS COMPARED LOOSELY. A stamp the database writes on its real clock is compared by its
 * format (every digit reads 0), and so is the id of a row written here (a
 * comment, a completion and its task), which follows the rows the seed holds. Everything else is compared as it is.
 *
 * Run: npm run test:page-golden-stubs (no browser; in the `test` chain)
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { startGoldenServer } from './golden-server.js';
import { _setRemoteFetch } from '../server/utils/remote-fetch.js';

process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const STUB_DIR = new URL('./fixtures/page-golden-stubs/', import.meta.url);
/** The files this suite holds, and the one test/test-task-tags.js holds. */
const HELD_HERE = ['fasting.json', 'paperless.json', 'task-rich.json'];
const HELD_ELSEWHERE = ['task-tags.json'];
const stub = (/** @type {string} */ name) => JSON.parse(readFileSync(new URL(name, STUB_DIR), 'utf8'));

/** The account's address: `.test` never resolves, and no request leaves the process. */
const PAPERLESS = 'https://paperless.example.test';
/**
 * What a Paperless-ngx server answers, by path (the query is not read).
 * @type {Record<string, unknown>}
 */
const UPSTREAM = {
  '/api/documents/': { count: 2, next: null, results: [
    { id: 101, title: 'golden.paperless.invoice', original_file_name: 'invoice.pdf', created: '2026-03-02',
      correspondent: 5, document_type: 6, archive_serial_number: 42, tags: [3, 7] },
    { id: 102, title: 'golden.paperless.letter', original_file_name: 'letter.pdf', created: null,
      correspondent: null, document_type: null, archive_serial_number: null, tags: [] },
  ] },
  '/api/documents/101/': { id: 101, title: 'golden.paperless.invoice', original_file_name: 'invoice.pdf', created: '2026-03-02', tags: [3, 7] },
  '/api/correspondents/': { count: 1, next: null, results: [{ id: 5, name: 'golden.correspondent' }] },
  '/api/document_types/': { count: 1, next: null, results: [{ id: 6, name: 'Rechnung' }] },
  // Tag 7 sits on the document but in no catalogue the token may read: `#7` in the answer.
  '/api/tags/': { count: 2, next: null, results: [{ id: 3, name: 'golden.tag.finance' }, { id: 4, name: 'golden.tag.home' }] },
  '/api/saved_views/': { count: 1, next: null, results: [{ id: 9, name: 'golden.saved.view', filter_rules: [] }] },
};
_setRemoteFetch(async (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== PAPERLESS) throw new Error(`No remote server is stubbed for ${url.origin}.`);
  return url.pathname in UPSTREAM ? Response.json(UPSTREAM[url.pathname]) : Response.json({ detail: 'Not found.' }, { status: 404 });
});
after(() => { _setRemoteFetch(null); });

const golden = await startGoldenServer({ name: 'page-golden-stubs' });

/**
 * One request as a role, with the status it has to give.
 * @param {string} method @param {string} path under /api/v1 @param {number} status
 * @param {{ body?: unknown, role?: string }} [options]
 * @returns {Promise<any>} the answer
 */
async function call(method, path, status, { body, role = 'admin' } = {}) {
  const res = await golden.http('10.31.240.1', method, `/api/v1${path}`, { headers: golden.authHeaders(role), body });
  assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(res.body)}`);
  return res.body;
}

/** The fields the database stamps on its real clock. */
const STAMPS = ['created_at', 'updated_at', 'linked_at', 'completed_at'];

/**
 * The answer with every stamp of STAMPS reduced to its format; `null` stays.
 * @param {any} value @param {string[]} [loose] more fields compared by format
 * @returns {any}
 */
function byFormat(value, loose = []) {
  if (Array.isArray(value)) return value.map((v) => byFormat(v, loose));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key,
    [...STAMPS, ...loose].includes(key) && v !== null ? `${typeof v} ${String(v).replace(/\d+/g, (d) => (typeof v === 'number' ? '0' : '0'.repeat(d.length)))}` : byFormat(v, loose)]));
}

test('every stub file is held against its routes', () => {
  assert.deepEqual(readdirSync(STUB_DIR).filter((f) => f.endsWith('.json')).sort(), [...HELD_HERE, ...HELD_ELSEWHERE].sort(),
    'a new stub file needs a case here (or its own suite, named in HELD_ELSEWHERE)');
});

test('task-rich.json: the task, its comments and its series history', async () => {
  const want = stub('task-rich.json');
  await call('PUT', '/tasks/26', 200, { body: {
    description: 'golden.task.note\n- [ ] golden.check.open\n- [x] golden.check.done',
    tags: ['golden-tag', 'golden-other'], is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY',
  } });
  await call('PUT', '/tasks/26/documents', 200, { body: { document_ids: [19, 20] } });
  const own = await call('POST', '/tasks/26/comments', 201, { role: 'member', body: { comment: 'golden.comment.member' } });
  await call('PATCH', `/tasks/26/comments/${own.data.id}`, 200, { role: 'member', body: { comment: 'golden.comment.member @Admin' } });
  await call('POST', '/tasks/26/comments', 201, { body: { comment: 'golden.comment.admin' } });
  assert.deepEqual(byFormat(await call('GET', '/tasks/26', 200)), byFormat(want.task));
  assert.deepEqual(byFormat(await call('GET', '/tasks/26/comments', 200), ['id']), byFormat(want.comments, ['id']));

  // The series ticked off twice: task 26 by the admin alone, then the task that followed it.
  await call('PATCH', '/tasks/26/status', 200, { body: { status: 'done' } });
  golden.db.prepare('UPDATE task_completions SET completed_at = ? WHERE task_id = 26').run('2026-02-25T18:30:00Z');
  const next = golden.db.prepare("SELECT id FROM tasks WHERE recurrence_series_id = 26 AND id <> 26 AND status = 'open'").get();
  await call('PATCH', `/tasks/${next.id}/status`, 200, { body: { status: 'done', done_by_user_id: 2 } });
  assert.deepEqual(byFormat(await call('GET', '/tasks/26/completions', 200), ['id', 'task_id']), byFormat(want.completions, ['id', 'task_id']));
  assert.notEqual(want.completions.data[0].task_id, want.completions.data[1].task_id, 'each completion of a series belongs to its own task');
});

test('fasting.json: a long active fast, and three completed ones with their statistics', async () => {
  const want = stub('fasting.json');
  const long = { start_at: '2026-03-10T03:30:00.000Z', end_at: null, start_tzid: 'Europe/Berlin', goal_minutes: 2160, rating: null, note: null, visibility: 'private' };
  await call('PATCH', '/health/fasting/1', 200, { body: { expected_revision: 1, ...long } });
  assert.deepEqual(byFormat(await call('GET', '/health/fasting/state', 200)), byFormat(want.long.state));

  // Both stubs change the fast of the seed once, so the second change starts from the first revision again.
  golden.db.prepare('UPDATE health_fasts SET revision = 1 WHERE id = 1').run();
  const zone = { start_tzid: 'Europe/Berlin', visibility: 'private' };
  await call('PATCH', '/health/fasting/1', 200, { body: { expected_revision: 1, ...zone,
    start_at: '2026-03-10T17:00:00.000Z', end_at: '2026-03-11T09:00:00.000Z', goal_minutes: 960, rating: 4, note: 'golden.fast.note' } });
  await call('POST', '/health/fasting', 201, { body: { ...zone, acknowledge_safety: true,
    start_at: '2026-03-08T18:00:00.000Z', end_at: '2026-03-09T08:00:00.000Z', goal_minutes: 840, rating: 3, note: null } });
  await call('POST', '/health/fasting', 201, { body: { ...zone, acknowledge_safety: true,
    start_at: '2026-03-06T19:00:00.000Z', end_at: '2026-03-07T07:30:00.000Z', goal_minutes: null, rating: null, note: null } });
  assert.deepEqual(byFormat(await call('GET', '/health/fasting/state', 200)), byFormat(want.history.state));
  assert.deepEqual(await call('GET', '/health/fasting/stats', 200), want.history.stats);
});

test('paperless.json: folders, documents, tags and saved views, through the real adapter', async () => {
  const want = stub('paperless.json');
  const root = '/documents/dms/paperless';
  const account = await call('POST', '/documents/dms/accounts', 201, { body: { provider: 'paperless', name: 'golden.paperless', base_url: PAPERLESS, api_token: 'golden-stub' } });
  assert.equal(account.data.id, 1);
  await call('PUT', `${root}/live-settings/1`, 200, { body: { token_mode: 'shared', allowed_tag_ids: null, expected_revision: 0,
    display_fields: ['created', 'correspondent', 'document_type', 'archive_serial_number'] } });
  await call('POST', `${root}/folders`, 201, { body: { name: 'golden.paperless.folder', account_id: 1,
    tag_filter: { tag_ids: [3], match: 'any' }, visibility: 'family', confirm_share: true } });

  assert.deepEqual(await call('GET', '/documents/meta/options', 200), want.meta);
  assert.deepEqual(byFormat(await call('GET', `${root}/folders`, 200)), byFormat(want.folders));
  assert.deepEqual(await call('GET', `${root}/folders/1/documents`, 200), want.documents);
  assert.deepEqual(await call('GET', `${root}/folders/1/documents/101/tags`, 200), want.documentTags);
  assert.deepEqual(await call('GET', `${root}/tags?account_id=1&folder_id=1`, 200), want.tagCatalogue);
  assert.deepEqual(await call('GET', `${root}/filter-tags?account_id=1&page=1`, 200), want.filterTags);
  assert.deepEqual(await call('GET', `${root}/saved-views?account_id=1&page=1`, 200), want.savedViews);
});
