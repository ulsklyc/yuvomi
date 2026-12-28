/**
 * Modul: Kalender-Test
 * Zweck: Validiert alle Calendar-API-Abfragen, Datumsbereichs-Filter,
 *        Constraints, CRUD-Logik
 * Ausführen: node test-calendar.js
 */

import { readdirSync } from 'node:fs';
import { openSchemaDb } from './helpers/schema-db.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml, px, select, splitTop } from './css-cascade.js';
import { moved, motionCss, runOf } from './css-motion.js';
import { eachRule } from './css-rules.js';
import { appCss, freshCss, live, within } from './drawn-app.js';
import { markupOf } from './lit-markup.js';
import { installMiniDom } from './mini-dom.js';
import { createHarness } from './plain-harness.js';
import { calendarSource, pageSource, routerSource } from './page-files.js';

/** Typen der Kalender-Seite fuer die JSDoc-Casts in diesem Test. */
/** @typedef {import('../public/pages/calendar/state.ts').CalendarEvent} CalendarEvent */
/** @typedef {import('../public/pages/calendar/state.ts').CalendarTask} CalendarTask */
/** @typedef {import('../public/pages/calendar/state.ts').CalendarUser} CalendarUser */
/** @typedef {import('../public/pages/calendar/state.ts').CalendarScheduleEntry} CalendarScheduleEntry */
/** @typedef {import('../public/pages/calendar/state.ts').CalendarShiftType} CalendarShiftType */
/** @typedef {import('../public/pages/calendar/state.ts').CalendarScheduleWarning} CalendarScheduleWarning */
/** @typedef {import('../public/pages/calendar/state.ts').CalendarView} CalendarView */
/** @typedef {import('../public/pages/calendar/filters-model.ts').CalendarSource} CalendarSource */
/** @typedef {import('../public/pages/calendar/event-form.ts').CalendarEventDetail} CalendarEventDetail */
/** @typedef {import('../public/pages/calendar/reminders.ts').ReminderEvent} ReminderEvent */
/** @typedef {NonNullable<import('../public/pages/calendar/state.ts').CalendarEvent['assigned_users']>[number]} CalendarPerson */
/** @typedef {Parameters<typeof import('../public/pages/calendar/filters-model.ts').passesPersonFilters>[0]} PersonFilterItem */
const { __test: calendarHelpers } = await import('../public/pages/calendar/index.ts');
const periodSwipe = await import('../public/utils/period-swipe.ts');
const { bodyMarkup } = await import('../public/components/detail-view/rows.ts');

// Ein synchroner Rumpf laeuft sofort, ein async-Rumpf wird abgewartet (#1783):
// siehe test/plain-harness.js. Wer geteilten Zustand anfasst (window,
// document), schreibt `await test(...)`.
const { test, finish } = createHarness('Calendar-Test');
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion fehlgeschlagen'); }

// Fake-Knopf mit einer echten (Set-gestuetzten) classList und einem
// `inert`-Feld - genug DOM-Oberflaeche, um `.is-current` und `inert` wie im
// echten Browser zu pruefen, ohne eine ganze DOM-Bibliothek zu laden.
function fakeResetButton() {
  const classes = new Set();
  return {
    inert: false,
    classList: {
      toggle(cls, force) { if (force) classes.add(cls); else classes.delete(cls); },
      contains(cls) { return classes.has(cls); },
    },
  };
}

// #1164: EIN Positions- und EINE Sichtbarkeitsregel fuer den Zeitraum-Reset.
// Verhaltensgetrieben: geprueft werden der GERENDERTE Kopf und die echte
// Sync-Funktion, nicht der Quelltext.
//
// PR #1200 Review, Blocking 1: `hidden` loeste in `display: none` auf und nahm
// die Box aus dem Fluss - `.cal-toolbar__label` (`flex: 1 1 auto`) wuchs dann
// in den frei gewordenen Platz und "›" ruckte um die Knopfbreite, sobald der
// Reset erschien/verschwand (gemessen 7/11 ueber 33 Layouts). Ersetzt durch
// `.is-current` (visibility, Box bleibt im Fluss) + `inert`
// (Zeiger/Fokus/A11y-Baum). Dieser Test pinnt jetzt GENAU DIESEN Mechanismus
// fest: eine Rueckkehr zu `hidden` faellt hier durch.
test('Zeitraum-Kopf: zurueck, Wert, vor - dahinter „Heute", per .is-current+inert verborgen im angezeigten Zeitraum (#1164, #1200)', () => {
  // (a) Reihenfolge im gerenderten Markup: der Reset steht HINTER dem Stepper.
  const ids = [...calendarHelpers.periodNavHtml().matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert(JSON.stringify(ids) === JSON.stringify(['cal-prev', 'cal-label', 'cal-next', 'cal-today']),
    `erwartet zurueck, Wert, vor, Reset - gerendert: ${ids.join(', ')}`);

  // (b) Sichtbarkeit: im angezeigten Zeitraum traegt der Reset `.is-current`
  // und `inert`, behaelt aber sein Element (der Slot bleibt reserviert).
  const btn = fakeResetButton();
  const prevBtn = fakeResetButton();
  const root = {
    querySelector: (sel) => (sel === '#cal-today' ? btn : sel === '#cal-prev' ? prevBtn : null),
    contains: () => false,
  };
  const zuvor = {
    view: calendarHelpers.state.view,
    cursor: calendarHelpers.state.cursor,
    today: calendarHelpers.state.today,
  };
  try {
    calendarHelpers.state.view = 'month';
    calendarHelpers.state.today = '2026-06-15';
    calendarHelpers.state.cursor = '2026-06-15';
    calendarHelpers.syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.classList.contains('is-current') === true, 'im angezeigten Monat muss der Reset .is-current tragen');
    assert(btn.inert === true, 'im angezeigten Monat muss der Reset inert sein');
    calendarHelpers.state.cursor = '2026-08-15';
    calendarHelpers.syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.classList.contains('is-current') === false, 'ausserhalb des angezeigten Monats darf der Reset nicht .is-current sein');
    assert(btn.inert === false, 'ausserhalb des angezeigten Monats darf der Reset nicht inert sein');
  } finally {
    Object.assign(calendarHelpers.state, zuvor);
  }
});

// PR #1200 Review, Should-fix 3 (Calendar "kostenlos mitgenommen"): war der
// Reset fokussiert, als goToday() ihn selbst inert macht, faellt der Fokus
// ohne Gegenmassnahme auf `<body>`.
test('syncTodayButton() rettet den Fokus vor dem eigenen inert-Werden', () => {
  const btn = fakeResetButton();
  const prevBtn = fakeResetButton();
  const root = {
    querySelector: (sel) => (sel === '#cal-today' ? btn : sel === '#cal-prev' ? prevBtn : null),
    contains: (el) => el === btn || el === prevBtn,
  };
  const zuvor = {
    view: calendarHelpers.state.view,
    cursor: calendarHelpers.state.cursor,
    today: calendarHelpers.state.today,
  };
  const zuvorDocument = globalThis.document;
  try {
    globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ activeElement: /** @type {Element} */ (/** @type {unknown} */ (btn ))}));
    calendarHelpers.state.view = 'month';
    calendarHelpers.state.today = '2026-06-15';
    calendarHelpers.state.cursor = '2026-08-15'; // erst NICHT aktuell
    calendarHelpers.syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.inert === false);

    let fokussiert = false;
    prevBtn.focus = () => { fokussiert = true; globalThis.document.activeElement = prevBtn; };
    calendarHelpers.state.cursor = '2026-06-15'; // jetzt wird der fokussierte Knopf aktuell
    calendarHelpers.syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(fokussiert === true, 'der Fokus muss vor dem inert-Werden auf den Zurueck-Pfeil wandern');
    assert(btn.inert === true);
  } finally {
    Object.assign(calendarHelpers.state, zuvor);
    globalThis.document = zuvorDocument;
  }
});

test('Kalender-Speicherbestätigungen halten beide Editor-Save-Gates offen', () => {
  const source = calendarSource();
  for (const [name, nextName] of [
    ['confirmCalendarOverrideOrphans', 'confirmLocalWholeSeriesEdit'],
    ['confirmLocalWholeSeriesEdit', 'confirmLocalWholeSeriesDelete'],
  ]) {
    const start = source.indexOf(`function ${name}(`);
    assert(start >= 0, `${name} muss auffindbar bleiben`);
    const end = source.indexOf(`function ${nextName}(`, start);
    assert(end > start, `${name} muss vor ${nextName} stehen`);
    const body = source.slice(start, end);
    assert(/confirmOverModal\([\s\S]*closeOnConfirm:\s*false/.test(body),
      `${name} darf das Editor-Modal vor dem Save-Lauf nicht schließen`);
  }
});

test('Kalenderanhänge verwenden Dokument-Endpunkte und behalten Legacy-Data-URLs lesbar', () => {
  const linked = {
    attachment_document_id: 42,
    attachment_preview_url: '/api/v1/documents/42/preview',
    attachment_download_url: '/api/v1/documents/42/download',
    attachment_data: null,
  };
  assert(calendarHelpers.hasAttachment(/** @type {CalendarEvent} */ (/** @type {unknown} */ (linked))) === true, 'Dokumentlink wird als Anhang erkannt');
  assert(
    JSON.stringify(calendarHelpers.attachmentUrls(/** @type {CalendarEvent} */ (/** @type {unknown} */ (linked)))) === JSON.stringify({
      preview: '/api/v1/documents/42/preview',
      download: '/api/v1/documents/42/download',
    }),
    'Dokument-Endpunkte werden bevorzugt'
  );

  const legacy = {
    attachment_document_id: null,
    attachment_data: 'bGVnYWN5',
    attachment_mime: 'text/plain',
  };
  assert(calendarHelpers.hasAttachment(/** @type {CalendarEvent} */ (/** @type {unknown} */ (legacy))) === true, 'Legacy-Blob wird als Anhang erkannt');
  assert(
    JSON.stringify(calendarHelpers.attachmentUrls(/** @type {CalendarEvent} */ (/** @type {unknown} */ (legacy)))) === JSON.stringify({
      preview: 'data:text/plain;base64,bGVnYWN5',
      download: 'data:text/plain;base64,bGVnYWN5',
    }),
    'Legacy-Blob bleibt als Data URL lesbar'
  );
  assert(calendarHelpers.hasAttachment(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({}))) === false, 'Leeres Event hat keinen Anhang');
});

test('Vererbte Serientermin-Erinnerungen verwenden den Server-Anker statt des verschobenen Datums', () => {
  const movedLinkedOccurrence = {
    id: 99,
    start_datetime: '2026-11-02T11:00:00Z',
    reminder_owner_id: 41,
    reminder_anchor_start: '2026-10-01T09:00:00Z',
  };
  const inheritedReminder = { remind_at: '2026-10-01T08:00:00' };

  assert(calendarHelpers.reminderOwnerId(/** @type {ReminderEvent} */ (/** @type {unknown} */ (movedLinkedOccurrence))) === 41,
    'die Leseroute muss Erinnerungen beim vom Server genannten Owner laden');
  assert(calendarHelpers.reminderOffsetFromEvent(/** @type {ReminderEvent} */ (/** @type {unknown} */ (movedLinkedOccurrence)), inheritedReminder) === '60',
    'der Offset muss eine Stunde bleiben und darf nicht vom verschobenen 2. November abgeleitet werden');
});

test('Eigene Serientermin-Erinnerungen verwenden den vom Server gelieferten Child-Anker', () => {
  const movedLinkedOccurrence = {
    id: 99,
    start_datetime: '2026-11-02T11:00:00Z',
    reminder_owner_id: 99,
    reminder_anchor_start: '2026-11-02T11:00:00Z',
  };
  const ownedReminder = { remind_at: '2026-11-02T10:45:00' };

  assert(calendarHelpers.reminderOwnerId(/** @type {ReminderEvent} */ (/** @type {unknown} */ (movedLinkedOccurrence))) === 99);
  assert(calendarHelpers.reminderOffsetFromEvent(/** @type {ReminderEvent} */ (/** @type {unknown} */ (movedLinkedOccurrence)), ownedReminder) === '15');
});

test('Serientermin-Speichern legt kanonische Reminder-Offsets in den atomaren Body', () => {
  assert(
    JSON.stringify(calendarHelpers.canonicalReminderOffsets([
      { offset: '' },
      { offset: '60' },
      { offset: 'custom', amount: '2', unit: 'days' },
      { offset: '60' },
    ])) === JSON.stringify([60, 2880]),
    'Offsets müssen numerisch, dedupliziert und in Formularreihenfolge an den Occurrence-Endpunkt gehen',
  );
  assert(JSON.stringify(calendarHelpers.canonicalReminderOffsets([], false)) === '[]',
    'ein ausgeschalteter Reminder muss als explizit leeres Offset-Set gesendet werden');
});

const db = openSchemaDb();

// Benutzer
const u1 = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('admin', 'Admin', 'x', 'admin')`).run();
const uid = u1.lastInsertRowid;

const u2 = db.prepare(`INSERT INTO users (username, display_name, password_hash, avatar_color)
  VALUES ('maria', 'Maria', 'x', '#34C759')`).run();
const uid2 = u2.lastInsertRowid;

console.log('\n[Calendar-Test] Termine, Datumsbereich, CRUD, Constraints\n');

let ev1, ev2, ev3, ev4;

test('Kalender-Ansicht: gültige gespeicherte Werte bleiben erhalten', () => {
  assert(calendarHelpers.normalizeCalendarView('week', 'agenda') === 'week', 'week bleibt erhalten');
  assert(calendarHelpers.normalizeCalendarView('agenda', 'month') === 'agenda', 'agenda bleibt erhalten');
});

test('Kalender-Ansicht: ungültige gespeicherte Werte fallen auf Geräte-Default zurück', () => {
  assert(calendarHelpers.defaultCalendarViewFromState({ savedView: 'bogus', isMobile: true }) === 'agenda', 'Mobil fällt auf Agenda zurück');
  assert(calendarHelpers.defaultCalendarViewFromState({ savedView: null, isMobile: false }) === 'month', 'Desktop fällt auf Monat zurück');
});

// --------------------------------------------------------
// Termin-CRUD
// --------------------------------------------------------
test('Termin erstellen (mit Uhrzeit)', () => {
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, color, created_by)
    VALUES ('Zahnarzt', '2026-03-24T10:00', '2026-03-24T11:00', '#FF3B30', ?)
  `).run(uid);
  ev1 = r.lastInsertRowid;
  assert(ev1 > 0);
});

test('Termin erstellen (ganztägig)', () => {
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, all_day, color, created_by)
    VALUES ('Ostern', '2026-04-05', 1, '#34C759', ?)
  `).run(uid);
  ev2 = r.lastInsertRowid;
  assert(ev2 > 0);
});

test('Termin erstellen (mehrtägig)', () => {
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, all_day, color, created_by)
    VALUES ('Urlaub', '2026-03-28', '2026-04-04', 1, '#FF9500', ?)
  `).run(uid);
  ev3 = r.lastInsertRowid;
  assert(ev3 > 0);
});

test('Termin mit Zuweisung erstellen', () => {
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, color, assigned_to, created_by)
    VALUES ('Elternabend', '2026-03-26T18:00', '#AF52DE', ?, ?)
  `).run(uid2, uid);
  ev4 = r.lastInsertRowid;
  assert(ev4 > 0);
});

test('Termin abrufen (mit assigned_name via JOIN)', () => {
  const ev = db.prepare(`
    SELECT e.*, u.display_name AS assigned_name, u.avatar_color AS assigned_color
    FROM calendar_events e
    LEFT JOIN users u ON u.id = e.assigned_to
    WHERE e.id = ?
  `).get(ev4);
  assert(/** @type {NonNullable<typeof ev>} */ (ev).assigned_name === 'Maria', `assigned_name: ${/** @type {NonNullable<typeof ev>} */ (ev).assigned_name}`);
  assert(/** @type {NonNullable<typeof ev>} */ (ev).assigned_color === '#34C759');
});

test('Termin-Icon hat Default-Wert', () => {
  const ev = db.prepare('SELECT icon FROM calendar_events WHERE id = ?').get(ev1);
  assert(/** @type {NonNullable<typeof ev>} */ (ev).icon === 'calendar', `icon: ${/** @type {NonNullable<typeof ev>} */ (ev).icon}`);
});

test('Termin aktualisieren (Titel + Farbe)', () => {
  db.prepare(`UPDATE calendar_events SET title = 'Zahnarzt Dr. Müller', color = '#007AFF' WHERE id = ?`).run(ev1);
  const ev = db.prepare('SELECT title, color FROM calendar_events WHERE id = ?').get(ev1);
  assert(/** @type {NonNullable<typeof ev>} */ (ev).title === 'Zahnarzt Dr. Müller');
  assert(/** @type {NonNullable<typeof ev>} */ (ev).color === '#007AFF');
});

test('external_source-Constraint (ungültiger Wert)', () => {
  let threw = false;
  try {
    db.prepare(`INSERT INTO calendar_events (title, start_datetime, external_source, created_by)
      VALUES ('Test', '2026-03-24', 'outlook', ?)`).run(uid);
  } catch { threw = true; }
  assert(threw, 'Constraint muss verletzt werden');
});

// --------------------------------------------------------
// Datumsbereichs-Filter
// --------------------------------------------------------
test('Termine in März 2026 (inkl. mehrtägiger)', () => {
  const events = db.prepare(`
    SELECT * FROM calendar_events
    WHERE DATE(start_datetime) <= '2026-03-31'
      AND (end_datetime IS NULL OR DATE(end_datetime) >= '2026-03-01')
    ORDER BY start_datetime ASC
  `).all();
  // Zahnarzt (24.3), Elternabend (26.3), Urlaub (28.3–4.4)
  assert(events.length === 3, `Erwartet 3, erhalten ${events.length}`);
});

test('Termine in April 2026 (inkl. Urlaub + Ostern)', () => {
  const events = db.prepare(`
    SELECT * FROM calendar_events
    WHERE DATE(start_datetime) <= '2026-04-30'
      AND (end_datetime IS NULL OR DATE(end_datetime) >= '2026-04-01')
    ORDER BY start_datetime ASC
  `).all();
  // Urlaub endet 4.4, Ostern 5.4
  assert(events.length >= 2, `Erwartet mindestens 2, erhalten ${events.length}`);
  const titles = events.map((e) => e.title);
  assert(titles.includes('Urlaub'), 'Urlaub in April');
  assert(titles.includes('Ostern'), 'Ostern in April');
});

test('Termine nach Benutzer filtern', () => {
  const events = db.prepare(`
    SELECT * FROM calendar_events WHERE assigned_to = ?
  `).all(uid2);
  assert(events.length === 1);
  assert(events[0].title === 'Elternabend');
});

test('Nur lokale Termine (external_source = local)', () => {
  const events = db.prepare(`
    SELECT * FROM calendar_events WHERE external_source = 'local'
  `).all();
  assert(events.length === 4, `Alle 4 Termine sind lokal, erhalten ${events.length}`);
});

test('Kommende Termine (upcoming)', () => {
  // Alle Termine mit start_datetime >= jetzt (in Tests alle "in der Zukunft" relativ zu 2026)
  const events = db.prepare(`
    SELECT * FROM calendar_events
    WHERE start_datetime >= '2026-03-24T00:00'
    ORDER BY start_datetime ASC
    LIMIT 5
  `).all();
  assert(events.length >= 1);
  assert(events[0].title === 'Zahnarzt Dr. Müller', `Erster Termin: ${events[0].title}`);
});

// --------------------------------------------------------
// Sortierung
// --------------------------------------------------------
test('Sortierung: ganztägig nach uhrzeit-basierten Terminen', () => {
  // Gleicher Tag: Ganztägig sollte nach hinten oder flexibel - hier: all_day DESC in der Abfrage
  const events = db.prepare(`
    SELECT * FROM calendar_events
    WHERE DATE(start_datetime) = '2026-03-24'
    ORDER BY start_datetime ASC, all_day DESC
  `).all();
  assert(events.length >= 1);
});

// --------------------------------------------------------
// Index-Abfragen (Performance-relevante Queries)
// --------------------------------------------------------
test('Index idx_calendar_start genutzt (EXPLAIN QUERY PLAN)', () => {
  const plan = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT * FROM calendar_events WHERE start_datetime >= '2026-03-01' ORDER BY start_datetime ASC
  `).all();
  const usesIndex = plan.some((row) => {
    const detail = row.detail || '';
    return detail.includes('idx_calendar_start') || detail.includes('COVERING INDEX') || detail.includes('INDEX');
  });
  assert(usesIndex, `Index nicht genutzt: ${JSON.stringify(plan)}`);
});

test('Index idx_calendar_assigned genutzt', () => {
  const plan = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT * FROM calendar_events WHERE assigned_to = ?
  `).all(uid2);
  const usesIndex = plan.some((row) => {
    const detail = row.detail || '';
    return detail.includes('idx_calendar_assigned') || detail.includes('INDEX');
  });
  assert(usesIndex, `Index nicht genutzt: ${JSON.stringify(plan)}`);
});

// --------------------------------------------------------
// Löschen
// --------------------------------------------------------
test('Termin löschen', () => {
  const result = db.prepare('DELETE FROM calendar_events WHERE id = ?').run(ev2);
  assert(result.changes === 1, 'Genau 1 Eintrag gelöscht');
  const ev = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(ev2);
  assert(!ev, 'Termin nicht mehr vorhanden');
});

test('Nicht existierender Termin gibt keine Zeile', () => {
  const ev = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(99999);
  assert(!ev, 'Sollte undefined sein');
});

// --------------------------------------------------------
// Datumshelfer (clientseitige Logik hier als reine JS-Tests)
// --------------------------------------------------------
test('Wochenberechnung: Montag korrekt', () => {
  function getMondayOf(dateStr) {
    const d   = new Date(dateStr + 'T00:00:00');
    const day = d.getDay();
    const diff = (day === 0 ? -6 : 1 - day);
    d.setDate(d.getDate() + diff);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }
  assert(getMondayOf('2026-03-24') === '2026-03-23', 'Di → Mo');
  assert(getMondayOf('2026-03-23') === '2026-03-23', 'Mo bleibt Mo');
  assert(getMondayOf('2026-03-29') === '2026-03-23', 'So → Mo der gleichen Woche');
  assert(getMondayOf('2026-03-22') === '2026-03-16', 'So → Mo der Vorwoche');
});

// DAS RASTER HAT SO VIELE ZEILEN, WIE DER MONAT BRAUCHT (Critique 2026-09-24).
// Hier stand ein Test ueber eine TESTEIGENE addDays-Kopie ("42 Tage") - er
// pruefte die Arithmetik seiner selbst, nicht die Seite. Geprueft wird jetzt
// das echte Ladefenster: im September 2026 (Wochenstart Montag) war die
// sechste Zeile komplett Oktober und wurde trotzdem geladen und gezeichnet.
test('Monatsraster: vier bis sechs Wochenzeilen, und das Ladefenster endet mit der letzten', () => {
  const { getMonthRange, getRangeForView, state } = calendarHelpers;
  const cases = [
    // [Cursor, Wochenstart, from, to] - Sep 2026 beginnt Di, Feb 2027 Mo, Aug 2026 Sa
    ['2026-09-24', 1, '2026-08-31', '2026-10-04'], // 5 Zeilen, nicht 6
    ['2027-02-10', 1, '2027-02-01', '2027-02-28'], // 4 Zeilen: 28 Tage ab Montag
    ['2026-08-15', 1, '2026-07-27', '2026-09-06'], // 6 Zeilen bleiben 6
    ['2026-09-24', 0, '2026-08-30', '2026-10-03'], // Sonntag-Start: 5 Zeilen
  ];
  for (const [cursor, weekStart, from, to] of cases) {
    const r = getMonthRange(/** @type {string} */ (/** @type {unknown} */ (cursor)), /** @type {number | undefined} */ (/** @type {unknown} */ (weekStart)));
    assert(r.from === from && r.to === to,
      `${cursor} (Start ${weekStart}): erwartet ${from}..${to}, erhalten ${r.from}..${r.to}`);
  }
  // Der echte Aufrufer (Ladefenster der Ansicht) liest dieselbe Rechnung.
  const zuvor = state.weekStart;
  try {
    state.weekStart = 1;
    const v = getRangeForView('month', '2026-09-24');
    assert(v.to === '2026-10-04', `das Ladefenster des Monats laedt eine Zeile Oktober zu viel: ${v.to}`);
  } finally {
    state.weekStart = zuvor;
  }
});

test('Deep-Link-Datum: gültiger date-Parameter gewinnt vor Serien-Masterdatum', () => {
  const master = { id: 7, start_datetime: '2026-01-05T09:00' };
  assert(calendarHelpers.deepLinkTargetDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (master)), '2026-06-29') === '2026-06-29',
    'date-Parameter muss als Zielinstanz verwendet werden');
});

test('Deep-Link-Datum: ungültiger date-Parameter fällt auf Masterdatum zurück', () => {
  const master = { id: 7, start_datetime: '2026-01-05T09:00' };
  assert(calendarHelpers.validDateParam('not-a-date') === '', 'Ungültige Query wird verworfen');
  assert(calendarHelpers.deepLinkTargetDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (master)), 'not-a-date') === '2026-01-05',
    'Ungültige Query darf den Kalenderbereich nicht beschädigen');
});

test('Deep-Link-Instanz: expandiertes Event mit gleichem Datum wird bevorzugt', () => {
  const master = { id: 7, title: 'Training', start_datetime: '2026-01-05T09:00' };
  const occurrence = { id: 7, title: 'Training', start_datetime: '2026-06-29T09:00', is_recurring_instance: 1 };
  const resolved = calendarHelpers.findDeepLinkedOccurrence([/** @type {CalendarEvent} */ (/** @type {unknown} */ (master)), /** @type {CalendarEvent} */ (/** @type {unknown} */ (occurrence))], /** @type {CalendarEvent} */ (/** @type {unknown} */ (master)), '2026-06-29');
  assert(resolved === occurrence, 'Popup/Edit-Flow muss die angeklickte Instanz erhalten');
});

test('Wiederholungsmarke ist nur bei Serien sichtbar und für Screenreader benannt', () => {
  const master = calendarHelpers.calendarRepeatIconHtml(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ recurrence_rule: 'FREQ=MONTHLY' })));
  const occurrence = calendarHelpers.calendarRepeatIconHtml(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ is_recurring_instance: 1 })));

  for (const html of [master, occurrence]) {
    assert(html.includes('data-lucide="repeat"'), 'die sichtbare Wiederholungsmarke fehlt');
    assert(html.includes('role="img"'), 'die Markierung braucht eine eigene zugängliche Rolle');
    assert(html.includes('aria-label="calendar.recurringEvent"'), 'die Bedeutung darf nicht nur visuell sein');
  }
  assert(calendarHelpers.calendarRepeatIconHtml(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({}))) === '', 'ein Einzeltermin darf keine Serienmarke bekommen');
  assert(
    calendarHelpers.agendaEventAriaLabel(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ title: 'Training', recurrence_rule: 'FREQ=WEEKLY' })), '09:00')
      .startsWith('calendar.recurringEvent, Training, 09:00'),
    'die Agenda überschreibt ihre Kindinhalte mit aria-label und muss die Serienbedeutung dort wiederholen'
  );
  assert(
    calendarHelpers.agendaEventAriaLabel(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ title: 'Training' })), '09:00').startsWith('Training, 09:00'),
    'ein Einzeltermin darf im zugänglichen Namen nicht als Serie erscheinen'
  );
  assert(
    calendarHelpers.monthDayAriaLabel('2026-09-30', 2, [
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'Training', recurrence_rule: 'FREQ=MONTHLY' })),
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'Arzt' })),
    ]).includes('calendar.recurringEvent: Training'),
    'die Monatszelle überschreibt ihre Kinder mit aria-label und muss dort den Serientitel nennen'
  );
});

// --------------------------------------------------------
// DIE ICON-REGEL (Critique 2026-09-24, P2): ein Termin zeigt vor seinem Titel
// in JEDER Ansicht dieselben Glyphen - sein Icon nur, wenn jemand eines gewaehlt
// hat (hasEventIcon), die Serienmarke bei jeder Serie. Vorher fragte nur das
// Tagesraster; Woche, Ganztag und Agenda setzten das Standardglyph als
// Fuellsel, der Monat gar keins.
//
// Gemessen am gerenderten Markup der FUENF Bausteine, nicht am Quelltext: ein
// Textguard zaehlte Aufrufe und sah nicht, welches Icon am Ende dasteht.
// --------------------------------------------------------
function glyphsBeforeTitle(html, title) {
  const at = html.indexOf(`>${title}<`);
  assert(at !== -1, `Vorbedingung: der Titel ${title} steht im Markup`);
  const head = html.slice(0, at);
  return {
    calendarGlyph: /data-lucide="calendar"/.test(head),
    ownIcon: /data-lucide="stethoscope"/.test(head),
    repeat: /class="calendar-repeat-icon"/.test(head),
    bell: /class="calendar-reminder-icon"/.test(head),
  };
}

function everyEventView(ev) {
  const out = {};
  withMonthState({ events: [ev] }, () => {
    out.Monat = calendarHelpers.renderMonthDay('2026-09-24', true, { focusable: true });
    out.Woche = calendarHelpers.renderWeekEvent(ev, null, '2026-09-24');
    out.Tag = calendarHelpers.renderDayEvent(ev, null, '2026-09-24');
    out.Ganztag = calendarHelpers.renderAllDayEvent(ev, '2026-09-24');
    out.Agenda = calendarHelpers.renderAgendaEvent(ev, '2026-09-24');
  });
  return out;
}

const glyphEvent = (extra) => ({
  id: 5101, title: 'Zahnarzt', all_day: 0, assigned_users: [],
  start_datetime: '2026-09-24T09:00', end_datetime: '2026-09-24T10:30', ...extra,
});

test('Icon-Regel: das Standardglyph steht in KEINER Ansicht vor dem Titel', () => {
  for (const [view, html] of Object.entries(everyEventView(glyphEvent({ icon: 'calendar' })))) {
    assert(!glyphsBeforeTitle(html, 'Zahnarzt').calendarGlyph,
      `${view}: ein Termin ohne eigenes Icon traegt das Kalenderglyph als Fuellsel`);
  }
});

test('Icon-Regel: ein gewaehltes Icon steht in JEDER Ansicht vor dem Titel', () => {
  for (const [view, html] of Object.entries(everyEventView(glyphEvent({ icon: 'stethoscope' })))) {
    assert(glyphsBeforeTitle(html, 'Zahnarzt').ownIcon, `${view}: das gewaehlte Icon fehlt`);
  }
});

test('Icon-Regel: die Serienmarke steht in JEDER Ansicht vor dem Titel', () => {
  for (const [view, html] of Object.entries(everyEventView(glyphEvent({ recurrence_rule: 'FREQ=WEEKLY' })))) {
    assert(glyphsBeforeTitle(html, 'Zahnarzt').repeat, `${view}: die Serienmarke fehlt`);
  }
});

// --------------------------------------------------------
// DIE GLOCKE (`has_reminder`) IST DIE AUSNAHME DER ICON-REGEL: eine Auskunft
// fuer die eine Person, kein Merkmal des Termins. Sie steht in den Listenzeilen
// (Agenda, die Tagesliste unter dem Monat, die Suche - alle renderAgendaEvent)
// und in der Tagesansicht, wo der Block die volle Breite hat; im Monats- und
// Wochenraster kostete sie den Titel Zeichen.
// --------------------------------------------------------
test('Glocke: in Agenda und Tagesansicht vor dem Titel, nicht in Monat, Woche und Wochen-Ganztag', () => {
  const views = /** @type {Record<string, string>} */ (everyEventView(glyphEvent({ has_reminder: true })));
  for (const view of ['Agenda', 'Tag']) {
    assert(glyphsBeforeTitle(views[view], 'Zahnarzt').bell, `${view}: die Glocke fehlt`);
  }
  for (const view of ['Monat', 'Woche', 'Ganztag']) {
    assert(!glyphsBeforeTitle(views[view], 'Zahnarzt').bell, `${view}: die Glocke gehoert nicht ins Raster`);
  }
});

test('Glocke: ohne has_reminder in keiner Ansicht', () => {
  for (const extra of [{}, { has_reminder: false }, { has_reminder: 1 }]) {
    for (const [view, html] of Object.entries(everyEventView(glyphEvent(extra)))) {
      assert(!glyphsBeforeTitle(html, 'Zahnarzt').bell, `${view}: Glocke ohne Erinnerung (${JSON.stringify(extra)})`);
    }
  }
  assert(calendarHelpers.calendarReminderIconHtml({ has_reminder: true })
    .includes('role="img" aria-label="reminders.sectionTitle"'), 'die Glocke traegt das Wort der Leseansicht als Namen');
});

test('Glocke: die Agenda-Zeile nennt die Erinnerung auch im zugaenglichen Namen', () => {
  const ev = glyphEvent({ has_reminder: true, recurrence_rule: 'FREQ=WEEKLY' });
  assert(calendarHelpers.agendaEventAriaLabel(ev, '09:00', '', { reminder: true })
    .startsWith('calendar.recurringEvent, reminders.sectionTitle, Zahnarzt, 09:00'),
  'das aria-label der Zeile ueberschreibt ihre Kinder und muss die Glocke wiederholen');
  assert(!calendarHelpers.agendaEventAriaLabel(ev, '09:00').includes('reminders.sectionTitle'),
    'wo keine Glocke steht (Woche, Monat), nennt der Name sie auch nicht');
  assert(!calendarHelpers.agendaEventAriaLabel(glyphEvent({}), '09:00', '', { reminder: true }).includes('reminders.sectionTitle'),
    'ohne Erinnerung kein Wort');
  let agenda = '';
  withMonthState({ events: [ev] }, () => { agenda = calendarHelpers.renderAgendaEvent(ev, '2026-09-24'); });
  assert(/aria-label="calendar\.recurringEvent, reminders\.sectionTitle, Zahnarzt/.test(agenda),
    'die gerenderte Agenda-Zeile traegt den Namen mit der Erinnerung');
});

test('Leseansicht: ein Vorkommen ohne Glocke nennt die Erinnerungen seiner Serie nicht (#2687)', () => {
  // Jedes Vorkommen laedt die Zeilen des Masters. Genannt werden sie nur dort,
  // wo sie sich melden - dieselbe Antwort wie die Glocke (`has_reminder`).
  const rows = [{ id: 1, remind_at: '2026-09-23T07:00:00' }];
  const shown = calendarHelpers.remindersShownInDetail;
  assert(shown({ is_recurring_instance: 1, recurrence_rule: 'FREQ=WEEKLY', has_reminder: false }, rows).length === 0,
    'ein spaeteres Vorkommen bleibt still');
  assert(shown({ is_occurrence_override: true, has_reminder: false }, rows).length === 0, 'ein bearbeitetes Vorkommen ebenso');
  assert(shown({ is_recurring_instance: 1, recurrence_rule: 'FREQ=WEEKLY', has_reminder: true }, rows) === rows,
    'das Vorkommen, zu dem die Erinnerung gehoert, nennt sie');
  // Ein einzelner Termin nennt, was geladen wurde: seine Glocke kam mit dem
  // Termin, die Erinnerung kann juenger sein. Ebenso eine Antwort ohne das Feld.
  assert(shown({ has_reminder: false }, rows) === rows, 'ein einzelner Termin nennt, was geladen wurde');
  assert(shown({ is_recurring_instance: 1, recurrence_rule: 'FREQ=WEEKLY' }, rows) === rows, 'ohne das Feld bleibt es beim Geladenen');
  assert(shown(null, rows) === rows, 'ohne Termin ebenso');
});

test('Icon-Regel: kein Baustein ruft das Icon an eventGlyphsHtml() vorbei', () => {
  const src = calendarSource();
  const helper = src.slice(src.indexOf('function eventGlyphsHtml('), src.indexOf('function eventIconElement('));
  assert(/hasEventIcon\(ev\.icon\)/.test(helper) && /calendarRepeatIconHtml\(ev\)/.test(helper),
    'eventGlyphsHtml() muss hasEventIcon fragen und die Serienmarke setzen');
  for (const call of ['eventIconHtml(ev.icon', 'calendarRepeatIconHtml(ev)']) {
    const hits = src.split(call).length - 1;
    assert(hits === 1, `${call} steht ${hits}-mal im Quelltext - ausserhalb von eventGlyphsHtml() ist es eine zweite Icon-Regel`);
  }
});

// --------------------------------------------------------
// nextOccurrence: INTERVAL-Korrektheit mit BYDAY
// --------------------------------------------------------
import { nextOccurrence, nextOccurrenceAfter, seriesStartFor, matchesRRuleByday } from '../server/services/recurrence.js';
import { readFileSync } from './read-source.js';

test('nextOccurrence: WEEKLY BYDAY=MO,TU,WE,TH,FR INTERVAL=2 — kein täglicher Übergang', () => {
  const rule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;INTERVAL=2';
  // Innerhalb der Woche: Mo→Di (1 Tag, kein Intervallsprung)
  assert(nextOccurrence('2026-05-04', rule) === '2026-05-05', 'Mo→Di');
  // Innerhalb der Woche: Di→Mi
  assert(nextOccurrence('2026-05-05', rule) === '2026-05-06', 'Di→Mi');
  // Freitag → Montag der übernächsten Woche (3 + 7 = 10 Tage)
  assert(nextOccurrence('2026-05-08', rule) === '2026-05-18', 'Fr→Mo (übernächste Woche)');
});

test('nextOccurrence: WEEKLY BYDAY=SA,SU INTERVAL=2 — Wochenend-Pair bleibt zusammen', () => {
  const rule = 'FREQ=WEEKLY;BYDAY=SA,SU;INTERVAL=2';
  // Sa→So (1 Tag, gleiche Woche)
  assert(nextOccurrence('2026-05-09', rule) === '2026-05-10', 'Sa→So');
  // So→Sa der übernächsten Woche (13 Tage)
  assert(nextOccurrence('2026-05-10', rule) === '2026-05-23', 'So→Sa (übernächste Woche)');
});

test('nextOccurrence: WEEKLY BYDAY=MO INTERVAL=2 — klassisch alle 2 Wochen', () => {
  assert(nextOccurrence('2026-05-04', 'FREQ=WEEKLY;BYDAY=MO;INTERVAL=2') === '2026-05-18', 'Mo→Mo+14');
});

// --------------------------------------------------------
// Task-Chip-Helfer
// --------------------------------------------------------

console.log('\n[Calendar-Test] Task-Chip-Helfer\n');

const { filterTasksForCalendar: ftc } = calendarHelpers;

test('filterTasksForCalendar: Tasks ohne due_date werden gefiltert', () => {
  const tasks = [
    { id: 1, title: 'A', due_date: null,         status: 'open' },
    { id: 2, title: 'B', due_date: '2026-06-15', status: 'open' },
  ];
  const result = ftc(/** @type {CalendarTask[]} */ (/** @type {unknown} */ (tasks)));
  assert(result.length === 1, 'Nur 1 Task erwartet');
  assert(result[0].id === 2, 'Task B muss enthalten sein');
});

test('filterTasksForCalendar: done- und abgelegte Tasks werden gefiltert', () => {
  // Abgelegt ist seit #688 kein Status, sondern archived_at - eine abgelegte
  // Aufgabe steht weiter auf 'open' und darf trotzdem keinen Chip bekommen.
  const tasks = [
    { id: 1, title: 'A', due_date: '2026-06-15', status: 'done', archived_at: null },
    { id: 2, title: 'B', due_date: '2026-06-16', status: 'open', archived_at: null },
    { id: 3, title: 'C', due_date: '2026-06-17', status: 'open', archived_at: '2026-06-01T10:00:00Z' },
  ];
  const result = ftc(/** @type {CalendarTask[]} */ (/** @type {unknown} */ (tasks)));
  assert(result.length === 1, 'Nur 1 Task erwartet');
  assert(result[0].id === 2, 'Nur offener Task erwartet');
});

test('filterTasksForCalendar: in_progress-Tasks werden behalten', () => {
  const tasks = [
    { id: 1, title: 'A', due_date: '2026-06-15', status: 'in_progress' },
  ];
  const result = ftc(/** @type {CalendarTask[]} */ (/** @type {unknown} */ (tasks)));
  assert(result.length === 1, 'in_progress-Task muss enthalten sein');
});

test('filterTasksForCalendar: leeres Array gibt leeres Array zurück', () => {
  assert(ftc([]).length === 0, 'Leeres Array erwartet');
});

// --------------------------------------------------------
// Mehrtägige Events (#225)
// --------------------------------------------------------
const { isMultiDayEvent, isAllDayLike, agendaSegmentKind } = calendarHelpers;

test('isMultiDayEvent: gleicher Tag ist nicht mehrtägig', () => {
  assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ start_datetime: '2026-06-14T03:00', end_datetime: '2026-06-14T08:05' }))) === false,
    'Start/Ende am selben Tag → false');
});

test('isMultiDayEvent: verschiedene Tage sind mehrtägig', () => {
  assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ start_datetime: '2026-06-14T03:00', end_datetime: '2026-06-19T08:05' }))) === true,
    'Start 14., Ende 19. → true');
});

test('isMultiDayEvent: ohne Enddatum nicht mehrtägig', () => {
  assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ start_datetime: '2026-06-14T03:00', end_datetime: null }))) === false,
    'kein Enddatum → false');
});

test('isAllDayLike: mehrtägiges Zeit-Event gehört in die Ganztags-Zeile', () => {
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ start_datetime: '2026-06-14T03:00', end_datetime: '2026-06-19T08:05', all_day: 0 }))) === true,
    'Mehrtägiges Event → Ganztags-Zeile');
});

test('isAllDayLike: eintägiges Zeit-Event bleibt im Zeitraster', () => {
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ start_datetime: '2026-06-14T03:00', end_datetime: '2026-06-14T08:05', all_day: 0 }))) === false,
    'Eintägiges Zeit-Event → Zeitraster');
});

test('isAllDayLike: echtes Ganztags-Event gehört in die Ganztags-Zeile', () => {
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ start_datetime: '2026-06-14', end_datetime: '2026-06-14', all_day: 1 }))) === true,
    'all_day=1 → Ganztags-Zeile');
});

test('agendaSegmentKind: mehrtägiges Event liefert start/middle/end pro Tag', () => {
  const ev = { start_datetime: '2026-06-14T03:00', end_datetime: '2026-06-19T08:05', all_day: 0 };
  assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-14') === 'start',  'Starttag → start');
  assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-16') === 'middle', 'Zwischentag → middle');
  assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-19') === 'end',    'Endtag → end');
});

test('agendaSegmentKind: eintägiges Zeit-Event ist single', () => {
  const ev = { start_datetime: '2026-06-14T03:00', end_datetime: '2026-06-14T08:05', all_day: 0 };
  assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-14') === 'single', 'Eintägig → single');
});

test('agendaSegmentKind: Ganztags-Event ist all-day', () => {
  const ev = { start_datetime: '2026-06-14', end_datetime: '2026-06-14', all_day: 1 };
  assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-14') === 'all-day', 'Ganztägig → all-day');
});

// --------------------------------------------------------
// Ende um Mitternacht (#804)
//
// Ein Zeit-Event, das exakt um Mitternacht endet, belegt den Folgetag nicht.
// Vor dem Fix galt das Ende als inklusiv: das Event landete im Tages-Bucket des
// Folgetags UND wurde als mehrtägig eingestuft, wodurch es über isAllDayLike()
// fälschlich als Ganztags-Balken über beide Tage lief.
//
// Die Ganztags-Fälle sind die Gegenprobe: sie speichern ihr Ende ebenfalls als
// T00:00, meinen es aber INKLUSIV - dort darf die Regel nicht greifen.
// --------------------------------------------------------
const { eventEndDate } = calendarHelpers;

test('eventEndDate: Zeit-Event bis Mitternacht endet am Vortag', () => {
  const ev = { start_datetime: '2026-06-19T21:00', end_datetime: '2026-06-20T00:00', all_day: 0 };
  assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-19', 'Fr 21:00–24:00 endet am Freitag');
});

test('eventEndDate: Zeit-Event mit Restminute belegt den Folgetag', () => {
  const ev = { start_datetime: '2026-06-19T21:00', end_datetime: '2026-06-20T00:01', all_day: 0 };
  assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-20', 'Ende nach Mitternacht → Folgetag zählt');
});

test('eventEndDate: mehrtägiges Zeit-Event bis Mitternacht verliert nur den Schlusstag', () => {
  const ev = { start_datetime: '2026-06-14T09:00', end_datetime: '2026-06-19T00:00', all_day: 0 };
  assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-18', 'Endet am 18., nicht am 19.');
});

test('eventEndDate: Ganztags-Event behält seinen Schlusstag', () => {
  // Regressionsschutz: Ganztags-Events speichern das Ende als T00:00 und meinen
  // es inklusiv - eine Reise 07.–09.09. darf am 09. nicht verschwinden.
  const ev = { start_datetime: '2026-09-07T00:00', end_datetime: '2026-09-09T00:00', all_day: 1 };
  assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-09-09', 'Ganztags-Ende bleibt inklusiv');
});

test('eventEndDate: datums-only Ende bleibt unangetastet', () => {
  const ev = { start_datetime: '2026-06-14', end_datetime: '2026-06-16', all_day: 1 };
  assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-16', 'Ohne Zeitanteil greift die Regel nicht');
});

test('eventEndDate: ohne Enddatum gilt der Starttag', () => {
  const ev = { start_datetime: '2026-06-14T09:00', end_datetime: null, all_day: 0 };
  assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-14', 'Kein Ende → Starttag');
});

// --------------------------------------------------------
// eventWhenText (#1102): die „Wann"-Zeile der Detailansicht nennt den Endtag,
// sobald er ein anderer ist - nach derselben Regel wie das Raster.
//
// Der i18n-Stub gibt Datum und Uhrzeit unverändert zurück (formatTime also den
// ganzen Zeitstempel) und hängt die Werte als JSON an den Key. Ein Ende OHNE
// Datum ist deshalb der blanke Zeitstempel, ein Ende MIT Datum trägt das
// Datum davor: "2026-09-12 2026-09-12T11:00".
// --------------------------------------------------------
const { eventWhenText } = calendarHelpers;
const whenRange = (text) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));

test('eventWhenText: eintägiges Zeit-Event nennt vom Ende nur die Uhrzeit', () => {
  const text = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: '2026-09-10T14:00', end_datetime: '2026-09-10T15:30', all_day: 0 })));
  // Das Datum EINMAL vorn, dann die Spanne im einen Zeitformat (timeSpanText).
  assert(text.startsWith('2026-09-10 calendar.dayRangeLabel'), `Datum, dann der Zeitraum über den Locale-Key: ${text}`);
  assert(whenRange(text).from === '2026-09-10T14:00', `Start ohne zweites Datum: ${text}`);
  assert(whenRange(text).to === '2026-09-10T15:30', `Ende ohne vorangestelltes Datum: ${text}`);
});

test('eventWhenText: das Uhrzeit-Suffix steht einmal, am Ende', () => {
  globalThis.__timeSuffix = 'Uhr';
  try {
    const one = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: '2026-09-10T14:00', end_datetime: '2026-09-10T15:30', all_day: 0 })));
    const multi = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: '2026-09-10T14:00', end_datetime: '2026-09-12T11:00', all_day: 0 })));
    for (const text of [one, multi]) {
      assert(text.split('Uhr').length === 2 && text.endsWith(' Uhr'),
        `„10:00 Uhr - 11:30 Uhr" war die alte Form, erwartet genau ein Suffix am Ende: ${text}`);
    }
  } finally {
    delete globalThis.__timeSuffix;
  }
});

test('eventWhenText: mehrtägiges Zeit-Event nennt Enddatum und Enduhrzeit', () => {
  const text = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: '2026-09-10T14:00', end_datetime: '2026-09-12T11:00', all_day: 0 })));
  assert(whenRange(text).from === '2026-09-10 2026-09-10T14:00', `Start mit Datum: ${text}`);
  assert(whenRange(text).to === '2026-09-12 2026-09-12T11:00', `Enddatum steht vor der Uhrzeit: ${text}`);
});

// R18: der Kopf der Leseansicht nennt die Zeit in Worten. Relativ wird nur der
// EINTAEGIGE Termin; eine Spanne behaelt die Fassung von eventWhenText.
// (`test()` dieser Datei wartet nicht - die Importe stehen deshalb davor.)
const { dayHeading, dayHeadingLabel } = await import('/utils/day-label.ts');
const { todayKey: headToday } = await import('/shared/timezone.ts');
const { addLocalDays: headAddDays } = await import('/shared/date.ts');
test('eventWhenRelative: der eintägige Termin nennt den Tag in Worten, die Spanne bleibt absolut', () => {
  const { eventWhenRelative, eventDetailHead, agendaDayHeadHtml } = calendarHelpers;
  const addLocalDays = headAddDays;
  const today = headToday();
  const tomorrow = addLocalDays(today, 1);
  const far = addLocalDays(today, 16);
  assert(dayHeadingLabel(today) === 'common.today', `heute: ${dayHeadingLabel(today)}`);
  assert(dayHeadingLabel(tomorrow) === 'common.tomorrow', `morgen: ${dayHeadingLabel(tomorrow)}`);
  assert(dayHeadingLabel(addLocalDays(today, -1)) === 'common.yesterday', 'gestern');
  assert(!/common\./.test(dayHeadingLabel(far)) && dayHeadingLabel(far) === dayHeading(far).full, `sonst Wochentag mit Datum: ${dayHeadingLabel(far)}`);
  assert(dayHeading(today).full && dayHeading(today).full !== 'common.today', 'auch heute kennt seinen Wochentag mit Datum');

  // Die Spanne steht seit R19 mit geschuetzten Leerzeichen und Wortverbinder
  // (unbreakable, Test unten) - verglichen wird der Text dahinter.
  const timed = eventWhenRelative(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: `${today}T20:00`, end_datetime: `${today}T22:00`, all_day: 0 })))
    .replace(/\u2060/g, '').replace(/\u00a0/g, ' ');
  assert(timed.startsWith('common.today, calendar.dayRangeLabel'), `"Heute, 20:00 - 22:00": ${timed}`);
  assert(whenRange(timed).from === `${today}T20:00` && whenRange(timed).to === `${today}T22:00`, timed);
  assert(!timed.startsWith(today), 'kein Tagesschluessel vorn - der Tag steht in Worten');
  const allDay = eventWhenRelative(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: tomorrow, end_datetime: tomorrow, all_day: 1 })));
  assert(allDay === 'common.tomorrow · calendar.allDay', `ganztaegig: ${allDay}`);
  const span = { start_datetime: `${today}T14:00`, end_datetime: `${addLocalDays(today, 2)}T11:00`, all_day: 0 };
  assert(eventWhenRelative(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ (span))) === eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ (span))), 'ueber mehrere Tage bleibt die absolute Spanne');

  // Der Kopf: Farbpunkt, Zeit, Personen - und "Wann" fuer Screenreader.
  const head = eventDetailHead(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: `${today}T20:00`, end_datetime: `${today}T22:00`, all_day: 0, color: '#00668F', assigned_users: [/** @type {CalendarPerson} */ (/** @type {unknown} */ ({ display_name: 'Emma' }))] })));
  assert(head.subtitle.replace(/\u2060/g, '').replace(/\u00a0/g, ' ') === timed && head.subtitleLabel === 'calendar.detailWhen', JSON.stringify(head));
  assert(typeof head.dot === 'string' && head.dot.length > 0, 'der Punkt traegt die Kalenderfarbe');
  assert(head.people.length === 1 && head.peopleLabel === 'calendar.assignedLabel', 'Personen als Avatare');

  // Agenda: das relative Wort fuehrt, dahinter Wochentag und Datum.
  const heute = agendaDayHeadHtml(today);
  assert(/<span class="agenda-day__date">common\.today<\/span>\s*<span class="agenda-day__weekday">[^<]+<\/span>/.test(heute), `"Heute - Donnerstag, 8. Oktober": ${heute}`);
  assert(heute.includes(dayHeading(today).full), 'der volle Tag steht dahinter');
  const spaeter = agendaDayHeadHtml(far);
  assert(spaeter === `<span class="agenda-day__date">${dayHeading(far).full}</span>`, `ohne relatives Wort nur der volle Tag: ${spaeter}`);
  assert(!/\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4}/.test(spaeter), 'kein Zahlendatum mehr im Tageskopf');
});

test('eventWhenText: Zeit-Event bis 00:00 des Folgetags bleibt eintägig', () => {
  const text = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: '2026-09-10T21:00', end_datetime: '2026-09-11T00:00', all_day: 0 })));
  assert(whenRange(text).to === '2026-09-11T00:00', `21:00-24:00 gehört dem Abend (#804): ${text}`);
});

test('eventWhenText: mehrtägiges Zeit-Event bis 00:00 nennt den echten Endzeitpunkt, nicht den letzten Rastertag', () => {
  // Review auf #1114, entschieden: das Raster fuehrt den Termin am 1. und 2.,
  // die Zeile nennt aber, WANN er endet - am 3. um 00:00. Das Datum aus
  // eventEndDate() mit der rohen Uhrzeit hiesse "2. 00:00", einen Tag zu frueh.
  const ev = { start_datetime: '2026-01-01T14:00', end_datetime: '2026-01-03T00:00', all_day: 0 };
  assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-01-02', 'das Raster endet am 2. (#804)');
  const text = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ (ev)));
  assert(whenRange(text).to === '2026-01-03 2026-01-03T00:00', `Ende ist der 3. um 00:00: ${text}`);
});

test('eventWhenText: mehrtägiges Ganztags-Event nennt beide Tage', () => {
  const text = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: '2026-09-10T00:00', end_datetime: '2026-09-12T00:00', all_day: 1 })));
  assert(text === 'calendar.dayRangeLabel{"from":"2026-09-10","to":"2026-09-12"} · calendar.allDay',
    `Ende inklusiv, beide Tage genannt: ${text}`);
});

test('eventWhenText: eintägiges Ganztags-Event und Termin ohne Ende bleiben unverändert', () => {
  const allDay = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: '2026-09-10T00:00', end_datetime: '2026-09-10T00:00', all_day: 1 })));
  assert(allDay === '2026-09-10 · calendar.allDay', `Ein Tag, kein Zeitraum: ${allDay}`);
  const open = eventWhenText(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ start_datetime: '2026-09-10T14:00', end_datetime: null, all_day: 0 })));
  assert(open === '2026-09-10 2026-09-10T14:00', `Ohne Ende nur der Start: ${open}`);
});

test('eventEndDate: Ende vor dem Start fällt auf den Starttag zurück', () => {
  const ev = { start_datetime: '2026-06-14T09:00', end_datetime: '2026-06-13T00:00', all_day: 0 };
  assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-14', 'Verdrehtes Ende erzeugt keinen Rückwärtsbereich');
});

test('isMultiDayEvent: Zeit-Event bis Mitternacht ist nicht mehrtägig (#804)', () => {
  const ev = { start_datetime: '2026-06-19T21:00', end_datetime: '2026-06-20T00:00', all_day: 0 };
  assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === false, 'Fr 21:00–24:00 ist ein Eintagestermin');
});

test('isAllDayLike: Zeit-Event bis Mitternacht bleibt im Zeitraster (#804)', () => {
  const ev = { start_datetime: '2026-06-19T21:00', end_datetime: '2026-06-20T00:00', all_day: 0 };
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === false, 'Darf nicht in die Ganztags-Zeile rutschen');
});

test('agendaSegmentKind: Zeit-Event bis Mitternacht ist single (#804)', () => {
  const ev = { start_datetime: '2026-06-19T21:00', end_datetime: '2026-06-20T00:00', all_day: 0 };
  assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-19') === 'single', 'Ein Segment am Freitag');
});

const { clickedTime } = calendarHelpers;

/* Die Stundenhöhe kommt nicht mehr aus einer Konstante in calendar.js, sondern
 * wird an der Spalte gemessen (sie ist immer 24 Stunden hoch) - deshalb trägt
 * die Attrappe hier jetzt eine Höhe. Das ist genau die Zusage, die der Test
 * hält: Woche (56px) und die dichtere Tagesansicht (40px) müssen für denselben
 * Klick-Anteil dieselbe Uhrzeit ergeben. Vorher war die Zahl 56 in Test und
 * Quelle verdrahtet und ein zweites Raster wäre unbemerkt falsch gelandet. */
const WEEK_HOUR = 56;
const DAY_HOUR  = 40;

function colAt(top, hourHeight = WEEK_HOUR) {
  return { getBoundingClientRect: () => ({ top, height: hourHeight * 24 }) };
}

test('clickedTime: Klick auf Spaltenanfang ergibt 00:00', () => {
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: 0 })), /** @type {Element} */ (/** @type {unknown} */ (colAt(0)))) === '00:00', 'yOffset 0 → 00:00');
});

test('clickedTime: Klick wird auf 30 Minuten gerundet', () => {
  const y = (14.5 / 24) * (WEEK_HOUR * 24);
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: y })), /** @type {Element} */ (/** @type {unknown} */ (colAt(0)))) === '14:30', 'Klick bei 14:30 bleibt 14:30');
});

test('clickedTime: Minuten zwischen den Rastern runden zum nächsten 30-Minuten-Schritt', () => {
  const y = (WEEK_HOUR * 10) + (WEEK_HOUR * 20 / 60);
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: y })), /** @type {Element} */ (/** @type {unknown} */ (colAt(0)))) === '10:30', '10:20 rundet auf 10:30');
});

test('clickedTime: Klick oberhalb der Spalte wird auf 00:00 geklemmt', () => {
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: 5 })), /** @type {Element} */ (/** @type {unknown} */ (colAt(50)))) === '00:00', 'negativer yOffset → 00:00');
});

test('clickedTime: Klick am Tagesende wird auf 23:30 geklemmt', () => {
  const y = WEEK_HOUR * 25;
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: y })), /** @type {Element} */ (/** @type {unknown} */ (colAt(0)))) === '23:30', 'yOffset über 24h → 23:30');
});

test('clickedTime: berücksichtigt die Scroll-Position der Spalte (rect.top)', () => {
  const y = 200 + (WEEK_HOUR * 2);
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: y })), /** @type {Element} */ (/** @type {unknown} */ (colAt(200)))) === '02:00', 'rect.top wird von clientY abgezogen');
});

test('clickedTime: liest die Stundenhöhe der Spalte, nicht eine feste Zahl', () => {
  const y = DAY_HOUR * 14.5;
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: y })), /** @type {Element} */ (/** @type {unknown} */ (colAt(0, DAY_HOUR)))) === '14:30',
    'dichteres Tagesraster (40px/Stunde) trifft dieselbe Uhrzeit');
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: WEEK_HOUR * 14.5 })), /** @type {Element} */ (/** @type {unknown} */ (colAt(0, WEEK_HOUR)))) === '14:30',
    'und die Wochenansicht (56px/Stunde) ebenso');
});

test('clickedTime: eine Spalte ohne messbare Höhe legt nichts Falsches an', () => {
  const noHeight = { getBoundingClientRect: () => ({ top: 0, height: 0 }) };
  assert(clickedTime(/** @type {MouseEvent} */ (/** @type {unknown} */ ({ clientY: 400 })), /** @type {Element} */ (/** @type {unknown} */ (noHeight))) === '09:00',
    'ohne Layout fällt der Klick auf eine ruhige Vormittagszeit zurück statt auf 00:00');
});

// --------------------------------------------------------
// Tagesraster: die Ebenenregel der Now-Linie
// --------------------------------------------------------

/* DIE ZUSAGE: im Tagesraster liegt die Now-LINIE unter den Terminen und der
 * PUNKT über allem. Genau daran scheiterte die Vorlage (Screenshot 05): die
 * Linie lag mit z-index 2 über dem 09:00-Termin und machte dessen Text
 * unlesbar. Die Regel ist eine reine Stapelaussage und bricht deshalb lautlos -
 * ein einzelnes hochgezogenes z-index irgendwo in calendar.css genügt, und
 * niemand sieht es, bis jemand mittags in seinen Kalender schaut.
 *
 * Geprüft wird über eachRule() (der EINE Regelscanner), nicht über ein eigenes
 * Regex: das alte Muster war dreimal blind und jedes Mal war der Guard grün. */
// Das Zeitraster (Kopf, Stundenachse, Jetzt-Linie) steht seit R22 (D6) im
// geteilten Blatt time-grid.css, das calendar.css einbindet - die Regeln des
// Kalenders sind beide Dateien zusammen.
const calendarCss = readFileSync(new URL('../public/styles/calendar.css', import.meta.url), 'utf8')
  + '\n' + readFileSync(new URL('../public/styles/time-grid.css', import.meta.url), 'utf8');

// --------------------------------------------------------
// GEMESSEN STATT GELESEN (R8): das Markup zeichnet der echte Renderer, die Blaetter
// gelten in der Reihenfolge der App (test/drawn-app.js), und gefragt wird, was am
// Element gilt. Nachgestellt ist nur die Seitenhuelle um das Gezeichnete.
// --------------------------------------------------------
const calendarApp = appCss('calendar.css');
/** Desktop und Telefon; ein Container ist so breit wie das Fenster, solange ein Fall nichts anderes sagt. */
const WIDE = within(calendarApp, DESKTOP);
const NARROW = within(calendarApp, PHONE);
/** Dasselbe Fenster, anders breit. @param {any} base @param {number} width */
const atWidth = (base, width) => within(calendarApp, at(base, { width }));
/** Desktop, Tablet, Telefon, je mit der Fassung des Monats, die dort gezeichnet wird. @type {[any, boolean][]} */
const BY_WIDTH = [[WIDE, false], [atWidth(WIDE, 800), false], [NARROW, true]];

/** `:nth-child(3)`, `(7n)`, `(2n + 1)` am gezeichneten Baum. @param {any} el @param {string} arg */
function isNthChild(el, arg) {
  const place = el.parentElement.children.indexOf(el) + 1;
  const m = /^(?:(\d*)n)?\s*\+?\s*(\d+)?$/.exec(arg.trim());
  assert(m, `:nth-child(${arg}) liest dieser Zustand nicht`);
  const [, step, offset] = /** @type {RegExpExecArray} */ (m);
  const rest = place - Number(offset ?? 0);
  return step === undefined ? rest === 0 : rest >= 0 && rest % Number(step || 1) === 0;
}
/** Wie `live()`, dazu `:nth-child()`. @param {Map<any, Set<string>>} [more] */
function drawnState(more) {
  const base = live(more);
  return Object.assign((/** @type {any} */ el, /** @type {string} */ name, /** @type {string} */ arg = '') => (
    name === 'nth-child' ? isNthChild(el, arg) : base(el, name, arg)), { snapshot: true });
}
const QUIET = drawnState();
/** Dieselben Blaetter in einem Browser ohne `:has()`: er verwirft jede Regel, deren Selektorliste es nennt. */
const withoutHas = freshCss('calendar.css');
for (const rule of withoutHas.rules) if (rule.selector.includes(':has(')) rule.decls = [];
const NO_HAS = { supports: (/** @type {string} */ condition) => !condition.includes(':has(') };
/** @param {any} el @param {string[]} names */
const inState = (el, ...names) => drawnState(new Map([[el, new Set(names)]]));

/** Was an einem Element gilt. @param {any} el @param {string} prop @param {any} [env] @param {{ state?: any, pseudo?: string }} [more] */
const styleOf = (el, prop, env = WIDE, more = {}) => calendarApp.value(el, prop, { env, state: QUIET, ...more });
/** Ein Ausdruck aus Tokens, wie er an diesem Element ausfaellt. @param {any} el @param {string} expr @param {any} [env] */
const meant = (el, expr, env = WIDE) => calendarApp.resolve(expr, el, { env, state: QUIET });
/** @param {any} actual @param {any} wanted @param {string} what */
const same = (actual, wanted, what) => assert(actual === wanted, `${what}: ${actual}, erwartet ${wanted}`);

/** Das Gezeichnete in der Huelle der Seite. @param {string} html @param {{ dir?: string, toolbar?: string }} [opts] */
const inPage = (html, { dir = 'ltr', toolbar = '' } = {}) => parseHtml(`<html dir="${dir}"><body><div class="app-shell"><main class="app-content">
  <div class="calendar-page app-page app-page--full" id="calendar-page">${toolbar}<div class="cal-frame"><div id="cal-body">${html}</div></div></div></main></div></body></html>`);

/** Der Tag, an dem in RICH alles steht, und seine Ansichten. */
const RICH_DAY = '2026-09-24';
/** @param {number} id @param {string} start @param {string} end @param {Record<string, unknown>} [extra] */
const richEvent = (id, start, end, extra = {}) => ({ id, title: `Termin ${id}`, all_day: end.length > 10 ? 0 : 1, assigned_users: [], start_datetime: start, end_datetime: end, ...extra });
const RICH = {
  cursor: RICH_DAY, today: RICH_DAY, weekStart: 1, layerHolidays: true, layerSchedule: true, scheduleDisplay: 'blocks',
  users: [{ id: 1, display_name: 'Linda Berg', color: '#0891b2' }],
  events: [
    richEvent(71, `${RICH_DAY}T09:00`, `${RICH_DAY}T10:30`, { icon: 'stethoscope', recurrence_rule: 'FREQ=WEEKLY', assigned_users: [{ id: 1, display_name: 'Linda Berg', color: '#0891b2' }] }),
    // Im Nachbarmonat, und ein Band, das hineinlaeuft (Mi 30.09. bis Fr 02.10.).
    richEvent(72, '2026-08-31T09:00', '2026-08-31T10:00'),
    richEvent(73, '2026-09-30', '2026-10-02'),
    // Ein Band ueber den Wochenwechsel (Fr 18. bis Di 22.).
    richEvent(74, '2026-09-18', '2026-09-22'),
    // Ein zeitgebundener ueber Tage: der Ganztags-Chip mit Uhrzeit.
    richEvent(75, `${RICH_DAY}T14:00`, '2026-09-26T11:00', { assigned_users: [{ id: 1, display_name: 'Linda Berg', color: '#0891b2' }] }),
  ],
  tasks: [{ id: 81, title: 'Aufgabe 81', priority: 'high', status: 'open', due_date: RICH_DAY, due_time: null }],
  holidays: [{ id: 91, name: 'Feiertag', type: 'public', start_date: RICH_DAY, end_date: RICH_DAY, color: '#7c3aed' }],
  scheduleEntries: [['08:00', '12:00'], ['08:00', '12:45']].map(([start_time, end_time], i) => ({
    user_id: null, date_key: RICH_DAY, source: 'pattern', pattern_day_id: i, shift_type_id: i, shift_type: { id: i, name: `Schicht ${i}`, short_code: null, start_time, end_time, color: '#3b82f6' },
  })),
};
/**
 * Eine Ansicht, vom echten Renderer in den Textstub geschrieben.
 * @param {(container: any) => void} render @param {Record<string, unknown>} [extra] @param {{ phone?: boolean }} [opts]
 */
function viewHtml(render, extra = {}, { phone = false } = {}) {
  let html = '';
  withMonthState({ ...RICH, ...extra }, () => {
    globalThis.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({ matchMedia: () => ({ matches: phone }) }));
    const container = fakeAgendaContainer();
    try {
      render(container);
    } catch (err) {
      // Der Telefon-Monat verdrahtet danach seine Tagesliste, die ein echtes Dokument braucht.
      if (!phone) throw err;
    }
    html = container.html;
  });
  assert(html.includes('class='), 'Reichweite: die Ansicht ist gezeichnet');
  return html;
}
/** @param {Record<string, unknown>} [extra] @param {{ phone?: boolean }} [opts] */
const monthHtml = (extra, opts) => viewHtml((c) => calendarHelpers.renderMonthView(c), extra, opts);
/** Der Monat in beiden Fassungen. @param {boolean} phone @param {Record<string, unknown>} [extra] */
const monthPage = (phone, extra) => inPage(monthHtml(extra, { phone }));
/** @param {Record<string, unknown>} [extra] */
const weekPage = (extra) => inPage(viewHtml((c) => calendarHelpers.renderWeekView(c), extra));
/** @param {Record<string, unknown>} [extra] */
const dayPage = (extra) => inPage(viewHtml((c) => calendarHelpers.renderDayView(c), extra));
/** Die Agenda haengt ihre Tage nach dem Zeichnen in die Liste; der Stub schreibt sie dahinter. @param {Record<string, unknown>} [extra] */
function agendaPage(extra) {
  const html = viewHtml((c) => renderAgendaWithDom(c), extra);
  const days = html.search(/<div class="agenda-day/);
  const port = 'id="agenda-view">';
  assert(days > html.indexOf(port) && html.includes(port), 'Reichweite: Liste und Tage sind gezeichnet');
  return inPage(html.slice(0, days).replace(port, () => port + html.slice(days)));
}
/** Der Kopf in seiner Huelle (index.ts). @param {string} [classes] @param {Parameters<typeof calendarHelpers.toolbarHtml>[0]} [opts] */
const toolbarPage = (classes = '', opts = {}) => inPage('', { toolbar:
  `<div class="page-toolbar page-toolbar--wrap page-toolbar--period page-toolbar--period-title page-toolbar--period-as-title cal-toolbar ${classes}" id="cal-toolbar">${calendarHelpers.toolbarHtml(opts)}</div>` });
/** Die Monatszelle eines Tages. @param {any} tree @param {string} date */
const dayCell = (tree, date) => elementOf(tree, `.month-day[data-date="${date}"]`);

test('Wochenraster: Kopf, Ganztagszeile und Stunden verwenden dieselbe Zeitspaltenbreite', () => {
  const src = calendarSource();
  const renderWeekView = src.slice(
    src.indexOf('function renderWeekView'),
    src.indexOf('function renderDayView'),
  );
  const gutterColumns = renderWeekView.match(
    /grid-template-columns:var\(--cal-gutter-width\) repeat\(\$\{colCount\},1fr\)/g,
  ) ?? [];
  const timeGutter = [...eachRule(calendarCss)]
    .find((rule) => rule.selector.trim() === '.week-view__times');

  assert(gutterColumns.length === 2,
    'Kopf und Ganztagszeile müssen --cal-gutter-width verwenden; die Stundenleiste darunter '
    + 'verwendet dasselbe Token und sonst laufen die Tagesgrenzen auseinander');
  assert(timeGutter && /width:\s*var\(--cal-gutter-width\)/.test(timeGutter.body),
    'die Stundenleiste muss ihre Breite aus --cal-gutter-width beziehen');
  assert(!renderWeekView.includes('grid-template-columns:var(--space-12)'),
    'die Wochenansicht darf nicht auf die alte 48px-Sprosse zurückfallen');
});

/* EINE SPUR IN DER RICHTIGEN BREITE IST NOCH KEINE FLUCHTLINIE.
 *
 * Die Prüfung darüber sichert die SPALTE. Was in ihr steht, hat sie nicht
 * gesehen: die Ganztags-Beschriftung stand auf --space-12 (48px) in der
 * 64px-Spur, ist endbündig und endete deshalb 16px vor den Stundenzahlen,
 * die genau darunter anfangen - der Versatz überlebte den Fix für die
 * Spalten. Beide Texte enden nur dann auf derselben Kante, wenn sie dieselbe
 * Breite UND denselben Innenabstand am Zeilenende (padding-inline-end) haben. */
test('Ganztags-Beschriftung endet auf derselben Kante wie die Stundenzahlen', () => {
  for (const env of [WIDE, NARROW]) {
    const page = weekPage();
    const label = elementOf(page, '.calendar-all-day-label');
    const slot = elementOf(page, '.week-view__time-slot');
    assert(px(styleOf(label, 'width', env)) > 0, 'die Beschriftung hat eine feste Breite');
    same(styleOf(label, 'width', env), styleOf(elementOf(page, '.week-view__times'), 'width', env),
      'die Ganztags-Beschriftung muss die volle Zeitspalte füllen, nicht --space-12');
    const pad = styleOf(slot, 'padding-inline-end', env);
    assert(pad, 'der Stundenschlitz hat einen Innenabstand am Zeilenende');
    same(styleOf(label, 'padding-inline-end', env), pad, `Innenabstand am Zeilenende bei ${env.viewport}px`);
  }
});

test('Tagesraster: die Now-Linie liegt UNTER den Terminen, der Punkt darüber', () => {
  const page = dayPage();
  const [line, dot, event] = ['.day-view__now-line', '.day-view__now-dot', '.day-event'].map((sel) => {
    const z = styleOf(elementOf(page, sel), 'z-index');
    assert(z !== null, `${sel} hat kein z-index - die Ebenenregel steht nirgends`);
    return Number(z);
  });
  assert(line < event, `Now-Linie (${line}) muss unter dem Termin (${event}) liegen, sonst streicht sie seinen Titel durch`);
  assert(dot > event,  `Now-Punkt (${dot}) muss über dem Termin (${event}) liegen, sonst ist „jetzt" verdeckt`);
});

test('Tagesraster: der Now-Punkt sitzt in der Stundenspalte, wo nie ein Termin steht', () => {
  for (const env of [WIDE, NARROW]) {
    const page = dayPage();
    const dot = elementOf(page, '.day-view__now-dot');
    const column = px(styleOf(elementOf(page, '.day-view__times'), 'width', env));
    const middle = px(styleOf(dot, 'inset-inline-start', env)) + px(styleOf(dot, 'width', env)) / 2;
    same(middle, column, `der Punkt sitzt mittig auf dem Rand der Stundenspalte (${env.viewport}px) - sonst wandert er beim nächsten `
      + 'Spaltenmass in die Terminspalte, und die halbe Ebenenregel ist wieder hin');
  }
});

test('Tagesraster: die Dichte kommt aus EINEM Token, nicht aus einer zweiten Zahl', () => {
  const dayView = [...eachRule(calendarCss)].find((r) => r.selector.trim() === '.day-view');
  assert(dayView, '.day-view fehlt');
  assert(/--cal-hour-height:\s*var\(--cal-hour-height-day\)/.test(/** @type {NonNullable<typeof dayView>} */ (dayView).body),
    '.day-view muss --cal-hour-height auf die Tages-Sprosse umbiegen; sonst rechnet hourOffset() '
    + 'gegen die Wochenhöhe und Termine, Stundenlinien und Now-Linie laufen auseinander');
  // OHNE KOMMENTARE. Der Guard fand beim ersten Lauf seinen eigenen Anlass:
  // der Kommentar über hourOffset() ZITIERT `HOUR_HEIGHT = 56`, um zu erklären,
  // warum es die Konstante nicht mehr gibt. Ein Guard, der Prosa liest, meldet
  // die Beschreibung eines Fehlers als den Fehler - dieselbe Falle, wegen der
  // eachRule() die Kommentare strippt.
  const src = calendarSource()
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert(!/\bHOUR_HEIGHT\s*=\s*\d/.test(src),
    'calendar.js darf die Stundenhöhe nicht als Zahl führen - sie steht in tokens.css');
});

/* ---------------------------------------------------------------------------
 * Vorbelegtes Datum eines neuen Termins ohne angeklickten Tag (#737)
 *
 * Anlassfall: In der Tagesansicht drei Tage vorblättern, „+" drücken - der
 * Termin lag auf heute, nicht auf dem Tag auf dem Schirm. Dieselbe Überraschung
 * gab es in Woche, Monat und Agenda, nur weiter entfernt.
 *
 * Regel: Heute gewinnt, solange die Ansicht heute zeigt; sonst der erste Tag des
 * sichtbaren Zeitraums. Die Fälle „heute sichtbar" stehen mit im Test, sonst
 * bewiese er nur die halbe Regel und ein `return from` käme grün durch.
 * ------------------------------------------------------------------------- */
const newEventDate = calendarHelpers.newEventDefaultDate;
const TODAY = '2026-08-14';                                   // Freitag

test('Tagesansicht: das „+" nimmt den angezeigten Tag, nicht heute', () => {
  assert(newEventDate('day', '2026-09-20', TODAY) === '2026-09-20',
    'ein vorgeblätterter Tag muss der Vorschlag sein');
  assert(newEventDate('day', TODAY, TODAY) === TODAY,
    'auf heute stehend bleibt es heute');
});

test('Monatsansicht: der erste des angezeigten Monats, aber heute wenn heute drin liegt', () => {
  assert(newEventDate('month', '2026-09-20', TODAY) === '2026-09-01',
    'im September muss der 1. September herauskommen');
  assert(newEventDate('month', '2026-08-30', TODAY) === TODAY,
    'im laufenden Monat bleibt heute der Vorschlag - der Nutzer sieht ihn ja');
  assert(newEventDate('month', '2026-02-20', TODAY) === '2026-02-01',
    'auch rückwärts der Monatserste, nicht das Rasterende');
});

test('Monatsansicht: der Vorschlag ist der Monatserste, nicht der Rasteranfang', () => {
  // getRangeForView() liefert für den Monat das 42-Tage-Raster und beginnt im
  // Vormonat. Wer diesen Vorschlag daraus ableitet, legt Termine aus der
  // September-Ansicht heraus im August an. September 2026 beginnt an einem
  // Dienstag, das Raster also am 31.08.
  assert(newEventDate('month', '2026-09-20', TODAY) !== '2026-08-31',
    'der Rasteranfang des Vormonats darf nie der Vorschlag sein');
});

test('Wochenansicht: der Wochenstart des angezeigten Zeitraums, im gewählten Wochenstart', () => {
  assert(newEventDate('week', '2026-09-16', TODAY, 1) === '2026-09-14',
    'Wochenstart Montag: Mittwoch 16.09. gehört zur Woche ab Montag 14.09.');
  assert(newEventDate('week', '2026-09-16', TODAY, 0) === '2026-09-13',
    'Wochenstart Sonntag: dieselbe Woche beginnt am 13.09.');
  assert(newEventDate('week', '2026-08-12', TODAY, 1) === TODAY,
    'liegt heute in der angezeigten Woche, gewinnt heute');
});

// Codex-Review PR #2053, zweite Runde (P2): am Telefon zeigt die Woche nur
// die drei Tage ab dem Cursor. Stand der Cursor auf morgen, lag heute in
// derselben 7-Tage-Woche, aber nicht mehr auf dem Schirm - der Vorschlag war
// trotzdem heute.
test('Wochenansicht am Telefon: der Vorschlag bleibt im 3-Tage-Fenster', () => {
  assert(newEventDate('week', '2026-08-15', TODAY, 1) === TODAY,
    'Reichweite: am Desktop liegt heute in derselben Woche und gewinnt');
  assert(newEventDate('week', '2026-08-15', TODAY, 1, { mobile: true }) === '2026-08-15',
    'am Telefon steht heute nicht im Fenster 15.-17.08., also der erste sichtbare Tag');
  assert(newEventDate('week', TODAY, TODAY, 1, { mobile: true }) === TODAY,
    'steht heute im Fenster, gewinnt heute');
  assert(newEventDate('week', '2026-08-13', TODAY, 1, { mobile: true }) === TODAY,
    'auch als zweiter Tag des Fensters');
  const src = calendarSource();
  const body = src.slice(src.indexOf('function newEventDate()'), src.indexOf('function isMonthSplit()'));
  assert(/newEventDefaultDate\([^)]*\{ mobile: isMonthSplit\(\) \}\)/.test(body),
    'der Aufrufer reicht die Telefonbreite durch');
});

test('Agenda: der Listenanfang, sobald heute außerhalb der 30 Tage liegt', () => {
  assert(newEventDate('agenda', '2026-10-01', TODAY) === '2026-10-01',
    'vorgeblätterte Agenda schlägt ihren eigenen Anfang vor');
  assert(newEventDate('agenda', '2026-08-01', TODAY) === TODAY,
    'heute liegt im 30-Tage-Fenster ab 01.08. und gewinnt');
});

test('ohne Cursor bleibt es bei heute', () => {
  assert(newEventDate('month', null, TODAY) === TODAY, 'null-Cursor fällt auf heute zurück');
  assert(newEventDate('day', '', TODAY) === TODAY, 'leerer Cursor fällt auf heute zurück');
});

test('jedes „+" ohne angeklickten Tag reicht ein Datum durch', () => {
  const src = calendarSource()
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  // Regel über ALLE create-Aufrufe, nicht über eine Liste bekannter Zeilen: sonst
  // deckt der Guard N Fundstellen ab statt der Regel, und ein neuer Knopf fiele
  // still durch.
  const creates = src.match(/openEventModal\(\{\s*mode:\s*'create'[^)]*\)/g) || [];
  assert(creates.length >= 4, `zu wenige create-Aufrufe gefunden (${creates.length}) - Regex greift nicht mehr`);
  // Der einzige Weg ohne Datum war der Knopf im Leerzustand der Suche; seit R23
  // zeigt die leere Suche den geteilten Baustein ohne zweiten Anlegeknopf.
  const withoutDate = creates.filter((call) => !/\bdate:/.test(call));
  assert(withoutDate.length === 0,
    `jedes „+" oeffnet mit Datum, gefunden ohne: ${withoutDate.length} - ${withoutDate.join(' | ')}`);
});

// --------------------------------------------------------
// Wochenend-Tönung im Monatsraster (#780)
// --------------------------------------------------------

/**
 * Baut dieselben 42 Rasterzellen wie renderMonthView für einen gegebenen
 * Wochenstart und liefert je Zelle {date, weekday, tinted, column}.
 * `tinted` kommt aus dem echten Klassen-Bauer der Seite, nicht aus einer
 * Testkopie seiner Regel.
 */
function monthGrid(year, month, weekStart) {
  const firstOfMonth = new Date(year, month, 1);
  const startOffset  = (firstOfMonth.getDay() - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => {
    const dt = new Date(year, month, 1 - startOffset + i);
    const y  = dt.getFullYear();
    const m  = String(dt.getMonth() + 1).padStart(2, '0');
    const d  = String(dt.getDate()).padStart(2, '0');
    const date = `${y}-${m}-${d}`;
    return {
      date,
      weekday: dt.getDay(),
      column:  (i % 7) + 1,          // 1..7, wie :nth-child im 7-Spalten-Raster
      tinted:  calendarHelpers.monthDayClasses(date, dt.getMonth() === month, '')
        .split(' ').includes('month-day--weekend'),
    };
  });
}

// Der Anlassfall des Bugreports: Wochenstart Sonntag. Geprüft wird für ALLE drei
// Wochenstarts, dass genau Sa/So getönt sind - und mit der Gegenprobe, dass die
// frühere Spaltenregel (:nth-child(7n) / 7n-1 = letzte zwei Spalten) bei nicht-
// montäglichem Start eben NICHT dasselbe ergibt. Ohne die Gegenprobe wäre der
// Guard auch über dem alten, kaputten Stand grün gewesen.
for (const [label, weekStart] of [['Montag', 1], ['Sonntag', 0], ['Samstag', 6]]) {
  test(`Monatsraster: bei Wochenstart ${label} sind genau Sa/So getönt`, () => {
    for (const { year, month } of [{ year: 2026, month: 7 }, { year: 2026, month: 1 }, { year: 2027, month: 0 }]) {
      for (const cell of monthGrid(year, month, weekStart)) {
        const isWeekend = cell.weekday === 0 || cell.weekday === 6;
        assert(cell.tinted === isWeekend,
          `${cell.date} (getDay ${cell.weekday}, Spalte ${cell.column}, Wochenstart ${label}): `
          + `getönt=${cell.tinted}, erwartet=${isWeekend}`);
      }
    }
  });
}

test('Monatsraster: die Tönung folgt dem Wochentag, nicht der Spaltenposition', () => {
  // Gegenprobe gegen den alten Stand: die letzten beiden Spalten (7n-1, 7n).
  const positional = (cell) => cell.column === 6 || cell.column === 7;
  const sunday = monthGrid(2026, 7, 0);
  assert(sunday.some((cell) => cell.tinted !== positional(cell)),
    'bei Sonntag-Start müssen sich Wochentags- und Spaltenregel unterscheiden - '
    + 'sonst prüft dieser Guard nichts');
  const monday = monthGrid(2026, 7, 1);
  assert(monday.every((cell) => cell.tinted === positional(cell)),
    'bei Montag-Start dürfen beide Regeln dasselbe ergeben (Regression der Standardansicht)');
});

// R24, Critique G1-Kalender-P3-1: der Nachbarmonat trug `--color-bg` und war
// hell kaum vom Wochenende zu unterscheiden (Nachbar-Sonntag heller als jedes
// Wochenende), dunkel umgekehrt. Jetzt steht er auf der Flaeche seines
// Wochentags; „nicht dieser Monat" sagen Ziffer und Bar.
test('R24 G1-Kalender-P3-1: der Nachbarmonat dimmt ueber Ziffer und Bar, die Flaeche folgt dem Wochentag', () => {
  for (const [env, phone] of BY_WIDTH) {
    const page = monthPage(phone);
    // Mo 31.08. und So 04.10. liegen draussen, Mo 07.09. und So 06.09. im Monat.
    const ground = (/** @type {string} */ date) => styleOf(dayCell(page, date), 'background-color', env);
    assert(dayCell(page, '2026-08-31').classes.has('month-day--outside') && dayCell(page, '2026-10-04').classes.has('month-day--outside'),
      'Vorbedingung: beide Tage gehoeren dem Nachbarmonat');
    same(ground('2026-08-31'), ground('2026-09-07'), 'keine eigene Flaeche fuer den Nachbarmonat');
    same(ground('2026-10-04'), ground('2026-09-06'), 'das Wochenende gilt auch im Nachbarmonat');
    assert(ground('2026-10-04') !== ground('2026-08-31'), 'und hebt sich dort vom Werktag ab');
    const number = elementOf(dayCell(page, '2026-08-31'), '.month-day__number');
    same(styleOf(number, 'color', env), meant(number, 'var(--color-text-tertiary)', env), 'die Ziffer ist tertiaer');
    const own = elementOf(dayCell(page, '2026-09-07'), '.month-day__number');
    assert(styleOf(own, 'color', env) !== styleOf(number, 'color', env), 'die Ziffer im Monat ist es nicht');
  }
});

// R24, Critique G1-Kalender-P3-2: mobil sass ein dunkler Auswahlring um die
// Akzentscheibe von heute und las sich wie ein Fokusring. Auswahl = Toenung
// der Zelle, heute = Scheibe.
test('R24 G1-Kalender-P3-2: die Auswahl im Telefon-Monat toent die Zelle, die Ziffer traegt keinen Ring', () => {
  // Gewaehlt ist einmal heute, einmal ein anderer Tag.
  for (const cursor of [RICH_DAY, '2026-09-15']) {
    const page = monthPage(true, { cursor });
    const cell = elementOf(page, '.month-day--selected');
    assert(cell.attrs.get('data-date') === cursor && cell.classes.has('month-day--today') === (cursor === RICH_DAY), `gewaehlt ist ${cursor}`);
    const other = dayCell(page, '2026-09-08');
    const tone = meant(cell, 'color-mix(in srgb, var(--module-accent) var(--tint-state), transparent)', NARROW);
    same(styleOf(cell, 'background-image', NARROW)?.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')'), `linear-gradient(${tone}, ${tone})`, 'die Zelle traegt die Zustandssprosse im Modulton ueber ihrer Flaeche');
    assert(!styleOf(other, 'background-image', NARROW)?.includes(tone), 'nur die gewaehlte Zelle ist getoent');
    for (const [el, plain] of [[cell, other], [cell, other].map((day) => elementOf(day, '.month-day__number'))]) {
      for (const prop of ['outline', 'outline-width', 'box-shadow', 'border-width']) {
        same(styleOf(el, prop, NARROW), styleOf(plain, prop, NARROW), `kein Ring an der gewaehlten Ziffer (${cursor}, ${prop})`);
      }
    }
  }
});

test('Monatsraster: das CSS hängt die Tönung an die Klasse, nicht an nth-child', () => {
  // Gemessen an jeder Zelle, bei jedem Wochenstart und in beiden Fassungen: die
  // Spalte sagt nur bei Wochenstart Montag den Wochentag (#780).
  for (const weekStart of [1, 0, 6]) {
    for (const [env, phone] of BY_WIDTH) {
      const cells = select(monthPage(phone, { weekStart, view: 'month' }), '.month-day');
      assert(cells.length >= 28, `der Monat ist gezeichnet: ${cells.length} Zellen`);
      const grounds = { true: new Set(), false: new Set() };
      for (const cell of cells) {
        const date = cell.attrs.get('data-date');
        const day = new Date(`${date}T00:00:00`).getDay();
        grounds[`${day === 0 || day === 6}`].add(styleOf(cell, 'background-color', env));
      }
      assert(grounds.true.size === 1 && grounds.false.size === 1 && [...grounds.true][0] !== [...grounds.false][0],
        `Wochenstart ${weekStart}, ${env.viewport}px: Sa/So ${[...grounds.true]}, sonst ${[...grounds.false]}`);
    }
  }
});

// --------------------------------------------------------
// Geburtstags-Ebene (#778)
//
// Geburtstage kommen aus den Kontakten und fuellen bei einem grossen Adressbuch
// den Kalender mit Terminen, die niemand als Termin geplant hat. Sie einzeln zu
// loeschen half nicht - der naechste Abgleich legt sie wieder an ("keeps coming
// back"). Sie sind deshalb eine Ebene wie die Feiertage.
// --------------------------------------------------------

test('Die Geburtstags-Ebene blendet genau die Geburtstage aus', () => {
  const geburtstag = { id: 1, title: 'Anna', birthday_name: 'Anna' };
  const termin     = { id: 2, title: 'Zahnarzt' };

  assert(calendarHelpers.isVisibleLayer(/** @type {CalendarEvent} */ (/** @type {unknown} */ (geburtstag)), false) === false, 'ausgeschaltet verschwindet der Geburtstag');
  assert(calendarHelpers.isVisibleLayer(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 3, title: 'Anna, Feier', birthday_person_ids: [] })), false) === false,
    'and so does an occurrence of it that a sync imported (#4030)');
  assert(calendarHelpers.isVisibleLayer(/** @type {CalendarEvent} */ (/** @type {unknown} */ (geburtstag)), true)  === true,  'eingeschaltet ist er da');
  assert(calendarHelpers.isVisibleLayer(/** @type {CalendarEvent} */ (/** @type {unknown} */ (termin)), false) === true,
    'ein gewoehnlicher Termin darf von der Ebene nie betroffen sein - sonst raeumt der Schalter den Kalender leer');
  assert(calendarHelpers.isVisibleLayer(/** @type {CalendarEvent} */ (/** @type {unknown} */ (termin)), true) === true);
});

test('Der Marker ist birthday_name, nicht der Titel', () => {
  // Ein Termin, der zufaellig "Geburtstag" heisst, gehoert dem Nutzer und bleibt.
  const eigener = { id: 3, title: 'Geburtstagsfeier planen' };
  assert(calendarHelpers.isVisibleLayer(/** @type {CalendarEvent} */ (/** @type {unknown} */ (eigener)), false) === true);
});

// --------------------------------------------------------
// Farbhierarchie (#815)
// --------------------------------------------------------

test('die eigene Terminfarbe schlaegt die Farbe der zugewiesenen Person', () => {
  // Der belegte Fall aus #815: ein CalDAV-Termin bringt seine RFC-7986-`COLOR`
  // mit, wird jemandem zugewiesen - und war bis v2.35.0 unsichtbar, weil die
  // Personenfarbe alles schlug. Die Sync war nie das Problem.
  const { resolveEventColor } = calendarHelpers;
  const assignee = [{ id: 1, color: '#FF0000' }];

  assert(resolveEventColor({ color: '#00FF00', assigned_users: assignee, cal_color: '#0000FF' }) === '#00FF00',
    'die ausdrueckliche Terminfarbe muss die Zuweisung schlagen');
  // Gegenprobe: OHNE eigene Farbe gewinnt die Person weiter - gegen die
  // Kalenderfarbe, die jeder Termin des Kalenders traegt und die deshalb nichts
  // ueber diesen einen aussagt. Ohne diese Haelfte waere der Test auch dann
  // gruen, wenn die Zuweisung gar nicht mehr faerbte.
  //
  // DIESE HAELFTE WAR BIS v2.48.0 BLIND, und das ist der Grund, warum sie hier
  // so ausfuehrlich steht. `calendar_events.color` war NOT NULL und lehnte auch
  // den Leerstring ab - ein Termin AUS DER DATENBANK konnte die beiden unteren
  // Zweige nie erreichen, der Test war also gruen ueber totem Code und sagte
  // nichts darueber, was ein Nutzer zu sehen bekommt (#856).
  //
  // Seit Migration 166 darf die Spalte NULL sein, und erst damit traegt diese
  // Haelfte eine Zusicherung. Dass ein NULL auch wirklich aus der Route und aus
  // dem Sync herauskommt, kann dieser Frontend-Test aber nicht zeigen - das
  // pruefen `test:calendar-routes` (Route) und `test:calendar-inherited-color`
  // (Migration + Importpfade). Ohne die beiden waere er wieder blind.
  assert(resolveEventColor({ assigned_users: assignee, cal_color: '#0000FF' }) === '#FF0000',
    'ohne eigene Farbe muss die Zuweisung faerben');
  assert(resolveEventColor({ cal_color: '#0000FF' }) === '#0000FF',
    'ohne Zuweisung bleibt die Kalenderfarbe');
  assert(resolveEventColor({}) === '#8E8E93',
    'ohne alles bleibt das neutrale Grau');
});

test('die geerbte Farbe gehoert der PRIMAEREN Zuweisung, nicht der ersten Zeile', () => {
  // `assigned_users` kommt aus einem `json_group_array` OHNE `ORDER BY`: seine
  // Reihenfolge ist die der `event_assignments`-Zeilen, nicht die des Formulars.
  // Die primaere Zuweisung steht ausdruecklich in `assigned_to`. Ohne die
  // Unterscheidung traegt ein Termin mit mehreren Zugewiesenen die Farbe eines
  // ANDEREN Mitglieds - und kann sie beim Neuladen wechseln, ohne dass jemand
  // etwas geaendert hat. Solange die Spalte NOT NULL war, war der Zweig tot und
  // der Fehler unsichtbar (#891).
  const { resolveEventColor } = calendarHelpers;
  const ev = {
    color: null,
    assigned_to: 7,
    assigned_users: [{ id: 3, color: '#3CA368' }, { id: 7, color: '#CE5053' }],
  };
  assert(resolveEventColor(ev) === '#CE5053',
    'die Farbe muss der in assigned_to genannten Person gehoeren');

  // Gegenprobe: die naive Fassung greift daneben - ohne diese Zeile waere der
  // Test auch dann gruen, wenn beide Personen dieselbe Farbe traegen.
  assert(ev.assigned_users[0].color === '#3CA368',
    'die erste Zeile traegt eine ANDERE Farbe - sonst prueft der Test nichts');

  // Faellt assigned_to aus (Altbestand, geloeschtes Mitglied), bleibt die erste
  // Zeile die beste verfuegbare Auskunft.
  assert(resolveEventColor({ color: null, assigned_to: null, assigned_users: [{ id: 3, color: '#3CA368' }] }) === '#3CA368',
    'ohne assigned_to gilt die erste Zeile');
  assert(resolveEventColor({ color: null, assigned_to: 99, assigned_users: [{ id: 3, color: '#3CA368' }] }) === '#3CA368',
    'zeigt assigned_to auf niemanden in der Liste, ebenso');
});

test('eine Zuweisung ohne eigene Farbe faellt nicht auf die Kalenderfarbe durch', () => {
  // Ein Mitglied ohne gesetzte Avatar-Farbe bekommt das neutrale Grau, nicht die
  // Kalenderfarbe: sonst saehe ein zugewiesener Termin aus wie ein nicht
  // zugewiesener, und die Zuweisung waere unsichtbar statt nur farblos.
  assert(calendarHelpers.resolveEventColor({ assigned_users: [{ id: 1 }], cal_color: '#0000FF' }) === '#8E8E93',
    'ein Mitglied ohne Farbe darf nicht auf die Kalenderfarbe durchfallen');
});

// --------------------------------------------------------
// Der Farbwaehler zeigt, was gilt (#856)
// --------------------------------------------------------

test('der Farbwaehler zeigt eine Farbe, die nicht aus seiner Palette stammt', () => {
  // #856: Die Avatar-Palette (iOS-Systemfarben) und EVENT_COLORS (OKLCH) teilen
  // KEINEN einzigen Wert - das ist der Kern des Bugs, also wird es hier zuerst
  // festgehalten. Traegt ein Termin eine Avatar-Farbe, eine RFC-7986-Farbe vom
  // CalDAV-Server oder das alte '#007AFF', stand der Waehler leer da; der
  // Speicherpfad schrieb daraufhin die erste Palettenfarbe darueber.
  const { pickerColors, EVENT_COLORS } = calendarHelpers;
  const AVATAR_COLORS = ['#007AFF', '#34C759', '#FF9500', '#FF3B30', '#AF52DE', '#FF2D55'];
  const shared = AVATAR_COLORS.filter((a) => EVENT_COLORS.some((e) => e.toLowerCase() === a.toLowerCase()));
  assert(shared.length === 0,
    'die beiden Paletten duerfen sich nicht ueberschneiden - sonst prueft dieser Test nichts');

  const own = pickerColors({ color: '#34C759' });
  assert(own.length === EVENT_COLORS.length + 1, 'die fremde Farbe kommt als zusaetzlicher Swatch dazu');
  assert(own[0] === '#34C759', 'und steht vorn, damit sie den aktiven Swatch bekommt');

  assert(pickerColors({ color: EVENT_COLORS[3] }).length === EVENT_COLORS.length,
    'eine Farbe AUS der Palette bekommt keinen zweiten Swatch');
  assert(pickerColors({ color: EVENT_COLORS[3].toLowerCase() }).length === EVENT_COLORS.length,
    'auch dann nicht, wenn der Server sie klein schreibt - CalDAV tut das');
  assert(pickerColors(null).length === EVENT_COLORS.length,
    'ein neuer Termin zeigt genau die Palette');
  assert(pickerColors({ color: null }).length === EVENT_COLORS.length,
    'ohne Farbe ebenso');
});

test('der Farbwaehler nimmt nur an, was wie eine Farbe aussieht', () => {
  // Der Wert landet in einem style-Attribut. esc() verhindert das Ausbrechen,
  // nicht aber eine zweite CSS-Deklaration dahinter - und die Sync-Dienste
  // schreiben direkt in die Tabelle, an COLOR_RE aus api/formats.ts vorbei.
  const { pickerColors, EVENT_COLORS } = calendarHelpers;
  for (const bad of ['red; background-image:url(x)', 'rgb(1,2,3)', '#FFF', '#12345', '#GGGGGG', '', 'javascript:x']) {
    assert(pickerColors({ color: bad }).length === EVENT_COLORS.length,
      `'${bad}' darf keinen Swatch bekommen`);
  }
  assert(pickerColors({ color: '#abc123' })[0] === '#abc123',
    'ein gueltiger Hex in Kleinschreibung dagegen schon');
});

test('ein Speichern, das die Farbe nicht anfasst, veraendert sie nicht', () => {
  // Die Invariante, um die es in #856 geht. Sie steht hier bewusst NEBEN der
  // alten Formel: die zeigt, dass der Test etwas misst, und nicht bloss die
  // Implementierung nachspricht, die gerade danebensteht.
  const { colorToSave, EVENT_COLORS } = calendarHelpers;
  const alteFormel = (aktiv) => aktiv || EVENT_COLORS[0];

  // Ein Termin mit der Avatar-Farbe einer Person. Kein Swatch der Palette passt,
  // also ist beim Oeffnen keiner aktiv - und der Nutzer fasst die Farbe nicht an.
  const termin = { color: '#34C759' };
  assert(colorToSave(undefined, termin) === '#34C759',
    'die Farbe des Termins bleibt stehen');
  assert(alteFormel(undefined) === EVENT_COLORS[0],
    'die alte Formel schrieb hier die erste Palettenfarbe darueber - das war der Bug');

  // Wer eine Farbe waehlt, bekommt sie auch.
  assert(colorToSave('#8156C0', termin) === '#8156C0',
    'ein aktiver Swatch schlaegt die bisherige Farbe');
});

test('ein neuer Termin faengt OHNE eigene Farbe an, damit die Zuweisung faerben kann', () => {
  // Die Verhaltensaenderung aus #891, und die zweite Haelfte desselben Bugs wie
  // oben: #856 hat verhindert, dass BEARBEITEN eine Farbe umschreibt. Beim
  // ANLEGEN schrieb dieselbe Formel den Palettenersten weiterhin fest, und weil
  // er von einer bewussten Wahl nicht zu unterscheiden war, hat er die Farbe der
  // zugewiesenen Person auf Dauer verdraengt - fuer JEDEN neuen Termin.
  const { colorToSave, EVENT_COLORS } = calendarHelpers;
  const alteFormel = (aktiv, ev) => aktiv || ev?.color || EVENT_COLORS[0];

  assert(colorToSave(undefined, null) === null,
    'ohne Termin und ohne Auswahl wird KEINE Farbe geschrieben');
  assert(alteFormel(undefined, null) === EVENT_COLORS[0],
    'die alte Formel legte hier den Palettenersten fest - genau der verdraengte die Person');
  assert(colorToSave(undefined, { color: null }) === null,
    'ein Termin ohne Farbe behaelt keine');
});

test('der Erben-Swatch ist eine ausdrueckliche Wahl, kein fehlender Wert', () => {
  // Der Kern der Umsetzung von #891: das Speichern muss "der Nutzer hat
  // ausdruecklich KEINE eigene Farbe gewaehlt" von "der Nutzer hat die Farbe gar
  // nicht angefasst" unterscheiden koennen. Beide sind falsy - haetten sie
  // denselben Wert, wuerde das Abwaehlen einer Farbe entweder verschluckt (bei
  // COALESCE im Backend) oder es wuerde jedes Speichern die Farbe loeschen.
  const { colorToSave } = calendarHelpers;
  const termin = { color: '#8156C0' };

  assert(colorToSave('', termin) === null,
    'der Erben-Swatch loescht die eigene Farbe des Termins');
  assert(colorToSave(undefined, termin) === '#8156C0',
    'kein aktiver Swatch laesst sie dagegen stehen - derselbe falsy-Wert, andere Bedeutung');
  assert(colorToSave('', termin) !== colorToSave(undefined, termin),
    'die beiden Faelle duerfen nie dasselbe Ergebnis liefern');
});

test('sameColor vergleicht Hex-Werte ohne Ruecksicht auf Schreibweise', () => {
  const { sameColor } = calendarHelpers;
  assert(sameColor('#587DCE', '#587dce') === true, 'derselbe Wert, andere Schreibweise');
  assert(sameColor('#587DCE', '#3CA368') === false, 'verschiedene Werte bleiben verschieden');
  assert(sameColor(null, '#587DCE') === false, 'null ist keine Farbe');
  assert(sameColor(undefined, undefined) === false, 'undefined auch nicht');
});

// Additiv zu Muster/Override, nie ein Ersatz (server/routes/schedule-extras.js)
// - die Ueberlagerung rendert schon ein Chip je Eintrag (kein Dedup-Risiko,
// siehe die Untersuchung dazu), aber ohne diese Kennzeichnung waere Bereitschaft
// neben einer regulaeren Schicht optisch nicht von einem zweiten Haupttermin
// zu unterscheiden.
test('ein Extra-Eintrag traegt eine eigene Kennzeichnung im Kalender-Chip und in seinem Titel, ein primaerer Eintrag nicht', () => {
  const { renderScheduleChip, scheduleEntryTitle } = calendarHelpers;
  const type = { name: 'Fruehschicht', short_code: 'F', color: '#6C3AED', start_time: '06:00', end_time: '14:00' };
  const primary = { user_id: 1, source: 'override', shift_type: type };
  const extra = { user_id: 1, source: 'extra', shift_type: type };

  assert(!renderScheduleChip(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (primary))).includes('schedule-entry__extra-badge'), 'ein primaerer Eintrag bekommt kein Extra-Abzeichen');
  assert(renderScheduleChip(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (extra))).includes('schedule-entry__extra-badge'), 'ein Extra bekommt sein Abzeichen im Chip');
  assert(!scheduleEntryTitle(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (primary))).includes('extraBadgeLabel'), 'der Titel eines primaeren Eintrags nennt das Extra-Etikett nicht');
  assert(scheduleEntryTitle(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (extra))).includes('extraBadgeLabel'), 'der Titel eines Extras nennt es beim Namen, auch ohne sichtbares Abzeichen (Tooltip fuer die enge Monatszelle)');
});

// --------------------------------------------------------
// nextOccurrence: MONTHLY ueber kurze Monate
//
// Die Klemmung stand hinter dem Monatswechsel statt davor, und ein 31. Februar
// rollt in JavaScript still auf den 3. Maerz. Damit griff die Korrektur nie:
// der kurze Monat fiel nicht auf seinen letzten Tag, er fiel ganz aus.
//
// Geprueft wird deshalb die REGEL, nicht die Datumsliste: eine monatliche Serie
// besucht jeden Monat genau einmal. Eine Liste erwarteter Daten waere beim
// naechsten Randfall wieder nur eine Liste - die Regel bricht bei jedem
// ausgefallenen Monat, egal an welchem Tag er haengt.
// --------------------------------------------------------

/** Die naechsten n Vorkommen ab (ausschliesslich) `start`. */
function occurrences(start, rule, n, opts = undefined) {
  const out = [];
  let d = start;
  for (let i = 0; i < n; i++) {
    d = nextOccurrence(d, rule, opts);
    if (!d) break;
    out.push(d);
  }
  return out;
}

/** Fortlaufender Monatsindex - macht den Jahreswechsel zu einem Schritt wie jeder andere. */
function monthIndex(dateKey) {
  return Number(dateKey.slice(0, 4)) * 12 + Number(dateKey.slice(5, 7));
}

test('nextOccurrence: MONTHLY laesst keinen Monat aus, egal an welchem Tag die Serie haengt', () => {
  for (const day of ['28', '29', '30', '31']) {
    const start = `2026-01-${day}`;
    const list = occurrences(start, 'FREQ=MONTHLY', 12);
    assert(list.length === 12, `am ${day}.: zwoelf Vorkommen erwartet, bekommen ${list.length}`);
    // NICHT die Zahl der verschiedenen Monate zaehlen: ueber zwei Jahre hinweg
    // sind auch die Monate einer Serie, die jeden Februar ueberspringt, alle
    // verschieden. Die Regel ist der lueckenlose SCHRITT - jedes Vorkommen liegt
    // genau einen Kalendermonat nach dem vorigen.
    const steps = [start, ...list].map(monthIndex);
    for (let i = 1; i < steps.length; i++) {
      assert(steps[i] - steps[i - 1] === 1,
        `am ${day}.: Sprung von ${[start, ...list][i - 1]} nach ${[start, ...list][i]} ueberspringt einen Monat`);
    }
  }
});

test('nextOccurrence: MONTHLY klemmt auf den letzten Tag des kurzen Monats', () => {
  assert(nextOccurrence('2026-01-31', 'FREQ=MONTHLY') === '2026-02-28', '31. Januar → 28. Februar (2026 kein Schaltjahr)');
  assert(nextOccurrence('2024-01-31', 'FREQ=MONTHLY') === '2024-02-29', 'im Schaltjahr auf den 29.');
  assert(nextOccurrence('2026-03-31', 'FREQ=MONTHLY') === '2026-04-30', '31. Maerz → 30. April, wie der Kommentar es immer versprochen hat');
});

test('nextOccurrence: MONTHLY haelt seinen Takt auch ueber kurze Monate', () => {
  // Der uebersprungene Monat verschob vorher den Rhythmus: vom 31. Juli ging es
  // drei Monate weiter statt zwei.
  const rule = 'FREQ=MONTHLY;INTERVAL=2';
  const list = occurrences('2026-01-31', rule, 5);
  const months = list.map((d) => Number(d.slice(5, 7)));
  assert(months.join(',') === '3,5,7,9,11', `Zweimonatstakt erwartet 3,5,7,9,11 - bekommen ${months.join(',')}`);
});

test('nextOccurrence: MONTHLY rechnet ueber den Jahreswechsel', () => {
  assert(nextOccurrence('2026-12-31', 'FREQ=MONTHLY') === '2027-01-31', 'Dezember → Januar des Folgejahres');
  assert(nextOccurrence('2026-11-30', 'FREQ=MONTHLY;INTERVAL=3') === '2027-02-28', 'drei Monate weiter, geklemmt');
});

// --------------------------------------------------------
// BYMONTHDAY=-1 und der Anker (#960, #978)
//
// Beide Faelle haben dieselbe Ursache: der gemeinte Tag wurde aus dem VORIGEN
// Vorkommen abgeleitet, und weil ein kurzer Monat ihn klemmt, war er danach ein
// anderer. Zwei Wege heraus - die Regel traegt ihn, oder der Aufrufer.
// --------------------------------------------------------

test('nextOccurrence: BYMONTHDAY=-1 trifft in jedem Monat dessen letzten Tag', () => {
  const rule = 'FREQ=MONTHLY;BYMONTHDAY=-1';
  const list = occurrences('2026-01-31', rule, 12);
  assert(list.length === 12, `zwoelf Vorkommen erwartet, bekommen ${list.length}`);
  for (const d of list) {
    const [y, m, day] = d.split('-').map(Number);
    const letzter = new Date(Date.UTC(y, m, 0)).getUTCDate();
    assert(day === letzter, `${d} ist nicht der letzte Tag des Monats (${letzter}.)`);
  }
});

test('nextOccurrence: das naechste Vorkommen kann im SELBEN Monat liegen', () => {
  // Die Regel ist eine Aussage, kein Nebenprodukt des Startdatums: wer sie
  // setzt, meint den letzten Tag, auch wenn er am 15. angelegt hat.
  //
  // DIESER TEST HIELT DAS FALSCHE ERGEBNIS FEST. Er erwartete den 28. Februar
  // und beschrieb damit genau den Fehler: vom 15. Januar aus ist das naechste
  // Vorkommen der 31. Januar, nicht der Monatsletzte des Folgemonats. So fiel
  // der 31. Januar ganz aus, sobald DTSTART nicht selbst auf der Regel lag.
  assert(nextOccurrence('2026-01-15', 'FREQ=MONTHLY;BYMONTHDAY=-1') === '2026-01-31',
    'der Monatsletzte des BASISMONATS, solange er noch bevorsteht');
  assert(nextOccurrence('2026-01-31', 'FREQ=MONTHLY;BYMONTHDAY=-1') === '2026-02-28',
    'steht er schon hinter uns, kommt der naechste Monat');
  // Mit Intervall bleibt der Sprung erhalten, sobald der Basismonat erledigt ist.
  assert(nextOccurrence('2026-01-31', 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=-1') === '2026-04-30');
});

test('nextOccurrence: der Anker haelt den gemeinten Tag ueber kurze Monate hinweg', () => {
  // Ohne Anker schreibt die Klemmung sich fest - das ist der Rest, den der
  // Monatsfix in v2.60.0 stehen liess.
  const ohne = occurrences('2026-01-31', 'FREQ=MONTHLY', 6);
  const mit  = occurrences('2026-01-31', 'FREQ=MONTHLY', 6, /** @type {undefined} */ (/** @type {unknown} */ ({ anchor: '2026-01-31' })));
  // occurrences() liefert die Vorkommen NACH dem Start: [0] ist der Februar.
  assert(ohne[0] === '2026-02-28' && mit[0] === '2026-02-28',
    'der kurze Monat wird in beiden Faellen geklemmt, nicht uebersprungen');
  assert(ohne[1] === '2026-03-28', `ohne Anker bleibt die Klemmung: ${ohne[1]}`);
  assert(mit[1] === '2026-03-31', `mit Anker kehrt der 31. zurueck: ${mit[1]}`);
});

test('nextOccurrence: eine jaehrliche Serie am 29. Februar kehrt im Schaltjahr zurueck (#978)', () => {
  const mit = occurrences('2024-02-29', 'FREQ=YEARLY', 4, /** @type {undefined} */ (/** @type {unknown} */ ({ anchor: '2024-02-29' })));
  assert(mit[0] === '2025-02-28', 'im Nicht-Schaltjahr geklemmt');
  assert(mit[3] === '2028-02-29', `2028 ist ein Schaltjahr, bekommen ${mit[3]}`);

  // Ohne Anker bleibt es beim bisherigen Verhalten - Aufgabenserien kennen
  // ihren Ursprung nicht und duerfen sich davon nicht aendern.
  const ohne = occurrences('2024-02-29', 'FREQ=YEARLY', 4);
  assert(ohne[3] === '2028-02-28', `ohne Anker unveraendert, bekommen ${ohne[3]}`);
});

test('nextOccurrence: ein unlesbarer Anker aendert nichts', () => {
  const ohne = nextOccurrence('2026-01-31', 'FREQ=MONTHLY');
  assert(nextOccurrence('2026-01-31', 'FREQ=MONTHLY', { anchor: 'gestern' }) === ohne,
    'ein kaputter Anker faellt auf das bisherige Verhalten zurueck, statt NaN zu liefern');
});

// --------------------------------------------------------
// Was der Review zu #960 gefunden hat
// --------------------------------------------------------

test('nextOccurrence: gelesen wird NUR -1 bei MONTHLY, alles andere bleibt unbedient', () => {
  // DIE ERSTE FASSUNG LAS DEN GANZEN RFC-BEREICH, "weil Fremdkalender ihn
  // liefern" - und machte damit sieben Fehlerfaelle auf, die sie nicht bedienen
  // konnte. `BYMONTHDAY=31` muesste im Februar AUSFALLEN statt zu klemmen,
  // `1,15` meint zwei Tage im Monat, `FREQ=YEARLY;BYMONTHDAY=-1` meint zwoelf
  // Vorkommen im Jahr, und bei DAILY/WEEKLY filtert es Tage statt sie zu
  // setzen. Was diese Funktion nicht ausdruecken kann, nimmt sie nicht an: eine
  // ignorierte Angabe laesst die Serie auf ihrem DTSTART-Tag, eine falsch
  // gerechnete verschiebt jeden Termin.
  const ohneRegel = nextOccurrence('2026-01-15', 'FREQ=MONTHLY');
  for (const wert of ['-2', '-31', '15', '31', '1,15', '0']) {
    assert(nextOccurrence('2026-01-15', `FREQ=MONTHLY;BYMONTHDAY=${wert}`) === ohneRegel,
      `BYMONTHDAY=${wert} muss unbedient bleiben, nicht still gerechnet werden`);
  }
  // Und nur bei MONTHLY bedeutet die Angabe ueberhaupt etwas.
  assert(nextOccurrence('2026-01-15', 'FREQ=YEARLY;BYMONTHDAY=-1')
    === nextOccurrence('2026-01-15', 'FREQ=YEARLY'), 'jaehrlich meint etwas anderes');
  assert(nextOccurrence('2026-01-15', 'FREQ=WEEKLY;BYMONTHDAY=-1')
    === nextOccurrence('2026-01-15', 'FREQ=WEEKLY'), 'woechentlich erst recht');

  // Reichweite: die eine unterstuetzte Form wirkt.
  assert(nextOccurrence('2026-01-15', 'FREQ=MONTHLY;BYMONTHDAY=-1') === '2026-01-31');
});

test('nextOccurrenceAfter: COUNT gilt fuer eine -1-Serie, ohne sie abzuschneiden', () => {
  // Die Grenze GANZ abzuschalten war die falsche Antwort auf den Abschneide-
  // Fehler: dann lief eine Serie mit COUNT=1 fuer immer weiter.
  const q = (rule, ab) => nextOccurrenceAfter('2026-01-15', rule, ab, { seriesStart: '2026-01-15' });
  assert(q('FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3', '2026-03-01') === '2026-03-31',
    'das letzte Vorkommen bleibt erhalten');
  assert(q('FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3', '2026-04-01') === null,
    'danach ist die Serie vorbei');
  assert(q('FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=1', '2027-01-01') === null,
    'DTSTART ist Vorkommen 1 - eine Serie mit COUNT=1 ist danach zu Ende');
  assert(q('FREQ=MONTHLY;BYMONTHDAY=-1', '2027-01-01') === '2027-01-31',
    'ohne COUNT laeuft sie weiter');
});

test('nextOccurrence: ein unlesbarer Anker wirft auch bei YEARLY nicht', () => {
  // Eine Invalid Date ist ein truthy Objekt: der YEARLY-Zweig nahm sie als
  // Anker, `getUTCMonth()` ergab NaN, und `toISOString()` brach mit RangeError
  // ab - genau das, was der Guard verhindern soll. Der vorige Fallback-Test
  // deckte nur MONTHLY.
  const ohne = nextOccurrence('2024-02-29', 'FREQ=YEARLY');
  assert(nextOccurrence('2024-02-29', 'FREQ=YEARLY', { anchor: 'gestern' }) === ohne,
    'faellt auf das bisherige Verhalten zurueck');
  assert(nextOccurrence('2024-02-29', 'FREQ=YEARLY', { anchor: '' }) === ohne);
});

// --------------------------------------------------------
// Das erste Vorkommen einer Regel finden (#960)
//
// LESEND. `seriesStartFor` beantwortet, welcher Tag der erste ist - es
// korrigiert kein gespeichertes Datum. Wer den Beweis fuer die Schreibrouten
// sucht, findet ihn in test-calendar-routes.js und test-tasks-routes.js.
// --------------------------------------------------------

test('seriesStartFor findet das erste Vorkommen', () => {
  const R = 'FREQ=MONTHLY;BYMONTHDAY=-1';
  assert(seriesStartFor('2026-01-15', R) === '2026-01-31', 'der erste Treffer ab dem 15. ist der Monatsletzte');
  assert(seriesStartFor('2026-01-31', R) === '2026-01-31', 'wer schon passt, bleibt');
  // Die Uhrzeit bleibt Wanduhrzeit - nur der Tag wandert.
  assert(seriesStartFor('2026-01-15T09:30:00', R) === '2026-01-31T09:30:00');
});

test('seriesStartFor laesst alles andere in Ruhe', () => {
  // BYDAY ist ausdruecklich ausgenommen: Apple serialisiert "jeden Werktag" als
  // Serie, deren Start auf ein Wochenende fallen kann, und die Expansion
  // ueberspringt ihn (#549). Diese Entscheidung ist aelter und gilt weiter.
  assert(seriesStartFor('2026-05-09', 'FREQ=WEEKLY;BYDAY=MO') === '2026-05-09');
  assert(seriesStartFor('2026-01-15', 'FREQ=MONTHLY') === '2026-01-15', 'ohne die Angabe nichts');
  assert(seriesStartFor('2026-01-15', /** @type {string} */ (/** @type {unknown} */ (null))) === '2026-01-15', 'ohne Regel nichts');
  assert(seriesStartFor(/** @type {string} */ (/** @type {unknown} */ (null)), 'FREQ=MONTHLY;BYMONTHDAY=-1') === null, 'ohne Datum nichts');
  assert(seriesStartFor('kaputt', 'FREQ=MONTHLY;BYMONTHDAY=-1') === 'kaputt', 'unlesbar bleibt unlesbar');
});

test('lastOccurrenceOf: COUNT=1 bezieht sich auf das erste VORKOMMEN, nicht auf DTSTART', () => {
  // DTSTART ist nur dann Vorkommen 1, wenn es auf der Regel liegt. Bei einem
  // unsynchronisierten Start (15. Januar) ist das erste Vorkommen der 31., und
  // eine Grenze auf dem 15. wies genau dieses eine ab: eine Serie mit COUNT=1
  // verschwand, sobald DTSTART vorbei war, obwohl die Expansion sie lieferte.
  const q = (ab) => nextOccurrenceAfter('2026-01-15', 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=1', ab,
    { seriesStart: '2026-01-15' });
  assert(q('2026-01-20') === '2026-01-31', `das eine Vorkommen bleibt: ${q('2026-01-20')}`);
  assert(q('2026-02-05') === null, 'danach ist die Serie vorbei');
});

test('seriesStartFor sucht weiter, bis ALLE Filter passen', () => {
  // `BYMONTHDAY=-1` mit `BYDAY=MO` ist gueltig und meint die Schnittmenge: der
  // erste Monatsletzte kann ein Samstag sein. Ein einzelner Schritt lieferte
  // wieder ein Datum, das seine eigene Regel verfehlt - derselbe Fehler, gegen
  // den diese Funktion gebaut ist, nur eine Runde spaeter.
  const treffer = seriesStartFor('2026-01-15', 'FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=-1');
  const d = new Date(`${treffer}T00:00:00Z`);
  assert(d.getUTCDay() === 1, `${treffer} muss ein Montag sein`);
  const letzter = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  assert(d.getUTCDate() === letzter, `${treffer} muss der Monatsletzte sein`);
});

test('nextOccurrenceAfter holt auf, bis ALLE Filter passen', () => {
  // GEGENSTUECK ZUM TEST DARUEBER, UND ZWAR DAS NOETIGE: `seriesStartFor` fand
  // den ersten Treffer bereits richtig - direkt danach verlor der Countdown den
  // BYDAY-Filter wieder, weil `nextOccurrence` bei `BYMONTHDAY=-1` nur von
  // Monatsletztem zu Monatsletztem springt. Die Kalender-Expansion filtert
  // zusaetzlich, der Countdown nicht: dieselbe Serie, zwei Antworten.
  const R = 'FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=-1';
  const start = '2026-01-15';
  const erster = seriesStartFor(start, R);
  const treffer = nextOccurrenceAfter(erster, R, '2026-09-01', { seriesStart: start });
  assert(treffer, 'die Serie laeuft weiter');
  const d = new Date(`${treffer}T00:00:00Z`);
  assert(d.getUTCDay() === 1, `${treffer} muss ein Montag sein`);
  const letzter = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  assert(d.getUTCDate() === letzter, `${treffer} muss der Monatsletzte sein`);
  // UND DIESELBE ANTWORT WIE DIE EXPANSION. Der eigentliche Schaden war nicht
  // das falsche Datum an sich, sondern dass Kachel und Kalender auseinanderliefen.
  let lauf = erster;
  let expandiert = null;
  for (let i = 0; i < 60; i++) {
    const n = nextOccurrence(lauf, R);
    if (!n || n <= lauf) break;
    lauf = n;
    if (lauf >= '2026-09-01' && matchesRRuleByday(lauf, R)) { expandiert = lauf; break; }
  }
  assert(treffer === expandiert,
    `Countdown ${treffer} muss der Expansion ${expandiert} folgen`);
});

test('matchesRRuleByday filtert nicht, wo UTC- und Ortsdatum auseinanderfallen', () => {
  // Ein Termin am 31. Januar um 20:00 New Yorker Zeit liegt in UTC schon am
  // 1. Februar. Die Pruefung saehe dort den ersten statt des letzten Tages und
  // wuerfe das Vorkommen still weg.
  const R = 'FREQ=MONTHLY;BYMONTHDAY=-1';
  assert(matchesRRuleByday('2026-02-01', R) === false, 'ohne Zonenhinweis wird gefiltert');
  assert(matchesRRuleByday('2026-02-01', R, { utcDiffersFromLocal: true }) === true,
    'mit Zonenhinweis nicht - lieber ein Vorkommen zu viel als eines lautlos verloren');
});

// R22 (Critique a3 P1, D5): in der Woche stand vom Etikett 0 px ("10:00 -
// 10:00 +1 · 2..."), im Monat war jede Schicht eine Terminzeile und schob die
// Termine hinter "+4 weitere". Woche/Tag: "F · LJ" vor der Uhrzeit, der volle
// Text im Namen. Monat: Striche am Tageskopf, hoechstens drei und "+N".
test('R22 D5: Woche/Tag nennen "F · LJ" vor der Uhrzeit, der Monat zeigt Striche statt Zeilen', () => {
  const { renderScheduleChip, renderMonthDay, state } = calendarHelpers;
  const saved = { users: state.users, userDirectory: state.userDirectory, scheduleEntries: state.scheduleEntries, layerSchedule: state.layerSchedule, people: state.people, assignedToMe: state.assignedToMe, events: state.events, tasks: state.tasks };
  const type = (code, color) => ({ name: `${code}-Schicht`, short_code: code, color, start_time: '06:00', end_time: '14:00' });
  try {
    state.users = [{ id: 1, display_name: 'Linda Johnson' }, { id: 2, display_name: 'Alex Johnson' }];
    state.userDirectory = state.users;
    const entry = { user_id: 1, date_key: '2026-10-21', source: 'pattern', pattern_day_id: 4, shift_type: type('F', '#0891b2') };
    const chip = renderScheduleChip(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (entry)), 'allday-holiday', { showFullRange: true, clickable: true });
    assert(/<span class="schedule-entry__label">F · LJ<\/span><small class="schedule-entry__start">/.test(chip), `Kuerzel und Initialen VOR der Uhrzeit: ${chip}`);
    assert(/aria-label="F-Schicht · Linda Johnson · /.test(chip), 'der volle Text ist der Name des Chips');
    const agenda = renderScheduleChip(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (entry)), 'agenda-holiday');
    assert(agenda.includes('F · Linda Johnson'), 'die Agenda nennt die Person ausgeschrieben');

    state.layerSchedule = true;
    state.people = new Set();
    state.assignedToMe = false;
    state.scheduleEntries = [
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (entry)),
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ ({ ...entry, user_id: 2, source: 'extra', extra_id: 1, shift_type: /** @type {CalendarShiftType} */ (/** @type {unknown} */ (type('B', '#d97706') ))})),
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ ({ ...entry, user_id: 2, pattern_day_id: 5, shift_type: /** @type {CalendarShiftType} */ (/** @type {unknown} */ (type('N', '#3b82f6') ))})),
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ ({ ...entry, source: 'extra', extra_id: 2, shift_type: /** @type {CalendarShiftType} */ (/** @type {unknown} */ (type('B', '#d97706') ))})),
    ];
    const cell = renderMonthDay('2026-10-21', true, { focusable: true });
    assert(!/month-day__holiday schedule-entry/.test(cell), 'keine Schicht als Zeile in der Monatszelle');
    assert((cell.match(/class="month-day__shift"/g) || []).length === 3, 'hoechstens drei Striche');
    assert(/class="month-day__shifts-more">\+1</.test(cell), 'der Rest als +N');
    // Der Bezugsrahmen der Striche haengt an einer Klasse, nicht an `:has()`
    // (S10): Firefox 115 an der Untergrenze verwirft jede `:has()`-Regel, und
    // die absoluten Striche aller Zellen stuenden an derselben Ecke.
    assert(/class="month-day[^"]*\bmonth-day--shifts\b/.test(cell), 'die Zelle mit Schichten traegt month-day--shifts');
    const drawn = inPage(`<div class="month-view"><div class="month-grid"><div class="month-grid__row">${cell}</div></div></div>`);
    same(styleOf(elementOf(drawn, '.month-day__shifts'), 'position'), 'absolute', 'die Striche stehen absolut in der Zelle');
    for (const env of [WIDE, NARROW]) {
      same(withoutHas.value(elementOf(drawn, '.month-day'), 'position', { env: { ...env, ...NO_HAS }, state: QUIET }), 'relative', `den Rahmen gibt eine Regel ohne :has(), bei jeder Breite (${env.viewport}px)`);
    }
    state.scheduleEntries = [];
    assert(!/month-day--shifts/.test(renderMonthDay('2026-10-21', true, { focusable: true })), 'ohne Schicht keine Klasse');
    assert(/data-total="0"/.test(cell), '"+N weitere" zaehlt nur Termine, Aufgaben und Feiertage');
    assert(/4 /.test(cell.match(/month-day__label">([^<]*)/)?.[1] ?? '') || /monthDayEntries/.test(cell), 'der Name der Zelle zaehlt die Schichten weiter');
  } finally {
    Object.assign(state, saved);
  }
});

// R22 S10 (a3 Klein): bei 1280 endeten 28 von 40 Monatstiteln in der Ellipse,
// die Serienmarke nahm jedem 18px. Unter 9rem Balkenbreite weicht nur sie; das
// gewaehlte Terminicon bleibt (gemessen 28 -> 9, ab 1440 unveraendert).
test('R22 S10: im schmalen Monatsbalken weicht die Serienmarke dem Titel, nicht das Terminicon', () => {
  const page = monthPage(false);
  const bar = elementOf(page, '.month-day__event[data-id="71"]');
  const shown = (/** @type {string} */ sel, /** @type {number} */ width) => styleOf(elementOf(bar, sel), 'display', { ...WIDE, containers: { ...WIDE.containers, 'month-chip': width } }) !== 'none';
  same(styleOf(bar, 'container-name'), 'month-chip', 'der Monatsbalken ist ab 1024px ein Container');
  same(styleOf(bar, 'container-type'), 'inline-size', 'seine Breite ist die Frage');
  for (const [width, repeat] of /** @type {[number, boolean][]} */ ([[144, false], [145, true]])) {
    same(shown('.calendar-repeat-icon', width), repeat, `Serienmarke im ${width}px breiten Balken (Grenze 9rem)`);
    assert(shown('.event-icon', width), `das Terminicon bleibt bei ${width}px`);
  }
  assert(styleOf(bar, 'container-name', atWidth(WIDE, 1023)) !== 'month-chip', 'unter 1024px fragt niemand nach seiner Breite');
});

// R22 (Critique a1 Klein, D20): eingeklappt nannte der Telefonkopf nur den
// Zeitraum und die Ansicht - kein Wort, wo man ist (DESIGN.md "Nie ein Kopf
// ohne Ortsangabe"). Und der Stepper fiel beim Andocken von 48 auf 24px, die
// Zeile sprang (Agenda-Scroll-CLS, handoff-2).
test('R22 D20: der angedockte Telefonkopf nennt den Ort, der Stepper behaelt seine Hoehe', () => {
  const src = calendarSource();
  const bar = src.slice(src.indexOf('function toolbarHtml('), src.indexOf('function toolbarHtml(') + 2400);
  assert(/<div class="cal-toolbar__stepper"><span class="cal-toolbar__place" aria-hidden="true">\$\{esc\(t\('calendar\.title'\)\)\}<\/span>/.test(bar), 'der Ort steht im Stepper, fuer Hilfstechnik bleibt das <h1>');
  const phone = [...eachRule(calendarCss)].filter((r) => r.at.some((a) => /max-width:\s*639px/.test(a)));
  const collapsedPlace = phone.find((r) => r.selector.trim() === '.page-toolbar--period-title.cal-toolbar.page-toolbar--capped.is-collapsed .cal-toolbar__place');
  assert(/display:\s*block/.test(collapsedPlace?.body ?? ''), 'eingeklappt steht der Ort sichtbar ueber dem Zeitraum');
  const base = [...eachRule(calendarCss)].find((r) => !r.at.length && r.selector.trim() === '.cal-toolbar__place');
  assert(/display:\s*none/.test(base?.body ?? ''), 'ausgeklappt und am Desktop nennt der Titel den Ort');
  const stepper = phone.find((r) => r.selector.trim() === '.cal-toolbar__stepper');
  assert(/min-height:\s*var\(--target-base\)/.test(stepper?.body ?? ''), 'der Stepper bleibt beim Andocken 48px hoch (vorher 48 -> 24)');
  // S10: zwischen 640 und 1023px nannte der angedockte Kopf den Ort nicht. Der
  // Stepper loest sich dort auf; der Zeitraum-Slot stellt die Caption in die
  // Spalte des Labels, darueber, ohne dass die Zeile waechst.
  const tablet = [...eachRule(calendarCss)].filter((r) => r.at.some((a) => /min-width:\s*640px\)\s*and\s*\(max-width:\s*1023px/.test(a)));
  const tabletPlace = tablet.find((r) => r.selector.trim() === '.page-toolbar--period-title.cal-toolbar.page-toolbar--capped.is-collapsed .cal-toolbar__place');
  assert(/display:\s*block/.test(tabletPlace?.body ?? '') && /grid-area:\s*1\s*\/\s*2/.test(tabletPlace?.body ?? ''), 'am Tablet steht der Ort angedockt ueber dem Zeitraum');
  const tabletLabel = tablet.find((r) => /is-collapsed .cal-toolbar__stepper > .cal-toolbar__label$/.test(r.selector.trim()));
  assert(/grid-area:\s*2\s*\/\s*2/.test(tabletLabel?.body ?? ''), 'der Zeitraum steht darunter in derselben Spalte');
});

test('scheduleEntriesOnDay() respektiert den Personenfilter und den "Mir zugewiesen"-Filter wie Termine/Aufgaben (#1018)', () => {
  const { scheduleEntriesOnDay, state } = calendarHelpers;
  const savedEntries = state.scheduleEntries;
  const savedLayer = state.layerSchedule;
  const savedPeople = state.people;
  const savedAssignedToMe = state.assignedToMe;
  const savedCurrentUserId = state.currentUserId;
  try {
    state.layerSchedule = true;
    state.scheduleEntries = [
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ ({ date_key: '2026-09-10', shift_type: /** @type {CalendarShiftType} */ (/** @type {unknown} */ ({ name: 'Fruehschicht' })), user_id: 1 })),
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ ({ date_key: '2026-09-10', shift_type: /** @type {CalendarShiftType} */ (/** @type {unknown} */ ({ name: 'Spaetschicht' })), user_id: 2 })),
    ];

    state.people = new Set();
    state.assignedToMe = false;
    assert(scheduleEntriesOnDay('2026-09-10').length === 2,
      'ohne aktiven Filter zeigt der Kalender beide Personen');

    state.people = new Set([1]);
    assert(scheduleEntriesOnDay('2026-09-10').length === 1
      && scheduleEntriesOnDay('2026-09-10')[0].user_id === 1,
      'Personenfilter auf Person 1 muss Person 2s Schicht ausblenden - vorher zeigte der Schichtplan trotz aktivem Filter alle Personen');

    state.people = new Set();
    state.assignedToMe = true;
    state.currentUserId = 2;
    assert(scheduleEntriesOnDay('2026-09-10').length === 1
      && scheduleEntriesOnDay('2026-09-10')[0].user_id === 2,
      '"Mir zugewiesen" muss auch fuer den Schichtplan gelten, nicht nur fuer Termine/Aufgaben');
  } finally {
    state.scheduleEntries = savedEntries;
    state.layerSchedule = savedLayer;
    state.people = savedPeople;
    state.assignedToMe = savedAssignedToMe;
    state.currentUserId = savedCurrentUserId;
  }
});

test('a hidden birthday layer hides every birthday of a day, not only the first (#3109)', () => {
  // filter() hands the index to the second parameter of isVisibleLayer: the
  // first birthday got 0 (hidden), every later one 1, 2, ... (shown).
  const { eventsOnDay, state } = calendarHelpers;
  const saved = { events: state.events, people: state.people, assignedToMe: state.assignedToMe, layerBirthdays: state.layerBirthdays };
  const DAY = '2026-09-10';
  /** @param {number} id @param {string} name */
  const birthday = (id, name) => /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id, title: name, birthday_name: name, start_datetime: DAY, all_day: 1, assigned_users: [] }));
  try {
    state.people = new Set();
    state.assignedToMe = false;
    state.events = [
      birthday(1, 'Anna'), birthday(2, 'Ben'), birthday(3, 'Cleo'),
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 4, title: 'Elternabend', start_datetime: `${DAY}T19:00:00`, assigned_users: [] })),
    ];
    state.layerBirthdays = false;
    const off = eventsOnDay(DAY).map((e) => e.id).join(',');
    assert(off === '4', `with the layer off no birthday of the day stays, got ${off}`);
    state.layerBirthdays = true;
    const on = eventsOnDay(DAY).map((e) => e.id).join(',');
    assert(on === '1,2,3,4', `with the layer on all three birthdays are there, got ${on}`);
  } finally {
    Object.assign(state, saved);
  }
});

test('Geburtstage ueberleben den Personenfilter und "Mir zugewiesen" - sie sind eine Ebene, keine Zuweisung (#1054)', () => {
  const { eventsOnDay, passesPersonFilters, state } = calendarHelpers;
  const saved = {
    events: state.events, people: state.people, assignedToMe: state.assignedToMe,
    currentUserId: state.currentUserId, layerBirthdays: state.layerBirthdays,
  };
  const DAY = '2026-09-10';
  const idsOn = (day) => eventsOnDay(day).map((e) => e.id);
  try {
    state.layerBirthdays = true;
    state.events = [
      // So legt server/services/birthdays.js einen Geburtstag an: ohne Zuweisung.
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 1, title: 'Anna', birthday_name: 'Anna', start_datetime: DAY, all_day: 1, assigned_users: [] })),
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 2, title: 'Zahnarzt', start_datetime: `${DAY}T09:00:00`, assigned_users: [/** @type {CalendarPerson} */ (/** @type {unknown} */ ({ id: 1 }))] })),
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 3, title: 'Elternabend', start_datetime: `${DAY}T19:00:00`, assigned_users: [] })),
    ];

    state.people = new Set();
    state.assignedToMe = false;
    assert(idsOn(DAY).length === 3, 'ohne aktiven Filter zeigt der Tag alle drei');

    state.people = new Set([1]);
    const gefiltert = idsOn(DAY);
    assert(gefiltert.includes(1),
      'der Geburtstag muss bei aktiver Personenauswahl stehen bleiben - vorher verschwand er mit jeder Auswahl, weil er nie eine Zuweisung traegt (#1054)');
    assert(gefiltert.includes(2) && !gefiltert.includes(3),
      'gewoehnliche Termine folgen weiter der Zuweisung: der Termin ohne Person faellt heraus, das ist Absicht (#987)');

    state.people = new Set();
    state.assignedToMe = true;
    state.currentUserId = 2;
    const meine = idsOn(DAY);
    assert(meine.includes(1) && !meine.includes(2) && !meine.includes(3),
      '"Mir zugewiesen" laesst den Geburtstag ebenfalls stehen und nimmt nur fremde Termine weg');

    state.assignedToMe = false;
    state.layerBirthdays = false;
    assert(!eventsOnDay(DAY).some((e) => e.birthday_name),
      'ausblenden tut ihn allein seine Ebene - der Schalter im Filterblatt bleibt der eine Weg');

    // Das Praedikat selbst, damit der Guard auch den Tagesindex-Pfad abdeckt,
    // der dieselbe Funktion auf die vorgebauten Buckets anwendet.
    state.layerBirthdays = true;
    state.people = new Set([1]);
    assert(passesPersonFilters({ birthday_name: 'Anna', assigned_users: [] }) === true,
      'passesPersonFilters() nimmt den Ebenen-Eintrag von beiden Personen-Achsen aus');
    assert(passesPersonFilters({ birthday_name: 'Bea', assigned_users: [{ id: 1 }] }) === true,
      'ein Geburtstag mit Person bleibt bei passendem Personenfilter sichtbar (#2233)');
    assert(passesPersonFilters({ birthday_person_ids: [], assigned_users: [] }) === true
      && passesPersonFilters({ birthday_person_ids: [1], assigned_users: [{ id: 2 }] }) === true
      && passesPersonFilters({ birthday_person_ids: [2], assigned_users: [] }) === false,
      'an imported occurrence of a birthday passes for the people of its birthday (#4030)');
    assert(passesPersonFilters({ birthday_name: 'Bea', assigned_users: [{ id: 2 }] }) === false,
      'ein Geburtstag mit anderer Person wird vom Personenfilter ausgeblendet (#2233)');
    state.people = new Set();
    state.assignedToMe = true;
    state.currentUserId = 2;
    assert(passesPersonFilters({ birthday_name: 'Anna', assigned_users: [] }) === true,
      'ein Geburtstag ohne Person bleibt unter "Mir zugewiesen" sichtbar (#2233)');
    assert(passesPersonFilters({ birthday_name: 'Bea', assigned_users: [{ id: 2 }] }) === true,
      'ein Geburtstag fuer mich bleibt unter "Mir zugewiesen" sichtbar (#2233)');
    assert(passesPersonFilters({ birthday_name: 'Bea', assigned_users: [{ id: 1 }] }) === false,
      'ein Geburtstag fuer jemand anderen wird unter "Mir zugewiesen" ausgeblendet (#2233)');
    state.assignedToMe = false;
    state.people = new Set([1]);
    assert(passesPersonFilters(/** @type {PersonFilterItem} */ (/** @type {unknown} */ ({ title: 'ohne Person', assigned_users: [] }))) === false,
      'ein Termin ohne Zuweisung faellt unveraendert heraus');
  } finally {
    state.events = saved.events;
    state.people = saved.people;
    state.assignedToMe = saved.assignedToMe;
    state.currentUserId = saved.currentUserId;
    state.layerBirthdays = saved.layerBirthdays;
  }
});

test('getWeekRange: Desktop bleibt beim reinen 7-Tage-Raster (#1006)', () => {
  const { from, to } = calendarHelpers.getWeekRange('2026-03-11', { weekStart: 1, mobile: false });
  assert(from === '2026-03-09' && to === '2026-03-15',
    `Desktop-Woche darf sich nicht erweitern: ${from}..${to}`);
});

test('getWeekRange: Mobile mitten in der Woche erweitert das Ladefenster nicht unnötig (#1006)', () => {
  // Mittwoch: das 3-Tage-Fenster (Mi-Fr, seit R20 ab dem Cursor) liegt vollständig innerhalb der
  // Montag-Woche - die Vereinigung darf hier gleich dem Desktop-Raster bleiben.
  const { from, to } = calendarHelpers.getWeekRange('2026-03-11', { weekStart: 1, mobile: true });
  assert(from === '2026-03-09' && to === '2026-03-15',
    `Ein Mittwochs-Cursor braucht keine Erweiterung: ${from}..${to}`);
});

test('getWeekRange: Montag-Woche + Sonntags-Cursor schliesst den folgenden Montag ein (#1006)', () => {
  // Sonntag ist der letzte Tag der Montag-Woche; das Mobile-Fenster (So-Di,
  // seit R20 ab dem Cursor) ragt zwei Tage darüber hinaus - genau die Tage,
  // die buildDayIndex() vorher stillschweigend wegklammerte.
  const { from, to } = calendarHelpers.getWeekRange('2026-03-15', { weekStart: 1, mobile: true });
  assert(from === '2026-03-09' && to === '2026-03-17',
    `Montag und Dienstag danach muessen mitgeladen werden: ${from}..${to}`);
});

test('getWeekRange: Sonntag-Woche + Samstags-Cursor schliesst den folgenden Sonntag ein (#1006)', () => {
  // Dieselbe Randsituation am anderen Wochenstart: Samstag ist hier der
  // letzte Tag, das Mobile-Fenster ragt in den folgenden Sonntag hinein.
  const { from, to } = calendarHelpers.getWeekRange('2026-03-14', { weekStart: 0, mobile: true });
  assert(from === '2026-03-08' && to === '2026-03-16',
    `Sonntag und Montag danach muessen mitgeladen werden: ${from}..${to}`);
});

test('getWeekRange: das Mobile-Fenster beginnt am Cursor, nie am Vortag (R20)', () => {
  // Bis R20 stand das Fenster um den Cursor (gestern, heute, morgen), und
  // ein Montags-Cursor zog den Sonntag davor mit. Seit R20 beginnt es AM
  // Cursor - "Heute" steht links wie in Apple Kalender, links vom Wochenstart
  // gibt es nichts mehr zu laden.
  const { from, to } = calendarHelpers.getWeekRange('2026-03-09', { weekStart: 1, mobile: true });
  assert(from === '2026-03-09' && to === '2026-03-15',
    `Ein Montags-Cursor laedt keinen Sonntag davor: ${from}..${to}`);
});

test('getRangeForView: Der echte Week-Aufrufer liest matchMedia und reicht mobile weiter (#1030)', () => {
  // Die fünf getWeekRange()-Tests oben beweisen nur die Arithmetik, nachdem
  // `mobile` schon feststeht. Wenn der echte Aufrufer aufhört, das Flag zu
  // liefern (z.B. `return getWeekRange(cursor)` ohne Optionen), blieben sie
  // trotzdem grün - dieser Test prüft die fehlende Verbindung.
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: true }))) };
    const mobile = calendarHelpers.getRangeForView('week', '2026-03-15');
    assert(mobile.from === '2026-03-09' && mobile.to === '2026-03-17',
      `Mobile-Aufrufer muss das erweiterte Fenster laden: ${mobile.from}..${mobile.to}`);

    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
    const desktop = calendarHelpers.getRangeForView('week', '2026-03-15');
    assert(desktop.from === '2026-03-09' && desktop.to === '2026-03-15',
      `Desktop-Aufrufer darf sich nicht erweitern: ${desktop.from}..${desktop.to}`);
  } finally {
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  }
});

// --------------------------------------------------------
// Monatszelle am Telefon: Punkte oder Titelzeilen (Schalter im Filter-Blatt)
// --------------------------------------------------------

test('Monatsflaeche traegt die Titel-Modifier-Klasse nur, wenn der Schalter an ist', () => {
  assert(calendarHelpers.monthViewClasses(false) === 'month-view',
    'aus heisst: keine zweite Klasse, also exakt die Basisfassung');
  assert(calendarHelpers.monthViewClasses(true).split(' ').includes('month-view--titles'),
    'an heisst: die Modifier-Klasse, an der die 639er-Query haengt');
  assert(calendarHelpers.monthViewClasses(true).split(' ').includes('month-view'),
    'die Basisklasse bleibt - sie traegt Flex-Richtung und Ueberlauf der Flaeche');
});

// DER LEERE STRING IST DER FALL, DER ZAEHLT: getPropertyValue() liefert ihn,
// wo die Property nirgends gesetzt ist, und `parseInt('') > 0` ist NaN > 0.
// Ohne diese Umsetzung stuende dort still `NaN` als Deckel, und Math.min(x, NaN)
// ist NaN - jede Zelle haette am Ende keinen einzigen Chip gezeigt.
test('Der Sichtbarkeits-Deckel liest 0, leer und Unfug alle als "kein Deckel"', () => {
  const { monthDayVisibleCap } = calendarHelpers;
  for (const raw of ['', ' ', '0', 'auto', 'none', '-3']) {
    assert(monthDayVisibleCap(raw) === Infinity,
      `${JSON.stringify(raw)} muss "kein Deckel" heissen, war ${monthDayVisibleCap(raw)}`);
  }
  assert(monthDayVisibleCap('4') === 4, 'die gesetzte Zahl gilt');
  assert(monthDayVisibleCap(' 4 ') === 4, 'getPropertyValue liefert den Wert mit Rand-Leerraum');
});

test('Die Titelfassung wohnt in derselben Query wie die Punktfassung', () => {
  // Ab 640px aendert der Schalter nichts: dieselbe Seite mit und ohne ihn, Element fuer
  // Element, in jeder Eigenschaft, die irgendeine Regel des Kalenders setzt.
  const props = [...new Set(calendarApp.rules.filter((r) => /month-(?:view|day|grid)|cal-task-chip/.test(r.selector)).flatMap((r) => r.decls.map((d) => d.prop)))];
  assert(props.length > 40, `Reichweite: ${props.length} Eigenschaften`);
  /** @param {any} env @param {boolean} phone */
  const changed = (env, phone) => {
    const [plain, titled] = [false, true].map((monthTitles) => {
      const row = elementOf(monthPage(phone, { monthTitles }), `.month-day[data-date="${RICH_DAY}"]`).parentElement;
      return [row, .../** @type {any} */ (row).descendants()];
    });
    same(titled.length, plain.length, 'beide Fassungen zeichnen dieselben Elemente');
    return plain.flatMap((el, i) => props.filter((p) => styleOf(el, p, env) !== styleOf(titled[i], p, env)).map((p) => `.${el.className} ${p}`));
  };
  assert(changed(NARROW, true).length > 10, '.month-view--titles wirkt am Telefon nicht - der Schalter waere folgenlos');
  for (const width of [640, 1280]) {
    const found = changed(atWidth(WIDE, width), false);
    assert(found.length === 0, `bei ${width}px zeigt die Monatszelle ohnehin Titel, der Schalter aendert dort: ${found.slice(0, 5).join(', ')}`);
  }
});

// Die Punktfassung ist die VORGABE und muss es bleiben: waere sie unbedingt
// geschnitten, gaebe der Schalter die Titelzeilen nie frei; waere sie ganz weg,
// haette das Update jedes Telefon ungefragt umgebaut.
test('Die Punktfassung gilt genau dann, wenn die Titelfassung nicht gewaehlt ist', () => {
  for (const monthTitles of [false, true]) {
    const cell = dayCell(monthPage(true, { monthTitles }), RICH_DAY);
    for (const sel of ['.month-day__event[data-id="71"]', '.cal-task-chip', '.month-day__holiday']) {
      const chip = elementOf(cell, sel);
      const dot = meant(chip, 'var(--space-2h)', NARROW);
      const why = `${sel}, Titelfassung ${monthTitles ? 'an' : 'aus'}`;
      for (const side of ['width', 'height']) same(styleOf(chip, side, NARROW) === dot, !monthTitles, `${why}: ${side} eines Punkts`);
      if (!monthTitles) same(styleOf(chip, 'padding-block-start', NARROW), '0', `${why}: ohne Polster`);
      if (monthTitles) assert(styleOf(chip, 'border-radius', NARROW) !== meant(chip, 'var(--radius-full)', NARROW), `${why}: eine Zeile ist keine Pille`);
      const text = chip.children.filter((/** @type {any} */ c) => !c.classes.has('cal-person-marks') && !/icon/.test(c.className)).at(-1);
      same(styleOf(text, 'display', NARROW) !== 'none', monthTitles, `${sel}: der Titel steht da`);
    }
  }
});

// Der Klipp-Guard MUSS jede Fassungsregel ueberwiegen, die `display` setzt.
// Bei Gleichstand gewinnt die spaetere Regel, und die Fassungen stehen weiter
// unten in der Datei - ein geklippter Chip waere wieder sichtbar, waehrend das
// "+N" darunter ihn weiterzaehlt. Genau so ist es beim Bau dieses Schalters
// passiert: `:not(.month-view--titles)` zaehlt sein Argument mit, und mit dem
// urspruenglichen `.month-day` davor stand die Punktfassung selbst auf vier.
// Gemessen wird das Ergebnis: ein geklippter Chip steht in keiner Fassung da.
test('Der Klipp-Guard steht ueber jeder Fassungsregel, die display setzt', () => {
  for (const monthTitles of [false, true]) {
    for (const [env, phone] of BY_WIDTH) {
      const html = monthHtml({ monthTitles }, { phone });
      const clipped = inPage(html.replace(/class="(month-day__event|cal-task-chip|month-day__holiday)(?=[ "])/g, 'class="$1 is-clipped'));
      for (const sel of ['.month-day__event', '.cal-task-chip', '.month-day__holiday']) {
        assert(styleOf(elementOf(dayCell(inPage(html), RICH_DAY), sel), 'display', env) !== 'none', `Vorbedingung: ${sel} steht ohne die Klasse da`);
        same(styleOf(elementOf(dayCell(clipped, RICH_DAY), `${sel}.is-clipped`), 'display', env), 'none',
          `${sel}.is-clipped, Titelfassung ${monthTitles ? 'an' : 'aus'}, ${env.viewport}px`);
      }
    }
  }
});

// --------------------------------------------------------
// Der geteilte Monat am Telefon (Critique 2026-09-24, P2): Raster oben, der
// gewaehlte Tag als Liste darunter.
// --------------------------------------------------------

test('Monatszelle am Telefon: ein Tipp WAEHLT den Tag, statt in die Tagesansicht zu springen', () => {
  const { monthDayTapAction } = calendarHelpers;
  assert(monthDayTapAction('2026-09-10', '2026-09-24', { split: true }) === 'select',
    'ein Tag im selben Monat wird am Telefon gewaehlt');
  assert(monthDayTapAction('2026-10-02', '2026-09-24', { split: true }) === 'change-month',
    'ein Tag aus dem Nachbarmonat blaettert dorthin');
  assert(monthDayTapAction('2026-09-10', '2026-09-24', { split: false }) === 'open-day',
    'auf dem Desktop bleibt der Drill-in in den Tag');
});

// Die Entscheidung allein beweist nichts, wenn der Klick sie umgeht (Merker
// „Optionstest muss den Aufrufer lesen"). Vorher rief der Zellen-Handler
// switchToDayView() direkt - fuer jede Breite.
test('Monatszelle: Klick und Enter laufen ueber monthDayTapAction, nicht direkt in den Tag', () => {
  const src = calendarSource();
  const render = src.slice(src.indexOf('function renderMonthView('), src.indexOf('async function activateMonthDay('));
  // Die Tastatur des Rasters wohnt seit dem ARIA-Grid (Schritt 3 der Critique
  // 2026-09-24) in wireMonthGridKeys - renderMonthView muss sie verdrahten.
  const keys = src.slice(src.indexOf('function wireMonthGridKeys('), src.indexOf('function focusFirstDayEntry('));
  assert(render.length > 0 && keys.length > 0, 'renderMonthView/wireMonthGridKeys nicht gefunden');
  assert(/wireMonthGridKeys\(grid/.test(render), 'renderMonthView verdrahtet die Rastertastatur nicht');
  const view = render + keys;
  assert(!/switchToDayView\(/.test(view),
    'renderMonthView ruft switchToDayView() direkt - der Tipp am Telefon wuerde wieder springen');
  assert((view.match(/activateMonthDay\(/g) ?? []).length >= 2,
    'Klick UND Enter/Space muessen ueber activateMonthDay() laufen');
  const act = src.slice(src.indexOf('async function activateMonthDay('));
  assert(/monthDayTapAction\(/.test(act.slice(0, act.indexOf('\n}\n'))),
    'activateMonthDay() entscheidet nicht ueber monthDayTapAction()');
});

test('Monatswechsel: gewaehlt ist heute, wenn der Monat heute enthaelt, sonst der Erste', () => {
  const { monthStepCursor } = calendarHelpers;
  const TODAY = '2026-09-24';
  assert(monthStepCursor('2026-08-12', 1, TODAY) === TODAY, 'in den laufenden Monat: heute');
  assert(monthStepCursor('2026-09-24', 1, TODAY) === '2026-10-01', 'in einen anderen Monat: der Erste');
  assert(monthStepCursor('2026-01-31', 1, TODAY) === '2026-02-01',
    'vom 31. aus nicht per setMonth() in den Maerz rechnen');
  assert(monthStepCursor('2026-03-31', -1, TODAY) === '2026-02-01', 'rueckwaerts genauso');
  const src = calendarSource();
  const nav = src.slice(src.indexOf('async function navigate('), src.indexOf('async function goToday('));
  // Seit R21 (D2) rechnet EINE Stelle den Nachbarzeitraum fuer Pfeil, Kuerzel und Wisch.
  assert(/state\.cursor = neighborCursor\(dir\)/.test(nav), 'navigate() rechnet den Schritt nicht ueber neighborCursor()');
  const nc = src.slice(src.indexOf('function neighborCursor('), src.indexOf('function canPagePeriods('));
  assert(/monthStepCursor\(/.test(nc), 'der Nachbarzeitraum blaettert den Monat nicht ueber monthStepCursor()');
});

// EINGEKLAPPT GEHT DER TELEFON-MONAT WOCHENWEISE (Critique 2026-09-24, Rest 1).
// Vorher sprang Wischen/Pfeil auch eingeklappt einen Monat, und die Auswahl
// riss vom 24.09. auf den 01.10. - weg aus der einen Woche, die man sah.
test('Schrittweite: eingeklappter Telefon-Monat geht eine Woche, sonst gilt die Ansicht', () => {
  const { periodStepOf: step } = calendarHelpers;
  assert(step('month', { mobile: true, monthCollapsed: true }).unit === 'week', 'eingeklappt: Woche');
  assert(step('month', { mobile: true, monthCollapsed: true }).days === 7, 'eingeklappt: sieben Tage');
  assert(step('month', { mobile: true, monthCollapsed: false }).unit === 'month', 'aufgeklappt: Monat');
  assert(step('month', { mobile: false, monthCollapsed: true }).unit === 'month',
    'auf dem Desktop gibt es kein Einklappen - ein liegengebliebener Zustand nach dem Drehen zaehlt nicht');
  assert(step('week', { mobile: true }).days === 3 && step('week', { mobile: false }).days === 7, 'Woche: 3 Tage mobil, 7 sonst');
  assert(step('day').days === 1 && step('agenda').days === 30, 'Tag 1, Agenda 30');

  const src = calendarSource();
  const nav = src.slice(src.indexOf('async function navigate('), src.indexOf('async function goToday('));
  assert(/currentPeriodStep\(\)/.test(nav), 'navigate() liest die Schrittweite nicht aus currentPeriodStep()');
  assert(!/dir \* 30|dir \* \(isMobile/.test(nav), 'navigate() rechnet eine eigene Schrittweite neben periodStepOf()');
  const cur = src.slice(src.indexOf('function currentPeriodStep('), src.indexOf('function periodArrowLabels('));
  assert(/monthCollapsed:\s*_monthCollapsed/.test(cur), 'currentPeriodStep() fragt den Einklapp-Zustand nicht');
  const sync = src.slice(src.indexOf('function syncMonthCollapse('), src.indexOf('function syncMonthCollapse(') + 400);
  assert(/syncPeriodArrows\(\)/.test(sync), 'Einklappen benennt die Pfeile nicht um - sie hiessen weiter „Monat"');
});

// DIE PFEILE SAGEN, WAS SIE TUN (Critique 2026-09-24, Rest 8): in jeder
// Ansicht hiessen sie „Zurueck"/„Weiter", und in der Agenda sprang „Weiter"
// dreissig Tage, ohne dass es irgendwo stand.
test('Pfeilnamen folgen der Schrittweite, die Agenda nennt ihre Spanne', () => {
  const { periodArrowLabels: labels, periodStepOf: step } = calendarHelpers;
  assert(labels(step('month')).next === 'calendar.nextMonth', 'Monat');
  assert(labels(step('month', { mobile: true, monthCollapsed: true })).prev === 'calendar.prevWeek', 'eingeklappter Monat: Woche');
  assert(labels(step('week')).next === 'calendar.nextWeek', 'Woche am Desktop');
  assert(labels(step('week', { mobile: true })).next === 'calendar.nextDays{"count":3}', 'Drei-Tage-Fenster am Telefon');
  assert(labels(step('day')).prev === 'calendar.prevDay', 'Tag');
  assert(labels(step('agenda')).next === 'calendar.nextDays{"count":30}', 'Agenda: dreissig Tage');

  const src = calendarSource();
  const nav = src.slice(src.indexOf('function periodNavHtml('), src.indexOf('const CAL_SHORTCUT_KEYS'));
  assert(!/calendar\.(back|forward)/.test(nav), 'die Pfeile tragen wieder das allgemeine Zurueck/Weiter');
  const upd = src.slice(src.indexOf('function updateLabel('), src.indexOf('function updateLabel(') + 2200);
  assert(/syncPeriodArrows\(\)/.test(upd), 'updateLabel() benennt die Pfeile nach einem Ansichtswechsel nicht um');
  assert(!/agendaFrom/.test(src), 'die Agenda nennt wieder nur ihren Anfang („Ab ...")');
  assert(/view === 'agenda'\)[\s\S]{0,200}getAgendaRange\(state\.cursor!\)[\s\S]{0,200}dayRangeLabel/.test(upd),
    'das Agenda-Label nennt nicht die Spanne, die getAgendaRange() laedt');
});

// DIE TITELFASSUNG LAESST DER TAGESLISTE PLATZ (Critique 2026-09-24, Rest 2):
// mit 80px je Woche blieben der Liste bei 375x812 genau 81px, im Sechs-
// Wochen-Monat nichts. Die Wochen teilen sich jetzt ein festes Budget.
test('Titelfassung am Telefon: die Wochen teilen sich 320px, keine Zeile unter 48px', () => {
  const tokens = readFileSync(new URL('../public/styles/tokens.css', import.meta.url), 'utf8');
  const px = (name) => Number(new RegExp(`--${name}:\\s*(\\d+)px`).exec(tokens)?.[1]);
  const rule = [...eachRule(calendarCss)].find((r) => r.at.some((a) => /max-width:\s*639px/.test(a))
    && r.selector.trim() === '.month-view--split.month-view--titles .month-day');
  assert(rule, 'Zeilenregel der Titelfassung im geteilten Monat nicht gefunden');
  const decl = /--month-row-h:\s*([^;]+);/.exec(/** @type {NonNullable<typeof rule>} */ (rule).body)?.[1];
  assert(decl && /var\(--month-weeks/.test(decl), 'die Zeilenhoehe haengt nicht an der Wochenzahl');
  const rowFor = (weeks) => Function(`return ${/** @type {NonNullable<typeof decl>} */ (decl)
    .replace(/var\(--month-weeks(?:,\s*\d+)?\)/g, String(weeks))
    .replace(/var\(--([\w-]+)\)/g, (_, n) => String(px(n)))
    .replace(/\bmin\(/g, 'Math.min(').replace(/\bcalc\(/g, '(')}`)();
  for (const weeks of [4, 5, 6]) {
    const row = rowFor(weeks);
    assert(row * weeks <= 320 + 0.5, `${weeks} Wochen belegen ${row * weeks}px - die Liste darunter schrumpft wieder`);
    assert(row >= 48, `${weeks} Wochen: ${row}px je Zeile - unter der Zielgroesse am Finger`);
  }
  assert(rowFor(4) === 80, 'vier Wochen behalten ihre drei Titelzeilen (80px)');
  const fit = calendarSource();
  const body = fit.slice(fit.indexOf('function fitMonthDayCells('), fit.indexOf('function scheduleMonthFit('));
  assert(/closest\('\.month-view--split'\)/.test(body) && (body.match(/calendar\.moreEvents/g) ?? []).length === 1
    && /moreText\(total\)/.test(body) && /moreText\(hiddenCount\)/.test(body),
    'die Zelle im Telefon-Monat schreibt wieder „+N weitere" - bei ~50px Breite bricht das um und wird abgeschnitten');
});

// EINE KANTE FUER DEN TAG (Critique 2026-09-24, Konsistenz): Datum und
// Terminkarte standen bei x=12, Aufgaben- und Feiertags-Chips mit eigenem
// 12px-Einzug bei x=24 - eine dritte Fluchtlinie, weder Karte noch Text.
test('Agenda und Tagesliste: Aufgaben und Feiertage ruecken nicht ein', () => {
  // Aufgaben sind seit #1466 Zeilen im selben Traeger wie die Termine.
  const holidays = elementOf(agendaPage({ scheduleEntries: [] }), '.agenda-holidays');
  for (const env of [WIDE, NARROW]) {
    for (const prop of ['padding-inline-start', 'margin-inline-start']) {
      assert(px(styleOf(holidays, prop, env) ?? '0') === 0, `.agenda-holidays rueckt mit ${styleOf(holidays, prop, env)} ein - die Chips stehen nicht an der Kante von Datum und Karte`);
    }
  }
});

// DAS AUFHEBEN LIEGT OHNE SCROLLEN IM BLICK (Critique 2026-09-24, Rest 4).
test('Filterblatt: „Filter zuruecksetzen" steht in der Fusszeile des Blatts', () => {
  let opened = null;
  const prevOpen = globalThis.__openModal;
  const prevDoc = globalThis.document;
  const hadWindow = 'window' in globalThis;
  const prevWindow = globalThis.window;
  globalThis.__openModal = (opts) => { opened = opts; };
  globalThis.document = { ...(prevDoc ?? {}), querySelector: () => null };
  globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
  try {
    calendarHelpers.openCalendarFilters();
  } finally {
    globalThis.__openModal = prevOpen;
    globalThis.document = prevDoc;
    if (hadWindow) globalThis.window = prevWindow; else delete globalThis.window;
  }
  assert(opened, 'das Filterblatt oeffnet kein Modal');
  const footer = /<div class="modal-panel__footer">([\s\S]*?)<\/div>/.exec(opened.content);
  assert(footer && /data-filter-sheet-reset/.test(footer[1]),
    'der Zuruecksetzen-Knopf steht nicht in .modal-panel__footer - mountFooter() hebt ihn nicht an den Rand, er liegt unter der Falz');
  assert((opened.content.match(/data-filter-sheet-reset/g) ?? []).length === 1, 'der Knopf steht doppelt');
});

// DER EINE FILTERBLATT-BAUSTEIN (Critique 2026-10-16, D2): Aufgaben und
// Kalender hatten zwei Blaetter - Chips hier, Haken dort, „Mir zugewiesen" an
// verschiedener Stelle, zwei Reset-Texte, ein eigenes Kalender-Popover.
test('Filterblatt (D2): Kalender und Aufgaben fahren EINEN Baustein - Personen als Chips, Ebenen als Schalter, ein Reset-Text', () => {
  const calSrc = calendarSource();
  const taskSrc = pageSource('tasks');
  const fn = calSrc.slice(calSrc.indexOf('function openCalendarFilters()'), calSrc.indexOf('\n}\n', calSrc.indexOf('function openCalendarFilters()')));
  assert(/openFilterSheet\(\{/.test(fn), 'der Kalender oeffnet das geteilte Blatt');
  assert(/anchor: \(\) =>/.test(fn), 'am Desktop das geteilte Popover am Knopf');
  assert(!/function openFiltersPopover|showPopover\(\)/.test(calSrc), 'kein eigenes Kalender-Popover mehr neben dem Baustein');
  assert(!/resetLabel:/.test(calSrc + taskSrc), 'kein Modul ueberschreibt den einen Reset-Text');
  for (const [name, src] of [['Kalender', calSrc], ['Aufgaben', taskSrc]]) {
    // Seit R24 (G2-Quer-P2-1) die EINE Personenzeile personChipsHtml().
    assert(/personChipsHtml\(\{/.test(src), `${name}: Personen als Chips aus dem Baustein`);
  }
  // Ebenen, Quellen und Ansichtsoptionen sind Schalter, keine Haken.
  for (const attr of ['data-filter-layer', 'data-filter-source', 'data-filter-mine', 'data-filter-schedule-display', 'data-filter-waste-type']) {
    // Die Stelle, an der der Schalter GEBAUT wird (`attrs: { '<attr>': ... }`) -
    // seit R19 nennt die Seitenleiste dieselben Namen auch fuer ihren Fokus.
    const at = calSrc.indexOf(`attrs: { '${attr}'`);
    assert(at > 0, `${attr} fehlt`);
    assert(/control: 'switch'/.test(calSrc.slice(at - 260, at)), `${attr}: Schalter statt Haken`);
  }
  for (const attr of ['data-filter-mine', 'data-filter-due-today', 'data-filter-future']) {
    const at = taskSrc.indexOf(`'${attr}'`);
    assert(at > 0, `${attr} fehlt`);
    assert(/control: 'switch'/.test(taskSrc.slice(at - 200, at)), `Aufgaben ${attr}: Schalter statt Haken`);
  }
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert(de.common.filtersReset === undefined, 'common.filtersReset ist durch common.filtersResetDefault ersetzt');
  assert(de.calendar.filtersReset === undefined, 'calendar.filtersReset ist durch common.filtersResetDefault ersetzt');
  const sheet = readFileSync(new URL('../public/utils/filter-sheet.ts', import.meta.url), 'utf8');
  assert(/resetLabel = t\('common\.filtersResetDefault'\)/.test(sheet), 'der Baustein traegt den einen Text als Vorgabe');
});

// „Kalender verwalten" war unter 1024px unerreichbar (Re-Critique 2026-10-16,
// A2): der Knopf wohnt im Aktions-Slot des Kopfs, und calendar.css blendet den
// Slot schmaler aus, solange keine Ueberlappungswarnung darin steht. Tablet und
// Telefon konnten keinen Kalender anlegen, umfaerben oder sortieren. Der Weg
// steht deshalb im Filterblatt unter „Kalender", wo die Liste schon steht - auf
// jeder Breite, und auch ohne einen einzigen Kalender (dann legt man dort den
// ersten an).
test('Kalender verwalten: unter 1024px erreichbar - das Filterblatt traegt den Eintrag, wenn der Kopf-Slot verschwindet', () => {
  const calSrc = calendarSource();
  const hidesSlot = [...eachRule(calendarCss)].some((r) =>
    r.at.some((a) => /max-width:\s*1023px/.test(a))
    && /\.cal-toolbar\s*>\s*\.page-toolbar__actions/.test(r.selector)
    && /display:\s*none/.test(r.body));
  // Seit R19 bauen Filterblatt und Seitenleiste ihre Zeilen aus EINER Quelle
  // (calendarFilterParts); geprueft wird beides zusammen.
  const slice = (name) => {
    const at = calSrc.indexOf(`function ${name}(`);
    return calSrc.slice(at, calSrc.indexOf('\n}\n', at));
  };
  const fn = slice('calendarFilterParts') + slice('openCalendarFilters');
  if (!hidesSlot) return;
  assert(/data-filter-manage-calendars/.test(fn),
    'der Kopf-Slot mit #cal-calendars ist unter 1024px ausgeblendet, aber das Filterblatt traegt keinen Eintrag „Kalender verwalten"');
  assert(/moduleAccess\('calendar'\) === 'write'/.test(fn), 'der Eintrag steht nur mit Schreibrecht im Blatt, wie der Kopfknopf');
  assert(/\[data-filter-manage-calendars\][\s\S]{0,400}openLocalCalendarsModal\(\)/.test(fn), 'der Eintrag oeffnet den Verwalten-Dialog');
  // Die Gruppe darf nicht an den Quellen haengen: ohne Kalender gaebe es sonst
  // keinen Weg, den ersten anzulegen.
  assert(!/if \(sourceRows\) groups\.push/.test(fn), 'die Kalender-Gruppe steht auch ohne Quellen, sobald der Eintrag da ist');
});

// R24, Entscheidung E6 (Critique G1-Kalender-P2-1): „Kalender verwalten" ist
// eine Zeilenliste - Punkt, Name, Terminzahl, „..." -, der Tipp oeffnet das
// Bearbeiten-Blatt mit dem EINEN Farbwaehler. Kein Formular je Zeile, kein
// rohes Farbfeld, kein Disketten-Knopf; „+ Kalender" klein und sekundaer,
// unten der Weg zu Abos und Synchronisation.
test('R24 E6: Kalender verwalten ist eine Zeilenliste mit Bearbeiten-Blatt', () => {
  const calSrc = calendarSource();
  const fn = (name) => {
    const at = calSrc.indexOf(`function ${name}(`);
    return calSrc.slice(at, calSrc.indexOf('\n}\n', at));
  };
  const row = fn('renderLocalCalendarRow');
  assert(/class="list-row cal-calendar-row"/.test(row) && /list-row__main--interactive js-calendar-edit/.test(row),
    'die Zeile ist die geteilte Zeile, ihr Hauptteil oeffnet das Blatt');
  assert(!/type="color"|cal-calendar-row__name|icon: 'save'/.test(row), 'kein Formular in der Zeile (Namensfeld, Farbfeld, Speichern)');
  const content = fn('renderLocalCalendarsContent');
  assert(/btn btn--secondary btn--sm cal-calendar-manager__add/.test(content), '„+ Kalender" ist klein und sekundaer');
  assert(!/btn--primary/.test(content), 'keine Primaerpille im Verwalten-Dialog');
  assert(/href="\/settings\/modules\/calendar"/.test(content) && /calendar\.manageSubscriptionsLink/.test(content),
    'unten fuehrt ein Weg zu Abos und Synchronisation');
  const sheet = fn('localCalendarSheet');
  assert(/colorPickerHtml\(\{ id: 'local-calendar-color'/.test(sheet), 'die Farbe kommt aus dem EINEN Farbwaehler');
  assert(/initialFocus: dialogInitialFocus\(isEdit\)/.test(sheet), 'Erstfokus nach der Dialogregel');
  assert(/askOverModal\(\(\) => localCalendarSheet\(calendar\)\)/.test(calSrc) && /askOverModal\(\(\) => localCalendarSheet\(\)\)/.test(calSrc),
    'Bearbeiten und Anlegen oeffnen das Blatt ueber der Verwaltung');
});

test('Filterblatt (D2): „Mir zugewiesen" steht in beiden Blaettern als erster Schalter der Personengruppe, die Personen sind Chips', () => {
  const calSrc = calendarSource();
  const taskSrc = pageSource('tasks');
  // R19: die Teile kommen aus calendarFilterParts (eine Quelle fuer Blatt und Seitenleiste).
  assert(/heading: t\('calendar\.filtersPeople'\), html: meRow \+ peopleChips/.test(calSrc)
    && /peopleChips: people\.length \? personFilterChipsHtml\(people\)/.test(calSrc),
    'Kalender: Schalter, dann Personen-Chips in EINER Gruppe');
  assert(/heading: t\('tasks\.filterGroupPerson'\),\s*html: mine \+ personChipsHtml\(\{\s*filter: 'assigned_to'/.test(taskSrc),
    'Aufgaben: Schalter, dann Personen-Chips in EINER Gruppe');
  assert(!/data-filter-person/.test(calSrc), 'keine Personen-Haken mehr im Kalender');
  const html = calendarHelpers.personFilterChipsHtml([/** @type {CalendarUser} */ (/** @type {unknown} */ ({ id: 1, display_name: 'Linda Johnson', avatar_color: '#C2185B' }))]);
  assert(/class="filter-chip filter-chip--sm"[^>]*data-filter="person" data-value="1" aria-pressed="false"/.test(html), 'leeres Set heisst alle - kein Chip an');
  assert(/data-value="none"/.test(html), '„Nicht zugewiesen" ist ein Chip der Personenachse');
});

test('Einklappen auf die Woche: nur nach unten, nur mit Platz, auf am Listenanfang', () => {
  const { monthCollapseStep: step } = calendarHelpers;
  assert(step({ collapsed: false, top: 40, lastTop: 20, room: 200, hold: false }) === 'collapse',
    'nach unten gescrollt, und die Liste kann danach weiter scrollen');
  assert(step({ collapsed: false, top: 40, lastTop: 20, room: 4, hold: false }) === 'stay',
    'ohne Platz nach dem Einklappen klemmte scrollTop auf 0 und das Raster pumpte auf und zu');
  assert(step({ collapsed: false, top: 20, lastTop: 40, room: 200, hold: false }) === 'stay',
    'nach oben scrollen klappt nicht ein');
  assert(step({ collapsed: true, top: 0, lastTop: 30, room: 0, hold: false }) === 'expand',
    'zurueck am Listenanfang klappt auf');
  assert(step({ collapsed: true, top: 0, lastTop: 0, room: 0, hold: false }) === 'stay',
    'ohne Bewegung (per Knopf eingeklappt, Liste oben) bleibt es zu');
  assert(step({ collapsed: false, top: 80, lastTop: 60, room: 200, hold: true }) === 'stay',
    'nach ausdruecklichem Aufklappen nimmt der naechste Wisch die Entscheidung nicht zurueck');
  assert(step({ collapsed: false, top: 0, lastTop: 10, room: 200, hold: true }) === 'release',
    'erst der Weg ueber den Listenanfang gibt das Einklappen wieder frei');
});

// AUFGABE UND TERMIN UNTERSCHEIDET DIE FORM. Vorher war der einzige Unterschied
// ein Ring in --color-surface-work - der Farbe der Flaeche, auf der er steht,
// im Dark unsichtbar (calendar.css ~1931).
test('Punktfassung: Aufgabe ist ein abgerundetes Quadrat, Termin rund, beide im Tertiaer-Ring', () => {
  const cell = dayCell(monthPage(true), RICH_DAY);
  const task = elementOf(cell, '.cal-task-chip');
  const event = elementOf(cell, '.month-day__event[data-id="71"]');
  const round = meant(cell, 'var(--radius-full)', NARROW);
  same(styleOf(event, 'border-radius', NARROW), round, 'der Terminpunkt ist rund');
  const own = px(styleOf(task, 'border-radius', NARROW));
  assert(own > 0 && own < px(styleOf(task, 'width', NARROW)) / 2, `der Aufgabenpunkt ist mit ${own}px Radius rund und damit vom Termin nicht zu unterscheiden`);
  for (const el of [task, event]) {
    // In der Flaechenfarbe waere der Ring im Dark unsichtbar.
    same(styleOf(el, 'box-shadow', NARROW), meant(el, 'inset 0 0 0 var(--space-px) var(--color-text-tertiary)', NARROW), `.${el.className}: der Ring (3:1)`);
  }
});

test('Der Titel-Schalter wohnt am Monat, nicht mehr im Filterblatt', () => {
  const html = calendarHelpers.monthListHtml();
  assert(/id="month-titles-toggle"[^>]*aria-pressed="(true|false)"/.test(html),
    'der Listenkopf traegt keinen Titel-Schalter mit aria-pressed');
  assert(/id="month-collapse"[^>]*aria-controls="month-grid"/.test(html),
    'der Einklapp-Knopf fehlt oder nennt das Raster nicht');
  assert(/id="month-open-day"/.test(html), 'der Weg in die Tagesansicht fehlt im Listenkopf');
  assert(/class="[^"]*page-scrollport[^"]*" id="month-list-rows"/.test(html),
    'die Liste ist nicht der Scrollport - das Raster wuerde wieder scrollen');
  const src = calendarSource();
  assert(!/data-filter-month-titles/.test(src), 'das Filterblatt fuehrt den Titel-Schalter noch');
});

test('Telefon-Monat: „+" legt fuer den gewaehlten Tag an, der Reset fuehrt zu heute zurueck', () => {
  const { state, newEventDate, syncTodayButton } = calendarHelpers;
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  const zuvor = { view: state.view, cursor: state.cursor, today: state.today };
  try {
    Object.assign(state, { view: 'month', cursor: '2026-09-10', today: '2026-09-24' });
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: true }))) };
    assert(newEventDate() === '2026-09-10', `am Telefon muss der gewaehlte Tag kommen, war ${newEventDate()}`);
    const btn = fakeResetButton();
    syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ ({ querySelector: (sel) => (sel === '#cal-today' ? btn : null) })));
    assert(btn.classList.contains('is-current') === false,
      'ein anderer Tag ist gewaehlt - „Heute" muss erreichbar sein');
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
    assert(newEventDate() === '2026-09-24', 'auf dem Desktop gilt weiter die Zeitraumregel (#737)');
  } finally {
    Object.assign(state, zuvor);
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  }
});

// PR #1673 Review: die Tagesansicht laedt seit R16 die Folgetage fuer die
// Seitenspalte mit. syncTodayButton() las diese LADESPANNE als angezeigten
// Zeitraum - stand der Cursor bis zu sieben Tage vor heute, galt die Ansicht
// als aktuell und der Reset war weg; am Telefon (ohne Spalte) ohne Rueckweg.
// Gegen den Stand davor rot gelaufen.
test('Tagesansicht: der Reset ist nur am heutigen TAG aktuell, nicht in der Ladespanne der Seitenspalte', () => {
  const { state, syncTodayButton, getRangeForView } = calendarHelpers;
  const zuvor = { view: state.view, cursor: state.cursor, today: state.today };
  const btn = fakeResetButton();
  const root = { querySelector: (sel) => (sel === '#cal-today' ? btn : null), contains: () => false };
  try {
    Object.assign(state, { view: 'day', today: '2026-10-05', cursor: '2026-10-02' });
    const { from, to } = getRangeForView('day', /** @type {string} */ (/** @type {unknown} */ (state.cursor)));
    assert(state.today >= from && state.today <= to, 'Vorbedingung: heute liegt in der Ladespanne des Tages');
    syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.classList.contains('is-current') === false, 'drei Tage vor heute muss „Heute" erreichbar sein');
    assert(btn.inert === false, 'drei Tage vor heute darf der Reset nicht inert sein');

    state.cursor = '2026-10-05';
    syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.classList.contains('is-current') === true, 'am heutigen Tag traegt der Reset .is-current');
    assert(btn.inert === true, 'am heutigen Tag ist der Reset inert');

    state.cursor = '2026-10-06';
    syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.classList.contains('is-current') === false, 'einen Tag nach heute muss „Heute" erreichbar sein');
  } finally {
    Object.assign(state, zuvor);
  }
});

// Critique R21 (a3): am Telefon zeigt die Woche drei Tage ab dem Cursor, die
// Ladespanne ist aber die ganze 7-Tage-Woche (getWeekRange, mobile). Nach
// "Weiter" stand heute nicht mehr auf dem Schirm, lag aber in der Ladespanne -
// der Reset blieb inert, und es gab keinen Weg zurueck zu heute.
test('Telefon-Woche: „Heute" bleibt erreichbar, sobald heute nicht unter den drei sichtbaren Tagen steht (Critique R21)', () => {
  const { state, syncTodayButton, getRangeForView } = calendarHelpers;
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  const zuvor = { view: state.view, cursor: state.cursor, today: state.today, weekStart: state.weekStart };
  const btn = fakeResetButton();
  const root = { querySelector: (sel) => (sel === '#cal-today' ? btn : null), contains: () => false };
  try {
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: true }))) };
    // Mittwoch heute, die Woche beginnt Montag; "Weiter" fuehrt auf Freitag.
    Object.assign(state, { view: 'week', weekStart: 1, today: '2026-10-21', cursor: '2026-10-23' });
    const { from, to } = getRangeForView('week', /** @type {string} */ (/** @type {unknown} */ (state.cursor)));
    assert(state.today >= from && state.today <= to, 'Vorbedingung: heute liegt in der Ladespanne der Woche');
    syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.classList.contains('is-current') === false, 'Fr-So sichtbar, heute (Mi) nicht - „Heute" muss erreichbar sein');
    assert(btn.inert === false, 'der Reset darf nicht inert sein');

    state.cursor = '2026-10-20';
    syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.classList.contains('is-current') === true, 'Di-Do sichtbar, heute darunter: der Reset ist aktuell');

    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
    state.cursor = '2026-10-23';
    syncTodayButton(/** @type {ParentNode} */ (/** @type {unknown} */ (root)));
    assert(btn.classList.contains('is-current') === true, 'am Desktop zeigt die Woche alle sieben Tage - heute steht darin');
  } finally {
    Object.assign(state, zuvor);
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  }
});

// Schichtplan-Bloecke im Zeitraster: Ueberlappungs-Layout (#1043)
//
// Vorher bekam JEDER Schichtplan-Block dieselben festen Aussenraender
// (renderScheduleTimeBlock() kannte gar kein Layout) - zwei Schichten mit
// gleichem oder ueberlappendem Zeitfenster lagen deckungsgleich uebereinander,
// und nur die spaeter gerenderte war ueberhaupt zu sehen/anzuklicken. Diese
// Tests pruefen dieselbe Ueberlappungs-Arithmetik, die gewoehnliche Termine
// laengst ueber layoutOverlaps() bekommen, jetzt auch fuer Schichtplan-Bloecke
// (layoutScheduleBlocks()) - inklusive des Falls, dass zwei Eintraege
// inhaltlich identisch sind (derselbe Schichttyp, dieselbe Zeit), aber zwei
// verschiedene sichtbare Instanzen bleiben (Muster + Extra-Schicht, #1043).
// --------------------------------------------------------

function scheduleEntry({ start, end, name = 'Schicht', color = '#3B82F6' } = {}) {
  return {
    user_id: null,
    date_key: '2026-09-06',
    source: 'pattern',
    shift_type_id: 1,
    shift_type: { id: 1, name, short_code: null, start_time: start, end_time: end, color },
  };
}

test('scheduleBlockTimeRange: eine Nachtschicht laeuft bis Tagesende', () => {
  const overnight = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '22:00', end: '06:00' })));
  const range = calendarHelpers.scheduleBlockTimeRange(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (overnight)));
  assert(range.start === 22 * 60 && range.end === 24 * 60,
    `Nachtschicht muss am Tagesende enden, nicht rueckwaerts laufen: ${JSON.stringify(range)}`);
});

// #3137: dieselbe Klammerung wie timeRangeForEvent() seit #1323 - nur dass die
// Schicht kein start/end_datetime traegt, sondern den Tag aus date_key und
// die Zeiten aus dem Schichttyp liest.
test('scheduleBlockTimeRange: am Folgetag beginnt die Nachtschicht um Mitternacht und endet mit der Endzeit (#3137)', () => {
  const overnight = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '20:00', end: '04:00' })));
  const folgetag = calendarHelpers.scheduleBlockTimeRange(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (overnight)), '2026-09-07');
  assert(folgetag.start === 0 && folgetag.end === 4 * 60,
    `der Folgetag traegt 00:00-04:00, nicht den Abend: ${JSON.stringify(folgetag)}`);
  const starttag = calendarHelpers.scheduleBlockTimeRange(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (overnight)), '2026-09-06');
  assert(starttag.start === 20 * 60 && starttag.end === 24 * 60,
    `der Starttag laeuft weiter bis Mitternacht: ${JSON.stringify(starttag)}`);
  const ohneTag = calendarHelpers.scheduleBlockTimeRange(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (overnight)));
  assert(ohneTag.start === 20 * 60 && ohneTag.end === 24 * 60,
    'ohne Tag bleibt es bei der alten Rechnung');
});

test('scheduleCrossesMidnight: nur Ende-vor-Start mit Rest nach Mitternacht kreuzt (#3137)', () => {
  const { scheduleCrossesMidnight } = calendarHelpers;
  const nacht = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '20:00', end: '04:00' })));
  const tag = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00' })));
  const bisMitternacht = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '20:00', end: '00:00' })));
  const ganztag = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '08:00' })));
  assert(scheduleCrossesMidnight(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (nacht))) === true,
    '20:00-04:00 kreuzt Mitternacht');
  assert(scheduleCrossesMidnight(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (tag))) === false,
    'eine Tagschicht kreuzt nicht');
  assert(scheduleCrossesMidnight(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (bisMitternacht))) === false,
    'ein Ende auf exakt 00:00 bleibt eintaegig (#804) - sonst stuende ein 30-Minuten-Strich am Folgetag');
  assert(scheduleCrossesMidnight(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (ganztag))) === false,
    'eine Ganztagsschicht (Start == Ende) kreuzt nicht');
});

test('scheduleBlocksOnDay: nur der Schwanz einer Nachtschicht steht am Folgetag (#3137)', () => {
  const { scheduleBlocksOnDay, state } = calendarHelpers;
  const savedEntries = state.scheduleEntries;
  const savedLayer = state.layerSchedule;
  const savedPeople = state.people;
  const savedAssignedToMe = state.assignedToMe;
  try {
    state.layerSchedule = true;
    state.people = new Set();
    state.assignedToMe = false;
    const nacht = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '20:00', end: '04:00' })));
    const tag = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00' })));
    const bisMitternacht = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '20:00', end: '00:00' })));
    state.scheduleEntries = [
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (nacht)),
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (tag)),
      /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (bisMitternacht)),
    ];
    const folgetag = scheduleBlocksOnDay('2026-09-07');
    assert(folgetag.length === 1 && folgetag[0] === state.scheduleEntries[0],
      `am Folgetag steht nur der Schwanz der Nachtschicht: ${folgetag.length} Eintraege`);
    const starttag = scheduleBlocksOnDay('2026-09-06');
    assert(starttag.length === 3, `am Starttag stehen alle drei Schichten: ${starttag.length}`);
  } finally {
    state.scheduleEntries = savedEntries;
    state.layerSchedule = savedLayer;
    state.people = savedPeople;
    state.assignedToMe = savedAssignedToMe;
  }
});

test('scheduleBandLanes: der Schwanz einer Nachtschicht schiebt einen Termin um 02:00 am Folgetag hinter das Band (#3137)', () => {
  const nacht = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '20:00', end: '04:00' })));
  const layout = calendarHelpers.layoutScheduleBlocks([/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (nacht))], '2026-09-07');
  const lanes = calendarHelpers.scheduleBandLanes({ start: 2 * 60, end: 3 * 60 }, [/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (nacht))], layout, '2026-09-07');
  assert(lanes === 1,
    'ein Termin 02:00-03:00 beruehrt den Schwanz (00:00-04:00) und muss eine Spur freilassen - ohne den Tag '
    + `stuende das Band bei 20:00-24:00 und der Termin behaelt die volle Spalte: ${lanes}`);
});

test('layoutScheduleBlocks: gleicher Start, unterschiedliches Ende bekommt zwei Spalten (#1043)', () => {
  const basti = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00', name: 'Schultag Basti' })));
  const emma = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:45', name: 'Schultag Emma' })));
  const layout = calendarHelpers.layoutScheduleBlocks([/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (basti)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (emma))]);
  const a = layout.get(basti);
  const b = layout.get(emma);
  assert(a && b, 'beide Eintraege muessen ein Layout bekommen');
  assert(a.totalCols === 2 && b.totalCols === 2,
    `der gemeldete Fall (08:00-12:00 / 08:00-12:45) muss zwei Spalten teilen: ${a.totalCols}/${b.totalCols}`);
  assert(a.colIndex !== b.colIndex, 'gleich startende, ueberlappende Bloecke duerfen keine gemeinsame Spalte bekommen');
});

test('layoutScheduleBlocks: ein Block, der endet, wo der naechste beginnt, teilt sich eine Spalte (halboffenes Intervall)', () => {
  const first = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '10:00' })));
  const second = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '10:00', end: '12:00' })));
  const layout = calendarHelpers.layoutScheduleBlocks([/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (first)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (second))]);
  assert(layout.get(first).totalCols === 1 && layout.get(second).totalCols === 1,
    'sich beruehrende, aber nicht ueberlappende Bloecke muessen die volle Breite behalten koennen');
});

test('layoutScheduleBlocks: teilweise ueberlappende Bloecke teilen sich eine Gruppe', () => {
  const first = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '10:00' })));
  const second = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '09:00', end: '11:00' })));
  const layout = calendarHelpers.layoutScheduleBlocks([/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (first)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (second))]);
  assert(layout.get(first).totalCols === 2 && layout.get(second).totalCols === 2,
    'schon eine Stunde Ueberschneidung reicht fuer eine gemeinsame Gruppe');
  assert(layout.get(first).colIndex !== layout.get(second).colIndex);
});

test('layoutScheduleBlocks: drei gleichzeitige Schichten bekommen stabile, kollisionsfreie Plaetze', () => {
  const a = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00' })));
  const b = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '11:00' })));
  const c = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '09:00', end: '13:00' })));
  const layout = calendarHelpers.layoutScheduleBlocks([/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (a)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (b)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (c))]);
  const cols = [layout.get(a).colIndex, layout.get(b).colIndex, layout.get(c).colIndex];
  assert(layout.get(a).totalCols === 3 && layout.get(b).totalCols === 3 && layout.get(c).totalCols === 3,
    `drei sich ueberlappende Eintraege muessen sich drei Spalten teilen: ${layout.get(a).totalCols}`);
  assert(new Set(cols).size === 3, `alle drei Spaltenindizes muessen verschieden sein: ${cols}`);
});

test('layoutScheduleBlocks: gleicher Schichttyp und gleiche Zeit bleiben zwei eigene Instanzen (Muster + Extra-Schicht, #1043)', () => {
  const pattern = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00' })));
  const extra = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00' })));
  extra.source = 'extra';
  const layout = calendarHelpers.layoutScheduleBlocks([/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (pattern)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (extra))]);
  assert(layout.get(pattern) && layout.get(extra), 'beide Objekte muessen unabhaengig voneinander auffindbar sein');
  assert(layout.get(pattern).colIndex !== layout.get(extra).colIndex,
    'inhaltsgleiche Eintraege (gleicher Typ, gleiche Zeit, verschiedene Quelle) duerfen sich trotzdem nicht ueberdecken');
});

// R24, Entscheidung E5 a (Critique G1-Kalender-P1-1 c): die Schicht ist ein
// schmales Band vorn in der Spalte, kein spaltenbreiter Block mehr. Lage und
// Breite kommen aus calendar.css (`--band-lane`, `--cal-shift-band`) - das
// Markup traegt nur die Spur, nie eine Spaltenbreite.
test('R24 E5: renderScheduleTimeBlock zeichnet ein Band in Spur 0, ohne Spaltenbreite', () => {
  const html = calendarHelpers.renderScheduleTimeBlock(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00' }))))));
  assert(/class="schedule-time-block"/.test(html), `eigene Form, nicht .week-event/.day-event: ${html}`);
  assert(html.includes('--band-lane:0;'), `ohne Layout Spur 0: ${html}`);
  assert(!/width:|left:/.test(html), `das Band traegt keine Spaltenbreite im Markup: ${html}`);
  assert(/role="button"/.test(html) && /aria-label="Schicht/.test(html), 'das Band ist die Schaltflaeche und traegt den vollen Namen');
});

test('R24 E5: ueberlappende Schichten liegen als Baender in eigenen Spuren (#1043)', () => {
  const basti = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00' })));
  const emma = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:45' })));
  const layout = calendarHelpers.layoutScheduleBlocks([/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (basti)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (emma))]);
  const laneA = calendarHelpers.renderScheduleTimeBlock(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (basti)), layout.get(basti)).match(/--band-lane:(\d+)/)?.[1];
  const laneB = calendarHelpers.renderScheduleTimeBlock(/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (emma)), layout.get(emma)).match(/--band-lane:(\d+)/)?.[1];
  assert(laneA !== undefined && laneB !== undefined && laneA !== laneB,
    `beide Baender brauchen eine eigene Spur, sonst verdeckt eines das andere: ${laneA} vs ${laneB}`);
});

test('R24 E5: ein Termin beginnt hinter den Baendern, die er beruehrt - sonst volle Spalte', () => {
  const basti = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00' })));
  const emma = scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:45' })));
  const blocks = [basti, emma];
  const layout = calendarHelpers.layoutScheduleBlocks(/** @type {CalendarScheduleEntry[]} */ (/** @type {unknown} */ (blocks)));
  const lanes = (from, to) => calendarHelpers.scheduleBandLanes({ start: from * 60, end: to * 60 }, /** @type {CalendarScheduleEntry[]} */ (/** @type {unknown} */ (blocks)), layout);
  assert(lanes(9, 10) === 2, `mitten in beiden Schichten: zwei Baender frei, bekommen ${lanes(9, 10)}`);
  assert(lanes(12.5, 13) === 2, `nur noch Emmas Schicht (Spur 1): zwei Spuren frei, bekommen ${lanes(12.5, 13)}`);
  assert(lanes(13, 14) === 0, `nach den Schichten die volle Spalte, bekommen ${lanes(13, 14)}`);
  assert(lanes(12.75, 13) === 0, 'ein Termin, der beginnt, wo die Schicht endet, beruehrt sie nicht');
  for (const page of [weekPage(), dayPage()]) {
    const [first, second] = select(page, '.schedule-time-block');
    const block = elementOf(page, '[data-id="71"]');
    assert(block.classes.has('week-event') || block.classes.has('day-event'), `der Termin steht neben beiden Schichten: ${block.className}`);
    const start = (/** @type {any} */ el) => px(styleOf(el, 'inset-inline-start'), { percent: 200 });
    const width = px(styleOf(first, 'inline-size'));
    same(width, px(meant(first, 'var(--cal-shift-band)')), 'das Band ist so breit wie --cal-shift-band');
    assert(start(second) >= start(first) + width, `die Spur setzt das Band nebeneinander: ${start(first)} und ${start(second)}, je ${width}px breit`);
    assert(start(block) >= start(second) + width, `der Termin beginnt bei ${start(block)}px, das zweite Band endet bei ${start(second) + width}px`);
    assert(styleOf(first, 'pointer-events') !== 'none', 'das Band nimmt den Tipp selbst (kein Hintergrund mehr)');
  }
  const alone = elementOf(weekPage({ scheduleEntries: [] }), '.week-event[data-id="71"]');
  assert(px(styleOf(alone, 'inset-inline-start'), { percent: 200 }) < 5, 'ohne Schicht behaelt der Termin die volle Spalte');
});

// --------------------------------------------------------
// Schichtplan-Bloecke ueber die echten Ansichts-Aufrufer (#1045 Review-Runde 1)
//
// Die layoutScheduleBlocks()/renderScheduleTimeBlock()-Tests oben beweisen nur,
// dass der Renderer ein mitgegebenes Layout korrekt umsetzt - jeder von ihnen
// holt sich das Layout selbst und reicht es direkt weiter. Keiner prueft, dass
// renderWeekView()/renderDayView() dieses Layout ueberhaupt BERECHNEN und an
// den Renderer WEITERREICHEN. Faellt genau diese Verbindung weg (z.B.
// scheduleLayouts[i].get(entry) durch null ersetzt), bleiben alle bisherigen
// Tests gruen - der urspruengliche Bug (#1043) waere zurueck, obwohl die Suite
// nichts davon meldet. Diese zwei Tests rufen deshalb die echten Aufrufer auf
// und lesen die erzeugten left-Werte aus dem gerenderten HTML.
// --------------------------------------------------------

function fakeDomElement() {
  return {
    addEventListener: () => {},
    getBoundingClientRect: () => ({ height: 1440 }),
    scrollTop: 0,
  };
}

function fakeContainer() {
  let html = '';
  return {
    replaceChildren: () => { html = ''; },
    insertAdjacentHTML: (_position, chunk) => { html += chunk; },
    querySelector: () => fakeDomElement(),
    get html() { return html; },
  };
}

// Seit R24 E5 traegt ein Schichtband seine Spur statt einer Spaltenlage.
function scheduleBlockLefts(html) {
  return [...html.matchAll(/class="schedule-time-block"[^>]*--band-lane:(\d+);/g)].map((m) => m[1]);
}

function withOverlappingScheduleState(extra, fn) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  const previousState = { ...calendarHelpers.state };
  try {
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
    Object.assign(calendarHelpers.state, {
      cursor: '2026-09-07',
      today: '2026-09-07',
      weekStart: 1,
      scheduleDisplay: 'blocks',
      layerSchedule: true,
      assignedToMe: false,
      people: new Set(),
      events: [],
      tasks: [],
      holidays: [],
      users: [],
      scheduleEntries: [
        scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00', name: 'Schultag Basti' }))),
        scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:45', name: 'Schultag Emma' }))),
      ].map((entry) => ({ ...entry, date_key: '2026-09-07' })),
      ...extra,
    });
    fn();
  } finally {
    Object.assign(calendarHelpers.state, previousState);
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  }
}

test('renderWeekView: zwei ueberlappende Schichten am selben Tag bekommen unterschiedliche left-Werte (#1045)', () => {
  withOverlappingScheduleState({}, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const lefts = scheduleBlockLefts(container.html);
    assert(lefts.length === 2, `die Wochenansicht muss beide ueberlappenden Bloecke rendern: ${lefts.length}`);
    assert(lefts[0] !== lefts[1],
      `renderWeekView() muss das berechnete Layout an renderScheduleTimeBlock() weiterreichen, sonst liegen `
      + `beide Bloecke deckungsgleich uebereinander (#1043): ${lefts}`);
  });
});

test('R24 E5: renderWeekView reicht die Baender an den Termin weiter, der sie beruehrt', () => {
  const ev = (id, from, to) => ({ id, title: `T${id}`, start_datetime: `2026-09-07T${from}:00`, end_datetime: `2026-09-07T${to}:00`, all_day: 0, assigned_users: [] });
  withOverlappingScheduleState({ events: [ev(901, '09:00', '10:00'), ev(902, '15:00', '16:00')] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const block = (id) => container.html.match(new RegExp(`class="week-event" data-id="${id}"[\\s\\S]*?style="([^"]*)"`))?.[1] ?? '';
    assert(/--band-lanes:2;/.test(block(901)), `09:00 liegt in beiden Schichten: ${block(901)}`);
    assert(/inset-inline-start:calc\(var\(--band-inset\)/.test(block(901)), `und beginnt hinter den Baendern: ${block(901)}`);
    assert(!/--band-lanes/.test(block(902)) && /width:calc\(100% - 4px\)/.test(block(902)),
      `15:00 beruehrt keine Schicht und behaelt die volle Spalte: ${block(902)}`);
  });
});

test('renderDayView: zwei ueberlappende Schichten am selben Tag bekommen unterschiedliche left-Werte (#1045)', () => {
  withOverlappingScheduleState({}, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const lefts = scheduleBlockLefts(container.html);
    assert(lefts.length === 2, `die Tagesansicht muss beide ueberlappenden Bloecke rendern: ${lefts.length}`);
    assert(lefts[0] !== lefts[1],
      `renderDayView() muss das berechnete Layout an renderScheduleTimeBlock() weiterreichen, sonst liegen `
      + `beide Bloecke deckungsgleich uebereinander (#1043): ${lefts}`);
  });
});

// Der Ganztags-Balken ist EIN Baustein fuer Woche und Tag; nur die
// Tagesansicht bittet um die Glocke. Gemessen an beiden echten Aufrufern.
test('Glocke: am Ganztags-Balken in der Tagesansicht, nicht in der Wochenansicht (#3131)', () => {
  const ganztags = {
    id: 5102, title: 'Zahnarzt', all_day: 1, assigned_users: [], has_reminder: true,
    start_datetime: '2026-09-07', end_datetime: '2026-09-07',
  };
  for (const { view, render, bell } of [
    { view: 'Tag', render: calendarHelpers.renderDayView, bell: true },
    { view: 'Woche', render: calendarHelpers.renderWeekView, bell: false },
  ]) {
    withOverlappingScheduleState({ scheduleEntries: [], events: [ganztags] }, () => {
      const container = fakeContainer();
      render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
      // Ohne die Seitenspalte: deren Agenda-Zeilen haben ihre eigene Regel.
      const grid = container.html.split('<aside class="day-rail"')[0];
      assert(glyphsBeforeTitle(grid, 'Zahnarzt').bell === bell,
        `${view}: ${bell ? 'die Glocke fehlt am Ganztags-Balken' : 'der Ganztags-Balken darf keine Glocke tragen'}`);
    });
  }
});

// --------------------------------------------------------
// Tagesansicht am Desktop: die Folgetage als Seitenspalte (Critique R16,
// 2026-10-05). Der Tag war eine einzelne 932px breite Spalte; ab der
// Split-Schwelle stehen rechts die naechsten sieben Tage als Agenda-Zeilen.
// --------------------------------------------------------

test('Tagesansicht: laedt die sieben Folgetage mit, die die Seitenspalte zeigt', () => {
  const { from, to } = calendarHelpers.getRangeForView('day', '2026-03-28');
  assert(from === '2026-03-28', `der Tag selbst bleibt der Anfang: ${from}`);
  assert(to === '2026-04-04', `sieben Folgetage, auch ueber die Monatsgrenze: ${to}`);
});

test('renderDayView: die Seitenspalte zeigt Folgetage mit Eintrag als Agenda-Zeilen, nie den Tag selbst', () => {
  const schicht = (tag, name) => ({ ...scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '08:00', end: '12:00', name }))), date_key: tag });
  withOverlappingScheduleState({
    scheduleEntries: [schicht('2026-09-07', 'Heute'), schicht('2026-09-09', 'Uebermorgen'), schicht('2026-09-15', 'Zu weit')],
  }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const [grid, rail] = container.html.split('<aside class="day-rail"');
    assert(rail, 'die Tagesansicht traegt eine Seitenspalte (.day-rail)');
    assert(/<div class="day-layout">\s*<div class="day-view">/.test(grid), 'Raster und Spalte stehen in EINER Huelle (.day-layout)');
    assert(/class="section-title-link day-rail__more"/.test(rail), 'der Titel ist der Weg in die Agenda');
    assert((rail.match(/class="agenda-day"/g) || []).length === 1, 'nur Tage mit Eintrag bekommen einen Kopf');
    assert(rail.includes('Uebermorgen'), 'ein Eintrag in zwei Tagen steht in der Spalte');
    assert(!rail.includes('Heute'), 'der gezeigte Tag steht im Raster, nicht noch einmal daneben');
    assert(!rail.includes('Zu weit'), 'nach sieben Tagen ist Schluss');
  });
  withOverlappingScheduleState({ scheduleEntries: [] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const rail = container.html.split('<aside class="day-rail"')[1] ?? '';
    assert(/agenda-day__empty/.test(rail), 'eine leere Spanne sagt, dass sie leer ist');
    assert(!/class="agenda-day"/.test(rail));
  });
});

test('Tagesansicht: die Seitenspalte gibt es erst ab der Split-Schwelle der Modulflaeche', () => {
  const rules = [...eachRule(calendarCss)];
  const base = rules.find((r) => r.selector.trim() === '.day-rail' && !r.at.length);
  assert(/display:\s*none/.test(base?.body ?? ''), 'unter der Schwelle (mobil) ist die Spalte ausgeblendet');
  const wide = (r) => r.at.some((a) => /@container module-surface \(min-width:\s*65rem\)/.test(a));
  const shown = rules.find((r) => r.selector.trim() === '.day-rail' && wide(r));
  assert(/display:\s*block/.test(shown?.body ?? ''), 'ab 65rem Modulflaeche steht sie');
  const layout = rules.find((r) => r.selector.trim() === '.day-layout' && wide(r));
  assert(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s*var\(--layout-rail-min\)/.test(layout?.body ?? ''),
    'Stundenraster flexibel, Spalte auf --layout-rail-min');
  const src = calendarSource();
  assert(/classList\.toggle\('app-page--columns', state\.view === 'day'\)/.test(src),
    'nur die Tagesansicht macht die Seitenwurzel zum Container der Spalte');
});

// --------------------------------------------------------
// Kurze Termine ueber Mitternacht (#1313, aus Diskussion #1081)
//
// isAllDayLike() fragte ueber isMultiDayEvent() nur nach VERSCHIEDENEN
// Kalendertagen. Ein Termin 22:00-01:30 beruehrt zwei Tage und wurde dadurch
// als Chip ohne Uhrzeit in die Ganztags-Zeile BEIDER Tage gelegt -
// dreieinhalb Abendstunden sahen aus wie zwei ganze Tage, und die 90 Minuten
// nach Mitternacht standen nirgends da, wo jemand sie sucht.
//
// Die Laenge entscheidet jetzt mit: unter 24 Stunden geht der Termin ins
// Zeitraster beider Tage, an der Tagesgrenze geklammert (Tag 1 ab Startzeit
// bis Mitternacht, Tag 2 ab Mitternacht bis Endzeit) - dieselbe Arithmetik,
// die scheduleBlockTimeRange() fuer eine Nachtschicht laengst faehrt. Ab
// 24 Stunden bleibt der Termin bewusst in der Ganztags-Zeile, und die Agenda
// gibt unveraendert start/middle/end aus.
//
// Gemessen wird in der ANZEIGEZONE (localDate/localTime), nicht im UTC-Tag:
// der Fall mit zwei Instants weiter unten hat EINEN UTC-Tag und ZWEI lokale
// Tage. Eine Umsetzung ueber toISOString().slice(0, 10) faellt genau dort
// durch - deshalb nagelt "test:calendar" die Zone auf Europe/Berlin fest.
// --------------------------------------------------------

// Die Anzeigezone gehoert an den TEST, nicht an den Prozess (PR #1323,
// Befund 2). `setDisplayTimeZone()` ist der Weg, den ein Haushalt wirklich
// geht - dieselbe API, die die Seite selbst befragt, und ueber DENSELBEN
// Spezifizierer importiert wie calendar.js: ueber den Repo-Pfad waere es eine
// zweite Modulinstanz mit eigenem Zonen-Cache, und der Test liefe an seinem
// Gegenstand vorbei (Hausmuster: test-meals.js, test-dashboard.js).
//
// Vorher nagelte das npm-Skript `TZ=Europe/Berlin` fuer die GANZE Suite fest.
// Der Pin trug den einen Fall, der ihn braucht, deckte aber jede kuenftige
// Zonenabhaengigkeit der uebrigen Tests dieser Datei mit zu.
const { setDisplayTimeZone, displayTimeZone } = await import('/shared/timezone.ts');

function withDisplayTimeZone(zone, fn) {
  const zuvor = displayTimeZone();
  try { setDisplayTimeZone(zone); fn(); }
  finally { setDisplayTimeZone(zuvor); }
}

const shortOvernight = { start_datetime: '2026-06-14T22:00', end_datetime: '2026-06-15T01:30', all_day: 0 };

test('isAllDayLike: 22:00 bis 01:30 am Folgetag bleibt im Zeitraster (#1313)', () => {
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (shortOvernight))) === false,
    'dreieinhalb Stunden ueber Mitternacht sind kein Ganztags-Balken ueber zwei Tage');
});

test('isAllDayLike: 14:00 bis 11:00 zwei Tage spaeter (45 h) bleibt in der Ganztags-Zeile (#1313)', () => {
  const ev = { start_datetime: '2026-06-14T14:00', end_datetime: '2026-06-16T11:00', all_day: 0 };
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === true,
    'ab 24 Stunden bleibt der durchgehende Balken - die Entscheidung aus dem Faden, festgenagelt');
});

test('isAllDayLike: die 24-Stunden-Grenze von unten und von oben (#1313)', () => {
  const knappDrunter = { start_datetime: '2026-06-14T23:30', end_datetime: '2026-06-15T23:29', all_day: 0 };
  const genau        = { start_datetime: '2026-06-14T23:30', end_datetime: '2026-06-15T23:30', all_day: 0 };
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (knappDrunter))) === false, '23 h 59 min gehoeren ins Zeitraster');
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (genau))) === true, 'exakt 24 h gehoeren in die Ganztags-Zeile');
});

test('isAllDayLike: die Grenze ist WANDUHRZEIT, auch in der Nacht der Zeitumstellung (#1313)', () => {
  // Nacht auf den 29.03.2026, Europe/Berlin: um 02:00 springt die Uhr auf
  // 03:00, die Nacht hat 23 echte Stunden. Das Raster zeigt trotzdem 24
  // Sprossen, und die Termine stehen an ihrer Wanduhrzeit - also entscheidet
  // die Wanduhr, nicht die verstrichene Zeit.
  const nacht = { start_datetime: '2026-03-28T22:00', end_datetime: '2026-03-29T01:30', all_day: 0 };
  const rundeUm = { start_datetime: '2026-03-28T23:30', end_datetime: '2026-03-29T23:30', all_day: 0 };
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (nacht))) === false, 'dreieinhalb Stunden bleiben dreieinhalb Stunden');
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (rundeUm))) === true,
    '23:30 bis 23:30 sind auf der Wanduhr 24 Stunden, auch wenn nur 23 vergangen sind');
});

test('isAllDayLike: 22:00 bis exakt 00:00 bleibt eintaegig (#804 regressiert nicht)', () => {
  const ev = { start_datetime: '2026-06-14T22:00', end_datetime: '2026-06-15T00:00', all_day: 0 };
  assert(calendarHelpers.eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-14', 'eventEndDate() zieht das Ende einen Tag zurueck');
  assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === false, 'damit ist der Termin eintaegig');
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === false, 'und bleibt im Zeitraster');
});

test('isAllDayLike: ein Nacht-Termin mit EINEM UTC-Tag und ZWEI Anzeigetagen (#1313)', () => {
  // Haushalt auf Europe/Berlin, im Sommer (+02:00): 2026-06-14T20:00Z ist dort
  // der 14. um 22:00, 2026-06-14T23:30Z der 15. um 01:30. Beide Zeitpunkte
  // liegen im UTC-Tag 2026-06-14 - wer den Tag aus toISOString().slice(0, 10)
  // nimmt, sieht hier EINEN Tag und stellt die Laengenfrage nie.
  //
  // Die Zone steht am Test, nicht an der Prozessumgebung: so faellt dieser Fall
  // durch, egal wo der Testlaeufer steht.
  withDisplayTimeZone('Europe/Berlin', () => {
    const ev = { start_datetime: '2026-06-14T20:00:00Z', end_datetime: '2026-06-14T23:30:00Z', all_day: 0 };
    assert(new Date(ev.start_datetime).toISOString().slice(0, 10) === new Date(ev.end_datetime).toISOString().slice(0, 10),
      'Vorbedingung dieses Falls: beide Zeitpunkte liegen im selben UTC-Tag');
    assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === true, 'in der Anzeigezone sind es zwei Kalendertage');
    assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === false, 'und trotzdem nur dreieinhalb Stunden - also Zeitraster');
  });
});

test('die Tagesgrenze folgt der ANZEIGEZONE und verschiebt sich mit ihr (PR #1323, Befund 2)', () => {
  // Eine feste Zone allein belegt nichts: ohne einen Fall, in dem der Tag mit
  // der Zone WANDERT, waere die Suite in einer Zone gruen und wuerde den Fehler
  // in jeder anderen verstecken. Dieselben zwei Zeitpunkte, drei Haushalte:
  //   Europe/Berlin (+02:00): 14. 22:00 bis 15. 01:30 - ZWEI Kalendertage
  //   UTC:                    14. 20:00 bis 14. 23:30 - EIN Kalendertag
  //   Pacific/Kiritimati (+14:00): 15. 10:00 bis 15. 13:30 - EIN Kalendertag,
  //                           und zwar ein anderer als in UTC
  const ev = { start_datetime: '2026-06-14T20:00:00Z', end_datetime: '2026-06-14T23:30:00Z', all_day: 0 };
  const { eventEndDate } = calendarHelpers;

  withDisplayTimeZone('Europe/Berlin', () => {
    assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-15', `Berlin: Endtag der 15., erhalten ${eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)))}`);
    assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === true, 'Berlin: zwei Kalendertage');
    assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === false, 'Berlin: dreieinhalb Stunden gehoeren ins Zeitraster');
    assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-15') === 'end', 'Berlin: der 15. ist der Endtag');
  });

  withDisplayTimeZone('UTC', () => {
    assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-14', `UTC: Endtag der 14., erhalten ${eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)))}`);
    assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === false, 'UTC: EIN Kalendertag - die Tagesgrenze ist mitgewandert');
    assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-14') === 'single', 'UTC: ein gewoehnlicher Termin des 14.');
  });

  withDisplayTimeZone('Pacific/Kiritimati', () => {
    assert(eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-15', `Kiritimati: Endtag der 15., erhalten ${eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)))}`);
    assert(isMultiDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === false, 'Kiritimati: EIN Kalendertag, naemlich der 15.');
    assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-06-15') === 'single', 'Kiritimati: ein gewoehnlicher Termin des 15.');
  });
});

test('agendaSegmentKind: der kurze Nacht-Termin gibt unveraendert start/end aus (#1313)', () => {
  assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (shortOvernight)), '2026-06-14') === 'start', 'Tag 1 bleibt start');
  assert(agendaSegmentKind(/** @type {CalendarEvent} */ (/** @type {unknown} */ (shortOvernight)), '2026-06-15') === 'end',   'Tag 2 bleibt end');
});

// --------------------------------------------------------
// ... und dasselbe ueber die echten Ansichts-Aufrufer. Ein Unit-Test auf dem
// Praedikat allein bliebe gruen, waehrend nichts es anders aufruft: erst
// renderWeekView()/renderDayView() zeigen, ob der Termin wirklich im Raster
// landet und ob seine Spanne am Tagesrand geklammert wird.
// --------------------------------------------------------

function overnightEvent() {
  return {
    id: 4131, title: 'Sommerfest', all_day: 0, assigned_users: [],
    start_datetime: '2026-06-14T22:00', end_datetime: '2026-06-15T01:30',
  };
}

function morningEvent() {
  return {
    id: 4132, title: 'Fruehstueck', all_day: 0, assigned_users: [],
    start_datetime: '2026-06-15T09:00', end_datetime: '2026-06-15T10:00',
  };
}

// Wochenstart Sonntag, damit Sonntag der 14. und Montag der 15. in DERSELBEN
// gerenderten Woche liegen - sonst waere der Starttag gar nicht im Bild.
function withOvernightState(extra, fn) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  const previousState = { ...calendarHelpers.state };
  try {
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
    Object.assign(calendarHelpers.state, {
      cursor: '2026-06-15',
      today: '2026-06-15',
      weekStart: 0,
      scheduleDisplay: 'compact',
      layerSchedule: false,
      layerBirthdays: true,
      layerHolidays: false,
      layerSchool: false,
      layerWaste: false,
      assignedToMe: false,
      people: new Set(),
      hiddenSources: new Set(),
      events: [],
      tasks: [],
      holidays: [],
      users: [],
      scheduleEntries: [],
      ...extra,
    });
    fn();
  } finally {
    Object.assign(calendarHelpers.state, previousState);
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  }
}

// Der Abschnitt einer Wochenspalte, von ihrem data-date bis zur naechsten.
function weekColumnHtml(html, dayStr) {
  const marker = `class="week-view__col" data-date="${dayStr}"`;
  const from = html.indexOf(marker);
  if (from === -1) return '';
  const next = html.indexOf('class="week-view__col" data-date="', from + marker.length);
  return html.slice(from, next === -1 ? undefined : next);
}

const TIMED_BLOCK_RE = /class="(week|day)-event[^"]*" data-id="(\d+)"\s+style="top:([^;]+);height:([^;]+);inset-inline-start:([^;]+);width:([^;"]+);/g;

function timedBlocks(html) {
  return [...html.matchAll(TIMED_BLOCK_RE)].map((m) => ({
    id: Number(m[2]), top: m[3], height: m[4], width: m[6],
  }));
}

const { hourOffset } = calendarHelpers;

test('renderWeekView: der kurze Nacht-Termin steht als Zeitblock in BEIDEN Spalten und in keiner Ganztags-Zelle (#1313)', () => {
  withOvernightState({ events: [overnightEvent()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const html = container.html;

    const alldayRow = html.slice(0, html.indexOf('week-view__scroll'));
    assert(!alldayRow.includes('class="allday-event"'),
      'der Termin darf in keiner Ganztags-Zelle mehr stehen - genau das war der gemeldete Fehler');

    const tagEins = timedBlocks(weekColumnHtml(html, '2026-06-14'));
    const tagZwei = timedBlocks(weekColumnHtml(html, '2026-06-15'));
    assert(tagEins.length === 1 && tagEins[0].id === 4131,
      `der 14. muss genau einen Zeitblock zeigen: ${JSON.stringify(tagEins)}`);
    assert(tagZwei.length === 1 && tagZwei[0].id === 4131,
      `der 15. muss genau einen Zeitblock zeigen: ${JSON.stringify(tagZwei)}`);

    assert(tagEins[0].top === hourOffset(22 * 60), `Tag 1 beginnt um 22:00: ${tagEins[0].top}`);
    assert(tagEins[0].height === `calc(${hourOffset(2 * 60)} - 2px)`,
      `Tag 1 laeuft zwei Stunden bis Mitternacht, nicht weiter und nicht kuerzer: ${tagEins[0].height}`);
    assert(tagZwei[0].top === hourOffset(0), `Tag 2 beginnt um Mitternacht: ${tagZwei[0].top}`);
    assert(tagZwei[0].height === `calc(${hourOffset(90)} - 2px)`,
      `Tag 2 laeuft 90 Minuten bis 01:30: ${tagZwei[0].height}`);
  });
});

test('renderDayView: am Starttag laeuft der Nacht-Termin von 22:00 bis Mitternacht (#1313)', () => {
  withOvernightState({ cursor: '2026-06-14', events: [overnightEvent()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const html = container.html;
    assert(!html.includes('class="allday-event"'), 'kein Ganztags-Chip mehr in der Tagesansicht');
    const bloecke = timedBlocks(html);
    assert(bloecke.length === 1 && bloecke[0].id === 4131,
      `die Tagesansicht muss den Termin als Zeitblock zeigen: ${JSON.stringify(bloecke)}`);
    assert(bloecke[0].top === hourOffset(22 * 60), `Beginn 22:00: ${bloecke[0].top}`);
    assert(bloecke[0].height === `calc(${hourOffset(2 * 60)} - 4px)`,
      `Ende an der Tagesgrenze, also zwei Stunden hoch: ${bloecke[0].height}`);
  });
});

test('renderDayView: am zweiten Tag endet der Nacht-Termin um 01:30 (#1313)', () => {
  withOvernightState({ cursor: '2026-06-15', events: [overnightEvent(), morningEvent()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const bloecke = timedBlocks(container.html);
    assert(bloecke.length === 2, `beide Termine gehoeren ins Raster: ${JSON.stringify(bloecke)}`);
    const nacht = bloecke.find((b) => b.id === 4131);
    const morgen = bloecke.find((b) => b.id === 4132);
    assert(nacht && morgen, 'Nacht-Termin und Fruehstueck muessen beide gerendert sein');
    assert(/** @type {NonNullable<typeof nacht>} */ (nacht).top === hourOffset(0), `der Nacht-Termin beginnt um Mitternacht: ${/** @type {NonNullable<typeof nacht>} */ (nacht).top}`);
    assert(/** @type {NonNullable<typeof nacht>} */ (nacht).height === `calc(${hourOffset(90)} - 4px)`,
      `er endet um 01:30, nicht irgendwo im Abend: ${/** @type {NonNullable<typeof nacht>} */ (nacht).height}`);
  });
});

// Eigener Test statt fuenfte Zusicherung im vorigen (PR #1323): dort warf die
// Hoehen-Zusicherung darueber immer zuerst, die Spaltenkosten kamen nie an die
// Reihe. Was nicht rot werden kann, belegt nichts.
test('renderDayView: der Nacht-Block kostet den Vormittag keine Spalte (#1313)', () => {
  withOvernightState({ cursor: '2026-06-15', events: [overnightEvent(), morningEvent()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const bloecke = timedBlocks(container.html);
    const nacht = bloecke.find((b) => b.id === 4131);
    const morgen = bloecke.find((b) => b.id === 4132);
    assert(nacht && morgen, `Vorbedingung: beide Termine muessen gerendert sein: ${JSON.stringify(bloecke)}`);
    // Die Spaltenkosten sind das ganze Argument der Entscheidung: weil der
    // Block um Mitternacht endet, ueberlappt er den Vormittag nicht - beide
    // Termine behalten die volle Breite (totalCols === 1).
    assert(/** @type {NonNullable<typeof nacht>} */ (nacht).width === 'calc(100% - 14px)' && /** @type {NonNullable<typeof morgen>} */ (morgen).width === 'calc(100% - 14px)',
      `der Nacht-Block darf die Ueberlappungs-Gruppe des Vormittags nicht aufziehen: ${/** @type {NonNullable<typeof nacht>} */ (nacht).width} / ${/** @type {NonNullable<typeof morgen>} */ (morgen).width}`);
  });
});

// --------------------------------------------------------
// #3137: dasselbe fuer Schichten - eine Nachtschicht 20:00-04:00 stand nur
// am Starttag im Raster (bis Mitternacht gekappt), am Folgetag gar nicht.
// Die Schicht kennt das Kreuzen laengst (shiftTimeText "+1"), nur die
// Zeichnung stoppte. Der Fix spiegelt #1323: scheduleBlocksOnDay() traegt
// den Schwanz in den Folgetag, scheduleBlockTimeRange() klammert ihn dort
// an 00:00 bis Endzeit.
// --------------------------------------------------------

function overnightShiftEntry() {
  return {
    user_id: null,
    date_key: '2026-06-14',
    source: 'pattern',
    shift_type_id: 1,
    shift_type: { id: 1, name: 'Nachtschicht', short_code: 'N', start_time: '20:00', end_time: '04:00', color: '#3B82F6' },
  };
}

const SCHEDULE_BLOCK_RE = /class="schedule-time-block"[^>]*style="top:([^;]+);height:([^;]+);/g;

/** @param {string} html */
function scheduleBlocks(html) {
  return [...html.matchAll(SCHEDULE_BLOCK_RE)].map((m) => ({ top: m[1], height: m[2] }));
}

test('renderWeekView: die Nachtschicht steht als Zeitblock in BEIDEN Spalten, an der Tagesgrenze geklammert (#3137)', () => {
  withOvernightState({ layerSchedule: true, scheduleDisplay: 'blocks', scheduleEntries: [overnightShiftEntry()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const html = container.html;

    const tagEins = scheduleBlocks(weekColumnHtml(html, '2026-06-14'));
    const tagZwei = scheduleBlocks(weekColumnHtml(html, '2026-06-15'));
    assert(tagEins.length === 1,
      `der 14. muss genau einen Schichtblock zeigen: ${JSON.stringify(tagEins)}`);
    assert(tagZwei.length === 1,
      `der 15. muss genau einen Schichtblock zeigen - vorher stand hier nichts: ${JSON.stringify(tagZwei)}`);

    assert(tagEins[0].top === hourOffset(20 * 60), `Tag 1 beginnt um 20:00: ${tagEins[0].top}`);
    assert(tagEins[0].height === `calc(${hourOffset(4 * 60)} - 2px)`,
      `Tag 1 laeuft vier Stunden bis Mitternacht: ${tagEins[0].height}`);
    assert(tagZwei[0].top === hourOffset(0), `Tag 2 beginnt um Mitternacht: ${tagZwei[0].top}`);
    assert(tagZwei[0].height === `calc(${hourOffset(4 * 60)} - 2px)`,
      `Tag 2 laeuft vier Stunden bis 04:00: ${tagZwei[0].height}`);
  });
});

test('renderDayView: am Folgetag steht die Nachtschicht von 00:00 bis 04:00 im Raster (#3137)', () => {
  withOvernightState({ cursor: '2026-06-15', layerSchedule: true, scheduleDisplay: 'blocks', scheduleEntries: [overnightShiftEntry()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const bloecke = scheduleBlocks(container.html);
    assert(bloecke.length === 1, `die Tagesansicht muss den Schwanz als Zeitblock zeigen: ${JSON.stringify(bloecke)}`);
    assert(bloecke[0].top === hourOffset(0), `Beginn um Mitternacht: ${bloecke[0].top}`);
    assert(bloecke[0].height === `calc(${hourOffset(4 * 60)} - 2px)`,
      `Ende um 04:00, also vier Stunden hoch: ${bloecke[0].height}`);
  });
});

test('renderDayView: neben dem Schwanz einer Nachtschicht steht kein "Nichts geplant"-Hinweis (#3137)', () => {
  // Der Leer-Hinweis fragte nur die Eintraege DES Tages (schedule.length).
  // Am Folgetag mit nur dem Schwanz stand er neben dem Block um 00:00-04:00.
  withOvernightState({ cursor: '2026-06-15', layerSchedule: true, scheduleDisplay: 'blocks', scheduleEntries: [overnightShiftEntry()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    assert(scheduleBlocks(container.html).length === 1, 'der Schwanz steht als Block im Raster');
    assert(!container.html.includes('id="day-empty-hint"'), 'ein Tag mit einem Schichtblock ist nicht leer');
  });
  // Gegenprobe: zwei Tage spaeter ist der Tag wirklich leer.
  withOvernightState({ cursor: '2026-06-16', layerSchedule: true, scheduleDisplay: 'blocks', scheduleEntries: [overnightShiftEntry()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    assert(container.html.includes('id="day-empty-hint"'), 'ohne Block und ohne Eintrag bleibt der Hinweis');
  });
});

const { loadRange } = await import('../public/pages/calendar/data.ts');

/**
 * loadRange() gegen einen api-Stub, der auf /schedule/entries `schedule`
 * antwortet und sonst leer. Gibt die Pfade zurueck; der Zustand bleibt fuer
 * `check` stehen und wird danach zurueckgesetzt.
 * @param {{ view: CalendarView, cursor: string, weekStart: number }} at
 * @param {{ entries: unknown[], warnings: unknown[] }} schedule
 * @param {(requests: string[]) => void} check
 */
async function loadScheduleRange(at, schedule, check) {
  const host = /** @type {{ __apiStub?: unknown, window?: unknown }} */ (/** @type {unknown} */ (globalThis));
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = host.window;
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousState = { ...calendarHelpers.state };
  /** @type {string[]} */
  const requests = [];
  try {
    host.window = { matchMedia: () => ({ matches: false }), yuvomi: { isModuleDisabled: () => false } };
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
    Object.assign(calendarHelpers.state, {
      view: at.view, cursor: at.cursor, today: at.cursor, weekStart: at.weekStart,
      layerSchedule: true, scheduleDisplay: 'blocks', layerHolidays: false, layerSchool: false, layerWaste: false,
      assignedToMe: false, people: new Set(), hiddenSources: new Set(), users: [],
    });
    host.__apiStub = { get: async (/** @type {string} */ path) => {
      requests.push(String(path));
      return String(path).startsWith('/schedule/entries') ? { data: schedule } : { data: [] };
    } };
    const { from, to } = calendarHelpers.getRangeForView(at.view, at.cursor);
    await loadRange(from, to);
    check(requests);
  } finally {
    delete host.__apiStub;
    if (savedNav) Object.defineProperty(globalThis, 'navigator', savedNav); else delete /** @type {{ navigator?: unknown }} */ (/** @type {unknown} */ (globalThis)).navigator;
    if (hadWindow) host.window = previousWindow; else delete host.window;
    Object.assign(calendarHelpers.state, previousState);
  }
}

// Der Schwanz braucht die Schicht des VORTAGS. Die Tagesansicht laedt ab
// ihrem Tag, die Woche ab ihrem ersten Tag: ohne den Vortag im Abruf fehlte
// der Schwanz in der Tagesansicht immer und in der Woche in der ersten
// Spalte (Schicht am Sonntag, Woche ab Montag). Die Render-Tests oben setzen
// state.scheduleEntries von Hand und sahen das nicht.
await test('loadRange(): die Schichten kommen ab dem Vortag, vom Vortag bleibt nur die Nachtschicht (#3137)', async () => {
  const early = { ...overnightShiftEntry(), shift_type_id: 2, shift_type: { id: 2, name: 'Fruehschicht', short_code: 'F', start_time: '06:00', end_time: '14:00', color: '#10B981' } };
  const schedule = {
    entries: [overnightShiftEntry(), early],
    warnings: [{ user_id: 1, date_key: '2026-06-14', pattern_ids: [1, 2] }],
  };
  for (const at of [
    { view: /** @type {CalendarView} */ ('day'), cursor: '2026-06-15', weekStart: 1 },
    { view: /** @type {CalendarView} */ ('week'), cursor: '2026-06-17', weekStart: 1 },
  ]) {
    await loadScheduleRange(at, schedule, (requests) => {
      const path = requests.find((p) => p.startsWith('/schedule/entries')) ?? '';
      assert(path.includes('from=2026-06-14&'), `${at.view}: die Schichten muessen ab dem Vortag geladen werden, gefragt wurde ${path}`);
      const shown = calendarHelpers.state.scheduleEntries.map((e) => e.shift_type?.id);
      assert(shown.length === 1 && shown[0] === 1, `${at.view}: vom Vortag bleibt nur die Nachtschicht, nicht ${JSON.stringify(shown)}`);
      assert(calendarHelpers.state.scheduleWarnings.length === 0, `${at.view}: eine Ueberlappung am unsichtbaren Vortag ist keine Warnung des Zeitraums`);
      const container = fakeContainer();
      const render = at.view === 'day' ? calendarHelpers.renderDayView : calendarHelpers.renderWeekView;
      render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
      assert(scheduleBlocks(container.html).length === 1, `${at.view}: der Schwanz steht als Block in der ersten Spalte`);
    });
  }
});

test('renderDayView: am Starttag laeuft die Nachtschicht von 20:00 bis Mitternacht (#3137)', () => {
  withOvernightState({ cursor: '2026-06-14', layerSchedule: true, scheduleDisplay: 'blocks', scheduleEntries: [overnightShiftEntry()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const bloecke = scheduleBlocks(container.html);
    assert(bloecke.length === 1, `die Tagesansicht muss die Schicht als Zeitblock zeigen: ${JSON.stringify(bloecke)}`);
    assert(bloecke[0].top === hourOffset(20 * 60), `Beginn 20:00: ${bloecke[0].top}`);
    assert(bloecke[0].height === `calc(${hourOffset(4 * 60)} - 2px)`,
      `Ende an der Tagesgrenze, also vier Stunden hoch: ${bloecke[0].height}`);
  });
});

// Zwei Vorkommen DERSELBEN Serie treffen sich an einem Tag. Vor #1313 konnte das
// nicht passieren: jeder Termin ueber Mitternacht ging in die Ganztags-Zeile und
// erreichte layoutOverlaps() nie. Seit der Fix nur noch Termine ab 24 h dort
// laesst, kommt eine TAEGLICHE Nachtschicht ins Raster - und dann liegen am
// 15. zwei Vorkommen: der geklammerte Schwanz vom 14. (00:00-01:30) und der Kopf
// vom 15. (22:00-24:00).
//
// `expandRecurringEvents()` gibt keinem Vorkommen eine eigene id
// (server/services/calendar-events.js: `{ ...event, start_datetime, end_datetime }`,
// kein id-Ueberschreiben), also tragen beide die id der Serie. Mit `ev.id` als
// Schluessel schreibt der zweite Platz den ersten still tot.
//
// Der Schichtplan drei Funktionen weiter hatte dieses Problem schon und hat es
// anders geloest: `layoutScheduleBlocks()` nimmt das Eintrags-OBJEKT als
// Schluessel (#1043, Muster + Extra-Schicht). Genau das gilt jetzt auch hier.
test('layoutOverlaps: zwei Vorkommen derselben Serie an einem Tag bekommen eigene Plaetze (#1323)', () => {
  const nachtschicht = (start, end) => ({
    id: 4200, title: 'Nachtschicht', all_day: 0, assigned_users: [],
    start_datetime: start, end_datetime: end,
  });
  const schwanz = nachtschicht('2026-06-14T22:00', '2026-06-15T01:30');
  const kopf    = nachtschicht('2026-06-15T22:00', '2026-06-16T01:30');
  const anruf = {
    id: 4201, title: 'Anruf', all_day: 0, assigned_users: [],
    start_datetime: '2026-06-15T01:00', end_datetime: '2026-06-15T02:00',
  };

  const layout = calendarHelpers.layoutOverlaps([/** @type {CalendarEvent} */ (/** @type {unknown} */ (schwanz)), /** @type {CalendarEvent} */ (/** @type {unknown} */ (anruf)), /** @type {CalendarEvent} */ (/** @type {unknown} */ (kopf))], '2026-06-15');

  assert(layout.size === 3,
    'drei sichtbare Bloecke brauchen drei Plaetze - mit der Serien-id als Schluessel '
    + `tragen Schwanz und Kopf denselben, und der spaetere gewinnt: ${layout.size}`);

  assert(layout.get(schwanz)?.totalCols === 2 && layout.get(anruf)?.totalCols === 2,
    'der Schwanz (00:00-01:30) ueberlappt den Anruf (01:00-02:00), beide teilen sich die Breite: '
    + `${JSON.stringify([layout.get(schwanz), layout.get(anruf)])}`);
  assert(layout.get(schwanz).colIndex !== layout.get(anruf).colIndex,
    'zwei ueberlappende Bloecke duerfen nicht deckungsgleich uebereinander liegen');

  assert(layout.get(kopf)?.totalCols === 1,
    'der Kopf (22:00-24:00) ueberlappt nichts und bleibt volle Breite - genau dieser Wert '
    + `hat vorher den des Schwanzes ueberschrieben und ihn ueber den Anruf gelegt: ${JSON.stringify(layout.get(kopf))}`);
});

test('layoutOverlaps: am Starttag reicht der Nacht-Termin bis Mitternacht und teilt sich die Spalte mit 23:00 (#1313)', () => {
  const nacht = overnightEvent();
  const anruf = {
    id: 4133, title: 'Anruf', all_day: 0, assigned_users: [],
    start_datetime: '2026-06-14T23:00', end_datetime: '2026-06-14T23:30',
  };
  const layout = calendarHelpers.layoutOverlaps([/** @type {CalendarEvent} */ (/** @type {unknown} */ (nacht)), /** @type {CalendarEvent} */ (/** @type {unknown} */ (anruf))], '2026-06-14');
  assert(layout.get(nacht)?.totalCols === 2 && layout.get(anruf)?.totalCols === 2,
    '22:00-24:00 und 23:00-23:30 ueberlappen sich: ohne Klammerung auf den Tag bleibt die Spanne des '
    + `Nacht-Termins 22:00-22:30 und die beiden wissen nichts voneinander: `
    + `${JSON.stringify([layout.get(nacht), layout.get(anruf)])}`);
  assert(layout.get(nacht).colIndex !== layout.get(anruf).colIndex,
    'zwei ueberlappende Bloecke duerfen nicht deckungsgleich uebereinander liegen');
});

// --------------------------------------------------------
// #1633: Ueberlappende Termine stehen nach PERSON nebeneinander, nicht nach
// Ankunft. Die Regel selbst misst test-overlap-lanes.js an der reinen Funktion;
// hier steht die VERDRAHTUNG: dass der Rang der Index in `state.users` ist (und
// kein Namensvergleich), dass die Personen aus `assigned_users` kommen, dass
// Tag und Woche dieselbe Platzierung zeigen und dass Schichtplan-Bloecke bei
// der Packung nach Zeit bleiben.
// --------------------------------------------------------

// Die IDs laufen gegen die Listenreihenfolge, die Namen gegen beide.
const LANE_USERS = [
  { id: 30, display_name: 'Zora' },
  { id: 20, display_name: 'Mika' },
  { id: 10, display_name: 'Adam' },
];

function laneEvent(id, day, start, end, userIds = [], extra = {}) {
  return {
    id, title: `Termin ${id}`, all_day: 0,
    assigned_users: userIds.map((userId) => ({ id: userId })),
    start_datetime: `${day}T${start}`, end_datetime: `${day}T${end}`,
    ...extra,
  };
}

function withLaneUsers(users, fn) {
  const previous = calendarHelpers.state.users;
  try {
    calendarHelpers.state.users = users;
    return fn();
  } finally {
    calendarHelpers.state.users = previous;
  }
}

function laneEqual(actual, expected, message = '') {
  assert(JSON.stringify(actual) === JSON.stringify(expected),
    `${message} - erwartet ${JSON.stringify(expected)}, bekommen ${JSON.stringify(actual)}`);
}

function laneSpots(layout, events) {
  return events.map((ev) => {
    const entry = layout.get(ev);
    return entry ? `${entry.colIndex}/${entry.totalCols}` : 'fehlt';
  });
}

test('layoutOverlaps: der Rang ist die Position in state.users, nicht ID und nicht Name (#1633)', () => {
  const zora = laneEvent(1, '2026-06-15', '09:00', '10:00', [30]);
  const mika = laneEvent(2, '2026-06-15', '09:00', '10:00', [20]);
  const adam = laneEvent(3, '2026-06-15', '09:00', '10:00', [10]);
  const ohne = laneEvent(4, '2026-06-15', '09:00', '10:00', []);
  const geladen = [ohne, adam, mika, zora];

  withLaneUsers(LANE_USERS, () => {
    laneEqual(laneSpots(calendarHelpers.layoutOverlaps(/** @type {CalendarEvent[]} */ (/** @type {unknown} */ (geladen)), '2026-06-15'), [zora, mika, adam, ohne]),
      ['0/4', '1/4', '2/4', '3/4'],
      'Zora steht in der Mitgliederliste vorn und deshalb links - nach ID oder Name staende sie hinten');
  });
  // Dieselben Termine, die Liste umgedreht: die Positionen drehen sich mit.
  withLaneUsers([...LANE_USERS].reverse(), () => {
    laneEqual(laneSpots(calendarHelpers.layoutOverlaps(/** @type {CalendarEvent[]} */ (/** @type {unknown} */ (geladen)), '2026-06-15'), [zora, mika, adam, ohne]),
      ['2/4', '1/4', '0/4', '3/4'],
      'der Rang wird aus state.users GELESEN: wer die Liste anders reiht, reiht die Spalten');
  });
});

test('layoutOverlaps: mehrere Zugewiesene zaehlen als die erste in der Mitgliederliste - nicht assigned_to, nicht assigned_users[0] (#1633)', () => {
  // Adam (10) steht im Termin vorn UND ist die primaere Zuweisung; Zora (30)
  // steht in der Mitgliederliste vor ihm und bestimmt den Platz.
  const beide = laneEvent(1, '2026-06-15', '09:00', '10:00', [10, 30], { assigned_to: 10 });
  const mika = laneEvent(2, '2026-06-15', '09:00', '10:00', [20]);
  withLaneUsers(LANE_USERS, () => {
    laneEqual(laneSpots(calendarHelpers.layoutOverlaps([/** @type {CalendarEvent} */ (/** @type {unknown} */ (mika)), /** @type {CalendarEvent} */ (/** @type {unknown} */ (beide))], '2026-06-15'), [beide, mika]),
      ['0/2', '1/2']);
  });
});

test('renderDayView/renderWeekView: dieselben Personen stehen an zwei Tagen an derselben Position, in beiden Ansichten (#1633)', () => {
  // Montag beginnt Zora zuerst, Dienstag Mika. Der Termin ohne Person beginnt
  // an beiden Tagen als Erster.
  const events = [
    laneEvent(11, '2026-06-15', '08:00', '10:00', []),
    laneEvent(12, '2026-06-15', '09:00', '10:00', [30]),
    laneEvent(13, '2026-06-15', '09:30', '10:30', [20]),
    laneEvent(21, '2026-06-16', '08:00', '10:00', []),
    laneEvent(22, '2026-06-16', '09:00', '10:00', [20]),
    laneEvent(23, '2026-06-16', '09:30', '10:30', [30]),
    // Ueberlappt nichts: volle Breite, an jedem Tag.
    laneEvent(31, '2026-06-15', '14:00', '15:00', [10]),
  ];
  const blocks = (html) => Object.fromEntries(
    [...html.matchAll(TIMED_BLOCK_RE)].map((m) => [Number(m[2]), `${m[5]} | ${m[6]}`]));
  const third = (index, inset, total) => `calc(${(index / 3) * 100}% + ${inset}px) | calc(${100 / 3}% - ${total}px)`;

  withOvernightState({ users: LANE_USERS, events, cursor: '2026-06-15' }, () => {
    const week = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (week)));
    const montag = blocks(weekColumnHtml(week.html, '2026-06-15'));
    const dienstag = blocks(weekColumnHtml(week.html, '2026-06-16'));
    laneEqual(montag, {
      12: third(0, 2, 4), 13: third(1, 2, 4), 11: third(2, 2, 4), 31: 'calc(0% + 2px) | calc(100% - 4px)',
    }, 'Woche, Montag: Zora, Mika, ohne Person');
    laneEqual(dienstag, {
      23: third(0, 2, 4), 22: third(1, 2, 4), 21: third(2, 2, 4),
    }, 'Woche, Dienstag: Zora bleibt links, obwohl Mika zuerst beginnt');

    const day = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (day)));
    laneEqual(blocks(day.html), {
      12: third(0, 4, 14), 13: third(1, 4, 14), 11: third(2, 4, 14), 31: 'calc(0% + 4px) | calc(100% - 14px)',
    }, 'Tag, Montag: dieselben Spalten wie in der Woche');
  });
  withOvernightState({ users: LANE_USERS, events, cursor: '2026-06-16' }, () => {
    const day = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (day)));
    laneEqual(blocks(day.html), {
      23: third(0, 4, 14), 22: third(1, 4, 14), 21: third(2, 4, 14),
    }, 'Tag, Dienstag: dieselben Spalten wie in der Woche');
  });
});

test('layoutScheduleBlocks: Schichtplan-Bloecke bleiben nach Zeit gepackt, die Person spielt keine Rolle (#1633)', () => {
  // Die Kette aus dem Issue, je Block eine andere Person, in der Reihenfolge
  // GEGEN die Mitgliederliste: nach Person gepackt waere sie drei breit und
  // gespiegelt.
  const a = { ...scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '09:00', end: '10:00' }))), user_id: 10 };
  const b = { ...scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '09:30', end: '11:00' }))), user_id: 20 };
  const c = { ...scheduleEntry(/** @type {{ color?: string | undefined; name?: string | undefined; }} */ (/** @type {unknown} */ ({ start: '10:30', end: '12:00' }))), user_id: 30 };
  withLaneUsers(LANE_USERS, () => {
    laneEqual(laneSpots(calendarHelpers.layoutScheduleBlocks([/** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (c)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (b)), /** @type {CalendarScheduleEntry} */ (/** @type {unknown} */ (a))]), [a, b, c]),
      ['0/2', '1/2', '0/2']);
  });
});

// --------------------------------------------------------
// PR #1323 Review, Befund 1: der Zeit-Text am Block meint den TAG, auf dem er
// steht.
//
// Solange beide Spalten "22:00-01:30" trugen, stand in der zweiten etwas
// Falsches ueber diesen Tag: der Block liegt dort an Mitternacht und ist um
// 01:30 vorbei - der Text nannte trotzdem einen Abend, den dieser Tag nicht
// hat.
//
// Die Form ist abgelesen, nicht erfunden. renderAgendaEvent() fragt
// agendaSegmentKind() und waehlt danach:
//   'start'  -> calendar.spanFrom  mit der START zeit
//   'end'    -> calendar.spanUntil mit der END zeit
//   'single' -> der volle Bereich Start bis Ende
// ('all-day'/'middle' erreichen das Raster nicht: was dort landet, ist kuerzer
// als 24 Stunden und beruehrt darum hoechstens zwei Tage.) Das Raster ahmt
// genau das nach - der letzte Test hier vergleicht deshalb Raster und Agenda
// fuer DENSELBEN Tag, Zeichen fuer Zeichen.
// --------------------------------------------------------

const { t: tStub, formatTime: formatTimeStub } = await import('/i18n.js');
const { esc: escStub } = await import('/utils/html.ts');

// Der Text der Zeit-Zeile eines Zeitblocks, je Spalte/Ansicht.
function weekEventTimeTexts(html) {
  return [...html.matchAll(/class="week-event__when">([^<]*)</g)].map((m) => m[1].trim());
}

function dayEventTimeText(html, id) {
  const from = html.indexOf(`data-id="${id}"`);
  if (from === -1) return '';
  const meta = html.indexOf('class="day-event__meta"', from);
  if (meta === -1) return '';
  return (/>([^<]*)</.exec(html.slice(meta)) ?? ['', ''])[1].trim();
}

// Die Zeit-Zelle EINER Agenda-Zeile, ueber id UND Tag - derselbe Termin steht
// mit derselben id an beiden Tagen.
function agendaTimeText(html, id, dayStr) {
  const from = html.indexOf(`data-id="${id}" data-date="${dayStr}"`);
  if (from === -1) return '';
  const cell = html.indexOf('calendar-meta-item--time', from);
  if (cell === -1) return '';
  return (/<span>([^<]*)<\/span>/.exec(html.slice(cell)) ?? ['', ''])[1].trim();
}

test('renderWeekView: der Zeit-Text nennt in jeder Spalte den Anteil DIESES Tages (PR #1323, Befund 1)', () => {
  const nacht = overnightEvent();
  const abTagEins  = tStub('calendar.spanFrom',  { time: formatTimeStub(nacht.start_datetime) });
  const bisTagZwei = tStub('calendar.spanUntil', { time: formatTimeStub(nacht.end_datetime) });

  withOvernightState({ events: [overnightEvent()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const tagEins = weekEventTimeTexts(weekColumnHtml(container.html, '2026-06-14'));
    const tagZwei = weekEventTimeTexts(weekColumnHtml(container.html, '2026-06-15'));
    assert(tagEins.length === 1 && tagZwei.length === 1,
      `Vorbedingung: je ein Zeitblock pro Spalte: ${JSON.stringify([tagEins, tagZwei])}`);
    assert(tagZwei[0] === bisTagZwei,
      `am 15. liegt der Block an Mitternacht und ist um 01:30 vorbei - der Text muss "${bisTagZwei}" `
      + `sagen und nicht den ganzen Termin: ${tagZwei[0]}`);
    assert(tagEins[0] === abTagEins,
      `am 14. beginnt der Termin und endet nicht - wie in der Agenda "${abTagEins}": ${tagEins[0]}`);
  });
});

test('renderDayView: der Zeit-Text am zweiten Tag sagt "bis", ein eintaegiger Termin behaelt den Bereich (PR #1323, Befund 1)', () => {
  const nacht  = overnightEvent();
  const morgen = morningEvent();
  const bisTagZwei = tStub('calendar.spanUntil', { time: formatTimeStub(nacht.end_datetime) });

  withOvernightState({ cursor: '2026-06-15', events: [overnightEvent(), morningEvent()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const nachtText  = dayEventTimeText(container.html, nacht.id);
    const morgenText = dayEventTimeText(container.html, morgen.id);
    assert(nachtText === bisTagZwei,
      `die Tagesansicht des 15. muss "${bisTagZwei}" zeigen: ${nachtText}`);
    // Und der Fall, der sich NICHT aendern darf: ein Termin ganz innerhalb
    // eines Tages nennt weiter Start und Ende.
    assert(!morgenText.startsWith('calendar.span')
      && morgenText.includes(formatTimeStub(morgen.start_datetime))
      && morgenText.includes(formatTimeStub(morgen.end_datetime)),
      `ein eintaegiger Termin behaelt den vollen Bereich: ${morgenText}`);
  });
});

// Die Agenda staggert ihre Zeilen und braucht dafuer querySelectorAll - die
// eine DOM-Oberflaeche mehr als das Zeitraster.
function fakeAgendaContainer() {
  const container = fakeContainer();
  // Seit R10 (L5) steht die Agenda in Liste + Detail: `.calendar-agenda-split`
  // gibt es im Textstub nicht, der Baustein haengt sich dann nicht ein.
  // Seit R23 S11 setzt die Agenda ihre Tage IN die Liste (`#agenda-view`,
  // utils/row-fill.ts): der Stub haengt sie an denselben Text.
  const list = { ...fakeDomElement(), insertAdjacentHTML: (pos, chunk) => container.insertAdjacentHTML(pos, chunk), isConnected: false };
  return {
    ...container,
    querySelector: (sel) => (sel === '.calendar-agenda-split' ? null : sel === '#agenda-view' ? list : (/** @type {(sel: string) => unknown} */ (/** @type {unknown} */ (container.querySelector)))(sel)),
    querySelectorAll: () => [],
    get html() { return container.html; },
  };
}

/** Die Detailspalte baut ihren Leerzustand per DOM-API - fuer die Dauer des Aufrufs ein Mini-DOM. */
function renderAgendaWithDom(agenda) {
  const restore = installMiniDom();
  try { calendarHelpers.renderAgendaView(agenda); } finally { restore(); }
}

test('Zeitraster und Agenda sagen fuer denselben Tag denselben Zeit-Text (PR #1323, Befund 1)', () => {
  withOvernightState({ cursor: '2026-06-15', events: [overnightEvent()] }, () => {
    const raster = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (raster)));
    const agenda = fakeAgendaContainer();
    renderAgendaWithDom(agenda);

    const rasterText = dayEventTimeText(raster.html, 4131);
    const agendaText = agendaTimeText(agenda.html, 4131, '2026-06-15');
    assert(agendaText !== '', 'Vorbedingung: die Agenda muss den Nacht-Termin am 15. auffuehren');
    assert(escStub(rasterText) === agendaText,
      `beide Ansichten beantworten dieselbe Frage ueber denselben Tag und muessen dasselbe sagen - `
      + `Raster: ${rasterText} / Agenda: ${agendaText}`);
  });
});

// --------------------------------------------------------
// Die Uhrzeit am Ganztags-Chip (#1350, entschieden in D#1081)
//
// Ein ZEITGEBUNDENER Termin ab 24 Stunden bleibt in der Ganztags-Zeile - das
// ist die andere Haelfte der Entscheidung, deren kurzen Fall #1313 gebaut hat.
// Der Chip trug dort aber keine Uhrzeit: 14:00 bis 11:00 zwei Tage spaeter sah
// an allen drei Tagen aus wie drei ganze Tage.
//
// Die Regel, wie im Faden zugesagt: am ersten Tag die Startzeit, am letzten die
// Endzeit, dazwischen nichts; echte Ganztags-Termine unveraendert; ein Ende um
// exakt 00:00 gehoert dem Vortag (#804, eventEndDate()); und KEIN neues
// Vokabular - dieselben Beschriftungen wie die Agenda. Deshalb vergleicht ein
// Test Chip und Agenda fuer denselben Tag Zeichen fuer Zeichen.
//
// Die Tage werden in der ANZEIGEZONE zugeordnet. Der Zonen-Fall weiter unten
// nimmt zwei Instants, deren letzter Tag mit der Zone wandert - eine feste Zone
// allein waere in ihrer Zone gruen und blind in jeder anderen.
// --------------------------------------------------------

// Der Fall aus dem Faden (dort 10. bis 12.), in die Woche von withOvernightState
// gelegt: Sonntag, der 14., 14:00 bis Dienstag, der 16., 11:00 - 45 Stunden.
function longTimedEvent(extra = {}) {
  return {
    id: 4301, title: 'Workshop', all_day: 0, assigned_users: [],
    start_datetime: '2026-06-14T14:00', end_datetime: '2026-06-16T11:00',
    ...extra,
  };
}

// Der Ganztags-Chip eines Termins in einem Stueck Markup: sein title-Attribut
// und seine sichtbare Uhrzeit ('' ohne), oder null, wenn er dort nicht steht.
function alldayChip(html, id) {
  const m = new RegExp(`<div class="allday-event(?: cal-band[^"]*)?" data-id="${id}"[^>]*?title="([^"]*)">([\\s\\S]*?)</div>`).exec(html);
  if (!m) return null;
  const time = /class="allday-event__time">([^<]*)</.exec(m[2]);
  return { title: m[1], time: time ? time[1] : '' };
}

// Das, was der Chip sagen soll - ueber dieselben (gestubbten) Funktionen, die
// auch die Agenda ruft, und escaped wie im Markup.
const abZeit  = (ev) => escStub(tStub('calendar.spanFrom',  { time: formatTimeStub(ev.start_datetime) }));
const bisZeit = (ev) => escStub(tStub('calendar.spanUntil', { time: formatTimeStub(ev.end_datetime) }));

// Prueft EINEN Tag: kein Chip (erwartet === null), ein Chip ohne Uhrzeit
// (erwartet === '') oder ein Chip mit genau dieser Uhrzeit - sichtbar UND im
// title, der den Tooltip und den zugaenglichen Namen traegt.
function assertChipTime(chip, erwartet, wo) {
  if (erwartet === null) {
    assert(chip === null, `${wo}: an diesem Tag darf kein Chip stehen: ${JSON.stringify(chip)}`);
    return;
  }
  assert(chip !== null, `${wo}: an diesem Tag muss der Chip stehen`);
  if (erwartet === '') {
    assert(chip.time === '', `${wo}: dieser Tag bekommt keine Uhrzeit: ${chip.time}`);
    assert(!chip.title.includes('calendar.span'), `${wo}: auch der title nennt keine Uhrzeit: ${chip.title}`);
    return;
  }
  assert(chip.time === erwartet, `${wo}: sichtbar muss "${erwartet}" stehen: "${chip.time}"`);
  assert(chip.title.includes(erwartet), `${wo}: der title muss "${erwartet}" tragen: ${chip.title}`);
}

// DIE WOCHE ZEICHNET DEN TERMIN ALS EIN BAND (Re-Kritik 2026-09-25): statt
// eines Chips je Tag steht EIN Balken ueber seinen Spalten, das „ab" vorne,
// das „bis" am Ende. Die Tagesfrage bleibt dieselbe - was steht an Tag X? -,
// gelesen am Band: an seiner ersten Spalte das „ab", an seiner letzten das
// „bis", dazwischen nichts, ausserhalb kein Termin. Zusaetzlich gilt: genau
// EIN Band, und in keiner Tageszelle ein Chip desselben Termins.
function weekBand(events, id) {
  let html = '';
  withOvernightState({ events }, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    html = container.html;
  });
  const row = html.slice(html.indexOf('class="allday-row'), html.indexOf('week-view__scroll'));
  const bars = [...row.matchAll(new RegExp(`<div class="allday-event cal-band[^"]*" data-id="${id}" data-start="([^"]+)" data-end="([^"]+)"[^>]*?title="([^"]*)">([\\s\\S]*?)</div>`, 'g'))];
  const cellChips = row.split(/<div class="allday-cell"/).slice(1).filter((cell) => cell.includes(`data-id="${id}"`)).length;
  assert(bars.length === 1, `genau EIN Band erwartet, gefunden: ${bars.length}`);
  assert(cellChips === 0, `neben dem Band darf keine Tageszelle den Termin als Chip tragen: ${cellChips}`);
  const [, start, end, title, inner] = bars[0];
  const from = /class="allday-event__time">([^<]*)</.exec(inner);
  const until = /cal-band__until">([^<]*)</.exec(inner);
  return { start, end, title, from: from ? from[1] : '', until: until ? until[1] : '' };
}

function weekChips(events, id) {
  const band = weekBand(events, id);
  return (day) => {
    if (day < band.start || day > band.end) return null;
    if (day === band.start) return { time: band.from, title: band.title };
    if (day === band.end) return { time: band.until, title: band.title };
    return { time: '', title: band.title };
  };
}

// Wie assertChipTime, am Band gelesen: der title des Bands nennt die ganze
// Spanne (Anfang UND Ende), deshalb prueft er hier nur, dass die sichtbare
// Uhrzeit darin vorkommt.
function assertBandTime(chip, erwartet, wo) {
  if (erwartet === null) {
    assert(chip === null, `${wo}: an diesem Tag darf das Band nicht stehen: ${JSON.stringify(chip)}`);
    return;
  }
  assert(chip !== null, `${wo}: an diesem Tag muss das Band stehen`);
  assert(chip.time === erwartet, `${wo}: sichtbar muss "${erwartet}" stehen: "${chip.time}"`);
  if (erwartet) assert(chip.title.includes(erwartet), `${wo}: der title muss "${erwartet}" tragen: ${chip.title}`);
}

function dayChip(events, id, day) {
  let chip;
  withOvernightState({ cursor: day, events }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    chip = alldayChip(container.html, id);
  });
  return chip;
}

test('renderWeekView: ein Termin ab 24 Stunden ist EIN Band - "ab" an seiner ersten, "bis" an seiner letzten Spalte (#1350, Re-Kritik 2026-09-25)', () => {
  const ev = longTimedEvent();
  assert(isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === true, 'Vorbedingung: 45 Stunden stehen in der Ganztags-Zeile');
  const chipAm = weekChips([longTimedEvent()], ev.id);
  assertBandTime(chipAm('2026-06-14'), abZeit(ev),  'Woche, Tag 1');
  assertBandTime(chipAm('2026-06-15'), '',          'Woche, Tag 2');
  assertBandTime(chipAm('2026-06-16'), bisZeit(ev), 'Woche, Tag 3');
  assertBandTime(chipAm('2026-06-17'), null,        'Woche, Tag nach dem Ende');
});

test('renderDayView: ein Termin ab 24 Stunden sagt "ab" am ersten und "bis" am letzten Tag, dazwischen nichts (#1350)', () => {
  const ev = longTimedEvent();
  assertChipTime(dayChip([longTimedEvent()], ev.id, '2026-06-14'), abZeit(ev),  'Tag 1');
  assertChipTime(dayChip([longTimedEvent()], ev.id, '2026-06-15'), '',          'Tag 2');
  assertChipTime(dayChip([longTimedEvent()], ev.id, '2026-06-16'), bisZeit(ev), 'Tag 3');
});

test('Ganztags-Chip: ein echter Ganztags-Termin bekommt an keinem Tag eine Uhrzeit (#1350)', () => {
  // Beide Speicherformen: Ende als T00:00, das INKLUSIV gemeint ist, und reines Datum.
  const formen = [
    { id: 4302, title: 'Urlaub', all_day: 1, assigned_users: [],
      start_datetime: '2026-06-14T00:00', end_datetime: '2026-06-16T00:00' },
    { id: 4303, title: 'Messe', all_day: 1, assigned_users: [],
      start_datetime: '2026-06-14', end_datetime: '2026-06-16' },
  ];
  for (const ev of formen) {
    const chipAm = weekChips([{ ...ev }], ev.id);
    for (const day of ['2026-06-14', '2026-06-15', '2026-06-16']) {
      assertBandTime(chipAm(day), '', `Woche, ${ev.start_datetime}, ${day}`);
      assertChipTime(dayChip([{ ...ev }], ev.id, day), '', `Tag, ${ev.start_datetime}, ${day}`);
    }
  }
});

test('Ganztags-Chip: endet der Termin exakt um Mitternacht, steht das "bis" am Vortag (#1350, #804)', () => {
  // 14:00 am 14. bis 00:00 am 17.: eventEndDate() zieht das Ende auf den 16.,
  // der 17. zeigt den Termin gar nicht.
  const ev = longTimedEvent({ id: 4304, end_datetime: '2026-06-17T00:00' });
  assert(calendarHelpers.eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === '2026-06-16', 'Vorbedingung: der letzte Tag ist der 16.');
  const chipAm = weekChips([{ ...ev }], ev.id);
  assertBandTime(chipAm('2026-06-14'), abZeit(ev),  'Woche, Starttag');
  assertBandTime(chipAm('2026-06-15'), '',          'Woche, dazwischen');
  assertBandTime(chipAm('2026-06-16'), bisZeit(ev), 'Woche, Vortag der Mitternacht');
  assertBandTime(chipAm('2026-06-17'), null,        'Woche, der Tag, an dem um 00:00 Schluss ist');
  assertChipTime(dayChip([{ ...ev }], ev.id, '2026-06-16'), bisZeit(ev), 'Tag, Vortag der Mitternacht');
  assertChipTime(dayChip([{ ...ev }], ev.id, '2026-06-17'), null,        'Tag, der Tag, an dem um 00:00 Schluss ist');
});

test('Ganztags-Chip: welcher Tag "ab" und welcher "bis" sagt, folgt der ANZEIGEZONE (#1350)', () => {
  // Dieselben zwei Zeitpunkte, drei Haushalte:
  //   Europe/Berlin (+02:00):      14. 14:00 bis 17. 00:30 - "bis" am 17.
  //   UTC:                         14. 12:00 bis 16. 22:30 - "bis" am 16., der 17. ohne Chip
  //   Pacific/Kiritimati (+14:00): 15. 02:00 bis 17. 12:30 - "ab" erst am 15.
  const instants = { id: 4305, start_datetime: '2026-06-14T12:00:00Z', end_datetime: '2026-06-16T22:30:00Z' };
  const ev = longTimedEvent(instants);
  const erwartet = {
    'Europe/Berlin':      { '2026-06-14': abZeit(ev), '2026-06-15': '', '2026-06-16': '',         '2026-06-17': bisZeit(ev) },
    UTC:                  { '2026-06-14': abZeit(ev), '2026-06-15': '', '2026-06-16': bisZeit(ev), '2026-06-17': null },
    'Pacific/Kiritimati': { '2026-06-14': null,       '2026-06-15': abZeit(ev), '2026-06-16': '',  '2026-06-17': bisZeit(ev) },
  };
  for (const [zone, tage] of Object.entries(erwartet)) {
    withDisplayTimeZone(zone, () => {
      const chipAm = weekChips([longTimedEvent(instants)], ev.id);
      for (const [day, soll] of Object.entries(tage)) {
        assertBandTime(chipAm(day), soll, `${zone}, Woche, ${day}`);
        assertChipTime(dayChip([longTimedEvent(instants)], ev.id, day), soll, `${zone}, Tag, ${day}`);
      }
    });
  }
});

test('Ganztags-Chip und Agenda sagen fuer denselben Tag dieselbe Uhrzeit (#1350)', () => {
  // "Those labels already exist, because the agenda uses them": kein eigenes
  // Vokabular, auch kein eigenes Format - Zeichen fuer Zeichen dasselbe.
  const ev = longTimedEvent();
  for (const day of ['2026-06-14', '2026-06-16']) {
    const chip = dayChip([longTimedEvent()], ev.id, day);
    let agendaText = '';
    withOvernightState({ cursor: day, events: [longTimedEvent()] }, () => {
      const agenda = fakeAgendaContainer();
      renderAgendaWithDom(agenda);
      agendaText = agendaTimeText(agenda.html, ev.id, day);
    });
    assert(agendaText !== '', `Vorbedingung: die Agenda muss den Termin am ${day} auffuehren`);
    assert(chip && chip.time === agendaText,
      `am ${day} muessen Chip und Agenda dasselbe sagen - Chip: ${chip?.time} / Agenda: ${agendaText}`);
  }
});

test('Ganztags-Chip: der Kalendername im title ist escaped (#1350)', () => {
  // Der title wird mit der Uhrzeit neu zusammengesetzt; der Kalendername (auch
  // der Name eines ICS-Abos) lief dort bisher als EINZIGER Teil ungeescaped
  // hinein - die Monatsansicht escaped ihn laengst.
  const ev = longTimedEvent({ cal_name: 'Familie "Nord" & Co' });
  let html = '';
  withOvernightState({ events: [ev] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    html = container.html;
  });
  assert(html.includes('Familie &quot;Nord&quot; &amp; Co'), 'der Kalendername muss escaped im title stehen');
  assert(!html.includes('"Nord"'), 'ein rohes Anfuehrungszeichen beendet das title-Attribut mitten im Namen');
});

// Die Rangfolge im engen Chip ist entschieden (PR #1360): DER TITEL GEWINNT.
// Er behaelt eine Mindestbreite; passt die Uhrzeit daneben nicht mehr, faellt
// sie auf diesem Chip GANZ weg - kein Stumpf, keine Ellipse. title-Attribut und
// Detailansicht nennen sie weiter.
//
// Node rechnet kein Layout; gemessen ist es im Browser (Tabelle im PR). Hier
// steht, was die Messung traegt: Titel und Uhrzeit teilen sich EINE
// umbrechende Zeile von einer Zeilenhoehe mit abgeschnittenem Rest, der Titel
// bricht mit seiner Mindestbreite um (Flex-Basis aus den Tokens, geklemmt auf
// max-content, damit ein kurzer Titel keine Uhrzeit blockiert, die neben ihn
// passt), und die Uhrzeit kann nicht schrumpfen und nicht gekuerzt werden -
// sie steht ganz in Zeile eins oder ganz in der unsichtbaren zweiten. Die
// Zugewiesenen stehen ausserhalb dieser Zeile; wann sie weichen, regelt seit
// der Re-Kritik 2026-09-25 die Zeile darum (Test unten).
test('Ganztags-Chip: der Titel gewinnt - die Uhrzeit steht ganz da oder gar nicht (PR #1360)', () => {
  // (a) Markup: Titel und Uhrzeit in derselben Zeile, die Zugewiesenen dahinter.
  const ev = longTimedEvent({ assigned_users: [{ id: 1, display_name: 'Linda' }] });
  let html = '';
  withOvernightState({ cursor: '2026-06-14', events: [ev] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    html = container.html;
  });
  const label = /<span class="allday-event__label"><span>[^<]*<\/span><small class="allday-event__time">[^<]*<\/small><\/span>/.exec(html);
  assert(label, 'Titel und Uhrzeit muessen zusammen in .allday-event__label stehen, die Uhrzeit direkt hinter dem Titel');
  const nachLabel = html.slice(label.index + label[0].length);
  assert(nachLabel.trimStart().startsWith('<span class="cal-chip__assigned">'),
    'die Zugewiesenen stehen HINTER dem Label, nicht in ihm - sonst braechen sie mit der Uhrzeit um');

  // (b) Stylesheet: die Mechanik, die im Browser gemessen ist.
  const zeile = elementOf(inPage(html), '.allday-event__label');
  const [titel, zeit] = zeile.children;
  same(`${styleOf(zeile, 'display')} ${styleOf(zeile, 'flex-wrap')}`, 'flex wrap', 'die Zeile muss umbrechen, damit eine Uhrzeit, die nicht passt, als Ganzes in Zeile zwei rutscht');
  same(`${styleOf(zeile, 'height')} ${styleOf(zeile, 'overflow')}`, '1lh hidden', 'die Zeile ist genau eine Zeilenhoehe hoch und schneidet den Rest ab - Zeile zwei bleibt unsichtbar');
  // Der Titel bricht mit einer Mindestbreite um (Flex-Basis), nicht mit seiner
  // vollen Laenge - sie entscheidet, wann die Uhrzeit wegfaellt.
  same(`${styleOf(titel, 'flex-grow')} ${styleOf(titel, 'flex-shrink')}`, '1 1', 'der Titel waechst und schrumpft');
  assert(px(styleOf(titel, 'flex-basis')) > 0, `seine Mindestbreite ist eine Laenge: ${styleOf(titel, 'flex-basis')}`);
  same(styleOf(titel, 'max-width'), 'max-content', 'ein kurzer Titel klemmt die Mindestbreite auf seine eigene Breite und blockiert keine Uhrzeit, die neben ihn passt');
  same(`${styleOf(zeit, 'flex-shrink')} ${styleOf(zeit, 'flex-basis')}`, '0 auto', 'die Uhrzeit darf nicht schrumpfen - ganz oder gar nicht');
  assert((styleOf(zeit, 'text-overflow') ?? 'clip') === 'clip' && styleOf(zeit, 'min-width') !== '0', 'die Uhrzeit wird nie gekuerzt, auch nicht per Ellipse');
});

test('eventMapUrl: eine Kartensuche nur, wo ein Ortstext uebrig bleibt (#1110)', () => {
  const { eventMapUrl } = calendarHelpers;
  assert(typeof eventMapUrl === 'function', 'eventMapUrl muss ueber __test erreichbar sein');
  const gleich = (ist, soll, was) => assert(ist === soll, `${was}: ${JSON.stringify(ist)} statt ${JSON.stringify(soll)}`);
  gleich(
    eventMapUrl('Hauptstraße 5, Berlin'),
    'https://www.openstreetmap.org/search?query=Hauptstra%C3%9Fe%205%2C%20Berlin',
    'Adresse als Suchtext',
  );
  // Zeichen, die eine URL zerlegen koennten, bleiben im Suchtext.
  gleich(
    eventMapUrl('A&B?x=1#2'),
    'https://www.openstreetmap.org/search?query=A%26B%3Fx%3D1%232',
    'URL-Sonderzeichen',
  );
  // Ohne Ort: keine Aktion.
  for (const leer of [null, undefined, '', '   ']) {
    gleich(eventMapUrl(leer), '', `kein Link fuer ${JSON.stringify(leer)}`);
  }
  // NICHT HIER: die ICS-escapte Adresse. Der Browser-Loader ersetzt
  // `/utils/html.js` durch einen Stub, dessen `fmtLocation` die Identitaet ist -
  // ein Fall, der das Aufraeumen braucht, waere hier rot aus dem falschen Grund.
  // Er steht in test:detail-view gegen das echte fmtLocation.
});

test('Terminansicht: die Ort-Zeile traegt Karte und Kopieren, ohne Ort keines (#2535)', () => {
  const ortZeile = (/** @type {string | null} */ location) => calendarHelpers.renderEventDetail(/** @type {any} */ ({
    id: 1, title: 'T', start_datetime: '2026-06-15T10:00', end_datetime: '2026-06-15T11:00', location, assigned_users: [],
  })).find((/** @type {any} */ row) => row?.icon === 'map-pin');
  const ids = ortZeile('Hauptstr. 1').action.map((/** @type {{ id: string }} */ a) => a.id);
  assert(ids.join() === 'detail-open-map,detail-copy-address', `zwei Folgeaktionen erwartet, nicht ${ids.join()}`);
  assert(ortZeile(null).action === null, 'ohne Ort keine Aktion');
  const link = ortZeile('https://meet.example/x').action.map((/** @type {{ id: string }} */ a) => a.id);
  assert(link.join() === 'detail-copy-address', `ein Besprechungslink wird nur kopiert, nicht gesucht: ${link.join()}`);
  // Und zwar so, wie er ist: das Aufraeumen der Anzeige machte aus `;` ein `, `.
  const g = /** @type {any} */ (globalThis);
  const eigener = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  /** @type {string[]} */
  const kopiert = [];
  g.__fmtLocation = (/** @type {string} */ text) => text.replace(/;/g, ', ');
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: (/** @type {string} */ text) => { kopiert.push(text); return new Promise(() => {}); } } }, configurable: true, writable: true });
  try {
    ortZeile('https://meet.example/x?r=1;t=2').action[0].onClick();
    assert(kopiert.join() === 'https://meet.example/x?r=1;t=2', `der Link wurde veraendert kopiert: ${kopiert.join()}`);
  } finally {
    delete g.__fmtLocation;
    if (eigener) Object.defineProperty(globalThis, 'navigator', eigener);
    else delete g.navigator;
  }
});

// --------------------------------------------------------
// #1064: Filter nach Kalender/Abo und die Achse "Nicht zugewiesen"
// --------------------------------------------------------

/** Den Filterzustand fuer einen Fall setzen und danach zuruecklegen. */
function mitFilterzustand(felder, fn) {
  const { state } = calendarHelpers;
  const vorher = {};
  for (const k of Object.keys(felder)) vorher[k] = state[k];
  Object.assign(state, felder);
  try { return fn(); } finally { Object.assign(state, vorher); }
}

/** localStorage fuer einen Fall - der Browser-Loader stellt keinen bereit. */
function mitSpeicher(eintraege, fn) {
  const vorher = globalThis.localStorage;
  const daten = new Map(Object.entries(eintraege));
  globalThis.localStorage = /** @type {Storage} */ (/** @type {unknown} */ ({
    getItem: (k) => (daten.has(k) ? daten.get(k) : null),
    setItem: (k, v) => daten.set(k, String(v)),
    removeItem: (k) => daten.delete(k),
  }));
  try { return fn(daten); } finally { globalThis.localStorage = vorher; }
}

const FILTER_TAG = '2026-09-10';
const FILTER_TERMINE = [
  { id: 1, title: 'Zahnarzt', start_datetime: `${FILTER_TAG}T09:00:00`, assigned_users: [{ id: 1 }] },
  { id: 2, title: 'Training', start_datetime: `${FILTER_TAG}T17:00:00`, assigned_users: [{ id: 2 }],
    calendar_ref_id: 5, cal_name: 'Arbeit', cal_color: '#3366cc' },
  { id: 3, title: 'Muellabfuhr', start_datetime: `${FILTER_TAG}T07:00:00`, assigned_users: [],
    subscription_id: 7, cal_name: 'Abfallkalender', cal_color: '#228844' },
  { id: 4, title: 'Elternabend', start_datetime: `${FILTER_TAG}T19:00:00`, assigned_users: [] },
];
const NUTZER = [{ id: 1 }, { id: 2 }];
const tagesIds = () => calendarHelpers.eventsOnDay(FILTER_TAG).map((e) => e.id).sort((a, b) => a - b).join(',');

test('#1064: "Nicht zugewiesen" ist ein Eintrag der Personenachse', () => {
  const { UNASSIGNED } = calendarHelpers;
  const basis = { events: FILTER_TERMINE, users: NUTZER, assignedToMe: false, hiddenSources: new Map(), layerBirthdays: true };
  mitFilterzustand({ ...basis, people: new Set() }, () => {
    assert(tagesIds() === '1,2,3,4', `ohne Filter alle vier, war ${tagesIds()}`);
  });
  mitFilterzustand({ ...basis, people: new Set([UNASSIGNED]) }, () => {
    assert(tagesIds() === '3,4', `allein gewaehlt zeigt der Eintrag nur die Termine ohne Person, war ${tagesIds()}`);
  });
  mitFilterzustand({ ...basis, people: new Set([1, UNASSIGNED]) }, () => {
    assert(tagesIds() === '1,3,4', `mit einer Person zusammen die Vereinigung, war ${tagesIds()}`);
  });
  mitFilterzustand({ ...basis, people: new Set([1]) }, () => {
    assert(tagesIds() === '1',
      `ein Filter ohne den Eintrag - etwa einer von vor #1064 - laesst Termine ohne Person weiter heraus, war ${tagesIds()}`);
  });
});

test('#1064: eine ausgeblendete Quelle fehlt in jeder Ansicht, und Quelle UND Person wirken zusammen', () => {
  const { passesSourceFilter, eventSourceKey } = calendarHelpers;
  assert(eventSourceKey(/** @type {CalendarEvent | null | undefined} */ (/** @type {unknown} */ (FILTER_TERMINE[1]))) === 'cal:5', 'CalDAV/Google/Apple ueber calendar_ref_id');
  assert(eventSourceKey(/** @type {CalendarEvent | null | undefined} */ (/** @type {unknown} */ (FILTER_TERMINE[2]))) === 'sub:7', 'ICS-Abos ueber subscription_id');
  assert(eventSourceKey(/** @type {CalendarEvent | null | undefined} */ (/** @type {unknown} */ (FILTER_TERMINE[0]))) === null, 'ein eigener Termin hat keine Quelle');

  const basis = { events: FILTER_TERMINE, users: NUTZER, assignedToMe: false, layerBirthdays: true };
  mitFilterzustand({ ...basis, people: new Set(), hiddenSources: new Map([['sub:7', { name: 'Abfallkalender', color: null }]]) }, () => {
    assert(tagesIds() === '1,2,4', `das Abo ist ausgeblendet, der Rest bleibt, war ${tagesIds()}`);
    assert(passesSourceFilter(/** @type {CalendarEvent} */ (/** @type {unknown} */ (FILTER_TERMINE[0]))) === true, 'ein eigener Termin laesst sich nicht wegschalten');
  });
  mitFilterzustand({ ...basis, people: new Set([calendarHelpers.UNASSIGNED]), hiddenSources: new Map([['sub:7', { name: '', color: null }]]) }, () => {
    assert(tagesIds() === '4', `Quelle UND Person: vom Unzugewiesenen bleibt nur, was nicht aus dem Abo kommt, war ${tagesIds()}`);
  });
});

// Codex-Befund auf PR #1124: ein neuer Termin fuer einen Google- oder
// CalDAV-Kalender traegt `calendar_ref_id` erst nach dem Hochladen. Der Server
// loest die Quelle deshalb ueber das Ziel auf (`source_calendar_ref_id`, siehe
// test-calendar-routes.js), und der Filter muss genau dieses Feld lesen.
test('#1064: ein Termin fuer einen ausgeblendeten Kalender fehlt schon vor dem Hochladen', () => {
  const { eventSourceKey, calendarSources } = calendarHelpers;
  const unterwegs = {
    id: 5, title: 'Neu im Arbeitskalender', start_datetime: `${FILTER_TAG}T12:00:00`, assigned_users: [{ id: 1 }],
    calendar_ref_id: null, source_calendar_ref_id: 5, cal_name: null, cal_color: null,
  };
  assert(eventSourceKey(/** @type {CalendarEvent} */ (/** @type {unknown} */ (unterwegs))) === 'cal:5', 'die aufgeloeste Quelle zaehlt, auch ohne calendar_ref_id');
  const termine = [unterwegs, ...FILTER_TERMINE];
  const basis = { events: termine, users: NUTZER, assignedToMe: false, people: new Set(), layerBirthdays: true };
  mitFilterzustand({ ...basis, hiddenSources: new Map([['cal:5', { name: 'Arbeit', color: '#3366cc' }]]) }, () => {
    assert(tagesIds() === '1,3,4', `der neue Termin geht mit seinem Kalender, war ${tagesIds()}`);
  });
  mitFilterzustand({ ...basis, hiddenSources: new Map() }, () => {
    const arbeit = calendarSources().find((q) => q.key === 'cal:5');
    assert(/** @type {NonNullable<typeof arbeit>} */ (arbeit).name === 'Arbeit' && /** @type {NonNullable<typeof arbeit>} */ (arbeit).color === '#3366cc',
      `Name und Farbe kommen vom synchronisierten Termin derselben Quelle, auch wenn der neue zuerst steht, war ${JSON.stringify(arbeit)}`);
  });
  mitFilterzustand({ ...basis, events: [unterwegs], hiddenSources: new Map([['cal:5', { name: 'Arbeit', color: '#3366cc' }]]) }, () => {
    const arbeit = calendarSources().find((q) => q.key === 'cal:5');
    assert(/** @type {NonNullable<typeof arbeit>} */ (arbeit).name === 'Arbeit', `steht nur der neue im Zeitraum, nennt der Merker den Kalender, war ${JSON.stringify(arbeit)}`);
  });
  // Codex-Review zu PR #1124: ohne Merker und ohne synchronisierten Nachbarn
  // stand der Kalender als namenloses „Kalender" im Blatt. Der Server liefert
  // Name und Farbe der aufgeloesten Quelle mit.
  const mitQuelle = { ...unterwegs, source_calendar_name: 'Arbeit', source_calendar_color: '#3366cc' };
  mitFilterzustand({ ...basis, events: [mitQuelle], hiddenSources: new Map() }, () => {
    const arbeit = calendarSources().find((q) => q.key === 'cal:5');
    assert(/** @type {NonNullable<typeof arbeit>} */ (arbeit).name === 'Arbeit' && /** @type {NonNullable<typeof arbeit>} */ (arbeit).color === '#3366cc',
      `ein neuer Termin allein nennt seinen Kalender, war ${JSON.stringify(arbeit)}`);
  });
});

test('#1064: das Blatt kennt jede Quelle aus den Terminen und jede ausgeblendete, auch ohne Termin', () => {
  const { calendarSources } = calendarHelpers;
  mitFilterzustand({ events: FILTER_TERMINE, hiddenSources: new Map([['cal:9', { name: 'Urlaub', color: '#aa5500' }]]) }, () => {
    const quellen = calendarSources();
    assert(quellen.map((q) => q.key).join(',') === 'sub:7,cal:5,cal:9',
      `nach Namen sortiert, die ausgeblendete ohne Termin dabei, war ${quellen.map((q) => q.key)}`);
    assert(/** @type {CalendarSource} */ (/** @type {unknown} */ (quellen.find((q) => q.key === 'cal:5'))).color === '#3366cc', 'die Farbe kommt vom Termin');
    assert(/** @type {CalendarSource} */ (/** @type {unknown} */ (quellen.find((q) => q.key === 'cal:9'))).name === 'Urlaub', 'der Name der ausgeblendeten aus dem Merker');
  });
});

test('#1064: beide Filter kommen gegen den Speicher geprueft zurueck', () => {
  const { restorePeopleFilter, restoreHiddenSources, UNASSIGNED } = calendarHelpers;
  mitSpeicher({ 'yuvomi:calendar:people:1': JSON.stringify([1, UNASSIGNED, 99]) }, () => {
    const set = restorePeopleFilter(/** @type {CalendarUser[]} */ (/** @type {unknown} */ (NUTZER)), 1);
    assert(set.has(1) && set.has(UNASSIGNED) && !set.has(99) && set.size === 2,
      'der Eintrag ueberlebt das Laden, eine unbekannte ID nicht');
  });
  mitSpeicher({ 'yuvomi:calendar:people:1': JSON.stringify([1, 2, UNASSIGNED]) }, () => {
    assert(restorePeopleFilter(/** @type {CalendarUser[]} */ (/** @type {unknown} */ (NUTZER)), 1).size === 0, 'alle Personen und der Eintrag heisst alle - also kein Filter');
  });
  mitSpeicher({ 'yuvomi:calendar:people:1': JSON.stringify([1]) }, () => {
    const set = restorePeopleFilter(/** @type {CalendarUser[]} */ (/** @type {unknown} */ (NUTZER)), 1);
    assert(set.size === 1 && !set.has(UNASSIGNED), 'ein alter Filter bekommt den Eintrag nicht untergeschoben');
  });
  mitSpeicher({
    'yuvomi:calendar:sources-hidden:1': JSON.stringify([
      { key: 'sub:7', name: 'Abfallkalender', color: '#228844' },
      { key: 'cal:5', name: 'Arbeit', color: 'red;background:url(x)' },
      { key: 'fremd:1', name: 'x' },
      null,
    ]),
  }, () => {
    const quellen = restoreHiddenSources(1);
    assert(quellen.size === 2 && quellen.has('sub:7') && quellen.has('cal:5'), 'nur gueltige Schluessel');
    assert(quellen.get('cal:5').color === null, 'aus dem Speicher nur, was eine Farbe ist');
  });
  mitSpeicher({ 'yuvomi:calendar:sources-hidden:1': '{kaputt' }, () => {
    assert(restoreHiddenSources(1).size === 0, 'ein kaputter Eintrag ist kein Filter');
  });
});

// Codex-Review zu PR #1124: der Merker traegt Namen und Farben. Ein privates Abo
// sieht nur, wer es angelegt hat - auf einem geteilten Browser stand sein Name
// sonst im Filterblatt des naechsten Kontos.
test('#1064: die ausgeblendeten Quellen gehoeren dem Nutzer, nicht dem Geraet', () => {
  const { restoreHiddenSources, persistHiddenSources } = calendarHelpers;
  mitSpeicher({ 'yuvomi:calendar:sources-hidden:1': JSON.stringify([{ key: 'sub:7', name: 'Privat', color: null }]) }, () => {
    assert(restoreHiddenSources(1).get('sub:7')?.name === 'Privat', 'der eigene Merker kommt zurueck');
    assert(restoreHiddenSources(2).size === 0, 'ein anderes Konto auf demselben Geraet sieht ihn nicht');
    assert(restoreHiddenSources(null).size === 0, 'ohne angemeldeten Nutzer gibt es keinen');
  });
  mitSpeicher({ 'yuvomi:calendar:sources-hidden': JSON.stringify([{ key: 'sub:7', name: 'Alt', color: null }]) }, () => {
    assert(restoreHiddenSources(1).size === 0, 'ein geraeteweiter Eintrag gehoert niemandem');
  });
  mitSpeicher({}, (daten) => {
    mitFilterzustand({ user: { id: 3 }, hiddenSources: new Map([['sub:7', { name: 'Privat', color: null }]]) }, () => {
      persistHiddenSources();
    });
    assert([...daten.keys()].join(',') === 'yuvomi:calendar:sources-hidden:3', `geschrieben unter dem Nutzer, war ${[...daten.keys()]}`);
    mitFilterzustand({ user: null, hiddenSources: new Map([['cal:5', { name: 'Arbeit', color: null }]]) }, () => {
      persistHiddenSources();
    });
    assert(daten.size === 1, 'ohne Nutzer wird nichts geschrieben');
  });
  // Die Funktion kann stimmen und der Aufrufer trotzdem keine ID uebergeben -
  // dann kaeme nach jedem Laden ein leerer Filter heraus, und alles oben bliebe gruen.
  const src = calendarSource();
  assert(/state\.hiddenSources = restoreHiddenSources\(state\.user\?\.id\);/.test(src),
    'render() liest den Merker des angemeldeten Nutzers');
});

test('#1064: eine ausgeblendete Quelle zaehlt am Filterknopf als ein Filter', () => {
  const { activeFilterCount } = calendarHelpers;
  const basis = { assignedToMe: false, people: new Set(), holidayPrefs: {}, layerBirthdays: true, layerSchedule: true, layerWaste: true, wasteVisibleTypeIds: new Set() };
  // scheduleEnabled()/wasteEnabled() fragen window.yuvomi - ohne Modul-Registry gelten Schichtplan
  // und Waste als an, deshalb steht layerWaste hier explizit auf "sichtbar" wie layerSchedule.
  // Am Zaehler aendert der Wert nichts mehr (die ausgeschaltete Ebene zaehlt seit 7de80c16 nicht
  // als Filter) - er haelt diesen Test nur unabhaengig von der Waste-Achse, die er nicht prueft.
  const previousWindow = globalThis.window;
  globalThis.window = {};
  try {
    mitFilterzustand({ ...basis, hiddenSources: new Map() }, () => {
      assert(activeFilterCount() === 0, `ohne ausgeblendete Quelle kein Filter, war ${activeFilterCount()}`);
    });
    mitFilterzustand({ ...basis, hiddenSources: new Map([['cal:5', {}], ['sub:7', {}]]) }, () => {
      assert(activeFilterCount() === 1, `zwei ausgeblendete Quellen sind EINE Achse, war ${activeFilterCount()}`);
    });
  } finally {
    globalThis.window = previousWindow;
  }
});

// --------------------------------------------------------
// scheduleEnabled(): Modul-Abschaltung UND Leserechte
// ANLASS: ein Mitglied mit Schedule-Recht 'none' sah trotzdem die Ebenen-Zeile
// im Filter-Blatt UND loeste bei jedem Kalender-Laden ein garantiertes 403 auf
// GET /schedule/entries aus. scheduleEnabled() ist (anders als wasteEnabled(),
// s. test-waste-calendar.js) nicht in __test exportiert, also kein direkter
// Aufruf hier moeglich - Quelltext-Pruefung, wie fuer andere Funktionen ohne
// eigenen Export in dieser Datei bereits ueblich (s. z.B. die
// calendarRepeatIconHtml-Region-Pruefung oben).
// --------------------------------------------------------
test('scheduleEnabled() verlangt zusaetzlich moduleAccess(\'schedule\') !== \'none\', wie wasteEnabled() es fuer waste tut', () => {
  const src = calendarSource();
  // Gleich, ob allein oder mit anderen Namen aus demselben Modul importiert:
  // die Regel ist "moduleAccess kommt aus /permissions.js", nicht die Schreibweise der Zeile.
  assert(/import \{[^}]*\bmoduleAccess\b[^}]*\} from '\/permissions\.ts';/.test(src), 'moduleAccess muss importiert sein');
  const fnBody = src.slice(src.indexOf('function scheduleEnabled()'), src.indexOf('function wasteEnabled()'));
  assert(/isModuleDisabled\('schedule'\)/.test(fnBody), 'die bestehende Abschaltungs-Pruefung darf nicht verschwinden');
  assert(/moduleAccess\('schedule'\) !== 'none'/.test(fnBody),
    'scheduleEnabled() muss wie wasteEnabled() auch die Leserechte pruefen, nicht nur die Abschaltung - '
    + 'sonst sieht ein Mitglied ohne Schedule-Recht weiter die Ebenen-Zeile und loest bei jedem Laden ein 403 aus');
});

// --------------------------------------------------------
// Mobile Inhaltsflaeche (Critique 2026-09-24, P1)
// --------------------------------------------------------

/* SUCHE UND FILTER WOHNEN IN DER WERKZEUGGRUPPE DER BAR-ZEILE (D1).
 *
 * Im Aktions-Slot bildeten sie mobil eine eigene Kopfzeile (56px fuer zwei
 * Knoepfe). Seit D1 (Critique 2026-10-16) ist die Suche das EINE Feld
 * (renderPageSearch) statt eines Knopfs, der eine Leiste unter dem Kopf
 * aufdeckte, und sie steht an ERSTER Stelle der Werkzeuggruppe - vor dem
 * Filter, hinter dem Ansichts-Segment. Geprueft wird das GERENDERTE Markup. */
test('Kalenderkopf (D1): Suchfeld und Filter stehen in der Werkzeuggruppe hinter dem Segment, die Suche zuerst', () => {
  const html = calendarHelpers.toolbarHtml(/** @type {{ filterCount?: number | undefined; searchValue?: string | undefined; statusHtml?: string | undefined; }} */ (/** @type {unknown} */ ({ filterCount: 0, scheduleWarningHtml: '' })));
  const at = (needle) => html.indexOf(needle);
  const actions = at('class="page-toolbar__actions"');
  const bar = at('class="page-toolbar__bar');
  const tablist = at('role="tablist"');
  const tools = at('class="page-toolbar__tools');
  const filters = at('id="cal-filters"');
  const search = at('id="cal-search-input"');
  assert(actions >= 0 && bar >= 0 && tablist >= 0 && tools >= 0, 'Kopf ohne Aktions-Slot, Bar-Zeile, Tab-Leiste oder Werkzeuggruppe gerendert');
  assert(filters >= 0 && search >= 0, 'Filterknopf oder Suchfeld fehlt im Kopf');
  assert(!html.includes('id="cal-search"'), 'kein eigener Suchknopf mehr, der eine Leiste aufdeckt');
  assert(/<label class="page-search cal-toolbar__search"/.test(html), 'die Suche ist das geteilte Feld (renderPageSearch)');
  assert(bar > actions && tools > tablist, 'Werkzeuggruppe hinter dem Segment, in der Bar-Zeile');
  assert(search > tools && filters > search, `die Suche steht an erster Stelle der Gruppe (Suche ${search}, Filter ${filters})`);
  const actionsHtml = html.slice(actions, bar);
  assert(!actionsHtml.includes('cal-filters') && !actionsHtml.includes('cal-search'),
    'der Aktions-Slot darf Filter oder Suche nicht (auch nicht zusaetzlich) tragen');
  // Der Begriff ueberlebt den Neubau des Kopfs (Filterwechsel).
  assert(/value="Arzt"/.test(calendarHelpers.toolbarHtml({ searchValue: 'Arzt' })), 'der Suchbegriff steht nach dem Neubau wieder im Feld');
});

/* DIE ANSICHTSWAHL IST DAS KANON-SEGMENT (D1). */
/* EINE ZEILE NUR, WENN SIE PASST (Sonde 19, #882). Per `order` steht die
 * Bar-Zeile vor den Aktionen; bricht sie um, naehme sie Verwalten und Pille mit
 * in Zeile 2, und die Titelzeile baute zwei Zeilen. Deshalb entscheidet eine
 * Messung: Titelzeile plus Mindestmass der Bar-Zeile gegen die Innenbreite.
 * Gefahren wird die echte Funktion gegen ein Kopf-Modell mit festen Breiten. */
test('Kalenderkopf (Sonde 19): die eine Zeile gilt nur, wenn Titelzeile und Mindest-Bar hineinpassen', () => {
  const box = (width, extra = {}) => ({ getBoundingClientRect: () => ({ width }), classList: { contains: () => false }, ...extra });
  const make = (inner) => {
    const classes = new Set();
    const kids = [box(36), box(120), box(340), box(160)];
    const barEl = { classList: { contains: (c) => c === 'page-toolbar__bar' }, getBoundingClientRect: () => ({ width: 600 }) };
    const views = { scrollWidth: 280 };
    const filter = box(40);
    return {
      isConnected: true,
      clientWidth: inner + 64,
      children: [...kids, barEl],
      classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), remove: (c) => classes.delete(c) },
      querySelector: (sel) => ({ '.cal-toolbar__views': views, '#cal-filters': filter }[sel] ?? null),
      classes,
    };
  };
  const prevWindow = globalThis.window;
  const prevGcs = globalThis.getComputedStyle;
  try {
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: true }))) };
    globalThis.getComputedStyle = () => /** @type {CSSStyleDeclaration} */ (/** @type {unknown} */ (({ paddingInlineStart: '32', paddingInlineEnd: '32', columnGap: '8', display: 'flex' })));
    // Titelzeile 656 + Mindest-Bar (280 + 8 + 152 + 8 + 40 = 488) + 4 Luecken (32) = 1176.
    // Das Suchfeld-Minimum ist seit R19 152 statt 160px (SEARCH_MIN_PX).
    const wide = make(1176);
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (wide)));
    assert(wide.classes.has('cal-toolbar--one-row'), 'passt genau: eine Zeile');
    assert(!wide.classes.has('cal-toolbar--compact'), 'die volle Zeile braucht keine kompakte Form');
    // R21 S7 (D9): ein Pixel zu wenig fuer das Suchfeld - die Zeile bleibt eine,
    // kompakt: die Suche in Icon-Form (44px statt 152).
    const narrow = make(1175);
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (narrow)));
    assert(narrow.classes.has('cal-toolbar--one-row') && narrow.classes.has('cal-toolbar--compact'),
      'ein Pixel zu wenig fuer das Suchfeld: eine kompakte Zeile statt zweier (1280: 113 -> 69px)');
    // Titelzeile 656 + kompakte Bar (280 + 8 + 44 + 8 + 40 = 380) + 32 = 1068.
    const compactFit = make(1068);
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (compactFit)));
    assert(compactFit.classes.has('cal-toolbar--compact'), 'passt kompakt genau: eine Zeile');
    const tooNarrow = make(1067);
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (tooNarrow)));
    assert(!tooNarrow.classes.has('cal-toolbar--one-row') && !tooNarrow.classes.has('cal-toolbar--compact'),
      'auch kompakt ein Pixel zu wenig: die Bar-Zeile steht als eigene Zeile');
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
    const phone = make(5000);
    phone.classes.add('cal-toolbar--one-row');
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (phone)));
    assert(!phone.classes.has('cal-toolbar--one-row'), 'unter 1024px gibt es die eine Zeile nicht');
    assert(!phone.classes.has('cal-toolbar--compact'));
  } finally {
    globalThis.window = prevWindow;
    globalThis.getComputedStyle = prevGcs;
  }
  // Die Regeln der einen Zeile haengen an der Klasse, nicht an der Breite allein.
  /** @param {string} classes @param {any} env */
  const barFirst = (classes, env) => {
    const page = toolbarPage(classes);
    const [bar, actions] = ['.page-toolbar__bar', '.page-toolbar__actions'].map((sel) => Number(styleOf(elementOf(page, sel), 'order', env) ?? 0));
    return bar < actions;
  };
  same(barFirst('cal-toolbar--one-row', WIDE), true, 'in der einen Zeile steht die Bar vor den Aktionen');
  same(barFirst('', WIDE), false, 'ohne die Klasse nicht');
  same(barFirst('cal-toolbar--one-row', atWidth(WIDE, 1023)), false, 'und unter 1024px auch mit ihr nicht');
});

/* SONDE 1 (uk, 375px): der Stepper meldet keine Inhaltsbreite nach aussen,
 * und das Wort der Ansicht hat eine Obergrenze - sonst schob "Порядок денний"
 * die Zeitraumzeile ueber die Kante. */
test('Kalenderkopf (Sonde 1): Stepper und Ansichts-Knopf laufen mobil nie ueber die Kante', () => {
  const page = toolbarPage();
  same(styleOf(elementOf(page, '.cal-toolbar__stepper'), 'contain', NARROW), 'inline-size', 'der Stepper ist in der Breite eingeschlossen');
  const menu = elementOf(page, '.cal-toolbar__view-menu');
  const cap = px(styleOf(menu, 'max-inline-size', NARROW));
  assert(cap > 0 && cap < NARROW.viewport / 2, `der Ansichts-Knopf hat eine Obergrenze: ${cap}px`);
  same(styleOf(menu, 'min-width', NARROW), '0', 'und darf darunter schrumpfen');
  const word = elementOf(page, '.cal-toolbar__view-menu-label');
  for (const [prop, wanted] of [['text-overflow', 'ellipsis'], ['overflow', 'hidden'], ['white-space', 'nowrap'], ['min-width', '0']]) {
    same(styleOf(word, prop, NARROW), wanted, `ein langes Wort kuerzt mit Ellipse (${prop})`);
  }
});

test('Kalenderkopf (D1): die Ansichtswahl ist `.segmented` mit `.segmented__item`, aktiv per `is-active`', () => {
  const html = calendarHelpers.toolbarHtml();
  assert(/<div class="segmented cal-toolbar__views" role="tablist"/.test(html), 'das Segment der Shell traegt die Tablist');
  assert((html.match(/class="segmented__item cal-toolbar__view-btn/g) ?? []).length === 6, 'sechs Segmente');
  assert(/class="segmented__item cal-toolbar__view-btn is-active"[^>]*aria-selected="true"/.test(html.replace(/\s+/g, ' ')), 'der aktive Eintrag traegt is-active');
  // Keine eigene Well- oder Pillenoptik: ohne die Klassen des Kalenders saehe das Segment genauso aus.
  const looks = ['background', 'background-color', 'background-image', 'box-shadow', 'border-radius', 'padding-block-start', 'padding-block-end', 'padding-inline-start', 'padding-inline-end'];
  const pieces = (/** @type {any} */ page) => { const [well] = select(page, '.segmented'); return [well, ...well.children]; };
  const own = pieces(toolbarPage());
  const bare = toolbarPage();
  const plain = pieces(bare);
  for (const el of plain) for (const cls of [...el.classes]) if (cls.startsWith('cal-toolbar__')) el.classes.delete(cls);
  assert(plain.length === 7 && styleOf(plain[0], 'background-color') !== null, 'Reichweite: Well und sechs Segmente, das Well hat eine Flaeche');
  for (const env of [WIDE, atWidth(WIDE, 800)]) {
    for (const [i, el] of own.entries()) for (const prop of looks) same(styleOf(el, prop, env), styleOf(plain[i], prop, env), `.${el.className} ${prop} bei ${env.viewport}px`);
  }
});

/* EINGEKLAPPT VERLAESST DER TITEL DAS BILD, NICHT DEN BAUM.
 *
 * Vorher fiel er nur auf den Inline-Schnitt und blieb auf seiner eigenen
 * Zeile: der Kollaps sparte 5-14px. Die Regel muss den Titel aus dem Fluss
 * nehmen und klippen (das <h1> bleibt fuer Screenreader), sonst bleibt die
 * Zeile stehen. */
test('Kalenderkopf: eingeklappt klappt die Titelzeile ganz ein (Titel geclippt, Siegel weg)', () => {
  // Die Regel ist seit der Budget-Critique 2026-09-25 geteilt: layout.css
  // fuehrt sie fuer jeden Kopf mit Zeitraum (`.page-toolbar--period`), und der
  // Kalenderkopf muss die Klasse tragen - sonst gilt sie fuer ihn nicht.
  const layoutCss = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const rules = [...eachRule(layoutCss)];
  const title = rules.find((r) => r.selector.split(',').map((x) => x.trim())
    .includes('.page-toolbar--period.page-toolbar--capped.is-collapsed > .page-toolbar__title'));
  assert(title, 'keine geteilte Regel fuer den eingeklappten Titel eines Zeitraum-Kopfs');
  assert(/position:\s*absolute/.test(/** @type {NonNullable<typeof title>} */ (title).body) && /clip-path:\s*inset\(50%\)/.test(/** @type {NonNullable<typeof title>} */ (title).body),
    'der eingeklappte Titel muss aus dem Fluss (position: absolute) und geclippt sein - '
    + 'display: none nimmt der Seite ihre Ueberschrift');
  assert(!/display:\s*none/.test(/** @type {NonNullable<typeof title>} */ (title).body), 'das <h1> darf nicht per display: none verschwinden');
  const seal = rules.find((r) => r.selector.trim()
    === '.page-toolbar--period.page-toolbar--capped.is-collapsed > .module-seal--head');
  assert(seal && /display:\s*none/.test(seal.body), 'das Absender-Siegel muss mit dem Titel einklappen');
  const src = calendarSource();
  assert(/<div class="page-toolbar[^"]*\bpage-toolbar--period\b[^"]*\bcal-toolbar\b[^"]*" id="cal-toolbar">/.test(src),
    'der Kalenderkopf muss `page-toolbar--period` tragen, sonst klappt sein Titel nicht ganz ein');
});

/* DAS LABEL HAT EINE FESTE BREITE. Mit `flex-basis: auto` brachte es seine
 * Textbreite mit (Monat 156px, Tag 186px), und der Weiter-Pfeil sprang beim
 * Ansichtswechsel 30px. */
test('Zeitraum-Label: Basis 0 statt Textbreite, damit die Pfeile nicht springen', () => {
  const label = elementOf(toolbarPage(), '.cal-toolbar__label');
  // Feste Breite aus dem Rest der Zeile.
  const flex = ['flex-grow', 'flex-shrink', 'flex-basis'].map((prop) => styleOf(label, prop, NARROW));
  assert(flex[0] === '1' && flex[1] === '1' && Number.parseFloat(String(flex[2])) === 0, `das Label muss flex: 1 1 0 tragen, hat: ${flex.join(' ')}`);
});

/* DIE STUNDENLEISTE PASST IN 44px. „12:00 PM" braucht ~50px; im
 * 12-Stunden-Format beschriftet sie volle Stunden ohne „:00". */
test('Stundenleiste: volle Stunden, im 12-Stunden-Format ohne „:00"', () => {
  // Die Schreibweise, die formatTime im 12-Stunden-Format liefert (i18n.js):
  // `${h % 12 || 12}:${mm} ${AM|PM}`. Der Browser-Loader stubbt formatTime,
  // deshalb wird die Kuerzung hier an ihrer eigenen Funktion geprueft.
  assert(calendarHelpers.compactHourLabel('8:00 AM') === '8 AM', calendarHelpers.compactHourLabel('8:00 AM'));
  assert(calendarHelpers.compactHourLabel('12:00 PM') === '12 PM', calendarHelpers.compactHourLabel('12:00 PM'));
  assert(calendarHelpers.compactHourLabel('08:00') === '08:00', '24-Stunden-Schreibweise bleibt unveraendert');
  assert(calendarHelpers.compactHourLabel('08.00') === '08.00', 'die Locale-Schreibweise (id) bleibt unveraendert');
  // Und die Stundenleiste benutzt sie - in Woche UND Tag.
  const src = calendarSource();
  // Die Achse baut das geteilte Zeitraster (utils/time-grid.ts) aus genau dieser Beschriftung.
  const uses = src.match(/timeGridHoursHtml\(hourGutterLabel\)/g) ?? [];
  assert(uses.length === 2, `Woche und Tag muessen hourGutterLabel verwenden, gefunden: ${uses.length}`);
});

/* WISCHEN ZWISCHEN ZEITRAEUMEN: die Entscheidungen der Geste als reine
 * Funktionen - Schwelle, Richtungssperre, Rand, Leserichtung. Dass die Geste
 * im Dokument verdrahtet ist, sieht nur der Browser (gemessen beim Bau). */
test('Zeitraum-Wisch: Schwelle, Richtungssperre, Systemrand und RTL', () => {
  const swipe = periodSwipe;
  // Schwelle: dieselbe wie die Wischzeilen (80px).
  assert(swipe.periodSwipeStep(-79) === 0, 'unter 80px blaettert nichts');
  assert(swipe.periodSwipeStep(-80) === 1, 'LTR: nach links = naechster Zeitraum');
  assert(swipe.periodSwipeStep(120) === -1, 'LTR: nach rechts = vorheriger Zeitraum');
  assert(swipe.periodSwipeStep(-120, { rtl: true }) === -1, 'RTL: nach links = vorheriger Zeitraum');
  assert(swipe.periodSwipeStep(120, { rtl: true }) === 1, 'RTL: nach rechts = naechster Zeitraum');
  // Richtungssperre: senkrecht gewinnt, sobald es mehr senkrecht ist.
  assert(swipe.periodSwipeLock(5, 5) === null, 'innerhalb der Toleranz ist noch nichts entschieden');
  assert(swipe.periodSwipeLock(10, 40) === 'scroll', 'ueberwiegend senkrecht ist Scrollen');
  assert(swipe.periodSwipeLock(30, 10) === 'swipe', 'ueberwiegend waagerecht ist die Geste');
  // Der Rand gehoert der Zurueck-Geste des Systems.
  assert(swipe.startsAtScreenEdge(10, 375) && swipe.startsAtScreenEdge(365, 375),
    'ein Kontakt naeher als 20px an der Kante gehoert dem System');
  assert(!swipe.startsAtScreenEdge(40, 375), 'ein Kontakt im Inhalt gehoert der Geste');
});

/* Ein zweiter Finger MITTEN im Wisch (PR #1460, Review): sein touchstart kam
 * zuerst und setzte die Sperre auf 'off' - damit erreichte onMove seinen
 * Mehrfinger-Zweig nie, onEnd stieg ohne reset aus, und der Inhalt blieb bis
 * zum naechsten Rendern um den Wischweg verschoben stehen. */
test('Zeitraum-Wisch: ein zweiter Finger mitten im Wisch setzt den Inhalt zurueck', () => {
  const zuvor = { window: globalThis.window, document: globalThis.document };
  try {
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))), innerWidth: 375 };
    globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ getElementById: () => null, documentElement: /** @type {HTMLElement} */ (/** @type {unknown} */ ({ dir: '' })) }));
    const handlers = {};
    const child = { style: {}, isConnected: true, classList: { add() {}, remove() {} } };
    const surface = {
      firstElementChild: child,
      addEventListener: (type, fn) => { handlers[type] = fn; },
      removeEventListener() {},
      closest: () => null,
    };
    let steps = 0;
    periodSwipe.wirePeriodSwipe(/** @type {HTMLElement} */ (/** @type {unknown} */ (surface)), { enabled: () => true, onStep: () => { steps++; } });
    const target = { closest: () => null };
    const at = (x, y) => ({ clientX: x, clientY: y });

    handlers.touchstart({ touches: [at(200, 300)], target });
    handlers.touchmove({ touches: [at(150, 302)], cancelable: true, preventDefault() {} });
    assert(child.style.transform, 'Vorbedingung: der Inhalt folgt dem Finger');

    handlers.touchstart({ touches: [at(150, 302), at(300, 400)], target });
    assert(!child.style.transform, `der zweite Finger muss den Wisch abbrechen, Transform: ${child.style.transform}`);
    handlers.touchend({ touches: [] });
    assert(steps === 0, 'ein abgebrochener Wisch blaettert nicht');
  } finally {
    globalThis.window = zuvor.window;
    globalThis.document = zuvor.document;
  }
});

/* Ein zweiter Wisch, WAEHREND der erste noch laedt (#1775). Das Budget leitet
 * das Ziel aus `state.month` ab, und der wandert erst nach den Anfragen: zwei
 * schnelle Wische verlangten denselben Monat zweimal. Gemessen wird die Geste
 * als Programm - ein onStep, das haengt, bis der Test es loslaesst. */
// Der Rumpf ist async und tauscht window und document: `await` haelt die
// Reihenfolge, und test() zaehlt ihn erst, wenn er durch ist (#1783).
await test('Zeitraum-Wisch: waehrend ein Schritt laedt, beginnt keine zweite Geste', async () => {
  const same = (a, b, msg) => assert(JSON.stringify(a) === JSON.stringify(b), `${msg} - ist ${JSON.stringify(a)}`);
  const zuvor = { window: globalThis.window, document: globalThis.document };
  try {
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))), innerWidth: 375 };
    globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ getElementById: () => null, documentElement: /** @type {HTMLElement} */ (/** @type {unknown} */ ({ dir: '' })) }));
    const handlers = {};
    const child = { style: {}, isConnected: true, classList: { add() {}, remove() {} } };
    const surface = {
      firstElementChild: child,
      addEventListener: (type, fn) => { handlers[type] = fn; },
      removeEventListener() {},
      closest: () => null,
    };
    const steps = [];
    let release = null;
    periodSwipe.wirePeriodSwipe(/** @type {HTMLElement} */ (/** @type {unknown} */ (surface)), {
      enabled: () => true,
      onStep: (step) => { steps.push(step); return new Promise((resolve) => { release = resolve; }); },
    });
    const target = { closest: () => null };
    const at = (x, y) => ({ clientX: x, clientY: y });
    const swipe = (fromX, toX) => {
      handlers.touchstart({ touches: [at(fromX, 300)], target });
      handlers.touchmove({ touches: [at(toX, 302)], cancelable: true, preventDefault() {} });
      return handlers.touchend({ touches: [] });
    };

    const first = swipe(250, 100);
    same(steps, [1], 'Vorbedingung: der erste Wisch blaettert vor');

    // Zweiter Wisch vor, dritter zurueck - beide, waehrend der erste haengt.
    // Der alte Inhalt steht noch, wo der erste Finger ihn losliess - ein
    // zweiter, kuerzerer Weg darf ihn nicht dorthin nachziehen.
    const parked = child.style.transform;
    swipe(250, 160);
    same(steps, [1], 'der zweite Wisch darf keinen zweiten Schritt ausloesen');
    assert(child.style.transform === parked, `der Inhalt folgt dem zweiten Finger nicht: ${parked} -> ${child.style.transform}`);
    swipe(100, 250);
    same(steps, [1], 'auch kein gegenlaeufiger');

    release();
    await first;
    // Danach gilt die Geste wieder - die Sperre darf nicht kleben bleiben.
    const next = swipe(250, 100);
    same(steps, [1, 1], 'nach dem Laden blaettert der naechste Wisch wieder');
    release();
    await next;

    // Auch ein Schritt, der SCHEITERT, gibt die Geste wieder frei.
    let fail = true;
    const handlers2 = {};
    const surface2 = { ...surface, addEventListener: (type, fn) => { handlers2[type] = fn; } };
    let calls = 0;
    periodSwipe.wirePeriodSwipe(/** @type {HTMLElement} */ (/** @type {unknown} */ (surface2)), {
      enabled: () => true,
      onStep: async () => { calls++; if (fail) throw new Error('offline'); },
    });
    const swipe2 = () => {
      handlers2.touchstart({ touches: [at(250, 300)], target });
      handlers2.touchmove({ touches: [at(100, 302)], cancelable: true, preventDefault() {} });
      return handlers2.touchend({ touches: [] });
    };
    let thrown = null;
    try { await swipe2(); } catch (err) { thrown = err; }
    assert(thrown?.message === 'offline', 'Vorbedingung: der Schritt scheitert');
    fail = false;
    await swipe2();
    assert(calls === 2, `nach einem Fehler ist die Geste nicht tot (Aufrufe: ${calls})`);
  } finally {
    globalThis.window = zuvor.window;
    globalThis.document = zuvor.document;
  }
});

// --------------------------------------------------------
// Tastatur und Screenreader (Critique 2026-09-24, P1, Schritt 3)
//
// Vorher: Terminbloecke in Woche und Tag trugen `cursor: pointer` und sonst
// nichts, das Monatsraster war 35-42 einzelne role="button"-Tab-Stopps ohne
// Pfeiltasten, die Prioritaet einer Aufgabe stand nur im aria-hidden-Punkt und
// die Ansichts-Tablist hiess wie die H1. Gemessen wird am GERENDERTEN Markup.
// --------------------------------------------------------

function withMonthState(extra, fn) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  const hadRO = Object.prototype.hasOwnProperty.call(globalThis, 'ResizeObserver');
  const previousRO = globalThis.ResizeObserver;
  try {
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    withOvernightState({ cursor: '2026-09-24', today: '2026-09-24', weekStart: 1, ...extra }, fn);
  } finally {
    if (hadRO) globalThis.ResizeObserver = previousRO; else delete globalThis.ResizeObserver;
    if (hadWindow) globalThis.window = previousWindow;
  }
}

test('Monatsraster ist EIN ARIA-Grid mit EINEM Tab-Stopp: grid > row > gridcell, roving tabindex', () => {
  withMonthState({}, () => {
    const container = fakeContainer();
    calendarHelpers.renderMonthView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const html = container.html;
    assert(/class="month-view[^"]*"[^>]*role="grid"/.test(html), 'die Monatsflaeche traegt kein role="grid"');
    assert(/role="grid" aria-labelledby="cal-label"/.test(html), 'das Grid muss nach dem Zeitraum-Label heissen');
    const weeks = calendarHelpers.monthGridSpan('2026-09-24').weeks;
    const rows = (html.match(/class="month-grid__row" role="row"/g) ?? []).length;
    assert(rows === weeks, `je Woche eine role=row erwartet (${weeks}), gefunden ${rows}`);
    const cells = [...html.matchAll(/class="month-day[^"]*" data-date="([^"]+)"[^>]*role="gridcell" tabindex="(0|-1)"/g)];
    assert(cells.length === weeks * 7, `alle Tage muessen gridcells sein: ${cells.length} von ${weeks * 7}`);
    const stops = cells.filter((m) => m[2] === '0').map((m) => m[1]);
    assert(stops.length === 1 && stops[0] === '2026-09-24',
      `genau EIN Tab-Stopp, auf dem Cursor - gefunden: ${stops.join(', ') || 'keiner'}`);
    assert(!/class="month-day[^"]*"[^>]*role="button"/.test(html), 'eine Monatszelle ist noch role="button"');
    // Sieben Wochentage und der Kopf der KW-Spalte (#2878).
    assert((html.match(/role="columnheader"/g) ?? []).length === 8, 'die Wochentagsleiste muss die Spaltenkoepfe tragen');
  });
});

test('Monatszelle: Auswahl im Telefon-Monat ist aria-selected, nicht aria-pressed; am Desktop keine Auswahl', () => {
  withMonthState({}, () => {
    const split = calendarHelpers.renderMonthDay('2026-09-24', true, { selected: true, split: true, focusable: true });
    assert(/aria-selected="true"/.test(split), 'der gewaehlte Tag muss aria-selected="true" tragen');
    assert(!/aria-pressed/.test(split), 'aria-pressed ist die Semantik eines Umschalters, nicht einer Grid-Auswahl');
    const other = calendarHelpers.renderMonthDay('2026-09-23', true, { split: true });
    assert(/aria-selected="false"/.test(other) && /tabindex="-1"/.test(other), 'ein anderer Tag: nicht gewaehlt, kein Tab-Stopp');
    const desk = calendarHelpers.renderMonthDay('2026-09-24', true, { focusable: true });
    assert(!/aria-selected|aria-pressed/.test(desk), 'am Desktop oeffnet die Zelle den Tag - dort gibt es keine Auswahl');
    const src = calendarSource();
    const sel = src.slice(src.indexOf('function selectMonthDay('), src.indexOf('function wireMonthGridKeys('));
    assert(/aria-selected/.test(sel) && !/aria-pressed/.test(sel), 'selectMonthDay() muss aria-selected nachziehen');
  });
});

test('Monatszelle: der Name nennt Wochentag, heute, Anzahl und die ersten drei Titel', () => {
  const label = calendarHelpers.monthDayAriaLabel('2026-09-24', 5, [
    /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'Zahnarzt' })), /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'Training', recurrence_rule: 'FREQ=WEEKLY' })),
  ], { tasks: [/** @type {CalendarTask} */ (/** @type {unknown} */ ({ title: 'Steuer' })), /** @type {CalendarTask} */ (/** @type {unknown} */ ({ title: 'Muell' }))], others: ['Feiertag'], isToday: true });
  assert(label.startsWith('calendar.dayLongThursday, '), `der Wochentag fehlt vorn: ${label}`);
  assert(label.includes(', calendar.today, '), `„heute" fehlt: ${label}`);
  // „5 Eintraege" mit drei Titeln nennt den Rest als Zahl (Re-Kritik
  // 2026-09-25): vorher klang die Zelle, als seien es drei.
  assert(label.endsWith('calendar.monthDayEntries{"count":5}: Feiertag, Zahnarzt, calendar.recurringEvent: Training calendar.monthDayMoreTitles{"count":2}'),
    `Anzahl, die ersten drei Titel in Zellreihenfolge und „und 2 weitere" erwartet: ${label}`);
  const empty = calendarHelpers.monthDayAriaLabel('2026-09-25', 0, []);
  assert(!/today|monthDayEntries/.test(empty), `ein leerer Tag nennt nur sein Datum: ${empty}`);
});

test('Monatsraster: Pfeile, Pos1/Ende und Bild auf/ab fuehren zum richtigen Tag (Rand, Wochenstart, RTL)', () => {
  const k = calendarHelpers.monthGridKeyTarget;
  assert(k('2026-09-30', 'ArrowRight', { weekStart: 1 }) === '2026-10-01', 'rechts ueber den Monatsrand');
  assert(k('2026-09-01', 'ArrowLeft', { weekStart: 1 }) === '2026-08-31', 'links ueber den Monatsrand');
  assert(k('2026-09-01', 'ArrowLeft', { weekStart: 1, rtl: true }) === '2026-09-02', 'RTL: links ist vor');
  assert(k('2026-09-24', 'ArrowDown', { weekStart: 1 }) === '2026-10-01', 'runter eine Woche');
  assert(k('2026-09-24', 'ArrowUp', { weekStart: 1 }) === '2026-09-17', 'hoch eine Woche');
  assert(k('2026-09-24', 'Home', { weekStart: 1 }) === '2026-09-21', 'Pos1: Montag bei Wochenstart Montag');
  assert(k('2026-09-24', 'Home', { weekStart: 0 }) === '2026-09-20', 'Pos1: Sonntag bei Wochenstart Sonntag');
  assert(k('2026-09-24', 'End', { weekStart: 1 }) === '2026-09-27', 'Ende: Sonntag bei Wochenstart Montag');
  assert(k('2026-01-31', 'PageDown', { weekStart: 1 }) === '2026-02-28', 'Bild ab vom 31.01. auf den 28.02., nicht in den Maerz');
  assert(k('2026-03-31', 'PageUp', { weekStart: 1 }) === '2026-02-28', 'Bild auf klemmt genauso');
  assert(k('2026-09-24', 'a', { weekStart: 1 }) === null, 'eine fremde Taste gehoert nicht dem Raster');
});

test('Monatsraster: der Tab-Stopp bleibt nach dem Neuaufbau auf dem zuletzt fokussierten Tag', () => {
  withMonthState({}, () => {
    const dates = ['2026-08-31', '2026-09-01', '2026-09-24'];
    assert(calendarHelpers.monthRovingDate(dates, '2026-09-01') === '2026-09-24', 'ohne Fokusmerker: der Cursor');
    calendarHelpers.state.cursor = '2026-12-01';
    assert(calendarHelpers.monthRovingDate(dates, '2026-09-01') === '2026-09-01', 'Cursor nicht im Raster: der erste Monatstag');
  });
});

test('Woche und Tag: jeder Terminblock ist ein Knopf mit Namen wie die Agenda-Zeile', () => {
  const ev = { ...morningEvent(), location: 'Praxis Dr. Weber', cal_name: 'Familie' };
  const allDay = { id: 4133, title: 'Ausflug', all_day: 1, assigned_users: [], start_datetime: '2026-06-15T00:00', end_datetime: '2026-06-15T00:00' };
  withOvernightState({ events: [ev, allDay] }, () => {
    for (const [name, render] of [['Woche', calendarHelpers.renderWeekView], ['Tag', calendarHelpers.renderDayView]]) {
      const container = fakeContainer();
      render(container);
      const html = container.html;
      const block = new RegExp(`class="(?:week|day)-event[^"]*" data-id="4132"[^>]*>`).exec(html)?.[0] ?? '';
      assert(/role="button"/.test(block) && /tabindex="0"/.test(block), `${name}: der Zeitblock ist kein Knopf: ${block.slice(0, 120)}`);
      const aria = /aria-label="([^"]*)"/.exec(block)?.[1] ?? '';
      assert(aria.startsWith('Fruehstueck, ') && aria.includes('Praxis Dr. Weber') && aria.includes('Familie'),
        `${name}: der Name muss Titel, Zeit, Ort und Kalender tragen: ${aria}`);
      const chip = /class="allday-event" data-id="4133"[^>]*>/.exec(html)?.[0] ?? '';
      assert(/role="button"/.test(chip) && /tabindex="0"/.test(chip) && /aria-label="Ausflug, calendar.allDay/.test(chip),
        `${name}: der Ganztags-Balken ist kein benannter Knopf: ${chip.slice(0, 160)}`);
    }
  });
});

test('Woche: der Tageskopf ist ein Knopf in den Tag; Enter oeffnet Termin, Aufgabe und Tag', () => {
  withOvernightState({}, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const headers = [...container.html.matchAll(/class="week-view__day-header" data-date="[^"]+" role="button" tabindex="0"\s+aria-label="calendar\.monthOpenDay/g)];
    assert(headers.length === 7, `alle sieben Tageskoepfe muessen benannte Knoepfe sein, gefunden ${headers.length}`);
  });
  const src = calendarSource();
  for (const [name, from, to] of [['Woche', 'function renderWeekView(', 'function chronological('], ['Tag', 'function renderDayView(', 'function renderDayEvent(']]) {
    // renderWeekView stands alone in views/week.ts; chronological() moved to time-text.ts.
    const text = name === 'Woche' ? calendarSource('views/week.ts') : src;
    const body = text.slice(text.indexOf(from), text.indexOf(to));
    assert(/addEventListener\('keydown', handleGridKeydown\)/.test(body), `${name}: Enter/Leertaste ist nicht verdrahtet`);
  }
  const handler = src.slice(src.indexOf('function handleGridKeydown('), src.indexOf('function scrollToHour('));
  for (const sel of ['.cal-task-chip', '.week-view__day-header', '.week-event, .day-event, .allday-event', 'view-schedule-entry']) {
    assert(handler.includes(sel), `handleGridKeydown kennt ${sel} nicht - der Tab-Stopp taete auf Enter nichts`);
  }
});

test('Woche und Tag: Tab laeuft in Uhrzeit-Reihenfolge, Schichten und Termine gemischt', () => {
  const order = calendarHelpers.chronological([
    { range: { start: 600, end: 660 }, html: () => 'C' },
    { range: { start: 480, end: 540 }, html: () => 'A' },
    { range: { start: 480, end: 600 }, html: () => 'B' },
  ]);
  assert(order === 'ABC', `erwartet A, B, C (Beginn, dann Ende) - gerendert ${order}`);
  const late = { ...morningEvent(), id: 4140, title: 'Spaet', start_datetime: '2026-06-15T18:00', end_datetime: '2026-06-15T19:00' };
  withOvernightState({ events: [late, morningEvent()] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const ids = timedBlocks(container.html).map((b) => b.id);
    assert(JSON.stringify(ids) === JSON.stringify([4132, 4140]), `der fruehe Termin muss zuerst im DOM stehen: ${ids.join(', ')}`);
  });
});

test('Aufgabe im Kalender: der Name nennt die Prioritaet und die Uhrzeit, nicht nur den Titel', () => {
  const label = calendarHelpers.taskChipAriaLabel(/** @type {CalendarTask} */ (/** @type {unknown} */ ({ title: 'Steuer', priority: 'urgent', due_time: '14:30:00' })));
  assert(label.includes('tasks.priorityLabel: tasks.priorityUrgent'), `die Prioritaet fehlt im Namen: ${label}`);
  assert(/14:30/.test(label), `die Uhrzeit fehlt im Namen: ${label}`);
  const none = calendarHelpers.taskChipAriaLabel(/** @type {CalendarTask} */ (/** @type {unknown} */ ({ title: 'Steuer', priority: 'none' })));
  assert(!/priority/.test(none), `„ohne Prioritaet" sagt nichts, wie der Punkt: ${none}`);
  const html = calendarHelpers.renderTaskChip(/** @type {CalendarTask} */ (/** @type {unknown} */ ({ id: 1, title: 'Steuer', priority: 'high' })));
  assert(/aria-label="calendar\.taskChipAriaLabel\{[^"]*\}, tasks\.priorityLabel: tasks\.priorityHigh"/.test(html),
    `der gerenderte Chip traegt die Prioritaet nicht im aria-label: ${html.slice(0, 200)}`);
});

/* #2018: im 12-Stunden-Format stand am Chip „Steuer · 14:30", nur der
 * gesprochene Name lief durch formatTime. Der Stub reicht die Zeit sonst
 * unveraendert durch und saehe beide gleich; hier formatiert er wie i18n.js
 * im 12-Stunden-Format. Monat, Woche, Tag und Agenda rendern alle diesen Chip. */
test('Aufgabe im Kalender: die Uhrzeit am Chip folgt dem Zeitformat (#2018)', () => {
  globalThis.__formatTime = (value) => {
    const [h, m] = String(value).split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
  };
  try {
    const task = { id: 1, title: 'Steuer', priority: 'high', due_time: '14:30:00' };
    for (const opts of [{}, { interactive: false, icon: false }]) {
      const html = calendarHelpers.renderTaskChip(/** @type {CalendarTask} */ (/** @type {unknown} */ (task)), opts);
      assert(!html.includes('14:30'), `der Chip zeigt die Rohzeit statt des Zeitformats: ${html}`);
      assert(/title="Steuer · 2:30 PM"/.test(html), `der Tooltip nennt die Zeit nicht im Zeitformat: ${html}`);
      assert(/<span>Steuer · 2:30 PM<\/span>/.test(html), `der Chiptext nennt die Zeit nicht im Zeitformat: ${html}`);
    }
    assert(calendarHelpers.taskChipAriaLabel(/** @type {CalendarTask} */ (/** @type {unknown} */ (task))).endsWith(', 2:30 PM'), 'der gesprochene Name nennt dieselbe Zeit');
  } finally {
    delete globalThis.__formatTime;
  }
});

// #1466: In der Agenda und der Tagesliste standen Aufgaben als Chips hinter
// allen Terminen. Sie sind Zeilen derselben Liste, nach Uhrzeit einsortiert.
/** Die Zeilen, die die Tagesliste des Telefon-Monats fuer den 15.06. schreibt. */
function dayListHtml(/** @type {Record<string, unknown>} */ extra) {
  let html = '';
  const node = () => ({ classList: { toggle() {} }, setAttribute() {}, replaceChildren() {}, insertAdjacentHTML() {} });
  const open = node();
  const rows = { ...node(), scrollTop: 0, insertAdjacentHTML: (/** @type {string} */ _position, /** @type {string} */ chunk) => { html += chunk; } };
  const list = { querySelector: (/** @type {string} */ sel) => (sel === '#month-open-day' ? open : sel === '#month-list-rows' ? rows : null) };
  withOvernightState(extra, () => {
    const restore = installMiniDom();
    try {
      calendarHelpers.renderMonthList(/** @type {HTMLElement} */ (/** @type {unknown} */ (list)), { fresh: true });
    } finally { restore(); }
  });
  return html;
}

/** Die Zeilen in Dokumentreihenfolge: `e<id>` fuer Termine, `t<id>` fuer Aufgaben. */
function rowOrder(/** @type {string} */ html) {
  return [...html.matchAll(/class="list-row agenda-(event|task)" data-(?:task-)?id="(\d+)"/g)].map((m) => `${m[1][0]}${m[2]}`);
}

/**
 * @param {number} id
 * @param {string|null} due_time
 */
function dueTask(id, due_time, extra = {}) {
  return { id, title: `Aufgabe ${id}`, priority: 'none', status: 'open', due_date: '2026-06-15', due_time, ...extra };
}

/**
 * @param {number} id
 * @param {string} start_datetime
 * @param {string} end_datetime
 */
function timedEvent(id, start_datetime, end_datetime) {
  return { id, title: `Termin ${id}`, all_day: 0, assigned_users: [], start_datetime, end_datetime };
}

test('#1466: eine Aufgabe mit Uhrzeit steht zwischen den Terminen, eine ohne dahinter', () => {
  const html = dayListHtml({
    events: [
      { id: 1, title: 'Ferien', all_day: 1, assigned_users: [], start_datetime: '2026-06-15', end_datetime: '2026-06-15' },
      timedEvent(2, '2026-06-15T09:00', '2026-06-15T10:00'),
      timedEvent(3, '2026-06-15T14:00', '2026-06-15T15:00'),
    ],
    tasks: [dueTask(8, null), dueTask(7, '18:00:00'), dueTask(9, '11:30:00')],
  });
  assert(rowOrder(html).join(' ') === 'e1 e2 t9 e3 t7 t8', `Reihenfolge: ${rowOrder(html).join(' ')}`);
  assert((html.match(/class="row-carrier"/g) ?? []).length === 1, 'Termine und Aufgaben stehen in EINEM Traeger');
  assert(!/cal-task-chip|agenda-tasks/.test(html), 'kein Chip-Block mehr');
});

test('#1466: ein am Vortag begonnener Termin steht oben, bei gleicher Uhrzeit der Termin vor der Aufgabe', () => {
  const html = dayListHtml({
    events: [
      timedEvent(1, '2026-06-14T22:00', '2026-06-15T01:30'),
      timedEvent(2, '2026-06-15T09:00', '2026-06-15T10:00'),
    ],
    tasks: [dueTask(8, '09:00'), dueTask(7, '00:30'), dueTask(6, '09:00')],
  });
  assert(rowOrder(html).join(' ') === 'e1 t7 e2 t8 t6', `Reihenfolge: ${rowOrder(html).join(' ')}`);
});

test('#1466: sortiert wird nach der Uhrzeit in der Zone des Haushalts', () => {
  withDisplayTimeZone('Europe/Berlin', () => {
    // 09:00 UTC ist im Berliner Sommer 11:00 - die Aufgabe um 10:00 steht davor.
    const html = dayListHtml({
      events: [timedEvent(1, '2026-06-15T09:00:00Z', '2026-06-15T10:00:00Z')],
      tasks: [dueTask(9, '10:00')],
    });
    assert(rowOrder(html).join(' ') === 't9 e1', `Reihenfolge: ${rowOrder(html).join(' ')}`);
  });
});

test('#1466: ein Tag nur mit Aufgaben zeigt Zeilen; der Ring ist ein Zeichen, kein Haekchen', () => {
  Object.assign(globalThis, { __timeSuffix: 'Uhr' });
  try {
    const html = dayListHtml({ tasks: [dueTask(9, '14:30:00', { priority: 'urgent' }), dueTask(8, null)] });
    assert(rowOrder(html).join(' ') === 't9 t8', `Reihenfolge: ${rowOrder(html).join(' ')}`);
    const [timed, untimed] = html.split('class="list-row agenda-task"').slice(1);
    assert(/^ data-task-id="9" data-date="2026-06-15" role="button" tabindex="0"/.test(timed), `die Zeile ist ein Knopf: ${timed.slice(0, 120)}`);
    assert(/aria-label="calendar\.taskChipAriaLabel\{[^"]*\}, tasks\.priorityLabel: tasks\.priorityUrgent, 14:30"/.test(timed),
      `der Name nennt Aufgabe, Prioritaet und Uhrzeit: ${timed.slice(0, 300)}`);
    assert(/<span class="check-ring check-ring--static agenda-task__glyph" aria-hidden="true"><\/span>/.test(timed), 'der Ring steht als stummes Zeichen da');
    assert(!/checkbox|aria-checked|<button|<input/.test(timed), 'nichts an der Zeile gibt sich als Haekchen aus');
    assert(/priority-dot--urgent" aria-hidden="true"/.test(timed), 'die Rangmarke bleibt sichtbar');
    assert(/14:30 Uhr/.test(timed), 'die Uhrzeit steht in der Schreibweise der Terminzeilen');
    assert(!/agenda-event__meta/.test(untimed), 'ohne Uhrzeit keine leere Metazeile');
    assert(!/priority-dot/.test(untimed), '„ohne Prioritaet" traegt keine Marke');
  } finally {
    Reflect.deleteProperty(globalThis, '__timeSuffix');
  }
});

test('#1466: erledigte Aufgaben bleiben draussen, der Personenfilter wirkt auf die Zeilen', () => {
  const tasks = calendarHelpers.filterTasksForCalendar(/** @type {CalendarTask[]} */ (/** @type {unknown} */ ([
    dueTask(1, null, { assigned_users: [{ id: 5 }] }),
    dueTask(2, null, { assigned_users: [{ id: 6 }] }),
    dueTask(3, null, { assigned_users: [{ id: 5 }], status: 'done' }),
  ])));
  const html = dayListHtml({ tasks, people: new Set([5]) });
  assert(rowOrder(html).join(' ') === 't1', `Zeilen: ${rowOrder(html).join(' ')}`);
});

test('#1466: die Aufgabenzeile behaelt die Zielhoehe der Listenzeile', () => {
  // Hoehe und Polsterung kommen von .list-row (min-height: --target-lg, mehr als --target-base):
  // ohne ihre eigene Klasse misst die Zeile dasselbe.
  const row = () => elementOf(agendaPage({ scheduleEntries: [] }), '.agenda-task');
  const own = row();
  const plain = row();
  assert(own.classes.has('list-row'), 'die Aufgabe ist eine Listenzeile');
  plain.classes.delete('agenda-task');
  for (const env of [WIDE, NARROW]) {
    assert(px(styleOf(own, 'min-height', env)) >= px(meant(own, 'var(--target-base)', env)), `Zielhoehe bei ${env.viewport}px: ${styleOf(own, 'min-height', env)}`);
    for (const prop of ['min-height', 'height', 'max-height', 'padding-block-start', 'padding-block-end', 'padding-inline-start', 'padding-inline-end']) {
      same(styleOf(own, prop, env), styleOf(plain, prop, env), `${prop} bei ${env.viewport}px`);
    }
  }
});

test('Kopf: die Tablist heisst „Ansicht", die Knoepfe nennen ihre Kuerzel', () => {
  const html = calendarHelpers.toolbarHtml();
  assert(/role="tablist" aria-label="calendar\.viewSwitcher"/.test(html), 'die Tablist muss „Ansicht" heissen, nicht wie die H1');
  assert(!/role="tablist" aria-label="nav\.calendar"/.test(html), 'die Tablist heisst noch „Kalender"');
  for (const [view, key] of Object.entries({ month: 'm', week: 'w', day: 'd', agenda: 'a' })) {
    assert(new RegExp(`id="cal-view-tab-${view}"[^>]*aria-keyshortcuts="${key}"`).test(html), `Reiter ${view} nennt „${key}" nicht`);
  }
  const nav = calendarHelpers.periodNavHtml();
  assert(/id="cal-prev"[^>]*aria-keyshortcuts="k ArrowLeft"/.test(nav), 'zurueck nennt k und Pfeil links nicht');
  assert(/id="cal-next"[^>]*aria-keyshortcuts="j ArrowRight"/.test(nav), 'vor nennt j und Pfeil rechts nicht');
  assert(/id="cal-today"[^>]*aria-keyshortcuts="t"/.test(nav), 'heute nennt t nicht');
  assert(calendarHelpers.periodArrowKeys(true).prev === 'ArrowRight', 'RTL: zurueck ist Pfeil rechts');
});

test('Kuerzel: t, j/k und m/w/b/p/d/a gelten nur auf /calendar und gehen an die Seite, nicht an den DOM', () => {
  const router = routerSource();
  const { CAL_SHORTCUT_KEYS } = calendarHelpers;
  const keys = [CAL_SHORTCUT_KEYS.today, CAL_SHORTCUT_KEYS.prev, CAL_SHORTCUT_KEYS.next, ...Object.values(CAL_SHORTCUT_KEYS.views)];
  for (const key of keys) {
    assert(new RegExp(`\\{ key: '${key}', route: '/calendar'`).test(router), `SHORTCUTS fuehrt „${key}" nicht als Kalender-Kuerzel`);
  }
  const dispatch = router.slice(router.indexOf('function initKeyboardShortcuts('), router.indexOf('function showHelpModal('));
  assert(/shortcutApplies\(s\)/.test(dispatch), 'der Dispatcher prueft die Route eines Kuerzels nicht - „d" schaltete ueberall');
  assert(/bareFocusOnly/.test(dispatch) && /focusIsBare\(\)/.test(dispatch),
    'die Pfeile duerfen nur ohne Fokus auf einem Bedienelement blaettern (Raster, Tablist, Felder)');
  // Der Akkord „g d" wird VOR der Einzeltaste entschieden.
  assert(dispatch.indexOf("_pendingKey === 'g'") < dispatch.indexOf('shortcutApplies(s)'), 'der g-Akkord muss vor den Einzeltasten stehen');
  const help = router.slice(router.indexOf('function showHelpModal('));
  assert(/SHORTCUTS\.filter\(\(s\) => shortcutApplies\(s\)\)/.test(help), 'die Hilfe zeigt Kuerzel, die hier nichts tun');
  const cal = calendarSource();
  assert(/addEventListener\?\.\('yuvomi:calendar-command', onCalendarCommand\)/.test(cal), 'die Seite hoert die Kuerzel nicht');
});

/* Passwort-Autofill von Edge/Chrome schickt ein keydown OHNE `key`: auf
 * Einstellungen > Kalender (zwei Passwortfelder) standen deshalb zwei rote
 * „Unerwarteter Fehler"-Toasts, denn der Dispatcher rief `e.key.toLowerCase()`.
 * Gefahren wird der echte Listener aus initKeyboardShortcuts() gegen Attrappen. */
test('Kuerzel: ein keydown ohne key (Autofill) wirft nicht und loest nichts aus', () => {
  const router = routerSource();
  const src = router.slice(router.indexOf('function initKeyboardShortcuts('), router.indexOf('function showHelpModal('));
  const listeners = [];
  const ran = [];
  const doc = {
    activeElement: { tagName: 'BODY', isContentEditable: false },
    addEventListener: (type, fn) => { if (type === 'keydown') listeners.push(fn); },
    querySelector: () => null,
  };
  const shortcuts = [{ key: '/', action: () => ran.push('/') }];
  new Function('document', 'SHORTCUTS', 'shortcutApplies', 'focusIsBare', 'ran',
    `let _pendingKey = null; let _pendingTimer = null; const _openSearch = () => ran.push('suche');\n${src}\ninitKeyboardShortcuts();`,
  )(doc, shortcuts, () => true, () => true, ran);
  assert(listeners.length === 1, 'initKeyboardShortcuts() haengt keinen keydown-Listener an document');
  const fire = (init) => {
    let prevented = false;
    listeners[0]({ altKey: false, shiftKey: false, metaKey: false, ctrlKey: false, ...init, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  for (const init of [{}, { ctrlKey: true }, { metaKey: true }]) {
    let thrown = null;
    try { fire(init); } catch (err) { thrown = err; }
    assert(thrown === null, `ein keydown ohne key warf (${JSON.stringify(init)}): ${thrown}`);
  }
  assert(ran.length === 0, `ein keydown ohne key loeste ein Kuerzel aus: ${ran.join(', ')}`);
  // Gegenprobe: echte Tasten laufen weiter durch denselben Listener.
  assert(fire({ key: '/' }) === true && ran.join() === '/', '„/" oeffnet die Suche nicht mehr');
  assert(fire({ key: 'K', ctrlKey: true }) === true && ran.join() === '/,suche', 'Ctrl+K oeffnet die Suche nicht mehr');
});

/* PR #1460, Review: der Tipp auf einen Tag zeichnet das Raster bewusst NICHT
 * neu - also muss selectMonthDay() den einen Tab-Stopp selbst mitnehmen, sonst
 * landet Tab von aussen auf dem alten Tag und die Pfeile starten dort. */
test('Telefon-Monat: der Tipp auf einen Tag nimmt den Tab-Stopp mit', () => {
  const src = calendarSource();
  const sel = src.slice(src.indexOf('function selectMonthDay('), src.indexOf('function wireMonthGridKeys('));
  assert(/cell\.tabIndex\s*=\s*selected\s*\?\s*0\s*:\s*-1/.test(sel),
    'selectMonthDay() muss tabindex 0 auf den gewaehlten Tag und -1 auf alle anderen setzen');
  assert(!/\.focus\(/.test(sel), 'ein Tipp darf den Fokus nicht verschieben');
});

/* CONTRIBUTING.md: „Pages export a render() function, no side effects on
 * import". Die beiden Listener dieser Seite (Kuerzel, 640er-Schwelle) haengen
 * sich deshalb erst im ersten render() an - einmal, nicht je Besuch. */
const importListeners = await (async () => {
  const zuvor = { window: globalThis.window, document: globalThis.document };
  const angehaengt = [];
  try {
    globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ addEventListener: (type) => angehaengt.push(`document:${type}`) }));
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false, addEventListener: (type) => angehaengt.push(`matchMedia:${type}`) }))) };
    await import(`../public/pages/calendar/index.ts?import-probe=${Date.now()}`);
  } finally {
    globalThis.window = zuvor.window;
    globalThis.document = zuvor.document;
  }
  return angehaengt;
})();
test('Kalender-Seite: der Import haengt keine Listener an', () => {
  assert(importListeners.length === 0, `der Import haengt an: ${importListeners.join(', ')}`);
  const src = calendarSource();
  const page = src.slice(src.indexOf('export async function render('), src.indexOf('// Lade-Skeleton sofort'));
  assert(/bindPageListeners\(\)/.test(page), 'render() muss die Listener der Seite anhaengen');
});

test('Telefon-Monat: die Auswahl wird angesagt - aus einer Live-Region, die den Neuaufbau ueberlebt', () => {
  const src = calendarSource();
  const page = src.slice(src.indexOf('export async function render('), src.indexOf('// Lade-Skeleton sofort'));
  assert(/id="cal-live"[^>]*aria-live="polite"/.test(page), 'die Seite hat keine polite Live-Region');
  assert(page.indexOf('id="cal-live"') < page.indexOf('id="cal-body"') || !/id="cal-body"[\s\S]*id="cal-live"/.test(page),
    'die Live-Region muss AUSSERHALB von #cal-body stehen, sonst entsteht sie mit ihrem Inhalt');
  const sel = src.slice(src.indexOf('function selectMonthDay('), src.indexOf('function wireMonthGridKeys('));
  assert(/announceMonthDay\(date\)/.test(sel), 'die Auswahl eines Tages wird nicht angesagt');
  const view = src.slice(src.indexOf('function renderView('), src.indexOf('function syncHeadToScrollport('));
  assert(!/announceMonthDay/.test(view), 'renderView() darf nicht ansagen - sonst redet jeder Filterwechsel');
});

test('Aufgaben-Chip im Ganztags-Stapel mindestens 24px, Terminbloecke mit Fokusring', () => {
  for (const page of [weekPage(), dayPage()]) {
    const chip = elementOf(page, '.allday-cell .cal-task-chip');
    for (const env of [WIDE, NARROW]) assert(px(styleOf(chip, 'min-height', env)) >= 24, 'im Ganztags-Stapel bleibt die Aufgabe unter 24px');
    const block = elementOf(page, '[data-id="71"]');
    assert(block.classes.has('week-event') || block.classes.has('day-event'), `ein Terminblock: ${block.className}`);
    const focused = { state: inState(block, 'focus-visible') };
    same(styleOf(block, 'outline', WIDE, focused), meant(block, 'var(--focus-ring-width) solid var(--focus-ring-color)'), `.${block.className} ohne Fokusring`);
    assert(px(styleOf(block, 'outline-width', WIDE, focused)) > 0, 'der Ring hat eine Breite');
    assert(Number(styleOf(block, 'z-index', WIDE, focused)) > Number(styleOf(block, 'z-index')), 'und liegt ueber den Nachbarbloecken');
  }
});

// --------------------------------------------------------
// EIN ZEITFORMAT (Critique 2026-09-24, P2). Drei Schreibweisen derselben
// Spanne standen im Kalender: Raster ohne Leerzeichen mit Gedankenstrich,
// Agenda mit Gedankenstrich und „Uhr", Detail „10:00 Uhr - 11:30 Uhr". Jetzt
// eine: `calendar.dayRangeLabel` („{{from}} - {{to}}") ueber formatTime(), das
// Suffix einmal am Ende - im Raster ohne, sonst mit.
// --------------------------------------------------------
test('timeSpanText: Spanne ueber den Locale-Trenner, Suffix einmal am Ende', () => {
  globalThis.__timeSuffix = 'Uhr';
  try {
    const span = calendarHelpers.timeSpanText('2026-09-24T17:00', '2026-09-24T18:30');
    assert(span === 'calendar.dayRangeLabel{"from":"2026-09-24T17:00","to":"2026-09-24T18:30"} Uhr',
      `erwartet Trenner aus der Locale und ein Suffix am Ende: ${span}`);
    const grid = calendarHelpers.timeSpanText('2026-09-24T17:00', '2026-09-24T18:30', { suffix: false });
    assert(!grid.includes('Uhr'), `die Rasterfassung traegt kein Suffix: ${grid}`);
    const open = calendarHelpers.timeSpanText('2026-09-24T17:00', null);
    assert(open === '2026-09-24T17:00 Uhr', `ohne Ende nur der Start mit Suffix: ${open}`);
  } finally {
    delete globalThis.__timeSuffix;
  }
});

test('Zeitformat: Raster, Liste, gesprochener Name und Schicht gehen durch denselben Helfer', () => {
  globalThis.__timeSuffix = 'Uhr';
  try {
    const ev = glyphEvent({});
    const range = 'calendar.dayRangeLabel{"from":"2026-09-24T09:00","to":"2026-09-24T10:30"}';
    const html = {};
    withMonthState({ events: [ev] }, () => {
      html.week = calendarHelpers.renderWeekEvent(ev, null, '2026-09-24');
      html.day = calendarHelpers.renderDayEvent(ev, null, '2026-09-24');
      html.agenda = calendarHelpers.renderAgendaEvent(ev, '2026-09-24');
    });
    const esc = (text) => escStub(text);
    assert(html.week.includes(`class="week-event__when">${range}<`), `Woche: Rasterfassung erwartet: ${html.week}`);
    assert(html.day.includes(`class="day-event__meta">${range}<`), `Tag: Rasterfassung erwartet: ${html.day}`);
    assert(html.agenda.includes(`<span>${esc(`${range} Uhr`)}</span>`), `Agenda: Listenfassung mit Suffix erwartet: ${html.agenda}`);
    for (const [view, markup] of Object.entries(html)) {
      assert(markup.includes(esc(`Zahnarzt, ${range} Uhr`)),
        `${view}: der gesprochene Name nennt die Zeit in der Listenfassung - ein Termin klingt ueberall gleich`);
    }
    const shift = calendarHelpers.scheduleTimeLabel(/** @type {CalendarShiftType} */ (/** @type {unknown} */ ({ start_time: '22:00', end_time: '06:00' })));
    assert(shift === 'calendar.dayRangeLabel{"from":"22:00","to":"06:00"} Uhr +1',
      `die Schichtspanne geht durch formatTime() (12 Stunden!) und denselben Trenner: ${shift}`);
  } finally {
    delete globalThis.__timeSuffix;
  }
});

test('calendar.js enthaelt keinen Gedankenstrich - weder im UI-Text noch im Kommentar', () => {
  const src = calendarSource();
  const hits = src.split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => /[\u2013\u2014]/.test(/** @type {string} */ (/** @type {unknown} */ (line))));
  assert(hits.length === 0,
    `Projektregel: "-" statt Em-/En-Dash (CLAUDE.md). Fundstellen: ${hits.map(([n]) => n).join(', ')}`);
  for (const file of readdirSync(new URL('../public/locales/', import.meta.url)).filter((n) => n.endsWith('.json'))) {
    const range = JSON.parse(readFileSync(new URL(`../public/locales/${file}`, import.meta.url), 'utf8')).calendar.dayRangeLabel;
    assert(!/[\u2013\u2014]/.test(range), `${file}: calendar.dayRangeLabel traegt einen Gedankenstrich: ${range}`);
  }
});

// --------------------------------------------------------
// EINE BLOCKGRAMMATIK (Critique 2026-09-24, P2): Monat, Woche, Tag, Ganztag und
// die Listenzeile nennen die Terminfarbe mit derselben Kante, die Bloecke mit
// demselben Ink-Rezept. Vorher: Tag mit eigenem Spine-Element NEBEN der Kante
// (zwei Striche), Woche 38 % statt 35 %, Liste mit 8px-Punkt, Icons im Vollton.
// --------------------------------------------------------
test('Blockgrammatik: eine Kante, ein Ink-Rezept, Titel oben, Glyphen in der Tinte', () => {
  const rules = [...eachRule(calendarCss)];
  const body = (/** @type {string} */ selector) => rules.filter((r) => r.selector.trim() === selector).map((r) => r.body).join(';');
  for (const selector of ['.month-day__event', '.week-event', '.day-event', '.allday-event', '.agenda-event__body']) {
    assert(/border-inline-start:\s*var\(--cal-event-edge\) solid var\(--ev-color/.test(body(selector)),
      `${selector}: die Terminfarbe steht nicht als Kante aus --cal-event-edge`);
  }
  const inks = ['.month-day__event', '.week-event', '.day-event', '.allday-event']
    .map((selector) => body(selector).match(/(?:^|;)\s*color:\s*color-mix\(in srgb, var\(--ev-color\) (\d+)%/)?.[1]);
  assert(new Set(inks).size === 1 && inks[0] === '35', `ein Ink-Rezept fuer alle Bloecke erwartet, gefunden: ${inks.join(', ')}`);
  assert(!/(?:^|;)\s*border:/.test(body('.week-event') + body('.allday-event')),
    'Woche und Ganztag tragen wieder einen Rahmen, den Monat und Tag nicht haben');
  assert(!rules.some((r) => /day-event__spine/.test(r.selector)), 'das zweite Kanten-Element des Tags ist zurueck');
  assert(!/day-event__spine/.test(calendarSource()),
    'renderDayEvent zeichnet wieder ein eigenes Spine-Element');
  assert(/align-items:\s*flex-start/.test(body('.day-event')), 'der Tagesblock zentriert seinen Titel wieder senkrecht');
  assert(!rules.some((r) => /event-icon/.test(r.selector) && /(?:^|;)\s*color:\s*var\(--ev-color\)/.test(r.body)),
    'ein Terminicon steht wieder im Vollton der Nutzerfarbe statt in der Tinte');
  assert(!rules.some((r) => r.selector.trim() === '.agenda-event__color'), 'der Farbpunkt der Listenzeile ist zurueck');
});

test('Blockgrammatik: die Zeitzeile erscheint nach der Hoehe des Blocks, nicht halb abgeschnitten', () => {
  for (const [page, sel] of /** @type {[any, string][]} */ ([[weekPage(), '.week-event__time'], [dayPage(), '.day-event__meta']])) {
    const block = elementOf(page, '[data-id="71"]');
    same(`${styleOf(block, 'container-name')} / ${styleOf(block, 'container-type')}`, 'ev-block / size', `.${block.className} ist kein Groessen-Container`);
    // Eine Hoehenfrage beantwortet die Kaskade mit der Fensterhoehe: hier die des Blocks. Titel- und Zeitzeile brauchen 34px.
    const shown = (/** @type {number} */ height) => styleOf(elementOf(block, sel), 'display', { ...WIDE, viewportHeight: height }) !== 'none';
    same(shown(33.9), false, `${sel} im zu flachen Block`);
    same(shown(34), true, `${sel}, sobald sie ganz hineinpasst`);
  }
});

// DER TITEL VOR DEM „WER" (Re-Kritik 2026-09-25, P2). Im Wochenblock standen
// die Zugewiesenen in der Titelzeile und schrumpften nie: mobil blieben von
// „Zahnarzt - Familie" 44 von 112px, am Desktop vom Ganztagsbalken
// „Städtereise übers Wochenende" 73 von 181px. Gemessen im Browser (Uebergabe);
// hier steht, was die Messung traegt.
test('Blockgrammatik: die Zugewiesenen stehen in der Zeitzeile, nie in der Titelzeile', () => {
  const ev = glyphEvent({ assigned_users: [{ id: 1, display_name: 'Linda' }, { id: 2, display_name: 'Leo' }] });
  let html = '';
  withMonthState({ events: [ev] }, () => { html = calendarHelpers.renderWeekEvent(ev, null, '2026-09-24'); });
  const title = /<div class="week-event__title">([\s\S]*?)<\/div>/.exec(html);
  assert(title && !title[1].includes('cal-chip__assigned'), `die Titelzeile gehoert dem Titel: ${html}`);
  const time = /<div class="week-event__time"><span class="week-event__when">[^<]*<\/span>(<span class="cal-chip__assigned">)/.exec(html);
  assert(time, `die Zugewiesenen stehen HINTER der Uhrzeit in der Zeitzeile: ${html}`);
  assert(/title="[^"]*Linda, Leo/.test(html), 'das „Wer" bleibt im title-Attribut');

  // Die Zeitzeile bricht um und schneidet ab: passt der Stack nicht neben die
  // Uhrzeit, faellt er als Ganzes in die unsichtbare zweite Zeile. Die
  // Hoehenfrage (ev-block) blendet ihn mit der Zeitzeile aus.
  const line = elementOf(inPage(html), '.week-event__time');
  same(['display', 'flex-wrap', 'height', 'overflow'].map((prop) => styleOf(line, prop, { ...WIDE, viewportHeight: 200 })).join(' '), 'flex wrap 1lh hidden',
    'die Zeitzeile bricht um, ist eine Zeilenhoehe hoch und schneidet Zeile zwei ab');
});

test('Ganztags-Chip: die Zugewiesenen erscheinen nur neben dem GANZEN Label (Re-Kritik 2026-09-25)', () => {
  const ev = longTimedEvent({ assigned_users: [{ id: 1, display_name: 'Linda' }] });
  let html = '';
  withOvernightState({ cursor: '2026-06-14', events: [ev] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    html = container.html;
  });
  assert(/<span class="allday-event__line"><span class="allday-event__label">[\s\S]*?<\/span><span class="cal-chip__assigned">/.test(html),
    `Label und Zugewiesene teilen sich EINE umbrechende Zeile, der Stack hinter dem Label: ${html}`);
  const zeile = elementOf(inPage(html), '.allday-event__line');
  same(['display', 'flex-wrap', 'height', 'overflow'].map((prop) => styleOf(zeile, prop)).join(' '), 'flex wrap 1lh hidden', 'die Zeile muss umbrechen und Zeile zwei abschneiden');
  // Das Label bricht mit seiner VOLLEN Breite um. Mit Basis 0 waere seine
  // hypothetische Groesse null, der Stack passte immer daneben und naehme dem
  // Titel wieder den Platz.
  const label = elementOf(zeile, '.allday-event__label');
  same(['flex-grow', 'flex-shrink', 'flex-basis'].map((prop) => styleOf(label, prop)).join(' '), '0 1 auto', 'das Label bricht mit seiner vollen Breite um');
});

test('Ganztags-Beschriftung bricht um, statt aus der 44px-Spalte zu ragen', () => {
  for (const env of [WIDE, NARROW]) {
    same(styleOf(elementOf(weekPage(), '.calendar-all-day-label'), 'overflow-wrap', env), 'anywhere', 'ein Wort ohne Bruchstelle ragt wieder aus der Spalte');
  }
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8')).calendar.allDayShort;
  assert(de.includes('\u00ad'), `„ganztg." war 42,5px breit in 44px - das deutsche Wort braucht eine Trennstelle: ${de}`);
});

// --------------------------------------------------------
// Termin-Dialog: Reihenfolge, Aufklapper, Hinweiszeilen (Critique 2026-09-24, P2)
// --------------------------------------------------------

/**
 * Rendert den Dialog wie im Browser und haelt fest, was `advancedSection()`
 * bekommt: der Loader stubt modal.js, der Aufklapper waere sonst unsichtbar.
 */
function renderEventDialog({ mode = 'create', event = null, users = [{ id: 1, display_name: 'Anna Berg' }, { id: 2, display_name: 'Ben Berg' }] } = {}) {
  const vorher = { users: calendarHelpers.state.users, hook: globalThis.__advancedSection, ms: globalThis.__renderUserMultiSelect };
  let advanced = null;
  globalThis.__renderUserMultiSelect = (_people, _ids, name) => `<div class="user-ms" data-ms-name="${name}"></div>`;
  globalThis.__advancedSection = (inner, opts) => {
    advanced = { inner: String(inner), opts };
    return `<details class="form-advanced"${opts?.open ? ' open' : ''}><summary class="form-advanced__summary"></summary><div class="form-advanced__body">${inner}</div></details>`;
  };
  calendarHelpers.state.users = users;
  try {
    const html = calendarHelpers.buildEventModalContent({ mode, event, date: '2030-05-01', reminder: [] });
    return { html, advanced };
  } finally {
    calendarHelpers.state.users = vorher.users;
    if (vorher.hook === undefined) delete globalThis.__advancedSection;
    else globalThis.__advancedSection = vorher.hook;
    if (vorher.ms === undefined) delete globalThis.__renderUserMultiSelect;
    else globalThis.__renderUserMultiSelect = vorher.ms;
  }
}

const EDIT_BASE = {
  id: 9, title: 'Elternabend', start_datetime: '2030-05-01T19:00', end_datetime: '2030-05-01T20:30',
  visibility: 'all', created_by: 1,
};

test('Termin-Dialog: die Felder stehen nach Haeufigkeit, Seltenes hinter „Weitere Einstellungen"', () => {
  const { html, advanced } = renderEventDialog();
  assert(advanced, 'der Dialog baut „Weitere Einstellungen" nicht mehr ueber advancedSection()');
  // Titel, Wann, Wer, Wiederholung, Erinnerung, Ort - dann der Aufklapper.
  // R19 (Critique 2026-10-16, mobil 1,6 Bildschirme): die Beschreibung steht
  // seither als erstes Feld HINTER dem Aufklapper, wie die Notizen in Apple
  // Kalender am Ende.
  const main = ['id="modal-title"', 'id="modal-allday"', 'id="modal-start-date"', 'data-ms-name="cal_assigned"',
    'id="modal-reminder-toggle"', 'id="modal-location"',
    '<details class="form-advanced"'];
  const at = main.map((m) => html.indexOf(m));
  assert(at.every((i) => i >= 0), `nicht gerendert: ${main.filter((_, i) => at[i] < 0).join(', ')}`);
  assert(at.every((i, k) => k === 0 || at[k - 1] < i),
    `Reihenfolge ist ${main.slice().sort((a, b) => html.indexOf(a) - html.indexOf(b)).join(' < ')}`);
  for (const m of main.slice(0, -1)) {
    assert(!advanced.inner.includes(m), `${m} steht hinter dem Aufklapper - es gehoert in den Hauptteil`);
  }
  // Die Wiederholung rendert der Loader als Stub (''), ihre Stelle steht im
  // Aufruf: zwischen der Personenwahl und der Erinnerung, ausserhalb des
  // Aufklappers.
  const src = calendarSource();
  const body = src.slice(src.indexOf('function buildEventModalContent('), src.indexOf('\nfunction confirmCalendarOverrideOrphans('));
  const ret = body.slice(body.indexOf('return `'));
  const [who, rrule, remind] = ["renderUserMultiSelect(", "renderRRuleFields('event'", 'renderCalendarReminderSection('].map((m) => ret.indexOf(m));
  assert(who > 0 && who < rrule && rrule < remind, `Wiederholung steht nicht zwischen Wer und Erinnerung (${who}/${rrule}/${remind})`);
  // Beschreibung, Sichtbarkeit, Stichtag, Farbe, Icon, Sync-Ziel, Anhang - in dieser Folge.
  const rare = ['id="modal-description"', 'id="modal-visibility"', 'id="modal-countdown"', 'id="event-color-picker"', 'id="modal-icon-trigger"',
    'id="event-sync-target"', 'id="modal-attachment"'];
  const inner = rare.map((m) => advanced.inner.indexOf(m));
  assert(inner.every((i) => i >= 0), `nicht hinter dem Aufklapper: ${rare.filter((_, i) => inner[i] < 0).join(', ')}`);
  assert(inner.every((i, k) => k === 0 || inner[k - 1] < i), 'die seltenen Felder stehen in anderer Folge');
  // Der Aufklapper nennt, was hinter ihm liegt - aus den Beschriftungen der Felder.
  assert(advanced.opts?.hint === calendarHelpers.eventAdvancedTopics({ visibilityOffered: true, attachment: true }),
    `der Aufklapper nennt seinen Inhalt nicht: ${JSON.stringify(advanced.opts)}`);
  for (const key of ['calendar.descriptionLabel', 'common.visibility.label', 'calendar.colorLabel', 'calendar.iconLabel', 'calendar.syncTargetLabel', 'calendar.attachmentLabel']) {
    assert(advanced.inner.includes(key), `${key} steht in der Zeile des Aufklappers, aber kein Feld dahinter traegt es`);
  }
  assert(advanced.opts.open === false, 'ein neuer Termin oeffnet „Weitere Einstellungen"');
});

test('Termin-Dialog: der Aufklapper nennt nur, was er zeigt', () => {
  const alle = calendarHelpers.eventAdvancedTopics({ visibilityOffered: true, attachment: true });
  const ohne = calendarHelpers.eventAdvancedTopics({ visibilityOffered: false, attachment: false });
  assert(alle.includes('common.visibility.label') && alle.includes('calendar.attachmentLabel'), alle);
  assert(!ohne.includes('common.visibility.label'), `Sichtbarkeit genannt, obwohl das Feld verborgen ist: ${ohne}`);
  assert(!ohne.includes('calendar.attachmentLabel'), `Anhang genannt ohne Dokumente-Zugriff: ${ohne}`);
  assert(ohne.includes('dashboard.countdownTitle'), 'der Stichtag fehlt in der Zeile - genau ihn faende sonst niemand (#647)');
  // Der Aufrufer liest dieselbe Bedingung wie das Feld: ein Haushalt ohne weitere Leser.
  const solo = renderEventDialog({ users: [{ id: 1, display_name: 'Anna Berg' }] });
  assert(!solo.advanced.opts.hint.includes('common.visibility.label'),
    `im Haushalt ohne weitere Leser nennt der Aufklapper eine verborgene Sichtbarkeit: ${solo.advanced.opts.hint}`);
});

test('Termin-Dialog: beim Bearbeiten geht der Aufklapper nur fuer Unsichtbares auf', () => {
  const open = (event) => renderEventDialog({ mode: 'edit', event: { ...EDIT_BASE, ...event } }).advanced.opts.open;
  assert(open({}) === false, 'ein schlichter Termin oeffnet „Weitere Einstellungen"');
  assert(open({ color: '#3B82F6', icon: 'star' }) === false, 'Farbe und Icon zeigt der Termin selbst - kein Grund aufzuklappen');
  // R19: die Beschreibung steht hinter dem Aufklapper - gesetzt haelt sie ihn offen.
  assert(open({ description: 'Mitbringen: Stifte' }) === true, 'eine Beschreibung bleibt zugeklappt versteckt');
  assert(open({ description: '   ' }) === false, 'Leerzeichen sind keine Beschreibung');
  assert(open({ countdown: 1 }) === true, 'ein Stichtag bleibt zugeklappt versteckt');
  assert(open({ visibility: 'private' }) === true, 'eine eingeschraenkte Sichtbarkeit bleibt zugeklappt versteckt');
  assert(open({ attachment_document_id: 3, attachment_name: 'a.pdf' }) === true, 'ein Anhang bleibt zugeklappt versteckt');
  const solo = renderEventDialog({ mode: 'edit', event: { ...EDIT_BASE, visibility: 'private' }, users: [{ id: 1, display_name: 'Anna Berg' }] });
  assert(solo.advanced.opts.open === false, 'fuer ein verborgenes Sichtbarkeitsfeld klappt der Dialog auf');
});

test('Termin-Dialog: Von und Bis sind je eine Zeile, jedes Feld behaelt seinen Namen', () => {
  const { html } = renderEventDialog();
  const row = /<div class="cal-when" id="time-fields">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
  const labels = [...row.matchAll(/<label[^>]*for="([\w-]+)"[^>]*>([^<]*)<\/label>/g)].map((m) => `${m[1]}=${m[2]}`);
  assert(JSON.stringify(labels) === JSON.stringify(['modal-start-date=calendar.fromLabel', 'modal-end-date=calendar.toLabel']),
    `Zeilenbeschriftungen: ${labels.join(', ')}`);
  // Das Datum heisst wie seine Zeile (sichtbarer Name im zugaenglichen), die
  // Uhrzeit bringt ihren eigenen mit - sie hat keine sichtbare Beschriftung.
  assert(!/id="modal-start-date"[^>]*\blabel="/.test(row), 'das Datumsfeld ueberschreibt die sichtbare Zeilenbeschriftung „Von"');
  assert(/id="modal-start-time"[^>]*\blabel="calendar\.startTimeLabel"/.test(row), 'das Zeitfeld hat keinen eigenen Namen');
  assert(/id="modal-end-time"[^>]*\blabel="calendar\.endTimeLabel"/.test(row), 'das Endzeitfeld hat keinen eigenen Namen');
  const grid = elementOf(inPage(html), '.cal-when');
  assert(select(grid, '.cal-when__label').every((el) => el.parentElement === grid), 'beide Beschriftungen stehen im selben Raster');
  for (const env of [WIDE, NARROW]) {
    same(styleOf(grid, 'display', env), 'grid', 'die Zeilen sind ein Raster');
    same(splitTop(String(styleOf(grid, 'grid-template-columns', env)), ' ')[0], 'max-content', 'die Beschriftungsspalte ist nicht mehr EINE Spalte fuer beide Zeilen');
  }
});

test('Termin-Dialog: die Sichtbarkeitswarnung klappt ihren Abschnitt auf', () => {
  // Die Sichtbarkeit steht hinter „Weitere Einstellungen". Wer oben die letzte
  // Person abwaehlt, waehrend „Nur Zugewiesene" gilt, bekaeme die Warnung sonst
  // in einem geschlossenen <details>.
  const listeners = {};
  const details = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
  const select = { value: 'assignees', addEventListener: (type, fn) => { listeners.select = fn; } };
  const warn = { hidden: true, closest: (sel) => (sel === 'details' ? details : null) };
  const ms = { addEventListener: (type, fn) => { listeners.ms = fn; } };
  const panel = { querySelector: (sel) => ({ '#vis': select, '#warn': warn, '.user-ms[data-ms-name="cal_assigned"]': ms })[sel] ?? null };
  const vorher = globalThis.__getSelectedUserIds;
  globalThis.__getSelectedUserIds = () => [1];
  try {
    (/** @type {(...args: unknown[]) => void} */ (/** @type {unknown} */ (calendarHelpers.wireVisibilityWarning)))(panel, '#vis', 'cal_assigned', '#warn');
    assert(warn.hidden === true && !('open' in details.attrs), 'mit einer Person gibt es nichts zu warnen und nichts aufzuklappen');
    globalThis.__getSelectedUserIds = () => [];
    listeners.select();
    assert(warn.hidden === false, 'ohne Person bei „Nur Zugewiesene" fehlt die Warnung');
    assert(details.attrs.open === '', 'die Warnung steht in einem geschlossenen Abschnitt');
  } finally {
    if (vorher === undefined) delete globalThis.__getSelectedUserIds;
    else globalThis.__getSelectedUserIds = vorher;
  }
});

/*
 * JEDE KLASSE IM TERMIN-DIALOG HAT EINE REGEL IN EINEM BLATT, DAS /calendar
 * LAEDT. `.form-hint` lebte in settings.css, der Router laedt pro Route genau
 * ein Seiten-Blatt - im Dialog standen sieben Hinweise in 16px Primaertinte,
 * und `.form-help` (Anhang) hatte nirgends eine Regel. Geprueft wird das
 * gerenderte Markup gegen die Blaetter, die auf /calendar wirklich geladen
 * sind: index.html, calendar.css und reminders.css (shell/router/offline.ts laedt es fuer
 * jede angemeldete Sitzung) und document-attach.css, das der Dialog selbst
 * nachlaedt (utils/component-style.ts).
 */
test('Termin-Dialog: jede Klasse im Markup hat eine Regel in einem Blatt, das /calendar laedt', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  // Die Ablage des Anhangs hat ihre Regeln in document-attach.css, das seit
  // Critique R19 nicht mehr in index.html steht. Es zaehlt nur, weil der
  // Dialog es selbst sicherstellt (test:startup-preload prueft das fuer alle
  // Dateien; hier die Bedingung, unter der das Blatt mitzaehlen darf).
  assert(/\bholdDocumentAttachStyle\(attachmentDropzone\)/.test(calendarSource()),
    'der Termin-Dialog haelt seine Ablage nicht, bis document-attach.css geladen ist');
  const sheets = [...read('../public/index.html').matchAll(/<link rel="stylesheet" href="\/styles\/([\w-]+\.css)"/g)]
    .map((m) => m[1]).concat('calendar.css', 'reminders.css', 'document-attach.css');
  const styled = new Set();
  for (const file of sheets) {
    for (const { selector } of eachRule(read(`../public/styles/${file}`))) {
      for (const m of selector.matchAll(/\.([\w-]+)/g)) styled.add(m[1]);
    }
  }
  // Klassen, die KEINE Regel brauchen - mit Grund, nicht als Sammelbecken.
  const HOOKS = new Map([
    ['event-icon-picker__trigger-icon', 'traegt das Icon; gestaltet ueber `.event-icon-picker__trigger svg`'],
  ]);
  const event = {
    ...EDIT_BASE, recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', countdown: 1, visibility: 'assignees',
    attachment_document_id: 3, attachment_name: 'a.pdf', attachment_mime: 'application/pdf',
  };
  const unstyled = new Set();
  for (const { html } of [renderEventDialog(), renderEventDialog({ mode: 'edit', event })]) {
    for (const m of html.matchAll(/class="([^"$]*)"/g)) {
      for (const cls of m[1].split(/\s+/).filter(Boolean)) {
        if (!cls.startsWith('js-') && !styled.has(cls) && !HOOKS.has(cls)) unstyled.add(cls);
      }
    }
  }
  assert(unstyled.size === 0, `ohne Regel auf /calendar (faellt auf den Koerpertext zurueck): ${[...unstyled].join(', ')}`);
});

// --------------------------------------------------------
// MEHRTAEGIGE TERMINE ALS BAENDER (Re-Kritik 2026-09-25, P2)
//
// „Städtereise" 13.-15.10. stand im Monat als drei gleiche Chips und in der
// Woche als drei Chips a 128px; der Screenreader hoerte dreimal „Ganztaegig".
// Jetzt: EIN Band je Wochenzeile, gepackt in Spuren (packLanes aus
// utils/week-strip.ts, dieselbe Packung wie die Uebersichtskachel), mit
// offenem Ende, wo der Termin ueber die Zeile hinauslaeuft.
// --------------------------------------------------------
const { packLanes } = await import('../public/utils/week-strip.ts');
const bandDays = (from, n = 7) => Array.from({ length: n }, (_, i) => {
  const d = new Date(`${from}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + i);
  return d.toISOString().slice(0, 10);
});
const bandEvent = (id, start, end, extra = {}) => ({
  id, title: `T${id}`, all_day: 1, assigned_users: [],
  start_datetime: `${start}T00:00`, end_datetime: `${end}T00:00`, ...extra,
});
function segmentsFor(events, days) {
  const byDay = (day) => events.filter((ev) => ev.start_datetime.slice(0, 10) <= day
    && calendarHelpers.eventEndDate(ev) >= day);
  return calendarHelpers.bandSegments(days, byDay);
}

test('packLanes: ueberlappende Spannen bekommen verschiedene Spuren, eine freie Spur wird wiederverwendet', () => {
  const { lanes, laneCount } = packLanes([
    { first: 1, last: 3 }, { first: 3, last: 5 }, { first: 4, last: 6 }, { first: 6, last: 6 },
  ]);
  assert(JSON.stringify(lanes) === '[0,1,0,1]', `Spuren erwartet [0,1,0,1]: ${JSON.stringify(lanes)}`);
  assert(laneCount === 2, `zwei Spuren reichen: ${laneCount}`);
  const capped = packLanes([{ first: 0, last: 2 }, { first: 1, last: 1 }, { first: 1, last: 3 }], { maxLanes: 2 });
  assert(JSON.stringify(capped.lanes) === '[0,1,-1]', `ueber dem Deckel -1: ${JSON.stringify(capped.lanes)}`);
});

test('Baender: Spurvergabe nach echtem Anfang und Laenge, ueberlappend in verschiedenen Spuren', () => {
  // Woche Mo 26.10. - So 01.11.2026. A 27.-29., B 29.-31. (ueberlappt A am
  // 29.), C 30.10.-02.11. (beginnt nach A: Spur von A wieder frei), D ein
  // einzelner Ganztag (kein Band).
  const days = bandDays('2026-10-26');
  const events = [
    bandEvent(1, '2026-10-27', '2026-10-29'),
    bandEvent(2, '2026-10-29', '2026-10-31'),
    bandEvent(3, '2026-10-30', '2026-11-02'),
    bandEvent(4, '2026-10-28', '2026-10-28'),
  ];
  const { bands, laneCount, depth, events: bandSet } = segmentsFor(events, days);
  const lane = Object.fromEntries(bands.map((b) => [b.ev.id, b.lane]));
  assert(bands.length === 3, `drei Baender, der Eintagestermin ist keins: ${bands.map((b) => b.ev.id)}`);
  assert(!bandSet.has(/** @type {CalendarEvent} */ (/** @type {unknown} */ (events[3]))), 'ein eintaegiger Ganztag bleibt ein Chip in seiner Zelle');
  assert(lane[1] === 0 && lane[2] === 1 && lane[3] === 0, `Spuren A0 B1 C0 erwartet: ${JSON.stringify(lane)}`);
  assert(laneCount === 2, `zwei Spuren: ${laneCount}`);
  assert(JSON.stringify(depth) === '[0,1,1,2,2,2,1]', `belegte Spuren je Tag: ${JSON.stringify(depth)}`);
  // Stabil: zwei Termine mit gleichem Anfang - der laengere zuerst.
  const same = segmentsFor([bandEvent(5, '2026-10-27', '2026-10-28'), bandEvent(6, '2026-10-27', '2026-10-30')], days);
  const sameLane = Object.fromEntries(same.bands.map((b) => [b.ev.id, b.lane]));
  assert(sameLane[6] === 0 && sameLane[5] === 1, `gleicher Anfang: der laengere in Spur 0: ${JSON.stringify(sameLane)}`);
});

test('Baender: Wochenumbruch - offene Enden an Zeilengrenze, Kante nur am echten Anfang', () => {
  const ev = bandEvent(7, '2026-10-30', '2026-11-02');
  const first = segmentsFor([ev], bandDays('2026-10-26')).bands[0];
  const second = segmentsFor([ev], bandDays('2026-11-02')).bands[0];
  assert(first.first === 4 && first.last === 6, `Woche 1: Fr bis So: ${first.first}-${first.last}`);
  assert(!first.continuesBefore && first.continuesAfter, 'Woche 1: echter Anfang, offenes Ende');
  assert(second.first === 0 && second.last === 0, `Woche 2: nur der Montag: ${second.first}-${second.last}`);
  assert(second.continuesBefore && !second.continuesAfter, 'Woche 2: Fortsetzung, echtes Ende');

  // Am gerenderten Band: die Klassen, die Kante und Rundung oeffnen, und das
  // Fortsetzungszeichen - Monat und Woche aus denselben Segmenten.
  const month1 = calendarHelpers.monthBandsHtml({ bands: [first] });
  const month2 = calendarHelpers.monthBandsHtml({ bands: [second] });
  assert(/class="month-day__event cal-band cal-band--after"/.test(month1) && !/cal-band--before/.test(month1),
    `Monat Woche 1: nur das Ende offen: ${month1}`);
  assert(/class="month-day__event cal-band cal-band--before"/.test(month2) && !/cal-band--after/.test(month2),
    `Monat Woche 2: nur der Anfang offen: ${month2}`);
  assert(/cal-band__cont--after/.test(month1) && /cal-band__cont--before/.test(month2), 'das Fortsetzungszeichen steht am offenen Ende');
  assert(/grid-column:5 \/ span 3/.test(month1) && /grid-column:1 \/ span 1/.test(month2), 'Spalten aus den Segmenten');
  const week = calendarHelpers.renderWeekBand(first);
  assert(/class="allday-event cal-band cal-band--after"/.test(week), `Woche: dieselben Enden: ${week}`);
  assert(/grid-column:6 \/ span 3/.test(week), 'Woche: Spalte 1 ist die Zeitleiste, Fr ist Spalte 6');
  assert(/role="button" tabindex="0"/.test(week), 'das Band der Woche ist ein Knopf wie jeder Block');
  assert(/aria-hidden="true"/.test(month1) && !/tabindex/.test(month1), 'im Monat kein neuer Tab-Stopp: die Zelle traegt');

  // Die Kante oeffnet sich an der Fortsetzung, in Monat und Woche.
  for (const [fresh, again] of [[month1, month2], [week, calendarHelpers.renderWeekBand(second)]].map((pair) => pair.map((html) => elementOf(inPage(html), '.cal-band')))) {
    const edge = (/** @type {any} */ el) => ['border-inline-start-width', 'border-start-start-radius', 'border-end-start-radius'].map((prop) => px(styleOf(el, prop) ?? styleOf(el, 'border-radius')));
    assert(edge(fresh).every((n) => n > 0), `der echte Anfang traegt Kante und Rundung: ${edge(fresh)}`);
    same(edge(again).join(), '0,0,0', 'die Fortsetzung traegt keine Kante und keine Rundung am Anfang');
  }
});

test('Baender: im Nachbarmonat toent das Band zurueck wie der Chip der Zelle, nie ueber Opacity', () => {
  // Woche Mo 26.10. - So 01.11.2026 im Monat Oktober: So 01.11. liegt draussen.
  // Band A 30.10.-02.11. (Fr-So, letzte Spalte draussen), Band B 27.-29.10.
  // (ganz im Monat), Band C nur im Nachbarmonat.
  const days = bandDays('2026-10-26');
  const inMonth = days.map((d) => d < '2026-11-01');
  const { bands } = segmentsFor([
    bandEvent(11, '2026-10-30', '2026-11-02'),
    bandEvent(12, '2026-10-27', '2026-10-29'),
  ], days);
  const html = calendarHelpers.monthBandsHtml({ bands }, inMonth);
  const barOf = (id) => new RegExp(`<div class="[^"]*"[^>]*data-id="${id}"[\\s\\S]*?style="[^"]*"`).exec(html)?.[0] ?? '';
  const a = barOf(11);
  assert(/cal-band--outside/.test(a), `A laeuft in den November: ${a}`);
  assert(/--band-span:3;--band-out-start:0;--band-out-end:1;/.test(a), `A: drei Spalten, die letzte draussen: ${a}`);
  assert(!/cal-band--outside|--band-out/.test(barOf(12)), `B liegt ganz im Monat: ${barOf(12)}`);
  const prev = segmentsFor([bandEvent(13, '2026-09-29', '2026-10-01')], bandDays('2026-09-28')).bands;
  const c = calendarHelpers.monthBandsHtml({ bands: prev }, bandDays('2026-09-28').map((d) => d >= '2026-10-01'));
  assert(/--band-span:3;--band-out-start:2;--band-out-end:0;/.test(c), `Anfangsstueck aus dem September: ${c}`);

  // Dieselbe Stufe wie der Chip der Nachbarzelle, ueber die Flaeche - keine Opacity, kein Filter.
  const page = monthPage(false);
  const bar = elementOf(page, '.month-bands > .cal-band--outside');
  const chip = elementOf(dayCell(page, '2026-08-31'), '.month-day__event');
  const wash = 'color-mix(in srgb, var(--ev-color) var(--tint-wash), var(--color-surface-work))';
  same(styleOf(chip, 'background'), meant(chip, wash), 'der Chip im Nachbarmonat toent ueber --tint-wash');
  same(styleOf(bar, '--band-out'), meant(bar, wash), 'das Band im Nachbarmonat nimmt dieselbe Stufe');
  // Drei Spalten zu 100px, Mi 30.09. im Monat, Do/Fr draussen: die Toenung beginnt
  // in der Fuge (1px) hinter der ersten Spalte, gemessen vom Anfang des Bands.
  const [start, end] = ['margin-inline-start', 'margin-inline-end'].map((prop) => px(styleOf(bar, prop)));
  const stop = (/** @type {string} */ name) => px(styleOf(bar, name), { percent: 3 * 100 + 2 - start - end }) + start;
  same(stop('--band-b'), 100.5, 'der Verlauf setzt den Stopp an die Spaltengrenze');
  same(stop('--band-a'), -0.5, 'vorn liegt nichts draussen');
  const [out, inside, from, to] = ['--band-out', '--band-in', '--band-a', '--band-b'].map((name) => styleOf(bar, name));
  same(styleOf(bar, 'background'), `linear-gradient(to right, ${out} ${from}, ${inside} ${from}, ${inside} ${to}, ${out} ${to})`, 'vier Stopps: draussen, drinnen, draussen');
  for (const prop of ['opacity', 'filter']) assert([null, '1', 'none'].includes(styleOf(bar, prop)), `nie ueber Opacity auf Text: ${prop} ${styleOf(bar, prop)}`);
});

// --- Physische Seiten in CSS-Deklarationen -------------------------------
// Beide RTL-Guards unten lesen Werte ueber DIESE Helfer. Sie zaehlen die
// Klammertiefe, statt mit einem Regex an der ersten `)` zu raten:
// `calc(-1 * var(--space-1))` ist EIN Wert, auch mit Leerzeichen und
// geschachtelten Klammern.
// Was in einem CSS-String steht oder hinter einem Backslash, ist Text und
// keine Syntax: `content: "("` oeffnet keine Klammer, `content: ")"` schliesst
// keine, und ein `;` im String trennt keine Deklaration. Ohne das schluckte
// eine einzige solche Klammer jede Deklaration dahinter, und der Guard sah
// den Rest der Regel nicht mehr. Ein Zeilenende beendet einen offenen String
// (so liest ihn auch der Browser) - in CSS sind das \n, \r\n, \r und \f
// (#1709) -, und eine ueberzaehlige `)` zaehlt nicht
// ins Minus - sonst waere wieder alles dahinter "geschachtelt". In einem
// `url(` ohne Anfuehrungszeichen ist bis zur `)` alles Adresse, auch ein
// Anfuehrungszeichen: es oeffnet dort keinen String.
function splitTopLevel(text, isSeparator) {
  const out = [];
  let depth = 0;
  let quote = '';
  let rawUrl = false;
  let cur = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      // Ein Backslash vor dem Zeilenende setzt den String fort, und CRLF ist
      // EIN Zeilenende: bliebe das \n stehen, beendete es den String.
      const escaped = text.startsWith('\r\n', i + 1) ? '\r\n' : text[i + 1];
      cur += ch + escaped;
      i += escaped.length;
      continue;
    }
    if (rawUrl) {
      if (ch === ')') rawUrl = false;
      cur += ch;
      continue;
    }
    if (quote) {
      if (ch === quote || ch === '\n' || ch === '\r' || ch === '\f') quote = '';
      cur += ch;
      continue;
    }
    if (ch === '(' && /(?:^|[^\w-])url$/i.test(cur) && !/^\s*["']/.test(text.slice(i + 1))) {
      rawUrl = true;
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && isSeparator(ch)) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((part) => part.trim()).filter(Boolean);
}
/** Werte einer Deklaration, an Leerraum ausserhalb von Klammern getrennt. */
const cssWords = (value) => splitTopLevel(value, (ch) => /\s/.test(ch));
/**
 * Der Wert, wie er mit den Fallbacks aller var() darin aussieht:
 * `var(--x, 0 1px 0 2px)` ist fuer cssWords() EIN Wort, greift der Fallback,
 * sind es vier (#1709). Geschachtelte Fallbacks werden mit aufgeloest.
 */
function withVarFallbacks(value) {
  // Jeder var()-Aufruf bis zu SEINER schliessenden Klammer - ein Wort kann
  // mehrere tragen (`var(--a, 1px)/var(--b, 2px)`), Strings zaehlen nicht mit.
  let out = '';
  let i = 0;
  while (i < value.length) {
    const call = /^var\(/i.test(value.slice(i, i + 4)) && !/[\w-]/.test(value[i - 1] ?? '');
    if (!call) {
      out += value[i];
      i += 1;
      continue;
    }
    let depth = 0;
    let quote = '';
    let comma = -1;
    let end = i + 3;
    for (; end < value.length; end += 1) {
      const ch = value[end];
      if (ch === '\\') { end += 1; continue; }
      if (quote) { if (ch === quote) quote = ''; continue; }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(') depth += 1;
      else if (ch === ')') { depth -= 1; if (depth === 0) break; }
      else if (ch === ',' && depth === 1 && comma < 0) comma = end;
    }
    out += comma < 0 ? value.slice(i, end + 1) : withVarFallbacks(value.slice(comma + 1, end)).trim();
    i = end + 1;
  }
  return out;
}
/** `[{ prop, value, text }]` eines Regelrumpfs aus eachRule(), ohne `!important`. */
function cssDeclarations(body) {
  return splitTopLevel(body, (ch) => ch === ';').flatMap((decl) => {
    const colon = decl.indexOf(':');
    if (colon < 1) return [];
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).replace(/!\s*important/i, '').trim().replace(/\s+/g, ' ');
    return [{ prop, value, text: `${prop}: ${value}` }];
  });
}
// Vier Werte heissen oben/rechts/unten/links; ein, zwei und drei Werte sind
// seitengleich, weil rechts und links denselben Wert bekommen.
const BOX_SHORTHANDS = new Set([
  'inset', 'margin', 'padding', 'border-width', 'border-style', 'border-color', 'scroll-margin', 'scroll-padding',
]);
// Eigenschaften, deren WERT eine Seite nennen kann. justify-* steht bewusst
// nicht hier: dort gibt es start/end, und left/right bedeutet etwas anderes.
const SIDE_KEYWORD_PROPS = new Set([
  'text-align', 'float', 'clear', 'transform-origin', 'background-position', 'background-position-x', 'object-position',
]);
/**
 * Die Deklarationen eines Regelrumpfs, die an einer physischen Seite haengen
 * (als `prop: value`). Custom Properties zaehlen nicht - `--band-to: left`
 * ist ein Wert, den erst die lesende Regel zu einer Seite macht.
 */
function physicalSideDeclarations(body) {
  return cssDeclarations(body).filter(({ prop, value }) => {
    if (prop.startsWith('--')) return false;
    // Langformen: left, right, margin-left, border-right-color,
    // scroll-padding-left, border-top-left-radius ...
    if (/(?:^|-)(?:left|right)(?:-|$)/.test(prop)) return true;
    // Kurzformen zaehlen so, wie sie dastehen, UND so, wie sie mit ihren
    // var()-Fallbacks aussehen - jede der beiden Lesarten kann greifen.
    const readings = [value, withVarFallbacks(value)];
    if (BOX_SHORTHANDS.has(prop)) {
      return readings.some((reading) => {
        const v = cssWords(reading);
        return v.length === 4 && v[1] !== v[3];
      });
    }
    if (prop === 'border-radius') {
      // Ecken: oben-links, oben-rechts, unten-rechts, unten-links - je vor und
      // hinter dem `/` (waagrechte und senkrechte Halbachse). Gespiegelt
      // tauschen oben-links/oben-rechts und unten-links/unten-rechts.
      return readings.some((reading) => splitTopLevel(reading, (ch) => ch === '/').some((half) => {
        const [tl, tr = tl, br = tl, bl = tr] = cssWords(half);
        return tl !== tr || br !== bl;
      }));
    }
    if (SIDE_KEYWORD_PROPS.has(prop)) {
      return splitTopLevel(value, (ch) => /[\s,]/.test(ch)).some((word) => /^(?:left|right)$/i.test(word));
    }
    return false;
  }).map(({ text }) => text);
}

test('RTL-Leser: eine Klammer in einem CSS-String oder hinter einem Backslash verdeckt keine Deklaration', () => {
  // Der Leser selbst, ohne Stylesheet: was er hier verschluckt, prueft der
  // Guard darunter gar nicht erst.
  const seen = (body) => physicalSideDeclarations(body).join('; ');
  const blind = [
    ['content: "("; margin-left: 1px', 'margin-left: 1px'],
    ["content: '('; margin-left: 1px", 'margin-left: 1px'],
    ['content: ")"; margin-left: 1px', 'margin-left: 1px'],
    ['content: "\\"("; margin-left: 1px', 'margin-left: 1px'],
    ["content: '\\')'; margin-left: 1px", 'margin-left: 1px'],
    ['content: "\'("; margin-left: 1px', 'margin-left: 1px'],
    ['background-image: url("a)b"); margin-left: 1px', 'margin-left: 1px'],
    ['background-image: url("a(b"); float: right', 'float: right'],
    ['background-image: url(a\\)b.png); margin-left: 1px', 'margin-left: 1px'],
    ['background-image: url(a\\(b.png); margin-left: 1px', 'margin-left: 1px'],
    ['background-image: url(a.png); margin-left: 1px', 'margin-left: 1px'],
    ["background-image: url(a'b.png); margin-left: 1px", 'margin-left: 1px'],
    ['background-image: URL( a"(b.png ); margin-left: 1px', 'margin-left: 1px'],
    ['content: "("; margin: 0 1px 0 2px', 'margin: 0 1px 0 2px'],
    ['content: "(\n; margin-left: 1px', 'margin-left: 1px'],
    ['content: "a\\\nb ( c"; margin-left: 1px', 'margin-left: 1px'],
    ['content: "a\\\r\nb ( c"; margin-left: 1px', 'margin-left: 1px'],
    ['margin: 0 ); margin-left: 1px', 'margin-left: 1px'],
  ];
  for (const [body, want] of blind) {
    assert(seen(body) === want, `${JSON.stringify(body)}: gesehen "${seen(body)}", erwartet "${want}"`);
  }
  // Umgekehrt: Text IN einem String ist keine Deklaration.
  const quiet = [
    'content: "x; margin-left: 1px"; color: red',
    "content: 'a; float: right; b'; color: red",
    'content: "a\\\r\nb; margin-left: 1px"; color: red',
    'content: "("; margin-inline-start: 1px',
    'quotes: "(" ")"; padding: 0 1px 0 1px',
    'background-image: url(a.png); margin-inline: 0 1px',
  ];
  for (const body of quiet) {
    assert(seen(body) === '', `${JSON.stringify(body)}: faelschlich gemeldet "${seen(body)}"`);
  }
  // Der String bleibt EIN Wort, auch mit Leerraum darin.
  assert(JSON.stringify(cssWords('0 "a b" 0 \'c ) d\'')) === JSON.stringify(['0', '"a b"', '0', "'c ) d'"]),
    `Worte: ${JSON.stringify(cssWords('0 "a b" 0 \'c ) d\''))}`);
});

test('RTL-Leser: var()-Fallback, background-position-x und ein Zeilenende im String (#1709)', () => {
  const seen = (body) => physicalSideDeclarations(body).join('; ');
  const blind = [
    // Ein Fallback ist ein Wert: greift er, setzt er links und rechts
    // verschieden - auch wenn var() fuer cssWords() EIN Wort ist.
    ['margin: var(--x, 0 1px 0 2px)', 'margin: var(--x, 0 1px 0 2px)'],
    ['padding: 0 var(--x, 1px 0 2px)', 'padding: 0 var(--x, 1px 0 2px)'],
    ['margin: var(--a, var(--b, 0 1px 0 2px))', 'margin: var(--a, var(--b, 0 1px 0 2px))'],
    ['scroll-margin: var(--x,0 1px 0 2px)', 'scroll-margin: var(--x,0 1px 0 2px)'],
    ['border-radius: var(--r, 1px 0)', 'border-radius: var(--r, 1px 0)'],
    ['border-radius: var(--r, 1px 0)/var(--s, 2px)', 'border-radius: var(--r, 1px 0)/var(--s, 2px)'],
    // Die Achsen-Langform nennt die Seite genauso wie die Kurzform.
    ['background-position-x: left', 'background-position-x: left'],
    ['background-position-x: right 4px', 'background-position-x: right 4px'],
    // Ein Zeilenende beendet einen offenen String - in CSS sind das \n,
    // \r\n, \r und \f, nicht nur \n.
    ['content: "(\r; margin-left: 1px', 'margin-left: 1px'],
    ['content: "(\f; margin-left: 1px', 'margin-left: 1px'],
    ["content: '(\r; float: right", 'float: right'],
  ];
  const missed = blind.filter(([body, want]) => seen(body) !== want)
    .map(([body, want]) => `${JSON.stringify(body)}: gesehen "${seen(body)}", erwartet "${want}"`);
  const quiet = [
    'margin: var(--x, 0 1px 0 1px)',
    'margin: var(--x, 0 1px)',
    'margin: var(--x)',
    'padding: var(--x, 0) 1px',
    'border-radius: var(--r, 4px)',
    'border-radius: var(--r, 1px 1px 2px 2px)',
    'border-radius: var(--r, 1px 1px)/var(--r, 1px 1px)',
    'margin: var(--a, 1px) var(--b, 2px) var(--c, 3px) var(--b, 2px)',
    'background-position-x: center',
    'background-position-y: top',
    'content: "a\\\rb; margin-left: 1px"; color: red',
  ];
  const loud = quiet.filter((body) => seen(body) !== '').map((body) => `${JSON.stringify(body)}: faelschlich gemeldet "${seen(body)}"`);
  assert(missed.length + loud.length === 0, [...missed, ...loud].join('\n    '));
});

test('eachRule(): ein String schneidet keine Regel ab, und ein Kommentarzeichen im String ist keins (#1709)', () => {
  // Der geteilte Scanner, nicht der Deklarationsleser: was eachRule() hier
  // abschneidet, bekommt physicalSideDeclarations() nie zu sehen.
  const sides = (css) => [...eachRule(css)]
    .map((r) => `${r.at.length ? `${r.at.join(' ')} > ` : ''}${r.selector} => ${physicalSideDeclarations(r.body).join('; ')}`);
  const cases = [
    ['.a { content: "}"; margin-left: 1px }', ['.a => margin-left: 1px']],
    [".a { content: '}'; margin-left: 1px }", ['.a => margin-left: 1px']],
    ['.a { content: "\\"}"; margin-left: 1px }', ['.a => margin-left: 1px']],
    ['.a { content: "{"; margin-left: 1px } .b { float: right }', ['.a => margin-left: 1px', '.b => float: right']],
    ['.a { content: "/*"; margin-left: 1px; content: "*/" }', ['.a => margin-left: 1px']],
    ['.a { content: "*/"; margin-left: 1px } /* } */ .b { float: right }', ['.a => margin-left: 1px', '.b => float: right']],
    ['.a { background: url(a}b.png); margin-left: 1px }', ['.a => margin-left: 1px']],
    // Wie viel Leerraum auch vor dem Anfuehrungszeichen steht: das url() ist quotiert.
    [`.a { background: url(${' '.repeat(80)}"a)b.png"); margin-left: 1px } .b { float: right }`,
      ['.a => margin-left: 1px', '.b => float: right']],
    ['.a[title="}"] { margin-left: 1px }', ['.a[title="}"] => margin-left: 1px']],
    ['.a[title=";"] { margin-left: 1px }', ['.a[title=";"] => margin-left: 1px']],
    // Ein maskiertes Anfuehrungszeichen ausserhalb eines Strings oeffnet keinen.
    ['.foo\\"bar { margin-left: 1px } .b { float: right }', ['.foo\\"bar => margin-left: 1px', '.b => float: right']],
    ['@media (min-width: 1px) { .a { content: "}"; margin-left: 1px } .b { float: right } }',
      ['@media (min-width: 1px) > .a => margin-left: 1px', '@media (min-width: 1px) > .b => float: right']],
    // Ein Zeilenende beendet einen offenen String, die Klammer danach zaehlt.
    ['.a { content: "x\n} .b { margin-left: 1px }', ['.a => ', '.b => margin-left: 1px']],
    ['.a { content: "x\r} .b { margin-left: 1px }', ['.a => ', '.b => margin-left: 1px']],
    // Was schon vorher galt, gilt weiter.
    ['.a { /* } */ margin-left: 1px }', ['.a => margin-left: 1px']],
    ['.a{} .b{} .c{} .d{}', ['.a => ', '.b => ', '.c => ', '.d => ']],
    ['@keyframes k { from { left: 0 } } .a { float: left }', ['.a => float: left']],
  ];
  const wrong = cases.filter(([css, want]) => JSON.stringify(sides(css)) !== JSON.stringify(want))
    .map(([css, want]) => `${JSON.stringify(css)}: ${JSON.stringify(sides(css))}, erwartet ${JSON.stringify(want)}`);
  assert(wrong.length === 0, wrong.join('\n    '));
});

test('Baender in RTL: offene Kante, Chevron und Nachbarmonat-Toenung kippen mit der Schreibrichtung (#1467)', () => {
  // Das Raster kippt in RTL selbst: Spalte 1 steht rechts, `first` und
  // --band-out-start zaehlen vom Zeilenanfang. Was an einer SEITE des Bands
  // haengt, muss darum logisch sein oder unter [dir="rtl"] eigens kippen. Dass
  // KEINE Regel des Kalenders an einer physischen Seite haengt, sagt der Fall darunter.
  // Der Telefon-Monat zeichnet keine Baender.
  const html = monthHtml();
  const pages = ['ltr', 'rtl'].map((dir) => inPage(html, { dir }));
  for (const env of [WIDE, atWidth(WIDE, 800)]) {
    assert(/data-lucide="chevron-left" class="cal-band__cont cal-band__cont--before"/.test(html)
      && /data-lucide="chevron-right" class="cal-band__cont cal-band__cont--after"/.test(html), 'vorn chevron-left, hinten chevron-right');
    for (const [i, page] of pages.entries()) {
      // (1) Offene Kante, Einzug und Rundung haengen am Zeilenanfang und -ende.
      const open = elementOf(page, '.month-bands > .cal-band--after');
      same(px(styleOf(open, 'margin-inline-end', env)), 0, 'das offene Ende laeuft bis an die Zeilengrenze');
      assert(px(styleOf(open, 'margin-inline-start', env)) > 0, 'der echte Anfang rueckt ein');
      same(`${styleOf(open, 'border-start-end-radius', env)} ${styleOf(open, 'border-end-end-radius', env)}`, '0 0', 'das offene Ende verliert die Rundung am Zeilenende');
      const next = elementOf(page, '.month-bands > .cal-band--before');
      same(px(styleOf(next, 'margin-inline-start', env)), 0, 'die Fortsetzung beginnt an der Zeilengrenze');
      assert(px(styleOf(next, 'margin-inline-end', env)) > 0, 'ihr echtes Ende rueckt ein');
      // (2) Das Zeichen: unter RTL gespiegelt, das hintere per logischem auto-Rand am Zeilenende.
      for (const [band, side] of /** @type {[any, string][]} */ ([[open, 'after'], [next, 'before']])) {
        const cont = elementOf(band, `.cal-band__cont--${side}`);
        same(styleOf(cont, 'transform', env) ?? 'none', i ? 'scaleX(-1)' : 'none', `das Zeichen (${side}) zeigt ${i ? 'in RTL zur anderen Seite' : 'in LTR, wie es gezeichnet ist'}`);
        if (side === 'after') same(styleOf(cont, 'margin-inline-start', env), 'auto', 'das hintere Zeichen steht am Zeilenende');
      }
      // (3) Die Toenung: die Stopps messen vom Anfang des Bands; physisch ist nur
      // die Richtung des Verlaufs, und die kippt unter RTL mit, sonst laege die
      // Grenze in der gespiegelten Spalte.
      const tint = elementOf(page, '.month-bands > .cal-band--outside');
      assert(styleOf(tint, 'background', env)?.startsWith(`linear-gradient(to ${i ? 'left' : 'right'},`), `Richtung des Verlaufs (${i ? 'rtl' : 'ltr'}): ${styleOf(tint, 'background', env)}`);
    }
  }
});

test('Kalender in RTL: keine Regel in calendar.css haengt an einer physischen Seite', () => {
  // Unter dir="rtl" steht die Zeitspalte rechts und Spalte 1 des Rasters
  // ebenfalls. Eine Fuge per border-left, ein Einzug per margin-left oder
  // eine Jetzt-Linie ab `left: <Zeitspalte>` bleibt dann auf der LTR-Seite:
  // die Linien der Ganztags-Zeile laufen 1px neben denen des Zeitrasters, die
  // Monatszelle zieht eine Linie an den Aussenrand, die Beschriftung klebt an
  // der falschen Kante, und die Jetzt-Linie ueberdeckt die Zeitspalte.
  // Geprueft wird jede Regel der Datei (auch in @media), nicht eine Liste -
  // eine neue Regel mit border-right soll hier auffallen, nicht erst in RTL.
  const all = [...eachRule(calendarCss)];
  const where = (r) => `${r.selector.trim()}${r.at.length ? ` (in ${r.at.join(' ')})` : ''}`;

  // Ausnahmen nennen die Deklarationen, die sie erlauben - nicht die ganze
  // Regel - in der Schreibweise, die physicalSideDeclarations() liefert.
  // Regel und Ausnahme gehen durch denselben Leser: was er als physisch
  // meldet, muss hier woertlich stehen, und was hier steht, muss er in der
  // Regel noch als physisch melden. Eine neue border-left in einer gelisteten
  // Regel faellt so genauso auf wie in jeder anderen.
  const exceptions = {
    // links und rechts 0: die Linie spannt die ganze Spalte, in beiden Richtungen gleich
    '.week-view__hour-line': ['left: 0', 'right: 0'],
    '.week-view__now-line': ['left: 0', 'right: 0'],
    // left: 50% mit translateX(-50%) zentriert, die Richtung spielt keine Rolle
    '.day-view__empty-hint': ['left: 50%'],
  };
  const used = new Set();
  for (const r of all) {
    const found = physicalSideDeclarations(r.body);
    if (found.length === 0) continue;
    const key = r.selector.trim().replace(/\s+/g, ' ');
    const allowed = exceptions[key] ?? [];
    if (key in exceptions) used.add(key);
    for (const decl of allowed) {
      assert(found.includes(decl), `${where(r)} ist als Ausnahme gelistet, ihr Grund stimmt aber nicht mehr (${decl} fehlt): ${r.body}`);
    }
    const rest = found.filter((decl) => !allowed.includes(decl));
    assert(rest.length === 0, `${where(r)} haengt an einer physischen Seite: ${rest.join('; ')}`);
  }
  // Eine Ausnahme, deren Regel keine physische Seite mehr hat (oder die es
  // nicht mehr gibt), ist tot: sie wuerde die naechste physische Seite unter
  // demselben Selektor still durchwinken.
  for (const key of Object.keys(exceptions)) {
    assert(used.has(key), `Ausnahme ohne Treffer - die Regel hat keine physische Seite mehr oder heisst anders: ${key}`);
  }
  // Die Zentrierung ist eine Bedingung, keine Seite: ohne translateX(-50%)
  // stuende der Hinweis ab der Mitte nach rechts.
  const hint = elementOf(dayPage({ events: [], tasks: [], holidays: [], scheduleEntries: [] }), '.day-view__empty-hint');
  same(`${styleOf(hint, 'left')} ${styleOf(hint, 'transform')}`, '50% translateX(-50%)', '.day-view__empty-hint zentriert');

  // Was an einer Seite haengt, haengt an der des Zeilenlaufs: gemessen an den gezeichneten Ansichten.
  const [month, week, day] = [monthPage(false), weekPage(), dayPage()];
  // Die Unterliste der Entsorgung zeichnet das Filterblatt; der Icon-Dialog
  // braucht ein echtes Dokument, darum steht seine Trefferliste nur als Klasse da.
  let layers = '';
  withMonthState({ ...RICH, layerWaste: true, wasteOccurrences: [{ key: '1:1', type_id: 1, type_name: 'Bioabfall', date_key: RICH_DAY, color: '#3b82f6', icon: 'trash-2' }] }, () => {
    layers = calendarHelpers.buildLayerRowsHtml(calendarHelpers.availableLayers());
  });
  const sheets = inPage(`${layers}<div class="event-icon-dialog__results"></div>`);
  /** @type {[any, string, string, string | RegExp, { pseudo?: string }?][]} */
  const expect = [
    [month, '.month-day', 'border-inline-end-style', 'solid'],
    [month, '.month-day:last-child', 'border-inline-end-style', 'none'],
    [week, '.week-view__day-header', 'border-inline-start-style', 'solid'],
    [week, '.week-view__col', 'border-inline-start-style', 'solid'],
    [day, '.day-view__col', 'border-inline-start-style', 'solid'],
    [day, '.allday-cell', 'border-inline-start-style', 'solid'],
    [week, '.allday-col', 'border-inline-start-style', 'solid'],
    [week, '.allday-row--week .allday-cell', 'border-inline-start-width', '0'],
    [week, '.week-view__time-slot', 'padding-inline-end', /^[1-9]/],
    [week, '.calendar-all-day-label', 'text-align', 'end'],
    [day, '.day-view__now-line', 'inset-inline', new RegExp(`^${styleOf(elementOf(day, '.day-view__times'), 'width')} 0$`)],
    [week, '.week-view__now-line', 'inset-inline-start', /^-/, { pseudo: 'before' }],
    [day, '.cal-chip__assigned', 'margin-inline-start', 'auto'],
    // Hinter dem „bis" eines Bands teilen sich sonst zwei auto-Raender den Platz.
    [week, '.cal-band__until + .cal-chip__assigned', 'margin-inline-start', '0'],
    [sheets, '.cal-filters__nested', 'margin-inline-start', /^[1-9]/],
    [sheets, '.event-icon-dialog__results', 'padding-inline-end', /^[1-9]/],
  ];
  for (const [page, sel, prop, wanted, more] of expect) {
    const got = String(styleOf(select(page, sel).at(sel.endsWith(':last-child') ? -1 : 0), prop, WIDE, more));
    assert(typeof wanted === 'string' ? got === wanted : wanted.test(got), `${sel} ${prop}: ${got}`);
  }
});
test('Monatszelle: der Fokusring liegt ueber der Band-Schicht, die Zelle nicht', () => {
  // Ein Band liegt in `.month-bands` (z-index 1) ueber den Zellen. Hob sich die
  // fokussierte Zelle mit z-index 1 an, malte die spaetere Schicht trotzdem
  // darueber und deckte die Seiten des Rings. Hoebe sie sich hoeher, verschwaende
  // das Band unter ihrer Flaeche. Also: Ring auf ::after ueber der Schicht.
  const page = monthPage(false);
  const cell = dayCell(page, '2026-09-18');
  const state = inState(cell, 'focus-visible');
  const ring = (/** @type {string} */ prop) => styleOf(cell, prop, WIDE, { state, pseudo: 'after' });
  const layer = Number(styleOf(elementOf(page, '.month-bands'), 'z-index') ?? NaN);
  assert(Number.isFinite(layer), 'die Band-Schicht hebt sich per z-index');
  same(styleOf(cell, 'z-index', WIDE, { state }), null, 'die Zelle bildet keinen eigenen Stapel');
  same(styleOf(cell, 'position', WIDE, { state }), 'relative', 'die Zelle ist Bezug fuer den Ring');
  assert(Number(ring('z-index')) > layer, `der Ring steht ueber der Schicht: ${ring('z-index')} gegen ${layer}`);
  same(ring('outline'), meant(cell, 'var(--focus-ring-width) solid var(--focus-ring-color)'), 'der Ring liest die Tokens');
  same(ring('outline-offset'), meant(cell, 'var(--focus-ring-offset-inset)'), 'innen');
  same(ring('position'), 'absolute', 'der Ring deckt die Zelle');
  same(ring('inset'), '0', 'bis an ihre Raender');
  same(ring('pointer-events'), 'none', 'und faengt keinen Klick');
  assert(ring('content') !== null && styleOf(cell, 'z-index', WIDE, { pseudo: 'after' }) === null, 'ohne Fokus kein Ring');
});

test('Baender: der gesprochene Name nennt Titel, Zeitraum und bei Fortsetzung „Fortsetzung"', () => {
  const span = calendarHelpers.spokenDateSpan('2026-10-13', '2026-10-15');
  assert(span === 'calendar.dateSpanSpoken{"from":"13.","to":"15. Oktober"}', `verdichtet „13. bis 15. Oktober": ${span}`);
  const across = calendarHelpers.spokenDateSpan('2026-12-30', '2027-01-02');
  assert(/"from":"30\. Dezember 2026","to":"2\. Januar 2027"/.test(across), `ueber den Jahreswechsel mit Jahr: ${across}`);
  assert(!/[\u2013\u2014]/.test(span + across), 'kein Gedankenstrich im gesprochenen Zeitraum');

  const ev = bandEvent(8, '2026-10-30', '2026-11-02', { title: 'Reise' });
  const [first] = segmentsFor([ev], bandDays('2026-10-26')).bands;
  const [second] = segmentsFor([ev], bandDays('2026-11-02')).bands;
  const label = (html) => (/aria-label="([^"]*)"/.exec(html)?.[1] ?? '').replaceAll('&quot;', '"');
  const a = label(calendarHelpers.renderWeekBand(first));
  const b = label(calendarHelpers.renderWeekBand(second));
  assert(a.startsWith('Reise, calendar.dateSpanSpoken') && !a.includes('calendar.bandContinued'),
    `Anfang: Titel und Zeitraum, keine Fortsetzung: ${a}`);
  assert(b.includes('calendar.dateSpanSpoken') && b.includes('calendar.bandContinued'),
    `Folgewoche: Zeitraum und „Fortsetzung": ${b}`);
  // Die Tagesansicht zeigt dasselbe Stueck einzeln: Name mit Zeitraum und Tag.
  const day = label(calendarHelpers.renderAllDayEvent(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-10-31'));
  assert(day.includes('calendar.dateSpanSpoken') && day.includes('calendar.bandContinued')
    && day.includes('calendar.multiDayPosition{"day":2,"total":4}'), `Tagesansicht, Tag 2: ${day}`);
});

test('Monatszelle und Liste: „Tag 2 von 3" und „und N weitere" (Re-Kritik 2026-09-25)', () => {
  const ev = bandEvent(9, '2026-10-13', '2026-10-15', { title: 'Städtereise' });
  assert(JSON.stringify(calendarHelpers.multiDayPosition(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-10-14')) === '{"day":2,"count":3}', 'Tag 2 von 3');
  assert(calendarHelpers.multiDayPosition(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-10-16') === null, 'ausserhalb: nichts');
  assert(calendarHelpers.multiDayPosition(/** @type {CalendarEvent} */ (/** @type {unknown} */ (bandEvent(10, '2026-10-13', '2026-10-13'))), '2026-10-13') === null, 'eintaegig: nichts');
  const cell = calendarHelpers.monthDayAriaLabel('2026-10-14', 4,
    [/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'A' })), /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'B' })), /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'C' }))]);
  assert(cell.endsWith('Städtereise (calendar.multiDayPosition{"day":2,"total":3}), A, B calendar.monthDayMoreTitles{"count":1}'),
    `vier Eintraege, drei Titel, der Rest als Zahl: ${cell}`);
  const all = calendarHelpers.monthDayAriaLabel('2026-10-14', 2, [/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'A' })), /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ title: 'B' }))]);
  assert(!all.includes('monthDayMoreTitles'), `alle genannt, kein Rest: ${all}`);
  const row = calendarHelpers.renderAgendaEvent(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ (ev)), '2026-10-14');
  assert(/class="calendar-meta-item__day">calendar\.multiDayPosition\{&quot;day&quot;:2,&quot;total&quot;:3\}</.test(row),
    `die Listenzeile nennt den Tag sichtbar: ${row}`);
});

test('Monatszelle: ein Band ist kein Chip in seinen Zellen, zaehlt aber mit', () => {
  const ev = bandEvent(11, '2026-10-13', '2026-10-15', { title: 'Städtereise' });
  const previous = { ...calendarHelpers.state };
  try {
    Object.assign(calendarHelpers.state, {
      events: [ev], tasks: [], holidays: [], scheduleEntries: [], people: new Set(), hiddenSources: new Set(),
      assignedToMe: false, layerBirthdays: true, layerSchedule: false, layerWaste: false,
    });
    const band = segmentsFor([ev], bandDays('2026-10-12'));
    const html = calendarHelpers.renderMonthDay('2026-10-14', true, { band: { depth: band.depth[2], events: band.events } });
    assert(!/class="month-day__event"/.test(html), `kein Chip des Bands in der Zelle: ${html}`);
    assert(/data-total="1"/.test(html), 'die Zelle zaehlt das Band mit');
    assert(/class="month-day__lanes" style="--lanes:1"/.test(html), 'die Zelle haelt die Spur frei');
    const phone = calendarHelpers.renderMonthDay('2026-10-14', true, { split: true });
    assert(/class="month-day__event"/.test(phone), 'am Telefon bleibt es beim Punkt je Tag');
  } finally {
    Object.assign(calendarHelpers.state, previous);
  }
});

// --------------------------------------------------------
// R10 L5: die Agenda ist Liste + Detail
// --------------------------------------------------------

test('Agenda: jede Terminzeile ist je Tag eindeutig waehlbar, Haushaltshilfe-Besuche nicht', () => {
  const ev = { id: 9, title: 'Serie', start_datetime: '2026-10-14T10:00:00', end_datetime: '2026-10-14T11:00:00' };
  assert(calendarHelpers.agendaMdId(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev)), '2026-10-14') === '9.2026-10-14', 'Termin UND Tag - eine Serie steht an mehreren Tagen');
  const row = calendarHelpers.renderAgendaEvent(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ (ev)), '2026-10-14');
  assert(/data-md-id="9\.2026-10-14"/.test(row), `die Zeile traegt ihre Auswahl-ID: ${row}`);
  const visit = { ...ev, housekeeping_visit_id: 3 };
  assert(calendarHelpers.agendaMdId(/** @type {CalendarEvent} */ (/** @type {unknown} */ (visit)), '2026-10-14') === null, 'ein Besuch oeffnet sein eigenes Modul');
  assert(!/data-md-id/.test(calendarHelpers.renderAgendaEvent(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ (visit)), '2026-10-14')), 'und steht nicht zur (Vor-)Wahl');
});

test('Agenda: die Auswahl-ID findet das Vorkommen ihres Tages, sonst den Termin', () => {
  const previous = calendarHelpers.state.events;
  try {
    calendarHelpers.state.events = [
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 9, start_datetime: '2026-10-07T10:00:00' })),
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 9, start_datetime: '2026-10-14T10:00:00' })),
      /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 4, start_datetime: '2026-10-13T00:00:00' })),
    ];
    assert(calendarHelpers.eventForAgendaMdId('9.2026-10-14') === calendarHelpers.state.events[1], 'das Vorkommen am Tag');
    assert(calendarHelpers.eventForAgendaMdId('4.2026-10-14') === calendarHelpers.state.events[2], 'mehrtaegig: Tag 2 zeigt den Termin');
    assert(calendarHelpers.eventForAgendaMdId('77.2026-10-14') === null, 'unbekannt: kein Termin (Leerzustand)');
    assert(calendarHelpers.eventForAgendaMdId('9:x') === null, 'fremde Form: keine Vermutung');
  } finally {
    calendarHelpers.state.events = previous;
  }
});

test('Agenda: Liste + Detail nur in der Agenda, mit Detailspalte aus dem Baustein', () => {
  const src = calendarSource();
  assert(/page\?\.classList\.toggle\('app-page--list-detail', state\.view === 'agenda'\)/.test(src),
    'der Container der Schwelle steht nur in der Agenda an der Seitenwurzel');
  const from = src.indexOf('function renderAgendaView');
  const agenda = src.slice(from, src.indexOf('\n// Termin-Suche (#471)', from));
  assert(/<div class="split-view calendar-agenda-split">/.test(agenda), 'die Agenda steht in .split-view');
  assert(/class="agenda-view page-scrollport split-view__list"/.test(agenda), 'die Liste ist die linke Spalte');
  assert(/splitViewDetailHtml\(\{/.test(agenda), 'rechts die Spalte aus dem Baustein');
  assert(/mountAgendaDetail\(container\)/.test(agenda), 'und der Baustein haengt sich ein');
  // Die Zeile oeffnet ueber den Baustein: Spalte ab der Schwelle, darunter wie bisher.
  const act = src.slice(src.indexOf('function handleDayRowActivation'), src.indexOf('function eventForAgendaMdId'));
  assert(/if \(_agendaMd && evEl\.dataset\.mdId\) \{ _agendaMd\.open\(evEl\.dataset\.mdId, evEl\); return; \}/.test(act),
    'der Klick geht durch den Baustein');
  // Ein Zahl-Link der globalen Suche bleibt beim Kalender (Vorkommen am Zieltag).
  assert(/claimInitial: !\(open && \/\^\\d\+\$\/\.test\(open\)\)/.test(src), 'der Baustein beansprucht nur <id>.<Tag>');
});

// Codex P2 zu R10: die Detailspalte schreibt `?open=<id>.<Tag>`, der Aufbau
// las nur `^\d+$`. Neuladen oder Teilen setzte den Cursor auf heute, der Tag
// lag ausserhalb der geladenen Agenda, und die Auswahl fiel weg.
test('Agenda: ein geteilter Auswahl-Link <id>.<Tag> positioniert Cursor und Termin wie ?open=<id>&date=', () => {
  assert(typeof calendarHelpers.openDeepLink === 'function', 'openDeepLink fehlt im __test-Export');
  const p = (qs) => JSON.stringify(calendarHelpers.openDeepLink(new URLSearchParams(qs)));
  const eq = (qs, want, msg) => assert(p(qs) === JSON.stringify(want), `${msg ?? qs}: ${p(qs)}`);
  eq('open=12.2026-10-14', { id: '12', date: '2026-10-14' }, 'die Form der Detailspalte');
  eq('open=12', { id: '12', date: '' }, 'der Zahl-Link der Suche bleibt');
  eq('open=12&date=2026-06-29', { id: '12', date: '2026-06-29' }, 'mit Vorkommen-Tag');
  eq('open=12.2026-10-14&date=2026-06-29', { id: '12', date: '2026-10-14' }, 'der Tag der Auswahl gewinnt');
  eq('open=12.x', null, 'fremde Form: keine Vermutung');
  eq('open=abc', null);
  eq('', null);
  // Der Aufbau liest die Adresse nur ueber diesen Leser: der Termin wird
  // geladen, der Cursor steht auf seinem Tag (deepLinkTargetDate).
  const src = calendarSource();
  const page = src.slice(src.indexOf('export async function render('), src.indexOf('// Toolbar\n', src.indexOf('export async function render(')));
  assert(/const openLink\s*=\s*openDeepLink\(params\)/.test(page), 'render() liest ?open= ueber openDeepLink');
  assert(!/\/\^\\d\+\$\/\.test\(openId\)/.test(page), 'kein Zahl-Riegel mehr vor dem Laden des Termins');
  assert(/const dateParam\s*=\s*openLink \? openLink\.date/.test(page), 'der Tag des Links wird der Zieltag');
});

test('Rasterbloecke nennen im Namen den Tag ihrer Spalte, die Agenda nicht (A2 P2-2)', () => {
  // Im Wochen- und Tagesraster tragen die Spalten kein Label: "Fussball,
  // 14:00" sagte nicht, an welchem der sieben Tage. Die Agenda-Zeile steht
  // unter ihrer Tagesueberschrift und bleibt ohne Wiederholung.
  const views = everyEventView(glyphEvent({ title: 'Fussball' }));
  const label = (html) => /aria-label="([^"]*)"/.exec(html)?.[1] ?? '';
  for (const name of ['Woche', 'Tag', 'Ganztag']) {
    assert(/calendar\.dayLongThursday, 2026-09-24/.test(label(views[name])),
      `${name}: der Name nennt Wochentag und Datum der Spalte: ${label(views[name])}`);
  }
  assert(!/calendar\.dayLong/.test(label(views.Agenda)), `die Agenda wiederholt ihre Tagesueberschrift nicht: ${label(views.Agenda)}`);
  // "Titel, Zeit" beginnt in jeder Ansicht gleich; der Tag folgt der Zeit.
  const week = label(views.Woche);
  assert(week.startsWith('Fussball, calendar.dayRangeLabel') && week.indexOf('dayRangeLabel') < week.indexOf('calendar.dayLong'),
    `Titel und Zeit vor dem Tag: ${week}`);
});

test('Wochenblock-Titel trennen mit Strich statt mitten im Wort (A2 P2-1)', () => {
  const title = elementOf(weekPage(), '.week-event[data-id="71"] .week-event__title > span:last-child');
  assert(title.textContent.includes('Termin 71'), 'Vorbedingung: das letzte Kind ist der Titel');
  same(styleOf(title, 'hyphens'), 'auto', 'ohne hyphens: auto bricht "Betriebsversam|mlung"');
});

// Re-Critique 2026-09-28 (A2 P3, R14 P11): der Wechsel Monat/Woche/Tag/Agenda
// war ein harter Schnitt, danach eine reine Blende. R19 (Critique 2026-10-16):
// er ist raeumlich - die Richtung folgt der Leiste, und die Mechanik ist der
// geteilte Helfer swapRegion (test:motion haelt seine Regeln und die
// reduzierte Bewegung).
test('Ansichtswechsel ist raeumlich: Richtung nach der Leiste, Tausch per swapRegion (R19)', () => {
  const dir = calendarHelpers.viewSwapDirection;
  assert(typeof dir === 'function', 'viewSwapDirection() ist die EINE Stelle fuer die Richtung');
  assert(dir('month', 'week') === 1, 'nach rechts in der Leiste kommt die Ansicht von rechts');
  assert(dir('agenda', 'month') === -1, 'nach links von links');
  assert(dir('day', 'day') === 0);
  const src = calendarSource();
  const onChange = src.slice(src.indexOf("activeClass: 'is-active'"), src.indexOf("attachSegmentIndicator(bar.querySelector<HTMLElement>('.cal-toolbar__views')"));
  assert(/const direction = viewSwapDirection\(state\.view, view\);\s*state\.view = view;/.test(onChange), 'die Richtung kommt aus der Ansicht VOR dem Wechsel');
  assert(/await swapRegion\(_container!\.querySelector<HTMLElement>\('#cal-body'\), \(\) => \{\s*updateLabel\(\);\s*renderView\(\);\s*\}, \{ direction \}\);/.test(onChange),
    'der Neuaufbau laeuft im Wechsel, nicht davor');
  assert(!/cal-view-swap-in/.test(calendarCss), 'die alte Blende ist weg');
});

// Re-Critique 2026-09-28 (A2 P2-7, R14 P12): am Desktop oeffneten die Filter
// ein zentriertes 400x805-Blatt mit Blur-Backdrop - die Wirkung eines Hakens
// war live, aber unsichtbar dahinter. Ab 1024px haengen sie jetzt als
// Popover am Filterknopf, ohne Abdunkeln (Apple Kalender); schmaler bleibt
// es das Blatt.
test('Filter am Desktop: verankertes Popover ohne Abdunkeln statt Blatt (A2 P2-7)', () => {
  const made = [];
  const fakeEl = (tag) => {
    const attrs = new Map();
    const el = {
      tagName: tag, html: '', style: {}, listeners: {}, shown: false, dataset: {},
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      insertAdjacentHTML: (_pos, h) => { el.html += h; },
      addEventListener: (type, fn) => { el.listeners[type] = fn; },
      querySelector: () => null,
      querySelectorAll: () => [],
      showPopover: () => { el.shown = true; },
      hidePopover: () => { el.shown = false; },
      remove: () => {},
      contains: () => false,
      focus: () => {},
      getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
      offsetWidth: 360, offsetHeight: 400,
      attrs,
    };
    made.push(el);
    return el;
  };
  let opened = null;
  const saved = { open: globalThis.__openModal, doc: globalThis.document, win: globalThis.window, he: globalThis.HTMLElement, mm: globalThis.matchMedia };
  const hadWindow = 'window' in globalThis;
  globalThis.__openModal = (opts) => { opened = opts; };
  globalThis.HTMLElement = class { get popover() { return null; } };
  const wide = (q) => ({ matches: /min-width:\s*1024px/.test(q) });
  globalThis.window = { matchMedia: wide, innerWidth: 1440, innerHeight: 900, addEventListener: () => {}, removeEventListener: () => {} };
  globalThis.matchMedia = wide;
  const appended = [];
  globalThis.document = {
    ...(saved.doc ?? {}),
    querySelector: () => null,
    getElementById: () => null,
    createElement: fakeEl,
    body: /** @type {HTMLElement} */ (/** @type {unknown} */ ({ appendChild: (el) => { appended.push(el); return el; } })),
    documentElement: /** @type {HTMLElement} */ (/** @type {unknown} */ ({ clientWidth: 1440, clientHeight: 900 })),
    activeElement: null,
  };
  try {
    calendarHelpers.openCalendarFilters();
  } finally {
    globalThis.__openModal = saved.open;
    globalThis.document = saved.doc;
    if (hadWindow) globalThis.window = saved.win; else delete globalThis.window;
    if (saved.he === undefined) delete globalThis.HTMLElement; else globalThis.HTMLElement = saved.he;
    if (saved.mm === undefined) delete globalThis.matchMedia; else globalThis.matchMedia = saved.mm;
  }
  assert(!opened, 'am Desktop oeffnet kein Blatt mit Backdrop');
  const pop = appended.find((el) => el.getAttribute('popover') === 'auto');
  assert(pop, 'ein natives Popover (Light-Dismiss, Esc, Top-Layer) haengt im Dokument');
  assert(pop.shown, 'und ist offen');
  assert(pop.getAttribute('role') === 'dialog' && pop.getAttribute('aria-labelledby'), 'ein benannter Dialog');
  assert(/data-filter-sheet-reset/.test(pop.html), 'das Zuruecksetzen reist mit');
  assert(/calendar\.filters|>Filter</.test(pop.html), 'der Titel steht im Popover');
  // Das GETEILTE Popover (utils/filter-sheet.ts, layout.css `.filter-popover`):
  // seine Form haelt test:mobile-chrome, hier nur, dass der Kalender es nutzt.
  assert(pop.className === 'filter-popover', 'das geteilte Popover, keine Kalender-Kopie');
});

// --------------------------------------------------------
// R17 Z1 (Re-Critique 2026-09-28, A1 P2-3/P3-7): der Zeitraum-Kopf
// --------------------------------------------------------

/** Das oeffnende Tag des Knopfs mit `id` aus einem Kopf-Markup. */
function buttonTag(html, id) {
  const at = html.indexOf(`id="${id}"`);
  assert(at >= 0, `Knopf #${id} fehlt im Kopf`);
  const open = html.lastIndexOf('<button', at);
  const close = html.indexOf('</button>', at);
  return { tag: html.slice(open, html.indexOf('>', at) + 1), whole: html.slice(open, close) };
}

test('Zeitraum-Kopf (D1): Filter und Verwalten tragen die EINE Kopf-Icon-Haut, die Suche ist das Feld der Shell', () => {
  const html = calendarHelpers.toolbarHtml({ filterCount: 0 });
  for (const id of ['cal-filters']) {
    const cls = buttonTag(html, id).tag.match(/class="([^"]*)"/)[1].split(/\s+/);
    assert(cls.includes('btn--icon') && cls.includes('btn--secondary'), `#${id}: Kopf-Icon-Haut (btn--secondary btn--icon)`);
  }
  // "Kalender verwalten" ist ein Werkzeug, kein zweiter Heute-Knopf: Haut
  // der Kopf-Icons und ein eigenes Zeichen statt `calendar-days`.
  const src = calendarSource();
  const manage = src.match(/<button class="([^"]*)" id="cal-calendars"[\s\S]*?<\/button>/);
  assert(manage, 'Verwalten-Knopf gefunden');
  assert(/\bbtn--secondary\b/.test(manage[1]) && /\bbtn--icon\b/.test(manage[1]), 'Verwalten in der Kopf-Icon-Haut');
  assert(/data-lucide="calendar-cog"/.test(manage[0]) && !/data-lucide="calendar-days"/.test(manage[0]),
    'Verwalten zeigt den Kalender mit Zahnrad, nicht das Monatsblatt (las sich wie "Heute")');
  // Dieselbe Form heisst auch dieselbe Tinte.
  const own = [...eachRule(calendarCss)].filter((r) => r.selector.split(',').some((s) =>
    /^\.cal-toolbar__(?:filter|search|tools|calendars)-btn$/.test(s.trim())) && /(?:^|[;{\s])(?:color|background(?:-color)?|border(?:-color)?)\s*:/.test(r.body));
  assert(own.length === 0, `keine eigene Ruhe-Tinte fuer einen Kopfknopf: ${own.map((r) => r.selector.trim()).join(' | ')}`);
});

// D1 (Critique 2026-10-16, Persona Jordan): der Ausloeser der mobilen
// Ansichtswahl wechselte seit R17 E11 sein ZEICHEN mit der Ansicht und war
// danach nicht wiederzuerkennen. Jetzt nennt er die Ansicht in WORTEN, und
// sein Zeichen steht (Pop-up-Knopf mit Auf/Ab-Zeichen).
test('D1: der Ansichtswahl-Knopf nennt die aktive Ansicht in Worten, sein Zeichen bleibt stehen', () => {
  const names = new Set();
  const glyphs = new Set();
  for (const view of ['month', 'week', 'blocks', 'people', 'day', 'agenda']) {
    const html = calendarHelpers.viewMenuHtml(/** @type {CalendarView | undefined} */ (/** @type {unknown} */ (view)));
    const btn = buttonTag(html, 'cal-views-menu');
    glyphs.add((btn.whole.match(/data-lucide="([^"]+)"/) ?? [])[1]);
    const word = btn.whole.match(/<span class="cal-toolbar__view-menu-label"[^>]*>([^<]*)<\/span>/);
    assert(word && word[1].length > 0, `${view}: der Knopf zeigt das Wort der Ansicht`);
    const name = btn.tag.match(/aria-label="([^"]*)"/)[1];
    assert(name.startsWith('calendar.viewSwitcher: ') && name.length > 'calendar.viewSwitcher: '.length, `${view}: der Name nennt die Ansicht (${name})`);
    assert(btn.tag.includes(`title="${name}"`), 'Tooltip = Name');
    assert(btn.tag.includes(`data-view="${view}"`));
    names.add(name);
    assert((html.match(/role="menuitemradio"/g) ?? []).length === 6, 'das Menue mit allen sechs Ansichten bleibt');
    assert(new RegExp(`aria-checked="true"[^>]*data-cal-view="${view}"`).test(html.replace(/\s+/g, ' ')), `${view}: der Eintrag ist gewaehlt`);
  }
  assert(names.size === 6, 'sechs Ansichten, sechs Namen');
  assert(glyphs.size === 1 && glyphs.has('chevrons-up-down'), `EIN festes Zeichen fuer alle Ansichten, gefunden: ${[...glyphs].join(', ')}`);
  const sync = calendarSource().match(/function syncViewMenu\([\s\S]*?\n\}/)[0];
  assert(/trigger\.setAttribute\('aria-label', label\)/.test(sync) && /word\.textContent = /.test(sync),
    'syncViewMenu() setzt Name und Wort des Ausloesers');
  assert(!/replaceChildren\(glyph\)/.test(sync), 'das Zeichen wird nicht mehr getauscht');
});

test('Zeitraum-Kopf (R17 Z1): der Filterknopf traegt den geteilten Zaehler und nennt ihn', () => {
  const two = buttonTag(calendarHelpers.toolbarHtml({ filterCount: 2 }), 'cal-filters');
  assert(/\bpage-filter-btn\b/.test(two.tag), 'derselbe Baustein wie jeder Filterknopf (utils/filter-sheet.ts)');
  assert(/\bpage-filter-btn--active\b/.test(two.tag), 'aktiv, sobald ein Filter etwas wegnimmt');
  const badge = two.whole.match(/<span class="page-filter-btn__count"([^>]*)>([^<]*)<\/span>/);
  assert(badge, 'die Zahl steht als Badge am Knopf');
  assert(badge[2] === '2' && !/(?<![-\w])hidden\b/.test(badge[1]), `Badge zeigt 2, gerendert: ${badge[2]}`);
  const name = two.tag.match(/aria-label="([^"]*)"/)[1];
  assert(/calendar\.filtersActive|2/.test(name), `zugaenglicher Name nennt die Zahl, gerendert: ${name}`);

  const none = buttonTag(calendarHelpers.toolbarHtml({ filterCount: 0 }), 'cal-filters');
  assert(!/\bpage-filter-btn--active\b/.test(none.tag), 'ohne Filter nicht aktiv');
  assert(/<span class="page-filter-btn__count"[^>]*(?<![-\w])hidden\b/.test(none.whole), 'ohne Filter steht keine 0 am Knopf');
  assert(/calendar\.filtersOpen|Filter/.test(none.tag.match(/aria-label="([^"]*)"/)[1]), 'ohne Filter heisst er „Filter oeffnen"');
});

// --------------------------------------------------------
// R17 Z2 (Re-Critique 2026-09-28, A2 P1-1 + Frage): Anlegen im Zeitraster
// nach Apple-Muster. Gemessen am AUFRUFER - renderWeekView()/renderDayView()
// verdrahten die Geste, und der Test feuert Ereignisse auf genau die Knoten,
// an die sie ihre Listener haengen. Ob angelegt wird, sagt das Formular, das
// geoeffnet wird (globalThis.__openModal, Loader-Stub von components/modal/).
// --------------------------------------------------------

const HOUR_PX = 60; // Raster 1440px hoch -> 60px je Stunde

function gridHarness(render) {
  const els = new Map();
  const el = (sel) => {
    if (!els.has(sel)) {
      els.set(sel, {
        sel,
        listeners: [],
        addEventListener(type, fn, opts) { this.listeners.push({ type, fn, capture: opts === true || Boolean(opts?.capture) }); },
        getBoundingClientRect: () => ({ top: 0, height: 24 * HOUR_PX }),
        scrollTop: 0,
        dataset: {},
        closest: () => null,
        children: [],
        append(node) { node.parentNode = this; this.children.push(node); },
      });
    }
    return els.get(sel);
  };
  const container = { replaceChildren() {}, insertAdjacentHTML() {}, querySelector: (sel) => el(sel) };
  const pending = [];
  const opened = [];
  const saved = { st: globalThis.setTimeout, ct: globalThis.clearTimeout, om: globalThis.__openModal, doc: globalThis.document };
  globalThis.setTimeout = /** @type {typeof setTimeout} */ (/** @type {unknown} */ ((fn, ms) => { const h = { fn, ms, done: false }; pending.push(h); return h; }));
  globalThis.clearTimeout = (h) => { if (h) h.done = true; };
  globalThis.__openModal = (opts) => { opened.push(opts); };
  // Eigener Knoten-Stub fuer den Druck-Platzhalter (kein Rest eines frueheren Tests).
  globalThis.document = {
    createElement: (tag) => {
      const classes = new Set();
      const node = {
        tagName: tag.toUpperCase(), attrs: {}, textContent: '', parentNode: null,
        style: { setProperty(k, v) { this[k] = v; } },
        classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        remove() { const p = this.parentNode; if (p) p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; },
      };
      Object.defineProperty(node, 'className', {
        get: () => [...classes].join(' '),
        set: (v) => { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      });
      return node;
    },
  };
  const restore = () => {
    globalThis.setTimeout = saved.st;
    globalThis.clearTimeout = saved.ct;
    if (saved.om === undefined) delete globalThis.__openModal; else globalThis.__openModal = saved.om;
    if (saved.doc === undefined) delete globalThis.document; else globalThis.document = saved.doc;
  };
  try { render(container); } catch (err) { restore(); throw err; }

  /** Ein leerer Punkt in der Spalte `date` auf Hoehe `y`. */
  const cols = new Map();
  const emptyAt = (sel, date) => {
    if (cols.has(date)) return cols.get(date);
    const col = {
      dataset: { date }, children: [],
      getBoundingClientRect: () => ({ top: 0, height: 24 * HOUR_PX }),
      append(node) { node.parentNode = this; this.children.push(/** @type {never} */ (/** @type {unknown} */ (node))); },
    };
    col.closest = (s) => (s.includes('data-date') ? col : null);
    cols.set(date, col);
    return col;
  };
  /** Ein Termin-Block: alles, was ihn sucht, findet ihn. */
  const eventTarget = () => {
    const ev = { dataset: { id: '999999' } };
    ev.closest = (s) => (/week-event|day-event/.test(s) ? ev : null);
    return ev;
  };
  const fire = (sel, type, props = {}) => {
    const node = el(sel);
    const e = {
      type, defaultPrevented: false, stopped: false, currentTarget: node,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = true; },
      ...props,
    };
    const ls = node.listeners.filter((l) => l.type === type);
    for (const l of [...ls.filter((x) => x.capture), ...ls.filter((x) => !x.capture)]) {
      if (e.stopped) break;
      l.fn.call(node, e);
    }
    return e;
  };
  const runTimers = (upTo = Infinity) => {
    for (const h of [...pending]) if (!h.done && h.ms <= upTo) { h.done = true; h.fn(); }
  };
  return { el, fire, runTimers, opened, restore, emptyAt, eventTarget };
}

function withGrid(view, fn) {
  withOvernightState({ events: [], view }, () => {
    const h = gridHarness((c) => (view === 'day' ? calendarHelpers.renderDayView(c) : calendarHelpers.renderWeekView(c)));
    try { fn(h); } finally { h.restore(); }
  });
}

const GRID = { week: '#week-cols', day: '#day-col' };
const SCROLLER = { week: '#week-scroll', day: '#day-scroll' };

for (const view of ['week', 'day']) {
  const sel = GRID[view];
  const touch = (h, type, y, extra = {}) => h.fire(sel, type, {
    pointerType: 'touch', isPrimary: true, button: 0, clientX: 100, clientY: y,
    target: h.emptyAt(sel, '2026-06-15'), ...extra,
  });

  test(`Z2 ${view}: ein Einzelklick auf leere Zeit legt NICHT an`, () => {
    withGrid(view, (h) => {
      h.fire(sel, 'pointerdown', { pointerType: 'mouse', isPrimary: true, button: 0, clientX: 100, clientY: 10 * HOUR_PX, target: h.emptyAt(sel, '2026-06-15') });
      h.fire(sel, 'pointerup', { pointerType: 'mouse', clientX: 100, clientY: 10 * HOUR_PX });
      h.fire(sel, 'click', { clientX: 100, clientY: 10 * HOUR_PX, target: h.emptyAt(sel, '2026-06-15') });
      h.runTimers();
      assert(h.opened.length === 0, `Einzelklick oeffnete ${h.opened.length} Formular(e)`);
    });
  });

  test(`Z2 ${view}: ein Doppelklick mit der Maus legt an, Uhrzeit aus der Position`, () => {
    withGrid(view, (h) => {
      h.fire(sel, 'pointerdown', { pointerType: 'mouse', isPrimary: true, button: 0, clientX: 100, clientY: 14 * HOUR_PX, target: h.emptyAt(sel, '2026-06-15') });
      h.fire(sel, 'dblclick', { clientX: 100, clientY: 14 * HOUR_PX + 29, target: h.emptyAt(sel, '2026-06-15') });
      assert(h.opened.length === 1, `Doppelklick oeffnete ${h.opened.length} Formular(e)`);
      const html = String(h.opened[0].content ?? '');
      assert(/14:30/.test(html), 'die Startzeit kommt aus der Position (14:29 -> 14:30, 30-Minuten-Raster)');
      assert(/2026-06-15/.test(html), 'und der Tag aus der Spalte');
    });
  });

  test(`Z2 ${view}: ein Doppelklick auf einen Termin legt nichts an`, () => {
    withGrid(view, (h) => {
      h.fire(sel, 'dblclick', { clientX: 100, clientY: 9 * HOUR_PX, target: h.eventTarget() });
      assert(h.opened.length === 0, 'der Termin gehoert dem Klick, der ihn oeffnet');
    });
  });

  test(`Z2 ${view}: langes Druecken (Touch) legt nach dem Loslassen an, der Folgeklick verpufft`, () => {
    withGrid(view, (h) => {
      touch(h, 'pointerdown', 8 * HOUR_PX);
      assert(touch(h, 'contextmenu', 8 * HOUR_PX).defaultPrevented, 'kein Systemmenue waehrend des Drucks');
      h.runTimers(500);
      assert(h.opened.length === 0, 'waehrend des Drucks noch kein Formular - erst beim Loslassen');
      touch(h, 'pointerup', 8 * HOUR_PX);
      const end = touch(h, 'touchend', 8 * HOUR_PX);
      assert(h.opened.length === 1, `langes Druecken oeffnete ${h.opened.length} Formular(e)`);
      assert(/08:00/.test(String(h.opened[0].content ?? '')), 'Startzeit aus der Druckstelle');
      assert(end.defaultPrevented, 'das touchend schluckt den Klick, der sonst auf dem neuen Blatt landete');
      touch(h, 'click', 8 * HOUR_PX);
      assert(h.opened.length === 1, 'kein zweites Formular aus dem Folgeklick');
    });
  });

  test(`Z2 ${view}: ein kurzer Tipp legt nicht an, Bewegung und Scrollen brechen den Druck ab`, () => {
    withGrid(view, (h) => {
      touch(h, 'pointerdown', 8 * HOUR_PX);
      touch(h, 'pointerup', 8 * HOUR_PX);
      touch(h, 'click', 8 * HOUR_PX);
      h.runTimers();
      assert(h.opened.length === 0, 'Tipp');

      touch(h, 'pointerdown', 8 * HOUR_PX);
      touch(h, 'pointermove', 8 * HOUR_PX, { clientX: 111 });
      h.runTimers(500);
      touch(h, 'pointerup', 8 * HOUR_PX, { clientX: 111 });
      assert(h.opened.length === 0, 'Bewegung > 10px (Wischen zwischen Zeitraeumen)');

      touch(h, 'pointerdown', 8 * HOUR_PX);
      touch(h, 'pointermove', 8 * HOUR_PX + 6, { clientX: 104 });
      h.fire(SCROLLER[view], 'scroll');
      h.runTimers(500);
      touch(h, 'pointerup', 8 * HOUR_PX + 6);
      assert(h.opened.length === 0, 'Scrollen des Rasters');

      touch(h, 'pointerdown', 8 * HOUR_PX);
      touch(h, 'pointercancel', 8 * HOUR_PX);
      h.runTimers(500);
      touch(h, 'pointerup', 8 * HOUR_PX);
      assert(h.opened.length === 0, 'der Browser uebernimmt die Geste (pointercancel)');

      h.fire(sel, 'pointerdown', { pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 9 * HOUR_PX, target: h.eventTarget() });
      h.runTimers(500);
      h.fire(sel, 'pointerup', { pointerType: 'touch', clientX: 100, clientY: 9 * HOUR_PX });
      assert(h.opened.length === 0, 'ein Druck auf einen Termin legt nichts an');
    });
  });

  test(`Z2 ${view}: waehrend des Drucks steht ein Platzhalter der Startzeit, Abbruch und Loslassen nehmen ihn weg`, () => {
    withGrid(view, (h) => {
      // Die Spalte, in die der Platzhalter gehoert: in der Woche die Tagesspalte
      // unter dem Finger, im Tag die eine Spalte.
      const col = view === 'day' ? h.el(sel) : h.emptyAt(sel, '2026-06-15');
      const ghosts = () => col.children.filter((n) => /\bcal-press-ghost\b/.test(n.className));

      touch(h, 'pointerdown', 8 * HOUR_PX);
      assert(ghosts().length === 1, `waehrend des Drucks ${ghosts().length} Platzhalter - iOS vibriert nicht, das Auge braucht ein Signal`);
      const g = ghosts()[0];
      assert(g.attrs['aria-hidden'] === 'true', 'der Platzhalter ist Zierde, kein Inhalt');
      assert(/08:00/.test(g.textContent), `er nennt die kommende Startzeit (${g.textContent})`);
      assert(/\*\s*8\)/.test(g.style.top), `er steht an der Druckstelle (top ${g.style.top})`);
      assert(!g.classList.contains('is-armed'), 'vor der Schwelle noch nicht scharf');
      h.runTimers(500);
      assert(ghosts().length === 1 && g.classList.contains('is-armed'), 'nach 500ms ist er scharf');
      touch(h, 'pointerup', 8 * HOUR_PX);
      assert(ghosts().length === 0, 'nach dem Anlegen verschwindet er');
      assert(h.opened.length === 1, 'und das Formular ist offen');

      touch(h, 'pointerdown', 8 * HOUR_PX);
      touch(h, 'pointermove', 8 * HOUR_PX, { clientX: 111 });
      assert(ghosts().length === 0, 'Bewegung > 10px nimmt ihn weg');
      touch(h, 'pointerdown', 8 * HOUR_PX);
      h.fire(SCROLLER[view], 'scroll');
      assert(ghosts().length === 0, 'Scrollen nimmt ihn weg');
      touch(h, 'pointerdown', 8 * HOUR_PX);
      touch(h, 'pointercancel', 8 * HOUR_PX);
      assert(ghosts().length === 0, 'pointercancel nimmt ihn weg');
      touch(h, 'pointerdown', 8 * HOUR_PX);
      touch(h, 'pointerup', 8 * HOUR_PX);
      assert(ghosts().length === 0, 'ein kurzer Tipp laesst nichts stehen');

      h.fire(sel, 'pointerdown', { pointerType: 'mouse', isPrimary: true, button: 0, clientX: 100, clientY: 8 * HOUR_PX, target: h.emptyAt(sel, '2026-06-15') });
      assert(ghosts().length === 0, 'die Maus hat den Doppelklick, keinen Druck');
      h.fire(sel, 'pointerdown', { pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 9 * HOUR_PX, target: h.eventTarget() });
      assert(ghosts().length === 0, 'ein Druck auf einen Termin zeigt keinen Platzhalter');
      assert(h.opened.length === 1, 'kein weiteres Formular');
    });
  });

  test(`Z2 ${view}: ein Doppeltipp (Touch) legt nicht an - dort gilt das lange Druecken`, () => {
    withGrid(view, (h) => {
      touch(h, 'pointerdown', 8 * HOUR_PX);
      touch(h, 'pointerup', 8 * HOUR_PX);
      touch(h, 'dblclick', 8 * HOUR_PX);
      assert(h.opened.length === 0, 'Doppeltipp');
    });
  });
}

test('Z2: der Druck-Platzhalter blendet nur, nimmt keine Zeiger an und steht unter reduzierter Bewegung still', () => {
  /** @type {{ className: string, ms: string }[]} */
  const drawn = [];
  withGrid('day', (/** @type {any} */ h) => {
    h.fire('#day-col', 'pointerdown', { pointerType: 'touch', isPrimary: true, button: 0, clientX: 100, clientY: 8 * HOUR_PX, target: h.emptyAt('#day-col', '2026-06-15') });
    drawn.push(...h.el('#day-col').children.map((/** @type {any} */ n) => ({ className: n.className, ms: n.style['--cal-press-ms'] })));
  });
  assert(drawn.length === 1, `ein Platzhalter ist gezeichnet: ${JSON.stringify(drawn)}`);
  const ghost = elementOf(inPage(`<div class="${drawn[0].className}" style="--cal-press-ms:${drawn[0].ms}"></div>`), '.cal-press-ghost');
  same(styleOf(ghost, 'pointer-events', NARROW), 'none', 'er verdeckt weder die Druckstelle noch den Klick darunter');
  const motion = motionCss('calendar.css');
  const run = runOf(motion, ghost, { env: NARROW });
  assert(Number.parseFloat(drawn[0].ms) > 0, 'er kennt die Haltezeit');
  same(run?.ms, Number.parseFloat(drawn[0].ms), 'er blendet ueber die Haltezeit ein');
  same(moved(/** @type {NonNullable<typeof run>} */ (run).name).join(), 'opacity', 'nur Deckkraft, kein Versatz');
  same(runOf(motion, ghost, { env: { ...NARROW, media: { ...NARROW.media, 'prefers-reduced-motion': 'reduce' } } }), null, 'unter reduzierter Bewegung ohne Einblenden');
});

test('Z2: Hinweis im leeren Tag nennt die Geste des Zeigers, nicht den Einzelklick', () => {
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  for (const [key, value] of Object.entries(de.calendar)) {
    if (!/^dayEmptyHint/.test(key)) continue;
    assert(!/Tippe auf eine Uhrzeit|Klicke auf eine Uhrzeit/.test(value), `${key}: „${value}" verspricht den Einzeltipp`);
  }
  assert(de.calendar.dayEmptyHintPointer && de.calendar.dayEmptyHintTouch, 'je ein Hinweis fuer Maus (Doppelklick) und Touch (langes Druecken)');
});

// --------------------------------------------------------
// #1607 (M4b): ein Termin, der um exakt 00:00 endet
//
// 23:00-00:00 stand als 30-Minuten-Strich im Raster. eventEndDate() zieht ein
// Ende um 00:00 auf den Starttag (#804, richtig fuer die TAGESZUORDNUNG: der
// Termin gehoert dem Abend). timeRangeForEvent() fragte denselben Helfer aber
// nach der LAENGE: "endet nicht spaeter als dieser Tag", also Ende = 00:00 = 0
// Minuten, also vor dem Start, also die Mindesthoehe von 30 Minuten.
// Mitternacht am Folgetag ist das Tagesende, 24 * 60.
//
// Feste Kalendertage (Juni 2026, keine Zeitumstellung) und, wo ein Instant im
// Spiel ist, eine ausdruecklich gesetzte Anzeigezone.
// --------------------------------------------------------

function endsAtMidnight(startTime, extra = {}) {
  return {
    id: 4401, title: 'Spaetschicht', all_day: 0, assigned_users: [],
    start_datetime: `2026-06-14T${startTime}`, end_datetime: '2026-06-15T00:00',
    ...extra,
  };
}

test('renderDayView: 23:00 bis 00:00 ist eine Stunde hoch, kein 30-Minuten-Strich (#1607)', () => {
  withOvernightState({ cursor: '2026-06-14', events: [endsAtMidnight('23:00')] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const bloecke = timedBlocks(container.html);
    assert(bloecke.length === 1 && bloecke[0].id === 4401, `ein Zeitblock erwartet: ${JSON.stringify(bloecke)}`);
    assert(bloecke[0].top === hourOffset(23 * 60), `Beginn 23:00: ${bloecke[0].top}`);
    assert(bloecke[0].height === `calc(${hourOffset(60)} - 4px)`,
      `der Block reicht bis Mitternacht, also eine Stunde: ${bloecke[0].height}`);
  });
});

test('renderDayView: 22:00 bis 00:00 ist zwei Stunden hoch (#1607)', () => {
  withOvernightState({ cursor: '2026-06-14', events: [endsAtMidnight('22:00')] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const bloecke = timedBlocks(container.html);
    assert(bloecke.length === 1, `ein Zeitblock erwartet: ${JSON.stringify(bloecke)}`);
    assert(bloecke[0].top === hourOffset(22 * 60), `Beginn 22:00: ${bloecke[0].top}`);
    assert(bloecke[0].height === `calc(${hourOffset(2 * 60)} - 4px)`, `zwei Stunden: ${bloecke[0].height}`);
  });
});

test('renderWeekView: der Termin bis 00:00 steht nur am Abend, eine Stunde hoch (#1607)', () => {
  withOvernightState({ events: [endsAtMidnight('23:00')] }, () => {
    const container = fakeContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    const html = container.html;
    const abend = timedBlocks(weekColumnHtml(html, '2026-06-14'));
    const folgetag = timedBlocks(weekColumnHtml(html, '2026-06-15'));
    assert(abend.length === 1, `der 14. zeigt den Block: ${JSON.stringify(abend)}`);
    assert(abend[0].height === `calc(${hourOffset(60)} - 2px)`, `eine Stunde: ${abend[0].height}`);
    assert(folgetag.length === 0,
      `ein Ende um 00:00 gehoert dem Abend (#804) - der 15. bleibt leer: ${JSON.stringify(folgetag)}`);
    assert(!html.slice(0, html.indexOf('week-view__scroll')).includes('class="allday-event"'),
      'und in der Ganztags-Zeile steht er auch nicht');
  });
});

test('layoutOverlaps: 23:00 bis 00:00 teilt sich die Spalte mit 23:30 (#1607)', () => {
  const spaet = endsAtMidnight('23:00');
  const anruf = {
    id: 4402, title: 'Anruf', all_day: 0, assigned_users: [],
    start_datetime: '2026-06-14T23:30', end_datetime: '2026-06-14T23:45',
  };
  const layout = calendarHelpers.layoutOverlaps([/** @type {CalendarEvent} */ (/** @type {unknown} */ (spaet)), /** @type {CalendarEvent} */ (/** @type {unknown} */ (anruf))], '2026-06-14');
  assert(layout.get(spaet)?.totalCols === 2 && layout.get(anruf)?.totalCols === 2,
    'als 23:00-23:30 gerechnet endete der Termin genau dort, wo der Anruf beginnt, und beide '
    + `lagen deckungsgleich uebereinander: ${JSON.stringify([layout.get(spaet), layout.get(anruf)])}`);
});

test('ein Instant, der in der Anzeigezone um 00:00 endet, reicht ebenfalls bis zum Tagesende (#1607)', () => {
  // 21:00Z-22:00Z ist in Berlin (Sommerzeit, +2) 23:00-00:00, in UTC 21:00-22:00.
  // Beide Antworten sind eine Stunde hoch, aber an VERSCHIEDENEN Stellen - eine
  // Rechnung am UTC-Tag oder an der Rechnerzone laege in einer der beiden falsch.
  const instant = endsAtMidnight('23:00', { start_datetime: '2026-06-14T21:00:00Z', end_datetime: '2026-06-14T22:00:00Z' });
  for (const [zone, beginn] of [['Europe/Berlin', 23 * 60], ['UTC', 21 * 60]]) {
    withDisplayTimeZone(zone, () => {
      withOvernightState({ cursor: '2026-06-14', events: [instant] }, () => {
        const container = fakeContainer();
        calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
        const bloecke = timedBlocks(container.html);
        assert(bloecke.length === 1, `${zone}: ein Zeitblock erwartet: ${JSON.stringify(bloecke)}`);
        assert(bloecke[0].top === hourOffset(beginn), `${zone}: Beginn ${bloecke[0].top}`);
        assert(bloecke[0].height === `calc(${hourOffset(60)} - 4px)`, `${zone}: eine Stunde: ${bloecke[0].height}`);
      });
    });
  }
});

test('Mehrtaegige ab 24 Stunden bleiben in der Ganztags-Zeile, auch mit Ende um 00:00 (#1607, Regel aus #1323)', () => {
  // Die Aenderung darf nur die HOEHE eines Zeitblocks treffen, nicht die Frage,
  // WER ein Zeitblock ist. 45 Stunden (14. 14:00 bis 16. 11:00) und 38 Stunden
  // mit Ende um Mitternacht (14. 10:00 bis 16. 00:00, gehoert bis zum 15.).
  const lang = longTimedEvent();
  const bisMitternacht = longTimedEvent({ id: 4403, start_datetime: '2026-06-14T10:00', end_datetime: '2026-06-16T00:00' });
  for (const ev of [lang, bisMitternacht]) {
    assert(calendarHelpers.isAllDayLike(/** @type {CalendarEvent} */ (/** @type {unknown} */ (ev))) === true, `${ev.id}: ab 24 Stunden Ganztags-Zeile`);
    withOvernightState({ events: [ev] }, () => {
      const container = fakeContainer();
      calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
      assert(timedBlocks(container.html).length === 0,
        `${ev.id}: kein Zeitblock im Raster: ${JSON.stringify(timedBlocks(container.html))}`);
      assert(container.html.includes(`data-id="${ev.id}"`), `${ev.id}: der Termin steht in der Ganztags-Zeile`);
    });
  }
  assert(calendarHelpers.eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (bisMitternacht))) === '2026-06-15', 'das Ende um 00:00 gehoert weiter dem Vortag (#804)');
  assert(calendarHelpers.eventEndDate(/** @type {CalendarEvent} */ (/** @type {unknown} */ (lang))) === '2026-06-16', 'der lange Termin endet unveraendert am 16.');
  // Und der kurze Nacht-Termin aus #1313 bleibt, wie er war.
  const nacht = overnightEvent();
  const kopf = calendarHelpers.layoutOverlaps([/** @type {CalendarEvent} */ (/** @type {unknown} */ (nacht))], '2026-06-14');
  const schwanz = calendarHelpers.layoutOverlaps([/** @type {CalendarEvent} */ (/** @type {unknown} */ (nacht))], '2026-06-15');
  assert(kopf.get(nacht)?.totalCols === 1 && schwanz.get(nacht)?.totalCols === 1, '22:00-01:30 unveraendert');
});

// --------------------------------------------------------
// #1607 (9): das Serienende vor dem Start im Dialog - WANN gefragt wird
//
// Der Dialog fragt nur, wenn das Speichern Regel oder Starttag aendert; eine
// eingelesene Serie, die schon so dasteht, bleibt bearbeitbar. "Starttag
// geaendert" muss dabei in EINER Darstellung verglichen werden: das Formular
// liefert den Tag der Anzeigezone, die Zeile eines synchronisierten Termins
// einen Instant. Am rohen Text verglichen galt ein reiner Titel-Edit als
// Startaenderung, sobald UTC-Tag und Anzeigetag auseinanderfallen (Review an
// PR #1618).
// --------------------------------------------------------

const ENDET_VORHER_REGEL = 'RRULE:FREQ=DAILY;UNTIL=20910930T235959Z';

test('seriesEndConflict: ein Titel-Edit an einer eingelesenen Serie wird nicht blockiert, auch wenn ihr UTC-Tag ein anderer ist (#1607)', () => {
  // 20:00Z am 1. Oktober ist in Tokio der 2. Oktober, 05:00.
  const fremd = { id: 9, start_datetime: '2091-10-01T20:00:00Z', recurrence_rule: ENDET_VORHER_REGEL };
  withDisplayTimeZone('Asia/Tokyo', () => {
    assert(calendarHelpers.seriesEndConflict('edit', /** @type {CalendarEvent} */ (/** @type {unknown} */ (fremd)), ENDET_VORHER_REGEL, '2091-10-02T05:00') === false,
      'Start und Regel sind unveraendert - der Tag des Formulars ist nur der Anzeigetag desselben Zeitpunkts');
    assert(calendarHelpers.seriesEndConflict('edit', /** @type {CalendarEvent} */ (/** @type {unknown} */ (fremd)), ENDET_VORHER_REGEL, '2091-10-03T05:00') === true,
      'ein wirklich verschobener Start wird gefragt');
  });
  withDisplayTimeZone('UTC', () => {
    assert(calendarHelpers.seriesEndConflict('edit', /** @type {CalendarEvent} */ (/** @type {unknown} */ (fremd)), ENDET_VORHER_REGEL, '2091-10-01T20:00') === false,
      'in UTC ist der Anzeigetag der 1. - auch dort unveraendert');
  });
});

test('seriesEndConflict: neue Serie, geaenderte Regel und unveraenderte Bestandsserie (#1607)', () => {
  const lokal = { id: 10, start_datetime: '2091-10-02T09:00', recurrence_rule: 'FREQ=DAILY;UNTIL=20910930T235959Z' };
  assert(calendarHelpers.seriesEndConflict('create', null, 'FREQ=DAILY;UNTIL=20910930T235959Z', '2091-10-02T09:00') === true, 'neu: wird gefragt');
  assert(calendarHelpers.seriesEndConflict('create', null, 'FREQ=DAILY;UNTIL=20911002T235959Z', '2091-10-02T09:00') === false, 'Ende am Starttag ist gueltig');
  assert(calendarHelpers.seriesEndConflict('edit', /** @type {CalendarEvent} */ (/** @type {unknown} */ (lokal)), lokal.recurrence_rule, '2091-10-02T11:00') === false,
    'gleicher Tag, gleiche Regel: der Bestand bleibt bearbeitbar');
  assert(calendarHelpers.seriesEndConflict('edit', /** @type {CalendarEvent} */ (/** @type {unknown} */ (lokal)), 'FREQ=DAILY;UNTIL=20910929T235959Z', '2091-10-02T09:00') === true, 'geaenderte Regel: wird gefragt');
});

// --------------------------------------------------------
// #1808: ein Wandtablett hat kein „mir"
// --------------------------------------------------------
test('am Display wird ein gespeichertes „Mir zugewiesen" uebergangen (#1808)', () => {
  // Im Browser gemessen: der Schluessel im Geraetespeicher ueberlebt das
  // Koppeln, und der Kalender eines Displays blieb damit leer - ohne Schalter
  // im Blatt, der ihn wieder ausgestellt haette.
  const KEY = 'yuvomi:calendar:assignedToMe';
  const basis = { events: FILTER_TERMINE, users: NUTZER, people: new Set(), hiddenSources: new Map(), layerBirthdays: true };
  const tagMit = (user) => mitSpeicher({ [`${KEY}:${user.id}`]: '1' }, (daten) => {
    const assignedToMe = calendarHelpers.restoreAssignedToMe(user);
    const ids = mitFilterzustand({ ...basis, user, currentUserId: user.id, assignedToMe }, tagesIds);
    return { ids, gespeichert: daten.get(`${KEY}:${user.id}`) };
  });

  const mensch = tagMit({ id: 1 });
  assert(mensch.ids === '1', `Gegenfall: der Mensch sieht mit gespeicherter Wahl nur seine Termine, war ${mensch.ids}`);

  const wand = tagMit({ id: 9, access_scope: 'display' });
  assert(wand.ids === '1,2,3,4', `das Display sieht alle Termine, war "${wand.ids}"`);
  assert(wand.gespeichert === '1', 'der Speicher bleibt stehen - die Wahl gehoert dem Menschen an diesem Geraet');
});

test('am Display bietet das Filterblatt „Mir zugewiesen" nicht an (#1808)', () => {
  const blatt = (user) => {
    let opened = null;
    const prevOpen = globalThis.__openModal;
    const prevDoc = globalThis.document;
    const hadWindow = 'window' in globalThis;
    const prevWindow = globalThis.window;
    globalThis.__openModal = (opts) => { opened = opts; };
    globalThis.document = { ...(prevDoc ?? {}), querySelector: () => null };
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
    try {
      mitFilterzustand({ users: NUTZER, user, currentUserId: user.id, assignedToMe: false, people: new Set(), hiddenSources: new Map() },
        () => calendarHelpers.openCalendarFilters());
    } finally {
      globalThis.__openModal = prevOpen;
      globalThis.document = prevDoc;
      if (hadWindow) globalThis.window = prevWindow; else delete globalThis.window;
    }
    assert(opened, 'das Filterblatt oeffnet kein Modal');
    return opened.content;
  };
  assert(/data-filter-mine/.test(blatt({ id: 1 })), 'Gegenfall: der Mensch behaelt den Schalter');
  assert(!/data-filter-mine/.test(blatt({ id: 9, access_scope: 'display' })), 'am Display steht der Schalter nicht im Blatt');
});

// Critique 2026-10-16 (P2 mobil): das Ganztags-Band der Woche stand bei vier
// Eintraegen an einem Tag 104px hoch, der erste Termin bei y=266. Mobil zeigt
// jede Zelle eingeklappt EINEN Eintrag plus „+n"; Zahl und Beschriftung
// klappen die Zeile auf (gemessen: Band 105 -> 56px, Raster ab y=218).
test('Woche mobil: Ganztaegiges als EINE Zeile plus „+n", aufklappbar (Critique 2026-10-16)', () => {
  // renderWeekView stands alone in views/week.ts; chronological() moved to time-text.ts.
  const weekPart = calendarSource('views/week.ts');
  const week = weekPart.slice(weekPart.indexOf('function renderWeekView(container: HTMLElement)'), weekPart.indexOf('function chronological(items)'));
  assert(/const alldayFolds = isMobile && \(alldayCounts\.some\(\(n\) => n > 1\) \|\| band\.laneCount > 1\);/.test(week),
    'nur mobil, und nur wenn eine Zelle mehr als einen Eintrag hat oder Baender mehr als eine Zeile brauchen');
  assert(/class="allday-more" data-allday-toggle aria-expanded="\$\{alldayOpen\}"\s+aria-label="\$\{esc\(t\('calendar\.moreEvents', \{ count: n - 1 \}\)\)\}">\+\$\{n - 1\}<\/button>/.test(week),
    '„+n" ist ein Knopf mit Zustand und ausgeschriebenem Namen');
  assert(/calendar-all-day-label--toggle" data-allday-toggle aria-expanded=/.test(week), 'die Beschriftung klappt auf und zu');
  assert(/\$\{alldayMore\(alldayCounts\[i\]\)\}/.test(week), 'jede Zelle traegt ihren Zaehler');
  assert(/state\.alldayExpanded = !alldayRow\.classList\.contains\('is-expanded'\);/.test(week), 'der Zustand gilt fuer die Sitzung');
  const rules = [...eachRule(calendarCss)];
  const rule = (sel) => rules.find((r) => r.selector.trim() === sel);
  assert(/display:\s*none/.test(rule('.allday-row--fold:not(.is-expanded) .allday-cell > :not(:first-child):not(.allday-more)')?.body ?? ''),
    'eingeklappt nur der erste Eintrag je Zelle');
  assert(/display:\s*none/.test(rule('.allday-more')?.body ?? ''), 'aufgeklappt (und am Desktop) kein Zaehler');
  assert(/display:\s*inline-flex/.test(rule('.allday-row--fold:not(.is-expanded) .allday-more')?.body ?? ''));
});

// --------------------------------------------------------
// SEITENLEISTE AB CA. 1600px (Critique R19, Entscheidung Ulas 2026-10-16):
// Mini-Monat, Kalender und Personen aus derselben Quelle wie das Filterblatt,
// „Als Naechstes". Darunter unveraendert.
// --------------------------------------------------------
test('Seitenleiste: Kalender und Personen sind dieselben Bausteine und Zustaende wie im Filterblatt', () => {
  const st = calendarHelpers.state;
  const vorher = { users: st.users, people: st.people, hiddenSources: st.hiddenSources, assignedToMe: st.assignedToMe, currentUserId: st.currentUserId, localCalendars: st.localCalendars, events: st.events, user: st.user };
  try {
    Object.assign(st, {
      users: [{ id: 1, display_name: 'Linda' }, { id: 2, display_name: 'Alex' }],
      people: new Set([2]), hiddenSources: new Map([['local:9', { name: 'Arbeit', color: '#336699' }]]),
      assignedToMe: true, currentUserId: 1, user: { id: 1 }, events: [],
      localCalendars: [{ id: 3, name: 'Familie', color: '#C2185B' }, { id: 9, name: 'Arbeit', color: '#336699' }],
    });
    const html = calendarHelpers.sidebarFiltersHtml();
    const parts = calendarHelpers.calendarFilterParts();
    for (const part of [parts.sourceRows, parts.meRow, parts.peopleChips]) {
      assert(part && html.includes(part.trim().slice(0, 80)), 'die Leiste zeigt genau die Zeilen des Filterblatts');
    }
    assert(/data-filter-source="local:9"(?![^>]*checked)/.test(html), 'eine ausgeblendete Quelle steht aus - wie im Blatt');
    assert(/data-filter-source="local:3"[^>]*checked/.test(html), 'eine sichtbare Quelle steht an');
    assert(/data-filter-mine="true"[^>]*checked/.test(html), '„Mir zugewiesen" steht an');
    assert(/data-value="2" aria-pressed="true"/.test(html), 'die gewaehlte Person ist als Chip an');
  } finally {
    Object.assign(st, vorher);
  }
  const src = calendarSource();
  const fnOf = (name) => { const at = src.indexOf(`function ${name}(`); return src.slice(at, src.indexOf('\n}\n', at)); };
  assert(/calendarFilterParts\(\{ people, sources \}\)/.test(fnOf('openCalendarFilters')), 'das Blatt baut aus calendarFilterParts');
  assert(/calendarFilterParts\(\)/.test(fnOf('sidebarFiltersHtml')), 'die Leiste baut aus calendarFilterParts');
  const wire = fnOf('wireSidebar');
  assert(/applyCalendarFilterInput\(e\.target, aside\)/.test(wire) && /toggleCalendarPersonChip\(/.test(wire),
    'die Leiste legt Schalter und Chips ueber dieselben Funktionen um wie das Blatt');
});

// Re-Kritik 2026-10-17: ab 1600px stand jeder volle Name auf einer eigenen
// Chip-Zeile, "Als Naechstes" lag unter der Falz (Scroll 1123/831 bei
// 1600x900). Und der Mini-Monat zeigte heute in Azur, das Raster in Violett.
await test('Re-Kritik: Personen-Chips ohne geteilten Nachnamen; heute ist im Mini-Monat und im Raster dieselbe Farbe', async () => {
  const echt = await import('../public/components/user-multi-select.ts');
  const vorherSurname = globalThis.__sharedSurname;
  globalThis.__sharedSurname = echt.sharedSurname;
  const st = calendarHelpers.state;
  const vorher = { users: st.users, people: st.people, hiddenSources: st.hiddenSources, assignedToMe: st.assignedToMe, currentUserId: st.currentUserId, localCalendars: st.localCalendars, events: st.events, user: st.user };
  try {
    Object.assign(st, {
      users: [{ id: 1, display_name: 'Linda Johnson' }, { id: 2, display_name: 'Alex Johnson' }],
      people: new Set(), hiddenSources: new Map(), assignedToMe: false, currentUserId: 1, user: { id: 1 }, events: [],
      localCalendars: [{ id: 3, name: 'Familie', color: '#C2185B' }],
    });
    const chips = calendarHelpers.calendarFilterParts().peopleChips;
    assert(/data-value="1"[^>]*>[\s\S]*?<span>Linda<span class="sr-only"> Johnson<\/span><\/span>/.test(chips),
      `der Chip zeigt den Vornamen, der Nachname bleibt zugaenglich: ${chips}`);
    assert(!/>Linda Johnson</.test(chips), 'kein voller Name im sichtbaren Chip');
    Object.assign(st, { users: [{ id: 1, display_name: 'Linda Johnson' }, { id: 2, display_name: 'Maria Lopez' }] });
    assert(/<span>Maria Lopez<\/span>/.test(calendarHelpers.calendarFilterParts().peopleChips), 'verschiedene Nachnamen bleiben voll');
  } finally {
    Object.assign(st, vorher);
    globalThis.__sharedSurname = vorherSurname;
  }
  const css = readFileSync(new URL('../public/styles/calendar.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)].filter((r) => !r.at.length);
  const today = rules.find((r) => r.selector.trim() === '.cal-mini__day[aria-current="date"]');
  assert(/background-color:\s*var\(--color-accent\)/.test(today?.body ?? ''), 'heute: gefuellte Akzent-Scheibe wie im Raster');
  const cursor = rules.find((r) => r.selector.trim() === '.cal-mini__day.is-cursor');
  assert(/box-shadow:\s*inset 0 0 0 var\(--space-0h\) var\(--color-accent\)/.test(cursor?.body ?? ''), 'der gewaehlte Tag als Ring');
  assert(!/background-color/.test(cursor?.body ?? ''), 'der gewaehlte Tag ist keine zweite Scheibe');
  const mini = rules.filter((r) => r.selector.includes('.cal-mini__day'));
  assert(mini.every((r) => !/--module-accent/.test(r.body)), 'kein Azur im Mini-Monat');
  // R22 (D20): getoent wird das Band unter dem Zeiger, nicht die Spalte.
  const hover = rules.find((r) => r.selector.trim() === '.cal-hover-slot');
  assert(/var\(--color-accent\)/.test(hover?.body ?? '') && !/--module-accent/.test(hover?.body ?? ''), 'das Band unter dem Zeiger im Akzent');
  assert(!rules.some((r) => r.selector.split(',').some((x) => /^\.(?:week|day)-view__col:hover$/.test(x.trim()))), 'keine Spalte toent sich als Ganzes');
  const src = calendarSource();
  const wire = src.slice(src.indexOf('function wireTimeGridCreate('), src.indexOf('function scrollToHour('));
  assert(/band\.className = 'cal-hover-slot'/.test(wire) && /matchMedia\('\(hover: hover\) and \(pointer: fine\)'\)/.test(wire), 'das Band entsteht nur mit echtem Zeiger');
  assert(/const slot = e \? slotAt\(e\) : null;[\s\S]*?const \[hour, minute\] = slot\.time\.split/.test(wire), 'das Band steht auf der Zeit, die ein Doppelklick anlegt');
});

test('Seitenleiste: der Mini-Monat zeigt sechs Wochen ab dem Wochenstart, markiert heute, Auswahl und den gezeigten Zeitraum', () => {
  const st = calendarHelpers.state;
  const vorher = { view: st.view, cursor: st.cursor, today: st.today, weekStart: st.weekStart };
  const prevWindow = globalThis.window;
  globalThis.window = { ...(prevWindow ?? {}), matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
  try {
    Object.assign(st, { view: 'week', cursor: '2026-10-28', today: '2026-10-16', weekStart: 1 });
    const html = calendarHelpers.miniMonthHtml();
    const days = [...html.matchAll(/data-mini-date="([\d-]+)"/g)].map((m) => m[1]);
    assert(days.length === 42 && days[0] === '2026-09-28', `sechs Wochen ab Montag vor dem 1.: ${days[0]} (${days.length})`);
    assert(/data-mini-date="2026-10-16" aria-current="date"/.test(html), 'heute traegt aria-current="date"');
    assert(/class="cal-mini__day is-in-view is-cursor" data-mini-date="2026-10-28"/.test(html), 'der gewaehlte Tag');
    const band = [...html.matchAll(/is-in-view[^"]*" data-mini-date="([\d-]+)"/g)].map((m) => m[1]);
    assert(band[0] === '2026-10-26' && band.at(-1) === '2026-11-01', `die gezeigte Woche als Band: ${band[0]} - ${band.at(-1)}`);
    assert(/data-mini-step="-1"/.test(html) && /data-mini-step="1"/.test(html), 'die Pfeile blaettern die Uebersicht');
    st.view = 'month';
    assert(!/is-in-view/.test(calendarHelpers.miniMonthHtml()), 'im Monat kein Band hinter jedem Tag');
  } finally {
    Object.assign(st, vorher);
    globalThis.window = prevWindow;
  }
});

test('Seitenleiste: „Als Naechstes" nennt die naechsten Termine ab jetzt, gefiltert wie die Ansicht', () => {
  const st = calendarHelpers.state;
  const vorher = { today: st.today, hiddenSources: st.hiddenSources, people: st.people, assignedToMe: st.assignedToMe, layerBirthdays: st.layerBirthdays };
  try {
    Object.assign(st, { today: '2026-10-16', hiddenSources: new Map(), people: new Set(), assignedToMe: false, layerBirthdays: false });
    const now = Date.parse('2026-10-16T12:00:00Z');
    const ev = (id, start, end, extra = {}) => ({ id, title: `T${id}`, start_datetime: start, end_datetime: end, assigned_users: [], ...extra });
    const list = [
      ev(1, '2026-10-16T08:00:00Z', '2026-10-16T09:00:00Z'),            // vorbei
      ev(2, '2026-10-17T10:00:00Z', '2026-10-17T11:00:00Z'),
      ev(3, '2026-10-16T11:00:00Z', '2026-10-16T13:00:00Z'),            // laeuft
      ev(4, '2026-10-16', '2026-10-16', { all_day: 1 }),                // heute ganztaegig
      ev(5, '2026-10-18', '2026-10-18', { all_day: 1, birthday_name: 'Emma' }), // Ebene aus
      ev(6, '2026-10-20T10:00:00Z', '2026-10-20T11:00:00Z'),
      ev(7, '2026-10-21T10:00:00Z', '2026-10-21T11:00:00Z'),
      ev(8, '2026-10-22T10:00:00Z', '2026-10-22T11:00:00Z'),
    ];
    const ids = calendarHelpers.upNextEvents(/** @type {CalendarEvent[]} */ (/** @type {unknown} */ (list)), now).map((e) => e.id);
    assert(JSON.stringify(ids) === JSON.stringify([4, 3, 2, 6, 7]), `Reihenfolge und Auswahl: ${JSON.stringify(ids)}`);
  } finally {
    Object.assign(st, vorher);
  }
});

// Review #2049: scheiterte der Abruf (offline, Serverfehler), legte der catch
// ein LEERES Ergebnis fuer den Tag ab - die Leiste sagte „nichts steht an" und
// lud an diesem Tag nie wieder. Ein Fehler ist ein eigener Zustand: ein Satz
// zur Ursache, „Erneut versuchen", und der Tag gilt nicht als geladen.
await test('Seitenleiste: scheitert „Als Naechstes", sagt die Leiste das und laedt auf Wunsch neu', async () => {
  const st = calendarHelpers.state;
  const vorher = { today: st.today, hiddenSources: st.hiddenSources, people: st.people, assignedToMe: st.assignedToMe, layerBirthdays: st.layerBirthdays };
  const savedStub = globalThis.__apiStub;
  const restoreDom = installMiniDom();
  const calls = [];
  let fail = true;
  const soon = (hours) => new Date(Date.now() + hours * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  globalThis.__apiStub = {
    get: async (url) => {
      calls.push(url);
      if (fail) throw Object.assign(new Error('Service Unavailable'), { status: 503 });
      // Relativ zur Uhr: die Leiste laesst Beendetes weg, und ein festes Datum
      // (hier stand 2026-10-20T10:00Z) machte die Suite ab diesem Vormittag rot.
      return { data: [{ id: 9, title: 'Zahnarzt', start_datetime: soon(1), end_datetime: soon(2), assigned_users: [] }] };
    },
  };
  try {
    Object.assign(st, { today: '2026-10-16', hiddenSources: new Map(), people: new Set(), assignedToMe: false, layerBirthdays: false });
    calendarHelpers.resetUpNext();
    await calendarHelpers.loadUpNext();
    assert(calls.length === 1, `ein Abruf: ${calls.length}`);
    const html = calendarHelpers.upNextHtml();
    assert(!html.includes('calendar.upNextEmpty'), `ein Fehler behauptet keinen leeren Zeitraum: ${html}`);
    assert(/data-upnext-retry/.test(html) && html.includes('common.retry'), `der Weg zurueck: ${html}`);
    assert(!/role="alert"/.test(html), 'ruhig: die Leiste baut sich nach jeder Ansicht neu und darf nicht jedes Mal melden');
    assert(calendarHelpers.upNextNeedsLoad() === false, 'kein Selbst-Nachladen in einer Schleife');
    // Ein frischer Stand der Ansicht (loadRange setzt day = null) versucht es wieder.
    calendarHelpers.upNext.day = null;
    assert(calendarHelpers.upNextNeedsLoad() === true, 'der naechste geladene Zeitraum versucht es erneut');
    calendarHelpers.upNext.day = st.today;
    // „Erneut versuchen": jetzt klappt es.
    fail = false;
    await calendarHelpers.loadUpNext({ force: true });
    assert(calls.length === 2, `der zweite Abruf: ${calls.length}`);
    const after = calendarHelpers.upNextHtml();
    assert(after.includes('Zahnarzt') && !/data-upnext-retry/.test(after), `danach die Termine: ${after}`);
  } finally {
    calendarHelpers.resetUpNext();
    Object.assign(st, vorher);
    globalThis.__apiStub = savedStub;
    restoreDom();
  }
});

test('Seitenleiste: erst ab 86.25rem Kalenderflaeche, nur mit Leiste rueckt die Seite auf den Rand; der Zeitraum ist als Titel gewichtet', () => {
  const rules = [...eachRule(calendarCss)];
  const base = rules.find((r) => r.selector.trim() === '.cal-sidebar' && !r.at.length);
  assert(/display:\s*none/.test(base?.body ?? ''), 'unter der Schwelle steht keine Leiste');
  const wide = rules.filter((r) => r.at.some((a) => /@container cal-page \(min-width: 86\.25rem\)/.test(a)));
  assert(wide.length >= 3 && wide.every((r) => r.selector.includes('.calendar-page.has-cal-sidebar')),
    'jede Regel der Leiste haengt an has-cal-sidebar - die Suche bleibt auf der Inhaltsspalte');
  assert(rules.some((r) => r.selector.trim() === '.calendar-page' && /container:\s*cal-page\s*\/\s*inline-size/.test(r.body)), 'die Seite ist der Container');
  const leiste = wide.find((r) => /\.cal-sidebar:not\(\[hidden\]\)/.test(r.selector));
  assert(/overflow-y:\s*auto/.test(leiste?.body ?? '') && /scrollbar-gutter:\s*stable/.test(leiste?.body ?? ''),
    'die Leiste haelt den Platz ihrer Bildlaufleiste - sonst rueckt der Mini-Monat, wenn „Als Naechstes" nachkommt (R19-Nachlese)');
  assert(rules.some((r) => /\.calendar-page\.app-page--list-detail/.test(r.selector) && /container-name:\s*module-surface cal-page/.test(r.body)),
    'in Agenda und Tag behaelt die Seite ihren Namen module-surface');
  // Seit #1797 ist der Desktop-Zeitraum der Titel selbst (Titelrolle 22px fett,
  // typography.css) - geprueft im Test "#1797" unten, hier nur die Kennung.
  assert(/className: 'cal-toolbar__label page-toolbar__period-title'/.test(calendarSource()),
    'der Desktop-Zeitraum traegt die Titelrolle, nicht mehr leiser als der Modulname');
  const src = calendarSource();
  // R20: nur die Suche steht ohne Leiste. Die Agenda behaelt sie - ohne „Als
  // Naechstes" (das IST die Agenda); vorher sprang der Inhalt beim
  // Ansichtswechsel von x 536 auf 220 (1920px, Re-Critique 2026-10-17).
  assert(/function sidebarWanted\(\) \{\s*return !searchActive;/.test(src), 'die Agenda verliert die Leiste - der Inhalt springt beim Ansichtswechsel');
  assert(/function upNextWanted\(\) \{\s*return state\.view !== 'agenda';/.test(src), 'in der Agenda steht „Als Naechstes" doppelt');
  assert(/\(upNextWanted\(\) \? upNextHtml\(\) : ''\)/.test(src) && /if \(upNextWanted\(\) && upNextNeedsLoad\(\)\) loadUpNext\(\);/.test(src),
    'die Leiste zeichnet bzw. laedt „Als Naechstes" auch in der Agenda');
  assert(/syncHeadToScrollport\(body\);\s*renderSidebar\(\);\s*\}/.test(src), 'jede Ansicht zeichnet die Leiste mit');
});

// R19 (Critique 2026-10-16, Kalender mobil): zwei Anschnitte.
test('R19 Agenda: ueber dem angedockten Tageskopf laeuft keine Karte durch', () => {
  const page = agendaPage({ scheduleEntries: [] });
  const port = elementOf(page, '.agenda-view');
  const head = elementOf(port, '.agenda-day__header');
  for (const env of [WIDE, NARROW]) {
    same(`${styleOf(head, 'position', env)} ${styleOf(head, 'top', env)}`, 'sticky 0', 'der Kopf klebt');
    same(styleOf(head, 'background-color', env), meant(head, 'var(--color-bg)', env), 'und deckt');
    const band = (/** @type {string} */ prop) => styleOf(head, prop, env, { pseudo: 'before' });
    same(`${band('position')} ${band('bottom')} ${band('inset-inline')}`, 'absolute 100% 0', 'die Flaeche reicht ueber den Kopf hinaus - im Polster des Ports (8px) lief die Karte durch');
    same(band('block-size'), styleOf(port, 'padding-block-start', env), 'das Band ist genau das Polster des Ports hoch');
    assert(px(band('block-size')) > 0, 'Vorbedingung: der Port polstert oben');
    same(band('background-color'), 'inherit', 'in der Farbe des Kopfs');
  }
});

test('R19 Woche: die erste sichtbare Stunde steht ganz da, auch am Scrollende', () => {
  const h = 56;
  assert(calendarHelpers.alignedHourScroll({ hour: 9, hourHeight: h, max: 2000 }) === 7 * h, 'eine gute Stunde vor jetzt, auf die volle Stunde abgerundet');
  assert(calendarHelpers.alignedHourScroll({ hour: 22, hourHeight: h, max: 806 }) === 14 * h,
    'am Abend deckelt das Scrollende - und auch dort beginnt die Ansicht mit einer vollen Stunde (vorher 806px = 14:23)');
  assert(calendarHelpers.alignedHourScroll({ hour: 0, hourHeight: h, max: 806 }) === 0);
  assert(calendarHelpers.alignedHourScroll({ hour: 5, hourHeight: 0, max: 806 }) === 0, 'ohne Hoehe kein Sprung');
});

// R19 (Critique 2026-10-16): "Die Desktop-Woche startet zur aktuellen Uhrzeit
// minus 80px, der Morgen bleibt unsichtbar." Mit der Hoehe des Scrollers
// beginnt das Raster um 7 Uhr, solange jetzt darunter ganz hineinpasst.
test('R19 Woche: der Morgen steht da, solange jetzt daneben Platz hat', () => {
  const h = 56;
  const at = (hour, visible, max = 24 * h - visible) => calendarHelpers.alignedHourScroll({ hour, hourHeight: h, max, visible }) / h;
  assert(at(15, 665) === 7, `1440 um 15 Uhr: ab 7 Uhr (vorher 12), war ${at(15, 665)}`);
  assert(at(10, 845) === 7, 'vormittags ebenso');
  assert(at(20, 618) === 10, `mobil am Abend so spaet wie noetig, damit 20 Uhr ganz unten steht: ${at(20, 618)}`);
  assert(at(0, 665) === 0 && at(3, 665) === 2, 'tief in der Nacht eine Stunde vor jetzt');
  // Re-Kritik 2026-10-17: um 05:49 begann die Woche bei 04:00 (bis 15:30) -
  // drei Stunden leere Nacht. Frueh am Morgen (ab 5 Uhr) zeigt sie den Tag ab 7.
  assert(at(5, 665) === 7 && at(6, 665) === 7, `frueh am Morgen ab 7 Uhr, war ${at(5, 665)}/${at(6, 665)}`);
  assert(at(4, 665) === 3, 'vor 5 Uhr bleibt es Nacht');
  assert(at(23, 845) === 8, `das Scrollende (845px fassen 15,1 Stunden) deckelt auf volle Stunden: ${at(23, 845)}`);
});

// R19 (Critique 2026-10-16): "Die Popover-Zeitspanne bricht mitten im
// Bereich um" ("Donnerstag, 22. Oktober, 09:00 - | 10:30 Uhr" in 320px), der
// Ort brach "Zahnarztpraxi|s Mueller", das Popover erbte keine gleich breiten
// Ziffern, und die Liste unter dem Monat nannte "17.10.2026 Samstag", wo die
// Agenda "Heute Samstag, 17. Oktober" sagt.
test('R19 Popover und Tageskopf: Spanne bricht nicht, Ort nicht im Wort, ein Kopf fuer Liste und Agenda', () => {
  const keep = calendarHelpers.unbreakable;
  assert(typeof keep === 'function', 'unbreakable() haelt die Spanne zusammen');
  const span = keep('09:00 - 10:30 Uhr');
  assert(!/ /.test(span), `kein normales Leerzeichen mehr: ${JSON.stringify(span)}`);
  assert(span.includes('-⁠'), 'hinter dem Bindestrich ein Wortverbinder (UAX 14 LB12a erlaubt sonst den Bruch)');
  assert(span.replace(/⁠/g, '').replace(/ /g, ' ') === '09:00 - 10:30 Uhr', 'der Text bleibt derselbe');
  const src = calendarSource();
  const rel = src.slice(src.indexOf('function eventWhenRelative('), src.indexOf('function unbreakable('));
  assert(/\$\{day\}, \$\{unbreakable\(timeSpanText\(/.test(rel), 'der Kopf der Leseansicht schuetzt die Spanne');
  const monthStart = src.indexOf('function renderMonthList(');
  const monthList = src.slice(monthStart, src.indexOf('const group = dayGroup(date);', monthStart));
  assert(/\$\{agendaDayHeadHtml\(date\)\}/.test(monthList), 'die Liste unter dem Monat traegt den Agenda-Kopf');
  assert(!/formatDate\(date\)\)\}<\/span>/.test(monthList), 'keine Zahl-Schreibweise mehr');
  assert(!/DAY_NAMES_LONG\(\)\[new Date\(date \+ 'T00:00:00'\)/.test(src), 'auch die Suchtreffer bauen kein Date aus dem Key');
  const detailCss = readFileSync(new URL('../public/styles/detail-view.css', import.meta.url), 'utf8');
  const rules = [...eachRule(detailCss)].filter((r) => !r.at.length);
  const pop = rules.find((r) => r.selector.trim() === '.detail-popover');
  assert(/font-variant-numeric:\s*tabular-nums/.test(pop?.body ?? ''), 'das Popover am <body> hat gleich breite Ziffern');
  const bySelector = (/** @type {string} */ target) => rules.find((r) => r.selector.split(',').some((s) => s.trim() === target));
  const wrap = bySelector('.detail-row:has(> .detail-row__action)');
  assert(/flex-wrap:\s*wrap/.test(wrap?.body ?? ''), 'die Aktion einer Zeile rueckt bei Platzmangel darunter');
  const wrapGroup = bySelector('.detail-row:has(> .detail-row__actions)');
  assert(/flex-wrap:\s*wrap/.test(wrapGroup?.body ?? ''), 'auch eine Aktionsgruppe rueckt bei Platzmangel darunter');
  const text = bySelector('.detail-row:has(> .detail-row__action) > .detail-row__text');
  // R23: 8rem statt 10rem - mit 10rem passte die Aktion am Telefon nie daneben.
  assert(/flex:\s*1 1 8rem/.test(text?.body ?? ''), 'der Wert beansprucht seine Mindestbreite');
  const textGroup = bySelector('.detail-row:has(> .detail-row__actions) > .detail-row__text');
  assert(/flex:\s*1 1 8rem/.test(textGroup?.body ?? ''), 'auch neben einer Aktionsgruppe beansprucht der Wert seine Mindestbreite');
});

// R20 (E1-Befund, Kalender 1920 CLS 0,136): die Spalte der Seitenleiste steht
// vom ersten Bild an. Vorher kam `has-cal-sidebar` erst mit renderSidebar()
// nach der ersten Ansicht, und #cal-body rutschte von x 220 auf 536.
test('R20: die Seitenleiste reserviert ihre Spalte schon im ersten Markup', () => {
  const src = calendarSource();
  assert(/class="calendar-page app-page app-page--full\$\{sidebarWanted\(\) \? ' has-cal-sidebar' : ''\}" id="calendar-page"/.test(src), 'die Seite traegt has-cal-sidebar schon im Markup');
  assert(/<aside class="cal-sidebar" id="cal-sidebar" aria-label="[^"]*"\$\{sidebarWanted\(\) \? '' : ' hidden'\}><\/aside>/.test(src), 'die leere Leiste ist nicht verborgen');
});

// R21 (Critique 2026-10-21, a1/a6): der Kalender sprang beim Laden - der erste
// Frame trug nur Titel und Aktions-Slot, die Zeitraum-Zeile kam mit den Daten,
// und `.cal-frame` rutschte von y 65 auf 117 (CLS 0,057 mobil, 0,026 laptop).
// Der volle Kopf steht jetzt im synchronen Teil von render(), vor dem ersten
// await; bis die Daten da sind, ist er inert.
test('R21: der volle Kalenderkopf steht vor den Daten, bis dahin inert', () => {
  const src = calendarSource();
  const start = src.indexOf('export async function render(');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  const firstAwait = body.indexOf('await ');
  const firstToolbar = body.indexOf('renderToolbar();');
  assert(firstToolbar > 0 && firstToolbar < firstAwait,
    'renderToolbar() laeuft erst nach dem ersten await - die Zeitraum-Zeile kommt mit den Daten und schiebt die Flaeche');
  const inertOn = body.indexOf('toolbarEl.inert = true');
  const inertOff = body.indexOf('toolbarEl.inert = false');
  assert(inertOn > firstToolbar && inertOn < firstAwait, 'der fruehe Kopf ist bis zum Laden inert');
  assert(inertOff > body.indexOf('await Promise.all('), 'nach dem Laden ist der Kopf wieder bedienbar');
});

// R21 (Critique 2026-10-21, a3): der Weiter-Pfeil sprang mobil 26px zwischen
// den Ansichten. Das Label nimmt den Rest der Zeile, und der hing an der
// Breite des Worts im Ansichtsknopf („Tag" 66px, „Agenda" 92px). Unter dem
// sichtbaren Wort liegen alle vier in einer Rasterzelle und geben die Breite vor.
test('R21: der Ansichtsknopf ist so breit wie sein laengstes Wort - die Pfeile stehen in jeder Ansicht', () => {
  const words = new Set();
  for (const view of ['month', 'week', 'blocks', 'people', 'day', 'agenda']) {
    const html = calendarHelpers.viewMenuHtml(/** @type {CalendarView | undefined} */ (/** @type {unknown} */ (view)));
    const sizers = [...html.matchAll(/<span class="cal-toolbar__view-menu-sizer">([^<]*)<\/span>/g)].map((m) => m[1]);
    assert(sizers.length === 6, `${view}: alle sechs Woerter reservieren ihre Breite, gefunden ${sizers.length}`);
    words.add(sizers.join('|'));
    assert(/<span class="cal-toolbar__view-menu-words" aria-hidden="true">\s*<span class="cal-toolbar__view-menu-label">/.test(html),
      `${view}: das sichtbare Wort steht im selben Stapel`);
  }
  assert(words.size === 1, 'der Stapel ist in jeder Ansicht derselbe - sonst haengt die Breite wieder an der Ansicht');
  const stack = elementOf(toolbarPage(), '.cal-toolbar__view-menu-words');
  same(`${styleOf(stack, 'display', NARROW)} ${styleOf(stack, 'min-width', NARROW)}`, 'grid 0', 'der Stapel ist ein Raster, das unter die Obergrenze schrumpfen darf');
  const [label, ...sizers] = stack.children;
  same(sizers.length, 6, 'ein Wort, sechs Platzhalter');
  for (const el of stack.children) same(styleOf(el, 'grid-area', NARROW), '1 / 1', 'Wort und Platzhalter liegen in EINER Zelle');
  assert(styleOf(label, 'visibility', NARROW) !== 'hidden', 'das Wort ist zu sehen');
  for (const el of sizers) assert(styleOf(el, 'visibility', NARROW) === 'hidden' && styleOf(el, 'display', NARROW) !== 'none', 'die Platzhalter sind unsichtbar, nicht weg');
});

// R21 (Critique 2026-10-21, a3): beim Monatswechsel am Telefon sprang die
// Tagesliste 48px - fuenf gegen sechs Wochen. Die Wochen teilen sich jetzt ein
// festes Budget von sechs Zeilen zu 48px (wie die Titelfassung ihre 320px);
// eingeklappt traegt die eine Woche die Hoehe ihres Inhalts.
test('R21: das Telefon-Raster hat in jedem Monat dieselbe Hoehe, die Liste springt nicht', () => {
  // Februar 2027 hat vier Wochen, September 2026 fuenf, August 2026 sechs.
  const months = [['2027-02-10', 4], ['2026-09-24', 5], ['2026-08-12', 6]].map(([cursor, weeks]) => {
    const html = monthHtml({ cursor }, { phone: true });
    const days = select(inPage(html), '.month-day');
    same(days.length, Number(weeks) * 7, `Vorbedingung: ${cursor} zeichnet ${weeks} Wochen`);
    const collapsed = inPage(html.replace('month-view--split', 'month-view--split month-view--collapsed'));
    return {
      row: px(styleOf(days[0], 'height', NARROW)),
      total: Math.round(px(styleOf(days[0], 'height', NARROW)) * Number(weeks)),
      week: px(styleOf(elementOf(collapsed, '.month-day--selweek'), 'height', NARROW)),
    };
  });
  // Fuer 4, 5 und 6 Wochen gleich, und keine Zeile unter der Zielgroesse (48px).
  assert(new Set(months.map((m) => m.total)).size === 1, `Rasterhoehe je Wochenzahl: ${months.map((m) => m.total).join(', ')}`);
  assert(months.every((m) => m.row >= 48), `jede Woche bleibt mindestens 48px hoch: ${months.map((m) => m.row).join(', ')}`);
  same(months.map((m) => m.week).join(), '48,48,48', 'eingeklappt springt die Liste an Monatsgrenzen nicht mit dem Budget');
});

/* R21 (Critique 2026-10-21, D2): ECHTES UMBLAETTERN. Der Wisch zog die ganze
 * Ansicht samt Stundenachse ~110px gedaempft mit, daneben stand leere Flaeche,
 * und der neue Zeitraum kam erst nach Loslassen und Laden. Jetzt: der Nachbar
 * (neighbor) steht als Panel daneben und zieht 1:1 mit, die Achse (axis) steht,
 * Einrasten ab Schwelle ODER mit Schwung, sonst Zurueckfedern; reduziert kein
 * Zug, nur Blende. Gemessen an der echten Geste mit einer gestellten Uhr. */
test('R21 D2: ein Flick blaettert auch unter der Schwelle um, ein langsamer kurzer Wisch nicht', () => {
  const { periodSwipeCommit, PERIOD_FLICK_VELOCITY, PERIOD_FLICK_MIN } = periodSwipe;
  assert(periodSwipeCommit(-120, 0) === 1 && periodSwipeCommit(120, 0) === -1, 'ab der Schwelle zaehlt der Weg allein');
  assert(periodSwipeCommit(-50, -1.2) === 1, 'ein schneller kurzer Wisch nach links blaettert vor');
  assert(periodSwipeCommit(50, 1.2) === -1, 'nach rechts zurueck');
  assert(periodSwipeCommit(-50, -0.1) === 0, 'langsam und kurz federt zurueck');
  assert(periodSwipeCommit(-50, 1.2) === 0, 'Schwung gegen den Weg (Finger kehrt um) blaettert nicht');
  assert(periodSwipeCommit(-(PERIOD_FLICK_MIN - 1), -3) === 0, 'unter dem Mindestweg ist es ein Zittern');
  assert(periodSwipeCommit(-50, -1.2, { rtl: true }) === -1, 'RTL gespiegelt');
  assert(PERIOD_FLICK_VELOCITY > 0.2 && PERIOD_FLICK_VELOCITY < 1, `Schwelle plausibel: ${PERIOD_FLICK_VELOCITY}`);
});

function pagerFixture({ reduced = false } = {}) {
  const classes = () => { const set = new Set(); return { add: (...c) => c.forEach((x) => set.add(x)), remove: (...c) => c.forEach((x) => set.delete(x)), contains: (c) => set.has(c) }; };
  const axisLive = { style: {} };
  const live = {
    style: {}, isConnected: true, offsetTop: 12, offsetLeft: 0, offsetHeight: 600, classList: classes(),
    getBoundingClientRect: () => ({ width: 390 }),
    querySelectorAll: () => [axisLive],
    addEventListener() {}, removeEventListener() {},
  };
  const made = [];
  const neighbor = (step) => {
    const ghost = { step, style: {}, isConnected: false, classList: classes(), attrs: {}, axis: { style: {} } };
    ghost.setAttribute = (k, v) => { ghost.attrs[k] = v; };
    ghost.querySelectorAll = () => [ghost.axis];
    ghost.remove = () => { ghost.removed = true; ghost.isConnected = false; };
    made.push(ghost);
    return ghost;
  };
  const handlers = {};
  const surface = {
    firstElementChild: live, classList: classes(),
    appendChild(el) { el.isConnected = true; },
    addEventListener: (t, fn) => { handlers[t] = fn; }, removeEventListener() {}, closest: () => null,
  };
  const realNow = performance.now;
  let clock = 1000;
  performance.now = () => clock;
  const zuvor = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { matchMedia: (q) => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: reduced && /reduce/.test(q) }))), innerWidth: 390 };
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ getElementById: () => null, documentElement: /** @type {HTMLElement} */ (/** @type {unknown} */ ({ dir: '' })) }));
  const target = { closest: () => null };
  const at = (x) => ({ clientX: x, clientY: 300 });
  return {
    live, axisLive, made, surface,
    wire: (opts) => periodSwipe.wirePeriodSwipe(/** @type {HTMLElement} */ (/** @type {unknown} */ (surface)), { enabled: () => true, neighbor, axis: '.axis', ...opts }),
    start: (x) => handlers.touchstart({ touches: [at(x)], target }),
    move: (x, ms = 16) => { clock += ms; handlers.touchmove({ touches: [at(x)], cancelable: true, preventDefault() {} }); },
    end: () => handlers.touchend({ touches: [] }),
    restore: () => { performance.now = realNow; globalThis.window = zuvor.window; globalThis.document = zuvor.document; },
  };
}

await test('R21 D2: der Nachbar zieht 1:1 mit, die Achse steht, eingerastet baut onStep an derselben Stelle', async () => {
  const f = pagerFixture();
  try {
    const steps = [];
    const fresh = { classList: { list: [], add(c) { this.list.push(/** @type {never} */ (/** @type {unknown} */ (c))); }, remove() {} } };
    f.wire({ onStep: (step) => { steps.push(step); f.live.isConnected = false; f.surface.firstElementChild = /** @type {typeof f.surface.firstElementChild} */ (/** @type {unknown} */ (fresh)); } });
    f.start(300);
    f.move(250);
    assert(f.made.length === 1 && f.made[0].step === 1, `Finger nach links holt den NAECHSTEN Zeitraum: ${f.made.map((g) => g.step)}`);
    const ghost = f.made[0];
    assert(ghost.isConnected && ghost.inert === true && ghost.attrs['aria-hidden'] === 'true', 'der Nachbar steht im Traeger, inert und verborgen fuer Hilfsmittel');
    assert(ghost.style.width === '390px' && ghost.style.top === '12px', 'deckungsgleich mit dem Panel');
    f.move(150);
    assert(f.live.style.transform === 'translateX(-150px)', `1:1 statt gedaempft: ${f.live.style.transform}`);
    assert(ghost.style.transform === 'translateX(240px)', `der Nachbar haengt am Panel: ${ghost.style.transform}`);
    assert(f.axisLive.style.transform === 'translateX(150px)', `die Achse steht (gegen den Zug gehalten): ${f.axisLive.style.transform}`);
    assert(ghost.axis.style.transform === 'translateX(-240px)', 'auch die Achse des Nachbarn steht');
    assert(f.surface.classList.contains('is-period-paging'), 'der Traeger weiss, dass geblaettert wird');
    await f.end();
    assert(steps.length === 1 && steps[0] === 1, `eingerastet blaettert genau einmal vor: ${steps}`);
    assert(!fresh.classList.list.length, `kein zweites Hereingleiten ueber dem Neuaufbau: ${fresh.classList.list}`);
    assert(!f.surface.classList.contains('is-period-paging'), 'danach ist das Blaettern abgeraeumt');
  } finally { f.restore(); }
});

/* R21 S8 (Nachtrag aus D2): DER NACHBAR WIRD IM LEERLAUF GEPARKT. Eingesetzt
 * erst bei der Sperre auf "waagerecht", kostete er den ersten Zugframe (4x CPU:
 * Monat 41, Woche 45, Tag 37 ms; davor 19-31): Stil und Layout seines Teilbaums,
 * im Monat das Vermessen der Zellen. Geparkt steht er mit der Box des Panels im
 * Traeger, unsichtbar und ruhend; die Geste haengt ihn nicht neu ein und schreibt
 * seine Box nicht neu - sie deckt ihn nur auf. */
await test('R21 S8: ein geparkter Nachbar wird bei der Geste nur aufgedeckt, nicht neu eingesetzt', async () => {
  const f = pagerFixture();
  try {
    const classes = () => { const set = new Set(); return { add: (...c) => c.forEach((x) => set.add(x)), remove: (...c) => c.forEach((x) => set.delete(x)), contains: (c) => set.has(c) }; };
    const writes = [];
    const style = new Proxy({}, { set(t, k, v) { writes.push(k); t[k] = v; return true; } });
    const ghost = { step: 1, style, isConnected: false, parentNode: null, classList: classes(), attrs: {}, axis: { style: {} } };
    ghost.setAttribute = (k, v) => { ghost.attrs[k] = v; };
    ghost.querySelectorAll = () => [ghost.axis];
    ghost.remove = () => { ghost.removed = true; };
    let appended = 0;
    f.surface.appendChild = (el) => { appended += 1; el.isConnected = true; el.parentNode = f.surface; };
    let parkedWith = null;
    assert(periodSwipe.parkPeriodGhost(/** @type {HTMLElement} */ (/** @type {unknown} */ (f.surface)), /** @type {HTMLElement} */ (/** @type {unknown} */ (ghost)), (g, live) => { parkedWith = [g, live]; }) === true, 'geparkt');
    assert(appended === 1 && ghost.parentNode === f.surface, 'der Nachbar steht schon vor der Geste im Traeger');
    assert(ghost.classList.contains('period-swipe-ghost--parked') && ghost.classList.contains('period-swipe-ghost--rest'), 'unsichtbar und ruhend');
    assert(ghost.inert === true && ghost.attrs['aria-hidden'] === 'true', 'ohne Eingaben, verborgen fuer Hilfsmittel');
    assert(ghost.style.width === '390px' && ghost.style.top === '12px' && ghost.style.height === '600px', 'mit der Box des Panels');
    assert(parkedWith?.[0] === ghost && parkedWith[1] === f.live, 'ausgerichtet wird beim Parken, im Leerlauf');
    writes.length = 0;
    f.wire({ neighbor: () => ghost, onStep: () => {} });
    f.start(300);
    f.move(250);
    assert(appended === 1, 'die Geste haengte den geparkten Nachbarn neu ein - sein Layout waere verworfen');
    assert(!writes.some((k) => ['top', 'left', 'width', 'height'].includes(k)), `gleiche Box neu geschrieben: ${writes.join(',')}`);
    assert(!ghost.classList.contains('period-swipe-ghost--parked') && !ghost.classList.contains('period-swipe-ghost--rest'), 'aufgedeckt');
    assert(ghost.style.transform === 'translateX(340px)', `und er zieht mit: ${ghost.style.transform}`);
  } finally { f.restore(); }
});

await test('R21 D2: ein langsamer kurzer Wisch federt zurueck, Nachbar und Achse raeumen ab', async () => {
  const f = pagerFixture();
  try {
    const steps = [];
    f.wire({ onStep: (step) => { steps.push(step); } });
    f.start(300);
    f.move(285, 120);
    f.move(260, 120);
    await f.end();
    await new Promise((r) => setTimeout(r, 300));
    assert(steps.length === 0, 'zurueckgefedert blaettert nichts');
    assert(f.made[0]?.removed === true, 'der Nachbar geht wieder');
    assert(!f.live.style.transform && !f.axisLive.style.transform, `Panel und Achse stehen wieder an ihrem Platz: ${f.live.style.transform} / ${f.axisLive.style.transform}`);
  } finally { f.restore(); }
});

await test('R21 D2: unter reduzierter Bewegung kein Zug und kein Nachbar - der neue Zeitraum blendet nur ein', async () => {
  const f = pagerFixture({ reduced: true });
  try {
    const fresh = { classList: { list: [], add(c) { this.list.push(/** @type {never} */ (/** @type {unknown} */ (c))); }, remove() {} } };
    f.wire({ onStep: () => { f.surface.firstElementChild = /** @type {typeof f.surface.firstElementChild} */ (/** @type {unknown} */ (fresh)); } });
    f.start(300);
    f.move(150);
    assert(!f.live.style.transform && f.made.length === 0, 'reduziert folgt nichts dem Finger');
    await f.end();
    assert(fresh.classList.list.includes(/** @type {never} */ (/** @type {unknown} */ ('period-swipe-in--fade'))), `reduziert: Blende statt hartem Schnitt, gesetzt: ${fresh.classList.list}`);
  } finally { f.restore(); }
});

/* Das Bild des Nachbarn zeichnet der Renderer der Ansicht mit den Daten des
 * NACHBARN - und danach gilt wieder der gezeigte Zeitraum: ein Leck hier
 * zeigte nach dem Wisch die Termine des falschen Zeitraums. */
test('R21 D2: das Bild des Nachbarn traegt seine eigenen Termine, der gezeigte Zustand bleibt unberuehrt', () => {
  const restoreDom = installMiniDom();
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const zuvor = { ...calendarHelpers.state };
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { maxTouchPoints: 5 }, configurable: true, writable: true });
    globalThis.window.matchMedia = () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false, addEventListener() {}, removeEventListener() {} })));
    calendarHelpers.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ isConnected: true, querySelector: () => null })));
    const live = { id: 1, title: 'Gezeigt', start_datetime: '2026-06-17T09:00', end_datetime: '2026-06-17T10:00', assigned_users: [] };
    const next = { id: 2, title: 'Naechste Woche', start_datetime: '2026-06-23T09:00', end_datetime: '2026-06-23T10:00', assigned_users: [] };
    Object.assign(calendarHelpers.state, {
      view: 'week', cursor: '2026-06-15', today: '2026-06-15', weekStart: 1, events: [live], tasks: [], holidays: [],
      scheduleEntries: [], wasteOccurrences: [], rangeFrom: '2026-06-15', rangeTo: '2026-06-21', loadError: null,
      layerSchedule: false, layerWaste: false, assignedToMe: false, people: new Set(), hiddenSources: new Map(), users: [],
    });
    const nextCursor = calendarHelpers.neighborCursor(1);
    assert(nextCursor === '2026-06-22', `eine Woche weiter: ${nextCursor}`);
    const { from, to } = calendarHelpers.getRangeForView('week', nextCursor);
    calendarHelpers.setNeighborDataForTest(`${from}|${to}`, { from, to, events: [/** @type {CalendarEvent} */ (/** @type {unknown} */ (next))], holidays: [], scheduleEntries: [], scheduleWarnings: [], wasteOccurrences: [] });
    const host = fakeContainer();
    calendarHelpers.buildPeriodGhost(1, /** @type {HTMLElement} */ (/** @type {unknown} */ (host)));
    const html = host.html;
    assert(html.includes('Naechste Woche') && !html.includes('Gezeigt'), 'das Bild zeigt den Nachbarn, nicht den gezeigten Zeitraum');
    assert(html.includes('data-date="2026-06-22"'), 'mit den Tagen des Nachbarn');
    const s = calendarHelpers.state;
    assert(s.cursor === '2026-06-15' && s.events.length === 1 && s.events[0].id === 1 && s.rangeFrom === '2026-06-15',
      `der gezeigte Zustand ist zurueck: ${s.cursor} ${s.rangeFrom} ${s.events.map((e) => e.id)}`);
    // Ohne vorgeladene Daten gibt es kein Bild - der Wisch faellt auf den alten Weg zurueck.
    calendarHelpers.clearNeighborDataForTest();
    const empty = fakeContainer();
    assert(calendarHelpers.buildPeriodGhost(1, /** @type {HTMLElement} */ (/** @type {unknown} */ (empty))) === null && empty.html === '', 'ohne Daten kein Bild');
  } finally {
    calendarHelpers.clearNeighborDataForTest();
    Object.assign(calendarHelpers.state, zuvor);
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc); else delete globalThis.navigator;
    restoreDom();
  }
});

/* R21 S8 (Nachtrag aus Handoff 2): DAS VORLADEN FRAGT BEIDE NACHBARN IN EINEM
 * ABRUF JE QUELLE. Vorher je Nachbar vier Quellen (Termine, Feiertage,
 * Schichtplan, Abfall) - nach jedem Zeichnen am Telefon bis zu acht Anfragen
 * fuer zwei Zeitraeume. Jeder Nachbar behaelt seine eigenen Grenzen; was ueber
 * seinen Rand reicht, klammert buildDayIndex() weg. */
await test('R21 S8: beide Nachbarn kommen in einem Abruf je Quelle, jeder mit seinen eigenen Grenzen', async () => {
  const restoreDom = installMiniDom();
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const zuvor = { ...calendarHelpers.state };
  const savedStub = globalThis.__apiStub;
  const calls = [];
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { maxTouchPoints: 5, onLine: true }, configurable: true, writable: true });
    calendarHelpers.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ isConnected: true, querySelector: () => null })));
    globalThis.__apiStub = { get: async (url) => { calls.push(url); return { data: url.startsWith('/calendar?') ? [{ id: 7, title: 'X', start_datetime: '2026-06-10T09:00', end_datetime: '2026-06-10T10:00', assigned_users: [] }] : [] }; } };
    Object.assign(calendarHelpers.state, {
      view: 'week', cursor: '2026-06-17', today: '2026-06-17', weekStart: 1, events: [], tasks: [], holidays: [],
      scheduleEntries: [], wasteOccurrences: [], rangeFrom: '2026-06-15', rangeTo: '2026-06-21', loadError: null,
    });
    calendarHelpers.clearNeighborDataForTest();
    await calendarHelpers.prefetchNeighbors();
    const prev = calendarHelpers.getRangeForView('week', calendarHelpers.neighborCursor(-1));
    const next = calendarHelpers.getRangeForView('week', calendarHelpers.neighborCursor(1));
    const cal = calls.filter((u) => u.startsWith('/calendar?'));
    const hol = calls.filter((u) => u.startsWith('/calendar/holidays?'));
    assert(cal.length === 1 && hol.length === 1, `je Quelle EIN Abruf fuer beide Nachbarn, nicht einer je Nachbar: ${calls.join(' ')}`);
    assert(hol[0] === `/calendar/holidays?from=${prev.from}&to=${next.to}`, `die Spanne reicht vom vorigen bis zum naechsten Zeitraum: ${hol[0]}`);
    for (const r of [prev, next]) {
      const data = calendarHelpers.neighborDataForTest(`${r.from}|${r.to}`);
      assert(data && data.from === r.from && data.to === r.to, `jeder Nachbar behaelt seine Grenzen: ${JSON.stringify(data && { from: data.from, to: data.to })}`);
    }
    // Liegt einer schon bereit, fragt der Abruf nur den anderen.
    calls.length = 0;
    calendarHelpers.state.cursor = next.from;
    await calendarHelpers.prefetchNeighbors();
    const after = calendarHelpers.getRangeForView('week', calendarHelpers.neighborCursor(1));
    const hol2 = calls.filter((u) => u.startsWith('/calendar/holidays?'));
    assert(hol2.length === 1 && hol2[0] === `/calendar/holidays?from=${after.from}&to=${after.to}`, `nur der fehlende Nachbar: ${calls.join(' ')}`);
  } finally {
    calendarHelpers.clearNeighborDataForTest();
    Object.assign(calendarHelpers.state, zuvor);
    globalThis.__apiStub = savedStub;
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc); else delete globalThis.navigator;
    restoreDom();
  }
});

test('R21 S8: der Kalender parkt die vorgebauten Nachbarn und vermisst die Zellen nur einmal', () => {
  const src = calendarSource();
  const pre = src.slice(src.indexOf('function prebuildGhosts()'), src.indexOf('async function prefetchNeighbors()'));
  assert(/parkPeriodGhost\(surface, el, alignPeriodGhost\)/.test(pre), 'die Bilder werden im Leerlauf nur gebaut, nicht geparkt - der erste Zugframe setzt sie ein');
  assert(/hit\?\.parked\) hit\.el\.remove\(\)/.test(pre), 'ein verworfenes geparktes Bild bliebe im Traeger stehen');
  const align = src.slice(src.indexOf('function alignPeriodGhost('), src.indexOf('async function stepFromSwipe('));
  assert(/if \(ghost\._fittedWidth === width\) return;/.test(align), 'beim Aufdecken vermass der Monat seine Zellen ein zweites Mal');
  const view = src.slice(src.indexOf('function scheduleNeighborPrefetch()'), src.indexOf('const _ghostCache'));
  assert(/clearGhostCache\(\);/.test(view), 'nach dem Zeichnen blieben alte geparkte Bilder im Traeger');
});

test('R21 D2: der Kalender verdrahtet den Nachbarn, die stehende Achse und den Weg eines Blatts', () => {
  const src = calendarSource();
  const wire = src.slice(src.indexOf('wirePeriodSwipe(bodyEl, {'), src.indexOf('});', src.indexOf('wirePeriodSwipe(bodyEl, {')));
  for (const part of ['neighbor: periodGhost', 'axis: CAL_SWIPE_AXIS', 'ghostMounted: alignPeriodGhost', 'span: periodSpan', 'onStep: (step) => stepFromSwipe(bodyEl, step)']) {
    assert(wire.includes(part), `der Wisch kennt ${part} nicht`);
  }
  for (const sel of ['.month-weekdays', '.week-view__times', '.day-view__times', '.week-view__time-gutter']) {
    assert(calendarHelpers.CAL_SWIPE_AXIS.includes(sel), `${sel} steht beim Blaettern nicht`);
  }
  // Nach jedem Zeichnen liegen die Nachbarn bereit.
  const view = src.slice(src.indexOf('function renderView()'), src.indexOf('function syncHeadToScrollport('));
  assert(/scheduleNeighborPrefetch\(\);/.test(view), 'renderView() laedt die Nachbarn nicht vor');
});

/* R21 S9a (Handoff 2, "Tag: Kartenluecke im Einrastframe"): der Tag blaetterte
 * um seine ganze Breite, waehrend seine Stundenachse stand - zwischen alter und
 * neuer Spalte zogen beide Kartenraender und die leere Achsenflaeche des
 * Nachbarn mit (gemessen 76px in 44 von 110 Frames bei 390). Jetzt ist der Weg
 * die Spalte, und dem Nachbarn sind Rand und Achse abgeschnitten. */
test('R21 S9a: der Tag blaettert um seine Spalte, der Nachbar zeigt nur seine Spalte', () => {
  const rect = (left, width) => ({ left, right: left + width, width, top: 0 });
  const live = {
    matches: () => false,
    getBoundingClientRect: () => rect(0, 390),
    querySelector: (sel) => (sel === '.day-view__col' ? { getBoundingClientRect: () => rect(60, 314) }
      : sel === '.week-view__times' ? { getBoundingClientRect: () => rect(0, 44) } : null),
  };
  const ghost = { style: {}, matches: () => false, querySelector: () => null };
  const zuvor = calendarHelpers.state.view;
  try {
    calendarHelpers.state.view = 'day';
    assert(calendarHelpers.periodSpan(/** @type {HTMLElement} */ (/** @type {unknown} */ (live))) === 314, `der Tag blaettert um ${calendarHelpers.periodSpan(/** @type {HTMLElement} */ (/** @type {unknown} */ (live)))}px statt um seine Spalte (314)`);
    calendarHelpers.alignPeriodGhost(/** @type {HTMLElement & { _fittedWidth?: number | undefined; }} */ (/** @type {unknown} */ (ghost)), /** @type {HTMLElement} */ (/** @type {unknown} */ (live)));
    assert(ghost.style.clipPath === 'inset(0 0 0 60px)', `Rand und Achse des Nachbarn stehen sichtbar: ${ghost.style.clipPath}`);
    calendarHelpers.state.view = 'week';
    assert(calendarHelpers.periodSpan(/** @type {HTMLElement} */ (/** @type {unknown} */ (live))) === 346, 'die Woche blaettert weiter ohne ihre Achse');
    const weekGhost = { style: {}, matches: () => false, querySelector: () => null };
    calendarHelpers.alignPeriodGhost(/** @type {HTMLElement & { _fittedWidth?: number | undefined; }} */ (/** @type {unknown} */ (weekGhost)), /** @type {HTMLElement} */ (/** @type {unknown} */ (live)));
    assert(!weekGhost.style.clipPath, 'die Woche schneidet nichts ab');
    calendarHelpers.state.view = 'month';
    assert(calendarHelpers.periodSpan(/** @type {HTMLElement} */ (/** @type {unknown} */ (live))) === 390, 'der Monat blaettert um seine ganze Breite');
  } finally {
    calendarHelpers.state.view = zuvor;
  }
});

/* R21 S7 (D9, Handoff 2): DAS ZEITRAUM-LABEL WIRD NIE GEKAPPT. Gemessen vor dem
 * Fix: mobil uk "21.10. - 23.10.2026" um 24px gekappt (el/it 13, ru 11), am
 * Desktop en "Wednesday, 21.10.2026" um 20px. Statt der Ellipse nimmt das Label
 * die kuerzere Fassung desselben Zeitraums - ohne das laufende Jahr, mit dem
 * kurzen Wochentag. Ein anderes Jahr bleibt stehen. */
test('R21 S7: das Zeitraum-Label nimmt die kuerzere Fassung, bevor es kappt', () => {
  const s = calendarHelpers.state;
  const prev = { view: s.view, cursor: s.cursor, today: s.today };
  const prevWindow = globalThis.window;
  try {
    globalThis.window = { ...(prevWindow ?? {}), matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: true }))) };
    s.today = '2026-10-21';
    s.cursor = '2026-10-21';
    s.view = 'week';
    const [short] = calendarHelpers.periodLabelFallbacks();
    assert(short, 'mobil im laufenden Jahr gibt es die Fassung ohne Jahr');
    // Ein Label, das 8px je Zeichen misst, in einer 120px-Box.
    const lbl = { clientWidth: 120, textContent: 'x'.repeat(19), get scrollWidth() { return this.textContent.length * 8; } };
    calendarHelpers.fitPeriodLabel(/** @type {HTMLElement} */ (/** @type {unknown} */ (lbl)));
    assert(lbl.textContent === short, `die kurze Fassung ersetzt die gekappte: ${lbl.textContent}`);
    // Ein anderes Jahr verliert es nicht - lieber die Ellipse als ein falsches Jahr.
    s.cursor = '2027-01-05';
    assert(calendarHelpers.periodLabelFallbacks().length === 0, 'ausserhalb des laufenden Jahres keine Fassung ohne Jahr');
    // Der Tag nimmt den kurzen Wochentag.
    s.view = 'day';
    s.cursor = '2026-10-21';
    assert(calendarHelpers.periodLabelFallbacks().length === 1, 'der Tag hat eine kurze Fassung');
    // Was passt, bleibt, wie es ist.
    const fits = { clientWidth: 300, textContent: 'KW 43', scrollWidth: 60 };
    calendarHelpers.fitPeriodLabel(/** @type {HTMLElement} */ (/** @type {unknown} */ (fits)));
    assert(fits.textContent === 'KW 43', 'ein Label, das passt, bleibt');
  } finally {
    Object.assign(s, prev);
    globalThis.window = prevWindow;
  }
  const src = calendarSource();
  const upd = src.slice(src.indexOf('function updateLabel('), src.indexOf('function updateLabel(') + 2600);
  assert(/fitPeriodLabel\(lbl\);\s*syncPeriodArrows\(\);/.test(upd), 'updateLabel() passt das Label nach jedem Setzen ein');
  assert(/to: formatDayMonth\(span\.to\)/.test(src), 'die kurze Spanne nennt das Ende ohne Jahr');
});

/* R22-F (F1 Punkt 5): der Aufbau des Kalenders (Monat, Woche) lag bei 4x CPU
 * mobil bei 150 ms LoAF, knapp die Haelfte erzwungenes Stil-/Layout aus vielen
 * kleinen Lese-nach-Schreib-Wechseln. Drei davon gehoerten dem Kalender allein:
 * das Zeitraum-Label mass auch, wo es keine kuerzere Fassung gibt, die
 * Seitenleiste fragte am Telefon ihre Container-Abfrage ab, und die frisch
 * gebaute Tagesliste des Monats wurde auf scrollTop 0 gesetzt (14 ms Layout).
 * Am Aufrufer gemessen: kein Lesezugriff mehr, wo nichts zu entscheiden ist. */
await test('R22-F: der Kalenderaufbau liest kein Layout, wo es nichts zu entscheiden gibt', async () => {
  const s = calendarHelpers.state;
  const prev = { view: s.view, cursor: s.cursor, today: s.today };
  const prevWindow = globalThis.window;
  const prevGcs = globalThis.getComputedStyle;
  let restoreDom = null;
  try {
    // Monat: keine kuerzere Fassung, also keine Messung.
    globalThis.window = { ...(prevWindow ?? {}), matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: false }))) };
    s.today = '2026-10-21';
    s.cursor = '2026-10-21';
    s.view = 'month';
    let reads = 0;
    const lbl = { textContent: 'Oktober 2026', get clientWidth() { reads += 1; return 100; }, get scrollWidth() { reads += 1; return 140; } };
    calendarHelpers.fitPeriodLabel(/** @type {HTMLElement} */ (/** @type {unknown} */ (lbl)));
    assert(reads === 0, `das Monatslabel misst nichts (${reads} Lesezugriffe)`);

    // Seitenleiste: unter 86.25rem Fensterbreite steht sie nie - kein getComputedStyle.
    let styleReads = 0;
    globalThis.getComputedStyle = () => { styleReads += 1; return { display: 'flex' }; };
    assert(calendarHelpers.sidebarShown(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ hidden: false }))) === false, 'am Telefon keine Seitenleiste');
    assert(styleReads === 0, 'ohne die Container-Abfrage aufzuloesen');
    globalThis.window = { ...(prevWindow ?? {}), matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: true }))) };
    assert(calendarHelpers.sidebarShown(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ hidden: false }))) === true, 'breit entscheidet weiter die Box');

    // Die frisch gebaute Tagesliste steht oben - kein scrollTop-Setzen.
    restoreDom = installMiniDom();
    let scrollWrites = 0;
    const node = () => ({ classList: { toggle() {} }, setAttribute() {}, replaceChildren() {}, insertAdjacentHTML() {} });
    const open = node();
    const rows = { ...node(), set scrollTop(v) { scrollWrites += 1; }, get scrollTop() { return 0; } };
    const list = { querySelector: (sel) => (sel === '#month-open-day' ? open : sel === '#month-list-rows' ? rows : null) };
    calendarHelpers.renderMonthList(/** @type {HTMLElement} */ (/** @type {unknown} */ (list)), { fresh: true });
    assert(scrollWrites === 0, 'eine eben gebaute Liste wird nicht zurueckgesetzt');
    calendarHelpers.renderMonthList(/** @type {HTMLElement} */ (/** @type {unknown} */ (list)));
    assert(scrollWrites === 1, 'ein anderer Tag in derselben Liste setzt zurueck');
  } finally {
    Object.assign(s, prev);
    globalThis.window = prevWindow;
    globalThis.getComputedStyle = prevGcs;
    restoreDom?.();
  }
  const src = calendarSource();
  assert(/renderMonthList\(list, \{ fresh: true \}\);/.test(src), 'wireMonthList baut die Liste als frisch');
  const bar = src.slice(src.indexOf('function renderToolbar()'), src.indexOf('function renderToolbar()') + 4000);
  assert(/if \(builtToolbars\.get\(bar\) === html && bar\.querySelector\('#cal-label'\)\) \{\n    updateLabel\(\);\n    return;/.test(bar),
    'derselbe Kopf wird nicht zweimal gebaut, nur der Zeitraum nachgefuehrt');
});

/* R21 S7 (D9): die kompakte eine Zeile - Suche als Icon, Verwalten im Filterblatt. */
test('R21 S7: die kompakte Kopfzeile faltet Suche und Verwalten, die offene Suche nimmt den Platz der Ansichtswahl', () => {
  const rules = [...eachRule(calendarCss)].filter((r) => r.at.some((a) => /min-width:\s*1024px/.test(a))
    && r.selector.includes('.cal-toolbar--compact'));
  const hides = rules.find((r) => /\.cal-toolbar__calendars-btn$/.test(r.selector.trim()));
  assert(hides && /display:\s*none/.test(hides.body), 'kompakt steht Verwalten nur im Filterblatt');
  const icon = rules.find((r) => /label\.page-search:not\(:focus-within\):not\(:has\(input:not\(:placeholder-shown\)\)\)$/.test(r.selector.trim()));
  assert(icon && /width:\s*var\(--target-base\)/.test(icon.body) && /border-radius:\s*var\(--radius-full\)/.test(icon.body),
    'die Suche steht als Icon-Knopf in Zielgroesse');
  const views = rules.find((r) => /\.cal-toolbar__views$/.test(r.selector.trim()) && /display:\s*none/.test(r.body));
  assert(views && /:focus-within/.test(views.selector) && /:placeholder-shown/.test(views.selector),
    'mit Fokus und mit Begriff weicht die Ansichtswahl - die Zeile bricht nicht um');
  const src = calendarSource();
  assert(/data-filter-manage-calendars/.test(src), 'Verwalten steht im Filterblatt');
});

/* R22-F (F1 Punkt 6): ohne `:has()` fiel jede Icon-Form-Regel oben als Ganzes
 * weg (`:not(:has(...))` ist kein vergebender Selektor) - die kompakte Suche
 * blieb ein Feld. Gemessen 1280 mit nachgestelltem Browser ohne `:has()`
 * (Regeln mit `:has()` entfernt, `@supports not selector(:has(*))` aktiv):
 * 70x40 Feld -> 40x40 Lupe. Die Rueckfallform liest den Stand "Begriff steht"
 * aus der Klasse `is-filled`, die utils/page-search.ts nachhaelt. */
await test('R22-F: die kompakte Kalendersuche wird auch ohne :has() zur Lupe', async () => {
  // Zweimal derselbe Kopf: einmal mit `:has()`, einmal in einem Browser, der es
  // nicht kennt (`@supports not selector(:has(*))`, jede Regel damit verworfen).
  const box = (/** @type {any} */ env, /** @type {boolean} */ hasKnown, { value = '', focus = false, compact = true } = {}) => {
    const page = toolbarPage(compact ? 'cal-toolbar--compact' : '', { searchValue: value });
    const label = elementOf(page, 'label.page-search');
    const input = elementOf(label, 'input');
    const marks = new Map([[label, new Set(focus ? ['focus-within'] : [])], [input, new Set(value ? [] : ['placeholder-shown'])]]);
    const css = hasKnown ? calendarApp : withoutHas;
    return ['width', 'border-radius'].map((prop) => css.value(label, prop, { env: hasKnown ? env : { ...env, ...NO_HAS }, state: drawnState(marks) })).join(' ');
  };
  const touch = within(calendarApp, at(DESKTOP, { hover: 'none', pointer: 'coarse' }));
  const page = toolbarPage();
  const icon = (/** @type {string} */ size, /** @type {any} */ env) => meant(elementOf(page, 'label.page-search'), `var(${size}) var(--radius-full)`, env);
  same(box(touch, false), icon('--target-base', touch), 'ohne :has() steht die Suche als Lupe in Zielgroesse');
  same(box(WIDE, false), icon('--target-md', WIDE), 'am Zeiger misst sie wie ihre Zeile (D8)');
  for (const env of [touch, WIDE, atWidth(WIDE, 1023)]) {
    for (const how of [{}, { value: 'Zahnarzt' }, { focus: true }, { compact: false }]) {
      same(box(env, false, how), box(env, true, how), `im selben Rahmen wie die Regel mit :has() (${env.viewport}px, ${JSON.stringify(how)})`);
    }
    assert(box(env, false, { value: 'Zahnarzt' }) !== icon('--target-base', env) && box(env, false, { value: 'Zahnarzt' }) !== icon('--target-md', env), 'mit Begriff ist sie wieder ein Feld');
  }

  // Der Stand kommt aus dem Feld: Markup mit Wert und jede Eingabe.
  const { renderPageSearch, wirePageSearch } = await import('../public/utils/page-search.ts');
  assert(/class="page-search cal-toolbar__search is-filled"/.test(renderPageSearch(/** @type {{ className?: string | undefined; clearLabel?: string | undefined; value?: string | undefined; }} */ (/** @type {unknown} */ ({ id: 's', label: 'Suchen', value: 'Arzt', className: 'cal-toolbar__search' })))),
    'ein Begriff aus der Adresse steht schon im ersten Markup');
  assert(!/is-filled/.test(renderPageSearch(/** @type {{ className?: string | undefined; clearLabel?: string | undefined; value?: string | undefined; }} */ (/** @type {unknown} */ ({ id: 's', label: 'Suchen', className: 'cal-toolbar__search' })))), 'leer ohne Klasse');
  const classes = new Set();
  const root = { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  const listeners = {};
  const input = {
    value: '',
    closest: (sel) => (sel === '.page-search__control' ? null : sel === '.page-search' ? root : null),
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  const handle = wirePageSearch(/** @type {ParentNode} */ (/** @type {unknown} */ ({ querySelector: () => input })), { id: 's', onQuery: () => {}, delay: 0 });
  input.value = 'Zahnarzt';
  listeners.input();
  assert(classes.has('is-filled'), 'eine Eingabe setzt den Stand');
  handle.clear();
  assert(!classes.has('is-filled'), 'Leeren nimmt ihn zurueck');
});

/* R21 S7 (a3): bei 1920 doppelte der Mini-Monat neben dem Monat das Raster. */
test('R21 S7: im Monat steht kein Mini-Monat in der Seitenleiste', () => {
  const s = calendarHelpers.state;
  const prev = s.view;
  try {
    s.view = 'month';
    assert(calendarHelpers.miniMonthWanted() === false, 'im Monat zeigt die Ansicht selbst den Monat');
    s.view = 'week';
    assert(calendarHelpers.miniMonthWanted() === true, 'in Woche und Tag bleibt er die Uebersicht');
  } finally { s.view = prev; }
  const src = calendarSource();
  assert(/\(miniMonthWanted\(\) \? miniMonthHtml\(\) : ''\)/.test(src), 'renderSidebar fragt nach dem Mini-Monat');
});

/* R21 S9b (Detektor B): der Monatschip lag mit 2px Polster buendig an Kante und
 * Flaeche (cramped-padding, 16 Treffer bei 1280 hell/dunkel). Das Polster ist ein
 * Token, und die Spur der Monatsbaender rechnet mit demselben Wert - sonst stuende
 * ein Band neben einem Chip anderer Hoehe. */
test('R21 S9b: Monatschip und Monatsband teilen ein Polster von mindestens 3px', () => {
  const page = monthPage(false);
  const chip = elementOf(page, '.month-day__event[data-id="71"]');
  const pads = [chip, elementOf(page, '.month-day .cal-task-chip')].flatMap((el) => ['padding-block-start', 'padding-block-end'].map((prop) => px(styleOf(el, prop))));
  assert(new Set(pads).size === 1 && pads[0] >= 3, `Termin und Aufgabe teilen ein Polster von mindestens 3px: ${pads.join(', ')}`);
  const line = px(styleOf(chip, 'font-size')) * Number(styleOf(chip, 'line-height'));
  const band = px(styleOf(elementOf(page, '.month-bands > .cal-band'), 'height'));
  assert(Math.abs(band - (line + 2 * pads[0])) < 0.01, `die Spur der Monatsbaender ist ${band}px hoch, der Chip ${line + 2 * pads[0]}px`);
});

// R23 (Critique G1 P3 "doppelte Kalender-Steuerung ab 1920"): neben der
// Seitenleiste fuehrte das Filterblatt Personen und Kalender ein zweites Mal,
// und sein Zaehler zaehlte sie mit. Eine Achse, ein Ort je Breite.
test('R23: steht die Seitenleiste, traegt das Filterblatt nur Ebenen und Anzeige', () => {
  const src = calendarSource();
  const fnOf = (name) => { const at = src.indexOf(`function ${name}(`); return src.slice(at, src.indexOf('\n}\n', at)); };
  assert(/return sidebarShown\(_container\?\.querySelector\('#cal-sidebar'\)\);/.test(fnOf('railCarriesFilters')), 'die Frage ist dieselbe wie die der Leiste');
  const sheet = fnOf('openCalendarFilters');
  assert(/const rail = railCarriesFilters\(\);/.test(sheet), 'das Blatt fragt die Leiste');
  assert(/if \(!rail && \(meRow \|\| peopleChips\)\) groups\.push\(\{ heading: t\('calendar\.filtersPeople'\)/.test(sheet), 'Personen nur ohne Leiste');
  assert(/if \(!rail && \(sourceRows \|\| manageRow\)\) groups\.push\(\{ heading: t\('calendar\.filtersSources'\)/.test(sheet), 'Kalender nur ohne Leiste');
  assert(/if \(!rail\) \{\s*state\.assignedToMe = false;\s*state\.people\.clear\(\);/.test(sheet), 'Zuruecksetzen laesst die Achsen der Leiste stehen');
  const count = fnOf('activeFilterCount');
  for (const axis of ['state.assignedToMe', 'state.people.size > 0', 'state.hiddenSources?.size > 0']) {
    assert(count.includes(`if (!rail && ${axis})`), `der Zaehler zaehlt ${axis} nur ohne Leiste`);
  }
  assert(/if \(!first\) renderToolbar!\(\);/.test(fnOf('wireSidebar')), 'erscheint oder geht die Leiste, zaehlt der Knopf neu');
});

// R23 (Critique G1 P3 "Maps eigene Zeile mobil"): mit 10rem stand "In Maps
// oeffnen" auf dem Telefon nie neben dem Ort.
test('R23: die Folgeaktion einer Detailzeile passt am Telefon neben ihren Wert', () => {
  const action = { label: 'In Maps oeffnen', onClick() {} };
  const hadElement = Object.hasOwn(globalThis, 'HTMLElement');
  globalThis.HTMLElement ??= /** @type {any} */ (class {});
  /** @type {any[]} */
  let texts;
  try {
    texts = [null, action, [action, action]].map((entry) => elementOf(
      markupOf(bodyMarkup({ sections: [{ icon: 'map-pin', label: 'Ort', value: 'Berlin', action: /** @type {any} */ (entry) }] })), '.detail-row__text'));
  } finally {
    if (!hadElement) delete (/** @type {any} */ (globalThis)).HTMLElement;
  }
  const [plain, ...rows] = texts;
  for (const [i, text] of rows.entries()) {
    // 8rem, nicht 10rem: sonst rutscht die Aktion am Telefon unter den Wert.
    same(['flex-grow', 'flex-shrink', 'flex-basis'].map((prop) => styleOf(text, prop, NARROW)).join(' '), '1 1 8rem', i ? 'Basis mit Aktionsgruppe' : 'Basis mit einer Aktion');
  }
  assert(styleOf(plain, 'flex-basis', NARROW) !== '8rem', 'ohne Aktion braucht die Zeile keine Basis');
});

// R23 S11 (optimize): der Wechsel in die Agenda hielt das alte Bild 205 ms
// (1440, 4x CPU) - 31 Tage Markup fuer ein Bild, das fuenf zeigt. Die Tage
// ausser Sicht kommen in Happen (utils/row-fill.ts), ihr Platzhalter hat
// dieselbe Schaetzhoehe wie `content-visibility`. Ein Neuzeichnen IN der
// Agenda und ein Sprungziel (`?open=`) zeichnen ganz.
test('R23: die Agenda zeichnet beim Wechsel erst die Tage im Bild, der Platzhalter misst wie content-visibility', () => {
  const src = calendarSource();
  const fnOf = (name) => { const at = src.indexOf(`function ${name}(`); return src.slice(at, src.indexOf('\n}\n', at)); };
  const view = fnOf('renderAgendaView');
  assert(/beginRowFill\(agenda, \{ progressive: agendaFillWanted\(\) \}\)/.test(view), 'die Agenda baut ueber beginRowFill');
  assert(/fill\.rows\(groups, agendaDayHtml\)/.test(view) && /fill\.start\(\{ onRows: drawRowIcons \}\)/.test(view),
    'Einheit ist der Tag, nachkommende Tage bekommen ihre Zeichen');
  const wanted = fnOf('agendaFillWanted');
  assert(/_renderedView === 'agenda'\) return false/.test(wanted), 'ein Neuzeichnen in der Agenda zeichnet ganz');
  assert(/get\('open'\)/.test(wanted), 'ein Sprungziel zeichnet ganz');
  assert(/_renderedView = state\.view;/.test(fnOf('renderView')), 'renderView merkt sich die gezeichnete Ansicht');
  assert(/_renderedView = null;/.test(src.slice(src.indexOf('export async function render('), src.indexOf('bindPageListeners();', src.indexOf('export async function render(')))),
    'jeder Seitenaufbau beginnt ohne gezeichnete Ansicht');
  const css = readFileSync(new URL('../public/styles/calendar.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const cv = rules.find((r) => r.selector.trim() === '.agenda-day + .agenda-day' && /content-visibility/.test(r.body));
  const ph = rules.find((r) => r.selector.trim() === '.agenda-view > .row-pending');
  assert(/contain-intrinsic-size:\s*auto none auto var\(--agenda-day-estimate\)/.test(cv?.body ?? ''), `content-visibility liest die Schaetzhoehe (${cv?.body})`);
  assert(/block-size:\s*var\(--agenda-day-estimate\)/.test(ph?.body ?? ''), `der Platzhalter liest dieselbe (${ph?.body})`);
});

// R23 S11: ein Intl.DateTimeFormat je Sprache und Jahresform, nicht je Tag.
test('R23: dayHeading baut seinen Formatierer einmal', () => {
  const Real = Intl.DateTimeFormat;
  let built = 0;
  Intl.DateTimeFormat = /** @type {Intl.DateTimeFormatConstructor} */ (function (...args) { built += 1; return new Real(...args); });
  try {
    const today = headToday();
    for (let i = 2; i < 40; i++) dayHeading(headAddDays(today, i));
  } finally {
    Intl.DateTimeFormat = Real;
  }
  assert(built <= 2, `38 Tage, ${built} Formatierer`);
});

// --------------------------------------------------------
// #1797 + #1462: der Zeitraum ist der Titel, die Ueberlappung ein Status-Zeichen
// --------------------------------------------------------

/* DIE SHELL-VARIANTE „ZEITRAUM ALS TITEL" (#1797, Ulas 2026-10-26). Ab 1024px
 * ist der Zeitraum der sichtbare Titel des Kopfs, das <h1> nennt das Modul nur
 * noch der Hilfstechnik - versteckt per Clip, nicht per display/visibility,
 * sonst fiele die Seitenueberschrift aus dem Baum. Die Pfeile stehen direkt am
 * Titel (vor ihm, damit sie bei wechselnder Textbreite stillstehen), "Heute"
 * dahinter. */
const layoutCssV = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
const typographyCssV = readFileSync(new URL('../public/styles/typography.css', import.meta.url), 'utf8');
const desktopRules = (css) => [...eachRule(css)].filter((r) => r.at.some((a) => /min-width:\s*1024px/.test(a)));

test('#1797: der Kalenderkopf traegt die Shell-Variante "Zeitraum als Titel", das <h1> nennt das Modul', () => {
  const src = calendarSource();
  const renderSrc = src.slice(src.indexOf('export async function render('), src.indexOf('export async function render(') + 4000);
  assert(/class="page-toolbar [^"]*\bpage-toolbar--period-as-title\b[^"]*" id="cal-toolbar"/.test(renderSrc), 'der Kopf ist als Variante markiert, nicht geraten');
  const html = calendarHelpers.toolbarHtml();
  assert(/<h1 class="page-toolbar__title">calendar\.title<\/h1>/.test(html), 'das <h1> bleibt und nennt das Modul');
  assert(/class="period-stepper__value [^"]*\bpage-toolbar__period-title\b/.test(html), 'der Zeitraum traegt die Titelrolle der Variante');
  const hidden = desktopRules(layoutCssV).find((r) => /\.page-toolbar--period-as-title[^,{]*>\s*\.page-toolbar__title\s*$/.test(r.selector.trim()));
  assert(hidden, 'die Shell blendet das <h1> der Variante ab 1024px aus');
  assert(/clip-path:\s*inset\(50%\)/.test(/** @type {NonNullable<typeof hidden>} */ (hidden).body) && /width:\s*1px/.test(/** @type {NonNullable<typeof hidden>} */ (hidden).body), `per Clip versteckt (${/** @type {NonNullable<typeof hidden>} */ (hidden).body})`);
  // IM FLUSS, NICHT ABSOLUT (Sonde 19, uk 1280): ein absolut gesetztes <h1>
  // stand in einem zweizeiligen Kopf mittig zwischen den Zeilen und zaehlte als
  // eigene Zeile der Titelzeile. Als 1px-Flex-Element steht es IN Zeile 1.
  assert(!/position:\s*absolute/.test(/** @type {NonNullable<typeof hidden>} */ (hidden).body), 'das versteckte <h1> bleibt ein Element der Titelzeile');
  assert(/margin-inline-end:\s*calc\(-1 \* var\(--page-toolbar-gap\)/.test(/** @type {NonNullable<typeof hidden>} */ (hidden).body), 'und kostet die Zeile keine Luecke');
  assert(!/display:\s*none|visibility:\s*hidden/.test(/** @type {NonNullable<typeof hidden>} */ (hidden).body), 'nie aus dem Baum: der Screenreader sagt weiter "Kalender"');
  const order = (part) => {
    const rule = desktopRules(layoutCssV).find((r) => r.selector.includes('.page-toolbar--period-as-title') && r.selector.includes(part) && /order:/.test(r.body));
    return Number(/order:\s*(\d+)/.exec(rule?.body ?? '')?.[1] ?? NaN);
  };
  assert(order('.period-stepper__value') > 0, 'der Titel steht hinter beiden Pfeilen, direkt am naechsten');
  assert(order('.period-stepper__reset') > order('.period-stepper__value'), '"Heute" steht hinter dem Titel');
  const label = desktopRules(calendarCss).filter((r) => r.selector.trim() === '.cal-toolbar__label');
  assert(label.length && label.every((r) => !/11\.75rem|15rem/.test(r.body)), 'keine feste Labelbreite mehr, die die Pfeile vom Zeitraum trennt');
  const role = desktopRules(typographyCssV).find((r) => r.selector.includes('.page-toolbar--period-as-title') && r.selector.includes('.page-toolbar__period-title'));
  assert(/font-size:\s*var\(--type-toolbar-title\)/.test(role?.body ?? '') && /font-weight:\s*var\(--font-weight-bold\)/.test(role?.body ?? ''),
    'der Zeitraum ist die groesste Schrift des Kopfs: die Titelrolle (22px fett)');
  const year = desktopRules(typographyCssV).find((r) => r.selector.includes('.page-toolbar__period-year'));
  assert(/color:\s*var\(--color-text-secondary\)/.test(year?.body ?? ''), 'das Jahr steht in der Sekundaerfarbe');
});

test('#1797: das Jahr eines Zeitraum-Titels ist ein eigenes Wort, und nur dann', () => {
  const { periodTitleParts } = calendarHelpers;
  assert(JSON.stringify(periodTitleParts('Oktober 2026', '2026')) === JSON.stringify({ before: 'Oktober ', year: '2026', after: '' }), `${JSON.stringify(periodTitleParts('Oktober 2026', '2026'))}`);
  assert(JSON.stringify(periodTitleParts('KW 42 · Oktober 2026', '2026')) === JSON.stringify({ before: 'KW 42 · Oktober ', year: '2026', after: '' }), `${JSON.stringify(periodTitleParts('KW 42 · Oktober 2026', '2026'))}`);
  assert(JSON.stringify(periodTitleParts('2026년 10월', '2026')) === JSON.stringify({ before: '', year: '2026년', after: ' 10월' }), `${JSON.stringify(periodTitleParts('2026년 10월', '2026'))}`);
  assert(JSON.stringify(periodTitleParts('2026年10月', '2026')) === JSON.stringify({ before: '', year: '2026年', after: '10月' }), `${JSON.stringify(periodTitleParts('2026年10月', '2026'))}`);
  assert(periodTitleParts('Mittwoch, 21.10.2026', '2026') === null, 'in einem Datum bleibt das Jahr Teil des Datums');
  assert(periodTitleParts('07.10. - 06.11.2026', '2026') === null);
});

/* DIE UEBERLAPPUNG IST EIN STATUS-ZEICHEN IN DER TITELZEILE (#1462). Sie stand
 * im Aktions-Slot und baute mobil eine eigene Kopfzeile. Jetzt traegt sie der
 * Status-Slot der Shell direkt hinter dem Zeitraum: unter 1024px ein
 * Icon-Knopf, dessen Name der volle Satz ist, ab 1024px mit kurzem Text. */
test('#1462: die Ueberlappungswarnung steht im Status-Slot der Titelzeile, nicht im Aktions-Slot', () => {
  const { scheduleStatusHtml, toolbarHtml } = calendarHelpers;
  assert(scheduleStatusHtml([]) === '', 'ohne Ueberlappung kein Slot, also keine Breite');
  const status = scheduleStatusHtml([/** @type {CalendarScheduleWarning} */ (/** @type {unknown} */ ({ date_key: '2026-10-21', user_id: 1 }))]);
  const html = toolbarHtml({ statusHtml: status });
  const at = (needle) => html.indexOf(needle);
  const slot = at('class="page-toolbar__status"');
  assert(slot > at('class="page-toolbar__center') && slot < at('class="page-toolbar__actions"'), 'der Slot folgt dem Zeitraum in der Titelzeile');
  assert(!html.slice(at('class="page-toolbar__actions"'), at('class="page-toolbar__bar')).includes('overlap'), 'die Warnung steht nicht mehr im Aktions-Slot');
  const btn = /<button[^>]*id="cal-overlap"[^>]*>/.exec(status)?.[0] ?? '';
  assert(/aria-label="schedule\.overlapWarning\{/.test(btn), `der Name ist der volle Satz (${btn})`);
  assert(/aria-haspopup="dialog"/.test(btn), 'ein Tipp oeffnet den vollen Satz als Blatt oder Popover');
  assert(/class="page-toolbar__status-text">schedule\.overlapWarningShort</.test(status), 'am Desktop bleibt der kurze Text');
  const page = toolbarPage('', { statusHtml: status });
  const box = elementOf(page, '.page-toolbar__status');
  const text = elementOf(box, '.page-toolbar__status-text');
  for (const env of [WIDE, atWidth(WIDE, 1023), atWidth(WIDE, 800), NARROW]) {
    same(styleOf(box, 'flex-shrink', env), '0', 'die Shell kennt den Slot');
    same(styleOf(text, 'display', env) === 'none', env.viewport < 1024, `unter 1024px nur das Zeichen (${env.viewport}px)`);
    assert(styleOf(box, 'flex-basis', env) !== '100%' && Number(styleOf(box, 'order', env) ?? 0) <= 0, `der Slot oeffnet keine eigene Zeile (${env.viewport}px)`);
    same(styleOf(elementOf(page, '.page-toolbar__actions'), 'display', env) === 'none', env.viewport < 1024,
      `unter 1024px steht der Aktions-Slot nie als Zeile da - auch nicht mit einer Warnung (${env.viewport}px)`);
  }
  const tablet = atWidth(WIDE, 800);
  const lead = (/** @type {string} */ statusHtml) => styleOf(elementOf(toolbarPage('', { statusHtml }), '.page-toolbar__title'), 'flex-basis', tablet);
  assert(px(lead(status), { percent: 800 }) < px(lead(''), { percent: 800 }), `am Tablet rechnet die Titelbasis das Zeichen ab, die Zeile bricht nicht um: ${lead(status)} gegen ${lead('')}`);
});

/* DER STATUS GIBT SEIN WORT AB, BEVOR DIE TITELZEILE BRICHT (Sonde 19, #1462).
 * Am Desktop steht die Ueberlappung mit kurzem Text. Passt die eine Zeile nur
 * ohne ihn - oder bricht ohne ihn sogar die Titelzeile -, steht nur das
 * Zeichen (Name: der volle Satz). Gemessen gegen den Text, nicht gegen die
 * gerade gezeigte Form, damit die Entscheidung nicht pendelt. */
test('#1462: am Desktop wird der Status zum Zeichen, wenn die Zeile sonst nicht passt', () => {
  const box = (width, extra = {}) => ({ getBoundingClientRect: () => ({ width }), classList: { contains: () => false }, ...extra });
  const make = (inner) => {
    const classes = new Set();
    // Wie im Browser: in der Zeichen-Form misst der Status 40 statt 200px.
    const status = { getBoundingClientRect: () => ({ width: classes.has('page-toolbar--status-icon') ? 40 : 200 }), classList: { contains: () => false } };
    const kids = [box(36), box(120), box(340), box(160), status];
    const barEl = { classList: { contains: (c) => c === 'page-toolbar__bar' }, getBoundingClientRect: () => ({ width: 600 }) };
    return {
      isConnected: true,
      clientWidth: inner + 64,
      children: [...kids, barEl],
      classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), remove: (...c) => c.forEach((x) => classes.delete(x)), contains: (c) => classes.has(c) },
      querySelector: (sel) => ({ '.cal-toolbar__views': { scrollWidth: 280 }, '#cal-filters': box(40), '.page-toolbar__status-btn': status }[sel] ?? null),
      classes,
    };
  };
  const prevWindow = globalThis.window;
  const prevGcs = globalThis.getComputedStyle;
  try {
    globalThis.window = { matchMedia: () => /** @type {MediaQueryList} */ (/** @type {unknown} */ (({ matches: true }))) };
    globalThis.getComputedStyle = () => /** @type {CSSStyleDeclaration} */ (/** @type {unknown} */ (({ paddingInlineStart: '32', paddingInlineEnd: '32', columnGap: '8', display: 'flex' })));
    // Titelzeile 856 + 5 Luecken = 896; kompakte Bar 280 + 8 + 8 + 40 + 44 = 380.
    const text = make(1276);
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (text)));
    assert(text.classes.has('cal-toolbar--compact') && !text.classes.has('page-toolbar--status-icon'), 'passt mit Text: der Text bleibt');
    // Ohne Text (Zeichen 40 statt 200): 736 + 380 = 1116.
    const icon = make(1200);
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (icon)));
    assert(icon.classes.has('cal-toolbar--one-row') && icon.classes.has('page-toolbar--status-icon'), 'eine Zeile nur ohne Text: das Zeichen');
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (icon)));
    assert(icon.classes.has('page-toolbar--status-icon'), 'die Entscheidung pendelt nicht');
    const tight = make(800);
    calendarHelpers.syncToolbarFit(/** @type {HTMLElement} */ (/** @type {unknown} */ (tight)));
    assert(!tight.classes.has('cal-toolbar--one-row') && tight.classes.has('page-toolbar--status-icon'), 'bricht sonst die Titelzeile, steht nur das Zeichen');
  } finally {
    globalThis.window = prevWindow;
    globalThis.getComputedStyle = prevGcs;
  }
  const status = calendarHelpers.scheduleStatusHtml([/** @type {CalendarScheduleWarning} */ (/** @type {unknown} */ ({ date_key: '2026-10-21', user_id: 1 }))]);
  const shown = (/** @type {string} */ classes) => styleOf(elementOf(toolbarPage(classes, { statusHtml: status }), '.page-toolbar__status-text'), 'display') !== 'none';
  assert(shown('') && !shown('page-toolbar--status-icon'), 'die Shell kennt die Zeichen-Form am Desktop');
});

// R24, Critique G1 P1-1: Woche und Tag begannen um 07:00, auch wenn eine
// Fruehschicht um 06:00 beginnt - ihr Titel stand ueber dem Bild. Der Morgen
// kommt jetzt aus dem fruehesten Block im Raster (wie im Schichtplan, R22 D6),
// und der Schichttitel klebt an der sichtbaren Oberkante seines Blocks.
await test('R24 G1 P1-1: Woche/Tag beginnen mit dem fruehesten Block, nicht fest um 07:00', () => {
  const HOUR = 56;
  const prevDate = globalThis.Date;
  // 09:18 Haushaltszeit: ohne Block steht das Raster um 07:00.
  class Fixed extends prevDate { constructor(...a) { if (a.length) super(...a); else super('2026-10-28T09:18:00'); } static now() { return new prevDate('2026-10-28T09:18:00').getTime(); } }
  globalThis.Date = Fixed;
  try {
    const block = (hour) => ({ getBoundingClientRect: () => ({ top: 100 + hour * HOUR }) });
    const grid = (hours) => ({
      getBoundingClientRect: () => ({ top: 100, height: 24 * HOUR }),
      querySelectorAll: (sel) => { assert(/\.week-event/.test(sel) && /\.day-event/.test(sel), `misst ${sel}`); return hours.map(block); },
    });
    const port = () => ({ scrollTop: 0, scrollHeight: 24 * HOUR + 60, clientHeight: 800 });
    const run = (hours) => { const p = port(); calendarHelpers.scrollToHour(/** @type {HTMLElement} */ (/** @type {unknown} */ (p)), /** @type {HTMLElement} */ (/** @type {unknown} */ (grid(hours)))); return p.scrollTop / HOUR; };
    assert(run([]) === 7, `ohne Block 07:00, bekommen ${run([])}`);
    assert(run([6, 10]) === 6, `Fruehschicht 06:00 -> 06:00, bekommen ${run([6, 10])}`);
    assert(run([5.5]) === 5, `Block 05:30 -> 05:00, bekommen ${run([5.5])}`);
    assert(run([0, 8]) === 7, `was um 00:00 beginnt (Fortsetzung von gestern), zaehlt nicht: ${run([0, 8])}`);
    assert(run([9]) === 7, `ein spaeter Block verschiebt den Morgen nie nach hinten: ${run([9])}`);
  } finally {
    globalThis.Date = prevDate;
  }
  for (const page of [weekPage(), dayPage()]) {
    const title = elementOf(page, '.schedule-time-block__title');
    same(`${styleOf(title, 'position')} ${styleOf(title, 'top')}`, 'sticky 0', 'der Schichttitel klebt nicht an der sichtbaren Oberkante seines Blocks');
  }
});

/* R24 S13 (Uebergabe S1): der Titel eines Wochenblocks klebt an der sichtbaren
 * Oberkante (R9), die Zeitzeile darunter scrollt weiter - ohne eigene Flaeche
 * lief sie DURCH den Titel: "Ausflug ins Naturkundemu-/seum" lag gescrollt
 * ueber "08:30 - 15:00" (1440, Woche, gesehen). Der Titel traegt die Flaeche
 * seines Blocks (`inherit`, auch im Hover), die Zeitzeile gleitet darunter -
 * wie in Apple Kalender. */
test('R24 S13: der klebende Wochentitel deckt die Zeitzeile, die unter ihm durchlaeuft', () => {
  const rule = [...eachRule(calendarCss)].find((r) => !r.at.length && r.selector.trim() === '.week-event__title');
  assert(rule, 'Regel fehlt');
  assert(/position:\s*sticky/.test(/** @type {NonNullable<typeof rule>} */ (rule).body), 'der Titel klebt nicht');
  assert(/background:\s*inherit/.test(/** @type {NonNullable<typeof rule>} */ (rule).body), 'ohne Flaeche laeuft die Zeitzeile durch den Titel');
});

// --------------------------------------------------------
// Issue #1561: Person marks on the month chip (one segment per assigned person)
// --------------------------------------------------------
test('issue #1561: month chips and bands render one person-mark segment per assigned person', () => {
  const single = /** @type {CalendarEvent} */ (/** @type {unknown} */ ({
    id: 101,
    title: 'Soccer',
    start_datetime: '2026-10-14T16:00:00',
    end_datetime: '2026-10-14T17:00:00',
    all_day: 0,
    color: '#F59E0B',
    assigned_to: 2,
    assigned_users: [{ id: 2, display_name: 'Anna', color: '#059669' }],
  }));
  const multi = /** @type {CalendarEvent} */ (/** @type {unknown} */ ({
    id: 102,
    title: 'Trip',
    start_datetime: '2026-10-14T18:00:00',
    end_datetime: '2026-10-14T19:00:00',
    all_day: 0,
    color: '#F59E0B',
    assigned_to: 3,
    assigned_users: [
      { id: 2, display_name: 'Anna', color: '#059669' },
      { id: 3, display_name: 'Ben', color: '#3B82F6' },
      { id: 4, display_name: 'Cara', color: '#EC4899' },
    ],
  }));
  const unassigned = /** @type {CalendarEvent} */ (/** @type {unknown} */ ({
    id: 103,
    title: 'Holiday prep',
    start_datetime: '2026-10-14T10:00:00',
    end_datetime: '2026-10-14T11:00:00',
    all_day: 0,
    assigned_users: [],
  }));
  const bandEv = bandEvent(104, '2026-10-13', '2026-10-15', {
    title: 'Family trip',
    color: '#F59E0B',
    assigned_to: 3,
    assigned_users: [
      { id: 2, display_name: 'Anna', color: '#059669' },
      { id: 3, display_name: 'Ben', color: '#3B82F6' },
    ],
  });

  const markColors = (/** @type {string} */ html) => [...html.matchAll(/class="cal-person-marks__seg" style="--mark-color:([^"]*)"/g)].map((m) => m[1]);
  const chipHtmlOf = (/** @type {string} */ cellHtml, /** @type {number} */ id) => {
    const match = new RegExp(`<div class="month-day__event"[^>]*data-id="${id}"[\\s\\S]*?</div>`).exec(cellHtml);
    return match ? match[0] : '';
  };

  withMonthState({ events: [single, multi, unassigned] }, () => {
    const desktop = calendarHelpers.renderMonthDay('2026-10-14', true, { split: false });
    const phone = calendarHelpers.renderMonthDay('2026-10-14', true, { split: true });

    for (const [label, html] of [['desktop', desktop], ['phone', phone]]) {
      const singleChip = chipHtmlOf(html, 101);
      assert(singleChip.includes('class="cal-person-marks" aria-hidden="true"'), `${label}: single assignee shows marks`);
      assert(JSON.stringify(markColors(singleChip)) === JSON.stringify(['#059669']), `${label}: single assignee uses member color`);
      assert(/title="[^"]*Anna/.test(singleChip), `${label}: single assignee name stays in title`);
      assert(/<span>Soccer<\/span><\/div>$/.test(singleChip.trim()), `${label}: title span remains last child`);

      const multiChip = chipHtmlOf(html, 102);
      assert(JSON.stringify(markColors(multiChip)) === JSON.stringify(['#3B82F6', '#059669', '#EC4899']), `${label}: multi-assignee marks put primary first`);
      assert(/title="[^"]*Anna, Ben, Cara/.test(multiChip), `${label}: all assignee names stay in title`);
      assert(/<span>Trip<\/span><\/div>$/.test(multiChip.trim()), `${label}: multi-assignee title span remains last child`);

      const noneChip = chipHtmlOf(html, 103);
      assert(noneChip && !noneChip.includes('cal-person-marks'), `${label}: unassigned event renders no marks`);
    }
  });

  const band = segmentsFor([bandEv], bandDays('2026-10-12')).bands[0];
  const bandHtml = calendarHelpers.monthBandsHtml({ bands: [band] });
  assert(bandHtml.includes('class="cal-person-marks" aria-hidden="true"'), 'multi-day month band shows marks');
  assert(JSON.stringify(markColors(bandHtml)) === JSON.stringify(['#3B82F6', '#059669']), 'multi-day month band puts primary assignee first');
  assert(/title="[^"]*Anna, Ben/.test(bandHtml), 'multi-day month band keeps assignee names in title');
});

test('issue #1561: person-mark colors are sanitized strictly as #RRGGBB', () => {
  const dirty = /** @type {CalendarEvent} */ (/** @type {unknown} */ ({
    id: 201,
    title: 'Untrusted',
    start_datetime: '2026-10-14T12:00:00',
    end_datetime: '2026-10-14T13:00:00',
    all_day: 0,
    color: '#F59E0B',
    assigned_users: [
      { id: 1, display_name: 'One', color: 'red;position:fixed' },
      { id: 2, display_name: 'Two', color: '#fff' },
      { id: 3, display_name: 'Three', color: '" onclick="alert(1)' },
      { id: 4, display_name: 'Four', color: null },
      { id: 5, display_name: 'Five', color: '#0891B2' },
    ],
  }));

  withMonthState({ events: [dirty] }, () => {
    const html = calendarHelpers.renderMonthDay('2026-10-14', true);
    const colors = [...html.matchAll(/class="cal-person-marks__seg" style="--mark-color:([^"]*)"/g)].map((m) => m[1]);
    assert(JSON.stringify(colors) === JSON.stringify(['#8E8E93', '#8E8E93', '#8E8E93', '#8E8E93', '#0891B2']),
      `unsafe or missing colors fall back to #8E8E93, got ${JSON.stringify(colors)}`);
    const marks = /<span class="cal-person-marks"[\s\S]*?<\/span><\/span>/.exec(html)?.[0] ?? '';
    assert(marks && !marks.includes('position:fixed') && !marks.includes('onclick='), 'no style or attribute injection in person marks');
  });
});

test('issue #1561: person-mark CSS costs 0px height, keeps theme contrast, and stays visible in phone titles mode', () => {
  const page = monthPage(false);
  const chip = elementOf(page, '.month-day__event[data-id="71"]');
  const marks = elementOf(chip, '.cal-person-marks');
  same(styleOf(chip, 'position'), 'relative', '.month-day__event must establish containing block for marks');
  same(styleOf(marks, 'position'), 'absolute', 'marks must be out of flow so cell height and +N stay unchanged');
  same(`${styleOf(marks, 'inset-inline')} ${styleOf(marks, 'inset-block-end')}`, '0 0', 'marks must pin to logical bottom edge');
  same(px(styleOf(marks, 'height')), 2, 'marks must be 2px tall');
  same(`${styleOf(marks, 'display')} ${px(styleOf(marks, 'gap'))}`, 'flex 1', 'marks must use flex segments with 1px gap');
  const surface = meant(marks, 'var(--color-surface-work)');
  same(styleOf(marks, 'background-color'), surface, 'marks backing must use theme surface token');
  same(styleOf(marks, 'box-shadow'), meant(marks, `0 calc(-1 * var(--space-px)) 0 0 ${surface}`), 'marks must keep a 1px theme-aware top separator against chip tint');
  same(styleOf(marks, 'pointer-events'), 'none', 'marks must not intercept chip clicks');

  const seg = elementOf(marks, '.cal-person-marks__seg');
  same(['flex-grow', 'flex-basis', 'min-width'].map((prop) => Number.parseFloat(String(styleOf(seg, prop)))).join(' '), '1 0 0', 'segments must share width equally');
  same(styleOf(seg, 'background-color'), '#0891b2', 'segment must paint the person\'s color');

  // The phone's title rows are 15px high: with even padding the edge covered the descenders.
  const titled = elementOf(monthPage(true, { monthTitles: true }), '.month-day__event[data-id="71"]');
  assert(styleOf(elementOf(titled, '.cal-person-marks'), 'display', NARROW) !== 'none', 'phone titles mode must keep person marks visible');
  same(`${px(styleOf(titled, 'padding-block-start', NARROW))} ${px(styleOf(titled, 'padding-block-end', NARROW))}`, '0 2', 'phone titles mode must lift the title off the marks');
});

// --------------------------------------------------------
// Kalenderwochen im Monatsraster (#2878)
// --------------------------------------------------------

/** Die KW-Zellen des gezeichneten Monats, Zeile fuer Zeile. */
function monthWeekNumbers(/** @type {Record<string, unknown>} */ extra, { phone = false } = {}) {
  /** @type {number[]} */
  let found = [];
  let html = '';
  withMonthState(extra, () => {
    globalThis.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({ matchMedia: () => ({ matches: phone }) }));
    const container = fakeContainer();
    try {
      calendarHelpers.renderMonthView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    } catch (err) {
      // Der Telefon-Monat verdrahtet danach seine Tagesliste, die ein echtes
      // Dokument braucht; das Markup steht da schon.
      if (!phone) throw err;
    }
    html = container.html;
    found = [...html.matchAll(/class="month-weeknum" role="rowheader"[^>]*><span aria-hidden="true">(\d+)<\/span>/g)]
      .map((m) => Number(m[1]));
  });
  return { numbers: found, html };
}

test('#2878: jede Monatszeile beginnt mit ihrer ISO-Kalenderwoche, auch ueber den Jahreswechsel', () => {
  const december = monthWeekNumbers({ cursor: '2026-12-15' });
  assert(december.numbers.join() === '49,50,51,52,53', `Dezember 2026: ${december.numbers.join()}`);
  const january = monthWeekNumbers({ cursor: '2027-01-15' });
  assert(january.numbers.join() === '53,1,2,3,4', `Januar 2027: ${january.numbers.join()}`);
  // Zeilenkopf vor den sieben Tagen, mit Namen; die Spalte hat einen Kopf.
  assert((december.html.match(/role="row">\s*<div class="month-weeknum" role="rowheader"/g) ?? []).length === 5,
    'die Woche steht nicht am Anfang ihrer Zeile');
  assert((december.html.match(/role="columnheader"/g) ?? []).length === 8, 'die Spalte braucht einen Spaltenkopf');
  assert(/class="month-view month-view--weeknums[ "]/.test(december.html), 'das Raster reserviert die Spalte nicht');
});

test('#2878: Wochenstart Sonntag/Samstag nimmt die ISO-Woche des Donnerstags der Zeile', () => {
  for (const weekStart of [0, 6]) {
    const { numbers } = monthWeekNumbers({ cursor: '2027-01-15', weekStart });
    // Sonntag-Start: 27.12.-02.01. traegt Do 31.12. (KW 53). Samstag-Start:
    // 26.12.-01.01. ebenso.
    assert(numbers.slice(0, 3).join() === '53,1,2', `Wochenstart ${weekStart}: ${numbers.join()}`);
  }
});

test('#2878: die Wochenansicht nennt fuer jeden Tag die Nummer seiner Monatszeile', () => {
  for (const weekStart of [1, 0, 6]) {
    const { numbers } = monthWeekNumbers({ cursor: '2027-01-15', weekStart });
    const from = calendarHelpers.monthGridSpan('2027-01-15', weekStart).from;
    for (let i = 0; i < numbers.length * 7; i++) {
      const d = new Date(`${from}T00:00:00`);
      d.setDate(d.getDate() + i);
      const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
      assert(calendarHelpers.getRowWeekNumber(day, weekStart) === numbers[Math.floor(i / 7)],
        `Wochenstart ${weekStart}, ${day}`);
    }
  }
  assert(/week: getRowWeekNumber\(state\.cursor!\)/.test(calendarSource()),
    'der Titel der Wochenansicht rechnet nicht ueber die Zeilenregel');
});

test('#2878: der Telefon-Monat hat keine KW-Spalte', () => {
  const { numbers, html } = monthWeekNumbers({ cursor: '2026-12-15' }, { phone: true });
  assert(numbers.length === 0 && !/month-weeknum|month-view--weeknums/.test(html), 'am Telefon gehoert die Breite den Tagen');
});

test('#2878: die KW-Zelle verschiebt weder Baender noch deren Zaehlung', () => {
  // fitMonthDayCells ordnet Baender nach der TAGESSPALTE zu: mit einem
  // Zeilenkopf davor ist die Kindposition um eins daneben.
  /** @returns {any} */
  const node = (/** @type {Record<string, unknown>} */ extra = {}) => ({
    hidden: false, textContent: '', dataset: {},
    classList: { toggle() {}, remove() {}, add() {} },
    style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }),
    ...extra,
  });
  const bar = node({ dataset: { lane: '0', first: '0', last: '0' } });
  /** @type {any[]} */
  const mores = [];
  const cells = Array.from({ length: 7 }, (_, i) => {
    const more = node();
    mores.push(more);
    return node({ dataset: { total: i === 0 ? '1' : '0' }, querySelector: (/** @type {string} */ sel) => (sel === '.month-day__more' ? more : null) });
  });
  const row = node({
    children: [node(), ...cells],
    querySelectorAll: (/** @type {string} */ sel) => (sel === '.month-bands .cal-band' ? [bar] : sel === ':scope > .month-day' ? cells : []),
  });
  for (const cell of cells) cell.parentElement = row;
  const grid = node({
    closest: () => null,
    querySelectorAll: (/** @type {string} */ sel) => (sel === '.month-grid__row--bands' ? [row] : cells),
  });
  const previous = globalThis.getComputedStyle;
  globalThis.getComputedStyle = /** @type {typeof getComputedStyle} */ (/** @type {unknown} */ (() => ({ paddingBottom: '0', getPropertyValue: () => '' })));
  try {
    calendarHelpers.fitMonthDayCells(/** @type {HTMLElement} */ (/** @type {unknown} */ (grid)));
  } finally {
    globalThis.getComputedStyle = previous;
  }
  assert(mores[0].hidden === true && mores[0].textContent === '',
    `das sichtbare Band des ersten Tages zaehlt als „+N": ${mores[0].textContent}`);
});

test('#2878: CSS - die Bandschicht beginnt hinter der KW-Spalte, der letzte Tag bleibt randlos', () => {
  const page = monthPage(false);
  const week = elementOf(page, '.month-grid__row--bands');
  const column = px(String(styleOf(week, 'grid-template-columns')).split(' ')[0]);
  assert(column > 0, 'die KW-Spalte hat eine Breite');
  same(px(styleOf(elementOf(week, '.month-bands'), 'inset-inline-start')), column + px(styleOf(week, 'gap')), 'die Baender liegen ueber der KW-Spalte');
  const edges = (/** @type {any} */ row, /** @type {any} */ env) => select(row, '.month-day').map((day) => styleOf(day, 'border-inline-end-style', env)).join(' ');
  same(edges(week, WIDE), 'solid solid solid solid solid solid none', 'nur der letzte Tag ist randlos');
  // Ohne KW-Spalte (Telefon) ist er das siebte Kind statt des achten.
  same(edges(elementOf(monthPage(true), '.month-grid__row'), NARROW), 'solid solid solid solid solid solid none', 'nur der letzte Tag ist randlos, auch am Telefon');
});

test('#3786: holiday labels stay unchanged for a single region and show the region code when multiple are configured', async () => {
  const { holidayLabelHtml, holidayTitleText } = await import('../public/pages/calendar/day-items.ts');
  const single = { id: 1, type: /** @type {const} */ ('public'), start_date: '2026-12-25', end_date: '2026-12-25', name: 'Christmas', color: '#FF3B30' };
  const multi = { ...single, regions: ['DE-NW'], color: '#0066CC' };
  const xss = { ...single, name: '<img src=x>', regions: ['<b>AT</b>'] };
  const shared = { ...single, regions: ['DE-BY', 'DE-NW'] };
  assert(holidayLabelHtml(shared) === '<span>Christmas (DE-BY, DE-NW)</span>', 'several regions follow the name');
  assert(holidayTitleText(single) === 'Christmas', 'single title unchanged');
  assert(holidayLabelHtml(single) === '<span>Christmas</span>', 'single markup unchanged');
  assert(holidayTitleText(multi) === 'Christmas (DE-NW)', 'multi title names region');
  assert(holidayLabelHtml(multi) === '<span class="cal-holiday__region">DE-NW</span><span>Christmas</span>', 'multi markup puts code before name');
  assert(!holidayLabelHtml(xss).includes('<img') && !holidayLabelHtml(xss).includes('<b>'), 'escapes name and region');
});

// --------------------------------------------------------
// Ergebnis
// --------------------------------------------------------
const { failed } = await finish();
if (failed > 0) process.exit(1);

