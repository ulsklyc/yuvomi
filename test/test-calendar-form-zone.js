/**
 * Modul: Terminformular, wenn Browser- und Serverzone auseinanderliegen (#1958)
 * Zweck: Ohne Haushaltszone zeigt das Formular einen Termin in der Zone des
 *        BROWSERS (`displayTimeZone()` ist dann null), der Server deutet eine
 *        zonenlose Wanduhrzeit aber in SEINER Zone (`householdTimeZone()` faellt
 *        auf die Prozesszone zurueck). Ein eingelesener Termin liegt als Instant
 *        in der Zeile (`14:00:00Z`); das Formular zeigte ihn in New York als
 *        10:00 und schickte beim Speichern `10:00` als nackte Ziffern zurueck -
 *        gespeichert stand danach 10:00 Serverzeit, vier Stunden daneben, auch
 *        wenn nur der Titel geaendert wurde.
 *
 *        GEMESSEN WIRD DER GANZE WEG. Das Formular entsteht aus dem echten
 *        Markup (`buildEventModalContent`), verdrahtet wird es von
 *        `wireEventForm`, und was `saveEvent` schickt, geht an die echte Route.
 *        Die beiden Zonen sind ausdruecklich getrennt: das Formular rechnet
 *        unter `BROWSER_ZONE`, die Route laeuft unter `SERVER_ZONE` (die
 *        Prozesszone wird fuer die Dauer der Anfrage umgestellt), und eine
 *        Haushaltszone ist nicht gesetzt. Zwei Browserzonen, eine westlich und
 *        eine oestlich von UTC: eine Rechnung, die nur in eine Richtung stimmt,
 *        faellt in der anderen auf.
 *
 *        Zugesichert wird an zwei Enden: die Zeile meint danach denselben
 *        Zeitpunkt wie vorher (die Sicht des Servers), und das neu geoeffnete
 *        Formular zeigt dieselben Ziffern wie vorher (die Sicht des Browsers).
 * Ausfuehren: npm run test:calendar-form-zone
 */
process.env.TZ = 'UTC';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';

const SERVER_ZONE = 'UTC';
const BROWSER_ZONES = ['America/New_York', 'Europe/Berlin'];

globalThis.window = globalThis.window ?? {};
globalThis.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {unknown} */ ({ showToast() {} }));

const dbmod = await import('../server/db.js');
const { createCalendarApp } = await import('./calendar-app.js');
const { householdTimeZone, configuredHouseholdTimeZone, storedToInstantMs } = await import('../server/utils/timezone.js');
const { __test: calendar } = await import('../public/pages/calendar/index.ts');
const { displayTimeZone } = await import('../public/shared/timezone.ts');
const db = dbmod.get();

db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')").run();

