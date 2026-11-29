/**
 * Modul: Authentifizierung (Auth)
 * Zweck: Login-Route, Session-Middleware, Auth-Guard für geschützte Routen
 * Abhängigkeiten: express, express-session, server/db.js, server/utils/password.js
 */

import express from 'express';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as db from './db.js';
import { withTx } from './db/tx.ts';
import { generateToken, csrfMiddleware } from './middleware/csrf.js';
import { SESSION_MAX_AGE_MS } from './utils/session-lifetime.js';
import { createLogger } from './logger.js';
import { memberEmail } from './services/member-email.js';
import { GravatarError, fetchGravatar, gravatarEnabled, gravatarHost } from './services/gravatar.js';
import {
  accessScopeSql, activeAccountSql, isActiveAccount, isHouseholdMember, memberOrderSql,
} from './services/household-members.js';
import { RemovalRefused, removeUser } from './services/user-removal.js';
import { isDisplayAccount } from './services/display-accounts.js';
import {
  devicePairingLink, isInstanceOrigin, issueDevicePairingCode, spendDevicePairingCode,
} from './services/device-pairing.js';
import { qrToDataUrl } from './utils/qrcode.js';
import { syncFastingRemindersForUser } from './services/fasting-reminders.js';
import { revokePaymentTasksForUsers } from './services/payment-task-audience.js';
import {
  isSsoOnlyAccount,
  OIDC_PASSWORD_SENTINEL,
  ssoProvider,
} from './services/oidc.js';
import { passwordResetService as defaultResetService } from './services/password-reset.js';
import { inviteService as defaultInviteService } from './services/invites.js';
import { serializeScopes, normalizeScopes } from './scopes.js';
import { hashPassword, normalizePassword, verifyPassword } from './utils/password.js';
import { emailMatchKey } from './utils/email-match.js';
import {
  clientPermissions,
  applyChildStartPermissions,
  userForRequest,
} from './authorize/index.ts';
import { isAdminRequest, requireAdmin } from './middleware/require-admin.js';
import { assertGatesNow, gateRefusalNow, RefusedNowError } from './middleware/gate-now.js';
import { EMAIL_IN_USE_MESSAGE, emailsTakenByOtherAccounts, storedAccountEmails } from './services/contact-identity.js';
import * as twoFactor from './services/two-factor.js';
import { validateRequest } from './api/validate-request.ts';
import {
  API_TOKEN_NAME_MAX, CODE_MAX, DEVICE_ID_PATTERN, DEVICE_NAME_MAX, DEVICE_PLATFORM_PATTERN, DISPLAY_NAME_MAX,
  LATEST_MAX,
} from './services/auth-fields.js';
import * as passkeys from './services/passkeys.js';
import {
  assertSessionSecret, createExpressSession, createSessionMiddleware, createSessionStore,
  LEGACY_SESSION_COOKIE, SESSION_COOKIE,
} from './auth/session.ts';
import { createAuthLimiters, TWO_FACTOR_WINDOW_MS } from './auth/limits.ts';
import {
  API_TOKEN_PREFIX, apiTokenUsableSql, hashApiToken, publicApiToken,
} from './auth/tokens.ts';
import {
  adminUserRow, assertAdminWouldRemain, assertSsoAdminWouldRemain, assertSsoOnlyAllowed, avatarColors, canSignIn,
  CURRENT_ONBOARDING_VERSION, hasSplitExpenseGuests, homeAssistantProviderKey, householdSize, initialsRoster,
  invalidateUserSessions, isPasswordLoginEnabled, isSplitExpenseGuest, normalizeAvatarData, othersCanRead,
  publicUser, refuseSsoOnly, syncFamilyMemberArtifacts, updateUserRoleSessions, USER_PUBLIC_COLUMNS,
  validateMemberProfileFields,
} from './auth/users-shared.ts';
import { findOrCreateOidcUser, linkOidcAccount, unlinkOidcAccount } from './auth/oidc-accounts.ts';
import {
  createRequireAuth, deviceRouteGate, loginPayload, requireBrowserSession, requireSignInSession,
  sessionExpiresAtFor, setupAuthSession,
} from './auth/require-auth.ts';
import { buildLoginRoute, buildLogoutRoutes, buildSetupRoute } from './auth/routes/login.ts';
import { createResetRoutes } from './auth/routes/reset.ts';
import { createInviteRoutes } from './auth/routes/invites.ts';
import { buildOidcRoutes } from './auth/routes/oidc.ts';

const log = createLogger('Auth');
const router = express.Router();

// Die laufende Version, wie sie auch server/index.js und die Changelog-Route
// lesen. Sie steht hier, weil `/changelog-seen` den Merker aus SERVERWISSEN
// setzt statt aus dem Body: welche Version installiert ist, weiss der Server,
// und ein Client koennte es falsch behaupten (#496).
const { version: APP_VERSION } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf-8')
);

// --------------------------------------------------------
// Zustand der Fassade (Abschnitt G, Leitentscheidung 1)
// Store, express-session und die Limiter entstehen bei JEDEM Laden dieser
// Datei; die Module unter server/auth/ liefern nur Fabriken. Die Pruefung von
// SESSION_SECRET steht an derselben Stelle der Ladereihenfolge wie vorher:
// nach dem Store, vor express-session.
// --------------------------------------------------------
const sessionStore = createSessionStore();
assertSessionSecret(process.env);
const expressSession = createExpressSession(sessionStore);
const sessionMiddleware = createSessionMiddleware(expressSession);

const {
  login: loginLimiter,
  passkeyOptions: passkeyOptionsLimiter,
  passwordReset: passwordResetLimiter,
  twoFactor: twoFactorLimiter,
  devicePairing: devicePairingLimiter,
  sessionRevoke: sessionRevokeLimiter,
  gravatar: gravatarLimiter,
} = createAuthLimiters();

// Der Auth-Guard datiert Session-Cookies im Store dieser Ladung nach.
const { requireAuth } = createRequireAuth({ sessionStore });

// Reset und Einladungen nehmen den Reset-Limiter dieser Ladung als
// Voreinstellung, die Einladungen dazu ihren `requireAuth`; Tests ueberschreiben
// den Limiter wie bisher per Option.
const { buildResetRoutes } = createResetRoutes({ passwordResetLimiter });
const { buildInviteRoutes } = createInviteRoutes({ requireAuth, passwordResetLimiter });

// Das Geraete-Gate (server/auth/require-auth.ts) ist die erste Schicht dieses
// Routers und muss VOR allen Routen registriert sein.
router.use(deviceRouteGate);

// --------------------------------------------------------
// Routen
// --------------------------------------------------------

// --------------------------------------------------------
// Pruefung gegen das OpenAPI-Dokument (#2810, Gruppen 12a und 12b)
// -----------------------------------------------------------------
//
// Jede Route dieser Datei (Anmeldung, Sitzung, eigenes Konto und die
// Verwaltung) prueft die Anfrage vor dem Handler gegen ihre Operation
// (`validateRequest()`), HINTER jedem Limiter, `requireAuth`, `requireAdmin`
// und `csrfMiddleware`: ein 400 zaehlt am Limiter
// wie jeder andere Fehlversuch, und wer nicht angemeldet ist, erfaehrt nichts
// ueber die Form. Was keinen Bezug auf eine Zeile des Rumpfs hat, steht als
// Middleware DAVOR, damit seine Absage nicht vom Rumpf abhaengt:
// die abgeschlossene Einrichtung und die Anmeldeart. Saetze und `reason`
// bleiben dieselben wie vorher im Handler.

/** @typedef {Parameters<typeof setupAuthSession>[0]} PasskeyRequest */
/** @typedef {Parameters<typeof setupAuthSession>[1]} PasskeyResponse */

// Native passkeys share the existing session, account and second-factor gates.
/** @param {PasskeyRequest} req
 * @param {PasskeyResponse} res
 * @param {() => void} next
 */
function passkeyOrigin(req, res, next) {
  const cfg = passkeys.configuration();
  if (!cfg) return res.status(409).json({ error: 'Passkeys need a configured HTTPS BASE_URL.', code: 409, reason: 'passkey_unavailable' });
  if (req.get('origin') !== cfg.origin) {
    log.warn('Passkey sign-in failed', { ip: req.ip, reason: 'origin_mismatch', operation: req.path });
    return res.status(403).json({ error: 'Invalid passkey origin.', code: 403, reason: 'passkey_failed' });
  }
  next();
}
/** @param {PasskeyRequest} req
 * @param {PasskeyResponse} res
 * @param {() => void} next
 */
function passkeyBrowserSession(req, res, next) {
  if (req.authMethod !== 'session') return res.status(403).json({ error: 'Use a signed-in browser session.', code: 403, reason: 'browser_session_required' });
  next();
}
/** @param {PasskeyRequest} req
 */
function recentPasskeyProof(req) {
  const now = Date.now();
  const fresh = /** @param {number} timestamp */ timestamp => Number.isFinite(timestamp) && now - timestamp >= 0 && now - timestamp <= 5 * 60_000;
  return fresh(req.session.authenticatedAt)
    && (!twoFactor.isEnabled(db.get(), req.authUserId) || fresh(req.session.mfaVerifiedAt));
}
/** @param {PasskeyRequest} req
 * @param {PasskeyResponse} res
 * @param {() => void} next
 */
function recentPasskeySession(req, res, next) {
  if (req.authMethod !== 'session') return res.status(403).json({ error: 'Use a signed-in browser session.', code: 403, reason: 'browser_session_required' });
  if (!recentPasskeyProof(req)) return res.status(403).json({ error: 'Confirm your identity before changing passkeys.', code: 403, reason: 'passkey_reauth_required' });
  next();
}
// Enrollment must not finish from a session revoked while verification yielded.
/** @param {PasskeyRequest} req
 * @param {number} userId
 */
function currentPasskeySession(req, userId) {
  const row = db.get().prepare('SELECT sess FROM sessions WHERE sid = ? AND expired_at > ?').get(req.sessionID, Date.now());
  if (!row) return false;
  const saved = JSON.parse(row.sess);
  return saved.userId === userId && saved.authenticatedAt === req.session.authenticatedAt
    && saved.mfaVerifiedAt === req.session.mfaVerifiedAt;
}
/** @param {{id:number,password_hash:string}} user
 */
function nativePasskeysAllowed(user) {
  return !isSsoOnlyAccount(user.password_hash) && (isPasswordLoginEnabled() || isSplitExpenseGuest(user.id));
}
/** @param {PasskeyResponse} res
 */
function passkeyError(res) {
  return res.status(400).json({ error: 'Passkey verification failed. Try again.', code: 400, reason: 'passkey_failed' });
}
/** @param {PasskeyRequest} req
 * @param {PasskeyResponse} res
 * @param {unknown} error
 * @param {string} operation
 */
function passkeyAuthFailure(req, res, error, operation) {
  if (error instanceof RefusedNowError) return error.respond(res);
  if (error instanceof passkeys.PasskeyVerificationError) {
    log.warn('Passkey sign-in failed', { ip: req.ip, reason: error.reason, operation });
    return passkeyError(res);
  }
  log.error('Passkey sign-in error', { ip: req.ip, reason: 'internal_error', operation, error: error instanceof Error ? error.message : undefined });
  return res.status(500).json({ error: 'Could not complete passkey authentication.', code: 500 });
}
router.get('/passkeys/config', validateRequest(), (/** @type {PasskeyRequest} */ _req, /** @type {PasskeyResponse} */ res, /** @type {(error:unknown)=>void} */ next) => {
  try {
    res.json({ data: { enabled: !!passkeys.configuration(), login_enabled: isPasswordLoginEnabled() || hasSplitExpenseGuests(db.get()) } });
  } catch (error) { next(error); }
});
router.get('/passkeys', requireAuth, validateRequest(), (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res, /** @type {(error:unknown)=>void} */ next) => {
  try {
    if (req.authMethod !== 'session') return res.status(403).json({ error: 'Use a browser session.', code: 403, reason: 'browser_session_required' });
    const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.authUserId);
    res.json({ data: { enabled: !!passkeys.configuration(), enrollment_allowed: !!user && nativePasskeysAllowed(user), second_factor_required: twoFactor.isEnabled(db.get(), req.authUserId), passkeys: passkeys.list(db.get(), req.authUserId) } });
  } catch (error) { next(error); }
});
// Reauthentication refreshes only the proof timestamp of this browser identity.
// It never signs in another user or completes a pending anonymous sign-in.
/** @param {PasskeyRequest} req
 * @param {PasskeyResponse} res
 */
