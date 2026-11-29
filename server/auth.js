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
import { refuseWhileRestoring } from './middleware/restore-gate.js';
import { runExternalJob } from './utils/restore-state.js';
import { SESSION_MAX_AGE_MS, sessionCookieRefreshDue } from './utils/session-lifetime.js';
import { createLogger } from './logger.js';
import { memberEmail } from './services/member-email.js';
import { GravatarError, fetchGravatar, gravatarEnabled, gravatarHost } from './services/gravatar.js';
import {
  accessScopeSql, activeAccountSql, isActiveAccount, isHouseholdMember, memberOrderSql,
} from './services/household-members.js';
import { RemovalRefused, removeUser } from './services/user-removal.js';
import {
  DISPLAY_COOKIE, DISPLAY_SCOPES, authenticateDisplayDevice, displayCookieIdentity, displayCookieOptions,
  displayMayRead, displayOfflineExpiresAt, displayTokenFromRequest, isDisplayAccount,
  markDisplayCookieRefreshed, OFFLINE_EXPIRES_HEADER,
} from './services/display-accounts.js';
import {
  devicePairingLink, endDevicePairingCodes, isInstanceOrigin, issueDevicePairingCode, spendDevicePairingCode,
} from './services/device-pairing.js';
import { qrToDataUrl } from './utils/qrcode.js';
import { syncFastingRemindersForUser } from './services/fasting-reminders.js';
import { revokePaymentTasksForUsers } from './services/payment-task-audience.js';
import * as oidcClient from 'openid-client';
import {
  isOidcEnabled,
  isSsoOnlyAccount,
  OIDC_PASSWORD_SENTINEL,
  getConfig as getOidcConfig,
  exchangeAuthorizationCode,
  describeOidcError,
  ssoProvider,
} from './services/oidc.js';
import {
  buildHomeAssistantAuthorizationUrl,
  completeHomeAssistantLogin,
  HOMEASSISTANT_PROVIDER_KEY,
} from './services/homeassistant-auth.js';
import { emailService as defaultEmailService } from './services/email.js';
import { passwordResetService as defaultResetService } from './services/password-reset.js';
import { inviteService as defaultInviteService } from './services/invites.js';
import { parseScopes, serializeScopes, normalizeScopes } from './scopes.js';
import { hashPassword, normalizePassword, verifyPassword } from './utils/password.js';
import { getSupportedLocales, isSupportedLocale, resolveHouseholdLocale } from './utils/i18n.js';
import { isValidTimeZone } from './utils/timezone.js';
import { accountIdsByEmail, emailMatchKey } from './utils/email-match.js';
import {
  clientPermissions,
  invitePresetPermissions, writeSubjectPermissions,
  applyChildStartPermissions, INVITE_PRESET_DEFAULT,
  userForRequest,
} from './authorize/index.ts';
import { isAdminRequest, requireAdmin, sendNotAuthenticated } from './middleware/require-admin.js';
import { assertGatesNow, gateRefusalNow, RefusedNowError } from './middleware/gate-now.js';
import { resolveRequestModuleAccess } from './authorize/index.ts';
import { EMAIL_IN_USE_MESSAGE, emailsTakenByOtherAccounts, storedAccountEmails } from './services/contact-identity.js';
import * as twoFactor from './services/two-factor.js';
import { isSplitGuestAccount, splitGuestMayReach } from './split-guest-scope.js';
import { validateRequest } from './api/validate-request.ts';
import {
  API_TOKEN_NAME_MAX, CODE_MAX, DEVICE_ID_PATTERN, DEVICE_NAME_MAX, DEVICE_PLATFORM_PATTERN, DISPLAY_NAME_MAX,
  LATEST_MAX,
} from './services/auth-fields.js';
import * as passkeys from './services/passkeys.js';
import { listSignInChanges, recordSignInChange, sendSignInChangePush } from './services/sign-in-changes.js';
import {
  assertSessionSecret, createExpressSession, createSessionMiddleware, createSessionStore,
  LEGACY_SESSION_COOKIE, SESSION_COOKIE, sessionCookieOptions,
} from './auth/session.ts';
import { createAuthLimiters, TWO_FACTOR_WINDOW_MS } from './auth/limits.ts';
import {
  API_TOKEN_PREFIX, apiTokenUsableSql, authenticateApiToken, deviceMayUseAuthRoute,
  hashApiToken, publicApiToken, requestCandidateUserIds, requestHasDeviceCredential, requestTokenScopes,
} from './auth/tokens.ts';
import {
  adminUserRow, assertAdminWouldRemain, assertSsoAdminWouldRemain, assertSsoOnlyAllowed, avatarColors, canSignIn,
  CURRENT_ONBOARDING_VERSION, hasSplitExpenseGuests, homeAssistantProviderKey, householdSize, initialsRoster,
  invalidateUserSessions, isPasswordLoginEnabled, isSplitExpenseGuest, normalizeAvatarData, othersCanRead,
  publicUser, refuseSsoOnly, syncFamilyMemberArtifacts, updateUserRoleSessions, USER_PUBLIC_COLUMNS,
  validateMemberProfileFields,
} from './auth/users-shared.ts';
import { findOrCreateOidcUser, linkOidcAccount, unlinkOidcAccount } from './auth/oidc-accounts.ts';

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
router.use((req, res, next) => {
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
    let device = null;
    try { device = authenticateDisplayDevice(displayToken); } catch { device = null; }
    // `GET /auth/me` ist die eine Ausnahme, und sie ist keine Grosszuegigkeit,
    // sondern die Voraussetzung dafuer, dass die App auf dem Tablett ueberhaupt
    // startet: der Auth-Guard in public/router.js fragt sie als erstes und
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
});

