/**
 * Routines (#1713): what a recurrence rule means for a task that is a routine.
 * Shared, so the server that moves a routine on and the tab that sorts by
 * urgency read the same rule the same way.
 */

function parts(rule: string): { freq: string; interval: number; days: number } {
  const map = new Map(String(rule).replace(/^RRULE:/i, '').split(';')
    .map((segment) => segment.split('=') as [string, string])
    .map(([key, value]) => [key.toUpperCase(), String(value ?? '').toUpperCase()]));
  return {
    freq: map.get('FREQ') ?? '',
    interval: Math.max(1, Number.parseInt(map.get('INTERVAL') ?? '1', 10) || 1),
    days: (map.get('BYDAY') ?? '').split(',').filter(Boolean).length,
  };
}

/** Days between two turns, roughly: only used to compare routines with each other. */
export function routinePeriodDays(rule: string): number {
  const { freq, interval, days } = parts(rule);
  if (freq === 'DAILY') return days ? 1 : interval;
  if (freq === 'WEEKLY') return (7 * interval) / Math.max(1, days);
  if (freq === 'YEARLY') return 365 * interval;
  return 30 * interval;
}

/**
 * The longest lead a reminder can have and still ring: a routine that moves on
 * reaches a turn only when the one before has passed, so a time further ahead
 * than the longest gap between two turns is over by then. No limit for a
 * routine that waits.
 */
export function routineLeadLimitDays(rule: string): number {
  if (!routineMovesOn(rule)) return Infinity;
  const { freq, interval, days } = parts(rule);
  if (days === 7) return 1;
  return freq === 'DAILY' && !days ? interval : 7;
}

/**
 * Comes round at least once a week: a missed day is let go and the routine moves
 * on to its next turn. Anything longer stays where it is until it is done, and
 * counts its next turn from that day, so a six-monthly chore is not lost.
 */
export function routineMovesOn(rule: string): boolean {
  const { freq, interval, days } = parts(rule);
  if (freq === 'DAILY') return days > 0 || interval <= 7;
  return freq === 'WEEKLY' && interval === 1;
}
