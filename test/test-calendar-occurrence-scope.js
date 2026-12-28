/**
 * Modul: Die Reichweite einer Aenderung an einem Serientermin (#1284)
 * Zweck: Wer einen Termin einer lokalen Serie bearbeitet - etwa eine Person
 *        zuweist -, gab die Aenderung bis hierhin in aller Regel genau diesem
 *        einen Termin: „Gilt für" stand als Auswahl unter den
 *        Wiederholungsfeldern, vorbelegt mit „Nur diesen Termin", und wer oben
 *        die Person anhakte und speicherte, sah es nicht. Alle uebrigen Termine
 *        blieben ohne Person (grauer Punkt, kein Avatar). Der Server tat, was er
 *        sollte; die Falle lag in der Oberflaeche.
 *
 *        Entscheidung (Variante A): die Reichweite fragt erst das SPEICHERN ab,
 *        als eigener Dialog mit drei Knoepfen ohne Vorauswahl - derselbe Dialog,
 *        den das Loeschen stellt. Abbrechen fuehrt zurueck ins Formular, ohne
 *        etwas zu senden. Keine Frage, wenn nichts geaendert ist, bei einem
 *        Einzeltermin und bei einer Serie aus einem anderen Kalender.
 *
 *        GEMESSEN WIRD AM AUFRUFER. Das Formular geht ueber `wireEventForm`,
 *        den echten Verdrahter, und gespeichert wird per Klick auf den echten
 *        Speichern-Knopf; der Dialog entsteht aus dem Markup, das der Kalender
 *        schreibt, und wird von dessen eigener Verdrahtung beantwortet
 *        (test/calendar-scope-question.js). Heraus kommt, was an den Server
 *        GEHT. Gestubt sind nur die Modal-Huelle und das Lesen der
 *        Personenauswahl - beides nicht Gegenstand dieser Suite.
 * Ausfuehren: npm run test:calendar-occurrence-scope
 */
import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Die Stubs, die test/test-browser-loader.mjs ueber globalThis liest - mit den
 * Signaturen der echten Funktionen, die sie ersetzen.
 * @typedef {(path: string, body?: unknown) => Promise<unknown>} ApiCall
 * @typedef {Parameters<typeof import('../public/utils/undo-delete.ts').scheduleUndoableDelete>[0]} UndoOptions
 * @typedef {Required<Pick<UndoOptions, 'commit' | 'restore'>>} ScheduledDelete  was der Kalender dem Undo-Planer uebergibt
 * @typedef {{ recurrence_rule: string | null, valid_until: unknown }} RRuleValues
 * @typedef {object} LoaderStubs
 * @property {{ get?: ApiCall, post?: ApiCall, put?: ApiCall, patch?: ApiCall, delete?: ApiCall }} [__apiStub]
 * @property {(ask: () => Promise<unknown>) => Promise<unknown>} [__askOverModal]
 * @property {(...args: Parameters<typeof import('../public/rrule-ui.ts').bindRRuleEvents>) => unknown} [__bindRRuleEvents]
 * @property {(...args: Parameters<typeof import('../public/rrule-ui.ts').renderRRuleFields>) => string} [__renderRRuleFields]
 * @property {(options?: unknown) => unknown} [__closeModal]
 * @property {(message: string, options?: Parameters<typeof import('../public/components/modal/index.ts').confirmModal>[1]) => Promise<boolean>} [__confirmModal]
 * @property {(message: string, options?: unknown) => Promise<boolean>} [__confirmOverModal]
 * @property {(root: FakeEl, name: string) => number[]} [__getSelectedUserIds]
 * @property {(...args: Parameters<typeof import('../public/components/form-feedback.ts').reportFieldError>) => unknown} [__reportFieldError]
 * @property {() => void} [__refocusAfterRender]
 * @property {() => void} [__renderKeepingFocus]
 * @property {RRuleValues} [__rruleValues]
 * @property {(options: ScheduledDelete) => void} [__undoStub]
 */
const stubs = /** @type {LoaderStubs} */ (/** @type {unknown} */ (globalThis));

/** @type {Array<{ message: string, type?: string }>} */
const toasts = [];
globalThis.window = globalThis.window ?? {};
globalThis.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast: (message, type) => toasts.push({ message, type }) }));

const { __test: calendar } = await import('../public/pages/calendar/index.ts');
const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
const { nthWeekdayOf } = await import('../public/utils/nth-weekday.ts');
const { scopeQuestion, settles } = await import('./calendar-scope-question.js');
/** @typedef {import('../public/pages/calendar/event-form.ts').CalendarEventDetail} CalendarEventDetail */

// --------------------------------------------------------------------------
// Ein Formular-Doppel
//
// Kein jsdom (bewusst, siehe test/mini-dom.js). Das Doppel kann, was
// `wireEventForm` und `saveEvent` brauchen: Selektoren nach Tag, id, Klasse
// und Attribut, auch als Liste; Ereignisse, die nach oben laufen; und einen
// Klick, der die Rueckgabe seiner Listener abliefert, damit der Test auf das
// Speichern warten kann, das der Knopf ausloest.
// --------------------------------------------------------------------------

class FakeEl {
  constructor(tag, { id = null, classes = [], attrs = {}, type, value = '', checked = false } = {}) {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.classes = new Set(classes);
    this.attrs = { ...attrs };
    this.dataset = {};
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.checked = checked;
    this.type = type ?? (tag === 'select' ? 'select-one' : tag === 'textarea' ? 'textarea' : tag === 'input' ? 'text' : undefined);
    this.value = value;
    this.textContent = '';
    this.style = {};
    this.options = [];
    const el = this;
    this.classList = {
      add: (c) => el.classes.add(c),
      remove: (c) => el.classes.delete(c),
      contains: (c) => el.classes.has(c),
      toggle: (c, on) => ((on ?? !el.classes.has(c)) ? el.classes.add(c) : el.classes.delete(c)),
    };
  }

  append(child) { child.parent = this; this.children.push(child); return child; }
  appendChild(child) { return this.append(child); }
  replaceChildren(...nodes) { this.children = []; for (const n of nodes) this.append(n); }
  get lastElementChild() { return this.children.at(-1) ?? null; }

  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some((part) => this.matches(part.trim()));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classes.has(selector.slice(1));
    const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (attr) {
      if (!(attr[1] in this.attrs)) return false;
      return attr[2] === undefined || this.attrs[attr[1]] === attr[2];
    }
    if (/^[a-z]+$/.test(selector)) return this.tagName === selector.toUpperCase();
    const tagClass = /^([a-z]+)\.([\w-]+)$/.exec(selector);
    if (tagClass) return this.tagName === tagClass[1].toUpperCase() && this.classes.has(tagClass[2]);
    const classAttr = /^\.([\w-]+)\[([\w-]+)="([^"]*)"\]$/.exec(selector);
    if (classAttr) return this.classes.has(classAttr[1]) && this.attrs[classAttr[2]] === classAttr[3];
    return false;
  }

  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.matches(selector)) return node;
    return null;
  }

  querySelectorAll(/** @type {string} */ selector) {
    /** @type {FakeEl[]} */
    const found = [];
    const walk = (/** @type {FakeEl} */ node) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }

  contains(node) {
    for (let n = node; n; n = n.parent) if (n === this) return true;
    return false;
  }

  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }

  /** Ein Ereignis der Hand: am Ziel, dann aufwaerts. Liefert, was die Listener liefern. */
  dispatch(type) {
    const event = { type, target: this, preventDefault() {} };
    const results = [];
    for (let node = this; node; node = node.parent) {
      for (const fn of [...(node.listeners[type] ?? [])]) results.push(fn(event));
    }
    return results;
  }

  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
  removeAttribute(name) { delete this.attrs[name]; }
  focus() {}
}

// loadSyncTargets baut die Ziel-Optionen mit document.createElement.
globalThis.document = globalThis.document ?? { createElement: (tag) => new FakeEl(tag) };

// Die Personenauswahl liest im Original die angehakten Kaestchen ihres Widgets
// (components/user-multi-select.ts); der Loader stubt die Komponente, also
// liest der Test sie hier genauso.
stubs.__getSelectedUserIds = (root, name) => root
  .querySelectorAll(`[data-ms-input="${name}"]`)
  .filter((box) => box.checked)
  .map((box) => Number(box.value))
  .filter(Boolean);

// --------------------------------------------------------------------------
// Termine
// --------------------------------------------------------------------------

// Ein Termin einer lokalen Serie, wie die Leseroute ihn liefert: Serie 41,
// woechentlich ab 18.09., geoeffnet ist das Vorkommen am 02.10. Ohne Person -
// genau der Ausgangsstand aus #1284.
const OCCURRENCE = /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({
  id: 99,
  title: 'Training',
  series_id: 41,
  recurrence_id: '2026-10-02',
  is_local_recurring_series: true,
  can_override_occurrence: true,
  recurrence_rule: 'FREQ=WEEKLY',
  is_recurring_instance: 1,
  is_series_start: 0,
  start_datetime: '2026-10-02T09:00',
  end_datetime: '2026-10-02T10:00',
  all_day: 0,
  created_by: 1,
  assigned_users: [],
  reminder_owner_id: 41,
  reminder_anchor_start: '2026-09-18T09:00',
}));
const MASTER = {
  ...OCCURRENCE, id: 41, recurrence_id: null, is_recurring_instance: 0, is_series_start: 1,
  start_datetime: '2026-09-18T09:00', end_datetime: '2026-09-18T10:00',
};
const SINGLE = {
  id: 7, title: 'Zahnarzt', start_datetime: '2026-10-02T09:00', end_datetime: '2026-10-02T10:00',
  all_day: 0, created_by: 1, recurrence_rule: null, assigned_users: [],
};
// Eine Serie aus einem CalDAV-Kalender: Yuvomi kann sie nicht zerlegen, sie
// speichert wie bisher als Ganzes.
const EXTERNAL = {
  id: 55, title: 'Vereinstraining', series_id: 55, recurrence_id: '2026-10-02',
  recurrence_rule: 'FREQ=WEEKLY', is_local_recurring_series: false, external_source: 'caldav',
  calendar_ref_id: 3, start_datetime: '2026-10-02T18:00', end_datetime: '2026-10-02T19:30',
  all_day: 0, created_by: 1, assigned_users: [],
};
// Lokale Serie, an der dieser Nutzer keine Einzeltermine abspalten darf.
const RESTRICTED = { ...OCCURRENCE, can_override_occurrence: false, can_detach_occurrence: false };
// Lokale Serie mit Sync-Ziel: kein verknuepfter Einzeltermin, der alte Weg
// (Einzeltermin + Ausnahme) - die Frage gilt dort genauso.
const DETACH_ONLY = {
  ...OCCURRENCE, can_override_occurrence: false, can_detach_occurrence: true,
  target_caldav_account_id: 4, target_caldav_calendar_url: 'https://dav.test/family/',
};

