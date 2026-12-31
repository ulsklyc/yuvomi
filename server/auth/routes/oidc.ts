/**
 * Modul: Auth - Routen OIDC und Home Assistant
 * Zweck: `/oidc/config`, `/oidc/start`, `/oidc/link` (lesen, starten,
 *        loesen) und `/oidc/callback` ueber `buildOidcRoutes`, dazu
 *        `beginOidcFlow` (state, nonce und PKCE in der Sitzung) und sein
 *        Gegenstueck fuer Home Assistant. Ohne Zustand; `requireAuth` kommt
 *        aus der Fassade.
 * Abhängigkeiten: openid-client, server/services/oidc.js,
 *        server/services/homeassistant-auth.js, server/auth/oidc-accounts.ts,
 *        server/auth/users-shared.ts, server/auth/connect-return.ts,
 *        server/auth/require-auth.ts
 */

import * as oidcClient from 'openid-client';
import * as db from '../../db.js';
import { csrfMiddleware } from '../../middleware/csrf.js';
import { refuseWhileRestoring } from '../../middleware/restore-gate.js';
import { createLogger } from '../../logger.js';
import {
  isOidcEnabled,
  isSsoOnlyAccount,
  getConfig as getOidcConfig,
  exchangeAuthorizationCode,
  describeOidcError,
  ssoProvider,
} from '../../services/oidc.js';
import {
  buildHomeAssistantAuthorizationUrl,
  completeHomeAssistantLogin,
  HOMEASSISTANT_PROVIDER_KEY,
} from '../../services/homeassistant-auth.js';
import { requireAppointForAdmin, sendNotAuthenticated } from '../../middleware/require-admin.js';
import { gateRefusalNow, RefusedNowError } from '../../middleware/gate-now.js';
import * as twoFactor from '../../services/two-factor.js';
import { validateRequest } from '../../api/validate-request.ts';
import { canSignIn, hasSplitExpenseGuests, isPasswordLoginEnabled } from '../users-shared.ts';
import { findOrCreateOidcUser, linkOidcAccount, unlinkOidcAccount } from '../oidc-accounts.ts';
import { pathAfterSignIn, readConnectId, signInPath } from '../connect-return.ts';
import { beginPendingTwoFactor, requireBrowserSession, setupAuthSession } from '../require-auth.ts';

const log = createLogger('Auth');

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;
type TargetRouter = any;
/**
 * Was ein Lauf ueber seine Schutzwerte hinaus mitnimmt: das Konto, an das er
 * bindet (Verknuepfen), oder die Verbindungsanfrage, zu der die Anmeldung
 * zurueckfuehrt (#4166).
 */
type FlowExtra = { linkUserId?: number, connect?: string };

/**
 * Legt den Lauf in der Sitzung ab und speichert sie - der EINE Weg dorthin fuer
 * beide Anbieter. Die Starts rechnen vorher im await (PKCE); eine zweite
 * Fassung dieses Schritts haette die Pruefung unten schon einmal verloren
 * (der Home-Assistant-Start, #3006).
 *
 * Ein angemeldeter Lauf (Verknuepfen) kann waehrend der awaits seine Sitzung
 * verloren haben ("Auf anderen Geraeten abmelden", Passwortwechsel,
 * Deaktivieren, #2626). Dann soll er nicht zum Anbieter weiterleiten. Gefragt
 * wird nach dem letzten await im selben synchronen Schritt wie das Ablegen;
 * die Absage ist die 401 von requireAuth, und die Sitzung bleibt unberuehrt
 * (kein Speichern).
 */
async function saveFlowState(req: any, flow: { linkUserId?: number } & Record<string, unknown>): Promise<void> {
  if (flow.linkUserId) {
    const sessionNow = db.get()
      .prepare('SELECT 1 FROM sessions WHERE sid = ? AND expired_at > ?')
      .get(req.sessionID, Date.now());
    const refusedNow = sessionNow
      ? gateRefusalNow(db.get(), req)
      : (r: any) => sendNotAuthenticated(r);
    if (refusedNow) throw new RefusedNowError(refusedNow);
  }

  req.session.oidc = flow;

  await new Promise<void>((resolve, reject) =>
    req.session.save((err: unknown) => (err ? reject(err) : resolve()))
  );
}

