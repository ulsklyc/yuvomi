/**
 * Modul: Auth - Anmeldepruefung
 * Zweck: das Geraete-Gate des Auth-Routers (`deviceRouteGate`, erste Schicht),
 *        der Auth-Guard `requireAuth` samt Nachdatieren des Session-Cookies,
 *        das Einrichten einer Sitzung nach der Anmeldung, die Antwort darauf
 *        und die Middlewares, die eine Route auf Einrichtung, Anmeldung oder
 *        Browser-Sitzung beschraenken.
 *
 * ZUSTAND NUR IN DER FASSADE: `requireAuth` datiert das Cookie im Store der
 * Fassade nach. Es entsteht deshalb ueber die Fabrik `createRequireAuth` mit
 * diesem Store, wenn server/auth.js laedt; alles andere hier ist zustandslos.
 * Abhängigkeiten: server/db.js, server/auth/session.ts, server/auth/tokens.ts,
 *                 server/services/display-accounts.js, server/middleware/require-admin.js
 */

import crypto from 'node:crypto';
import * as db from '../db.js';
import { generateToken } from '../middleware/csrf.js';
import { SESSION_MAX_AGE_MS, sessionCookieRefreshDue } from '../utils/session-lifetime.js';
import { createLogger } from '../logger.js';
import { accessScopeSql, activeAccountSql } from '../services/household-members.js';
import {
  DISPLAY_COOKIE, DISPLAY_SCOPES, authenticateDisplayDevice, displayCookieIdentity, displayCookieOptions,
  displayMayRead, displayOfflineExpiresAt, displayTokenFromRequest,
  markDisplayCookieRefreshed, OFFLINE_EXPIRES_HEADER,
} from '../services/display-accounts.js';
import { parseScopes } from '../scopes.js';
import { clientPermissions, resolveRequestModuleAccess } from '../authorize/index.ts';
import { sendNotAuthenticated } from '../middleware/require-admin.js';
import { isSplitGuestAccount, splitGuestMayReach } from '../split-guest-scope.js';
import { accessOfToken, actAsConnection } from '../oauth/access.ts';
import { carriesInternalPass, scopesForPass, takeInternalPass } from '../oauth/internal-pass.ts';
import { SESSION_COOKIE, sessionCookieOptions } from './session.ts';
import type { BetterSQLiteStore } from './session.ts';
import { TWO_FACTOR_WINDOW_MS } from './limits.ts';
import {
  authenticateApiToken, deviceMayUseAuthRoute, requestCandidateUserIds, requestHasDeviceCredential, requestTokenScopes,
} from './tokens.ts';
import { canSignIn, CURRENT_ONBOARDING_VERSION, householdSize, initialsRoster, othersCanRead } from './users-shared.ts';

const log = createLogger('Auth');

type Next = (err?: unknown) => void;
/** Was `requireAuth` von einem gekoppelten Display liest (der Dienst ist untypisiert). */
type DisplayDevice = {
  userId: number;
  deviceId: number;
  showScreensaver?: boolean;
  deviceSettings?: unknown;
  refreshCookie?: boolean;
};
/** Die Zeile aus `users`, die `loginPayload` beantwortet. */
type LoginUser = {
  id: number;
  username: string;
  display_name: string;
  avatar_color: string;
  avatar_data: string | null;
  role: string;
  family_role: string | null;
  onboarding_version: number;
  changelog_seen_version?: string | null;
  changelog_seen_latest?: string | null;
};

