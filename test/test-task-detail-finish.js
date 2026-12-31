/**
 * Test: Eine offene Aufgabe laesst sich in EINEM Schritt erledigen (#1251)
 *
 * Zweck: Die Leseansicht fuehrte genau einen Statusknopf, und der schaltete den
 *        Zustand eine Stufe weiter - `open` -> `in_progress` -> `done`. Wer eine
 *        Aufgabe von der Uebersicht aus abhaken wollte, musste sie also erst
 *        STARTEN, die Ansicht erneut oeffnen und dann erledigen. Auf dem Handy
 *        ist dieser Weg der einzige: die Listenkarte blendet ihre
 *        Inline-Aktionen unter 640px aus, und die Uebersicht zeigt gar keinen
 *        Statusknopf (dashboard.js, renderUrgentTasks). Dazwischen ist nichts
 *        zu sehen - die Uebersichtszeile sieht nach dem ersten Tipp genauso aus
 *        wie davor, also wirkte der Tipp verschluckt (#1251).
 *
 * WARUM ALS VERHALTENSTEST UND NICHT ALS TEXTGUARD. `test:detail-view` las
 * die Ansicht bis Phase 4 als Quelltext und hielt fest, dass sie ueberhaupt
 * Statusknoepfe baut - genau deshalb sah sie den Fehler nicht: die Knoepfe gab
 * es, sie standen nur nie gleichzeitig zur Verfuegung. Gemessen wird hier
 * deshalb, was bei einem GEGEBENEN Status herauskommt. Der Loader-Stub von
 * /components/detail-view/index.ts reicht die Optionen dafuer an
 * globalThis.__openDetailView durch.
 *
 * Ausfuehren: npm run test:task-detail-finish
 */
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};
// Die Leseansicht BAUT ihre Abschnitte als Knoten, bevor sie die Aktionsliste
// abgibt - ohne ein `document` scheitert sie vor der Stelle, die hier gemessen
// wird, und der Test waere rot aus dem falschen Grund.
import { installMiniDom } from './mini-dom.js';

installMiniDom();
globalThis.document.documentElement.classList = {
  toggle() {}, add() {}, remove() {}, contains() { return false; },
};

const { openTaskDetail, taskDetailInternals: detailTest } = await import('./task-detail-internals.js');

const BASIS = { id: 7, title: 'Tisch decken', visibility: 'all', created_by: 2, subtasks: [] };

/**
 * Die Ansicht fuer einen Status oeffnen und die Aktionen einsammeln, die sie
 * dabei anbietet. Der Betrachter ist der Ersteller, damit Loeschen, Bearbeiten
 * und Ablegen mitkommen - sonst misst der Test eine Ansicht, die ohnehin fast
 * nichts zeigt.
 */
function aktionenBei(status, extra = {}) {
  let gesehen = null;
  globalThis.__openDetailView = (options) => { gesehen = options; };
  try {
    openTaskDetail({ task: { ...BASIS, status, ...extra }, currentUserId: 2 });
  } finally {
    delete globalThis.__openDetailView;
  }
  assert.ok(gesehen, 'die Leseansicht wurde gar nicht geoeffnet');
  return gesehen.actions ?? [];
}

/** Die Status, in die eine Aktionsliste fuehrt - der Knopf selbst zaehlt nicht. */
function zieleVon(actions) {
  return actions.map((a) => a.id);
}

test('eine offene Aufgabe bietet das Erledigen direkt an, nicht erst nach dem Starten', () => {
  const offen = aktionenBei('open');
  const ids = zieleVon(offen);

  assert.ok(ids.includes('task-detail-finish'),
    `eine offene Aufgabe braucht einen Erledigen-Knopf, gefunden: ${ids.join(', ')}`);

  // DER GEGENFALL GEHOERT DAZU: ohne ihn waere der Test auch dann gruen, wenn
  // das Starten dabei verloren ginge - und das Zwischenstadium ist eine
  // gewollte Angabe, keine Durchgangsstation.
  assert.ok(ids.includes('task-detail-start'),
    `das Starten bleibt daneben stehen, gefunden: ${ids.join(', ')}`);
});

// Bis R19 stand Erledigen VOR Starten, weil "vorn" die Hauptaktion hiess.
// Seit Ulas' Entscheidung (2026-10-16) ist Erledigen der gefuellte
// Primaerknopf, und der steht in jedem Fuss am ENDE (withPrimaryEdit,
// components/detail-view) - Starten ist ein leiser Knopf davor.
test('die Reihenfolge stellt das Erledigen als Hauptaktion hinter das Starten', () => {
  const ids = zieleVon(aktionenBei('open'));
  assert.ok(ids.indexOf('task-detail-finish') > ids.indexOf('task-detail-start'),
    `Erledigen steht hinter Starten, gefunden: ${ids.join(', ')}`);
});

