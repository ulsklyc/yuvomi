/**
 * Test: Einen Termin duplizieren (#1632)
 * Zweck: "Duplizieren" in der Termin-Leseansicht oeffnet das Formular im
 *        Anlegemodus, vorbefuellt. Gemessen AM AUFRUFER: `openEventDetail`
 *        bietet die Aktion an, ihr Klick baut das Formular, und geprueft wird,
 *        was darin steht - und was nicht (Wiederholung, Stichtag, Anhang,
 *        fremde Kennungen). Nichts wird dabei geschrieben.
 * Ausfuehren: npm run test:calendar-sync-target-hint
 */
// remind_at ist naive UTC, die Termine sind Wanduhrzeit: beides in einer Zone.
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';

/** Die Haken des Loaders haengen an globalThis. */
const hooks = /** @type {any} */ (globalThis);
globalThis.window = globalThis.window ?? {};
globalThis.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {unknown} */ ({ showToast: () => {} }));

const { __test: calendar } = await import('../public/pages/calendar/index.ts');
const { openEventDetail } = await import('../public/pages/calendar/detail.ts');
const { mayChangeEvent } = await import('../public/pages/calendar/constants.ts');
const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const { copiedSyncTarget } = await import('../public/shared/sync-target.ts');
const { litDocument } = await import('./lit-document.mjs');
const { fmtLocation: realFmtLocation } = await import('../public/utils/html.ts');

// Der Kalender-Chip der Leseansicht wird als Knoten gebaut; der Kommentar-Thread
// (#3799) zeichnet mit lit-html in das Dokument von lit-html.
globalThis.document = globalThis.document ?? /** @type {any} */ ({
  createElement: () => ({ style: { setProperty() {} }, dataset: {}, append() {}, appendChild() {}, setAttribute() {} }),
  createTextNode: (/** @type {string} */ text) => text,
  createDocumentFragment: () => litDocument.createDocumentFragment(),
  importNode: (/** @type {any} */ node, /** @type {boolean} */ deep) => litDocument.importNode(node, deep),
});

// Der Loader stubt utils/html.ts; hier gilt die eine Regel, auf die es ankommt.
hooks.__fmtLocation = (/** @type {string} */ raw) => String(raw).replace(/\n+/g, ', ');

const ME = 1;
const MEMBERS = [{ id: 1, display_name: 'Ana' }, { id: 2, display_name: 'Ben' }];

/** Ein Vorkommen einer woechentlichen Serie, das Ben angelegt hat. */
const OCCURRENCE = {
  id: 7, title: 'Training', description: 'Bring shoes', location: 'Hall 1\nMain Street 2',
  start_datetime: '2026-10-09T18:00', end_datetime: '2026-10-09T19:30', all_day: 0,
  color: null, icon: 'calendar', visibility: 'assignees', countdown: 1, created_by: 2,
  recurrence_rule: 'FREQ=WEEKLY', is_recurring_instance: 1, external_source: 'local',
  external_calendar_id: 'ext-123', local_calendar_id: 3,
  attachment_name: 'plan.pdf', attachment_document_id: 5,
  reminder_anchor_start: '2026-10-02T18:00', reminder_owner_id: 7,
  assigned_users: [{ id: 1 }, { id: 2 }, { id: 99 }],
};

// 1 Tag und 90 Minuten vor dem Serienbeginn, dazu eine NACH dem Beginn
// (naive UTC wie aus /reminders/all; die Haushaltszone der Suite ist UTC).
const REMINDERS = [
  { remind_at: '2026-10-01T18:00:00' },
  { remind_at: '2026-10-02T16:30:00' },
  { remind_at: '2026-10-02T19:00:00' },
];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * @param {any} event
 * @param {{ modules?: Record<string, string>, capabilities?: Record<string, string>, reminders?: any[] }} [options]
 */
