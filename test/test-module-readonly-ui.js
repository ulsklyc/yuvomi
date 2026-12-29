/**
 * Modul: Nur-lesen-Rechte in der Oberfläche (#467, Codex-Review zu PR #1241)
 * Zweck: Drei Seiten zeichneten ihre SCHREIBENDEN Bedienelemente auch dann,
 *        wenn der Nutzer auf das Modul nur `read` hat. Der Server wies die
 *        Aufrufe korrekt mit 403 ab - sichtbar wurde das als Fehlermeldung
 *        oder, beim optimistischen Abhaken, als zurückspringende Checkbox.
 *
 *        Die Regel, die hier geprüft wird, hat zwei Hälften:
 *          - Ein Element, das ZUSTAND ANZEIGT (der Erledigt-Haken einer
 *            Aufgabe, der Haken einer Unteraufgabe), bleibt STEHEN - aber als
 *            `span`, dessen Beschriftung den Zustand nennt, nicht als
 *            `disabled`-Knopf. Der trüge Treffläche und Hover-Rahmen weiter
 *            und verspräche „als erledigt markieren" für eine Berührung, die
 *            nichts tut. Die Begründung steht seit #1209 an der Teilaufgabe
 *            des Wandtabletts; hier gilt sie Wort für Wort.
 *          - Ein reiner HANDLUNGSKNOPF (bearbeiten, löschen, ablegen,
 *            Unteraufgabe anlegen, Sammelaktionsleiste, einlösen, freigeben)
 *            VERSCHWINDET. Er sagt nichts, was neben ihm nicht schon stünde.
 *
 *        Die verbindliche Sperre bleibt serverseitig (server/index.js); dies
 *        ist die ehrliche UI-Entsprechung dazu.
 *
 *        EIN WANDTABLETT IST EIN NUR-LESEN-NUTZER MIT ZWEI AUSNAHMEN (#1209).
 *        Seine Scope-Liste ist `tasks:read`/`rewards:read`, die zwei erlaubten
 *        Schreibwege führt der Server als benannte Routen
 *        (`DISPLAY_WRITE_ROUTES`), nicht als Modulrecht. Die Modulregel hier
 *        darf sie deshalb nicht mitreißen - ohne Personenauswahl und
 *        Einlöse-Knopf hätte ein Tablett genau die zwei Dinge verloren, für
 *        die es aufgehängt wird. Jede dieser Stellen fragt zuerst
 *        `actingAsDisplay()`; die Tests unten halten beide Richtungen fest.
 *
 *        Aufgaben und Belohnungen werden am echten Markup gemessen: ihre
 *        Zeilen-, Karten- und Leerzustands-Renderer sind reine Funktionen und
 *        über `__test` erreichbar. Kalender, Notizen und Haushaltshilfe werden
 *        gezeichnet und bedient, Optik misst die Kaskade am Element.
 *
 *        DAZU DIE KREUZABHAENGIGKEIT (#1253, Abschnitt am Ende). Alles
 *        oben prueft das EIGENE Modul. Der Aufgaben-Dialog stellt aber auch
 *        die Erinnerung ein, und Erinnerungen gehoeren dem KALENDER -
 *        `server/scopes.js` fuehrt `calendar`, `reminders` und `birthdays`
 *        unter einem Schluessel. `tasks: write` plus `calendar: read` zeigte
 *        deshalb einen Schalter, dessen Speichern mit 403 endete.
 *        `applyModuleReadonly()` im Router sieht das nicht: es urteilt ueber
 *        das gerade offene Nav-Modul. Dieser Teil fuehrt als einziger einen
 *        Handler WIRKLICH aus (`handleFormSubmit`), weil die Zusage dort das
 *        AUSBLEIBEN einer Anfrage ist - das sieht kein Textguard.
 *
 *        Die Suite braucht deshalb TZ=Europe/Berlin (siehe die Zone-Zeile in
 *        jenem Abschnitt); das npm-Script setzt sie.
 *
 * Ausführen: npm run test:module-readonly-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml, select } from './fake-dom.js';
import { litDocument, markupOf, mountedMarkup, nodesMarkup } from './lit-markup.js';
import { getLocale } from '../public/i18n.js';
import { stylesheet, elementOf, token, DESKTOP } from './css-cascade.js';
import { readFileSync } from './read-source.js';
import { appCss, one, within } from './drawn-app.js';
import { installGlobals, PlainEvent, stage } from './overview-harness/stage.js';
import { withNotes } from './notes-harness.js';
import { withHousekeeping, workerRow } from './housekeeping-harness.js';

// Die Seiten ziehen Web Components mit, die zur Ladezeit von HTMLElement
// ableiten. Node kennt das Global nicht; ein leerer Platzhalter reicht, weil
// hier nur reine Funktionen geprüft werden (Muster aus test-task-groups.js).
globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };

// Der Leerzustand geht durch emptyStateHTML(), und das BAUT Knoten. Der Stub
// gibt Attribute in outerHTML aus; dass er das wirklich tut, sichert jeder
// dieser Tests selbst ab, indem er den Schreibrecht-Fall mitprueft - bliebe die
// gesuchte id dort aus, waere der Stub kaputt und der Test rot.
const { installMiniDom } = await import('./mini-dom.js');
const miniDomAbraeumen = installMiniDom();
// The comment thread of an event (#3799) draws with lit-html in `document`.
Object.assign(globalThis.document, {
  createDocumentFragment: () => litDocument.createDocumentFragment(),
  importNode: (/** @type {any} */ node, /** @type {boolean} */ deep) => litDocument.importNode(node, deep),
});

const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const { canEditTaskDefinition } = await import('../public/utils/task-fields.ts');
const { taskDetailInternals: detail } = await import('./task-detail-internals.js');
const { renderMarkdownLight } = await import('../public/utils/html.ts');
const { __test: tasks } = await import('../public/pages/tasks/index.ts');
// The test hooks take partial rows on purpose, as they did when the page was untyped JS; the parts themselves are typed.
const { __test: rewards } = /** @type {{ __test: any }} */ (await import('../public/pages/rewards/index.ts'));
const calendarPage = await import('../public/pages/calendar/index.ts');
const { __test: calendar } = calendarPage;
const { openEventDetail } = await import('../public/pages/calendar/detail.ts');
const { DISPLAY_PREFERENCE_KEYS, DISPLAY_READ_PATHS, DISPLAY_READ_ROUTES, DISPLAY_SCOPES, DISPLAY_SCOPE_MODULES, DISPLAY_WRITE_ROUTES, displayMayWrite } = await import('../server/display-scopes.js');
/** @typedef {import('../public/pages/calendar/event-form.ts').CalendarEventDetail} CalendarEventDetail */
/** @typedef {import('../public/pages/calendar/series-scope.ts').ApiErrorLike} ApiErrorLike */
/** @typedef {import('../public/pages/calendar/series-scope.ts').AttachmentState} AttachmentState */
/** @typedef {import('../public/pages/documents/types.ts').FamilyDocument} FamilyDocument */
// #1265 P1: Pinnwand, Kontakte, Geburtstage.
const { __test: notes } = await import('../public/pages/notes/index.ts');
// Die Notizseite zeichnet seit Phase 4 mit lit-html: ihre Bausteine liefern Templates, die Faelle lesen das Markup.
const notesCard = (/** @type {any} */ note, /** @type {any} */ opts = undefined) => markupOf(notes.renderNoteCard(note, opts));
const notesPin = (/** @type {any} */ note) => markupOf(notes.pinMarkup(note));
const notesEmpty = (/** @type {boolean} */ searching) => markupOf(notes.notesEmptyStateHtml(searching));
const { __test: contacts } = /** @type {{ __test: any }} */ (await import('../public/pages/contacts/index.ts'));
const { __test: birthdays } = await import('../public/pages/birthdays/index.ts');
// #1265 P2: Gesundheit (acht Tabs).
const { __test: health } = await import('../public/pages/health/index.ts');
const { prnListMarkup } = await import('../public/pages/health/views/meds-doses.ts');
const { isOwnCycleView } = await import('../public/pages/health/views/cycle-model.ts');
const { withHealth, settle } = await import('./health-harness.js');
const { cycle: cycleView } = await import('../public/pages/health/views/cycle-model.ts');
const { meds: medsView } = await import('../public/pages/health/views/meds-model.ts');
const { activity: activityView } = await import('../public/pages/health/views/activity-model.ts');
const { prevention: preventionView } = await import('../public/pages/health/views/prevention-model.ts');
const { labs: labsView } = await import('../public/pages/health/views/labs-model.ts');
const { overview: overviewView } = await import('../public/pages/health/views/overview-model.ts');
const { healthState: healthPageState } = await import('../public/pages/health/state.ts');
const { handleDose, handlePrnDose } = await import('../public/pages/health/views/meds-doses.ts');
const { handleOverviewDose } = await import('../public/pages/health/views/overview-tiles.ts');
const { todayKey } = await import('../public/shared/date.ts');
const { requireFastingWrite } = await import('../public/components/fasting-controls.ts');

/** Ein Modul auf 'read' stellen und danach wieder aufräumen. */
function withAccess(modules, fn) {
  setPermissions({ admin: false, modules, widgets: {}, capabilities: {} });
  // EIN `finally` UM EIN PROMISE HERUM FEUERT AM ERSTEN `await`, NICHT AM ENDE.
  // Die rund vierzig Tests oben sind synchron, fuer sie aendert der Zweig
  // nichts. Der Erinnerungs-Abschnitt unten faehrt aber einen async Handler:
  // dort raeumte `clearPermissions()` die Rechte weg, sobald der Handler das
  // erste Mal wartete, und alles danach las wieder den fail-open-Standard
  // `write`. Nachgemessen am echten Helfer: vor dem await `calendar = read`,
  // danach `calendar = write`.
  //
  // Heute faellt darauf keine Zusicherung herein, weil jede rechte-abhaengige
  // Entscheidung vor dem ersten await getroffen und gemerkt wird. Das ist
  // Glueck, keine Zusage - und weil der Standard fail-OPEN ist, waere ein
  // spaeteres Nachlesen still zu `write` geworden statt rot. Der naechste
  // async Test erbte die Falle ohne das Glueck.
  let ergebnis;
  try {
    ergebnis = fn();
  } catch (err) {
    clearPermissions();
    throw err;
  }
  if (typeof ergebnis?.then === 'function') return ergebnis.finally(() => clearPermissions());
  clearPermissions();
  return ergebnis;
}

const mitglied = (over = {}) => ({ id: 3, display_name: 'Emma', balance: 120, ...over });

const aufgabe = (over = {}) => ({
  id: 7, title: 'Müll rausbringen', status: 'open', category: 'household',
  due_date: null, subtasks: [], subtask_total: 0, subtask_done: 0, ...over,
});

// -------------------------------------------------------------------------
// Die geteilte Domänenregel: darf ich die DEFINITION einer Aufgabe ändern?
// -------------------------------------------------------------------------

test('canEditTaskDefinition: `tasks: read` schlägt jede Urheberschaft', () => {
  const eigene = aufgabe({ locked: 0, created_by: 1 });
  // Ohne Rechte-Overrides (fail-open) bleibt alles wie zuvor.
  assert.equal(canEditTaskDefinition(eigene, null, { isAdmin: false, currentUserId: 1 }), true);

  withAccess({ tasks: 'read' }, () => {
    assert.equal(canEditTaskDefinition(eigene, null, { isAdmin: false, currentUserId: 1 }), false,
      'die eigene, ungesperrte Aufgabe bleibt unantastbar, wenn das Modul nur lesbar ist');
    assert.equal(canEditTaskDefinition(eigene, null, { isAdmin: true, currentUserId: 99 }), false,
      'auch der Admin-Bypass aus #830 hebt das Modulrecht nicht auf');
  });

  withAccess({ tasks: 'write' }, () => {
    assert.equal(canEditTaskDefinition(eigene, null, { isAdmin: false, currentUserId: 1 }), true);
  });
});

// -------------------------------------------------------------------------
// Aufgaben: die Zeile
// -------------------------------------------------------------------------

test('Aufgabenzeile mit Schreibrecht: alle Bedienelemente stehen da', () => {
  withAccess({ tasks: 'write' }, () => {
    const html = markupOf(tasks.renderTaskCard(aufgabe({ subtasks: [{ id: 8, title: 'Tonne', status: 'open' }] })));
    assert.match(html, /data-action="edit-task"/);
    assert.match(html, /data-action="archive-task"/);
    assert.match(html, /data-action="add-subtask"/);
    assert.match(html, /data-action="rename-subtask"/);
    assert.match(html, /data-action="delete-subtask"/);
    assert.doesNotMatch(html, /data-action="toggle-status"[^>]*disabled/,
      'mit Schreibrecht ist der Haken bedienbar');
  });
});

test('Aufgabenzeile mit `tasks: read`: der Haken wird zum Zustandszeichen', () => {
  withAccess({ tasks: 'read' }, () => {
    const html = markupOf(tasks.renderTaskCard(aufgabe({ subtasks: [{ id: 8, title: 'Tonne', status: 'done' }] })));

    // Zustand ANZEIGEN: bleibt stehen - als span, nicht als gesperrter Knopf.
    // Am gezeichneten Baum: lit-html setzt gebundene Attribute hinter die festen.
    const zeichen = select(parseHtml(html), 'span[role="img"]')
      .filter((el) => el.getAttribute('class') === 'task-status-btn task-status-btn--open task-status-btn--static check-ring check-ring--static');
    assert.equal(zeichen.length, 1,
      'der Erledigt-Haken zeigt den Zustand der Aufgabe und darf nicht verschwinden');
    assert.doesNotMatch(html, /data-action="toggle-status"/,
      'aber er ist kein Knopf mehr: ein disabled-Knopf verspricht eine Berührung, die nichts tut');
    assert.equal(select(parseHtml(html), 'span.subtask-item__checkbox--static[role="img"]').length, 1,
      'derselbe Grund und dieselbe Bauart für den Haken einer Unteraufgabe (#1209)');
    assert.doesNotMatch(html, /data-action="toggle-subtask"/);
    // Die Beschriftung nennt den ZUSTAND, nicht eine Handlung.
    assert.match(html, /aria-label="[^"]*tasks\.statusOpen"/,
      'nicht "als erledigt markieren", sondern "Titel: offen"');
    assert.doesNotMatch(html, /tasks\.markDone/);
    // Und der Zustand steht wirklich noch daneben.
    assert.match(html, /subtask-item--done/);
    assert.match(html, /Tonne/);

    // Reine HANDLUNG: verschwindet.
    assert.doesNotMatch(html, /data-action="edit-task"/);
    assert.doesNotMatch(html, /data-action="archive-task"/);
    assert.doesNotMatch(html, /data-action="unarchive-task"/);
    assert.doesNotMatch(html, /data-action="add-subtask"/);
    assert.doesNotMatch(html, /data-action="rename-subtask"/);
    assert.doesNotMatch(html, /data-action="delete-subtask"/);

    // Der Leseweg bleibt: die Zeile führt weiter in die Detailansicht.
    assert.match(html, /data-action="open-task"/);
  });
});

// DAS ZEICHEN NENNT JEDEN DER DREI ZUSTAENDE BEIM NAMEN. Die Beschriftung
// kannte nur „erledigt oder nicht" und rief eine begonnene Aufgabe „offen" -
// sehend sah man den gelben Ring, der Screenreader sagte das Gegenteil. Der
// Knopf mit Schreibrecht braucht die Unterscheidung nicht, weil er eine
// Handlung nennt; das Zeichen nennt den Zustand und muss ihn deshalb treffen.
test('Zustandszeichen bei `tasks: read`: eine begonnene Aufgabe heisst "In Bearbeitung", nicht "Offen"', () => {
  const zustaende = [
    ['open', 'tasks.statusOpen'],
    ['in_progress', 'tasks.statusInProgress'],
    ['done', 'tasks.statusDone'],
  ];
  withAccess({ tasks: 'read' }, () => {
    for (const [status, key] of zustaende) {
      const html = markupOf(tasks.renderTaskCard(aufgabe({ status })));
      const zeichen = select(parseHtml(html), 'span.task-status-btn.task-status-btn--static.check-ring.check-ring--static')[0];
      assert.ok(zeichen, `Zeichen fuer ${status} vorhanden`);
      assert.equal(zeichen.getAttribute('aria-label'), `Müll rausbringen: ${key}`, `Aufgabe im Zustand ${status}`);

      const mitTeil = markupOf(tasks.renderTaskCard(aufgabe({ subtasks: [{ id: 8, title: 'Tonne', status }] })));
      const teil = select(parseHtml(mitTeil), 'span.subtask-item__checkbox--static')[0];
      assert.ok(teil, `Teilaufgaben-Zeichen fuer ${status} vorhanden`);
      assert.equal(teil.getAttribute('aria-label'), `Tonne: ${key}`, `Teilaufgabe der Liste im Zustand ${status}`);

      const ctx = { users: [], currentUserId: 1, isAdmin: false, categories: [], container: null, onChanged: () => {} };
      const zeile = detail.subtaskListNode(aufgabe({ subtasks: [{ id: 8, title: 'Tonne', status }] }), ctx).children[0];
      assert.equal(zeile.getAttribute('aria-label'), `Tonne: ${key}`, `Teilaufgabe der Leseansicht im Zustand ${status}`);
    }
  });
});

test('Aufgabenzeile mit `tasks: read`: auch die aufgeklappte Unteraufgabenliste bietet kein Anlegen an', () => {
  withAccess({ tasks: 'read' }, () => {
    const html = markupOf(tasks.renderTaskCard(aufgabe({
      subtasks: [{ id: 8, title: 'Tonne', status: 'open' }],
      subtask_total: 1, subtask_done: 0,
    })));
    assert.doesNotMatch(html, /subtask-item__add/,
      'der Knopf am Fuß der Liste hing an keiner Rechteprüfung und blieb als einziger stehen');
    // Der Fortschrittsbalken ist reine Auskunft und bleibt aufklappbar.
    assert.match(html, /data-action="toggle-subtasks"/);
  });
});

test('Personenauswahl beim Abhaken verschwindet bei `tasks: read`', () => {
  const zwei = [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Linus' }];
  tasks.state.users = zwei;
  try {
    withAccess({ tasks: 'write' }, () => {
      assert.notEqual(markupOf(tasks.renderDoerPicker(aufgabe(), false, false)), '',
        'mit zwei Mitgliedern und Schreibrecht steht sie da');
    });
    withAccess({ tasks: 'read' }, () => {
      assert.equal(markupOf(tasks.renderDoerPicker(aufgabe(), false, false)), '',
        'sie hakt für eine benannte Person ab - reine Handlung');
    });
  } finally {
    tasks.state.users = [];
  }
});

// -------------------------------------------------------------------------
// Aufgaben: Board und Leerzustand
// -------------------------------------------------------------------------

test('Boardkarte mit `tasks: read`: kein Weiterschalt-Knopf', () => {
  withAccess({ tasks: 'write' }, () => {
    assert.match(markupOf(tasks.renderKanbanCard(aufgabe())), /data-next-status=/);
  });
  withAccess({ tasks: 'read' }, () => {
    const html = markupOf(tasks.renderKanbanCard(aufgabe()));
    assert.doesNotMatch(html, /data-next-status=/,
      'wo die Aufgabe steht, sagt ihre Spalte - der Knopf ist reine Handlung');
    assert.match(html, /kanban-card__title/, 'der Weg in die Details bleibt');
  });
});

test('Leere Aufgabenliste mit `tasks: read`: kein Anlegen-CTA', () => {
  tasks.state.searchQuery = '';
  withAccess({ tasks: 'write' }, () => {
    assert.match(markupOf(tasks.renderTaskGroups([], 'category')), /empty-cta-tasks/);
  });
  withAccess({ tasks: 'read' }, () => {
    const html = markupOf(tasks.renderTaskGroups([], 'category'));
    assert.doesNotMatch(html, /empty-cta-tasks/,
      'der CTA klickt den FAB, und den gibt es hier nicht mehr');
    assert.match(html, /tasks\.emptyTitle/, 'der erklärende Leerzustand bleibt');
  });
});

// -------------------------------------------------------------------------
// Aufgaben: der Wachposten im delegierten Handler
// -------------------------------------------------------------------------

// Die Positivliste und der Riegel davor werden am Handler gemessen: eingeschobene
// Knoepfe jeder schreibenden Aktion, angetippt mit Leserecht, samt Display-Ausnahme
// (test:tasks-page, "Riegel: ...").

// -------------------------------------------------------------------------
// Das Zustandszeichen darf nicht animieren
//
// `check-pop` quittiert eine BERUEHRUNG. An einem `span`, den niemand antippen
// kann, liefe sie bei jedem Neuzeichnen der Liste los und behauptete ein
// Abhaken, das gerade nicht stattfand.
//
// GEPRUEFT WIRD DIE KASKADE, NICHT DER TEXT. Der erste Anlauf schrieb
// `animation: none` in `.task-status-btn--static` und war wirkungslos:
// `.task-status-btn--done` traegt dieselbe Spezifitaet (0,1,0) und steht
// WEITER UNTEN, gewinnt also nach Quellreihenfolge (Review zu PR #1252). Ein
// Textguard haette die Zeile gefunden und gruen gemeldet. Die
// Kaskade fragt stattdessen, was am Ende wirklich gilt - und
// faellt damit auch, wenn jemand den Fehler auf einem anderen Weg wieder
// einbaut. (Seit R8 misst das die geteilte Kaskade aus css-cascade.js.)
// -------------------------------------------------------------------------

// R18: die Quittung haengt gar nicht mehr am Stylesheet. `acknowledgeCheck`
// (utils/tactile.ts) startet sie im Klick-Handler des Knopfs; das Zeichen ist ein
// `span` ohne `data-action` und erreicht den Handler nie. KEINE Kombination der
// Zustandsklassen traegt eine Animation - gemessen an jeder gezeichneten Form
// (Knopf, Zeichen mit Leserecht und am Display, erledigt und offen) in
// test:display-task-entry-points, der Start im Handler in test:tasks-page.

// -------------------------------------------------------------------------
// Und das Zeichen reagiert auf Ueberfahren gar nicht
//
// Die erste Fassung schrieb dem Zeichen eine eigene Hover-FARBE zu. Mit
// (0,2,1) schlug die den Zustandsring (`--done::after`, (0,1,1)): beim
// Ueberfahren wurde der gruene Ring einer erledigten Aufgabe grau. Das ist
// dieselbe Falle wie bei `check-pop`, nur in die andere Richtung - zu viel
// Spezifitaet statt zu wenig. Jetzt nimmt die Hover-Regel das Zeichen aus,
// statt gegen es anzuschreiben (Review zu PR #1252).
// -------------------------------------------------------------------------

/** Die Aufgabenkaskade in Ladereihenfolge (index.html: list-row.css vor dem Seitenblatt). */
const AUFGABEN_KASKADE = stylesheet('../public/styles/tasks.css', ['list-row.css', 'tasks.css']
  .map((f) => readFileSync(new URL(`../public/styles/${f}`, import.meta.url), 'utf8')).join('\n'));
/** Was am gezeichneten Element gilt, ruhend oder unter dem Zeiger. */
const ringFarbe = (/** @type {any} */ el, zeiger = false) => AUFGABEN_KASKADE.value(el, 'border-color',
  { env: DESKTOP, pseudo: 'after', state: zeiger ? new Map([[el, new Set(['hover'])]]) : undefined });
/** Die Karte, gezeichnet mit dem gegebenen Aufgabenrecht (je Aufruf frisch: die Kaskade merkt sich Werte je Element). */
const karteMit = (/** @type {string} */ recht, /** @type {any} */ aufgabe) => withAccess({ tasks: recht }, () => markupOf(tasks.renderTaskCard(aufgabe)));

test('das Zustandszeichen reagiert nicht auf Ueberfahren, und der Ring behaelt seine Farbe', () => {
  // Der Ring samt Einladung steht seit R16 geteilt in list-row.css
  // (`.check-ring`), der Zustand weiter in tasks.css - gemessen wird die
  // Kaskade am gezeichneten Zeichen (Leserecht) und am Knopf (Schreibrecht).
  for (const [name, status, ruhend] of [['erledigt', 'done', token('--color-success')], ['in Arbeit', 'in_progress', token('--color-warning')]]) {
    const aufgabe = { id: 7, title: 'Tisch decken', status, visibility: 'all', subtasks: [] };
    const zeichen = elementOf(karteMit('read', aufgabe), 'span.task-status-btn--static');
    assert.equal(ringFarbe(zeichen), ruhend, `${name}: der Ring traegt die Farbe des Zustands`);
    assert.equal(ringFarbe(elementOf(karteMit('read', aufgabe), 'span.task-status-btn--static'), true), ruhend,
      `${name}: unter dem Zeiger behaelt das Zeichen sie - keine Hover-Regel trifft es`);
  }
  // Der bedienbare Knopf behaelt seine Hover-Reaktion.
  const aufgabe = { id: 7, title: 'Tisch decken', status: 'done', visibility: 'all', subtasks: [] };
  const knopf = elementOf(karteMit('write', aufgabe), 'button.task-status-btn');
  assert.notEqual(ringFarbe(knopf, true), ringFarbe(elementOf(karteMit('write', aufgabe), 'button.task-status-btn')),
    'der Knopf laedt unter dem Zeiger ein');
});

/** Was an `el` ruhend und unter dem Zeiger gilt, in der Kaskade der ganzen Seite. */
const unterZeiger = (/** @type {any} */ css, /** @type {any} */ el, /** @type {string} */ prop, /** @type {any} */ opts = {}) => {
  const env = within(css, DESKTOP);
  return {
    ruhend: css.value(el, prop, { env, ...opts }),
    zeiger: css.value(el, prop, { env, ...opts, state: new Map([[el, new Set(['hover'])]]) }),
  };
};

test('und an der Zeile der Leseansicht - dort war es nur noch nicht schaedlich', () => {
  // DIE DRITTE STELLE MIT DEMSELBEN ZEICHEN, gezeichnet mit Lese- und Schreibrecht.
  const zeile = (/** @type {string} */ recht, /** @type {string} */ sel) => elementOf(withAccess({ tasks: recht }, () => nodesMarkup([detail.subtaskListNode(
    { id: 7, title: 'Tisch decken', status: 'open', created_by: 1, subtasks: [{ id: 71, title: 'Teller', status: 'done' }] }, {})])), sel);
  const css = appCss('tasks.css');
  const zeichen = unterZeiger(css, zeile('read', '.detail-subtask--static'), 'background-color');
  assert.equal(zeichen.zeiger, zeichen.ruhend, 'das Zeichen reagiert nicht');
  const knopf = unterZeiger(css, zeile('write', 'button.detail-subtask'), 'background-color');
  assert.notEqual(knopf.zeiger, knopf.ruhend, 'die bedienbare Zeile reagiert weiter');
});

test('dasselbe an der Teilaufgabe - dort seit #1209', () => {
  // Seit R23 (D7) traegt die Teilaufgabe denselben Ring (`.check-ring--sm`).
  const aufgabe = { id: 7, title: 'Tisch decken', status: 'open', visibility: 'all', subtasks: [{ id: 71, title: 'Teller', status: 'done' }], subtask_total: 1, subtask_done: 1 };
  const zeichen = () => elementOf(karteMit('read', aufgabe), '.subtask-item__checkbox--static');
  assert.equal(ringFarbe(zeichen()), token('--color-success'));
  assert.equal(ringFarbe(zeichen(), true), token('--color-success'), 'unter dem Zeiger bleibt der Zustand');
  const knopf = () => elementOf(karteMit('write', aufgabe), 'button.subtask-item__checkbox');
  assert.notEqual(ringFarbe(knopf(), true), ringFarbe(knopf()), 'der bedienbare Knopf laedt ein');
});

// -------------------------------------------------------------------------
// Die Leseansicht - der zweite Einstieg in dieselbe Aufgabe
// -------------------------------------------------------------------------

test('Markdown-Renderer: drei Formen des Kaestchens, und sie schliessen sich aus', () => {
  const text = '- [x] Muell\n- [ ] Spuelen';
  const live = renderMarkdownLight(text, { checklist: { interactive: true, toggleLabel: 'um' } });
  assert.match(live, /<button[^>]*role="checkbox"[^>]*aria-checked="true"/, 'Bedienelement');

  // Dekoration: sichtbar, aber fuer Hilfstechnik gar nicht da.
  const deko = renderMarkdownLight(text, {});
  assert.match(deko, /<span class="note-md-box" aria-hidden="true">/);

  // Zeichen: kein Bedienelement, aber der Zustand steht drin.
  const zeichen = renderMarkdownLight(text, {
    checklist: { stateLabels: { checked: 'erledigt', unchecked: 'offen' } },
  });
  assert.doesNotMatch(zeichen, /<button/, 'nichts, was zum Tippen einlaedt');
  assert.doesNotMatch(zeichen, /aria-hidden/, 'und nichts, was die Auskunft verschweigt');
  assert.match(zeichen, /role="img" aria-label="Muell: erledigt"/);
  assert.match(zeichen, /role="img" aria-label="Spuelen: offen"/);

  // `interactive` schlaegt `stateLabels` - ein Kaestchen ist entweder das eine
  // oder das andere, nie beides.
  const beides = renderMarkdownLight(text, {
    checklist: { interactive: true, toggleLabel: 'um', stateLabels: { checked: 'erledigt', unchecked: 'offen' } },
  });
  assert.match(beides, /<button[^>]*role="checkbox"/);
  assert.doesNotMatch(beides, /role="img"/);
});

test('Beschreibungs-Checkliste: bedienbar mit Schreibrecht, Zeichen ohne', () => {
  // GEMESSEN WIRD, WAS DER AUFRUFER DEM RENDERER UEBERGIBT, nicht dessen
  // Ausgabe: der Test-Loader stubbt `/utils/html.js`, und ein Test gegen die
  // Ausgabe des Stubs pruefte den Stub. Welches Markup aus welcher Option
  // entsteht, steht im Test darueber - dort gegen die ECHTE Funktion.
  const task = aufgabe({ description: '- [x] Muell rausbringen\n- [ ] Spuelmaschine' });
  const gesehen = [];
  globalThis.__renderMarkdownLight = (text, optionen) => { gesehen.push(optionen); return String(text); };
  try {
    withAccess({ tasks: 'write' }, () => {
      detail.descriptionNode(task);
      assert.equal(gesehen.at(-1).checklist.interactive, true,
        'mit Schreibrecht haengt der Haken am selben Weg wie bisher');
      assert.equal(gesehen.at(-1).checklist.stateLabels, undefined);
    });

    withAccess({ tasks: 'read' }, () => {
      const knoten = detail.descriptionNode(task);
      const optionen = gesehen.at(-1).checklist;
      // PATCH /tasks/:id/check verlangt Schreibrecht, und der Server kennt
      // dafuer keine Ausnahme - auch keine fuer ein Wandtablett.
      assert.notEqual(optionen.interactive, true, 'kein Bedienelement, das im 403 endet');
      // Und nicht die Dekorationsform: die ist aria-hidden, dann verloere ein
      // Nur-lesen-Nutzer die Auskunft selbst.
      assert.deepEqual(optionen.stateLabels, { checked: 'tasks.statusDone', unchecked: 'tasks.statusOpen' });
      // Der Klick-Weg wird gar nicht erst verdrahtet.
      assert.deepEqual([...knoten.listeners.keys()], []);
    });
  } finally {
    delete globalThis.__renderMarkdownLight;
  }
});

test('Teilaufgabe der Leseansicht: Knopf mit Schreibrecht, Zustandszeichen ohne', () => {
  const task = aufgabe({ subtasks: [{ id: 8, title: 'Tonne', status: 'done' }] });
  const ctx = { users: [], currentUserId: 1, isAdmin: false, categories: [], container: null, onChanged: () => {} };

  withAccess({ tasks: 'write' }, () => {
    const zeile = detail.subtaskListNode(task, ctx).children[0];
    assert.equal(zeile.localName, 'button');
    assert.equal(zeile.getAttribute('aria-pressed'), 'true', 'ein Knopf, der einen Zustand umschaltet');
    assert.match(zeile.getAttribute('aria-label'), /tasks\.subtaskMarkDone/);
  });

  withAccess({ tasks: 'read' }, () => {
    const zeile = detail.subtaskListNode(task, ctx).children[0];
    assert.equal(zeile.localName, 'span',
      'kein disabled-Knopf: .detail-subtask:disabled heisst in diesem Stylesheet "gerade unterwegs" (cursor: progress)');
    assert.equal(zeile.getAttribute('role'), 'img');
    assert.equal(zeile.getAttribute('aria-pressed'), null, 'nichts wird hier gedrueckt');
    assert.match(zeile.getAttribute('aria-label'), /^Tonne: tasks\.statusDone$/,
      'die Beschriftung nennt den ZUSTAND, nicht eine Handlung');
    assert.match(zeile.className, /detail-subtask--static/);
    // Und der Anlegen-Knopf darunter faellt ganz weg - er sagt nichts.
    assert.equal(detail.subtaskListNode(task, ctx).children.length, 1);
  });
});

// -------------------------------------------------------------------------
// Das Wandtablett: derselbe `tasks: read`, zwei benannte Ausnahmen (#1209)
//
// Ein Display bekommt seine Rechte aus DISPLAY_SCOPES und faellt damit unter
// genau dieselbe Modulregel wie ein Mensch mit Leserecht. Was es trotzdem darf,
// fuehrt der Server als benannte Routen. Ohne diese Tests waere die Regel oben
// still ueber das Tablett hinweggegangen - sie war vor dem Rebase auf #1245
// gruen und haette dem Geraet den Picker genommen.
// -------------------------------------------------------------------------

/** `tasks: read` UND ein Display-Konto - so sieht ein Wandtablett sich selbst. */
function amTablett(fn, { people = [{ id: 5, display_name: 'Lea', can_redeem: 1 }] } = {}) {
  const vorher = { user: tasks.state.user, displayPeople: tasks.state.displayPeople };
  tasks.state.user = { access_scope: 'display' };
  tasks.state.displayPeople = people;
  try {
    return withAccess({ tasks: 'read', rewards: 'read' }, fn);
  } finally {
    Object.assign(tasks.state, vorher);
  }
}

test('am Tablett bleibt die Personenauswahl - die Modulregel darf sie nicht mitreissen', () => {
  amTablett(() => {
    assert.notEqual(markupOf(tasks.renderDoerPicker(aufgabe(), false, false)), '',
      'sie ist der EINE erlaubte Schreibweg des Geraets; ohne sie haette das Tablett keinen Zweck');
  });
  // Und derselbe Leserecht-Stand ohne Display-Konto nimmt sie sehr wohl weg.
  tasks.state.users = [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Linus' }];
  try {
    withAccess({ tasks: 'read' }, () => {
      assert.equal(markupOf(tasks.renderDoerPicker(aufgabe(), false, false)), '');
    });
  } finally {
    tasks.state.users = [];
  }
});

test('am Tablett steht KEIN Statuszeichen neben dem Picker', () => {
  amTablett(() => {
    const html = markupOf(tasks.renderTaskCard(aufgabe()));
    assert.doesNotMatch(html, /task-status-btn--static/,
      'die Personenauswahl tritt dort an diese Stelle und traegt denselben Ring - ein Zeichen davor waere ein zweiter Kreis in derselben Zeile');
    assert.doesNotMatch(html, /data-action="toggle-status"/);
    assert.match(html, /data-action="pick-doer"/, 'der Weg zum Abhaken bleibt');
  });
  // Ohne Display-Konto ist genau dieses Zeichen die Auskunft, die bleiben muss.
  withAccess({ tasks: 'read' }, () => {
    assert.match(markupOf(tasks.renderTaskCard(aufgabe())), /task-status-btn--static/);
  });
});

test('am Tablett bleibt der Einloese-Knopf, wo der Server ihn erlaubt', () => {
  const vorher = { user: rewards.state.user, overview: rewards.state.overview, catalog: rewards.state.catalog, displayPeople: rewards.state.displayPeople };
  rewards.state.user = { access_scope: 'display' };
  rewards.state.overview = { me: null, balances: [mitglied()] };
  rewards.state.catalog = [{ id: 11, name: 'Kinoabend', cost: 100, is_active: 1 }];
  try {
    withAccess({ rewards: 'read' }, () => {
      rewards.state.displayPeople = [{ id: 3, can_redeem: 1 }];
      assert.match(markupOf(rewards.renderStandingRow(mitglied())), /rw-redeem-open/,
        'die Antwort kommt von /displays/people (can_redeem), nicht aus einer zweiten Regel hier');

      // Und sie folgt dem Server auch in die andere Richtung.
      rewards.state.displayPeople = [{ id: 3, can_redeem: 0 }];
      assert.doesNotMatch(markupOf(rewards.renderStandingRow(mitglied())), /rw-redeem-open/,
        'wem der Server das Einloesen verwehrt, dem bietet das Tablett es nicht an');
    });
  } finally {
    Object.assign(rewards.state, vorher);
  }
});

// -------------------------------------------------------------------------
// Belohnungen
// -------------------------------------------------------------------------

function mitBelohnungsstand(fn) {
  const vorher = { overview: rewards.state.overview, catalog: rewards.state.catalog, redemptions: rewards.state.redemptions, user: rewards.state.user };
  rewards.state.user = { role: 'admin' };
  rewards.state.overview = { me: 3, balances: [mitglied()], setup: { participantCount: 0, pointedTaskCount: 0, catalogCount: 0 } };
  rewards.state.catalog = [{ id: 11, name: 'Kinoabend', cost: 100, is_active: 1 }];
  rewards.state.redemptions = [{ id: 21, user_id: 3, user_name: 'Emma', reward_name: 'Kinoabend', cost: 100, status: 'pending' }];
  try {
    return fn();
  } finally {
    Object.assign(rewards.state, vorher);
  }
}

test('Punktestandzeile mit `rewards: read`: Saldo bleibt, Einlösen verschwindet', () => {
  mitBelohnungsstand(() => {
    withAccess({ rewards: 'write' }, () => {
      assert.match(markupOf(rewards.renderStandingRow(mitglied())), /rw-redeem-open/);
    });
    withAccess({ rewards: 'read' }, () => {
      const html = markupOf(rewards.renderStandingRow(mitglied()));
      assert.doesNotMatch(html, /rw-redeem-open/,
        'der Server hat für /rewards/redemptions keine Ausnahme wie /schedule/preferences - der POST endet im 403');
      // Die Auskunft selbst bleibt vollständig.
      assert.match(html, /Emma/);
      assert.match(html, /data-countup="120"/);
      assert.match(html, /role="progressbar"/);
      assert.match(html, /rw-standing__id/, 'der Weg in die Mitgliedsansicht bleibt');
    });
  });
});

test('Prämienkarte mit `rewards: read`: weder bearbeiten noch einlösen', () => {
  mitBelohnungsstand(() => {
    const praemie = { id: 11, name: 'Kinoabend', cost: 100, is_active: 1 };
    withAccess({ rewards: 'write' }, () => {
      const html = markupOf(rewards.renderRewardCard(praemie));
      assert.match(html, /data-edit="11"/);
      assert.match(html, /data-redeem-item="11"/);
    });
    withAccess({ rewards: 'read' }, () => {
      const html = markupOf(rewards.renderRewardCard(praemie));
      assert.doesNotMatch(html, /data-edit="11"/);
      assert.doesNotMatch(html, /data-redeem-item="11"/);
      assert.match(html, /Kinoabend/, 'was es gibt und was es kostet, bleibt lesbar');
      assert.match(html, /rewards\.pointsUnit/);
    });
  });
});

test('Offene Anfragen mit `rewards: read`: die Liste bleibt, die Entscheidung fällt weg', () => {
  mitBelohnungsstand(() => {
    withAccess({ rewards: 'write' }, () => {
      const html = markupOf(rewards.renderPendingPanel());
      assert.match(html, /data-decide="fulfill"/);
      assert.match(html, /data-decide="reject"/);
    });
    withAccess({ rewards: 'read' }, () => {
      const html = markupOf(rewards.renderPendingPanel());
      assert.doesNotMatch(html, /data-decide=/,
        'genehmigen, ablehnen und abbrechen sind reine Handlungen');
      assert.doesNotMatch(html, /rw-pending__actions/,
        'der Flex-Behaelter geht mit: eine leere Box mit gap waere eine Spalte fuer nichts');
      assert.match(html, /Kinoabend/, 'DASS eine Anfrage offen ist, bleibt eine Auskunft');
      assert.match(html, /rw-pending__title/);
    });
  });
});

test('Ersteinrichtung mit `rewards: read`: keine Aufforderung, die ins 403 führt', () => {
  mitBelohnungsstand(() => {
    withAccess({ rewards: 'write' }, () => {
      assert.match(markupOf(rewards.renderSetupHints()), /data-setup="participants"/);
    });
    withAccess({ rewards: 'read' }, () => {
      assert.equal(markupOf(rewards.renderSetupHints()), '',
        'alle drei Schritte legen etwas an');
    });
  });
});

// Taschengeld (#1734): der Geld-Saldo ist ein Zustand, Abheben/Einzahlen/
// Buchen/Plan sind Handlungen. WER ein Konto sieht, entscheidet der Server -
// hier steht nur, was die Seite aus der Antwort macht.
function mitTaschengeld(fn, { role = 'member', me = 3, former = false } = {}) {
  const vorher = { overview: rewards.state.overview, user: rewards.state.user, money: rewards.state.money, redemptions: rewards.state.redemptions };
  rewards.state.user = { role };
  rewards.state.overview = { me, balances: [] };
  // DER HAUSHALT FUEHRT INZWISCHEN YEN, das Konto wurde in EUR eroeffnet (#1734):
  // jede Zahl unten muss aus der Waehrung des KONTOS kommen. Kaeme sie aus der
  // des Haushalts, staende "7.731 JPY" da und kein "77,31".
  const EUR = { currency: 'EUR', minor_unit: 2 };
  rewards.state.money = {
    currency: 'JPY', minor_unit: 0,
    accounts: [{ id: 3, display_name: 'Emma', balance_minor: 7731, former, ...EUR, plan: { amount_minor: 500, ...EUR, frequency: 'weekly', anchor_day: 5, next_run_date: '2026-10-09', paused: false } }],
    candidates: role === 'admin' ? [{ id: 4, display_name: 'Leo' }] : [],
  };
  rewards.state.redemptions = [{ id: 31, user_id: 3, user_name: 'Emma', kind: 'withdrawal', reward_name: 'withdrawal', cost: 421, ...EUR, user_balance: 7731, status: 'pending' }];
  // Wie bei withAccess oben: ein `finally` um ein Promise feuert am ersten
  // `await`. Ein async Aufrufer bekaeme den Zustand mitten im Test weggeraeumt.
  const restore = () => Object.assign(rewards.state, vorher);
  let result;
  try {
    result = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (typeof result?.then === 'function') return result.finally(restore);
  restore();
  return result;
}

test('Taschengeld mit `rewards: read`: der Stand bleibt, Abheben und Einzahlen verschwinden', () => {
  mitTaschengeld(() => {
    withAccess({ rewards: 'write' }, () => {
      const html = markupOf(rewards.renderMoneySection());
      assert.match(html, /data-money-request="withdrawal"/);
      assert.match(html, /data-money-request="deposit"/);
      assert.doesNotMatch(html, /data-money-book|data-money-plan|rw-money-setup/, 'ein Kind bucht nicht und plant nicht');
    });
    withAccess({ rewards: 'read' }, () => {
      const html = markupOf(rewards.renderMoneySection());
      assert.doesNotMatch(html, /data-money-request=/, 'der POST endete im 403 - wie beim Einloesen');
      assert.doesNotMatch(html, /rw-standing__actions/, 'der leere Behaelter geht mit');
      assert.match(html, /Emma/);
      assert.match(html, /77[.,]31/, 'der Saldo bleibt lesbar');
      assert.match(html, /rewards\.money\.planWeekly/, 'und der Plan auch');
      assert.match(html, /data-money-member="3"/, 'der Weg in den Verlauf bleibt');
    });
  });
});

test('Taschengeld: das eigene Konto traegt die Anfrage-Knoepfe, ein fremdes nie', () => {
  // Der Server schickt einem Kind kein fremdes Konto. Kaeme doch eines an,
  // haengt an ihm trotzdem kein Knopf: die Anfrage gilt immer der eigenen Person.
  mitTaschengeld(() => {
    withAccess({ rewards: 'write' }, () => {
      assert.doesNotMatch(markupOf(rewards.renderMoneySection()), /data-money-request=|data-money-book=/);
    });
  }, { me: 9 });
});

test('Taschengeld fuer Eltern: buchen, planen, einrichten - und mit `rewards: read` nichts davon', () => {
  mitTaschengeld(() => {
    withAccess({ rewards: 'write' }, () => {
      const html = markupOf(rewards.renderMoneySection());
      assert.match(html, /data-money-book="3"/);
      assert.match(html, /data-money-plan="3"/);
      assert.match(html, /rw-money-setup/, 'Leo hat noch kein Konto');
      assert.doesNotMatch(html, /data-money-request=/, 'Eltern buchen direkt, sie stellen keine Anfrage');
    });
    withAccess({ rewards: 'read' }, () => {
      const html = markupOf(rewards.renderMoneySection());
      assert.doesNotMatch(html, /data-money-book|data-money-plan|rw-money-setup/);
      assert.match(html, /77[.,]31/);
    });
  }, { role: 'admin', me: 1 });
});

test('Taschengeld: ein ehemaliges Konto traegt das Zeichen und genau eine Handlung - auszahlen', () => {
  const vorher = globalThis.__openModal;
  const dialoge = [];
  globalThis.__openModal = (options) => { dialoge.push(options); };
  try {
    mitTaschengeld(() => {
      withAccess({ rewards: 'write' }, () => {
        const html = markupOf(rewards.renderMoneySection());
        assert.match(html, /settings\.memberFormerBadge/, 'als ehemalig gekennzeichnet');
        assert.match(html, /data-money-book="3"/, 'abbuchen geht');
        assert.match(html, /rewards\.money\.debit/);
        assert.doesNotMatch(html, /rewards\.money\.book[^a-zA-Z]/, 'nicht "Buchen": gutschreiben gibt es nicht mehr');
        assert.doesNotMatch(html, /data-money-plan|data-money-request/, 'kein Plan, keine Anfrage');
        assert.match(html, /77[.,]31/, 'das Restguthaben steht da');

        rewards.openMoneyPlanModal(3);
        assert.equal(dialoge.length, 0, 'der Plan-Dialog oeffnet fuer ein ehemaliges Konto nicht');
        rewards.openMoneyBookModal(3);
        assert.equal(dialoge.length, 1);
        assert.match(mountedMarkup(dialoge[0]), /type="hidden" id="rw-money-direction" value="debit"/, 'der Dialog bucht nur ab');
        assert.doesNotMatch(mountedMarkup(dialoge[0]), /value="credit"/);
      });
      withAccess({ rewards: 'read' }, () => {
        const html = markupOf(rewards.renderMoneySection());
        assert.doesNotMatch(html, /data-money-book/, 'nur-lesen: auch das Auszahlen ist eine Handlung');
        assert.match(html, /settings\.memberFormerBadge/);
      });
    }, { role: 'admin', me: 1, former: true });
    // Ein aktives Konto bietet weiter beides.
    mitTaschengeld(() => withAccess({ rewards: 'write' }, () => {
      dialoge.length = 0;
      rewards.openMoneyBookModal(3);
      assert.match(mountedMarkup(dialoge[0]), /value="credit"/);
      assert.doesNotMatch(markupOf(rewards.renderMoneySection()), /settings\.memberFormerBadge/);
    }), { role: 'admin', me: 1 });
  } finally {
    globalThis.__openModal = vorher;
  }
});

test('Taschengeld: Konto eroeffnen ist ein eigener Dialog, und schliessen laesst sich nur, was der Server leer nennt', async () => {
  const vorher = globalThis.__openModal;
  const dialoge = [];
  globalThis.__openModal = (options) => { dialoge.push(options); };
  try {
    await mitTaschengeld(async () => {
      withAccess({ rewards: 'write' }, () => {
        // Eroeffnen: die Mitglieder ohne Konto, kein Betrag, kein Plan.
        rewards.openMoneyAccountModal();
        assert.equal(dialoge.length, 1);
        assert.match(mountedMarkup(dialoge[0]), /id="rw-account-member"/);
        assert.match(mountedMarkup(dialoge[0]), /<option value="4">Leo<\/option>/);
        assert.match(mountedMarkup(dialoge[0]), /rewards\.money\.openAccount/);
        assert.doesNotMatch(mountedMarkup(dialoge[0]), /rw-money-amount|rw-plan-frequency/, 'ein Konto braucht weder Betrag noch Plan');

        // Schliessen: nur am leeren Konto.
        assert.doesNotMatch(markupOf(rewards.renderMoneySection()), /data-money-close/, 'mit Guthaben und Plan: kein Schliessen');
        rewards.state.money.accounts[0] = { ...rewards.state.money.accounts[0], balance_minor: 0, plan: null, closable: true };
        assert.match(markupOf(rewards.renderMoneySection()), /data-money-close="3"/);
      });
      withAccess({ rewards: 'read' }, () => {
        assert.doesNotMatch(markupOf(rewards.renderMoneySection()), /data-money-close|rw-money-setup/, 'nur-lesen: weder eroeffnen noch schliessen');
        dialoge.length = 0;
        rewards.openMoneyAccountModal();
        assert.equal(dialoge.length, 0);
      });

      // Zwischen Anzeige und Klick ging eine Anfrage ein: der Server weist ab,
      // die Seite sagt es in ihrer Sprache und laedt neu.
      await withAccess({ rewards: 'write' }, () => mitSeitenSonde(async (sonde) => {
        globalThis.__apiStub = { delete: async () => { throw Object.assign(new Error('Only an empty account can be closed'), { data: { reason: 'money_account_not_empty' } }); } };
        await assert.doesNotReject(rewards.closeMoneyAccount(rewards.state.money.accounts[0]));
        assert.equal(sonde.gefragt.length, 2, 'die Rueckfrage und die Absage');
        assert.match(sonde.gefragt[0], /rewards\.money\.confirmCloseAccount/);
        assert.match(sonde.gefragt[1], /rewards\.money\.accountNotEmpty/);
        assert.equal(sonde.reloads, 1);
        const calls = [];
        globalThis.__apiStub = { delete: async (path) => { calls.push(path); return { ok: true }; } };
        await rewards.closeMoneyAccount(rewards.state.money.accounts[0]);
        assert.deepEqual(calls, ['/rewards/money/accounts/3']);
      }));
    }, { role: 'admin', me: 1 });
    // Das Kind selbst schliesst nichts und eroeffnet nichts.
    mitTaschengeld(() => withAccess({ rewards: 'write' }, () => {
      rewards.state.money.accounts[0] = { ...rewards.state.money.accounts[0], balance_minor: 0, plan: null, closable: true };
      assert.doesNotMatch(markupOf(rewards.renderMoneySection()), /data-money-close|rw-money-setup/);
      dialoge.length = 0;
      rewards.openMoneyAccountModal();
      assert.equal(dialoge.length, 0);
    }));
  } finally {
    globalThis.__openModal = vorher;
  }
});

test('Taschengeld: ohne Antwort oder ohne Konto steht kein leerer Abschnitt da', () => {
  mitTaschengeld(() => {
    withAccess({ rewards: 'write' }, () => {
      rewards.state.money = null;
      assert.equal(markupOf(rewards.renderMoneySection()), '', 'ohne Antwort: kein Abschnitt (auch am Wandtablett)');
      rewards.state.money = { currency: 'EUR', minor_unit: 2, accounts: [], candidates: [] };
      assert.equal(markupOf(rewards.renderMoneySection()), '', 'ein Kind ohne Konto sieht keine Ueberschrift ueber nichts');
    });
  });
});

test('Taschengeld ohne Konto: wer eines eroeffnen kann, liest im selben Traeger, wofuer der Abschnitt da ist (#1774)', () => {
  mitTaschengeld(() => {
    withAccess({ rewards: 'write' }, () => {
      const kandidaten = [{ id: 4, display_name: 'Leo' }];
      rewards.state.money = { currency: 'EUR', minor_unit: 2, accounts: [], candidates: kandidaten };
      const leer = markupOf(rewards.renderMoneySection());
      assert.match(leer, /<ul class="row-carrier rw-standings"><li class="list-row rw-money-empty"><p class="list-row__meta">rewards\.money\.empty<\/p><\/li><\/ul>/,
        'ein Satz im Zeilentraeger, kein nacktes Ende unter der Ueberschrift');
      assert.match(leer, /rw-money-setup/, 'die Handlung steht weiter im Kopf');
      // Mit einem Konto sieht der Abschnitt aus wie bisher: keine Erklaerung mehr.
      rewards.state.money = { currency: 'EUR', minor_unit: 2, candidates: kandidaten,
        accounts: [{ id: 3, display_name: 'Emma', balance_minor: 100, former: false, currency: 'EUR', minor_unit: 2, plan: null }] };
      const voll = markupOf(rewards.renderMoneySection());
      assert.doesNotMatch(voll, /rw-money-empty|rewards\.money\.empty/);
      assert.match(voll, /rw-standing/);
    });
    // nur-lesen: weder Handlung noch Satz - der Abschnitt entfaellt ganz
    withAccess({ rewards: 'read' }, () => {
      rewards.state.money = { currency: 'EUR', minor_unit: 2, accounts: [], candidates: [{ id: 4, display_name: 'Leo' }] };
      assert.equal(markupOf(rewards.renderMoneySection()), '');
    });
  }, { role: 'admin' });
});

test('eine Geld-Anfrage in der Liste: Betrag in Geld, nicht in Punkten - und nur-lesen ohne Entscheidung', () => {
  mitTaschengeld(() => {
    withAccess({ rewards: 'write' }, () => {
      const html = markupOf(rewards.renderPendingPanel());
      assert.match(html, /rewards\.money\.ledgerWithdrawal/, 'der Titel ist die Art der Anfrage, nicht der Marker aus der Datenbank');
      assert.match(html, /4[.,]21/);
      assert.doesNotMatch(html, /rewards\.pointsUnit/, '421 Cent sind keine 421 Punkte');
      assert.match(html, /77[.,]31/, 'wer entscheidet, liest das Guthaben daneben');
      assert.match(html, /data-decide="fulfill"/);
    });
    withAccess({ rewards: 'read' }, () => {
      assert.doesNotMatch(markupOf(rewards.renderPendingPanel()), /data-decide=/);
    });
  }, { role: 'admin', me: 1 });
});

// DIE NACHKOMMASTELLEN KOMMEN VOM SERVER (Review zu #1745). Der Plan-Dialog
// belegte sein Betragsfeld ueber `Intl` vor: fuer COP, HUF, IDR, IRR und PYG
// (CLDR 0 Stellen, ISO 4217 zwei) stand der Betrag hundertfach im Feld, und
// jedes Speichern verhundertfachte das Taschengeld. Gemessen wird der ganze
// Rundlauf - Server-Betrag -> Feld -> Pruefung -> Text an den Server ->
// Server-Betrag - mit dem ECHTEN Parser des Servers und fuer JEDE waehlbare
// Waehrung, nicht fuer drei Beispiele.
test('Taschengeld: ein Betrag ueberlebt den Rundlauf durch das Feld, in jeder waehlbaren Waehrung', async () => {
  const { CURRENCY_CODES } = await import('../public/shared/currency-codes.ts');
  const { minorUnit, parseMoneyToMinor } = await import('../server/services/split-expenses.js');
  const { toDecimalString, currencyFractionDigits } = await import('../public/utils/money.ts');
  assert.ok(CURRENCY_CODES.length >= 20, 'die Liste der Waehrungen ist da');
  const vorher = rewards.state.money;
  const abweichend = [];
  try {
    for (const currency of CURRENCY_CODES) {
      const digits = minorUnit(currency);
      if (digits !== currencyFractionDigits(currency)) abweichend.push(currency);
      // Das KONTO rechnet in `currency`; der Haushalt fuehrt inzwischen eine
      // andere Waehrung mit anderen Stellen (#1734). Jede Rechnung muss dem
      // Konto folgen.
      const household = digits === 0 ? { currency: 'KWD', minor_unit: 3 } : { currency: 'JPY', minor_unit: 0 };
      rewards.state.money = { ...household, accounts: [], candidates: [] };
      const account = { currency, minor_unit: digits };
      // Glatt, mit Nachkommastellen (wo die Waehrung welche hat), klein, gross.
      for (const minor of [5000 * 10 ** digits, 123456, 1, 10 ** 12]) {
        const field = rewards.minorToAmountInput(minor, account);
        assert.equal(rewards.moneyAmountProblem(field, account), null, `${currency} ${minor}: "${field}" ist speicherbar`);
        assert.equal(parseMoneyToMinor(toDecimalString(field), currency), minor,
          `${currency}: ${minor} steht als "${field}" im Feld und kommt als derselbe Betrag zurueck`);
        assert.equal(rewards.decimalToMinor(toDecimalString(field), account), minor, `${currency}: der Vergleich mit dem Guthaben rechnet gleich`);
      }
      // Eine Stelle mehr, als der Server annimmt, ist ein Grund am Feld.
      assert.equal(rewards.moneyAmountProblem(`1,${'1'.repeat(digits + 1)}`, account), 'precision', `${currency}: zu viele Stellen`);
      // Ohne Konto (ein neues wird eroeffnet) gilt die Waehrung des Haushalts.
      assert.equal(rewards.minorToAmountInput(1, undefined), rewards.minorToAmountInput(1, household));
    }
  } finally {
    rewards.state.money = vorher;
  }
  // Ohne diese Waehrungen maesse der Rundlauf den Fehler gar nicht.
  assert.ok(abweichend.includes('HUF') && abweichend.includes('IDR'),
    `die Probe braucht Waehrungen, bei denen Intl und ISO 4217 auseinandergehen (gefunden: ${abweichend.join(', ')})`);
});

test('rewards plan accepts an en-US keyboard comma and submits a decimal string (#2170)', async () => {
  const previous = { locale: globalThis.__formatLocale, modal: globalThis.__openModal, api: globalThis.__apiStub };
  globalThis.__formatLocale = 'en-US';
  try {
    await mitTaschengeld(() => withAccess({ rewards: 'write' }, async () => {
      let options;
      let submit;
      const writes = [];
      const fields = new Map();
      const panel = { querySelector(selector) {
        if (!fields.has(selector)) fields.set(selector, { value: '', checked: false, hidden: false,
          setAttribute() {}, removeAttribute() {}, addEventListener(type, fn) {
            if (selector === '#rw-plan-form' && type === 'submit') submit = fn;
          } });
        return fields.get(selector);
      } };
      panel.querySelector('#rw-plan-frequency').value = 'weekly';
      panel.querySelector('#rw-plan-weekday').value = '5';
      globalThis.__openModal = value => { options = value; };
      // Capture the request; a refused response keeps this test in the dialog.
      globalThis.__apiStub = { put: async (_path, body) => { writes.push(body); throw new Error('offline'); } };
      rewards.openMoneyPlanModal(3);
      options.onSave(panel);
      assert.equal(rewards.moneyAmountProblem('12,50', { currency: 'EUR', minor_unit: 2 }), null);
      panel.querySelector('#rw-money-amount').value = '12,50';
      await submit({ preventDefault() {} });
      assert.equal(writes[0]?.amount, '12.50');
      panel.querySelector('#rw-money-amount').value = '12,5000';
      await submit({ preventDefault() {} });
      assert.equal(writes.length, 1, 'excess precision must not reach the API');
      assert.equal(panel.querySelector('#rw-money-error').hidden, false);
    }), { role: 'admin', me: 1 });
  } finally {
    if (previous.locale === undefined) delete globalThis.__formatLocale;
    else globalThis.__formatLocale = previous.locale;
    globalThis.__openModal = previous.modal;
    globalThis.__apiStub = previous.api;
  }
});

test('Taschengeld: der Plan-Dialog eines Forint-Haushalts zeigt 5000, nicht 500000', () => {
  const vorher = rewards.state.money;
  try {
    rewards.state.money = { currency: 'HUF', minor_unit: 2, accounts: [], candidates: [] };
    assert.equal(rewards.minorToAmountInput(500000), '5000');
    assert.equal(rewards.minorToAmountInput(500050), '5000,50', 'ein Betrag mit Filler bleibt, wie er gespeichert ist');
    rewards.state.money = { currency: 'EUR', minor_unit: 2, accounts: [], candidates: [] };
    assert.equal(rewards.minorToAmountInput(500), '5,00');
    rewards.state.money = { currency: 'JPY', minor_unit: 0, accounts: [], candidates: [] };
    assert.equal(rewards.minorToAmountInput(500), '500');
    rewards.state.money = { currency: 'KWD', minor_unit: 3, accounts: [], candidates: [] };
    assert.equal(rewards.minorToAmountInput(1234), '1,234');
  } finally {
    rewards.state.money = vorher;
  }
});

test('Taschengeld: der Plan-Dialog selbst belegt das Feld mit dem Betrag, den der Server gespeichert hat', () => {
  // Der Helfer oben kann stimmen und der Dialog trotzdem an ihm vorbei rechnen:
  // gelesen wird deshalb das Feld, das der Dialog baut.
  const vorher = { money: rewards.state.money, user: rewards.state.user, open: globalThis.__openModal };
  const dialoge = [];
  globalThis.__openModal = (options) => { dialoge.push(options); };
  try {
    rewards.state.user = { role: 'admin' };
    withAccess({ rewards: 'write' }, () => {
      for (const [currency, minor_unit, stored, shown] of [['HUF', 2, 500000, '5000'], ['IDR', 2, 15000000, '150000'], ['EUR', 2, 500, '5,00'], ['JPY', 0, 500, '500'], ['KWD', 3, 1500, '1,500']]) {
        // Der Haushalt fuehrt eine ANDERE Waehrung als das Konto.
        const household = minor_unit === 0 ? { currency: 'KWD', minor_unit: 3 } : { currency: 'JPY', minor_unit: 0 };
        rewards.state.money = {
          ...household, candidates: [],
          accounts: [{ id: 3, display_name: 'Emma', balance_minor: 0, currency, minor_unit, plan: { amount_minor: stored, currency, minor_unit, frequency: 'weekly', anchor_day: 5, next_run_date: '2026-10-09', paused: false } }],
        };
        dialoge.length = 0;
        rewards.openMoneyPlanModal(3);
        assert.equal(dialoge.length, 1, `${currency}: der Dialog oeffnet`);
        const value = mountedMarkup(dialoge[0]).match(/id="rw-money-amount"[^>]*value="([^"]*)"/)?.[1];
        assert.equal(value, shown, `${currency}: ${stored} kleinste Einheiten stehen als "${shown}" im Feld`);
        assert.match(mountedMarkup(dialoge[0]), new RegExp(`\\(${currency}\\)`), `${currency}: das Feld nennt die Waehrung des Kontos, nicht die des Haushalts`);
      }
    });
  } finally {
    rewards.state.money = vorher.money;
    rewards.state.user = vorher.user;
    globalThis.__openModal = vorher.open;
  }
});

/** Zaehlt, wie oft die Seite sich neu laden will (`refreshActiveTab` sucht ihren Traeger). */
async function mitSeitenSonde(fn) {
  const vorher = { document: globalThis.document, api: globalThis.__apiStub, confirm: globalThis.__confirmModal };
  const sonde = { reloads: 0, gefragt: [] };
  globalThis.document = /** @type {any} */ ({
    querySelector: (sel) => { if (sel === '.rewards-page') sonde.reloads += 1; return null; },
    getElementById: () => null,
    body: /** @type {HTMLElement} */ (/** @type {unknown} */ ({})),
  });
  globalThis.__confirmModal = async (text) => { sonde.gefragt.push(text); return true; };
  try {
    return await fn(sonde);
  } finally {
    globalThis.document = vorher.document;
    globalThis.__apiStub = vorher.api;
    globalThis.__confirmModal = vorher.confirm;
  }
}

test('Taschengeld: scheitert "Plan beenden", sagt die Seite es - keine unbehandelte Rejection', async () => {
  await mitTaschengeld(() => withAccess({ rewards: 'write' }, () => mitSeitenSonde(async (sonde) => {
    globalThis.__apiStub = { delete: async () => { throw Object.assign(new Error('Server nicht erreichbar'), { status: 503 }); } };
    await assert.doesNotReject(rewards.removeMoneyPlan({ id: 3, display_name: 'Emma' }),
      'das Formular ist schon zu - der Fehler darf nicht ins Leere fallen');
    // #1909: der Satz der App, nie der Text des Wurfs.
    assert.deepEqual(sonde.gefragt, ['common.errorGeneric'], 'die Meldung steht in einem Dialog');
    assert.equal(sonde.reloads, 1, 'und die Liste zeigt danach, was gilt');

    // Schon beendet (eine andere Person war schneller): erledigt, kein Dialog.
    sonde.gefragt.length = 0;
    globalThis.__apiStub = { delete: async () => { throw Object.assign(new Error('Plan not found.'), { status: 404, data: { error: 'Plan not found.', reason: 'rewards_money_plan_not_found' } }); } };
    await rewards.removeMoneyPlan({ id: 3, display_name: 'Emma' });
    assert.deepEqual(sonde.gefragt, [], 'ein schon beendeter Plan ist kein Fehler');
    assert.equal(sonde.reloads, 2);

    sonde.gefragt.length = 0;
    const calls = [];
    globalThis.__apiStub = { delete: async (path) => { calls.push(path); return { ok: true }; } };
    await rewards.removeMoneyPlan({ id: 3, display_name: 'Emma' });
    assert.deepEqual(calls, ['/rewards/money/plans/3']);
    assert.deepEqual(sonde.gefragt, [], 'gelingt es, fragt niemand nach');
  })), { role: 'admin', me: 1 });
});

test('Taschengeld: reicht das Guthaben bei der Freigabe nicht mehr, laedt die Liste neu', async () => {
  await mitTaschengeld(() => withAccess({ rewards: 'write' }, () => mitSeitenSonde(async (sonde) => {
    globalThis.__apiStub = {
      patch: async () => { throw Object.assign(new Error('The balance no longer covers this withdrawal'), { data: { reason: 'insufficient_funds' } }); },
    };
    await rewards.decideRedemption(31, 'fulfill', null);
    assert.equal(sonde.gefragt.length, 1);
    assert.match(sonde.gefragt[0], /rewards\.money\.insufficientOnApprove/, 'der Satz ist uebersetzt, nicht der Servertext');
    assert.equal(sonde.reloads, 1, 'das Guthaben neben der Anfrage war der Stand von vor der Absage');

    // Ein anderer Fehler laesst die Liste stehen, wie bisher.
    sonde.reloads = 0;
    globalThis.__apiStub = { patch: async () => { throw new Error('kaputt'); } };
    await rewards.decideRedemption(31, 'fulfill', null);
    assert.equal(sonde.reloads, 0);
  })), { role: 'admin', me: 1 });
});

test('Geldbuchungen im Verlauf: was sie waren, steht in ihren Feldern', () => {
  mitTaschengeld(() => {
    assert.equal(rewards.moneyRowKind({ delta: 500, type: 'bonus', allowance_date: '2026-10-09' }), 'allowance');
    assert.equal(rewards.moneyRowKind({ delta: 2000, type: 'bonus', request_kind: 'deposit' }), 'deposit');
    assert.equal(rewards.moneyRowKind({ delta: -1234, type: 'redeem', request_kind: 'withdrawal' }), 'withdrawal');
    assert.equal(rewards.moneyRowKind({ delta: 300, type: 'bonus' }), 'credit');
    assert.equal(rewards.moneyRowKind({ delta: -300, type: 'adjust' }), 'debit');
    const html = markupOf(rewards.moneyLedgerRowHtml({ delta: -1234, currency: 'EUR', minor_unit: 2, type: 'redeem', request_kind: 'withdrawal', reason: '<b>Kino</b>', created_at: '2026-10-06T10:00:00Z' }));
    // Eine Zeile aus der Zeit vor einem Neuanfang traegt ihre eigene Waehrung.
    assert.match(markupOf(rewards.moneyLedgerRowHtml({ delta: 500, currency: 'KWD', minor_unit: 3, type: 'bonus', created_at: '2026-10-06T10:00:00Z' })), /0[.,]500/);
    assert.match(html, /12[.,]34/);
    assert.match(html, /rw-delta--neg/);
    assert.doesNotMatch(html, /<b>Kino<\/b>/, 'die Notiz des Kindes laeuft durch esc()');
  });
});

// -------------------------------------------------------------------------
// Kalender
//
// Kopf, Ansichten und Detailansicht bauen direkt ins DOM. Gemessen wird an der
// gezeichneten Seite, an den Optionen der Leseansicht und daran, was ein
// Anlege- oder Löschweg wirklich öffnet und sendet.
// -------------------------------------------------------------------------

test('calendar.readOnly() folgt dem Rechte-Store', () => {
  withAccess({ calendar: 'read' }, () => assert.equal(calendar.readOnly(), true));
  withAccess({ calendar: 'write' }, () => assert.equal(calendar.readOnly(), false));
  // birthdays und reminders laufen serverseitig auf dasselbe Modul; die Seite
  // fragt deshalb genau einen Schlüssel ab.
  withAccess({}, () => assert.equal(calendar.readOnly(), false, 'ohne Overrides fail-open wie überall'));
});

const TERMIN = { id: 7, title: 'Training', location: 'Halle 1', start_datetime: '2026-10-09T18:00', end_datetime: '2026-10-09T19:30', all_day: 0, created_by: 1, external_source: 'local', assigned_users: [] };
/** Was `fn` am Kalender oeffnet, fragt und sendet. @param {string} recht @param {() => unknown} fn */
async function amKalender(recht, fn) {
  const stand = { ...calendar.state };
  /** @type {{ dialoge: any[], ansichten: any[], gesendet: string[] }} */
  const spur = { dialoge: [], ansichten: [], gesendet: [] };
  const schreibt = (/** @type {string} */ art) => async (/** @type {string} */ pfad) => { spur.gesendet.push(`${art} ${pfad}`); return { data: {} }; };
  const zurueck = installGlobals({
    __apiStub: { get: async () => ({ data: [] }), post: schreibt('POST'), put: schreibt('PUT'), patch: schreibt('PATCH'), delete: schreibt('DELETE') },
    __openModal: (/** @type {any} */ o) => { spur.dialoge.push(o); },
    __openDetailView: (/** @type {any} */ o) => { spur.ansichten.push(o); },
    __undoStub: (/** @type {any} */ o) => { spur.gesendet.push('undo'); void o; },
  });
  try {
    await withAccess({ calendar: recht }, async () => { await fn(); await settle(20); });
  } finally {
    zurueck();
    Object.assign(calendar.state, stand);
    calendar.setContainerForTest(/** @type {any} */ (null));
  }
  return spur;
}

test('openEventModal() riegelt ALLE Anlegewege an einer Stelle ab', async () => {
  // Es gibt sieben Wege in dieses Formular; der Riegel sitzt dahinter.
  for (const mode of /** @type {const} */ (['create', 'edit'])) {
    const oeffnen = () => calendar.openEventModal({ mode, date: '2026-10-09', event: mode === 'edit' ? /** @type {any} */ (TERMIN) : null });
    assert.equal((await amKalender('read', oeffnen)).dialoge.length, 0, `${mode}: mit Leserecht geht kein Formular auf`);
    assert.equal((await amKalender('write', oeffnen)).dialoge.length, 1, `${mode}: mit Schreibrecht genau eines`);
  }
});

test('requestDeleteEvent() riegelt alle drei Serien-Löschwege ab', async () => {
  // Einzeltermin, lokale Serie (fragt nach der Reichweite), externe Serie (fragt nach der ganzen Reihe).
  const faelle = {
    einzeln: TERMIN,
    serie: { ...TERMIN, recurrence_rule: 'FREQ=WEEKLY', is_recurring_instance: 1, original_start: '2026-10-09T18:00' },
    extern: { ...TERMIN, recurrence_rule: 'FREQ=WEEKLY', is_recurring_instance: 1, external_source: 'google' },
  };
  for (const [name, termin] of Object.entries(faelle)) {
    const wirkung = async (/** @type {string} */ recht) => {
      let fragen = 0;
      const s = stage();
      calendar.setContainerForTest(/** @type {any} */ (s.doc.createElement('div')));
      const zurueck = installGlobals({ __confirmModal: async () => { fragen += 1; return true; }, __selectModal: async () => { fragen += 1; return null; } });
      try {
        const spur = await amKalender(recht, () => { void calendar.requestDeleteEvent(/** @type {any} */ (termin)); });
        return fragen + spur.dialoge.length + spur.gesendet.length;
      } finally { zurueck(); s.restore(); }
    };
    assert.equal(await wirkung('read'), 0, `${name}: mit Leserecht keine Frage und nichts gesendet`);
    assert.ok(await wirkung('write') > 0, `${name}: mit Schreibrecht laeuft der Loeschweg an`);
  }
});

test('Kalender: FAB und die Leerzustands-CTAs von Agenda und Monatsliste hängen an readOnly()', async () => {
  // Einen eigenen Kopfknopf gibt es nicht mehr (Re-Critique 2026-09-27, D3):
  // am Zeigergeraet dockt die Shell den FAB in den Kopf.
  const seite = async (/** @type {string} */ recht) => {
    const s = stage({ width: 1280 });
    const abbruch = new AbortController();
    const zurueck = installGlobals({ matchMedia: s.window.matchMedia, Event: PlainEvent });
    try {
      s.doc.body.insertAdjacentHTML('beforeend', '<main id="main-content"><div></div></main>');
      const container = /** @type {any} */ (s.doc.querySelector('#main-content > div'));
      await amKalender(recht, async () => {
        await calendarPage.render(container, { user: /** @type {any} */ ({ id: 1, role: 'member' }), signal: abbruch.signal });
        await settle(40);
      });
      const da = (/** @type {string} */ sel) => container.querySelectorAll(sel).length;
      const kopf = { seite: da('.calendar-page'), fab: da('#fab-new-event'), kopfknopf: da('#toolbar-new-btn') };
      const liste = s.doc.createElement('div');
      s.doc.body.append(liste);
      await amKalender(recht, () => {
        Object.assign(calendar.state, { today: '2026-10-09', cursor: '2031-03-01', events: [] });
        calendar.renderAgendaView(/** @type {any} */ (liste));
      });
      // Derselbe Anlegeweg in der Tagesliste unter dem Telefon-Monat.
      const monat = s.doc.createElement('div');
      s.doc.body.append(monat);
      await amKalender(recht, () => {
        Object.assign(calendar.state, { today: '2026-10-09', cursor: '2031-03-01', events: [] });
        monat.insertAdjacentHTML('beforeend', calendar.monthListHtml());
        calendar.renderMonthList(/** @type {any} */ (monat));
      });
      const tag = { tagLeer: monat.querySelectorAll('.month-list__empty').length, tagCta: monat.querySelectorAll('#month-list-cta').length };
      return { ...kopf, ...tag, leer: liste.querySelectorAll('#agenda-view .empty-state').length, cta: liste.querySelectorAll('#agenda-empty-cta').length };
    } finally {
      abbruch.abort();
      zurueck();
      s.restore();
    }
  };
  assert.deepEqual(await seite('write'), { seite: 1, fab: 1, kopfknopf: 0, tagLeer: 1, tagCta: 1, leer: 1, cta: 1 }, 'mit Schreibrecht genau ein Primaerknopf und beide CTAs');
  assert.deepEqual(await seite('read'), { seite: 1, fab: 0, kopfknopf: 0, tagLeer: 1, tagCta: 0, leer: 1, cta: 0 }, 'mit Leserecht faellt alles weg, der Leerzustand bleibt');
});

test('Kalender-Detailansicht: Löschen, Zurücksetzen und Bearbeiten fallen weg, die Karte bleibt', async () => {
  const abo = { ...TERMIN, external_source: 'ics', user_modified: 1 };
  const ansicht = async (/** @type {string} */ recht) => {
    const spur = await amKalender(recht, () => openEventDetail(/** @type {any} */ (abo)));
    assert.equal(spur.ansichten.length, 1, `${recht}: die Leseansicht geht auf`);
    const [o] = spur.ansichten;
    return {
      aktionen: o.actions.map((/** @type {any} */ a) => a.id),
      bearbeiten: Boolean(o.edit),
      karte: o.sections.filter((/** @type {any} */ z) => [z?.action].flat().some((a) => a?.id === 'detail-open-map')).length,
      // Reading shows the thread, writing adds the field (#3799).
      kommentarfeld: o.sections.filter((/** @type {any} */ z) => z?.icon === 'message-square').map((/** @type {any} */ z) => Boolean(z.node.querySelector('textarea'))),
    };
  };
  assert.deepEqual(await ansicht('read'), { aktionen: [], bearbeiten: false, karte: 1, kommentarfeld: [false] }, '"In Karte öffnen" schreibt nichts und gehört auch einem Nur-lesen-Nutzer');
  assert.deepEqual(await ansicht('write'), { aktionen: ['detail-delete', 'detail-ics-reset', 'detail-duplicate'], bearbeiten: true, karte: 1, kommentarfeld: [true] });
});

// -------------------------------------------------------------------------
// Die Begründung für das Ausblenden des Einlösens - am Server gemessen
// -------------------------------------------------------------------------

test('die Ausnahmen vom Modulrecht stehen am Server, und es sind genau zwei Sorten', async () => {
  // WOVON DIESE SEITE ABHÄNGT. Bekäme `/rewards/redemptions` eine
  // Niveau-Senkung wie `/schedule/preferences`, gehörte der Einlöse-Knopf
  // einem Menschen mit `rewards: read` zurück. Und verlöre ein Display seine
  // benannten Schreibrouten, gehörten Personenauswahl und Tablett-Einlösen
  // weg. Beides sind Entscheidungen, die anderswo fallen - dieser Test macht
  // die Kopplung sichtbar, statt sie zu erraten.
  //
  // Die Senkungen stehen seit #1290 in EINER Tabelle (`READ_LEVEL_WRITES` in
  // server/scopes.js), die beide Gates lesen - gemessen wird deshalb das
  // Urteil, nicht die Schreibweise der Funktion.
  const { READ_LEVEL_WRITES, sessionModuleAccessRequirement } = await import('../server/scopes.js');
  assert.equal(sessionModuleAccessRequirement('/schedule/preferences', 'PUT').access, 'read',
    'Gegenprobe: die Tabelle wird wirklich gelesen');
  for (const pfad of ['/rewards/redemptions', '/rewards/redemptions/1/approve', '/rewards/1/redeem', '/rewards']) {
    assert.equal(sessionModuleAccessRequirement(pfad, 'POST').access, 'write',
      `eine Senkung für ${pfad} hieße: der Einlöse-Knopf gehört in rewards.js zurück`);
  }
  assert.ok(!READ_LEVEL_WRITES.some((e) => /rewards/i.test(e.pattern)),
    'eine Senkung für /rewards hieße: der Einlöse-Knopf gehört in rewards.js zurück');

  // Die zweite Sorte: benannte Routen für ein gekoppeltes Gerät.
  assert.ok(DISPLAY_SCOPES.includes('tasks:read'),
    'ein Display liest Aufgaben - deshalb greift die Modulregel dieser Seite auf ihm überhaupt');
  assert.deepEqual([displayMayWrite('PATCH', '/tasks/1/status'), displayMayWrite('POST', '/rewards/redemptions')], [true, true],
    'und schreibt genau die Routen, die die Liste benennt');
  assert.equal(DISPLAY_WRITE_ROUTES.length, 2);
});

// -------------------------------------------------------------------------
// Die KREUZABHAENGIGKEIT: ein Dialog gehoert EINEM Modul, schreibt aber in ein
// zweites (#1253)
// -------------------------------------------------------------------------
//
// Alles oberhalb prueft das EIGENE Modul: `tasks: read` verbirgt die Knoepfe
// der Aufgabenseite. Hier geht es um den Fall, den das nicht abdeckt - der
// Aufgaben-Dialog stellt die Erinnerung ein, und Erinnerungen gehoeren dem
// KALENDER: `server/scopes.js` fuehrt die Praefixe `calendar`, `reminders` und
// `birthdays` unter EINEM Schluessel. Wer `tasks: write` und `calendar: read`
// traegt, stand deshalb vor einem Schalter, dessen Speichern serverseitig mit
// 403 endete: die Aufgabe war gespeichert, die Erinnerung nicht, und zu sehen
// bekam er nur eine Fehlermeldung. `applyModuleReadonly()` im Router kann das
// nicht sehen - es urteilt ueber das gerade offene Nav-Modul.
//
// Geprueft wird an BEIDEN Enden, weil der Riegel an beiden Enden sitzt: am
// Markup, das `renderModalContent()` wirklich erzeugt, und am GEFAHRENEN
// `handleFormSubmit()`, das die Erinnerungs-Anfrage dann unterlassen muss. Das
// zweite ist die Haelfte, die kein Textguard sehen kann - er liest einen
// Aufruf, nicht dessen Ausbleiben.

/**
 * Eine Zusicherung weiter unten nennt einen UTC-Zeitpunkt, der aus einer
 * Wanduhrzeit entsteht - der Wert haengt also an der Zone.
 *
 * Gefragt wird `process.env.TZ`, NICHT `Intl...resolvedOptions().timeZone`:
 * letzteres faellt ohne `TZ=` auf die SYSTEMZONE zurueck, und die ist auf dem
 * Entwicklungsrechner gerade Europe/Berlin. Ein verlorenes `TZ=` waere lokal
 * also gruen geblieben und erst in der CI (UTC) rot - genau der Fehler, den
 * diese Zeile ausschliessen soll. Nachgemessen: ohne `TZ=` meldet Intl
 * "Europe/Berlin" und `process.env.TZ` ist undefined.
 */
// Der Abschnitt hier ist der EINZIGE, der einen async Handler faehrt - alles
// oben ist synchron. Damit haengt er als einziger daran, dass `withAccess()`
// die Rechte auch ueber ein `await` haelt. Diese Zeile misst genau das, statt
// es dem Helfer zu glauben: ohne den Promise-Zweig dort steht nach dem ersten
// await wieder der fail-open-Standard `write`, und jede rechte-abhaengige
// Entscheidung NACH einem await waere still falsch statt rot.
test('withAccess haelt die Rechte auch ueber ein await', async () => {
  const gemessen = [];
  await withAccess({ tasks: 'write', calendar: 'read' }, async () => {
    gemessen.push(tasks.reminderAccess());
    await Promise.resolve();
    gemessen.push(tasks.reminderAccess());
  });
  assert.deepEqual(gemessen, ['read', 'read'], 'vor UND nach dem await');
  assert.equal(tasks.reminderAccess(), 'write', 'und danach ist wieder aufgeraeumt (fail-open)');
});

test('die Erinnerungs-Tests laufen in der Zone, auf die ihre Zeitpunkte festgenagelt sind', () => {
  assert.equal(
    process.env.TZ,
    'Europe/Berlin',
    'npm run test:module-readonly-ui setzt TZ=Europe/Berlin',
  );
});

const erinnerung = (over = {}) => ({
  id: 3, entity_type: 'task', entity_id: 7, remind_at: '2026-09-30T23:59:59', ...over,
});
const faelligeAufgabe = (over = {}) => aufgabe({
  due_date: '2026-10-01', priority: 'none', visibility: 'all',
  assigned_to: null, assigned_users: [], ...over,
});

/**
 * Der Erinnerungsabschnitt aus dem echten Dialog-Markup, oder '' .
 *
 * Gesucht wird der Tag-ANFANG, nicht der ganze Tag: der gesperrte Abschnitt
 * traegt `data-locked-due`, und ein wortwoertliches
 * `<div class="reminder-section">` fand ihn danach nicht mehr - die Suite
 * meldete "kein Abschnitt", wo einer stand. Ein Helfer, der am Markup nur eine
 * Schreibweise kennt, macht jede Zusicherung darueber blind.
 */
function reminderSection(html) {
  const start = html.search(/<div class="reminder-section"[\s>]/);
  if (start < 0) return '';
  const end = html.indexOf('<div id="task-form-error"', start);
  assert.ok(end > start, 'der Abschnitt endet vor der Fehlerzeile des Formulars');
  return html.slice(start, end);
}

/** Jedes Bedienelement des Abschnitts, mit seinem oeffnenden Tag. */
function reminderControls(section) {
  return [...section.matchAll(/<(input|select|textarea)\b[^>]*>/g)].map((m) => m[0]);
}

test('calendar: write laesst den Erinnerungsabschnitt unangetastet', () => {
  withAccess({ tasks: 'write', calendar: 'write' }, () => {
    const section = reminderSection(markupOf(tasks.renderModalContent({
      task: faelligeAufgabe(), users: [], reminder: erinnerung(),
    })));
    assert.ok(section, 'der Abschnitt steht im Dialog');
    assert.ok(reminderControls(section).length >= 4, 'Schalter, Vorlauf und die zwei eigenen Felder');
    for (const tag of reminderControls(section)) {
      assert.doesNotMatch(tag, /\sdisabled/, `kein Feld ist gesperrt: ${tag}`);
    }
    assert.doesNotMatch(section, /reminders\.readOnlyNotice/, 'kein Hinweis, wo es nichts zu erklaeren gibt');
  });
});

test('calendar: write zeigt den Abschnitt auch OHNE bestehende Erinnerung - dort wird ja angelegt', () => {
  withAccess({ tasks: 'write', calendar: 'write' }, () => {
    for (const task of [null, faelligeAufgabe()]) {
      const section = reminderSection(markupOf(tasks.renderModalContent({ task, users: [], reminder: null })));
      assert.ok(section, 'mit Schreibrecht ist der leere Schalter das Angebot, eine anzulegen');
      assert.equal(reminderControls(section).filter((tag) => /\sdisabled/.test(tag)).length, 0);
    }
  });
});

test('calendar: read sperrt JEDES Feld des Abschnitts und laesst die Erinnerung stehen', () => {
  withAccess({ tasks: 'write', calendar: 'read' }, () => {
    const section = reminderSection(markupOf(tasks.renderModalContent({
      task: faelligeAufgabe(), users: [], reminder: erinnerung(),
    })));
    assert.ok(section, 'eine bestehende Erinnerung IST Zustand und bleibt sichtbar');
    assert.match(section, /id="reminder-toggle"[^>]*\schecked/, 'der gespeicherte Stand steht weiter da');
    const tags = reminderControls(section);
    assert.ok(tags.length >= 4, 'der Abschnitt bringt seine Felder mit');
    // Die Regel, nicht die Aufzaehlung: ein spaeter dazugekommenes Feld ohne
    // `disabled` faellt hier auf, ohne dass diese Liste gepflegt werden muss.
    for (const tag of tags) {
      assert.match(tag, /\sdisabled/, `gesperrt gehoert auch: ${tag}`);
    }
    assert.match(section, /reminders\.readOnlyNotice/, 'der Dialog sagt, warum');
  });
});

// Die erste Fassung dieses Riegels sperrte den Abschnitt bei `read` immer -
// auch dort, wo es nichts zu sperren gab. Das widerspricht derselben
// Faustregel, mit der `none` begruendet ist: gesperrt wird ZUSTAND, und ein
// leerer Schalter ist keiner. Beide Wege dorthin stehen hier, weil sie
// verschiedene Ursachen haben: im Anlege-Dialog gibt es die Aufgabe noch
// nicht, an einer bestehenden Aufgabe hing nie eine Erinnerung.
test('calendar: read zeigt im ANLEGE-Dialog keinen Abschnitt - eine neue Aufgabe hat keinen Zustand', () => {
  withAccess({ tasks: 'write', calendar: 'read' }, () => {
    const html = markupOf(tasks.renderModalContent({ task: null, users: [], reminder: null }));
    assert.equal(reminderSection(html), '', 'kein gesperrter leerer Schalter');
    assert.doesNotMatch(html, /id="reminder-toggle"/);
    assert.doesNotMatch(html, /reminders\.readOnlyNotice/, 'auch kein Hinweis auf ein Feld, das es nicht gibt');
  });
});

test('calendar: read zeigt an einer Aufgabe OHNE Erinnerung keinen Abschnitt', () => {
  withAccess({ tasks: 'write', calendar: 'read' }, () => {
    const html = markupOf(tasks.renderModalContent({ task: faelligeAufgabe(), users: [], reminder: null }));
    assert.equal(reminderSection(html), '', 'nichts gespeichert heisst nichts zu zeigen');
    assert.doesNotMatch(html, /id="reminder-toggle"/);
  });
});

test('calendar: none entfernt den Abschnitt ganz - es gibt keinen Zustand zu zeigen', () => {
  withAccess({ tasks: 'write', calendar: 'none' }, () => {
    // BEIDE Lagen, und die zweite ist der eigentliche Test. Mit `reminder: null`
    // allein faellt diese Zeile auch dann noch richtig aus, wenn die Bedingung
    // zu `(none || read) && !reminder` verengt wird - nachgemessen: 51 von 51
    // blieben gruen. Dass eine Erinnerung hier nie ankommt, liegt allein daran,
    // dass `loadReminderForTask()` fuer `none` vorher abbiegt; das ist eine
    // Kopplung zwischen zwei Funktionen, keine Eigenschaft dieser hier.
    for (const reminder of [null, erinnerung()]) {
      const html = markupOf(tasks.renderModalContent({ task: faelligeAufgabe(), users: [], reminder }));
      assert.equal(reminderSection(html), '', 'kein Schalter, der nur einen 403 verspricht');
      assert.doesNotMatch(html, /id="reminder-toggle"/);
    }
  });
});

test('ohne geladene Rechte bleibt die Erinnerung bei Vollzugriff (fail-open wie permissions.js)', () => {
  clearPermissions();
  assert.equal(tasks.reminderAccess(), 'write');
  const section = reminderSection(markupOf(tasks.renderModalContent({
    task: faelligeAufgabe(), users: [], reminder: erinnerung(),
  })));
  for (const tag of reminderControls(section)) assert.doesNotMatch(tag, /\sdisabled/);
});

test('calendar: write haengt gar kein data-locked-due an - dort gibt es nichts zu bewachen', () => {
  withAccess({ tasks: 'write', calendar: 'write' }, () => {
    const section = reminderSection(markupOf(tasks.renderModalContent({
      task: faelligeAufgabe(), users: [], reminder: erinnerung(),
    })));
    assert.doesNotMatch(section, /data-locked-due/);
  });
});

test('das Markup nennt eine leere Faelligkeit auch leer - sonst sperrte der Riegel den Unschuldigen aus', () => {
  withAccess({ tasks: 'write', calendar: 'read' }, () => {
    const section = reminderSection(markupOf(tasks.renderModalContent({
      task: faelligeAufgabe({ due_date: null }), users: [], reminder: erinnerung(),
    })));
    // Read from the tree: lit's markup writes an empty value as a bare attribute.
    const [host] = select(parseHtml(section), '.reminder-section');
    assert.equal(host?.getAttribute('data-locked-due'), '', 'kein "null" und kein "undefined" im Attribut');
  });
});

// -------------------------------------------------------------------------
// Und das zweite Ende: der gefahrene Formular-Handler
// -------------------------------------------------------------------------

/** Ein Feld, wie der Handler es liest: `.value`, sonst nichts. */
const feld = (value = '') => ({ value: String(value) });

/**
 * Das Formular. Benannte Felder liegen direkt darauf (`form.title.value` -
 * genau wie im Browser), alles mit einem Selektor kommt ueber querySelector.
 */
function attrappenFormular({ byId = {}, ...named } = {}) {
  const form = { querySelector: (sel) => byId[sel] ?? null };
  for (const [name, value] of Object.entries(named)) form[name] = feld(value);
  return form;
}

/**
 * Fehlerzeile, Knopf und die versteckte Task-id - drei getElementById-Ziele.
 * `errorNode` liegt zusaetzlich offen: ob das Speichern ABGEBROCHEN hat, steht
 * nur dort, und ein Test, der nur die ausgebliebenen Anfragen zaehlt, koennte
 * einen stillen Abbruch nicht von einem geglueckten Speichern unterscheiden.
 */
function attrappenDokument(taskId = '') {
  const nodes = {
    'task-form-error': { hidden: true, textContent: '' },
    'task-submit-btn': { disabled: false, textContent: '', classList: { add() {}, remove() {} } },
    'task-id': feld(taskId),
  };
  return {
    getElementById: (id) => nodes[id] ?? null,
    documentElement: { lang: 'de', classList: { toggle() {}, add() {}, remove() {}, contains: () => false } },
    addEventListener() {},
    errorNode: nodes['task-form-error'],
  };
}

/**
 * Faehrt handleFormSubmit gegen einen Attrappen-Dialog und gibt zurueck, was an
 * den Server ging. `reminderChecked` ist der Stand des (bei `read` gesperrten)
 * Kaestchens - genau der Wert, den ein blindes Wiederholen erneut schicken
 * wuerde.
 *
 * Das globale `document` gehoert hier dem Mini-DOM aus installMiniDom(); es
 * wird nur fuer die Dauer des Aufrufs getauscht und danach zurueckgegeben,
 * sonst stehen die Markup-Tests darueber und das Aufraeumen unten ohne da.
 */
async function speichernUndAufrufeSammeln({
  modules, reminderChecked, taskId = '7', dueDate = '2026-10-01',
  // Die Faelligkeit, mit der der Dialog AUFGING - im Browser traegt sie der
  // gesperrte Abschnitt als `data-locked-due`. Standard ist derselbe Wert wie
  // im Feld, also "unveraendert"; ein Test, der das Leerraeumen messen will,
  // setzt `dueDate: ''` und laesst diesen stehen.
  dueDateWhenOpened = '2026-10-01',
  // Der Vorlauf in der Auswahl; „Keine" bei eingeschaltetem Schalter ist der
  // Fall aus #2705 (Frage 5).
  offset = 'offset_1d',
  // Was der Server als Faelligkeit antwortet (null: eine Antwort ohne Daten).
  savedDue = /** @type {string | null} */ (null),
}) {
  const calls = [];
  /** @type {Array<{field: any, msg: string}>} */
  const fieldErrors = [];
  const g = /** @type {any} */ (globalThis);
  g.__reportFieldError = (/** @type {any} */ field, /** @type {string} */ msg) => { fieldErrors.push({ field, msg }); };
  const record = (method) => async (path, body) => {
    calls.push({ method, path, body });
    if (method === 'post' && path === '/tasks') return { data: { id: 7, ...(savedDue && { due_date: savedDue }) } };
    return { data: method === 'put' && savedDue ? { due_date: savedDue } : null };
  };
  globalThis.__apiStub = {
    get: record('get'),
    getWithSource: async (path) => { calls.push({ method: 'get', path }); return { data: { data: [] }, fromCache: false }; },
    post: record('post'),
    put: record('put'),
    patch: record('patch'),
    delete: record('delete'),
  };
  // Der Loader-Stub liefert ohne diesen Haken ein leeres Objekt, und der
  // Handler bricht dann an `!rrule.valid_until` mit "invalidDate" ab, bevor er
  // ueberhaupt bis zur Erinnerung kommt.
  globalThis.__rruleValues = {
    is_recurring: 0, recurrence_rule: null, recurrence_from_completion: 0, valid_until: true,
  };
  const echtesDocument = globalThis.document;
  const doc = attrappenDokument(taskId);
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ (doc));
  // `installMiniDom()` setzt `window.yuvomi = {}` - ohne `showToast` wirft der
  // Handler NACH dem erfolgreichen PUT, das aeussere catch macht daraus eine
  // Fehlermeldung, und die Erinnerungs-Anfrage bleibt aus. Das saehe wie der
  // Riegel aus und waere keiner: gemessen an
  // "window.yuvomi.showToast is not a function" in der Fehlerzeile. Der Toast
  // gehoert also zur Attrappe, nicht zum Befund.
  const echterToast = globalThis.window.yuvomi.showToast;
  globalThis.window.yuvomi.showToast = () => {};
  const form = attrappenFormular(/** @type {Parameters<typeof attrappenFormular>[0]} */ (/** @type {unknown} */ ({
    title: 'Fenster putzen',
    description: '',
    priority: 'none',
    category: 'household',
    start_date: '',
    due_date: dueDate,
    due_time: '',
    points: '0',
    byId: {
      '#reminder-toggle': { checked: reminderChecked },
      '#reminder-offset': { id: 'reminder-offset', value: offset },
      '#task-visibility': { value: 'all' },
      // Den Abschnitt gibt es nur gesperrt und nur mit haengender Erinnerung -
      // genau dann traegt er im Browser das Attribut (eigens gemessen, siehe
      // die Naht-Zusicherung weiter unten).
      '.reminder-section[data-locked-due]': reminderChecked && modules.calendar === 'read'
        ? { dataset: { lockedDue: dueDateWhenOpened } }
        : null,
    },
  })));
  try {
    await withAccess(modules, () => tasks.handleFormSubmit(
      /** @type {any} */ ({ preventDefault() {}, target: /** @type {any} */ (form) }),
      { container: null, onChanged: async () => {} },
    ));
  } finally {
    delete globalThis.__apiStub;
    delete globalThis.__rruleValues;
    globalThis.document = echtesDocument;
    if (echterToast === undefined) delete globalThis.window.yuvomi.showToast;
    else globalThis.window.yuvomi.showToast = echterToast;
  }
  delete g.__reportFieldError;
  return { calls, error: doc.errorNode.hidden ? null : doc.errorNode.textContent, fieldErrors };
}

const erinnerungsAufrufe = (calls) => calls.filter((c) => String(c.path).startsWith('/reminders'));

test('calendar: read speichert die Aufgabe und laesst die Erinnerung unangetastet', async () => {
  const { calls } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'read' }, reminderChecked: true,
  });
  assert.ok(calls.some((c) => c.method === 'put' && c.path === '/tasks/7'), 'die Aufgabe selbst geht raus');
  assert.deepEqual(erinnerungsAufrufe(calls), [], 'kein POST /reminders, das nur einen 403 holen wuerde');
});

test('calendar: read schickt auch kein DELETE, wenn das gesperrte Kaestchen leer ist', async () => {
  const { calls } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'read' }, reminderChecked: false,
  });
  assert.ok(calls.some((c) => c.method === 'put' && c.path === '/tasks/7'));
  assert.deepEqual(erinnerungsAufrufe(calls), [], 'nicht abgewaehlt heisst nicht geloescht');
});

test('calendar: write schreibt die Erinnerung weiter wie bisher', async () => {
  const { calls } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'write' }, reminderChecked: true,
  });
  const posts = erinnerungsAufrufe(calls).filter((c) => c.method === 'post');
  assert.equal(posts.length, 1, 'der Weg mit Schreibrecht bleibt offen');
  assert.equal(posts[0].body.entity_type, 'task');
  // The id comes from the hidden field as a string; since #2810 the page sends
  // it as the number the API schema names (the schema still takes digit text
  // from older service workers).
  assert.equal(posts[0].body.entity_id, 7);
  // Der Zeitpunkt entsteht als WANDUHRZEIT (`new Date('...T23:59:59')`) und
  // geht als UTC raus - in Europe/Berlin am 1.10. also zwei Stunden davor. Die
  // Zone nagelt das npm-Script fest; geprueft wird hier nur, DASS der Wert
  // unveraendert durchgeht (der Vorlauf selbst haengt an test:reminder-offset).
  assert.equal(posts[0].body.remind_at, '2026-09-30T21:59:59');
});

test('die Erinnerung folgt der Faelligkeit, die der Server gespeichert hat (#1713)', async () => {
  // Der Dialog stand ueber Nacht offen: gesendet wird der vergangene Tag, die
  // Routine steht laengst auf dem naechsten. Der Vorlauf bleibt ein Tag.
  for (const taskId of ['7', '']) {
    const { calls } = await speichernUndAufrufeSammeln({
      modules: { tasks: 'write', calendar: 'write' }, reminderChecked: true, taskId, savedDue: '2026-10-06',
    });
    const post = erinnerungsAufrufe(calls)[0];
    assert.equal(post.method, 'post');
    assert.equal(post.body.remind_at, '2026-10-05T21:59:59', taskId ? 'beim Speichern' : 'beim Anlegen');
  }
});

test('calendar: write loescht die Erinnerung weiter, wenn der Schalter aus ist', async () => {
  const { calls } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'write' }, reminderChecked: false,
  });
  const deletes = erinnerungsAufrufe(calls).filter((c) => c.method === 'delete');
  assert.equal(deletes.length, 1, 'das Abwaehlen loescht weiter');
  assert.match(deletes[0].path, /entity_type=task&entity_id=7/);
});

// Der Riegel uebersprang mit dem Schreibvorgang auch die VORBEDINGUNG, und die
// gilt unabhaengig vom Schreibrecht - eine Erinnerung braucht ein
// Faelligkeitsdatum. Mit `write` verweigert die App genau diese Kombination
// seit immer; ohne Schreibrecht ging die Aufgabe mit `due_date: null` durch und
// liess die Erinnerung an einer Aufgabe ohne Faelligkeit zurueck
// (`server/routes/tasks/` fasst die Tabelle nicht an). Die Meldung nennt
// deshalb das Faelligkeitsdatum, das dieser Nutzer BEDIENEN kann, nicht den
// Schalter, den er nicht bedienen kann.
test('calendar: read darf das Faelligkeitsdatum nicht wegraeumen, solange eine Erinnerung haengt', async () => {
  const { calls, error } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'read' }, reminderChecked: true, dueDate: '',
  });
  assert.equal(error, 'tasks.reminderLockedNeedsDueDate', 'die Meldung nennt das bedienbare Feld');
  assert.deepEqual(calls.filter((c) => c.path === '/tasks/7'), [], 'die Aufgabe geht NICHT raus');
  assert.deepEqual(erinnerungsAufrufe(calls), [], 'und an der Erinnerung wird auch nichts versucht');
});

test('calendar: read ohne haengende Erinnerung darf das Faelligkeitsdatum leeren', async () => {
  const { calls, error } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'read' }, reminderChecked: false, dueDate: '',
  });
  assert.equal(error, null, 'ohne Erinnerung gibt es keine Regel zu brechen');
  assert.ok(calls.some((c) => c.method === 'put' && c.path === '/tasks/7'), 'die Aufgabe geht raus');
});

// Eine Aufgabe kann schon OHNE Faelligkeit ankommen, waehrend eine gesperrte
// Erinnerung an ihr haengt, und daran ist dieser Nutzer dann unschuldig:
// Erinnerungen sind pro `created_by` gefuehrt (server/routes/reminders.js
// filtert GET, Upsert und DELETE danach) und niemand erzwingt die Regel
// tabellenuebergreifend - ein ZWEITES Mitglied raeumt das Datum weg und loescht
// dabei nur seine eigene, nicht vorhandene Zeile. Ein Riegel auf den
// Endzustand haette den Erstbesitzer danach aus JEDER Aenderung ausgesperrt,
// auch aus einer Titelkorrektur, und ohne Ausweg.
test('calendar: read darf eine Aufgabe speichern, die schon OHNE Faelligkeit kam', async () => {
  const { calls, error } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'read' },
    reminderChecked: true,
    dueDate: '',
    dueDateWhenOpened: '', // so ging der Dialog auf: fremde Erinnerung, keine Faelligkeit
  });
  assert.equal(error, null, 'wer nichts weggeraeumt hat, wird nicht aufgehalten');
  assert.ok(calls.some((c) => c.method === 'put' && c.path === '/tasks/7'), 'die Titelaenderung geht durch');
  assert.deepEqual(erinnerungsAufrufe(calls), [], 'die fremde Erinnerung bleibt unangetastet');
});

test('calendar: read darf das Faelligkeitsdatum WECHSELN - das bricht die Regel nicht', async () => {
  const { calls, error } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'read' }, reminderChecked: true, dueDate: '2026-11-15',
  });
  assert.equal(error, null);
  const put = calls.find((c) => c.method === 'put' && c.path === '/tasks/7');
  assert.equal(put?.body?.due_date, '2026-11-15', 'das neue Datum geht durch');
  assert.deepEqual(erinnerungsAufrufe(calls), [], 'die Erinnerung bleibt unangetastet');
});

// DIE PRAEMISSE, AUF DER DER GANZE `read`-ZWEIG STEHT: dass `GET /reminders`
// fuer `calendar: read` durchgeht und der angezeigte Wert deshalb WIRKLICH da
// ist und nicht geraten. Der Satz stand dreimal in Prosa und nirgends als
// Zusicherung. Was das kostet, ist gemessen: aendert man in
// `loadReminderForTask()` das `=== 'none'` zu `!== 'write'`, bekommt ein
// `read`-Mitglied nie eine Erinnerung, `renderReminderSection` nimmt dann immer
// den `(read && !reminder) -> ''`-Ausgang, und der gesamte gesperrte Abschnitt
// ist produktiv toter Code - bei 51 von 51 gruenen Tests. Dasselbe beim
// ersatzlosen Loeschen der Zeile (dann nur ein 403 je Dialog).
async function ladenUndAufrufeSammeln(access) {
  const calls = [];
  globalThis.__apiStub = {
    get: async (path) => {
      calls.push(path);
      if (access === 'none') throw new Error('403');
      return { data: { id: 3, entity_type: 'task', entity_id: 7, remind_at: '2026-09-30T23:59:59' } };
    },
  };
  try {
    const reminder = await withAccess({ tasks: 'write', calendar: access }, () => tasks.loadReminderForTask(7));
    return { calls, reminder };
  } finally {
    delete globalThis.__apiStub;
  }
}

test('calendar: read holt die Erinnerung wirklich - darauf steht der ganze gesperrte Zweig', async () => {
  const { calls, reminder } = await ladenUndAufrufeSammeln('read');
  assert.deepEqual(calls, ['/reminders?entity_type=task&entity_id=7'], 'genau eine Anfrage, und zwar diese');
  assert.equal(reminder?.remind_at, '2026-09-30T23:59:59', 'der Wert kommt an und wird nicht verworfen');
});

test('calendar: write holt sie genauso', async () => {
  const { calls, reminder } = await ladenUndAufrufeSammeln('write');
  assert.equal(calls.length, 1);
  assert.ok(reminder, 'mit Schreibrecht erst recht');
});

test('calendar: none fragt gar nicht erst - der 403 waere die einzige Antwort', async () => {
  const { calls, reminder } = await ladenUndAufrufeSammeln('none');
  assert.deepEqual(calls, [], 'keine Anfrage, die nur ein 403 holen kann');
  assert.equal(reminder, null);
});

// DIE NAHT ZWISCHEN DEN ZWEI HAELFTEN. Der Riegel im Speichern liest die
// Faelligkeit, mit der der Dialog aufging, aus `data-locked-due` am Markup -
// und alle Tests darueber reichen diesen Wert als Attrappe herein. Damit
// pruefen beide Haelften einander gegen ihre eigene Annahme: nachgemessen
// blieben alle Tests gruen, als das Attribut im echten Markup tot gestellt
// wurde. Dieser Test holt den Wert deshalb AUS dem erzeugten Markup und
// schickt ihn durch den Handler. Verschwindet das Attribut oder wird es
// umbenannt, kommt '' heraus, der Riegel schweigt und diese Zeile wird rot.
test('das Markup traegt die Faelligkeit, die der Riegel im Speichern liest', async () => {
  const task = faelligeAufgabe();
  const ausDemMarkup = withAccess({ tasks: 'write', calendar: 'read' }, () => {
    const section = reminderSection(markupOf(tasks.renderModalContent({
      task, users: [], reminder: erinnerung(),
    })));
    return section.match(/data-locked-due="([^"]*)"/)?.[1] ?? null;
  });
  assert.equal(ausDemMarkup, task.due_date, 'der gesperrte Abschnitt nennt die Faelligkeit der Aufgabe');

  const { error } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'read' },
    reminderChecked: true,
    dueDate: '',
    dueDateWhenOpened: ausDemMarkup,
  });
  assert.equal(error, 'tasks.reminderLockedNeedsDueDate', 'und der Handler erkennt daran das Leerraeumen');
});

// =========================================================================
// #1265 P1: Pinnwand, Kontakte, Geburtstage
//
// Drei Seiten, die ihre Schreibwege bei `read` weiter voll bedienbar trugen.
// Gemessen wird am ERZEUGTEN MARKUP, nicht am Quelltext: jede Zusicherung
// kommt im Paar - „bei read weg" UND „bei write da" -, denn ein Test, der nur
// ein fehlendes Element prueft, ist auch gruen, wenn gar nichts gerendert
// wurde. Jeder Nur-lesen-Fall prueft deshalb zusaetzlich einen INHALT, den der
// Renderer nur ausgeben kann, wenn er wirklich gelaufen ist.
//
// Was hier NICHT steht, weil es diese drei Seiten nicht betrifft: eine
// Display-Ausnahme. `DISPLAY_WRITE_ROUTES` (server/display-scopes.js) fuehrt
// genau zwei Routen, `/tasks/:id/status` und `/rewards/redemptions` - fuer
// Notizen, Kontakte und Geburtstage gibt es keine. Ein Tablett traegt auf
// `calendar` (und damit auf den Geburtstagen) `read` und darf dort nichts;
// `notes` und `contacts` stehen gar nicht in seiner Scope-Liste. Die Modulregel
// nimmt einem Display hier also nichts weg, was der Server ihm gaebe - der
// Test unten haelt genau das fest.
// =========================================================================

/** Ob ein Display unter einem dieser Pfade irgendetwas schreiben darf. @param {string[]} module */
const displaySchreibt = (module) => module.flatMap((m) => [`/${m}`, `/${m}/1`, `/${m}/1/status`])
  .flatMap((pfad) => ['POST', 'PUT', 'PATCH', 'DELETE'].map((art) => [art, pfad]))
  .filter(([art, pfad]) => displayMayWrite(art, pfad)).map((z) => z.join(' '))
  .concat(DISPLAY_WRITE_ROUTES.filter((r) => module.some((m) => r.pattern.source.includes(m))).map((r) => String(r.pattern)));

test('keine der drei Seiten hat eine Display-Ausnahme - der Server gibt keine her', () => {
  assert.deepEqual(displaySchreibt(['notes', 'contacts', 'birthdays']), [],
    'gaebe es hier eine Route, brauchte die betroffene Seite ein actingAsDisplay() VOR der Modulregel');
  // Und die Gegenrichtung: die zwei, die es gibt, erkennt dieselbe Frage.
  assert.ok(displaySchreibt(['tasks']).includes('PATCH /tasks/1/status'));
  assert.ok(displaySchreibt(['rewards']).length > 0);
});

// -------------------------------------------------------------------------
// Pinnwand (Notizen)
// -------------------------------------------------------------------------

const notiz = (over = {}) => ({
  id: 12, title: 'Einkauf', content: '- [x] Milch\n- [ ] Brot',
  color: '#EFE3BE', pinned: 0, creator_name: 'Ada', creator_color: '#4455AA',
  categories: [], ...over,
});

/**
 * Die Notizen holen `renderMarkdownLight` ueber `/utils/html.js`, und das ist
 * im Loader ein Stub, der den Text nur durchreicht. Fuer diese Tests tritt der
 * ECHTE Renderer an seine Stelle (er ist oben schon relativ importiert) - sonst
 * stuende im Kartenmarkup gar kein Kaestchen, und „kein Bedienelement" waere
 * trivial wahr.
 */
function mitEchtemMarkdown(fn) {
  const vorher = globalThis.__renderMarkdownLight;
  globalThis.__renderMarkdownLight = renderMarkdownLight;
  try { return fn(); } finally {
    if (vorher === undefined) delete globalThis.__renderMarkdownLight;
    else globalThis.__renderMarkdownLight = vorher;
  }
}

test('Notizkarte mit Schreibrecht: Nadel, Loeschen und das antippbare Kaestchen', () => {
  mitEchtemMarkdown(() => withAccess({ notes: 'write' }, () => {
    const html = notesCard(notiz());
    assert.match(html, /data-action="pin"/);
    assert.match(html, /data-action="delete"/);
    assert.match(html, /data-action="open"/);
    assert.match(html, /<button type="button" class="note-md-box" role="checkbox"/,
      'die Checkliste ist bedienbar (#704)');
    assert.doesNotMatch(html, /note-card__pin--static/);
  }));
});

test('R8 H15: der Notiztitel ist eine echte Ueberschrift der passenden Ebene, ohne neue Optik', async () => {
  mitEchtemMarkdown(() => withAccess({ notes: 'read' }, () => {
    const html = notesCard(notiz({ title: 'Einkauf' }));
    assert.match(html, /<h2 class="note-card__title">Einkauf<\/h2>/,
      'ohne Gruppenkoepfe steht die Notiz direkt unter dem Seitentitel (h1)');
    assert.doesNotMatch(html, /<div class="note-card__title">/, 'ein `div` findet die Ueberschriften-Navigation nicht');
    assert.match(notesCard(notiz({ title: 'Einkauf' }), { headingLevel: 3 }), /<h3 class="note-card__title">/,
      'unter "Angeheftet"/"Weitere" (h2) eine Ebene tiefer');
    assert.doesNotMatch(notesCard(notiz({ title: '' })), /note-card__title/, 'ohne Titel keine leere Ueberschrift');
  }));
  // Die Optik haengt an der Klasse, nicht am Element: die Rolle setzt die
  // Groesse, sonst griffe die UA-Groesse eines h2.
  const reihe = [1, 2, 3].map((id) => ({ id, title: `Notiz ${id}`, content: 'x', color: '#EFE3BE', pinned: 0, categories: [], can_edit: true }));
  await withNotes({ notes: reihe }, ({ container }) => {
    const titel = [...container.querySelectorAll('.note-card__title')];
    assert.deepEqual(titel.map((el) => el.tag), ['h2', 'h2', 'h2'], 'ohne Gruppen steht jede Karte direkt unter dem Seitentitel');
    const css = appCss('notes.css');
    assert.equal(css.value(titel[0], 'font-size', { env: within(css, DESKTOP) }), token('--type-card-title'), 'der Titel traegt die Kartentitel-Rolle, nicht die UA-Groesse eines h2');
  });
  // Eine angeheftete und eine weitere: beide Gruppen haben einen Kopf (h2), die Karten stehen darunter.
  await withNotes({ notes: reihe.slice(0, 2).map((n, i) => ({ ...n, pinned: i })) }, ({ container }) => {
    assert.equal(container.querySelectorAll('h2.notes-group__title').length, 2, 'Reichweite: zwei Gruppen');
    assert.deepEqual([...container.querySelectorAll('.note-card__title')].map((el) => el.tag), ['h3', 'h3'], 'unter einem Gruppenkopf eine Ebene tiefer');
  });
});

test('Notizkarte mit `notes: read`: das Kaestchen wird zum Zustandszeichen', () => {
  mitEchtemMarkdown(() => withAccess({ notes: 'read' }, () => {
    const html = notesCard(notiz());

    // Zustand ANZEIGEN: das Kaestchen bleibt - als span mit role="img", dessen
    // Beschriftung den Zustand nennt, nicht als gesperrter Knopf.
    assert.match(html, /<span class="note-md-box" role="img" aria-label="Milch: notes\.checklistDone"/,
      'der Haken ist die Auskunft der Zeile und darf nicht verschwinden');
    assert.match(html, /<span class="note-md-box" role="img" aria-label="Brot: notes\.checklistOpen"/);
    assert.doesNotMatch(html, /role="checkbox"/,
      'aber kein Bedienelement mehr: ein toter Knopf verspricht eine Beruehrung, die nichts tut');
    assert.doesNotMatch(html, /data-md-line/,
      'ohne Zeilennummer findet auch der delegierte Handler nichts zum Umschalten');
    assert.doesNotMatch(html, /aria-hidden="true"><\/span>/,
      'und ausdruecklich nicht die dekorative Form - die verschwiege den Zustand');

    // Reine HANDLUNG: verschwindet.
    assert.doesNotMatch(html, /data-action="pin"/);
    assert.doesNotMatch(html, /data-action="delete"/);

    // Der Leseweg bleibt, und der Inhalt steht wirklich noch da - sonst maesse
    // dieser Test einen Renderer, der nie gelaufen ist.
    assert.match(html, /data-action="open"/);
    assert.match(html, /Einkauf/);
    assert.match(html, /Milch/);
    assert.match(html, /Brot/);
    assert.match(html, /is-checked/, 'der erledigte Punkt ist auch sichtbar erledigt');
  }));
});

test('Nadel bei `notes: read`: gesetzt bleibt als Zeichen, nicht gesetzt faellt weg', () => {
  withAccess({ notes: 'read' }, () => {
    const angepinnt = notesPin(notiz({ pinned: 1 }));
    assert.match(angepinnt, /<span class="note-card__pin note-card__pin--static" role="img"/);
    assert.match(angepinnt, /aria-label="notes\.pinnedState"/,
      'die Beschriftung nennt den ZUSTAND, nicht „Anpinnen aufheben"');
    assert.doesNotMatch(angepinnt, /notes\.unpinAction/);
    assert.doesNotMatch(angepinnt, /<button/);

    assert.equal(notesPin(notiz({ pinned: 0 })), '',
      'ein leerer Schalter ist kein Zustand, den man anzeigen koennte');
  });
  // Und mit Schreibrecht ist beides ein Knopf.
  withAccess({ notes: 'write' }, () => {
    assert.match(notesPin(notiz({ pinned: 1 })), /<button class="note-card__pin" data-action="pin"/);
    assert.match(notesPin(notiz({ pinned: 0 })), /<button class="note-card__pin" data-action="pin"/);
  });
});

test('CHECKLIST_OPTS: bedienbar oder Zeichen, nie beides', () => {
  withAccess({ notes: 'write' }, () => {
    const opts = notes.CHECKLIST_OPTS().checklist;
    assert.equal(opts.interactive, true);
    assert.equal(opts.stateLabels, undefined);
  });
  withAccess({ notes: 'read' }, () => {
    const opts = notes.CHECKLIST_OPTS().checklist;
    assert.notEqual(opts.interactive, true);
    assert.deepEqual(opts.stateLabels, { checked: 'notes.checklistDone', unchecked: 'notes.checklistOpen' });
  });
});

test('Leere Pinnwand mit `notes: read`: kein Anlegen-CTA, der den FAB klickt', () => {
  const vorher = { ...notes.state };
  Object.assign(notes.state, { notes: [], filterQuery: '', filterCreator: '', filterCategoryIds: [] });
  try {
    withAccess({ notes: 'write' }, () => {
      assert.match(notesEmpty(false), /id="empty-cta-notes"/);
    });
    withAccess({ notes: 'read' }, () => {
      const html = notesEmpty(false);
      assert.doesNotMatch(html, /empty-cta-notes/,
        'der CTA klickt den FAB, und .click() erreicht auch ein display:none-Element');
      assert.match(html, /notes\.emptyTitle/, 'der Leerzustand selbst bleibt - er erklaert ja etwas');
    });
  } finally { Object.assign(notes.state, vorher); }
});

/** Faengt die Optionen ab, mit denen eine Seite `openModal` ruft. */
function modalOptionen(fn) {
  const vorher = globalThis.__openModal;
  let letzte = null;
  // Ein Dialog, der mit `mount` zeichnet (lit-html), liefert sein Markup als
  // `content` mit - so lesen die Faelle beide Bauarten gleich.
  globalThis.__openModal = (opts) => { letzte = typeof opts?.mount === 'function' ? { ...opts, content: mountedMarkup(opts) } : opts; };
  try { fn(); } finally {
    if (vorher === undefined) delete globalThis.__openModal;
    else globalThis.__openModal = vorher;
  }
  return letzte;
}

// #1821: die Suche und die Notizzeile der Uebersicht nennen `/notes?open=<id>`,
// die Seite las den Parameter nie - der Treffer landete auf der Liste.
test('#1821 Notizen: `?open=<id>` oeffnet die Notiz und verlaesst danach die Adresse', async () => {
  const before = notes.state.notes;
  const hadModal = '__openModal' in globalThis;
  const prevModal = globalThis.__openModal;
  let opened = [];
  globalThis.__openModal = (opts) => { opened.push(opts); };
  notes.state.notes = [
    { id: 5, title: 'Notrufnummern', content: '112', color: '#EFE3BE', pinned: 1, categories: [] },
    { id: 12, title: 'WLAN', content: 'geheim', color: '#EFE3BE', pinned: 0, categories: [] },
  ];
  const visit = (search, hash = '') => {
    opened = [];
    const written = [];
    const hist = { state: { path: `/notes${search}`, mark: 1 }, replaceState: (state, _, url) => written.push([state, url]) };
    const result = withAccess({ notes: 'write' }, () => notes.openNoteFromQuery(/** @type {Location} */ (/** @type {unknown} */ ({ pathname: '/notes', search, hash })), /** @type {any} */ (hist)));
    return { result, written, title: opened[0]?.title ?? null, count: opened.length };
  };
  try {
    // Der Weg der Suche und der Notizzeile der Uebersicht.
    const hit = visit('?open=12');
    assert.equal(hit.result, true);
    assert.equal(hit.count, 1, 'genau ein Dialog');
    assert.equal(hit.title, 'WLAN', 'und zwar der der genannten Notiz, nicht der ersten');
    assert.deepEqual(hit.written, [[{ path: '/notes', mark: 1 }, '/notes']],
      'die Adresse verliert den Parameter, der uebrige History-Zustand bleibt');

    // Andere Parameter bleiben stehen.
    assert.equal(visit('?open=5&x=1').written[0][1], '/notes?x=1');
    // Und der Anker auch.
    assert.equal(visit('?open=5', '#abschnitt').written[0][1], '/notes#abschnitt');
    assert.equal(visit('?open=5&x=1', '#abschnitt').written[0][1], '/notes?x=1#abschnitt');

    // Ohne Parameter: nichts oeffnen, nichts schreiben.
    const none = visit('');
    assert.deepEqual([none.result, none.count, none.written.length], [false, 0, 0]);

    // Geloescht, fremd oder Unsinn: die Liste bleibt, ohne Fehler - und der
    // tote Parameter geht trotzdem aus der Adresse.
    // `5e0` und `0x5` sind fuer Number() eine 5 - eine Notiz meinen sie nicht.
    for (const search of ['?open=999', '?open=abc', '?open=', '?open=5.5', '?open=-5', '?open=5e0', '?open=0x5', '?open=%205']) {
      const miss = visit(search);
      assert.deepEqual([miss.result, miss.count], [false, 0], search);
      assert.equal(miss.written[0][1], '/notes', search);
    }
  } finally {
    notes.state.notes = before;
    if (hadModal) globalThis.__openModal = prevModal; else delete globalThis.__openModal;
  }
  // Dass render() den Link erst nach dem Laden einloest, faehrt test:notes-page.
});

test('#1821 Geburtstage: `?open=` oeffnet unter der Spaltenschwelle das Leseblatt und verlaesst vorher die Adresse', async () => {
  const people = [{ id: 4, name: 'Mike' }, { id: 9, name: 'Lena' }];
  const find = (id) => people.find((p) => String(p.id) === String(id));
  const run = (search, { split = false } = {}) => {
    const steps = [];
    const md = { isSplit: () => split, clear: (opts) => steps.push(['clear', opts]) };
    const result = birthdays.openBirthdayFromQueryNarrow(md, find, {
      loc: /** @type {Location} */ (/** @type {unknown} */ ({ search })), openSheet: (b) => steps.push(['sheet', b.name]),
    });
    return { result, steps };
  };
  // Der Weg der Uebersichtszeile und der Suche am Telefon. ERST die Adresse,
  // dann das Blatt: es legt seinen Zurueck-Schritt auf die Adresse, die dann gilt.
  assert.deepEqual(run('?open=9'), { result: true, steps: [['clear', { history: 'replace' }], ['sheet', 'Lena']] });
  // In der Spalte ist die Auswahl die Adresse: der Baustein hat sie, die Seite laesst sie.
  assert.deepEqual(run('?open=9', { split: true }), { result: false, steps: [] });
  // Ohne Parameter nichts.
  assert.deepEqual(run(''), { result: false, steps: [] });
  // Geloescht oder Unsinn: kein Blatt, der tote Parameter geht trotzdem.
  assert.deepEqual(run('?open=404'), { result: false, steps: [['clear', { history: 'replace' }]] });
  assert.equal(birthdays.openBirthdayFromQueryNarrow(null, find, { loc: /** @type {Location} */ (/** @type {unknown} */ ({ search: '?open=9' })), openSheet() {} }), false);

  // Dass die Seite es nach dem Einhaengen ruft und den Baustein unter der
  // Schwelle NICHT selbst einloesen laesst (sonst ginge das Blatt zweimal auf
  // und der Parameter bliebe stehen), misst die gezeichnete Seite:
  // test-birthdays-page.js ('`?open=` schmal ...').
});

test('Notiz-Dialog mit `notes: read`: Leseansicht, kein Editor, keine Fusszeile', () => {
  const offen = mitEchtemMarkdown(() => withAccess({ notes: 'read' }, () => (
    modalOptionen(() => notes.openNoteModal({ mode: 'edit', note: notiz({ pinned: 1 }) }))
  )));
  assert.ok(offen, 'der Zettel geht auf - Lesen ist erlaubt');
  assert.match(offen.content, /note-read-view/);
  assert.match(offen.content, /Milch/, 'und er zeigt wirklich den Inhalt');
  assert.doesNotMatch(offen.content, /note-mode-switch/,
    'kein Reiter „Bearbeiten" - er fuehrte auf ein 403');
  assert.doesNotMatch(offen.content, /note-modal-save/);
  assert.doesNotMatch(offen.content, /note-modal-delete/);
  assert.doesNotMatch(offen.content, /note-category-search/, 'und kein Weg, eine Kategorie anzulegen');
  assert.match(offen.content, /note-md-box" role="img"/, 'die Kaestchen sind hier Zeichen');

  // Der Anlegeweg fuehrt gar nirgends hin.
  const angelegt = withAccess({ notes: 'read' }, () => (
    modalOptionen(() => notes.openNoteModal({ mode: 'create' }))
  ));
  assert.equal(angelegt, null, 'ein Dialog zum Anlegen ginge bei `read` nur ins 403');

  // Und mit Schreibrecht steht der ganze Dialog da.
  const schreibend = mitEchtemMarkdown(() => withAccess({ notes: 'write' }, () => (
    modalOptionen(() => notes.openNoteModal({ mode: 'edit', note: notiz() }))
  )));
  assert.match(schreibend.content, /note-mode-switch/);
  assert.match(schreibend.content, /note-modal-save/);
  assert.match(schreibend.content, /note-modal-delete/);
});

// -------------------------------------------------------------------------
// Kontakte
// -------------------------------------------------------------------------

const kontakt = (over = {}) => ({
  id: 4, name: 'Dr. Meier', category: 'misc', phone: '+4930123456',
  email: 'praxis@example.org', address: 'Hauptstr. 1', family_user_id: null,
  ...over,
});

/**
 * KONTAKT-ZEILENMENUE NACH KANON (Re-Kritik 2026-09-28, A5 P2-5 im P1 "Sam
 * erreicht ... nicht"). Das Menue war ein Eigenbau: `role="menu"` ohne
 * `aria-haspopup`/`aria-expanded` am Ausloeser und ohne Pfeiltasten - Sam
 * hoerte "Menue", und nichts davon hielt. Der Kanon-Baustein
 * (utils/popover-menu.ts) bringt Semantik UND Bedienung mit; hier wird
 * gemessen, dass die Zeile ihn nimmt, und dass die lesenden Eintraege als
 * Aktionen weiter an ihrem Ziel ankommen.
 */
test('Kontaktzeile: das Mehr-Menue ist der Kanon-Baustein mit Menue-Semantik', () => {
  withAccess({ contacts: 'write' }, () => {
    const html = markupOf(contacts.renderContactItem(kontakt()));
    assert.match(html, /popovertarget="[^"]+" aria-haspopup="menu" aria-expanded="false"/,
      'der Ausloeser sagt, dass er ein Menue oeffnet, und ob es offen ist');
    assert.match(html, /class="popover-menu" id="[^"]+" popover role="menu"/,
      'das Panel ist das geteilte popover-menu (Pfeiltasten, Fokus, aria-expanded aus popover-menu.js)');
    for (const action of ['contact-email', 'contact-maps', 'contact-export', 'delete']) {
      assert.match(html, new RegExp(`class="popover-menu__item[^"]*"\\s+data-action="${action}" data-id="4"`),
        `Eintrag ${action} ist ein Kanon-Eintrag`);
    }
    assert.doesNotMatch(html, /contact-more-menu__panel|contact-menu-item/, 'kein Eigenbau mehr daneben');
  });
});

test('Kontaktzeile: die lesenden Menue-Eintraege kommen an ihrem Ziel an', () => {
  const opened = [];
  const savedOpen = globalThis.window?.open;
  const savedLocation = globalThis.window?.location;
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = globalThis.window ?? {};
  globalThis.window.open = (...args) => { opened.push(args); return null; };
  const loc = { href: '' };
  globalThis.window.location = loc;
  try {
    const c = kontakt();
    contacts.runContactMenuAction('contact-email', c);
    assert.equal(loc.href, 'mailto:praxis@example.org');
    contacts.runContactMenuAction('contact-maps', c);
    assert.deepEqual(opened.at(-1), ['https://www.openstreetmap.org/search?query=Hauptstr.%201', '_blank', 'noopener']);
    const written = /** @type {string[]} */ ([]);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (/** @type {string} */ v) => written.push(v) } } });
    assert.equal(contacts.runContactMenuAction('contact-copy-address', c), true, 'Kopieren ist reines Lesen (#2535)');
    assert.deepEqual(written, ['Hauptstr. 1']);
    contacts.runContactMenuAction('contact-export', c);
    assert.deepEqual(opened.at(-1), ['/api/v1/contacts/4/vcard', '_blank', 'noopener']);
    assert.equal(contacts.runContactMenuAction('delete', c), false, 'Loeschen bleibt beim Schreib-Zweig der Liste');
  } finally {
    globalThis.window.open = savedOpen;
    globalThis.window.location = savedLocation;
    Object.defineProperty(globalThis, 'navigator', /** @type {PropertyDescriptor} */ (savedNavigator));
  }
});

test('Kontaktzeile mit Schreibrecht: das Menue fuehrt auch Loeschen', () => {
  withAccess({ contacts: 'write' }, () => {
    const html = markupOf(contacts.renderContactItem(kontakt()));
    assert.match(html, /data-action="delete"/);
  });
});

// Die E-Mail-Adressen eines verknuepften Kontakts fuehren zu seinem Konto
// (Passwort-Reset, SSO); aendern duerfen sie nur die Person selbst und ein
// Admin, der Server weist alle anderen mit 403 ab (contact-identity.js). Das
// Formular zeigt sie den anderen deshalb nur-lesen, mit Hinweis statt
// Hinzufuegen-Knopf. Gemessen am ERZEUGTEN Markup, immer im Paar.
function emailGruppe(html) {
  const start = html.indexOf('data-mv-group="email"');
  assert.ok(start > 0, 'E-Mail-Gruppe fehlt im Formular');
  // Bis zum ersten Feld dahinter (Adresse, im aufklappbaren Abschnitt).
  const ende = html.indexOf('id="cm-address"', start);
  assert.ok(ende > start, 'Adressfeld hinter der E-Mail-Gruppe fehlt');
  return html.slice(start, ende);
}

test('Kontaktformular: E-Mail am verknuepften Kontakt eines ANDEREN ist nur-lesen', () => {
  const vorher = contacts.state.user;
  try {
    const linked = { ...kontakt({ family_user_id: 7 }), emails: [{ label: 'work', value: 'a@example.org' }], phones: [] };
    contacts.state.user = { id: 9, role: 'member' };
    const fremd = markupOf(contacts.buildContactForm({ mode: 'edit', contact: linked }).content);
    const gruppe = emailGruppe(fremd);
    assert.match(gruppe, /type="email"[^>]*readonly/);
    assert.match(gruppe, /id="cm-email-locked"/);
    assert.doesNotMatch(gruppe, /data-mv-add/);
    assert.doesNotMatch(gruppe, /data-mv-remove/);
    // Die uebrigen Felder bleiben offen.
    assert.doesNotMatch(fremd.slice(0, fremd.indexOf('data-mv-group="email"')), /readonly/);

    for (const user of [{ id: 7, role: 'member' }, { id: 1, role: 'admin' }]) {
      contacts.state.user = user;
      const offen = emailGruppe(markupOf(contacts.buildContactForm({ mode: 'edit', contact: linked }).content));
      assert.doesNotMatch(offen, /readonly/, `gesperrt fuer ${JSON.stringify(user)}`);
      assert.match(offen, /data-mv-add/);
    }
    contacts.state.user = { id: 9, role: 'member' };
    const unverknuepft = emailGruppe(markupOf(contacts.buildContactForm({ mode: 'edit', contact: { ...linked, family_user_id: null } }).content));
    assert.doesNotMatch(unverknuepft, /readonly/);
  } finally {
    contacts.state.user = vorher;
  }
});

test('Kontaktzeile mit `contacts: read`: Loeschen weg, jeder Leseweg bleibt', () => {
  withAccess({ contacts: 'read' }, () => {
    const html = markupOf(contacts.renderContactItem(kontakt()));
    assert.doesNotMatch(html, /data-action="delete"/,
      'der eine schreibende Eintrag des Menues');

    // Die vier lesenden bleiben - und das Menue ist damit nie leer, es entsteht
    // hier also kein Knopf ohne Inhalt (der Befund aus waste.js).
    assert.match(html, /href="tel:/);
    // Seit dem Kanon-Menue (Re-Kritik 2026-09-28) sind Mail, Karte und Export
    // Menue-Aktionen statt Links; wohin sie fuehren, misst der Test
    // "die lesenden Menue-Eintraege kommen an ihrem Ziel an".
    assert.match(html, /data-action="contact-email"/);
    assert.match(html, /data-action="contact-maps"/);
    assert.match(html, /data-action="contact-export"/);
    assert.match(html, /class="popover-menu"/);
    // Und die Zeile fuehrt weiter in die Detailansicht, mit ihrem Inhalt.
    assert.match(html, /data-open="4"/);
    assert.match(html, /Dr\. Meier/);
  });
});

test('Kontakte-Kopf mit `contacts: read`: Kategorien, Auswahl und Import fallen weg', () => {
  // Seit der Kopfregel mobil (2026-09-26) stehen die drei als Eintraege im
  // EINEN Werkzeugmenue - geprueft wird dieselbe Frage an ihrem neuen Ort.
  withAccess({ contacts: 'write' }, () => {
    const html = markupOf(contacts.toolbarActionsHtml());
    assert.match(html, /data-action="manage-categories"/);
    assert.match(html, /data-action="select-mode"/);
    assert.match(html, /data-action="import-vcard"/);
    assert.match(html, /id="contacts-import-input"/);
    assert.match(html, /page-tools-btn/);
  });
  withAccess({ contacts: 'read' }, () => {
    const html = markupOf(contacts.toolbarActionsHtml());
    assert.doesNotMatch(html, /manage-categories/,
      'der Kategorie-Verwalter legt an und loescht - keine CSS-Regel hat ihn je erfasst');
    assert.doesNotMatch(html, /select-mode|contacts-select-cancel/,
      'der Auswahlmodus hat als einzige Aktion „Loeschen"');
    assert.doesNotMatch(html, /import-vcard|contacts-import-input/,
      'und der Import legt Kontakte an');
    assert.doesNotMatch(html, /page-tools-btn/,
      'ein Werkzeugmenue ohne Eintraege waere ein Knopf, der ins Leere oeffnet');
    // Der Slot bleibt LEER: die Primaeraktion ist seit der Re-Critique
    // 2026-09-27 (D3) der FAB, den die Shell andockt und den
    // `html[data-module-readonly]` ausblendet (layout.css). Die Zeilen darueber
    // pruefen damit eine leere Zeichenkette - genau das ist die Zusage.
    assert.equal(html.trim(), '', 'bei Nur-lesen steht im Kopf-Slot nichts, das schreibt');
  });
});

test('Leere Kontaktliste mit `contacts: read`: kein Anlegen-CTA, Filter-Reset bleibt', () => {
  withAccess({ contacts: 'write' }, () => {
    assert.match(markupOf(contacts.contactsEmptyStateHtml(false)), /data-action="empty-cta"/);
  });
  withAccess({ contacts: 'read' }, () => {
    const leer = markupOf(contacts.contactsEmptyStateHtml(false));
    assert.doesNotMatch(leer, /empty-cta/);
    assert.match(leer, /contacts\.emptyTitle/);
    // „Zuruecksetzen" ist ein Filter, kein Schreibweg - und bleibt.
    assert.match(markupOf(contacts.contactsEmptyStateHtml(true)), /data-action="reset-filters"/);
  });
});

/** Faengt die Optionen ab, mit denen eine Seite `openDetailView` ruft. */
/** Wer den Geburtstagskopf zeichnet (draw, lit-html), braucht dessen Dokument statt des Suiten-`document`. */
function mitLitDokument(fn) {
  const eigenes = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: litDocument, configurable: true, writable: true });
  try { return fn(); } finally {
    if (eigenes) Object.defineProperty(globalThis, 'document', eigenes);
    else delete (/** @type {any} */ (globalThis)).document;
  }
}

function detailOptionen(fn) {
  const vorher = globalThis.__openDetailView;
  let letzte = null;
  globalThis.__openDetailView = (opts) => { letzte = opts; };
  try { fn(); } finally {
    if (vorher === undefined) delete globalThis.__openDetailView;
    else globalThis.__openDetailView = vorher;
  }
  return letzte;
}

test('Kontakt-Detailansicht mit `contacts: read`: kein Bearbeiten, kein Loeschen, alles Lesen', async () => {
  const ids = (opts) => opts.actions.map((a) => a.id);
  // Die Karte zeichnet mit lit-html, auch wenn der Einzelabruf sie nachliefert
  // (ready -> refresh): das Dokument von lit bleibt, bis das durch ist.
  const eigenes = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: litDocument, configurable: true, writable: true });
  try {

  const schreibend = withAccess({ contacts: 'write' }, () => (
    detailOptionen(() => contacts.openContactDetail(kontakt()))
  ));
  assert.ok(schreibend.edit, 'mit Schreibrecht traegt die Ansicht „Bearbeiten"');
  // R17 (E7): Bearbeiten sitzt im Blatt an EINER Stelle - als Primaerknopf am
  // Ende des Fusses, wie im Termin und im Inventar; bis dahin stand es im
  // Kontakt als Kopfaktion.
  // Seit R19 ist Bearbeiten in JEDEM Blatt die Hauptaktion unten
  // (withPrimaryEdit, test:detail-view) - keine Option mehr am Aufrufer.
  assert.ok(ids(schreibend).includes('contact-detail-delete'));

  const lesend = withAccess({ contacts: 'read' }, () => (
    detailOptionen(() => contacts.openContactDetail(kontakt()))
  ));
  assert.ok(!lesend.edit,
    '`openDetailView` setzt die Kopf-Aktion genau dann, wenn dieser Schluessel steht');
  assert.ok(!ids(lesend).includes('contact-detail-delete'));
  // Und die Ansicht ist wirklich eine: Export bleibt, die Abschnitte stehen.
  assert.ok(ids(lesend).includes('contact-detail-export'));
  assert.equal(lesend.title, 'Dr. Meier');
  assert.ok(lesend.sections.length > 0);
  await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    if (eigenes) Object.defineProperty(globalThis, 'document', eigenes);
    else delete (/** @type {any} */ (globalThis)).document;
  }
});

// Loeschen schliesst das Blatt mit `force: true`, BEVOR es den Kontakt
// loescht (#3293): das Formular bleibt beim Zurueckwechseln versteckt im DOM
// stehen und zaehlte ohne das Flag weiter als ungesicherte Eingabe. Bis hier
// gab es kein Test dafuer - ein Mutant, der `force` faellt laesst, ueberlebte
// die Kontakt-Goldmaster und die Einzeltests gleichermassen. Nach dem Muster
// der Geburtstags-Bearbeiten-Aktion oben (R17 E7). Das Protokoll haelt BEIDE
// Rufe fest, nicht nur das Argument: ein Mutant, der die Reihenfolge dreht
// oder das Loeschen ganz fallen laesst, muss hier ebenso rot werden.
// `test/test-browser-loader.mjs` ersetzt `scheduleUndoableDelete` durch einen
// Aufruf von `__undoStub` - ohne den Stub laeuft kein Timer und kein
// Server-Request, das Loeschen selbst zaehlt schon mit dem Ruf dieses Stubs.
test('Kontakt-Detailansicht: Loeschen schliesst das Blatt mit `force: true`, bevor es loescht (#3293)', async () => {
  const eigenes = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: litDocument, configurable: true, writable: true });
  const g = /** @type {any} */ (globalThis);
  /** @type {unknown[]} */
  const log = [];
  const vorherUndo = g.__undoStub;
  g.__undoStub = () => { log.push('delete'); };
  // Ohne einen Container bleibt state._container (Default null) gleich
  // `owner`, und deleteContact() zeichnet die Liste trotzdem neu
  // (collapseRow(null, ...).then(() => { if (state._container === owner) ... })) -
  // ein querySelector auf null stuerzt ab. Ein Stub mit leerem querySelector
  // haelt renderList() harmlos (list.ts:89 bricht dann frueh ab).
  contacts.setContainerForTest({ querySelector: () => null, querySelectorAll: () => [] });
  try {
    const opts = withAccess({ contacts: 'write' }, () => (
      detailOptionen(() => contacts.openContactDetail(kontakt()))
    ));
    const loeschen = opts.actions.find((/** @type {{ id: string }} */ a) => a.id === 'contact-detail-delete');
    assert.ok(loeschen, 'ohne diese Aktion gaebe es nichts zu pruefen');

    await withAccess({ contacts: 'write' }, () => loeschen.onClick({
      close: async (/** @type {unknown} */ o) => { log.push(['close', o]); },
    }));
    assert.deepEqual(log, [['close', { force: true }], 'delete'],
      'erst geht das Blatt mit `force: true` zu, danach erst loescht der Server');
  } finally {
    contacts.setContainerForTest(null);
    if (vorherUndo === undefined) delete g.__undoStub; else g.__undoStub = vorherUndo;
    if (eigenes) Object.defineProperty(globalThis, 'document', eigenes);
    else delete (/** @type {any} */ (globalThis)).document;
  }
});

// -------------------------------------------------------------------------
// Der Import-Toast der Kontakte und sein Sprung in ein FREMDES Modul (#1348)
//
// Nach einem vCard-Import mit Geburtstagen bot der Toast „Zu Geburtstagen" an.
// Das Ziel gehoert `calendar`, nicht `contacts`: bei `calendar: read` ging die
// Seite auf und der Import-Dialog nicht, bei `calendar: none` warf der Router
// auf `/`, und das Flag blieb in der sessionStorage liegen. Gemessen wird am
// wirklichen Aufruf von `showToast` und am wirklichen Flag - die Zusage ist
// das AUSBLEIBEN einer Handlung, und das sieht kein Textguard.
// -------------------------------------------------------------------------

/** Setzt Stellen an `window.yuvomi` fuer die Dauer von `fn` und raeumt sie wieder ab. */
function mitYuvomi(felder, fn) {
  const yuvomi = globalThis.window.yuvomi;
  const vorher = Object.fromEntries(Object.keys(felder).map((k) => [k, yuvomi[k]]));
  Object.assign(yuvomi, felder);
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(vorher)) {
      if (v === undefined) delete yuvomi[k];
      else yuvomi[k] = v;
    }
  }
}

/** Die Argumente des EINEN Toasts, den `fn` zeigt. */
function toastVon(fn) {
  const toasts = [];
  mitYuvomi({
    showToast: (message, type, duration, action) => toasts.push({ message, type, duration, action }),
  }, fn);
  assert.equal(toasts.length, 1, 'genau ein Toast - sonst misst der Test den falschen');
  return toasts[0];
}

const importErgebnis = (over = {}) => ({
  imported: 2, withBirthday: 1, failedList: [], lastName: 'Oma Erna', lastError: null, ...over,
});

test('Import-Toast: „Zu Geburtstagen" nur, wenn das Ziel `calendar` beschreibbar ist', () => {
  const bei = (calendar, over) => withAccess({ contacts: 'write', calendar }, () => (
    toastVon(() => contacts.showImportResult(importErgebnis(over)))
  ));

  const schreibend = bei('write');
  assert.equal(schreibend.action?.label, 'contacts.importOpenBirthdays',
    'mit Schreibrecht auf den Kalender fuehrt der Toast in den Import');
  assert.equal(schreibend.duration, 6000, 'ein Toast mit Aktion bleibt laenger stehen');

  for (const calendar of ['read', 'none']) {
    const toast = bei(calendar);
    assert.equal(toast.action, null,
      `calendar: ${calendar} - /birthdays gehoert dem Kalender, contacts: write sagt darueber nichts`);
    assert.equal(toast.duration, 3000);
    // Die Meldung selbst bleibt vollstaendig - die Zahl ist eine Auskunft ueber
    // den Import, keine Handlung.
    assert.match(toast.message, /contacts\.importDetailBirthday/);
    assert.equal(toast.type, 'success');
  }

  // Der Wiederholen-Knopf fuer fehlgeschlagene Kontakte schreibt in `contacts`
  // und bleibt deshalb, wie der Kalender auch steht.
  const mitFehler = bei('none', { failedList: [{ name: 'X' }] });
  assert.equal(mitFehler.action?.label, 'contacts.importRetry');
});

test('Import-Toast: ein abgeschaltetes Geburtstagsmodul ist dieselbe Sackgasse', () => {
  // Der Router leitet ein haushaltweit abgeschaltetes Modul genauso auf `/`
  // um wie ein gesperrtes - das Flag bliebe liegen wie bei `calendar: none`.
  const toast = withAccess({ contacts: 'write', calendar: 'write' }, () => (
    mitYuvomi({ isModuleDisabled: (modul) => modul === 'birthdays' }, () => (
      toastVon(() => contacts.showImportResult(importErgebnis()))
    ))
  ));
  assert.equal(toast.action, null);
});

test('Der Sprung selbst: ohne `calendar: write` kein Flag und keine Navigation', () => {
  // Die zweite Linie hinter dem Toast: eine Aktion, die vor einem
  // Rechtewechsel angeboten wurde, lebt sechs Sekunden weiter.
  const flags = new Map();
  const vorher = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: (k) => (flags.has(k) ? flags.get(k) : null),
      setItem: (k, v) => { flags.set(k, String(v)); },
      removeItem: (k) => { flags.delete(k); },
    },
  });
  const wege = [];
  try {
    mitYuvomi({ navigate: (pfad) => wege.push(pfad) }, () => {
      for (const calendar of ['none', 'read']) {
        withAccess({ contacts: 'write', calendar }, () => contacts.openBirthdayImport());
        assert.equal(flags.size, 0,
          `calendar: ${calendar} - ein Flag, dessen Seite es nie liest, bliebe liegen und oeffnete den Dialog beim naechsten Besuch`);
        assert.deepEqual(wege, [], `calendar: ${calendar} - und keine Fahrt in eine Umleitung`);
      }
      // Gegenfall: mit Schreibrecht setzt der Sprung sein Flag und faehrt los -
      // sonst waeren die zwei Zeilen darueber auch bei einem toten Sprung gruen.
      withAccess({ contacts: 'write', calendar: 'write' }, () => contacts.openBirthdayImport());
      assert.equal(flags.get('yuvomi:birthdays:autoImport'), '1');
      assert.deepEqual(wege, ['/birthdays']);
    });
  } finally {
    if (vorher) Object.defineProperty(globalThis, 'sessionStorage', vorher);
    else delete globalThis.sessionStorage;
  }
});

// -------------------------------------------------------------------------
// Geburtstage - die Seite, deren Modul `calendar` heisst
// -------------------------------------------------------------------------

const geburtstag = (over = {}) => ({
  id: 9, name: 'Oma Erna', birth_date: '1950-04-03', next_birthday: '2027-04-03',
  next_age: 77, days_until: 12, notes: 'Mag Kuchen', next_name_day: null,
  name_day_days_until: null, photo_data: null, family_user_id: null, ...over,
});

test('Geburtstage fragen `calendar`, nicht `birthdays` - sonst faellt die Frage fail-open aus', () => {
  withAccess({ calendar: 'read' }, () => {
    assert.equal(birthdays.readOnly(), true,
      'server/scopes.js fuehrt calendar, reminders und birthdays unter EINEM Schluessel');
  });
  withAccess({ birthdays: 'read' }, () => {
    assert.equal(birthdays.readOnly(), false,
      'ein Modul dieses Namens gibt es in den Rechten nicht - die Antwort waere still `write`');
  });
  withAccess({ calendar: 'write' }, () => {
    assert.equal(birthdays.readOnly(), false);
  });
});

test('Geburtstagszeile mit Schreibrecht: zwei Knoepfe und zwei Wischflaechen', () => {
  withAccess({ calendar: 'write' }, () => {
    const html = markupOf(birthdays.birthdayItemHtml(geburtstag()));
    assert.match(html, /data-action="edit"/);
    assert.match(html, /data-action="delete"/);
    assert.match(html, /swipe-reveal--edit/);
    assert.match(html, /swipe-reveal--delete/);
    assert.doesNotMatch(html, /swipe-row--static/, 'mit Geste bleibt der Wisch-Chevron');
  });
});

test('Geburtstagszeile mit `calendar: read`: beide Handlungen weg, die Auskunft bleibt', () => {
  withAccess({ calendar: 'read' }, () => {
    const html = markupOf(birthdays.birthdayItemHtml(geburtstag()));
    assert.doesNotMatch(html, /data-action="edit"/);
    assert.doesNotMatch(html, /data-action="delete"/);
    assert.doesNotMatch(html, /swipe-reveal/,
      'eine Reveal-Flaeche ohne Geste kuendigt eine Bedienung an, die es nicht gibt');
    // Ebenso der Wisch-Chevron (`.swipe-row::after`, Muster aus #1426): auf
    // Touch stand der Pfeil an einer Zeile, die sich nicht wischen laesst.
    assert.match(html, /class="swipe-row swipe-row--static"/, 'ohne Geste auch kein Wisch-Chevron');
    assert.doesNotMatch(html, /row-actions/);

    // Nichts davon war ein Zustand, der ohne die Knoepfe unlesbar wuerde - die
    // Zeile traegt ihre Auskunft selbst, und sie ist wirklich gerendert.
    assert.match(html, /Oma Erna/);
    assert.match(html, /in 12 Tagen/, 'der Abstand bleibt (R23: utils/date-format.ts)');
    assert.match(html, /birthdays\.turnsAge/);
    assert.match(html, /Mag Kuchen/);
    assert.match(html, /data-id="9"/);
  });
});

test('Wischgeste der Geburtstage: bei `calendar: read` wird keine Seite verdrahtet', () => {
  // GEMESSEN AN DEN VERDRAHTETEN SEITEN. Die Geste hat kein Markup, das sich
  // pruefen liesse (dieselbe Begruendung wie bei `wireSwipeGestures` in
  // tasks.js). Anders als dort bleibt hier keine Lese-Seite uebrig: beide
  // Richtungen schreiben.
  const host = { querySelectorAll: () => [], querySelector: () => null, addEventListener() {} };
  // DER NUDGE-HINWEIS HAENGT AN DERSELBEN BEDINGUNG und laeuft im
  // Schreibrecht-Fall deshalb wirklich mit - er braucht `window.innerWidth` und
  // `location`, die es in Node nicht gibt (nachgemessen: „location is not
  // defined"). Eine Breite jenseits von 1024px laesst ihn in seiner ersten
  // Zeile zurueckkehren; gemessen wird hier die Verdrahtung, nicht der Hinweis.
  const vorherBreite = globalThis.window.innerWidth;
  globalThis.window.innerWidth = 1280;
  try {
    const schreibend = withAccess({ calendar: 'write' }, () => birthdays.wireBirthdaySwipe(host));
    assert.ok(schreibend.leading, 'mit Schreibrecht oeffnet der Wisch nach vorn das Formular');
    assert.ok(schreibend.trailing, 'und der nach hinten loescht');

    const lesend = withAccess({ calendar: 'read' }, () => birthdays.wireBirthdaySwipe(host));
    assert.equal(lesend.leading, null);
    assert.equal(lesend.trailing, null);
  } finally {
    if (vorherBreite === undefined) delete globalThis.window.innerWidth;
    else globalThis.window.innerWidth = vorherBreite;
  }
});

test('Import-Knopf der Geburtstage: er braucht BEIDE Rechte', () => {
  // Er schreibt Geburtstage (`calendar`) und liest Kontakte (`contacts`) -
  // server/routes/birthdays.js prueft beides, also fragt der Knopf beides.
  // Seit Runde 5 (2026-09-26) steht der Import als Eintrag im EINEN
  // Werkzeugmenue des Kopfs statt als Textknopf daneben; die Rechtefrage ist
  // dieselbe, und ohne Import gibt es kein Menue.
  withAccess({ calendar: 'write', contacts: 'read' }, () => {
    assert.match(birthdays.importActionHtml(), /data-action="import-contacts"/,
      'Kontakte LESEN reicht fuer die Quelle');
  });
  withAccess({ calendar: 'write', contacts: 'none' }, () => {
    assert.equal(birthdays.importActionHtml(), '',
      'ohne Sicht auf Kontakte hat der Import keine Quelle (#1241)');
  });
  withAccess({ calendar: 'read', contacts: 'write' }, () => {
    assert.equal(birthdays.importActionHtml(), '',
      'und ohne Schreibrecht auf das eigene Modul kein Ziel - das war der halbe Befund dieser Seite');
  });
});

// -------------------------------------------------------------------------
// Und die Darstellung der neuen Nadel - ein Guard, weil CSS still versagt
//
// Das Zeichen sieht aus wie der Knopf, den es ersetzt; was es davon
// unterscheidet, steht ausschliesslich im Stylesheet. Gemessen wird die Kaskade an der
// gezeichneten Karte, also das, was am Ende WIRKLICH gilt.
// -------------------------------------------------------------------------

/** Die Nadel einer angehefteten Karte der gezeichneten Notizseite. @param {'read' | 'write'} recht @param {(nadel: any, css: any) => void} fn */
const mitNadel = (recht, fn) => withNotes({ access: recht, notes: [{ id: 5, title: 'Milch', content: 'x', color: '#EFE3BE', pinned: 1, categories: [], can_edit: true }] },
  ({ container }) => fn(one(container, `.note-card--pinned ${recht === 'read' ? 'span' : 'button'}.note-card__pin`), appCss('notes.css')));

test('die Nadel als Zeichen traegt keinen Zeiger, keine Trefferflaeche und keine Hover-Quittung', async () => {
  await mitNadel('read', (nadel, css) => {
    const env = within(css, DESKTOP);
    assert.equal(css.value(nadel, 'cursor', { env }), 'default', 'ein Zeigefinger verspricht eine Handlung');
    assert.equal(css.value(nadel, 'content', { env, pseudo: 'before' }), 'none', 'die Trefferflaeche des ::before gehoert zum Bedienelement, nicht zum Zeichen');
    const grund = unterZeiger(css, nadel, 'background-color');
    assert.equal(grund.zeiger, grund.ruhend, 'keine Hover-Regel darf das Zeichen treffen');
  });
  await mitNadel('write', (nadel, css) => {
    const env = within(css, DESKTOP);
    assert.equal(css.value(nadel, 'cursor', { env }), 'pointer', 'der bedienbare Knopf behaelt ihn');
    assert.notEqual(css.value(nadel, 'content', { env, pseudo: 'before' }), 'none');
    const grund = unterZeiger(css, nadel, 'background-color');
    assert.notEqual(grund.zeiger, grund.ruhend, 'und der Knopf reagiert weiter');
  });
});

test('und das Zeichen faengt die Klicks nicht ab, mit denen die Karte aufgeht', async () => {
  // `.note-card--pinned .note-card__pin` setzt `auto`; am Zeichen muss die Ausnahme gewinnen.
  await mitNadel('read', (nadel, css) => assert.equal(css.value(nadel, 'pointer-events', { env: within(css, DESKTOP) }), 'none',
    'sonst faengt das Zeichen den Klick ab, mit dem die Karte sich oeffnet'));
  await mitNadel('write', (nadel, css) => assert.notEqual(css.value(nadel, 'pointer-events', { env: within(css, DESKTOP) }), 'none', 'der Knopf bleibt antippbar'));
});

test('Leere Geburtstagsliste mit `calendar: read`: kein Anlegen-CTA', () => {
  const vorher = birthdays.state.query;
  birthdays.state.query = '';
  try {
    withAccess({ calendar: 'write' }, () => {
      assert.match(markupOf(birthdays.emptyStateHtml()), /id="birthdays-empty-cta"/);
    });
    withAccess({ calendar: 'read' }, () => {
      const html = markupOf(birthdays.emptyStateHtml());
      assert.doesNotMatch(html, /birthdays-empty-cta/);
      assert.match(html, /birthdays\.emptyTitle/);
    });
  } finally { birthdays.state.query = vorher; }
});

// -------------------------------------------------------------------------
// Die Notiz eines Geburtstags bei `calendar: read` (#1348)
//
// birthdays.css blendet `.birthday-item__notes` unter 560px Traegerbreite aus,
// mit Namenstag schon unter 840px - „wer die Notiz sucht, oeffnet den
// Eintrag". Seit #1311 oeffnete bei `read` aber nichts mehr: auf dem Telefon
// war die Notiz unerreichbar. Die Bauart ist die des Zettels (#1311): der
// Editor-Einstieg oeffnet bei `read` eine eigene Leseansicht mit allem, was
// der Editor zeigt, und ohne ein einziges Bedienelement.
// -------------------------------------------------------------------------

/** Ein Klick in die Liste, wie `closest()` ihn sieht. */
function klickAuf(treffer) {
  return { target: { closest: (sel) => treffer[sel] ?? null } };
}

/** `state.birthdays` fuer die Dauer von `fn` belegen. */
function mitGeburtstagen(liste, fn) {
  const vorher = birthdays.state.birthdays;
  birthdays.state.birthdays = liste;
  try { return fn(); } finally { birthdays.state.birthdays = vorher; }
}

test('Geburtstagszeile: die Textspalte ist fuer Lesende UND Schreibende der Weg zum Eintrag (H8)', () => {
  withAccess({ calendar: 'write' }, () => {
    const html = markupOf(birthdays.birthdayItemHtml(geburtstag()));
    // Bis R8 blieb die Spalte mit Schreibrecht ein `div`: ein Tipp auf die
    // Zeile tat nichts, waehrend der Wisch-Chevron Navigation versprach.
    // `data-md-focus` (R10): im Split landet der Pfeiltasten-Fokus auf diesem
    // Knopf - weitere Attribute aendern nichts an der Regel.
    // Reihenfolgefrei: lit-html setzt gebundene Attribute (data-open) hinter die festen.
    assert.match(html, /<button (?=[^>]*\btype="button")(?=[^>]*\bclass="list-row__main list-row__main--interactive")(?=[^>]*\bdata-open="9")[^>]*>/,
      'mit Schreibrecht ist die Hauptspalte ein Knopf, der den Editor oeffnet');
    assert.doesNotMatch(html, /<div class="list-row__main">/);
    assert.doesNotMatch(html, /swipe-row--static/, 'Schreibende behalten die Geste und ihren Chevron');
  });
  withAccess({ calendar: 'read' }, () => {
    assert.match(markupOf(birthdays.birthdayItemHtml(geburtstag())), /class="swipe-row swipe-row--static"/,
      'Nur-Lesende sehen keinen Chevron, der eine Geste verspricht');
  });
  withAccess({ calendar: 'read' }, () => {
    const html = markupOf(birthdays.birthdayItemHtml(geburtstag()));
    const knopf = /<button (?=[^>]*\btype="button")(?=[^>]*\bclass="list-row__main list-row__main--interactive")(?=[^>]*\bdata-open="9")[^>]*>([\s\S]*?)<\/button>/.exec(html);
    assert.ok(knopf, 'ohne diesen Knopf oeffnet bei `read` gar nichts - und die Notiz ist auf dem Telefon ausgeblendet');
    assert.match(knopf[1], /Oma Erna/, 'der Knopf traegt die Zeile selbst, nicht eine leere Flaeche');
    assert.doesNotMatch(knopf[1], /<div/, 'in einem `button` steht nur Phrasing-Inhalt');
  });
});

test('R17 E7: ein Tipp auf die Geburtstagszeile oeffnet das Leseblatt, Bearbeiten steht primaer am Ende', async () => {
  // Bis R17 ging der Tipp unter der Schwelle direkt in den Editor (H8) - als
  // einzige Liste neben Kalender und Kontakten, die ein Leseblatt oeffnen.
  const eintrag = geburtstag();
  let blatt = null;
  const editor = mitGeburtstagen([eintrag], () => withAccess({ calendar: 'write' }, () => modalOptionen(() => {
    blatt = detailOptionen(() => mitLitDokument(() => birthdays.onListClick(klickAuf({ '[data-open]': { dataset: { open: '9' } } }))));
  })));
  assert.ok(blatt, 'der Tipp oeffnet die geteilte Leseansicht (openDetailView)');
  assert.equal(editor, null, 'und NICHT den Editor - kein Formular, keine Tastatur');
  assert.equal(blatt.title, 'Oma Erna');
  assert.equal(blatt.pane, undefined, 'als Blatt, nicht in der Spalte');
  assert.ok(blatt.sections.some((row) => row.value === 'Mag Kuchen'), 'die Notiz, die die Zeile am Telefon ausblendet');
  assert.deepEqual(blatt.actions.map((a) => [a.id, a.variant, a.align ?? 'end']), [
    ['birthday-detail-delete', 'danger-outline', 'start'],
    ['detail-view-edit', 'primary', 'end'],
  ], 'Loeschen zurueckgenommen am Anfang, Bearbeiten als Primaerknopf am Ende - wie im Termin');

  // Bearbeiten schliesst das Blatt und oeffnet den Editor mit dem Bestand.
  const geschlossen = [];
  let offen = null;
  const vorher = globalThis.__openModal;
  globalThis.__openModal = (opts) => { offen = { ...opts, content: mountedMarkup(opts) }; };
  try {
    await blatt.actions[1].onClick({ close: async (o) => { geschlossen.push(o); } });
  } finally {
    if (vorher === undefined) delete globalThis.__openModal;
    else globalThis.__openModal = vorher;
  }
  assert.deepEqual(geschlossen, [{ force: true }], 'erst geht das Blatt zu');
  assert.ok(offen, 'dann oeffnet der Editor');
  assert.match(offen.content, /id="bd-save"/);
  assert.match(offen.content, /id="bd-name"[^>]*value="Oma Erna"/, 'mit dem Bestand vorbelegt');
});
test('Ein Tipp bei `calendar: read` oeffnet die Leseansicht, und sie zeigt, was der Editor zeigt', () => {
  const eintrag = geburtstag({ name_day: '05-12', reminder_offset: '2880' });
  const offen = mitGeburtstagen([eintrag], () => withAccess({ calendar: 'read' }, () => (
    modalOptionen(() => birthdays.onListClick(klickAuf({ '[data-open]': { dataset: { open: '9' } } })))
  )));
  assert.ok(offen, 'der Tipp oeffnet einen Dialog - Lesen ist erlaubt');
  assert.equal(offen.title, 'Oma Erna');
  assert.match(offen.content, /data-view="read"/);

  // Was der Editor zeigt: Bild, Geburtsdatum, Namenstag, Notiz, Erinnerung.
  assert.match(offen.content, /Mag Kuchen/, 'die Notiz - der Anlass dieses Tickets');
  assert.match(offen.content, /birthdays\.notesLabel/);
  assert.match(offen.content, /birthdays\.birthDateLabel/);
  assert.match(offen.content, /1950/, 'das Geburtsdatum mit seinem Jahr, nicht der naechste Termin');
  assert.match(offen.content, /birthdays\.nameDay</);
  assert.match(offen.content, /12\. Mai/, 'der Namenstag als Tag und Monat, wie im Editor - ohne Jahr');
  assert.match(offen.content, /reminders\.offset2days/, 'die Erinnerung heisst wie im Editor');
  assert.match(offen.content, /birthday-avatar-editor--static/);
  assert.match(offen.content, /OE/, 'das Bild in der Fassung des Editors, hier die Initialen');

  // Und kein einziges Bedienelement: jedes Stueck des Editors schreibt.
  assert.doesNotMatch(offen.content, /<(input|textarea|select|button)\b/);
  assert.doesNotMatch(offen.content, /yuvomi-datepicker|bd-save|bd-delete|bd-photo/);
});

test('Leseansicht: eine eigene Erinnerung steht als Dauer da, eine fehlende als „am Tag"', () => {
  const inhalt = (over) => withAccess({ calendar: 'read' }, () => (
    modalOptionen(() => birthdays.openBirthdayModal({ mode: 'edit', birthday: geburtstag(over) }))
  )).content;

  const eigen = inhalt({ reminder_offset: 'custom', reminder_custom_amount: 3, reminder_custom_unit: 'weeks' });
  assert.match(eigen, /reminders\.offsetLabel/);
  assert.match(eigen, /3 Wochen/, 'Anzahl und Einheit des Editors, mit der Pluralform aus Intl');
  assert.doesNotMatch(eigen, /reminders\.offsetCustom/,
    '„Benutzerdefiniert…" ist ein Auswahl-Label, keine Auskunft');

  assert.match(inhalt({ reminder_offset: '' }), /reminders\.offsetNone/,
    '„Keine" ist ein Zustand, den der Editor zeigt');

  // Aus den Kontakten uebernommene Geburtstage tragen `null`, und der Server
  // erinnert dann am Tag selbst. Bis #1363 schwieg die Leseansicht hier, weil
  // der Editor „1 Tag vorher" behauptete; seit er dem Server folgt, sagt sie
  // dasselbe wie er.
  const ohne = inhalt({ reminder_offset: null });
  assert.match(ohne, /reminders\.offsetLabel/, 'die Zeile steht da');
  assert.equal(leseErinnerung(ohne), 'birthdays.reminderOnDay', 'und nennt den Tag selbst');
  assert.doesNotMatch(ohne, /reminders\.offsetAtTime/, 'nicht mit dem Startzeitpunkt des Kalenders');
  assert.doesNotMatch(ohne, /reminders\.offset1day/, 'nicht die fruehere Behauptung des Editors');
  assert.match(ohne, /Mag Kuchen/, 'der Rest steht trotzdem da');

  // Die Notiz ist Nutzertext und geht durch esc().
  const roh = inhalt({ notes: '<img src=x onerror=alert(1)>' });
  assert.doesNotMatch(roh, /<img src=x/);
  assert.match(roh, /&lt;img src=x/);
});

// -------------------------------------------------------------------------
// Ein Geburtstag ohne gespeicherte Erinnerung (#1363)
//
// Vier Wege legen einen Geburtstag mit `reminder_offset = NULL` an, und der
// Server erinnert dann am Tag selbst (`getOffsetMinutes()` rechnet `null` als
// 0). Der Editor zeigte „1 Tag vorher" und schrieb es beim naechsten Speichern
// fest. Entschieden: der Editor folgt dem Server, und er schreibt eine
// Erinnerung nur, wenn jemand eine waehlt.
// -------------------------------------------------------------------------

/** Der Wert der Erinnerungszeile in der Leseansicht, oder null ohne Zeile. */
function leseErinnerung(html) {
  const treffer = /<span class="detail-row__label">reminders\.offsetLabel<\/span>\s*<span class="detail-row__value">([^<]*)<\/span>/.exec(html);
  return treffer ? treffer[1] : null;
}

/**
 * Die Optionen einer Auswahl aus dem gerenderten Markup. `gewaehlt` ist, was
 * ein Browser zeigt: die Option mit `selected`, ohne eine solche die erste.
 */
function auswahlAusMarkup(html, id) {
  const block = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html);
  assert.ok(block, `keine Auswahl #${id} im Markup`);
  // fake-dom schreibt ein leeres Attribut nackt (`<option value>`, lit-html).
  const optionen = [...block[1].matchAll(/<option value(?:="([^"]*)")?([^>]*)>([^<]*)<\/option>/g)]
    .map(([, value = '', attrs, label]) => ({ value, selected: /\bselected\b/.test(attrs), label }));
  assert.ok(optionen.length, `#${id} ohne Optionen - der Leser passt nicht mehr zum Markup`);
  return { optionen, gewaehlt: optionen.find((o) => o.selected) ?? optionen[0] };
}

/** Ein Element, wie `onSave(panel)` es anfasst: Wert, Handler, sonst nichts. */
function editorElement(felder = {}) {
  const handler = {};
  return {
    value: '', hidden: false, disabled: false, ...felder,
    handlers: handler,
    addEventListener(type, fn) { (handler[type] ??= []).push(fn); },
    async feuern(type) { for (const fn of handler[type] ?? []) await fn({ target: this }); },
    click() {}, focus() {}, replaceChildren() {}, insertAdjacentHTML() {},
  };
}

/**
 * Eine Auswahl mit Browser-Verhalten: sie steht, wo das Markup sie hinstellt,
 * und nimmt nur Werte an, fuer die es eine Option gibt - sonst steht sie wie
 * `select.value = 'x'` im Browser auf ''. Ohne das koennte ein Test eine
 * Vorgabe waehlen, die der Editor gar nicht anbietet.
 */
function editorAuswahl(html, id) {
  const { optionen, gewaehlt } = auswahlAusMarkup(html, id);
  let wert = gewaehlt.value;
  const el = editorElement();
  Object.defineProperty(el, 'value', {
    get: () => wert,
    set: (neu) => { wert = optionen.some((o) => o.value === String(neu)) ? String(neu) : ''; },
  });
  return el;
}

/**
 * Oeffnet den Editor mit Schreibrecht, verdrahtet ihn gegen eine Attrappe aus
 * seinem eigenen Markup, laesst `bedienen` daran drehen und klickt Speichern.
 * Zurueck kommt, was an den Server ging - durch JSON, wie in api.js: ein Feld
 * mit `undefined` kaeme dort gar nicht an.
 */
async function geburtstagSpeichern(eintrag, { mode = 'edit', bedienen = async () => {}, roh = false } = {}) {
  const optionen = withAccess({ calendar: 'write' }, () => modalOptionen(
    () => birthdays.openBirthdayModal({ mode, birthday: mode === 'edit' ? eintrag : null }),
  ));
  assert.ok(optionen, 'mit Schreibrecht geht der Editor auf');
  const html = optionen.content;
  const betrag = /id="bd-reminder-custom-amount"[^>]*value="([^"]*)"/.exec(html);
  assert.ok(betrag, 'das Anzahl-Feld der eigenen Angabe steht im Markup');
  const el = {
    '#bd-name': editorElement({ value: eintrag.name }),
    '#birthday-preview': editorElement(),
    '#bd-photo': editorElement(),
    '#bd-remove-photo': editorElement(),
    '#bd-birth-date': editorElement({ value: eintrag.birth_date }),
    // "Jahr unbekannt" (#2095, utils/birth-date.ts): Haken, Monat, Tag.
    '#bd-birth-date-yearless': editorElement({ hidden: true }),
    '#bd-birth-date-month': editorElement(),
    '#bd-birth-date-day': editorElement(),
    '#bd-birth-date-year-unknown': editorElement({ checked: false }),
    '#bd-notes': editorElement({ value: eintrag.notes ?? '' }),
    '#bd-name-day-month': editorElement(),
    '#bd-name-day-day': editorElement(),
    '#bd-name-day-clear': editorElement(),
    '#bd-reminder-offset': editorAuswahl(html, 'bd-reminder-offset'),
    '#bd-reminder-custom': editorElement(),
    '#bd-reminder-custom-amount': editorElement({ value: betrag[1] }),
    '#bd-reminder-custom-unit': editorAuswahl(html, 'bd-reminder-custom-unit'),
    '#bd-cancel': editorElement(),
    '#bd-delete': editorElement(),
    '#bd-save': editorElement(),
  };
  optionen.onSave({ querySelector: (sel) => el[sel] ?? null });
  await bedienen(el);

  const gesendet = [];
  const vorher = {
    api: globalThis.__apiStub,
    toast: globalThis.window.yuvomi?.showToast,
    liste: birthdays.state.birthdays,
  };
  const mitschreiben = (method) => async (path, body) => {
    gesendet.push({ method, path, body: JSON.parse(JSON.stringify(body)) });
    return { data: { id: 9 } };
  };
  globalThis.__apiStub = { get: async () => ({ data: vorher.liste }), post: mitschreiben('post'), put: mitschreiben('put') };
  globalThis.window.yuvomi = globalThis.window.yuvomi ?? {};
  const toasts = [];
  globalThis.window.yuvomi.showToast = (text, art) => { toasts.push({ text, art }); };
  // Feldfehler (R23, D8): wo das Formular einen Fehler an ein Feld schreibt.
  const felder = [];
  const vorherFeld = globalThis.__reportFieldError;
  globalThis.__reportFieldError = (feld, text) => { felder.push({ feld: Object.keys(el).find((k) => el[k] === feld) ?? '?', text }); };
  try {
    await el['#bd-save'].feuern('click');
  } finally {
    globalThis.__apiStub = vorher.api;
    globalThis.window.yuvomi.showToast = vorher.toast;
    globalThis.__reportFieldError = vorherFeld;
    birthdays.state.birthdays = vorher.liste;
  }
  if (roh) return { gesendet, toasts, felder, el };
  assert.equal(gesendet.length, 1, 'genau ein Schreibaufruf - sonst misst der Test den Speichern-Weg nicht');
  return gesendet[0];
}

const ERINNERUNGSFELDER = ['reminder_offset', 'reminder_custom_amount', 'reminder_custom_unit'];

// Folge auf #2364: "Bild entfernen" verschwindet unter dem Fokus. Der Fokus
// gehoert danach an "Bild waehlen" (#birthday-preview) daneben - der Handler
// rief einen nie deklarierten Namen und warf, der Fokus fiel auf BODY.
test('Bild entfernen: der Fokus geht an "Bild waehlen", nicht an BODY', async () => {
  /** @type {string | null} */
  let fokus = null;
  const { body } = await geburtstagSpeichern(geburtstag({ photo_data: 'data:image/png;base64,AAAA' }), {
    // Der Helfer leitet `bedienen` aus seinem Vorgabewert ab (ohne Parameter).
    bedienen: /** @type {any} */ (/** @param {Record<string, any>} el */ async (el) => {
      el['#birthday-preview'].focus = () => { fokus = '#birthday-preview'; };
      el['#bd-remove-photo'].focus = () => { fokus = '#bd-remove-photo'; };
      // Die Vorschau zeichnet mit lit-html (draw): dafuer gilt dessen Dokument.
      await mitLitDokument(() => el['#bd-remove-photo'].feuern('click'));
      assert.equal(el['#bd-remove-photo'].hidden, true, 'ohne Bild verschwindet der Knopf');
    }),
  });
  assert.equal(fokus, '#birthday-preview', 'der Fokus landet auf dem Bildwaehler daneben');
  assert.equal(body.photo_data, null, 'das Bild ist wirklich weg');
});

// Der Knopf folgt dem Bild, nicht nur dem Entfernen: tippt jemand den Namen,
// zeichnet die Vorschau neu und mit ihr der Knopf (renderPreview).
test('Bild entfernen: der Knopf folgt dem Bild, auch beim Tippen des Namens', async () => {
  for (const [photo, hidden] of [['data:image/png;base64,AAAA', false], [null, true]]) {
    /** @type {boolean | null} */
    let gesehen = null;
    await geburtstagSpeichern(geburtstag({ photo_data: photo }), {
      bedienen: /** @type {any} */ (/** @param {Record<string, any>} el */ async (el) => {
        el['#bd-remove-photo'].hidden = !hidden;
        await mitLitDokument(() => el['#bd-name'].feuern('input'));
        gesehen = el['#bd-remove-photo'].hidden;
      }),
    });
    assert.equal(gesehen, hidden, `${photo ? 'mit' : 'ohne'} Bild: hidden=${hidden}`);
  }
});

// #2095: "Jahr unbekannt" im Editor. Angehakt gehen Monat und Tag mit dem
// Platzhalterjahr und der Marke an den Server, nie ein erfundenes Jahr; ohne
// Haken bleibt das Datum, wie der Datumswaehler es zeigt.
test('Jahr unbekannt: der Editor schickt Monat, Tag und die Marke (#2095)', async () => {
  const ohneJahr = await geburtstagSpeichern(geburtstag(), {
    bedienen: async (el) => {
      el['#bd-birth-date-year-unknown'].checked = true;
      el['#bd-birth-date-month'].value = '07';
      el['#bd-birth-date-day'].value = '18';
    },
  });
  assert.equal(ohneJahr.body.year_unknown, true);
  assert.equal(ohneJahr.body.birth_date, '2000-07-18');

  const mitJahr = await geburtstagSpeichern(geburtstag(), {
    bedienen: /** @type {any} */ (async (/** @type {any} */ el) => { el['#bd-birth-date'].value = '1950-04-04'; }),
  });
  assert.equal(mitJahr.body.year_unknown, false);
  assert.equal(mitJahr.body.birth_date, '1950-04-04');

  const { gesendet, toasts, felder } = await geburtstagSpeichern(geburtstag(), {
    roh: true,
    bedienen: async (el) => {
      el['#bd-birth-date-year-unknown'].checked = true;
      el['#bd-birth-date-month'].value = '07';
    },
  });
  assert.equal(gesendet.length, 0, 'ohne Tag geht nichts an den Server');
  // R23 (D8): der Fehler steht am Feld, nicht als Toast.
  assert.deepEqual(felder, [{ feld: '#bd-birth-date-month', text: 'birthdays.yearlessIncomplete' }], JSON.stringify({ felder, toasts }));
  assert.deepEqual(toasts, []);
});

// #2124: aendert sich das Datum am Kontakt, waehrend der Dialog offen ist, darf
// eine Notiz es nicht zuruecksetzen - der Server saehe ein von Hand gesetztes
// Datum und beendete das Folgen.
test('#2124: das Datum geht nur mit, wenn es im Dialog geaendert wurde', async () => {
  const notiz = await geburtstagSpeichern(geburtstag(), {
    bedienen: /** @type {any} */ (async (/** @type {any} */ el) => { el['#bd-notes'].value = 'Kuchen'; }),
  });
  assert.equal(notiz.body.notes, 'Kuchen');
  assert.equal('birth_date' in notiz.body, false);
  assert.equal('year_unknown' in notiz.body, false);

  const ohneJahr = /** @type {any} */ (geburtstag({ birth_date: '2000-04-03', year_unknown: 1 }));
  const haken = async (/** @type {any} */ el) => {
    el['#bd-birth-date-year-unknown'].checked = true;
    el['#bd-birth-date-month'].value = '04';
    el['#bd-birth-date-day'].value = '03';
  };
  const gleich = await geburtstagSpeichern(ohneJahr, { bedienen: /** @type {any} */ (haken) });
  assert.equal('birth_date' in gleich.body || 'year_unknown' in gleich.body, false, 'ohne Jahr, unveraendert');

  // Nur der Haken: beide Felder zusammen, der Server braucht das Jahr dazu.
  const { body } = await geburtstagSpeichern(ohneJahr);
  assert.deepEqual([body.birth_date, body.year_unknown], ['2000-04-03', false]);

  const neu = await geburtstagSpeichern(geburtstag(), { mode: 'create' });
  assert.deepEqual([neu.body.birth_date, neu.body.year_unknown], ['1950-04-03', false], 'ein neuer schickt beides immer');
});

test('Geburtstag: Name und Datum sind Pflicht, der Fehler steht am Feld (R23, D8)', async () => {
  const { gesendet, toasts, felder } = await geburtstagSpeichern(geburtstag(), {
    roh: true,
    bedienen: async (el) => {
      el['#bd-name'].value = '  ';
      el['#bd-birth-date'].value = '';
    },
  });
  assert.equal(gesendet.length, 0);
  assert.deepEqual(felder.map((f) => f.feld), ['#bd-name', '#bd-birth-date'], JSON.stringify({ felder, toasts }));
  assert.deepEqual(toasts, [], 'kein Sammel-Toast');
  const html = withAccess({ calendar: 'write' }, () => modalOptionen(
    () => birthdays.openBirthdayModal({ mode: 'create', birthday: null }),
  )).content;
  assert.match(html, /for="bd-name">[^<]*<span class="required-marker"/, 'Stern am Namen');
  assert.match(html, /id="bd-name"[^>]*\srequired/, 'und required');
  assert.match(html, /for="bd-birth-date" id="bd-birth-date-label">[^<]*<span class="required-marker"/, 'Stern am Datum');
  assert.match(html, /<yuvomi-datepicker id="bd-birth-date" type="date" required/, 'und required');
});

test('eigene Angabe mit ungueltiger Anzahl: der Editor speichert nicht und sagt es ueber t() (Nachzug zu #1384)', async () => {
  for (const anzahl of ['0', '1000', '1.5', '']) {
    const { gesendet, toasts } = await geburtstagSpeichern(geburtstag(), {
      roh: true,
      bedienen: async (el) => {
        el['#bd-reminder-offset'].value = 'custom';
        el['#bd-reminder-custom-amount'].value = anzahl;
      },
    });
    assert.equal(gesendet.length, 0, `Anzahl ${JSON.stringify(anzahl)}: nichts geht an den Server`);
    assert.deepEqual(toasts.map((toast) => toast.text), ['birthdays.reminderAmountInvalid{"max":999}'],
      `Anzahl ${JSON.stringify(anzahl)}: der Hinweis kommt aus t(), nicht als Servermeldung`);
  }
});

test('eine gespeicherte Anzahl ausserhalb 1-999 blockiert nicht, wenn niemand die Erinnerung anfasst', async () => {
  // #1384 sagt zu: ein gespeicherter Wert, wie er auch sei, laesst eine
  // Namensaenderung nie scheitern. Die Pruefung gilt nur dem, was mitgeht.
  const eintrag = geburtstag({ reminder_offset: 'custom', reminder_custom_amount: 1500, reminder_custom_unit: 'days' });
  const { gesendet, toasts } = await geburtstagSpeichern(eintrag, {
    roh: true,
    bedienen: async (el) => { el['#bd-name'].value = 'Oma Erna M.'; },
  });
  assert.deepEqual(toasts.map((toast) => toast.text).filter((text) => text.includes('reminderAmountInvalid')), [],
    'kein Hinweis zu einer Erinnerung, die nicht mitgeht');
  assert.equal(gesendet.length, 1, 'gespeichert wird trotzdem');
  assert.equal(gesendet[0].body.name, 'Oma Erna M.');
  assert.ok(ERINNERUNGSFELDER.every((feld) => !(feld in gesendet[0].body)), 'die unberuehrte Erinnerung geht nicht mit');
});

test('Vorgabe nach getippter ungueltiger Anzahl: gespeichert wird ohne Anzahl und Einheit', async () => {
  const gesendet = await geburtstagSpeichern(geburtstag(), {
    bedienen: async (el) => {
      el['#bd-reminder-custom-amount'].value = '0';
      el['#bd-reminder-offset'].value = '2880';
    },
  });
  assert.equal(gesendet.body.reminder_offset, '2880');
  assert.ok(!('reminder_custom_amount' in gesendet.body) && !('reminder_custom_unit' in gesendet.body),
    'das verborgene Feld laesst das Speichern nicht scheitern');
});

test('Geburtstag ohne gespeicherte Erinnerung: der Editor zeigt den Tag selbst, wie der Server erinnert', () => {
  const editor = (birthday, mode = 'edit') => withAccess({ calendar: 'write' }, () => modalOptionen(
    () => birthdays.openBirthdayModal({ mode, birthday }),
  )).content;

  for (const eintrag of [geburtstag({ reminder_offset: null }), geburtstag()]) {
    const { gewaehlt } = auswahlAusMarkup(editor(eintrag), 'bd-reminder-offset');
    assert.equal(gewaehlt.value, '0', `ohne Wert (${eintrag.reminder_offset}) steht die Auswahl auf dem Tag selbst`);
    assert.equal(gewaehlt.label, 'birthdays.reminderOnDay', '„Am Tag selbst", ein eigener Schluessel');
  }

  // Der Kalender-Schluessel „Zum Startzeitpunkt" gehoert dem Kalender: ein
  // Geburtstag hat keinen Startzeitpunkt, erinnert wird mittags am Tag.
  const { optionen } = auswahlAusMarkup(editor(geburtstag({ reminder_offset: null })), 'bd-reminder-offset');
  assert.ok(!optionen.some((o) => o.label === 'reminders.offsetAtTime'), 'kein Kalender-Label im Geburtstags-Editor');
  assert.equal(optionen.filter((o) => o.value === '0').length, 1, 'genau eine Option fuer den Tag selbst');

  // Gegenfaelle: ein gespeicherter Wert steht, wie er ist, und ein NEUER
  // Geburtstag beginnt weiter bei „1 Tag vorher".
  assert.equal(auswahlAusMarkup(editor(geburtstag({ reminder_offset: '2880' })), 'bd-reminder-offset').gewaehlt.value, '2880');
  assert.equal(auswahlAusMarkup(editor(null, 'create'), 'bd-reminder-offset').gewaehlt.value, '1440');
});

test('Editor und Leseansicht nennen fuer jeden gespeicherten Wert dieselbe Erinnerung', () => {
  for (const reminder_offset of [null, '', '0', '1440', '2880', '10080', '20160', '15', '-90', '01440']) {
    const eintrag = geburtstag({ reminder_offset });
    const editor = withAccess({ calendar: 'write' }, () => modalOptionen(
      () => birthdays.openBirthdayModal({ mode: 'edit', birthday: eintrag }),
    )).content;
    const lesen = withAccess({ calendar: 'read' }, () => modalOptionen(
      () => birthdays.openBirthdayModal({ mode: 'edit', birthday: eintrag }),
    )).content;
    assert.equal(leseErinnerung(lesen), auswahlAusMarkup(editor, 'bd-reminder-offset').gewaehlt.label,
      `gespeichert: ${JSON.stringify(reminder_offset)}`);
  }
});

test('„Weitere Einstellungen" klappt fuer `null` auf wie fuer \'0\' - beide heissen „Am Tag selbst"', () => {
  // Die Entscheidung trifft der Aufrufer; die Falte (`advancedSectionMarkup`,
  // utils/fold-markup.ts) traegt sie als `open` am <details>.
  const aufgeklappt = (over) => {
    const html = withAccess({ calendar: 'write' }, () => modalOptionen(() => birthdays.openBirthdayModal({
      mode: 'edit', birthday: geburtstag({ notes: null, name_day: null, ...over }),
    }))).content;
    const falte = /<details class="form-advanced"[^>]*>/.exec(html)?.[0];
    assert.ok(falte, 'der Editor baut „Weitere Einstellungen" als Falte');
    return /\bopen\b/.test(falte);
  };

  assert.equal(aufgeklappt({ reminder_offset: '0' }), true, '„Am Tag selbst" weicht von der Vorgabe ab');
  assert.equal(aufgeklappt({ reminder_offset: null }), true, 'NULL heisst dasselbe und klappt genauso auf');
  assert.equal(aufgeklappt({}), true, 'ein fehlendes Feld ebenso');

  // Gegenfaelle: die Vorgabe eines neuen Geburtstags klappt nicht auf, „Keine"
  // wie bisher auch nicht, jede andere Vorgabe schon - und die Notiz oeffnet
  // unabhaengig von der Erinnerung.
  assert.equal(aufgeklappt({ reminder_offset: '1440' }), false);
  assert.equal(aufgeklappt({ reminder_offset: '' }), false);
  assert.equal(aufgeklappt({ reminder_offset: '2880' }), true);
  assert.equal(aufgeklappt({ reminder_offset: '1440', notes: 'Mag Kuchen' }), true);
});

test('Oeffnen und Speichern ohne Aenderung schreibt keine Erinnerung', async () => {
  const ohne = await geburtstagSpeichern(geburtstag({ reminder_offset: null }));
  assert.equal(ohne.method, 'put');
  assert.equal(ohne.path, '/birthdays/9');
  assert.equal(ohne.body.name, 'Oma Erna', 'der Rest des Editors geht mit - gespeichert wurde wirklich');
  for (const feld of ERINNERUNGSFELDER) {
    assert.ok(!(feld in ohne.body), `${feld} bleibt weg, also bleibt NULL stehen`);
  }

  // Auch ein gespeicherter Wert wird nicht neu geschrieben, und mit ihm nicht
  // Anzahl und Einheit der eigenen Angabe, die verborgen mitstehen.
  const mit = await geburtstagSpeichern(geburtstag({ reminder_offset: '2880' }));
  for (const feld of ERINNERUNGSFELDER) assert.ok(!(feld in mit.body), feld);
});

test('Eine gewaehlte Erinnerung wird geschrieben', async () => {
  const waehle = (wert) => async (el) => {
    el['#bd-reminder-offset'].value = wert;
    await el['#bd-reminder-offset'].feuern('change');
  };

  const vorher = await geburtstagSpeichern(geburtstag({ reminder_offset: null }), { bedienen: waehle('2880') });
  assert.equal(vorher.body.reminder_offset, '2880');

  // Den Tag selbst gibt es als Vorgabe: wer ihn waehlt, bekommt ihn.
  const amTag = await geburtstagSpeichern(geburtstag({ reminder_offset: '1440' }), { bedienen: waehle('0') });
  assert.equal(amTag.body.reminder_offset, '0');

  const keine = await geburtstagSpeichern(geburtstag({ reminder_offset: null }), { bedienen: waehle('') });
  assert.equal(keine.body.reminder_offset, '', '„Keine" ist eine Wahl und wird geschrieben');

  // Eine eigene Angabe: nur die Anzahl geaendert, und alle drei Felder gehen mit.
  const eigen = await geburtstagSpeichern(
    geburtstag({ reminder_offset: 'custom', reminder_custom_amount: 3, reminder_custom_unit: 'weeks' }),
    { bedienen: async (el) => { el['#bd-reminder-custom-amount'].value = '4'; } },
  );
  assert.deepEqual(
    ERINNERUNGSFELDER.map((feld) => eigen.body[feld]),
    ['custom', '4', 'weeks'],
  );

  // Ein neuer Geburtstag schreibt, was die Auswahl zeigt.
  const neu = await geburtstagSpeichern(geburtstag(), { mode: 'create' });
  assert.equal(neu.method, 'post');
  assert.deepEqual(ERINNERUNGSFELDER.map((feld) => neu.body[feld]), ['1440', '1', 'days']);
});

// -------------------------------------------------------------------------
// Ein gespeicherter Wert, den der Editor nicht mehr anbietet (#1367)
//
// Bis v1.6.5 bot der Editor '15', '60' und '20160' an, und `POST`/`PUT
// /birthdays` nehmen jede Zahl an. Der Server erinnert so viele Minuten vor
// 12:00 (`getOffsetMinutes()`), der Editor stand ohne passende Option auf der
// ersten, „Keine". Wer dort „Keine" waehlte, um die Erinnerung abzuschalten,
// aenderte nichts - und sie lief weiter.
// -------------------------------------------------------------------------

/** Der Editor mit Schreibrecht, als Markup. */
const geburtstagsEditor = (eintrag) => withAccess({ calendar: 'write' }, () => modalOptionen(
  () => birthdays.openBirthdayModal({ mode: 'edit', birthday: eintrag }),
)).content;

test('Ein Wert, den der Editor nicht anbietet, steht als eigene Option da, wie er wirkt', () => {
  const faelle = [
    ['20160', /^birthdays\.reminderBefore\{.*2 Wochen/],
    ['15', /^birthdays\.reminderBefore\{.*15 Minuten/],
    ['60', /^birthdays\.reminderBefore\{.*1 Stunde\b/],
    ['4320', /^birthdays\.reminderBefore\{.*3 Tage/],
    ['-90', /^birthdays\.reminderAfterNoon\{.*90 Minuten/],
  ];
  for (const [reminder_offset, beschriftung] of faelle) {
    const { optionen, gewaehlt } = auswahlAusMarkup(geburtstagsEditor(geburtstag({ reminder_offset })), 'bd-reminder-offset');
    assert.equal(gewaehlt.value, reminder_offset, `${reminder_offset}: die Auswahl traegt den gespeicherten Wert`);
    assert.match(gewaehlt.label, beschriftung, `${reminder_offset}: benannt nach der Wirkung`);
    assert.notEqual(gewaehlt.label, 'reminders.offsetNone', 'nicht „Keine" - der Server erinnert');
    assert.ok(optionen.some((o) => o.value === ''), '„Keine" bleibt waehlbar');
    assert.equal(optionen.at(-1).value, 'custom', 'die eigene Angabe bleibt die letzte Option');
  }

  // Die Option gibt es nur fuer diesen Eintrag: ein Geburtstag mit einer
  // Vorgabe bekommt keine zusaetzliche.
  const vorgabe = auswahlAusMarkup(geburtstagsEditor(geburtstag({ reminder_offset: '2880' })), 'bd-reminder-offset');
  assert.deepEqual(vorgabe.optionen.map((o) => o.value), ['', '0', '1440', '2880', '10080', 'custom']);

  // Ein Wert, der in anderer Schreibweise dasselbe tut wie eine Vorgabe, steht
  // auf der Vorgabe - und ein unlesbarer auf dem Tag selbst, wie der Server
  // ihn liest (`parseInt(...) || 0`).
  assert.equal(auswahlAusMarkup(geburtstagsEditor(geburtstag({ reminder_offset: '01440' })), 'bd-reminder-offset').gewaehlt.value, '1440');
  assert.equal(auswahlAusMarkup(geburtstagsEditor(geburtstag({ reminder_offset: 'abc' })), 'bd-reminder-offset').gewaehlt.value, '0');

  // Der gespeicherte Wert steht jetzt im Markup, und die API nimmt jeden Text:
  // lit-html bindet ihn als Attribut (setAttribute), er wird nie Markup. Der
  // Serialisierer maskiert im Attribut nur `&` und `"` - deshalb der Baum.
  const angriff = '5"><img src=x onerror=alert(1)>';
  const roh = geburtstagsEditor(geburtstag({ reminder_offset: angriff }));
  const baum = parseHtml(roh);
  assert.equal(select(baum, 'img').length, 0, 'kein eingeschleustes Element');
  assert.ok(select(baum, '#bd-reminder-offset option').some((o) => o.getAttribute('value') === angriff),
    'der Wert steht unveraendert als Attribut der Option');
});

test('Ein unbekannter Wert bleibt beim Speichern ohne Wahl stehen, „Keine" schaltet ihn ab', async () => {
  const eintrag = () => geburtstag({ reminder_offset: '20160' });

  const unberuehrt = await geburtstagSpeichern(eintrag());
  assert.equal(unberuehrt.body.name, 'Oma Erna', 'gespeichert wurde wirklich');
  for (const feld of ERINNERUNGSFELDER) {
    assert.ok(!(feld in unberuehrt.body), `${feld} bleibt weg, also bleiben die zwei Wochen stehen`);
  }

  // Der eigentliche Fall: wer „Keine" waehlt, will die Erinnerung loswerden.
  // Stand die Auswahl schon auf „Keine", war das keine Aenderung und ging nie
  // an den Server.
  const keine = await geburtstagSpeichern(eintrag(), {
    bedienen: async (el) => {
      el['#bd-reminder-offset'].value = '';
      await el['#bd-reminder-offset'].feuern('change');
    },
  });
  assert.equal(keine.body.reminder_offset, '', '„Keine" geht an den Server');
});

test('Geburtstags-Dialog: Editor mit Schreibrecht, bei `read` kein Anlegen und kein Editor', () => {
  // Gegenfall: mit Schreibrecht steht der ganze Editor da - sonst waeren die
  // Zusicherungen oben auch gruen, wenn der Abgreifer gar nichts saehe.
  const schreibend = withAccess({ calendar: 'write' }, () => (
    modalOptionen(() => birthdays.openBirthdayModal({ mode: 'edit', birthday: geburtstag() }))
  ));
  assert.match(schreibend.content, /id="bd-save"/);
  assert.match(schreibend.content, /id="bd-notes"/);
  assert.doesNotMatch(schreibend.content, /data-view="read"/);

  const angelegt = withAccess({ calendar: 'read' }, () => (
    modalOptionen(() => birthdays.openBirthdayModal({ mode: 'create' }))
  ));
  assert.equal(angelegt, null, 'ein Dialog zum Anlegen ginge bei `read` nur ins 403');

  // Ein Stift aus einem aelteren Render findet weiter den Riegel.
  const alt = mitGeburtstagen([geburtstag()], () => withAccess({ calendar: 'read' }, () => (
    modalOptionen(() => birthdays.onListClick(klickAuf({ '[data-action]': { dataset: { action: 'edit', id: '9' } } })))
  )));
  assert.equal(alt, null);
});

// Die Dauer einer eigenen Erinnerung (#1365): unter englischer Oberflaeche mit
// Region de-DE stand „3 Wochen" da - der Zahlformatierer der Region lieferte
// auch das Wort. Das Wort gehoert der UI-Sprache (`__locale`), die Zahl der
// Region (`__formatLocale`). Der Stub von formatUnit ist ein Nachbau;
// test:region-presets haelt ihn am Original.
test('Leseansicht: die Dauer spricht die UI-Sprache, die Ziffern bleiben die der Region (#1365)', () => {
  const vorher = { locale: globalThis.__locale, formatLocale: globalThis.__formatLocale };
  const lesen = (over) => withAccess({ calendar: 'read' }, () => (
    modalOptionen(() => birthdays.openBirthdayModal({ mode: 'edit', birthday: geburtstag(over) }))
  )).content;
  const dauer = () => lesen({ reminder_offset: 'custom', reminder_custom_amount: 3, reminder_custom_unit: 'weeks' });
  try {
    globalThis.__locale = 'en';
    globalThis.__formatLocale = 'de-DE';
    assert.match(dauer(), /3 weeks/);
    // Ohne gespeicherten Wert bleibt es beim Tag selbst (#1363) - ein
    // Schluessel, kein Zahlwort; der Stub-t() gibt ihn als Schluessel aus.
    assert.equal(leseErinnerung(lesen({ reminder_offset: null })), 'birthdays.reminderOnDay');
    const locale = (code) => JSON.parse(readFileSync(new URL(`../public/locales/${code}.json`, import.meta.url), 'utf8'));
    assert.equal(locale('en').birthdays.reminderOnDay, 'On the day');
    assert.equal(locale('de').birthdays.reminderOnDay, 'Am Tag selbst');
    globalThis.__formatLocale = 'ar-SA';
    assert.match(dauer(), /٣ weeks/, 'die Ziffern der Region, das Wort der Sprache');
  } finally {
    globalThis.__locale = vorher.locale;
    globalThis.__formatLocale = vorher.formatLocale;
  }
});

// -------------------------------------------------------------------------
// Leertexte bei `read` (#1348): die drei Seiten aus P1
//
// Der CTA war seit #1311 weg, der Satz, der zu ihm einlud, nicht: „Neue
// Kontakte über den + Button hinzufügen" unter einer Liste ohne +-Knopf.
// Beschreibung und Hinweis laden auf allen drei Seiten zum Anlegen ein, also
// gehen beide; der Titel nennt den Zustand und bleibt.
// -------------------------------------------------------------------------

test('Leerzustaende bei `read`: kein Satz, der zu einem fehlenden Knopf schickt', () => {
  const vorherNotes = { ...notes.state };
  const vorherQuery = birthdays.state.query;
  Object.assign(notes.state, { notes: [], filterQuery: '', filterCreator: '', filterCategoryIds: [] });
  birthdays.state.query = '';
  const seiten = [
    ['contacts', 'calendar', () => markupOf(contacts.contactsEmptyStateHtml(false)), 'contacts'],
    ['notes', 'calendar', () => notesEmpty(false), 'notes'],
    ['calendar', 'contacts', () => markupOf(birthdays.emptyStateHtml()), 'birthdays'],
  ];
  try {
    for (const [modul, anderes, leer, ns] of seiten) {
      const beschreibung = new RegExp(`${ns}\\.emptyDescription`);
      const hinweis = new RegExp(`emptyHint\\.${ns}`);
      withAccess({ [modul]: 'write', [anderes]: 'write' }, () => {
        const html = leer();
        assert.match(html, beschreibung, `${ns}: mit Schreibrecht steht die Einladung da`);
        assert.match(html, hinweis);
      });
      withAccess({ [modul]: 'read', [anderes]: 'write' }, () => {
        const html = leer();
        assert.doesNotMatch(html, beschreibung, `${ns}: die Einladung zum +-Knopf geht mit dem Knopf`);
        assert.doesNotMatch(html, hinweis, `${ns}: der Hinweis laedt ebenso zum Anlegen ein`);
        assert.match(html, new RegExp(`${ns}\\.emptyTitle`), `${ns}: der Titel nennt den Zustand und bleibt`);
      });
    }
  } finally {
    Object.assign(notes.state, vorherNotes);
    birthdays.state.query = vorherQuery;
  }
});


// =========================================================================
// #1265 P2: Gesundheit
//
// Die groesste Seite der App: acht Tabs, 38 schreibende API-Aufrufe in
// `pages/health.js` und sieben weitere im Fasten-Zweig. Gemessen wird wie in
// P1 am ERZEUGTEN MARKUP und immer im Paar - „bei read weg" UND „bei write
// da" -, denn eine Zusicherung, die nur ein fehlendes Element prueft, ist auch
// gruen, wenn gar nichts gerendert wurde. Jeder Nur-lesen-Fall prueft deshalb
// zusaetzlich einen INHALT, den der Renderer nur ausgeben kann, wenn er wirklich
// gelaufen ist.
//
// DIE ZWEI FRAGEN, DIE HIER AUSEINANDERGEHALTEN WERDEN. Das Gesundheitsmodul
// kennt eine eigene Schreibfreigabe je PERSON (Betreuung, #584:
// `canEditFor()`), und der Zyklus-Tab kennt zusaetzlich „bin ich das selbst?"
// (`isOwnCycleView()`). Keine davon ist das MODULRECHT. Dieses Paket regelt
// allein Letzteres: was bei `health: read` an der Oberflaeche verschwindet.
// Was eine fremde ZEILE preisgibt (`visibility`, `resolveOwner()`), entscheidet
// weiterhin der Server - hier steht dazu nichts.
//
// Und die Gegenrichtung, die der Zyklus-Tab braucht: bei `health: read` bleibt
// die EIGENE Ansicht vollstaendig lesbar - Intimitaets-Marker, PMS-Fenster,
// Historie, Export. Waere das Recht in `isOwnCycleView()` gewandert, haette es
// genau diese Auskunft mitgenommen.
// =========================================================================

/** Die sieben Tab-Zustaende sind Modul-Singletons: setzen, messen, aufraeumen. */
function mitView(name, patch, fn) {
  const { __reset: zurueck, ...felder } = patch;
  health.setViewStateForTest(name, felder);
  try { return fn(); } finally { health.setViewStateForTest(name, zurueck || {}); }
}

// -------------------------------------------------------------------------
// Die Frage selbst - und der Name, der sie traegt
// -------------------------------------------------------------------------

test('health.readOnly() folgt dem Rechte-Store - und `health` ist ein Modulname, den es gibt', () => {
  // DIE FALLE AUS P1, HIER GEGENGEPRUEFT. `birthdays.js` fragte nach einem
  // Modul, das die Rechte gar nicht fuehren, und `moduleAccess()` faellt fuer
  // einen unbekannten Schluessel still auf `write` durch - die Frage waere
  // nie „ja, nur lesen" geworden. Genau deshalb steht sie hier im Paar: ginge
  // der Name ins Leere, bliebe readOnly() auch bei `read` false.
  withAccess({ health: 'read' }, () => assert.equal(health.readOnly(), true));
  withAccess({ health: 'write' }, () => assert.equal(health.readOnly(), false));
  // `none` ist kein „nur lesen": die Seite ist dann gar nicht erreichbar
  // (canAccessNavModule), und isNavModuleReadOnly prueft ausdruecklich `read`.
  withAccess({ health: 'none' }, () => assert.equal(health.readOnly(), false));
  // Ohne geladene Rechte gilt Vollzugriff (fail-open wie permissions.js).
  assert.equal(health.readOnly(), false);
});

test('canEditFor(): das Modulrecht steht VOR der Betreuungs-Freigabe', () => {
  health.setViewStateForTest('vitals', {});
  const vorher = [3];
  health.setCareForForTest(vorher);
  try {
    withAccess({ health: 'write' }, () => {
      assert.equal(health.canEditFor(1, 1), true, 'eigene Daten');
      assert.equal(health.canEditFor(3, 1), true, 'betreute Person (#584)');
      assert.equal(health.canEditFor(9, 1), false, 'unbeteiligtes Mitglied');
    });
    withAccess({ health: 'read' }, () => {
      assert.equal(health.canEditFor(1, 1), false, 'auch die eigenen Daten nicht');
      assert.equal(health.canEditFor(3, 1), false,
        'eine Betreuungs-Freigabe hilft nicht, wenn das ganze Modul auf read steht');
      assert.equal(health.canEditFor(9, 1), false);
    });
  } finally { health.setCareForForTest([]); }
});

// -------------------------------------------------------------------------
// Vitalwerte
// -------------------------------------------------------------------------

const messung = (over = {}) => ({ id: 41, type: 'weight', value_num: 72.4, unit: 'kg', measured_at: '2026-06-15T08:00', ...over });
const gewicht = () => ({ type: 'weight', labelKey: 'health.vitals.metric.weight', units: ['kg'], icon: 'scale', channels: null, decimals: 1 });

test('Vitalwerte-Historie mit `health: read`: die Messung bleibt, ihr Bearbeiten-Weg geht', () => {
  mitView('vitals', { meId: 1, personId: 1, rows: [messung()], range: 'month', __reset: { rows: [] } }, () => {
    withAccess({ health: 'write' }, () => {
      const html = markupOf(health.recentMeasurementsMarkup(/** @type {import('../public/pages/health/format.ts').VitalMetric} */ (/** @type {unknown} */ (gewicht()))));
      // R8 H9: die Zeile oeffnet Bearbeiten (Stift) statt nur zu loeschen.
      assert.match(html, /data-vital-edit="41"/);
      // R23: die ganze Zeile ist der Knopf, kein Stift am Ende; ihr Name ist
      // ihr Inhalt (Tag und Wert), kein aria-label, das ihn ersetzt.
      assert.match(html, /<li class="list-row health-recent__row">\s*<button type="button" class="list-row__main list-row__main--interactive health-recent__open" data-vital-edit="41"/);
      assert.doesNotMatch(html, /data-lucide="pencil"/);
      assert.doesNotMatch(html, /data-delete-vital/, 'Loeschen steht im Dialogfuss, nicht mehr in der Zeile');
    });
    withAccess({ health: 'read' }, () => {
      const html = markupOf(health.recentMeasurementsMarkup(/** @type {import('../public/pages/health/format.ts').VitalMetric} */ (/** @type {unknown} */ (gewicht()))));
      assert.doesNotMatch(html, /data-vital-edit/);
      assert.doesNotMatch(html, /<button/);
      // Der Inhalt, den nur ein wirklich gelaufener Renderer ausgeben kann:
      assert.match(html, /health\.vitals\.recentMeasurements/);
      assert.match(html, /72[.,]4/);
    });
  });
});

test('R8 H9: eine Messung oeffnet sich mit Bestand, Loeschen steht links im Dialogfuss', () => {
  const bp = { id: 52, type: 'bp', value_num: 128, value_num2: 84, value_num3: 66, unit: 'mmHg', measured_at: '2026-06-15T08:30', visibility: 'family', note: 'nach dem Laufen' };
  const offen = withAccess({ health: 'write' }, () => modalOptionen(() => health.openVitalModal({ row: /** @type {import('../public/pages/health/types.ts').VitalRow} */ (/** @type {unknown} */ (bp)) })));
  assert.ok(offen, 'mit Schreibrecht geht der Dialog auf');
  assert.equal(offen.title, 'health.vitals.edit');
  // 2c: der Dialog zeichnet per mount() (lit-html); Feldwerte setzt er als Eigenschaft.
  const inhalt = mountedMarkup(offen);
  assert.match(inhalt, /id="vital-sys"[^>]*value="128"/, 'der Bestand steht im Formular');
  assert.match(inhalt, /id="vital-dia"[^>]*value="84"/);
  assert.match(inhalt, /id="vital-pulse"[^>]*value="66"/);
  assert.match(inhalt, /value="2026-06-15T08:30"/, 'der Messzeitpunkt, nicht jetzt');
  assert.match(inhalt, /<option value="family" selected/, 'die gespeicherte Sichtbarkeit, nicht die Voreinstellung');
  assert.match(inhalt, /id="vital-note"[^>]*value="nach dem Laufen"/, 'die Notiz (als Feldwert, fake-dom spiegelt .value ins Attribut)');
  assert.match(inhalt, /id="vital-type" disabled/, 'die Metrik einer Messung steht fest');
  const fuss = /<div class="modal-panel__footer[^"]*">([\s\S]*?)<\/div>/.exec(inhalt)[1];
  const loeschen = fuss.indexOf('data-action="vital-delete"');
  assert.ok(loeschen >= 0, 'Loeschen steht im Dialogfuss');
  assert.ok(loeschen < fuss.indexOf('data-action="cancel"'), 'links vor Abbrechen und Speichern (Kanon)');
  // Den Anfangsrand haelt `.modal-panel__delete` (decorateFooterDelete), kein Inline-Stil (R22 D12).
  assert.match(fuss, /btn--danger-outline" data-action="vital-delete"/);
  assert.doesNotMatch(fuss, /style="/);
  // Mobil ist Loeschen ein Papierkorb ohne Wort (R9 M8, modal.js); sein Name
  // kommt aus data-delete-name - ohne nahm modal.js das erste Feld ("128").
  assert.match(fuss, /data-action="vital-delete" data-delete-name="health\.vitals\.metric\.bp"/, 'der Papierkorb nennt die Metrik');

  const neu = withAccess({ health: 'write' }, () => modalOptionen(() => health.openVitalModal()));
  assert.equal(neu.title, 'health.vitals.add');
  const neuInhalt = mountedMarkup(neu);
  assert.doesNotMatch(neuInhalt, /vital-delete/, 'ohne Bestand gibt es nichts zu loeschen');
  assert.doesNotMatch(neuInhalt, /id="vital-type" disabled/);
});

test('R18: "Messwert erfassen" spricht in Formularzeilen - der Blutdruck ist EIN Feld mit Einheit', () => {
  const neu = mountedMarkup(withAccess({ health: 'write' }, () => modalOptionen(() => health.openVitalModal())));
  // Reihenfolge der Felder wie vorher: Art, Wert, Zeitpunkt, Sichtbarkeit, Notiz.
  const order = ['id="vital-type"', 'id="vital-value-fields"', 'id="vital-measured-at"', 'id="vital-visibility"', 'id="vital-note"'].map((id) => neu.indexOf(id));
  assert.ok(order.every((at) => at >= 0), 'alle fuenf Felder stehen im Dialog');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in der alten Reihenfolge');
  assert.doesNotMatch(neu, /modal-grid/, 'kein Feldraster mehr: Zeilen');
  // Jede Auswahl haengt an ihrem Etikett.
  for (const id of ['vital-type', 'vital-visibility', 'vital-measured-at']) {
    assert.match(neu, new RegExp(`<label class="form-row__label" for="${id}">`), `${id} hat ein verknuepftes Etikett`);
  }
  assert.match(neu, /<div class="form-rows" id="vital-value-fields">/, 'die Wertefelder sind ein eigener Traeger - der Typwechsel tauscht nur ihn');
  // Die Notiz bleibt ein freies Feld ohne Zeilenraster.
  assert.match(neu, /<div class="form-field">\s*<label class="form-label" for="vital-note">/);

  const bp = markupOf(health.valueFieldsMarkup('bp', /** @type {import('../public/pages/health/types.ts').VitalRow} */ (/** @type {unknown} */ ({ id: 1, type: 'bp', value_num: 128, value_num2: 84, value_num3: 66 }))));
  assert.match(bp, /<span class="form-row__label" id="vital-pair-label">health\.vitals\.metric\.bp<span class="required-marker" aria-hidden="true"> \*<\/span><\/span>/,
    'die Zeile heisst "Blutdruck" und traegt den Stern (R23, D8) - stumm fuer den Namen der Gruppe');
  assert.match(bp, /<span class="form-composite" role="group" aria-labelledby="vital-pair-label">/);
  assert.match(bp, /id="vital-sys" aria-label="health\.vitals\.field\.systolic" value="128">/);
  assert.match(bp, /<span class="form-composite__sep" aria-hidden="true">\/<\/span>/);
  assert.match(bp, /id="vital-dia" aria-label="health\.vitals\.field\.diastolic" aria-describedby="vital-dia-unit" value="84">/);
  assert.match(bp, /<span class="form-composite__unit" id="vital-dia-unit">mmHg<\/span>/, 'die Einheit steht als Suffix am Paar');
  assert.match(bp, /<label class="form-row__label" for="vital-pulse">health\.vitals\.field\.pulse<\/label>/, 'der Puls ist eine eigene Zeile daneben');
  assert.match(bp, /id="vital-pulse" aria-describedby="vital-pulse-suffix" value="66">/);
  assert.ok(bp.indexOf('id="vital-sys"') < bp.indexOf('id="vital-dia"') && bp.indexOf('id="vital-dia"') < bp.indexOf('id="vital-pulse"'),
    'Tastaturfolge: systolisch, diastolisch, Puls');
  // Ein leeres Paar ist leer: keine Beispielwerte als Platzhalter (Critique
  // R21 - "120 / 80" las sich wie eine eingetragene Messung), kein Bestand.
  const leer = markupOf(health.valueFieldsMarkup('bp'));
  assert.match(leer, /id="vital-sys"/);
  assert.doesNotMatch(leer, /placeholder=/);
  assert.doesNotMatch(leer, /id="vital-sys"[^>]*value=/);

  // Einfacher Wert: Zahl und Einheit sind ein Feld; die Einheit ist Auswahl oder Text.
  const gewicht = markupOf(health.valueFieldsMarkup('weight'));
  // Der Messwert ist Pflicht: hinter dem Namen steht der Stern (REQUIRED_MARK).
  assert.match(gewicht, /<label class="form-row__label" for="vital-value">health\.vitals\.metric\.weight<span class="required-marker" aria-hidden="true"> \*<\/span><\/label>/);
  assert.match(gewicht, /<select class="form-input" id="vital-unit" aria-label="health\.vitals\.field\.unit">/, 'die Einheitenauswahl hat einen eigenen Namen');
  // Dauer: die Worte hinter den Zahlen sind die Etiketten der Teilfelder.
  const schlaf = markupOf(health.valueFieldsMarkup('sleep'));
  assert.match(schlaf, /id="vital-hours"><label class="form-composite__unit" for="vital-hours">health\.vitals\.field\.hours<\/label>/);
  assert.match(schlaf, /id="vital-minutes"[^>]*><label class="form-composite__unit" for="vital-minutes">health\.vitals\.field\.minutes<\/label>/);
  // Stimmung: gestapelte Zeile, die Skala ist nach dem Zeilenetikett benannt.
  const stimmung = markupOf(health.valueFieldsMarkup('mood'));
  assert.match(stimmung, /class="form-row form-row--stacked form-field"/);
  assert.match(stimmung, /data-group="mood" role="group"\s+aria-labelledby="vital-mood-label"/);
});

test('R8 H9: PATCH einer Messung leert, was der Dialog nicht mehr zeigt', () => {
  assert.deepEqual(
    health.vitalPatchBody(/** @type {import('../public/pages/health/dialogs/vital.ts').VitalBody} */ (/** @type {unknown} */ ({ type: 'bp', value_num: 120, value_num2: 80, visibility: 'private', measured_at: '2026-06-15T08:30' }))),
    { type: 'bp', value_num: 120, value_num2: 80, value_num3: null, note: null, visibility: 'private', measured_at: '2026-06-15T08:30' },
    'ein geleertes Pulsfeld darf den alten Puls nicht stehen lassen',
  );
});

/**
 * Oeffnet den Vitalwert-Dialog im Bearbeiten-Modus, verdrahtet ihn gegen eine
 * Attrappe aus seinem eigenen Markup (die Einheit als Auswahl mit
 * Browser-Verhalten), laesst `bedienen` daran drehen und schickt das Formular
 * ab. Zurueck kommen die Schreibaufrufe, durch JSON wie in api.js.
 */
async function vitalwertSpeichern(row, bedienen = () => {}) {
  const optionen = withAccess({ health: 'write' }, () => modalOptionen(() => health.openVitalModal({ row })));
  assert.ok(optionen, 'mit Schreibrecht geht der Dialog auf');
  // 2c: der Dialog zeichnet per mount(); fake-dom spiegelt gesetzte Feldwerte ins Attribut.
  const html = mountedMarkup(optionen);
  // Die Wertefelder so, wie das Markup der Metrik sie stellt: der einfache
  // Wert, das Paar (Blutdruck) oder die Dauer - jedes mit seinem Bestand.
  const wertefelder = {};
  for (const id of ['vital-value', 'vital-sys', 'vital-dia', 'vital-pulse', 'vital-hours', 'vital-minutes']) {
    const feld = new RegExp(`<input[^>]*id="${id}"[^>]*>`).exec(html);
    if (feld) wertefelder[`#${id}`] = editorElement({ value: /value="([^"]*)"/.exec(feld[0])?.[1] ?? '' });
  }
  assert.ok(Object.keys(wertefelder).length, 'das Markup traegt Wertefelder mit Bestand');
  // Die Einheit, wie sie im Markup steht: Auswahl, verstecktes Feld - oder
  // gar keins (das Paar). Ein erfundenes Feld wuerde den Fehler verdecken.
  const versteckt = /<input type="hidden" id="vital-unit" value="([^"]*)">/.exec(html);
  const einheit = /<select[^>]*id="vital-unit"/.test(html) ? editorAuswahl(html, 'vital-unit')
    : versteckt ? editorElement({ value: versteckt[1] }) : null;
  const form = editorElement();
  const el = {
    '#vital-form': form,
    '#vital-type': editorElement({ value: row.type }),
    '#vital-value-fields': editorElement({ querySelector: () => null }),
    '#vital-visibility': editorElement({ value: row.visibility || 'private' }),
    '#vital-measured-at': editorElement({ value: row.measured_at }),
    '#vital-note': editorElement({ value: row.note ?? '' }),
    ...wertefelder,
    '#vital-unit': einheit,
    '[type="submit"]': editorElement(),
  };
  optionen.onSave({ querySelector: (sel) => el[sel] ?? null });
  bedienen(el);
  const gesendet = [];
  const vorher = { api: globalThis.__apiStub, window: globalThis.window, hatteWindow: 'window' in globalThis };
  const mitschreiben = (method) => async (path, body) => {
    gesendet.push({ method, path, body: JSON.parse(JSON.stringify(body)) });
    return { data: { id: row.id } };
  };
  globalThis.__apiStub = { get: async () => ({ data: [] }), patch: mitschreiben('patch'), post: mitschreiben('post') };
  globalThis.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({ yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast() {} })) }));
  try {
    await withAccess({ health: 'write' }, async () => {
      for (const fn of form.handlers?.submit ?? []) await fn({ preventDefault() {}, target: form });
    });
  } finally {
    globalThis.__apiStub = vorher.api;
    if (vorher.hatteWindow) globalThis.window = vorher.window;
    else delete globalThis.window;
  }
  return { gesendet, html };
}

test('Codex an #1485: eine Einheit ausserhalb der Liste bleibt beim Bearbeiten stehen', async () => {
  const stone = { id: 61, type: 'weight', value_num: 12, unit: 'stone', measured_at: '2026-06-15T08:00', visibility: 'private', note: '' };
  const { gesendet, html } = await vitalwertSpeichern(stone, (el) => { el['#vital-note'].value = 'nach dem Fruehstueck'; });
  const { gewaehlt } = auswahlAusMarkup(html, 'vital-unit');
  assert.equal(gewaehlt.value, 'stone', 'die gespeicherte Einheit steht gewaehlt da, nicht still die erste der Liste');
  assert.equal(gesendet.length, 1, 'genau ein Schreibaufruf');
  assert.equal(gesendet[0].method, 'patch');
  assert.equal(gesendet[0].body.note, 'nach dem Fruehstueck');
  assert.ok(!('unit' in gesendet[0].body),
    `eine Notiz-Korrektur fasst die Einheit nicht an (aus 12 stone wurden 12 kg): ${JSON.stringify(gesendet[0].body)}`);

  // Waehlt der Mensch die Einheit selbst, geht sie mit.
  const umgestellt = await vitalwertSpeichern(stone, (el) => { el['#vital-unit'].value = 'lb'; });
  assert.equal(umgestellt.gesendet[0].body.unit, 'lb');
  // Eine gelistete Einheit bleibt, wie sie war, ohne verwaiste Zusatzoption.
  const kg = await vitalwertSpeichern({ ...stone, unit: 'kg' });
  assert.deepEqual(auswahlAusMarkup(kg.html, 'vital-unit').optionen.map((o) => o.value), ['kg', 'lb']);
});

test('Codex an #1485: ein Blutdruck in kPa bleibt beim Speichern einer Notiz kPa', async () => {
  // Das Paar hat kein Einheitenfeld; collectVitalBody() setzt fest mmHg. Ohne
  // Feld gab es nichts zu vergleichen, und ein per API in kPa erfasster Wert
  // wurde beim Speichern einer Notiz still zu mmHg umbeschriftet.
  const kpa = { id: 71, type: 'bp', value_num: 16, value_num2: 10.5, value_num3: 62, unit: 'kPa', measured_at: '2026-06-15T08:30', visibility: 'private', note: '' };
  const { gesendet, html } = await vitalwertSpeichern(kpa, (el) => { el['#vital-note'].value = 'nach dem Laufen'; });
  assert.doesNotMatch(html, /id="vital-unit"/, 'Voraussetzung: das Paar-Markup traegt kein Einheitenfeld');
  assert.equal(gesendet.length, 1, 'genau ein Schreibaufruf');
  assert.equal(gesendet[0].method, 'patch');
  assert.equal(gesendet[0].body.note, 'nach dem Laufen');
  assert.equal(gesendet[0].body.value_num, 16, 'der Wert selbst geht mit');
  assert.ok(!('unit' in gesendet[0].body),
    `ohne Einheitenfeld geht keine Einheit mit (aus kPa wurde mmHg): ${JSON.stringify(gesendet[0].body)}`);

  // Auch die Dauer mit ihrem versteckten Feld schreibt die Einheit nie um.
  const schlaf = { id: 72, type: 'sleep', value_num: 7.5, unit: 'min', measured_at: '2026-06-15T08:30', visibility: 'private', note: '' };
  const dauer = await vitalwertSpeichern(schlaf, (el) => { el['#vital-note'].value = 'unruhig'; });
  assert.ok(!('unit' in dauer.gesendet[0].body),
    `ein verstecktes Einheitenfeld schreibt keine Einheit um: ${JSON.stringify(dauer.gesendet[0].body)}`);
});

test('R8 H9: ein Laborwert laesst sich korrigieren, nicht nur loeschen', async () => {
  const { draw } = await import('../public/utils/lit-draw.ts');
  const analyt = { id: 3, analyte: 'Ferritin', value_num: 88, unit: 'ng/ml', ref_low: 30, ref_high: 300, flag: 'normal' };
  const zeile = markupOf(health.resultEditRowMarkup(analyt));
  assert.match(zeile, /data-result-edit="3"/, 'die Zeile oeffnet den Wert');
  // R23 S11b: DIE ZEILE OEFFNET - Analyt, Wert und Markierung sind der Knopf
  // (`.list-row__main--interactive`), sein Name ist der Inhalt; kein Stift.
  assert.match(zeile, /<li class="list-row health-results-row"[^>]*>\s*<button type="button" class="list-row__main list-row__main--interactive health-results-row__open" data-result-edit="3">\s*<span class="health-results-row__analyte">Ferritin<\/span>/);
  assert.doesNotMatch(zeile, /data-lucide="pencil"|common\.editNamed/, 'kein Stift neben dem Papierkorb');
  assert.match(zeile, /data-result-del="3"/);
  // #1800: das Loeschen (sofort am Server) steht im Mehr-Knopf, der den Analyten nennt.
  assert.doesNotMatch(zeile, /row-action--danger/, 'kein dauerhaft sichtbarer Papierkorb');
  assert.match(zeile, /aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;Ferritin&quot;\}"/);
  assert.match(zeile, /role="menuitem"\s+class="popover-menu__item popover-menu__item--danger"\s+data-action="result-del" data-result-del="3"/);
  // 2c: die Felder tragen den Bestand als Eigenschaft (`.value`), nicht als Attribut -
  // gelesen am gezeichneten Baum.
  /** @param {unknown} vorlage */
  const gezeichnet = (vorlage) => {
    /** @type {any} */
    let baum = null;
    mountedMarkup({ mount(body) { draw(body, /** @type {any} */ (vorlage)); baum = body; } });
    return { markup: nodesMarkup([...baum.childNodes]), wert: (/** @type {string} */ id) => baum.querySelector(`#${id}`)?.value };
  };
  const formular = gezeichnet(health.resultFormMarkup(analyt));
  const form = formular.markup;
  assert.equal(formular.wert('res-analyte'), 'Ferritin', 'das Formular traegt den Bestand');
  assert.equal(formular.wert('res-value'), '88');
  assert.equal(formular.wert('res-ref-high'), '300');
  assert.match(form, /data-action="res-save"/);
  assert.match(form, /data-action="res-edit-cancel"/);
  assert.doesNotMatch(form, /data-action="res-add"/);
  const leerFormular = gezeichnet(health.resultFormMarkup());
  assert.match(leerFormular.markup, /data-action="res-add"/);
  for (const id of ['res-analyte', 'res-value', 'res-ref-high']) assert.equal(leerFormular.wert(id) ?? '', '', `ohne Bestand bleibt ${id} leer`);
});

/**
 * Faehrt den Analyt-Editor eines Befunds gegen eine Attrappe: `felder` setzt
 * die Eingaben, dann ein Klick auf Hinzufuegen bzw. Uebernehmen. Zurueck
 * kommen Schreibaufrufe und gemeldete Feldfehler.
 */
async function analytSpeichern(report, { editId = null, felder = {}, badInput = false } = {}) {
  const elemente = new Map();
  const element = (sel) => {
    if (!elemente.has(sel)) elemente.set(sel, editorElement({ querySelector: () => null }));
    return elemente.get(sel);
  };
  let markup = '';
  const host = {
    ownerDocument: litDocument,
    dataset: {},
    addEventListener() {},
    replaceChildren(/** @type {any[]} */ ...nodes) { markup = nodesMarkup(nodes); elemente.clear(); },
    querySelector: (sel) => element(sel),
    querySelectorAll: () => [],
  };
  const panel = { querySelector: (sel) => (sel === '#lab-results-editor' ? host : null) };
  const gesendet = [];
  const fehler = [];
  const vorher = { api: globalThis.__apiStub, fehler: globalThis.__reportFieldError, window: globalThis.window, hatteWindow: 'window' in globalThis };
  const mitschreiben = (method) => async (path, body) => {
    gesendet.push({ method, path, body: JSON.parse(JSON.stringify(body)) });
    return { data: { id: editId ?? 99, ...body } };
  };
  globalThis.__apiStub = { get: async () => ({ data: [] }), patch: mitschreiben('patch'), post: mitschreiben('post') };
  globalThis.__reportFieldError = (el, text) => { fehler.push(text); };
  globalThis.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({ yuvomi: /** @type {YuvomiApi} */ (/** @type {Partial<YuvomiApi>} */ ({ showToast() {} })) }));
  try {
    health.renderResultEditor(/** @type {HTMLElement} */ (/** @type {unknown} */ (panel)), report, { editId });
    const knopf = editId != null ? 'res-save' : 'res-add';
    assert.match(markup, new RegExp(`data-action="${knopf}"`), 'der Editor steht im erwarteten Modus');
    for (const [sel, wert] of Object.entries(felder)) element(sel).value = wert;
    element('#res-value').validity = { badInput };
    const klick = element('[data-action="res-add"], [data-action="res-save"]');
    for (const fn of klick.handlers.click ?? []) await fn({ currentTarget: klick, target: klick });
  } finally {
    globalThis.__apiStub = vorher.api;
    if (vorher.fehler === undefined) delete globalThis.__reportFieldError;
    else globalThis.__reportFieldError = vorher.fehler;
    if (vorher.hatteWindow) globalThis.window = vorher.window;
    else delete globalThis.window;
  }
  return { gesendet, fehler };
}

test('Codex an #1485: ein Laborwert ohne Zahl laesst sich bearbeiten, ohne eine erfinden zu muessen', async () => {
  const ohneWert = { id: 5, analyte: 'Befundtext', value_num: null, unit: null, ref_low: null, ref_high: null, flag: null };
  const report = { id: 2, results: [ohneWert] };
  const bearbeitet = await analytSpeichern(report, {
    editId: 5,
    felder: { '#res-analyte': 'Befundtext Urin', '#res-value': '' },
  });
  assert.deepEqual(bearbeitet.fehler, [], 'kein Pflichtfeld-Fehler: value_num ist nullable');
  assert.equal(bearbeitet.gesendet.length, 1, 'genau ein Schreibaufruf');
  assert.equal(bearbeitet.gesendet[0].method, 'patch');
  assert.equal(bearbeitet.gesendet[0].body.analyte, 'Befundtext Urin');
  assert.equal(bearbeitet.gesendet[0].body.value_num ?? null, null, 'null bleibt null: das unberuehrte Feld geht nicht mit (#4085)');

  // Eine Eingabe, die keine Zahl ist, bleibt ein Fehler.
  const kaputt = await analytSpeichern(report, { editId: 5, felder: { '#res-analyte': 'X', '#res-value': 'abc' } });
  assert.deepEqual(kaputt.gesendet, []);
  assert.deepEqual(kaputt.fehler, ['health.labs.results.valueRequired']);
  // Ein Zahlenfeld meldet eine halbe Eingabe ("1e") als leer - sie wird nicht still zu null.
  const halb = await analytSpeichern(report, { editId: 5, felder: { '#res-analyte': 'X', '#res-value': '' }, badInput: true });
  assert.deepEqual(halb.gesendet, []);
  assert.deepEqual(halb.fehler, ['health.labs.results.valueRequired']);

  // Anlegen bleibt, wie es ist: der Wert ist dort Pflicht.
  const neu = await analytSpeichern({ id: 2, results: [] }, { felder: { '#res-analyte': 'Ferritin', '#res-value': '' } });
  assert.deepEqual(neu.gesendet, []);
  assert.deepEqual(neu.fehler, ['health.labs.results.valueRequired']);
});

// -------------------------------------------------------------------------
// Medikamente
// -------------------------------------------------------------------------

const medikament = (over = {}) => ({
  id: 8, name: 'Ibuprofen', dosage_text: '400 mg', form: 'Tablette', active: 1,
  prn: 0, stock_qty: 12, stock_unit: 'Stk', refill_threshold: 5, ...over,
});
const dosis = (over = {}) => ({ medicationId: 8, scheduleId: 2, scheduledAt: '2026-06-15T08:00', time: '08:00', dose_qty: 1, ...over });

test('Faellige Dosis mit `health: read`: kein Buchungsknopf, aber die Ansage „steht aus"', () => {
  mitView('meds', { meId: 1, personId: 1, list: [medikament()], logsByMed: {}, __reset: { list: [], logsByMed: {} } }, () => {
    withAccess({ health: 'write' }, () => {
      const html = markupOf(health.dueRowMarkup(/** @type {import('../public/pages/health/views/meds-doses.ts').DueDose} */ (/** @type {unknown} */ (dosis())), /** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (medikament())), null));
      assert.match(html, /data-dose-take/);
      assert.match(html, /data-dose-skip/);
    });
    withAccess({ health: 'read' }, () => {
      const html = markupOf(health.dueRowMarkup(/** @type {import('../public/pages/health/views/meds-doses.ts').DueDose} */ (/** @type {unknown} */ (dosis())), /** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (medikament())), null));
      assert.doesNotMatch(html, /data-dose-take|data-dose-skip/);
      assert.doesNotMatch(html, /<button/);
      // Der Ring bleibt als Zeichen (R24, E10), nicht als Knopf.
      assert.match(html, /<span class="health-dose__check check-ring check-ring--static" aria-hidden="true">/);
      // ZUSTAND BLEIBT ALS ZEICHEN: die Zeile sagt weiter, woran sie ist.
      assert.match(html, /<span class="health-dose__status">health\.meds\.status\.pending<\/span>/);
      assert.match(html, /Ibuprofen/);
      assert.match(html, /08:00/);
    });
    // Eine bereits gebuchte Dosis traegt ihr Zeichen in beiden Faellen - der
    // Riegel darf die Auskunft nicht mitnehmen.
    for (const stufe of ['read', 'write']) {
      withAccess({ health: stufe }, () => {
        const html = markupOf(health.dueRowMarkup(/** @type {import('../public/pages/health/views/meds-doses.ts').DueDose} */ (/** @type {unknown} */ (dosis())), /** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (medikament())), /** @type {import('../public/pages/health/types.ts').MedicationLogRow} */ (/** @type {unknown} */ ({ id: 5, status: 'taken' }))));
        // Eingenommen sagt der volle Ring vorn (R24, E10), benannt fuer die Hilfstechnik.
        assert.match(html, /class="health-dose__check check-ring check-ring--static check-ring--done" role="img" aria-label="health\.meds\.status\.taken"/);
        assert.doesNotMatch(html, /<button/);
      });
    }
  });
});

test('Medikamentenkarte mit `health: read`: aus dem Knopf wird ein Kasten, der Bestand bleibt', () => {
  mitView('meds', { meId: 1, personId: 1, list: [medikament()], logsByMed: {}, __reset: { list: [], logsByMed: {} } }, () => {
    withAccess({ health: 'write' }, () => {
      const html = markupOf(health.medCardMarkup(/** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (medikament()))));
      // lit setzt gebundene Attribute nach den festen: die Reihenfolge ist frei.
      const knopf = html.match(/<button [^>]*>/)?.[0] ?? '';
      assert.match(knopf, /\bclass="health-med-card[^"]*"/);
      assert.match(knopf, /\btype="button"/);
      assert.match(knopf, /\bdata-med-edit="8"/);
    });
    withAccess({ health: 'read' }, () => {
      const html = markupOf(health.medCardMarkup(/** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (medikament()))));
      assert.doesNotMatch(html, /data-med-edit/);
      assert.doesNotMatch(html, /<button/);
      assert.match(html, /<div class="health-med-card/);
      assert.match(html, /Ibuprofen/);
      assert.match(html, /health\.meds\.stock\.label/, 'der Bestand ist Auskunft, keine Handlung');
    });
  });
});

test('Einnahmeprotokoll mit `health: read`: die Zeilen bleiben, die Korrektur faellt weg', () => {
  const zustand = {
    meId: 1, personId: 1, list: [medikament()],
    logsByMed: { 8: [{ id: 77, schedule_id: 2, status: 'taken', taken_at: '2026-06-15T08:05' }] },
    __reset: { list: [], logsByMed: {} },
  };
  mitView('meds', zustand, () => {
    withAccess({ health: 'write' }, () => {
      assert.match(markupOf(health.medLogHistoryMarkup()), /data-medlog-edit="77"/);
    });
    withAccess({ health: 'read' }, () => {
      const html = markupOf(health.medLogHistoryMarkup());
      assert.doesNotMatch(html, /data-medlog-edit/);
      assert.doesNotMatch(html, /<button/);
      assert.match(html, /health\.meds\.logTitle/);
      assert.match(html, /health\.meds\.status\.taken/);
      assert.match(html, /Ibuprofen/);
    });
  });
});

test('Bedarfsdosis: der Knopf haengt an `own`, und `own` kommt aus canEditFor()', () => {
  const zustand = { id: 9, name: 'Novalgin', prn: 1, prn_dose_qty: 1, prn_min_interval_hours: 6, dosage_text: '500 mg' };
  mitView('meds', { meId: 1, personId: 1, list: [zustand], logsByMed: { 9: [] }, __reset: { list: [], logsByMed: {} } }, () => {
    assert.match(markupOf(health.prnRowMarkup(/** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (zustand)), 'meds', true)), /data-prn-take/);
    const html = markupOf(health.prnRowMarkup(/** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (zustand)), 'meds', false));
    assert.doesNotMatch(html, /data-prn-take/);
    assert.match(html, /Novalgin/);
  });
  // Und die Verdrahtung dieses `own`: die Liste, die beide Tabs zeichnen,
  // fragt canEditFor() - bei `health: read` faellt der Knopf mit derselben
  // Antwort weg, in eigener Ansicht wie in fremder.
  const aktiv = { ...zustand, active: 1 };
  for (const scope of ['meds', 'overview']) {
    const view = scope === 'meds'
      ? { meId: 1, personId: 1, list: [aktiv], logsByMed: { 9: [] }, __reset: { list: [], logsByMed: {} } }
      : { meId: 1, personId: 1, meds: [aktiv], logsByMed: { 9: [] }, __reset: { meds: [], logsByMed: {} } };
    mitView(scope, view, () => {
      withAccess({ health: 'write' }, () => assert.match(markupOf(prnListMarkup(scope)), /data-prn-take[^>]*data-med-id="9"/, `${scope}: eigene Ansicht, Schreibrecht`));
      withAccess({ health: 'read' }, () => {
        const html = markupOf(prnListMarkup(scope));
        assert.match(html, /Novalgin/, `${scope}: die Zeile steht`);
        assert.doesNotMatch(html, /data-prn-take/, `${scope}: kein Knopf bei health: read`);
      });
    });
    mitView(scope, { ...view, personId: 4, __reset: { ...view.__reset, personId: null } }, () => {
      withAccess({ health: 'write' }, () => assert.doesNotMatch(markupOf(prnListMarkup(scope)), /data-prn-take/, `${scope}: fremde Ansicht`));
    });
  }
});

// -------------------------------------------------------------------------
// Laborwerte
// -------------------------------------------------------------------------

const befund = (over = {}) => ({
  id: 14, report_date: '2026-05-04', lab_name: 'Labor Nord', note: 'Routine',
  results: [{ id: 3, analyte: 'Ferritin', value_num: 88, unit: 'ng/ml', ref_low: 30, ref_high: 300, flag: 'normal' }],
  ...over,
});

test('Befund-Detail mit `health: read`: kein Bearbeiten, die Tabelle steht vollstaendig', () => {
  mitView('labs', { meId: 1, personId: 1, reports: [befund()], selectedReportId: 14, trendAnalyte: null, __reset: { reports: [], selectedReportId: null } }, () => {
    withAccess({ health: 'write' }, () => {
      assert.match(markupOf(health.labDetailMarkup()), /data-action="lab-edit" data-report-id="14"/);
    });
    withAccess({ health: 'read' }, () => {
      const html = markupOf(health.labDetailMarkup());
      assert.doesNotMatch(html, /data-action="lab-edit"/);
      assert.match(html, /Ferritin/);
      assert.match(html, /Labor Nord/);
      assert.match(html, /health\.labs\.col\.reference/);
    });
  });
});

// -------------------------------------------------------------------------
// Aktivitaet und Vorsorge
// -------------------------------------------------------------------------

test('Aktivitaetszeile: Bearbeiten weg, Strecke und Dauer bleiben', () => {
  const zeile = { id: 21, type: 'run', performed_at: '2026-06-14', duration_min: 45, distance_km: 8.2, calories: 510, note: 'Waldweg' };
  const eigen = markupOf(health.activityRowMarkup(/** @type {import('../public/pages/health/types.ts').ActivityRow} */ (/** @type {unknown} */ (zeile)), true));
  assert.match(eigen, /data-activity-edit="21"/);
  // R23 (Critique G5 P2): DIE ZEILE OEFFNET - der Koerper ist der Knopf
  // (`.list-row__main--interactive` streckt sich ueber die Zeile), kein Stift.
  assert.match(eigen, /<li class="list-row health-activity-row">/);
  assert.match(eigen, /<button type="button" class="list-row__main list-row__main--interactive health-activity-row__body" data-activity-edit="21">/);
  assert.doesNotMatch(eigen, /row-action|data-lucide="pencil"/, 'kein Stift als einziges Ziel');
  const html = markupOf(health.activityRowMarkup(/** @type {import('../public/pages/health/types.ts').ActivityRow} */ (/** @type {unknown} */ (zeile)), false));
  assert.doesNotMatch(html, /data-activity-edit/);
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /Waldweg/);
  assert.match(html, /health\.activity\.unit\.km/);
});

test('Vorsorge-Zeile: Bearbeiten weg, Datum und Charge bleiben', () => {
  const zeile = { id: 33, given_on: '2026-03-02', dose_number: 2, provider: 'Dr. Meier', batch: 'X-42', note: 'gut vertragen' };
  const eigen = markupOf(health.preventionRowMarkup(/** @type {import('../public/pages/health/types.ts').PreventionRecordRow} */ (/** @type {unknown} */ (zeile)), true));
  assert.match(eigen, /data-prevention-edit="33"/);
  // R23 S11b: DIE ZEILE OEFFNET wie Trainings-Log und Messungen (S9) - der
  // Koerper ist der Knopf, kein Stift am Ende.
  assert.match(eigen, /<li class="list-row health-prevention-row"[^>]*>\s*<button type="button" class="list-row__main list-row__main--interactive health-prevention-row__body" data-prevention-edit="33">/);
  assert.doesNotMatch(eigen, /row-action|data-lucide="pencil"/, 'kein Stift als einziges Ziel');
  const html = markupOf(health.preventionRowMarkup(/** @type {import('../public/pages/health/types.ts').PreventionRecordRow} */ (/** @type {unknown} */ (zeile)), false));
  assert.doesNotMatch(html, /data-prevention-edit/);
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /X-42/);
  assert.match(html, /gut vertragen/);
});

// -------------------------------------------------------------------------
// Uebersicht
// -------------------------------------------------------------------------

test('Das Erfassen-Menue der Uebersicht faellt bei `health: read` ganz weg (R24 E9, vorher „Schnell erfassen")', () => {
  mitView('overview', { meId: 1, personId: 1, __reset: {} }, () => {
    withAccess({ health: 'write' }, () => {
      const actions = health.overviewCaptureItems().map((item) => item.action);
      assert.ok(actions.includes('ov-add-vital') && actions.includes('ov-add-activity') && actions.includes('ov-go-meds'), actions.join(','));
    });
    withAccess({ health: 'read' }, () => {
      assert.deepEqual(health.overviewCaptureItems(), [],
        'Wege, die nur anlegen - es bleibt nichts anzubieten, der FAB geht');
    });
  });
});

test('Faellige Dosis der Uebersicht traegt dieselbe Form wie im Medikamente-Tab', () => {
  mitView('overview', { meId: 1, personId: 1, meds: [medikament()], logsByMed: {}, __reset: { meds: [] } }, () => {
    assert.match(markupOf(health.overviewDueRowMarkup(/** @type {import('../public/pages/health/views/meds-doses.ts').DueDose} */ (/** @type {unknown} */ (dosis())), /** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (medikament())), null, true)), /data-ov-dose-take/);
    const html = markupOf(health.overviewDueRowMarkup(/** @type {import('../public/pages/health/views/meds-doses.ts').DueDose} */ (/** @type {unknown} */ (dosis())), /** @type {import('../public/pages/health/types.ts').MedicationRow} */ (/** @type {unknown} */ (medikament())), null, false));
    assert.doesNotMatch(html, /data-ov-dose-take|data-ov-dose-skip/);
    assert.match(html, /<span class="health-dose__status">health\.meds\.status\.pending<\/span>/);
    assert.match(html, /Ibuprofen/);
  });
  // Und das `own`, das diese Zeile in der Karte bekommt, ist dieselbe Frage:
  // ein taeglicher Plan, heute faellig, gezeichnet von overviewDueMarkup().
  const plan = { 8: [{ id: 2, medication_id: 8, time_of_day: '08:00', days_mask: null, dose_qty: 1, active: 1 }] };
  const view = { meId: 1, personId: 1, meds: [medikament()], schedulesByMed: plan, logsByMed: {}, __reset: { meds: [], schedulesByMed: {}, logsByMed: {} } };
  mitView('overview', view, () => {
    withAccess({ health: 'write' }, () => assert.match(markupOf(health.overviewDueMarkup()), /data-ov-dose-take/, 'eigene Ansicht, Schreibrecht'));
    withAccess({ health: 'read' }, () => {
      const html = markupOf(health.overviewDueMarkup());
      assert.match(html, /Ibuprofen/, 'die Dosis steht in der Karte');
      assert.doesNotMatch(html, /data-ov-dose-take|data-ov-dose-skip/, 'kein Buchungsknopf bei health: read');
    });
  });
  mitView('overview', { ...view, personId: 4, __reset: { ...view.__reset, personId: null } }, () => {
    withAccess({ health: 'write' }, () => assert.doesNotMatch(markupOf(health.overviewDueMarkup()), /data-ov-dose-take/, 'fremde Ansicht'));
  });
});

// -------------------------------------------------------------------------
// Zyklus - die zweite Frage
// -------------------------------------------------------------------------

const periode = (over = {}) => ({ id: 55, start_date: '2026-06-01', end_date: '2026-06-05', ...over });

test('cycleCanEdit(): eigene Ansicht UND Schreibrecht, nicht eines von beiden', () => {
  mitView('cycle', { meId: 1, personId: 1, __reset: {} }, () => {
    withAccess({ health: 'write' }, () => assert.equal(health.cycleCanEdit(), true));
    withAccess({ health: 'read' }, () => assert.equal(health.cycleCanEdit(), false));
  });
  mitView('cycle', { meId: 1, personId: 4, __reset: { personId: null } }, () => {
    withAccess({ health: 'write' }, () => assert.equal(health.cycleCanEdit(), false, 'fremde Ansicht'));
  });
});

test('Das Recht steckt NICHT in isOwnCycleView() - sonst verschwaende auch Lesbares', () => {
  // `own` traegt im Zyklus-Tab den Intimitaets-Marker, das PMS-Fenster und die
  // Formulierung der Statistik-Herkunft. Waere das Modulrecht dort eingebaut,
  // haette ein Nur-lesen-Mitglied seine eigenen Marker verloren.
  mitView('cycle', { meId: 1, personId: 1, __reset: {} }, () => {
    withAccess({ health: 'read' }, () => {
      assert.equal(isOwnCycleView(), true, 'die eigene Ansicht bleibt die eigene, auch ohne Schreibrecht');
      assert.equal(health.cycleCanEdit(), false, 'nur die Handlung faellt weg');
    });
    withAccess({ health: 'write' }, () => assert.equal(isOwnCycleView(), true));
  });
  mitView('cycle', { meId: 1, personId: 4, __reset: { personId: null } }, () => {
    withAccess({ health: 'write' }, () => assert.equal(isOwnCycleView(), false, 'fremde Ansicht'));
  });
});

test('Zyklus-Kalender: die Zelle verliert ihren Knopf, der Herz-Marker bleibt', () => {
  const zustand = {
    meId: 1, personId: 1, anchor: '2026-06-15', periods: [periode()],
    logs: [{ id: 2, log_date: '2026-06-03', intimacy: 'protected', symptoms: null }],
    settings: {}, likelihoodSymptom: null, __reset: { periods: [], logs: [] },
  };
  mitView('cycle', zustand, () => {
    const schreibend = markupOf(health.cycleCalendarMarkup(true, null, true));
    assert.match(schreibend, /data-cycle-day="2026-06-03"/);
    assert.match(schreibend, /cycle-cal__intimacy-icon/);

    const lesend = markupOf(health.cycleCalendarMarkup(true, null, false));
    assert.doesNotMatch(lesend, /data-cycle-day/);
    assert.doesNotMatch(lesend, /<button class="cycle-cal__day/);
    // DIE LESENDE HAELFTE - sie ist der Grund fuer den zweiten Parameter:
    assert.match(lesend, /cycle-cal__intimacy-icon/,
      'der eigene Marker gehoert zum Lesbaren und darf mit dem Recht nicht fallen');
    assert.match(lesend, /class="cycle-cal__day is-menstruation"/,
      'die Phasenfarbe ist Auskunft und bleibt an der Zelle');
    assert.match(lesend, /<span class="cycle-cal__num">3<\/span>/);
    assert.match(lesend, /health\.cycle\.calendar\.title/);
  });
});

// Der dritte Fall, den es vor P2 nicht gab. `canEdit` war per Default `own`,
// also hiess "nicht bedienbar" immer "fremde Ansicht" - und die versteckt ihre
// Zellen per `aria-hidden`, was dort stimmt. Ein Nur-lesen-Mitglied bringt die
// EIGENE Ansicht ohne Recht, und faellt die auf denselben Zweig, ist der eigene
// Kalender fuer einen Screenreader stumm: keine Tageszahl, kein Datum, nichts.
// Die Nur-lesen-Regel nimmt die Handlung, nicht die Auskunft.
test('Zyklus-Kalender: die eigene Zelle bleibt ansagbar, die fremde bleibt versteckt (#1265 P2)', () => {
  const zustand = {
    meId: 1, personId: 1, anchor: '2026-06-15', periods: [periode()],
    logs: [], settings: {}, likelihoodSymptom: null, __reset: { periods: [], logs: [] },
  };
  mitView('cycle', zustand, () => {
    const eigenLesend = markupOf(health.cycleCalendarMarkup(true, null, false));
    assert.doesNotMatch(eigenLesend, /aria-hidden="true"[^>]*>\s*<span class="cycle-cal__num">/,
      'die eigene Zelle darf nicht per aria-hidden verschwinden - sie ist lesbar, nur nicht bedienbar');
    assert.match(eigenLesend, /aria-label="[^"]+"[^>]*>\s*<span class="cycle-cal__num">3</,
      'ohne Datums-Label nennt die Zelle einem Screenreader gar nichts');

    const fremd = markupOf(health.cycleCalendarMarkup(false, null, false));
    assert.match(fremd, /aria-hidden="true"/,
      'die fremde Ansicht versteckt ihre Zellen weiter - Bestand, und hier richtig');
  });
});

test('Zyklus-Historie und -Fuss: Bearbeiten, Einfuhr und Einstellungen weg, der Export bleibt', () => {
  mitView('cycle', { meId: 1, personId: 1, periods: [periode()], logs: [], settings: {}, __reset: { periods: [], logs: [] } }, () => {
    const eigen = markupOf(health.cycleHistoryMarkup(true));
    assert.match(eigen, /data-cycle-edit="55"/);
    // R23 S11b: DIE ZEILE OEFFNET - Zeitraum und Dauer sind der Knopf.
    assert.match(eigen, /<li class="list-row cycle-history__row">[\s\S]*?<button type="button" class="list-row__main list-row__main--interactive cycle-history__body" data-cycle-edit="55">/);
    assert.doesNotMatch(eigen, /row-action|data-lucide="pencil"/, 'kein Stift als einziges Ziel');
    const historie = markupOf(health.cycleHistoryMarkup(false));
    assert.doesNotMatch(historie, /data-cycle-edit/);
    assert.doesNotMatch(historie, /<button/);
    assert.match(historie, /health\.cycle\.history\.title/);

    const fussSchreibend = markupOf(health.cycleFooterMarkup(true));
    assert.match(fussSchreibend, /data-action="cycle-import"/);
    assert.match(fussSchreibend, /data-action="cycle-settings"/);
    assert.match(fussSchreibend, /cycle-discovery-hint/);

    const fuss = markupOf(health.cycleFooterMarkup(false));
    assert.doesNotMatch(fuss, /data-action="cycle-import"|data-action="cycle-settings"/);
    assert.doesNotMatch(fuss, /cycle-discovery-hint/,
      'der Hinweis erklaert das Antippen einer Zelle, die es jetzt nicht mehr gibt');
    assert.match(fuss, /health\/export\/cycle/, 'der CSV-Export liest nur - er bleibt');
  });
});

test('„Heute"-Einblendung: bei `read` bleibt der Satz, der Knopf geht', () => {
  const vorhersage = { isPregnant: false, phase: 'luteal', cycleDay: 29, daysUntilNext: 0, hasData: true };
  mitView('cycle', { meId: 1, personId: 1, periods: [periode()], logs: [], settings: {}, __reset: { periods: [], logs: [] } }, () => {
    const schreibend = markupOf(health.cycleBubbleMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (vorhersage)), null, true));
    assert.match(schreibend, /data-action="cycle-bubble-start-period"/);
    assert.match(schreibend, /health\.cycle\.bubble\.periodToday/);

    const lesend = markupOf(health.cycleBubbleMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (vorhersage)), null, false));
    assert.doesNotMatch(lesend, /<button/);
    assert.doesNotMatch(lesend, /cycle-bubble-start-period/);
    assert.match(lesend, /<p class="cycle-bubble__line2">health\.cycle\.bubble\.periodToday<\/p>/,
      'die Auskunft bleibt als Zeile stehen, nicht als toter Knopf');
    assert.match(lesend, /health\.cycle\.bubble\.line1/);
  });
  // Und mit noch offener Periode derselbe Schnitt.
  mitView('cycle', { meId: 1, personId: 1, periods: [periode({ end_date: null, start_date: '2026-06-01' })], logs: [], settings: {}, __reset: { periods: [], logs: [] } }, () => {
    assert.match(markupOf(health.cycleBubbleMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (vorhersage)), null, true)), /data-action="cycle-bubble-end-period"/);
    const lesend = markupOf(health.cycleBubbleMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (vorhersage)), null, false));
    assert.doesNotMatch(lesend, /<button/);
    assert.match(lesend, /health\.cycle\.bubble\.periodStillOpen/);
  });
});

test('Schwangerschafts-Hero: der Einstellungsknopf haengt am Recht, die SSW nicht', () => {
  const vorhersage = { isPregnant: true, pregnancy: { hasDue: true, week: 24, day: 3, trimester: 2, daysUntilDue: 112, progress: 0.6, dueDate: '2026-10-05', overdue: false } };
  assert.match(markupOf(health.cyclePregnancyMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (vorhersage)), true)), /data-action="cycle-settings"/);
  const lesend = markupOf(health.cyclePregnancyMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (vorhersage)), false));
  assert.doesNotMatch(lesend, /data-action="cycle-settings"/);
  assert.doesNotMatch(lesend, /<button/);
  assert.match(lesend, /health\.cycle\.pregnancy\.trimester/);
  assert.match(lesend, /health\.cycle\.pregnancy\.paused/);
});

// Die gezeichnete Zyklus-Seite (die echte render() im Fake-DOM): ein
// Nur-lesen-Mitglied in seiner eigenen Ansicht. renderCycleShell() reicht
// beide Antworten getrennt weiter - `own` an das Lesbare (die Zellen bleiben
// ansagbar), `darf` an jede Handlung (Kalenderknopf, Heute-Karte, Historie,
// Fuss). Der Leerzustand traegt seit D5 keinen CTA: der FAB legt an.
const ZYKLUS_ANTWORTEN = {
  '/health/cycle/periods': { data: [{ id: 55, user_id: 1, start_date: '2026-11-20', end_date: '2026-11-24' }, { id: 54, user_id: 1, start_date: '2026-10-22', end_date: '2026-10-26' }] },
  '/health/cycle/logs': { data: [] },
  '/health/cycle/settings': { data: { enabled: 1 } },
};

test('renderCycleShell() reicht beide Antworten getrennt weiter', async () => {
  const aktionen = (/** @type {string} */ html) => new Set([...html.matchAll(/data-action="([\w-]+)"/g)].map((m) => m[1]));
  // Beide Zweige der Schale: der Zyklus und die Schwangerschaft (Vorhersagen
  // pausiert, Kalender und Historie bleiben).
  const SCHWANGER = { ...ZYKLUS_ANTWORTEN, '/health/cycle/settings': { data: { enabled: 1, pregnancy_mode: 1, pregnancy_due_date: '2027-04-01' } } };
  for (const answers of [ZYKLUS_ANTWORTEN, SCHWANGER]) await zyklusSchale(answers, aktionen);
});

/**
 * @param {{ '/health/cycle/settings': { data: { enabled?: number, pregnancy_mode?: number } } } & Record<string, unknown>} answers
 * @param {(html: string) => Set<string>} aktionen
 */
async function zyklusSchale(answers, aktionen) {
  const ZYKLUS_ANTWORTEN = answers;
  const ZYKLUS_HANDLUNGEN = answers['/health/cycle/settings'].data.pregnancy_mode
    ? ['cycle-settings', 'cycle-add-period', 'cycle-import'] : ['cycle-start-period', 'cycle-add-period', 'cycle-import', 'cycle-settings'];
  await withHealth({ route: '/health/cycle', access: 'write', answers: ZYKLUS_ANTWORTEN }, ({ container }) => {
    const html = container.outerHTML;
    for (const a of ZYKLUS_HANDLUNGEN) assert.ok(aktionen(html).has(a), `Vorbedingung: ${a} mit Schreibrecht`);
    assert.ok(container.querySelectorAll('[data-cycle-day]').length > 0, 'Vorbedingung: Kalenderknoepfe');
    assert.ok(container.querySelectorAll('[data-cycle-edit]').length > 0, 'Vorbedingung: Historie bearbeitbar');
  });
  await withHealth({ route: '/health/cycle', access: 'read', answers: ZYKLUS_ANTWORTEN }, ({ container }) => {
    const html = container.outerHTML;
    for (const a of ZYKLUS_HANDLUNGEN) assert.ok(!aktionen(html).has(a), `${a} haengt an darf`);
    assert.equal(container.querySelectorAll('[data-cycle-day]').length, 0, 'der Kalender bekommt darf fuer den Knopf');
    assert.equal(container.querySelectorAll('[data-cycle-edit]').length, 0, 'die Historie bekommt darf');
    assert.ok(container.querySelectorAll('.cycle-cal__num').length >= 28, 'Reichweite: der Monat steht');
    assert.doesNotMatch(html, /aria-hidden="true"[^>]*>\s*<span class="cycle-cal__num">/,
      'der Kalender bekommt own fuer das Lesbare: die eigene Zelle bleibt ansagbar');
  });
}

// -------------------------------------------------------------------------
// Die zweite und dritte Verteidigungslinie
// -------------------------------------------------------------------------

// Die Seite, wie sie ein Mitglied sieht: jede Route (mit einem Zyklus, damit
// auch die Heute-Karte steht) und jeder Dialog, wie openModal() ihn bekommt.
// Daraus die `data-action`-Namen, die es wirklich gibt.
const ROUTEN = ['/health', '/health/vitals', '/health/meds', '/health/labs', '/health/activity', '/health/prevention', '/health/nutrition', '/health/cycle'];
async function gezeichneteAktionen() {
  const alle = new Set();
  const sammle = (/** @type {unknown} */ html) => { for (const m of String(html).matchAll(/data-action="([a-z0-9-]+)"/g)) alle.add(m[1]); };
  for (const route of ROUTEN) await withHealth({ route, answers: ZYKLUS_ANTWORTEN }, ({ container }) => sammle(container.outerHTML));
  await withHealth({ route: '/health/meds' }, async ({ opened }) => {
    health.setViewStateForTest('meds', { list: [{ id: 3, name: 'Ibuprofen', active: 1 }], logsByMed: { 3: [{ id: 4, status: 'taken', taken_at: '2026-01-05T08:00' }] } });
    try {
      for (const oeffne of [
        () => health.openVitalModal(/** @type {any} */ ({ type: 'weight' })), () => health.openMedModal(/** @type {any} */ ({ id: 3, name: 'Ibuprofen' })),
        () => health.openMedLogModal(4), () => health.openLabModal(null), () => health.openActivityModal(null), () => health.openPreventionModal(null),
        () => health.openNutritionModal(null), () => health.openNutritionTargetModal(), () => health.openPeriodModal(null),
        () => health.openCycleImportModal(), () => health.openDayLogModal('2026-01-05'), () => health.openCycleSettingsModal(),
      ]) await oeffne();
    } finally {
      health.setViewStateForTest('meds', { list: [], logsByMed: {} });
    }
    for (const o of opened) sammle(mountedMarkup(/** @type {any} */ (o)));
  });
  return alle;
}

/**
 * Ein Tipp auf ein Element, das in den Bereich der gezeichneten Seite gesetzt
 * wird (unter `.health-page`, wo der Riegel in der Erfassungsphase haengt).
 * Gemessen: haelt der Riegel ihn an, und erreicht er den Zuhoerer am Element?
 * @param {import('./fake-dom.js').FakeElement} container
 * @param {string} markup
 * @param {{ into?: string }} [opts]
 */
function tippe(container, markup, { into = '.split-view' } = {}) {
  const host = container.querySelector(into);
  assert.ok(host, `Reichweite: ${into} steht`);
  host.insertAdjacentHTML('beforeend', markup);
  const el = /** @type {import('./fake-dom.js').FakeElement} */ (host.lastElementChild);
  const ziel = el.querySelector('[data-tap]') ?? el;
  let erreicht = false;
  ziel.addEventListener('click', () => { erreicht = true; });
  /** @type {import('./fake-dom.js').FakeEvent} */
  const ev = { type: 'click', detail: 1, button: 0 };
  ziel.dispatchEvent(ev);
  el.remove();
  return { angehalten: Boolean(ev.defaultPrevented), erreicht };
}

test('READ_SAFE_ACTIONS ist eine Positivliste und enthaelt nur lesende Aktionen', async () => {
  const erlaubt = [...health.READ_SAFE_ACTIONS].sort();
  // R16: dazu der dritte Tabwechsel (Kartentitel "Letzte Vitalwerte") und der
  // CSV-Export im Kopf - ein Download, der schon als Karte ohne Schreibrecht
  // offenstand (dort als blosse Links, deshalb ohne `data-action`).
  // R24 (E9): `ov-go-meds` stand in der Karte „Schnell erfassen" - die ist weg,
  // das Erfassen-Menue am FAB gibt es nur mit Schreibrecht.
  assert.deepEqual(erlaubt, ['cancel', 'health-export', 'ov-go-cycle', 'ov-go-vitals'],
    'Dialog schliessen, zwei Bereichswechsel und der Export-Dialog - alles andere dieser Seite schreibt');

  // Und die Gegenprobe gegen die gezeichnete Seite: JEDE andere `data-action`
  // ist damit gesperrt. Kaeme morgen eine dazu, waere sie es auch - das ist der
  // ganze Sinn der Positivliste.
  const alle = await gezeichneteAktionen();
  assert.ok(alle.size >= 20, `nur ${alle.size} Aktionen gezeichnet - die Messung misst nichts`);
  for (const name of erlaubt) assert.ok(alle.has(name), `${name} steht in der Liste, aber nirgends auf der Seite`);
  const schreibend = [...alle].filter((a) => !health.READ_SAFE_ACTIONS.has(a));
  for (const name of ['cycle-start-period', 'med-delete', 'ov-add-vital', 'cycle-settings']) assert.ok(schreibend.includes(name), `Reichweite: ${name}`);
  await withHealth({ access: 'read' }, ({ container }) => {
    for (const name of alle) {
      const { angehalten, erreicht } = tippe(container, `<button type="button" data-action="${name}"><span data-tap>x</span></button>`);
      const lesend = health.READ_SAFE_ACTIONS.has(name);
      assert.equal(angehalten, !lesend, `${name}: bei health: read ${lesend ? 'offen' : 'gesperrt'}`);
      assert.equal(erreicht, lesend, `${name}: ${lesend ? 'der Tipp kommt an' : 'kein Zuhoerer am Knopf laeuft'}`);
    }
  });
});

// Je Schreibhaken ein Renderer, der ihn mit Schreibrecht zeichnet.
const nahrung = { id: 7, title: 'Linsensuppe', consumed_at: '2026-06-01T12:30', meal_type: 'lunch', energy_kcal: 651, fat_g: null, saturated_fat_g: null, carbs_g: null, sugar_g: null, protein_g: 31.5, salt_g: null, fiber_g: null, note: null };
/** @type {Record<string, () => string>} */
const HAKEN_QUELLEN = {
  'data-med-edit': () => mitView('meds', { meId: 1, personId: 1, list: [medikament()], logsByMed: {}, __reset: { list: [] } }, () => markupOf(health.medCardMarkup(/** @type {any} */ (medikament())))),
  'data-medlog-edit': () => mitView('meds', { meId: 1, personId: 1, list: [medikament()], logsByMed: { 8: [{ id: 77, schedule_id: 2, status: 'taken', taken_at: '2026-06-15T08:05' }] }, __reset: { list: [], logsByMed: {} } }, () => markupOf(health.medLogHistoryMarkup())),
  'data-dose-take': () => mitView('meds', { meId: 1, personId: 1, list: [medikament()], logsByMed: {}, __reset: { list: [] } }, () => markupOf(health.dueRowMarkup(/** @type {any} */ (dosis()), /** @type {any} */ (medikament()), null))),
  'data-ov-dose-take': () => markupOf(health.overviewDueRowMarkup(/** @type {any} */ (dosis()), /** @type {any} */ (medikament()), null, true)),
  'data-prn-take': () => mitView('meds', { meId: 1, personId: 1, list: [], logsByMed: {}, __reset: {} }, () => markupOf(health.prnRowMarkup(/** @type {any} */ (medikament({ id: 9, prn: 1 })), 'meds', true))),
  'data-activity-edit': () => markupOf(health.activityRowMarkup(/** @type {any} */ ({ id: 21, type: 'run', performed_at: '2026-06-14', duration_min: 45 }), true)),
  'data-prevention-edit': () => markupOf(health.preventionRowMarkup(/** @type {any} */ ({ id: 33, given_on: '2026-03-02' }), true)),
  'data-vital-edit': () => mitView('vitals', { meId: 1, personId: 1, rows: [messung()], range: 'month', __reset: { rows: [] } }, () => markupOf(health.recentMeasurementsMarkup(/** @type {any} */ (gewicht())))),
  'data-cycle-day': () => mitView('cycle', { meId: 1, personId: 1, anchor: '2026-06-15', periods: [periode()], logs: [], settings: {}, likelihoodSymptom: null, __reset: { periods: [], logs: [] } }, () => markupOf(health.cycleCalendarMarkup(true, null, true))),
  'data-cycle-edit': () => mitView('cycle', { meId: 1, personId: 1, periods: [periode()], logs: [], settings: {}, __reset: { periods: [] } }, () => markupOf(health.cycleHistoryMarkup(true))),
  'data-nutrition-edit': () => markupOf(health.nutritionRowMarkup(/** @type {any} */ (nahrung), true)),
};
HAKEN_QUELLEN['data-dose-skip'] = HAKEN_QUELLEN['data-dose-take'];
HAKEN_QUELLEN['data-ov-dose-skip'] = HAKEN_QUELLEN['data-ov-dose-take'];

test('WRITE_HOOKS nennt jeden schreibenden Bedienhaken ohne `data-action`', async () => {
  const genannt = new Set(health.WRITE_HOOKS.split(',').map((s) => s.trim().replace(/^\[|\]$/g, '')));
  // Die Haken, die die Seite wirklich an eine Schreibfunktion bindet. Kaeme
  // einer dazu, ohne dass er hier steht, faende ihn der Riegel nicht - deshalb
  // steht die Liste zweimal und wird verglichen.
  const erwartet = [
    'data-med-edit', 'data-medlog-edit', 'data-dose-take', 'data-dose-skip',
    'data-ov-dose-take', 'data-ov-dose-skip', 'data-prn-take',
    'data-activity-edit', 'data-prevention-edit', 'data-vital-edit',
    'data-cycle-day', 'data-cycle-edit',
    'data-nutrition-edit', 'data-nutrition-target',
  ];
  assert.deepEqual([...genannt].sort(), [...erwartet].sort());
  // Jeder Haken wird mit Schreibrecht wirklich gezeichnet - sonst stuende er
  // im Riegel, aber nicht mehr auf der Seite.
  withAccess({ health: 'write' }, () => {
    for (const [hook, quelle] of Object.entries(HAKEN_QUELLEN)) {
      assert.ok(select(parseHtml(quelle()), `[${hook}]`).length > 0, `${hook} steht im Riegel, aber nicht mehr im Markup`);
    }
  });
  await withHealth({ route: '/health/nutrition', answers: { '/health/nutrition/entries': { data: [nahrung] } } }, ({ container }) => {
    assert.ok(container.querySelector('[data-nutrition-target]'), 'data-nutrition-target steht im Riegel, aber nicht mehr im Markup');
  });
  assert.deepEqual([...Object.keys(HAKEN_QUELLEN), 'data-nutrition-target'].sort(), [...erwartet].sort(), 'Reichweite: jeder Haken gemessen');
  // Und die lesenden Haken stehen ausdruecklich NICHT drin - ein Riegel, der
  // sie mitnaehme, sperrte den Berechtigten aus.
  for (const lesend of ['data-range', 'data-step', 'data-person-id', 'data-vital-nav',
    'data-cycle-month', 'data-likelihood-symptom', 'data-export-area']) {
    assert.ok(!genannt.has(lesend), `${lesend} liest nur und gehoert nicht in den Riegel`);
  }
});

test('readOnlyLatch(): Erfassungsphase, Positivliste, und das Fasten-Panel bleibt aussen vor', async () => {
  // Gemessen an der gezeichneten Seite: der Riegel haengt in der
  // Erfassungsphase an der Seite - ein Riegel in der Blasenphase kaeme nach dem
  // Listener am Knopf selbst, der Dialog stuende dann schon.
  await withHealth({ access: 'read' }, ({ container }) => {
    for (const hook of health.WRITE_HOOKS.split(',').map((s) => s.trim().replace(/^\[|\]$/g, ''))) {
      assert.deepEqual(tippe(container, `<button type="button" ${hook}="1"><span data-tap>x</span></button>`), { angehalten: true, erreicht: false }, `${hook} bei health: read`);
    }
    assert.deepEqual(tippe(container, '<button type="button" data-range="month">x</button>'), { angehalten: false, erreicht: true }, 'ein lesender Haken bleibt offen');
    // pages/health/views/fasting.ts fragt selbst und zeigt bei read eine
    // vollstaendige Leseansicht - der Riegel nimmt das Fasten-Panel aus.
    assert.deepEqual(tippe(container, '<div data-fasting-root><button type="button" data-action="fasting-start" data-tap>x</button></div>'),
      { angehalten: false, erreicht: true }, 'im Fasten-Panel fragt das Panel selbst');
  });
  // Mit Schreibrecht haelt der Riegel nichts an.
  await withHealth({ access: 'write' }, ({ container }) => {
    assert.deepEqual(tippe(container, '<button type="button" data-med-edit="1">x</button>'), { angehalten: false, erreicht: true });
    assert.deepEqual(tippe(container, '<button type="button" data-action="med-delete">x</button>'), { angehalten: false, erreicht: true });
  });
});

// Jeder Bereich mit Daten, die mit Schreibrecht jeden Haken zeichnen.
const heute = () => todayKey();
const SEITEN_ANTWORTEN = {
  ...ZYKLUS_ANTWORTEN,
  '/health/medications': () => ({ data: [
    { id: 8, name: 'Ibuprofen', active: 1, prn: 0, schedules: [{ id: 2, medication_id: 8, time_of_day: '08:00', days_mask: null, dose_qty: 1, active: 1 }], logs: [] },
    { id: 9, name: 'Novalgin', active: 1, prn: 1, prn_dose_qty: 1, prn_min_interval_hours: 6, schedules: [], logs: [] },
  ] }),
  '/health/activities': () => ({ data: [{ id: 21, type: 'run', performed_at: `${heute()}T08:00`, duration_min: 45 }] }),
  '/health/prevention/types': { data: [{ id: 12, name: 'Tetanus', kind: 'vaccination' }] },
  '/health/prevention/records': { data: [{ id: 33, type_id: 12, given_on: '2026-03-02' }] },
  '/health/labs': { data: [befund()] },
};

/** @typedef {{ root: import('./fake-dom.js').FakeElement }} AlteWurzelView Ein Bereichszustand, dessen Wurzel der Fall austauscht */
/** @typedef {{ route: string, view: AlteWurzelView, wire: () => void, hook: string }} AlteWurzelFall */

/**
 * Die zweite Linie des Riegels (#1265), je Verdrahtung gemessen: eine Wurzel,
 * die noch das Markup mit Schreibrecht traegt (ein aelterer Render), wird bei
 * `health: read` verdrahtet - ein Tipp auf den Schreibhaken tut nichts. Die
 * Wurzel haengt ausserhalb der Seite, also ohne die erste Linie (readOnlyLatch).
 * Gegenprobe mit Schreibrecht: derselbe Tipp handelt.
 * @param {AlteWurzelFall} fall
 * @returns {Promise<Record<string, number | boolean>>}
 */
async function verdrahteAlteWurzel({ route, view, wire, hook }) {
  return withHealth({ route, answers: SEITEN_ANTWORTEN }, async ({ doc, opened, writesAsked }) => {
    assert.ok(view.root?.querySelector(hook), `Vorbedingung: ${route} zeichnet ${hook} mit Schreibrecht`);
    const html = view.root.outerHTML;
    const original = view.root;
    /** @type {Record<string, number | boolean>} */
    const ergebnis = {};
    try {
      for (const recht of ['read', 'write']) {
        const host = doc.createElement('div');
        doc.body.appendChild(host);
        host.insertAdjacentHTML('beforeend', html);
        view.root = /** @type {import('./fake-dom.js').FakeElement} */ (host.firstElementChild);
        const vorher = [opened.length, writesAsked().length];
        await withAccess({ health: recht }, async () => {
          wire();
          const el = /** @type {import('./fake-dom.js').FakeElement} */ (view.root.querySelector(hook));
          // Die zweite Linie fuer sich: haengt am Haken ueberhaupt ein Zuhoerer?
          // (Was ein Zuhoerer taete, haelt sonst die dritte Linie im Einstieg an
          // und verdeckte, ob die Verdrahtung gefragt hat.)
          ergebnis[`${recht}:zuhoerer`] = (el.listeners.get('click') ?? []).length;
          el.click();
          await settle();
        });
        ergebnis[recht] = opened.length > vorher[0] || writesAsked().length > vorher[1];
        host.remove();
      }
    } finally {
      view.root = original;
    }
    return ergebnis;
  });
}

test('der Riegel steht in jeder Verdrahtung VOR der ersten Schreib-Aktion', async () => {
  const faelle = /** @type {AlteWurzelFall[]} */ (/** @type {unknown} */ ([
    { route: '/health/cycle', view: cycleView, wire: health.wireCycle, hook: '[data-cycle-day]' },
    { route: '/health/cycle', view: cycleView, wire: health.wireCycle, hook: '[data-action="cycle-settings"]' },
    { route: '/health/meds', view: medsView, wire: health.wireMeds, hook: '[data-med-edit]' },
    { route: '/health/meds', view: medsView, wire: health.wireMeds, hook: '[data-dose-take]' },
    { route: '/health/activity', view: activityView, wire: health.wireActivity, hook: '[data-activity-edit]' },
    { route: '/health/prevention', view: preventionView, wire: health.wirePrevention, hook: '[data-prevention-edit]' },
    // Zwei Tabs mischen lesende und schreibende Verdrahtungen - dort waere ein
    // `return` das falsche Werkzeug (er naehme den Trend-Umschalter und die
    // Kachel-Navigation mit), deshalb je eine Bedingung.
    { route: '/health/labs', view: labsView, wire: health.wireLabs, hook: '[data-action="lab-edit"]' },
    { route: '/health/labs', view: labsView, wire: health.wireLabsDetail, hook: '[data-action="lab-edit"]' },
    { route: '/health', view: overviewView, wire: health.wireOverview, hook: '[data-ov-dose-take]' },
  ]));
  for (const fall of faelle) {
    const ergebnis = await verdrahteAlteWurzel(fall);
    assert.equal(ergebnis.write, true, `${fall.hook}: mit Schreibrecht handelt der Tipp (Gegenprobe)`);
    assert.ok(/** @type {number} */ (ergebnis['write:zuhoerer']) > 0, `${fall.hook}: mit Schreibrecht verdrahtet (Gegenprobe)`);
    assert.equal(ergebnis.read, false, `${fall.hook}: bei health: read tut der Tipp nichts`);
    assert.equal(ergebnis['read:zuhoerer'], 0, `${fall.hook}: bei health: read verdrahtet ${fall.route} keinen Schreibweg`);
  }
  // ... und das Lesende darunter bleibt: der Analyt-Umschalter der Befunde.
  await withHealth({ route: '/health/labs', access: 'read', answers: SEITEN_ANTWORTEN }, ({ container }) => {
    const umschalter = container.querySelector('[data-lab-trend]');
    assert.ok(umschalter, 'Reichweite: der Umschalter steht bei read');
    labsView.trendAnalyte = null;
    umschalter.click();
    assert.equal(labsView.trendAnalyte, umschalter.getAttribute('data-lab-trend'), 'ein `return` haette den lesenden Umschalter mit abgeschnitten');
  });
});

// Der Bedarfs-Countdown ist Auskunft, kein Knopf. `wirePrn()` haengt nicht nur
// den Klick an, sondern startet ueber `ensurePrnTicker()` auch das Intervall,
// das `[data-prn-countdown]` jede Minute nachfuehrt und die Zeile umschaltet,
// sobald die Sperrfrist abgelaufen ist.
//
// `markupOf(prnRowMarkup())` rendert diesen Countdown fuer JEDEN - nur der Knopf haengt
// an `own`. Steht `wirePrn()` hinter dem Riegel, sieht ein Nur-lesen-Mitglied
// also "noch 20 Minuten" und dann fuer immer weiter "noch 20 Minuten": der
// Zaehler friert auf dem Wert des ersten Rendervorgangs ein und springt auch
// nicht auf "bereit", wenn die Frist wirklich ablaeuft.
test('der Bedarfs-Ticker laeuft auch ohne Schreibrecht weiter (#1265 P2)', async () => {
  for (const [route, view, wire] of /** @type {Array<[string, AlteWurzelView, () => void]>} */ (/** @type {unknown} */ ([['/health/meds', medsView, health.wireMeds], ['/health', overviewView, health.wireOverview]]))) {
    await withHealth({ route, access: 'read', answers: SEITEN_ANTWORTEN }, async ({ intervals }) => {
      assert.ok(view.root?.querySelector('[data-prn-countdown]'), `Reichweite: ${route} zeigt den Countdown auch bei read`);
      assert.equal(view.root.querySelector('[data-prn-take]'), null, `${route}: kein Bedarfsknopf bei read`);
      // Der Ticker ist einer fuer die Seite: je Verdrahtung neu gestartet gemessen.
      intervals.length = 0;
      healthPageState.prnTicker = null;
      await withAccess({ health: 'read' }, () => wire());
      assert.deepEqual(intervals, [60_000], `${route}: die Verdrahtung startet den Minutentakt auch ohne Schreibrecht`);
    });
  }
});

test('jeder Einstieg in einen Schreibweg fragt selbst noch einmal', async () => {
  // Die dritte Linie: ein Aufruf, der gar nicht ueber einen Knopf kommt (FAB,
  // Deep-Link, ein Aufrufer, den es morgen gibt), findet denselben Riegel.
  // Gemessen: bei health: read oeffnet er keinen Dialog und sendet nichts; mit
  // Schreibrecht tut er es (Gegenprobe).
  await withHealth({ route: '/health/meds', answers: SEITEN_ANTWORTEN }, async ({ container, opened, writesAsked, stage }) => {
    const knopf = (/** @type {string} */ sel) => { const el = container.querySelector(sel); assert.ok(el, `Reichweite: ${sel}`); return el; };
    medsView.logsByMed = { ...medsView.logsByMed, 8: [/** @type {import('../public/pages/health/types.ts').MedicationLogRow} */ ({ id: 4, medication_id: 8, status: 'taken', taken_at: '2026-01-05T08:00' })] };
    cycleView.personId = cycleView.meId;
    const ov = stage.doc.createElement('button');
    for (const [k, v] of Object.entries({ 'data-med-id': '8', 'data-schedule-id': '2', 'data-scheduled-at': `${heute()}T08:00` })) ov.setAttribute(k, v);
    const einstiege = {
      openVitalModal: () => health.openVitalModal(/** @type {any} */ ({ type: 'weight' })),
      openMedModal: () => health.openMedModal(null),
      openMedLogModal: () => health.openMedLogModal(4),
      openLabModal: () => health.openLabModal(null),
      openActivityModal: () => health.openActivityModal(null),
      openPreventionModal: () => health.openPreventionModal(null),
      openPeriodModal: () => health.openPeriodModal(null),
      openDayLogModal: () => health.openDayLogModal('2026-01-05'),
      openCycleSettingsModal: () => health.openCycleSettingsModal(),
      openCycleImportModal: () => health.openCycleImportModal(),
      handleDose: () => handleDose(/** @type {HTMLButtonElement} */ (/** @type {unknown} */ (knopf('[data-dose-take]'))), 'take'),
      handleOverviewDose: () => handleOverviewDose(/** @type {HTMLButtonElement} */ (/** @type {unknown} */ (ov)), 'take'),
      handlePrnDose: () => handlePrnDose(/** @type {HTMLButtonElement} */ (/** @type {unknown} */ (knopf('[data-prn-take]')))),
      cycleStartPeriodToday: () => health.cycleStartPeriodToday(),
      cycleEndPeriodToday: () => { cycleView.periods = [/** @type {import('../public/pages/health/types.ts').CyclePeriodRow} */ ({ id: 60, user_id: 1, start_date: heute(), end_date: null })]; return health.cycleEndPeriodToday(); },
    };
    for (const [name, einstieg] of Object.entries(einstiege)) {
      for (const recht of ['read', 'write']) {
        const vorher = [opened.length, writesAsked().length];
        await withAccess({ health: recht }, async () => { await einstieg(); await settle(); });
        const gehandelt = opened.length > vorher[0] || writesAsked().length > vorher[1];
        assert.equal(gehandelt, recht === 'write', `${name}() bei health: ${recht} ${recht === 'write' ? 'handelt (Gegenprobe)' : 'fragt nicht (oder zu spaet) nach dem Recht'}`);
      }
    }
  });
});

test('der Fasten-Tab fragte schon immer selbst - und tut es weiter', async () => {
  // Er ist der einzige Teil des Moduls, der die Regel vor #1265 erfuellte:
  // `writable` verlangt ausdruecklich das Schreibrecht auf `health`, und jeder
  // Schreibweg geht zusaetzlich durch requireFastingWrite(). Deshalb nimmt ihn
  // readOnlyLatch() aus - und deshalb steht hier die Zusicherung, dass die
  // Grundlage dafuer noch da ist: gemessen am gezeichneten Fasten-Panel und am
  // Schreibweg selbst.
  const FASTEN = { '/health/fasting/state': { data: { active: null, last: null, history: [], settings: {}, canWrite: true } } };
  const SCHREIBWEGE = ['data-fasting-earlier', 'data-fasting-backfill'];
  await withHealth({ route: '/health/fasting', access: 'write', capabilities: { health_use_fasting: 'allow' }, answers: FASTEN }, ({ container }) => {
    assert.ok(container.querySelector('[data-fasting-root]'), 'Reichweite: das Fasten-Panel steht');
    for (const a of SCHREIBWEGE) assert.ok(container.querySelector(`[${a}]`), `Vorbedingung: ${a} mit Schreibrecht`);
    assert.doesNotMatch(container.outerHTML, /health\.fasting\.readOnly/);
  });
  await withHealth({ route: '/health/fasting', access: 'read', capabilities: { health_use_fasting: 'allow' }, answers: FASTEN }, ({ container }) => {
    assert.ok(container.querySelector('[data-fasting-root]'), 'die Leseansicht steht');
    for (const a of SCHREIBWEGE) assert.equal(container.querySelector(`[${a}]`), null, `${a}: writable verlangt das Schreibrecht auf health`);
    assert.match(container.outerHTML, /health\.fasting\.readOnly/, 'statt der Knoepfe der Satz, dass nur gelesen wird');
  });
  withAccess({ health: 'read' }, () => assert.throws(() => requireFastingWrite(), /FASTING_READ_ONLY/, 'jeder Schreibweg geht durch requireFastingWrite()'));
  withAccess({ health: 'write' }, () => assert.doesNotThrow(() => requireFastingWrite()));
});

test('Gesundheit hat keine Display-Ausnahme - der Server gibt keine her', () => {
  assert.deepEqual(displaySchreibt(['health']), [],
    'gaebe es hier eine Route, brauchte die betroffene Stelle ein actingAsDisplay() VOR der Modulregel');
});

// =========================================================================
// #1265 P6: Haushaltshilfe
//
// Ein eigener Abschnitt mit eigenem Import, damit er neben den Paketen der
// anderen Seiten steht, ohne deren Zeilen zu beruehren. Gemessen wird wie in
// P1/P2 am ERZEUGTEN MARKUP und im Paar - bei `read` weg, bei `write` da -,
// jeweils mit einem Inhalt, den nur ein wirklich gelaufener Renderer ausgibt.
//
// ZWEI QUELLEN FUER DIESELBE ANTWORT. Die Besuchszeilen haengen schon an
// Serverfeldern (`can_edit`, `can_delete`, `can_mark_paid`, #1135/#1136), und
// der Server rechnet das Modulrecht dort ein. Die Fixtures unten tragen deshalb
// ABSICHTLICH veraltete Felder (`can_*: true` bei `read`): die Seite muss auch
// dann schweigen, wenn die letzte Antwort aelter ist als der Rechtewechsel.
//
// DIE KREUZABHAENGIGKEIT. Der Einsatz-Dialog laedt einen Beleg hoch, und das
// ist `POST /documents` - ein Schreibweg in ein FREMDES Modul. Er wird an
// beiden Enden gemessen: am Markup (`receiptFieldHtml`) und am gefahrenen
// Absenden, das die Anfrage dann UNTERLASSEN muss.
//
// KEIN WANDTABLETT, KEIN PERSONAL. Ein Display erreicht die Seite nicht (der
// letzte Test dieses Abschnitts), und ein Konto der Haushaltshilfe meldet sich
// auf keinem Weg an (`canSignIn` in server/auth.js, `npm run test:staff-sign-in`).
// Die Modulregel nimmt hier also niemandem etwas weg, was der Server ihm gaebe.
// =========================================================================

const { __test: hk } = /** @type {{ __test: any }} */ (await import('../public/pages/housekeeping/index.ts'));

/**
 * Ein Container wie in test-housekeeping-ui.js, der zusaetzlich mitschreibt,
 * WELCHE Knoepfe ein Renderer verdrahten will. Die Verdrahtung hat kein Markup;
 * ohne diese Spur liefe „bei read haengt nichts" ins Leere.
 */
// Die Aufgabenliste verdrahtet seit R16 den Wisch; dessen einmaliger Hinweis
// (`maybeShowSwipeHint`, utils/swipe-row.ts) liest den Pfad der Seite.
globalThis.location = globalThis.location ?? { pathname: '/housekeeping' };

function hkContainer() {
  return {
    html: '',
    gefragt: [],
    isConnected: true,
    // Die Besuchszeilen tragen seit D6 (Critique 2026-10-16) einen Mehr-Knopf;
    // wireVisitRows() haengt dafuer installPopoverMenus() an die Wurzel.
    dataset: {},
    addEventListener() {},
    // Die Seite zeichnet mit lit-html (utils/lit-draw.ts): frische Knoten aus
    // dem Dokument von lit-html, an die Stelle der Kinder.
    ownerDocument: litDocument,
    replaceChildren(/** @type {unknown[]} */ ...nodes) { this.html = nodesMarkup(nodes); },
    insertAdjacentHTML(_position, markup) { this.html += markup; },
    querySelector(sel) { this.gefragt.push(sel); return null; },
    querySelectorAll(sel) { this.gefragt.push(sel); return []; },
  };
}

/** Rechte setzen und die Seite in einen bekannten Ausgangszustand bringen. */
function hkState(patch) {
  const s = hk.state();
  Object.assign(s, {
    tab: 'dashboard', dashboard: {}, tasks: [], templates: [], workers: [],
    recentVisits: [], reports: [], visitReport: null, selectedStaffId: null,
    staffVisits: [], currency: 'EUR', reportMonth: null, currentMonth: '2026-08',
    // Wie ein Admin: die Faelle hier messen das Modulrecht. Ohne `can_manage`
    // (Mitglied) eigene Faelle unten.
    canManageWorkers: true,
  }, patch);
  return s;
}

/**
 * Faehrt `fn` mit einem API-Stub, der jede Anfrage mitschreibt, und mit einem
 * Toast, der nichts tut - `window.yuvomi` ist im Mini-DOM ein leeres Objekt,
 * und ein Fehlerpfad der Seite ruft `showToast` ohne `?.` davor.
 */
async function mitHkApi(fn, antworten = {}) {
  const anfragen = [];
  const vorher = { api: globalThis.__apiStub, toast: globalThis.window.yuvomi?.showToast };
  const rec = (methode) => async (url, body) => {
    anfragen.push(`${methode} ${url}`);
    return antworten[`${methode} ${url}`] ?? { data: null, body };
  };
  globalThis.__apiStub = { get: rec('GET'), post: rec('POST'), put: rec('PUT'), patch: rec('PATCH'), delete: rec('DELETE') };
  globalThis.window.yuvomi = globalThis.window.yuvomi ?? {};
  globalThis.window.yuvomi.showToast = () => {};
  try {
    await fn(anfragen);
  } finally {
    globalThis.__apiStub = vorher.api;
    globalThis.window.yuvomi.showToast = vorher.toast;
  }
  return anfragen;
}

/**
 * Faengt, was die Seite `openModal()` uebergibt (der Loader-Stub reicht es an
 * `__openModal`). Die Dialoge dieser Seite oeffnen synchron.
 */
function mitModal(fn) {
  const geoeffnet = [];
  const vorher = globalThis.__openModal;
  // Die Dialoge der Haushaltshilfe zeichnen per `mount` (lit-html): `content`
  // ist das Markup, das der Rumpf beim Oeffnen bekommt.
  globalThis.__openModal = (opts) => { geoeffnet.push({ ...opts, content: mountedMarkup(opts) }); };
  try { fn(); } finally { globalThis.__openModal = vorher; }
  return geoeffnet;
}

const hkBesuch = (over = {}) => ({
  id: 12, worker_id: 7, check_in: '2026-08-06T09:00:00.000Z', total_amount: 40,
  daily_rate: 40, extras: 0, paid_at: null, rate_type: 'daily',
  can_edit: true, can_delete: true, can_mark_paid: true, can_mark_unpaid: false, ...over,
});

// -------------------------------------------------------------------------
// Die Frage selbst
// -------------------------------------------------------------------------

test('housekeeping.readOnly() folgt dem Rechte-Store - und `housekeeping` ist ein Modulname, den es gibt', () => {
  // Im Paar, wie bei der Gesundheit: ginge der Name ins Leere, fiele
  // moduleAccess() still auf `write` durch und readOnly() bliebe bei `read` false.
  assert.equal(hk.readOnly(), false, 'ohne Rechte fail-open');
  withAccess({ housekeeping: 'read' }, () => assert.equal(hk.readOnly(), true));
  withAccess({ housekeeping: 'write' }, () => assert.equal(hk.readOnly(), false));
  withAccess({ documents: 'read' }, () => assert.equal(hk.readOnly(), false,
    'ein FREMDES Modul auf read sperrt die Seite nicht - nur den Beleg'));
});

// -------------------------------------------------------------------------
// Uebersicht: Check-Knopf, Leerzustand, letzte Besuche
// -------------------------------------------------------------------------

test('Check-Knopf mit `housekeeping: read`: eine offene Sitzung bleibt als Zeichen, sonst faellt er weg', () => {
  hkState({
    workers: [
      { id: 7, display_name: 'Ana', current_session: { check_in: '2026-08-06T08:30:00Z' } },
      // War heute da, ist aber gegangen: die Zeile nennt den Einsatz, „gerade
      // im Haus" waere falsch. Das Zeichen haengt an der OFFENEN Sitzung.
      { id: 8, display_name: 'Bea', current_session: null, today_session: { check_in: '2026-08-06T07:00:00Z' } },
      { id: 9, display_name: 'Cem', current_session: null, today_session: null },
    ],
  });

  const lesen = withAccess({ housekeeping: 'read' }, () => markupOf(hk.renderWorkerSummary()));
  const [ana, bea, cem] = lesen.split('<section class="housekeeping-worker-strip">').slice(1);
  assert.equal((lesen.match(/data-worker-check=/g) ?? []).length, 0, 'kein Knopf, der ein- oder auscheckt');
  assert.doesNotMatch(lesen, /<button/, 'und auch sonst keiner');
  assert.match(ana, /<span class="housekeeping-check-small housekeeping-check-small--static" role="img" aria-label="dashboard\.housekeepingPresent">/,
    'die offene Sitzung bleibt als Zeichen, dessen Beschriftung den Zustand nennt');
  assert.doesNotMatch(ana, /disabled/, 'ein Zeichen, kein gesperrter Knopf');
  assert.doesNotMatch(bea, /housekeeping-check-small/, 'eine beendete Sitzung ist kein „gerade im Haus"');
  assert.match(bea, /housekeeping\.visitRecordedAt/, 'ihr Einsatz von heute steht weiter in der Zeile');
  assert.doesNotMatch(cem, /housekeeping-check-small/, 'ohne Sitzung gibt es keinen Zustand zu zeigen');
  assert.match(cem, /Cem/, 'der Renderer lief - die Person steht da');

  const schreiben = withAccess({ housekeeping: 'write' }, () => markupOf(hk.renderWorkerSummary()));
  assert.equal((schreiben.match(/data-worker-check=/g) ?? []).length, 3, 'mit Schreibrecht je Person ein Knopf');
  assert.match(schreiben, /housekeeping\.checkOut/);
  assert.match(schreiben, /housekeeping\.checkIn/);
  assert.doesNotMatch(schreiben, /housekeeping-check-small--static/, 'und kein Zeichen daneben');
});

test('Leere Uebersicht mit `housekeeping: read`: kein „Profil anlegen"', () => {
  hkState({ workers: [] });
  const lesen = withAccess({ housekeeping: 'read' }, () => markupOf(hk.renderWorkerSummary()));
  assert.doesNotMatch(lesen, /housekeeping-create-profile/);
  assert.match(lesen, /housekeeping\.noWorkerTitle/, 'die Auskunft bleibt');
  const schreiben = withAccess({ housekeeping: 'write' }, () => markupOf(hk.renderWorkerSummary()));
  assert.match(schreiben, /id="housekeeping-create-profile"/, 'mit Schreibrecht bleibt die Aktion - sonst maesse die Zeile oben nichts');
});

test('Uebersicht mit `housekeeping: read`: nur der Bericht wird verdrahtet, weder Check noch Bearbeiten', () => {
  hkState({
    workers: [{ id: 7, display_name: 'Ana', current_session: null }],
    recentVisits: [hkBesuch()],
  });
  const lesen = hkContainer();
  withAccess({ housekeeping: 'read' }, () => hk.renderDashboard(lesen));
  assert.ok(!lesen.gefragt.includes('[data-worker-check]'), 'der Check-Knopf wird nicht verdrahtet');
  assert.ok(!lesen.gefragt.includes('[data-edit-visit]'), 'das Bearbeiten nicht');
  assert.ok(lesen.gefragt.includes('[data-open-visit]'), 'der Bericht schon - er liest');
  assert.doesNotMatch(lesen.html, /data-edit-visit=/, 'die veralteten Felder (`can_edit: true`) bieten trotzdem nichts an');
  assert.match(lesen.html, /data-open-visit="12"/, 'der Besuch fuehrt zu seinem Bericht');

  const schreiben = hkContainer();
  withAccess({ housekeeping: 'write' }, () => hk.renderDashboard(schreiben));
  assert.ok(schreiben.gefragt.includes('[data-worker-check]'));
  assert.ok(schreiben.gefragt.includes('[data-edit-visit]'));
  assert.match(schreiben.html, /data-edit-visit="12"/);
});

test('Besuchszeile mit `housekeeping: read`: Bearbeiten und Loeschen weg, der Zahlstatus ohne Admin-Hinweis', () => {
  const offen = hkBesuch();
  const bezahlt = hkBesuch({ paid_at: '2026-08-07T10:00:00Z', can_edit: false, can_delete: false, can_mark_paid: false });
  withAccess({ housekeeping: 'read' }, () => {
    // Seit D6 (Critique 2026-10-16): der Zeilenkoerper oeffnet den Bericht,
    // Bearbeiten/Bezahlen/Loeschen stehen im Mehr-Knopf - bei `read` gibt es ihn nicht.
    assert.equal(hk.visitMenuHtml(offen, 'x'), '', 'kein Mehr-Knopf, auch nicht mit veralteten Feldern');
    // „nur durch einen Admin" ist bei `read` nicht der Grund - dort fehlen die
    // Knoepfe an jedem Besuch, bezahlt oder nicht.
    assert.equal(hk.visitPaymentMeta(bezahlt), 'housekeeping.paymentPaid');
    assert.equal(hk.visitPaymentMeta(offen), 'housekeeping.paymentPending');
  });
  withAccess({ housekeeping: 'write' }, () => {
    assert.match(hk.visitMenuHtml(offen, 'x'), /data-edit-visit="12"/);
    assert.match(hk.visitMenuHtml(offen, 'x'), /data-delete-visit="12"/);
    assert.equal(hk.visitMenuHtml(bezahlt, 'x'), '', 'am abgerechneten Besuch gesteht der Server nichts zu - kein leerer Knopf');
    assert.match(hk.visitPaymentMeta(bezahlt), /housekeeping\.settledAdminOnly/,
      'mit Schreibrecht nennt die Zeile weiter, warum ein bezahlter Besuch gesperrt ist');
  });
});

// -------------------------------------------------------------------------
// Aufgaben
// -------------------------------------------------------------------------

// Re-Critique 2026-09-27 (R11 H6): ein Tipp auf die Aufgabenzeile tat nichts,
// mobil war der Stift das einzige Ziel. Wie die Geburtstagszeile (R8) ist die
// Hauptspalte mit Schreibrecht jetzt der Knopf zum Bearbeiten. Bei `read`
// verspricht die Spalte kein Bearbeiten.
//
// R16 (Critique 2026-10-05, P1 Bausteine): der Stift doppelte genau diesen
// Knopf und ist weg, der Papierkorb steht im Dialogfuss und auf dem Wisch.
// Die Zeile fuehrt KEINE Aktionszone mehr.
test('H6: die Aufgabenzeile der Haushaltshilfe oeffnet mit Schreibrecht das Bearbeiten - lesend verspricht sie nichts', () => {
  hkState({
    tasks: [{ id: 3, name: 'Fenster putzen', area: 'Wohnzimmer', frequency_days: 14, urgency_status: 'today', last_completed: '2026-07-01' }],
  });
  const schreiben = hkContainer();
  withAccess({ housekeeping: 'write' }, () => hk.renderTasks(schreiben));
  const haupt = schreiben.html.match(/<button type="button" class="list-row__main list-row__main--interactive[^"]*" data-edit-task="3">([\s\S]*?)<\/button>/);
  assert.ok(haupt, 'die Hauptspalte ist ein Knopf mit dem Bearbeiten-Ziel der Zeile');
  assert.match(haupt[1], /Fenster putzen/, 'er traegt den Namen');
  assert.match(haupt[1], /housekeeping\.dueToday/, 'und die Metazeile samt Dringlichkeit');
  assert.doesNotMatch(haupt[1], /<(?:h\d|p|div)\b/, 'in einem Knopf steht nur Phrasing-Inhalt');
  assert.equal(schreiben.html.match(/data-edit-task="3"/g).length, 1, 'ein Bearbeiten-Ziel je Zeile, nicht zwei mit derselben Wirkung');
  assert.doesNotMatch(schreiben.html, /row-action|list-row__actions|data-delete-task/, 'keine Zeilenaktion: Loeschen steht im Dialog und auf dem Wisch');
  assert.match(schreiben.html, /<div class="swipe-row" data-swipe-id="3">[\s\S]*?swipe-reveal--done swipe-reveal--leading[\s\S]*?swipe-reveal--delete swipe-reveal--trailing/,
    'die Wischflaechen: erledigen am Zeilenanfang, loeschen am Zeilenende');
  assert.match(schreiben.html, /class="housekeeping-task__check check-ring"/, 'der Kreis ist der geteilte Abhakkreis');
  assert.ok(schreiben.gefragt.includes('[data-edit-task]'), 'die Zeile ist verdrahtet');
  assert.ok(schreiben.gefragt.includes('.swipe-row'), 'und der Wisch auch');

  const lesen = hkContainer();
  withAccess({ housekeeping: 'read' }, () => hk.renderTasks(lesen));
  assert.doesNotMatch(lesen.html, /list-row__main--interactive|data-edit-task/, 'lesend kein Bearbeiten-Versprechen');
  assert.match(lesen.html, /class="swipe-row swipe-row--static"/, 'lesend ohne Wisch-Chevron');
  assert.doesNotMatch(lesen.html, /swipe-reveal/, 'und ohne Wischflaechen');
  assert.ok(!lesen.gefragt.includes('.swipe-row'), 'die Geste ist lesend nicht verdrahtet');
  assert.match(lesen.html, /<h2 class="list-row__name">Fenster putzen<\/h2>/, 'die Zeile bleibt Auskunft mit Ueberschrift');
});

// Review PR #1673: wohin der Fokus nach dem Loeschen geht. Die Modal-Schicht
// sucht denselben Knopf wieder und kennt keinen Nachbarn - nach dem Loeschen
// blieb ihr nur die Seitenwurzel.
test('nach dem Loeschen aus dem Dialog bekommt die nachgerueckte Zeile den Fokus', () => {
  const echtesDocument = globalThis.document;
  const knopf = (id) => ({ dataset: { editTask: String(id) }, focus() { doc.activeElement = this; } });
  const liste = (ids) => { const k = ids.map(knopf); return { k, querySelectorAll: (sel) => (sel === '[data-edit-task]' ? k : []) }; };
  const body = { tagName: 'BODY' };
  const doc = { body, activeElement: body };
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ (doc));
  try {
    // Die mittlere von drei Zeilen (Index 1) ist weg: die dritte rueckt nach.
    let content = liste([1, 3]);
    hk.focusTaskRowAfterDelete(content, 2, 1);
    assert.equal(doc.activeElement, content.k[1], 'die Zeile an der alten Stelle');

    // Es war die letzte: die neue letzte.
    doc.activeElement = body;
    content = liste([1, 2]);
    hk.focusTaskRowAfterDelete(content, 3, 2);
    assert.equal(doc.activeElement, content.k[1]);

    // Die Seitenwurzel (Rueckfall der Modal-Schicht) gilt als frei.
    doc.activeElement = /** @type {Element} */ (/** @type {unknown} */ ({ id: 'main-content' }));
    hk.focusTaskRowAfterDelete(content, 3, 0);
    assert.equal(doc.activeElement, content.k[0]);

    // Der Dialog schliesst noch (Ausgangsanimation), das Neuzeichnen war
    // schneller: der Fokus in ihm ist keine Wahl des Nutzers.
    doc.activeElement = /** @type {Element} */ (/** @type {unknown} */ ({ id: '', closest: (sel) => (sel === '.modal-overlay--closing' ? {} : null) }));
    hk.focusTaskRowAfterDelete(content, 3, 1);
    assert.equal(doc.activeElement, content.k[1]);

    // "Rueckgaengig" hat die Zeile zurueckgeholt: sie selbst.
    doc.activeElement = body;
    content = liste([1, 2, 3]);
    hk.focusTaskRowAfterDelete(content, 2, 1);
    assert.equal(doc.activeElement, content.k[1]);
    hk.focusTaskRowAfterDelete(content, 3, 0);
    assert.equal(doc.activeElement, content.k[1], 'ein gewaehlter Fokus bleibt, wo er ist');
  } finally {
    globalThis.document = echtesDocument;
  }
});

// Review PR #1673: `deleteTask()` klappt die Zeile aus und zeichnet die Liste
// ERST DANACH neu. Der Bearbeiten-Dialog rief `refocusAfterRender()` im selben
// Atemzug wie das Loeschen - die alte Zeile stand noch, der Fokus galt als
// heil, und das Neuzeichnen liess ihn fallen. `afterRepaint` laeuft nach dem
// Neuzeichnen und sieht die Liste ohne die Zeile.
test('deleteTask ruft afterRepaint erst nach dem Neuzeichnen der Liste', async () => {
  const { mock } = await import('node:test');
  const vorher = globalThis.__apiStub;
  mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.__apiStub = { delete: async () => ({}) };
  try {
    const task = { id: 901, name: 'ZZ Fenster', area: 'Bad', frequency_days: 7, urgency_status: 'today', last_completed: '2026-07-01' };
    hkState({ tab: 'tasks', tasks: [task, { ...task, id: 902, name: 'ZZ Boden' }] });
    const content = hkContainer();
    const seen = [];
    withAccess({ housekeeping: 'write' }, () => {
      hk.renderTasks(content);
      assert.match(content.html, /ZZ Fenster/);
      hk.deleteTask(task, content, () => seen.push(content.html));
    });
    assert.equal(seen.length, 0, 'im selben Atemzug steht die alte Liste noch - kein Rueckruf');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(seen.length, 1, 'nach dem Ausklappen und Neuzeichnen genau einmal');
    assert.doesNotMatch(seen[0], /ZZ Fenster/, 'der Rueckruf sieht die Liste OHNE die Zeile');
    assert.match(seen[0], /ZZ Boden/);
    // Das Undo-Fenster laeuft ab: der Server loescht, die Liste bleibt.
    mock.timers.runAll();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(seen.length, 1);
  } finally {
    mock.timers.reset();
    if (vorher === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = vorher;
    hkState({});
  }
});

test('Aufgaben-Tab mit `housekeeping: read`: kein Anlegen, kein Abhaken, keine Zeilenaktion - die Dringlichkeit bleibt', () => {
  hkState({
    templates: [{ key: 'kitchen', name: 'Kueche', area: 'Kueche', frequency_days: 7 }],
    tasks: [{ id: 3, name: 'Fenster putzen', area: 'Wohnzimmer', frequency_days: 14, urgency_status: 'overdue', last_completed: '2026-07-01' }],
  });
  const lesen = hkContainer();
  withAccess({ housekeeping: 'read' }, () => hk.renderTasks(lesen));
  for (const weg of ['data-template-index', 'housekeeping-task-form', 'data-complete-task', 'data-undo-task', 'data-edit-task', 'data-delete-task']) {
    assert.doesNotMatch(lesen.html, new RegExp(weg), `${weg} gehoert zu einem Schreibweg`);
  }
  assert.doesNotMatch(lesen.html, /<button/, 'auf diesem Tab schreibt jeder Knopf');
  assert.match(lesen.html, /Fenster putzen/, 'der Renderer lief - die Aufgabe steht da');
  assert.match(lesen.html, /housekeeping\.overdue/, 'und ihre Dringlichkeit, als Wort');
  assert.match(lesen.html, /housekeeping-task--overdue housekeeping-task--readonly/, 'und als Zustandsklasse (seit R10 faerbt sie nur das Wort), ohne die Spalte des Kreises');
  assert.deepEqual(lesen.gefragt, [], 'keine Verdrahtung - jede auf diesem Tab schreibt');

  const schreiben = hkContainer();
  withAccess({ housekeeping: 'write' }, () => hk.renderTasks(schreiben));
  for (const da of ['data-complete-task="3"', 'data-edit-task="3"', 'data-swipe-id="3"']) {
    assert.ok(schreiben.html.includes(da), `mit Schreibrecht steht ${da} da`);
  }
  // Die Liste ZUERST (Critique 2026-09-26): Vorlagen und Formular sitzen im
  // Anlegedialog hinter dem FAB, nicht mehr vor der Liste. Das Zuruecknehmen
  // ist der Toast nach dem Erledigen, kein Zeilenknopf mehr.
  for (const weg of ['data-template-index', 'housekeeping-task-form', 'data-undo-task']) {
    assert.doesNotMatch(schreiben.html, new RegExp(weg), `${weg} steht nicht mehr im Tab`);
  }
  assert.doesNotMatch(schreiben.html, /housekeeping-task--readonly/);
  assert.ok(schreiben.gefragt.includes('[data-complete-task]'));

  // Der Anlegedialog: bei `read` geht er gar nicht auf, mit Schreibrecht traegt
  // er die Vorlagen und das Formular.
  assert.deepEqual(mitModal(() => withAccess({ housekeeping: 'read' }, () => hk.openTaskCreateModal(schreiben))), [],
    'bei read oeffnet kein Anlegedialog');
  const [dialog] = mitModal(() => withAccess({ housekeeping: 'write' }, () => hk.openTaskCreateModal(schreiben)));
  assert.ok(dialog, 'mit Schreibrecht oeffnet er');
  for (const da of ['data-template-index="0"', 'id="housekeeping-task-form"']) {
    assert.ok(dialog.content.includes(da), `der Dialog traegt ${da}`);
  }
});

test('Anlegedialog: eine Vorlage, die schon als Aufgabe dasteht, schlaegt nichts mehr vor', () => {
  hkState({
    templates: [
      { key: 'a', name: 'Fenster putzen', area: 'Wohnzimmer', frequency_days: 14 },
      { key: 'b', name: 'Bad putzen', area: 'Bad', frequency_days: 7 },
    ],
    tasks: [{ id: 3, name: 'fenster putzen ', area: 'Wohnzimmer', frequency_days: 14, urgency_status: 'ok' }],
  });
  const [dialog] = mitModal(() => withAccess({ housekeeping: 'write' }, () => hk.openTaskCreateModal(hkContainer())));
  assert.doesNotMatch(dialog.content, /data-template-index="0"/, 'Fenster putzen steht schon in der Liste');
  assert.match(dialog.content, /data-template-index="1"/, 'der Index bleibt der der Vorlagenliste');
  hkState({ templates: [{ key: 'a', name: 'Fenster putzen', area: 'Wohnzimmer', frequency_days: 14 }],
    tasks: [{ id: 3, name: 'Fenster putzen', area: 'Wohnzimmer', frequency_days: 14, urgency_status: 'ok' }] });
  const [leer] = mitModal(() => withAccess({ housekeeping: 'write' }, () => hk.openTaskCreateModal(hkContainer())));
  assert.doesNotMatch(leer.content, /housekeeping-templates-title/, 'ohne Vorschlag faellt der Abschnitt weg');
  assert.match(leer.content, /id="housekeeping-task-form"/, 'das Formular bleibt');
});

test('Erledigen: der Toast nimmt es zurueck - auf den VORHERIGEN Zeitpunkt, nicht auf leer', async () => {
  const toasts = [];
  hkState({ tab: 'dashboard' });
  const anfragen = await mitHkApi(async () => {
    globalThis.window.yuvomi.showToast = (...args) => toasts.push(args);
    await withAccess({ housekeeping: 'write' }, () => hk.completeTask({ id: 3, last_completed: '2026-09-07T07:00:00Z' }, hkContainer()));
    // Seit R24 nennt die Quittung die Arbeit (housekeeping.taskDoneNamed) und steht vor der Antwort.
    const undo = toasts.find((args) => String(args[0]).startsWith('housekeeping.taskDoneNamed'))?.[3];
    assert.equal(typeof undo, 'function', 'der Erledigt-Toast traegt einen Rueckweg');
    await withAccess({ housekeeping: 'write' }, () => undo());
  });
  assert.ok(anfragen.includes('POST /housekeeping/decay-tasks/3/complete'));
  assert.ok(anfragen.includes('PATCH /housekeeping/decay-tasks/3'));
  // Der Stub reicht den Body als `body` zurueck - hier die Probe darauf.
  let body = null;
  await mitHkApi(async () => {
    globalThis.__apiStub.patch = async (_url, b) => { body = b; return { data: null }; };
    globalThis.window.yuvomi.showToast = (...args) => toasts.push(args);
    await withAccess({ housekeeping: 'write' }, () => hk.completeTask({ id: 3, last_completed: '2026-09-07T07:00:00Z' }, hkContainer()));
    await withAccess({ housekeeping: 'write' }, () => toasts.at(-1)[3]?.());
  });
  assert.deepEqual(body, { last_completed: '2026-09-07T07:00:00Z' });
});

// -------------------------------------------------------------------------
// Berichte und Einsatzbericht
// -------------------------------------------------------------------------

test('Berichte-Tab mit `housekeeping: read`: kein Bezahlen, Monat und Bericht bleiben', () => {
  hkState({ tab: 'reports', visitReport: { month: '2026-08', visits: [hkBesuch()], totals: { pending: 40 } }, reports: [hkBesuch()] });
  const lesen = hkContainer();
  // Der Monat steht im Kopf der Seite (Critique 2026-09-26), nicht im Inhalt.
  const kopf = hkContainer();
  lesen.closest = (sel) => (sel === '.housekeeping-page' ? { querySelector: (s) => (s === '#housekeeping-period' ? kopf : null) } : null);
  withAccess({ housekeeping: 'read' }, () => hk.renderReports(lesen));
  assert.doesNotMatch(lesen.html, /data-pay-visit/, 'auch nicht mit veraltetem `can_mark_paid: true`');
  assert.match(lesen.html, /data-open-visit="12"/, 'der Bericht bleibt - der Zeilenkoerper oeffnet ihn');
  assert.match(kopf.html, /id="housekeeping-report-prev"/, 'die Monatswahl bleibt');
  assert.ok(!lesen.gefragt.includes('[data-pay-visit]'), 'das Bezahlen wird nicht verdrahtet');
  assert.ok(lesen.gefragt.includes('[data-open-visit]'));

  const schreiben = hkContainer();
  withAccess({ housekeeping: 'write' }, () => hk.renderReports(schreiben));
  assert.match(schreiben.html, /data-pay-visit="12"/);
  assert.ok(schreiben.gefragt.includes('[data-pay-visit]'));
});

test('Einsatzbericht mit `housekeeping: read`: weder Bezahlen noch Zuruecknehmen', () => {
  const offen = hkBesuch();
  const bezahlt = hkBesuch({ paid_at: '2026-08-07T10:00:00Z', can_mark_paid: false, can_mark_unpaid: true });
  for (const [besuch, knopf] of [[offen, 'visit-report-pay'], [bezahlt, 'visit-report-unpay']]) {
    const lesen = mitModal(() => withAccess({ housekeeping: 'read' }, () => hk.openVisitReportModal(besuch)));
    assert.equal(lesen.length, 1, 'der Bericht geht auf - er liest nur');
    assert.doesNotMatch(lesen[0].content, new RegExp(knopf));
    assert.doesNotMatch(lesen[0].content, /modal-panel__footer/, 'ohne Aktion keine Fusszeile');
    assert.match(lesen[0].content, /housekeeping\.totalPayment/, 'der Bericht selbst steht vollstaendig da');
    const schreiben = mitModal(() => withAccess({ housekeeping: 'write' }, () => hk.openVisitReportModal(besuch)));
    assert.match(schreiben[0].content, new RegExp(`id="${knopf}"`));
  }
});

// -------------------------------------------------------------------------
// Personal
// -------------------------------------------------------------------------

test('Personal-Tab mit `housekeeping: read`: kein Bearbeiten, die Auswahl und das Protokoll bleiben', () => {
  hkState({
    tab: 'staff',
    workers: [{ id: 7, display_name: 'Ana', phone: '0151 000' }],
    selectedStaffId: '7',
    staffVisits: [hkBesuch(), hkBesuch({ id: 13, paid_at: '2026-08-07T10:00:00Z', can_mark_paid: false })],
  });
  const lesen = hkContainer();
  withAccess({ housekeeping: 'read' }, () => hk.renderStaff(lesen));
  assert.doesNotMatch(lesen.html, /data-edit-worker/);
  assert.match(lesen.html, /data-open-worker="7"/, 'statt Bearbeiten der Weg ins Profil (Leseansicht)');
  for (const weg of ['data-pay-visit', 'data-edit-visit', 'data-delete-visit']) {
    assert.doesNotMatch(lesen.html, new RegExp(weg), `${weg}: auch nicht mit veralteten Feldern`);
  }
  assert.match(lesen.html, /class="housekeeping-staff-row__select"/, 'die Person bleibt waehlbar');
  assert.match(lesen.html, /data-open-visit="12"/, 'jeder Besuch fuehrt zu seinem Bericht');
  assert.match(lesen.html, /data-open-visit="13"/);
  assert.match(lesen.html, /id="housekeeping-staff-month"/, 'der Monatsfilter bleibt');
  assert.match(lesen.html, /housekeeping\.paymentPending/, 'der Zahlstatus steht in der Metazeile');
  assert.doesNotMatch(lesen.html, /housekeeping\.settledAdminOnly/);
  for (const nie of ['[data-edit-worker]', '[data-edit-visit]', '[data-pay-visit]', '[data-delete-visit]']) {
    assert.ok(!lesen.gefragt.includes(nie), `${nie} wird nicht verdrahtet`);
  }
  for (const lesend of ['[data-select-worker]', '#housekeeping-staff-month', '[data-open-visit]', '[data-open-worker]']) {
    assert.ok(lesen.gefragt.includes(lesend), `${lesend} liest und bleibt verdrahtet`);
  }

  const schreiben = hkContainer();
  withAccess({ housekeeping: 'write' }, () => hk.renderStaff(schreiben));
  assert.match(schreiben.html, /data-edit-worker="7"/);
  assert.doesNotMatch(schreiben.html, /data-open-worker/, 'mit Schreibrecht zeigt der Bearbeiten-Dialog alles');
  assert.match(schreiben.html, /data-pay-visit="12"/);
  assert.match(schreiben.html, /data-edit-visit="12"/);
  assert.match(schreiben.html, /data-delete-visit="12"/);
  for (const da of ['[data-edit-worker]', '[data-edit-visit]', '[data-pay-visit]', '[data-delete-visit]']) {
    assert.ok(schreiben.gefragt.includes(da), `mit Schreibrecht wird ${da} verdrahtet`);
  }
});

// R24 (G2-Haushaltshilfe-P2-2): Bezahlen ist die sichtbare Handlung der
// Zeile (visitRowHtml), nicht mehr ein Menueeintrag - dieselbe Regel: nur wo
// der Server es zugesteht, nie gesperrt, bei `read` gar nicht.
test('Bezahlen in der Besuchszeile: nur wo der Server es zugesteht, nie gesperrt', () => {
  const offen = hkBesuch();
  const bezahlt = hkBesuch({ paid_at: '2026-08-07T10:00:00Z', can_mark_paid: false });
  const zeile = (v) => markupOf(hk.visitRow(v, { dateText: 'x' }));
  withAccess({ housekeeping: 'read' }, () => {
    assert.equal(hk.visitMenuHtml(offen, 'x'), '');
    assert.doesNotMatch(zeile(offen), /data-pay-visit/);
    assert.equal(hk.visitMenuHtml(bezahlt, 'x'), '', 'der Zahlstatus steht in der Metazeile, nicht an einem Knopf');
  });
  withAccess({ housekeeping: 'write' }, () => {
    assert.match(zeile(offen), /class="btn btn--secondary btn--sm housekeeping-visit-pay" data-pay-visit="12"/, 'mit Schreibrecht da');
    assert.doesNotMatch(zeile(offen), /housekeeping-visit-pay"[^>]*disabled/, 'und offen');
    assert.doesNotMatch(hk.visitMenuHtml(offen, 'x'), /data-pay-visit/, 'nicht zweimal');
    // Der Server bietet das Bezahlen nicht an: der Knopf fehlt.
    assert.doesNotMatch(zeile(hkBesuch({ can_mark_paid: false })), /data-pay-visit/);
    // Seit D6 auch am bezahlten Besuch kein gesperrter Knopf mehr: ein Eintrag
    // "Als bezahlt markieren" an einem bezahlten Besuch versprache nichts.
    assert.doesNotMatch(hk.visitMenuHtml(hkBesuch({ paid_at: '2026-08-07T10:00:00Z' }), 'x'), /data-pay-visit/);
  });
});

// -------------------------------------------------------------------------
// Die Einstiege: ein Aufruf ohne Knopf findet denselben Riegel
// -------------------------------------------------------------------------

test('jeder Dialog-Einstieg fragt selbst: bei `read` kein Editor, ein bestehender Datensatz geht als Leseansicht auf', () => {
  hkState({ workers: [{ id: 7, display_name: 'Ana' }] });
  // Das Muster aus P1 (`openNoteModal()`): der Riegel steht im Einstieg, der
  // Anlegeweg fuehrt nirgends hin, ein bestehender Datensatz in die Leseansicht.
  const faelle = [
    // Die Hausaufgabe hat keine: ihr Bearbeiten-Dialog zeigt Name, Bereich und
    // Rhythmus, und alle drei stehen in der Zeile selbst (taskRowHtml).
    ['openTaskEditModal', () => hk.openTaskEditModal({ id: 3, name: 'A', area: 'B', frequency_days: 7 }, hkContainer()), null],
    ['openVisitEditModal', () => hk.openVisitEditModal(hkBesuch(), hkContainer()), 'housekeeping.visitReportDetails'],
    ['openStaffModal (anlegen)', () => hk.openStaffModal(null, hkContainer()), null],
    ['openStaffModal (bestehend)', () => hk.openStaffModal({ id: 7, display_name: 'Ana', payment_schedule: 'monthly' }, hkContainer()), 'housekeeping.profileTitle'],
  ];
  for (const [name, aufruf, leseansicht] of faelle) {
    const lesen = mitModal(() => withAccess({ housekeeping: 'read' }, aufruf));
    if (leseansicht) {
      assert.equal(lesen.length, 1, `${name}: der Datensatz geht auf - Lesen ist erlaubt`);
      assert.equal(lesen[0].title, leseansicht, `${name}: als Leseansicht`);
      assert.doesNotMatch(lesen[0].content, /<form|<input|<select|<textarea|type="submit"/, `${name}: ohne ein einziges Eingabefeld`);
    } else {
      assert.equal(lesen.length, 0, `${name}() oeffnet bei read nichts`);
    }
    const schreiben = mitModal(() => withAccess({ housekeeping: 'write' }, aufruf));
    assert.equal(schreiben.length, 1, `${name}() oeffnet mit Schreibrecht - sonst maesse die Zeile oben nichts`);
    assert.match(schreiben[0].content, /<form/, `${name}: mit Schreibrecht der Editor`);
  }
});

// -------------------------------------------------------------------------
// Profile: Schreibrecht am Modul reicht nicht, der Server verlangt einen Admin
// (`assertAdmin` an POST /worker; `can_manage` an GET /workers). Gefunden bei
// #1976: ein Mitglied mit Schreibrecht sah "Profil anlegen" und den Stift, und
// jeder Weg endete am 403.
// -------------------------------------------------------------------------

test('Profil ohne `can_manage`: Schreibrecht am Modul, aber kein Anlegen und kein Bearbeiten', () => {
  hkState({ workers: [], canManageWorkers: false });
  const leer = withAccess({ housekeeping: 'write' }, () => markupOf(hk.renderWorkerSummary()));
  assert.doesNotMatch(leer, /housekeeping-create-profile/, 'kein „Profil anlegen", das am 403 endet');
  assert.match(leer, /housekeeping\.noWorkerHintAdminOnly/, 'die Auskunft sagt, wer es anlegt');
  assert.doesNotMatch(leer, /housekeeping\.noWorkerHint</, 'statt zu etwas aufzufordern');
  hkState({ workers: [], canManageWorkers: true });
  const admin = withAccess({ housekeeping: 'write' }, () => markupOf(hk.renderWorkerSummary()));
  assert.match(admin, /id="housekeeping-create-profile"/, 'mit `can_manage` bleibt die Aktion - sonst maesse die Zeile oben nichts');
  assert.match(admin, /housekeeping\.noWorkerHint</);

  hkState({ tab: 'staff', workers: [{ id: 7, display_name: 'Ana' }], canManageWorkers: false });
  const personal = hkContainer();
  withAccess({ housekeeping: 'write' }, () => hk.renderStaff(personal));
  assert.doesNotMatch(personal.html, /data-edit-worker/, 'kein Stift an der Person');
  assert.match(personal.html, /data-open-worker="7"/, 'statt dessen der Weg ins Profil, wie bei `read`');

  const faelle = [
    ['anlegen', () => hk.openStaffModal(null, hkContainer()), null],
    ['bestehend', () => hk.openStaffModal({ id: 7, display_name: 'Ana', payment_schedule: 'monthly' }, hkContainer()), 'housekeeping.profileTitle'],
  ];
  for (const [name, aufruf, leseansicht] of faelle) {
    const mitglied = mitModal(() => withAccess({ housekeeping: 'write' }, aufruf));
    if (leseansicht) {
      assert.equal(mitglied.length, 1, `openStaffModal (${name}): das Profil geht als Leseansicht auf`);
      assert.equal(mitglied[0].title, leseansicht);
      assert.doesNotMatch(mitglied[0].content, /<form|<input|type="submit"/, `openStaffModal (${name}): ohne Eingabefeld`);
    } else {
      assert.equal(mitglied.length, 0, `openStaffModal (${name}) oeffnet ohne can_manage nichts`);
    }
  }
  // Der Seitenzustand ist geteilt: nachfolgende Faelle ohne eigenes hkState()
  // erwarten den Admin-Grundzustand.
  hkState({});
});

test('Profil: `can_manage` kommt aus der Antwort von GET /workers, fehlt es, gilt Nein', async () => {
  const vorher = globalThis.__apiStub;
  try {
    for (const [antwort, erwartet] of [[true, true], [false, false], [undefined, false]]) {
      const s = hkState({ canManageWorkers: !erwartet });
      globalThis.__apiStub = {
        get: async (url) => {
          if (url.startsWith('/housekeeping/workers')) return { data: [], ...(antwort === undefined ? {} : { can_manage: antwort }) };
          if (url.startsWith('/housekeeping/visits')) return { data: { visits: [], totals: {} } };
          return { data: url === '/preferences' ? {} : [] };
        },
      };
      await hk.loadData();
      assert.equal(s.canManageWorkers, erwartet, `can_manage ${antwort} -> ${erwartet}`);
    }
  } finally {
    globalThis.__apiStub = vorher;
    hkState({});
  }
});

// -------------------------------------------------------------------------
// Leseansichten: alles, was der Editor zeigt (#1265, Regel vom 21.09.)
//
// Gemessen am WERT, nicht an der Beschriftung: jeder Wert, den der Editor mit
// Schreibrecht zeigt, muss bei `read` in der Leseansicht stehen - je als Paar
// aus der Form im Editor (ein Betrag steht dort roh im Eingabefeld) und der
// Form in der Leseansicht (formatiert). Die Zusicherung am Editor sorgt dafuer,
// dass die Liste nicht an Werten misst, die gar keiner zeigt.
// -------------------------------------------------------------------------

test('Profil bei `housekeeping: read`: die Leseansicht zeigt jeden Wert des Bearbeiten-Dialogs', () => {
  const ana = {
    id: 7, display_name: 'Ana Lopez', username: 'ana.l', phone: '0151 2345', email: 'ana@example.org',
    birth_date: '1990-04-12', rate_type: 'hourly', daily_rate: 0, hourly_rate: 14.5,
    payment_schedule: 'twice_monthly', calendar_color: '#12AB34', avatar_color: '#FF8800',
    notes: 'Schluessel beim Nachbarn\nDienstags frueher',
  };
  const werte = [
    ['Ana Lopez', 'Ana Lopez'], ['ana.l', 'ana.l'], ['0151 2345', '0151 2345'],
    ['ana@example.org', 'ana@example.org'], ['1990-04-12', '1990-04-12'],
    ['housekeeping.rateHourly', 'housekeeping.rateHourly'], ['value="14,50"', '14,50'],
    ['housekeeping.scheduleTwiceMonthly', 'housekeeping.scheduleTwiceMonthly'],
    ['#12AB34', '#12AB34'], ['#FF8800', '#FF8800'], ['Schluessel beim Nachbarn', 'Schluessel beim Nachbarn'],
  ];

  const [editor] = mitModal(() => withAccess({ housekeeping: 'write' }, () => hk.openStaffModal(ana, hkContainer())));
  for (const [imEditor] of werte) assert.ok(editor.content.includes(imEditor), `der Editor zeigt ${imEditor} - sonst misst die Liste nichts`);

  const [lesen] = mitModal(() => withAccess({ housekeeping: 'read' }, () => hk.openStaffModal(ana, hkContainer())));
  for (const [, inLeseansicht] of werte) assert.ok(lesen.content.includes(inLeseansicht), `die Leseansicht zeigt ${inLeseansicht}`);
  // lit-html setzt das gebundene `style` nach den festen Attributen: die Reihenfolge ist offen.
  assert.match(lesen.content, /<span class="housekeeping-swatch" (?=[^>]*style="--swatch:#12AB34")(?=[^>]*aria-hidden="true")[^>]*><\/span>#12AB34/,
    'die Farbe als Feld UND als Wert - nicht allein an der Farbe');
  assert.doesNotMatch(lesen.content, /housekeeping\.dailyRate/, 'wie im Editor nur der Satz der gewaehlten Abrechnungsart');

  // Die Antwort folgt dem Datensatz: was nicht gesetzt ist, bekommt keine Zeile.
  const [knapp] = mitModal(() => withAccess({ housekeeping: 'read' }, () => (
    hk.openStaffReadModal({ id: 8, display_name: 'Bea', rate_type: 'daily', daily_rate: 60, payment_schedule: 'monthly' })
  )));
  for (const leer of ['workerUsername', 'workerPhone', 'workerEmail', 'workerBirthDate', 'workerNotes', 'hourlyRate']) {
    assert.doesNotMatch(knapp.content, new RegExp(`housekeeping\\.${leer}`), `${leer} ist nicht gesetzt und hat keine Zeile`);
  }
  assert.match(knapp.content, /housekeeping\.dailyRate/);
  assert.match(knapp.content, /60,00/);
});

test('Besuch bei `housekeeping: read`: der Einsatzbericht zeigt jeden Wert des Einsatz-Dialogs, auch Minuten und Beleg', () => {
  hkState({ workers: [{ id: 7, display_name: 'Ana' }] });
  const stunden = hkBesuch({
    rate_type: 'hourly', minutes_worked: 135, daily_rate: 31.5, extras: 4,
    receipt_document_id: 44, receipt_document_name: 'Beleg - Ana - 06.08.',
  });
  const werte = [
    ['2026-08-06', '2026-08-06'], ['value="135"', '135'], ['31,50', '31,50'],
    ['value="4,00"', '4,00'], ['Beleg - Ana - 06.08.', 'Beleg - Ana - 06.08.'],
  ];

  const [editor] = mitModal(() => withAccess({ housekeeping: 'write' }, () => hk.openVisitEditModal(stunden, hkContainer())));
  for (const [imEditor] of werte) assert.ok(editor.content.includes(imEditor), `der Editor zeigt ${imEditor} - sonst misst die Liste nichts`);

  const [lesen] = mitModal(() => withAccess({ housekeeping: 'read' }, () => hk.openVisitEditModal(stunden, hkContainer())));
  for (const [, inLeseansicht] of werte) assert.ok(lesen.content.includes(inLeseansicht), `der Einsatzbericht zeigt ${inLeseansicht}`);
  assert.match(lesen.content, /<dt>housekeeping\.minutesWorked<\/dt><dd>135<\/dd>/);
  assert.match(lesen.content, /<dt>housekeeping\.computedAmount<\/dt>/, 'nach Stunden wie im Dialog: der berechnete Betrag');
  assert.match(lesen.content, /<dt>housekeeping\.receiptLabel<\/dt><dd>Beleg - Ana - 06\.08\.<\/dd>/);

  // Der Beleg folgt dem Dokumentenrecht, im Bericht wie im Dialog.
  const [ohneDokumente] = mitModal(() => withAccess({ housekeeping: 'read', documents: 'none' }, () => hk.openVisitReportModal(stunden)));
  assert.doesNotMatch(ohneDokumente.content, /receiptLabel/, 'bei `documents: none` antwortet schon das Lesen mit 403');
  const [nurLesen] = mitModal(() => withAccess({ housekeeping: 'read', documents: 'read' }, () => hk.openVisitReportModal(stunden)));
  assert.match(nurLesen.content, /receiptLabel/, 'Lesen genuegt');

  // Ein Besuch nach Tagessatz behaelt seine Zeile, und ohne Beleg gibt es keine.
  const [tag] = mitModal(() => withAccess({ housekeeping: 'read' }, () => hk.openVisitReportModal(hkBesuch())));
  assert.match(tag.content, /<dt>housekeeping\.dailyRate<\/dt>/);
  assert.doesNotMatch(tag.content, /minutesWorked|receiptLabel/);
});

test('Check-in, Anlegen und Bezahlen schreiben bei `read` nichts - auch ohne Knopf aufgerufen', async () => {
  hkState({ workers: [{ id: 7, display_name: 'Ana', daily_rate: 50, current_session: null }] });
  const faelle = [
    ['toggleSession', () => hk.toggleSession(hkContainer(), 7), 'POST /housekeeping/work-sessions/check-in'],
    ['createTask', () => hk.createTask({ name: 'A', area: 'B', frequency_days: 7 }, hkContainer()), 'POST /housekeeping/decay-tasks'],
    ['payVisit', () => hk.payVisit(hkBesuch(), async () => {}), 'POST /housekeeping/visits/12/pay'],
    ['unpayVisit', () => hk.unpayVisit(hkBesuch({ paid_at: '2026-08-07T10:00:00Z' }), async () => {}), 'POST /housekeeping/visits/12/unpay'],
  ];
  for (const [name, aufruf, anfrage] of faelle) {
    const lesen = await mitHkApi(() => withAccess({ housekeeping: 'read' }, aufruf));
    assert.deepEqual(lesen.filter((a) => !a.startsWith('GET ')), [], `${name}() schreibt bei read nichts`);
    const schreiben = await mitHkApi(() => withAccess({ housekeeping: 'write' }, aufruf));
    assert.ok(schreiben.includes(anfrage), `${name}() schreibt mit Schreibrecht (${anfrage}) - gefunden: ${schreiben.join(', ')}`);
  }
});

test('ein Dialog, der vor dem Rechtewechsel aufging, schreibt beim Absenden nicht mehr', async () => {
  hkState({ workers: [{ id: 7, display_name: 'Ana' }] });
  const [dialog] = mitModal(() => withAccess({ housekeeping: 'write' }, () => hk.openVisitEditModal(hkBesuch(), hkContainer())));
  const absenden = besuchAbsenden(dialog, { mitDatei: false });
  const lesen = await mitHkApi(() => withAccess({ housekeeping: 'read' }, absenden));
  assert.deepEqual(lesen, [], 'kein PUT, das am 403 endete');
  const schreiben = await mitHkApi(() => withAccess({ housekeeping: 'write' }, absenden));
  assert.ok(schreiben.includes('PUT /housekeeping/visits/12'), 'mit Schreibrecht speichert derselbe Dialog');
});

// -------------------------------------------------------------------------
// Der Beleg: ein Schreibweg in die DOKUMENTE (Kreuzabhaengigkeit)
// -------------------------------------------------------------------------

/**
 * Faehrt den echten Absende-Handler des Einsatz-Dialogs. Das Formular und das
 * Dateifeld sind Attrappen - das Feld traegt eine Datei, als haette jemand sie
 * vor dem Rechtewechsel gewaehlt, damit der Riegel im Absenden etwas zu tun hat.
 */
function besuchAbsenden(dialog, { mitDatei = true } = {}) {
  let handler = null;
  const datei = { name: 'beleg.pdf', size: 10 };
  const panel = {
    querySelector(sel) {
      if (sel === '#housekeeping-visit-form') return { addEventListener: (_typ, fn) => { handler = fn; } };
      if (sel === '#housekeeping-receipt-file') return { files: mitDatei ? [datei] : [] };
      return null;
    },
  };
  dialog.onSave(panel);
  assert.equal(typeof handler, 'function', 'der Dialog haengt seinen Absende-Handler an');
  return () => handler({
    preventDefault() {},
    currentTarget: { elements: { date: { value: '2026-08-06' }, daily_rate: { value: '40' }, extras: { value: '0' } } },
  });
}

/** `FileReader` gibt es in Node nicht; die Seite liest die Datei damit als Data-URL. */
async function mitFileReader(fn) {
  const vorher = globalThis.FileReader;
  globalThis.FileReader = /** @type {typeof FileReader} */ (/** @type {unknown} */ (class {
    readAsDataURL() { this.result = 'data:application/pdf;base64,AA=='; this.onload?.(); }
  }));
  try { return await fn(); } finally { globalThis.FileReader = vorher; }
}

test('Beleg-Feld: die Ablage haengt am Schreibrecht auf die DOKUMENTE, nicht auf die Haushaltshilfe', () => {
  const mitBeleg = hkBesuch({ receipt_document_id: 44, receipt_document_name: 'Beleg - Ana - 06.08.' });
  const ohneBeleg = hkBesuch();

  const schreiben = withAccess({ housekeeping: 'write', documents: 'write' }, () => markupOf(hk.receiptField(mitBeleg)));
  assert.match(schreiben, /id="housekeeping-receipt-file" type="file"/, 'mit Schreibrecht die Ablage');
  assert.match(schreiben, /Beleg - Ana - 06\.08\./);

  withAccess({ housekeeping: 'write', documents: 'read' }, () => {
    const gesetzt = markupOf(hk.receiptField(mitBeleg));
    assert.doesNotMatch(gesetzt, /type="file"|document-dropzone/, 'keine Ablage, deren Hochladen am 403 endet');
    assert.match(gesetzt, /<dt>housekeeping\.receiptLabel<\/dt><dd>Beleg - Ana - 06\.08\.<\/dd>/,
      'ein verknuepfter Beleg bleibt als Angabe stehen - gesetzt heisst sichtbar');
    assert.equal(markupOf(hk.receiptField(ohneBeleg)), '', 'ohne Beleg faellt die Stelle weg');
  });
  withAccess({ housekeeping: 'write', documents: 'none' }, () => {
    assert.equal(markupOf(hk.receiptField(mitBeleg)), '', 'ohne Zugriff auf Dokumente gar nichts - dort antwortet schon das Lesen mit 403');
  });
});

test('Beleg, den der Server nicht nennt: ein ruhiges Zeichen statt einer leeren Ablage (#1358)', () => {
  // So kommt ein Besuch an, dessen Beleg ein privates Dokument einer anderen
  // Person ist: `has_receipt` bleibt, Name und ID sind maskiert.
  const verdeckt = hkBesuch({ has_receipt: true, receipt_document_id: null, receipt_document_name: null });
  const zeichen = /<dt>housekeeping\.receiptLabel<\/dt><dd>documentAttach\.lockedPrivate<\/dd>/;
  for (const documents of ['write', 'read']) {
    withAccess({ housekeeping: 'write', documents }, () => {
      const feld = markupOf(hk.receiptField(verdeckt));
      assert.doesNotMatch(feld, /type="file"|document-dropzone/, `documents: ${documents} - keine Ablage, die den Beleg ersetzen wuerde`);
      assert.match(feld, zeichen, `documents: ${documents} - der Dialog sagt, dass es einen Beleg gibt`);
      assert.doesNotMatch(feld, /undefined|null/);
    });
    const [bericht] = mitModal(() => withAccess({ housekeeping: 'read', documents }, () => hk.openVisitReportModal(verdeckt)));
    assert.match(bericht.content, zeichen, `documents: ${documents} - der Bericht zeigt dasselbe wie der Dialog`);
  }
  withAccess({ housekeeping: 'write', documents: 'none' }, () => {
    assert.equal(markupOf(hk.receiptField(verdeckt)), '', 'bei `documents: none` bleibt die Stelle leer wie bisher');
  });

  // Verdeckt heisst: die ID ist maskiert - nicht "der Name fehlt". Ein Besuch
  // mit sichtbarer ID, aber ohne Namen (leerer Dokumentname, ein Serialisierer
  // ohne Namensfeld) gehoert dem Betrachter und behaelt seine Ablage.
  for (const ohneName of [
    hkBesuch({ has_receipt: true, receipt_document_id: 44, receipt_document_name: '' }),
    hkBesuch({ has_receipt: true, receipt_document_id: 44 }),
  ]) {
    withAccess({ housekeeping: 'write', documents: 'write' }, () => {
      const feld = markupOf(hk.receiptField(ohneName));
      assert.match(feld, /id="housekeeping-receipt-file" type="file"/, 'mit sichtbarer ID bleibt die Ablage');
      assert.doesNotMatch(feld, zeichen);
    });
  }
});

test('Beleg, den der Server nicht nennt: Speichern schickt null und laedt nichts hoch (#1358)', async () => {
  hkState({ workers: [{ id: 7, display_name: 'Ana' }] });
  const verdeckt = hkBesuch({ has_receipt: true, receipt_document_id: null, receipt_document_name: null });
  let gesendet = null;
  const anfragen = await mitFileReader(() => mitHkApi(async () => {
    const put = globalThis.__apiStub.put;
    globalThis.__apiStub.put = async (url, body) => { gesendet = body; return put(url, body); };
    await withAccess({ housekeeping: 'write', documents: 'write' }, () => {
      const [dialog] = mitModal(() => hk.openVisitEditModal(verdeckt, hkContainer()));
      return besuchAbsenden(dialog)();
    });
  }, { 'POST /documents': { data: { id: 99 } } }));
  assert.ok(!anfragen.includes('POST /documents'), 'keine Ablage, also kein Hochladen');
  assert.ok(anfragen.includes('PUT /housekeeping/visits/12'));
  assert.equal(gesendet.receipt_document_id, null, 'null heisst beim Server "behalten"');
});

test('Beleg beim Absenden: ohne Schreibrecht auf die Dokumente kein POST /documents, der Einsatz speichert trotzdem', async () => {
  hkState({ workers: [{ id: 7, display_name: 'Ana' }] });
  const besuch = hkBesuch({ receipt_document_id: 44, receipt_document_name: 'Beleg' });
  const antworten = { 'POST /documents': { data: { id: 99 } } };

  const nurLesen = await mitFileReader(async () => {
    let gesendet = null;
    const anfragen = await mitHkApi(async () => {
      const put = globalThis.__apiStub.put;
      globalThis.__apiStub.put = async (url, body) => { gesendet = body; return put(url, body); };
      await withAccess({ housekeeping: 'write', documents: 'read' }, () => {
        const [dialog] = mitModal(() => hk.openVisitEditModal(besuch, hkContainer()));
        return besuchAbsenden(dialog)();
      });
    }, antworten);
    return { anfragen, gesendet };
  });
  assert.ok(!nurLesen.anfragen.includes('POST /documents'), 'kein Hochladen, das am 403 endete');
  assert.ok(nurLesen.anfragen.includes('PUT /housekeeping/visits/12'), 'der Einsatz selbst wird gespeichert');
  assert.equal(nurLesen.gesendet.receipt_document_id, 44, 'mit der Verknuepfung, die er schon hatte');

  const schreiben = await mitFileReader(async () => {
    let gesendet = null;
    const anfragen = await mitHkApi(async () => {
      const put = globalThis.__apiStub.put;
      globalThis.__apiStub.put = async (url, body) => { gesendet = body; return put(url, body); };
      await withAccess({ housekeeping: 'write', documents: 'write' }, () => {
        const [dialog] = mitModal(() => hk.openVisitEditModal(besuch, hkContainer()));
        return besuchAbsenden(dialog)();
      });
    }, antworten);
    return { anfragen, gesendet };
  });
  assert.ok(schreiben.anfragen.includes('POST /documents'), 'mit Schreibrecht wird hochgeladen - sonst maesse die Zeile oben nichts');
  assert.equal(schreiben.gesendet.receipt_document_id, 99, 'und der neue Beleg verknuepft');
});

// -------------------------------------------------------------------------
// Der Riegel und die Positivliste
// -------------------------------------------------------------------------

test('READ_SAFE_CONTROLS ist eine Positivliste und enthaelt nur lesende Bedienelemente', async () => {
  const erlaubt = hk.READ_SAFE_CONTROLS.split(',').map((/** @type {string} */ s) => s.trim()).sort();
  assert.deepEqual(erlaubt, [
    '#housekeeping-report-current', '#housekeeping-report-next', '#housekeeping-report-prev',
    '#housekeeping-staff-month', '.housekeeping-staff-row__select', '.housekeeping-tab',
    '[data-open-visit]', '[data-open-worker]',
  ], 'Tab, Bericht, Profil, Personenwahl und Monat - alles andere dieser Seite schreibt');
  // Kein Eintrag darf veraltet sein: was hier steht, zeichnet einer der Reiter bei Leserecht.
  const offen = new Set(erlaubt);
  for (const tab of /** @type {const} */ (['dashboard', 'tasks', 'staff', 'reports'])) {
    await withHousekeeping({ tab, access: 'read' }, async ({ container, tap }) => {
      if (tab === 'staff') await tap('.housekeeping-staff-row__select');
      for (const sel of [...offen]) if (container.querySelector(sel)) offen.delete(sel);
    });
  }
  assert.deepEqual([...offen], [], 'steht in der Liste, wird aber nicht mehr gezeichnet');
  // Und die schreibenden Haken stehen ausdruecklich NICHT darin.
  for (const schreibend of ['data-worker-check', 'data-edit-visit', 'data-template-index', 'data-complete-task',
    'data-undo-task', 'data-edit-task', 'data-delete-task', 'data-pay-report', 'data-edit-worker',
    'data-pay-visit', 'data-delete-visit', 'housekeeping-create-profile', 'housekeeping-task-form', 'page-fab']) {
    assert.ok(!hk.READ_SAFE_CONTROLS.includes(schreibend), `${schreibend} schreibt und gehoert nicht in die Liste`);
  }
});

/** Ein Klick auf ein Bedienelement, das genau EINEN Selektor erfuellt. */
function hkKlick(selektor) {
  const bedienelement = selektor
    ? { matches: (liste) => liste.split(',').map((s) => s.trim()).includes(selektor) }
    : null;
  return {
    target: { closest: () => bedienelement },
    abgefangen: 0,
    preventDefault() { this.abgefangen += 1; },
    stopPropagation() { this.abgefangen += 1; },
  };
}

test('readOnlyLatch(): bei `read` faengt er jedes Bedienelement ausser den lesenden ab, mit Schreibrecht keines', () => {
  withAccess({ housekeeping: 'read' }, () => {
    for (const schreibend of ['[data-edit-worker]', '[data-complete-task]', '#housekeeping-task-form', '.page-fab']) {
      const e = hkKlick(schreibend);
      hk.readOnlyLatch(e);
      assert.equal(e.abgefangen, 2, `${schreibend} wird abgefangen (preventDefault + stopPropagation)`);
    }
    for (const lesend of ['[data-open-visit]', '[data-open-worker]', '.housekeeping-staff-row__select', '#housekeeping-staff-month', '.housekeeping-tab']) {
      const e = hkKlick(lesend);
      hk.readOnlyLatch(e);
      assert.equal(e.abgefangen, 0, `${lesend} liest und kommt durch`);
    }
    const flaeche = hkKlick(null);
    hk.readOnlyLatch(flaeche);
    assert.equal(flaeche.abgefangen, 0, 'ein Klick neben jedes Bedienelement (die Personenzeile) kommt durch');
  });
  withAccess({ housekeeping: 'write' }, () => {
    const e = hkKlick('[data-edit-worker]');
    hk.readOnlyLatch(e);
    assert.equal(e.abgefangen, 0, 'mit Schreibrecht faengt er nichts ab');
  });
});

test('der Riegel haengt an jeder neu gebauten Seite, in der Erfassungsphase, fuer Klick UND Absenden', () => {
  const haken = [];
  const seite = {
    appendChild() {},
    addEventListener: (typ, fn, capture) => { haken.push({ typ, fn, capture }); },
  };
  const container = {
    ownerDocument: litDocument,
    replaceChildren() {},
    insertAdjacentHTML() {},
    querySelector: (sel) => (sel === '.housekeeping-page' ? seite : null),
  };
  hkState({ tab: 'tasks' });
  hk.renderShell(container);
  for (const typ of ['click', 'submit']) {
    const h = haken.find((x) => x.typ === typ && x.fn === hk.readOnlyLatch);
    assert.ok(h, `readOnlyLatch haengt fuer ${typ}`);
    assert.equal(h.capture, true, `${typ}: Erfassungsphase - in der Blasenphase kaeme er nach dem Listener am Knopf`);
  }
});

// -------------------------------------------------------------------------
// Die Darstellung: Zeichen und Zeile ohne Kreis
// -------------------------------------------------------------------------

test('das Zeichen „gerade im Haus" traegt keinen Zeiger und keine Hover-Quittung, der Knopf schon', async () => {
  const css = appCss('housekeeping.css');
  const env = within(css, DESKTOP);
  const imHaus = workerRow({ current_session: { id: 31, worker_id: 7, check_in: '2026-09-02T08:00:00.000Z' } });
  await withHousekeeping({ access: 'read', workers: [imHaus] }, ({ container }) => {
    const zeichen = one(container, 'span.housekeeping-check-small--static');
    assert.equal(css.value(zeichen, 'cursor', { env }), 'default', 'ein Zeigefinger verspricht eine Handlung');
    const grund = unterZeiger(css, zeichen, 'background-color');
    assert.equal(grund.zeiger, grund.ruhend, 'keine Hover-Regel trifft das Zeichen');
    assert.equal(grund.ruhend, token('--color-surface-3'), 'Status statt Disabled-Grau (Audit F9)');
  });
  await withHousekeeping({ access: 'write' }, ({ container }) => {
    const knopf = one(container, 'button.housekeeping-check-small');
    assert.equal(css.value(knopf, 'cursor', { env }), 'pointer', 'der Knopf behaelt ihn');
    const grund = unterZeiger(css, knopf, 'background-color');
    assert.notEqual(grund.zeiger, grund.ruhend, 'der Knopf reagiert weiter');
  });
});

test('die Aufgabenzeile ohne Kreis reserviert keine Spalte fuer ihn', async () => {
  // Kreis | Text | Aktionen als Flex-Zeile: fehlt der Kreis (`read`), steht der Text an der Kante.
  const css = appCss('housekeeping.css');
  const env = within(css, DESKTOP);
  for (const access of /** @type {const} */ (['read', 'write'])) {
    await withHousekeeping({ access, tab: 'tasks' }, ({ container }) => {
      const zeile = one(container, 'article.housekeeping-task');
      assert.equal(css.value(zeile, 'display', { env }), 'flex', `${access}: die Geometrie kommt aus list-row.css`);
      assert.equal(css.value(zeile, 'grid-template-columns', { env }) ?? 'none', 'none', `${access}: keine feste Spalte`);
      assert.equal(zeile.querySelectorAll('[data-complete-task]').length, access === 'read' ? 0 : 1);
    });
  }
});

// -------------------------------------------------------------------------
// Wandtablett und Personal
// -------------------------------------------------------------------------

test('Haushaltshilfe hat keine Display-Ausnahme, und ein Display erreicht die Seite gar nicht', () => {
  assert.deepEqual(displaySchreibt(['housekeeping']), [],
    'gaebe es hier eine Route, brauchte die Seite ein actingAsDisplay() VOR der Modulregel');
  assert.ok(DISPLAY_SCOPE_MODULES.includes('tasks'), 'Reichweite: die Liste nennt Module');
  assert.ok(!DISPLAY_SCOPE_MODULES.includes('housekeeping'),
    'ohne Scope setzt server/authorize/catalog.ts das Modul fuer ein Display auf none - die Seite ist fuer es nicht offen');
  // Auch die Geruestpfade neben den Modulen geben nichts davon her: kein Lesepfad, kein Schalter in den Praeferenzen.
  const gelesen = [...DISPLAY_READ_PATHS, ...DISPLAY_READ_ROUTES.map((r) => r.source), ...DISPLAY_PREFERENCE_KEYS];
  assert.ok(gelesen.includes('/preferences') && gelesen.includes('language'), 'Reichweite: Pfade und Schluessel stehen da');
  assert.deepEqual(gelesen.filter((name) => /housekeeping|health|cycle/.test(name)), []);
});

test('Aufgaben-Dokumente ohne Dokumentenrecht: keine Zahl, keine Zeile, kein Link auf /documents/null (#1358)', () => {
  // So kommt eine Aufgabe ohne Leserecht auf die Dokumente an: der Server sagt
  // weder wie viele noch welche (`document_count` und `documents` sind null).
  const verdeckt = aufgabe({ document_count: null, documents: null });
  const mitDokumenten = aufgabe({ document_count: 2, documents: [{ id: 5, name: 'Anleitung.pdf', mime_type: 'application/pdf' }] });
  withAccess({ tasks: 'write', documents: 'read' }, () => {
    assert.doesNotMatch(markupOf(tasks.renderTaskCard(verdeckt)), /task-card__docs|null/, 'keine Klammer ohne Zahl');
    assert.match(markupOf(tasks.renderTaskCard(mitDokumenten)), /task-card__docs/, 'Gegenfall: mit Zahl die Klammer');
    assert.equal(detail.documentListNode(null), null, 'keine Zeile ohne Liste');
    assert.equal(detail.documentListNode([{ id: null, name: null }]), null, 'ein Eintrag ohne ID wird kein Link');
    const node = detail.documentListNode(mitDokumenten.documents);
    assert.equal(node.children[0].href, '/api/v1/documents/5/preview', 'Gegenfall: mit ID der Link');
  });
  withAccess({ tasks: 'write', documents: 'none' }, () => {
    assert.equal(detail.documentListNode(mitDokumenten.documents), null,
      'bei `documents: none` keine Zeile - jeder Link ginge ins 403');
  });
});

test.after(() => miniDomAbraeumen());

test('Termin-Dialog: die Anhang-Ablage steht nur mit documents-Schreibrecht (#1358, DECISIONS.md Eintrag 10)', () => {
  // Ein neuer Anhang legt ein Dokument an - eine Uebertragung ins
  // Dokumente-Modul. Der Server verlangt dafuer `documents: write`, der Dialog
  // bietet die Ablage deshalb nur dann an.
  const ohne = { id: 7, title: 'Arzt', start_datetime: '2030-05-01T10:00', end_datetime: '2030-05-01T11:00', visibility: 'all' };
  const mit = {
    ...ohne, attachment_document_id: 12, attachment_name: 'befund.pdf', attachment_mime: 'application/pdf',
    attachment_preview_url: '/api/v1/documents/12/preview', attachment_download_url: '/api/v1/documents/12/download',
  };
  const render = (documents, event) => withAccess({ calendar: 'write', documents },
    () => calendar.buildEventModalContent({ mode: 'edit', event }));
  for (const event of [ohne, mit]) {
    assert.match(render('write', event), /id="modal-attachment"/, 'write: die Ablage steht');
    assert.doesNotMatch(render('read', event), /id="modal-attachment"/, 'read: keine Ablage');
    assert.doesNotMatch(render('none', event), /id="modal-attachment/, 'none: gar nichts vom Anhang');
  }
  assert.match(render('read', mit), /id="modal-remove-attachment"/, 'read: ein sichtbarer Anhang laesst sich loesen');
  assert.match(render('read', mit), /documents\/12\/download/, 'read: und bleibt als Vorschau');
  assert.doesNotMatch(render('read', ohne), /calendar\.attachmentLabel/, 'read ohne Anhang: die Stelle faellt weg');
});

test('Termin-Dialog: ein fremder privater Anhang ist ein klarer Zustand, ohne Ablage und ohne Entfernen (#1358)', () => {
  const gesperrt = /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({
    id: 8, title: 'Arzt', start_datetime: '2030-05-01T10:00', end_datetime: '2030-05-01T11:00', visibility: 'all',
    attachment_locked: true, attachment_document_id: null, attachment_name: null,
  }));
  for (const documents of ['write', 'read']) {
    const html = withAccess({ calendar: 'write', documents }, () => calendar.buildEventModalContent({ mode: 'edit', event: gesperrt }));
    assert.match(html, /id="modal-attachment-locked"[^>]*>documentAttach\.lockedPrivate</, `${documents}: der Zustand steht da`);
    assert.doesNotMatch(html, /id="modal-attachment"/, `${documents}: keine Ablage zum Ersetzen`);
    assert.doesNotMatch(html, /id="modal-remove-attachment"/, `${documents}: kein Entfernen`);
  }
  const none = withAccess({ calendar: 'write', documents: 'none' }, () => calendar.buildEventModalContent({ mode: 'edit', event: gesperrt }));
  assert.doesNotMatch(none, /modal-attachment/, 'none: gar nichts');
});

test('Termin-Dialog: Anhang-Absagen des Servers kommen uebersetzt, der Entfernen-Knopf folgt dem Zustand (#1358)', () => {
  const fehler = (data) => ({ data });
  assert.equal(calendar.calendarSaveErrorMessage(fehler({ error: 'Changing this attachment needs access to its document.', reason: 'ATTACHMENT_CHANGE_REFUSED' })),
    'calendar.attachmentChangeRefused');
  assert.equal(calendar.calendarSaveErrorMessage(fehler({ error: 'Attaching a file needs write access to documents.', reason: 'ATTACHMENT_UPLOAD_REFUSED' })),
    'calendar.attachmentUploadRefused');
  assert.equal(calendar.calendarSaveErrorMessage(fehler({ error: 'Titel fehlt' })), 'calendar.saveError', 'der Text des Servers nie (#1909)');
  assert.equal(calendar.calendarSaveErrorMessage(/** @type {ApiErrorLike} */ (/** @type {unknown} */ (new Error('x')))), 'calendar.saveError');

  const mit = /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ attachment_document_id: 12, attachment_name: 'befund.pdf' }));
  assert.equal(calendar.hasCurrentAttachment({ name: 'befund.pdf', changed: false }, mit), true);
  assert.equal(calendar.hasCurrentAttachment(/** @type {AttachmentState} */ (/** @type {unknown} */ ({ name: null, changed: true, removed: true })), mit), false,
    'nach dem Entfernen ist nichts mehr zu entfernen - auch ohne Ablage (Stufe read)');
  assert.equal(calendar.hasCurrentAttachment({ name: null, changed: false }, /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ attachment_data: 'data:x' }))), true,
    'ein alter Anhang ohne Namen bleibt entfernbar');
});

test('Termin-Dialog, Stufe read: nach dem Entfernen bleibt der Entfernen-Knopf nicht allein stehen (#1358)', () => {
  // Ausgefuehrt, nicht gelesen: wireEventForm() an einem Panel ohne Ablage
  // (so rendert es die Stufe read) und ein Klick auf "Entfernen".
  const permissiv = () => new Proxy(function stub() {}, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === Symbol.iterator) return function* leer() {};
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === 'then') return undefined;
      if (prop === 'length') return 0;
      if (prop === 'querySelectorAll' || prop === 'getElementsByTagName') return () => [];
      if (prop === 'value' || prop === 'textContent') return '';
      if (prop === 'checked' || prop === 'hidden' || prop === 'disabled') return false;
      return permissiv();
    },
    apply() { return permissiv(); },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  const listeners = {};
  const entfernen = {
    hidden: false,
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const fehlend = new Set(['#modal-selected-attachment', '#modal-attachment', '#modal-attachment-dropzone']);
  const panel = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'querySelector') {
        return (selector) => {
          if (fehlend.has(selector)) return null;
          if (selector === '#modal-remove-attachment') return entfernen;
          return permissiv();
        };
      }
      if (prop === 'querySelectorAll') return () => [];
      return permissiv()[prop];
    },
  });
  const event = {
    id: 9, title: 'Arzt', start_datetime: '2030-05-01T10:00', end_datetime: '2030-05-01T11:00', visibility: 'all',
    attachment_document_id: 12, attachment_name: 'befund.pdf', attachment_mime: 'application/pdf',
  };
  withAccess({ calendar: 'write', documents: 'read' }, () => {
    calendar.wireEventForm(/** @type {HTMLElement} */ (/** @type {unknown} */ (panel)), { mode: 'edit', event });
  });
  assert.equal(typeof listeners.click, 'function', 'der Knopf ist verdrahtet');
  assert.equal(entfernen.hidden, false, 'vor dem Entfernen steht er');
  listeners.click();
  assert.equal(entfernen.hidden, true, 'nach dem Entfernen ist er weg');
});

test('Termin-Lesepopup: ein fremder privater Anhang zeigt denselben Hinweis wie der Dialog (#1358)', () => {
  const gesperrt = /** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({
    id: 8, title: 'Arzt', attachment_locked: true,
    attachment_document_id: null, attachment_name: null, attachment_data: null,
  }));
  const node = calendar.attachmentNode(gesperrt);
  assert.ok(node, 'die Zeile steht da');
  assert.equal(node.textContent, 'documentAttach.lockedPrivate', 'derselbe Text wie im Dialog');
  assert.equal(node.href, undefined, 'kein Link');
  assert.equal(node.tagName?.toLowerCase(), 'span', 'ein Zustand, keine Handlung');
  // Ohne Sperre und ohne Anhang bleibt die Zeile weg wie bisher.
  assert.equal(calendar.attachmentNode(/** @type {CalendarEventDetail} */ (/** @type {unknown} */ ({ id: 9, attachment_locked: false }))), null);
  assert.equal(calendar.attachmentNode({ id: 9, attachment_locked: null }), null);
});

// -------------------------------------------------------------------------
// Dokumente: Bearbeiten im Betrachter (Re-Critique 2026-09-25, P2)
// -------------------------------------------------------------------------

// Die Seite liest beim Laden ihre Ansicht und Sortierung aus localStorage;
// Node kennt es nicht. Ein leerer Speicher reicht (Muster aus test-people-pickers.js).
globalThis.localStorage = globalThis.localStorage ?? {
  getItem: () => null, setItem() {}, removeItem() {}, clear() {},
};
const { __test: documentsPage } = await import('../public/pages/documents/index.ts');

test('Dokument-Betrachter: Bearbeiten nur mit Schreibrecht auf die Dokumente', () => {
  const doc = /** @type {FamilyDocument} */ (/** @type {unknown} */ ({
    id: 31, name: 'Pass', category: 'identity', mime_type: 'image/png', file_size: 1200,
    storage_backend: 'local', visibility: 'family', status: 'active',
    // Seit #1265 fragt der Stift auch die Besitzregel: das Dokument gehoert
    // der Person, die hier sitzt. Das fremde Dokument faehrt
    // test-inventory-documents-readonly-ui.js.
    created_by: 7,
  }));
  const besitzerZuvor = documentsPage.state.currentUserId;
  documentsPage.state.currentUserId = 7;
  const bearbeiten = /data-action="edit-document"/;
  // Eigenes Mini-DOM: das der Suite baut `test.after` oben ab, und unter
  // Node 22/24 laeuft dieser Hook schon vor einem Test, der erst nach einem
  // `await import` registriert wird - der Betrachter liest `document.activeElement`.
  const abbau = installMiniDom();
  try {
    const [lesen] = mitModal(() => withAccess({ documents: 'read' }, () => documentsPage.openDocumentViewer(doc)));
    assert.ok(lesen, 'der Betrachter oeffnet auch nur lesend');
    assert.doesNotMatch(mountedMarkup(lesen), bearbeiten, 'kein Bearbeiten, das am 403 endet');
    assert.match(mountedMarkup(lesen), /download/, 'Herunterladen bleibt');
    const [schreiben] = mitModal(() => withAccess({ documents: 'write' }, () => documentsPage.openDocumentViewer(doc)));
    assert.match(mountedMarkup(schreiben), bearbeiten, 'mit Schreibrecht steht es - sonst maesse die Zeile oben nichts');
    const [fremd] = mitModal(() => withAccess({ documents: 'write', tasks: 'read' }, () => documentsPage.openDocumentViewer(doc)));
    assert.match(mountedMarkup(fremd), bearbeiten, 'ein FREMDES Modul auf read sperrt es nicht');
  } finally {
    documentsPage.state.currentUserId = besitzerZuvor;
    abbau();
  }
});

// -------------------------------------------------------------------------
// Komponenten-Kanon, Runde 5 (Critique 2026-09-26): Menschen-Module
//
// Die Ratchet-Suite (test:control-dialect) zaehlt nur, OB eine Zeilenaktion
// ihr Objekt nennt; hier steht, WELCHES sie nennt - an den Renderern selbst,
// mit dem Namen des Datensatzes, den die Zeile zeigt. Dazu die Beifang-Fixes,
// deren Wirkung kein Textguard sieht (Warnung erst auf den Versuch, der
// Lesedialog der Notiz mit "Bearbeiten").
// -------------------------------------------------------------------------

test('Kanon R5: Kontaktzeile nennt die Person an Anrufen und am Mehr-Menue', () => {
  withAccess({ contacts: 'write' }, () => {
    const html = markupOf(contacts.renderContactItem(kontakt()));
    assert.match(html, /href="tel:[^"]*"[^>]*aria-label="contacts\.callNamed\{&quot;name&quot;:&quot;Dr\. Meier&quot;\}"/,
      'zwoelf Zeilen, die alle "Anrufen" heissen, sind fuer den Screenreader eine');
    assert.match(html, /contact-more-menu__trigger popover-menu__trigger"[^>]*aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;Dr\. Meier&quot;\}"/);
  });
});

test('Kanon R5: Geburtstagszeile nennt die Person an Bearbeiten und Loeschen', () => {
  withAccess({ calendar: 'write' }, () => {
    const html = markupOf(birthdays.birthdayItemHtml({
      id: 5, name: 'Oma Ingrid', birth_date: '1955-03-01', next_birthday: '2027-03-01',
      days_until: 156, age_next: 72,
    }));
    // Seit R18 (2026-10-07) traegt die Zeile EINEN Mehr-Knopf; er nennt die
    // Person, Bearbeiten und Loeschen sind seine Eintraege mit Wort.
    assert.match(html, /class="row-action row-action--more popover-menu__trigger"[^>]*aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;Oma Ingrid&quot;\}"/);
    assert.match(html, /role="menuitem"\s+class="popover-menu__item"\s+data-action="edit" data-id="5">/);
    assert.match(html, /role="menuitem"\s+class="popover-menu__item popover-menu__item--danger"\s+data-action="delete" data-id="5">/);
    assert.equal((html.match(/class="row-action[\s"]/g) ?? []).length, 1, 'kein Stift und kein Papierkorb daneben');
  });
});

test('Kanon R5: Haushaltshilfe nennt Aufgabe und Person an ihren Zeilenaktionen', () => {
  const abbau = installMiniDom();
  try {
    hkState({
      tasks: [{ id: 3, name: 'Fenster putzen', area: 'Wohnzimmer', frequency_days: 14, urgency_status: 'ok', last_completed: '2026-07-01' }],
    });
    const aufgaben = hkContainer();
    withAccess({ housekeeping: 'write' }, () => hk.renderTasks(aufgaben));
    // Die Aufgabenzeile fuehrt seit R16 keine Zeilenaktion mehr: der Kreis
    // nennt die Aufgabe, der Zeilenkoerper traegt ihren Namen als Inhalt, und
    // das Loeschen im Dialogfuss nennt sie wieder (eigener Fall darunter).
    assert.match(aufgaben.html, /data-complete-task="3"\s+aria-label="housekeeping\.completeTask\{&quot;name&quot;:&quot;Fenster putzen&quot;\}"/);

    hkState({ tab: 'staff', workers: [{ id: 7, display_name: 'Ana', phone: '0151 000' }] });
    const personal = hkContainer();
    withAccess({ housekeeping: 'write' }, () => hk.renderStaff(personal));
    assert.match(personal.html, /class="row-action" type="button" data-edit-worker="7" aria-label="common\.editNamed\{&quot;name&quot;:&quot;Ana&quot;\}"/,
      'die geteilte Zeilenaktion statt eines violetten Sekundaerkreises, mit Namen');
  } finally {
    abbau();
  }
});

test('Kanon R5: das Loeschen im Fuss des Aufgabendialogs nennt die Aufgabe', async () => {
  await withHousekeeping({ tab: 'tasks', tasks: [{ id: 3, name: 'Fenster putzen', area: 'Wohnzimmer', frequency_days: 14, urgency_status: 'ok' }] }, async ({ tap, openDialog }) => {
    await tap('[data-edit-task="3"]');
    const { panel } = openDialog();
    assert.equal(one(panel, '[data-delete-task="3"]').getAttribute('aria-label'), 'common.deleteNamed{"name":"Fenster putzen"}');
  });
});

test('Kanon R5: Aufgabenkarte nennt die Aufgabe an Bearbeiten, Ablegen und Teilaufgabe', () => {
  withAccess({ tasks: 'write' }, () => {
    const html = markupOf(tasks.renderTaskCard(aufgabe({ title: 'Muell rausbringen' })));
    const titel = '\\{&quot;title&quot;:&quot;Muell rausbringen&quot;\\}';
    // Seit R18 (2026-10-07) traegt die Karte EINEN Mehr-Knopf; er nennt die
    // Aufgabe, die drei Handlungen sind seine Eintraege mit Wort.
    void titel;
    assert.match(html, /class="row-action row-action--more task-card__inline-action popover-menu__trigger"[^>]*aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;Muell rausbringen&quot;\}"/);
    assert.match(html, /class="popover-menu__item"\s+data-action="edit-task" data-id="7">[\s\S]{0,160}common\.edit</);
    assert.match(html, /class="popover-menu__item"\s+data-action="add-subtask" data-parent="7">[\s\S]{0,160}tasks\.subtaskAdd</);
    assert.match(html, /class="popover-menu__item"\s+data-action="archive-task" data-id="7">[\s\S]{0,160}tasks\.archiveButton</);
  });
});

test('Kanon R5: "Teilaufgabe hinzufuegen" traegt kein "+" im Text - beide Knoepfe bringen das Plus-Icon mit', async () => {
  // In der Detailansicht (components/task-detail) stand das Icon neben einem Text, der
  // selbst mit "+ " begann: "+ + Teilaufgabe hinzufuegen".
  const { readdirSync } = await import('node:fs');
  const { readFileSync } = await import('./read-source.js');
  const dir = new URL('../public/locales/', import.meta.url);
  const mitPlus = readdirSync(dir).filter((f) => f.endsWith('.json'))
    .filter((f) => /^\s*\+/.test(JSON.parse(readFileSync(new URL(f, dir), 'utf8')).tasks.subtaskAdd));
  assert.deepEqual(mitPlus, []);
  withAccess({ tasks: 'write' }, () => {
    const html = markupOf(tasks.renderTaskCard(aufgabe({ subtasks: [{ id: 8, title: 'Tonne', status: 'open' }] })));
    assert.match(html, /class="subtask-item__add"[^>]*>\s*<i data-lucide="plus"/, 'die Kartenliste bringt ihr Plus jetzt als Icon');
  });
});

test('Kanon R5: die Countdown-Warnung antwortet auf einen Versuch, nicht auf ein leeres Formular', () => {
  const el = (extra = {}) => ({
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
    fire(type) { for (const fn of this.listeners[type] ?? []) fn(); },
    ...extra,
  });
  const label = el();
  const toggle = el({ checked: false, disabled: false, closest: (sel) => (sel === 'label' ? label : null) });
  const due = el({ value: '' });
  const warn = { hidden: true };
  const nodes = { '#task-countdown': toggle, '#task-due-date': due, '#task-countdown-warning': warn };
  tasks.wireCountdownGate(/** @type {any} */ ({ querySelector: (sel) => nodes[sel] ?? null }));

  assert.equal(toggle.disabled, true, 'ohne Faelligkeit bleibt der Schalter gesperrt');
  assert.equal(warn.hidden, true, 'auf dem frischen Formular steht keine Warnung');

  label.fire('click');
  assert.equal(warn.hidden, false, 'wer den gesperrten Schalter antippt, erfaehrt warum');

  due.value = '26.09.2026';
  due.fire('change');
  assert.equal(toggle.disabled, false);
  assert.equal(warn.hidden, true, 'mit Faelligkeit ist die Frage beantwortet');

  // Wer den Haken setzt und die Faelligkeit dann wieder entfernt, verliert ihn -
  // das ist der zweite Moment, in dem die Erklaerung gebraucht wird.
  const frischLabel = el();
  const frischToggle = el({ checked: true, disabled: false, closest: () => frischLabel });
  const frischDue = el({ value: '26.09.2026' });
  const frischWarn = { hidden: true };
  const frisch = { '#task-countdown': frischToggle, '#task-due-date': frischDue, '#task-countdown-warning': frischWarn };
  tasks.wireCountdownGate(/** @type {any} */ ({ querySelector: (sel) => frisch[sel] ?? null }));
  assert.equal(frischWarn.hidden, true);
  frischDue.value = '';
  frischDue.fire('input');
  assert.equal(frischToggle.checked, false);
  assert.equal(frischWarn.hidden, false);
});

test('Kanon R5: der Lesedialog einer Notiz fuehrt "Bearbeiten" als Primaerknopf, nicht nur "Loeschen"', () => {
  const abbau = installMiniDom();
  try {
    const offen = mitEchtemMarkdown(() => withAccess({ notes: 'write' }, () => (
      modalOptionen(() => notes.openNoteModal({ mode: 'edit', note: notiz() }))
    )));
    // R22 D20: Detail-Fuss-Kanon wie das Leseblatt der Kontakte - Bearbeiten
    // gefuellt MIT Stift, Loeschen umrandet mit Wort (R24: EINE Loeschen-Form).
    assert.match(offen.content, /<button type="button" class="btn btn--primary" id="note-modal-edit" data-reader-only>\s*<i data-lucide="pencil" class="icon-md" aria-hidden="true"><\/i><span class="btn__label">common\.edit<\/span>/);
    assert.match(offen.content, /class="btn btn--danger-outline" id="note-modal-delete">\s*<i data-lucide="trash-2"/, 'Loeschen als umrandeter Textknopf mit Icon, links');
    assert.doesNotMatch(offen.content, /id="note-modal-delete"[^>]*style=/, 'den Anfangsrand haelt .modal-panel__delete, kein Inline-Style');
    const neu = withAccess({ notes: 'write' }, () => modalOptionen(() => notes.openNoteModal({ mode: 'create' })));
    assert.doesNotMatch(neu.content, /note-modal-edit/, 'eine neue Notiz oeffnet im Editor - dort gibt es nichts umzuschalten');
  } finally {
    abbau();
  }
});

test('Kanon R5: Notizkarte nennt die Notiz an Oeffnen und Loeschen', () => {
  mitEchtemMarkdown(() => withAccess({ notes: 'write' }, () => {
    const html = notesCard(notiz({ title: '' }));
    // Ohne Titel nennt sie die erste Zeile, ohne Markdown-Zeichen.
    assert.match(html, /class="note-card__open"[^>]*aria-label="notes\.openNamed\{&quot;name&quot;:&quot;Milch&quot;\}"/);
    // Seit D6 (Critique 2026-10-16) loescht die Karte ueber ihren Mehr-Knopf:
    // der Ausloeser nennt die Notiz, der Eintrag sagt "Loeschen".
    assert.match(html, /class="row-action row-action--more note-card__more popover-menu__trigger"[^>]*aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;Milch&quot;\}"/);
    assert.match(html, /class="popover-menu__item popover-menu__item--danger"\s+data-action="delete" data-id="\d+">[\s\S]{0,160}common\.delete</);
  }));
});

test('Kanon R5: die Geburtstagsdialoge tragen den Modulton selbst - sie haengen nicht unter der Seite', () => {
  // Ohne das war `--module-accent` im Dialog leer und jedes color-mix() darauf
  // ungueltig: die Bildflaeche des Editors stand ohne Hintergrund.
  const css = appCss('birthdays.css');
  for (const klasse of ['birthday-modal', 'bd-import']) {
    assert.equal(css.value(elementOf(`<div class="${klasse}"></div>`, `.${klasse}`), '--module-accent', { env: within(css, DESKTOP) }), token('--module-birthdays'), `.${klasse} setzt --module-accent`);
  }
});

test('Kanon R5: der Kanban-Statusknopf trifft auf --target-base, obwohl er 24px zeigt', () => {
  const knopf = () => elementOf(withAccess({ tasks: 'write' }, () => markupOf(tasks.renderKanbanCard({ id: 7, title: 'Tisch decken', status: 'open', visibility: 'all', subtasks: [] }))),
    'button.kanban-card__status-btn');
  const gilt = (/** @type {string} */ prop, /** @type {any} */ opts = {}) => AUFGABEN_KASKADE.value(knopf(), prop, { env: DESKTOP, ...opts });
  assert.equal(gilt('position'), 'relative', 'der Knopf ist Bezugsrahmen seines ::before');
  for (const prop of ['overflow', 'overflow-x', 'overflow-y']) {
    assert.ok([null, 'visible'].includes(gilt(prop)), `${prop} am Knopf clippte das eigene ::before (die Falle am Budget-Titel)`);
  }
  assert.equal(gilt('content', { pseudo: 'before' }), "''", 'ohne ::before ist die 24px-Box die ganze Trefferflaeche');
  assert.equal(gilt('position', { pseudo: 'before' }), 'absolute');
  // Senkrecht auf --target-base; waagerecht etwas ueber die Kapsel hinaus,
  // seit sie ihr Verb traegt (R24, G2-Aufgaben-P3-4) und breiter als hoch ist.
  assert.equal(gilt('inset-block', { pseudo: 'before' }), `calc((100% - ${token('--target-base')}) / 2)`);
});

// -------------------------------------------------------------------------
// R8 H14: Kontakte und Dokumente waehlen per Auswahlkreis, nicht per Checkbox
// -------------------------------------------------------------------------

/** Ein Knoten mit Klassenliste und Attributen, genug fuer die Umschalter. */
function schalterKnoten(attrs = {}) {
  const klassen = new Set();
  const knoten = {
    dataset: {}, disabled: false, attrs: { ...attrs },
    classList: { toggle: (k, an) => { if (an) klassen.add(k); else klassen.delete(k); }, contains: (k) => klassen.has(k) },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
  };
  knoten.klassen = klassen;
  return knoten;
}

test('R8 H14: Kontakt-Auswahl ist ein Knopf mit Auswahlkreis und Objektnamen, keine native Checkbox', async () => {
  const vorher = { mode: contacts.state.selectMode, sel: new Set(contacts.state.selected) };
  // Der Tipp malt die Bulk-Pille (utils/bulk-pill.ts liest `document`). Ohne
  // eigenes document hing der Test davon ab, ob ein frueherer Test eines
  // liegen liess: im vollen Lauf gruen, einzeln und in der CI rot. Ohne
  // Shell-Schicht (getElementById -> null) malt die Pille nichts.
  const echtesDocument = globalThis.document;
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ getElementById: () => null }));
  try {
    contacts.state.selectMode = true;
    contacts.state.selected = new Set([7]);
    const an = markupOf(contacts.renderContactItem({ id: 7, name: 'Ada Lovelace' }));
    assert.doesNotMatch(an, /type="checkbox"/, 'die native Checkbox ist weg');
    assert.match(an, /<button type="button" class="select-circle select-circle--on" data-select="7"\s+aria-pressed="true" aria-label="contacts\.selectNamed\{&quot;name&quot;:&quot;Ada Lovelace&quot;\}"/);
    assert.match(an, /<div class="contact-item__open list-row__main--interactive contact-item__select">/,
      'die Zeile bleibt Trefflaeche, ist aber kein Knopf mit aria-label, der Name und Nummer verschluckt');
    const aus = markupOf(contacts.renderContactItem({ id: 8, name: 'Grace' }));
    assert.match(aus, /<button type="button" class="select-circle" data-select="8"\s+aria-pressed="false"/);
    assert.match(markupOf(contacts.renderContactItem({ id: 9, name: 'Papa', family_user_id: 3 })), /data-select="9"[^>]*disabled>/,
      'Familien-Kontakte sind einzeln nicht loeschbar und damit nicht waehlbar');

    // Der Tipp als Programm: Menge, aria-pressed, Kreis und Zeile gehen zusammen.
    const zeile = schalterKnoten();
    const knopf = schalterKnoten({ 'aria-pressed': 'false' });
    knopf.dataset.select = '8';
    knopf.closest = (sel) => (sel === '.contact-item' ? zeile : null);
    contacts.toggleContactSelection(knopf);
    assert.ok(contacts.state.selected.has(8));
    assert.equal(knopf.attrs['aria-pressed'], 'true');
    assert.ok(knopf.klassen.has('select-circle--on'));
    assert.ok(zeile.klassen.has('contact-item--selected'));
    contacts.toggleContactSelection(knopf);
    assert.ok(!contacts.state.selected.has(8));
    assert.equal(knopf.attrs['aria-pressed'], 'false');
    knopf.disabled = true;
    contacts.toggleContactSelection(knopf);
    assert.ok(!contacts.state.selected.has(8), 'ein gesperrter Knopf waehlt nicht');
  } finally {
    contacts.state.selectMode = vorher.mode;
    contacts.state.selected = vorher.sel;
    globalThis.document = echtesDocument;
  }
});

test('R8 H14: Dokument-Auswahl ist ein Auswahlkreis mit Objektnamen, keine native Checkbox', () => {
  const st = documentsPage.state;
  const vorher = { mode: st.selectMode, sel: new Set(st.selected), ich: st.currentUserId, alle: st.allDocuments };
  // Seit #1265 traegt nur ein Dokument einen Kreis, das die Person verwalten
  // darf (Besitzregel): beide Dokumente hier gehoeren ihr.
  st.currentUserId = 7;
  st.allDocuments = [/** @type {FamilyDocument} */ (/** @type {unknown} */ ({ id: 4, name: 'Mietvertrag.pdf', created_by: 7 })), /** @type {FamilyDocument} */ (/** @type {unknown} */ ({ id: 5, name: 'x', created_by: 7 }))];
  // Eigenes document: die Sammelaktions-Pille sucht ihre Schicht - ohne Shell
  // gibt es keine, und der Test darf nicht vom Rest eines frueheren leben.
  const echtesDocument = globalThis.document;
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ getElementById: () => null }));
  try {
    st.selectMode = true;
    st.selected = new Set([4]);
    const an = markupOf(documentsPage.renderSelectBox(/** @type {FamilyDocument} */ (/** @type {unknown} */ ({ id: 4, name: 'Mietvertrag.pdf', created_by: 7 }))));
    assert.doesNotMatch(an, /type="checkbox"/);
    assert.match(an, /<button type="button" class="select-circle select-circle--on"/);
    assert.match(an, /data-select-id="4" aria-pressed="true"/);
    assert.match(an, /aria-label="documents\.selectDocument\{&quot;name&quot;:&quot;Mietvertrag\.pdf&quot;\}"/);
    assert.match(markupOf(documentsPage.renderSelectBox(/** @type {FamilyDocument} */ (/** @type {unknown} */ ({ id: 5, name: 'x', created_by: 7 })))), /aria-pressed="false"/);

    documentsPage.setContainerForTest({ querySelector: () => null, querySelectorAll: () => [] });
    const kreis = schalterKnoten({ 'aria-pressed': 'false' });
    const karte = schalterKnoten();
    karte.dataset.id = '5';
    karte.querySelector = (sel) => (sel === '[data-select-id]' ? kreis : null);
    documentsPage.toggleDocumentSelection(/** @type {HTMLElement} */ (/** @type {unknown} */ (karte)));
    assert.ok(st.selected.has(5));
    assert.equal(kreis.attrs['aria-pressed'], 'true');
    assert.ok(kreis.klassen.has('select-circle--on'));
    assert.ok(karte.klassen.has('is-selected'));
  } finally {
    st.selectMode = vorher.mode;
    st.selected = vorher.sel;
    st.currentUserId = vorher.ich;
    st.allDocuments = vorher.alle;
    documentsPage.setContainerForTest(null);
    globalThis.document = echtesDocument;
  }
});

// R22, D7: Geburtstag und Kontakt verknuepfen.
test('D7: der Import-Eintrag traegt das Kontakte-Zeichen, nicht download - er holt Menschen, keine Datei', () => {
  withAccess({ calendar: 'write', contacts: 'read' }, () => {
    const html = birthdays.importActionHtml();
    // R23 S10: `book-user` (das Zeichen der Kontakte) statt `user-plus`.
    assert.match(html, /book-user/);
    assert.doesNotMatch(html, /"download"|data-lucide="download"/);
  });
});

test('D7: der Dialog verknuepft nur mit Kontakte-Sicht und nie einen Mitglieder-Geburtstag', () => {
  withAccess({ calendar: 'write', contacts: 'read' }, () => {
    assert.equal(birthdays.mayLinkContacts({ id: 1 }), true);
    assert.equal(birthdays.mayLinkContacts(null), true, 'auch beim Anlegen');
    assert.equal(birthdays.mayLinkContacts({ id: 1, family_user_id: 3 }), false, 'Mitglieder haengen am Konto');
  });
  withAccess({ calendar: 'write', contacts: 'none' }, () => {
    assert.equal(birthdays.mayLinkContacts({ id: 1 }), false, 'ohne Kontakte nur "Keiner" und ein 403');
  });
  const html = markupOf(birthdays.contactLinkFieldHtml({ id: 1, contact_id: 7, contact_name: 'Mike <M>' }));
  assert.match(html, /<option (?=[^>]*\bvalue="7")(?=[^>]*\bselected\b)[^>]*>Mike &lt;M&gt;<\/option>/, 'der verknuepfte steht sofort, maskiert');
  assert.match(html, /aria-describedby="bd-contact-hint"/);
});

test('D7: der Hinweis "Ein Kontakt heisst genauso" nur mit Schreibrecht und nur unverknuepft', () => {
  const vorschlag = { id: 1, name: 'Mike', birth_date: '1985-11-02', contact_id: null, suggested_contact_id: 7 };
  const hinweis = (b) => birthdays.birthdayPaneSections(b).some((r) => r?.action?.id === 'birthday-detail-link');
  withAccess({ calendar: 'write' }, () => {
    assert.equal(hinweis(vorschlag), true);
    assert.equal(hinweis({ ...vorschlag, contact_id: 7 }), false, 'verknuepft: kein Hinweis');
    assert.equal(hinweis({ ...vorschlag, suggested_contact_id: undefined }), false);
  });
  withAccess({ calendar: 'read' }, () => {
    assert.equal(hinweis(vorschlag), false, 'Nur-lesen: nichts zu tun, also keine Zeile');
  });
});

test('D7/a3 Klein: das Datum im Detailkopf traegt sein Etikett', () => {
  const head = mitLitDokument(() => birthdays.birthdayDetailHead({ id: 1, name: 'Mike', next_birthday: '2026-11-02', next_age: 41, days_until: 10 }));
  assert.match(head.subtitle, /^birthdays\.nextBirthdayOn/, 'zwei Daten untereinander, eins davon ohne Namen');
});

// R23 S10 (Critique G1 P3): "Weitere Angaben" im Geburtstag nennt seinen
// Inhalt, und der Import aus den Kontakten traegt das Zeichen der Kontakte.
test('R23: Geburtstag - der Aufklapper sagt, was drin ist; der Import zeigt das Kontakte-Zeichen', () => {
  const themen = ['birthdays.nameDayLabel', 'birthdays.notesLabel', 'reminders.sectionTitle'];
  /** @param {Record<string, string>} rechte */
  const hinweis = (rechte) => {
    const offen = withAccess(rechte, () => modalOptionen(() => birthdays.openBirthdayModal({ mode: 'create', birthday: null })));
    assert.ok(offen, 'mit Schreibrecht geht der Editor auf');
    const treffer = select(parseHtml(offen.content), 'details.form-advanced .form-advanced__hint');
    assert.equal(treffer.length, 1, 'der Aufklapper traegt genau einen Hinweis');
    return treffer[0].textContent;
  };
  const liste = (/** @type {string[]} */ teile) => new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(teile);
  assert.equal(hinweis({ calendar: 'write', contacts: 'read' }), liste(['newLabel.contacts', ...themen]),
    'mit Kontakte-Sicht: der Kontakt zuerst, als Satz der Sprache verbunden');
  assert.equal(hinweis({ calendar: 'write', contacts: 'none' }), liste(themen), 'ohne Kontakte-Sicht kein Kontakt im Hinweis');

  const menue = withAccess({ calendar: 'write', contacts: 'read' }, () => parseHtml(birthdays.importActionHtml()));
  const eintraege = select(menue, '[data-action="import-contacts"]');
  // Breit steht er als Direktknopf, unter 390px im "..." (pageToolsMenuHtml).
  assert.ok(eintraege.length > 0, 'der Import steht im Werkzeug');
  for (const eintrag of eintraege) {
    assert.equal(select(eintrag, '[data-lucide="book-user"]').length, 1, 'mit dem Zeichen der Kontakte');
    assert.match(eintrag.textContent + (eintrag.getAttribute('aria-label') ?? ''), /birthdays\.importButton/, 'und seinem Namen');
  }
});

// R23 G5-P2 (Ulas 25.10.): heisst ein Kontakt anders, hat aber denselben
// Geburtstag wie ein Eintrag, legte der Haken im Import still eine zweite Zeile
// an. Die Zeile fragt jetzt "Mit X verknuepfen?" und hat keinen Haken.
test('R23 G5-P2: Importzeile mit Vorschlag fragt "Mit X verknuepfen?" statt anzulegen', () => {
  const plain = { id: 4, name: 'Tante Ingrid', birthday: '1961-09-17', birthday_year_unknown: false, already_imported: false };
  assert.match(markupOf(birthdays.importCandidateRowHtml(plain)), /type="checkbox" value="4"/, 'ohne Vorschlag: der Haken');
  const html = markupOf(birthdays.importCandidateRowHtml({ ...plain, suggested_birthday_id: 31, suggested_birthday_name: 'Ingrid <b>' }));
  assert.doesNotMatch(html, /type="checkbox"/, 'kein Haken, der eine zweite Zeile anlegt');
  assert.match(html, /data-import-link="31" data-contact-id="4"/);
  assert.match(html, /birthdays\.importLinkSuggest/);
  assert.match(html, /birthdays\.linkContact/);
});

// #2705, Frage 5: Schalter an, Vorlauf „Keine". Die Meldung nannte das
// Faelligkeitsdatum, obwohl eins gesetzt ist; jetzt nennt sie den fehlenden
// Vorlauf und steht an der Auswahl.
test('Erinnerung an, Vorlauf „Keine": die Meldung nennt den Vorlauf und steht an der Auswahl', async () => {
  const { calls, error, fieldErrors } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'write' }, reminderChecked: true, offset: 'offset_none',
  });
  assert.deepEqual(fieldErrors.map((e) => [e.field.id, e.msg]), [['reminder-offset', 'tasks.reminderNeedsOffset']]);
  assert.equal(error, null, 'nicht die Zeile ganz unten, und nicht der Satz uebers Datum');
  assert.deepEqual(calls.filter((c) => c.method !== 'get'), [], 'nichts gespeichert');
});

test('ohne Datum bleibt es bei der Meldung uebers Datum - der Vorlauf kommt erst danach dran', async () => {
  const { error, fieldErrors } = await speichernUndAufrufeSammeln({
    modules: { tasks: 'write', calendar: 'write' }, reminderChecked: true, offset: 'offset_none', dueDate: '', dueDateWhenOpened: '',
  });
  assert.equal(error, 'tasks.reminderNeedsDueDate');
  assert.equal(fieldErrors.length, 0);
});

// -------------------------------------------------------------------------
// #4101: a reader may end the own feed address, and nothing else on the row
// -------------------------------------------------------------------------

/**
 * Draws one feed section of the settings with `level` on every module.
 * @param {string} part @param {'read' | 'write'} level @param {Record<string, unknown> | null} data
 * @param {(drawn: any) => unknown} fn
 */
async function withFeedSection(part, level, data, fn) {
  const { stage, apiStub, installGlobals, settle, orCleanUp, PlainEvent } = await import('./overview-harness/stage.js');
  const { FEEDS, render } = await import('../public/settings/pages/personal-feeds.ts');
  /** @type {any} */
  const s = stage();
  /** @type {string[]} */
  const sent = [];
  /** @type {string[]} */
  const asked = [];
  let current = data;
  const api = apiStub({ get: async (path) => (path === '/waste/types' ? { data: [{ id: 1, name: 'Bio', color: '#16A34A' }] } : { data: current }) });
  const restoreHooks = installGlobals({
    __apiStub: { ...api.stub, delete: async (/** @type {string} */ path) => { sent.push(path); current = null; return { data: null }; } },
    __confirmModal: async (/** @type {string} */ _question, /** @type {{ detail: string }} */ { detail }) => { asked.push(detail); return true; },
    Event: PlainEvent,
  });
  const restore = () => { clearPermissions(); restoreHooks(); s.restore(); };
  await orCleanUp(restore, async () => {
    const keys = ['calendar', 'inventory', 'health', 'schedule', 'waste', 'meals'];
    setPermissions({ admin: false, modules: Object.fromEntries(keys.map((key) => [key, level])), widgets: {}, capabilities: {} });
    s.doc.body.insertAdjacentHTML('beforeend', `<section data-part="${part}"></section>`);
    const section = s.doc.querySelector('section');
    await render(section);
    await fn({ section, sent, asked, settle, path: /** @type {any} */ (FEEDS)[part].path, one: (/** @type {string} */ selector) => section.querySelector(selector) });
  });
  restore();
}

test('#4101: with read access a feed that is on can be ended; renewing it and its options are closed', async () => {
  const { FEEDS } = await import('../public/settings/pages/personal-feeds.ts');
  assert.equal(Object.keys(FEEDS).length, 7, 'every personal feed');
  const data = { url: 'https://x.test/feed/x.ics', showAssignees: true, includeBirthdays: true, type_ids: null };
  for (const part of Object.keys(FEEDS)) {
    await withFeedSection(part, 'read', data, async ({ section, sent, asked, settle, path, one }) => {
      const input = one('[data-feed-switch]');
      assert.equal(input.disabled, false, `${part}: the switch ends the address`);
      assert.ok(one('[data-feed-copy]'), `${part}: the address stays readable`);
      assert.equal(one('[data-feed-regen]'), null, `${part}: a new link needs write access`);
      const options = [...section.querySelectorAll('input[role="switch"]')].filter((el) => el !== input);
      assert.equal(options.length, part === 'calendar' ? 2 : part === 'waste' ? 1 : 0, part);
      for (const option of options) assert.equal(option.disabled, true, `${part}: an option is written with write access`);

      input.checked = false;
      input.dispatchEvent(new Event('change'));
      await settle(20);
      assert.deepEqual(sent, [path]);
      assert.deepEqual(asked, ['settings.feedEndReaderConfirmDetail'], `${part}: the question promises no way back on`);
      assert.equal(one('[data-feed-switch]').disabled, true, `${part}: off, and switching on needs write access`);
      assert.equal(one('[data-feed-switch]').checked, false);
    });
    await withFeedSection(part, 'write', data, async ({ section, sent, asked, settle, one }) => {
      assert.ok(one('[data-feed-regen]'), part);
      assert.ok([...section.querySelectorAll('input[role="switch"]')].every((el) => !el.disabled), part);
      one('[data-feed-switch]').checked = false;
      one('[data-feed-switch]').dispatchEvent(new Event('change'));
      await settle(20);
      assert.equal(sent.length, 1, part);
      assert.match(asked[0], /DisableConfirmDetail$/, `${part}: with write access the question names the new address`);
    });
    await withFeedSection(part, 'write', null, async ({ one }) => assert.equal(one('[data-feed-switch]').disabled, false, part));
  }
});