// R19 (Ulas 2026-10-16): Im Aufgaben-Blatt bleibt Erledigen der EINE
// gefuellte Knopf, Bearbeiten tritt zurueck - die benannte Ausnahme von
// "Bearbeiten ist ueberall primaer". Gemessen wird die Option, die die Ansicht
// an openDetailView gibt, und welcher Knopf je Status primaer ist.
/** @returns {any} */
function optionenBei(status, extra = {}) {
  let gesehen = null;
  globalThis.__openDetailView = (options) => { gesehen = options; };
  try {
    openTaskDetail({ task: { ...BASIS, status, ...extra }, currentUserId: 2, edit: { standalone() {} } });
  } finally {
    delete globalThis.__openDetailView;
  }
  return gesehen;
}

test('R19: Erledigen bzw. Wieder oeffnen ist der eine Primaerknopf, Bearbeiten tritt zurueck', () => {
  for (const [status, id] of [['open', 'task-detail-finish'], ['in_progress', 'task-detail-finish'], ['done', 'task-detail-reopen']]) {
    const opts = optionenBei(status);
    assert.equal(opts.keepPrimary, true, `${status}: die Aufgabe behaelt ihren eigenen Primaerknopf`);
    assert.ok(opts.edit, `${status}: Bearbeiten gibt es weiter`);
    const primaries = opts.actions.filter((a) => a.variant === 'primary').map((a) => a.id);
    assert.deepEqual(primaries, [id], `${status}: genau ein Primaerknopf, und zwar ${id}`);
  }
  // Abgelegt gibt es keinen Statusknopf - dann ist Bearbeiten wie ueberall primaer.
  const archived = optionenBei('open', { archived_at: '2026-10-01T10:00:00Z' });
  assert.deepEqual(archived.actions.filter((a) => a.variant === 'primary'), [], 'abgelegt: kein eigener Primaerknopf');
});

test('eine laufende Aufgabe fuehrt weiter genau einen Statusknopf', () => {
  const ids = zieleVon(aktionenBei('in_progress'));
  assert.ok(ids.includes('task-detail-finish'), 'sie laesst sich erledigen');
  assert.ok(!ids.includes('task-detail-start'),
    'ein zweites Starten waere ein Knopf ohne Wirkung');
});

test('eine erledigte Aufgabe bietet nur das Zuruecknehmen an', () => {
  const ids = zieleVon(aktionenBei('done'));
  assert.ok(ids.includes('task-detail-reopen'), 'sie laesst sich wieder oeffnen');
  assert.ok(!ids.includes('task-detail-finish'), 'ein zweites Erledigen gibt es nicht');
  assert.ok(!ids.includes('task-detail-start'), 'und ein Starten erst recht nicht');
});

test('solange ein Statuswechsel laeuft, ist der Nachbarknopf gesperrt', async () => {
  // DER GRUND IST KEIN KOSMETISCHER. `btnLoading()` sperrt nur den angeklickten
  // Knopf, und solange je Status genau einer dastand, war das vollstaendig. Mit
  // Erledigen UND Starten nebeneinander kann jemand auf einer langsamen Leitung
  // beide ausloesen: der erste Aufruf bucht Punkte, schreibt die Erledigung fort
  // und legt bei einer Serie die naechste Instanz an - der zweite liest `done`
  // vor, storniert alles davon und LOESCHT die Folgeinstanz.
  const knoepfe = new Map();
  const machKnopf = (id) => {
    const el = { id, disabled: false, classList: { add() {}, remove() {} } };
    knoepfe.set(id, el);
    return el;
  };
  machKnopf('task-detail-finish');
  machKnopf('task-detail-start');
  const vorherGetElementById = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => knoepfe.get(id) ?? null;

  // Die Antwort haengt, bis wir sie loesen - nur so ist der Zustand WAEHREND
  // des Schreibvorgangs ueberhaupt messbar.
  let loesen;
  globalThis.__apiStub = { patch: () => new Promise((r) => { loesen = r; }) };

  let aktionen = null;
  globalThis.__openDetailView = (options) => { aktionen = options.actions; };
  try {
    openTaskDetail({ task: { ...BASIS, status: 'open' }, currentUserId: 2 });
    const finish = aktionen.find((a) => a.id === 'task-detail-finish');
    const laeuft = finish.onClick({ button: knoepfe.get('task-detail-finish') });

    // NUR der Nachbar wird gemessen. Den gedrueckten sperrt `btnLoading()`, und
    // das ist Bestand aus modal.js, den der Loader stubt - eine Zusicherung
    // darueber maesse hier den Stub, nicht die Sache.
    assert.equal(knoepfe.get('task-detail-start').disabled, true,
      'und der Nachbar ebenso, sonst laufen zwei Schreibvorgaenge gegeneinander');

    loesen({ data: null });
    await laeuft;
  } finally {
    globalThis.document.getElementById = vorherGetElementById;
    delete globalThis.__openDetailView;
    delete globalThis.__apiStub;
  }
});

