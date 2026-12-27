/**
 * Module: the rows of the task read view (phase 4, R3, lit-html)
 * Purpose: which row stands for which field, in which order, and the small ones drawn here:
 *          priority, tags, documents, reminder, rotation, creator, and the head.
 * Dependencies: ./subtasks.ts, ./comments.ts, ./note.ts, ./history.ts, /utils/task-fields.ts,
 *               ./tap-link.ts, /components/detail-view/index.ts (visibilityRow)
 */
import { html, nothing } from 'lit-html';
import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { elementsOf } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { visibilityRow } from '/components/detail-view/index.ts';
import { recurrenceRow } from '/rrule-ui.ts';
import { parseRemindAtAsUtc } from '/utils/reminder-offset.ts';
import { isSoloHousehold } from '/utils/household.ts';
import { pathAccess } from '/utils/module-access.ts';
import {
  syncedListLabel, FALLBACK_CATEGORY, PRIORITY_LABELS, STATUS_LABELS,
  isArchived, catLabel, normalizeTagList,
  docMime, docHref, docIcon, formatDueDate, routineDueText, repeatsElsewhere,
} from '/utils/task-fields.ts';
import { routineMovesOn } from '/shared/routine.ts';
import { commentsNode } from './comments.ts';
import { seriesHistoryNode } from './history.ts';
import { descriptionNode } from './note.ts';
import { subtaskListNode } from './subtasks.ts';
import { tapLinkNode } from './tap-link.ts';
import type { DetailHead, DetailRow, DetailSection } from '/components/detail-view/index.ts';
import type { DetailTask, LinkedDocument, TaskDetailContext, TaskDocument, TaskReminders } from './types.ts';

/**
 * Die Prioritaet als WERT, nicht als Etikett (Critique R24, G2-Aufgaben-P2-2).
 * Hier stand `.priority-badge` - das Etikett der Metazeile (13px, sekundaer) -
 * mitten unter Werten in Body 17: "Offen", "Haushalt", und dazwischen "Hoch"
 * zwei Stufen kleiner. Der Punkt bleibt die Rangmarke, der Text ist ein Wert
 * wie jeder andere in der Leseansicht (`.detail-priority`, tasks.css).
 */
function priorityNode(priority: string | null | undefined) {
  if (!priority || priority === 'none') return null;
  return elementsOf(html`<span class="detail-priority"><span class="${`priority-dot priority-dot--${priority}`}"></span>${
    (PRIORITY_LABELS() as Record<string, string>)[priority] ?? priority}</span>`)[0];
}

/** Tags als Chips. In der Leseansicht benennen sie, sie filtern nicht. */
function tagChipsNode(tags: string[] | null | undefined) {
  const names = normalizeTagList(tags) as string[];
  if (!names.length) return null;
  return elementsOf(html`<div class="detail-chips">${names.map((name) => html`<span class="tag task-tag">${name}</span>`)}</div>`)[0];
}

/** Ein Bild als Vorschau. `loading` steht vor `src`: sonst laedt Safari sofort statt faul (#2048). */
const documentPreview = (doc: LinkedDocument) => html`<a class="task-detail__doc-preview" href="${safeUrl(docHref(doc))}" target="_blank" rel="noopener" title="${doc.name || ''}"><img
  loading="lazy" alt="${doc.name || ''}" src="${safeUrl(`/api/v1/documents/${doc.id}/preview`)}"></a>`;

const documentChip = (doc: LinkedDocument) => html`<a class="task-doc-chip" href="${safeUrl(docHref(doc))}" target="_blank" rel="noopener"><i
  class="task-doc-chip__icon icon-sm" data-lucide="${docIcon(doc)}" aria-hidden="true"></i><span class="task-doc-chip__name">${doc.name || doc.original_name || String(doc.id)}</span></a>`;

