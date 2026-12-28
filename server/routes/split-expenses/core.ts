/**
 * Module: Split Expenses - shared helpers
 * Purpose: helpers that more than one part of the split-expenses routes uses.
 *          The routes are in groups, expenses, balances, activity, recurring and
 *          search; index.ts registers them on the one router.
 */

import crypto from 'node:crypto';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { hashPassword } from '../../utils/password.js';
import { collectErrors, date as validateDate, str, MAX_TEXT, MAX_TITLE } from '../../api/formats.ts';
import { isAdminRequest } from '../../middleware/require-admin.js';
import { resolveBudgetMode, visibleWhere, canEditEntry } from '../../authorize/index.ts';
import {
  documentLinksFor, documentLinksOf, documentRefForViewer, documentViewer as accountDocumentViewer, loadDocumentLinks, replaceDocumentLinks,
} from '../../services/document-links.js';
import {
  buildSplits, decorateMoney, insertExpenseLedger, membershipRefusal, minorToDecimal, parseMoneyToMinor, storedMinor,
} from '../../services/split-expenses.js';
import { syncBirthdayArtifacts } from '../../services/birthdays.js';
import { memberOrderSql } from '../../services/household-members.js';
import { EMAIL_IN_USE_MESSAGE, emailsTakenByOtherAccounts } from '../../services/contact-identity.js';
import { todayKey } from '../../utils/timezone.js';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { MAX_EXCHANGE_SNAPSHOT, SPLIT_METHODS } from '../../services/split-expense-fields.js';

/**
 * A path id as the number the schema checked: plain decimal digits with an
 * optional minus, at most MAX_PATH_ID (validateRequest(), #2810). 0 and below
 * pass the schema and find no row: 404 like an unknown id.
 * @param {any} req
 * @param {string} [name]
 */
export function pathId(req: any, name = 'id') {
  return Number(req.params[name]);
}

const avatarColors = ['#007AFF', '#34C759', '#FF9500', '#FF3B30', '#AF52DE', '#FF2D55'];
export const randomAvatarColor = () => avatarColors[Math.floor(Math.random() * avatarColors.length)];

// Derselbe Waehrungsvorrat wie in den Einstellungen und in den Abos - eine
// Liste fuer Server und Browser (#841, public/shared/currency-codes.ts).
// Die Listen stehen in services/split-expense-fields.js, die auch das
// OpenAPI-Dokument liest (#2810).

/**
 * DIE KATEGORIE EINER AUSGABE IST EINE BUDGET-KATEGORIE (R24, E12, Migration
 * 271). `budget_category` ist ein Schluessel aus budget_categories (Typ
 * Ausgabe) oder NULL ("ohne Kategorie"). Die alte Liste CATEGORIES bleibt nur
 * fuer das Feld `category` der /api/v1-Oberflaeche (zugesagt), die App liest
 * es nicht mehr.
 *
 * `undefined` heisst "nicht genannt" und gibt `keep` zurueck (ein PUT, das nur
 * den Betrag korrigiert, laesst die Kategorie stehen - dieselbe Regel wie
 * #1941 fuer `category`); `null` oder '' leert sie. Ein unbekannter Schluessel
 * ist ein Fehler am Feld, kein stilles "ohne Kategorie".
 *
 * Ausnahme: derselbe Schluessel, den die Zeile schon traegt (`keep`), geht
 * ungeprueft durch. Der Editor schickt ihn bei jedem Speichern mit, und eine
 * Kategorie kann weg sein, waehrend Ausgaben sie noch tragen (geloescht, bevor
 * die Loeschsperre Ausgaben zaehlte, oder per Migration 271 gemappt und danach
 * geloescht) - sonst lehnte jedes Speichern dieser Ausgabe mit 400 ab (Codex
 * an #2364). Eine Neuanlage hat kein `keep` und bleibt streng.
 */
export function parseBudgetCategory(value: unknown, keep = null) {
  if (value === undefined) return keep;
  if (value === null || value === '') return null;
  const key = String(value);
  if (keep !== null && key === keep) return key;
  const known = db.get().prepare("SELECT 1 FROM budget_categories WHERE key = ? AND type = 'expense'").get(key);
  if (!known) throw new Refusal(400, 'Unknown budget category.', 'unknown_budget_category');
  return key;
}

/**
 * Die Unterkategorie zur Budget-Kategorie einer Ausgabe (#2592), dieselbe Regel
 * wie parseBudgetCategory: ein Schluessel aus budget_subcategories DIESER
 * Kategorie oder NULL. Weggelassen bleibt sie stehen, solange die Kategorie
 * stehen bleibt - mit einer anderen Kategorie faellt sie. `keep` ist die
 * gespeicherte Zeile; ihr unveraendertes Paar geht ungeprueft durch.
 */
