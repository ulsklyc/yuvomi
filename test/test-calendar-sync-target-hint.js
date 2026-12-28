/**
 * Test: Der Termin-Dialog sagt, warum die Zuweisung kein Ziel waehlt (#1332)
 * Zweck: Ein neuer Termin bekommt den Kalender, der seine EINE zugewiesene
 *        Person als Standard nennt (#1060). Bei mehreren Zugewiesenen waehlt
 *        die Zuweisung bewusst nichts, und der Termin geht an den eigenen
 *        Standard des Autors - bis #1332 still. Der CHANGELOG zu 2.66.0 sagt
 *        seitdem: "Nothing is picked when two people are assigned, or when two
 *        calendars name the same person - the dialog says so instead of
 *        guessing." Gesagt hat der Dialog es nur im zweiten Fall.
 *
 *        GEMESSEN WIRD AM AUFRUFER. Verdrahtet wird ueber `wireEventForm`, die
 *        Ziele kommen als Antwort auf GET /calendar/sync-targets, die Hinweise
 *        aus dem Markup, das `buildEventModalContent` schreibt, und eine Person
 *        wird angehakt wie im Browser. Die Regel allein (`assigneeSyncTarget`,
 *        test:sync-target) bewiese nicht, dass der Dialog ihren Befund zeigt.
 *
 *        Abgedeckt: zwei Zugewiesene - der Hinweis steht da, nennt das Ziel, das
 *        wirklich gilt (den eigenen Standard, oder "Nur lokal", wenn der nicht
 *        angeboten wird), und klappt die Einstellungen auf, in denen er steht.
 *        Die Gegenrichtung, damit er kein Rauschen wird: eine Person mit
 *        Kalender, zwei Personen, die kein Kalender nennt, und ein Haushalt ohne
 *        Sync zeigen nichts; der bestehende Mehrdeutig-Fall behaelt seinen
 *        eigenen Wortlaut. Dazu der Wechsel hin und zurueck, die Wahl von Hand
 *        und das Bearbeiten eines bestehenden Termins.
 * Ausfuehren: npm run test:calendar-sync-target-hint
 */
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window ?? {};
globalThis.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {unknown} */ ({ showToast: () => {} }));

const { __test: calendar } = await import('../public/pages/calendar/index.ts');
const { litDocument } = await import('./lit-document.mjs');

// --------------------------------------------------------------------------
// Ein Formular-Doppel
//
// Kein jsdom (bewusst, siehe test/mini-dom.js). Das Doppel kann, was
// `wireEventForm` und `loadSyncTargets` brauchen: zusammengesetzte Selektoren
// aus Tag, id, Klasse und Attribut, auch als Liste; Ereignisse, die nach oben
// laufen; und ein <select>, das seine Eintraege als Nachfahren fuehrt (auch in
// einer <optgroup>) und wie im Browser nur einen Wert annimmt, den es fuehrt.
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
    this.selected = false;
    this.type = type ?? (tag === 'select' ? 'select-one' : tag === 'input' ? 'text' : undefined);
    this.textContent = '';
    this.style = {};
    this._value = value;
    const el = this;
    this.classList = {
      add: (c) => el.classes.add(c),
      remove: (c) => el.classes.delete(c),
      contains: (c) => el.classes.has(c),
    };
  }

  get options() { return this.tagName === 'SELECT' ? this.querySelectorAll('option') : undefined; }

  get value() {
    if (this.tagName !== 'SELECT') return this._value;
    const options = this.options;
    return (options.find((o) => o.selected) ?? options[0])?.value ?? '';
  }

  set value(next) {
    if (this.tagName !== 'SELECT') { this._value = String(next); return; }
    const options = this.options;
    const target = options.find((o) => o.value === String(next));
    for (const option of options) option.selected = option === target;
  }

  append(child) { child.parent = this; this.children.push(child); return child; }
  appendChild(child) { return this.append(child); }
  replaceChildren(...nodes) { this.children = []; for (const n of nodes) this.append(n); }

  matches(selector) {
    return selector.split(',').some((part) => {
      const m = /^([a-z]+)?((?:#[\w-]+|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/.exec(part.trim());
      if (!m) return false;
      if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
      for (const [, id, cls, attr, val] of m[2].matchAll(/#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        if (id && this.id !== id) return false;
        if (cls && !this.classes.has(cls)) return false;
        if (attr && (!(attr in this.attrs) || (val !== undefined && this.attrs[attr] !== val))) return false;
      }
      return true;
    });
  }

  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.matches(selector)) return node;
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }

  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }

  /** Ein Ereignis der Hand: am Ziel, dann aufwaerts. */
  dispatch(type) {
    const event = { type, target: this, preventDefault() {} };
    for (let node = this; node; node = node.parent) {
      for (const fn of [...(node.listeners[type] ?? [])]) fn(event);
    }
  }

  dispatchEvent(/** @type {Event} */ event) { this.dispatch(event.type); return true; }

  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
  hasAttribute(name) { return name in this.attrs; }
  removeAttribute(name) { delete this.attrs[name]; }
  focus() {}
}

// loadSyncTargets baut die Ziel-Optionen mit document.createElement; der
// Kommentar-Thread in openEventDetail (#3799) zeichnet mit lit-html.
globalThis.document = globalThis.document ?? /** @type {any} */ ({
  createElement: (/** @type {string} */ tag) => new FakeEl(tag),
  createDocumentFragment: () => litDocument.createDocumentFragment(),
  importNode: (/** @type {any} */ node, /** @type {boolean} */ deep) => litDocument.importNode(node, deep),
});

