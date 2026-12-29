/**
 * One note on the board: the card with its pin, title, rendered content, categories, author
 * line with the access marks, and the more menu.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { renderMarkdownLight } from '/utils/html.ts';
import { foreign, lazyImage } from '/utils/lit-draw.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { AVATAR_FALLBACK_COLOR } from '/utils/color.ts';
import { CHECKLIST_OPTS, mayChange, noteName } from '../common.ts';
import { renderCategoryBadge } from './read.ts';
import type { Note } from '../types.ts';

/**
 * Die Stecknadel einer Karte - Bedienelement, Zeichen oder nichts.
 *
 * DIE ANTWORT FOLGT DEM DATENSATZ, nicht dem Zugriff (#1252): eine angepinnte
 * Notiz BEHAELT ihre Nadel als Zustandszeichen - das Lesen ist erlaubt, und
 * ohne sie verloere ein Nur-lesen-Nutzer die Auskunft, die die Karte gerade
 * traegt. Eine nicht angepinnte Notiz verliert sie ganz: ein leerer Schalter
 * ist kein Zustand, den man anzeigen koennte.
 *
 * Und das Zeichen ist ein `span role="img"`, dessen Beschriftung den ZUSTAND
 * nennt - kein `disabled`-Knopf. Der truege Trefferflaeche und Hover weiter
 * und verspraeche „Anpinnen aufheben" fuer eine Beruehrung, die nichts tut
 * (dieselbe Begruendung wie am Statushaken der Aufgaben, #1209).
 */
// EIN ZEICHEN, ZWEI ZUSTAENDE (Critique 2026-10-16): angepinnt stand hier
// `pin-off` - auf der Scheibe las es sich als Knopf "loesen", ohne Scheibe als
// "nicht angepinnt". Jetzt immer die Nadel: gefuellt in voller Tinte heisst
// angepinnt (notes.css), offen in Tertiaerfarbe heisst nicht; die Beschriftung
// nennt weiter die Handlung.
export function pinMarkup(note: Note) {
  if (mayChange(note)) {
    return html`<button class="note-card__pin" data-action="pin" data-id="${note.id}"
              aria-label="${t(note.pinned ? 'notes.unpinNamed' : 'notes.pinNamed', { name: noteName(note) })}">
        <i data-lucide="pin" aria-hidden="true"></i>
      </button>`;
  }
  if (!note.pinned) return nothing;
  return html`<span class="note-card__pin note-card__pin--static" role="img"
              aria-label="${t('notes.pinnedState')}">
        <i data-lucide="pin" aria-hidden="true"></i>
      </span>`;
}

/**
 * Die zwei leisen Zeichen neben dem Namen (#1514, #1602): Schloss fuer
 * gesperrt - dasselbe Zeichen wie an der gesperrten Aufgabe -, durchgestrichenes
 * Auge fuer "Nur ich". Das zweite sieht nur die Autorin; fuer alle anderen gibt
 * es die Notiz nicht. `role="img"`, damit die Beschriftung gilt.
 */
export function renderAccessMarks(note: Note) {
  const mark = (icon: string, label: string) => html`<span class="note-card__mark" role="img" aria-label="${label}" title="${label}">
            <i data-lucide="${icon}" aria-hidden="true"></i>
          </span>`;
  return html`${note.visibility === 'private' ? mark('eye-off', t('common.visibility.private')) : nothing}${note.locked ? mark('lock', t('notes.lockedBadge')) : nothing}`;
}

export function renderNoteCard(note: Note, { headingLevel = 2 } = {}) {
  // KEINE INITIALEN AUF EINER 16px-SCHEIBE (Initialen-Schwelle-Regel).
  //
  // Hier standen bis zuletzt zwei Buchstaben auf einer 16-%-Waschung - unter der
  // 20px-Schwelle, ab der die Regel Text überhaupt erlaubt, und direkt neben dem
  // ausgeschriebenen Namen, den sie abkürzten. Die Scheibe trägt ihre Identität
  // jetzt so, wie die Regel es vorsieht: als Farbe allein, im Vollton. Der Name
  // steht unverändert daneben, es geht also nichts verloren.
  //
  // Die Zettelfarbe darüber bleibt beim gemessenen 16-%-Rezept - sie ist eine
  // ganze Inhaltsfläche, und für die gilt die User-Farben-Regel weiter.
  const avatarColor = note.creator_color || AVATAR_FALLBACK_COLOR;

  // DIE KARTE OEFFNET SELBST (R9 M13, A6 P2-6). Der Oeffnen-Knopf sass als
  // dritter 44px-Kreis in der Fusszeile, neben Nadel und Loeschen - mobil trug
  // jede Karte damit drei Bedienkreise und war 248px hoch. Er bleibt der
  // Tastatur- und Vorleseweg (die Karte selbst ist ein Div), liegt aber jetzt
  // unsichtbar UEBER der ganzen Karte: der Fokusring umrahmt die Karte, ein Tipp
  // irgendwo darauf trifft ihn, und Nadel, Loeschen und Checklisten-Haken
  // liegen darueber (notes.css, z-index).
  //
  // ECHTE UEBERSCHRIFT STATT `div` (R8 H15): die Ueberschriften-Navigation
  // eines Screenreaders fand bis dahin keine einzige Notiz. Die Optik traegt
  // allein die Klasse (typography.css, notes.css); `reset.css` nimmt den
  // UA-Rand, die Groesse setzt die Rolle.
  //
  // LOESCHEN IM MEHR-KNOPF (R18, D6, Critique 2026-10-16): der Papierkorb stand
  // offen auf jeder Karte - die lauteste Farbe der Wand gehoerte der
  // seltensten Handlung.
  const title = !note.title ? nothing
    : headingLevel === 3
      ? html`<h3 class="note-card__title">${note.title}</h3>`
      : html`<h2 class="note-card__title">${note.title}</h2>`;
  return html`
    <div class="note-card ${note.pinned ? 'note-card--pinned' : ''}"
         data-id="${note.id}"
         style="--note-color:${note.color};">
      <button type="button" class="note-card__open" data-action="open" data-id="${note.id}"
              aria-label="${t('notes.openNamed', { name: noteName(note) })}"></button>
      ${pinMarkup(note)}
      ${title}
      <div class="note-card__content">${foreign(renderMarkdownLight(note.content, CHECKLIST_OPTS(note)))}</div>
      ${(note.categories || []).length ? html`<div class="note-card__categories" role="group" aria-label="${t('noteCategories.categories')}">
        ${note.categories!.map(renderCategoryBadge)}
      </div>` : nothing}
      <div class="note-card__footer">
        <div class="note-card__creator">
          <span class="note-card__avatar"
                style="--avatar-color:${avatarColor};">
            ${note.creator_avatar ? lazyImage(note.creator_avatar, note.creator_name || '') : nothing}
          </span>
          <span>${note.creator_name || ''}</span>
          ${renderAccessMarks(note)}
        </div>
        <div class="note-card__actions">
          ${!mayChange(note) ? nothing : foreign(rowMenuHtml({
    id: `note-menu-${note.id}`,
    label: t('common.moreActionsNamed', { name: noteName(note) }),
    className: 'note-card__more',
    items: [{ action: 'delete', id: note.id, icon: 'trash-2', label: t('common.delete'), danger: true }],
  }))}
        </div>
      </div>
    </div>
  `;
}
