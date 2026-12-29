/**
 * Module: the vital readings a view holds (health)
 * Purpose: the health views load the readings of the period they show plus a few
 *          per type, not the whole history. This is the bookkeeping for that:
 *          which days a period needs, what is already in memory, how answers
 *          merge, and the unit counts the server sends along (`?latest=`).
 * Dependencies: utils/health-vitals.ts. No DOM.
 */

import { buildVitalBuckets, type VitalUnitCount } from '/utils/health-vitals.ts';
import { todayKey } from '/shared/date.ts';

/**
 * Readings of every type a view asks for besides its period. The recent list
 * shows 8; the rest covers deletes still pending or done since the load.
 */
export const VITAL_LATEST = 16;

/**
 * Days `from` to `to`. An end of today or later stays open (`null`), so a page
 * left open over midnight already holds the rows of the new day.
 */
export interface VitalSpan { from: string; to: string | null }

/**
 * The days the vitals page needs for a range and anchor: the chart's period,
 * and on a day the week the cards draw.
 */
export function vitalSpan(range: string, anchor: string | null | undefined, { today = todayKey() }: { today?: string } = {}): VitalSpan {
  const chart = buildVitalBuckets(range, anchor, 1, { today });
  const cards = range === 'day' ? buildVitalBuckets('week', anchor, 1, { today }) : chart;
  const from = cards.from < chart.from ? cards.from : chart.from;
  const to = cards.to > chart.to ? cards.to : chart.to;
  return { from, to: to >= today ? null : to };
}

export function spanCovered(spans: VitalSpan[], want: VitalSpan): boolean {
  return spans.some((s) => s.from <= want.from && (s.to === null || (want.to !== null && want.to <= s.to)));
}

/**
 * The list request. `measured_at` is text of varying shape and the server
 * compares it as text: `~` sorts behind every time of the last day.
 */
export function vitalsPath(person: number | null | undefined, { span, latest }: { span?: VitalSpan; latest?: number }): string {
  const query = [
    person ? `user_id=${encodeURIComponent(person)}` : '',
    latest ? `latest=${latest}` : '',
    span ? `from=${span.from}` : '',
    span?.to ? `to=${span.to}~` : '',
  ].filter(Boolean).join('&');
  return `/health/vitals${query ? `?${query}` : ''}`;
}

/** Both lists as one, in the server's order (newest first, then highest id). */
export function mergeVitalRows<T extends { id: number; measured_at?: string | null }>(held: T[], more: T[]): T[] {
  const byId = new Map([...held, ...more].map((row): [number, T] => [row.id, row]));
  return [...byId.values()].sort((a, b) => {
    const ka = String(a.measured_at);
    const kb = String(b.measured_at);
    if (ka === kb) return b.id - a.id;
    return ka < kb ? 1 : -1;
  });
}

/** The counts after `row` left (`step` -1) or came back (+1). */
export function countVital(counts: VitalUnitCount[] | null, row: { type?: string | null; unit?: string | null }, step: 1 | -1): VitalUnitCount[] | null {
  return counts && counts.map((c) => (c.type === row.type && c.unit === (row.unit ?? null) ? { ...c, count: c.count + step } : c));
}