// createCalendarApp (test/calendar-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createCalendarApp({
  mount: ['calendar'],
  jsonLimit: '5mb',
  auth: (req, _res, next) => {
    req.authUserId = 1; req.authRole = 'admin';
    req.session = { userId: 1, role: 'admin' };
    req.user = { id: 1, role: 'admin' };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/calendar`)));
test.after(() => server.close());

/** Fuehrt `fn` unter der Prozesszone `zone` aus und stellt sie danach zurueck. */
async function inZone(zone, fn) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try { return await fn(); } finally { process.env.TZ = before; }
}

// --------------------------------------------------------------------------
// Ein Formular-Doppel, gerade gross genug fuer wireEventForm + saveEvent
// (kein jsdom, siehe test/mini-dom.js; dieselbe Bauart wie in
// test-calendar-reminder-after-start.js)
// --------------------------------------------------------------------------

class FakeEl {
  constructor(tag, { id = null } = {}) {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.classes = new Set();
    this.classList = {
      add: (c) => this.classes.add(c),
      remove: (c) => this.classes.delete(c),
      toggle: (c, on) => (on ?? !this.classes.has(c)) ? this.classes.add(c) : this.classes.delete(c),
      contains: (c) => this.classes.has(c),
    };
    this.attrs = {};
    this.dataset = {};
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.style = {};
    this.textContent = '';
    this.value = '';
  }

  append(child) { child.parent = this; this.children.push(child); return child; }
  matches(selector) {
    if (selector.includes(',')) return selector.split(',').some((part) => this.matches(part.trim()));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classes.has(selector.slice(1));
    const attr = /^\[([\w-]+)\]$/.exec(selector);
    if (attr) return attr[1] in this.attrs;
    if (/^[a-z]+$/.test(selector)) return this.tagName === selector.toUpperCase();
    return false;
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
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn); }
  dispatch(type) {
    const event = { type, target: this, preventDefault() {} };
    for (let node = this; node; node = node.parent) {
      for (const fn of [...(node.listeners[type] ?? [])]) fn(event);
    }
  }
  dispatchEvent(/** @type {any} */ event) { this.dispatch(event.type); return true; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  insertAdjacentHTML() {}
}

const attrOf = (markup, id) => {
  const tag = new RegExp(`<[^>]*\\bid="${id}"[^>]*>`).exec(markup)?.[0] ?? '';
  return { value: /\bvalue="([^"]*)"/.exec(tag)?.[1] ?? '', checked: /\schecked\b/.test(tag) };
};

/** Was das echte Formular fuer diesen Termin in seine Felder schreibt. */
function formValues(event, create = null) {
  const markup = calendar.buildEventModalContent(create ? { mode: 'create', ...create } : { mode: 'edit', event });
  const ids = ['modal-start-date', 'modal-start-time', 'modal-end-date', 'modal-end-time',
    'modal-allday-start', 'modal-allday-end'];
  const values = Object.fromEntries(ids.map((id) => [id, attrOf(markup, id).value]));
  values['modal-allday'] = attrOf(markup, 'modal-allday').checked;
  return values;
}

function openDialog(event, create = null, addFields = (/** @type {any} */ _field) => {}) {
  const values = formValues(event, create);
  const panel = new FakeEl('div');
  const field = (id, value = '', tag = 'input') => {
    const el = panel.append(new FakeEl(tag, { id }));
    el.value = value;
    return el;
  };
  field('modal-title', event?.title ?? '');
  const allday = field('modal-allday');
  allday.type = 'checkbox';
  allday.checked = values['modal-allday'];
  field('time-fields', '', 'div');
  field('allday-fields', '', 'div');
  for (const id of ['modal-start-date', 'modal-start-time', 'modal-end-date', 'modal-end-time',
    'modal-allday-start', 'modal-allday-end']) field(id, values[id]);
  field('modal-location', event?.location ?? '');
  field('modal-description', event?.description ?? '');
  field('modal-cancel', '', 'button');
  field('modal-save', '', 'button');
  const toggle = field('modal-reminder-toggle');
  toggle.type = 'checkbox';
  const fields = field('modal-reminder-fields', '', 'div');
  fields.append(new FakeEl('div', { id: 'modal-reminder-rows' }));
  fields.append(new FakeEl('button', { id: 'modal-reminder-add' }));
  addFields(field);
  calendar.wireEventForm(/** @type {HTMLElement} */ (/** @type {unknown} */ (panel)), { mode: create ? 'create' : 'edit', event, reminder: [] });
  return panel;
}

function userSets(el, value, type = 'change') {
  el.value = value;
  el.dispatch(type);
}

/**
 * Faehrt `saveEvent` unter der Browserzone; jede Kalenderanfrage geht unter der
 * Serverzone an die echte Route. Erinnerungen bleiben aussen vor.
 */
async function save(panel, event, mode = 'edit', { closeModal = () => {}, beimSchreiben = () => {} } = {}) {
  const requests = [];
  const forward = (method) => async (path, body) => {
    if (!path.startsWith('/calendar')) return { data: null };
    requests.push({ method, path, body });
    return inZone(SERVER_ZONE, async () => {
      const res = await fetch(`${baseUrl}${path.slice('/calendar'.length) || '/'}`, {
        method: method.toUpperCase(),
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = await res.json();
      assert.equal(res.status < 400, true, `${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
      if (method !== 'get') beimSchreiben();
      return json;
    });
  };
  globalThis.__closeModal = closeModal;
  globalThis.__apiStub = {
    get: forward('get'), post: forward('post'), put: forward('put'),
    patch: forward('patch'), delete: forward('delete'),
  };
  globalThis.__rruleValues = { recurrence_rule: event?.recurrence_rule ?? null, valid_until: true };
  globalThis.__reportFieldError = (_input, message) => { throw new Error(`Feldfehler: ${message}`); };
  try {
    await calendar.saveEvent(panel, mode, event, [], null);
  } finally {
    delete globalThis.__apiStub;
    delete globalThis.__rruleValues;
    delete globalThis.__reportFieldError;
    delete globalThis.__closeModal;
  }
  return requests;
}

