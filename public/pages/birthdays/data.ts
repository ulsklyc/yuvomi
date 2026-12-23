/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { api } from '/api.js';
import { setNavBadge, BIRTHDAY_BADGE_DAYS } from '/utils/nav-badges.ts';
import { state } from './state.ts';
import type { Birthday, BirthdayCountdownFields } from './types.ts';

function sortByProximity(list: Birthday[]) {
  return [...list].sort((a, b) =>
    (a.days_until ?? 9999) - (b.days_until ?? 9999) || a.name.localeCompare(b.name));
}

export function filteredBirthdays() {
  const q = state.query.trim().toLowerCase();
  const mineOnly = state.onlyMine && state.currentUserId != null;
  const list = state.birthdays.filter((birthday) => {
    if (mineOnly) {
      const namesMe = (birthday.people ?? []).some((p) => Number(p.id) === Number(state.currentUserId));
      if (!namesMe) return false;
    }
    if (!q) return true;
    return birthday.name.toLowerCase().includes(q)
      || (birthday.notes || '').toLowerCase().includes(q);
  });
  return sortByProximity(list);
}

export async function loadData() {
  const [res, membersRes] = await Promise.all([
    api.get('/birthdays'),
    api.get('/family/members').catch(() => ({ data: [] })),
  ]);
  state.birthdays = res.data ?? [];
  state.members = membersRes.data ?? [];
  updateBirthdayBadge();
}

/**
 * How many birthday or name-day occurrences are imminent?
 * The server computes both distances (`hydrateBirthday`); this function only
 * applies the cutoff, so `/dashboard` uses the same rule for its initial count.
 * One person may count twice because the badge describes occurrences, not people.
 */
export function countBirthdaysSoon(birthdays: BirthdayCountdownFields[]) {
  return birthdays.reduce((count, birthday) => count
    + ((birthday.days_until ?? 9999) <= BIRTHDAY_BADGE_DAYS ? 1 : 0)
    + ((birthday.name_day_days_until ?? 9999) <= BIRTHDAY_BADGE_DAYS ? 1 : 0), 0);
}

export function updateBirthdayBadge() {
  // Nachricht, kein Alarm (Valenz siehe nav-badges.js).
  setNavBadge('/birthdays', countBirthdaysSoon(state.birthdays), undefined, 'accent');
}
