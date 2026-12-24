/**
 * Modul: Einladungs-Service
 * Zweck: Einladungs-Tokens erzeugen (nur Hash gespeichert), prüfen, als eingelöst
 *        markieren, widerrufen, offene auflisten und abgelaufene aufräumen.
 * Abhängigkeiten: node:crypto, account-state.js (reiner SQL-Text). Die Verbindung kommt pro Aufruf als erster
 *        Parameter vom Aufrufer; der Service merkt sich keine.
 */
import crypto from 'node:crypto';
import { createLogger } from '../logger.js';
import { activeAccountSql } from './account-state.js';

const log = createLogger('Invites');
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Spalten, die nach außen dürfen: token_hash ist hier bewusst nicht dabei.
// `permissions` schon: die Startrechte einer offenen Einladung sind das, was
// der Admin gewählt hat, und die Liste offener Einladungen darf sie zeigen
// (#869). Sie enthalten keine Geheimnisse, nur Modulschlüssel.
const PUBLIC_COLUMNS = `id, email, username, display_name, role, family_role,
  permissions, created_by, expires_at, accepted_at, accepted_user_id, revoked_at,
  created_at`;

// Eine Einladung gilt nur, solange die Person, die sie ausgestellt hat, das noch
// duerfte: ein aktives Konto mit Administratorrolle. Herabstufen und
// Deaktivieren widerrufen sie; diese Bedingung haelt es auch fuer eine Zeile aus
// einer Sicherung. Ohne Aussteller (geloeschtes Konto) gilt sie nicht.
const ISSUER_STILL_ADMIN = `EXISTS (
    SELECT 1 FROM users issuer
     WHERE issuer.id = invites.created_by AND issuer.role = 'admin' AND ${activeAccountSql('issuer')}
  )`;

export function createInviteService({ now = () => Date.now() } = {}) {
  function hash(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  // Gleiches Format wie der created_at-Default der Tabelle (ohne Millisekunden).
  function stamp() {
    return new Date(now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  /**
   * `permissions` ist das AUFGELOESTE Startrechte-Set als JSON-Text oder null
   * (#869). null heisst "nichts eigenes" und ist das Verhalten aller
   * Einladungen, die vor Migration 171 entstanden sind - die Spalte ist
   * nullable, damit dieser Fall keinen Wert braucht, den jemand deuten muss.
   *
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {{ email?: string|null, username?: string|null, displayName?: string|null, role?: string, familyRole?: string, createdBy?: number|null, permissions?: string|null }} [options]
   */
  function createInvite(db, {
    email = null, username = null, displayName = null,
    role = 'member', familyRole = 'other', createdBy = null, permissions = null,
  } = {}) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = now() + INVITE_TTL_MS;
    const info = db.prepare(`
      INSERT INTO invites (token_hash, email, username, display_name, role,
                           family_role, permissions, created_by, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(hash(token), email, username, displayName, role, familyRole,
           permissions, createdBy, expiresAt);
    return { token, id: Number(info.lastInsertRowid), expiresAt };
  }

  /**
   * Liefert die Einladung nur, wenn sie einlösbar ist. Alle vier Ausschlussgründe
   * gehören hierher: ein vergessener Zweig macht Einladungen mehrfach einlösbar.
   *
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {string|undefined} token
   */
  function verifyToken(db, token) {
    if (!token) return null;
    const row = db.prepare(
      `SELECT ${PUBLIC_COLUMNS} FROM invites WHERE token_hash = ? AND ${ISSUER_STILL_ADMIN}`
    ).get(hash(token));
    if (!row) return null;                    // unbekannt, oder der Aussteller duerfte es nicht mehr
    if (row.expires_at <= now()) return null; // abgelaufen
    if (row.accepted_at) return null;         // bereits eingelöst
    if (row.revoked_at) return null;          // widerrufen
    return row;
  }

  /**
   * Markiert die Einladung als eingelöst. Die Bedingungen stehen im WHERE, damit
   * der Aufrufer den Ausgang an `changes` erkennt: zwei parallele Einlösungen
   * desselben Tokens sehen so nur einmal changes === 1.
   *
   * Der Ablauf gehört mit ins WHERE, obwohl verifyToken ihn schon geprüft hat:
   * dazwischen liegt beim Einlösen ein Passwort-Hash (Argon2id, rund 20 ms), und in dem
   * Fenster darf die Frist nicht stillschweigend überschritten werden.
   *
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {string} token
   * @param {number|null} userId
   */
  function markAccepted(db, token, userId) {
    const info = db.prepare(`
      UPDATE invites SET accepted_at = ?, accepted_user_id = ?
      WHERE token_hash = ? AND accepted_at IS NULL AND revoked_at IS NULL
        AND expires_at > ? AND ${ISSUER_STILL_ADMIN}
    `).run(stamp(), userId, hash(token), now());
    return info.changes;
  }

  /**
   * Widerruft eine offene Einladung. Kein DELETE: die Spur bleibt erhalten.
   *
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {number} id
   */
  function revoke(db, id) {
    const info = db.prepare(`
      UPDATE invites SET revoked_at = ?
      WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL
    `).run(stamp(), id);
    return info.changes;
  }

  /**
   * Widerruft alle offenen Einladungen, die dieses Konto ausgestellt hat.
   *
   * @param {ReturnType<typeof import('../db.js').get>} db
   * @param {number} userId
   */
  function revokeOpenBy(db, userId) {
    return db.prepare(`
      UPDATE invites SET revoked_at = ?
      WHERE created_by = ? AND accepted_at IS NULL AND revoked_at IS NULL
    `).run(stamp(), userId).changes;
  }

  /**
   * Offene (nicht eingelöste, nicht widerrufene, nicht abgelaufene) Einladungen.
   *
   * @param {ReturnType<typeof import('../db.js').get>} db
   */
  function listOpen(db) {
    return db.prepare(`
      SELECT ${PUBLIC_COLUMNS} FROM invites
      WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
        AND ${ISSUER_STILL_ADMIN}
      ORDER BY created_at DESC, id DESC
    `).all(now());
  }

  /**
   * Räumt abgelaufene Einladungen ab, die nie zu etwas geführt haben.
   * Eingelöste und widerrufene bleiben: beide sind eine Entscheidung, die jemand
   * getroffen hat ("wer hat wen eingeladen", "wer hat das zurückgenommen"), und
   * revoke() löscht aus genau diesem Grund nicht. Ein Aufräumjob, der sie später
   * doch entfernt, hebt die Entscheidung nachträglich auf.
   *
   * @param {ReturnType<typeof import('../db.js').get>} db
   */
  function cleanupExpired(db) {
    const info = db.prepare(
      'DELETE FROM invites WHERE expires_at <= ? AND accepted_at IS NULL AND revoked_at IS NULL'
    ).run(now());
    if (info.changes) log.info(`Cleaned up ${info.changes} expired invite(s)`);
    return info.changes;
  }

  return { createInvite, verifyToken, markAccepted, revoke, revokeOpenBy, listOpen, cleanupExpired };
}

export const inviteService = createInviteService();