function insertEvent({ title, start, end, allDay = false, source = 'caldav' }) {
  return Number(db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, created_by, color, icon, visibility,
       external_source, all_day, user_modified)
    VALUES (?, ?, ?, 1, '#007AFF', 'calendar', 'all', ?, ?, 0)
  `).run(title, start, end, source, allDay ? 1 : 0).lastInsertRowid);
}

const row = (id) => db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);

/** Der Termin, wie ihn das Formular bekommt (die Felder, die es liest). */
const asEvent = (r) => ({ ...r, all_day: r.all_day, assigned_users: [], recurrence_rule: r.recurrence_rule ?? null });

/** Der Zeitpunkt, den der Server in einem gespeicherten Wert liest. */
const serverInstant = (value) => inZone(SERVER_ZONE, () => storedToInstantMs(value, householdTimeZone(db)));

// --------------------------------------------------------------------------
// Vorbedingungen: die Zonen stehen da, wo der Test sie braucht
// --------------------------------------------------------------------------

test('Vorbedingung: keine Haushaltszone, keine Anzeigezone, die Zonen sind getrennt umstellbar', async () => {
  assert.equal(configuredHouseholdTimeZone(db), null, 'ohne Haushaltszone - das ist der Fall aus #1958');
  assert.equal(displayTimeZone(), null, 'das Formular zeigt in der Zone des Browsers');
  for (const zone of BROWSER_ZONES) {
    await inZone(zone, async () => {
      assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, zone, 'die Browserzone greift');
      await inZone(SERVER_ZONE, () => {
        assert.equal(householdTimeZone(db), SERVER_ZONE, 'die Route liest die Serverzone');
      });
    });
  }
});

// --------------------------------------------------------------------------
// Ein Speichern, das die Zeit nicht anfasst, laesst sie stehen
// --------------------------------------------------------------------------

for (const browserZone of BROWSER_ZONES) {
  test(`${browserZone}: Titel-Edit an einem eingelesenen Termin (Instant) verschiebt ihn nicht`, async () => {
    const id = insertEvent({ title: 'Import', start: '2026-10-14T14:00:00Z', end: '2026-10-14T15:00:00Z' });
    const before = row(id);
    const instantStart = await serverInstant(before.start_datetime);
    const instantEnd = await serverInstant(before.end_datetime);

    await inZone(browserZone, async () => {
      const shownBefore = formValues(asEvent(before));
      const panel = openDialog(asEvent(before));
      userSets(panel.querySelector('#modal-title'), 'Import, umbenannt', 'input');
      await save(panel, asEvent(before));

      const after = row(id);
      assert.equal(after.title, 'Import, umbenannt', 'gespeichert wurde');
      assert.equal(await serverInstant(after.start_datetime), instantStart,
        `der Server liest denselben Beginn (vorher ${before.start_datetime}, nachher ${after.start_datetime})`);
      assert.equal(await serverInstant(after.end_datetime), instantEnd,
        `der Server liest dasselbe Ende (vorher ${before.end_datetime}, nachher ${after.end_datetime})`);
      assert.deepEqual(formValues(asEvent(after)), shownBefore, 'das Formular zeigt danach dieselben Ziffern');
    });
  });

  test(`${browserZone}: Titel-Edit an einem lokal angelegten Termin (Wanduhrzeit) laesst ihn stehen`, async () => {
    const id = insertEvent({ title: 'Lokal', start: '2026-10-14T19:00', end: '2026-10-14T20:00', source: 'local' });
    const before = row(id);
    await inZone(browserZone, async () => {
      const shownBefore = formValues(asEvent(before));
      const panel = openDialog(asEvent(before));
      userSets(panel.querySelector('#modal-title'), 'Lokal, umbenannt', 'input');
      await save(panel, asEvent(before));
      const after = row(id);
      assert.equal(after.title, 'Lokal, umbenannt');
      assert.equal(after.start_datetime, before.start_datetime);
      assert.equal(after.end_datetime, before.end_datetime);
      assert.deepEqual(formValues(asEvent(after)), shownBefore);
    });
  });

  test(`${browserZone}: Titel-Edit an einem ganztaegigen Termin laesst seine Tage stehen`, async () => {
    // Zwei Speicherformen: das reine Datum (lokal, CalDAV `VALUE=DATE`) und
    // ein ganztaegiger Termin, der als Mitternacht UTC in der Zeile liegt.
    for (const [start, end] of [['2026-10-14', '2026-10-15'], ['2026-10-14T00:00:00Z', '2026-10-15T00:00:00Z']]) {
      const id = insertEvent({ title: 'Ganztags', start, end, allDay: true });
      const before = row(id);
      await inZone(browserZone, async () => {
        const shownBefore = formValues(asEvent(before));
        const panel = openDialog(asEvent(before));
        userSets(panel.querySelector('#modal-title'), 'Ganztags, umbenannt', 'input');
        await save(panel, asEvent(before));
        const after = row(id);
        assert.equal(after.title, 'Ganztags, umbenannt');
        assert.equal(after.start_datetime.slice(0, 10), before.start_datetime.slice(0, 10),
          `${start}: derselbe Starttag fuer den Server (nachher ${after.start_datetime})`);
        assert.equal(after.end_datetime.slice(0, 10), before.end_datetime.slice(0, 10),
          `${start}: derselbe Endtag fuer den Server (nachher ${after.end_datetime})`);
        assert.deepEqual(formValues(asEvent(after)), shownBefore, `${start}: dieselben Tage im Formular`);
      });
    }
  });

  // ------------------------------------------------------------------------
  // Wer die Zeit aendert, bekommt, was er eingetippt hat
  //
  // Ohne Haushaltszone ist eine eingetippte Uhrzeit eine Wanduhrzeit: der
  // Browser zeigt sie, wie sie eingetippt wurde, und der Server liest sie in
  // seiner Zone. Das ist der Vertrag fuer jeden lokal angelegten Termin seit
  // #829 und nicht Gegenstand von #1958; die Faelle hier halten fest, dass der
  // Fix daran nichts verschiebt.
  // ------------------------------------------------------------------------

  test(`${browserZone}: Neuanlage - der Termin steht danach so da, wie er eingetippt wurde`, async () => {
    await inZone(browserZone, async () => {
      const title = `Neu ${browserZone}`;
      const create = { date: '2026-10-14', time: '19:00' };
      const panel = openDialog(null, create);
      userSets(panel.querySelector('#modal-title'), title, 'input');
      const requests = await save(panel, null, 'create');
      assert.equal(requests.find((r) => r.method === 'post')?.body.start_datetime, '2026-10-14T19:00');
      const created = db.prepare('SELECT * FROM calendar_events WHERE title = ?').get(title);
      assert.equal(created.start_datetime, '2026-10-14T19:00', 'als Wanduhrzeit gespeichert');
      const shown = formValues(asEvent(created));
      assert.equal(shown['modal-start-date'], '2026-10-14');
      assert.equal(shown['modal-start-time'], '19:00', 'und so wieder angezeigt');
    });
  });

  test(`${browserZone}: eine geaenderte Uhrzeit steht danach so im Formular, wie sie eingetippt wurde`, async () => {
    const id = insertEvent({ title: 'Verschoben', start: '2026-10-14T14:00:00Z', end: '2026-10-14T15:00:00Z' });
    const before = row(id);
    await inZone(browserZone, async () => {
      const panel = openDialog(asEvent(before));
      userSets(panel.querySelector('#modal-start-time'), '11:30');
      const requests = await save(panel, asEvent(before));
      const sent = requests.find((r) => r.method === 'put')?.body;
      assert.ok(sent?.start_datetime && sent?.end_datetime, 'Beginn und Ende gehen zusammen mit');
      const after = row(id);
      const shown = formValues(asEvent(after));
      assert.equal(shown['modal-start-time'], '11:30', `angezeigt wie eingetippt (gespeichert ${after.start_datetime})`);
      assert.equal(shown['modal-end-time'], '12:30', 'das Ende ist mit der Dauer mitgewandert');
      assert.equal(/Z$|[+-]\d{2}:?\d{2}$/.test(after.start_datetime), /Z$|[+-]\d{2}:?\d{2}$/.test(after.end_datetime),
        'Beginn und Ende tragen dieselbe Speicherform');
    });
  });

  test(`${browserZone}: nur das Ende geaendert - Beginn und Ende bleiben in derselben Speicherform`, async () => {
    const id = insertEvent({ title: 'Laenger', start: '2026-10-14T14:00:00Z', end: '2026-10-14T15:00:00Z' });
    const before = row(id);
    await inZone(browserZone, async () => {
      const shownBefore = formValues(asEvent(before));
      const panel = openDialog(asEvent(before));
      const [h, m] = shownBefore['modal-end-time'].split(':').map(Number);
      const later = `${String(h + 1).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      userSets(panel.querySelector('#modal-end-time'), later);
      await save(panel, asEvent(before));
      const after = row(id);
      const shown = formValues(asEvent(after));
      assert.equal(shown['modal-start-time'], shownBefore['modal-start-time'], 'der Beginn steht, wo er stand');
      assert.equal(shown['modal-end-time'], later, 'das Ende wie eingetippt');
      assert.equal(/Z$/.test(after.start_datetime), /Z$/.test(after.end_datetime),
        `eine Zeile, eine Speicherform (${after.start_datetime} / ${after.end_datetime})`);
    });
  });
}

