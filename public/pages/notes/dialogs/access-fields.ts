/**
 * Visibility and lock in the editor (#1514, #1602): the fields this person may set, and what
 * they put into the request body.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { mayChangeNoteLock, mayChangeNoteVisibility } from '/shared/note-access.js';
import { hidesPrivacyControls } from '/utils/household.js';
import { viewer } from '../common.ts';
import type { Note } from '../types.ts';

/**
 * Sichtbarkeit und Sperre im Editor (#1514, #1602) - neben Farbe und Nadel,
 * wie bei den Aufgaben nebeneinander: beide beantworten, wer hier was darf.
 *
 * GEZEIGT WIRD NUR, WAS DIESE PERSON STELLEN DARF: die Sichtbarkeit die
 * Autorin, die Sperre Autorin und Admins. Ein Feld, das fehlt, geht auch nicht
 * in den Rumpf - der Server laesst den Bestand stehen.
 *
 * Im Ein-Personen-Haushalt VERBORGEN, NICHT ENTFERNT (dieselbe Regel wie bei
 * den Aufgaben): der Absende-Pfad liest die Knoten, und ein fehlender schriebe
 * den gespeicherten Wert nicht mit.
 */
export function renderAccessFields(note: Note | null) {
  const v = viewer();
  const showVisibility = !note || mayChangeNoteVisibility(note, v);
  const showLock = !note || mayChangeNoteLock(note, v);
  if (!showVisibility && !showLock) return nothing;
  const hidden = hidesPrivacyControls('notes');
  const visibility = note?.visibility === 'private' ? 'private' : 'all';
  return html`${showVisibility ? html`
      <div class="form-group" ?hidden=${hidden}>
        <label class="form-label" for="note-visibility">${t('common.visibility.label')}</label>
        <select class="form-input" id="note-visibility" aria-describedby="note-visibility-hint">
          <option value="all" ?selected=${visibility === 'all'}>${t('common.visibility.all')}</option>
          <option value="private" ?selected=${visibility === 'private'}>${t('common.visibility.private')}</option>
        </select>
        <p class="form-hint" id="note-visibility-hint">${t('common.visibility.hint')}</p>
      </div>` : nothing}${showLock ? html`
      <div class="form-group" ?hidden=${hidden}>
        ${foreign(formSwitchRowHtml({
          label: t('notes.lockedToggle'), checked: Boolean(note?.locked),
          hint: t('notes.lockedHint'), hintId: 'note-locked-hint', attrs: { id: 'note-locked' },
        }))}
      </div>` : nothing}`;
}

/** Was die Felder oben in den Rumpf geben - nur die, die es gibt. */
export function readAccessFields(panel: ParentNode) {
  const out: { visibility?: 'all' | 'private'; locked?: 0 | 1 } = {};
  const visibility = panel.querySelector<HTMLSelectElement>('#note-visibility');
  if (visibility) out.visibility = visibility.value === 'private' ? 'private' : 'all';
  const locked = panel.querySelector<HTMLInputElement>('#note-locked');
  if (locked) out.locked = locked.checked ? 1 : 0;
  return out;
}
