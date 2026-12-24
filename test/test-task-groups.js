/**
 * Modul: Aufgaben-Gruppen und ihre stabilen Schlüssel (#812)
 * Zweck: Gruppenköpfe lassen sich zuklappen, und der Zustand wird gespeichert.
 *        Gespeichert werden darf dabei nur ein Schlüssel, der eine Übersetzung
 *        überlebt: das angezeigte Label wechselt mit der Sprache, „Heute" und
 *        „Today" wären sonst zwei verschiedene Gruppen und jeder Sprachwechsel
 *        klappte alles wieder auf.
 *
 *        Deckt ab:
 *          - groupBy liefert je Gruppe { id, label, tasks }
 *          - die id ist sprachunabhängig, das label übersetzt
 *          - der Speicher-Schlüssel trennt die beiden Gruppierungen
 *          - die Reihenfolge der Fälligkeits-Gruppen bleibt die fachliche
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-task-groups.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf } from './lit-markup.js';
import { parseHtml, select } from './fake-dom.js';
import { readFileSync } from './read-source.js';

// /pages/tasks.js zieht zwei Web Components mit (Kategorie- und Tag-Verwalter),
// die zur Ladezeit von HTMLElement ableiten. Node kennt das Global nicht; ein
// leerer Platzhalter reicht, weil hier nur reine Funktionen geprüft werden.
globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };

const { __test: tasks } = await import('../public/pages/tasks/index.ts');

const task = (over = {}) => ({ id: 1, title: 'X', category: 'household', due_date: null, ...over });
// Kalendertag in der LOKALEN Zone. `groupBy` vergleicht gegen den lokalen Tag
// (ueber `todayKey()`), und aus `toISOString()` gebildet lag "heute" oestlich
// von UTC zwischen lokaler und UTC-Mitternacht einen Tag zurueck - die Gruppe
// "today" fiel dann weg und der Test kippte. Genau die Falle aus CLAUDE.md.
const dateKey = (date) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
const heute = () => dateKey(new Date());
const inTagen = (n) => dateKey(new Date(Date.now() + n * 86400000));

test('groupBy liefert Gruppen mit id, label und Aufgaben', () => {
  const groups = tasks.groupBy([/** @type {any} */ (task({ id: 1 })), /** @type {any} */ (task({ id: 2, category: 'school' }))], 'category');
  assert.equal(groups.length, 2);
  for (const g of groups) {
    assert.ok(typeof g.id === 'string' && g.id.length > 0, 'jede Gruppe braucht eine id');
    assert.ok(typeof g.label === 'string', 'und ein Label');
    assert.ok(Array.isArray(g.tasks), 'und ihre Aufgaben');
  }
});

test('die id einer Kategorie ist ihr Schlüssel, nicht ihr übersetztes Label', () => {
  const [gruppe] = tasks.groupBy([/** @type {any} */ (task({ category: 'household' }))], 'category');
  assert.equal(gruppe.id, 'household',
    'das Label kann "Haushalt" oder "Household" sein - gespeichert wird der Schlüssel');
});

test('die Fälligkeits-Gruppen tragen feste ids', () => {
  const groups = tasks.groupBy([
    /** @type {any} */ (task({ id: 1, due_date: inTagen(-3) })),
    /** @type {any} */ (task({ id: 2, due_date: heute() })),
    /** @type {any} */ (task({ id: 3, due_date: inTagen(30) })),
    /** @type {any} */ (task({ id: 4, due_date: null })),
  ], 'due');

  const ids = groups.map((g) => g.id);
  assert.deepEqual(ids, ['overdue', 'today', 'later', 'noDate'],
    'ids UND ihre fachliche Reihenfolge: überfällig zuerst, ohne Datum zuletzt');
  for (const g of groups) {
    assert.notEqual(g.id, g.label, 'wäre id === label, hinge der gespeicherte Zustand an der Sprache');
  }
});

// Wie /tasks/categories sie liefert: nach `sort_order`, Seed-Zeilen mit
// label_key und name = NULL. Die Reihenfolge hier ist BEWUSST nicht
// alphabetisch - weder nach Key noch nach Label -, sonst kann der Test die
// beiden Sortierungen nicht auseinanderhalten.
const CATEGORIES = [
  { key: 'household', name: null,     label_key: 'tasks.categoryHousehold', sort_order: 0 },
  { key: 'ca-rental', name: 'CA Rental', label_key: null,                   sort_order: 1 },
  { key: 'misc',      name: null,     label_key: 'tasks.categoryMisc',      sort_order: 2 },
  { key: 'finance',   name: 'Finance',   label_key: null,                   sort_order: 3 },
];

