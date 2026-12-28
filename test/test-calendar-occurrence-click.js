/**
 * Modul: Welches Vorkommen ein angetippter Serientermin meint (#1607, Punkt 2)
 * Zweck: Die Vorkommen einer Serie tragen alle die id ihrer Stammzeile. Monat,
 *        Woche und Tag suchten den angetippten Termin nur ueber diese id und
 *        bekamen das ERSTE geladene Vorkommen - bei einer taeglichen Serie den
 *        Randtag des Ladefensters, einen Tag vor dem sichtbaren Bereich. Wer
 *        den 17. antippte, sah, bearbeitete und loeschte („nur diesen Termin")
 *        den 14.
 *
 *        GEMESSEN WIRD AM AUFRUFER. Die Ansicht entsteht aus dem echten
 *        Renderer, der Chip aus dem Markup, das er schreibt (Klassen und
 *        data-Attribute, nichts von Hand gesetzt), und geklickt wird ueber den
 *        Listener, den die Ansicht selbst angehaengt hat. Heraus kommt, was die
 *        Detailansicht zeigt, womit das Formular aufgeht und welches Vorkommen
 *        der Loeschdialog nennt. Gestubt sind nur die Huellen (Detailansicht,
 *        Modal) - test-browser-loader.mjs.
 *
 *        Alle Zeitpunkte sind zonenlose Wanduhrzeit an festen Tagen, „heute"
 *        steht im Zustand: nichts haengt an der Uhr des Laufs.
 * Ausfuehren: npm run test:calendar-occurrence-scope
 */
import test from 'node:test';
import assert from 'node:assert/strict';
/** @typedef {import('../public/pages/calendar/state.ts').CalendarEvent} CalendarEvent */

globalThis.window = globalThis.window ?? {};
globalThis.window.matchMedia = () => /** @type {MediaQueryList} */ (/** @type {unknown} */ ({ matches: false }));
globalThis.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {unknown} */ ({ showToast: () => {} }));
// Der Monat misst seine Zellen; ohne Layout gibt es nichts zu messen.
globalThis.ResizeObserver = globalThis.ResizeObserver ?? class { observe() {} disconnect() {} };

const { __test: calendar } = await import('../public/pages/calendar/index.ts');
const { scopeQuestion, settles } = await import('./calendar-scope-question.js');
const { dayHeadingLabel } = await import('../public/utils/day-label.ts');
const { installMiniDom } = await import('./mini-dom.js');
const { inLitDocument } = await import('./lit-markup.js');

const SERIES_ID = 77;
// Der 14. ist der Randtag: das Ladefenster reicht einen Tag vor die sichtbare
// Woche (fetchWindow), und genau dort landete jeder Klick.
const DAYS = ['14', '15', '16', '17', '18', '19', '20', '21', '22'].map((d) => `2026-06-${d}`);

/**
 * @param {string} day
 * @param {{ allDay?: boolean, span?: number }} [opts]  span: Tage eines Ganztagstermins
 */
function occurrence(day, { allDay = false, span = 1 } = {}) {
  const end = allDay && span > 1 ? `2026-06-${String(Number(day.slice(8)) + span - 1).padStart(2, '0')}` : day;
  return {
    id: SERIES_ID,
    series_id: SERIES_ID,
    title: 'Training',
    start_datetime: allDay ? day : `${day}T09:00`,
    end_datetime: allDay ? end : `${day}T10:00`,
    all_day: allDay ? 1 : 0,
    recurrence_rule: 'FREQ=DAILY',
    recurrence_id: day,
    is_recurring_instance: day === DAYS[0] ? 0 : 1,
    is_series_start: day === DAYS[0] ? 1 : 0,
    is_local_recurring_series: true,
    can_override_occurrence: true,
    external_source: 'local',
    assigned_users: [],
  };
}

