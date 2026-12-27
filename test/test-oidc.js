/**
 * Tests: OIDC/SSO-Integration
 * Ausführen: node test-oidc.js
 */
import { DatabaseSync } from 'node:sqlite';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { openSchemaDb, withTransaction } from './helpers/schema-db.js';
import signInChangesMigration from '../server/migrations/0290.ts';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message || 'Assertion fehlgeschlagen');
}

// ─── Hilfsfunktion: Schema-DB aufbauen ───────────────────────────────────────

function buildSchemaDb() {
  // volles Schema aus der Baseline (test/helpers/schema-db.js)
  return openSchemaDb();
}

console.log('\n[OIDC-Test] Migration v42 — Schema\n');

test('users-Tabelle hat oidc_sub-Spalte', () => {
  const db = buildSchemaDb();
  const cols = db.prepare("PRAGMA table_info(users)").all();
  const colNames = cols.map(c => c.name);
  assert(colNames.includes('oidc_sub'), `oidc_sub fehlt in: ${colNames.join(', ')}`);
});

test('users-Tabelle hat oidc_provider-Spalte', () => {
  const db = buildSchemaDb();
  const cols = db.prepare("PRAGMA table_info(users)").all();
  const colNames = cols.map(c => c.name);
  assert(colNames.includes('oidc_provider'), `oidc_provider fehlt in: ${colNames.join(', ')}`);
});

test('Eindeutiger Index idx_users_oidc_sub existiert', () => {
  const db = buildSchemaDb();
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_users_oidc_sub'").get();
  assert(idx !== undefined, 'Index idx_users_oidc_sub nicht gefunden');
});

test('OIDC-Nutzer kann ohne Passwort angelegt werden', () => {
  const db = buildSchemaDb();
  db.exec(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, oidc_sub, oidc_provider)
    VALUES ('oidcuser', 'OIDC User', '$oidc$', '#007AFF', 'member', 'sub-abc-123', 'oidc')
  `);
  const user = db.prepare("SELECT * FROM users WHERE oidc_sub = 'sub-abc-123'").get();
  assert(user !== undefined, 'Nutzer nicht gefunden');
  assert(user.password_hash === '$oidc$', `Falscher password_hash: ${user.password_hash}`);
});

test('oidc_sub ist unique — doppelter sub wird abgelehnt', () => {
  const db = buildSchemaDb();
  db.exec(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, oidc_sub, oidc_provider)
    VALUES ('user1', 'User One', '$oidc$', '#007AFF', 'member', 'sub-duplicate', 'oidc')
  `);
  let threw = false;
  try {
    db.exec(`
      INSERT INTO users (username, display_name, password_hash, avatar_color, role, oidc_sub, oidc_provider)
      VALUES ('user2', 'User Two', '$oidc$', '#34C759', 'member', 'sub-duplicate', 'oidc')
    `);
  } catch {
    threw = true;
  }
  assert(threw, 'UNIQUE-Verletzung auf oidc_sub hätte einen Fehler werfen müssen');
});

// ─── isOidcEnabled ────────────────────────────────────────────────────────────
// Hinweis: Da server/services/oidc.js process.env beim Import liest,
// setzen wir die Vars vor dem Import und testen synchron.

console.log('\n[OIDC-Test] isOidcEnabled\n');

// Alle vier Vars gesetzt → aktiviert
{
  process.env.OIDC_ISSUER         = 'https://idp.example.com';
  process.env.OIDC_CLIENT_ID      = 'oikos';
  process.env.OIDC_CLIENT_SECRET  = 'secret';
  process.env.OIDC_REDIRECT_URI   = 'https://app.example.com/callback';

  const { isOidcEnabled } = await import('../server/services/oidc.js');

  test('isOidcEnabled() → true wenn alle vier Vars gesetzt', () => {
    assert(isOidcEnabled() === true, 'Erwartet true');
  });

  delete process.env.OIDC_CLIENT_SECRET;

  test('isOidcEnabled() → false wenn OIDC_CLIENT_SECRET fehlt', () => {
    assert(isOidcEnabled() === false, 'Erwartet false');
  });

  delete process.env.OIDC_ISSUER;
  delete process.env.OIDC_CLIENT_ID;
  delete process.env.OIDC_REDIRECT_URI;
}

// ─── findOrCreateOidcUser ─────────────────────────────────────────────────────

console.log('\n[OIDC-Test] findOrCreateOidcUser\n');

// Seiteneffekte von server/auth.js neutralisieren, bevor importiert wird:
process.env.SESSION_SECRET = 'test-oidc-secret-minimum-32-chars-xx';
process.env.SESSION_SECURE = 'false';

const { _setTestDatabase } = await import('../server/db.js');
const sessionDb = buildSchemaDb(); // volles Schema aus der Baseline (test/helpers/schema-db.js); die sessions-Tabelle legt der BetterSQLiteStore-Konstruktor selbst per CREATE TABLE IF NOT EXISTS an
_setTestDatabase(sessionDb);

const { findOrCreateOidcUser, assertSsoOnlyAllowed } = await import('../server/auth.js');

function buildOidcTestDb({ withAdmin = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  // Minimales Schema für findOrCreateOidcUser-Tests
  db.exec(`
    CREATE TABLE users (deactivated_at TEXT, 
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT UNIQUE NOT NULL,
      display_name  TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      avatar_color  TEXT NOT NULL DEFAULT '#007AFF',
      role          TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('admin','member')),
      family_role   TEXT,
      avatar_data   TEXT,
      oidc_sub      TEXT,
      oidc_provider TEXT,
      created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE UNIQUE INDEX idx_users_oidc_sub ON users(oidc_sub) WHERE oidc_sub IS NOT NULL;
    CREATE TABLE split_expense_guest_users (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE housekeeping_workers (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE
    );
    -- Die dritte Markierungstabelle neben Personal und Gaesten (#1208). Sie
    -- steht hier, weil canSignIn() sie liest: ein Wandtablett meldet sich nicht
    -- an, weder mit Passwort noch ueber SSO. Das ist die EINZIGE Stelle, an der
    -- eine fremde Suite die Tabelle braucht - die Rechteaufloesung bekommt ihre
    -- Antwort seit dem Umbau vom Aufrufer, nicht aus der Datenbank.
    CREATE TABLE display_accounts (
      user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE TABLE contacts (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL,
      category       TEXT,
      phone          TEXT,
      email          TEXT,
      family_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE
    );
    -- Ein neues SSO-Konto bekommt seinen Kontakt ueber syncFamilyMemberArtifacts
    -- (#1357); die Funktion fragt dabei auch nach einem Geburtstag.
    CREATE TABLE birthdays (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      family_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE contact_emails (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      label      TEXT,
      value      TEXT NOT NULL,
      is_primary INTEGER NOT NULL DEFAULT 0
    );
    -- Das Loesen beendet die anderen Zugaenge des Kontos (invalidateUserSessions).
    CREATE TABLE sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expired_at INTEGER NOT NULL);
    CREATE TABLE api_tokens (kind TEXT, subject_user_id INTEGER, revoked_at TEXT);
    CREATE TABLE device_pairing_codes (user_id INTEGER, used_at TEXT);
    CREATE TABLE password_resets (user_id INTEGER);
  `);
  // Der Verlauf der Anmeldemethoden (#3002): Verknuepfen und Loesen schreiben
  // dorthin. Aus der echten Migration, keine Handkopie.
  db.exec(signInChangesMigration.up);
  // node:sqlite kennt kein `transaction()` wie better-sqlite3; findOrCreateOidcUser
  // legt Konto und Kontakt in einer Transaktion an (#1357). withTransaction()
  // bildet es ueber withTx() nach (Commit, bei Wurf Rollback und weiterwerfen).
  const wrapped = withTransaction(db);
  // Der Administrator aus /setup: vor ihm legt SSO kein Konto an.
  if (withAdmin) {
    wrapped.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('setup-admin', 'Setup Admin', 'x', 'admin')").run();
  }
  return wrapped;
}

// Legt einen lokalen, noch nicht verknuepften Family-User samt Kontakt-E-Mail
// an. Standard ist das Konto, das ein Admin fuer die erste SSO-Anmeldung
// vorbereitet: OHNE Passwort (`$oidc$`). Nur so eines verknuepft ueber die
// Adresse (GHSA-6pmj-w42g-g6qv); `{ password: true }` legt ein Konto mit
// Passwort an, dessen Adresse das Mitglied selbst pflegt.
function addLocalUserWithEmail(db, username, email, { password = false, role = 'member' } = {}) {
  const { lastInsertRowid: userId } = db.prepare(
    'INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)',
  ).run(username, username, password ? '$2b$12$fakehash' : '$oidc$', role);
  db.prepare(
    'INSERT INTO contacts (name, email, family_user_id) VALUES (?, ?, ?)',
  ).run(username, email, userId);
  return userId;
}

test('legt neuen Nutzer aus OIDC-Userinfo an', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  const userinfo = { sub: 'new-sub-001', email: 'alice@example.com', name: 'Alice', preferred_username: 'alice' };
  const user = findOrCreateOidcUser(db, userinfo);
  assert(user.oidc_sub === 'new-sub-001', `Falscher oidc_sub: ${user.oidc_sub}`);
  assert(user.display_name === 'Alice', `Falscher display_name: ${user.display_name}`);
  assert(user.password_hash === '$oidc$', `Falscher password_hash: ${user.password_hash}`);
  assert(user.role === 'member', `Falscher role: ${user.role}`);
});

