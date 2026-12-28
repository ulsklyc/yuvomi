/**
 * Modul: Auth - Routen Anmelden, Abmelden, Ersteinrichtung
 * Zweck: `POST /login`, `POST /logout`, `POST /logout-others` und
 *        `POST /setup` des Auth-Routers. Drei Builder statt einem, weil die
 *        Routen im Router an drei Stellen stehen (zwischen ihnen liegen
 *        Reset, Einladungen und OIDC) und die Fassade jeden an seiner
 *        bisherigen Stelle ruft: die Reihenfolge der Routen bleibt dieselbe.
 *        Ohne Zustand; Limiter und `requireAuth` kommen aus der Fassade.
 * Abhängigkeiten: server/db.js, server/auth/session.ts, server/auth/limits.ts,
 *        server/auth/users-shared.ts, server/auth/require-auth.ts
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { csrfMiddleware } from '../../middleware/csrf.js';
import { createLogger } from '../../logger.js';
import { endDevicePairingCodes } from '../../services/device-pairing.js';
import * as twoFactor from '../../services/two-factor.js';
import { validateRequest } from '../../api/validate-request.ts';
import { DISPLAY_NAME_MAX } from '../../services/auth-fields.js';
import { hashPassword, normalizePassword, verifyPassword } from '../../utils/password.js';
import { getSupportedLocales, isSupportedLocale, resolveHouseholdLocale } from '../../utils/i18n.js';
import { isValidTimeZone } from '../../utils/timezone.js';
import { LEGACY_SESSION_COOKIE, SESSION_COOKIE } from '../session.ts';
import type { AccountLimits } from '../limits.ts';
import {
  avatarColors, canSignIn, invalidateUserSessions, isPasswordLoginEnabled, isSplitExpenseGuest, publicUser,
  syncFamilyMemberArtifacts, USER_PUBLIC_COLUMNS,
} from '../users-shared.ts';
import {
  beginPendingTwoFactor, loginPayload, refuseFormFromPage, requireBrowserSession, requireSetupOpen, setupAuthSession,
} from '../require-auth.ts';

const log = createLogger('Auth');

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;
type TargetRouter = any;

/** Registriert `POST /login` (hinter den Passkey-Routen, vor dem Reset). */
export function buildLoginRoute(targetRouter: TargetRouter, { loginLimiter, accountLimits }: { loginLimiter: Middleware, accountLimits: AccountLimits }) {
  /**
   * POST /api/v1/auth/login
   * Body: { username: string, password: string }
   * Response: { user: { id, username, display_name, avatar_color, role, family_role } }
   */
  targetRouter.post('/login', loginLimiter, refuseFormFromPage, validateRequest(), accountLimits.signInPassword, async (req: any, res: any) => {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.', code: 400 });
    }

    const user = db.get().prepare('SELECT * FROM users WHERE username = ?').get(username);

    if (!user) {
      // Timing-Attack-Schutz: trotzdem pruefen. verifyPassword ohne Hash kostet
      // genau so viel wie ein Fehlversuch an einem bestehenden Konto, egal mit
      // welcher Hash-Art (der Ausgleich lebt in server/utils/password.js).
      await verifyPassword(password, null);
      log.warn('Login failed', { ip: req.ip, username, reason: 'user_not_found' });
      return res.status(401).json({ error: 'Invalid credentials.', code: 401 });
    }

    const { valid, needsRehash } = await verifyPassword(password, user.password_hash);
    if (!valid) {
      log.warn('Login failed', { ip: req.ip, username, reason: 'invalid_password' });
      return res.status(401).json({ error: 'Invalid credentials.', code: 401 });
    }

    // Der Hash ist ein Legacy-bcrypt-Hash (auch aus einer nicht-normalisierten
    // Eingabe, #608) oder ein Argon2id-Hash mit schwaecheren Parametern: still
    // auf Argon2id in den aktuellen Parametern ueber NFC umstellen.
    //
    // Das UPDATE schreibt nur, wenn die Zeile noch den eben geprueften Hash
    // traegt: zwischen Lesen und Schreiben liegt die Hash-Berechnung (ein
    // await), und ein in diesem Fenster gesetztes neues Passwort darf das alte
    // nicht ueberschreiben.
    let provenHash = user.password_hash;
    if (needsRehash) {
      try {
        const migrated = await hashPassword(password);
        const info = db.get()
          .prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?')
          .run(migrated, user.id, user.password_hash);
        if (info.changes === 1) {
          provenHash = migrated;
          log.info('Password hash migrated to Argon2id', { userId: user.id });
        }
      } catch (rehashErr: any) {
        log.error('Password hash migration failed:', rehashErr.message);
      }
    }

    // Das Passwort gilt am Schreiben der Sitzung, nicht beim Lesen der Zeile
    // (#2626): Pruefen und Umschreiben sind awaits. Wurde das Passwort dazwischen
    // geaendert (Reset, Admin, eigene Aenderung - jede beendet die Sitzungen des
    // Kontos), ist das eben bewiesene keins mehr, und eine jetzt entstehende
    // Sitzung ueberlebte das Abmelden. Ab hier bis zur Sitzung kein await mehr.
    const hashNow = db.get().prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id)?.password_hash;
    if (hashNow !== provenHash) {
      log.warn('Login failed', { ip: req.ip, username, reason: 'password_changed_during_sign_in' });
      return res.status(401).json({ error: 'Invalid credentials.', code: 401 });
    }
    // Only the counter of passwords: with a second factor, the codes go on counting.
    accountLimits.clearSignInPassword(username);

    if (!canSignIn(db.get(), user.id)) {
      log.warn('Login blocked: this account cannot sign in', { ip: req.ip, username });
      return res.status(403).json({ error: 'This account cannot sign in.', code: 403, reason: 'account_cannot_sign_in' });
    }

    // Wer die eingebaute Anmeldung abgeschaltet hat, hat sie auch fuer alles
    // abgeschaltet, was das Formular umgeht (#847) - eine Regel, die nur die
    // Anmeldeseite kennt, ist keine Regel, sondern eine Bitte.
    //
    // Der Schalter gilt aber dem HAUSHALT, und ein Gast aus den geteilten
    // Ausgaben ist keiner: er ist eine externe Person, die der Admin mit einem
    // vergebenen Passwort anlegt und die im Identitaetsanbieter des Haushalts
    // nichts zu suchen hat. Ein globaler Riegel haette diese Konten stumm
    // unbrauchbar gemacht, samt der bereits bestehenden.
    //
    // Steht hier und nicht am Anfang der Route, weil die Entscheidung das Konto
    // kennen muss - und weil eine Ablehnung VOR der Passwortpruefung verraten
    // haette, welche Benutzernamen es gibt. Dieselbe Reihenfolge wie beim
    // Ausschluss darueber: erst die Zugangsdaten, dann die Berechtigung.
    if (!isPasswordLoginEnabled() && !isSplitExpenseGuest(user.id)) {
      log.warn('Login rejected: password login is disabled', { ip: req.ip, username });
      return res.status(403).json({ error: 'Password login is disabled.', code: 403, reason: 'password_login_disabled' });
    }

    // Zweiter Faktor (#672): das Passwort stimmt, die Sitzung entsteht aber
    // noch nicht. Der Wartezustand traegt bewusst einen ANDEREN Schluessel als
    // `userId` - `requireAuth` prueft genau den und ist damit blind fuer einen
    // halb angemeldeten Zustand. Ein neuer Schluessel kann hier nichts
    // aufschliessen, was der alte nicht schon aufgeschlossen haette.
    if (twoFactor.isEnabled(db.get(), user.id)) {
      await beginPendingTwoFactor(req, { id: user.id, password_hash: provenHash });
      return res.json({
        twoFactorRequired: true,
        recoveryAvailable: twoFactor.getStatus(db.get(), user.id).recovery_remaining > 0,
      });
    }

    await setupAuthSession(req, res, user);
    res.json(loginPayload(req, user));
  });
}

