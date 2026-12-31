/**
 * Module: family sheet, the end of a care grant (#1762)
 * Purpose: the "access ends" field of each caregiver in the member dialog, and what the dialog sends
 *          for them. The server stores an instant and judges by it whether a grant has ended; the
 *          field shows and reads the household's clock.
 * Dependencies: lit-html, /i18n.js, /shared/timezone.ts, /utils/lit-draw.ts.
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { displayTimeZone, nowDateTimeValue, wallTimeCandidates, wallTimeToInstantMs } from '/shared/timezone.ts';
import type { Markup } from '/utils/lit-draw.ts';
import type { FamilyMember } from '/settings/family-users.ts';

type CareEnd = { ends_at: string; ended: boolean };
/** The grants of one person as loaded: the caregivers, and the ends of those that have one. */
export type Care = { ids: number[]; ends: Map<number, CareEnd> };
/** One field as it stands: `typed` when anything is in it, `value` its YYYY-MM-DDTHH:MM. */
type EndField = { id: number; typed: boolean; value: string };
export type CareBody = { caregiver_ids: number[]; ends_at: Record<number, string | null> };

/** The picker's value for a stored instant. */
const fieldValue = (instant: string) => nowDateTimeValue(new Date(instant));

/**
 * The instant of a wall-clock time. A time the clock shows twice takes the first of the two, so the
 * access ends the earlier one; a time the clock skips lands after the gap.
 */
export function careEndInstant(wall: string, zone: string | null = displayTimeZone()): string {
  const instant = (zone ? wallTimeCandidates(wall, zone)[0]?.instant : undefined)
    ?? new Date(wallTimeToInstantMs(wall, zone) ?? Number.NaN).toISOString();
  return `${instant.slice(0, 19)}Z`;
}

/**
 * What to save: `body` null when the dialog's care is as loaded (nothing is sent then, so a change
 * made meanwhile elsewhere stays), `incomplete` the caregiver whose field holds no date and time.
 * An end left alone goes back exactly as stored; no field, no entry.
 */
export function careChange(loaded: Care, ids: number[], fields: EndField[]): { body: CareBody | null } | { incomplete: number } {
  const ends: CareBody['ends_at'] = {};
  let changed = ids.length !== loaded.ids.length || ids.some((id) => !loaded.ids.includes(id));
  for (const { id, typed, value } of fields) {
    if (!ids.includes(id)) continue;
    const stored = loaded.ends.get(id)?.ends_at;
    if (!typed) {
      if (stored) { ends[id] = null; changed = true; }
    } else if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
      return { incomplete: id };
    } else if (stored && value === fieldValue(stored)) {
      ends[id] = stored;
    } else {
      ends[id] = careEndInstant(value);
      changed = true;
    }
  }
  return { body: changed ? { caregiver_ids: ids, ends_at: ends } : null };
}

/** One field per possible caregiver, shown for the chosen ones. */
export function careEndFields(users: FamilyMember[], care: Care): Markup {
  return html`${users.map((user) => {
    const end = care.ends.get(user.id);
    const label = t('settings.healthCareEndsLabel', { name: user.display_name });
    return html`
      <div data-care-end="${user.id}" ?hidden=${!care.ids.includes(user.id)}>
        <div class="form-group">
          <span class="form-label">${label}</span>
          <yuvomi-datepicker type="datetime" id="care-end-${user.id}" label="${label}" value="${end ? fieldValue(end.ends_at) : ''}"></yuvomi-datepicker>
          ${end?.ended ? html`<p class="form-hint">${t('settings.healthCareEnded')}</p>` : ''}
        </div>
      </div>`;
  })}
  <p class="form-hint" data-care-end-hint>${t('settings.healthCareEndsHint')}</p>`;
}

/** The fields as they stand in the dialog. */
export function readCareEndFields(panel: ParentNode): EndField[] {
  return [...panel.querySelectorAll<HTMLElement>('[data-care-end]')].map((row) => ({
    id: Number(row.dataset.careEnd),
    typed: [...row.querySelectorAll<HTMLInputElement>('.ydp__input')].some((input) => input.value.trim() !== ''),
    value: row.querySelector<HTMLInputElement>('yuvomi-datepicker')!.value,
  }));
}

/** Show each field with its caregiver's checkbox. */
export function bindCareEndFields(panel: ParentNode) {
  const sync = () => {
    const boxes = [...panel.querySelectorAll<HTMLInputElement>('[data-ms-input="member_caregivers"]')];
    const chosen = new Set(boxes.filter((box) => box.checked).map((box) => box.value));
    panel.querySelectorAll<HTMLElement>('[data-care-end]').forEach((row) => { row.hidden = !chosen.has(row.dataset.careEnd!); });
    panel.querySelector<HTMLElement>('[data-care-end-hint]')!.hidden = chosen.size === 0;
  };
  panel.querySelector('.settings-member-caregivers')!.addEventListener('change', sync);
  sync();
}
