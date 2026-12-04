/**
 * The dialog to add or edit a vital reading.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { nowDateTimeValue } from '/shared/timezone.js';
import { openModal, closeModal, captureModalContext, reportFieldError, reportFieldErrors, constraintErrors, refocusAfterRender, dialogInitialFocus } from '/components/modal.js';
import { formRowsHtml, formRowHtml, formCompositeHtml } from '/utils/form-row.js';
import { VITAL_METRICS, vitalMetric, MOOD_SCALE, moodStep, splitDuration, durationToHours, vitalPlausibility, vitalMeasureChanged } from '/utils/health-vitals.js';
import { healthHooks } from '../state.ts';
import { defaultVisibility, ownerField, readOnly, vitalScopeKey } from '../access.ts';
import { disclaimerMarkup, wireChoiceGroup } from '../ui-parts.ts';
import { vitals } from '../vitals-state.ts';
import { reportError } from '../reload.ts';
import type { VitalRow } from '../types.ts';
import type { VitalMetric } from '../format.ts';

/** Was der Dialog von aussen bekommt: der Bestand und die Rueckwege. */
interface OpenVitalOptions {
  row?: VitalRow | null;
  onClose?: () => unknown;
  onSaved?: (() => void | Promise<void>) | null;
}

/** Der abzusendende Datensatz einer Messung. */
interface VitalBody {
  type: string;
  measured_at: string;
  visibility: string;
  note: string | undefined;
  value_num: number | null;
  value_num2: number | null;
  value_num3: number | null;
  unit: string | null | undefined;
}

/** Die Zahlen, die `vitalPlausibility` (utils/health-vitals.js) liest. */
type VitalPlausibilityValues = {
  type: string;
  unit: string | null | undefined;
  value_num: number | null;
  value_num2: number | null;
  value_num3: number | null;
};

/** Ein Teilfeld von `formCompositeHtml` (utils/form-row.js). Der Puls steht
 *  ohne `label` darin - den Namen traegt das Zeilenetikett (`labelFor`). */
type CompositePulsePart = {
  id: string;
  label: string;
  suffix: string;
  value: string | number | null;
  attrs: Record<string, string | number | boolean | null>;
};

// --------------------------------------------------------
// Erfassungs-Modal
// --------------------------------------------------------

// Die Einheit des Pulses: ein Einheitenzeichen, kein Text - wie `metric.units`.
// KEINE BEISPIELWERTE ALS PLATZHALTER (Critique R21, a5): "120 / 80" und "72"
// standen grau in leeren Feldern und lasen sich wie eine eingetragene Messung.
// Ein Blutdruck ist nie ein Beispiel; das leere Feld sagt, dass er fehlt.
const PULSE_UNIT = '/min';

