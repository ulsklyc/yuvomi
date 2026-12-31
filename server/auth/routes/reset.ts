/**
 * Modul: Auth - Routen Passwort vergessen und zuruecksetzen
 * Zweck: `POST /forgot-password`, `POST /reset-password/check` und
 *        `POST /reset-password` ueber `buildResetRoutes` (Name und Optionen
 *        wie bisher; Tests injizieren Datenbank, Dienste und Limiter).
 *        Ohne Modulzustand: der voreingestellte Limiter gehoert der Fassade,
 *        deshalb entsteht `buildResetRoutes` ueber `createResetRoutes` je
 *        Laden von server/auth.js.
 * Abhängigkeiten: server/db.js, server/services/password-reset.js,
 *        server/services/email.js, server/auth/users-shared.ts
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { revokeConnections } from '../../oauth/revoke.ts';
import { runExternalJob } from '../../utils/restore-state.js';
import { createLogger } from '../../logger.js';
import { memberEmail } from '../../services/member-email.js';
import { isActiveAccount } from '../../services/household-members.js';
import { isSsoOnlyAccount } from '../../services/oidc.js';
import { emailService as defaultEmailService } from '../../services/email.js';
import { passwordResetService as defaultResetService } from '../../services/password-reset.js';
import { hashPassword, normalizePassword } from '../../utils/password.js';
import { accountIdsByEmail } from '../../utils/email-match.js';
import { validateRequest } from '../../api/validate-request.ts';
import * as passkeys from '../../services/passkeys.js';
import { recordSignInChange, sendSignInChangePush } from '../../services/sign-in-changes.js';
import { renewFeedAddresses } from '../../services/user-removal.js';
import { invalidateUserSessions, isPasswordLoginEnabled, isSplitExpenseGuest } from '../users-shared.ts';
import type { AccountLimits } from '../limits.ts';

const log = createLogger('Auth');

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;

/**
 * Baut `buildResetRoutes` mit dem Limiter dieser Ladung der Fassade als
 * Voreinstellung.
 */
