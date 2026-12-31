/**
 * Modul: Auth - Routen Zwei-Faktor-Anmeldung
 * Zweck: `POST /2fa/verify` (zweiter Schritt der Anmeldung) und die
 *        Einstellungsrouten `/2fa*` des Auth-Routers. Ein Builder, an der
 *        bisherigen Stelle der Fassade aufgerufen. Ohne Zustand: der
 *        Zwei-Faktor-Limiter und `requireAuth` kommen aus der Fassade, der
 *        Wartezustand liegt in der Sitzung.
 * Abhängigkeiten: server/db.js, server/services/two-factor.js,
 *        server/auth/users-shared.ts, server/auth/require-auth.ts
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { csrfMiddleware } from '../../middleware/csrf.js';
import { createLogger } from '../../logger.js';
import { memberOrderSql } from '../../services/household-members.js';
import { requireAdmin } from '../../middleware/require-admin.js';
import * as twoFactor from '../../services/two-factor.js';
import { recordSignInChange, sendSignInChangePush } from '../../services/sign-in-changes.js';
import { validateRequest } from '../../api/validate-request.ts';
import { CODE_MAX } from '../../services/auth-fields.js';
import { canSignIn, invalidateUserSessions } from '../users-shared.ts';
import { loginPayload, passwordProof, requireBrowserSession, setupAuthSession } from '../require-auth.ts';
import type { AccountLimits } from '../limits.ts';

const log = createLogger('Auth');

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;
type TargetRouter = any;

// Die Absagen von `twoFactor.beginSetup`/`confirmSetup` antworten mit festen
// Saetzen je `err.code`, nie mit dem Text der Exception (Lint ERROR-TEXT).
const TWO_FACTOR_ALREADY_ENABLED = 'Two-factor authentication is already enabled.';

// --------------------------------------------------------
// Zwei-Faktor-Anmeldung (#672)
// --------------------------------------------------------

/**
 * Holt den Wartezustand aus der Session und prüft ihn auf Frist.
 */
function consumePendingTwoFactor(req: any): { userId: number } | null {
  const pending = req.session?.pendingTwoFactor;
  if (!pending) return null;
  if (!pending.expiresAt || pending.expiresAt < Date.now()) {
    delete req.session.pendingTwoFactor;
    return null;
  }
  // The sign-in was proven with a password that is no longer the one of this
  // account: it counts as little as an expired one.
  const passwordHash = db.get().prepare('SELECT password_hash FROM users WHERE id = ?').get(pending.userId)?.password_hash;
  if (pending.proof !== passwordProof(passwordHash)) {
    delete req.session.pendingTwoFactor;
    return null;
  }
  return pending;
}