function withState(extra, fn) {
  const previous = { ...calendar.state };
  Object.assign(calendar.state, {
    cursor: '2026-06-17',
    today: '2026-06-17',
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
  return Promise.resolve().then(fn).finally(() => Object.assign(calendar.state, previous));
}

/** Rendert eine Ansicht und haelt Markup und Listener fest. */
function mount(render) {
  let html = '';
  const nodes = new Map();
  const node = (sel) => {
    if (!nodes.has(sel)) {
      nodes.set(sel, {
        listeners: [],
        addEventListener(type, fn) { this.listeners.push({ type, fn }); },
        getBoundingClientRect: () => ({ top: 0, height: 1440 }),
        dataset: {},
        scrollTop: 0,
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        children: [],
        append() {},
        // Die Agenda schreibt ihre Tage in ihre Liste, nicht in den Container.
        insertAdjacentHTML(/** @type {string} */ _position, /** @type {string} */ markup) { html += markup; },
      });
    }
    return nodes.get(sel);
  };
  const container = {
    replaceChildren() {},
    insertAdjacentHTML(/** @type {string} */ _position, /** @type {string} */ markup) { html += markup; },
    // Ohne Spalte bleibt die Agenda schmal: eine Zeile oeffnet ihren Termin
    // (eventForChip), statt die Auswahl der Detailspalte zu setzen.
    querySelector: (/** @type {string} */ sel) => (sel === '.calendar-agenda-split' ? null : node(sel)),
    querySelectorAll: () => [],
  };
  render(container);
  const fire = (sel, type, event) => {
    for (const l of node(sel).listeners) if (l.type === type) l.fn(event);
  };
  return { html: () => html, fire };
}

const ATTR = /([\w-]+)="([^"]*)"/g;

/**
 * Die Chips der Serie, so wie das Markup sie traegt: Klassen und dataset aus
 * dem geschriebenen Tag, dazu der Tag der Spalte bzw. Zelle, in der er steht
 * (das letzte `data-date` davor).
 */
