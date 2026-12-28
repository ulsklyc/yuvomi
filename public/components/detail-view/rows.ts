/**
 * Module: the rows of a read view (phase 4, R3, lit-html)
 * Purpose: one row (icon, label, value, follow-up action), a named group of rows, and the body with
 *          head and rows that sheet, popover and column share.
 * Dependencies: /i18n.js, /utils/lit-draw.ts, ./head.ts, ./style-props.ts
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { elementsOf, type Markup } from '/utils/lit-draw.ts';
import { headMarkup } from './head.ts';
import { styleProps } from './style-props.ts';
import type { DetailGroup, DetailRow, DetailRowAction, DetailViewOptions } from './types.ts';

function rowAction(action: DetailRowAction): Markup {
  return html`<button type="button" class="btn btn--ghost btn--sm detail-row__action" id="${action.id || nothing}"
    @click=${(event: Event) => action.onClick({ button: event.currentTarget as HTMLButtonElement })}>${
    action.icon ? html`<i class="icon-sm" data-lucide="${action.icon}" aria-hidden="true"></i>` : nothing}${action.label ?? ''}</button>`;
}

/**
 * Eine Metazeile als Template, `null` ohne Inhalt: Icon links, darüber/daneben das Label, darunter der Wert.
 *
 * `value` wird als Text gesetzt, nie als Markup - dafür braucht der Aufrufer
 * keine Escaping-Disziplin. Wer mehr als Text braucht (Chips, Badges, Bild),
 * übergibt ein fertiges Element als `node`; dieser Pfad hängt den Knoten
 * ungeprüft ein, die Garantie gilt dort also nur so weit, wie der Aufrufer ihn
 * selbst gebaut hat.
 *
 * FOLGEAKTION (`action`): ein leiser Knopf am Ende der Zeile, der mit genau
 * diesem Wert weiterarbeitet - „In Maps oeffnen" an der Ort-Zeile, wie Apple
 * Kalender ihn fuehrt. Er gehoert zur Zeile, nicht in die Fusszeile: dort
 * stand er als dritte Aktion und brach den Fuss auf drei Reihen (A2 P3). Der
 * Wert bleibt reiner Text - die Aktion ist ausdruecklich, kein Link auf
 * Freitext wie „Zoom" (#1110). Eine Zeile darf auch mehrere tragen (Karte und
 * Kopieren am Ort, #2535).
 */
function rowMarkup({ icon, label, value, node, multiline = false, action = null }: DetailRow = {}): Markup | null {
  const element = node instanceof HTMLElement ? node : null;
  if (!element && !(typeof value === 'string' && value.trim().length > 0)) return null;
  element?.classList.add('detail-row__value');
  // `--text`: der Wert ist reiner Text (kein Knoten mit Chips, Liste, Bild) -
  // nur solche Zeilen duerfen in der Info-Listen-Form nebeneinander stehen.
  const cls = ['detail-row', multiline && 'detail-row--multiline', !element && 'detail-row--text'].filter(Boolean).join(' ');
  const actions = [action ?? []].flat().filter((entry) => typeof entry?.onClick === 'function');
  const actionPart = actions.length > 1
    ? html`<div class="detail-row__actions">${actions.map(rowAction)}</div>`
    : actions.length === 1 ? rowAction(actions[0]) : nothing;
  return html`<div class="${cls}">${
    icon ? html`<i class="detail-row__icon" data-lucide="${icon}" aria-hidden="true"></i>` : nothing}<div class="detail-row__text">${
    label ? html`<span class="detail-row__label">${label}</span>` : nothing}${
    element ?? html`<span class="detail-row__value">${value}</span>`}</div>${actionPart}</div>`;
}

/**
 * Die Sichtbarkeitszeile für das all/assignees/private-Modell, das Kalender und
 * Aufgaben teilen: „Alle" ist der Normalfall und schweigt, alles andere benennt
 * sich.
 *
 * Bewusst NICHT allgemeingültig: Dokumente (family/restricted/private plus
 * Mitgliederliste), Budget (shared/private als Boolean) und Gesundheit (eigener
 * i18n-Namespace je Bereich) haben je ein anderes Modell. Ein drittes Modul mit
 * abweichendem Modell baut seine Zeile über rowMarkup selbst, statt diese
 * Funktion um Sonderfälle zu erweitern.
 *
 * @param {string|null|undefined} visibility - 'all' | 'assignees' | 'private'
 * @returns {{icon: string, label: string, value: string}}
 */
