/**
 * Modul: Aufgaben-Leseansicht (geteilte Komponente)
 * Zweck: Eine Aufgabe ansehen und mit ihr arbeiten - Status weiterschalten,
 *        Teilaufgaben abhaken, Haken in der Beschreibung setzen, kommentieren,
 *        ablegen, löschen. Eine Fassung für jede Ansicht, die eine Aufgabe
 *        anzeigt.
 * Abhängigkeiten: components/detail-view.ts (Präsentation), api.js,
 *                 utils/task-fields.ts (was ein Feld bedeutet),
 *                 utils/day-label.ts, tasks.css
 *
 * API:
 *   openTaskDetail({ task, reminder, users, currentUserId, isAdmin,
 *                    categories, container, onChanged, edit, pane, onClose })
 *   deleteTaskWithUndo(id, { container, onChanged })
 *   addSubtask(parentId, title, { onChanged })
 *
 * WARUM DIESE DATEI EXISTIERT (#918). Die Ansicht lag in `pages/tasks.js` und
 * war damit nur von dort zu öffnen. Jede andere Stelle, die eine Aufgabe zeigt -
 * die Übersicht, die vier Kalenderansichten, das Dringend-Widget, das Cockpit -
 * hatte zwei Möglichkeiten: ein eigenes, kleineres Kärtchen bauen oder den
 * Nutzer ins Aufgabenmodul schicken. Beide waren im Einsatz, und beide waren
 * falsch: Die Übersicht ist die Ansicht, in der die App im Alltag benutzt wird,
 * und dort bot eine Aufgabe genau zwei Knöpfe an, während dieselbe Aufgabe eine
 * Seite weiter Teilaufgaben, Kommentare, Dokumente und abhakbare Zeilen in der
 * Beschreibung hatte.
 *
 * Der Markup zu duplizieren hätte garantiert, dass die beiden bei der nächsten
 * Änderung wieder auseinanderlaufen. Deshalb steht die Ansicht hier und die
 * Umgebung sagt ihr, was sie nicht wissen kann.
 */

import { api } from '/api.js';
import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { openDetailView, closeDetailView, visibilityRow } from '/components/detail-view.ts';
import { closeModal, btnLoading, refocusAfterRender } from '/components/modal.js';
import { recurrenceRow } from '/rrule-ui.ts';
import { scheduleUndoableDelete, offerUndo } from '/utils/undo-delete.ts';
import { acknowledgeCheck, isImeComposing } from '/utils/tactile.ts';
import { rowActionEl, rowMenuHtml } from '/utils/row-action.ts';
import { renderMarkdownLight } from '/utils/html.ts';
import { splitKeepingLineEndings } from '/shared/markdown-checklist.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { splitMentions, applyMention } from '/shared/mentions.ts';
import { refresh as refreshReminders } from '/reminders.ts';
import { parseRemindAtAsUtc } from '/utils/reminder-offset.ts';
import { isNavModuleReadOnly, navModuleAccess } from '/permissions.ts';
import { isSoloHousehold } from '/utils/household.ts';
import { clearTaskDue, ownRemindAts } from '/utils/task-due.ts';
import { pathAccess } from '/utils/module-access.ts';
import { installPopoverMenus, showPopoverMenuAt } from '/utils/popover-menu.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { historyDayLabel } from '/utils/day-label.ts';
import {
  FALLBACK_CATEGORY, PRIORITY_LABELS, STATUS_LABELS, statusLabel,
  isArchived, canEditTaskDefinition, catLabel, normalizeTagList,
  docMime, docHref, docIcon, formatDueDate, seriesDoneText, repeatsElsewhere,
} from '/utils/task-fields.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import type { DetailAction, DetailClose, DetailHead, DetailRow, DetailSection } from '/components/detail-view.ts';

type Id = number | string;

/** Eine Person des Haushalts, wie die Ansicht sie liest. */
interface TaskPerson {
  id: number;
  display_name: string;
  avatar_data?: string | null;
}

/** Eine Teilaufgabe: die Kurzform der Liste oder die angelegte Zeile. */
interface TaskStep {
  id: number;
  title: string;
  status: string;
}

/** Ein verknuepftes Dokument der Aufgabe. */
interface TaskDocument {
  id: number | null;
  name?: string | null;
  original_name?: string | null;
  mime_type?: string | null;
}

/** Ein Dokument, das einen Link tragen kann. */
type LinkedDocument = TaskDocument & { id: number };

/** Die Aufgabe, soweit die Leseansicht sie liest (TaskDetail in server/openapi/schemas/tasks.ts). */
interface DetailTask {
  id: number;
  title: string;
  status: string;
  description?: string | null;
  category?: string | null;
  priority?: string | null;
  start_date?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  parent_task_id?: number | null;
  is_recurring?: number | boolean | null;
  recurrence_rule?: string | null;
  recurrence_from_completion?: number | boolean | null;
  points?: number | null;
  visibility?: string | null;
  countdown?: number | boolean | null;
  locked?: number | boolean | null;
  archived_at?: string | null;
  created_at?: string;
  created_by?: number | null;
  created_by_name?: string | null;
  assigned_users?: DetailHead['people'];
  tags?: string[];
  rotation_mode?: string | null;
  rotation_pool?: number[] | null;
  rotation_next_user?: number | null;
  subtasks?: TaskStep[];
  documents?: TaskDocument[] | null;
}

/** Ein Kommentar aus `GET /tasks/{id}/comments`. */
interface TaskComment {
  id: number;
  task_id: number;
  user_id: number | null;
  author_name?: string | null;
  comment: string;
  created_at: string;
  updated_at?: string | null;
}

/** Eine Erledigung aus `GET /tasks/{id}/completions`. */
interface TaskCompletion {
  completed_at: string;
  person_name?: string | null;
  user_name?: string | null;
  user_id?: number | null;
  done_by_user_id?: number | null;
  source?: string | null;
}

/** Die eigenen Erinnerungen an der Aufgabe: keine, eine oder mehrere. */
type TaskReminders = object | object[] | null;

type OnChanged = () => unknown;

/** Die Umgebung, wie openTaskDetail sie an die Bausteine reicht. */
interface TaskDetailContext {
  users: TaskPerson[];
  currentUserId: Id | null;
  isAdmin: boolean;
  categories: Array<{ key: string }>;
  container: HTMLElement | null;
  onChanged: OnChanged;
  onStale?: OnChanged | null;
  inPane?: boolean;
  composeSubtask?: boolean;
  showCreator?: boolean;
}

// Was ein Baustein aus der Umgebung liest: nur das steht in seiner Signatur.
type WriteContext = Pick<TaskDetailContext, 'onChanged' | 'onStale' | 'inPane'>;
type SubtaskContext = Pick<TaskDetailContext, 'onChanged' | 'composeSubtask'>
  & Partial<Pick<TaskDetailContext, 'currentUserId' | 'isAdmin'>>;
type CommentContext = Pick<TaskDetailContext, 'currentUserId'>
  & Partial<Pick<TaskDetailContext, 'users' | 'isAdmin'>>;

/** Was ein Schreibweg von der Aufgabe wissen muss; den Rest liest er, wenn er da ist. */
type WritableTask = Pick<DetailTask, 'id'> & Partial<DetailTask>;

/** Der gedrueckte Knopf: die Schreibwege vergleichen ihn nur und reichen ihn an btnLoading. */
type LoadingButton = object;

/** Der Ort der Fusszeile: die Detailspalte oder, ohne sie, das Dokument. */
type FooterRoot = Pick<ParentNode, 'querySelector'>;

/** Was eine Kommentarzeile von ihrem Abschnitt braucht. */
interface CommentRowOptions {
  onChanged: OnChanged;
  ctx: CommentContext;
}

/** Die Optionen von rowActionEl; das Muster dort nennt nur einem Teil der Felder einen Typ. */
type RowActionOptions = NonNullable<Parameters<typeof rowActionEl>[0]> & {
  icon?: string;
  label?: string;
  onClick?: () => unknown;
};

/** Eine Weiterschaltung des Status, siehe STATUS_ACTIONS. */
interface StatusStep {
  id: string;
  status: string;
  labelKey: string;
  icon: string;
  variant: string;
}

/** Die Optionen von openTaskDetail; was jede bedeutet, steht dort. */
interface TaskDetailOptions {
  task: DetailTask;
  reminder?: TaskReminders;
  users?: TaskPerson[];
  currentUserId?: Id | null;
  isAdmin?: boolean;
  categories?: Array<{ key: string }>;
  container?: HTMLElement | null;
  onChanged?: OnChanged;
  edit?: {
    mount?: (panel: HTMLElement, pane: HTMLElement) => void;
    standalone?: () => void;
  } | null;
  pane?: HTMLElement | null;
  onClose?: (() => void) | null;
  onStale?: OnChanged | null;
  composeSubtask?: boolean;
  showCreator?: boolean;
}

// --------------------------------------------------------
// Schreibwege, die die Ansicht selbst geht
// --------------------------------------------------------

export async function toggleSubtaskStatus(id: Id, currentStatus: string | undefined) {
  const next = currentStatus === 'done' ? 'open' : 'done';
  await api.patch(`/tasks/${id}/status`, { status: next });
}

/** Ablegen bzw. zurückholen (#688) - der Status bleibt dabei, wie er war. */
export async function setTaskArchived(id: Id, archived: boolean) {
  await api.patch(`/tasks/${id}/archive`, { archived });
}

/**
 * Jede Darstellung DIESER Aufgabe in der übergebenen Umgebung.
 *
 * Zwei Gründe, warum das kein `querySelector` mit einem Selektor ist:
 *
 * 1. DIE ÜBERSICHT NENNT IHR OBJEKT ANDERS. Eine Cockpit-Zeile kann jedes Modul
 *    meinen und trägt deshalb `data-object-kind` + `data-object-id` statt
 *    `data-task-id`. Ein Selektor, der nur den zweiten Namen kennt, findet dort
 *    nichts - und der Rückgängig-Streifen sagte fünf Sekunden lang "gelöscht",
 *    während die Zeile stehen blieb und sich anklicken ließ.
 * 2. EINE AUFGABE KANN MEHRFACH DASTEHEN. Auf der Übersicht zugleich im Cockpit
 *    und im Dringend-Widget. `querySelector` nähme die erste und ließe die
 *    andere stehen.
 *
 * Nur die äußersten Treffer: die Aufgabenkarte trägt ihre Id, und die
 * Mehrfachauswahl-Box darin ein zweites Mal.
 */
function taskRowsIn(container: HTMLElement | null, id: Id): HTMLElement[] {
  if (!container) return [];
  const hits = [...container.querySelectorAll<HTMLElement>(
    `[data-task-id="${id}"], [data-object-kind="task"][data-object-id="${id}"]`,
  )];
  return hits.filter((el) => !hits.some((other) => other !== el && other.contains(el)));
}

