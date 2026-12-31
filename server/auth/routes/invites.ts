/**
 * Modul: Auth - Routen Einladungen
 * Zweck: Einladungen erzeugen, auflisten, widerrufen, ansehen und einloesen
 *        ueber `buildInviteRoutes` (Name und Optionen wie bisher; Tests
 *        injizieren Datenbank, Dienste und Limiter). Ohne Modulzustand:
 *        `requireAuth` und der voreingestellte Limiter gehoeren der Fassade,
 *        deshalb entsteht `buildInviteRoutes` ueber `createInviteRoutes` je
 *        Laden von server/auth.js.
 * Abhängigkeiten: server/db.js, server/services/invites.js,
 *        server/services/email.js, server/authorize/index.ts,
 *        server/auth/users-shared.ts
 */

import crypto from 'node:crypto';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { csrfMiddleware } from '../../middleware/csrf.js';
import { createLogger } from '../../logger.js';
import { OIDC_PASSWORD_SENTINEL } from '../../services/oidc.js';
import { emailService as defaultEmailService } from '../../services/email.js';
import { inviteService as defaultInviteService } from '../../services/invites.js';
import { hashPassword, normalizePassword } from '../../utils/password.js';
import {
  applyChildStartPermissions, INVITE_PRESET_DEFAULT, invitePresetPermissions, writeSubjectPermissions,
} from '../../authorize/index.ts';
import { requireAdmin } from '../../middleware/require-admin.js';
import { appointRefusalNow } from '../../middleware/gate-now.js';
import { validateRequest } from '../../api/validate-request.ts';
import { DISPLAY_NAME_MAX } from '../../services/auth-fields.js';
import {
  assertSsoOnlyAllowed, avatarColors, isPasswordLoginEnabled, SSO_ONLY_EMAIL_AMBIGUOUS, SSO_ONLY_NEEDS_EMAIL,
  SSO_ONLY_NEEDS_OIDC, syncFamilyMemberArtifacts,
} from '../users-shared.ts';

const log = createLogger('Auth');

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;

/**
 * Die Absage der Einladungsannahme je Satz, den `assertSsoOnlyAllowed()` hier
 * zurueckgeben kann: fest, nie der zurueckgegebene Text selbst (ERROR-TEXT).
 * Der vierte Satz (Passwort und `sso_only` zugleich) faellt weg, die Route
 * reicht kein Passwort herein.
 */
const INVITE_SSO_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  [SSO_ONLY_NEEDS_OIDC]: `${SSO_ONLY_NEEDS_OIDC} Ask for a new invitation.`,
  [SSO_ONLY_NEEDS_EMAIL]: `${SSO_ONLY_NEEDS_EMAIL} Ask for a new invitation.`,
  [SSO_ONLY_EMAIL_AMBIGUOUS]: `${SSO_ONLY_EMAIL_AMBIGUOUS} Ask for a new invitation.`,
});

/**
 * Baut `buildInviteRoutes` mit `requireAuth` und dem Limiter dieser Ladung
 * der Fassade.
 */