export function valueFieldsMarkup(type: string, row: VitalRow | null = null) {
  const metric: VitalMetric = vitalMetric(type) || VITAL_METRICS[0];
  // Bearbeiten (R8 H9): der Bestand steht im Markup, nicht erst nach einem
  // zweiten Durchgang im DOM - so zeigt schon der erste Frame die Messung.
  const has = (v: unknown) => v !== null && v !== undefined && v !== '';
  const valueAttr = (v: unknown) => (row && has(v) ? ` value="${esc(String(v))}"` : '');

  // Schlaf wird in Stunden und Minuten erfasst, nicht als Dezimalzahl - „7,5"
  // ist eine Rechnung, die der Erfassende sonst im Kopf machen müsste.
  if (metric.format === 'duration') {
    const parts = row && has(row.value_num) ? splitDuration(row.value_num) : null;
    // EIN zusammengesetztes Feld: "7 Stunden 30 Minuten". Die Worte hinter den
    // Zahlen SIND die Etiketten der Teilfelder (`<label for>`).
    return `${formRowHtml({
      label: t(metric.labelKey),
      labelId: 'vital-duration-label',
      field: true,
      control: formCompositeHtml({
        labelledBy: 'vital-duration-label',
        parts: [
          { id: 'vital-hours', label: t('health.vitals.field.hours'), suffix: t('health.vitals.field.hours'), suffixIsLabel: true,
            value: parts ? parts.hours : null,
            attrs: { type: 'number', inputmode: 'numeric', step: '1', min: '0', max: '24', required: true } },
          { id: 'vital-minutes', label: t('health.vitals.field.minutes'), suffix: t('health.vitals.field.minutes'), suffixIsLabel: true,
            value: parts ? parts.minutes : 0,
            attrs: { type: 'number', inputmode: 'numeric', step: '1', min: '0', max: '59' } },
        ],
      }),
    })}
      <input type="hidden" id="vital-unit" value="${esc(metric.units[0] || '')}">`;
  }

  // Stimmung als Skala: fünf Gesichter statt eines Zahlenfelds - derselbe
  // Auswahl-Chip wie Flow und Symptome im Zyklus-Tagebuch (.health-choice).
  if (metric.format === 'scale') {
    const chosen = row && has(row.value_num) ? moodStep(row.value_num)?.value : null;
    // Eine Skala steht neben keinem Etikett: gestapelte Zeile.
    return `${formRowHtml({
      label: t('health.vitals.field.mood'),
      labelId: 'vital-mood-label',
      stacked: true,
      field: true,
      control: `<div class="health-choices health-choices--scale" data-group="mood" role="group"
             aria-labelledby="vital-mood-label">
          ${MOOD_SCALE.map((step) => `
            <button type="button" class="health-choice" data-mood="${esc(step.value)}" aria-pressed="${step.value === chosen ? 'true' : 'false'}">
              <i data-lucide="${esc(step.icon)}" aria-hidden="true"></i>
              <span class="health-choice-label">${esc(t(step.labelKey))}</span>
            </button>`).join('')}
        </div>`,
    })}
      <input type="hidden" id="vital-unit" value="">`;
  }

  if (metric.format === 'pair') {
    // DER BLUTDRUCK IST EIN WERT, KEINE DREI KAESTEN (R18, 2026-10-07): bis
    // dahin drei gleich breite Felder "Systolisch", "Diastolisch", "Puls" ohne
    // Einheit. Jetzt steht er, wie man ihn sagt - "120 / 80 mmHg" -, der Puls
    // als eigene Zeile darunter. Die Teilfelder behalten ihre ids und Namen
    // (Screenreader: Gruppe "Blutdruck", "Systolisch", "Diastolisch, mmHg").
    return formRowHtml({
      label: t(metric.labelKey),
      labelId: 'vital-pair-label',
      // Pflicht wie der Einzelwert (R23, D8, Q1): beide Teilfelder sind required.
      labelExtra: REQUIRED_MARK,
      field: true,
      control: formCompositeHtml({
        labelledBy: 'vital-pair-label',
        unit: metric.units[0],
        parts: [
          { id: 'vital-sys', label: t('health.vitals.field.systolic'), value: has(row?.value_num) ? row!.value_num : null,
            attrs: { type: 'number', inputmode: 'numeric', step: '1', min: '0', required: true } },
          { separator: '/' },
          { id: 'vital-dia', label: t('health.vitals.field.diastolic'), value: has(row?.value_num2) ? row!.value_num2 : null,
            attrs: { type: 'number', inputmode: 'numeric', step: '1', min: '0', required: true } },
        ],
      }),
    }) + formRowHtml({
      label: t('health.vitals.field.pulse'),
      labelFor: 'vital-pulse',
      field: true,
      control: formCompositeHtml({
        parts: [
          { id: 'vital-pulse', suffix: PULSE_UNIT,
            value: has(row?.value_num3) ? row!.value_num3 : null,
            attrs: { type: 'number', inputmode: 'numeric', step: '1', min: '0' } } as unknown as CompositePulsePart,
        ],
      }),
    });
  }
  /* EINE UNBEKANNTE EINHEIT WURDE STILL ZUR ERSTEN (Codex an #1485): stand
   * die gespeicherte Einheit nicht in der Liste (per API oder Import erfasst,
   * etwa "stone"), war keine Option gewaehlt, der Browser nahm die erste, und
   * das Speichern einer Notiz machte aus 12 stone 12 kg. Die gespeicherte
   * Einheit steht deshalb als eigene Option da und ist gewaehlt. */
  const orphanUnit = row?.unit && !metric.units.includes(row.unit) ? row.unit : null;
  const unitOptions = orphanUnit ? [orphanUnit, ...metric.units] : metric.units;
  // WERT UND EINHEIT SIND EIN FELD: die Einheit steht als Suffix hinter der
  // Zahl - als randlose Auswahl, wo es mehrere gibt (kg / lb), sonst als Text.
  // Das versteckte Einheitenfeld bleibt, wo die Metrik nur eine fuehrt:
  // collectVitalBody() liest `#vital-unit` in beiden Faellen.
  const unitChoice = vitalUnitEditable(metric);
  const unitControl = unitChoice
    ? `<select class="form-input" id="vital-unit" aria-label="${esc(t('health.vitals.field.unit'))}">
          ${unitOptions.map((u) => `<option value="${esc(u)}"${row?.unit === u ? ' selected' : ''}>${esc(u)}</option>`).join('')}
        </select>`
    : '';
  const staticUnit = !unitChoice && metric.units[0] ? metric.units[0] : '';
  const valueInput = `<input class="form-input form-composite__part form-composite__part--wide" id="vital-value" type="number" inputmode="decimal" step="any" required${staticUnit ? ' aria-describedby="vital-value-unit"' : ''}${valueAttr(row?.value_num)}>`;
  return `${formRowHtml({
    label: t(metric.labelKey),
    labelFor: 'vital-value', labelExtra: REQUIRED_MARK,
    field: true,
    control: `<span class="form-composite">${valueInput}${unitControl}${staticUnit ? `<span class="form-composite__unit" id="vital-value-unit">${esc(staticUnit)}</span>` : ''}</span>`,
  })}${unitChoice ? '' : `<input type="hidden" id="vital-unit" value="${esc(metric.units[0])}">`}`;
}

