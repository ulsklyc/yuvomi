/**
 * Modul: Auth - OIDC-Konten
 * Zweck: ein Konto zu den validierten Claims einer SSO-Anmeldung finden,
 *        verknuepfen oder anlegen, und eine Verknuepfung setzen oder loesen.
 *        Ohne Zustand; die Datenbank kommt als Parameter.
 * Abhängigkeiten: server/db/tx.ts, server/services/oidc.js, server/api/formats.ts,
 *        server/auth/users-shared.ts
 */

import { withTx } from '../db/tx.ts';
import { MAX_TITLE } from '../api/formats.ts';
import {
  isOidcEnabled,
  isOidcSignupAllowed,
  isPasswordLoginEnabled as passwordLoginAllowedByEnv,
  isSsoOnlyAccount,
  OIDC_PASSWORD_SENTINEL,
} from '../services/oidc.js';
import { avatarColors, canSignIn, invalidateUserSessions, ssoLinkCandidates, syncFamilyMemberArtifacts } from './users-shared.ts';
import { recordSsoProvider } from './sso-provider.ts';
import { recordSignInChange, sendSignInChangePush } from '../services/sign-in-changes.js';

// `Database` aus ../authorize/catalog.ts tippt `.get()` als `unknown` und braeche
// in dieser Datei jeden Property-Zugriff; ohne db-Import bleibt sie `any`.
type SqliteConnection = any;

type OidcClaims = {
  sub: string;
  iss?: string;
  email?: string;
  email_verified?: unknown;
  name?: string;
  preferred_username?: string;
  username?: string;
};

/**
 * What the provider says about the address: verified, not verified, or nothing at
 * all (`null`). Some providers write the claim as a string. Anything that is
 * neither a yes nor missing is a no, never "nothing said": the opt-in
 * OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM covers a missing claim only.
 */
function emailVerified(claim: unknown): boolean | null {
  if (claim === undefined || claim === null) return null;
  return claim === true || claim === 'true';
}

/**
 * Bringt einen Claim-Wert auf das app-weite Username-Format
 * `[a-zA-Z0-9._-]{3,64}` (siehe die Prüfungen in /setup, /invites und den
 * User-Routen). Fremde Zeichen (`@` aus Synology-`sub`s, Leerzeichen, Umlaute)
 * werden zu Bindestrichen, Diakritika vorher transliteriert. Ergibt der Wert
 * weniger als drei verwertbare Zeichen, liefert die Funktion `null`, damit der
 * nächste Kandidat greift.
 *
 * @param {unknown} raw
 * @returns {string|null}
 */
function sanitizeOidcUsername(raw: unknown) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .slice(0, 64)
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned.length >= 3 ? cleaned : null;
}

