/**
 * The nutrition dialogs: an entry and the daily targets.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { nowDateTimeValue } from '/shared/timezone.ts';
import { openModal, dialogInitialFocus, type DialogHandle } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { formRowsTemplate, formRowTemplate, formCompositeTemplate } from '../form-rows.ts';
import { advancedSectionTemplate } from '../ui-parts.ts';
import { NUTRIENTS, MEAL_TYPES } from '/utils/health-nutrition.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import { ownerField, readOnly } from '../access.ts';
import { defaultNutritionVisibility, nutrition } from '../views/nutrition-model.ts';
import { commitPendingDelete, markPendingDelete, pendingDeletes } from '../undo-delete.ts';
import { reportError, restoreOrReload } from '../reload.ts';
import type { NutritionEntryRow } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

/** Eine Eintragszeile, wie der Dialog ihre Naehrwert-Spalten liest (NUTRIENTS keyed). */
type NutritionEntry = NutritionEntryRow & Record<string, unknown>;

// --------------------------------------------------------
// Erfassungs-Modal (Anlegen/Bearbeiten inkl. Löschen)
// --------------------------------------------------------

function nutritionMealSelectMarkup(current: string | null) {
  const options = MEAL_TYPES.map((value) =>
    html`<option value="${value}" ?selected=${value === current}>${t(`health.nutrition.meal.${value}`)}</option>`);
  return html`<option value="">${t('health.nutrition.field.noMealType')}</option>${options}`;
}

/** Die acht Zahlenfelder - EINE Schleife ueber NUTRIENTS, keine acht Abschriften.
 * Als Zeilen (Re-Kritik 2026-10-17): Naehrstoff links, Zahl mit Einheit rechts,
 * wie Puls und Gewicht in der Messung - statt eines Zweierrasters gestapelter
 * Felder mit der Einheit in Klammern im Etikett. */
function nutrientFieldsMarkup(prefix: string, source: Record<string, unknown> | null, { keys = null }: { keys?: string[] | null } = {}) {
  const val = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const list = keys ? NUTRIENTS.filter((n) => keys.includes(n.key)) : NUTRIENTS;
  return formRowsTemplate(list.map((n) => formRowTemplate({
    label: t(n.labelKey),
    labelFor: `${prefix}-${n.key}`,
    field: true,
    control: formCompositeTemplate({
      parts: [{
        id: `${prefix}-${n.key}`,
        suffix: t(n.unitKey),
        value: val(source?.[n.key]) || null,
        attrs: { type: 'number', inputmode: 'decimal', min: '0', step: String(n.step), 'data-nutrient': n.key },
      }],
    }),
  })), { className: 'health-nutrition-fields' });
}

/**
 * Die acht Werte aus einem Formular.
 *
 * Ein leeres Feld wird `null` ("nicht angegeben"), eine eingetippte 0 bleibt 0
 * ("keines"). Das ist derselbe Unterschied wie in der Spalte und in der Route -
 * er muss an allen drei Stellen halten, sonst geht er an der schwaechsten
 * verloren.
 * @returns {object|null} null, wenn eine Eingabe keine Zahl ist
 */
function collectNutrients(panel: HTMLElement) {
  const out: Record<string, number | null> = {};
  for (const n of NUTRIENTS) {
    const raw = panel.querySelector<HTMLInputElement>(`[data-nutrient="${n.key}"]`)?.value.trim();
    if (raw === '' || raw == null) { out[n.key] = null; continue; }
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0) return null;
    out[n.key] = num;
  }
  return out;
}

export function openNutritionTargetModal() {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const target = nutrition.summary?.target ?? null;

  const dialog = openModal({
    title: t('health.nutrition.targetTitle'),
    size: 'md',
    mount(body) {
      draw(body, html`
      <form id="nutrition-target-form" class="form-stack" novalidate>
        <p class="form-hint">${t('health.nutrition.targetHint')}</p>
        ${nutrientFieldsMarkup('nutrition-target', target as Record<string, unknown> | null)}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.save')}</button>
        </div>
      </form>`);
    },
    onSave(panel: HTMLElement) {
      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector<HTMLFormElement>('#nutrition-target-form')!.addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector<HTMLButtonElement>('[type="submit"]')!;
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        const values = collectNutrients(panel);
        if (!values) {
          showToast(t('health.nutrition.invalid'), 'danger');
          return;
        }
        submitBtn.disabled = true;
        try {
          await api.put('/health/nutrition/targets', { ...values, ...ownerField(nutrition.personId, nutrition.meId) });
          dialog.close({ force: true });
          showToast(t('health.nutrition.targetSaved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadNutrition!());
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] nutrition target save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.nutrition.targetSaveError', healthHooks.reloadNutrition);
        }
      });
    },
  });
}

