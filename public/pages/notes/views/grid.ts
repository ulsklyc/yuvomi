/**
 * The board: the grid of cards, grouped into pinned and other notes when both exist, and its
 * empty states. `renderNotesAndFilters()` redraws the filter row and the grid together.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { stagger } from '/utils/ux.js';
import { redrawList } from '/utils/list-motion.js';
import { emptyStateHTML, searchEmptyHTML } from '/utils/empty-state.js';
import { state } from '../state.ts';
import { hostedHere, readOnly } from '../common.ts';
import { renderNoteCard } from './card.ts';
import { renderFilters, visibleNotes } from './filters.ts';
import type { Note } from '../types.ts';

/** Kategorienchips haengen von den Zuordnungen in state.notes ab. */
export function renderNotesAndFilters({ motion = false } = {}) {
  renderFilters();
  renderGrid({ motion });
}

const NOTE_CARD = '.note-card[data-id]';

/* `motion: true` setzt, wer die DATEN geaendert hat (Notiz angelegt,
 * gespeichert, angepinnt, geloescht, per "Rueckgaengig" zurueckgeholt): die
 * neue Karte zieht auf, und was dadurch die Stelle wechselt, gleitet
 * (utils/list-motion.js). Die Karte, die geht, klappt hier NICHT vorher aus:
 * im Raster haelt die Nachbarkarte die Zeilenhoehe, das Ausklappen liesse nur
 * ein Loch stehen - die Nachbarn gleiten stattdessen in die Luecke (FLIP).
 * Filter und Suche zeichnen ohne Bewegung neu - dort wechselt die Frage,
 * nicht die Liste. */
export function renderGrid({ motion = false } = {}) {
  if (!hostedHere()) return;
  const grid = state._container!.querySelector<HTMLElement>('#notes-grid');
  if (!grid) return;
  if (motion) {
    redrawList(grid, () => drawGrid(grid), { selector: NOTE_CARD, keyAttr: 'data-id' });
    return;
  }
  drawGrid(grid);
  stagger(grid.querySelectorAll('.note-card'), { host: grid });
}

/**
 * Die Karten des Rasters, gruppiert, wenn es angepinnte UND weitere gibt.
 *
 * Angepinnte Notizen standen schon immer vorn, aber ohne sichtbare Grenze:
 * die Trennung war nur aus dem Ring an der Karte zu erschließen. Zwei
 * Abschnittsköpfe machen die bestehende Sortierung lesbar. Sie erscheinen
 * nur, wenn es tatsächlich beide Gruppen gibt.
 */
function gridMarkup(visible: Note[]) {
  const pinned = visible.filter((n) => n.pinned);
  const rest   = visible.filter((n) => !n.pinned);
  // EIN LISTEN-GRUPPENKOPF (D8, Critique 2026-10-16): „Angepinnt" stand als
  // 20px-Abschnittstitel ueber den Karten - eine Stufe, die DESIGN.md dem
  // Titel einer Flaeche gibt, nicht der Gruppe in einer Liste. Jetzt das
  // Versal-Mikro-Label aus list-row.css wie in Aufgaben und Kontakten.
  const heading = (label: string) => html`<h2 class="notes-group__title list-group__title">${label}</h2>`;

  // Der Notiztitel ist eine echte Ueberschrift (R8 H15), eine Ebene unter
  // dem, was darueber steht: unter den Gruppenkoepfen (h2) ein h3, sonst
  // direkt unter dem Seitentitel (h1) ein h2 - keine uebersprungene Ebene.
  //
  // JEDE GRUPPE BEGINNT EINE EIGENE ZEILE (R19, Critique 2026-10-16). Seit
  // R17 reihte sich der Kopf "Weitere Notizen" in die angebrochene letzte
  // Zeile der angepinnten ein, und seine Karten liefen darunter ab Spalte 1
  // weiter - bei 1440 stand "Buchempfehlungen" unter "WLAN & Smart Home", als
  // gehoerte sie dazu. Die Koepfe spannen wieder ueber alle Spalten; die
  // Luecke daneben ist der Preis der eindeutigen Gruppe (Apple Notizen
  // trennt "Angepinnt" ebenso). Mit grid-lanes (notes.css) entfaellt sie.
  const grouped = Boolean(pinned.length && rest.length);
  const card = (n: Note) => renderNoteCard(n, { headingLevel: grouped ? 3 : 2 });
  return grouped
    ? html`${heading(t('notes.groupPinned'))}${pinned.map(card)}${heading(t('notes.groupOthers'))}${rest.map(card)}`
    : html`${visible.map(card)}`;
}

