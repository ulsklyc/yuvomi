/**
 * Modul: Auth - Routen eigenes Konto
 * Zweck: `GET /me`, `POST /onboarding-seen`, `POST /changelog-seen`,
 *        `PATCH /me/profile`, `POST /me/avatar/gravatar` und
 *        `PATCH /me/password` des Auth-Routers. Ein Builder je
 *        zusammenhaengendem Block, an der bisherigen Stelle der Fassade
 *        aufgerufen. Ohne Modulzustand: `requireAuth` und der Gravatar-Limiter
 *        kommen aus der Fassade, deshalb entsteht `buildGravatarRoute` (Name und
 *        Optionen wie bisher; Tests injizieren Abruf und Limiter) ueber
 *        `createGravatarRoute` je Laden von server/auth.js.
 * Abhängigkeiten: server/db.js, server/services/gravatar.js,
 *        server/auth/users-shared.ts, server/auth/require-auth.ts
 */

import { readFileSync } from 'node:fs';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { generateToken, csrfMiddleware } from '../../middleware/csrf.js';
import { SESSION_MAX_AGE_MS } from '../../utils/session-lifetime.js';
import { createLogger } from '../../logger.js';
import { memberEmail } from '../../services/member-email.js';
import { GravatarError, fetchGravatar, gravatarEnabled, gravatarHost } from '../../services/gravatar.js';
import { isHouseholdMember } from '../../services/household-members.js';
import { OIDC_PASSWORD_SENTINEL } from '../../services/oidc.js';
import { hashPassword, normalizePassword, verifyPassword } from '../../utils/password.js';
import { emailMatchKey } from '../../utils/email-match.js';
import { clientPermissions, userForRequest } from '../../authorize/index.ts';
import { isAdminRequest, requireAppointForAdmin } from '../../middleware/require-admin.js';
import { appointRefusalNow } from '../../middleware/gate-now.js';
import { EMAIL_IN_USE_MESSAGE, emailsTakenByOtherAccounts, storedAccountEmails } from '../../services/contact-identity.js';
import { validateRequest } from '../../api/validate-request.ts';
import { listSignInChanges, recordSignInChange, sendSignInChangePush } from '../../services/sign-in-changes.js';
import * as passkeys from '../../services/passkeys.js';
import { DISPLAY_NAME_MAX, LATEST_MAX } from '../../services/auth-fields.js';
import {
  CURRENT_ONBOARDING_VERSION, householdSize, initialsRoster, invalidateUserSessions, normalizeAvatarData,
  othersCanRead, publicUser, syncFamilyMemberArtifacts, USER_PUBLIC_COLUMNS, validateMemberProfileFields,
} from '../users-shared.ts';
import { requireBrowserSession, sessionExpiresAtFor } from '../require-auth.ts';
import type { AccountLimits } from '../limits.ts';

const log = createLogger('Auth');

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;
type TargetRouter = any;

// Die laufende Version, wie sie auch server/index.js und die Changelog-Route
// lesen. Sie steht hier, weil `/changelog-seen` den Merker aus SERVERWISSEN
// setzt statt aus dem Body: welche Version installiert ist, weiss der Server,
// und ein Client koennte es falsch behaupten (#496).
const { version: APP_VERSION } = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf-8')
);

// Status und Satz je Grund aus services/gravatar.js. Die Saetze sind genau die,
// die der Dienst heute je Grund wirft (fetchGravatar, resolvedBase,
// readLimited); die Antwort liest aber nie `err.message`, sondern diese
// Tabelle - test:gravatar gleicht beide je Grund ab. Der Dienst nennt bei
// gravatar_unreachable den Host der geprueften Basis-URL, gravatarHost() ist
// derselbe Host. Ein Grund, der hier fehlt, ist ein Betreiberfehler
// (gravatar_bad_base_url) und faellt auf 500 mit neutralem Satz - absichtlich
// laut, nicht als "abgeschaltet" getarnt: eine falsch gesetzte Variable soll
// im Log stehen, nicht als Produktentscheidung durchgehen. Die 403 und die 409
// der Route stehen NICHT hier, sondern als Literal an ihrer Stelle: sie kommen
// nicht aus dem Dienst, sondern aus dem Konto.
const GRAVATAR_REFUSALS: Record<string, { status: number, error: () => string }> = {
  no_email: { status: 400, error: () => 'Save an email address in your profile first.' },
  gravatar_disabled: { status: 404, error: () => 'Gravatar import is switched off on this server.' },
  gravatar_unreachable: { status: 502, error: () => `${gravatarHost()} could not be reached.` },
  gravatar_too_large: { status: 413, error: () => 'The Gravatar image is too large.' },
  gravatar_not_image: { status: 415, error: () => 'The Gravatar response is not a PNG, JPEG or WebP image.' },
};

