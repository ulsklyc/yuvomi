/**
 * Modul: Auth - Routen Kontenverwaltung
 * Zweck: `GET /users`, `POST /users`, `PATCH /users/:id` und
 *        `DELETE /users/:id` des Auth-Routers samt den Helfern fuer die
 *        Home-Assistant-ID. Ein Builder je zusammenhaengendem Block, an der
 *        bisherigen Stelle der Fassade aufgerufen. Ohne Zustand:
 *        `requireAuth` kommt aus der Fassade.
 * Abhängigkeiten: server/db.js, server/services/user-removal.js,
 *        server/auth/users-shared.ts
 */

import crypto from 'node:crypto';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { csrfMiddleware } from '../../middleware/csrf.js';
import { createLogger } from '../../logger.js';
import { activeAccountSql, isActiveAccount, memberOrderSql } from '../../services/household-members.js';
import { memberDetailsFor } from '../../services/member-details.js';
import { reactivateUser, RemovalRefused, removeUser, renewFeedAddresses } from '../../services/user-removal.js';
import { isDisplayAccount } from '../../services/display-accounts.js';
import { syncFastingRemindersForUser } from '../../services/fasting-reminders.js';
import { revokePaymentTasksForUsers } from '../../services/payment-task-audience.js';
import { isSsoOnlyAccount, OIDC_PASSWORD_SENTINEL, ssoProvider } from '../../services/oidc.js';
import { hashPassword, normalizePassword } from '../../utils/password.js';
import { applyChildStartPermissions, taskReader, taskVisibleWhere } from '../../authorize/index.ts';
import { isAdminRequest, requireAdmin } from '../../middleware/require-admin.js';
import { appointRefusalNow, gateRefusalNow } from '../../middleware/gate-now.js';
import { emailMatchKey } from '../../utils/email-match.js';
import { validateRequest } from '../../api/validate-request.ts';
import { actorFor, recordSignInChange, sendSignInChangePush } from '../../services/sign-in-changes.js';
import * as passkeys from '../../services/passkeys.js';
import { DISPLAY_NAME_MAX } from '../../services/auth-fields.js';
import {
  adminUserRow, assertAdminWouldRemain, assertSsoAdminWouldRemain, assertSsoOnlyAllowed, avatarColors,
  homeAssistantProviderKey, invalidateUserSessions, LAST_ADMIN_REFUSAL, LAST_SSO_ADMIN_REFUSAL, normalizeAvatarData,
  publicUser, refuseSsoOnly, revokeIssuedAccess, syncFamilyMemberArtifacts, updateUserRoleSessions, USER_PUBLIC_COLUMNS,
  validateMemberProfileFields,
} from '../users-shared.ts';
import type { AccountLimits } from '../limits.ts';

const log = createLogger('Auth');

type Middleware = (req: any, res: any, next: (err?: unknown) => void) => void;
type TargetRouter = any;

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
 * Ergebnis: `undefined` = unveraendert, `null` = Bindung loesen, sonst die ID.
 */
function parseHomeAssistantUserId(body: { homeassistant_user_id?: unknown }): { value?: undefined | null | string, error?: string, invalid?: boolean } {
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
 */
function refuseHomeAssistantUserId(res: any, parsed: { error?: string, invalid?: boolean }) {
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
 */
function homeAssistantUserIdTaken(sub: string, excludeUserId: number | bigint | null = null): boolean {
  return !!db.get().prepare('SELECT 1 FROM users WHERE oidc_sub = ? AND id IS NOT ?').get(sub, excludeUserId);
}

export function buildUserListRoute(targetRouter: TargetRouter, { requireAuth }: { requireAuth: Middleware }) {
  /**
   * GET /api/v1/auth/users
   * Listet alle Familienmitglieder (für Zuweisung in Kalender, Tasks etc.).
   * Response: { data: User[] }
   */
  targetRouter.get('/users', requireAuth, validateRequest(), (req: any, res: any) => {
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
    res.json({ data: users.map(publicUser).map(memberDetailsFor(req)) });
  });
}

export function buildUserCreateRoute(targetRouter: TargetRouter, { requireAuth }: { requireAuth: Middleware }) {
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
  targetRouter.post('/users', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), async (req: any, res: any) => {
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
      const normalizedAvatarData: any = normalizeAvatarData(avatar_data);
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
        const refusedNow = gateRefusalNow(db.get(), req, { admin: true })
          ?? appointRefusalNow(db.get(), req, { becomesAdmin: role === 'admin' });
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
      const result = (outcome.created as NonNullable<typeof outcome.created>);

      const createdUser = adminUserRow(result.lastInsertRowid);

      res.status(201).json({
        user: publicUser(createdUser),
      });
    } catch (err: any) {
      if (err.message && err.message.includes('UNIQUE constraint')) {
        return res.status(409).json({ error: 'Username is already taken.', code: 409, reason: 'members_username_taken' });
      }
      throw err;
    }
  });
}