test('findet bestehenden Nutzer über oidc_sub', () => {
  const db = buildOidcTestDb();
  db.exec(`INSERT INTO users (username, display_name, password_hash, oidc_sub, oidc_provider)
           VALUES ('bob', 'Bob', '$oidc$', 'existing-sub-002', 'oidc')`);
  const userinfo = { sub: 'existing-sub-002', email: 'bob@example.com', name: 'Bob' };
  const user = findOrCreateOidcUser(db, userinfo);
  const count = db.prepare('SELECT count(*) as n FROM users').get();
  assert(count.n === 1, 'Es darf kein zweiter Nutzer angelegt werden');
  assert(user.oidc_sub === 'existing-sub-002', 'Falscher oidc_sub');
});

test('verknüpft bestehenden Account bei verifizierter E-Mail (email_verified=true)', () => {
  const db = buildOidcTestDb();
  const localId = addLocalUserWithEmail(db, 'charlie', 'charlie@example.com');
  const userinfo = { sub: 'link-sub-003', email: 'charlie@example.com', email_verified: true, name: 'Charlie' };
  const user = findOrCreateOidcUser(db, userinfo);
  const count = db.prepare('SELECT count(*) as n FROM users').get();
  assert(count.n === 1, 'Es darf KEIN zweiter Account angelegt werden — Linking erwartet');
  assert(user.id === localId, `Falscher User verknüpft: ${user.id} statt ${localId}`);
  assert(user.oidc_sub === 'link-sub-003', `oidc_sub nicht gesetzt: ${user.oidc_sub}`);
});

test('verknüpft über eine weitere Adresse (contact_emails) nur ein Admin-Konto', () => {
  const db = buildOidcTestDb();
  const userId = addLocalUserWithEmail(db, 'cora', 'cora.primary@example.com', { role: 'admin' });
  const contact = db.prepare('SELECT id FROM contacts WHERE family_user_id = ?').get(userId);
  db.prepare("INSERT INTO contact_emails (contact_id, label, value, is_primary) VALUES (?, 'work', ?, 0)")
    .run(contact.id, 'cora.work@example.com');
  const userinfo = { sub: 'link-sub-sec', email: 'cora.work@example.com', email_verified: true };
  const user = findOrCreateOidcUser(db, userinfo);
  const count = db.prepare('SELECT count(*) as n FROM users').get();
  assert(count.n === 1, 'Sekundär-E-Mail muss verknüpfen, nicht neu anlegen');
  assert(user.id === userId, `Falscher User verknüpft: ${user.id}`);

  // Bei einem Mitglied hat die Person sie selbst eingetragen: kein Beweis.
  const db2 = buildOidcTestDb({ withAdmin: true });
  const memberId = addLocalUserWithEmail(db2, 'carl', 'carl@example.com');
  db2.prepare("INSERT INTO contact_emails (contact_id, label, value) VALUES ((SELECT id FROM contacts WHERE family_user_id = ?), 'work', 'cora.work@example.com')").run(memberId);
  const other = findOrCreateOidcUser(db2, userinfo);
  assert(other.id !== memberId, 'Die weitere Adresse eines Mitglieds verknuepft nicht');
});

test('matcht E-Mail case-insensitiv', () => {
  const db = buildOidcTestDb();
  const localId = addLocalUserWithEmail(db, 'carol', 'Carol@Example.com');
  const userinfo = { sub: 'link-sub-ci', email: 'carol@example.COM', email_verified: true };
  const user = findOrCreateOidcUser(db, userinfo);
  assert(user.id === localId, 'Case-insensitiver E-Mail-Match fehlgeschlagen');
});

test('verknüpft auch, wenn die gespeicherte Adresse Leerraum traegt (primaer und sekundaer)', () => {
  // Der Claim wird getrimmt (#1357), die gespeicherte Seite nicht: ein Kontakt
  // mit ' dora@example.com ' (Kontaktformular, Import) verfehlte das Konto, und
  // der Haushalt bekam ein zweites Mitglied mit derselben Adresse.
  const db = buildOidcTestDb();
  const primaryId = addLocalUserWithEmail(db, 'dora', '  Dora@Example.com ');
  const primary = findOrCreateOidcUser(db, { sub: 'link-sub-ws1', email: 'dora@example.com', email_verified: true });
  assert(primary.id === primaryId, `Primaere Adresse mit Leerraum verfehlt: ${primary.id} statt ${primaryId}`);

  const db2 = buildOidcTestDb();
  const secId = addLocalUserWithEmail(db2, 'ella', 'ella.primary@example.com', { role: 'admin' });
  const contact = db2.prepare('SELECT id FROM contacts WHERE family_user_id = ?').get(secId);
  db2.prepare("INSERT INTO contact_emails (contact_id, label, value, is_primary) VALUES (?, 'work', ?, 0)")
    .run(contact.id, ' ella.work@example.com  ');
  const secondary = findOrCreateOidcUser(db2, { sub: 'link-sub-ws2', email: 'ella.work@example.com', email_verified: true });
  assert(secondary.id === secId, `Sekundaere Adresse mit Leerraum verfehlt: ${secondary.id} statt ${secId}`);
  assert(db2.prepare('SELECT count(*) AS n FROM users').get().n === 1, 'kein zweites Konto');
});

