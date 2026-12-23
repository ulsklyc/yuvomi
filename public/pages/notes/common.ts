/**
 * What every part of the notes page asks: the palette, the rights (read-only, may I change or
 * check this note), the name a note goes by, and the checklist options of the shared renderer.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { t } from '/i18n.js';
import { canChangeRecord, isNavModuleReadOnly } from '/permissions.ts';
import { noteLockedFor } from '/shared/note-access.ts';
import { state } from './state.ts';
import type { Note, NoteCategory } from './types.ts';

// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

// Gedämpfte Sticker-Palette. Die frühere Material-Primär-Palette
// (#FFEB3B/#80DEEA/#CE93D8 …) las wie eine billigere App (Critique P3).
// Seit dem HIG-Rollout tragen diese Werte die Karte nicht mehr als Vollfläche,
// sondern nur noch als 16-%-Tönung darauf (siehe .note-card in notes.css) -
// die Lesbarkeit hängt damit an keiner dieser Farben mehr, auch nicht an
// Alt-Hex-Werten ausserhalb der Palette. Die Palette bleibt trotzdem gedämpft:
// bei 16 % soll sie eine leise Ordnungshilfe sein, kein Signal.
export const NOTE_COLORS = [
  '#EFE3BE', '#E7D2A9', '#D2DEC6', '#C7DED9',
  '#CAD8E4', '#D8D0E2', '#EBD1C2', '#FBFAF7',
];

export const NOTE_COLOR_NAMES = (): Record<string, string> => ({
  '#EFE3BE': t('notes.colorYellow'),
  '#E7D2A9': t('notes.colorAmber'),
  '#D2DEC6': t('notes.colorGreen'),
  '#C7DED9': t('notes.colorTeal'),
  '#CAD8E4': t('notes.colorBlue'),
  '#D8D0E2': t('notes.colorPurple'),
  '#EBD1C2': t('notes.colorOrange'),
  '#FBFAF7': t('notes.colorWhite'),
});

/** Steht die Notizenseite gerade im Dokument? Sonst ist der Editor ueber einer fremden Seite offen (openNewNote). */
export function hostedHere() {
  return Boolean(state._container?.isConnected);
}

// --------------------------------------------------------
// Nur-lesen (#467, #1265 P1)
// --------------------------------------------------------

/**
 * Darf dieser Nutzer in der Pinnwand schreiben?
 *
 * Die VERBINDLICHE Sperre liegt am Server - das Gate an /api/v1 beantwortet
 * jedes POST/PUT/PATCH/DELETE unter /notes mit 403, sobald das Modul auf
 * „Nur lesen" steht. Diese Abfrage ist die ehrliche UI-Entsprechung dazu:
 * ohne sie trug die Seite sechs Schreibwege voll bedienbar (Haken, Anpinnen,
 * Loeschen, Anlegen, Speichern, Kategorie anlegen), und jeder endete erst im
 * fertig ausgefuellten Zustand am 403. Die CSS-Regel ueber
 * `html[data-module-readonly]` deckte bis hierher NUR die drei Anlegewege
 * (`.page-fab`, `.toolbar-new-btn`, `.notes-manage-categories`) - die Seite
 * selbst fragte nirgends nach dem Recht.
 *
 * Als Funktion und nicht als Konstante: ein Rechtewechsel kommt ohne Reload
 * an, und jedes Re-Render soll neu fragen. Vorbild: `waste.js`.
 */
export function readOnly() {
  return isNavModuleReadOnly('notes');
}

/** Wer hier fragt - fuer die Regeln aus utils/note-access.js (#1514, #1602). */
export function viewer() {
  return { userId: state.user?.id ?? null, isAdmin: state.user?.role === 'admin' };
}

/**
 * Darf ich DIESE Notiz aendern (R23, D5)? Ohne `notes_edit_others` nur meine
 * eigenen: fremde gehen als Leseansicht auf, Nadel und Mehr-Menue fehlen an
 * ihrer Karte. Das Abhaken einer Checkliste bleibt allen offen, die schreiben
 * duerfen - es ist Benutzen, nicht Umschreiben (server/routes/notes.js).
 */
export function mayChange(note: Note | null | undefined) {
  if (readOnly() || !note) return false;
  if (noteLockedFor(note, viewer())) return false;
  return canChangeRecord('notes', Number(note.created_by) === Number(state.user?.id));
}

/**
 * Darf ich in DIESER Notiz abhaken? Allen offen, die schreiben duerfen - ausser
 * die Notiz ist gesperrt (#1602): die Sperre gilt ganz, auch fuer die Haken.
 */
export function mayCheck(note: Note | null | undefined) {
  return !readOnly() && Boolean(note) && !noteLockedFor(note ?? null, viewer());
}

export function noteById(id: number | string | undefined) {
  return state.notes.find((n) => n.id === Number(id));
}

/**
 * Wie der Screenreader eine Notiz an ihren Kartenknoepfen nennt: der Titel,
 * sonst die erste Textzeile ohne Markdown-Zeichen, sonst "Notiz". Zwanzig
 * Knoepfe, die alle "Notiz loeschen" heissen, sind fuer ihn einer.
 */
export function noteName(note: Pick<Note, 'title' | 'content'> | null | undefined) {
  const title = String(note?.title || '').trim();
  if (title) return title;
  const line = String(note?.content || '').split('\n')
    .map((l) => l.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)/, '').replace(/[*_`~]/g, '').trim())
    .find(Boolean);
  if (!line) return t('notes.viewNote');
  return line.length > 40 ? `${line.slice(0, 40).trimEnd()}…` : line;
}

export function categoryScopeLabel(category: NoteCategory) {
  return t(category.scope === 'personal' ? 'noteCategories.personal' : 'noteCategories.household');
}

// --------------------------------------------------------
// Antippbare Checklisten (#704)
// --------------------------------------------------------

// Die Notizen sind die eine Stelle, die einen Haken auch zurueckschreiben kann:
// sie zeigen den vollstaendigen Text und kennen die Notiz-ID. Das Dashboard
// bekommt diese Optionen deshalb ausdruecklich nicht - dort steht ein gekuerzter
// Auszug, dessen Zeilennummern nicht die der Notiz sind.
// BEI `notes: read` WIRD DAS KAESTCHEN ZUM ZEICHEN, nicht zum toten Knopf.
// `renderMarkdownLight` fuehrt dafuer die dritte Form (`stateLabels`, #467):
// ein `span role="img"`, dessen Beschriftung den Zustand nennt. Die
// dekorative Form waere hier zu wenig - sie ist `aria-hidden` und nimmt einem
// Nur-lesen-Nutzer genau die Auskunft, die die Zeile traegt.
// Seit #1602 fragt das die Notiz: in einer gesperrten fremden sind die
// Kaestchen ebenso Zeichen wie bei Nur-lesen.
export const CHECKLIST_OPTS = (note: Note | null = null) => (!(note ? mayCheck(note) : !readOnly())
  ? { checklist: { stateLabels: { checked: t('notes.checklistDone'), unchecked: t('notes.checklistOpen') } } }
  : { checklist: { interactive: true, toggleLabel: t('notes.checklistToggle') } });
