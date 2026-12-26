/**
 * Module: Split Expenses - expenses
 * Purpose: Ausgaben, Kommentare, registered by registerExpenseRoutes on the one router in index.ts.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { str, MAX_TEXT } from '../../api/formats.ts';
import { replaceDocumentLinks, sendDocumentLinkRefusal } from '../../services/document-links.js';
import { sendDocumentDeletionConflict } from '../../services/document-deletion-lock.js';
import { buildSplits, membershipRefusal } from '../../services/split-expenses.js';
import { validateRequest } from '../../api/validate-request.ts';
import { EXPENSE_ATTACHMENTS, activity, archivedRefusal, documentViewer, expenseSnapshot, loadExpense, mayChangeGroupRecord, parseBudgetCategory, parseExpenseBody, pathId, replaceExpenseSplits, requireGroupAccess, sendRefusal, sendWriteFailure, serializeExpense, serializeExpenseList, storedSnapshot, userId } from './core.ts';

/**
 * Cursor der Ausgabenliste (#2108): die Sortierschluessel der letzten Zeile
 * (`expense_date`, `created_at`, `id`), wie sie `pagination.next_cursor`
 * liefert. Nur alle drei zusammen - ein halber Cursor ist 400, wie beim Verlauf.
 * Form und Laenge der Teile prueft das Schema (#2810): `before_date` und
 * `before_at` Text bis MAX_CURSOR_TEXT, `before_id` Dezimalziffern ab 1.
 */
function expenseCursor(query: Record<string, any>) {
  const given = ['before_date', 'before_at', 'before_id'].filter((k) => query[k] != null && query[k] !== '');
  if (!given.length) return { cursor: null };
  if (given.length < 3) {
    return { error: 'before_date, before_at and before_id belong together: take all three from pagination.next_cursor.' };
  }
  return { cursor: { beforeDate: query.before_date, beforeAt: query.before_at, beforeId: Number(query.before_id) } };
}

