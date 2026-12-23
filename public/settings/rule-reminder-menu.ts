/**
 * Module: Per-calendar reminder rule picker in a list row or form (#1408)
 * Purpose: Mirrors assignee-menu.ts for selecting lead times (in minutes)
 *          from VALID_REMINDER_OFFSETS using the shared popover menu.
 *
 * Dependencies: lit-html, /i18n.js, /utils/popover-menu.ts
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { showToast } from '/utils/toast-show.ts';

const RULE_REMINDER_OPTIONS: ReadonlyArray<{ value: number; labelKey: string }> = [
  { value: 0,     labelKey: 'reminders.offsetAtTime' },
  { value: 15,    labelKey: 'reminders.offset15min' },
  { value: 60,    labelKey: 'reminders.offset1hour' },
  { value: 1440,  labelKey: 'reminders.offset1day' },
  { value: 2880,  labelKey: 'reminders.offset2days' },
  { value: 10080, labelKey: 'reminders.offset1week' },
  { value: 20160, labelKey: 'reminders.offset2weeks' },
];

const MAX_RULE_OFFSETS = 5;

let menuSeq = 0;

/** Read the currently selected offsets from a menu trigger button. */
export function ruleReminderOffsetsOf(trigger: HTMLElement | null): number[] {
  const raw = trigger?.dataset?.reminderOffsets ?? '';
  if (!raw) return [];
  return [...new Set(raw.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0))]
    .sort((a, b) => a - b);
}

/** Human-readable summary of selected lead times using reminders.offset* keys. */
export function formatRuleOffsets(offsets: number[]): string {
  if (!offsets.length) return t('settings.sync.ruleRemindersNone');
  return offsets
    .map((min) => {
      const opt = RULE_REMINDER_OPTIONS.find((o) => o.value === min);
      return opt ? t(opt.labelKey) : `${min} min`;
    })
    .join(', ');
}

function toggleOffset(current: number[], value: number): number[] {
  return current.includes(value)
    ? current.filter((x) => x !== value)
    : [...current, value].sort((a, b) => a - b);
}

type RuleReminderMenuOptions = {
  currentOffsets: number[];
  save?: (offsets: number[]) => Promise<unknown>;
  id?: string;
  triggerClass?: string;
  host: HTMLElement;
  onError?: (err: unknown) => void;
  onSaved?: () => void;
};

/**
 * Builds trigger button and popover menu for a calendar's reminder rule.
 * The panel is appended to `host` (outside any enclosing `<label>`).
 */
export function buildRuleReminderMenu({
  currentOffsets,
  save = async () => {},
  host,
  onError,
  onSaved,
  id: triggerId,
  triggerClass = 'caldav-calendar-assignee',
}: RuleReminderMenuOptions): HTMLButtonElement {
  let offsets = [...new Set((currentOffsets ?? []).map(Number).filter((n) => Number.isInteger(n) && n >= 0))]
    .sort((a, b) => a - b);
  const id = `rule-reminder-menu-${++menuSeq}`;

  const [trigger] = elementsOf(html`<button type="button" class="${triggerClass} assignee-menu__trigger popover-menu__trigger"
    id=${triggerId || nothing} popovertarget="${id}" aria-haspopup="menu" aria-expanded="false" data-reminder-offsets="${offsets.join(',')}"
    ><i class="icon-sm assignee-menu__glyph" data-lucide="bell" aria-hidden="true"></i
    ><span class="assignee-menu__text">${formatRuleOffsets(offsets)}</span
    ><i class="icon-sm assignee-menu__chevron" data-lucide="chevron-down" aria-hidden="true"></i
  ></button>`) as HTMLButtonElement[];
  const text = trigger.querySelector<HTMLElement>('.assignee-menu__text')!;

  const [panel] = elementsOf(html`<div class="popover-menu" id="${id}" popover role="menu" aria-label="${t('settings.sync.ruleReminders')}"></div>`);
  host.appendChild(panel);
  installPopoverMenus(host);

  draw(panel, html`${RULE_REMINDER_OPTIONS.map((opt) => html`<button type="button" class="popover-menu__item" role="menuitemcheckbox" data-offset-value="${opt.value}"
    ><i class="icon-md" data-lucide="bell" aria-hidden="true"></i
    ><span>${t(opt.labelKey)}</span
    ><i class="icon-md popover-menu__item-trail popover-menu__item-check" data-lucide="check" aria-hidden="true"></i
  ></button>`)}`);

  const render = () => {
    trigger.dataset.reminderOffsets = offsets.join(',');
    const summary = formatRuleOffsets(offsets);
    text.textContent = summary;
    trigger.title = `${t('settings.sync.ruleReminders')}: ${summary}`;
    trigger.setAttribute('aria-label', trigger.title);
    for (const item of panel.querySelectorAll<HTMLElement>('[data-offset-value]')) {
      const on = offsets.includes(Number(item.dataset.offsetValue));
      item.setAttribute('aria-checked', String(on));
      item.querySelector('.popover-menu__item-check')?.classList.toggle('popover-menu__item-check--hidden', !on);
    }
  };

  render();

  // Clicks on the button must not toggle the enclosing calendar `<label>`.
  ['click', 'mousedown'].forEach((ev) => trigger.addEventListener(ev, (e) => e.stopPropagation()));

  let saving = false;
  panel.addEventListener('click', async (event) => {
    const item = (event.target as Element | null)?.closest?.('[data-offset-value]') as HTMLElement | null | undefined;
    if (!item || saving) return;
    const value = Number(item.dataset.offsetValue);
    const next = toggleOffset(offsets, value);
    if (next.length > MAX_RULE_OFFSETS) {
      showToast(t('settings.sync.ruleRemindersMax', { count: MAX_RULE_OFFSETS }), 'warning');
      return;
    }
    const before = offsets;
    offsets = next;
    render();
    saving = true;
    trigger.setAttribute('aria-busy', 'true');
    try {
      await save(offsets);
      onSaved?.();
    } catch (err) {
      offsets = before;
      render();
      onError?.(err);
    } finally {
      saving = false;
      trigger.removeAttribute('aria-busy');
    }
  });

  return trigger;
}
