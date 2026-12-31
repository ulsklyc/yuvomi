/**
 * Module: Housekeeping - visits
 * Purpose: check-in and check-out, visits, their payment and calendar links.
 *          registerVisitRoutes is called by index.ts on the one router.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { collectErrors, date, num, str, id as validateId, MAX_TEXT, MAX_TITLE } from '../../api/formats.ts';
import { isAdminRequest, refuseAdmin } from '../../middleware/require-admin.js';
import { validateRequest } from '../../api/validate-request.ts';
import { minutesBetween, computeHourlyAmount } from '../../services/housekeeping-billing.js';
import { assertDocumentsNotDeleting, sendDocumentDeletionConflict } from '../../services/document-deletion-lock.js';
import {
  assertDocumentLinkTargetsAvailable,
  documentViewer,
  sendDocumentLinkRefusal,
} from '../../services/document-links.js';
import { formatDateKey, formatMoney, householdRegion, resolveHouseholdFormats, translate } from '../../utils/i18n.js';
import { mirroredFieldsChanged, queueEventDeletion, markInlineOutbound } from '../../services/calendar-outbound.js';
import {
  householdTimeZone,
  daysBetweenDateKeys,
  localToUTCPrecise,
  shiftDateKey,
  utcToWall,
} from '../../utils/timezone.js';
import { recordLocalColorChoice } from '../../services/legacy-color-snapshot.js';
import { paymentTaskAudience, normalizePaymentTaskAudience } from '../../services/payment-task-audience.js';
import { syncTaskCompletion } from '../../services/task-completions.js';
import { checkInInstantMs, latestVisit } from '../../services/housekeeping-month.js';
import { personAvatarUrlSql } from '../../services/person-avatar.js';
import {
  DEFAULT_CALENDAR_COLOR,
  userId,
  nowIso,
  currentMonth,
  householdMonthOf,
  monthVisits,
  localDayContext,
  publicSession,
  loadOpenSession,
  loadWorkers,
  reconcilePaymentTasks,
  loadWorkerById,
  monthlySummary,
  isUnbilled,
  mayWriteHousekeeping,
  receiptAccess,
  MASKED_RECEIPTS,
} from './core.ts';

const HOUSEKEEPING_EVENT_ICON = 'paintbrush';

const PAYMENT_TASKS_PREF = 'housekeeping_payment_tasks';

function housekeepingPaymentTasksEnabled(database: ReturnType<typeof db.get> = db.get()) {
  const row = database.prepare('SELECT value FROM sync_config WHERE key = ?').get(PAYMENT_TASKS_PREF);
  return row?.value === '1';
}

function defaultDailyRate() {
  const worker = loadWorkers().find((row: any) => !isUnbilled(row));
  if (worker) return Number(worker.daily_rate || 0);
  const row = latestVisit(db.get(), householdTimeZone(db.get()));
  return Number(row?.daily_rate || 0);
}

// Die Oberfläche schickt Titel und Beschreibung fertig übersetzt mit
// (`visitTextPayload` in public/pages/housekeeping.js). Diese Fallbacks greifen
// für alles, was die API direkt anspricht - MCP, Skripte, Integrationen. Sie
// standen fest auf Englisch, obwohl die Texte in `calendar_events`/`tasks`
// landen und von dort in API, ICS-Feed und Sync gehen; deshalb dieselbe
// Datensprache wie bei den Geburtstags-Terminen (#631, #632). Die Locale-Keys
// sind dieselben, die der Client benutzt - eine Formulierung, zwei Aufrufer.
function visitTitleFallback(database: ReturnType<typeof db.get>, worker: any) {
  const { locale } = resolveHouseholdFormats(database);
  return translate(locale, 'housekeeping.calendarVisitTitle', { name: worker.display_name });
}

function paymentTitleFallback(database: ReturnType<typeof db.get>, worker: any) {
  const { locale } = resolveHouseholdFormats(database);
  return translate(locale, 'housekeeping.paymentTaskTitle', { name: worker.display_name });
}

function paymentDescriptionFallback(database: ReturnType<typeof db.get>, visitDate: string, amount: number) {
  const { locale, dateFormat, currency } = resolveHouseholdFormats(database);
  return translate(locale, 'housekeeping.paymentTaskDescription', {
    date: formatDateKey(visitDate, dateFormat),
    amount: formatMoney(amount, { locale, currency, region: householdRegion(database) }),
  });
}

function createVisitCalendarEvent(database: ReturnType<typeof db.get>, worker: any, checkIn: string, actorId: any, title: string | null = null, visitDateOverride: string | null = null) {
  const visitDate = visitDateOverride || checkIn.slice(0, 10);
  const result = database.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, all_day, color, icon, assigned_to, created_by, external_source,
       series_authored)
    VALUES (?, ?, NULL, 1, ?, ?, ?, ?, 'local', 1)
  `).run(
    title || visitTitleFallback(database, worker),
    visitDate,
    worker.calendar_color || DEFAULT_CALENDAR_COLOR,
    HOUSEKEEPING_EVENT_ICON,
    worker.user_id,
    actorId,
  );
  database.prepare('INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, ?)')
    .run(result.lastInsertRowid, worker.user_id);
  return result.lastInsertRowid;
}

// Wer die Zahlungsaufgabe sieht, steht an EINER Stelle fuer Check-in und
// Besuch: services/payment-task-audience.js (Migration 250 traegt eine
// eingefrorene Kopie).
function createPaymentTask(database: ReturnType<typeof db.get>, worker: any, checkIn: string, amount: number, actor: any, title: string | null = null, description: string | null = null, visitDateOverride: string | null = null) {
  const audience = paymentTaskAudience(database, actor.id, actor.amounts);
  if (!audience) return null;
  const visitDate = visitDateOverride || checkIn.slice(0, 10);
  const result = database.prepare(`
    INSERT INTO tasks (title, description, due_date, priority, category, status, created_by, assigned_to, visibility)
    VALUES (?, ?, ?, 'medium', 'household', 'open', ?, ?, 'assignees')
  `).run(
    title || paymentTitleFallback(database, worker),
    description || paymentDescriptionFallback(database, visitDate, amount),
    visitDate,
    audience.createdBy,
    audience.assignees[0],
  );
  const assign = database.prepare('INSERT OR IGNORE INTO task_assignments (task_id, user_id) VALUES (?, ?)');
  for (const id of audience.assignees) assign.run(result.lastInsertRowid, id);
  return result.lastInsertRowid;
}

/**
 * Der Tag (YYYY-MM-DD) und die Uhrzeit (HH:MM:SS) eines gespeicherten
 * `check_in` auf der Uhr des Haushalts. `check_in.slice(0, 10)` ist der
 * UTC-Tag: ein Besuch um 00:30 in Berlin stand sonst am Vortag (#1540).
 */
