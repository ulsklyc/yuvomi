/** Native passkeys. Origin and RP come only from the administrator's BASE_URL. */
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { withTx } from '../db/tx.ts';

/** @typedef {ReturnType<typeof import('../db.js').get>} Database */
/** @typedef {{ id: number, username: string, display_name: string }} PasskeyUser */
/** @typedef {{ credential_id: string, transports: string }} StoredCredential */

export const CHALLENGE_TTL_MS = 5 * 60_000;
const WINDOW_MS = CHALLENGE_TTL_MS;
const MAX_PASSKEYS = 10;
const MAX_ANONYMOUS_CHALLENGES_PER_CLIENT = 20;
/** @param {string} id */
const sessionHash = id => createHash('sha256').update(String(id)).digest('hex');
export class PasskeyVerificationError extends Error {
  constructor(reason = 'credential_invalid') {
    super('Passkey verification failed.');
    this.name = 'PasskeyVerificationError';
    this.reason = reason;
  }
}
/** @param {string} [reason] */
const fail = reason => new PasskeyVerificationError(reason);
/** @template O, R
 * @param {(options: O) => Promise<R>} verify
 * @param {O} options
 */
async function verifyCredential(verify, options) {
  try { return await verify(options); }
  catch { throw fail('credential_verification'); }
}

export function configuration() {
  if (process.env.PASSKEYS_ENABLED === 'false') return null;
  try {
    const url = new URL(process.env.BASE_URL ?? '');
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || isIP(url.hostname)) return null;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost')) return null;
    return { origin: url.origin, rpID: url.hostname, rpName: 'Yuvomi' };
  } catch { return null; }
}

function config() {
  const value = configuration();
  if (!value) throw fail();
  return value;
}

/** @param {Database} database
 * @param {number} userId
 */
export function list(database, userId) {
  return database.prepare('SELECT id, name, created_at, last_used_at FROM user_passkeys WHERE user_id = ? ORDER BY id').all(userId);
}

/** @param {Database} database
 * @param {number} userId
 * @param {number} id
 */
