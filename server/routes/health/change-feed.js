/**
 * Module: the change feed of the vitals and activities lists (#1002)
 * Purpose: answer `?updated_since=` and `?cursor=`: the rows written and the
 *          ids removed since a position in `health_changes` (migration 332),
 *          as far as the caller may read them. Every access check happens at
 *          read time with the clause of the plain list; the cursor only names a
 *          position. It is sealed, because the position counts the writes of
 *          the whole household, the ones the caller may not read included.
 *
 *          "Full sweep needed" (410) means the feed cannot say what the caller
 *          missed: the position is older than removals are kept, a backup was
 *          restored, or the caller's care grants changed (rows become readable
 *          or unreadable without being written). None of these depends on what
 *          other members did with their records.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import * as db from '../../db.js';
import { careAwareClause, caredForIds } from '../../authorize/index.ts';
import { FEED_DEFAULT_LIMIT, FEED_MAX_LIMIT, FEED_RETENTION_DAYS } from '../../services/health-fields.js';
import { viewerId } from './helpers.js';

const TABLES = { vital: 'health_vitals', activity: 'health_activities' };
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * @typedef {{ epoch: string, secret: string, restored_at: string | null }} FeedState
 * @typedef {{ k: string, u: number, a: string, s: number, t: string }} Position
 */

/** An ISO 8601 instant in the form `changed_at` is stored in, or null.
 * @param {unknown} value
 */
function storedInstant(value) {
  if (typeof value !== 'string' || !INSTANT.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

/** The oldest time from which every removal is still known. */
const retentionStart = () => new Date(Date.now() - FEED_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 19) + 'Z';

// A cursor is base64url of: epoch (8 bytes), iv (12), tag (16), sealed JSON.
// The epoch stays readable so that a cursor from before a restore is known as
// old rather than as broken.
const HEADER = 36;
/** @param {FeedState} state */
const cipherKey = (state) => Buffer.from(state.secret, 'hex');

/**
 * @param {FeedState} state
 * @param {Position} position
 */
function encodeCursor(state, { k, u, a, s, t }) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cipherKey(state), iv);
  // `s` at a fixed width, or the length would grow with the household's writes.
  const sealed = Buffer.concat([cipher.update(JSON.stringify({ k, u, a, s: String(s).padStart(16, '0'), t })), cipher.final()]);
  return Buffer.concat([Buffer.from(state.epoch, 'hex'), iv, cipher.getAuthTag(), sealed]).toString('base64url');
}

/**
 * The sealed position; `'old'` for another epoch, null for anything else.
 * @param {FeedState} state
 * @param {unknown} text
 * @returns {Position | 'old' | null}
 */
function decodeCursor(state, text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.length <= HEADER) return null;
  if (bytes.subarray(0, 8).toString('hex') !== state.epoch) return 'old';
  try {
    const decipher = createDecipheriv('aes-256-gcm', cipherKey(state), bytes.subarray(8, 20), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(20, HEADER));
    const c = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(HEADER)), decipher.final()]).toString('utf8'));
    return { ...c, s: Number(c.s) };
  } catch {
    return null;
  }
}

/**
 * @param {ReturnType<typeof db.get>} database
 * @returns {FeedState}
 */
function feedState(database) {
  database.prepare('INSERT OR IGNORE INTO health_feed_state (id, epoch, secret) VALUES (1, ?, ?)')
    .run(randomBytes(8).toString('hex'), randomBytes(32).toString('hex'));
  database.prepare('DELETE FROM health_changes WHERE removed = 1 AND changed_at < ?').run(retentionStart());
  return database.prepare('SELECT epoch, secret, restored_at FROM health_feed_state WHERE id = 1').get();
}

/**
 * The highest sequence number ever given out.
 * @param {ReturnType<typeof db.get>} database
 * @returns {number}
 */