async function detailOf(event, { modules = {}, capabilities = {}, reminders = [] } = {}) {
  setPermissions({ admin: false, modules, widgets: {}, capabilities });
  calendar.state.currentUserId = ME;
  calendar.state.users = MEMBERS;
  calendar.state.localCalendars = /** @type {any} */ ([{ id: 3, name: 'Home' }, { id: 4, name: 'Club' }]);
  calendar.state.defaultReminders = [15];
  calendar.state.defaultAssignMe = true;
  /** @type {string[]} */
  const writes = [];
  hooks.__apiStub = {
    get: async (/** @type {string} */ path) => (path.startsWith('/reminders/all') ? { data: reminders } : { data: [] }),
    post: async (/** @type {string} */ path) => { writes.push(path); return { data: {} }; },
    put: async (/** @type {string} */ path) => { writes.push(path); return { data: {} }; },
  };
  /** @type {any} */
  let view = null;
  hooks.__openDetailView = (/** @type {any} */ options) => { view = options; };
  await openEventDetail(event);
  delete hooks.__openDetailView;
  return { view, writes, action: view.actions.find((/** @type {any} */ a) => a.id === 'detail-duplicate') };
}

/**
 * Klickt "Duplizieren" und liefert, womit das Formular aufging.
 * @param {any} event
 * @param {Parameters<typeof detailOf>[1]} [options]
 * @returns {Promise<{ title: string, content: string }>}
 */
async function duplicate(event, options = undefined) {
  const { action, writes } = await detailOf(event, options);
  assert.ok(action, 'die Leseansicht bietet "Duplizieren" an');
  /** @type {any} */
  let modal = null;
  let closed = false;
  hooks.__openModal = (/** @type {any} */ opts) => { modal = opts; };
  await action.onClick({ close: async () => { closed = true; } });
  await settle();
  delete hooks.__openModal;
  delete hooks.__apiStub;
  clearPermissions();
  assert.ok(closed, 'die Leseansicht geht zu');
  assert.ok(modal, 'das Formular geht auf');
  assert.deepEqual(writes, [], 'vor "Speichern" wird nichts angelegt');
  return modal;
}

const fieldValue = (/** @type {string} */ html, /** @type {string} */ id) => new RegExp(`id="${id}"[^>]*?value="([^"]*)"`).exec(html)?.[1];
const reminderRows = (/** @type {string} */ html) => [...html.matchAll(/<div class="reminder-row" data-reminder-row[\s\S]*?(?=<div class="reminder-row" data-reminder-row|<button type="button" class="btn btn--secondary btn--sm")/g)]
  .map(([row]) => ({
    offset: /<option value="(\w+)" selected/.exec(row)?.[1],
    amount: /js-reminder-custom-amount"[^>]*value="(\d+)"/.exec(row)?.[1],
    unit: /<option value="(minutes|hours|days|weeks)" selected/.exec(row)?.[1],
  }));

test('das Formular ist ein neuer Termin mit den Werten des Vorkommens', async () => {
  const modal = await duplicate(OCCURRENCE, { reminders: REMINDERS });
  const html = modal.content;
  assert.equal(modal.title, 'calendar.newEvent');
  assert.equal(fieldValue(html, 'modal-title'), 'Training');
  assert.match(html, />Bring shoes<\/textarea>/);
  assert.equal(fieldValue(html, 'modal-location'), 'Hall 1, Main Street 2', 'mehrzeiliger Ort klebt nicht zusammen');
  assert.equal(fieldValue(html, 'modal-start-date'), '2026-10-09', 'Beginn des Vorkommens, nicht der Serie');
  assert.equal(fieldValue(html, 'modal-start-time'), '18:00');
  assert.equal(fieldValue(html, 'modal-end-date'), '2026-10-09');
  assert.equal(fieldValue(html, 'modal-end-time'), '19:30');
  assert.match(html, /<option value="assignees" selected/);
});

test('a yearly day: the form starts from the title without the years of this one day (#3789)', async () => {
  const { localizeBirthdayEvent } = await import('../public/utils/birthday-event.ts');
  const shown = localizeBirthdayEvent({ ...OCCURRENCE, all_day: 1, start_datetime: '2026-10-09', end_datetime: null, birthday_name: 'Wedding', birthday_date: '2016-10-09', birthday_event_kind: 'anniversary' });
  assert.match(shown.title, /TitleYears/, 'on the day itself the count is shown');
  const edit = String(calendar.buildEventModalContent(/** @type {any} */ ({ mode: 'edit', event: shown })));
  for (const html of [edit, (await duplicate(shown)).content]) {
    const title = String(fieldValue(html, 'modal-title'));
    assert.match(title, /anniversaryCalendarEventTitle/);
    assert.doesNotMatch(title, /Years/, 'saving stores this title for every year');
  }
});

