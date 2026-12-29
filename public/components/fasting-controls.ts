/** Shared fasting preferences and record dialog, on Health, Settings and Dashboard. */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { draw, fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { showToast } from '/utils/toast-show.ts';
import { openModal, confirmModal, beginModalOpen, captureModalContext, type DialogHandle } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { FASTING_PRESETS, normalizeGoalHours, fastingDisplayModel, fastingNotificationAvailability, fastingServerDate, fastingServerClock, formatFastingClock } from '/utils/health-fasting.ts';
import { wallTimeValue, wallTimeInstant, wallTimeCandidates } from '/shared/timezone.ts';
import { moduleAccess } from '/permissions.ts';
import { updateFastingDial } from '/components/fasting-dial.ts';
import { fastingHelpHtml } from '/components/fasting-help.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';

type Control = HTMLInputElement | HTMLButtonElement | HTMLSelectElement;

/** The preferences of a fasting person (`/health/fasting/settings`). */
export interface FastingSettings {
  user_id?: number | null;
  default_goal_minutes?: number | null;
  remind_goal?: number | boolean | null;
  remind_next_start?: number | boolean | null;
  clock_mode?: string | null;
  zone_mode?: string | null;
}

/** The running fast a goal change is written to. */
type FastingRun = { id: number, revision?: number } | null;

/** A stored fast. */
interface FastingRecord {
  id: number;
  revision?: number;
  start_at: string;
  end_at?: string | null;
  start_tzid: string;
  goal_minutes?: number | null;
  rating?: number | null;
  note?: string | null;
  visibility?: string;
}

/** What the editor opens with: a stored fast, or the draft of a new one (no `id`). */
export interface FastingDraft extends Omit<FastingRecord, 'id'> {
  id?: number;
  server_now?: string;
  acknowledge_safety?: boolean;
}

/** The fast a clock counts from: the running one, or the last completed one. */
export interface FastingAnchor {
  start_at?: string;
  end_at?: string | null;
  goal_minutes?: number | null;
}

type Refresh = () => unknown;
type EditorDate = 'start' | 'end';

type FastingFailure = { message?: string, status?: number } | null | undefined;

export function fastingError(error: unknown) {
  if ((error as FastingFailure)?.message === 'FASTING_OFFLINE') return t('health.fasting.offline');
  return (error as FastingFailure)?.status === 409 ? t('health.fasting.conflict') : t('health.fasting.saveError');
}

export function fastingStamp(value: string | null | undefined, zone = 'UTC') {
  if (!value) return '-';
  const wall = wallTimeValue(value, zone);
  if (!editableWallTime(wall)) return `${wall} (${zone})`;
  return `${dateText(wall)} · ${formatTime(wall)}`;
}

// Native datetime-local cannot represent astronomical year zero or BCE.
const editableWallTime = (wall: string) => /^\d{4}-/.test(wall) && !wall.startsWith('0000-');

export function requireFastingWrite() {
  if (navigator.onLine === false) throw new Error('FASTING_OFFLINE');
  if (moduleAccess('health') !== 'write') throw new Error('FASTING_READ_ONLY');
}

let preferencesSequence = 0;

/**
 * DIE ZIEL-WAHL ALLEIN (R24, Critique G5 P2-5). Das Ziel stand nur im
 * Einstellungsblatt hinter „..." - wer startete, lief „Ohne Ziel" mit leerem
 * Ring. Jetzt steht dieselbe Leiste auch in der Bereit-Karte des Fastens,
 * direkt ueber dem Start; das Blatt behaelt sie fuer das laufende Fasten.
 * `compact` laesst die Ueberschrift sichtbar klein (Gruppenlabel) statt
 * Abschnittstitel - in der Karte ist sie ein Feldetikett, kein Abschnitt.
 */
export function fastingGoalHtml(settings: FastingSettings = {}, { compact = false }: { compact?: boolean } = {}): Markup {
  const hours = settings.default_goal_minutes ? settings.default_goal_minutes / 60 : null;
  const custom = hours !== null && !FASTING_PRESETS.includes(hours);
  const goalTitleId = `fasting-goal-title-${++preferencesSequence}`;
  // Die Karte und das Blatt koennen zugleich stehen (Blatt ueber der Karte).
  const customId = compact ? 'fasting-goal-hours-card' : 'fasting-goal-hours';
  // DIE ZIEL-WAHL IST EINE SEGMENTLEISTE (R14 P3, A6 P2-1): eine Einfachauswahl
  // wie jede andere der App (.segmented, role=radio, gleitende Kapsel), nicht
  // Knoepfe, die sich zwischen Primaer und Sekundaer umfaerben.
  const choice = (value: string, label: string, selected: boolean) => html`<button type="button" class="segmented__item${selected ? ' is-active' : ''}" role="radio" aria-checked="${selected}" tabindex="${selected ? '0' : '-1'}" data-tab-id="${value}" data-fasting-preset="${value}">${label}</button>`;
  const heading = compact
    ? html`<span class="form-label fasting-goal__label" id="${goalTitleId}">${t('health.fasting.goalTitle')}</span>`
    : html`<div class="fasting-help-heading"><h3 class="u-section-title" id="${goalTitleId}">${t('health.fasting.goalTitle')}</h3>${foreign(fastingHelpHtml(t('health.fasting.goalTitle'), [t('health.fasting.goalHint'), t('health.fasting.goalNextHint')]))}</div>`;
  return html`<section class="fasting-goal${compact ? ' fasting-goal--compact' : ''}">${heading}
      <div class="segmented fasting-presets" role="radiogroup" aria-labelledby="${goalTitleId}">
        ${choice('none', t('health.fasting.noGoal'), hours === null)}
        ${FASTING_PRESETS.map((h) => choice(String(h), `${h}:${24 - h}`, hours === h))}
        ${choice('custom', t('health.fasting.custom'), custom)}
      </div>
      <div class="form-group fasting-custom" data-fasting-custom ?hidden=${!custom}>
        <label class="form-label" for="${customId}">${t('health.fasting.goalHours')}</label>
        <input class="form-input" id="${customId}" type="number" min="1" max="336" step="1" data-fasting-goal ${fieldDefault(custom ? String(hours) : '')}>
      </div>
    </section>`;
}

export function fastingPreferencesHtml(settings: FastingSettings = {}): Markup {
  const available = fastingNotificationAvailability(settings.default_goal_minutes);
  return html`<div class="fasting-preferences">
    ${fastingGoalHtml(settings)}
    <section class="fasting-notifications"><div class="fasting-help-heading"><h3 class="u-section-title">${t('health.fasting.notifications')}</h3>${foreign(fastingHelpHtml(t('health.fasting.notifications'), [t('health.fasting.reminderHint')]))}</div>
      ${foreign(toggleRowHtml({ label: t('health.fasting.remindGoalToggle'), control: 'switch', checked: !!settings.remind_goal, disabled: !available.goal, attrs: { 'data-fasting-remind-goal': true } }))}
      ${foreign(toggleRowHtml({ label: t('health.fasting.remindNextToggle'), control: 'switch', checked: !!settings.remind_next_start, disabled: !available.next, attrs: { 'data-fasting-remind-next': true } }))}
    </section>
    <section class="form-group"><label class="form-label" for="fasting-clock-default">${t('health.fasting.clockDefault')}</label>
      <select class="form-input" id="fasting-clock-default" data-fasting-clock-default>${['auto', 'elapsed', 'remaining'].map((mode) => html`<option value="${mode}" ?selected=${(settings.clock_mode || 'auto') === mode}>${t(`health.fasting.clock${mode[0].toUpperCase() + mode.slice(1)}`)}</option>`)}</select>
    </section><section class="form-group"><label class="form-label" for="fasting-zone-mode">${t('health.fasting.zoneMode')}</label><select class="form-input" id="fasting-zone-mode" data-fasting-zone-mode>${['timer', 'educational'].map((mode) => html`<option value="${mode}" ?selected=${settings.zone_mode === mode}>${t(`health.fasting.zone${mode === 'timer' ? 'Timer' : 'Educational'}`)}</option>`)}</select></section><p class="form-hint" role="status" data-fasting-preferences-status></p>
  </div>`;
}

/**
 * @param onSaved gibt die Wurzel zurueck, die nach dem Speichern steht, wenn es eine andere ist
 * @param active das laufende Fasten, oder ein Getter darauf
 */
export function wireFastingPreferences(root: HTMLElement, initial: FastingSettings | null | undefined, onSaved: (settings: FastingSettings) => unknown = () => {}, active: FastingRun | (() => FastingRun) = null) {
  let settings: FastingSettings = { ...initial };
  let pending = false;
  const status = root.querySelector('[data-fasting-preferences-status]');
  async function save(patch: FastingSettings) {
    if (pending) return;
    const focused = document.activeElement as HTMLElement | null;
    const { signal: place } = captureModalContext();
    const focusSelector = focused?.id ? `#${CSS.escape(focused.id)}` : focused?.hasAttribute('data-fasting-preset') ? `[data-fasting-preset="${CSS.escape(focused.dataset.fastingPreset as string)}"]` : focused?.hasAttribute('data-fasting-remind-goal') ? '[data-fasting-remind-goal]' : focused?.hasAttribute('data-fasting-remind-next') ? '[data-fasting-remind-next]' : null;
    pending = true;
    // Den Fokus erst NACH dem Freigeben zurueckgeben: ein gesperrter Knopf
    // nimmt keinen Fokus an. Seit die Einstellungen im Blatt stehen (R14),
    // ist savedRoot derselbe Knoten wie root und bis `finally` gesperrt - der
    // Fokus fiel nach jeder Zielwahl auf <body>.
    let refocus: HTMLElement | null = null;
    root.querySelectorAll<Control>('input, button, select').forEach((el) => { el.disabled = true; });
    try {
      requireFastingWrite();
      // `active` darf ein Getter sein: das Blatt (R14) bleibt ueber mehrere
      // Wahlen offen, und jede Zielwahl hebt die Revision des laufenden
      // Fastens - mit der beim Oeffnen gemerkten scheiterte die zweite Wahl
      // am Revisionsvergleich.
      const running = typeof active === 'function' ? active() : active;
      if (Object.hasOwn(patch, 'default_goal_minutes')) Object.assign(patch, { active_id: running?.id ?? null, expected_revision: running?.revision });
      settings = (await api.put('/health/fasting/settings', patch)).data;
      const restoreFocus = document.activeElement === focused || document.activeElement === document.body;
      const savedRoot = (await onSaved(settings) || root) as HTMLElement;
      if (savedRoot.isConnected) {
        const savedStatus = savedRoot.querySelector('[data-fasting-preferences-status]');
        if (savedStatus) savedStatus.textContent = t('settings.feedExportSaved');
        const focusUnchanged = document.activeElement === focused || document.activeElement === document.body;
        if (restoreFocus && focusUnchanged && focusSelector && !place.aborted) refocus = savedRoot.querySelector<HTMLElement>(focusSelector);
      }
    } catch (error) {
      if (status) status.textContent = fastingError(error);
    } finally {
      pending = false;
      root.querySelectorAll<Control>('input, button, select').forEach((el) => { el.disabled = false; });
      const available = fastingNotificationAvailability(settings.default_goal_minutes);
      // Die Bereit-Karte traegt nur die Ziel-Leiste (fastingGoalHtml) - die
      // uebrigen Felder gibt es nur im Blatt.
      const remindGoal = root.querySelector<HTMLInputElement>('[data-fasting-remind-goal]');
      const remindNext = root.querySelector<HTMLInputElement>('[data-fasting-remind-next]');
      const clockDefault = root.querySelector<HTMLSelectElement>('[data-fasting-clock-default]');
      if (remindGoal) { remindGoal.disabled = !available.goal; remindGoal.checked = !!settings.remind_goal; }
      if (remindNext) { remindNext.disabled = !available.next; remindNext.checked = !!settings.remind_next_start; }
      if (clockDefault) clockDefault.value = settings.clock_mode || 'auto';
      const hours = settings.default_goal_minutes ? settings.default_goal_minutes / 60 : null;
      const selected = hours === null ? 'none' : FASTING_PRESETS.includes(hours) ? String(hours) : 'custom';
      (presets.sync as (id: string) => void)(selected);
      (root.querySelector('[data-fasting-custom]') as HTMLElement).hidden = selected !== 'custom';
      (root.querySelector('[data-fasting-goal]') as HTMLInputElement).value = (selected === 'custom' ? hours : '') as string;
      if ((refocus as HTMLElement | null)?.isConnected && (document.activeElement === document.body || document.activeElement === focused)) (refocus as unknown as HTMLElement).focus({ preventScroll: true });
    }
  }
  // Die geteilte Verhaltensschicht (Pfeiltasten, rovierendes tabindex) im
  // select-Modus; Pfeiltasten waehlen erst mit Enter/Leertaste - jeder
  // Wechsel speichert.
  const bar = root.querySelector<HTMLElement>('.fasting-presets');
  const presets = wireTablist(bar, {
    activeId: bar?.querySelector<HTMLElement>('[aria-checked="true"]')?.dataset.tabId ?? '',
    activeClass: 'is-active',
    mode: 'select',
    manualActivation: true,
    onChange: (id) => {
      if (id === 'custom') {
        (root.querySelector('[data-fasting-custom]') as HTMLElement).hidden = false;
        (root.querySelector('[data-fasting-goal]') as HTMLInputElement).focus();
        return;
      }
      // „Ohne Ziel" traegt die Kennung `none` - die Leiste kennt keine leere.
      void save({ default_goal_minutes: normalizeGoalHours(id === 'none' ? '' : id) });
    },
  });
  if (bar) attachSegmentIndicator(bar, { key: 'fasting-goal' });
  (root.querySelector('[data-fasting-goal]') as HTMLInputElement).addEventListener('change', (event) => {
    if (!(event.target as HTMLInputElement).value || !(event.target as HTMLInputElement).reportValidity()) return;
    void save({ default_goal_minutes: normalizeGoalHours((event.target as HTMLInputElement).value) });
  });
  root.querySelector('[data-fasting-remind-goal]')?.addEventListener('change', (event) => void save({ remind_goal: (event.target as HTMLInputElement).checked }));
  root.querySelector('[data-fasting-remind-next]')?.addEventListener('change', (event) => void save({ remind_next_start: (event.target as HTMLInputElement).checked }));
  root.querySelector('[data-fasting-clock-default]')?.addEventListener('change', (event) => void save({ clock_mode: (event.target as HTMLSelectElement).value }));
  root.querySelector('[data-fasting-zone-mode]')?.addEventListener('change', (event) => void save({ zone_mode: (event.target as HTMLSelectElement).value }));
}

/** Reads acknowledgement from the server so all entry points share the same gate. */
export async function startFasting() {
  requireFastingWrite();
  const wish = beginModalOpen();
  const state = (await api.get('/health/fasting/state')).data;
  if (wish.aborted) return false;
  if (!state.acknowledged && !await confirmModal(t('health.fasting.safetyTitle'), {
    detail: t('health.fasting.safetyDialog'), confirmLabel: t('common.confirm'),
  })) return false;
  await api.post('/health/fasting', {
    start_tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    goal_minutes: state.settings.default_goal_minutes,
    acknowledge_safety: !state.acknowledged,
  });
  return true;
}

export async function openFastingCreator(refresh: Refresh, completed = false) {
  requireFastingWrite();
  const wish = beginModalOpen();
  const state = (await api.get('/health/fasting/state')).data;
  const visibility = (await api.get('/health/visibility-defaults')).data.defaults.fasting;
  if (wish.aborted) return;
  if (!state.acknowledged && !await confirmModal(t('health.fasting.safetyTitle'), {
    detail: t('health.fasting.safetyDialog'), confirmLabel: t('common.confirm'),
  })) return;
  // Never fall back to the device clock: a phone may be minutes ahead and its
  // local time would submit a future end_at that the server correctly rejects.
  const end = fastingServerDate(state.server_now);
  openFastingEditor({ start_at: new Date(end.getTime() - 3600000).toISOString(),
    end_at: completed ? end.toISOString() : null,
    server_now: state.server_now,
    start_tzid: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    goal_minutes: state.settings?.default_goal_minutes, visibility: visibility || 'private',
    acknowledge_safety: !state.acknowledged,
  }, refresh);
}

/** Stop is persisted first; closing the optional review never resumes the fast. */
export async function finishFasting(row: { id: number, revision?: number }, refresh: Refresh, isCurrent: () => boolean = () => true) {
  requireFastingWrite();
  const wish = beginModalOpen();
  let review: DialogHandle | undefined;
  const { data } = await api.post(`/health/fasting/${row.id}/finish`, {
    expected_revision: row.revision,
  });
  if (!isCurrent()) return;
  await refresh();
  showToast(t('health.fasting.finishedTitle'), 'default', 5000, {
    label: t('health.fasting.undoEnd'), onClick: async () => {
      try {
        requireFastingWrite();
        await api.patch(`/health/fasting/${data.id}`, { end_at: null, expected_revision: data.revision });
        await review?.close({ force: true });
        await reloadAfterSave(() => refresh()); refocusAfterRender();
      } catch (error) { showToast(fastingError(error), 'danger'); }
    },
  });
  // The review follows neither a dialog that opened meanwhile nor another page.
  if (!wish.aborted) review = openFastingEditor(data, refresh, true);
}

export function openFastingEditor(row: FastingDraft, refresh: Refresh, finished = false) {
  const creating = !row.id;
  const completed = row.end_at !== null;
  const currentTime = row.server_now ? fastingServerClock(row.server_now) : null;
  const inputStamp = (value: string | null | undefined) => wallTimeValue(value, row.start_tzid);
  const editableDate = (name: EditorDate) => editableWallTime(inputStamp(row[`${name}_at`]));
  const field = (name: string, label: string, type: string, value: unknown, rules: { required?: boolean, readonly?: string, min?: string, max?: string, step?: string } = {}) => html`<div class="form-group"><label class="form-label" for="fast-${name}">${label}${rules.required ? foreign(REQUIRED_MARK) : nothing}</label><input class="form-input" id="fast-${name}" name="${name}" type="${type}" ?required=${rules.required ?? false} ?readonly=${rules.readonly !== undefined} aria-describedby="${rules.readonly ?? nothing}" min="${rules.min ?? nothing}" max="${rules.max ?? nothing}" step="${rules.step ?? nothing}" ${fieldDefault(String(value))}></div>`;
  const dateField = (name: EditorDate, label: string) => editableDate(name)
    ? field(name, label, 'datetime-local', inputStamp(row[`${name}_at`]), { required: true, step: '1' })
    : html`${field(name, label, 'text', row[`${name}_at`], { readonly: `fast-${name}-readonly` })}<p class="form-hint" id="fast-${name}-readonly" data-fasting-date-readonly>${t('health.fasting.dateReadOnly')}</p>`;
  const dialog = openModal({
    title: t(finished ? 'health.fasting.finishedTitle' : creating ? completed ? 'health.fasting.backfill' : 'health.fasting.earlier' : 'health.fasting.editTitle'),
    size: 'lg',
    mount(body: HTMLElement) { draw(body, html`<form data-fasting-edit-form novalidate>
      ${finished ? html`<p class="form-hint">${t('health.fasting.finishedHint')}</p>` : nothing}
      <p class="form-hint">${row.start_tzid}</p>
      <div class="fasting-editor-grid">
        ${dateField('start', t('health.fasting.startDate'))}
        ${completed ? dateField('end', t('health.fasting.endDate')) : nothing}
        ${field('goal', t('health.fasting.goalHours'), 'number', row.goal_minutes ? row.goal_minutes / 60 : '', { min: '1', max: '336', step: '1' })}
        <div class="form-group"><label class="form-label" for="fast-visibility">${t('common.visibility.label')}</label><select class="form-input" id="fast-visibility" name="visibility"><option value="private" ?selected=${row.visibility === 'private'}>${t('health.vitals.visibility.private')}</option><option value="family" ?selected=${row.visibility === 'family'}>${t('health.vitals.visibility.family')}</option></select></div>
      </div>
      <div data-fasting-offsets></div>
      <fieldset class="fasting-rating"><legend class="form-label">${t('health.fasting.rating')}</legend>
        ${[1, 2, 3, 4, 5].map((n) => html`<label class="fasting-rating__choice"><input type="radio" name="rating" ${fieldDefault(String(n))} ?checked=${Number(row.rating) === n} aria-label="${t('health.fasting.ratingValue', { value: n })}"><span aria-hidden="true">${Number(row.rating) >= n ? '★' : '☆'}</span></label>`)}
        <button type="button" class="btn btn--ghost btn--sm" data-rating-clear>${t('health.fasting.clearRating')}</button>
      </fieldset>
      <div class="form-group"><label class="form-label" for="fast-note">${t('health.fasting.note')}</label><textarea class="form-input" id="fast-note" name="note" maxlength="2000" rows="3" .defaultValue=${row.note || ''}></textarea></div>
      <p class="form-hint" data-fasting-edit-error role="alert"></p>
      <div class="modal-panel__footer"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button><button type="submit" class="btn btn--primary">${creating && !finished ? t('common.add') : t('common.save')}</button></div>
    </form>`); },
    onSave(panel: HTMLElement, { signal: shown }: { signal: AbortSignal }) {
      const form = panel.querySelector('form') as HTMLFormElement;
      const updateOffsets = () => {
        const root = form.querySelector('[data-fasting-offsets]') as HTMLElement;
        root.replaceChildren();
        for (const name of (completed ? ['start', 'end'] : ['start']) as EditorDate[]) {
          if (!editableDate(name)) continue;
          const candidates = wallTimeCandidates((form.elements as unknown as Record<EditorDate, HTMLInputElement>)[name].value, row.start_tzid);
          if (candidates.length < 2) continue;
          const original = row[`${name}_at`];
          const selected = wallTimeInstant((form.elements as unknown as Record<EditorDate, HTMLInputElement>)[name].value, row.start_tzid, original);
          draw(root, html`<div class="form-group"><label class="form-label" for="fast-${name}-offset">${t(name === 'start' ? 'health.fasting.startDate' : 'health.fasting.endDate')} - ${t('health.fasting.utcOffset')}</label><select id="fast-${name}-offset" name="${name}_offset" class="form-input">${candidates.map((candidate) => html`<option value="${candidate.offsetMinutes}" ?selected=${Date.parse(candidate.instant) === Date.parse(selected) - Date.parse(selected) % 1000}>UTC${candidate.offsetMinutes >= 0 ? '+' : '-'}${String(Math.floor(Math.abs(candidate.offsetMinutes) / 60)).padStart(2, '0')}:${String(Math.abs(candidate.offsetMinutes) % 60).padStart(2, '0')}</option>`)}</select></div>`, 'beforeend');
        }
      };
      form.querySelectorAll('[type="datetime-local"]').forEach((input) => input.addEventListener('change', updateOffsets));
      updateOffsets();
      const updateStars = () => {
        const value = Number(form.querySelector<HTMLInputElement>('[name="rating"]:checked')?.value || 0);
        form.querySelectorAll('.fasting-rating__choice').forEach((label) => {
          (label.querySelector('span') as HTMLElement).textContent = Number((label.querySelector('input') as HTMLInputElement).value) <= value ? '★' : '☆';
        });
      };
      form.querySelectorAll('[name="rating"]').forEach((input) => input.addEventListener('change', updateStars));
      (form.querySelector('[data-rating-clear]') as HTMLElement).addEventListener('click', () => {
        form.querySelectorAll<HTMLInputElement>('[name="rating"]').forEach((input) => { input.checked = false; }); updateStars();
      });
      let saving = false;
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (saving || reportFieldErrors(constraintErrors(form))) return;
        const fields = new FormData(form);
        const startValue = fields.get('start');
        const endValue = fields.get('end');
        if (((completed ? ['start', 'end'] : ['start']) as EditorDate[]).some((name) => !editableDate(name) && fields.get(name) !== row[`${name}_at`])) {
          (form.querySelector('[data-fasting-edit-error]') as HTMLElement).textContent = t('health.fasting.dateReadOnly'); return;
        }
        // Preserve sub-second instants and the original timezone when unchanged.
        let startAt: string, endAt: string | null | undefined;
        try {
          const resolve = (name: EditorDate, value: string) => {
            const original = row[`${name}_at`];
            if (!editableDate(name)) return original;
            const candidates = wallTimeCandidates(value, row.start_tzid);
            const offset = fields.has(`${name}_offset`) ? Number(fields.get(`${name}_offset`)) : null;
            if (original && (value.length === 16 ? `${value}:00` : value) === inputStamp(original)
              && (offset === null || candidates.some((candidate) => candidate.offsetMinutes === offset && Math.floor(Date.parse(candidate.instant) / 1000) === Math.floor(Date.parse(original) / 1000)))) return original;
            return wallTimeInstant(value, row.start_tzid, original, offset);
          };
          startAt = resolve('start', startValue as string) as string;
          endAt = completed ? resolve('end', endValue as string) : null;
        } catch {
          (form.querySelector('[data-fasting-edit-error]') as HTMLElement).textContent = t('health.fasting.wallTimeError'); return;
        }
        const now = currentTime?.();
        if ((now !== undefined && Date.parse(startAt) > now)
          || (endAt && (Date.parse(endAt) <= Date.parse(startAt) || (now !== undefined && Date.parse(endAt) > now)))) {
          (form.querySelector('[data-fasting-edit-error]') as HTMLElement).textContent = t('health.fasting.rangeError'); return;
        }
        saving = true;
        const submit = panel.querySelector('[type="submit"]') as HTMLButtonElement;
        submit.disabled = true;
        try {
          requireFastingWrite();
          const payload = {
            expected_revision: row.revision, start_at: startAt, end_at: endAt,
            start_tzid: row.start_tzid,
            goal_minutes: normalizeGoalHours(fields.get('goal')), rating: fields.get('rating') ? Number(fields.get('rating')) : null,
            note: fields.get('note'), visibility: fields.get('visibility'),
          };
          if (creating) await api.post('/health/fasting', { ...payload, acknowledge_safety: row.acknowledge_safety });
          else await api.patch(`/health/fasting/${row.id}`, payload);
          // A question above the form parks it: it still stands, and close() reaches it there.
          if (!shown.aborted) {
            await dialog.close({ force: true }); await reloadAfterSave(() => refresh()); refocusAfterRender();
          }
        } catch (error) { (form.querySelector('[data-fasting-edit-error]') as HTMLElement).textContent = fastingError(error); }
        finally { saving = false; submit.disabled = false; }
      });
    },
  });
  return dialog;
}

