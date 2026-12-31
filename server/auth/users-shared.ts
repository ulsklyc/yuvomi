/**
 * Modul: Auth - geteilte Nutzer-Helfer
 * Zweck: was mehrere Auth-Routen ueber Konten wissen muessen: die oeffentliche
 *        Form einer users-Zeile, Haushaltsgroesse und Initialen, der Abgleich
 *        von Kontakt und Geburtstag eines Mitglieds, die Admin-bleibt-Pruefungen,
 *        das Beenden von Sitzungen, wer sich anmelden darf, Passwort-Anmeldung
 *        und Ausgaben-Gaeste, die Admin-Zeile mit Home-Assistant-Bindung und die
 *        Regeln fuer ein Konto ohne Passwort (SSO only). Ohne Zustand.
 * Abhängigkeiten: server/db.js, server/api/formats.ts, server/services/*,
 *        server/authorize/index.ts
 */

import * as db from '../db.js';
import { collectErrors, date as validateDate, str, MAX_SHORT, MAX_TITLE } from '../api/formats.ts';
import { createLogger } from '../logger.js';
import {
  accessScopeSql, activeAccountSql, deactivatedAtColumnSql, householdMemberSql, isActiveAccount,
  memberPositionSql,
} from '../services/household-members.js';
import { endPairingCodesIssuedBy, isDisplayAccount } from '../services/display-accounts.js';
import { endDevicePairingCodes } from '../services/device-pairing.js';
import { endResetLinks, endResetLinksOnNewAddress } from '../services/password-reset.js';
import { birthDateInput, deleteBirthdayArtifacts, placeholderBirthDate, syncBirthdayArtifacts, validateYearUnknown } from '../services/birthdays.js';
import {
  isOidcEnabled,
  isPasswordLoginEnabled as passwordLoginAllowedByEnv,
  OIDC_PASSWORD_SENTINEL,
  ssoProvider,
} from '../services/oidc.js';
import { HOMEASSISTANT_PROVIDER_KEY } from '../services/homeassistant-auth.js';
import { accountIdsByEmail } from '../utils/email-match.js';
import { actorForAccount, authorize } from '../authorize/index.ts';
import { MAX_AVATAR_DATA_LENGTH } from '../utils/avatar-limits.js';
import * as passkeys from '../services/passkeys.js';
import { inviteService } from '../services/invites.js';
import { withinLifetime } from '../oauth/lifetimes.ts';
import { revokeConnections } from '../oauth/revoke.ts';

type SyncFamilyMemberArtifactsOptions = {
  displayName?: string | null;
  phone?: string | null;
  email?: string | null;
  birthDate?: string | null;
  birthYearUnknown?: boolean | null;
  avatarData?: string | null;
  actorUserId?: number;
};

const log = createLogger('Auth');

/**
 * WIEVIELE MENSCHEN IM HAUSHALT LEBEN, und warum der Server das sagt.
 *
 * PRODUCT.md fuehrt seit 2026-08-06 Solo-Nutzer als bestaetigte zweite
 * Zielgruppe. Die Oberflaeche wusste davon nichts: das prominenteste Widget
 * zeigte eine grosse 1 mit „im Haushalt", jede Aufgabe trug ein Pflichtfeld
 * „Sichtbarkeit: Alle Familienmitglieder" mit genau einer sinnvollen Belegung,
 * jede Dokumentkarte wiederholte „Ganze Familie" (Critique 2026-08-10).
 *
 * Die Regel dagegen ist eine, keine Liste: WAS NUR EINE SINNVOLLE BELEGUNG HAT,
 * WIRD NICHT GEFRAGT. Damit sie ueberall gleich faellt, braucht der Client eine
 * Zahl, und die gehoert an `/auth/me` - dieselbe Antwort, die er ohnehin bei
 * jedem Start holt, statt eines zweiten Rundwegs pro Modul.
 *
 * SPLIT-GAeSTE ZAEHLEN NICHT MIT. Sie sind externe Beteiligte einer
 * Ausgabenteilung, keine Haushaltsmitglieder - dieselbe Grenze, die
 * `access_scope` schon zieht. Ein Haushalt von einer Person mit drei
 * Reisebekanntschaften ist ein Solo-Haushalt.
 *
 * Hauspersonal zaehlt ebenso wenig mit (#1207): ein Haushalt aus einer Person
 * und ihrer Putzhilfe ist ein Solo-Haushalt.
 */
const HOUSEHOLD_SIZE_SQL = `
  SELECT COUNT(*) AS n FROM users
  WHERE ${householdMemberSql('users')}
`;

export function householdSize(database: ReturnType<typeof db.get>) {
  return database.prepare(HOUSEHOLD_SIZE_SQL).get()?.n ?? 1;
}

/**
 * Die Namen, aus denen der Client gleiche Initialen aufloest (#1464,
 * public/utils/initials.ts): Linda Johnson und Leo Johnson tragen sonst beide
 * "LJ". Die Liste reist an jeder Auth-Antwort mit, wie `householdSize`, damit
 * JEDE Avatar-Scheibe dieselbe Antwort gibt - auch die eines Aufrufers, der nur
 * einen Namen in der Hand hat.
 *
 * WER DARIN STEHT: jedes Konto, das `/auth/users` zeigt, also auch Hauspersonal
 * und Gaeste (sie stehen als Scheibe neben Mitgliedern), aber kein Wandtablett.
 * EHEMALIGE BLEIBEN DARIN: fiele ein deaktiviertes Konto heraus, aenderten sich
 * die Zeichen eines aktiven Mitglieds in dem Moment, in dem ein anderes geht -
 * und der Ehemalige steht weiter an alten Eintraegen.
 *
 * WER SIE NICHT BEKOMMT: ein Gast geteilter Ausgaben. Er erreicht ausserhalb
 * jenes Moduls keine Seite (Gast-Sperre in server/index.js), und dort steht
 * keine Avatar-Scheibe - die Namen des Haushalts gehen ihn nichts an.
 */
