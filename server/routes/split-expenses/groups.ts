/**
 * Module: Split Expenses - groups
 * Purpose: GET /meta bis POST /groups/:id/guests (Gruppen, Mitglieder, Gaeste, Dashboard), registered by registerGroupRoutes on the one router in index.ts.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { hashPassword, normalizePassword } from '../../utils/password.js';
import { collectErrors, date as validateDate, id as validateId, str, MAX_TEXT, MAX_TITLE } from '../../api/formats.ts';
import { isAdminRequest, isScopedCredential, refuseScopedCredential, sendScopeRefused } from '../../middleware/require-admin.js';
import { assertGatesNow, RefusedNowError } from '../../middleware/gate-now.js';
import { contactNamer } from '../../services/contact-names.ts';
import { nextRunNotBefore } from '../../services/split-expenses-scheduler.js';
import { usableBookingSql } from '../../services/split-expenses.js';
import { CURRENCY_CODES } from '../../../public/shared/currency-codes.ts';
import {
  householdMemberSql, memberOrderOverColumnsSql, memberOrderSql, memberPositionSql, newNonMembers, staffMessage,
} from '../../services/household-members.js';
import { EMAIL_IN_USE_MESSAGE, emailsTakenByOtherAccounts } from '../../services/contact-identity.js';
import { todayKey } from '../../utils/timezone.js';
import { mayReadModule, mayWriteModule, requestAsOfNow } from '../../authorize/index.ts';
import { validateRequest } from '../../api/validate-request.ts';
import {
  CATEGORIES, FREQUENCIES, GROUP_ROLES, GROUP_TYPES, MAX_GUEST_EMAIL, MAX_GUEST_NAME, MAX_GUEST_PHONE, SPLIT_METHODS,
} from '../../services/split-expense-fields.js';
import { Refusal, activity, archivedRefusal, assertManagesGroup, canManageGroup, defaultCurrency, documentViewer, groupSelectWhere, isSplitGuest, normalizeLedgerRow, normalizeSplitDefaults, pathId, randomAvatarColor, randomGuestPasswordHash, refuseSplitGuest, requireGroupAccess, sendRefusal, serializeExpenseList, splitGuestScope, syncGuestArtifacts, uniqueUsername, userFromContact, userId } from './core.ts';

const CONTACT_WRITE_REFUSAL = { error: 'Write access to contacts is required to add a contact without an account.', code: 403, reason: 'cross_module_access' };

/**
 * The gates of the request and the group, asked again after the password hash
 * and in the transaction of the write (#2947): role, module right and membership
 * can change while it is computed. Returns the request as its account is now.
 */
function managesGroupNow(groupId: number, req: any) {
  const database = db.get();
  assertGatesNow(database, req);
  const now = requestAsOfNow(database, req);
  assertManagesGroup(groupId, now);
  return now as any;
}

export function registerGroupRoutes(router: any) {
  registerGroupCrudRoutes(router);
  registerGroupMemberRoutes(router);
  registerGroupGuestRoutes(router);
}