export function fastingClockSwitchHtml(): Markup {
  return html`<div class="fasting-clock-switch" role="group" aria-label="${t('health.fasting.clockDefault')}">${['elapsed', 'remaining'].map((mode) => html`<button class="btn btn--ghost btn--sm" type="button" data-fasting-clock-mode="${mode}" aria-pressed="false">${t(`health.fasting.clock${mode[0].toUpperCase() + mode.slice(1)}`)}</button>`)}</div>`;
}

export function updateFastingClock(root: HTMLElement, active: FastingAnchor | null | undefined, last: FastingAnchor | null | undefined, settings: FastingSettings = {}) {
  const model = fastingDisplayModel(active, last as null | undefined, settings.clock_mode as string | undefined);
  // RUHE OHNE NULLEN (A6 P2-3): ohne laufendes Fasten gibt es keinen
  // Fastentag und nichts umzuschalten, und ohne jedes Fasten auch keine Zeit -
  // "00:00:00", "Tag 0" und ein Umschalter Verstrichen/Verbleibend behaupteten
  // einen Zustand, den es nicht gibt. Bleibt: der Satz, dass man starten kann.
  const timer = root.querySelector<HTMLElement>('[data-fasting-timer]');
  if (timer) {
    timer.hidden = !model.hasAnchor;
    timer.textContent = model.hasAnchor ? formatFastingClock(model.displaySeconds) : '';
  }
  const label = root.querySelector('[data-fasting-clock-label]');
  if (label) label.textContent = t(active ? model.mode === 'remaining' ? 'health.fasting.remaining' : 'health.fasting.elapsed' : last ? 'health.fasting.sinceLast' : 'health.fasting.ready');
  const days = root.querySelector<HTMLElement>('[data-fasting-days]');
  if (days) {
    days.hidden = !active;
    // `model.days` zaehlt VOLLE Tage (0 am ersten Tag); der Satz nennt den
    // laufenden Tag - die erste Stunde eines Fastens ist "Tag 1", nicht "Tag 0".
    days.textContent = active ? t('health.fasting.elapsedDays', { days: model.days + 1 }) : '';
  }
  const clockSwitch = root.querySelector<HTMLElement>('.fasting-clock-switch');
  if (clockSwitch) clockSwitch.hidden = !active;
  const remaining = root.querySelector('[data-fasting-remaining]');
  if (remaining) remaining.textContent = model.reached ? `${t('health.fasting.goalReached')} · +${formatFastingClock(model.overtime)}` : model.remaining !== null ? `${t(model.mode === 'remaining' ? 'health.fasting.elapsed' : 'health.fasting.remaining')}: ${formatFastingClock(model.mode === 'remaining' ? model.seconds : model.remaining)}` : t('health.fasting.noGoal');
  root.querySelectorAll<HTMLButtonElement>('[data-fasting-clock-mode]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.fastingClockMode === model.mode));
    if (button.dataset.fastingClockMode === 'remaining') button.disabled = model.remaining === null;
  });
  root.querySelector<HTMLElement>('[data-fasting-progress]')?.style.setProperty('--fasting-progress', `${model.progress}%`);
  const dial = root.querySelector<HTMLElement>('[data-fasting-segments]');
  const minute = Math.floor(model.seconds / 60);
  if (dial) updateFastingDial(dial, active ? minute : 0, active?.goal_minutes, settings.zone_mode);
  const announcement = root.querySelector<HTMLElement>('[data-fasting-announcement]');
  if (announcement && announcement.dataset.minute !== String(minute)) {
    announcement.dataset.minute = String(minute);
    announcement.textContent = model.hasAnchor
      ? `${t(active ? 'health.fasting.elapsed' : 'health.fasting.sinceLast')}: ${formatFastingClock(minute * 60)}`
      : '';
  }
}