/**
 * Verknüpfte Dokumente in der Leseansicht (#733).
 *
 * Zwei Korrekturen an einer Stelle: Die alte Fassung las `doc.title` und
 * `doc.filename` - beides Felder, die ein Dokument nie hatte (es heißt `name`
 * bzw. `original_name`), und sie bekam ohnehin nie eine Liste, weil die API das
 * Feld gar nicht füllte. Die Zeile war also doppelt leer.
 *
 * Bilder stehen als Vorschau statt als Wort: an einer Aufgabe hängt meist ein
 * abfotografierter Zettel, und ein Dateiname beantwortet die Frage nicht, wegen
 * der man das Foto angehängt hat. Alles andere bleibt ein Chip mit Link.
 *
 * Ohne Leserecht auf die Dokumente liefert der Server `documents: null` (#1358)
 * und die Zeile faellt weg; bei `documents: none` fragt sie das Recht selbst,
 * wie attachmentLinksNode, denn jeder Link ginge dort ins 403. Ein Eintrag ohne
 * ID wird nie zu einem Link auf `/documents/null`.
 */
export function documentListNode(docs: TaskDocument[] | null | undefined) {
  if (pathAccess('/documents') === 'none') return null;
  const list = (Array.isArray(docs) ? docs : []).filter((doc) => doc?.id) as LinkedDocument[];
  if (!list.length) return null;
  const images = list.filter((doc) => docMime(doc).startsWith('image/'));
  const rest = list.filter((doc) => !docMime(doc).startsWith('image/'));
  return elementsOf(html`<div class="task-detail__docs">${
    images.length ? html`<div class="task-detail__doc-previews">${images.map(documentPreview)}</div>` : nothing}${rest.map(documentChip)}</div>`)[0];
}

/** Erinnerung im Klartext, aus dem gespeicherten Zeitpunkt. */
function taskReminderSummary(reminders: TaskReminders) {
  const list: Array<{ remind_at?: string | null }> = Array.isArray(reminders) ? reminders : (reminders ? [reminders] : []);
  return list
    .map((r) => {
      if (!r?.remind_at) return '';
      const at = parseRemindAtAsUtc(r.remind_at);
      return `${dateText(at)} ${formatTime(at)}`.trim();
    })
    .filter(Boolean)
    .join(', ');
}

/**
 * Der Kopf der Aufgaben-Leseansicht (components/detail-view/index.ts
 * `headMarkup`): wann sie faellig ist, in den Worten der Liste ("Heute
 * faellig", "Ueberfaellig · 11.08."), und wer sie hat - als Avatare mit Namen.
 */
export function taskDetailHead(task: DetailTask): DetailHead {
  const closed = task.status === 'done' || isArchived(task);
  const due = task.is_routine && !closed ? routineDueText(task.due_date) : formatDueDate(task.due_date, task.due_time, closed);
  return {
    subtitle: due?.label ?? '',
    subtitleLabel: t('tasks.dueDateLabel'),
    people: task.assigned_users ?? [],
    peopleLabel: t('tasks.assignedLabel'),
  };
}

/**
 * Die Rotationszeile der Leseansicht: "Rotation: Abloesung - als naechstes:
 * Leon". Der Nachfolger steht schon am Task (`rotation_next_user`): der Server
 * loest ihn an genau derselben Stelle auf, die auch die naechste Instanz
 * vergibt (nextRotationEntry in server/services/task-rotation.js) -
 * Positionszeiger, uebersprungene Abgaenge und das Ueberspringen
 * deaktivierter Mitglieder (#1381) stecken alle in dieser einen Rechnung. Ein
 * zweiter Nachbau im Client waere eine zweite Quelle der Wahrheit mit eigener
 * Irrtumsmoeglichkeit. Keine erfundene Prognose - ein Name, der nicht da
 * steht, ist schlechter als keiner, weil ihn jemand als Zusage liest.
 */