const INITIALS_ROSTER_SQL = `
  SELECT display_name FROM users
  WHERE NOT EXISTS (SELECT 1 FROM display_accounts da WHERE da.user_id = users.id)
  ORDER BY id
`;

export function initialsRoster(database: ReturnType<typeof db.get>, userId: number) {
  const guest = database.prepare('SELECT 1 FROM split_expense_guest_users WHERE user_id = ?').get(userId);
  if (guest) return [];
  return database.prepare(INITIALS_ROSTER_SQL).all().map((row: any) => row.display_name);
}

/**
 * Welche Module ausser diesem Konto noch jemand lesen kann - fuer die
 * Schutzsteuerungen (Sichtbarkeit, Sperre, Freigabe), nicht fuer die Anzeige.
 *
 * SCHUTZ IST KEINE MITGLIEDERLISTE (#1207). householdSize zaehlt nur
 * Mitglieder; ein Haushalt aus einer Person und Hauspersonal ist solo. Eine
 * Sichtbarkeit schuetzt aber vor jedem Konto, das das Modul lesen kann: ohne
 * das Feld bliebe ein neuer Eintrag bei "alle" und waere fuer genau dieses
 * Konto lesbar. Gezaehlt wird deshalb jedes andere Konto mit Lesezugriff, auch
 * Hauspersonal. Gaeste geteilter Ausgaben erreichen ausserhalb dieses Moduls
 * keine Route (Gast-Sperre in server/index.js) und zaehlen nicht.
 */
const PRIVACY_MODULES = ['calendar', 'documents', 'tasks'];
export function othersCanRead(database: ReturnType<typeof db.get>, userId: number) {
  // DISPLAYS ZAEHLEN MIT (#1208). Der Kommentar ueber dieser Funktion nennt die
  // Regel schon richtig - "kann ausser dem Nutzer irgendein Konto das Modul
  // lesen" -, die Abfrage zaehlte aber nur `family`. Ein Wandtablett fiel damit
  // heraus, und in einem Ein-Personen-Haushalt MIT Tablett verschwanden die
  // Sichtbarkeitsfelder: jeder neue Eintrag blieb auf „alle" und stand an der
  // Kuechenwand, ohne dass die Person ihn haette privat stellen koennen. Genau
  // die Art stiller Preisgabe, gegen die DECISIONS 1 gebaut ist.
  //
  // Ein Display wird dabei mit SEINEN Rechten aufgeloest, nicht mit denen eines
  // Mitglieds: es liest Kalender und Aufgaben, aber nicht Budget oder
  // Gesundheit - dort bleiben die Felder also weiterhin weg, wenn sonst niemand
  // da ist.
  const others = database.prepare(`
    SELECT u.id, u.role, u.family_role, ${accessScopeSql('u')} AS access_scope FROM users u
    WHERE u.id != ? AND ${accessScopeSql('u')} IN ('family', 'display')
      -- Ein Ehemaliger liest nichts mehr (#1381) und haelt keine Schutzfelder offen.
      AND ${activeAccountSql('u')}
  `).all(userId);
  // One actor (one resolution) per other account, then the read question per key
  // to server/authorize/ (phase 2 B9).
  const actors = others.map((other: any) => actorForAccount(database, other, {
    isDisplay: other.access_scope === 'display',
  }));
  return PRIVACY_MODULES.filter((key) => actors.some((actor: any) => authorize(actor, 'read', { module: key }).allowed));
}

/**
 * Die Einfuehrungs-Version, die ein Konto gesehen haben muss, damit der
 * Onboarding-Rundgang nicht erneut erscheint. Ein Konto mit einer kleineren
 * gespeicherten `users.onboarding_version` bekommt ihn wieder vorgesetzt -
 * angehoben werden muss diese Zahl nur dort, wo eine kuenftige Aenderung eine
 * erneute Einfuehrung rechtfertigt (siehe Migration 168 in db.js).
 */
// Exportiert, seit die Display-Route sie beim Anlegen setzt (#1208): ein
// Wandtablett ueberspringt die Begruessungstour. Eine zweite `1` dort waere eine
// Zahl, die beim naechsten Anheben stillschweigend zurueckbliebe.
export const CURRENT_ONBOARDING_VERSION = 1;

export const USER_PUBLIC_COLUMNS = `
  id,
  username,
  display_name,
  avatar_color,
  avatar_data,
  role,
  family_role,
  onboarding_version,
  changelog_seen_version,
  changelog_seen_latest,
  ${accessScopeSql('users')} AS access_scope,
  ${deactivatedAtColumnSql('users')},
  ${memberPositionSql('users')} AS sort_order,
  ${householdMemberSql('users')} AS is_household_member,
  created_at,
  (SELECT phone FROM contacts WHERE contacts.family_user_id = users.id LIMIT 1) AS phone,
  (SELECT email FROM contacts WHERE contacts.family_user_id = users.id LIMIT 1) AS email,
  (SELECT birth_date FROM birthdays WHERE birthdays.family_user_id = users.id LIMIT 1) AS birth_date,
  (SELECT year_unknown FROM birthdays WHERE birthdays.family_user_id = users.id LIMIT 1) AS birth_year_unknown
`;

