import test from 'node:test';
import assert from 'node:assert/strict';
import { getPermissions, setPermissions } from '../public/permissions.ts';
/** @typedef {import('../public/pages/calendar/state.ts').CalendarEvent} CalendarEvent */
/** @typedef {import('../public/pages/calendar/state.ts').CalendarLocalCalendar} CalendarLocalCalendar */
/** @typedef {import('../public/pages/calendar/event-form.ts').CalendarEventDetail} CalendarEventDetail */
/** @typedef {import('../public/pages/calendar/series-scope.ts').ApiErrorLike} ApiErrorLike */

const { __test: calendar } = await import('../public/pages/calendar/index.ts');

test('the default local calendar displays its saved name', () => {
  assert.equal(
    calendar.localCalendarDisplayName(/** @type {Pick<CalendarLocalCalendar, 'name'>} */ (/** @type {unknown} */ ({ id: 1, name: 'Yuvomi', is_default: true }))),
    'Yuvomi',
  );
});

test('renamed and additional calendars display their saved names', () => {
  assert.equal(
    calendar.localCalendarDisplayName(/** @type {Pick<CalendarLocalCalendar, 'name'>} */ (/** @type {unknown} */ ({ id: 1, name: 'Renamed default', is_default: true }))),
    'Renamed default',
  );
  assert.equal(
    calendar.localCalendarDisplayName(/** @type {Pick<CalendarLocalCalendar, 'name'>} */ (/** @type {unknown} */ ({ id: 2, name: 'Work', is_default: false }))),
    'Work',
  );
  assert.equal(
    calendar.localCalendarDisplayName(/** @type {Pick<CalendarLocalCalendar, 'name'>} */ (/** @type {unknown} */ ({ id: 2, name: 'Yuvomi', is_default: false }))),
    'Yuvomi',
  );
});

test('one local calendar adds neither an event name nor a destination picker', () => {
  const before = calendar.localCalendarState.localCalendars;
  const event = /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ local_calendar_id: 1, local_calendar_name: 'Yuvomi' }));
  try {
    calendar.localCalendarState.localCalendars = /** @type {CalendarLocalCalendar[]} */ (/** @type {unknown} */ ([{ id: 1, name: 'Yuvomi', is_default: true }]));
    assert.equal(calendar.eventLocalCalendarDisplayName(event), '');
    assert.equal(calendar.eventLocalCalendarDisplayName(/** @type {CalendarEvent} */ (/** @type {unknown} */ ({ cal_name: 'External' }))), 'External');
    assert.doesNotMatch(calendar.buildEventModalContent({ mode: 'create', date: '2035-05-01' }), /id="event-local-calendar"/);
    calendar.localCalendarState.localCalendars.push(/** @type {CalendarLocalCalendar} */ (/** @type {unknown} */ ({ id: 2, name: 'Work' })));
    assert.equal(calendar.eventLocalCalendarDisplayName(event), 'Yuvomi');
    assert.match(calendar.buildEventModalContent({ mode: 'create', date: '2035-05-01' }), /id="event-local-calendar"/);
  } finally { calendar.localCalendarState.localCalendars = before; }
});

// R24 (E6): die Zeile ist Punkt, Name und Terminzahl - ihr Hauptteil oeffnet
// das Bearbeiten-Blatt; Speichern steht im Blatt, nicht mehr in der Zeile.
test('calendar manager rows keep edit and more visible, with labelled feed and destructive actions in the menu', () => {
  const previous = getPermissions();
  try {
    for (const admin of [true, false]) {
      for (const isDefault of [true, false]) {
        for (const hasFeed of [true, false]) {
          setPermissions({ admin, modules: { calendar: 'write' } });
          const html = calendar.renderLocalCalendarRow(/** @type {CalendarLocalCalendar} */ (/** @type {unknown} */ ({ id: 7, name: 'Family', color: '#336699',
            is_default: isDefault, feed_url: hasFeed ? 'http://lan/feed/calendar/token.ics' : null })));
          const buttons = html.match(/<button\b[^>]*>/g) ?? [];
          const visible = buttons.filter(button => !button.includes('role="menuitem"'));
          assert.ok(visible.length <= 2, 'at most the row body and the menu remain outside the menu');
          assert.ok(visible.some(button => button.includes('js-calendar-edit')), 'the row body opens the edit sheet');
          assert.ok(!/js-calendar-save|type="color"/.test(html), 'no save button and no raw colour field in the row');
          const expected = [];
          if (admin) {
            if (hasFeed) expected.push('calendar-copy-feed', 'calendar-disable-feed');
            else expected.push('calendar-enable-feed');
          }
          if (!isDefault) expected.push('calendar-delete');
          const actions = [...html.matchAll(/role="menuitem"[^>]*data-action="([^"]+)"/g)].map(match => match[1]);
          assert.deepEqual(actions, expected);
          assert.equal(visible.some(button => button.includes('popover-menu__trigger')), expected.length > 0);
          for (const action of ['calendar-disable-feed', 'calendar-delete']) {
            const item = buttons.find(button => button.includes(`data-action="${action}"`));
            if (item) assert.ok(item.includes('popover-menu__item--danger'));
          }
          if (admin && hasFeed) assert.match(html, /<span>calendar.localCalendarCopyExport<\/span>/);
          if (!isDefault) assert.match(html, /<span>common.delete<\/span>/);
        }
      }
    }
  } finally { setPermissions(previous); }
});

test('calendar ordering menus disable boundaries and moving saves the complete order without optimistic changes', async () => {
  const before = calendar.localCalendarState.localCalendars;
  const permissions = getPermissions();
  const apiStub = globalThis.__apiStub;
  const calls = [];
  const rows = /** @type {CalendarLocalCalendar[]} */ (/** @type {unknown} */ ([1, 2, 3].map(id => ({ id, name: `Calendar ${id}`, color: '#336699', sort_order: 40 }))));
  try {
    calendar.localCalendarState.localCalendars = rows;
    setPermissions({ admin: false, modules: { calendar: 'write' } });
    for (const [index, row] of rows.entries()) {
      const html = calendar.renderLocalCalendarRow(row);
      for (const [direction, disabled] of [['up', index === 0], ['down', index === rows.length - 1]]) {
        const button = (html.match(/<button\b[^>]*>/g) ?? []).find(tag => tag.includes(`data-action="calendar-move-${direction}"`));
        assert.ok(button);
        assert.equal(/\sdisabled(?:\s|>)/.test(button), disabled);
      }
      assert.equal((html.match(/<button\b[^>]*>/g) ?? []).filter(tag => !tag.includes('role="menuitem"')).length, 2);
    }
    globalThis.__apiStub = { patch: async (...args) => { calls.push(args); return { data: true }; } };
    assert.equal(await calendar.moveLocalCalendar(2, -1), true);
    assert.deepEqual(calls.pop(), ['/calendar/calendars/reorder', { order: [2, 1, 3] }]);
    assert.equal(await calendar.moveLocalCalendar(2, 1), true);
    assert.deepEqual(calls.pop(), ['/calendar/calendars/reorder', { order: [1, 3, 2] }]);
    assert.equal(await calendar.moveLocalCalendar(1, -1), false);
    assert.equal(await calendar.moveLocalCalendar(3, 1), false);
    assert.equal(await calendar.moveLocalCalendar(999, 1), false);
    setPermissions({ admin: false, modules: { calendar: 'read' } });
    assert.doesNotMatch(calendar.renderLocalCalendarRow(rows[1]), /calendar-move-/);
    assert.equal(await calendar.moveLocalCalendar(2, 1), false);
    assert.equal(calls.length, 0);
    setPermissions({ admin: false, modules: { calendar: 'write' } });
    globalThis.__apiStub = { patch: async () => { throw new Error('Save failed'); } };
    await assert.rejects(calendar.moveLocalCalendar(2, 1), /Save failed/);
    assert.deepEqual(calendar.localCalendarState.localCalendars, rows);
  } finally {
    calendar.localCalendarState.localCalendars = before;
    setPermissions(permissions);
    if (apiStub === undefined) delete globalThis.__apiStub;
    else globalThis.__apiStub = apiStub;
  }
});