/**
 * Darf die Kontoseite den Gravatar-Knopf zeigen? Nur wenn der Betreiber den
 * Import eingeschaltet hat (GRAVATAR_BASE_URL gesetzt) UND das Konto ein
 * Haushaltsmitglied ist - dieselben zwei Riegel, die die Route vor dem Abruf
 * prueft. Als Boolean an GET /auth/me; die URL selbst verlaesst den Server nie.
 */
function gravatarAvailable(userId: number) {
  return gravatarEnabled() && isHouseholdMember(db.get(), userId);
}

/**
 * Was GET /auth/me der Kontoseite ueber den Import sagt: ob es den Knopf gibt,
 * und WELCHEN Dienst der Hinweis nennen muss. `gravatarHost` ist der Hostname
 * der geprueften Basis-URL (gravatarHost() im Dienst) und nur dann gesetzt,
 * wenn es den Knopf gibt - ein Split-Gast oder ein Server ohne Import erfaehrt
 * nicht, was eingetragen ist. null bei einer falsch gesetzten Basis: dann nennt
 * die Seite keinen Dienst, und der Klick meldet den Betreiberfehler (500).
 */
function gravatarClientState(userId: number) {
  const available = gravatarAvailable(userId);
  return { gravatarAvailable: available, gravatarHost: available ? (gravatarHost() || null) : null };
}