/**
 * Findet oder erstellt einen User anhand der (validierten) OIDC-Claims.
 *
 * Identität primär über den (kryptografisch validierten) `sub`. Existiert kein
 * sub-Match, wird ein bestehender lokaler Account NUR verknüpft, wenn der IdP
 * `email_verified: true` liefert UND genau ein Kandidat (`ssoLinkCandidates`)
 * die E-Mail führt UND dessen Adresse nur ein Admin gesetzt haben kann. Ohne
 * verifizierte E-Mail wird ein separater Account angelegt - Linking auf
 * unverifizierte E-Mails wäre ein Account-Takeover-Vektor.
 *
 * Zwei Fälle weisen die Anmeldung ab, statt zu raten (GHSA-6pmj-w42g-g6qv):
 * - mehrere Kandidaten (`oidc_email_ambiguous`): welches Konto gemeint ist,
 *   weiß nur ein Admin. Früher entstand hier still ein neues Konto, das den
 *   `sub` für immer band.
 * - genau ein Kandidat, aber ein Mitgliedskonto mit Passwort
 *   (`oidc_link_required`): dessen Adresse kann das Mitglied selbst gesetzt
 *   haben, auch die einer fremden Person. Die Person verknüpft dann angemeldet
 *   unter Einstellungen → Konto (#832), oder ein Admin stellt das Konto auf
 *   „Nur SSO-Anmeldung". Verknüpft wird über die Adresse nur ein Konto ohne
 *   Passwort oder ein Admin-Konto - deren Adresse kann nur ein Admin gesetzt
 *   haben.
 * Rückgabe dann `{ refused, accountIds }` statt einer users-Zeile.
 *
 * Ausnahme: `OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM=true` - Opt-in für IdPs, die
 * den Claim zwar weglassen, aber nur verifizierte Adressen ausgeben. Nur setzen,
 * wenn der IdP vollständig unter eigener Kontrolle steht und keine
 * unverifizierten E-Mails zulässt. Das Opt-in deckt NUR den fehlenden Claim: ein
 * ausdrückliches `email_verified: false` verknüpft nie. Authentik ist dafür kein
 * Beispiel - sein Standard-Mapping sendete bis 2025.10 `true` und sendet seither
 * `false`, weggelassen hat es den Claim nicht (#1780).
 *
 * Mit `OIDC_ALLOW_SIGNUP=false` entfällt ausschließlich der letzte Schritt, das
 * Anlegen (#654); die Rückgabe ist dann `null`. Erkennen und Verknüpfen laufen
 * unverändert, sonst käme auch niemand mehr hinein, den der Admin von Hand
 * angelegt hat.
 *
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {{ sub: string, iss?: string, email?: string, email_verified?: boolean, name?: string, preferred_username?: string, username?: string }} claims
 * @returns {{ id: number, role: string, [key: string]: any }|{ refused: string, accountIds: number[] }|null}
 *   `{ refused: 'setup_required' }`, solange es noch gar kein Konto gibt.
 *   `null`, wenn das Konto neu wäre und die automatische Kontoerstellung
 *   abgeschaltet ist; `{ refused }` mit dem Redirect-Grund, wenn die Adresse
 *   kein Konto eindeutig und sicher benennt.
 */
