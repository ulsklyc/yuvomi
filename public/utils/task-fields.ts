/**
 * Modul: Aufgaben-Felder (geteilte Domaenenschicht)
 * Zweck: Was ein Feld einer Aufgabe BEDEUTET - liegt sie in der Ablage, darf
 *        ich sie umschreiben, wie heisst ihre Kategorie, wie liest sich ihre
 *        Faelligkeit. Reine Funktionen ohne DOM und ohne Seiten-State.
 * Abhaengigkeiten: i18n.js (t, Datums-/Zeitformate), utils/date.js,
 *                  utils/timezone.js, utils/document-preview.ts
 *
 * Warum eigene Datei: Diese Regeln beantworten dieselbe Frage in der Liste, in
 * der Leseansicht und - seit die Uebersicht dieselbe Leseansicht oeffnet - auch
 * dort. Solange sie in `pages/tasks.js` wohnten, war die einzige Art, sie
 * anderswo zu benutzen, sie abzuschreiben; genau das war in `dashboard.js`
 * passiert. Eine Regel, die an zwei Stellen steht, ist eine Regel, die
 * auseinanderlaeuft.
 */

import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { parseLocalDateKey } from '/shared/date.ts';
import { nowFields } from '/shared/timezone.ts';
import { isPreviewable } from '/utils/document-preview.ts';
import { isNavModuleReadOnly } from '/permissions.ts';

interface TaskLike {
  archived_at?: string | null;
  locked?: number | boolean | null;
  created_by?: number | string | null;
  external_rrule?: string | null;
  is_recurring?: number | boolean | null;
  recurrence_rule?: string | null;
  parent_task_id?: number | string | null;
  due_date?: string | null;
  due_time?: string | null;
}

interface TaskViewer {
  isAdmin?: boolean;
  currentUserId?: number | string | null;
}

interface CategoryLike {
  key: string;
  label_key?: string | null;
  name?: string | null;
}

interface DocumentLike {
  mime_type?: string | null;
}

interface DocumentWithId extends DocumentLike {
  id: number | string;
}

interface DueText {
  label: string;
  cls: string;
}

// --------------------------------------------------------
// Prioritaet und Status
// --------------------------------------------------------

export const PRIORITIES = () => [
  { value: 'urgent', label: t('tasks.priorityUrgent'), color: 'var(--color-priority-urgent)' },
  { value: 'high',   label: t('tasks.priorityHigh'),   color: 'var(--color-priority-high)'   },
  { value: 'medium', label: t('tasks.priorityMedium'), color: 'var(--color-priority-medium)' },
  { value: 'low',    label: t('tasks.priorityLow'),    color: 'var(--color-priority-low)'    },
  { value: 'none',   label: t('tasks.priorityNone'),   color: 'var(--color-priority-none)'   },
];

export const PRIO_ORDER = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

// Die Zustände, die eine Aufgabe im Lauf durchläuft. Das Archiv steht seit #688
// NICHT mehr darunter: Ablegen und Erledigen sind zwei Aussagen, und solange sie
// sich ein Feld teilten, löschte das Ablegen das Erledigt-Sein.
export const STATUSES = () => [
  { value: 'open',        label: t('tasks.statusOpen')       },
  { value: 'in_progress', label: t('tasks.statusInProgress') },
  { value: 'done',        label: t('tasks.statusDone')       },
];

// In der Filterleiste bleibt das Archiv ein Wert neben den Status - dort ist es
// eine Frage („was zeige ich?"), keine Eigenschaft. Der Server nimmt
// `status=archived` genau dafür entgegen.
export const FILTER_STATUSES = () => [...STATUSES(), { value: 'archived', label: t('tasks.statusArchived') }];

export const PRIORITY_LABELS = () => Object.fromEntries(PRIORITIES().map((p) => [p.value, p.label]));
export const STATUS_LABELS   = () => Object.fromEntries(FILTER_STATUSES().map((s) => [s.value, s.label]));

