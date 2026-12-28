/**
 * Module: Split Expenses - balances
 * Purpose: Salden, Ausgleiche, Storno, registered by registerBalanceRoutes on the one router in index.ts.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { str, MAX_TEXT } from '../../api/formats.ts';
import { sendDocumentLinkRefusal, visibleDocumentRef } from '../../services/document-links.js';
import { sendDocumentDeletionConflict } from '../../services/document-deletion-lock.js';
import { groupBalanceRows, minorToDecimal, parseMoneyToMinor, simplifyDebts } from '../../services/split-expenses.js';
import { memberOrderSql } from '../../services/household-members.js';
import { validateRequest } from '../../api/validate-request.ts';
import { Refusal, activity, archivedRefusal, documentViewer, mayChangeGroupRecord, memberRole, pathId, refuseSplitGuest, requireGroupAccess, sendRefusal, sendWriteFailure, settlementForViewer, settlementReversal, userId } from './core.ts';
import { createLinkedSettlementIncome, mayBookSettlementIncome, removeLinkedIncomeOnReversal, settlementIncomeDefaults } from './settlement-budget.ts';

/**
 * Was jede Person in der Gruppe bezahlt hat und was davon ihr eigener Anteil
 * ist (#1888), je Person und Waehrung, ueber ALLE aktiven Ausgaben - nicht
 * ueber die geladene Seite der Liste.
 *
 * DIE WAEHRUNG DER SALDEN: gezaehlt wird in `converted_currency` und mit
 * `converted_amount_minor`, denn nur dort stehen Anteile und Ledger. So ist
 * bezahlt minus Anteil genau der Saldo vor allen Ausgleichen, und die Summen
 * nennen keine Waehrung, die die Salden nicht kennen. Ausgleiche zaehlen
 * nicht: eine Zahlung zwischen zwei Personen ist keine Ausgabe.
 *
 * Eine Ausgabe mit einem unbrauchbaren gespeicherten Anteil zaehlt hier wie
 * im Ledger fuer niemanden (usableBookingSql), bis sie neu gespeichert ist.
 *
 * Eine Zeile je Person und Waehrung, in der sie bezahlt ODER einen Anteil hat;
 * wer in einer Waehrung weder das eine noch das andere hat, hat dort keine.
 * Gaeste und Ehemalige zaehlen wie jede Person, die zahlt oder teilt.
 */
function groupMemberTotals(groupId: number) {
  return db.get().prepare(`
    SELECT t.currency, t.user_id, u.display_name,
           TOTAL(t.paid_minor) AS paid_minor, TOTAL(t.share_minor) AS share_minor
    FROM (
      SELECT e.converted_currency AS currency, e.payer_id AS user_id,
             e.converted_amount_minor AS paid_minor, 0 AS share_minor
      FROM expenses e
      WHERE e.group_id = @groupId AND e.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM expense_splits broken WHERE broken.expense_id = e.id AND typeof(broken.amount_minor) <> 'integer')
      UNION ALL
      SELECT s.currency, s.user_id, 0, s.amount_minor
      FROM expense_splits s
      JOIN expenses e ON e.id = s.expense_id
      WHERE e.group_id = @groupId AND e.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM expense_splits broken WHERE broken.expense_id = e.id AND typeof(broken.amount_minor) <> 'integer')
    ) t
    LEFT JOIN users u ON u.id = t.user_id
    GROUP BY t.currency, t.user_id
    HAVING paid_minor != 0 OR share_minor != 0
    ORDER BY t.currency ASC, ${memberOrderSql('u')}
  `).all({ groupId }).map((row: any) => ({
    ...row,
    paid: minorToDecimal(row.paid_minor, row.currency),
    share: minorToDecimal(row.share_minor, row.currency),
  }));
}

/**
 * Wohin das Geld der Gruppe ging (#1941): je Kategorie und Waehrung die Summe
 * der aktiven Ausgaben, in derselben Waehrung wie die Summen je Person
 * (`converted_currency`). Je Waehrung die groesste zuerst; eine Kategorie
 * ohne Ausgaben hat keine Zeile.
 */
