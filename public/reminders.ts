/**
 * Modul: Erinnerungen (Reminders)
 * Zweck: Clientseitiges Polling für fällige Erinnerungen, Browser-Benachrichtigungen,
 *        In-App-Toasts und Bell-Badge-Aktualisierung.
 * Abhängigkeiten: /api.js, /i18n.js, /shell/navigation.ts
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { isPushSubscribed } from '/push.ts';
import { moduleIconEl } from '/nav-icons.ts';
import { toastSurface, capPersistentToasts } from '/utils/toast-surface.ts';
import { dashboardRequest, fetchPendingReminders, forgetPendingReminders } from '/utils/dashboard-widgets.ts';
import { wallShowsOn } from '/utils/wall-mode.ts';
import { navigate } from '/shell/navigation.ts';
import { closeModal, isModalParked } from '/components/modal/index.ts';
import { isAskingToLeave } from '/utils/leave-guard.ts';

// --------------------------------------------------------
// Konfiguration
// --------------------------------------------------------

const POLL_INTERVAL_MS = 60_000; // 1 Minute

// Wie oft ein Poll kurz nachfassen darf, solange die Toast-Fläche der Shell noch
// nicht steht (Begründung in processReminders).
const MAX_DEFERRED_RETRIES = 5;

// --------------------------------------------------------
// Zustand
// --------------------------------------------------------

/** Eine Zeile aus `GET /reminders/pending` (server/routes/reminders.js), so weit sie hier gelesen wird. */
interface Reminder {
  id: number;
  entity_type: string;
  remind_at?: string | null;
  entity_title?: string | null;
  target_url?: string | null;
  cycle_anchor_kind?: string | null;
  cycle_owner_name?: string | null;
  assigned_from?: number | null;
  prevention_subject_name?: string | null;
  note?: string | null;
  move_notice?: { reason: string; item_name: string; back_list_name: string; target_list_name: string } | null;
}

let _pollTimer: ReturnType<typeof setInterval> | null = null;
/** Was diese Sitzung schon gezeigt hat: die Erinnerung und ihr Zeitpunkt. Eine Routine
 * stellt dieselbe Zeile auf den naechsten Durchgang (#3813); die id allein hielte den
 * fuer schon gezeigt. */
const _shown = new Map<number, string>();
/** What tells one showing of a reminder from the next. A meal reminder moved within the
 * past keeps its row under another time and was told already; moved ahead, or set anew,
 * it is a new row (server/services/meal-reminders.js), so its id says enough (#1702). */
const showing = (r: Reminder) => (r.entity_type === 'meal' ? 'shown' : r.remind_at ?? '');
let _isInitialized = false;
let _deferredRetries = 0;

// --------------------------------------------------------
// Browser-Benachrichtigungen
// --------------------------------------------------------

/**
 * Aktuellen Benachrichtigungs-Permission-Status zurückgeben.
 */
