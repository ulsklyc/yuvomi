/**
 * Modul: Waste collection - Kalenderprojektion (#1063 Phase 5)
 * Zweck: die Waste-Ebene im Kalender - der geraetelokale Ebenen-Schalter
 *        (availableLayers/activeFilterCount/Reset, wie holidays/schedule/
 *        birthdays), der eigenstaendige Bereichs-Fetch (loadWasteRange, mit
 *        eigenem Fehlerzustand statt eines mit events/tasks/holidays/schedule
 *        geteilten), das Personenfilter-Ausnehmen (haushaltsweit, wie
 *        Feiertage), und die Darstellung/Klick-Verdrahtung je echtem
 *        Ansichts-Aufrufer (Monat/Woche/Tag/Agenda) - ein Klick fuehrt direkt
 *        in die Waste-Seite, nie in den Termin-Editor.
 *
 *        Folgt demselben bespoke test()/assert()-Muster wie test-calendar.js
 *        (nicht node:test), weil dieselben __test-Exporte, denselben
 *        fakeContainer()/globalThis.window-Swap und dieselbe
 *        renderWeekView()/renderDayView()-Aufrufer-Konvention wiederverwendet
 *        werden. Der Loader-Stub von /i18n.js echoet t('key', values) als
 *        "key" + JSON.stringify(values) - Assertions pruefen also gegen diese
 *        vorhersagbare Form, nicht gegen echten Uebersetzungstext.
 * Ausführen: node --loader ./test/test-browser-loader.mjs test/test-waste-calendar.js
 */

import { installMiniDom } from './mini-dom.js';
const { __test: calendarHelpers } = await import('../public/pages/calendar/index.ts');
const permissions = await import('../public/permissions.ts');
/** @typedef {import('../public/pages/calendar/state.ts').CalendarWasteOccurrence} CalendarWasteOccurrence */

let passed = 0;
let failed = 0;

/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${/** @type {Error} */ (err).message}`); failed++; }
}
/** @param {unknown} cond @param {string} [msg] */
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion fehlgeschlagen'); }
/** Asynchrone Faelle laufen am Ende der Suite nacheinander, vor dem Ergebnis. */
/** @type {Array<[string, () => Promise<void>]>} */
const asyncTests = [];
/** @param {string} name @param {() => Promise<void>} fn */
function asyncTest(name, fn) { asyncTests.push([name, fn]); }


// -------------------------------------------------------------------------
// Fixtures
// -------------------------------------------------------------------------

function occurrence(overrides = {}) {
  return /** @type {CalendarWasteOccurrence} */ (/** @type {unknown} */ ({
    key: '1:2026-09-10', date_key: '2026-09-10', type_id: 1,
    type_name: 'Bioabfall', type_icon: 'trash-2', type_color: '#4CAF50',
    type_sort_order: 0, moved: false, coalesced: false,
    origins: [{ kind: 'schedule', schedule_id: 1, original_date: null, moved: false }],
    deep_link: '?type=1&date=2026-09-10',
    ...overrides,
  }));
}

/** Ein Klick-Ziel, das nur den angegebenen Selektor(en) "ist" - alles andere
 *  liefert closest() als null, wie ein echtes DOM-Element ausserhalb des
 *  passenden Vorfahren. */
function fakeClickTarget(matches = [], dataset = {}) {
  return {
    dataset,
    closest(selector) { return matches.includes(selector) ? this : null; },
  };
}

/** Ein Container, der (anders als ein reines HTML-Sammelbecken) registrierte
 *  Click-/Keydown-Handler je Selektor festhaelt, damit ein Test sie mit einem
 *  synthetischen Event tatsaechlich AUSLOESEN kann - die einzige Weise, den
 *  echten Delegations-Code in renderWeekView()/renderDayView()/
 *  renderMonthView()/renderAgendaView() zu pruefen, statt nur ihre
 *  HTML-Ausgabe. */
function listenerContainer() {
  let html = '';
  const listeners = new Map();
  const elFor = (selector) => ({
    addEventListener: (evt, handler) => listeners.set(`${selector}::${evt}`, handler),
    getBoundingClientRect: () => ({ height: 1440 }),
    scrollTop: 0,
    observe() {}, disconnect() {},
    // Seit R23 S11 setzt die Agenda ihre Tage IN die Liste (`#agenda-view`,
    // utils/row-fill.ts) - der Stub haengt sie an denselben Text.
    insertAdjacentHTML: (_pos, chunk) => { html += chunk; },
  });
  return {
    replaceChildren: () => { html = ''; },
    insertAdjacentHTML: (_pos, chunk) => { html += chunk; },
    querySelector: (selector) => elFor(selector),
    querySelectorAll: () => [],
    get html() { return html; },
    fire(selector, evt, event) {
      const handler = listeners.get(`${selector}::${evt}`);
      if (!handler) throw new Error(`kein Listener fuer ${selector}::${evt} registriert`);
      handler(event);
    },
  };
}

class FakeResizeObserver {
  constructor(cb) { this.cb = cb; }
  observe() {}
  disconnect() {}
}

/** Fuehrt fn() mit einem sauberen state/window/ResizeObserver-Fixture aus und
 *  stellt beides hinterher wieder her - wie withOverlappingScheduleState() in
 *  test-calendar.js. */