export function openNutritionModal(row: NutritionEntry | null) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const isEdit = Boolean(row && row.id);
  const val = (v: unknown) => (v == null ? '' : String(v));
  const whenValue = isEdit && row!.consumed_at
    ? String(row!.consumed_at).slice(0, 16)
    : nowDateTimeValue(new Date());
  const visibility = row?.visibility || defaultNutritionVisibility();

  const dialog = openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('health.nutrition.edit') : t('health.nutrition.add'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4, G5 P2-4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'md',
    mount(body) {
      draw(body, html`
      <form id="nutrition-form" class="form-stack" novalidate>
        ${formRowsTemplate([
          formRowTemplate({
            label: t('health.nutrition.field.title'),
            labelFor: 'nutrition-title', labelExtra: foreign(REQUIRED_MARK),
            field: true,
            control: html`<input class="form-input" id="nutrition-title" type="text" required maxlength="200" .value=${live(val(row?.title))}>`,
          }),
          formRowTemplate({
            label: t('health.nutrition.field.consumedAt'),
            labelFor: 'nutrition-consumed-at',
            wide: true,
            field: true,
            control: html`<yuvomi-datepicker id="nutrition-consumed-at" type="datetime" value="${whenValue}"></yuvomi-datepicker>`,
          }),
          formRowTemplate({
            label: t('health.nutrition.field.mealType'),
            labelFor: 'nutrition-meal-type',
            control: html`<select class="form-input" id="nutrition-meal-type">${nutritionMealSelectMarkup(row?.meal_type ?? null)}</select>`,
          }),
        ])}
        ${/* BEZEICHNUNG UND ENERGIE SICHTBAR, DIE MAKROS DAHINTER (R24, Critique
             G5 P2-4). Der Dialog war 850px hoch mit neun Zahlfeldern auf einmal,
             waehrend Medikament und Vorsorge ihr Seltenes falten. Die Energie
             ist die eine Zahl, die fast jeder eintraegt; Fett, Kohlenhydrate,
             Eiweiss & Co. stehen hinter „Weitere Angaben" und nennen sich dort
             (Inventar-Muster). Mit einem Wert beim Bearbeiten ist die Falte offen. */ nothing}
        ${nutrientFieldsMarkup('nutrition-entry', row, { keys: [NUTRIENTS[0].key] })}
        ${advancedSectionTemplate(html`
          ${nutrientFieldsMarkup('nutrition-entry', row, { keys: NUTRIENTS.slice(1).map((n) => n.key) })}
          <div class="form-field">
            <label class="form-label" for="nutrition-note">${t('health.nutrition.field.note')}</label>
            <textarea class="form-input" id="nutrition-note" rows="2" maxlength="5000" .value=${live(val(row?.note))}></textarea>
          </div>`, {
          open: Boolean(row) && (NUTRIENTS.slice(1).some((n) => row![n.key] != null) || Boolean(row!.note)),
          hint: ['fat', 'carbs', 'protein'].map((k) => t(`health.nutrition.nutrient.${k}`)).concat(t('health.nutrition.field.note')).join(', '),
        })}
        <!-- DIE GETEILTEN BESCHRIFTUNGEN, nicht eigene. docs/DECISIONS.md
             Abschnitt 5 zaehlt fuenf deutsche Formulierungen fuer denselben
             Zustand auf und nennt die gemeinsamen Labels als das, was fehlt:
             common.visibility.* gibt es in allen Locales, und ein eigenes
             health.nutrition.visibility.* waere die sechste Formulierung
             gewesen. Die aelteren Gesundheits-Tabs behalten ihre eigenen; sie
             sprechen auch ein anderes Vokabular (private/family). -->
        ${formRowsTemplate([formRowTemplate({
          label: t('common.visibility.label'),
          labelFor: 'nutrition-visibility',
          control: html`<select class="form-input" id="nutrition-visibility">
            <option value="private" ?selected=${visibility !== 'all'}>${t('common.visibility.private')}</option>
            <option value="all" ?selected=${visibility === 'all'}>${t('common.visibility.all')}</option>
          </select>`,
        })])}
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? html`<button type="button" class="btn btn--danger-outline" data-action="nutrition-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
          <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>`);
    },
    onSave(panel: HTMLElement) {
      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector('[data-action="nutrition-delete"]')?.addEventListener('click', () => deleteNutritionEntry(row, dialog));

      panel.querySelector<HTMLFormElement>('#nutrition-form')!.addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector<HTMLButtonElement>('[type="submit"]')!;
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        if (reportFieldErrors([
          ...constraintErrors(e.currentTarget as HTMLFormElement),
          !panel.querySelector<HTMLInputElement>('#nutrition-consumed-at')?.value
            && [panel.querySelector<HTMLInputElement>('#nutrition-consumed-at'), t('common.required')],
        ])) return;
        const body = collectNutritionBody(panel);
        if (!body) {
          showToast(t('health.nutrition.invalid'), 'danger');
          return;
        }
        submitBtn.disabled = true;
        try {
          if (isEdit) {
            await api.patch(`/health/nutrition/entries/${row!.id}`, body);
          } else {
            await api.post('/health/nutrition/entries', { ...body, ...ownerField(nutrition.personId, nutrition.meId) });
          }
          dialog.close({ force: true });
          showToast(t('health.nutrition.saved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadNutrition!());
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] nutrition save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.nutrition.saveError', healthHooks.reloadNutrition);
        }
      });
    },
  });
}

function collectNutritionBody(panel: HTMLElement) {
  const title = panel.querySelector<HTMLInputElement>('#nutrition-title')?.value.trim();
  const consumedAt = panel.querySelector<HTMLInputElement>('#nutrition-consumed-at')?.value;
  if (!title || !consumedAt) return null;
  const nutrients = collectNutrients(panel);
  if (!nutrients) return null;

  return {
    title,
    consumed_at: consumedAt,
    // `|| null` und nicht `|| undefined`: die leere Auswahl heisst "keine
    // Mahlzeitenart", und ein PATCH muss eine vorhandene damit auch wieder
    // loeschen koennen.
    meal_type: panel.querySelector<HTMLSelectElement>('#nutrition-meal-type')?.value || null,
    note: panel.querySelector<HTMLTextAreaElement>('#nutrition-note')?.value.trim() || null,
    visibility: panel.querySelector<HTMLSelectElement>('#nutrition-visibility')?.value || 'private',
    ...nutrients,
  };
}

async function deleteNutritionEntry(row: NutritionEntry | null, dialog?: DialogHandle) {
  if (!row?.id) return;
  dialog?.close({ force: true });
  const idx = nutrition.entries.findIndex((r) => r.id === row.id);
  if (idx === -1) return;
  const [removed] = nutrition.entries.splice(idx, 1);
  markPendingDelete('nutrition', row.id);
  healthHooks.renderNutritionShell!();
  scheduleUndoableDelete({
    // DIE BILANZ OBEN KOMMT VOM SERVER und weiss von einer nur lokal
    // entfernten Zeile nichts. Erst nach dem wirklich gefahrenen Loeschen
    // wird sie neu geholt - waehrend der Ruecknahmefrist steht sie zu Recht
    // noch auf dem alten Stand, denn geloescht ist bis dahin nichts.
    // `keepalive` ist der Weg beim Verlassen der Seite: dort gibt es nichts
    // mehr neu zu zeichnen.
    commit: async ({ keepalive }: { keepalive?: boolean } = {}) => {
      await commitPendingDelete('nutrition', row.id, () => api.delete(`/health/nutrition/entries/${row.id}`, { keepalive }));
      if (!keepalive) await healthHooks.reloadNutrition!();
    },
    restore: (err) => restoreOrReload(err, 'health.nutrition.saveError', healthHooks.reloadNutrition,
      () => { pendingDeletes.nutrition.delete(row.id); nutrition.entries.splice(idx, 0, removed); healthHooks.renderNutritionShell!(); }),
    message: t('health.nutrition.deleted'),
  });
}
