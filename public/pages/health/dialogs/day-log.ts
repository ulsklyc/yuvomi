/**
 * The day log dialog of the cycle.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing, type TemplateResult } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { draw } from '/utils/lit-draw.ts';
import { openModal, type DialogHandle } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { FLOW_LEVELS, SYMPTOM_TYPES, MOOD_TYPES, normalizeSymptomEntries, CERVIX_MUCUS_TYPES, TEST_RESULT_VALUES, INTIMACY_TYPES, BASAL_TEMP_UNITS } from '/shared/health-cycle/vocabulary.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import { cycle } from '../views/cycle-model.ts';
import { readOnly } from '../access.ts';
import { advancedSectionTemplate, symptomIntensityDotsHTML, wireChoiceGroup } from '../ui-parts.ts';
import { deleteRowWithUndo } from '../undo-delete.ts';
import { reportError } from '../reload.ts';
import { cycleVisibilityFor } from './period.ts';
import type { CycleDayLogRow } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';
import { navigate } from '/shell/navigation.ts';

// --------------------------------------------------------
// Tages-Log-Modal (Flow, Symptome, Gefuehle, Basaltemperatur, Zervixschleim,
// Tests, Intimitaet)
// --------------------------------------------------------

// Diese Wertelisten kommen aus
// health-cycle/ (CERVIX_MUCUS_TYPES/TEST_RESULT_VALUES/INTIMACY_TYPES,
// importiert oben) - EIN Zuhause statt einer dritten Kopie hier (die
// vorherigen lokalen Listen standen dieser Konsolidierung nur im Weg, siehe
// dortiger Dokblock). LH- und Schwangerschaftstest teilen sich denselben
// labelKey-Namensraum (health.cycle.test.<value>), deshalb exportiert
// health-cycle/ dafuer nur die Werte, kein eigenes _TYPES-Array.
const TEST_RESULT_CHOICES = TEST_RESULT_VALUES.map((v) => ({ value: v, labelKey: `health.cycle.test.${v}` }));

/**
 * Mehrfachauswahl-Variante von wireChoiceGroup(): jeder Chip schaltet nur
 * sich selbst um, ohne die anderen Chips derselben Gruppe abzuwaehlen -
 * Gefuehle sind (seit Migration 211) eine Mehrfachauswahl, keine
 * Einfachauswahl wie Blutungsstaerke oder die Testergebnisse.
 */
function wireMultiChoiceGroup(root: HTMLElement, group: string) {
  const host = root.querySelector(`[data-group="${group}"]`);
  if (!host) return;
  host.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.health-choice');
    if (!btn || !host.contains(btn)) return;
    btn.setAttribute('aria-pressed', String(btn.getAttribute('aria-pressed') !== 'true'));
  });
}

/**
 * Eine Einfachauswahl-Chip-Reihe mit fuehrendem "keine Angabe"-Chip - dasselbe
 * Muster wie die Blutungsstaerke-Reihe, hier fuer Mucus/Tests/Intimitaet
 * einmal gebaut statt dreimal kopiert.
 */
type ChoiceAttr = 'mucus' | 'lh-test' | 'pregnancy-test' | 'intimacy';

function singleChoiceButtons(types: ReadonlyArray<{ value: string; labelKey: string }>, noneLabelKey: string, currentValue: string | null | undefined, dataAttr: ChoiceAttr) {
  return [{ value: '', labelKey: noneLabelKey }, ...types]
    .map((o) => choiceButton(dataAttr, o.value, o.value === (currentValue || ''), t(o.labelKey)));
}

/** Ein Chip der Reihe. Der Name des Datenattributs steht je Gruppe ausgeschrieben (LIT-BINDING: kein gebundener Attributname). */
function choiceButton(dataAttr: ChoiceAttr, value: string, pressed: boolean, label: string): TemplateResult {
  switch (dataAttr) {
    case 'mucus': return html`<button type="button" class="health-choice" data-mucus="${value}" aria-pressed="${pressed}">${label}</button>`;
    case 'lh-test': return html`<button type="button" class="health-choice" data-lh-test="${value}" aria-pressed="${pressed}">${label}</button>`;
    case 'pregnancy-test': return html`<button type="button" class="health-choice" data-pregnancy-test="${value}" aria-pressed="${pressed}">${label}</button>`;
    case 'intimacy': return html`<button type="button" class="health-choice" data-intimacy="${value}" aria-pressed="${pressed}">${label}</button>`;
  }
}

