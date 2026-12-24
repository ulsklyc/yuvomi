/**
 * The name field of the meal dialog as a combobox with suggestions.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { api } from '/api.js';
import { isImeComposing } from '/utils/tactile.ts';
import { t } from '/i18n.js';
import { state } from '../state.ts';
import { mealTitleSuggestions } from '../plan-model.ts';

/** One suggestion of the name field (mealTitleSuggestions). */
type TitleSuggestion = ReturnType<typeof mealTitleSuggestions>[number];

/**
 * Das Namensfeld als ARIA-1.2-Combobox mit Liste.
 *
 * Vorher waren die Vorschlaege `div`s ohne Rolle, das Feld hatte weder
 * `role=combobox` noch `aria-expanded`: fuer den Screenreader gab es die Liste
 * nicht, und die Pfeiltasten bewegten nur eine CSS-Klasse. Jetzt bleibt der
 * Fokus im Feld, die Pfeile bewegen die Markierung (`aria-activedescendant`,
 * `aria-selected`), Enter uebernimmt, Escape schliesst NUR die Liste. Ein
 * Rezepttreffer ruft `onRecipe` - der Dialog setzt dann Rezept, Zutaten und
 * `recipe_id` wie die Rezeptauswahl darunter.
 */
export function wireMealTitleCombobox(panel: HTMLElement, { onRecipe }: { onRecipe?: (recipeId: number) => void } = {}) {
  const input = panel.querySelector<HTMLInputElement>('#modal-title');
  const box = panel.querySelector<HTMLElement>('#modal-autocomplete');
  if (!input || !box) return;
  let items: TitleSuggestion[] = [];
  let active = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  const optionId = (i: number) => `modal-autocomplete-opt-${i}`;

  const setActive = (index: number) => {
    active = index;
    [...box.children].forEach((el, i) => {
      el.classList.toggle('meal-modal__autocomplete-item--active', i === index);
      el.setAttribute('aria-selected', String(i === index));
    });
    if (index >= 0) input.setAttribute('aria-activedescendant', optionId(index));
    else input.removeAttribute('aria-activedescendant');
  };
  const close = () => {
    box.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    setActive(-1);
  };
  const show = (list: TitleSuggestion[]) => {
    items = list;
    box.replaceChildren(...list.map((s, i) => {
      const option = document.createElement('div');
      option.id = optionId(i);
      option.className = 'meal-modal__autocomplete-item';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.dataset.index = String(i);
      const title = document.createElement('span');
      title.className = 'meal-modal__autocomplete-title';
      title.textContent = s.title;
      option.appendChild(title);
      if (s.recipeId) {
        const kind = document.createElement('span');
        kind.className = 'meal-modal__autocomplete-kind';
        kind.textContent = t('meals.suggestionRecipe');
        option.appendChild(kind);
      }
      return option;
    }));
    if (!list.length) { close(); return; }
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    setActive(-1);
  };
  const pick = (index: number) => {
    const s = items[index];
    if (!s) return;
    input.value = s.title;
    close();
    if (s.recipeId) onRecipe?.(s.recipeId);
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    const mine = ++seq;
    if (!q) { show([]); return; }
    timer = setTimeout(async () => {
      let history = [];
      try {
        const res = await api.get(`/meals/suggestions?q=${encodeURIComponent(q)}`);
        history = res?.data ?? [];
      } catch { history = []; }
      // Eine spaete Antwort auf eine alte Eingabe ueberschreibt nichts.
      if (mine !== seq) return;
      show(mealTitleSuggestions(q, state.recipes, history));
    }, 200);
  });

  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (box.hidden) return;
      // Die Liste schliessen, nicht den Dialog darum.
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (box.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)); }
    else if (e.key === 'Enter' && active >= 0 && !isImeComposing(e)) {
      // Enter UEBERNIMMT den Vorschlag und endet hier: bis zum Dialog
      // durchgereicht, loeste es dessen Enter-zum-Speichern aus, und die
      // Mahlzeit war angelegt, bevor man sie gesehen hatte.
      e.preventDefault();
      e.stopPropagation();
      pick(active);
    }
  });

  // mousedown statt click: sonst nimmt der Blur des Feldes die Liste weg,
  // bevor der Klick ankommt. preventDefault haelt den Fokus im Feld.
  box.addEventListener('mousedown', (e: MouseEvent) => {
    const option = (e.target as Element).closest?.<HTMLElement>('.meal-modal__autocomplete-item');
    if (!option) return;
    e.preventDefault();
    pick(Number(option.dataset.index));
  });
  input.addEventListener('blur', close);
}
