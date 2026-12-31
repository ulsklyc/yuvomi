/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { openModal as openSharedModal } from '/components/modal/index.ts';
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import { dialogBody, dateLabelForKind, kindIcon, kindLabel } from '../common.ts';
import { isBirthdayKind } from '/shared/yearly-day-kinds.ts';
import { readRowHtml } from '/utils/read-row.ts';
import { birthDateText } from '/utils/birth-date.ts';
import type { Birthday } from '../types.ts';
import { birthdayPreviewHtml } from './form-parts.ts';
import { reminderReadText } from '../reminders.ts';
import { nameDayReadText } from '../name-day.ts';

// --------------------------------------------------------
// Leseansicht bei `calendar: read` (#1348)
// --------------------------------------------------------

/**
 * Was der Editor zeigt, ohne ein einziges Bedienelement: Bild, Geburtsdatum,
 * Namenstag, Notiz und Erinnerung. Der Name steht im Titel des Dialogs, wie
 * der Titel des Zettels in notes.js. Die zwei Hinweissaetze des Editors
 * (Kalender, Namenstag) erklaeren das Ausfuellen und bleiben weg.
 */
function birthdayReadHtml(birthday: Birthday) {
  const isBirthday = isBirthdayKind(birthday.kind);
  return html`
    <div class="birthday-modal birthday-modal--read" data-view="read" data-birthday-id=${birthday.id}>
      <div class="birthday-modal__identity">
        <div class="birthday-modal__photo-wrap" aria-hidden="true">
          <span class="birthday-avatar-editor birthday-avatar-editor--static">
            ${birthdayPreviewHtml(birthday.name, birthday.photo_data || null)}
          </span>
        </div>
        <div class="birthday-modal__fields detail-view">
          <div class="detail-view__rows">
            ${isBirthday ? '' : foreign(readRowHtml({ icon: kindIcon(birthday.kind), label: t('birthdays.kindLabel'), value: kindLabel(birthday.kind) }))}
            ${foreign(readRowHtml({ icon: kindIcon(birthday.kind), label: dateLabelForKind(birthday.kind), value: birthDateText(birthday.birth_date, birthday.year_unknown ?? false) }))}
            ${(birthday.people?.length ?? 0) > 0
              ? foreign(readRowHtml({
                  icon: birthday.people!.length > 1 ? 'users' : 'user',
                  label: t('birthdays.peopleForLabel'),
                  value: birthday.people!.map((p) => p.display_name).filter(Boolean).join(', '),
                }))
              : ''}
            ${isBirthday ? foreign(readRowHtml({ icon: 'calendar-heart', label: t('birthdays.nameDay'), value: nameDayReadText(birthday.name_day) })) : ''}
            ${foreign(readRowHtml({ icon: 'align-left', label: t('birthdays.notesLabel'), value: birthday.notes || '', multiline: true }))}
            ${foreign(readRowHtml({ icon: 'bell', label: t('reminders.offsetLabel'), value: reminderReadText(birthday) }))}
          </div>
        </div>
      </div>
    </div>`;
}

/**
 * Der Geburtstag bei `calendar: read`: Leseansicht, sonst nichts.
 *
 * DIESELBE BAUART WIE DER ZETTEL (`openNoteReadModal` in notes.js, #1311): ein
 * eigener Dialog statt des Editors mit abgeschalteten Teilen, denn jedes Stueck
 * des Editors schreibt - das Bild laedt hoch und loescht, die Felder speichern,
 * die Fusszeile loescht. Ein `disabled`-Formular waere das Versprechen mit
 * Grauschleier. Kein Fusszeilen-Knopf: es gibt nichts zu tun, das X schliesst.
 */
export function openBirthdayReadModal(birthday: Birthday) {
  openSharedModal({
    title: birthday.name,
    size: 'md',
    mount: dialogBody(birthdayReadHtml(birthday)),
    onSave(panel) {
      window.lucide?.createIcons({ el: panel });
    },
  });
}