// --------------------------------------------------------
// Auth-Guard Middleware
// --------------------------------------------------------

function applyRoleModuleAccess(req) {
  // The role- and member-based module rights (#467). The resolution lives in
  // server/authorize/actor.ts since phase 2 (B1), next to the actor it feeds;
  // `req.sessionModuleAccess` stays the field every gate reads.
  // `db.get()` cannot throw here: every branch of requireAuth has just read
  // through it in the same tick.
  req.sessionModuleAccess = resolveRequestModuleAccess(db.get(), req);
}

/**
 * Prüft ob der Request authentifiziert ist.
 * Schützt alle API-Routen außer /auth/login.
 */
function requireAuth(req, res, next) {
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
    const device = authenticateDisplayDevice(displayToken);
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
        markDisplayCookieRefreshed(device.deviceId);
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
  // Ein Request, der in diesem Moment noch lief und seine Sitzung veraendert
  // hat, schreibt sie am Ende aber per `INSERT OR REPLACE` zurueck (siehe
  // `refreshSessionCookieIfDue`). Bei einem geloeschten Konto zeigt so eine
  // Zeile ins Leere; bei einem deaktivierten zeigte sie auf ein Konto, das es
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
  // saves the whole session back via `INSERT OR REPLACE` after its own
  // `await`. So the one lookup per request, on the primary key, returns the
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
 * und das ist ein `INSERT OR REPLACE`: wurde die Sitzung widerrufen, waehrend
 * dieser Request noch lief (Passwort-Reset, 2FA, `invalidateUserSessions`,
 * Kontoloeschung), legte es die geloeschte Zeile fuer 90 Tage neu an. Hier
 * laufen nur `UPDATE ... WHERE sid = ?` - auf eine geloeschte Zeile wirken sie
 * nicht. `req.session.cookie` darf sich aendern: express-session nimmt das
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
function refreshSessionCookieIfDue(req, res) {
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
    encode: (v) => v, // Wert ist bereits signiert und kodiert
  });
  cookie.maxAge = SESSION_MAX_AGE_MS;
  cookie.originalMaxAge = SESSION_MAX_AGE_MS;
  sessionStore.extendCookie(req.sessionID, now + SESSION_MAX_AGE_MS);
}

/**
 * Der rohe, signierte `yuvomi.sid`-Wert aus dem Request - nur, wenn er zu
 * `req.sessionID` gehoert. Erster Treffer, wie `cookie.parse` in express-session.
 */
function signedSessionCookieValue(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)yuvomi\.sid=([^;]+)/);
  if (!match) return null;
  let decoded;
  try { decoded = decodeURIComponent(match[1]); } catch { return null; }
  return decoded.startsWith(`s:${req.sessionID}.`) ? match[1] : null;
}

/**
 * Richtet eine neue Session nach erfolgter Authentifizierung ein.
 * Wird von POST /login und GET /oidc/callback geteilt.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{ id: number, role: string }} user
 * @returns {Promise<void>}
 */