test('copying a calendar feed works without Clipboard API and exposes the link if copying fails', async () => {
  const previous = { document: globalThis.document, window: globalThis.window,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    promptModal: globalThis.__promptModal, askOverModal: globalThis.__askOverModal };
  const copied = [], prompts = [];
  let removed = false, restoredFocus = false, modalQuestions = 0;
  let succeeds = true;
  const textarea = { style: {}, focus() {}, select() {}, remove() { removed = true; } };
  globalThis.document = { createElement: () => textarea, body: { appendChild() {} },
    activeElement: /** @type {Element} */ (/** @type {unknown} */ ({ focus() { restoredFocus = true; } })), execCommand(command) { copied.push([command, textarea.value]); return succeeds; } };
  globalThis.window = { yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast() {} })) };
  globalThis.__promptModal = (...args) => {
    assert.equal(removed, true, 'temporary input is removed before opening the modal');
    assert.equal(restoredFocus, true, 'focus is restored before opening the modal');
    prompts.push(args);
    return null;
  };
  globalThis.__askOverModal = (ask) => { modalQuestions++; return ask(); };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  try {
    await calendar.copyText('http://lan/feed/calendar/token.ics', 'calendar.localCalendarExportCopied');
    assert.deepEqual(copied, [['copy', 'http://lan/feed/calendar/token.ics']]);
    assert.equal(prompts.length, 0, 'successful copying does not open a modal');
    succeeds = false;
    removed = restoredFocus = false;
    await calendar.copyText('http://lan/feed/calendar/token.ics', 'calendar.localCalendarExportCopied');
    assert.deepEqual(prompts[0], ['calendar.localCalendarCopyExport', 'http://lan/feed/calendar/token.ics']);
    globalThis.document.execCommand = () => { throw new Error('Copy unavailable'); };
    removed = restoredFocus = false;
    await calendar.copyText('http://lan/feed/calendar/token.ics', 'calendar.localCalendarExportCopied');
    assert.equal(prompts[1][1], 'http://lan/feed/calendar/token.ics');
    assert.equal(modalQuestions, 2, 'fallback prompts preserve the open calendar manager');
  } finally {
    globalThis.document = previous.document; globalThis.window = previous.window;
    if (previous.navigator) Object.defineProperty(globalThis, 'navigator', previous.navigator);
    else delete globalThis.navigator;
    if (previous.promptModal === undefined) delete globalThis.__promptModal;
    else globalThis.__promptModal = previous.promptModal;
    if (previous.askOverModal === undefined) delete globalThis.__askOverModal;
    else globalThis.__askOverModal = previous.askOverModal;
  }
});

test('deleting a calendar names the iCloud upload only while the default calendar uploads', async () => {
  const previous = { document: globalThis.document, window: globalThis.window, apiStub: globalThis.__apiStub,
    confirmOverModal: globalThis.__confirmOverModal, askOverModal: globalThis.__askOverModal, calendars: calendar.localCalendarState.localCalendars };
  const permissions = getPermissions();
  const questions = [];
  const deleted = [];
  let served = [];
  const handlers = {};
  const panel = { dataset: {}, addEventListener(type, handler) { handlers[type] = handler; }, querySelector: () => null, querySelectorAll: () => [] };
  // A click on "Delete" in the row of calendar 2, as the manager's listener reads it.
  const row = { dataset: { calendarId: '2' } };
  const click = { target: { closest: (selector) => {
    if (selector === '.cal-calendar-row') return row;
    return selector === '[data-action="calendar-delete"]' ? {} : null;
  } } };
  globalThis.document = { querySelector: (selector) => (selector.includes('.modal-panel') ? panel : null),
    querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
  globalThis.window = { yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast() {} })) };
  globalThis.__apiStub = {
    get: async () => ({ data: served }),
    delete: async (...args) => { deleted.push(args); return { data: true }; },
  };
  globalThis.__confirmOverModal = async (...args) => { questions.push(args); return false; };
  try {
    setPermissions({ admin: true, modules: { calendar: 'write' } });
    for (const [uploads, expected] of [
      [false, 'calendar.localCalendarDeleteDetail'],
      [true, 'calendar.localCalendarDeleteDetailIcloud'],
      [undefined, 'calendar.localCalendarDeleteDetail'],
    ]) {
      served = [
        { id: 1, name: 'Yuvomi', color: '#007AFF', is_default: true, uploads_to_icloud: uploads },
        { id: 2, name: 'School', color: '#336699', is_default: false, uploads_to_icloud: false },
      ];
      await calendar.openLocalCalendarsModal();
      await handlers.click(click);
      const [title, options] = questions.pop();
      assert.match(title, /^calendar.localCalendarDeleteConfirm.*School/);
      assert.equal(options.detail, expected, `default calendar uploads: ${uploads}`);
      assert.equal(options.danger, true);
    }
    assert.equal(deleted.length, 0, 'a declined confirmation deletes nothing');
  } finally {
    calendar.localCalendarState.localCalendars = previous.calendars;
    setPermissions(permissions);
    globalThis.document = previous.document; globalThis.window = previous.window;
    if (previous.apiStub === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = previous.apiStub;
    if (previous.confirmOverModal === undefined) delete globalThis.__confirmOverModal;
    else globalThis.__confirmOverModal = previous.confirmOverModal;
    if (previous.askOverModal === undefined) delete globalThis.__askOverModal;
    else globalThis.__askOverModal = previous.askOverModal;
  }
});

// #3133: the dialog that asks what happens to the events. The manager opens it
// over itself; this drives it the way the user does, on stand-ins for the
// controls it wires up.
/**
 * @typedef {object} DeleteDialog
 * @property {string} content
 * @property {(panel: { querySelector: (selector: string) => unknown }) => void} onSave
 */

/**
 * @typedef {object} DeleteChoiceHandles
 * @property {string} content
 * @property {{ hidden: boolean }} hint
 * @property {(mode: string) => void} choose
 * @property {(id: number) => void} pick
 */

/** A form control with the one event the dialog listens for. */
function control(value = '', checked = false) {
  /** @type {Record<string, () => void>} */
  const listeners = {};
  return {
    value,
    checked,
    disabled: false,
    addEventListener(/** @type {string} */ type, /** @type {() => void} */ handler) { listeners[type] = handler; },
    change() { listeners.change?.(); },
  };
}

/**
 * @param {{ uploads: boolean }} options  whether the default calendar uploads to iCloud
 * @param {(handles: DeleteChoiceHandles) => void} run
 */