/**
 * Wie heisst dieser Zustand? Fuer jedes Zeichen, das den Zustand NENNT statt
 * eine Handlung anzubieten (Leserecht, Tablett). Es sind drei Zustaende, nicht
 * zwei: die Frage „erledigt oder nicht?" rief eine begonnene Aufgabe „offen",
 * waehrend der Ring daneben gelb „in Bearbeitung" zeigte. Ein unbekannter Wert
 * liest sich als offen - so, wie ihn auch der Ring zeichnet.
 */
export function statusLabel(status: string): string {
  const labels = STATUS_LABELS();
  return labels[status] ?? labels.open;
}

// --------------------------------------------------------
// Ablage und Sperre
// --------------------------------------------------------

/** Liegt die Aufgabe in der Ablage? Einzige Stelle, die das entscheidet. */
export function isArchived(task: TaskLike | null | undefined): boolean {
  return !!task?.archived_at;
}

/**
 * Darf ich die DEFINITION dieser Aufgabe ändern? (#830)
 *
 * Spiegelt die Serverregel Wort für Wort: gesperrt heißt, nur Ersteller:in und
 * Admins dürfen umschreiben, ablegen oder löschen - abhaken, kommentieren und
 * sich selbst eintragen bleibt für alle offen. Der Server entscheidet, hier
 * wird nur die Oberfläche danach gerichtet; laufen die beiden auseinander,
 * bietet das UI einen Knopf an, der in einem 403 endet.
 *
 * `parent` ist die Elternaufgabe einer Unteraufgabe: die erbt die Sperre, weil
 * sie ein Punkt derselben Anweisung ist.
 *
 * WER FRAGT, STEHT IM AUFRUF. Solange die Regel in der Aufgabenseite wohnte,
 * las sie den Betrachter aus deren `state` - unsichtbar fuer jeden anderen
 * Aufrufer, und damit eine Regel, die sich nur an einer Stelle stellen liess.
 *
 * @param task
 * @param parent
 * @param viewer
 */
export function canEditTaskDefinition(task: TaskLike | null, parent: TaskLike | null = null, viewer: TaskViewer = {}): boolean {
  // NUR-LESEN SCHLAEGT DIE EIGENE URHEBERSCHAFT. Die Sperre aus #830 fragt, wem
  // eine einzelne Aufgabe gehoert; das Modulrecht fragt, ob dieser Nutzer
  // ueberhaupt in Aufgaben schreiben darf - und die zweite Frage kommt zuerst.
  // Sie steht hier und nicht in den Renderern, weil sonst dieselbe Antwort in
  // der Zeile, in der Leseansicht und im Unteraufgaben-Knopf je einmal
  // geschrieben stuende. Der Server entscheidet verbindlich (#467); dies ist
  // die ehrliche Oberflaeche dazu.
  if (isNavModuleReadOnly('tasks')) return false;
  const lock = task?.locked ? task : (parent?.locked ? parent : null);
  if (!lock) return true;
  if (viewer.isAdmin) return true;
  return Number(lock.created_by) === Number(viewer.currentUserId);
}

/**
 * Wird diese Aufgabe nur in einer anderen App abgehakt? (#2506, #2515)
 *
 * Spiegelt die Serverregel (`continuesForeignSeries`): eine Serie aus iOS
 * Erinnerungen oder Tasks.org fuehrt Yuvomi weiter, wenn ihre Regel abbildbar
 * war (der Abruf hat sie dann als Serie eingelesen) und sie hier noch eine
 * Serie mit Faelligkeit ist. Sonst antwortet das Abhaken mit
 * `task_foreign_series`, und die Oberflaeche sagt das, bevor jemand es
 * versucht.
 */
export function repeatsElsewhere(task: TaskLike | null | undefined): boolean {
  if (!task?.external_rrule) return false;
  return !(task.is_recurring && task.recurrence_rule && !task.parent_task_id
    && foreignRuleFitsDue(task.recurrence_rule, task.due_date, task.due_time));
}

/**
 * Dieselbe Frage wie `foreignRuleFitsDue` im Server: eine Monatsserie am 29.
 * bis 31. und eine Jahresserie am 29. Februar klemmt Yuvomi, RFC 5545 nicht;
 * ein Ende gilt nur als reines Datum an einer Serie ohne Uhrzeit.
 */
