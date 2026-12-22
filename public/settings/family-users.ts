/**
 * Module: Family members for the settings sub-pages
 * Purpose: Loads the member list once per page view, for the assignee pickers
 *          of the sync sub-pages.
 *
 * It lives here rather than in one of the sub-pages, since the calendar
 * subscriptions were moved out of `sync-calendar` and both pages need the same
 * list. Two copies would mean two caches - and therefore two requests for the
 * same response as soon as someone switches between the sub-pages.
 *
 * MEMBERS ONLY (#1207): the list comes from `/family/members`, no longer from
 * the user administration `/auth/users`, which knows every account. Anyone
 * already entered as assignee stays selectable - otherwise the selection would
 * fall back to the first option on opening, and the next save would silently
 * enter someone else. Only for these cases is the account directory asked for
 * the name.
 *
 * Only successes are kept: a temporary error must not cement the whole session
 * with empty pickers.
 */

import { api } from '/api.js';
import { withChosenPeople } from '/utils/people-picker.ts';

export type FamilyUser = { id: number; display_name: string };

let cachedMembers: FamilyUser[] | null = null;
let cachedDirectory: FamilyUser[] | null = null;

async function members(): Promise<FamilyUser[]> {
  if (cachedMembers) return cachedMembers;
  try {
    cachedMembers = (await api.get('/family/members')).data ?? [];
    return cachedMembers!;
  } catch {
    return [];
  }
}

async function directory(): Promise<FamilyUser[]> {
  if (cachedDirectory) return cachedDirectory;
  try {
    cachedDirectory = (await api.get('/auth/users')).data ?? [];
    return cachedDirectory!;
  } catch {
    return [];
  }
}

/**
 * @param currentIds  whoever is already in the field
 */
export async function loadFamilyUsers(...currentIds: Array<number | string | null | undefined>): Promise<FamilyUser[]> {
  const list = await members();
  const missing = currentIds
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0 && !list.some((person) => Number(person.id) === id));
  if (!missing.length) return list;
  const accounts = await directory();
  return withChosenPeople(list, accounts.filter((account) => missing.includes(Number(account.id)))) as FamilyUser[];
}