export function findOrCreateOidcUser(database: SqliteConnection, claims: OidcClaims, { userAgent }: { userAgent?: string } = {}) {
  const verified = emailVerified(claims.email_verified);
  const { sub, iss, name, preferred_username, username: usernameClaim } = claims;
  // Die Adresse EINMAL normalisieren und denselben Wert fuers Verknuepfen und
  // fuer den Kontakt nehmen: verglich die Verknuepfung die rohe Adresse und
  // speicherte der Kontakt die getrimmte, verfehlte `'  a@x.de '` das lokale
  // Konto, und der Haushalt hatte zwei Mitglieder mit derselben Adresse (#1357).
  const email = typeof claims.email === 'string' ? (claims.email.trim() || undefined) : claims.email;

  // Der Issuer aus dem validierten ID-Token kennt sich selbst am besten; OIDC_ISSUER
  // ist nur der konfigurierte Einstiegspunkt und kann davon abweichen (CNAME o. Ä.).
  const provider = iss || process.env.OIDC_ISSUER || null;

  // 1. Bestehenden OIDC-Nutzer über den eindeutigen sub finden
  const existing = database.prepare('SELECT * FROM users WHERE oidc_sub = ?').get(sub);
  if (existing) return recordSsoProvider(database, existing, provider);

  // 2. Linking an bestehenden lokalen Account — ausschließlich bei verifizierter
  //    E-Mail oder explizitem Opt-in via OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM.
  //    Family-User-E-Mails hängen an contacts.email (Primär); eine weitere
  //    Adresse (contact_emails.value) zählt nur bei Admins. Wer in Frage kommt, sagt
  //    `ssoLinkCandidates` (dieselbe Funktion fragt `assertSsoOnlyAllowed`):
  //    noch nicht gebundene Konten ohne die Gäste der geteilten Ausgaben, über
  //    die eine Regel aus utils/email-match.js (Leerraum, Tab, NBSP, A-Z).
  const trustMissingVerified = process.env.OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM === 'true';
  if (email && (verified === true || (trustMissingVerified && verified === null))) {
    const candidates = ssoLinkCandidates(database, email);

    // Mehrere Konten tragen die Adresse: abweisen, nicht raten und nicht still
    // ein drittes Konto anlegen. Ein neues Konto bände den sub für immer, und
    // jede spätere Anmeldung landete dort - auch nachdem die Doppelung
    // behoben ist. Das gilt unabhängig von OIDC_ALLOW_SIGNUP.
    if (candidates.length > 1) {
      return { refused: 'oidc_email_ambiguous', accountIds: candidates };
    }

    if (candidates.length === 1) {
      const account = database.prepare('SELECT * FROM users WHERE id = ?').get(candidates[0]);
      // Ein Konto, das sich nicht anmelden darf, wird nicht verknuepft: es
      // truege sonst den sub, und jede weitere Anmeldung faende es schon in
      // Schritt 1. Zurueck kommt es trotzdem, unverknuepft - der Callback weist
      // es mit eigenem Grund ab, statt derselben Person ein Ersatzkonto anzulegen.
      if (!canSignIn(database, account.id)) return account;
      // UEBER DIE ADRESSE VERKNUEPFT NUR EIN KONTO, DESSEN ADRESSE NIEMAND
      // AUSSER EINEM ADMIN GESETZT HABEN KANN. Die Adressen eines Mitglieds-
      // Kontakts aendern nur die Person selbst und ein Admin
      // (services/contact-identity.js). Also:
      // - ein Konto ohne Passwort: ohne Passwort und ohne sub kommt niemand
      //   hinein, der die Adresse am eigenen Profil aendern koennte;
      // - ein Admin-Konto: die Person selbst IST Admin.
      // Die Adresse eines Mitglieds-Kontos MIT Passwort pflegt das Mitglied
      // selbst - auch auf die Adresse einer Person, die sich erst noch per SSO
      // anmeldet, und deren erste Anmeldung landete dann im Konto des
      // Mitglieds, das das Passwort kennt. Dieses Konto verknuepft deshalb nur
      // angemeldet (Einstellungen → Konto, #832) oder nachdem ein Admin es auf
      // „Nur SSO-Anmeldung" gestellt hat. Abgewiesen wird mit eigenem Grund,
      // damit niemand still ein zweites Konto bekommt.
      if (!isSsoOnlyAccount(account.password_hash) && account.role !== 'admin') {
        return { refused: 'oidc_link_required', accountIds: candidates };
      }
      // Ein neuer SSO-Weg in ein bestehendes Konto - ohne dass dort jemand
      // angemeldet war. Genau den soll der Verlauf melden (#3002, Uebernahme).
      withTx(database, () => {
        database.prepare(
          'UPDATE users SET oidc_sub = ?, oidc_provider = ? WHERE id = ?',
        ).run(sub, provider, account.id);
        recordSignInChange(database, account.id, 'oidc_linked', userAgent);
      });
      sendSignInChangePush(database, account.id, 'oidc_linked', undefined);
      return database.prepare('SELECT * FROM users WHERE id = ?').get(account.id);
    }
  }

  // 3. Ab hier waere das Konto NEU - und genau hier endet der Weg, wenn die
  //    automatische Kontoerstellung abgeschaltet ist (#654). Das Gate steht
  //    bewusst hinter der Verknuepfung und nicht vor Schritt 1: ein bereits
  //    verknuepftes oder von Hand angelegtes Konto ist eine Entscheidung, die
  //    jemand getroffen hat, und die soll der Schalter nicht zuruecknehmen.
  if (!isOidcSignupAllowed()) return null;

  //    Vor der Einrichtung legt SSO KEIN Konto an: das erste Konto ist der
  //    Administrator aus /setup, und sobald irgendein Konto existiert, ist
  //    /setup gesperrt. Ein per SSO angelegtes Mitglied waere sonst das erste
  //    Konto, und der Haushalt stuende ohne jeden Administrator da.
  if (!database.prepare('SELECT 1 FROM users LIMIT 1').get()) {
    return { refused: 'setup_required', accountIds: [] };
  }

  // 4. Eindeutigen username ableiten (Kollision mit bestehenden Usernamen vermeiden).
  //    Reihenfolge: preferred_username (Standard-Claim) → username (non-standard,
  //    u. a. Synology DSM SSO) → sub. Die E-Mail ist bewusst KEIN Kandidat (#653):
  //    sie ist bei geteilten Familien-Adressen nicht eindeutig, vermischt Kontaktdaten
  //    mit dem Identifikator und trägt den Domain-Teil unnötig in den Namen.
  const base = sanitizeOidcUsername(preferred_username)
    ?? sanitizeOidcUsername(usernameClaim)
    ?? sanitizeOidcUsername(sub)
    ?? 'oidc-user';
  let username = base;
  for (let n = 1; database.prepare('SELECT 1 FROM users WHERE username = ?').get(username); n++) {
    const suffix = `-${n}`;
    username = base.slice(0, 64 - suffix.length) + suffix;
  }

  const display_name = (name || preferred_username || usernameClaim || email || username).slice(0, 128);
  const avatar_color = avatarColors[Math.floor(Math.random() * avatarColors.length)];

  // 5. Der Kontakt entsteht wie auf jedem anderen Anlageweg (#1357, D#1254):
  //    Einladung, Ersteinrichtung und Admin rufen `syncFamilyMemberArtifacts`
  //    in DERSELBEN Transaktion wie das INSERT, sonst kennt der Haushalt die
  //    Adresse des neuen Mitglieds nicht. Uebernommen werden nur Name und eine
  //    VERIFIZIERTE Adresse - strikt, was der Anbieter bestätigt, das Opt-in
  //    OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM gilt dem Verknuepfen, nicht dem
  //    Kontakt. Kein Bild (eine fremde URL, die CSP laesst nur eigene Bilder
  //    zu), kein Geburtsdatum (ein Geburtstag, den die Person hier nie
  //    eingetragen hat) und bewusst nur hier, beim ANLEGEN: Schritt 1 gibt ein
  //    bekanntes Konto unveraendert zurueck, bis D#848 den Abgleich regelt.
  const contactEmail = verified === true && typeof email === 'string' && email.length <= MAX_TITLE
    ? email
    : undefined;

  // oidc_provider = Issuer-URL (zukunftssicher für mehrere Provider)
  const userId = withTx(database, () => {
    const result = database.prepare(`
      INSERT INTO users (username, display_name, password_hash, avatar_color, role, oidc_sub, oidc_provider)
      VALUES (?, ?, ?, ?, 'member', ?, ?)
    `).run(username, display_name, OIDC_PASSWORD_SENTINEL, avatar_color, sub, provider);
    syncFamilyMemberArtifacts(database, result.lastInsertRowid, {
      displayName: display_name,
      email: contactEmail,
      actorUserId: result.lastInsertRowid,
    });
    return result.lastInsertRowid;
  });

  return database.prepare('SELECT * FROM users WHERE id = ?').get(userId);
}

