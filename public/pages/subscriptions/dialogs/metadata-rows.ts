/**
 * The rows of the manage dialog for categories and payment methods: saving, order and focus.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { closeModal, captureModalContext, beginModalOpen } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { sortableSet, restoreOrder } from '/utils/sortable.ts';
import { colorPickerHtml } from '/utils/color-picker.ts';
import { state, subsState, subsHooks, pageOwner } from '../state.ts';
import { categoryLabel, paymentMethodLabel, readOnly } from '../common.ts';
import { reload } from '../data.ts';
import { reportError } from '../errors.ts';
import type { MetaItem } from '../types.ts';
import { subscriptionColorOptions } from './fields.ts';

export function metadataRows(items: MetaItem[], kind: string) {
  const isCat = kind === 'categories';
  const editLabel = isCat ? t('subscriptions.editCategory') : t('subscriptions.editPaymentMethod');
  return items.map((item, index) => {
    // Die Zeilenaktionen nennen, WORAN sie wirken: vier Knoepfe je Zeile, die
    // alle nur „Nach oben" oder „Kategorie loeschen" hiessen, waren fuer einen
    // Screenreader in jeder Zeile dieselben (Komponenten-Kanon, DESIGN.md).
    const name = isCat ? categoryLabel(item) : paymentMethodLabel(item);
    const named = (catKey: string, methodKey: string) => t(isCat ? catKey : methodKey, { name });
    // D10 ZEILEN-ENDZONE (#2152): [Mehr-Knopf][Griff]. Bis dahin standen hier
    // vier Icons nebeneinander - Auf, Ab, Stift und ein dauerhaft roter
    // Papierkorb - und schoben den Namen mobil in eine zweite Zeile. Der Name
    // oeffnet die Bearbeitung, das Menue fuehrt Bearbeiten, die zwei Schritte
    // fuer Schalter und Screenreader ohne Pfeiltasten und das Loeschen; der
    // Griff zieht und nimmt am Fokus die Pfeiltasten.
    const editLabelNamed = named('subscriptions.editCategoryNamed', 'subscriptions.editPaymentMethodNamed');
    const sortable = items.length > 1;
    const handleLabel = `${t('shopping.reorderHandle', { name })}, ${t('shopping.reorderPosition', { index: index + 1, total: items.length })}`;
    return html`
    <li data-id="${item.id}" data-kind="${kind}">
      <div class="subscriptions-metadata-row__view">
        ${isCat ? html`<i style="background:${item.color}"></i>` : html`<i data-lucide="credit-card" aria-hidden="true"></i>`}
        <button type="button" class="subscriptions-metadata-row__name" data-act="edit" title="${editLabelNamed}">${name}</button>
        <div class="row-actions subscriptions-metadata-row__actions">
          ${foreign(rowMenuHtml({
    id: `subscriptions-meta-menu-${kind}-${item.id}`,
    label: t('common.moreActionsNamed', { name }),
    items: [
      { action: 'meta-edit', icon: 'pencil', label: editLabelNamed, attrs: { 'data-act': 'edit' } },
      sortable && { action: 'meta-up', icon: 'chevron-up', label: t('subscriptions.moveUpNamed', { name }), disabled: index === 0, attrs: { 'data-move': '-1' } },
      sortable && { action: 'meta-down', icon: 'chevron-down', label: t('subscriptions.moveDownNamed', { name }), disabled: index === items.length - 1, attrs: { 'data-move': '1' } },
      { action: 'meta-delete', icon: 'trash-2', danger: true, label: named('subscriptions.deleteCategoryNamed', 'subscriptions.deletePaymentMethodNamed'), attrs: { 'data-act': 'delete' } },
    ],
  }))}
          ${sortable ? html`<button type="button" class="row-action list-row__drag subscriptions-metadata-row__handle" data-meta-handle
                  aria-label="${handleLabel}"
                  title="${t('shopping.reorderHandleHint')}">
            <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
          </button>` : nothing}
        </div>
      </div>
      <div class="subscriptions-metadata-row__edit" hidden>
        <input class="form-input subscriptions-metadata-edit-name" ${fieldDefault(isCat ? categoryLabel(item) : paymentMethodLabel(item))} data-original-name="${item.name ?? ''}" maxlength="100" aria-label="${editLabel}">
        ${isCat ? foreign(colorPickerHtml({ value: item.color!, label: t('subscriptions.brandColorLabel'), options: subscriptionColorOptions(), inputClass: 'subscriptions-metadata-edit-color', className: 'subscriptions-metadata-row__color' })) : nothing}
        <div class="subscriptions-metadata-row__actions">
          <button class="btn btn--icon" data-act="save" aria-label="${t('common.save')}">
            <i data-lucide="check" aria-hidden="true"></i>
          </button>
          <button class="btn btn--icon" data-act="cancel" aria-label="${t('common.cancel')}">
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    </li>
  `;
  });
}

/**
 * Eine Schreibhandlung im Verwalten-Dialog: nach dem Erfolg schliessen, neu
 * laden und den Dialog mit dem frischen Stand neu aufbauen. Scheitert sie,
 * sagt der Toast den Satz der App; "gibt es nicht mehr" baut den Dialog
 * ebenfalls frisch auf, eine vergebene Bezeichnung laesst ihn mit der Eingabe
 * stehen.
 *
 * @returns {Promise<boolean>} ob der Server die Handlung angenommen hat
 */
