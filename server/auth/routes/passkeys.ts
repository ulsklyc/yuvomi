/**
 * Modul: Auth - Routen Passkeys
 * Zweck: die neun `/passkeys*`-Routen des Auth-Routers und ihre Helfer
 *        (Herkunft, Browser-Sitzung, frische Bestaetigung, Fehlerantworten).
 *        Ein Builder, an der bisherigen Stelle der Fassade aufgerufen (vor
 *        `POST /login`). Ohne Zustand: Limiter und `requireAuth` kommen aus der
 *        Fassade, die Challenges liegen in der Sitzung und in der Datenbank.
 * Abhängigkeiten: server/db.js, server/services/passkeys.js,
 *        server/services/two-factor.js, server/auth/users-shared.ts,
 *        server/auth/require-auth.ts, server/auth/limits.ts
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { csrfMiddleware } from '../../middleware/csrf.js';
import { createLogger } from '../../logger.js';
import { isSsoOnlyAccount } from '../../services/oidc.js';
import { verifyPassword } from '../../utils/password.js';
import { assertGatesNow, RefusedNowError } from '../../middleware/gate-now.js';
import * as twoFactor from '../../services/two-factor.js';
import { validateRequest } from '../../api/validate-request.ts';
import * as passkeys from '../../services/passkeys.js';
import { recordSignInChange, sendSignInChangePush } from '../../services/sign-in-changes.js';
import type { AccountLimits } from '../limits.ts';
import {
  canSignIn, hasSplitExpenseGuests, invalidateUserSessions, isPasswordLoginEnabled, isSplitExpenseGuest,
} from '../users-shared.ts';
import { beginPendingTwoFactor, loginPayload, setupAuthSession } from '../require-auth.ts';

const log = createLogger('Auth');

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;
type TargetRouter = any;

type PasskeyRequest = Parameters<typeof setupAuthSession>[0];
type PasskeyResponse = Parameters<typeof setupAuthSession>[1];

// Native passkeys share the existing session, account and second-factor gates.
function passkeyOrigin(req: PasskeyRequest, res: PasskeyResponse, next: () => void) {
  const cfg = passkeys.configuration();
  if (!cfg) return res.status(409).json({ error: 'Passkeys need a configured HTTPS BASE_URL.', code: 409, reason: 'passkey_unavailable' });
  if (req.get('origin') !== cfg.origin) {
    log.warn('Passkey sign-in failed', { ip: req.ip, reason: 'origin_mismatch', operation: req.path });
    return res.status(403).json({ error: 'Invalid passkey origin.', code: 403, reason: 'passkey_failed' });
  }
  next();
}

function passkeyBrowserSession(req: PasskeyRequest, res: PasskeyResponse, next: () => void) {
  if (req.authMethod !== 'session') return res.status(403).json({ error: 'Use a signed-in browser session.', code: 403, reason: 'browser_session_required' });
  next();
}

function recentPasskeyProof(req: PasskeyRequest) {
  const now = Date.now();
  const fresh = (timestamp: number) => Number.isFinite(timestamp) && now - timestamp >= 0 && now - timestamp <= 5 * 60_000;
  return fresh(req.session.authenticatedAt)
    && (!twoFactor.isEnabled(db.get(), req.authUserId) || fresh(req.session.mfaVerifiedAt));
}

function recentPasskeySession(req: PasskeyRequest, res: PasskeyResponse, next: () => void) {
  if (req.authMethod !== 'session') return res.status(403).json({ error: 'Use a signed-in browser session.', code: 403, reason: 'browser_session_required' });
  if (!recentPasskeyProof(req)) return res.status(403).json({ error: 'Confirm your identity before changing passkeys.', code: 403, reason: 'passkey_reauth_required' });
  next();
}

// Enrollment must not finish from a session revoked while verification yielded.
function currentPasskeySession(req: PasskeyRequest, userId: number) {
  const row = db.get().prepare('SELECT sess FROM sessions WHERE sid = ? AND expired_at > ?').get(req.sessionID, Date.now());
  if (!row) return false;
  const saved = JSON.parse(row.sess);
  return saved.userId === userId && saved.authenticatedAt === req.session.authenticatedAt
    && saved.mfaVerifiedAt === req.session.mfaVerifiedAt;
}

function nativePasskeysAllowed(user: { id: number, password_hash: string }) {
  return !isSsoOnlyAccount(user.password_hash) && (isPasswordLoginEnabled() || isSplitExpenseGuest(user.id));
}

function passkeyError(res: PasskeyResponse) {
  return res.status(400).json({ error: 'Passkey verification failed. Try again.', code: 400, reason: 'passkey_failed' });
}

function passkeyAuthFailure(req: PasskeyRequest, res: PasskeyResponse, error: unknown, operation: string) {
  if (error instanceof RefusedNowError) return error.respond(res);
  if (error instanceof passkeys.PasskeyVerificationError) {
    log.warn('Passkey sign-in failed', { ip: req.ip, reason: error.reason, operation });
    return passkeyError(res);
  }
  log.error('Passkey sign-in error', { ip: req.ip, reason: 'internal_error', operation, error: error instanceof Error ? error.message : undefined });
  return res.status(500).json({ error: 'Could not complete passkey authentication.', code: 500 });
}

// Reauthentication refreshes only the proof timestamp of this browser identity.
// It never signs in another user or completes a pending anonymous sign-in.
function passkeyReauthUser(req: PasskeyRequest, res: PasskeyResponse) {
  const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.authUserId);
  if (!user || !canSignIn(db.get(), user.id) || !nativePasskeysAllowed(user)) {
    log.warn('Passkey sign-in failed', { ip: req.ip, reason: 'passkey_policy', operation: 'reauth' });
    res.status(403).json({ error: 'Native sign-in is not allowed for this account.', code: 403, reason: 'passkey_policy' });
    return null;
  }
  return user;
}

/** Registriert die neun `/passkeys*`-Routen (vor `POST /login`). */
export function buildPasskeyRoutes(targetRouter: TargetRouter, { requireAuth, loginLimiter, passkeyOptionsLimiter, accountLimits }: {
  requireAuth: Middleware, loginLimiter: Middleware, passkeyOptionsLimiter: Middleware, accountLimits: AccountLimits,
}) {
  targetRouter.get('/passkeys/config', validateRequest(), (_req: PasskeyRequest, res: PasskeyResponse, next: (error: unknown) => void) => {
    try {
      res.json({ data: { enabled: !!passkeys.configuration(), login_enabled: isPasswordLoginEnabled() || hasSplitExpenseGuests(db.get()) } });
    } catch (error) { next(error); }
  });

  targetRouter.get('/passkeys', requireAuth, validateRequest(), (req: PasskeyRequest, res: PasskeyResponse, next: (error: unknown) => void) => {
    try {
      if (req.authMethod !== 'session') return res.status(403).json({ error: 'Use a browser session.', code: 403, reason: 'browser_session_required' });
      const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.authUserId);
      res.json({ data: { enabled: !!passkeys.configuration(), enrollment_allowed: !!user && nativePasskeysAllowed(user), second_factor_required: twoFactor.isEnabled(db.get(), req.authUserId), passkeys: passkeys.list(db.get(), req.authUserId) } });
    } catch (error) { next(error); }
  });

  targetRouter.post('/passkeys/reauth/options', requireAuth, csrfMiddleware, passkeyBrowserSession, loginLimiter, passkeyOrigin, validateRequest(), async (req: PasskeyRequest, res: PasskeyResponse) => {
    try {
      const user = passkeyReauthUser(req, res);
      if (!user) return;
      res.json({ data: await passkeys.beginAuthentication(db.get(), req.sessionID, user.id) });
    } catch (error) { passkeyAuthFailure(req, res, error, 'reauth'); }
  });

  targetRouter.post('/passkeys/reauth/verify', requireAuth, csrfMiddleware, passkeyBrowserSession, loginLimiter, passkeyOrigin, validateRequest(), accountLimits.ownPassword, accountLimits.code, async (req: PasskeyRequest, res: PasskeyResponse) => {
    try {
      const user = passkeyReauthUser(req, res);
      if (!user) return;
      if (req.body.method === 'passkey') {
        await passkeys.finishAuthentication(db.get(), req.sessionID, req.body.credential, user.id);
      } else {
        const { valid } = await verifyPassword(req.body.password, user.password_hash);
        if (!valid) throw new passkeys.PasskeyVerificationError('proof_invalid');
        accountLimits.clearOwnPassword(user.id);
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
      if (needsCode) accountLimits.clearCode(user.id);
      req.session.authenticatedAt = Date.now();
      if (needsCode) req.session.mfaVerifiedAt = req.session.authenticatedAt;
      else delete req.session.mfaVerifiedAt;
      res.json({ data: { ok: true } });
    } catch (error) { passkeyAuthFailure(req, res, error, 'reauth'); }
  });

  targetRouter.post('/passkeys/register/options', requireAuth, csrfMiddleware, recentPasskeySession, passkeyOrigin, validateRequest(), async (req: PasskeyRequest, res: PasskeyResponse) => {
    try {
      const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.authUserId);
      if (!user || !canSignIn(db.get(), user.id) || !nativePasskeysAllowed(user)) return res.status(403).json({ error: 'Native sign-in is not allowed for this account.', code: 403, reason: 'passkey_policy' });
      res.json({ data: await passkeys.beginRegistration(db.get(), user, req.sessionID) });
    } catch (error) { passkeyAuthFailure(req, res, error, 'registration'); }
  });

  targetRouter.post('/passkeys/register/verify', requireAuth, csrfMiddleware, recentPasskeySession, passkeyOrigin, validateRequest(), async (req: PasskeyRequest, res: PasskeyResponse) => {
    try {
      const database = db.get();
      const user = database.prepare('SELECT * FROM users WHERE id = ?').get(req.authUserId);
      if (!user || !canSignIn(database, user.id) || !nativePasskeysAllowed(user)) return res.status(403).json({ error: 'Native sign-in is not allowed for this account.', code: 403, reason: 'passkey_policy' });
      await passkeys.finishRegistration(database, user.id, req.sessionID, req.body.credential, req.body.name,
        () => {
          assertGatesNow(database, req);
          const current = database.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
          return !!current && canSignIn(database, current.id) && nativePasskeysAllowed(current)
            && currentPasskeySession(req, current.id) && !!recentPasskeyProof(req);
        },
        () => recordSignInChange(database, user.id, 'passkey_added', req.get('User-Agent')));
      res.json({ data: { ok: true } });
      sendSignInChangePush(database, user.id, 'passkey_added', req.get('X-Push-Subscription-Fingerprint'));
    } catch (error) { passkeyAuthFailure(req, res, error, 'registration'); }
  });

  targetRouter.delete('/passkeys/:id', requireAuth, csrfMiddleware, recentPasskeySession, passkeyOrigin, validateRequest(), (req: PasskeyRequest, res: PasskeyResponse, next: (error: unknown) => void) => {
    try {
      const database = db.get();
      const id = Number(req.params.id);
      const ended = withTx(database, () => {
        if (!Number.isSafeInteger(id) || id <= 0 || !passkeys.remove(database, req.authUserId, id)) return null;
        recordSignInChange(database, req.authUserId, 'passkey_removed', req.get('User-Agent'));
        return invalidateUserSessions(req.authUserId, req.sessionID, database);
      });
      if (ended === null) return res.status(404).json({ error: 'Passkey not found.', code: 404 });
      res.json({ data: { ok: true, ended } });
      sendSignInChangePush(database, req.authUserId, 'passkey_removed', req.get('X-Push-Subscription-Fingerprint'));
    } catch (error) { next(error); }
  });

  targetRouter.post('/passkeys/login/options', passkeyOptionsLimiter, passkeyOrigin, validateRequest(), async (req: PasskeyRequest, res: PasskeyResponse) => {
    try {
      if (!isPasswordLoginEnabled() && !hasSplitExpenseGuests(db.get())) return res.status(403).json({ error: 'Native sign-in is disabled.', code: 403, reason: 'passkey_policy' });
      const options = await passkeys.beginAuthentication(db.get(), req.sessionID, null, req.ip);
      if (!req.session.userId && !req.session.pendingTwoFactor) req.session.cookie.maxAge = passkeys.CHALLENGE_TTL_MS;
      req.session.passkeyFlow = true;
      res.json({ data: options });
    } catch (error) { passkeyAuthFailure(req, res, error, 'login'); }
  });

  targetRouter.post('/passkeys/login/verify', loginLimiter, passkeyOrigin, validateRequest(), async (req: PasskeyRequest, res: PasskeyResponse) => {
    try {
      if (req.session.passkeyFlow !== true) throw new passkeys.PasskeyVerificationError('challenge_invalid');
      const { userId, userVerified, createdAt } = await passkeys.finishAuthentication(db.get(), req.sessionID, req.body?.credential);
      const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(userId);
      if (!user || !canSignIn(db.get(), userId)) {
        log.warn('Passkey sign-in failed', { ip: req.ip, reason: 'account_cannot_sign_in', operation: 'login' });
        return res.status(403).json({ error: 'This account cannot sign in.', code: 403, reason: 'account_cannot_sign_in' });
      }
      if (!nativePasskeysAllowed(user)) {
        log.warn('Passkey sign-in failed', { ip: req.ip, reason: 'passkey_policy', operation: 'login' });
        return res.status(403).json({ error: 'Native sign-in is disabled.', code: 403, reason: 'passkey_policy' });
      }
      // A passkey whose user verification the server confirmed is possession plus
      // PIN or biometrics, so it replaces the code at sign-in (#3568), if it was added
      // while two-factor was on: adding it took a code then. Otherwise the code stays
      // due. The session does not record a second-factor proof: changing passkeys
      // still asks for the code (`recentPasskeyProof`).
      if (twoFactor.isEnabled(db.get(), user.id)
        && !(userVerified && twoFactor.wasEnabledBefore(db.get(), user.id, createdAt))) {
        await beginPendingTwoFactor(req, user);
        return res.json({
          twoFactorRequired: true,
          recoveryAvailable: twoFactor.getStatus(db.get(), user.id).recovery_remaining > 0,
        });
      }
      await setupAuthSession(req, res, user);
      res.json(loginPayload(req, user));
    } catch (error) { passkeyAuthFailure(req, res, error, 'login'); }
  });
}