export function visibilityRow(visibility: string | null | undefined) {
  const restricted = visibility && visibility !== 'all';
  return {
    icon: visibility === 'private' ? 'lock' : 'users',
    label: t('common.visibility.label'),
    value: restricted
      ? (visibility === 'private' ? t('common.visibility.private') : t('common.visibility.assignees'))
      : '',
  };
}

/**
 * Die Zeile „Zugewiesen". Das Icon folgt der Anzahl (eine Person vs. mehrere),
 * und genau diese Kopplung stand in beiden Modulen wortgleich.
 *
 * @param {Array<{display_name?: string}>} users
 * @param {string} label            - modul-eigene Beschriftung
 * @param {string} [fallbackName]   - Anzeigename, wenn keine Nutzer verknüpft
 *                                    sind (der Kalender führt freie Namen)
 * @returns {{icon: string, label: string, value: string}}
 */
export function assignedRow(users: Array<{ display_name?: string | null }> | null | undefined, label: string, fallbackName = '') {
  const names = (users ?? []).map((u) => u.display_name).filter(Boolean);
  return {
    icon: names.length > 1 ? 'users' : 'user',
    label,
    value: names.length ? names.join(', ') : fallbackName,
  };
}

/**
 * Eine benannte Gruppe von Metazeilen (`{ group, rows }`) - wie die
 * Abschnitte einer Kontaktkarte bei Apple. Dreizehn lose Zeilen lesen sich wie
 * ein Formular; nach Kauf, Garantie und Zustand gegliedert, findet das Auge
 * die Frage, die es hat (A6 P3-3). Ohne eine Zeile mit Inhalt faellt die
 * Gruppe ganz weg, samt Titel.
 */
function groupMarkup({ group, rows = [] }: DetailGroup): Markup | null {
  const built = rows.map((row) => (row && !row.hidden ? rowMarkup(row) : null)).filter(Boolean);
  if (!built.length) return null;
  return html`<section class="detail-group" aria-label="${group || nothing}">${
    group ? html`<h3 class="detail-group__title">${group}</h3>` : nothing}<div class="detail-group__rows">${built}</div></section>`;
}

/**
 * Der Lese-Körper: optionaler Kopf (`head`, siehe headMarkup) oder
 * Farbstreifen, dann die sichtbaren Metazeilen.
 * Zeilen ohne Inhalt fallen weg, statt als leere Zeile dazustehen - eine
 * Detailansicht zeigt, was da ist, und schweigt über den Rest.
 */
export function bodyMarkup({ accentColor, head, sections = [], rowLayout = 'stacked' }: DetailViewOptions): Markup {
  const headPart = headMarkup(head);
  // `rowLayout: 'inline'` (R19): schmal stehen Label und Wert einer Textzeile
  // in EINER Zeile, Label vorn, Wert am Ende - wie eine Info-Liste in iOS.
  // Opt-in je Modul (Inventar), weil die anderen Leseansichten Fliesstext und
  // Termine tragen, fuer die das Untereinander die richtige Form ist.
  return html`<div class="${rowLayout === 'inline' ? 'detail-view detail-view--inline-rows' : 'detail-view'}">${headPart ?? nothing}${
    // Mit einem Farbpunkt im Kopf entfaellt der Streifen: dieselbe Farbe stuende
    // sonst zweimal da, einmal davon ohne Bezug.
    accentColor && !(headPart && head?.dot) ? html`<div class="detail-view__accent" ${styleProps('--detail-accent', accentColor)}></div>` : nothing}<div class="detail-view__rows">${
    sections.map((s) => (s && !s.hidden ? (Array.isArray((s as DetailGroup).rows) ? groupMarkup(s as DetailGroup) : rowMarkup(s as DetailRow)) : null))}</div></div>`;
}

/** Der Lese-Körper als Knoten: `update` tauscht genau diesen aus. */
export const bodyEl = (opts: DetailViewOptions): HTMLElement => elementsOf(bodyMarkup(opts))[0];