test('die Kategorie-Gruppen folgen der verwalteten Reihenfolge, nicht dem Alphabet', () => {
  // Genau der Fall aus #845: „Household" wurde im Verwalter nach oben gezogen,
  // stand auf der Aufgabenseite aber weiter hinter „CA Rental" und „Finance".
  const groups = tasks.groupBy([
    /** @type {any} */ (task({ id: 1, category: 'finance' })),
    /** @type {any} */ (task({ id: 2, category: 'household' })),
    /** @type {any} */ (task({ id: 3, category: 'ca-rental' })),
  ], 'category', /** @type {any} */ (CATEGORIES));

  assert.deepEqual(groups.map((g) => g.id), ['household', 'ca-rental', 'finance'],
    'die Reihenfolge kommt aus sort_order - alphabetisch stuende CA Rental zuerst');
});

test('eine Kategorie ohne Eintrag in der Liste steht hinten, nicht vorne', () => {
  // Eine gerade geloeschte oder noch nicht nachgeladene Kategorie darf die
  // verwaltete Reihenfolge nicht aufmischen: MAX_SAFE_INTEGER, nicht -1.
  const groups = tasks.groupBy([
    /** @type {any} */ (task({ id: 1, category: 'ghost' })),
    /** @type {any} */ (task({ id: 2, category: 'misc' })),
  ], 'category', /** @type {any} */ (CATEGORIES));

  assert.deepEqual(groups.map((g) => g.id), ['misc', 'ghost'],
    'ein unbekannter Key faellt ans Ende');
});

test('die Kategorie-Sortierung liest weder den rohen Key noch eine feste Sprache', () => {
  // Die Fassung vor #845 sortierte `a.localeCompare(b, 'de')` - den internen
  // Schluessel, in fest verdrahtetem Deutsch. Gemessen an zwei Faellen, die
  // genau das unterscheiden: Labels, deren Reihenfolge eine andere ist als die
  // der Keys, und eine Sprache, die anders sortiert als Deutsch.
  const cats = [
    { key: 'b-key', name: 'Zimmer', label_key: null, sort_order: 0 },
    { key: 'a-key', name: 'Abfall', label_key: null, sort_order: 1 },
  ];
  const ids = (/** @type {string[]} */ keys, /** @type {any[]} */ list) => tasks.groupBy(
    keys.map((category, i) => /** @type {any} */ (task({ id: i + 1, category }))), 'category', /** @type {any} */ (list),
  ).map((g) => g.id);
  assert.deepEqual(ids(['a-key', 'b-key'], cats), ['b-key', 'a-key'], 'die Liste der Kategorien (catSortIndex) geht vor Label und Key');
  // Gleichstand (beide nicht in der Liste): das Label in der AKTIVEN Sprache.
  // Schwedisch sortiert "ä" hinter "z", Deutsch neben "a".
  const g = /** @type {any} */ (globalThis);
  const before = g.__locale;
  try {
    g.__locale = 'sv';
    assert.deepEqual(ids(['äpple', 'zebra'], []), ['zebra', 'äpple'], 'sv: ä nach z');
    g.__locale = 'de';
    assert.deepEqual(ids(['zebra', 'äpple'], []), ['äpple', 'zebra'], 'de: ä vor z');
  } finally {
    if (before === undefined) delete g.__locale; else g.__locale = before;
  }
});

test('der Speicher-Schlüssel trennt die beiden Gruppierungen', () => {
  // Eine Kategorie darf „heute" heißen, ohne die Fälligkeits-Gruppe mitzuklappen.
  assert.notEqual(tasks.groupKey('category', 'today'), tasks.groupKey('due', 'today'));
  assert.equal(tasks.groupKey('due', 'overdue'), 'due:overdue');
});

