/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { todayKey } from '/shared/date.ts';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { wireColorPicker } from '/utils/color-picker.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { scheduleMod, scheduleHooks } from '../state.ts';
import { findOverlappingActivePattern, rangeDifference } from '../model.ts';
import { selectedOwner, userName } from '../access.ts';
import { scheduleErrorMessage } from '../errors.ts';
import { wireRangeFollow, reportReversedRange } from '../range-fields.ts';
import { formData } from '../form-values.ts';
import { shiftPresetOptions, applyShiftPreset, pickShiftIcon } from '../presets.ts';
import { formField, shiftFields, userOptions, patternFields, typeOptions, reminderOffsetField } from '../form-fields.ts';
import { dayRowFieldsHtml } from '../views/patterns.ts';
import { wireOccurrenceFieldReactivity, collectFieldValues } from './editor.ts';
import { showToast } from '/utils/toast-show.ts';

type ScheduleForm = HTMLFormElement & { elements: HTMLFormControlsCollection & { is_active: HTMLInputElement; reminder_enabled: HTMLInputElement; reminder_offset_minutes: HTMLSelectElement } };

export function openScheduleCreateModal(view: string, { mode = 'pattern' }: { mode?: string } = {}) {
  let title;
  let markup: Markup = nothing;
  if (view === 'shifts') {
    title = t('schedule.createShiftType');
    markup = html`<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="shift-create">${formField(t('schedule.preset'), (id) => html`<select id="${id}" class="form-input" name="shift_preset">${shiftPresetOptions()}</select>`)}${shiftFields()}<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button><button type="submit" class="btn btn--primary">${t('common.add')}</button></div></form>`;
  } else if (view === 'patterns') {
    // EIN Formular fuer drei Faelle statt drei getrennter Modale: eine
    // wiederkehrende Rotation (Muster), eine einmalige ERSETZUNG eines Tages
    // (frueher "Override", ersetzt was das Muster sagt - NULL ist ein
    // ausdruecklich freier Tag) und eine einmalige ZUSAETZLICHE Schicht
    // (Extra, stapelt sich immer, egal was sonst an dem Tag steht). EIN
    // dreiteiliger Umschalter (.segmented, wie schedule-stat-range__choices)
    // statt zweier verschachtelter Kippschalter - jeder Modus lebt in einem
    // eigenen <fieldset>, das ausser dem aktiven immer disabled ist. Das ist
    // absichtlich mehr als Kosmetik: ein disabled fieldset nimmt FormData UND
    // die native Validierung automatisch aus - ein verstecktes, aber weiterhin
    // required und aktives Feld (wie zuvor "name") blockiert sonst den Submit
    // lautlos, weil Chromium ein unsichtbares Pflichtfeld nicht fokussieren
    // kann, um den Fehler zu zeigen.
    title = t('schedule.addEntry');
    const modes = [['pattern', 'schedule.pattern'], ['replace', 'schedule.override'], ['add', 'schedule.extraBadgeLabel']];
    const ownerField = formField(t('schedule.owner'), (id) => html`<select id="${id}" class="form-input" required name="user_id">${userOptions(selectedOwner())}</select>`, '', { required: true });
    // data-dirty-ignore (S-14): merely switching the segmented Pattern/
    // Override/Extra control rewrites this hidden value - without the
    // opt-out, modal.js's dirty guard read that as a real change and
    // prompted "Discard changes?" on Escape even though nothing was typed.
    const modeField = html`<input type="hidden" name="mode" ${fieldDefault(mode)} data-dirty-ignore>`;
    // Kein zweites sichtbares Label hier - der Modaltitel sagt bereits
    // "Add entry", ein identisches Label direkt darunter war reine
    // Wiederholung. `aria-label` traegt den Kontext weiterhin fuer
    // Screenreader, ohne ihn ein zweites Mal sichtbar zu zeigen.
    const modeBar = html`<div class="segmented schedule-create-mode" role="group" aria-label="${t('schedule.addEntry')}">${modes.map(([value, key]) => html`<button type="button" class="segmented__item${mode === value ? ' is-active' : ''}" data-mode="${value}" aria-pressed="${mode === value ? 'true' : 'false'}">${t(key)}</button>`)}</div>`;
    const patternSection = html`<fieldset data-field="mode-pattern" ?hidden=${mode !== 'pattern'} ?disabled=${mode !== 'pattern'}>${patternFields()}</fieldset>`;
    // Kein Einzeltag-/Zeitraum-Umschalter mehr: ein einzelner Tag ist einfach
    // ein Zeitraum, dessen Von und Bis gleich sind (beide defaulten auf
    // heute) - dieselbe Sache doppelt abzufragen war die eigentliche
    // Redundanz. saveCreatedSchedule() entscheidet an einer Stelle
    // (range_from === range_to), ob der Einzeltag-Endpunkt oder /fill mit
    // Rueckfrage genommen wird - fuer den haeufigen Einzeltag-Fall aendert
    // sich am Verhalten nichts.
    const oneTimeSection = html`<fieldset data-field="one-time-shared" ?hidden=${mode === 'pattern'} ?disabled=${mode === 'pattern'}>${formField(t('schedule.rangeFrom'), html`<yuvomi-datepicker name="range_from" type="date" label="${t('schedule.rangeFrom')}" value="${todayKey()}"></yuvomi-datepicker>`)}${formField(t('schedule.rangeTo'), html`<yuvomi-datepicker name="range_to" type="date" label="${t('schedule.rangeTo')}" value="${todayKey()}"></yuvomi-datepicker>`)}${formField(t('schedule.note'), (id) => html`<input id="${id}" class="form-input" name="note" maxlength="5000">`)}</fieldset>`;
    // Zwei Auswahlfelder, nicht eins: ein Override darf frei sein (NULL,
    // schedule_overrides.shift_type_id ist nullable), ein Extra nicht
    // (schedule_extra_shifts.shift_type_id ist NOT NULL) - deshalb traegt
    // nur die Ersetzen-Variante die Option "Freier Tag".
    const replaceSection = html`<fieldset data-field="mode-replace" ?hidden=${mode !== 'replace'} ?disabled=${mode !== 'replace'}>${formField(t('schedule.shiftType'), (id) => html`<select id="${id}" class="form-input" name="shift_type_id">${typeOptions(null)}</select>`)}</fieldset>`;
    // Anders als "Ersetzen" (dessen freier Tag defaultet, also nie eigene
    // Felder traegt) waehlt ein natives <select> ohne `includeFree` und ohne
    // explizit markierte Auswahl (typeOptions(null, false)) schon selbst den
    // ERSTEN echten Schichttyp - der Feld-Unterblock muss also von Anfang an
    // zu GENAU diesem (impliziten) Typ passen, nicht erst nach dem ersten
    // manuellen Wechsel (der einzige Moment, in dem
    // wireOccurrenceFieldReactivity() ihn bisher nachzog). Dieselbe
    // Reihenfolge wie openExtraGroupEditModal(): Reminder-Feld, dann der
    // Feld-Unterblock.
    // S-02/S-07: ohne einen einzigen Schichttyp ist typeOptions(null, false)
    // ein <select> mit NULL Optionen - ein Klick auf Speichern landete bisher
    // beim Server, der den rohen Text "shift_type_id must be a positive
    // number." zurueckgab. `required` laesst den Browser das jetzt selbst
    // verhindern, der Hinweis ersetzt das leere <select> ganz (ein leerer
    // Waehler ist kein Formularfeld, das ausfuellbar waere), und der
    // Speichern-Knopf bleibt bedienbar (Dialogregel D4, R24): wer ohne Typ
    // absendet, bekommt den Hinweis als Meldung (saveCreatedSchedule,
    // reportMissingShiftTypes) - kein Absenden ohne Typ, kein grauer Knopf,
    // der nicht sagt, was fehlt.
    const addSection = html`<fieldset data-field="mode-add" ?hidden=${mode !== 'add'} ?disabled=${mode !== 'add'}>${scheduleMod.state.types.length
      ? formField(t('schedule.shiftType'), (id) => html`<select id="${id}" class="form-input" required name="shift_type_id">${typeOptions(null, false)}</select>`, '', { required: true })
      : html`<p class="form-hint schedule-no-types-hint">${t('schedule.noShiftTypesHint')}</p>`}${reminderOffsetField(null)}${dayRowFieldsHtml(scheduleMod.state.types[0]?.id ?? null)}</fieldset>`;
    const footer = html`<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button><button type="submit" class="btn btn--primary" data-role="save-entry">${t('common.add')}</button></div>`;
    markup = html`<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="pattern-create">${ownerField}${modeField}${modeBar}${patternSection}${oneTimeSection}${replaceSection}${addSection}${footer}</form>`;
  }
  openModal({
    staged: true, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title,
    size: 'md',
    mount: (body: HTMLElement) => draw(body, markup),
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form') as HTMLFormElement | null;
      form?.querySelector('[name="shift_preset"]')?.addEventListener('change', () => applyShiftPreset(form as HTMLFormElement));
      wireColorPicker(form as HTMLFormElement);
      // Wie der Fuell-Umschalter direkt darunter: das Modal haengt an
      // document.body, ausserhalb von `root` - der Klick-Delegierte in
      // action() erreicht es nicht, also eigens verdrahten.
      form?.querySelector('[data-action="pick-shift-icon"]')?.addEventListener('click', (event) => pickShiftIcon(event.currentTarget as HTMLElement));
      // Ein dreiteiliger Umschalter statt zweier verschachtelter Kippschalter:
      // jeder Klick setzt `hidden` UND `disabled` gemeinsam auf jedem
      // <fieldset> - `disabled` ist der eigentliche Fix, nicht nur Kosmetik,
      // siehe Kommentar oben an der Formularerzeugung.
      // Die Kapsel des Umschalters gleitet wie jede Segmentleiste (Kanon,
      // Runde 7 D8) und folgt dem Klassenwechsel unten selbst.
      const modeBar = form?.querySelector<HTMLElement>('.schedule-create-mode');
      if (modeBar) attachSegmentIndicator(modeBar);
      form?.querySelectorAll<HTMLElement>('[data-mode]').forEach((button) => {
        button.addEventListener('click', () => {
          const mode = button.dataset.mode as string;
          form!.querySelector<HTMLInputElement>('[name="mode"]')!.value = mode;
          form!.querySelectorAll<HTMLElement>('[data-mode]').forEach((item) => {
            const active = item.dataset.mode === mode;
            item.classList.toggle('is-active', active);
            item.setAttribute('aria-pressed', String(active));
          });
          const setGroup = (field: string, enabled: boolean) => {
            const fieldset = form!.querySelector<HTMLFieldSetElement>('[data-field="' + field + '"]')!;
            fieldset.hidden = !enabled;
            fieldset.disabled = !enabled;
          };
          setGroup('mode-pattern', mode === 'pattern');
          setGroup('one-time-shared', mode !== 'pattern');
          setGroup('mode-replace', mode === 'replace');
          setGroup('mode-add', mode === 'add');
        });
      });
      form?.querySelector('[name="reminder_enabled"]')?.addEventListener('change', (event) => {
        form!.querySelector<HTMLSelectElement>('[name="reminder_offset_minutes"]')!.disabled = !(event.currentTarget as HTMLInputElement).checked;
      });
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}

/**
 * "Extra" ohne einen einzigen Schichttyp (S-02/S-07): der Primaerknopf bleibt
 * bedienbar (D4), und das Absenden meldet sich an der Stelle, an der sonst die
 * Typ-Auswahl stuende - der Hinweis wird zur Meldung und nimmt den Fokus.
 * @returns {boolean} true, wenn nichts gesendet werden darf
 */
export function reportMissingShiftTypes(form: HTMLFormElement | null) {
  if (form?.dataset.form !== 'pattern-create') return false;
  if (form.querySelector<HTMLInputElement>('[name="mode"]')?.value !== 'add' || scheduleMod.state.types.length) return false;
  const hint = form.querySelector<HTMLElement>('.schedule-no-types-hint');
  if (!hint) return false;
  hint.classList.add('form-hint--danger');
  hint.setAttribute('role', 'alert');
  hint.tabIndex = -1;
  hint.focus({ preventScroll: false });
  return true;
}

export async function saveCreatedSchedule(event: Event) {
  event.preventDefault();
  const form = event.currentTarget as ScheduleForm;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  if (reportMissingShiftTypes(form)) return;
  const data: Record<string, any> = formData(form);
  if (reportReversedRange(form, data)) return;
  // Der Dialog, aus dem gesendet wird - VOR der ersten Rueckfrage und Anfrage
  // festgehalten: geschlossen wird am Ende nur er, nicht einer, der waehrend
  // der Anfrage aufgegangen ist (#1997).
  const modalContext = captureModalContext();
  try {
    if (form.dataset.form === 'shift-create') await api.post('/schedule/shift-types', data);
    if (form.dataset.form === 'pattern-create') {
      if (data.mode === 'pattern') {
        data.user_id = Number(data.user_id);
        data.cycle_length = Number(data.cycle_length);
        data.is_active = form.elements.is_active.checked;
        // S-05: eine neue AKTIVE Karte, die eine bestehende aktive Karte
        // derselben Person ueberschneidet, flippt jede Ansicht sofort auf sich
        // selbst (server-seitig gewinnt "valid_from DESC, id DESC" - siehe
        // resolveWinningPatternId()) - bisher war der Ueberlappungs-Banner das
        // einzige (nachtraegliche) Signal dafuer. Eine inaktive Karte kann
        // nichts ueberschreiben, deshalb kein Check in diesem Zweig.
        if (data.is_active) {
          const overlap = findOverlappingActivePattern(scheduleMod.state.patterns, data.user_id, data.valid_from || null, data.valid_until || null);
          if (overlap) {
            // confirmOverModal statt confirmModal: dieses Anlege-Formular ist
            // noch offen (siehe der gleiche Grund am "replace"-Zweig unten) -
            // "Abbrechen" soll die getippten Felder nicht loeschen.
            //
            // closeOnConfirm: false (Review zu #1099) - der Schreibversuch
            // (api.post weiter unten) laeuft ERST NACH der Bestaetigung.
            // Schloesse confirmOverModal hier schon selbst, waere das
            // Formular bei einem fehlgeschlagenen POST bereits weg, und der
            // Fehler-Toast erschiene ueber einer leeren Seite statt ueber dem
            // noch getippten Formular. Der gemeinsame Erfolgspfad am Ende von
            // saveCreatedSchedule() schliesst stattdessen.
            const confirmed = await confirmOverModal(
              t('schedule.patternOverlapConfirmTitle', { user: userName(data.user_id) }),
              { confirmLabel: t('schedule.patternOverlapConfirmAction'), detail: t('schedule.patternOverlapConfirmDetail', { name: overlap.name }), closeOnConfirm: false },
            );
            if (!confirmed) return;
          }
        }
        await api.post('/schedule/patterns', data);
      } else if (data.mode === 'replace') {
        const userId = Number(data.user_id);
        const shiftTypeId = data.shift_type_id ? Number(data.shift_type_id) : null;
        const fieldValues = collectFieldValues(form.querySelector('[data-field="mode-replace"]'));
        // Kein Umschalter mehr - ein einzelner Tag ist einfach ein Zeitraum,
        // dessen Von und Bis gleich sind. Nur ein echter Mehrtagesbereich
        // bekommt die Rueckfrage, das entspricht dem bisherigen Verhalten
        // fuer den (haeufigeren) Einzeltag-Fall unveraendert.
        if (data.range_from === data.range_to) {
          await api.put('/schedule/overrides/' + encodeURIComponent(data.range_from), { user_id: userId, shift_type_id: shiftTypeId, note: data.note, field_values: fieldValues });
        } else {
          const type = scheduleMod.state.types.find((item) => Number(item.id) === shiftTypeId);
          const typeLabel = type ? (shiftTypeLabel(type)) : t('schedule.freeDay');
          // confirmOverModal statt confirmModal: dieser Aufruf laeuft WAEHREND
          // das Anlege-Formular noch offen ist. confirmModal haengt an
          // openModal, und das schliesst ein bereits offenes Modal mit
          // `force: true` weg (kein Stacking) - "Abbrechen" hier, der einzige
          // Grund ueberhaupt nachzufragen, vernichtete damit lautlos jedes
          // getippte Feld. confirmOverModal parkt das Formular stattdessen und
          // gibt es bei "Abbrechen" unveraendert zurueck (H-3).
          //
          // closeOnConfirm: false (Review zu #1099) - der Schreibversuch laeuft
          // ERST NACH der Bestaetigung. Schloesse confirmOverModal hier schon
          // selbst, waere das Formular bei einem fehlgeschlagenen POST bereits
          // weg, und der Fehler-Toast erschiene ueber einer leeren Seite statt
          // ueber dem noch getippten Formular. Der gemeinsame Erfolgspfad am
          // Ende von saveCreatedSchedule() schliesst stattdessen.
          const confirmed = await confirmOverModal(
            t('schedule.fillRangeConfirmTitle'),
            { confirmLabel: t('schedule.fillRange'), detail: t('schedule.fillRangeConfirmDetail', { from: dateText(data.range_from), to: dateText(data.range_to), type: typeLabel }), closeOnConfirm: false },
          );
          if (!confirmed) return;
          await api.post('/schedule/overrides/fill', { user_id: userId, from: data.range_from, to: data.range_to, shift_type_id: shiftTypeId, note: data.note, field_values: fieldValues });
        }
      } else {
        const payload = {
          user_id: Number(data.user_id),
          shift_type_id: Number(data.shift_type_id),
          note: data.note,
          reminder_offset_minutes: form.elements.reminder_enabled.checked ? Number(data.reminder_offset_minutes) : null,
          field_values: collectFieldValues(form.querySelector('[data-field="mode-add"]')),
        };
        if (data.range_from === data.range_to) {
          await api.post('/schedule/extras', { ...payload, date_key: data.range_from });
        } else {
          await api.post('/schedule/extras/fill', { ...payload, from: data.range_from, to: data.range_to });
        }
      }
    }
    if (form.dataset.form === 'override-edit') {
      const userId = Number(data.user_id);
      const shiftTypeId = data.shift_type_id ? Number(data.shift_type_id) : null;
      const type = scheduleMod.state.types.find((item) => Number(item.id) === shiftTypeId);
      const typeLabel = type ? (shiftTypeLabel(type)) : t('schedule.freeDay');
      const fieldValues = collectFieldValues(form);
      // Gleicher Grund wie im "replace"-Zweig oben: das Editier-Formular ist
      // beim Speichern noch offen, confirmOverModal parkt es statt es beim
      // Nachfragen zu vernichten (H-3). closeOnConfirm: false aus demselben
      // Grund wie dort (Review zu #1099): der Schreibversuch folgt erst nach
      // der Bestaetigung, und ein fehlgeschlagener POST soll das Formular
      // noch vorfinden, nicht ein bereits geschlossenes Modal.
      const confirmed = await confirmOverModal(
        t('schedule.fillRangeConfirmTitle'),
        { confirmLabel: t('schedule.save'), detail: t('schedule.fillRangeConfirmDetail', { from: dateText(data.from), to: dateText(data.to), type: typeLabel }), closeOnConfirm: false },
      );
      if (!confirmed) return;
      await api.post('/schedule/overrides/fill', { user_id: userId, from: data.from, to: data.to, shift_type_id: shiftTypeId, note: data.note, field_values: fieldValues });
      // Was ausserhalb der neuen Spanne lag, aber zur alten gehoerte, muss weg -
      // sonst bliebe ein verkuerztes Ende als Karteileiche stehen (fill fasst
      // nur die neue Spanne an, nie das, was davor oder danach lag).
      const leftovers = rangeDifference(data.original_from, data.original_to, data.from, data.to);
      for (const span of leftovers) {
        await api.delete(`/schedule/overrides?user_id=${userId}&from=${span.from}&to=${span.to}`);
      }
    }
    if (form.dataset.form === 'extra-edit-range') {
      const payload = {
        user_id: Number(data.user_id),
        shift_type_id: Number(data.shift_type_id),
        note: data.note,
        reminder_offset_minutes: form.elements.reminder_enabled.checked ? Number(data.reminder_offset_minutes) : null,
        field_values: collectFieldValues(form),
      };
      // Extras kennen kein ON CONFLICT wie Overrides - erst die neuen Zeilen
      // fuer den (moeglicherweise verschobenen/veraenderten) Zeitraum anlegen,
      // dann die alten IDs loeschen. In dieser Reihenfolge kostet ein
      // fehlgeschlagener zweiter Schritt hoechstens ein Duplikat, nie einen
      // Datenverlust.
      if (data.from === data.to) {
        await api.post('/schedule/extras', { ...payload, date_key: data.from });
      } else {
        await api.post('/schedule/extras/fill', { ...payload, from: data.from, to: data.to });
      }
      for (const id of data.ids.split(',')) {
        await api.delete(`/schedule/extras/${id}`);
      }
    }
    await reloadAfterSave(() => scheduleHooks.reloadAfterWrite!());
    scheduleHooks.renderPage!();
    await closeModal({ force: true, context: modalContext });
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Der Dialog bleibt offen mit der Eingabe; nur der Satz.
    showToast(scheduleErrorMessage(error), 'danger');
  }
}
