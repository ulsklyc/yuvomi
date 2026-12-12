/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext, captureOpenContext, isModalContextCurrent, isOwnModalOpen, refocusAfterRender } from '/components/modal.js';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { emptyHintHTML } from '/utils/empty-state.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { birthDateShort } from '/utils/birth-date.js';
import { state } from '../state.ts';
import { readOnly } from '../common.ts';
import { loadData } from '../data.ts';
import { renderList } from '../views/list.ts';
import type { ImportCandidate, ImportCandidates } from '../types.ts';

export function importCandidateRowHtml(c: ImportCandidate) {
  if (c.already_imported) {
    return `
      <div class="bd-import-row bd-import-row--done">
        <span class="bd-import-row__check" aria-hidden="true"><i data-lucide="check"></i></span>
        <span class="bd-import-row__name">${esc(c.name)}</span>
        <span class="bd-import-row__date">${esc(birthDateShort(c.birthday, c.birthday_year_unknown))}</span>
        <span class="bd-import-row__badge">${t('birthdays.importAlreadyAdded')}</span>
      </div>`;
  }
  // Gibt es den Menschen schon als Geburtstag (gleicher Name oder Tag, vom
  // Server als `suggested_birthday_id`), legte der Haken eine zweite Zeile an.
  // Die Zeile fragt stattdessen "Mit X verknuepfen?" (R23, G5-P2).
  if (c.suggested_birthday_id) {
    return `
      <div class="bd-import-row bd-import-row--suggest">
        <span class="bd-import-row__text">
          <span class="bd-import-row__name">${esc(c.name)}</span>
          <span class="bd-import-row__hint">${esc(t('birthdays.importLinkSuggest', { name: c.suggested_birthday_name ?? '' }))}</span>
        </span>
        <span class="bd-import-row__date">${esc(birthDateShort(c.birthday, c.birthday_year_unknown))}</span>
        <button class="btn btn--secondary btn--sm" type="button" data-import-link="${c.suggested_birthday_id}" data-contact-id="${c.id}">${t('birthdays.linkContact')}</button>
      </div>`;
  }
  return `
    <label class="bd-import-row">
      <input type="checkbox" value="${c.id}">
      <span class="bd-import-row__name">${esc(c.name)}</span>
      <span class="bd-import-row__date">${esc(birthDateShort(c.birthday, c.birthday_year_unknown))}</span>
    </label>`;
}