// Die Personenauswahl liest im Original die angehakten Kaestchen ihres Widgets
// (components/user-multi-select.ts); der Loader stubt die Komponente, also
// liest der Test sie hier genauso.
globalThis.__getSelectedUserIds = (root, name) => root
  .querySelectorAll(`[data-ms-input="${name}"]`)
  .filter((box) => box.checked)
  .map((box) => Number(box.value))
  .filter(Boolean);

// --------------------------------------------------------------------------
// Haushalt
// --------------------------------------------------------------------------

// Emma und Leo haben je einen Kalender, der sie als Standard-Zuweisung nennt;
// Papa und Mama haben keinen. "Familie" nennt niemanden - das ist der eigene
// Standard des Autors (#620).
const PEOPLE = [{ id: 1, name: 'Papa' }, { id: 2, name: 'Mama' }, { id: 3, name: 'Emma' }, { id: 4, name: 'Leo' }, { id: 5, name: 'Oma' }];
const EMMA = 'google:emma@group.calendar.google.com';
const LEO = 'caldav:4|https://dav.example.org/cal/leo/';
const FAMILIE = 'google:familie@group.calendar.google.com';
const TARGETS = {
  google: [
    { id: 'emma@group.calendar.google.com', summary: 'Emma', defaultAssigneeUserId: 3 },
    { id: 'familie@group.calendar.google.com', summary: 'Familie', defaultAssigneeUserId: null },
  ],
  caldav: [
    { accountId: 4, accountName: 'Nextcloud', calendarUrl: 'https://dav.example.org/cal/leo/', calendarName: 'Leo', defaultAssigneeUserId: 4 },
  ],
  outlook: [],
};

const SEVERAL = '#event-sync-target-several-hint';
const AMBIGUOUS = '#event-sync-target-assignee-hint';

// Der Loader-Stub von t() gibt den Schluessel zurueck, mit Werten dahinter.
const severalText = (target) => `calendar.syncTargetNoCalendarForPeople${JSON.stringify({ target })}`;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Das Terminformular, verdrahtet wie im Browser.
 *
 * Die Zielwahl samt ihrer Hinweise kommt aus dem Markup, das der Dialog
 * schreibt - ids, `hidden` und Text wie dort. Sie steht in einem <details>,
 * weil `advancedSection` sie im Dialog unter „Weitere Einstellungen" legt (der
 * Loader stubt modal.js, das Markup hier traegt es deshalb nicht selbst).
 */
async function openForm({ mode = 'create', event = null, targets = TARGETS, defaultTarget = FAMILIE, assigned = [], visibility = null, assign = /** @type {number[] | undefined} */ (undefined), opened = /** @type {any} */ (null) } = {}) {
  calendar.state.defaultSyncTarget = defaultTarget;
  // The loader stubs the picker; this hook hears who the form asks it to check.
  const hooks = /** @type {Record<string, any>} */ (/** @type {unknown} */ (globalThis));
  hooks.__renderUserMultiSelect = (/** @type {unknown} */ _users, /** @type {number[]} */ selected) => { assigned = [...assigned, ...selected]; return ''; };
  // `opened`: ein Formular, das ein anderer Weg schon aufgemacht hat (#1632).
  const markup = opened?.content ?? calendar.buildEventModalContent({ mode, event, date: '2026-10-02', reminder: [], assign });
  delete hooks.__renderUserMultiSelect;
  const group = /<select class="form-input" id="event-sync-target">[\s\S]*?<\/div>/.exec(markup)?.[0];
  assert.ok(group, 'der Dialog hat eine Zielwahl');

  const panel = new FakeEl('div');
  const add = (tag, id, props = {}, parent = panel) => parent.append(new FakeEl(tag, { id, ...props }));
  add('input', 'modal-title', { value: event?.title ?? 'Elternabend' });
  add('input', 'modal-allday', { type: 'checkbox' });
  add('div', 'time-fields');
  add('div', 'allday-fields');

  const ms = add('div', null, { classes: ['user-ms'], attrs: { 'data-ms-name': 'cal_assigned' } });
  for (const person of PEOPLE) {
    add('input', null, {
      type: 'checkbox', value: String(person.id), checked: assigned.includes(person.id),
      classes: ['user-ms__checkbox'], attrs: { 'data-ms-input': 'cal_assigned' },
    }, ms);
  }

  if (markup.includes('id="event-local-calendar"')) {
    add('select', 'event-local-calendar', { classes: ['form-input'] }, add('div', null, { classes: ['form-group'] }));
  }

  const details = add('details', null, { classes: ['form-advanced'] });
  add('select', 'event-sync-target', { classes: ['form-input'] }, details);
  for (const [, attrs, text] of group.matchAll(/<small class="form-hint"([^>]*)>([\s\S]*?)<\/small>/g)) {
    const hint = add('small', /id="([\w-]+)"/.exec(attrs)?.[1] ?? null, { classes: ['form-hint'] }, details);
    hint.hidden = /\shidden\b/.test(attrs);
    hint.textContent = text.trim();
  }

  // Die Sichtbarkeit samt ihrer Warnungen, ebenfalls aus dem Markup des
  // Dialogs: Auswahl, Eintraege, ids und `hidden` wie dort. Eine Warnung, die
  // der Dialog nicht schreibt, steht auch hier nicht.
  const visGroup = /<select class="input" id="modal-visibility"[\s\S]*?<\/div>/.exec(markup)?.[0];
  assert.ok(visGroup, 'der Dialog hat eine Sichtbarkeitswahl');
  const visSelect = add('select', 'modal-visibility', { classes: ['input'] }, details);
  for (const [, value, selected] of visGroup.matchAll(/<option value="(\w+)"\s*(selected)?/g)) {
    const option = add('option', null, { value }, visSelect);
    option.selected = Boolean(selected);
  }
  if (visibility) visSelect.value = visibility;
  for (const [, id, hidden, key] of visGroup.matchAll(/<p class="form-hint field-hint--warn" id="([\w-]+)" role="status"( hidden)?>[\s\S]*?<span>([^<]*)<\/span><\/p>/g)) {
    const warn = add('p', id, { classes: ['form-hint', 'field-hint--warn'] }, details);
    warn.hidden = Boolean(hidden);
    warn.textContent = key;
  }

  add('button', 'modal-cancel');
  add('button', 'modal-save');

  globalThis.__apiStub = {
    get: async (path) => (path === '/calendar/sync-targets' ? { data: targets } : { data: [] }),
  };
  if (opened) opened.onSave(panel);
  else calendar.wireEventForm(/** @type {HTMLElement} */ (/** @type {unknown} */ (panel)), /** @type {Parameters<typeof calendar.wireEventForm>[1]} */ (/** @type {unknown} */ ({ mode, event, reminder: [], assign })));
  delete globalThis.__apiStub;
  await settle();
  return panel;
}

