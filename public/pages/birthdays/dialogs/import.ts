/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext, beginModalOpen } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign, fieldDefault } from '/utils/lit-draw.ts';
import { emptyHintHTML } from '/utils/empty-state.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { birthDateShort } from '/utils/birth-date.ts';
import { state } from '../state.ts';
import { mayChangeBirthday, readOnly, dialogBody } from '../common.ts';
import { loadData } from '../data.ts';
import { renderList } from '../views/list.ts';
import type { ImportCandidate, ImportCandidates } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

export function importCandidateRowHtml(c: ImportCandidate) {
  // Ein fremder Geburtstag, den ich nicht verknuepfen darf, steht wie ein
  // uebernommener da: die Person ist schon in der Liste.
  const suggested = c.suggested_birthday_id ? state.birthdays.find((b) => b.id === c.suggested_birthday_id) : null;
  if (c.already_imported || (suggested && !mayChangeBirthday(suggested))) {
    return html`
      <div class="bd-import-row bd-import-row--done">
        <span class="bd-import-row__check" aria-hidden="true"><i data-lucide="check"></i></span>
        <span class="bd-import-row__name">${c.name}</span>
        <span class="bd-import-row__date">${birthDateShort(c.birthday, c.birthday_year_unknown)}</span>
        <span class="bd-import-row__badge">${t('birthdays.importAlreadyAdded')}</span>
      </div>`;
  }
  // Gibt es den Menschen schon als Geburtstag (gleicher Name oder Tag, vom
  // Server als `suggested_birthday_id`), legte der Haken eine zweite Zeile an.
  // Die Zeile fragt stattdessen "Mit X verknuepfen?" (R23, G5-P2).
  if (c.suggested_birthday_id) {
    return html`
      <div class="bd-import-row bd-import-row--suggest">
        <span class="bd-import-row__text">
          <span class="bd-import-row__name">${c.name}</span>
          <span class="bd-import-row__hint">${t('birthdays.importLinkSuggest', { name: c.suggested_birthday_name ?? '' })}</span>
        </span>
        <span class="bd-import-row__date">${birthDateShort(c.birthday, c.birthday_year_unknown)}</span>
        <button class="btn btn--secondary btn--sm" type="button" data-import-link=${c.suggested_birthday_id} data-contact-id=${c.id}>${t('birthdays.linkContact')}</button>
      </div>`;
  }
  return html`
    <label class="bd-import-row">
      <input type="checkbox" ${fieldDefault(String(c.id))}>
      <span class="bd-import-row__name">${c.name}</span>
      <span class="bd-import-row__date">${birthDateShort(c.birthday, c.birthday_year_unknown)}</span>
    </label>`;
}

export async function openImportModal() {
  if (readOnly()) return;
  // Kommen die Kandidaten erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht der Import nicht mehr auf (#1997).
  const wish = beginModalOpen();
  let candidates: ImportCandidates;
  try {
    const res = await api.get('/birthdays/import/candidates');
    candidates = res.data;
  } catch (err) {
    showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    return;
  }
  if (wish.aborted) return;

  const withBirthday = candidates.withBirthday ?? [];
  const withoutBirthday = candidates.withoutBirthday ?? [];
  const hasCandidates = withBirthday.length > 0;

  const listHtml = hasCandidates
    ? html`<div class="bd-import__list">${withBirthday.map(importCandidateRowHtml)}</div>`
    : html`${foreign(emptyHintHTML(t('birthdays.importEmpty')))}`;

  const withoutHtml = withoutBirthday.length
    ? html`<details class="bd-import__without">
         <summary>${t('birthdays.importNoBirthdaySection')} (${withoutBirthday.length})</summary>
         <p class="bd-import__without-hint">${t('birthdays.importNoBirthdayHint')}</p>
         <div class="bd-import__without-list">
           ${withoutBirthday.map((c) => html`<span class="bd-import__without-name">${c.name}</span>`)}
         </div>
       </details>`
    : nothing;

  openSharedModal({
    title: t('birthdays.importTitle'),
    size: 'md',
    mount: dialogBody(html`
      <div class="bd-import">
        <p class="bd-import__intro">${t('birthdays.importIntro')}</p>
        <span class="sr-only" role="status" aria-live="polite" id="bd-import-status"></span>
        ${withBirthday.some((c) => !c.already_imported && !c.suggested_birthday_id) ? html`
          <div class="bd-import__bar">
            <button class="btn btn--ghost btn--sm" type="button" id="bd-import-toggle">${t('contacts.importSelectAll')}</button>
          </div>` : nothing}
        ${listHtml}
        ${withoutHtml}
        <p class="form-hint form-hint--danger bd-import__reason" data-import-reason role="status" hidden></p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="bd-import-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="button" id="bd-import-submit">${t('birthdays.importSubmit', { count: 0 })}</button>
        </div>
      </div>
    `),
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
            showToast(t('birthdays.linkedToast'), 'success');
            const row = btn.closest('.bd-import-row');
            if (row && candidate) {
              draw(row, importCandidateRowHtml({ ...candidate, already_imported: true }), 'afterend');
              const done = row.nextElementSibling;
              row.remove();
              if (done && window.lucide) window.lucide.createIcons({ el: done });
            }
            await reloadAfterSave(() => loadData());
            if (state._container === owner) renderList({ repaint: true });
          } catch (err) {
            if (btn.isConnected) btn.disabled = false;
            showToast(errorSentence(err), 'danger');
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
          showToast(t('birthdays.importSuccess', { count: imported }), 'success');
          await reloadAfterSave(() => loadData());
          renderList({ repaint: true, motion: true });
          closeModal({ force: true, context: dialog });
        } catch (err) {
          if (imported > 0) {
            showToast(`${t('birthdays.importSuccess', { count: imported })} ${errorSentence(err)}`, 'warning');
            await reloadAfterSave(() => loadData());
            renderList({ repaint: true });
            refocusAfterRender();
          } else {
            showToast(errorSentence(err), 'danger');
          }
        } finally {
          submitting = false;
          refresh();
          // The button was disabled during the request, which drops keyboard
          // focus. Hand it back for the retry while this dialog is still open,
          // unless the user has moved focus elsewhere in the meantime.
          const active = document.activeElement;
          if (dialog.isOpen() && (!active || active === document.body || active === submitBtn)) {
            submitBtn.focus();
          }
        }
      });
    },
  });
}
