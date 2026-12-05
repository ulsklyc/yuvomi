/** Shared availability status dialog (#1591, #3071), on Dashboard and the
 *  account menu (router.js). Was openAvailabilityModal() in pages/dashboard.js:
 *  the account menu path reached it via `await import('/pages/dashboard.js')`,
 *  pulling in the whole overview page just to open one dialog. */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { errorSentence } from '/utils/friendly-error.js';
import { openModal, closeModal, captureModalContext } from '/components/modal.js';
import { nowFields, wallTimeToInstantMs } from '/shared/timezone.js';
import { showToast } from '/utils/toast-show.js';

/**
 * @typedef {{ user_id?: number, state: string, note?: string | null, expires_at?: string }} AvailabilityRow
 * @param {number} userId
 * @param {AvailabilityRow | null} currentAvail
 * @param {() => unknown} [refresh]
 */
export async function openAvailabilityModal(userId, currentAvail, refresh) {
  const STATES = ['available', 'busy', 'do_not_disturb', 'away'];
  const DURATIONS = [
    { key: 'avail1h' },
    { key: 'avail4h' },
    { key: 'availEndOfDay' },
    { key: 'availTomorrow' },
    { key: 'avail1w' },
  ];

  /** A fixed duration from now is zone-independent (#3071): adding hours to an
   *  instant lands on the same instant everywhere. Only a WALL-CLOCK target
   *  ("midnight", "8am tomorrow") depends on a zone, and it is the
   *  household's, not the device's - `setHours` read and wrote the device's.
   *  @param {string} key @returns {Date} */
  function expiresAt(key) {
    const now = new Date();
    if (key === 'avail1h') return new Date(now.getTime() + 60 * 60 * 1000);
    if (key === 'avail4h') return new Date(now.getTime() + 4 * 60 * 60 * 1000);
    if (key === 'avail1w') return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const f = nowFields(now);
    /** @param {number} n */
    const pad2 = (n) => String(n).padStart(2, '0');
    if (key === 'availEndOfDay') {
      const ms = wallTimeToInstantMs(`${f.year}-${pad2(f.month)}-${pad2(f.day)}T23:59:59`);
      return ms == null ? now : new Date(ms);
    }
    // availTomorrow: 08:00 tomorrow, the household's wall clock.
    const tomorrow = new Date(Date.UTC(f.year, f.month - 1, f.day + 1));
    const ms = wallTimeToInstantMs(
      `${tomorrow.getUTCFullYear()}-${pad2(tomorrow.getUTCMonth() + 1)}-${pad2(tomorrow.getUTCDate())}T08:00:00`,
    );
    return ms == null ? now : new Date(ms);
  }

  const defaultState = currentAvail?.state ?? 'available';
  const defaultNote = currentAvail?.note ?? '';

  const content = `
    <form id="avail-form" class="widget-options">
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
      <div class="modal-panel__footer modal-panel__footer--plain">
        ${currentAvail ? `<button type="button" class="btn btn--secondary" data-action="clear">${esc(t('dashboard.availClear'))}</button>` : ''}
        <button type="button" class="btn btn--secondary" data-action="cancel">${esc(t('common.cancel'))}</button>
        <button type="submit" class="btn btn--primary">${esc(t('common.save'))}</button>
      </div>
    </form>`;

  openModal({
    title: t('dashboard.availTitle'),
    size: 'sm',
    content,
    /** @param {HTMLElement} panel */
    onSave(panel) {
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
        const state = /** @type {HTMLInputElement | null} */ (panel.querySelector('input[name="avail-state"]:checked'))?.value;
        const note = /** @type {HTMLInputElement | null} */ (panel.querySelector('input[name="avail-note"]'))?.value?.trim() || null;
        const durKey = /** @type {HTMLSelectElement | null} */ (panel.querySelector('select[name="avail-duration"]'))?.value ?? 'avail1h';
        const exp = expiresAt(durKey);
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