export function rotationDetailRow(task: DetailTask, ctx: Pick<TaskDetailContext, 'users'>): DetailRow {
  const row = { icon: 'users', label: t('tasks.rotationLabel'), value: '' };
  // Nur die feste Reihenfolge (upstream #1763); ein Modus aus einer anderen
  // Welt: eher schweigen als raten.
  if (task?.rotation_mode !== 'round_robin') return row;
  const pool = Array.isArray(task?.rotation_pool) ? task.rotation_pool.map(Number) : [];
  if (pool.length < 2) return row; // zu kleiner Pool: keine Rotation, keine Zeile
  const modeLabel = t('tasks.rotationModeRoundRobin');
  const nextId = Number(task.rotation_next_user);
  const name = Number.isInteger(nextId)
    ? (ctx?.users ?? []).find((u) => Number(u?.id) === nextId)?.display_name
    : null;
  // Ohne aufgeloestes Mitglied (geloeschter Account, ferne Serie) bleibt die
  // Vorhersage weg - der Modus ist die Antwort, ein "#7" waere Raten.
  const value = name ? t('tasks.rotationNext', { mode: modeLabel, name }) : modeLabel;
  return { ...row, value };
}

/**
 * Ersteller (#2451): wer hat diese Aufgabe angelegt, und wann? Die Daten
 * lagen immer vor (created_by ist NOT NULL), wurden aber nie angezeigt.
 * Nützlich in Haushalten, wo Kinder Aufgaben erstellen. Hinter derselben
 * Einstellung wie die Karte in tasks.js (Review zu #2451): aus heisst
 * aus, und ein Ein-Personen-Haushalt hat ohnehin nur einen Ersteller.
 * Eigene Funktion, damit test:tasks-creator die Regel am Rueckgabewert misst.
 *
 * @param {{ created_by_name?: string | null, created_at?: string }} task
 * @param {{ showCreator?: boolean }} ctx
 */
export function creatorDetailRow(task: Pick<DetailTask, 'created_by_name' | 'created_at'>, ctx: { showCreator?: boolean }): DetailRow | null {
  return ctx.showCreator && task.created_by_name && !isSoloHousehold()
    ? { icon: 'user-pen', label: t('tasks.createdByLabel'),
        value: `${task.created_by_name} · ${dateText(task.created_at)}` }
    : null;
}

