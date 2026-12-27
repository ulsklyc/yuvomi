/**
 * Test: Am Wandtablett fuehrt genau EIN Weg zum Abhaken (#1209)
 *
 * Zweck: `PATCH /tasks/:id/status` ist in der Schreib-Allowlist eines Displays,
 *        und die Aufgabenseite bietet DREI Wege dorthin an: den Statusknopf,
 *        die Wischgeste und die Teilaufgaben-Checkbox. Nur der erste kann nach
 *        der Person fragen - am Display ersetzt ihn die Personenauswahl. Die
 *        beiden anderen haken sofort ab, ohne jemanden zu benennen, und liefen
 *        dort in die 400 des Servers („A paired display must name the person it
 *        is acting for.") - englischer Rohtext auf deutscher Oberflaeche.
 *
 * WARUM DAS EINE EIGENE SUITE IST. `test:display-actions` misst den Server und
 * ist dort vollstaendig: die Route WEIST diese Aufrufe korrekt ab. Genau
 * deshalb sieht sie den Fehler nicht - er besteht darin, dass die Oberflaeche
 * eine Handlung ANBIETET, die der Server zu Recht verweigert. Das ist dieselbe
 * Klasse wie der Undo-Rueckruf im Toast und der Statusknopf selbst, und sie
 * laesst sich nur an der Seite messen, nicht an der Route.
 *
 * Ausfuehren: npm run test:display-task-entry-points
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf } from './lit-markup.js';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};
globalThis.document = globalThis.document ?? {
  documentElement: { classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } } },
};

const { __test: tasks, openTaskById } = await import('../public/pages/tasks/index.ts');

const AUFGABE = {
  id: 7, title: 'Tisch decken', status: 'open', visibility: 'all', points: 5,
  subtasks: [{ id: 71, title: 'Teller', status: 'open' }],
  subtask_total: 1, subtask_done: 0,
};

/** Die Seite in eine Rolle versetzen und danach sauber zuruecklassen. */
function alsRolle(scope, fn) {
  const vorher = tasks.state.user;
  tasks.state.user = scope ? { id: 4, access_scope: scope } : { id: 2 };
  try { return fn(); } finally { tasks.state.user = vorher; }
}

test('am Display ist die Teilaufgabe ein Zustandszeichen, kein Bedienelement', () => {
  const amDisplay = alsRolle('display', () => markupOf(tasks.renderTaskCard(AUFGABE)));
  const alsMensch = alsRolle(null, () => markupOf(tasks.renderTaskCard(AUFGABE)));

  // BEIM MENSCHEN ZUERST - eine Zusicherung ueber eine Abwesenheit braucht den
  // Gegenfall, sonst ist sie auch dann gruen, wenn die Teilaufgabe gar nicht
  // mehr gezeichnet wird.
  assert.match(alsMensch, /data-action="toggle-subtask"/, 'der Mensch behaelt die Checkbox');

  assert.ok(!amDisplay.includes('data-action="toggle-subtask"'),
    'am Display darf die Teilaufgabe keine Handlung tragen');
  assert.match(amDisplay, /Teller/, 'und die Teilaufgabe selbst steht weiter da');

  // KEIN KNOPF, AUCH KEIN DEAKTIVIERTER. Ein `disabled`-Knopf war der erste
  // Anlauf und die halbe Loesung: er behaelt Form, Trefflaeche und
  // Hover-Einladung eines Bedienelements. Gemessen wird deshalb die
  // Abwesenheit des Knopfes selbst, nicht ein Attribut daran.
  const teilaufgabenBlock = amDisplay.slice(amDisplay.indexOf('subtask-item'));
  assert.ok(!/<button[^>]*subtask-item__checkbox/.test(teilaufgabenBlock),
    'am Display steht dort kein button');
  assert.match(amDisplay, /subtask-item__checkbox--static/,
    'sondern das Zustandszeichen');

  // UND DIE BESCHRIFTUNG VERSPRICHT NICHTS. „als erledigt markieren" an einem
  // Element, das nichts tut, ist fuer einen Screenreader eine Handlung, die es
  // nicht gibt - die Beschriftung nennt am Display den ZUSTAND.
  // Der Loader liefert fuer `t()` den Schluessel zurueck, nicht die
  // Uebersetzung - gemessen wird deshalb, WELCHER Schluessel dort steht. Das
  // ist hier sogar die schaerfere Frage: `subtaskMarkDone` ist eine Handlung,
  // `statusOpen` ein Zustand, und der Unterschied ist genau der Befund.
  const label = amDisplay.match(/aria-label="Teller[^"]*"/)?.[0] ?? '';
  assert.ok(!label.includes('subtaskMarkDone'),
    `am Display verspricht die Beschriftung keine Handlung, war: ${label}`);
  assert.match(label, /Teller: tasks\.status/, `sie nennt den Zustand, war: ${label}`);
  assert.match(alsMensch, /subtaskMarkDone/, 'beim Menschen bleibt die Handlung benannt');
});