test('scheitert der Aufruf, ist der Nachbarknopf wieder bedienbar', async () => {
  // Der Gegenfall zum Riegel: eine Sperre, die nach einem Fehlschlag haengen
  // bleibt, macht die Ansicht unbedienbar, ohne dass etwas geschrieben wurde.
  const knoepfe = new Map();
  ['task-detail-finish', 'task-detail-start'].forEach((id) => {
    knoepfe.set(id, { id, disabled: false, classList: { add() {}, remove() {} } });
  });
  const vorherGetElementById = globalThis.document.getElementById;
  globalThis.document.getElementById = (id) => knoepfe.get(id) ?? null;
  globalThis.__apiStub = { patch: () => Promise.reject(new Error('Netzwerk')) };
  globalThis.window = globalThis.window ?? {};
  globalThis.window.yuvomi = { showToast() {} };

  let aktionen = null;
  globalThis.__openDetailView = (options) => { aktionen = options.actions; };
  try {
    openTaskDetail({ task: { ...BASIS, status: 'open' }, currentUserId: 2 });
    await aktionen.find((a) => a.id === 'task-detail-finish')
      .onClick({ button: knoepfe.get('task-detail-finish') });

    assert.equal(knoepfe.get('task-detail-start').disabled, false,
      'nach dem Fehlschlag steht der Nachbar wieder zur Verfuegung');
  } finally {
    globalThis.document.getElementById = vorherGetElementById;
    delete globalThis.__openDetailView;
    delete globalThis.__apiStub;
  }
});

test('eine abgelegte Aufgabe fuehrt gar keine Weiterschaltung', () => {
  // Abgelegt heisst aus dem Lauf genommen, nicht angehalten - ihr Knopf holt
  // zurueck. Ohne diesen Fall koennte der neue Erledigen-Knopf an der
  // Archiv-Bedingung vorbeilaufen, ohne dass es auffaellt.
  const ids = zieleVon(aktionenBei('open', { archived_at: '2026-09-01T10:00:00Z' }));
  assert.ok(!ids.includes('task-detail-finish'), 'kein Erledigen an einer abgelegten Aufgabe');
  assert.ok(!ids.includes('task-detail-start'), 'und kein Starten');
  assert.ok(ids.includes('task-detail-archive'), 'der Zurueckhol-Knopf bleibt');
});

// --------------------------------------------------------------------------
// „Wer hat es erledigt?" im Detail (R9 M1). Mobil hat die Personenwahl ihren
// Platz in der Zeile abgegeben; das Detail ist ihr Tastatur- und Vorleseweg.
// Gemessen wird, WANN die Ansicht sie anbietet, und was ein Eintrag schreibt -
// ein Knopf, den niemand verdrahtet, saehe im Markup aus wie jeder andere.
// --------------------------------------------------------------------------

const ANNA = { id: 1, display_name: 'Anna' };
const BEA = { id: 2, display_name: 'Bea' };

function aktionenMitLeuten(status, users, extra = {}) {
  let gesehen = null;
  globalThis.__openDetailView = (options) => { gesehen = options; };
  try {
    openTaskDetail({ task: { ...BASIS, status, ...extra }, currentUserId: 2, users });
  } finally {
    delete globalThis.__openDetailView;
  }
  return (gesehen?.actions ?? []).map((a) => a.id);
}

test('eine offene Aufgabe im Haushalt mit zwei Menschen fragt im Detail, wer sie erledigt hat', () => {
  const ids = aktionenMitLeuten('open', [ANNA, BEA]);
  assert.ok(ids.includes('task-detail-done-by'),
    `die Personenwahl fehlt im Detail, gefunden: ${ids.join(', ')}`);
  assert.equal(ids.indexOf('task-detail-done-by'), ids.indexOf('task-detail-finish') + 1,
    'sie steht direkt hinter Erledigen - sie ist dessen zweite Antwort');
});