function withWasteViewState(extra, windowExtra, fn) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const previousWindow = globalThis.window;
  const hadRO = Object.prototype.hasOwnProperty.call(globalThis, 'ResizeObserver');
  const previousRO = globalThis.ResizeObserver;
  const previousState = { ...calendarHelpers.state };
  const navigated = [];
  try {
    globalThis.ResizeObserver = FakeResizeObserver;
    globalThis.window = {
      matchMedia: () => ({ matches: false }),
      yuvomi: { navigate: (path) => navigated.push(path), isModuleDisabled: () => false },
      ...windowExtra,
    };
    Object.assign(calendarHelpers.state, {
      cursor: '2026-09-10',
      today: '2026-09-10',
      weekStart: 1,
      layerSchedule: true,
      layerWaste: true,
      layerHolidays: true,
      layerBirthdays: true,
      assignedToMe: false,
      people: new Set(),
      events: [],
      tasks: [],
      holidays: [],
      users: [],
      scheduleEntries: [],
      wasteOccurrences: [],
      ...extra,
    });
    fn(navigated);
  } finally {
    Object.assign(calendarHelpers.state, previousState);
    if (hadWindow) globalThis.window = previousWindow; else delete globalThis.window;
    if (hadRO) globalThis.ResizeObserver = previousRO; else delete globalThis.ResizeObserver;
  }
}

// -------------------------------------------------------------------------
// wasteOccurrencesOnDay(): Ebene, kein Personenfilter (#1054-Muster)
// -------------------------------------------------------------------------

test('wasteOccurrencesOnDay(): filtert nach Tag und respektiert allein layerWaste', () => {
  withWasteViewState({
    wasteOccurrences: [occurrence(), occurrence({ key: '2:2026-09-11', date_key: '2026-09-11', type_id: 2 })],
  }, {}, () => {
    assert(calendarHelpers.wasteOccurrencesOnDay('2026-09-10').length === 1, 'nur der Tag muss zaehlen');
    calendarHelpers.state.layerWaste = false;
    assert(calendarHelpers.wasteOccurrencesOnDay('2026-09-10').length === 0, 'layerWaste=false muss die Ebene komplett verbergen');
  });
});

test('wasteOccurrencesOnDay(): UNBEEINFLUSST vom Personenfilter und "Mir zugewiesen" - Waste ist haushaltsweit (#1054)', () => {
  withWasteViewState({
    wasteOccurrences: [occurrence()],
    users: [{ id: 1 }, { id: 2 }],
    currentUserId: 2,
  }, {}, () => {
    calendarHelpers.state.people = new Set([1]);
    assert(calendarHelpers.wasteOccurrencesOnDay('2026-09-10').length === 1,
      'eine Waste-Abholung gehoert niemandem einzeln - der Personenfilter darf sie nicht wegnehmen');
    calendarHelpers.state.people = new Set();
    calendarHelpers.state.assignedToMe = true;
    assert(calendarHelpers.wasteOccurrencesOnDay('2026-09-10').length === 1,
      '"Mir zugewiesen" darf Waste ebenfalls nicht filtern');
  });
});

// -------------------------------------------------------------------------
// wasteEnabled(): Modul-Abschaltung UND Leserechte (staerker als scheduleEnabled)
// -------------------------------------------------------------------------

test('wasteEnabled(): false, wenn das Modul abgeschaltet ist', () => {
  withWasteViewState({}, { yuvomi: { isModuleDisabled: () => true, navigate: () => {} } }, () => {
    assert(calendarHelpers.wasteEnabled() === false);
  });
});

test('wasteEnabled(): false, wenn das Modul zwar an, aber ohne Leserechte ist (moduleAccess=none)', () => {
  const saved = permissions.getPermissions();
  try {
    permissions.setPermissions({ admin: false, modules: { waste: 'none' }, widgets: {} });
    withWasteViewState({}, {}, () => {
      assert(calendarHelpers.wasteEnabled() === false,
        'wasteEnabled() verlangt "eingeschaltet UND lesbar" - staerker als scheduleEnabled(), das nur die Abschaltung prueft');
    });
  } finally {
    permissions.setPermissions(saved);
  }
});

test('wasteEnabled(): true, wenn eingeschaltet und lesbar (Standard ohne geladene Rechte: fail-open)', () => {
  withWasteViewState({}, {}, () => {
    assert(calendarHelpers.wasteEnabled() === true);
  });
});

// -------------------------------------------------------------------------
// activeFilterCount() / availableLayers(): dieselbe Ebenen-Buchhaltung wie
// holidays/school/schedule/birthdays
// -------------------------------------------------------------------------

