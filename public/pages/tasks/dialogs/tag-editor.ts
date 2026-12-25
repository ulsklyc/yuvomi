/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { isImeComposing } from '/utils/tactile.ts';
import { t } from '/i18n.js';
import { normalizeTagList } from '/utils/task-fields.ts';
import { taskState } from '../state.ts';
/** Zeichnet die Chips des Tag-Editors neu. */
export function renderTagChips(container: HTMLElement) {
  const wrap = container.querySelector<HTMLElement>('#task-tags-chips');
  if (!wrap) return;
  wrap.replaceChildren();

  taskState.modalTags.forEach((tag, index) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'tag task-tag task-tag--editable';
    chip.dataset.tagIndex = String(index);
    chip.setAttribute('aria-label', t('tasks.tagRemove', { tag }));
    chip.appendChild(document.createTextNode(tag));

    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'x');
    icon.className = 'icon-sm';
    icon.setAttribute('aria-hidden', 'true');
    chip.appendChild(icon);

    wrap.appendChild(chip);
  });

  if (window.lucide) window.lucide.createIcons({ el: wrap });
}

/**
 * Verdrahtet den Tag-Editor: Enter oder Komma übernimmt, Klick auf ein Chip
 * entfernt, Backspace im leeren Feld nimmt das letzte zurück.
 */
export function wireTagEditor(panel: HTMLElement) {
  const input = panel.querySelector<HTMLInputElement>('#task-tag-input');
  const chips = panel.querySelector<HTMLElement>('#task-tags-chips');
  if (!input || !chips) return;

  const commit = () => {
    // Eine eingefügte Liste („Garten, Haus") in einem Rutsch übernehmen.
    const added = input.value.split(',');
    if (!added.some((v) => v.trim())) return;
    taskState.modalTags = normalizeTagList([...taskState.modalTags, ...added]);
    input.value = '';
    renderTagChips(panel);
  };

  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if ((e.key === 'Enter' || e.key === ',') && !isImeComposing(e)) {
      // Enter darf im Tag-Feld nicht das Formular abschicken.
      e.preventDefault();
      commit();
      return;
    }
    if (e.key === 'Backspace' && !input.value && taskState.modalTags.length) {
      taskState.modalTags = taskState.modalTags.slice(0, -1);
      renderTagChips(panel);
    }
  });

  // Verlassen des Feldes übernimmt ebenfalls: sonst geht ein getippter Tag beim
  // Speichern still verloren.
  input.addEventListener('blur', commit);
  // Auswahl aus der Vorschlagsliste löst kein keydown aus.
  input.addEventListener('change', commit);

  chips.addEventListener('click', (e: MouseEvent) => {
    const chip = (e.target as HTMLElement).closest('[data-tag-index]') as HTMLElement | null;
    if (!chip) return;
    taskState.modalTags.splice(Number(chip.dataset.tagIndex), 1);
    renderTagChips(panel);
  });
}