/**
 * Eine Aufgabe löschen, mit Rückgängig-Streifen statt Rückfrage.
 *
 * `container` ist optional und dient allein dem optimistischen Ausblenden: Wer
 * die Zeile im DOM hat - die Liste, das Widget, der Kalendertag -, sieht sie
 * sofort gehen. Wer nicht, sieht sie mit `onChanged` verschwinden.
 */
export async function deleteTaskWithUndo(id: Id, { container = null, onChanged = () => {} }: { container?: HTMLElement | null; onChanged?: OnChanged } = {}) {
  closeModal({ force: true });
  const rows = taskRowsIn(container, id);
  for (const el of rows) el.style.display = 'none';

  scheduleUndoableDelete({
    message: t('tasks.deletedToast'),
    commit: async ({ keepalive }: { keepalive: boolean }) => {
      // Die Erinnerungen der Aufgabe raeumt der Server mit ab (Migration v217,
      // AFTER-DELETE-Trigger auf `tasks`). Hier stand dafuer ein zweiter Aufruf
      // mit stummem `catch` - er ging beim Zuklappen des Tabs verloren, lief bei
      // `tasks: write` + `calendar: read` in ein verschlucktes 403, und selbst
      // wenn er ankam, loeschte er nur die EIGENEN Zeilen: die Erinnerung, die
      // sich jemand anderes auf dieselbe Aufgabe gesetzt hatte, blieb stehen.
      try {
        await api.delete(`/tasks/${id}`, { keepalive });
      } catch (err) {
        // Schon geloescht (oder privat gestellt) ist, was gewollt war (#1909):
        // kein Fehler, die Zeile kommt nicht zurueck.
        if (!isAlreadyDeleted(err, 'tasks_task_not_found')) throw err;
      }
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      refreshReminders();
      await onChanged();
    },
    restore: (err: unknown) => {
      for (const el of rows) el.style.display = '';
      if (err) window.yuvomi!.showToast(errorSentence(err), 'danger');
    },
  });
}

/**
 * Teilaufgabe anlegen - der eine Schreibweg für die Eingabezeile der
 * Leseansicht (`subtaskComposer`).
 *
 * Gibt die angelegte Teilaufgabe zurück (oder null bei leerem Titel und
 * Fehler): die Leseansicht hängt sie sich damit selbst an, statt sich zum
 * Nachladen schließen zu müssen (#925). Bis zur Re-Critique 2026-09-28 fragte
 * diese Funktion den Titel selbst per `promptModal` ab - ein Dialog je
 * Teilschritt, fünf Punkte kosteten fünfzehn Gesten (A3 P1-1).
 */
export async function addSubtask(parentId: Id, title: string | null | undefined, { onChanged = () => {} }: { onChanged?: OnChanged } = {}): Promise<TaskStep | null> {
  const clean = String(title ?? '').trim();
  if (!clean) return null;
  try {
    const res = await api.post('/tasks', { title: clean, parent_task_id: parentId });
    // Wie beim Abhaken daneben: die Umgebung trägt den Fortschrittsbalken der
    // Elternkarte, aber sie muss nichts davon zeigen.
    await onChanged();
    return res.data ?? null;
  } catch (err) {
    // Der Satz der App, nie der des Servers (#1909). Ist die Aufgabe selbst
    // inzwischen weg, kommt die Umgebung frisch - sie zeigt sie dann nicht mehr.
    window.yuvomi!.showToast(errorSentence(err), 'danger');
    if (isAlreadyDeleted(err, 'tasks_parent_not_found')) await Promise.resolve(onChanged()).catch(() => {});
    return null;
  }
}

// --------------------------------------------------------
// Bausteine der Leseansicht
// --------------------------------------------------------

// Wohin eine Aufgabe aus ihrem aktuellen Status gebracht werden kann. Abgelegte
// Aufgaben führen keine Weiterschaltung: sie sind aus dem Lauf genommen, nicht
// angehalten - ihr Knopf holt zurück (siehe openTaskDetail).
//
// EINE OFFENE AUFGABE HAT ZWEI ZIELE, und das ist der Punkt. Bis v2.67.0 stand
// hier eine Kette: `open` führte ausschließlich nach `in_progress`, `done` war
// erst von dort erreichbar. Wer abhaken wollte, musste also erst STARTEN, die
// Ansicht erneut öffnen und dann erledigen - zwei Durchgänge für den Vorgang,
// der laut dem Kommentar an der Aktionsliste der häufigste Grund ist, eine
// Aufgabe überhaupt zu öffnen. Auf dem Handy war dieser Weg zusätzlich der
// einzige: die Listenkarte blendet ihre Inline-Aktionen unter 640px aus
// (tasks.css), und die Übersicht zeigt gar keinen Statusknopf, sondern öffnet
// diese Ansicht (dashboard.js, `openTaskFromOverview`). Dazwischen war nichts
// zu sehen - die Übersichtszeile trägt den Status nicht, sah nach dem ersten
// Tipp also aus wie davor, und der Tipp wirkte verschluckt (#1251).
//
// Das Zwischenstadium bleibt: `in_progress` ist eine Angabe über die Aufgabe,
// keine Durchgangsstation. Es steht nur nicht mehr im Weg.
const STATUS_ACTIONS: Record<string, StatusStep[]> = {
  open: [
    // ERLEDIGEN IST DIE HAUPTAKTION DER AUFGABE (Critique R18, 2026-10-07;
    // Ulas 2026-10-16). Der haeufigste Grund, eine Aufgabe zu oeffnen, ist sie
    // abzuhaken. Deshalb ist die Aufgabe die EINE benannte Ausnahme von
    // "Bearbeiten ist ueberall primaer" (withPrimaryEdit, `keepPrimary`):
    // Erledigen bleibt gefuellt, Bearbeiten tritt sekundaer davor.
    { id: 'task-detail-finish', status: 'done',        labelKey: 'tasks.detailFinish', icon: 'check',      variant: 'primary' },
    { id: 'task-detail-start',  status: 'in_progress', labelKey: 'tasks.detailStart',  icon: 'circle-dot', variant: 'ghost' },
  ],
  in_progress: [
    { id: 'task-detail-finish', status: 'done',        labelKey: 'tasks.detailFinish', icon: 'check',      variant: 'primary' },
  ],
  // Fuer eine erledigte Aufgabe ist der Rueckweg dasselbe: Wieder oeffnen.
  done: [
    { id: 'task-detail-reopen', status: 'open',        labelKey: 'tasks.detailReopen', icon: 'rotate-ccw', variant: 'primary' },
  ],
};

/**
 * Die Prioritaet als WERT, nicht als Etikett (Critique R24, G2-Aufgaben-P2-2).
 * Hier stand `.priority-badge` - das Etikett der Metazeile (13px, sekundaer) -
 * mitten unter Werten in Body 17: "Offen", "Haushalt", und dazwischen "Hoch"
 * zwei Stufen kleiner. Der Punkt bleibt die Rangmarke, der Text ist ein Wert
 * wie jeder andere in der Leseansicht (`.detail-priority`, tasks.css).
 */
function priorityNode(priority: string | null | undefined) {
  if (!priority || priority === 'none') return null;
  const badge = document.createElement('span');
  badge.className = 'detail-priority';
  const dot = document.createElement('span');
  dot.className = `priority-dot priority-dot--${priority}`;
  badge.append(dot, document.createTextNode((PRIORITY_LABELS() as Record<string, string>)[priority] ?? priority));
  return badge;
}

/** Eine Chip-Reihe aus einer Liste. Beschriftung liefert der Aufrufer. */
function chipListNode<T>(items: T[], toLabel: (item: T) => string) {
  if (!items.length) return null;
  const wrap = document.createElement('div');
  wrap.className = 'detail-chips';
  items.forEach((item) => {
    const chip = document.createElement('span');
    chip.className = 'tag task-tag';
    chip.textContent = toLabel(item);
    wrap.appendChild(chip);
  });
  return wrap;
}

/** Tags als Chips. In der Leseansicht benennen sie, sie filtern nicht. */
function tagChipsNode(tags: string[] | null | undefined) {
  return chipListNode(normalizeTagList(tags) as string[], (tag) => tag);
}

/** Teilaufgaben mit ihrem Stand - die Liste führt sie, also führt die Ansicht sie auch. */
/**
 * Teilaufgaben in der Detailansicht - abhakbar, nicht nur lesbar (#671).
 *
 * Bis v1.78.0 waren die Zeilen hier reine Anzeige, während dieselbe Teilaufgabe
 * in der Listenkarte einen Schalter hatte. Wer eine Teilaufgabe anlegte und
 * danach die Aufgabe öffnete, sah sie also, kam aber nicht mehr an sie heran -
 * genau die Beobachtung aus der Meldung.
 *
 * Der Klick-Handler des Seiten-Containers greift hier nicht: Die Detailansicht
 * rendert in den Top-Layer, außerhalb von `container`. Deshalb hängt die
 * Delegation am Wrapper selbst.
 *
 * Der Abschnitt bleibt auch leer stehen, solange er etwas anzubieten hat -
 * dieselbe Regel wie bei der Unterhaltung ganz unten, und hier aus einem
 * gemessenen Grund: die Karte blendet ihre Inline-Aktionen unter 640px aus
 * (tasks.css, HIG-Dichte), und der erste Teilschritt hängt genau an dem Knopf,
 * den sie dabei mitnimmt. Der gedachte Ersatzweg war diese Ansicht - nur bot
 * sie den Einstieg nie an, weil sie ohne Teilaufgaben gar nicht erst erschien.
 * Auf dem iPhone gab es damit keinen Weg zur ERSTEN Teilaufgabe, während jede
 * weitere über die aufgeklappte Liste ging (#925).
 */
