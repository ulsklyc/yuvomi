/**
 * Module: family sheet, list of members
 * Purpose: one row per account and what its menu does: edit, reset the layout, remove.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/member-layout-reset.ts,
 *          /utils/lit-draw.ts, /utils/row-action.ts, ./member-dialogs.ts, ./order.ts.
 */
import { html, nothing } from 'lit-html';
import { auth } from '/api.js';
import { t } from '/i18n.js';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { showToast } from '/utils/toast-show.ts';
import { bindResetLayoutButtons, resetLayoutMenuItem } from '/settings/member-layout-reset.ts';
import type { FamilyMember } from '/settings/family-users.ts';
import { avatar } from './avatar.ts';
import { familyRoleLabel, listNotice, metaLine, type Household } from './common.ts';
import { openEditMemberDialog } from './member-dialogs.ts';
import { orderableIds, orderedMembers, wireOrder } from './order.ts';

/**
 * One account.
 *
 * THE END OF THE ROW IS [More][handle] (D10, #2152; R22, D13): a tap on the row edits, the name is
 * the button and its surface covers the row (settings.css). Removing stands behind "More". A row
 * without a menu or a handle keeps the place free, so that the columns stay in line.
 * @param options.orderable the row has a place in the order of the household
 * @param options.aligned the list shows handles, this row or not
 */
export function memberRow(u: FamilyMember, currentUserId: number | undefined, { orderable = false, aligned = false, onEdit }: {
  orderable?: boolean; aligned?: boolean; onEdit?: () => void;
} = {}) {
  // A former account (#1381) keeps its row: entries go on naming the person. It cannot be edited
  // while deactivated, but reactivated as a member (#3782) or removed (deleted once nothing shared points to it).
  const former = Boolean(u.deactivated_at);
  const self = u.id === currentUserId;
  const menu = rowMenuHtml({
    id: `settings-member-menu-${u.id}`,
    label: t('common.moreActionsNamed', { name: u.display_name }),
    // Nobody removes the own account from the list of members (audit A2-25d).
    items: [
      resetLayoutMenuItem(u),
      former && !self ? {
        action: 'reactivate-member',
        icon: 'rotate-ccw',
        label: t('settings.reactivateMemberNamed', { name: u.display_name }),
        attrs: { 'data-reactivate-user': u.id, 'data-name': u.display_name },
      } : null,
      self ? null : {
        action: 'remove-member',
        icon: 'trash-2',
        danger: true,
        label: t('settings.removeMemberNamed', { name: u.display_name }),
        attrs: { 'data-delete-user': u.id, 'data-name': u.display_name },
      },
    ],
  });
  // The handle of the household order (#1644) is a button: it carries the arrow keys itself.
  const handle = orderable ? html`
      <button type="button" class="row-action settings-member__drag" data-member-handle="${u.id}"
              aria-label="${t('shopping.reorderHandle', { name: u.display_name })}"
              title="${t('shopping.reorderHandleHint')}">
        <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
      </button>`
    : aligned ? html`
      <span class="row-action settings-member__drag settings-member__drag--none" aria-hidden="true">
        <i data-lucide="grip-vertical" class="icon-md"></i>
      </span>` : nothing;
  const name = html`${u.display_name}${self ? html` <span class="settings-member__self">${t('settings.memberYou')}</span>` : nothing}`;
  return html`
    <li class="settings-member${former ? ' settings-member--former' : ''}${orderable ? ' settings-member--orderable' : ''}" data-id="${u.id}">
      ${avatar(u, 'sm')}
      <div class="settings-member__info">
        ${former
          ? html`<span class="settings-member__name" data-member-name>${name}</span>`
          : html`<button type="button" class="settings-member__name settings-member__open" data-edit-user="${u.id}" data-member-name aria-label="${t('common.editNamed', { name: u.display_name })}" @click=${onEdit}>${name}</button>`}
        ${metaLine([
          `@${u.username}`,
          // Accounts of the housekeeping carry the name of that role, not one of the family (audit A2-25e, #1723).
          u.is_worker ? t('housekeeping.workerRole') : familyRoleLabel(u.family_role),
          u.role === 'admin' && t('settings.systemAdminBadge'),
          former && t('settings.memberFormerBadge'),
        ])}
        ${/* No birthday here (R22, D13): it made every row three lines high and cut the name. */
          metaLine([u.phone && t('settings.memberPhoneMeta', { value: u.phone }), u.email])}
      </div>${menu ? foreign(menu) : html`<span class="settings-member__slot" aria-hidden="true"></span>`}${handle}
    </li>
  `;
}