export function publicUser(row: any) {
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    avatar_color: row.avatar_color,
    avatar_data: row.avatar_data ?? null,
    role: row.role,
    family_role: row.family_role,
    access_scope: row.access_scope ?? 'family',
    phone: row.phone ?? null,
    email: row.email ?? null,
    birth_date: row.birth_date ?? null,
    // Nur Tag und Monat bekannt (#2095): `birth_date` traegt dann das
    // Platzhalterjahr 2000, das kein Profil als Geburtsjahr zeigen darf.
    birth_year_unknown: row.birth_year_unknown === 1,
    created_at: row.created_at,
    // Seit wann dieses Konto ein ehemaliges ist (#1381), sonst `null`. Die
    // Zeile bleibt, damit Urheberschaft und Salden bleiben; die Oberflaeche
    // markiert sie, statt sie zu verbergen.
    deactivated_at: row.deactivated_at ?? null,
    // Position in der Haushaltsreihenfolge (#1644), `null` fuer ein nicht
    // platziertes Mitglied und fuer jedes Konto, das kein Mitglied ist. Kommt
    // aus `memberPositionSql()` und nie als rohe Spalte: der Vergleich im
    // Browser (public/utils/member-order.ts) liest dieses Feld.
    sort_order: row.sort_order ?? null,
    // Ob dieses Konto ein Haushaltsmitglied ist - die Menge, die
    // `/family/members` zeigt und die allein eine Position haben kann. Die
    // Familien-Einstellungen ordnen genau diese Zeilen; `sort_order: null`
    // sagt es nicht, das traegt auch ein unplatziertes Mitglied. Unbedingt,
    // weil auch die Antworten auf Anlegen und Aendern in dieser Liste landen.
    is_household_member: Boolean(row.is_household_member),
    // Ob DIESES Konto den Onboarding-Rundgang noch braucht - jede Abfrage
    // ueber USER_PUBLIC_COLUMNS traegt die Spalte, daher hier unbedingt statt
    // ueber die `!== undefined`-Bedingung der beiden Felder darunter.
    onboarding_pending: row.onboarding_version < CURRENT_ONBOARDING_VERSION,
    // Die beiden Changelog-Merker (#496). Wie `onboarding_pending` unbedingt:
    // sie haengen an USER_PUBLIC_COLUMNS, also traegt jede Abfrage sie mit.
    // `null` heisst "noch nie hingesehen" und ist ein anderer Zustand als
    // "alles gesehen" - der Client blendet die Liste dann bewusst aus.
    changelog_seen: {
      version: row.changelog_seen_version ?? null,
      latest: row.changelog_seen_latest ?? null,
    },
    // Nur wenn die Query das Flag mitselektiert (GET /users); andere
    // publicUser-Pfade behalten ihre bisherige Feldmenge.
    ...(row.is_worker !== undefined && { is_worker: Boolean(row.is_worker) }),
    // Ebenso bedingt, und ueber FREMDE Konten nur fuer Administratoren (#847):
    // "dieses Konto hat ein Passwort" ist dieselbe Sorte Angabe wie die
    // 2FA-Uebersicht, die aus demselben Grund nicht an /auth/users haengt.
    // Ueber sich selbst erfaehrt es jedes Konto aus GET /me (#1703).
    ...(row.sso_only !== undefined && { sso_only: Boolean(row.sso_only) }),
    // Die Home-Assistant-Benutzer-ID, an die ein Administrator das Konto
    // gebunden hat - nur in den Admin-Abfragen, die sie mitselektieren.
    ...(row.homeassistant_user_id !== undefined && { homeassistant_user_id: row.homeassistant_user_id ?? null }),
  };
}

export function validateMemberProfileFields(body: any) {
  const vPhone = body.phone !== undefined
    ? str(body.phone, 'Phone number', { max: MAX_SHORT, required: false })
    : { value: undefined, error: null };
  const vEmail = body.email !== undefined
    ? str(body.email, 'Email', { max: MAX_TITLE, required: false })
    : { value: undefined, error: null };
  // Ohne Jahr (#2095) weicht das Jahr dem Platzhalter, bevor geprueft wird.
  const vYearUnknown = validateYearUnknown(body.birth_year_unknown, 'birth_year_unknown');
  const vBirthDate = body.birth_date !== undefined
    ? validateDate(birthDateInput(body.birth_date, vYearUnknown.value === true), 'Birthday date')
    : { value: undefined, error: null };
  return {
    values: {
      phone: vPhone.value,
      email: vEmail.value,
      birth_date: vBirthDate.value,
      birth_year_unknown: vYearUnknown.value,
    },
    errors: collectErrors([vPhone, vEmail, vYearUnknown, vBirthDate]),
  };
}