test('am Display faellt nur die SCHREIB-Seite der Wischgeste weg, die Lese-Seite bleibt', () => {
  // GEMESSEN AN DEN VERDRAHTETEN SEITEN. Die Wischgeste hat kein Markup, das
  // sich pruefen liesse, und ein Zaehler auf dem Aufruf beantwortet nur, DASS
  // verdrahtet wurde - nicht WELCHE Seite, und genau das ist hier die Regel.
  //
  // ZWEI ANLAEUFE STANDEN VORHER HIER, und beide waren falsch. Der erste
  // zaehlte `addEventListener` auf der Liste und war in BEIDEN Rollen null,
  // weil `wireSwipeRows` an den einzelnen Zeilen haengt. Der zweite zaehlte
  // den Aufruf und verlangte am Display null - er war gruen, als die Geste
  // dort KOMPLETT wegfiel, und hat damit uebersehen, dass mit der Schreib-Seite
  // auch das Oeffnen der Detailansicht verschwand: reines Lesen, das ein
  // Display ueberall sonst darf.
  const liste = () => ({ querySelectorAll: () => [], querySelector: () => null, addEventListener() {} });

  const amDisplay = alsRolle('display', () => tasks.wireSwipeGestures(/** @type {any} */ ({ querySelector: liste })));
  assert.equal(amDisplay.leading, null, 'am Display keine Schreib-Seite');
  assert.ok(amDisplay.trailing, 'aber die Lese-Seite bleibt - sie oeffnet nur die Detailansicht');

  const alsMensch = alsRolle(null, () => tasks.wireSwipeGestures(/** @type {any} */ ({ querySelector: liste })));
  assert.ok(alsMensch.leading, 'beim Menschen bleiben beide Seiten');
  assert.ok(alsMensch.trailing);
});

// --------------------------------------------------------
// Die Darstellung dahinter - ein Guard, weil CSS still versagt
// --------------------------------------------------------

const { readFileSync } = await import('./read-source.js');
const { stylesheet, elementOf, select, parseHtml, token, DESKTOP } = await import('./css-cascade.js');
const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const blatt = (/** @type {string} */ name) => readFileSync(new URL(`../public/styles/${name}`, import.meta.url), 'utf8');
// Der Ring steht in list-row.css, Masse und Zustandszeichen in tasks.css -
// gemessen wird die Kaskade in Ladereihenfolge (list-row.css vor dem Seitenblatt).
const KASKADE = stylesheet('../public/styles/tasks.css', `${blatt('list-row.css')}\n${blatt('tasks.css')}`);

/** Die gezeichnete Karte in einer Rolle, als Baum (je Aufruf frisch: die Kaskade merkt sich Werte je Element). */
const karte = (/** @type {string | null} */ scope, aufgabe = AUFGABE) => alsRolle(scope, () => markupOf(tasks.renderTaskCard(aufgabe)));
/** Die Karte fuer einen Menschen mit Leserecht: dort steht der Statuskreis als Zeichen (#467). */
function leseKarte(aufgabe = AUFGABE) {
  setPermissions({ admin: false, modules: { tasks: 'read' }, widgets: {}, capabilities: {} });
  try { return karte(null, aufgabe); } finally { clearPermissions(); }
}
/** Ein Element unter dem Zeiger. */
const zeiger = (/** @type {any} */ el) => new Map([[el, new Set(['hover'])]]);