test('verknüpft auch über Tab, CR und geschütztes Leerzeichen (NBSP) in der gespeicherten Adresse', () => {
  // SQLites trim() nimmt nur Leerzeichen weg. Ein Import bringt auch Tab, CR
  // oder NBSP mit - beide Seiten laufen deshalb durch dieselbe JS-Regel.
  for (const [i, stored] of ['\tfrida@example.com\r', '\u00a0Frida@Example.com\u00a0'].entries()) {
    const db = buildOidcTestDb();
    const localId = addLocalUserWithEmail(db, `frida${i}`, stored);
    const user = findOrCreateOidcUser(db, { sub: `link-sub-nbsp-${i}`, email: 'frida@example.com', email_verified: true });
    assert(user.id === localId, `Adresse ${JSON.stringify(stored)} verfehlt: ${user.id} statt ${localId}`);
  }
});

test('verknüpft NICHT über Unicode-Faltung (Kelvin-Zeichen statt K)', () => {
  // Klein geschrieben wird nur ASCII, wie SQLites lower(). JS toLowerCase()
  // faltet das Kelvin-Zeichen U+212A zu "k" - eine Adresse, die der Anbieter
  // so meldet, ist aber nicht die gespeicherte ASCII-Adresse.
  const db = buildOidcTestDb();
  const localId = addLocalUserWithEmail(db, 'kate', 'kate@x.de');
  const user = findOrCreateOidcUser(db, { sub: 'link-sub-kelvin', email: '\u212Aate@x.de', email_verified: true });
  assert(user.id !== localId, 'Kelvin-Adresse wurde mit dem ASCII-Konto verknuepft');
  assert(db.prepare('SELECT count(*) AS n FROM users').get().n === 2, 'es entsteht ein eigenes Konto');
});

