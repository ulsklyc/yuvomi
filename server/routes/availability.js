/**
 * Module: Availability
 * Purpose: Per-user availability status (#1591). Each household member can set
 *          their own state (available / busy / do_not_disturb / away) with an
 *          optional note and an expiry time. The status is visible to all
 *          household members via the family widget on the dashboard.
 *          Every route carries validateRequest() (#2810, group 13 b): the
 *          shape of state, note and expires_at is checked against
 *          server/openapi/paths/availability.js. `expires_at` being in the
 *          future and within 30 days is relative to the time of the request,
 *          which the schema cannot express, so the handler checks it by hand.
 * Routes:
 *   GET  /api/v1/availability        → all current statuses for the household
 *   PUT  /api/v1/availability        → set / update own status
 *   DELETE /api/v1/availability      → clear own status
 */

import express from '../utils/http-router.ts';
import * as db from '../db.js';
import { validateRequest } from '../api/validate-request.ts';
import { mayReadModule } from '../authorize/index.ts';
import { householdDisabledModules } from '../services/household-modules.js';
import { householdTimeZone, todayKey } from '../utils/timezone.js';
import { redactOthersAvailabilityNotes } from '../services/family-statuses-visibility.ts';
import { familyStatusesOverviewSlice } from '../services/family-statuses-slices.ts';

const router = express.Router();

/** Alle aktuellen (noch nicht abgelaufenen) Verfuegbarkeitsstati im Haushalt:
 *  dieselbe Abfrage wie die Familienkarte der Uebersicht (#3071) - eine SQL,
 *  nicht zwei, die auseinanderlaufen koennten. Abgeleitete Abwesenheiten aus
 *  dem Schichtplan (Urlaub/Krank) kommen nur hinzu, wenn der Aufrufer das
 *  Modul lesen darf und es nicht abgeschaltet ist. */
/** @param {any} req */
function getAllStatuses(req) {
  const d = db.get();
  const now = new Date();
  const zone = householdTimeZone(d);
  const today = todayKey(d, now);
  const includeScheduleAbsences = mayReadModule(req, 'schedule') && !householdDisabledModules(d).has('schedule');
  return familyStatusesOverviewSlice(
    d,
    { userId: null, wall: false },
    { today, zone, now },
    { includeScheduleAbsences },
  ).familyStatuses;
}

/** GET /api/v1/availability — Haushaltsliste aller aktiven Stati.
 *  Die Notiz eines ANDEREN Mitglieds sieht nur, wer das Modul `family` lesen
 *  darf (#3071): ein gescoptes Token ohne `family:read`/`write` sieht Status
 *  und Ablauf, aber keine Notiz. Fuer Mitglieder ist `family` kein
 *  Rechte-Modul (PUT /permissions lehnt es ab), eine Sitzung sieht sie immer.
 *  Die eigene Notiz bleibt immer sichtbar.
 */
router.get('/', validateRequest(), (req, res) => {
  res.json({ data: redactOthersAvailabilityNotes(getAllStatuses(req), req) });
});

/** PUT /api/v1/availability — eigenen Status setzen oder aktualisieren.
 *  Body: { state, note?, expires_at }, geprueft gegen das OpenAPI-Dokument.
 *  Nur der Handler prueft, ob expires_at in der Zukunft und hoechstens 30
 *  Tage entfernt liegt - relativ zur Anfragezeit, das kann das Schema nicht.
 */
router.put('/', validateRequest(), (req, res) => {
  const userId = req.authUserId;
  const { state, note, expires_at } = req.body;

  const nowMs = Date.now();
  const parsedExpiry = new Date(expires_at);
  // The pattern admits impossible dates (2099-99-99, Feb 30): NaN fails both range
  // checks below, and a rolled-over date is not the one stored. Only a value that
  // survives the round trip unchanged is a real instant.
  if (Number.isNaN(parsedExpiry.getTime())
    || parsedExpiry.toISOString().replace(/\.\d{3}Z$/, 'Z') !== expires_at) {
    return res.status(400).json({ error: 'expires_at is not a valid date.', code: 400, reason: 'availability_expiry_invalid' });
  }
  if (parsedExpiry.getTime() <= nowMs) {
    return res.status(400).json({ error: 'expires_at must be in the future.', code: 400, reason: 'availability_expiry_past' });
  }
  const MAX_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;
  if (parsedExpiry.getTime() - nowMs > MAX_EXPIRY_MS) {
    return res.status(400).json({ error: 'expires_at must be within 30 days from now.', code: 400, reason: 'availability_expiry_too_far' });
  }

  db.get().prepare(`
    INSERT INTO user_availability (user_id, state, note, expires_at, created_at)
    VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    ON CONFLICT(user_id) DO UPDATE SET
      state      = excluded.state,
      note       = excluded.note,
      expires_at = excluded.expires_at,
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(userId, state, note ?? null, expires_at);

  const row = db.get().prepare(
    'SELECT user_id, state, note, expires_at, updated_at FROM user_availability WHERE user_id = ?'
  ).get(userId);
  res.json({ data: row });
});

/** DELETE /api/v1/availability — eigenen Status loeschen. */
router.delete('/', validateRequest(), (req, res) => {
  db.get().prepare('DELETE FROM user_availability WHERE user_id = ?').run(req.authUserId);
  res.json({ data: null });
});

export default router;
