// What the plan pages share: whose plans are shown, the chips to change that, and how often a plan repeats.
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { currentUserId, members, personDiscHtml, state } from './shared.ts';
import { planData } from './plan-store.ts';

// The person whose plans and subjects are shown.
let chosen: number | null = null;

export const planPeople = () => (members.length ? members : state.users).filter((person) => Number.isFinite(Number(person.id)));

// Whose plans can be looked at: also someone who left the household and still owns a rhythm or a
// plan - nobody else's page would show it, and it has to be switched off and deleted somewhere.
function shownPeople() {
  const people = planPeople();
  const listed = new Set(people.map((person) => Number(person.id)));
  const owners = new Set([...state.patterns, ...planData.plans].map((row) => Number(row.user_id)));
  return [...people, ...state.users.filter((user) => !listed.has(Number(user.id)) && owners.has(Number(user.id)))];
}

export function planPerson() {
  const people = shownPeople();
  const found = people.find((person) => Number(person.id) === chosen) ?? people.find((person) => Number(person.id) === Number(currentUserId)) ?? people[0];
  return Number(found?.id ?? currentUserId);
}

export const choosePlanPerson = (id: number | null) => { chosen = id; };

export function personChipsHtml(action: string, selected: number) {
  const people = shownPeople();
  if (people.length < 2) return '';
  return `<div class="sp-people" role="group" aria-label="${esc(t('schedule.owner'))}">${people.map((person) => {
    const on = Number(person.id) === selected;
    return `<button type="button" class="filter-chip${on ? ' filter-chip--active' : ''}" data-action="${action}" data-id="${person.id}" aria-pressed="${on}">${personDiscHtml(person, { size: 24 })}${esc(person.display_name)}</button>`;
  }).join('')}</div>`;
}

export const repeatText = (weeks: number) => (weeks === 1 ? t('schedule.plans.everyWeek') : t('schedule.plans.everyNWeeks', { count: weeks }));