test('die Personenwahl im Detail folgt der Schwelle der Zeile', () => {
  assert.ok(!aktionenMitLeuten('open', [ANNA]).includes('task-detail-done-by'),
    'ein Menue mit einem Eintrag fragt nichts');
  assert.ok(!aktionenMitLeuten('done', [ANNA, BEA]).includes('task-detail-done-by'),
    'an einer erledigten Aufgabe gibt es nichts mehr zu benennen');
  assert.ok(!aktionenMitLeuten('open', [ANNA, BEA], { archived_at: '2026-09-01T10:00:00Z' })
    .includes('task-detail-done-by'), 'und an einer abgelegten auch nicht');
});

// Was ein Eintrag der Personenwahl schreibt, und dass „Erledigt von ..." als erster Eintrag im
// Mehr-Menue die Personen ueber dem Mehr-Knopf oeffnet (R22 D17): test:task-detail-browser.

test('die Leseansicht fuehrt, was die Karte sagt: Zeilen in ihrer Reihenfolge, Faelligkeit und Personen im Kopf', () => {
  const opts = optionenBei('open', {
    priority: 'high', start_date: '2026-11-01', due_date: '2026-11-12', due_time: '18:00', category: 'garden', points: 3, tags: ['a'],
    description: 'x', documents: [{ id: 1, name: 'Zettel', mime_type: 'image/png' }], assigned_users: [{ id: 2, display_name: 'Bea' }], is_recurring: 1,
  });
  const labels = opts.sections.filter((/** @type {any} */ s) => s && (s.node || s.value)).map((/** @type {any} */ s) => s.label);
  assert.deepEqual(labels, ['tasks.statusLabel', 'tasks.priorityLabel', 'tasks.startDateLabel', 'tasks.categoryLabel', 'tasks.pointsLabel', 'tasks.tagsLabel',
    'tasks.subtasksLabel', 'tasks.documentsLabel', 'tasks.descriptionLabel', 'tasks.historySeriesTitle', 'tasks.tapLinkLabel', 'tasks.commentsLabel']);
  assert.ok(opts.head.subtitle, 'die Faelligkeit in den Worten der Liste');
  assert.equal(opts.head.subtitleLabel, 'tasks.dueDateLabel');
  assert.deepEqual(opts.head.people.map((/** @type {any} */ p) => p.display_name), ['Bea']);
});

test('die Leseansicht bezieht ihr Aussehen aus tasks.css - wer sie von aussen oeffnet, braucht das Blatt (#918)', async () => {
  const { eachRule } = await import('./css-rules.js');
  const { readFileSync } = await import('./read-source.js');
  const tasksSheet = readFileSync(new URL('../public/styles/tasks.css', import.meta.url), 'utf8');
  const commentsSheet = readFileSync(new URL('../public/styles/comments.css', import.meta.url), 'utf8');
  // The comment thread is a sheet of its own (#3799); tasks.css brings it along.
  assert.match(tasksSheet, /@import url\('\/styles\/comments\.css'\)/);
  const selectors = [...eachRule(tasksSheet), ...eachRule(commentsSheet)].map((r) => r.selector).join('\n');
  const nodes = optionenBei('open', { priority: 'high', tags: ['a'], description: 'x', documents: [{ id: 1, name: 'Zettel', mime_type: 'image/png' }, { id: 2, name: 'Brief' }] })
    .sections.map((/** @type {any} */ s) => s?.node).filter(Boolean);
  const classes = new Set(nodes.flatMap((/** @type {any} */ n) => [n, ...n.querySelectorAll('*')]).flatMap((/** @type {any} */ n) => n.className.split(/\s+/)).filter(Boolean));
  const styled = [...classes].filter((c) => new RegExp(`\\.${c}(?![\\w-])`).test(selectors));
  assert.ok(styled.length >= 10, `kaum noch etwas aus tasks.css: ${styled.join(', ')}`);
});

test('R18: ein Haken in der Beschreibung quittiert im Tipp, nicht erst nach der Antwort', async () => {
  const g = /** @type {any} */ (globalThis);
  /** @type {any[]} */
  const seen = [];
  const box = { dataset: { mdLine: '0', mdChecked: '0' }, setAttribute() {}, closest: () => null };
  g.__acknowledgeCheckStub = (/** @type {any} */ el, /** @type {any} */ opts) => { seen.push([el === box, opts]); };
  let answer = (/** @type {any} */ _res) => {};
  g.__apiStub = { patch: () => new Promise((r) => { answer = r; }) };
  try {
    const running = detailTest.toggleDescriptionCheck({ id: 7, description: '- [ ] Milch' }, /** @type {any} */ (box));
    assert.deepEqual(seen, [[true, { checked: true }]]);
    answer({ data: { description: '- [x] Milch' } });
    await running;
    assert.equal(seen.length, 1);
  } finally {
    delete g.__acknowledgeCheckStub;
    delete g.__apiStub;
  }
});