/**
 * Legt state/nonce/PKCE in der Session ab und baut die Authorization-URL.
 * Geteilt von der Anmeldung und dem Verknüpfen (#832) - zwei Fassungen wären
 * zwei Gelegenheiten, einen der Schutzwerte zu vergessen.
 *
 * @param extra  zusätzliche Session-Felder, { linkUserId } oder { connect }
 */
async function beginOidcFlow(req: any, config: any, extra: FlowExtra = {}): Promise<string> {
  if (config.homeassistant) return beginHomeAssistantFlow(req, config, extra);

  const state         = oidcClient.randomState();
  const nonce         = oidcClient.randomNonce();
  const codeVerifier  = oidcClient.randomPKCECodeVerifier();
  const codeChallenge = await oidcClient.calculatePKCECodeChallenge(codeVerifier);

  // Der Wert, den die Authorize-Anfrage traegt, wird EINMAL gelesen und mit dem
  // Lauf festgehalten: der Code-Tausch muss ihn Zeichen fuer Zeichen
  // wiederholen (RFC 6749, 4.1.3) und leitet ihn deshalb nicht neu her (#1768).
  const redirectUri = process.env.OIDC_REDIRECT_URI;

  await saveFlowState(req, { state, nonce, codeVerifier, redirectUri, ...extra });

  return oidcClient.buildAuthorizationUrl(config, {
    redirect_uri:          redirectUri as string,
    scope:                 'openid email profile',
    state,
    nonce,
    code_challenge:        codeChallenge,
    code_challenge_method: 'S256',
  }).href;
}

/**
 * Gegenstueck von `beginOidcFlow` fuer Home Assistant: dieselben Schutzwerte
 * (state gegen Login-CSRF, PKCE gegen Code-Injection) in derselben Session-
 * Ablage. Eine nonce gibt es nicht - Home Assistant stellt kein ID-Token aus.
 *
 * @param extra  zusaetzliche Session-Felder, { linkUserId } oder { connect }
 */
async function beginHomeAssistantFlow(req: any, config: import('../../services/homeassistant-auth.js').HomeAssistantConfig, extra: FlowExtra = {}): Promise<string> {
  const state         = oidcClient.randomState();
  const codeVerifier  = oidcClient.randomPKCECodeVerifier();
  const codeChallenge = await oidcClient.calculatePKCECodeChallenge(codeVerifier);
  const redirectUri   = config.redirectUri;

  await saveFlowState(req, { state, codeVerifier, redirectUri, provider: 'homeassistant', ...extra });

  return buildHomeAssistantAuthorizationUrl(config, { redirectUri, state, codeChallenge });
}