test('das Zustandszeichen gewinnt gegen die Basisregeln - auf der Basisebene, fuer jeden', () => {
  // WARUM DAS EIN EIGENER FALL IST. Die zwei Regeln des Zeichens haben DIESELBE
  // Spezifitaet wie die Basisregeln der Checkbox. Stehen sie davor, verlieren
  // sie nach Quellreihenfolge - und zwar lautlos: das Markup stimmt, die Regel
  // existiert, und der Kasten sieht trotzdem weiter aus wie ein Knopf. Genau
  // das ist beim ersten Anlauf passiert, als der Block versehentlich in der
  // `prefers-reduced-motion`-Abfrage landete. Gemessen wird, was am gezeichneten
  // Zeichen am Ende gilt: davor stehend oder in einer At-Abfrage gewaenne die
  // Basis (am Wandtablett haengt das an niemandes Systemeinstellung).
  const zeichen = elementOf(karte('display'), '.subtask-item__checkbox--static');
  assert.equal(KASKADE.value(zeichen, 'cursor', { env: DESKTOP }), 'default', 'kein Zeigerwechsel am Zeichen');
  assert.equal(KASKADE.value(zeichen, 'content', { env: DESKTOP, pseudo: 'before' }), 'none',
    'keine 15px-Trefflaeche um ein Element, das nichts tut');
  // Der Gegenfall: beim Menschen bleibt der Knopf ein Knopf - sonst waere der
  // Fall auch gruen, wenn die Basisregeln selbst fehlten.
  const knopf = elementOf(karte(null), 'button.subtask-item__checkbox');
  assert.equal(KASKADE.value(knopf, 'cursor', { env: DESKTOP }), 'pointer');
  assert.equal(KASKADE.value(knopf, 'content', { env: DESKTOP, pseudo: 'before' }), "''");
  assert.equal(KASKADE.value(knopf, 'inset', { env: DESKTOP, pseudo: 'before' }), '-15px');
});

test('die Hover-Reaktion nimmt das Zeichen aus, statt gegen es anzuschreiben', () => {
  // HIER STAND EINE GEGENREGEL, UND SIE WAR EINE FARBAUSSAGE.
  // `.subtask-item__checkbox--static:hover { border-color: var(--color-border) }`
  // trug (0,2,0) und schlug damit `--done` (0,1,0): beim Ueberfahren wurde der
  // gruene Rahmen einer erledigten Teilaufgabe grau - genau die Hover-Reaktion,
  // die das Zeichen nicht haben soll, nur in einer anderen Farbe (Review zu
  // PR #1252). Gemessen wird der Ring unter dem Zeiger: am erledigten Zeichen
  // bleibt er so, wie er ruhend ist; am Knopf des Menschen laedt er ein.
  const erledigt = { ...AUFGABE, subtasks: [{ id: 71, title: 'Teller', status: 'done' }], subtask_done: 1 };
  const zeichen = elementOf(karte('display', erledigt), '.subtask-item__checkbox--static');
  const ruhend = KASKADE.value(zeichen, 'border-color', { env: DESKTOP, pseudo: 'after' });
  assert.equal(ruhend, token('--color-success'), 'der Ring traegt den Zustand');
  assert.equal(KASKADE.value(zeichen, 'border-color', { env: DESKTOP, pseudo: 'after', state: zeiger(zeichen) }), ruhend,
    'unter dem Zeiger behaelt das Zeichen seine Zustandsfarbe');
  assert.equal(KASKADE.value(zeichen, 'cursor', { env: DESKTOP, state: zeiger(zeichen) }), 'default');

  const knopf = elementOf(karte(null), 'button.subtask-item__checkbox');
  const ruhendKnopf = KASKADE.value(knopf, 'border-color', { env: DESKTOP, pseudo: 'after' });
  const einladung = KASKADE.value(knopf, 'border-color', { env: DESKTOP, pseudo: 'after', state: zeiger(knopf) });
  assert.notEqual(einladung, ruhendKnopf, 'der bedienbare Knopf reagiert weiter auf den Zeiger');
});