export function parseBudgetSubcategory(value: unknown, category: string | null, keep: { budget_category?: string | null, budget_subcategory?: string | null } | null = null) {
  const kept = keep && (keep.budget_category ?? null) === category ? keep.budget_subcategory ?? null : null;
  if (value === undefined) return kept;
  if (value === null || value === '') return null;
  const key = String(value);
  if (kept !== null && key === kept) return key;
  const known = category && db.get().prepare('SELECT 1 FROM budget_subcategories WHERE category_key = ? AND key = ?').get(category, key);
  if (!known) throw new Refusal(400, 'Unknown budget subcategory.', 'unknown_budget_subcategory');
  return key;
}

export function userId(req: any) {
  return req.authUserId || req.session.userId;
}

/**
 * Gast-Confinement in einer Abfrage. Ergebnis:
 *   null                 - unbeschränktes Konto
 *   { groupId: 7 }       - Gast, sieht ausschließlich Gruppe 7
 *   { groupId: null }    - Gast, dessen Gruppe gelöscht wurde: sieht nichts
 *
 * Die beiden Aussagen "ist beschränkt" (Existenz der Zeile) und "worauf"
 * (group_id) müssen getrennt bleiben. Wer nur die group_id abfragt und ihr
 * Fehlen als "unbeschränkt" liest, hebt das Confinement auf, sobald eine
 * Gruppe gelöscht wird - das war die Rechteausweitung, die Migration 124
 * schließt.
 */
export function splitGuestScope(req: any) {
  const row = db.get().prepare('SELECT group_id FROM split_expense_guest_users WHERE user_id = ?').get(userId(req));
  return row ? { groupId: row.group_id ?? null } : null;
}

export function isSplitGuest(req: any) {
  return Boolean(splitGuestScope(req));
}

/**
 * Who looks at the receipts here. A guest account does not reach the documents
 * module (server/split-guest-scope.js), so it neither links a document nor learns
 * the name of one: `null`, like a member without the right to read documents.
 * Every route of shared expenses asks this one, not the shared function.
 */
export function documentViewer(req: any) {
  const viewer = accountDocumentViewer(req);
  return viewer.readsDocuments && isSplitGuest(req) ? { ...viewer, readsDocuments: false } : viewer;
}

/**
 * Ein Ausgaben-Gast legt keine Gruppe an. Ein Recht ohne Zeilenbezug und
 * deshalb VOR validateRequest() (#2810): ein Gast bekommt 403, auch mit einem
 * kaputten Rumpf. Die einzige Stelle der Regel fuer POST /groups.
 * @param {any} req
 * @param {any} res
 * @param {() => void} next
 */
