/**
 * Test: CardDAV Contacts Schema
 * Purpose: Verify Migration 30 - CardDAV multi-account contacts sync tables
 */

import { parseVCard as parseImportedVCard } from '../public/utils/vcard.ts';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3-multiple-ciphers';
import { MIGRATIONS, _setTestDatabase, _resetTestDatabase, get } from '../server/db.js';
import {
  sync,
  pruneRemovedContacts,
  fetchVCardsResilient,
  unescapeVCardValue,
  splitVCardValue,
  deriveScalarContactFields,
  resolveContactCategory,
} from '../server/services/cardav-sync.js';
import { createCardDAVClient } from '../server/utils/caldav-client.js';
import { startFakeDavServer } from './caldav-fake-server.js';

const TEST_DB = ':memory:';

describe('CardDAV Contacts Schema (Migration 30)', () => {
  let db;

  before(() => {
    // Create in-memory DB with better-sqlite3 to apply migrations
    db = new Database(TEST_DB);
    db.pragma('foreign_keys = ON');

    // Create minimal schema to satisfy Migration 30 dependencies
    // Migration 30 expects: users table and contacts table to exist
    db.exec(`
      -- display_name/avatar_* stehen hier, seit der Contacts-Router die
      -- Identitaetsfarbe eines verknuepften Mitglieds mitliefert (Vollton-Regel,
      -- DESIGN.md). Diese Fixtures bauen ihr Schema von Hand statt ueber
      -- buildSchema; eine fehlende Spalte faellt deshalb erst als 500 auf.
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        display_name TEXT,
        avatar_color TEXT,
        avatar_data  TEXT
      );

      CREATE TABLE contacts (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        first_name TEXT, last_name TEXT, middle_name TEXT, name_prefix TEXT, name_suffix TEXT,
        category   TEXT NOT NULL DEFAULT 'Sonstiges',
        phone      TEXT,
        email      TEXT,
        address    TEXT,
        notes      TEXT,
        family_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      INSERT INTO users (username) VALUES ('testuser');
    `);

    // Find and apply Migration 30 from the MIGRATIONS array
    const migration30 = MIGRATIONS.find(m => m.version === 30);
    if (!migration30) {
      throw new Error('Migration 30 not found in MIGRATIONS array');
    }

    // Apply Migration 30 (it's a string, not a function)
    db.exec(migration30.up);

    // Additive value_e164-Spalte (#Phase 2 / Migration 95) nachziehen, damit die
    // Sync-/Routen-Schreibpfade die Spalte finden. Nur die DDL (kein afterUp-Backfill
    // nötig, da beim Setup noch keine Telefon-Zeilen existieren).
    const migration95 = MIGRATIONS.find(m => m.version === 95);
    if (migration95) db.exec(migration95.up);

    // The write-back columns (#1760), which the account and address book reads name.
    const migration336 = MIGRATIONS.find(m => m.version === 336);
    if (!migration336) throw new Error('Migration 336 not found');
    db.exec(migration336.up);
  });

  // ========================================
  // Table Existence Tests
  // ========================================

  it('should create carddav_accounts table', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='carddav_accounts'").get();
    assert.ok(result, 'carddav_accounts table should exist');
  });

  it('should create carddav_addressbook_selection table', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='carddav_addressbook_selection'").get();
    assert.ok(result, 'carddav_addressbook_selection table should exist');
  });

  it('should create contact_phones table', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='contact_phones'").get();
    assert.ok(result, 'contact_phones table should exist');
  });

  it('should create contact_emails table', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='contact_emails'").get();
    assert.ok(result, 'contact_emails table should exist');
  });

  it('should create contact_addresses table', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='contact_addresses'").get();
    assert.ok(result, 'contact_addresses table should exist');
  });

  // ========================================
  // Contacts Table Extension Tests
  // ========================================

  it('should extend contacts table with CardDAV columns', () => {
    const cols = db.prepare("PRAGMA table_info(contacts)").all();
    const colNames = cols.map(c => c.name);

    assert.ok(colNames.includes('organization'), 'Should have organization column');
    assert.ok(colNames.includes('job_title'), 'Should have job_title column');
    assert.ok(colNames.includes('birthday'), 'Should have birthday column');
    assert.ok(colNames.includes('website'), 'Should have website column');
    assert.ok(colNames.includes('photo'), 'Should have photo column');
    assert.ok(colNames.includes('nickname'), 'Should have nickname column');
    assert.ok(colNames.includes('carddav_account_id'), 'Should have carddav_account_id column');
    assert.ok(colNames.includes('carddav_uid'), 'Should have carddav_uid column');
    assert.ok(colNames.includes('carddav_addressbook_url'), 'Should have carddav_addressbook_url column');
  });

  // ========================================
  // Index Tests
  // ========================================

  it('should create index on contacts.carddav_uid', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_contacts_carddav_uid'").get();
    assert.ok(result, 'Index on carddav_uid should exist');
  });

  it('should create index on contacts.email', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_contacts_email'").get();
    assert.ok(result, 'Index on email should exist');
  });

  it('should create index on contact_phones.contact_id', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_contact_phones_contact'").get();
    assert.ok(result, 'Index on contact_phones.contact_id should exist');
  });

  it('should create index on contact_phones.value', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_contact_phones_value'").get();
    assert.ok(result, 'Index on contact_phones.value should exist');
  });

  it('should create index on contact_emails.contact_id', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_contact_emails_contact'").get();
    assert.ok(result, 'Index on contact_emails.contact_id should exist');
  });

  it('should create index on contact_emails.value', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_contact_emails_value'").get();
    assert.ok(result, 'Index on contact_emails.value should exist');
  });

  it('should create index on contact_addresses.contact_id', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_contact_addresses_contact'").get();
    assert.ok(result, 'Index on contact_addresses.contact_id should exist');
  });

  it('should create unique index on carddav_uid per account+addressbook', () => {
    const result = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_contacts_carddav_uid_unique'").get();
    assert.ok(result, 'Unique index on carddav_uid should exist');
  });

  // ========================================
  // UNIQUE Constraint Tests
  // ========================================

  it('should enforce UNIQUE(carddav_url, username) on carddav_accounts', () => {
    db.prepare(`
      INSERT INTO carddav_accounts (name, carddav_url, username, password)
      VALUES (?, ?, ?, ?)
    `).run('Test Account', 'https://carddav.example.com', 'user1', 'pass1');

    const account = db.prepare('SELECT * FROM carddav_accounts WHERE name = ?').get('Test Account');
    assert.ok(account, 'Account should be inserted');

    // Duplicate should fail
    assert.throws(() => {
      db.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('Duplicate', 'https://carddav.example.com', 'user1', 'pass2');
    }, 'UNIQUE constraint should prevent duplicate carddav_url+username');
  });

  it('should enforce UNIQUE(account_id, addressbook_url) on addressbook_selection', () => {
    const accountId = db.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('Test Account').id;

    db.prepare(`
      INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name)
      VALUES (?, ?, ?)
    `).run(accountId, 'https://carddav.example.com/addressbooks/main', 'Main Addressbook');

    // Duplicate should fail
    assert.throws(() => {
      db.prepare(`
        INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name)
        VALUES (?, ?, ?)
      `).run(accountId, 'https://carddav.example.com/addressbooks/main', 'Duplicate');
    }, 'UNIQUE constraint should prevent duplicate account_id+addressbook_url');
  });

  // ========================================
  // Foreign Key Cascade Tests
  // ========================================

  it('should CASCADE delete addressbook_selection when account deleted', () => {
    const accountId = db.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('Test Account').id;

    // Verify addressbook exists
    const beforeDelete = db.prepare('SELECT * FROM carddav_addressbook_selection WHERE account_id = ?').get(accountId);
    assert.ok(beforeDelete, 'Addressbook selection should exist before delete');

    // Delete account
    db.prepare('DELETE FROM carddav_accounts WHERE id = ?').run(accountId);

    // Addressbook selection should be deleted
    const afterDelete = db.prepare('SELECT * FROM carddav_addressbook_selection WHERE account_id = ?').get(accountId);
    assert.strictEqual(afterDelete, undefined, 'Addressbook selection should CASCADE delete');
  });

  it('should CASCADE delete contact_phones when contact deleted', () => {
    // Create contact
    db.prepare(`
      INSERT INTO contacts (name, category)
      VALUES (?, ?)
    `).run('John Doe', 'Sonstiges');

    const contactId = db.prepare('SELECT id FROM contacts WHERE name = ?').get('John Doe').id;

    // Add phones
    db.prepare(`
      INSERT INTO contact_phones (contact_id, label, value, is_primary)
      VALUES (?, ?, ?, ?)
    `).run(contactId, 'mobile', '+1234567890', 1);

    db.prepare(`
      INSERT INTO contact_phones (contact_id, label, value)
      VALUES (?, ?, ?)
    `).run(contactId, 'work', '+0987654321');

    // Verify phones exist
    const phonesBefore = db.prepare('SELECT * FROM contact_phones WHERE contact_id = ?').all(contactId);
    assert.strictEqual(phonesBefore.length, 2, 'Should have 2 phone numbers');

    // Delete contact
    db.prepare('DELETE FROM contacts WHERE id = ?').run(contactId);

    // Phones should be deleted
    const phonesAfter = db.prepare('SELECT * FROM contact_phones WHERE contact_id = ?').all(contactId);
    assert.strictEqual(phonesAfter.length, 0, 'Phone numbers should CASCADE delete');
  });

  it('should CASCADE delete contact_emails when contact deleted', () => {
    // Create contact
    db.prepare(`
      INSERT INTO contacts (name, category)
      VALUES (?, ?)
    `).run('Jane Smith', 'Sonstiges');

    const contactId = db.prepare('SELECT id FROM contacts WHERE name = ?').get('Jane Smith').id;

    // Add emails
    db.prepare(`
      INSERT INTO contact_emails (contact_id, label, value, is_primary)
      VALUES (?, ?, ?, ?)
    `).run(contactId, 'work', 'jane@work.com', 1);

    db.prepare(`
      INSERT INTO contact_emails (contact_id, label, value)
      VALUES (?, ?, ?)
    `).run(contactId, 'home', 'jane@home.com');

    // Verify emails exist
    const emailsBefore = db.prepare('SELECT * FROM contact_emails WHERE contact_id = ?').all(contactId);
    assert.strictEqual(emailsBefore.length, 2, 'Should have 2 email addresses');

    // Delete contact
    db.prepare('DELETE FROM contacts WHERE id = ?').run(contactId);

    // Emails should be deleted
    const emailsAfter = db.prepare('SELECT * FROM contact_emails WHERE contact_id = ?').all(contactId);
    assert.strictEqual(emailsAfter.length, 0, 'Email addresses should CASCADE delete');
  });

  it('should CASCADE delete contact_addresses when contact deleted', () => {
    // Create contact
    db.prepare(`
      INSERT INTO contacts (name, category)
      VALUES (?, ?)
    `).run('Bob Johnson', 'Sonstiges');

    const contactId = db.prepare('SELECT id FROM contacts WHERE name = ?').get('Bob Johnson').id;

    // Add addresses
    db.prepare(`
      INSERT INTO contact_addresses (contact_id, label, street, city, is_primary)
      VALUES (?, ?, ?, ?, ?)
    `).run(contactId, 'home', '123 Main St', 'Springfield', 1);

    db.prepare(`
      INSERT INTO contact_addresses (contact_id, label, street, city)
      VALUES (?, ?, ?, ?)
    `).run(contactId, 'work', '456 Office Blvd', 'Metropolis');

    // Verify addresses exist
    const addressesBefore = db.prepare('SELECT * FROM contact_addresses WHERE contact_id = ?').all(contactId);
    assert.strictEqual(addressesBefore.length, 2, 'Should have 2 addresses');

    // Delete contact
    db.prepare('DELETE FROM contacts WHERE id = ?').run(contactId);

    // Addresses should be deleted
    const addressesAfter = db.prepare('SELECT * FROM contact_addresses WHERE contact_id = ?').all(contactId);
    assert.strictEqual(addressesAfter.length, 0, 'Addresses should CASCADE delete');
  });

  it('should SET NULL on contacts.carddav_account_id when account deleted', () => {
    // Create new account
    db.prepare(`
      INSERT INTO carddav_accounts (name, carddav_url, username, password)
      VALUES (?, ?, ?, ?)
    `).run('iCloud', 'https://contacts.icloud.com', 'user@icloud.com', 'pass');

    const accountId = db.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('iCloud').id;

    // Create contact linked to account
    db.prepare(`
      INSERT INTO contacts (name, category, carddav_account_id, carddav_uid)
      VALUES (?, ?, ?, ?)
    `).run('Alice Cooper', 'Sonstiges', accountId, 'urn:uuid:12345');

    const contactId = db.prepare('SELECT id FROM contacts WHERE name = ?').get('Alice Cooper').id;

    // Verify link
    const beforeDelete = db.prepare('SELECT carddav_account_id FROM contacts WHERE id = ?').get(contactId);
    assert.strictEqual(beforeDelete.carddav_account_id, accountId, 'Contact should be linked to account');

    // Delete account
    db.prepare('DELETE FROM carddav_accounts WHERE id = ?').run(accountId);

    // Contact should remain but link should be NULL
    const afterDelete = db.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
    assert.ok(afterDelete, 'Contact should still exist');
    assert.strictEqual(afterDelete.carddav_account_id, null, 'carddav_account_id should be SET NULL');
  });

  // ========================================
  // Data Integrity Tests
  // ========================================

  it('should handle enabled/disabled addressbook selection', () => {
    // Create account
    db.prepare(`
      INSERT INTO carddav_accounts (name, carddav_url, username, password)
      VALUES (?, ?, ?, ?)
    `).run('Nextcloud', 'https://nextcloud.example.com/dav', 'user@example.com', 'pass');

    const accountId = db.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('Nextcloud').id;

    // Add addressbooks
    db.prepare(`
      INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
      VALUES (?, ?, ?, ?), (?, ?, ?, ?)
    `).run(
      accountId, 'https://nextcloud.example.com/dav/contacts/private', 'Private', 1,
      accountId, 'https://nextcloud.example.com/dav/contacts/work', 'Work', 0
    );

    // Query enabled only
    const enabled = db.prepare('SELECT * FROM carddav_addressbook_selection WHERE account_id = ? AND enabled = 1').all(accountId);
    assert.strictEqual(enabled.length, 1, 'Should have 1 enabled addressbook');
    assert.strictEqual(enabled[0].addressbook_name, 'Private');

    // Query all
    const all = db.prepare('SELECT * FROM carddav_addressbook_selection WHERE account_id = ?').all(accountId);
    assert.strictEqual(all.length, 2, 'Should have 2 total addressbooks');
  });

  it('should handle is_primary flag on contact phones', () => {
    // Create contact
    db.prepare(`
      INSERT INTO contacts (name, category)
      VALUES (?, ?)
    `).run('Test Primary', 'Sonstiges');

    const contactId = db.prepare('SELECT id FROM contacts WHERE name = ?').get('Test Primary').id;

    // Add multiple phones with one primary
    db.prepare(`
      INSERT INTO contact_phones (contact_id, label, value, is_primary)
      VALUES (?, ?, ?, ?), (?, ?, ?, ?)
    `).run(
      contactId, 'mobile', '+1111111111', 1,
      contactId, 'home', '+2222222222', 0
    );

    // Query primary
    const primary = db.prepare('SELECT * FROM contact_phones WHERE contact_id = ? AND is_primary = 1').get(contactId);
    assert.ok(primary, 'Should have a primary phone');
    assert.strictEqual(primary.value, '+1111111111');
    assert.strictEqual(primary.label, 'mobile');
  });

  it('should allow manual contacts (NULL carddav_account_id)', () => {
    db.prepare(`
      INSERT INTO contacts (name, category, phone, email, carddav_account_id)
      VALUES (?, ?, ?, ?, ?)
    `).run('Manual Contact', 'Sonstiges', '+9999999999', 'manual@example.com', null);

    const contact = db.prepare('SELECT * FROM contacts WHERE name = ?').get('Manual Contact');
    assert.ok(contact, 'Manual contact should be created');
    assert.strictEqual(contact.carddav_account_id, null, 'Manual contact should have NULL carddav_account_id');
  });

  it('should enforce UNIQUE constraint on carddav_uid per account+addressbook', () => {
    // Create account
    db.prepare(`
      INSERT INTO carddav_accounts (name, carddav_url, username, password)
      VALUES (?, ?, ?, ?)
    `).run('Test Sync Account', 'https://carddav.test.com', 'sync@test.com', 'pass');

    const accountId = db.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('Test Sync Account').id;

    // Create first contact with CardDAV UID
    db.prepare(`
      INSERT INTO contacts (name, category, carddav_account_id, carddav_uid, carddav_addressbook_url)
      VALUES (?, ?, ?, ?, ?)
    `).run('Contact A', 'Sonstiges', accountId, 'urn:uuid:12345', 'https://carddav.test.com/addressbooks/main');

    const firstContact = db.prepare('SELECT * FROM contacts WHERE name = ?').get('Contact A');
    assert.ok(firstContact, 'First contact should be created');

    // Attempt to create duplicate with same account_id, addressbook_url, and uid should fail
    assert.throws(() => {
      db.prepare(`
        INSERT INTO contacts (name, category, carddav_account_id, carddav_uid, carddav_addressbook_url)
        VALUES (?, ?, ?, ?, ?)
      `).run('Contact B', 'Sonstiges', accountId, 'urn:uuid:12345', 'https://carddav.test.com/addressbooks/main');
    }, 'UNIQUE constraint should prevent duplicate carddav_uid in same account+addressbook');

    // But same UID in different addressbook should work
    db.prepare(`
      INSERT INTO contacts (name, category, carddav_account_id, carddav_uid, carddav_addressbook_url)
      VALUES (?, ?, ?, ?, ?)
    `).run('Contact C', 'Sonstiges', accountId, 'urn:uuid:12345', 'https://carddav.test.com/addressbooks/work');

    const differentAddressbook = db.prepare('SELECT * FROM contacts WHERE name = ?').get('Contact C');
    assert.ok(differentAddressbook, 'Same UID in different addressbook should be allowed');

    // Create another account
    db.prepare(`
      INSERT INTO carddav_accounts (name, carddav_url, username, password)
      VALUES (?, ?, ?, ?)
    `).run('Another Account', 'https://other.carddav.com', 'user@other.com', 'pass');

    const otherAccountId = db.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('Another Account').id;

    // Same UID in different account should work
    db.prepare(`
      INSERT INTO contacts (name, category, carddav_account_id, carddav_uid, carddav_addressbook_url)
      VALUES (?, ?, ?, ?, ?)
    `).run('Contact D', 'Sonstiges', otherAccountId, 'urn:uuid:12345', 'https://other.carddav.com/addressbooks/main');

    const differentAccount = db.prepare('SELECT * FROM contacts WHERE name = ?').get('Contact D');
    assert.ok(differentAccount, 'Same UID in different account should be allowed');
  });
});

// ========================================
// CardDAV Sync Service Tests
// ========================================