test('kein Abhak-Zeichen animiert aus dem Stylesheet heraus', () => {
  // R18: die Quittung startet der Klick-Handler (`acknowledgeCheck`,
  // utils/tactile.ts). Vorher hing `check-pop` an `--done`, und zwei Gegenregeln
  // mussten sie dort wieder ausschalten, wo niemand etwas beruehrt hatte -
  // eine davon war schon einmal wirkungslos (Review zu PR #1252), die andere
  // schon einmal versehentlich abgetrennt (Audit F-07). Ohne die Animation an
  // der Zustandsklasse gibt es nichts mehr auszuschalten. Gemessen an jedem
  // gezeichneten Abhak-Element, erledigt und offen, als Knopf und als Zeichen,
  // ruhend und unter dem Zeiger; fuer alle Blaetter haelt es test:motion.
  const erledigt = { ...AUFGABE, status: 'done', subtasks: [{ id: 71, title: 'Teller', status: 'done' }], subtask_done: 1 };
  /** @type {Set<string>} */
  const lagen = new Set();
  for (const [wer, zeichne] of /** @type {const} */ ([['Mensch', (/** @type {any} */ a) => karte(null, a)], ['Display', (/** @type {any} */ a) => karte('display', a)], ['Leserecht', leseKarte]])) {
    for (const aufgabe of [AUFGABE, erledigt]) {
      for (const el of select(parseHtml(zeichne(aufgabe)), '.task-status-btn, .subtask-item__checkbox')) {
        for (const state of [undefined, zeiger(el)]) {
          for (const prop of ['animation', 'animation-name']) {
            const wert = KASKADE.value(el, prop, { env: DESKTOP, state });
            assert.ok(wert === null || wert === 'none', `${el.getAttribute('class')} (${wer}) ${prop}: ${wert}`);
          }
        }
        lagen.add(String(el.getAttribute('class')).replace(/ check-ring.*$/, ''));
      }
    }
  }
  // Reichweite: jede Form des Abhak-Elements kam vor - Knopf und Zeichen, offen und erledigt.
  for (const form of ['task-status-btn task-status-btn--open', 'task-status-btn task-status-btn--done',
    'task-status-btn task-status-btn--done task-status-btn--static', 'subtask-item__checkbox', 'subtask-item__checkbox subtask-item__checkbox--static']) {
    assert.ok(lagen.has(form), `${form} gemessen (gemessen: ${[...lagen].join(' | ')})`);
  }
});

// --------------------------------------------------------
// #1808: der Hinweis in den Einstellungen zaehlt die Bereiche auf
// --------------------------------------------------------
test('der Bereichssatz entsteht aus der Liste des Servers, in der Sprache der App verbunden', async () => {
  const { __test: seite } = await import('../public/settings/pages/admin-displays.ts');
  const vorher = globalThis.__locale;
  try {
    // Der i18n-Stub gibt Schluessel zurueck: sichtbar wird also, WELCHE Namen
    // geholt werden und womit der Satz gefuellt wird - nicht der Wortlaut.
    globalThis.__locale = 'de';
    assert.equal(seite.displayAreasText(['calendar', 'tasks', 'weather']),
      'settings.displaysAreasHint' + JSON.stringify({
        areas: 'settings.apiTokenScopeModules.calendar, settings.apiTokenScopeModules.tasks und settings.apiTokenScopeModules.weather',
      }), 'die Namen sind die der Scope-Module, verbunden wie eine deutsche Aufzaehlung');
    globalThis.__locale = 'en';
    assert.match(seite.displayAreasText(['calendar', 'tasks', 'weather']), /tasks, and settings\.apiTokenScopeModules\.weather/,
      'die Verbindung folgt der App-Sprache, nicht einer festen');
    // Eine Liste mehr oder weniger aendert den Satz - es gibt keine zweite im Browser.
    assert.match(seite.displayAreasText(['rewards']), /"areas":"settings\.apiTokenScopeModules\.rewards"/);
    // Ohne Liste (alte Antwort aus dem Cache): kein halber Satz.
    assert.equal(seite.displayAreasText(undefined), '');
    assert.equal(seite.displayAreasText([]), '');
  } finally {
    globalThis.__locale = vorher;
  }
});

