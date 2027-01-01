import type { CustomField } from './types.ts';
import { showToast } from '/utils/toast-show.ts';
import type { ShiftType, ShiftTypeField, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { shiftTimeText } from '/utils/date-format.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { makeSortable } from '/utils/sortable.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { setColorPickerValue, wireColorPicker } from '/utils/color-picker.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { colorField, deleteUnlessGone, formData, formField, formatHours, isFullDayShift, isNightShift, option, readOnly, renderSchedulePage, requestReload, scheduleErrorMessage, shiftMinutes, shiftUnitHtml, state, submitOnce } from './shared.ts';
import { ALL_PRESETS, plansLineHtml, presetShortWord, shiftPresetLabel, shiftPresetOptions } from './setup.ts';
import { colorStyle, fitWords, wordHtml } from './parts.ts';
import { navigate } from '/shell/navigation.ts';
import { scheduleRouteForView } from '/utils/schedule-tabs.ts';

// DER SCHICHTART-DIALOG (Anlegen UND Bearbeiten, ein Dialog - Entscheidung R17,
// E1). Oben die Vorschau, die beim Tippen und Waehlen mitgeht: wie die
// Schichtart im Dienstplan (Block), im Kalender (Balken) und auf "Heute"
// (Kapsel) aussieht. Darunter die Felder, die Zeitspanne als EIN Paar mit
// einem Hinweis zu Nachtschicht und 24-h-Dienst, die eigenen Felder als
// Schalterzeilen und im Fuss - beim Bearbeiten - "Loeschen" am Anfang.
// Der Dialog haengt an document.body, ausserhalb von `root`: der Klick-
// Delegierte der Seite erreicht ihn nicht, also verdrahtet er sich selbst.

/** A named control of the dialog's form. */
const control = (form: HTMLFormElement | null | undefined, name: string) => (form?.elements.namedItem(name) ?? null) as HTMLInputElement | null;

/**
 * The short code suggested for a new type: a word, not a letter - it stands in the narrow boxes of the week and
 * the month when the name does not fit. The first word of the name without "-schicht"/"-dienst"/"shift"; '' when
 * that is still longer than the field takes (nothing is cut).
 */
function suggestShortWord(name: string) {
  const first = String(name ?? '').trim().split(/[\s\-\u2013/]+/)[0] ?? '';
  const word = first.replace(/^(.{3,})(schicht|dienst|shift)$/i, '$1').replace(/\.$/, '');
  return word.length <= 12 ? word : '';
}

/** While the short code of a new type has not been typed by hand, it follows the name. */
function followName(form: HTMLFormElement, target: any) {
  const code = control(form, 'short_code');
  if (!code?.dataset) return;
  if (target?.name === 'short_code') delete code.dataset.follow;
  else if (target?.name === 'name' && code.dataset.follow) code.value = suggestShortWord(control(form, 'name')!.value);
}

/** Was die Vorschau und der Hinweis vom Formular wissen muessen. */
function readTypeDraft(form: HTMLFormElement) {
  const value = (name: string) => String(control(form, name)?.value ?? '').trim();
  return {
    name: value('name'),
    short_code: value('short_code'),
    color: value('color'),
    icon: value('icon'),
    start_time: value('start_time') || null,
    end_time: value('end_time') || null,
  };
}

/**
 * Der Hinweis unter der Zeitspanne. Nacht: das Ende liegt nach 00:00 auf dem
 * Folgetag (isNightShift, eine Spaetschicht bis 00:00 ist keine). 24-h-Dienst:
 * Beginn = Ende. Ohne beide Zeiten: ein Tagesetikett (Urlaub, krank). Pure,
 * damit ein Test die Faelle ohne DOM prueft.
 * @returns {{ kind: 'overnight'|'fullDay'|'allDay', text: string }|null}
 */
function timeHint(draft: any) {
  if (!draft?.start_time && !draft?.end_time) return { kind: 'allDay', text: t('schedule.setup.hintAllDay') };
  if (!draft.start_time || !draft.end_time) return null;
  if (isFullDayShift(draft)) return { kind: 'fullDay', text: t('schedule.setup.hintFullDay') };
  if (isNightShift(draft)) return { kind: 'overnight', text: t('schedule.setup.hintOvernight', { duration: formatHours(shiftMinutes(draft)) }) };
  return null;
}

/** Die Kapsel "Heute": Symbol, Name, Zeitspanne - wie die Schichtart im Heute-Block steht. */
function todayChipHtml(type: ShiftType | null | undefined) {
  if (!type) return '';
  const span = shiftTimeText(type) || t('schedule.allDay');
  return '<span class="schedule-type-preview__today">'
    + (type.icon ? '<i data-lucide="' + esc(type.icon) + '" aria-hidden="true"></i>' : '')
    + '<b>' + esc(type.name) + '</b><span>' + esc(span) + '</span></span>';
}

/** Die Vorschau aus einem Entwurf: Block (Dienstplan), Balken (Kalender), Kapsel (Heute). */
function typePreviewHtml(draft: any) {
  const type = { ...draft, id: 0, name: draft.name || t('schedule.shiftType') };
  const item = (key: string, html: string) => '<span class="schedule-type-preview__item"><small>' + esc(t(`schedule.setup.preview${key}`)) + '</small>' + html + '</span>';
  return '<span class="schedule-type-preview__label">' + esc(t('schedule.setup.previewLabel')) + '</span>'
    + item('Roster', '<span class="sv-cell sv-shift schedule-type-preview__cell"' + colorStyle(type as ShiftType) + '>' + wordHtml(type.name, type.short_code, 'sv-cell__word') + '</span>')
    + item('Calendar', shiftUnitHtml(type, { variant: 'bar' }))
    + item('Today', todayChipHtml(type));
}

function setHint(element: HTMLElement, hint: ReturnType<typeof timeHint>) {
  if (!element) return;
  element.hidden = !hint;
  element.dataset.hintKind = hint?.kind ?? '';
  element.textContent = hint?.text ?? '';
}

/** Zieht Vorschau und Zeithinweis auf den Stand des Formulars nach. */
function updateTypePreview(form: HTMLFormElement) {
  if (!form?.querySelector) return;
  const draft = readTypeDraft(form);
  const preview = form.querySelector<HTMLElement>('[data-type-preview]');
  if (preview) {
    preview.replaceChildren();
    preview.insertAdjacentHTML('beforeend', typePreviewHtml(draft));
    window.lucide?.createIcons({ el: preview });
    fitWords(preview);
  }
  setHint(form.querySelector<HTMLElement>('[data-time-hint]')!, timeHint(draft));
}

function setShiftIconButtonIcon(button: HTMLElement, iconName: string) {
  button.querySelectorAll<HTMLElement>('i[data-lucide], svg.lucide').forEach((el: HTMLElement) => el.remove());
  button.insertAdjacentHTML('afterbegin', '<i data-lucide="' + esc(iconName || 'plus') + '" aria-hidden="true"></i>');
  window.lucide?.createIcons({ el: button });
}

function applyShiftPreset(form: HTMLFormElement) {
  const selected = ALL_PRESETS.find((preset) => preset.key === control(form, 'shift_preset')?.value);
  if (!selected) return;
  control(form, 'name')!.value = shiftPresetLabel(selected.key);
  control(form, 'short_code')!.value = presetShortWord(selected);
  control(form, 'start_time')!.value = selected.startTime ?? '';
  control(form, 'end_time')!.value = selected.endTime ?? '';
  setColorPickerValue(form.querySelector<HTMLElement>('[data-color-picker]'), selected.color);
  control(form, 'icon')!.value = selected.icon ?? '';
  const iconButton = form.querySelector<HTMLElement>('[data-action="pick-shift-icon"]');
  if (iconButton) setShiftIconButtonIcon(iconButton, selected.icon);
  updateTypePreview(form);
}

/**
 * Oeffnet die Symbolauswahl fuer den Knopf, der gerade geklickt wurde, und
 * schreibt das Ergebnis ins versteckte `icon`-Feld desselben Formulars.
 */
async function pickShiftIcon(button: HTMLElement) {
  const form = button.closest('form');
  const hidden = control(form, 'icon');
  if (!hidden) return;
  const { openIconPicker } = await import('/components/icon-picker.ts');
  const chosen = await openIconPicker(hidden.value || null, { owner: button });
  if (chosen === undefined) return;
  hidden.value = chosen ?? '';
  setShiftIconButtonIcon(button, chosen ?? '');
  updateTypePreview(form!);
}

function shiftFields(type: Partial<ShiftType> = {}) {
  return [
    formField(t('schedule.name'), '<input class="form-input" required name="name" maxlength="200" value="' + esc(type.name ?? '') + '">'),
    // Kurzcode und Symbol als ein Paar: beide klein, beide sagen "wie erkenne ich sie".
    '<div class="form-pair schedule-code-pair">'
      + formField(t('schedule.shortCode'), '<input class="form-input" name="short_code" maxlength="12" value="' + esc(type.short_code ?? '') + '">')
      // EIN Bedienelement fuer das Symbol (Critique R24 G1-Schichtplan-P2-3):
      // ohne Symbol steht kein durchgestrichenes Bild ("image-off" las sich wie
      // ein Fehler), sondern das Plus der Auswahl, die man gleich oeffnet.
      + formField(t('schedule.icon'), '<button type="button" class="btn btn--secondary schedule-icon-picker" data-action="pick-shift-icon">'
        + '<i data-lucide="' + esc(type.icon || 'plus') + '" aria-hidden="true"></i>'
        + '<span>' + esc(t('schedule.chooseIcon')) + '</span></button>'
        + '<input type="hidden" name="icon" value="' + esc(type.icon ?? '') + '">')
      + '</div>',
    colorField(type.color),
    // Beginn und Ende in EINER Zeile (`.form-pair`, Critique R24
    // G1-Schichtplan-P2-3) - die Zeitspanne liest sich wie im Termin-Dialog
    // als ein Paar; im schmalen Blatt faellt sie von selbst untereinander.
    '<div class="form-pair schedule-time-pair">'
      + formField(t('schedule.startTime'), '<yuvomi-datepicker name="start_time" type="time" label="' + esc(t('schedule.startTime')) + '" value="' + esc(type.start_time ?? '') + '"></yuvomi-datepicker>')
      + formField(t('schedule.endTime'), '<yuvomi-datepicker name="end_time" type="time" label="' + esc(t('schedule.endTime')) + '" value="' + esc(type.end_time ?? '') + '"></yuvomi-datepicker>')
      + '</div>',
  ].join('');
}

// ---------------------------------------------------------------------------
// Eigene Felder der Schichtart
// ---------------------------------------------------------------------------

function shiftTypeFieldRow(field: ShiftTypeField) {
  return '<div class="schedule-type-field-row" data-type-field-row data-custom-field-id="' + field.id + '">'
    + '<button type="button" class="schedule-type-field-row__handle" aria-hidden="true" tabindex="-1"><i data-lucide="grip-vertical" aria-hidden="true"></i></button>'
    + '<span class="schedule-type-field-row__name">' + esc(field.name) + '</span>'
    + '<label class="toggle schedule-type-field-row__overlay"><input type="checkbox" role="switch" data-show-in-overlay' + (field.show_in_overlay ? ' checked' : '') + '><span class="toggle__track" aria-hidden="true"></span>' + esc(t('schedule.showInOverlay')) + '</label>'
    + '<button type="button" class="btn btn--secondary btn--icon" data-action="move-type-field" data-direction="up" aria-label="' + esc(t('schedule.moveUp')) + '"><i data-lucide="chevron-up" aria-hidden="true"></i></button>'
    + '<button type="button" class="btn btn--secondary btn--icon" data-action="move-type-field" data-direction="down" aria-label="' + esc(t('schedule.moveDown')) + '"><i data-lucide="chevron-down" aria-hidden="true"></i></button>'
    + rowActionHtml({ icon: 'x', action: 'remove-type-field', label: t('common.removeNamed', { name: field.name }) })
    + '</div>';
}

/** Pure: die Felder des Haushalts, die an dieser Schichtart (noch) nicht haengen. */
function availableTypeFields(customFields: CustomField[], attachedIds: ReadonlyArray<number | string | undefined>) {
  const taken = new Set([...attachedIds].map(Number));
  return customFields.filter((field: ShiftTypeField) => !taken.has(Number(field.id)));
}

// Der Abschnitt "Eigene Felder": rein lokale Aenderungen (hinzufuegen/
// entfernen/umsortieren/Overlay-Haken), die das EINE "Speichern" des Dialogs
// mitschreibt (saveShiftType()).
function shiftTypeFieldsEditor(type: ShiftType) {
  const available = availableTypeFields(state.customFields, (type.fields ?? []).map((field: ShiftTypeField) => field.id));
  const rows = (type.fields ?? []).map(shiftTypeFieldRow).join('');
  // DIE AUSWAHL STEHT IMMER IM MARKUP (#1775), ohne waehlbares Feld nur
  // `hidden`: ein versehentlich entferntes Feld muss sich im selben Dialog
  // wieder anhaengen lassen. syncTypeFieldPicker() fuehrt sie nach jedem
  // Anhaengen und Entfernen nach.
  const picker = '<div class="schedule-type-field-add" data-field-add' + (available.length ? '' : ' hidden') + '>'
      // Kein sichtbares Label: die Abschnittsueberschrift steht direkt darueber.
      // Ohne Namen sagt ein Screenreader nur "Kombinationsfeld" und den Namen
      // des ersten Feldes als Wert (#1782).
      + '<select class="form-input" data-field-picker="' + type.id + '" aria-label="' + esc(t('schedule.fieldPickerLabel')) + '">' + available.map((field: CustomField) => option(field.id, field.name)).join('') + '</select>'
      + '<button type="button" class="btn btn--secondary" data-action="add-type-field" data-id="' + type.id + '">' + esc(t('common.add')) + '</button>'
      + '</div>';
  const body = '<div class="schedule-type-fields-rows" data-type-fields-rows="' + type.id + '">'
    + (rows || '<p class="u-meta">' + esc(t('schedule.noFieldsAttached')) + '</p>') + '</div>'
    + picker;
  return '<section class="schedule-type-fields" aria-labelledby="schedule-type-fields-label-' + type.id + '">'
    + '<h3 class="form-label" id="schedule-type-fields-label-' + type.id + '">' + esc(t('schedule.attachedFields')) + '</h3>'
    // Wo die Werte stehen: die Schichtart haengt nur das Feld an, getippt wird es je Tag.
    + '<p class="form-hint schedule-type-fields__hint">' + esc(t('schedule.fieldsValueHint')) + '</p>'
    + body + '</section>';
}

/* WAS "ENTFERNEN" MITNAHM, BRINGT "HINZUFUEGEN" ZURUECK (#1775, Review). Die
 * Zeile traegt den Haken "Im Overlay zeigen"; wer ein Feld versehentlich
 * entfernte und wieder anhaengte, bekam es ohne den Haken zurueck, und
 * Speichern schrieb das fest - das Feld verschwand still aus Plan, Kalender
 * und ICS. Gemerkt wird je Formular, also je geoeffnetem Dialog. */
const removedOverlayState = new WeakMap();

/**
 * Zieht die Feld-Auswahl auf den Stand der Zeilen nach: waehlbar ist jedes
 * Feld des Haushalts, das gerade KEINE Zeile hat, in der Reihenfolge der
 * Feldliste. Ein angehaengtes Feld verlaesst die Auswahl, ein entferntes kehrt
 * zurueck (#1775). Ohne waehlbares Feld ist die Auswahl `hidden`.
 */
function syncTypeFieldPicker(scope: ParentNode | null) {
  const picker = scope?.querySelector<HTMLSelectElement>('[data-field-picker]');
  if (!picker) return;
  const attached = [...scope!.querySelectorAll<HTMLElement>('[data-type-field-row]')].map((row) => row.dataset.customFieldId);
  const available = availableTypeFields(state.customFields, attached);
  const keep = String(picker.value ?? '');
  picker.replaceChildren();
  picker.insertAdjacentHTML('beforeend', available.map((field: CustomField) => option(field.id, field.name, String(field.id) === keep)).join(''));
  picker.closest<HTMLElement>('[data-field-add]')?.toggleAttribute('hidden', available.length === 0);
}

/** Die eigenen Felder einer Schichtart, wie sie im Dialog gerade stehen. */
function collectShiftTypeFields(form: HTMLFormElement) {
  const container = form.querySelector<HTMLElement>('[data-type-fields-rows]');
  if (!container) return null;
  return [...container.querySelectorAll<HTMLElement>('[data-type-field-row]')].map((row, index) => ({
    custom_field_id: Number(row.dataset.customFieldId),
    position: index,
    show_in_overlay: row.querySelector<HTMLInputElement>('[data-show-in-overlay]')?.checked ?? false,
  }));
}

// Drag ist NIE der einzige Weg (siehe utils/sortable.ts) - die Auf/Ab-Knoepfe
// in shiftTypeFieldRow() bedienen dieselbe lokale Umsortierung tastaturbasiert.
// `onEnd` bleibt bewusst leer: SortableJS hat das DOM bereits physisch
// umgestellt, und erst der Speichern-Klick schreibt etwas.
function wireShiftTypeFieldSortables(body: HTMLElement) {
  body.querySelectorAll<HTMLElement>('[data-type-fields-rows]').forEach((listEl: HTMLElement) => {
    makeSortable(listEl, { handle: '.schedule-type-field-row__handle', onEnd: () => {} }).catch(() => {});
  });
}

/**
 * Die rein lokalen Handgriffe des Dialogs: Symbol waehlen, eigene Felder
 * hinzufuegen, entfernen, umsortieren. Kein API-Aufruf - erst das EINE
 * "Speichern" schreibt.
 */
function typeDialogAction(button: HTMLElement) {
  const kind = button.dataset.action;
  if (kind === 'pick-shift-icon') { pickShiftIcon(button); return; }
  if (kind === 'add-type-field') {
    const scope = button.closest('form');
    const container = scope?.querySelector<HTMLElement>('[data-type-fields-rows]');
    const picker = scope?.querySelector<HTMLSelectElement>('[data-field-picker]');
    if (!container || !picker?.value) return;
    const field = state.customFields.find((item) => Number(item.id) === Number(picker.value));
    if (!field) return;
    container.querySelector<HTMLElement>('.u-meta')?.remove();
    // Ein Feld, das in DIESEM Dialog entfernt wurde, kommt mit seinem Haken
    // zurueck (removedOverlayState); ein neues beginnt ohne.
    const overlay = removedOverlayState.get(scope!)?.get(String(field.id)) ?? false;
    container.insertAdjacentHTML('beforeend', shiftTypeFieldRow({ ...field, show_in_overlay: overlay }));
    syncTypeFieldPicker(scope);
    window.lucide?.createIcons({ el: container.parentElement });
    // War das das letzte waehlbare Feld, ist die Auswahl samt diesem Knopf
    // jetzt verborgen - der Fokus geht auf die neue Zeile statt ins Leere.
    if (button.closest<HTMLElement>('[hidden]')) container.lastElementChild?.querySelector<HTMLElement>('[data-action="remove-type-field"]')?.focus();
    return;
  }
  if (kind === 'remove-type-field') {
    const row = button.closest<HTMLElement>('[data-type-field-row]');
    const container = row?.closest<HTMLElement>('[data-type-fields-rows]');
    const scope = button.closest('form');
    if (row && scope) {
      if (!removedOverlayState.has(scope)) removedOverlayState.set(scope, new Map());
      removedOverlayState.get(scope)!.set(String(row.dataset.customFieldId), Boolean(row.querySelector<HTMLInputElement>('[data-show-in-overlay]')?.checked));
    }
    row?.remove();
    if (container && !container.children.length) container.insertAdjacentHTML('beforeend', '<p class="u-meta">' + esc(t('schedule.noFieldsAttached')) + '</p>');
    // Das entfernte Feld kehrt in die Auswahl zurueck (#1775).
    syncTypeFieldPicker(scope);
    return;
  }
  // Tastaturbedienbarer Reorder-Pfad neben dem Ziehen ueber makeSortable()
  // (utils/sortable.ts verlangt genau das).
  if (kind === 'move-type-field') {
    const row = button.closest<HTMLElement>('[data-type-field-row]');
    const sibling = button.dataset.direction === 'up' ? row?.previousElementSibling : row?.nextElementSibling;
    if (!row || !sibling) return;
    if (button.dataset.direction === 'up') row!.parentElement!.insertBefore(row, sibling);
    else row!.parentElement!.insertBefore(sibling, row);
  }
}

// ---------------------------------------------------------------------------
// Der Dialog
// ---------------------------------------------------------------------------

function typeDialogFooter(type: ShiftType | null | undefined) {
  return '<div class="modal-panel__footer modal-panel__footer--plain">'
    + (type
      ? '<button type="button" class="btn btn--danger-outline" data-action="delete-type-in-dialog"><i data-lucide="trash-2" aria-hidden="true"></i>' + esc(t('schedule.delete')) + '</button>'
      : '<div></div>')
    + '<div class="modal-panel__footer-group">'
    + '<button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button>'
    + '<button type="submit" class="btn btn--primary">' + esc(type ? t('schedule.save') : t('common.add')) + '</button>'
    + '</div></div>';
}

/** Das Markup des Dialogs: `type` bearbeitet, ohne `type` legt an. */
function typeDialogHtml(type: ShiftType | null = null) {
  const isEdit = Boolean(type);
  const draft = {
    name: type?.name ?? '', short_code: type?.short_code ?? '', color: type?.color ?? '', icon: type?.icon ?? '',
    start_time: type?.start_time ?? null, end_time: type?.end_time ?? null,
  };
  const hint = timeHint(draft);
  return '<form id="' + (isEdit ? 'schedule-edit-form' : 'schedule-create-form') + '" novalidate class="form-stack schedule-modal-form schedule-type-form"'
    + ' data-form="' + (isEdit ? 'shift-update' : 'shift-create') + '"' + (isEdit ? ' data-id="' + type!.id + '"' : '') + '>'
    + '<div class="schedule-type-preview" data-type-preview aria-live="off">' + typePreviewHtml(draft) + '</div>'
    + (isEdit ? '' : formField(t('schedule.preset'), '<select class="form-input" name="shift_preset">' + shiftPresetOptions() + '</select>') + plansLineHtml('type-to-plans'))
    + shiftFields(type ?? {})
    + '<p class="form-hint schedule-time-hint" data-time-hint aria-live="polite"' + (hint ? ' data-hint-kind="' + hint.kind + '"' : ' hidden') + '>' + esc(hint?.text ?? '') + '</p>'
    + (isEdit && state.customFields.length ? shiftTypeFieldsEditor(type!) : '')
    + typeDialogFooter(type)
    + '</form>';
}

/** Bearbeitet `type`; ohne Argument legt der Dialog eine neue Schichtart an. */
export function openTypeDialog(type: ShiftType | null = null) {
  const isEdit = Boolean(type);
  openModal({
    // Beim Anlegen zuerst die Buehne, die Felder nach dem ersten Bild (components/modal/, R21 a6).
    staged: !isEdit,
    title: isEdit ? t('schedule.editShiftType') : t('schedule.createShiftType'),
    size: 'md',
    initialFocus: dialogInitialFocus(isEdit),
    content: typeDialogHtml(type),
    onSave: (modal) => {
      const form = modal.querySelector(isEdit ? '#schedule-edit-form' : '#schedule-create-form');
      if (!form) return;
      wireColorPicker(form);
      form.querySelector('[name="shift_preset"]')?.addEventListener('change', () => applyShiftPreset(form));
      // Am Dialog, nicht am Formular: der Fuss steht im Dialog ausserhalb des <form>.
      modal.addEventListener('click', (event: UiEvent) => {
        const button = event.target.closest('[data-action]');
        if (!button || button.dataset.action === 'close-modal') return;
        if (button.dataset.action === 'delete-type-in-dialog') { deleteTypeInDialog(type); return; }
        // Asks first when something was typed, like every other way out of the dialog.
        if (button.dataset.action === 'type-to-plans') { void closeModal().then(async (closed) => { if (closed !== false) await navigate(scheduleRouteForView('plans')); }); return; }
        typeDialogAction(button);
      });
      // Name, Kurzcode, Farbe (versteckter Wert), Zeiten: alles meldet input/change.
      const code = control(form, 'short_code');
      if (!isEdit && code?.dataset) code.dataset.follow = '1';
      form.addEventListener('input', (event: UiEvent) => { followName(form, event.target); updateTypePreview(form); });
      form.addEventListener('change', () => updateTypePreview(form));
      wireShiftTypeFieldSortables(form);
      form.addEventListener('submit', saveShiftType);
    },
  });
}

/**
 * "Speichern" des Dialogs. Anlegen: ein POST. Bearbeiten: ZWEI Schreibvorgaenge
 * hinter EINEM Knopf - die Stammdaten und die Felder. Scheitert der zweite (ein
 * gewaehltes Feld wurde inzwischen geloescht), ist der erste schon geschrieben.
 */
const saveShiftType = (event: UiEvent) => submitOnce(event, saveShiftTypeNow);

async function saveShiftTypeNow(event: UiEvent) {
  event.preventDefault();
  const form = event.currentTarget;
  if (readOnly()) return;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  // Der Dialog, aus dem gesendet wird - VOR der Anfrage festgehalten: geschlossen
  // wird am Ende nur er, nicht einer, der waehrend der Anfrage aufgegangen ist (#1997).
  const modalContext = captureModalContext();
  if (form.dataset.form === 'shift-create') {
    try {
      await api.post('/schedule/shift-types', formData(form));
      await reloadAfterSave(() => requestReload());
      renderSchedulePage();
      await closeModal({ force: true, context: modalContext });
      showToast(t('schedule.saved'), 'success');
    } catch (error) {
      // Der Dialog bleibt offen mit der Eingabe; nur der Satz.
      showToast(scheduleErrorMessage(error), 'danger');
    }
    return;
  }
  const id = form.dataset.id;
  let typeSaved = false;
  try {
    await api.put(`/schedule/shift-types/${id}`, formData(form));
    typeSaved = true;
    const fields = collectShiftTypeFields(form);
    if (fields) await api.put(`/schedule/shift-types/${id}/fields`, { fields });
    // Geschrieben ist: erst schliessen, dann neu bauen. Die Zeile mit dem
    // ausloesenden "Bearbeiten" entsteht dabei neu - refocusAfterRender()
    // zieht den Fokus dorthin nach statt ihn auf <body> fallen zu lassen.
    await closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => requestReload());
    renderSchedulePage();
    refocusAfterRender();
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
    // Halb geschrieben: die Seite unter dem Dialog zeigt den Stand des
    // Servers, nicht den von vor dem Speichern - sonst blieben Name, Zeit und
    // Farbe bis zum Neuladen verborgen geaendert. Der Dialog bleibt offen.
    if (typeSaved) {
      try { await requestReload(); renderSchedulePage(); } catch { /* die Meldung oben steht schon */ }
    }
  }
}