const personBox = (panel, id) => panel
  .querySelectorAll('[data-ms-input="cal_assigned"]')
  .find((box) => box.value === String(id));

/** Die Hand an einem Kaestchen der Personenauswahl. */
async function userAssigns(panel, id, checked = true) {
  const box = personBox(panel, id);
  box.checked = checked;
  box.dispatch('change');
  await settle();
}

const target = (panel) => panel.querySelector('#event-sync-target').value;
const hint = (panel, selector) => {
  const el = panel.querySelector(selector);
  assert.ok(el, `${selector} steht im Markup des Dialogs`);
  return el;
};
const advancedOpen = (panel) => panel.querySelector('details').hasAttribute('open');

// --------------------------------------------------------------------------
// Der Messfall
// --------------------------------------------------------------------------

test('#1332: zwei Zugewiesene - der Dialog sagt, dass die Zuweisung nichts waehlt, und nennt, was gilt', async () => {
  const panel = await openForm();
  await userAssigns(panel, 3);
  await userAssigns(panel, 4);

  assert.equal(target(panel), FAMILIE, 'die Regel bleibt: kein Ziel ueber die Zuweisung, es gilt der eigene Standard');
  assert.equal(hint(panel, SEVERAL).hidden, false, 'der Hinweis steht da');
  assert.equal(hint(panel, SEVERAL).textContent, severalText('Familie'), 'er nennt den Kalender, der stattdessen gilt');
  assert.equal(hint(panel, AMBIGUOUS).hidden, true, 'der Mehrdeutig-Hinweis ist ein anderer Fall');
  assert.equal(advancedOpen(panel), true, 'die Einstellungen, in denen er steht, sind aufgeklappt');
});

test('#1332: ohne angebotenen Standard nennt der Hinweis "Nur lokal" - das, was wirklich eingestellt ist', async () => {
  const panel = await openForm({ defaultTarget: 'google:weg@group.calendar.google.com' });
  await userAssigns(panel, 3);
  await userAssigns(panel, 4);

  assert.equal(target(panel), '');
  assert.equal(hint(panel, SEVERAL).hidden, false);
  assert.equal(hint(panel, SEVERAL).textContent, severalText('calendar.syncTargetLocal'));
});

test('#1332: eine Person mit Kalender und eine ohne - allein haette die eine ihr Ziel bekommen, also steht der Hinweis', async () => {
  const panel = await openForm();
  await userAssigns(panel, 3);
  assert.equal(target(panel), EMMA);
  await userAssigns(panel, 1);

  assert.equal(target(panel), FAMILIE);
  assert.equal(hint(panel, SEVERAL).hidden, false);
});

// --------------------------------------------------------------------------
// Die Gegenrichtung: kein Rauschen
// --------------------------------------------------------------------------

test('#1332: eine Person mit Kalender - ihr Kalender ist das Ziel, kein Hinweis', async () => {
  const panel = await openForm();
  await userAssigns(panel, 4);

  assert.equal(target(panel), LEO);
  assert.equal(hint(panel, SEVERAL).hidden, true);
  assert.equal(hint(panel, AMBIGUOUS).hidden, true);
  assert.equal(advancedOpen(panel), false, 'nichts zu sagen, also bleibt zu, was zu war');
});

test('#1332: zwei Personen, die kein Kalender nennt - still der eigene Standard, wie bei einer Person ohne Kalender', async () => {
  const panel = await openForm();
  await userAssigns(panel, 1);
  await userAssigns(panel, 2);

  assert.equal(target(panel), FAMILIE);
  assert.equal(hint(panel, SEVERAL).hidden, true);
  assert.equal(advancedOpen(panel), false);
});

test('#1332: ein Haushalt ohne Sync-Ziele bekommt an zwei Personen keinen Hinweis', async () => {
  const panel = await openForm({ targets: { google: [], caldav: [], outlook: [] }, defaultTarget: '' });
  await userAssigns(panel, 3);
  await userAssigns(panel, 4);

  assert.equal(target(panel), '');
  assert.equal(hint(panel, SEVERAL).hidden, true);
});

test('#1332: nennen zwei Kalender dieselbe Person, bleibt es beim eigenen Wortlaut dieses Falls', async () => {
  const doppelt = {
    ...TARGETS,
    caldav: [...TARGETS.caldav, {
      accountId: 5, accountName: 'Mailbox', calendarUrl: 'https://dav.example.org/cal/emma/',
      calendarName: 'Emma Sport', defaultAssigneeUserId: 3,
    }],
  };
  const panel = await openForm({ targets: doppelt });
  await userAssigns(panel, 3);

  assert.equal(target(panel), FAMILIE);
  assert.equal(hint(panel, AMBIGUOUS).hidden, false);
  assert.equal(hint(panel, AMBIGUOUS).textContent, 'calendar.syncTargetAssigneeAmbiguous');
  assert.equal(hint(panel, SEVERAL).hidden, true, 'keine zweite Erklaerung daneben');
});