function subtaskListNode(task: DetailTask, ctx: SubtaskContext) {
  const mayAdd = canEditTaskDefinition(task, null, ctx) && !isArchived(task) && !task.parent_task_id;
  if (!task.subtasks?.length && !mayAdd) return null;
  const wrap = document.createElement('div');
  wrap.className = 'detail-subtasks';

  // ZUSTAND ANZEIGEN ODER UMSCHALTEN - dieselbe Zeile, zwei Bauarten (#467).
  // Wer nur lesen darf, bekommt sie als `span` mit einer Beschriftung, die den
  // ZUSTAND nennt. Ein `disabled`-Knopf waere hier doppelt falsch: er traegt
  // Trefflaeche und Hover weiter und verspricht „als erledigt markieren" fuer
  // eine Beruehrung, die nichts tut - und `.detail-subtask:disabled` bedeutet
  // in diesem Stylesheet „gerade unterwegs" (cursor: progress), also haette die
  // Zeile dauerhaft einen Ladecursor getragen. Dieselbe Entscheidung wie an der
  // Teilaufgabe der Liste (public/pages/tasks.js) und am Tablett (#1209).
  const nurLesen = isNavModuleReadOnly('tasks');

  const paint = (row: HTMLElement, status: string | undefined, title: string) => {
    row.className = [
      'detail-subtask',
      status === 'done' ? 'detail-subtask--done' : '',
      nurLesen ? 'detail-subtask--static' : '',
    ].filter(Boolean).join(' ');
    row.dataset.status = status!;
    if (nurLesen) {
      row.setAttribute('role', 'img');
      row.setAttribute('aria-label', `${title}: ${statusLabel(status!)}`);
    } else {
      row.setAttribute('aria-pressed', String(status === 'done'));
      row.setAttribute('aria-label', t('tasks.subtaskMarkDone', { title }));
    }
    // DERSELBE RING WIE IN DER ZEILE (R23, D7): `.check-ring--sm`, erledigt in
    // Erfolgsfarbe mit Haken - bis R23 ein Lucide-Kreis von 12px, das dritte
    // Zeichen fuer dieselbe Geste. Die Zeile ist der Knopf, der Ring nur Bild.
    const ring = document.createElement('span');
    ring.className = ['detail-subtask__ring', 'check-ring', 'check-ring--sm', 'check-ring--static',
      status === 'done' ? 'check-ring--done' : ''].filter(Boolean).join(' ');
    ring.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('i');
    icon.dataset.lucide = 'check';
    icon.className = 'check-ring__check';
    icon.setAttribute('aria-hidden', 'true');
    ring.appendChild(icon);
    const label = document.createElement('span');
    label.className = 'detail-subtask__title';
    label.textContent = title;
    row.replaceChildren(ring, label);
    if (window.lucide) window.lucide.createIcons({ el: row });
  };

  const appendRow = (s: TaskStep): HTMLElement => {
    const row = document.createElement(nurLesen ? 'span' : 'button') as HTMLButtonElement;
    if (!nurLesen) row.type = 'button';
    row.dataset.subtaskId = String(s.id);
    paint(row, s.status, s.title);
    // Die Zeile BLEIBT - sie sagt, ob der Teilschritt erledigt ist, und das ist
    // auch der Auskunft wert, die niemand umschalten darf. Der Anlegen-Knopf
    // darunter haengt dagegen an `mayAdd` und faellt ganz weg; er sagt nichts,
    // er tut nur etwas.
    if (nurLesen) {
      wrap.appendChild(row);
      return row;
    }

    row.addEventListener('click', async () => {
      const previous = row.dataset.status;
      row.disabled = true;
      // Optimistisch umschalten: ein Abhaken, das erst nach der Antwort
      // reagiert, fühlt sich wie ein verschluckter Klick an.
      paint(row, previous === 'done' ? 'open' : 'done', s.title);
      try {
        await toggleSubtaskStatus(s.id, previous);
        // Die Umgebung im Hintergrund trägt den Fortschrittsbalken der
        // Elternkarte - die Liste, das Widget, der Kalendertag.
        await ctx.onChanged();
      } catch (err) {
        window.yuvomi!.showToast(errorSentence(err), 'danger');
        if (isAlreadyDeleted(err, 'tasks_task_not_found')) {
          // Den Teilschritt gibt es nicht mehr: die Zeile geht, die Umgebung
          // (Fortschritt der Elternkarte) kommt frisch.
          row.remove();
          task.subtasks = (task.subtasks ?? []).filter((sub) => sub.id !== s.id);
          await Promise.resolve(ctx.onChanged()).catch(() => {});
          return;
        }
        paint(row, previous, s.title);
      } finally {
        row.disabled = false;
      }
    });

    wrap.appendChild(row);
    return row;
  };

  (task.subtasks ?? []).forEach(appendRow);

  if (mayAdd) {
    // Derselbe Weg wie in der Liste, nicht ein zweiter: addSubtask legt an und
    // meldet die Änderung an die Umgebung, die Zeile hängt sich die neue
    // Teilaufgabe selbst an - ohne das müsste diese Ansicht sich schließen, um
    // den neuen Schritt zu zeigen.
    const composer = subtaskComposer(task, ctx, {
      onCreated: (created) => {
        task.subtasks = [...(task.subtasks ?? []), created];
        wrap.insertBefore(appendRow(created), composer.add);
      },
    });
    wrap.append(composer.add, composer.form);
    // Aus der Liste gekommen („Teilaufgabe hinzufügen" an der Karte): das Feld
    // steht offen, sobald die Ansicht im Dokument haengt.
    // Nach dem Einhaengen und NACH dem Anfangsfokus des Blatts (detail-view.ts
    // setzt ihn synchron auf "Bearbeiten"), sonst naehme der ihn wieder weg.
    if (ctx.composeSubtask) {
      const tryOpen = (left: number) => {
        if (composer.form.isConnected) composer.open();
        else if (left > 0) setTimeout(() => tryOpen(left - 1), 50);
      };
      setTimeout(() => tryOpen(10), 0);
    }
  }
  return wrap;
}

/**
 * Die Eingabezeile „Teilaufgabe hinzufügen" an Ort und Stelle (A3 P1-1).
 *
 * Wie in Erinnerungen und Things: der Knopf wird zum Feld, Enter oder der
 * Knopf „Hinzufügen" daneben legt an und lässt den Fokus für die nächste Zeile
 * stehen, Escape schließt und gibt den
 * Fokus an den Knopf zurück. Enter auf leerem Feld schließt ebenfalls, ein
 * leeres Feld schließt auch, wenn der Fokus es verlässt. Escape bleibt hier:
 * das Blatt, in dem das Feld steht, schließt sonst mit (modal.js hört auf
 * `document`).
 *
 * `onCreated(sub)` hängt die neue Zeile an; der Anlegeweg ist `addSubtask`.
 */
function subtaskComposer(task: DetailTask, ctx: SubtaskContext, { onCreated }: { onCreated: (created: TaskStep) => void }) {
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'detail-subtask detail-subtask--add';
  const icon = document.createElement('i');
  icon.dataset.lucide = 'plus';
  icon.className = 'icon-sm';
  icon.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.textContent = t('tasks.subtaskAdd');
  add.replaceChildren(icon, label);
  if (window.lucide) window.lucide.createIcons({ el: add });

  const form = document.createElement('form');
  form.className = 'detail-subtask-compose';
  form.hidden = true;
  form.noValidate = true;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'form-input detail-subtask-compose__input';
  input.maxLength = 500;
  input.autocomplete = 'off';
  input.enterKeyHint = 'done';
  input.placeholder = t('tasks.subtaskAdd');
  input.setAttribute('aria-label', t('tasks.subtaskAddNamed', { title: task.title }));
  // DER SICHTBARE WEG (#1598). Das Feld allein verliess sich auf Enter, und
  // das Blatt verschluckte es: der Focus-Trap von modal.js klickte den ersten
  // Absende-Knopf des Panels ("Kommentieren"). Auf dem Telefon, wo die Ansicht
  // immer ein Blatt ist, blieb kein Weg, eine Teilaufgabe anzulegen. Der Knopf
  // ist der Absender DIESES Formulars - der Trap findet ihn zuerst, und wer
  // Enter nicht kennt oder keine Taste dafuer hat, tippt ihn an.
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn--secondary detail-subtask-compose__submit';
  submit.textContent = t('common.add');
  form.append(input, submit);

  let pending = false;
  const open = () => {
    add.hidden = true;
    form.hidden = false;
    input.focus();
  };
  const close = ({ refocus = true } = {}) => {
    input.value = '';
    form.hidden = true;
    add.hidden = false;
    if (refocus) add.focus();
  };

  add.addEventListener('click', open);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (pending) return;
    const title = input.value.trim();
    if (!title) { close(); return; }
    pending = true;
    form.setAttribute('aria-busy', 'true');
    submit.disabled = true;
    try {
      const created = await addSubtask(task.id, title, ctx);
      if (!created) return;
      onCreated(created);
      // Nur leeren, was angelegt ist: ein Fehler laesst den Titel stehen.
      if (input.value.trim() === title) input.value = '';
    } finally {
      pending = false;
      form.removeAttribute('aria-busy');
      submit.disabled = false;
      if (!form.hidden) input.focus();
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  });
  form.addEventListener('focusout', (e) => {
    if (pending || form.contains(e.relatedTarget as Node | null)) return;
    if (!input.value.trim()) close({ refocus: false });
  });

  return { add, form, open };
}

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
function documentListNode(docs: TaskDocument[] | null | undefined) {
  if (pathAccess('/documents') === 'none') return null;
  const list = (Array.isArray(docs) ? docs : []).filter((doc) => doc?.id) as LinkedDocument[];
  if (!list.length) return null;

  const images = list.filter((doc) => docMime(doc).startsWith('image/'));
  const rest = list.filter((doc) => !docMime(doc).startsWith('image/'));

  const wrap = document.createElement('div');
  wrap.className = 'task-detail__docs';

  if (images.length) {
    const grid = document.createElement('div');
    grid.className = 'task-detail__doc-previews';
    for (const doc of images) {
      const link = document.createElement('a');
      link.className = 'task-detail__doc-preview';
      link.href = docHref(doc);
      link.target = '_blank';
      link.rel = 'noopener';
      link.title = doc.name || '';
      const img = document.createElement('img');
      // `loading` vor `src`: sonst laedt Safari sofort statt faul (#2048).
      img.loading = 'lazy';
      img.alt = doc.name || '';
      img.src = `/api/v1/documents/${doc.id}/preview`;
      link.appendChild(img);
      grid.appendChild(link);
    }
    wrap.appendChild(grid);
  }

  for (const doc of rest) {
    const chip = document.createElement('a');
    chip.className = 'task-doc-chip';
    chip.href = docHref(doc);
    chip.target = '_blank';
    chip.rel = 'noopener';
    const icon = document.createElement('i');
    icon.dataset.lucide = docIcon(doc);
    icon.className = 'task-doc-chip__icon icon-sm';
    icon.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'task-doc-chip__name';
    label.textContent = doc.name || doc.original_name || String(doc.id);
    chip.append(icon, label);
    wrap.appendChild(chip);
  }

  if (window.lucide) window.lucide.createIcons({ el: wrap });
  return wrap;
}

// --------------------------------------------------------
// Kommentare an einer Aufgabe (#734)
//
// „Damit die Absprache dort steht, wo die Sache steht." Der Abschnitt lädt
// selbst nach: die Detailansicht öffnet sofort, die Unterhaltung kommt in dem
// Moment dazu, in dem sie da ist - das ist billiger als ein Ladebalken vor der
// ganzen Ansicht.
// --------------------------------------------------------

/** Kommentartext als DOM, Erwähnungen hervorgehoben. Kein innerHTML nötig. */
function commentTextNode(text: string, ctx: CommentContext) {
  const box = document.createElement('div');
  box.className = 'task-comment__text';
  for (const segment of splitMentions(text, ctx.users)) {
    if (segment.type !== 'mention') {
      box.appendChild(document.createTextNode(segment.text));
      continue;
    }
    const chip = document.createElement('span');
    // Die eigene Erwähnung sticht heraus: „mich hat jemand gemeint" ist die
    // Information, wegen der man den Kommentar überhaupt liest.
    chip.className = segment.user.id === ctx.currentUserId
      ? 'task-comment__mention task-comment__mention--me'
      : 'task-comment__mention';
    chip.textContent = segment.text;
    box.appendChild(chip);
  }
  return box;
}