function passkeyReauthUser(req, res) {
  const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.authUserId);
  if (!user || !canSignIn(db.get(), user.id) || !nativePasskeysAllowed(user)) {
    log.warn('Passkey sign-in failed', { ip: req.ip, reason: 'passkey_policy', operation: 'reauth' });
    res.status(403).json({ error: 'Native sign-in is not allowed for this account.', code: 403, reason: 'passkey_policy' });
    return null;
  }
  return user;
}
router.post('/passkeys/reauth/options', requireAuth, csrfMiddleware, passkeyBrowserSession, loginLimiter, passkeyOrigin, validateRequest(), async (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res) => {
  try {
    const user = passkeyReauthUser(req, res);
    if (!user) return;
    res.json({ data: await passkeys.beginAuthentication(db.get(), req.sessionID, user.id) });
  } catch (error) { passkeyAuthFailure(req, res, error, 'reauth'); }
});
router.post('/passkeys/reauth/verify', requireAuth, csrfMiddleware, passkeyBrowserSession, loginLimiter, passkeyOrigin, validateRequest(), async (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res) => {
  try {
    const user = passkeyReauthUser(req, res);
    if (!user) return;
    if (req.body.method === 'passkey') {
      await passkeys.finishAuthentication(db.get(), req.sessionID, req.body.credential, user.id);
    } else {
      const { valid } = await verifyPassword(req.body.password, user.password_hash);
      if (!valid) throw new passkeys.PasskeyVerificationError('proof_invalid');
    }
    assertGatesNow(db.get(), req);
    const current = passkeyReauthUser(req, res);
    if (!current) return;
    if (current.password_hash !== user.password_hash) throw new passkeys.PasskeyVerificationError('proof_invalid');
    if (!currentPasskeySession(req, user.id)) throw new passkeys.PasskeyVerificationError('session_revoked');
    const needsCode = twoFactor.isEnabled(db.get(), user.id);
    if (needsCode && (!req.body.code || !twoFactor.verifySecondFactor(db.get(), user.id, req.body.code).valid)) {
      throw new passkeys.PasskeyVerificationError('proof_invalid');
    }
    req.session.authenticatedAt = Date.now();
    if (needsCode) req.session.mfaVerifiedAt = req.session.authenticatedAt;
    else delete req.session.mfaVerifiedAt;
    res.json({ data: { ok: true } });
  } catch (error) { passkeyAuthFailure(req, res, error, 'reauth'); }
});
router.post('/passkeys/register/options', requireAuth, csrfMiddleware, recentPasskeySession, passkeyOrigin, validateRequest(), async (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res) => {
  try {
    const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.authUserId);
    if (!user || !canSignIn(db.get(), user.id) || !nativePasskeysAllowed(user)) return res.status(403).json({ error: 'Native sign-in is not allowed for this account.', code: 403, reason: 'passkey_policy' });
    res.json({ data: await passkeys.beginRegistration(db.get(), user, req.sessionID) });
  } catch (error) { passkeyAuthFailure(req, res, error, 'registration'); }
});
router.post('/passkeys/register/verify', requireAuth, csrfMiddleware, recentPasskeySession, passkeyOrigin, validateRequest(), async (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res) => {
  try {
    const database = db.get();
    const user = database.prepare('SELECT * FROM users WHERE id = ?').get(req.authUserId);
    if (!user || !canSignIn(database, user.id) || !nativePasskeysAllowed(user)) return res.status(403).json({ error: 'Native sign-in is not allowed for this account.', code: 403, reason: 'passkey_policy' });
    await passkeys.finishRegistration(database, user.id, req.sessionID, req.body?.credential, req.body?.name,
      () => {
        assertGatesNow(database, req);
        const current = database.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
        return !!current && canSignIn(database, current.id) && nativePasskeysAllowed(current)
          && currentPasskeySession(req, current.id) && !!recentPasskeyProof(req);
      });
    res.json({ data: { ok: true } });
  } catch (error) { passkeyAuthFailure(req, res, error, 'registration'); }
});
router.delete('/passkeys/:id', requireAuth, csrfMiddleware, validateRequest(), recentPasskeySession, passkeyOrigin, (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res, /** @type {(error:unknown)=>void} */ next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0 || !passkeys.remove(db.get(), req.authUserId, id)) return res.status(404).json({ error: 'Passkey not found.', code: 404 });
    const ended = invalidateUserSessions(req.authUserId, req.sessionID);
    res.json({ data: { ok: true, ended } });
  } catch (error) { next(error); }
});
router.post('/passkeys/login/options', passkeyOptionsLimiter, passkeyOrigin, validateRequest(), async (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res) => {
  try {
    if (!isPasswordLoginEnabled() && !hasSplitExpenseGuests(db.get())) return res.status(403).json({ error: 'Native sign-in is disabled.', code: 403, reason: 'passkey_policy' });
    const options = await passkeys.beginAuthentication(db.get(), req.sessionID, null, req.ip);
    if (!req.session.userId && !req.session.pendingTwoFactor) req.session.cookie.maxAge = passkeys.CHALLENGE_TTL_MS;
    req.session.passkeyFlow = true;
    res.json({ data: options });
  } catch (error) { passkeyAuthFailure(req, res, error, 'login'); }
});
router.post('/passkeys/login/verify', loginLimiter, passkeyOrigin, validateRequest(), async (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res) => {
  try {
    if (req.session.passkeyFlow !== true) throw new passkeys.PasskeyVerificationError('challenge_invalid');
    const { userId } = await passkeys.finishAuthentication(db.get(), req.sessionID, req.body?.credential);
    const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user || !canSignIn(db.get(), userId)) {
      log.warn('Passkey sign-in failed', { ip: req.ip, reason: 'account_cannot_sign_in', operation: 'login' });
      return res.status(403).json({ error: 'This account cannot sign in.', code: 403, reason: 'account_cannot_sign_in' });
    }
    if (!nativePasskeysAllowed(user)) {
      log.warn('Passkey sign-in failed', { ip: req.ip, reason: 'passkey_policy', operation: 'login' });
      return res.status(403).json({ error: 'Native sign-in is disabled.', code: 403, reason: 'passkey_policy' });
    }
    if (twoFactor.isEnabled(db.get(), user.id)) {
      // The pending login must have no identity from a previous browser session.
      await new Promise((resolve, reject) => req.session.regenerate(
        (/** @type {unknown} */ error) => error ? reject(error) : resolve(undefined),
      ));
      req.session.pendingTwoFactor = { userId: user.id, expiresAt: Date.now() + TWO_FACTOR_WINDOW_MS };
      return res.json({
        twoFactorRequired: true,
        recoveryAvailable: twoFactor.getStatus(db.get(), user.id).recovery_remaining > 0,
      });
    }
    await setupAuthSession(req, res, user);
    res.json(loginPayload(req, user));
  } catch (error) { passkeyAuthFailure(req, res, error, 'login'); }
});

buildLoginRoute(router, { loginLimiter });

buildResetRoutes(router);

buildInviteRoutes(router);

buildLogoutRoutes(router, { requireAuth, sessionRevokeLimiter });

buildOidcRoutes(router, { requireAuth });

buildSetupRoute(router, { loginLimiter });

/**
 * GET /api/v1/auth/me
 * Response: { user: { id, username, display_name, avatar_color, role } }
 */
router.get('/me', requireAuth, validateRequest(), (req, res) => {
  // `sso_only` sagt dem EIGENEN Konto, ob es ohne Passwort gefuehrt wird
  // (#1703): das Konto-Blatt laesst dann die Karte "Passwort aendern" weg,
  // deren Pflichtfeld "Aktuelles Passwort" es fuer dieses Konto nicht gibt.
  // Eine Zeile fuer beide Zweige darunter, Session und API-Token.
  const user = db.get()
    .prepare(`SELECT ${USER_PUBLIC_COLUMNS}, (password_hash = ?) AS sso_only FROM users WHERE id = ?`)
    .get(OIDC_PASSWORD_SENTINEL, req.authUserId);

  if (!user) {
    if (req.authMethod === 'session' && typeof req.session.destroy === 'function') {
      req.session.destroy(() => {});
    }
    return res.status(401).json({ error: 'User not found.', code: 401 });
  }

  if (req.authMethod === 'api_token') {
    return res.json({
      user: publicUser(user),
      permissions: clientPermissions(db.get(), userForRequest(req, user)),
      householdSize: householdSize(db.get()),
      initialsRoster: initialsRoster(db.get(), user.id),
      othersCanRead: othersCanRead(db.get(), user.id),
      ...gravatarClientState(user.id),
    });
  }

  // CSRF-Token erneuern falls vorhanden (wichtig fuer iOS-PWA-Resume:
  // iOS kann den CSRF-Cookie verwerfen waehrend die Session-Cookie erhalten bleibt.
  // /me ist der erste API-Call nach App-Resume, also hier den Cookie wiederherstellen.)
  if (!req.session.csrfToken) {
    req.session.csrfToken = generateToken();
  }
  // `=== 'true'` UND NICHT `!== 'false'`, wie es hier stand.
  //
  // DIE UMGEDREHTE BEDINGUNG HAT GENAU DEN FALL KAPUTT GEMACHT, DEN DER BLOCK
  // DARUEBER HEILEN SOLL. `SESSION_SECURE` ist standardmaessig NICHT gesetzt
  // (in `.env.example` auskommentiert), und `undefined !== 'false'` ist wahr:
  // eine Instanz auf reinem HTTP setzte das CSRF-Cookie als `Secure`, und der
  // Browser verwirft ein solches Cookie auf einer unverschluesselten
  // Verbindung stillschweigend. Die Stelle, die nach dem App-Resume das
  // Cookie wiederherstellen soll, loeschte es also effektiv.
  //
  // Sichtbar war es kaum, weil `public/api.js` den Token zusaetzlich im
  // Speicher haelt und ihn aus dem Antwortkopf nachliest, mit einem
  // 403-Selbstheilungsversuch daneben - das Symptom war ein sporadisches 403
  // beim Schreiben, nicht ein fehlendes Cookie. Alle sechs anderen Stellen im
  // Haus schreiben `=== 'true'` (server/index.js, die drei weiteren hier,
  // middleware/csrf.js, services/display-accounts.js); diese eine war die
  // Ausnahme, und sie war keine Absicht.
  res.cookie('csrf-token', req.session.csrfToken, {
    httpOnly: false,
    sameSite: 'lax',
    secure: process.env.SESSION_SECURE === 'true',
    maxAge: SESSION_MAX_AGE_MS,
  });

  res.json({
    user: publicUser(user),
    // Hier und nur hier kann das Subjekt ein Wandtablett sein: die beiden
    // anderen Aufrufer sind Anmeldewege, und ein Display meldet sich nicht an
    // (`canSignIn()` weist es ab). Sie bleiben deshalb beim Standard `false`.
    permissions: clientPermissions(db.get(), user, { isDisplay: req.authMethod === 'display' }),
    householdSize: householdSize(db.get()),
    initialsRoster: initialsRoster(db.get(), user.id),
    othersCanRead: othersCanRead(db.get(), user.id),
    ...gravatarClientState(user.id),
    csrfToken: req.session.csrfToken,
    // Wann diese Sitzung ohne weitere Benutzung endet: der Ablauf, den der
    // Browser fuer sein Session-Cookie zuletzt bekommen hat (bei der Anmeldung
    // oder von refreshSessionCookieIfDue). Der Service Worker haelt den
    // Offline-Abzug samt Listen nicht laenger (#2293, public/sw.js); ohne
    // diesen Wert legt er keinen an. Ein Wanddisplay laeuft auf seinem
    // eigenen Cookie, und das `req.session` daneben ist eine leere Huelle:
    // es bekommt stattdessen seine gleitende Offline-Frist, jetzt + 72 h
    // (`DISPLAY_OFFLINE_GRACE_MS`, gesetzt in `requireAuth`). Einen
    // Sitzungsabzug legt der Worker fuer ein Display trotzdem nicht an.
    sessionExpiresAt: sessionExpiresAtFor(req),
  });
});