test('nicht kopiert: Wiederholung, Stichtag, Anhang, Loeschen', async () => {
  /** @type {string | null} */
  let rule = 'unset';
  hooks.__renderRRuleFields = (/** @type {string} */ _prefix, /** @type {string | null} */ value) => { rule = value; return ''; };
  const { content } = await duplicate(OCCURRENCE);
  delete hooks.__renderRRuleFields;
  assert.equal(rule, null, 'keine Regel');
  assert.doesNotMatch(content, /id="modal-countdown"[^>]*checked/);
  assert.doesNotMatch(content, /plan\.pdf/);
  assert.doesNotMatch(content, /id="modal-delete"/);
});

test('#4098: the copy of a marker is a marker, and the open part of the form shows it', async () => {
  let open = false;
  hooks.__advancedSection = (/** @type {string} */ inner, /** @type {{ open: boolean }} */ options) => { open = options.open; return inner; };
  const { content } = await duplicate({ ...OCCURRENCE, description: '', visibility: 'all', attachment_name: null, attachment_document_id: null, is_marker: 1 });
  delete hooks.__advancedSection;
  assert.match(content, /id="modal-marker"[^>]*checked/);
  assert.equal(open, true);
  assert.doesNotMatch((await duplicate(OCCURRENCE)).content, /id="modal-marker"[^>]*checked/);
});

test('eigene Erinnerungen reisen als Abstand zum Beginn mit; eine nach dem Beginn faellt weg', async () => {
  const { content } = await duplicate(OCCURRENCE, { reminders: REMINDERS });
  assert.deepEqual(reminderRows(content).map((r) => r.offset), ['1440', 'custom']);
  assert.deepEqual(reminderRows(content)[1], { offset: 'custom', amount: '90', unit: 'minutes' });
  assert.doesNotMatch(content, /data-reminder-stored-at/, 'kein Zeitpunkt des Originals');
});

test('ohne eigene Erinnerung bekommt die Kopie auch keine Standard-Erinnerung', async () => {
  const { content } = await duplicate(OCCURRENCE);
  assert.doesNotMatch(content, /id="modal-reminder-toggle"[^>]*checked/);
});

test('ganztaegig ueber mehrere Tage bleibt ganztaegig; ohne Ende endet er am Starttag', async () => {
  const base = { ...OCCURRENCE, recurrence_rule: null, is_recurring_instance: 0, reminder_anchor_start: null, all_day: 1 };
  const multi = (await duplicate({ ...base, start_datetime: '2026-10-09', end_datetime: '2026-10-11' })).content;
  assert.match(multi, /id="modal-allday"[^>]*checked/);
  assert.equal(fieldValue(multi, 'modal-allday-start'), '2026-10-09');
  assert.equal(fieldValue(multi, 'modal-allday-end'), '2026-10-11');
  const open = (await duplicate({ ...base, start_datetime: '2026-10-09', end_datetime: null })).content;
  assert.equal(fieldValue(open, 'modal-allday-end'), '2026-10-09');
});