// Sicherheits-Gate (GHSA-xcv5-6w6x-x5q2): Der Auth-Router ist in server/index.js
// bewusst VOR den globalen Scope-/Guest-/Modul-Gates gemountet, damit oeffentliche
// Routen (login, setup, oidc, 2fa/verify) ohne Authentifizierung erreichbar sind.
// Genau dadurch umging ein gescoptes API-Token hier aber die Scope-Durchsetzung:
// `/auth` ist kein scopebares Modul (moduleForPath === null), also wuerde das
// globale Gate JEDES gescopte Token verwerfen - dieser Router bekam es aber nie zu
// sehen. Ein auf ein einzelnes Lese-Modul beschraenktes Token konnte so ein
// unbeschraenktes Token oder einen Admin anlegen. Die Sperre zieht dieselbe Grenze
// schon am Router-Eingang: gescopte Tokens erreichen keine Auth-Route. Ungescopte
// (Legacy-)Tokens und Session-Auth bleiben unberuehrt. Muss VOR allen Routen
// dieses Routers registriert sein.
export function deviceRouteGate(req: any, res: any, next: Next) {
  // The pass of an internal call (#4197) opens no account route, not even a
  // public one, and is used up by the attempt.
  if (carriesInternalPass(req)) {
    takeInternalPass(req);
    return sendNotAuthenticated(res);
  }
  const scopes = requestTokenScopes(req);
  if (scopes != null) {
    return res.status(403).json({ error: 'Token scope does not permit this operation.', code: 403 });
  }
  // Ein Device Credential ist ungescopt, damit `GET /auth/me` geht, und kaeme
  // deshalb oben durch. Es bekommt die Allowlist statt der ganzen Konto-Routen.
  if (!deviceMayUseAuthRoute(req.method, req.path) && requestHasDeviceCredential(req)) {
    return res.status(403).json({ error: 'This is not available on a signed-in device.', code: 403, reason: 'device_credential' });
  }
  // DER AUSGABEN-GAST (GHSA-q7gc-2cc9-w8fj), die dritte eingeschraenkte Art
  // von Konto. Das Gast-Gate in server/index.js sieht keine `/auth`-Anfrage,
  // weil dieser Router vor ihm haengt - ein Gast las so ueber `GET /users` die
  // ganze Kontoliste samt Kontaktdaten. Er bekommt hier dieselbe Liste wie
  // dort (server/split-guest-scope.js), `/auth` davor aus demselben Grund wie
  // beim Display unten: die Liste ist `/api/v1`-relativ gefuehrt. 403 und
  // derselbe Grund wie im Gast-Gate, damit der Client nur eine Absage kennt.
  if (!splitGuestMayReach(req.method, `/auth${req.path}`)
    && requestCandidateUserIds(req).some((id) => isSplitGuestAccount(db.get(), id))) {
    return res.status(403).json({ error: 'This account can only access Shared expenses.', code: 403, reason: 'split_guest_scope' });
  }
  // DASSELBE FUER EIN GEKOPPELTES DISPLAY (#1208). Es traegt ebenfalls Scopes
  // und wuerde vom globalen Gate ebenso verworfen - und kommt hier ebenso wenig
  // vorbei. Gepruefte Gueltigkeit statt blosser Cookie-Anwesenheit: ein altes
  // oder widerrufenes Display-Cookie im Browser darf einem Menschen nicht die
  // Anmeldung versperren.
  //
  // Die Abweisung ist 403 und nicht 401: das Credential IST gueltig, es darf
  // hier nur nichts. Ein 401 hiesse "melde dich an", und genau das kann ein
  // Display nicht.
  const displayToken = displayTokenFromRequest(req);
  if (displayToken) {
    let device: DisplayDevice | null = null;
    try { device = authenticateDisplayDevice(db.get(), displayToken); } catch { device = null; }
    // `GET /auth/me` ist die eine Ausnahme, und sie ist keine Grosszuegigkeit,
    // sondern die Voraussetzung dafuer, dass die App auf dem Tablett ueberhaupt
    // startet: der Auth-Guard in public/utils/router-navigate.ts fragt sie als erstes und
    // schickt bei einem Fehler auf die Anmeldeseite (im Browser gemessen).
    // Sie liefert die EIGENE Zeile und keine Haushaltsdaten - dasselbe
    // Zugestaendnis, das der Ausgaben-Gast in server/index.js schon hat.
    // `/auth` davor, weil `req.path` HIER relativ zum Mount ist (`/me`), die
    // Liste aber `/api/v1`-relativ gefuehrt wird - eine Liste, zwei Verankerungen
    // waeren zwei Wahrheiten darueber, was ein Display lesen darf.
    if (device && !displayMayRead(req.method, `/auth${req.path}`)) {
      return res.status(403).json({ error: 'A paired display cannot use the account routes.', code: 403, reason: 'display_account' });
    }
    // Ein Cookie OHNE gueltiges Geraet dahinter kommt hier durch - ein Mensch
    // soll sich an einem zurueckgebauten Tablett anmelden koennen. Es wird dabei
    // gleich abgeraeumt, sonst scheitert der erste Request NACH der Anmeldung
    // wieder an `requireAuth` und die App wirft ihn auf die Anmeldeseite zurueck.
    if (!device) res.clearCookie(DISPLAY_COOKIE, displayCookieIdentity());
  }
  next();
}