function drawGrid(grid: HTMLElement) {
  grid.removeAttribute('aria-busy');

  const q = state.filterQuery.trim().toLowerCase();
  const visible = visibleNotes();

  if (!visible.length) {
    const isFiltered = q.length > 0 || !!state.filterCreator || state.filterCategoryIds.length > 0;
    draw(grid, notesEmptyStateHtml(isFiltered));
    if (window.lucide) window.lucide.createIcons({ el: grid });
    grid.querySelector('#empty-cta-notes')?.addEventListener('click', () => {
      document.querySelector<HTMLElement>('.page-fab')?.click();
    });
    grid.querySelector('#notes-reset-search')?.addEventListener('click', () => {
      state.filterQuery = '';
      state.filterCreator = '';
      state.filterCategoryIds = [];
      state._search?.clear();
      renderNotesAndFilters();
      state._search?.input?.focus();
    });
    return;
  }

  draw(grid, gridMarkup(visible));
  if (window.lucide) window.lucide.createIcons({ el: grid });
}

/**
 * Der Leerzustand des Rasters - als eigene Funktion, weil seine
 * Anlegen-Aufforderung eine Rechtefrage traegt und `renderGrid()` sich nicht
 * messen laesst (sie schreibt in den Seitencontainer).
 *
 * Gefiltert ohne Treffer ist ein anderer Zustand als „noch keine Notiz": er
 * wird als `role="status"` angesagt und traegt ohnehin keinen Anlegen-CTA.
 *
 * DER CTA MUSS WIRKLICH WEG UND DARF NICHT NUR VERSTECKT SEIN: er klickt den
 * FAB (`document.querySelector('.page-fab')?.click()`), und `.click()` erreicht
 * auch ein Element mit `display: none`. Die CSS-Regel aus #467 haette ihn also
 * nicht aufgehalten.
 *
 * MIT IHM GEHEN BESCHREIBUNG UND HINWEIS (#1348). Beide schicken zum +-Knopf
 * („Neue Notiz über den + Button erstellen", „Tippe auf + für eine neue
 * Notiz") - bei `read` gibt es ihn nicht. Der Titel bleibt als Auskunft ueber
 * den Zustand (Regel fuer alle Pakete aus #1265).
 */
export function notesEmptyStateHtml(isFiltered: boolean) {
  const q = state.filterQuery.trim().toLowerCase();
  // Der EINE Leerzustand einer leeren Suche (R19): Begriff, Person und
  // Kategorien als Chips, „Suche zuruecksetzen" hebt alles auf.
  if (isFiltered) {
    const categories = state.filterCategoryIds
      .map((id) => state.categories.find((category) => category.id === id)?.name)
      .filter(Boolean);
    return html`${foreign(searchEmptyHTML({
      query: q ? state.filterQuery : '',
      filters: [state.filterCreator, ...categories].filter(Boolean),
      resetAttrs: { id: 'notes-reset-search' },
    }))}`;
  }
  const ro = readOnly();
  return html`${foreign(emptyStateHTML({
    icon: 'file-text',
    title: t('notes.emptyTitle'),
    description: ro ? '' : t('notes.emptyDescription'),
    hint: ro ? '' : t('emptyHint.notes'),
    action: ro ? null : { tone: 'secondary', label: t('notes.emptyAction'), icon: 'plus', attrs: { id: 'empty-cta-notes' } },
  }))}`;
}