/** Registriert die `/oidc/*`-Routen (hinter `POST /logout-others`, vor `POST /setup`). */
export function buildOidcRoutes(targetRouter: TargetRouter, { requireAuth }: { requireAuth: Middleware }) {
  /**
   * GET /api/v1/auth/oidc/config
   * Öffentlicher Endpunkt — kein Auth, kein CSRF.
   * Beantwortet vollständig, welche Anmeldewege dieser Server anbietet.
   * Response: { enabled, password_login_enabled, guest_password_login_enabled }
   *
   * `password_login_enabled` liegt bewusst hier und nicht in `/version` (#847):
   * die Anmeldeseite wartet auf genau diese eine Antwort, bevor sie zeichnet, um
   * kein Formular einzublenden, das gleich wieder verschwindet. Ein zweiter
   * blockierender Aufruf waere ein zweiter Grund, warum die Seite haengt.
   *
   * `guest_password_login_enabled` beantwortet die Frage, die die Seite bisher
   * nicht gestellt hat (#962): ob die Gast-Ausnahme aus #847 hier ueberhaupt
   * jemanden betrifft. Die Kurzschluss-Reihenfolge ist Absicht - steht der
   * Passwort-Login offen, ist die Frage gegenstandslos und die Gaeste-Abfrage
   * laeuft gar nicht erst. Der oeffentliche Endpunkt verraet damit in der
   * Normalkonfiguration nichts, was er nicht ohnehin sagt, und in der
   * SSO-only-Konfiguration genau das eine Bit, das die Anzeige braucht.
   */
  targetRouter.get('/oidc/config', validateRequest(), (_req: any, res: any) => {
    const passwordLoginEnabled = isPasswordLoginEnabled();
    res.json({
      enabled: isOidcEnabled(),
      // Welche Quelle hinter „Mit SSO anmelden" steht, damit die Anmeldeseite den
      // Knopf benennen kann (`oidc`, `homeassistant` oder null).
      provider: ssoProvider(),
      password_login_enabled: passwordLoginEnabled,
      guest_password_login_enabled: !passwordLoginEnabled && hasSplitExpenseGuests(),
    });
  });

  /**
   * GET /api/v1/auth/oidc/start
   * Leitet den Browser zum OIDC-Provider weiter.
   * state + nonce + PKCE-code_verifier werden in der Session abgelegt (CSRF-,
   * Replay- und Code-Injection-Schutz) und im Callback einmalig verbraucht.
   * `?connect=<id>` nimmt eine Verbindungsanfrage mit (#4166); was keine Id ist,
   * faellt still weg - der Browser steht hier auf der Adresse selbst, eine 400
   * waere eine Seite voll JSON.
   */
  targetRouter.get('/oidc/start', refuseWhileRestoring, validateRequest(), async (req: any, res: any) => {
    try {
      const config = await getOidcConfig();
      if (!config) {
        return res.status(404).json({ error: 'OIDC is not configured.', code: 404 });
      }
      const connect = readConnectId(req.query.connect);
      res.redirect(await beginOidcFlow(req, config, connect ? { connect } : {}));
    } catch (err) {
      // Nur die Diagnose bleibt hier: describeOidcError() nennt, was der
      // zentrale Handler nicht kennt (Code des TLS- oder Netzfehlers unter der
      // Discovery, error/error_description des Anbieters). Die Antwort gibt er.
      log.error('OIDC start error:', describeOidcError(err));
      throw err;
    }
  });

  /**
   * GET /api/v1/auth/oidc/link
   * Verknüpfungsstand des eigenen Kontos (#832).
   * Response: { enabled, linked, provider, can_unlink }
   */
  targetRouter.get('/oidc/link', requireAuth, refuseWhileRestoring, validateRequest(), (req: any, res: any) => {
    const user = db.get()
      .prepare('SELECT oidc_sub, oidc_provider, password_hash FROM users WHERE id = ?')
      .get(req.authUserId);
    if (!user) return res.status(404).json({ error: 'User not found.', code: 404 });

    res.json({
      enabled:    isOidcEnabled(),
      linked:     !!user.oidc_sub,
      // Home Assistant legt den festen Schluessel ab, keine URL: fuer die
      // Kontokarte ("verknuepft mit ...") der lesbare Name.
      provider:   user.oidc_provider === HOMEASSISTANT_PROVIDER_KEY
        ? 'Home Assistant'
        : (user.oidc_provider ?? null),
      // Ein per SSO angelegtes Konto hat kein Passwort - das Lösen nähme ihm den
      // einzigen Zugang. Die Oberfläche erklärt das, statt den Fehler abzuwarten.
      can_unlink: !!user.oidc_sub && !isSsoOnlyAccount(user.password_hash),
    });
  });

  /**
   * POST /api/v1/auth/oidc/link/start
   * Startet den Verknüpfungs-Flow für das angemeldete Konto (#832).
   *
   * Bewusst POST mit CSRF-Prüfung und nicht der Redirect von /oidc/start: sonst
   * genügte ein untergeschobener Link, um das Konto eines Angreifers an die
   * fremde Sitzung zu heften (Login-CSRF). Die Weiterleitung übernimmt der
   * Browser mit der zurückgegebenen URL.
   *
   * Response: { url: string }
   */
  targetRouter.post('/oidc/link/start', requireAuth, csrfMiddleware, requireBrowserSession('linkSso'), validateRequest(), async (req: any, res: any) => {
    try {
      const config = await getOidcConfig();
      if (!config) return res.status(404).json({ error: 'OIDC is not configured.', code: 404, reason: 'oidc_not_configured' });

      const user = db.get().prepare('SELECT oidc_sub FROM users WHERE id = ?').get(req.authUserId);
      if (user?.oidc_sub) {
        return res.status(409).json({ error: 'Account is already linked.', code: 409, reason: 'oidc_already_linked' });
      }

      res.json({ url: await beginOidcFlow(req, config, { linkUserId: req.authUserId }) });
    } catch (err) {
      if (err instanceof RefusedNowError) return err.respond(res);
      // Wie bei /oidc/start: hier nur die Diagnose, die Antwort gibt der zentrale Handler.
      log.error('OIDC link start error:', describeOidcError(err));
      throw err;
    }
  });

  /**
   * DELETE /api/v1/auth/oidc/link
   * Löst die Verknüpfung des eigenen Kontos (#832).
   * Response: { ok: true }
   */
  targetRouter.delete('/oidc/link', requireAuth, csrfMiddleware, requireAppointForAdmin, validateRequest(), (req: any, res: any) => {
    const result = unlinkOidcAccount(db.get(), req.authUserId, {
      userAgent: req.get('User-Agent'), fingerprint: req.get('X-Push-Subscription-Fingerprint'),
      exceptSid: req.sessionID,
    });
    if (result.ok) return res.json({ ok: true });

    if (result.reason === 'user_gone')   return res.status(404).json({ error: 'User not found.', code: 404 });
    // Die Gruende als Literale (#1909): das Konto-Blatt sagt den Satz dazu.
    if (result.reason === 'not_linked')  return res.status(409).json({ error: 'Account is not linked.', code: 409, reason: 'oidc_not_linked' });
    if (result.reason === 'last_sso_admin') return res.status(409).json({
      error: 'This is the last administrator linked to SSO. Unlinking it would switch password login '
        + 'back on for the whole household. Link another administrator first.',
      code: 409,
      reason: 'last_sso_admin',
    });
    return res.status(409).json({
      error: 'Set a password before unlinking - it is currently the only way into this account.',
      code:  409,
      reason: 'oidc_password_required',
    });
  });

  /**
   * GET /api/v1/auth/oidc/callback
   * Wird vom OIDC-Provider nach erfolgter Authentifizierung aufgerufen.
   * Validiert state/nonce/PKCE, tauscht den Code gegen Tokens (client.callback
   * prüft Signatur, iss, aud, exp, nonce), ermittelt/erstellt den User über den
   * validierten sub und richtet die Session ein.
   */
  targetRouter.get('/oidc/callback', refuseWhileRestoring, validateRequest(), async (req: any, res: any) => {
    // Die Verbindungsanfrage des Laufs (#4166): JEDES Ziel dieser Route traegt sie,
    // auch das im catch. Gelesen vor der Konfiguration, denn die kann fehlen oder
    // werfen; verbraucht wird der Lauf erst danach.
    const connect = readConnectId(req.session.oidc?.connect);
    const backToSignIn = (error: string) => res.redirect(signInPath({ error }, connect));
    try {
      const config = await getOidcConfig();
      if (!config) return backToSignIn('oidc_not_configured');

      // Einmalig konsumieren — verhindert Wiederverwendung von state/nonce/verifier
      const stored = req.session.oidc;
      delete req.session.oidc;

      if (!stored?.state) {
        log.warn('OIDC callback: kein Session-State (abgelaufen oder nicht initiiert)');
        return backToSignIn('oidc_state_mismatch');
      }

      // Ein Lauf ohne festgehaltene Redirect-URI (vor dem Update begonnen) wird
      // abgewiesen statt mit einem neu hergeleiteten Wert getauscht: der Anbieter
      // vergleicht mit dem Wert der Authorize-Anfrage, und raten hiesse, genau
      // den Fehler aus #1768 zu wiederholen. Ein zweiter Klick startet neu.
      if (typeof stored.redirectUri !== 'string' || !stored.redirectUri) {
        log.warn('OIDC callback: Session-State ohne redirect_uri (vor dem Update begonnen)');
        return backToSignIn('oidc_state_mismatch');
      }

      const queryStart = req.originalUrl.indexOf('?');
      const query = queryStart === -1 ? '' : req.originalUrl.slice(queryStart);

      // Ein Lauf, der bei der einen Quelle begann, endet nicht bei der anderen
      // (Konfiguration zwischen Start und Rueckweg geaendert).
      if ((stored.provider === 'homeassistant') !== ('homeassistant' in config)) {
        log.warn('OIDC callback: Lauf mit einer anderen SSO-Quelle begonnen');
        return backToSignIn('oidc_state_mismatch');
      }

      let claims: any;
      let userinfo: Record<string, any> | undefined;
      if ('homeassistant' in config) {
        // Home Assistant: state pruefen, Code tauschen, Benutzer ueber die
        // WebSocket-API erfragen, Token widerrufen (services/homeassistant-auth.js).
        try {
          claims = await completeHomeAssistantLogin(config, new URLSearchParams(query), stored, log);
        } catch (err) {
          if ((err as { code?: unknown })?.code === 'state_mismatch') {
            log.warn('Home Assistant callback: state mismatch');
            return backToSignIn('oidc_state_mismatch');
          }
          throw err;
        }
        userinfo = { name: claims.name, preferred_username: claims.preferred_username };
      } else {
        // Der Tausch sendet die redirect_uri der Authorize-Anfrage woertlich; von
        // der eingehenden Anfrage kommt nur die Query (code, state, ...), weder
        // Pfad noch Host oder Schema (#1768). Er validiert state, tauscht den Code
        // gegen Tokens und prüft Signatur, iss, aud, exp sowie nonce am ID-Token.
        const tokens = await exchangeAuthorizationCode(config, {
          redirectUri: stored.redirectUri,
          query,
          checks: {
            expectedState:    stored.state,
            expectedNonce:    stored.nonce,
            pkceCodeVerifier: stored.codeVerifier,
          },
        });

        // Identität aus dem validierten ID-Token; fetchUserInfo erzwingt sub-Abgleich
        claims   = tokens.claims();
        userinfo = await oidcClient.fetchUserInfo(config, tokens.access_token, claims.sub);
      }

      // Verknüpfungs-Lauf (#832): der Nutzer ist bereits angemeldet und bindet
      // sein OIDC-Konto an genau dieses Konto. Kein Anlegen, kein Zuordnen über
      // E-Mail - die Session hat das lokale Konto schon benannt, bevor der Flow
      // begann, und der linkUserId stammt aus derselben signierten Session wie
      // der state.
      if (stored.linkUserId) {
        // Der Lauf begann angemeldet; bis zum Rueckweg kann das Konto deaktiviert
        // worden sein (#1381). Ein Konto, das sich nicht anmelden darf, bekommt
        // keine neue Bindung - `user_gone` ist dieselbe Antwort wie fuer ein
        // Konto, das es nicht mehr gibt.
        const result = canSignIn(db.get(), stored.linkUserId)
          ? linkOidcAccount(db.get(), stored.linkUserId, { sub: claims.sub, iss: claims.iss, userAgent: req.get('User-Agent') })
          : { ok: false, reason: 'user_gone' };
        if (!result.ok) {
          log.warn(`OIDC link rejected for user ${stored.linkUserId}: ${result.reason}`);
        }
        return res.redirect(result.ok
          ? '/settings/personal/account?oidc_linked=1'
          : `/settings/personal/account?oidc_link_error=${result.reason}`);
      }

      const user = findOrCreateOidcUser(db.get(), {
        sub:                claims.sub,
        // iss stammt aus dem validierten ID-Token und ist gegen die Discovery-Metadaten
        // geprüft, also verlässlicher als die konfigurierte OIDC_ISSUER-URL
        iss:                claims.iss,
        email:              userinfo.email,
        // email_verified kann je nach Provider im UserInfo oder im ID-Token stehen
        email_verified:     userinfo.email_verified ?? claims.email_verified,
        name:               userinfo.name,
        preferred_username: userinfo.preferred_username,
        // non-standard, u. a. Synology DSM SSO: der reine Kontoname ohne Directory-Teil
        username:           userinfo.username ?? claims.username,
      }, { userAgent: req.get('User-Agent') });

      // Kein Konto, und keins anlegen duerfen (#654). Der Grund steht im
      // Redirect, weil die Anmeldeseite sonst „SSO-Anmeldung fehlgeschlagen"
      // zeigt - und das ist hier schlicht falsch: die Anmeldung am IdP hat
      // funktioniert, es fehlt das Konto. Wer das liest, sucht den Fehler bei
      // seinem Passwort statt bei seinem Admin.
      if (!user) {
        log.warn(`OIDC signup blocked (OIDC_ALLOW_SIGNUP=false): sub=${claims.sub}`);
        return backToSignIn('oidc_signup_disabled');
      }

      // Die Adresse benennt kein Konto eindeutig und sicher (GHSA-6pmj-w42g-g6qv).
      // Kein Konto angelegt, keins verknuepft; der Grund steht im Redirect, und
      // das Log sagt dem Admin, welche Konten er ansehen muss. Die Adresse selbst
      // steht nicht im Log, die Konto-IDs genuegen.
      if (user.refused === 'setup_required') {
        log.warn(`OIDC sign-in before setup: no account is created until the first administrator exists. sub=${claims?.sub}`);
        return res.redirect('/setup');
      }
      if (user.refused) {
        const ids = user.accountIds.join(', ');
        if (user.refused === 'oidc_email_ambiguous') {
          log.warn(`OIDC sign-in refused: the verified email address is on more than one unlinked account (user ids ${ids}). `
            + `Keep the address on one account only, or have the person link SSO under Settings > Account. sub=${claims.sub}`);
        } else {
          log.warn(`OIDC sign-in refused: the verified email address belongs to user ${ids}, which has a password and is not linked to SSO. `
            + `The person links SSO under Settings > Account, or an admin switches the account to SSO-only sign-in. sub=${claims.sub}`);
        }
        return backToSignIn(user.refused);
      }

      // Ein Konto der Haushaltshilfe meldet sich auch ueber SSO nicht an (#243).
      // Die Pruefung steht VOR dem zweiten Faktor: dahinter legte der Callback
      // erst einen Wartezustand an, und der Code oeffnete dann die Sitzung.
      if (!('id' in user) || !canSignIn(db.get(), user.id)) {
        log.warn(`OIDC sign-in blocked: account cannot sign in, userId=${user.id}`);
        return backToSignIn('oidc_sign_in_blocked');
      }

      // Der zweite Faktor gilt AUCH auf diesem Weg (#672).
      //
      // Es gaebe ein Argument dagegen: bei SSO hat der Provider authentifiziert,
      // womoeglich selbst mit zweitem Faktor, und ein weiterer waere doppelt.
      // Zwei Dinge wiegen schwerer. Erstens hat der Nutzer ihn HIER
      // eingeschaltet - eine Zusage, die von der Anmeldeart abhaengt, ist keine.
      // Zweitens, und das entscheidet: die haushaltsweite Pflicht waere sonst
      // ueber diesen Weg auszuhebeln, und damit waere sie keine Pflicht,
      // sondern eine Bitte an die, die den Passwort-Weg nehmen.
      //
      // Der Wartezustand ist derselbe wie beim Passwort-Login, deshalb landet
      // der Browser auf der Anmeldeseite und wird dort nach dem Code gefragt.
      if (twoFactor.isEnabled(db.get(), user.id)) {
        await beginPendingTwoFactor(req, user as { id: number, password_hash: string });
        return res.redirect(signInPath({ two_factor: '1' }, connect));
      }

      await setupAuthSession(req, res, user);

      res.redirect(pathAfterSignIn(connect));
    } catch (err) {
      log.error('OIDC callback error:', describeOidcError(err));
      backToSignIn('oidc_failed');
    }
  });
}
