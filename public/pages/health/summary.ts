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

export type HealthSummary = Partial<Record<string, any>> | null;
/** Reads the `data` of one area: the summary key, or else the area route. */
export type AreaRead = (key: string, path: string) => Promise<any>;

/** Requests under way, per signed-in account and path: a sign-out reloads nothing. */
const pending = new Map<string, Promise<HealthSummary>>();

/**
 * The overview and the area list ask at the same moment and share one request:
 * the overview asks first and `fresh`, the list joins. The overview never takes
 * a request already under way, its data would be older than the load that
 * settles open dose attempts (#2069).
 */
export function loadHealthSummary(userId: number | null, { fresh = false } = {}): Promise<HealthSummary> {
  const path = `/health/summary?${userId ? `user_id=${encodeURIComponent(userId)}&` : ''}${medPlanParams(OVERVIEW_ADHERENCE_DAYS)}`;
  const key = `${healthState.healthUser?.id} ${path}`;
  const running = fresh ? undefined : pending.get(key);
  if (running) return running;
  const request: Promise<HealthSummary> = api.get(path)
    .then((res: { data?: HealthSummary } | null) => res?.data ?? null, (err: { status?: number }) => {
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

export const readRoute: AreaRead = async (_key, path) => (await api.get(path)).data;

export function readSummary(summary: Promise<HealthSummary>): AreaRead {
  return async (key, path) => {
    const data = await summary;
    return data && key in data ? data[key] : readRoute(key, path);
  };
}