/**
 * Verknüpft ein OIDC-Konto mit einem bereits angemeldeten lokalen Konto (#832).
 *
 * Die automatische Zuordnung greift nur über den `sub` oder eine verifizierte
 * E-Mail; gleiche Benutzernamen zählen bewusst nicht, sonst nähme sich jeder,
 * der sich im IdP `admin` nennt, das lokale Admin-Konto. Wer beide Konten
 * wirklich besitzt, hatte damit aber gar keinen Weg: er bekam bei der ersten
 * SSO-Anmeldung ein zweites Konto (`test1-1`), seine Daten blieben im ersten.
 *
 * Diesen Weg geht der Nutzer deshalb selbst und angemeldet: die Session belegt
 * das lokale Konto, der validierte `sub` das entfernte. Beides zusammen ist der
 * Besitznachweis, den ein gleicher Benutzername nie erbracht hat.
 *
 * @returns {{ ok: true } | { ok: false, reason: 'user_gone'|'already_linked'|'sub_taken' }}
 */
export function linkOidcAccount(
  database: SqliteConnection, userId: number,
  { sub, iss, userAgent }: { sub: string; iss?: string; userAgent?: string },
) {
  const user = database.prepare('SELECT id, oidc_sub, oidc_provider FROM users WHERE id = ?').get(userId);
  if (!user) return { ok: false, reason: 'user_gone' };

  // Schon verknüpft: denselben sub erneut zu binden ist folgenlos, ein anderer
  // wäre ein stiller Wechsel des Zugangs - der gehört über das Lösen.
  if (user.oidc_sub) {
    if (user.oidc_sub !== sub) return { ok: false, reason: 'already_linked' };
    recordSsoProvider(database, user, iss || process.env.OIDC_ISSUER || null);
    return { ok: true };
  }

  // Der sub ist der Identitätsanker: hinge er an zwei Konten, entschiede die
  // Zeilenreihenfolge, wer sich damit anmeldet.
  const taken = database.prepare('SELECT id FROM users WHERE oidc_sub = ?').get(sub);
  if (taken) return { ok: false, reason: 'sub_taken' };

  withTx(database, () => {
    database.prepare('UPDATE users SET oidc_sub = ?, oidc_provider = ? WHERE id = ?')
      .run(sub, iss || process.env.OIDC_ISSUER || null, userId);
    recordSignInChange(database, userId, 'oidc_linked', userAgent);
  });
  // Der Rueckweg vom Anbieter traegt keinen Fingerprint: alle Geraete hoeren es.
  sendSignInChangePush(database, userId, 'oidc_linked', undefined);
  return { ok: true };
}