describe('CardDAV Sync Service', () => {
  let testDb;
  /** @type {(vCardText: string) => Record<string, any>} */
  let parseVCard;

  before(async () => {
    // Create in-memory test database
    testDb = new Database(':memory:');
    testDb.pragma('foreign_keys = ON');

    // Create minimal schema
    testDb.exec(`
      -- display_name/avatar_* stehen hier, seit der Contacts-Router die
      -- Identitaetsfarbe eines verknuepften Mitglieds mitliefert (Vollton-Regel,
      -- DESIGN.md). Diese Fixtures bauen ihr Schema von Hand statt ueber
      -- buildSchema; eine fehlende Spalte faellt deshalb erst als 500 auf.
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        display_name TEXT,
        avatar_color TEXT,
        avatar_data  TEXT
      );

      CREATE TABLE contacts (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        first_name TEXT, last_name TEXT, middle_name TEXT, name_prefix TEXT, name_suffix TEXT,
        category   TEXT NOT NULL DEFAULT 'Sonstiges',
        phone      TEXT,
        email      TEXT,
        address    TEXT,
        notes      TEXT,
        family_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      INSERT INTO users (username) VALUES ('testuser');
    `);

    // Apply Migration 30
    const migration30 = MIGRATIONS.find(m => m.version === 30);
    if (!migration30) {
      throw new Error('Migration 30 not found');
    }
    testDb.exec(migration30.up);

    // Import parseVCard helper for testing
    const cardavSync = await import('../server/services/cardav-sync.js');
    parseVCard = cardavSync.parseVCard;
  });

  // ========================================
  // vCard Parsing Tests
  // ========================================

  describe('parseVCard', () => {
    // --------------------------------------------------------
    // PHOTO (#2128): beide vCard-Formen, und der Typ aus TYPE=
    // --------------------------------------------------------
    const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    it('liest die vCard-4-Form PHOTO:data:image/...;base64,... (#2128)', () => {
      // Der Weg, den Nextcloud und iCloud heute schreiben. Vor #2128 sah der
      // Parser nur ENCODING=BASE64 und liess diese Karten ganz ohne Foto.
      const vCardText = `BEGIN:VCARD
VERSION:4.0
UID:urn:uuid:photo-4
FN:Vier Punkt Null
PHOTO:data:image/png;base64,${PNG_B64}
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.photo, `data:image/png;base64,${PNG_B64}`);
    });

    it('normalisiert die vCard-3-Form ENCODING=BASE64 zu einer data-URL (#2128)', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:photo-3
FN:Drei Punkt Null
PHOTO;ENCODING=BASE64;TYPE=PNG:${PNG_B64}
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.photo, `data:image/png;base64,${PNG_B64}`);
    });

    it('nimmt TYPE= in jeder Schreibweise und nie doppelt (#2128)', () => {
      // `TYPE=image/jpeg` ergab `image/image/jpeg` - der Wert wurde ungeprueft
      // hinter `image/` gesetzt. Jetzt entscheidet die Allowlist.
      const card = (/** @type {string} */ typeParam) => `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:photo-type
FN:Typ-Probe
PHOTO;ENCODING=BASE64;${typeParam}:${PNG_B64}
END:VCARD`;

      assert.strictEqual(parseVCard(card('TYPE=image/png')).photo, `data:image/png;base64,${PNG_B64}`,
        'TYPE=image/png darf nicht zu image/image/png werden');
      assert.strictEqual(parseVCard(card('TYPE=JPEG')).photo, `data:image/jpeg;base64,${PNG_B64}`);
      assert.strictEqual(parseVCard(card('TYPE=jpg')).photo, `data:image/jpeg;base64,${PNG_B64}`,
        'jpg und jpeg sind derselbe Typ');
      // Ein Typ, den die Allowlist nicht kennt, faellt auf jpeg zurueck statt
      // in das data-Praefix zu wandern.
      assert.strictEqual(parseVCard(card('TYPE=heic')).photo, `data:image/jpeg;base64,${PNG_B64}`);
    });

    it('laesst nur Bildtypen der Allowlist durch, auch in vCard 4 (#2128)', () => {
      const v4 = (/** @type {string} */ mime) => `BEGIN:VCARD
VERSION:4.0
UID:urn:uuid:photo-allow
FN:Allowlist
PHOTO:data:${mime};base64,${PNG_B64}
END:VCARD`;
      assert.equal(parseVCard(v4('image/svg+xml')).photo, null, 'SVG wird nie gespeichert');
      assert.equal(parseVCard(v4('image/bmp')).photo, null, 'bmp steht nicht auf der Allowlist');
      assert.strictEqual(parseVCard(v4('image/png')).photo, `data:image/png;base64,${PNG_B64}`);
    });

    it('should parse basic vCard with FN and UID', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.uid, 'urn:uuid:12345');
      assert.strictEqual(result.name, 'John Doe');
    });

    it('liest Properties mit Gruppe (RFC 6350 3.3: item1.EMAIL)', () => {
      const result = parseVCard(`BEGIN:VCARD
VERSION:3.0
item9.UID:urn:uuid:grouped
FN:Ada Lovelace
item1.TEL;TYPE=CELL:111
item1.X-ABLabel:Handy
item2.EMAIL;TYPE=INTERNET:ada@example.com
item3.ADR;TYPE=HOME:;;Hauptstr. 1;Berlin;;10115;Germany
X-FOO.BAR.TEL:888
END:VCARD`);
      assert.strictEqual(result.uid, 'urn:uuid:grouped');
      assert.deepStrictEqual(result.phones, [{ label: 'cell', value: '111' }]);
      assert.deepStrictEqual(result.emails, [{ label: 'internet', value: 'ada@example.com' }]);
      assert.strictEqual(result.addresses[0].city, 'Berlin');
    });

    it('should parse N as fallback when FN missing', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
N:Doe;John;Middle;Mr.;Jr.
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.uid, 'urn:uuid:12345');
      assert.ok(result.name.includes('Doe'));
      assert.ok(result.name.includes('John'));
    });

    it('should decode QUOTED-PRINTABLE names (vCard 2.1, Turkish chars)', () => {
      // "ı" = U+0131 = UTF-8 C4 B1 ; "ş" = U+015F = UTF-8 C5 9F. Without QP
      // decoding the whole name arrived literally as "Kalayc=C4=B1".
      const vCardText = `BEGIN:VCARD
VERSION:2.1
N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Kalayc=C4=B1;Ula=C5=9F;;;
FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Ula=C5=9F Kalayc=C4=B1
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.lastName, 'Kalaycı');
      assert.strictEqual(result.firstName, 'Ulaş');
      assert.strictEqual(result.name, 'Ulaş Kalaycı');
    });

    it('should join QUOTED-PRINTABLE soft line breaks', () => {
      // QP value spans two physical lines; the first ends with a soft '='.
      const vCardText = `BEGIN:VCARD
VERSION:2.1
N;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:Kalayc=C4=B1;Ula=C5=
=9F;;;
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.lastName, 'Kalaycı');
      assert.strictEqual(result.firstName, 'Ulaş');
    });

    it('should leave literal "=" untouched without QP declaration', () => {
      // Regression: only decode when ENCODING=QUOTED-PRINTABLE is declared,
      // otherwise ordinary values containing "=" would be corrupted.
      const vCardText = `BEGIN:VCARD
VERSION:3.0
FN:Formula
NOTE:a=C4=B1 stays raw
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.notes, 'a=C4=B1 stays raw');
    });

    it('should parse TEL fields with types', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
TEL;TYPE=CELL:+1234567890
TEL;TYPE=WORK:+0987654321
TEL;TYPE=HOME:+1111111111
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.phones.length, 3);

      const cellPhone = result.phones.find(p => p.label === 'cell');
      assert.ok(cellPhone);
      assert.strictEqual(cellPhone.value, '+1234567890');

      const workPhone = result.phones.find(p => p.label === 'work');
      assert.ok(workPhone);
      assert.strictEqual(workPhone.value, '+0987654321');
    });

    it('should parse EMAIL fields with types', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
EMAIL;TYPE=HOME:john@home.com
EMAIL;TYPE=WORK:john@work.com
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.emails.length, 2);

      const homeEmail = result.emails.find(e => e.label === 'home');
      assert.ok(homeEmail);
      assert.strictEqual(homeEmail.value, 'john@home.com');
    });

    it('should parse ADR fields', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
ADR;TYPE=HOME:;;123 Main St;Springfield;IL;62701;USA
ADR;TYPE=WORK:;;456 Office Blvd;Metropolis;NY;10001;USA
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.addresses.length, 2);

      const homeAddr = result.addresses.find(a => a.label === 'home');
      assert.ok(homeAddr);
      assert.strictEqual(homeAddr.street, '123 Main St');
      assert.strictEqual(homeAddr.city, 'Springfield');
      assert.strictEqual(homeAddr.state, 'IL');
      assert.strictEqual(homeAddr.postalCode, '62701');
      assert.strictEqual(homeAddr.country, 'USA');
    });

    it('should parse organization and job title', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
ORG:Acme Corporation
TITLE:Senior Engineer
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.organization, 'Acme Corporation');
      assert.strictEqual(result.jobTitle, 'Senior Engineer');
    });

    it('should parse birthday in various formats', () => {
      const vCardText1 = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
BDAY:1990-05-15
END:VCARD`;

      const result1 = parseVCard(vCardText1);
      assert.strictEqual(result1.birthday, '1990-05-15');

      const vCardText2 = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:Jane Doe
BDAY:19850312
END:VCARD`;

      const result2 = parseVCard(vCardText2);
      assert.strictEqual(result2.birthday, '1985-03-12');
    });

    // #2095: iCloud schreibt "Jahr unbekannt" als Platzhalterjahr 1604 mit
    // Marke im Parameter; vCard 4 schreibt --MMDD. Beide ergeben Tag und Monat
    // mit dem Platzhalterjahr 2000 und der Marke - nie 1604 als echtes Jahr.
    it('erkennt einen Geburtstag ohne Jahr (Apple 1604, vCard 4 --MMDD)', () => {
      const card = (bday) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:u\r\nFN:X\r\n${bday}\r\nEND:VCARD`;
      const apple = parseVCard(card('BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15'));
      assert.strictEqual(apple.birthday, '2000-03-15');
      assert.strictEqual(apple.birthdayYearUnknown, true);

      const appleValueDate = parseVCard(card('BDAY;VALUE=date;X-APPLE-OMIT-YEAR=1604:1604-02-29'));
      assert.strictEqual(appleValueDate.birthday, '2000-02-29', '29.02. bleibt gueltig');
      assert.strictEqual(appleValueDate.birthdayYearUnknown, true);

      const bare1604 = parseVCard(card('BDAY:1604-12-24'));
      assert.strictEqual(bare1604.birthday, '2000-12-24', 'ein Zwischenserver ohne Parameter');
      assert.strictEqual(bare1604.birthdayYearUnknown, true);

      for (const value of ['--0315', '--03-15']) {
        const v4 = parseVCard(card(`BDAY:${value}`));
        assert.strictEqual(v4.birthday, '2000-03-15', value);
        assert.strictEqual(v4.birthdayYearUnknown, true, value);
      }

      // Ein Jahr, das nicht dem Parameter entspricht, ist echt (sabre/vobject).
      const real = parseVCard(card('BDAY;X-APPLE-OMIT-YEAR=1604:1990-03-15'));
      assert.strictEqual(real.birthday, '1990-03-15');
      assert.strictEqual(real.birthdayYearUnknown, false);
      assert.strictEqual(parseVCard(card('BDAY:--0230')).birthday, null, 'kein 30. Februar');
    });

    // Mit Uhrzeit (RFC 2426 3.1.5 VALUE=date-time, RFC 6350 6.2.5) war der
    // Geburtstag hier `null`. Es zaehlt das Datum, wie es dasteht, ohne
    // Umrechnung der Zone - in UTC waere der letzte Fall der 17.
    it('liest das Datum eines BDAY mit Uhrzeit', () => {
      const card = (bday) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:u\r\nFN:X\r\n${bday}\r\nEND:VCARD`;
      for (const [line, expected] of [
        ['BDAY:1953-10-15T23:10:00Z', '1953-10-15'],
        ['BDAY;VALUE=date-time:1987-09-27T23:30:00-06:00', '1987-09-27'],
        ['BDAY:19531015T231000Z', '1953-10-15'],
        ['BDAY:1990-07-18T00:00:00+02:00', '1990-07-18'],
      ]) {
        const parsed = parseVCard(card(line));
        assert.strictEqual(parsed.birthday, expected, line);
        assert.strictEqual(parsed.birthdayYearUnknown, false, line);
      }

      const yearless = parseVCard(card('BDAY:--0315T1200'));
      assert.strictEqual(yearless.birthday, '2000-03-15');
      assert.strictEqual(yearless.birthdayYearUnknown, true);
    });

    it('should parse URL, NICKNAME, NOTE, CATEGORIES', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
URL:https://example.com
NICKNAME:Johnny
NOTE:Important contact
CATEGORIES:Friends
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.website, 'https://example.com');
      assert.strictEqual(result.nickname, 'Johnny');
      assert.strictEqual(result.notes, 'Important contact');
      assert.strictEqual(result.categories, 'Friends');
    });

    it('should handle line folding', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
NOTE:This is a very long note that spans
 multiple lines and should be
 concatenated properly
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.ok(result.notes.includes('very long note'));
      assert.ok(result.notes.includes('multiple lines'));
      assert.ok(result.notes.includes('concatenated properly'));
    });

    it('should handle vCards with minimal data', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:minimal
FN:Minimal Contact
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.uid, 'urn:uuid:minimal');
      assert.strictEqual(result.name, 'Minimal Contact');
      assert.strictEqual(result.phones.length, 0);
      assert.strictEqual(result.emails.length, 0);
      assert.strictEqual(result.addresses.length, 0);
    });

    it('should handle TEL without TYPE parameter', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:12345
FN:John Doe
TEL;CELL:+1234567890
TEL;VOICE;WORK:+0987654321
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.phones.length, 2);

      // Should extract CELL and WORK from parameter names
      const cellPhone = result.phones.find(p => p.label === 'cell');
      assert.ok(cellPhone);

      const workPhone = result.phones.find(p => p.label === 'work');
      assert.ok(workPhone);
    });

    // #531: mailbox.org & Co. liefern FN/N/ADR mit literalen vCard-Escapes.
    it('should unescape vCard sequences in FN', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:esc
FN:Surname\\, Given
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.name, 'Surname, Given');
    });

    it('should unescape and split N without breaking on escaped separators', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:esc-n
N:von M\\;ller;Anna\\,Marie;;;
END:VCARD`;

      const result = parseVCard(vCardText);
      // Escaped ';' und ',' bleiben Teil der Komponente, echte ';' trennen.
      assert.strictEqual(result.lastName, 'von M;ller');
      assert.strictEqual(result.firstName, 'Anna,Marie');
      // Anzeige einheitlich "Vorname Nachname" (#535).
      assert.strictEqual(result.name, 'Anna,Marie von M;ller');
    });

    it('should unescape ADR components', () => {
      const vCardText = `BEGIN:VCARD
VERSION:3.0
UID:urn:uuid:esc-adr
FN:John Doe
ADR;TYPE=HOME:;;Main St\\, 12;Spring\\;field;;62701;USA
END:VCARD`;

      const result = parseVCard(vCardText);
      assert.strictEqual(result.addresses[0].street, 'Main St, 12');
      assert.strictEqual(result.addresses[0].city, 'Spring;field');
    });
  });

  // ========================================
  // vCard Helper Functions (#531)
  // ========================================

  describe('unescapeVCardValue', () => {
    it('should unescape comma, semicolon, backslash and newline', () => {
      assert.strictEqual(unescapeVCardValue('a\\,b'), 'a,b');
      assert.strictEqual(unescapeVCardValue('a\\;b'), 'a;b');
      assert.strictEqual(unescapeVCardValue('a\\\\b'), 'a\\b');
      assert.strictEqual(unescapeVCardValue('a\\nb'), 'a\nb');
      assert.strictEqual(unescapeVCardValue('a\\Nb'), 'a\nb');
    });

    it('should leave unescaped text untouched and tolerate non-strings', () => {
      assert.strictEqual(unescapeVCardValue('plain text'), 'plain text');
      assert.strictEqual(unescapeVCardValue(null), null);
    });
  });

  describe('splitVCardValue', () => {
    it('should split on unescaped separators only', () => {
      assert.deepStrictEqual(splitVCardValue('a;b;c', ';'), ['a', 'b', 'c']);
      assert.deepStrictEqual(splitVCardValue('a\\;b;c', ';'), ['a\\;b', 'c']);
      assert.deepStrictEqual(splitVCardValue('solo', ';'), ['solo']);
    });
  });

  describe('deriveScalarContactFields', () => {
    it('should pick primary phone/email and compose an address string', () => {
      const scalar = deriveScalarContactFields({
        phones: [{ value: '+49 111' }, { value: '+49 222' }],
        emails: [{ value: 'a@example.com' }],
        addresses: [{ street: 'Main St 1', city: 'Berlin', state: null, postalCode: '10115', country: 'DE' }],
      });
      assert.strictEqual(scalar.phone, '+49 111');
      assert.strictEqual(scalar.email, 'a@example.com');
      assert.strictEqual(scalar.address, 'Main St 1, 10115 Berlin, DE');
    });

    it('should return nulls when no multi-value data exists', () => {
      const scalar = deriveScalarContactFields({ phones: [], emails: [], addresses: [] });
      assert.deepStrictEqual(scalar, { phone: null, email: null, address: null });
    });
  });

  describe('resolveContactCategory', () => {
    const KNOWN = [{ key: 'doctor', name: null }, { key: 'misc', name: null }, { key: 'vip', name: 'Wichtig' }];

    it('should fall back to misc for empty or unmapped values', () => {
      assert.strictEqual(resolveContactCategory(null, KNOWN), 'misc');
      assert.strictEqual(resolveContactCategory('', KNOWN), 'misc');
      assert.strictEqual(resolveContactCategory('Sonstiges', KNOWN), 'misc');
      assert.strictEqual(resolveContactCategory('Friends', KNOWN), 'misc');
    });

    it('should match a known key case-insensitively and use the first list entry', () => {
      assert.strictEqual(resolveContactCategory('Doctor', KNOWN), 'doctor');
      assert.strictEqual(resolveContactCategory('doctor,vip', KNOWN), 'doctor');
      assert.strictEqual(resolveContactCategory('wichtig', KNOWN), 'vip');
    });

    it('should fall back to the first known key when misc is absent', () => {
      const noMisc = [{ key: 'doctor', name: null }, { key: 'vip', name: null }];
      assert.strictEqual(resolveContactCategory(null, noMisc), 'doctor');
      assert.strictEqual(resolveContactCategory('unmapped', noMisc), 'doctor');
      // Leere Kategorie-Liste: letzter Rückfall bleibt der literale Key 'misc'.
      assert.strictEqual(resolveContactCategory('x', []), 'misc');
    });
  });

  // ========================================
  // Database Integration Tests
  // ========================================

  describe('Account Management (DB)', () => {
    it('should store and retrieve account correctly', () => {
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('Test Account', 'https://carddav.example.com', 'user@example.com', 'password123');

      const account = testDb.prepare('SELECT * FROM carddav_accounts WHERE name = ?').get('Test Account');
      assert.ok(account);
      assert.strictEqual(account.name, 'Test Account');
      assert.strictEqual(account.carddav_url, 'https://carddav.example.com');
      assert.strictEqual(account.username, 'user@example.com');
      assert.strictEqual(account.password, 'password123');
    });

    it('should create addressbook selections for account', () => {
      // Create own account first
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('Account For Addressbooks', 'https://example.com/dav', 'user1@example.com', 'pass');

      const accountId = testDb.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('Account For Addressbooks').id;

      testDb.prepare(`
        INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
        VALUES (?, ?, ?, ?), (?, ?, ?, ?)
      `).run(
        accountId, 'https://example.com/dav/addressbooks/personal', 'Personal', 1,
        accountId, 'https://example.com/dav/addressbooks/work', 'Work', 0
      );

      const enabled = testDb.prepare(`
        SELECT * FROM carddav_addressbook_selection
        WHERE account_id = ? AND enabled = 1
      `).all(accountId);

      assert.strictEqual(enabled.length, 1);
      assert.strictEqual(enabled[0].addressbook_name, 'Personal');

      const all = testDb.prepare(`
        SELECT * FROM carddav_addressbook_selection
        WHERE account_id = ?
      `).all(accountId);

      assert.strictEqual(all.length, 2);
    });

    it('should reject duplicate accounts (same URL + username)', () => {
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('Nextcloud Test', 'https://nextcloud.test.com/dav', 'user@nextcloud.com', 'pass1');

      // Attempt to insert duplicate
      assert.throws(() => {
        testDb.prepare(`
          INSERT INTO carddav_accounts (name, carddav_url, username, password)
          VALUES (?, ?, ?, ?)
        `).run('Nextcloud Test 2', 'https://nextcloud.test.com/dav', 'user@nextcloud.com', 'pass2');
      }, 'UNIQUE constraint should prevent duplicate carddav_url+username');
    });

    it('should delete account and set carddav_account_id = NULL on contacts', () => {
      // Create own account first
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('Account For Deletion', 'https://delete.example.com', 'user@delete.com', 'pass');

      const accountId = testDb.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('Account For Deletion').id;

      // Create contact linked to this account
      testDb.prepare(`
        INSERT INTO contacts (name, category, carddav_account_id, carddav_uid)
        VALUES (?, ?, ?, ?)
      `).run('Test Contact For Deletion', 'Sonstiges', accountId, 'urn:uuid:test-contact-delete');

      const contactId = testDb.prepare('SELECT id FROM contacts WHERE name = ?').get('Test Contact For Deletion').id;

      // Verify contact is linked
      const beforeDelete = testDb.prepare('SELECT carddav_account_id FROM contacts WHERE id = ?').get(contactId);
      assert.strictEqual(beforeDelete.carddav_account_id, accountId);

      // Delete account
      testDb.prepare('DELETE FROM carddav_accounts WHERE id = ?').run(accountId);

      // Contact should remain but carddav_account_id should be NULL
      const afterDelete = testDb.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
      assert.ok(afterDelete, 'Contact should still exist');
      assert.strictEqual(afterDelete.carddav_account_id, null, 'carddav_account_id should be SET NULL');
    });

    it('should retrieve password correctly from database', () => {
      // Create own account first
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('iCloud Password Test', 'https://contacts.icloud.com', 'test@icloud.com', 'my-secret-password');

      const account = testDb.prepare('SELECT * FROM carddav_accounts WHERE name = ?').get('iCloud Password Test');
      assert.strictEqual(account.password, 'my-secret-password', 'Password should be retrievable');
    });
  });

  describe('Addressbook Discovery UPSERT', () => {
    it('should insert new addressbook for account', () => {
      // Create own account first
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('iCloud UPSERT', 'https://contacts.upsert.icloud.com', 'test@upsert.com', 'pass');

      const accountId = testDb.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('iCloud UPSERT').id;

      testDb.prepare(`
        INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
        VALUES (?, ?, ?, ?)
      `).run(accountId, 'https://contacts.upsert.icloud.com/123456/personal', 'Personal', 1);

      const addressbook = testDb.prepare(`
        SELECT * FROM carddav_addressbook_selection
        WHERE account_id = ? AND addressbook_url = ?
      `).get(accountId, 'https://contacts.upsert.icloud.com/123456/personal');

      assert.ok(addressbook);
      assert.strictEqual(addressbook.addressbook_name, 'Personal');
      assert.strictEqual(addressbook.enabled, 1);
    });

    it('should update existing addressbook name while preserving enabled state', () => {
      // Create own account first
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('iCloud Update', 'https://contacts.update.icloud.com', 'test@update.com', 'pass');

      const accountId = testDb.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('iCloud Update').id;

      // Create initial addressbook
      testDb.prepare(`
        INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
        VALUES (?, ?, ?, ?)
      `).run(accountId, 'https://contacts.update.icloud.com/123456/personal', 'Personal', 1);

      const existing = testDb.prepare(`
        SELECT id, enabled FROM carddav_addressbook_selection
        WHERE account_id = ? AND addressbook_url = ?
      `).get(accountId, 'https://contacts.update.icloud.com/123456/personal');

      // Disable it
      testDb.prepare('UPDATE carddav_addressbook_selection SET enabled = 0 WHERE id = ?').run(existing.id);

      // Update name (simulating rediscovery)
      testDb.prepare(`
        UPDATE carddav_addressbook_selection
        SET addressbook_name = ?
        WHERE id = ?
      `).run('Personal Contacts', existing.id);

      const updated = testDb.prepare('SELECT * FROM carddav_addressbook_selection WHERE id = ?').get(existing.id);
      assert.strictEqual(updated.addressbook_name, 'Personal Contacts', 'Name should be updated');
      assert.strictEqual(updated.enabled, 0, 'Enabled state should be preserved');
    });

    it('should not insert duplicate addressbook for same account+url', () => {
      // Create own account first
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('iCloud Duplicate', 'https://contacts.duplicate.icloud.com', 'test@dup.com', 'pass');

      const accountId = testDb.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('iCloud Duplicate').id;

      // Create first addressbook
      testDb.prepare(`
        INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
        VALUES (?, ?, ?, ?)
      `).run(accountId, 'https://contacts.duplicate.icloud.com/123456/personal', 'Personal', 1);

      assert.throws(() => {
        testDb.prepare(`
          INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
          VALUES (?, ?, ?, ?)
        `).run(accountId, 'https://contacts.duplicate.icloud.com/123456/personal', 'Duplicate', 1);
      }, 'UNIQUE constraint should prevent duplicate account_id+addressbook_url');
    });
  });

  describe('Addressbook Toggle', () => {
    it('should toggle addressbook enabled state', () => {
      // Create own account first
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('iCloud Toggle', 'https://contacts.toggle.icloud.com', 'test@toggle.com', 'pass');

      const accountId = testDb.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('iCloud Toggle').id;

      // Create addressbook with enabled=0
      testDb.prepare(`
        INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
        VALUES (?, ?, ?, ?)
      `).run(accountId, 'https://contacts.toggle.icloud.com/123456/personal', 'Personal', 0);

      const addressbook = testDb.prepare(`
        SELECT * FROM carddav_addressbook_selection
        WHERE account_id = ? AND addressbook_url = ?
      `).get(accountId, 'https://contacts.toggle.icloud.com/123456/personal');

      // Initially disabled
      assert.strictEqual(addressbook.enabled, 0);

      // Enable it
      testDb.prepare('UPDATE carddav_addressbook_selection SET enabled = 1 WHERE id = ?').run(addressbook.id);

      const enabled = testDb.prepare('SELECT * FROM carddav_addressbook_selection WHERE id = ?').get(addressbook.id);
      assert.strictEqual(enabled.enabled, 1);

      // Disable it again
      testDb.prepare('UPDATE carddav_addressbook_selection SET enabled = 0 WHERE id = ?').run(addressbook.id);

      const disabled = testDb.prepare('SELECT * FROM carddav_addressbook_selection WHERE id = ?').get(addressbook.id);
      assert.strictEqual(disabled.enabled, 0);
    });
  });

  describe('Contact Merge Logic (DB)', () => {
    let aliceContact;
    let accountId;

    before(() => {
      // Create account
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('Account For vCard', 'https://vcard.example.com', 'user@vcard.com', 'pass');

      accountId = testDb.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('Account For vCard').id;

      // Create Alice Smith
      testDb.prepare(`
        INSERT INTO contacts (
          name, category, organization, job_title, birthday, website,
          nickname, notes,
          carddav_account_id, carddav_uid, carddav_addressbook_url
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'Alice Smith',
        'Sonstiges',
        'Tech Corp',
        'Developer',
        '1990-01-15',
        'https://alice.dev',
        'Ali',
        'Great developer',
        accountId,
        'urn:uuid:alice-123',
        'https://vcard.example.com/addressbooks/personal'
      );

      aliceContact = testDb.prepare('SELECT * FROM contacts WHERE name = ?').get('Alice Smith');
    });

    it('should create new contact from vCard', () => {
      assert.ok(aliceContact);
      assert.strictEqual(aliceContact.organization, 'Tech Corp');
      assert.strictEqual(aliceContact.job_title, 'Developer');
      assert.strictEqual(aliceContact.birthday, '1990-01-15');
      assert.strictEqual(aliceContact.carddav_uid, 'urn:uuid:alice-123');
    });

    it('should add multiple phones to contact', () => {
      testDb.prepare(`
        INSERT INTO contact_phones (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?), (?, ?, ?, ?)
      `).run(
        aliceContact.id, 'mobile', '+1234567890', 1,
        aliceContact.id, 'work', '+0987654321', 0
      );

      const phones = testDb.prepare('SELECT * FROM contact_phones WHERE contact_id = ?').all(aliceContact.id);
      assert.strictEqual(phones.length, 2);

      const primary = phones.find(p => p.is_primary === 1);
      assert.ok(primary);
      assert.strictEqual(primary.value, '+1234567890');
    });

    it('should add multiple emails to contact', () => {
      testDb.prepare(`
        INSERT INTO contact_emails (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?), (?, ?, ?, ?)
      `).run(
        aliceContact.id, 'home', 'alice@home.com', 1,
        aliceContact.id, 'work', 'alice@work.com', 0
      );

      const emails = testDb.prepare('SELECT * FROM contact_emails WHERE contact_id = ?').all(aliceContact.id);
      assert.strictEqual(emails.length, 2);

      const primary = emails.find(e => e.is_primary === 1);
      assert.ok(primary);
      assert.strictEqual(primary.value, 'alice@home.com');
    });

    it('should add multiple addresses to contact', () => {
      testDb.prepare(`
        INSERT INTO contact_addresses (contact_id, label, street, city, state, postal_code, country, is_primary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        aliceContact.id, 'home', '123 Main St', 'Springfield', 'IL', '62701', 'USA', 1
      );

      const addresses = testDb.prepare('SELECT * FROM contact_addresses WHERE contact_id = ?').all(aliceContact.id);
      assert.strictEqual(addresses.length, 1);
      assert.strictEqual(addresses[0].street, '123 Main St');
      assert.strictEqual(addresses[0].is_primary, 1);
    });

    it('should preserve primary entries when updating multi-values', () => {
      // Mark first phone as primary (manually set)
      testDb.prepare('UPDATE contact_phones SET is_primary = 1 WHERE contact_id = ? AND label = ?')
        .run(aliceContact.id, 'mobile');

      // Delete non-primary phones (simulating sync update)
      testDb.prepare('DELETE FROM contact_phones WHERE contact_id = ? AND is_primary = 0')
        .run(aliceContact.id);

      // Add new phones from vCard
      testDb.prepare(`
        INSERT INTO contact_phones (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?)
      `).run(aliceContact.id, 'home', '+9999999999', 0);

      const phones = testDb.prepare('SELECT * FROM contact_phones WHERE contact_id = ?').all(aliceContact.id);

      // Should have primary mobile + new home phone
      assert.strictEqual(phones.length, 2);

      const primaryPhone = phones.find(p => p.is_primary === 1);
      assert.ok(primaryPhone);
      assert.strictEqual(primaryPhone.label, 'mobile');
    });

    it('should find contact by email match', () => {
      // Create manual contact with email
      testDb.prepare(`
        INSERT INTO contacts (name, category, email)
        VALUES (?, ?, ?)
      `).run('Bob Jones', 'Sonstiges', 'bob@example.com');

      const contactId = testDb.prepare('SELECT id FROM contacts WHERE name = ?').get('Bob Jones').id;

      // Also add to contact_emails
      testDb.prepare(`
        INSERT INTO contact_emails (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?)
      `).run(contactId, 'work', 'bob@work.com', 0);

      // Search by email (simulating merge logic)
      const foundByOldEmail = testDb.prepare(`
        SELECT c.* FROM contacts c
        WHERE c.email = ?
      `).get('bob@example.com');

      assert.ok(foundByOldEmail);
      assert.strictEqual(foundByOldEmail.name, 'Bob Jones');

      const foundByNewEmail = testDb.prepare(`
        SELECT c.* FROM contacts c
        LEFT JOIN contact_emails ce ON c.id = ce.contact_id
        WHERE ce.value = ?
      `).get('bob@work.com');

      assert.ok(foundByNewEmail);
      assert.strictEqual(foundByNewEmail.name, 'Bob Jones');
    });

    it('should find contact by phone match', () => {
      // Create manual contact with phone
      testDb.prepare(`
        INSERT INTO contacts (name, category, phone)
        VALUES (?, ?, ?)
      `).run('Carol White', 'Sonstiges', '+5555555555');

      const contactId = testDb.prepare('SELECT id FROM contacts WHERE name = ?').get('Carol White').id;

      // Also add to contact_phones
      testDb.prepare(`
        INSERT INTO contact_phones (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?)
      `).run(contactId, 'mobile', '+6666666666', 0);

      // Search by phone (simulating merge logic)
      const foundByOldPhone = testDb.prepare(`
        SELECT c.* FROM contacts c
        WHERE c.phone = ?
      `).get('+5555555555');

      assert.ok(foundByOldPhone);
      assert.strictEqual(foundByOldPhone.name, 'Carol White');

      const foundByNewPhone = testDb.prepare(`
        SELECT c.* FROM contacts c
        LEFT JOIN contact_phones cp ON c.id = cp.contact_id
        WHERE cp.value = ?
      `).get('+6666666666');

      assert.ok(foundByNewPhone);
      assert.strictEqual(foundByNewPhone.name, 'Carol White');
    });

    it('should only update NULL fields when merging', () => {
      // Create contact with some fields filled
      testDb.prepare(`
        INSERT INTO contacts (name, category, organization, job_title)
        VALUES (?, ?, ?, ?)
      `).run('Dave Brown', 'Sonstiges', 'Local Company', 'Manager');

      const contactId = testDb.prepare('SELECT id FROM contacts WHERE name = ?').get('Dave Brown').id;

      // Simulate merge: only update NULL fields
      const updates = [];
      const values = [];

      const contact = testDb.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);

      // birthday is NULL, should update
      if (contact.birthday === null) {
        updates.push('birthday = ?');
        values.push('1985-07-20');
      }

      // organization is NOT NULL, should not update
      if (contact.organization === null) {
        updates.push('organization = ?');
        values.push('New Company');
      }

      values.push(contactId);

      if (updates.length > 0) {
        testDb.prepare(`UPDATE contacts SET ${updates.join(', ')} WHERE id = ?`).run(...values);
      }

      const updated = testDb.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);

      // birthday should be updated
      assert.strictEqual(updated.birthday, '1985-07-20');

      // organization should remain unchanged
      assert.strictEqual(updated.organization, 'Local Company');
    });

    it('should update existing contact when cardav_uid matches', () => {
      // Create own account first
      testDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password)
        VALUES (?, ?, ?, ?)
      `).run('iCloud Sync Account', 'https://contacts.sync.icloud.com', 'test@sync.com', 'pass');

      const accountId = testDb.prepare('SELECT id FROM carddav_accounts WHERE name = ?').get('iCloud Sync Account').id;

      // Create initial contact from CardDAV
      testDb.prepare(`
        INSERT INTO contacts (
          name, category, organization, job_title,
          carddav_account_id, carddav_uid, carddav_addressbook_url
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        'John Sync',
        'Sonstiges',
        'SyncCorp',
        'Engineer',
        accountId,
        'urn:uuid:sync-test-123',
        'https://contacts.sync.icloud.com/123456/personal'
      );

      const contactId = testDb.prepare('SELECT id FROM contacts WHERE name = ?').get('John Sync').id;

      // User manually sets birthday
      testDb.prepare('UPDATE contacts SET birthday = ? WHERE id = ?').run('1990-05-15', contactId);

      // Simulate sync update (only update NULL fields)
      const contact = testDb.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);

      const updates = [];
      const values = [];

      // website is NULL, should update
      if (contact.website === null) {
        updates.push('website = ?');
        values.push('https://john.example.com');
      }

      // birthday is NOT NULL (user set it), should not update
      if (contact.birthday === null) {
        updates.push('birthday = ?');
        values.push('1985-01-01');
      }

      // organization is NOT NULL, should not update
      if (contact.organization === null) {
        updates.push('organization = ?');
        values.push('Different Corp');
      }

      if (updates.length > 0) {
        values.push(contactId);
        testDb.prepare(`UPDATE contacts SET ${updates.join(', ')} WHERE id = ?`).run(...values);
      }

      const updated = testDb.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);

      // website should be updated (was NULL)
      assert.strictEqual(updated.website, 'https://john.example.com');

      // birthday should remain unchanged (user's manual value)
      assert.strictEqual(updated.birthday, '1990-05-15');

      // organization should remain unchanged
      assert.strictEqual(updated.organization, 'SyncCorp');
    });
  });

  // ========================================
  // Migration 91: heal contacts synced before the #531 fix
  // ========================================

  describe('Migration 91: heal broken CardDAV contacts (#531)', () => {
    it('unescapes names, maps Sonstiges→misc and backfills primary phone/email', () => {
      // Broken contact as produced before the fix: escaped name, localized
      // fallback category, NULL scalar fields, but multi-value rows present.
      const broken = testDb.prepare(`
        INSERT INTO contacts (name, category, phone, email, carddav_uid)
        VALUES (?, 'Sonstiges', NULL, NULL, ?)
      `).run('Surname\\, Given', 'urn:uuid:heal-1');
      const id = broken.lastInsertRowid;

      testDb.prepare(`
        INSERT INTO contact_phones (contact_id, label, value, is_primary)
        VALUES (?, 'cell', '+49 30 111', 1), (?, 'work', '+49 30 222', 0)
      `).run(id, id);
      testDb.prepare(`
        INSERT INTO contact_emails (contact_id, label, value, is_primary)
        VALUES (?, 'home', 'heal@example.com', 1)
      `).run(id);

      // A manual (non-CardDAV) contact with the same category must stay untouched.
      const manual = testDb.prepare(`
        INSERT INTO contacts (name, category, carddav_uid) VALUES ('Manual', 'Sonstiges', NULL)
      `).run();

      const migration91 = MIGRATIONS.find(m => m.version === 91);
      assert.ok(migration91, 'Migration 91 exists');
      testDb.exec(migration91.up);

      const healed = testDb.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
      assert.strictEqual(healed.name, 'Surname, Given');
      assert.strictEqual(healed.category, 'misc');
      assert.strictEqual(healed.phone, '+49 30 111');
      assert.strictEqual(healed.email, 'heal@example.com');

      const untouched = testDb.prepare('SELECT * FROM contacts WHERE id = ?').get(manual.lastInsertRowid);
      assert.strictEqual(untouched.category, 'Sonstiges', 'manual contact category unchanged');
    });
  });
});

// ========================================
// Multi-Value Validators
// ========================================

describe('Multi-Value Validators', () => {
  let validatePhones, validateEmails, validateAddresses;

  before(async () => {
    const validators = await import('../server/routes/contacts.js');
    validatePhones = validators.validatePhones;
    validateEmails = validators.validateEmails;
    validateAddresses = validators.validateAddresses;
  });

  describe('validatePhones', () => {
    it('should reject non-array input', () => {
      const result = validatePhones('not-an-array');
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Phones must be an array');
    });

    it('should reject null element', () => {
      const result = validatePhones([null]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Phone entry must be an object');
    });

    it('should reject primitive element', () => {
      const result = validatePhones(['string']);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Phone entry must be an object');
    });

    it('should reject phone without label', () => {
      const result = validatePhones([{ value: '+123' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Phone requires label and value');
    });

    it('should reject phone with whitespace-only label', () => {
      const result = validatePhones([{ label: '   ', value: '+123' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Phone label invalid or too long');
    });

    it('should reject phone with whitespace-only value', () => {
      const result = validatePhones([{ label: 'mobile', value: '   ' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Phone value invalid or too long');
    });

    it('should reject phone with too long label', () => {
      const result = validatePhones([{ label: 'x'.repeat(51), value: '+123' }]);
      assert.strictEqual(result.valid, false);
      assert.ok(result.error.includes('Phone label invalid or too long'));
    });

    it('should reject non-boolean isPrimary', () => {
      const result = validatePhones([{ label: 'mobile', value: '+123', isPrimary: 'true' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Phone isPrimary must be boolean');
    });

    it('should reject array exceeding max length', () => {
      const phones = Array(21).fill({ label: 'mobile', value: '+123' });
      const result = validatePhones(phones);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Too many phone entries (max 20)');
    });

    it('should accept valid phones array', () => {
      const result = validatePhones([
        { label: 'mobile', value: '+1234567890', isPrimary: true },
        { label: 'work', value: '+0987654321' }
      ]);
      assert.strictEqual(result.valid, true);
    });

    it('should accept phones at max array length', () => {
      const phones = Array(20).fill({ label: 'mobile', value: '+123' });
      const result = validatePhones(phones);
      assert.strictEqual(result.valid, true);
    });
  });

  describe('validateEmails', () => {
    it('should reject non-array input', () => {
      const result = validateEmails('not-an-array');
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Emails must be an array');
    });

    it('should reject null element', () => {
      const result = validateEmails([null]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Email entry must be an object');
    });

    it('should reject primitive element', () => {
      const result = validateEmails([42]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Email entry must be an object');
    });

    it('should reject email without value', () => {
      const result = validateEmails([{ label: 'work' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Email requires label and value');
    });

    it('should reject email with whitespace-only label', () => {
      const result = validateEmails([{ label: '  ', value: 'test@example.com' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Email label invalid or too long');
    });

    it('should reject email with whitespace-only value', () => {
      const result = validateEmails([{ label: 'work', value: '   ' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Email value invalid or too long');
    });

    it('should reject invalid email format', () => {
      const result = validateEmails([{ label: 'work', value: 'notanemail' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Email value must be a valid email address');
    });

    it('should reject email with too long value', () => {
      const result = validateEmails([{ label: 'work', value: 'x'.repeat(256) }]);
      assert.strictEqual(result.valid, false);
      assert.ok(result.error.includes('Email value invalid or too long'));
    });

    it('should reject non-boolean isPrimary', () => {
      const result = validateEmails([{ label: 'work', value: 'test@example.com', isPrimary: 1 }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Email isPrimary must be boolean');
    });

    it('should reject array exceeding max length', () => {
      const emails = Array(21).fill({ label: 'work', value: 'test@example.com' });
      const result = validateEmails(emails);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Too many email entries (max 20)');
    });

    it('should accept valid emails array', () => {
      const result = validateEmails([
        { label: 'work', value: 'john@work.com', isPrimary: true },
        { label: 'home', value: 'john@home.com' }
      ]);
      assert.strictEqual(result.valid, true);
    });

    it('should accept emails at max array length', () => {
      const emails = Array(20).fill({ label: 'work', value: 'test@example.com' });
      const result = validateEmails(emails);
      assert.strictEqual(result.valid, true);
    });
  });

  describe('validateAddresses', () => {
    it('should reject non-array input', () => {
      const result = validateAddresses('not-an-array');
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Addresses must be an array');
    });

    it('should reject null element', () => {
      const result = validateAddresses([null]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Address entry must be an object');
    });

    it('should reject undefined element', () => {
      const result = validateAddresses([undefined]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Address entry must be an object');
    });

    it('should reject address without label', () => {
      const result = validateAddresses([{ street: '123 Main St' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Address requires label');
    });

    it('should reject address with whitespace-only label', () => {
      const result = validateAddresses([{ label: '\t\n  ', street: '123 Main St' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Address label invalid or too long');
    });

    it('should reject address with too long street', () => {
      const result = validateAddresses([{ label: 'home', street: 'x'.repeat(256) }]);
      assert.strictEqual(result.valid, false);
      assert.ok(result.error.includes('Address street invalid or too long'));
    });

    it('should reject non-boolean isPrimary', () => {
      const result = validateAddresses([{ label: 'home', street: '123 Main', isPrimary: 'yes' }]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Address isPrimary must be boolean');
    });

    it('should reject array exceeding max length', () => {
      const addresses = Array(21).fill({ label: 'home' });
      const result = validateAddresses(addresses);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.error, 'Too many address entries (max 20)');
    });

    it('should accept valid addresses array', () => {
      const result = validateAddresses([
        {
          label: 'home',
          street: '123 Main St',
          city: 'Springfield',
          state: 'IL',
          postalCode: '62701',
          country: 'USA',
          isPrimary: true
        },
        {
          label: 'work',
          street: '456 Office Blvd',
          city: 'Metropolis'
        }
      ]);
      assert.strictEqual(result.valid, true);
    });

    it('should accept addresses at max array length', () => {
      const addresses = Array(20).fill({ label: 'home' });
      const result = validateAddresses(addresses);
      assert.strictEqual(result.valid, true);
    });
  });
});

// ========================================
// CardDAV API Routes
// ========================================

/**
 * Die Anfrage eines angemeldeten Admins (Nutzer 1 des API-Schemas), wie
 * requireAuth und requireAdmin sie hinterlassen: "Adressbuecher aktualisieren"
 * fragt das Admin-Recht nach der Abfrage beim Server noch einmal (#2947).
 */
const ADMIN_SESSION = Object.freeze({
  authUserId: 1, authRole: 'admin', authMethod: 'session', sessionModuleAccess: null,
  method: 'POST', baseUrl: '/api/v1/contacts/cardav', path: '/accounts/1/addressbooks/refresh',
});

describe('CardDAV API Routes', () => {
  /** @type {any} */
  let apiTestDb;

  before(async () => {
    // Create in-memory test database for API routes
    apiTestDb = new Database(':memory:');
    apiTestDb.pragma('foreign_keys = ON');

    // Create minimal schema
    apiTestDb.exec(`
      -- display_name/avatar_* stehen hier, seit der Contacts-Router die
      -- Identitaetsfarbe eines verknuepften Mitglieds mitliefert (Vollton-Regel,
      -- DESIGN.md). Diese Fixtures bauen ihr Schema von Hand statt ueber
      -- buildSchema; eine fehlende Spalte faellt deshalb erst als 500 auf.
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        display_name TEXT,
        avatar_color TEXT,
        avatar_data  TEXT,
        -- Seit #2947 fragt "Adressbuecher aktualisieren" nach der Abfrage beim
        -- Server, ob das Konto noch Admin ist (requestAsOfNow): Rolle, Status
        -- und die zwei Tabellen, an denen der Akteur seine Art abliest.
        role TEXT NOT NULL DEFAULT 'admin',
        family_role TEXT,
        deactivated_at TEXT
      );
      CREATE TABLE split_expense_guest_users (user_id INTEGER);
      CREATE TABLE display_accounts (user_id INTEGER);

      CREATE TABLE contacts (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        first_name TEXT, last_name TEXT, middle_name TEXT, name_prefix TEXT, name_suffix TEXT,
        category   TEXT NOT NULL DEFAULT 'Sonstiges',
        phone      TEXT,
        email      TEXT,
        address    TEXT,
        notes      TEXT,
        family_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      INSERT INTO users (username) VALUES ('testuser');
    `);

    // Apply Migration 30 to create CardDAV tables
    const migration30 = MIGRATIONS.find(m => m.version === 30);
    if (!migration30) {
      throw new Error('Migration 30 not found');
    }
    apiTestDb.exec(migration30.up);

    // Spätere Migrationen, die die CardDAV-Tabellen erweitern, müssen hier
    // mitlaufen - sonst testet die Routen-Schicht gegen ein Schema, das es nicht
    // mehr gibt. 92: last_error/last_error_at am Konto, 93: last_error je
    // Adressbuch (sichtbare Sync-Fehler, #534).
    // 336: the write-back columns (#1760).
    for (const version of [92, 93, 336]) {
      const migration = MIGRATIONS.find(m => m.version === version);
      if (!migration) {
        throw new Error(`Migration ${version} not found`);
      }
      apiTestDb.exec(migration.up);
    }

    // Override db.get() to use our test database
    const dbModule = await import('../server/db.js');
    dbModule._setTestDatabase(apiTestDb);

    // Mock testConnection for API route tests
    const cardavSync = await import('../server/services/cardav-sync.js');
    cardavSync._mockTestConnection(async () => ({
      ok: true,
      addressbooks: [
        { url: 'https://example.com/carddav/addressbook1', displayName: 'Contacts' },
        { url: 'https://example.com/carddav/addressbook2', displayName: 'Work' }
      ]
    }));

    // Mock syncAccount for API route tests
    cardavSync._mockSyncAccount(async () => ({
      synced: true,
      contactsAdded: 5,
      contactsUpdated: 3
    }));
  });

  after(async () => {
    // Restore original database
    const dbModule = await import('../server/db.js');
    dbModule._resetTestDatabase();

    // Reset testConnection mock
    const cardavSync = await import('../server/services/cardav-sync.js');
    cardavSync._mockTestConnection(null);

    // Reset syncAccount mock
    cardavSync._mockSyncAccount(null);
  });

  describe('Account Management', () => {
    it('GET /accounts - should return empty array when no accounts', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      const req = { params: {}, query: {}, body: {} };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const getHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.get
      )?.route?.stack.at(-1)?.handle;

      assert.ok(getHandler, 'GET /accounts handler should exist');
      await getHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.ok(Array.isArray(res.data.data));
      assert.strictEqual(res.data.data.length, 0);
    });

    it('GET /accounts - should return accounts with correct shape', async () => {
      // Insert test account
      apiTestDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run('Test iCloud', 'https://contacts.icloud.com', 'test@icloud.com', 'secret', '2026-05-01T10:00:00Z');

      const cardavRouter = await import('../server/routes/cardav.js');
      const req = { params: {}, query: {}, body: {} };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const getHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.get
      )?.route?.stack.at(-1)?.handle;

      await getHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.ok(Array.isArray(res.data.data));
      assert.strictEqual(res.data.data.length, 1);

      const account = res.data.data[0];
      assert.strictEqual(account.name, 'Test iCloud');
      assert.strictEqual(account.cardavUrl, 'https://contacts.icloud.com');
      assert.strictEqual(account.username, 'test@icloud.com');
      assert.strictEqual(account.createdAt, '2026-05-01T10:00:00Z');
      assert.ok(!account.password, 'Password should not be exposed');
    });

    it('POST /accounts - should create account and discover addressbooks', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      const req = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Test Account',
          cardavUrl: 'https://example.com/carddav',
          username: 'testuser',
          password: 'testpass'
        }
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      assert.ok(postHandler, 'POST /accounts handler should exist');
      await postHandler(req, res);

      assert.strictEqual(res.statusCode, 201);
      assert.ok(res.data.data.account);
      assert.ok(res.data.data.account.id);
      assert.strictEqual(res.data.data.account.name, 'Test Account');
      assert.ok(Array.isArray(res.data.data.addressbooks));
    });

    it('POST /accounts - should return 400 for missing name', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      const req = {
        params: {},
        query: {},
        body: {
          cardavUrl: 'https://example.com/carddav',
          username: 'testuser',
          password: 'testpass'
        }
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postHandler(req, res);

      assert.strictEqual(res.statusCode, 400);
      assert.ok(res.data.error.includes('Name'));
    });

    it('DELETE /accounts/:id - should delete account and cascade addressbooks', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      // First create an account to delete
      const createReq = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Account to Delete',
          cardavUrl: 'https://example.com/carddav',
          username: 'deleteuser',
          password: 'deletepass'
        }
      };
      const createRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postHandler(createReq, createRes);
      const accountId = createRes.data.data.account.id;

      // Now delete it
      const req = {
        params: { id: String(accountId) },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const deleteHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id' && layer.route.methods.delete
      )?.route?.stack.at(-1)?.handle;

      assert.ok(deleteHandler, 'DELETE /accounts/:id handler should exist');
      await deleteHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.data.data.deleted, true);
    });

    it('DELETE /accounts/:id - should return 400 for invalid ID', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      const req = {
        params: { id: 'invalid' },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const deleteHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id' && layer.route.methods.delete
      )?.route?.stack.at(-1)?.handle;

      await deleteHandler(req, res);

      assert.strictEqual(res.statusCode, 400);
      assert.ok(res.data.error.includes('Invalid ID'));
    });
  });

  describe('Connection & Discovery', () => {
    it('POST /accounts/:id/test - should test connection', async () => {
      // Insert test account directly into DB
      const result = apiTestDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run('Test Connection Account', 'https://example.com/carddav-test', 'testuser-connection', 'testpass', '2026-05-04T10:00:00Z');

      const accountId = result.lastInsertRowid;

      const cardavRouter = await import('../server/routes/cardav.js');

      // Test connection
      const req = {
        params: { id: String(accountId) },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const testHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id/test' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      assert.ok(testHandler, 'POST /accounts/:id/test handler should exist');
      await testHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.ok('ok' in res.data.data);
      assert.ok(Array.isArray(res.data.data.addressbooks));
    });

    it('GET /accounts/:id/addressbooks - should list addressbooks', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      // Create account first
      const createReq = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Addressbooks Test Account',
          cardavUrl: 'https://example.com/carddav-ab',
          username: 'testuser-ab',
          password: 'testpass'
        }
      };
      const createRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postAccountHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postAccountHandler(createReq, createRes);
      const accountId = createRes.data.data.account.id;

      // Get addressbooks
      const req = {
        params: { id: String(accountId) },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const getHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id/addressbooks' && layer.route.methods.get
      )?.route?.stack.at(-1)?.handle;

      assert.ok(getHandler, 'GET /accounts/:id/addressbooks handler should exist');
      await getHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.ok(Array.isArray(res.data.data));
      if (res.data.data.length > 0) {
        const ab = res.data.data[0];
        assert.ok(ab.id);
        assert.ok(ab.url);
        assert.ok(ab.name);
        assert.ok('enabled' in ab);
      }
    });

    it('GET /accounts/:id/addressbooks - should return empty array when none', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      const req = {
        params: { id: '99999' },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const getHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id/addressbooks' && layer.route.methods.get
      )?.route?.stack.at(-1)?.handle;

      await getHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.ok(Array.isArray(res.data.data));
      assert.strictEqual(res.data.data.length, 0);
    });

    it('POST /accounts/:id/addressbooks/refresh - should refresh addressbooks', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      // Create account first
      const createReq = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Refresh Test Account',
          cardavUrl: 'https://example.com/carddav-refresh',
          username: 'testuser-refresh',
          password: 'testpass'
        }
      };
      const createRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postAccountHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postAccountHandler(createReq, createRes);
      const accountId = createRes.data.data.account.id;

      // Refresh addressbooks
      const req = {
        ...ADMIN_SESSION,
        params: { id: String(accountId) },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const refreshHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id/addressbooks/refresh' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      assert.ok(refreshHandler, 'POST /accounts/:id/addressbooks/refresh handler should exist');
      await refreshHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.ok(Array.isArray(res.data.data));
    });

  });

  // Die Abfrage beim Server, waehrenddessen geaendert (#2947): eigener Block,
  // die Handler-Anfragen tragen eine Admin-Sitzung (ADMIN_SESSION).
  describe('Abfrage beim Server, waehrenddessen geaendert (#2947)', () => {
    // Die Abfrage beim Server ist ein await; der Test haelt sie an, aendert das
    // Konto und gibt sie dann frei (#2947).
    /**
     * @param {number|bigint} accountId
     * @param {() => void} during
     */
    async function refreshWhileHeld(accountId, during) {
      const cardavRouter = await import('../server/routes/cardav.js');
      const cardavSync = await import('../server/services/cardav-sync.js');
      /** @type {() => void} */
      let release = () => {};
      const gate = new Promise((resolve) => { release = () => resolve(undefined); });
      /** @type {() => void} */
      let asked = () => {};
      const started = new Promise((resolve) => { asked = () => resolve(undefined); });
      cardavSync._mockTestConnection(async () => {
        asked();
        await gate;
        return { ok: true, addressbooks: [{ url: 'https://old.example/carddav/held', displayName: 'Alt' }] };
      });
      /** @type {any} */
      const res = {
        statusCode: 200,
        status(/** @type {number} */ code) { this.statusCode = code; return this; },
        json(/** @type {unknown} */ data) { this.data = data; return this; },
      };
      const refreshHandler = /** @type {any} */ (cardavRouter.default).stack.find(
        (/** @type {any} */ layer) => layer.route?.path === '/accounts/:id/addressbooks/refresh' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;
      try {
        const pending = refreshHandler({ ...ADMIN_SESSION, params: { id: String(accountId) }, query: {}, body: {} }, res);
        await started;
        during();
        release();
        await pending;
      } finally {
        cardavSync._mockTestConnection(async () => ({
          ok: true,
          addressbooks: [
            { url: 'https://example.com/carddav/addressbook1', displayName: 'Contacts' },
            { url: 'https://example.com/carddav/addressbook2', displayName: 'Work' }
          ]
        }));
      }
      return res;
    }

    it('POST /accounts/:id/addressbooks/refresh - an account deleted during the query answers 404 as before it (#2947)', async () => {
      const accountId = apiTestDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES ('Weg', 'https://old.example/carddav/', 'gone-2947', 'p')
      `).run().lastInsertRowid;
      const res = await refreshWhileHeld(accountId, () => {
        apiTestDb.prepare('DELETE FROM carddav_accounts WHERE id = ?').run(accountId);
      });
      assert.deepEqual([res.statusCode, res.data], [404, { error: 'Account not found', errorCode: 'account_not_found', code: 404 }]);
    });

    it('POST /accounts - an admin demoted during the connection test gets the admin refusal, no account (#2947)', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');
      const cardavSync = await import('../server/services/cardav-sync.js');
      const before = apiTestDb.prepare('SELECT COUNT(*) AS n FROM carddav_accounts').get().n;
      cardavSync._mockTestConnection(async () => {
        apiTestDb.prepare("UPDATE users SET role = 'member' WHERE id = 1").run();
        return { ok: true, addressbooks: [{ url: 'https://example.com/carddav/new', displayName: 'Neu' }] };
      });
      /** @type {any} */
      const res = {
        statusCode: 200,
        status(/** @type {number} */ code) { this.statusCode = code; return this; },
        json(/** @type {unknown} */ data) { this.data = data; return this; },
      };
      const postAccountHandler = /** @type {any} */ (cardavRouter.default).stack.find(
        (/** @type {any} */ layer) => layer.route?.path === '/accounts' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;
      try {
        await postAccountHandler({
          ...ADMIN_SESSION, path: '/accounts', params: {}, query: {},
          body: { name: 'Neu 2947', cardavUrl: 'https://example.com/carddav-2947', username: 'neu-2947', password: 'p' },
        }, res);
      } finally {
        apiTestDb.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
        cardavSync._mockTestConnection(async () => ({
          ok: true,
          addressbooks: [
            { url: 'https://example.com/carddav/addressbook1', displayName: 'Contacts' },
            { url: 'https://example.com/carddav/addressbook2', displayName: 'Work' }
          ]
        }));
      }
      assert.deepEqual([res.statusCode, res.data], [403, { error: 'Admin access required.', code: 403, reason: 'admin_required' }]);
      assert.strictEqual(apiTestDb.prepare('SELECT COUNT(*) AS n FROM carddav_accounts').get().n, before, 'kein Konto');
    });

    it('POST /accounts/:id/addressbooks/refresh - an admin demoted during the query gets the admin refusal, nothing stored (#2947)', async () => {
      const accountId = apiTestDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES ('Rolle', 'https://old.example/carddav/', 'role-2947', 'p')
      `).run().lastInsertRowid;
      try {
        const res = await refreshWhileHeld(accountId, () => {
          apiTestDb.prepare("UPDATE users SET role = 'member' WHERE id = 1").run();
        });
        assert.deepEqual([res.statusCode, res.data], [403, { error: 'Admin access required.', code: 403, reason: 'admin_required' }]);
        assert.strictEqual(apiTestDb.prepare('SELECT COUNT(*) AS n FROM carddav_addressbook_selection WHERE account_id = ?').get(accountId).n, 0);
      } finally {
        apiTestDb.prepare("UPDATE users SET role = 'admin' WHERE id = 1").run();
      }
    });

    it('POST /accounts/:id/addressbooks/refresh - an account moved to another server during the query keeps no address book of the old one (#2947)', async () => {
      const accountId = apiTestDb.prepare(`
        INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES ('Umzug', 'https://old.example/carddav/', 'moved-2947', 'p')
      `).run().lastInsertRowid;
      const res = await refreshWhileHeld(accountId, () => {
        apiTestDb.prepare("UPDATE carddav_accounts SET carddav_url = 'https://new.example/carddav/' WHERE id = ?").run(accountId);
      });
      assert.strictEqual(res.statusCode, 200);
      assert.deepEqual(res.data.data, []);
      assert.strictEqual(apiTestDb.prepare('SELECT COUNT(*) AS n FROM carddav_addressbook_selection WHERE account_id = ?').get(accountId).n, 0,
        'kein Adressbuch des alten Servers am umgestellten Konto');
    });
  });

  describe('Addressbook Management', () => {
    it('PUT /addressbooks/:id - should toggle addressbook enabled/disabled', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      // First create an account (which creates addressbooks)
      const createReq = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Toggle Test Account',
          cardavUrl: 'https://example.com/carddav-toggle',
          username: 'testuser-toggle',
          password: 'testpass'
        }
      };
      const createRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postAccountHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postAccountHandler(createReq, createRes);
      const accountId = createRes.data.data.account.id;

      // Get addressbooks with IDs via GET /accounts/:id/addressbooks
      const getReq = {
        params: { id: String(accountId) },
        query: {},
        body: {}
      };
      const getRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const getAddressbooksHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id/addressbooks' && layer.route.methods.get
      )?.route?.stack.at(-1)?.handle;

      await getAddressbooksHandler(getReq, getRes);

      const addressbooks = getRes.data.data;
      assert.ok(addressbooks.length > 0, 'Should have at least one addressbook');

      const addressbookId = addressbooks[0].id;
      const initialEnabled = addressbooks[0].enabled;

      // Toggle the addressbook
      const req = {
        params: { id: String(addressbookId) },
        query: {},
        body: { enabled: !initialEnabled }
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const putHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/addressbooks/:id' && layer.route.methods.put
      )?.route?.stack.at(-1)?.handle;

      assert.ok(putHandler, 'PUT /addressbooks/:id handler should exist');
      await putHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.data.data.updated, true);
      assert.strictEqual(res.data.data.enabled, !initialEnabled);
    });

    it('PUT /addressbooks/:id - should return 400 for invalid enabled value', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      // Seit #2810 (Gruppe 7, Schritt b) weist das Schema einen Nicht-Boolean
      // ab, nicht mehr der Handler: die Absage kommt aus der validateRequest()-
      // Schicht der Route, als 400 mit dem Feld `body/enabled`.
      const route = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/addressbooks/:id' && layer.route.methods.put
      )?.route;
      const req = {
        method: 'PUT',
        baseUrl: '/api/v1/contacts/cardav',
        route,
        params: { id: '1' },
        query: {},
        headers: { 'content-type': 'application/json' },
        body: { enabled: 'invalid' }
      };

      let refusal = null;
      route.stack[0].handle(req, {}, (err) => { refusal = err; });

      assert.strictEqual(refusal?.status, 400);
      assert.ok(refusal.fields.some((f) => f.path === 'body/enabled'));
    });
  });

  describe('Sync', () => {
    it('POST /accounts/:id/sync - should sync all enabled addressbooks', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      // Create account (which creates addressbooks)
      const createReq = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Sync Test Account',
          cardavUrl: 'https://example.com/carddav-sync',
          username: 'testuser-sync',
          password: 'testpass'
        }
      };
      const createRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postAccountHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postAccountHandler(createReq, createRes);
      const accountId = createRes.data.data.account.id;

      // Sync the account
      const req = {
        params: { id: String(accountId) },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const syncHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id/sync' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      assert.ok(syncHandler, 'POST /accounts/:id/sync handler should exist');
      await syncHandler(req, res);

      assert.strictEqual(res.statusCode, 200);
      assert.ok('synced' in res.data.data);
      assert.ok('contactsAdded' in res.data.data);
      assert.ok('contactsUpdated' in res.data.data);
    });

    it('POST /accounts/:id/sync - should return 404 for non-existent account', async () => {
      const cardavRouter = await import('../server/routes/cardav.js');

      const req = {
        params: { id: '99999' },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const syncHandler = cardavRouter.default.stack.find(
        layer => layer.route?.path === '/accounts/:id/sync' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await syncHandler(req, res);

      assert.strictEqual(res.statusCode, 404);
      assert.ok(res.data.error);
    });
  });
});

// ========================================
// Contacts API - Multi-Value Fields
// ========================================

describe('Contacts API - Multi-Value Fields', () => {
  let contactsApiDb;

  before(async () => {
    // Create in-memory test database
    contactsApiDb = new Database(':memory:');
    contactsApiDb.pragma('foreign_keys = ON');

    // Create minimal schema
    contactsApiDb.exec(`
      -- display_name/avatar_* stehen hier, seit der Contacts-Router die
      -- Identitaetsfarbe eines verknuepften Mitglieds mitliefert (Vollton-Regel,
      -- DESIGN.md). Diese Fixtures bauen ihr Schema von Hand statt ueber
      -- buildSchema; eine fehlende Spalte faellt deshalb erst als 500 auf.
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        display_name TEXT,
        avatar_color TEXT,
        avatar_data  TEXT,
        deactivated_at TEXT
      );

      CREATE TABLE contacts (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        first_name TEXT, last_name TEXT, middle_name TEXT, name_prefix TEXT, name_suffix TEXT,
        category   TEXT NOT NULL DEFAULT 'Sonstiges',
        phone      TEXT,
        email      TEXT,
        address    TEXT,
        notes      TEXT,
        family_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      -- Seit #357 validiert der Contacts-Router category dynamisch gegen
      -- contact_categories. Dieses Fixture sendet weiterhin die Legacy-Werte
      -- 'Arzt'/'Sonstiges'; beide werden hier als gültige Keys mitgeführt.
      CREATE TABLE contact_categories (
        key TEXT PRIMARY KEY, name TEXT, label_key TEXT,
        icon TEXT NOT NULL DEFAULT 'tag', sort_order INTEGER NOT NULL DEFAULT 0,
        -- color seit Migration 152: der Router liest sie in
        -- loadContactCategories(), und die laeuft auch auf dem
        -- Validierungspfad jedes POST/PUT. Fehlt die Spalte hier, wird aus
        -- jedem Schreibvorgang eine 500 - dieses Fixture baut sein Schema von
        -- Hand statt ueber buildSchema.
        color TEXT
      );
      INSERT INTO contact_categories (key, sort_order) VALUES
        ('doctor',0),('school',1),('authority',2),('insurance',3),
        ('craftsman',4),('emergency',5),('misc',6),('Arzt',7),('Sonstiges',8);

      INSERT INTO users (username) VALUES ('testuser');
    `);

    // Apply Migration 30 to create Multi-Value tables
    const migration30 = MIGRATIONS.find(m => m.version === 30);
    if (!migration30) {
      throw new Error('Migration 30 not found');
    }
    contactsApiDb.exec(migration30.up);

    // Additive value_e164-Spalte (#Phase 2 / Migration 95) nachziehen, damit die
    // Contacts-Routen-Schreibpfade (POST/PUT phones) die Spalte finden.
    const migration95ApiDb = MIGRATIONS.find(m => m.version === 95);
    if (migration95ApiDb) contactsApiDb.exec(migration95ApiDb.up);
    // "Jahr unbekannt" (Migration 254, #2095): POST und PUT schreiben die
    // Marke. Nur die Kontaktspalte - Migration 254 fasst auch birthdays an,
    // die dieses Fixture nicht hat.
    contactsApiDb.exec('ALTER TABLE contacts ADD COLUMN birthday_year_unknown INTEGER NOT NULL DEFAULT 0');
    // PUT /:id reads where a contact came from and whether that book is written (#1760).
    for (const version of [89, 336]) {
      const migration = MIGRATIONS.find(m => m.version === version);
      if (!migration) throw new Error(`Migration ${version} not found`);
      contactsApiDb.exec(migration.up);
    }
    // Der Weg zum Geburtstag (Critique R21, D7): CONTACT_SELECT holt
    // `birthday_id` per Unterabfrage aus `birthdays` (Spalte contact_id seit
    // Migration 90). Produktiv gibt es die Tabelle immer; dieses Fixture baut
    // sein Schema von Hand, also steht sie hier in der Form, die die Abfrage
    // liest. Die Abfrage robust gegen eine fehlende Tabelle zu machen, hiesse
    // einen Zustand abzufangen, den keine Installation hat. Seit R22 (D7)
    // liest sie auch Datum und "Jahr unbekannt" des verknuepften Eintrags
    // (`birthday_link_date`, Migration 254 fuer year_unknown). Und der Hinweis
    // "Ein Geburtstag heisst genauso" (`suggested_birthday_id`, GET/PUT /:id)
    // laesst Mitglieder-Geburtstage aus: `family_user_id`.
    contactsApiDb.exec(`
      -- The contact answers read the household's name order (#3791).
      CREATE TABLE sync_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE birthdays (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        birth_date   TEXT NOT NULL,
        year_unknown INTEGER NOT NULL DEFAULT 0,
        family_user_id INTEGER,
        contact_id   INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
        date_follows_contact INTEGER NOT NULL DEFAULT 0, -- Migration 298 (#2124)
        kind         TEXT NOT NULL DEFAULT 'birthday' CHECK (kind IN ('birthday', 'anniversary', 'memorial', 'other')) -- Migration 326 (#3789)
      );
      CREATE UNIQUE INDEX idx_birthdays_contact_id ON birthdays(contact_id) WHERE contact_id IS NOT NULL AND kind = 'birthday';
    `);

    // Override db.get() to use our test database
    const dbModule = await import('../server/db.js');
    dbModule._setTestDatabase(contactsApiDb);
  });

  after(async () => {
    // Restore original database
    const dbModule = await import('../server/db.js');
    dbModule._resetTestDatabase();
  });

  describe('GET /contacts/:id', () => {
    it('should return contact with multi-value fields (phones, emails, addresses)', async () => {
      // Insert test contact
      const result = contactsApiDb.prepare(`
        INSERT INTO contacts (name, category, phone, email, notes)
        VALUES (?, ?, ?, ?, ?)
      `).run('Max Mustermann', 'Arzt', '+49123456789', 'max@example.com', 'Test notes');

      const contactId = result.lastInsertRowid;

      // Insert phones
      contactsApiDb.prepare(`
        INSERT INTO contact_phones (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?)
      `).run(contactId, 'Mobil', '+49171234567', 1);

      contactsApiDb.prepare(`
        INSERT INTO contact_phones (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?)
      `).run(contactId, 'Arbeit', '+49301234567', 0);

      // Insert emails
      contactsApiDb.prepare(`
        INSERT INTO contact_emails (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?)
      `).run(contactId, 'Privat', 'max.privat@example.com', 1);

      contactsApiDb.prepare(`
        INSERT INTO contact_emails (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?)
      `).run(contactId, 'Arbeit', 'max.work@example.com', 0);

      // Insert addresses
      contactsApiDb.prepare(`
        INSERT INTO contact_addresses (contact_id, label, street, city, state, postal_code, country, is_primary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(contactId, 'Privat', 'Musterstraße 1', 'Berlin', 'BE', '10115', 'Deutschland', 1);

      contactsApiDb.prepare(`
        INSERT INTO contact_addresses (contact_id, label, street, city, postal_code, country, is_primary)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(contactId, 'Arbeit', 'Arbeitsweg 10', 'München', '80331', 'Deutschland', 0);

      // Call GET /contacts/:id
      const contactsRouter = await import('../server/routes/contacts.js');

      const req = {
        params: { id: String(contactId) },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const getByIdHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/:id' && layer.route.methods.get
      )?.route?.stack.at(-1)?.handle;

      assert.ok(getByIdHandler, 'GET /contacts/:id handler should exist');
      await getByIdHandler(req, res);

      // Verify response
      assert.strictEqual(res.statusCode, 200);
      assert.ok(res.data.data, 'Response should have data field');

      const contact = res.data.data;
      assert.strictEqual(contact.id, contactId);
      assert.strictEqual(contact.name, 'Max Mustermann');
      assert.strictEqual(contact.category, 'Arzt');

      // Verify phones array
      assert.ok(Array.isArray(contact.phones), 'phones should be an array');
      assert.strictEqual(contact.phones.length, 2);

      const mobilePhone = contact.phones.find(p => p.label === 'Mobil');
      assert.ok(mobilePhone, 'Should have mobile phone');
      assert.strictEqual(mobilePhone.value, '+49171234567');
      assert.strictEqual(mobilePhone.isPrimary, true);

      const workPhone = contact.phones.find(p => p.label === 'Arbeit');
      assert.ok(workPhone, 'Should have work phone');
      assert.strictEqual(workPhone.value, '+49301234567');
      assert.strictEqual(workPhone.isPrimary, false);

      // Verify emails array
      assert.ok(Array.isArray(contact.emails), 'emails should be an array');
      assert.strictEqual(contact.emails.length, 2);

      const privateEmail = contact.emails.find(e => e.label === 'Privat');
      assert.ok(privateEmail, 'Should have private email');
      assert.strictEqual(privateEmail.value, 'max.privat@example.com');
      assert.strictEqual(privateEmail.isPrimary, true);

      // Verify addresses array
      assert.ok(Array.isArray(contact.addresses), 'addresses should be an array');
      assert.strictEqual(contact.addresses.length, 2);

      const homeAddress = contact.addresses.find(a => a.label === 'Privat');
      assert.ok(homeAddress, 'Should have home address');
      assert.strictEqual(homeAddress.street, 'Musterstraße 1');
      assert.strictEqual(homeAddress.city, 'Berlin');
      assert.strictEqual(homeAddress.state, 'BE');
      assert.strictEqual(homeAddress.postalCode, '10115');
      assert.strictEqual(homeAddress.country, 'Deutschland');
      assert.strictEqual(homeAddress.isPrimary, true);

      const workAddress = contact.addresses.find(a => a.label === 'Arbeit');
      assert.ok(workAddress, 'Should have work address');
      assert.strictEqual(workAddress.street, 'Arbeitsweg 10');
      assert.strictEqual(workAddress.city, 'München');
      assert.strictEqual(workAddress.postalCode, '80331');
      assert.strictEqual(workAddress.isPrimary, false);
    });

    it('should return empty arrays when contact has no multi-value fields', async () => {
      // Insert contact without multi-value fields
      const result = contactsApiDb.prepare(`
        INSERT INTO contacts (name, category)
        VALUES (?, ?)
      `).run('Anna Schmidt', 'Sonstiges');

      const contactId = result.lastInsertRowid;

      // Call GET /contacts/:id
      const contactsRouter = await import('../server/routes/contacts.js');

      const req = {
        params: { id: String(contactId) },
        query: {},
        body: {}
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const getByIdHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/:id' && layer.route.methods.get
      )?.route?.stack.at(-1)?.handle;

      await getByIdHandler(req, res);

      // Verify response has empty arrays
      assert.strictEqual(res.statusCode, 200);
      const contact = res.data.data;
      assert.strictEqual(contact.name, 'Anna Schmidt');
      assert.ok(Array.isArray(contact.phones), 'phones should be an array');
      assert.strictEqual(contact.phones.length, 0, 'phones should be empty');
      assert.ok(Array.isArray(contact.emails), 'emails should be an array');
      assert.strictEqual(contact.emails.length, 0, 'emails should be empty');
      assert.ok(Array.isArray(contact.addresses), 'addresses should be an array');
      assert.strictEqual(contact.addresses.length, 0, 'addresses should be empty');
    });
  });

  describe('POST /contacts', () => {
    it('should create contact with multi-value fields', async () => {
      const contactsRouter = await import('../server/routes/contacts.js');

      const req = {
        params: {},
        query: {},
        body: {
          name: 'Dr. Schmidt',
          category: 'Arzt',
          notes: 'Hausarzt',
          phones: [
            { label: 'Praxis', value: '+4930123456', isPrimary: true },
            { label: 'Mobil', value: '+491701234567', isPrimary: false }
          ],
          emails: [
            { label: 'Praxis', value: 'praxis@schmidt.de', isPrimary: true }
          ],
          addresses: [
            { 
              label: 'Praxis', 
              street: 'Hauptstraße 10', 
              city: 'Berlin', 
              postalCode: '10115', 
              country: 'Deutschland',
              isPrimary: true 
            }
          ]
        }
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      assert.ok(postHandler, 'POST /contacts handler should exist');
      await postHandler(req, res);

      // Verify response
      assert.strictEqual(res.statusCode, 201);
      assert.ok(res.data.data, 'Response should have data field');

      const contact = res.data.data;
      assert.strictEqual(contact.name, 'Dr. Schmidt');
      assert.strictEqual(contact.category, 'Arzt');

      // Verify multi-value fields were created
      assert.ok(Array.isArray(contact.phones), 'phones should be in response');
      assert.strictEqual(contact.phones.length, 2);
      
      const praxisPhone = contact.phones.find(p => p.label === 'Praxis');
      assert.ok(praxisPhone, 'Should have Praxis phone');
      assert.strictEqual(praxisPhone.value, '+4930123456');
      assert.strictEqual(praxisPhone.isPrimary, true);

      assert.ok(Array.isArray(contact.emails), 'emails should be in response');
      assert.strictEqual(contact.emails.length, 1);
      assert.strictEqual(contact.emails[0].value, 'praxis@schmidt.de');

      assert.ok(Array.isArray(contact.addresses), 'addresses should be in response');
      assert.strictEqual(contact.addresses.length, 1);
      assert.strictEqual(contact.addresses[0].street, 'Hauptstraße 10');
      assert.strictEqual(contact.addresses[0].city, 'Berlin');

      // Verify data persisted in database
      const contactId = contact.id;
      const dbPhones = contactsApiDb.prepare('SELECT * FROM contact_phones WHERE contact_id = ?').all(contactId);
      assert.strictEqual(dbPhones.length, 2, 'Should have 2 phones in DB');

      const dbEmails = contactsApiDb.prepare('SELECT * FROM contact_emails WHERE contact_id = ?').all(contactId);
      assert.strictEqual(dbEmails.length, 1, 'Should have 1 email in DB');

      const dbAddresses = contactsApiDb.prepare('SELECT * FROM contact_addresses WHERE contact_id = ?').all(contactId);
      assert.strictEqual(dbAddresses.length, 1, 'Should have 1 address in DB');
    });

    it('should validate phones array and return 400 on invalid data', async () => {
      const contactsRouter = await import('../server/routes/contacts.js');

      const req = {
        params: {},
        query: {},
        body: {
          name: 'Test Contact',
          phones: [
            { label: 'Invalid' } // missing value
          ]
        }
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postHandler(req, res);

      assert.strictEqual(res.statusCode, 400);
      assert.ok(res.data.error, 'Should have error message');
      assert.ok(res.data.error.includes('Phone'), 'Error should mention Phone');
    });

    it('should create contact without multi-value fields (backwards compatible)', async () => {
      const contactsRouter = await import('../server/routes/contacts.js');

      const req = {
        params: {},
        query: {},
        body: {
          name: 'Simple Contact',
          category: 'Sonstiges'
        }
      };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postHandler(req, res);

      assert.strictEqual(res.statusCode, 201);
      const contact = res.data.data;
      assert.strictEqual(contact.name, 'Simple Contact');
      
      // Should have empty arrays
      assert.ok(Array.isArray(contact.phones));
      assert.strictEqual(contact.phones.length, 0);
      assert.ok(Array.isArray(contact.emails));
      assert.strictEqual(contact.emails.length, 0);
      assert.ok(Array.isArray(contact.addresses));
      assert.strictEqual(contact.addresses.length, 0);
    });
  });

  describe('PUT /contacts/:id', () => {
    it('should update contact with multi-value fields (replacement semantics)', async () => {
      const contactsRouter = await import('../server/routes/contacts.js');

      // First create a contact with multi-value fields
      const createReq = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Original Contact',
          category: 'Arzt',
          phones: [{ label: 'Mobil', value: '+49171111111', isPrimary: true }],
          emails: [{ label: 'Privat', value: 'original@example.com', isPrimary: true }],
          addresses: [{ label: 'Privat', street: 'Alte Straße 1', city: 'Berlin', postalCode: '10115', country: 'Deutschland', isPrimary: true }]
        }
      };
      const createRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postHandler(createReq, createRes);
      const contactId = createRes.data.data.id;

      // Now update it with new multi-value fields (replacement)
      const updateReq = {
        params: { id: String(contactId) },
        query: {},
        body: {
          name: 'Updated Contact',
          phones: [
            { label: 'Arbeit', value: '+49302222222', isPrimary: true },
            { label: 'Mobil', value: '+49173333333', isPrimary: false }
          ],
          emails: [
            { label: 'Arbeit', value: 'new.work@example.com', isPrimary: true }
          ],
          addresses: [
            { label: 'Arbeit', street: 'Neue Straße 10', city: 'München', postalCode: '80331', country: 'Deutschland', isPrimary: true }
          ]
        }
      };
      const updateRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const putHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/:id' && layer.route.methods.put
      )?.route?.stack.at(-1)?.handle;

      await putHandler(updateReq, updateRes);

      assert.strictEqual(updateRes.statusCode, 200);
      const updated = updateRes.data.data;

      // Check name was updated
      assert.strictEqual(updated.name, 'Updated Contact');

      // Check phones were replaced (old deleted, new inserted)
      assert.strictEqual(updated.phones.length, 2);
      assert.strictEqual(updated.phones[0].label, 'Arbeit');
      assert.strictEqual(updated.phones[0].value, '+49302222222');
      assert.strictEqual(updated.phones[0].isPrimary, true);
      assert.strictEqual(updated.phones[1].label, 'Mobil');
      assert.strictEqual(updated.phones[1].value, '+49173333333');
      assert.strictEqual(updated.phones[1].isPrimary, false);

      // Check emails were replaced
      assert.strictEqual(updated.emails.length, 1);
      assert.strictEqual(updated.emails[0].label, 'Arbeit');
      assert.strictEqual(updated.emails[0].value, 'new.work@example.com');
      assert.strictEqual(updated.emails[0].isPrimary, true);

      // Check addresses were replaced
      assert.strictEqual(updated.addresses.length, 1);
      assert.strictEqual(updated.addresses[0].label, 'Arbeit');
      assert.strictEqual(updated.addresses[0].street, 'Neue Straße 10');
      assert.strictEqual(updated.addresses[0].city, 'München');
      assert.strictEqual(updated.addresses[0].isPrimary, true);
    });

    it('should return 400 for invalid multi-value data', async () => {
      const contactsRouter = await import('../server/routes/contacts.js');

      // Create a contact first
      const createReq = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Test Contact',
          category: 'Sonstiges'
        }
      };
      const createRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postHandler(createReq, createRes);
      const contactId = createRes.data.data.id;

      // Try to update with invalid phone data
      const updateReq = {
        params: { id: String(contactId) },
        query: {},
        body: {
          phones: [{ label: 'Mobil', value: '', isPrimary: 'invalid' }] // empty value + invalid isPrimary
        }
      };
      const updateRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const putHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/:id' && layer.route.methods.put
      )?.route?.stack.at(-1)?.handle;

      await putHandler(updateReq, updateRes);

      assert.strictEqual(updateRes.statusCode, 400);
      assert.ok(updateRes.data.error, 'Should have error message');
    });

    it('should update contact without multi-value fields (backwards compatible)', async () => {
      const contactsRouter = await import('../server/routes/contacts.js');

      // Create contact with multi-value fields
      const createReq = {
        ...ADMIN_SESSION, path: '/accounts',
        params: {},
        query: {},
        body: {
          name: 'Test Contact',
          category: 'Sonstiges',
          phones: [{ label: 'Mobil', value: '+49171111111', isPrimary: true }]
        }
      };
      const createRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const postHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/' && layer.route.methods.post
      )?.route?.stack.at(-1)?.handle;

      await postHandler(createReq, createRes);
      const contactId = createRes.data.data.id;

      // Update without touching multi-value fields (only scalar fields)
      const updateReq = {
        params: { id: String(contactId) },
        query: {},
        body: {
          name: 'Updated Name Only',
          category: 'Arzt'
        }
      };
      const updateRes = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(data) { this.data = data; return this; },
      };

      const putHandler = contactsRouter.default.stack.find(
        layer => layer.route?.path === '/:id' && layer.route.methods.put
      )?.route?.stack.at(-1)?.handle;

      await putHandler(updateReq, updateRes);

      assert.strictEqual(updateRes.statusCode, 200);
      const updated = updateRes.data.data;

      // Scalar fields should be updated
      assert.strictEqual(updated.name, 'Updated Name Only');
      assert.strictEqual(updated.category, 'Arzt');

      // Multi-value fields should remain unchanged
      assert.strictEqual(updated.phones.length, 1);
      assert.strictEqual(updated.phones[0].value, '+49171111111');
    });
  });
});

describe('pruneRemovedContacts: server-side contact deletions', () => {
  /** @type {any} */
  let db;
  const ABOOK = 'https://dav.example.com/abook/';

  function setup() {
    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE contacts (
        id                      INTEGER PRIMARY KEY AUTOINCREMENT,
        name                    TEXT NOT NULL,
        first_name TEXT, last_name TEXT, middle_name TEXT, name_prefix TEXT, name_suffix TEXT,
        notes                   TEXT,
        carddav_account_id      INTEGER,
        carddav_uid             TEXT,
        carddav_addressbook_url TEXT,
        carddav_origin          TEXT CHECK (carddav_origin IN ('remote', 'merged')),
        family_user_id          INTEGER
      );
    `);
  }

  function addContact(name, uid, origin, accountId = 1, abook = ABOOK) {
    db.prepare(`
      INSERT INTO contacts (name, carddav_uid, carddav_origin, carddav_account_id, carddav_addressbook_url)
      VALUES (?, ?, ?, ?, ?)
    `).run(name, uid, origin, accountId, abook);
  }

  const names = () => db.prepare('SELECT name FROM contacts ORDER BY id').all().map(r => r.name);

  it('deletes a purely remote contact the server no longer returns', () => {
    setup();
    addContact('Bleibt', 'uid-1', 'remote');
    addContact('Remote geloescht', 'uid-2', 'remote');

    const result = pruneRemovedContacts(db, 1, ABOOK, new Set(['uid-1']));

    assert.deepStrictEqual(result, { deleted: 1, decoupled: 0 });
    assert.deepStrictEqual(names(), ['Bleibt']);
  });

  it('keeps the contact of an account and only decouples it, an unlinked one goes', () => {
    setup();
    addContact('Bleibt', 'uid-1', 'remote');
    addContact('Mitglied', 'uid-2', 'remote');
    addContact('Ohne Konto', 'uid-3', 'remote');
    db.prepare("UPDATE contacts SET family_user_id = 7 WHERE carddav_uid = 'uid-2'").run();

    const result = pruneRemovedContacts(db, 1, ABOOK, new Set(['uid-1']));

    assert.deepStrictEqual(result, { deleted: 1, decoupled: 1 });
    assert.deepStrictEqual(names(), ['Bleibt', 'Mitglied']);
    assert.deepStrictEqual({ ...db.prepare(`
      SELECT family_user_id, carddav_account_id, carddav_uid, carddav_addressbook_url, carddav_origin
      FROM contacts WHERE name = 'Mitglied'
    `).get() }, {
      family_user_id: 7, carddav_account_id: null, carddav_uid: null, carddav_addressbook_url: null, carddav_origin: null,
    });
  });

  it('only decouples an adopted contact instead of deleting it (no data loss)', () => {
    setup();
    // Lokal angelegt, mit Notizen gepflegt, spaeter per Smart-Merge adoptiert.
    addContact('Oma Erna', 'uid-2', 'merged');
    db.prepare(`UPDATE contacts SET notes = 'Lieblingskuchen: Bienenstich' WHERE carddav_uid = 'uid-2'`).run();
    addContact('Anker', 'uid-1', 'remote');

    const result = pruneRemovedContacts(db, 1, ABOOK, new Set(['uid-1']));

    assert.deepStrictEqual(result, { deleted: 0, decoupled: 1 });

    const erna = db.prepare(`SELECT * FROM contacts WHERE name = 'Oma Erna'`).get();
    assert.ok(erna, 'Der adoptierte Kontakt muss erhalten bleiben');
    assert.strictEqual(erna.notes, 'Lieblingskuchen: Bienenstich', 'Lokale Daten bleiben erhalten');
    assert.strictEqual(erna.carddav_uid, null, 'CardDAV-Verknuepfung ist geloest');
    assert.strictEqual(erna.carddav_account_id, null);
    assert.strictEqual(erna.carddav_addressbook_url, null);
    assert.strictEqual(erna.carddav_origin, null);
  });

  it('treats pre-v89 contacts (origin merged) conservatively', () => {
    setup();
    // Bestand aus der Zeit vor der Migration: Herkunft unbekannt -> 'merged'.
    addContact('Altkontakt', 'uid-old', 'merged');
    addContact('Anker', 'uid-1', 'remote');

    const result = pruneRemovedContacts(db, 1, ABOOK, new Set(['uid-1']));

    assert.deepStrictEqual(result, { deleted: 0, decoupled: 1 });
    assert.deepStrictEqual(names(), ['Altkontakt', 'Anker']);
  });

  it('does nothing when the addressbook returned no contacts (fetch-error guard)', () => {
    setup();
    addContact('A', 'uid-1', 'remote');
    addContact('B', 'uid-2', 'remote');

    const result = pruneRemovedContacts(db, 1, ABOOK, new Set());

    assert.deepStrictEqual(result, { deleted: 0, decoupled: 0 });
    assert.deepStrictEqual(names(), ['A', 'B']);
  });

  it('never touches purely local contacts', () => {
    setup();
    db.prepare(`INSERT INTO contacts (name) VALUES ('Nur lokal')`).run();
    addContact('Remote geloescht', 'uid-2', 'remote');

    const result = pruneRemovedContacts(db, 1, ABOOK, new Set(['uid-1']));

    assert.deepStrictEqual(result, { deleted: 1, decoupled: 0 });
    assert.deepStrictEqual(names(), ['Nur lokal']);
  });

  it('never touches contacts of another addressbook or account', () => {
    setup();
    addContact('Anderes Adressbuch', 'uid-x', 'remote', 1, 'https://dav.example.com/other/');
    addContact('Anderer Account', 'uid-y', 'remote', 2, ABOOK);
    addContact('Remote geloescht', 'uid-2', 'remote');

    const result = pruneRemovedContacts(db, 1, ABOOK, new Set(['uid-1']));

    assert.deepStrictEqual(result, { deleted: 1, decoupled: 0 });
    assert.deepStrictEqual(names(), ['Anderes Adressbuch', 'Anderer Account']);
  });

  it('does nothing when the server still has every contact', () => {
    setup();
    addContact('A', 'uid-1', 'remote');
    addContact('B', 'uid-2', 'merged');

    const result = pruneRemovedContacts(db, 1, ABOOK, new Set(['uid-1', 'uid-2']));

    assert.deepStrictEqual(result, { deleted: 0, decoupled: 0 });
    assert.deepStrictEqual(names(), ['A', 'B']);
  });
});

// ========================================================
// fetchVCardsResilient: FN-Filter-Fallback (Issue #529, mailbox.org)
// ========================================================

describe('fetchVCardsResilient (#529 mailbox.org FN-filter fallback)', () => {
  const addressBook = { url: 'https://dav.example.com/carddav/abook/' };

  it('gibt das Ergebnis der Standard-Abfrage zurück, wenn es nicht leer ist', async () => {
    let propfindCalled = false;
    const client = {
      fetchVCards: async () => [{ url: 'c1', data: 'BEGIN:VCARD' }],
      propfind: async () => { propfindCalled = true; return []; },
    };
    const out = await fetchVCardsResilient(client, addressBook);
    assert.equal(out.length, 1);
    assert.equal(propfindCalled, false, 'kein Fallback, wenn die Standard-Abfrage liefert');
  });

  it('fällt bei 0 Ergebnissen auf PROPFIND + Multiget zurück (mailbox.org)', async () => {
    const calls = [];
    const client = {
      fetchVCards: async (params) => {
        calls.push(params);
        // Erster Aufruf (ohne objectUrls) = FN-gefilterte Query → leer.
        if (!params.objectUrls) return [];
        // Zweiter Aufruf (mit objectUrls) = Multiget → liefert die Karten.
        return params.objectUrls.map((u) => ({ url: u, data: `BEGIN:VCARD\nUID:${u}` }));
      },
      propfind: async () => ([
        // Die Kollektion selbst wird von PROPFIND depth:1 mitgeliefert und muss raus.
        { href: '/carddav/abook/' },
        { href: '/carddav/abook/1.vcf' },
        { href: 'https://dav.example.com/carddav/abook/2.vcf' },
      ]),
    };
    const out = await fetchVCardsResilient(client, addressBook);
    assert.equal(out.length, 2, 'zwei Kontakte über den Fallback');
    // Zweiter fetchVCards-Aufruf bekommt exakt die zwei Objekt-URLs (Kollektion gefiltert).
    assert.deepStrictEqual(calls[1].objectUrls, [
      'https://dav.example.com/carddav/abook/1.vcf',
      'https://dav.example.com/carddav/abook/2.vcf',
    ]);
  });

  it('bleibt leer, wenn PROPFIND nur die Kollektion selbst liefert', async () => {
    const client = {
      fetchVCards: async () => [],
      propfind: async () => ([{ href: 'https://dav.example.com/carddav/abook/' }]),
    };
    const out = await fetchVCardsResilient(client, addressBook);
    assert.deepStrictEqual(out, []);
  });

  it('gibt leer zurück, wenn der PROPFIND-Fallback fehlschlägt (kein Wurf)', async () => {
    const client = {
      fetchVCards: async () => [],
      propfind: async () => { throw new Error('PROPFIND 500'); },
    };
    const out = await fetchVCardsResilient(client, addressBook);
    assert.deepStrictEqual(out, []);
  });
});

// Derselbe Fallback gegen echtes tsdav und echtes HTTP: zwischen PROPFIND und
// Multiget kann ein Kontakt verschwinden (eine andere App loescht ihn), oder der
// PROPFIND nennt eine Ressource, die der Multiget nicht liefert. tsdav 2.4.0
// wirft dann fuer das ganze Adressbuch ("incomplete response"); 2.3.4 warf bei
// einem 404-Eintrag, wie ihn regelkonforme Server schicken. Was fehlt, fehlt -
// der Rest des Adressbuchs kommt an.
describe('fetchVCardsResilient gegen echtes tsdav: ein fehlendes Objekt kippt das Adressbuch nicht', () => {
  let dav;
  before(async () => { dav = await startFakeDavServer(); });
  after(async () => { await dav.close(); });

  const VCARD = 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:anna@test\r\nFN:Anna\r\nEND:VCARD';
  const multistatus = (inner) => '<?xml version="1.0" encoding="utf-8"?>'
    + '<d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">' + inner + '</d:multistatus>';

  /** Adressbuch mit einem Kontakt; die FN-Abfrage liefert nichts (#529), der PROPFIND nennt zusaetzlich `gone.vcf`. */
  async function setup() {
    dav.reset();
    const url = dav.addCollection('book', { name: 'Kontakte', kind: 'addressbook' });
    dav.putObject(url, 'anna.vcf', VCARD);
    const path = new URL(url).pathname;
    dav.refuse({ method: 'REPORT', path, once: true, status: 207, contentType: 'application/xml; charset=utf-8',
      when: (req) => !/multiget/.test(req.body), body: multistatus('') });
    dav.refuse({ method: 'PROPFIND', path, once: true, status: 207, contentType: 'application/xml; charset=utf-8',
      body: multistatus(['', 'anna.vcf', 'gone.vcf'].map((name) =>
        `<d:response><d:href>${path}${name}</d:href><d:propstat><d:prop><d:getetag>"x"</d:getetag></d:prop>`
        + '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>').join('')) });
    const client = await createCardDAVClient({ carddav_url: dav.url, username: 'u', password: 'p' });
    return { client, url, path };
  }

  it('der Server laesst den fehlenden Namen aus', async () => {
    const { client, url } = await setup();
    const out = await fetchVCardsResilient(client, { url });
    assert.deepEqual(out.map((o) => [o.url, o.data]), [[`${url}anna.vcf`, VCARD]]);
  });

  it('der Server nennt ihn mit 404, wie RFC-konforme Server', async () => {
    const { client, url, path } = await setup();
    dav.refuse({ method: 'REPORT', path, once: true, status: 207, contentType: 'application/xml; charset=utf-8',
      when: (req) => /multiget/.test(req.body), body: multistatus(
        `<d:response><d:href>${path}anna.vcf</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag>`
        + `<card:address-data>${VCARD}</card:address-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
        + `<d:response><d:href>${path}gone.vcf</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`) });
    const out = await fetchVCardsResilient(client, { url });
    assert.deepEqual(out.map((o) => [o.url, o.etag, o.data]), [[`${url}anna.vcf`, '"e1"', VCARD]]);
  });

  it('eine andere Absage am Eintrag bleibt ein Fehler mit Status', async () => {
    const { client, url, path } = await setup();
    dav.refuse({ method: 'REPORT', path, once: true, status: 207, contentType: 'application/xml; charset=utf-8',
      when: (req) => /multiget/.test(req.body), body: multistatus(
        `<d:response><d:href>${path}anna.vcf</d:href><d:status>HTTP/1.1 403 Forbidden</d:status></d:response>`) });
    await assert.rejects(() => fetchVCardsResilient(client, { url }), (err) => err.status === 403);
  });

  it('ein Eintrag ohne address-data ist ein Fehler, kein leerer Kontakt', async () => {
    const { client, url, path } = await setup();
    dav.refuse({ method: 'REPORT', path, once: true, status: 207, contentType: 'application/xml; charset=utf-8',
      when: (req) => /multiget/.test(req.body), body: multistatus(
        `<d:response><d:href>${path}anna.vcf</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag></d:prop>`
        + '<d:status>HTTP/1.1 200 OK</d:status></d:propstat>'
        + '<d:propstat><d:prop><card:address-data/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>') });
    await assert.rejects(() => fetchVCardsResilient(client, { url }), /content of an entry/);
  });
});

// ========================================
// parseAndMergeContact: Skalar- & Kategorie-Verdrahtung (#531)
// Gegen das echte, voll migrierte DB-Modul, damit die INSERT-/UPDATE-Pfade
// (nicht nur die reinen Helfer) abgedeckt sind.
// ========================================

describe('parseAndMergeContact scalar + category wiring (#531 DB integration)', () => {
  let database;
  let parseAndMergeContact;
  let accountId;
  const abUrl = 'https://dav.example.com/abook/';
  const vcf = (uid, ...lines) =>
    ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, ...lines, 'END:VCARD'].join('\r\n');

  before(async () => {
    // Das db-Modul bindet DB_PATH beim Laden (oben statisch importiert), daher muss
    // die Isolation über die Prozess-Env kommen: das npm-Script setzt DB_PATH=:memory:.
    // Ohne das würde db.init() die echte Repo-Datei öffnen und verschmutzen.
    const dbModule = await import('../server/db.js');
    dbModule.init();
    database = dbModule.get();
    ({ parseAndMergeContact } = await import('../server/services/cardav-sync.js'));

    accountId = database.prepare(
      "INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES ('t', 'https://dav.example.com', 'u', 'p')"
    ).run().lastInsertRowid;
  });

  it('populates base phone/email/address, unescapes the name and resolves an unmapped category to misc', async () => {
    const id = await parseAndMergeContact(
      vcf('int-1', 'FN:Erika\\, Mustermann', 'TEL;TYPE=CELL:+49 30 123',
        'EMAIL;TYPE=HOME:erika@example.com', 'ADR;TYPE=HOME:;;Hauptstr 5;Berlin;;10115;DE',
        'CATEGORIES:Friends'),
      accountId, abUrl
    );
    const c = database.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
    assert.strictEqual(c.name, 'Erika, Mustermann');
    assert.strictEqual(c.phone, '+49 30 123');
    assert.strictEqual(c.email, 'erika@example.com');
    assert.strictEqual(c.address, 'Hauptstr 5, 10115 Berlin, DE');
    assert.strictEqual(c.category, 'misc');
  });

  it('stores a vCard with more values than SQLite takes host parameters per statement (Refs #2810)', async () => {
    // One multi-row VALUES list per table broke at 32766 parameters: 7000 phones x 5,
    // 9000 e-mails x 4, 4200 addresses x 8 each cross it. One statement per row does not.
    const { get } = await import('../server/db.js');
    const { parseAndMergeContact: merge } = await import('../server/services/cardav-sync.js');
    const conn = get();
    const account = conn.prepare("SELECT id FROM carddav_accounts WHERE name = 't'").get().id;
    const card = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:int-many', 'FN:Many Values',
      ...Array.from({ length: 7000 }, (_v, i) => `TEL;TYPE=CELL:+49 30 ${String(i).padStart(6, '0')}`),
      ...Array.from({ length: 9000 }, (_v, i) => `EMAIL;TYPE=HOME:p${i}@example.com`),
      ...Array.from({ length: 4200 }, (_v, i) => `ADR;TYPE=HOME:;;Weg ${i};Berlin;;10115;DE`),
      'END:VCARD'].join('\r\n');
    const id = await merge(card, account, abUrl);
    const count = (/** @type {string} */ table, extra = '') => conn.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE contact_id = ?${extra}`).get(id).n;
    assert.deepStrictEqual([count('contact_phones'), count('contact_emails'), count('contact_addresses')], [7000, 9000, 4200]);
    const primary = ' AND is_primary = 1';
    assert.deepStrictEqual([count('contact_phones', primary), count('contact_emails', primary), count('contact_addresses', primary)], [1, 1, 1],
      'the first value of each kind is the primary one, as before');
  });

  it('maps a known category key from CATEGORIES', async () => {
    const id = await parseAndMergeContact(
      vcf('int-2', 'FN:Some Doctor', 'CATEGORIES:doctor'), accountId, abUrl
    );
    const c = database.prepare('SELECT category FROM contacts WHERE id = ?').get(id);
    assert.strictEqual(c.category, 'doctor');
  });

  it('does not downgrade an existing category to misc when adopting a local contact (fillAll)', async () => {
    // Rein lokaler Kontakt mit Kategorie + passender E-Mail, noch nicht CardDAV-verknüpft.
    const localId = database.prepare(
      "INSERT INTO contacts (name, category, email) VALUES ('Local Person', 'school', 'adopt@example.com')"
    ).run().lastInsertRowid;

    const returnedId = await parseAndMergeContact(
      vcf('int-adopt', 'FN:Local Person', 'EMAIL;TYPE=HOME:adopt@example.com', 'CATEGORIES:RandomGroup'),
      accountId, abUrl
    );

    assert.strictEqual(returnedId, localId, 'adoptierte den bestehenden lokalen Kontakt');
    const c = database.prepare('SELECT category, carddav_uid FROM contacts WHERE id = ?').get(localId);
    assert.strictEqual(c.category, 'school', 'Kategorie nicht auf misc herabgestuft');
    assert.strictEqual(c.carddav_uid, 'int-adopt', 'CardDAV-Verknüpfung gesetzt');
  });

  // ------------------------------------------------------------------
  // #535: strukturierte N-Komponenten
  // ------------------------------------------------------------------

  it('speichert die N-Komponenten und zeigt "Vorname Nachname" statt der FN-Formatierung', async () => {
    const id = await parseAndMergeContact(
      vcf('name-1', 'FN:Mustermann, Erika Dr.', 'N:Mustermann;Erika;Maria;Dr.;M.A.'),
      accountId, abUrl
    );
    const c = database.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
    assert.strictEqual(c.first_name, 'Erika');
    assert.strictEqual(c.last_name, 'Mustermann');
    assert.strictEqual(c.middle_name, 'Maria');
    assert.strictEqual(c.name_prefix, 'Dr.');
    assert.strictEqual(c.name_suffix, 'M.A.');
    assert.strictEqual(c.name, 'Erika Maria Mustermann');
  });

  it('faellt auf FN zurueck, wenn N keine Namensteile traegt', async () => {
    const id = await parseAndMergeContact(
      vcf('name-2', 'FN:Bäckerei Schmidt', 'N:;;;;'), accountId, abUrl
    );
    const c = database.prepare('SELECT name, first_name, last_name FROM contacts WHERE id = ?').get(id);
    assert.strictEqual(c.name, 'Bäckerei Schmidt');
    assert.strictEqual(c.first_name, null);
    assert.strictEqual(c.last_name, null);
  });

  it('hebt den Anzeigenamen eines rein entfernten Altkontakts einmalig auf das einheitliche Format', async () => {
    const legacyId = database.prepare(`
      INSERT INTO contacts (name, carddav_account_id, carddav_uid, carddav_addressbook_url, carddav_origin)
      VALUES ('Doe, John', ?, 'name-legacy', ?, 'remote')
    `).run(accountId, abUrl).lastInsertRowid;

    await parseAndMergeContact(
      vcf('name-legacy', 'FN:Doe, John', 'N:Doe;John;;;'), accountId, abUrl
    );

    const c = database.prepare('SELECT name, first_name, last_name FROM contacts WHERE id = ?').get(legacyId);
    assert.strictEqual(c.name, 'John Doe');
    assert.strictEqual(c.first_name, 'John');
    assert.strictEqual(c.last_name, 'Doe');
  });

  it('laesst den Namen eines adoptierten (merged) Kontakts unangetastet', async () => {
    const mergedId = database.prepare(`
      INSERT INTO contacts (name, carddav_account_id, carddav_uid, carddav_addressbook_url, carddav_origin)
      VALUES ('Mein eigener Name', ?, 'name-merged', ?, 'merged')
    `).run(accountId, abUrl).lastInsertRowid;

    await parseAndMergeContact(
      vcf('name-merged', 'FN:Schmidt, Anna', 'N:Schmidt;Anna;;;'), accountId, abUrl
    );

    const c = database.prepare('SELECT name, last_name FROM contacts WHERE id = ?').get(mergedId);
    assert.strictEqual(c.name, 'Mein eigener Name', 'lokaler Name bleibt erhalten');
    assert.strictEqual(c.last_name, 'Schmidt', 'Struktur wird trotzdem nachgetragen');
  });

  // --- Wiederholte Syncs derselben vCard ------------------------------------
  // updateContactMultiValues nimmt den primären Eintrag von der Löschung aus,
  // fügte aber die komplette vCard erneut ein. Der primäre Wert landete damit
  // bei jedem Sync zusätzlich als nicht-primäre Kopie in der Tabelle.

  const phonesOf = (id) => database.prepare(
    'SELECT label, value, is_primary FROM contact_phones WHERE contact_id = ? ORDER BY id'
  ).all(id);

  it('legt bei wiederholtem Sync derselben vCard keine Dubletten an', async () => {
    const card = vcf('dup-1', 'FN:Alex Beispiel',
      'TEL;TYPE=CELL:+49 170 1234567', 'TEL;TYPE=WORK:+49 30 9876543',
      'EMAIL;TYPE=HOME:alex@example.org');

    const id = await parseAndMergeContact(card, accountId, abUrl);
    await parseAndMergeContact(card, accountId, abUrl);
    await parseAndMergeContact(card, accountId, abUrl);

    assert.deepStrictEqual(phonesOf(id), [
      { label: 'cell', value: '+49 170 1234567', is_primary: 1 },
      { label: 'work', value: '+49 30 9876543',  is_primary: 0 },
    ]);
    const mails = database.prepare(
      'SELECT COUNT(*) AS n FROM contact_emails WHERE contact_id = ?'
    ).get(id).n;
    assert.strictEqual(mails, 1, 'die Mailadresse darf sich nicht vervielfachen');
  });

  it('räumt eine bereits vorhandene Dublette beim nächsten Sync ab', async () => {
    const card = vcf('dup-2', 'FN:Bea Beispiel', 'TEL;TYPE=CELL:+49 170 2222222');
    const id = await parseAndMergeContact(card, accountId, abUrl);

    // Zustand, den der alte Code hinterlassen hat: der primäre Wert steht ein
    // zweites Mal als nicht-primäre Zeile daneben.
    database.prepare(
      'INSERT INTO contact_phones (contact_id, label, value, is_primary) VALUES (?, ?, ?, 0)'
    ).run(id, 'cell', '+49 170 2222222');
    assert.strictEqual(phonesOf(id).length, 2, 'Vorbedingung: Dublette liegt vor');

    await parseAndMergeContact(card, accountId, abUrl);

    assert.deepStrictEqual(phonesOf(id), [
      { label: 'cell', value: '+49 170 2222222', is_primary: 1 },
    ]);
  });

  it('schreibt beim Sync einer unveränderten vCard gar nicht mehr', async () => {
    const card = vcf('dup-3', 'FN:Cem Beispiel',
      'TEL;TYPE=CELL:+49 170 3333333', 'TEL;TYPE=WORK:+49 30 3333333');
    await parseAndMergeContact(card, accountId, abUrl);
    await parseAndMergeContact(card, accountId, abUrl); // Bestand einschwingen lassen

    const changes = () => database.prepare('SELECT total_changes() AS n').get().n;
    const before = changes();
    await parseAndMergeContact(card, accountId, abUrl);
    assert.strictEqual(changes() - before, 0, 'unveränderter Kontakt darf nichts schreiben');
  });

  // Gegenprobe: der Vergleich darf echte Änderungen nicht verschlucken.
  it('übernimmt eine neu hinzugekommene Nummer', async () => {
    const id = await parseAndMergeContact(
      vcf('dup-4', 'FN:Dana Beispiel', 'TEL;TYPE=CELL:+49 170 4444444'), accountId, abUrl
    );
    await parseAndMergeContact(
      vcf('dup-4', 'FN:Dana Beispiel', 'TEL;TYPE=CELL:+49 170 4444444',
        'TEL;TYPE=WORK:+49 30 4444444'),
      accountId, abUrl
    );

    assert.deepStrictEqual(phonesOf(id), [
      { label: 'cell', value: '+49 170 4444444', is_primary: 1 },
      { label: 'work', value: '+49 30 4444444',  is_primary: 0 },
    ]);
  });
});

describe('ein Wert steht nach dem Sync einmal da, auch wenn er hier anders heisst (#3570)', () => {
  const abUrl = 'https://dav.example.com/abook/';
  const vcf = (/** @type {string} */ uid, /** @type {string[]} */ ...lines) =>
    ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, ...lines, 'END:VCARD'].join('\r\n');
  // Der Block darueber hat die Datenbank im Speicher samt Konto angelegt.
  const conn = { prepare: (/** @type {string} */ sql) => get().prepare(sql) };
  const merge = async (/** @type {string} */ card) => {
    const { parseAndMergeContact } = await import('../server/services/cardav-sync.js');
    return parseAndMergeContact(card, Number(conn.prepare("SELECT id FROM carddav_accounts WHERE name = 't'").pluck().get()), abUrl);
  };

  it('ein vCard-Import und danach der Sync derselben Karte legen keinen Wert doppelt an', async () => {
    const card = vcf('dup-import', 'FN:Ina Import', 'TEL;TYPE=HOME,VOICE:+49 30 5555555', 'TEL;TYPE=CELL:+49 170 5555555',
      'item1.EMAIL;TYPE=INTERNET:ina@example.org');
    const parsed = parseImportedVCard(card);
    const valuesOf = (/** @type {string} */ table) => conn.prepare(`SELECT value FROM ${table} WHERE contact_id = ? ORDER BY id`).pluck().all(id);
    const id = conn.prepare("INSERT INTO contacts (name, phone, email) VALUES ('Ina Import', ?, ?)").run(parsed.phone, parsed.email).lastInsertRowid;
    for (const p of parsed.phones) {
      conn.prepare('INSERT INTO contact_phones (contact_id, label, value, is_primary) VALUES (?, ?, ?, ?)').run(id, p.label, p.value, p.isPrimary ? 1 : 0);
    }
    for (const e of parsed.emails) {
      conn.prepare('INSERT INTO contact_emails (contact_id, label, value, is_primary) VALUES (?, ?, ?, ?)').run(id, e.label, e.value, e.isPrimary ? 1 : 0);
    }

    assert.strictEqual(await merge(card), id, 'Vorbedingung: der Sync findet den importierten Kontakt');
    await merge(card);

    assert.deepStrictEqual(valuesOf('contact_phones'), ['+49 30 5555555', '+49 170 5555555']);
    assert.deepStrictEqual(valuesOf('contact_emails'), ['ina@example.org']);
  });

  it('dieselbe Hauptnummer und Hauptadresse in anderer Schreibweise ist kein zweiter Wert', async () => {
    const id = conn.prepare("INSERT INTO contacts (name, phone, email) VALUES ('Ole Schreibweise', '+49 30 12345678', 'Ole@example.org')").run().lastInsertRowid;
    conn.prepare("INSERT INTO contact_phones (contact_id, label, value, is_primary, value_e164) VALUES (?, 'home', '+49 30 12345678', 1, '+493012345678')").run(id);
    conn.prepare("INSERT INTO contact_emails (contact_id, label, value, is_primary) VALUES (?, 'other', 'Ole@example.org', 1)").run(id);
    const card = vcf('dup-spelling', 'FN:Ole Schreibweise', 'TEL;TYPE=HOME,VOICE:+49 (30) 1234-5678', 'TEL;TYPE=CELL:+49 170 7777777', 'EMAIL;TYPE=INTERNET:ole@example.org');
    assert.strictEqual(await merge(card), id, 'Vorbedingung: der Sync findet den Kontakt');
    await merge(card);
    const valuesOf = (/** @type {string} */ table) => conn.prepare(`SELECT value FROM ${table} WHERE contact_id = ? ORDER BY id`).pluck().all(id);
    assert.deepStrictEqual(valuesOf('contact_phones'), ['+49 30 12345678', '+49 170 7777777']);
    assert.deepStrictEqual(valuesOf('contact_emails'), ['Ole@example.org']);
  });

  // Was als "derselbe Wert" gilt, faellt aus der Einfuegeliste - eine andere Nummer darf es nie sein.
  const rowsAfter = async (/** @type {{ table: string, label: string, value: string, region?: string }} */ primary, /** @type {string[]} */ ...lines) => {
    const name = `Paul ${primary.table} ${lines.join(' ')}`.replace(/[;:,]/g, ' ');
    const id = conn.prepare('INSERT INTO contacts (name, carddav_account_id, carddav_uid, carddav_addressbook_url, carddav_origin) VALUES (?, (SELECT id FROM carddav_accounts WHERE name = ?), ?, ?, ?)')
      .run(name, 't', name, abUrl, 'merged').lastInsertRowid;
    conn.prepare(`INSERT INTO ${primary.table} (contact_id, label, value, is_primary) VALUES (?, ?, ?, 1)`).run(id, primary.label, primary.value);
    const before = conn.prepare("SELECT value FROM sync_config WHERE key = 'region'").pluck().get();
    const setRegion = (/** @type {any} */ region) => (region
      ? conn.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('region', ?)").run(region)
      : conn.prepare("DELETE FROM sync_config WHERE key = 'region'").run());
    setRegion(primary.region);
    try {
      const card = vcf(name, `FN:${name}`, ...lines);
      for (let i = 0; i < 3; i += 1) assert.strictEqual(await merge(card), id);
    } finally { setRegion(before); }
    return conn.prepare(`SELECT label || ' ' || value FROM ${primary.table} WHERE contact_id = ? ORDER BY id`).pluck().all(id);
  };
  const table = 'contact_phones';

  it('eine Durchwahl ist eine andere Nummer', async () => {
    assert.deepStrictEqual(
      await rowsAfter({ table, label: 'home', value: '+49 30 1234567' }, 'TEL;TYPE=WORK,VOICE:+49 30 1234567 ext. 12'),
      ['home +49 30 1234567', 'work,voice +49 30 1234567 ext. 12'],
    );
  });

  it('eine Durchwahl vor der Hauptnummer bleibt, die Hauptnummer steht einmal da', async () => {
    assert.deepStrictEqual(
      await rowsAfter({ table, label: 'work', value: '+49 30 1234567' }, 'TEL;TYPE=WORK,VOICE:+49 30 1234567 ext. 12', 'TEL;TYPE=WORK,VOICE:+49 30 1234567'),
      ['work +49 30 1234567', 'work,voice +49 30 1234567 ext. 12'],
    );
  });

  it('der wortgleiche Eintrag geht vor dem mit anderer Schreibweise', async () => {
    assert.deepStrictEqual(
      await rowsAfter({ table, label: 'home', value: '+49 30 1234567', region: 'de-DE' }, 'TEL;TYPE=FAX:030 1234567', 'TEL;TYPE=HOME,VOICE:+49 30 1234567'),
      ['home +49 30 1234567', 'fax 030 1234567'],
    );
  });

  it('auch die wortgleiche Adresse geht vor der mit anderem Gross/Klein', async () => {
    assert.deepStrictEqual(
      await rowsAfter({ table: 'contact_emails', label: 'other', value: 'Ole@example.org' }, 'EMAIL;TYPE=WORK:ole@example.org', 'EMAIL;TYPE=HOME:Ole@example.org'),
      ['other Ole@example.org', 'work ole@example.org'],
    );
  });

  it('mit gesetzter Region sind 030 und +49 30 eine Nummer', async () => {
    assert.deepStrictEqual(
      await rowsAfter({ table, label: 'home', value: '+49 30 1234567', region: 'de-DE' }, 'TEL;TYPE=HOME,VOICE:030 1234567'),
      ['home +49 30 1234567'],
    );
  });

  it('mit gesetzter Region bleiben zwei Buchstabennummern zwei', async () => {
    assert.deepStrictEqual(
      await rowsAfter({ table, label: 'home', value: '1-800-FLOWERS', region: 'de-DE' }, 'TEL;TYPE=WORK:1-800-TAXI'),
      ['home 1-800-FLOWERS', 'work 1-800-TAXI'],
    );
  });

  it('eine Nummer unter zwei Bezeichnungen behält beide, auch beim zweiten Sync', async () => {
    const card = vcf('dup-two-labels', 'FN:Lea Doppelt', 'TEL;TYPE=HOME,VOICE:+49 30 6666666', 'TEL;TYPE=FAX:+49 30 6666666');
    const id = await merge(card);
    const labels = () => conn.prepare('SELECT label FROM contact_phones WHERE contact_id = ? ORDER BY id').pluck().all(id);
    await merge(card);
    assert.deepStrictEqual(labels(), ['home,voice', 'fax']);

    conn.prepare("UPDATE contact_phones SET label = 'home' WHERE contact_id = ? AND is_primary = 1").run(id);
    await merge(card);
    await merge(card);
    assert.deepStrictEqual(labels(), ['home', 'fax'], 'im Formular umbenannt: nur der eine Eintrag gilt als derselbe');
  });
});

// --------------------------------------------------------
// No-op-Syncs laufen bei jedem Scheduler-Tick durch und dürfen im
// Standard-Log-Level (info) nichts ausgeben, sonst rauscht das Log zu.
// --------------------------------------------------------
describe('CardDAV: No-op-Sync bleibt im Standard-Log-Level still', () => {
  // Der Logger schreibt debug über console.log und info über console.info
  // (server/logger.js) - ein leerer info-Kanal beweist, dass die Meldung
  // unterhalb des Standard-Levels bleibt.
  async function captureConsole(fn) {
    const original = { log: console.log, info: console.info, warn: console.warn, error: console.error };
    const lines = { log: [], info: [], warn: [], error: [] };
    for (const level of Object.keys(original)) {
      console[level] = (...args) => lines[level].push(args.join(' '));
    }
    try {
      await fn();
    } finally {
      Object.assign(console, original);
    }
    return lines;
  }

  it('sagt nichts, wenn gar kein Account konfiguriert ist', async () => {
    const d = new Database(':memory:');
    d.exec(`
      CREATE TABLE carddav_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT, carddav_url TEXT, username TEXT, password TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_sync TEXT, last_error TEXT, last_error_at TEXT
      );
    `);
    _setTestDatabase(d);
    try {
      const lines = await captureConsole(async () => {
        const res = await sync();
        assert.deepStrictEqual(res, { success: true, syncedAccounts: 0, syncedContacts: 0 });
      });
      assert.deepStrictEqual(lines.info, []);
    } finally {
      _resetTestDatabase();
      d.close();
    }
  });
});

describe('Geburtstag ohne Jahr im Sync (#2095)', () => {
  let database;
  let parseAndMergeContact;
  let accountId;
  const abUrl = 'https://dav.example.com/yearless/';
  const vcf = (uid, ...lines) =>
    ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, ...lines, 'END:VCARD'].join('\r\n');

  before(async () => {
    const dbModule = await import('../server/db.js');
    dbModule.init();
    database = dbModule.get();
    ({ parseAndMergeContact } = await import('../server/services/cardav-sync.js'));
    accountId = database.prepare(
      "INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES ('y', 'https://yearless.example.com', 'u', 'p')"
    ).run().lastInsertRowid;
  });

  const linked = (uid, birthday, yearUnknown = 0) => database.prepare(`
    INSERT INTO contacts (name, birthday, birthday_year_unknown, carddav_account_id, carddav_uid, carddav_addressbook_url, carddav_origin)
    VALUES (?, ?, ?, ?, ?, ?, 'remote')
  `).run(uid, birthday, yearUnknown, accountId, uid, abUrl).lastInsertRowid;
  const read = (id) => database.prepare('SELECT birthday, birthday_year_unknown FROM contacts WHERE id = ?').get(id);

  it('legt einen neuen Kontakt mit Marke an', async () => {
    const id = await parseAndMergeContact(
      vcf('yl-new', 'FN:Neu', 'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15'), accountId, abUrl
    );
    assert.deepStrictEqual({ ...read(id) }, { birthday: '2000-03-15', birthday_year_unknown: 1 });
  });

  it('korrigiert ein gespeichertes 1604, obwohl die Spalte nicht leer ist', async () => {
    const id = linked('yl-old', '1604-03-15');
    await parseAndMergeContact(vcf('yl-old', 'FN:yl-old', 'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15'), accountId, abUrl);
    assert.deepStrictEqual({ ...read(id) }, { birthday: '2000-03-15', birthday_year_unknown: 1 });
  });

  it('fuellt ein Jahr nach, das die Karte inzwischen traegt', async () => {
    const id = linked('yl-fill', '2000-03-15', 1);
    await parseAndMergeContact(vcf('yl-fill', 'FN:yl-fill', 'BDAY:1990-03-15'), accountId, abUrl);
    assert.deepStrictEqual({ ...read(id) }, { birthday: '1990-03-15', birthday_year_unknown: 0 });
  });

  it('laesst ein lokal gepflegtes echtes Jahr stehen', async () => {
    const id = linked('yl-keep', '1985-03-15');
    await parseAndMergeContact(vcf('yl-keep', 'FN:yl-keep', 'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15'), accountId, abUrl);
    assert.deepStrictEqual({ ...read(id) }, { birthday: '1985-03-15', birthday_year_unknown: 0 });
  });
});

// ========================================
// #2513: Karten mit leerer oder geteilter Nummer bleiben getrennt
// ========================================

describe('Smart-Merge haelt verschiedene Karten auseinander (#2513)', () => {
  let database;
  let parseAndMergeContact;
  let parseVCardFn;
  let accountId;
  const abUrl = 'https://dav.example.com/merge-2513/';
  const vcf = (uid, ...lines) =>
    ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, ...lines, 'END:VCARD'].join('\r\n');

  before(async () => {
    const dbModule = await import('../server/db.js');
    dbModule.init();
    database = dbModule.get();
    ({ parseAndMergeContact, parseVCard: parseVCardFn } = await import('../server/services/cardav-sync.js'));
    accountId = database.prepare(
      "INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES ('m', 'https://merge-2513.example.com', 'u', 'p')"
    ).run().lastInsertRowid;
  });

  const contactsOf = (prefix) => database.prepare(
    'SELECT id, name, carddav_uid FROM contacts WHERE carddav_uid LIKE ? ORDER BY carddav_uid'
  ).all(`${prefix}%`);

  it('verwirft leere TEL- und EMAIL-Zeilen beim Parsen', () => {
    const card = parseVCardFn(vcf('e-parse', 'FN:Leer', 'TEL;TYPE=home,voice:', 'TEL;TYPE=CELL:   ',
      'EMAIL;TYPE=HOME:', 'EMAIL;TYPE=WORK:echt-2513@example.com'));
    assert.deepStrictEqual(card.phones, []);
    assert.deepStrictEqual(card.emails.map((e) => e.value), ['echt-2513@example.com']);
  });

  it('legt vier Karten mit leerer Telefonzeile als vier Kontakte an', async () => {
    for (const i of [1, 3, 4, 2]) {
      await parseAndMergeContact(
        vcf(`empty-${i}`, `FN:user${i}`, `EMAIL;TYPE=HOME:user${i}-2513@nomail.net`, 'TEL;TYPE=home,voice:'),
        accountId, abUrl
      );
    }
    assert.deepStrictEqual(contactsOf('empty-').map((c) => [c.carddav_uid, c.name]), [
      ['empty-1', 'user1'], ['empty-2', 'user2'], ['empty-3', 'user3'], ['empty-4', 'user4'],
    ]);
    const blank = database.prepare("SELECT COUNT(*) AS n FROM contact_phones WHERE TRIM(value) = ''").get().n;
    assert.strictEqual(blank, 0, 'keine leere Telefonzeile gespeichert');
  });

  it('haelt zwei Karten mit verschiedener UID und gleicher Nummer getrennt', async () => {
    await parseAndMergeContact(vcf('shared-a', 'FN:Anna Haus', 'TEL;TYPE=HOME:+49 30 2513000'), accountId, abUrl);
    await parseAndMergeContact(vcf('shared-b', 'FN:Bernd Haus', 'TEL;TYPE=HOME:+49 30 2513000'), accountId, abUrl);
    assert.deepStrictEqual(contactsOf('shared-').map((c) => [c.carddav_uid, c.name]), [
      ['shared-a', 'Anna Haus'], ['shared-b', 'Bernd Haus'],
    ]);
  });

  it('adoptiert weiter einen ungebundenen lokalen Kontakt mit passender E-Mail', async () => {
    const localId = database.prepare(
      "INSERT INTO contacts (name, email) VALUES ('Lokal 2513', 'lokal-2513@example.com')"
    ).run().lastInsertRowid;
    const id = await parseAndMergeContact(
      vcf('adopt-2513', 'FN:Lokal 2513', 'EMAIL;TYPE=HOME:lokal-2513@example.com'), accountId, abUrl
    );
    assert.strictEqual(id, localId);
    const c = database.prepare('SELECT carddav_uid, carddav_origin FROM contacts WHERE id = ?').get(localId);
    assert.deepStrictEqual({ ...c }, { carddav_uid: 'adopt-2513', carddav_origin: 'merged' });
  });

  it('adoptiert einen Kontakt, dessen Konto geloescht wurde, ueber die passende Nummer', async () => {
    const orphanId = database.prepare(`
      INSERT INTO contacts (name, phone, carddav_account_id, carddav_uid, carddav_addressbook_url, carddav_origin)
      VALUES ('Waise 2513', '+49 30 2513999', NULL, 'gone-uid', 'https://gone.example.com/ab/', 'remote')
    `).run().lastInsertRowid;
    const id = await parseAndMergeContact(
      vcf('orphan-2513', 'FN:Waise 2513', 'TEL;TYPE=HOME:+49 30 2513999'), accountId, abUrl
    );
    assert.strictEqual(id, orphanId);
  });

  it('raeumt eine schon gespeicherte leere Telefonzeile beim naechsten Sync weg', async () => {
    const id = database.prepare(`
      INSERT INTO contacts (name, carddav_account_id, carddav_uid, carddav_addressbook_url, carddav_origin)
      VALUES ('Alt 2513', ?, 'old-blank', ?, 'remote')
    `).run(accountId, abUrl).lastInsertRowid;
    database.prepare("INSERT INTO contact_phones (contact_id, label, value, is_primary) VALUES (?, 'home,voice', '', 1)").run(id);
    database.prepare("INSERT INTO contact_emails (contact_id, label, value, is_primary) VALUES (?, 'home', ' ', 1)").run(id);
    await parseAndMergeContact(
      vcf('old-blank', 'FN:Alt 2513', 'TEL;TYPE=CELL:+49 170 2513001', 'TEL;TYPE=home,voice:'), accountId, abUrl
    );
    const phones = database.prepare('SELECT value, is_primary FROM contact_phones WHERE contact_id = ?').all(id);
    assert.deepStrictEqual(phones.map((p) => ({ ...p })), [{ value: '+49 170 2513001', is_primary: 1 }]);
    const emails = database.prepare('SELECT value FROM contact_emails WHERE contact_id = ?').all(id);
    assert.deepStrictEqual(emails, []);
  });
});

// ========================================
// #2943: Laeufe eines Kontos ueberlappen nicht, die Auswahl gilt beim Schreiben
// ========================================

describe('CardDAV: one run per account, the selection holds at the write (#2943)', () => {
  /** @type {any} */
  let database;
  /** @type {any} */
  let syncAccount;
  /** @type {number | bigint} */
  let accountId;
  /** @type {number | bigint} */
  let selectionId;
  const abUrl = 'https://overlap-2943.example.com/ab/';
  /** @param {string} uid @param {string} name */
  const vcf = (uid, name) =>
    ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, `FN:${name}`, 'END:VCARD'].join('\r\n');
  // Ein Makrotask-Durchgang: alles, was nur auf Mikrotasks wartet, laeuft bis
  // zu seinem naechsten echten Warten. Kein Takt, keine Wartezeit.
  const turn = () => new Promise((resolve) => setImmediate(resolve));

  /**
   * Ein Client, dessen vCard-Abrufe haengen, bis der Test sie beantwortet;
   * `pending` haelt je offenem Abruf seine Nummer (Reihenfolge der Abrufe).
   */
  function heldClientFactory() {
    /** @type {Array<{ index: number, resolve: (value: any) => void }>} */
    const pending = [];
    let calls = 0;
    const createClient = async () => ({
      fetchAddressBooks: async () => [{ url: abUrl, displayName: 'Familie' }],
      fetchVCards: () => new Promise((resolve) => pending.push({ index: calls++, resolve })),
    });
    return { pending, createClient };
  }

  before(async () => {
    const dbModule = await import('../server/db.js');
    dbModule.init();
    database = dbModule.get();
    ({ syncAccount } = await import('../server/services/cardav-sync.js'));
  });

  const uids = () => database.prepare(
    'SELECT carddav_uid FROM contacts WHERE carddav_account_id = ? ORDER BY carddav_uid'
  ).all(accountId).map((/** @type {any} */ r) => r.carddav_uid);

  /** @param {string} name */
  function freshAccount(name) {
    accountId = database.prepare(
      "INSERT INTO carddav_accounts (name, carddav_url, username, password) VALUES (?, 'https://overlap-2943.example.com', ?, 'p')"
    ).run(name, name).lastInsertRowid;
    selectionId = database.prepare(`
      INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
      VALUES (?, ?, 'Familie', 1)
    `).run(accountId, abUrl).lastInsertRowid;
  }

  it('an older run does not delete a contact a later run just imported', async () => {
    freshAccount('overlap');
    const { pending, createClient } = heldClientFactory();
    // Der Server antwortet dem spaeteren Abruf mit dem neueren Stand: erst nur
    // Anker, dann ist dort ein neuer Kontakt dazugekommen.
    const answers = [
      [{ url: `${abUrl}anchor.vcf`, data: vcf('ov-anchor', 'Anker') }],
      [{ url: `${abUrl}anchor.vcf`, data: vcf('ov-anchor', 'Anker') },
        { url: `${abUrl}new.vcf`, data: vcf('ov-new', 'Neu') }],
    ];

    // Stundenlauf und "Jetzt synchronisieren" fuer dasselbe Konto.
    const runs = [syncAccount(accountId, { createClient }), syncAccount(accountId, { createClient })];
    // Offene Abrufe immer vom juengsten her beantworten: laufen beide Laeufe
    // gleichzeitig, importiert der spaetere den neuen Kontakt, bevor der
    // aeltere mit seiner Liste ohne ihn aufraeumt.
    let answered = 0;
    while (answered < answers.length) {
      await turn();
      const open = pending.splice(0);
      assert.ok(open.length > 0, 'a fetch is waiting');
      for (const call of open.reverse()) call.resolve(answers[call.index]);
      answered += open.length;
    }
    await Promise.all(runs);

    assert.deepStrictEqual(uids(), ['ov-anchor', 'ov-new'], 'the contact the server now has stays');
  });

  it('an address book switched off during the fetch is not imported', async () => {
    freshAccount('switched-off');
    const { pending, createClient } = heldClientFactory();
    const run = syncAccount(accountId, { createClient });
    await turn();
    assert.equal(pending.length, 1, 'the run waits on the fetch');
    // Waehrenddessen schaltet jemand das Adressbuch ab.
    database.prepare('UPDATE carddav_addressbook_selection SET enabled = 0 WHERE id = ?').run(selectionId);
    pending[0].resolve([{ url: `${abUrl}late.vcf`, data: vcf('off-late', 'Spaet') }]);
    await run;

    assert.deepStrictEqual(uids(), [], 'nothing from the switched-off address book');
  });
});