function groupCategoryTotals(groupId: number) {
  return db.get().prepare(`
    SELECT e.category, e.converted_currency AS currency, TOTAL(e.converted_amount_minor) AS total_minor
    FROM expenses e
    WHERE e.group_id = ? AND e.status = 'active'
    GROUP BY e.converted_currency, e.category
    ORDER BY currency ASC, total_minor DESC, e.category ASC
  `).all(groupId).map((row: any) => ({ ...row, total: minorToDecimal(row.total_minor, row.currency) }));
}

/**
 * Dieselbe Rechnung nach der Budget-Kategorie (R24, E12): die Zeilen, die die
 * App zeigt. `budget_category` NULL ist "ohne Kategorie" und steht als eigene
 * Zeile. `category_totals` bleibt fuer die /api/v1-Oberflaeche.
 */
function groupBudgetCategoryTotals(groupId: number) {
  return db.get().prepare(`
    SELECT e.budget_category, e.converted_currency AS currency, TOTAL(e.converted_amount_minor) AS total_minor
    FROM expenses e
    WHERE e.group_id = ? AND e.status = 'active'
    GROUP BY e.converted_currency, e.budget_category
    ORDER BY currency ASC, total_minor DESC, e.budget_category ASC
  `).all(groupId).map((row: any) => ({ ...row, total: minorToDecimal(row.total_minor, row.currency) }));
}

