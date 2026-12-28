/**
 * Module: Split Expenses - activity
 * Purpose: Aktivitaetsverlauf, registered by registerActivityRoutes on the one router in index.ts.
 */

import * as db from '../../db.js';
import { decorateMoney, minorToDecimal } from '../../services/split-expenses.js';
import { validateRequest } from '../../api/validate-request.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { canManageGroup, isSplitGuest, mayChangeGroupRecord, pathId, requireGroupAccess } from './core.ts';
import { budgetIncomeMeta, mayBookSettlementIncome } from './settlement-budget.ts';

/**
 * Verlauf einer Gruppe, neueste zuerst (#1309: jeder Eintrag erreichbar).
 *
 * Zwei Arten zu blaettern, EINE Reihenfolge: `created_at DESC, id ASC`.
 * `created_at` hat Sekundengenauigkeit, mehrere Eintraege teilen sich also eine
 * Sekunde - erst die `id` macht die Reihenfolge eindeutig, und nur ueber eine
 * eindeutige Reihenfolge laesst sich ohne Luecke und Doppel weiterblaettern.
 * `id ASC` innerhalb einer Sekunde ist keine Vorliebe, sondern die Reihenfolge,
 * die SQLite vorher ueber `idx_expense_activity_group_created` ohnehin lieferte
 * (Indexeintraege mit gleichem Schluessel liegen nach rowid aufsteigend) -
 * ausgeschrieben, damit sie nicht am Abfrageplan haengt und bestehende Aufrufe
 * dieselbe Liste bekommen wie bisher.
 *
 * - Cursor (`before_at` + `before_id`, aus `pagination.next_cursor`): die Seite
 *   beginnt HINTER dem letzten Eintrag der vorigen. Neue Eintraege landen vorn
 *   und verschieben nichts - der Weg, den die Oberflaeche geht.
 * - `offset`: wie vor dem Cursor, fuer bestehende API-Nutzer. Kommt waehrend
 *   des Blaetterns ein Eintrag dazu, rutscht dort alles um eins.
 *
 * Beides zugleich ist 400: welche Seite gemeint waere, laesst sich nicht sagen.
 * Eine Zeile mehr als angefragt beantwortet `has_more` genau statt geschaetzt.
 * Form und Laenge der beiden Teile prueft das Schema (#2810): `before_at` Text
 * bis MAX_CURSOR_TEXT, `before_id` Dezimalziffern ab 1.
 */
function activityCursor(query: Record<string, any>) {
  const hasAt = query.before_at != null && query.before_at !== '';
  const hasId = query.before_id != null && query.before_id !== '';
  if (!hasAt && !hasId) return { cursor: null };
  if (!hasAt || !hasId) {
    return { error: 'before_at and before_id belong together: take both from pagination.next_cursor.' };
  }
  return { cursor: { beforeAt: query.before_at, beforeId: Number(query.before_id) } };
}

// Typen, deren Metadaten einen Betrag in Minor-Units festhalten.
const AMOUNT_SNAPSHOT_ACTIVITY = new Set(['ledger_restored', 'ledger_removed', 'expense_created', 'expense_edited', 'expense_deleted', 'recurring_edited', 'recurring_deleted']);

/**
 * Haengt an jede Aktivitaet, die eine Zahlung eintraegt, deren Stand (#1309):
 * wer an wen, wie viel, ob storniert, und ob DIESER Nutzer stornieren darf.
 * `can_reverse` kommt vom Server, damit die Oberflaeche die Rechteregel nicht
 * nachbaut; das Modulrecht (`budget: read`) fragt sie selbst.
 */
function attachSettlementState(rows: any[], groupId: number, req: any) {
  const ids = [...new Set(rows
    .filter((row: any) => row.type === 'payment_registered' && row.entity_type === 'settlement' && row.entity_id != null)
    .map((row: any) => row.entity_id))];
  if (!ids.length) return;
  const idList = sqlInList(ids);
  const database = db.get();
  const settlements = database.prepare(`
    SELECT s.id, s.group_id, s.payer_id, s.payee_id, s.amount_minor, s.currency, s.created_by,
           s.budget_entry_id, s.budget_entry_snapshot,
           payer.display_name AS payer_name, payee.display_name AS payee_name,
           (SELECT MIN(r.created_at) FROM expense_ledger_entries r
             WHERE r.source_type = 'settlement_reversal' AND r.source_id = s.id) AS reversed_at
    FROM settlements s
    LEFT JOIN users payer ON payer.id = s.payer_id
    LEFT JOIN users payee ON payee.id = s.payee_id
    WHERE s.group_id = ? AND s.id IN (${idList.sql})
  `).all(groupId, idList.param);
  const byId = new Map<any, any>(settlements.map((s: any) => [s.id, s]));
  const entryIds: number[] = isSplitGuest(req)
    ? []
    : [...new Set<number>(settlements.filter((s: any) => s.budget_entry_id != null).map((s: any) => Number(s.budget_entry_id)))];
  const entryById = new Map<number, any>();
  if (entryIds.length) {
    const entryList = sqlInList(entryIds);
    for (const entry of database.prepare(`
      SELECT id, title, amount, category, subcategory, date, account_id, owner_id, created_by, visibility,
             is_recurring, is_pending
      FROM budget_entries
      WHERE id IN (${entryList.sql})
    `).all(entryList.param)) {
      entryById.set(entry.id, entry);
    }
  }
  const manages = canManageGroup(groupId, req);
  for (const row of rows) {
    if (row.type !== 'payment_registered' || row.entity_type !== 'settlement') continue;
    const s = byId.get(row.entity_id);
    if (!s) continue;
    const linkedIncome = s.budget_entry_id != null
      ? budgetIncomeMeta(s, entryById.get(s.budget_entry_id), database, req)
      : null;
    row.settlement = {
      id: s.id,
      payer_id: s.payer_id,
      payer_name: s.payer_name,
      payee_id: s.payee_id,
      payee_name: s.payee_name,
      amount_minor: s.amount_minor,
      amount: minorToDecimal(s.amount_minor, s.currency),
      currency: s.currency,
      reversed_at: s.reversed_at ?? null,
      can_reverse: !s.reversed_at && mayChangeGroupRecord(s, req, manages),
      ...(isSplitGuest(req) ? {} : { can_add_income: !s.reversed_at && s.budget_entry_id == null && mayBookSettlementIncome(s, req, manages) }),
      ...(linkedIncome ? { budget_income: linkedIncome } : {}),
      // Linked, but not for this viewer to read: the page offers no second income.
      ...(!linkedIncome && s.budget_entry_id != null && !isSplitGuest(req) ? { budget_income_recorded: true } : {}),
    };
  }
}