test('#1125: ein mehrdeutiges Ziel klappt die Einstellungen auf, und eine Wahl von Hand nimmt den Hinweis zurueck', async () => {
  const doppelt = {
    ...TARGETS,
    caldav: [...TARGETS.caldav, {
      accountId: 5, accountName: 'Mailbox', calendarUrl: 'https://dav.example.org/cal/emma/',
      calendarName: 'Emma Sport', defaultAssigneeUserId: 3,
    }],
  };
  const panel = await openForm({ targets: doppelt });
  await userAssigns(panel, 3);
  assert.equal(hint(panel, AMBIGUOUS).hidden, false);
  assert.equal(advancedOpen(panel), true, 'der Hinweis steht in den Einstellungen - zu hiesse ungesagt');

  const select = panel.querySelector('#event-sync-target');
  select.value = LEO;
  select.dispatch('change');
  assert.equal(hint(panel, AMBIGUOUS).hidden, true, 'die eigene Wahl erklaert sich selbst');
});

// --------------------------------------------------------------------------
// Ablauf
// --------------------------------------------------------------------------

test('#1332: der Hinweis kommt mit der zweiten Person und geht mit ihr', async () => {
  const panel = await openForm();
  await userAssigns(panel, 3);
  assert.equal(hint(panel, SEVERAL).hidden, true);

  await userAssigns(panel, 4);
  assert.equal(hint(panel, SEVERAL).hidden, false);

  await userAssigns(panel, 4, false);
  assert.equal(target(panel), EMMA, 'wieder eine Person - wieder ihr Kalender');
  assert.equal(hint(panel, SEVERAL).hidden, true);
});

test('#1332: eine Wahl von Hand beendet die Automatik samt Hinweis', async () => {
  const panel = await openForm();
  await userAssigns(panel, 3);
  await userAssigns(panel, 4);
  assert.equal(hint(panel, SEVERAL).hidden, false);

  const select = panel.querySelector('#event-sync-target');
  select.value = LEO;
  select.dispatch('change');
  assert.equal(hint(panel, SEVERAL).hidden, true, 'der genannte Kalender gilt nicht mehr');

  await userAssigns(panel, 4, false);
  assert.equal(target(panel), LEO, 'die eigene Wahl bleibt stehen');
  assert.equal(hint(panel, SEVERAL).hidden, true);
});

test('#1332: ein bestehender Termin mit zwei Personen zieht nicht um und erklaert nichts', async () => {
  const event = {
    id: 12, title: 'Elternabend', start_datetime: '2026-10-02T19:00', end_datetime: '2026-10-02T20:30',
    all_day: 0, created_by: 1, recurrence_rule: null, assigned_users: [{ id: 3 }, { id: 4 }],
    target_caldav_account_id: 4, target_caldav_calendar_url: 'https://dav.example.org/cal/leo/',
  };
  const panel = await openForm({ mode: 'edit', event, assigned: [3, 4] });
  await userAssigns(panel, 1);

  assert.equal(target(panel), LEO, 'das gespeicherte Ziel bleibt');
  assert.equal(hint(panel, SEVERAL).hidden, true);
});

// --------------------------------------------------------------------------
// "Nur ich" mit zugewiesenen Personen
//
// `private` heisst: nur wer den Termin angelegt hat, sieht ihn. Das Formular
// laesst trotzdem Personen zuweisen - sie sehen den Termin dann nicht.
// Verboten wird die Kombination nicht (Bestandsdaten
// und API-Clients bleiben gueltig), der Dialog sagt es. Gemessen am selben
// Aufrufer wie oben: Markup aus `buildEventModalContent`, Verdrahtung ueber
// `wireEventForm`, die Hand an Auswahl und Kaestchen.
// --------------------------------------------------------------------------

const PRIVATE_ASSIGNED = '#modal-visibility-private-warning';
const NOBODY = '#modal-visibility-warning';

/** Die Hand an der Sichtbarkeitswahl. */
function userPicksVisibility(panel, value) {
  const select = panel.querySelector('#modal-visibility');
  select.value = value;
  select.dispatch('change');
}

/** Ein Klick auf ein Kaestchen der Personenauswahl - `click`, dann `change`, wie im Browser. */
async function userClicksPerson(panel, id, checked = true) {
  const box = personBox(panel, id);
  box.checked = checked;
  box.dispatch('click');
  box.dispatch('change');
  await settle();
}

test('"Nur ich" mit einer zugewiesenen Person: der Dialog sagt, dass sie den Termin nicht sieht', async () => {
  const panel = await openForm();
  await userClicksPerson(panel, 3);
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, true, 'bei "alle" gibt es nichts zu sagen');

  userPicksVisibility(panel, 'private');
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, false, 'der Hinweis steht da');
  assert.equal(hint(panel, PRIVATE_ASSIGNED).textContent, 'common.visibility.privateAssignedHint');
  assert.equal(hint(panel, NOBODY).hidden, true, 'die Niemand-Warnung ist ein anderer Fall');
  assert.equal(advancedOpen(panel), true, 'die Einstellungen, in denen er steht, sind aufgeklappt');
});

test('"Nur ich" ohne zugewiesene Person: kein Hinweis', async () => {
  const panel = await openForm();
  userPicksVisibility(panel, 'private');
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, true);
  assert.equal(hint(panel, NOBODY).hidden, true);
});

