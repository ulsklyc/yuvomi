/**
 * Modul: Auth - Routen angemeldete Geraete
 * Zweck: `/devices*` (Device Credential aus einer Sitzung, Kopplungscode,
 *        Liste und Widerruf der eigenen Geraete) und
 *        `POST /users/:id/devices/sign-out` des Auth-Routers. Ein Builder, an
 *        der bisherigen Stelle der Fassade aufgerufen. Ohne Zustand: Limiter
 *        und `requireAuth` kommen aus der Fassade.
 * Abhängigkeiten: server/db.js, server/services/device-pairing.js,
 *        server/auth/tokens.ts, server/auth/users-shared.ts,
 *        server/auth/require-auth.ts
 */

import crypto from 'node:crypto';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { csrfMiddleware } from '../../middleware/csrf.js';
import { isHouseholdMember } from '../../services/household-members.js';
import {
  devicePairingLink, isInstanceOrigin, issueDevicePairingCode, spendDevicePairingCode,
} from '../../services/device-pairing.js';
import { qrToDataUrl } from '../../utils/qrcode.js';
import { requireAdmin } from '../../middleware/require-admin.js';
import { validateRequest } from '../../api/validate-request.ts';
import { DEVICE_ID_PATTERN, DEVICE_NAME_MAX, DEVICE_PLATFORM_PATTERN } from '../../services/auth-fields.js';
import { API_TOKEN_PREFIX, apiTokenUsableSql, hashApiToken } from '../tokens.ts';
import { canSignIn, invalidateUserSessions } from '../users-shared.ts';
import * as passkeys from '../../services/passkeys.js';
import { actorFor, recordSignInChange, sendSignInChangePush } from '../../services/sign-in-changes.js';
import { renewFeedAddresses } from '../../services/user-removal.js';
import { requireBrowserSession, requireSignInSession } from '../require-auth.ts';

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;
type TargetRouter = any;
type DeviceCredential = { id: number, credential: string };

/**
 * Die eigenen Geraete gehoeren der Person selbst, und ein API-Token ist das
 * nicht: ein Admin kann eines mit dem `subject_user_id` eines Mitglieds
 * ausstellen und handelte damit als dieses Mitglied. Die Geraeteliste wuerde so
 * doch zur Auskunft, die `POST /users/:id/devices/sign-out` bewusst nicht gibt.
 */
function refuseIntegrationToken(req: any, res: any, next: () => void) {
  if (req.authMethod === 'api_token' && req.authDeviceId == null) {
    return res.status(403).json({
      error: 'An API token cannot manage signed-in devices.', code: 403, reason: 'session_required',
    });
  }
  next();
}

/** Was eine Person ueber ein eigenes Geraet erfaehrt. Nie das Geheimnis. */
function publicDevice(row: any, currentId: number | null = null) {
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
    current: row.id === currentId,
  };
}

/**
 * Die Angaben eines Geraets, fuer die Anmeldung und fuer die Kopplung.
 * @returns {{ name: string, platform: string, deviceId: string }|{ error: string }}
 */
const DEVICE_PLATFORM_RE = new RegExp(DEVICE_PLATFORM_PATTERN);

const DEVICE_ID_RE = new RegExp(DEVICE_ID_PATTERN);

function readDeviceFields(body: any): any {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const platform = body?.platform;
  const deviceId = body?.device_id;
  if (!name || name.length > DEVICE_NAME_MAX) return { error: 'name must be between 1 and 100 characters.' };
  if (typeof platform !== 'string' || !DEVICE_PLATFORM_RE.test(platform)) {
    return { error: 'platform must be a short lowercase name.' };
  }
  if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) {
    return { error: 'device_id must be between 8 and 128 plain characters.' };
  }
  return { name, platform, deviceId };
}

/** Darf diese Person ein Geraet haben? Eine `users`-Zeile ist noch kein Mitglied. */
function mayHaveDevice(userId: number) {
  const database = db.get();
  return canSignIn(database, userId) && isHouseholdMember(database, userId);
}

/**
 * Stellt ein Credential aus und ersetzt ein aktives mit derselben `device_id`.
 * Laeuft in der Transaktion des Aufrufers.
 * @returns {{ id: number, credential: string }} der Klartext, genau einmal
 */
function issueDeviceCredential(userId: number, { name, platform, deviceId }: { name: string, platform: string, deviceId: string }) {
  const credential = API_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  db.get().prepare(`
    UPDATE api_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE kind = 'device' AND subject_user_id = ? AND device_id = ? AND revoked_at IS NULL
  `).run(userId, deviceId);
  const id = db.get().prepare(`
    INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id, kind, platform, device_id)
    VALUES (?, ?, ?, ?, ?, 'device', ?, ?)
  `).run(
    name, hashApiToken(credential), credential.slice(0, 12), userId, userId, platform, deviceId,
  ).lastInsertRowid;
  return { id, credential };
}