// --------------------------------------------------------
// Auth-Guard Middleware
// --------------------------------------------------------

function applyRoleModuleAccess(req: any) {
  // The role- and member-based module rights (#467). The resolution lives in
  // server/authorize/actor.ts since phase 2 (B1), next to the actor it feeds;
  // `req.sessionModuleAccess` stays the field every gate reads.
  // `db.get()` cannot throw here: every branch of requireAuth has just read
  // through it in the same tick.
  req.sessionModuleAccess = resolveRequestModuleAccess(db.get(), req);
}

/**
 * Der Auth-Guard und das Nachdatieren des Session-Cookies, gebunden an den
 * Store der Fassade (`extendCookie`). server/auth.js ruft die Fabrik einmal je
 * Ladung; `requireAuth` ist danach dieselbe Funktion in jeder Route und im
 * Export der Fassade.
 */
export function createRequireAuth({ sessionStore }: { sessionStore: BetterSQLiteStore }) {
  /**
   * Prüft ob der Request authentifiziert ist.
   * Schützt alle API-Routen außer /auth/login.
   */
  function requireAuth(req: any, res: any, next: Next) {
    // THE PASS OF AN INTERNAL CALL COMES FIRST AND ALONE (#4197): a tool of a
    // connected AI app calling /api/v1. Not good for exactly this request means
    // 401, never a look at a token or cookie next to it. Who it is and what they
    // may do is read now, not taken from the moment the pass was issued.
    if (carriesInternalPass(req)) {
      const pass = takeInternalPass(req);
      const access = pass && accessOfToken(db.get(), pass.tokenHash);
      if (!access || access.connectionId !== pass.connectionId) return sendNotAuthenticated(res);
      actAsConnection(db.get(), req, access, scopesForPass(pass, access.scopes));
      return next();
    }

    const apiToken = authenticateApiToken(req);
    if (apiToken) {
      req.authMethod = 'api_token';
      req.authUserId = apiToken.effective_subject_user_id ?? apiToken.subject_user_id ?? apiToken.created_by;
      // EIN ADMIN IST AUF DEM GERAET EIN MITGLIED. Hier und nicht in
      // `requireAdmin`, weil `isAdminRequest()` und `authRole` an rund hundert
      // Stellen gefragt werden, auch fuer Leseregeln: eine Stelle, die alle haelt.
      // Ein verlorenes Telefon erreicht so keine Haushaltsverwaltung. Spaetere
      // Admin-Funktionen in der App oeffnen das mit erneuter Anmeldung, nicht hier.
      req.authDeviceId = apiToken.kind === 'device' ? apiToken.id : null;
      // The marker every later role question of this request reads (#4174); the
      // role alone is not enough, requestAsOfNow() re-reads it from `users`.
      req.authActsAsMember = apiToken.kind === 'device';
      req.authRole = apiToken.kind === 'device' ? 'member' : apiToken.role;
      // null = kein Scoping (voller rollenbasierter Zugriff, Legacy-Token).
      req.authScopes = parseScopes(apiToken.scopes);
      applyRoleModuleAccess(req);
      return next();
    }

    // DER ERSTE BROWSER-PFAD MIT SCOPES (#1208). Er steht VOR dem Sitzungszweig,
    // damit ein Tablett, auf dem jemand versehentlich auch eine Sitzung
    // hinterlassen hat, trotzdem als Display laeuft - die engere Berechtigung
    // gewinnt, nie die weitere.
    //
    // Die Scopes sind die feste Liste aus dem Dienst, nicht etwas Gespeichertes:
    // was ein Display darf, ist eine Produktentscheidung und kein Feld, das ein
    // Administrator aufbohren kann. Alles Weitere erbt es damit unveraendert von
    // der Token-Maschinerie - das globale Scope-Gate, das Modul-Gate und die
    // Sichtbarkeitsregel sehen ein Display wie ein gescoptes Token.
    const displayToken = displayTokenFromRequest(req);
    if (displayToken) {
      const conn = db.get();
      const device = authenticateDisplayDevice(conn, displayToken) as DisplayDevice | null;
      if (device) {
        req.authMethod = 'display';
        req.authUserId = device.userId;
        req.authRole = 'member';
        req.authScopes = [...DISPLAY_SCOPES];
        req.displayDeviceId = device.deviceId;
        req.displayShowsScreensaver = device.showScreensaver === true;
        req.displayDeviceSettings = device.deviceSettings;
        // DIE OFFLINE-FRIST RUECKT MIT JEDEM KONTAKT VOR (Folge von #2293). Der
        // Service Worker legt sie neben die gecachten Listen; `/auth/me` nennt
        // denselben Wert als `sessionExpiresAt`. Begruendung und Dauer bei
        // `DISPLAY_OFFLINE_GRACE_MS`.
        req.displayOfflineExpiresAt = displayOfflineExpiresAt();
        res.set(OFFLINE_EXPIRES_HEADER, String(req.displayOfflineExpiresAt));
        // DAS COOKIE WIRD NACHDATIERT, ABER NICHT BEI JEDEM ZUGRIFF. Browser
        // kappen die Lebensdauer persistenter Cookies (Chromium: 400 Tage), eine
        // einmal geschriebene Jahreszahl haelt also nicht, was sie sagt - ein
        // Tablett an der Wand waere irgendwann von selbst leer, ohne dass jemand
        // etwas widerrufen haette. Warum trotzdem gedrosselt: das Credential
        // steht im Klartext im Set-Cookie-Kopf, und an jede Antwort geheftet
        // landet es in jedem Proxy-Log, das Antwortkoepfe mitschreibt. Beide
        // Begruendungen samt Zahlen stehen bei `DISPLAY_COOKIE_MAX_AGE` und
        // `DISPLAY_COOKIE_REFRESH_AFTER_MS`.
        if (device.refreshCookie) {
          res.cookie(DISPLAY_COOKIE, displayToken, displayCookieOptions());
          // Erst JETZT ist die Frist verbraucht - hier geht das Cookie wirklich
          // hinaus. Der Riegel des Auth-Routers oben ruft dieselbe Pruefung und
          // wirft ihr Ergebnis weg; verbrauchte schon sie, bekaeme `/auth/me` nie
          // eine Auffrischung.
          markDisplayCookieRefreshed(conn, device.deviceId);
        }
        applyRoleModuleAccess(req);
        return next();
      }
      // Ein Credential, das es nicht mehr gibt, faellt NICHT auf die Sitzung
      // zurueck: ein widerrufenes Tablett soll leer bleiben, nicht heimlich als
      // die Person weiterlaufen, die es zuletzt eingerichtet hat.
      //
      // DAS COOKIE WIRD DABEI GELOESCHT, sonst ist das Geraet fuer immer
      // unbrauchbar: es ist httpOnly, also kommt kein Skript der Seite daran, und
      // dieser Zweig griffe bei JEDEM weiteren Request - auch nach einer
      // erfolgreichen Anmeldung als Mensch. Wer ein Tablett zurueckbaut, muesste
      // sonst die Websitedaten von Hand loeschen oder einen neuen Kopplungscode
      // holen. Der Request selbst bleibt abgewiesen; erst der naechste kommt ohne
      // das tote Cookie und wird normal behandelt.
      res.clearCookie(DISPLAY_COOKIE, displayCookieIdentity());
      return sendNotAuthenticated(res);
    }

    // EINE SITZUNG EINES EHEMALIGEN GILT NICHT, AUCH WENN SIE NOCH DASTEHT (#1381).
    // Das Deaktivieren loescht die Sitzungen des Kontos in seiner Transaktion.
    // Eine Zeile kann trotzdem dastehen: aus einer Sicherung, oder weil eine
    // Anmeldung in diesem Moment noch lief. Sie zeigte auf ein Konto, das es
    // noch gibt - und waere bis zu ihrem Ablauf ein Zugang. Deshalb die eine
    // Abfrage je Request, auf dem Primaerschluessel.
    //
    // A DELETED ACCOUNT'S SESSION DOES NOT COUNT EITHER. The question is "is this
    // account active", not "is it deactivated": an account that does not exist
    // is not active.
    //
    // THE ROLE COMES FROM `users`, NOT FROM THE SESSION (#2611). A demotion
    // rewrites the session rows that exist at that moment
    // (`updateUserRoleSessions`), but a row can still carry `role: 'admin'`
    // afterwards: a login whose `await verifyPassword` spans the demotion writes
    // the role of the user row it loaded before, and `POST /auth/oidc/link/start`
    // saves the whole session back after its own `await`. So the one lookup per request, on the primary key, returns the
    // role as well - the same query as the active-account check, not a second
    // one. `req.authRole` stays the one address every role check reads;
    // `req.session.role` is still written, but no permission decision reads it.
    const sessionAccount = req.session && req.session.userId
      ? db.get().prepare(`SELECT u.role FROM users u WHERE u.id = ? AND ${activeAccountSql('u')}`).get(req.session.userId)
      : null;
    if (req.session && req.session.userId && !sessionAccount) {
      return sendNotAuthenticated(res);
    }

    if (sessionAccount) {
      req.authMethod = 'session';
      req.authUserId = req.session.userId;
      req.authRole = sessionAccount.role;
      // Interaktive Sessions kennen kein Token-Scoping.
      req.authScopes = null;
      refreshSessionCookieIfDue(req, res);
      applyRoleModuleAccess(req);
      return next();
    }
    sendNotAuthenticated(res);
  }

  /**
   * Prüft ob der authentifizierte User Admin-Rolle hat.
   */

  /**
   * Datiert das Session-Cookie nach - gedrosselt, wie beim Wandtablett (#1356).
   *
   * DIE SITZUNG GLEITET: sie endet nach `SESSION_MAX_AGE_MS` ohne Benutzung,
   * nicht so lange nach der Anmeldung. Der Store verlaengert sich ohnehin bei
   * jedem Request (`touch`); das Cookie im Browser tat es nie, weil
   * express-session ohne `rolling` bei unveraenderter Sitzung kein `Set-Cookie`
   * schickt. Deshalb stellt diese Funktion das Cookie hoechstens alle zwoelf
   * Stunden SELBST neu aus.
   *
   * `req.session` WIRD DABEI NICHT VERAENDERT, und das ist der Kern (Review zu
   * #1407). Eine veraenderte Sitzung nimmt am Ende des Requests `store.set()`,
   * und das schreibt den Stand vom Anfang des Requests zurueck: eine Rolle, die
   * inzwischen gewechselt hat, kaeme wieder. Hier laufen nur
   * `UPDATE ... WHERE sid = ?` auf den Ablauf - eine geloeschte Zeile bleibt weg. `req.session.cookie` darf sich aendern: express-session nimmt das
   * Cookie aus seiner Aenderungspruefung heraus, der Request bleibt auf `touch()`.
   *
   * DER WERT IST DERSELBE SIGNIERTE, DEN DER BROWSER GESCHICKT HAT - wie bei der
   * oikos.sid-Uebernahme in `sessionMiddleware`. Neu signiert wird nichts, und
   * gehoert der Wert nicht zu `req.sessionID`, wird nichts gesetzt.
   *
   * DIE FRIST STEHT IM ABLAUF, DEN DER STORE SPEICHERT. `sess.cookie.expires` ist
   * der Ablauf, den der Browser zuletzt bekommen hat: beim Login, bei jedem
   * Speichern einer veraenderten Sitzung und hier per `extendCookie`. Faellig ist
   * die Auffrischung, wenn davon weniger als 90 Tage minus zwoelf Stunden
   * uebrig sind. Eine Sitzung von vor #1356 (alte Woche) ist das sofort.
   *
   * NUR HIER, NICHT IN DER SESSION-MIDDLEWARE: die haengt vor den statischen
   * Dateien, eine Auffrischung dort schriebe die Session-ID in oeffentlich
   * cachebare Asset-Antworten (Begruendung bei `SESSION_COOKIE_REFRESH_AFTER_MS`).
   *
   * DIE LAUFZEIT IM SPEICHER WIRD MITGESETZT, weil express-session am Ende
   * `touch()` ruft und auf `originalMaxAge` zuruecksetzt; eine Sitzung mit der
   * alten Woche schriebe sonst `expired_at` wieder auf sieben Tage.
   */
  function refreshSessionCookieIfDue(req: any, res: any) {
    // Waehrend eines Restores nicht nachdatieren (#1431): der Store nimmt nichts
    // an, und ein neues Cookie ohne passende Zeile liefe auseinander. Der
    // naechste Request danach holt es nach.
    if (db.isRestoreRunning()) return;
    const cookie = req.session.cookie;
    // Ohne Cookie-Objekt ist es keine express-session (Routentests haengen ein
    // nacktes `{ userId, role }` an) - es gibt nichts nachzudatieren.
    if (!cookie) return;
    const now = Date.now();
    const expiresAt = cookie.expires instanceof Date ? cookie.expires.getTime() : null;
    if (!sessionCookieRefreshDue(expiresAt, now)) return;
    const value = signedSessionCookieValue(req);
    if (!value) return;
    res.cookie(SESSION_COOKIE, value, {
      ...sessionCookieOptions(),
      encode: (v: string) => v, // Wert ist bereits signiert und kodiert
    });
    cookie.maxAge = SESSION_MAX_AGE_MS;
    cookie.originalMaxAge = SESSION_MAX_AGE_MS;
    sessionStore.extendCookie(req.sessionID, now + SESSION_MAX_AGE_MS);
  }

  return { requireAuth, refreshSessionCookieIfDue };
}