test('activeFilterCount(): die AUS-Vorgabe der Waste-Ebene zaehlt nie - nur eine gewaehlte Typ-Teilmenge (Round-3-Blocker)', () => {
  // Modul an, unangetastete Vorgaben (Ebene aus, keine Typ-Teilmenge): 0.
  // Die AUS-Stellung IST die Vorgabe (Opt-in) und nimmt nichts weg - vorher
  // stand hier ab dem ersten Laden eine 1, die auch "Filter zuruecksetzen"
  // nie loswurde, weil der Reset layerWaste selbst auf false setzt.
  withWasteViewState({ layerWaste: false, wasteVisibleTypeIds: new Set(), layerBirthdays: true, holidayPrefs: {} }, {}, () => {
    const untouched = calendarHelpers.activeFilterCount();
    assert(untouched === 0, `unangetastete Vorgaben duerfen keinen Filter zaehlen: ${untouched}`);
  });
  // Ebene an + gewaehlte Typ-Teilmenge: 1 - die Teilmenge blendet wirklich
  // etwas aus, also darf und muss sie zaehlen.
  withWasteViewState({ layerWaste: true, wasteVisibleTypeIds: new Set([1]), layerBirthdays: true, holidayPrefs: {} }, {}, () => {
    const subset = calendarHelpers.activeFilterCount();
    assert(subset === 1, `eine gewaehlte Typ-Teilmenge muss als ein Filter zaehlen: ${subset}`);
  });
  // Modul aus (Kontrolle): 0 - kein Filter, den niemand umschalten kann.
  withWasteViewState(
    { layerWaste: false, wasteVisibleTypeIds: new Set(), layerBirthdays: true, holidayPrefs: {} },
    { yuvomi: { isModuleDisabled: () => true, navigate: () => {} } },
    () => {
      const withoutModule = calendarHelpers.activeFilterCount();
      assert(withoutModule === 0, `ein abgeschaltetes Modul darf keinen Filter zaehlen: ${withoutModule}`);
    },
  );
});

test('availableLayers(): enthaelt die waste-Zeile nur, wenn wasteEnabled() true ist', () => {
  withWasteViewState({ layerWaste: true, holidayPrefs: {} }, {}, () => {
    const rows = calendarHelpers.availableLayers();
    const row = rows.find((r) => r.key === 'waste');
    assert(row, 'die waste-Zeile fehlt, obwohl das Modul lesbar ist');
    assert(row.checked === true && row.color === null,
      'wie die schedule-Zeile traegt waste keinen Farbfleck (gemischte Typfarben, keine Legende)');
  });
  withWasteViewState(
    { holidayPrefs: {} },
    { yuvomi: { isModuleDisabled: () => true, navigate: () => {} } },
    () => {
      const rows = calendarHelpers.availableLayers();
      assert(!rows.find((r) => r.key === 'waste'), 'ein abgeschaltetes Modul darf keine Schalterzeile anbieten');
    },
  );
});

// -------------------------------------------------------------------------
// Der Schalter der Waste-Ebene und ihr eigener Abruf, am echten Aufrufer:
// das Filterblatt (openCalendarFilters ueber utils/filter-sheet.ts, ein
// Umlegen und der Reset-Knopf), die Wiederherstellung beim Seitenstart
// (restoreLayers) und loadRange() mit einem api-Stub.
// -------------------------------------------------------------------------

/**
 * Ein Speicher wie localStorage, nur fuer diese Suite.
 * @param {Record<string, string>} [initial]
 */
function memoryStorage(initial = {}) {
  /** @type {Map<string, string>} */
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (/** @type {string} */ k) => map.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => { map.set(k, String(v)); },
    removeItem: (/** @type {string} */ k) => { map.delete(k); },
  };
}

const WASTE_KEY = 'yuvomi:calendar:layer:waste';

/**
 * Oeffnet das echte Filterblatt in einem Doppel und gibt zurueck, was ein
 * Mensch daran tun kann: einen Ebenen-Schalter umlegen, Zuruecksetzen klicken.
 */
/**
 * @typedef {object} FilterSheetHandles
 * @property {(layer: string, checked: boolean) => void} toggleLayer
 * @property {() => void} clickReset
 */
/**
 * @param {ReturnType<typeof memoryStorage>} storage
 * @param {(sheet: FilterSheetHandles) => void} fn
 */
function withFilterSheet(storage, fn) {
  /** @typedef {(event?: { target: unknown }) => void} SheetListener */
  /** @type {Record<string, SheetListener[]>} */
  const listeners = { change: [], click: [], reset: [] };
  const reset = { addEventListener: (/** @type {string} */ type, /** @type {SheetListener} */ f) => { if (type === 'click') listeners.reset.push(f); } };
  const panel = {
    addEventListener: (/** @type {string} */ type, /** @type {SheetListener} */ f) => { listeners[type]?.push(f); },
    querySelector: (/** @type {string} */ sel) => (sel === '[data-filter-sheet-reset]' ? reset : null),
    querySelectorAll: () => [],
  };
  const host = /** @type {{ __openModal?: () => void }} */ (/** @type {unknown} */ (globalThis));
  const saved = {
    doc: globalThis.document, ls: globalThis.localStorage, input: globalThis.HTMLInputElement,
    open: host.__openModal, win: globalThis.window, hadWin: 'window' in globalThis,
    element: globalThis.HTMLElement, hadElement: 'HTMLElement' in globalThis,
  };
  // Das geteilte Blatt reicht nur Elemente an onChange weiter
  // (`e.target instanceof HTMLElement`), die Seite nur Checkboxen
  // (`instanceof HTMLInputElement`); ohne `popover` im Prototyp bleibt es Sheet.
  class FakeElement {}
  class FakeInput extends FakeElement { constructor(/** @type {object} */ props) { super(); Object.assign(this, props); } }
  globalThis.HTMLElement = /** @type {typeof HTMLElement} */ (/** @type {unknown} */ (FakeElement));
  globalThis.HTMLInputElement = /** @type {typeof HTMLInputElement} */ (/** @type {unknown} */ (FakeInput));
  globalThis.localStorage = /** @type {Storage} */ (/** @type {unknown} */ (storage));
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ querySelector: (/** @type {string} */ sel) => (sel.includes('.modal-panel') ? panel : null) }));
  globalThis.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({ matchMedia: () => ({ matches: false }) }));
  host.__openModal = () => {};
  const page = /** @type {HTMLElement} */ (/** @type {unknown} */ ({ isConnected: true, querySelector: () => null, querySelectorAll: () => [] }));
  calendarHelpers.setContainerForTest(page);
  try {
    calendarHelpers.openCalendarFilters();
    fn({
      toggleLayer(layer, checked) {
        const input = new FakeInput({ dataset: { filterLayer: layer }, checked });
        for (const f of listeners.change) f({ target: input });
      },
      clickReset() { for (const f of listeners.reset) f(); },
    });
  } finally {
    calendarHelpers.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ (null)));
    globalThis.document = saved.doc;
    globalThis.localStorage = saved.ls;
    globalThis.HTMLInputElement = saved.input;
    const loose = /** @type {{ HTMLElement?: unknown, window?: unknown }} */ (/** @type {unknown} */ (globalThis));
    if (saved.hadElement) globalThis.HTMLElement = saved.element; else delete loose.HTMLElement;
    host.__openModal = saved.open;
    if (saved.hadWin) globalThis.window = saved.win; else delete loose.window;
  }
}