function notificationStatus(): NotificationPermission | 'unsupported' {
  if (!('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

/**
 * Browser-Benachrichtigung anfordern.
 */
async function requestPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  return Notification.requestPermission();
}

let _closing = false;
let _lastOpened = 0;

/**
 * Leads to the page of a reminder, from the toast and from the system
 * notification alike. navigate() closes an open form without asking, so the
 * question about unsaved input comes first. While such a question is up, from
 * here, from the form itself or from the page, only the user answers it. After
 * that the last call wins, as in navigate(). `opened` runs once the page has
 * changed: whoever stays, or went elsewhere meanwhile, keeps the reminder.
 */
async function openReminderPage(url: string, opened: () => void): Promise<void> {
  if (_closing || isModalParked() || isAskingToLeave()) return;
  _closing = true;
  try {
    if (!(await closeModal())) return;
  } finally {
    _closing = false;
  }
  _lastOpened += 1;
  const call = _lastOpened;
  const before = location.pathname;
  await navigate(url);
  if (call !== _lastOpened) return;
  const reached = location.pathname;
  // The page may refuse to be left (utils/leave-guard.ts), or another navigation may overtake
  // this one, and navigate() does not say so (#3863). A page may send on to another of its own
  // area (`/health/fasting` to `/health` without fasting): that one counts as reached.
  if (!isPath(url, reached) && (reached === before || areaOf(url) !== areaOf(reached))) return;
  opened();
}

const isPath = (url: string, path: string): boolean => url.split(/[?#]/)[0] === path;

/** `/health/fasting?tab=1` -> `health` */
const areaOf = (url: string): string => url.split(/[/?#]/)[1] ?? '';

const isAppUrl = (url: unknown): url is string => typeof url === 'string' && url.startsWith('/') && !url.startsWith('//');

/**
 * A tap on a push message: the service worker hands over the address (sw.js,
 * notificationclick) and loads it itself only when the window says that it does
 * not take it, never when it stays silent. Apart from init(): the reminders do
 * not run for every account, nor before the server has confirmed the session
 * (#3834).
 */
function answerPushTaps(isSignedIn: () => boolean): void {
  navigator.serviceWorker?.addEventListener('message', (event: MessageEvent) => {
    if (event.data?.type !== 'OPEN_PAGE' || !isAppUrl(event.data.url)) return;
    const ok = isSignedIn();
    event.ports[0]?.postMessage({ ok });
    if (ok) void openReminderPage(event.data.url, () => {});
  });
}

/**
 * Zeigt eine native Browser-Benachrichtigung an.
 *
 * Ihr Titel nennt die HERKUNFT, nicht den App-Namen - dieselbe Antwort, die das
 * Siegel im Toast gibt, auf dem einzigen Kanal, der sie tragen kann: eine
 * Systembenachrichtigung hat kein DOM, ihr `icon` zeigt nur ein Teil der
 * Plattformen. Denselben Titel setzt der Server fuer den Push-Weg
 * (REMINDER_TITLE_KEYS in server/services/notifications.js); hier uebersetzt der
 * Client, der seine eigene Sprache kennt.
 */
function showBrowserNotification(title: string, body: string, targetUrl: string | null = null) {
  if (isPushSubscribed()) return; // Web Push übernimmt die System-Benachrichtigung
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body, icon: '/icons/icon-192.png' });
    if (isAppUrl(targetUrl)) {
      n.onclick = () => {
        window.focus?.();
        void openReminderPage(targetUrl, () => n.close());
      };
    }
    setTimeout(() => n.close(), 8000);
  } catch {
    // Notification-API kann in bestimmten Kontexten fehlschlagen
  }
}

// --------------------------------------------------------
// Bell-Badge (Sidebar / Bottom-Nav)
// --------------------------------------------------------

/**
 * Aktualisiert den Badge-Zähler am Bell-Icon in der Navigation.
 */
function updateBellBadge(count: number) {
  const navLabel = count > 0
    ? t(count === 1 ? 'reminders.pendingBadgeTitle' : 'reminders.pendingBadgeTitlePlural', { count })
    : t('nav.reminders');
  document.querySelectorAll('[data-route="/reminders"]').forEach((navItem) => {
    navItem.setAttribute('aria-label', navLabel);
  });
  document.querySelectorAll<HTMLElement>('.reminder-bell-badge').forEach((badge) => {
    if (count > 0) {
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = count > 9 ? '9+' : String(count);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  });
}

// --------------------------------------------------------
// SVG-Helfer (DOM-API, kein innerHTML)
// --------------------------------------------------------

function createBellSvg() {
  const NS  = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');

  const path1 = document.createElementNS(NS, 'path');
  path1.setAttribute('d', 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9');
  const path2 = document.createElementNS(NS, 'path');
  path2.setAttribute('d', 'M13.73 21a2 2 0 0 1-3.46 0');

  svg.appendChild(path1);
  svg.appendChild(path2);
  return svg;
}

// --------------------------------------------------------
// Herkunft einer Erinnerung (Markensiegel, Block 2)
// --------------------------------------------------------

/**
 * DIE ERINNERUNGEN SIND EINE MISCHSTELLE, und zwar die einzige, die den Nutzer
 * von sich aus anspricht: eine Meldung erscheint, ohne dass man den Raum
 * betreten hat, in dem sie entstanden ist. Genau dort ist die Herkunft nicht
 * selbstverstaendlich - also traegt jede Meldung ihr Siegel (Herkunfts-Regel,
 * .impeccable/block2-brief.md).
 *
 * ERHOBEN, NICHT GERATEN: durch `/reminders/pending` laufen genau die
 * `entity_type`-Werte aus `VALID_ENTITY_TYPES` (server/routes/reminders.js),
 * und jeder ist an seiner Schreibstelle im Server belegt. Zwei setzt der
 * Nutzer selbst (`task`, `event`), die uebrigen leitet ihr Modul ab:
 * subscriptions.js, inventory/items.js, inventory/item-dates.js und
 * services/pantry-reminders.js. Medikamente laufen NICHT hierueber.
 *
 * KEINE ZAHL MEHR AN DIESER STELLE: hier stand "exakt drei", waehrend die
 * Tabelle unten laengst mehr trug - dieselbe Drift, gegen die die Modulliste
 * in CLAUDE.md bewusst keine Zahl nennt. Die Vollstaendigkeit haelt
 * test:fasting-reminders, nicht dieser Satz.
 *
 * GEBURTSTAGE SPRECHEN MIT DER STIMME DES KALENDERS, und das ist richtig:
 * `syncBirthdayReminder` (server/services/birthdays.js) haengt die Erinnerung an
 * den KALENDEREINTRAG des Geburtstags, nicht an den Geburtstag selbst. Die
 * Meldung zeigt damit die Herkunft, die die Zeile wirklich hat. Sie am `icon`
 * des Termins ('cake') zu erkennen waere ein Marker, der ungenauer schluesselt
 * als das Markierte - jeder Termin darf dieses Icon tragen.
 *
 * WER HIER FEHLT, FAELLT AUF DIE GLOCKE ZURUECK statt zu verschwinden: ein
 * kuenftiger `entity_type` zeigt den Erinnerungs-Ton und das Glocken-Zeichen,
 * bis er hier eingetragen ist.
 */
interface ReminderOrigin {
  accent: string;
  icon: string;
  labelKey: string;
  /** Same page as the push notification (REMINDER_ORIGINS in server/services/notifications.js). */
  url: string;
  toastTitleKey?: string;
  sentence?: boolean;
}

const REMINDER_ORIGINS: Record<string, ReminderOrigin> = {
  task:                   { accent: 'var(--module-tasks)',     icon: 'check-square', labelKey: 'nav.tasks', url: '/tasks' },
  event:                  { accent: 'var(--module-calendar)',  icon: 'calendar',     labelKey: 'nav.calendar', url: '/calendar' },
  subscription:           { accent: 'var(--module-budget)',    icon: 'wallet',       labelKey: 'subscriptions.tabLabel', url: '/budget?tab=subscriptions' },
  inventory_item:         { accent: 'var(--module-inventory)', icon: 'package',      labelKey: 'nav.inventory', url: '/inventory' },
  inventory_tracked_date: { accent: 'var(--module-inventory)', icon: 'package',      labelKey: 'nav.inventory', url: '/inventory' },
  pantry_item:            { accent: 'var(--module-pantry)',    icon: 'archive',      labelKey: 'nav.pantry', url: '/pantry' },
  cycle_period:           { accent: 'var(--module-health)',    icon: 'droplet',      labelKey: 'health.cycle.title', url: '/health' },
  cycle_log_nudge:        { accent: 'var(--module-health)',    icon: 'droplet',      labelKey: 'health.cycle.title', url: '/health' },
  schedule_entry:         { accent: 'var(--module-schedule)',  icon: 'briefcase-business', labelKey: 'nav.schedule', url: '/schedule/patterns' },
  schedule_extra_entry:   { accent: 'var(--module-schedule)',  icon: 'briefcase-business', labelKey: 'nav.schedule', url: '/schedule/patterns' },
  waste_pickup:           { accent: 'var(--module-waste)',     icon: 'trash-2',      labelKey: 'nav.waste', url: '/waste' },
  document_expiry:        { accent: 'var(--module-documents)', icon: 'calendar-clock', labelKey: 'nav.documents', url: '/documents' },
  health_prevention_due:  { accent: 'var(--module-health)',    icon: 'syringe',      labelKey: 'health.tabs.prevention', url: '/health/prevention' },
  fasting_goal:            { accent: 'var(--module-health)',    icon: 'timer',         labelKey: 'health.fasting.title', url: '/health/fasting' },
  fasting_next_start:      { accent: 'var(--module-health)',    icon: 'timer',         labelKey: 'health.fasting.title', url: '/health/fasting' },
  // Keine Erinnerung, sondern eine Meldung (#1912): der Toast traegt deshalb
  // den Namen des Moduls statt "Erinnerung" (`toastTitleKey`). Das Ziel setzt
  // der Server (`target_url`, die Liste, auf die der Artikel zurueckging).
  shopping_move_returned:  { accent: 'var(--module-shopping)',  icon: 'shopping-cart', labelKey: 'nav.shopping', toastTitleKey: 'nav.shopping', sentence: true, url: '/shopping' },
  event_rule:              { accent: 'var(--module-calendar)',  icon: 'calendar',      labelKey: 'nav.calendar', url: '/calendar' },
  meal:                    { accent: 'var(--module-meals)',     icon: 'utensils',      labelKey: 'nav.meals',    url: '/meals' },
};

function reminderTargetUrl(reminder: Reminder): string | null {
  const target = reminder.target_url || REMINDER_ORIGINS[reminder.entity_type]?.url;
  return typeof target === 'string' && target.startsWith('/') && !target.startsWith('//') ? target : null;
}

function createOriginSeal(entityType: string) {
  const origin = REMINDER_ORIGINS[entityType];
  const seal = document.createElement('span');
  // Hier stand zusaetzlich `module-seal--vivid`: der Toast ist die eine
  // umgekehrte Flaeche der App und brauchte deshalb das Vollton-Gesicht. Es
  // ist seit 2026-08-17 das einzige, also steht es in der Basisregel.
  seal.className = 'module-seal module-seal--sm';
  seal.setAttribute('aria-hidden', 'true');
  seal.style.setProperty('--seal-accent', origin?.accent ?? 'var(--module-reminders)');
  // Der Fallback oben deckt einen unbekannten entity_type ab; ein Icon-Name
  // ohne eigenes Zeichen faellt in moduleIconEl still auf Lucide zurueck.
  seal.appendChild(origin?.icon ? moduleIconEl(origin.icon) : createBellSvg());
  return seal;
}

// --------------------------------------------------------
// Erinnerungen anzeigen
// --------------------------------------------------------

/**
 * Verarbeitet eine Liste fälliger Erinnerungen und zeigt Toast + Browser-Notification.
 */
function processReminders(reminders: Reminder[]) {
  const newOnes = reminders.filter((r) => _shown.get(r.id) !== showing(r));
  if (!newOnes.length) return;

  let deferred = false;
  newOnes.forEach((reminder) => {
    // NUR MERKEN, WAS AUCH ERSCHIENEN IST.
    //
    // Vorher wanderte jede Erinnerung in `_shown`, BEVOR feststand, ob sie
    // eine Fläche gefunden hat. Beim ersten Laden gibt es die noch nicht:
    // `initReminders()` läuft im Auth-Guard von `navigate()`, die App-Shell mit
    // ihren Toast-Regionen entsteht ein paar hundert Zeilen später im SELBEN
    // Aufruf. Wer sich das Ungezeigte merkt, zeigt es nie wieder - die
    // Erinnerung war für diese Sitzung verbraucht, ohne je erschienen zu sein.
    if (!showReminderToast(reminder)) { deferred = true; return; }
    _shown.set(reminder.id, showing(reminder));
    const labelKey = REMINDER_ORIGINS[reminder.entity_type]?.labelKey;
    showBrowserNotification(
      labelKey ? t(labelKey) : t('reminders.toastTitle'),
      reminderBody(reminder),
      reminderTargetUrl(reminder),
    );
  });

  // Die Fläche entsteht im selben Rendergang wie dieser Poll, also lohnt ein
  // kurzer zweiter Anlauf statt der vollen Minute bis zum nächsten Intervall.
  // Begrenzt, damit ein Zustand ohne Shell (Logout mitten im Poll) nicht in
  // eine Dauerschleife läuft; der reguläre Poll bleibt der Auffangweg.
  if (deferred && _deferredRetries < MAX_DEFERRED_RETRIES) {
    _deferredRetries += 1;
    setTimeout(poll, 500);
  } else if (!deferred) {
    _deferredRetries = 0;
  }
}

/**
 * Bei cycle_period/cycle_log_nudge ist entity_title das rohe anchor_date, kein
 * Name - "Zyklus" mit einem nackten Datum sagt nicht, ob die Periode erwartet
 * wird oder der heutige Tag noch nicht geloggt ist. Gleiche Korrektur wie
 * server/services/notifications.js#cycleBody für den Push-Body, hier mit der
 * Locale des Empfängers statt der Haushaltssprache, weil der Client sie kennt.
 *
 * PARTNER-ERINNERUNG: server/services/notifications.js#cycleBody
 * unterscheidet den Partner-Fall (ein ganzer Satz mit Name + Datum statt
 * "Nächste Periode") über `reminder.cycle_anchor_kind === 'partner_period'`.
 * `GET /reminders/pending` (server/routes/reminders.js) liefert dieselben
 * zwei Felder auch hier mit: `cycle_anchor_kind` (dieselben Anker-Arten wie
 * server/services/cycle-reminders.js, der Partner-Anker heisst
 * 'partner_period') und `cycle_owner_name` (nur bei 'partner_period'
 * gesetzt). Ein aelterer Server ohne dieses Feld liefert schlicht
 * `undefined` - dann bleibt es beim bisherigen (eigenen) Text, kein Absturz
 * auf einen fehlenden Namen.
 *
 * FEHLT DER NAME TROTZ 'partner_period': der Text darf dann
 * NICHT auf den eigenen "Nächste Periode"-Text zurueckfallen - das behauptet
 * faelschlich die eigene Periode der empfangenden Person. Ein neutraler
 * Platzhaltertext (`partnerNextPeriodNeutral`) nennt niemanden.
 * @returns null für jede andere Erinnerungsart - Aufrufer fällt dann auf entity_title zurück.
 */
function cycleReminderBody(reminder: Reminder): string | null {
  if (reminder.entity_type === 'cycle_log_nudge') return t('health.cycle.settings.remindLogDaily');
  if (reminder.entity_type === 'cycle_period') {
    if (reminder.cycle_anchor_kind === 'partner_period') {
      if (reminder.cycle_owner_name) {
        return t('health.cycle.status.partnerNextPeriod', { name: reminder.cycle_owner_name, date: dateText(reminder.entity_title) });
      }
      return `${t('health.cycle.status.partnerNextPeriodNeutral')} - ${reminder.entity_title}`;
    }
    return `${t('health.cycle.status.nextPeriod')} - ${reminder.entity_title}`;
  }
  // Nur die geerbte Zeile (assigned_from gesetzt) nennt die betreute Person -
  // server/services/notifications.js#preventionDueBody haelt denselben Riegel
  // fuer die Push-Benachrichtigung; ohne dieses Gegenstueck hier saehe der
  // In-App-Toast bei zwei betreuten Personen nur den Typnamen, ohne zu sagen,
  // fuer wen (Review #1256).
  if (reminder.entity_type === 'health_prevention_due' && reminder.assigned_from != null && reminder.prevention_subject_name) {
    return `${reminder.entity_title} - ${reminder.prevention_subject_name}`;
  }
  return null;
}

function fastingReminderBody(reminder: Reminder): string | null {
  if (reminder.entity_type === 'fasting_goal') return t('health.fasting.goalReached');
  if (reminder.entity_type === 'fasting_next_start') return t('health.fasting.remindNext');
  return null;
}

/**
 * Ein ganzer Satz statt des nackten Artikelnamens (#1912): was zurueckging,
 * wohin, und warum. Die Namen kommen aus der Momentaufnahme der Meldung
 * (`move_notice`), nicht aus den Listen von jetzt.
 */
function moveReturnedBody(reminder: Reminder): string | null {
  if (reminder.entity_type !== 'shopping_move_returned') return null;
  const notice = reminder.move_notice;
  if (!notice) return null;
  return t(notice.reason === 'waited' ? 'shopping.moveReturned.waited' : 'shopping.moveReturned.refused', {
    item: notice.item_name, back: notice.back_list_name, target: notice.target_list_name,
  });
}

function mealReminderBody(reminder: Reminder): string | null {
  if (reminder.entity_type !== 'meal' || !reminder.note) return null;
  return reminder.entity_title ? `${reminder.entity_title} - ${reminder.note}` : reminder.note;
}

function reminderBody(reminder: Reminder): string {
  return moveReturnedBody(reminder) ?? mealReminderBody(reminder) ?? fastingReminderBody(reminder) ?? cycleReminderBody(reminder) ?? reminder.entity_title ?? '';
}

/**
 * Zeigt einen persistenten Toast für eine Erinnerung mit Verwerfen-Button.
 * @returns ob der Toast tatsächlich angehängt wurde
 */
function showReminderToast(reminder: Reminder): boolean {
  // Höflich, nicht bestimmend: die bestimmte Live-Region gehört den Meldungen,
  // die eine laufende Vorlesung unterbrechen dürfen (Fehler, Warnungen) -
  // dieselbe Zuordnung, die auch `showToast` in der Shell trifft.
  const container = toastSurface('polite');
  if (!container) return false;

  // Platz macht nur eine aeltere Erinnerung, nie die Rueckmeldung daneben.
  capPersistentToasts(container);

  const toast = document.createElement('div');
  toast.className = 'toast toast--reminder';
  // Ein ganzer Satz bricht um, statt nach dem ersten Wort abzuschneiden (#1912).
  if (REMINDER_ORIGINS[reminder.entity_type]?.sentence) toast.classList.add('toast--sentence');
  // Keine eigene Live-Rolle: die hoefliche Region sagt an. `role="alert"`
  // machte die Erinnerung bestimmt und liess sie doppelt ansagen.
  toast.dataset.reminderId = String(reminder.id);

  const seal = createOriginSeal(reminder.entity_type);

  const targetUrl = reminderTargetUrl(reminder);
  const textBlock = document.createElement('button');
  textBlock.className = 'toast__reminder-text';
  textBlock.setAttribute('type', 'button');

  const titleEl = document.createElement('strong');
  titleEl.textContent = t(REMINDER_ORIGINS[reminder.entity_type]?.toastTitleKey ?? 'reminders.toastTitle');

  const bodyEl = document.createElement('span');
  bodyEl.textContent = reminderBody(reminder);

  // KEIN DOPPELPUNKT MEHR ZWISCHEN BEIDEN. Er stammt aus einer einzeiligen
  // Fassung („Erinnerung: Zahnarzttermin"); der Textblock ist längst eine
  // Spalte (`flex-direction: column`), und ein Textknoten in einer Spalte ist
  // ein eigenes Flex-Item - der Doppelpunkt stand als eigene Zeile zwischen
  // Versal-Label und Titel. Ein Versal-Mikro-Label über seinem Wert braucht
  // ihn ohnehin nicht; die Zeile darunter IST der Wert.
  textBlock.appendChild(titleEl);
  textBlock.appendChild(bodyEl);

  const dismissBtn = document.createElement('button');
  dismissBtn.className = 'toast__undo';
  dismissBtn.textContent = t('reminders.dismiss');
  dismissBtn.addEventListener('click', () => {
    dismissReminder(reminder.id);
    toast.remove();
  });

  toast.appendChild(seal);
  toast.appendChild(textBlock);
  toast.appendChild(dismissBtn);
  container.appendChild(toast);

  // Reminder-Toasts bleiben 30 Sekunden sichtbar
  const dismissTimer = setTimeout(() => {
    toast.classList.add('toast--out');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
  }, 30_000);

  textBlock.addEventListener('click', () => {
    // An origin this client does not know has no page: only "Dismiss" may wave it away.
    if (!targetUrl) return;
    // On a phone the toast lies above an open form: whoever keeps their input keeps the reminder.
    void openReminderPage(targetUrl, () => {
      clearTimeout(dismissTimer);
      dismissReminder(reminder.id);
      toast.remove();
    });
  });

  return true;
}

// --------------------------------------------------------
// API-Aktionen
// --------------------------------------------------------

/**
 * Verwirft eine Erinnerung serverseitig.
 */
async function dismissReminder(id: number) {
  try {
    await api.patch(`/reminders/${id}/dismiss`, {});
    forgetPendingReminders();
    _shown.delete(id);
  } catch {
    // Netzwerkfehler ignorieren
  }
}

/**
 * Lädt fällige Erinnerungen vom Server und verarbeitet sie.
 *
 * UEBER EINER WAND FRAGT AUCH DIE GLOCKE DIE HAUSHALTSFASSUNG AB (#1817), und
 * die traegt keine Erinnerung: sonst stuende, was die Wand aus ihrem Programm
 * laesst, eine halbe Minute als Toast darueber und ginge als
 * Browser-Benachrichtigung hinaus. Derselbe Parameter wie beim Abruf der
 * Uebersicht (`dashboardRequest`), der Server entscheidet. Nichts wird als
 * gezeigt verbucht: verlaesst jemand die Wand, kommt die Erinnerung mit dem
 * naechsten Abruf. Ein gekoppeltes Display pollt gar nicht (router-navigate.js).
 */
async function poll({ fresh = false } = {}) {
  try {
    const wall = wallShowsOn();
    // Geteilt mit der Uebersicht (fetchPendingReminders in utils/dashboard-widgets.ts):
    // beim Start ging dieselbe Frage sonst zweimal hinaus. Das Intervall fragt ohnehin neu.
    const data = await fetchPendingReminders(dashboardRequest('/reminders/pending', { wall }), { get: (path: string) => api.get(path), fresh });
    // Persoenlich gefragt, ueber einer Wand angekommen (jemand ist waehrend
    // des Abrufs zur Uebersicht gewechselt): die Antwort gehoert nicht auf
    // diese Flaeche. Verworfen, nicht verbucht - der naechste Abruf fragt
    // passend.
    if (!wall && wallShowsOn()) return;
    const reminders = data.data ?? [];
    updateBellBadge(reminders.length);
    processReminders(reminders);
  } catch {
    // Polling-Fehler ignorieren (kann Offline-Zustand sein)
  }
}

// --------------------------------------------------------
// Öffentliche API
// --------------------------------------------------------

/**
 * Startet das Reminder-Polling. Idempotent.
 */
function init() {
  if (_isInitialized) return;
  _isInitialized = true;
  poll();
  _pollTimer = setInterval(poll, POLL_INTERVAL_MS);
}

/**
 * Stoppt das Polling (z.B. nach Logout).
 */
function stop() {
  if (_pollTimer) {
    clearInterval(_pollTimer);
    _pollTimer = null;
  }
  _isInitialized = false;
  forgetPendingReminders();
  _shown.clear();
  _deferredRetries = 0;
  updateBellBadge(0);
}

/**
 * Erzwingt sofortigen Poll (z.B. nach Erstellen einer Erinnerung).
 */
function refresh() {
  poll({ fresh: true });
}

export {
  answerPushTaps, init, stop, refresh, requestPermission, notificationStatus,
};
