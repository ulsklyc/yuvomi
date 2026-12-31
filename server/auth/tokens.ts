/**
 * Modul: Auth - API-Tokens und Geraete-Credentials
 * Zweck: Lesen, Hashen und Pruefen der Tokens einer Anfrage (`Authorization:
 *        Bearer`, `X-API-Key`), die Allowlist der Auth-Routen fuer ein
 *        angemeldetes Geraet und die Authentifizierung per Token fuer
 *        `requireAuth`. Ohne Zustand: jede Funktion liest die laufende
 *        Datenbank beim Aufruf.
 * Abhängigkeiten: node:crypto, server/db.js, server/scopes.js,
 *        server/services/household-members.js, server/utils/session-lifetime.js
 */

import crypto from 'node:crypto';
import * as db from '../db.js';
import { parseScopes } from '../scopes.js';
import { activeAccountSql } from '../services/household-members.js';
import { SESSION_MAX_AGE_MS } from '../utils/session-lifetime.js';

/** Eine Zeile aus `api_tokens`, wie die Abfragen dieser Datei sie lesen. */
type ApiTokenRow = {
  id: number;
  name: string;
  token_prefix: string;
  created_by: number;
  creator_name?: string | null;
  effective_subject_user_id?: number | null;
  subject_user_id?: number | null;
  subject_name?: string | null;
  scopes: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  usable?: number;
  last_used_at: string | null;
  created_at: string;
};

/** Was die Token-Helfer von einer Express-Anfrage lesen und setzen. */
type TokenRequest = {
  headers: { authorization?: string; 'x-api-key'?: unknown; 'api-key'?: unknown };
  session?: { userId?: number | null };
  apiToken?: ReturnType<typeof publicApiToken>;
  user?: Record<string, unknown>;
};

// Präfix für NEUE API-Tokens. Bereits ausgegebene `oikos_`-Tokens bleiben gültig:
// validiert wird über den Hash des gesamten Tokens, nicht über den Präfix.
export const API_TOKEN_PREFIX = 'yuvomi_';
// Ein angemeldetes Geraet laeuft ab wie eine Sitzung, dieselbe Zahl.
const DEVICE_IDLE_DAYS = Math.round(SESSION_MAX_AGE_MS / (24 * 60 * 60 * 1000));

export function hashApiToken(token: string) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/** The value of an `Authorization: Bearer` header, or null without one. */
export function bearerToken(req: TokenRequest): string | null {
  const auth = req.headers.authorization || '';
  return auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : null;
}

/** Was this value ever issued as an API token or device credential? Revoked and expired ones count. */
export function isKnownApiToken(token: string): boolean {
  return Boolean(db.get().prepare('SELECT 1 FROM api_tokens WHERE token_hash = ?').get(hashApiToken(token)));
}

function extractApiToken(req: TokenRequest) {
  const bearer = bearerToken(req);
  if (bearer !== null) return bearer;
  return String(req.headers['x-api-key'] || req.headers['api-key'] || '').trim();
}