test('die Waste-Ebene startet AUS: Erststand und Wiederherstellung sind Opt-in, anders als holidays/school/schedule/birthdays', () => {
  assert(calendarHelpers.state.layerWaste === false,
    'der Erststand von state.layerWaste muss false sein, wie DEFAULT_HIDDEN_WIDGETS es fuer das Dashboard-Widget bereits vorgibt');
  const saved = globalThis.localStorage;
  const before = { ...calendarHelpers.state };
  try {
    for (const [stored, expected] of /** @type {Array<[string | null, boolean]>} */ ([[null, false], ['false', false], ['true', true], ['1', false]])) {
      globalThis.localStorage = /** @type {Storage} */ (/** @type {unknown} */ (memoryStorage(stored === null ? {} : { [WASTE_KEY]: stored })));
      calendarHelpers.restoreLayers();
      assert(calendarHelpers.state.layerWaste === expected,
        `gespeichert ${stored}: die Ebene muss ${expected ? 'an' : 'aus'} sein - nur ein ausdrueckliches 'true' schaltet sie ein`);
      assert(calendarHelpers.state.layerHolidays === true, 'die Feiertage bleiben Opt-out: ohne eigenen Eintrag an');
    }
  } finally {
    globalThis.localStorage = saved;
    Object.assign(calendarHelpers.state, before);
  }
});

test('Filterblatt: der Waste-Schalter schreibt state.layerWaste und den eigenen Schluessel, wie holidays/school/schedule/birthdays', () => {
  const before = { ...calendarHelpers.state };
  const storage = memoryStorage();
  try {
    withFilterSheet(storage, (sheet) => {
      sheet.toggleLayer('waste', true);
      assert(calendarHelpers.state.layerWaste === true, 'die Checkbox im Blatt aendert state.layerWaste');
      assert(storage.map.get(WASTE_KEY) === 'true', 'und merkt es sich auf dem Geraet');
      sheet.toggleLayer('waste', false);
      assert(calendarHelpers.state.layerWaste === false && storage.map.get(WASTE_KEY) === 'false', 'und wieder aus');
    });
  } finally {
    Object.assign(calendarHelpers.state, before);
  }
});

test('Filterblatt: Zuruecksetzen stellt die Waste-Ebene auf IHRE Vorgabe (aus), die uebrigen Ebenen auf an', () => {
  const before = { ...calendarHelpers.state, wasteVisibleTypeIds: new Set(calendarHelpers.state.wasteVisibleTypeIds) };
  const storage = memoryStorage({ [WASTE_KEY]: 'true' });
  Object.assign(calendarHelpers.state, { layerWaste: true, layerHolidays: false, wasteVisibleTypeIds: new Set([2]) });
  try {
    withFilterSheet(storage, (sheet) => sheet.clickReset());
    assert(calendarHelpers.state.layerWaste === false, 'Reset heisst "auf die Vorgabe zurueck" - die Waste-Vorgabe ist AUS');
    assert(storage.map.get(WASTE_KEY) === 'false', 'Reset muss den Waste-Schluessel im localStorage auf false setzen');
    assert(calendarHelpers.state.layerHolidays === true, 'die Feiertage sind wieder an - der Reset lief wirklich');
  } finally {
    Object.assign(calendarHelpers.state, before);
  }
});

const { loadRange, reloadRangeQuietly } = await import('../public/pages/calendar/data.ts');

/**
 * loadRange() fuer die Woche um 2026-09-10 gegen einen api-Stub. `answer`
 * beantwortet jeden Pfad; geworfen wird, was es wirft.
 * @param {(path: string) => unknown} answer
 * @param {{ moduleOff?: boolean, load?: (from: string, to: string) => Promise<unknown> }} [opts]
 */