test('die Faelligkeits-Rechnung vergleicht Kalendertage, keine Zeitpunkte', async () => {
  // Der Fall oben faengt den Fehler NUR in Zonen ab +12 Stunden: dort rundet
  // ein halber Tag Differenz auf einen ganzen auf. Deshalb hier die Grenzen der
  // Gruppen in den aeussersten Zonen des GERAETS (process.env.TZ), je mit
  // derselben und einer anderen Anzeigezone: `new Date(due_date)` (UTC-
  // Mitternacht) gegen `setHours(0, 0, 0, 0)` (Wanduhr des Geraets) verschoebe
  // dort eine Aufgabe um eine Gruppe, `todayKey()` + `parseLocalDateKey()` nie.
  // tzModule: geladen weiter unten, beim Lauf der Tests steht es.
  const { setDisplayTimeZone, nowFields } = tzModule;
  const deviceZone = process.env.TZ;
  const p2 = (/** @type {number} */ n) => String(n).padStart(2, '0');
  try {
    for (const device of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      for (const display of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        process.env.TZ = device;
        setDisplayTimeZone(display);
        const now = nowFields();
        const shift = (/** @type {number} */ days) => {
          const d = new Date(Date.UTC(now.year, now.month - 1, now.day) + days * 86400000);
          return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
        };
        assert.equal(shift(0), `${now.year}-${p2(now.month)}-${p2(now.day)}`);
        const groupOf = (/** @type {number} */ days) => tasks.groupBy([/** @type {any} */ (task({ id: 1, due_date: shift(days) }))], 'due')[0].id;
        const at = `Geraet ${device}, Anzeige ${display}`;
        assert.deepEqual([-1, 0, 1, 3, 4, 7, 8].map(groupOf), ['overdue', 'today', 'thisWeek', 'thisWeek', 'nextWeek', 'nextWeek', 'later'], at);
      }
    }
  } finally {
    if (deviceZone === undefined) delete process.env.TZ; else process.env.TZ = deviceZone;
    setDisplayTimeZone(null);
  }
});

// ── Die Beschriftung geht nach derselben Uhr wie die Gruppierung ────────────
/* Die Gruppierung folgt seit #829 `todayKey()` und damit der Anzeigezone. Die
 * Beschriftung daneben tat es nicht: sie baute aus `due_date`/`due_time` ein
 * `new Date(...)` und las dessen Browser-Getter. Dieselbe Ansicht ging damit
 * nach zwei Uhren - eine Aufgabe konnte unter "Morgen" stehen und "Heute
 * faellig" heissen (Nachlese aus #851).
 *
 * Zwei Dinge sind zu pruefen, und nur das erste faellt in diesem Kontext auf:
 * dass "heute"/"morgen" der Anzeigezone folgen, und dass die eingetippte
 * Wanduhrzeit als STEMPEL an die Formatierer geht statt als Zeitpunkt der
 * Browser-Zone. Die fertige Schreibweise laesst sich hier nicht pruefen - i18n
 * ist im Node-Kontext nicht die echte Implementierung. */

const tzModule = await import('/shared/timezone.ts');

test('die Faelligkeits-Beschriftung folgt der Anzeigezone, nicht dem Browser', () => {
  const p2 = (n) => String(n).padStart(2, '0');
  try {
    for (const zone of ['Pacific/Honolulu', 'Pacific/Kiritimati']) {
      tzModule.setDisplayTimeZone(zone);
      const now = tzModule.nowFields();
      const today = `${now.year}-${p2(now.month)}-${p2(now.day)}`;
      const shift = (days) => {
        const [y, m, d] = today.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d) + days * 86400000).toISOString().slice(0, 10);
      };

      assert.match(tasks.formatDueDate(today, '21:00:00').label, /tasks\.(dueToday|overdue)/,
        `${zone}: der heutige Tag der Anzeigezone muss als heute gelten`);
      assert.match(tasks.formatDueDate(shift(1), '09:30:00').label, /tasks\.dueTomorrow/,
        `${zone}: der Folgetag der Anzeigezone ist morgen`);
      assert.match(tasks.formatDueDate(shift(-1), '21:00:00').label, /tasks\.overdue/,
        `${zone}: gestern ist ueberfaellig`);

      // Und die Gruppierung sagt fuer dieselben Tage dasselbe.
      const groups = tasks.groupBy([
        /** @type {any} */ (task({ id: 1, due_date: today })),
        /** @type {any} */ (task({ id: 2, due_date: shift(1) })),
        /** @type {any} */ (task({ id: 3, due_date: shift(-1) })),
      ], 'due');
      assert.ok(groups.some((g) => g.id === 'today'), `${zone}: Gruppe "heute" fehlt`);
      assert.ok(groups.some((g) => g.id === 'overdue'), `${zone}: Gruppe "ueberfaellig" fehlt`);
    }
  } finally {
    tzModule.setDisplayTimeZone(null);
  }
});

test('die Wanduhrzeit geht als Stempel an die Formatierer, nicht als Date', () => {
  try {
    tzModule.setDisplayTimeZone('Pacific/Honolulu');
    const now = tzModule.nowFields();
    const p2 = (n) => String(n).padStart(2, '0');
    const [y, m, d] = [now.year, now.month, now.day];
    const yesterday = new Date(Date.UTC(y, m - 1, d) - 86400000).toISOString().slice(0, 10);
    const label = tasks.formatDueDate(yesterday, '21:00:00').label;
    assert.match(label, new RegExp(`${yesterday}T21:00|21:00`),
      `die eingetippte Uhrzeit muss erhalten bleiben, erhalten: ${label}`);
    assert.ok(!/GMT/.test(label),
      `ein Date-Umweg friert die Zeit in der Browser-Zone ein, erhalten: ${label}`);
  } finally {
    tzModule.setDisplayTimeZone(null);
  }
});