function householdWallOf(checkIn: string, tz: string) {
  const ms = checkInInstantMs(checkIn, tz);
  return ms === null ? null : utcToWall(new Date(ms).toISOString(), tz);
}

// `visitDate` ist der Tag, den die Person im Formular gewaehlt hat - derselbe,
// auf den der Check-in Termin und Zahlungsaufgabe gelegt hat (`local_date`).
// Hier stand `checkIn.slice(0, 10)`, der UTC-Tag des Besuchs (#1540).
function updateVisitLinks(database: ReturnType<typeof db.get>, session: any, worker: any, visitDate: string, dailyRate: number, extras: number, eventTitle: string | null = null, paymentTitle: string | null = null, paymentDescription: string | null = null) {
  if (session.calendar_event_id) {
    // Datum, Titel und Farbe des Termins stehen in MIRRORED_FIELDS. Ein Besuch,
    // den der Apple-Sync bereits hochgeladen hat, trägt external_source='apple'
    // und erreicht den Provider nur noch über outbound_dirty - ohne die
    // Vormerkung bliebe die Verschiebung eines Besuchs lokal (dieselbe Lücke wie
    // bei den Geburtstags-Titeln in #632).
    const before = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(session.calendar_event_id);
    database.prepare(`
      UPDATE calendar_events
      SET title = COALESCE(?, title),
          start_datetime = ?,
          end_datetime = NULL,
          all_day = 1,
          color = ?,
          -- Die Farbe kommt von der Betreuungskraft, nicht vom Provider: mit dem
          -- Flag daneben führt Yuvomi sie auch weiter (#899). Ohne es schriebe
          -- der Outbound sie als CSS3-Namen hinaus und der nächste Inbound-Lauf
          -- holte den gerundeten Wert zurück - der Besuch wechselte still seine
          -- Farbe, obwohl niemand sie angefasst hat.
          color_modified = 1,
          icon = ?
      WHERE id = ?
    `).run(
      eventTitle,
      visitDate,
      worker?.calendar_color || DEFAULT_CALENDAR_COLOR,
      HOUSEKEEPING_EVENT_ICON,
      session.calendar_event_id,
    );
    const after = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(session.calendar_event_id);
    // Die Farbe der Betreuungskraft ist eine lokale Wahl: ein gespiegelter
    // Besuch ist damit keine Altlast der Farb-Heilung (#1270) mehr.
    if (before && after && after.external_source === 'caldav'
        && String(before.color ?? '').toLowerCase() !== String(after.color ?? '').toLowerCase()) {
      recordLocalColorChoice(database, [session.calendar_event_id]);
    }
    // Marker inline statt über markEventOutbound: markEventOutbound lehnt
    // einen schreibgeschützten Provider ab (`google_readonly`). Der Marker ist
    // aber nicht nur ein Push-Auftrag, sondern auch der Schutz davor, dass der
    // Inbound die lokale Änderung überschreibt - `if (existing?.outbound_dirty)
    // continue`. Ohne ihn verlöre ein verschobener Besuch sein Datum an den
    // alten Serverstand, sobald jemand den Nur-Lesen-Modus einschaltet.
    //
    // Der Feldvergleich bleibt derselbe: mirroredFieldsChanged prüft genau die
    // Felder, die zum Provider gespiegelt werden.
    //
    // Ob die Zeile vormerkbar ist (gespiegelt, und bei CalDAV mit Konto, #1860),
    // entscheidet markInlineOutbound - ein Leser mit birthdays.js.
    if (before && mirroredFieldsChanged(before, after)) {
      markInlineOutbound(database, after);
    }
  }
  if (session.payment_task_id) {
    const totalAmount = Number(dailyRate || 0) + Number(extras || 0);
    database.prepare(`
      UPDATE tasks
      SET title = COALESCE(?, title),
          description = COALESCE(?, description),
          due_date = ?
      WHERE id = ?
    `).run(
      paymentTitle,
      paymentDescription || paymentDescriptionFallback(database, visitDate, totalAmount),
      visitDate,
      session.payment_task_id,
    );
    // Eine Aufgabe von vor R20 steht noch auf `all`: wer ihren Besuch anfasst,
    // zieht sie auf die Regel nach - auch eine erledigte, das Anfassen ist eine
    // bewusste Handlung (die Migration laesst erledigte stehen).
    normalizePaymentTaskAudience(database, session.payment_task_id);
  }
}