export function createResetRoutes({ passwordResetLimiter, accountLimits }: { passwordResetLimiter: Middleware, accountLimits: AccountLimits }) {
  /**
   * Registriert die öffentlichen Forgot-/Reset-Routen auf dem gegebenen Router.
   * Dependency-Injection für Tests (DB, Email-Service, Reset-Service, baseUrl).
   */
  function buildResetRoutes(targetRouter: any, {
    database = null,
    emailService = defaultEmailService,
    resetService = defaultResetService,
    baseUrl = process.env.BASE_URL || '',
    limiter = passwordResetLimiter,
    requestLimiter = accountLimits.resetRequest as Middleware,
    defer = (fn: () => void) => setImmediate(fn),
    sendSignInChange = sendSignInChangePush,
  }: {
    database?: any,
    emailService?: any,
    resetService?: any,
    baseUrl?: string,
    limiter?: Middleware,
    requestLimiter?: Middleware,
    defer?: (fn: () => void) => void,
    sendSignInChange?: typeof sendSignInChangePush,
  } = {}) {
    const getDb = () => (database || db.get());

    function resolveUser(identifier: string) {
      const id = String(identifier || '').trim();
      if (!id) return null;
      const byName = getDb().prepare('SELECT id FROM users WHERE username = ?').get(id);
      if (byName) return byName.id;
      // Dieselbe Vergleichsregel wie die SSO-Verknuepfung (utils/email-match.js),
      // gezaehlt nur Kontakte, die auf ein bestehendes Konto zeigen, und nur
      // GENAU EIN Konto zaehlt. Bei zwei Treffern ging der Link sonst an
      // irgendeines; so geht er an keines, und die Antwort bleibt dieselbe.
      // Gaeste der geteilten Ausgaben machen eine Adresse nicht mehrdeutig: ein
      // Gast entsteht aus einem beliebigen Kontakt und sperrte sonst den Reset
      // des Mitglieds mit derselben Adresse. Allein bleibt ein Gast erreichbar.
      const ids = accountIdsByEmail(getDb(), id);
      const members = ids.filter((uid) => !isSplitExpenseGuest(uid, getDb()));
      if (members.length === 1) return members[0];
      if (members.length === 0 && ids.length === 1) return ids[0];
      return null;
    }

    /**
     * Hat dieses Konto ueberhaupt ein Passwort, das man zuruecksetzen koennte?
     *
     * Ein rein per SSO angelegtes Konto traegt den Platzhalter statt eines Hashs.
     * Der Reset hat diesen Zustand bis #847 nicht gekannt und haette ihm ein
     * echtes, funktionierendes Passwort gegeben - genau die zweite Tuer, die der
     * Platzhalter zuhalten soll. Wer den Reset ausloest, braucht dafuer nur eine
     * E-Mail-Adresse aus den Kontakten, nicht das Konto selbst.
     */
    function hasResettablePassword(userId: number) {
      const row = getDb().prepare('SELECT password_hash FROM users WHERE id = ?').get(userId);
      return !!row && !isSsoOnlyAccount(row.password_hash);
    }

    // Seit #944 fragt auch der Versand der Einkaufsliste danach. Beide gehen
    // durch dieselbe Funktion, damit "wie erreiche ich dieses Mitglied" genau
    // eine Antwort behaelt.
    const emailFor = (database: ReturnType<typeof db.get>, userId: number) => memberEmail(database, userId);

    // Versand je Konto (userId -> { tail, waiting }): hoechstens einer laeuft
    // und einer wartet. Kein globaler Takt: verschiedene Konten laufen weiter
    // nebeneinander.
    const resetMailChain = new Map();

    /**
     * Die eigentliche Arbeit hinter "Passwort vergessen": Konto aufloesen und
     * gegebenenfalls den Link verschicken. Laeuft NACH der Antwort (`defer`),
     * damit deren Dauer nicht verraet, ob es das Konto gibt - ein Mailversand
     * dauert messbar laenger als "nichts gefunden". Fehler landen nur im Log.
     *
     * Je Konto hintereinander: kommt eine zweite Anfrage, bevor der Mailserver
     * die erste Mail angenommen hat, loescht ihr `createToken()` den ersten
     * Token. Liefen beide Versande nebeneinander, koennte die erste Mail zuletzt
     * ankommen - mit einem Link, der nicht mehr gilt. Frueher hielt das die
     * wartende Antwort; seit sie vorher rausgeht, haelt es diese Kette. Ein
     * Token-Check direkt vor `sendMail` reicht dafuer nicht: zwischen
     * `createToken()` und `sendMail()` liegt kein await, er waere immer wahr.
     *
     * Die Kette ist auf einen laufenden und einen wartenden Job begrenzt. Wartet
     * schon einer, faellt eine weitere Anfrage weg: der wartende Job erzeugt
     * ohnehin das neueste Token, und eine Schleife staute sonst beliebig viele
     * Jobs samt Mails auf.
     */
    // async, damit ein Wurf in resolveUser() als Rejection beim .catch() des
    // Aufrufers landet statt als ungefangene Ausnahme im setImmediate.
    async function sendResetLinkFor(identifier: string) {
      const userId = resolveUser(identifier);
      if (!userId) return undefined;
      const entry = resetMailChain.get(userId);
      if (entry?.waiting) return undefined;
      const state: { tail: any, waiting: boolean } = { tail: null, waiting: !!entry };
      const job = (entry ? entry.tail : Promise.resolve()).then(() => {
        state.waiting = false;
        return issueResetMail(userId);
      });
      state.tail = job.catch(() => {});
      resetMailChain.set(userId, state);
      state.tail.then(() => {
        if (resetMailChain.get(userId) === state) resetMailChain.delete(userId);
      });
      return job;
    }

    async function issueResetMail(userId: number) {
      const database = getDb();
      // Anti-enumeration: die Antwort ist schon raus und fuer jeden Ausgang
      // gleich. Deshalb gehen auch die beiden Gruende aus #847 hier still durch -
      // ein eigener Statuscode fuer "dieses Konto hat kein Passwort" wuerde
      // verraten, welche Konten per SSO gefuehrt werden. Geprueft wird erst
      // hier, nach dem Warten auf einen vorigen Versand: der Zustand kann sich
      // in der Zwischenzeit geaendert haben.
      //
      // Und ein Ehemaliger bekommt keinen Link (#1381): ebenso still, aus
      // demselben Grund.
      if (!(isPasswordLoginEnabled(database) || isSplitExpenseGuest(userId, database))
          || !hasResettablePassword(userId)
          || !isActiveAccount(database, userId)
          || !emailService.isConfigured(database)) {
        return;
      }
      const to = emailFor(database, userId);
      // Reset links MUST use an explicitly configured, trusted origin.
      // Never derive it from the request Host header (password-reset
      // poisoning: a forged Host would point the victim's token at an
      // attacker-controlled domain).
      const origin = String(baseUrl || '').trim().replace(/\/$/, '');
      if (to && origin) {
        const { token } = resetService.createToken(database, userId);
        const link = `${origin}/reset-password?token=${token}`;
        await emailService.sendMail(database, {
          to,
          subject: 'Reset your Yuvomi password',
          text: `Open this link to choose a new password (valid for 1 hour): ${link}`,
          html: `<p>Open this link to choose a new password (valid for 1 hour):</p>`
            + `<p><a href="${link}">${link}</a></p>`,
        }).catch((err: any) => log.error('Reset mail failed:', err.message));
      } else if (to && !origin) {
        log.warn('BASE_URL not configured; password-reset link not sent.');
      }
    }

    targetRouter.post('/forgot-password', limiter, validateRequest(), requestLimiter, (req: any, res: any) => {
      try {
        const { identifier } = req.body || {};
        // Erst antworten, dann arbeiten: dieselbe Antwort, dieselbe Zeit, fuer ein
        // bekanntes wie fuer ein unbekanntes Konto.
        res.json({ data: { ok: true } });
        // Als Job (#1532): der Versand legt das Token an, ein zweiter Antrag erst
        // nach dem await auf den ersten Versand. Die Anfrage ist da schon
        // freigegeben - ohne Job liefe ein Restore darueber hinweg, und das Token
        // landete in der eingespielten Datenbank.
        defer(() => runExternalJob(() => sendResetLinkFor(identifier)).catch((err) => {
          log.error('forgot-password error:', err.message);
        }));
      } catch (err: any) {
        log.error('forgot-password error:', err.message);
        // Auch hier die generische Antwort: ein Fehler darf nichts verraten.
        if (!res.headersSent) res.json({ data: { ok: true } });
      }
    });

    /**
     * Darf das Konto hinter einem gueltigen Token sein Passwort jetzt noch neu
     * setzen?
     *
     * Zwischen dem Ausstellen des Tokens und dem Einloesen kann der Admin das
     * Konto auf SSO umgestellt oder die eingebaute Anmeldung abgeschaltet haben
     * (#847). Ein noch gueltiger Token darf diese Entscheidung nicht ueberholen.
     * Dasselbe fuer ein Konto, das zwischen Ausstellen und Einloesen deaktiviert
     * wurde (#1381). Das Deaktivieren loescht seine Reset-Tokens; diese Pruefung
     * haelt es auch fuer eines, das danach noch auftaucht. Geteilt von Einloesen
     * und Vorabpruefung, damit beide dieselbe Antwort geben.
     */
    function accountAcceptsReset(database: ReturnType<typeof db.get>, userId: number) {
      return (isPasswordLoginEnabled(database) || isSplitExpenseGuest(userId, database))
        && hasResettablePassword(userId)
        && isActiveAccount(database, userId);
    }

    /**
     * Vorabpruefung fuer die Seite "Neues Passwort" (Critique R22, D19): gilt
     * der Link noch? Sonst zeigte sie ein Formular, dessen Absenden erst sagt,
     * dass alles Eingetippte umsonst war.
     *
     * - Verbraucht den Token NIE, auch nicht fuer ein Konto, das keinen Reset
     *   mehr annimmt - das bleibt dem Einloesen vorbehalten.
     * - Dieselbe Ratenbegrenzung wie das Einloesen (`limiter`, gleicher Topf):
     *   die Pruefung ist kein zweiter, freier Weg, Tokens durchzuprobieren.
     * - Eine Antwort fuer unbekannt, abgelaufen, eingeloest und "Konto nimmt
     *   keinen Reset an": `valid: false`, kein Name, kein Grund. Die Seite
     *   braucht nur die eine Unterscheidung, und mehr gaebe dem Inhaber eines
     *   Links Auskunft ueber ein Konto, die das Einloesen auch nicht gibt.
     * - POST statt GET: der Token steht im Koerper, nicht in einer URL, die in
     *   Zugriffslogs oder einem Cache landet.
     */
    targetRouter.post('/reset-password/check', limiter, validateRequest(), (req: any, res: any) => {
      const { token } = req.body || {};
      const database = getDb();
      const userId = typeof token === 'string' && token ? resetService.verifyToken(database, token) : null;
      res.json({ data: { valid: !!userId && accountAcceptsReset(database, userId) } });
    });

    targetRouter.post('/reset-password', limiter, validateRequest(), async (req: any, res: any) => {
      const { token, password } = req.body || {};
      const database = getDb();
      if (!token || !password) {
        return res.status(400).json({ error: 'Token and password are required.', code: 400 });
      }
      if (normalizePassword(password).length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 400 });
      }
      const userId = resetService.verifyToken(database, token);
      if (!userId) {
        return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
      }
      // Bewusst dieselbe Meldung wie ein ungueltiger Token: der Unterschied
      // ginge sonst an jemanden, der das Konto nicht besitzt.
      if (!accountAcceptsReset(database, userId)) {
        resetService.consumeToken(database, token);
        return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
      }
      const hash = await hashPassword(password);
      // Das Hashen war ein await: ein zweiter Antrag mit demselben Token oder ein
      // Admin kann dazwischen gelaufen sein (#2938). Erst hier, ohne await
      // dazwischen, gilt das Gepruefte: wer die Token-Zeile entfernt, setzt das
      // Passwort, jeder weitere bekommt die Antwort fuer einen ungueltigen Token.
      // Read again after the await: this public route is not held by the
      // restore gate (trackAdmittedWrite runs behind requireAuth), so the
      // write binds to the connection as it is now, as before.
      const current = getDb();
      const written = withTx(current, () => {
        if (!resetService.redeemToken(current, token)) return false;
        if (!accountAcceptsReset(current, userId)) return false;
        const removedPasskeys = passkeys.revokeAll(current, userId);
        // AI app connections end with the old password or the new one is not set
        // (#4197): what comes after the transaction may fail.
        revokeConnections(current, { userId });
        renewFeedAddresses(current, userId);
        current.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
        // Lueckenlos (#3002): dass die Passkeys mit fielen, steht eigens im Verlauf.
        if (removedPasskeys > 0) recordSignInChange(current, userId, 'passkeys_removed', req.get('User-Agent'));
        recordSignInChange(current, userId, 'password_changed', req.get('User-Agent'));
        return true;
      });
      if (!written) {
        return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
      }
      const { username } = current.prepare('SELECT username FROM users WHERE id = ?').get(userId);
      accountLimits.clearSignInPassword(username);
      // Best-effort: invalidate existing sessions for this user. The new password
      // stands, so the answer does too, but not without a line in the log.
      try { invalidateUserSessions(userId, null as any, current); }
      catch (err) { log.error('Ending the sessions after a password reset failed:', (err as Error).message); }
      res.json({ data: { ok: true } });
      sendSignInChange(current, userId, 'password_changed', req.get('X-Push-Subscription-Fingerprint'));
    });
  }

  return { buildResetRoutes };
}
