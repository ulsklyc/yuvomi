/**
 * The new task dialog.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { openModal, closeModal, captureModalContext, reportFieldErrors, constraintErrors } from '/components/modal.js';
import { intervalSentenceHtml } from '/utils/interval-sentence.js';
import { state } from '../state.ts';
import { templateLabel, AREA_LIST_ID, areaDatalistHtml } from '../common.ts';
import { readOnly } from '../access.ts';
import { createTask } from '../task-actions.ts';

export function openTaskCreateModal(content: HTMLElement | null) {
  if (readOnly()) return;
  // Eine Vorlage, die schon als Aufgabe in der Liste steht, schlaegt nichts
  // mehr vor: in einem eingerichteten Haushalt standen sonst alle acht
  // Vorschlaege da, und das eigene Formular lag unter dem Falz des Dialogs.
  // Der Index bleibt der in `state.templates` - der Klick liest ihn dort.
  const existing = new Set(state.tasks.map((task) => String(task.name || '').trim().toLocaleLowerCase()));
  const templateButtons = state.templates.map((template, index) => (
    existing.has(templateLabel(template, 'name').trim().toLocaleLowerCase()) ? '' : `
          <button class="housekeeping-template" type="button" data-template-index="${index}">
            <span class="housekeeping-template__name">${esc(templateLabel(template, 'name'))}</span>
            <small>${esc(templateLabel(template, 'area'))} · ${esc(t('housekeeping.everyDays', { days: template.frequency_days }))}</small>
            <i data-lucide="plus" class="housekeeping-template__add" aria-hidden="true"></i>
          </button>`)).join('');
  openModal({
    staged: true, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: t('housekeeping.addTask'),
    size: 'md',
    content: `
      <div class="housekeeping-create">
        ${templateButtons ? `
        <section class="housekeeping-create__templates" aria-labelledby="housekeeping-templates-title">
          <h3 class="housekeeping-create__heading" id="housekeeping-templates-title">${esc(t('housekeeping.taskTemplates'))}</h3>
          ${/* SAGEN, WAS EIN TIPP TUT (R24, G2-Haushaltshilfe-P3-1): die Kacheln
                sahen aus wie eine Auswahl fuer das Formular darunter, legten aber
                sofort an. Der Satz und das Plus an jeder Kachel sagen es. */ ''}
          <p class="housekeeping-create__hint" id="housekeeping-templates-hint">${esc(t('housekeeping.taskTemplatesHint'))}</p>
          <div class="housekeeping-template-list" aria-describedby="housekeeping-templates-hint">${templateButtons}
          </div>
        </section>` : ''}
        <form id="housekeeping-task-form" class="housekeeping-task-form" novalidate aria-labelledby="housekeeping-custom-title">
          <h3 class="housekeeping-create__heading" id="housekeeping-custom-title">${esc(t('housekeeping.addCustomTask'))}</h3>
          <label class="housekeeping-field">
            <span>${esc(t('housekeeping.taskName'))}${REQUIRED_MARK}</span>
            <input name="name" required maxlength="200" autocomplete="off" placeholder="${esc(t('housekeeping.taskNamePlaceholder'))}">
          </label>
          <div class="housekeeping-form-grid housekeeping-form-grid--pair">
            <label class="housekeeping-field">
              <span>${esc(t('housekeeping.taskArea'))}${REQUIRED_MARK}</span>
              <input name="area" required maxlength="100" autocomplete="off" list="${AREA_LIST_ID}" placeholder="${esc(t('housekeeping.taskAreaPlaceholder'))}">
              ${areaDatalistHtml()}
            </label>
            <div class="housekeeping-field">
              <span id="housekeeping-create-frequency-label">${esc(t('housekeeping.taskFrequency'))}${REQUIRED_MARK}</span>
              ${intervalSentenceHtml({
                key: 'common.everyNDays', labelledBy: 'housekeeping-create-frequency-label', count: 7,
                countHtml: `<input name="frequency_days" required inputmode="numeric" type="number" min="1" step="1" value="7" aria-label="${esc(t('housekeeping.taskFrequency'))}">`,
              })}
            </div>
          </div>
          <div class="modal-panel__footer">
            <button class="btn btn--secondary" type="button" data-create-cancel>${esc(t('common.cancel'))}</button>
            <button class="btn btn--primary" type="submit">${esc(t('common.add'))}</button>
          </div>
        </form>
      </div>
    `,
    // Die Vorlagen stehen zuerst; der Fokus springt trotzdem nicht ins
    // Namensfeld, sonst ginge mobil die Tastatur ueber die Schnellauswahl auf.
    initialFocus: 'none',
    onSave: (panel: HTMLElement) => {
      let busy = false;
      const run = async (payload: { name: string; area: string; frequency_days?: number | null }) => {
        // Doppeltipp auf eine Vorlage legte sie zweimal an.
        if (busy || readOnly()) return;
        busy = true;
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const modalContext = captureModalContext();
        const ok = await createTask(payload, content);
        busy = false;
        if (ok) closeModal({ force: true, context: modalContext });
      };
      panel.querySelectorAll<HTMLElement>('[data-template-index]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const template = state.templates[Number(btn.dataset.templateIndex)];
          if (!template) return;
          run({
            name: templateLabel(template, 'name'),
            area: templateLabel(template, 'area'),
            frequency_days: template.frequency_days,
          });
        });
      });
      panel.querySelector('[data-create-cancel]')?.addEventListener('click', () => closeModal());
      panel.querySelector<HTMLFormElement>('#housekeeping-task-form')?.addEventListener('submit', (event) => {
        event.preventDefault();
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/modal.js).
        if (reportFieldErrors(constraintErrors(event.currentTarget as HTMLFormElement))) return;
        const fields = (event.currentTarget as HTMLFormElement).elements as HTMLFormControlsCollection & Record<string, HTMLInputElement>;
        const frequencyDays = Number(fields.frequency_days.value);
        if (!fields.name.value.trim() || !fields.area.value.trim() || !Number.isInteger(frequencyDays) || frequencyDays < 1) return;
        run({
          name: fields.name.value.trim(),
          area: fields.area.value.trim(),
          frequency_days: frequencyDays,
        });
      });
    },
  });
}
