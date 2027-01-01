/**
 * Modul: Gesundheit (Health) - Laborwerte
 * Zweck: REST-API für Laborbefunde (health_lab_reports) und deren Analyten
 *        (health_lab_results).
 */

import express from 'express';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import * as v from '../../api/formats.ts';
import { defaultVisibilityFor } from './visibility-defaults.js';
import {
  MAX_UNIT,
  viewerId, pathId, applyUpdate, badRequest, deriveFlag, attachResults,
  resolveOwner,
} from './helpers.js';
import { careAwareClause, readableClause, writableChild, writableClause } from '../../authorize/index.ts';
import { validateRequest } from '../../api/validate-request.ts';
import {
  assertDocumentLinkTargetsAvailable, documentLinksFor, documentLinksOf, documentViewer,
  loadDocumentLinks, replaceDocumentLinks, sendDocumentLinkRefusal,
} from '../../services/document-links.js';

const router = express.Router();

// Belege folgen dem Dokumentenrecht, nicht dem Laborbefund (#1358, #2885).
const DOCS = { table: 'health_lab_report_documents', ownerColumn: 'report_id', extraColumns: undefined };

/** Lädt einen Laborbefund, wenn der Betrachter ihn lesen darf; sonst null. */
function reportForRead(reportId, viewer) {
  const r = readableClause('', viewer);
  return db.get().prepare(
    `SELECT * FROM health_lab_reports WHERE id = ? AND ${r.sql}`
  ).get(reportId, ...r.params) || null;
}

/** Lädt einen dem Betrachter gehörenden Laborbefund; sonst null. */
function reportWritable(reportId, viewer) {
  const w = writableClause('', viewer);
  return db.get().prepare(`SELECT * FROM health_lab_reports WHERE id = ? AND ${w.sql}`)
    .get(reportId, ...w.params) || null;
}

// GET /labs?user_id=&from=&to=
/**
 * The rows of GET /labs; also read by GET /summary (summary.ts).
 * @param {number} viewer
 * @param {any} query
 */
export function listLabReports(viewer, query) {
  const personId = query.user_id ? parseInt(query.user_id, 10) : null;
  const clause   = careAwareClause('r', viewer, personId);
  const params   = [...clause.params];
  let sql = `SELECT r.* FROM health_lab_reports r WHERE ${clause.sql}`;

  if (query.from) { sql += ' AND r.report_date >= ?'; params.push(String(query.from)); }
  if (query.to)   { sql += ' AND r.report_date <= ?'; params.push(String(query.to)); }
  sql += ' ORDER BY r.report_date DESC, r.id DESC';

  return db.get().prepare(sql).all(...params).map(attachResults);
}

/**
 * Adds `attachments` to a batch of `listLabReports()` rows; also read by
 * GET /summary (summary.ts), which reads `listLabReports()` itself and must
 * answer the same as GET /labs for the same viewer (#2360).
 * @param {any[]} reports
 * @param {any} req
 */
export function withLabAttachments(reports, req) {
  const docViewer = documentViewer(req);
  const byReport = loadDocumentLinks(db.get(), {
    ...DOCS, ownerIds: reports.map((/** @type {any} */ r) => r.id), viewer: docViewer,
  });
  return reports.map((/** @type {any} */ r) => ({ ...r, attachments: documentLinksOf(byReport, r.id, docViewer) }));
}

router.get('/labs', validateRequest(), (req, res) => {
  const reports = listLabReports(viewerId(req), req.query);
  res.json({ data: withLabAttachments(reports, req) });
});

// GET /labs/:id
router.get('/labs/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const report = reportForRead(id, viewer);
  if (!report) return res.status(404).json({ error: 'Lab report not found.', code: 404, reason: 'health_lab_report_not_found' });
  res.json({
    data: { ...attachResults(report), attachments: documentLinksFor(db.get(), { ...DOCS, ownerId: report.id, viewer: documentViewer(req) }) },
  });
});

/**
 * Validiert eine einzelne Analyt-Zeile; gibt { row, error } zurück.
 *
 * `flag` kommt immer aus dem Request: `low`/`normal`/`high` oder null, das
 * prueft das Schema vor der Route (#2810). Die Zahlen prueft `v.num()` hier
 * weiter: PATCH /results/:id reicht fuer nicht genannte Felder die
 * GESPEICHERTEN Werte herein, und die sieht kein Schema.
 */