/**
 * POST /api/v1/auth/onboarding-seen
 * Merkt das Konto als "hat den aktuellen Onboarding-Rundgang gesehen" vor -
 * am Konto, nicht am Geraet, damit er auf einem neuen Geraet oder in einem
 * privaten Fenster nicht erneut erscheint.
 */
router.post('/onboarding-seen', requireAuth, csrfMiddleware, validateRequest(), (req, res) => {
  db.get().prepare('UPDATE users SET onboarding_version = ? WHERE id = ?')
    .run(CURRENT_ONBOARDING_VERSION, req.authUserId);
  res.json({ ok: true });
});

/**
 * POST /api/v1/auth/changelog-seen
 * Body: { latest?: string }
 * Merkt am KONTO, was dieses Konto zuletzt gesehen hat (#496) - nicht am
 * Geraet, sonst zeigt das Tablet dieselbe Liste noch einmal.
 *
 * DIE INSTALLIERTE VERSION KOMMT VOM SERVER, nicht aus dem Body: welche
 * Version hier laeuft, weiss er selbst, und ein Client, der sie mitschickt,
 * koennte sie falsch behaupten. Die veroeffentlichte Version dagegen stammt
 * aus der GitHub-Abfrage, die der Client ohnehin schon hat - fehlt sie, bleibt
 * der bisherige Wert stehen, statt ihn mit null zu ueberschreiben.
 */
router.post('/changelog-seen', requireAuth, csrfMiddleware, validateRequest(), (req, res) => {
  const latest = String(req.body?.latest || '').trim();
  if (latest && latest.length > LATEST_MAX) {
    return res.status(400).json({ error: 'Invalid version.', code: 400 });
  }
  db.get().prepare(`
    UPDATE users
       SET changelog_seen_version = ?,
           changelog_seen_latest  = COALESCE(NULLIF(?, ''), changelog_seen_latest)
     WHERE id = ?
  `).run(APP_VERSION, latest, req.authUserId);
  res.json({ data: { version: APP_VERSION, latest: latest || null } });
});

// --------------------------------------------------------
// Zwei-Faktor-Anmeldung (#672)
// --------------------------------------------------------

/**
 * Holt den Wartezustand aus der Session und prüft ihn auf Frist.
 * @param {import('express').Request} req
 * @returns {{ userId: number }|null}
 */
function consumePendingTwoFactor(req) {
  const pending = req.session?.pendingTwoFactor;
  if (!pending) return null;
  if (!pending.expiresAt || pending.expiresAt < Date.now()) {
    delete req.session.pendingTwoFactor;
    return null;
  }
  return pending;
}

/**
 * POST /api/v1/auth/2fa/verify
 * Zweiter Schritt der Anmeldung. Body: { code: string }
 *
 * Der Code darf ein TOTP-Code oder ein Wiederherstellungscode sein - welcher
 * es war, steht in der Antwort, damit die Oberfläche auf zur Neige gehende
 * Codes hinweisen kann.
 */
router.post('/2fa/verify', twoFactorLimiter, validateRequest(), async (req, res) => {
  const pending = consumePendingTwoFactor(req);
  if (!pending) {
    // Der Grund trennt den abgelaufenen Wartezustand vom falschen Code (#1909):
    // die Anmeldeseite schickt dann zurueck an den Anfang statt zum Code.
    return res.status(401).json({ error: 'No pending sign-in.', code: 401, reason: 'two_factor_no_pending_sign_in' });
  }

  // Zwischen Passwort und Code kann das Konto deaktiviert worden sein
  // (#1381). `setupAuthSession` wiese es ohnehin ab - aber erst NACH der
  // Pruefung, die einen Wiederherstellungscode verbraucht, und als 500.
  // Hier ist es dieselbe Absage wie beim Passwort, vor jedem Verbrauch.
  if (!canSignIn(db.get(), pending.userId)) {
    delete req.session.pendingTwoFactor;
    return res.status(403).json({ error: 'This account cannot sign in.', code: 403, reason: 'account_cannot_sign_in' });
  }

  const code = String(req.body?.code || '');
  if (code.length > CODE_MAX) {
    return res.status(400).json({ error: 'Input is too long.', code: 400 });
  }

  const result = twoFactor.verifySecondFactor(db.get(), pending.userId, code);
  if (!result.valid) {
    log.warn('Second factor failed', { ip: req.ip, userId: pending.userId });
    return res.status(401).json({ error: 'Invalid code.', code: 401 });
  }

  const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(pending.userId);
  if (!user) {
    delete req.session.pendingTwoFactor;
    return res.status(401).json({ error: 'Invalid credentials.', code: 401 });
  }

  // `regenerate` legt eine neue, leere Session an - der Wartezustand ist
  // danach von selbst fort, und ein vor der Anmeldung untergeschobener
  // Sitzungsschlüssel taugt nichts mehr.
  await setupAuthSession(req, res, user, true);
  log.info('Second factor accepted', { userId: user.id, method: result.method });

  res.json({
    ...loginPayload(req, user),
    twoFactorMethod: result.method,
    recoveryRemaining: result.recovery_remaining,
  });
});

/**
 * GET /api/v1/auth/2fa
 * Zustand für die eigene Einstellungsseite.
 */
router.get('/2fa', requireAuth, validateRequest(), (req, res) => {
  res.json({ data: twoFactor.getStatus(db.get(), req.authUserId) });
});

/**
 * POST /api/v1/auth/2fa/setup
 * Erzeugt ein Geheimnis und liefert QR-Bild plus Klartext. Noch nicht scharf -
 * das wird es erst mit /2fa/enable.
 */
router.post('/2fa/setup', requireAuth, csrfMiddleware, validateRequest(), (req, res) => {
  try {
    const user = db.get().prepare('SELECT id, username FROM users WHERE id = ?').get(req.authUserId);
    if (!user) return res.status(401).json({ error: 'User not found.', code: 401 });

    const { secret, uri, qr } = twoFactor.beginSetup(db.get(), user);
    res.json({ data: { secret, uri, qr } });
  } catch (err) {
    if (err.code === 'already_enabled') {
      return res.status(409).json({ error: err.message, code: 409, reason: 'already_enabled' });
    }
    throw err;
  }
});

/**
 * POST /api/v1/auth/2fa/enable
 * Body: { code: string }
 * Bestätigt die Einrichtung und liefert die Wiederherstellungscodes - einmalig,
 * im Klartext. Danach stehen sie nur noch als Hash in der Datenbank.
 */
router.post('/2fa/enable', requireAuth, csrfMiddleware, twoFactorLimiter, validateRequest(), (req, res) => {
  try {
    const code = String(req.body?.code || '');
    if (code.length > CODE_MAX) return res.status(400).json({ error: 'Input is too long.', code: 400 });

    const { recovery_codes: codes } = twoFactor.confirmSetup(db.get(), req.authUserId, code);

    // Alle anderen Sitzungen dieses Kontos beenden: wer den zweiten Faktor
    // einschaltet, will nicht, dass eine alte Anmeldung ohne ihn weiterläuft.
    invalidateUserSessions(req.authUserId, req.sessionID);
    // Confirming the new TOTP code refreshes only the second-factor proof.
    req.session.mfaVerifiedAt = Date.now();

    res.json({ data: { recovery_codes: codes } });
  } catch (err) {
    if (err.code === 'invalid_code') {
      return res.status(400).json({ error: err.message, code: 400, reason: 'invalid_code' });
    }
    if (err.code === 'no_pending_setup' || err.code === 'already_enabled') {
      return res.status(409).json({ error: err.message, code: 409, reason: err.code });
    }
    throw err;
  }
});

/**
 * POST /api/v1/auth/2fa/disable
 * Body: { code: string }
 *
 * Verlangt einen gültigen zweiten Faktor, kein Passwort: gegen eine gekaperte
 * Sitzung hilft nur der Faktor selbst, und OIDC-Konten haben gar kein Passwort,
 * mit dem sie sich hier ausweisen könnten. Wer sein Gerät verloren hat, nimmt
 * einen Wiederherstellungscode.
 *
 * Verlangt der Haushalt die Zwei-Faktor-Anmeldung, ist Abschalten gesperrt.
 */
router.post('/2fa/disable', requireAuth, csrfMiddleware, twoFactorLimiter, validateRequest(), (req, res) => {
  if (!twoFactor.isEnabled(db.get(), req.authUserId)) {
    return res.status(409).json({ error: 'Two-factor authentication is not enabled.', code: 409, reason: 'not_enabled' });
  }
  if (twoFactor.isRequiredForHousehold(db.get())) {
    return res.status(403).json({ error: 'Two-factor authentication is required for this household.', code: 403, reason: 'required' });
  }

  const code = String(req.body?.code || '');
  if (code.length > CODE_MAX) return res.status(400).json({ error: 'Input is too long.', code: 400 });

  const result = twoFactor.verifySecondFactor(db.get(), req.authUserId, code);
  if (!result.valid) {
    log.warn('2FA disable rejected', { ip: req.ip, userId: req.authUserId });
    return res.status(400).json({ error: 'Invalid code.', code: 400, reason: 'invalid_code' });
  }

  twoFactor.disable(db.get(), req.authUserId);
  res.json({ data: twoFactor.getStatus(db.get(), req.authUserId) });
});

/**
 * POST /api/v1/auth/2fa/recovery-codes
 * Body: { code: string }
 * Wirft alle bisherigen Wiederherstellungscodes weg und liefert einen neuen
 * Satz. Auch das verlangt den zweiten Faktor.
 */
router.post('/2fa/recovery-codes', requireAuth, csrfMiddleware, twoFactorLimiter, validateRequest(), (req, res) => {
  if (!twoFactor.isEnabled(db.get(), req.authUserId)) {
    return res.status(409).json({ error: 'Two-factor authentication is not enabled.', code: 409, reason: 'not_enabled' });
  }
  const code = String(req.body?.code || '');
  if (code.length > CODE_MAX) return res.status(400).json({ error: 'Input is too long.', code: 400 });

  const result = twoFactor.verifySecondFactor(db.get(), req.authUserId, code);
  if (!result.valid) {
    return res.status(400).json({ error: 'Invalid code.', code: 400, reason: 'invalid_code' });
  }

  const { recovery_codes: codes } = twoFactor.regenerateRecoveryCodes(db.get(), req.authUserId);
  res.json({ data: { recovery_codes: codes } });
});

/**
 * GET /api/v1/auth/2fa/overview
 * Wer im Haushalt hat den zweiten Faktor eingerichtet.
 *
 * Bewusst eine eigene Admin-Route und nicht ein Feld an /auth/users: das liest
 * jedes Mitglied, und wer welchen Schutz hat, ist keine Angabe fuer alle.
 */
router.get('/2fa/overview', requireAuth, requireAdmin, validateRequest(), (_req, res) => {
  res.json({ data: twoFactor.householdOverview(db.get(), memberOrderSql('u')), required: twoFactor.isRequiredForHousehold(db.get()) });
});

