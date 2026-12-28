/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { openModal, closeModal, captureModalContext, beginModalOpen } from '/components/modal/index.ts';
import { refreshKitchenBadges } from '/utils/kitchen-tabs.ts';
import { mayTransferShoppingToPantry } from '/utils/kitchen-transfer.ts';
import { PANTRY_UNITS } from '/shared/pantry-units.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';
import { checkedOf } from '../sync.ts';
import { pantryUnitWords, pantryTransferPreset } from '../quantity.ts';
import { readOnly } from '../access.ts';
import { clearCheckedUndoable } from '../bulk.ts';
import { reportError } from '../errors.ts';
import type { ShoppingItem } from '../types.ts';
import { openPantryTransferSteps } from './pantry-transfer-steps.ts';

/**
 * Übernahme-Dialog „Einkauf → Vorrat". Menge, Einheit und Lagerort je Zeile,
 * vorbelegt aus dem eigenen Bestand (`pantryTransferPreset`), dazu „Alle nach …"
 * im Kopf fuer den Einkauf, der in einen Beutel und an einen Ort geht.
 * Haltbarkeitsdaten bleiben hier bewusst außen vor - sie sind die Ausnahme,
 * nicht die Regel, und im Vorrat einen Tap entfernt.
 *
 * Zusammengefuehrt wird auf dem Server (routes/pantry.js, import-shopping): eine
 * Zeile wandert in die passende Charge, statt daneben eine zweite anzulegen.
 * Und der ganze Vorgang ist zuruecknehmbar - die Uebernahme war bis R23 der
 * einzige Kuechenweg, der ohne Rueckgaengig schrieb und dabei die Liste leerte.
 */
/** Wert des Platzhalters der Sammelwahl („Ort waehlen ...") - kein Ort. */
const PICK_PLACE = '__pick';

export async function openPantryTransfer(container: HTMLElement) {
  // Der Uebertrag schreibt in den VORRAT (Pfad-Guard `pantry`) - die Frage
  // gehoert dem fremden Modul, nicht dieser Seite (Regel 1).
  if (!mayTransferShoppingToPantry()) return;
  const checked = state.items.filter((i) => checkedOf(i));
  if (!checked.length) return;

  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const wish = beginModalOpen();
  // Bestand UND Orte in einem Aufruf: die Vorbelegung braucht beides.
  let pantry: { items: any[]; locations: { id: number | string; name: string }[] };
  try {
    const res = await api.get('/pantry');
    pantry = { items: res.data ?? [], locations: res.locations ?? [] };
  } catch (err) {
    reportError(err, container);
    return;
  }

  const { locationLabel } = await import('/utils/pantry-locations.ts');
  if (wish.aborted) return;

  const view = pantryTransferMarkup(checked, pantry, locationLabel);

  openModal({
    title: t('shopping.toPantryTitle'),
    size: 'lg',
    mount: (body: HTMLElement) => draw(body, view),
    onSave(panel) {
      // „Alle nach …" gilt fuer ALLE Zeilen, auch die vorbelegten: es ist die
      // ausdrueckliche Sammelwahl, und eine Zeile laesst sich danach einzeln
      // zuruecksetzen.
      panel.querySelector('#pantry-transfer-location')?.addEventListener('change', (e: Event) => {
        const value = (e.currentTarget as HTMLSelectElement).value;
        if (value === PICK_PLACE) return;
        for (const select of panel.querySelectorAll('.pantry-transfer__loc')) select.value = value;
      });

      panel.querySelector('#pantry-transfer-stepwise')?.addEventListener('click', () => {
        openPantryTransferSteps(checked, pantry, container, locationLabel);
      });

      panel.querySelector('#pantry-transfer-confirm').addEventListener('click', (e: any) =>
        transferToPantry(panel, e.currentTarget, container, pantry.locations, locationLabel));
    },
  });
}

type PantryStock = { items: any[]; locations: { id: number | string; name: string }[] };

