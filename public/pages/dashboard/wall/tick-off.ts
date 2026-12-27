/**
 * Module: ticking a task off on the wall (#3475)
 * Purpose: on a paired wall tablet a tap on a task asks who did it and completes it for that
 *          person - the same write the tasks page of the tablet uses.
 * Dependencies: /api.js, /utils/popover-menu.ts, ../markup.ts
 *
 * ONLY ON A PAIRED DISPLAY. A wall that runs in a member's own session stays what it was: a
 * picture. Whoever passes by would act in that member's name there, and the server could not tell.
 * The list of people is the switch: it is empty everywhere else, and without it no task is drawn
 * as a button.
 */
import { t } from '/i18n.js';
import { api } from '/api.js';
import { html } from 'lit-html';
import { installPopoverMenus, showPopoverMenuAt } from '/utils/popover-menu.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { seriesDoneText } from '/utils/task-fields.ts';
import { showToast } from '/utils/toast-show.ts';
import { draw } from '../markup.ts';
import type { Markup } from '../markup.ts';

/** A person the server lets tick off on this display (`GET /displays/people`). */
export interface WallPerson {
  id: number;
  display_name: string;
}

const MENU_ID = 'wall-tick-menu';
/** As long as the receipts of the tasks page: a name and a date want to be read. */
const RECEIPT_MS = 5000;

/**
 * Who may tick off here; empty for everyone who is not a paired display. `null` says the answer
 * did not come - the caller keeps what it had.
 */
export async function loadWallPeople(user: { access_scope?: string | null } | null | undefined): Promise<WallPerson[] | null> {
  if (user?.access_scope !== 'display') return [];
  try {
    const { data } = await api.get('/displays/people');
    return (data ?? []).filter((p: WallPerson & { can_tick_off?: boolean }) => p.can_tick_off);
  } catch {
    return null;
  }
}

/** A task title as the button that ticks the task off. Its row must be `position: relative`. */
export function tickButton(taskId: number | string, title: Markup) {
  return html`<button type="button" class="wall-tick" data-task-id=${String(taskId)} aria-haspopup="menu">${title}</button>`;
}

/** Is the menu that asks for the person open? Then Escape belongs to it, not to the wall. */
export function wallMenuOpen(): boolean {
  try {
    return Boolean(globalThis.document?.getElementById?.(MENU_ID)?.matches(':popover-open'));
  } catch {
    return false; // no popover API, no open popover
  }
}

/**
 * Wires the task buttons of one drawn wall.
 *
 * THE FIRST TAP ON A RESTING WALL COUNTS, unlike the one on a timer button: it opens a question
 * and writes nothing, so there is nothing to protect.
 *
 * THE MENU HANGS AT THE CONTAINER, not in the wall: the wall is redrawn whenever the day moves on,
 * and an open question must survive that.
 */
export function wireWallTickOff(container: HTMLElement, wall: HTMLElement, { people, refresh, signal }: { people: WallPerson[]; refresh: () => Promise<void>; signal: AbortSignal }) {
  if (!people.length) return;

  const tickOff = async (taskId: string, person: WallPerson) => {
    let response;
    try {
      response = await api.patch(`/tasks/${taskId}/status`, { status: 'done', done_by_user_id: person.id });
    } catch (err) {
      if (!signal.aborted) {
        showToast(errorSentence(err), 'danger');
        // Someone else may have completed or removed it: show what is true now.
        await refresh();
      }
      return;
    }
    if (signal.aborted) return;
    // No way back in the receipt: a display may not reopen a task (#1209).
    const name = person.display_name;
    showToast(seriesDoneText(response, { name }) ?? t('tasks.doneByToast', { name }), 'default', RECEIPT_MS);
    await refresh();
  };

  wall.addEventListener('click', (event: MouseEvent) => {
    const button = (event.target as Element).closest<HTMLElement>('.wall-tick');
    if (!button) return;
    const taskId = button.dataset.taskId!;
    const title = button.textContent!.trim();
    document.getElementById(MENU_ID)?.remove();
    draw(container, html`
      <div class="popover-menu wall-tick-menu" id=${MENU_ID} popover role="menu" aria-labelledby="wall-tick-question">
        <div class="popover-menu__label" id="wall-tick-question">${t('tasks.doneByPick', { title })}</div>
        ${people.map((person) => html`
          <button type="button" role="menuitem" class="popover-menu__item" data-id=${String(person.id)}
                  @click=${() => { void tickOff(taskId, person); }}>
            <i data-lucide="user-round" class="icon-md" aria-hidden="true"></i>
            <span>${person.display_name}</span>
          </button>`)}
      </div>`, 'beforeend');
    installPopoverMenus(container);
    // At the finger; a keyboard click carries no point and opens below the title.
    const rect = button.getBoundingClientRect();
    showPopoverMenuAt(document.getElementById(MENU_ID), event.detail ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom });
  }, { signal });
}