/**
 * Haengt an jede Aktivitaet, die eine Ausgabe anlegt oder loescht, ob es die
 * Ausgabe noch gibt (#1382): `expense.deleted_at`. Die Oberflaeche zeigt eine
 * geloeschte Ausgabe damit weiter im Verlauf - als Zeichen, in derselben Form
 * wie eine stornierte Zahlung.
 *
 * Nur der Stand, kein Titel und kein Betrag: die stehen seit #1607 in den
 * Metadaten des Eintrags, wie sie beim Schreiben galten. Aus dem Datensatz
 * gelesen, nennte ein alter Eintrag den heutigen Betrag.
 */
const EXPENSE_STATE_TYPES = new Set(['expense_created', 'recurring_generated', 'expense_deleted']);

function attachExpenseState(rows: any[], groupId: number) {
  const wanted = (row: any) => EXPENSE_STATE_TYPES.has(row.type) && row.entity_type === 'expense' && row.entity_id != null;
  const ids = [...new Set(rows.filter(wanted).map((row: any) => row.entity_id))];
  if (!ids.length) return;
  const idList = sqlInList(ids);
  const expenses = db.get().prepare(`
    SELECT id, status, deleted_at
    FROM expenses
    WHERE group_id = ? AND id IN (${idList.sql})
  `).all(groupId, idList.param);
  const byId = new Map<any, any>(expenses.map((e: any) => [e.id, e]));
  for (const row of rows) {
    if (!wanted(row)) continue;
    const e = byId.get(row.entity_id);
    if (!e) continue;
    row.expense = {
      id: e.id,
      deleted_at: e.status === 'deleted' ? (e.deleted_at ?? null) : null,
    };
  }
}

export function registerActivityRoutes(router: any) {
  router.get('/groups/:id/activity', validateRequest(), (req: any, res: any) => {
    const groupId = pathId(req);
    if (!requireGroupAccess(groupId, req)) return res.status(404).json({ error: 'Group not found.', code: 404 });
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const { cursor, error } = activityCursor(req.query);
    if (error) return res.status(400).json({ error, code: 400 });
    if (cursor && offset) return res.status(400).json({ error: 'Use either a cursor or offset, not both.', code: 400 });
    const keyset = cursor ? 'AND (a.created_at < @beforeAt OR (a.created_at = @beforeAt AND a.id > @beforeId))' : '';
    const fetched = db.get().prepare(`
    SELECT a.*, u.display_name AS actor_name, u.avatar_color AS actor_color
    FROM expense_activity a
    LEFT JOIN users u ON u.id = a.actor_id
    WHERE a.group_id = @groupId ${keyset}
    ORDER BY a.created_at DESC, a.id ASC
    LIMIT @size OFFSET @offset
  `).all({ groupId, size: limit + 1, offset, ...(cursor || {}) });
    const hasMore = fetched.length > limit;
    const rows = fetched.slice(0, limit).map((row: any) => {
      const metadata = row.metadata ? JSON.parse(row.metadata) : null;
      // 'ledger_restored' (Migration v226) und 'ledger_removed' (v227)
      // speichern den Betrag in Minor-Units: eingefrorenes SQL kennt die
      // Nachkommastellen je Waehrung nicht. Hier bekommt er dieselbe
      // Dezimalform wie payment_registered (`amount`). Dasselbe gilt fuer den
      // Betrag, den expense_created/_edited/_deleted festhalten (#1607);
      // Eintraege von vor dem Snapshot tragen keinen und bleiben, wie sie sind.
      if (AMOUNT_SNAPSHOT_ACTIVITY.has(row.type) && Number.isInteger(metadata?.amount_minor) && metadata.currency) {
        return { ...row, metadata: decorateMoney(metadata) };
      }
      return { ...row, metadata };
    });
    attachSettlementState(rows, groupId, req);
    attachExpenseState(rows, groupId);
    const last = rows[rows.length - 1];
    const nextCursor = hasMore && last ? { before_at: last.created_at, before_id: last.id } : null;
    const pagination = cursor
      ? { limit, has_more: hasMore, next_cursor: nextCursor }
      : { limit, offset, has_more: hasMore, next_cursor: nextCursor };
    res.json({ data: rows, pagination });
  });
}