/** Draws the list with fresh nodes - dragging moves the old ones - and wires it. */
export function renderMemberList(house: Household, focusId: number | null = null) {
  const { container, currentUser, users } = house;
  const list = container.querySelector<HTMLElement>('#members-list')!;
  const orderable = new Set(orderableIds(users, currentUser));
  container.querySelector<HTMLElement>('#members-order-hint')!.hidden = orderable.size === 0;
  // Sorted here although the server sorts too: a member just added hangs at the end of the array.
  draw(list, users.length
    ? html`${orderedMembers(users).map((u) => memberRow(u, currentUser?.id, {
      orderable: orderable.has(u.id), aligned: orderable.size > 0, onEdit: () => openEditMemberDialog(u, house),
    }))}`
    : listNotice(t('settings.familyEmpty')));
  installPopoverMenus(list);
  list.querySelectorAll<HTMLElement>('[data-reactivate-user]').forEach((button) => {
    button.addEventListener('click', () => reactivateMember(Number(button.dataset.reactivateUser), house));
  });
  list.querySelectorAll<HTMLElement>('[data-delete-user]').forEach((button) => {
    button.addEventListener('click', () => removeMember(Number(button.dataset.deleteUser), house));
  });
  bindResetLayoutButtons(container, currentUser);
  wireOrder(house);
  if (focusId != null) list.querySelector<HTMLElement>(`[data-member-handle="${focusId}"]`)?.focus();
}

const reactivating = new Set<number>();

/**
 * Asks and reactivates a former account as a member (#3782). Ended access
 * (sessions, tokens, feeds, recovery codes, notifications, reminders, outgoing
 * care grants, paused pocket-money plans) is not restored automatically.
 */
async function reactivateMember(id: number, { container, users, renderMembers }: Household) {
  if (reactivating.has(id)) return;
  const user = users.find((u) => u.id === id);
  const name = user?.display_name ?? '';
  if (!await confirmModal(t('settings.reactivateMemberConfirm', { name }), {
    confirmLabel: t('settings.reactivateMemberLabel'),
    // Housekeeping staff never signs in: the sentence about signing in again would be untrue.
    detail: user?.is_worker ? undefined : t('settings.reactivateMemberConfirmDetail', { name }),
  })) return;
  if (reactivating.has(id)) return;
  reactivating.add(id);
  try {
    const res = await auth.reactivateUser(id);
    if (!container.isConnected) return;
    const idx = users.findIndex((u) => u.id === id);
    if (idx !== -1 && res?.user) users[idx] = { ...users[idx], ...res.user };
    else if (idx !== -1) users[idx] = { ...users[idx], role: 'member', deactivated_at: null };
    showToast(t('settings.memberReactivatedToast', { name }), 'default');
    renderMembers();
    refocusAfterRender();
  } catch (err) {
    if (!container.isConnected) return;
    showToast(errorSentence(err), 'danger');
    const reason = (err as { data?: { reason?: string } } | null)?.data?.reason;
    if (reason === 'account_already_active' || reason === 'members_member_not_found') {
      const fresh = await auth.getUsers().catch(() => null);
      if (container.isConnected && Array.isArray(fresh?.data)) {
        users.splice(0, users.length, ...fresh.data);
        renderMembers();
      }
    }
  } finally {
    reactivating.delete(id);
  }
}

/**
 * Asks and removes. What becomes of the account is up to the server (#1381): with traces in shared
 * data it is deactivated, without any it is deleted. The question says both.
 */
async function removeMember(id: number, { users, renderMembers }: Household) {
  const name = users.find((u) => u.id === id)?.display_name ?? '';
  if (!await confirmModal(t('settings.removeMemberConfirm', { name }), {
    danger: true,
    confirmLabel: t('settings.removeMemberLabel'),
    detail: t('settings.removeMemberConfirmDetail', { name }),
  })) return;
  try {
    const res = await auth.deleteUser(id);
    const idx = users.findIndex((u) => u.id === id);
    if (res?.outcome === 'deactivated') {
      // Role and time as the server has set them; the next read brings its own.
      if (idx !== -1) users[idx] = { ...users[idx], role: 'member', deactivated_at: new Date().toISOString() };
      // The tasks stay assigned: the message names them, so there is something to hand over from (#3783).
      const said = [t('settings.memberDeactivatedToast', { name })];
      if (res.open_tasks?.length) {
        said.push(t('settings.memberDeactivatedOpenTasks', { titles: res.open_tasks.map((task: { title: string }) => task.title).join(', ') }));
      }
      showToast(said.join(' '), 'default');
    } else {
      if (idx !== -1) users.splice(idx, 1);
      showToast(t('settings.memberDeletedToast', { name }), 'default');
    }
    renderMembers();
    // The button the question gives the focus back to has just been drawn away.
    refocusAfterRender();
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  }
}