// --------------------------------------------------------
// #1808: der SEITENAUFBAU ruft den Leser fuer „Mir zugewiesen"
// --------------------------------------------------------
// `restoreAssignedToMe()` ist in test:task-filters und test:calendar einzeln
// gemessen. Das belegt den Leser, nicht seinen Aufruf: ein tot gestellter
// Aufruf oder die alte Zeile (`localStorage.getItem(...) === '1'`) bestuende
// beide Suiten. Hier laeuft deshalb das echte `render()` beider Seiten.
//
// DAS MINI-DOM TRAEGT DEN AUFBAU NICHT BIS ZUM ENDE - es parst kein Markup,
// und spaetere Schritte (Hoehenmessung, Periodenknopf) werfen. Das ist
// hingenommen und wird abgefangen: der Leser laeuft VOR dem ersten Zeichnen,
// gemessen wird der Zustand danach. Der Mensch steht zuerst, damit ein Aufbau,
// der kuenftig schon VOR dem Leser abbricht, hier rot wird statt still gruen.
test('der Seitenaufbau von Aufgaben und Kalender uebergeht am Display ein gespeichertes „Mir zugewiesen"', async () => {
  const { installMiniDom, MiniElement } = await import('./mini-dom.js');
  const restoreDom = installMiniDom();
  const hadWindow = 'window' in globalThis;
  const prevWindow = globalThis.window;
  globalThis.window = {
    ...(prevWindow ?? {}),
    location: { search: '', pathname: '/' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {}, removeEventListener() {},
  };
  // Jede Abfrage findet einen Knoten: die Seiten suchen nach dem, was sie eben
  // als Markup eingesetzt haben, und das Mini-DOM kennt dieses Markup nicht.
  class Wurzel extends MiniElement {
    querySelector() { return new Wurzel('div'); }
    querySelectorAll() { return []; }
  }
  const aufbauen = async (page, user) => {
    try { await page.render(new Wurzel('div'), { user }); } catch { /* siehe oben */ }
  };
  const MENSCH = { id: 1 };
  const WAND = { id: 9, access_scope: 'display' };
  const { render: renderCalendar, __test: calendar } = await import('../public/pages/calendar/index.ts');
  const tasksPage = await import('../public/pages/tasks/index.ts');
  const vorher = { user: tasks.state.user, currentUserId: tasks.state.currentUserId, assigned: tasks.state.filters.assigned_to };
  try {
    // Aufgaben: der Schluessel setzt die eigene Id in den Personenfilter.
    for (const [user, erwartet, text] of [
      [MENSCH, ['1'], 'Gegenfall: beim Menschen stellt der Aufbau die Wahl wieder her'],
      [WAND, [], 'am Display uebergeht der Aufbau den gespeicherten Wert'],
    ]) {
      store.clear();
      store.set(`yuvomi:taskAssignedToMe:${/** @type {{ id: number }} */ (user).id}`, '1');
      tasks.state.filters.assigned_to = [];
      await aufbauen(tasksPage, user);
      assert.equal(tasks.state.currentUserId, user.id, 'Vorbedingung: der Aufbau hat dieses Konto uebernommen');
      assert.deepEqual(tasks.state.filters.assigned_to, erwartet, `Aufgaben: ${text}`);
    }
    // Die Gruppierung (D#2397): der Aufbau liest sie, sonst startet jede
    // Sitzung wieder bei „Kategorie". Der Leser selbst steht in test:task-filters.
    store.clear();
    store.set('yuvomi-tasks-group', 'due');
    tasks.state.groupMode = 'category';
    await aufbauen(tasksPage, MENSCH);
    assert.equal(tasks.state.groupMode, 'due', 'Aufgaben: der Aufbau stellt die gemerkte Gruppierung wieder her');
    tasks.state.groupMode = 'category';
    // Kalender: der Schluessel wird zum Zustand `assignedToMe`.
    for (const [user, erwartet, text] of [
      [MENSCH, true, 'Gegenfall: beim Menschen stellt der Aufbau die Wahl wieder her'],
      [WAND, false, 'am Display uebergeht der Aufbau den gespeicherten Wert'],
    ]) {
      store.clear();
      store.set(`yuvomi:calendar:assignedToMe:${/** @type {{ id: number }} */ (user).id}`, '1');
      calendar.state.assignedToMe = null;
      await aufbauen({ render: renderCalendar }, user);
      assert.equal(calendar.state.currentUserId, user.id, 'Vorbedingung: der Aufbau hat dieses Konto uebernommen');
      assert.equal(calendar.state.assignedToMe, erwartet, `Kalender: ${text}`);
    }
  } finally {
    store.clear();
    tasks.state.user = vorher.user;
    tasks.state.currentUserId = vorher.currentUserId;
    tasks.state.filters.assigned_to = vorher.assigned;
    if (hadWindow) globalThis.window = prevWindow; else delete globalThis.window;
    restoreDom();
  }
});

// --------------------------------------------------------------------------
// The task sheet on the wall (#3353): the overview opens it, and it offered nothing.
// --------------------------------------------------------------------------

const PEOPLE = [
  { id: 5, display_name: 'Lea', can_tick_off: true },
  { id: 6, display_name: 'Ben', can_tick_off: false },
];

/**
 * Opens a task from outside the tasks page with `tasks: read`, the right of a paired tablet.
 * @param {any} user @param {any} [task] @param {any[]} [people]
 */
async function openFromOverview(user, task = {}, people = PEOPLE) {
  const { litDocument } = await import('./lit-document.mjs');
  const g = /** @type {any} */ (globalThis);
  const before = { api: g.__apiStub, view: g.__openDetailView, document: g.document };
  g.document = litDocument;
  /** @type {any} */
  let view = null;
  /** @type {string[]} */
  const asked = [];
  g.__openDetailView = (/** @type {any} */ options) => { view = options; };
  g.__apiStub = {
    get: async (/** @type {string} */ path) => {
      asked.push(path);
      if (path === '/tasks/7') return { data: { ...AUFGABE, created_by: 2, subtasks: [], ...task } };
      if (path === '/tasks/meta/options') return { users: [{ id: 5, display_name: 'Lea' }, { id: 6, display_name: 'Ben' }], categories: [{ key: 'household' }] };
      if (path === '/displays/people') return { data: people };
      return { data: null };
    },
  };
  Object.defineProperty(litDocument, 'styleSheets', { configurable: true, value: [{ href: '/styles/tasks.css' }] });
  setPermissions({ admin: false, modules: { tasks: 'read' }, widgets: {}, capabilities: {} });
  try {
    await openTaskById(7, { user });
  } finally {
    clearPermissions();
    g.__apiStub = before.api;
    g.__openDetailView = before.view;
    g.document = before.document;
    Reflect.deleteProperty(litDocument, 'styleSheets');
  }
  return { asked, actions: view.actions.map((/** @type {any} */ a) => [a.id, a.label, a.variant]), edit: view.edit };
}

const TABLET = { id: 4, role: 'member', access_scope: 'display' };

test('the task sheet on the wall offers one action, naming who did it - even for one person (#3353)', async () => {
  const wall = await openFromOverview(TABLET);
  assert.deepEqual(wall.actions, [['task-detail-done-by', 'tasks.doneByMenuItem', 'primary']]);
  assert.equal(wall.edit, undefined);
  assert.ok(wall.asked.includes('/displays/people'), 'the server says who may tick off');

  const person = await openFromOverview({ id: 2, role: 'member' });
  assert.deepEqual(person.actions, [], 'a person who may only read still gets none');
  assert.ok(!person.asked.includes('/displays/people'));
});

test('the task sheet on the wall offers nothing where nothing can be ticked off (#3353)', async () => {
  assert.deepEqual((await openFromOverview(TABLET, { status: 'done' })).actions, []);
  assert.deepEqual((await openFromOverview(TABLET, { archived_at: '2026-12-01T10:00:00Z' })).actions, []);
  assert.deepEqual((await openFromOverview(TABLET, {}, [PEOPLE[1]])).actions, [], 'nobody may tick off');
});