export function buildUserUpdateRoute(targetRouter: TargetRouter, { requireAuth, accountLimits }: { requireAuth: Middleware, accountLimits: AccountLimits }) {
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
  targetRouter.patch('/users/:id', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), async (req: any, res: any) => {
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
      if (isDisplayAccount(db.get(), userId)) {
        return res.status(404).json({ error: 'User not found.', code: 404, reason: 'members_member_not_found' });
      }

      const username = req.body.username !== undefined ? String(req.body.username || '').trim() : existing.username;
      const displayName = req.body.display_name !== undefined ? String(req.body.display_name || '').trim() : existing.display_name;
      const avatarColor = req.body.avatar_color !== undefined ? String(req.body.avatar_color || '').trim() : existing.avatar_color;
      const familyRole = req.body.family_role !== undefined ? String(req.body.family_role || '').trim() : existing.family_role;
      const nextRole = req.body.system_admin !== undefined
        ? (req.body.system_admin === true ? 'admin' : 'member')
        : existing.role;
      const avatarData: any = req.body.avatar_data !== undefined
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
      const currentHaUserId = (adminUserRow(userId) as { homeassistant_user_id?: string | null } | undefined)?.homeassistant_user_id ?? null;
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
      if (nextRole === 'admin' && existing.role !== 'admin' && !isActiveAccount(db.get(), userId)) {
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
      const notices: import('../../services/sign-in-changes.js').ChangeKind[] = [];
      const refusal = withTx(database, () => {
        // Das Recht gilt am Schreiben, nicht am Eingang (#2626, wie POST /users
        // #2947): wer waehrend des Hashens die Administratorrolle verlor oder
        // deaktiviert wurde, schreibt nichts und bekommt die Antwort des Gates.
        // Ein Konto zum Administrator machen und den Zugang eines Administrators
        // aendern geht nur mit Browser-Anmeldung (`appoint`).
        const refusedNow = gateRefusalNow(database, req, { admin: true })
          ?? appointRefusalNow(database, req, {
            userId,
            becomesAdmin: nextRole === 'admin',
            signInChanges: !!newPasswordHash || haLinkChange !== undefined
              || emailMatchKey(effectiveEmail) !== emailMatchKey(existing.email),
          });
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
        // Nicht nur beim Wechsel: ein Mitglied hat nichts davon zu haben.
        if (nextRole !== 'admin') revokeIssuedAccess(database, userId);

        // LUECKENLOS IM VERLAUF DES MITGLIEDS (#3002, Uebernahme): neues Passwort,
        // "Nur SSO" (Passwort weg), die Passkeys, die dabei fallen, und die
        // Home-Assistant-Bindung. Was ein Admin fuer ein anderes Konto tut, traegt
        // den Akteur "admin" und das Geraet des Admins.
        const actor = actorFor(userId, req.authUserId);
        const userAgent = req.get('User-Agent');
        if (newPasswordHash) {
          const hadPasskeys = passkeys.count(database, userId) > 0;
          database.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newPasswordHash, userId);
          invalidateUserSessions(userId, req.sessionID, database, true);
          // Not for the own account: that is a password change like any other.
          if (userId !== req.authUserId) renewFeedAddresses(database, userId);
          if (hadPasskeys) recordSignInChange(database, userId, 'passkeys_removed', userAgent, actor);
          // Ein Passwort fuer ein Konto, das keins hatte, ist ein neuer Anmeldeweg.
          const kind = !passwordChanged ? 'password_removed' : alreadySsoOnly ? 'password_set' : 'password_changed';
          recordSignInChange(database, userId, kind, userAgent, actor);
          notices.push(kind);
        }
        if (haLinkChange !== undefined) {
          db.get().prepare('UPDATE users SET oidc_sub = ?, oidc_provider = ? WHERE id = ?')
            .run(haLinkChange, haLinkChange ? homeAssistantProviderKey() : null, userId);
          const before = linkedRow?.oidc_sub ?? null;
          if ((haLinkChange || null) !== before) {
            // Eine neue ID ueber einer bestehenden Bindung (eine andere HA-ID oder
            // ein frueherer OIDC-Anbieter) loest die alte: beides kommt in den
            // Verlauf, sonst stuende dort nur "verknuepft", waehrend die alte
            // Anmeldung weg ist. Die Meldung an die Geraete bleibt eine.
            if (haLinkChange && before) recordSignInChange(database, userId, 'oidc_unlinked', userAgent, actor);
            const kind = haLinkChange ? 'oidc_linked' : 'oidc_unlinked';
            recordSignInChange(database, userId, kind, userAgent, actor);
            notices.push(kind);
          }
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
      if (passwordChanged) accountLimits.clearSignInPassword(username);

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
      const fingerprint = userId === req.authUserId ? req.get('X-Push-Subscription-Fingerprint') : undefined;
      for (const kind of notices) sendSignInChangePush(database, userId, kind, fingerprint);
    } catch (err: any) {
      if (err.message && err.message.includes('UNIQUE constraint')) {
        return res.status(409).json({ error: 'Username is already taken.', code: 409, reason: 'members_username_taken' });
      }
      throw err;
    }
  });
}

/**
 * The open tasks still assigned to `userId`, as far as the caller sees them -
 * not just how many: nobody else hands them over after a deactivation, and a
 * bare count gave the administrator nothing to act on (#3783). Ordered by id
 * so the list reads the same on every call.
 */
function openTasksOf(req: any, userId: number): { id: number, title: string }[] {
  const reader = taskReader(req);
  return db.get().prepare(`
    SELECT t.id, t.title FROM tasks t
    JOIN task_assignments ta ON ta.task_id = t.id AND ta.user_id = @userId
    WHERE t.status != 'done' AND t.archived_at IS NULL AND ${taskVisibleWhere(reader, 't')}
    ORDER BY t.id
  `).all({ userId, me: reader.userId }) as { id: number, title: string }[];
}

export function buildUserRemovalRoute(targetRouter: TargetRouter, { requireAuth }: { requireAuth: Middleware }) {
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
   * Response: { ok: true, outcome: 'deactivated'|'deleted', traces: [{ table, column, rows }], open_tasks?: { id, title }[] }
   * `open_tasks` only after deactivating (#3783): the open tasks still assigned to the
   * account, so the administrator sees which ones to hand over, not just how many.
   */
  targetRouter.delete('/users/:id', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req: any, res: any) => {
    try {
      const userId = Number(req.params.id);

      if (userId === req.authUserId) {
        return res.status(400).json({ error: 'You cannot delete your own account.', code: 400, reason: 'own_account' });
      }
      // Wie beim Aendern: ein Display wird unter /displays verwaltet, nicht hier.
      // Zwei Tueren zu demselben Konto waeren zwei Stellen, an denen die Regeln
      // dieses Kontotyps gelten muessten.
      if (isDisplayAccount(db.get(), userId)) {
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
        return res.json({ ok: true, outcome: result.outcome, traces: result.traces, open_tasks: openTasksOf(req, userId) });
      }

      res.json({ ok: true, outcome: result.outcome, traces: result.traces });
    } catch (err: any) {
      if (err instanceof RemovalRefused) {
        // Die beiden Gruende als Literale: `test:api` fuehrt jede Stelle, an der
        // ein `reason` durch eine Variable gereicht wird. Die Saetze als
        // Konstanten der beiden Riegel, nie der Text der Exception (ERROR-TEXT).
        return err.reason === 'last_sso_admin'
          ? res.status(400).json({ error: LAST_SSO_ADMIN_REFUSAL, code: 400, reason: 'last_sso_admin' })
          : res.status(400).json({ error: LAST_ADMIN_REFUSAL, code: 400, reason: 'last_admin' });
      }
      throw err;
    }
  });
}

export function buildUserReactivationRoute(targetRouter: TargetRouter, { requireAuth }: { requireAuth: Middleware }) {
  /**
   * POST /api/v1/auth/users/:id/reactivate
   * Admin only. Brings a deactivated account back as a member (#3782).
   * Clears `deactivated_at` and keeps `role = 'member'`. Nothing that
   * `deactivate()` ended is restored silently.
   * Response: { user: User }
   */
  targetRouter.post('/users/:id/reactivate', requireAuth, requireAdmin, csrfMiddleware, validateRequest(), (req: any, res: any) => {
    const userId = Number(req.params.id);
    if (isDisplayAccount(db.get(), userId)) {
      return res.status(404).json({ error: 'User not found.', code: 404, reason: 'members_member_not_found' });
    }
    const outcome = reactivateUser(db.get(), userId);
    if (outcome === 'not_found') {
      return res.status(404).json({ error: 'User not found.', code: 404, reason: 'members_member_not_found' });
    }
    if (outcome === 'already_active') {
      return res.status(409).json({ error: 'This account is already active.', code: 409, reason: 'account_already_active' });
    }
    log.info('User reactivated', { userId });
    const updated = adminUserRow(userId);
    res.json({ user: publicUser(updated) });
  });
}