export function createInviteRoutes({ requireAuth, passwordResetLimiter }: {
  requireAuth: Middleware, passwordResetLimiter: Middleware,
}) {
  /**
   * Registriert die Einladungs-Routen auf dem gegebenen Router: drei Admin-Routen
   * (erzeugen, auflisten, widerrufen) und zwei öffentliche (Vorschau, Einlösen).
   * Dependency-Injection für Tests wie bei buildResetRoutes.
   *
   * Die öffentlichen Routen tragen bewusst kein CSRF, genau wie /forgot-password
   * und /reset-password: der Einladungstoken ist das Geheimnis.
   *
   * Der Einladungs-Service schreibt in die Verbindung, die ihm die Route je
   * Aufruf übergibt - das Einlösen markiert die Einladung innerhalb der
   * User-Transaktion.
   */
  function buildInviteRoutes(targetRouter: any, {
    database = null,
    emailService = defaultEmailService,
    inviteService = defaultInviteService,
    baseUrl = process.env.BASE_URL || '',
    limiter = passwordResetLimiter,
  }: {
    database?: any,
    emailService?: any,
    inviteService?: any,
    baseUrl?: string,
    limiter?: Middleware,
  } = {}) {
    const getDb = () => (database || db.get());

    // The schema of the operation holds `family_role` to FAMILY_ROLES and
    // `permission_preset` to INVITE_PRESETS (`enum`, #2810 group 12b): neither
    // is checked here again. They are the only rule for both - `invites` has no
    // CHECK on `family_role`, and a preset this route did not know would invite
    // with the full rights of the role (`invitePresetPermissions()` answers
    // null). test:validate-auth-admin binds both lists at the built document.
    targetRouter.post('/invites', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), async (req: any, res: any) => {
      const conn = getDb();
      const body = req.body || {};
      const username = String(body.username || '').trim();
      const displayName = String(body.display_name || '').trim();
      const email = String(body.email || '').trim();
      const familyRole = String(body.family_role || 'other').trim();
      const sendEmail = body.send_email === true;
      const role = body.system_admin === true ? 'admin' : 'member';
      // Startrechte (#869). Fehlt das Feld, gilt die enge Vorlage - ein
      // Client, der sie nicht kennt, laedt damit nicht versehentlich mit
      // vollem Zugriff ein. Das ist die einzige Stelle, an der die Umkehr
      // wirkt: der gespeicherte Standard in `access_permissions` bleibt, was
      // er seit v74 ist.
      const preset = body.permission_preset === undefined
        ? INVITE_PRESET_DEFAULT
        : String(body.permission_preset || '').trim();

      if (username && !/^[a-zA-Z0-9._-]{3,64}$/.test(username)) {
        return res.status(400).json({ error: 'Username must be 3-64 characters long and may only contain letters, numbers, dots, hyphens, and underscores.', code: 400, reason: 'members_username_invalid' });
      }
      if (displayName.length > DISPLAY_NAME_MAX) {
        return res.status(400).json({ error: 'Display name may be at most 128 characters long.', code: 400 });
      }
      // Bewusst grob: eine selbstgehostete Instanz verschickt auch an Adressen
      // ohne Punkt in der Domain (user@nas). Der Versand meldet den Rest.
      if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Invalid email address.', code: 400 });
      }
      if (sendEmail && !email) {
        return res.status(400).json({ error: 'An email address is required to send the invitation.', code: 400 });
      }
      if (username && conn.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
        return res.status(409).json({ error: 'Username is already taken.', code: 409, reason: 'members_username_taken' });
      }

      // Synchron bis zum Schreiben: kein await zwischen dieser Frage und createInvite().
      const refusedNow = appointRefusalNow(conn, req, { becomesAdmin: role === 'admin' });
      if (refusedNow) return refusedNow(res);

      // Aufgeloest gespeichert, nicht als Name der Vorlage: massgeblich ist,
      // was der Admin beim Einladen gesehen hat - auch wenn das Rollenprofil
      // sich bis zur Annahme aendert.
      const presetPermissions = invitePresetPermissions(preset);
      const { token } = inviteService.createInvite(conn, {
        email: email || null,
        username: username || null,
        displayName: displayName || null,
        role,
        familyRole,
        permissions: presetPermissions ? JSON.stringify(presetPermissions) : null,
        createdBy: req.authUserId,
      } as any);
      // Die frisch angelegte Zeile ohne token_hash - gleiche Form wie GET /invites.
      const invite = inviteService.verifyToken(conn, token);

      let emailSent = false;
      if (sendEmail) {
        // Hier formuliert der Server die Zieladresse, also gilt BASE_URL und
        // nicht der Host-Header. Den Link fürs Weitergeben von Hand baut das
        // Admin-UI dagegen selbst aus location.origin.
        const origin = String(baseUrl || '').trim().replace(/\/$/, '');
        if (!origin) {
          log.warn('BASE_URL not configured; invite mail not sent.');
        } else if (!emailService.isConfigured(conn)) {
          log.warn('Email not configured; invite mail not sent.');
        } else {
          const link = `${origin}/join?token=${token}`;
          try {
            await emailService.sendMail(conn, {
              to: email,
              subject: 'You have been invited to Yuvomi',
              text: `Open this link to set up your account (valid for 7 days): ${link}`,
              html: '<p>Open this link to set up your account (valid for 7 days):</p>'
                + `<p><a href="${link}">${link}</a></p>`,
            });
            emailSent = true;
          } catch (mailErr: any) {
            // email_sent muss ehrlich bleiben: meldet das UI einen Versand, den
            // es nie gab, gibt der Admin den Link nicht selbst weiter. Die
            // Einladung steht schon; ein 500 hier verschwiege ihren Link.
            log.error('Invite mail failed:', mailErr.message);
          }
        }
      }

      // Aus der Datenbank ist der Klartext-Token danach nie wieder zu holen: dort
      // liegt nur sein Hash. Diese Antwort ist die einzige Stelle, die ihn dem
      // Admin zeigt (der Mailversand oben hat ihn ggf. zusätzlich verschickt).
      res.status(201).json({ data: { invite, token, email_sent: emailSent } });
    });

    targetRouter.get('/invites', requireAuth, requireAdmin, validateRequest(), (_req: any, res: any) => {
      res.json({ data: { invites: inviteService.listOpen(getDb()) } });
    });

    // `idParam()` lets only decimal digits through, each a finite number: the
    // id is a number here without a check of its own.
    targetRouter.delete('/invites/:id', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req: any, res: any) => {
      if (inviteService.revoke(getDb(), Number(req.params.id)) === 0) {
        return res.status(404).json({ error: 'Invite not found.', code: 404 });
      }
      res.json({ data: { ok: true } });
    });

    targetRouter.get('/invites/preview', limiter, validateRequest(), (req: any, res: any) => {
      const conn = getDb();
      const invite = inviteService.verifyToken(conn, String(req.query.token || ''));
      if (!invite) return res.json({ data: { valid: false } });
      // WER EINLAEDT, STEHT AUF DER SEITE (Critique R24, G6-Zugang-P3-1): die
      // Seite sagte nur "Du wurdest zu Yuvomi eingeladen" - ohne Haushalt, ohne
      // Person. Der Anzeigename der einladenden Person ist alles, was der
      // Inhaber eines gueltigen Links dafuer braucht, und nichts darueber hinaus
      // (kein Benutzername, keine Rolle). Ein geloeschtes Konto nennt niemanden.
      const inviter = invite.created_by == null ? null
        : conn.prepare('SELECT display_name FROM users WHERE id = ?').get(invite.created_by);
      res.json({
        // `password_required` sagt der /join-Seite, ob sie ueberhaupt nach einem
        // Passwort fragen soll (#847). Ohne die Angabe zeigte sie zwei
        // Pflichtfelder, deren Inhalt der Server verwirft - und der Eingeladene
        // haette sich ein Passwort ausgedacht, mit dem er sich nie anmeldet.
        data: {
          valid: true,
          display_name: invite.display_name,
          username: invite.username,
          invited_by: inviter?.display_name || null,
          password_required: isPasswordLoginEnabled(conn),
        },
      });
    });

    targetRouter.post('/invites/accept', limiter, validateRequest(), async (req: any, res: any) => {
      try {
        const conn = getDb();
        const { token, password } = req.body || {};
        if (!token) {
          return res.status(400).json({ error: 'Token and password are required.', code: 400 });
        }
        // Der Token wird VOR dem Passwort geprueft, seit nicht mehr jede
        // Einladung eines verlangt: er ist ohnehin das Geheimnis, und erst er
        // sagt, welche E-Mail-Adresse dieser Einladung anhaengt.
        const invite = inviteService.verifyToken(conn, token);
        if (!invite) {
          return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
        }

        // Mit abgeschalteter Passwort-Anmeldung entstuende hier sonst ein Konto,
        // das seinen Zugang im selben Moment verliert (#847): der Eingeladene
        // vergibt ein Passwort, die Einladung ist verbraucht, und die Anmeldung
        // weist ihn ab. Stattdessen entsteht ein Konto ohne Passwort - die
        // Adresse der Einladung ist genau der Weg, auf dem die erste
        // SSO-Anmeldung es findet.
        const ssoOnly = !isPasswordLoginEnabled(conn);
        if (ssoOnly) {
          // Dieselbe Pruefung wie beim Anlegen durch einen Admin, und aus
          // demselben Grund: eine vorhandene Adresse genuegt nicht, sie muss
          // dieses eine Konto MEINEN. Gehoert sie schon einem anderen
          // unverknuepften Mitglied - auch in anderer Schreibweise oder als
          // dessen Zweitadresse -, findet der Linker zwei Kandidaten und
          // verknuepft gar nicht. Die Einladung waere verbraucht und das Konto
          // unerreichbar.
          const linkError = assertSsoOnlyAllowed(true, '', { email: invite.email });
          if (linkError) {
            // Ein Satz ausserhalb der Tabelle ist ein Programmierfehler: er geht
            // zum zentralen Fehlerhandler, nicht als Text zum Client.
            if (!Object.hasOwn(INVITE_SSO_REFUSALS, linkError)) {
              throw new Error('assertSsoOnlyAllowed() returned a refusal the invite route does not know');
            }
            return res.status(400).json({ error: INVITE_SSO_REFUSALS[linkError], code: 400 });
          }
        } else {
          if (!password) {
            return res.status(400).json({ error: 'Token and password are required.', code: 400 });
          }
          if (normalizePassword(password).length < 8) {
            return res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 400 });
          }
        }

        // Benutzer- und Anzeigename darf der Eingeladene selbst setzen, solange die
        // Einladung sie nicht vorgibt. Rolle und Familienrolle NIE: sie stammen
        // ausschließlich aus der Einladung, sonst schreibt sich der Eingeladene
        // über den Body selbst zum Admin.
        const username = String(invite.username || req.body.username || '').trim();
        const displayName = String(invite.display_name || req.body.display_name || '').trim() || username;

        if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) {
          return res.status(400).json({ error: 'Username must be 3-64 characters long and may only contain letters, numbers, dots, hyphens, and underscores.', code: 400 });
        }
        if (displayName.length > DISPLAY_NAME_MAX) {
          return res.status(400).json({ error: 'Display name may be at most 128 characters long.', code: 400 });
        }

        const hash = ssoOnly ? OIDC_PASSWORD_SENTINEL : await hashPassword(password);
        const avatarColor = avatarColors[crypto.randomInt(avatarColors.length)];

        // Read again after the await: this public route is not held by the
        // restore gate (trackAdmittedWrite runs behind requireAuth), so the
        // write binds to the connection as it is now, as before.
        const written = getDb();
        const ACCEPT_LOST = Symbol('accept_lost');
        try {
          withTx(written, () => {
            const created = written.prepare(`
            INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(username, displayName, hash, avatarColor, invite.role, invite.family_role);
            const newUserId = Number(created.lastInsertRowid);
            // Startrechte, bevor das Konto zum ersten Mal benutzbar ist (#869).
            // In DERSELBEN Transaktion wie das Konto: entstuende es ohne seine
            // Rechte, waere die Einladung verbraucht und das Mitglied saehe
            // genau das, wovor die Vorlage es bewahren sollte. Deshalb hier
            // `writeSubjectPermissions()` und nicht `replaceSubjectPermissions()`
            // - dessen eigenes BEGIN waere in dieser Klammer ein Fehler.
            if (invite.permissions) {
              let parsed = null;
              try {
                parsed = JSON.parse(invite.permissions);
              } catch {
                // Eine unlesbare Vorgabe darf die Annahme nicht scheitern lassen,
                // aber auch nicht still zu vollem Zugriff werden: gemeldet und
                // die engste bekannte Vorlage angewandt.
                log.error('Invite permissions unreadable; falling back to the restricted preset.');
                parsed = invitePresetPermissions('restricted');
              }
              writeSubjectPermissions(written, 'user', newUserId, parsed);
            }
            // Kinder-Startrechte (R20) NACH der Vorlage: sie liest den Stand,
            // den Rollenprofil und Vorlage schon ergeben, und verschaerft nur.
            // Gilt auch bei der Vorlage 'role' - ein neues Kinderkonto startet
            // nie mit Budget, Fasten oder den Loehnen der Haushaltshilfe.
            applyChildStartPermissions(written, {
              id: newUserId, role: invite.role, family_role: invite.family_role,
            });
            syncFamilyMemberArtifacts(written, newUserId, {
              displayName,
              // Die eingeladene Adresse wird zur Kontaktadresse: ohne sie fände der
              // neue Nutzer den Weg über /forgot-password nicht.
              email: invite.email || undefined,
              actorUserId: newUserId,
            });
            // In derselben Transaktion: von zwei parallelen Einlösungen desselben
            // Tokens sieht nur eine changes === 1, die andere rollt zurück.
            if (inviteService.markAccepted(written, token, newUserId) === 0) throw ACCEPT_LOST;
          });
        } catch (txErr) {
          if (txErr === ACCEPT_LOST) {
            return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
          }
          throw txErr;
        }

        res.status(201).json({ data: { ok: true, username } });
      } catch (err: any) {
        if (err.message?.includes('UNIQUE constraint')) {
          return res.status(409).json({ error: 'Username is already taken.', code: 409 });
        }
        throw err;
      }
    });
  }

  return { buildInviteRoutes };
}