export function syncFamilyMemberArtifacts(database: ReturnType<typeof db.get>, userId: number, {
  displayName,
  phone = undefined,
  email = undefined,
  birthDate = undefined,
  birthYearUnknown = undefined,
  avatarData = undefined,
  actorUserId,
}: SyncFamilyMemberArtifactsOptions = {}) {
  const user = database.prepare('SELECT id, display_name, avatar_data FROM users WHERE id = ?').get(userId);
  if (!user) return;
  const name = displayName || user.display_name;
  const photo = avatarData !== undefined ? avatarData : user.avatar_data;

  const contact = database.prepare('SELECT * FROM contacts WHERE family_user_id = ?').get(userId);
  if (contact) {
    database.prepare(`
      UPDATE contacts
      SET name = ?,
          category = COALESCE(category, 'misc'),
          phone = ?,
          email = ?
      WHERE id = ?
    `).run(
      name,
      phone !== undefined ? phone : contact.phone,
      email !== undefined ? email : contact.email,
      contact.id,
    );
    if (email !== undefined) endResetLinksOnNewAddress(database, userId, contact.email, email);

    // Der gespiegelte Anzeigename hat keine strukturierte Quelle (#535). Ändert
    // er sich, sind zuvor im Kontakt gepflegte Namensteile veraltet - sonst
    // sortierte die Liste weiter nach dem alten Nachnamen und der Dialog
    // belegte damit vor. NULL heißt: Sortierung fällt auf `name` zurück.
    if (contact.name !== name) {
      database.prepare(`
        UPDATE contacts
        SET first_name = NULL, last_name = NULL, middle_name = NULL,
            name_prefix = NULL, name_suffix = NULL
        WHERE id = ?
      `).run(contact.id);
    }
  } else {
    database.prepare(`
      INSERT INTO contacts (name, category, phone, email, family_user_id)
      VALUES (?, 'misc', ?, ?, ?)
    `).run(name, phone ?? null, email ?? null, userId);
  }

  const birthday = database.prepare('SELECT * FROM birthdays WHERE family_user_id = ?').get(userId);
  if (birthDate === null) {
    if (birthday) {
      deleteBirthdayArtifacts(database, birthday);
      database.prepare('DELETE FROM birthdays WHERE id = ?').run(birthday.id);
    }
    return;
  }

  if (birthday) {
    database.prepare(`
      UPDATE birthdays
      SET name = ?,
          birth_date = COALESCE(?, birth_date),
          photo_data = ?,
          updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE id = ?
    `).run(name, birthDate ?? null, photo ?? null, birthday.id);
    // "JAHR UNBEKANNT" (#2095). Der Aufrufer entscheidet, wenn er das Feld
    // schickt: `true` setzt die Marke (ein gespeichertes Jahr weicht dem
    // Platzhalter), `false` nimmt sie ab - auch bei unveraendertem Datum, denn
    // wer wirklich im Jahr 2000 geboren ist, schickt genau dieses. Nur ein
    // Client OHNE das Feld (er kennt es nicht) behaelt die Marke, solange kein
    // anderes Datum kommt: sonst wuerde sein zurueckgeschicktes
    // Platzhalterjahr still zum Geburtsjahr. Geschrieben wird nur, was sich
    // aendert.
    const storedUnknown = birthday.year_unknown === 1;
    const newDate = !!birthDate && birthDate !== birthday.birth_date;
    const wantUnknown = birthYearUnknown !== undefined
      ? birthYearUnknown
      : storedUnknown && !newDate;
    if (wantUnknown !== storedUnknown) {
      const current = database.prepare('SELECT birth_date FROM birthdays WHERE id = ?').get(birthday.id).birth_date;
      database.prepare('UPDATE birthdays SET year_unknown = ?, birth_date = ? WHERE id = ?')
        .run(wantUnknown ? 1 : 0, wantUnknown ? placeholderBirthDate(current) : current, birthday.id);
    }
    const updated = database.prepare('SELECT * FROM birthdays WHERE id = ?').get(birthday.id);
    syncBirthdayArtifacts(database, updated);
    return;
  }

  if (birthDate) {
    const result = database.prepare(`
      INSERT INTO birthdays (name, birth_date, photo_data, created_by, family_user_id)
      VALUES (?, ?, ?, ?, ?)
    `).run(name, birthDate, photo ?? null, actorUserId || userId, userId);
    if (birthYearUnknown === true) {
      database.prepare('UPDATE birthdays SET year_unknown = 1, birth_date = ? WHERE id = ?')
        .run(placeholderBirthDate(birthDate), result.lastInsertRowid);
    }
    const created = database.prepare('SELECT * FROM birthdays WHERE id = ?').get(result.lastInsertRowid);
    syncBirthdayArtifacts(database, created);
  }
}

export function normalizeAvatarData(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return { error: 'Avatar image must be a data URL string.' };
  if (value.length > MAX_AVATAR_DATA_LENGTH) {
    return { error: 'Avatar image is too large.' };
  }
  if (!/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(value)) {
    return { error: 'Avatar image must be PNG, JPEG, or WebP.' };
  }
  return value;
}

/** Die Absage von `assertAdminWouldRemain`, als Konstante fuer die Routen, die sie senden. */
export const LAST_ADMIN_REFUSAL = 'At least one system admin must remain.';

/** Die Absage von `assertSsoAdminWouldRemain`, als Konstante fuer die Routen, die sie senden. */
export const LAST_SSO_ADMIN_REFUSAL = 'This is the last administrator linked to SSO. Removing that link would switch password '
  + 'login back on for the whole household. Link another administrator first.';

export function assertAdminWouldRemain(targetUserId: number, nextRole: string) {
  if (nextRole === 'admin') return null;
  const current = db.get().prepare('SELECT role FROM users WHERE id = ?').get(targetUserId);
  if (!current || current.role !== 'admin') return null;
  // EIN KONTO, DAS NICHT ADMINISTRATOR SEIN KANN, IST KEIN VERBLEIBENDER.
  //
  // Drei Arten `users`-Zeilen sind keine Menschen im Haushalt, und keine davon
  // kaeme je an `requireAdmin` vorbei: Hauspersonal und ein Wandtablett weist
  // `canSignIn()` ab (Zeile 903 und 909), ein Ausgaben-Gast kommt zwar herein,
  // aber das Gast-Gate in server/index.js laesst ihn nur an die geteilten
  // Ausgaben. Zaehlte eine von ihnen hier mit, koennte ein Administrator sie
  // zum Administrator machen, sich selbst herabstufen - und der Haushalt haette
  // niemanden mehr, der an `requireAdmin` vorbeikommt. `/setup` hilft nicht, es
  // haengt an einer leeren `users`-Tabelle.
  //
  // `householdMemberSql()` IST GENAU DIESE MENGE und die einzige Stelle, an der
  // sie gepflegt wird - ein selbstgebautes `accessScopeSql(...) = 'family'`
  // stand hier zuerst und liess das Hauspersonal durch, weil es in diesem
  // Ausdruck als `family` gilt (Review zu #1241). Wer die Frage "ist das ein
  // Mitglied" zweimal beantwortet, beantwortet sie irgendwann verschieden.
  const row = db.get().prepare(`
    SELECT COUNT(*) AS count FROM users u
     WHERE u.role = ? AND u.id != ? AND ${householdMemberSql('u')}
  `).get('admin', targetUserId);
  return row.count > 0 ? null : LAST_ADMIN_REFUSAL;
}