async function withDeleteChoice({ uploads }, run) {
  const served = [
    { id: 1, name: 'Yuvomi', color: '#007AFF', is_default: true, uploads_to_icloud: uploads, event_count: 0 },
    { id: 2, name: 'School', color: '#336699', is_default: false, uploads_to_icloud: false, event_count: 3 },
    { id: 3, name: 'Work', color: '#112233', is_default: false, uploads_to_icloud: false, event_count: 0 },
  ];
  const host = /** @type {{ __openModal?: (options: DeleteDialog) => void }} */ (/** @type {unknown} */ (globalThis));
  const previousOpen = host.__openModal;
  try {
    await withManager({ get: async () => ({ data: served }) }, async ({ click, asks }) => {
      await click('calendar-delete');
      /** @type {DeleteDialog[]} */
      const dialogs = [];
      host.__openModal = (options) => { dialogs.push(options); };
      void asks[asks.length - 1]();
      const [dialog] = dialogs;
      const radios = [control('move', true), control('delete')];
      const select = control('1');
      const hint = { hidden: false };
      const form = { ...control(), querySelectorAll: () => radios };
      /** @type {Record<string, unknown>} */
      const parts = {
        '#local-calendar-delete-form': form,
        '#local-calendar-delete-target': select,
        '#local-calendar-delete-icloud-hint': hint,
      };
      dialog.onSave({ querySelector: (selector) => parts[selector] ?? control() });
      const choose = (/** @type {string} */ mode) => {
        for (const radio of radios) radio.checked = radio.value === mode;
        radios.find((radio) => radio.checked)?.change();
      };
      const pick = (/** @type {number} */ id) => { select.value = String(id); select.change(); };
      run({ content: dialog.content, hint, choose, pick });
    });
  } finally {
    if (previousOpen === undefined) delete host.__openModal; else host.__openModal = previousOpen;
  }
}

test('the delete choice says that events you may not delete move to the default calendar (#3133)', async () => {
  await withDeleteChoice({ uploads: false }, ({ content }) => {
    // Stated as a rule, without a count: a count would tell how many private events of others sit here.
    assert.match(content, /<p[^>]*id="local-calendar-delete-kept-hint"[^>]*>calendar\.localCalendarDeleteKeptHint<\/p>/);
    assert.match(content, /<input[^>]*value="delete"[^>]*aria-describedby="local-calendar-delete-kept-hint"/);
  });
});

test('the move target select has an accessible name (#3133)', async () => {
  await withDeleteChoice({ uploads: false }, ({ content }) => {
    const labelledBy = content.match(/<select[^>]*aria-labelledby="([^"]+)"/)?.[1];
    assert.ok(labelledBy, 'the select names the element that labels it');
    assert.match(content, new RegExp(`id="${labelledBy}"[^>]*>calendar\\.localCalendarDeleteMoveLabel<`));
  });
});

test('the iCloud hint of the delete choice follows the action and the target (#3133)', async () => {
  await withDeleteChoice({ uploads: true }, ({ content, hint, choose, pick }) => {
    assert.equal(hint.hidden, false, 'move to the default calendar, which uploads');
    pick(3);
    assert.equal(hint.hidden, true, 'move to a calendar that stays local');
    pick(1);
    assert.equal(hint.hidden, false, 'back to the default calendar');
    choose('delete');
    assert.equal(hint.hidden, false, 'delete still moves the kept events to the default calendar');
    choose('move');
    pick(3);
    assert.equal(hint.hidden, true);
    choose('delete');
    assert.equal(hint.hidden, false, 'the target picked for "move" does not matter for "delete"');
    assert.match(content, /id="local-calendar-delete-icloud-hint"/);
  });
  await withDeleteChoice({ uploads: false }, ({ content }) => {
    assert.doesNotMatch(content, /localCalendarDeleteIcloudHint/, 'no connection, no hint');
  });
});

// #1909: die Verwaltung sagt den Satz der App, nie den des Servers. Ein Fehler
// wie ihn api.js wirft: Status, Rumpf mit dem (hier deutschen) Servertext.
function apiError(status, body) {
  return Object.assign(new Error(body.error), { name: 'ApiError', status, data: body });
}

/**
 * @typedef {object} ManagerHandles
 * @property {(action: string) => unknown} click
 * @property {() => unknown} submit
 * @property {Array<[string, string]>} toasts
 * @property {unknown[][]} gets
 * @property {Array<() => Promise<unknown>>} asks  was jede Frage ueber der Verwaltung oeffnen wuerde
 */

/**
 * @param {Record<string, unknown>} api
 * @param {(handles: ManagerHandles) => Promise<void>} run
 */
async function withManager(api, run) {
  const previous = { document: globalThis.document, window: globalThis.window, apiStub: globalThis.__apiStub,
    confirmOverModal: globalThis.__confirmOverModal, askOverModal: globalThis.__askOverModal, calendars: calendar.localCalendarState.localCalendars };
  const permissions = getPermissions();
  const toasts = [];
  const handlers = {};
  const gets = [];
  const panel = { dataset: {}, addEventListener(type, handler) { handlers[type] = handler; }, querySelector: () => null, querySelectorAll: () => [] };
  globalThis.document = { querySelector: (selector) => (selector.includes('.modal-panel') ? panel : null),
    querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} };
  globalThis.window = { yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast(message, type) { toasts.push([message, type]); } })) };
  const served = [
    { id: 1, name: 'Yuvomi', color: '#007AFF', is_default: true },
    { id: 2, name: 'School', color: '#336699', is_default: false },
  ];
  globalThis.__apiStub = { get: async (...args) => { gets.push(args); return { data: served }; }, ...api };
  globalThis.__confirmOverModal = async () => true;
  // Seit R24 (E6) fragen Anlegen und Bearbeiten im Blatt ueber der Verwaltung
  // (askOverModal); hier antwortet das Blatt mit einem gueltigen Namen.
  /** @type {{ name: string, color: string } | null} */
  let sheetAnswer = null;
  /** @type {Array<() => Promise<unknown>>} */
  const asks = [];
  globalThis.__askOverModal = async (/** @type {() => Promise<unknown>} */ ask) => { asks.push(ask); return sheetAnswer; };
  calendar.setContainerForTest({ querySelector: () => null, querySelectorAll: () => [] });
  try {
    setPermissions({ admin: false, modules: { calendar: 'write' } });
    await calendar.openLocalCalendarsModal();
    gets.length = 0;
    const click = (action) => {
      if (action === 'save') sheetAnswer = { name: 'School 2', color: '#336699' };
      return handlers.click({ target: { closest: (selector) => {
        if (selector === '.cal-calendar-row') return { dataset: { calendarId: '2' } };
        if (action === 'save') return selector === '.js-calendar-edit' ? {} : null;
        return selector.split(',').map(part => part.trim()).includes(`[data-action="${action}"]`) ? {} : null;
      } } });
    };
    // Anlegen: „+ Kalender" oeffnet das Blatt, das mit Name und Farbe antwortet.
    const submit = () => {
      sheetAnswer = { name: 'Work', color: '#112233' };
      return handlers.click({ target: { closest: (selector) => (selector === '.js-calendar-add' ? {} : null) } });
    };
    await run({ click, submit, toasts, gets, asks });
  } finally {
    calendar.localCalendarState.localCalendars = previous.calendars;
    setPermissions(permissions);
    calendar.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ (null)));
    globalThis.document = previous.document; globalThis.window = previous.window;
    if (previous.apiStub === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = previous.apiStub;
    if (previous.confirmOverModal === undefined) delete globalThis.__confirmOverModal;
    else globalThis.__confirmOverModal = previous.confirmOverModal;
    if (previous.askOverModal === undefined) delete globalThis.__askOverModal;
    else globalThis.__askOverModal = previous.askOverModal;
  }
}

