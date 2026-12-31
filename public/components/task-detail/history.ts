/**
 * Module: when a series was last done (phase 4, R3, lit-html)
 * Purpose: the last completions of the whole chain, loaded once the view stands.
 * Dependencies: /api.js, /utils/day-label.ts, /shared/timezone.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t, formatTime } from '/i18n.js';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { historyDayLabel } from '/utils/day-label.ts';
import type { DetailTask, TaskCompletion } from './types.ts';

/** A sentence in place of the list: loading, nothing yet, not to be had. */
const note = (text: string) => html`<p class="detail-history__empty">${text}</p>`;

/**
 * Eine Erledigung.
 *
 * Dieselbe Person wie im Haushaltsverlauf: wer es getan hat, und ohne
 * Benennung wer abgehakt hat (#1205). Stuende hier weiter `user_name`,
 * nennten zwei Ansichten desselben Vorgangs zwei verschiedene Namen.
 *
 * UND DERSELBE ZUSATZ, wenn abhakende und erledigende Person
 * auseinanderfallen. Nur `person_name` zu zeigen hiess, dass dieselbe
 * Zeile im Haushaltsverlauf "Lea - abgehakt von Mama" ist und hier bloss
 * "Lea": genau die Auskunft, die diese Aenderung neu aufbewahrt, ginge in
 * der einen der beiden Ansichten wieder verloren (Review Runde 1).
 */
function completion(entry: TaskCompletion) {
  const who = entry.person_name
    || (entry.source === 'caldav' ? t('tasks.historyViaSync') : t('tasks.historyUnknownMember'));
  const tickedByAnother = entry.done_by_user_id && entry.done_by_user_id !== entry.user_id;
  return html`<p class="detail-history__row"><span class="detail-history__when">${
    `${historyDayLabel(zonedDateKey(entry.completed_at))}, ${formatTime(entry.completed_at)}`}</span><span class="detail-history__who">${who}</span>${
    tickedByAnother ? html`<span class="detail-history__by">${t('tasks.historyTickedBy', { name: entry.user_name || t('tasks.historyUnknownMember') })}</span>` : nothing}</p>`;
}

/**
 * „Zuletzt erledigt" für die Detailansicht - über die ganze Wiederholungskette,
 * nicht nur für die Instanz, die gerade offen daliegt.
 *
 * Nachgeladen statt mitgeliefert: die Aufgabenliste holt Dutzende Zeilen, und
 * eine Historie an jeder davon wäre Ladearbeit für eine Zeile, die man erst
 * beim Öffnen sieht.
 */
export function seriesHistoryNode(task: Pick<DetailTask, 'id'>) {
  // Ohne eigene Ueberschrift: die Detailzeile traegt ihr Label schon, und eine
  // zweite daneben saehe aus wie ein zweiter Abschnitt.
  const [list] = elementsOf(html`<div class="detail-history">${note(t('common.loading'))}</div>`);
  api.get(`/tasks/${task.id}/completions?limit=10`).then((res: { data?: TaskCompletion[] }) => {
    const entries = res.data ?? [];
    draw(list, entries.length ? html`${entries.map(completion)}` : note(t('tasks.historySeriesEmpty')));
  }).catch(() => draw(list, note(t('tasks.historySeriesLoadError'))));
  return list;
}
