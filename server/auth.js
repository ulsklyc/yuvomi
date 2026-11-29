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
  activeAccountSql, isActiveAccount, isHouseholdMember, memberOrderSql,
} from './services/household-members.js';
import { RemovalRefused, removeUser } from './services/user-removal.js';
import { isDisplayAccount } from './services/display-accounts.js';
import { syncFastingRemindersForUser } from './services/fasting-reminders.js';
import { revokePaymentTasksForUsers } from './services/payment-task-audience.js';
import {
  isSsoOnlyAccount,
  OIDC_PASSWORD_SENTINEL,
  ssoProvider,
} from './services/oidc.js';
import { passwordResetService as defaultResetService } from './services/password-reset.js';
import { inviteService as defaultInviteService } from './services/invites.js';
import { hashPassword, normalizePassword, verifyPassword } from './utils/password.js';
import { emailMatchKey } from './utils/email-match.js';
import {
  clientPermissions,
  applyChildStartPermissions,
  userForRequest,
} from './authorize/index.ts';
import { isAdminRequest, requireAdmin } from './middleware/require-admin.js';
import { gateRefusalNow } from './middleware/gate-now.js';
import { EMAIL_IN_USE_MESSAGE, emailsTakenByOtherAccounts, storedAccountEmails } from './services/contact-identity.js';
import { validateRequest } from './api/validate-request.ts';
import { DISPLAY_NAME_MAX, LATEST_MAX } from './services/auth-fields.js';
import {
  assertSessionSecret, createExpressSession, createSessionMiddleware, createSessionStore,
  LEGACY_SESSION_COOKIE, SESSION_COOKIE,
} from './auth/session.ts';
import { createAuthLimiters } from './auth/limits.ts';
import {
  adminUserRow, assertAdminWouldRemain, assertSsoAdminWouldRemain, assertSsoOnlyAllowed, avatarColors,
  CURRENT_ONBOARDING_VERSION, hasSplitExpenseGuests, homeAssistantProviderKey, householdSize, initialsRoster,
  invalidateUserSessions, isPasswordLoginEnabled, normalizeAvatarData, othersCanRead,
  publicUser, refuseSsoOnly, syncFamilyMemberArtifacts, updateUserRoleSessions, USER_PUBLIC_COLUMNS,
  validateMemberProfileFields,
} from './auth/users-shared.ts';
import { findOrCreateOidcUser, linkOidcAccount, unlinkOidcAccount } from './auth/oidc-accounts.ts';
import { createRequireAuth, deviceRouteGate, sessionExpiresAtFor } from './auth/require-auth.ts';
import { buildLoginRoute, buildLogoutRoutes, buildSetupRoute } from './auth/routes/login.ts';
import { createResetRoutes } from './auth/routes/reset.ts';
import { createInviteRoutes } from './auth/routes/invites.ts';
import { buildOidcRoutes } from './auth/routes/oidc.ts';
import { buildPasskeyRoutes } from './auth/routes/passkeys.ts';
import { buildTwoFactorRoutes } from './auth/routes/two-factor.ts';
import { buildDeviceRoutes } from './auth/routes/devices.ts';
import { buildApiTokenRoutes } from './auth/routes/api-tokens.ts';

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

buildPasskeyRoutes(router, { requireAuth, loginLimiter, passkeyOptionsLimiter });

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

buildTwoFactorRoutes(router, { requireAuth, twoFactorLimiter });

buildDeviceRoutes(router, { requireAuth, devicePairingLimiter, sessionRevokeLimiter });

/**
 * GET /api/v1/auth/users
 * Listet alle Familienmitglieder (für Zuweisung in Kalender, Tasks etc.).
 * Response: { data: User[] }
 */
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

buildApiTokenRoutes(router, { requireAuth });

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