/**
 * Der rohe, signierte `yuvomi.sid`-Wert aus dem Request - nur, wenn er zu
 * `req.sessionID` gehoert. Erster Treffer, wie `cookie.parse` in express-session.
 */
function signedSessionCookieValue(req: any) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)yuvomi\.sid=([^;]+)/);
  if (!match) return null;
  let decoded;
  try { decoded = decodeURIComponent(match[1]); } catch { return null; }
  return decoded.startsWith(`s:${req.sessionID}.`) ? match[1] : null;
}

/**
 * Richtet eine neue Session nach erfolgter Authentifizierung ein.
 * Wird von POST /login und GET /oidc/callback geteilt.
 */
export function setupAuthSession(req: any, res: any, user: { id: number, role: string }, mfaVerified: boolean = false): Promise<void> {
  return new Promise((resolve, reject) => {
    // Letzte Linie, nicht die Pruefung selbst: jeder Weg hierher fragt
    // `canSignIn` schon vorher und antwortet mit seinem eigenen Grund. Kommt
    // trotzdem ein Konto an, das sich nicht anmelden darf, hat ein Weg die Regel
    // vergessen - dann entsteht keine Sitzung, und der Fehler faellt auf.
    if (!canSignIn(db.get(), user.id)) {
      log.error('Session refused: this account cannot sign in', { userId: user.id });
      return reject(new Error('This account cannot sign in.'));
    }
    req.session.regenerate((err: unknown) => {
      if (err) return reject(err);
      req.session.userId    = user.id;
      req.session.authenticatedAt = Date.now();
      if (mfaVerified) req.session.mfaVerifiedAt = req.session.authenticatedAt;
      req.session.role      = user.role;
      req.session.csrfToken = generateToken();
      res.cookie('csrf-token', req.session.csrfToken, {
        httpOnly: false,
        sameSite: 'lax',
        secure: process.env.SESSION_SECURE === 'true',
        maxAge: SESSION_MAX_AGE_MS,
      });
      resolve();
    });
  });
}