/** Der Dialog: Kopf mit „Alle nach …", eine Zeile je abgehaktem Artikel, der Schalter zum Abraeumen. */
function pantryTransferMarkup(checked: ShoppingItem[], pantry: PantryStock, locationLabel: (name: string) => string): Markup {
  const { locations } = pantry;
  const fallbackLocationId = locations.length ? String(locations[0].id) : '';
  const unitWords = pantryUnitWords(PANTRY_UNITS);

  const unitOptions = (selected: string) => PANTRY_UNITS
    .map((u) => html`<option value="${u}" ?selected=${u === selected}>${t(`pantry.units.${u}`)}</option>`);
  const locationOptions = (selected: string | number | null) => [
    html`<option value="" ?selected=${selected === ''}>${t('pantry.unlocated')}</option>`,
    ...locations.map((loc) => html`<option value="${loc.id}" ?selected=${String(loc.id) === selected}>${locationLabel(loc.name)}</option>`),
  ];

  const rows = checked.map((item) => {
    const preset = pantryTransferPreset(item, pantry, unitWords, fallbackLocationId);
    return html`
      <li class="pantry-transfer__row" data-id="${item.id}" data-preset="${preset.source}">
        <span class="pantry-transfer__name">${item.name}</span>
        <input class="form-input pantry-transfer__qty" type="number" min="0" step="any" inputmode="decimal"
               ${fieldDefault(String(preset.quantity))} aria-label="${`${t('pantry.quantityLabel')}: ${item.name}`}">
        <select class="form-input pantry-transfer__unit" aria-label="${`${t('pantry.unitLabel')}: ${item.name}`}">
          ${unitOptions(preset.unit)}
        </select>
        <select class="form-input pantry-transfer__loc" aria-label="${`${t('pantry.locationLabel')}: ${item.name}`}">
          ${locationOptions(preset.locationId)}
        </select>
      </li>`;
  });

  // NICHTS VORGEWAEHLT (R24, Critique G3-Einkauf-P3-4): hier stand der
  // erste Ort („Vorratsschrank"), waehrend die Zeilen darunter je eigene
  // Orte trugen - das Feld wirkte gesetzt, war es aber nicht. Bis zur
  // Wahl steht ein Platzhalter; erst die Wahl gilt fuer alle Zeilen.
  return html`
      <div class="pantry-transfer__head">
        <p class="pantry-transfer__intro">${t('shopping.toPantryDescription', { count: checked.length })}</p>
        <button type="button" class="btn btn--secondary btn--sm pantry-transfer__mode-btn" id="pantry-transfer-stepwise">${t('shopping.toPantryStepMode')}</button>
      </div>
      <div class="form-group pantry-transfer__all">
        <label class="form-label" for="pantry-transfer-location">${t('shopping.toPantryAllTo')}</label>
        <select id="pantry-transfer-location" class="form-input">
          <option value="${PICK_PLACE}" disabled selected>${t('shopping.toPantryAllToPlaceholder')}</option>
          ${locationOptions(null)}
        </select>
      </div>
      <ul class="pantry-transfer__list">${rows}</ul>
      <!-- Der Schalter der Moduldialoge (formSwitchRowHtml, R23 D8). Das war die
           folgenreichste Checkbox des Moduls -
           sie loescht die eingekauften Artikel von der Liste, ist standardmaessig
           aktiv, und war als nackte System-Checkbox in System-Groesse die
           unauffaelligste (Critique 2026-07-30, P2). Der Default bleibt aktiv: wer
           eingekauft und eingeraeumt hat, will nicht doppelt kaufen. Seit R23
           steht das Abraeumen unter demselben Rueckgaengig wie die Uebernahme.
           Das Abraeumen ist ein DELETE im EINKAUF: ohne dessen Schreibrecht
           entfaellt der Schalter, sonst endete der Uebertrag danach im 403 (#1265). -->
      ${readOnly() ? nothing : foreign(formSwitchRowHtml({ label: t('shopping.toPantryClearList'), checked: true, attrs: { id: 'pantry-transfer-clear' } }))}
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="pantry-transfer-confirm">${t('common.apply')}</button>
      </div>`;
}

/** Das Absenden: die Zeilen in den Vorrat, dann die Meldung mit Rueckgaengig. */
async function transferToPantry(panel: HTMLElement, btn: any, container: HTMLElement,
  locations: PantryStock['locations'], locationLabel: (name: string) => string) {
  // Beim Absenden neu gefragt: die Rechte koennen sich geaendert haben,
  // waehrend der Dialog offen stand.
  const clearList = !readOnly() && Boolean(panel.querySelector<HTMLInputElement>('#pantry-transfer-clear')?.checked);
  const listId = state.activeListId;

  const items = [...panel.querySelectorAll<HTMLElement>('.pantry-transfer__row')].map((row) => ({
    shopping_item_id: Number(row.dataset.id),
    quantity: Number(row.querySelector<HTMLInputElement>('.pantry-transfer__qty')!.value) || 1,
    unit: row.querySelector<HTMLSelectElement>('.pantry-transfer__unit')!.value,
    // A number, not the option's digit text (#2810); '' (no place) is null.
    location_id: Number(row.querySelector<HTMLSelectElement>('.pantry-transfer__loc')?.value) || null,
  }));

  const modalContext = captureModalContext();
  // The step mode would book the same items a second time.
  const stepwise = panel.querySelector<HTMLButtonElement>('#pantry-transfer-stepwise')!;
  btn.disabled = stepwise.disabled = true;
  try {
    const res = await api.post('/pantry/import-shopping', { list_id: listId, items });
    const stored = (res.data?.added ?? 0) + (res.data?.merged ?? 0);
    const changes = res.data?.changes ?? [];

    closeModal({ force: true, context: modalContext });
    // Der Vorrats-Tab zeigt jetzt eine andere Zahl.
    refreshKitchenBadges();
    if (!stored) {
      showToast(t('shopping.toPantryNothing'), 'info');
      return;
    }
    // Der Toast nennt den Ort, wenn ALLES an einen ging - sonst den Vorrat.
    const places = new Set(items.map((i) => i.location_id ?? ''));
    const [onlyPlace] = places;
    const locationName = places.size === 1 && onlyPlace
      ? (locations.find((l) => String(l.id) === String(onlyPlace))?.name ?? '')
      : '';
    const message = locationName
      ? t('shopping.toPantryDoneAt', { count: stored, location: locationLabel(locationName) })
      : t('shopping.toPantryDone', { count: stored });

    // Die Ruecknahme zieht im Vorrat genau ab, was die Uebernahme
    // dazugelegt hat (POST /pantry/import-shopping/undo). Ohne Schreibrecht
    // im Einkauf oder ohne Haken raeumt sie nur den Vorrat zurueck.
    const undoPantry = async () => {
      if (!changes.length) return;
      try {
        await api.post('/pantry/import-shopping/undo', { changes });
        refreshKitchenBadges();
      } catch (err) {
        reportError(err, container);
      }
    };
    if (clearList) {
      clearCheckedUndoable(container, { message, onUndo: undoPantry });
    } else {
      scheduleUndoableDelete({ message, commit: async () => {}, restore: (err) => { if (!err) undoPantry(); } });
    }
  } catch (err) {
    btn.disabled = stepwise.disabled = false;
    reportError(err, container);
  }
}
