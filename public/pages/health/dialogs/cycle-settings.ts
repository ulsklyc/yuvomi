/**
 * The cycle settings dialog.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { addLocalDays, todayKey } from '/shared/date.js';
import { openModal, closeModal, captureModalContext, reportFieldErrors, constraintErrors } from '/components/modal.js';
import { formRowsHtml, formRowHtml, formCompositeHtml } from '/utils/form-row.js';
import { formSwitchRowHtml } from '/settings/components.js';
import { cycleStats, CONTRACEPTION_TYPES } from '/shared/health-cycle.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { healthHooks } from '../state.ts';
import { fmtNum } from '../format.ts';
import { cycle } from '../views/cycle-model.ts';
import type { CycleSettingsValues } from '../views/cycle-model.ts';
import { readOnly } from '../access.ts';
import { reportError } from '../reload.ts';

// --------------------------------------------------------
// Einstellungs-Modal (persönliche Vorhersage-Parameter)
// --------------------------------------------------------

// CONTRACEPTION_TYPES kommt aus health-cycle.js
// (importiert oben) - dieselbe geschlossene Auswahl, die server/routes/health/
// cycle.js zur Validierung importiert (CONTRACEPTION_VALUES, davon abgeleitet).
// 'none' ist ein bewusst gewaehlter Wert ("keine Verhuetung", explizit
// angegeben) und bleibt von der leeren Option ("nicht angegeben", `null` in
// der DB) unterschieden.

// Dieselbe 0/1/2/3/5/7-Reihe wie die bestehende Perioden-Erinnerung
// (cs-remind-days), hier fuer die Partner-Erinnerung - absichtlich OHNE
// 10/14 (die Partner-Benachrichtigung ist eine kurzfristige Vorwarnung, keine
// langfristige Planungserinnerung wie die eigene).
const PARTNER_REMIND_DAYS = Object.freeze([0, 1, 2, 3, 5, 7]);

/**
 * Eine Zahl in Tagen als Zeile des Dialog-Traegers (Critique R21, a5): das
 * Feld mit "Tage" dahinter - dieselbe Bauart wie der Messwert mit Einheit
 * (formCompositeHtml), die Einheit beschreibt das Feld (`aria-describedby`).
 */
function daysField({ id, label, min, max, value = '', placeholder = null, describedBy = null }: {
  id: string;
  label: string;
  min: number;
  max: number;
  value?: string;
  placeholder?: string | null;
  describedBy?: string | null;
}) {
  return formRowHtml({
    label, labelFor: id, field: true,
    control: formCompositeHtml({
      parts: [{
        id, value, placeholder,
        attrs: { type: 'number', inputmode: 'numeric', min, max, step: 1, 'aria-describedby': describedBy },
      }],
      unit: t('health.cycle.settings.daysUnit'),
    } as unknown as Parameters<typeof formCompositeHtml>[0]),
  });
}

/** An/Aus im Zyklus-Dialog: die Schalterzeile der Dialoge (formSwitchRowHtml), Hinweis darunter. */
function cycleSwitchRow({ id, label, checked = false, hint = '' }: { id: string; label: string; checked?: boolean; hint?: string }) {
  return formSwitchRowHtml({ label, checked, hint, hintId: hint ? `${id}-hint` : null, attrs: { id } });
}