// #1997: kommt die Antwort auf "Speichern" erst, nachdem der Nutzer den Dialog
// geschlossen und einen anderen geoeffnet hat, darf das force-Schliessen nur
// den eigenen treffen. Ob der Slot noch denselben Dialog haelt, entscheidet
// closeModal({ context }) in components/modal.js (test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: saveEvent reicht den Kontext von VOR der Anfrage
// hinein - beim Anlegen wie beim Aendern, gefahren gegen die echte Route.
test('#1997: Termin speichern - eine spaete Antwort schliesst nur mit dem Kontext von VOR der Anfrage', async () => {
  const id = insertEvent({ title: 'Spaet', start: '2026-10-14T14:00:00Z', end: '2026-10-14T15:00:00Z' });
  for (const [name, lauf] of [
    ['anlegen', (opts) => {
      const panel = openDialog(null, { date: '2026-10-15', time: '09:00' });
      userSets(panel.querySelector('#modal-title'), 'Spaet angelegt', 'input');
      return save(panel, null, 'create', opts);
    }],
    ['aendern', (opts) => {
      const before = asEvent(row(id));
      const panel = openDialog(before);
      userSets(panel.querySelector('#modal-title'), 'Spaet geaendert', 'input');
      return save(panel, before, 'edit', opts);
    }],
  ]) {
    let kontext = 'eigener-dialog';
    const geschlossen = [];
    globalThis.__modalContextId = () => kontext;
    try {
      const requests = await lauf({
        closeModal: (opts) => { geschlossen.push(opts ?? {}); return true; },
        beimSchreiben: () => { kontext = 'ein-anderer-dialog'; },
      });
      assert.ok(requests.some((r) => r.method !== 'get'), `${name}: Vorbedingung: geschrieben`);
      assert.equal(geschlossen.length, 1, `${name}: genau ein Schliessen (${JSON.stringify(geschlossen)})`);
      assert.equal(geschlossen[0].force, true, `${name}: force wie bisher`);
      assert.equal(geschlossen[0].context, 'eigener-dialog',
        `${name}: geschlossen wird ohne den Kontext von vor der Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
    } finally {
      delete globalThis.__modalContextId;
    }
  }
});

// Die Tageslisten (Agenda, Monatsliste am Telefon, Tagesansicht) folgen der
// Reihenfolge von state.events. Sortiert hat die nur der Server; ein neuer
// Termin wurde angehaengt, ein geaenderter an alter Stelle ersetzt - bis zum
// Neuladen stand er am Ende seines Tages. saveEvent sortiert danach selbst.
test('Termin speichern - der Termin steht danach nach seinem Beginn in state.events', async () => {
  const state = calendar.localCalendarState;
  const vorher = state.events;
  const titel = () => state.events.map((e) => e.title);
  try {
    await inZone(SERVER_ZONE, async () => {
      const neun = asEvent(row(insertEvent({ title: 'Neun', start: '2026-10-21T09:00', end: '2026-10-21T10:00', source: 'local' })));
      const drei = asEvent(row(insertEvent({ title: 'Drei', start: '2026-10-21T15:00', end: '2026-10-21T16:00', source: 'local' })));

      state.events = [neun, drei];
      const panel = openDialog(null, { date: '2026-10-21', time: '12:00' });
      userSets(panel.querySelector('#modal-title'), 'Mittag', 'input');
      await save(panel, null, 'create');
      assert.deepEqual(titel(), ['Neun', 'Mittag', 'Drei'], 'ein neuer Termin steht an seiner Uhrzeit, nicht am Ende des Tages');

      state.events = [neun, drei];
      const verschoben = openDialog(neun);
      userSets(verschoben.querySelector('#modal-start-time'), '17:00');
      await save(verschoben, neun);
      assert.deepEqual(titel(), ['Drei', 'Neun'], 'ein auf spaeter verschobener Termin rueckt hinter die anderen');
    });
  } finally {
    state.events = vorher;
  }
});

// --------------------------------------------------------------------------
// Unabhaengige Felder melden sich zusammen (Critique R19)
// --------------------------------------------------------------------------

test('ein Termin ohne Titel, der vor seinem Beginn endet, nennt beide Fehler auf einmal und schickt nichts', async () => {
  const panel = openDialog(null, /** @type {any} */ ({ date: '2026-10-14' }));
  panel.querySelector('#modal-title').value = '';
  Object.assign(panel.querySelector('#modal-end-date'), { value: '2026-10-13' });
  Object.assign(panel.querySelector('#modal-start-date'), { value: '2026-10-14' });
  /** @type {string[]} */
  const marks = [];
  const g = /** @type {any} */ (globalThis);
  g.__apiStub = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((m) => [m, async (/** @type {string} */ path) => { throw new Error(`${m} ${path}`); }]));
  g.__rruleValues = { recurrence_rule: null, valid_until: true };
  g.__reportFieldError = (/** @type {FakeEl} */ input) => marks.push(String(input.id));
  try {
    await calendar.saveEvent(/** @type {any} */ (panel), 'create', null, [], null);
  } finally {
    delete g.__apiStub; delete g.__rruleValues; delete g.__reportFieldError;
  }
  assert.deepEqual(marks, ['modal-title', 'modal-end-date']);
});

// --------------------------------------------------------------------------
// Aus iCloud entfernen: vom Haken bis in die Zeile
// --------------------------------------------------------------------------

test('der Haken "Aus iCloud entfernen" erreicht die Route, und nur solange er zu sehen ist', async () => {
  const apple = await import('../server/services/apple-calendar.js');
  // Eine Adresse, an der niemand antwortet: der Termin wartet und bleibt so lange verbunden.
  apple.saveCredentials(db, 'http://127.0.0.1:1/', 'u', 'p');
  const before = calendar.localCalendarState.localCalendars;
  calendar.localCalendarState.localCalendars = /** @type {any} */ ([{ id: 1, name: 'Yuvomi', is_default: true, uploads_to_icloud: true }]);
  try {
    for (const [visibility, checked, leaves] of /** @type {[string, boolean, boolean][]} */ ([['private', true, true], ['private', false, false], ['all', true, false]])) {
      const id = insertEvent({ title: 'Arzt', start: '2035-10-14T14:00:00Z', end: '2035-10-14T15:00:00Z', source: 'apple' });
      db.prepare("UPDATE calendar_events SET external_calendar_id = ?, external_object_url = ? WHERE id = ?").run(`arzt-${id}@test`, `http://127.0.0.1:1/cal/arzt-${id}.ics`, id);
      const panel = openDialog(asEvent(row(id)), null, (field) => {
        field('modal-visibility', 'all', 'select');
        field('event-icloud-remove', '', 'div').hidden = true;
        field('modal-icloud-remove').type = 'checkbox';
      });
      userSets(panel.querySelector('#modal-visibility'), 'private');
      assert.equal(panel.querySelector('#event-icloud-remove').hidden, false, 'er erscheint mit der Sichtbarkeit');
      panel.querySelector('#modal-icloud-remove').checked = checked;
      userSets(panel.querySelector('#modal-visibility'), visibility);
      assert.equal(panel.querySelector('#event-icloud-remove').hidden, visibility === 'all');
      const requests = await save(panel, asEvent(row(id)));
      assert.equal('remove_from_icloud' in requests.find((r) => r.method === 'put').body, leaves);
      assert.deepEqual([row(id).external_source, row(id).visibility], ['apple', visibility]);
      const waits = db.prepare('SELECT COUNT(*) AS c FROM calendar_pending_deletions WHERE event_external_id = ?').get(`arzt-${id}@test`).c;
      assert.equal(waits, leaves ? 1 : 0);
    }
  } finally {
    calendar.localCalendarState.localCalendars = before;
    apple.clearCredentials(db);
  }
});

test('mit dem Haken geht nur ein Ziel mit, das jemand in diesem Dialog gewaehlt hat', async () => {
  const apple = await import('../server/services/apple-calendar.js');
  apple.saveCredentials(db, 'http://127.0.0.1:1/', 'u', 'p');
  const before = calendar.localCalendarState.localCalendars;
  calendar.localCalendarState.localCalendars = /** @type {any} */ ([{ id: 1, name: 'Yuvomi', is_default: true, uploads_to_icloud: true }]);
  const old = { target_google_calendar_id: 'old@example.org' };
  try {
    for (const [checked, chosen, sent] of /** @type {[boolean, string, string | null | undefined][]} */ ([
      [true, 'google:old@example.org', undefined],
      [true, 'google:new@example.org', 'new@example.org'],
      [true, '', null],
      [false, 'google:old@example.org', 'old@example.org'],
    ])) {
      const id = insertEvent({ title: 'Arzt', start: '2035-10-14T14:00:00Z', end: '2035-10-14T15:00:00Z', source: 'apple' });
      db.prepare('UPDATE calendar_events SET external_calendar_id = ?, external_object_url = ?, target_google_calendar_id = ? WHERE id = ?')
        .run(`arzt-${id}@test`, `http://127.0.0.1:1/cal/arzt-${id}.ics`, old.target_google_calendar_id, id);
      const event = asEvent(row(id));
      const panel = openDialog(event, null, (field) => {
        field('modal-visibility', 'all', 'select');
        field('event-icloud-remove', '', 'div').hidden = true;
        field('modal-icloud-remove').type = 'checkbox';
      });
      panel.append(new FakeEl('select', /** @type {any} */ ({ id: 'event-sync-target' }))).value = chosen;
      userSets(panel.querySelector('#modal-visibility'), 'private');
      panel.querySelector('#modal-icloud-remove').checked = checked;
      const body = (await save(panel, event)).find((r) => r.method === 'put').body;
      assert.equal(body.target_google_calendar_id, sent, `${checked} ${chosen}`);
    }
  } finally {
    calendar.localCalendarState.localCalendars = before;
    apple.clearCredentials(db);
  }
});

test('nach einer Absage von iCloud sagt das Speichern ohne Haken ausdruecklich nein, sonst nichts', async () => {
  const apple = await import('../server/services/apple-calendar.js');
  apple.saveCredentials(db, 'http://127.0.0.1:1/', 'u', 'p');
  const before = calendar.localCalendarState.localCalendars;
  calendar.localCalendarState.localCalendars = /** @type {any} */ ([{ id: 1, name: 'Yuvomi', is_default: true, uploads_to_icloud: true }]);
  try {
    for (const [refused, visibility, checked, sent] of /** @type {[boolean, string, boolean, boolean | undefined][]} */ ([
      [true, 'private', false, false],
      [true, 'private', true, true],
      [true, 'all', false, undefined],
      [false, 'private', false, undefined],
    ])) {
      const id = insertEvent({ title: 'Arzt', start: '2035-10-14T14:00:00Z', end: '2035-10-14T15:00:00Z', source: 'apple' });
      db.prepare("UPDATE calendar_events SET external_calendar_id = ?, external_object_url = ?, visibility = 'private' WHERE id = ?")
        .run(`arzt-${id}@test`, `http://127.0.0.1:1/cal/arzt-${id}.ics`, id);
      const event = /** @type {any} */ ({ ...asEvent(row(id)), ...(refused ? { icloud_removal_refused: true } : {}) });
      const panel = openDialog(event, null, (field) => {
        field('modal-visibility', 'private', 'select');
        field('event-icloud-remove', '', 'div');
        field('modal-icloud-remove').type = 'checkbox';
      });
      userSets(panel.querySelector('#modal-title'), 'Arzt neu', 'input');
      panel.querySelector('#modal-icloud-remove').checked = checked;
      userSets(panel.querySelector('#modal-visibility'), visibility);
      const { body } = (await save(panel, event)).find((r) => r.method === 'put');
      assert.equal(body.remove_from_icloud, sent, `${refused} ${visibility} ${checked}`);
    }
  } finally {
    calendar.localCalendarState.localCalendars = before;
    apple.clearCredentials(db);
  }
});

for (const mode of /** @type {const} */ (['create', 'edit'])) {
  for (const allDay of [false, true]) {
    test(`an empty start is marked at the field the form shows and nothing is sent (#3714): ${mode}, ${allDay ? 'all-day' : 'timed'}`, async () => {
      const event = mode === 'edit' ? asEvent(row(insertEvent(allDay
        ? { title: 'Trip', start: '2026-10-14', end: '2026-10-15', allDay: true, source: 'local' }
        : { title: 'Dentist', start: '2026-10-14T09:00', end: '2026-10-14T10:00', source: 'local' }))) : null;
      const panel = openDialog(event, event ? null : /** @type {any} */ ({ date: '2026-10-14', time: '09:00' }));
      panel.querySelector('#modal-title').value = 'Dentist';
      panel.querySelector('#modal-allday').checked = allDay;
      const shown = allDay ? 'modal-allday-start' : 'modal-start-date';
      const hidden = allDay ? 'modal-start-date' : 'modal-allday-start';
      panel.querySelector(`#${shown}`).value = '';
      assert.ok(panel.querySelector(`#${hidden}`).value, 'the field of the other form still holds a date');
      /** @type {string[]} */
      const marks = [];
      /** @type {string[]} */
      const sent = [];
      const g = /** @type {any} */ (globalThis);
      g.__apiStub = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((m) => [m, async (/** @type {string} */ path) => {
        sent.push(`${m} ${path}`);
        return { data: null };
      }]));
      g.__rruleValues = { recurrence_rule: null, valid_until: true };
      g.__reportFieldError = (/** @type {FakeEl} */ input) => marks.push(String(input.id));
      try {
        await calendar.saveEvent(/** @type {any} */ (panel), mode, event, [], null);
      } finally {
        delete g.__apiStub; delete g.__rruleValues; delete g.__reportFieldError;
      }
      assert.deepEqual(marks, [shown], 'one message, at the empty field');
      assert.deepEqual(sent, [], 'nothing went to the server');
    });
  }
}

