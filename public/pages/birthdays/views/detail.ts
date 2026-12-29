/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { openDetailView, leaveDetailTo, assignedRow } from '/components/detail-view/index.ts';
import { pathAccess } from '/utils/module-access.ts';
import { isModuleDisabled } from '/shell/modules.ts';
import { birthDateText } from '/utils/birth-date.ts';
import { state } from '../state.ts';
import { mayChangeBirthday, countdownLabel, dateLabelForKind, kindIcon, kindLabel, photoAvatar, yearCountLabel } from '../common.ts';
import { isBirthdayKind } from '/shared/yearly-day-kinds.ts';
import { reminderReadText } from '../reminders.ts';
import { nameDayReadText } from '../name-day.ts';
import { deleteBirthday } from '../delete.ts';
import { contactSuggestionRow } from '../dialogs/contact-link.ts';
import { openBirthdayModal } from '../dialogs/birthday-form.ts';
import type { Birthday } from '../types.ts';
import { draw } from '/utils/lit-draw.ts';

// --------------------------------------------------------
// Liste + Detail (R10 L5)
// --------------------------------------------------------

/** Die Adresse eines Kontakts: dieselbe wie aus der Suche (`?open=`). */
export function contactHref(id: number) {
  return `/contacts?open=${encodeURIComponent(String(id))}`;
}

/**
 * Darf die Leseansicht zum Kontakt springen? Ein Modul ohne Zugang oder ein
 * haushaltweit abgeschaltetes leitet der Router um - der Knopf fuehrte dann
 * zurueck auf die Uebersicht (Critique R21, D7).
 */
function mayOpenContacts() {
  return !isModuleDisabled('contacts') && pathAccess('/contacts') !== 'none';
}

/**
 * Der Geburtstag in der Detailspalte: dieselben Angaben wie die Leseansicht
 * (birthdayReadHtml), dazu die Auskunft, die die Zeile nur knapp traegt - wann
 * und wie alt. Gebaut aus den Zeilen der geteilten Leseansicht
 * (components/detail-view/index.ts), damit die Spalte aussieht wie in Kontakten.
 */
export function birthdayPaneSections(birthday: Birthday, { onLinked = null }: { onLinked?: ((fresh: Birthday) => void) | null } = {}) {
  const isBirthday = isBirthdayKind(birthday.kind);
  const nameDay = isBirthday ? nameDayReadText(birthday.name_day) : '';
  const nameDayNext = nameDay && Number.isInteger(birthday.name_day_days_until)
    ? `${nameDay} · ${countdownLabel(birthday.name_day_days_until)}` : nameDay;
  return [
    isBirthday ? null : { icon: kindIcon(birthday.kind), label: t('birthdays.kindLabel'), value: kindLabel(birthday.kind) },
    // Das Bild steht seit R18 im Kopf (birthdayDetailHead), gross und immer -
    // auch als Monogramm, wo kein Foto hinterlegt ist.
    // DIE ZEILE "02.11.2026 - Wird in 16 Tagen 41 Jahre alt." ENTFAELLT (R19,
    // Critique 2026-10-16: "das Geburtstagsdetail sagt dasselbe dreimal").
    // Alter und Abstand stehen als Kennzahlen im Kopf, das Datum als seine
    // Unterzeile (birthdayDetailHead).
    // DER WEG ZUM KONTAKT (Critique R21, D7): ein importierter Geburtstag kennt
    // seinen Kontakt (`contact_id`, Migration 90). Wie "Kontakt anzeigen" an
    // einem Geburtstag in Apples Kalender - an der Datumszeile, nicht im Fuss.
    {
      icon: kindIcon(birthday.kind),
      label: dateLabelForKind(birthday.kind),
      value: birthDateText(birthday.birth_date, birthday.year_unknown ?? false),
      action: birthday.contact_id && mayOpenContacts() ? {
        id: 'birthday-detail-contact',
        label: t('birthdays.showContact'),
        icon: 'book-user',
        onClick: () => leaveDetailTo(contactHref(birthday.contact_id!)),
      } : null,
    },
    isBirthday ? contactSuggestionRow(birthday, onLinked) : null,
    assignedRow(birthday.people, t('birthdays.peopleForLabel')),
    isBirthday ? { icon: 'calendar-heart', label: t('birthdays.nameDay'), value: nameDayNext } : null,
    { icon: 'align-left', label: t('birthdays.notesLabel'), value: birthday.notes || '', multiline: true },
    { icon: 'bell', label: t('reminders.offsetLabel'), value: reminderReadText(birthday) },
  ].filter(Boolean);
}

/**
 * Der Kopf der Geburtstags-Leseansicht (components/detail-view/index.ts
 * `headMarkup`, Critique R18): das Bild gross, darunter die zwei Angaben,
 * derentwegen man nachsieht - wie alt und wann. Dieselben Worte wie die
 * Kachel der Uebersicht ("wird 41", "in 26 Tagen": `birthdays.turnsAge`,
 * `countdownLabel`), keine neuen Texte.
 */
