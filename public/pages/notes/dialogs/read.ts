/**
 * The note for someone who may not change it (`notes: read`, a locked or foreign note): the
 * reading view, nothing else.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { openModal as openSharedModal } from '/components/modal/index.ts';
import { draw } from '/utils/lit-draw.ts';
import { readOnly } from '../common.ts';
import { renderNoteReadHtml } from '../views/read.ts';
import type { Note } from '../types.ts';

/**
 * Der Zettel bei `notes: read`: Leseansicht, sonst nichts.
 *
 * Warum ein eigener Dialog und nicht der bestehende mit abgeschalteten Teilen:
 * jedes Stueck des Editor-Dialogs SCHREIBT - der Umschalter fuehrt in den
 * Editor, die Fusszeile speichert und loescht, das Kategorie-Feld legt
 * Kategorien an. Uebrig blieben die Leseansicht und der Titel, und genau die
 * baut dieser Dialog. Ein Reiter „Bearbeiten", der auf ein 403 fuehrt, ist ein
 * Versprechen; ein `disabled`-Reiter waere dasselbe Versprechen mit Grauschleier.
 *
 * Die Kaestchen der Checkliste gehen durch CHECKLIST_OPTS() und sind damit hier
 * ZEICHEN statt Bedienelemente (`stateLabels`) - deshalb steht `live` auch im
 * Nur-lesen-Fall auf `true`: der Schalter entscheidet nur, OB die Optionen
 * mitgehen, welche es sind, entscheidet das Recht.
 */
export function openNoteReadModal(note: Note) {
  // Fremde Notiz ohne Recht (R23, D5): der Grund steht im Dialog, statt dass
  // der Bearbeiten-Reiter still fehlt.
  const foreign = !readOnly() && note.creator_name
    ? html`<p class="form-hint note-read__owner">${t('common.foreignReadOnlyHint', { name: note.creator_name })}</p>`
    : nothing;
  const view = html`
    <div class="note-modal" data-view="read" data-note-id="${note.id}" style="--note-color:${note.color};">
      <div class="note-read-view" data-pane="read" tabindex="-1">
        ${foreign}
        ${renderNoteReadHtml(note.content, { live: true, categories: note.categories || [], note })}
      </div>
    </div>`;
  openSharedModal({
    title: note.title && note.title.trim() ? note.title : t('notes.viewNote'),
    size: 'lg',
    mount: (body: HTMLElement) => draw(body, view),
    onSave(panel: HTMLElement) {
      window.lucide?.createIcons({ el: panel });
    },
  });
}
