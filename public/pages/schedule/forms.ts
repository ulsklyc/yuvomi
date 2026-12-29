/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { scheduleMod, scheduleHooks } from './state.ts';
import { scheduleErrorMessage } from './errors.ts';
import { formData, formValue } from './form-values.ts';
import { refreshStatistics } from './data.ts';
import { showToast } from '/utils/toast-show.ts';

export async function submitForm(event: Event) {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const data: Record<string, any> = formData(form);
  // Reserviert die Generation dieses Statistik-Ladevorgangs (siehe
  // refreshStatistics()/activateView()) - nur fuer den 'statistics'-Zweig
  // gesetzt, aber ausserhalb von try/catch deklariert, damit der catch-Zweig
  // unten denselben Wert lesen kann.
  let statisticsRequest = null;
  try {
    if (form.dataset.form === 'statistics') {
      statisticsRequest = ++scheduleMod.statisticsRequestId;
      scheduleMod.statistics = {
        ...scheduleMod.statistics,
        userId: Number(formValue(form, 'user_id', data.user_id)),
        monthFrom: formValue(form, 'month_from', data.month_from || scheduleMod.statistics.monthFrom).slice(0, 7),
        monthTo: formValue(form, 'month_to', data.month_to || scheduleMod.statistics.monthTo).slice(0, 7),
        from: formValue(form, 'from', data.from || scheduleMod.statistics.from),
        to: formValue(form, 'to', data.to || scheduleMod.statistics.to),
        entries: [],
        bounds: null,
        loading: true,
        error: false,
      };
      scheduleHooks.renderPage!();
      await refreshStatistics();
      // Ueberholt? Eine juengere Anfrage (Tab-Wechsel, erneutes Absenden) hat
      // den Zaehler inzwischen weitergedreht - ihr Ergebnis zaehlt, nicht
      // dieses.
      if (statisticsRequest === scheduleMod.statisticsRequestId) scheduleHooks.renderPage!();
      return;
    }
    // Kein weiterer Zweig: Anlegen und Bearbeiten laufen in Dialogen (an
    // document.body, nicht in `root`), die ihr Formular selbst verdrahten
    // (saveCreatedSchedule(), saveShiftTypeEdit(), savePatternEdit()). Dieser
    // Delegierte an `root` sieht nur noch den Filter der Auswertung.
  } catch (error) {
    if (form.dataset.form === 'statistics') {
      // Die Flaeche zeigt den Fehler selbst - kein Toast daneben (Critique R19).
      // Eine ueberholte Anfrage schweigt: die juengere entscheidet.
      if (statisticsRequest === scheduleMod.statisticsRequestId) {
        scheduleMod.statistics = { ...scheduleMod.statistics, loading: false, error };
        scheduleHooks.renderPage!();
      }
      return;
    }
    showToast(scheduleErrorMessage(error), 'danger');
  }
}
