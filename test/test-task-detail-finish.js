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
 * WARUM ALS VERHALTENSTEST UND NICHT ALS TEXTGUARD. `test:detail-view` liest
 * task-detail.ts als Quelltext und haelt fest, dass die Ansicht ueberhaupt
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

const { openTaskDetail, __test: detailTest } = await import('../public/components/task-detail.ts');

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
// detail-view.ts) - Starten ist ein leiser Knopf davor.
test('die Reihenfolge stellt das Erledigen als Hauptaktion hinter das Starten', () => {
  const ids = zieleVon(aktionenBei('open'));
  assert.ok(ids.indexOf('task-detail-finish') > ids.indexOf('task-detail-start'),
    `Erledigen steht hinter Starten, gefunden: ${ids.join(', ')}`);
});

// R19 (Ulas 2026-10-16): Im Aufgaben-Blatt bleibt Erledigen der EINE
// gefuellte Knopf, Bearbeiten tritt zurueck - die benannte Ausnahme von
// "Bearbeiten ist ueberall primaer". Gemessen wird die Option, die die Ansicht
// an openDetailView gibt, und welcher Knopf je Status primaer ist.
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

test('ein Eintrag der Personenwahl erledigt die Aufgabe fuer genau diese Person', async () => {
  // Kleine Knoten statt mini-dom: gemessen wird die Verdrahtung (Ausloeser,
  // Panel, Eintrag), nicht das Rendern.
  const el = (tag) => {
    const node = {
      tag, id: '', className: '', dataset: {}, attrs: {}, children: [], listeners: {}, disabled: false,
      classList: { list: new Set(), add(...c) { c.forEach((x) => this.list.add(x)); }, remove() {} },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      append(...n) { this.children.push(...n); },
      appendChild(n) { this.children.push(n); return n; },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      set textContent(v) { this._text = v; },
      get textContent() { return this._text ?? ''; },
    };
    return node;
  };
  const footer = el('div');
  const button = el('button');
  button.id = 'task-detail-done-by';
  button.parentElement = footer;
  let panel = null;
  button.after = (node) => { panel = node; };
  const vorher = { createElement: globalThis.document.createElement, getElementById: globalThis.document.getElementById };
  globalThis.document.getElementById = (id) => (id === button.id ? button : null);
  let geschrieben = null;
  globalThis.__apiStub = { patch: async (url, body) => { geschrieben = { url, body }; return { data: null }; } };
  globalThis.window = globalThis.window ?? {};
  globalThis.window.yuvomi = { showToast() {} };
  const pane = { querySelector: (sel) => (sel === '#task-detail-done-by' ? button : null) };

  let aktionen = null;
  // Die Abschnitte baut die Ansicht noch mit mini-dom; erst danach - wenn sie
  // die Aktionen abgibt - gelten die kleinen Knoten, die ihre Listener merken.
  globalThis.__openDetailView = (options) => {
    aktionen = options.actions;
    globalThis.document.createElement = (tag) => el(tag);
  };
  try {
    openTaskDetail({ task: { ...BASIS, status: 'open' }, currentUserId: 2, users: [ANNA, BEA], pane });
    assert.ok(aktionen.some((a) => a.id === 'task-detail-done-by'));
    assert.equal(button.getAttribute('aria-haspopup'), 'menu', 'der Ausloeser kuendigt ein Menue an');
    assert.ok(panel, 'das Menue wurde neben den Ausloeser gehaengt');
    assert.equal(button.getAttribute('popovertarget'), panel.id, 'und der Ausloeser oeffnet genau dieses');
    assert.match(button.getAttribute('aria-label'), /Tisch decken|doneByPick/, 'sein Name nennt die Aufgabe');
    const bea = panel.children.find((item) => item.dataset.id === String(BEA.id));
    assert.ok(bea, 'jede Person steht als Eintrag im Menue');
    await bea.listeners.click[0]();
    assert.deepEqual(geschrieben, { url: '/tasks/7/status', body: { status: 'done', done_by_user_id: BEA.id } },
      'der Eintrag erledigt fuer die gewaehlte Person, nicht fuer die angemeldete');
  } finally {
    globalThis.document.createElement = vorher.createElement;
    globalThis.document.getElementById = vorher.getElementById;
    delete globalThis.__openDetailView;
    delete globalThis.__apiStub;
  }
});

// R22 D17 (Critique 2026-10-22, a2 P3): der Personenknopf stand als Icon ohne
// Wort hinter dem Primaerknopf „Erledigen". Er steht jetzt als erster Eintrag
// MIT Wort im Mehr-Menue des Fusses, und die Personen gehen ueber dem
// Mehr-Knopf auf - nicht am verborgenen Personenknopf (Rechteck 0/0).
test('R22 D17: „Erledigt von ..." steht im Mehr-Menue und oeffnet die Personen ueber dem Mehr-Knopf', () => {
  const node = (id = '') => ({
    id, dataset: {}, attrs: {}, children: [], listeners: {}, disabled: false, parentElement: null,
    classList: { list: new Set(), add(...c) { c.forEach((x) => this.list.add(x)); }, contains(c) { return this.list.has(c); } },
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
    append(...n) { this.children.push(...n); }, appendChild(n) { this.children.push(n); return n; },
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
    querySelector() { return null; }, set textContent(v) { this._text = v; }, get textContent() { return this._text ?? ''; },
  });
  const footer = { dataset: {}, addEventListener() {} };
  const more = node('task-detail-more');
  more.parentElement = footer;
  more.getBoundingClientRect = () => ({ left: 700, top: 740, right: 744, bottom: 784 });
  let menu = null;
  more.after = (n) => { menu = n; };
  const doer = node('task-detail-done-by');
  doer.setAttribute('popovertarget', 'task-detail-doer-7');
  const start = node('task-detail-start');
  const people = { dataset: {}, opened: 0, matches: () => false, showPopover() { this.opened += 1; this.at = { ...this.dataset }; } };
  const byId = { '#task-detail-more': more, '#task-detail-done-by': doer, '#task-detail-start': start };
  const pane = { querySelector: (sel) => byId[sel] ?? null };
  const vorher = { createElement: globalThis.document.createElement, getElementById: globalThis.document.getElementById };
  globalThis.document.createElement = () => node();
  globalThis.document.getElementById = (id) => (id === 'task-detail-doer-7' ? people : null);
  let gestartet = 0;
  start.click = () => { gestartet += 1; };
  try {
    detailTest.wireDetailMoreMenu({ id: 7, title: 'Tisch decken' }, [detailTest.DOER_BUTTON_ID, 'task-detail-start'], pane);
    assert.ok(menu, 'das Mehr-Menue wurde gebaut');
    const [first, second] = menu.children;
    assert.match(first.children[1].textContent, /tasks\.doneByMenuItem|Erledigt von/, 'der erste Eintrag traegt das Wort');
    assert.equal(first.children[0].dataset.lucide, 'user-round-check');
    assert.ok(doer.classList.contains('task-detail__overflow'), 'der Icon-Knopf im Fuss tritt zurueck');
    first.listeners.click[0]();
    assert.equal(people.opened, 1, 'der Eintrag oeffnet die Personen');
    assert.deepEqual(people.at, { anchorX: '700', anchorY: '736', anchorAbove: '' }, 'ueber dem Mehr-Knopf, an seiner Anfangskante');
    second.listeners.click[0]();
    assert.equal(gestartet, 1, 'die uebrigen Eintraege loesen weiter ihren Knopf aus');
  } finally {
    globalThis.document.createElement = vorher.createElement;
    globalThis.document.getElementById = vorher.getElementById;
  }
});