async function loadWeek(answer, { moduleOff = false, load = loadRange } = {}) {
  const before = { ...calendarHelpers.state };
  /** @type {string[]} */
  const requests = [];
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  const host = /** @type {{ __apiStub?: unknown, navigator?: unknown, window?: { yuvomi?: unknown } }} */ (/** @type {unknown} */ (globalThis));
  host.window = host.window ?? {};
  const win = host.window;
  const savedYuvomi = win.yuvomi;
  win.yuvomi = { ...(savedYuvomi ?? {}), isModuleDisabled: (/** @type {string} */ m) => moduleOff && m === 'waste' };
  Object.assign(calendarHelpers.state, { view: 'week', cursor: '2026-09-10', wasteOccurrences: [], wasteLoadError: null, loadError: null });
  const { from, to } = calendarHelpers.getRangeForView('week', '2026-09-10');
  const get = async (/** @type {string} */ path) => { requests.push(String(path)); return answer(String(path)); };
  host.__apiStub = { get, getWithSource: async (/** @type {string} */ path) => ({ data: await get(path), fromCache: false }) };
  try {
    await load(from, to);
    return { requests, state: { ...calendarHelpers.state } };
  } finally {
    delete host.__apiStub;
    if (savedNav) Object.defineProperty(globalThis, 'navigator', savedNav); else delete host.navigator;
    if (savedYuvomi === undefined) delete win.yuvomi; else win.yuvomi = savedYuvomi;
    Object.assign(calendarHelpers.state, before);
  }
}

const FOUND = [occurrence()];

asyncTest('loadRange(): die Waste-Ebene ist geladen, wenn loadRange() zurueckkehrt', async () => {
  // Die Waste-Antwort kommt als LETZTE, nach allen anderen Quellen: geladen
  // ist sie nur, wenn loadRange() auf sie wartet.
  const { state } = await loadWeek(async (path) => {
    if (!path.startsWith('/waste/')) return { data: [] };
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { data: FOUND };
  });
  assert(state.wasteOccurrences.length === 1, 'render()/reloadForView() saehen sonst eine unvollstaendige Waste-Ebene');
});

// The quiet reload after a change on another device (#2994).
const EVENT = { id: 1, title: 'Arzt', start_datetime: '2026-09-10T09:00' };
const TASK = { id: 5, title: 'Muell', due_date: '2026-09-10', status: 'open' };
const refused = (/** @type {number} */ status) => Object.assign(new Error(`status ${status}`), { status });

asyncTest('reloadRangeQuietly(): a member without the tasks module still gets the new events', async () => {
  /** @type {unknown} */
  let applied;
  const { state } = await loadWeek((path) => {
    if (path.startsWith('/tasks')) throw refused(403);
    return { data: [EVENT] };
  }, { load: async (from, to) => { applied = await reloadRangeQuietly(from, to, () => false); } });
  assert(applied === true, 'otherwise the page asks again every ten seconds and never shows the change');
  assert(state.events.length === 1 && state.tasks.length === 0, 'the events are there, without tasks');
});

asyncTest('reloadRangeQuietly(): any other failure of the tasks keeps what is on screen', async () => {
  /** @type {unknown} */
  let failed = null;
  const { state } = await loadWeek((path) => {
    if (path.startsWith('/tasks')) throw refused(500);
    return { data: [EVENT] };
  }, { load: async (from, to) => {
    Object.assign(calendarHelpers.state, { events: [], tasks: [TASK] });
    failed = await reloadRangeQuietly(from, to, () => false).then((ok) => ok === false, () => true);
  } });
  assert(failed === true, 'it counts as failed, so the page tries again');
  assert(state.tasks.length === 1 && state.events.length === 0, 'nothing on screen changed');
});

asyncTest('loadRange(): ein Waste-Fehler bleibt bei Waste - die Termine laden, state.loadError bleibt leer', async () => {
  const boom = new Error('waste down');
  const { state } = await loadWeek((path) => {
    if (path.startsWith('/waste/')) throw boom;
    if (path.startsWith('/calendar?')) return { data: [{ id: 1, title: 'Arzt', start_datetime: '2026-09-10T09:00' }] };
    return { data: [] };
  });
  assert(state.wasteLoadError === boom, 'ein echter Ladefehler setzt state.wasteLoadError (#1063 Phase 5)');
  assert(state.loadError === null, 'unabhaengig von state.loadError - kein geteilter Fehlerzustand');
  assert(state.events.length === 1, 'die Termine kommen trotzdem');
});

asyncTest('loadRange(): ein Termin-Fehler reisst die Waste-Ebene nicht mit', async () => {
  const { state } = await loadWeek((path) => {
    if (path.startsWith('/waste/')) return { data: FOUND };
    if (path.startsWith('/calendar?')) throw new Error('calendar down');
    return { data: [] };
  });
  assert(state.loadError, 'der Terminfehler ist da');
  assert(state.wasteOccurrences.length === 1 && state.wasteLoadError === null, 'die Abholtermine stehen trotzdem');
});

asyncTest('loadWasteRange(): ein abgeschaltetes Modul fragt nicht und ist leer statt fehlerhaft', async () => {
  const { requests, state } = await loadWeek(() => ({ data: FOUND }), { moduleOff: true });
  assert(!requests.some((p) => p.startsWith('/waste/')), 'ein abgeschaltetes Modul darf keinen Request ausloesen');
  assert(state.wasteOccurrences.length === 0 && state.wasteLoadError === null, 'eine leere Liste, kein Fehler');
});