function foreignRuleFitsDue(rule: string | null | undefined, dueDate: string | null | undefined, dueTime: string | null | undefined = null): boolean {
  if (!rule || !dueDate) return false;
  const day = String(dueDate).slice(5, 10);
  const value = String(rule).replace(/^RRULE:/i, '').toUpperCase();
  const until = /(?:^|;)UNTIL=([^;]*)/.exec(value)?.[1];
  if (until !== undefined && (dueTime || !/^\d{8}$/.test(until))) return false;
  if (/(^|;)FREQ=MONTHLY(;|$)/.test(value) && !/(^|;)BYMONTHDAY=-1(;|$)/.test(value)) return Number(day.slice(3)) <= 28;
  if (/(^|;)FREQ=YEARLY(;|$)/.test(value)) return day !== '02-29';
  return true;
}

// --------------------------------------------------------
// Kategorien
// --------------------------------------------------------

// Fallback-Kategorie (kanonischer Key). Kategorien sind seit #494 benutzer-
// verwaltbar und werden aus /tasks/meta/options in state.categories geladen.
export const FALLBACK_CATEGORY = 'misc';

// Label einer Kategorie auflösen: Seed-Kategorien tragen label_key (i18n),
// benutzerdefinierte tragen name. Unbekannte Keys (z. B. Due-Gruppen-Strings)
// werden unverändert zurückgegeben.
export function catLabel(key: string, categories: CategoryLike[] | null = []): string {
  const c = (categories ?? []).find((x) => x.key === key);
  if (!c) return key;
  return c.label_key ? t(c.label_key) : (c.name || c.key);
}

// The reminder list a synced task comes from (#3800). The server names the account only
// where two lists the reader sees share a name, so it is there exactly when it is needed.
export function syncedListLabel(list: { name: string; account_name?: string | null }): string {
  return list.account_name ? `${list.name} · ${list.account_name}` : list.name;
}

// DIE REIHENFOLGE DER KATEGORIEN STEHT IN DEN DATEN, NICHT IM ALPHABET (#845).
//
// Hier sortierte die Gruppierung `a.localeCompare(b, 'de')` - über den KEY, und
// über eine fest verdrahtete Sprache. Das war gleich dreifach falsch: die im
// Kategorie-Verwalter gezogene Reihenfolge (`sort_order`, seit #494 per
// PATCH /tasks/categories/reorder gespeichert) blieb wirkungslos, sortiert
// wurde der interne Schlüssel statt des sichtbaren Labels (`misc` steht unter
// M, angezeigt wird „Sonstiges"), und eine französische Oberfläche bekam
// deutsche Sortierregeln.
//
// `state.categories` kommt vom Server bereits nach `sort_order` sortiert -
// die Position IN dieser Liste ist damit die einzige Wahrheit über die
// Reihenfolge. Dieselbe Regel führt contacts.js seit #357.
export function catSortIndex(key: string, categories: CategoryLike[] | null = []): number {
  const i = (categories ?? []).findIndex((c) => c.key === key);
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
}

// --------------------------------------------------------
// Tags (#586)
// --------------------------------------------------------

export const MAX_TAGS = 32;
export const MAX_TAG_LEN = 64;

