/**
 * Modul: Budget-Tracker - Antwort einer Serien-Aenderung
 * Zweck: beide Wege von PUT /budget/:id/series (Werte, nur das Ende) antworten gleich.
 */
import * as db from '../../db.js';
import { documentViewer } from '../../services/document-links.js';
import { attachmentsFor } from './attachments.js';
import { entryWithLoanMeta } from './helpers.js';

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