const GONE = apiError(404, { error: 'Kalender nicht gefunden', code: 404, reason: 'calendar_calendar_not_found' });

test('a calendar that is gone says the app sentence and reloads the manager (#1909)', async () => {
  for (const [action, api] of /** @type {Array<[string, Record<string, unknown>]>} */ ([
    ['save', { put: async () => { throw GONE; } }],
    ['calendar-enable-feed', { post: async () => { throw GONE; } }],
  ])) {
    await withManager(api, async ({ click, toasts, gets }) => {
      await click(action);
      assert.deepEqual(toasts, [['calendar.errorCalendarGone', 'danger']], action);
      assert.equal(gets.length, 1, `${action}: the manager reloads itself`);
    });
  }
});

test('deleting a calendar that is already gone is a success (#1909)', async () => {
  await withManager({ delete: async () => { throw GONE; } }, async ({ click, toasts, gets }) => {
    await click('calendar-delete');
    assert.deepEqual(toasts, [['calendar.localCalendarDeleted', 'success']]);
    assert.equal(gets.length, 1);
  });
});

test('the manager names an invalid name, a changed order and an export only an admin may delete (#1909)', async () => {
  const invalid = apiError(400, { error: 'Name: Gib einen Namen mit höchstens 80 Zeichen ein.', code: 400,
    reason: 'calendar_name_invalid', params: { limit: 80 } });
  await withManager({ post: async () => { throw invalid; }, put: async () => { throw invalid; } }, async ({ click, submit, toasts }) => {
    await submit();
    await click('save');
    assert.deepEqual(toasts, [
      ['calendar.errorCalendarNameInvalid{"limit":80}', 'danger'],
      ['calendar.errorCalendarNameInvalid{"limit":80}', 'danger'],
    ]);
  });
  const changed = apiError(400, { error: 'Reihenfolge: Gib jeden Kalender genau einmal an.', code: 400, reason: 'calendar_order_changed' });
  await withManager({ patch: async () => { throw changed; } }, async ({ click, toasts, gets }) => {
    await click('calendar-move-up');
    assert.deepEqual(toasts, [['calendar.errorCalendarOrderChanged', 'danger']]);
    assert.equal(gets.length, 1, 'the manager shows the current order');
  });
  const refused = apiError(403, { error: 'Admin access required.', code: 403, reason: 'calendar_feed_admin_only' });
  await withManager({ delete: async () => { throw refused; } }, async ({ click, toasts }) => {
    await click('calendar-delete');
    assert.deepEqual(toasts, [['calendar.errorDeleteFeedAdminOnly', 'danger']]);
  });
  // Ein Fall ohne eigenen Satz: der allgemeine der Stelle, nie der Servertext.
  const unknown = apiError(400, { error: 'Farbe: Gib eine gültige Hex-Farbe an.', code: 400 });
  await withManager({ post: async () => { throw unknown; }, put: async () => { throw unknown; } }, async ({ click, submit, toasts }) => {
    await submit();
    await click('save');
    assert.deepEqual(toasts, [['calendar.saveError', 'danger'], ['calendar.saveError', 'danger']]);
  });
});

test('renaming a calendar has the same length limit as creating one (#1909)', async () => {
  // Seit R24 (E6) benennt EIN Blatt beim Anlegen und Bearbeiten - mit einem Feld.
  // Gemessen wird das Blatt, das der Klick wirklich ueber der Verwaltung oeffnet.
  await withManager({ post: async () => ({ data: {} }), put: async () => ({ data: {} }) }, async ({ click, submit, asks }) => {
    await submit();
    await click('save');
    assert.equal(asks.length, 2, 'Anlegen und Umbenennen fragen je ueber der Verwaltung');
    /** @typedef {{ content?: string }} SheetOptions */
    /** @type {SheetOptions[]} */
    const sheets = [];
    const host = /** @type {{ __openModal?: (options: SheetOptions) => void }} */ (/** @type {unknown} */ (globalThis));
    const previousOpen = host.__openModal;
    host.__openModal = (options) => { sheets.push(options); };
    try {
      for (const ask of asks) void ask();
    } finally {
      if (previousOpen === undefined) delete host.__openModal; else host.__openModal = previousOpen;
    }
    const nameField = (/** @type {SheetOptions | undefined} */ options) => {
      const tag = /<input\b[^>]*\bid="local-calendar-name"[^>]*>/.exec(String(options?.content ?? ''))?.[0] ?? '';
      return { maxlength: /\bmaxlength="(\d+)"/.exec(tag)?.[1], required: /\brequired\b/.test(tag), value: /\bvalue="([^"]*)"/.exec(tag)?.[1] };
    };
    const [created, renamed] = sheets.map(nameField);
    assert.deepEqual(created, { maxlength: '80', required: true, value: '' }, 'Anlegen: leeres Pflichtfeld mit der Grenze');
    assert.deepEqual(renamed, { maxlength: '80', required: true, value: 'School' }, 'Umbenennen: dasselbe Feld mit dem alten Namen');
  });
});

// #1909, Termine: Speichern, Zuruecksetzen und Loeschen sagen den Satz der App,
// nie den Text des Servers (hier der deutsche von vor #1909).
test('saving an event says the app sentence, never the server text (#1909)', () => {
  const cases = [
    [apiError(404, { error: 'Termin nicht gefunden', code: 404, reason: 'calendar_event_not_found' }), 'calendar.errorEventGone'],
    [apiError(404, { error: 'Terminserie nicht gefunden. Lade den Kalender erneut.', code: 404, reason: 'calendar_series_not_found' }), 'calendar.errorEventGone'],
    [apiError(400, { error: 'Kalender: Dieser Kalender existiert nicht mehr.', code: 400, reason: 'calendar_selected_calendar_not_found' }), 'calendar.errorSelectedCalendarGone'],
    [apiError(400, { error: 'recurrence_rule: the rule has no occurrence on or after the start date.', code: 400, reason: 'calendar_series_no_occurrence' }), 'calendar.errorSeriesNoOccurrence'],
    [apiError(400, { error: 'Die Folgeserie enthält ab ihrem Startdatum keinen Termin.', code: 400, reason: 'empty_successor_series' }), 'calendar.errorSeriesNoOccurrence'],
    [apiError(400, { error: 'recurrence_rule: the series ends before the start date.', code: 400, reason: 'calendar_series_ends_before_start' }), 'calendar.recurrenceEndBeforeStart'],
    [apiError(400, { error: 'end_datetime: the end cannot be before the start.', code: 400, reason: 'calendar_end_before_start' }), 'calendar.endBeforeStart'],
    // Ohne eigenen Satz: der allgemeine der Stelle.
    [apiError(400, { error: 'Titel: Gib einen gültigen Text ein.', code: 400 }), 'calendar.saveError'],
    [apiError(400, { error: 'Die Einzelausnahme konnte nicht geändert werden.', code: 400, reason: 'invalid_override_fields' }), 'calendar.saveError'],
  ];
  for (const [err, key] of cases) assert.equal(calendar.calendarSaveErrorMessage(/** @type {ApiErrorLike} */ (/** @type {unknown} */ (err))), key, err.data.error);
});