/**
 * PUT /api/v1/auth/2fa/require
 * Body: { required: boolean } - Rumpf und Feld sind Pflicht (das Schema ist
 * der Riegel): ein fehlendes Feld darf die Pflicht nie still abschalten.
 * Schaltet die haushaltsweite Pflicht ein oder aus.
 *
 * Bewusst eine eigene Route mit `requireAdmin` als MIDDLEWARE und kein Feld an
 * `PUT /preferences`. Dort läge die Rechteprüfung als `if`-Zweig im Handler,
 * wie bei Zeitzone und Sprache - für eine Anzeige-Einstellung tragbar, für die
 * Frage, wer die Zwei-Faktor-Pflicht setzen darf, nicht. Der Settings-Guard
 * (`test-settings-admin-gate.js`) sieht genau diesen Unterschied und hat den
 * ersten Anlauf zu Recht abgewiesen: eine Berechtigungsregel, die in einem
 * Feld-Zweig wohnt, ist von außen nicht als solche zu erkennen.
 *
 * Die Pflicht sperrt niemanden aus. Sie verbietet das ABSCHALTEN und stellt
 * allen ohne zweiten Faktor einen Hinweis auf ihre Kontoseite. Eine Pflicht,
 * die bestehende Anmeldungen sofort abwiese, hätte in einem Haushalt ohne
 * eingerichtete Geräte genau eine Folge: niemand kommt mehr hinein, auch der
 * Admin nicht.
 */
router.put('/2fa/require', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req, res) => {
  const required = req.body.required === true;
  twoFactor.setRequiredForHousehold(db.get(), required);
  log.info('Household two-factor requirement changed', { userId: req.authUserId, required });
  res.json({ data: { required: twoFactor.isRequiredForHousehold(db.get()) } });
});

/**
 * GET /api/v1/auth/users
 * Listet alle Familienmitglieder (für Zuweisung in Kalender, Tasks etc.).
 * Response: { data: User[] }
 */
/**
 * Die eigenen Geraete gehoeren der Person selbst, und ein API-Token ist das
 * nicht: ein Admin kann eines mit dem `subject_user_id` eines Mitglieds
 * ausstellen und handelte damit als dieses Mitglied. Die Geraeteliste wuerde so
 * doch zur Auskunft, die `POST /users/:id/devices/sign-out` bewusst nicht gibt.
 */
function refuseIntegrationToken(req, res, next) {
  if (req.authMethod === 'api_token' && req.authDeviceId == null) {
    return res.status(403).json({
      error: 'An API token cannot manage signed-in devices.', code: 403, reason: 'session_required',
    });
  }
  next();
}

