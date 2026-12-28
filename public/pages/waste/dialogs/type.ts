/**
 * The waste type dialog with its icon picker.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { btnLoading, reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { colorPickerHtml, setColorPickerValue, wireColorPicker } from '/utils/color-picker.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { TYPE_PRESETS, WASTE_TYPE_COLORS } from '../constants.ts';
import { deleteOrAlreadyGone, reportError } from '../data.ts';
import { reloadAndRender } from '../page-mode.ts';
import type { WasteType } from '../types.ts';
import { dialogBody } from '../common.ts';

// -------------------------------------------------------------------------
// Type modal
// -------------------------------------------------------------------------

function iconButtonHtml(icon: string | null | undefined): Markup {
  return html`<button type="button" class="btn btn--secondary waste-icon-picker" data-action="pick-type-icon"><i data-lucide=${icon || 'image-off'} aria-hidden="true"></i><span>${t('schedule.chooseIcon')}</span></button><input type="hidden" name="icon" ${fieldDefault(String(icon ?? ''))}>`;
}

/** Swaps only the leading <i data-lucide> node, same pattern as schedule.js's setShiftIconButtonIcon(). */
function setTypeIconButtonIcon(button: HTMLElement, iconName: string | null | undefined) {
  button.querySelectorAll('i[data-lucide], svg.lucide').forEach((el) => el.remove());
  draw(button, html`<i data-lucide=${iconName || 'image-off'} aria-hidden="true"></i>`, 'afterbegin');
  window.lucide?.createIcons({ el: button });
}

/**
 * Was ohne Suchbegriff im Symbolraster steht, wenn es um eine ABFALLART geht.
 *
 * Die allgemeine Reihe des Dialogs (components/icon-picker.ts, SUGGESTIONS)
 * stammt vom ersten Aufrufer, den Schnellzugriffen, und zeigt Symbole fuer
 * selbstgehostete Dienste: Filmklappe, Fernseher, Kopfhoerer, Server. Wer hier
 * ein Symbol fuer „Biotonne" sucht, bekam davon keine einzige brauchbare
 * Kachel zu sehen und musste erst wissen, dass es ein Suchfeld gibt - und
 * darin auf ENGLISCH raten.
 *
 * Die Reihe folgt deshalb den ueblichen Tonnen in dieser Reihenfolge: Rest-,
 * Bio-, Papier-, Verpackungs- und Glasabfall, dann Elektro-, Sonder-, Sperr-
 * und Gartenabfall. Gesucht wird weiterhin im ganzen Lucide-Vorrat; das hier
 * ist nur die Starthilfe.
 *
 * Jeder Name ist gegen den gemessenen Vorrat geprueft - ein unbekannter faellt
 * im Dialog stillschweigend weg (searchIcons filtert gegen `iconNames()`) und
 * hinterliesse eine Luecke, die niemand als Tippfehler erkennt.
 *
 * ACHTUNG BEI ZIFFERN AM ENDE: die Schreibweise heisst hier `trash2`, NICHT
 * `trash-2`. `iconNames()` bildet die Namen aus Lucides PascalCase-Schluesseln
 * (utils/lucide-icons.ts, kebab()), und dessen Trennregel setzt nur zwischen
 * Buchstaben einen Bindestrich - aus `Trash2` wird `trash2`. Mit `trash-2`
 * blieben genau zwei der vierzig Kacheln unsichtbar (gemessen: 38 statt 40).
 * Fuer `data-lucide=` sind beide Schreibweisen gleichwertig, deshalb faellt
 * der Unterschied nur hier auf.
 */
const TYPE_ICON_SUGGESTIONS = [
  'trash2', 'trash', 'container', 'recycle', 'box',
  'leaf', 'sprout', 'apple', 'carrot', 'egg',
  'newspaper', 'archive', 'package', 'boxes', 'shopping-bag',
  'wine', 'glass-water', 'milk', 'beer', 'droplet',
  'battery', 'cpu', 'monitor', 'smartphone', 'lightbulb',
  'biohazard', 'flame', 'pill', 'paint-bucket', 'cigarette',
  'sofa', 'construction', 'hammer', 'truck', 'shirt',
  'tree-deciduous', 'trees', 'flower2', 'wheat', 'bone',
];

