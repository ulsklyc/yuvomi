/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { scheduleUndoableDelete } from '/utils/ux.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { formSwitchRowHtml } from '/settings/components.js';
import { openModal, closeModal, captureModalContext, captureOpenContext, isModalContextCurrent } from '/components/modal.js';
import { refreshKitchenBadges } from '/utils/kitchen-tabs.js';
import { mayTransferShoppingToPantry } from '/utils/kitchen-transfer.js';
import { PANTRY_UNITS } from '/shared/pantry-units.js';
import { state } from '../state.ts';
import { checkedOf } from '../sync.ts';
import { pantryUnitWords, pantryTransferPreset } from '../quantity.ts';
import { readOnly } from '../access.ts';
import { clearCheckedUndoable } from '../bulk.ts';
import { reportError } from '../errors.ts';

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
  const context = captureOpenContext();
  // Bestand UND Orte in einem Aufruf: die Vorbelegung braucht beides.
  let pantry: { items: any[]; locations: { id: number | string; name: string }[] };
  try {
    const res = await api.get('/pantry');
    pantry = { items: res.data ?? [], locations: res.locations ?? [] };
  } catch (err) {
    reportError(err, container);
    return;
  }

  const { locationLabel } = await import('/utils/pantry-locations.js');
  if (!isModalContextCurrent(context)) return;

  const { locations } = pantry;
  const fallbackLocationId = locations.length ? String(locations[0].id) : '';
  const unitWords = pantryUnitWords(PANTRY_UNITS);

  const unitOptions = (selected: string) => PANTRY_UNITS
    .map((u) => `<option value="${esc(u)}" ${u === selected ? 'selected' : ''}>${esc(t(`pantry.units.${u}`))}</option>`)
    .join('');
  const locationOptions = (selected: string | number | null) => [
    `<option value="" ${selected === '' ? 'selected' : ''}>${esc(t('pantry.unlocated'))}</option>`,
    ...locations.map((loc) => `<option value="${loc.id}" ${String(loc.id) === selected ? 'selected' : ''}>${esc(locationLabel(loc.name))}</option>`),
  ].join('');

  const rows = checked.map((item) => {
    const preset = pantryTransferPreset(item, pantry, unitWords, fallbackLocationId);
    return `
      <li class="pantry-transfer__row" data-id="${item.id}" data-preset="${preset.source}">
        <span class="pantry-transfer__name">${esc(item.name)}</span>
        <input class="form-input pantry-transfer__qty" type="number" min="0" step="any" inputmode="decimal"
               value="${preset.quantity}" aria-label="${esc(`${t('pantry.quantityLabel')}: ${item.name}`)}">
        <select class="form-input pantry-transfer__unit" aria-label="${esc(`${t('pantry.unitLabel')}: ${item.name}`)}">
          ${unitOptions(preset.unit)}
        </select>
        <select class="form-input pantry-transfer__loc" aria-label="${esc(`${t('pantry.locationLabel')}: ${item.name}`)}">
          ${locationOptions(preset.locationId)}
        </select>
      </li>`;
  }).join('');

  openModal({
    title: t('shopping.toPantryTitle'),
    size: 'lg',
    content: `
      <p class="pantry-transfer__intro">${esc(t('shopping.toPantryDescription', { count: checked.length }))}</p>
      <div class="form-group pantry-transfer__all">
        <label class="form-label" for="pantry-transfer-location">${esc(t('shopping.toPantryAllTo'))}</label>
        ${/* NICHTS VORGEWAEHLT (R24, Critique G3-Einkauf-P3-4): hier stand der
            * erste Ort („Vorratsschrank"), waehrend die Zeilen darunter je eigene
            * Orte trugen - das Feld wirkte gesetzt, war es aber nicht. Bis zur
            * Wahl steht ein Platzhalter; erst die Wahl gilt fuer alle Zeilen. */ ''}
        <select id="pantry-transfer-location" class="form-input">
          <option value="${PICK_PLACE}" disabled selected>${esc(t('shopping.toPantryAllToPlaceholder'))}</option>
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
      ${readOnly() ? '' : formSwitchRowHtml({ label: t('shopping.toPantryClearList'), checked: true, attrs: { id: 'pantry-transfer-clear' } })}
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn--primary" id="pantry-transfer-confirm">${esc(t('common.apply'))}</button>
      </div>`,
    onSave(panel) {
      // „Alle nach …" gilt fuer ALLE Zeilen, auch die vorbelegten: es ist die
      // ausdrueckliche Sammelwahl, und eine Zeile laesst sich danach einzeln
      // zuruecksetzen.
      panel.querySelector('#pantry-transfer-location')?.addEventListener('change', (e: Event) => {
        const value = (e.currentTarget as HTMLSelectElement).value;
        if (value === PICK_PLACE) return;
        for (const select of panel.querySelectorAll('.pantry-transfer__loc')) select.value = value;
      });

      panel.querySelector('#pantry-transfer-confirm').addEventListener('click', async (e: any) => {
        const btn = e.currentTarget;
        // Beim Absenden neu gefragt: die Rechte koennen sich geaendert haben,
        // waehrend der Dialog offen stand.
        const clearList = !readOnly() && Boolean(panel.querySelector('#pantry-transfer-clear')?.checked);
        const listId = state.activeListId;

        const items = [...panel.querySelectorAll('.pantry-transfer__row')].map((row) => ({
          shopping_item_id: Number(row.dataset.id),
          quantity: Number(row.querySelector('.pantry-transfer__qty').value) || 1,
          unit: row.querySelector('.pantry-transfer__unit').value,
          // A number, not the option's digit text (#2810); '' (no place) is null.
          location_id: Number(row.querySelector('.pantry-transfer__loc')?.value) || null,
        }));

        const modalContext = captureModalContext();
        btn.disabled = true;
        try {
          const res = await api.post('/pantry/import-shopping', { list_id: listId, items });
          const stored = (res.data?.added ?? 0) + (res.data?.merged ?? 0);
          const changes = res.data?.changes ?? [];

          closeModal({ force: true, context: modalContext });
          // Der Vorrats-Tab zeigt jetzt eine andere Zahl.
          refreshKitchenBadges();
          if (!stored) {
            window.yuvomi.showToast(t('shopping.toPantryNothing'), 'info');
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
          btn.disabled = false;
          reportError(err, container);
        }
      });
    },
  });
}

/**
 * Steht der Weg „In den Vorrat" auf dieser Seite? Der Vorrat muss eingeschaltet
 * sein und der Betrachter dort schreiben duerfen (#1265). Die Kapsel und der
 * Hinweis im Leerzustand fragen beide hier.
 */
export function pantryTransferOffered() {
  return !window.yuvomi?.isModuleDisabled?.('pantry') && mayTransferShoppingToPantry();
}