/** Eine Zeile der Unterhaltung. */
function commentRowNode(comment: TaskComment, { onChanged, ctx }: CommentRowOptions) {
  const row = document.createElement('article');
  row.className = 'task-comment';

  const head = document.createElement('div');
  head.className = 'task-comment__head';

  const author = document.createElement('span');
  author.className = 'task-comment__author';
  author.textContent = comment.author_name || t('tasks.commentUnknownAuthor');

  const when = document.createElement('span');
  when.className = 'task-comment__when';
  const at = new Date(comment.updated_at || comment.created_at);
  when.textContent = comment.updated_at
    ? t('tasks.commentEditedAt', { date: dateText(at), time: formatTime(at) })
    : `${dateText(at)} ${formatTime(at)}`;

  head.append(author, when);

  const mine = comment.user_id === ctx.currentUserId;
  if ((mine || ctx.isAdmin) && !isNavModuleReadOnly('tasks')) {
    const actions = document.createElement('div');
    actions.className = 'task-comment__actions';

    // Ändern darf nur der Autor - ein Admin moderiert, er schreibt nicht um.
    // Die geteilte Zeilenaktion (utils/row-action.ts, DESIGN.md
    // "Komponenten-Kanon"): hier standen 28px-Eigenbauten, die kleinste
    // Handlung der ganzen Detailansicht.
    if (mine) {
      const edit = rowActionEl({
        icon: 'pencil',
        label: t('tasks.commentEdit'),
        attrs: { title: t('tasks.commentEdit') },
        onClick: () => startCommentEdit(row, comment, { onChanged, ctx }),
      } as RowActionOptions);
      actions.appendChild(edit);
    }

    // Loeschen steht im Mehr-Knopf (DESIGN.md D10); der Name nennt Autor und
    // Zeit, sonst hiessen alle Knoepfe der Unterhaltung gleich.
    actions.insertAdjacentHTML('beforeend', rowMenuHtml({
      id: `task-comment-menu-${comment.id}`,
      label: t('common.moreActionsNamed', { name: `${author.textContent}, ${when.textContent}` }),
      items: [{ action: 'delete-comment', icon: 'trash-2', label: t('common.delete'), danger: true }],
    }));
    installPopoverMenus(actions);
    // Kein Bestätigungsdialog, sondern der Rückgängig-Toast, den diese Seite
    // schon fürs Löschen einer Aufgabe benutzt. Zwei Gründe: Eine Rückfrage
    // wäre hier ein Modal über einem Modal - `confirmModal` verdrängt die
    // Detailansicht, `confirmOverModal` schließt sie beim Bestätigen (beides
    // gemessen, man stand danach wieder in der Liste). Und ein Kommentar ist
    // kein Datensatz mit Anhängseln: Zurücknehmen ist die ehrlichere Antwort
    // als Vorher-Fragen.
    // Delegiert am Traeger: der Eintrag entsteht aus dem Markup des Menues.
    actions.addEventListener('click', (event) => {
      if (!(event.target as Element).closest?.('[data-action="delete-comment"]')) return;
      row.hidden = true;
      scheduleUndoableDelete({
        message: t('tasks.commentDeletedToast'),
        commit: async ({ keepalive }: { keepalive: boolean }) => {
          try {
            await api.delete(`/tasks/${comment.task_id}/comments/${comment.id}`, { keepalive });
          } catch (err) {
            // Schon geloescht ist, was gewollt war (#1909).
            if (!isAlreadyDeleted(err, 'tasks_comment_not_found')) throw err;
          }
          if (keepalive) return; // Seite verschwindet - kein Nachladen mehr
          await onChanged();
        },
        restore: (err: unknown) => {
          row.hidden = false;
          if (err) window.yuvomi!.showToast(errorSentence(err), 'danger');
        },
      });
    });
    head.appendChild(actions);
  }

  row.append(head, commentTextNode(comment.comment, ctx));
  return row;
}

/** Eine Zeile gegen ein Eingabefeld tauschen, ohne die Liste neu zu laden. */
function startCommentEdit(row: HTMLElement, comment: TaskComment, { onChanged, ctx }: CommentRowOptions) {
  const form = document.createElement('form');
  form.className = 'task-comment__edit';

  const field = document.createElement('textarea');
  field.className = 'input task-comment__input';
  field.rows = 3;
  field.maxLength = 5000;
  field.value = comment.comment;

  const actions = document.createElement('div');
  actions.className = 'task-comment__edit-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn--secondary btn--sm';
  cancel.textContent = t('common.cancel');
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'btn btn--primary btn--sm';
  save.textContent = t('common.save');
  actions.append(cancel, save);

  cancel.addEventListener('click', () => {
    // Die zurueckgeholte Zeile bringt ihre Icons als `data-lucide` mit, nicht
    // als fertiges SVG - ohne diesen Aufruf stuenden Bearbeiten und Loeschen
    // als leere Kaesten da, und zwar bis zum naechsten Nachladen.
    const restored = commentRowNode(comment, { onChanged, ctx });
    row.replaceWith(restored);
    if (window.lucide) window.lucide.createIcons({ el: restored });
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = field.value.trim();
    if (!value) return;
    save.disabled = true;
    try {
      await api.patch(`/tasks/${comment.task_id}/comments/${comment.id}`, { comment: value });
      await onChanged();
    } catch (err) {
      save.disabled = false;
      window.yuvomi!.showToast(errorSentence(err), 'danger');
      // Kommentar oder Aufgabe sind inzwischen weg: die Liste kommt frisch.
      if (isAlreadyDeleted(err, 'tasks_comment_not_found') || isAlreadyDeleted(err, 'tasks_task_not_found')) {
        await Promise.resolve(onChanged()).catch(() => {});
      }
    }
  });

  form.append(field, actions);
  row.replaceChildren(form);
  wireMentionSuggest(field, ctx);
  field.focus();
}

/**
 * Vorschläge beim Tippen eines @.
 *
 * Komfort, keine Bedingung: wer den Namen ausschreibt, wird genauso erwähnt -
 * gelesen wird am Ende der Text, nicht die Auswahl (utils/mentions.js).
 */
function wireMentionSuggest(field: HTMLTextAreaElement, ctx: CommentContext) {
  let box: HTMLElement | null = null;
  let matches: TaskPerson[] = [];
  let active = 0;

  const close = () => { box?.remove(); box = null; matches = []; };

  /** Das angefangene @-Wort links vom Cursor, oder null. */
  const currentQuery = () => {
    const upto = field.value.slice(0, field.selectionStart);
    const at = upto.lastIndexOf('@');
    if (at === -1) return null;
    if (at > 0 && /[\p{L}\p{N}_]/u.test(upto[at - 1])) return null;
    const typed = upto.slice(at + 1);
    // Ein Zeilenumbruch beendet die Suche; ein Leerzeichen darf drin bleiben,
    // weil Anzeigenamen zwei Wörter haben können.
    if (/[\n\r]/.test(typed) || typed.length > 40) return null;
    return { at, typed };
  };

  const apply = (user: TaskPerson) => {
    // Die Frage wird hier NOCH EINMAL gestellt, statt sich auf den Stand vom
    // letzten Tastendruck zu verlassen: liegt der Cursor inzwischen woanders,
    // gibt es nichts zu ersetzen, und ein blindes Einfuegen zerschnitte den
    // Text an einer Stelle, die niemand gemeint hat.
    const next = applyMention(field.value, field.selectionStart, user.display_name);
    if (!next) { close(); return; }
    field.value = next.text;
    field.setSelectionRange(next.caret, next.caret);
    close();
    field.focus();
  };

  const render = () => {
    if (!box) {
      box = document.createElement('div');
      box.className = 'task-comment__suggest';
      box.setAttribute('role', 'listbox');
      field.parentElement!.appendChild(box);
    }
    box.replaceChildren();
    matches.forEach((user, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = index === active
        ? 'task-comment__suggest-item is-active'
        : 'task-comment__suggest-item';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(index === active));
      option.textContent = user.display_name;
      // mousedown statt click: ein Klick käme erst nach dem blur, und das
      // schließt die Liste, bevor der Treffer übernommen wäre.
      option.addEventListener('mousedown', (e) => { e.preventDefault(); apply(user); });
      box!.appendChild(option);
    });
  };

  /** Vorschlaege zur aktuellen Cursorposition neu bestimmen. */
  const sync = () => {
    const query = currentQuery();
    if (!query) { close(); return; }
    const needle = query.typed.toLowerCase();
    matches = ctx.users!
      .filter((u) => u.display_name && u.display_name.toLowerCase().startsWith(needle))
      .slice(0, 6);
    active = 0;
    if (!matches.length) { close(); return; }
    render();
  };

  field.addEventListener('input', sync);

  // Der Cursor wandert auch ohne Eingabe - mit Pfeiltasten, per Klick, per
  // Auswahl. Ohne diese beiden Zeilen bliebe die Liste offen, waehrend sie sich
  // laengst auf ein anderes Wort bezieht: Enter fuegte den Namen dann an der
  // NEUEN Position ein (aus „@Ann" mit Cursor hinter dem zweiten Zeichen wurde
  // „@Anna nn"), und am Textanfang verschluckte sie stumm den Zeilenumbruch.
  field.addEventListener('keyup', (e) => {
    // ArrowUp/ArrowDown while the list is open move the CHOICE, not the
    // caret - keydown already prevented that and called render() with the
    // new `active`. Calling sync() here would read the caret's old position
    // and reset active back to 0, so Enter inserted the first match instead
    // of the one just chosen (#3713). The caret genuinely moves for the
    // other keys below, open list or not, and still needs sync().
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && box) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) sync();
  });
  field.addEventListener('click', sync);

  field.addEventListener('keydown', (e) => {
    if (!box || !matches.length) return;
    if (e.key === 'ArrowDown')      { e.preventDefault(); active = (active + 1) % matches.length; render(); }
    else if (e.key === 'ArrowUp')   { e.preventDefault(); active = (active - 1 + matches.length) % matches.length; render(); }
    else if ((e.key === 'Enter' && !isImeComposing(e)) || e.key === 'Tab') { e.preventDefault(); apply(matches[active]); }
    else if (e.key === 'Escape')    { e.stopPropagation(); close(); }
  });

  field.addEventListener('blur', () => setTimeout(close, 0));
}