test('"alle" und "Nur Zugewiesene" mit einer Person: kein Hinweis', async () => {
  const panel = await openForm();
  await userClicksPerson(panel, 3);
  for (const value of ['all', 'assignees']) {
    userPicksVisibility(panel, value);
    assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, true, value);
    assert.equal(hint(panel, NOBODY).hidden, true, value);
  }
});

test('der Hinweis zieht nach: Person an- und abwaehlen, Sichtbarkeit wechseln', async () => {
  const panel = await openForm();
  userPicksVisibility(panel, 'private');
  await userClicksPerson(panel, 3);
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, false, 'die erste Person bringt ihn');
  await userClicksPerson(panel, 4);
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, false);
  await userClicksPerson(panel, 3, false);
  await userClicksPerson(panel, 4, false);
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, true, 'ohne Person ist er weg');

  await userClicksPerson(panel, 4);
  userPicksVisibility(panel, 'assignees');
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, true, 'der Rat aus dem Hinweis, befolgt, raeumt ihn weg');
  userPicksVisibility(panel, 'private');
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, false);

  // Die Zuweisung bleibt, wie sie ist - der Dialog warnt, er leert nichts.
  assert.equal(personBox(panel, 4).checked, true);
  assert.equal(panel.querySelector('#modal-visibility').value, 'private');
});

test('ein bestehender privater Termin mit Zugewiesenen zeigt den Hinweis schon beim Oeffnen', async () => {
  const event = {
    id: 13, title: 'Geschenk besorgen', start_datetime: '2026-10-02T19:00', end_datetime: '2026-10-02T20:30',
    all_day: 0, created_by: 1, recurrence_rule: null, visibility: 'private', assigned_users: [{ id: 3 }],
  };
  const panel = await openForm({ mode: 'edit', event, assigned: [3] });
  assert.equal(panel.querySelector('#modal-visibility').value, 'private', 'die Auswahl kommt aus dem Markup');
  assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, false);
});

// Wer den Termin angelegt hat, sieht ihn auch als "Nur ich" - `created_by`
// zaehlt deshalb nicht zu den Personen, vor denen der Hinweis warnt. Beim
// Bearbeiten ist das die Erstellerin des Termins, nicht wer gerade bearbeitet;
// bei einem neuen Termin das angemeldete Konto.

async function asAccount(id, run) {
  const vorher = calendar.state.currentUserId;
  calendar.state.currentUserId = id;
  try { return await run(); } finally { calendar.state.currentUserId = vorher; }
}

test('"Nur ich", zugewiesen ist nur, wer den Termin anlegt: kein Hinweis - erst eine weitere Person bringt ihn', async () => {
  await asAccount(3, async () => {
    const panel = await openForm();
    await userClicksPerson(panel, 3);
    userPicksVisibility(panel, 'private');
    assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, true, 'die Erstellerin sieht ihren eigenen Termin');

    await userClicksPerson(panel, 4);
    assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, false, 'Leo sieht ihn nicht');
    await userClicksPerson(panel, 4, false);
    assert.equal(hint(panel, PRIVATE_ASSIGNED).hidden, true);
  });
});

test('Bearbeiten eines fremden Termins: es zaehlt created_by, nicht wer bearbeitet', async () => {
  const base = {
    id: 14, title: 'Geschenk besorgen', start_datetime: '2026-10-02T19:00', end_datetime: '2026-10-02T20:30',
    all_day: 0, recurrence_rule: null, visibility: 'private',
  };
  await asAccount(3, async () => {
    // Papa hat den Termin angelegt, Emma bearbeitet ihn und ist allein zugewiesen.
    const fremd = await openForm({ mode: 'edit', event: { ...base, created_by: 1, assigned_users: [{ id: 3 }] }, assigned: [3] });
    assert.equal(hint(fremd, PRIVATE_ASSIGNED).hidden, false, 'die Bearbeitende ist nicht die Erstellerin - sie saehe den Termin nicht');
  });
  await asAccount(1, async () => {
    // Emma hat ihn angelegt und ist allein zugewiesen, Papa bearbeitet.
    const eigen = await openForm({ mode: 'edit', event: { ...base, created_by: 3, assigned_users: [{ id: 3 }] }, assigned: [3] });
    assert.equal(hint(eigen, PRIVATE_ASSIGNED).hidden, true, 'die Erstellerin sieht ihren Termin, gleich wer ihn bearbeitet');
  });
});

// #1840 (Codex-Befund in #2280): ein Kalender, der inzwischen nur lesbar ist,
// steht nicht mehr in `/calendar/sync-targets`. Das gespeicherte Ziel eines
// Termins bleibt trotzdem gewaehlt - sonst schickte schon das Umbenennen
// `null` und leerte es still.
test('#1840: ein gespeichertes CalDAV-Ziel, das die Liste nicht mehr nennt, bleibt gewaehlt', async () => {
  const sharedUrl = 'https://dav.example.org/cal/verein/';
  const event = {
    id: 14, title: 'Training', start_datetime: '2026-10-02T19:00', end_datetime: '2026-10-02T20:30',
    all_day: 0, created_by: 1, recurrence_rule: null, assigned_users: [],
    target_caldav_account_id: 4, target_caldav_calendar_url: sharedUrl,
  };
  const panel = await openForm({ mode: 'edit', event });
  assert.equal(target(panel), `caldav:4|${sharedUrl}`, 'das gespeicherte Ziel bleibt gewaehlt');
  assert.equal(panel.querySelectorAll('option').filter((o) => o.value === `caldav:4|${sharedUrl}`).length, 1);
});

// --------------------------------------------------------------------------
// #1632: die Kopie eines Termins
// --------------------------------------------------------------------------

const { openDuplicateEvent } = await import('../public/pages/calendar/event-duplicate.ts');