function deleteVisitLinks(database: ReturnType<typeof db.get>, session: any) {
  if (session.calendar_event_id) {
    // Beim Provider liegende Kopie mit abräumen: ein reines DELETE hier ließe
    // den Termin in iCloud/Google/Nextcloud stehen, und der nächste Inbound-Lauf
    // spielte ihn womöglich wieder ein.
    const event = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(session.calendar_event_id);
    if (event) queueEventDeletion(database, event);
    database.prepare('DELETE FROM calendar_events WHERE id = ?').run(session.calendar_event_id);
  }
  if (session.payment_task_id) database.prepare('DELETE FROM tasks WHERE id = ?').run(session.payment_task_id);
}

// The callers need a yes/no to stop; the refusal itself is the one of every
// admin gate (refuseAdmin, phase 2 C2).
function assertAdmin(req: any, res: any) {
  if (isAdminRequest(req)) return true;
  refuseAdmin(req, res);
  return false;
}

// Ein bezahlter Besuch ist abgerechnet: der Betrag ist an eine reale Person
// geflossen. Bis zur Bezahlung darf jedes Mitglied Datum, Satz und Extras
// pflegen - wer die Hilfe ein- und auscheckt, korrigiert auch den Zettel.
// Danach gilt dieselbe Grenze wie beim Anlegen des Arbeitsverhaeltnisses
// (POST /worker): nur ein Admin aendert, loescht oder bucht einen bezahlten
// Besuch erneut (GHSA-4p5w-5346-8598).
function mayTouchSettled(row: any, req: any) {
  return !row.paid_at || isAdminRequest(req);
}

function assertMayTouchSettled(existing: any, req: any, res: any) {
  if (mayTouchSettled(existing, req)) return true;
  return assertAdmin(req, res);
}

function visitCapabilities(row: any, req: any, viewer: Record<string, any> = MASKED_RECEIPTS) {
  const writable = mayWriteHousekeeping(req);
  const touchable = writable && mayTouchSettled(row, req);
  // Bezahlen ist eine Geldhandlung: wer keine Betraege sieht, bezahlt nicht.
  const payable = writable && viewer.amounts === true && !isUnbilled(row);
  return {
    can_edit: touchable,
    can_delete: touchable,
    can_mark_paid: payable && !row.paid_at,
    can_mark_unpaid: payable && Boolean(row.paid_at) && isAdminRequest(req),
  };
}

// Wer schreiben, aber keine Betraege sehen darf, schreibt auch keine: die
// Betragsfelder und die Texte der Zahlungsaufgabe (die den Betrag nennen) aus
// dem Body zaehlen dann nicht. Sonst haette der Dialog, der die Werte nie
// gesehen hat, sie mit 0 ueberschrieben.
function payment403(res: any) {
  res.status(403).json({ error: 'Payments need permission to see housekeeping amounts.', code: 403, reason: 'amounts_hidden' });
}

/** So lange nach dem Auschecken nimmt "Rueckgaengig" es zurueck (Minuten). */
const REOPEN_WINDOW_MINUTES = 10;

export function registerVisitRoutes(router: any) {
  registerVisitListRoutes(router);
  registerVisitDetailRoutes(router);
  registerVisitLifecycleRoutes(router);
}