function validateResult(raw) {
  const analyte = v.str(raw.analyte, 'analyte', { max: v.MAX_SHORT });
  const value   = v.num(raw.value_num, 'value_num');
  const unit    = v.str(raw.unit, 'unit', { max: MAX_UNIT, required: false });
  const refLow  = v.num(raw.ref_low, 'ref_low');
  const refHigh = v.num(raw.ref_high, 'ref_high');

  const errors = v.collectErrors([analyte, value, unit, refLow, refHigh]);
  if (errors.length) return { row: null, error: errors.join(' ') };

  return {
    row: {
      analyte: analyte.value,
      value_num: value.value,
      unit: unit.value,
      ref_low: refLow.value,
      ref_high: refHigh.value,
      flag: deriveFlag(value.value, refLow.value, refHigh.value, raw.flag ?? null),
    },
    error: null,
  };
}

// POST /labs  (body: report_date, lab_name?, note?, visibility?, results?[], attachment_document_ids?[])
router.post('/labs', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const b = req.body || {};
  const reportDate = v.date(b.report_date, 'report_date', true);
  const labName    = v.str(b.lab_name, 'lab_name', { max: v.MAX_TITLE, required: false });
  const note       = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false });

  const errors = v.collectErrors([reportDate, labName, note]);
  if (errors.length) return badRequest(res, errors);

  // `results` ist eine Liste von Objekten oder null (Schema, #2810); die
  // Schleife prueft trotzdem selbst, worueber sie laeuft (Senke statt Route).
  const rawResults = Array.isArray(b.results) ? b.results : [];
  const preparedResults = [];
  for (const raw of rawResults) {
    const { row, error } = validateResult(raw || {});
    if (error) return badRequest(res, [error]);
    preparedResults.push(row);
  }

  // Optionales user_id: eine betreuende Person trägt für die betreute ein (#584).
  const owner = resolveOwner(req, viewer);
  if (owner.error) return res.status(owner.status).json({ error: owner.error, code: owner.status });

  try {
    assertDocumentLinkTargetsAvailable(db.get(), b.attachment_document_ids, documentViewer(req));

    const insertReport = db.get().prepare(`
      INSERT INTO health_lab_reports (user_id, report_date, lab_name, note, visibility)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertResult = db.get().prepare(`
      INSERT INTO health_lab_results (report_id, analyte, value_num, unit, ref_low, ref_high, flag)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const reportId = withTx(db.get(), () => {
      const rep = insertReport.run(owner.ownerId, reportDate.value, labName.value, note.value,
        b.visibility || defaultVisibilityFor(db.get(), owner.ownerId, 'labs'));
      const reportId = rep.lastInsertRowid;
      for (const r of preparedResults) {
        insertResult.run(reportId, r.analyte, r.value_num, r.unit, r.ref_low, r.ref_high, r.flag);
      }
      return reportId;
    });

    // Belege sind optional, deshalb erst nach dem Insert - ein unbekanntes
    // Dokument darf den Laborbefund nicht scheitern lassen.
    replaceDocumentLinks(db.get(), {
      ...DOCS, ownerId: reportId, documentIds: b.attachment_document_ids, viewer: documentViewer(req),
    });

    const report = attachResults(db.get().prepare('SELECT * FROM health_lab_reports WHERE id = ?').get(reportId));
    res.status(201).json({
      data: { ...report, attachments: documentLinksFor(db.get(), { ...DOCS, ownerId: reportId, viewer: documentViewer(req) }) },
    });
  } catch (err) {
    if (sendDocumentLinkRefusal(res, err)) return;
    throw err;
  }
});

// PATCH /labs/:id  (Kopf-Felder; Analyten via nested endpoints)
router.patch('/labs/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const existing = reportWritable(id, viewer);
  if (!existing) return res.status(404).json({ error: 'Lab report not found.', code: 404, reason: 'health_lab_report_not_found' });

  const b = req.body || {};
  const fields = {};
  const checks = [];

  if (b.report_date !== undefined) { const r = v.date(b.report_date, 'report_date', true); checks.push(r); if (!r.error) fields.report_date = r.value; }
  if (b.lab_name !== undefined)    { const r = v.str(b.lab_name, 'lab_name', { max: v.MAX_TITLE, required: false }); checks.push(r); if (!r.error) fields.lab_name = r.value; }
  if (b.note !== undefined)        { const r = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false }); checks.push(r); if (!r.error) fields.note = r.value; }
  // null laesst die Sichtbarkeit stehen.
  if (b.visibility)                fields.visibility = b.visibility;

  const errors = v.collectErrors(checks);
  if (errors.length) return badRequest(res, errors);

  try {
    if (b.attachment_document_ids !== undefined) {
      assertDocumentLinkTargetsAvailable(db.get(), b.attachment_document_ids, documentViewer(req));
    }

    applyUpdate('health_lab_reports', id, fields);

    if (b.attachment_document_ids !== undefined) {
      replaceDocumentLinks(db.get(), {
        ...DOCS, ownerId: id, documentIds: b.attachment_document_ids, viewer: documentViewer(req),
      });
    }

    res.json({
      data: {
        ...attachResults(db.get().prepare('SELECT * FROM health_lab_reports WHERE id = ?').get(id)),
        attachments: documentLinksFor(db.get(), { ...DOCS, ownerId: id, viewer: documentViewer(req) }),
      },
    });
  } catch (err) {
    if (sendDocumentLinkRefusal(res, err)) return;
    throw err;
  }
});