function chipsOf(html, className) {
  const chips = [];
  const tag = new RegExp(`<div class="([^"]*\\b${className}\\b[^"]*)"([^>]*)>`, 'g');
  for (const m of html.matchAll(tag)) {
    const attrs = Object.fromEntries([...m[2].matchAll(ATTR)].map(([, k, v]) => [k, v]));
    if (attrs['data-id'] !== String(SERIES_ID)) continue;
    /** @type {Record<string, string>} */
    const dataset = {};
    for (const [name, value] of Object.entries(attrs)) {
      if (name.startsWith('data-')) dataset[name.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value;
    }
    const classes = m[1].split(/\s+/).filter(Boolean);
    const el = { dataset, classes };
    const has = (selector) => selector.split(',').some((part) => {
      const cls = /\.([\w-]+)\s*$/.exec(part.trim())?.[1];
      // Ein Nachfahren-Selektor (`.month-bands .cal-band`) trifft den Chip
      // nur, wenn er ein Band ist - das sagt seine eigene Klasse.
      return cls && classes.includes(cls) && (!/\s/.test(part.trim()) || classes.includes('cal-band'));
    });
    el.closest = (selector) => (has(selector) ? el : null);
    el.matches = (selector) => has(selector);
    const before = html.slice(0, m.index);
    let column;
    if (className === 'agenda-event') {
      // Die Agendazeile traegt ihren Tag selbst.
      column = dataset.date ?? null;
    } else if (dataset.occurrence && classes.includes('cal-band')) {
      // Ein Band liegt ueber seiner Zeile, nicht in einer Zelle; es nennt
      // sein Vorkommen selbst (occurrenceAttr), und genau das muss aufgehen.
      column = dataset.occurrence.slice(0, 10);
    } else if (className === 'allday-event' && html.includes('class="week-view__col"')) {
      // Die Zellen der Ganztagszeile tragen keinen Tag, nur ihre Reihenfolge:
      // die n-te Zelle gehoert zur n-ten Tagesspalte des Rasters darunter.
      const cell = (before.match(/class="allday-cell"/g) ?? []).length - 1;
      column = [...html.matchAll(/class="week-view__col" data-date="(\d{4}-\d{2}-\d{2})"/g)][cell]?.[1] ?? null;
    } else {
      column = [...before.matchAll(/data-date="(\d{4}-\d{2}-\d{2})"/g)].at(-1)?.[1] ?? null;
    }
    chips.push({ el, column });
  }
  return chips;
}

/**
 * Der Tag, den die geoeffnete Detailansicht nennt. Seit R18 steht WANN im Kopf
 * und in Worten (`dayHeadingLabel`: "Heute", sonst Wochentag mit Datum) statt
 * als Zeile mit Tagesschluessel - gesucht wird deshalb der Tag der Reihe,
 * dessen Wort die Unterzeile anfuehrt. Jeder Tag hat sein eigenes Wort.
 */
function shownDay(options) {
  const when = options.head?.subtitle;
  assert.ok(when, 'die Detailansicht nennt im Kopf nicht, wann der Termin ist');
  assert.equal(options.head.subtitleLabel, 'calendar.detailWhen', 'Screenreader hoeren weiter "Wann"');
  // Ein mehrtaegiger Termin nennt seine Spanne; sein Tag ist deren Anfang.
  const from = /calendar\.dayRangeLabel\{"from":"(\d{4}-\d{2}-\d{2})"/.exec(String(when))?.[1];
  if (from) return from;
  const hits = DAYS.filter((day) => String(when).startsWith(dayHeadingLabel(day)));
  assert.equal(hits.length, 1, `"${when}" nennt genau einen Tag der Reihe (${hits.join(', ')})`);
  return hits[0];
}

/** Klickt einen Chip ueber den Listener der Ansicht; liefert die geoeffnete Detailansicht. */
function open(view, sel, type, el, extra = {}) {
  let opened = null;
  globalThis.__openDetailView = (options) => { opened = options; };
  globalThis.__apiStub = { get: async () => ({ data: [] }) };
  try {
    // Der Kommentar-Thread in openEventDetail (#3799) zeichnet mit lit-html.
    inLitDocument(() => view.fire(sel, type, { target: el, preventDefault() {}, stopPropagation() {}, ...extra }));
  } finally {
    delete globalThis.__openDetailView;
  }
  return opened;
}

const VIEWS = [
  { name: 'Woche, Zeitblock', view: 'week', render: 'renderWeekView', chip: 'week-event', sel: '#week-cols', type: 'click' },
  { name: 'Woche, Tastatur', view: 'week', render: 'renderWeekView', chip: 'week-event', sel: '.week-view', type: 'keydown', extra: { key: 'Enter' }, self: true },
  { name: 'Woche, Ganztagszeile', view: 'week', render: 'renderWeekView', chip: 'allday-event', sel: '.allday-row', type: 'click', allDay: true },
  { name: 'Tag, Zeitblock', view: 'day', render: 'renderDayView', chip: 'day-event', sel: '#day-col', type: 'click' },
  { name: 'Monat, Chip', view: 'month', render: 'renderMonthView', chip: 'month-day__event', sel: '#month-grid', type: 'click', cell: '.month-day' },
  { name: 'Monat, Band', view: 'month', render: 'renderMonthView', chip: 'cal-band', sel: '#month-grid', type: 'click', allDay: true, span: 2 },
  // Die Tagesansicht zeigt nur den Tag im Zustand; ihre Ganztagszeile nennt ihn nicht.
  { name: 'Tag, Ganztagszeile', view: 'day', render: 'renderDayView', chip: 'allday-event', sel: '.allday-row', type: 'click', allDay: true, day: '2026-06-17' },
  { name: 'Agenda, Zeile', view: 'agenda', render: 'renderAgendaView', chip: 'agenda-event', sel: '#agenda-view', type: 'click', dom: true },
];

for (const spec of VIEWS) {
  test(`${spec.name}: jeder Chip oeffnet das Vorkommen SEINES Tages`, async () => {
    await withState({ view: spec.view, events: DAYS.map((d) => occurrence(d, { allDay: spec.allDay, span: spec.span })) }, () => {
      const restore = spec.dom ? installMiniDom() : () => {};
      let view;
      try { view = mount((c) => calendar[spec.render](c)); } finally { restore(); }
      const chips = chipsOf(view.html(), spec.chip);
      for (const chip of chips) chip.column ??= spec.day ?? null;
      assert.ok(chips.length >= 1, `die Ansicht zeigt keinen Chip der Serie (${spec.chip})`);
      if (spec.view !== 'day') {
        assert.ok(chips.length >= 3, `die Ansicht zeigt nur ${chips.length} Chip(s) - zu wenig, um Vorkommen zu unterscheiden`);
      }
      const seen = [];
      for (const chip of chips) {
        if (spec.self) chip.el.closest = (s) => (/role="button"/.test(s) ? chip.el : null);
        if (spec.cell) {
          // Der Chip steht in seiner Tageszelle; der Listener fragt zuerst nach ihr.
          const inChip = chip.el.closest;
          chip.el.closest = (s) => (s === spec.cell ? { dataset: { date: chip.column } } : inChip(s));
        }
        const opened = open(view, spec.sel, spec.type, chip.el, spec.extra);
        assert.ok(opened, `der Chip am ${chip.column} oeffnete nichts`);
        assert.equal(shownDay(opened), chip.column, `der Chip am ${chip.column} oeffnete ein anderes Vorkommen`);
        seen.push(shownDay(opened));
      }
      // Ein Band ueber den Wochenwechsel steht als zwei Stuecke da; beide
      // nennen dasselbe Vorkommen.
      assert.equal(new Set(seen).size, new Set(chips.map((c) => c.column)).size, 'jedes Vorkommen genau einmal');
      delete globalThis.__apiStub;
    });
  });
}

test('Woche: der Loeschdialog des angetippten Chips nennt dessen Tag, nicht den Randtag', async () => {
  await withState({ view: 'week', events: DAYS.map((d) => occurrence(d)) }, async () => {
    const view = mount((c) => calendar.renderWeekView(c));
    const chip = chipsOf(view.html(), 'week-event').find((c) => c.column === '2026-06-17');
    assert.ok(chip, 'der 17. steht in der Woche');
    const opened = open(view, '#week-cols', 'click', chip.el);
    const remove = opened.actions.find((a) => a.id === 'detail-delete');
    assert.ok(remove, 'die Detailansicht bietet Loeschen an');

    const question = scopeQuestion('cancel');
    const calls = [];
    globalThis.__apiStub = { get: async () => ({ data: [] }), delete: async (path) => { calls.push(path); return { data: null }; } };
    try {
      await settles(remove.onClick({ close: async () => {} }), 'Loeschen');
    } finally {
      question.uninstall();
      delete globalThis.__apiStub;
    }
    const line = String(question.dialogs[0]?.options.content ?? '');
    const named = /calendar\.recurringScopeOccurrence[^<]*?(\d{4}-\d{2}-\d{2})/.exec(line)?.[1];
    assert.equal(named, '2026-06-17', 'der Dialog nennt das angetippte Vorkommen');
    assert.deepEqual(calls, [], 'Abbrechen loescht nichts');
  });
});

test('Woche: Bearbeiten oeffnet das Formular mit dem Tag des angetippten Chips', async () => {
  await withState({ view: 'week', events: DAYS.map((d) => occurrence(d)) }, async () => {
    const view = mount((c) => calendar.renderWeekView(c));
    const chip = chipsOf(view.html(), 'week-event').find((c) => c.column === '2026-06-17');
    const opened = open(view, '#week-cols', 'click', chip.el);
    const forms = [];
    globalThis.__openModal = (options) => forms.push(options);
    globalThis.__apiStub = { get: async () => ({ data: [] }) };
    try {
      await settles(opened.edit.standalone(), 'Bearbeiten');
    } finally {
      delete globalThis.__openModal;
      delete globalThis.__apiStub;
    }
    const content = String(forms[0]?.content ?? '');
    assert.match(content, /2026-06-17/, 'das Formular traegt den angetippten Tag');
    assert.doesNotMatch(content, /2026-06-14/, 'und nicht den Randtag des Ladefensters');
  });
});

// #1997: das Formular wartet auf die Erinnerungen. Oeffnet der Nutzer in dieser
// Zeit einen anderen Dialog (oder verlaesst die Seite), legt es sich nicht
// darueber - openModal() schloesse den anderen mit force.
test('Woche: Bearbeiten - geht inzwischen ein anderer Dialog auf, bleibt das Formular zu (#1997)', async () => {
  await withState({ view: 'week', events: DAYS.map((d) => occurrence(d)) }, async () => {
    const view = mount((c) => calendar.renderWeekView(c));
    const chip = chipsOf(view.html(), 'week-event').find((c) => c.column === '2026-06-17');
    const opened = open(view, '#week-cols', 'click', chip.el);
    const forms = [];
    let kontext = 'detail';
    globalThis.__modalContextId = () => kontext;
    globalThis.__openModal = (options) => forms.push(options);
    globalThis.__apiStub = { get: async () => ({ data: [] }) };
    try {
      const lauf = opened.edit.standalone();
      kontext = 'ein-anderer-dialog';
      await settles(lauf, 'Bearbeiten');
    } finally {
      delete globalThis.__modalContextId;
      delete globalThis.__openModal;
      delete globalThis.__apiStub;
    }
    assert.equal(forms.length, 0, 'das Formular legt sich ueber den Dialog, der waehrend des Wartens aufging');
  });
});

test('ein Chip ohne passendes Vorkommen oeffnet NICHTS statt eines anderen Vorkommens', () => {
  const events = /** @type {CalendarEvent[]} */ (/** @type {unknown} */ (DAYS.map((d) => occurrence(d))));
  assert.equal(calendar.eventForChip(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ dataset: { id: String(SERIES_ID), occurrence: '2026-07-01T09:00' } })), events), null);
  assert.equal(calendar.eventForChip(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ dataset: { id: String(SERIES_ID) } })), events), null,
    'ohne das Attribut ist die id einer Serie nicht eindeutig');
  const single = /** @type {CalendarEvent} */ (/** @type {unknown} */ ({ id: 5, title: 'Einzeln', start_datetime: '2026-06-17T09:00' }));
  assert.equal(calendar.eventForChip(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ dataset: { id: '5' } })), [single]), single,
    'ein Einzeltermin ist ueber seine id eindeutig');
});