/** Registriert `POST /logout` und `POST /logout-others` (hinter den Einladungen, vor OIDC). */
export function buildLogoutRoutes(targetRouter: TargetRouter, {
  requireAuth, sessionRevokeLimiter,
}: { requireAuth: Middleware, sessionRevokeLimiter: Middleware }) {
  /**
   * POST /api/v1/auth/logout
   * Response: { ok: true }
   */
  targetRouter.post('/logout', requireAuth, csrfMiddleware, validateRequest(), (req: any, res: any, next: (err?: unknown) => void) => {
    if (req.authMethod === 'api_token') {
      return res.json({ ok: true });
    }
    // Am gemeinsamen Rechner bliebe der offene Kopplungscode sonst nach dem
    // Abmelden noch bis zu fuenf Minuten ein Weg in dieses Konto.
    endDevicePairingCodes(db.get(), req.authUserId);
    req.session.destroy((err: unknown) => {
      // Ein Fehler aus dem Callback erreicht den zentralen Fehlerhandler nur ueber
      // next(): Express 5 reicht abgelehnte Promises und synchrone Wuerfe weiter,
      // einen Wurf hier im Callback aber nicht - die Anfrage bliebe haengen.
      if (err) return next(err);
      res.clearCookie(SESSION_COOKIE);
      res.clearCookie(LEGACY_SESSION_COOKIE); // best effort: verwaistes Legacy-Cookie räumen
      res.json({ ok: true });
    });
  });

  /**
   * POST /api/v1/auth/logout-others
   * Beendet jede andere Sitzung des angemeldeten Mitglieds, die aufrufende bleibt
   * (#1354). Seit D#1242 lebt eine unbenutzte Sitzung 90 Tage - das hier ist der
   * Widerruf dazu. Nur fuer eine Browser-Sitzung: ein API-Token oder ein
   * Wandtablett hat keine "aktuelle" Sitzung, die es ausnehmen koennte, und wuerde
   * sonst auch die des Mitglieds selbst beenden. Tokens und Tabletts selbst
   * bleiben gueltig; sie werden unter API-Tokens bzw. Displays widerrufen.
   * Response: { ok: true, ended: number }
   */
  targetRouter.post('/logout-others', requireAuth, csrfMiddleware, sessionRevokeLimiter, requireBrowserSession('logoutOthers'), validateRequest(), (req: any, res: any) => {
    const ended = invalidateUserSessions(req.authUserId, req.sessionID);
    res.json({ ok: true, ended });
  });
}

