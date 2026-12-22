/**
 * Module: Default people of a sync source in a list row (#1897, #1221)
 * Purpose: A calendar (Google, CalDAV) and a reminder list each carry a SET of
 *          default people. Their row held a picker for one person; a chip picker
 *          would have stretched every row over two to three lines, and a list
 *          with ten calendars would no longer be manageable.
 *
 * THE ROW STAYS A ROW. The button stands where the picker stood, looks like it
 * and names the people ("Anna, Ben"). It opens the shared popover menu
 * (popover-menu.js: top layer, light dismiss, Esc, arrow keys, position at the
 * button) with a switch per person (`menuitemcheckbox`, tick at the end) - the
 * same vocabulary as the view switches of the tool menus.
 *
 * EVERY TICK SAVES IMMEDIATELY, as the selection in the field did before: one
 * click adds a person or removes them, and the menu closes like any menu. The
 * order is that of the choice; the first person becomes the primary assignment of
 * a new appointment (their colour); whoever joins later stands at the back.
 *
 * THE PANEL STANDS NEXT TO THE ROW, NOT IN IT: the calendar row is a `<label>`
 * around the sync tick. A click on the padding of a panel inside it would have
 * toggled the calendar.
 *
 * Dependencies: /i18n.js, /utils/popover-menu.ts, /settings/family-users.ts,
 * /components/user-multi-select.js.
 */

import { t } from '/i18n.js';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { loadFamilyUsers } from '/settings/family-users.ts';
import { sharedSurname } from '/components/user-multi-select.js';

type AssigneeMenuOptions = {
  currentIds: number[];
  save?: (ids: number[]) => Promise<unknown>;
  id?: string;
  triggerClass?: string;
  host: HTMLElement;
  onError?: (err: unknown) => void;
  onSaved?: () => void;
};

let menuSeq = 0;

function icon(name: string, extraClass = '', size = 'icon-md'): HTMLElement {
  const i = document.createElement('i');
  i.dataset.lucide = name;
  i.className = `${size}${extraClass ? ` ${extraClass}` : ''}`;
  i.setAttribute('aria-hidden', 'true');
  return i;
}

/**
 * The set a button currently carries.
 */
export function assigneeIdsOf(trigger: HTMLElement | null): number[] {
  const raw = trigger?.dataset?.assigneeIds ?? '';
  return raw ? raw.split(',').map(Number).filter((id) => Number.isInteger(id) && id > 0) : [];
}

/**
 * The people as a short text for the button: nobody, or the names in the order
 * of choice.
 */
export function assigneeSummary(ids: number[], names: Map<number, string>): string {
  if (!ids.length) return t('settings.sync.defaultAssigneeNone');
  return ids.map((id) => names.get(id) ?? '?').join(', ');
}

/**
 * The new set after a click on a person: added (at the back) or removed.
 */
