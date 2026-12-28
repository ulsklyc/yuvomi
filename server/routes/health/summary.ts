/**
 * Module: health - the summary of all areas (#2360)
 * Purpose: GET /summary answers in one request what entering Health asked area by
 *          area. It holds no query and no visibility rule of its own: every key is
 *          the answer of the reader its area route uses, for the same viewer and
 *          the same `user_id`. A rule changed there is changed here.
 *          The module gate and the token scopes of /health stand in front, as for
 *          every area route.
 */

// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { validateRequest } from '../../api/validate-request.ts';
import { viewerId } from './helpers.js';
import { listVitals } from './vitals.js';
import { listMedications } from './medications.js';
import { listCyclePeriods, listCycleLogs, readCycleSettings } from './cycle.js';
import { readableFastingState } from './fasting.js';
import { listPreventionDue } from './prevention.js';
import { listLabReports } from './labs.js';
import { listActivities } from './activities.js';
import { readNutritionToday } from './nutrition.js';

const router = express.Router();

// GET /summary?user_id=&include=schedules,logs&logs_from=&logs_to=&vitals_latest=&vitals_from=&vitals_to=
router.get('/summary', validateRequest(), (req: any, res: any) => {
  const viewer = viewerId(req);
  // Only the named parameters reach a reader: `from`, `type` and the like filter
  // an area route, not the summary.
  const { user_id, include, logs_from, logs_to, vitals_latest, vitals_from, vitals_to } = req.query;
  const person = { user_id };
  // The cycle settings have no person: they are the caller's own.
  const ownView = !user_id || parseInt(user_id, 10) === viewer;
  const fasting = readableFastingState(req);
  const vitals = listVitals(viewer, { user_id, latest: vitals_latest, from: vitals_from, to: vitals_to });

  res.json({ data: {
    vitals: vitals.data,
    ...(vitals.unit_counts ? { vital_unit_counts: vitals.unit_counts } : {}),
    medications: listMedications(viewer, { user_id, include, logs_from, logs_to }),
    cycle_periods: listCyclePeriods(viewer, person),
    cycle_logs: listCycleLogs(viewer, person),
    ...(ownView ? { cycle_settings: readCycleSettings(viewer) } : {}),
    ...(fasting === undefined ? {} : { fasting }),
    prevention_due: listPreventionDue(viewer, person),
    labs: listLabReports(viewer, person),
    activities: listActivities(viewer, person),
    nutrition: readNutritionToday(viewer, person),
  } });
});

export default router;
