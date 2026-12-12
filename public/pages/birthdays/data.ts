/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { api } from '/api.js';
import { setNavBadge, BIRTHDAY_BADGE_DAYS } from '/utils/nav-badges.js';
import { state } from './state.ts';
import type { Birthday, BirthdayCountdownFields } from './types.ts';

function sortByProximity(list: Birthday[]) {
  return [...list].sort((a, b) =>
    (a.days_until ?? 9999) - (b.days_until ?? 9999) || a.name.localeCompare(b.name));
}

export function filteredBirthdays() {
  const q = state.query.trim().toLowerCase();
  const list = !q ? state.birthdays : state.birthdays.filter((birthday) =>
    birthday.name.toLowerCase().includes(q) ||
    (birthday.notes || '').toLowerCase().includes(q)
  );
  return sortByProximity(list);
}

export async function loadData() {
  const res = await api.get('/birthdays');
  state.birthdays = res.data ?? [];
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