/** The dates and times of the form, as the person reads them. */
const shownDates = (/** @type {FakeEl} */ panel) => {
  const ids = panel.querySelector('#modal-allday').checked
    ? ['modal-allday-start', 'modal-allday-end']
    : ['modal-start-date', 'modal-start-time', 'modal-end-date', 'modal-end-time'];
  return ids.map((id) => panel.querySelector(`#${id}`).value);
};
const flipAllDay = (/** @type {FakeEl} */ panel, /** @type {boolean} */ on) => {
  panel.querySelector('#modal-allday').checked = on;
  panel.querySelector('#modal-allday').dispatch('change');
};
const CREATE = /** @type {any} */ ({ date: '2026-10-14', time: '09:00' });
const shownDay = (/** @type {string} */ key) => {
  const panel = openDialog(null, /** @type {any} */ ({ date: key, time: '09:00' }));
  return panel.querySelector('#modal-start-date').value;
};

test('switching all-day keeps the date that was visible, in both directions (#3829)', () => {
  const panel = openDialog(null, CREATE);
  const [d14, d16, d20] = ['2026-10-14', '2026-10-16', '2026-10-20'].map(shownDay);
  flipAllDay(panel, true);
  assert.deepEqual(shownDates(panel), [d14, d14]);
  userSets(panel.querySelector('#modal-allday-start'), d16);
  flipAllDay(panel, false);
  assert.deepEqual(shownDates(panel), [d16, '09:00', d16, '10:00']);
  userSets(panel.querySelector('#modal-start-date'), d20);
  flipAllDay(panel, true);
  assert.deepEqual(shownDates(panel), [d20, d20]);
});

