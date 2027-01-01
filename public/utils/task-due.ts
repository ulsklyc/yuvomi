/**
 * Die Faelligkeit einer Aufgabe ausserhalb des Formulars entfernen.
 *
 * EINE AKTION FUER ALLES, WAS AN DER FAELLIGKEIT HAENGT. Wer eine Aufgabe
 * „ohne Datum" haben wollte, musste im Formular das Datum leeren, die Uhrzeit
 * leeren und die Erinnerung abschalten - drei Felder an zwei Enden des Dialogs,
 * und wer die Erinnerung vergass, bekam die Meldung ganz unten, unter der Falz.
 * Hier ist das ein Aufruf: Datum und Uhrzeit gehen zusammen, der Countdown
 * (ohne Faelligkeit zaehlt er auf nichts, `wireCountdownGate`) geht mit.
 *
 * DIE ERINNERUNGEN RAEUMT DER SERVER (#2705): wird `due_date` leer, loescht
 * der Trigger aus Migration 292 alle Erinnerungen der Aufgabe, die eigenen und
 * die der anderen Mitglieder. „Rueckgaengig" kann nur die EIGENE zurueckholen -
 * die fremden hat dieser Nutzer nie gesehen (`server/routes/reminders.js`
 * filtert nach `created_by`), also kennt er sie nicht. Wie viele es waren, sagt
 * die Antwort (`reminders_removed_others`), damit die Oberflaeche es nennen kann.
 *
 * Kein DOM, kein i18n: der Aufrufer reicht `api` herein, damit die Naht ohne
 * Browser messbar bleibt (test:task-clear-due).
 */

interface ReminderLike {
  from_default?: unknown;
  remind_at?: unknown;
  pushed_at?: unknown;
  sent?: unknown;
}

interface DueTask {
  countdown?: number | boolean | null;
}

interface DueTaskWithId extends DueTask {
  id: number | string;
  due_date?: string | null;
  due_time?: string | null;
}

interface RemovedOwnReminder {
  remind_at?: unknown;
  sent?: unknown;
}

interface TaskDueResponse {
  reminders_removed_others?: number | string | null;
  reminders_removed_own?: RemovedOwnReminder[] | null;
}

interface TaskDueApi {
  put(path: string, body?: unknown): Promise<{ data?: TaskDueResponse | null } | null | undefined>;
}

/**
 * Der Koerper fuer PUT /tasks/:id, der die Faelligkeit entfernt. Der Countdown
 * wird nur mitgeschickt, wenn er gesetzt war - nicht mitgeschickt heisst am
 * Server „nicht angefasst" (#647).
 *
 * @param task
 * @returns
 */
export function dueClearBody(task: DueTask | null | undefined): { due_date: null; due_time: null; countdown?: number } {
  return { due_date: null, due_time: null, ...(task?.countdown ? { countdown: 0 } : {}) };
}

/**
 * Die eigenen, gespeicherten Erinnerungszeitpunkte - so, wie die Leseansicht
 * sie bekommt (ein Objekt, eine Liste oder nichts). One of the default setting
 * is not among them: the server makes it again from the date (#1036), and
 * writing it back would turn it into a reminder set by hand.
 *
 * @param reminders
 * @returns
 */
export function ownRemindAts(reminders: ReminderLike | Array<ReminderLike | null> | null | undefined): string[] {
  const list = Array.isArray(reminders) ? reminders : (reminders ? [reminders] : []);
  return list
    .filter((r) => !r?.from_default)
    .map((r) => (r)?.remind_at)
    .filter((at): at is string => typeof at === 'string' && at.length > 0)
    .map((at) => at);
}

/**
 * Die eigenen Zeitpunkte, die schon gemeldet waren (`pushed_at` gesetzt). Beim
 * Zurueckholen sagt der Aufrufer sie dem Server (`already_sent`), sonst meldete
 * sich eine vergangene Erinnerung nach „Rueckgaengig" ein zweites Mal.
 *
 * @param reminders
 * @returns
 */
export function sentRemindAts(reminders: ReminderLike | Array<ReminderLike | null> | null | undefined): string[] {
  const list = Array.isArray(reminders) ? reminders : (reminders ? [reminders] : []);
  return list
    .filter((r) => (r)?.pushed_at && !r.from_default)
    .map((r) => (r)!.remind_at)
    .filter((at): at is string => typeof at === 'string' && at.length > 0)
    .map((at) => at);
}

/**
 * Entfernt die Faelligkeit einer Aufgabe; der Server nimmt Countdown-Feld und
 * alle Erinnerungen der Aufgabe im selben Schritt mit.
 *
 * @param api
 * @param task
 * @param reminders  die eigenen Erinnerungen an der Aufgabe
 * @returns
 */
export async function clearTaskDue(api: TaskDueApi, task: DueTaskWithId, reminders: ReminderLike | Array<ReminderLike | null> | null | undefined): Promise<{ ownReminderGone: boolean; othersRemoved: number; restore: () => Promise<void> }> {
  const before = {
    due_date: task.due_date ?? null,
    due_time: task.due_time ?? null,
    countdown: task.countdown ? 1 : 0,
  };
  let remindAts = ownRemindAts(reminders);
  let alreadySent = sentRemindAts(reminders);
  const response = await api.put(`/tasks/${task.id}`, dueClearBody(task));
  const othersRemoved = Math.max(0, Number(response?.data?.reminders_removed_others) || 0);
  // DIE GANZE EIGENE MENGE KOMMT VOM SERVER (Review #2706): die Ansicht kennt
  // nur die juengste Erinnerung (GET /reminders), und ihr Stand ist der vom
  // Oeffnen - ein Ladefehler sah aus wie „keine". Die Antwort nennt jede
  // eigene, die mitging, mit `sent` zum Zeitpunkt des Loeschens.
  const removedOwn = response?.data?.reminders_removed_own;
  if (Array.isArray(removedOwn)) {
    remindAts = ownRemindAts(removedOwn);
    alreadySent = removedOwn.filter((r) => r?.sent).map((r) => r.remind_at).filter((at): at is string => typeof at === 'string' && at.length > 0);
  }
  const ownReminderGone = remindAts.length > 0 && !!before.due_date;

  return {
    ownReminderGone,
    othersRemoved,
    /**
     * Der Gegenweg fuer „Rueckgaengig": die alte Faelligkeit und, wenn sie mit
     * weg war, die eigene Erinnerung. PUT /reminders ersetzt die Menge in einem
     * Zug, auch wenn es mehr als eine war. Die Erinnerungen der anderen kommen
     * nicht zurueck - der Toast sagt das vorher.
     */
    restore: async () => {
      await api.put(`/tasks/${task.id}`, {
        due_date: before.due_date,
        due_time: before.due_time,
        ...(before.countdown ? { countdown: 1 } : {}),
      });
      if (ownReminderGone) {
        await api.put(`/reminders?entity_type=task&entity_id=${task.id}`, {
          remind_ats: remindAts,
          ...(alreadySent.length ? { already_sent: alreadySent } : {}),
        });
      }
    },
  };
}
