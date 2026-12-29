/**
 * One request for all areas on entry (GET /health/summary, #2360).
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 *
 * Each key of the answer is the answer of one area route, so a reader takes it
 * from here and asks the area route itself when the summary has nothing for it
 * (the request failed, or the key is left out). After a 403 or 429 it does not:
 * the area routes would be refused too. Only entering asks the summary: a reload
 * after a write asks the area routes as before.
 *
 * Every request here names the person, the own account too (#3501): without
 * `user_id` the list routes also answer what others share or what one cares for.
 */

import { api } from '/api.js';
import { healthState } from './state.ts';
import { OVERVIEW_ADHERENCE_DAYS } from './views/overview-model.ts';
import { medPlanParams } from './views/meds.ts';
import { todayKey } from '/shared/date.ts';
import { vitalSpan } from '/utils/health-vitals-window.ts';

export type HealthSummary = Partial<Record<string, any>> | null;
/** The answer of one area: from its summary key, or else from the area route. */
export type AreaRead = (key: string, path: string) => Promise<{ data?: any; unit_counts?: any }>;

/** The readings entering needs: the month the tiles draw, and per type the latest and the one before. */
export const overviewVitals = () => ({ span: vitalSpan('month', todayKey()), latest: 2 });

/** The same choice as summary parameters; without them the summary would carry the whole history. */
function vitalParams() {
  const { span, latest } = overviewVitals();
  return `vitals_latest=${latest}&vitals_from=${span.from}${span.to ? `&vitals_to=${span.to}~` : ''}`;
}

/** Requests under way, per signed-in account and path: a sign-out reloads nothing. */
const pending = new Map<string, Promise<HealthSummary>>();

/**
 * The overview and the area list ask at the same moment and share one request:
 * the overview asks first and `fresh`, the list joins. The overview never takes
 * a request already under way, its data would be older than the load that
 * settles open dose attempts (#2069).
 */
export function loadHealthSummary(
  userId: number | null,
  { fresh = false, areas }: { fresh?: boolean; areas?: string[] } = {},
): Promise<HealthSummary> {
  const areaQuery = areas?.length ? `areas=${areas.map(encodeURIComponent).join(',')}&` : '';
  const path = `/health/summary?${userId ? `user_id=${encodeURIComponent(userId)}&` : ''}${areaQuery}${medPlanParams(OVERVIEW_ADHERENCE_DAYS)}&${vitalParams()}`;
  const key = `${healthState.healthUser?.id} ${path}`;
  const running = fresh ? undefined : pending.get(key);
  if (running) return running;
  const request: Promise<HealthSummary> = api.get(path)
    .then((res: { data?: HealthSummary; failed?: string[] } | null) => {
      if (Array.isArray(res?.failed) && res.failed.length) {
        console.warn('[Health] summary failed areas:', res.failed);
      }
      return res?.data ?? null;
    }, (err: { status?: number }) => {
      console.warn('[Health] summary:', err);
      if (err?.status === 403 || err?.status === 429) throw err;
      return null;
    })
    .finally(() => { if (pending.get(key) === request) pending.delete(key); });
  // Nobody may read it (the list of another person asks nothing): no unhandled rejection then.
  request.catch(() => {});
  pending.set(key, request);
  return request;
}

export const readRoute: AreaRead = async (_key, path) => api.get(path);

export function readSummary(summary: Promise<HealthSummary>): AreaRead {
  return async (key, path) => {
    const data = await summary;
    if (!data || !(key in data)) return readRoute(key, path);
    return { data: data[key], ...(key === 'vitals' ? { unit_counts: data.vital_unit_counts } : {}) };
  };
}