test('Rechte: folgt dem Schreibrecht am Kalender, nicht dem Recht am Original', async () => {
  // Bens Termin ist fuer Ana gesperrt. Eine FEHLENDE Angabe gilt als erlaubt.
  const capabilities = { calendar_edit_others: 'none' };
  const foreign = { ...OCCURRENCE, assigned_users: [] };
  const writer = await detailOf(foreign, { modules: { calendar: 'write' }, capabilities });
  assert.equal(mayChangeEvent(/** @type {any} */ (foreign)), false, 'das Original ist gesperrt');
  // Zugewiesen gibt das Recht, nur im fremden Geburtstag genannt nicht (#2233) - wie am Server.
  const named = { ...foreign, assigned_to: ME, assigned_users: [{ id: ME }] };
  assert.equal(mayChangeEvent(/** @type {any} */ (named)), true);
  assert.equal(mayChangeEvent(/** @type {any} */ ({ ...named, named_in_birthday: true })), false);
  assert.ok(writer.action, 'wer schreiben darf, darf duplizieren');
  assert.equal(writer.action.more, true, 'seltene Handlung: wie bei Rezepten im Mehr-Menue');
  // Nur-lesen-Mitglied und Wandtablett (dessen Rechte stehen auf read).
  const reader = await detailOf(foreign, { modules: { calendar: 'read' }, capabilities });
  assert.equal(reader.action, undefined);
  clearPermissions();
  delete hooks.__apiStub;
});

// --------------------------------------------------------------------------
// Welcher Kalender vorausgewaehlt ist
// --------------------------------------------------------------------------

const TARGETS = {
  google: [{ id: 'club@g', summary: 'Club', calendarRefId: 11 }],
  caldav: [
    { accountId: 4, accountName: 'A', calendarUrl: 'https://dav/x/', calendarRefId: 12 },
    { accountId: 5, accountName: 'B', calendarUrl: 'https://dav/x/', calendarRefId: 12 },
  ],
  outlook: [{ accountId: 6, accountName: 'O', calendarId: 'AQ' }],
};

test('ein aus Google uebernommener Termin waehlt seinen Google-Kalender', () => {
  assert.equal(copiedSyncTarget(TARGETS, { external_source: 'google', source_calendar_ref_id: 11 }), 'google:club@g');
});

test('CalDAV: bei derselben URL in zwei Konten entscheidet das Konto des Termins, sonst "Nur lokal"', () => {
  const from = { external_source: 'caldav', source_calendar_ref_id: 12 };
  assert.equal(copiedSyncTarget(TARGETS, { ...from, caldav_account_id: 5 }), 'caldav:5|https://dav/x/');
  assert.equal(copiedSyncTarget(TARGETS, from), '');
});

test('die Zielfelder des Originals gelten, wenn das Ziel noch angeboten wird', () => {
  assert.equal(copiedSyncTarget(TARGETS, { target_google_calendar_id: 'club@g' }), 'google:club@g');
  assert.equal(copiedSyncTarget(TARGETS, { target_caldav_account_id: 4, target_caldav_calendar_url: 'https://dav/x/' }), 'caldav:4|https://dav/x/');
  assert.equal(copiedSyncTarget(TARGETS, { target_outlook_account_id: 6, target_outlook_calendar_id: 'AQ' }), 'outlook:6|AQ');
  assert.equal(copiedSyncTarget(TARGETS, { target_google_calendar_id: 'gone@g' }), '', 'weg heisst lokal, nicht zu einem anderen Anbieter');
});

test('nur ein geteiltes Abo folgt der Regel fuer neue Termine, eine nicht angebotene Quelle bleibt lokal', () => {
  assert.equal(copiedSyncTarget(TARGETS, { external_source: 'ics', subscription_shared: 1, source_calendar_ref_id: null }), null);
  // Die Quelle wird nicht (mehr) angeboten; ein altes Zielfeld nennt einen
  // anderen Kalender als den, in dem der Termin liegt.
  assert.equal(copiedSyncTarget(TARGETS, { external_source: 'google', source_calendar_ref_id: 99, target_google_calendar_id: 'club@g' }), '');
});

test('ein iCloud-Termin geht nur lokal auf, auch mit einem ruhenden Zielfeld', () => {
  assert.equal(copiedSyncTarget(TARGETS, { external_source: 'apple', source_calendar_ref_id: 50 }), '');
  assert.equal(copiedSyncTarget(TARGETS, { external_source: 'apple', source_calendar_ref_id: 50, target_google_calendar_id: 'club@g' }), '');
});

test('zugewiesen bleiben nur Haushaltsmitglieder', async () => {
  /** @type {number[] | undefined} */
  let chosen;
  hooks.__renderUserMultiSelect = (/** @type {unknown} */ _users, /** @type {number[]} */ ids) => { chosen = ids; return ''; };
  await duplicate(OCCURRENCE);
  delete hooks.__renderUserMultiSelect;
  assert.deepEqual(chosen, [1, 2], 'Person 99 gehoert nicht zum Haushalt, der Server lehnte sie ab');
});