export async function saveMetadata(write: () => Promise<unknown>, goneId: number | null = null) {
  const dialog = captureModalContext();
  const owner = pageOwner();
  try {
    await write();
  } catch (err) {
    reportError(err, { owner, dialog, goneId, reopen: subsHooks.openMetadataModal });
    return false;
  }
  // Nur DIESEN Dialog schliessen, und nur ihn neu aufbauen: hat der Nutzer
  // inzwischen einen anderen geoeffnet, schloesse openMetadataModal() ihn
  // ebenso wie ein closeModal() ohne Kontext (#1997).
  const own = dialog.isOpen();
  await closeModal({ force: true, context: dialog });
  // Auch das Laden danach braucht Zeit: was der Nutzer IN DIESER Zeit oeffnet,
  // gehoert ebenso ihm. Der Wunsch, neu aufzubauen, faellt, sobald inzwischen
  // ein anderer Dialog den Slot hat oder die Seite wechselte.
  const reopen = beginModalOpen();
  if (await reload(undefined, { owner }) && own && !reopen.aborted) {
    refocusAfterRender();
    subsHooks.openMetadataModal();
  }
  return true;
}

/** Die Sortable-Instanzen des Verwalten-Dialogs: frei beim Neuaufbau und beim Schliessen. */
export const metaSortables = sortableSet();

export function restoreMetaFocus(panel: HTMLElement) {
  const intent = subsState.metaFocus;
  subsState.metaFocus = null;
  if (!intent) return;
  const list = panel.querySelector<HTMLElement>(intent.kind === 'categories' ? '#subscription-category-list' : '#subscription-method-list');
  const rows = [...(list?.querySelectorAll<HTMLLIElement>(':scope > li') ?? [])];
  const row = rows.find((li) => Number(li.dataset.id) === intent.id)
    ?? rows[Math.min(intent.index ?? 0, rows.length - 1)];
  if (!row) return;
  const handle = intent.target === 'handle' ? row.querySelector<HTMLElement>('[data-meta-handle]') : null;
  (handle ?? row.querySelector<HTMLElement>('.row-action--more') ?? row.querySelector<HTMLElement>('[data-act="edit"]'))?.focus();
}

/**
 * Die Zuege, die gerade speichern, JE LISTE (`categories` / `payment_methods`
 * -> `{ ids }`). Je Liste, nicht fuer den Dialog (Codex an #2177): ein
 * geteilter Merker nahm einen Zug der Zahlungsarten mit der Folge der
 * Kategorien zurueck.
 */
const metaOrderRuns = new Map<string, { ids: number[] }>();

const metaKeyOf = (list: HTMLElement) => (list.id.includes('category') ? 'categories' : 'payment_methods');

/** Neue Reihenfolge einer Liste speichern - Pfeiltaste, Menue und Drag-Ende teilen diesen Weg. */
export async function persistMetaOrder(list: HTMLElement, ids: number[]) {
  // Der Riegel am Schreibweg selbst: Pfeiltaste, Menue und Drag-Ende kommen
  // alle hier vorbei (Nur-lesen-Regel, test:budget-readonly-ui).
  if (readOnly()) return null;
  const key = metaKeyOf(list);
  // EIN ZUG ZUR ZEIT JE LISTE (Codex an #2177): waehrend einer speichert,
  // entfaellt der naechste derselben Liste. Ein gezogener Zug wird
  // zurueckgenommen - die Liste zeigt dann wieder, was gerade gespeichert wird.
  const running = metaOrderRuns.get(key);
  if (running) {
    restoreOrder(list, running.ids, (li) => li.dataset.id!);
    return null;
  }
  metaOrderRuns.set(key, { ids });
  let saved;
  try {
    saved = await saveMetadata(() => api.put('/budget/subscriptions/meta/order', { [key]: ids }));
  } finally {
    metaOrderRuns.delete(key);
  }
  if (!saved) {
    // GESCHEITERT, OHNE DASS DER DIALOG NEU AUFGEHT (Codex an #2177): das
    // Ziehen hat die Zeile schon umgehaengt. Zurueck auf den gespeicherten
    // Stand, sonst stuenden Reihenfolge, Griff-Positionen und gesperrtes
    // Auf/Ab falsch da. Der Fokuswunsch des Schritts verfaellt mit ihm.
    restoreOrder(list, state.meta[key].map((row) => row.id), (li) => li.dataset.id!);
    subsState.metaFocus = null;
  }
  return saved;
}

export function moveMetaRow(row: HTMLLIElement | null, delta: number, target: 'handle' | 'more') {
  const list = row?.closest('ul');
  if (!list) return null;
  const rows = [...list.querySelectorAll<HTMLLIElement>(':scope > li')];
  const index = rows.indexOf(row!);
  const next = index + delta;
  if (index < 0 || next < 0 || next >= rows.length) return null;
  if (metaOrderRuns.has(metaKeyOf(list))) return null;
  [rows[index], rows[next]] = [rows[next], rows[index]];
  subsState.metaFocus = { kind: row!.dataset.kind!, id: Number(row!.dataset.id), target, index: next };
  return persistMetaOrder(list, rows.map((li) => Number(li.dataset.id)));
}