// ── Die Reihenfolge in der Gruppe geht nach der Wanduhr des Haushalts ──────
/* `sortTasks` baute aus `due_date`/`due_time` ein `new Date(...)` und las die
 * Ziffern damit in der Zone des GERAETS. Die Gruppierung und die Beschriftung
 * daneben folgen laengst der Haushaltszone (siehe oben); die Reihenfolge war
 * die letzte Uhr der Liste, die es nicht tat.
 *
 * Sichtbar wird das in der Zeitumstellungs-Luecke des Geraets: in New York gibt
 * es am 2026-03-08 kein 02:30, `new Date('2026-03-08T02:30')` rueckt auf 03:30
 * EDT vor und ueberholt damit eine 03:15 faellige Aufgabe. Fuer einen Haushalt
 * in Berlin ist 02:30 an dem Tag eine gewoehnliche Uhrzeit und kommt zuerst.
 * Die Rangstufe "ueberfaellig zuerst" allein verschiebt dagegen nichts: wer
 * ueberfaellig ist, hat ohnehin den frueheren Stempel.
 *
 * Beide Zonen sind festgenagelt - die des Prozesses (das Geraet) UND die
 * Anzeigezone (der Haushalt). In der UTC-CI gaebe es keine Luecke, ein Test
 * ohne `TZ` waere gruen und blind. Der Zeitpunkt ist fest und liegt kurz vor
 * Mitternacht des Geraets, als dort noch der Vortag war. */

const LUECKE_FRUEH = { id: 801, title: 'Frueh', category: 'household', priority: 'low', status: 'open', due_date: '2026-03-08', due_time: '02:30' };
const LUECKE_SPAET = { id: 802, title: 'Spaet', category: 'household', priority: 'low', status: 'open', due_date: '2026-03-08', due_time: '03:15' };

function withZones(deviceZone, householdZone, fn) {
  const prevTz = process.env.TZ;
  process.env.TZ = deviceZone;
  tzModule.setDisplayTimeZone(householdZone);
  try {
    return fn();
  } finally {
    tzModule.setDisplayTimeZone(null);
    if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
  }
}

test('sortTasks ordnet nach der Wanduhr des Haushalts, nicht nach der Zone des Geraets', () => {
  withZones('America/New_York', 'Europe/Berlin', () => {
    // Gegenprobe der Umgebung: ohne Luecke im Geraet misst der Fall nichts.
    assert.equal(new Date('2026-03-08T02:30').getHours(), 3,
      'die Prozesszone muss am 2026-03-08 eine Luecke um 02:30 haben');
    // 04:59Z: in New York der 7. um 23:59, in Berlin der 8. um 05:59.
    const now = tasks.taskSortNow(new Date('2026-03-08T04:59:00Z'));
    const sorted = [LUECKE_SPAET, LUECKE_FRUEH].sort((a, b) => tasks.sortTasks(a, b, now));
    assert.deepEqual(sorted.map((t) => t.title), ['Frueh', 'Spaet'],
      '02:30 kommt vor 03:15 - im Haushalt gibt es die Uhrzeit, und sie ist die fruehere');
  });
});

test('die Liste ruft die Sortierung mit der Uhr des Haushalts auf', () => {
  // Der Aufrufer, nicht nur die Regel: `renderTaskGroups` bildet "jetzt" selbst.
  withZones('America/New_York', 'Europe/Berlin', () => {
    const html = markupOf(tasks.renderTaskGroups([LUECKE_SPAET, LUECKE_FRUEH], 'category'));
    const frueh = html.indexOf('data-swipe-id="801"');
    const spaet = html.indexOf('data-swipe-id="802"');
    assert.ok(frueh >= 0 && spaet >= 0, 'beide Aufgaben muessen in der Liste stehen');
    assert.ok(frueh < spaet, 'in der Liste steht 02:30 vor 03:15');
  });
});