/**
 * Bleibt nach dieser Aenderung ein per SSO verknuepfter Administrator uebrig? (#847)
 *
 * Der Zustand "SSO ist der einzige Weg hinein" haengt genau daran. Faellt der
 * letzte solche Administrator weg, sieht die Regel null Treffer, faellt
 * fail-open und macht Anmeldeformular, Anmelderoute und Passwort-Reset des
 * ganzen Haushalts wieder auf - still, ohne Aenderung an der Umgebung und ohne
 * Neustart.
 *
 * Wegfallen kann er auf DREI Wegen, und alle drei sind gewoehnliche Verwaltung:
 * Verknuepfung loesen, zum Mitglied herabstufen, Konto loeschen. Ein Riegel an
 * nur einem davon ist kein Riegel - deshalb steht die Frage hier einmal und
 * wird dreimal gestellt.
 *
 * @param {number} targetUserId  das betroffene Konto
 * @param {string|null} nextRole  die Rolle danach; `null` = Konto verschwindet
 * @returns {string|null} Fehlermeldung oder null
 */
export function assertSsoAdminWouldRemain(targetUserId: number, nextRole: string | null) {
  // Nur wenn der Schalter ueberhaupt gesetzt ist - sonst gibt es nichts zu
  // bewahren, und jede Verwaltungsaktion kostete eine Abfrage.
  if (passwordLoginAllowedByEnv() || !isOidcEnabled()) return null;
  if (nextRole === 'admin') return null;

  const current = db.get()
    .prepare('SELECT role, oidc_sub FROM users WHERE id = ?').get(targetUserId);
  if (!current || current.role !== 'admin' || !current.oidc_sub) return null;

  const other = db.get().prepare(`
    SELECT 1 FROM users
    WHERE oidc_sub IS NOT NULL AND role = 'admin' AND id != ?
      AND ${activeAccountSql('users')}
    LIMIT 1
  `).get(targetUserId);
  if (other) return null;

  return LAST_SSO_ADMIN_REFUSAL;
}

// Keeps the stored sessions in step with `users.role`. No permission decision
// depends on it any more - `requireAuth` reads the role from `users` per
// request (#2611). It stays so a stored session does not contradict the
// account it belongs to; it cannot reach a session saved after it ran, which
// is why it is not the guard.
export function updateUserRoleSessions(userId: number, role: string) {
  const allSessions = db.get().prepare('SELECT sid, sess FROM sessions').all();
  const updateSession = db.get().prepare('UPDATE sessions SET sess = ? WHERE sid = ?');
  for (const row of allSessions) {
    try {
      const sess = JSON.parse(row.sess);
      if (sess.userId === userId) {
        sess.role = role;
        updateSession.run(JSON.stringify(sess), row.sid);
      }
    } catch { /* ignore malformed session */ }
  }
}

/** Ends the AI app connections of a person; how many of them still worked. */
function endConnections(database: ReturnType<typeof db.get>, userId: number): number {
  const open: { created_at: string; last_used_at: string | null }[] = database
    .prepare('SELECT created_at, last_used_at FROM oauth_connections WHERE user_id = ? AND revoked_at IS NULL').all(userId);
  revokeConnections(database, { userId });
  return open.filter(withinLifetime).length;
}

/**
 * Beendet alle Sitzungen eines Mitglieds ausser `exceptSid` und meldet, wie
 * viele es waren. Der eine Weg fuer Passwortwechsel, 2FA, Admin-Passwort,
 * Passwort-Reset, Loeschen und "Auf anderen Geraeten abmelden" (#1354).
 * Angemeldete Geraete enden mit: wer "ueberall abmelden" sagt oder sein Passwort
 * aendert, meint das Telefon mit. Sie zaehlen in der Antwort mit, damit die
 * Seite nicht "0 beendet" meldet, wo eben ein Telefon abgemeldet wurde.
 * Verbundene KI-Apps enden aus demselben Grund mit und zaehlen ebenso (#4197):
 * wer keine andere Sitzung hatte, laese sonst, sein Konto sei nirgends sonst
 * angemeldet gewesen, waehrend eben eine App den Zugang verlor.
 * Integrations-Tokens und Wandtabletts sind keine Sitzung einer Person und
 * bleiben unberuehrt. `database` nur fuer die per DI gebauten Reset-Routen.
 */
export function invalidateUserSessions(userId: number, exceptSid: string, database: ReturnType<typeof db.get> = db.get(), revokePasskeys: boolean = false) {
  if (revokePasskeys) passkeys.revokeAll(database, userId);
  const allSessions = database.prepare('SELECT sid, sess, expired_at FROM sessions').all();
  const now = Date.now();
  let ended = 0;
  for (const row of allSessions) {
    if (row.sid === exceptSid) continue;
    try {
      const sess = JSON.parse(row.sess);
      // A sign-in that waits for its second factor ends too: the password, the
      // passkey or the SSO link it began with may be what is gone. Not counted,
      // nobody was signed in with it.
      if (sess.pendingTwoFactor?.userId === userId) database.prepare('DELETE FROM sessions WHERE sid = ?').run(row.sid);
      if (sess.userId === userId) {
        const { changes } = database.prepare('DELETE FROM sessions WHERE sid = ?').run(row.sid);
        // Geloescht wird auch eine abgelaufene Zeile, die der 15-Minuten-Sweep
        // noch nicht erwischt hat - gezaehlt nur eine, die noch galt. Sonst
        // meldete die Seite "1 andere Sitzung beendet", wo keine mehr lebte.
        if (row.expired_at > now) ended += changes;
      }
    } catch { /* ignore malformed session */ }
  }
  ended += database.prepare(`
    UPDATE api_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE kind = 'device' AND subject_user_id = ? AND revoked_at IS NULL
  `).run(userId).changes;
  ended += endConnections(database, userId);
  // Ein Link zum Zuruecksetzen ist ebenso ein offener Zugang und endet mit.
  // Ein offener Kopplungscode ist ein Geraet, das nur noch nicht eingeloest ist.
  // Ohne diese Zeile laege er nach "Auf anderen Geraeten abmelden" noch bis zu
  // fuenf Minuten in der Welt. Er zaehlt nicht mit: `ended` nennt, was lief.
  endDevicePairingCodes(database, userId);
  endResetLinks(database, userId);
  return ended;
}