/** Beschriftung je Einheit der Basaltemperatur (BASAL_TEMP_UNITS, health-cycle/). */
/** @type {Readonly<Record<string, string>>} */
const BBT_UNIT_LABEL_KEYS: Readonly<Record<string, string>> = Object.freeze({ c: 'health.cycle.bbt.celsius', f: 'health.cycle.bbt.fahrenheit' });

export function openDayLogModal(dateKey: string) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const key = String(dateKey).slice(0, 10);
  const existing = cycle.logs.find((l) => String(l.log_date).slice(0, 10) === key) || null;
  // Intensitaet je Symptom-Wert (0 = nicht ausgewaehlt, sonst 1-3) - die
  // einzige Quelle, die der Chip fuer seinen Zustand braucht.
  const activeIntensity = new Map(normalizeSymptomEntries(existing?.symptoms as Array<{ key: string; intensity?: number }>).map((e) => [e.key, e.intensity ?? 1]));
  const currentFlow = existing?.flow || '';

  const flowButtons = [{ value: '', labelKey: 'health.cycle.flow.none' }, ...FLOW_LEVELS.map((f) => ({ value: f.value, labelKey: f.labelKey }))]
    .map((f) => html`<button type="button" class="health-choice" data-flow="${f.value}" aria-pressed="${f.value === currentFlow}">${t(f.labelKey)}</button>`);

  // Ein Tap zyklisch durch 0 (aus) -> 1 -> 2 -> 3 -> 0: Auswahl UND Abstufung
  // sind derselbe Antipper, kein zweites Steuerelement je Chip.
  const symptomButtons = SYMPTOM_TYPES.map((s) => {
    const level = activeIntensity.get(s.value) || 0;
    return html`<button type="button" class="health-choice health-choice--chip" data-symptom="${s.value}" data-intensity="${level}" aria-pressed="${level > 0}">
      <i data-lucide="${s.icon}" aria-hidden="true"></i>${t(s.labelKey)}${symptomIntensityDotsHTML(level)}</button>`;
  });

  // Gefuehle (Migration 211, Mehrfachauswahl): vorbefuellt aus `feelings`,
  // ersatzweise aus dem alten Einzelwert `mood` fuer Eintraege von vor der
  // Migration (Abwaertskompatibilitaet). Dieselben
  // MOOD_TYPES-Presets wie zuvor das Einzelauswahl-<select> - nur die
  // Verdrahtung (wireMultiChoiceGroup statt eines <select>) ist neu.
  //
  // Der Fallback auf `mood` greift NUR, wenn `feelings`
  // ueberhaupt kein Array ist (Zeilen von vor Migration 211) - ein bewusst
  // GELEERTES `feelings: []` ist "keine Gefuehle mehr", nicht "keine Angabe",
  // und darf das laengst geleerte Gefuehl nicht aus dem eingefrorenen `mood`
  // wiederbeleben (dieselbe Regel wie normalizeFeelingEntries() in
  // health-cycle/).
  const existingFeelings = new Set(
    Array.isArray(existing?.feelings)
      ? existing.feelings
      : (existing?.mood ? [existing.mood] : []),
  );
  const feelingsButtons = MOOD_TYPES.map((m) => html`<button type="button" class="health-choice health-choice--chip" data-feeling="${m.value}" aria-pressed="${existingFeelings.has(m.value)}">
    <i data-lucide="${m.icon}" aria-hidden="true"></i>${t(m.labelKey)}</button>`);

  const bbtUnit = BASAL_TEMP_UNITS.find((unit) => unit === existing?.basal_temp_unit) ?? BASAL_TEMP_UNITS[0];
  const bbtValue = existing?.basal_temp != null ? String(existing.basal_temp) : '';

  // Zervixschleim und die beiden Testergebnisse - dieselbe
  // Einfachauswahl-mit-"keine Angabe"-Chip-Reihe wie Blutungsstaerke, ueber
  // singleChoiceButtons() einmal gebaut statt dreimal kopiert.
  const mucusButtons = singleChoiceButtons(CERVIX_MUCUS_TYPES, 'health.cycle.mucus.none', existing?.cervix_mucus, 'mucus');
  const lhButtons = singleChoiceButtons(TEST_RESULT_CHOICES, 'health.cycle.test.unset', existing?.lh_test, 'lh-test');
  const pregButtons = singleChoiceButtons(TEST_RESULT_CHOICES, 'health.cycle.test.unset', existing?.pregnancy_test, 'pregnancy-test');
  // Hart privat (siehe server/routes/health/cycle.js): dieses Feld
  // bleibt beim GET fuer alle ausser dem Eigentuemer selbst unsichtbar,
  // unabhaengig von `visibility`. openDayLogModal() wird ohnehin nur in der
  // eigenen Ansicht aufgerufen (siehe FAB-Verdrahtung/isOwnCycleView()), die
  // Chip-Reihe braucht also keinen eigenen Sichtbarkeits-Check.
  const intimacyButtons = singleChoiceButtons(INTIMACY_TYPES, 'health.cycle.intimacy.none', existing?.intimacy, 'intimacy');

  // WEITERE ANGABEN (R17, E10; Critique 2026-10-07 A6 P1). Der Dialog trug 51
  // Schalter ohne Stufung - mobil 2215px Koerper in 591px, 3,7 Bildschirme.
  // Blutung, Symptome und Gefuehle sind der taegliche Eintrag und bleiben
  // oben; Basaltemperatur, Zervixschleim, Tests und Intimitaet traegt nur ein,
  // wer sie fuehrt. Sie stehen hinter dem geteilten Aufklapper (wie im
  // Vorsorge- und im Upload-Dialog), der selbst sagt, was er birgt, und der
  // offen startet, sobald dort schon ein Wert steht - ein gesetzter Wert
  // hinter einem geschlossenen Riegel waere unsichtbar. Die Felder bleiben im
  // DOM; Verdrahtung, Dirty-Check und Absenden lesen sie wie bisher.
  const moreOpen = Boolean(existing && (existing.basal_temp != null || existing.cervix_mucus
    || existing.lh_test || existing.pregnancy_test || existing.intimacy));
  const moreHint = [t('health.cycle.bbt.label'), t('health.cycle.mucus.label'), t('health.cycle.test.label'), t('health.cycle.intimacy.label')].join(', ');
  const moreFields = html`
        <div class="modal-grid modal-grid--2">
          <div class="form-field">
            <label class="form-label" for="cycle-bbt">${t('health.cycle.bbt.label')}</label>
            <input class="form-input" id="cycle-bbt" type="number" inputmode="decimal" step="0.01" placeholder="${t('health.cycle.bbt.placeholder')}" .value=${live(bbtValue)}>
          </div>
          <div class="form-field">
            <label class="form-label" for="cycle-bbt-unit">${t('health.cycle.bbt.unitLabel')}</label>
            <select class="form-input" id="cycle-bbt-unit">
              ${BASAL_TEMP_UNITS.map((unit) => html`<option value="${unit}" ?selected=${bbtUnit === unit}>${t(BBT_UNIT_LABEL_KEYS[unit])}</option>`)}
            </select>
          </div>
        </div>
        <p class="cycle-hint">${t('health.cycle.bbt.hint')}</p>
        <div class="form-field">
          <span class="form-label">${t('health.cycle.mucus.label')}</span>
          <div class="health-choices" data-group="mucus" role="group" aria-label="${t('health.cycle.mucus.label')}">${mucusButtons}</div>
          <p class="cycle-hint">${t('health.cycle.mucus.hint')}</p>
        </div>
        <div class="form-field">
          <span class="form-label">${t('health.cycle.test.label')}</span>
          <div class="modal-grid modal-grid--2">
            <div>
              <span class="form-label">${t('health.cycle.test.lhLabel')}</span>
              <div class="health-choices" data-group="lh-test" role="group" aria-label="${t('health.cycle.test.lhLabel')}">${lhButtons}</div>
            </div>
            <div>
              <span class="form-label">${t('health.cycle.test.pregnancyLabel')}</span>
              <div class="health-choices" data-group="pregnancy-test" role="group" aria-label="${t('health.cycle.test.pregnancyLabel')}">${pregButtons}</div>
            </div>
          </div>
        </div>
        <div class="form-field">
          <span class="form-label cycle-intimacy-label"><i data-lucide="lock" class="icon-sm" aria-hidden="true"></i>${t('health.cycle.intimacy.label')}</span>
          <div class="health-choices" data-group="intimacy" role="group" aria-label="${t('health.cycle.intimacy.label')}">${intimacyButtons}</div>
          <p class="cycle-hint">${t('health.cycle.intimacy.hint')}</p>
        </div>
`;

  const visibility = cycleVisibilityFor(existing);

  const dialog = openModal({
    // DER PUNKT HAENGT AM TITEL (R22, Critique a5): im schmalen Blatt brach
    // die Zeile vor dem Trenner, und die zweite begann mit "· 22.10.2026".
    // Das geschuetzte Leerzeichen davor laesst den Umbruch nur NACH ihm zu.
    title: `${t('health.cycle.dayLog.title')}\u00A0· ${dateText(key)}`,
    size: 'md',
    // A-2: kein Autofokus auf das erste Formularfeld (das waere ohne dieses
    // Flag die Basaltemperatur weiter unten, siehe FIRST_FIELD in modal.js) -
    // der Browser scrollt sonst beim Fokussieren dorthin, und die
    // Blutungsstaerke-Gruppe (das meistgenutzte Feld, ganz oben im Formular)
    // rutscht aus dem sichtbaren Bereich. onSave() setzt den Fokus stattdessen
    // gezielt auf den ersten Flow-Chip.
    initialFocus: 'none',
    mount(body) {
      draw(body, html`
        <form id="cycle-log-form" class="form-stack" novalidate>
          <div class="form-field">
            <span class="form-label">${t('health.cycle.flow.label')}</span>
            <div class="health-choices" data-group="flow" role="group" aria-label="${t('health.cycle.flow.label')}">${flowButtons}</div>
          </div>
          <div class="form-field">
            <span class="form-label">${t('health.cycle.symptom.label')}</span>
            <div class="health-choices health-choices--wrap" data-group="symptoms">${symptomButtons}</div>
            <div class="cycle-quick-links">
              <button type="button" class="btn btn--ghost btn--sm" data-action="cycle-log-painkiller">${t('health.cycle.quickLink.painkiller')}</button>
              <button type="button" class="btn btn--ghost btn--sm" data-action="cycle-log-weight">${t('health.cycle.quickLink.weight')}</button>
            </div>
          </div>
          <div class="form-field">
            <span class="form-label">${t('health.cycle.feelings.label')}</span>
            <div class="health-choices health-choices--wrap" data-group="feelings">${feelingsButtons}</div>
          </div>
          <div class="form-field">
            <label class="form-label" for="cycle-log-visibility">${t('health.cycle.field.visibility')}</label>
            <select class="form-input" id="cycle-log-visibility">
              <option value="private" ?selected=${visibility !== 'family'}>${t('health.cycle.visibility.private')}</option>
              <option value="family" ?selected=${visibility === 'family'}>${t('health.cycle.visibility.family')}</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="cycle-log-note">${t('health.cycle.field.note')}</label>
            <textarea class="form-input" id="cycle-log-note" rows="2" maxlength="2000" .value=${live(existing?.note || '')}></textarea>
          </div>
          ${advancedSectionTemplate(moreFields, { hint: moreHint, open: moreOpen })}
          <div class="modal-panel__footer modal-panel__footer--plain">
            ${existing ? html`<button type="button" class="btn btn--danger-outline" data-action="cycle-delete-log"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
            <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary">${t('common.save')}</button>
          </div>
        </form>`);
    },
    onSave(panel) {
      // Flow, Zervixschleim, Tests und Intimitaet: Einfachauswahl (Toggle),
      // wie schon zuvor die Blutungsstaerke. Symptome behalten ihre eigene
      // Stufen-Logik weiter unten. Gefuehle sind Mehrfachauswahl
      // (wireMultiChoiceGroup statt wireChoiceGroup).
      wireChoiceGroup(panel, 'flow');
      wireChoiceGroup(panel, 'mucus');
      wireChoiceGroup(panel, 'lh-test');
      wireChoiceGroup(panel, 'pregnancy-test');
      wireChoiceGroup(panel, 'intimacy');
      wireMultiChoiceGroup(panel, 'feelings');
      panel.querySelectorAll('[data-symptom]').forEach((btn: HTMLElement) => btn.addEventListener('click', () => {
        const next = (Number(btn.dataset.intensity) + 1) % 4;
        btn.dataset.intensity = String(next);
        btn.setAttribute('aria-pressed', String(next > 0));
        btn.querySelector('.health-choice__dots')?.remove();
        draw(btn, symptomIntensityDotsHTML(next), 'beforeend');
      }));

      // A-2: Fokus auf den ersten Flow-Chip statt (per Default via
      // FIRST_FIELD in modal.js) auf das erste <input> - siehe die
      // "none"-Option oben, direkt im openModal()-Aufruf. Der Chip ist
      // bereits im DOM und regulaer fokussierbar, kein Timeout noetig.
      panel.querySelector('[data-group="flow"] .health-choice')?.focus();

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector('[data-action="cycle-delete-log"]')?.addEventListener('click', () => deleteDayLog(existing, dialog));

      // Schnelleinstieg in Medikamente/Vitalwerte, OHNE den
      // eingebauten Dirty-Check zu umgehen - ein normaler dialog.close()-Aufruf
      // (kein force) fragt bei ungespeicherten Aenderungen wie gewohnt nach
      // Verwerfen/Abbrechen, und nur ein tatsaechlich abgeschlossenes
      // Schliessen (true zurueckgegeben) navigiert weiter. Einfacher und
      // robuster als ein zweiter, eigener "dirty"-Tracker neben dem des
      // Modal-Systems.
      panel.querySelector('[data-action="cycle-log-painkiller"]')?.addEventListener('click', async () => {
        if (await dialog.close()) navigate('/health/meds');
      });
      panel.querySelector('[data-action="cycle-log-weight"]')?.addEventListener('click', async () => {
        if (await dialog.close()) navigate('/health/vitals');
      });

      panel.querySelector('#cycle-log-form').addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector('[type="submit"]');
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        const flowBtn = panel.querySelector('[data-group="flow"] .health-choice[aria-pressed="true"]');
        const symptoms = [...panel.querySelectorAll('[data-symptom][aria-pressed="true"]')]
          .map((b) => ({ key: b.dataset.symptom, intensity: Number(b.dataset.intensity) || null }));
        const feelings = [...panel.querySelectorAll('[data-group="feelings"] [data-feeling][aria-pressed="true"]')]
          .map((b) => b.dataset.feeling);
        const mucusBtn = panel.querySelector('[data-group="mucus"] .health-choice[aria-pressed="true"]');
        const lhBtn = panel.querySelector('[data-group="lh-test"] .health-choice[aria-pressed="true"]');
        const pregBtn = panel.querySelector('[data-group="pregnancy-test"] .health-choice[aria-pressed="true"]');
        const intimacyBtn = panel.querySelector('[data-group="intimacy"] .health-choice[aria-pressed="true"]');
        const bbtRaw = panel.querySelector('#cycle-bbt').value.trim();
        const body = {
          log_date: key,
          flow: flowBtn?.dataset.flow || '',
          symptoms,
          basal_temp: bbtRaw === '' ? null : Number(bbtRaw),
          basal_temp_unit: bbtRaw === '' ? null : panel.querySelector('#cycle-bbt-unit').value,
          cervix_mucus: mucusBtn?.dataset.mucus || '',
          lh_test: lhBtn?.dataset.lhTest || '',
          pregnancy_test: pregBtn?.dataset.pregnancyTest || '',
          feelings,
          intimacy: intimacyBtn?.dataset.intimacy || '',
          visibility: panel.querySelector('#cycle-log-visibility').value || 'private',
          note: panel.querySelector('#cycle-log-note').value.trim() || null,
        };
        submitBtn.disabled = true;
        try {
          await api.post('/health/cycle/logs', body);
          dialog.close({ force: true });
          showToast(t('health.cycle.saved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadCycle!());
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] cycle log save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.cycle.saveError', healthHooks.reloadCycle);
        }
      });
    },
  });
}

export function deleteDayLog(log: CycleDayLogRow | null | undefined, dialog?: DialogHandle) {
  if (!log?.id) return;
  dialog?.close({ force: true });
  deleteRowWithUndo({
    area: 'cycleLogs', id: log.id, path: `/health/cycle/logs/${log.id}`,
    message: t('health.cycle.logDeleted'), reload: healthHooks.reloadCycle!, errorKey: 'health.cycle.deleteError',
  });
}