// Ohne Uhrzeit heisst "bis Tagesende", also NACH einer Aufgabe, die ausdruecklich
// um 23:59 faellig ist - auch wenn die ohne Uhrzeit die hoehere Prioritaet hat.
// Ein gemeinsamer Stempel 23:59 liess den Vergleich auf die Prioritaet fallen
// (Codex-Befund in #1590); die fruehere Fassung und die Uebersicht rechnen
// Tagesende als 23:59:59.
const TAGESENDE_OHNE_ZEIT = { id: 803, title: 'Ohne Zeit', category: 'household', priority: "urgent", status: "open", due_date: "2026-10-05", due_time: null };
const TAGESENDE_UM_2359 = { id: 804, title: "Um 23:59", category: 'household', priority: "low", status: "open", due_date: "2026-10-05", due_time: "23:59" };

test("eine Aufgabe ohne Uhrzeit steht hinter einer, die um 23:59 faellig ist", () => {
  withZones("Europe/Berlin", "Europe/Berlin", () => {
    const vormittags = tasks.taskSortNow(new Date("2026-10-05T08:00:00Z"));
    const sorted = [TAGESENDE_OHNE_ZEIT, TAGESENDE_UM_2359].sort((a, b) => tasks.sortTasks(a, b, vormittags));
    assert.deepEqual(sorted.map((t) => t.title), ["Um 23:59", 'Ohne Zeit'],
      "Tagesende kommt nach 23:59, die Prioritaet entscheidet erst bei gleicher Faelligkeit");
    // Um 23:59 ist die Aufgabe ohne Uhrzeit noch nicht ueberfaellig, die um 23:59 schon nicht mehr offen im Soll.
    const um2359 = tasks.taskSortNow(new Date("2026-10-05T21:59:30Z"));
    const spaet = [TAGESENDE_OHNE_ZEIT, TAGESENDE_UM_2359].sort((a, b) => tasks.sortTasks(a, b, um2359));
    assert.deepEqual(spaet.map((t) => t.title), ["Um 23:59", 'Ohne Zeit'],
      "um 23:59 ist die Aufgabe ohne Uhrzeit noch am selben Tag faellig, nicht ueberfaellig");
  });
});

// ── Der Start-Badge fragt den Tag des Haushalts ─────────────────────────────
/* `renderStartDateBadge` verglich `new Date(); setHours(0, 0, 0, 0)` mit
 * `new Date(key + 'T00:00:00')` - zweimal Mitternacht der GERAETE-Zone - und
 * reichte `formatDate` das Date statt des Keys. Geprueft ueber den Aufrufer
 * `renderTaskCard` (der Badge steht nur ohne Faelligkeit), mit festgenagelter
 * Prozess-Zone, Anzeigezone und Uhr. */

const START_TASK = { id: 811, title: 'Startet', category: 'household', priority: 'low', status: 'open', due_date: null, start_date: null };

test('der Start-Badge verschwindet, sobald im Haushalt der Starttag da ist', (t) => {
  // 22:30Z: in Berlin (Haushalt) schon der 2. um 00:30, in New York (Geraet)
  // noch der 1. um 18:30.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-01T22:30:00Z') });
  withZones('America/New_York', 'Europe/Berlin', () => {
    const heute = markupOf(tasks.renderTaskCard({ ...START_TASK, start_date: '2026-10-02' }));
    assert.ok(!heute.includes('tasks.startsOn'),
      'im Haushalt ist der 2. schon heute - kein "Beginnt am"');
    const morgen = markupOf(tasks.renderTaskCard({ ...START_TASK, start_date: '2026-10-03' }));
    assert.ok(morgen.includes('tasks.startsOn'), 'der Folgetag des Haushalts bekommt den Badge');
  });
});

test('der Start-Badge reicht formatDate den Datums-Key, nicht ein Date', (t) => {
  // Ein Date auf Berliner Mitternacht ist auf Honolulu noch der Vortag, und
  // `formatDate` rechnet ein Date in die Anzeigezone um. Der i18n-Stub gibt
  // zurueck, was er bekommt - der Key muss also unveraendert ankommen.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-01T12:00:00Z') });
  withZones('Europe/Berlin', 'Pacific/Honolulu', () => {
    const html = markupOf(tasks.renderTaskCard({ ...START_TASK, start_date: '2026-10-20' }));
    assert.ok(html.includes('tasks.startsOn{"date":"2026-10-20"}'),
      `formatDate bekommt den Key, erhalten: ${/tasks\.startsOn[^<]*/.exec(html)?.[0]}`);
  });
});