export function toggleAssignee(ids: number[], id: number): number[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

/**
 * Builds button and menu. The caller puts the button into the row and the panel
 * next to it (`host`).
 *
 * IN A FORM (creating and editing subscriptions, import) it is the same button in
 * the field row; `save` only remembers the choice there, it is saved with the
 * form. The current set is always in `data-assignee-ids` on the button.
 *
 * @param opts
 * @param opts.currentIds  the saved people
 * @param [opts.save]      saves the new set; throws on error
 * @param [opts.id]        id of the button (for `<label for>` in the form)
 * @param [opts.triggerClass] class of the button; default: the field of the calendar row
 * @param opts.host       where the panel goes (outside a `<label>`)
 * @param [opts.onError]
 * @param [opts.onSaved]
 * @returns the button
 */
export function buildAssigneeMenu({
  currentIds, save = async () => {}, host, onError, onSaved, id: triggerId, triggerClass = 'caldav-calendar-assignee',
}: AssigneeMenuOptions): HTMLButtonElement {
  let ids = (currentIds ?? []).map(Number).filter((id) => Number.isInteger(id) && id > 0);
  // Short on the button, full in the accessible name: if everyone carries the same
  // surname, only the first name stands on the button - as in the chips of the
  // people picker (R19, sharedSurname).
  const names = new Map<number, string>();
  const fullNames = new Map<number, string>();
  const id = `assignee-menu-${++menuSeq}`;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = `${triggerClass} assignee-menu__trigger popover-menu__trigger`;
  if (triggerId) trigger.id = triggerId;
  trigger.setAttribute('popovertarget', id);
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  const text = document.createElement('span');
  text.className = 'assignee-menu__text';
  text.textContent = t('common.loading');
  // The person glyph at the front says what "None" refers to - in the row of a
  // reminder list the button stands next to the module choice, not under a label.
  trigger.append(
    icon('users', 'assignee-menu__glyph', 'icon-sm'),
    text,
    icon('chevron-down', 'assignee-menu__chevron', 'icon-sm'),
  );
  trigger.disabled = true;
  trigger.dataset.assigneeIds = ids.join(',');

  const panel = document.createElement('div');
  panel.className = 'popover-menu';
  panel.id = id;
  panel.setAttribute('popover', '');
  panel.setAttribute('role', 'menu');
  panel.setAttribute('aria-label', t('settings.sync.defaultAssignees'));
  host.appendChild(panel);
  installPopoverMenus(host);

  // The button says who applies; its accessible name adds the question.
  const render = () => {
    trigger.dataset.assigneeIds = ids.join(',');
    text.textContent = assigneeSummary(ids, names);
    trigger.title = `${t('settings.sync.defaultAssignees')}: ${assigneeSummary(ids, fullNames)}`;
    trigger.setAttribute('aria-label', trigger.title);
    for (const item of panel.querySelectorAll<HTMLElement>('[data-user-id]')) {
      const on = ids.includes(Number(item.dataset.userId));
      item.setAttribute('aria-checked', String(on));
      item.querySelector('.popover-menu__item-check')?.classList.toggle('popover-menu__item-check--hidden', !on);
    }
  };

  // Clicks on the button do not belong to the enclosing label (sync tick).
  ['click', 'mousedown'].forEach((ev) => trigger.addEventListener(ev, (e) => e.stopPropagation()));

  loadFamilyUsers(...ids).then((users) => {
    const surname = sharedSurname(users);
    for (const user of users) {
      const full = String(user.display_name ?? '').trim();
      fullNames.set(Number(user.id), full);
      names.set(Number(user.id), surname && full.endsWith(` ${surname}`) ? full.slice(0, -(surname.length + 1)) : full);
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'popover-menu__item';
      item.setAttribute('role', 'menuitemcheckbox');
      item.dataset.userId = String(user.id);
      const label = document.createElement('span');
      label.textContent = user.display_name;
      item.append(icon('user'), label, icon('check', 'popover-menu__item-trail popover-menu__item-check'));
      panel.appendChild(item);
    }
    window.lucide?.createIcons({ el: panel });
    window.lucide?.createIcons({ el: trigger });
    trigger.disabled = false;
    render();
  });

  let saving = false;
  panel.addEventListener('click', async (event) => {
    const item = (event.target as Element | null)?.closest?.('[data-user-id]') as HTMLElement | null | undefined;
    if (!item || saving) return;
    const before = ids;
    ids = toggleAssignee(ids, Number(item.dataset.userId));
    render();
    // NOT `disabled`: the menu closes and hands the focus back to the button - a
    // disabled button does not take it, and the keyboard would then stand at the
    // top of the page. A second tick waits instead.
    saving = true;
    trigger.setAttribute('aria-busy', 'true');
    try {
      await save(ids);
      onSaved?.();
    } catch (err) {
      ids = before;
      render();
      onError?.(err);
    } finally {
      saving = false;
      trigger.removeAttribute('aria-busy');
    }
  });

  return trigger;
}