/**
 * Erfassen UND Bearbeiten einer Messung. `opts.row` ist der Bestand (R8 H9):
 * bis dahin kannte der Dialog nur das Anlegen, und ein Tippfehler liess sich
 * allein durch Loeschen und Neu-Erfassen beheben - anders als in Vorsorge,
 * Aktivitaet und Naehrwerten, deren Zeilen einen Stift tragen.
 *
 * Beim Bearbeiten steht die Metrik fest: eine Blutdruck-Messung, die zur
 * Stimmung wird, ist keine Korrektur, sondern eine andere Messung. Loeschen
 * steht nach dem Kanon links im Dialogfuss und geht ueber denselben
 * Rueckgaengig-Weg wie vorher der Papierkorb in der Zeile.
 */
export function openVitalModal(opts: OpenVitalOptions = {}) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const row = opts.row && opts.row.id ? opts.row : null;
  const isEdit = Boolean(row);
  const now = new Date();
  const currentType = isEdit ? row!.type : vitals.selectedType;
  const typeOptions = VITAL_METRICS.map((m) =>
    `<option value="${esc(m.type)}"${m.type === currentType ? ' selected' : ''}>${esc(t(m.labelKey))}</option>`).join('');
  const visibilityValue = isEdit ? (row!.visibility || 'private') : defaultVisibility(vitalScopeKey(currentType));
  const measuredValue = isEdit && row!.measured_at
    ? String(row!.measured_at).slice(0, 16)
    : nowDateTimeValue(now);

  openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('health.vitals.edit') : t('health.vitals.add'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4, G5 P2-4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'md',
    // Aus dem mobilen Detailblatt geoeffnet, fuehrt das Schliessen dorthin
    // zurueck (openVitalSheet) - auf jedem Weg: Speichern, Abbrechen, Loeschen.
    onClose: opts.onClose,
    content: `
      <form id="vital-form" class="form-stack" novalidate>
        ${/* GRUPPIERTE ZEILEN (R18, 2026-10-07, utils/form-row.js): Etikett
             links, Wert rechts. Reihenfolge, ids und Verhalten der Felder
             sind die alten - Art, Wert, Zeitpunkt, Sichtbarkeit, Notiz. Die
             Notiz bleibt ein freies Feld ohne Zeilenraster. */ ''}
        ${/* EIN TRAEGER, DURCHGEHENDE HAARLINIEN (R22, D12; Critique a5 P2):
             Art, Werte, Zeitpunkt und Sichtbarkeit standen in drei Traegern -
             zwischen Art und Wert und zwischen Puls und "Gemessen am" fehlte
             die Linie, die sonst jede Zeile trennt. Die Werte bleiben ihr
             eigener Wirt (sie wechseln mit der Art) und stehen als Glied der
             Gruppe darin. */ ''}
        ${formRowsHtml([
          formRowHtml({
            label: t('health.vitals.field.type'),
            labelFor: 'vital-type',
            control: `<select class="form-input" id="vital-type"${isEdit ? ' disabled' : ''}>${typeOptions}</select>`,
          }),
          `<div class="form-rows" id="vital-value-fields">${valueFieldsMarkup(currentType, row)}</div>`,
          formRowHtml({
            label: t('health.vitals.field.measuredAt'),
            labelFor: 'vital-measured-at',
            wide: true,
            field: true,
            control: `<yuvomi-datepicker id="vital-measured-at" type="datetime" value="${esc(measuredValue)}"></yuvomi-datepicker>`,
          }),
          formRowHtml({
            label: t('health.vitals.field.visibility'),
            labelFor: 'vital-visibility',
            control: `<select class="form-input" id="vital-visibility">
              <option value="private"${visibilityValue === 'family' ? '' : ' selected'}>${esc(t('health.vitals.visibility.private'))}</option>
              <option value="family"${visibilityValue === 'family' ? ' selected' : ''}>${esc(t('health.vitals.visibility.family'))}</option>
            </select>`,
          }),
        ])}
        <p class="form-hint form-hint--warning" id="vital-plausibility" role="status" hidden></p>
        <div class="form-field">
          <label class="form-label" for="vital-note">${esc(t('health.vitals.field.note'))}</label>
          <textarea class="form-input" id="vital-note" rows="2" maxlength="2000">${esc(isEdit && row!.note ? row!.note : '')}</textarea>
        </div>
        ${disclaimerMarkup(true)}
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? `<button type="button" class="btn btn--danger-outline" data-action="vital-delete" data-delete-name="${esc(t(VITAL_METRICS.find((m) => m.type === currentType)?.labelKey ?? 'common.delete'))}"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${esc(t('common.delete'))}</button>` : ''}
          <button type="button" class="btn btn--secondary" data-action="cancel">${esc(t('common.cancel'))}</button>
          <button type="submit" class="btn btn--primary">${esc(isEdit ? t('common.save') : t('common.add'))}</button>
        </div>
      </form>`,
    onSave(panel: HTMLElement) {
      const form = panel.querySelector<HTMLFormElement>('#vital-form')!;
      const typeSelect = panel.querySelector<HTMLSelectElement>('#vital-type')!;
      const fieldsHost = panel.querySelector<HTMLElement>('#vital-value-fields')!;

      // Die Stimmungs-Skala bringt Icons mit; nach jedem Feldwechsel neu zeichnen.
      // Die Stimmungs-Skala ist eine Einfachauswahl, die stehen bleiben muss:
      // eine abgewählte Stufe wäre kein Eintrag, sondern ein leeres Formular.
      const paintFields = () => {
        if (window.lucide) window.lucide.createIcons({ el: fieldsHost });
        wireChoiceGroup(fieldsHost, 'mood', { optional: false });
      };
      paintFields();

      // Die Voreinstellung haengt an der METRIK (#958): Blutdruck kann
      // familiensichtbar sein und die Stimmung privat. Beim Typwechsel zieht
      // das Feld deshalb mit - aber NUR, solange niemand es selbst angefasst
      // hat. Eine bewusst getroffene Wahl darf ein Typwechsel nicht
      // zurueckdrehen; sie waere sonst weg, ohne dass es jemand sieht.
      const visibilitySelect = panel.querySelector<HTMLSelectElement>('#vital-visibility');
      // Beim Bearbeiten ist die Sichtbarkeit Bestand, keine Voreinstellung.
      let visibilityTouched = isEdit;
      visibilitySelect?.addEventListener('change', () => { visibilityTouched = true; });

      // Weicher Hinweis (Critique R19): ungewoehnlich, aber speicherbar -
      // 650 kg statt 65 kg faellt auf, bevor gespeichert ist.
      //
      // ERST NACH DEM EINGEBEN, NICHT WAEHREND (R19 Nachlese, Guide
      // validate-input-after-interaction): auf `input` stand bei "37,5 °C"
      // nach der ersten Ziffer "Dieser Wert ist nicht moeglich" da, und die
      // Status-Region sagte jeden Zwischenstand an. Gezeigt wird beim
      // Abschluss des Feldes (`change`: Verlassen oder Enter); beim Tippen
      // geht der Hinweis nur weg, sobald der Wert stimmt.
      const plausibilityHint = panel.querySelector<HTMLElement>('#vital-plausibility');
      const typeNow = () => (isEdit ? row!.type : typeSelect.value);
      // EINE MELDUNG, NICHT ZWEI (Re-Kritik 2026-10-17): nach dem Speichern
      // stand der harte Fehler rot am Feld UND derselbe Satz in Bernstein
      // unter dem Puls. Solange ein Feld seinen Fehler selbst traegt
      // (aria-invalid, reportFieldErrors), schweigt der Hinweis zu Hartem;
      // Ungewoehnliches sagt er weiter.
      const fieldCarriesError = () => Boolean(fieldsHost.querySelector('[aria-invalid="true"]'));
      const updatePlausibility = () => {
        const values = readVitalValues(panel, typeNow()) as VitalPlausibilityValues;
        const text = vitalPlausibility(values).hard.length && fieldCarriesError() ? null : vitalPlausibilityText(values);
        if (!plausibilityHint) return;
        plausibilityHint.textContent = text ?? '';
        plausibilityHint.hidden = !text;
      };
      const clearPlausibilityWhenResolved = () => {
        if (plausibilityHint && !vitalPlausibilityText(readVitalValues(panel, typeNow()))) {
          plausibilityHint.textContent = '';
          plausibilityHint.hidden = true;
        }
      };
      fieldsHost.addEventListener('input', clearPlausibilityWhenResolved);
      fieldsHost.addEventListener('change', updatePlausibility);
      updatePlausibility();

      typeSelect.addEventListener('change', () => {
        fieldsHost.replaceChildren();
        fieldsHost.insertAdjacentHTML('beforeend', valueFieldsMarkup(typeSelect.value));
        paintFields();
        updatePlausibility();
        if (!visibilityTouched && visibilitySelect) {
          visibilitySelect.value = defaultVisibility(vitalScopeKey(typeSelect.value));
        }
      });

      // Die Einheit geht beim Bearbeiten nur mit, wenn jemand sie umstellt:
      // sonst koennte ein Feld, das den Bestand nicht abbildet (ein verstecktes
      // Einheitenfeld traegt immer die Standardeinheit), ihn still ueberschreiben.
      /* EIN BLUTDRUCK IN kPa WURDE BEIM SPEICHERN EINER NOTIZ ZU mmHg (Codex an
       * #1485): das Paar-Markup hat gar kein Einheitenfeld, `unitBefore` war
       * undefined, und collectVitalBody() setzt fuer Paare fest mmHg - der
       * Vergleich griff nie. Umstellen kann die Einheit nur eine Auswahl; ohne
       * sie geht beim Bearbeiten nie eine Einheit mit. */
      const unitEditable = isEdit && vitalUnitEditable(vitalMetric(row!.type));
      const unitBefore = unitEditable ? panel.querySelector<HTMLInputElement>('#vital-unit')?.value : undefined;

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => closeModal({ force: true }));
      panel.querySelector('[data-action="vital-delete"]')?.addEventListener('click', () => {
        closeModal({ force: true });
        healthHooks.deleteVitalWithUndo!(row!.id);
      });

      form.addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector<HTMLButtonElement>('[type="submit"]')!;
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        if (reportFieldErrors(constraintErrors(form))) return;
        const body = collectVitalBody(panel, isEdit ? row!.type : typeSelect.value);
        if (!body) {
          submitBtn.disabled = false;
          // Fehler am Wertefeld statt als ortloser Toast (geteiltes Muster,
          // Critique P1): erstes Eingabefeld der Metrik markieren. Bei der
          // Stimmungs-Skala gibt es kein Eingabefeld - dort trägt die erste
          // Stufe die Meldung, das versteckte Einheiten-Feld könnte sie nicht
          // zeigen.
          reportFieldError(
            fieldsHost.querySelector('input:not([type="hidden"])') || fieldsHost.querySelector('.health-choice'),
            t('health.vitals.invalidValue'),
          );
          return;
        }
        // Unmoegliches gar nicht erst senden (Critique R19): dieselben harten
        // Grenzen wie am Server, der Fehler steht am Feld, das ihn traegt.
        // Beim Bearbeiten nur, wenn sich die Messung aendert (#2375): eine Altzeile
        // ausserhalb der Grenzen nimmt weiter eine Notiz an, wie am Server.
        const patch = isEdit ? vitalPatchBody(body, { unitEditable, unitBefore }) : null;
        const judged = !isEdit || vitalMeasureChanged(row, patch);
        if (judged && reportFieldErrors(vitalPlausibility(body).hard.map(({ channel, issue }) => [
          fieldsHost.querySelector(VITAL_CHANNEL_INPUT[channel]),
          t(issue === 'bpOrder' ? 'health.errorVitalBpOrder' : 'health.errorVitalImpossible'),
        ]))) {
          submitBtn.disabled = false;
          updatePlausibility();
          return;
        }
        const modalContext = captureModalContext();
        submitBtn.disabled = true;
        try {
          if (isEdit) {
            // PATCH liest nur genannte Felder. Ein geleertes Puls- oder
            // Notizfeld muss deshalb als null mitgehen, sonst bliebe der
            // alte Wert stehen, obwohl der Dialog ihn nicht mehr zeigt.
            await api.patch(`/health/vitals/${row!.id}`, patch);
          } else {
            await api.post('/health/vitals', { ...body, ...ownerField(vitals.personId, vitals.meId) });
          }
          closeModal({ force: true, context: modalContext });
          window.yuvomi?.showToast(t('health.vitals.saved'), 'success');
          await healthHooks.reloadVitalsAfterSave!(body.type);
          await opts.onSaved?.();
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] vitals save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.vitals.saveError', healthHooks.reloadVitals);
        }
      });
    },
  });
}