test('Konto ohne Passwort: die Doppelprüfung sieht dieselbe Adresse mit Leerraum, wie der Linker', () => {
  // Die Pruefung vor `sso_only` muss genau das vorhersagen, woran die
  // Verknuepfung scheitert. Sieht der Linker zwei Konten mit derselben Adresse
  // (eine davon mit Leerraum gespeichert), darf die Pruefung kein drittes,
  // passwortloses Konto mit dieser Adresse durchwinken.
  const saved = {};
  const env = {
    OIDC_ISSUER: 'https://idp.example.com', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET: 's',
    OIDC_REDIRECT_URI: 'https://home.example/api/v1/auth/oidc/callback',
  };
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  try {
    for (const [i, stored] of [' gina@example.com ', '\tGina@Example.com\u00a0'].entries()) {
      const db = buildOidcTestDb();
      _setTestDatabase(db);
      addLocalUserWithEmail(db, `gina${i}`, stored);
      const err = assertSsoOnlyAllowed(true, '', { email: 'gina@example.com' });
      assert(err && /already belongs to another member/.test(err),
        `Adresse ${JSON.stringify(stored)} wurde nicht als belegt erkannt: ${err}`);
    }
  } finally {
    _setTestDatabase(sessionDb);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('verknüpft NICHT bei unverifizierter E-Mail (Takeover-Schutz)', () => {
  const db = buildOidcTestDb();
  addLocalUserWithEmail(db, 'charlie', 'charlie@example.com');
  const userinfo = { sub: 'link-sub-004', email: 'charlie@example.com', email_verified: false, name: 'Charlie' };
  const user = findOrCreateOidcUser(db, userinfo);
  const count = db.prepare('SELECT count(*) as n FROM users').get();
  assert(count.n === 2, 'Ohne email_verified muss ein separater Account entstehen');
  assert(user.oidc_sub === 'link-sub-004', `oidc_sub nicht gesetzt: ${user.oidc_sub}`);
  const local = db.prepare("SELECT * FROM users WHERE username = 'charlie'").get();
  assert(local.oidc_sub === null, 'Unverifizierte E-Mail darf keinen Account übernehmen');
});

test('verknüpft NICHT wenn email_verified fehlt (Standard — sicherer Default)', () => {
  delete process.env.OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM;
  const db = buildOidcTestDb();
  addLocalUserWithEmail(db, 'charlie', 'charlie@example.com');
  const userinfo = { sub: 'link-sub-005', email: 'charlie@example.com' }; // kein email_verified
  findOrCreateOidcUser(db, userinfo);
  const count = db.prepare('SELECT count(*) as n FROM users').get();
  assert(count.n === 2, 'Fehlendes email_verified darf ohne Opt-in nicht verknüpfen');
});

test('verknüpft wenn email_verified fehlt und OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM=true', () => {
  process.env.OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM = 'true';
  const db = buildOidcTestDb();
  addLocalUserWithEmail(db, 'charlie', 'charlie@example.com');
  const userinfo = { sub: 'link-sub-005b', email: 'charlie@example.com' }; // kein email_verified
  const user = findOrCreateOidcUser(db, userinfo);
  const count = db.prepare('SELECT count(*) as n FROM users').get();
  assert(count.n === 1, 'Mit Opt-in soll fehlender Claim verknüpfen');
  assert(user.oidc_sub === 'link-sub-005b', `oidc_sub nicht gesetzt: ${user.oidc_sub}`);
  delete process.env.OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM;
});

test('mehrdeutige E-Mail: abgewiesen, weder verknuepft noch ein neues Konto (GHSA-6pmj-w42g-g6qv)', () => {
  // Bis v2.69.0 entstand hier still ein drittes Konto, das den sub fuer immer
  // band - jede spaetere Anmeldung landete dort, auch nach behobener Doppelung.
  for (const password of [false, true]) {
    const db = buildOidcTestDb();
    const a = addLocalUserWithEmail(db, 'twin-a', 'twins@example.com');
    const b = addLocalUserWithEmail(db, 'twin-b', ' Twins@Example.com', { password });
    const userinfo = { sub: 'link-sub-006', email: 'twins@example.com', email_verified: true };
    const user = findOrCreateOidcUser(db, userinfo);
    assert(user && user.refused === 'oidc_email_ambiguous', `Erwartet oidc_email_ambiguous, war ${JSON.stringify(user)}`);
    assert(JSON.stringify([...user.accountIds].sort()) === JSON.stringify([a, b].map(Number).sort()),
      `das Log braucht die beteiligten Konten: ${user.accountIds}`);
    const count = db.prepare('SELECT count(*) as n FROM users').get();
    assert(count.n === 2, `Es darf kein Konto entstehen, es waren ${count.n}`);
    assert(!db.prepare("SELECT 1 FROM users WHERE oidc_sub = 'link-sub-006'").get(), 'der sub darf nirgends haengen');
  }
});

test('mehrdeutige E-Mail wird auch mit OIDC_ALLOW_SIGNUP=false als Mehrdeutigkeit gemeldet', () => {
  const db = buildOidcTestDb();
  addLocalUserWithEmail(db, 'twin-a', 'twins@example.com');
  addLocalUserWithEmail(db, 'twin-b', 'twins@example.com', { password: true });
  const before = process.env.OIDC_ALLOW_SIGNUP;
  process.env.OIDC_ALLOW_SIGNUP = 'false';
  try {
    const user = findOrCreateOidcUser(db, { sub: 'link-sub-006b', email: 'twins@example.com', email_verified: true });
    assert(user?.refused === 'oidc_email_ambiguous',
      `"kein Konto" waere falsch - es gibt zwei: ${JSON.stringify(user)}`);
  } finally {
    if (before === undefined) delete process.env.OIDC_ALLOW_SIGNUP; else process.env.OIDC_ALLOW_SIGNUP = before;
  }
});

test('ein Konto MIT Passwort verknuepft nicht ueber die Adresse, es wird abgewiesen (GHSA-6pmj-w42g-g6qv)', () => {
  // Die Adresse eines Kontos mit Passwort kann sein Mitglied selbst gesetzt
  // haben - auch auf die einer Person, die sich erst noch per SSO anmeldet.
  // Deren erste Anmeldung laege sonst im Konto des Mitglieds. Kein Ersatzkonto
  // (still doppelt) und keine Verknuepfung: eigener Grund, der zum Verknuepfen
  // unter Einstellungen fuehrt.
  for (const signup of [undefined, 'false']) {
    const db = buildOidcTestDb();
    const memberId = addLocalUserWithEmail(db, 'mallory', 'newbie@example.com', { password: true });
    const before = process.env.OIDC_ALLOW_SIGNUP;
    if (signup === undefined) delete process.env.OIDC_ALLOW_SIGNUP; else process.env.OIDC_ALLOW_SIGNUP = signup;
    let user;
    try {
      user = findOrCreateOidcUser(db, { sub: 'sub-newbie', email: 'newbie@example.com', email_verified: true });
    } finally {
      if (before === undefined) delete process.env.OIDC_ALLOW_SIGNUP; else process.env.OIDC_ALLOW_SIGNUP = before;
    }
    assert(user?.refused === 'oidc_link_required', `Erwartet oidc_link_required (signup=${signup}), war ${JSON.stringify(user)}`);
    assert(Number(user.accountIds[0]) === Number(memberId), 'das Log nennt das Konto');
    assert(db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(memberId).oidc_sub === null,
      'der sub darf nicht am Konto des Mitglieds haengen');
    assert(db.prepare('SELECT count(*) AS n FROM users').get().n === 1, 'kein Ersatzkonto');
  }
});

test('ein Admin-Konto mit Passwort verknuepft weiterhin ueber die Adresse', () => {
  // Die Adresse eines Admin-Kontos kann nur ein Admin gesetzt haben - die
  // Person selbst ist einer, und fremde Mitglieds-Adressen aendert nur ein
  // Admin. Das ist der Weg, auf dem der erste Admin einer frischen Installation
  // (aus /setup, mit Passwort) sein Konto mit dem Anbieter verbindet.
  const db = buildOidcTestDb();
  const adminId = addLocalUserWithEmail(db, 'root', 'root@example.com', { password: true });
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(adminId);
  const user = findOrCreateOidcUser(db, { sub: 'sub-root', email: 'root@example.com', email_verified: true });
  assert(user?.id === adminId && user.oidc_sub === 'sub-root', `Erwartet Verknuepfung mit ${adminId}, war ${JSON.stringify(user)}`);
});

test('Gaeste der geteilten Ausgaben zaehlen fuer die Verknuepfung nicht mit (GHSA-6pmj-w42g-g6qv)', () => {
  // Ein Gast mit derselben Adresse macht sie nicht mehrdeutig ...
  const db = buildOidcTestDb();
  const veraId = addLocalUserWithEmail(db, 'vera', 'vera@example.com');
  const guestId = addLocalUserWithEmail(db, 'vera-gast', 'vera@example.com', { password: true });
  db.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (?)').run(guestId);
  const user = findOrCreateOidcUser(db, { sub: 'sub-vera', email: 'vera@example.com', email_verified: true });
  assert(user?.id === veraId, `Erwartet das vorbereitete Konto ${veraId}, war ${JSON.stringify(user)}`);
  assert(user.oidc_sub === 'sub-vera');

  // ... und ein Gast allein wird nicht verknuepft - weder mit noch ohne Passwort.
  for (const password of [true, false]) {
    const db2 = buildOidcTestDb();
    const gId = addLocalUserWithEmail(db2, 'gast', 'neu@example.com', { password });
    db2.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (?)').run(gId);
    const created = findOrCreateOidcUser(db2, { sub: 'sub-neu', email: 'neu@example.com', email_verified: true, preferred_username: 'neu' });
    assert(created?.id && created.id !== gId, `der Gast wurde verknuepft: ${JSON.stringify(created)}`);
    assert(db2.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(gId).oidc_sub === null, 'kein sub am Gast');
  }
});

test('die Pruefung vor einem Konto ohne Passwort zaehlt Gaeste nicht, Konten mit Passwort schon', () => {
  // Sie muss genau das vorhersagen, woran der Linker scheitert: ein Gast mit
  // der Adresse stoert ihn nicht, ein Mitglied mit Passwort und derselben
  // Adresse macht sie mehrdeutig.
  const saved = {};
  const env = {
    OIDC_ISSUER: 'https://idp.example.com', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET: 's',
    OIDC_REDIRECT_URI: 'https://home.example/api/v1/auth/oidc/callback',
  };
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  try {
    const db = buildOidcTestDb();
    _setTestDatabase(db);
    const gId = addLocalUserWithEmail(db, 'gast', 'hanna@example.com', { password: true });
    db.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (?)').run(gId);
    assert(assertSsoOnlyAllowed(true, '', { email: 'hanna@example.com' }) === null,
      'ein Gast darf das Anlegen nicht blockieren - der Linker sieht ihn nicht');
    addLocalUserWithEmail(db, 'hanna-pw', 'hanna@example.com', { password: true });
    assert(/already belongs to another member/.test(assertSsoOnlyAllowed(true, '', { email: 'hanna@example.com' }) || ''),
      'ein Mitglied mit Passwort und derselben Adresse macht sie mehrdeutig');
  } finally {
    _setTestDatabase(sessionDb);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('verknüpft NICHT mit bereits OIDC-gebundenem Account', () => {
  const db = buildOidcTestDb();
  const { lastInsertRowid: userId } = db.prepare(
    "INSERT INTO users (username, display_name, password_hash, oidc_sub, oidc_provider) VALUES ('linked', 'Linked', '$oidc$', 'other-sub', 'oidc')",
  ).run();
  db.prepare('INSERT INTO contacts (name, email, family_user_id) VALUES (?, ?, ?)')
    .run('linked', 'shared@example.com', userId);
  const userinfo = { sub: 'link-sub-007', email: 'shared@example.com', email_verified: true };
  const user = findOrCreateOidcUser(db, userinfo);
  const count = db.prepare('SELECT count(*) as n FROM users').get();
  assert(count.n === 2, 'Ein bereits gebundener Account darf nicht erneut verknüpft werden');
  assert(user.oidc_sub === 'link-sub-007', 'Neuer Account muss eigenen sub tragen');
});

test('verknüpft KEIN Konto der Haushaltshilfe über die E-Mail', () => {
  // Sonst truege das Personal-Konto den sub, und jede spaetere SSO-Anmeldung
  // faende es in Schritt 1. Dass der Callback es abweist, prueft
  // test-staff-sign-in.js am echten Router.
  const db = buildOidcTestDb();
  const staffId = addLocalUserWithEmail(db, 'hilfe', 'hilfe@example.com');
  db.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)').run(staffId);
  const user = findOrCreateOidcUser(db, { sub: 'link-sub-staff', email: 'hilfe@example.com', email_verified: true });
  assert(user.id === staffId, `Erwartet das Personal-Konto ${staffId}, war ${user.id}`);
  assert(user.oidc_sub === null, `sub an ein Personal-Konto geschrieben: ${user.oidc_sub}`);
  const count = db.prepare('SELECT count(*) as n FROM users').get();
  assert(count.n === 1, 'Es darf auch kein Ersatzkonto entstehen');
});

test('vergibt eindeutigen username bei Kollision', () => {
  const db = buildOidcTestDb();
  db.exec(`INSERT INTO users (username, display_name, password_hash)
           VALUES ('dana', 'Dana Local', '$2b$12$fakehash')`);
  const userinfo = { sub: 'collide-sub', preferred_username: 'dana', email: 'dana@example.com' };
  const user = findOrCreateOidcUser(db, userinfo);
  assert(user.username !== 'dana', `Username-Kollision nicht aufgelöst: ${user.username}`);
  assert(user.username.startsWith('dana-'), `Unerwarteter Username: ${user.username}`);
});

test('legt Nutzer ohne Name mit preferred_username als display_name an', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  const userinfo = { sub: 'no-name-sub', preferred_username: 'dana', email: 'dana@example.com' };
  const user = findOrCreateOidcUser(db, userinfo);
  assert(user.display_name === 'dana', `Falscher display_name: ${user.display_name}`);
});

// ─── Username-Ableitung (#653) ────────────────────────────────────────────────

// Das app-weite Username-Format aus /setup, /invites und den User-Routen.
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,64}$/;

/* ────────────────────────────────────────────────────────────────────────────
 * Das Format steht ZEHNMAL von Hand da - und diese Zeile war die elfte
 *
 * #653 war kein OIDC-Fehler, sondern ein Drift-Fehler: die OIDC-Anlage schrieb
 * an einer Kopie des Formats vorbei, und weil der User-PUT den unveraenderten
 * Bestandsnamen revalidiert, liess sich ein so benanntes Konto danach gar nicht
 * mehr speichern. Die Guard-Abdeckung fuehrte es mit „fuenfmal in
 * server/auth.js"; gezaehlt sind es zehn, in sechs Dateien, ueber Backend,
 * Frontend und Installer.
 *
 * WARUM KEINE GETEILTE KONSTANTE: es gibt keine Datei, die alle drei erreichen.
 * `public/` wird ausgeliefert und darf nichts aus `server/` importieren,
 * `tools/installer/install.html` steht allein und laeuft vor der ersten
 * Installation. Eine Konstante wuerde die Kopien also nicht abschaffen, nur
 * verstecken - und die Zusage ist ohnehin nicht „es gibt eine Stelle", sondern
 * „alle Stellen sagen dasselbe". Genau das prueft dieser Guard.
 *
 * GESUCHT WIRD DIE BAUART, NICHT DER WERT: jedes anker-gebundene
 * Zeichenklassen-Literal mit Laengenangabe (`/^[...]{n,m}$/`), das auf einer
 * Zeile steht, die von einem Nutzernamen spricht. Ein Guard, der nach
 * `{3,64}` sucht, faende genau die Kopien, die den richtigen Wert schon haben -
 * er waere blind fuer die abweichende, also fuer die einzige, die zaehlt.
 * Gemessen: zwoelf Literale dieser Bauart im Repo, zehn davon Usernamen; die
 * zwei anderen (Metrik-Schluessel in health/cycle.js, Laendercode in
 * weather.js) nennen auf ihrer Zeile keinen Nutzer und fallen richtig heraus.
 * ──────────────────────────────────────────────────────────────────────────── */

const USERNAME_PATTERN_SHAPE = /\/\^\[[^\]]+\]\{\d+,\d+\}\$\//g;
const SPEAKS_OF_USER = /user/i;

/** Jede Quelldatei unter den drei Baeumen, in denen ein Username validiert wird. */
function sourceFiles() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })) {
      const next = `${dir}${entry.name}`;
      if (entry.isDirectory()) {
        if (/node_modules|vendor/.test(entry.name)) continue;
        walk(`${next}/`);
      // .ts too: phase 2 puts server code in TypeScript (server/authorize/, server/table-owners.ts).
      } else if (/\.(js|ts|html)$/.test(entry.name)) {
        found.push(next);
      }
    }
  };
  for (const dir of ['../server/', '../public/', '../tools/']) walk(dir);
  return found;
}