/** Setzt `revoked_at` auf einem eigenen, noch gueltigen Geraet. */
function revokeOwnDevice(userId: number, id: number) {
  return db.get().prepare(`
    UPDATE api_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE id = ? AND kind = 'device' AND subject_user_id = ? AND revoked_at IS NULL
  `).run(id, userId).changes;
}

/**
 * Registriert die `/devices*`-Routen und `POST /users/:id/devices/sign-out`
 * (hinter den `/2fa*`-Routen, vor `GET /users`).
 */
export function buildDeviceRoutes(targetRouter: TargetRouter, { requireAuth, devicePairingLimiter, sessionRevokeLimiter }: {
  requireAuth: Middleware, devicePairingLimiter: Middleware, sessionRevokeLimiter: Middleware,
}) {
  /**
   * POST /api/v1/auth/devices
   * Tauscht eine Browser- oder App-Sitzung gegen ein Device Credential. Der
   * Klartext steht genau einmal in dieser Antwort.
   * Body: { name, platform, device_id }
   *
   * NUR AUS EINER SITZUNG. So laufen Rate-Limit, zweiter Faktor und `canSignIn`
   * ueber die vorhandenen Wege, und ein verlorenes Telefon stellt kein weiteres
   * Credential aus: ein Widerruf bliebe sonst wirkungslos.
   *
   * DIESELBE `device_id` ERSETZT. Eine Neuanmeldung auf demselben Telefon laesst
   * kein zweites gueltiges Credential zurueck.
   */
  targetRouter.post('/devices', requireAuth, csrfMiddleware, requireSignInSession('device'), validateRequest(), (req: any, res: any) => {
    const fields = readDeviceFields(req.body);
    if (fields.error) return res.status(400).json({ error: fields.error, code: 400 });
    // Ein Ausgaben-Gast meldet sich an, bekommt aber aus demselben Grund wie beim
    // API-Token kein Credential.
    if (!mayHaveDevice(req.authUserId)) {
      return res.status(403).json({
        error: 'Only household members can add a signed-in device.', code: 403, reason: 'not_a_household_member',
      });
    }

    let issued = null as DeviceCredential | null;
    withTx(db.get(), () => {
      issued = issueDeviceCredential(req.authUserId, fields);
    });

    const { id, credential } = issued as DeviceCredential;
    const row = db.get().prepare('SELECT * FROM api_tokens WHERE id = ?').get(id);
    res.status(201).json({ data: publicDevice(row), credential });
  });

  /**
   * POST /api/v1/auth/devices/pair
   * Stellt den Code aus, mit dem die App sich anmeldet, wo kein Passwort hilft.
   * Body: { server } - `window.location.origin` der Seite, wie beim Display (#2294).
   * Der Server kennt seine oeffentliche Adresse hinter einem Proxy nicht verlaesslich.
   * Die Herkunft fliesst nur in die Antwort an dieselbe angemeldete Person.
   *
   * NUR AUS EINER SITZUNG, wie `POST /devices`: Ein Geraet stellt kein weiteres aus.
   */
  targetRouter.post('/devices/pair', requireAuth, csrfMiddleware, requireSignInSession('pairing'), validateRequest(), (req: any, res: any) => {
    const server = req.body?.server;
    if (!isInstanceOrigin(server)) {
      return res.status(400).json({ error: 'server must be the http(s) origin of this page.', code: 400 });
    }
    if (!mayHaveDevice(req.authUserId)) {
      return res.status(403).json({
        error: 'Only household members can add a signed-in device.', code: 403, reason: 'not_a_household_member',
      });
    }
    const { code, expiresAt } = issueDevicePairingCode(db.get(), req.authUserId);
    const link = devicePairingLink(server, code);
    res.status(201).json({
      data: { code, expires_at: expiresAt, link, qr: qrToDataUrl(link, { moduleSize: 6 }) },
    });
  });

  /**
   * POST /api/v1/auth/devices/pair/redeem
   * Tauscht einen Kopplungscode gegen ein Device Credential. Oeffentlich: die App
   * hat noch nichts, womit sie sich ausweisen koennte, der Code ist der Ausweis.
   * Body: { code, name, platform, device_id }
   *
   * Die Angaben werden VOR dem Code geprueft: ein Tippfehler der App verbraucht ihn
   * nicht. Ist der Code gut, gehoert er aber jemandem, der kein Geraet mehr haben
   * darf, klingt die Absage wie bei einem falschen Code.
   */
  targetRouter.post('/devices/pair/redeem', devicePairingLimiter, validateRequest(), (req: any, res: any) => {
    const fields = readDeviceFields(req.body);
    if (fields.error) return res.status(400).json({ error: fields.error, code: 400 });

    let issued = null as DeviceCredential | null;
    withTx(db.get(), () => {
      const userId = spendDevicePairingCode(db.get(), req.body?.code);
      if (userId == null || !mayHaveDevice(userId)) return;
      issued = issueDeviceCredential(userId, fields);
    });
    if (!issued) {
      return res.status(400).json({
        error: 'This pairing code is not valid.', code: 400, reason: 'invalid_pairing_code',
      });
    }

    const row = db.get().prepare('SELECT * FROM api_tokens WHERE id = ?').get(issued.id);
    res.status(201).json({ data: publicDevice(row), credential: issued.credential });
  });

  /**
   * GET /api/v1/auth/devices
   * Die eigenen angemeldeten Geraete, nie die einer anderen Person: wann jemand
   * welches Telefon benutzt, geht auch den Admin nichts an (DECISIONS Eintrag 1).
   */
  targetRouter.get('/devices', requireAuth, refuseIntegrationToken, validateRequest(), (req: any, res: any) => {
    const rows = db.get().prepare(`
    SELECT t.* FROM api_tokens t
    WHERE t.kind = 'device' AND t.subject_user_id = ? AND ${apiTokenUsableSql('t')}
    ORDER BY COALESCE(t.last_used_at, t.created_at) DESC
  `).all(req.authUserId);
    res.json({ data: rows.map((row: any) => publicDevice(row, req.authDeviceId ?? null)) });
  });

  /**
   * DELETE /api/v1/auth/devices/current
   * Das Abmelden in der App. Steht vor `/:id`, sonst waere `current` eine Id.
   */
  targetRouter.delete('/devices/current', requireAuth, csrfMiddleware, validateRequest(), (req: any, res: any) => {
    if (req.authDeviceId == null) {
      return res.status(403).json({
        error: 'Only a signed-in device can sign itself out here.', code: 403, reason: 'device_credential_required',
      });
    }
    revokeOwnDevice(req.authUserId, req.authDeviceId);
    res.json({ ok: true });
  });

  /**
   * DELETE /api/v1/auth/devices/:id
   * 404 fuer "gibt es nicht" und "gehoert dir nicht": der Unterschied waere die
   * Auskunft, die diese Route nicht gibt.
   */
  targetRouter.delete('/devices/:id', requireAuth, refuseIntegrationToken, csrfMiddleware, validateRequest(), (req: any, res: any) => {
    // `idParam()` lets only decimal digits with an optional minus through, up
    // to MAX_PATH_ID and without a lower bound (#2810 group 12b): `-1`, `0` and
    // `-0` meet no device and answer 404. A negative id beyond the safe range
    // (`-99999999999999999999`) passes it and stays this 400.
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'Invalid device ID.', code: 400 });
    if (revokeOwnDevice(req.authUserId, id) === 0) {
      return res.status(404).json({ error: 'Device not found.', code: 404 });
    }
    res.json({ ok: true });
  });

  /**
   * POST /api/v1/auth/users/:id/devices/sign-out
   * Der Notfall: das Handy eines Kindes ist weg, und im reinen SSO-Haushalt gibt
   * es kein Passwort, das ein Admin zuruecksetzen koennte. Bis hierher blieb nur
   * das Deaktivieren. Die Route endet alles, was ein Telefon tragen kann, auch die
   * Browser-Sitzungen, und antwortet bewusst ohne Zahl: wie viele Geraete jemand
   * hat, ist dieselbe Auskunft, die `GET /auth/devices` einem Admin verweigert.
   * Nur aus einer Sitzung; die eigene bleibt stehen, wenn ein Admin sich selbst
   * meint.
   */
  targetRouter.post('/users/:id/devices/sign-out', requireAuth, requireAdmin, csrfMiddleware, sessionRevokeLimiter, requireBrowserSession('signOutMember'), validateRequest(), (req: any, res: any) => {
    // `idParam()` has no lower bound: `-99999999999999999999` reaches this line
    // and is not a safe integer.
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'Invalid user ID.', code: 400 });
    if (!db.get().prepare('SELECT 1 FROM users WHERE id = ?').get(id)) {
      return res.status(404).json({ error: 'User not found.', code: 404 });
    }
    // Die Notabmeldung nimmt alle Passkeys mit: das steht im Verlauf des
    // Mitglieds als Handlung eines Admins (#3002, Uebernahme).
    const database = db.get();
    const removedPasskeys = withTx(database, () => {
      const had = passkeys.count(database, id);
      invalidateUserSessions(id, id === req.authUserId ? req.sessionID : null, database, true);
      renewFeedAddresses(database, id);
      if (had > 0) recordSignInChange(database, id, 'passkeys_removed', req.get('User-Agent'), actorFor(id, req.authUserId));
      return had;
    });
    res.json({ ok: true });
    if (removedPasskeys > 0) {
      const fingerprint = id === req.authUserId ? req.get('X-Push-Subscription-Fingerprint') : undefined;
      sendSignInChangePush(database, id, 'passkeys_removed', fingerprint);
    }
  });
}