test('an event that is gone counts as deleted, every other failure stays one (#1909)', async () => {
  const gone = apiError(404, { error: 'Termin nicht gefunden', code: 404, reason: 'calendar_event_not_found' });
  const seriesGone = apiError(404, { error: 'Calendar series not found.', code: 404, reason: 'calendar_series_not_found' });
  for (const err of [gone, seriesGone]) {
    assert.equal(calendar.eventGone(err), true);
    await calendar.deleteUnlessGone(async () => { throw err; });
  }
  const others = [
    apiError(403, { error: 'Nope', code: 403, reason: 'calendar_event_not_found' }),
    apiError(404, { error: 'Not found', code: 404 }),
    apiError(400, { error: 'x', code: 400, reason: 'calendar_selected_calendar_not_found' }),
    apiError(400, { error: 'x', code: 400, reason: 'invalid_recurrence_id' }),
  ];
  for (const err of others) {
    assert.equal(calendar.eventGone(err), false, JSON.stringify(err.data));
    await assert.rejects(calendar.deleteUnlessGone(async () => { throw err; }), err);
  }
  // Der Satz eines gescheiterten Loeschens.
  assert.equal(calendar.occurrenceErrorMessage(seriesGone), 'calendar.errorEventGone');
  assert.equal(calendar.occurrenceErrorMessage(others[3]), 'calendar.occurrenceGoneError');
  assert.equal(calendar.occurrenceErrorMessage(others[1]), null);
});

test('the three event delete paths: gone is done, any other failure says the app sentence (#1909)', async () => {
  const previous = { window: globalThis.window, apiStub: globalThis.__apiStub, undoStub: globalThis.__undoStub,
    events: calendar.localCalendarState.events };
  const toasts = [];
  let expire = null;
  globalThis.window = { yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast(message, type) { toasts.push([message, type]); } })) };
  // Der Undo-Toast (utils/undo-delete.ts, im Loader ersetzt): sein Ablauf schreibt.
  globalThis.__undoStub = ({ commit, restore }) => {
    expire = async () => { try { await commit({ keepalive: false }); } catch (err) { restore(err); } };
  };
  calendar.setContainerForTest({ isConnected: false, querySelector: () => null, querySelectorAll: () => [] });
  const single = { id: 41, title: 'Arzt', start_datetime: '2035-05-02T09:00', visibility: 'all' };
  const occurrence = { id: 42, series_id: 42, title: 'Turnen', start_datetime: '2035-05-02T09:00',
    recurrence_id: '2035-05-02T09:00:00', recurrence_rule: 'FREQ=WEEKLY', can_override_occurrence: true, visibility: 'all' };
  const GONE = apiError(404, { error: 'Termin nicht gefunden', code: 404, reason: 'calendar_event_not_found' });
  const SERIES_GONE = apiError(404, { error: 'Terminserie nicht gefunden.', code: 404, reason: 'calendar_series_not_found' });
  const OTHER = apiError(400, { error: 'Der Termin konnte nicht gelöscht werden.', code: 400 });
  try {
    for (const [label, run, event, err] of [
      ['deleteEvent', calendar.deleteEvent, single, GONE],
      ['deleteThisAndFollowing', calendar.deleteThisAndFollowing, occurrence, SERIES_GONE],
      ['deleteSingleOccurrence', calendar.deleteSingleOccurrence, occurrence, SERIES_GONE],
    ]) {
      for (const [thrown, expected] of [[err, []], [OTHER, [['calendar.deleteError', 'danger']]]]) {
        toasts.length = 0;
        expire = null;
        calendar.localCalendarState.events = [{ ...event }];
        globalThis.__apiStub = {
          delete: async () => { throw thrown; },
          post: async () => { throw thrown; },
          put: async () => { throw thrown; },
          get: async () => ({ data: [] }),
        };
        await run(event);
        assert.equal(typeof expire, 'function', `${label}: the undo toast holds the delete`);
        await expire();
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.deepEqual(toasts, expected, `${label}: ${thrown.data.error}`);
        assert.equal(calendar.localCalendarState.events.length, thrown === OTHER ? 1 : 0,
          `${label}: ${thrown === OTHER ? 'a failed delete brings the event back' : 'a gone event stays gone'}`);
      }
    }
  } finally {
    calendar.localCalendarState.events = previous.events;
    calendar.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ (null)));
    globalThis.window = previous.window;
    if (previous.apiStub === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = previous.apiStub;
    if (previous.undoStub === undefined) delete globalThis.__undoStub; else globalThis.__undoStub = previous.undoStub;
  }
});

// D#2330: der Reset wirkt sofort. Der Zeitraum bleibt gleich, also darf das
// Nachladen nicht an ihm haengen, und die Ansicht zeichnet den neuen Stand.
test('resetting an ICS event shows the feed values without a page reload (D#2330)', async () => {
  const previous = { window: globalThis.window, apiStub: globalThis.__apiStub, document: globalThis.document,
    events: calendar.localCalendarState.events };
  const toasts = [];
  const bodyLookups = [];
  globalThis.window = { yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast(message, type) { toasts.push([message, type]); } })) };
  globalThis.document = { ...previous.document, body: /** @type {HTMLElement} */ (/** @type {unknown} */ ({})), activeElement: /** @type {Element} */ (/** @type {unknown} */ ({})) };
  calendar.setContainerForTest({ isConnected: true, querySelectorAll: () => [],
    querySelector: (selector) => { if (selector === '#cal-body') bodyLookups.push(selector); return null; } });
  const local = /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 51, title: 'Lokal', start_datetime: '2035-05-02T15:00', external_source: 'ics', user_modified: 1 }));
  const feed = { ...local, title: 'Feed', start_datetime: '2035-05-02T09:00', user_modified: 0 };
  try {
    for (const restored of [true, false]) {
      toasts.length = 0;
      bodyLookups.length = 0;
      let reloads = 0;
      let closed = 0;
      calendar.localCalendarState.events = [{ ...local }];
      globalThis.__apiStub = {
        post: async () => ({ data: { reset: true, restored } }),
        getWithSource: async () => { reloads += 1; return { data: { data: [feed] }, fromCache: false }; },
        get: async () => ({ data: [] }),
      };
      await calendar.resetIcsEvent(local, async () => { closed += 1; });
      assert.equal(closed, 1, 'the detail view closes');
      assert.equal(reloads, 1, 'the unchanged range is fetched again');
      assert.equal(calendar.localCalendarState.events[0].title, 'Feed', 'the state holds the feed values');
      assert.equal(bodyLookups.length > 0, true, 'the view is drawn again');
      assert.deepEqual(toasts, [[restored ? 'calendar.ics.resetToast' : 'calendar.ics.resetPendingToast', 'success']]);
    }
  } finally {
    calendar.localCalendarState.events = previous.events;
    calendar.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ (null)));
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    if (previous.apiStub === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = previous.apiStub;
  }
});