// Re-Critique 2026-10-16 (Codex auf #2040): mobil wanderten mehrtaegige
// Ganztagstermine in Baender, aber die Faltung zaehlte nur die Zellen. Drei
// Baender standen in drei eigenen Zeilen ueber dem Raster, und die Faltung
// sprang gar nicht erst an. Eingeklappt stehen sie jetzt als Eintrag in jeder
// Zelle, die sie beruehren; aufgeklappt laufen sie wieder als Band.
test('Woche mobil: mehrtaegige Ganztagstermine falten mit in die eine Zeile', async () => {
  const multi = (id, from, to) => ({
    id, title: `Reise ${id}`, start_datetime: from, end_datetime: to, all_day: 1,
    external_source: 'local', assigned_users: [],
  });
  const events = [multi(501, '2026-06-16', '2026-06-18'), multi(502, '2026-06-16', '2026-06-18'), multi(503, '2026-06-16', '2026-06-18')];
  const prevMatch = globalThis.window.matchMedia;
  globalThis.window.matchMedia = () => /** @type {MediaQueryList} */ (/** @type {unknown} */ ({ matches: true }));
  try {
    for (const expanded of [false, true]) {
      await withState({ view: 'week', events, alldayExpanded: expanded }, () => {
        const html = mount((c) => calendar.renderWeekView(c)).html();
        const row = /<div class="allday-row allday-row--week([^"]*)"[^>]*grid-template-rows:repeat\((\d+),auto\)/.exec(html);
        assert.ok(row, 'die Ganztagszeile fehlt');
        assert.match(row[1], /allday-row--fold/, 'drei Baender falten die Zeile');
        const bands = (html.match(/grid-column:\d+ \/ span \d+;grid-row:\d+/g) || []).length;
        if (!expanded) {
          assert.equal(row[2], '1', 'eingeklappt hat die Zeile genau eine Reihe');
          assert.equal(bands, 0, 'eingeklappt steht kein Band in eigener Zeile');
          assert.match(html, /class="allday-more"[^>]*>\+2</, 'die Zelle nennt die zwei weiteren Termine');
        } else {
          assert.equal(Number(row[2]), 4, 'aufgeklappt drei Bandzeilen plus die Zellen');
          assert.equal(bands, 3, 'aufgeklappt laufen die Termine wieder als Band');
        }
      });
    }
  } finally {
    globalThis.window.matchMedia = prevMatch;
  }
});