test('several days stay several days when a time follows (#3829)', () => {
  const panel = openDialog(null, CREATE);
  const [d14, d16] = ['2026-10-14', '2026-10-16'].map(shownDay);
  flipAllDay(panel, true);
  userSets(panel.querySelector('#modal-allday-end'), d16);
  flipAllDay(panel, false);
  assert.deepEqual(shownDates(panel), [d14, '09:00', d16, '10:00']);
  userSets(panel.querySelector('#modal-start-time'), '16:00');
  assert.deepEqual(shownDates(panel), [d14, '16:00', d16, '17:00'], 'the end keeps its distance');
});

test('one day made timed never ends before it begins (#3829)', () => {
  const panel = openDialog(null, /** @type {any} */ ({ date: '2026-10-14', time: '23:30' }));
  const [d14, d15] = ['2026-10-14', '2026-10-15'].map(shownDay);
  flipAllDay(panel, true);
  userSets(panel.querySelector('#modal-allday-end'), d14);
  flipAllDay(panel, false);
  assert.deepEqual(shownDates(panel), [d14, '23:30', d15, '00:30']);
});

test('a suggested time without a date keeps the day of the all-day event (#3829)', async () => {
  const before = globalThis.document;
  globalThis.document = /** @type {any} */ ({ ...before, createElement: (/** @type {string} */ tag) => new FakeEl(tag) });
  /** @type {any} */ (globalThis).__locale = 'en';
  try {
    /** @type {any} */
    let proposal;
    const panel = openDialog(null, CREATE, (/** @type {any} */ field) => {
      proposal = Object.assign(field('modal-quick-add-proposal', '', 'div'), {
        replaceChildren(/** @type {any[]} */ ...nodes) { proposal.children = nodes; },
      });
    });
    panel.querySelector('#modal-save').focus = () => {};
    const d16 = shownDay('2026-10-16');
    flipAllDay(panel, true);
    userSets(panel.querySelector('#modal-allday-start'), d16);
    userSets(panel.querySelector('#modal-title'), 'Conference at 4', 'input');
    proposal.children[1].dispatch('click');
    assert.equal(panel.querySelector('#modal-allday').checked, false, 'reach: "Apply" made it a timed event');
    assert.deepEqual(shownDates(panel), [d16, '16:00', d16, '17:00']);
  } finally {
    globalThis.document = before;
    delete /** @type {any} */ (globalThis).__locale;
  }
});