/** Which password a waiting sign-in was made with, without keeping its hash in the session. */
export function passwordProof(passwordHash: string) {
  return crypto.createHash('sha256').update(String(passwordHash)).digest('hex');
}

/**
 * The first step of a sign-in is done, the second factor is still missing. Every
 * way in (password, passkey, SSO) goes through here: a session of its own, so
 * nothing of an earlier sign-in in this browser stays next to it, and the
 * password hash of that moment, so a new password ends the waiting too
 * (`consumePendingTwoFactor`).
 */
export async function beginPendingTwoFactor(req: any, user: { id: number, password_hash: string }) {
  await new Promise<void>((resolve, reject) => req.session.regenerate(
    (error: unknown) => (error ? reject(error) : resolve()),
  ));
  req.session.pendingTwoFactor = {
    userId: user.id, expiresAt: Date.now() + TWO_FACTOR_WINDOW_MS, proof: passwordProof(user.password_hash),
  };
}

/**
 * A sign-in the browser was sent to by another page is refused. The app sends
 * JSON, which another page cannot send without asking first; a form it can.
 * Browsers name the origin with every form post, so a client without these
 * headers (a script, a packaged installer) keeps sending what it sends.
 */
export function refuseFormFromPage(req: any, res: any, next: () => void) {
  if (!req.is('json') && (req.get('Origin') || req.get('Sec-Fetch-Site'))) {
    return res.status(403).json({ error: 'A browser signs in with JSON only.', code: 403, reason: 'json_required' });
  }
  next();
}

