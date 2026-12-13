/**
 * Creating a type from a preset and moving a type card up or down.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { showToast } from '/utils/toast-show.js';
import { TYPE_PRESETS } from './constants.ts';
import { state } from './state.ts';
import { isUnscheduledType, presetLabel } from './common.ts';
import { reportError } from './data.ts';
import { reloadAndRender } from './page-mode.ts';

/** Legt eine Abfallart aus einer Vorlage an - derselbe POST wie der Dialog. */
export async function createPresetType(key: string, button: HTMLButtonElement | null) {
  const preset = TYPE_PRESETS.find((p) => p.key === key);
  if (!preset) return;
  if (button) button.disabled = true;
  try {
    await api.post('/waste/types', { name: presetLabel(preset), icon: preset.icon, color: preset.color });
    await reloadAfterSave(() => reloadAndRender());
    // "Restmuell angelegt." statt dreimal "Abfallart gespeichert" mit
    // Zaehler (Critique R24, G2-Quer-P2-2): jede Vorlage ist ein anderer Satz.
    showToast(t('common.createdNamed', { name: presetLabel(preset) }), 'success');
  } catch (err) {
    if (button) button.disabled = false;
    reportError(err);
  }
}

/**
 * Reorders by swapping sort_order with the adjacent type - no drag library
 * needed, and this is never the only path to reordering (up/down buttons are
 * themselves the keyboard-operable path, matching category-manager.js's
 * "drag is never the only way" convention).
 */
export async function moveType(id: number, direction: 'up' | 'down') {
  // NUR UNTER DEN KARTEN, DIE STEHEN (R24 S13). Seit die leeren Arten in EINER
  // Zeile "Ohne Termin" stehen (G2-Entsorgung-P3-2), tauschte eine Karte vor
  // einer leeren Art mit ihr - unsichtbar, die Liste stand danach wie vorher.
  const listed = state.types.filter((type) => !isUnscheduledType(type));
  const index = listed.findIndex((t2) => t2.id === id);
  const swapWith = direction === 'up' ? index - 1 : index + 1;
  if (index === -1 || swapWith < 0 || swapWith >= listed.length) return;
  const a = listed[index];
  const b = listed[swapWith];
  try {
    await api.put(`/waste/types/${a.id}`, { sort_order: b.sort_order });
    await api.put(`/waste/types/${b.id}`, { sort_order: a.sort_order });
    await reloadAfterSave(() => reloadAndRender());
  } catch (err) {
    reportError(err);
  }
}