const PEOPLE = [{ id: 2, name: 'Alex' }, { id: 3, name: 'Kim' }];

/**
 * Das Formular eines Termins, verdrahtet wie im Browser. `syncTargets`
 * beantwortet GET /calendar/sync-targets beim Verdrahten. `shown`: Beginn und
 * Ende, wie das Formular sie zeigt, wenn sie anders gespeichert sind.
 */
function openForm(event, { mode = /** @type {'create' | 'edit'} */ ('edit'), syncTargets = null, attachment = false, shown = [event.start_datetime, event.end_datetime] } = {}) {
  const panel = new FakeEl('div');
  const add = (tag, id, props = {}, parent = panel) => parent.append(new FakeEl(tag, { id, ...props }));
  add('input', 'modal-title', { value: event.title });
  add('input', 'modal-allday', { type: 'checkbox', checked: !!event.all_day });
  add('div', 'time-fields');
  add('div', 'allday-fields');
  add('input', 'modal-start-date', { value: shown[0].slice(0, 10) });
  add('input', 'modal-start-time', { value: shown[0].slice(11, 16) });
  add('input', 'modal-end-date', { value: shown[1].slice(0, 10) });
  add('input', 'modal-end-time', { value: shown[1].slice(11, 16) });
  add('input', 'modal-allday-start', { value: event.start_datetime.slice(0, 10) });
  add('input', 'modal-allday-end', { value: event.end_datetime.slice(0, 10) });
  add('input', 'modal-location', { value: event.location ?? '' });
  add('textarea', 'modal-description', { value: event.description ?? '' });
  add('input', 'modal-icon', { type: 'hidden', value: 'calendar' });
  add('select', 'modal-visibility', { value: 'all' });
  add('input', 'modal-countdown', { type: 'checkbox' });
  // Das Ende-Feld der Wiederholung: hier meldet das Speichern ein Serienende vor dem Start.
  add('input', 'event-rrule-until', { value: '' });

  // Farbwahl: der Erben-Swatch und eine eigene Farbe, als role="radio" mit
  // aria-checked wie im Dialog - seit R24 E6 im geteilten Farbwaehler
  // (utils/color-picker.ts), der am Traeger `[data-color-picker]` horcht.
  const picker = add('div', 'event-color-picker', { attrs: { 'data-color-picker': '' } });
  for (const color of ['', '#FF9500']) {
    const swatch = add('button', null, { classes: ['color-swatch'], attrs: { role: 'radio', 'aria-checked': 'false' } }, picker);
    swatch.dataset.color = color;
  }

  // Personenauswahl: je Person ein Kaestchen, wie components/user-multi-select.ts.
  const ms = add('div', null, { classes: ['user-ms'], attrs: { 'data-ms-name': 'cal_assigned' } });
  const assigned = new Set((event.assigned_users ?? []).map((u) => u.id));
  for (const person of PEOPLE) {
    add('input', null, {
      type: 'checkbox', value: String(person.id), checked: assigned.has(person.id),
      classes: ['user-ms__checkbox'], attrs: { 'data-ms-input': 'cal_assigned' },
    }, ms);
  }

  if (syncTargets) add('select', 'event-sync-target');
  if (attachment) {
    add('div', 'modal-selected-attachment');
    add('button', 'modal-remove-attachment');
  }

  // Erinnerungen: aus, keine Zeilen - der Termin hat keine.
  add('input', 'modal-reminder-toggle', { type: 'checkbox' });
  const fields = add('div', 'modal-reminder-fields');
  add('div', 'modal-reminder-rows', {}, fields);

  add('button', 'modal-cancel');
  add('button', 'modal-save');

  stubs.__apiStub = syncTargets
    ? { get: async (path) => (path === '/calendar/sync-targets' ? { data: syncTargets } : { data: [] }) }
    : undefined;
  calendar.wireEventForm(/** @type {HTMLElement} */ (/** @type {unknown} */ (panel)), { mode, event: { ...event, attachment_name: attachment ? 'plan.pdf' : null }, reminder: [] });
  delete stubs.__apiStub;
  return panel;
}

const personBox = (panel, id) => panel
  .querySelectorAll('[data-ms-input="cal_assigned"]')
  .find((box) => box.value === String(id));

/** Die Hand an einem Kaestchen oder Feld. */
function userChecks(box, checked = true) {
  box.checked = checked;
  box.dispatch('change');
}
function userTypes(el, value) {
  el.value = value;
  el.dispatch('input');
}

/**
 * Klickt „Speichern" und gibt zurueck, was geschah: die Anfragen an den
 * Server, die Dialoge, die dabei aufgingen, und ein Protokoll aus Frage,
 * Antwort und Schliessen - in der Reihenfolge, in der es passierte.
 *
 * Nach den Anfragen rendert `saveEvent` die Ansicht neu, und die gibt es in
 * dieser Suite nicht - das endet in einem Fehler-Toast. Er ist ein Artefakt der
 * Umgebung; gemessen werden die Anfragen, und die liegen alle davor.
 */
/**
 * @typedef {ReturnType<typeof scopeQuestion>['dialogs']} ScopeDialogs
 * @param {FakeEl} panel
 * @param {{ recurrence_rule?: string | null }} event
 * @param {{ answer?: string, whileOpen?: ((seen: { calls: unknown[], log: unknown[][], dialogs: ScopeDialogs }) => unknown) | null, rrule?: RRuleValues | null, master?: Record<string, unknown> }} [opts]
 */
async function clickSave(panel, event, { answer, whileOpen = null, rrule = null, master = MASTER } = {}) {
  const calls = [];
  const log = [];
  stubs.__apiStub = {
    get: async (path) => {
      calls.push({ method: 'get', path });
      if (path === `/calendar/${MASTER.id}`) return { data: master };
      return { data: [] };
    },
    post: async (path, body) => { calls.push({ method: 'post', path, body }); return { data: { id: 500 } }; },
    put: async (path, body) => {
      calls.push({ method: 'put', path, body });
      const id = /^\/calendar\/(\d+)/.exec(path)?.[1];
      return { data: id ? { ...event, id: Number(id) } : [] };
    },
    patch: async (path, body) => { calls.push({ method: 'patch', path, body }); return { data: null }; },
    delete: async (path) => { calls.push({ method: 'delete', path }); return { data: null }; },
  };
  stubs.__rruleValues = rrule ?? { recurrence_rule: event.recurrence_rule ?? null, valid_until: true };
  stubs.__closeModal = (options) => log.push(['close', options ?? {}]);
  stubs.__askOverModal = async (ask) => {
    log.push(['ask']);
    const choice = await ask();
    log.push(['answer', choice]);
    return choice;
  };
  stubs.__confirmOverModal = async (title) => { log.push(['confirm', title]); return true; };
  const question = scopeQuestion(answer);
  try {
    const running = Promise.all(panel.querySelector('#modal-save').dispatch('click'));
    if (whileOpen) {
      // Einen Umlauf warten: alles, was vor der Antwort geschehen kann, ist dann geschehen.
      await new Promise((resolve) => setImmediate(resolve));
      await whileOpen({ calls, log, dialogs: question.dialogs });
    }
    await settles(running, 'Speichern');
  } finally {
    question.uninstall();
    for (const hook of ['__apiStub', '__rruleValues', '__closeModal', '__askOverModal', '__confirmOverModal']) {
      delete globalThis[hook];
    }
  }
  return { calls, log, dialogs: question.dialogs, writes: calls.filter((c) => c.method !== 'get') };
}

/** Schloss das Speichern das Formular? Der Dialog schliesst sich selbst - das zaehlt nicht. */
const formClosed = (log) => {
  const afterQuestion = log.findLastIndex((entry) => entry[0] === 'answer');
  return log.slice(afterQuestion + 1).some((entry) => entry[0] === 'close');
};

// --------------------------------------------------------------------------
// Der Fall aus #1284
// --------------------------------------------------------------------------

test('#1284: Person an einem Serientermin geaendert - ohne Wahl geht NICHTS an den Server', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const { dialogs, writes } = await clickSave(panel, OCCURRENCE, {
    whileOpen: async ({ calls, dialogs: open }) => {
      assert.deepEqual(calls, [], 'solange die Frage offen ist, geht keine Anfrage raus - auch kein Vorkommen');
      assert.equal(open.length, 1, 'das Speichern stellt die Frage');
      open[0].respond('series');
    },
  });
  assert.equal(dialogs.length, 1);
  assert.ok(writes.length > 0, 'nach der Wahl wird gespeichert');
});

test('Wahl „Ganze Serie": die Person geht an die Serie, nicht an einen Einzeltermin', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const { writes, log } = await clickSave(panel, OCCURRENCE, { answer: 'series' });
  const put = writes.find((c) => c.method === 'put' && c.path === '/calendar/41');
  assert.ok(put, 'die Serie wurde gespeichert');
  assert.deepEqual(put.body.assigned_to, [2], 'mit der Person');
  assert.equal(put.body.start_datetime, '2026-09-18T09:00', 'am Serienbeginn, nicht am geoeffneten Termin');
  assert.equal(writes.some((c) => c.path.includes('/occurrences/')), false, 'kein Einzeltermin');
  assert.ok(formClosed(log), 'danach schliesst das Formular');
});