export function startFastingClock(root: HTMLElement, active: FastingAnchor | null | undefined, last: FastingAnchor | null | undefined, initial: FastingSettings | null = {}, options: { writable?: boolean, refresh?: Refresh } = {}) {
  const settings: FastingSettings = { ...initial };
  const writable = options.writable !== false && moduleAccess('health') === 'write';
  const controller = new AbortController();
  let saving = false;
  const current = () => !controller.signal.aborted && root.isConnected;
  const tick = () => { if (current() && !saving) updateFastingClock(root, active, last, settings); };
  root.querySelectorAll<HTMLButtonElement>('[data-fasting-clock-mode]').forEach((button) => button.addEventListener('click', async () => {
    if (!writable) {
      settings.clock_mode = button.dataset.fastingClockMode; tick(); return;
    }
    if (saving) return;
    saving = true;
    root.querySelectorAll<HTMLButtonElement>('[data-fasting-clock-mode]').forEach((el) => { el.disabled = true; });
    try {
      requireFastingWrite();
      const result = await api.put('/health/fasting/settings', { clock_mode: button.dataset.fastingClockMode });
      if (!current()) return;
      settings.clock_mode = result.data.clock_mode;
      const select = root.querySelector<HTMLSelectElement>('[data-fasting-clock-default]');
      if (select) select.value = settings.clock_mode as string;
    } catch (error) { if (current()) showToast(fastingError(error), 'danger'); }
    finally { saving = false; if (current()) { root.querySelectorAll<HTMLButtonElement>('[data-fasting-clock-mode]').forEach((el) => { el.disabled = false; }); tick(); } }
  }, { signal: controller.signal }));
  tick();
  if (options.refresh) {
    const resume = (event: Event) => {
      if (event?.type === 'pageshow' && !(event as PageTransitionEvent).persisted) return;
      if (!document.hidden && root.isConnected) void (options.refresh as Refresh)();
    };
    document.addEventListener('visibilitychange', resume, { signal: controller.signal });
    window.addEventListener('pageshow', resume, { signal: controller.signal });
  }
  const handle = setInterval(() => {
    if (!root.isConnected) { clearInterval(handle); controller.abort(); return; }
    tick();
  }, 1000);
  return () => { clearInterval(handle); controller.abort(); };
}