export function renderTaskDetail(task: DetailTask, reminders: TaskReminders = [], ctx: TaskDetailContext): DetailSection[] {
  return [
    { icon: 'circle-dot', label: t('tasks.statusLabel'), value: (STATUS_LABELS() as Record<string, string>)[task.status] ?? task.status },
    // Eigene Zeile statt eines Ersatzes für den Status: die Ablage sagt etwas
    // ANDERES als „offen/erledigt", nicht dasselbe anders (#688).
    { icon: 'archive', label: t('tasks.archivedLabel'), value: isArchived(task) ? dateText(task.archived_at) : '' },
    { icon: 'flag', label: t('tasks.priorityLabel'), node: priorityNode(task.priority) },
    // Nur wenn gesetzt - eine Zeile "nicht gesperrt" an jeder Aufgabe waere
    // Rauschen. Die leere `value` blendet die Zeile aus (#830).
    { icon: 'lock', label: t('tasks.lockedLabel'), value: task.locked ? t('tasks.lockedDetail') : '' },
    // FAELLIGKEIT und PERSONEN stehen seit R18 im Kopf (taskDetailHead): "Heute
    // faellig" als die eine Angabe ueber den Zeilen, die Personen als Avatare.
    { icon: 'calendar-clock', label: t('tasks.startDateLabel'), value: task.start_date ? dateText(task.start_date) : '' },
    recurrenceRow(task.recurrence_rule, {
      fromCompletion: task.is_routine ? !routineMovesOn(task.recurrence_rule ?? '') : !!task.recurrence_from_completion,
    }),
    { icon: 'rotate-cw', label: t('tasks.routineToggle'), value: task.is_routine ? t('tasks.routineHint') : '' },
    // Eine Serie, deren Regel eine andere App fuehrt (#2506): abhaken nur dort,
    // die Zeile sagt warum, bevor jemand es hier versucht.
    // Eine Serie mit abbildbarer Regel fuehrt Yuvomi weiter und hakt sie hier ab
    // (`repeatsElsewhere`); die Zeile darueber zeigt dann ihre Regel.
    { icon: 'repeat', label: t('tasks.foreignSeries'), value: repeatsElsewhere(task) ? t('tasks.foreignSeriesDetail') : '' },
    // Rotation direkt unter der Wiederholung, an die sie gehoert: Modus und - 
    // bei Abloesung - der naechste Empfaenger, aus denselben Werten wie der
    // Server (rotationDetailRow erklaert, warum nur dort als Name).
    rotationDetailRow(task, ctx),
    { icon: 'folder', label: t('tasks.categoryLabel'), value: task.category && task.category !== FALLBACK_CATEGORY ? catLabel(task.category, ctx.categories) : '' },
    // Where a synced task comes from (#3800); empty, and thus no row, for every other task.
    { icon: 'list', label: t('tasks.syncTargetLabel'), value: task.synced_list ? syncedListLabel(task.synced_list) : '' },
    { icon: 'award', label: t('tasks.pointsLabel'), value: task.points ? String(task.points) : '' },
    { icon: 'tag', label: t('tasks.tagsLabel'), node: tagChipsNode(task.tags) },
    { icon: 'list-checks', label: t('tasks.subtasksLabel'), node: subtaskListNode(task, ctx) },
    { icon: 'paperclip', label: t('tasks.documentsLabel'), node: documentListNode(task.documents) },
    { icon: 'bell', label: t('reminders.sectionTitle'), value: taskReminderSummary(reminders) },
    visibilityRow(task.visibility),
    // Nur wenn markiert (#647) - eine Zeile „Countdown: nein" an jeder Aufgabe
    // erklärte ein Feld, statt eine Frage zu beantworten.
    //
    // UND NUR MIT FÄLLIGKEIT, weil die Zeile sonst etwas Unwahres sagt. Sie hing
    // allein an `task.countdown` und behauptete „Zählt auf der Übersicht
    // herunter" auch dann, wenn es nichts gab, worauf gezählt werden konnte -
    // eine Falschaussage in der Leseansicht wiegt schwerer als der fehlende
    // Riegel im Formular, weil sie den Irrtum bestätigt statt ihn zu verhindern.
    // Der Riegel steht jetzt trotzdem auch dort (`wireCountdownGate`).
    { icon: 'hourglass', label: t('dashboard.countdownTitle'), value: task.countdown && task.due_date ? t('tasks.countdownDetail') : '' },
    { icon: 'align-left', label: t('tasks.descriptionLabel'), node: descriptionNode(task), multiline: true },
    // „Wann war das zuletzt dran" - nur bei wiederkehrenden Aufgaben (#791).
    // Eine einmalige Aufgabe beantwortet die Frage schon mit ihrem Status: sie
    // ist erledigt oder nicht, und ein Verlauf mit genau einer Zeile darin
    // wiederholte nur, was zwei Zeilen weiter oben steht.
    task.is_recurring
      ? { icon: 'history', label: t('tasks.historySeriesTitle'), node: seriesHistoryNode(task), multiline: true }
      : null,
    creatorDetailRow(task, ctx),
    // The stable link for an NFC tag or QR code (#1712), on top-level tasks only.
    task.parent_task_id ? null : { icon: 'link', label: t('tasks.tapLinkLabel'), node: tapLinkNode(task), multiline: true },
    // Ganz unten und immer sichtbar: die Unterhaltung ist der einzige Abschnitt,
    // der auch dann etwas anbietet, wenn er leer ist - nämlich das Eingabefeld.
    { icon: 'message-square', label: t('tasks.commentsLabel'), node: commentsNode(task, ctx), multiline: true },
  ];
}