test('das app-weite Username-Format steht ueberall gleich da', () => {
  const expected = USERNAME_PATTERN.toString();
  const sites = [];
  const findings = [];

  for (const file of sourceFiles()) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    const lines = src.split('\n');
    lines.forEach((line, index) => {
      for (const match of line.matchAll(USERNAME_PATTERN_SHAPE)) {
        if (!SPEAKS_OF_USER.test(line)) continue;
        const at = `${file.replace(/^\.\.\//, '')}:${index + 1}`;
        sites.push(at);
        if (match[0] !== expected) {
          findings.push(`${at}: ${match[0]} statt ${expected}`);
        }
      }
    });
  }

  // Ein Guard, der nichts gemessen hat, darf nicht urteilen. Ohne diese
  // Zusicherung waere eine kaputte Suche von „alle Kopien stimmen" nicht zu
  // unterscheiden - und das ist hier die wahrscheinlichere Fehlerart, weil der
  // Guard ueber eine Textform laeuft.
  assert(sites.length >= 8,
    `Nur ${sites.length} Fundstellen des Username-Formats gesehen (gemessen: 10 in sechs Dateien). `
    + 'Die Suche greift nicht mehr - entweder hat sich die Schreibweise geaendert, oder eine '
    + 'Validierung ist in eine Datei gewandert, die hier nicht durchsucht wird.');

  assert(findings.length === 0,
    'Eine Kopie des Username-Formats weicht ab. Das ist der Fehler aus #653: die OIDC-Anlage '
    + 'schrieb an einer Kopie vorbei, und weil der User-PUT den unveraenderten Bestandsnamen '
    + 'revalidiert, liess sich das entstandene Konto danach gar nicht mehr speichern. Wer das '
    + 'Format aendert, aendert ALLE Fundstellen - Backend, Frontend und Installer.\n    '
    + findings.join('\n    '));
});

test('der OIDC-Bereiniger laesst genau die Zeichen durch, die das Format erlaubt', () => {
  // Die zweite Haelfte derselben Zusage, und die Stelle, an der #653 wirklich
  // sass: `sanitizeOidcUsername` filtert ueber eine NEGIERTE Zeichenklasse
  // (`[^a-zA-Z0-9._-]`). Laeuft die auseinander, erzeugt der Bereiniger genau
  // die Namen, die die Validierung danach ablehnt - und dieser Fall faellt in
  // keinem Test auf, der nur die Validierung prueft. Geprueft am Verhalten:
  // jedes druckbare ASCII-Zeichen einmal mitten in einem preferred_username
  // durch die echte Anlage geschickt. Ein Zeichen, das das Format erlaubt,
  // bleibt stehen; jedes andere verschwindet aus dem Namen (Bindestrich, oder
  // ganz, wenn es als Diakritikum zaehlt wie ^ und `).
  // Seit #2428 legt SSO erst ein Konto an, wenn der erste Administrator existiert.
  const db = buildOidcTestDb({ withAdmin: true });
  const allowedChar = new RegExp(`^[${USERNAME_PATTERN.source.match(/\[([^\]]+)\]/)[1]}]$`);
  const wrong = [];
  for (let code = 0x20; code <= 0x7e; code++) {
    const ch = String.fromCharCode(code);
    const { username } = /** @type {any} */ (findOrCreateOidcUser(db, { sub: `char-${code}`, preferred_username: `ab${ch}cd` }));
    // Ein zweiter Treffer auf denselben Namen bekommt ein Suffix: nur der Stamm zaehlt.
    const stem = username.replace(/-\d+$/, '');
    const ok = USERNAME_PATTERN.test(username)
      && (allowedChar.test(ch) ? (username === `ab${ch}cd` || stem === `ab${ch}cd`) : !stem.slice(2, -2).includes(ch));
    if (!ok) wrong.push(`${JSON.stringify(ch)} -> ${username}`);
  }
  assert(wrong.length === 0,
    `Der Bereiniger weicht vom Format ab: ${wrong.join(', ')}. Ein Bereiniger, der mehr `
    + 'durchlaesst als die Validierung annimmt, erzeugt Konten, die sich nicht mehr speichern '
    + 'lassen (#653); einer, der weniger durchlaesst, verbiegt gueltige Namen.');
});