// --------------------------------------------------------
// Filterachse Kategorie (D#1017): der Server kannte `?category=` seit #825,
// das Panel bot die Achse nie an. Der Filterzustand muss sie tragen, der
// Query-String muss sie senden - in BEIDEN Ansichten, weil die Liste nach
// Kategorie gruppieren kann und das Board nicht.
test('normalizeFilterSet traegt die Kategorie-Achse als Liste', () => {
  const set = tasks.normalizeFilterSet({ status: 'open', category: 'garden' });
  assert.deepEqual(set.category, ['garden']);
  assert.deepEqual(tasks.normalizeFilterSet({}).category, []);
  assert.deepEqual(tasks.normalizeFilterSet({ category: ['a', 'b'] }).category, ['a', 'b']);
});

test('taskQuery sendet jede gewaehlte Kategorie als eigenen Parameter, auch im Kanban', () => {
  const before = { filters: tasks.state.filters, viewMode: tasks.state.viewMode, showFuture: tasks.state.showFuture };
  try {
    tasks.state.showFuture = false;
    tasks.state.filters = tasks.normalizeFilterSet({ status: ['open'], category: ['garden', 'household'] });
    tasks.state.viewMode = 'list';
    const list = new URLSearchParams(tasks.taskQuery().slice(1));
    assert.deepEqual(list.getAll('category'), ['garden', 'household']);
    assert.deepEqual(list.getAll('status'), ['open']);
    tasks.state.viewMode = 'kanban';
    const board = new URLSearchParams(tasks.taskQuery().slice(1));
    assert.deepEqual(board.getAll('category'), ['garden', 'household']);
    assert.deepEqual(board.getAll('status'), [], 'im Kanban sind die Spalten der Status');
  } finally {
    Object.assign(tasks.state, before);
  }
});

// -------------------------------------------------------------------------
// Teilaufgaben als Eingabezeile (Re-Critique 2026-09-28, A3 P1-1)
//
// "Teilaufgabe hinzufuegen" oeffnete einen modalen Prompt je Punkt; fuenf
// Punkte kosteten fuenfzehn Gesten. Jetzt wird der Knopf an Ort und Stelle
// zum Feld: Enter legt an und laesst den Fokus stehen, Escape schliesst.
// Gefahren wird der echte Knoten aus subtaskListNode() gegen einen kleinen
// DOM mit Ereignissen (mini-dom kennt keine) und einen eigenen api-Stub.
// -------------------------------------------------------------------------

function eventDom() {
  let active = null;
  const make = (tag) => {
    const el = {
      tagName: tag.toUpperCase(), attrs: new Map(), dataset: {}, children: [], handlers: {},
      hidden: false, value: '', disabled: false, parent: null, isConnected: true,
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      removeAttribute(k) { this.attrs.delete(k); },
      appendChild(n) { n.parent = this; this.children.push(/** @type {any} */ (n)); return n; },
      append(...ns) { ns.forEach((n) => this.appendChild(n)); },
      replaceChildren(...ns) { this.children = []; this.append(...ns); },
      // Wie im echten DOM: ein schon eingehaengter Knoten WANDERT.
      insertBefore(n, ref) {
        if (n.parent) n.parent.children = n.parent.children.filter((c) => c !== n);
        n.parent = this;
        const i = this.children.indexOf(/** @type {any} */ (ref));
        this.children.splice(i < 0 ? this.children.length : i, 0, /** @type {any} */ (n));
        return n;
      },
      contains(n) { for (let x = n; x; x = x.parent) if (x === this) return true; return false; },
      addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); },
      focus() { active = this; },
      fire(type, extra = {}) {
        const ev = { type, target: this, defaultPrevented: false, propagationStopped: false,
          preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; }, ...extra };
        return Promise.all((this.handlers[type] ?? []).map((fn) => fn(ev))).then(() => ev);
      },
    };
    return el;
  };
  return { document: { createElement: make }, active: () => active };
}