/* ── The first load follows the household's week start (#3870) ─────────── */

const { stage, frozenDate, installGlobals } = await import('./overview-harness/stage.js');
const { scopedLucide } = await import('./schedule-harness.js');

/**
 * The real render() of the page in the week view, on the household's Wednesday.
 * @param {string | undefined} weekStart
 * @param {(asked: number) => unknown} [events]  the answer to the n-th request for events
 */
async function firstVisit(weekStart, events = () => ({ data: [] })) {
  const page = await import('../public/pages/calendar/index.ts');
  const lucide = scopedLucide();
  /** @type {string[]} */
  const toasts = [];
  const s = stage({
    width: 1280,
    globals: { Date: frozenDate('2026-12-23T12:00:00'), lucide },
    yuvomi: { showToast: (/** @type {string} */ text) => { toasts.push(text); } },
  });
  /** @type {any} */ (s.window).lucide = lucide;
  /** @type {string[]} */
  const asked = [];
  /** @type {boolean[]} */
  const inert = [];
  const undo = installGlobals({
    __apiStub: {
      get: async (/** @type {string} */ path) => {
        if (path.startsWith('/calendar?')) {
          asked.push(path);
          inert.push(Boolean(/** @type {any} */ (s.doc.querySelector('#cal-toolbar'))?.inert));
          return events(asked.length);
        }
        if (path === '/preferences') return { data: weekStart ? { week_start: weekStart } : {} };
        if (path.startsWith('/schedule')) return { data: { entries: [], warnings: [] } };
        return { data: [] };
      },
    },
  });
  const before = { ...calendar.state };
  try {
    s.window.localStorage.setItem('yuvomi-calendar-view', 'week');
    s.doc.body.insertAdjacentHTML('beforeend', '<main id="main-content"><div></div></main>');
    const container = /** @type {any} */ (s.doc.querySelector('#main-content > div'));
    calendar.state.weekStart = 1;
    await page.render(container, { user: /** @type {any} */ ({ id: 1, role: 'admin' }) });
    return {
      asked, toasts, inert: [...inert, Boolean(/** @type {any} */ (s.doc.querySelector('#cal-toolbar'))?.inert)],
      loaded: [calendar.state.rangeFrom, calendar.state.rangeTo],
      days: [...container.querySelectorAll('.week-view__col')].map((/** @type {any} */ el) => el.dataset.date),
      titles: [...container.querySelectorAll('.week-view__col .week-event')].map((/** @type {any} */ el) => [el.closest('.week-view__col').dataset.date, el.textContent.includes('Brunch')]),
      errors: container.querySelectorAll('#cal-body .empty-state--error, #cal-body [role="alert"]').length,
      failed: Boolean(calendar.state.loadError),
    };
  } finally {
    Object.assign(calendar.state, before);
    undo();
    s.restore();
  }
}