test('der OIDC-Bereiniger fasst eine Folge von Bindestrichen zu einem zusammen', () => {
  // Ein ersetztes Zeichen neben einem Bindestrich (`a -b`) oder zwei
  // Bindestriche im Namen (`ab--cd`) ergeben genau einen Bindestrich. Haelt
  // das heutige Verhalten fest (`.replace(/-{2,}/g, '-')` in
  // server/auth/oidc-accounts.ts): der Zeichen-Test oben setzt nur ein
  // einzelnes Zeichen ein und sieht diese Zeile nicht.
  const db = buildOidcTestDb({ withAdmin: true });
  const cases = [['a -b', 'a-b'], ['ab--cd', 'ab-cd'], ['ab - _cd', 'ab-_cd'], ['xy @@ zw', 'xy-zw']];
  for (const [index, [raw, expected]] of cases.entries()) {
    const { username } = /** @type {any} */ (findOrCreateOidcUser(db, { sub: `dash-${index}`, preferred_username: raw }));
    assert(username === expected, `${JSON.stringify(raw)} -> ${username} statt ${expected}`);
  }
});

test('nutzt die E-Mail NICHT als username-Fallback', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  const userinfo = { sub: 'synology-user-01', email: 'familie@example.com', name: 'Kind Eins' };
  const user = findOrCreateOidcUser(db, userinfo);
  assert(!user.username.includes('@'), `E-Mail als username übernommen: ${user.username}`);
  assert(user.username === 'synology-user-01', `Falscher username: ${user.username}`);
});

test('geteilte Familien-E-Mail erzeugt getrennte, eindeutige Usernamen', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  const shared = 'familie@example.com';
  const first  = findOrCreateOidcUser(db, { sub: 'kind-eins', email: shared, name: 'Kind Eins' });
  const second = findOrCreateOidcUser(db, { sub: 'kind-zwei', email: shared, name: 'Kind Zwei' });
  assert(first.username === 'kind-eins', `Falscher username: ${first.username}`);
  assert(second.username === 'kind-zwei', `Falscher username: ${second.username}`);
  assert(first.id !== second.id, 'Zwei subs müssen zwei Accounts ergeben');
});

test('sub dient ohne oidc--Präfix als Fallback', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  const user = findOrCreateOidcUser(db, { sub: '550e8400-e29b-41d4-a716-446655440000' });
  assert(user.username === '550e8400-e29b-41d4-a716-446655440000', `Falscher username: ${user.username}`);
});

test('nutzt den non-standard username-Claim vor dem sub', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  const userinfo = { sub: 'daniel@LDAP-Domain', username: 'daniel', email: 'daniel@example.com' };
  const user = findOrCreateOidcUser(db, userinfo);
  assert(user.username === 'daniel', `Falscher username: ${user.username}`);
});

test('abgeleiteter username erfüllt immer das app-weite Format', () => {
  const db = buildOidcTestDb();
  const cases = [
    { sub: 'daniel@LDAP-Domain' },                        // Synology: sub trägt den Directory-Teil
    { sub: 'x' },                                          // zu kurz → nächster Kandidat
    { sub: '@@@' },                                        // nach Bereinigung leer
    { sub: 'ok-1', preferred_username: 'Björn Müller' },   // Umlaute + Leerzeichen
    { sub: 'ok-2', preferred_username: 'a'.repeat(200) },  // über der Längengrenze
  ];
  for (const userinfo of cases) {
    const user = findOrCreateOidcUser(db, userinfo);
    assert(
      USERNAME_PATTERN.test(user.username),
      `Ungültiger username für sub=${userinfo.sub}: ${user.username}`,
    );
  }
});

test('transliteriert Diakritika statt sie zu Bindestrichen zu machen', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  const user = findOrCreateOidcUser(db, { sub: 'umlaut-sub', preferred_username: 'Björn Müller' });
  assert(user.username === 'Bjorn-Muller', `Falscher username: ${user.username}`);
});

// ─── oidc_provider aus dem iss-Claim (#653) ───────────────────────────────────

test('speichert den iss-Claim als oidc_provider', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  process.env.OIDC_ISSUER = 'https://cname.example.com/';
  const user = findOrCreateOidcUser(db, { sub: 'iss-sub-01', iss: 'https://real-idp.example.com/', preferred_username: 'ida' });
  delete process.env.OIDC_ISSUER;
  assert(user.oidc_provider === 'https://real-idp.example.com/', `Falscher oidc_provider: ${user.oidc_provider}`);
});

test('fällt ohne iss-Claim auf OIDC_ISSUER zurück', () => {
  const db = buildOidcTestDb({ withAdmin: true });
  process.env.OIDC_ISSUER = 'https://idp.example.com/';
  const user = findOrCreateOidcUser(db, { sub: 'iss-sub-02', preferred_username: 'ivo' });
  delete process.env.OIDC_ISSUER;
  assert(user.oidc_provider === 'https://idp.example.com/', `Falscher oidc_provider: ${user.oidc_provider}`);
});

test('setzt beim Linking ebenfalls den iss-Claim', () => {
  const db = buildOidcTestDb();
  addLocalUserWithEmail(db, 'ingo', 'ingo@example.com');
  const user = findOrCreateOidcUser(db, {
    sub: 'iss-sub-03', iss: 'https://real-idp.example.com/', email: 'ingo@example.com', email_verified: true,
  });
  assert(user.oidc_provider === 'https://real-idp.example.com/', `Falscher oidc_provider: ${user.oidc_provider}`);
});

// ─── Automatische Kontoerstellung abschaltbar (#654) ─────────────────────────
//
// Wer den IdP nicht nur fuer diesen Haushalt betreibt, gab bisher jedem in
// seinem Verzeichnis beim ersten SSO-Klick ein Konto im Familienplaner.
// `OIDC_ALLOW_SIGNUP=false` nimmt AUSSCHLIESSLICH das Anlegen weg: Erkennen und
// Verknuepfen muessen bleiben, sonst kaeme auch der nicht mehr hinein, den der
// Admin gerade von Hand angelegt hat - und der Schalter waere unbenutzbar.

console.log('\n[OIDC-Test] OIDC_ALLOW_SIGNUP\n');

/** Fuehrt fn mit gesetztem Schalter aus und raeumt ihn danach wieder weg. */
function withSignup(value, fn) {
  const before = process.env.OIDC_ALLOW_SIGNUP;
  if (value === undefined) delete process.env.OIDC_ALLOW_SIGNUP;
  else process.env.OIDC_ALLOW_SIGNUP = value;
  try { return fn(); }
  finally {
    if (before === undefined) delete process.env.OIDC_ALLOW_SIGNUP;
    else process.env.OIDC_ALLOW_SIGNUP = before;
  }
}