export function openCycleSettingsModal() {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const s: CycleSettingsValues = cycle.settings || {};
  // Vom Server vorgefiltert (GET /cycle/settings), nicht mehr aus cycle.members
  // gebaut: derselbe Praedikat wie der Erinnerungs-Sync selbst
  // (isEligibleCyclePartner(), server/services/cycle-reminders.js) - eine
  // eigene Filterung hier waere eine zweite, potenziell abweichende Kopie.
  const eligiblePartners = s.eligible_partners || [];
  const val = (v: unknown) => (v == null ? '' : String(v));
  const stats = cycleStats(cycle.periods, s);
  // Plausibilitäts-Fenster für den Entbindungstermin: knapp in der Vergangenheit
  // (gerade entbunden/überfällig) bis ~40 Wochen voraus (frisch schwanger). Hält
  // die SSW-/Countdown-Mathematik sinnvoll, verhindert absurde Eingaben.
  const dueTodayKey = todayKey();
  const dueMin = addLocalDays(dueTodayKey, -40);
  const dueMax = addLocalDays(dueTodayKey, 300);

  openModal({
    title: t('health.cycle.settings.title'),
    size: 'sm',
    content: `
      <form id="cycle-settings-form" class="form-stack" novalidate>
        ${/* DIE SPRACHE DER APP (Critique R21, a5 P2). Native Haken zwischen
             Zahlenfeldern ohne Einheit, und "Leer lassen = automatisch" stand
             unter "Fruchtbares Fenster anzeigen" statt unter den Feldern, die
             es meint. Jetzt Zeilen im Traeger wie im Mitglieder-Dialog (R19):
             Zahl mit "Tage" dahinter, An/Aus als Schalter, der Hinweis direkt
             unter Zyklus- und Periodenlaenge. Die ids bleiben - onSave liest
             dieselben Felder. */ ''}
        ${formRowsHtml([
          daysField({ id: 'cs-cycle', label: t('health.cycle.settings.cycleLength'), min: 15, max: 60, placeholder: fmtNum(stats.avgCycle), value: val(s.cycle_length_avg), describedBy: 'cs-auto-hint' }),
          daysField({ id: 'cs-period', label: t('health.cycle.settings.periodLength'), min: 1, max: 15, placeholder: fmtNum(stats.avgPeriod), value: val(s.period_length_avg), describedBy: 'cs-auto-hint' }),
        ])}
        <p class="form-hint" id="cs-auto-hint">${esc(t('health.cycle.settings.autoHint'))}</p>
        ${formRowsHtml([
          daysField({ id: 'cs-luteal', label: t('health.cycle.settings.lutealLength'), min: 8, max: 18, value: val(s.luteal_length ?? 14) }),
          cycleSwitchRow({ id: 'cs-fertility', label: t('health.cycle.settings.trackFertility'), checked: s.track_fertility !== 0 }),
          formRowHtml({
            label: t('health.cycle.settings.contraception'), labelFor: 'cs-contraception',
            description: t('health.cycle.settings.contraceptionHint'), descriptionId: 'cs-contraception-hint',
            control: `<select class="form-input" id="cs-contraception" aria-describedby="cs-contraception-hint">
              <option value="" ${s.contraception ? '' : 'selected'}>${esc(t('health.cycle.settings.contraceptionUnset'))}</option>
              ${CONTRACEPTION_TYPES.map((c) => `<option value="${esc(c.value)}" ${s.contraception === c.value ? 'selected' : ''}>${esc(t(c.labelKey))}</option>`).join('')}
            </select>`,
          }),
          cycleSwitchRow({ id: 'cs-perimenopause', label: t('health.cycle.settings.perimenopauseMode'), checked: Boolean(s.perimenopause_mode), hint: t('health.cycle.settings.perimenopauseModeHint') }),
          cycleSwitchRow({ id: 'cs-show-pms', label: t('health.cycle.settings.showPms'), checked: s.show_pms !== 0 }),
          formRowHtml({
            label: t('health.cycle.settings.notifyPartner'), labelFor: 'cs-notify-partner',
            description: eligiblePartners.length ? t('health.cycle.settings.notifyPartnerHint') : t('health.cycle.settings.notifyPartnerNoEligible'),
            descriptionId: 'cs-notify-partner-hint',
            control: `<select class="form-input" id="cs-notify-partner" aria-describedby="cs-notify-partner-hint" ${eligiblePartners.length ? '' : 'disabled'}>
              <option value="" ${s.notify_partner_user_id ? '' : 'selected'}>${esc(t('health.cycle.settings.remindOff'))}</option>
              ${eligiblePartners.map((m) => `<option value="${m.id}" ${Number(s.notify_partner_user_id) === m.id ? 'selected' : ''}>${esc(m.display_name)}</option>`).join('')}
            </select>`,
          }),
          formRowHtml({
            label: t('health.cycle.settings.notifyPartnerDaysBefore'), labelFor: 'cs-notify-partner-days',
            attrs: { id: 'cs-notify-partner-days-field', hidden: !s.notify_partner_user_id },
            control: `<select class="form-input" id="cs-notify-partner-days">
              ${PARTNER_REMIND_DAYS.map((d) => `<option value="${d}" ${Number(s.notify_partner_days_before) === d ? 'selected' : ''}>${esc(d === 0 ? t('health.cycle.settings.remindSameDay') : t('health.cycle.unit.days', { value: d, count: d }))}</option>`).join('')}
            </select>`,
          }),
        ])}
        <hr class="cycle-settings__sep">
        ${formRowsHtml([
          formRowHtml({
            label: t('health.cycle.settings.defaultVisibility'), labelFor: 'cs-default-visibility',
            description: t('health.cycle.settings.defaultVisibilityHint'), descriptionId: 'cs-default-visibility-hint',
            control: `<select class="form-input" id="cs-default-visibility" aria-describedby="cs-default-visibility-hint">
              <option value="private" ${s.default_visibility === 'family' ? '' : 'selected'}>${esc(t('health.cycle.visibility.private'))}</option>
              <option value="family" ${s.default_visibility === 'family' ? 'selected' : ''}>${esc(t('health.cycle.visibility.family'))}</option>
            </select>`,
          }),
        ])}
        <hr class="cycle-settings__sep">
        ${formRowsHtml([
          formRowHtml({
            label: t('health.cycle.settings.remindPeriodDaysBefore'), labelFor: 'cs-remind-days',
            description: t('health.cycle.settings.remindPeriodDaysBeforeHint'), descriptionId: 'cs-remind-days-hint',
            control: `<select class="form-input" id="cs-remind-days" aria-describedby="cs-remind-days-hint">
              <option value="" ${s.remind_period_days_before == null ? 'selected' : ''}>${esc(t('health.cycle.settings.remindOff'))}</option>
              ${[0, 1, 2, 3, 5, 7, 10, 14].map((d) => `<option value="${d}" ${Number(s.remind_period_days_before) === d ? 'selected' : ''}>${esc(d === 0 ? t('health.cycle.settings.remindSameDay') : t('health.cycle.unit.days', { value: d, count: d }))}</option>`).join('')}
            </select>`,
          }),
          cycleSwitchRow({ id: 'cs-remind-log', label: t('health.cycle.settings.remindLogDaily'), checked: Boolean(s.remind_log_daily) }),
        ])}
        <div class="form-field cycle-bulk">
          <button type="button" class="btn btn--secondary" data-action="cycle-apply-visibility"
            aria-describedby="cs-bulk-hint">${esc(t('health.cycle.settings.applyToAll'))}</button>
          <p class="cycle-hint" id="cs-bulk-hint">${esc(t('health.cycle.settings.applyToAllHint'))}</p>
          <div class="cycle-bulk__confirm" data-role="bulk-confirm" role="group" aria-labelledby="cs-bulk-question" hidden>
            <p class="cycle-hint cycle-bulk__question" id="cs-bulk-question" data-role="bulk-confirm-text"></p>
            <div class="cycle-bulk__actions">
              <button type="button" class="btn btn--secondary" data-action="cycle-apply-cancel">${esc(t('common.cancel'))}</button>
              <button type="button" class="btn btn--primary" data-action="cycle-apply-run" aria-describedby="cs-bulk-question">${esc(t('common.confirm'))}</button>
            </div>
          </div>
        </div>
        <hr class="cycle-settings__sep">
        ${formRowsHtml([
          cycleSwitchRow({ id: 'cs-pregnancy', label: t('health.cycle.settings.pregnancyMode'), checked: Boolean(s.pregnancy_mode), hint: t('health.cycle.settings.pregnancyHint') }),
          formRowHtml({
            label: t('health.cycle.settings.dueDate'), labelFor: 'cs-due', field: true,
            attrs: { id: 'cs-due-field', hidden: !s.pregnancy_mode },
            control: `<yuvomi-datepicker id="cs-due" type="date" value="${esc(s.pregnancy_due_date || '')}" min="${esc(dueMin)}" max="${esc(dueMax)}"></yuvomi-datepicker>`,
          }),
        ])}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="cancel">${esc(t('common.cancel'))}</button>
          <button type="submit" class="btn btn--primary">${esc(t('common.save'))}</button>
        </div>
      </form>`,
    onSave(panel) {
      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => closeModal({ force: true }));
      // Datumsfeld nur zeigen, wenn der Schwangerschafts-Modus aktiv ist.
      const pregToggle = panel.querySelector('#cs-pregnancy');
      const dueField = panel.querySelector('#cs-due-field');
      pregToggle?.addEventListener('change', () => { dueField.hidden = !pregToggle.checked; });

      // Tage-vor-Auswahl der Partner-Erinnerung nur zeigen, solange tatsaechlich
      // eine Person gewaehlt ist - dasselbe Zeig-bei-Bedarf-Muster wie das
      // Entbindungstermin-Feld oben.
      const notifyPartnerSelect = panel.querySelector('#cs-notify-partner');
      const notifyPartnerDaysField = panel.querySelector('#cs-notify-partner-days-field');
      notifyPartnerSelect?.addEventListener('change', () => {
        notifyPartnerDaysField.hidden = !notifyPartnerSelect.value;
      });

      // Bulk-Sichtbarkeit: setzt alle bestehenden Einträge auf den oben gewählten
      // Wert. Inline-Bestätigung statt confirmModal - das Modal-System stapelt
      // nicht, ein verschachteltes confirmModal würde die Settings mitsamt noch
      // ungespeicherter Eingaben schließen. Betrifft nur die eigenen Daten.
      const bulkBtn     = panel.querySelector('[data-action="cycle-apply-visibility"]');
      const bulkConfirm = panel.querySelector('[data-role="bulk-confirm"]');
      const bulkText    = panel.querySelector('[data-role="bulk-confirm-text"]');
      const bulkRun     = panel.querySelector('[data-action="cycle-apply-run"]');
      const visSelect   = panel.querySelector('#cs-default-visibility');
      const selectedVisibility = () => visSelect.value || 'private';
      const visLabel = () => t(`health.cycle.visibility.${selectedVisibility()}`);
      const showBulk = (confirming: boolean) => { bulkConfirm.hidden = !confirming; bulkBtn.hidden = confirming; };
      // Button-Label nennt den Zielwert und folgt dem Dropdown - so ist vor dem
      // Klick klar, worauf „alle" gesetzt werden.
      const syncBulkLabel = () => { bulkBtn.textContent = t('health.cycle.settings.applyToAllValue', { visibility: visLabel() }); };
      syncBulkLabel();
      visSelect.addEventListener('change', syncBulkLabel);
      bulkBtn?.addEventListener('click', () => {
        bulkText.textContent = t('health.cycle.settings.applyToAllConfirm', { visibility: visLabel() });
        showBulk(true);
        bulkRun.focus(); // Fokus auf die Bestätigung; SR liest die Frage via aria-describedby
      });
      panel.querySelector('[data-action="cycle-apply-cancel"]')?.addEventListener('click', () => { showBulk(false); bulkBtn.focus(); });
      bulkRun?.addEventListener('click', async () => {
        bulkRun.disabled = true;
        try {
          const { data } = await api.patch('/health/cycle/visibility', { visibility: selectedVisibility() });
          const count = (data?.periods || 0) + (data?.logs || 0);
          showBulk(false);
          window.yuvomi?.showToast(t('health.cycle.settings.applyToAllDone', { count }), 'success');
          await reloadAfterSave(() => healthHooks.reloadCycle!());
        } catch (err) {
          console.error('[Health] cycle bulk visibility error:', err);
          reportError(err, 'health.cycle.saveError', healthHooks.reloadCycle);
        } finally {
          bulkRun.disabled = false;
        }
      });

      panel.querySelector('#cycle-settings-form').addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector('[type="submit"]');
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        const numOr = (sel: string) => { const raw = panel.querySelector(sel).value.trim(); return raw === '' ? null : Number(raw); };
        const pregnant = pregToggle.checked;
        const due = (panel.querySelector('#cs-due').value || '').trim();
        const partnerId = numOr('#cs-notify-partner');
        const body = {
          cycle_length_avg: numOr('#cs-cycle'),
          period_length_avg: numOr('#cs-period'),
          luteal_length: numOr('#cs-luteal') ?? 14,
          track_fertility: panel.querySelector('#cs-fertility').checked,
          contraception: panel.querySelector('#cs-contraception').value || null,
          perimenopause_mode: panel.querySelector('#cs-perimenopause').checked,
          show_pms: panel.querySelector('#cs-show-pms').checked,
          default_visibility: panel.querySelector('#cs-default-visibility').value || 'private',
          remind_period_days_before: numOr('#cs-remind-days'),
          remind_log_daily: panel.querySelector('#cs-remind-log').checked,
          notify_partner_user_id: partnerId,
          // Ohne gewaehlte Person ist der Tage-Wert bedeutungslos (kein
          // Empfaenger) - nicht mitschicken, statt eines von der UI
          // ausgeblendeten, aber dennoch gesendeten Zahlenwerts.
          notify_partner_days_before: partnerId ? numOr('#cs-notify-partner-days') : null,
          pregnancy_mode: pregnant,
          // Termin auch beim Ausschalten behalten (nur im aktiven Modus genutzt) —
          // versehentliches Umschalten löscht die Eingabe dann nicht.
          pregnancy_due_date: due || null,
        };
        const modalContext = captureModalContext();
        submitBtn.disabled = true;
        try {
          cycle.settings = (await api.put('/health/cycle/settings', body)).data || body;
          closeModal({ force: true, context: modalContext });
          window.yuvomi?.showToast(t('health.cycle.settings.saved'), 'success');
          healthHooks.renderCycleShell!();
        } catch (err) {
          console.error('[Health] cycle settings save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.cycle.saveError', healthHooks.reloadCycle);
        }
      });
    },
  });
}