function registerVisitListRoutes(router: any) {
  router.get('/summary', validateRequest(), (req: any, res: any) => {
    // `?month=` is YYYY-MM (years 1001 to 9999) or empty: HOUSEKEEPING_MONTH_PATTERN in the schema (#2810).
    const monthValue = req.query.month || currentMonth();
    const viewer = receiptAccess(req);
    res.json({
      data: {
        current_session: publicSession(loadOpenSession(), viewer),
        default_daily_rate: viewer.amounts ? defaultDailyRate() : null,
        summary: monthlySummary(monthValue, viewer),
      },
    });
  });

  router.get('/work-sessions', validateRequest(), (req: any, res: any) => {
    reconcilePaymentTasks();
    // `?month=` is YYYY-MM (years 1001 to 9999) or empty: HOUSEKEEPING_MONTH_PATTERN in the schema (#2810).
    const monthValue = req.query.month || currentMonth();
    const { start, end, keep, order } = monthVisits(monthValue);
    const rows = db.get().prepare(`
      SELECT * FROM housekeeping_work_sessions
      WHERE check_in >= ? AND check_in < ?
    `).all(start, end).filter(keep).sort(order);
    const receipts = receiptAccess(req).preload(rows);
    res.json({ data: rows.map((row: any) => publicSession(row, receipts)) });
  });

  router.get('/visits', validateRequest(), (req: any, res: any) => {
    reconcilePaymentTasks();
    // `?month=` is YYYY-MM (years 1001 to 9999) or empty: HOUSEKEEPING_MONTH_PATTERN in the schema (#2810).
    const monthValue = req.query.month || currentMonth();
    const vWorkerId = req.query.worker_id !== undefined && req.query.worker_id !== ''
      ? validateId(req.query.worker_id, 'worker_id')
      : { value: null, error: null };
    if (vWorkerId.error) return res.status(400).json({ error: vWorkerId.error, code: 400 });
    const { start, end, keep, order } = monthVisits(monthValue);
    const rows = db.get().prepare(`
      SELECT hws.*,
             hw.payment_schedule,
             u.display_name AS worker_name,
             u.avatar_color AS worker_avatar_color,
             ${personAvatarUrlSql('u')} AS worker_avatar_data,
             t.status AS payment_task_status,
             t.title AS payment_task_title
      FROM housekeeping_work_sessions hws
      LEFT JOIN housekeeping_workers hw ON hw.id = hws.worker_id
      LEFT JOIN users u ON u.id = hw.user_id
      LEFT JOIN tasks t ON t.id = hws.payment_task_id
      WHERE hws.check_in >= ? AND hws.check_in < ?
        AND (? IS NULL OR hws.worker_id = ?)
    `).all(start, end, vWorkerId.value, vWorkerId.value).filter(keep).sort(order);
    const receipts = receiptAccess(req).preload(rows);
    const visits = rows.map((row: any) => ({
      ...publicSession(row, receipts),
      worker_name: row.worker_name ?? null,
      worker_avatar_color: row.worker_avatar_color ?? DEFAULT_CALENDAR_COLOR,
      worker_avatar_data: row.worker_avatar_data ?? null,
      payment_schedule: row.payment_schedule ?? 'monthly',
      payment_task_status: row.payment_task_status ?? null,
      payment_task_title: row.payment_task_title ?? null,
      receipt_document_name: receipts.view(row).receipt_document_name,
      total_amount: receipts.amounts && !isUnbilled(row) ? Number(row.daily_rate || 0) + Number(row.extras || 0) : null,
      ...(receipts.amounts ? {} : { payment_task_status: null, payment_task_title: null }),
      ...visitCapabilities(row, req, receipts),
    }));
    // No sums where nothing is billed: only visits without billing, or an empty
    // month of a household that bills nobody (#1704).
    const billed = rows.length
      ? rows.some((row: any) => !isUnbilled(row))
      : !loadWorkers().length || loadWorkers().some((row: any) => !isUnbilled(row));
    const totals = receipts.amounts && billed ? visits.reduce((acc: any, visit: any) => {
      if (visit.total_amount === null) return acc;
      acc.total += visit.total_amount;
      if (visit.paid_at) acc.paid += visit.total_amount;
      else acc.pending += visit.total_amount;
      return acc;
    }, { total: 0, paid: 0, pending: 0 }) : null;
    res.json({ data: { month: monthValue, visits, totals } });
  });

  router.post('/work-sessions/check-in', validateRequest(), (req: any, res: any) => {
    if (loadWorkers().length === 0) {
      return res.status(400).json({ error: 'Add a housekeeper before checking in.', code: 400 });
    }
    const vWorkerId = validateId(req.body.worker_id, 'worker_id');
    if (vWorkerId.error) return res.status(400).json({ error: vWorkerId.error, code: 400 });
    const worker = loadWorkerById(vWorkerId.value);
    if (!worker) return res.status(404).json({ error: 'Housekeeper not found.', code: 404, reason: 'housekeeping_worker_not_found' });
    const workerRateType = worker.rate_type || 'daily';
    const workerHourlyRate = worker.hourly_rate ?? 0;
    // Nur eine OFFENE Sitzung sperrt. Vorher sperrte jede Sitzung des Tages,
    // auch eine laengst abgeschlossene - geteilte Schichten, eine Pause mit
    // Wiederaufnahme und zwei getrennte Besuche am selben Tag waren damit
    // unmoeglich (#1138).
    if (loadOpenSession(worker.id)) return res.status(409).json({ error: 'This housekeeper is already checked in.', code: 409, reason: 'housekeeping_already_checked_in' });

    // Ohne Betragsrecht (R20) kommt der Satz aus dem Profil und nicht aus dem
    // Body - der Knopf, der ihn schickte, kannte ihn nicht.
    const viewer = receiptAccess(req);
    // A worker without billing takes nothing from the body either (#1704).
    const unbilled = isUnbilled(worker);
    const body = viewer.amounts && !unbilled ? req.body : {
      ...req.body,
      daily_rate: workerRateType === 'daily' ? Number(worker.daily_rate || 0) : 0,
      extras: 0,
      payment_title: undefined,
      payment_description: undefined,
    };
    const vDailyRate = num(body.daily_rate, 'daily_rate', { required: true });
    const vExtras = num(body.extras, 'extras');
    const vEventTitle = str(body.event_title, 'event_title', { max: MAX_TITLE, required: false });
    const vPaymentTitle = str(body.payment_title, 'payment_title', { max: MAX_TITLE, required: false });
    const vPaymentDescription = str(body.payment_description, 'payment_description', { max: MAX_TEXT, required: false });
    const errors = collectErrors([vDailyRate, vExtras, vEventTitle, vPaymentTitle, vPaymentDescription]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    if (vDailyRate.value! < 0 || (vExtras.value ?? 0) < 0) {
      return res.status(400).json({ error: 'Amounts must be greater than or equal to zero.', code: 400 });
    }

    const actorId = userId(req);
    const checkIn = nowIso();
    // Termin und Zahlungsaufgabe liegen am Tag des Check-ins - gelesen an
    // derselben Uhr wie "heute" auf der Seite (#1556).
    const context = localDayContext(req.body, new Date(checkIn));
    const result = withTx(db.get(), () => {
      const eventId = createVisitCalendarEvent(db.get(), worker, checkIn, actorId, vEventTitle.value, context.localDate);
      const totalAmount = Number(vDailyRate.value || 0) + Number(vExtras.value || 0);
      const taskId = !unbilled && housekeepingPaymentTasksEnabled(db.get())
        ? createPaymentTask(db.get(), worker, checkIn, totalAmount, { id: actorId, amounts: viewer.amounts }, vPaymentTitle.value, vPaymentDescription.value, context.localDate)
        : null;
      return db.get().prepare(`
        INSERT INTO housekeeping_work_sessions (worker_id, check_in, check_out, daily_rate, extras, calendar_event_id, payment_task_id, created_by, rate_type, hourly_rate)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(worker.id, checkIn, null, vDailyRate.value, vExtras.value ?? 0, eventId, taskId, actorId, workerRateType, workerHourlyRate);
    });
    const row = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json({ data: publicSession(row, viewer), summary: monthlySummary(currentMonth(), viewer) });
  });
}

function registerVisitDetailRoutes(router: any) {
  router.get('/visits/:id', validateRequest(), (req: any, res: any) => {
    const vId = validateId(req.params.id, 'id');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const row = db.get().prepare(`
      SELECT hws.*,
             hw.payment_schedule,
             u.display_name AS worker_name,
             u.avatar_color AS worker_avatar_color,
             ${personAvatarUrlSql('u')} AS worker_avatar_data,
             t.status  AS payment_task_status,
             t.title   AS payment_task_title
      FROM housekeeping_work_sessions hws
      LEFT JOIN housekeeping_workers hw ON hw.id = hws.worker_id
      LEFT JOIN users u ON u.id = hw.user_id
      LEFT JOIN tasks t ON t.id = hws.payment_task_id
      WHERE hws.id = ?
    `).get(vId.value);
    if (!row) return res.status(404).json({ error: 'Visit not found.', code: 404, reason: 'housekeeping_visit_not_found' });
    const receipts = receiptAccess(req);
    const visit = {
      ...publicSession(row, receipts),
      worker_name: row.worker_name ?? null,
      worker_avatar_color: row.worker_avatar_color ?? null,
      worker_avatar_data: row.worker_avatar_data ?? null,
      payment_schedule: row.payment_schedule ?? 'monthly',
      payment_task_status: receipts.amounts ? (row.payment_task_status ?? null) : null,
      payment_task_title: receipts.amounts ? (row.payment_task_title ?? null) : null,
      receipt_document_name: receipts.view(row).receipt_document_name,
      total_amount: receipts.amounts && !isUnbilled(row) ? Number(row.daily_rate || 0) + Number(row.extras || 0) : null,
      ...visitCapabilities(row, req, receipts),
    };
    res.json({ data: visit });
  });

  router.put('/visits/:id', validateRequest(), (req: any, res: any) => {
    try {
      const vId = validateId(req.params.id, 'id');
      if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
      const existing = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(vId.value);
      if (!existing) return res.status(404).json({ error: 'Visit not found.', code: 404, reason: 'housekeeping_visit_not_found' });
      if (!assertMayTouchSettled(existing, req, res)) return;

      // Ohne Betragsrecht (R20) bleiben Satz, Extras und Minuten, wie sie sind;
      // aendern laesst sich dann nur, was der Dialog auch zeigt (Tag, Beleg).
      const viewer = receiptAccess(req);
      // The same for a visit without billing: it stays at nothing (#1704).
      const body = viewer.amounts && !isUnbilled(existing) ? req.body : {
        ...req.body,
        daily_rate: existing.daily_rate,
        extras: existing.extras,
        minutes_worked: undefined,
        payment_title: undefined,
        payment_description: undefined,
      };
      const vDate = date(body.date, 'date', true);
      // Der Tag, den das Formular vorbelegt hat - siehe unten bei `baseDay`.
      const vOriginalDate = date(body.original_date, 'original_date', false);
      const isHourly = existing.rate_type === 'hourly';
      const vDailyRate = num(body.daily_rate, 'daily_rate', { required: !isHourly });
      const vExtras = num(body.extras, 'extras');
      const vEventTitle = str(body.event_title, 'event_title', { max: MAX_TITLE, required: false });
      const vPaymentTitle = str(body.payment_title, 'payment_title', { max: MAX_TITLE, required: false });
      const vPaymentDescription = str(body.payment_description, 'payment_description', { max: MAX_TEXT, required: false });
      const vReceiptId = body.receipt_document_id !== undefined && body.receipt_document_id !== null && body.receipt_document_id !== ''
        ? validateId(body.receipt_document_id, 'receipt_document_id')
        : { value: null, error: null };
      // A whole number or null (schema); without the amounts right the body has none.
      const minutesWorked = isHourly ? (body.minutes_worked ?? null) : null;
      const errors = collectErrors([vDate, vOriginalDate, vDailyRate, vExtras, vEventTitle, vPaymentTitle, vPaymentDescription, vReceiptId]);
      if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
      // Der Beleg folgt Regel 2 aus services/document-links.js: entfernen oder
      // ersetzen kann man nur, was man sieht (#1358). Wer den GESPEICHERTEN Beleg
      // nicht sieht, bekommt seine ID maskiert (`receiptAccess`), und der Dialog
      // schickt dann `null` zurueck - das heisst "behalten", nicht "loesen", ohne
      // jede weitere Pruefung. JEDE Zahl ist dann dieselbe 403, auch die
      // gespeicherte: fragte der Zweig erst "unveraendert?", antwortete die
      // richtig geratene ID mit 200 (oder 409 aus der Loeschsperre) und alle
      // anderen mit 403 - bei fortlaufenden rowids ein Orakel fuer die maskierte
      // ID. Die Sichtbarkeit steht deshalb VOR jedem Vergleich mit ihr.
      // Eine NEUE Verknuepfung verlangt Zugriff auf das Dokumente-Modul
      // (Mitgliedsrecht UND Token-Scope) und die Sichtbarkeit des Dokuments; ein
      // unsichtbares faellt wie bisher still auf `null`. Die Loeschsperre gilt
      // auch fuer die unveraenderte ID - fuer den, der den Beleg sieht.
      const receipts = viewer;
      const storedReceipt = existing.receipt_document_id ?? null;
      let receiptDocumentId = storedReceipt;
      if (body.receipt_document_id !== undefined) {
        const wanted = vReceiptId.value;
        if (storedReceipt !== null && !receipts.visible(storedReceipt)) {
          if (wanted !== null) {
            return res.status(403).json({ error: 'You cannot change a receipt you may not see.', code: 403 });
          }
        } else if (wanted !== null && wanted === storedReceipt) {
          assertDocumentsNotDeleting([wanted]);
        } else if (wanted === null) {
          receiptDocumentId = null;
        } else {
          // Ohne Dokumentenzugriff wirft das die geteilte 403 (document-links.js).
          receiptDocumentId = assertDocumentLinkTargetsAvailable(db.get(), [wanted], documentViewer(req))[0] ?? null;
        }
      }
      if (vDailyRate.value! < 0 || (vExtras.value ?? 0) < 0) {
        return res.status(400).json({ error: 'Amounts must be greater than or equal to zero.', code: 400 });
      }

      let effectiveDailyRate = vDailyRate.value ?? existing.daily_rate;
      if (isHourly && minutesWorked !== null) {
        effectiveDailyRate = computeHourlyAmount(minutesWorked, existing.hourly_rate || 0);
      }

      // Ein neuer Tag verschiebt den Besuch um die Tage zwischen altem und neuem
      // Tag, zur selben Uhrzeit des Haushalts (#1540). Hier stand der gewaehlte
      // Tag mit der UTC-Uhrzeit: wer einen Besuch um 00:30 in Berlin auf seinen
      // eigenen Tag „korrigierte", schob ihn um einen Tag. Unveraenderter Tag =
      // unveraenderter Zeitpunkt, damit ein reines Betragsupdate nichts bewegt.
      //
      // „Der alte Tag" ist der, den das FORMULAR gezeigt hat (`original_date`),
      // nicht der auf der Uhr des Servers: ohne eingestellte Haushaltszone liest
      // die Oberflaeche die Zone des Browsers und der Server `TZ` - im Container
      // meist UTC -, und ein Vergleich mit dem Server-Tag hielt ein reines
      // Betragsupdate fuer einen neuen Tag. Ohne das Feld (API) gilt der Server-Tag.
      const tz = householdTimeZone(db.get());
      const originalWall = householdWallOf(existing.check_in, tz);
      const baseDay = vOriginalDate.value ?? originalWall?.date ?? null;
      const dayShift = baseDay ? daysBetweenDateKeys(baseDay, vDate.value) : null;
      let checkIn;
      if (dayShift === 0) checkIn = existing.check_in;
      else if (originalWall && dayShift !== null) {
        checkIn = new Date(localToUTCPrecise(`${shiftDateKey(originalWall.date, dayShift)}T${originalWall.time}`, tz)).toISOString();
      } else {
        checkIn = new Date(localToUTCPrecise(`${vDate.value}T09:00:00`, tz)).toISOString();
      }
      const worker = existing.worker_id ? loadWorkerById(existing.worker_id) : null;
      withTx(db.get(), () => {
        db.get().prepare(`
          UPDATE housekeeping_work_sessions
          SET check_in = ?, check_out = ?, daily_rate = ?, extras = ?, receipt_document_id = ?, minutes_worked = ?
          WHERE id = ?
        `).run(
          checkIn,
          checkIn,
          effectiveDailyRate,
          vExtras.value ?? 0,
          receiptDocumentId,
          minutesWorked !== null ? minutesWorked : existing.minutes_worked,
          existing.id,
        );
        updateVisitLinks(
          db.get(),
          existing,
          worker,
          vDate.value as string,
          effectiveDailyRate,
          vExtras.value ?? 0,
          vEventTitle.value,
          vPaymentTitle.value,
          vPaymentDescription.value,
        );
      });
      const row = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(existing.id);
      res.json({ data: publicSession(row, viewer), summary: monthlySummary(householdMonthOf(row.check_in) ?? currentMonth(), viewer) });
    } catch (err) {
      if (sendDocumentDeletionConflict(res, err)) return;
      if (sendDocumentLinkRefusal(res, err)) return;
      throw err;
    }
  });
}

function registerVisitLifecycleRoutes(router: any) {
  router.post('/visits/:id/pay', validateRequest(), (req: any, res: any) => {
    const vId = validateId(req.params.id, 'id');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const existing = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(vId.value);
    if (!existing) return res.status(404).json({ error: 'Visit not found.', code: 404, reason: 'housekeeping_visit_not_found' });
    if (!assertMayTouchSettled(existing, req, res)) return;
    const viewer = receiptAccess(req);
    if (!viewer.amounts) return payment403(res);
    const paidAt = nowIso();
    // Nothing to pay on a visit without billing: it answers unchanged (#1704).
    if (!isUnbilled(existing)) withTx(db.get(), () => {
      db.get().prepare('UPDATE housekeeping_work_sessions SET paid_at = ? WHERE id = ?').run(paidAt, existing.id);
      if (existing.payment_task_id) {
        const prev = db.get().prepare('SELECT status FROM tasks WHERE id = ?').get(existing.payment_task_id);
        db.get().prepare('UPDATE tasks SET status = ? WHERE id = ?').run('done', existing.payment_task_id);
        // Derselbe Erledigungseintrag wie beim Abhaken (#1836); abgehakt hat,
        // wer die Zahlung vermerkt.
        if (prev) syncTaskCompletion(db.get(), existing.payment_task_id, prev.status, 'done', userId(req));
        normalizePaymentTaskAudience(db.get(), existing.payment_task_id);
      }
    });
    const row = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(existing.id);
    res.json({ data: publicSession(row, viewer), summary: monthlySummary(householdMonthOf(row.check_in) ?? currentMonth(), viewer) });
  });

  // Der Rueckweg zu /pay (#1136), nur fuer Admins: ein bezahlter Besuch ist
  // abgerechnet (assertMayTouchSettled), und wer die Zahlung zuruecknimmt, gibt
  // ihn wieder fuer jedes Mitglied frei. Spiegelbildlich zu /pay wird die
  // verknuepfte Zahlungsaufgabe direkt wieder geoeffnet, ohne Punktebuchung, und
  // ihr Erledigungseintrag geht mit (#1836, services/task-completions.js). Bliebe sie 'done', setzte
  // reconcilePaymentTasks() beim naechsten GET /visits paid_at sofort wieder.
  router.post('/visits/:id/unpay', validateRequest(), (req: any, res: any) => {
    const vId = validateId(req.params.id, 'id');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const existing = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(vId.value);
    if (!existing) return res.status(404).json({ error: 'Visit not found.', code: 404, reason: 'housekeeping_visit_not_found' });
    if (!assertAdmin(req, res)) return;
    const viewer = receiptAccess(req);
    if (!viewer.amounts) return payment403(res);
    if (existing.paid_at) {
      withTx(db.get(), () => {
        db.get().prepare('UPDATE housekeeping_work_sessions SET paid_at = NULL WHERE id = ?').run(existing.id);
        if (existing.payment_task_id) {
          const reopened = db.get().prepare('UPDATE tasks SET status = ? WHERE id = ? AND status = ?').run('open', existing.payment_task_id, 'done');
          if (reopened.changes > 0) syncTaskCompletion(db.get(), existing.payment_task_id, 'done', 'open', userId(req));
          normalizePaymentTaskAudience(db.get(), existing.payment_task_id);
        }
      });
    }
    const row = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(existing.id);
    res.json({ data: publicSession(row, viewer), summary: monthlySummary(householdMonthOf(row.check_in) ?? currentMonth(), viewer) });
  });

  router.delete('/visits/:id', validateRequest(), (req: any, res: any) => {
    const vId = validateId(req.params.id, 'id');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const existing = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(vId.value);
    if (!existing) return res.status(404).json({ error: 'Visit not found.', code: 404, reason: 'housekeeping_visit_not_found' });
    if (!assertMayTouchSettled(existing, req, res)) return;
    withTx(db.get(), () => {
      deleteVisitLinks(db.get(), existing);
      db.get().prepare('DELETE FROM housekeeping_work_sessions WHERE id = ?').run(existing.id);
    });
    res.json({ data: { summary: monthlySummary(currentMonth(), receiptAccess(req)) } });
  });

  router.post('/work-sessions/check-out', validateRequest(), (req: any, res: any) => {
    const vWorkerId = validateId(req.body.worker_id, 'worker_id');
    if (vWorkerId.error) return res.status(400).json({ error: vWorkerId.error, code: 400 });
    const session = loadOpenSession(vWorkerId.value);
    if (!session) return res.status(404).json({ error: 'No open work session found.', code: 404, reason: 'housekeeping_open_session_not_found' });

    // Ohne Betragsrecht (R20) bleiben die Extras der Sitzung stehen.
    const viewer = receiptAccess(req);
    // A number or null (schema).
    const extras = viewer.amounts && !isUnbilled(session) ? (req.body.extras ?? null) : null;
    if ((extras ?? session.extras) < 0) {
      return res.status(400).json({ error: 'Extras must be greater than or equal to zero.', code: 400 });
    }

    const checkOut = nowIso();
    const worker = session.worker_id ? loadWorkerById(session.worker_id) : null;
    let updateRate = session.daily_rate;
    let minutesWorked = session.minutes_worked ?? null;
    let sessionRateType = session.rate_type || 'daily';
    let sessionHourlyRate = session.hourly_rate ?? 0;
    // Switched to "no billing" while checked in on an hourly rate: no amount exists
    // yet, so none is made. A day rate, extras or a payment already recorded at
    // check-in stay as they are, and a visit begun without billing stays without (#1704).
    const paymentTask = session.payment_task_id
      ? db.get().prepare('SELECT status FROM tasks WHERE id = ?').get(session.payment_task_id)
      : null;
    const dropsBilling = isUnbilled(worker) && sessionRateType === 'hourly'
      && !session.paid_at && paymentTask?.status !== 'done' && !Number(session.extras);
    if (dropsBilling) {
      sessionRateType = 'none';
      sessionHourlyRate = 0;
    }
    if (worker?.rate_type === 'hourly' && !isUnbilled(session)) {
      sessionRateType = 'hourly';
      sessionHourlyRate = worker.hourly_rate;
      minutesWorked = minutesBetween(session.check_in, checkOut);
      updateRate = computeHourlyAmount(minutesWorked ?? 0, worker.hourly_rate);
    }
    withTx(db.get(), () => {
      db.get().prepare(`
        UPDATE housekeeping_work_sessions
        SET check_out = ?, extras = ?, daily_rate = ?, minutes_worked = ?, rate_type = ?, hourly_rate = ?
        WHERE id = ?
      `).run(checkOut, extras ?? session.extras, updateRate, minutesWorked, sessionRateType, sessionHourlyRate, session.id);
      // The payment task of the check-in has nothing left to name.
      if (dropsBilling && session.payment_task_id) {
        db.get().prepare('DELETE FROM tasks WHERE id = ?').run(session.payment_task_id);
      } else {
        normalizePaymentTaskAudience(db.get(), session.payment_task_id);
      }
    });
    const row = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(session.id);
    res.json({ data: publicSession(row, viewer), summary: monthlySummary(householdMonthOf(row.check_in) ?? currentMonth(), viewer) });
  });

  /*
   * AUSCHECKEN ZURUECKNEHMEN (Critique R23, D6). Das Auschecken stand ohne
   * Rueckweg da, und danach bot die Seite "Einchecken" als Primaerknopf an: ein
   * Fehlgriff wurde zu einem zweiten Einsatz am selben Tag. Jetzt nimmt der
   * Toast den Check-out am Server zurueck - die Sitzung ist wieder offen, wie
   * vor dem Tipp: ohne Ende, und bei Stundenlohn ohne die beim Auschecken
   * gerechnete Dauer und den Betrag daraus (der Check-in schreibt dort 0).
   * Termin und Zahlungsaufgabe haengen an der Sitzung und bleiben.
   *
   * Nur kurz danach, nur unbezahlt und nur, solange die Person nicht schon
   * wieder eingecheckt ist: sonst stuenden zwei offene Sitzungen da, und die
   * Seite kennt nur eine.
   */
  router.post('/work-sessions/:id/reopen', validateRequest(), (req: any, res: any) => {
    const vId = validateId(req.params.id, 'id');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const session = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(vId.value);
    if (!session) return res.status(404).json({ error: 'Visit not found.', code: 404, reason: 'housekeeping_visit_not_found' });
    if (!session.check_out) return res.status(409).json({ error: 'This visit is still open.', code: 409, reason: 'housekeeping_visit_open' });
    const outMs = Date.parse(session.check_out);
    if (session.paid_at || !Number.isFinite(outMs) || Date.now() - outMs > REOPEN_WINDOW_MINUTES * 60_000) {
      return res.status(409).json({ error: 'This check-out can no longer be taken back.', code: 409, reason: 'housekeeping_reopen_expired' });
    }
    if (session.worker_id && loadOpenSession(session.worker_id)) {
      return res.status(409).json({ error: 'This housekeeper is already checked in.', code: 409, reason: 'housekeeping_already_checked_in' });
    }
    const hourly = session.rate_type === 'hourly';
    db.get().prepare(`
      UPDATE housekeeping_work_sessions
      SET check_out = NULL,
          minutes_worked = CASE WHEN ? THEN NULL ELSE minutes_worked END,
          daily_rate = CASE WHEN ? THEN 0 ELSE daily_rate END
      WHERE id = ?
    `).run(hourly ? 1 : 0, hourly ? 1 : 0, session.id);
    const viewer = receiptAccess(req);
    const row = db.get().prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(session.id);
    res.json({ data: publicSession(row, viewer), summary: monthlySummary(householdMonthOf(row.check_in) ?? currentMonth(), viewer) });
  });
}
