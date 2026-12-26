/**
 * The split group this account last recorded an expense in, on this device (#2592): the
 * preselection of the group field in the handover and in a new budget entry.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { accountKey } from '/utils/account-storage.ts';

const BASE = 'yuvomi-split-last-group';
type UserId = number | null | undefined;

export function lastGroupId(userId: UserId): number | null {
  const key = accountKey(BASE, userId);
  try {
    return (key && Number(localStorage.getItem(key))) || null;
  } catch {
    return null;
  }
}

export function rememberGroup(id: number, userId: UserId) {
  const key = accountKey(BASE, userId);
  if (!key) return;
  try {
    localStorage.setItem(key, String(id));
  } catch {
    // Private mode or full storage: the first group is preselected instead.
  }
}

/** The group to preselect among `groups`: the last one used, else the first. */
export function preferredGroup<T extends { id: number }>(groups: T[], userId: UserId): T | undefined {
  const last = lastGroupId(userId);
  return groups.find((g) => g.id === last) ?? groups[0];
}
