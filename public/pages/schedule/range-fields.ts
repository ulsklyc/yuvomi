/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { t } from '/i18n.js';
import { reportFieldError } from '/components/form-feedback.ts';

/* VON UND BIS EINES ZEITRAUMS (#1777).
 *
 * Drei Dialoge fragen einen Zeitraum ab: "Eintrag hinzufuegen" (range_from /
 * range_to, fuer Abweichung UND Zusatzschicht dasselbe Feldpaar) und die
 * beiden Bearbeiten-Dialoge (from / to). In keinem folgte "Bis", wenn "Von"
 * daran vorbeizog: Von 08.10., Bis blieb 07.10., der Server sagte 400 und der
 * Toast zeigte seinen englischen Satz.
 *
 * Zwei Haelften, beide noetig: (1) "Bis" zieht mit, sobald "Von" es ueberholt -
 * das ist der haeufige Weg, und er hinterlaesst einen Einzeltag, den Normalfall
 * dieser Dialoge. (2) Wer "Bis" danach selbst vor "Von" setzt, bekommt die
 * Absage AM FELD, bevor etwas gesendet wird. Datumsschluessel (YYYY-MM-DD)
 * vergleichen sich als Text richtig. */
const RANGE_FIELD_PAIRS = [['range_from', 'range_to'], ['from', 'to']];

function rangeFields(form: Element | null | undefined) {
  for (const [fromName, toName] of RANGE_FIELD_PAIRS) {
    const from = form?.querySelector<HTMLInputElement>('[name="' + fromName + '"]');
    const to = form?.querySelector<HTMLInputElement>('[name="' + toName + '"]');
    if (from && to) return { from, to, fromName, toName };
  }
  return null;
}

const rangeReversed = (from: string | null | undefined, to: string | null | undefined): boolean => Boolean(from && to && from > to);

/**
 * "Bis" folgt "Von". Der Datepicker meldet `change` an sich selbst.
 *
 * DIE MELDUNG AN "BIS" GEHT MIT. reportFieldError() raeumt sie erst ab, wenn
 * "Bis" SELBST `input` oder `change` meldet. Wer den verkehrten Zeitraum
 * ueber "Von" richtigstellt, fasst "Bis" nie an, und der Setter `to.value =`
 * meldet nichts: Meldung und `aria-invalid="true"` blieben auf einem
 * gueltigen Feld stehen. Deshalb meldet "Bis" hier `change`, sobald sich sein
 * Wert durch das Mitziehen geaendert hat oder seine Meldung nicht mehr stimmt -
 * dasselbe Ereignis, das der Datepicker nach einer Eingabe schickt.
 */
export function wireRangeFollow(form: Element | null | undefined): void {
  const fields = rangeFields(form);
  if (!fields) return;
  fields.from.addEventListener('change', () => {
    const followed = rangeReversed(fields.from.value, fields.to.value);
    if (followed) fields.to.value = fields.from.value;
    const staleError = fields.to.getAttribute?.('aria-invalid') === 'true';
    if (followed || staleError) fields.to.dispatchEvent?.(new Event('change', { bubbles: true }));
  });
}

/**
 * Die Pruefung des Dialogs vor dem Senden: true, wenn der Zeitraum verkehrt
 * herum steht - dann traegt "Bis" die Meldung und nichts geht raus. Gelesen
 * wird, was das Formular SENDEN wuerde (`data`): im Modus "Muster" ist das
 * Feldpaar `disabled` und fehlt dort.
 */
export function reportReversedRange(form: Element | null | undefined, data: Record<string, unknown> | null | undefined): boolean {
  const fields = rangeFields(form);
  if (!fields || !rangeReversed(data?.[fields.fromName] as string | null | undefined, data?.[fields.toName] as string | null | undefined)) return false;
  reportFieldError(fields.to, t('schedule.rangeOrderError'));
  return true;
}
