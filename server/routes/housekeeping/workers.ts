/**
 * Module: Housekeeping - workers
 * Purpose: worker profiles, the dashboard and the worker list. registerWorkerRoutes is
 *          called by index.ts on the one router.
 */

import crypto from 'node:crypto';
import { hashPassword } from '../../utils/password.js';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { normalizeAvatarData, syncFamilyMemberArtifacts } from '../../auth.js';
import { birthDateInput, validateYearUnknown } from '../../services/birthdays.js';
import {
  collectErrors,
  color,
  date,
  str,
  id as validateId,
  MAX_SHORT,
  MAX_TEXT,
  MAX_TITLE,
} from '../../api/formats.ts';
import { mayAdminister, requireAdmin } from '../../middleware/require-admin.js';
import { appointRefusalNow, assertGatesNow, RefusedNowError } from '../../middleware/gate-now.js';
import { validateRequest } from '../../api/validate-request.ts';
import { emailMatchKey } from '../../utils/email-match.js';
import { MAX_WORKER_NAME, MAX_WORKER_USERNAME } from '../../services/housekeeping-fields.js';
import { householdTimeZone, hasExplicitZone, localToUTCPrecise, shiftDateKey } from '../../utils/timezone.js';
import { addMonthsClamped } from '../../utils/interval-date.js';
import {
  checkInInstantMs,
  householdMonthWindow,
  latestVisit,
  widenedWindow,
} from '../../services/housekeeping-month.js';
import {
  DEFAULT_CALENDAR_COLOR,
  userId,
  currentMonth,
  householdMonthOf,
  monthVisits,
  localDayContext,
  publicSession,
  publicDecayTask,
  loadOpenSession,
  loadWorker,
  loadWorkers,
  reconcilePaymentTasks,
  loadWorkerById,
  monthlySummary,
  isUnbilled,
  mayWriteHousekeeping,
  receiptAccess,
  MASKED_RECEIPTS,
} from './core.ts';

// Startfarbe eines NEUEN Profils ohne eigene Wahl: die Vorgabe der geteilten
// Nutzerfarben-Palette (public/utils/color.ts USER_COLOR_DEFAULT, Cyan),
// nicht mehr #7C3AED - das ist im Dark exakt die Flaeche des Primaerknopfs
// (Re-Critique 2026-09-28, P9). Ein bestehendes Profil behaelt beim
// Speichern ohne Farbfeld seine gespeicherte Farbe; keine Migration.
const NEW_WORKER_COLOR = '#0891B2';

const TASK_TEMPLATES = [
  { key: 'cleanBathrooms', name: 'Clean bathrooms', area: 'Bathrooms', frequency_days: 7 },
  { key: 'mopKitchenFloor', name: 'Mop kitchen floor', area: 'Kitchen', frequency_days: 7 },
  { key: 'dustLivingRoom', name: 'Dust living room', area: 'Living room', frequency_days: 14 },
  { key: 'changeBedLinens', name: 'Change bed linens', area: 'Bedrooms', frequency_days: 14 },
  { key: 'cleanRefrigerator', name: 'Clean refrigerator', area: 'Kitchen', frequency_days: 30 },
  { key: 'cleanWindows', name: 'Clean windows', area: 'Whole house', frequency_days: 30 },
  { key: 'deepCleanOven', name: 'Deep clean oven', area: 'Kitchen', frequency_days: 60 },
  { key: 'washOutdoor', name: 'Wash balcony/patio', area: 'Outdoor', frequency_days: 30 },
];

/**
 * Mitternacht eines Tages in einer Zone als Zeitpunkt, in der Form von
 * `check_in` (`toISOString()`). Als Text taugt sie nur fuer das Vorsieb in SQL,
 * entschieden wird am Zeitpunkt (`loadTodaySession`).
 */
function dayStartIso(dateKey: string, timeZone: string) {
  return new Date(localToUTCPrecise(`${dateKey}T00:00:00`, timeZone)).toISOString();
}

// Beide Grenzen sind je fuer sich umgerechnete Mitternaechte: ein Offset fuer
// den ganzen Tag hat an den Umstelltagen 23 bzw. 25 Stunden nicht.
function localDayRange(context: any = localDayContext()) {
  const normalized = context && typeof context === 'object' && typeof context.localDate === 'string'
    ? context
    : localDayContext();
  if (normalized.timeZone) {
    return {
      start: dayStartIso(normalized.localDate, normalized.timeZone),
      end: dayStartIso(shiftDateKey(normalized.localDate, 1), normalized.timeZone),
    };
  }
  const [year, monthValue, day] = normalized.localDate.split('-').map(Number);
  const startMs = Date.UTC(year, monthValue - 1, day) + (normalized.timezoneOffsetMinutes * 60_000);
  return { start: new Date(startMs).toISOString(), end: new Date(startMs + 86_400_000).toISOString() };
}