test('ohne Schalter legt eine unbekannte Identitaet weiterhin ein Konto an', () => {
  // Der Default entscheidet ueber jede bestehende Installation: waere er
  // umgekehrt, spaerrte ein Update jeden SSO-Nutzer aus, der noch kein Konto hat.
  const db = buildOidcTestDb({ withAdmin: true });
  const user = withSignup(undefined, () => findOrCreateOidcUser(db, { sub: 'default-on', preferred_username: 'dana' }));
  assert(user !== null, 'Der Default muss anlegen, sonst ist das Update ein Ausschluss');
  assert(user.oidc_sub === 'default-on', 'Und zwar mit dem validierten sub');
});

test('vor der Einrichtung legt SSO kein Konto an (der erste Account ist der Admin aus /setup)', () => {
  // Sonst waere ein SSO-Mitglied das erste Konto, /setup gesperrt und der
  // Haushalt ohne Administrator.
  const db = buildOidcTestDb();
  const user = withSignup(undefined, () => findOrCreateOidcUser(db, { sub: 'too-early', preferred_username: 'frank' }));
  assert(user?.refused === 'setup_required', 'Der Callback braucht den Grund, um nach /setup zu leiten');
  const row = /** @type {{n: number}} */ (db.prepare('SELECT count(*) AS n FROM users').get());
  assert(row.n === 0, 'Es darf kein Konto entstehen');
});

test('OIDC_ALLOW_SIGNUP=false legt kein Konto fuer eine unbekannte Identitaet an', () => {
  const db = buildOidcTestDb();
  const user = withSignup('false', () => findOrCreateOidcUser(db, { sub: 'unknown-sub', preferred_username: 'eve' }));
  assert(user === null, 'Rueckgabe muss null sein, damit der Callback den Grund kennt');
  const { n } = db.prepare('SELECT count(*) AS n FROM users').get();
  assert(n === 0, `Es darf kein Konto entstehen, es waren ${n}`);
});

test('OIDC_ALLOW_SIGNUP=false meldet ein bereits verknuepftes Konto weiterhin an', () => {
  const db = buildOidcTestDb();
  db.exec(`INSERT INTO users (username, display_name, password_hash, oidc_sub, oidc_provider)
           VALUES ('frank', 'Frank', '$oidc$', 'known-sub', 'oidc')`);
  const user = withSignup('false', () => findOrCreateOidcUser(db, { sub: 'known-sub' }));
  assert(user !== null && user.username === 'frank', 'Der sub-Treffer ist von dem Schalter nicht betroffen');
});

test('OIDC_ALLOW_SIGNUP=false verknuepft ein von Hand angelegtes Konto weiterhin', () => {
  // Das ist der Weg, den der Schalter offen laesst - und der ganze Grund, warum
  // er hinter der Verknuepfung steht und nicht davor: Admin legt an, der Nutzer
  // meldet sich per SSO an, beides findet zusammen.
  const db = buildOidcTestDb();
  const localId = addLocalUserWithEmail(db, 'grace', 'grace@example.com');
  const user = withSignup('false', () => findOrCreateOidcUser(db, {
    sub: 'link-sub-654', email: 'grace@example.com', email_verified: true,
  }));
  assert(user !== null, 'Die Verknuepfung darf der Schalter nicht mitnehmen');
  assert(user.id === localId, `Falsches Konto verknuepft: ${user.id} statt ${localId}`);
  const linked = db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(localId);
  assert(linked.oidc_sub === 'link-sub-654', 'Der sub muss am Konto haengen');
  const { n } = db.prepare('SELECT count(*) AS n FROM users').get();
  assert(n === 1, `Es darf kein zweites Konto entstehen, es waren ${n}`);
});

test('nur der ausdrueckliche Wert "false" schaltet ab', () => {
  // Ein Sicherheitsschalter, der auf jeden gesetzten Wert reagiert, macht aus
  // einem Tippfehler eine Aussperrung.
  const db = buildOidcTestDb();
  for (const value of ['true', '1', 'no', '']) {
    const user = withSignup(value, () => findOrCreateOidcUser(db, { sub: `sub-${value || 'empty'}` }));
    assert(user !== null, `OIDC_ALLOW_SIGNUP="${value}" darf nicht abschalten`);
  }
});

test('der abgewiesene Fall bekommt einen eigenen Grund, keine Sammelmeldung', () => {
  // Regel ueber die Quelle: die Anmeldeseite warf bis #654 JEDEN oidc_-Fehler in
  // dieselbe Meldung ("SSO-Anmeldung fehlgeschlagen"). Fuer diesen Fall ist die
  // falsch - beim Anbieter hat alles funktioniert, hier fehlt das Konto - und
  // wer sie liest, sucht den Fehler bei seinem Passwort statt bei seinem Admin.
  // Dass der Callback diesen Grund nennt, prueft test-staff-sign-in.js am
  // echten Callback ("SSO bei abgeschalteter Selbstanlage").
  const login = readFileSync(new URL('../public/pages/login/index.ts', import.meta.url), 'utf8');

  assert(login.includes('oidc_signup_disabled') && login.includes('ssoNoAccount'),
    'die Anmeldeseite kennt den Grund nicht und zeigt weiter die Sammelmeldung');
});

test('die beiden Absagen der E-Mail-Verknuepfung haben eigene, uebersetzte Meldungen (GHSA-6pmj-w42g-g6qv)', () => {
  // "SSO-Anmeldung fehlgeschlagen, bitte erneut versuchen" liesse den Nutzer
  // einen Weg wiederholen, der genauso endet. Jede Absage nennt den Ausweg.
  const login = readFileSync(new URL('../public/pages/login/index.ts', import.meta.url), 'utf8');
  for (const [reason, key] of [['oidc_email_ambiguous', 'ssoEmailAmbiguous'], ['oidc_link_required', 'ssoLinkRequired']]) {
    assert(new RegExp(`\\['${reason}', \\(\\) => t\\('login\\.${key}'\\)\\]`).test(login),
      `die Anmeldeseite bildet ${reason} nicht auf login.${key} ab`);
    for (const file of readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'))) {
      const locale = JSON.parse(readFileSync(new URL(`../public/locales/${file}`, import.meta.url), 'utf8'));
      assert(typeof locale.login?.[key] === 'string' && locale.login[key].length > 0, `${file}: login.${key} fehlt`);
    }
  }
});

// ─── Verknuepfen und Loesen (#832) ────────────────────────────────────────────
//
// Ein gleicher Benutzername verknuepft bewusst NICHT - sonst naehme sich jeder,
// der sich im IdP "admin" nennt, das lokale Admin-Konto. Wer beide Konten
// wirklich besitzt, bekam damit aber ein zweites Konto (test1-1) und seine
// Daten blieben im ersten. Diesen Weg geht der Nutzer deshalb selbst und
// angemeldet.

console.log('\n[OIDC-Test] Verknuepfen und Loesen\n');

const { linkOidcAccount, unlinkOidcAccount } = await import('../server/auth.js');

/** Lokales Konto mit echtem Passwort-Hash. */
function addLocalUser(db, username) {
  const { lastInsertRowid } = db.prepare(
    "INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, '$2b$12$fakehash')",
  ).run(username, username);
  return Number(lastInsertRowid);
}

const subOf = (db, id) => db.prepare('SELECT oidc_sub FROM users WHERE id = ?').get(id)?.oidc_sub ?? null;

/**
 * Der Verlauf der Anmeldemethoden eines Kontos, aelteste zuerst (#3002).
 * @param {ReturnType<typeof buildOidcTestDb>} db
 * @param {number} id
 */