test('whole series, monthly on a weekday: the stored rule says which month it starts in (#2876)', async () => {
  // Start 18 November, "third Sunday": the first occurrence is 20 December. Moved to the 27th the
  // series starts there, not on 22 November.
  const recurrence_rule = 'FREQ=MONTHLY;BYDAY=3SU';
  const event = { ...OCCURRENCE, recurrence_rule, recurrence_id: '2026-12-20', start_datetime: '2026-12-20T09:00', end_datetime: '2026-12-20T10:00' };
  const master = { ...MASTER, recurrence_rule, start_datetime: '2026-11-18T09:00', end_datetime: '2026-11-18T10:00' };
  const panel = openForm(event);
  for (const field of ['start', 'end']) userTypes(panel.querySelector(`#modal-${field}-date`), '2026-12-27');
  const { writes } = await clickSave(panel, event, {
    answer: 'series', master, rrule: { recurrence_rule: 'FREQ=MONTHLY;BYDAY=4SU', valid_until: true },
  });
  const put = writes.find((c) => c.method === 'put' && c.path === '/calendar/41');
  assert.equal(put?.body.start_datetime, '2026-12-27T09:00');
});

test('a series with its own zone: form and save count the weekday there (#2876)', async () => {
  // 2026-02-16T04:30Z: third Sunday 23:30 in New York, Monday 05:30 for a household in Berlin.
  setDisplayTimeZone('Europe/Berlin');
  /** @type {any} */
  const g = globalThis;
  try {
    const recurrence_rule = 'FREQ=MONTHLY;BYDAY=3SU';
    const tzid = 'America/New_York';
    const event = { ...OCCURRENCE, recurrence_rule, tzid, recurrence_id: '2026-02-16T04:30:00Z', start_datetime: '2026-02-16T04:30:00Z', end_datetime: '2026-02-16T05:30:00Z' };
    const master = { ...MASTER, recurrence_rule, tzid, start_datetime: '2026-01-19T04:30:00Z', end_datetime: '2026-01-19T05:30:00Z' };
    /** @type {any} */
    let rendered;
    /** @type {any} */
    let bound;
    let refreshed = 0;
    g.__renderRRuleFields = (/** @type {any[]} */ ...args) => { rendered = args[2]; return ''; };
    g.__bindRRuleEvents = (/** @type {any[]} */ ...args) => {
      bound = args[2];
      return { refreshMonthdayHint() {}, refreshStartDate() { refreshed += 1; } };
    };
    calendar.buildEventModalContent({ mode: 'edit', event });
    const panel = openForm(event);
    const time = panel.querySelector('#modal-start-time');
    userTypes(time, '05:30');
    userTypes(panel.querySelector('#modal-end-time'), '06:30');
    assert.deepEqual([rendered.startDate, rendered.ruleDate], ['2026-02-16', '2026-02-15']);
    assert.equal(bound.getRuleDate(), '2026-02-15');
    userTypes(time, '06:30');
    time.dispatch('change');
    assert.equal(bound.getRuleDate(), '2026-02-16', '00:30 on Monday in New York');
    assert.ok(refreshed > 0, 'a changed time can change the day');
    userTypes(time, '05:30');
    for (const field of ['start', 'end']) userTypes(panel.querySelector(`#modal-${field}-date`), '2026-02-23');
    const { writes } = await clickSave(panel, event, {
      answer: 'series', master, rrule: { recurrence_rule: 'FREQ=MONTHLY;BYDAY=4SU', valid_until: true },
    });
    const put = writes.find((c) => c.method === 'put' && c.path === '/calendar/41');
    assert.equal(put?.body.start_datetime, '2026-01-26T05:30', 'fourth Sunday of January in New York');
  } finally {
    delete g.__renderRRuleFields;
    delete g.__bindRRuleEvents;
    setDisplayTimeZone(null);
  }
});

test('whole series through the night of a clock change: the end keeps its time (#3918)', async () => {
  // Saturday 23:00 to Sunday 07:00; on 25 October that night is an hour longer.
  const event = { ...OCCURRENCE, recurrence_id: '2026-10-24', start_datetime: '2026-10-24T23:00', end_datetime: '2026-10-25T07:00' };
  const master = { ...MASTER, start_datetime: '2026-09-12T23:00', end_datetime: '2026-09-13T07:00' };
  const panel = openForm(event);
  userChecks(personBox(panel, 2));
  const { writes } = await clickSave(panel, event, { answer: 'series', master });
  const put = writes.find((c) => c.method === 'put' && c.path === '/calendar/41');
  assert.deepEqual([put?.body.start_datetime, put?.body.end_datetime], ['2026-09-12T23:00', '2026-09-13T07:00']);
});

test('whole series from a night the server shows an hour short: the end of the series stays, a typed one counts (#3918)', async () => {
  // With the server in the zone of the household the occurrence keeps eight elapsed hours and ends at 06:00.
  const event = { ...OCCURRENCE, recurrence_id: '2026-10-24', start_datetime: '2026-10-24T23:00', end_datetime: '2026-10-25T06:00' };
  const master = { ...MASTER, start_datetime: '2026-09-12T23:00', end_datetime: '2026-09-13T07:00' };
  for (const [typed, expected] of [[null, '2026-09-13T07:00'], ['08:30', '2026-09-13T08:30']]) {
    const panel = openForm(event);
    userChecks(personBox(panel, 2));
    if (typed) userTypes(panel.querySelector('#modal-end-time'), typed);
    const { writes } = await clickSave(panel, event, { answer: 'series', master });
    const put = writes.find((c) => c.method === 'put' && c.path === '/calendar/41');
    assert.deepEqual([put?.body.start_datetime, put?.body.end_datetime], ['2026-09-12T23:00', expected], String(typed));
  }
});

test('Wahl „Nur diesen Termin": genau dieser Termin, mit der Person', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const { writes } = await clickSave(panel, OCCURRENCE, { answer: 'this' });
  const put = writes.find((c) => c.method === 'put');
  assert.equal(put?.path, '/calendar/41/occurrences/2026-10-02');
  assert.deepEqual(put.body.assigned_to, [2]);
  assert.equal(writes.some((c) => c.path === '/calendar/41'), false, 'die Serie bleibt unberuehrt');
});

/**
 * Opens an event form with the rrule widget stubbed to capture rendered opts and bound callbacks.
 * @param {any} event
 * @param {{ mode?: 'create' | 'edit', displayZone?: string | null, shownDate?: string, shownTime?: string }} [options]
 */
function captureRRuleForEvent(event, { mode = 'edit', displayZone = null, shownDate, shownTime } = {}) {
  setDisplayTimeZone(displayZone);
  /** @type {any} */
  const g = globalThis;
  /** @type {any} */
  let rendered;
  /** @type {any} */
  let bound;
  let refreshed = 0;
  try {
    g.__renderRRuleFields = (/** @type {any[]} */ ...args) => { rendered = args[2]; return ''; };
    g.__bindRRuleEvents = (/** @type {any[]} */ ...args) => {
      bound = args[2];
      return { refreshMonthdayHint() {}, refreshStartDate() { refreshed += 1; } };
    };
    calendar.buildEventModalContent({ mode, event });
    // The fields stand on the display clock from the start; every case lasts an hour.
    const shown = shownDate && shownTime
      ? [`${shownDate}T${shownTime}`, new Date(Date.parse(`${shownDate}T${shownTime}Z`) + 3600000).toISOString().slice(0, 16)] : undefined;
    const panel = openForm(event, { mode, shown });
    const dateInput = panel.querySelector('#modal-start-date');
    const timeInput = panel.querySelector('#modal-start-time');
    const countRefreshes = () => refreshed;
    return { rendered, bound, panel, dateInput, timeInput, countRefreshes };
  } finally {
    delete g.__renderRRuleFields;
    delete g.__bindRRuleEvents;
  }
}

/** A series read from a calendar server: the save leaves out times nobody changed. */
const SYNCED = { ...OCCURRENCE, is_local_recurring_series: false, external_source: 'caldav' };

/** @param {string} start_datetime @param {string} end_datetime @param {object} rest */
const monthly = (start_datetime, end_datetime, rest) => ({ ...SYNCED, recurrence_rule: 'FREQ=MONTHLY', start_datetime, end_datetime, ...rest });

const nthCode = (/** @type {string} */ key) => {
  const nth = nthWeekdayOf(key);
  return nth ? `${nth.ordinal}${nth.weekday}` : null;
};

test('synced UTC series without tzid: nth weekday counts in UTC until the times are changed (#3920)', () => {
  try {
    // Crossing midnight forward: 2026-02-15T23:30:00Z is Sunday Feb 15 in UTC, Monday Feb 16 00:30 in Berlin.
    for (const tzid of ['', null]) {
      const event = monthly('2026-02-15T23:30:00Z', '2026-02-16T00:30:00Z', { tzid });
      const form = captureRRuleForEvent(event, { displayZone: 'Europe/Berlin', shownDate: '2026-02-16', shownTime: '00:30' });
      assert.deepEqual([form.rendered.startDate, form.rendered.ruleDate], ['2026-02-16', '2026-02-15']);
      assert.equal(nthCode(form.rendered.ruleDate), '3SU');
      assert.equal(form.bound.getRuleDate(), '2026-02-15');
      assert.equal(nthCode(form.bound.getRuleDate()), '3SU');

      // A moved start is stored without an offset (PUT writes wall time), and
      // the server then repeats on the day the form shows.
      const before = form.countRefreshes();
      userTypes(form.dateInput, '2026-02-23');
      form.dateInput.dispatch('change');
      assert.equal(form.bound.getRuleDate(), '2026-02-23');
      assert.equal(nthCode(form.bound.getRuleDate()), '4MO');
      assert.ok(form.countRefreshes() > before);

      // Back at the stored time nothing is sent, and UTC counts again.
      userTypes(form.dateInput, '2026-02-16');
      form.dateInput.dispatch('change');
      assert.equal(form.bound.getRuleDate(), '2026-02-15');

      // Start and end are sent together, so a new end alone counts as well.
      const again = form.countRefreshes();
      const end = form.panel.querySelector('#modal-end-time');
      userTypes(end, '03:00');
      end.dispatch('change');
      assert.equal(form.bound.getRuleDate(), '2026-02-16');
      assert.ok(form.countRefreshes() > again);
    }

    // Crossing midnight backward: 2026-02-16T01:30:00Z is Monday Feb 16 in UTC, Sunday Feb 15 20:30 in New York.
    const nyEvent = monthly('2026-02-16T01:30:00Z', '2026-02-16T02:30:00Z', { tzid: null });
    const nyForm = captureRRuleForEvent(nyEvent, { displayZone: 'America/New_York', shownDate: '2026-02-15', shownTime: '20:30' });
    assert.deepEqual([nyForm.rendered.startDate, nyForm.rendered.ruleDate], ['2026-02-15', '2026-02-16']);
    assert.equal(nthCode(nyForm.rendered.ruleDate), '3MO');
    assert.equal(nyForm.bound.getRuleDate(), '2026-02-16');
    userTypes(nyForm.timeInput, '18:30');
    assert.equal(nyForm.bound.getRuleDate(), '2026-02-15', 'Sunday, as the form shows it');
    assert.equal(nthCode(nyForm.bound.getRuleDate()), '3SU');
  } finally {
    setDisplayTimeZone(null);
  }
});

