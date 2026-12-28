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
import { SUMMARY_AREAS } from '../../services/health-fields.js';
import { HttpError } from '../../utils/http-error.js';
import { log, viewerId } from './helpers.js';
import { listVitals } from './vitals.js';
import { listMedications } from './medications.js';
import { listCyclePeriods, listCycleLogs, readCycleSettings } from './cycle.js';
import { readableFastingState } from './fasting.js';
import { listPreventionDue } from './prevention.js';
import { listLabReports } from './labs.js';
import { listActivities } from './activities.js';
import { readNutritionToday } from './nutrition.js';

export type SummaryArea = (typeof SUMMARY_AREAS)[number];
type SummaryContext = {
  req: any;
  viewer: number;
  query: Record<string, any>;
  person: { user_id: unknown };
  ownView: boolean;
};
export type SummaryReaders = Record<SummaryArea, (ctx: SummaryContext) => any>;

const DEFAULT_READERS: SummaryReaders = {
  vitals: ({ viewer, query }) => listVitals(viewer, {
    user_id: query.user_id,
    latest: query.vitals_latest,
    from: query.vitals_from,
    to: query.vitals_to,
  }),
  medications: ({ viewer, query }) => listMedications(viewer, {
    user_id: query.user_id,
    include: query.include,
    logs_from: query.logs_from,
    logs_to: query.logs_to,
  }),
  cycle_periods: ({ viewer, person }) => listCyclePeriods(viewer, person),
  cycle_logs: ({ viewer, person }) => listCycleLogs(viewer, person),
  cycle_settings: ({ viewer }) => readCycleSettings(viewer),
  fasting: ({ req }) => readableFastingState(req),
  prevention_due: ({ viewer, person }) => listPreventionDue(viewer, person),
  labs: ({ viewer, person }) => listLabReports(viewer, person),
  activities: ({ viewer, person }) => listActivities(viewer, person),
  nutrition: ({ viewer, person }) => readNutritionToday(viewer, person),
};

function parseAreas(raw: unknown): SummaryArea[] | null {
  if (raw === undefined || raw === '') return [...SUMMARY_AREAS];
  if (typeof raw !== 'string') return null;
  return [...new Set(raw.split(',').filter(Boolean))] as SummaryArea[];
}

export function createSummaryRouter(readers: SummaryReaders = DEFAULT_READERS) {
  const router = express.Router();

  // GET /summary?user_id=&areas=&include=schedules,logs&logs_from=&logs_to=&vitals_latest=&vitals_from=&vitals_to=
  router.get('/summary', validateRequest(), (req: any, res: any, next: any) => {
    const viewer = viewerId(req);
    // Only the named parameters reach a reader: `from`, `type` and the like filter
    // an area route, not the summary.
    const { user_id, areas: rawAreas, include, logs_from, logs_to, vitals_latest, vitals_from, vitals_to } = req.query;
    const requestedAreas = parseAreas(rawAreas);
    if (!requestedAreas) {
      return next(new HttpError(400, 'The request does not match the documented schema.', {
        reason: 'validation',
        fields: [{ path: 'query/areas', rule: 'type' }],
      }));
    }
    const ctx: SummaryContext = {
      req,
      viewer,
      query: { user_id, include, logs_from, logs_to, vitals_latest, vitals_from, vitals_to },
      person: { user_id },
      // The cycle settings have no person: they are the caller's own.
      ownView: !user_id || parseInt(user_id, 10) === viewer,
    };

    const data: Record<string, any> = {};
    const failed: SummaryArea[] = [];
    let attempted = 0;
    let lastError: unknown;

    for (const area of requestedAreas) {
      if (area === 'cycle_settings' && !ctx.ownView) continue;
      attempted += 1;
      try {
        const value = readers[area](ctx);
        if (area === 'vitals') {
          data.vitals = value.data;
          if (value.unit_counts) data.vital_unit_counts = value.unit_counts;
        } else if (value !== undefined) {
          data[area] = value;
        }
      } catch (err) {
        log.error(`Error reading health summary area ${area}:`, err instanceof Error ? err.message : err);
        failed.push(area);
        lastError = err;
      }
    }

    if (failed.length > 0 && failed.length === attempted) return next(lastError);
    res.json({ data, ...(failed.length ? { failed } : {}) });
  });

  return router;
}

export default createSummaryRouter();