/**
 * Der PATCH-Body einer bearbeiteten Messung: nicht erfasste Kanaele als null.
 * Die Einheit geht nur mit, wenn der Dialog sie waehlen laesst
 * (`unitEditable`) und sie sich gegen `unitBefore` geaendert hat - sonst
 * bleibt sie weg, und PATCH laesst sie stehen, wie sie gespeichert ist.
 */
export function vitalPatchBody(body: VitalBody, { unitEditable = false, unitBefore }: { unitEditable?: boolean; unitBefore?: string | null } = {}) {
  const out = {
    ...body,
    value_num2: body.value_num2 ?? null,
    value_num3: body.value_num3 ?? null,
    note: body.note ?? null,
  };
  if (!unitEditable || (out.unit ?? '') === (unitBefore ?? '')) delete (out as { unit?: string | null }).unit;
  return out;
}

/**
 * Laesst der Dialog die Einheit dieser Metrik waehlen? Nur der einfache Wert
 * mit mehr als einer Einheit traegt eine Auswahl; Dauer, Skala und Paar haben
 * kein sichtbares Einheitenfeld.
 */
function vitalUnitEditable(metric: VitalMetric | null) {
  if (!metric || ['duration', 'scale', 'pair'].includes(metric.format as string)) return false;
  return (metric.units?.length ?? 0) > 1;
}