// D#2330: in der Detailspalte schliesst nichts, es gibt keinen gemerkten
// Ausloeser. Der Neuaufbau nimmt den fokussierten Menueeintrag mit, die gewaehlte
// Zeile der Liste bekommt den Fokus statt BODY. Haelt schon etwas den Fokus, bleibt er.
test('after an ICS reset in the agenda pane the selected row takes the focus (D#2330)', async () => {
  const previous = { window: globalThis.window, apiStub: globalThis.__apiStub, document: globalThis.document,
    events: calendar.localCalendarState.events };
  const local = /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 52, title: 'Lokal', start_datetime: '2035-05-02T15:00', external_source: 'ics', user_modified: 1 }));
  globalThis.window = { yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast() {} })) };
  try {
    for (const [label, holder, expected] of [['body', 'body', 1], ['another element', 'other', 0]]) {
      let focused = 0;
      const row = { focus() { focused += 1; } };
      const body = {};
      globalThis.document = { ...previous.document, body: /** @type {HTMLElement} */ (/** @type {unknown} */ (body)), activeElement: /** @type {Element} */ (/** @type {unknown} */ (holder === 'body' ? body : {})) };
      calendar.setContainerForTest({ isConnected: true, querySelectorAll: () => [],
        querySelector: (selector) => (selector === calendar.AGENDA_SELECTED_ROW ? row : null) });
      calendar.localCalendarState.events = [{ ...local }];
      globalThis.__apiStub = {
        post: async () => ({ data: { reset: true, restored: true } }),
        getWithSource: async () => ({ data: { data: [] }, fromCache: false }),
        get: async () => ({ data: [] }),
      };
      await calendar.resetIcsEvent(local, async () => {});
      assert.equal(focused, expected, /** @type {string} */ (/** @type {unknown} */ (label)));
    }
  } finally {
    calendar.localCalendarState.events = previous.events;
    calendar.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ (null)));
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    if (previous.apiStub === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = previous.apiStub;
  }
});

// #1927: die Hilfezeile unter der Kalenderwahl nennt den iCloud-Upload, sobald
// der gewaehlte Kalender hochlaedt - ohne Rueckfrage beim Speichern und ohne
// Zeile, solange keiner hochlaedt.
test('the event form names the iCloud upload under the calendar picker while the chosen calendar uploads', () => {
  const before = calendar.localCalendarState.localCalendars;
  const fakeSelect = () => {
    const attrs = {};
    return { value: '', setAttribute(name, value) { attrs[name] = value; }, removeAttribute(name) { delete attrs[name]; }, attrs };
  };
  try {
    for (const uploads of [true, false, undefined]) {
      calendar.localCalendarState.localCalendars = /** @type {CalendarLocalCalendar[]} */ (/** @type {unknown} */ ([
        { id: 1, name: 'Yuvomi', is_default: true, uploads_to_icloud: uploads },
        { id: 2, name: 'School', is_default: false, uploads_to_icloud: false },
      ]));
      const html = calendar.buildEventModalContent({ mode: 'create', date: '2035-05-01' });
      assert.match(html, /id="event-local-calendar-upload-hint" hidden>calendar\.localCalendarUploadsHint</,
        'the line is part of the picker and starts hidden');

      const select = fakeSelect();
      const hint = { id: 'event-local-calendar-upload-hint', hidden: true };
      const panel = /** @type {HTMLElement} */ (/** @type {unknown} */ ({ querySelector: (sel) => (sel === '#event-local-calendar' ? select
        : sel === '#event-local-calendar-upload-hint' ? hint : null) }));

      select.value = '1';
      calendar.syncLocalCalendarUploadHint(panel);
      assert.equal(hint.hidden, uploads !== true, `default calendar, uploads: ${uploads}`);
      assert.equal(select.attrs['aria-describedby'], uploads === true ? hint.id : undefined);

      select.value = '2';
      calendar.syncLocalCalendarUploadHint(panel);
      assert.equal(hint.hidden, true, 'a calendar that stays local shows no line');
      assert.equal(select.attrs['aria-describedby'], undefined);
    }
  } finally { calendar.localCalendarState.localCalendars = before; }
});

// #1927, Folge: auch ohne Kalenderwahl (ein einziger lokaler Kalender) nennt
// das Formular den iCloud-Upload - ruhig unter dem Zeitblock, derselbe Satz.
// Waehlt der Termin ein Google- oder CalDAV-Ziel, landet er nicht im lokalen
// Kalender, und die Zeile geht.
test('with a single local calendar the event form names the iCloud upload under the time block', () => {
  const before = calendar.localCalendarState.localCalendars;
  const fakeEl = (value = '') => {
    const attrs = {};
    return { value, hidden: true, id: '', setAttribute(n, v) { attrs[n] = v; }, removeAttribute(n) { delete attrs[n]; }, attrs };
  };
  try {
    for (const uploads of [true, false]) {
      calendar.localCalendarState.localCalendars = /** @type {CalendarLocalCalendar[]} */ (/** @type {unknown} */ ([{ id: 1, name: 'Yuvomi', is_default: true, uploads_to_icloud: uploads }]));
      const html = calendar.buildEventModalContent({ mode: 'create', date: '2035-05-01' });
      assert.doesNotMatch(html, /id="event-local-calendar"/, 'no picker with one calendar');
      const hintAt = html.indexOf('id="event-local-calendar-upload-hint"');
      assert.ok(hintAt > html.indexOf('id="allday-fields"'), 'the line sits under the time block');
      assert.match(html, /id="event-local-calendar-upload-hint" hidden>calendar\.localCalendarUploadsHint</);

      const hint = { ...fakeEl(), id: 'event-local-calendar-upload-hint' };
      const syncTarget = fakeEl('');
      const panel = /** @type {HTMLElement} */ (/** @type {unknown} */ ({ querySelector: (sel) => (sel === '#event-local-calendar-upload-hint' ? hint
        : sel === '#event-sync-target' ? syncTarget : null) }));
      calendar.syncLocalCalendarUploadHint(panel);
      assert.equal(hint.hidden, !uploads, `uploads: ${uploads}`);

      syncTarget.value = 'caldav:4|https://dav.example.org/cal/family/';
      calendar.syncLocalCalendarUploadHint(panel);
      assert.equal(hint.hidden, true, 'an event with a CalDAV target does not go to iCloud');
      syncTarget.value = 'google:family@group.calendar.google.com';
      calendar.syncLocalCalendarUploadHint(panel);
      assert.equal(hint.hidden, true, 'nor one with a Google target');
    }

    // Ein schon zu einem anderen Anbieter gespiegelter Termin bekommt die Zeile nicht.
    calendar.localCalendarState.localCalendars = /** @type {CalendarLocalCalendar[]} */ (/** @type {unknown} */ ([{ id: 1, name: 'Yuvomi', is_default: true, uploads_to_icloud: true }]));
    const mirrored = calendar.buildEventModalContent({ mode: 'edit', event: /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({
      id: 3, title: 'Termin', start_datetime: '2035-05-01T10:00', end_datetime: '2035-05-01T11:00',
      external_source: 'apple', assigned_users: [],
    })) });
    assert.doesNotMatch(mirrored, /id="event-local-calendar-upload-hint"/);
  } finally { calendar.localCalendarState.localCalendars = before; }
});

