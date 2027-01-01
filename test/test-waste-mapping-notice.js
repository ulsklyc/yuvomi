/**
 * Module: Waste - "needs mapping" admin notice (#4039)
 * Purpose: one push per transition into needs_mapping, only from the
 *          scheduler's own unattended tick - never from a manual refresh,
 *          and re-armed once the source is reviewed and leaves needs_mapping
 *          again. Same shape as test-calendar-reauth-notice.js.
 * Ausfuehren: npm run test:waste-mapping-notice
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'waste-mapping-notice-test-secret';
process.env.WASTE_SOURCE_ALLOW_PRIVATE_NETWORK = 'true';

const { get } = await import('../server/db.js');
const store = await import('../server/services/waste-store.js');
const { refreshUrlSource } = await import('../server/services/waste-url-source.js');
const { runDueWasteSourceRefreshes } = await import('../server/services/waste-source-scheduler.js');
const { handleMappingTransition } = await import('../server/services/waste-mapping-notice.js');
const { pushService } = await import('../server/services/push.js');

const db = get();

const ALICE = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'hash', 'admin')
`).run(`alice-${randomUUID()}`, 'alice').lastInsertRowid);

// A waste module that starts switched OFF (baseline schema): enable it once, like
// test-waste-url-source.js's own household setup.
db.prepare(`
  INSERT INTO sync_config (key, value) VALUES ('disabled_modules', '[]')
  ON CONFLICT(key) DO UPDATE SET value = '[]'
`).run();

/** What left the app. */
/** @type {any[]} */
let pushes = [];
pushService.sendPushToUser = async (_db, userId, payload) => {
  pushes.push({ userId, ...payload });
  return 1;
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

const ICS_ONE_EVENT = (/** @type {string} */ label, /** @type {string} */ date) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:evt-${label}-${date}\r\nDTSTART;VALUE=DATE:${date.replace(/-/g, '')}\r\nSUMMARY:${label}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

/** Starts a throwaway local ICS server whose body can be swapped between requests. */
async function startServer(/** @type {string} */ initialLabel) {
  let label = initialLabel;
  const server = http.createServer((req, res) => {
    res.writeHead(200);
    res.end(ICS_ONE_EVENT(label, '2026-07-01'));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    close: () => new Promise((resolve) => server.close(resolve)),
    url: `http://127.0.0.1:${port}/cal.ics`,
    setLabel: (/** @type {string} */ next) => { label = next; },
  };
}

test.beforeEach(() => {
  pushes = [];
  db.prepare("DELETE FROM waste_sources WHERE kind = 'url'").run();
});

test('scheduled: a first transition into needs_mapping sends one push, tagged per source', async () => {
  const feed = await startServer('UnknownLabel');
  try {
    const source = store.createUrlSourcePlaceholder(db, {
      name: 'Municipal feed', url: feed.url, refreshIntervalMinutes: 60, userId: ALICE,
    });
    await runDueWasteSourceRefreshes();
    await settle();
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].userId, ALICE);
    assert.equal(pushes[0].tag, `waste-needs-mapping-${source.id}`);
    assert.equal(pushes[0].url, '/waste');
    assert.doesNotMatch(JSON.stringify(pushes[0]), /UnknownLabel/, 'the label itself never travels in the push');
  } finally {
    await feed.close();
  }
});

test('scheduled: a second tick while still needs_mapping sends nothing new', async () => {
  const feed = await startServer('UnknownLabel');
  try {
    store.createUrlSourcePlaceholder(db, {
      name: 'Still stuck', url: feed.url, refreshIntervalMinutes: 60, userId: ALICE,
    });
    await runDueWasteSourceRefreshes();
    await settle();
    assert.equal(pushes.length, 1);

    // listDueUrlSources excludes needs_mapping=1 sources, so this tick does not
    // even attempt the source again - the same guarantee a direct re-run of the
    // scheduler must honour either way.
    await runDueWasteSourceRefreshes();
    await settle();
    assert.equal(pushes.length, 1);
  } finally {
    await feed.close();
  }
});