/** An event on the first day of the week that starts on Saturday or Sunday. @param {string} day */
const brunch = (day) => ({ data: [{ id: 1, title: 'Brunch', start_datetime: `${day}T10:00`, end_datetime: `${day}T11:00`, all_day: 0, assigned_users: [] }] });

for (const [weekStart, from, to] of [['sunday', '2026-12-20', '2026-12-26'], ['saturday', '2026-12-19', '2026-12-25']]) {
  test(`the first load holds every day of a week that starts on ${weekStart} (#3870)`, async () => {
    const seen = await firstVisit(weekStart, (n) => (n === 1 ? { data: [] } : brunch(from)));
    assert.deepEqual([seen.days[0], seen.days.at(-1), seen.days.length], [from, to, 7]);
    assert.deepEqual(seen.loaded, [from, to], 'what is loaded is what is shown');
    assert.deepEqual(seen.titles, [[from, true]]);
    assert.deepEqual([seen.asked.length, seen.failed, seen.errors], [2, false, 0]);
    assert.deepEqual(seen.inert, [true, true, false], 'the header waits for the second answer too');
  });
}

test('a week that starts on Monday asks once, also when the preferences say nothing (#3870)', async () => {
  for (const weekStart of [undefined, 'monday']) {
    const seen = await firstVisit(weekStart);
    assert.deepEqual([seen.asked.length, seen.loaded, seen.days[0]], [1, ['2026-12-21', '2026-12-27'], '2026-12-21']);
  }
});

test('one failed request of the first load: the second decides, and an error is said once (#3870)', async () => {
  const fail = () => { throw new Error('down'); };
  const second = await firstVisit('sunday', (n) => (n === 1 ? brunch('2026-12-22') : fail()));
  assert.deepEqual([second.failed, second.errors, second.days, second.toasts], [true, 1, [], []], 'the error card instead of an empty week');
  const first = await firstVisit('sunday', (n) => (n === 1 ? fail() : brunch('2026-12-20')));
  assert.deepEqual([first.failed, first.errors, first.titles, first.toasts], [false, 0, [['2026-12-20', true]], []]);
});