/** Tag-Liste säubern; Groß-/Kleinschreibung eint (erste Schreibweise gewinnt). */
export function normalizeTagList(list: unknown[] | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list ?? []) {
    const tag = String(item ?? '').trim().slice(0, MAX_TAG_LEN).trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

// --------------------------------------------------------
// Verknüpfte Dokumente (#503, #733)
// --------------------------------------------------------

export function docMime(doc: DocumentLike): string {
  return String(doc.mime_type || '').split(';')[0].trim().toLowerCase();
}

// Vorschaubar -> /preview (inline), sonst /download. Welche Typen das sind, steht
// einmal in utils/document-preview.ts, nicht hier.
export function docHref(doc: DocumentWithId): string {
  return isPreviewable(doc.mime_type)
    ? `/api/v1/documents/${doc.id}/preview`
    : `/api/v1/documents/${doc.id}/download`;
}

export function docIcon(doc: DocumentLike): string {
  const mime = docMime(doc);
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'file-text';
  return 'file';
}

// --------------------------------------------------------
// Fälligkeit
// --------------------------------------------------------

export function formatDueDate(dateStr: string | null | undefined, timeStr: string | null | undefined, isDone: boolean = false): DueText | null {
  if (!dateStr) return null;

  // Zonenlose WANDUHRZEIT, nicht Zeitpunkt. `new Date(`${dateStr}T${timeStr}`)`
  // machte aus "21:00" einen Zeitpunkt der BROWSER-Zone, den formatTime
  // anschliessend in die Anzeigezone umrechnete - mit Haushalt auf Honolulu und
  // Browser in Berlin stand an einer fuer 21:00 eingetragenen Aufgabe 9:00.
  // Dieselbe Uhr entschied ueber "heute"/"morgen", und die Gruppierung nebenan
  // folgt seit #829 laengst `todayKey()`: dieselbe Ansicht ging damit nach zwei
  // Uhren, eine Aufgabe konnte unter "Morgen" stehen und "Heute faellig" heissen.
  const dayKey = String(dateStr).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return null;
  const dueTime = timeStr ? String(timeStr).slice(0, 5) : null;
  if (timeStr && !/^\d{2}:\d{2}$/.test(dueTime!)) return null;
  const dueStamp = `${dayKey}T${dueTime ?? '23:59'}`;

  const now = nowFields();
  if (!now) return null;
  const p2 = (n: number): string => String(n).padStart(2, '0');
  const todayDay = `${now.year}-${p2(now.month)}-${p2(now.day)}`;
  const nowStamp = `${todayDay}T${p2(now.hour)}:${p2(now.minute)}`;

  // Kalendertage, nicht Millisekunden: ueber eine Sommerzeitgrenze liegen zwei
  // Tage nicht 24h auseinander, ihre Keys aber immer genau einen.
  const calDayDiff = Math.round(
    ((parseLocalDateKey(dayKey) as unknown as number) - (parseLocalDateKey(todayDay) as unknown as number)) / (1000 * 60 * 60 * 24),
  );

  const timeLabel = dueTime ? `, ${formatTime(dueStamp)}` : '';

  /* DAS JAHR STEHT NUR DA, WO ES ETWAS UNTERSCHEIDET.
   *
   * Gemessen bei 390px: die Metazeile hat 228px, und „Überfällig · 11.08.2026"
   * allein belegte 154px davon - mit dem Prioritäts-Chip davor lief die Zeile
   * über und schnitt sich selbst an („11.08.202|6"). Das Jahr war dabei die
   * einzige Angabe, die nichts beitrug: eine Aufgabe, die dieses Jahr fällig
   * ist, sagt mit „11.08." dasselbe in 35px weniger.
   *
   * Seit R23 sagt das `dateText` (utils/date-format.ts) fuer die ganze App:
   * Reihenfolge und Trenner der Datumsformat-Praeferenz, das Jahr nur
   * ausserhalb des laufenden. */
  const dateLabel = dateText(dayKey, { today: todayDay });
  const fullLabel = dueTime ? `${dateLabel}, ${formatTime(dueStamp)}` : dateLabel;

  // Erledigte/archivierte Aufgaben können nicht überfällig sein - neutrales Datum.
  if (isDone) {
    return { label: fullLabel, cls: '' };
  }

  // Beide Seiten sind Wanduhrzeit DERSELBEN Zone und damit als Text vergleichbar.
  if (dueStamp < nowStamp) {
    return { label: `${t('tasks.overdue')} · ${fullLabel}`, cls: 'due-date--overdue' };
  }
  if (calDayDiff === 0) {
    return { label: `${t('tasks.dueToday')}${timeLabel}`, cls: 'due-date--today' };
  }
  if (calDayDiff === 1) {
    return { label: `${t('tasks.dueTomorrow')}${timeLabel}`, cls: '' };
  }
  return { label: fullLabel, cls: '' };
}

/**
 * When a routine's turn is (#1713), in place of `formatDueDate`: a routine is
 * never overdue, it is due, coming up, or has been waiting. `days` is the
 * distance from today, negative once the day has passed.
 */
export function routineDueText(dateStr: string | null | undefined): (DueText & { days: number }) | null {
  const dayKey = String(dateStr ?? '').slice(0, 10);
  const now = nowFields();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || !now) return null;
  const today = `${now.year}-${String(now.month).padStart(2, '0')}-${String(now.day).padStart(2, '0')}`;
  const days = Math.round(
    ((parseLocalDateKey(dayKey) as unknown as number) - (parseLocalDateKey(today) as unknown as number)) / 86_400_000,
  );
  if (days < 0) return { days, label: t('tasks.routineWaiting', { count: -days }), cls: 'due-date--today' };
  if (days === 0) return { days, label: t('tasks.dueToday'), cls: 'due-date--today' };
  if (days === 1) return { days, label: t('tasks.dueTomorrow'), cls: '' };
  return { days, label: t('tasks.routineInDays', { count: days }), cls: '' };
}