/**
 * Die Antwort auf eine geglueckte Anmeldung. Steht einmal, weil sie an zwei
 * Stellen faellig wird: beim Login ohne zweiten Faktor und nach dessen
 * Pruefung. Zwei Kopien waeren zwei Gelegenheiten, ein Feld zu vergessen.
 */
export function loginPayload(req: any, user: LoginUser) {
  return {
    user: {
      id:           user.id,
      username:     user.username,
      display_name: user.display_name,
      avatar_color: user.avatar_color,
      avatar_data:  user.avatar_data,
      role:         user.role,
      family_role:  user.family_role,
      access_scope: db.get().prepare(`SELECT ${accessScopeSql('u')} AS access_scope FROM users u WHERE u.id = ?`).get(user.id).access_scope,
      // Auch hier, aus demselben Grund wie householdSize unten: der Router
      // fragt nach dem Login nicht extra /me, bevor die Uebersicht rendert.
      onboarding_pending: user.onboarding_version < CURRENT_ONBOARDING_VERSION,
      // Und aus demselben Grund die Changelog-Merker (#496): ohne sie kaeme
      // der Router mit einem Konto ohne Merker in die Uebersicht, haelte den
      // ersten Blick fuer den allerersten und liesse die "Neu bei dir"-Liste
      // beim Anmelden weg. Genau das ist beim Bauen passiert, obwohl der
      // Kommentar darueber davor warnt.
      changelog_seen: {
        version: user.changelog_seen_version ?? null,
        latest: user.changelog_seen_latest ?? null,
      },
    },
    permissions: clientPermissions(db.get(), user),
    // Auch hier, nicht nur an /me: nach dem Login navigiert der Router
    // direkt weiter, ohne /me noch einmal zu fragen. Ohne diese Zeile
    // stuende ein Solo-Haushalt bis zum naechsten Kaltstart wieder voller
    // Familienfelder.
    householdSize: householdSize(db.get()),
    initialsRoster: initialsRoster(db.get(), user.id),
    othersCanRead: othersCanRead(db.get(), user.id),
    csrfToken: req.session.csrfToken,
  };
}