test('#4098: markers take part in the fold of the week on a phone, after the entries of the day', async () => {
  const entry = (/** @type {number} */ id, /** @type {number} */ marker, from = '2026-06-17', to = '2026-06-17') => ({ id, title: `Entry ${id}`, start_datetime: from, end_datetime: to, all_day: 1, is_marker: marker, external_source: 'local', assigned_users: [] });
  const events = [entry(601, 1, '2026-06-16', '2026-06-18'), entry(602, 1, '2026-06-16', '2026-06-18'), entry(603, 1), entry(604, 0)];
  const prevMatch = globalThis.window.matchMedia;
  const week = async (/** @type {any[]} */ shown, /** @type {boolean} */ phone, alldayExpanded = false) => {
    globalThis.window.matchMedia = () => /** @type {MediaQueryList} */ (/** @type {unknown} */ ({ matches: phone }));
    let html = '';
    await withState({ view: 'week', events: shown, alldayExpanded }, () => { html = mount((/** @type {any} */ c) => calendar.renderWeekView(c)).html(); });
    return { html, folds: html.includes('allday-row--fold'), rows: Number(/allday-row--week[^>]*grid-template-rows:repeat\((\d+),auto\)/.exec(html)?.[1]), bands: (html.match(/grid-column:\d+ \/ span \d+;grid-row:\d+/g) ?? []).length };
  };
  try {
    const folded = await week(events, true);
    assert.deepEqual([folded.folds, folded.rows, folded.bands], [true, 1, 0], 'one row, no lane of its own');
    const cell = folded.html.split('<div class="allday-cell"').find((part) => part.includes('Entry 604')) ?? '';
    assert.deepEqual([...cell.matchAll(/data-id="(\d+)"/g)].map((m) => m[1]), ['604', '601', '602', '603'], 'the entry first, then the markers');
    assert.match(cell, /class="allday-more"[^>]*>\+3</);
    const open = await week(events, true, true);
    assert.deepEqual([open.folds, open.rows, open.bands], [true, 4, 3]);
    const single = await week([events[0]], true);
    assert.deepEqual([single.folds, single.rows, single.bands], [false, 2, 1], 'one marker alone has nothing to fold');
    const desktop = await week(events, false);
    assert.deepEqual([desktop.folds, desktop.rows, desktop.bands], [false, 4, 3], 'the desktop shows every lane');
  } finally {
    globalThis.window.matchMedia = prevMatch;
  }
});

test('#4098: month, week and day name a marker as one, and nothing else', async () => {
  const entry = (/** @type {number} */ id, /** @type {number} */ marker) => ({ id, title: `Entry ${id}`, start_datetime: '2026-06-17', end_datetime: '2026-06-18', all_day: 1, is_marker: marker, external_source: 'local', assigned_users: [] });
  const events = [entry(701, 1), entry(702, 0)];
  await withState({ view: 'week', events, cursor: '2026-06-17' }, () => {
    for (const render of ['renderWeekView', 'renderDayView']) {
      const html = mount((/** @type {any} */ c) => /** @type {any} */ (calendar)[render](c)).html();
      const name = (/** @type {number} */ id) => new RegExp(`data-id="${id}"[\\s\\S]*?aria-label="([^"]*)"`).exec(html)?.[1] ?? '';
      assert.match(name(701), /^calendar\.markerLabel, Entry 701/, render);
      assert.match(name(702), /^Entry 702/, render);
    }
  });
  const cell = calendar.monthDayAriaLabel('2026-06-17', 2, /** @type {any} */ (events));
  assert.match(cell, /calendar\.markerLabel: Entry 701/);
  assert.doesNotMatch(cell, /calendar\.markerLabel: Entry 702/);
});