/** Kanal der Plausibilitaet -> Eingabefeld im Vitalwerte-Dialog. */
const VITAL_CHANNEL_INPUT: Record<string, string> = Object.freeze({
  value: '#vital-value', sys: '#vital-sys', dia: '#vital-dia', pulse: '#vital-pulse',
});

/**
 * Die Zahlen, die gerade im Dialog stehen - auch halb ausgefuellt, fuer den
 * Hinweis beim Tippen. Leere oder unlesbare Felder sind null.
 */
function readVitalValues(panel: HTMLElement, type: string) {
  const num = (selector: string) => {
    const n = numOrNull(panel.querySelector(selector));
    return Number.isFinite(n) ? n : null;
  };
  const metric = vitalMetric(type);
  if (metric?.format === 'pair') {
    return { type, unit: 'mmHg', value_num: num('#vital-sys'), value_num2: num('#vital-dia'), value_num3: num('#vital-pulse') };
  }
  return { type, unit: panel.querySelector<HTMLInputElement>('#vital-unit')?.value, value_num: num('#vital-value') };
}

/**
 * Der eine Satz unter den Wertefeldern, oder null: zuerst Unmoegliches (das
 * dann auch das Speichern anhaelt), sonst Ungewoehnliches (das nur nachfragt).
 */