/** Was eine Person ueber ein eigenes Geraet erfaehrt. Nie das Geheimnis. */
function publicDevice(row, currentId = null) {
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

function readDeviceFields(body) {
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
function mayHaveDevice(userId) {
  return canSignIn(db.get(), userId) && isHouseholdMember(userId, { db: db.get() });
}

/**
 * Stellt ein Credential aus und ersetzt ein aktives mit derselben `device_id`.
 * Laeuft in der Transaktion des Aufrufers.
 * @returns {{ id: number, credential: string }} der Klartext, genau einmal
 */
function issueDeviceCredential(userId, { name, platform, deviceId }) {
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
router.post('/devices', requireAuth, csrfMiddleware, requireSignInSession('device'), validateRequest(), (req, res) => {
  const fields = readDeviceFields(req.body);
  if (fields.error) return res.status(400).json({ error: fields.error, code: 400 });
  // Ein Ausgaben-Gast meldet sich an, bekommt aber aus demselben Grund wie beim
  // API-Token kein Credential.
  if (!mayHaveDevice(req.authUserId)) {
    return res.status(403).json({
      error: 'Only household members can add a signed-in device.', code: 403, reason: 'not_a_household_member',
    });
  }

  let issued = null;
  withTx(db.get(), () => {
    issued = issueDeviceCredential(req.authUserId, fields);
  });

  const { id, credential } = issued;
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
router.post('/devices/pair', requireAuth, csrfMiddleware, requireSignInSession('pairing'), validateRequest(), (req, res) => {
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
router.post('/devices/pair/redeem', devicePairingLimiter, validateRequest(), (req, res) => {
  const fields = readDeviceFields(req.body);
  if (fields.error) return res.status(400).json({ error: fields.error, code: 400 });

  let issued = null;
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
router.get('/devices', requireAuth, refuseIntegrationToken, validateRequest(), (req, res) => {
  const rows = db.get().prepare(`
    SELECT t.* FROM api_tokens t
    WHERE t.kind = 'device' AND t.subject_user_id = ? AND ${apiTokenUsableSql('t')}
    ORDER BY COALESCE(t.last_used_at, t.created_at) DESC
  `).all(req.authUserId);
  res.json({ data: rows.map((row) => publicDevice(row, req.authDeviceId ?? null)) });
});

/** Setzt `revoked_at` auf einem eigenen, noch gueltigen Geraet. */
function revokeOwnDevice(userId, id) {
  return db.get().prepare(`
    UPDATE api_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE id = ? AND kind = 'device' AND subject_user_id = ? AND revoked_at IS NULL
  `).run(id, userId).changes;
}

/**
 * DELETE /api/v1/auth/devices/current
 * Das Abmelden in der App. Steht vor `/:id`, sonst waere `current` eine Id.
 */
router.delete('/devices/current', requireAuth, csrfMiddleware, validateRequest(), (req, res) => {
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
router.delete('/devices/:id', requireAuth, refuseIntegrationToken, csrfMiddleware, validateRequest(), (req, res) => {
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
router.post('/users/:id/devices/sign-out', requireAuth, requireAdmin, csrfMiddleware, sessionRevokeLimiter, requireBrowserSession('signOutMember'), validateRequest(), (req, res) => {
  // `idParam()` has no lower bound: `-99999999999999999999` reaches this line
  // and is not a safe integer.
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'Invalid user ID.', code: 400 });
  if (!db.get().prepare('SELECT 1 FROM users WHERE id = ?').get(id)) {
    return res.status(404).json({ error: 'User not found.', code: 404 });
  }
  invalidateUserSessions(id, id === req.authUserId ? req.sessionID : null, db.get(), true);
  res.json({ ok: true });
});

router.get('/users', requireAuth, validateRequest(), (req, res) => {
  // is_worker markiert Konten der Haushaltshilfe (housekeeping_workers),
  // damit die Familien-Verwaltung sie nicht als Familienmitglied labelt
  // (Audit A2-25e). Muster wie der Worker-Ausschluss in routes/family.js.
  // Der Anmeldeweg eines fremden Kontos geht nur Administratoren etwas an -
  // siehe den Kommentar in publicUser (#847). Der Platzhalter wird gebunden
  // und nicht in die Query geschrieben, damit hier keine zusammengesetzte SQL
  // steht, der man erst ansehen muss, dass ihre Bestandteile konstant sind.
  //
  // Die geltende Rolle des Requests und NICHT `req.session.role`: `requireAuth`
  // bedient beide Anmeldearten und legt die geltende Rolle in `authRole` ab,
  // und `isAdminRequest()` fragt damit die eine Admin-Regel in
  // server/authorize/. Ein Admin-API-Token hat gar keine Session und verloere
  // das Feld; ein Mitglieds-Token neben einem Admin-Cookie bekaeme es umgekehrt
  // zu Unrecht.
  const isAdmin = isAdminRequest(req);
  // WANDTABLETTS STEHEN HIER NICHT (#1208). Diese Liste ist die
  // Kontenverwaltung, und die Familien-Seite rendert jede Zeile daraus als
  // bearbeitbares Familienmitglied - samt Familienrolle, Loeschknopf und,
  // beim Speichern, `syncFamilyMemberArtifacts`, das dem Geraet einen Kontakt
  // und einen Geburtstag anlegen wuerde. Ein Display ist kein Konto, das man
  // hier verwaltet: es hat seine eigene Seite, auf der es angelegt, gekoppelt
  // und widerrufen wird.
  // EHEMALIGE STEHEN WEITER HIER, ANS ENDE SORTIERT UND MIT `deactivated_at`
  // (#1381). Diese Liste benennt Personen, die ein Datensatz schon speichert
  // - den Zustaendigen einer alten Aufgabe, den Ersteller eines Termins -,
  // und die Verwaltung muss sehen, wen sie deaktiviert hat. Auswaehlen laesst
  // sich ein Ehemaliger nirgends: jede Auswahl liest `/family/members`.
  //
  // INNERHALB DER AKTIVEN GILT DIE HAUSHALTSREIHENFOLGE (#1644). Stundenplan,
  // Uebersicht und Kalender lesen ihre Personen aus dieser Liste; sortierte
  // sie nach dem Namen, stuenden dieselben fuenf Menschen dort anders als in
  // jeder Auswahl. Personal und Gaeste haben keine Position und stehen mit
  // den unplatzierten Mitgliedern im Alphabet.
  const users = isAdmin
    ? db.get().prepare(`
        SELECT ${USER_PUBLIC_COLUMNS},
               EXISTS(SELECT 1 FROM housekeeping_workers hw WHERE hw.user_id = users.id) AS is_worker,
               (password_hash = ?) AS sso_only,
               (CASE WHEN oidc_provider = ? THEN oidc_sub END) AS homeassistant_user_id
        FROM users
        WHERE NOT EXISTS (SELECT 1 FROM display_accounts da WHERE da.user_id = users.id)
        ORDER BY ${activeAccountSql('users')} DESC, ${memberOrderSql('users')}
      `).all(OIDC_PASSWORD_SENTINEL, homeAssistantProviderKey())
    : db.get().prepare(`
        SELECT ${USER_PUBLIC_COLUMNS},
               EXISTS(SELECT 1 FROM housekeeping_workers hw WHERE hw.user_id = users.id) AS is_worker
        FROM users
        WHERE NOT EXISTS (SELECT 1 FROM display_accounts da WHERE da.user_id = users.id)
        ORDER BY ${activeAccountSql('users')} DESC, ${memberOrderSql('users')}
      `).all();
  res.json({ data: users.map(publicUser) });
});

router.get('/api-tokens', requireAuth, requireAdmin, validateRequest(), (req, res) => {
  const rows = db.get().prepare(`
    SELECT t.*, ${apiTokenUsableSql('t')} AS usable,
      creator.display_name AS creator_name,
      subject.id AS effective_subject_user_id,
      subject.display_name AS subject_name
    FROM api_tokens t
    LEFT JOIN users creator ON creator.id = t.created_by
    LEFT JOIN users subject ON subject.id = COALESCE(t.subject_user_id, t.created_by)
    WHERE t.kind = 'integration'
    ORDER BY t.created_at DESC
  `).all();
  // KONTEN, keine Mitgliederliste (#1207): ein Admin stellt ein Token fuer
  // ein Konto aus, auch fuer das einer Haushaltshilfe. Nur Gaeste fehlen,
  // weil POST /api-tokens sie als Subjekt abweist - dieselbe Grenze ueber
  // access_scope. Die Liste steht deshalb in der Allowlist des Guards.
  const subjects = db.get().prepare(`
    SELECT u.id, u.username, u.display_name
    FROM users u
    WHERE ${accessScopeSql('u')} = 'family'
      -- Kein Token fuer einen Ehemaligen (#1381): POST weist ihn ebenfalls ab.
      AND ${activeAccountSql('u')}
    ORDER BY ${memberOrderSql('u')}
  `).all();
  res.json({ data: rows.map(publicApiToken), subjects });
});

router.post('/api-tokens', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req, res) => {
  const name = String(req.body.name || '').trim();
  const expiresAt = req.body.expires_at ? String(req.body.expires_at).trim() : null;

  if (!name) return res.status(400).json({ error: 'Token name is required.', code: 400, reason: 'api_tokens_name_required' });
  if (name.length > API_TOKEN_NAME_MAX) {
    return res.status(400).json({
      error: 'Token name may be at most 100 characters long.', code: 400, reason: 'api_tokens_name_too_long',
    });
  }
  if (expiresAt && Number.isNaN(Date.parse(expiresAt))) {
    return res.status(400).json({ error: 'expires_at must be a valid ISO date/time.', code: 400 });
  }
  if (expiresAt && new Date(expiresAt).getTime() <= Date.now()) {
    return res.status(400).json({ error: 'Expiration date must be in the future.', code: 400, reason: 'api_tokens_expiry_past' });
  }

  // scopes: fehlend/null → uneingeschränktes Token (Voll-Zugriff, Default wie bisher).
  // Explizit gesetzt → Least-Privilege-Allowlist; muss mind. einen gültigen Scope
  // enthalten, ungültige/unbekannte Einträge werden abgewiesen (kein stilles Verwerfen).
  let serializedScopes = null;
  if (req.body.scopes !== undefined && req.body.scopes !== null) {
    if (!Array.isArray(req.body.scopes)) {
      return res.status(400).json({ error: 'scopes must be an array of "module:read"/"module:write" strings.', code: 400 });
    }
    const normalized = normalizeScopes(req.body.scopes);
    if (normalized.length !== req.body.scopes.length) {
      return res.status(400).json({ error: 'scopes contains unknown or duplicate entries.', code: 400 });
    }
    if (normalized.length === 0) {
      return res.status(400).json({ error: 'Provide at least one scope, or omit scopes for full access.', code: 400 });
    }
    serializedScopes = serializeScopes(normalized);
  }

  const token = API_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashApiToken(token);
  const tokenPrefix = token.slice(0, 12);
  const normalizedExpiresAt = expiresAt ? new Date(expiresAt).toISOString() : null;
  let subjectUserId = req.authUserId;
  if (req.body.subject_user_id !== undefined && req.body.subject_user_id !== null) {
    subjectUserId = Number(req.body.subject_user_id);
    if (!Number.isSafeInteger(subjectUserId) || subjectUserId < 1) {
      return res.status(400).json({ error: 'subject_user_id must be a valid user ID.', code: 400 });
    }
  }
  const subject = db.get().prepare(`
    SELECT u.id,
      EXISTS(SELECT 1 FROM split_expense_guest_users sg WHERE sg.user_id = u.id) AS is_split_guest
    FROM users u WHERE u.id = ?
  `).get(subjectUserId);
  if (!subject) {
    return res.status(400).json({ error: 'Token subject user was not found.', code: 400, reason: 'api_tokens_subject_unknown' });
  }
  if (subject.is_split_guest) {
    return res.status(400).json({ error: 'A split-expense guest cannot be an API token subject.', code: 400 });
  }
  // EIN DISPLAY IST NUR UEBER SEIN GERAET ERREICHBAR - auch hier (#1208).
  //
  // Ohne diese Zeile waere der Weg drumherum offen: ein Administrator traegt
  // die Display-Id als `subject_user_id` ein und bekommt ein API-Token auf
  // dieses Konto. Der Token-Zweig in `requireAuth` loest Rechte OHNE
  // `isDisplay` auf - die feste Leseliste aus display-scopes.js greift also
  // nicht, und ein ungescoptes Token haette die vollen Schreibrechte eines
  // gewoehnlichen Mitglieds unter dem Namen des Wandtabletts. Ein Konto, das
  // sich nicht anmelden kann, darf auch kein Credential neben seinem Geraet
  // bekommen; dieselbe Erwaegung wie beim Ausgaben-Gast eine Zeile darueber.
  if (isDisplayAccount(subjectUserId, { db: db.get() })) {
    return res.status(400).json({ error: 'A display cannot be an API token subject.', code: 400 });
  }
  // Und ein Ehemaliger handelt nicht mehr (#1381): die Anmeldung wiese das
  // Token ohnehin ab, also entsteht es gar nicht erst.
  if (!isActiveAccount(subjectUserId, { db: db.get() })) {
    return res.status(400).json({
      error: 'A deactivated account cannot be an API token subject.', code: 400, reason: 'account_deactivated',
    });
  }

  const result = db.get().prepare(`
    INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id, expires_at, scopes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(name, tokenHash, tokenPrefix, req.authUserId, subjectUserId, normalizedExpiresAt, serializedScopes);

  const row = db.get().prepare(`
    SELECT t.*, ${apiTokenUsableSql('t')} AS usable,
      creator.display_name AS creator_name,
      subject.id AS effective_subject_user_id,
      subject.display_name AS subject_name
    FROM api_tokens t
    LEFT JOIN users creator ON creator.id = t.created_by
    LEFT JOIN users subject ON subject.id = COALESCE(t.subject_user_id, t.created_by)
    WHERE t.id = ?
  `).get(result.lastInsertRowid);

  res.status(201).json({ data: publicApiToken(row), token });
});

router.delete('/api-tokens/:id', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req, res) => {
  // `idParam()` lets only decimal digits through, each a finite number.
  const id = Number(req.params.id);
  const result = db.get().prepare(`
    UPDATE api_tokens
    SET revoked_at = COALESCE(revoked_at, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    WHERE id = ? AND kind = 'integration'
  `).run(id);

  if (result.changes === 0) return res.status(404).json({ error: 'API token not found.', code: 404 });
  res.json({ ok: true });
});

/**
 * POST /api/v1/auth/api-tokens/:id/remove
 * Entfernt die Zeile eines Tokens, das nicht mehr gilt (D#1672).
 *
 * EIGENE ROUTE, WEIL `DELETE /api-tokens/:id` SCHON "WIDERRUFEN" HEISST und in
 * der zugesagten /api/v1-Oberflaeche so bleibt: ein Client, der dort loescht,
 * erwartet eine Zeile mit `revoked_at`, keine Luecke. Die Form folgt
 * `POST /displays/:id/devices/:deviceId/revoke` - das Verb als letztes Segment.
 *
 * NUR WAS NICHT MEHR GILT. Ein aktives Token zu entfernen hiesse, einen
 * Zugang zu beenden, ohne dass davon etwas stehen bleibt: der Widerruf ist der
 * Weg, und er hinterlaesst den Zeitpunkt. Erst die tote Zeile darf gehen - sie
 * blieb bis hierhin fuer immer in der Liste. Loeschen und Pruefen sind EINE
 * Anweisung, damit zwischen beiden nichts liegt.
 * Response: { ok: true }
 */
router.post('/api-tokens/:id/remove', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req, res) => {
  // `12abc` ist keine Id: das Dokument laesst nur Ziffern durch (idParam()).
  // Eine Route, die endgueltig loescht, raet nicht, welche Zeile gemeint war.
  // Die Pruefung bleibt: idParam() hat keine Untergrenze, und
  // `-99999999999999999999` ist keine sichere Ganzzahl.
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'Invalid token ID.', code: 400 });

  const result = db.get().prepare(`
    DELETE FROM api_tokens WHERE id = ? AND kind = 'integration' AND NOT ${apiTokenUsableSql('api_tokens')}
  `).run(id);
  if (result.changes > 0) return res.json({ ok: true });

  const exists = db.get().prepare("SELECT 1 FROM api_tokens WHERE id = ? AND kind = 'integration'").get(id);
  if (!exists) return res.status(404).json({ error: 'API token not found.', code: 404 });
  return res.status(409).json({
    error: 'An active API token cannot be removed. Revoke it first.',
    code: 409,
    reason: 'api_token_active',
  });
});

/**
 * Liest `homeassistant_user_id` aus einem Admin-Request.
 *
 * Home Assistant hat keinen E-Mail-Claim, also findet die erste Anmeldung ein
 * bestehendes Konto nie von selbst, und Verknuepfen unter Einstellungen > Konto
 * setzt eine Passwort-Anmeldung voraus. Ein Konto ohne Passwort liesse sich so
 * nie an einen HA-Benutzer binden. Der Administrator traegt die ID deshalb
 * selbst ein (HA: Einstellungen > Personen > Benutzer, erweiterter Modus).
 *
 * Nur fuer Home Assistant: dort ist die ID eine feste, ablesbare 32-stellige
 * Hex-Kennung. Ein `sub` beliebiger OIDC-Anbieter bleibt beim Verknuepfen
 * durch den Nutzer selbst, der ihn mit seiner Anmeldung belegt.
 *
 * @returns {{ value?: undefined|null|string, error?: string, invalid?: boolean }}
 *   `undefined` = unveraendert, `null` = Bindung loesen, sonst die ID.
 * @param {{homeassistant_user_id?: unknown}} body
 */
function parseHomeAssistantUserId(body) {
  if (body.homeassistant_user_id === undefined) return { value: undefined };
  const raw = body.homeassistant_user_id === null ? '' : String(body.homeassistant_user_id).trim().toLowerCase();
  if (ssoProvider() !== 'homeassistant') {
    // Leer mitgeschickt ist folgenlos; eine ID ohne HA-Anmeldung waere tot.
    if (!raw) return { value: undefined };
    return { error: 'A Home Assistant user ID requires sign-in with Home Assistant (HOMEASSISTANT_URL).' };
  }
  if (!raw) return { value: null };
  if (!/^[0-9a-f]{32}$/.test(raw)) {
    return { error: 'A Home Assistant user ID is 32 hexadecimal characters.', invalid: true };
  }
  return { value: raw };
}

/**
 * Antwort auf eine abgelehnte `homeassistant_user_id`. Nur die falsch geformte
 * ID hat einen Satz im Mitglieder-Dialog; eine ID ohne Home Assistant als
 * SSO-Quelle schickt das Formular nicht (das Feld ist dann verborgen).
 * @param {any} res
 * @param {{error?: string, invalid?: boolean}} parsed
 */
function refuseHomeAssistantUserId(res, parsed) {
  if (parsed.invalid) {
    return res.status(400).json({ error: parsed.error, code: 400, reason: 'members_ha_user_id_invalid' });
  }
  return res.status(400).json({ error: parsed.error, code: 400 });
}

/**
 * Ist die HA-ID schon an ein ANDERES Konto gebunden?
 *
 * Bewusst ueber alle Anbieter: `oidc_sub` ist ueber den partiellen
 * UNIQUE-Index ohnehin eindeutig, ein `sub` eines frueheren OIDC-Anbieters mit
 * derselben Zeichenfolge liesse den Schreibvorgang also ebenfalls scheitern.
 *
 * @param {string} sub
 * @param {number|bigint|null} [excludeUserId]
 * @returns {boolean}
 */
function homeAssistantUserIdTaken(sub, excludeUserId = null) {
  return !!db.get().prepare('SELECT 1 FROM users WHERE oidc_sub = ? AND id IS NOT ?').get(sub, excludeUserId);
}

/**
 * POST /api/v1/auth/users
 * Admin only. Erstellt neues Familienmitglied.
 * Body: { username, display_name, password?, sso_only?, avatar_color?, family_role?, system_admin? }
 * Response: { user: { id, username, display_name, avatar_color, role } }
 *
 * `sso_only: true` legt ein Konto ohne Passwort an (#847). Bis dahin musste ein
 * Admin, der ein Konto fuer einen SSO-Nutzer vorbereitet, ein Passwort
 * erfinden - und das erfundene Passwort blieb ein funktionierender Zugang.
 * Ausdruecklich ein eigenes Feld und nicht "Passwort weggelassen": ein
 * vergessenes Feld darf nie still ein Konto ohne Passwort ergeben.
 */
router.post('/users', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), async (req, res) => {
  try {
    const {
      username,
      display_name,
      password,
      sso_only,
      avatar_color = avatarColors[crypto.randomInt(avatarColors.length)],
      avatar_data,
      family_role = 'other',
      system_admin,
    } = req.body;
    // Nur `system_admin: true` macht einen Administrator (#2810): der
    // undokumentierte Zweitweg `role: 'admin'` ist weg, `role` ist ein
    // unbekanntes Feld wie jedes andere.
    const role = system_admin === true ? 'admin' : 'member';
    const ssoOnly = sso_only === true;

    if (!username || !display_name || (!ssoOnly && !password)) {
      return res.status(400).json({ error: 'Username, display name, and password are required.', code: 400 });
    }

    if (!ssoOnly && normalizePassword(password).length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 400 });
    }

    if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) {
      return res.status(400).json({ error: 'Username must be 3-64 characters long and may only contain letters, numbers, dots, hyphens, and underscores.', code: 400, reason: 'members_username_invalid' });
    }

    if (display_name.length > DISPLAY_NAME_MAX) {
      return res.status(400).json({ error: 'Display name may be at most 128 characters long.', code: 400 });
    }

    // `family_role` (`enum` FAMILY_ROLES, and the CHECK of `users.family_role`)
    // and a sent `avatar_color` (`pattern` COLOR_PATTERN) are the schema's
    // rules (#2810 group 12b); the default colour comes from `avatarColors`.
    // The colour stands in a style attribute: the pattern is its only rule,
    // test:validate-auth-admin binds it at the built document.
    const normalizedAvatarData = normalizeAvatarData(avatar_data);
    if (normalizedAvatarData?.error) {
      return res.status(400).json({ error: normalizedAvatarData.error, code: 400 });
    }
    const memberFields = validateMemberProfileFields(req.body);
    if (memberFields.errors.length) {
      return res.status(400).json({ error: memberFields.errors.join(' '), code: 400 });
    }

    // Hashen vor allen Pruefungen gegen den DB-Zustand: zwischen Pruefung und
    // Schreiben darf kein `await` liegen, sonst kann ein paralleler Request den
    // Zustand dazwischen aendern (CONTRIBUTING: keine Checks vor einem await).
    const hash = ssoOnly ? OIDC_PASSWORD_SENTINEL : await hashPassword(password);

    // Erst hier, weil die Pruefung die E-Mail braucht: ein neues Konto ist noch
    // mit nichts verknuepft, also ist die Adresse sein einziger Weg hinein.
    const haUserId = parseHomeAssistantUserId(req.body);
    if (haUserId.error) return refuseHomeAssistantUserId(res, haUserId);
    if (haUserId.value && homeAssistantUserIdTaken(haUserId.value)) {
      return res.status(409).json({
        error: 'This Home Assistant user is already linked to another member.', code: 409, reason: 'members_ha_user_id_taken',
      });
    }

    const ssoOnlyError = assertSsoOnlyAllowed(ssoOnly, password, {
      linked: !!haUserId.value,
      email: memberFields.values.email,
    });
    if (ssoOnlyError) return refuseSsoOnly(res, ssoOnlyError);

    // Das Recht gilt am Schreiben, nicht am Eingang (#2947): wer waehrend des
    // Hashens die Administratorrolle verlor, legt kein Konto mehr an.
    const outcome = withTx(db.get(), () => {
      const refusedNow = gateRefusalNow(db.get(), req, { admin: true });
      if (refusedNow) return { refusedNow, created: null };
      const created = db.get()
        .prepare(`
          INSERT INTO users (username, display_name, password_hash, avatar_color, avatar_data, role, family_role)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(username, display_name, hash, avatar_color, normalizedAvatarData ?? null, role, family_role);
      if (haUserId.value) {
        db.get().prepare('UPDATE users SET oidc_sub = ?, oidc_provider = ? WHERE id = ?')
          .run(haUserId.value, homeAssistantProviderKey(), created.lastInsertRowid);
      }
      // Kinder-Startrechte (R20): in derselben Transaktion wie das Konto, damit
      // es nie einen Moment mit Budget und Haushaltshilfe-Loehnen gibt.
      applyChildStartPermissions(db.get(), {
        id: Number(created.lastInsertRowid), role, family_role,
      });
      syncFamilyMemberArtifacts(db.get(), created.lastInsertRowid, {
        displayName: display_name,
        phone: memberFields.values.phone,
        email: memberFields.values.email,
        birthDate: memberFields.values.birth_date,
        birthYearUnknown: memberFields.values.birth_year_unknown,
        avatarData: normalizedAvatarData ?? null,
        actorUserId: req.authUserId,
      });
      return { refusedNow: null, created };
    });
    if (outcome.refusedNow) return outcome.refusedNow(res);
    const result = /** @type {NonNullable<typeof outcome.created>} */ (outcome.created);

    const createdUser = adminUserRow(result.lastInsertRowid);

    res.status(201).json({
      user: publicUser(createdUser),
    });
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint')) {
      return res.status(409).json({ error: 'Username is already taken.', code: 409, reason: 'members_username_taken' });
    }
    throw err;
  }
});

/**
 * PATCH /api/v1/auth/users/:id
 * Admin only. Updates a family member profile, system-admin flag, and
 * optionally resets the member's password (e.g. when they forgot it and
 * have no working email for the self-service reset flow).
 *
 * `sso_only` schaltet ein bestehendes Konto zwischen "hat ein Passwort" und
 * "kommt nur per SSO herein" um (#847). Damit ist das Entfernen eines Passworts
 * eine Entscheidung pro Konto, die der Admin ausdruecklich trifft - und keine
 * Nebenwirkung einer Umgebungsvariablen, die beim Zuruecksetzen stillschweigend
 * jedes Passwort im Haushalt geloescht haette.
 */
router.patch('/users/:id', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), async (req, res) => {
  try {
    // `idParam()` lets only decimal digits through, each a finite number; an
    // id that is no account (`-1`, `-99999999999999999999`) is the 404 below.
    const userId = Number(req.params.id);

    // HASH FIRST, THEN NOTHING ELSE AWAITS (#2612). `hashPassword` is the only
    // `await` in this handler. It used to sit between the last-admin check and
    // the write of `role`: two admins demoting each other with a password
    // change both passed the check while the other still counted, both writes
    // landed, and the household had no administrator left. Hashing here, before
    // anything is read, leaves the rest of the handler synchronous, so the
    // checks and the write below see the same `users` table. The length rule
    // is still enforced further down; a too-short password is never hashed.
    const newPassword = req.body.password !== undefined ? String(req.body.password) : '';
    const hashedNewPassword = newPassword && normalizePassword(newPassword).length >= 8
      ? await hashPassword(newPassword)
      : null;

    const existing = db.get().prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`).get(userId);
    if (!existing) return res.status(404).json({ error: 'User not found.', code: 404, reason: 'members_member_not_found' });
    // EIN DISPLAY IST KEIN MITGLIED, ALSO AUCH HIER NICHT (#1208). Die Liste
    // darunter kennt es nicht mehr, diese Route kannte es noch: eine Id aus
    // `GET /displays` reichte, um dem Tablett einen Familiennamen, eine Rolle
    // und - ueber `syncFamilyMemberArtifacts` - einen Kontakt zu geben, also
    // genau die Eintraege, aus denen es herausgehalten wird. Mit
    // `system_admin` obendrein waere es ein Administrator, der sich nicht
    // anmelden kann; ein echter Administrator koennte sich dann selbst
    // herabstufen und den Haushalt ohne jeden Zugang zurueck lassen.
    // Verwaltet wird ein Display unter /displays, sonst nirgends.
    if (isDisplayAccount(userId, { db: db.get() })) {
      return res.status(404).json({ error: 'User not found.', code: 404, reason: 'members_member_not_found' });
    }

    const username = req.body.username !== undefined ? String(req.body.username || '').trim() : existing.username;
    const displayName = req.body.display_name !== undefined ? String(req.body.display_name || '').trim() : existing.display_name;
    const avatarColor = req.body.avatar_color !== undefined ? String(req.body.avatar_color || '').trim() : existing.avatar_color;
    const familyRole = req.body.family_role !== undefined ? String(req.body.family_role || '').trim() : existing.family_role;
    const nextRole = req.body.system_admin !== undefined
      ? (req.body.system_admin === true ? 'admin' : 'member')
      : existing.role;
    const avatarData = req.body.avatar_data !== undefined
      ? normalizeAvatarData(req.body.avatar_data)
      : existing.avatar_data;

    if (!username || !displayName) {
      return res.status(400).json({ error: 'Username and display name are required.', code: 400 });
    }
    if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) {
      return res.status(400).json({ error: 'Username must be 3-64 characters long and may only contain letters, numbers, dots, hyphens, and underscores.', code: 400, reason: 'members_username_invalid' });
    }
    if (displayName.length > DISPLAY_NAME_MAX) {
      return res.status(400).json({ error: 'Display name may be at most 128 characters long.', code: 400 });
    }
    // A sent `family_role` and `avatar_color` are the schema's rules (`enum`
    // FAMILY_ROLES, `pattern` COLOR_PATTERN; #2810 group 12b); the stored role
    // is held by the CHECK of `users.family_role`. The stored colour is not
    // this request's: a row from before the pattern (`red`) no longer turns
    // every change of the member into a 400.
    if (avatarData?.error) {
      return res.status(400).json({ error: avatarData.error, code: 400 });
    }
    const memberFields = validateMemberProfileFields(req.body);
    if (memberFields.errors.length) {
      return res.status(400).json({ error: memberFields.errors.join(' '), code: 400 });
    }

    if (newPassword && normalizePassword(newPassword).length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 400 });
    }

    // undefined = unveraendert; nur ein mitgesendetes Feld schaltet um.
    const ssoOnly = req.body.sso_only !== undefined
      ? req.body.sso_only === true
      : null;
    // Ein bereits verknuepftes Konto braucht keine E-Mail mehr - sein `sub`
    // findet es. Sonst zaehlt die Adresse, die nach diesem Aufruf gilt.
    const linkedRow = db.get().prepare('SELECT oidc_sub FROM users WHERE id = ?').get(userId);
    const haUserId = parseHomeAssistantUserId(req.body);
    if (haUserId.error) return refuseHomeAssistantUserId(res, haUserId);
    // Nur ein echter Wechsel zaehlt; die Verwaltung schickt das Feld bei jeder
    // Speicherung mit.
    // Verglichen wird mit der ID, die die Verwaltung SIEHT: eine Bindung an
    // einen frueheren OIDC-Anbieter zeigt sie leer an, und ein leer
    // zurueckgeschicktes Feld darf die nicht stillschweigend loesen.
    const currentHaUserId = /** @type {{homeassistant_user_id?: string|null}|undefined} */ (adminUserRow(userId))?.homeassistant_user_id ?? null;
    const haLinkChange = haUserId.value !== undefined && haUserId.value !== currentHaUserId
      ? haUserId.value
      : undefined;
    if (haLinkChange && homeAssistantUserIdTaken(haLinkChange, userId)) {
      return res.status(409).json({
        error: 'This Home Assistant user is already linked to another member.', code: 409, reason: 'members_ha_user_id_taken',
      });
    }
    const linkedAfter = haLinkChange === undefined ? !!linkedRow?.oidc_sub : !!haLinkChange;
    const effectiveEmail = memberFields.values.email !== undefined
      ? memberFields.values.email
      : existing.email;
    const ssoOnlyError = assertSsoOnlyAllowed(ssoOnly === true, newPassword, {
      linked: linkedAfter,
      email: effectiveEmail,
      excludeUserId: userId,
    });
    if (ssoOnlyError) return refuseSsoOnly(res, ssoOnlyError);

    // Zurueck zu "hat ein Passwort" geht nur MIT einem Passwort: sonst bliebe
    // der Platzhalter stehen und das Konto haette weder SSO-Pflicht noch einen
    // Zugang, den jemand kennt.
    const existingHash = db.get().prepare('SELECT password_hash FROM users WHERE id = ?').get(userId)?.password_hash;
    if (ssoOnly === false && isSsoOnlyAccount(existingHash) && !newPassword) {
      return res.status(400).json({ error: 'Turning off SSO-only requires setting a password.', code: 400 });
    }
    // Loesen kostet ein Konto ohne Passwort den einzigen Zugang - wie bei
    // unlinkOidcAccount. Wer zugleich ein Passwort setzt, darf.
    if (haLinkChange === null) {
      const staysSsoOnly = ssoOnly === true || (ssoOnly === null && isSsoOnlyAccount(existingHash));
      if (staysSsoOnly && !newPassword) {
        return res.status(400).json({
          error: 'An account without a password cannot be unlinked. Set a password first.', code: 400, reason: 'members_ha_unlink_no_password',
        });
      }
      const lastSsoAdminError = assertSsoAdminWouldRemain(userId, 'member');
      if (lastSsoAdminError) return res.status(400).json({ error: lastSsoAdminError, code: 400, reason: 'last_sso_admin' });
    }

    // Ein Ehemaliger wird nicht Administrator (#1381): er kaeme nie an
    // `requireAdmin` vorbei, stuende aber als Administrator in der Verwaltung.
    if (nextRole === 'admin' && existing.role !== 'admin' && !isActiveAccount(userId, { db: db.get() })) {
      return res.status(400).json({
        error: 'A deactivated account cannot become an administrator.', code: 400, reason: 'account_deactivated',
      });
    }

    // Nur ein echter UEBERGANG schreibt und meldet ab. Die Verwaltung schickt
    // den Umschalter bei JEDER Speicherung mit, also auch beim Aendern des
    // Namens oder der Farbe eines laengst SSO-gefuehrten Kontos - der Zweig
    // haette den Platzhalter dann erneut geschrieben und `invalidateUserSessions`
    // ausgeloest. Das Mitglied waere auf allen Geraeten abgemeldet worden, ohne
    // dass sich an seinem Zugang das Geringste geaendert hat.
    const alreadySsoOnly = isSsoOnlyAccount(existingHash);
    const newPasswordHash = (ssoOnly === true && !alreadySsoOnly)
      ? OIDC_PASSWORD_SENTINEL
      : hashedNewPassword;

    // The last-admin checks run inside the same transaction as the write
    // (#2612). A better-sqlite3 transaction is synchronous and cannot hold an
    // `await`, so check and write can never be split again by a yield point.
    const database = db.get();
    const refusal = withTx(database, () => {
      // Das Recht gilt am Schreiben, nicht am Eingang (#2626, wie POST /users
      // #2947): wer waehrend des Hashens die Administratorrolle verlor oder
      // deaktiviert wurde, schreibt nichts und bekommt die Antwort des Gates.
      const refusedNow = gateRefusalNow(database, req, { admin: true });
      if (refusedNow) return { refusedNow };

      // Dieselben Gruende wie beim Entfernen (#1909): die Verwaltung sagt den
      // Satz dazu, auch wenn ein Admin sich selbst herabstuft.
      const adminError = assertAdminWouldRemain(userId, nextRole);
      if (adminError) return { body: { error: adminError, code: 400, reason: 'last_admin' } };

      // Dieselbe Frage fuer den SSO-Zustand: eine Herabstufung darf den Riegel
      // des Haushalts nicht nebenbei aufmachen (#847).
      const ssoAdminError = assertSsoAdminWouldRemain(userId, nextRole);
      if (ssoAdminError) return { body: { error: ssoAdminError, code: 400, reason: 'last_sso_admin' } };

      db.get().prepare(`
        UPDATE users
        SET username = ?, display_name = ?, avatar_color = ?, avatar_data = ?, role = ?, family_role = ?
        WHERE id = ?
      `).run(username, displayName, avatarColor || '#007AFF', avatarData ?? null, nextRole, familyRole, userId);

      if (newPasswordHash) {
        database.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newPasswordHash, userId);
        invalidateUserSessions(userId, req.sessionID, database, true);
      }
      if (haLinkChange !== undefined) {
        db.get().prepare('UPDATE users SET oidc_sub = ?, oidc_provider = ? WHERE id = ?')
          .run(haLinkChange, haLinkChange ? homeAssistantProviderKey() : null, userId);
      }

      syncFamilyMemberArtifacts(db.get(), userId, {
        displayName,
        phone: memberFields.values.phone,
        email: memberFields.values.email,
        birthDate: memberFields.values.birth_date,
        birthYearUnknown: memberFields.values.birth_year_unknown,
        avatarData: avatarData ?? null,
        actorUserId: req.authUserId,
      });
      if (nextRole !== existing.role || familyRole !== existing.family_role) {
        syncFastingRemindersForUser(db.get(), userId);
        // Herabstufung oder ein Rollenprofil ohne Betraege: die Zahlungs-
        // aufgaben dieses Kontos gelten neu (services/payment-task-audience.js).
        revokePaymentTasksForUsers(db.get(), [userId]);
      }
      return null;
    });
    if (refusal?.refusedNow) return refusal.refusedNow(res);
    if (refusal?.body) return res.status(400).json(refusal.body);

    // Eine geaenderte oder geloeste Bindung beendet die Sitzungen, die ueber
    // die alte geoeffnet wurden - sonst behielte z. B. das Kind, dessen ID
    // versehentlich beim Elternteil stand, nach der Korrektur dessen Sitzung.
    // Ein neues Passwort beendet sie schon in der Transaktion oben.
    const bindingReplaced = haLinkChange !== undefined && !!linkedRow?.oidc_sub;
    if (bindingReplaced) {
      invalidateUserSessions(userId, req.sessionID);
    }

    if (nextRole !== existing.role) {
      updateUserRoleSessions(userId, nextRole);
      if (userId === req.authUserId && req.session) req.session.role = nextRole;
    }

    const updated = adminUserRow(userId);
    res.json({ user: publicUser(updated) });
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint')) {
      return res.status(409).json({ error: 'Username is already taken.', code: 409, reason: 'members_username_taken' });
    }
    throw err;
  }
});

/**
 * PATCH /api/v1/auth/me/profile
 * Updates the current user's profile picture and basic profile fields.
 */
router.patch('/me/profile', requireAuth, csrfMiddleware, validateRequest(), (req, res) => {
  const existing = db.get().prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`).get(req.authUserId);
  if (!existing) return res.status(404).json({ error: 'User not found.', code: 404 });

  const displayName = req.body.display_name !== undefined ? String(req.body.display_name || '').trim() : existing.display_name;
  const avatarColor = req.body.avatar_color !== undefined ? String(req.body.avatar_color || '').trim() : existing.avatar_color;
  const avatarData = req.body.avatar_data !== undefined
    ? normalizeAvatarData(req.body.avatar_data)
    : existing.avatar_data;
  const memberFields = validateMemberProfileFields(req.body);

  if (!displayName) return res.status(400).json({ error: 'Display name is required.', code: 400 });
  if (displayName.length > DISPLAY_NAME_MAX) {
    return res.status(400).json({ error: 'Display name may be at most 128 characters long.', code: 400 });
  }
  // Die Farbe steht bei allen Mitgliedern in einem style-Attribut: nur #RRGGBB,
  // sonst setzt sich ein Konto eine CSS-Deklaration in fremde Ansichten. Eine
  // GESENDETE Farbe haelt das Schema (`pattern` COLOR_PATTERN, gebunden in
  // test:validate-auth; #2810 Gruppe 12b). Die gespeicherte ist nicht die
  // dieses Aufrufs: eine Altzeile (`red`) machte sonst jede Profilaenderung
  // zu einem 400, das mit dem Rumpf nichts zu tun hat.
  if (avatarData?.error) {
    return res.status(400).json({ error: avatarData.error, code: 400 });
  }
  if (memberFields.errors.length) {
    return res.status(400).json({ error: memberFields.errors.join(' '), code: 400 });
  }

  // Eine Adresse, die schon ein anderes Konto traegt, setzt sich ein
  // Mitglied nicht selbst (GHSA-6pmj-w42g-g6qv): sonst stellte es die
  // Mehrdeutigkeit her, an der SSO-Verknuepfung und Passwort-Reset des
  // anderen scheitern. Ein Admin darf das bewusst (Familienpostfach).
  // Synchron bis zum Schreiben: kein await zwischen Pruefung und UPDATE.
  if (memberFields.values.email !== undefined && !isAdminRequest(req)) {
    const taken = emailsTakenByOtherAccounts(db.get(), {
      userId: req.authUserId,
      before: storedAccountEmails(db.get(), req.authUserId),
      after: [memberFields.values.email],
    });
    if (taken.length) {
      return res.status(409).json({ error: EMAIL_IN_USE_MESSAGE, code: 409, reason: 'email_in_use' });
    }
  }

  withTx(db.get(), () => {
    db.get().prepare(`
      UPDATE users
      SET display_name = ?, avatar_color = ?, avatar_data = ?
      WHERE id = ?
    `).run(displayName, avatarColor || '#007AFF', avatarData ?? null, req.authUserId);
    syncFamilyMemberArtifacts(db.get(), req.authUserId, {
      displayName,
      phone: memberFields.values.phone,
      email: memberFields.values.email,
      birthDate: memberFields.values.birth_date,
      birthYearUnknown: memberFields.values.birth_year_unknown,
      avatarData: avatarData ?? null,
      actorUserId: req.authUserId,
    });
  });

  const updated = db.get().prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`).get(req.authUserId);
  res.json({ user: publicUser(updated) });
});

// Status je Grund aus services/gravatar.js. Ein Grund, der hier fehlt, ist ein
// Betreiberfehler (gravatar_bad_base_url) und faellt auf 500 - absichtlich
// laut, nicht als "abgeschaltet" getarnt: eine falsch gesetzte Variable soll
// im Log stehen, nicht als Produktentscheidung durchgehen. Die 403 und die 409
// der Route stehen NICHT hier, sondern als Literal an ihrer Stelle: sie kommen
// nicht aus dem Dienst, sondern aus dem Konto.
const GRAVATAR_STATUS = {
  no_email: 400,
  gravatar_disabled: 404,
  gravatar_unreachable: 502,
  gravatar_too_large: 413,
  gravatar_not_image: 415,
};

/**
 * Darf die Kontoseite den Gravatar-Knopf zeigen? Nur wenn der Betreiber den
 * Import eingeschaltet hat (GRAVATAR_BASE_URL gesetzt) UND das Konto ein
 * Haushaltsmitglied ist - dieselben zwei Riegel, die die Route vor dem Abruf
 * prueft. Als Boolean an GET /auth/me; die URL selbst verlaesst den Server nie.
 */
function gravatarAvailable(userId) {
  return gravatarEnabled() && isHouseholdMember(userId, { db: db.get() });
}

/**
 * Was GET /auth/me der Kontoseite ueber den Import sagt: ob es den Knopf gibt,
 * und WELCHEN Dienst der Hinweis nennen muss. `gravatarHost` ist der Hostname
 * der geprueften Basis-URL (gravatarHost() im Dienst) und nur dann gesetzt,
 * wenn es den Knopf gibt - ein Split-Gast oder ein Server ohne Import erfaehrt
 * nicht, was eingetragen ist. null bei einer falsch gesetzten Basis: dann nennt
 * die Seite keinen Dienst, und der Klick meldet den Betreiberfehler (500).
 */
function gravatarClientState(userId) {
  const available = gravatarAvailable(userId);
  return { gravatarAvailable: available, gravatarHost: available ? (gravatarHost() || null) : null };
}

/**
 * POST /api/v1/auth/me/avatar/gravatar
 * Holt das Gravatar zur eigenen gespeicherten Adresse EINMAL und legt es wie
 * einen Upload ab: derselbe Weg wie PATCH /me/profile mit `avatar_data`
 * (normalizeAvatarData, users.avatar_data, Geburtstagsfoto-Spiegel). Danach
 * wird nichts mehr nachgeladen; ein spaeterer Upload ueberschreibt es, ein
 * spaeterer Import den Upload - es gewinnt, was zuletzt gespeichert wurde.
 *
 * AUS, SOLANGE GRAVATAR_BASE_URL NICHT GESETZT IST: dann antwortet die Route
 * vor allem anderen 404 gravatar_disabled, und es geht nichts hinaus.
 *
 * Nur fuer sich selbst und nur fuer ein Haushaltsmitglied: die Adresse eines
 * Split-Gasts traegt ein, wer die Gruppe verwaltet, nicht der Gast - also
 * 403 not_a_household_member, bevor irgendetwas abgerufen wird. Ein
 * Wandtablett weist schon der Riegel des Routers ab (403 display_account).
 *
 * DER ABRUF DAUERT BIS ZU 8 SEKUNDEN, und in der Zeit kann sich das Konto
 * aendern. Deshalb ein Schnappschuss VOR dem await (avatar_data und der
 * Vergleichsschluessel der Adresse) und in der Transaktion derselbe Blick noch
 * einmal: ist das Konto kein Mitglied mehr, die Adresse eine andere oder das
 * Bild nicht mehr das von vorher, wird NICHTS geschrieben (409 gravatar_stale)
 * - die spaetere Handlung des Mitglieds gewinnt, nicht der laufende Abruf.
 *
 * Response: { data: User } | { error, code, reason } mit reason aus
 *   no_email, gravatar_disabled, gravatar_not_found, gravatar_unreachable,
 *   gravatar_too_large, gravatar_not_image, gravatar_rate_limited,
 *   not_a_household_member, gravatar_stale.
 *
 * Als Builder wie buildResetRoutes(): die Suite reicht einen Abruf ohne Netz
 * hinein und prueft den Rest - Riegel, Limiter, Speicherung, Spiegel - gegen
 * den echten Handler.
 */
export function buildGravatarRoute(targetRouter, { fetch = fetchGravatar, limiter = gravatarLimiter } = {}) {
  targetRouter.post('/me/avatar/gravatar', requireAuth, csrfMiddleware, limiter, validateRequest(), async (req, res) => {
    if (!gravatarEnabled()) {
      return res.status(404).json({ error: 'Gravatar import is switched off on this server.', code: 404, reason: 'gravatar_disabled' });
    }
    const userId = req.authUserId;
    const existing = db.get().prepare('SELECT id, avatar_data FROM users WHERE id = ?').get(userId);
    if (!existing) return res.status(404).json({ error: 'User not found.', code: 404 });
    if (!isHouseholdMember(userId, { db: db.get() })) {
      return res.status(403).json({ error: 'Only household members can fetch a Gravatar.', code: 403, reason: 'not_a_household_member' });
    }

    // Der Schnappschuss, gegen den die Transaktion unten prueft.
    const avatarBefore = existing.avatar_data ?? null;
    const email = memberEmail(userId);
    const keyBefore = emailMatchKey(email);
    // Die Seite schickt die Adresse mit, die ihr Hinweis nennt. Hat ein
    // anderes Mitglied den Kontakt seitdem geaendert, wird nicht das Bild
    // einer Adresse geholt, die das Mitglied nie gesehen hat - Absage VOR dem
    // Abruf. Ohne das Feld (API-Aufrufer) gilt die gespeicherte Adresse. Ist keine gespeichert,
    // bleibt es beim 400 no_email unten. Dass `email` Text ist, prueft das
    // Schema der Operation vor dem Handler (validateRequest()).
    if (keyBefore && req.body?.email !== undefined && emailMatchKey(req.body.email) !== keyBefore) {
      log.info('Gravatar import refused: the page showed another address', { userId });
      return res.status(409).json({
        error: 'Your email address changed since the page was loaded. Reload and try again.',
        code: 409,
        reason: 'gravatar_stale',
      });
    }
    let fetched;
    try {
      fetched = await fetch(email);
    } catch (err) {
      if (!(err instanceof GravatarError)) throw err;
      const status = GRAVATAR_STATUS[err.reason] ?? 500;
      // Ohne Hash und ohne URL: das Log soll sagen, WAS schiefging, nicht WER
      // gefragt wurde. Von der `cause` nur der Code (ENOTFOUND, ECONNRESET),
      // nicht die Meldung - die traegt bei einem DNS-Fehler den Host der
      // Basis-URL. Ein Betreiberfehler (500) bekommt nach aussen einen
      // neutralen Satz; der genaue steht im Log, wo der Betreiber liest.
      // Genau die 500, nicht "ab 500": ein 502 gravatar_unreachable ist kein
      // Betreiberfehler, und sein Satz nennt den Dienst, der nicht antwortete.
      const operatorError = status === 500;
      log.info('Gravatar import refused', { userId, reason: err.reason, cause: err.cause?.code ?? err.cause?.name, detail: operatorError ? err.message : undefined });
      const error = operatorError ? 'Gravatar import is misconfigured on this server.' : err.message;
      return res.status(status).json({ error, code: status, reason: err.reason });
    }
    if (!fetched) {
      log.info('Gravatar import: no picture', { userId });
      return res.status(404).json({ error: `${gravatarHost()} has no picture for your email address.`, code: 404, reason: 'gravatar_not_found' });
    }

    // Derselbe Filter wie beim Upload. Er kann hier nur noch an der Laenge
    // scheitern, und auch das nicht, solange MAX_GRAVATAR_BYTES in Base64
    // unter MAX_AVATAR_DATA_LENGTH bleibt - geprueft wird trotzdem, damit die
    // Zusicherung an der Stelle steht, an der sie gilt.
    const avatarData = normalizeAvatarData(fetched.dataUrl);
    if (avatarData?.error) {
      return res.status(415).json({ error: avatarData.error, code: 415, reason: 'gravatar_not_image' });
    }

    // Synchron: zwischen dem zweiten Blick und dem Schreiben liegt kein await.
    // Der Adressvergleich laeuft ueber emailMatchKey() - eine Aenderung nur
    // der Grossschreibung ergibt denselben Hash und ist kein Grund zur Absage.
    const stored = withTx(db.get(), () => {
      const now = db.get().prepare('SELECT avatar_data FROM users WHERE id = ?').get(userId);
      if (!now
        || !isHouseholdMember(userId, { db: db.get() })
        || emailMatchKey(memberEmail(userId)) !== keyBefore
        || (now.avatar_data ?? null) !== avatarBefore) {
        return false;
      }
      db.get().prepare('UPDATE users SET avatar_data = ? WHERE id = ?').run(avatarData, userId);
      syncFamilyMemberArtifacts(db.get(), userId, { avatarData, actorUserId: userId });
      return true;
    });
    if (!stored) {
      log.info('Gravatar import discarded: account changed during the fetch', { userId });
      return res.status(409).json({
        error: 'Your picture, address or account changed while the picture was being fetched. Nothing was stored.',
        code: 409,
        reason: 'gravatar_stale',
      });
    }

    log.info('Gravatar imported', { userId, contentType: fetched.contentType, bytes: fetched.bytes });
    const updated = db.get().prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`).get(userId);
    res.json({ data: publicUser(updated) });
  });
}
buildGravatarRoute(router);

/**
 * PATCH /api/v1/auth/me/password
 * Ändert das eigene Passwort.
 * Body: { current_password: string, new_password: string }
 * Response: { ok: true }
 */
router.patch('/me/password', requireAuth, csrfMiddleware, validateRequest(), async (req, res) => {
  const { current_password, new_password } = req.body;

  if (!current_password || !new_password) {
    return res.status(400).json({ error: 'Current and new password are required.', code: 400 });
  }
  if (normalizePassword(new_password).length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters long.', code: 400 });
  }

  const user = db.get().prepare('SELECT password_hash FROM users WHERE id = ?').get(req.authUserId);
  if (!user) return res.status(404).json({ error: 'User not found.', code: 404 });

  const { valid } = await verifyPassword(current_password, user.password_hash);
  // 400 mit Grund, nicht 401 (Re-Critique 2026-10-17): ein 401 heisst in
  // dieser App "Sitzung weg" - api.js loeste darauf auth:expired aus, und wer
  // sich beim alten Passwort vertippte, landete ohne Meldung auf der
  // Anmeldung, die Eingaben verloren, obwohl die Sitzung gueltig war.
  // Dieselbe Form wie ein falscher Code beim zweiten Faktor (invalid_code).
  const wrongPassword = () => res.status(400).json({ error: 'Current password is incorrect.', code: 400, reason: 'wrong_password' });
  if (!valid) return wrongPassword();

  const hash = await hashPassword(new_password);
  // Der Hash, gegen den eben geprueft wurde, steht in der Bedingung (#2939):
  // aenderte sich das Passwort waehrend der awaits (zweite Aenderung, Reset,
  // Admin), ist das bewiesene "aktuelle" Passwort keins mehr - nichts wird
  // geschrieben, keine Sitzung endet, die Antwort ist die eines falschen.
  const database = db.get();
  const written = withTx(database, () => {
    const { changes } = database
      .prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?')
      .run(hash, req.authUserId, user.password_hash);
    if (changes === 0) return false;
    invalidateUserSessions(req.authUserId, req.sessionID, database, true);
    return true;
  });
  if (!written) return wrongPassword();

  res.json({ ok: true });
});

/**
 * DELETE /api/v1/auth/users/:id
 * Admin only. Entfernt ein Konto - und was das heisst, haengt davon ab, was es
 * hinterlaesst (#1381, server/services/user-removal.js):
 *
 *   - Hat es Spuren in geteilten Daten, wird es DEAKTIVIERT: die Zeile bleibt,
 *     damit Urheberschaft und Salden bleiben, jeder Zugang endet sofort.
 *   - Sonst wird es geloescht wie bisher.
 *
 * Die Antwort bleibt 200 `{ ok: true }` und sagt zusaetzlich, was geschah.
 * Response: { ok: true, outcome: 'deactivated'|'deleted', traces: [{ table, column, rows }] }
 */
router.delete('/users/:id', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req, res) => {
  try {
    const userId = Number(req.params.id);

    if (userId === req.authUserId) {
      return res.status(400).json({ error: 'You cannot delete your own account.', code: 400, reason: 'own_account' });
    }
    // Wie beim Aendern: ein Display wird unter /displays verwaltet, nicht hier.
    // Zwei Tueren zu demselben Konto waeren zwei Stellen, an denen die Regeln
    // dieses Kontotyps gelten muessten.
    if (isDisplayAccount(userId, { db: db.get() })) {
      return res.status(404).json({ error: 'User not found.', code: 404 });
    }

    // Synchron bis zum Ende: Entscheidung, die beiden Administrator-Riegel und
    // jedes Schreiben laufen in EINER Transaktion, ohne `await` dazwischen.
    const result = removeUser(db.get(), userId, {
      // Beide Riegel gelten fuer beide Ausgaenge: auch ein deaktiviertes Konto
      // ist kein Administrator mehr (`member` bzw. `null` = keine Rolle uebrig).
      // Der zweite ist der dritte Weg, auf dem der letzte SSO-Administrator
      // verschwinden kann (#847).
      refuse: () => {
        const adminError = assertAdminWouldRemain(userId, 'member');
        if (adminError) return new RemovalRefused(adminError, 'last_admin');
        const ssoAdminError = assertSsoAdminWouldRemain(userId, null);
        if (ssoAdminError) return new RemovalRefused(ssoAdminError, 'last_sso_admin');
        return null;
      },
    });

    if (result.outcome === 'not_found') {
      return res.status(404).json({ error: 'User not found.', code: 404 });
    }
    if (result.outcome === 'deactivated') {
      log.info('User deactivated instead of deleted', {
        userId, traces: result.traces.map((trace) => `${trace.table}.${trace.column}:${trace.rows}`),
      });
    }

    res.json({ ok: true, outcome: result.outcome, traces: result.traces });
  } catch (err) {
    if (err instanceof RemovalRefused) {
      // Die beiden Gruende als Literale: `test:api` fuehrt jede Stelle, an der
      // ein `reason` durch eine Variable gereicht wird.
      return err.reason === 'last_sso_admin'
        ? res.status(400).json({ error: err.message, code: 400, reason: 'last_sso_admin' })
        : res.status(400).json({ error: err.message, code: 400, reason: 'last_admin' });
    }
    throw err;
  }
});

setInterval(() => {
  try { defaultResetService.cleanupExpired(); } catch { /* best effort */ }
  // Abgelaufene, nie eingelöste Einladungen gehören in denselben Lauf.
  // Eingelöste bleiben liegen, sie sind die Spur "wer hat wen eingeladen".
  try { defaultInviteService.cleanupExpired(); } catch { /* best effort */ }
}, 60 * 60_000).unref();

export { router, sessionMiddleware, requireAuth, requireAdmin, syncFamilyMemberArtifacts, normalizeAvatarData };
// Die Kopplungsroute raeumt beide beim Uebergang zum Display (routes/displays.js).
export { SESSION_COOKIE, LEGACY_SESSION_COOKIE };
// Seit Abschnitt G in server/auth/ zu Hause; die Fassade behaelt die Namen.
export {
  CURRENT_ONBOARDING_VERSION, findOrCreateOidcUser, linkOidcAccount, unlinkOidcAccount, isPasswordLoginEnabled,
  hasSplitExpenseGuests, assertSsoOnlyAllowed, buildResetRoutes, buildInviteRoutes,
};
