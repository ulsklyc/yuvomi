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

// What the family sheet (settings/pages/admin-family.ts) reads from the server.
export type AvatarFields = {
  display_name?: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
};

export type FamilyMember = AvatarFields & {
  id: number;
  display_name: string;
  username?: string | null;
  role?: string | null;
  family_role?: string | null;
  phone?: string | null;
  email?: string | null;
  birth_date?: string | null;
  birth_year_unknown?: boolean | number;
  sso_only?: boolean | null;
  is_worker?: boolean | number;
  is_household_member?: boolean | number;
  deactivated_at?: string | null;
  sort_order?: number | null;
  homeassistant_user_id?: string | null;
};

export type FamilyInvite = {
  id: number;
  family_role?: string | null;
  display_name?: string | null;
  username?: string | null;
  email?: string | null;
  role?: string | null;
  expires_at?: string | null;
};

type PermissionCatalogEntry = { key: string; labelKey: string; default?: string };

export type PermissionCatalog = {
  modules?: PermissionCatalogEntry[];
  capabilities?: PermissionCatalogEntry[];
  defaults?: { capability?: string };
  invitePresets?: { restrictedModules?: string[] };
};

export type RoleProfile = {
  modules?: Record<string, string>;
  capabilities?: Record<string, string>;
};

type TwoFactorMember = { enabled?: boolean; display_name?: string };
export type TwoFactorOverview = { required?: boolean; data: TwoFactorMember[] };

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