describe('Migration: Bestandsfotos ohne data-Praefix (#2128)', () => {
  // Die Migration fasst Bestandsdaten an: jedes vor #2128 synchronisierte Foto
  // liegt als nackte Base64-Zeichen da. Sie findet sich ueber ihre Beschreibung,
  // weil die Nummer erst beim Merge feststeht.
  const migration = MIGRATIONS.find((m) => String(m.description).includes('#2128'));
  // `up` ist SQL-Text oder eine Funktion; diese Migration ist eine Funktion.
  const up = /** @type {(db: unknown) => void} */ (/** @type {unknown} */ (migration?.up));
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]).toString('base64');
  const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary').toString('base64');

  it('setzt den erkannten Typ davor, laesst Fertiges und Unbekanntes stehen und ist wiederholbar', () => {
    assert.ok(migration && typeof up === 'function', 'Migration fuer #2128 fehlt');
    const mdb = new Database(':memory:');
    mdb.exec('CREATE TABLE contacts (id INTEGER PRIMARY KEY, photo TEXT)');
    const rows = {
      1: PNG, // nackt, PNG trotz frueherem image/jpeg-Etikett
      2: JPEG,
      3: `${GIF.slice(0, 8)}\n${GIF.slice(8)}`, // umbrochen wie in alten vCards
      4: `data:image/png;base64,${PNG}`, // schon normalisiert
      5: Buffer.from('kein Bild, nur Text').toString('base64'), // unbekannte Bytes
      6: 'nicht base64 %%%',
      7: null,
    };
    const insert = mdb.prepare('INSERT INTO contacts (id, photo) VALUES (?, ?)');
    for (const [id, photo] of Object.entries(rows)) insert.run(Number(id), photo);

    up(mdb);
    const read = () => Object.fromEntries(
      /** @type {Array<{ id: number, photo: string | null }>} */ (mdb.prepare('SELECT id, photo FROM contacts').all())
        .map((r) => [r.id, r.photo]),
    );
    const after = read();
    assert.equal(after[1], `data:image/png;base64,${PNG}`);
    assert.equal(after[2], `data:image/jpeg;base64,${JPEG}`);
    assert.equal(after[3], `data:image/gif;base64,${GIF}`, 'Zeilenumbrueche fallen weg');
    assert.equal(after[4], rows[4], 'eine data-URL bleibt unberuehrt');
    assert.equal(after[5], rows[5], 'unbekannte Bytes bleiben stehen (kein Datenverlust)');
    assert.equal(after[6], rows[6]);
    assert.equal(after[7], null);

    up(mdb);
    assert.deepEqual(read(), after, 'ein zweiter Lauf aendert nichts');
    mdb.close();
  });

  // Codex-Review zu #2128: ein `.all()` ueber die Fotos laedt den ganzen
  // Base64-Bestand auf einmal in den Heap - 1000 Fotos zu 1 MiB sind ~1,3 GiB,
  // und die Migration laeuft synchron vor dem Start. Gesammelt werden nur die
  // ids, jedes Foto kommt einzeln (Vorbild: Migration 0067).
  it('laedt die Fotos einzeln, nie alle auf einmal', () => {
    const mdb = new Database(':memory:');
    mdb.exec('CREATE TABLE contacts (id INTEGER PRIMARY KEY, photo TEXT)');
    const insert = mdb.prepare('INSERT INTO contacts (id, photo) VALUES (?, ?)');
    for (let id = 1; id <= 3; id += 1) insert.run(id, PNG);
    /** @type {string[]} */
    const bulkWithPhoto = [];
    const watched = new Proxy(mdb, {
      get(target, prop) {
        if (prop !== 'prepare') { const v = Reflect.get(target, prop); return typeof v === 'function' ? v.bind(target) : v; }
        return (/** @type {string} */ sql) => {
          const stmt = target.prepare(sql);
          return new Proxy(stmt, {
            get(st, key) {
              const value = Reflect.get(st, key);
              if (key !== 'all' && key !== 'iterate') return typeof value === 'function' ? value.bind(st) : value;
              return (/** @type {unknown[]} */ ...args) => {
                const result = value.apply(st, args);
                const rows = key === 'all' ? result : [...result];
                if (rows.some((/** @type {Record<string, unknown>} */ r) => r && Object.hasOwn(r, 'photo'))) bulkWithPhoto.push(sql);
                return key === 'all' ? rows : rows[Symbol.iterator]();
              };
            },
          });
        };
      },
    });
    up(watched);
    assert.deepEqual(bulkWithPhoto, [], `keine Sammelabfrage darf die Fotos tragen: ${bulkWithPhoto.join(' | ')}`);
    const after = /** @type {Array<{ photo: string }>} */ (mdb.prepare('SELECT photo FROM contacts').all());
    assert.ok(after.every((r) => r.photo === `data:image/png;base64,${PNG}`), 'jede Zeile ist trotzdem normalisiert');
    mdb.close();
  });

  it('tut nichts, wenn die Tabelle keine Foto-Spalte hat', () => {
    const mdb = new Database(':memory:');
    mdb.exec('CREATE TABLE contacts (id INTEGER PRIMARY KEY, name TEXT)');
    assert.doesNotThrow(() => up(mdb));
    mdb.close();
  });
});