/**
 * "Loeschen" im Fuss des Dialogs: dieselbe Rueckfrage wie in der Liste, aber
 * ueber dem offenen Dialog - "Abbrechen" laesst die getippten Felder stehen.
 * Ein Typ, der noch benutzt wird, meldet der Server als Satz, der Dialog bleibt.
 */
async function deleteTypeInDialog(type: ShiftType | null | undefined) {
  if (readOnly() || !type) return;
  const modalContext = captureModalContext();
  try {
    const confirmed = await confirmOverModal(
      t('schedule.deleteShiftTypeTitle'),
      { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteShiftTypeDetail', { name: type.name ?? '' }), closeOnConfirm: false },
    );
    if (!confirmed) return;
    await deleteUnlessGone(`/schedule/shift-types/${type.id}`, 'schedule_shift_type_not_found');
    await closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => requestReload());
    renderSchedulePage();
    refocusAfterRender();
    showToast(t('schedule.deleted'), 'success');
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
  }
}

export const testApi = {
  shiftFields, shiftTypeFieldsEditor, shiftTypeFieldRow, availableTypeFields, syncTypeFieldPicker, setShiftIconButtonIcon,
  typeDialogAction, typeDialogHtml, typePreviewHtml, suggestShortWord, followName, timeHint, readTypeDraft, updateTypePreview, saveShiftType, deleteTypeInDialog,
};