test('synced UTC series without tzid: month and year boundaries follow UTC (#3920)', () => {
  try {
    // 2026-02-28T23:30:00Z: Saturday Feb 28 in UTC (4SA), Sunday Mar 1 00:30 in Berlin (1SU).
    const monthEvent = monthly('2026-02-28T23:30:00Z', '2026-03-01T00:30:00Z', { tzid: '' });
    const monthForm = captureRRuleForEvent(monthEvent, { displayZone: 'Europe/Berlin', shownDate: '2026-03-01', shownTime: '00:30' });
    assert.deepEqual([monthForm.rendered.startDate, monthForm.rendered.ruleDate], ['2026-03-01', '2026-02-28']);
    assert.equal(nthCode(monthForm.rendered.ruleDate), '4SA');
    assert.equal(monthForm.bound.getRuleDate(), '2026-02-28');
    userTypes(monthForm.timeInput, '01:30');
    assert.equal(monthForm.bound.getRuleDate(), '2026-03-01');
    assert.equal(nthCode(monthForm.bound.getRuleDate()), '1SU');

    // 2026-12-31T23:30:00Z: Thursday Dec 31 in UTC (-1TH), Friday Jan 1 00:30 in Berlin (1FR).
    const yearEvent = monthly('2026-12-31T23:30:00Z', '2027-01-01T00:30:00Z', { tzid: null });
    const yearForm = captureRRuleForEvent(yearEvent, { displayZone: 'Europe/Berlin', shownDate: '2027-01-01', shownTime: '00:30' });
    assert.deepEqual([yearForm.rendered.startDate, yearForm.rendered.ruleDate], ['2027-01-01', '2026-12-31']);
    assert.equal(nthCode(yearForm.rendered.ruleDate), '-1TH');
    assert.equal(yearForm.bound.getRuleDate(), '2026-12-31');
  } finally {
    setDisplayTimeZone(null);
  }
});

test('synced offset and invalid tzid match occurrenceClock(); local, all-day and copies stay untouched (#3920)', () => {
  try {
    // Non-Z offset without tzid repeats on its written offset date (server uses startText.slice(0, 10)).
    const offsetEvent = monthly('2026-02-16T00:30:00+01:00', '2026-02-16T01:30:00+01:00', { tzid: '' });
    const offsetForm = captureRRuleForEvent(offsetEvent, { displayZone: 'America/New_York', shownDate: '2026-02-15', shownTime: '18:30' });
    assert.deepEqual([offsetForm.rendered.startDate, offsetForm.rendered.ruleDate], ['2026-02-15', '2026-02-16']);
    assert.equal(offsetForm.bound.getRuleDate(), '2026-02-16');

    // Compact +0000 offset without tzid counts in UTC.
    const compactUtc = monthly('2026-02-15T23:30:00+0000', '2026-02-16T00:30:00+0000', { tzid: null });
    const compactForm = captureRRuleForEvent(compactUtc, { displayZone: 'Europe/Berlin', shownDate: '2026-02-16', shownTime: '00:30' });
    assert.equal(compactForm.rendered.ruleDate, '2026-02-15');
    assert.equal(compactForm.bound.getRuleDate(), '2026-02-15');

    // Invalid tzid falls back to UTC in occurrenceClock().
    const invalidTzUtc = monthly('2026-02-15T23:30:00Z', '2026-02-16T00:30:00Z', { tzid: 'Not/A_Zone' });
    const invalidUtcForm = captureRRuleForEvent(invalidTzUtc, { displayZone: 'Europe/Berlin', shownDate: '2026-02-16', shownTime: '00:30' });
    assert.equal(invalidUtcForm.rendered.ruleDate, '2026-02-15');
    assert.equal(invalidUtcForm.bound.getRuleDate(), '2026-02-15');

    // Invalid tzid with naive start converts in household zone to UTC instant, then falls back to UTC date.
    const invalidTzNaive = monthly('2026-02-16T00:30', '2026-02-16T01:30', { tzid: 'Not/A_Zone' });
    // The zone of the series outlives a new time, an unreadable one too: it still counts in UTC.
    userTypes(invalidUtcForm.dateInput, '2026-02-23');
    assert.equal(invalidUtcForm.bound.getRuleDate(), '2026-02-22');
    const invalidNaiveForm = captureRRuleForEvent(invalidTzNaive, { displayZone: 'Europe/Berlin', shownDate: '2026-02-16', shownTime: '00:30' });
    assert.equal(invalidNaiveForm.rendered.ruleDate, '2026-02-15');
    assert.equal(invalidNaiveForm.bound.getRuleDate(), '2026-02-15');

    // Local floating event stays on the display clock.
    const localEvent = monthly('2026-02-16T00:30', '2026-02-16T01:30', { tzid: null });
    const localForm = captureRRuleForEvent(localEvent, { displayZone: 'Europe/Berlin', shownDate: '2026-02-16', shownTime: '00:30' });
    assert.deepEqual([localForm.rendered.startDate, localForm.rendered.ruleDate], ['2026-02-16', '2026-02-16']);
    assert.equal(localForm.bound.getRuleDate(), '2026-02-16');

    // All-day event keeps its own date.
    const allDayEvent = monthly('2026-02-16', '2026-02-16', { tzid: null, all_day: 1 });
    const allDayForm = captureRRuleForEvent(allDayEvent, { displayZone: 'Europe/Berlin' });
    assert.deepEqual([allDayForm.rendered.startDate, allDayForm.rendered.ruleDate], ['2026-02-16', '2026-02-16']);
    assert.equal(allDayForm.bound.getRuleDate(), '2026-02-16');

    // Duplicating a synced UTC series creates a local event, so it uses the display date.
    const copyEvent = monthly('2026-02-15T23:30:00Z', '2026-02-16T00:30:00Z', { tzid: null });
    const copyForm = captureRRuleForEvent(copyEvent, { mode: 'create', displayZone: 'Europe/Berlin', shownDate: '2026-02-16', shownTime: '00:30' });
    assert.deepEqual([copyForm.rendered.startDate, copyForm.rendered.ruleDate], ['2026-02-16', '2026-02-16']);
    assert.equal(copyForm.bound.getRuleDate(), '2026-02-16');
  } finally {
    setDisplayTimeZone(null);
  }
});

test('synced UTC series without tzid follows process TZ when no display zone is set (#3920)', () => {
  const processZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (processZone === 'UTC') return;
  const event = processZone === 'America/New_York'
    ? { ...SYNCED, recurrence_rule: 'FREQ=MONTHLY', tzid: '', start_datetime: '2026-02-16T01:30:00Z', end_datetime: '2026-02-16T02:30:00Z' }
    : { ...SYNCED, recurrence_rule: 'FREQ=MONTHLY', tzid: '', start_datetime: '2026-02-15T23:30:00Z', end_datetime: '2026-02-16T00:30:00Z' };
  const [shownDate, shownTime, expectedRuleDate, expectedCode] = processZone === 'America/New_York'
    ? ['2026-02-15', '20:30', '2026-02-16', '3MO']
    : ['2026-02-16', '00:30', '2026-02-15', '3SU'];
  const form = captureRRuleForEvent(event, { displayZone: null, shownDate, shownTime });
  assert.equal(form.rendered.startDate, shownDate);
  assert.equal(form.rendered.ruleDate, expectedRuleDate);
  assert.equal(nthCode(form.rendered.ruleDate), expectedCode);
  assert.equal(form.bound.getRuleDate(), expectedRuleDate);
});

test('a series of our own stored in UTC counts on the day of the form: its save always sends the times (#3920)', () => {
  try {
    const event = {
      ...OCCURRENCE, recurrence_rule: 'FREQ=MONTHLY', tzid: null,
      start_datetime: '2026-02-15T23:30:00Z', end_datetime: '2026-02-16T00:30:00Z',
    };
    const form = captureRRuleForEvent(event, { displayZone: 'Europe/Berlin', shownDate: '2026-02-16', shownTime: '00:30' });
    assert.deepEqual([form.rendered.ruleDate, form.bound.getRuleDate()], ['2026-02-16', '2026-02-16']);
  } finally {
    setDisplayTimeZone(null);
  }
});

test('Wahl „Diesen und folgende": der Schnitt ab diesem Termin', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 3));
  const { writes } = await clickSave(panel, OCCURRENCE, { answer: 'following' });
  const put = writes.find((c) => c.method === 'put');
  assert.equal(put?.path, '/calendar/41/occurrences/2026-10-02/following');
  assert.deepEqual(put.body.assigned_to, [3]);
});

test('Abbrechen: nichts gesendet, das Formular bleibt offen und bedienbar', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const { calls, log } = await clickSave(panel, OCCURRENCE, { answer: 'cancel' });
  assert.deepEqual(calls, [], 'keine Anfrage');
  assert.deepEqual(log.map(([kind]) => kind), ['ask', 'close', 'answer'],
    'nur der Dialog schliesst sich - das Formular nicht');
  assert.equal(formClosed(log), false);
  assert.equal(panel.querySelector('#modal-save').disabled, false, 'Speichern ist wieder frei');
  assert.equal(personBox(panel, 2).checked, true, 'die Eingabe ist noch da');
});

test('Escape, X oder Overlay sind Abbrechen', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const { calls, log } = await clickSave(panel, OCCURRENCE, { answer: 'dismiss' });
  assert.deepEqual(calls, []);
  assert.equal(formClosed(log), false);
});

test('nach dem Abbrechen fragt das naechste Speichern erneut - und speichert dann', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  await clickSave(panel, OCCURRENCE, { answer: 'cancel' });
  const { dialogs, writes } = await clickSave(panel, OCCURRENCE, { answer: 'series' });
  assert.equal(dialogs.length, 1, 'die Frage kommt wieder, sie ist nicht gemerkt');
  assert.deepEqual(writes.find((c) => c.path === '/calendar/41')?.body.assigned_to, [2]);
});