/**
 * Widerruft, was nur ein Administrator ausstellen darf und was das Konto noch
 * in der Hand haelt: Tokens, die als ein ANDERES Konto handeln, offene
 * Einladungen und offene Kopplungscodes fuer Wandtabletts. Das Gegenstueck zur Herabstufung, in ihrer Transaktion. Das
 * eigene Token bleibt: es handelt als das Konto selbst, mit dessen Rolle.
 *
 * Das Deaktivieren raeumt weiter ab (services/user-removal.js).
 */
export function revokeIssuedAccess(database: ReturnType<typeof db.get>, userId: number) {
  database.prepare(`
    UPDATE api_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE created_by = ? AND COALESCE(subject_user_id, created_by) != ? AND revoked_at IS NULL
  `).run(userId, userId);
  inviteService.revokeOpenBy(database, userId);
  endPairingCodesIssuedBy(database, userId);
}

/**
 * Darf dieses Konto eine Sitzung bekommen?
 *
 * Konten der Haushaltshilfe (`housekeeping_workers`, #243) sind Eintraege fuer
 * Besuche, Abrechnung und Kalender, keine Zugaenge. Die Regel stand zuerst nur
 * im Passwort-Login - und galt damit nicht fuer die SSO-Anmeldung, die dasselbe
 * Konto ueber den `sub` oder eine verifizierte Kontakt-E-Mail findet. Deshalb
 * steht sie EINMAL hier und wird von jedem Weg in eine Sitzung gefragt: vom
 * Passwort-Login, vom OIDC-Callback vor zweitem Faktor und Sitzung, von der
 * E-Mail-Verknuepfung (die ein solches Konto nicht bindet) und zuletzt von
 * `setupAuthSession` selbst.
 *
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {number} userId
 * @returns {boolean}
 */
export function canSignIn(database: ReturnType<typeof db.get>, userId: number) {
  if (database.prepare('SELECT 1 FROM housekeeping_workers WHERE user_id = ?').get(userId)) return false;
  // Ein Wandtablett meldet sich nicht an, es wird gekoppelt (#1208). Die Regel
  // steht HIER und nicht je Anmeldeweg, weil genau das der Fehler war, den
  // GHSA-4jcg-7jvj-p4v9 ausgemacht hat: Personal war beim Passwort-Login
  // gesperrt und beim OIDC-Rueckweg nicht. Diese eine Zeile schliesst beide
  // Wege und die Konten-Verknuepfung per E-Mail zugleich.
  if (isDisplayAccount(database, userId)) return false;
  // Ein Ehemaliger (#1381). Dieselbe Stelle aus demselben Grund: Passwort,
  // SSO-Rueckweg, E-Mail-Verknuepfung und zweiter Faktor fragen alle hier. Die
  // Zeile samt `oidc_sub` bleibt, damit der SSO-Rueckweg dieses Konto FINDET
  // und abweist, statt derselben Person ein Ersatzkonto anzulegen.
  if (!isActiveAccount(database, userId)) return false;
  return true;
}

/**
 * Konten, die eine verifizierte Adresse bei der ersten SSO-Anmeldung meinen
 * kann (GHSA-6pmj-w42g-g6qv). EINE Funktion fuer den Linker und fuer die
 * Pruefung vor einem Konto ohne Passwort (`assertSsoOnlyAllowed`), denn die
 * muss genau das vorhersagen, woran der Linker scheitert.
 *
 * - nur noch nicht verknuepfte Konten: ein verknuepftes findet sein `sub`;
 * - ohne die Gaeste der geteilten Ausgaben: deren Adresse setzt jedes
 *   Mitglied frei, das eine Gruppe verwaltet (auch ueber einen beliebigen
 *   Kontakt). Zaehlten sie mit, koennte ein Mitglied damit die erste
 *   Anmeldung eines anderen mehrdeutig machen oder sie auf den Gast ziehen.
 *   Ein Gast gehoert nicht zum Haushalt und steht nicht in dessen
 *   Identitaetsanbieter; verknuepft wird er nie ueber die Adresse.
 *
 * - eine weitere Adresse (`contact_emails`) zaehlt nur bei Admins. Bei allen
 *   anderen hat sie die Person selbst eingetragen, und sie bliebe stehen, wenn
 *   ein Admin das Konto spaeter auf "Nur SSO" stellt: er sieht und bestaetigt
 *   dort die Hauptadresse.
 *
 * @param {object} database
 * @param {unknown} address
 * @param {{ excludeUserId?: number|null }} [opts]
 * @returns {number[]}
 */
export function ssoLinkCandidates(database: ReturnType<typeof db.get>, address: unknown, { excludeUserId = null }: { excludeUserId?: number | null } = {}) {
  return accountIdsByEmail(database, address, {
    secondary: 'admins', unlinkedOnly: true, withoutSplitGuests: true, excludeUserId,
  });
}

