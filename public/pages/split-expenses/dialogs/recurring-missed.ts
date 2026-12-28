/**
 * The question about missed dates when resuming or back-dating a series.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { askOverModal } from '/components/modal/index.ts';
import { missedDatesChoice, type MissedAnswer } from '/components/missed-dates-choice.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { nextRunNotBefore } from '/shared/interval-date.ts';
import type { SplitRecurring } from '../types.ts';

/**
 * DIE FRAGE BEIM FORTSETZEN - ein eigener Dialog mit zwei beschrifteten
 * Antworten, in der Bauart der Reichweiten-Frage des Kalenders
 * (`recurringScopeChoice`): gestapelte Knoepfe, darunter "Abbrechen".
 *
 * Zuerst war es der geteilte Auswahldialog. Dessen Bestaetigen-Knopf heisst
 * "Speichern", was hier nichts sagt, und das Select kuerzte die laengere
 * Antwort im schmalen Dialog. Jetzt nennt ein Satz, wie viele Termine seit
 * wann versaeumt wurden, und jeder Knopf sagt selbst, was er tut und ab
 * welchem Tag - der Text bricht um, statt gekuerzt zu werden.
 *
 * "Ab <naechster Termin> fortsetzen" steht zuerst und ist der Hauptknopf: es
 * ist die Vorgabe des Servers (`missed: skip`). Beide Daten kommen vom Server
 * (`resume_date` rechnet er mit der Rechnung des Buchungslaufs).
 *
 * Loest zu 'skip' | 'book' | null. Escape, X, Overlay und "Abbrechen" liefern
 * null - die Serie bleibt dann pausiert.
 */
export function recurringResumeChoice(recurring: SplitRecurring): Promise<MissedAnswer> {
  return recurringMissedChoice({
    title: t('splitExpenses.recurring.missedQuestion'),
    detail: t('splitExpenses.recurring.missedDetail', { count: recurring.missed_count, date: dateText(recurring.next_run_date) }),
    skipLabel: t('splitExpenses.recurring.missedSkip', { date: dateText(recurring.resume_date) }),
    from: recurring.next_run_date,
  });
}

/**
 * Der Dialog hinter beiden Fragen nach versaeumten Terminen: beim Fortsetzen
 * (`recurringResumeChoice`) und beim Anlegen oder Verlegen auf ein Datum vor
 * heute (`recurringPastDateChoice`, #1748). Gleich gebaut, damit dieselbe
 * Entscheidung gleich aussieht: der Satz, "ab dem naechsten Termin" als
 * Hauptknopf (die Vorgabe `missed: skip`), "ab `from` nachbuchen", Abbrechen.
 * Der Dialog selbst: components/missed-dates-choice.ts, auch fuer Abos (#1233).
 */
function recurringMissedChoice({ title, detail, skipLabel, from }: { title: string, detail: string, skipLabel: string, from: string }): Promise<MissedAnswer> {
  return missedDatesChoice({ title, detail, skipLabel, bookLabel: t('splitExpenses.recurring.missedBook', { date: dateText(from) }) });
}

/**
 * DIE FRAGE BEIM ANLEGEN UND VERLEGEN (#1748). Ein Termin vor heute buchte
 * frueher still nach: der stuendliche Lauf holte je Lauf einen versaeumten
 * Termin auf, eine Serie mit Start im Januar 2024 wurde einen Tag lang
 * stuendlich zur Ausgabe. Jetzt fragt der Dialog wie beim Fortsetzen.
 *
 * Gefragt wird nur, wenn der Aufruf den Termin SENDET (neu angelegt oder
 * verlegt), die Serie nicht pausiert ist (das Fortsetzen fragt dann selbst)
 * und vor heute wirklich ein Termin liegt. Zahl und naechster Termin kommen aus
 * `nextRunNotBefore`, derselben Datei, mit der der Server bei `missed: skip`
 * weiterstellt, mit dem Ankertag des eingegebenen Datums wie dort.
 *
 * Loest zu undefined (keine Frage), 'skip' | 'book' oder null (abgebrochen:
 * der Dialog bleibt offen, nichts wird gesendet). Die Frage steht ueber dem
 * Formular (`askOverModal`), das danach mit seiner Eingabe zurueckkommt.
 */
export async function recurringPastDateChoice(now: { next_run_date?: string | null, frequency: string }, payload: { next_run_date?: string | null }, recurring: SplitRecurring | null): Promise<MissedAnswer | undefined> {
  if (recurring && (payload.next_run_date === undefined || recurring.paused_at)) return undefined;
  const date = String(now.next_run_date || '');
  const today = todayKey();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(date < today)) return undefined;
  const next = nextRunNotBefore(date, now.frequency, today, Number(date.slice(8, 10)));
  if (!next.skipped) return undefined;
  const answer = await askOverModal(() => recurringMissedChoice({
    title: t('splitExpenses.recurring.pastQuestion'),
    detail: t('splitExpenses.recurring.pastDetail', { count: next.skipped, date: dateText(date) }),
    skipLabel: t('splitExpenses.recurring.pastSkip', { date: dateText(next.date) }),
    from: date,
  }));
  return answer === 'skip' || answer === 'book' ? answer : null;
}