// Zur aelteren iCloud-Verbindung geht nur, was alle sehen: das Formular sagt
// an der Sichtbarkeit, was mit dem Termin geschieht.
test('the event form says what happens in iCloud when not everyone sees the event', () => {
  const before = calendar.localCalendarState.localCalendars;
  const cast = (/** @type {unknown} */ value) => /** @type {any} */ (value);
  const event = (/** @type {object} */ more) => cast({ id: 3, title: 'Termin', start_datetime: '2035-05-01T10:00', end_datetime: '2035-05-01T11:00', assigned_users: [], ...more });
  const open = (/** @type {object} */ more) => calendar.buildEventModalContent({ mode: 'edit', event: event(more) });
  try {
    calendar.localCalendarState.localCalendars = cast([{ id: 1, name: 'Yuvomi', is_default: true, uploads_to_icloud: true }]);
    const created = calendar.buildEventModalContent(cast({ mode: 'create', date: '2035-05-01' }));
    assert.match(created, /id="modal-visibility-icloud-hint" role="status" hidden>calendar\.visibilityStaysLocalHint</);
    assert.doesNotMatch(created, /modal-icloud-remove/);

    const mirrored = open({ external_source: 'apple', external_calendar_id: 'a@test' });
    assert.match(mirrored, /id="event-icloud-remove" hidden>/);
    assert.match(mirrored, /<input type="checkbox"[^>]*id="modal-icloud-remove"[^>]*aria-describedby="modal-icloud-remove-hint"/);
    assert.doesNotMatch(mirrored, /role="switch"[^>]*id="modal-icloud-remove"/, 'a choice for this one save, no lasting state');
    assert.doesNotMatch(mirrored, /id="modal-icloud-remove"[^>]*checked/, 'off at first');
    assert.doesNotMatch(mirrored, /modal-visibility-icloud-hint/, 'it does not stay in Yuvomi, it is in iCloud');
    assert.doesNotMatch(open({ external_source: 'apple', external_calendar_id: 'a@test::20350501' }), /modal-icloud-remove/, 'one changed occurrence shares the entry of its series');
    const waiting = open({ external_source: 'apple', external_calendar_id: 'a@test', icloud_removal_pending: true });
    assert.match(waiting, /id="event-icloud-remove" hidden>[^]*id="modal-icloud-remove-pending" role="status">calendar\.icloudRemovePendingHint</);
    assert.doesNotMatch(waiting, /id="modal-icloud-remove"/, 'it is on its way already');
    const refused = open({ external_source: 'apple', external_calendar_id: 'a@test', icloud_removal_refused: true });
    assert.match(refused, /id="modal-icloud-remove"/, 'iCloud refused: it can be asked for again');
    assert.match(refused, /id="modal-icloud-remove-hint">calendar\.icloudRemoveRefusedHint</);
    for (const source of ['caldav', 'google', 'ics']) assert.doesNotMatch(open({ external_source: source }), /modal-icloud-remove|modal-visibility-icloud-hint/);

    const parts = {
      '#modal-visibility': { value: 'all' }, '#event-sync-target': { value: '' }, '#modal-icloud-remove': { checked: true },
      '#event-local-calendar-upload-hint': { id: 'u', hidden: true }, '#modal-visibility-icloud-hint': { hidden: true }, '#event-icloud-remove': { hidden: true },
    };
    const panel = cast({ querySelector: (/** @type {keyof typeof parts} */ sel) => parts[sel] ?? null });
    const shown = (/** @type {string} */ visibility, target = '') => {
      parts['#modal-visibility'].value = visibility;
      parts['#event-sync-target'].value = target;
      calendar.syncLocalCalendarUploadHint(panel);
      return [!parts['#event-local-calendar-upload-hint'].hidden, !parts['#modal-visibility-icloud-hint'].hidden,
        !parts['#event-icloud-remove'].hidden, calendar.wantsIcloudRemoval(panel)];
    };
    assert.deepEqual(shown('all'), [true, false, false, false], 'a checkbox nobody sees any more asks for nothing');
    for (const visibility of ['private', 'assignees']) {
      assert.deepEqual(shown(visibility), [false, true, true, true]);
      assert.deepEqual(shown(visibility, 'caldav:4|https://dav.example.org/cal/').slice(0, 2), [false, false]);
      assert.deepEqual(shown(visibility, 'outlook:4|x').slice(0, 2), [false, false], 'with an Outlook target it does leave Yuvomi');
    }

    calendar.localCalendarState.localCalendars = cast([{ id: 1, name: 'Yuvomi', is_default: true, uploads_to_icloud: false }]);
    assert.deepEqual(shown('private').slice(0, 2), [false, false], 'no connection, no line');
    assert.doesNotMatch(open({ external_source: 'apple', external_calendar_id: 'a@test' }), /modal-icloud-remove/, 'nor a checkbox');
  } finally { calendar.localCalendarState.localCalendars = before; }
});

/**
 * Opens the sheet the click would open over the manager and answers it: `fill`
 * gets the form fields, the promise resolves with what the manager sends.
 * @param {CalendarLocalCalendar} stored
 * @param {(fields: Record<string, any>) => void} fill
 * @param {{ users?: { id: number, display_name: string }[] }} [options]
 */
async function saveSheet(stored, fill, { users = [{ id: 1, display_name: 'Ann' }, { id: 2, display_name: 'Ben' }] } = {}) {
  /** @type {unknown[][]} */
  const puts = [];
  const host = /** @type {Record<string, any>} */ (/** @type {unknown} */ (globalThis));
  const saved = { open: host.__openModal, picker: host.__renderUserMultiSelect, selected: host.__getSelectedUserIds, users: calendar.state.users };
  let html = '';
  /** @type {number[]} */
  let checked = [];
  calendar.state.users = /** @type {any} */ (users);
  try {
    await withManager({ put: async (/** @type {unknown[]} */ ...args) => { puts.push(args); return { data: {} }; } }, async ({ click }) => {
      calendar.localCalendarState.localCalendars = [stored];
      host.__renderUserMultiSelect = (/** @type {unknown} */ _users, /** @type {number[]} */ ids) => { checked = [...ids]; return '<div class="user-ms" data-ms-name="calendar_people"></div>'; };
      host.__getSelectedUserIds = () => checked;
      host.__openModal = (/** @type {any} */ options) => {
        html = options.content;
        const listeners = /** @type {Record<string, Function>} */ ({});
        const option = /<select\b[^>]*id="local-calendar-visibility"[\s\S]*?<\/select>/.exec(html)?.[0];
        const fields = /** @type {Record<string, any>} */ ({
          '#local-calendar-form': { addEventListener: (/** @type {string} */ type, /** @type {Function} */ fn) => { listeners[type] = fn; } },
          '#local-calendar-name': { value: stored.name },
          '#local-calendar-color': { value: stored.color },
          '.user-ms': html.includes('class="user-ms"') ? {} : null,
          '#local-calendar-visibility': option ? { value: /value="(\w+)"\s+selected/.exec(option)?.[1] } : null,
        });
        const panel = { querySelector: (/** @type {string} */ selector) => fields[selector] ?? null, querySelectorAll: () => [], addEventListener() {} };
        options.onSave(panel);
        fill({ ...fields, people: (/** @type {number[]} */ ids) => { checked = ids; } });
        listeners.submit({ preventDefault() {} });
      };
      const ask = host.__askOverModal;
      host.__askOverModal = (/** @type {() => Promise<unknown>} */ open) => open();
      try { await click('save'); } finally { host.__askOverModal = ask; }
    });
  } finally {
    calendar.state.users = saved.users;
    for (const [key, value] of Object.entries({ __openModal: saved.open, __renderUserMultiSelect: saved.picker, __getSelectedUserIds: saved.selected })) {
      if (value === undefined) delete host[key]; else host[key] = value;
    }
  }
  return { html, puts };
}

const SCHOOL = /** @type {CalendarLocalCalendar} */ (/** @type {unknown} */ ({ id: 2, name: 'School', color: '#336699', is_default: false, default_assignee_user_ids: [2], default_visibility: 'all' }));