// --------------------------------------------------------
// Quittung nach dem Abhaken einer Serie (#1603)
// --------------------------------------------------------

/**
 * Der Text, der nach einem bestaetigten Abhaken sagt, wann es weitergeht -
 * oder null, wenn dieser Haken keine Serie fortgeschrieben hat.
 *
 * WARUM ES IHN GIBT: der Server legt beim Erledigen einer wiederkehrenden
 * Aufgabe sofort die naechste an. Die Ansicht laedt neu und zeigt eine offene
 * Zeile, die aussieht wie die eben abgehakte - bei „ab Erledigung wiederholen"
 * sogar mit demselben Datum. Der Haken war gebucht, es sah nur aus wie ein
 * verschluckter Tipp.
 *
 * EIN HELFER FUER ALLE WEGE (Detailansicht, Haken, Wisch, Personenwahl, Brett,
 * Wandtablett): jeder reicht die Antwort von PATCH /tasks/:id/status herein
 * und nimmt mit `?? t(...)` seinen bisherigen Text, wenn es keine Serie war.
 * Das Bearbeiten-Formular reicht die Antwort von PUT /tasks/:id herein, die
 * das Feld nach derselben Regel traegt (#1620).
 * So bleibt es je Haken bei EINEM Toast - mit `name` sagt derselbe Satz auch,
 * wer es erledigt hat, statt dass zwei Meldungen uebereinander stehen.
 *
 * DAS DATUM kommt aus `formatDueDate` und damit aus den Formatierern der
 * Einstellung und der Uhr des Haushalts: Tag und Monat, das Jahr nur, wo es
 * etwas unterscheidet. `isDone = true` waehlt die neutrale Form - „Ueberfaellig"
 * oder „Heute faellig" gehoeren an die Zeile, nicht in diesen Satz.
 *
 * @param response
 * @param who die benannte Person (#1205), falls es eine gibt,
 *   und der Titel der Aufgabe fuer den Satz ohne Person
 * @returns
 */
export function seriesDoneText(response: { data?: { next_due_date?: string | null } | null } | null | undefined, { name, title }: { name?: string | null; title?: string | null } = {}): string | null {
  const next = response?.data?.next_due_date;
  const due = next ? formatDueDate(next, null, true) : null;
  if (!due) return null;
  if (name) return t('tasks.seriesDoneByToast', { name, date: due.label });
  // DER SATZ NENNT DIE AUFGABE (Critique R24, Uebergabe S2; R22 D6
  // "‹Objekt› ‹Verb›"): "Erledigt - naechstes Mal am 04.11." sagte nicht,
  // WAS - neben jedem anderen Haken der Liste, der "„Titel“ erledigt." sagt.
  return title
    ? t('tasks.seriesDoneNamed', { title, date: due.label })
    : t('tasks.seriesDoneToast', { date: due.label });
}