/** Registriert `POST /setup` (hinter OIDC, vor `GET /me`). */
export function buildSetupRoute(targetRouter: TargetRouter, { loginLimiter }: { loginLimiter: Middleware }) {
  /**
   * POST /api/v1/auth/setup
   * First-run bootstrap: creates the first admin when no users exist.
   * Returns 403 if any user already exists.
   * Body: { username: string, display_name: string, password: string,
   *         language?: string, timezone?: string }
   * Response: { user: { id, username, display_name, avatar_color, role } }
   *
   * `language` und `timezone` sind optional und additiv (die Route ist Teil der
   * zugesagten `/api/v1`-Oberflaeche): fehlen sie, oder sind sie `null`/leer,
   * verhaelt sich das Setup exakt wie vorher. Unbekannte Felder im Body werden
   * weiterhin still ignoriert - darauf verlaesst sich der Web-Installer, der die
   * Felder auch an aeltere Images schicken darf.
   *
   * Die Anzeigesprache eines Nutzers kennt der Server nicht (sie lebt im
   * localStorage des Geraets, siehe public/i18n.js). Was er kennt, ist die
   * Datensprache des Haushalts (`sync_config.language`), und genau die fiel beim
   * Setup bisher still auf Englisch. `language` setzt deshalb sie - aber nur,
   * wenn die Automatik (Region → Englisch) nicht ohnehin dasselbe ergaebe. Ein
   * explizites `en` wuerde sonst eine spaetere Regionswahl ueberstimmen, die die
   * Datensprache heute noch mitzieht.
   *
   * Region, Waehrung und Datumsformat bleiben unberuehrt: aus einer Sprache folgt
   * keine Region (`de` kann DE, AT oder CH sein), und es gibt keine Ableitung,
   * die das entscheiden koennte. `timezone` schreibt `household_timezone`, mit
   * derselben Pruefung wie PUT /preferences.
   */
  targetRouter.post('/setup', loginLimiter, requireSetupOpen, validateRequest(), async (req: any, res: any) => {
    try {
      const username = (req.body.username || '').trim();
      const display_name = (req.body.display_name || '').trim();
      const { password } = req.body;

      if (!username || !display_name || !password) {
        return res.status(400).json({ error: 'Username, display name, and password are required.', code: 400 });
      }
      if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) {
        return res.status(400).json({ error: 'Username must be 3-64 characters long and may only contain letters, numbers, dots, hyphens, and underscores.', code: 400 });
      }
      if (display_name.length > DISPLAY_NAME_MAX) {
        return res.status(400).json({ error: 'Display name may be at most 128 characters long.', code: 400 });
      }
      if (normalizePassword(password).length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 400 });
      }
      // `null` und '' zaehlen als "nicht gesendet", wie bei PUT /preferences.
      const { language = null, timezone = null } = req.body;
      if (language !== null && language !== '' && !isSupportedLocale(language)) {
        return res.status(400).json({ error: `Unsupported language. Allowed: ${getSupportedLocales().join(', ')}`, code: 400 });
      }
      if (timezone !== null && timezone !== '' && !isValidTimeZone(timezone)) {
        // `reason` ist der Anker fuer Clients: die Setup-Seite wiederholt genau
        // diese Ablehnung einmal ohne Zone. Am Status allein darf sie das nicht
        // festmachen - jedes 400 zaehlt gegen den loginLimiter.
        return res.status(400).json({ error: 'Invalid time zone. Expected an IANA zone such as "Europe/Berlin".', code: 400, reason: 'invalid_timezone' });
      }

      const avatarColor = avatarColors[Math.floor(Math.random() * avatarColors.length)];
      const hash = await hashPassword(password);

      const SETUP_DONE = Symbol('setup_done');
      let result;
      try {
        result = withTx(db.get(), () => {
          const { count: liveCount } = db.get().prepare('SELECT COUNT(*) as count FROM users').get();
          if (liveCount > 0) throw SETUP_DONE;
          const created = db.get()
            .prepare('INSERT INTO users (username, display_name, password_hash, avatar_color, role) VALUES (?, ?, ?, ?, ?)')
            .run(username, display_name, hash, avatarColor, 'admin');
          syncFamilyMemberArtifacts(db.get(), created.lastInsertRowid, {
            displayName: display_name,
            actorUserId: created.lastInsertRowid,
          });
          // In derselben Transaktion: scheitert das Anlegen, bleibt auch keine
          // halbe Haushaltseinstellung zurueck.
          const setCfg = db.get().prepare(`
          INSERT INTO sync_config (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                         updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
        `);
          if (language && language !== resolveHouseholdLocale(db.get(), { ignoreExplicit: true })) {
            setCfg.run('language', language);
          }
          if (timezone) setCfg.run('household_timezone', timezone);
          return created;
        });
      } catch (txErr) {
        if (txErr === SETUP_DONE) {
          return res.status(403).json({ error: 'Setup has already been completed.', code: 403, reason: 'setup_completed' });
        }
        throw txErr;
      }
      const createdUser = db.get().prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`).get(result.lastInsertRowid);

      res.status(201).json({
        user: publicUser(createdUser),
      });
    } catch (err: any) {
      if (err.message?.includes('UNIQUE constraint')) {
        return res.status(409).json({ error: 'Username is already taken.', code: 409 });
      }
      throw err;
    }
  });
}