export async function openImportModal() {
  if (readOnly()) return;
  // Kommen die Kandidaten erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht der Import nicht mehr auf (#1997).
  const context = captureOpenContext();
  let candidates: ImportCandidates;
  try {
    const res = await api.get('/birthdays/import/candidates');
    candidates = res.data;
  } catch (err) {
    window.yuvomi?.showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    return;
  }
  if (!isModalContextCurrent(context)) return;

  const withBirthday = candidates.withBirthday ?? [];
  const withoutBirthday = candidates.withoutBirthday ?? [];
  const hasCandidates = withBirthday.length > 0;

  const listHtml = hasCandidates
    ? `<div class="bd-import__list">${withBirthday.map(importCandidateRowHtml).join('')}</div>`
    : emptyHintHTML(t('birthdays.importEmpty'));

  const withoutHtml = withoutBirthday.length
    ? `<details class="bd-import__without">
         <summary>${t('birthdays.importNoBirthdaySection')} (${withoutBirthday.length})</summary>
         <p class="bd-import__without-hint">${t('birthdays.importNoBirthdayHint')}</p>
         <div class="bd-import__without-list">
           ${withoutBirthday.map((c) => `<span class="bd-import__without-name">${esc(c.name)}</span>`).join('')}
         </div>
       </details>`
    : '';

  openSharedModal({
    title: t('birthdays.importTitle'),
    size: 'md',
    content: `
      <div class="bd-import">
        <p class="bd-import__intro">${t('birthdays.importIntro')}</p>
        <span class="sr-only" role="status" aria-live="polite" id="bd-import-status"></span>
        ${withBirthday.some((c) => !c.already_imported && !c.suggested_birthday_id) ? `
          <div class="bd-import__bar">
            <button class="btn btn--ghost btn--sm" type="button" id="bd-import-toggle">${t('contacts.importSelectAll')}</button>
          </div>` : ''}
        ${listHtml}
        ${withoutHtml}
        <p class="form-hint form-hint--danger bd-import__reason" data-import-reason role="status" hidden></p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="bd-import-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="button" id="bd-import-submit">${t('birthdays.importSubmit', { count: 0 })}</button>
        </div>
      </div>
    `,
    onSave(panel: HTMLElement) {
      const submitBtn = panel.querySelector('#bd-import-submit') as HTMLButtonElement;
      const toggleBtn = panel.querySelector<HTMLButtonElement>('#bd-import-toggle');
      const status = panel.querySelector<HTMLElement>('#bd-import-status');
      const reasonEl = panel.querySelector('[data-import-reason]') as HTMLElement;
      const selectable = [...panel.querySelectorAll<HTMLInputElement>('.bd-import__list input:not(:disabled)')];
      let submitting = false;
      // A retry continues the same import, including batches already saved.
      let imported = 0;

      const selectedIds = () =>
        selectable.filter((cb) => cb.checked).map((cb) => Number(cb.value));

      const refresh = (announce = false) => {
        const n = selectedIds().length;
        submitBtn.textContent = t('birthdays.importSubmit', { count: n });
        // Gesperrt nur, solange die Anfrage laeuft; ohne Wahl sagt der Knopf
        // beim Tippen, was fehlt (R24, D4 - kein grauer Primaerknopf).
        if (submitting) submitBtn.disabled = true;
        else submitBtn.disabled = false;
        if (n > 0 && reasonEl) reasonEl.hidden = true;
        if (toggleBtn) {
          toggleBtn.textContent = n === selectable.length
            ? t('contacts.importDeselectAll')
            : t('contacts.importSelectAll');
          toggleBtn.disabled = submitting;
        }
        selectable.forEach((cb) => { cb.disabled = submitting; });
        // Nur bei echter Interaktion ansagen, nicht beim initialen Öffnen.
        if (announce && status) status.textContent = t('birthdays.importSelected', { count: n });
      };
      selectable.forEach((cb) => cb.addEventListener('change', () => refresh(true)));
      toggleBtn?.addEventListener('click', () => {
        if (submitting) return;
        const allChecked = selectable.every((cb) => cb.checked);
        selectable.forEach((cb) => { cb.checked = !allChecked; });
        refresh(true);
      });
      refresh();

      (panel.querySelector('#bd-import-cancel') as HTMLButtonElement).addEventListener('click', () => closeModal());

      // "Verknuepfen" statt einer zweiten Zeile: der Dialog bleibt offen, die
      // Zeile wird zu "Bereits uebernommen", die Liste dahinter laedt neu.
      panel.querySelectorAll<HTMLButtonElement>('[data-import-link]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const owner = state._container;
          const candidate = withBirthday.find((c) => c.id === Number(btn.dataset.contactId));
          btn.disabled = true;
          try {
            await api.put(`/birthdays/${Number(btn.dataset.importLink)}`, { contact_id: Number(btn.dataset.contactId) });
            window.yuvomi?.showToast(t('birthdays.linkedToast'), 'success');
            const row = btn.closest('.bd-import-row');
            if (row && candidate) {
              row.insertAdjacentHTML('afterend', importCandidateRowHtml({ ...candidate, already_imported: true }));
              const done = row.nextElementSibling;
              row.remove();
              if (done && window.lucide) window.lucide.createIcons({ el: done });
            }
            await reloadAfterSave(() => loadData());
            if (state._container === owner) renderList({ repaint: true });
          } catch (err) {
            if (btn.isConnected) btn.disabled = false;
            window.yuvomi?.showToast(errorSentence(err), 'danger');
          }
        });
      });

      submitBtn.addEventListener('click', async () => {
        if (submitting) return;
        const ids = selectedIds();
        if (ids.length === 0) {
          // Am Dialog, nicht als Toast: die Meldung steht dort, wo gewaehlt wird.
          reasonEl.textContent = t('birthdays.importNothingSelected');
          reasonEl.hidden = false;
          selectable[0]?.focus();
          return;
        }
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const dialog = captureModalContext();
        submitting = true;
        refresh();
        try {
          // Keep large selections within the API's 500-contact request limit.
          for (let offset = 0; offset < ids.length; offset += 500) {
            const res = await api.post('/birthdays/import', { contact_ids: ids.slice(offset, offset + 500) });
            imported += res.data.imported;
          }
          window.yuvomi?.showToast(t('birthdays.importSuccess', { count: imported }), 'success');
          await reloadAfterSave(() => loadData());
          renderList({ repaint: true, motion: true });
          closeModal({ force: true, context: dialog });
        } catch (err) {
          if (imported > 0) {
            window.yuvomi?.showToast(`${t('birthdays.importSuccess', { count: imported })} ${errorSentence(err)}`, 'warning');
            await reloadAfterSave(() => loadData());
            renderList({ repaint: true });
            refocusAfterRender();
          } else {
            window.yuvomi?.showToast(errorSentence(err), 'danger');
          }
        } finally {
          submitting = false;
          refresh();
          // The button was disabled during the request, which drops keyboard
          // focus. Hand it back for the retry while this dialog is still open,
          // unless the user has moved focus elsewhere in the meantime.
          const active = document.activeElement;
          if (isOwnModalOpen(dialog) && (!active || active === document.body || active === submitBtn)) {
            submitBtn.focus();
          }
        }
      });
    },
  });
}