export function publicApiToken(row: ApiTokenRow) {
  return {
    id: row.id,
    name: row.name,
    token_prefix: row.token_prefix,
    created_by: row.created_by,
    creator_name: row.creator_name,
    subject_user_id: row.effective_subject_user_id ?? row.subject_user_id ?? row.created_by,
    subject_name: row.subject_name ?? row.creator_name,
    scopes: parseScopes(row.scopes),
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
    // Das Urteil des SERVERS, ob das Token noch gilt (D#1672, Codex zu #1681).
    // Die Oberflaeche teilt ihre Liste danach - entschiede sie mit der Uhr des
    // Browsers, hielte ein vorgehendes Geraet ein Token fuer abgelaufen, boete
    // nur "Entfernen" an, bekaeme 409 und koennte es auch nicht widerrufen.
    // `usable` kommt aus `apiTokenUsableSql()`; wo eine Abfrage es nicht
    // mitliefert, fehlt das Feld, statt etwas zu behaupten.
    ...(row.usable === undefined ? {} : { active: row.usable === 1 }),
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
}

/**
 * Liest die Scopes eines mitgeschickten API-Tokens, OHNE `last_used_at` zu
 * beruehren - reiner Lesepfad fuer das Auth-Router-Gate unten (die volle
 * Authentifizierung inkl. Update macht spaeter `requireAuth` pro Route).
 * Rueckgabe:
 *   - `undefined` = kein/kein gueltiges Token (Session- oder oeffentliche Route)
 *   - `null`      = gueltiges, aber UNGESCOPTES Token (Legacy, voller Zugriff)
 *   - `string[]`  = die gewaehrten Scopes eines gescopten Tokens
 * @param {import('express').Request} req
 * @returns {string[]|null|undefined}
 */
export function requestTokenScopes(req: TokenRequest): string[] | null | undefined {
  const token = extractApiToken(req);
  if (!token) return undefined;
  const row = db.get().prepare(`
    SELECT scopes FROM api_tokens
    WHERE token_hash = ?
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  `).get(hashApiToken(token));
  if (!row) return undefined;
  return parseScopes(row.scopes);
}

/**
 * Traegt die Anfrage ein gueltiges Device Credential? Fuer das Tor unten, das
 * vor `requireAuth` steht und deshalb selbst nachsehen muss. Ein abgelaufenes
 * zaehlt nicht: es soll seine 401 von `requireAuth` bekommen, nicht eine 403,
 * die "du darfst das nicht" sagt, wo "melde dich an" stimmt.
 */
export function requestHasDeviceCredential(req: TokenRequest) {
  const token = extractApiToken(req);
  if (!token) return false;
  return Boolean(db.get().prepare(`
    SELECT 1 FROM api_tokens t
    WHERE t.token_hash = ? AND t.kind = 'device' AND ${apiTokenUsableSql('t')}
  `).get(hashApiToken(token)));
}

/**
 * Was ein angemeldetes Geraet von `/auth` erreicht. Eine Allowlist: eine neue
 * Konto-Route ist fuer ein Geraet zu, bis jemand sie hier eintraegt. Ein
 * gestohlenes Credential aendert weder Passwort noch E-Mail noch den zweiten
 * Faktor. Die Pfade sind relativ zum Mount, wie `req.path` hier.
 */
const DEVICE_AUTH_ROUTES: [string, RegExp][] = [
  ['GET', /^\/me$/],
  ['GET', /^\/users$/],
  ['GET', /^\/oidc\/config$/],
  ['POST', /^\/logout$/],
  ['GET', /^\/devices$/],
  ['DELETE', /^\/devices\/[^/]+$/],
];

export function deviceMayUseAuthRoute(method: string, path: string) {
  return DEVICE_AUTH_ROUTES.some(([allowed, pattern]) => allowed === method && pattern.test(path));
}

/**
 * Jedes Konto, als das `requireAuth` diese Anfrage fuehren KOENNTE. Fuer das
 * Tor unten, das VOR `requireAuth` steht und deshalb selbst nachsehen muss -
 * ohne dessen Nebenwirkungen (`last_used_at`, Cookie-Auffrischung, 401).
 *
 * BEWUSST NICHT "das eine Konto, das `requireAuth` waehlen wird". Diese Wahl
 * hier nachzubauen hiesse, jede ihrer Bedingungen (Widerruf, Ablauf, Leerlauf,
 * ehemaliger Aussteller oder Subjekt) ein zweites Mal zu fuehren, und die
 * Fassung, die zurueckbleibt, oeffnet eine Luecke: haelt das Tor ein Token fuer
 * gueltig, das `requireAuth` verwirft, sieht es den Token-Inhaber, und
 * `requireAuth` faellt danach auf die Sitzung eines Gasts zurueck (Review zu
 * GHSA-q7gc-2cc9-w8fj, gemessen). Deshalb zaehlen hier die Sitzung UND jede
 * Token-Zeile zum mitgeschickten Wert, ob brauchbar oder nicht. Ist eines
 * davon ein Gast, sperrt das Tor - die engere Antwort.
 *
 * Ein Display-Cookie wird nicht aufgeloest: ein Display ist nie ein
 * Ausgaben-Gast, und das Tor hat fuer Displays seinen eigenen Riegel.
 * @returns {number[]}
 */
export function requestCandidateUserIds(req: TokenRequest): number[] {
  const ids: number[] = [];
  if (req.session?.userId != null) ids.push(req.session.userId);
  const token = extractApiToken(req);
  if (token) {
    const row = db.get().prepare(`
      SELECT t.subject_user_id, t.created_by FROM api_tokens t WHERE t.token_hash = ?
    `).get(hashApiToken(token));
    if (row) ids.push(row.subject_user_id ?? row.created_by);
  }
  return ids;
}

/**
 * Wann ein API-Token noch gilt: nicht widerrufen und nicht abgelaufen. Ein
 * angemeldetes Geraet laeuft wie eine Sitzung nach 90 Tagen ohne Benutzung ab,
 * dieselbe Zahl aus derselben Quelle.
 *
 * EINE Schreibweise fuer zwei Stellen (D#1672): die Anmeldung laesst genau
 * diese Tokens durch, und `POST /api-tokens/:id/remove` loescht genau die
 * anderen. Stuenden dort zwei Fassungen, koennte eine davon ein Token fuer
 * tot halten, mit dem sich noch jemand anmeldet - und die Zeile samt
 * Widerrufszeitpunkt waere weg, waehrend das Credential noch gilt.
 * @param {string} alias - Tabellenalias von `api_tokens` in der Abfrage
 */
export function apiTokenUsableSql(alias: string) {
  return `(${alias}.revoked_at IS NULL
      AND (${alias}.expires_at IS NULL OR ${alias}.expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      AND (${alias}.kind != 'device'
        OR COALESCE(${alias}.last_used_at, ${alias}.created_at)
          > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-${DEVICE_IDLE_DAYS} days')))`;
}

export function authenticateApiToken(req: TokenRequest) {
  const token = extractApiToken(req);
  if (!token) return null;

  const tokenHash = hashApiToken(token);
  const row = db.get().prepare(`
    SELECT t.*,
      subject.id AS effective_subject_user_id,
      subject.role, subject.username, subject.display_name, subject.avatar_color,
      subject.avatar_data, subject.family_role,
      creator.display_name AS creator_name,
      subject.display_name AS subject_name
    FROM api_tokens t
    JOIN users subject ON subject.id = COALESCE(t.subject_user_id, t.created_by)
      -- EIN TOKEN HANDELT ALS SEIN SUBJEKT, UND EIN EHEMALIGER HANDELT NICHT
      -- MEHR (#1381). Das Deaktivieren widerruft die Tokens des Kontos in
      -- derselben Transaktion; diese Zeile haelt, was der Widerruf verspricht,
      -- auch fuer eine Token-Zeile, die danach entsteht oder aus einer
      -- Sicherung zurueckkommt.
      AND ${activeAccountSql('subject')}
    JOIN users creator ON creator.id = t.created_by
      -- Dasselbe fuer den AUSSTELLER: den Klartext eines Tokens sieht nur er,
      -- also ist ein Token eines Ehemaligen ein Geheimnis in seiner Hand, auch
      -- wenn es als ein anderes Konto handelt.
      AND ${activeAccountSql('creator')}
      -- Fuer ein ANDERES Konto handelt es nur, solange der Aussteller
      -- Administrator ist: nur der darf es ausstellen. Das eigene Token bleibt
      -- und traegt die Rolle, die sein Subjekt jetzt hat. Die Herabstufung
      -- widerruft (users-shared.ts, revokeIssuedAccess); diese Zeile haelt es
      -- auch fuer eine Zeile aus einer Sicherung.
      AND (creator.id = subject.id OR creator.role = 'admin')
    WHERE t.token_hash = ?
      AND ${apiTokenUsableSql('t')}
  `).get(tokenHash);
  if (!row) return null;

  // Buchfuehrung, kein Teil der Anfrage: waehrend eines Restores (#1431)
  // entfaellt sie, statt jeden Token-Aufruf mit 500 zu beenden.
  if (!db.isRestoreRunning()) {
    db.get().prepare(`
      UPDATE api_tokens SET last_used_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?
    `).run(row.id);
  }

  req.apiToken = publicApiToken(row);
  req.user = {
    id: row.effective_subject_user_id,
    username: row.username,
    display_name: row.display_name,
    avatar_color: row.avatar_color,
    avatar_data: row.avatar_data,
    role: row.role,
    family_role: row.family_role,
  };
  return row;
}
