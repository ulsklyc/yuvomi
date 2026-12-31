/**
 * Modul: Gesundheit (Health) - Betreuung (#584)
 * Zweck: Pflege und Auskunft der Betreuungs-Beziehungen (health_care_grants):
 *        wer darf für wen Gesundheitsdaten eintragen und sie dabei sehen.
 *
 * Gepflegt wird ausschließlich von Admins (Einstellungen → Familie); jedes
 * Mitglied darf abfragen, für wen es selbst eintragen darf, denn das Health-UI
 * braucht diese Auskunft, um den Erfassen-Knopf zu zeigen.
 */

import express from 'express';
import * as db from '../../db.js';
import { requireAdmin } from '../../middleware/require-admin.js';
import { log, viewerId, pathId } from './helpers.js';
import { allCareGrants, caredForIds, careEndAhead, replaceCaregivers, storedCareEnds } from '../../authorize/index.ts';
import { datetime } from '../../api/formats.ts';
import { hasExplicitZone } from '../../utils/timezone.js';
import { syncPreventionRemindersForSubject } from '../../services/prevention-reminders.js';
import { isActiveAccount } from '../../services/household-members.js';
import { validateRequest } from '../../api/validate-request.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';

const router = express.Router();

/**
 * GET /caregivers/me
 * IDs der Personen, für die der eingeloggte Nutzer eintragen darf.
 * Für jedes Mitglied zugänglich - es ist die Auskunft über die eigenen Rechte.
 */
router.get('/caregivers/me', validateRequest(), (req, res) => {
  res.json({ data: caredForIds(db.get(), viewerId(req)) });
});

/**
 * GET /caregivers
 * Alle Beziehungen als { subject_id: [caregiver_id, ...] } für die Admin-UI.
 * `ends` names the grants that carry an end, ended ones included (#1762).
 */
router.get('/caregivers', requireAdmin, validateRequest(), (req, res) => {
  /** @type {Record<number, number[]>} */
  const bySubject = {};
  const ends = [];
  for (const { subject_id, caregiver_id, ends_at, ended } of allCareGrants(db.get())) {
    (bySubject[subject_id] ||= []).push(caregiver_id);
    if (ends_at !== null) ends.push({ subject_id, caregiver_id, ends_at, ended: ended === 1 });
  }
  // `ends` appears only when some grant carries one.
  res.json(ends.length ? { data: bySubject, ends } : { data: bySubject });
});

/**
 * PUT /caregivers/:subjectId
 * Setzt die Betreuenden einer Person auf genau die übergebene Liste. Ein leeres
 * Array entzieht die Betreuung - Löschen ist damit derselbe Weg wie Ändern und
 * braucht keine eigene Route.
 *
 * `ends_at` (#1762) maps a caregiver id to the instant the grant ends, or null to
 * take the end away. A caregiver it does not name keeps the stored end.
 */
router.put('/caregivers/:subjectId', requireAdmin, validateRequest(), (req, res) => {
  const subjectId = pathId(req, 'subjectId');
  if (!subjectId) return res.status(400).json({ error: 'Invalid user_id.', code: 400 });

  const subject = db.get().prepare('SELECT id FROM users WHERE id = ?').get(subjectId);
  if (!subject) return res.status(404).json({ error: 'User not found.', code: 404 });

  // Pflicht, eine Liste von Ids ab 1 (Zahl oder Ziffern-Text): das Schema
  // (#2810). Die Senke (`map` ueber die Liste) prueft trotzdem selbst.
  const raw = req.body?.caregiver_ids;
  if (!Array.isArray(raw)) {
    return res.status(400).json({ error: 'caregiver_ids must be an array.', code: 400 });
  }

  // Doppelte Einträge und die Person selbst fallen still heraus: beides wäre
  // kein Fehler des Aufrufers, sondern eine Liste, die dasselbe zweimal oder
  // etwas Wirkungsloses sagt.
  const ids = [...new Set(raw.map((x) => Number(x)).filter(Boolean))]
    .filter((id) => id !== subjectId);

  // Stored as a UTC instant to the second. A time without a zone would leave open
  // whose clock it is, so it is refused; an end in the past is an ended grant.
  /** @type {Map<number, string | null>} */
  const ends = new Map();
  for (const [key, value] of Object.entries(req.body?.ends_at ?? {})) {
    const instant = value !== null && typeof value === 'string' && hasExplicitZone(value)
      ? datetime(value, 'ends_at', true, { to: 'instant' }).value : null;
    if (value !== null && !instant) {
      return res.status(400).json({ error: 'ends_at must be a date and time with Z or an offset, or null.', code: 400 });
    }
    ends.set(Number(key), instant && `${instant.slice(0, 19)}Z`);
  }

  if (ids.length) {
    const idList = sqlInList(ids);
    const found = db.get().prepare(
      `SELECT id FROM users WHERE id IN (${idList.sql})`
    ).all(idList.param);
    if (found.length !== ids.length) {
      return res.status(400).json({ error: 'caregiver_ids contains an unknown user.', code: 400 });
    }
    // Ein ehemaliges Konto betreut niemanden NEU (#1381). Das Deaktivieren
    // nimmt ihm seine Betreuungen; ohne diese Zeile liesse sich die naechste
    // gleich wieder eintragen, fuer ein Konto, das nie mehr hereinkommt.
    const stored = storedCareEnds(db.get(), subjectId);
    const former = ids.filter((id) => !stored.has(id) && !isActiveAccount(db.get(), id));
    if (former.length) {
      return res.status(400).json({
        error: `A deactivated account cannot be a caregiver - user ${former.join(', ')}.`,
        code: 400,
        reason: 'account_deactivated',
      });
    }
    // UND NIEMAND BEKOMMT NEU ZUGRIFF AUF DIE DATEN EINES EHEMALIGEN. Dessen
    // Gesundheitsdaten bleiben beim Deaktivieren stehen, und eine Betreuung
    // macht sie lesbar und schreibbar. Wer schon betreut, behaelt das (die
    // Liste laesst sich auch kuerzen und leeren); eine NEUE Betreuung waere
    // ein neuer Leser fuer Daten, deren Eigentuemer nicht mehr widersprechen
    // kann. Was mit diesen Daten geschieht, ist offen (#1381).
    // The same holds for an end taken away or moved later (#1762).
    const widened = ids.filter((id) => {
      if (!stored.has(id)) return true;
      const was = stored.get(id) ?? null;
      const next = ends.has(id) ? ends.get(id) ?? null : was;
      return was !== null && careEndAhead(next) && (next === null || next > was);
    });
    if (widened.length && !isActiveAccount(db.get(), subjectId)) {
      return res.status(400).json({
        error: 'A deactivated account cannot get new caregivers.',
        code: 400,
        reason: 'account_deactivated',
      });
    }
  }

  replaceCaregivers(db.get(), subjectId, ids, ends);

  // Wirkt sofort: eine entzogene Betreuung darf nicht bis zum naechsten
  // periodischen Lauf weiter eine Vorsorge-Erinnerung an die betroffene
  // Person schicken (D6) - dieselbe Erwartung wie beim Zyklus-
  // Einstellungs-Schreiben.
  try { syncPreventionRemindersForSubject(db.get(), subjectId); } catch (err) {
    log.error('Error re-syncing prevention reminders after care grant change:', err.message);
  }

  res.json({ data: { subject_id: subjectId, caregiver_ids: ids } });
});

export default router;