test('die Frage steht UEBER dem Formular, sie ersetzt es nicht', async () => {
  // openModal allein raeumt ein offenes Modal weg (kein Stapeln). Ohne
  // askOverModal verloere das Abbrechen die Eingaben, statt dorthin
  // zurueckzufuehren.
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const { log, dialogs } = await clickSave(panel, OCCURRENCE, { answer: 'this' });
  assert.equal(log[0][0], 'ask', 'der Dialog geht ueber askOverModal auf');
  assert.equal(dialogs.length, 1);
});

test('der Dialog: drei Knoepfe ohne Vorauswahl, eine Gruppe mit Namen, Abbrechen', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const { dialogs } = await clickSave(panel, OCCURRENCE, { answer: 'cancel' });
  const { options, buttons } = dialogs[0];
  assert.equal(options.title, 'calendar.saveRecurringTitle');
  const choices = buttons.filter((b) => 'data-scope' in b.attrs);
  assert.deepEqual(choices.map((b) => [b.attrs['data-scope'], b.label]), [
    ['this', 'calendar.recurringScopeThis'],
    ['following', 'calendar.recurringScopeFollowing'],
    ['series', 'calendar.recurringScopeSeries'],
  ]);
  // Keine Antwort ist vorgegeben: kein Knopf traegt ein anderes Gewicht als
  // die anderen, keiner ist vorgewaehlt oder bekommt den Fokus.
  assert.equal(new Set(choices.map((b) => b.attrs.class)).size, 1, 'alle drei Knoepfe sehen gleich aus');
  assert.ok(choices.every((b) => b.attrs.type === 'button'));
  assert.doesNotMatch(options.content, /\b(selected|checked|autofocus|aria-pressed)\b|btn--primary/);
  assert.doesNotMatch(options.content, /<select\b/, 'kein Select - Knoepfe');
  const group = /role="group" aria-labelledby="([^"]+)"/.exec(options.content);
  assert.ok(group, 'die Knoepfe stehen in einer benannten Gruppe');
  assert.match(options.content, new RegExp(`id="${group[1]}">calendar\\.recurringScopeLabel<`));
  assert.equal(buttons.find((b) => b.id === 'recurring-scope-cancel')?.label, 'common.cancel');
});

// --------------------------------------------------------------------------
// Wo die Frage NICHT kommt
// --------------------------------------------------------------------------

test('nichts geaendert: keine Frage, keine Anfrage - das Speichern schliesst nur', async () => {
  const panel = openForm(OCCURRENCE);
  const { calls, log, dialogs } = await clickSave(panel, OCCURRENCE, { answer: 'this' });
  assert.equal(dialogs.length, 0, 'keine Frage');
  assert.deepEqual(calls, [], 'und kein Einzeltermin, der nur den Stand der Serie kopiert');
  // context: nur DIESER Dialog geht zu, festgehalten vor der Rueckfrage (#1997).
  assert.deepEqual(log, [['close', { force: true, context: 'test-modal-context' }]], 'das Formular geht zu');
});

test('geaendert und zurueckgestellt ist nicht geaendert', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  userChecks(personBox(panel, 2), false);
  userTypes(panel.querySelector('#modal-title'), 'Training!');
  userTypes(panel.querySelector('#modal-title'), 'Training');
  const { dialogs, calls } = await clickSave(panel, OCCURRENCE, { answer: 'this' });
  assert.equal(dialogs.length, 0);
  assert.deepEqual(calls, []);
});

test('jedes Bedienelement zaehlt: Text, Farbe (aria-checked), Anhang', async () => {
  const title = openForm(OCCURRENCE);
  userTypes(title.querySelector('#modal-title'), 'Training (Halle 2)');
  assert.equal((await clickSave(title, OCCURRENCE, { answer: 'cancel' })).dialogs.length, 1, 'Titel');

  const color = openForm(OCCURRENCE);
  color.querySelectorAll('.color-swatch')[1].dispatch('click');
  assert.equal((await clickSave(color, OCCURRENCE, { answer: 'cancel' })).dialogs.length, 1, 'Farbe');

  const file = openForm(OCCURRENCE, { attachment: true });
  file.querySelector('#modal-remove-attachment').dispatch('click');
  assert.equal((await clickSave(file, OCCURRENCE, { answer: 'cancel' })).dialogs.length, 1, 'Anhang entfernt');
});

test('ohne Ausgangsstand wird gefragt, nicht still geschlossen', async () => {
  // Ein Formular, das nie durch wireEventForm lief, hat keinen Vergleichswert.
  // „Nichts geaendert" laesst sich dann nicht belegen - also die Frage.
  const panel = openForm(OCCURRENCE);
  const unwired = new FakeEl('div');
  for (const child of [...panel.children]) unwired.append(child);
  const question = scopeQuestion('cancel');
  try {
    await settles(calendar.saveEvent(/** @type {HTMLElement} */ (/** @type {unknown} */ (unwired)), 'edit', OCCURRENCE, [], null), 'Speichern');
  } finally {
    question.uninstall();
  }
  assert.equal(question.dialogs.length, 1);
});