/**
 * POST /setup nur, solange es kein Konto gibt. Danach antwortet die Route
 * unabhaengig vom Rumpf wie vorher: in production 404 (eine eingerichtete
 * Instanz verraet die Route nicht), sonst 403 `setup_completed`. Die
 * Transaktion im Handler zaehlt noch einmal (zwei gleichzeitige Einrichtungen).
 */
export function requireSetupOpen(_req: unknown, res: any, next: () => void) {
  const { count } = db.get().prepare('SELECT COUNT(*) as count FROM users').get();
  if (count > 0) {
    if (process.env.NODE_ENV === 'production') {
      return res.status(404).json({ error: 'Not found.', code: 404 });
    }
    return res.status(403).json({ error: 'Setup has already been completed.', code: 403, reason: 'setup_completed' });
  }
  next();
}

// Die Absagen der Nur-Sitzung-Middlewares, je Route ein Satz. Als Literale mit
// ihrem Grund (test:api liest Satz und `reason` zusammen).
const SIGN_IN_SESSION_REFUSALS = {
  device: { error: 'A signed-in device can only be added from a sign-in.', code: 403, reason: 'session_required' },
  pairing: { error: 'A pairing code can only be created from a sign-in.', code: 403, reason: 'session_required' },
};
const BROWSER_SESSION_REFUSALS = {
  signInChanges: { error: 'Only a signed-in browser session can read sign-in changes.', code: 403, reason: 'browser_session_required' },
  logoutOthers: { error: 'Only a signed-in browser session can sign out other sessions.', code: 403, reason: 'browser_session_required' },
  createApiToken: { error: 'Only a signed-in browser session can create API tokens.', code: 403, reason: 'browser_session_required' },
  linkSso: { error: 'Only a signed-in browser session can link an SSO account.', code: 403, reason: 'browser_session_required' },
  twoFactorSetup: { error: 'Only a signed-in browser session can set up two-factor authentication.', code: 403, reason: 'browser_session_required' },
  signOutMember: { error: 'Only a signed-in browser session can sign out a member.', code: 403, reason: 'browser_session_required' },
  aiConnections: { error: 'Only a signed-in browser session can manage AI app connections.', code: 403, reason: 'browser_session_required' },
};