// DELETE /labs/:id
router.delete('/labs/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const existing = reportWritable(id, viewer);
  if (!existing) return res.status(404).json({ error: 'Lab report not found.', code: 404, reason: 'health_lab_report_not_found' });

  db.get().prepare('DELETE FROM health_lab_reports WHERE id = ?').run(id);
  res.status(204).end();
});

// POST /labs/:id/results
router.post('/labs/:id/results', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const reportId = pathId(req);
  if (!reportId) return res.status(400).json({ error: 'Invalid id.', code: 400 });
  if (!reportWritable(reportId, viewer)) return res.status(404).json({ error: 'Lab report not found.', code: 404, reason: 'health_lab_report_not_found' });

  const { row, error } = validateResult(req.body || {});
  if (error) return badRequest(res, [error]);

  const result = db.get().prepare(`
    INSERT INTO health_lab_results (report_id, analyte, value_num, unit, ref_low, ref_high, flag)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(reportId, row.analyte, row.value_num, row.unit, row.ref_low, row.ref_high, row.flag);

  res.status(201).json({ data: db.get().prepare('SELECT * FROM health_lab_results WHERE id = ?').get(result.lastInsertRowid) });
});

// PATCH /results/:id  (einen Analyt korrigieren, Critique R8 H9)
//
// Bis R8 liess sich ein Laborwert nur loeschen und neu erfassen - ein
// Tippfehler kostete die Zeile. Der Body darf Teilfelder tragen; validiert
// wird die ZUSAMMENGEFUEHRTE Zeile mit demselben Validator wie beim Anlegen,
// damit ein Teil-Update keine Kombination erzeugt, die POST abgelehnt haette.
// Das Flag: nennt der Body eins, gilt es. Aendert sich Wert oder Referenz,
// wird es neu abgeleitet - sonst stuende nach einer Wertkorrektur das Urteil
// ueber den alten Wert da. Bleiben beide, bleibt auch das gespeicherte Flag:
// ein per POST gesetztes Urteil ohne Referenzbereich ginge sonst bei jeder
// Einheitenkorrektur verloren (der Dialog hat kein Flag-Feld).
// Ein vorhandener Messwert laesst sich nicht leeren (null/''): das waere
// Datenverlust ueber einen Teil-Update. Ein Analyt ohne Wert bleibt ohne.
router.patch('/results/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const existing = writableChild(db.get(), `
    SELECT res.* FROM health_lab_results res
    JOIN health_lab_reports r ON r.id = res.report_id
    WHERE res.id = ?
  `, 'r', id, viewer);
  if (!existing) return res.status(404).json({ error: 'Analyte not found.', code: 404, reason: 'health_lab_result_not_found' });

  const b = req.body || {};
  if (b.value_num === null && existing.value_num !== null) {
    return badRequest(res, ['value_num cannot be cleared.']);
  }
  const pick = (key) => (b[key] !== undefined ? b[key] : existing[key]);
  const { row, error } = validateResult({
    analyte: pick('analyte'),
    value_num: pick('value_num'),
    unit: pick('unit'),
    ref_low: pick('ref_low'),
    ref_high: pick('ref_high'),
    flag: b.flag,
  });
  if (error) return badRequest(res, [error]);
  const measured = ['value_num', 'ref_low', 'ref_high'].some((k) => row[k] !== existing[k]);
  if (b.flag === undefined && !measured) row.flag = existing.flag;

  db.get().prepare(`
    UPDATE health_lab_results
       SET analyte = ?, value_num = ?, unit = ?, ref_low = ?, ref_high = ?, flag = ?
     WHERE id = ?
  `).run(row.analyte, row.value_num, row.unit, row.ref_low, row.ref_high, row.flag, id);

  res.json({ data: db.get().prepare('SELECT * FROM health_lab_results WHERE id = ?').get(id) });
});

// DELETE /results/:id
router.delete('/results/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const existing = writableChild(db.get(), `
    SELECT res.id FROM health_lab_results res
    JOIN health_lab_reports r ON r.id = res.report_id
    WHERE res.id = ?
  `, 'r', id, viewer);
  if (!existing) return res.status(404).json({ error: 'Analyte not found.', code: 404, reason: 'health_lab_result_not_found' });

  db.get().prepare('DELETE FROM health_lab_results WHERE id = ?').run(id);
  res.status(204).end();
});

export default router;