const EMMA_REF = { ...TARGETS, google: TARGETS.google.map((c, i) => ({ ...c, calendarRefId: 21 + i })) };

/**
 * Der ganze Weg der Kopie: das Original geht in `openDuplicateEvent`, und das
 * Formular ist das, was von dort aufgeht - samt seiner Verdrahtung. Leo (4) ist
 * zugewiesen und hat einen eigenen Kalender, der Standard des Autors ist der
 * Google-Kalender "Familie": beide duerfen nur greifen, wo die Regel fuer neue
 * Termine gilt.
 * @param {Record<string, unknown>} original
 * @param {{ assigned?: number[], targets?: any }} [options]
 */
async function openCopy(original, { assigned = [4], targets = /** @type {any} */ (EMMA_REF) } = {}) {
  calendar.state.users = /** @type {any} */ (PEOPLE.map((p) => ({ id: p.id, display_name: p.name })));
  /** @type {any} */
  let opened = null;
  const hooks = /** @type {any} */ (globalThis);
  hooks.__openModal = (/** @type {any} */ options) => { opened = options; };
  openDuplicateEvent(/** @type {any} */ ({
    id: 40, title: 'Elternabend', start_datetime: '2026-10-02T19:00', end_datetime: '2026-10-02T20:30',
    all_day: 0, created_by: 2, visibility: 'all', assigned_users: assigned.map((id) => ({ id })), ...original,
  }), []);
  delete hooks.__openModal;
  assert.ok(opened, 'das Formular geht auf');
  return openForm(/** @type {any} */ ({ targets, assigned, opened }));
}

const visibilityOf = (/** @type {any} */ panel) => panel.querySelector('#modal-visibility').value;

test('#1632: die Kopie eines Google-Termins behaelt seinen Kalender, auch bei neuer Zuweisung', async () => {
  const panel = await openCopy({ external_source: 'google', source_calendar_ref_id: 21 });
  assert.equal(target(panel), EMMA, 'vor dem Kalender der zugewiesenen Person und dem eigenen Standard');
  await userAssigns(panel, 4, false);
  assert.equal(target(panel), EMMA);
});

test('#1632: Konto und Zielfelder des Originals kommen in der Kopie an', async () => {
  const caldav = { ...TARGETS.caldav[0], calendarRefId: 31 };
  const outlook = { accountId: 6, accountName: 'O', calendarId: 'AQ', calendarName: 'Arbeit' };
  const targets = { google: EMMA_REF.google, caldav: [caldav, { ...caldav, accountId: 5 }], outlook: [outlook] };
  const cases = /** @type {Array<[Record<string, unknown>, string]>} */ ([
    [{ external_source: 'caldav', source_calendar_ref_id: 31, caldav_account_id: 5 }, 'caldav:5|https://dav.example.org/cal/leo/'],
    [{ external_source: 'local', target_google_calendar_id: 'emma@group.calendar.google.com' }, EMMA],
    [{ external_source: 'local', target_caldav_account_id: 5, target_caldav_calendar_url: caldav.calendarUrl }, 'caldav:5|https://dav.example.org/cal/leo/'],
    [{ external_source: 'local', target_outlook_account_id: 6, target_outlook_calendar_id: 'AQ' }, 'outlook:6|AQ'],
  ]);
  for (const [original, expected] of cases) {
    assert.equal(target(await openCopy(original, { targets, assigned: [] })), expected);
  }
});

test('#1632: ein nicht mehr angebotener Kalender wird fuer die Kopie nicht nachgetragen', async () => {
  const gone = 'weg@group.calendar.google.com';
  const panel = await openCopy({ external_source: 'google', source_calendar_ref_id: 99, target_google_calendar_id: gone });
  assert.equal(panel.querySelectorAll('option').some((/** @type {any} */ o) => o.value === `google:${gone}`), false);
  assert.equal(target(panel), '', 'und die Kopie geht nicht zu einem anderen Kalender');
});

test('#1632: ein nur lokal gespeichertes Original bleibt lokal, auch mit Google als eigenem Standard', async () => {
  const panel = await openCopy({ external_source: 'local' });
  assert.equal(target(panel), '');
  assert.equal(visibilityOf(panel), 'all');
  await userAssigns(panel, 3);
  assert.equal(target(panel), '', 'eine neue Zuweisung schickt die Kopie nicht hinaus');
  const select = panel.querySelector('#event-sync-target');
  select.value = EMMA;
  select.dispatch('change');
  assert.equal(target(panel), EMMA, 'die Hand darf es');
});

test('#1632: ein privater iCloud-Termin geht als Kopie nicht an den eigenen Google-Standard', async () => {
  const panel = await openCopy({ external_source: 'apple', source_calendar_ref_id: 50, visibility: 'private' });
  assert.equal(target(panel), '');
  assert.equal(visibilityOf(panel), 'private');
  await userAssigns(panel, 3);
  assert.equal(target(panel), '');
});

test('#1632: die Kopie bleibt im lokalen Kalender des Originals', async () => {
  const before = calendar.state.localCalendars;
  calendar.state.localCalendars = /** @type {any} */ ([{ id: 3, name: 'Home', is_default: true }, { id: 4, name: 'Club' }]);
  try {
    const panel = await openCopy({ external_source: 'local', local_calendar_id: 4 });
    assert.equal(panel.querySelector('#event-local-calendar').value, '4', 'nicht der Standard, der zu iCloud hochladen kann');
  } finally {
    calendar.state.localCalendars = before;
  }
});

test('#1632: aus einem nicht geteilten Abo geht die Kopie privat und nur lokal auf', async () => {
  const panel = await openCopy({ external_source: 'ics', subscription_id: 9, subscription_shared: 0 });
  assert.equal(visibilityOf(panel), 'private');
  assert.equal(target(panel), '');
  await userAssigns(panel, 4, false);
  assert.equal(target(panel), '');
});