// -------------------------------------------------------------------------
// renderWasteChip(): Icon+Text immer zusammen (Farbe ist Dekoration), moved/
// coalesced-Flags, Deep-Link-Datenattribut
// -------------------------------------------------------------------------

test('renderWasteChip(): traegt Icon UND Typname zusammen - Farbe ist nie der einzige Identitaetstraeger', () => {
  const html = calendarHelpers.renderWasteChip(occurrence());
  assert(html.includes('data-lucide="trash-2"'), 'das Typ-Icon muss stehen');
  assert(html.includes('Bioabfall'), 'der Typname muss als Text stehen, nicht nur als Farbe');
  assert(html.includes('--holi-color:#4CAF50'), 'die Farbe traegt trotzdem als Akzent, ueber dasselbe --holi-color-Rezept wie Feiertag/Schichtplan');
});

test('renderWasteChip(): icon:false (Monatsansicht-Kanon) laesst das Icon weg, behaelt aber den Text', () => {
  const html = calendarHelpers.renderWasteChip(occurrence(), { icon: false });
  assert(!html.includes('data-lucide="trash-2"'), 'im Monatsraster bleiben Chips text-only, wie Feiertag/Schichtplan');
  assert(html.includes('Bioabfall'));
});

test('renderWasteChip(): data-deep-link uebernimmt den Server-Fragment-Vertrag unveraendert', () => {
  const html = calendarHelpers.renderWasteChip(occurrence({ deep_link: '?type=1&date=2026-09-10' }));
  assert(html.includes('data-deep-link="?type=1&amp;date=2026-09-10"'),
    'der Deep-Link muss aus der Server-Antwort uebernommen werden, nie neu zusammengesetzt');
});

test('renderWasteChip(): ein verschobener Termin zeigt das Verschoben-Flag mit dem urspruenglichen Datum', () => {
  const html = calendarHelpers.renderWasteChip(occurrence({
    moved: true,
    origins: [{ kind: 'schedule', schedule_id: 1, original_date: '2026-09-05', moved: true }],
  }));
  assert(html.includes('data-lucide="move"'), 'ein verschobener Termin braucht das Verschoben-Icon, wie die Dashboard-Kachel');
  assert(html.includes('waste.movedFromBadge{&quot;date&quot;:&quot;2026-09-05&quot;}'),
    'die aria-label muss das urspruengliche Datum nennen');
});

test('renderWasteChip(): ein coalesced Termin zeigt das Mehrfach-Herkunft-Flag', () => {
  const html = calendarHelpers.renderWasteChip(occurrence({ coalesced: true }));
  assert(html.includes('data-lucide="layers"'), 'ein coalesced Termin braucht das Mehrfach-Herkunft-Icon');
  assert(html.includes('waste.coalescedHint'), 'die aria-label muss den Hinweistext tragen');
});

test('renderWasteChip(): interactive:true (Agenda) traegt role=button/tabindex und ein aria-label mit Typ+Datum', () => {
  const html = calendarHelpers.renderWasteChip(occurrence(), { interactive: true });
  assert(html.includes('role="button"') && html.includes('tabindex="0"'), 'Agenda-Zeilen brauchen einen eigenen Tab-Stopp, wie renderAgendaEvent()');
  assert(html.includes('aria-label="Bioabfall,'), 'die aria-label muss Typname und Datum nennen');
});

test('renderWasteChip(): interactive:false (Monat/Woche/Tag) traegt kein role/tabindex - der Chip ist reines Klickziel ohne Tab-Stopp', () => {
  const html = calendarHelpers.renderWasteChip(occurrence());
  assert(!html.includes('role="button"'), 'wie .month-day__event/.schedule-entry bleibt der Chip ausserhalb der Agenda ohne eigenen Tab-Stopp');
});

// -------------------------------------------------------------------------
// Echte Ansichts-Aufrufer: Rendering + Klick-Delegation (nie der Termin-Editor)
// -------------------------------------------------------------------------

test('renderMonthView: eine Waste-Abholung erscheint als Balken in der Tageszelle', () => {
  withWasteViewState({ wasteOccurrences: [occurrence()] }, {}, () => {
    const container = listenerContainer();
    calendarHelpers.renderMonthView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    assert(container.html.includes('waste-occurrence-chip'), 'die Zelle des 10.9. muss den Waste-Chip zeigen');
    assert(container.html.includes('data-deep-link="?type=1&amp;date=2026-09-10"'));
  });
});

test('renderMonthView: Klick (Desktop) auf den Waste-Chip navigiert direkt und fuehrt NICHT in switchToDayView', () => {
  withWasteViewState({ wasteOccurrences: [occurrence()] }, {}, (navigated) => {
    const container = listenerContainer();
    calendarHelpers.renderMonthView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    // Der Klick muss AUCH die '.month-day'-Zelle treffen (closest() faellt sonst
    // schon an der ersten Zeile des Handlers ("if (!dayEl) return;") heraus, wie
    // bei einem echten DOM-Element, dessen Chip innerhalb der Zelle liegt).
    const target = fakeClickTarget(['.waste-occurrence-chip', '.month-day'], { deepLink: '?type=1&date=2026-09-10' });
    container.fire('#month-grid', 'click', { target, stopPropagation() {} });
    assert(navigated.length === 1 && navigated[0] === '/waste?type=1&date=2026-09-10',
      `der Klick muss window.yuvomi.navigate('/waste?type=1&date=2026-09-10') ausloesen: ${JSON.stringify(navigated)}`);
    assert(calendarHelpers.state.view !== 'day',
      'ein Waste-Chip-Klick darf switchToDayView() nicht durchfallen lassen - state.view aendert sich synchron am Anfang von switchToDayView()');
  });
});