export function buildMeRoutes(targetRouter: TargetRouter, { requireAuth }: { requireAuth: Middleware }) {
  /**
   * GET /api/v1/auth/me
   * Response: { user: { id, username, display_name, avatar_color, role } }
   */
  targetRouter.get('/me', requireAuth, validateRequest(), (req: any, res: any) => {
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

  targetRouter.get('/me/sign-in-changes', requireAuth, requireBrowserSession('signInChanges'), validateRequest(), (req: any, res: any) => {
    res.set('Cache-Control', 'no-store').json({ data: listSignInChanges(db.get(), req.authUserId) });
  });

  /**
   * POST /api/v1/auth/onboarding-seen
   * Merkt das Konto als "hat den aktuellen Onboarding-Rundgang gesehen" vor -
   * am Konto, nicht am Geraet, damit er auf einem neuen Geraet oder in einem
   * privaten Fenster nicht erneut erscheint.
   */
  targetRouter.post('/onboarding-seen', requireAuth, csrfMiddleware, validateRequest(), (req: any, res: any) => {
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
  targetRouter.post('/changelog-seen', requireAuth, csrfMiddleware, validateRequest(), (req: any, res: any) => {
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
}

export function buildProfileRoute(targetRouter: TargetRouter, { requireAuth }: { requireAuth: Middleware }) {
  /**
   * PATCH /api/v1/auth/me/profile
   * Updates the current user's profile picture and basic profile fields.
   */
  targetRouter.patch('/me/profile', requireAuth, csrfMiddleware, validateRequest(), (req: any, res: any) => {
    const existing = db.get().prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`).get(req.authUserId);
    if (!existing) return res.status(404).json({ error: 'User not found.', code: 404 });

    const displayName = req.body.display_name !== undefined ? String(req.body.display_name || '').trim() : existing.display_name;
    const avatarColor = req.body.avatar_color !== undefined ? String(req.body.avatar_color || '').trim() : existing.avatar_color;
    const avatarData: any = req.body.avatar_data !== undefined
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

    const refusedNow = withTx(db.get(), () => {
      const refused = appointRefusalNow(db.get(), req, {
        userId: req.authUserId,
        signInChanges: memberFields.values.email !== undefined
          && emailMatchKey(memberFields.values.email) !== emailMatchKey(existing.email),
      });
      if (refused) return refused;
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
      return null;
    });
    if (refusedNow) return refusedNow(res);

    const updated = db.get().prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`).get(req.authUserId);
    res.json({ user: publicUser(updated) });
  });
}

/**
 * Baut `buildGravatarRoute` mit `requireAuth` und dem Gravatar-Limiter dieser
 * Ladung der Fassade als Voreinstellung.
 */
export function createGravatarRoute({ requireAuth, gravatarLimiter }: { requireAuth: Middleware, gravatarLimiter: Middleware }) {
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
  function buildGravatarRoute(targetRouter: TargetRouter, { fetch = fetchGravatar, limiter = gravatarLimiter }: {
    fetch?: (email: string | null) => Promise<any>, limiter?: Middleware,
  } = {}) {
    targetRouter.post('/me/avatar/gravatar', requireAuth, csrfMiddleware, limiter, validateRequest(), async (req: any, res: any) => {
      if (!gravatarEnabled()) {
        return res.status(404).json({ error: 'Gravatar import is switched off on this server.', code: 404, reason: 'gravatar_disabled' });
      }
      const userId = req.authUserId;
      const existing = db.get().prepare('SELECT id, avatar_data FROM users WHERE id = ?').get(userId);
      if (!existing) return res.status(404).json({ error: 'User not found.', code: 404 });
      if (!isHouseholdMember(db.get(), userId)) {
        return res.status(403).json({ error: 'Only household members can fetch a Gravatar.', code: 403, reason: 'not_a_household_member' });
      }

      // Der Schnappschuss, gegen den die Transaktion unten prueft.
      const avatarBefore = existing.avatar_data ?? null;
      const email = memberEmail(db.get(), userId);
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
      } catch (err: any) {
        if (!(err instanceof GravatarError)) throw err;
        const refusal = Object.hasOwn(GRAVATAR_REFUSALS, err.reason) ? GRAVATAR_REFUSALS[err.reason] : undefined;
        const status = refusal?.status ?? 500;
        // Ohne Hash und ohne URL: das Log soll sagen, WAS schiefging, nicht WER
        // gefragt wurde. Von der `cause` nur der Code (ENOTFOUND, ECONNRESET),
        // nicht die Meldung - die traegt bei einem DNS-Fehler den Host der
        // Basis-URL. Ein Betreiberfehler (500) bekommt nach aussen einen
        // neutralen Satz; der genaue steht im Log, wo der Betreiber liest.
        // Ein Grund ausserhalb der Tabelle ist genau dieser Fall; ein 502
        // gravatar_unreachable ist kein Betreiberfehler, und sein Satz nennt
        // den Dienst, der nicht antwortete.
        const operatorError = refusal === undefined;
        log.info('Gravatar import refused', { userId, reason: err.reason, cause: (err as any).cause?.code ?? (err as any).cause?.name, detail: operatorError ? err.message : undefined });
        const error = refusal ? refusal.error() : 'Gravatar import is misconfigured on this server.';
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
      const avatarData: any = normalizeAvatarData(fetched.dataUrl);
      if (avatarData?.error) {
        return res.status(415).json({ error: avatarData.error, code: 415, reason: 'gravatar_not_image' });
      }

      // Synchron: zwischen dem zweiten Blick und dem Schreiben liegt kein await.
      // Der Adressvergleich laeuft ueber emailMatchKey() - eine Aenderung nur
      // der Grossschreibung ergibt denselben Hash und ist kein Grund zur Absage.
      const stored = withTx(db.get(), () => {
        const now = db.get().prepare('SELECT avatar_data FROM users WHERE id = ?').get(userId);
        if (!now
          || !isHouseholdMember(db.get(), userId)
          || emailMatchKey(memberEmail(db.get(), userId)) !== keyBefore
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

  return { buildGravatarRoute };
}

export function buildPasswordRoute(targetRouter: TargetRouter, { requireAuth, accountLimits }: { requireAuth: Middleware, accountLimits: AccountLimits }) {
  /**
   * PATCH /api/v1/auth/me/password
   * Ändert das eigene Passwort.
   * Body: { current_password: string, new_password: string }
   * Response: { ok: true }
   */
  targetRouter.patch('/me/password', requireAuth, csrfMiddleware, requireAppointForAdmin, validateRequest(), accountLimits.ownPassword, async (req: any, res: any) => {
    const { current_password, new_password } = req.body;

    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'Current and new password are required.', code: 400 });
    }
    if (normalizePassword(new_password).length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters long.', code: 400 });
    }

    const user = db.get().prepare('SELECT username, password_hash FROM users WHERE id = ?').get(req.authUserId);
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
      const hadPasskeys = passkeys.count(database, req.authUserId) > 0;
      invalidateUserSessions(req.authUserId, req.sessionID, database, true);
      // Lueckenlos (#3002): dass die Passkeys mit fielen, steht eigens im Verlauf.
      if (hadPasskeys) recordSignInChange(database, req.authUserId, 'passkeys_removed', req.get('User-Agent'));
      recordSignInChange(database, req.authUserId, 'password_changed', req.get('User-Agent'));
      return true;
    });
    if (!written) return wrongPassword();
    accountLimits.clearOwnPassword(req.authUserId);
    accountLimits.clearSignInPassword(user.username);

    res.json({ ok: true });
    sendSignInChangePush(database, req.authUserId, 'password_changed', req.get('X-Push-Subscription-Fingerprint'));
  });
}