export function birthdayDetailHead(birthday: Birthday) {
  const media = document.createElement('div');
  media.className = 'birthday-pane__photo';
  draw(media, photoAvatar(birthday, 'birthday-avatar--pane'));
  const days = birthday.days_until;
  const isBirthday = isBirthdayKind(birthday.kind);
  return {
    media,
    // Das Datum des naechsten Geburtstags, einmal: unter dem Bild, ueber Alter
    // und Abstand (vorher zusaetzlich als erste Zeile darunter, R19).
    // Mit Etikett (Critique R22, a3 Klein): ohne stand "02.11.2026" ueber
    // der Zeile "Geburtsdatum 02.11.1985" - zwei Daten, eins davon namenlos.
    subtitle: birthday.next_birthday
      ? t(isBirthday ? 'birthdays.nextBirthdayOn' : 'birthdays.nextYearlyDayOn', { date: dateText(birthday.next_birthday, { weekday: true }) })
      : '',
    facts: [
      yearCountLabel(birthday),
      Number.isInteger(days) ? countdownLabel(days) : '',
    ],
  };
}

/** Zeichnet den Geburtstag in die Spalte; `false` = gibt es nicht (mehr). */
export function renderBirthdayPane(id: string, body: HTMLElement) {
  const birthday = state.birthdays.find((item) => String(item.id) === String(id));
  if (!birthday) return false;
  const ro = !mayChangeBirthday(birthday);
  openDetailView({
    title: birthday.name,
    key: `birthday:${birthday.id}`,
    head: birthdayDetailHead(birthday),
    pane: body,
    sections: birthdayPaneSections(birthday),
    // Nur-lesen: kein Loeschen, kein Bearbeiten - der Zustand bleibt lesbar.
    actions: ro ? [] : [{
      id: 'birthday-detail-delete',
      label: t('common.delete'),
      variant: 'danger-outline',
      icon: 'trash-2',
      align: 'start',
      onClick: () => deleteBirthday(birthday.id),
    }],
    edit: ro ? undefined : {
      label: t('common.edit'),
      title: t('birthdays.editTitle'),
      mount: () => {},
      standalone: () => openBirthdayModal({ mode: 'edit', birthday }),
    },
  });
  return undefined;
}

/**
 * Der Geburtstag als Leseblatt unter der Schwelle (R17, E7).
 *
 * ZEILENTIPP OEFFNET DETAILS, NICHT DAS FORMULAR. Am Telefon ging der Tipp
 * bisher direkt in den Editor - als einzige Liste neben Kalender (Leseblatt,
 * Bearbeiten primaer im Fuss) und Kontakten (Leseblatt). Wer nur nachsehen
 * will, wie alt jemand wird, stand in einem Formular mit offener Tastatur.
 * Dieselben Zeilen wie die Detailspalte (`birthdayPaneSections`), dieselbe
 * Fussordnung wie der Termin: Loeschen zurueckgenommen am Anfang, Bearbeiten
 * als Primaerknopf am Ende (Daumenzone, DESIGN.md "Das Leseblatt").
 *
 * Bearbeiten ist eine `action` und kein `edit.mount`: der Editor ist ein
 * eigener Dialog mit Bild-Upload und eigener Fusszeile (`openBirthdayModal`),
 * kein Formular, das sich in ein fremdes Blatt setzen liesse. Das Blatt geht
 * zu, der Fokus kehrt auf die Zeile zurueck, und von dort oeffnet der Editor -
 * sein Schliessen landet deshalb wieder auf der Zeile.
 *
 * Nur mit dem Recht an diesem Eintrag: sonst bleibt die Leseansicht
 * `openBirthdayReadModal` der Weg (openBirthdayModal entscheidet).
 */
export function openBirthdaySheet(birthday: Birthday) {
  if (!mayChangeBirthday(birthday)) { openBirthdayModal({ mode: 'edit', birthday }); return; }
  // Nach dem Verknuepfen (D7) steht das Blatt mit dem frischen Eintrag neu:
  // der Hinweis geht, "Kontakt anzeigen" kommt, und Bearbeiten oeffnet den
  // Editor mit der Verknuepfung statt mit dem Stand beim Oeffnen.
  let current = birthday;
  const onLinked = (fresh: Birthday) => {
    current = fresh;
    view?.update(birthdayPaneSections(fresh, { onLinked }));
  };
  const view = openDetailView({
    title: birthday.name,
    key: `birthday:${birthday.id}`,
    head: birthdayDetailHead(birthday),
    size: 'md',
    sections: birthdayPaneSections(birthday, { onLinked }),
    actions: [{
      id: 'birthday-detail-delete',
      label: t('common.delete'),
      variant: 'danger-outline',
      icon: 'trash-2',
      align: 'start',
      onClick: async ({ close }: { close: (options?: { force?: boolean }) => unknown }) => {
        await close({ force: true });
        deleteBirthday(birthday.id);
      },
    }, {
      id: 'detail-view-edit',
      label: t('common.edit'),
      variant: 'primary',
      icon: 'pencil',
      onClick: async ({ close }: { close: (options?: { force?: boolean }) => unknown }) => {
        await close({ force: true });
        // Der Editor merkt sich beim Oeffnen, wo der Fokus steht - das muss
        // die Zeile sein, nicht <body> zwischen zwei Dialogen.
        state._container?.querySelector<HTMLElement>(`[data-open="${birthday.id}"]`)?.focus();
        openBirthdayModal({ mode: 'edit', birthday: current });
      },
    }],
  });
}