export function remove(database, userId, id) {
  return database.prepare('DELETE FROM user_passkeys WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

/** @param {Database} database
 * @param {number} userId
 * @returns {number} how many passkeys were removed
 */
export function revokeAll(database, userId) {
  // Rotating the opaque handle also invalidates registration already verifying.
  return withTx(database, () => {
    const { changes } = database.prepare('DELETE FROM user_passkeys WHERE user_id = ?').run(userId);
    database.prepare('DELETE FROM user_passkey_handles WHERE user_id = ?').run(userId);
    database.prepare('DELETE FROM passkey_challenges WHERE user_id = ?').run(userId);
    return Number(changes);
  });
}

/**
 * How many passkeys the account holds. A path that revokes them all asks first,
 * so the sign-in history can say they went (#3002 takeover).
 * @param {Database} database
 * @param {number} userId
 * @returns {number}
 */
export function count(database, userId) {
  return Number(/** @type {{ n: number }} */ (database.prepare('SELECT count(*) AS n FROM user_passkeys WHERE user_id = ?').get(userId)).n);
}

/** @param {Database} database
 * @param {string} sessionId
 * @param {"register" | "authenticate"} operation
 * @param {string} challenge
 * @param {number|null} [userId]
 * @param {string} [clientId]
 */
function remember(database, sessionId, operation, challenge, userId = null, clientId = sessionId) {
  withTx(database, () => {
    database.prepare('DELETE FROM passkey_challenges WHERE expires_at <= ?').run(Date.now());
    database.prepare('DELETE FROM passkey_challenges WHERE session_hash = ? AND operation = ?').run(sessionHash(sessionId), operation);
    if (userId === null) {
      // A client can only evict its own anonymous ceremonies, never another
      // household member's sign-in or authenticated registration/reauthentication.
      database.prepare(`DELETE FROM passkey_challenges WHERE rowid IN (
        SELECT rowid FROM passkey_challenges WHERE user_id IS NULL AND client_hash = ?
        ORDER BY expires_at DESC, rowid DESC LIMIT -1 OFFSET ?
      )`).run(sessionHash(clientId), MAX_ANONYMOUS_CHALLENGES_PER_CLIENT - 1);
    }
    database.prepare('INSERT INTO passkey_challenges (challenge, session_hash, operation, user_id, expires_at, client_hash) VALUES (?, ?, ?, ?, ?, ?)')
      .run(challenge, sessionHash(sessionId), operation, userId, Date.now() + WINDOW_MS, sessionHash(clientId));
  });
}

// DELETE RETURNING consumes before any asynchronous verification: concurrent
// requests cannot both spend the same challenge, even with stale session copies.
/** @param {Database} database
 * @param {string} sessionId
 * @param {"register" | "authenticate"} operation
 * @param {number|null} [userId]
 */
function consume(database, sessionId, operation, userId = null) {
  const row = database.prepare('DELETE FROM passkey_challenges WHERE session_hash = ? AND operation = ? RETURNING *')
    .get(sessionHash(sessionId), operation);
  if (!row || row.expires_at <= Date.now() || row.user_id !== userId) throw fail('challenge_invalid');
  return row.challenge;
}

/** @param {Database} database
 * @param {number} userId
 */
function handle(database, userId) {
  database.prepare('INSERT OR IGNORE INTO user_passkey_handles (user_id, user_handle) VALUES (?, ?)')
    .run(userId, randomBytes(32).toString('base64url'));
  return database.prepare('SELECT user_handle FROM user_passkey_handles WHERE user_id = ?').get(userId).user_handle;
}

/** @param {Database} database
 * @param {PasskeyUser} user
 * @param {string} sessionId
 */
export async function beginRegistration(database, user, sessionId) {
  const cfg = config();
  if (list(database, user.id).length >= MAX_PASSKEYS) throw fail();
  const credentials = database.prepare('SELECT credential_id, transports FROM user_passkeys WHERE user_id = ?').all(user.id);
  const userHandle = handle(database, user.id);
  const options = await generateRegistrationOptions({
    rpName: cfg.rpName, rpID: cfg.rpID, userName: user.username,
    userDisplayName: user.display_name, userID: Buffer.from(userHandle, 'base64url'),
    attestationType: 'none', timeout: WINDOW_MS,
    supportedAlgorithmIDs: [-7, -257],
    excludeCredentials: credentials.map(/** @param {StoredCredential} row */ row => ({ id: row.credential_id, transports: JSON.parse(row.transports) })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  if (database.prepare('SELECT user_handle FROM user_passkey_handles WHERE user_id = ?').get(user.id)?.user_handle !== userHandle) throw fail();
  remember(database, sessionId, 'register', options.challenge, user.id);
  return options;
}

/** @param {Database} database
 * @param {number} userId
 * @param {string} sessionId
 * @param {import("@simplewebauthn/server").RegistrationResponseJSON} response
 * @param {string} name
 * @param {() => boolean} [isAllowed]
 * @param {() => void} [onRegistered]
 */
export async function finishRegistration(database, userId, sessionId, response, name, isAllowed = () => true, onRegistered) {
  const cfg = config();
  const userHandle = database.prepare('SELECT user_handle FROM user_passkey_handles WHERE user_id = ?').get(userId)?.user_handle;
  const challenge = consume(database, sessionId, 'register', userId);
  if (!userHandle) throw fail();
  if (!name.trim()) throw fail();
  const result = await verifyCredential(verifyRegistrationResponse, {
    response, expectedChallenge: challenge, expectedOrigin: cfg.origin,
    expectedRPID: cfg.rpID, requireUserVerification: true,
    supportedAlgorithmIDs: [-7, -257],
  });
  if (!result.verified || !result.registrationInfo) throw fail();
  const { credential } = result.registrationInfo;
  const transports = (response.response.transports ?? []).filter(t => ['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'].includes(t));
  withTx(database, () => {
    if (!isAllowed() || database.prepare('SELECT user_handle FROM user_passkey_handles WHERE user_id = ?').get(userId)?.user_handle !== userHandle
        || list(database, userId).length >= MAX_PASSKEYS) throw fail();
    database.prepare('INSERT INTO user_passkeys (user_id, credential_id, public_key, counter, transports, name) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, credential.id, Buffer.from(credential.publicKey), credential.counter, JSON.stringify(transports), name.trim());
    onRegistered?.();
  });
}

/** @param {Database} database
 * @param {string} sessionId
 * @param {number|null} [userId]
 * @param {string} [clientId]
 */
export async function beginAuthentication(database, sessionId, userId = null, clientId = sessionId) {
  const cfg = config();
  const credentials = userId === null ? null : database.prepare('SELECT credential_id, transports FROM user_passkeys WHERE user_id = ?').all(userId);
  if (credentials && !credentials.length) throw fail();
  const options = await generateAuthenticationOptions({ rpID: cfg.rpID, userVerification: 'required', timeout: WINDOW_MS,
    ...(credentials ? { allowCredentials: credentials.map(/** @param {StoredCredential} row */ row => ({ id: row.credential_id, transports: JSON.parse(row.transports) })) } : {}),
  });
  // A non-null user binding distinguishes reauthentication from anonymous sign-in.
  remember(database, sessionId, 'authenticate', options.challenge, userId, clientId);
  return options;
}

/** @param {Database} database
 * @param {string} sessionId
 * @param {import("@simplewebauthn/server").AuthenticationResponseJSON} response
 * @param {number|null} [userId]
 */
export async function finishAuthentication(database, sessionId, response, userId = null) {
  const cfg = config();
  const challenge = consume(database, sessionId, 'authenticate', userId);
  const row = database.prepare(`SELECT p.*, h.user_handle FROM user_passkeys p
    JOIN user_passkey_handles h ON h.user_id = p.user_id WHERE p.credential_id = ?`).get(response.id);
  if (!row || (userId !== null && row.user_id !== userId)) throw fail();
  // With allowCredentials the authenticator may omit the handle; ownership is
  // then bound by both the challenge and credential row to the signed-in user.
  const receivedHandle = response.response?.userHandle;
  if (receivedHandle !== row.user_handle && !(userId !== null && receivedHandle == null)) throw fail();
  const result = await verifyCredential(verifyAuthenticationResponse, {
    response, expectedChallenge: challenge, expectedOrigin: cfg.origin, expectedRPID: cfg.rpID,
    credential: { id: row.credential_id, publicKey: new Uint8Array(row.public_key), counter: row.counter, transports: JSON.parse(row.transports) },
    requireUserVerification: true,
  });
  if (!result.verified) throw fail();
  // A concurrent use or deletion must not be overwritten after verification.
  const changed = database.prepare(`UPDATE user_passkeys SET counter = ?, last_used_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ? AND counter = ?`)
    .run(result.authenticationInfo.newCounter, row.id, row.counter).changes;
  if (!changed) throw fail();
  // From the authenticator data just verified, never from a field the client names (#3568).
  return { userId: row.user_id, userVerified: result.authenticationInfo.userVerified === true, createdAt: row.created_at };
}
