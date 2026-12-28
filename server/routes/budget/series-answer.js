/**
 * Modul: Budget-Tracker - was eine Antwort ueber eine Serie traegt
 * Zweck: beide Wege von PUT /budget/:id/series (Werte, nur das Ende) antworten
 *        gleich; Liste und Suche nennen den Starttag der Serie.
 */
import * as db from '../../db.js';
import { documentViewer } from '../../services/document-links.js';
import { attachmentsFor } from './attachments.js';
import { budgetDetailsVisibleWhere } from '../../authorize/index.ts';
import { entryWithLoanMeta, getBudgetMode, viewerId } from './helpers.js';

/**
 * Der Starttag der Serie als Spalte `series_start_date` einer Buchungsabfrage
 * (#3924, `s` = budget_series): "Serie endet am ..." schlaegt nichts davor vor.
 * Er gehoert zur ersten Buchung - wer die privat oder maskiert vor sich hat,
 * bekommt NULL, auch an einem Vorkommen, das er sehen darf. `params` gehoeren
 * an die Stelle der Spalte, also vor die des WHERE.
 * @param {any} req
 */
export function seriesStartColumn(req) {
  const mode = getBudgetMode();
  return {
    sql: `(SELECT s.start_date FROM budget_entries a
            WHERE a.id = s.anchor_id AND ${budgetDetailsVisibleWhere('a', '?', { mode })}) AS series_start_date`,
    params: mode === 'personal' ? [viewerId(req)] : [],
  };
}

/**
 * Die Antwort von PUT /:id/series: die erste Buchung samt Definition.
 * @param {any} req
 * @param {any} res
 * @param {number} parentId
 */
export function answerSeries(req, res, parentId) {
  const definition = db.get().prepare(`
    SELECT title, amount, full_amount, category, subcategory, account_id, visibility, start_date, end_date
      FROM budget_series WHERE anchor_id = ?
  `).get(parentId) ?? null;
  res.json({ data: {
    ...entryWithLoanMeta(parentId),
    series: definition,
    attachments: attachmentsFor(parentId, documentViewer(req)),
  } });
}
