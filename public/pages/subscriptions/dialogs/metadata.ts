/**
 * The dialog to manage categories and payment methods.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { closeModal, confirmOverModal, openModal, beginModalOpen } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import { isImeComposing } from '/utils/tactile.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { isAlreadyDeleted } from '/utils/friendly-error.ts';
import { colorPickerHtml, setColorPickerValue, wireColorPicker } from '/utils/color-picker.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, subsState, pageOwner, isCurrentOwner } from '../state.ts';
import { SUBSCRIPTION_COLOR_DEFAULT, categoryLabel, dialogBody, paymentMethodLabel, readOnly } from '../common.ts';
import { reload } from '../data.ts';
import { errorText, resetGoneFilter } from '../errors.ts';
import { subscriptionColorOptions } from './fields.ts';
import { metaSortables, metadataRows, moveMetaRow, persistMetaOrder, restoreMetaFocus, saveMetadata } from './metadata-rows.ts';

export function openMetadataModal() {
  if (readOnly()) return;
  const content = html`
    <div class="subscriptions-metadata">
      <section>
        <h3>${t('subscriptions.categoriesTitle')}</h3>
        <ul id="subscription-category-list">${metadataRows(state.meta.categories, 'categories')}</ul>
        <div class="subscriptions-metadata-add">
          <input class="form-input" id="subscription-new-category" placeholder="${t('subscriptions.newCategoryPlaceholder')}">
          <button class="btn btn--primary" id="subscription-add-category">${t('common.add')}</button>
          ${foreign(colorPickerHtml({ id: 'subscription-new-category-color', value: SUBSCRIPTION_COLOR_DEFAULT, label: t('subscriptions.brandColorLabel'), options: subscriptionColorOptions(), className: 'subscriptions-metadata-add__color' }))}
        </div>
      </section>
      <section>
        <h3>${t('subscriptions.paymentMethodsTitle')}</h3>
        <ul id="subscription-method-list">${metadataRows(state.meta.payment_methods, 'methods')}</ul>
        <div class="subscriptions-metadata-add">
          <input class="form-input" id="subscription-new-method" placeholder="${t('subscriptions.newPaymentMethodPlaceholder')}">
          <button class="btn btn--primary" id="subscription-add-method">${t('common.add')}</button>
        </div>
      </section>
      <div class="modal-panel__footer subscriptions-modal-footer">
        <button class="btn btn--primary" id="subscriptions-metadata-close">${t('common.close')}</button>
      </div>
    </div>
  `;
  openModal({
    title: t('subscriptions.manageMetadata'),
    mount: dialogBody(content),
    size: 'xl',
    onClose: () => metaSortables.clear(),
    onSave(panel: HTMLElement) {
      wireColorPicker(panel);
      panel.querySelector<HTMLButtonElement>('#subscriptions-metadata-close')!.addEventListener('click', closeModal as () => void);
      panel.querySelector<HTMLButtonElement>('#subscription-add-category')!.addEventListener('click', async () => {
        if (readOnly()) return;
        const name = panel.querySelector<HTMLInputElement>('#subscription-new-category')!.value.trim();
        if (!name) return;
        // Bis #1909 ohne catch: eine vergebene Kategorie lief als unbehandelte
        // Ablehnung bis in den Router und zeigte dort den Text des Servers.
        await saveMetadata(() => api.post('/budget/subscriptions/categories', {
          name,
          color: panel.querySelector<HTMLInputElement>('#subscription-new-category-color')!.value,
        }));
      });
      panel.querySelector<HTMLButtonElement>('#subscription-add-method')!.addEventListener('click', async () => {
        if (readOnly()) return;
        const name = panel.querySelector<HTMLInputElement>('#subscription-new-method')!.value.trim();
        if (!name) return;
        await saveMetadata(() => api.post('/budget/subscriptions/payment-methods', { name }));
      });
      // Die Mehr-Menues der Zeilen (#2152): Lage, Schliessen nach der Wahl, Pfeiltasten.
      installPopoverMenus(panel);
      // Auf/Ab im Menue: am Listenrand ist der Eintrag gesperrt (`disabled`).
      panel.querySelectorAll<HTMLButtonElement>('[data-move]').forEach((button) => {
        button.addEventListener('click', () => {
          if (readOnly() || button.disabled) return;
          moveMetaRow(button.closest('li'), Number(button.dataset.move), 'more');
        });
      });
      // Der Griff: Pfeiltasten bei Fokus (wie im Einkauf) und Ziehen.
      panel.querySelectorAll<HTMLButtonElement>('[data-meta-handle]').forEach((handle) => {
        handle.addEventListener('keydown', (event: KeyboardEvent) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          if (readOnly()) return;
          moveMetaRow(handle.closest('li'), event.key === 'ArrowUp' ? -1 : 1, 'handle');
        });
      });
      // Jeder Aufbau gibt die Instanzen des vorigen frei (Codex an #2177).
      metaSortables.clear();
      for (const list of panel.querySelectorAll<HTMLUListElement>('#subscription-category-list, #subscription-method-list')) {
        if (list.children.length < 2) continue;
        metaSortables.add(list, {
          handle: '[data-meta-handle]',
          onEnd: (evt: { oldIndex: number; newIndex: number }) => {
            if (readOnly() || evt.oldIndex === evt.newIndex) return;
            persistMetaOrder(list, [...list.querySelectorAll<HTMLLIElement>(':scope > li')].map((li) => Number(li.dataset.id)));
          },
        }).catch(() => { /* ohne SortableJS bleiben Pfeiltasten und Menue */ });
      }
      restoreMetaFocus(panel);

      // Inline-Bearbeitung: die vorgerenderte Edit-Zeile ein-/ausblenden.
      panel.querySelectorAll<HTMLButtonElement>('[data-act="edit"]').forEach((button) => {
        button.addEventListener('click', () => {
          const li = button.closest('li')!;
          li.querySelector<HTMLElement>('.subscriptions-metadata-row__view')!.hidden = true;
          const editRow = li.querySelector<HTMLElement>('.subscriptions-metadata-row__edit')!;
          editRow.hidden = false;
          editRow.querySelector<HTMLInputElement>('.subscriptions-metadata-edit-name')!.focus();
        });
      });
      panel.querySelectorAll<HTMLButtonElement>('[data-act="cancel"]').forEach((button) => {
        button.addEventListener('click', () => {
          const li = button.closest('li')!;
          const editRow = li.querySelector<HTMLElement>('.subscriptions-metadata-row__edit')!;
          const nameInput = editRow.querySelector<HTMLInputElement>('.subscriptions-metadata-edit-name')!;
          nameInput.value = nameInput.defaultValue;
          const colorInput = editRow.querySelector<HTMLInputElement>('.subscriptions-metadata-edit-color');
          if (colorInput) setColorPickerValue(colorInput, colorInput.defaultValue);
          editRow.hidden = true;
          li.querySelector<HTMLElement>('.subscriptions-metadata-row__view')!.hidden = false;
          // Fokus zurück, statt ins Leere (der Cancel-Button wird gerade
          // versteckt): an den Mehr-Knopf der Zeile, aus dem "Bearbeiten" kam,
          // sonst an den Namen, der es ebenso oeffnet.
          (li.querySelector<HTMLElement>('.row-action--more') ?? li.querySelector<HTMLElement>('[data-act="edit"]'))!.focus();
        });
      });
      // Tastatur im Inline-Edit: Enter speichert, Escape bricht ab. stopPropagation
      // hält den globalen Modal-Handler (modal.js) davon ab, den ersten .btn--primary
      // im Panel zu klicken bzw. das ganze Modal via Escape zu schließen.
      panel.querySelectorAll<HTMLInputElement>('.subscriptions-metadata-row__edit input').forEach((input) => {
        input.addEventListener('keydown', (event: KeyboardEvent) => {
          if (isImeComposing(event)) return;
          if (event.key !== 'Enter' && event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          const act = event.key === 'Enter' ? 'save' : 'cancel';
          input.closest('li')!.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!.click();
        });
      });
      panel.querySelectorAll<HTMLButtonElement>('[data-act="save"]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (readOnly()) return;
          const li = button.closest('li')!;
          const id = Number(li.dataset.id);
          const editRow = li.querySelector<HTMLElement>('.subscriptions-metadata-row__edit')!;
          const nameInput = editRow.querySelector<HTMLInputElement>('.subscriptions-metadata-edit-name')!;
          const typed = nameInput.value.trim();
          if (!typed) { nameInput.focus(); return; }
          // Das Feld zeigt bei Default-Kategorien den lokalisierten Namen ("Bildung").
          // Bleibt er unverändert (z. B. nur Farbe geändert), den gespeicherten Kanon-
          // Namen ("Education") behalten, damit die Lokalisierung nicht verloren geht.
          const name = nameInput.value === nameInput.defaultValue
            ? (nameInput.dataset.originalName ?? typed)
            : typed;
          const colorInput = editRow.querySelector<HTMLInputElement>('.subscriptions-metadata-edit-color');
          const isCat = li.dataset.kind === 'categories';
          subsState.metaFocus = { kind: li.dataset.kind!, id, target: 'more', index: [...li.parentElement!.children].indexOf(li) };
          const saved = await saveMetadata(() => (isCat
            ? api.put(`/budget/subscriptions/categories/${id}`, { name, color: colorInput!.value })
            : api.put(`/budget/subscriptions/payment-methods/${id}`, { name })), id);
          if (saved) showToast(t('subscriptions.metaSavedToast'), 'success');
        });
      });
      panel.querySelectorAll<HTMLButtonElement>('[data-act="delete"]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (readOnly()) return;
          const li = button.closest('li')!;
          const id = Number(li.dataset.id);
          const isCat = li.dataset.kind === 'categories';
          const item = state.meta[isCat ? 'categories' : 'payment_methods'].find((row) => row.id === id);
          const inUse = item?.usage_count || 0;
          const name = item ? (isCat ? categoryLabel(item) : paymentMethodLabel(item)) : '';
          // confirmOverModal parkt das Verwalten-Modal, statt es zu ersetzen:
          // „Abbrechen" gibt es mitsamt Scrollposition und Fokus zurück. Nur
          // nach echtem Löschen wird es neu aufgebaut - die Liste hat sich
          // geändert.
          // Der Folgentext haengt nicht daran, ob gerade ein Abo zugeordnet ist:
          // bei einer Kategorie faellt die verknuepfte Budget-Unterkategorie in
          // jedem Fall mit (routes/subscriptions.js). Frueher stand `detail` bei
          // usage_count 0 auf null - dann nannte der Dialog gar keine Folge.
          const warnung = inUse ? `${t('subscriptions.metaInUseWarning', { count: inUse })} ` : '';
          const confirmed = await confirmOverModal(
            t(isCat ? 'subscriptions.deleteCategoryConfirm' : 'subscriptions.deletePaymentMethodConfirm', { name }),
            {
              danger: true,
              detail: isCat
                ? `${warnung}${t('subscriptions.deleteCategoryConfirmDetail')}`
                : `${warnung}${t('subscriptions.deletePaymentMethodConfirmDetail')}`,
            },
          );
          if (!confirmed) return;
          // Nach dem Neuaufbau an den Mehr-Knopf der Zeile, die jetzt an
          // ihrem Platz steht (#2152).
          subsState.metaFocus = { kind: li.dataset.kind!, id, target: 'more', index: [...li.parentElement!.children].indexOf(li) };
          const owner = pageOwner();
          // Die Verwaltung ist jetzt zu. Was der Nutzer waehrend des Loeschens
          // und Ladens oeffnet, gehoert ihm: openMetadataModal() schloesse es
          // ebenso wie ein closeModal() ohne Kontext (#1997).
          const afterConfirm = beginModalOpen();
          try {
            await api.delete(`/budget/subscriptions/${isCat ? 'categories' : 'payment-methods'}/${id}`);
          } catch (err) {
            // Schon geloescht ist ein Erfolg (#1909): Kategorien und
            // Zahlungsarten haben keine Sichtbarkeit, die 404 heisst nur das.
            if (!isAlreadyDeleted(err, isCat ? 'subscriptions_category_not_found' : 'subscriptions_payment_method_not_found')) {
              showToast(errorText(err), 'danger');
              if (isCurrentOwner(owner) && !afterConfirm.aborted) openMetadataModal();
              return;
            }
          }
          if (!isCurrentOwner(owner)) return;
          // Ein Filter auf die geloeschte geht vor dem Laden auf "alle".
          resetGoneFilter(isCat ? 'subscriptions_category_not_found' : 'subscriptions_payment_method_not_found', id);
          if (!await reload(undefined, { owner })) return;
          showToast(t('subscriptions.metaDeletedToast'), 'success');
          if (afterConfirm.aborted) return;
          refocusAfterRender();
          openMetadataModal();
        });
      });
    },
  });
}