test('scheduled: re-armed after the source is reviewed and transitions into needs_mapping a second time', async () => {
  const feed = await startServer('UnknownLabel');
  try {
    const placeholder = store.createUrlSourcePlaceholder(db, {
      name: 'Reviewed then stuck again', url: feed.url, refreshIntervalMinutes: 60, userId: ALICE,
    });
    await runDueWasteSourceRefreshes();
    await settle();
    assert.equal(pushes.length, 1);

    // A human reviews and maps the label via the mapping wizard's own commit path
    // (routes/waste/sources.js#POST /:id/reimport/commit) - the source leaves
    // needs_mapping, which must re-arm the notice. That route's own two writes
    // (commitImport, then recordUrlSourceAttempt + handleMappingTransition) are
    // reproduced here directly, without going through Express.
    const beforeReview = store.getSource(db, placeholder.id);
    const preview = store.previewImport(db, /** @type {any} */ ({ sourceId: placeholder.id, icsText: ICS_ONE_EVENT('UnknownLabel', '2026-07-01') }));
    const type = store.createType(db, { name: `Type-${randomUUID()}` }, ALICE);
    store.commitImport(db, /** @type {any} */ ({
      sourceId: placeholder.id,
      name: placeholder.name,
      icsText: ICS_ONE_EVENT('UnknownLabel', '2026-07-01'),
      mappingDecisions: [{ normalized_label: 'unknownlabel', type_id: type.id }],
      expectedVersion: beforeReview.version,
      previewDigest: /** @type {any} */ (preview).digest,
      userId: ALICE,
    }));
    const afterCommit = store.recordUrlSourceAttempt(db, placeholder.id, /** @type {any} */ ({
      needsMapping: false, errorMessage: null, consecutiveFailures: 0,
      // Due right away, like the real route's own next_attempt_at would be once
      // the refresh interval has already passed - this test only cares that
      // leaving needs_mapping re-arms the notice, not about scheduling cadence.
      nextAttemptAt: null,
    }));
    handleMappingTransition(db, {
      scheduled: false, wasNeedsMapping: beforeReview.needs_mapping === 1, isNeedsMapping: false, source: afterCommit,
    });
    assert.equal(store.getSource(db, placeholder.id).needs_mapping, 0, 'premise: the review cleared needs_mapping');

    // A second, brand-new label the household's mappings have never seen -
    // another scheduled tick must get stuck again and notify again.
    feed.setLabel('AnotherUnknownLabel');
    await runDueWasteSourceRefreshes();
    await settle();
    assert.equal(pushes.length, 2);
    assert.equal(pushes[1].tag, `waste-needs-mapping-${placeholder.id}`);
  } finally {
    await feed.close();
  }
});

test('a manual refresh that lands in needs_mapping sends no push', async () => {
  const feed = await startServer('UnknownLabel');
  try {
    const placeholder = store.createUrlSourcePlaceholder(db, {
      name: 'Manual only', url: feed.url, refreshIntervalMinutes: 60, userId: ALICE,
    });
    const result = await refreshUrlSource(db, placeholder.id);
    assert.equal(result.outcome, 'needs_mapping', 'premise: the fetch did land in needs_mapping');
    await settle();
    assert.equal(pushes.length, 0, 'the person who triggered this refresh already sees the outcome');
  } finally {
    await feed.close();
  }
});

test('a manual refresh of an already-stuck source (scheduled passed no notice) stays quiet too', async () => {
  const feed = await startServer('UnknownLabel');
  try {
    const placeholder = store.createUrlSourcePlaceholder(db, {
      name: 'Stuck, poked by hand', url: feed.url, refreshIntervalMinutes: 60, userId: ALICE,
    });
    await runDueWasteSourceRefreshes();
    await settle();
    assert.equal(pushes.length, 1);

    // Still the same unmapped label - a manual "Check now" while stuck must not
    // add a second push, even though the source is (still) entering needs_mapping.
    await refreshUrlSource(db, placeholder.id);
    await settle();
    assert.equal(pushes.length, 1);
  } finally {
    await feed.close();
  }
});
