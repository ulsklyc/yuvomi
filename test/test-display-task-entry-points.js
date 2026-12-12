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

const { __test: tasks } = await import('../public/pages/tasks/index.ts');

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

const { eachRule } = await import('./css-rules.js');
const { readFileSync } = await import('node:fs');
const TASKS_CSS = readFileSync(new URL('../public/styles/tasks.css', import.meta.url), 'utf8');

/** Die Regeln zu einem Selektor, in Quellreihenfolge, mit ihrer At-Kette. */
function regelnFuer(muster) {
  const out = [];
  let n = 0;
  for (const regel of eachRule(TASKS_CSS)) {
    n += 1;
    if (muster.test(regel.selector)) out.push({ ...regel, nr: n });
  }
  return out;
}

test('das Zustandszeichen steht dort, wo es die Basisregeln ueberhaupt schlagen kann', () => {
  // WARUM DAS EIN EIGENER FALL IST. Die drei Regeln haben DIESELBE
  // Spezifitaet wie die Basisregeln der Checkbox. Stehen sie davor, verlieren
  // sie nach Quellreihenfolge - und zwar lautlos: das Markup stimmt, die Regel
  // existiert, und der Kasten sieht trotzdem weiter aus wie ein Knopf. Genau
  // das ist beim ersten Anlauf passiert, als der Block versehentlich in der
  // `prefers-reduced-motion`-Abfrage landete. Ein Guard auf die POSITION ist
  // hier die einzige Messung, die das findet.
  const basis = regelnFuer(/^\.subtask-item__checkbox(:hover|::before)?$/);
  // NUR die Regeln mit EINER Klasse. Genau sie haengen an der Position - und
  // nur um sie geht es hier. Der Ausdruck stand einmal offener
  // (`/\.subtask-item__checkbox--static/`) und fing damit auch die
  // Kombinations-Regel darunter, die ihre Wirkung ueber die Spezifitaet holt
  // und nicht ueber die Reihenfolge: er zaehlte vier statt drei und meldete
  // eine richtige Ergaenzung als Fehler (PR #1252).
  const statisch = regelnFuer(/^\.subtask-item__checkbox--static(::before)?$/);

  assert.equal(basis.length, 2, 'Basis und ::before - die Hover-Regel nimmt das Zeichen selbst aus');
  assert.equal(statisch.length, 2, 'cursor und ::before des Zustandszeichens');

  const letzteBasis = Math.max(...basis.map((r) => r.nr));
  for (const regel of statisch) {
    assert.ok(regel.nr > letzteBasis,
      `${regel.selector} muss nach den Basisregeln stehen (ist ${regel.nr}, Basis endet ${letzteBasis})`);
    // UND AUF DER BASISEBENE. In einer At-Abfrage gaelte sie nur fuer die
    // Nutzer, die deren Bedingung erfuellen - am Wandtablett haengt das an
    // niemandes Systemeinstellung.
    assert.deepEqual(regel.at, [],
      `${regel.selector} darf in keinem At-Block stehen, steht aber in ${JSON.stringify(regel.at)}`);
  }
});

test('die Hover-Reaktion nimmt das Zeichen aus, statt gegen es anzuschreiben', () => {
  // HIER STAND EINE GEGENREGEL, UND SIE WAR EINE FARBAUSSAGE.
  // `.subtask-item__checkbox--static:hover { border-color: var(--color-border) }`
  // trug (0,2,0) und schlug damit `--done` (0,1,0): beim Ueberfahren wurde der
  // gruene Rahmen einer erledigten Teilaufgabe grau - genau die Hover-Reaktion,
  // die das Zeichen nicht haben soll, nur in einer anderen Farbe (Review zu
  // PR #1252). Ein `:not()` an der Basisregel sagt stattdessen, was gemeint
  // ist, und laesst den Zustandsring in Ruhe.
  assert.equal(regelnFuer(/^\.subtask-item__checkbox--static:hover$/).length, 0,
    'keine eigene Hover-Farbe fuer das Zeichen');
  // Seit R23 (D7) ist das Zeichen der geteilte Ring (`.check-ring--sm`): die
  // Hover-Regel steht EINMAL in list-row.css und nimmt `--static` aus.
  assert.equal(regelnFuer(/^\.subtask-item__checkbox[^,]*:hover$/).length, 0, 'keine eigene Hover-Regel mehr');
  const ring = readFileSync(new URL('../public/styles/list-row.css', import.meta.url), 'utf8');
  assert.match(ring, /\.check-ring:not\(\.check-ring--static\):hover::after\s*\{/,
    'die Hover-Regel des Rings muss das Zeichen ausdruecklich ausnehmen');
});

test('kein Abhak-Zeichen animiert aus dem Stylesheet heraus', () => {
  // R18: die Quittung startet der Klick-Handler (`acknowledgeCheck`,
  // utils/ux.js). Vorher hing `check-pop` an `--done`, und zwei Gegenregeln
  // (`--done.--static { animation: none }`, dazu ein Block unter reduzierter
  // Bewegung) mussten sie dort wieder ausschalten, wo niemand etwas beruehrt
  // hatte - eine davon war schon einmal wirkungslos (Review zu PR #1252), die
  // andere schon einmal versehentlich abgetrennt (Audit F-07). Ohne die
  // Animation an der Zustandsklasse gibt es nichts mehr auszuschalten: das
  // Zeichen ist ein `span` ohne Handler, und unter reduzierter Bewegung startet
  // der Helfer nichts. Hier steht die Zusicherung fuer dieses Blatt; fuer alle
  // Blaetter haelt sie test:motion.
  const animiert = [...eachRule(TASKS_CSS)].filter((r) => /(?:^|[.\s,])\.?(?:task-status-btn|subtask-item__checkbox)/.test(r.selector)
    && /(?:^|;)\s*animation(?:-name)?\s*:\s*(?!none)/.test(r.body));
  assert.deepEqual(animiert.map((r) => r.selector), []);
});

// --------------------------------------------------------
// #1808: der Hinweis in den Einstellungen zaehlt die Bereiche auf
// --------------------------------------------------------
test('der Bereichssatz entsteht aus der Liste des Servers, in der Sprache der App verbunden', async () => {
  const { __test: seite } = await import('../public/settings/pages/admin-displays.js');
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
      store.set('yuvomi:taskAssignedToMe', '1');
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
      store.set('yuvomi:calendar:assignedToMe', '1');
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