function publicWorker(row: any, context: any = localDayContext(), receipts: Record<string, any> = MASKED_RECEIPTS) {
  if (!row) return null;
  const todaySession = loadTodaySession(row.id, context);
  return {
    id: row.id,
    user_id: row.user_id,
    username: row.username,
    display_name: row.display_name,
    avatar_color: row.avatar_color,
    avatar_data: row.avatar_data ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    birth_date: row.birth_date ?? null,
    // Nur Tag und Monat bekannt (#2095): birth_date traegt dann 2000.
    birth_year_unknown: row.birth_year_unknown === 1,
    // Der Lohn ist eine Betragsangabe wie die am Besuch (R20, `amounts`).
    daily_rate: receipts.amounts === true && !isUnbilled(row) ? Number(row.daily_rate || 0) : null,
    rate_type: row.rate_type || 'daily',
    hourly_rate: receipts.amounts === true && !isUnbilled(row) ? Number(row.hourly_rate || 0) : null,
    payment_schedule: row.payment_schedule,
    calendar_color: row.calendar_color || DEFAULT_CALENDAR_COLOR,
    // Zwei verschiedene Fragen, die vorher dieselbe Zeile beantworteten:
    // `current_session` heisst "arbeitet gerade" und traegt den Auscheck-Knopf,
    // `today_session` heisst "war heute da" und traegt die Zeitangabe darunter.
    // Solange beide die letzte Sitzung des Tages lieferten, blieb ein Arbeiter
    // nach dem Auschecken "eingecheckt" (#1133).
    current_session: publicSession(loadOpenSession(row.id), receipts),
    today_session: publicSession(todaySession, receipts),
    notes: row.notes ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Die letzte Sitzung des heutigen Haushaltstags.
 *
 * Die Tagesgrenzen als Textvergleich tragen nur die Instant-Form mit
 * Millisekunden. Eine zonenlose Zeile ('2026-07-15T23:30:00', 23:30 in Berlin)
 * sortiert hinter das Tagesende '2026-07-15T22:00:00.000Z' und fehlte "heute",
 * die vom Vorabend stand dafuer drin. SQL holt deshalb den Tag mit einem Tag
 * Rand, und Grenzen wie Reihenfolge entscheidet der Zeitpunkt - dieselbe Bauart
 * wie bei den Monatslisten (`monthVisits`).
 *
 * Gelesen wird eine zonenlose Zeile auf DERSELBEN Uhr, die den Tag bestimmt
 * (`localDayContext`): ohne eingestellte Haushaltszone ist das die Zone der
 * Oberflaeche bzw. der Offset eines aelteren Clients, nicht `TZ` des Servers -
 * sonst laege 00:30 in Los Angeles bei einem UTC-Server vor dem Tagesanfang.
 */
function loadTodaySession(workerId: number, context: any = localDayContext()) {
  const day = context && typeof context === 'object' && typeof context.localDate === 'string'
    ? context
    : localDayContext();
  const range = localDayRange(day);
  const [startMs, endMs] = [Date.parse(range.start), Date.parse(range.end)];
  const window = widenedWindow(range);
  const at = (row: any) => dayClockInstantMs(row.check_in, day);
  return db.get().prepare(`
    SELECT * FROM housekeeping_work_sessions
    WHERE worker_id = ? AND check_in >= ? AND check_in < ?
  `).all(workerId, window.start, window.end)
    .filter((row: any) => {
      const ms = at(row);
      return ms !== null && ms >= startMs && ms < endMs;
    })
    .sort((a: any, b: any) => (at(b)! - at(a)!) || (b.id - a.id))[0];
}

// Ein gespeicherter `check_in` als Zeitpunkt, auf der Uhr eines Tageskontexts:
// in dessen Zone, oder - aelterer Client ohne Zone - mit dessen Offset.
function dayClockInstantMs(value: string, context: any) {
  if (context.timeZone) return checkInInstantMs(value, context.timeZone);
  // In UTC gelesen ist eine zonenlose Zeile ihre eigene Ziffernfolge.
  const wallMs = checkInInstantMs(value, 'UTC');
  if (wallMs === null || hasExplicitZone(String(value ?? '').trim())) return wallMs;
  return wallMs + (context.timezoneOffsetMinutes * 60_000);
}

// `daySource` ist req.query: dieselbe Angabe zur Zone wie bei `/workers` (#1556).
function housekeepingDashboard(receipts: Record<string, any> = MASKED_RECEIPTS, daySource: Record<string, any> = {}) {
  reconcilePaymentTasks();
  const tz = householdTimeZone(db.get());
  const monthValue = currentMonth();
  const monthWindow = monthVisits(monthValue, tz);
  const context = localDayContext(daySource);
  const workers = loadWorkers().map((row: any) => publicWorker(row, context, receipts));
  const worker = workers[0] ?? null;
  const summary = monthlySummary(monthValue, receipts);
  const lastVisit = latestVisit(db.get(), tz);
  const payment = db.get().prepare(`
    SELECT check_in, daily_rate, extras, paid_at
    FROM housekeeping_work_sessions
    WHERE check_in >= ? AND check_in < ?
  `).all(monthWindow.start, monthWindow.end).filter(monthWindow.keep).reduce((acc: any, row: any) => {
    acc[row.paid_at ? 'paid' : 'pending'] += Number(row.daily_rate || 0) + Number(row.extras || 0);
    return acc;
  }, { pending: 0, paid: 0 });
  const taskRows = db.get().prepare('SELECT * FROM housekeeping_decay_tasks').all();
  const tasks = taskRows.map((row: any) => publicDecayTask(row, tz));
  // Gruppiert wird in JS statt per `substr(check_in, 1, 7)`: der Monat eines
  // Besuchs ist der des Haushalts, und den kennt SQLite nicht.
  // Das Fenster hat einen Tag Rand (zonenlose Zeilen am Ersten), der Monat
  // davor bleibt ueber `chartFirstMonth` draussen.
  const chartFirstMonth = addMonthsClamped(`${monthValue}-01`, -5).slice(0, 7);
  const chartStart = householdMonthWindow(chartFirstMonth, tz).start;
  const chartByMonth = new Map();
  for (const row of db.get().prepare(`
    SELECT check_in, daily_rate, extras, paid_at
    FROM housekeeping_work_sessions
    WHERE check_in >= ?
  `).all(chartStart)) {
    const key = householdMonthOf(row.check_in, tz);
    if (!key || key < chartFirstMonth) continue;
    const bucket = chartByMonth.get(key) ?? { month: key, total: 0, pending: 0 };
    const amount = Number(row.daily_rate || 0) + Number(row.extras || 0);
    bucket.total += amount;
    if (!row.paid_at) bucket.pending += amount;
    chartByMonth.set(key, bucket);
  }
  // ALLE SECHS MONATE DES FENSTERS (R19, Critique 2026-10-16): mit nur den
  // Monaten, in denen gezahlt wurde, standen zwei Balken links in einer
  // 570px-Karte, ohne Zeitachse dazwischen. Ein Monat ohne Besuch ist eine
  // Auskunft (0), keine Luecke.
  const chart = Array.from({ length: 6 }, (_: any, i: any) => {
    const key = addMonthsClamped(`${chartFirstMonth}-01`, i).slice(0, 7);
    return chartByMonth.get(key) ?? { month: key, total: 0, pending: 0 };
  });
  // A household where nobody is billed, and nothing is left to show from before,
  // has no payments: `null`, which the page reads as "no payment section" (#1704).
  const billing = !workers.length || workers.some((item: any) => !isUnbilled(item))
    || chart.some((bucket: any) => bucket.total > 0);
  const amounts = receipts.amounts === true && billing;

  return {
    worker,
    workers,
    current_session: null,
    visits_this_month: summary.session_count,
    last_visit: publicSession(lastVisit, receipts),
    pending_tasks: tasks.filter((task: any) => task.urgency_status !== 'ok').length,
    finished_tasks_this_month: taskRows
      .filter((task: any) => task.last_completed && householdMonthOf(task.last_completed, tz) === monthValue).length,
    pending_payments: amounts ? Number(payment.pending || 0) : null,
    paid_this_month: amounts ? Number(payment.paid || 0) : null,
    monthly_payments: amounts ? chart : null,
  };
}

/**
 * @param {{ username: string | null | undefined, displayName: string | null, avatarColor: string, avatarData: any,
 *   actorUserId: number, assertStillAllowed: () => void }} worker
 */
async function createWorkerUser({ username, displayName, avatarColor, avatarData, actorUserId, assertStillAllowed }: Record<string, any>) {
  const finalUsername = username || `housekeeper_${Date.now()}`;
  const password = crypto.randomBytes(24).toString('base64url');
  const hash = await hashPassword(password);
  // Das Recht gilt am Schreiben, nicht am Eingang (#2947): wer waehrend des
  // Hashens die Administratorrolle verlor, legt kein Konto mehr an. Pruefung
  // und Anlegen in einer Transaktion, wie in server/auth.js.
  return withTx(db.get(), () => {
    assertStillAllowed();
    const result = db.get().prepare(`
      INSERT INTO users (username, display_name, password_hash, avatar_color, avatar_data, role, family_role)
      VALUES (?, ?, ?, ?, ?, 'member', 'other')
    `).run(finalUsername, displayName, hash, avatarColor || NEW_WORKER_COLOR, avatarData ?? null);
    syncFamilyMemberArtifacts(db.get(), result.lastInsertRowid, {
      displayName,
      avatarData: avatarData ?? null,
      actorUserId,
    });
    return result.lastInsertRowid;
  });
}

export function registerWorkerRoutes(router: any) {
  router.get('/dashboard', validateRequest(), (req: any, res: any) => {
    res.json({ data: housekeepingDashboard(receiptAccess(req), req.query) });
  });

  router.get('/task-templates', validateRequest(), (_req: any, res: any) => {
    res.json({ data: TASK_TEMPLATES });
  });

  router.get('/worker', validateRequest(), (req: any, res: any) => {
    res.json({ data: publicWorker(loadWorker(), localDayContext(req.query), receiptAccess(req)) });
  });

  router.get('/workers', validateRequest(), (req: any, res: any) => {
    const context = localDayContext(req.query);
    const receipts = receiptAccess(req);
    // `can_manage`: darf der Aufrufer Profile anlegen und bearbeiten
    // (POST /worker)? Dieselben zwei Pruefungen wie dort - Schreibrecht am
    // Modul samt Token-Scope und mayAdminister() -, damit die Seite die
    // Admin-Regel nicht nachbaut (wie `can_mark_unpaid`, #1136). Ohne das Feld
    // bot sie einem Mitglied "Profil anlegen" an, das am 403 endete.
    res.json({
      data: loadWorkers().map((worker: any) => publicWorker(worker, context, receipts)),
      can_manage: mayWriteHousekeeping(req) && mayAdminister(req),
    });
  });

  // Das Admin-Recht haengt an keiner Zeile: es steht als Middleware VOR
  // validateRequest() (#2810), ein Mitglied bekommt 403 wie bisher, nie ein 400,
  // das Felder nennt. Dieselbe Absage (refuseAdmin) wie vorher im Handler.
  router.post('/worker', requireAdmin, validateRequest(), async (req: any, res: any) => {
    try {
      const vWorkerId = req.body.id !== undefined && req.body.id !== null && req.body.id !== ''
        ? validateId(req.body.id, 'id')
        : { value: null, error: null };
      if (vWorkerId.error) return res.status(400).json({ error: vWorkerId.error, code: 400 });
      const existing = vWorkerId.value ? loadWorkerById(vWorkerId.value) : null;
      if (vWorkerId.value && !existing) return res.status(404).json({ error: 'Housekeeper not found.', code: 404, reason: 'housekeeping_worker_not_found' });

      const vDisplayName = str(req.body.display_name, 'display_name', { max: MAX_WORKER_NAME });
      const vUsername = str(req.body.username, 'username', { max: MAX_WORKER_USERNAME, required: false });
      const vPhone = str(req.body.phone, 'phone', { max: MAX_SHORT, required: false });
      const vEmail = str(req.body.email, 'email', { max: MAX_TITLE, required: false });
      // Ohne Jahr (#2095) weicht das Jahr dem Platzhalter, bevor geprueft wird.
      const vYearUnknown = validateYearUnknown(req.body.birth_year_unknown, 'birth_year_unknown');
      const vBirthDate = date(birthDateInput(req.body.birth_date, vYearUnknown.value === true), 'birth_date');
      // Type, presence and list of `daily_rate`, `hourly_rate`, `payment_schedule`
      // and `rate_type` hold the schema (#2810): a number resp. a value of
      // PAYMENT_SCHEDULES / RATE_TYPES, `null` or `""` for the default.
      const rateType = req.body.rate_type || 'daily';
      // Without billing no rate is stored, whatever an older form still sends (#1704).
      const unbilled = rateType === 'none';
      const dailyRate = unbilled ? 0 : req.body.daily_rate;
      const hourlyRate = unbilled ? 0 : (req.body.hourly_rate ?? null);
      const schedule = req.body.payment_schedule || 'monthly';
      const vCalendarColor = color(req.body.calendar_color || existing?.calendar_color || NEW_WORKER_COLOR, 'calendar_color');
      const vNotes = str(req.body.notes, 'notes', { max: MAX_TEXT, required: false });
      const errors = collectErrors([vDisplayName, vUsername, vPhone, vEmail, vYearUnknown, vBirthDate, vCalendarColor, vNotes]);
      if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
      if (vUsername.value && !/^[a-zA-Z0-9._-]{3,64}$/.test(vUsername.value)) {
        return res.status(400).json({ error: 'Username must be 3-64 characters long and may only contain letters, numbers, dots, hyphens, and underscores.', code: 400, reason: 'housekeeping_username_invalid' });
      }
      if (dailyRate < 0) {
        return res.status(400).json({ error: 'daily_rate must be greater than or equal to zero.', code: 400 });
      }
      if ((hourlyRate ?? 0) < 0) {
        return res.status(400).json({ error: 'hourly_rate must be greater than or equal to zero.', code: 400 });
      }
      const avatarColor = String(req.body.avatar_color || existing?.avatar_color || NEW_WORKER_COLOR).trim();
      const colorError = color(avatarColor, 'avatar_color').error;
      if (colorError) return res.status(400).json({ error: colorError, code: 400 });
      const avatarData = req.body.avatar_data !== undefined
        ? normalizeAvatarData(req.body.avatar_data)
        : existing?.avatar_data ?? null;
      if (avatarData?.error) {
        return res.status(400).json({ error: avatarData.error, code: 400 });
      }

      const actorId = userId(req);
      const targetUserId = existing ? existing.user_id : await createWorkerUser({
        username: vUsername.value,
        displayName: vDisplayName.value,
        avatarColor,
        avatarData,
        actorUserId: actorId,
        assertStillAllowed: () => assertGatesNow(db.get(), req, { admin: true }),
      });

      withTx(db.get(), () => {
        // Eine Haushaltshilfe kann Administrator sein: ihre Adresse aendert dann
        // nur eine Browser-Anmeldung (`appoint`).
        const refusedNow = appointRefusalNow(db.get(), req, {
          userId: targetUserId,
          signInChanges: emailMatchKey(vEmail.value) !== emailMatchKey(existing?.email),
        });
        if (refusedNow) throw new RefusedNowError(refusedNow);
        db.get().prepare(`
          UPDATE users
          SET username = ?, display_name = ?, avatar_color = ?, avatar_data = ?
          WHERE id = ?
        `).run(
          vUsername.value || existing?.username || `housekeeper_${targetUserId}`,
          vDisplayName.value,
          avatarColor || NEW_WORKER_COLOR,
          avatarData ?? null,
          targetUserId,
        );
        db.get().prepare(`
          INSERT INTO housekeeping_workers (user_id, daily_rate, payment_schedule, calendar_color, notes, rate_type, hourly_rate)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            daily_rate = excluded.daily_rate,
            payment_schedule = excluded.payment_schedule,
            calendar_color = excluded.calendar_color,
            notes = excluded.notes,
            rate_type = excluded.rate_type,
            hourly_rate = excluded.hourly_rate
        `).run(targetUserId, dailyRate, schedule, vCalendarColor.value, vNotes.value, rateType, hourlyRate ?? 0);
        syncFamilyMemberArtifacts(db.get(), targetUserId, {
          displayName: vDisplayName.value,
          phone: vPhone.value,
          email: vEmail.value,
          birthDate: vBirthDate.value,
          birthYearUnknown: vYearUnknown.value,
          avatarData: avatarData ?? null,
          actorUserId: actorId,
        });
      });

      const saved = existing ? loadWorkerById(existing.id) : loadWorkers().find((worker: any) => worker.user_id === targetUserId);
      res.status(existing ? 200 : 201).json({ data: publicWorker(saved, localDayContext(), receiptAccess(req)) });
    } catch (err: any) {
      // Admin- oder Modulrecht waehrend des Hashens verloren (#2947): die Absage des Gates.
      if (err instanceof RefusedNowError) return err.respond(res);
      if (err.message?.includes('UNIQUE constraint')) {
        return res.status(409).json({ error: 'Username is already taken.', code: 409, reason: 'housekeeping_username_taken' });
      }
      throw err;
    }
  });
}