test('#1632: aus einem geteilten Abo gilt die Regel fuer neue Termine', async () => {
  const shared = { external_source: 'ics', subscription_id: 9, subscription_shared: 1 };
  const assignee = await openCopy(shared);
  assert.equal(visibilityOf(assignee), 'all');
  assert.equal(target(assignee), LEO, 'der Kalender der einen zugewiesenen Person');
  assert.equal(target(await openCopy(shared, { assigned: [] })), FAMILIE, 'der eigene Standard');
});

// --------------------------------------------------------------------------
// #2424: ein Termin aus einem Kalender-Abo sagt es, in Dialog und Leseansicht
// --------------------------------------------------------------------------

test('#2424: ein abonnierter Termin nennt seine Nur-lesen-Quelle, ein hier geaenderter auch das', async () => {
  const { openEventDetail } = await import('../public/pages/calendar/detail.ts');
  const hooks = /** @type {Record<string, any>} */ (/** @type {unknown} */ (globalThis));
  const before = hooks.__openDetailView;
  /** @param {Record<string, unknown>} over */
  const event = (over) => /** @type {any} */ ({
    id: 9, title: 'Muellabfuhr', start_datetime: '2030-05-01T10:00', end_datetime: '2030-05-01T11:00', visibility: 'all', ...over,
  });
  try {
    for (const [name, over, expected] of /** @type {[string, Record<string, unknown>, string | null][]} */ ([
      ['unveraendert', { external_source: 'ics', user_modified: 0 }, 'calendar.ics.readOnlySource'],
      ['hier geaendert', { external_source: 'ics', user_modified: 1 }, 'calendar.ics.readOnlySource calendar.ics.editedHere'],
      ['eigener Termin', { external_source: 'local', user_modified: 0 }, null],
      ['Google, hier geaendert', { external_source: 'google', user_modified: 1 }, null],
    ])) {
      const html = calendar.buildEventModalContent({ mode: 'edit', event: event(over) });
      assert.equal(html.match(/id="modal-ics-source">([^<]*)</)?.[1] ?? null, expected, `${name}: Dialog`);
      /** @type {any} */
      let shown = null;
      hooks.__openDetailView = (/** @type {any} */ options) => { shown = options; };
      await openEventDetail(event(over));
      const rows = shown.sections.filter((/** @type {any} */ s) => String(s.value).startsWith('calendar.ics.'));
      assert.deepEqual(rows.map((/** @type {any} */ s) => s.value), expected ? [expected] : [], `${name}: Leseansicht`);
    }
  } finally {
    hooks.__openDetailView = before;
  }
});

// --------------------------------------------------------------------------
// #3793: a calendar's own people and visibility for new events
// --------------------------------------------------------------------------

const FAMILY = { id: 1, name: 'Family', color: '#007AFF', is_default: true, default_assignee_user_ids: [], default_visibility: 'all' };
const PARENTS = { id: 2, name: 'Parents', color: '#336699', is_default: false, default_assignee_user_ids: [1, 2], default_visibility: 'assignees' };
const KIDS = { id: 3, name: 'Kids', color: '#993366', is_default: false, default_assignee_user_ids: [3], default_visibility: 'all' };

/**
 * @param {object[]} calendars
 * @param {() => Promise<void>} run
 */
async function withCalendars(calendars, run) {
  const saved = { ...calendar.state };
  Object.assign(calendar.state, {
    localCalendars: calendars, defaultAssignMe: true, currentUserId: 5, defaultSyncTarget: '',
    users: PEOPLE.map((person) => ({ ...person, display_name: person.name })),
  });
  try { await run(); } finally { Object.assign(calendar.state, saved); }
}

const people = (/** @type {FakeEl} */ panel) => /** @type {any} */ (globalThis).__getSelectedUserIds(panel, 'cal_assigned');
async function choose(/** @type {FakeEl} */ panel, /** @type {string} */ selector, /** @type {string | number} */ value) {
  const select = panel.querySelector(selector);
  select.value = String(value);
  select.dispatch('change');
  await settle();
}
const chooseCalendar = (/** @type {FakeEl} */ panel, /** @type {number} */ id) => choose(panel, '#event-local-calendar', id);

test('#3793: choosing a calendar brings its people and visibility, and going back takes them away again', async () => {
  await withCalendars([FAMILY, PARENTS, KIDS], async () => {
    const panel = await openForm({ defaultTarget: '' });
    assert.deepEqual([people(panel), visibilityOf(panel)], [[5], 'all'], 'without presets: "assign new events to me", as before');
    await chooseCalendar(panel, 2);
    assert.deepEqual([people(panel), visibilityOf(panel)], [[1, 2], 'assignees'], 'the calendar beats the personal preset');
    assert.equal(advancedOpen(panel), true, 'a narrower visibility is not hidden behind a closed section');
    await chooseCalendar(panel, 3);
    assert.deepEqual([people(panel), visibilityOf(panel)], [[3], 'all']);
    await chooseCalendar(panel, 1);
    assert.deepEqual([people(panel), visibilityOf(panel)], [[5], 'all']);
  });
});