/** Der ganze Abschnitt: Liste, Eingabe, Nachladen. */
function commentsNode(task: DetailTask, ctx: TaskDetailContext) {
  const wrap = document.createElement('div');
  wrap.className = 'task-comments';

  const list = document.createElement('div');
  list.className = 'task-comments__list';
  const status = document.createElement('p');
  status.className = 'task-comments__status';
  status.textContent = t('common.loading');
  list.appendChild(status);

  const load = async () => {
    try {
      const res = await api.get(`/tasks/${task.id}/comments`);
      const comments: TaskComment[] = res.data ?? [];
      list.replaceChildren();
      if (!comments.length) {
        const empty = document.createElement('p');
        empty.className = 'task-comments__status';
        empty.textContent = t('tasks.commentsEmpty');
        list.appendChild(empty);
      } else {
        for (const comment of comments) list.appendChild(commentRowNode(comment, { onChanged: load, ctx }));
      }
      if (window.lucide) window.lucide.createIcons({ el: list });
    } catch {
      list.replaceChildren();
      const failed = document.createElement('p');
      failed.className = 'task-comments__status';
      failed.textContent = t('tasks.commentsLoadError');
      list.appendChild(failed);
    }
  };

  // Wer die Aufgaben nur LESEN darf, bekommt die Unterhaltung zu sehen und kein
  // Eingabefeld: die API weist seinen POST mit 403 ab, und ein Formular, das
  // zum Schreiben einlaedt und dann nicht abschickt, ist dieselbe leere Zusage
  // wie der fehlende Knopf, der #700 ausgeloest hat.
  if (isNavModuleReadOnly('tasks')) {
    wrap.append(list);
    load();
    return wrap;
  }

  const form = document.createElement('form');
  form.className = 'task-comments__form';
  // EINE ZEILE MIT DEM SENDEN IM FELD (Critique R24, G2-Aufgaben-P2-2). Hier
  // stand eine zweizeilige Textarea mit nativem Ziehgriff und darunter ein
  // eigener Knopf "Kommentieren" in einer eigenen Zeile; mobil lag er halb
  // unter dem Blattfuss. Jetzt ist es das Muster von Nachrichten: einzeilig,
  // waechst beim Tippen (`field-sizing: content`, tasks.css), der Pfeil steht
  // im Feld - dieselbe Bauart wie das Auge im Passwortfeld.
  const field = document.createElement('textarea');
  field.className = 'input task-comment__input';
  field.rows = 1;
  field.maxLength = 5000;
  field.placeholder = t('tasks.commentPlaceholder');
  field.setAttribute('aria-label', t('tasks.commentsLabel'));
  const submit = document.createElement('button');
  submit.type = 'submit';
  // Bewusst nicht `--primary`: der auffälligste Knopf im Panel gehört der
  // Fußzeile („Erledigen"). Der Pfeil traegt den Akzent erst, wenn im Feld
  // etwas steht (tasks.css, `:placeholder-shown`).
  submit.className = 'task-comments__send';
  submit.setAttribute('aria-label', t('tasks.commentSubmit'));
  submit.title = t('tasks.commentSubmit');
  const sendIcon = document.createElement('i');
  sendIcon.dataset.lucide = 'arrow-up';
  sendIcon.setAttribute('aria-hidden', 'true');
  submit.appendChild(sendIcon);
  const fieldBox = document.createElement('div');
  // Eigener Träger: die Vorschlagsliste hängt relativ darin, nicht am Formular.
  fieldBox.className = 'task-comments__field';
  fieldBox.append(field, submit);
  form.append(fieldBox);
  // Mit Cmd/Strg+Enter abschicken, Enter allein bleibt der Zeilenumbruch
  // (ein Kommentar darf Absaetze haben).
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  // Die Sperre steht im Handler, nicht nur am Pfeil: Cmd/Strg+Enter ruft
  // `requestSubmit()`, das ein gesperrter Knopf nicht aufhaelt - ein zweiter
  // Druck (oder die Tastenwiederholung) schickte denselben Kommentar samt
  // Erwaehnungen noch einmal (Codex an #2364).
  let saving = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;
    const value = field.value.trim();
    if (!value) return;
    saving = true;
    submit.disabled = true;
    try {
      await api.post(`/tasks/${task.id}/comments`, { comment: value });
      field.value = '';
      await reloadAfterSave(() => load());
    } catch (err) {
      window.yuvomi!.showToast(errorSentence(err), 'danger');
    } finally {
      saving = false;
      submit.disabled = false;
    }
  });

  wireMentionSuggest(field, ctx);
  wrap.append(list, form);
  load();
  return wrap;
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
 * Der Kopf der Aufgaben-Leseansicht (components/detail-view.ts
 * `detailHeadEl`): wann sie faellig ist, in den Worten der Liste ("Heute
 * faellig", "Ueberfaellig · 11.08."), und wer sie hat - als Avatare mit Namen.
 */
function taskDetailHead(task: DetailTask): DetailHead {
  const due = formatDueDate(task.due_date, task.due_time, task.status === 'done' || isArchived(task));
  return {
    subtitle: due?.label ?? '',
    subtitleLabel: t('tasks.dueDateLabel'),
    people: task.assigned_users ?? [],
    peopleLabel: t('tasks.assignedLabel'),
  };
}

const CLEAR_DUE_BUTTON_ID = 'task-detail-clear-due';

/**
 * Darf die Leseansicht die Faelligkeit selbst entfernen?
 *
 * Nur dort, wo dasselbe auch im Formular ginge, und nur dort, wo es mit einem
 * Tipp FERTIG ist:
 *   - es gibt eine Faelligkeit (Datum oder Uhrzeit);
 *   - die Aufgabendefinition darf geaendert werden (`canEdit`, gesperrte
 *     Aufgaben #830, `tasks: read`) und sie liegt nicht in der Ablage;
 *   - KEINE SERIE: eine wiederkehrende Aufgabe rechnet ihre naechste Instanz
 *     von der Faelligkeit aus. Das ist eine Entscheidung, die man mit der
 *     Wiederholung vor Augen trifft - im Formular, wo es den Knopf weiter gibt;
 *   - KEINE ERINNERUNG, DIE MITGEHEN MUESSTE UND NICHT DARF: ohne Schreibrecht
 *     auf den Kalender bleibt die eigene Erinnerung stehen, und das Formular
 *     verweigert genau diesen Uebergang (`tasks.reminderLockedNeedsDueDate`).
 *     Ein Knopf, der dann eine Aufgabe ohne Datum mit Erinnerung hinterliesse,
 *     braeche die Regel, die das Formular schuetzt.
 *
 * @param {any} task
 * @param {object|object[]|null} reminders
 * @param {{canEdit: boolean}} viewer
 * @returns {boolean}
 */
function mayClearDueHere(task: DetailTask, reminders: TaskReminders, { canEdit }: { canEdit: boolean }): boolean {
  if (!canEdit) return false;
  if (!task?.due_date && !task?.due_time) return false;
  if (isArchived(task) || task.is_recurring) return false;
  if (ownRemindAts(reminders).length && navModuleAccess('calendar') !== 'write') return false;
  return true;
}

/**
 * Entfernt die Faelligkeit aus der Leseansicht (Eintrag im Menue „Mehr") und
 * bietet „Rueckgaengig" an. Der Server nimmt Countdown und ALLE Erinnerungen
 * der Aufgabe mit (#2705, utils/task-due.ts); „Rueckgaengig" holt nur die
 * eigene zurueck, und der Toast sagt es, wenn auch fremde gegangen sind.
 *
 * Danach wie jede Fuss-Aktion (Status, Ablage): Ansicht abmelden, Umgebung
 * nachladen (`afterConfirmedWrite`). In der Spalte malt das Detail frisch vom
 * Server, mit neuem Kopf - die Ansicht zeichnet ihn nicht selbst nach.
 *
 * @param {any} task
 * @param {object|object[]|null} reminders  die eigenen Erinnerungen an der Aufgabe
 * @param {any} button
 * @param {any} ctx
 * @param {Function} [close]
 */
async function clearDueFromDetail(task: WritableTask, reminders: TaskReminders, button: LoadingButton, ctx: WriteContext, close: DetailClose = closeDetailView) {
  const stop = btnLoading(button as HTMLButtonElement);
  let result;
  try {
    result = await clearTaskDue(api, task as Parameters<typeof clearTaskDue>[1], reminders);
  } catch (err) {
    stop();
    await sayWriteFailed(err, ctx, close);
    return;
  }
  if (result.ownReminderGone || result.othersRemoved) refreshReminders();
  let message = t('tasks.dueCleared');
  if (result.othersRemoved) message = t('tasks.dueClearedOthers');
  else if (result.ownReminderGone) message = t('tasks.dueAndReminderCleared');
  offerUndo({
    message,
    undo: async () => {
      await result.restore();
      if (result.ownReminderGone) refreshReminders();
      await ctx.onChanged();
      // In der Spalte laedt `onChanged` still nach und laesst das Detail stehen
      // (es kam ja aus ihm); hier hat sich die Ansicht aber schon abgemeldet und
      // zeigt den Stand OHNE Datum. `onStale` zeichnet sie frisch vom Server.
      ctx.onStale?.();
    },
    onError: (err: unknown) => showToast(errorSentence(err), 'danger'),
  });
  await afterConfirmedWrite(ctx, close);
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
function rotationDetailRow(task: DetailTask, ctx: Pick<TaskDetailContext, 'users'>): DetailRow {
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
function creatorDetailRow(task: Pick<DetailTask, 'created_by_name' | 'created_at'>, ctx: { showCreator?: boolean }): DetailRow | null {
  return ctx.showCreator && task.created_by_name && !isSoloHousehold()
    ? { icon: 'user-pen', label: t('tasks.createdByLabel'),
        value: `${task.created_by_name} · ${dateText(task.created_at)}` }
    : null;
}

function renderTaskDetail(task: DetailTask, reminders: TaskReminders = [], ctx: TaskDetailContext): DetailSection[] {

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
    recurrenceRow(task.recurrence_rule, { fromCompletion: !!task.recurrence_from_completion }),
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
    // Ganz unten und immer sichtbar: die Unterhaltung ist der einzige Abschnitt,
    // der auch dann etwas anbietet, wenn er leer ist - nämlich das Eingabefeld.
    { icon: 'message-square', label: t('tasks.commentsLabel'), node: commentsNode(task, ctx), multiline: true },
  ];
}

/**
 * Die Notiz als gerendertes Markdown (#731).
 *
 * `renderMarkdownLight` liegt seit Langem in utils/html.ts und wird von den
 * Notizen und vom Dashboard benutzt - die Aufgaben waren die einzige Stelle, die
 * denselben Freitext als rohen String ausgab. Es ist also kein neuer Baustein,
 * sondern ein nicht angeschlossener; entsprechend teilen sich beide auch die
 * `note-md-*`-Klassen, damit eine Liste hier nicht anders aussieht als dort.
 *
 * Der Renderer maskiert selbst, deshalb ist insertAdjacentHTML hier zulaessig -
 * dieselbe Zusicherung, auf der notes.js und dashboard.js bereits stehen.
 */
function descriptionNode(task: DetailTask) {
  const text = (task.description ?? '').trim();
  if (!text) return null;
  const box = document.createElement('div');
  box.className = 'task-detail__note';
  // Interaktiv, weil diese Ansicht beides kann, was der Renderer dafür
  // verlangt: sie zeigt den VOLLSTÄNDIGEN Text (die Zeilennummern am Kästchen
  // sind also die der Aufgabe) und sie kennt die Aufgaben-Id. Das Dashboard und
  // die Kalender-Chips bekommen diese Optionen deshalb ausdrücklich nicht.
  //
  // BEI `tasks: read` IST DAS KÄSTCHEN EIN ZEICHEN (#467). `PATCH
  // /tasks/:id/check` verlangt Schreibrecht, und der Server kennt dafür keine
  // Ausnahme - auch keine für ein Wandtablett, dessen zwei erlaubten Routen
  // diese nicht enthalten. Interaktiv gelassen wäre es genau das Symptom, das
  // dieser Vorgang beseitigt: der Haken springt optimistisch um, der Aufruf
  // endet im 403, der Haken springt zurück und ein roter Toast erklärt es auf
  // Englisch. Die Dekorationsform des Renderers wäre zu wenig - sie ist
  // `aria-hidden`, und dann verlöre ein Nur-lesen-Nutzer die Auskunft selbst.
  const nurLesen = isNavModuleReadOnly('tasks');
  box.insertAdjacentHTML('beforeend', renderMarkdownLight(text, {
    checklist: nurLesen
      ? { stateLabels: { checked: t('tasks.statusDone'), unchecked: t('tasks.statusOpen') } }
      : { interactive: true, toggleLabel: t('tasks.checklistToggle') },
  }));
  if (nurLesen) return box;
  box.addEventListener('click', (e) => {
    const hit = (e.target as Element).closest<HTMLElement>('.note-md-box[data-md-line]');
    if (hit) toggleDescriptionCheck(task, hit);
  });
  return box;
}

/**
 * Einen Haken in der Beschreibung setzen oder lösen (#917).
 *
 * Optimistisch wie bei den Notizen und bei den Teilaufgaben: ein Abhaken, das
 * erst nach der Antwort reagiert, fühlt sich wie ein verschluckter Tap an - und
 * genau auf dem Wandtablett ist das die ganze Interaktion.
 *
 * `expect` ist die Gegenprobe zum Zeilenindex: hat jemand den Text inzwischen
 * bearbeitet, zeigt der Index woanders hin, und ein Haken in der falschen Zeile
 * wäre schlimmer als eine Fehlermeldung. Der Server antwortet dann mit 409.
 *
 * Der lokale Stand wird aus der ANTWORT nachgezogen, nicht selbst gerechnet:
 * sonst liefe `expect` beim zweiten Tap gegen einen Text, den nur der Client
 * kennt.
 */
async function toggleDescriptionCheck(task: Pick<DetailTask, 'id' | 'description'>, box: Pick<HTMLElement, 'dataset' | 'setAttribute' | 'closest'>) {
  // Der Riegel neben dem weggelassenen Listener - dieselbe Paarung wie an der
  // Teilaufgabenzeile: ausgeblendet ist nicht dasselbe wie unerreichbar.
  if (isNavModuleReadOnly('tasks')) return;
  const line    = parseInt(box.dataset.mdLine!, 10);
  const checked = box.dataset.mdChecked !== '1';
  const expect  = splitKeepingLineEndings(task.description!)[line * 2];

  // Der eigene Stand kennt die angetippte Zeile gar nicht mehr - dasselbe
  // Ergebnis wie ein 409, nur ohne den Umweg über den Server. Ausdrücklich
  // nicht stilles Nichtstun, sonst täte ein Tap einfach nichts.
  if (expect === undefined) {
    window.yuvomi?.showToast(t('tasks.checkConflict'), 'danger');
    return;
  }

  const paint = (on: boolean) => {
    box.setAttribute('aria-checked', String(on));
    box.dataset.mdChecked = on ? '1' : '0';
    box.closest('.note-md-check')?.classList.toggle('is-checked', on);
  };

  paint(checked);
  acknowledgeCheck(box as HTMLElement, { checked });
  try {
    const res = await api.patch(`/tasks/${task.id}/check`, { line, checked, expect });
    task.description = res.data.description;
  } catch (err) {
    paint(!checked);
    window.yuvomi?.showToast(
      (err as { status?: number }).status === 409 ? t('tasks.checkConflict') : errorSentence(err, 'common.unknownError'),
      'danger',
    );
  }
}

/**
 * Der eine Einstieg in eine bestehende Aufgabe - fuer jede Ansicht, die eine
 * anbietet (#918).
 *
 * Anders als beim Kalender wird hier bewusst kein Anker übergeben: Eine Aufgabe
 * trägt deutlich mehr Inhalt als ein Termin, und ein 320px-Popover neben der
 * Zeile wäre für Teilaufgaben, Tags und Dokumente zu eng.
 *
 * WAS DIE ANSICHT VON IHRER UMGEBUNG BRAUCHT, STEHT IM AUFRUF. Sie las den
 * Betrachter und die Kategorien früher aus dem `state` der Aufgabenseite und
 * lud diese Seite nach jeder Änderung neu - beides Wissen, das nur dort
 * existiert. Damit war sie an ihr Modul genagelt, und die Übersicht bot
 * stattdessen ein Kärtchen mit zwei Knöpfen an, weil ihr der Rest nicht zur
 * Verfügung stand. Jetzt sagt der Aufrufer, wer schaut (`currentUserId`,
 * `isAdmin`), was er anzeigen kann (`users`, `categories`) und wie er sich
 * selbst auffrischt (`onChanged`) - der Kalender frischt seinen Tag auf, das
 * Widget seine Kachel, die Liste ihre Karten.
 *
 * `edit` ist bewusst injiziert und nicht eingebaut: das Formular gehört dem
 * Aufgabenmodul, nicht der Leseansicht. Wer keinen Mounter mitgibt, bekommt
 * eine Ansicht ohne Bearbeiten-Knopf statt einen, der ins Leere führt.
 *
 * `container` dient allein dazu, die Zeile der Aufgabe beim Löschen sofort
 * auszublenden; wer keinen mitgibt, sieht sie erst nach `onChanged` gehen.
 *
 * @param {{
 *   task: object,
 *   reminder?: object|object[]|null,
 *   users?: object[],
 *   currentUserId?: number|string|null,
 *   isAdmin?: boolean,
 *   categories?: object[],
 *   container?: HTMLElement|null,
 *   onChanged?: () => (void|Promise<void>),
 *   edit?: {mount?: (panel: HTMLElement, pane: HTMLElement) => void,
 *           standalone?: () => void}|null,
 *   pane?: HTMLElement|null,
 *   onClose?: () => void,
 *   onStale?: () => void,
 *   composeSubtask?: boolean,
 *   showCreator?: boolean,
 * }} options
 *
 * `pane` ist der Koerper der Detailspalte (Liste + Detail). Dort schliesst die
 * Ansicht nicht - die Auswahl in der Liste entscheidet, was dasteht -, und
 * `onClose` meldet nur, dass eine Aktion der Ansicht (Status, Ablage, Loeschen)
 * sie abgemeldet hat: die Umgebung zeichnet dann neu oder waehlt weiter.
 *
 * `onStale` ruft die Ansicht, wenn ein Schreibvorgang BESTAETIGT ist, aber das
 * Nachladen danach scheiterte: was dasteht, ist veraltet. Die Umgebung zeichnet
 * neu (in der Spalte: frisch vom Server oder der Fehlerzustand mit „Erneut
 * versuchen", utils/master-detail.ts) - die alten Aktionen kommen nie zurueck.
 */
export function openTaskDetail({
  task,
  reminder = null,
  users = [],
  currentUserId = null,
  isAdmin = false,
  categories = [],
  container = null,
  onChanged = () => {},
  edit = null,
  pane = null,
  onClose = null,
  onStale = null,
  composeSubtask = false,
  showCreator = false,
}: TaskDetailOptions) {
  const ctx: TaskDetailContext = { users, currentUserId, isAdmin, categories, container, onChanged, onStale, inPane: Boolean(pane), composeSubtask, showCreator };
  const archived = isArchived(task);
  const statusActions = archived ? [] : (STATUS_ACTIONS[task.status] ?? []);
  // Gesperrte Aufgabe (#830): der Weiterschalt-Knopf bleibt, Loeschen, Ablegen
  // und Bearbeiten fallen weg. Die Detailansicht ist der zweite Einstieg neben
  // der Zeile - blendete nur die Zeile aus, waere die Sperre hier zu umgehen.
  const canEdit = canEditTaskDefinition(task, null, ctx);

  const actions: DetailAction[] = canEdit ? [{
    id: 'task-detail-delete',
    label: t('common.delete'),
    variant: 'danger-outline',
    icon: 'trash-2',
    align: 'start',
    // Siehe closeDetailView: nach dem Löschen gibt es nichts mehr zu verwerfen,
    // und der await hält die optimistische Löschung zurück, bis der
    // Overlay-Slot frei ist.
    onClick: async ({ close }) => {
      await close({ force: true });
      deleteTaskWithUndo(String(task.id), ctx);
    },
  }] : [];

  // FAELLIGKEIT ENTFERNEN (#2705): selten gebraucht, deshalb im Menue „Mehr"
  // und nicht im Kopf, der auffaelligsten Stelle der Ansicht (Antwort des
  // Maintainers). `mayClearDueHere` sagt, wann es den Eintrag gibt.
  if (mayClearDueHere(task, reminder, { canEdit })) {
    actions.push(({
      id: CLEAR_DUE_BUTTON_ID,
      label: t('tasks.clearDue'),
      variant: 'ghost',
      icon: 'calendar-x',
      onClick: ({ button, close }) => clearDueFromDetail(task, reminder, button, ctx, close),
    }));
  }

  // Ablegen und Zurückholen sind derselbe Schalter - was er tut, hängt daran, wo
  // die Aufgabe gerade liegt.
  if (canEdit) {
    actions.push({
      id: 'task-detail-archive',
      label: archived ? t('tasks.unarchiveButton') : t('tasks.archiveButton'),
      variant: 'ghost',
      icon: archived ? 'archive-restore' : 'archive',
      onClick: ({ button, close }) => toggleTaskArchive(task, button, ctx, close),
    });
  }

  // Der häufigste Grund, eine Aufgabe zu öffnen, ist sie abzuhaken. Bisher
  // führte dieser Weg durch ein Formular mit sieben Auswahlfeldern.
  //
  // Bei `tasks: read` faellt er weg statt gesperrt dazustehen: er traegt keinen
  // Zustand, den er anzeigen koennte - was die Aufgabe IST, steht zwei Zeilen
  // darueber als "Status: offen". Ein grauer Knopf "Als erledigt markieren"
  // waere nur ein Versprechen, das der Server mit 403 einloest.
  // Die Schliessfunktion DIESER Ansicht (Sheet oder Spalte). Die Fusszeile
  // reicht sie nur an `onClick`; das Personenmenue daneben ist ein Popover,
  // dessen Eintraege spaeter kommen - der Ausloeser merkt sie sich deshalb.
  let viewClose: DetailClose = closeDetailView;
  const doers = doerChoices(task, ctx, archived);
  if (!isNavModuleReadOnly('tasks')) {
    // Der Primaerknopf (Erledigen/Wieder oeffnen) steht zuletzt, direkt vor
    // seinem Personenknopf: am Ende des Fusses, wo der Daumen liegt, und
    // Bearbeiten tritt sekundaer davor (withPrimaryEdit, `keepPrimary`).
    [...statusActions].sort((a, b) => ((a.variant === 'primary') as unknown as number) - ((b.variant === 'primary') as unknown as number)).forEach((step) => {
      actions.push({
        id: step.id,
        label: t(step.labelKey),
        variant: step.variant,
        icon: step.icon,
        onClick: ({ button, close }) => advanceTaskStatus(task, step.status, button, ctx, close),
      });
      if (step.id === 'task-detail-finish' && doers.length) {
        actions.push({
          id: DOER_BUTTON_ID,
          label: '',
          variant: 'ghost',
          icon: 'user-round-check',
          onClick: ({ close }) => { viewClose = close; },
        });
      }
    });
  }

  // MOBIL EINE REIHE (Re-Critique 2026-09-28, P8 / A3 P3-2): Starten und
  // Archivieren treten auf dem Telefon in EIN Mehr-Menue (detail-view.css);
  // am Desktop stehen sie weiter im Fuss, und dort gibt es den Knopf nicht.
  // Seit R19 auch Loeschen: mit Loeschen, Bearbeiten, Erledigen, Wer und
  // Mehr brach der Fuss auf dem Telefon wieder auf zwei Reihen.
  // SEIT R22 (D17) AUCH „WER HAT ERLEDIGT?": der Personenknopf stand als
  // Icon ohne Wort hinter dem Primaerknopf - ein zweites Ziel 0px neben
  // „Erledigen", das keiner als Frage las. Im Menue steht er als erster
  // Eintrag mit Wort („Erledigt von ..."); die Personen gehen ueber dem
  // Mehr-Knopf auf.
  const overflowIds = [DOER_BUTTON_ID, 'task-detail-start', CLEAR_DUE_BUTTON_ID, 'task-detail-archive', 'task-detail-delete'];
  if (actions.some((a) => overflowIds.includes(a.id!))) {
    actions.push({ id: MORE_BUTTON_ID, label: '', variant: 'ghost', icon: 'more-horizontal' });
  }

  openDetailView({
    title: task.title,
    key: `task:${task.id}`,
    size: 'lg',
    head: taskDetailHead(task),
    // DIE DETAILSPALTE (Liste + Detail, utils/master-detail.ts): dieselbe
    // Ansicht, nur in der rechten Spalte statt im Sheet. Bearbeiten fuehrt dort
    // ins eigene Formular-Modal (`edit.standalone`), weil die Spalte ein
    // Leseort ist; ohne `standalone` bleibt der Knopf weg.
    pane: pane ?? undefined,
    onClose: onClose ?? undefined,
    sections: renderTaskDetail(task, reminder, ctx),
    actions,
    // Erledigen bzw. Wieder oeffnen bleibt der Primaerknopf (siehe STATUS_ACTIONS).
    keepPrimary: true,
    edit: canEdit && edit ? {
      label: t('common.edit'),
      title: t('tasks.editTask'),
      mount: (panel, formPane) => edit.mount?.(panel, formPane),
      standalone: edit.standalone,
    } : undefined,
  });

  if (doers.length) {
    wireDetailDoerMenu(task, doers, ctx, (...args) => viewClose(...args), pane);
  }
  wireDetailMoreMenu(task, overflowIds, pane);
}

const MORE_BUTTON_ID = 'task-detail-more';

/**
 * Das Mehr-Menue des Detail-Fusses (jede Breite). Seine Eintraege LOESEN DIE ECHTEN
 * KNOEPFE AUS, statt eigene Handler zu tragen: Starten und Archivieren bleiben
 * (verborgen) im Fuss, damit statusActionButtons() sie weiter mitsperrt und
 * btnLoading() seinen Knopf findet - ein Handler, eine Sperrlogik.
 */
function wireDetailMoreMenu(task: Pick<DetailTask, 'id' | 'title'>, overflowIds: string[], pane: FooterRoot | null = null) {
  const root: FooterRoot = pane ?? document;
  const button = root.querySelector?.<HTMLElement>(`#${MORE_BUTTON_ID}`);
  if (!button) return;
  const targets = overflowIds.map((id) => root.querySelector?.<HTMLButtonElement>(`#${id}`)).filter(Boolean) as HTMLButtonElement[];
  if (!targets.length) { button.remove(); return; }
  const label = t('common.moreActionsNamed', { name: task.title });
  const panelId = `task-detail-more-${task.id}`;
  button.classList.add('btn--icon', 'popover-menu__trigger', 'task-detail__more');
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('popovertarget', panelId);

  const panel = document.createElement('div');
  panel.className = 'popover-menu';
  panel.id = panelId;
  panel.setAttribute('popover', '');
  panel.setAttribute('role', 'menu');
  for (const target of targets) {
    target.classList.add('task-detail__overflow');
    const doer = target.id === DOER_BUTTON_ID;
    const item = document.createElement('button');
    item.type = 'button';
    // Loeschen bleibt im Menue als destruktiv erkennbar.
    item.className = target.classList.contains('btn--danger-outline')
      ? 'popover-menu__item popover-menu__item--danger' : 'popover-menu__item';
    item.setAttribute('role', 'menuitem');
    const icon = document.createElement('i');
    icon.dataset.lucide = doer ? 'user-round-check'
      : target.querySelector<HTMLElement>('[data-lucide]')?.dataset.lucide
        ?? target.querySelector('svg[data-lucide]')?.getAttribute('data-lucide') ?? 'circle';
    icon.className = 'icon-md';
    icon.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.textContent = doer ? t('tasks.doneByMenuItem')
      : target.querySelector('.btn__label')?.textContent ?? target.textContent.trim();
    item.append(icon, name);
    item.addEventListener('click', () => {
      panel.hidePopover?.();
      if (target.disabled) return;
      if (!doer) { target.click(); return; }
      // Der Personenknopf ist verborgen (Rechteck 0/0) - an ihm gerechnet
      // ginge das Menue in der Fensterecke auf. Es steht ueber dem Mehr-Knopf,
      // an seiner Anfangskante, wo der Finger gerade war.
      const rect = button.getBoundingClientRect?.();
      const people = document.getElementById?.(target.getAttribute('popovertarget')!);
      showPopoverMenuAt(people!, rect ? { x: rect.left, y: rect.top - 4, above: true } : undefined);
    });
    panel.appendChild(item);
  }
  button.after(panel);
  installPopoverMenus(button.parentElement!);
  if (window.lucide) window.lucide.createIcons({ el: panel });
}

/**
 * „WER HAT ES ERLEDIGT?" IN DER DETAILANSICHT (R9 M1, #1205).
 *
 * Mobil hat die Frage ihren Platz in der Zeile abgegeben (tasks.css, Raster
 * unter 640px): dort nahm sie dem Titel die Breite und stand 0px neben dem
 * Haken. Das Detail ist der Tastatur- und Vorleseweg zu ihr, der Long-Press
 * auf die Zeile der schnelle (tasks.js, wireDoerContextMenu).
 *
 * DIESELBE SCHWELLE WIE IN DER ZEILE (renderDoerPicker): offen, nicht
 * abgelegt, und mindestens zwei Menschen zur Auswahl - ein Menue mit einem
 * Eintrag fragt nichts.
 */
const DOER_BUTTON_ID = 'task-detail-done-by';

function doerChoices(task: Pick<DetailTask, 'status'>, ctx: Pick<TaskDetailContext, 'users'>, archived: boolean): TaskPerson[] {
  if (archived || task.status === 'done') return [];
  if (isNavModuleReadOnly('tasks')) return [];
  const members = (ctx.users ?? []).filter((u) => u && u.id != null);
  return members.length >= 2 ? members : [];
}

function wireDetailDoerMenu(task: Pick<DetailTask, 'id' | 'title'>, doers: TaskPerson[], ctx: WriteContext, close: DetailClose, pane: FooterRoot | null = null) {
  const root: FooterRoot = pane ?? document;
  const button = root.querySelector?.<HTMLButtonElement>(`#${DOER_BUTTON_ID}`);
  if (!button) return;
  const label = t('tasks.doneByPick', { title: task.title });
  const panelId = `task-detail-doer-${task.id}`;
  button.classList.add('btn--icon', 'popover-menu__trigger', 'task-detail__doer');
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('popovertarget', panelId);

  const panel = document.createElement('div');
  panel.className = 'popover-menu';
  panel.id = panelId;
  panel.setAttribute('popover', '');
  panel.setAttribute('role', 'menu');
  for (const person of doers) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'popover-menu__item';
    item.setAttribute('role', 'menuitem');
    item.dataset.action = 'pick-doer';
    item.dataset.id = String(person.id);
    const icon = document.createElement('i');
    icon.dataset.lucide = 'user-round';
    icon.className = 'icon-md';
    icon.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.textContent = person.display_name ?? '';
    item.append(icon, name);
    item.addEventListener('click', () => completeFor(task, person, button, ctx, close));
    panel.appendChild(item);
  }
  button.after(panel);
  installPopoverMenus(button.parentElement!);
  if (window.lucide) window.lucide.createIcons({ el: panel });
}

// Ein Datum will gelesen werden: laenger als die drei Sekunden der Vorgabe,
// dieselbe Frist wie die Quittungen der Liste.
const SERIES_TOAST_MS = 5000;

async function completeFor(task: WritableTask, person: TaskPerson, button: LoadingButton, ctx: WriteContext, close: DetailClose) {
  const stop = btnLoading(button as HTMLButtonElement);
  const siblings = statusActionButtons().filter((el) => el !== button);
  siblings.forEach((el) => { el.disabled = true; });
  let response;
  try {
    response = await api.patch(`/tasks/${task.id}/status`, { status: 'done', done_by_user_id: person.id });
  } catch (err) {
    stop();
    siblings.forEach((el) => { el.disabled = false; });
    await sayWriteFailed(err, ctx, close);
    return;
  }
  task.status = 'done';
  // EIN Toast, nie zwei: bei einer Serie sagt derselbe Satz, wer es war UND
  // wann es weitergeht (#1603).
  const name = person.display_name ?? '';
  const seriesText = seriesDoneText(response, { name });
  if (seriesText) window.yuvomi!.showToast(seriesText, 'default', SERIES_TOAST_MS);
  else window.yuvomi!.showToast(t('tasks.doneByToast', { name }));
  await afterConfirmedWrite(ctx, close);
}

/**
 * Status aus der Detailansicht weiterschalten. Optimistisch: Der Knopf zeigt
 * den neuen Stand sofort, weil das Abhaken sonst wie ein verschluckter Klick
 * wirkt. Scheitert der Aufruf, kommt die alte Beschriftung zurück.
 */
/**
 * Die Statusknoepfe, die gerade in der Ansicht stehen.
 *
 * Gebraucht, seit eine offene Aufgabe ZWEI davon traegt (#1251). Vorher war je
 * Status genau einer da, und `btnLoading()` - das nur den angeklickten sperrt -
 * war damit ein vollstaendiger Riegel. Jetzt stehen Erledigen und Starten
 * nebeneinander, jeder mit eigenem Listener, und die Ansicht bleibt offen, bis
 * die Antwort da ist.
 *
 * WAS OHNE DEN RIEGEL PASSIERT, und es ist kein kosmetischer Schaden: wer auf
 * einer langsamen Leitung Erledigen tippt und dann Starten, schickt zwei
 * Schreibvorgaenge los. Der erste bucht Punkte, schreibt die Erledigung fort
 * und legt bei einer Serie die naechste Instanz an. Der zweite liest `prev`
 * frisch, findet `done` vor, und weil `prev.status === 'done' && status !==
 * 'done'` gilt, storniert er die Gutschrift, verwirft die Erledigung und
 * LOESCHT die eben angelegte Folgeinstanz (`discardRecurrenceFollowup` in
 * server/routes/tasks.js). Uebrig bleibt eine laufende Aufgabe, deren
 * Erledigung verschwunden ist - und bei einer Serie ihr naechster Termin dazu.
 */
const STATUS_ACTION_IDS = Object.values(STATUS_ACTIONS).flat().map((step) => step.id);

function statusActionButtons(): HTMLButtonElement[] {
  // Die Personenwahl (R9 M1) ist ein dritter Weg nach „erledigt" und wird
  // mitgesperrt, solange ein anderer laeuft.
  return [...new Set([...STATUS_ACTION_IDS, DOER_BUTTON_ID])]
    .map((id) => document.getElementById(id))
    .filter(Boolean) as HTMLButtonElement[];
}

async function advanceTaskStatus(task: WritableTask, status: string, button: LoadingButton, ctx: WriteContext, close: DetailClose = closeDetailView) {
  const previous = task.status;
  const stop = btnLoading(button as HTMLButtonElement);
  // Die Geschwister werden nur gesperrt, nicht in den Ladezustand versetzt: der
  // Spinner gehoert an den Knopf, den jemand gedrueckt hat.
  const siblings = statusActionButtons().filter((el) => el !== button);
  siblings.forEach((el) => { el.disabled = true; });
  let response;
  try {
    response = await api.patch(`/tasks/${task.id}/status`, { status });
  } catch (err) {
    task.status = previous;
    stop();
    siblings.forEach((el) => { el.disabled = false; });
    // Gescheitert ist ein Schreibvorgang, kein Laden - tasks.loadError („Aufgabe
    // konnte nicht geladen werden") beschriebe den falschen Vorgang.
    await sayWriteFailed(err, ctx, close);
    return;
  }
  task.status = status;
  // Eine erledigte Serie sagt, wann es weitergeht (#1603): die Ansicht schliesst
  // gleich, und die Umgebung zeigt danach eine offene Zeile, die aussieht wie
  // diese. Ohne Serie bleibt es still wie bisher - der Knopf selbst und die
  // verschwindende Zeile sind dort die Quittung.
  const seriesText = status === 'done' ? seriesDoneText(response, { title: task.title }) : null;
  if (seriesText) window.yuvomi!.showToast(seriesText, 'default', SERIES_TOAST_MS);
  await afterConfirmedWrite(ctx, close);
}

/**
 * Ein Schreibvorgang aus der Ansicht ist gescheitert: der Satz der App, nie der
 * des Servers (#1909). Gibt es die Aufgabe nicht mehr (geloescht oder privat
 * gestellt), hat die Ansicht nichts mehr zu zeigen - sie geht zu, und die
 * Umgebung kommt frisch, wie nach einem Erfolg.
 */
async function sayWriteFailed(err: unknown, ctx: WriteContext, close: DetailClose) {
  window.yuvomi!.showToast(errorSentence(err), 'danger');
  if (isAlreadyDeleted(err, 'tasks_task_not_found')) await afterConfirmedWrite(ctx, close);
}

/**
 * Nach einem BESTAETIGTEN Schreibvorgang: Ansicht abmelden, Umgebung nachladen.
 *
 * GETRENNT VOM SCHREIBEN, weil ein Fehler hier etwas anderes heisst. Stand
 * beides in einem catch, stellte ein gescheitertes Nachladen den alten Status
 * wieder her und gab die alten Knoepfe frei - in der Spalte, wo `close()` das
 * DOM nicht entfernt, stand dann nach einem erledigten Serientermin „Starten"
 * bedienbar da, und der Server haette die Erledigung umgekehrt und die
 * Folgeinstanz verworfen. Hier bleibt der neue Stand, die alten Aktionen
 * bleiben gesperrt, und die Umgebung zeichnet neu (`onStale`).
 */
async function afterConfirmedWrite(ctx: WriteContext, close: DetailClose) {
  try {
    // Der Stand steht bereits beim Server - eine Verwerfen-Frage danach böte
    // an, etwas rückgängig zu machen, was gar nicht mehr aussteht (#625).
    //
    // `close` ist das Schliessen DIESER Ansicht, nicht das globale der
    // Detailansicht: in der Detailspalte meldet es die Ansicht nur ab - das
    // globale ginge blind an das Modal und schloesse dort ein fremdes.
    await close({ force: true });
    await ctx.onChanged();
    // Der Fokus-Merker gehoert zu einem geschlossenen Dialog. In der Spalte hat
    // es keinen gegeben - ein Nachfassen setzte den Fokus in einen fremden
    // Zusammenhang; dort fuehrt die Umgebung ihn selbst.
    if (!ctx.inPane) refocusAfterRender();
  } catch {
    window.yuvomi!.showToast(t('tasks.listLoadError'), 'danger');
    ctx.onStale?.();
  }
}

/**
 * Ablegen bzw. Zurückholen aus der Detailansicht. Wie advanceTaskStatus schließt
 * die Ansicht danach: die Aufgabe wechselt die Liste, und ein Panel, das über
 * einem verschwundenen Eintrag stehen bleibt, hat nichts mehr zu zeigen.
 */
async function toggleTaskArchive(task: WritableTask, button: LoadingButton, ctx: WriteContext, close: DetailClose = closeDetailView) {
  const stop = btnLoading(button as HTMLButtonElement);
  const archived = isArchived(task);
  try {
    await setTaskArchived(task.id, !archived);
  } catch (err) {
    stop();
    await sayWriteFailed(err, ctx, close);
    return;
  }
  task.archived_at = archived ? null : new Date().toISOString();
  window.yuvomi!.showToast(archived ? t('tasks.unarchivedToast') : t('tasks.archivedToast'), 'success');
  // Derselbe Grund wie beim Status: ein gescheitertes Nachladen gibt den
  // Ablage-Knopf nicht frei - er zeigte den alten Stand und schaltete zurueck.
  await afterConfirmedWrite(ctx, close);
}

/**
 * „Zuletzt erledigt" für die Detailansicht - über die ganze Wiederholungskette,
 * nicht nur für die Instanz, die gerade offen daliegt.
 *
 * Nachgeladen statt mitgeliefert: die Aufgabenliste holt Dutzende Zeilen, und
 * eine Historie an jeder davon wäre Ladearbeit für eine Zeile, die man erst
 * beim Öffnen sieht.
 */
function seriesHistoryNode(task: DetailTask) {
  // Ohne eigene Ueberschrift: die Detailzeile traegt ihr Label schon, und eine
  // zweite daneben saehe aus wie ein zweiter Abschnitt.
  const list = document.createElement('div');
  list.className = 'detail-history';
  const placeholder = document.createElement('p');
  placeholder.className = 'detail-history__empty';
  placeholder.textContent = t('common.loading');
  list.appendChild(placeholder);

  api.get(`/tasks/${task.id}/completions?limit=10`).then((res: { data?: TaskCompletion[] }) => {
    const entries: TaskCompletion[] = res.data ?? [];
    list.replaceChildren();
    if (!entries.length) {
      const none = document.createElement('p');
      none.className = 'detail-history__empty';
      none.textContent = t('tasks.historySeriesEmpty');
      list.appendChild(none);
      return;
    }
    for (const entry of entries) {
      const row = document.createElement('p');
      row.className = 'detail-history__row';
      const when = document.createElement('span');
      when.className = 'detail-history__when';
      when.textContent = `${historyDayLabel(zonedDateKey(entry.completed_at))}, ${formatTime(entry.completed_at)}`;
      const who = document.createElement('span');
      who.className = 'detail-history__who';
      // Dieselbe Person wie im Haushaltsverlauf: wer es getan hat, und ohne
      // Benennung wer abgehakt hat (#1205). Stuende hier weiter `user_name`,
      // nennten zwei Ansichten desselben Vorgangs zwei verschiedene Namen.
      //
      // UND DERSELBE ZUSATZ, wenn abhakende und erledigende Person
      // auseinanderfallen. Nur `person_name` zu zeigen hiess, dass dieselbe
      // Zeile im Haushaltsverlauf "Lea - abgehakt von Mama" ist und hier bloss
      // "Lea": genau die Auskunft, die diese Aenderung neu aufbewahrt, ginge in
      // der einen der beiden Ansichten wieder verloren (Review Runde 1).
      who.textContent = entry.person_name
        || (entry.source === 'caldav' ? t('tasks.historyViaSync') : t('tasks.historyUnknownMember'));
      row.append(when, who);
      if (entry.done_by_user_id && entry.done_by_user_id !== entry.user_id) {
        const by = document.createElement('span');
        by.className = 'detail-history__by';
        by.textContent = t('tasks.historyTickedBy', { name: entry.user_name || t('tasks.historyUnknownMember') });
        row.append(by);
      }
      list.appendChild(row);
    }
  }).catch(() => {
    list.replaceChildren();
    const failed = document.createElement('p');
    failed.className = 'detail-history__empty';
    failed.textContent = t('tasks.historySeriesLoadError');
    list.appendChild(failed);
  });

  return list;
}

/**
 * Fuer die Tests: der Zeilenbauer der Teilaufgaben. Er ist die eine Stelle, an
 * der sich die Nur-lesen-Regel (#467) an dieser Ansicht MESSEN laesst - alles
 * andere hier haengt an `openDetailView` und damit am echten DOM.
 */
export const __test = { mayClearDueHere, clearDueFromDetail, CLEAR_DUE_BUTTON_ID, subtaskListNode, descriptionNode, documentListNode, doerChoices, wireDetailDoerMenu, wireDetailMoreMenu, DOER_BUTTON_ID, completeFor, advanceTaskStatus, toggleTaskArchive, toggleDescriptionCheck, commentRowNode, startCommentEdit, rotationDetailRow, creatorDetailRow, wireMentionSuggest };