export const avatarColors = ['#007AFF', '#34C759', '#FF9500', '#FF3B30', '#AF52DE', '#FF2D55'];

/**
 * Darf man sich hier mit Passwort anmelden? (#847)
 *
 * Legt die Datenbank-Bedingung unter den Env-Schalter: solange KEIN Konto mit
 * dem Anbieter verknuepft ist, bleibt die eingebaute Anmeldung offen, weil es
 * sonst gar keinen Weg hinein gaebe. Betrifft vor allem die frische
 * Installation, deren erster Administrator ueber `/setup` mit einem Passwort
 * entsteht - und jede Einladung, die vor dem ersten SSO-Login eingeloest wird.
 *
 * Die Abfrage ist billig: `idx_users_oidc_sub` deckt sie, und ein `EXISTS`
 * haelt bei der ersten Zeile an.
 *
 * @param {object} [database]  fuer Tests; sonst die laufende Instanz
 * @returns {boolean}
 */
export function isPasswordLoginEnabled(database: ReturnType<typeof db.get> | null = null) {
  // Nur fragen, wenn der Schalter ueberhaupt greifen koennte - sonst kostet
  // jeder Anmeldeversuch eine Abfrage, die das Ergebnis nicht aendert.
  if (passwordLoginAllowedByEnv()) return true;
  let hasLinkedSsoAccount = true;
  try {
    const db_ = database || db.get();
    // Ein verknuepfter ADMINISTRATOR, nicht irgendein verknuepftes Konto.
    // Meldet sich in einem bestehenden Haushalt als Erstes ein gewoehnliches
    // Mitglied per SSO an, waere der Riegel sonst sofort zu - und der Admin,
    // dessen Konto mangels eindeutiger verifizierter Adresse nie verknuepft
    // wurde, kaeme nach Ablauf seiner Sitzung nicht mehr an seine eigene
    // Verwaltung. Der Weg hinein muss fuer den offen bleiben, der ihn wieder
    // aufmachen koennte.
    hasLinkedSsoAccount = !!db_
      .prepare("SELECT 1 FROM users WHERE oidc_sub IS NOT NULL AND role = 'admin' LIMIT 1").get();
  } catch (err: any) {
    // Eine Datenbank, die gerade nicht antwortet, darf niemanden aussperren.
    log.warn('SSO-Verknuepfungspruefung fehlgeschlagen:', err?.message || err);
    return true;
  }
  return passwordLoginAllowedByEnv({ hasLinkedSsoAccount });
}

/**
 * Ist dieses Konto ein Gast aus den geteilten Ausgaben? (#847)
 *
 * Solche Konten legt ein Admin fuer externe Personen an - Mitfahrer, Freunde,
 * Nachbarn - und vergibt ihnen dabei ein Passwort. Sie gehoeren nicht zum
 * Haushalt und tauchen in dessen Identitaetsanbieter nicht auf, also nimmt
 * `AUTH_ALLOW_PASSWORD_LOGIN` sie nicht mit.
 *
 * @param {number} userId
 * @returns {boolean}
 */
export function isSplitExpenseGuest(userId: number, database: ReturnType<typeof db.get> | null = null) {
  try {
    return !!(database || db.get())
      .prepare('SELECT 1 FROM split_expense_guest_users WHERE user_id = ?').get(userId);
  } catch {
    // Fehlt die Tabelle (aeltere Testschemata), gibt es auch keine Gaeste.
    return false;
  }
}

/**
 * Gibt es ueberhaupt einen solchen Gast? (#962)
 *
 * Die Ausnahme oben ist eine Antwort auf eine Frage, die nur ein Haushalt mit
 * geteilten Ausgaben stellt. Ohne einen einzigen Gast zeigt die Anmeldeseite
 * sonst einen Weg hinein, den niemand gehen kann - und wer `AUTH_ALLOW_PASSWORD_LOGIN=false`
 * gesetzt hat, liest ihn als Sicherheitsluecke statt als Ausnahme.
 *
 * Die Antwort ist EIN Bit und bleibt eins: sie sagt "es gibt welche", nie wer
 * oder wie viele. `LIMIT 1` haelt bei der ersten Zeile an, `idx_split_guest_group`
 * deckt die Tabelle.
 *
 * @param {object} [database]  fuer Tests; sonst die laufende Instanz
 * @returns {boolean}
 */
export function hasSplitExpenseGuests(database: ReturnType<typeof db.get> | null = null) {
  try {
    return !!(database || db.get())
      .prepare('SELECT 1 FROM split_expense_guest_users LIMIT 1').get();
  } catch {
    // Fehlt die Tabelle (aeltere Testschemata), gibt es auch keine Gaeste.
    return false;
  }
}

/**
 * Liest ein Konto so, wie die Verwaltungsoberflaeche es braucht: oeffentliche
 * Felder PLUS `sso_only` (#847).
 *
 * Die Familienverwaltung uebernimmt die Antwort von POST/PATCH direkt in ihre
 * Mitgliederliste. Faehrt `sso_only` darin nicht mit, zeigt der Umschalter
 * unmittelbar nach dem Anlegen AUS, obwohl das Konto kein Passwort hat - und
 * die naechste beliebige Aenderung schickt `sso_only: false` mit, was der
 * Server ohne Passwort abweist. Der Fehler erschiene dann an einer Stelle, die
 * mit der Ursache nichts zu tun hat.
 *
 * Nur fuer die beiden Admin-Routen gedacht; `GET /users` entscheidet die
 * Sichtbarkeit selbst, weil es auch Nicht-Admins bedient.
 *
 * @param {number|bigint} userId
 * @returns {object|undefined}
 */
