/** Shared availability status dialog (#1591, #3071), on Dashboard and the
 *  account menu (shell/router/sidebar-account.ts). Was openAvailabilityModal() in pages/dashboard.js:
 *  the account menu path reached it via `await import('/pages/dashboard.js')`,
 *  pulling in the whole overview page just to open one dialog. */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { constraintErrors, reportFieldErrors } from '/components/form-feedback.ts';
import { nowFields, wallTimeToInstantMs } from '/shared/timezone.ts';
import { showToast } from '/utils/toast-show.ts';

export interface AvailabilityRow {
  user_id?: number;
  state: string;
  note?: string | null;
  expires_at?: string;
  source?: string;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** A fixed duration from now is zone-independent (#3071): adding hours to an
 *  instant lands on the same instant everywhere. Only a WALL-CLOCK target
 *  ("until HH:MM", "midnight", "8am tomorrow") depends on a zone, and it is the
 *  household's, not the device's. */
export function resolveAvailabilityExpiry(key: string, timeValue = '', now: Date = new Date()): Date | null {
  if (key === 'avail1h') return new Date(now.getTime() + 60 * 60 * 1000);
  if (key === 'avail4h') return new Date(now.getTime() + 4 * 60 * 60 * 1000);
  if (key === 'avail1w') return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const f = nowFields(now);
  const today = `${f.year}-${pad2(f.month)}-${pad2(f.day)}`;
  if (key === 'availEndOfDay') {
    const ms = wallTimeToInstantMs(`${today}T23:59:59`);
    return ms == null ? null : new Date(ms);
  }
  if (key === 'availUntilTime') {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(timeValue ?? '').trim());
    if (!match) return null;
    const hhmm = `${match[1]}:${match[2]}:00`;
    let ms = wallTimeToInstantMs(`${today}T${hhmm}`);
    if (ms != null && ms <= now.getTime()) {
      const tomorrow = new Date(Date.UTC(f.year, f.month - 1, f.day + 1));
      const nextDay = `${tomorrow.getUTCFullYear()}-${pad2(tomorrow.getUTCMonth() + 1)}-${pad2(tomorrow.getUTCDate())}`;
      ms = wallTimeToInstantMs(`${nextDay}T${hhmm}`);
    }
    return ms == null ? null : new Date(ms);
  }
  // availTomorrow: 08:00 tomorrow, the household's wall clock.
  const tomorrow = new Date(Date.UTC(f.year, f.month - 1, f.day + 1));
  const ms = wallTimeToInstantMs(
    `${tomorrow.getUTCFullYear()}-${pad2(tomorrow.getUTCMonth() + 1)}-${pad2(tomorrow.getUTCDate())}T08:00:00`,
  );
  return ms == null ? null : new Date(ms);
}

export async function openAvailabilityModal(_userId: number, currentAvail: AvailabilityRow | null, refresh?: () => unknown) {
  const STATES = ['available', 'busy', 'do_not_disturb', 'away'];
  const DURATIONS = [
    { key: 'avail1h' },
    { key: 'availUntilTime' },
    { key: 'avail4h' },
    { key: 'availEndOfDay' },
    { key: 'availTomorrow' },
    { key: 'avail1w' },
  ];

  const isDerived = currentAvail?.source === 'schedule';
  const defaultState = currentAvail?.state ?? 'available';
  const defaultNote = currentAvail?.note ?? '';
  const soonFields = nowFields(new Date(Date.now() + 60 * 60 * 1000));
  const defaultTime = `${pad2(soonFields.hour)}:00`;

  const content = `
    <form id="avail-form" class="widget-options" novalidate>
      ${isDerived ? `<p class="widget-options__hint">${esc(t('dashboard.availFromScheduleHint'))}</p>` : ''}
      <fieldset class="widget-options__group">
        <legend class="widget-options__label">${esc(t('dashboard.availTitle'))}</legend>
        ${STATES.map((s) => `
          <label class="widget-options__choice">
            <input type="radio" name="avail-state" value="${esc(s)}"${s === defaultState ? ' checked' : ''}>
            <span>${esc(t(`dashboard.availState_${s}`))}</span>
          </label>`).join('')}
      </fieldset>
      <label class="widget-options__field">
        <span class="form-label">${esc(t('dashboard.availNoteLabel'))}</span>
        <input type="text" name="avail-note" maxlength="200" value="${esc(defaultNote)}" class="form-input">
      </label>
      <label class="widget-options__field">
        <span class="form-label">${esc(t('settings.apiTokenExpires'))}</span>
        <select name="avail-duration" class="form-input">
          ${DURATIONS.map((d) => `<option value="${esc(d.key)}">${esc(t(`dashboard.${d.key}`))}</option>`).join('')}
        </select>
      </label>
      <label class="widget-options__field" data-avail-time-field hidden>
        <span class="form-label">${esc(t('dashboard.availTimeLabel'))}</span>
        <input type="time" name="avail-time" value="${esc(defaultTime)}" step="60" class="form-input">
      </label>
      <div class="modal-panel__footer modal-panel__footer--plain">
        ${currentAvail && !isDerived ? `<button type="button" class="btn btn--secondary" data-action="clear">${esc(t('dashboard.availClear'))}</button>` : ''}
        <button type="button" class="btn btn--secondary" data-action="cancel">${esc(t('common.cancel'))}</button>
        <button type="submit" class="btn btn--primary">${esc(t('common.save'))}</button>
      </div>
    </form>`;

  openModal({
    title: t('dashboard.availTitle'),
    size: 'sm',
    content,
    onSave(panel: HTMLElement) {
      const durationSelect = panel.querySelector<HTMLSelectElement>('select[name="avail-duration"]');
      const timeField = panel.querySelector<HTMLElement>('[data-avail-time-field]');
      const timeInput = panel.querySelector<HTMLInputElement>('input[name="avail-time"]');
      const syncTimeField = () => {
        const show = durationSelect?.value === 'availUntilTime';
        if (timeField) timeField.hidden = !show;
        if (timeInput) timeInput.required = show;
      };
      durationSelect?.addEventListener('change', syncTimeField);
      syncTimeField();

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => closeModal({ force: true }));
      panel.querySelector('[data-action="clear"]')?.addEventListener('click', async () => {
        const dialog = captureModalContext();
        try {
          await api.delete('/availability');
          closeModal({ force: true, context: dialog });
          refresh?.();
        } catch (err) {
          // Still closes (#3071): the dialog has nothing left to offer for a
          // failed clear, but the attempt must say so instead of looking like
          // it worked.
          closeModal({ force: true, context: dialog });
          showToast(errorSentence(err), 'danger');
        }
      });
      panel.querySelector('#avail-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        const state = panel.querySelector<HTMLInputElement>('input[name="avail-state"]:checked')?.value;
        const note = panel.querySelector<HTMLInputElement>('input[name="avail-note"]')?.value?.trim() || null;
        const durKey = durationSelect?.value ?? 'avail1h';
        const exp = resolveAvailabilityExpiry(durKey, timeInput?.value ?? '');
        if (!exp) return;
        const expires_at = exp.toISOString().replace(/\.\d{3}Z$/, 'Z');
        const dialog = captureModalContext();
        try {
          await api.put('/availability', { state, note, expires_at });
          closeModal({ force: true, context: dialog });
          refresh?.();
        } catch (err) {
          // #3071: a 400 (validation) or network error left no message and
          // looked identical to a successful save. The dialog stays open so
          // the save can be retried.
          showToast(errorSentence(err), 'danger');
        }
      });
    },
  });
}