test('#3793: what somebody chose in the form stays when the calendar changes, field by field', async () => {
  await withCalendars([FAMILY, PARENTS, KIDS], async () => {
    const byPeople = await openForm({ defaultTarget: '' });
    await userAssigns(byPeople, 2);
    await chooseCalendar(byPeople, 2);
    assert.deepEqual([people(byPeople), visibilityOf(byPeople)], [[2, 5], 'assignees'], 'the people stay, the visibility follows');

    const byVisibility = await openForm({ defaultTarget: '' });
    await choose(byVisibility, '#modal-visibility', 'private');
    await chooseCalendar(byVisibility, 2);
    assert.deepEqual([people(byVisibility), visibilityOf(byVisibility)], [[1, 2], 'private'], 'the visibility stays, the people follow');

    const byColumn = await openForm({ defaultTarget: '', assign: [3] });
    await chooseCalendar(byColumn, 2);
    assert.deepEqual(people(byColumn), [3], 'a person named by the People view counts as chosen');
  });
});

test('#3793: the default calendar presets the form as it opens, also when it is the only calendar', async () => {
  for (const calendars of [[{ ...PARENTS, is_default: true }], [{ ...PARENTS, is_default: true }, KIDS]]) {
    await withCalendars(calendars, async () => {
      const panel = await openForm({ defaultTarget: '' });
      assert.deepEqual([people(panel), visibilityOf(panel)], [[1, 2], 'assignees'], `${calendars.length} calendar(s)`);
      const markup = calendar.buildEventModalContent({ mode: 'create', event: /** @type {any} */ (null), date: '2026-10-02', reminder: [] });
      assert.match(markup, /<option value="assignees" selected>/);
    });
  }
});

test('#3793: people from a calendar do not pull the event out of it, people chosen by hand neither', async () => {
  await withCalendars([FAMILY, PARENTS, KIDS], async () => {
    const panel = await openForm({ defaultTarget: '' });
    await chooseCalendar(panel, 3);
    assert.deepEqual(people(panel), [3]);
    assert.equal(target(panel), '', 'Emma has a Google calendar, the event stays in Kids');
    await userAssigns(panel, 4);
    await userAssigns(panel, 3, false);
    assert.deepEqual(people(panel), [4]);
    assert.equal(target(panel), '', 'the chosen calendar carries presets, so it keeps its event');

    const plain = await openForm({ defaultTarget: '' });
    await userAssigns(plain, 5, false);
    await userAssigns(plain, 3);
    assert.equal(target(plain), EMMA, 'a calendar without presets: the assignment picks the target, as before (#1060)');
  });
});

test('#3793: with a synced target the calendar presets wait until the event is a local one', async () => {
  await withCalendars([{ ...PARENTS, is_default: true }, FAMILY], async () => {
    const panel = await openForm();
    assert.equal(target(panel), FAMILIE);
    assert.deepEqual([people(panel), visibilityOf(panel)], [[5], 'all'], 'the event goes to Google, not into Parents');
    await choose(panel, '#event-sync-target', '');
    assert.deepEqual([people(panel), visibilityOf(panel)], [[1, 2], 'assignees'], 'now it is in Parents');
    await choose(panel, '#event-sync-target', FAMILIE);
    assert.equal(visibilityOf(panel), 'assignees', 'a target never widens who sees the event');

    const gone = await openForm({ defaultTarget: 'google:gone@group.calendar.google.com' });
    assert.deepEqual([target(gone), people(gone), visibilityOf(gone)], ['', [1, 2], 'assignees'], 'the own default is not offered any more: local after all');
  });
});

test('#3793: an existing event keeps its people and visibility when it moves to a calendar with presets', async () => {
  await withCalendars([FAMILY, PARENTS], async () => {
    const event = /** @type {any} */ ({
      id: 7, title: 'Dentist', start_datetime: '2026-10-02T09:00', end_datetime: '2026-10-02T10:00', all_day: 0,
      created_by: 4, recurrence_rule: null, assigned_users: [{ id: 3 }], visibility: 'all', local_calendar_id: 1, external_source: 'local',
    });
    const panel = await openForm({ mode: 'edit', event, defaultTarget: '' });
    await chooseCalendar(panel, 2);
    assert.deepEqual([people(panel), visibilityOf(panel)], [[3], 'all']);
  });
});

test('#3793: a person who is no member any more is not preset', async () => {
  await withCalendars([{ ...PARENTS, is_default: true, default_assignee_user_ids: [2, 99] }], async () => {
    let ids;
    /** @type {any} */ (globalThis).__renderUserMultiSelect = (/** @type {unknown} */ _users, /** @type {number[]} */ selected) => { ids = selected; return ''; };
    try {
      calendar.buildEventModalContent({ mode: 'create', event: /** @type {any} */ (null), date: '2026-10-02', reminder: [] });
    } finally { delete /** @type {any} */ (globalThis).__renderUserMultiSelect; }
    assert.deepEqual(ids, [2]);
  });
});

test('#3793: a copy keeps the people and the visibility of its original, whatever its calendar presets', async () => {
  await withCalendars([{ ...PARENTS, is_default: true }, KIDS], async () => {
    // KIDS presets Emma (3) and `all`: neither may reach the copy of a private event.
    const kept = await openCopy({ external_source: 'local', local_calendar_id: 3, visibility: 'private' });
    assert.deepEqual([people(kept), visibilityOf(kept), target(kept)], [[4], 'private', '']);
    await chooseCalendar(kept, 2);
    await chooseCalendar(kept, 3);
    assert.deepEqual([people(kept), visibilityOf(kept)], [[4], 'private'], 'another calendar changes neither');

    // Nobody assigned and visible to all is what the original says, not a gap for the preset.
    const open = await openCopy({ external_source: 'local', local_calendar_id: 2 }, { assigned: [] });
    assert.deepEqual([people(open), visibilityOf(open)], [[], 'all']);
    // The target goes: the copy stays here, in the default calendar with presets, as it was.
    const gone = await openCopy({ external_source: 'google', source_calendar_ref_id: 99, visibility: 'private' });
    assert.deepEqual([target(gone), people(gone), visibilityOf(gone)], ['', [4], 'private']);
  });
});
