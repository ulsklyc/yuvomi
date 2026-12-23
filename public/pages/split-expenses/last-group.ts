/**
 * The split group an expense was last recorded in, on this device (#2592): the
 * preselection of the group field in the handover and in a new budget entry.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

const KEY = 'yuvomi-split-last-group';

export function lastGroupId(): number | null {
  try {
    return Number(localStorage.getItem(KEY)) || null;
  } catch {
    return null;
  }
}

export function rememberGroup(id: number) {
  try {
    localStorage.setItem(KEY, String(id));
  } catch {
    // Private mode or full storage: the first group is preselected instead.
  }
}

/** The group to preselect among `groups`: the last one used, else the first. */
export function preferredGroup<T extends { id: number }>(groups: T[]): T | undefined {
  const last = lastGroupId();
  return groups.find((g) => g.id === last) ?? groups[0];
}