const signInChangesOf = (db, id) => db.prepare('SELECT kind, actor, device FROM sign_in_changes WHERE user_id = ? ORDER BY id').all(id)
  .map((/** @type {object} */ row) => ({ ...row }));

// #3002 (Uebernahme): ein neuer SSO-Weg ins Konto ist eine Aenderung der
// Anmeldemethoden - gebunden, geloest, oder still ueber die Adresse verknuepft.
test('#3002: Verknuepfen und Loesen stehen im Verlauf, eine Wiederholung nicht', () => {
  const db = buildOidcTestDb();
  const userId = addLocalUser(db, 'verlauf');
  assert(linkOidcAccount(db, userId, { sub: 'verlauf-sub', iss: 'https://idp.example/', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }).ok === true);
  assert(linkOidcAccount(db, userId, { sub: 'verlauf-sub' }).ok === true, 'idempotent');
  assert(unlinkOidcAccount(db, userId, { userAgent: 'Mozilla/5.0 (iPhone)' }).ok === true);
  deepStrictEqual(signInChangesOf(db, userId), [
    { kind: 'oidc_linked', actor: 'self', device: 'Windows' },
    { kind: 'oidc_unlinked', actor: 'self', device: 'iPhone' },
  ]);
});

test('#3002: die stille Verknuepfung ueber die Adresse steht im Verlauf', () => {
  const db = buildOidcTestDb();
  const localId = addLocalUserWithEmail(db, 'verlauf-mail', 'verlauf@example.com');
  const user = findOrCreateOidcUser(db, { sub: 'verlauf-mail-sub', email: 'verlauf@example.com', email_verified: true, name: 'V' },
    { userAgent: 'Mozilla/5.0 (Macintosh)' });
  assert(user.id === localId);
  deepStrictEqual(signInChangesOf(db, localId), [{ kind: 'oidc_linked', actor: 'self', device: 'Apple' }]);
  // Die naechste Anmeldung findet das Konto ueber den sub - kein zweiter Eintrag.
  findOrCreateOidcUser(db, { sub: 'verlauf-mail-sub', email: 'verlauf@example.com', email_verified: true, name: 'V' });
  strictEqual(signInChangesOf(db, localId).length, 1);
});

test('verknuepft ein angemeldetes Konto mit dem validierten sub', () => {
  const db = buildOidcTestDb();
  const userId = addLocalUser(db, 'test1');

  const result = linkOidcAccount(db, userId, { sub: 'authentik-sub-1', iss: 'https://idp.example/' });

  assert(result.ok === true, 'Verknuepfung muss durchgehen');
  assert(subOf(db, userId) === 'authentik-sub-1', 'sub muss am Konto stehen');
  assert(
    db.prepare('SELECT oidc_provider FROM users WHERE id = ?').get(userId).oidc_provider === 'https://idp.example/',
    'Der Issuer wird als Provider festgehalten',
  );
});

test('legt dabei kein zweites Konto an', () => {
  const db = buildOidcTestDb();
  const userId = addLocalUser(db, 'test1');
  linkOidcAccount(db, userId, { sub: 'authentik-sub-1', iss: 'https://idp.example/' });

  // Genau das war der Fehler in #832: die erste SSO-Anmeldung legte "test1-1" an.
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  assert(count === 1, `Erwartet 1 Konto, gefunden ${count}`);

  // Und ab jetzt findet die Anmeldung genau dieses Konto.
  const found = findOrCreateOidcUser(db, { sub: 'authentik-sub-1', preferred_username: 'test1' });
  assert(found.id === userId, 'Die SSO-Anmeldung landet im bestehenden Konto');
  assert(db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 1, 'Auch danach bleibt es ein Konto');
});

test('ein fremd vergebener sub wird abgewiesen', () => {
  // Sonst haetten zwei Konten denselben Identitaetsanker und die
  // Zeilenreihenfolge entschiede, wer sich damit anmeldet.
  const db = buildOidcTestDb();
  const owner  = addLocalUser(db, 'owner');
  const second = addLocalUser(db, 'second');
  linkOidcAccount(db, owner, { sub: 'shared-sub' });

  const result = linkOidcAccount(db, second, { sub: 'shared-sub' });

  assert(result.ok === false && result.reason === 'sub_taken', `Erwartet sub_taken, war ${result.reason}`);
  assert(subOf(db, second) === null, 'Das zweite Konto bleibt unverknuepft');
  assert(subOf(db, owner) === 'shared-sub', 'Und das erste behaelt seine Verknuepfung');
});

test('ein bereits verknuepftes Konto wechselt nicht still den Zugang', () => {
  const db = buildOidcTestDb();
  const userId = addLocalUser(db, 'test1');
  linkOidcAccount(db, userId, { sub: 'first-sub' });

  const result = linkOidcAccount(db, userId, { sub: 'other-sub' });

  assert(result.ok === false && result.reason === 'already_linked', `Erwartet already_linked, war ${result.reason}`);
  assert(subOf(db, userId) === 'first-sub', 'Der bestehende sub bleibt stehen');
});

test('dieselbe Verknuepfung ein zweites Mal ist folgenlos', () => {
  const db = buildOidcTestDb();
  const userId = addLocalUser(db, 'test1');
  linkOidcAccount(db, userId, { sub: 'same-sub' });

  assert(linkOidcAccount(db, userId, { sub: 'same-sub' }).ok === true, 'Idempotent, kein Fehler');
});

test('ein verschwundenes Konto verknuepft nichts', () => {
  const db = buildOidcTestDb();
  const result = linkOidcAccount(db, 999, { sub: 'ghost-sub' });
  assert(result.ok === false && result.reason === 'user_gone', `Erwartet user_gone, war ${result.reason}`);
});

test('loest eine Verknuepfung, wenn ein Passwort gesetzt ist', () => {
  const db = buildOidcTestDb();
  const userId = addLocalUser(db, 'test1');
  linkOidcAccount(db, userId, { sub: 'authentik-sub-1', iss: 'https://idp.example/' });

  assert(unlinkOidcAccount(db, userId).ok === true, 'Loesen muss durchgehen');
  const row = db.prepare('SELECT oidc_sub, oidc_provider FROM users WHERE id = ?').get(userId);
  assert(row.oidc_sub === null && row.oidc_provider === null, 'Beide Spalten werden geraeumt');
});

test('ein per SSO angelegtes Konto darf sich nicht aussperren', () => {
  // Es traegt kein Passwort, sondern den Platzhalter - ohne OIDC kaeme dort
  // niemand mehr hinein.
  const db = buildOidcTestDb({ withAdmin: true });
  const user = findOrCreateOidcUser(db, { sub: 'sso-only', preferred_username: 'ssouser' });
  assert(user.password_hash === '$oidc$', 'Vorbedingung: kein echtes Passwort');

  const result = unlinkOidcAccount(db, user.id);

  assert(result.ok === false && result.reason === 'no_password', `Erwartet no_password, war ${result.reason}`);
  assert(subOf(db, user.id) === 'sso-only', 'Die Verknuepfung bleibt bestehen');
});

test('ein unverknuepftes Konto hat nichts zu loesen', () => {
  const db = buildOidcTestDb();
  const userId = addLocalUser(db, 'test1');
  const result = unlinkOidcAccount(db, userId);
  assert(result.ok === false && result.reason === 'not_linked', `Erwartet not_linked, war ${result.reason}`);
});

// ─── Abschluss ────────────────────────────────────────────────────────────────

console.log(`\n  ${passed} bestanden, ${failed} fehlgeschlagen\n`);
if (failed > 0) process.exit(1);