test('Teilaufgabe: der Knopf wird zur Eingabezeile, Enter legt an und behaelt den Fokus, Escape schliesst', async () => {
  const dom = eventDom();
  const vorher = { document: globalThis.document, window: globalThis.window, api: globalThis.__apiStub };
  globalThis.document = dom.document;
  globalThis.window = { yuvomi: { showToast() {} } };
  const posts = [];
  globalThis.__apiStub = { post: async (url, body) => { posts.push([url, body]); return { data: { id: 90 + posts.length, title: body.title, status: 'open' } }; } };
  try {
    const { __test: detail } = await import('../public/components/task-detail.ts');
    let changed = 0;
    const task = { id: 7, title: 'Umzug', status: 'open', subtasks: [] };
    const wrap = detail.subtaskListNode(task, { onChanged: () => { changed += 1; } });
    const add = wrap.children.find((n) => /detail-subtask--add/.test(n.className));
    const form = wrap.children.find((n) => n.tagName === 'FORM');
    const input = form.children[0];
    assert.ok(add && form && input, 'Knopf und Eingabezeile stehen in der Liste');
    assert.equal(form.hidden, true, 'die Zeile ist zu, bis sie gebraucht wird');
    assert.match(input.getAttribute('aria-label') ?? '', /tasks\.subtaskAddNamed/, 'das Feld hat einen Namen');

    await add.fire('click');
    assert.equal(form.hidden, false, 'ein Klick oeffnet das Feld an Ort und Stelle');
    assert.equal(add.hidden, true);
    assert.equal(dom.active(), input, 'der Fokus steht im Feld');

    for (const title of ['Kartons', 'Transporter']) {
      input.value = title;
      const ev = await form.fire('submit');
      assert.ok(ev.defaultPrevented, 'kein Seitenwechsel durch das Formular');
      assert.equal(input.value, '', 'nach dem Anlegen ist das Feld leer fuer die naechste');
      assert.equal(form.hidden, false, 'und bleibt offen');
      assert.equal(dom.active(), input, 'mit dem Fokus darin');
    }
    assert.deepEqual(posts.map(([url, body]) => [url, body.title, body.parent_task_id]),
      [['/tasks', 'Kartons', 7], ['/tasks', 'Transporter', 7]]);
    assert.equal(changed, 2, 'die Umgebung erfaehrt jede Anlage');
    const rows = wrap.children.filter((n) => n.dataset.subtaskId);
    assert.deepEqual(rows.map((r) => r.dataset.subtaskId), ['91', '92'], 'die neuen Zeilen stehen vor dem Feld');
    assert.ok(wrap.children.indexOf(rows[1]) < wrap.children.indexOf(add));

    const esc = await input.fire('keydown', { key: 'Escape' });
    assert.ok(esc.propagationStopped, 'Escape schliesst nur das Feld, nicht das Blatt darum');
    assert.equal(form.hidden, true);
    assert.equal(add.hidden, false);
    assert.equal(dom.active(), add, 'der Fokus kehrt auf den Knopf zurueck');

    await add.fire('click');
    input.value = '   ';
    await form.fire('submit');
    assert.equal(form.hidden, true, 'Enter auf leerem Feld schliesst');
    assert.equal(posts.length, 2, 'und legt nichts an');
  } finally {
    globalThis.document = vorher.document;
    globalThis.window = vorher.window;
    if (vorher.api === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = vorher.api;
  }
});

test('Teilaufgabe: kein modaler Prompt mehr in der Leseansicht', () => {
  const detail = readFileSync(new URL('../public/components/task-detail.ts', import.meta.url), 'utf8');
  assert.ok(!/promptModal\(/.test(detail), 'task-detail.ts fragt den Titel nicht mehr per Dialog ab');
  // Die Aktion der Liste (kein Dialog, Leseansicht mit offener Eingabezeile)
  // misst test:tasks-page an der gezeichneten Seite.
});

test('Aufgabendialog: Prioritaet und Kategorie offen im Hauptteil, der Aufklapper nennt, was dahinter liegt (A3 P1-2)', () => {
  // Since 2c the dialog draws the fold itself (advancedSectionMarkup), so the
  // fold and its hint are read from the drawn markup, not from a hook.
  const html = markupOf(tasks.renderModalContent({ task: null, users: [], reminder: null }));
  const adv = html.indexOf('<details class="form-advanced"');
  assert.ok(adv > 0, 'der Aufklapper steht im Dialog');
  for (const id of ['task-priority', 'task-category']) {
    const at = html.indexOf(`id="${id}"`);
    assert.ok(at > 0 && at < adv, `${id} steht vor dem Aufklapper, nicht dahinter`);
  }
  const hints = select(parseHtml(html), 'details.form-advanced > summary .form-advanced__hint');
  assert.equal(hints.length, 1, 'ohne hint sagt "Weitere Einstellungen" nicht, was dahinter liegt');
  const hint = hints[0].textContent;
  assert.ok(hint.length > 0, 'ohne hint sagt "Weitere Einstellungen" nicht, was dahinter liegt');
  for (const key of ['tasks.startDateLabel', 'tasks.pointsLabel', 'tasks.tagsLabel']) {
    assert.ok(hint.includes(key), `der Hinweis nennt ${key}: ${hint}`);
  }
  assert.ok(!hint.includes('tasks.priorityLabel'), 'was offen steht, nennt der Hinweis nicht');
});

test('Teilaufgabe: Knopf und Feld verstecken sich wirklich - display: flex sticht sonst hidden', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/detail-view.css', import.meta.url), 'utf8');
  const hides = (sel) => [...eachRule(css)].some((r) => r.selector.split(',').some((s) => s.trim() === sel)
    && /display:\s*none/.test(r.body));
  // Seit R21 S9a haelt das die EINE globale [hidden]-Regel (reset.css, D13).
  const { globalHiddenRule } = await import('./css-rules.js');
  assert.ok(globalHiddenRule() || hides('.detail-subtask--add[hidden]'), 'der Knopf verschwindet, solange das Feld offen ist');
  assert.ok(globalHiddenRule() || hides('.detail-subtask-compose[hidden]'), 'das Feld verschwindet, solange es zu ist');
});

test('Phase 4 (2c): das Aufgabenformular traegt Titel, Notiz, Punkte und Schlagworte als Daten', () => {
  const tag = '"><img src=x onerror=alert(1)>';
  const before = tasks.state.allTags;
  tasks.state.allTags = [{ tag, count: 1 }];
  try {
    const task = /** @type {any} */ ({
      id: 7, title: tag, description: `</textarea>${tag}`, category: 'household', priority: 'high', status: 'in_progress',
      points: 3, tags: [], documents: [], assigned_users: [],
    });
    const root = parseHtml(markupOf(tasks.renderModalContent({ task, users: [], reminder: null })));
    assert.equal(select(root, 'img').length, 0, 'kein Nutzertext wird ein Element');
    const field = (/** @type {string} */ sel) => select(root, sel)[0];
    assert.equal(field('#task-id')?.getAttribute('value'), '7', 'die Aufgabe, die das Speichern meint');
    assert.equal(field('#task-title')?.getAttribute('value'), tag);
    assert.equal(field('#task-points')?.getAttribute('value'), '3');
    const note = /** @type {any} */ (field('#task-description'));
    assert.equal(note?.value ?? note?.getAttribute('value'), `</textarea>${tag}`, 'die Notiz steht im Feld');
    assert.deepEqual(select(root, '#task-tag-suggestions option').map((o) => o.getAttribute('value')), [tag]);
    const chosen = (/** @type {string} */ id) => select(root, `#${id} option`).filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value'));
    assert.deepEqual(chosen('task-priority'), ['high']);
    assert.deepEqual(chosen('task-status'), ['in_progress']);
    assert.equal(select(root, '[data-action="delete-task"]')[0]?.getAttribute('data-id'), '7', 'Bearbeiten bietet Loeschen an');
  } finally {
    tasks.state.allTags = before;
  }
});

test('Phase 4 (2c): Kategorie vorausgewaehlt, Rotation im Hinweis nur mit Abschnitt, Teilaufgabe ohne Sync-Ziel', () => {
  const before = { categories: tasks.state.categories, allTags: tasks.state.allTags };
  tasks.state.categories = /** @type {any} */ ([{ key: 'household' }, { key: 'garden' }]);
  tasks.state.allTags = [];
  try {
    const base = { id: 9, title: 'x', category: 'garden', tags: [], documents: [], assigned_users: [] };
    const root = parseHtml(markupOf(tasks.renderModalContent({ task: /** @type {any} */ (base), users: [], reminder: null })));
    assert.deepEqual(select(root, '#task-category option').filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value')),
      ['garden'], 'die Kategorie der Aufgabe steht vorausgewaehlt');
    assert.equal(select(root, '#task-sync-target').length, 1, 'eine eigene Aufgabe waehlt ihr Ziel');

    const sub = parseHtml(markupOf(tasks.renderModalContent({ task: /** @type {any} */ ({ ...base, parent_task_id: 3 }), users: [], reminder: null })));
    assert.equal(select(sub, '#task-sync-target').length, 0, 'eine Teilaufgabe traegt kein eigenes Ziel');
    assert.doesNotMatch(sub.textContent, /tasks\.syncTarget/, 'auch keinen Satz dazu');

    const hintOf = (/** @type {any[]} */ users) => select(parseHtml(markupOf(tasks.renderModalContent({ task: null, users, reminder: null }))),
      '.form-advanced__hint')[0]?.textContent ?? '';
    assert.doesNotMatch(hintOf([{ id: 1, display_name: 'Anna' }]), /tasks\.rotationLabel/, 'allein gibt es keine Rotation, also nennt der Hinweis keine');
    assert.match(hintOf([{ id: 1, display_name: 'Anna' }, { id: 2, display_name: 'Ben' }]), /tasks\.rotationLabel/, 'zu zweit liegt sie dahinter');
  } finally {
    Object.assign(tasks.state, before);
  }
});