function registerGroupCrudRoutes(router: any) {
  router.get('/meta', validateRequest(), (_req: any, res: any) => {
    res.json({ data: { group_types: GROUP_TYPES, group_roles: GROUP_ROLES, split_methods: SPLIT_METHODS, categories: CATEGORIES, currencies: CURRENCY_CODES, frequencies: FREQUENCIES, default_currency: defaultCurrency() } });
  });

  router.get('/dashboard', validateRequest(), (req: any, res: any) => {
    const uid = userId(req);
    // Alle drei Abfragen tragen dasselbe Confinement: die Mitgliedschaft allein
    // reicht nicht, ein Gast kann zusätzlich in fremden Gruppen stehen. Der
    // Filter hängt am Gast-Status, nicht an der group_id - ein Gast ohne Gruppe
    // sieht nichts, nicht alles.
    const guest = splitGuestScope(req);
    const restrictedGroupId = guest?.groupId ?? null;
    const isGuest = guest ? 1 : 0;
    const balances = db.get().prepare(`
    SELECT l.currency, l.user_id, u.display_name, TOTAL(l.amount_minor) AS net_minor
    FROM expense_ledger_entries l
    JOIN expense_group_members gm ON gm.group_id = l.group_id AND gm.user_id = @uid
    JOIN expense_groups g ON g.id = l.group_id AND g.status = 'active'
    LEFT JOIN users u ON u.id = l.user_id
    WHERE (@isGuest = 0 OR l.group_id = @restrictedGroupId)
      AND ${usableBookingSql('l')}
    GROUP BY l.currency, l.user_id
  `).all({ uid, restrictedGroupId, isGuest });
    const mine = balances.filter((row: any) => row.user_id === uid);
    const totalOwed = mine.filter((row: any) => row.net_minor > 0).map((row: any) => normalizeLedgerRow({ ...row, amount_minor: row.net_minor }));
    const totalOwing = mine.filter((row: any) => row.net_minor < 0).map((row: any) => normalizeLedgerRow({ ...row, amount_minor: -row.net_minor }));
    const groupWhere = guest
      ? "visible.user_id = @userId AND g.status = 'active' AND g.id = @restrictedGroupId"
      : "visible.user_id = @userId AND g.status = 'active'";
    // groupId === null (gelöschte Gruppe) trifft über `g.id = NULL` keine Zeile.
    const groups = db.get().prepare(`${groupSelectWhere(groupWhere)} ORDER BY g.updated_at DESC LIMIT 6`)
      .all({ userId: uid, restrictedGroupId });
    const recent = db.get().prepare(`
    SELECT e.*, g.name AS group_name, u.display_name AS payer_name
    FROM expenses e
    JOIN expense_groups g ON g.id = e.group_id
    JOIN expense_group_members gm ON gm.group_id = g.id AND gm.user_id = @uid
    LEFT JOIN users u ON u.id = e.payer_id
    WHERE e.status = 'active'
      AND (@isGuest = 0 OR e.group_id = @restrictedGroupId)
    ORDER BY e.expense_date DESC, e.created_at DESC
    LIMIT 8
  `).all({ uid, restrictedGroupId, isGuest });
    const recentSerialized = serializeExpenseList(recent, documentViewer(req));
    res.json({ data: { total_owed: totalOwed, total_owing: totalOwing, groups, recent_expenses: recentSerialized } });
  });

  router.get('/groups', validateRequest(), (req: any, res: any) => {
    const status = req.query.status ?? 'active';
    const query = String(req.query.q || '').trim();
    const guest = splitGuestScope(req);
    const rows = db.get().prepare(`
    ${groupSelectWhere(`visible.user_id = @userId AND g.status = @status AND (@query = '' OR g.name LIKE '%' || @query || '%')${guest ? ' AND g.id = @restrictedGroupId' : ''}`)}
    ORDER BY g.updated_at DESC
  `).all({ userId: userId(req), status, query, restrictedGroupId: guest?.groupId ?? null });
    res.json({ data: rows });
  });

  router.post('/groups', refuseSplitGuest, validateRequest(), (req: any, res: any) => {
    const vName = str(req.body.name, 'Name', { max: MAX_TITLE });
    const vDescription = str(req.body.description, 'Description', { max: MAX_TEXT, required: false });
    const errors = collectErrors([vName, vDescription]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    // Art, Waehrung und Methode sind Werte ihrer Listen oder fehlen (Schema,
    // #2810); fehlen heisst Standard.
    const type = req.body.type ?? 'general';
    const currency = req.body.default_currency ?? defaultCurrency();
    // Beim Anlegen existiert nur der Owner als Mitglied - eine pro-Mitglied-Config
    // ist hier noch nicht sinnvoll (das Frontend bietet den Editor erst im
    // Bearbeiten-Dialog). Nur die Methode wird direkt übernommen.
    const defaultMethod = req.body.default_split_method ?? 'equal';
    // Wer anlegt, wird Owner der Gruppe - dieselbe Regel wie beim Hinzufuegen
    // (#1207): ein angemeldetes Konto, das weder Haushaltsmitglied noch Gast
    // ist, bekommt keine neue Mitgliedschaft.
    const staff = newNonMembers(db.get(), [userId(req)], { guestsAllowed: true });
    if (staff.length) return res.status(400).json({ error: staffMessage(staff), code: 400 });
    const result = withTx(db.get(), () => {
      const created = db.get().prepare(`
      INSERT INTO expense_groups (name, description, type, default_currency, default_split_method, created_by)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(vName.value, vDescription.value, type, currency, defaultMethod, userId(req));
      db.get().prepare('INSERT INTO expense_group_members (group_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)')
        .run(created.lastInsertRowid, userId(req), 'owner', userId(req));
      activity(created.lastInsertRowid, userId(req), 'group_created', 'group', created.lastInsertRowid, { name: vName.value });
      return created.lastInsertRowid;
    });
    const row = db.get().prepare(`${groupSelectWhere('g.id = @id AND visible.user_id = @userId')}`).get({ id: result, userId: userId(req) });
    res.status(201).json({ data: row });
  });

  router.patch('/groups/:id', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    if (!requireGroupAccess(id, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    if (!canManageGroup(id, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    const archived = archivedRefusal(id);
    if (archived) return sendRefusal(res, archived);
    const vName = req.body.name !== undefined ? str(req.body.name, 'Name', { max: MAX_TITLE }) : { value: undefined, error: null };
    const vDescription = req.body.description !== undefined ? str(req.body.description, 'Description', { max: MAX_TEXT, required: false }) : { value: undefined, error: null };
    const errors = collectErrors([vName, vDescription]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    const current = db.get().prepare('SELECT * FROM expense_groups WHERE id = ?').get(id);
    const type = req.body.type ?? current.type;
    const currency = req.body.default_currency ?? current.default_currency;
    // Standard-Aufteilung nur anfassen, wenn der Client sie mitschickt (#517).
    let defaultMethod = current.default_split_method;
    let defaultConfig = current.default_split_config;
    if (req.body.default_split_method !== undefined || req.body.default_split_config !== undefined) {
      const norm = normalizeSplitDefaults(req.body, id, current.default_split_method);
      defaultMethod = norm.method;
      defaultConfig = norm.config;
    }
    db.get().prepare(`
    UPDATE expense_groups SET name = ?, description = ?, type = ?, default_currency = ?, default_split_method = ?, default_split_config = ? WHERE id = ?
  `).run(vName.value ?? current.name, vDescription.value !== undefined ? vDescription.value : current.description, type, currency, defaultMethod, defaultConfig, id);
    activity(id, userId(req), 'group_updated', 'group', id);
    const row = db.get().prepare(`${groupSelectWhere('g.id = @id AND visible.user_id = @userId')}`).get({ id, userId: userId(req) });
    res.json({ data: row });
  });

  router.post('/groups/:id/archive', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    if (!requireGroupAccess(id, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    if (!canManageGroup(id, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    db.get().prepare("UPDATE expense_groups SET status = 'archived', archived_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(id);
    activity(id, userId(req), 'group_archived', 'group', id);
    res.json({ data: { ok: true } });
  });

  // Gegenstück zu /archive (#574): ohne diese Route wäre Archivieren eine
  // Einbahnstraße - archivierte Gruppen sind über ?status=archived sichtbar,
  // aber ohne Weg zurück in die aktive Liste.
  router.post('/groups/:id/unarchive', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    if (!requireGroupAccess(id, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    if (!canManageGroup(id, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    // Die Serien der Gruppe ruecken in derselben Transaktion hinter die Luecke
    // (wie Fortsetzen mit `missed: "skip"`): der Lauf hat waehrend der Archivzeit
    // nichts gebucht, und ohne das buchte er je Stunde einen Termin der Luecke
    // nach. Pausierte Serien bleiben, wie sie sind - Fortsetzen entscheidet.
    withTx(db.get(), () => {
      const database = db.get();
      const restored = database.prepare("UPDATE expense_groups SET status = 'active', archived_at = NULL WHERE id = ? AND status = 'archived'").run(id);
      if (restored.changes !== 1) {
        // Schon aktiv: wie vor #1747 nur der Aktivitaetseintrag, Serien bleiben.
        activity(id, userId(req), 'group_unarchived', 'group', id);
        return;
      }
      const today = todayKey(database);
      let total = 0;
      const advance = database.prepare('UPDATE recurring_expenses SET next_run_date = ? WHERE id = ?');
      for (const series of database.prepare('SELECT id, next_run_date, frequency, anchor_day FROM recurring_expenses WHERE group_id = ? AND paused_at IS NULL').all(id)) {
        const next = nextRunNotBefore(series.next_run_date, series.frequency, today, series.anchor_day);
        if (next.date !== series.next_run_date) advance.run(next.date, series.id);
        total += next.skipped;
      }
      activity(id, userId(req), 'group_unarchived', 'group', id, total ? { skipped: total } : {});
    });
    res.json({ data: { ok: true } });
  });

  router.delete('/groups/:id', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    if (!requireGroupAccess(id, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    if (!canManageGroup(id, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    const usage = db.get().prepare(`
    SELECT
      (SELECT COUNT(*) FROM expenses WHERE group_id = ?) AS expenses,
      (SELECT COUNT(*) FROM settlements WHERE group_id = ?) AS settlements
  `).get(id, id);
    if ((usage.expenses || 0) > 0 || (usage.settlements || 0) > 0) {
      return res.status(409).json({ error: 'Groups with financial history must be archived instead of deleted.', code: 409 });
    }
    db.get().prepare('DELETE FROM expense_groups WHERE id = ?').run(id);
    res.json({ data: { ok: true } });
  });
}

function registerGroupMemberRoutes(router: any) {
  router.get('/groups/:id/members', validateRequest(), (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    const rows = db.get().prepare(`
    SELECT gm.group_id, gm.user_id, gm.role, gm.joined_at, u.display_name, u.username, u.avatar_color, u.avatar_data
    FROM expense_group_members gm
    JOIN users u ON u.id = gm.user_id
    WHERE gm.group_id = ?
    ORDER BY CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, ${memberOrderSql('u')}
  `).all(groupId);
    res.json({ data: rows });
  });

  router.get('/groups/:id/member-candidates', validateRequest(), (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    if (isSplitGuest(req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    // Haushaltsmitglieder, dazu die Gaeste DIESER Gruppe (#1207). Ein Gast
    // existiert fuer geteilte Ausgaben: er gehoert zu der Gruppe, fuer die er
    // angelegt wurde, und zu jeder, in der er schon Mitglied ist. Gaeste
    // anderer Gruppen bietet die Auswahl nicht an.
    // DAS UNION STEHT IN EINER UNTERABFRAGE, damit die Haushaltsreihenfolge
    // (#1644) darueber sortieren kann: direkt hinter einem UNION nimmt SQLite
    // nur Ergebnisspalten als Sortierbegriff, keinen Ausdruck wie
    // "sort_order IS NULL".
    const people = db.get().prepare(`
    SELECT * FROM (
    SELECT 'user' AS source, u.id AS user_id, NULL AS contact_id, u.display_name, u.username,
           u.avatar_color, u.family_role, c.phone, c.email, b.birth_date, b.year_unknown AS birth_year_unknown,
           CASE WHEN gm.user_id IS NULL THEN 0 ELSE 1 END AS in_group,
           gm.role AS group_role,
           ${memberPositionSql('u')} AS sort_order
    FROM users u
    LEFT JOIN contacts c ON c.family_user_id = u.id
    LEFT JOIN birthdays b ON b.family_user_id = u.id
    LEFT JOIN expense_group_members gm ON gm.group_id = @groupId AND gm.user_id = u.id
    WHERE ${householdMemberSql('u')}
    UNION ALL
    SELECT 'user' AS source, u.id AS user_id, NULL AS contact_id, u.display_name, u.username,
           u.avatar_color, u.family_role, c.phone, c.email, b.birth_date, b.year_unknown AS birth_year_unknown,
           CASE WHEN gm.user_id IS NULL THEN 0 ELSE 1 END AS in_group,
           gm.role AS group_role,
           ${memberPositionSql('u')} AS sort_order
    FROM split_expense_guest_users g
    JOIN users u ON u.id = g.user_id
    LEFT JOIN contacts c ON c.family_user_id = u.id
    LEFT JOIN birthdays b ON b.family_user_id = u.id
    LEFT JOIN expense_group_members gm ON gm.group_id = @groupId AND gm.user_id = u.id
    WHERE g.group_id = @groupId OR gm.user_id IS NOT NULL
    UNION ALL
    -- Wer schon Mitglied dieser Gruppe ist, ohne Haushaltsmitglied oder Gast
    -- zu sein (Hauspersonal aus der Zeit vor #1207): neu hinzufuegen laesst
    -- sich so jemand nicht mehr, aber der Editor muss die Mitgliedschaft
    -- zeigen, damit sie sich beenden laesst.
    SELECT 'user' AS source, u.id AS user_id, NULL AS contact_id, u.display_name, u.username,
           u.avatar_color, u.family_role, c.phone, c.email, b.birth_date, b.year_unknown AS birth_year_unknown,
           1 AS in_group,
           gm.role AS group_role,
           ${memberPositionSql('u')} AS sort_order
    FROM expense_group_members gm
    JOIN users u ON u.id = gm.user_id
    LEFT JOIN contacts c ON c.family_user_id = u.id
    LEFT JOIN birthdays b ON b.family_user_id = u.id
    WHERE gm.group_id = @groupId
      AND NOT (${householdMemberSql('u')})
      AND NOT EXISTS (SELECT 1 FROM split_expense_guest_users sg WHERE sg.user_id = u.id)
    )
    ORDER BY ${memberOrderOverColumnsSql({ position: 'sort_order', name: 'display_name', id: 'user_id' })}
  `).all({ groupId });
    // DIE FELDER FOLGEN DEM RECHT IHRER QUELLE. Der Pfad gehoert `budget`,
    // Telefon und E-Mail kommen aber aus `contacts`, das Geburtsdatum eines
    // Mitglieds aus den Geburtstagen (`calendar`). Ohne das jeweilige
    // Leserecht (Mitgliedsrecht UND Token-Scope) bleiben die Felder null. Freie
    // Kontakte bietet die Auswahl nur mit dem SCHREIBRECHT auf `contacts` an:
    // hinzufuegen verknuepft sie mit einem Konto (POST /groups/:id/members),
    // ohne das Recht endete die Wahl im 403. Die Route selbst bleibt offen:
    // die Auswahl braucht nur Name und ID der Haushaltsmitglieder.
    const readsContacts = mayReadModule(req, 'contacts');
    const readsBirthdays = mayReadModule(req, 'calendar');
    const visiblePeople = people.map((row: any) => ({
      ...row,
      phone: readsContacts ? row.phone : null,
      email: readsContacts ? row.email : null,
      birth_date: readsBirthdays ? row.birth_date : null,
      // Nur Tag und Monat bekannt (#2095): birth_date traegt dann 2000.
      birth_year_unknown: readsBirthdays && row.birth_year_unknown === 1,
    }));
    const names = contactNamer(db.get());
    const contacts = mayWriteModule(req, 'contacts') ? db.get().prepare(`
    SELECT 'contact' AS source, NULL AS user_id, c.id AS contact_id, c.name AS display_name,
           NULL AS username, '#2563EB' AS avatar_color, 'other' AS family_role,
           c.phone, c.email, c.birthday AS birth_date, c.birthday_year_unknown AS birth_year_unknown,
           0 AS in_group, NULL AS group_role,
           c.first_name, c.middle_name, c.last_name, c.name_order
    FROM contacts c
    WHERE c.family_user_id IS NULL
    ORDER BY c.name COLLATE NOCASE ASC
  `).all().map(({ first_name, middle_name, last_name, name_order, ...row }: any) => ({
      ...row,
      display_name: names.shown({ name: row.display_name, first_name, middle_name, last_name, name_order }),
      birth_year_unknown: row.birth_year_unknown === 1,
    })) : [];
    res.json({ data: [...visiblePeople, ...names.sorted(contacts, 'display_name')] });
  });

  router.post('/groups/:id/members', validateRequest(), async (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    if (!canManageGroup(groupId, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    // Vorab, vor Body-Pruefung und Hash; die Pruefung in der Transaktion bleibt.
    const archivedEarly = archivedRefusal(groupId);
    if (archivedEarly) return sendRefusal(res, archivedEarly);
    const vUserId = req.body.user_id ? validateId(req.body.user_id, 'user_id') : { value: null, error: null };
    const vContactId = req.body.contact_id ? validateId(req.body.contact_id, 'contact_id') : { value: null, error: null };
    if (vUserId.error || vContactId.error) return res.status(400).json({ error: vUserId.error || vContactId.error, code: 400 });
    if (!vUserId.value && !vContactId.value) return res.status(400).json({ error: 'user_id or contact_id is required.', code: 400 });
    // Ein Wert aus GROUP_ROLES oder nichts (Schema, #2810); `owner` vergibt nur das Anlegen.
    const role = req.body.role === undefined || req.body.role === 'owner' ? 'guest' : req.body.role;
    // Ein Kontakt ist Quelldatum aus `contacts`: ohne dessen Leserecht (beide
    // Achsen) dieselbe Antwort wie fuer eine unbekannte ID, und die Route
    // schreibt nichts - der Gast truege Name, Telefon und E-Mail des Kontakts.
    // Ein schon verknuepfter Kontakt wird nur gelesen; ein freier wird
    // BESCHRIEBEN (weiter unten, `mayWriteModule`).
    if (vContactId.value && !mayReadModule(req, 'contacts')) {
      return res.status(404).json({ error: 'Contact not found.', code: 404 });
    }

    // KEIN YIELD ZWISCHEN LESEN UND SCHREIBEN. Der Passwort-Hash eines neuen
    // Gastes ist der einzige asynchrone Schritt und laeuft deshalb ZUERST. Die
    // Vorabfrage spart ihn nur, wenn der Kontakt fehlt oder schon einen Nutzer
    // hat. Alles, worauf danach geschrieben wird - Gruppe, Verwalterrecht,
    // Kontakt, Mitgliedschaft -, liest die Transaktion neu: eine Gruppe, die
    // waehrend des Hashes verschwand, hinterlaesst sonst einen Gast ohne
    // Gruppe, und zwei gleichzeitige Anfragen legen zwei Gaeste an.
    let passwordHash = null;
    if (vContactId.value) {
      const known = db.get().prepare('SELECT family_user_id FROM contacts WHERE id = ?').get(vContactId.value);
      if (!known) return res.status(404).json({ error: 'Contact not found.', code: 404 });
      if (!known.family_user_id) {
        // Ein neues Konto ueberlebt das Token: nicht mit einem eingeschraenkten.
        if (isScopedCredential(req)) return sendScopeRefused(res);
        // Ein freier Kontakt bekommt ein Konto: `userFromContact()` setzt
        // `family_user_id` und schreibt Name, Telefon und E-Mail ueber
        // `syncGuestArtifacts()`; ab da spiegelt das Konto den Kontakt. Das
        // ist ein Schreibvorgang in `contacts` und braucht dessen Schreibrecht
        // (beide Achsen) - vor dem Hash, damit nichts angefangen wird.
        if (!mayWriteModule(req, 'contacts')) {
          return res.status(403).json(CONTACT_WRITE_REFUSAL);
        }
        passwordHash = await randomGuestPasswordHash();
      }
    }

    let added;
    try {
      added = withTx(db.get(), () => {
        const now = managesGroupNow(groupId, req);
        // The contact right as well: a free contact is written to.
        if (passwordHash && !mayWriteModule(now, 'contacts')) throw new Refusal(403, CONTACT_WRITE_REFUSAL.error, CONTACT_WRITE_REFUSAL.reason);
        const uid = vContactId.value
          ? userFromContact(db.get(), vContactId.value, userId(req), groupId, passwordHash, {
            checkEmails: !isAdminRequest(now),
          })
          : vUserId.value;
        const exists = db.get().prepare('SELECT 1 FROM users WHERE id = ?').get(uid);
        if (!exists) throw new Refusal(404, 'User not found.');
        // Mitglieder und Gaeste, aber kein Hauspersonal (#1207). Eine bestehende
        // Mitgliedschaft bleibt gueltig und laesst sich weiter aendern.
        const already = db.get().prepare('SELECT role FROM expense_group_members WHERE group_id = ? AND user_id = ?').get(groupId, uid);
        // Only creating a group makes an owner, so nothing here may unmake one.
        const granted = already?.role === 'owner' ? 'owner' : role;
        const staff = newNonMembers(db.get(), [uid], { stored: already ? [uid] : [], guestsAllowed: true });
        if (staff.length) throw new Refusal(400, staffMessage(staff));
        db.get().prepare(`
        INSERT INTO expense_group_members (group_id, user_id, role, invited_by)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(group_id, user_id) DO UPDATE SET role = excluded.role
      `).run(groupId, uid, granted, userId(req));
        activity(groupId, userId(req), 'member_added', 'member', uid, { role: granted });
        return { uid, role: granted };
      });
    } catch (err) {
      if (err instanceof RefusedNowError) return err.respond(res);
      if (err instanceof Refusal) return sendRefusal(res, err);
      throw err;
    }
    res.status(201).json({ data: { group_id: groupId, user_id: added.uid, role: added.role } });
  });

  router.delete('/groups/:id/members/:userId', validateRequest(), (req: any, res: any) => {
    const groupId = pathId(req);
    const memberUserId = pathId(req, 'userId');
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    if (!canManageGroup(groupId, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    const archived = archivedRefusal(groupId);
    if (archived) return sendRefusal(res, archived);
    const target = db.get().prepare('SELECT role FROM expense_group_members WHERE group_id = ? AND user_id = ?').get(groupId, memberUserId);
    if (!target) return res.status(404).json({ error: 'Member not found.', code: 404 });
    if (target.role === 'owner') return res.status(400).json({ error: 'Group owner cannot be removed.', code: 400 });
    db.get().prepare('DELETE FROM expense_group_members WHERE group_id = ? AND user_id = ?').run(groupId, memberUserId);
    activity(groupId, userId(req), 'member_removed', 'member', memberUserId);
    res.json({ data: { ok: true } });
  });
}

function registerGroupGuestRoutes(router: any) {
  router.post('/groups/:id/guests', refuseScopedCredential, validateRequest(), async (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    if (!canManageGroup(groupId, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    // Vorab, vor Body-Pruefung und Hash; die Pruefung in der Transaktion bleibt.
    const archivedEarly = archivedRefusal(groupId);
    if (archivedEarly) return sendRefusal(res, archivedEarly);

    const vDisplayName = str(req.body.display_name, 'Display name', { max: MAX_GUEST_NAME });
    const vPhone = str(req.body.phone, 'Phone', { max: MAX_GUEST_PHONE, required: false });
    const vEmail = str(req.body.email, 'Email', { max: MAX_GUEST_EMAIL, required: false });
    const vBirthDate = validateDate(req.body.birth_date, 'Birth date');
    const errors = collectErrors([vDisplayName, vPhone, vEmail, vBirthDate]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    // `password` ist Pflicht und Text, `family_role` ein Wert aus FAMILY_ROLES
    // oder nichts (Schema, #2810). Die Laenge zaehlt die Route: nach
    // normalizePassword() und in UTF-16-Einheiten, nicht wie Ajv.
    const password = req.body.password;
    if (normalizePassword(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters long.', code: 400 });
    const familyRole = req.body.family_role ?? 'other';
    const requestedUsername = req.body.username && /^[a-zA-Z0-9._-]{3,64}$/.test(req.body.username)
      ? String(req.body.username)
      : null;

    // KEIN YIELD ZWISCHEN LESEN UND SCHREIBEN (wie POST /members): erst der
    // Hash, dann in EINER synchronen Transaktion Gruppe und Verwalterrecht neu
    // pruefen, den Benutzernamen pruefen bzw. vergeben und anlegen. Stand die
    // Namenspruefung vor dem Hash, endeten zwei gleichzeitige Anfragen mit
    // demselben Namen im 500 statt im 409, und eine waehrend des Hashes
    // geloeschte Gruppe liess einen Gast ohne Gruppe zurueck.
    const hash = await hashPassword(password);

    let createdUserId;
    try {
      createdUserId = withTx(db.get(), () => {
        const now = managesGroupNow(groupId, req);
        const username = requestedUsername ?? uniqueUsername(vDisplayName.value);
        const exists = db.get().prepare('SELECT 1 FROM users WHERE username = ?').get(username);
        if (exists) throw new Refusal(409, 'Username is already taken.');
        // Die Adresse des Gastes steht an einem verknuepften Kontakt. Traegt sie
        // schon ein anderes Konto, legt ein Mitglied den Gast nicht an
        // (GHSA-6pmj-w42g-g6qv); ein Admin darf es.
        if (!isAdminRequest(now) && emailsTakenByOtherAccounts(db.get(), { after: [vEmail.value] }).length) {
          throw new Refusal(409, EMAIL_IN_USE_MESSAGE, 'email_in_use');
        }
        const created = db.get().prepare(`
        INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
        VALUES (?, ?, ?, ?, 'member', ?)
      `).run(username, vDisplayName.value, hash, randomAvatarColor(), familyRole);
        syncGuestArtifacts(db.get(), created.lastInsertRowid, {
          displayName: vDisplayName.value,
          phone: vPhone.value,
          email: vEmail.value,
          birthDate: vBirthDate.value,
          actorUserId: userId(req),
        });
        db.get().prepare('INSERT INTO expense_group_members (group_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)')
          .run(groupId, created.lastInsertRowid, 'guest', userId(req));
        db.get().prepare('INSERT OR IGNORE INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)')
          .run(created.lastInsertRowid, groupId, userId(req));
        activity(groupId, userId(req), 'guest_created', 'member', created.lastInsertRowid, { display_name: vDisplayName.value });
        return created.lastInsertRowid;
      });
    } catch (err) {
      if (err instanceof RefusedNowError) return err.respond(res);
      if (err instanceof Refusal) return sendRefusal(res, err);
      throw err;
    }

    const user = db.get().prepare(`
    SELECT u.id, u.username, u.display_name, u.avatar_color, u.avatar_data, u.family_role,
           c.phone, c.email, b.birth_date, u.created_at
    FROM users u
    LEFT JOIN contacts c ON c.family_user_id = u.id
    LEFT JOIN birthdays b ON b.family_user_id = u.id
    WHERE u.id = ?
  `).get(createdUserId);
    res.status(201).json({ data: user });
  });
}