test('das nachgeladene Sync-Ziel ist Ausgangsstand, keine Aenderung', async () => {
  // loadSyncTargets stellt das bestehende Ziel erst nach dem Laden ein. Ohne
  // dass das in den Ausgangsstand eingeht, fragte jedes Speichern eines
  // unveraenderten Termins mit Sync-Ziel.
  const panel = openForm(DETACH_ONLY, {
    syncTargets: { caldav: [{ accountId: 4, accountName: 'Familie', calendarUrl: 'https://dav.test/family/', calendarName: 'Familie' }] },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(panel.querySelector('#event-sync-target').value, 'caldav:4|https://dav.test/family/',
    'das Ziel ist geladen und eingestellt');
  const { dialogs, calls } = await clickSave(panel, DETACH_ONLY, { answer: 'this' });
  assert.equal(dialogs.length, 0);
  assert.deepEqual(calls, []);
});

test('Einzeltermin: keine Frage, gespeichert wie bisher (Regression)', async () => {
  const panel = openForm(SINGLE);
  userChecks(personBox(panel, 2));
  const { dialogs, writes } = await clickSave(panel, SINGLE, { answer: 'this' });
  assert.equal(dialogs.length, 0);
  assert.equal(writes.find((c) => c.method === 'put')?.path, '/calendar/7');
  assert.deepEqual(writes.find((c) => c.method === 'put').body.assigned_to, [2]);
});

test('Einzeltermin ohne Aenderung speichert weiter wie bisher (Regression)', async () => {
  const panel = openForm(SINGLE);
  const { dialogs, writes } = await clickSave(panel, SINGLE, { answer: 'this' });
  assert.equal(dialogs.length, 0);
  assert.equal(writes.find((c) => c.method === 'put')?.path, '/calendar/7');
});

test('Serie aus einem anderen Kalender: keine Frage, die ganze Serie wie bisher (Regression)', async () => {
  const panel = openForm(EXTERNAL);
  userChecks(personBox(panel, 2));
  const { dialogs, writes } = await clickSave(panel, EXTERNAL, { answer: 'this' });
  assert.equal(dialogs.length, 0);
  const put = writes.find((c) => c.method === 'put');
  assert.equal(put?.path, '/calendar/55');
  assert.deepEqual(put.body.assigned_to, [2]);
});

test('lokale Serie ohne Recht auf Einzeltermine: die Ganze-Serie-Bestaetigung, keine Reichweitenfrage (Regression)', async () => {
  const panel = openForm(RESTRICTED);
  userChecks(personBox(panel, 2));
  const { dialogs, writes, log } = await clickSave(panel, RESTRICTED, { answer: 'this' });
  assert.equal(dialogs.length, 0, 'keine Frage nach einer Reichweite, die es nicht gibt');
  assert.deepEqual(log[0], ['confirm', 'calendar.editWholeSeriesOnlyTitle']);
  assert.equal(writes.find((c) => c.method === 'put')?.path, '/calendar/41');
});

test('lokale Serie mit Sync-Ziel: dieselbe Frage, „Nur diesen" nimmt den alten Weg', async () => {
  const panel = openForm(DETACH_ONLY);
  userChecks(personBox(panel, 2));
  const { dialogs, writes } = await clickSave(panel, DETACH_ONLY, { answer: 'this' });
  assert.equal(dialogs.length, 1);
  assert.deepEqual(writes.map((c) => [c.method, c.path]).slice(0, 2), [
    ['post', '/calendar'],
    ['post', '/calendar/41/exceptions'],
  ]);
  assert.deepEqual(writes[0].body.assigned_to, [2]);
});

// --------------------------------------------------------------------------
// Das Formular stellt die Frage nicht mehr selbst
// --------------------------------------------------------------------------

test('das Bearbeiten-Formular traegt kein „Gilt für" mehr - zwei Wege zu derselben Frage waeren einer zu viel', () => {
  const markup = calendar.buildEventModalContent({ mode: 'edit', event: /** @type {CalendarEventDetail} */ (/** @type {unknown} */ (OCCURRENCE)), reminder: [] });
  assert.doesNotMatch(markup, /-scope"/, 'keine Scope-Auswahl im Formular');
  assert.doesNotMatch(markup, /calendar\.recurringScope/, 'und keine ihrer Optionen');
});

// --------------------------------------------------------------------------
// Loeschen stellt DIESELBE Frage
// --------------------------------------------------------------------------

test('Loeschen eines Serientermins: derselbe Dialog, dieselben Knoepfe, nur Titel und Ton anders', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const saved = (await clickSave(panel, OCCURRENCE, { answer: 'cancel' })).dialogs[0];

  const question = scopeQuestion('cancel');
  const calls = [];
  stubs.__apiStub = { delete: async (path) => { calls.push(path); return { data: null }; } };
  try {
    await settles(calendar.requestDeleteEvent(OCCURRENCE), 'Loeschen');
  } finally {
    question.uninstall();
    delete stubs.__apiStub;
  }
  const deleted = question.dialogs[0];
  assert.ok(deleted, 'das Loeschen fragt');
  assert.equal(deleted.options.title, 'calendar.deleteRecurringTitle');
  const scopes = (dialog) => dialog.buttons.map((b) => [b.attrs['data-scope'] ?? b.id, b.label]);
  assert.deepEqual(scopes(deleted), scopes(saved), 'dieselben Knoepfe mit denselben Texten');
  assert.match(deleted.buttons[0].attrs.class, /btn--danger-outline/, 'loeschen ist als zerstoerend ausgewiesen');
  assert.deepEqual(calls, [], 'Abbrechen loescht nichts');
});

// --------------------------------------------------------------------------
// DER DIALOG NENNT DAS VORKOMMEN (Review zu #1295)
//
// Mit dem Auswahlfeld verschwand auch der nachgefuehrte Hinweis, der das
// Datum nannte (`calendar.recurringScopeHint*`) - und mit ihm die Auskunft,
// WELCHEN Termin die drei Knoepfe meinen. Beim Loeschen wiegt das am
// schwersten: dort ist der Dialog das Einzige auf dem Schirm.
//
// Gemessen wird die Zeile, die der Kalender WIRKLICH schreibt, samt der Werte,
// die er in sie einsetzt - nicht das Vorkommen des Schluessels im Quelltext.
// --------------------------------------------------------------------------

const UNESCAPE = [['&quot;', '"'], ['&#039;', "'"], ['&lt;', '<'], ['&gt;', '>'], ['&amp;', '&']];
const unescape = (text) => UNESCAPE.reduce((acc, [from, to]) => acc.replaceAll(from, to), text);

/** Die Detailzeilen des Dialogs, in der Reihenfolge des Markups. */
function detailLines(content) {
  return [...String(content ?? '').matchAll(/<p class="modal-confirm__detail"[^>]*>([\s\S]*?)<\/p>/g)]
    .map(([, text]) => text.trim());
}

/**
 * Was der Dialog ueber das Vorkommen sagt: der Schluessel seiner ersten
 * Detailzeile und die Werte, die die Seite eingesetzt hat. Der Stub von `t`
 * haengt die Werte als JSON an den Schluessel; `esc` hat sie davor durch die
 * HTML-Maskierung geschickt, und genau das wird hier rueckgaengig gemacht -
 * dass es noetig ist, ist der Beleg fuer die Maskierung.
 */
function occurrenceLine(dialog) {
  const [line] = detailLines(dialog.options.content);
  assert.ok(line, 'der Dialog hat keine Detailzeile');
  const key = 'calendar.recurringScopeOccurrence';
  assert.ok(line.startsWith(key), `die erste Detailzeile nennt das Vorkommen nicht: ${line}`);
  return { raw: line, values: JSON.parse(unescape(line.slice(key.length))) };
}

/** Oeffnet den Loeschdialog und beantwortet ihn; liefert Dialog und Anfragen. */
async function clickDelete(event, { answer = 'cancel' } = {}) {
  const question = scopeQuestion(answer);
  const calls = [];
  stubs.__apiStub = { delete: async (path) => { calls.push(path); return { data: null }; } };
  try {
    await settles(calendar.requestDeleteEvent(event), 'Loeschen');
  } finally {
    question.uninstall();
    delete stubs.__apiStub;
  }
  return { dialog: question.dialogs[0], calls };
}

test('Speichern: der Dialog nennt Titel und Datum des angetippten Vorkommens', async () => {
  const panel = openForm(OCCURRENCE);
  userChecks(personBox(panel, 2));
  const { dialogs } = await clickSave(panel, OCCURRENCE, { answer: 'cancel' });
  const { values } = occurrenceLine(dialogs[0]);
  assert.equal(values.date, '2026-10-02', 'das Datum des geoeffneten Vorkommens');
  assert.equal(values.title, 'Training', 'und sein Titel');
});

test('Loeschen: derselbe Satz - hier ist der Dialog das Einzige auf dem Schirm', async () => {
  const { dialog } = await clickDelete(OCCURRENCE);
  const { values } = occurrenceLine(dialog);
  assert.equal(values.date, '2026-10-02');
  assert.equal(values.title, 'Training');
});

test('die Zeile steht UEBER der Frage und beschreibt die Gruppe, statt sie zu benennen', async () => {
  const { dialog } = await clickDelete(OCCURRENCE);
  const { content } = dialog.options;
  const lines = detailLines(content);
  assert.equal(lines.length, 2, 'Vorkommen, dann „Gilt für"');
  assert.ok(lines[0].startsWith('calendar.recurringScopeOccurrence'));
  assert.equal(lines[1], 'calendar.recurringScopeLabel');
  // Der Name der Knopfgruppe bleibt „Gilt für". Stuende das Vorkommen in
  // aria-labelledby, verlaengerte es den Namen jedes einzelnen Knopfes.
  const group = /role="group" aria-labelledby="([^"]+)" aria-describedby="([^"]+)"/.exec(content);
  assert.ok(group, 'die Gruppe nennt Name und Beschreibung');
  assert.equal(group[1], 'recurring-scope-label');
  assert.equal(group[2], 'recurring-scope-occurrence');
  assert.match(content, /id="recurring-scope-occurrence">calendar\.recurringScopeOccurrence/);
});

test('das Datum ist der Tag der Anzeigezone, nicht der UTC-Tag', async () => {
  // Ein Vorkommen kurz nach Mitternacht: in Europe/Berlin (die Suite nagelt
  // die Zone fest) liegt sein Zeitpunkt noch im Vortag nach UTC. Wer
  // `toISOString().slice(0, 10)` schriebe, benennte hier den 1. Oktober und
  // schnitte die Serie in der Auskunft einen Tag zu frueh ab.
  const afterMidnight = {
    ...OCCURRENCE,
    recurrence_id: '2026-10-02',
    start_datetime: '2026-10-02T00:30',
    end_datetime: '2026-10-02T01:30',
  };
  assert.equal(new Date(afterMidnight.start_datetime).toISOString().slice(0, 10), '2026-10-01',
    'die Gegenprobe selbst: der UTC-Tag IST hier der Nachbartag');
  const { dialog } = await clickDelete(afterMidnight);
  assert.equal(occurrenceLine(dialog).values.date, '2026-10-02');
});

test('ein Termintitel ist Userdaten und kommt maskiert im Markup an', async () => {
  const { dialog } = await clickDelete({ ...OCCURRENCE, title: '<img src=x onerror="alert(1)">' });
  const { raw, values } = occurrenceLine(dialog);
  assert.equal(values.title, '<img src=x onerror="alert(1)">', 'der Titel geht unveraendert in den Text');
  assert.doesNotMatch(raw, /<img/, 'aber nicht als Markup in den Dialog');
  assert.match(raw, /&lt;img/);
});


test('changing the local calendar offers only following or whole series', async () => {
  for (const answer of ['following', 'series']) {
    const event = { ...OCCURRENCE, local_calendar_id: 1 };
    const panel = openForm(event);
    const select = panel.append(new FakeEl('select', { id: 'event-local-calendar', value: '2' }));
    userTypes(select, '2');
    const { writes } = await clickSave(panel, event, { answer, whileOpen: ({ dialogs }) => {
      assert.equal(dialogs[0].buttons.some(button => button.dataset.scope === 'this'), false);
    } });
    const put = writes.find(call => call.method === 'put');
    assert.equal(put.body.local_calendar_id, 2);
    assert.equal(put.path, answer === 'series' ? '/calendar/41' : '/calendar/41/occurrences/2026-10-02/following');
  }
});

test('a single-occurrence edit omits unchanged calendar membership', async () => {
  const event = { ...OCCURRENCE, local_calendar_id: 1 };
  const panel = openForm(event);
  panel.append(new FakeEl('select', { id: 'event-local-calendar', value: '1' }));
  userChecks(personBox(panel, 2));
  const { writes } = await clickSave(panel, event, { answer: 'this' });
  assert.equal(Object.hasOwn(writes.find(call => call.method === 'put').body, 'local_calendar_id'), false);
});

// --------------------------------------------------------------------------
// LOESCHEN EINER SERIE, DIE YUVOMI NICHT ZERLEGEN KANN (#880)
//
// Eine fremde Serie (Google, CalDAV, Apple, ein ICS-Abo, ein Geburtstag) und
// eine lokale Serie ohne Recht auf Einzeltermine kennen nur „ganz oder gar
// nicht". Gemessen wird am Aufrufer `requestDeleteEvent`: welche Rueckfrage
// aufgeht, mit welchem Text, und ob danach geloescht wird - geloescht ist,
// was beim Undo-Planer ankommt (`scheduleUndoableDelete`).
// --------------------------------------------------------------------------

// Die Seite ist da, aber leer: die Ansicht zeichnet nichts (`#cal-body` fehlt),
// der Loeschweg laeuft trotzdem durch bis zum Undo-Planer.
const EMPTY_PAGE = /** @type {HTMLElement} */ (/** @type {unknown} */ ({ isConnected: true, querySelector: () => null, querySelectorAll: () => [] }));
calendar.setContainerForTest(EMPTY_PAGE);

/**
 * Loescht ueber den echten Einstieg und beantwortet jede Rueckfrage mit
 * `confirm`. Liefert die Rueckfragen, die geplanten Loeschungen und die
 * Reichweitendialoge, die dabei aufgingen.
 * @param {Parameters<typeof calendar.requestDeleteEvent>[0]} event
 * @param {{ confirm: boolean }} answer
 */
async function requestDelete(event, { confirm }) {
  /** @type {Array<{ title: string } & Record<string, unknown>>} */
  const confirms = [];
  /** @type {ScheduledDelete[]} */
  const deletes = [];
  stubs.__confirmModal = async (title, options) => { confirms.push({ title, ...options }); return confirm; };
  stubs.__undoStub = (options) => { deletes.push(options); };
  const question = scopeQuestion('cancel');
  try {
    await settles(calendar.requestDeleteEvent(event), 'Loeschen');
  } finally {
    question.uninstall();
    delete stubs.__confirmModal;
    delete stubs.__undoStub;
  }
  // Das Undo-Fenster schliesst jeder Fall selbst: eine offene Loeschung haelt
  // die Schreibreihe ihrer Serie, und die naechste Loeschung derselben Serie
  // wartete sonst auf sie.
  for (const scheduled of deletes) scheduled.restore();
  return { confirms, deletes, dialogs: question.dialogs };
}

// Jede fremde Serie und der Text, der auf sie zutrifft: nur Google, CalDAV
// und Apple loeschen bis zur Quelle durch; ein Geburtstag oder Namenstag
// entsteht neu, ein ICS-Abo liefert den Termin beim naechsten Abruf wieder.
const FOREIGN_SERIES = /** @type {Array<[string, CalendarEventDetail]>} */ (/** @type {unknown} */ ([
  ['ExternalSeries', EXTERNAL],
  ['BirthdayEvent', { ...EXTERNAL, external_source: null, calendar_ref_id: null, birthday_name: 'Oma', birthday_event_kind: 'birthday' }],
  ['NameDayEvent', { ...EXTERNAL, external_source: null, calendar_ref_id: null, birthday_name: 'Oma', birthday_event_kind: 'name_day' }],
  ['SubscribedSeries', { ...EXTERNAL, external_source: 'ics', calendar_ref_id: null, subscription_id: 7 }],
]));

test('fremde Serie: erst die Rueckfrage, geloescht wird nur auf ein Ja (#880)', async () => {
  for (const [kind, event] of FOREIGN_SERIES) {
    const no = await requestDelete(event, { confirm: false });
    assert.equal(no.confirms.length, 1, `${kind}: genau eine Rueckfrage`);
    assert.equal(no.dialogs.length, 0, `${kind}: keine Reichweitenfrage, die Serie ist nicht teilbar`);
    assert.deepEqual(no.deletes, [], `${kind}: ein Nein loescht nichts`);

    const yes = await requestDelete(event, { confirm: true });
    assert.equal(yes.deletes.length, 1, `${kind}: ein Ja loescht`);
  }
});

test('fremde Serie: jeder Fall hat seinen eigenen Text, und jede Rueckfrage ist zerstoerend', async () => {
  for (const [kind, event] of FOREIGN_SERIES) {
    const [prompt] = (await requestDelete(event, { confirm: false })).confirms;
    assert.equal(prompt.title, `calendar.delete${kind}Title`);
    assert.equal(prompt.detail, `calendar.delete${kind}Detail${JSON.stringify({ title: event.title })}`,
      `${kind}: der Text nennt den Termin`);
    assert.equal(prompt.confirmLabel, `calendar.delete${kind}Confirm`);
    assert.equal(prompt.danger, true, `${kind}: als zerstoerend ausgewiesen`);
  }
});

// Ein geaendertes Vorkommen einer synchronisierten Serie ist hier ein Termin
// ohne Regel. Der Server loescht es nicht einzeln (409); ob und welche Serie
// angeboten wird, sagt GET /calendar/{id}.
const FOREIGN_OCCURRENCE = /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({
  ...EXTERNAL, id: 56, series_id: undefined, recurrence_id: undefined, title: 'Verlegt', recurrence_rule: null,
  external_calendar_id: 's@t::2026-10-02T16:00:00Z',
}));

/** @param {Record<string, unknown>} answers @param {{ confirm: boolean }} answer */
async function requestForeignDelete(answers, { confirm }) {
  /** @type {string[]} */
  const asked = [];
  stubs.__apiStub = {
    get: async (path) => {
      asked.push(path);
      if (!(path in answers)) throw Object.assign(new Error('offline'), { status: 0 });
      return { data: answers[path] };
    },
  };
  try {
    return { ...(await requestDelete(FOREIGN_OCCURRENCE, { confirm })), asked };
  } finally {
    delete stubs.__apiStub;
  }
}

test('geaendertes Vorkommen einer fremden Serie: angeboten wird die ganze Serie, mit der Rueckfrage aus #880', async () => {
  const answers = {
    '/calendar/56': { ...FOREIGN_OCCURRENCE, foreign_series_occurrence: true, foreign_series_id: 55 },
    '/calendar/55': EXTERNAL,
  };
  const no = await requestForeignDelete(answers, { confirm: false });
  assert.deepEqual(no.confirms.map((c) => [c.title, c.detail, c.danger]), [[
    'calendar.deleteExternalSeriesTitle', `calendar.deleteExternalSeriesDetail${JSON.stringify({ title: 'Vereinstraining' })}`, true,
  ]], 'die Rueckfrage nennt die Serie');
  assert.deepEqual(no.deletes, [], 'ein Nein loescht nichts');

  /** @type {string[]} */
  const calls = [];
  const yes = await requestForeignDelete(answers, { confirm: true });
  assert.equal(yes.deletes.length, 1);
  stubs.__apiStub = { delete: async (path) => { calls.push(path); return { data: null }; } };
  try {
    await settles(yes.deletes[0].commit({ keepalive: true }), 'Abschicken');
  } finally {
    delete stubs.__apiStub;
  }
  assert.deepEqual(calls, ['/calendar/55'], 'geloescht wird die Serie, nicht das Vorkommen');
});

test('geaendertes Vorkommen einer fremden Serie: ohne erreichbare Serie ein Satz und kein Loeschen', async () => {
  const before = toasts.length;
  const res = await requestForeignDelete({
    '/calendar/56': { ...FOREIGN_OCCURRENCE, foreign_series_occurrence: true, foreign_series_id: null },
  }, { confirm: true });
  assert.deepEqual([res.confirms, res.deletes], [[], []]);
  assert.deepEqual(toasts.slice(before), [{ message: 'calendar.errorForeignOccurrence', type: 'danger' }]);
});

test('ein Termin mit eigenem Objekt loescht wie bisher, auch wenn die Auskunft scheitert', async () => {
  const own = await requestForeignDelete({ '/calendar/56': FOREIGN_OCCURRENCE }, { confirm: true });
  assert.deepEqual([own.confirms.length, own.deletes.length], [0, 1]);
  const offline = await requestForeignDelete({}, { confirm: true });
  assert.deepEqual([offline.confirms.length, offline.deletes.length], [0, 1], 'der Server lehnt es notfalls ab');
});

test('lokale Serie ohne Recht auf Einzeltermine: Loeschen bestaetigt die ganze Serie', async () => {
  const no = await requestDelete(RESTRICTED, { confirm: false });
  assert.deepEqual(no.confirms.map((c) => [c.title, c.danger]), [['calendar.deleteWholeSeriesOnlyTitle', true]]);
  assert.equal(no.dialogs.length, 0, 'keine Reichweitenfrage, die es nicht gibt');
  assert.deepEqual(no.deletes, [], 'ein Nein loescht nichts');

  const yes = await requestDelete(RESTRICTED, { confirm: true });
  assert.equal(yes.deletes.length, 1, 'ein Ja loescht die ganze Serie');
});

test('lokale Serie ohne Recht auf Einzeltermine: das Formular sagt es vorher', () => {
  const content = (event) => calendar.buildEventModalContent({ mode: 'edit', event: /** @type {CalendarEventDetail} */ (/** @type {unknown} */ (event)), reminder: [] });
  assert.match(content(RESTRICTED), /calendar\.wholeSeriesOnlyNotice/);
  assert.doesNotMatch(content(OCCURRENCE), /calendar\.wholeSeriesOnlyNotice/, 'mit dem Recht gibt es nichts zu sagen');
});

test('ein abgelehntes Vorkommen hat seinen Satz - beim Speichern und auf allen drei Loeschwegen (#2034, #1909)', async () => {
  const toastsBefore = toasts.length;
  const gone = { status: 422, data: { reason: 'invalid_recurrence_id' } };
  const malformed = { status: 400, data: { reason: 'malformed_recurrence_id' } };
  assert.equal(calendar.calendarSaveErrorMessage(gone), 'calendar.occurrenceGoneError');
  assert.equal(calendar.calendarSaveErrorMessage(malformed), 'calendar.occurrenceMalformedError');
  for (const answer of ['series', 'following', 'this']) {
    const question = scopeQuestion(answer);
    /** @type {ScheduledDelete[]} */
    const deletes = [];
    stubs.__undoStub = (options) => { deletes.push(options); };
    try {
      await settles(calendar.requestDeleteEvent(OCCURRENCE), 'Loeschen');
    } finally {
      question.uninstall();
      delete stubs.__undoStub;
    }
    assert.equal(deletes.length, 1, `${answer}: geplant`);
    await deletes[0].restore(/** @type {Error} */ (/** @type {unknown} */ (gone)));
  }
  assert.deepEqual(toasts.slice(toastsBefore).map((t) => [t.message, t.type]),
    Array(3).fill(['calendar.occurrenceGoneError', 'danger']), 'jeder Loeschweg nennt den Grund');
});

test('„Diesen und folgende" loescht ueber den Serien-Endpunkt, ohne die Regel im Browser zu kuerzen', async () => {
  const question = scopeQuestion('following');
  /** @type {ScheduledDelete[]} */
  const deletes = [];
  /** @type {Array<[string, string]>} */
  const calls = [];
  stubs.__undoStub = (options) => { deletes.push(options); };
  stubs.__apiStub = {
    delete: async (path) => { calls.push(['delete', path]); return { data: null }; },
    put: async (path) => { calls.push(['put', path]); return { data: null }; },
    patch: async (path) => { calls.push(['patch', path]); return { data: null }; },
    post: async (path) => { calls.push(['post', path]); return { data: null }; },
    get: async () => ({ data: [] }),
  };
  try {
    await settles(calendar.requestDeleteEvent(OCCURRENCE), 'Loeschen');
    await settles(deletes[0].commit({ keepalive: true }), 'Abschicken');
  } finally {
    question.uninstall();
    delete stubs.__undoStub;
    delete stubs.__apiStub;
  }
  assert.deepEqual(calls, [['delete', '/calendar/41/occurrences/2026-10-02/following']]);
});

// --------------------------------------------------------------------------
// DIE WIEDERHOLUNG IM TERMINFORMULAR (#960, #1607)
//
// Das geteilte Widget (rrule-ui.js) kennt keine Feld-IDs des Kalenders. Was
// es ueber den Start wissen muss, liefert ihm das Formular: beim Zeichnen als
// Wert, danach als Funktion, und bei jeder Startaenderung den Anstoss.
// Gemessen an dem, was das Formular dem Widget uebergibt.
// --------------------------------------------------------------------------

/** Faengt die Bindung des Widgets ab: ihre Optionen und jeden Anstoss. */
/** @param {Parameters<typeof openForm>[0]} event */
function captureRecurrenceBinding(event) {
  /** @type {{ opts: NonNullable<Parameters<typeof import('../public/rrule-ui.ts').bindRRuleEvents>[2]>, refreshes: number }} */
  const bound = { opts: {}, refreshes: 0 };
  stubs.__bindRRuleEvents = (root, prefix, opts) => {
    assert.equal(prefix, 'event');
    bound.opts = opts ?? {};
    return { refreshMonthdayHint: () => {}, refreshStartDate: () => { bound.refreshes += 1; } };
  };
  try {
    return { panel: openForm(event), bound };
  } finally {
    delete stubs.__bindRRuleEvents;
  }
}

test('das Formular sagt dem Widget, dass der Kalender vom Start aus expandiert, und nennt den Starttag (#960)', () => {
  /** @type {Array<{ prefix: string, rule: unknown, opts: import('../public/rrule-ui.ts').RRuleFieldOptions }>} */
  const calls = [];
  stubs.__renderRRuleFields = (prefix, rule, opts) => { calls.push({ prefix, rule, opts }); return ''; };
  try {
    calendar.buildEventModalContent({ mode: 'edit', event: /** @type {CalendarEventDetail} */ (/** @type {unknown} */ (OCCURRENCE)), reminder: [] });
  } finally {
    delete stubs.__renderRRuleFields;
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.expandsFromStart, true, 'der Kalender rechnet die Serie vom Startdatum aus');
  assert.equal(calls[0].opts.startDate, OCCURRENCE.start_datetime.slice(0, 10), 'der Starttag kommt als Wert, nicht aus einem Feld im Widget');

  const { bound } = captureRecurrenceBinding(OCCURRENCE);
  assert.equal(bound.opts.expandsFromStart, true, 'die Bindung beantwortet dieselbe Frage');
});

test('nach dem Zeichnen liefert das Formular den Start aus dem Feld, das gerade gilt (#960)', () => {
  const { panel, bound } = captureRecurrenceBinding(OCCURRENCE);
  panel.querySelector('#modal-start-date').value = '2026-10-05';
  panel.querySelector('#modal-allday-start').value = '2026-10-07';
  assert.equal(bound.opts.getStartDate?.(), '2026-10-05', 'mit Uhrzeit gilt das Startfeld');
  panel.querySelector('#modal-allday').checked = true;
  assert.equal(bound.opts.getStartDate?.(), '2026-10-07', 'ganztaegig gilt das Ganztags-Startfeld');
});

test('jede Startaenderung zieht die Wochentags-Vorauswahl nach (#1607)', () => {
  const { panel, bound } = captureRecurrenceBinding(OCCURRENCE);
  for (const [field, after] of [['#modal-start-date', 1], ['#modal-allday-start', 2], ['#modal-allday', 3]]) {
    panel.querySelector(field).dispatch('change');
    assert.equal(bound.refreshes, after, `${field} aendert den Start, ohne dass die Vorauswahl nachzieht`);
  }
});

test('ein Serienende vor dem Start haelt das Speichern auf und steht am Ende-Feld (#1607)', async () => {
  const panel = openForm(OCCURRENCE);
  /** @type {Array<[string | undefined, string]>} */
  const reported = [];
  stubs.__reportFieldError = (field, message) => reported.push([field?.id, message]);
  try {
    const { writes } = await clickSave(panel, OCCURRENCE, {
      answer: 'series',
      rrule: { recurrence_rule: 'FREQ=WEEKLY;UNTIL=20260930T235959Z', valid_until: true },
    });
    assert.deepEqual(writes, [], 'nichts geht an den Server');
  } finally {
    delete stubs.__reportFieldError;
  }
  assert.deepEqual(reported, [['event-rrule-until', 'calendar.recurrenceEndBeforeStart']]);
});


// --------------------------------------------------------------------------
// LOESCHEN UND NEULADEN AUF DER KALENDERSEITE (#1083, Wettlauf der Ladungen)
//
// Gemessen am echten Loeschweg und am echten loadRange(): wer den Fokus
// zurueckbringt, wenn Commit oder Undo die Ansicht spaet neu zeichnen, und
// welche Antwort die Seite stehen laesst, wenn sich Ladungen ueberholen.
// --------------------------------------------------------------------------

const { loadRange, reloadForView } = await import('../public/pages/calendar/data.ts');

/**
 * Der Bereich der Wochenansicht um `cursor`, mit Seite, Netz und Server-Doppel.
 * @param {string} cursor
 * @param {() => Promise<void>} fn
 */
async function onWeekPage(cursor, fn) {
  const before = { ...calendar.state };
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  Object.assign(calendar.state, { view: 'week', cursor, rangeFrom: null, rangeTo: null, events: [] });
  try {
    return await fn();
  } finally {
    delete stubs.__apiStub;
    if (savedNav) Object.defineProperty(globalThis, 'navigator', savedNav);
    else delete /** @type {{ navigator?: unknown }} */ (/** @type {unknown} */ (globalThis)).navigator;
    Object.assign(calendar.state, before);
  }
}

/** Ein Server, der `/calendar?from=...` erst auf `release(from)` beantwortet. */
function heldCalendar() {
  const held = new Map();
  return {
    get: async (path) => {
      const from = /^\/calendar\?from=([\d-]+)/.exec(String(path))?.[1];
      if (!from) return { data: [] };
      return new Promise((resolve) => held.set(from, resolve));
    },
    release(prefix, events) {
      const key = [...held.keys()].find((k) => k.startsWith(prefix));
      assert.ok(key, `keine offene Ladung ab ${prefix}`);
      held.get(key)({ data: events });
      held.delete(key);
    },
    pending: () => held.size,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('jeder Loeschweg bringt den Fokus nach dem spaeten Neuzeichnen zurueck (#1083)', async () => {
  /** @type {string[]} */
  const keepFocus = [];
  /** @type {string[]} */
  const refocus = [];
  stubs.__renderKeepingFocus = () => keepFocus.push('render');
  stubs.__refocusAfterRender = () => refocus.push('undo');
  try {
    for (const answer of ['series', 'following', 'this']) {
      await onWeekPage('2026-10-02', async () => {
        stubs.__apiStub = { delete: async () => ({ data: null }), get: async () => ({ data: [] }) };
        const question = scopeQuestion(answer);
        /** @type {ScheduledDelete[]} */
        const deletes = [];
        stubs.__undoStub = (options) => { deletes.push(options); };
        try {
          await settles(calendar.requestDeleteEvent(OCCURRENCE), 'Loeschen');
          await settles(calendar.requestDeleteEvent(OCCURRENCE), 'Loeschen');
        } finally {
          question.uninstall();
          delete stubs.__undoStub;
        }
        assert.equal(deletes.length, 2, `${answer}: zwei Loeschungen geplant`);
        keepFocus.length = 0; refocus.length = 0;
        deletes[0].restore();
        assert.deepEqual([keepFocus, refocus], [['render'], ['undo']], `${answer}: Undo zeichnet mit Fokus neu und setzt ihn auf die Zeile`);
        keepFocus.length = 0; refocus.length = 0;
        await settles(deletes[1].commit({ keepalive: false }), 'Abschicken');
        assert.deepEqual([keepFocus, refocus], [['render'], []], `${answer}: der Commit zeichnet mit Fokus neu`);
      });
    }
  } finally {
    delete stubs.__renderKeepingFocus;
    delete stubs.__refocusAfterRender;
  }
});

test('loadRange: eine ueberholte Antwort ersetzt die neuere nicht', async () => {
  await onWeekPage('2026-10-02', async () => {
    const server = heldCalendar();
    stubs.__apiStub = { get: server.get };
    const week1 = calendar.getRangeForView('week', '2026-10-02');
    const old = loadRange(week1.from, week1.to);
    calendar.state.cursor = '2026-10-09';
    const week2 = calendar.getRangeForView('week', '2026-10-09');
    const fresh = loadRange(week2.from, week2.to);
    await settle();
    server.release(week2.from.slice(0, 7), [{ id: 2, title: 'Neu', start_datetime: '2026-10-09T09:00' }]);
    await fresh;
    assert.equal(calendar.state.rangeFrom, week2.from, 'der geladene Bereich ist vermerkt');
    server.release('2026-09', [{ id: 1, title: 'Alt', start_datetime: '2026-10-02T09:00' }]);
    await old;
    assert.deepEqual(calendar.state.events.map((e) => e.title), ['Neu'], 'die spaete Antwort fuer die verlassene Woche bleibt liegen');
    assert.equal(calendar.state.rangeFrom, week2.from);
  });
});

test('loadRange: ein Termin mit offenem Undo bleibt nach dem Neuladen weg', async () => {
  await onWeekPage('2026-10-02', async () => {
    const single = /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ ...SINGLE, id: 77, title: 'Einzeln' }));
    calendar.state.events = [single];
    /** @type {ScheduledDelete[]} */
    const deletes = [];
    stubs.__undoStub = (options) => { deletes.push(options); };
    try {
      await settles(calendar.requestDeleteEvent(single), 'Loeschen');
    } finally {
      delete stubs.__undoStub;
    }
    assert.equal(deletes.length, 1);
    stubs.__apiStub = { get: async (path) => (String(path).startsWith('/calendar?') ? { data: [single, { ...single, id: 78, title: 'Bleibt' }] } : { data: [] }) };
    const { from, to } = calendar.getRangeForView('week', '2026-10-02');
    await loadRange(from, to);
    assert.deepEqual(calendar.state.events.map((e) => e.title), ['Bleibt'], 'der Server kennt ihn noch, das Undo-Fenster ist aber offen');
    deletes[0].restore();
  });
});

test('reloadForView: der Wechsel zurueck in den geladenen Bereich verwirft die Ladung fuer den verlassenen', async () => {
  await onWeekPage('2026-10-02', async () => {
    const week1 = calendar.getRangeForView('week', '2026-10-02');
    Object.assign(calendar.state, { rangeFrom: week1.from, rangeTo: week1.to, events: [{ ...OCCURRENCE, title: 'Woche 1' }] });
    const server = heldCalendar();
    stubs.__apiStub = { get: server.get };
    calendar.state.cursor = '2026-10-09';
    const leaving = reloadForView();
    await settle();
    calendar.state.cursor = '2026-10-02';
    await reloadForView();
    assert.equal(server.pending(), 1, 'der geladene Bereich laedt nicht neu');
    server.release(calendar.getRangeForView('week', '2026-10-09').from.slice(0, 7), [{ id: 2, title: 'Woche 2', start_datetime: '2026-10-09T09:00' }]);
    await leaving;
    assert.deepEqual(calendar.state.events.map((e) => e.title), ['Woche 1']);
    assert.equal(calendar.state.rangeFrom, week1.from);
  });
});