export function registerBalanceRoutes(router: any) {
  router.get('/groups/:id/balances', validateRequest(), (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    // Dieselbe Saldenquelle wie die Kennzahl auf dem Dashboard
    // (openBalancesForUser) - ein Fix an den Salden heilt beide.
    const rows = groupBalanceRows(db.get(), groupId, memberOrderSql('u'));
    res.json({
      data: {
        balances: rows.map((row: any) => ({ ...row, net: minorToDecimal(row.net_minor, row.currency) })),
        simplified_debts: simplifyDebts(rows),
        member_totals: groupMemberTotals(groupId),
        category_totals: groupCategoryTotals(groupId),
        budget_category_totals: groupBudgetCategoryTotals(groupId),
      },
    });
  });

  router.post('/groups/:id/settlements', validateRequest(), (req: any, res: any) => {
    try {
      const groupId = pathId(req);
      const group = requireGroupAccess(groupId, req);
      if (!group) return res.status(404).json({ error: 'Group not found.', code: 404 });
      const archived = archivedRefusal(groupId);
      if (archived) return sendRefusal(res, archived);
      const payerId = Number(req.body.payer_id);
      const payeeId = Number(req.body.payee_id);
      if (!memberRole(groupId, payerId) || !memberRole(groupId, payeeId)) return res.status(400).json({ error: 'Settlement users must be group members.', code: 400 });
      if (payerId === payeeId) return res.status(400).json({ error: 'Settlement needs two different users.', code: 400 });
      // Ein Wert aus CURRENCY_CODES oder nichts (Schema, #2810).
      const currency = req.body.currency ?? group.default_currency;
      const amountMinor = parseMoneyToMinor(req.body.amount, currency);
      const vNotes = str(req.body.notes, 'Notes', { max: MAX_TEXT, required: false });
      if (vNotes.error) return res.status(400).json({ error: vNotes.error, code: 400 });
      // Zahlungsnachweis: nur ein Dokument, das diese Person sehen darf (#583).
      // Vorher wurde die rohe ID übernommen - eine geratene fremde ID hätte sich
      // so an die Zahlung heften lassen.
      const proofDocumentId = visibleDocumentRef(db.get(), req.body.proof_document_id, documentViewer(req));
      const settlementId = withTx(db.get(), () => {
        const result = db.get().prepare(`
        INSERT INTO settlements (group_id, payer_id, payee_id, amount_minor, currency, notes, proof_document_id, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(groupId, payerId, payeeId, amountMinor, currency, vNotes.value, proofDocumentId, userId(req));
        db.get().prepare('INSERT INTO settlement_entries (settlement_id, from_user_id, to_user_id, amount_minor, currency) VALUES (?, ?, ?, ?, ?)')
          .run(result.lastInsertRowid, payerId, payeeId, amountMinor, currency);
        const insert = db.get().prepare(`
        INSERT INTO expense_ledger_entries (group_id, source_type, source_id, user_id, counterparty_id, amount_minor, currency, memo, created_by)
        VALUES (?, 'settlement', ?, ?, ?, ?, ?, ?, ?)
      `);
        insert.run(groupId, result.lastInsertRowid, payerId, payeeId, amountMinor, currency, 'Settlement payment', userId(req));
        insert.run(groupId, result.lastInsertRowid, payeeId, payerId, -amountMinor, currency, 'Settlement payment', userId(req));
        activity(groupId, userId(req), 'payment_registered', 'settlement', result.lastInsertRowid, { amount: minorToDecimal(amountMinor, currency), currency });
        return result.lastInsertRowid;
      });
      const row = db.get().prepare('SELECT * FROM settlements WHERE id = ?').get(settlementId);
      res.status(201).json({ data: settlementForViewer(row, req) });
    } catch (err) {
      if (sendDocumentDeletionConflict(res, err)) return;
      if (sendDocumentLinkRefusal(res, err)) return;
      sendWriteFailure(res, err);
    }
  });

  router.get('/groups/:id/settlement-income-defaults', refuseSplitGuest, validateRequest(), (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    res.json({ data: settlementIncomeDefaults(db.get(), req, req.query.payee_id) });
  });

  router.post('/groups/:id/settlements/:settlementId/budget-income', refuseSplitGuest, validateRequest(), (req: any, res: any) => {
    try {
      const groupId = pathId(req);
      const group = requireGroupAccess(groupId, req);
      if (!group) return res.status(404).json({ error: 'Group not found.', code: 404 });
      const settlementId = pathId(req, 'settlementId');
      const settlement = db.get().prepare('SELECT * FROM settlements WHERE id = ? AND group_id = ?').get(settlementId, groupId);
      if (!settlement) return res.status(404).json({ error: 'Settlement not found.', code: 404 });
      if (!mayBookSettlementIncome(settlement, req)) {
        throw new Refusal(403, 'Not authorized.', 'budget_income_forbidden');
      }
      const archived = archivedRefusal(groupId);
      if (archived) return sendRefusal(res, archived);
      const entry = withTx(db.get(), () => {
        const current = db.get().prepare('SELECT * FROM settlements WHERE id = ? AND group_id = ?').get(settlementId, groupId);
        if (settlementReversal(db.get(), current.id)) {
          throw new Refusal(409, 'Settlement is reversed.', 'settlement_reversed');
        }
        if (current.budget_entry_id != null) {
          const existing = db.get().prepare('SELECT id FROM budget_entries WHERE id = ?').get(current.budget_entry_id);
          if (existing) {
            throw new Refusal(409, 'Settlement already has a linked budget income.', 'budget_income_exists');
          }
        }
        return createLinkedSettlementIncome(db.get(), current, group, req.body || {}, req);
      });
      const updated = db.get().prepare('SELECT * FROM settlements WHERE id = ?').get(settlementId);
      res.status(201).json({ data: { settlement: settlementForViewer(updated, req), budget_entry: entry } });
    } catch (err) {
      sendWriteFailure(res, err);
    }
  });

  /**
   * Storno einer Zahlung (#1309). Kein Loeschen: die Zahlung bleibt mitsamt
   * `settlement_entries` und `proof_document_id` stehen, und je gebuchte
   * Ledger-Zeile entsteht ihr genaues Gegenstueck als `settlement_reversal`. Die
   * Salden stellen sich dadurch von selbst zurueck, und der Verlauf zeigt beides.
   *
   * Ein Storno ist selbst keine Zahlung und hat keine eigene ID - ein Storno des
   * Stornos gibt es deshalb nicht. Ein zweites Storno derselben Zahlung ist 409;
   * Pruefung und Buchung stehen in EINER Transaktion ohne await dazwischen.
   * Korrigieren heisst: stornieren und neu eintragen.
   *
   * Linked budget income (#2593): never deleted silently. Only when the caller
   * sends `remove_budget_income: true` (and `confirm_edited_budget_income: true`
   * if the entry was edited after creation) is the linked entry removed in the
   * same transaction. In a personal budget someone else's income goes only if
   * the caller booked it and it is unchanged; otherwise it stays and the answer
   * says `budget_income_kept`.
   */
  router.post('/groups/:id/settlements/:settlementId/reverse', validateRequest(), (req: any, res: any) => {
    try {
      const groupId = pathId(req);
      if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
      const settlement = db.get().prepare('SELECT * FROM settlements WHERE id = ? AND group_id = ?').get(pathId(req, 'settlementId'), groupId);
      if (!settlement) return res.status(404).json({ error: 'Settlement not found.', code: 404 });
      if (!mayChangeGroupRecord(settlement, req)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
      const archived = archivedRefusal(groupId);
      if (archived) return sendRefusal(res, archived);
      const outcome = withTx(db.get(), () => {
        const current = db.get().prepare('SELECT * FROM settlements WHERE id = ? AND group_id = ?').get(settlement.id, groupId);
        if (settlementReversal(db.get(), current.id)) return { status: 'already_reversed', income: 'none' };
        const booked = db.get().prepare(`
        SELECT user_id, counterparty_id, amount_minor, currency, created_by
        FROM expense_ledger_entries
        WHERE source_type = 'settlement' AND source_id = ?
        ORDER BY id ASC
      `).all(current.id);
        if (!booked.length) return { status: 'nothing_booked', income: 'none' };
        const income = removeLinkedIncomeOnReversal(db.get(), current, req.body, req);
        const insert = db.get().prepare(`
        INSERT INTO expense_ledger_entries (group_id, source_type, source_id, user_id, counterparty_id, amount_minor, currency, memo, created_by)
        VALUES (?, 'settlement_reversal', ?, ?, ?, ?, ?, ?, ?)
      `);
        // `created_by` kommt aus der Originalzeile, nicht von der stornierenden
        // Person: beide Zeilen haengen per ON DELETE CASCADE an diesem Konto und
        // fallen so nur gemeinsam. Mit dem Konto der stornierenden Person
        // verschwaende sonst nur die Gegenbuchung, und die stornierte Zahlung
        // zaehlte still wieder im Saldo. Wer storniert hat, steht in
        // `payment_reversed` (expense_activity.actor_id).
        for (const row of booked) {
          insert.run(groupId, current.id, row.user_id, row.counterparty_id, -row.amount_minor, row.currency, 'Settlement reversal', row.created_by);
        }
        activity(groupId, userId(req), 'payment_reversed', 'settlement', current.id, {
          amount: minorToDecimal(current.amount_minor, current.currency),
          currency: current.currency,
          ...(income === 'removed' ? { budget_income_removed: true } : {}),
        });
        return { status: 'reversed', income };
      });
      if (outcome.status === 'already_reversed') return res.status(409).json({ error: 'Settlement is already reversed.', code: 409 });
      if (outcome.status === 'nothing_booked') return res.status(409).json({ error: 'Settlement has no ledger entries to reverse.', code: 409 });
      const latest = db.get().prepare('SELECT * FROM settlements WHERE id = ?').get(settlement.id);
      res.json({
        data: {
          ...settlementForViewer(latest, req),
          ...settlementReversal(db.get(), settlement.id),
          ...(outcome.income === 'removed' ? { budget_income_removed: true } : {}),
          ...(outcome.income === 'kept' ? { budget_income_kept: true } : {}),
        },
      });
    } catch (err) {
      sendWriteFailure(res, err);
    }
  });
}