/**
 * Löst eine Verknüpfung wieder.
 *
 * Verweigert wird das nur in dem einen Fall, in dem es den Zugang kostet: ein
 * per SSO angelegtes Konto trägt kein Passwort, sondern den Platzhalter - ohne
 * OIDC käme dort niemand mehr hinein. Erst ein gesetztes Passwort macht das
 * Lösen gefahrlos.
 *
 * @returns {{ ok: true } | { ok: false, reason: 'user_gone'|'not_linked'|'no_password'|'last_sso_admin' }}
 */
export function unlinkOidcAccount(
  database: SqliteConnection, userId: number,
  { userAgent, fingerprint, exceptSid }: { userAgent?: string; fingerprint?: string; exceptSid?: string } = {},
) {
  const user = database
    .prepare('SELECT id, oidc_sub, password_hash FROM users WHERE id = ?').get(userId);
  if (!user) return { ok: false, reason: 'user_gone' };
  if (!user.oidc_sub) return { ok: false, reason: 'not_linked' };
  if (isSsoOnlyAccount(user.password_hash)) return { ok: false, reason: 'no_password' };

  // Mit SSO als einzigem Weg hinein haengt der Zustand des ganzen Haushalts an
  // den verknuepften Administratoren (#847): faellt der letzte weg, sieht die
  // Regel null verknuepfte Admins, faellt fail-open und macht Anmeldeformular,
  // Anmelderoute und Passwort-Reset wieder auf. Das darf kein einzelnes
  // Mitglied an seinem eigenen Konto ausloesen - und es geschaehe still, ohne
  // Aenderung an der Umgebung und ohne Neustart.
  //
  // Der eigene Zugang ist dabei NICHT das Argument: dieses Konto traegt ein
  // Passwort (die Zeile darueber), es sperrt sich also nicht selbst aus. Es
  // ginge um die Einstellung des Betreibers.
  if (!passwordLoginAllowedByEnv() && isOidcEnabled()) {
    const self = database.prepare('SELECT role FROM users WHERE id = ?').get(userId);
    if (self?.role === 'admin') {
      const otherAdmin = database.prepare(`
        SELECT 1 FROM users
        WHERE oidc_sub IS NOT NULL AND role = 'admin' AND id != ?
        LIMIT 1
      `).get(userId);
      if (!otherAdmin) return { ok: false, reason: 'last_sso_admin' };
    }
  }

  withTx(database, () => {
    database.prepare('UPDATE users SET oidc_sub = NULL, oidc_provider = NULL WHERE id = ?').run(userId);
    recordSignInChange(database, userId, 'oidc_unlinked', userAgent);
    // Whoever came in over the link that is gone does not stay signed in.
    invalidateUserSessions(userId, exceptSid as string, database);
  });
  sendSignInChangePush(database, userId, 'oidc_unlinked', fingerprint);
  return { ok: true };
}