export function registerExpenseRoutes(router: any) {
  router.get('/groups/:id/expenses', validateRequest(), (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const { cursor, error } = expenseCursor(req.query);
    if (error) return res.status(400).json({ error, code: 400 });
    if (cursor && offset) return res.status(400).json({ error: 'Use either a cursor or offset, not both.', code: 400 });
    // Hinter dem Cursor statt hinter einer Zeilenzahl: loescht jemand zwischen
    // zwei Seiten eine Ausgabe weiter oben, ueberspringt `offset` eine
    // ungesehene, der Cursor nicht.
    const keyset = cursor
      ? `AND (e.expense_date < @beforeDate OR (e.expense_date = @beforeDate
        AND (e.created_at < @beforeAt OR (e.created_at = @beforeAt AND e.id < @beforeId))))`
      : '';
    const search = String(req.query.q || '').trim();
    // Ein Wert aus CATEGORIES oder nichts (Schema, #2810).
    const category = req.query.category ?? null;
    // Der Filter der App (R24, E12): ein Budget-Schluessel oder "none" fuer
    // Ausgaben ohne Kategorie. Ein unbekannter Schluessel filtert nicht still
    // auf nichts, er wird ignoriert. Einmal und als Text (Schema).
    const rawBudget = req.query.budget_category ?? '';
    const budgetCategory = rawBudget === 'none' ? 'none'
      : (rawBudget && db.get().prepare('SELECT 1 FROM budget_categories WHERE key = ?').get(rawBudget) ? rawBudget : null);
    const recurringOnly = req.query.recurring === '1';
    const rows = db.get().prepare(`
    SELECT e.*, u.display_name AS payer_name
    FROM expenses e
    LEFT JOIN users u ON u.id = e.payer_id
    WHERE e.group_id = @groupId AND e.status = 'active'
      AND (@search = '' OR e.title LIKE '%' || @search || '%' OR e.description LIKE '%' || @search || '%')
      AND (@category IS NULL OR e.category = @category)
      AND (@budgetCategory IS NULL OR (@budgetCategory = 'none' AND e.budget_category IS NULL) OR e.budget_category = @budgetCategory)
      AND (@recurringOnly = 0 OR e.recurring_rule_id IS NOT NULL)
      ${keyset}
    ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC
    LIMIT @fetch OFFSET @offset
  `).all({ groupId, search, category, budgetCategory, recurringOnly: recurringOnly ? 1 : 0, fetch: limit + 1, offset, ...(cursor || {}) });
    // `created_at` ist sekundengenau: Ausgaben derselben Sekunde (eine Serie,
    // die nachholt) haetten ohne `id` keine feste Reihenfolge, und Offset-Seiten
    // koennten eine doppeln oder auslassen (#2108). Eine Zeile mehr gelesen
    // macht `has_more` genau - bei genau `limit` Ausgaben keine leere Extraseite.
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? { before_date: last.expense_date, before_at: last.created_at, before_id: last.id } : null;
    const pagination = cursor
      ? { limit, has_more: hasMore, next_cursor: nextCursor }
      : { limit, offset, has_more: hasMore, next_cursor: nextCursor };
    res.json({ data: serializeExpenseList(page, documentViewer(req)), pagination });
  });

  router.post('/groups/:id/expenses', validateRequest(), (req: any, res: any) => {
    try {
      const groupId = pathId(req);
      const group = requireGroupAccess(groupId, req);
      if (!group) return res.status(404).json({ error: 'Group not found.', code: 404 });
      const archived = archivedRefusal(groupId);
      if (archived) return sendRefusal(res, archived);
      const parsed = parseExpenseBody(req.body, group.default_currency);
      const budgetCategory = parseBudgetCategory(req.body.budget_category);
      const payerId = Number(req.body.payer_id || userId(req));
      // Eine Liste oder nichts (Schema, #2810).
      const participants = req.body.participants ?? [payerId];
      const refusal = membershipRefusal(db.get(), groupId, payerId, participants);
      if (refusal) return res.status(400).json({ error: refusal, code: 400 });
      const splits = buildSplits({
        method: parsed.method,
        amountMinor: parsed.convertedAmountMinor,
        currency: parsed.convertedCurrency,
        participants,
        splits: req.body.splits,
      });
      const createdId = withTx(db.get(), () => {
        const result = db.get().prepare(`
        INSERT INTO expenses
          (group_id, title, description, amount_minor, currency, converted_amount_minor, converted_currency, exchange_snapshot, payer_id, category, budget_category, split_method, expense_date, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(groupId, parsed.title, parsed.description, parsed.amountMinor, parsed.currency, parsed.convertedAmountMinor, parsed.convertedCurrency, storedSnapshot(req.body.exchange_snapshot), payerId, parsed.category, budgetCategory, parsed.method, parsed.expenseDate, userId(req));
        const expense = db.get().prepare('SELECT * FROM expenses WHERE id = ?').get(result.lastInsertRowid);
        replaceExpenseSplits(db.get(), expense, splits);
        // Belege (#583): nur sichtbare Dokumente, sonst liesse sich über geratene
        // IDs der Name eines fremden Dokuments auslesen.
        replaceDocumentLinks(db.get(), {
          ...EXPENSE_ATTACHMENTS,
          ownerId: expense.id,
          documentIds: req.body.attachment_document_ids,
          viewer: documentViewer(req),
          extraValues: { kind: 'receipt' },
        });
        activity(groupId, userId(req), 'expense_created', 'expense', expense.id, expenseSnapshot(parsed.title, parsed.amountMinor, parsed.currency));
        return expense.id;
      });
      res.status(201).json({ data: serializeExpense(loadExpense(createdId, req), null, documentViewer(req)) });
    } catch (err) {
      if (sendDocumentDeletionConflict(res, err)) return;
      if (sendDocumentLinkRefusal(res, err)) return;
      sendWriteFailure(res, err);
    }
  });

  router.put('/expenses/:id', validateRequest(), (req: any, res: any) => {
    try {
      const existing = loadExpense(pathId(req), req);
      if (!existing) return res.status(404).json({ error: 'Expense not found.', code: 404 });
      if (!mayChangeGroupRecord(existing, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
      const archived = archivedRefusal(existing.group_id);
      if (archived) return sendRefusal(res, archived);
      // Volle Darstellung (#2810): das Schema verlangt description, currency,
      // converted_amount, converted_currency, exchange_snapshot, split_method und
      // expense_date. Die Rueckfaelle von parseExpenseBody fuer ein FEHLENDES
      // Feld (und der Ersatz-Waehrungscode hier) greifen an dieser Operation nie;
      // payer_id, participants, category, budget_category und
      // attachment_document_ids bleiben optional und halten weggelassen den
      // gespeicherten Wert.
      const parsed = parseExpenseBody(req.body, existing.converted_currency);
      // Die Kategorie (#1941) wie beim Bearbeiten einer Serie: ein Aufruf, der
      // sie nicht nennt (oder `null` schickt), laesst sie stehen. Sonst setzte
      // jedes PUT, das nur den Betrag korrigiert, sie still auf `general`.
      if (req.body.category === undefined || req.body.category === null) parsed.category = existing.category;
      const budgetCategory = parseBudgetCategory(req.body.budget_category, existing.budget_category ?? null);
      const payerId = Number(req.body.payer_id || existing.payer_id);
      const participants = req.body.participants ?? db.get().prepare('SELECT user_id FROM expense_splits WHERE expense_id = ?').all(existing.id).map((r: any) => r.user_id);
      const refusal = membershipRefusal(db.get(), existing.group_id, payerId, participants);
      if (refusal) return res.status(400).json({ error: refusal, code: 400 });
      const splits = buildSplits({ method: parsed.method, amountMinor: parsed.convertedAmountMinor, currency: parsed.convertedCurrency, participants, splits: req.body.splits });
      withTx(db.get(), () => {
        db.get().prepare(`
        UPDATE expenses
        SET title = ?, description = ?, amount_minor = ?, currency = ?, converted_amount_minor = ?, converted_currency = ?,
            exchange_snapshot = ?, payer_id = ?, category = ?, budget_category = ?, split_method = ?, expense_date = ?
        WHERE id = ?
      `).run(parsed.title, parsed.description, parsed.amountMinor, parsed.currency, parsed.convertedAmountMinor, parsed.convertedCurrency, storedSnapshot(req.body.exchange_snapshot, existing.exchange_snapshot), payerId, parsed.category, budgetCategory, parsed.method, parsed.expenseDate, existing.id);
        const expense = db.get().prepare('SELECT * FROM expenses WHERE id = ?').get(existing.id);
        replaceExpenseSplits(db.get(), expense, splits);
        // Belege nur anfassen, wenn das Feld mitkommt - ein PUT, das nur den
        // Betrag korrigiert, darf sie nicht stillschweigend abräumen.
        if (req.body.attachment_document_ids !== undefined) {
          replaceDocumentLinks(db.get(), {
            ...EXPENSE_ATTACHMENTS,
            ownerId: existing.id,
            documentIds: req.body.attachment_document_ids,
            viewer: documentViewer(req),
            extraValues: { kind: 'receipt' },
          });
        }
        activity(existing.group_id, userId(req), 'expense_edited', 'expense', existing.id, expenseSnapshot(parsed.title, parsed.amountMinor, parsed.currency));
      });
      res.json({ data: serializeExpense(loadExpense(existing.id, req), null, documentViewer(req)) });
    } catch (err) {
      if (sendDocumentDeletionConflict(res, err)) return;
      if (sendDocumentLinkRefusal(res, err)) return;
      sendWriteFailure(res, err);
    }
  });

  /**
   * Loeschen einer Ausgabe (#1382). Die Ledger-Zeilen der Ausgabe bleiben
   * stehen, daneben entsteht je `expense`-Zeile ihr genaues Negativ als
   * `expense_reversal` (gleiche `source_id`) - dieselbe Form wie das Storno einer
   * Zahlung (#1309). Die Salden stellen sich so von selbst zurueck, und das
   * Ledger sagt weiter, warum.
   *
   * Gespiegelt werden die GEBUCHTEN Zeilen, nicht aus dem Datensatz neu
   * gerechnet: eine Fremdwaehrungs-Ausgabe steht im Ledger in
   * `converted_currency`, und genau dieser Betrag muss wieder heraus.
   *
   * Ein Ausgleich ist nicht an Ausgaben gebunden (`settlements` kennt nur zwei
   * Personen und einen Betrag) und bleibt unberuehrt; nach dem Loeschen zeigen
   * die Salden, was er ohne die Ausgabe zu viel war.
   *
   * Statuswechsel und Gegenbuchung stehen in EINER Transaktion, und der ganze
   * Handler laeuft ohne await: `loadExpense` findet nur aktive Ausgaben, ein
   * zweites Loeschen ist deshalb 404 und bucht nie ein zweites Negativ. Aeltere
   * Loeschungen haben ihre Zeilen schon verloren und brauchen nichts: ihr Saldo
   * stimmt, nur der Verlauf fehlt dort.
   */
  router.delete('/expenses/:id', validateRequest(), (req: any, res: any) => {
    const existing = loadExpense(pathId(req), req);
    if (!existing) return res.status(404).json({ error: 'Expense not found.', code: 404 });
    if (!mayChangeGroupRecord(existing, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    const archived = archivedRefusal(existing.group_id);
    if (archived) return sendRefusal(res, archived);
    withTx(db.get(), () => {
      db.get().prepare("UPDATE expenses SET status = 'deleted', deleted_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(existing.id);
      const booked = db.get().prepare(`
      SELECT group_id, user_id, counterparty_id, amount_minor, currency, memo, created_by
      FROM expense_ledger_entries
      WHERE source_type = 'expense' AND source_id = ?
      ORDER BY id ASC
    `).all(existing.id);
      const insert = db.get().prepare(`
      INSERT INTO expense_ledger_entries (group_id, source_type, source_id, user_id, counterparty_id, amount_minor, currency, memo, created_by)
      VALUES (?, 'expense_reversal', ?, ?, ?, ?, ?, ?, ?)
    `);
      // `created_by` kommt aus der Originalzeile, nicht von der loeschenden
      // Person: beide Zeilen haengen per ON DELETE CASCADE an diesem Konto und
      // fallen so nur gemeinsam. Mit dem Konto der loeschenden Person
      // verschwaende sonst nur die Gegenbuchung, und die geloeschte Ausgabe
      // zaehlte still wieder im Saldo; mit dem Konto der anlegenden Person
      // fielen Ausgabe und Buchung, und die Gegenbuchung bliebe als Waise
      // stehen. Wer geloescht hat, steht in `expense_deleted`
      // (expense_activity.actor_id). Seit #1381 deaktiviert das Entfernen
      // eines Kontos mit solchen Zeilen es nur noch; die Kaskade steht aber
      // weiter im Schema, und die Regel haelt das Paar auch dort zusammen.
      for (const row of booked) {
        insert.run(row.group_id, existing.id, row.user_id, row.counterparty_id, -row.amount_minor, row.currency, row.memo, row.created_by);
      }
      // Der Betrag, unter dem die Ausgabe in der Liste stand (eingegeben, in
      // seiner Waehrung); das Ledger fuehrt den umgerechneten.
      activity(existing.group_id, userId(req), 'expense_deleted', 'expense', existing.id, expenseSnapshot(existing.title, existing.amount_minor, existing.currency));
    });
    res.json({ data: { ok: true } });
  });

  router.post('/expenses/:id/comments', validateRequest(), (req: any, res: any) => {
    const expense = loadExpense(pathId(req), req);
    if (!expense) return res.status(404).json({ error: 'Expense not found.', code: 404 });
    const archived = archivedRefusal(expense.group_id);
    if (archived) return sendRefusal(res, archived);
    const vComment = str(req.body.comment, 'Comment', { max: MAX_TEXT });
    if (vComment.error) return res.status(400).json({ error: vComment.error, code: 400 });
    const result = db.get().prepare('INSERT INTO expense_comments (expense_id, user_id, comment) VALUES (?, ?, ?)').run(expense.id, userId(req), vComment.value);
    activity(expense.group_id, userId(req), 'comment_added', 'expense', expense.id, { title: expense.title });
    res.status(201).json({ data: { id: result.lastInsertRowid, expense_id: expense.id, user_id: userId(req), comment: vComment.value } });
  });
}
