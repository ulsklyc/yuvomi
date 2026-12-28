/**
 * The cycle import dialog.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { openModal } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import { readOnly } from '../access.ts';
import { reportError } from '../reload.ts';
import { showToast } from '/utils/toast-show.ts';

/** Der Fehlerkoerper, den api.js im catch wirft (Envelope aus status/data). */
interface ApiErrorLike {
  status?: number;
  data?: { errors?: string[] };
}

// --------------------------------------------------------
// Perioden-Historie-Import (CSV) - server/routes/health/cycle.js
// (POST /cycle/import) liefert bereits alles: Alles-oder-nichts-Import mit
// bis zu zehn Zeilen-Fehlern auf 400, sonst { imported, skipped }. Die Datei-
// Auswahl fuellt nur das Einfuege-Feld - EIN Textinhalt speist den Import,
// unabhaengig davon, ob er getippt oder aus einer Datei gelesen wurde.
// --------------------------------------------------------

export function openCycleImportModal() {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const dialog = openModal({
    title: t('health.cycle.import.title'),
    size: 'sm',
    mount(body) {
      draw(body, html`
      <form id="cycle-import-form" class="form-stack" novalidate>
        <p class="cycle-hint">${t('health.cycle.import.explainer')}</p>
        <div class="form-field">
          <label class="form-label" for="cycle-import-file">${t('health.cycle.import.fileLabel')}</label>
          <input class="form-input" id="cycle-import-file" type="file" accept=".csv,text/csv">
        </div>
        <div class="form-field">
          <label class="form-label" for="cycle-import-paste">${t('health.cycle.import.pasteLabel')}</label>
          <textarea class="form-input" id="cycle-import-paste" rows="6" placeholder="start_date,end_date"></textarea>
        </div>
        <div id="cycle-import-errors" class="form-error cycle-import-errors" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('health.cycle.import.submit')}</button>
        </div>
      </form>`);
    },
    onSave(panel) {
      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));

      const fileInput = panel.querySelector('#cycle-import-file');
      const pasteInput = panel.querySelector('#cycle-import-paste');
      const errorsBox = panel.querySelector('#cycle-import-errors');

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files[0];
        if (!file) return;
        pasteInput.value = await file.text();
      });

      panel.querySelector('#cycle-import-form').addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector('[type="submit"]');
        const csv = pasteInput.value.trim();
        errorsBox.hidden = true;
        errorsBox.replaceChildren();

        // Am Feld statt als Toast (Critique R21): das leere Einfuegefeld traegt
        // die Meldung, der Fokus geht dorthin.
        if (reportFieldErrors([
          ...constraintErrors(e.currentTarget as HTMLFormElement),
          !csv && [pasteInput, t('health.cycle.import.emptyError')],
        ])) return;

        submitBtn.disabled = true;
        try {
          const { data } = await api.post('/health/cycle/import', { csv });
          dialog.close({ force: true });
          showToast(
            t('health.cycle.import.resultToast', { imported: data.imported, skipped: data.skipped }),
            'success',
          );
          await reloadAfterSave(() => healthHooks.reloadCycle!());
          refocusAfterRender();
        } catch (err) {
          submitBtn.disabled = false;
          const rowErrors = (err as ApiErrorLike)?.status === 400 ? (err as ApiErrorLike)?.data?.errors : null;
          if (Array.isArray(rowErrors) && rowErrors.length) {
            // Server-Meldungen sind technische Zeilenfehler (Zeile/Spaltenwert),
            // keine uebersetzten UI-Strings - dieselbe Konvention wie ueberall
            // sonst in dieser App (die Titelzeile davor ist es).
            const title = document.createElement('p');
            title.textContent = t('health.cycle.import.errorsTitle');
            const list = document.createElement('ul');
            for (const line of rowErrors) {
              const li = document.createElement('li');
              li.textContent = line;
              list.appendChild(li);
            }
            errorsBox.replaceChildren(title, list);
            errorsBox.hidden = false;
          } else {
            console.error('[Health] cycle import error:', err);
            reportError(err, 'health.cycle.import.error', healthHooks.reloadCycle);
          }
        }
      });
    },
  });
}
