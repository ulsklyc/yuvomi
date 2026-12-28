/**
 * Modul: Password-Reset-Service
 * Zweck: Sichere Reset-Tokens erzeugen (nur Hash gespeichert), prüfen, verbrauchen
 *        und abgelaufene Tokens aufräumen.
 * Abhängigkeiten: node:crypto. Die Verbindung kommt pro Aufruf als erster
 *        Parameter vom Aufrufer; der Service merkt sich keine.
 */
import crypto from 'node:crypto';
import { createLogger } from '../logger.js';
import { emailMatchKey } from '../utils/email-match.js';

const log = createLogger('PasswordReset');
const TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Ends the open reset link of an account: with a new password, a sign-out
 * elsewhere, a new address.
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {number} userId
 */
export function endResetLinks(db, userId) {
  db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(userId);
}

/**
 * The link was sent to the address the account had. If that is no longer its
 * address, the link in the old mailbox ends. Called where the address is written.
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {number} userId
 * @param {unknown} before
 * @param {unknown} after
 */
export function endResetLinksOnNewAddress(db, userId, before, after) {
  if (emailMatchKey(before) !== emailMatchKey(after)) endResetLinks(db, userId);
}

export function createPasswordResetService({ now = () => Date.now() } = {}) {
  function hash(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /**
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {number} userId
   */
  function createToken(db, userId) {
    // One active token per user: drop any prior ones first.
    endResetLinks(db, userId);
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = now() + TOKEN_TTL_MS;
    db.prepare(
      'INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)'
    ).run(userId, hash(token), expiresAt);
    return { token, expiresAt };
  }

  /**
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {string} token
   */
  function verifyToken(db, token) {
    if (!token) return null;
    const row = db.prepare(
      'SELECT user_id, expires_at FROM password_resets WHERE token_hash = ?'
    ).get(hash(token));
    if (!row) return null;
    if (row.expires_at <= now()) return null;
    return row.user_id;
  }

  /**
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {string} token
   */
  function consumeToken(db, token) {
    db.prepare('DELETE FROM password_resets WHERE token_hash = ?').run(hash(token));
  }

  /**
   * Loest einen Token ein: loescht ihn, sofern er noch da und nicht abgelaufen
   * ist. true nur fuer genau den einen Aufruf, der die Zeile entfernt hat -
   * ein zweiter Antrag mit demselben Token bekommt false (#2938).
   *
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {string} token
   * @returns {boolean}
   */
  function redeemToken(db, token) {
    if (!token) return false;
    const info = db.prepare(
      'DELETE FROM password_resets WHERE token_hash = ? AND expires_at > ?'
    ).run(hash(token), now());
    return info.changes === 1;
  }

  /**
   * @param {ReturnType<typeof import('../db.js').get>} db
   */
  function cleanupExpired(db) {
    const info = db.prepare('DELETE FROM password_resets WHERE expires_at <= ?').run(now());
    if (info.changes) log.info(`Cleaned up ${info.changes} expired reset token(s)`);
    return info.changes;
  }

  return { createToken, verifyToken, consumeToken, redeemToken, cleanupExpired };
}

export const passwordResetService = createPasswordResetService();