function vitalPlausibilityText(values: unknown) {
  const { hard, soft } = vitalPlausibility(values as VitalPlausibilityValues);
  if (hard.length) return t(hard[0].issue === 'bpOrder' ? 'health.errorVitalBpOrder' : 'health.errorVitalImpossible');
  if (soft.length) return t(soft[0].issue === 'high' ? 'health.vitals.unusualHigh' : 'health.vitals.unusualLow');
  return null;
}

function numOrNull(input: Element | null) {
  if (!input || (input as HTMLInputElement).value.trim() === '') return null;
  const n = Number((input as HTMLInputElement).value);
  return Number.isFinite(n) ? n : NaN;
}

function collectVitalBody(panel: HTMLElement, type: string) {
  const measuredAt = panel.querySelector<HTMLInputElement>('#vital-measured-at')?.value;
  const visibility = panel.querySelector<HTMLSelectElement>('#vital-visibility')?.value || 'private';
  const note = panel.querySelector<HTMLTextAreaElement>('#vital-note')?.value.trim() || undefined;
  if (!measuredAt) return null;

  const body = { type, measured_at: measuredAt, visibility, note } as VitalBody;
  const metric = vitalMetric(type);

  if (metric?.format === 'duration') {
    const hours = numOrNull(panel.querySelector('#vital-hours'));
    const minutes = numOrNull(panel.querySelector('#vital-minutes'));
    if (Number.isNaN(hours) || Number.isNaN(minutes)) return null;
    const total = durationToHours(hours || 0, minutes || 0);
    // Null Stunden null Minuten ist keine Nacht, sondern ein leeres Formular.
    if (total === null || total <= 0 || total > 24) return null;
    body.value_num = total;
    body.unit = panel.querySelector<HTMLInputElement>('#vital-unit')?.value || undefined;
    return body;
  }

  if (metric?.format === 'scale') {
    const chosen = panel.querySelector<HTMLElement>('[data-group="mood"] .health-choice[aria-pressed="true"]');
    if (!chosen) return null;
    const step = moodStep(chosen.dataset.mood);
    if (!step) return null;
    body.value_num = step.value;
    return body;
  }

  if (metric?.format === 'pair') {
    const sys = numOrNull(panel.querySelector('#vital-sys'));
    const dia = numOrNull(panel.querySelector('#vital-dia'));
    const pulse = numOrNull(panel.querySelector('#vital-pulse'));
    if (sys === null || Number.isNaN(sys) || dia === null || Number.isNaN(dia)) return null;
    if (Number.isNaN(pulse)) return null;
    body.value_num = sys;
    body.value_num2 = dia;
    if (pulse !== null) body.value_num3 = pulse;
    body.unit = 'mmHg';
  } else {
    const value = numOrNull(panel.querySelector('#vital-value'));
    if (value === null || Number.isNaN(value)) return null;
    body.value_num = value;
    body.unit = panel.querySelector<HTMLInputElement>('#vital-unit')?.value || undefined;
  }
  return body;
}