async function pickTypeIcon(button: HTMLElement) {
  const form = button.closest('form') || button.closest('.modal-panel');
  const hidden = form?.querySelector<HTMLInputElement>('input[name="icon"]');
  if (!hidden) return;
  const { openIconPicker } = await import('/components/icon-picker.ts');
  const chosen = await openIconPicker(hidden.value || null, { suggestions: TYPE_ICON_SUGGESTIONS, owner: button });
  if (chosen === undefined) return;
  hidden.value = chosen ?? '';
  setTypeIconButtonIcon(button, chosen);
}

export function openTypeModal(type: WasteType | null = null) {
  const isEdit = !!type;
  const presetOptions = TYPE_PRESETS.map((p) => html`<option value="${p.key}">${t(`waste.preset${p.key.charAt(0).toUpperCase()}${p.key.slice(1)}`)}</option>`);
  // Die Vorgabe fuer eine NEUE Abfallart ist jetzt ein Mitglied der Palette
  // (vorher `#22C55E`, das in keinem Raster auftauchte und den Dialog damit
  // ohne aktiven Swatch geoeffnet haette).
  const selColor = isEdit ? (type.color || WASTE_TYPE_COLORS[0]) : WASTE_TYPE_COLORS[2];

  const content = html`
    ${isEdit ? '' : html`
    <div class="form-group">
      <label class="form-label" for="wtm-preset">${t('waste.typePresetLabel')}</label>
      <select class="form-input" id="wtm-preset">
        <option value="">${t('waste.presetNone')}</option>
        ${presetOptions}
      </select>
    </div>`}
    <div class="form-group">
      <label class="form-label" for="wtm-name">${t('waste.typeNameLabel')}${foreign(REQUIRED_MARK)}</label>
      <input type="text" class="form-input" id="wtm-name" maxlength="100" ${fieldDefault(isEdit ? type!.name : '')} required>
    </div>
    <div class="form-group">
      <label class="form-label">${t('waste.typeIconLabel')}</label>
      <div id="wtm-icon-wrap">${iconButtonHtml(isEdit ? type!.icon : 'trash-2')}</div>
    </div>
    <div class="form-group">
      <span class="form-label" id="wtm-color-label">${t('waste.typeColorLabel')}</span>
      ${foreign(colorPickerHtml({ id: 'wtm-color', value: selColor, labelledBy: 'wtm-color-label' }))}
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      ${isEdit ? html`
      <div class="modal-panel__footer-group modal-panel__footer-group--tight">
          <button type="button" class="btn btn--danger-outline" id="wtm-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>
          <button type="button" class="btn btn--secondary btn--icon" id="wtm-archive" aria-label="${type!.archived ? t('waste.restoreAction') : t('waste.archiveAction')}"><i data-lucide="${type!.archived ? 'archive-restore' : 'archive'}" class="icon-md" aria-hidden="true"></i></button>
      </div>` : ''}
      <div class="modal-panel__footer-group">
        <button type="button" class="btn btn--secondary" id="wtm-cancel">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="wtm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('waste.editType') : t('waste.newType'),
    initialFocus: dialogInitialFocus(isEdit),
    mount: dialogBody(content),
    // 520 statt 400: Loeschen, Archivieren, Abbrechen und Speichern brauchen
    // 395px, das 400er-Blatt hat innen 366 - der Fuss brach in zwei Zeilen.
    size: 'md',
    onSave(panel: HTMLElement) {
      panel.querySelector('#wtm-cancel')!.addEventListener('click', () => closeModal());
      panel.querySelector('[data-action="pick-type-icon"]')!.addEventListener('click', (e) => pickTypeIcon(e.currentTarget as HTMLElement));

      // Die Farbe ist der geteilte Waehler (utils/color-picker.ts, Critique
      // R24 E6) - Familientoene, "Eigene" dahinter, eine Bestandsfarbe
      // ausserhalb der Reihe bleibt als eigener Swatch gewaehlt.
      wireColorPicker(panel);

      panel.querySelector('#wtm-preset')?.addEventListener('change', (e) => {
        const preset = TYPE_PRESETS.find((p) => p.key === (e.target as HTMLSelectElement).value);
        if (!preset) return;
        panel.querySelector<HTMLInputElement>('#wtm-name')!.value = t(`waste.preset${preset.key.charAt(0).toUpperCase()}${preset.key.slice(1)}`);
        // Die Preset-Farbe steht garantiert im Raster (die ersten sechs
        // Eintraege von WASTE_TYPE_COLORS SIND die Preset-Farben), also
        // markiert die Vorlage jetzt einen Swatch, statt ein Eingabefeld zu
        // fuellen. Das Raster bleibt danach frei bedienbar - eine Vorlage ist
        // ein Startpunkt, keine Festlegung.
        setColorPickerValue(panel.querySelector('[data-color-picker]')!, preset.color);
        const hidden = panel.querySelector<HTMLInputElement>('input[name="icon"]')!;
        hidden.value = preset.icon;
        setTypeIconButtonIcon(panel.querySelector<HTMLElement>('[data-action="pick-type-icon"]')!, preset.icon);
      });

      panel.querySelector('#wtm-archive')?.addEventListener('click', async () => {
        const modalContext = captureModalContext();
        try {
          await api.put(`/waste/types/${type!.id}`, { archived: !type!.archived });
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadAndRender());
          refocusAfterRender();
          showToast(t(type!.archived ? 'waste.typeRestoredNamed' : 'waste.typeArchivedNamed', { name: type!.name }), 'success');
        } catch (err) {
          reportError(err);
        }
      });

      panel.querySelector('#wtm-delete')?.addEventListener('click', async () => {
        const modalContext = captureModalContext();
        const ok = await confirmOverModal(t('waste.typeDeleteConfirm'), { danger: true, confirmLabel: t('common.delete'), detail: t('waste.typeDeleteConfirmDetail') });
        if (!ok) return;
        try {
          await deleteOrAlreadyGone(`/waste/types/${type!.id}`, 'waste_type_not_found');
          closeModal({ force: true, context: modalContext });
          await reloadAndRender();
          refocusAfterRender();
          showToast(t('common.deletedNamed', { name: type!.name }), 'success');
        } catch (err) {
          reportError(err);
        }
      });

      panel.querySelector('#wtm-save')!.addEventListener('click', async () => {
        const nameField = panel.querySelector<HTMLInputElement>('#wtm-name')!;
        const name = nameField.value.trim();
        if (reportFieldErrors([!name && [nameField, t('common.nameRequired')]])) return;
        const body = {
          name,
          icon: panel.querySelector<HTMLInputElement>('input[name="icon"]')!.value || 'trash-2',
          // Der Rueckfall greift nur bei leerem Wertfeld - dann gilt der
          // Stand, mit dem der Dialog geoeffnet wurde, nicht etwa eine leere Farbe.
          color: panel.querySelector<HTMLInputElement>('#wtm-color')?.value || selColor,
        };
        const stopLoading = btnLoading(panel.querySelector<HTMLButtonElement>('#wtm-save')!);
        const modalContext = captureModalContext();
        try {
          if (isEdit) await api.put(`/waste/types/${type.id}`, body);
          else await api.post('/waste/types', body);
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadAndRender());
          refocusAfterRender();
          showToast(t(isEdit ? 'common.savedNamed' : 'common.createdNamed', { name: body.name }), 'success');
        } catch (err) {
          stopLoading();
          reportError(err);
        }
      });
    },
  });
}