/** Registriert die `/2fa*`-Routen (hinter `POST /changelog-seen`). */
export function buildTwoFactorRoutes(targetRouter: TargetRouter, { requireAuth, twoFactorLimiter, accountLimits }: {
  requireAuth: Middleware, twoFactorLimiter: Middleware, accountLimits: AccountLimits,
}) {
  /**
   * POST /api/v1/auth/2fa/verify
   * Zweiter Schritt der Anmeldung. Body: { code: string }
   *
   * Der Code darf ein TOTP-Code oder ein Wiederherstellungscode sein - welcher
   * es war, steht in der Antwort, damit die Oberfläche auf zur Neige gehende
   * Codes hinweisen kann.
   */
  targetRouter.post('/2fa/verify', twoFactorLimiter, validateRequest(), accountLimits.code, async (req: any, res: any) => {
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
    accountLimits.clearCode(pending.userId);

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
  targetRouter.get('/2fa', requireAuth, validateRequest(), (req: any, res: any) => {
    res.json({ data: twoFactor.getStatus(db.get(), req.authUserId) });
  });

  /**
   * POST /api/v1/auth/2fa/setup
   * Erzeugt ein Geheimnis und liefert QR-Bild plus Klartext. Noch nicht scharf -
   * das wird es erst mit /2fa/enable. Beide nur aus einer Browser-Sitzung: wer den
   * zweiten Faktor setzt, haelt den Zugang, und mit /2fa/enable enden die anderen
   * Sitzungen des Kontos.
   */
  targetRouter.post('/2fa/setup', requireAuth, csrfMiddleware, requireBrowserSession('twoFactorSetup'), validateRequest(), (req: any, res: any) => {
    try {
      const user = db.get().prepare('SELECT id, username FROM users WHERE id = ?').get(req.authUserId);
      if (!user) return res.status(401).json({ error: 'User not found.', code: 401 });

      const { secret, uri, qr } = twoFactor.beginSetup(db.get(), user);
      res.json({ data: { secret, uri, qr } });
    } catch (err: any) {
      if (err.code === 'already_enabled') {
        return res.status(409).json({ error: TWO_FACTOR_ALREADY_ENABLED, code: 409, reason: 'already_enabled' });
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
  targetRouter.post('/2fa/enable', requireAuth, csrfMiddleware, twoFactorLimiter, requireBrowserSession('twoFactorSetup'), validateRequest(), (req: any, res: any) => {
    try {
      const code = String(req.body?.code || '');
      if (code.length > CODE_MAX) return res.status(400).json({ error: 'Input is too long.', code: 400 });

      const database = db.get();
      const { recovery_codes: codes } = withTx(database, () => {
        const setup = twoFactor.confirmSetup(database, req.authUserId, code);
        // Starting two-factor authentication ends sessions on other devices.
        invalidateUserSessions(req.authUserId, req.sessionID, database);
        recordSignInChange(database, req.authUserId, 'two_factor_enabled', req.get('User-Agent'));
        return setup;
      });
      // Confirming the new TOTP code refreshes only the second-factor proof.
      req.session.mfaVerifiedAt = Date.now();

      res.json({ data: { recovery_codes: codes } });
      sendSignInChangePush(database, req.authUserId, 'two_factor_enabled', req.get('X-Push-Subscription-Fingerprint'));
    } catch (err: any) {
      if (err.code === 'invalid_code') {
        return res.status(400).json({ error: 'Invalid code.', code: 400, reason: 'invalid_code' });
      }
      // Jeder Grund als Literal: test:openapi-reasons liest die gesendeten
      // Gruende aus dem Quelltext und gleicht sie mit der Operation ab.
      if (err.code === 'no_pending_setup') {
        return res.status(409).json({ error: 'No pending setup.', code: 409, reason: 'no_pending_setup' });
      }
      if (err.code === 'already_enabled') {
        return res.status(409).json({ error: TWO_FACTOR_ALREADY_ENABLED, code: 409, reason: 'already_enabled' });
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
  targetRouter.post('/2fa/disable', requireAuth, csrfMiddleware, twoFactorLimiter, validateRequest(), accountLimits.code, (req: any, res: any) => {
    if (!twoFactor.isEnabled(db.get(), req.authUserId)) {
      return res.status(409).json({ error: 'Two-factor authentication is not enabled.', code: 409, reason: 'not_enabled' });
    }
    if (twoFactor.isRequiredForHousehold(db.get())) {
      return res.status(403).json({ error: 'Two-factor authentication is required for this household.', code: 403, reason: 'required' });
    }

    const code = String(req.body?.code || '');
    if (code.length > CODE_MAX) return res.status(400).json({ error: 'Input is too long.', code: 400 });

    const database = db.get();
    const disabled = withTx(database, () => {
      if (!twoFactor.verifySecondFactor(database, req.authUserId, code).valid) return false;
      twoFactor.disable(database, req.authUserId);
      recordSignInChange(database, req.authUserId, 'two_factor_disabled', req.get('User-Agent'));
      return true;
    });
    if (!disabled) {
      log.warn('2FA disable rejected', { ip: req.ip, userId: req.authUserId });
      return res.status(400).json({ error: 'Invalid code.', code: 400, reason: 'invalid_code' });
    }
    accountLimits.clearCode(req.authUserId);

    res.json({ data: twoFactor.getStatus(database, req.authUserId) });
    sendSignInChangePush(database, req.authUserId, 'two_factor_disabled', req.get('X-Push-Subscription-Fingerprint'));
  });

  /**
   * POST /api/v1/auth/2fa/recovery-codes
   * Body: { code: string }
   * Wirft alle bisherigen Wiederherstellungscodes weg und liefert einen neuen
   * Satz. Auch das verlangt den zweiten Faktor.
   */
  targetRouter.post('/2fa/recovery-codes', requireAuth, csrfMiddleware, twoFactorLimiter, validateRequest(), accountLimits.code, (req: any, res: any) => {
    if (!twoFactor.isEnabled(db.get(), req.authUserId)) {
      return res.status(409).json({ error: 'Two-factor authentication is not enabled.', code: 409, reason: 'not_enabled' });
    }
    const code = String(req.body?.code || '');
    if (code.length > CODE_MAX) return res.status(400).json({ error: 'Input is too long.', code: 400 });

    const result = twoFactor.verifySecondFactor(db.get(), req.authUserId, code);
    if (!result.valid) {
      return res.status(400).json({ error: 'Invalid code.', code: 400, reason: 'invalid_code' });
    }
    accountLimits.clearCode(req.authUserId);

    // Ein neuer Satz ist ein neuer Weg ins Konto: er steht im Verlauf und geht
    // an die anderen Geraete (#3002, Uebernahme).
    const database = db.get();
    const { recovery_codes: codes } = withTx(database, () => {
      const fresh = twoFactor.regenerateRecoveryCodes(database, req.authUserId);
      recordSignInChange(database, req.authUserId, 'recovery_codes_regenerated', req.get('User-Agent'));
      return fresh;
    });
    res.json({ data: { recovery_codes: codes } });
    sendSignInChangePush(database, req.authUserId, 'recovery_codes_regenerated', req.get('X-Push-Subscription-Fingerprint'));
  });

  /**
   * GET /api/v1/auth/2fa/overview
   * Wer im Haushalt hat den zweiten Faktor eingerichtet.
   *
   * Bewusst eine eigene Admin-Route und nicht ein Feld an /auth/users: das liest
   * jedes Mitglied, und wer welchen Schutz hat, ist keine Angabe fuer alle.
   */
  targetRouter.get('/2fa/overview', requireAuth, requireAdmin, validateRequest(), (_req: any, res: any) => {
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
  targetRouter.put('/2fa/require', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req: any, res: any) => {
    const required = req.body.required === true;
    twoFactor.setRequiredForHousehold(db.get(), required);
    log.info('Household two-factor requirement changed', { userId: req.authUserId, required });
    res.json({ data: { required: twoFactor.isRequiredForHousehold(db.get()) } });
  });
}