test('renderWeekView: die Ganztagszeile zeigt den Waste-Chip fuer den richtigen Tag, und ein Klick darauf navigiert', () => {
  withWasteViewState({ wasteOccurrences: [occurrence()] }, {}, (navigated) => {
    const container = listenerContainer();
    calendarHelpers.renderWeekView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    assert(container.html.includes('waste-occurrence-chip'), 'die Woche vom 10.9. muss den Chip zeigen');

    const target = fakeClickTarget(['.waste-occurrence-chip'], { deepLink: '?type=1&date=2026-09-10' });
    container.fire('.allday-row', 'click', { target });
    assert(navigated.length === 1 && navigated[0] === '/waste?type=1&date=2026-09-10',
      `der Klick auf die Ganztagszeile muss navigieren, nie openEventDetail() erreichen: ${JSON.stringify(navigated)}`);
  });
});

test('renderDayView: die Ganztagszeile zeigt den Waste-Chip, und ein Klick darauf navigiert statt den Termin-Editor zu oeffnen', () => {
  withWasteViewState({ wasteOccurrences: [occurrence()] }, {}, (navigated) => {
    const container = listenerContainer();
    calendarHelpers.renderDayView(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    assert(container.html.includes('waste-occurrence-chip'));

    const target = fakeClickTarget(['.waste-occurrence-chip'], { deepLink: '?type=1&date=2026-09-10' });
    container.fire('.allday-row', 'click', { target });
    assert(navigated.length === 1 && navigated[0] === '/waste?type=1&date=2026-09-10');
  });
});

/** Seit R10 (L5) steht die Agenda in Liste + Detail; die Detailspalte baut
 * ihren Leerzustand per DOM-API. Fuer die Dauer des Aufrufs ein Mini-DOM
 * (dieselbe Form wie test-calendar.js), statt eines globalen Rests. */
function renderAgendaWithDom(container) {
  // `.calendar-agenda-split` gibt es im Textstub nicht - der Baustein haengt
  // sich dann nicht ein (wie fakeAgendaContainer in test-calendar.js); diese
  // Tests pruefen die Zeilen und ihre Verdrahtung, nicht die Detailspalte.
  const query = container.querySelector?.bind(container);
  container.querySelector = (sel) => (sel === '.calendar-agenda-split' ? null : query?.(sel) ?? null);
  const restore = installMiniDom();
  try { calendarHelpers.renderAgendaView(container); } finally { restore(); container.querySelector = query; }
}

test('renderAgendaView: ein Tag MIT NUR einer Waste-Abholung (keine Termine/Aufgaben/Feiertage/Schichtplan) bekommt trotzdem seine eigene Gruppe', () => {
  withWasteViewState({ wasteOccurrences: [occurrence()] }, {}, () => {
    const container = listenerContainer();
    renderAgendaWithDom(container);
    assert(container.html.includes('waste-occurrence-chip'),
      'ohne diesen Fall in groups.filter() wuerde ein reiner Waste-Tag als "kein Eintrag" stillschweigend uebersprungen');
  });
});

test('renderAgendaView: Klick auf den Waste-Chip navigiert direkt (nie openEventDetail)', () => {
  withWasteViewState({ wasteOccurrences: [occurrence()] }, {}, (navigated) => {
    const container = listenerContainer();
    renderAgendaWithDom(container);
    const target = fakeClickTarget(['.waste-occurrence-chip'], { deepLink: '?type=1&date=2026-09-10' });
    container.fire('#agenda-view', 'click', { target });
    assert(navigated.length === 1 && navigated[0] === '/waste?type=1&date=2026-09-10');
  });
});

test('renderAgendaView: Enter auf dem fokussierten Waste-Chip (Tastatur) navigiert ebenfalls', () => {
  withWasteViewState({ wasteOccurrences: [occurrence()] }, {}, (navigated) => {
    const container = listenerContainer();
    renderAgendaWithDom(container);
    const target = fakeClickTarget(['.waste-occurrence-chip'], { deepLink: '?type=1&date=2026-09-10' });
    container.fire('#agenda-view', 'keydown', { key: 'Enter', target, preventDefault() {} });
    assert(navigated.length === 1 && navigated[0] === '/waste?type=1&date=2026-09-10',
      'die Agenda verspricht Tastaturaktivierung fuer jede role=button-Zeile - der Waste-Chip muss dieselbe Zusage einloesen');
  });
});

// -------------------------------------------------------------------------
// Per-Typ-Sichtbarkeit unter der EINEN Waste-Ebene (#1063 Phase 10)
// -------------------------------------------------------------------------

test('wasteTypeOptions(): ein Eintrag je distinktem Typ, aus den geladenen Vorkommen selbst abgeleitet, alphabetisch', () => {
  withWasteViewState({
    wasteOccurrences: [
      occurrence({ type_id: 2, type_name: 'Restmüll', type_color: '#333', date_key: '2026-09-11' }),
      occurrence({ type_id: 1, type_name: 'Bioabfall', type_color: '#4CAF50', date_key: '2026-09-10' }),
      occurrence({ type_id: 1, type_name: 'Bioabfall', type_color: '#4CAF50', date_key: '2026-09-17' }),
    ],
  }, {}, () => {
    const options = calendarHelpers.wasteTypeOptions();
    assert(options.length === 2, `zwei distinkte Typen erwartet, erhalten ${options.length}`);
    assert(options[0].name === 'Bioabfall' && options[1].name === 'Restmüll', 'alphabetisch sortiert');
    assert(options[0].id === 1 && options[0].color === '#4CAF50');
  });
});

test('passesWasteTypeFilter(): leeres Set heisst ALLE, ein nicht-leeres Set laesst nur seine eigenen Typen durch', () => {
  withWasteViewState({ wasteVisibleTypeIds: new Set() }, {}, () => {
    assert(calendarHelpers.passesWasteTypeFilter(occurrence({ type_id: 1 })) === true, 'leeres Set = alle');
    assert(calendarHelpers.passesWasteTypeFilter(occurrence({ type_id: 999 })) === true, 'leeres Set = alle, auch fuer unbekannte Typen');
  });
  withWasteViewState({ wasteVisibleTypeIds: new Set([1]) }, {}, () => {
    assert(calendarHelpers.passesWasteTypeFilter(occurrence({ type_id: 1 })) === true, 'eigener Typ bleibt sichtbar');
    assert(calendarHelpers.passesWasteTypeFilter(occurrence({ type_id: 2 })) === false, 'ein anderer Typ wird ausgefiltert');
  });
});

test('wasteOccurrencesOnDay(): der Typfilter wirkt zusaetzlich zur Ebene und zum Tag', () => {
  withWasteViewState({
    layerWaste: true,
    wasteVisibleTypeIds: new Set([1]),
    wasteOccurrences: [
      occurrence({ type_id: 1, date_key: '2026-09-10' }),
      occurrence({ type_id: 2, date_key: '2026-09-10' }),
    ],
  }, {}, () => {
    const rows = calendarHelpers.wasteOccurrencesOnDay('2026-09-10');
    assert(rows.length === 1 && rows[0].type_id === 1, 'nur der ausgewaehlte Typ bleibt sichtbar');
  });
});

test('restoreWasteTypeFilter(): parst eine gueltige Liste, faellt bei kaputtem/atypischem JSON auf ein leeres Set zurueck', () => {
  const hadLS = Object.prototype.hasOwnProperty.call(globalThis, 'localStorage');
  const previousLS = globalThis.localStorage;
  try {
    globalThis.localStorage = { getItem: () => '[1, 2, "3"]' };
    const valid = calendarHelpers.restoreWasteTypeFilter(1);
    assert(valid.size === 3 && valid.has(1) && valid.has(2) && valid.has(3), 'Zahlen und numerische Strings landen im Set');

    globalThis.localStorage = { getItem: () => '{"not":"an array"}' };
    assert(calendarHelpers.restoreWasteTypeFilter(1).size === 0, 'kein Array -> leeres Set');

    globalThis.localStorage = { getItem: () => 'not json at all' };
    assert(calendarHelpers.restoreWasteTypeFilter(1).size === 0, 'kaputtes JSON -> leeres Set, kein Wurf nach aussen');

    globalThis.localStorage = { getItem: () => null };
    assert(calendarHelpers.restoreWasteTypeFilter(1).size === 0, 'nichts gespeichert -> leeres Set');
  } finally {
    if (hadLS) globalThis.localStorage = previousLS; else delete globalThis.localStorage;
  }
});

test('buildLayerRowsHtml(): die Waste-Zeile traegt eine eingerueckte Typ-Unterliste nur, solange ihre Ebene AN ist', () => {
  withWasteViewState({
    layerWaste: true,
    holidayPrefs: {},
    wasteOccurrences: [occurrence({ type_id: 1, type_name: 'Bioabfall' })],
  }, {}, () => {
    const html = calendarHelpers.buildLayerRowsHtml(calendarHelpers.availableLayers());
    assert(html.includes('cal-filters__nested'), 'die Unterliste muss erscheinen, solange layerWaste an ist');
    assert(html.includes('data-filter-waste-type="1"'), 'die Unterzeile traegt die Typ-Id als data-Attribut');
  });
  withWasteViewState({
    layerWaste: false,
    holidayPrefs: {},
    wasteOccurrences: [occurrence({ type_id: 1, type_name: 'Bioabfall' })],
  }, {}, () => {
    const html = calendarHelpers.buildLayerRowsHtml(calendarHelpers.availableLayers());
    assert(!html.includes('cal-filters__nested'), 'die Unterliste darf nicht erscheinen, solange die Ebene aus ist');
  });
});

// -------------------------------------------------------------------------
// Ergebnis
// -------------------------------------------------------------------------
for (const [name, fn] of asyncTests) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${/** @type {Error} */ (err).message}`); failed++; }
}

console.log(`\n[Waste-Calendar-Test] Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen\n`);
if (failed > 0) process.exit(1);