function setupAuthSession(req, res, user, mfaVerified = false) {
  return new Promise((resolve, reject) => {
    // Letzte Linie, nicht die Pruefung selbst: jeder Weg hierher fragt
    // `canSignIn` schon vorher und antwortet mit seinem eigenen Grund. Kommt
    // trotzdem ein Konto an, das sich nicht anmelden darf, hat ein Weg die Regel
    // vergessen - dann entsteht keine Sitzung, und der Fehler faellt auf.
    if (!canSignIn(db.get(), user.id)) {
      log.error('Session refused: this account cannot sign in', { userId: user.id });
      return reject(new Error('This account cannot sign in.'));
    }
    req.session.regenerate((err) => {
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

/**
 * Die Antwort auf eine geglueckte Anmeldung. Steht einmal, weil sie an zwei
 * Stellen faellig wird: beim Login ohne zweiten Faktor und nach dessen
 * Pruefung. Zwei Kopien waeren zwei Gelegenheiten, ein Feld zu vergessen.
 *
 * @param {import('express').Request} req
 * @param {object} user Zeile aus `users`
 * @returns {object}
 */
function loginPayload(req, user) {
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

/**
 * POST /setup nur, solange es kein Konto gibt. Danach antwortet die Route
 * unabhaengig vom Rumpf wie vorher: in production 404 (eine eingerichtete
 * Instanz verraet die Route nicht), sonst 403 `setup_completed`. Die
 * Transaktion im Handler zaehlt noch einmal (zwei gleichzeitige Einrichtungen).
 * @param {unknown} _req @param {any} res @param {() => void} next
 */
function requireSetupOpen(_req, res, next) {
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
  signOutMember: { error: 'Only a signed-in browser session can sign out a member.', code: 403, reason: 'browser_session_required' },
};

/**
 * Nur aus einer Anmeldung (Browser oder App), nicht mit einem API-Token: ein
 * Geraet und ein Kopplungscode entstehen nur dort, wo Rate-Limit, zweiter
 * Faktor und `canSignIn` schon gelaufen sind.
 * @param {keyof typeof SIGN_IN_SESSION_REFUSALS} route
 */
function requireSignInSession(route) {
  /** @param {any} req @param {any} res @param {() => void} next */
  return function requireSignInSessionMiddleware(req, res, next) {
    if (req.authMethod !== 'session') return res.status(403).json(SIGN_IN_SESSION_REFUSALS[route]);
    next();
  };
}

/**
 * Nur aus einer Browser-Sitzung: ein API-Token oder ein Wandtablett hat keine
 * "aktuelle" Sitzung, die es ausnehmen koennte.
 * @param {keyof typeof BROWSER_SESSION_REFUSALS} route
 */
function requireBrowserSession(route) {
  /** @param {any} req @param {any} res @param {() => void} next */
  return function requireBrowserSessionMiddleware(req, res, next) {
    if (req.authMethod !== 'session' || !req.sessionID) return res.status(403).json(BROWSER_SESSION_REFUSALS[route]);
    next();
  };
}

/**
 * POST /api/v1/auth/login
 * Body: { username: string, password: string }
 * Response: { user: { id, username, display_name, avatar_color, role, family_role } }
 */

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
router.delete('/passkeys/:id', requireAuth, csrfMiddleware, validateRequest(), recentPasskeySession, passkeyOrigin, (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res, /** @type {(error:unknown)=>void} */ next) => {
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

router.post('/login', loginLimiter, validateRequest(), async (req, res) => {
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
    } catch (rehashErr) {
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
    req.session.pendingTwoFactor = { userId: user.id, expiresAt: Date.now() + TWO_FACTOR_WINDOW_MS };
    return res.json({
      twoFactorRequired: true,
      recoveryAvailable: twoFactor.getStatus(db.get(), user.id).recovery_remaining > 0,
    });
  }

  await setupAuthSession(req, res, user);
  res.json(loginPayload(req, user));
});

/**
 * Registriert die öffentlichen Forgot-/Reset-Routen auf dem gegebenen Router.
 * Dependency-Injection für Tests (DB, Email-Service, Reset-Service, baseUrl).
 */
export function buildResetRoutes(targetRouter, {
  database = null,
  emailService = defaultEmailService,
  resetService = defaultResetService,
  baseUrl = process.env.BASE_URL || '',
  limiter = passwordResetLimiter,
  defer = (fn) => setImmediate(fn),
  sendSignInChange = sendSignInChangePush,
} = {}) {
  const getDb = () => (database || db.get());

  function resolveUser(identifier) {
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
  function hasResettablePassword(userId) {
    const row = getDb().prepare('SELECT password_hash FROM users WHERE id = ?').get(userId);
    return !!row && !isSsoOnlyAccount(row.password_hash);
  }

  // Seit #944 fragt auch der Versand der Einkaufsliste danach. Beide gehen
  // durch dieselbe Funktion, damit "wie erreiche ich dieses Mitglied" genau
  // eine Antwort behaelt.
  const emailFor = (userId) => memberEmail(userId, { db: getDb() });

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
  async function sendResetLinkFor(identifier) {
    const userId = resolveUser(identifier);
    if (!userId) return undefined;
    const entry = resetMailChain.get(userId);
    if (entry?.waiting) return undefined;
    const state = { tail: null, waiting: !!entry };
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

  async function issueResetMail(userId) {
    // Anti-enumeration: die Antwort ist schon raus und fuer jeden Ausgang
    // gleich. Deshalb gehen auch die beiden Gruende aus #847 hier still durch -
    // ein eigener Statuscode fuer "dieses Konto hat kein Passwort" wuerde
    // verraten, welche Konten per SSO gefuehrt werden. Geprueft wird erst
    // hier, nach dem Warten auf einen vorigen Versand: der Zustand kann sich
    // in der Zwischenzeit geaendert haben.
    //
    // Und ein Ehemaliger bekommt keinen Link (#1381): ebenso still, aus
    // demselben Grund.
    if (!(isPasswordLoginEnabled(getDb()) || isSplitExpenseGuest(userId, getDb()))
        || !hasResettablePassword(userId)
        || !isActiveAccount(userId, { db: getDb() })
        || !emailService.isConfigured()) {
      return;
    }
    const to = emailFor(userId);
    // Reset links MUST use an explicitly configured, trusted origin.
    // Never derive it from the request Host header (password-reset
    // poisoning: a forged Host would point the victim's token at an
    // attacker-controlled domain).
    const origin = String(baseUrl || '').trim().replace(/\/$/, '');
    if (to && origin) {
      const { token } = resetService.createToken(userId);
      const link = `${origin}/reset-password?token=${token}`;
      await emailService.sendMail({
        to,
        subject: 'Reset your Yuvomi password',
        text: `Open this link to choose a new password (valid for 1 hour): ${link}`,
        html: `<p>Open this link to choose a new password (valid for 1 hour):</p>`
          + `<p><a href="${link}">${link}</a></p>`,
      }).catch((err) => log.error('Reset mail failed:', err.message));
    } else if (to && !origin) {
      log.warn('BASE_URL not configured; password-reset link not sent.');
    }
  }

  targetRouter.post('/forgot-password', limiter, validateRequest(), (req, res) => {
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
    } catch (err) {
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
  function accountAcceptsReset(userId) {
    return (isPasswordLoginEnabled(getDb()) || isSplitExpenseGuest(userId, getDb()))
      && hasResettablePassword(userId)
      && isActiveAccount(userId, { db: getDb() });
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
  targetRouter.post('/reset-password/check', limiter, validateRequest(), (req, res) => {
    const { token } = req.body || {};
    const userId = typeof token === 'string' && token ? resetService.verifyToken(token) : null;
    res.json({ data: { valid: !!userId && accountAcceptsReset(userId) } });
  });

  targetRouter.post('/reset-password', limiter, validateRequest(), async (req, res) => {
    const { token, password } = req.body || {};
    if (!token || !password) {
      return res.status(400).json({ error: 'Token and password are required.', code: 400 });
    }
    if (normalizePassword(password).length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 400 });
    }
    const userId = resetService.verifyToken(token);
    if (!userId) {
      return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
    }
    // Bewusst dieselbe Meldung wie ein ungueltiger Token: der Unterschied
    // ginge sonst an jemanden, der das Konto nicht besitzt.
    if (!accountAcceptsReset(userId)) {
      resetService.consumeToken(token);
      return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
    }
    const hash = await hashPassword(password);
    // Das Hashen war ein await: ein zweiter Antrag mit demselben Token oder ein
    // Admin kann dazwischen gelaufen sein (#2938). Erst hier, ohne await
    // dazwischen, gilt das Gepruefte: wer die Token-Zeile entfernt, setzt das
    // Passwort, jeder weitere bekommt die Antwort fuer einen ungueltigen Token.
    const database = getDb();
    const written = withTx(database, () => {
      if (!resetService.redeemToken(token)) return false;
      if (!accountAcceptsReset(userId)) return false;
      passkeys.revokeAll(database, userId);
      database.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
      recordSignInChange(database, userId, 'password_changed', req.get('User-Agent'));
      return true;
    });
    if (!written) {
      return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
    }
    // Best-effort: invalidate existing sessions for this user.
    try { invalidateUserSessions(userId, null, database); }
    catch { /* sessions table may not exist in tests */ }
    res.json({ data: { ok: true } });
    sendSignInChange(database, userId, 'password_changed', req.get('X-Push-Subscription-Fingerprint'));
  });
}

buildResetRoutes(router);

/**
 * Registriert die Einladungs-Routen auf dem gegebenen Router: drei Admin-Routen
 * (erzeugen, auflisten, widerrufen) und zwei öffentliche (Vorschau, Einlösen).
 * Dependency-Injection für Tests wie bei buildResetRoutes.
 *
 * Die öffentlichen Routen tragen bewusst kein CSRF, genau wie /forgot-password
 * und /reset-password: der Einladungstoken ist das Geheimnis.
 *
 * `database` und `inviteService` müssen auf derselben DB-Instanz sitzen - das
 * Einlösen markiert die Einladung innerhalb der User-Transaktion.
 */
export function buildInviteRoutes(targetRouter, {
  database = null,
  emailService = defaultEmailService,
  inviteService = defaultInviteService,
  baseUrl = process.env.BASE_URL || '',
  limiter = passwordResetLimiter,
} = {}) {
  const getDb = () => (database || db.get());

  // The schema of the operation holds `family_role` to FAMILY_ROLES and
  // `permission_preset` to INVITE_PRESETS (`enum`, #2810 group 12b): neither
  // is checked here again. They are the only rule for both - `invites` has no
  // CHECK on `family_role`, and a preset this route did not know would invite
  // with the full rights of the role (`invitePresetPermissions()` answers
  // null). test:validate-auth-admin binds both lists at the built document.
  targetRouter.post('/invites', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), async (req, res) => {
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
    if (username && getDb().prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      return res.status(409).json({ error: 'Username is already taken.', code: 409, reason: 'members_username_taken' });
    }

    // Aufgeloest gespeichert, nicht als Name der Vorlage: massgeblich ist,
    // was der Admin beim Einladen gesehen hat - auch wenn das Rollenprofil
    // sich bis zur Annahme aendert.
    const presetPermissions = invitePresetPermissions(preset);
    const { token } = inviteService.createInvite({
      email: email || null,
      username: username || null,
      displayName: displayName || null,
      role,
      familyRole,
      permissions: presetPermissions ? JSON.stringify(presetPermissions) : null,
      createdBy: req.authUserId,
    });
    // Die frisch angelegte Zeile ohne token_hash - gleiche Form wie GET /invites.
    const invite = inviteService.verifyToken(token);

    let emailSent = false;
    if (sendEmail) {
      // Hier formuliert der Server die Zieladresse, also gilt BASE_URL und
      // nicht der Host-Header. Den Link fürs Weitergeben von Hand baut das
      // Admin-UI dagegen selbst aus location.origin.
      const origin = String(baseUrl || '').trim().replace(/\/$/, '');
      if (!origin) {
        log.warn('BASE_URL not configured; invite mail not sent.');
      } else if (!emailService.isConfigured()) {
        log.warn('Email not configured; invite mail not sent.');
      } else {
        const link = `${origin}/join?token=${token}`;
        try {
          await emailService.sendMail({
            to: email,
            subject: 'You have been invited to Yuvomi',
            text: `Open this link to set up your account (valid for 7 days): ${link}`,
            html: '<p>Open this link to set up your account (valid for 7 days):</p>'
              + `<p><a href="${link}">${link}</a></p>`,
          });
          emailSent = true;
        } catch (mailErr) {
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

  targetRouter.get('/invites', requireAuth, requireAdmin, validateRequest(), (_req, res) => {
    res.json({ data: { invites: inviteService.listOpen() } });
  });

  // `idParam()` lets only decimal digits through, each a finite number: the
  // id is a number here without a check of its own.
  targetRouter.delete('/invites/:id', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req, res) => {
    if (inviteService.revoke(Number(req.params.id)) === 0) {
      return res.status(404).json({ error: 'Invite not found.', code: 404 });
    }
    res.json({ data: { ok: true } });
  });

  targetRouter.get('/invites/preview', limiter, validateRequest(), (req, res) => {
    const invite = inviteService.verifyToken(String(req.query.token || ''));
    if (!invite) return res.json({ data: { valid: false } });
    // WER EINLAEDT, STEHT AUF DER SEITE (Critique R24, G6-Zugang-P3-1): die
    // Seite sagte nur "Du wurdest zu Yuvomi eingeladen" - ohne Haushalt, ohne
    // Person. Der Anzeigename der einladenden Person ist alles, was der
    // Inhaber eines gueltigen Links dafuer braucht, und nichts darueber hinaus
    // (kein Benutzername, keine Rolle). Ein geloeschtes Konto nennt niemanden.
    const inviter = invite.created_by == null ? null
      : getDb().prepare('SELECT display_name FROM users WHERE id = ?').get(invite.created_by);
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
        password_required: isPasswordLoginEnabled(getDb()),
      },
    });
  });

  targetRouter.post('/invites/accept', limiter, validateRequest(), async (req, res) => {
    try {
      const { token, password } = req.body || {};
      if (!token) {
        return res.status(400).json({ error: 'Token and password are required.', code: 400 });
      }
      // Der Token wird VOR dem Passwort geprueft, seit nicht mehr jede
      // Einladung eines verlangt: er ist ohnehin das Geheimnis, und erst er
      // sagt, welche E-Mail-Adresse dieser Einladung anhaengt.
      const invite = inviteService.verifyToken(token);
      if (!invite) {
        return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
      }

      // Mit abgeschalteter Passwort-Anmeldung entstuende hier sonst ein Konto,
      // das seinen Zugang im selben Moment verliert (#847): der Eingeladene
      // vergibt ein Passwort, die Einladung ist verbraucht, und die Anmeldung
      // weist ihn ab. Stattdessen entsteht ein Konto ohne Passwort - die
      // Adresse der Einladung ist genau der Weg, auf dem die erste
      // SSO-Anmeldung es findet.
      const ssoOnly = !isPasswordLoginEnabled(getDb());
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
          return res.status(400).json({
            error: `${linkError} Ask for a new invitation.`,
            code: 400,
          });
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

      const ACCEPT_LOST = Symbol('accept_lost');
      try {
        withTx(getDb(), () => {
          const created = getDb().prepare(`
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
            writeSubjectPermissions(getDb(), 'user', newUserId, parsed);
          }
          // Kinder-Startrechte (R20) NACH der Vorlage: sie liest den Stand,
          // den Rollenprofil und Vorlage schon ergeben, und verschaerft nur.
          // Gilt auch bei der Vorlage 'role' - ein neues Kinderkonto startet
          // nie mit Budget, Fasten oder den Loehnen der Haushaltshilfe.
          applyChildStartPermissions(getDb(), {
            id: newUserId, role: invite.role, family_role: invite.family_role,
          });
          syncFamilyMemberArtifacts(getDb(), newUserId, {
            displayName,
            // Die eingeladene Adresse wird zur Kontaktadresse: ohne sie fände der
            // neue Nutzer den Weg über /forgot-password nicht.
            email: invite.email || undefined,
            actorUserId: newUserId,
          });
          // In derselben Transaktion: von zwei parallelen Einlösungen desselben
          // Tokens sieht nur eine changes === 1, die andere rollt zurück.
          if (inviteService.markAccepted(token, newUserId) === 0) throw ACCEPT_LOST;
        });
      } catch (txErr) {
        if (txErr === ACCEPT_LOST) {
          return res.status(400).json({ error: 'Invalid or expired token.', code: 400 });
        }
        throw txErr;
      }

      res.status(201).json({ data: { ok: true, username } });
    } catch (err) {
      if (err.message?.includes('UNIQUE constraint')) {
        return res.status(409).json({ error: 'Username is already taken.', code: 409 });
      }
      throw err;
    }
  });
}

buildInviteRoutes(router);

/**
 * POST /api/v1/auth/logout
 * Response: { ok: true }
 */
router.post('/logout', requireAuth, csrfMiddleware, validateRequest(), (req, res, /** @type {(err?: unknown) => void} */ next) => {
  if (req.authMethod === 'api_token') {
    return res.json({ ok: true });
  }
  // Am gemeinsamen Rechner bliebe der offene Kopplungscode sonst nach dem
  // Abmelden noch bis zu fuenf Minuten ein Weg in dieses Konto.
  endDevicePairingCodes(db.get(), req.authUserId);
  req.session.destroy((err) => {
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
router.post('/logout-others', requireAuth, csrfMiddleware, sessionRevokeLimiter, requireBrowserSession('logoutOthers'), validateRequest(), (req, res) => {
  const ended = invalidateUserSessions(req.authUserId, req.sessionID);
  res.json({ ok: true, ended });
});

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
router.get('/oidc/config', validateRequest(), (_req, res) => {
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
 */
/**
 * Legt state/nonce/PKCE in der Session ab und baut die Authorization-URL.
 * Geteilt von der Anmeldung und dem Verknüpfen (#832) - zwei Fassungen wären
 * zwei Gelegenheiten, einen der Schutzwerte zu vergessen.
 *
 * @param {object} extra  zusätzliche Session-Felder, z. B. { linkUserId }
 */
async function beginOidcFlow(req, config, extra = {}) {
  if (config.homeassistant) return beginHomeAssistantFlow(req, config, extra);

  const state         = oidcClient.randomState();
  const nonce         = oidcClient.randomNonce();
  const codeVerifier  = oidcClient.randomPKCECodeVerifier();
  const codeChallenge = await oidcClient.calculatePKCECodeChallenge(codeVerifier);

  // Der Wert, den die Authorize-Anfrage traegt, wird EINMAL gelesen und mit dem
  // Lauf festgehalten: der Code-Tausch muss ihn Zeichen fuer Zeichen
  // wiederholen (RFC 6749, 4.1.3) und leitet ihn deshalb nicht neu her (#1768).
  const redirectUri = process.env.OIDC_REDIRECT_URI;

  // Ein angemeldeter Lauf (Verknuepfen) speichert die GANZE Sitzung zurueck,
  // und `set()` ist ein INSERT OR REPLACE (#2626): wurde sie waehrend der
  // awaits widerrufen ("Auf anderen Geraeten abmelden", Passwortwechsel,
  // Deaktivieren), legte das Speichern die geloeschte Zeile neu an. Gefragt
  // wird im selben synchronen Schritt wie das Speichern; die Absage ist die
  // 401 von requireAuth, und die Sitzung bleibt unberuehrt (kein Speichern).
  if (/** @type {{ linkUserId?: number }} */ (extra).linkUserId) {
    const sessionNow = db.get()
      .prepare('SELECT 1 FROM sessions WHERE sid = ? AND expired_at > ?')
      .get(req.sessionID, Date.now());
    const refusedNow = sessionNow
      ? gateRefusalNow(db.get(), req)
      : (/** @type {any} */ r) => sendNotAuthenticated(r);
    if (refusedNow) throw new RefusedNowError(refusedNow);
  }

  req.session.oidc = { state, nonce, codeVerifier, redirectUri, ...extra };

  await new Promise((resolve, reject) =>
    req.session.save(err => (err ? reject(err) : resolve()))
  );

  return oidcClient.buildAuthorizationUrl(config, {
    redirect_uri:          redirectUri,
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
 * @param {any} req
 * @param {import('./services/homeassistant-auth.js').HomeAssistantConfig} config
 * @param {object} extra  zusaetzliche Session-Felder, z. B. { linkUserId }
 * @returns {Promise<string>}
 */
async function beginHomeAssistantFlow(req, config, extra = {}) {
  const state         = oidcClient.randomState();
  const codeVerifier  = oidcClient.randomPKCECodeVerifier();
  const codeChallenge = await oidcClient.calculatePKCECodeChallenge(codeVerifier);
  const redirectUri   = config.redirectUri;

  req.session.oidc = { state, codeVerifier, redirectUri, provider: 'homeassistant', ...extra };

  await /** @type {Promise<void>} */ (new Promise((resolve, reject) =>
    req.session.save((/** @type {unknown} */ err) => (err ? reject(err) : resolve()))
  ));

  return buildHomeAssistantAuthorizationUrl(config, { redirectUri, state, codeChallenge });
}

router.get('/oidc/start', refuseWhileRestoring, validateRequest(), async (req, res) => {
  try {
    const config = await getOidcConfig();
    if (!config) {
      return res.status(404).json({ error: 'OIDC is not configured.', code: 404 });
    }
    res.redirect(await beginOidcFlow(req, config));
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
router.get('/oidc/link', requireAuth, refuseWhileRestoring, validateRequest(), (req, res) => {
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
router.post('/oidc/link/start', requireAuth, csrfMiddleware, validateRequest(), async (req, res) => {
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
router.delete('/oidc/link', requireAuth, csrfMiddleware, validateRequest(), (req, res) => {
  const result = unlinkOidcAccount(db.get(), req.authUserId);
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
router.get('/oidc/callback', refuseWhileRestoring, validateRequest(), async (req, res) => {
  try {
    const config = await getOidcConfig();
    if (!config) return res.redirect('/login?error=oidc_not_configured');

    // Einmalig konsumieren — verhindert Wiederverwendung von state/nonce/verifier
    const stored = req.session.oidc;
    delete req.session.oidc;

    if (!stored?.state) {
      log.warn('OIDC callback: kein Session-State (abgelaufen oder nicht initiiert)');
      return res.redirect('/login?error=oidc_state_mismatch');
    }

    // Ein Lauf ohne festgehaltene Redirect-URI (vor dem Update begonnen) wird
    // abgewiesen statt mit einem neu hergeleiteten Wert getauscht: der Anbieter
    // vergleicht mit dem Wert der Authorize-Anfrage, und raten hiesse, genau
    // den Fehler aus #1768 zu wiederholen. Ein zweiter Klick startet neu.
    if (typeof stored.redirectUri !== 'string' || !stored.redirectUri) {
      log.warn('OIDC callback: Session-State ohne redirect_uri (vor dem Update begonnen)');
      return res.redirect('/login?error=oidc_state_mismatch');
    }

    const queryStart = req.originalUrl.indexOf('?');
    const query = queryStart === -1 ? '' : req.originalUrl.slice(queryStart);

    // Ein Lauf, der bei der einen Quelle begann, endet nicht bei der anderen
    // (Konfiguration zwischen Start und Rueckweg geaendert).
    if ((stored.provider === 'homeassistant') !== ('homeassistant' in config)) {
      log.warn('OIDC callback: Lauf mit einer anderen SSO-Quelle begonnen');
      return res.redirect('/login?error=oidc_state_mismatch');
    }

    /** @type {{sub: string, [claim: string]: any}|undefined} */
    let claims;
    /** @type {Record<string, any>|undefined} */
    let userinfo;
    if ('homeassistant' in config) {
      // Home Assistant: state pruefen, Code tauschen, Benutzer ueber die
      // WebSocket-API erfragen, Token widerrufen (services/homeassistant-auth.js).
      try {
        claims = await completeHomeAssistantLogin(config, new URLSearchParams(query), stored, log);
      } catch (err) {
        if (/** @type {{code?: unknown}} */ (err)?.code === 'state_mismatch') {
          log.warn('Home Assistant callback: state mismatch');
          return res.redirect('/login?error=oidc_state_mismatch');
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
        ? linkOidcAccount(db.get(), stored.linkUserId, { sub: claims.sub, iss: claims.iss })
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
    });

    // Kein Konto, und keins anlegen duerfen (#654). Der Grund steht im
    // Redirect, weil die Anmeldeseite sonst „SSO-Anmeldung fehlgeschlagen"
    // zeigt - und das ist hier schlicht falsch: die Anmeldung am IdP hat
    // funktioniert, es fehlt das Konto. Wer das liest, sucht den Fehler bei
    // seinem Passwort statt bei seinem Admin.
    if (!user) {
      log.warn(`OIDC signup blocked (OIDC_ALLOW_SIGNUP=false): sub=${claims.sub}`);
      return res.redirect('/login?error=oidc_signup_disabled');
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
      return res.redirect(`/login?error=${user.refused}`);
    }

    // Ein Konto der Haushaltshilfe meldet sich auch ueber SSO nicht an (#243).
    // Die Pruefung steht VOR dem zweiten Faktor: dahinter legte der Callback
    // erst einen Wartezustand an, und der Code oeffnete dann die Sitzung.
    if (!('id' in user) || !canSignIn(db.get(), user.id)) {
      log.warn(`OIDC sign-in blocked: account cannot sign in, userId=${user.id}`);
      return res.redirect('/login?error=oidc_sign_in_blocked');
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
      req.session.pendingTwoFactor = { userId: user.id, expiresAt: Date.now() + TWO_FACTOR_WINDOW_MS };
      return res.redirect('/login?two_factor=1');
    }

    await setupAuthSession(req, res, user);

    res.redirect('/');
  } catch (err) {
    log.error('OIDC callback error:', describeOidcError(err));
    res.redirect('/login?error=oidc_failed');
  }
});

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
router.post('/setup', loginLimiter, requireSetupOpen, validateRequest(), async (req, res) => {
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
  } catch (err) {
    if (err.message?.includes('UNIQUE constraint')) {
      return res.status(409).json({ error: 'Username is already taken.', code: 409 });
    }
    throw err;
  }
});

/**
 * Der Ablauf, bis zu dem der Service Worker den Offline-Stand dieses Geraets
 * halten darf: fuer eine Anmeldesitzung der Ablauf ihres Cookies, fuer ein
 * Display seine gleitende Frist, sonst keiner (`null`, fail-closed).
 */
function sessionExpiresAtFor(req) {
  if (req.authMethod === 'display') {
    return Number.isFinite(req.displayOfflineExpiresAt) ? req.displayOfflineExpiresAt : null;
  }
  if (req.authMethod === 'session' && req.session.cookie?.expires instanceof Date) {
    return req.session.cookie.expires.getTime();
  }
  return null;
}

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

router.get('/me/sign-in-changes', requireAuth, requireBrowserSession('signInChanges'), validateRequest(), (/** @type {PasskeyRequest} */ req, /** @type {PasskeyResponse} */ res) => {
  res.set('Cache-Control', 'no-store').json({ data: listSignInChanges(db.get(), req.authUserId) });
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

  res.json({ data: twoFactor.getStatus(database, req.authUserId) });
  sendSignInChangePush(database, req.authUserId, 'two_factor_disabled', req.get('X-Push-Subscription-Fingerprint'));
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
    const passwordChanged = !!newPasswordHash && !isSsoOnlyAccount(newPasswordHash);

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
      if (passwordChanged) recordSignInChange(database, userId, 'password_changed', req.get('User-Agent'));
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
    if (passwordChanged) {
      const fingerprint = userId === req.authUserId ? req.get('X-Push-Subscription-Fingerprint') : undefined;
      sendSignInChangePush(database, userId, 'password_changed', fingerprint);
    }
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
    recordSignInChange(database, req.authUserId, 'password_changed', req.get('User-Agent'));
    return true;
  });
  if (!written) return wrongPassword();

  res.json({ ok: true });
  sendSignInChangePush(database, req.authUserId, 'password_changed', req.get('X-Push-Subscription-Fingerprint'));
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
  hasSplitExpenseGuests, assertSsoOnlyAllowed,
};
