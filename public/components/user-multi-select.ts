/**
 * Modul: User Multi-Select
 * Zweck: Wiederverwendbare Mehrfachauswahl-Komponente für Benutzer (Tasks & Kalender)
 * Abhängigkeiten: public/utils/html.ts, public/i18n.js
 */

import { esc } from '/utils/html.ts';
import { t } from '/i18n.js';
import { getReadableTextColor, safeHexColor } from '/utils/color.ts';
import { initials, compactInitials, sharedSurname } from '/utils/initials.ts';

// Der Rand von `.avatar-stack__item` (user-multi-select.css). Er steht hier
// als Zahl, weil die Scheibe ihre Groesse und Schrift ohnehin inline in px
// bekommt und die Passrechnung beides braucht.
const STACK_BORDER_PX = 2;

/** Eine Person im Avatar-Stapel. */
export interface AvatarStackUser {
  id?: number | string;
  display_name?: string | null;
  color?: string | null;
  avatar_data?: string | null;
}

/** Eine wählbare Person der Mehrfachauswahl. */
export interface SelectableUser {
  id: number;
  display_name?: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/**
 * Rendert einen Avatar-Stack für mehrere zugewiesene Benutzer.
 * @param opts.size       Avatar-Größe in px
 * @param opts.maxVisible Maximale Avatare vor "+N"-Anzeige
 * @param opts.minFont    Untergrenze der Initialen in px
 * @returns HTML-String
 */
export function renderAvatarStack(
  users: AvatarStackUser[] | null | undefined,
  { size = 28, maxVisible = 3, minFont = 11 }: { size?: number; maxVisible?: number; minFont?: number } = {},
): string {
  if (!users?.length) return '';
  const visible = users.slice(0, maxVisible);
  const overflow = users.length - visible.length;
  // UNTER DER LESBARKEIT GIBT ES KEINE INITIALEN, NUR DIE FARBE (Etappe 3,
  // 2026-08-17). Hier stand eine 9px-Untergrenze - unter jeder Schwelle, die
  // die App sonst kennt (Caption 2 ist mit 11px die kleinste Textrolle), und
  // die Kalender-Gitter riefen mit size 14-16 genau hinein (Sonde
  // undersized-ui-text, 13 Fundstellen). Ab 20px Scheibe tragen 11px-Initialen
  // (Verhaeltnis <= 0.55); darunter ist die Scheibe der Kanal - die Nutzerfarbe
  // ist per User-Farben-Regel ohnehin das Identitaetssignal, und der Name
  // steht weiter im title. Ein 9px-Text sagt weniger als ein sauberer Punkt.
  // `minFont` hebt die Untergrenze dort, wo der Stapel neben Fliesstext steht
  // (Agenda-Zeile: 12px neben 14px-Metazeile, Critique 2026-09-24). Wer sie
  // hebt, gibt die Scheibe mit: 12px brauchen 22px, damit das Verhaeltnis
  // <= 0.55 bleibt.
  const fs = Math.max(minFont, Math.round(size * 0.4));
  const showText = size >= 20;
  // ZWEI GEVIERT-ZEICHEN BRAUCHEN BIS ZU 2em (#1607; gemessen: Noto Sans CJK
  // 1em je Zeichen, die Apple-Systemschrift rund 0.9em). Der Rand der Scheibe (2px je
  // Seite, user-multi-select.css) zaehlt bei `border-box` in ihre Breite, und
  // `overflow: hidden` schneidet an seiner Innenkante. In eine 24px-Scheibe
  // mit 11px Schrift passen deshalb 20px Text: zwei lateinische Buchstaben,
  // aber keine zwei Hangul- oder Han-Zeichen (22px). Wo sie nicht passen,
  // steht eines - die Schrift zu verkleinern hiesse unter die Untergrenze
  // oben zu gehen.
  const fitsTwoWide = size - 2 * STACK_BORDER_PX >= 2 * fs;
  const avatars = visible.map((u) => {
    const text = fitsTwoWide ? initials(u.display_name) : compactInitials(u.display_name);
    const inner = u.avatar_data
      ? `<img src="${esc(u.avatar_data)}" alt="${esc(u.display_name ?? '')}" loading="lazy">`
      : (showText ? esc(text) : '');
    return `<span class="avatar-stack__item"
      style="width:${size}px;height:${size}px;font-size:${fs}px;background-color:${safeHexColor(u.color)};color:${getReadableTextColor(safeHexColor(u.color))}"
      title="${esc(u.display_name ?? '')}">
      ${inner}
    </span>`;
  });
  if (overflow > 0) {
    avatars.push(`<span class="avatar-stack__item avatar-stack__overflow"
      style="width:${size}px;height:${size}px;font-size:${fs}px"
      title="${overflow} ${t('userMultiSelect.moreUsers')}">${showText ? `+${overflow}` : ''}</span>`);
  }
  return `<span class="avatar-stack">${avatars.join('')}</span>`;
}

// sharedSurname wohnt seit Critique R24 in utils/initials.ts (die Personenzeile
// der Filter nutzt sie, und utils/filter-sheet.ts gehoert zur Shell - dieses
// Modul nicht). Hier bleibt der Re-Export fuer die bisherigen Aufrufer.
export { sharedSurname };

function userChipName(displayName: string | null | undefined, surname: string | null | undefined): string {
  const full = String(displayName ?? '').trim();
  if (!surname || !full.endsWith(` ${surname}`)) return esc(full);
  const given = full.slice(0, -(surname.length + 1));
  return `${esc(given)}<span class="sr-only"> ${esc(surname)}</span>`;
}

/**
 * Rendert das Multi-Select-Widget als Dropdown-Checkbox-Liste.
 * @param allUsers      Alle verfügbaren Benutzer
 * @param selectedIds   Bereits ausgewählte IDs
 * @param inputName     Name-Attribut des Widgets
 * @param labelKey      i18n-Schlüssel für das Label
 * @param noneLabelKey  i18n-Schlüssel für einen "Niemand"-Chip.
 *   NUR FÜR DIE EINZELWAHL (Critique R21, a5): in einer Mehrfachwahl - Zuständige, Betreuende,
 *   der Schichtplan-Vergleich - stand "Niemand" als erster Chip zwischen den Personen, wie eine
 *   weitere Person. Dort heißt "niemand" schlicht: kein Chip gewählt. Eine Einzelwahl (der Koch
 *   einer Mahlzeit, `single`) übergibt `'userMultiSelect.nobody'` - dort ist es eine der Antworten.
 * @returns HTML-String
 */
export function renderUserMultiSelect(
  allUsers: SelectableUser[],
  selectedIds: number[] | null | undefined,
  inputName: string,
  labelKey: string,
  noneLabelKey: string | null = null,
): string {
  const selectedSet = new Set(selectedIds ?? []);
  const surname = sharedSurname(allUsers as { display_name?: string }[]);
  const items = allUsers.map((u) => {
    const checked = selectedSet.has(u.id) ? 'checked' : '';
    const inner = u.avatar_data
      ? `<img src="${esc(u.avatar_data)}" alt="${esc(u.display_name ?? '')}" loading="lazy">`
      : esc(initials(u.display_name));
    return `
      <label class="user-ms__option">
        <input type="checkbox" class="user-ms__checkbox" value="${u.id}" ${checked}
               data-ms-input="${esc(inputName)}">
        <span class="user-ms__avatar" style="background-color:${safeHexColor(u.avatar_color)};color:${getReadableTextColor(safeHexColor(u.avatar_color))}">
          ${inner}
        </span>
        <span class="user-ms__name">${userChipName(u.display_name, surname)}</span>
      </label>`;
  });

  // „Niemand" ist ein ruhiger Eintrag, keine Person: kein Avatar und keine
  // Striche um das Wort. Hier stand ein grauer Kreis mit einem Gedankenstrich
  // und „- Niemand -" daneben - ein Platzhalter-Gesicht, das neben echten
  // Initialen wie ein weiteres Mitglied aussah (Critique 2026-09-24).
  const none = noneLabelKey ? `
        <label class="user-ms__option user-ms__option--none">
          <input type="checkbox" class="user-ms__checkbox user-ms__none" value=""
                 data-ms-input="${esc(inputName)}" ${selectedSet.size === 0 ? 'checked' : ''}>
          <span class="user-ms__name">${t(noneLabelKey)}</span>
        </label>` : '';
  return `
    <div class="user-ms" data-ms-name="${esc(inputName)}">
      <label class="label">${t(labelKey)}</label>
      <div class="user-ms__options">
        ${none}
        ${items.join('')}
      </div>
    </div>`;
}

/**
 * Liest die ausgewählten User-IDs aus einem gerenderten Multi-Select-Widget.
 * @param container  DOM-Element, das das Widget enthält
 * @param inputName  Name-Attribut des Widgets
 */
export function getSelectedUserIds(container: Element, inputName: string): number[] {
  const checkboxes = container.querySelectorAll<HTMLInputElement>(
    `[data-ms-input="${CSS.escape(inputName)}"]:not(.user-ms__none):checked`
  );
  return Array.from(checkboxes).map((cb) => Number(cb.value)).filter(Boolean);
}

/**
 * Bindet die Checkbox-Logik:
 * - "Niemand" deselektiert alle anderen
 * - Andere Auswahl deselektiert "Niemand"
 * - `single`: hoechstens EINE Person. Eine neue Wahl loest die vorige ab, und
 *   wer die gewaehlte Person abwaehlt, landet wieder bei "Niemand" - sonst
 *   stuende die Reihe ohne jede Markierung da. Fuer Felder, die genau eine
 *   Person tragen (der Koch einer Mahlzeit, #1679): dieselbe Auswahl wie bei
 *   den Zustaendigen einer Aufgabe, nur dass der Server eine einzige id
 *   erwartet. Das Markup bleibt dasselbe; `getSelectedUserIds()` liefert dann
 *   null oder eine id.
 */
export function bindUserMultiSelect(container: Element, inputName: string, { single = false }: { single?: boolean } = {}): void {
  const widget = container.querySelector(`.user-ms[data-ms-name="${CSS.escape(inputName)}"]`);
  if (!widget) return;

  widget.addEventListener('change', (e) => {
    const cb = e.target as HTMLInputElement;
    if (!cb.matches('.user-ms__checkbox')) return;
    const none = widget.querySelector<HTMLInputElement>('.user-ms__none');

    if (cb.classList.contains('user-ms__none') && cb.checked) {
      widget.querySelectorAll<HTMLInputElement>('.user-ms__checkbox:not(.user-ms__none)').forEach((c) => { c.checked = false; });
    } else if (!cb.classList.contains('user-ms__none') && cb.checked) {
      if (none) none.checked = false;
      if (single) {
        widget.querySelectorAll<HTMLInputElement>('.user-ms__checkbox:not(.user-ms__none)').forEach((c) => {
          if (c !== cb) c.checked = false;
        });
      }
    } else if (single && none && !widget.querySelector('.user-ms__checkbox:checked')) {
      none.checked = true;
    }
  });
}
