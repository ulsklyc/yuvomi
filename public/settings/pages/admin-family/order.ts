/**
 * Module: family sheet, order of the household (#1644)
 * Purpose: who has a place, dragging and the arrow keys, and saving the order.
 * Dependencies: /api.js, /utils/member-order.ts, /utils/sortable.ts, ./common.ts.
 */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { sortMembers } from '/utils/member-order.ts';
import { makeSortable } from '/utils/sortable.ts';
import { vibrate } from '/utils/tactile.ts';
import { showToast } from '/utils/toast-show.ts';
import type { FamilyMember } from '/settings/family-users.ts';
import type { SettingsUser } from '/settings/registry.ts';
import type { Household } from './common.ts';

/** The rows as the list shows them: the active ones, then the former ones, each in the household order. */
export function orderedMembers(users: FamilyMember[]) {
  return [...sortMembers(users.filter((u) => !u.deactivated_at)), ...sortMembers(users.filter((u) => u.deactivated_at))];
}

/**
 * Who can be ordered? Only an admin orders, and only members of the household have a place:
 * `is_household_member` comes from the server and is the very set `PATCH /family/members/reorder`
 * takes. One member alone has no order, so there is no handle that does nothing.
 */
export function orderableIds(users: FamilyMember[], currentUser: SettingsUser | null) {
  if (currentUser?.role !== 'admin') return [];
  const ids = users.filter((u) => u.is_household_member && !u.deactivated_at).map((u) => u.id);
  return ids.length > 1 ? ids : [];
}

/** The ids after one step; the same array where it goes no further. */
export function movedOrder(ids: number[], id: number, delta: number) {
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from === -1 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

const listOf = ({ container }: Household) => container.querySelector<HTMLElement>('#members-list')!;
const idOf = (row: HTMLElement) => Number(row.dataset.id);
const orderableRows = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>(':scope > .settings-member--orderable')];
const nameOf = ({ users }: Household, row: HTMLElement) => users.find((u) => u.id === idOf(row))?.display_name ?? '';

/** Place and total in the label of a handle: all that the focused handle can say. */
function labelHandles(house: Household) {
  const rows = orderableRows(listOf(house));
  rows.forEach((row, idx) => {
    row.querySelector('.settings-member__drag')?.setAttribute('aria-label',
      `${t('shopping.reorderHandle', { name: nameOf(house, row) })}, ${t('shopping.reorderPosition', { index: idx + 1, total: rows.length })}`);
  });
}

function announce(house: Household, row: HTMLElement) {
  const rows = orderableRows(listOf(house));
  const idx = rows.indexOf(row);
  if (idx === -1) return;
  // The sentence of the category manager and the shopping list.
  house.container.querySelector('#members-order-announce')!.textContent = t('category.reorderAnnounce', {
    name: nameOf(house, row), position: idx + 1, total: rows.length,
  });
}

/** Saves the order as it stands NOW, whole: the route takes all members together. */
async function sendOrder(house: Household) {
  const { users } = house;
  const order = orderableRows(listOf(house)).map(idOf);
  try {
    const res = await api.patch('/family/members/reorder', { order });
    // The list lives on between two reads, and the next drawing sorts by these places.
    const places = new Map<number, number | null>((res?.data ?? []).map((member: { id: number; sort_order?: number | null }) => [member.id, member.sort_order ?? null]));
    users.forEach((u, idx) => {
      if (places.has(u.id)) users[idx] = { ...u, sort_order: places.get(u.id) };
    });
    return true;
  } catch {
    // What failed is always the same here, so the app says it in its own words.
    showToast(t('quickLinks.orderError'), 'danger');
    return false;
  }
}

/** The save under way; `again`: the list has moved since it left. */
let saving: { again: boolean } | null = null;

/**
 * The one way to save, for dragging and for the keys: both have moved the row before.
 *
 * ONE REQUEST AT A TIME. Two presses in quick succession would send two at once, and which one
 * counts would be up to their arrival. Moves during a save become ONE more, with the order of then.
 */
async function saveOrder(house: Household, movedRow: HTMLElement) {
  labelHandles(house);
  announce(house, movedRow);
  if (saving) { saving.again = true; return; }

  const run = { again: false };
  saving = run;
  let ok = true;
  try {
    do {
      run.again = false;
      ok = await sendOrder(house);
    } while (run.again && ok);
  } finally {
    saving = null;
  }
  // Back to what is stored after a failure. After a success only if the list stands differently
  // than sorted: with the first order, accounts without a place move behind the members. The focus
  // stays on the handle it is on now, or working with the keys would end here.
  const shown = [...listOf(house).querySelectorAll<HTMLElement>(':scope > .settings-member')].map(idOf);
  const wanted = orderedMembers(house.users).map((u) => u.id);
  if (!ok || shown.join() !== wanted.join()) {
    house.renderMembers(Number((document.activeElement as HTMLElement | null)?.dataset?.memberHandle) || null);
  }
}

/** Moves a row by one place among those with an order and keeps the focus on its handle. */
function moveRow(row: HTMLElement, delta: number, house: Household) {
  const list = listOf(house);
  const rows = orderableRows(list);
  const ids = rows.map(idOf);
  if (movedOrder(ids, idOf(row), delta) === ids) return;
  const target = rows[rows.indexOf(row) + delta];
  list.insertBefore(row, delta < 0 ? target : target.nextSibling);
  vibrate(15);
  row.querySelector<HTMLElement>('.settings-member__drag')?.focus();
  saveOrder(house, row);
}

/** The arrow keys, once per list: drawing it again changes only what is in it. */
export function wireOrderKeys(house: Household) {
  listOf(house).addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const row = (e.target as Element).closest('.settings-member__drag')?.closest<HTMLElement>('.settings-member');
    if (!row) return;
    e.preventDefault();
    moveRow(row, e.key === 'ArrowUp' ? -1 : 1, house);
  });
}

type Dragging = { sortable: { destroy: () => void } | null };
/** Dragging in the list as it was drawn last. */
let dragging: Dragging | null = null;

/** Dragging, after every drawing. Whoever may not order gets neither a handle nor a gesture. */
export function wireOrder(house: Household) {
  try { dragging?.sortable?.destroy(); } catch { /* already gone */ }
  dragging = null;
  if (!orderableIds(house.users, house.currentUser).length) return;
  labelHandles(house);

  const mine: Dragging = { sortable: null };
  dragging = mine;
  const list = listOf(house);
  makeSortable(list, {
    handle: '.settings-member__drag',
    draggable: '.settings-member--orderable',
    onEnd: (evt) => { saveOrder(house, evt.item); },
  }).then((instance) => {
    // The list may have been drawn again while the library loaded.
    if (dragging === mine && list.isConnected) mine.sortable = instance;
    else instance?.destroy?.();
  }).catch(() => { /* without the library the keys remain */ });
}