export function refuseSplitGuest(req: any, res: any, next: any) {
  if (isSplitGuest(req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
  return next();
}

export function defaultCurrency() {
  return db.get().prepare('SELECT value FROM sync_config WHERE key = ?').get('currency')?.value || 'EUR';
}

export function memberRole(groupId: number, uid: number) {
  return db.get().prepare('SELECT role FROM expense_group_members WHERE group_id = ? AND user_id = ?').get(groupId, uid)?.role || null;
}

export function canManageGroup(groupId: number, req: any) {
  if (isSplitGuest(req)) return false;
  const role = memberRole(groupId, userId(req));
  return isAdminRequest(req) || role === 'owner' || role === 'admin';
}

export function requireGroupAccess(groupId: number, req: any) {
  const guest = splitGuestScope(req);
  // Gast ohne Gruppe (gelöschte Gruppe) erreicht keine Gruppe mehr - nicht jede.
  if (guest && (guest.groupId == null || Number(guest.groupId) !== Number(groupId))) return null;
  const group = db.get().prepare(`
    SELECT g.*, m.role AS member_role
    FROM expense_groups g
    LEFT JOIN expense_group_members m ON m.group_id = g.id AND m.user_id = ?
    WHERE g.id = ?
  `).get(userId(req), groupId);
  if (!group || (!group.member_role && !isAdminRequest(req))) return null;
  return group;
}

export function activity(groupId: number, actorId: number, type: string, entityType: string, entityId: unknown, metadata = {}) {
  db.get().prepare(`
    INSERT INTO expense_activity (group_id, actor_id, type, entity_type, entity_id, metadata)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(groupId, actorId, type, entityType, entityId, JSON.stringify(metadata));
}

/**
 * Was ein Verlaufseintrag ueber eine Ausgabe festhaelt (#1607): Titel, Betrag
 * und Waehrung im Augenblick des Schreibens. Der Verlauf ist Geschichte - las
 * die Oberflaeche den Betrag aus der geladenen Ausgabe, schrieb jede spaetere
 * Bearbeitung alle frueheren Eintraege um. Minor-Units wie bei
 * ledger_restored; die Leseroute ergaenzt die Dezimalform.
 */
export function expenseSnapshot(title: string | null, amountMinor: number, currency: string) {
  return { title, amount_minor: amountMinor, currency };
}

/**
 * Der Kurs einer Ausgabe fuer die Spalte `exchange_snapshot` (Text). Fehlt er
 * oder ist er `null`, steht SQL NULL in der Zeile (#2810): bis v2.93 schrieben
 * POST und PUT `JSON.stringify(null)`, also den Text "null". Jeder andere Wert
 * ist ein Objekt - `false`, `0`, `""` und alle uebrigen Nicht-Objekte weist das
 * Schema mit 400 ab (bis v2.93 wurden die drei falsy Werte zu "null").
 * Bestandszeilen mit "null" bleiben, wie sie sind.
 *
 * Every list of expenses carries it, so it is small: a rate, its source, a date.
 * One stored larger than that stays when it is sent back unchanged - an edit
 * sends the whole expense.
 * @param {unknown} value
 * @param {string | null} [stored] what the expense has now
 * @returns {string | null}
 */
export function storedSnapshot(value: unknown, stored: string | null = null) {
  if (value == null) return null;
  const text = JSON.stringify(value);
  if (text.length > MAX_EXCHANGE_SNAPSHOT && text !== stored) {
    throw new Refusal(400, `exchange_snapshot must be at most ${MAX_EXCHANGE_SNAPSHOT} characters long.`);
  }
  return text;
}

export function groupSelectWhere(where: string) {
  return `
    SELECT g.*,
           u.display_name AS creator_name,
           COUNT(DISTINCT gm.user_id) AS member_count,
           MAX(CASE WHEN gm.user_id = @userId THEN gm.role END) AS member_role
    FROM expense_groups g
    JOIN expense_group_members visible ON visible.group_id = g.id
    LEFT JOIN expense_group_members gm ON gm.group_id = g.id
    LEFT JOIN users u ON u.id = g.created_by
    WHERE ${where}
    GROUP BY g.id
  `;
}

export function normalizeLedgerRow(row: any) {
  return {
    ...row,
    amount: minorToDecimal(row.amount_minor, row.currency),
  };
}

/**
 * Storno einer Zahlung (#1309): wann und von wem, oder null.
 *
 * Der Zustand steht NICHT in einer eigenen Spalte, sondern in der Gegenbuchung
 * selbst - `settlement_reversal`-Zeilen im Ledger mit der Zahlung als
 * `source_id`. Die Salden rechnen ausschliesslich aus dem Ledger; eine Spalte
 * `settlements.reversed_at` waere eine zweite Wahrheit daneben, und faellt die
 * Gegenbuchung weg (etwa per Cascade am `created_by`), sagte die Spalte
 * „storniert", waehrend der Saldo die Zahlung wieder zaehlt. So verschwinden
 * Zustand und Wirkung nur gemeinsam. `settlements.status` bleibt unberuehrt:
 * sein zweiter Wert heisst 'deleted', und ein Storno ist keine Loeschung.
 *
 * Die Gegenbuchung traegt den `created_by` ihrer Originalzeile (wer die Zahlung
 * erfasst hat), damit Buchung und Gegenbuchung am selben Konto haengen und nur
 * gemeinsam fallen. Wer storniert hat, steht deshalb nicht im Ledger, sondern
 * im Verlauf (`payment_reversed`, actor_id) - `null`, wenn das Konto fehlt.
 */
export function settlementReversal(database: ReturnType<typeof db.get>, settlementId: number) {
  const row = database.prepare(`
    SELECT created_at AS reversed_at
    FROM expense_ledger_entries
    WHERE source_type = 'settlement_reversal' AND source_id = ?
    ORDER BY id ASC
    LIMIT 1
  `).get(settlementId);
  if (!row) return null;
  const actor = database.prepare(`
    SELECT actor_id FROM expense_activity
    WHERE type = 'payment_reversed' AND entity_type = 'settlement' AND entity_id = ?
    ORDER BY id ASC
    LIMIT 1
  `).get(settlementId);
  return { reversed_at: row.reversed_at, reversed_by: actor ? actor.actor_id : null };
}

/**
 * Wer einen Eintrag einer Gruppe aendern darf: Gruppenverwalter oder wer ihn
 * angelegt hat. EINE Regel fuer Ausgabe aendern, Ausgabe loeschen und Zahlung
 * stornieren (#1309) - `manages` laesst sich vorberechnen, wenn eine Liste
 * dieselbe Gruppe viele Male fragt.
 */
export function mayChangeGroupRecord(record: any, req: any, manages = canManageGroup(record.group_id, req)) {
  return manages || record.created_by === userId(req);
}

function slugifyUsername(value: unknown) {
  return String(value || 'guest')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 48) || 'guest';
}

export function uniqueUsername(base: string | null) {
  const normalized = slugifyUsername(base);
  let username = normalized.length >= 3 ? normalized : `${normalized}.guest`;
  const exists = db.get().prepare('SELECT 1 FROM users WHERE username = ?');
  let i = 2;
  while (exists.get(username)) {
    username = `${normalized}.${i}`.slice(0, 64);
    i += 1;
  }
  return username;
}

/**
 * Eine Abweisung aus einer Transaktion heraus: der Wurf rollt alles zurueck,
 * was die Transaktion bis dahin geschrieben hat, und der Handler antwortet mit
 * Status und Text. So bleibt nach einer Abweisung nie ein halber Zustand
 * (etwa ein Gast ohne Mitgliedschaft) stehen.
 */
export class Refusal extends Error {
  declare status: number;
  // `reason!:`, not `declare reason:`: test-api reads `reason: <expression>` as
  // an answer field that passes a reason through. The constructor sets it.
  reason!: string | null;
  declare extra?: Record<string, unknown>;

  constructor(status: number, message: string, reason = null as string | null) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

export function sendRefusal(res: any, err: any) {
  return res.status(err.status).json({
    error: err.message,
    code: err.status,
    ...(err.reason && { reason: err.reason }),
    // Was die Oberflaeche zum Grund braucht, um ihren Satz zu schreiben (etwa
    // `last_booked` zu `next_run_not_after_last_booking`).
    ...(err.extra || {}),
  });
}

/** Not in the group: the caller, the payer or a participant. Answered like any Refusal. */
export class MembershipRefusal extends Refusal {}

/**
 * The answer of a write whose catch gets both our own refusals and whatever the
 * database throws (Phase 0 section H). The old catches guessed the status from
 * the text (`message.includes('Internal')`) and sent every message as a 400,
 * SQLite's included - its text names tables and columns. Now: a Refusal with
 * its status, the split rules' own input errors (SplitInputError) as 400 with
 * their sentence; everything else is thrown on to the central error handler
 * (fixed 500, log line with method and route pattern, #2810).
 */
export function sendWriteFailure(res: any, err: any) {
  if (err instanceof Refusal) return sendRefusal(res, err);
  if (err?.name === 'SplitInputError') return res.status(400).json({ error: err.message, code: 400 });
  throw err;
}

/**
 * Die Abweisung fuer eine archivierte Gruppe (#1747), sonst null: die einzige
 * Stelle, die die Regel kennt. Archivieren (#574) sperrt jede Aenderung, nur
 * Wiederherstellen bleibt. Jede Schreibroute ruft sie NACH 404 und 403 auf -
 * wer die Gruppe nicht sehen oder aendern darf, erfaehrt nichts ueber ihren
 * Zustand. Wo Fehler im catch zu 400 werden, antwortet der Handler mit
 * `sendRefusal` VOR dem try, statt zu werfen.
 */
export function archivedRefusal(groupId: number) {
  const row = db.get().prepare('SELECT status FROM expense_groups WHERE id = ?').get(groupId);
  return row?.status === 'archived'
    ? new Refusal(409, 'This group is archived. Restore it to make changes.', 'group_archived')
    : null;
}

/**
 * Die Gruppenpruefung der Schreibrouten, in der Form, die eine Transaktion
 * braucht: sie wirft statt zu antworten.
 */
export function assertManagesGroup(groupId: number, req: any) {
  if (!requireGroupAccess(groupId, req)) throw new Refusal(404, 'Group not found.');
  if (!canManageGroup(groupId, req)) throw new Refusal(403, 'Not authorized.');
  const archived = archivedRefusal(groupId);
  if (archived) throw archived;
}

/** Ein zufaelliges Passwort fuer einen Gast, der sich nie selbst anmeldet. */
export function randomGuestPasswordHash() {
  return hashPassword(crypto.randomBytes(24).toString('base64url'));
}

/**
 * Der Nutzer zu einem Kontakt, notfalls als neuer Gast. SYNCHRON und nur
 * innerhalb der Transaktion des Aufrufers: er liest den Kontakt und schreibt
 * auf dem Gelesenen. `passwordHash` bringt der Aufrufer mit, gehasht VOR der
 * Transaktion (der einzige asynchrone Schritt).
 *
 * Ein aus einem Kontakt angelegtes Konto ist IMMER ein Gast der Gruppe
 * `groupId`, genau wie POST /groups/:id/guests es anlegt. Ohne den Eintrag in
 * split_expense_guest_users zaehlte es als volles Haushaltsmitglied - angelegt
 * von einem Mitglied, obwohl Haushaltskonten Admin-Sache sind, und mit der
 * Kontakt-Adresse als Ziel des Passwort-Resets. Konto, Verknuepfung,
 * Gast-Zeile, Aktivitaet und Artefakte entstehen in der Transaktion des
 * Aufrufers zusammen oder gar nicht; ein Konto ohne Gast-Zeile bleibt so nie
 * stehen.
 *
 * Der Geburtstag aus dem Kontakt ist Kontaktdatum (wie in den
 * Mitglieds-Kandidaten) und der angelegte Geburtstag ein Folgeeintrag des
 * Gastes (docs/DECISIONS.md Abschnitt 10) - beides fragt kein Kalenderrecht.
 */
export function userFromContact(database: ReturnType<typeof db.get>, contactId: number, actorId: number, groupId: number, passwordHash: string | null, { checkEmails = true }: { checkEmails?: boolean } = {}) {
  const contact = database.prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
  if (!contact) throw new Refusal(404, 'Contact not found.');
  if (contact.family_user_id) return contact.family_user_id;
  // Ohne Hash kein Gast. Kommt hier nur an, wenn der Kontakt bei der
  // Vorabfrage schon verknuepft war und es jetzt nicht mehr ist - ohne await
  // dazwischen unmoeglich, also ein Programmierfehler, kein Nutzerfehler.
  if (!passwordHash) throw new Error('userFromContact: contact lost its user without a yield.');
  // Ab hier wird der Kontakt verknuepft, seine Adressen werden die eines Kontos.
  // Traegt eine davon schon ein anderes Konto, legt ein Mitglied den Gast nicht
  // an (GHSA-6pmj-w42g-g6qv); ein Admin darf es.
  if (checkEmails) {
    const secondary = database.prepare('SELECT value FROM contact_emails WHERE contact_id = ?')
      .all(contact.id).map((r: any) => r.value);
    if (emailsTakenByOtherAccounts(database, { after: [contact.email, ...secondary] }).length) {
      throw new Refusal(409, EMAIL_IN_USE_MESSAGE, 'email_in_use');
    }
  }
  const created = database.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
    VALUES (?, ?, ?, ?, 'member', 'other')
  `).run(uniqueUsername(contact.name), contact.name, passwordHash, randomAvatarColor());
  database.prepare('UPDATE contacts SET family_user_id = ? WHERE id = ?').run(created.lastInsertRowid, contact.id);
  database.prepare('INSERT OR IGNORE INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)')
    .run(created.lastInsertRowid, groupId, actorId);
  activity(groupId, actorId, 'guest_created', 'member', created.lastInsertRowid, { display_name: contact.name });
  if (contact.birthday) {
    syncGuestArtifacts(database, created.lastInsertRowid, {
      displayName: contact.name,
      phone: contact.phone,
      email: contact.email,
      birthDate: contact.birthday,
      // Kennt der Kontakt nur Tag und Monat, gilt das auch fuer den Geburtstag (#2095).
      birthYearUnknown: contact.birthday_year_unknown === 1,
      actorUserId: actorId,
    });
  }
  return created.lastInsertRowid;
}

export function syncGuestArtifacts(database: ReturnType<typeof db.get>, userId: number, { displayName, phone, email, birthDate, birthYearUnknown = false, actorUserId }: { displayName: string | null, phone: string | null, email: string | null, birthDate: string | null, birthYearUnknown?: boolean, actorUserId: number }) {
  const contact = database.prepare('SELECT id, name FROM contacts WHERE family_user_id = ?').get(userId);
  if (contact) {
    database.prepare(`
      UPDATE contacts SET name = ?, category = COALESCE(category, 'misc'), phone = ?, email = ?
      WHERE id = ?
    `).run(displayName, phone || null, email || null, contact.id);

    // Namensteile eines gespiegelten Gast-Kontakts veralten mit dem Anzeigenamen
    // (#535, wie in server/auth.js#syncFamilyMemberArtifacts).
    if (contact.name !== displayName) {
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
    `).run(displayName, phone || null, email || null, userId);
  }

  if (!birthDate) return;
  const existing = database.prepare('SELECT * FROM birthdays WHERE family_user_id = ?').get(userId);
  let birthday;
  if (existing) {
    database.prepare(`
      UPDATE birthdays
      SET name = ?, birth_date = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE id = ?
    `).run(displayName, birthDate, existing.id);
    // "Jahr unbekannt" (#2095) folgt dem Datum: ein anderes Datum mit Jahr nimmt
    // die Marke ab, dasselbe zurueckgeschickte Platzhalterdatum laesst sie stehen.
    if (birthYearUnknown) {
      database.prepare('UPDATE birthdays SET year_unknown = 1 WHERE id = ?').run(existing.id);
    } else if (existing.year_unknown === 1 && birthDate !== existing.birth_date) {
      database.prepare('UPDATE birthdays SET year_unknown = 0 WHERE id = ?').run(existing.id);
    }
    birthday = database.prepare('SELECT * FROM birthdays WHERE id = ?').get(existing.id);
  } else {
    const created = database.prepare(`
      INSERT INTO birthdays (name, birth_date, created_by, family_user_id)
      VALUES (?, ?, ?, ?)
    `).run(displayName, birthDate, actorUserId, userId);
    if (birthYearUnknown) {
      database.prepare('UPDATE birthdays SET year_unknown = 1 WHERE id = ?').run(created.lastInsertRowid);
    }
    birthday = database.prepare('SELECT * FROM birthdays WHERE id = ?').get(created.lastInsertRowid);
  }
  syncBirthdayArtifacts(database, birthday);
}

export function loadExpense(expenseId: number, req: any) {
  // Die Mitgliedschaft allein reicht als Zugang nicht: ein Gast kann zusätzlich
  // in fremden Gruppen stehen. Ohne diesen Filter erreicht er deren Ausgaben
  // per ID - lesend, kommentierend und als deren Ersteller auch schreibend.
  const guest = splitGuestScope(req);
  const expense = db.get().prepare(`
    SELECT e.*, u.display_name AS payer_name, g.name AS group_name
    FROM expenses e
    JOIN expense_groups g ON g.id = e.group_id
    JOIN expense_group_members gm ON gm.group_id = e.group_id AND gm.user_id = @userId
    LEFT JOIN users u ON u.id = e.payer_id
    WHERE e.id = @expenseId AND e.status = 'active'
      AND (@isGuest = 0 OR e.group_id = @restrictedGroupId)
  `).get({
    expenseId,
    userId: userId(req),
    restrictedGroupId: guest?.groupId ?? null,
    isGuest: guest ? 1 : 0,
  });
  // Der Admin-Bypass gilt nicht für Gastkonten - sonst hinge das Confinement an
  // der Annahme, dass ein Gast nie die Admin-Rolle trägt.
  if (!expense && (!isAdminRequest(req) || guest)) return null;
  if (!expense) {
    return db.get().prepare(`
      SELECT e.*, u.display_name AS payer_name, g.name AS group_name
      FROM expenses e
      JOIN expense_groups g ON g.id = e.group_id
      LEFT JOIN users u ON u.id = e.payer_id
      WHERE e.id = ? AND e.status = 'active'
    `).get(expenseId);
  }
  return expense;
}

// Belege einer Ausgabe: Tabellen-Adresse für den geteilten Verknüpfungs-Service.
export const EXPENSE_ATTACHMENTS = { table: 'expense_attachments', ownerColumn: 'expense_id', extraColumns: ['kind'] };

function serializeSplit(row: any) {
  const amountMinor = storedMinor(row.amount_minor);
  return { ...row, amount_minor: amountMinor, amount: minorToDecimal(amountMinor, row.currency) };
}

export function serializeExpense(expense: any, prefetched: any, viewer: any) {
  const splits = prefetched
    ? (prefetched.splits.get(expense.id) || [])
    : db.get().prepare(`
        SELECT s.user_id, s.amount_minor, s.currency, u.display_name
        FROM expense_splits s
        LEFT JOIN users u ON u.id = s.user_id
        WHERE s.expense_id = ?
        ORDER BY ${memberOrderSql('u')}
      `).all(expense.id).map(serializeSplit);
  // Belege laufen über die Sichtbarkeit des Dokumente-Moduls (#583): ein privat
  // abgelegter Beleg bleibt privat, auch wenn die Ausgabe der ganzen Gruppe
  // gehört. Vorher lieferte der Join den Namen an jedes Gruppenmitglied aus.
  const attachments = prefetched
    ? documentLinksOf(prefetched.attachments, expense.id, viewer)
    : documentLinksFor(db.get(), { ...EXPENSE_ATTACHMENTS, ownerId: expense.id, viewer });
  // `converted_amount` in der Genauigkeit von `converted_currency`, nicht von
  // `currency` (decorateMoney liest nur `currency`): aus 1500 JPY wurde sonst
  // "15.00", und der Bearbeiten-Dialog, der diesen Text zurueckschickt (#2810),
  // bekam 400 "too many decimal places for JPY".
  return {
    ...decorateMoney(expense),
    converted_amount: minorToDecimal(expense.converted_amount_minor, expense.converted_currency ?? expense.currency),
    splits,
    attachments,
  };
}

/**
 * Serialize a list of expenses, batch-loading splits and attachments for all
 * rows in 2 queries total (WHERE expense_id IN (...)) instead of 2 per row.
 * Kills the N+1 in the list endpoints (was up to ~201 queries for 100 rows).
 */
export function serializeExpenseList(expenses: any[], viewer: any) {
  if (!expenses.length) return [];
  const ids = expenses.map((e: any) => e.id);
  const idList = sqlInList(ids);

  const splits = new Map();
  for (const row of db.get().prepare(`
    SELECT s.expense_id, s.user_id, s.amount_minor, s.currency, u.display_name
    FROM expense_splits s
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.expense_id IN (${idList.sql})
    ORDER BY ${memberOrderSql('u')}
  `).all(idList.param)) {
    const { expense_id, ...rest } = row;
    if (!splits.has(expense_id)) splits.set(expense_id, []);
    splits.get(expense_id).push(serializeSplit(rest));
  }

  const attachments = loadDocumentLinks(db.get(), { ...EXPENSE_ATTACHMENTS, ownerIds: ids, viewer });

  const prefetched = { splits, attachments };
  return expenses.map((expense: any) => serializeExpense(expense, prefetched, viewer));
}

/**
 * Eine Zahlung, wie sie dieser Anfrage gezeigt wird. Der Zahlungsnachweis ist
 * ein Dokument: seine ID geht nur an, wer das Dokumente-Modul lesen darf und
 * das Dokument sieht (#1358) - storniert etwa ein Gruppenverwalter die Zahlung
 * eines anderen, nannte die Antwort sonst die ID eines fremden privaten
 * Dokuments.
 */
export function settlementForViewer(row: any, req: any) {
  const { budget_entry_snapshot: _snap, budget_entry_id: rawEntryId, ...rest } = row;
  let visibleEntryId: number | null | undefined;
  if (rawEntryId != null && !isSplitGuest(req)) {
    const database = db.get();
    const mode = resolveBudgetMode(database);
    if (mode !== 'personal') {
      visibleEntryId = rawEntryId;
    } else {
      const me = userId(req);
      const entry = database.prepare('SELECT owner_id, created_by, visibility FROM budget_entries WHERE id = ?').get(rawEntryId);
      const visible = Boolean(database.prepare(
        `SELECT 1 FROM budget_entries e WHERE e.id = ? AND ${visibleWhere('budget', 'e', '?', { mode })}`,
      ).get(rawEntryId, me));
      if (entry && (visible || canEditEntry(entry, { id: me }))) {
        visibleEntryId = rawEntryId;
      }
    }
  }
  return {
    ...decorateMoney(rest),
    ...(visibleEntryId !== undefined ? { budget_entry_id: visibleEntryId } : {}),
    proof_document_id: documentRefForViewer(db.get(), row.proof_document_id, documentViewer(req)),
  };
}

export function replaceExpenseSplits(database: ReturnType<typeof db.get>, expense: any, splits: any[]) {
  database.prepare('DELETE FROM expense_splits WHERE expense_id = ?').run(expense.id);
  database.prepare('DELETE FROM expense_ledger_entries WHERE source_type IN (?, ?) AND source_id = ?').run('expense', 'expense_reversal', expense.id);
  const insertSplit = database.prepare('INSERT INTO expense_splits (expense_id, user_id, amount_minor, currency) VALUES (?, ?, ?, ?)');
  for (const split of splits) insertSplit.run(expense.id, split.user_id, split.amount_minor, split.currency);
  insertExpenseLedger(database, expense, splits);
}

/**
 * The fields of an expense (and of a series, through parseRecurringBody).
 * `currency`, `converted_currency` and `category` come from a request whose
 * schema allows only values of their lists (#2810): left out (or `category:
 * null` on PUT /expenses, which keeps the stored one) means the default.
 * `split_method` keeps its fallback: PUT /recurring/:id hands in the STORED
 * method of the series, and `recurring_expenses.split_method` has no CHECK.
 * The fallbacks for a LEFT-OUT field serve POST /groups/:id/expenses and the
 * series only: PUT /expenses/:id requires `description`, `currency`,
 * `converted_amount`, `converted_currency`, `split_method` and `expense_date`
 * (full representation, #2810), so none of them reaches it there; an
 * explicit `null` or `""` keeps its documented meaning (no note, the amount,
 * today).
 */
export function parseExpenseBody(body: Record<string, any>, fallbackCurrency: string) {
  const currency = body.currency ?? fallbackCurrency;
  const convertedCurrency = body.converted_currency ?? currency;
  const amountMinor = parseMoneyToMinor(body.amount, currency);
  const convertedAmountMinor = body.converted_amount
    ? parseMoneyToMinor(body.converted_amount, convertedCurrency, 'converted_amount')
    : amountMinor;
  const method = SPLIT_METHODS.includes(body.split_method) ? body.split_method : 'equal';
  const category = body.category ?? 'general';
  const vTitle = str(body.title, 'Title', { max: MAX_TITLE });
  const vDescription = str(body.description, 'Description', { max: MAX_TEXT, required: false });
  const vDate = validateDate(body.expense_date, 'Expense date');
  const errors = collectErrors([vTitle, vDescription, vDate]);
  if (errors.length) throw new Refusal(400, errors.join(' '));
  return {
    title: vTitle.value,
    description: vDescription.value,
    amountMinor,
    currency,
    convertedAmountMinor,
    convertedCurrency,
    method,
    category,
    expenseDate: vDate.value || todayKey(db.get()),
  };
}

// Standard-Aufteilung einer Gruppe (#517): validiert Methode + optionale
// pro-Mitglied-Werte, mit denen neue Ausgaben vorbelegt werden. Nur
// percentage/shares tragen eine Config; Einträge für Nicht-Mitglieder oder mit
// ungültigem Format werden verworfen. Bewusst KEINE 100%-Pflicht - das ist eine
// Vorbelegung, die finale Validierung passiert pro Ausgabe in buildSplits, und so
// bleibt die Config robust, wenn sich der Mitgliederkreis später ändert.
// Methode und Liste kommen aus einem Rumpf, den das Schema geprueft hat
// (#2810): die Methode ist ein Wert aus SPLIT_METHODS oder fehlt, die Config
// eine Liste von Objekten oder null.
export function normalizeSplitDefaults(body: Record<string, any>, groupId: number, fallbackMethod = 'equal') {
  const method = body.default_split_method ?? fallbackMethod;
  if (method !== 'percentage' && method !== 'shares') return { method, config: null };
  const members = new Set(
    db.get().prepare('SELECT user_id FROM expense_group_members WHERE group_id = ?').all(groupId).map((r: any) => Number(r.user_id)),
  );
  const raw = body.default_split_config ?? [];
  const entries = [];
  const seen = new Set();
  for (const item of raw) {
    const uid = Number(item?.user_id);
    if (!members.has(uid) || seen.has(uid)) continue;
    if (method === 'percentage') {
      const pct = String(item?.percentage ?? '').trim();
      if (!/^\d+(\.\d{1,2})?$/.test(pct) || Number(pct) < 0 || Number(pct) > 100) continue;
      entries.push({ user_id: uid, percentage: pct });
    } else {
      const shares = Number(item?.shares);
      if (!Number.isInteger(shares) || shares <= 0) continue;
      entries.push({ user_id: uid, shares });
    }
    seen.add(uid);
  }
  return { method, config: entries.length ? JSON.stringify(entries) : null };
}

/**
 * Eine Ausgabe anlegen: alle Pruefungen und Schreibvorgaenge von
 * POST /groups/:id/expenses, fuer diese Route und fuer die Uebergabe beim
 * Anlegen einer Buchung (POST /budget mit `split`, #2592). Synchron, in der
 * Transaktion des Aufrufers: jede Abweisung wirft (Refusal, SplitInputError,
 * Dokument-Verknuepfung) und rollt alles mit ihr zurueck.
 * @returns die id der neuen Ausgabe
 */
export function createExpense(req: any, groupId: number, body: Record<string, any>): number {
  const group = requireGroupAccess(groupId, req);
  if (!group) throw new MembershipRefusal(404, 'Group not found.');
  const archived = archivedRefusal(groupId);
  if (archived) throw archived;
  const parsed = parseExpenseBody(body, group.default_currency);
  const budgetCategory = parseBudgetCategory(body.budget_category);
  const budgetSubcategory = parseBudgetSubcategory(body.budget_subcategory, budgetCategory);
  const payerId = Number(body.payer_id || userId(req));
  // Eine Liste oder nichts (Schema, #2810).
  const participants = body.participants ?? [payerId];
  const refusal = membershipRefusal(db.get(), groupId, payerId, participants);
  if (refusal) throw new MembershipRefusal(400, refusal);
  const splits = buildSplits({
    method: parsed.method,
    amountMinor: parsed.convertedAmountMinor,
    currency: parsed.convertedCurrency,
    participants,
    splits: body.splits,
  });
  return withTx(db.get(), () => {
    const result = db.get().prepare(`
      INSERT INTO expenses
        (group_id, title, description, amount_minor, currency, converted_amount_minor, converted_currency, exchange_snapshot, payer_id, category, budget_category, budget_subcategory, split_method, expense_date, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(groupId, parsed.title, parsed.description, parsed.amountMinor, parsed.currency, parsed.convertedAmountMinor, parsed.convertedCurrency, storedSnapshot(body.exchange_snapshot), payerId, parsed.category, budgetCategory, budgetSubcategory, parsed.method, parsed.expenseDate, userId(req));
    const expense = db.get().prepare('SELECT * FROM expenses WHERE id = ?').get(result.lastInsertRowid);
    replaceExpenseSplits(db.get(), expense, splits);
    // Belege (#583): nur sichtbare Dokumente, sonst liesse sich über geratene
    // IDs der Name eines fremden Dokuments auslesen.
    replaceDocumentLinks(db.get(), {
      ...EXPENSE_ATTACHMENTS,
      ownerId: expense.id,
      documentIds: body.attachment_document_ids,
      viewer: documentViewer(req),
      extraValues: { kind: 'receipt' },
    });
    activity(groupId, userId(req), 'expense_created', 'expense', expense.id, expenseSnapshot(parsed.title, parsed.amountMinor, parsed.currency));
    return Number(expense.id);
  });
}