test('the calendar sheet sets the people and the visibility of new events (#3793)', async () => {
  const both = await saveSheet(SCHOOL, (fields) => {
    fields.people([1, 2]);
    fields['#local-calendar-visibility'].value = 'assignees';
  });
  assert.deepEqual(both.puts, [['/calendar/calendars/2', { default_assignee_user_ids: [1, 2], default_visibility: 'assignees' }]]);
  assert.match(both.html, /calendar\.localCalendarNewEventsHint/, 'the sheet says that existing events stay');

  const cleared = await saveSheet({ ...SCHOOL, default_visibility: 'private' }, (fields) => {
    assert.equal(fields['#local-calendar-visibility'].value, 'private', 'the stored value is selected');
    fields.people([]);
  });
  assert.deepEqual(cleared.puts, [['/calendar/calendars/2', { default_assignee_user_ids: [] }]]);

  const untouched = await saveSheet(SCHOOL, () => {});
  assert.deepEqual(untouched.puts, [], 'nothing changed, nothing sent');
});

test('the calendar sheet leaves presets alone that it cannot show (#3793)', async () => {
  const formerMember = await saveSheet({ ...SCHOOL, default_assignee_user_ids: [2, 99] }, (fields) => { fields['#local-calendar-name'].value = 'School 2'; });
  assert.deepEqual(formerMember.puts, [['/calendar/calendars/2', { name: 'School 2' }]]);

  const alone = await saveSheet({ ...SCHOOL, default_visibility: 'private' }, (fields) => {
    assert.equal(fields['#local-calendar-visibility'], null);
    fields['#local-calendar-name'].value = 'School 2';
  }, { users: [{ id: 1, display_name: 'Ann' }] });
  assert.deepEqual(alone.puts, [['/calendar/calendars/2', { name: 'School 2' }]]);
  assert.doesNotMatch(alone.html, /user-ms|localCalendarNewEventsHint/, 'a household of one has nobody to choose');
});

/** Runs `fn` with `document` and the state of the page put back afterwards. */
async function withCalendarPage(/** @type {Record<string, unknown>} */ state, /** @type {unknown} */ apiStub, /** @type {(doc: any) => Promise<void>} */ fn) {
  const { FakeDocument } = await import('./fake-dom.js');
  const g = /** @type {any} */ (globalThis);
  const before = { document: g.document, CSS: g.CSS, __apiStub: g.__apiStub, window: g.window };
  const saved = { ...calendar.localCalendarState };
  const doc = new FakeDocument();
  g.document = doc;
  g.CSS = { escape: (/** @type {string} */ v) => v };
  g.window ??= {};
  g.__apiStub = apiStub;
  Object.assign(calendar.localCalendarState, state);
  try { await fn(doc); } finally {
    Object.assign(calendar.localCalendarState, saved);
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete g[name]; else g[name] = value;
  }
}

test('the live refresh brings the list of own calendars too, and a failure keeps the one on screen (#3941)', async () => {
  const { reloadRangeQuietly } = await import('../public/pages/calendar/data.ts');
  const event = { id: 1, title: 'Math', start_datetime: '2035-05-02T09:00', local_calendar_id: 2, local_calendar_name: 'Sports' };
  const old = [{ id: 1, name: 'Yuvomi', is_default: true }, { id: 2, name: 'School' }];
  const fresh = [{ id: 1, name: 'Yuvomi', is_default: true }, { id: 2, name: 'Sports' }, { id: 3, name: 'Work' }];
  /** @type {() => any} */
  let answer = () => ({ data: { data: fresh }, fromCache: false });
  const getWithSource = async (/** @type {string} */ path) => {
    if (path === '/calendar/calendars') return answer();
    return { data: { data: path.startsWith('/calendar?') ? [event] : [] }, fromCache: false };
  };
  const reload = () => reloadRangeQuietly('2035-05-01', '2035-05-31', () => false);
  const names = () => calendar.localCalendarState.localCalendars.map((row) => row.name);
  await withCalendarPage({ view: 'month', cursor: '2035-05-02', localCalendars: old, events: [] }, { getWithSource, get: async () => ({ data: [] }) }, async () => {
    answer = () => { throw Object.assign(new Error('500'), { status: 500 }); };
    await assert.rejects(reload(), 'asked again later');
    assert.deepEqual(names(), ['Yuvomi', 'School']);
    answer = () => ({ data: { data: fresh }, fromCache: true });
    await assert.rejects(reload(), /offline copy/, 'an old copy of the list is no new state');
    assert.deepEqual(names(), ['Yuvomi', 'School']);
    answer = () => { throw Object.assign(new Error('403'), { status: 403 }); };
    assert.equal(await reload(), true, 'without access to the list the events still come');
    assert.deepEqual(names(), ['Yuvomi', 'School']);
    answer = () => ({ data: { data: fresh }, fromCache: false });
    assert.equal(await reload(), true);
    assert.deepEqual(names(), ['Yuvomi', 'Sports', 'Work']);
    assert.equal(calendar.eventLocalCalendarDisplayName(/** @type {any} */ (event)), 'Sports');
  });
});

test('the focused day of the month keeps the focus when an entry is added to it (#3937)', async () => {
  const { keepPlace } = await import('../public/utils/keep-place.ts');
  const day = '2035-05-02';
  await withCalendarPage({ view: 'month', cursor: day, today: day, events: [], tasks: [], holidays: [] }, { get: async () => ({ data: [] }) }, async (doc) => {
    doc.body.insertAdjacentHTML('beforeend', '<div class="page"></div>');
    const root = doc.querySelector('.page');
    const draw = () => {
      root.replaceChildren();
      root.insertAdjacentHTML('beforeend', [day, '2035-05-03'].map((date) => calendar.renderMonthDay(date, true, { focusable: true })).join(''));
    };
    draw();
    const cell = () => root.querySelector(`.month-day[data-date="${day}"]`);
    assert.equal(cell().dataset.total, '0');
    cell().focus();
    calendar.localCalendarState.events = /** @type {any} */ ([{ id: 1, title: 'Math', start_datetime: `${day}T09:00`, end_datetime: `${day}T10:00` }]);
    await keepPlace(root, draw);
    assert.equal(cell().dataset.total, '1', 'reach: the new entry is counted');
    assert.equal(doc.activeElement, cell());
  });
});

test('the agenda column names its occurrence: the focus does not move on to "Delete" of another one (#3937)', async () => {
  const { keepPlace } = await import('../public/utils/keep-place.ts');
  const { showAgendaDetail } = await import('../public/pages/calendar/views/agenda.ts');
  const on = (/** @type {string} */ start) => ({ id: 9, title: 'Swim', start_datetime: start, recurrence_rule: 'FREQ=WEEKLY' });
  const [first, second] = /** @type {any[]} */ ([on('2035-05-02T09:00'), on('2035-05-09T09:00')]);
  await withCalendarPage({ view: 'agenda', cursor: '2035-05-02', events: [first, second] }, { get: async () => ({ data: [] }) }, async (doc) => {
    doc.body.insertAdjacentHTML('beforeend', '<div class="page"></div>');
    const root = doc.querySelector('.page');
    const draw = () => {
      root.replaceChildren();
      root.insertAdjacentHTML('beforeend', '<div class="split-view__body"></div>');
      const body = root.querySelector('.split-view__body');
      showAgendaDetail('9.2035-05-09', body);
      body.replaceChildren();
      body.insertAdjacentHTML('beforeend', '<button data-action="delete"></button>');
    };
    for (const [events, kept] of /** @type {Array<[any[], boolean]>} */ ([[[first, second], true], [[first], false]])) {
      calendar.localCalendarState.events = [first, second];
      draw();
      root.querySelector('button').focus();
      calendar.localCalendarState.events = events;
      await keepPlace(root, draw);
      assert.equal(doc.activeElement === root.querySelector('button'), kept, kept ? 'the same occurrence' : 'now another occurrence');
    }
  });
});