/**
 * Nur aus einer Anmeldung (Browser oder App), nicht mit einem API-Token: ein
 * Geraet und ein Kopplungscode entstehen nur dort, wo Rate-Limit, zweiter
 * Faktor und `canSignIn` schon gelaufen sind.
 */
export function requireSignInSession(route: keyof typeof SIGN_IN_SESSION_REFUSALS) {
  return function requireSignInSessionMiddleware(req: any, res: any, next: () => void) {
    if (req.authMethod !== 'session') return res.status(403).json(SIGN_IN_SESSION_REFUSALS[route]);
    next();
  };
}

/**
 * Nur aus einer Browser-Sitzung: ein API-Token oder ein Wandtablett hat keine
 * "aktuelle" Sitzung, die es ausnehmen koennte.
 */
export function requireBrowserSession(route: keyof typeof BROWSER_SESSION_REFUSALS) {
  return function requireBrowserSessionMiddleware(req: any, res: any, next: () => void) {
    if (req.authMethod !== 'session' || !req.sessionID) return res.status(403).json(BROWSER_SESSION_REFUSALS[route]);
    next();
  };
}

/**
 * Der Ablauf, bis zu dem der Service Worker den Offline-Stand dieses Geraets
 * halten darf: fuer eine Anmeldesitzung der Ablauf ihres Cookies, fuer ein
 * Display seine gleitende Frist, sonst keiner (`null`, fail-closed).
 */
export function sessionExpiresAtFor(req: any): number | null {
  if (req.authMethod === 'display') {
    return Number.isFinite(req.displayOfflineExpiresAt) ? req.displayOfflineExpiresAt : null;
  }
  if (req.authMethod === 'session' && req.session.cookie?.expires instanceof Date) {
    return req.session.cookie.expires.getTime();
  }
  return null;
}