test('nur lokal gespeichert und nicht geteiltes Abo: "Nur lokal"', () => {
  assert.equal(copiedSyncTarget(TARGETS, { external_source: 'local' }), '');
  assert.equal(copiedSyncTarget(TARGETS, { external_source: 'ics', subscription_shared: 0 }), '');
  assert.equal(copiedSyncTarget(TARGETS, { external_source: 'ics' }), '', 'ohne Angabe gilt das Abo als nicht geteilt');
});

test('ein Termin aus einem nicht geteilten Abo wird als "Nur ich" kopiert, sonst reist die Sichtbarkeit mit', async () => {
  const chosen = (/** @type {string} */ html) => /<option value="(\w+)"\s+selected[^>]*>common\.visibility/.exec(html)?.[1];
  const abo = { ...OCCURRENCE, external_source: 'ics', subscription_id: 9, visibility: 'all', recurrence_rule: null, is_recurring_instance: 0 };
  assert.equal(chosen((await duplicate({ ...abo, subscription_shared: 0 })).content), 'private', 'nur das Abo verbarg den Termin, und die Kopie hat keines');
  assert.equal(chosen((await duplicate(abo)).content), 'private', 'ohne Angabe die engere');
  assert.equal(chosen((await duplicate({ ...abo, subscription_shared: 1 })).content), 'all');
});

/** @param {() => Promise<unknown>} run */
async function withRealFormat(run) {
  const prev = hooks.__fmtLocation;
  assert.equal(realFmtLocation('a;b'), 'a, b', 'the real fmtLocation, not the stub');
  hooks.__fmtLocation = realFmtLocation;
  try { await run(); } finally { hooks.__fmtLocation = prev; }
}

test('#3935: duplicating an event keeps a meeting link location intact and folds lines for the single-line input', async () => {
  await withRealFormat(async () => {
    for (const [stored, expected] of [
      // Pure URL with ; and , stays byte-for-byte identical; ICS escapes are decoded.
      ['https://video.example/join?room=alpha;token=a,b', 'https://video.example/join?room=alpha;token=a,b'],
      ['https://video.example/join?room=alpha\\;token=a\\,b', 'https://video.example/join?room=alpha;token=a,b'],
      // Mixed text + URL keeps the URL verbatim and collapses line breaks to a space.
      ['Room A\nhttps://video.example/join?a=1;b=2,3', 'Room A https://video.example/join?a=1;b=2,3'],
      ['Room A\r\nhttps://video.example/join?a=1;b=2,3', 'Room A https://video.example/join?a=1;b=2,3'],
      ['Room A\\nhttps://video.example/join?a=1;b=2,3', 'Room A https://video.example/join?a=1;b=2,3'],
      ['Room A \n\n  https://video.example/join?a=1;b=2,3', 'Room A https://video.example/join?a=1;b=2,3'],
      ['Room 3\\nwww.meet.example/x?a=1;b=2,3', 'Room 3 www.meet.example/x?a=1;b=2,3'],
      ['Room 3,www.meet.example/x;y=1', 'Room 3,www.meet.example/x;y=1'],
      ['https://video.example/join?a=1;b=2,3\nRoom A', 'https://video.example/join?a=1;b=2,3 Room A'],
      // Plain multiline addresses keep their single-line comma formatting.
      ['12 Main St\nParis', '12 Main St, Paris'],
      ['Rathaus\\nMarktplatz 1\\, 12345 Musterstadt', 'Rathaus, Marktplatz 1, 12345 Musterstadt'],
      // Empty and missing locations stay empty.
      [null, ''],
      [undefined, ''],
      ['', ''],
      ['   ', ''],
      ['\n\r  ', ''],
    ]) {
      const modal = await duplicate({ ...OCCURRENCE, location: stored });
      assert.equal(fieldValue(modal.content, 'modal-location'), expected, `location: ${String(stored)}`);
    }
  });
});
