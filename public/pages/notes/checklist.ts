/**
 * Tappable checklists (#704): a box ticked on a card or in the reading view is written back
 * optimistically and painted into every view that shows it.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { vibrate, acknowledgeCheck } from '/utils/tactile.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { splitKeepingLineEndings } from '/shared/markdown-checklist.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from './state.ts';
import { readOnly, mayCheck } from './common.ts';
import { dropGoneNote, reloadNotes } from './data.ts';

/**
 * Zeichnet einen umgeschalteten Haken in jede Ansicht, die ihn gerade zeigt.
 *
 * Bewusst kein `renderGrid()`: das baute das ganze Raster neu, mit Einblend-
 * Staffelung und verlorenem Fokus - fuer einen Haken. Und da `state.notes` nicht
 * umsortiert wird, springt die Notiz auch nicht unter dem Finger weg; die neue
 * Reihenfolge greift beim naechsten vollen Laden.
 */
function paintCheck(noteId: number, line: number, checked: boolean) {
  const roots = [
    state._container?.querySelector(`.note-card[data-id="${noteId}"] .note-card__content`),
    document.querySelector(`.note-modal[data-note-id="${noteId}"] .note-read__body`),
  ];
  for (const root of roots) {
    const box = root?.querySelector<HTMLElement>(`.note-md-box[data-md-line="${line}"]`);
    if (!box) continue;
    box.setAttribute('aria-checked', String(checked));
    box.dataset.mdChecked = checked ? '1' : '0';
    box.closest('.note-md-check')?.classList.toggle('is-checked', checked);
  }
}

/**
 * Haken setzen oder loesen.
 *
 * Optimistisch: der Haken erscheint sofort, denn auf dem Wandtablett ist das
 * die ganze Interaktion, und eine Verzoegerung dort laesst sie kaputt aussehen.
 * Schlaegt die Anfrage fehl, geht er zurueck - inklusive des Falls, dass
 * jemand anders den Text inzwischen bearbeitet hat (409). Dann wird neu
 * geladen, statt einen Haken zu behaupten, den der Server nicht kennt.
 */
export async function toggleCheck(noteId: number, box: HTMLElement) {
  // Der zweite Riegel hinter dem Markup: ein Kaestchen aus einem aelteren
  // Render oder aus den Devtools findet ihn trotzdem.
  if (readOnly()) return;
  const note = state.notes.find((n) => n.id === noteId);
  if (!note || !mayCheck(note)) return;

  const line    = parseInt(box.dataset.mdLine ?? '', 10);
  const checked = box.dataset.mdChecked !== '1';
  // Die Zeile, die der Nutzer gesehen hat - sie ist die Gegenprobe zum Index.
  const expect  = splitKeepingLineEndings(note.content)[line * 2];

  // Der eigene Stand kennt die angetippte Zeile gar nicht mehr: dasselbe
  // Ergebnis wie ein 409, nur ohne den Umweg ueber den Server - und
  // ausdruecklich nicht stilles Nichtstun, sonst taete ein Tap einfach nichts.
  if (expect === undefined) {
    await handleCheckConflict();
    return;
  }

  paintCheck(noteId, line, checked);
  acknowledgeCheck(box, { checked });
  vibrate(10);

  try {
    const res = await api.patch(`/notes/${noteId}/check`, { line, checked, expect });
    note.content = res.data.content;
    note.updated_at = res.data.updated_at;
  } catch (err) {
    paintCheck(noteId, line, !checked);
    if ((err as { status?: number }).status === 409) {
      await handleCheckConflict();
    } else {
      showToast(errorSentence(err), 'danger');
      dropGoneNote(err, noteId);
    }
  }
}

async function handleCheckConflict() {
  showToast(t('notes.checkConflict'), 'danger');
  await reloadNotes();
}
