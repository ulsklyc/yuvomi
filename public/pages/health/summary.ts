/**
 * One request for all areas on entry (GET /health/summary, #2360).
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 *
 * Each key of the answer is the answer of one area route, so a reader takes it
 * from here and asks the area route itself when the summary has nothing for it
 * (the request failed, or the key is left out). Only entering asks the summary:
 * a reload after a write asks the area routes as before.
 */

import { api } from '/api.js';
import { OVERVIEW_ADHERENCE_DAYS } from './views/overview-model.ts';
import { medPlanParams } from './views/meds.ts';

export type HealthSummary = Partial<Record<string, any>> | null;
/** Reads the `data` of one area: the summary key, or else the area route. */
export type AreaRead = (key: string, path: string) => Promise<any>;

const pending = new Map<string, Promise<HealthSummary>>();

/**
 * The overview and the area list ask at the same moment and share one request:
 * the overview asks first and `fresh`, the list joins. The overview never takes
 * a request already under way, its data would be older than the load that
 * settles open dose attempts (#2069).
 */
export function loadHealthSummary(userId: number | null = null, { fresh = false } = {}): Promise<HealthSummary> {
  const path = `/health/summary?${userId ? `user_id=${encodeURIComponent(userId)}&` : ''}${medPlanParams(OVERVIEW_ADHERENCE_DAYS)}`;
  const running = fresh ? undefined : pending.get(path);
  if (running) return running;
  const request: Promise<HealthSummary> = api.get(path)
    .then((res: { data?: HealthSummary } | null) => res?.data ?? null, () => null)
    .finally(() => { if (pending.get(path) === request) pending.delete(path); });
  pending.set(path, request);
  return request;
}

export const readRoute: AreaRead = async (_key, path) => (await api.get(path)).data;

/**
 * With `ownerId` the lists of the summary are cut to that person's rows: the
 * summary was asked without a person, `path` asks for one. A route's answer is
 * taken as it comes.
 */
export function readSummary(summary: Promise<HealthSummary>, ownerId: number | null = null): AreaRead {
  return async (key, path) => {
    const data = await summary;
    if (!data || !(key in data)) return readRoute(key, path);
    const value = data[key];
    return ownerId != null && Array.isArray(value) ? value.filter((row) => row.user_id === ownerId) : value;
  };
}