const headSeq = (database) => {
  const row = /** @type {{ seq: number } | undefined} */ (
    database.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'health_changes'").get());
  return row?.seq ?? 0;
};

/**
 * Is this request one for the feed? Without these parameters the list answers as always.
 * @param {any} req
 */
export const wantsFeed = (req) => req.query.cursor !== undefined || req.query.updated_since !== undefined;

/**
 * @param {any} req
 * @param {any} res
 * @param {'vital'|'activity'} kind
 */
export function answerFeed(req, res, kind) {
  const invalid = (/** @type {string} */ error) =>
    res.status(400).json({ error, code: 400, reason: 'health_sync_request_invalid' });
  const { cursor, updated_since: since, limit: rawLimit } = req.query;
  if (cursor !== undefined && since !== undefined) return invalid('Send either cursor or updated_since.');
  // A row that left a type or date filter would never be reported as gone; `latest` is another answer.
  if (['type', 'from', 'to', 'latest'].some((name) => req.query[name] !== undefined)) {
    return invalid('type, from, to and latest cannot be combined with cursor or updated_since.');
  }
  const limit = rawLimit === undefined ? FEED_DEFAULT_LIMIT : Number(/^\d+$/.test(rawLimit) ? rawLimit : NaN);
  if (!(limit >= 1 && limit <= FEED_MAX_LIMIT)) return invalid(`limit must be 1 to ${FEED_MAX_LIMIT}.`);

  const viewer = viewerId(req);
  const personId = req.query.user_id ? parseInt(req.query.user_id, 10) : 0;
  const database = db.get();
  const state = feedState(database);
  const head = headSeq(database);
  const access = createHash('sha256')
    .update(JSON.stringify([viewer, caredForIds(database, viewer).map(Number).sort((a, b) => a - b)]))
    .digest('base64url').slice(0, 16);
  // `t`: every removal past the position `s` is from this time or later.
  const here = (/** @type {number} */ s, /** @type {string} */ t) => encodeCursor(state, { k: kind, u: personId, a: access, s, t });
  const now = /** @type {string} */ (storedInstant(new Date().toISOString()));
  const oldest = retentionStart();
  const sweep = () => res.status(410).json({
    error: 'The changes since this position are no longer complete. Load the whole list, then continue from next_cursor.',
    code: 410,
    reason: 'health_sync_sweep_required',
    next_cursor: here(head, now),
  });

  let position;
  let knownFrom;
  if (cursor !== undefined) {
    const c = decodeCursor(state, cursor);
    if (!c) return invalid('Invalid cursor.');
    if (c === 'old') return sweep();
    if (c.k !== kind || c.u !== personId) return invalid('This cursor belongs to another list or user_id.');
    if (c.a !== access || c.t < oldest || c.s > head) return sweep();
    position = c.s;
    knownFrom = c.t;
  } else {
    const from = storedInstant(since);
    if (!from) return invalid('updated_since must be an ISO 8601 time with Z or an offset.');
    if (from < oldest || (state.restored_at && from <= state.restored_at)) return sweep();
    const { seq: first } = /** @type {{ seq: number | null }} */ (database
      .prepare('SELECT MIN(seq) AS seq FROM health_changes WHERE kind = ? AND changed_at >= ?')
      .get(kind, from));
    position = first === null ? head : first - 1;
    knownFrom = from;
  }

  // A removal entry carries the owner and the visibility the row had, so the
  // same clause answers "could you read it then" (c) and "can you now" (v).
  const readable = careAwareClause('v', viewer, personId || null);
  const then = careAwareClause('c', viewer, personId || null);
  const rows = /** @type {Record<string, any>[]} */ (database.prepare(`
    SELECT c.seq AS feed_seq, c.removed AS feed_removed, c.row_id AS feed_id, c.changed_at AS feed_at, v.*
    FROM health_changes c LEFT JOIN ${TABLES[kind]} v ON v.id = c.row_id
    WHERE c.kind = ? AND c.seq > ? AND (
      (c.removed = 0 AND v.id IS NOT NULL AND ${readable.sql})
      OR (c.removed = 1 AND ${then.sql} AND (v.id IS NULL OR NOT (${readable.sql})))
    )
    ORDER BY c.seq LIMIT ?
  `).all(kind, position, ...readable.params, ...then.params, ...readable.params, limit + 1));

  const hasMore = rows.length > limit;
  if (hasMore) rows.pop();
  /** @type {object[]} */
  const data = [];
  /** @type {{ id: number, deleted_at: string }[]} */
  const deleted = [];
  let lastSeq = position;
  let lastAt = knownFrom;
  for (const { feed_seq: seq, feed_removed: removed, feed_id: id, feed_at: at, ...row } of rows) {
    lastSeq = seq;
    lastAt = at;
    if (removed) deleted.push({ id, deleted_at: at });
    else data.push(row);
  }
  // The last page moves to the head: a quiet caller's position never ages out.
  const next = hasMore
    ? here(lastSeq, lastAt > knownFrom ? lastAt : knownFrom)
    : here(head, now);
  res.json({ data, deleted, next_cursor: next, has_more: hasMore });
}
