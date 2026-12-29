/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { api } from '/api.js';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { collapseRow } from '/utils/list-motion.ts';
import { isBirthdayKind, normalizeYearlyDayKind } from '/shared/yearly-day-kinds.ts';
import { state } from './state.ts';
import { mayChangeBirthday } from './common.ts';
import { updateBirthdayBadge } from './data.ts';
import { renderList } from './views/list.ts';
import { showToast } from '/utils/toast-show.ts';

// Löschen mit Undo statt Bestätigungsdialog: ein Geburtstag ist ein Datum ohne
// Verlauf und hängt an nichts, was mitgelöscht würde. Damit folgt das Modul
// demselben Modell wie Notizen, Kontakte und Rezepte; die Vorab-Bestätigung
// bleibt nur, wo Löschen kaskadiert.
//
// scheduleUndoableDelete hält den Server-Delete bis zum Ablauf des Undo-
// Fensters zurück. Das frühere deleteWithUndo löschte sofort und stellte bei
// Undo nur den lokalen State wieder her — der Eintrag war serverseitig weg und
// verschwand beim nächsten Reload still.
export function deleteBirthday(id: number) {
  const index = state.birthdays.findIndex((b) => b.id === id);
  if (index === -1) return;
  const birthday = state.birthdays[index];
  if (!mayChangeBirthday(birthday)) return;

  state.birthdays = state.birthdays.filter((b) => b.id !== id);
  updateBirthdayBadge();
  // Die Zeile klappt aus, die Nachbarn ruecken nach - erst dann steht die
  // Liste ohne sie neu. Der Zustand ist schon geaendert: ein Neuzeichnen, das
  // dazwischenkommt, zeigt dasselbe Ergebnis nur ohne die Bewegung.
  const owner = state._container;
  const row = owner?.querySelector(`#birthdays-list .swipe-row[data-swipe-id="${id}"]`) ?? null;
  collapseRow(row).then(() => { if (state._container === owner) renderList({ motion: true }); });

  scheduleUndoableDelete({
    message: t(isBirthdayKind(normalizeYearlyDayKind(birthday.kind)) ? 'birthdays.deletedToast' : 'birthdays.yearlyDayDeletedToast'),
    commit: async ({ keepalive }) => {
      try {
        await api.delete(`/birthdays/${id}`, { keepalive });
      } catch (err) {
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): ein anderes Haushaltsmitglied
        // war schneller. Geburtstage haben keine Sichtbarkeit - die 404 heisst
        // nur "gibt es nicht mehr". Kein Toast, die Zeile kommt nicht zurueck.
        if (!isAlreadyDeleted(err, 'birthdays_birthday_not_found')) throw err;
      }
    },
    restore: (err) => {
      state.birthdays = [
        ...state.birthdays.slice(0, index),
        birthday,
        ...state.birthdays.slice(index),
      ];
      updateBirthdayBadge();
      if (state._container === owner) renderList({ motion: true });
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}