export function adminUserRow(userId: number | bigint) {
  return db.get()
    .prepare(`SELECT ${USER_PUBLIC_COLUMNS}, (password_hash = ?) AS sso_only,
              (CASE WHEN oidc_provider = ? THEN oidc_sub END) AS homeassistant_user_id FROM users WHERE id = ?`)
    .get(OIDC_PASSWORD_SENTINEL, homeAssistantProviderKey(), userId);
}

/**
 * Unter welchem `oidc_provider` die Home-Assistant-Anmeldung ihre Konten
 * ablegt: der feste `iss`, den completeHomeAssistantLogin liefert (nicht die
 * URL, damit ein Umzug von Home Assistant die Bindungen nicht versteckt).
 * `null`, wenn Home Assistant nicht die SSO-Quelle ist - dann zeigt die
 * Verwaltung keine ID.
 */
export function homeAssistantProviderKey() {
  return ssoProvider() === 'homeassistant' ? HOMEASSISTANT_PROVIDER_KEY : null;
}

// Die beiden Absagen von `assertSsoOnlyAllowed`, die ein Admin im Formular
// erreicht (#1909): das Formular kennt weder die Adressen der anderen
// Mitglieder noch prueft es, ob eine Adresse eingetragen ist.
export const SSO_ONLY_NEEDS_OIDC = 'An account without a password requires OIDC to be configured.';
export const SSO_ONLY_NEEDS_EMAIL = 'An account without a password needs an email address, so the first SSO sign-in can link it.';
export const SSO_ONLY_EMAIL_AMBIGUOUS = 'This email address already belongs to another member, so SSO could not tell the accounts apart.';

/**
 * Die Absage von `assertSsoOnlyAllowed` als 400, mit dem Grund der beiden
 * Faelle, die ein Admin erreicht. Die anderen (OIDC nicht eingerichtet,
 * Passwort und `sso_only` zugleich) schickt nur ein Aufrufer der API: der
 * Schalter steht nur bei eingerichtetem SSO, und an ihm verschwindet das
 * Passwortfeld. Die Gruende als Literale: `test:api` fuehrt jede Stelle, an der
 * ein `reason` durch eine Variable gereicht wird.
 */
export function refuseSsoOnly(res: any, message: string) {
  if (message === SSO_ONLY_NEEDS_EMAIL) {
    return res.status(400).json({ error: message, code: 400, reason: 'members_sso_email_required' });
  }
  if (message === SSO_ONLY_EMAIL_AMBIGUOUS) {
    return res.status(400).json({ error: message, code: 400, reason: 'members_sso_email_ambiguous' });
  }
  return res.status(400).json({ error: message, code: 400 });
}

/**
 * Prueft, ob ein Konto ohne Passwort gefuehrt werden darf (#847).
 *
 * Zwei Bedingungen, beide aus demselben Grund - ein Konto ohne Passwort und
 * ohne SSO ist ein Konto, in das niemand hineinkommt:
 *
 * - OIDC muss konfiguriert sein. Sonst legte der Admin ein totes Konto an.
 * - Passwort und `sso_only` schliessen sich aus. Kaeme beides, muesste der
 *   Server raten, welches der beiden der Admin ernst gemeint hat.
 *
 * @param {boolean} ssoOnly
 * @param {string|undefined} password
 * @returns {string|null} Fehlermeldung oder null
 */
export function assertSsoOnlyAllowed(ssoOnly: boolean, password: string | undefined, { linked = false, email = null, excludeUserId = null }: { linked?: boolean; email?: string | null; excludeUserId?: number | null } = {}) {
  if (!ssoOnly) return null;
  if (!isOidcEnabled()) {
    return SSO_ONLY_NEEDS_OIDC;
  }
  if (password) {
    return 'An account without a password cannot be given a password at the same time.';
  }
  // Ein Konto ohne Passwort muss auf einem Weg ERREICHBAR bleiben, und es gibt
  // genau zwei: es ist bereits mit dem Anbieter verknuepft, oder die erste
  // SSO-Anmeldung findet es. Letzteres laeuft ausschliesslich ueber eine
  // verifizierte E-Mail-Adresse - ein gleicher Benutzername verknuepft aus
  // gutem Grund NICHT (sonst naehme sich jeder, der sich im IdP "admin" nennt,
  // das lokale Admin-Konto). Ohne beides entstuende ein Konto, in das niemand
  // hineinkommt: mit OIDC_ALLOW_SIGNUP=false wird die Person abgewiesen, mit
  // Signup bekommt sie ein ZWEITES Konto und dieses bleibt leer zurueck.
  if (linked) return null;
  const address = String(email || '').trim();
  if (!address) {
    return SSO_ONLY_NEEDS_EMAIL;
  }
  // Und sie muss dieses eine Konto meinen: `findOrCreateOidcUser` verknuepft
  // nur bei GENAU einem Treffer und laesst zwei Kandidaten unangetastet.
  //
  // Die Bedingung ist bewusst dieselbe wie dort - dieselbe Funktion
  // (`ssoLinkCandidates`: Leerraum, Schreibweise, die Zweitadressen aus
  // `contact_emails`, ohne Gaeste). Eine engere Pruefung hier waere
  // schlimmer als keine: sie gaebe gruenes Licht fuer genau die Faelle, an
  // denen der Linker spaeter scheitert (andere Gross-/Kleinschreibung, oder
  // dieselbe Adresse als Zweitadresse eines anderen Mitglieds), und das Konto
  // stuende dann ohne Passwort und ohne Verknuepfung da.
  const clash = ssoLinkCandidates(db.get(), address, { excludeUserId }).length > 0;
  if (clash) {
    return SSO_ONLY_EMAIL_AMBIGUOUS;
  }
  return null;
}
