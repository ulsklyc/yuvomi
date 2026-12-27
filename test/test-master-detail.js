/**
 * Tests: Liste + Detail - der geteilte Baustein des Breitenregimes
 * Modul: /public/utils/master-detail.ts (DESIGN.md, "Die Breitenregel")
 *
 * VERHALTENSTEST, KEIN TEXTGUARD. Der Baustein verspricht eine Bedienung -
 * Auswahl in der Adresse, Zurueck-Taste, Pfeiltasten, Enter/Esc, Leerzustand,
 * und unter der Schwelle den bisherigen Weg -, und ein Guard, der im Quelltext
 * nach `ArrowDown` oder `pushState` sucht, bliebe gruen, sobald der Handler
 * danebenliegt. Die Suite faehrt die echten Funktionen auf dem kleinsten DOM
 * (test/master-detail-dom.js). Was dabei ZU SEHEN ist, misst die Kaskade am gezeichneten Markup (css-cascade.js);
 * Spalten und Listenbahn haelt PAGE-019 in test:frontend-audit.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installMiniDom } from './mini-dom.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml, px, splitTop } from './css-cascade.js';
import { color } from './css-color.js';
import { appCss, flat, live, masters, nameOf, snapshot } from './drawn-app.js';
import { FakeDocument } from './fake-dom.js';
import { El, Node, key } from './master-detail-dom.js';
import { taskRow } from './tasks-harness.js';

// Die Kaskade am gezeichneten Markup: jede Liste + Detail, die die Abzuege des Seiten-Golden-Masters tragen.
const css = appCss('detail-view.css');
const state = snapshot();
/** Ein Laptop mit Spalte; die Breite der Detailspalte ist die bei 1280 gemessene. */
const WIDE = { ...DESKTOP, containers: { 'module-surface': 1060, 'detail-pane': 552, 'page-head': 1060, 'tasks-page': 1060, 'cal-page': 1060 } };
/** @type {any[]} */
const drawn = await masters(() => true);
const splits = drawn.filter((m) => m.width === 1280)
  .flatMap((m) => m.root.querySelectorAll('.split-view').map((/** @type {any} */ split) => ({ key: `${m.page}/${m.state}`, sheet: m.sheet, split })));
/** @param {string} key @returns {any} */
const splitOf = (key) => splits.find((s) => s.key === key)?.split;

// ── Globale Umgebung: Adresse, History, Rechnung ─────────────────────────

/** @type {any[]} */
const historyLog = [];
function setUrl(path) {
  const url = new URL(path, 'http://yuvomi.test');
  global.location = { href: url.href, pathname: url.pathname, search: url.search, hash: url.hash };
}
global.history = {
  state: null,
  pushState(state, _t, path) { historyLog.push(['push', path]); this.state = state; setUrl(path); },
  replaceState(state, _t, path) { historyLog.push(['replace', path]); this.state = state; setUrl(path); },
};
global.document = { activeElement: null };
global.window = {};
global.CSS = { escape: (s) => String(s) };
global.getComputedStyle = (node) => ({ display: node.display });

const md = await import('../public/utils/master-detail.ts');

/**
 * Eine Seite mit fuenf Zeilen, die dritte ausgeblendet (Filter). Jede Zeile
 * traegt ihren Fokus-Knopf `[data-md-focus]` und daneben ein Kaestchen -
 * das Ziel, auf dem Pfeiltasten NICHT die Auswahl bewegen duerfen.
 * @returns {any}
 */
function makePage({ split = true, path = '/contacts' } = {}) {
  setUrl(path);
  historyLog.length = 0;
  document.activeElement = null;
  const root = new Node('split-view');
  const list = new Node('split-view__list');
  const detail = new Node('split-view__detail');
  detail.display = split ? 'flex' : 'none';
  const empty = new Node('split-view__empty', { 'data-md-empty': '' });
  const body = new Node('split-view__detail-body', { 'data-md-body': '' });
  body.hidden = true;
  detail.append(empty, body);
  const rows = [];
  for (const id of ['1', '2', '3', '4', '5']) {
    const row = new Node('list-row', { 'data-md-id': id });
    const main = new Node('list-row__main', { 'data-md-focus': '' });
    const check = new Node('list-row__check');
    row.append(main, check);
    rows.push(row);
    list.append(row);
  }
  rows[2].hidden = true;
  root.append(list, detail);
  const calls = { render: [], narrow: [], enter: [] };
  const page = {
    root, list, detail, empty, body, rows, calls,
    focusOf: (i) => rows[i].children[0],
    checkOf: (i) => rows[i].children[1],
    setSplit(on) { detail.display = on ? 'flex' : 'none'; },
  };
  // Die Vorwahl (opts.preselect, Standard an) ist hier AUS: diese Tests
  // pruefen, was ein Klick und eine Taste von einem leeren Anfang aus tun.
  // Die Vorwahl selbst pruefen die Tests unter „Vorwahl" mit `preselect: true`.
  page.mount = (opts = {}) => md.mountMasterDetail({
    root,
    preselect: false,
    renderDetail: (id, into) => { calls.render.push(id); into.content = [`detail:${id}`]; },
    openNarrow: (id) => calls.narrow.push(id),
    onEnter: (id) => calls.enter.push(id),
    ...opts,
  });
  return page;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ── Klick: in der Spalte auswaehlen, darunter der bisherige Weg ───────────

test('in der Spalte waehlt ein Klick aus: Markierung, Adresse, Detail statt Leerzustand', async () => {
  const p = makePage();
  const handle = p.mount();
  assert.equal(p.empty.hidden, false, 'ohne Auswahl steht der Leerzustand');
  handle.open('2');
  await tick();
  assert.deepEqual(p.calls.render, ['2']);
  assert.deepEqual(p.calls.narrow, [], 'in der Spalte oeffnet kein Modal');
  assert.equal(p.rows[1].classList.contains('is-selected'), true);
  assert.equal(p.focusOf(1).getAttribute('aria-current'), 'true', 'der Screenreader hoert, welche Zeile rechts steht');
  assert.equal(location.search, '?open=2');
  assert.deepEqual(historyLog, [['push', '/contacts?open=2']], 'ein Klick ist ein Schritt fuer die Zurueck-Taste');
  assert.equal(p.empty.hidden, true);
  assert.equal(p.body.hidden, false);
  handle.open('4');
  await tick();
  assert.equal(p.rows[1].classList.contains('is-selected'), false, 'die alte Markierung geht');
  assert.equal(p.focusOf(1).getAttribute('aria-current'), null);
  handle.destroy();
});

test('unter der Schwelle oeffnet ein Klick den bisherigen Weg und laesst die Adresse stehen', () => {
  const p = makePage({ split: false });
  const handle = p.mount();
  handle.open('2', p.focusOf(1));
  assert.deepEqual(p.calls.narrow, ['2']);
  assert.deepEqual(p.calls.render, []);
  assert.deepEqual(historyLog, [], 'das Modal fuehrt seinen eigenen History-Marker (overlay-history)');
  assert.equal(p.rows[1].classList.contains('is-selected'), false);
  handle.destroy();
});

test('unter der Schwelle mit gemerkter Auswahl: ein anderer Eintrag uebernimmt Auswahl und Adresse', () => {
  // Auswahl A (Spalte oder Deep-Link), dann schmal, dann B antippen: das Blatt
  // zeigt B. Blieben Auswahl und `?open=` bei A, nennte die Adresse den
  // falschen Eintrag, und beim Verbreitern stuende A in der Spalte. Gilt fuer
  // Seiten, deren Adresse auch schmal ein Blatt oeffnet (`deepLinkNarrow`).
  const p = makePage({ path: '/contacts?open=2', split: false });
  const handle = p.mount({ deepLinkNarrow: true });
  assert.equal(handle.selectedId(), '2');
  historyLog.length = 0;
  handle.open('4', p.focusOf(3));
  assert.deepEqual(p.calls.narrow, ['2', '4'], 'der Deep-Link oeffnete schmal sein Blatt, dann der Klick das naechste');
  assert.equal(handle.selectedId(), '4', 'die Auswahl folgt dem geoeffneten Eintrag');
  assert.equal(location.search, '?open=4', 'die Adresse ebenso');
  assert.deepEqual(historyLog, [['replace', '/contacts?open=4']],
    'ersetzt, nicht gestapelt: das Blatt fuehrt seinen eigenen Zurueck-Schritt');
  handle.open('4', p.focusOf(3));
  assert.equal(historyLog.length, 1, 'derselbe Eintrag noch einmal schreibt nichts');
  handle.destroy();

  // Ohne gemerkte Auswahl bleibt es beim bisherigen Weg: die Adresse ruht.
  const q = makePage({ split: false });
  const h2 = q.mount({ deepLinkNarrow: true });
  h2.open('4', q.focusOf(3));
  assert.equal(h2.selectedId(), null);
  assert.deepEqual(historyLog, []);
  h2.destroy();

  // Inventar oeffnet schmal ebenfalls ein BLATT, loest den Deep-Link dort aber
  // nicht ein (`deepLinkNarrow` aus). Die Wanderung haengt am Blatt, nicht am
  // Deep-Link: sonst stuende nach dem Verbreitern A in der Spalte und B's
  // Blatt darueber.
  const inv = makePage({ path: '/inventory?open=2', split: false });
  const h4 = inv.mount();
  historyLog.length = 0;
  h4.open('4', inv.focusOf(3));
  assert.equal(h4.selectedId(), '4', 'Blatt ohne deepLinkNarrow: die Auswahl folgt');
  assert.deepEqual(historyLog, [['replace', '/inventory?open=4']]);
  h4.destroy();

  // Ein Akkordeon (Rezepte, `narrow: 'accordion'`) schreibt unter der Schwelle
  // nie eine Adresse - dort ist `?open=` nur der Einstieg, und mehrere Eintraege
  // stehen gleichzeitig offen (CI an #1477, test-recipes-fab-dock).
  const r = makePage({ path: '/recipes?open=2', split: false });
  const h3 = r.mount({ narrow: 'accordion' });
  historyLog.length = 0;
  h3.open('4', r.focusOf(3));
  assert.deepEqual(r.calls.narrow, ['4']);
  assert.equal(location.search, '?open=2', 'das Akkordeon schreibt keine Adresse');
  assert.deepEqual(historyLog, []);
  h3.destroy();
});

test('andere Adress-Parameter bleiben stehen', () => {
  const p = makePage({ path: '/tasks?view=list' });
  const handle = p.mount();
  handle.open('5');
  assert.equal(location.search, '?view=list&open=5');
  handle.clear();
  assert.equal(location.search, '?view=list');
  handle.destroy();
});

// ── Tastatur ─────────────────────────────────────────────────────────────

test('Pfeil runter/hoch bewegt Auswahl und Fokus, ueberspringt Ausgeblendetes, ersetzt statt zu stapeln', () => {
  const p = makePage();
  const handle = p.mount();
  handle.open('2');
  historyLog.length = 0;
  p.focusOf(1).focus();
  assert.equal(key(p.focusOf(1), 'ArrowDown'), true);
  assert.equal(handle.selectedId(), '4', 'Zeile 3 ist ausgeblendet und wird uebersprungen');
  assert.equal(document.activeElement, p.focusOf(3), 'der Fokus wandert mit');
  assert.equal(key(p.focusOf(3), 'ArrowUp'), true);
  assert.equal(handle.selectedId(), '2');
  assert.deepEqual(historyLog.map(([mode]) => mode), ['replace', 'replace'],
    'wer durch zwanzig Zeilen blaettert, will nicht zwanzigmal zurueck');
  key(p.focusOf(1), 'End');
  assert.equal(handle.selectedId(), '5');
  key(p.focusOf(4), 'Home');
  assert.equal(handle.selectedId(), '1');
  handle.destroy();
});

test('der erste Pfeil ohne Auswahl waehlt die fokussierte Zeile, nicht erst die naechste', () => {
  // Wie in Mail: wer per Tab in die Liste kommt, steht auf der ersten Zeile,
  // ohne dass etwas gewaehlt ist. Der erste Pfeil waehlte bis 2026-09-26 die
  // NAECHSTE Zeile - die fokussierte war nur ueber den Umweg Pfeil hoch zu
  // erreichen, und rechts stand nie, worauf der Fokus gerade lag (R4, #1477).
  const p = makePage();
  const handle = p.mount();
  historyLog.length = 0;
  p.focusOf(0).focus();
  assert.equal(key(p.focusOf(0), 'ArrowDown'), true);
  assert.equal(handle.selectedId(), '1', 'der erste Pfeil ist an der fokussierten Zeile vorbeigesprungen');
  assert.equal(document.activeElement, p.focusOf(0));
  assert.deepEqual(historyLog.map(([mode]) => mode), ['push'], 'die erste Auswahl ist ein Schritt fuer die Zurueck-Taste');
  assert.equal(key(p.focusOf(0), 'ArrowDown'), true);
  assert.equal(handle.selectedId(), '2', 'ab jetzt bewegt der Pfeil die Auswahl');
  handle.clear();
  assert.equal(key(p.focusOf(3), 'ArrowUp'), true);
  assert.equal(handle.selectedId(), '4', 'auch Pfeil hoch nimmt zuerst die fokussierte Zeile');
  handle.clear();
  assert.equal(key(p.focusOf(1), 'End'), true);
  assert.equal(handle.selectedId(), '5', 'Pos1/Ende springen weiter an die Enden');
  handle.destroy();
});

test('Pfeile aus einem Bedienelement IN der Zeile gehoeren dem Element, und unter der Schwelle gar nichts', () => {
  const p = makePage();
  const handle = p.mount();
  handle.open('2');
  assert.equal(key(p.checkOf(1), 'ArrowDown'), false);
  assert.equal(handle.selectedId(), '2');
  p.setSplit(false);
  assert.equal(key(p.focusOf(1), 'ArrowDown'), false, 'ohne Spalte bleibt die Taste beim Browser');
  assert.equal(handle.selectedId(), '2');
  handle.destroy();
});

test('Enter auf der gewaehlten Zeile oeffnet, Esc in der Liste hebt die Auswahl auf', () => {
  const p = makePage();
  const handle = p.mount();
  handle.open('4');
  assert.equal(key(p.focusOf(3), 'Enter'), true);
  assert.deepEqual(p.calls.enter, ['4']);
  // Enter auf einer ANDEREN Zeile ist deren Klick - das faengt der Baustein nicht ab.
  assert.equal(key(p.focusOf(0), 'Enter'), false);
  historyLog.length = 0;
  assert.equal(key(p.focusOf(3), 'Escape'), true);
  assert.equal(handle.selectedId(), null);
  assert.equal(p.empty.hidden, false, 'der Leerzustand kommt zurueck');
  assert.deepEqual(historyLog, [['replace', '/contacts']]);
  handle.destroy();
});

test('Esc im Detail fuehrt zur Zeile zurueck und behaelt die Auswahl', () => {
  const p = makePage();
  const handle = p.mount();
  handle.open('4');
  const inner = new Node('btn');
  p.body.append(inner);
  assert.equal(key(inner, 'Escape'), true);
  assert.equal(document.activeElement, p.focusOf(3));
  assert.equal(handle.selectedId(), '4');
  // Hat ein Menue im Detail Esc schon verbraucht, bleibt der Fokus dort.
  document.activeElement = inner;
  key(inner, 'Escape', { defaultPrevented: true });
  assert.equal(document.activeElement, inner);
  handle.destroy();
});

test('R24 G5 P2-5: Esc in einem offenen Menue im Detail gehoert dem Menue', () => {
  // Der Browser schliesst ein Popover erst NACH keydown, und nur ohne
  // preventDefault() - also darf die Spalte Esc dort nicht verbrauchen.
  const p = makePage();
  const handle = p.mount();
  handle.open('4');
  const panel = new Node('popover-menu', { popover: 'auto' });
  const item = new Node('popover-menu__item');
  panel.append(item);
  const trigger = new Node('popover-menu__trigger', { 'aria-haspopup': 'menu', 'aria-expanded': 'true' });
  p.body.append(panel, trigger);
  for (const target of [item, trigger]) {
    document.activeElement = target;
    assert.equal(key(target, 'Escape'), false, 'Esc wurde verbraucht - das Menue bleibt offen');
    assert.equal(document.activeElement, target, 'der Fokus sprang aus dem Menue in die Liste');
  }
  // Ein geschlossenes Menue (Ausloeser ohne aria-expanded) gibt Esc wieder frei.
  trigger.setAttribute('aria-expanded', 'false');
  assert.equal(key(trigger, 'Escape'), true);
  assert.equal(document.activeElement, p.focusOf(3));
  handle.destroy();
});

// ── Renderer, Deep-Link, Zurueck-Taste ───────────────────────────────────

test('meldet der Renderer eine unbekannte ID, faellt die Auswahl auf den Leerzustand', async () => {
  const p = makePage();
  const handle = p.mount({ renderDetail: () => false });
  handle.open('2');
  await tick();
  assert.equal(handle.selectedId(), null);
  assert.equal(p.empty.hidden, false);
  assert.equal(location.search, '', 'keine Adresse, die auf nichts zeigt');
  handle.destroy();
});

test('wirft der Renderer (Netz, 500), bleibt die Auswahl und die Spalte bietet Erneut versuchen', async () => {
  // Vertrag: `false` heisst „gibt es nicht (mehr)" - dann Leerzustand und die
  // Adresse geht. Ein Fehler ist voruebergehend: eine Zeitueberschreitung darf
  // weder die Auswahl noch den Link wegwerfen.
  const saved = global.document;
  const restore = installMiniDom();
  const handlers = [];
  const make = global.document.createElement;
  global.document.createElement = (tag) => {
    const el = make(tag);
    el.addEventListener = (type, h) => handlers.push({ type, h, el });
    return el;
  };
  global.document.activeElement = null;
  try {
    const p = makePage();
    let fail = true;
    const handle = p.mount({
      renderDetail: async (id, into) => {
        p.calls.render.push(id);
        if (fail) throw Object.assign(new Error('Server'), { status: 500 });
        into.replaceChildren();
        into.content = [`detail:${id}`];
        return undefined;
      },
    });
    handle.open('2');
    await tick();
    assert.equal(handle.selectedId(), '2', 'die Auswahl bleibt');
    assert.equal(location.search, '?open=2', 'der Link bleibt');
    assert.equal(p.rows[1].classList.contains('is-selected'), true);
    assert.equal(p.empty.hidden, true, 'kein Leerzustand - der behauptete, es gaebe nichts');
    assert.equal(p.body.hidden, false);
    assert.equal(p.body.inert, false, 'der Fehlerzustand ist bedienbar');
    const box = p.body.children[0];
    assert.match(box?.outerHTML ?? '', /empty-state--error|variant-error|error/, 'die Spalte zeigt einen Fehlerzustand');
    assert.match(box.outerHTML, /HTTP 500/, 'mit dem Statuscode als technische Zeile');
    const retry = handlers.find((x) => x.type === 'click');
    assert.ok(retry, 'mit einem Weg zurueck: Erneut versuchen');
    fail = false;
    retry.h();
    await tick();
    assert.deepEqual(p.calls.render, ['2', '2'], 'Erneut versuchen zeichnet dieselbe Auswahl noch einmal');
    assert.deepEqual(p.body.content, ['detail:2']);
    handle.destroy();
  } finally {
    restore();
    global.document = saved;
  }
});

test('eine ueberholte, langsame Antwort raeumt die neuere Auswahl nicht ab', async () => {
  const p = makePage();
  let release;
  const slow = new Promise((r) => { release = r; });
  const handle = p.mount({
    renderDetail: (id) => (id === '1' ? slow.then(() => false) : undefined),
  });
  handle.open('1');
  handle.open('2');
  release();
  await tick();
  await tick();
  assert.equal(handle.selectedId(), '2');
  assert.equal(p.empty.hidden, true);
  handle.destroy();
});

test('waehrend ein langsamer Renderer laedt, ist der alte Eintrag nicht mehr bedienbar', async () => {
  // Inventar laedt den Verlauf, bevor es zeichnet. Bis dahin stand der
  // vorige Gegenstand samt Bearbeiten/Loeschen klickbar neben der neuen
  // Markierung - ein Klick traf den falschen.
  const p = makePage();
  const pending = new Map();
  const handle = p.mount({
    renderDetail: (id, into) => new Promise((resolve) => {
      pending.set(id, () => { into.content = [`detail:${id}`]; resolve(); });
    }),
  });
  handle.open('1');
  pending.get('1')();
  await tick();
  assert.equal(p.body.inert, false, 'fertig gezeichnet: bedienbar');
  assert.equal(p.body.getAttribute('aria-busy'), null);
  handle.open('2');
  assert.deepEqual(p.body.content, ['detail:1'], 'der alte Inhalt steht noch (kein Flackern) ...');
  assert.equal(p.body.inert, true, '... aber er nimmt keine Klicks und keinen Fokus mehr');
  assert.equal(p.body.getAttribute('aria-busy'), 'true', 'und der Screenreader hoert, dass geladen wird');
  handle.open('4');
  pending.get('2')();
  await tick();
  assert.equal(p.body.inert, true, 'eine ueberholte Antwort gibt die Spalte nicht frei');
  pending.get('4')();
  await tick();
  assert.equal(p.body.inert, false);
  assert.equal(p.body.getAttribute('aria-busy'), null);
  handle.open('5');
  handle.clear();
  assert.equal(p.body.inert, false, 'der Leerzustand ist nie gesperrt');
  handle.destroy();
});

test('Deep-Link: ?open= waehlt in der Spalte ohne History-Eintrag; darunter nur auf Wunsch', () => {
  let p = makePage({ path: '/contacts?open=4' });
  let handle = p.mount();
  assert.equal(handle.selectedId(), '4');
  assert.deepEqual(p.calls.render, ['4']);
  assert.deepEqual(historyLog, [], 'der Aufbau schreibt keine Geschichte');
  handle.destroy();

  p = makePage({ path: '/contacts?open=4', split: false });
  handle = p.mount();
  assert.deepEqual(p.calls.narrow, [], 'ein Modal beim Seitenaufbau oeffnet nur, wer es verlangt');
  handle.destroy();

  p = makePage({ path: '/contacts?open=4', split: false });
  handle = p.mount({ deepLinkNarrow: true });
  assert.deepEqual(p.calls.narrow, ['4']);
  handle.destroy();
});

test('Zurueck/Vor innerhalb der Seite loest der Baustein, nicht der Router', () => {
  const p = makePage();
  const handle = p.mount();
  handle.open('2');
  setUrl('/contacts');
  assert.equal(md.handleMasterDetailPopstate(), true, 'dieselbe Seite: kein Neuzeichnen');
  assert.equal(handle.selectedId(), null);
  setUrl('/contacts?open=5');
  assert.equal(md.handleMasterDetailPopstate(), true);
  assert.equal(handle.selectedId(), '5');
  setUrl('/tasks');
  assert.equal(md.handleMasterDetailPopstate(), false, 'eine andere Seite gehoert dem Router');
  p.root.isConnected = false;
  setUrl('/contacts');
  assert.equal(md.handleMasterDetailPopstate(), false, 'eine abgeraeumte Seite haelt die Geste nicht fest');
  assert.equal(md.handleMasterDetailPopstate(), false, 'und sie ist danach abgemeldet');
});

test('Zurueck/Vor unter der Schwelle: mit deepLinkNarrow oeffnet die Adresse den bisherigen Weg', () => {
  // Deep-Link oeffnet das Blatt, Zurueck schliesst es und verlaesst den
  // Eintrag, Vor kehrt auf `?open=4` zurueck. Ohne Oeffnen zeigte die Adresse
  // einen Kontakt, und der Bildschirm zeigte die Liste.
  let p = makePage({ split: false });
  let handle = p.mount({ deepLinkNarrow: true });
  setUrl('/contacts?open=4');
  assert.equal(md.handleMasterDetailPopstate(), true);
  assert.deepEqual(p.calls.narrow, ['4'], 'Vor auf einen Eintrag oeffnet ihn wie der Deep-Link beim Laden');
  assert.deepEqual(historyLog, [], 'die Geste schreibt keine Geschichte');
  assert.equal(handle.selectedId(), '4');
  setUrl('/contacts');
  assert.equal(md.handleMasterDetailPopstate(), true);
  assert.deepEqual(p.calls.narrow, ['4'], 'ohne ?open= oeffnet nichts');
  handle.destroy();

  // Ohne den Wunsch bleibt es beim Merken - kein Modal aus einer Geste, die
  // niemand dafuer gemacht hat.
  p = makePage({ split: false });
  handle = p.mount();
  setUrl('/contacts?open=4');
  assert.equal(md.handleMasterDetailPopstate(), true);
  assert.deepEqual(p.calls.narrow, []);
  assert.equal(handle.selectedId(), '4');
  handle.destroy();
});

test('openNarrow bekommt ein Signal: es bricht ab, sobald die Auswahl, die Darstellung oder die Seite wechselt', () => {
  // Aufgaben laden das Blatt erst (zwei Anfragen). Geht der Nutzer in der
  // Zeit zurueck, wird das Fenster breit oder die Seite verlassen, darf die
  // Fortsetzung kein altes Blatt mehr ueber die neue Lage legen.
  const observers = [];
  global.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} };
  try {
    const p = makePage({ split: false });
    const signals = [];
    const handle = p.mount({ deepLinkNarrow: true, openNarrow: (id, _t, ctx) => { p.calls.narrow.push(id); signals.push(ctx?.signal); } });
    handle.open('1');
    assert.ok(signals[0] instanceof AbortSignal, 'ein Signal je Oeffnen');
    handle.open('2');
    assert.equal(signals[0].aborted, true, 'ein neues Oeffnen ueberholt das alte');
    assert.equal(signals[1].aborted, false);
    setUrl('/contacts?open=4');
    md.handleMasterDetailPopstate();
    assert.equal(signals[1].aborted, true, 'Vor/Zurueck ueberholt es');
    setUrl('/contacts');
    md.handleMasterDetailPopstate();
    assert.equal(signals[2].aborted, true, 'auch Zurueck ohne neuen Eintrag');
    handle.open('5');
    p.setSplit(true);
    for (const o of observers) o.cb();
    assert.equal(signals[3].aborted, true, 'breiter gezogen: die Spalte zeigt es, kein Blatt mehr');
    p.setSplit(false);
    for (const o of observers) o.cb();
    handle.open('1');
    handle.destroy();
    assert.equal(signals[4].aborted, true, 'die Seite ist weg');
  } finally {
    delete global.ResizeObserver;
  }
});

test('Deep-Link unter der Schwelle merkt die Auswahl: wird das Fenster breiter, steht das Detail', () => {
  const observers = [];
  global.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} };
  try {
    const p = makePage({ path: '/contacts?open=4', split: false });
    const handle = p.mount({ deepLinkNarrow: true });
    assert.deepEqual(p.calls.narrow, ['4']);
    assert.equal(handle.selectedId(), '4', 'die Adresse nennt eine Auswahl, also kennt der Baustein sie');
    p.setSplit(true);
    for (const o of observers) o.cb();
    assert.deepEqual(p.calls.render, ['4'], 'breiter gezogen: die Spalte zeichnet den Eintrag aus der Adresse');
    assert.equal(p.rows[3].classList.contains('is-selected'), true);
    assert.equal(p.empty.hidden, true, 'kein Leerzustand neben ?open=4');
    handle.destroy();
  } finally {
    delete global.ResizeObserver;
  }
});

test('onModeChange: beim Wechsel der Darstellung fragt der Baustein das Modul, BEVOR er zeichnet', () => {
  // Inventar: unter der Schwelle steht die Kategorien-Startseite, die Zeile
  // des Gegenstands aus `?open=` gibt es dort nicht. Beim Breiterwerden muss
  // das Modul sie erst zeigen koennen - sonst malt die Spalte ein Detail ohne
  // Zeile, und der naechste refresh() raeumt Auswahl und Adresse ab.
  const observers = [];
  global.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} };
  try {
    const p = makePage({ path: '/inventory?open=6', split: false });
    const seen = [];
    const handle = p.mount({
      onModeChange: ({ split, selectedId }) => {
        seen.push([split, selectedId, p.calls.render.length]);
        if (split) {
          const row = new Node('list-row', { 'data-md-id': '6' });
          row.append(new Node('list-row__main', { 'data-md-focus': '' }));
          p.list.append(row);
        }
      },
    });
    for (const o of observers) o.cb(); // der erste Aufruf nach observe(): kein Wechsel
    assert.deepEqual(seen, [], 'ohne Wechsel kein Aufruf');
    p.setSplit(true);
    for (const o of observers) o.cb();
    assert.deepEqual(seen, [[true, '6', 0]], 'das Modul hoert den Wechsel samt Auswahl, vor dem Zeichnen');
    assert.deepEqual(p.calls.render, ['6']);
    assert.equal(p.list.children.at(-1).classList.contains('is-selected'), true, 'die gezeigte Zeile ist markiert');
    p.setSplit(false);
    for (const o of observers) o.cb();
    assert.deepEqual(seen.at(-1), [false, '6', 1], 'auch schmaler wird gemeldet');
    handle.destroy();
  } finally {
    delete global.ResizeObserver;
  }
});

test('Zurueck/Vor mit einem anderen Parameter als der Auswahl gehoert dem Router', () => {
  // Aufgaben: `?view=list|kanban|history`. Aendert Zurueck die Ansicht, muss
  // die Seite neu zeichnen - sonst zeigt die Adresse die Liste und der
  // Bildschirm das Brett.
  const p = makePage({ path: '/tasks?view=list' });
  const handle = p.mount();
  handle.open('2');
  assert.equal(location.search, '?view=list&open=2');
  setUrl('/tasks?view=list');
  assert.equal(md.handleMasterDetailPopstate(), true, 'nur die Auswahl hat sich geaendert: der Baustein');
  assert.equal(handle.selectedId(), null);
  setUrl('/tasks?view=kanban&open=2');
  assert.equal(md.handleMasterDetailPopstate(), false, 'die Ansicht hat sich geaendert: der Router zeichnet neu');
  assert.equal(handle.selectedId(), null, 'und der Baustein greift der neuen Seite nicht vor');
  setUrl('/tasks?view=list#x');
  assert.equal(md.handleMasterDetailPopstate(), false, 'auch ein anderer Anker ist nicht die Auswahl');
  handle.destroy();
});

test('refresh(): verschwindet die gewaehlte Zeile (geloescht, weggefiltert), kommt der Leerzustand', () => {
  const p = makePage();
  const handle = p.mount();
  handle.open('4');
  p.list.children.splice(3, 1);
  handle.refresh();
  assert.equal(handle.selectedId(), null);
  assert.equal(p.empty.hidden, false);
  handle.destroy();
});

test('das Router-Signal baut ab: danach haelt keine Instanz mehr die Zurueck-Taste', () => {
  const p = makePage();
  const controller = new AbortController();
  p.mount({ signal: controller.signal });
  controller.abort();
  assert.equal(md.handleMasterDetailPopstate(), false);
});

test('abgehaengte Wurzel oder abgebrochenes Signal: kein Einhaengen, die lebende Instanz bleibt', () => {
  // Ein spaeter Neuaufbau (Wiederholen nach Ladefehler) gegen einen Baum, den
  // der Router schon weggeraeumt hat, ersetzte sonst die Instanz der Seite,
  // auf der der Nutzer jetzt steht - Zurueck und Fensterwechsel liefen ins Leere.
  const live = makePage();
  const liveHandle = live.mount();
  liveHandle.open('2');

  const stale = makePage({ path: '/contacts?open=2' });
  stale.root.isConnected = false;
  const dead = stale.mount();
  assert.deepEqual(stale.calls.render, [], 'ein abgehaengter Baum zeichnet nichts');
  assert.equal(dead.selectedId(), null);
  assert.equal(dead.isSplit(), false);
  dead.open('3');
  assert.deepEqual(stale.calls.narrow, [], 'und oeffnet nichts');
  setUrl('/contacts');
  assert.equal(md.handleMasterDetailPopstate(), true, 'die lebende Instanz haelt die Zurueck-Taste weiter');
  assert.equal(liveHandle.selectedId(), null);

  const aborted = new AbortController();
  aborted.abort();
  const late = makePage();
  late.mount({ signal: aborted.signal }).open('1');
  assert.deepEqual(late.calls.render, [], 'ein abgebrochenes Signal haengt ebenso nichts ein');
  setUrl('/contacts?open=4');
  assert.equal(md.handleMasterDetailPopstate(), true);
  assert.equal(liveHandle.selectedId(), '4', 'die Geste erreicht weiter die lebende Seite');
  liveHandle.destroy();
});

test('Zurueck: erst der offene Dialog, dann die Auswahl, und nur sonst eine Navigation', async (t) => {
  // Der echte popstate-Listener der Shell. Ohne den Baustein darin zeichnete jedes Zurueck die ganze
  // Seite neu (Skelett, Uebergang, Scrollstand) - fuer einen Wechsel der rechten Spalte.
  const saved = { window: global.window };
  const [popstate, navigated] = /** @type {any[][]} */ ([[], []]);
  global.window = /** @type {any} */ ({ ...{ matchMedia: () => ({ matches: false, addEventListener() {} }) }, ...saved.window, yuvomi: { navigate: async (...args) => { navigated.push(args); } }, addEventListener: (/** @type {any} */ type, /** @type {any} */ fn) => { if (type === 'popstate') popstate.push(fn); } });
  t.after(() => { global.window = saved.window; });
  document.addEventListener ??= () => {}; // die Shell-Module haengen beim Laden Lauscher ans Dokument
  await import('../public/shell/router/global-events.ts');
  assert.equal(popstate.length, 1, 'Reichweite: der Listener der Shell haengt');
  const back = async (/** @type {any} */ path) => { setUrl(path); popstate[0]({ state: { path } }); await tick(); await tick(); };

  const ov = await import('../public/utils/overlay-history.ts');
  const p = makePage({ path: '/contacts?open=2' });
  const handle = p.mount();
  let closed = 0;
  ov.pushOverlay(() => { closed += 1; });
  await tick(); // sein Eintrag in der History folgt im naechsten Tick
  await back('/contacts?open=4');
  assert.deepEqual([closed, handle.selectedId(), navigated], [1, '2', []], 'der Dialog faengt die Geste ab (#871), die Auswahl darunter ruht');
  await back('/contacts?open=4');
  assert.deepEqual([handle.selectedId(), navigated], ['4', []], 'dann stellt der Baustein die Auswahl her, ohne die Seite neu zu zeichnen');
  handle.destroy();
  await back('/tasks');
  assert.deepEqual(navigated.map((args) => args.slice(0, 2)), [['/tasks', false]], 'sonst navigiert die App, ohne einen neuen Eintrag');
});

// ── Vorwahl: der Einstieg zeigt rechts gleich einen Eintrag (L2) ──────────

test('Vorwahl: in der Spalte ohne Adress-Auswahl steht die erste sichtbare Zeile, per replaceState', async () => {
  const p = makePage();
  const handle = md.mountMasterDetail({
    root: p.root,
    renderDetail: (id, into) => { p.calls.render.push(id); into.content = [`detail:${id}`]; },
    openNarrow: (id) => p.calls.narrow.push(id),
  });
  await tick();
  assert.equal(handle.selectedId(), '1', 'Standard: die erste Zeile ist gewaehlt');
  assert.deepEqual(p.calls.render, ['1']);
  assert.equal(p.empty.hidden, true, 'kein „Waehle ..." beim Einstieg');
  assert.deepEqual(historyLog, [['replace', '/contacts?open=1']], 'kein Schritt fuer die Zurueck-Taste');
  assert.equal(document.activeElement, null, 'die Vorwahl nimmt niemandem den Fokus');
  handle.destroy();
});

/**
 * R22 (Critique a2/a6 LoAF, D22): DIE VORWAHL FRAGT NUR BIS ZUR ERSTEN
 * SICHTBAREN ZEILE. `getClientRects()` an einer Zeile in einer aufgeschobenen
 * Gruppe (`content-visibility: auto`) zwingt deren Layout nach; die Vorwahl
 * fragte beim Aufbau JEDE Zeile und hob die Regel am Desktop auf (261
 * Aufgaben: 162 ms erzwungenes Layout bei 4x CPU, im Frame des Wechsels).
 */
test('R22 D22: die Vorwahl misst nur bis zur ersten sichtbaren Zeile', async () => {
  const p = makePage();
  p.rows[0].hidden = true;
  const asked = [];
  for (const row of p.rows) {
    const own = row.getClientRects.bind(row);
    row.getClientRects = () => { asked.push(row.getAttribute('data-md-id')); return own(); };
  }
  const handle = md.mountMasterDetail({
    root: p.root,
    renderDetail: (id, into) => { p.calls.render.push(id); into.content = [`detail:${id}`]; },
    openNarrow: (id) => p.calls.narrow.push(id),
  });
  await tick();
  assert.equal(handle.selectedId(), '2', 'die erste SICHTBARE Zeile ist gewaehlt');
  assert.deepEqual(asked.filter((id) => id > '2'), [], `Zeilen nach der ersten sichtbaren gemessen: ${asked.join(',')}`);
  handle.destroy();
});

test('Vorwahl: nie unter der Schwelle, nie gegen ?open=, nie mit preselect:false', () => {
  let p = makePage({ split: false });
  let handle = p.mount({ preselect: true });
  assert.equal(handle.selectedId(), null, 'mobil oeffnet der Einstieg nichts');
  assert.deepEqual(historyLog, []);
  handle.destroy();

  p = makePage({ path: '/contacts?open=4' });
  handle = p.mount({ preselect: true });
  assert.equal(handle.selectedId(), '4', 'der Deep-Link hat Vorrang');
  assert.deepEqual(p.calls.render, ['4']);
  handle.destroy();

  // Die Seite loest den Link selbst ein (Aufgaben, claimInitial:false): die
  // Adresse nennt trotzdem eine Auswahl, also keine Vorwahl daneben.
  p = makePage({ path: '/tasks?open=99' });
  handle = p.mount({ preselect: true, claimInitial: false });
  assert.equal(handle.selectedId(), null);
  assert.equal(location.search, '?open=99', 'der Link bleibt stehen');
  handle.destroy();

  p = makePage();
  handle = p.mount({ preselect: false });
  assert.equal(handle.selectedId(), null);
  handle.destroy();
});

test('Vorwahl: eigene Wahl per Funktion, spaete Liste per refresh(), Esc bleibt leer', () => {
  let p = makePage();
  let seen = null;
  let handle = p.mount({ preselect: (ids) => { seen = ids; return ids.at(-1); } });
  assert.deepEqual(seen, ['1', '2', '4', '5'], 'nur sichtbare Zeilen (die dritte ist weggefiltert)');
  assert.equal(handle.selectedId(), '5');
  handle.destroy();

  // Die Liste kommt erst nach dem Aufbau (Rezepte): refresh() holt es nach.
  p = makePage();
  const kept = p.list.children.splice(0);
  handle = p.mount({ preselect: true });
  assert.equal(handle.selectedId(), null, 'ohne Zeilen nichts');
  p.list.append(...kept);
  handle.refresh();
  assert.equal(handle.selectedId(), '1');
  // Wer abwaehlt, bekommt den Leerzustand - kein Zurueckspringen beim naechsten refresh().
  key(p.focusOf(0), 'Escape');
  assert.equal(handle.selectedId(), null);
  handle.refresh();
  assert.equal(handle.selectedId(), null, 'eine Vorwahl je Aufbau, danach entscheidet der Nutzer');
  handle.destroy();

  // Verschwindet die gewaehlte Zeile (Kategorie gewechselt, weggefiltert), ist
  // das ein neuer Zusammenhang - wie Mail beim Ordnerwechsel: der erste steht.
  p = makePage();
  handle = p.mount({ preselect: true });
  handle.open('4');
  p.list.children.splice(0, 1);
  p.list.children.splice(2, 1);
  handle.refresh();
  assert.equal(handle.selectedId(), '2', 'nach dem Wegfall steht die erste verbliebene Zeile');
  assert.deepEqual(historyLog.at(-1), ['replace', '/contacts?open=2']);
  handle.destroy();

  // Ein Deep-Link auf etwas, das nie eine Zeile hatte, ist ein „gibt es
  // nicht" (Rueckgabe-Vertrag): Leerzustand, keine Vorwahl daneben.
  p = makePage({ path: '/contacts?open=99' });
  handle = p.mount({ preselect: true });
  handle.refresh();
  assert.equal(handle.selectedId(), null);
  assert.equal(p.empty.hidden, false);
  assert.equal(location.search, '');
  handle.destroy();
});

test('Vorwahl: clear({ repick }) stellt sie wieder scharf - die Liste wechselt den Zusammenhang (#1550)', () => {
  // Aufgaben zeichnen Liste und Verlauf in dieselbe Spalte. Ein Wechsel der
  // Ansicht ist wie ein Ordnerwechsel in Mail: die neue zeigt ihre erste
  // Zeile rechts. Ein schlichtes clear() (Esc) laesst dagegen den Leerzustand.
  const p = makePage();
  const handle = p.mount({ preselect: true });
  assert.equal(handle.selectedId(), '1');
  handle.open('4');
  handle.clear();
  handle.refresh();
  assert.equal(handle.selectedId(), null, 'ohne repick: der Leerzustand bleibt');
  handle.open('4');
  handle.clear({ history: 'replace', repick: true });
  assert.equal(handle.selectedId(), null, 'repick waehlt nicht selbst - die neuen Zeilen stehen noch nicht');
  assert.equal(location.search, '', 'die alte Auswahl ist aus der Adresse');
  handle.refresh();
  assert.equal(handle.selectedId(), '1', 'der naechste refresh() mit Zeilen waehlt die erste');
  assert.deepEqual(historyLog.at(-1), ['replace', '/contacts?open=1'], 'ersetzend, kein Zurueck-Schritt');
  handle.destroy();

  // Unter der Schwelle waehlt auch eine scharfe Vorwahl nichts.
  const narrow = makePage({ split: false });
  const h2 = narrow.mount({ preselect: true });
  h2.clear({ repick: true });
  h2.refresh();
  assert.equal(h2.selectedId(), null);
  h2.destroy();
});

test('Vorwahl: beim Wechsel schmal -> Spalte, ohne gemerkte Auswahl', () => {
  const observers = [];
  global.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} };
  try {
    const p = makePage({ split: false });
    const handle = p.mount({ preselect: true });
    assert.equal(handle.selectedId(), null);
    p.setSplit(true);
    for (const o of observers) o.cb();
    assert.equal(handle.selectedId(), '1');
    assert.deepEqual(p.calls.narrow, [], 'und oeffnet dabei kein Blatt');
    handle.destroy();
  } finally {
    delete global.ResizeObserver;
  }
});

// ── Pfad-Adressen (Einstellungen, Gesundheit) ─────────────────────────────

test('address: Auswahl als Pfad - Klick pusht, Vorwahl ersetzt, Zurueck/Vor loest der Baustein', () => {
  const p = makePage({ path: '/health' });
  const address = {
    read: (loc) => {
      const m = loc.pathname.match(/^\/health\/([^/]+)$/);
      if (m) return m[1];
      return loc.pathname === '/health' ? null : undefined;
    },
    href: (id) => (id ? `/health/${id}` : '/health'),
  };
  const handle = p.mount({ address, preselect: true, param: 'ignored' });
  assert.equal(handle.selectedId(), '1');
  assert.deepEqual(historyLog, [['replace', '/health/1']]);
  handle.open('4');
  assert.deepEqual(historyLog.at(-1), ['push', '/health/4']);
  setUrl('/health/1');
  assert.equal(md.handleMasterDetailPopstate(), true, 'ein anderer Pfad derselben Seite: kein Neuzeichnen');
  assert.equal(handle.selectedId(), '1');
  setUrl('/health');
  assert.equal(md.handleMasterDetailPopstate(), true);
  assert.equal(handle.selectedId(), null);
  setUrl('/tasks');
  assert.equal(md.handleMasterDetailPopstate(), false, 'eine fremde Adresse gehoert dem Router');
  handle.destroy();

  const deep = makePage({ path: '/health/5' });
  const h2 = deep.mount({ address, preselect: true });
  assert.equal(h2.selectedId(), '5', 'der Pfad ist der Deep-Link');
  assert.deepEqual(historyLog, [], 'und schreibt beim Aufbau nichts');
  h2.destroy();
});

// ── Schwelle: wer bekommt Liste + Detail (L1) ────────────────────────────

test('Schwelle: ein 1280er-Laptop bekommt Liste + Detail, auch mit klassischer Bildlaufleiste', () => {
  // Die Abfrage misst die Modulflaeche = Fenster minus Seitenleiste. Bei 1280
  // sind das 1060px; eine klassische Bildlaufleiste an #main-content (Windows,
  // Inventar scrollt dort) nimmt bis 17px. Bis R10 stand die Schwelle bei
  // 75rem (1200px) - 1280 fiel auf den Einspalter mit Modal zurueck, obwohl
  // Liste (420) + Luecke (24) + Detail (>= 560) hineinpassen (A3 P2-2).
  const html = splitOf('contacts/admin').closest('html');
  const token = (/** @type {any} */ name) => px(css.resolve(`var(${name})`, html, { env: DESKTOP }));
  // Die Schwelle steht in der Abfrage, die die Spalte einblendet - dort gemessen, nicht am Token gelesen.
  const detail = splitOf('contacts/admin').querySelector('.split-view__detail');
  const stands = (/** @type {any} */ width) => css.value(detail, 'display', { env: { ...WIDE, containers: { 'module-surface': width, 'detail-pane': null } } }) !== 'none';
  const threshold = Array.from({ length: 1400 }, (_, i) => i).find(stands);
  assert.ok(threshold, 'die Spalte erscheint nie');
  assert.equal(threshold, token('--layout-split-threshold'), 'die Abfrage und der Token nennen dieselbe Schwelle');
  const sidebar = token('--sidebar-width-expanded');
  const surface1280 = 1280 - sidebar - 17;
  assert.ok(threshold <= surface1280,
    `Schwelle ${threshold}px > Modulflaeche ${surface1280}px bei 1280 - der Laptop bekommt kein Liste + Detail`);
  // Und nach unten begrenzt: Liste + Luecke + ein lesbares Detail muessen passen.
  // R23 (D13): die Liste hat mindestens 480px - mit 420 blieben dem
  // Aufgabentitel bei 1280 194px (Critique G2). Das Detail traegt dafuer an
  // der Schwelle selbst 472px, bei 1280 gemessen 492px.
  const listMin = px(splitTop(css.value(splitOf('contacts/admin'), 'grid-template-columns', { env: WIDE }), ' ')[0], { percent: 1060 });
  assert.ok(listMin >= 480, `Listenbahn ${listMin}px < 480px - die Titel brechen bei 1280 wieder um`);
  assert.ok(threshold - listMin - 24 - 2 * 32 >= 460,
    `Schwelle ${threshold}px laesst dem Detail unter 460px - zu schmal zum Lesen`);
});

test('Detailfuss: klebt unten in der Spalte, einreihig, und steht bei kurzem Inhalt an der Unterkante (L6)', () => {
  // A3 P2-1: bei 1440x900 stand „Erledigen" einer einfachen Aufgabe unter der
  // Falz, weil der Fuss mit dem Inhalt scrollte. Regel wie am Blattrand: Kopf
  // oben, Fuss unten, dazwischen scrollt das Detail.
  let footers = 0;
  let labels = 0;
  for (const { key, split } of splits) {
    const detail = split.querySelector('.split-view__detail');
    const foot = split.querySelector('.split-view__detail-footer');
    if (!foot || !split.closest('.app-page--list-detail')) continue;
    footers += 1;
    const get = (/** @type {any} */ el, /** @type {any} */ prop, env = WIDE) => css.value(el, prop, { env, state });
    assert.equal(get(foot, 'position'), 'sticky', `${key}: der Fuss klebt`);
    assert.equal(px(flat(get(foot, 'bottom'))), 0, `${key}: unten (am Desktop steht keine Kapsel)`);
    assert.equal(get(foot, 'flex-wrap'), 'nowrap', `${key}: einreihig`);
    assert.equal(get(foot, 'margin-block-start'), 'auto', `${key}: kurzer Inhalt, Fuss an der Unterkante`);
    assert.equal(get(foot, 'background-color'), css.resolve('var(--color-surface)', foot, { env: WIDE, state }), `${key}: deckt den Inhalt, der darunter scrollt`);
    // R21 S7 (D9, "Detailspalten nicht kuenstlich strecken"): die Spalte ist so
    // hoch wie ihr Inhalt, hoechstens so hoch wie die Zeile - gemessen 1920
    // standen bis 528px leer ueber dem Fuss. Der Koerper waechst nicht mehr.
    assert.equal(get(detail.querySelector('.split-view__detail-body'), 'flex-grow'), '0', `${key}: der Koerper waechst nicht in eine gestreckte Spalte`);
    assert.equal(get(detail, 'align-self'), 'start', `${key}: die Spalte endet unter ihrem Inhalt`);
    assert.match(get(detail, 'max-block-size'), /^calc\(100% - /, `${key}: hoechstens so hoch wie die Zeile, dann scrollt sie`);
    const view = detail.querySelector('.detail-view--in-pane');
    if (view) assert.equal(get(view, 'flex-grow'), '1', `${key}: die Ansicht fuellt den Koerper`);
    assert.equal(get(detail, 'container-name'), 'detail-pane', `${key}: ihre Breite entscheidet, nicht das Fenster`);
    // EINE Reihe auch in der schmalen Spalte (1280: 552px, Aufgaben mit fuenf
    // Aktionen - gemessen 622px Inhalt): leise Knoepfe mit Icon zeigen dort nur
    // das Icon, die Beschriftung bleibt als Name stehen.
    for (const btn of foot.querySelectorAll('.btn')) {
      const label = btn.querySelector('.btn__label');
      if (!label) continue;
      const quiet = btn.classList.contains('btn--ghost') && Boolean(btn.querySelector('svg, i'));
      const clipped = (/** @type {any} */ pane) => /^rect\(0/.test(String(get(label, 'clip', { ...WIDE, containers: { ...WIDE.containers, 'detail-pane': pane } })));
      assert.equal(clipped(552), quiet, `${key}: ${nameOf(btn)} bei 552px`);
      assert.equal(clipped(744), false, `${key}: ${nameOf(btn)} bei 744px traegt sein Wort`);
      if (quiet) { labels += 1; assert.notEqual(get(label, 'display'), 'none', 'geclippt, nicht ausgeblendet'); }
    }
  }
  assert.ok(footers >= 10 && labels >= 5, `Reichweite: ${footers} Fuesse, ${labels} leise Knoepfe`);
});

// Re-Kritik 2026-10-17 (P1, R19-Regression): mit Erledigen als vollem
// Primaerknopf brauchte der Fuss einer offenen Aufgabe 756px, die Spalte hat
// bei 1440 670px und hoechstens 744px - "Erledigen" abgeschnitten, "Wer hat
// erledigt?" ausserhalb. Eine Breitenschwelle haelt nur fuer eine Sprache;
// deshalb gilt das Mehr-Menue des Telefons in jeder Breite, auch in der
// Spalte - ohne Medien- oder Container-Bedingung.
test('Re-Kritik P1: Starten, Archivieren und Loeschen einer Aufgabe stehen in jeder Breite im Mehr-Menue - auch in der Spalte', () => {
  let menus = 0;
  for (const { page, state: name, root, sheet } of drawn) {
    for (const more of root.querySelectorAll('.task-detail__more')) {
      const foot = more.parentElement;
      const actions = foot.children.filter((/** @type {any} */ el) => el.classList.contains('task-detail__overflow'));
      if (!actions.length) continue;
      menus += 1;
      const own = appCss(sheet);
      for (const width of [390, 1280, 1920]) for (const pane of [472, 744]) {
        const env = { ...at(width < 768 ? PHONE : DESKTOP, { width }), containers: { 'module-surface': width, 'detail-pane': pane, 'tasks-page': width, 'page-head': width } };
        const shows = (/** @type {any} */ el) => own.value(el, 'display', { env, state });
        assert.deepEqual(actions.map(shows).filter((/** @type {any} */ v) => v !== 'none'), [], `${page}/${name}, ${width}px, Spalte ${pane}px: die Ueberlauf-Knoepfe treten zurueck`);
        assert.equal(shows(more), 'inline-flex', `${page}/${name}, ${width}px, Spalte ${pane}px: der Mehr-Knopf steht`);
      }
    }
  }
  assert.ok(menus >= 1, 'Reichweite: keine gezeichnete Aufgabe mit Mehr-Menue');
  // Dass das Menue auch in der Spalte verdrahtet ist: test:page-golden (components-tasks).
});

test('splitViewDetailHtml: benannte Spalte mit Leerzustand und leerem Koerper, Nutzertext escaped', () => {
  const saved = global.document;
  installMiniDom();
  try {
    const html = md.splitViewDetailHtml({
      id: 'contacts',
      label: 'Kontakt <b>',
      empty: { icon: 'contact', title: 'Waehle einen Kontakt', hint: 'Das Detail steht hier.' },
    });
    assert.match(html, /<section class="split-view__detail" id="contacts-detail" aria-label="Kontakt &lt;b&gt;" tabindex="-1">/);
    assert.match(html, /data-md-empty>[\s\S]*Waehle einen Kontakt/, 'der Leerzustand nennt, was die Spalte tut');
    assert.match(html, /<div class="split-view__detail-body" data-md-body hidden><\/div>/);
  } finally {
    global.document = saved;
  }
});

test('A6 P1-1: kein Inhalt mit z-index malt ueber den klebenden Detailkopf - in jeder Split-Spalte', () => {
  // Gemessen in der Gesundheit bei 1440x900: `elementFromPoint` im Kopfband
  // lieferte `.metric-card__value` bzw. `.cycle-cal__num` - beide
  // `position: relative; z-index: 1` wie der Kopf, und spaeter im DOM.
  let heads = 0;
  for (const { key, split, sheet } of splits) {
    const head = split.querySelector('.split-view__detail-head');
    if (!head) continue;
    const own = appCss(sheet);
    const get = (/** @type {any} */ el, /** @type {any} */ prop) => own.value(el, prop, { env: WIDE, state });
    // Der Kopf der Gesundheit klebt seit R24 nicht: er deckt nichts.
    if (split.classList.contains('health-split') && get(head, 'position') === 'static') continue;
    heads += 1;
    assert.equal(get(head, 'position'), 'sticky', `${key}: der Kopf klebt`);
    assert.ok(Number(get(head, 'z-index')) > 0, `${key}: der Kopf steht ueber Ebene 0`);
    // JEDES Geschwister nach dem Kopf, nicht eine Modulklasse: die Gesundheit
    // setzt ihre Panels, die Rezepte ihr Detail, die Leseansicht Koerper und
    // Fuss dahinter - eine Aufzaehlung vergaesse die naechste Spalte.
    const siblings = head.parentElement.children;
    for (const el of siblings.slice(siblings.indexOf(head) + 1)) {
      assert.equal(get(el, 'isolation'), 'isolate', `${key}: ${nameOf(el)} ist keine eigene Stapelung - ein z-index darin schlaegt den Kopf`);
    }
  }
  assert.ok(heads >= 15, `Reichweite: ${heads} Koepfe`);
});

// ── Mehrfachauswahl: in der Spalte „N ausgewaehlt", darunter die Pille (R19) ──
//
// Am Desktop schwebte die Sammel-Pille ueber dem Detail einer ANDEREN Aufgabe,
// und zwei Loeschen mit verschiedener Reichweite standen gleichzeitig da
// (Critique 2026-10-16). Festgelegt: ab der Schwelle zeigt die Detailspalte die
// Auswahl samt Sammelaktionen (Muster Mail), die Pille entfaellt dort.

// Re-Kritik 2026-10-17: die automatisch geoeffnete erste Zeile blieb im
// Auswahlmodus violett markiert - bei "0 ausgewaehlt" sah sie ausgewaehlt aus.
test('Auswahlmodus in der Spalte: keine Zeile ist "aktuell", nach der Auswahl kehrt die Markierung zurueck', () => {
  const layer = new El('div');
  const vorher = { createElement: document.createElement, getElementById: document.getElementById };
  document.createElement = (tag) => new El(tag);
  document.getElementById = (id) => (id === 'bulk-pill-layer' ? layer : null);
  try {
    const p = makePage();
    const handle = p.mount();
    handle.open('2');
    assert.equal(p.rows[1].classList.contains('is-selected'), true, 'Vorbedingung: die offene Zeile ist markiert');
    md.setSelectionBulk(handle, { label: '0 ausgewaehlt', actions: [] });
    assert.equal(p.rows[1].classList.contains('is-selected'), false, 'im Auswahlmodus nicht mehr markiert');
    assert.equal(p.focusOf(1).getAttribute('aria-current'), null, 'und nicht mehr "aktuell" angesagt');
    handle.refresh();
    assert.equal(p.rows[1].classList.contains('is-selected'), false, 'ein Neuaufbau der Liste setzt sie nicht zurueck');
    md.setSelectionBulk(handle, { label: '1 ausgewaehlt', actions: [] });
    assert.equal(p.rows[1].classList.contains('is-selected'), false);
    md.setSelectionBulk(handle, null);
    assert.equal(p.rows[1].classList.contains('is-selected'), true, 'das Detail steht wieder da - die Zeile auch markiert');
    assert.equal(p.focusOf(1).getAttribute('aria-current'), 'true');
    handle.destroy();
  } finally {
    Object.assign(document, vorher);
  }
});

test('setSelectionBulk: in der Spalte zeigt das Detail die Auswahl, die Pille bleibt leer - darunter umgekehrt', () => {
  const layer = new El('div');
  const vorher = { createElement: document.createElement, getElementById: document.getElementById };
  document.createElement = (tag) => new El(tag);
  document.getElementById = (id) => (id === 'bulk-pill-layer' ? layer : null);
  try {
    const p = makePage();
    const handle = p.mount();
    handle.open('2');
    const done = [];
    const spec = { label: '2 ausgewaehlt', actions: [{ label: 'Fertig', onClick: () => done.push('fertig') }] };
    md.setSelectionBulk(handle, spec);
    const host = p.detail.querySelector('.split-view__selection');
    assert.ok(host && !host.hidden, 'die Spalte traegt die Auswahl');
    assert.equal(p.detail.classList.contains('is-selecting'), true, 'Detail und Leerzustand treten zurueck (CSS), ohne geleert zu werden');
    assert.match(host.querySelector('.selection-pane__title')?.textContent ?? '', /2 ausgewaehlt/);
    assert.equal(host.querySelector('.selection-pane__title').tagName, 'H2', 'die Auswahl ist die Ueberschrift der Spalte');
    const action = host.querySelector('.selection-pane__action');
    assert.ok(action, 'die Sammelaktion steht als Knopf in der Spalte');
    action.listeners.find((l) => l.type === 'click').handler();
    assert.deepEqual(done, ['fertig']);
    assert.equal(layer.children.length, 0, 'keine schwebende Pille ueber dem Detail');
    assert.deepEqual(p.body.content, ['detail:2'], 'das Detail der gewaehlten Zeile bleibt im Baum');

    // Unter der Schwelle: dieselbe Spezifikation wird zur Pille.
    p.setSplit(false);
    md.setSelectionBulk(handle, spec);
    assert.equal(p.detail.classList.contains('is-selecting'), false);
    assert.equal(host.hidden, true);
    assert.ok(layer.querySelector('.list-bulkbar'), 'mobil bleibt die Pille');

    // Auswahl beendet: weder Pille noch Spalte.
    p.setSplit(true);
    md.setSelectionBulk(handle, spec);
    md.setSelectionBulk(handle, null);
    assert.equal(p.detail.classList.contains('is-selecting'), false, 'nach der Auswahl steht wieder das Detail');
    assert.equal(layer.children.length, 0);
    handle.destroy();

    // Ohne Baustein (Aufgaben-Brett): die Pille.
    md.setSelectionBulk(null, spec);
    assert.ok(layer.querySelector('.list-bulkbar'));
    md.setSelectionBulk(null, null);
    assert.equal(layer.children.length, 0);
  } finally {
    Object.assign(document, vorher);
  }
});

test('Aufgaben und Kontakte: die Auswahl steht in der Spalte, erst unter der Schwelle in der Pille', async () => {
  const { withContacts } = await import('./contacts-harness.js');
  const { withTasks } = await import('./tasks-harness.js');
  const check = (/** @type {any} */ doc, /** @type {any} */ container, /** @type {any} */ split, /** @type {any} */ where) => {
    const detail = container.querySelector('.split-view__detail');
    const pane = detail.querySelector('.split-view__selection');
    assert.equal(Boolean(pane && !pane.hidden && detail.classList.contains('is-selecting')), split, `${where}: die Spalte`);
    assert.equal(Boolean(doc.querySelector('#bulk-pill-layer .list-bulkbar')), !split, `${where}: die Pille - am Desktop schwebte sie ueber dem Detail`);
  };
  const layer = (/** @type {any} */ doc) => doc.body.insertAdjacentHTML('beforeend', '<div id="bulk-pill-layer"></div>');
  for (const split of [true, false]) {
    await withContacts({ split }, async (page) => {
      layer(page.doc);
      await page.tap('#contacts-tools-menu [data-action="select-mode"]');
      check(page.doc, page.container, split, `Kontakte, ${split ? 'breit' : 'schmal'}`);
    });
    await withTasks({ tasks: [taskRow()], width: split ? 1280 : 390, computed: (el) => (el?.classList?.contains('split-view__detail') ? { display: split ? 'flex' : 'none' } : {}) }, async (page) => {
      layer(page.doc);
      const { toggleBulkSelect } = await import('../public/pages/tasks/bulk.ts');
      toggleBulkSelect(page.container);
      check(page.doc, page.container, split, `Aufgaben, ${split ? 'breit' : 'schmal'}`);
    });
  }
});

test('waehrend der Auswahl tritt das Detail zurueck, die Ansage der Zahl nicht', () => {
  // `display: none` naehme der Live-Region die Stimme.
  const doc = parseHtml(`<html><body><div class="split-view"><section class="split-view__detail is-selecting">
    <div class="split-view__empty"></div><header class="split-view__detail-head"></header><div class="split-view__detail-body"></div>
    <div class="split-view__selection-live"></div><div class="split-view__selection"></div></section></div></body></html>`);
  const shown = elementOf(doc, '.split-view__detail').children.filter((el) => css.value(el, 'display', { env: WIDE }) !== 'none');
  assert.deepEqual(shown.map((el) => el.className), ['split-view__selection-live', 'split-view__selection']);
});

// ── Bearbeiten in der Spalte (R19): Kopf-Aktion und Enter melden die Spalte an ──
test('„Bearbeiten" im Kopf der Spalte und Enter auf der Zeile legen das Formular in die Spalte', () => {
  const docked = [];
  globalThis.__dockNextModal = (el) => docked.push(el);
  const vorher = { createElement: document.createElement, createTextNode: document.createTextNode };
  document.createElement = (tag) => new El(tag);
  document.createTextNode = (text) => { const n = new El('#text'); n.textContent = text; return n; };
  try {
    const p = makePage();
    const opened = [];
    const head = md.detailPaneHeaderEl({
      title: 'Kuchen',
      actions: [
        { label: 'Bearbeiten', id: 'edit', dock: true, onClick: () => opened.push(docked.length) },
        { label: 'Loeschen', id: 'del', onClick: () => opened.push('del') },
      ],
    });
    p.body.append(head);
    const [edit, del] = head.querySelectorAll('.btn');
    edit.listeners.find((l) => l.type === 'click').handler();
    assert.deepEqual(docked, [p.detail], 'die Spalte, in der der Knopf steht, ist angemeldet');
    assert.deepEqual(opened, [1], 'VOR dem Oeffnen - sonst kaeme der Dialog als Fenster');
    del.listeners.find((l) => l.type === 'click').handler();
    assert.equal(docked.length, 1, 'eine Aktion ohne `dock` meldet nichts an');

    // Enter auf der gewaehlten Zeile ruft onEnter (Bearbeiten) - angedockt.
    const handle = p.mount();
    handle.open('2');
    docked.length = 0;
    key(p.focusOf(1), 'Enter');
    assert.deepEqual(p.calls.enter, ['2']);
    assert.deepEqual(docked, [p.detail], 'Enter oeffnet das Formular in der Spalte wie der Knopf');
    handle.destroy();
  } finally {
    delete globalThis.__dockNextModal;
    Object.assign(document, vorher);
  }
});

// ── R19-Nachlese (modern-web-guidance „accessibility", Live Regions) ──
test('die Zahl der Auswahl in der Spalte wird hoeflich angesagt, entprellt und nur als letzter Stand', async () => {
  const layer = new El('div');
  const vorher = { createElement: document.createElement, getElementById: document.getElementById };
  document.createElement = (tag) => new El(tag);
  document.getElementById = (id) => (id === 'bulk-pill-layer' ? layer : null);
  try {
    const p = makePage();
    const handle = p.mount();
    md.setSelectionBulk(handle, { label: '1 ausgewaehlt', actions: [] });
    md.setSelectionBulk(handle, { label: '2 ausgewaehlt', actions: [] });
    const live = p.detail.querySelector('.split-view__selection-live');
    assert.ok(live, 'eine dauerhafte Region in der Spalte');
    assert.equal(live.getAttribute('aria-live'), 'polite', 'hoeflich, nie dazwischen');
    assert.equal(live.getAttribute('aria-atomic'), 'true');
    assert.equal(live.textContent, '', 'nicht sofort - schnelles Tippen sagt keine Zwischenzahl');
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(live.textContent, '2 ausgewaehlt', 'nur der letzte Stand');
    md.setSelectionBulk(handle, { label: '2 ausgewaehlt', actions: [] });
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(live.textContent, '2 ausgewaehlt', 'derselbe Satz wird nicht wiederholt');
    md.setSelectionBulk(handle, null);
    assert.equal(live.textContent, '', 'nach der Auswahl schweigt die Region');
    handle.destroy();
  } finally {
    Object.assign(document, vorher);
  }
});

// R20 (Re-Critique 2026-10-17, Alex): „Archivieren" fuer offene Aufgaben stand
// nur im Werkzeugmenue. Die Spalte hat den Platz dafuer, die einzeilige Pille
// nicht (Ungarisch bei 390px) - eine Aktion mit `paneOnly` steht nur in der
// Spalte, und die Rueckfrage findet ihren Ausloeser in beiden Formen wieder.
test('setSelectionBulk: eine Aktion mit paneOnly steht in der Spalte, nicht in der Pille', () => {
  const layer = new El('div');
  const vorher = { createElement: document.createElement, getElementById: document.getElementById };
  document.createElement = (tag) => new El(tag);
  document.getElementById = (id) => (id === 'bulk-pill-layer' ? layer : null);
  try {
    const p = makePage();
    const handle = p.mount();
    const spec = { label: '2 ausgewaehlt', actions: [
      { label: 'Erledigt', onClick: () => {} },
      { label: 'Archivieren', paneOnly: true, onClick: () => {} },
      { label: 'Fertig', onClick: () => {} },
    ] };
    md.setSelectionBulk(handle, spec);
    const host = p.detail.querySelector('.split-view__selection');
    const paneLabels = host.querySelectorAll('.selection-pane__action').map((b) => b.textContent);
    assert.ok(paneLabels.includes('Archivieren'), `die Spalte zeigt sie (${paneLabels.join(', ')})`);
    p.setSplit(false);
    md.setSelectionBulk(handle, spec);
    const pillLabels = layer.querySelectorAll('.list-bulkbar__action').map((b) => b.textContent);
    assert.deepEqual(pillLabels.filter((l) => l === 'Archivieren'), [], `die Pille laesst sie weg (${pillLabels.join(', ')})`);
    assert.ok(pillLabels.includes('Fertig'));
    md.setSelectionBulk(handle, null);
    handle.destroy();
  } finally {
    Object.assign(document, vorher);
  }
});

// R21 S9b (Critique a4, "Auswahl violett vs Modulton"): die ausgewaehlte Zeile
// stand in der Flaeche der violetten Seitenleisten-Pille, waehrend der aktive
// Filter-Chip darueber und die gewaehlte Dokumentzeile den Modulton trugen.
// Nach der Eine-Stimme-Regel beantwortet die Zeile "wo bin ich": Modulton.
test('die ausgewaehlte Zeile der Spaltenform traegt den Modulton, nicht den Akzent der Shell', () => {
  // Ein Modulton, den es sonst nirgends gibt: faerbt er die Flaeche, spricht sie im Modul.
  const tinted = (/** @type {any} */ el, /** @type {any} */ own) => {
    const env = { ...WIDE, supports: () => true };
    const ask = (/** @type {any} */ accent) => {
      const page = el.closest('.app-page');
      const before = page.getAttribute('style');
      page.setAttribute('style', `${before ?? ''};--module-accent:${accent}`);
      try { return own.value(el, 'background-color', { env, state: live() }); } finally {
        if (before === null) page.removeAttribute('style'); else page.setAttribute('style', before);
      }
    };
    return color(ask('#ff0000')).join() !== color(ask('#0000ff')).join();
  };
  let [rows, chips] = [0, 0];
  for (const { key, split, sheet } of splits) {
    const own = appCss(sheet);
    // Ohne `data-md-id` ist es keine Zeile der Spaltenform; der Geburtstag von heute behaelt seine Festfarbe (birthdays.css).
    for (const row of split.querySelectorAll('.split-view__list [data-md-id].is-selected')) {
      if (row.classList.contains('birthday-item--today')) continue;
      rows += 1;
      assert.ok(tinted(row, own), `${key}: ${nameOf(row)} traegt den Akzent der Shell`);
    }
    for (const chip of split.closest('.app-page').querySelectorAll('.filter-chip--active').slice(0, 1)) {
      chips += 1;
      assert.ok(tinted(chip, own), `${key}: der aktive Filter-Chip spricht ebenfalls im Modulton`);
    }
  }
  assert.ok(rows >= 10 && chips >= 1, `Reichweite: ${rows} Zeilen, ${chips} Chips`);
});

/* `?open=` GEHT MIT DEM BLATT (Critique R22, D2, a6 P2). Unter der Schwelle
 * nennt die Adresse das offene Blatt; nach dem Schliessen blieb sie stehen
 * (gemessen mobil: Aufgaben, Kontakte, Rezepte, Kalender), und ein Neuladen
 * oeffnete es wieder. Das Blatt hier ist ein echtes Overlay im Register
 * (overlay-history), die History eine kleine Attrappe mit Stapel, damit der
 * Marker des Blatts wirklich zurueckgegeben wird. */
test('unter der Schwelle nimmt das Schliessen des Blatts `?open=` per replaceState weg', async () => {
  const ov = await import('../public/utils/overlay-history.ts');
  const original = { ...global.history };
  const stack = [];
  Object.assign(global.history, {
    pushState(state, _t, path) { stack.push(location.href); historyLog.push(['push', path]); this.state = state; setUrl(path); },
    back() {
      historyLog.push(['back']);
      setTimeout(() => { setUrl(stack.pop()); ov.handleBackNavigation(); }, 0);
    },
  });
  try {
    const p = makePage({ path: '/contacts?open=2', split: false });
    const handle = p.mount({ deepLinkNarrow: true });
    assert.deepEqual(p.calls.narrow, ['2'], 'der Deep-Link oeffnet schmal sein Blatt');
    const sheet = ov.pushOverlay(() => {});
    await tick();
    const edit = ov.pushOverlay(() => {});
    await tick();
    ov.dropOverlay(edit);
    await tick(); await tick();
    assert.equal(location.search, '?open=2', 'ein Dialog UEBER dem Blatt nimmt die Adresse nicht mit');
    historyLog.length = 0;
    ov.dropOverlay(sheet);
    await tick(); await tick(); await tick();
    assert.equal(location.search, '', 'das Blatt ist zu - die Adresse nennt es nicht mehr');
    assert.deepEqual(historyLog.filter(([kind]) => kind !== 'back'), [['replace', '/contacts']],
      'ersetzt, kein neuer Schritt fuer die Zurueck-Taste');
    assert.equal(handle.selectedId(), null, 'und keine gemerkte Auswahl, die beim Verbreitern aufginge');
    handle.destroy();

    // In der Spalte ist die Adresse die Auswahl: ein Dialog darueber geht zu, sie bleibt.
    const q = makePage({ path: '/contacts?open=3', split: true });
    const h2 = q.mount();
    const dialog = ov.pushOverlay(() => {});
    await tick();
    ov.dropOverlay(dialog);
    await tick(); await tick(); await tick();
    assert.equal(location.search, '?open=3', 'die Spalte behaelt ihre Auswahl');
    h2.destroy();

    // Eine Seite, die ihren Link selbst einloest (Kalender, Rezepte).
    setUrl('/calendar?open=7&date=2026-10-23');
    md.releaseAddressOnClose('open', '7');
    const popover = ov.pushOverlay(() => {});
    await tick();
    ov.dropOverlay(popover);
    await tick(); await tick(); await tick();
    assert.equal(location.pathname + location.search, '/calendar?date=2026-10-23',
      'nur `open` geht, der Tag bleibt');
  } finally {
    Object.assign(global.history, original);
  }
});

/* `onDeselect`: DIE AUSWAHL ENDET - JEDER WEG MELDET SICH (#1997, Review an
 * #3390). Rezepte beenden damit eine wartende Zuordnung. Nur das ENDE: ein
 * Wechsel zeichnet den neuen Eintrag, ein Neuzeichnen bleibt eine Auswahl. */
test('onDeselect: Esc, Zurueck ohne Auswahl, Zeile weg, clear() und eine unbekannte ID melden das Ende der Auswahl', async () => {
  const p = /** @type {any} */ (makePage());
  let ended = 0;
  const handle = p.mount({ onDeselect: () => { ended += 1; } });
  handle.open('4');
  handle.open('2');
  handle.refresh({ repaint: true });
  assert.equal(ended, 0, 'ein Wechsel und ein Neuzeichnen sind kein Ende der Auswahl');
  key(p.focusOf(1), 'Escape');
  assert.equal(ended, 1, 'Esc auf der Zeile');
  key(p.focusOf(1), 'Escape');
  assert.equal(ended, 1, 'ohne Auswahl endet nichts');

  handle.open('4');
  setUrl('/contacts');
  assert.equal(md.handleMasterDetailPopstate(), true);
  assert.equal(ended, 2, 'Zurueck auf einen Eintrag ohne Auswahl');

  handle.open('4');
  p.list.children.splice(3, 1);
  handle.refresh();
  assert.equal(ended, 3, 'die gewaehlte Zeile ist weg (Suche, Loeschen)');

  handle.open('1');
  handle.clear({ history: 'replace' });
  assert.equal(ended, 4, 'clear() der Seite (Loeschen des gewaehlten Eintrags)');
  handle.destroy();

  // renderDetail meldet `false`: diese ID gibt es nicht (mehr) - auch das endet.
  const gone = /** @type {any} */ (makePage());
  let goneEnded = 0;
  const h2 = gone.mount({ renderDetail: () => false, onDeselect: () => { goneEnded += 1; } });
  h2.open('2');
  await tick();
  assert.equal(h2.selectedId(), null, 'die Auswahl faellt nicht weg - der Test misst den Weg nicht');
  assert.equal(goneEnded, 1, 'eine ID, die es nicht gibt, beendet die Auswahl');
  h2.destroy();
});

test('onDeselect: geht unter der Schwelle das Blatt zu und nimmt `?open=` mit, endet die Auswahl', async () => {
  const ov = await import('../public/utils/overlay-history.ts');
  const original = { ...global.history };
  /** @type {string[]} */
  const stack = [];
  Object.assign(/** @type {any} */ (global.history), {
    pushState(/** @type {unknown} */ state, /** @type {string} */ _t, /** @type {string} */ path) {
      stack.push(location.href);
      historyLog.push(['push', path]);
      /** @type {any} */ (global.history).state = state;
      setUrl(path);
    },
    back() { setTimeout(() => { setUrl(stack.pop()); ov.handleBackNavigation(); }, 0); },
  });
  try {
    const p = /** @type {any} */ (makePage({ path: '/contacts?open=2', split: false }));
    let ended = 0;
    const handle = p.mount({ deepLinkNarrow: true, onDeselect: () => { ended += 1; } });
    const sheet = ov.pushOverlay(() => {});
    await tick();
    ov.dropOverlay(sheet);
    await tick(); await tick(); await tick();
    assert.equal(location.search, '', 'das Blatt nimmt die Adresse nicht mit - der Test misst den Weg nicht');
    assert.equal(ended, 1, 'das Blatt ist zu, die Auswahl endet');
    handle.destroy();
  } finally {
    Object.assign(global.history, original);
  }
});

// R22-F (F1 Punkt 5): `isSplit()` loeste beim Aufbau die Container-Abfrage auf
// und erzwang mitten im Kalenderaufbau ein Layout (Agenda 390px, 4x CPU: 9 ms) -
// am Telefon, wo die Spalte nie steht. `splitMedia` nennt die Fensterbreite,
// unter der sie sicher fehlt (die Flaeche ist nie breiter als das Fenster).
test('R22-F: unter splitMedia fragt der Baustein die Box nicht ab', () => {
  const p = makePage({ split: true });
  const savedGcs = globalThis.getComputedStyle;
  const savedMm = globalThis.window.matchMedia;
  let reads = 0;
  globalThis.getComputedStyle = (el) => { reads += 1; return savedGcs(el); };
  try {
    globalThis.window.matchMedia = () => ({ matches: false });
    const narrow = p.mount({ splitMedia: '(min-width: 65rem)' });
    reads = 0;
    assert.equal(narrow.isSplit(), false, 'unter der Fensterbreite keine Spalte');
    assert.equal(reads, 0, 'ohne getComputedStyle');
    narrow.destroy();
    globalThis.window.matchMedia = () => ({ matches: true });
    const wide = p.mount({ splitMedia: '(min-width: 65rem)' });
    assert.equal(wide.isSplit(), true, 'breit entscheidet weiter die Box');
    wide.destroy();
  } finally {
    globalThis.getComputedStyle = savedGcs;
    globalThis.window.matchMedia = savedMm;
  }
});

test('R22-F: die Kalender-Agenda nennt dem Baustein die Schwelle der Spaltenform', async () => {
  const { __test: calendar } = await import('../public/pages/calendar/index.ts');
  const saved = { document: global.document, window: global.window, state: { ...calendar.state } };
  const asked = /** @type {string[]} */ ([]);
  const doc = new FakeDocument();
  doc.body.insertAdjacentHTML('beforeend', '<div id="host"></div>');
  setUrl('/calendar');
  global.document = /** @type {any} */ (doc);
  global.window = /** @type {any} */ ({ ...saved.window, addEventListener() {}, removeEventListener() {}, matchMedia: (/** @type {any} */ query) => { asked.push(query); return { matches: false, addEventListener() {}, removeEventListener() {} }; } });
  Object.assign(calendar.state, { cursor: '2026-06-15', today: '2026-06-15', weekStart: 0, people: new Set(), hiddenSources: new Set(), events: [], tasks: [], holidays: [], users: [], scheduleEntries: [] });
  try {
    calendar.renderAgendaView(/** @type {any} */ (doc.body.querySelector('#host')));
    await tick();
  } finally {
    Object.assign(calendar.state, saved.state);
    global.document = saved.document;
    global.window = saved.window;
  }
  assert.ok(doc.body.querySelector('.calendar-agenda-split'), 'Reichweite: die Agenda steht in Liste + Detail');
  const widths = asked.map((query) => query.match(/^\(min-width: ([\d.]+)rem\)$/)?.[1]).filter(Boolean);
  const html = splitOf('contacts/admin').closest('html');
  assert.ok(widths.some((rem) => Number(rem) * 16 === px(css.resolve('var(--layout-split-threshold)', html, { env: DESKTOP }))), `gefragt: ${asked.join(' | ')}`);
});

// R23 S11 (Critique G2 P3): zeigt die Liste ihren Leerzustand, bat die Spalte
// daneben trotzdem "Waehle eine Aufgabe". Dann tritt die leere Karte ab.
test('R23: ohne etwas zu waehlen steht keine Aufforderung in der Spalte', async () => {
  const seen = { leer: 0, voll: 0 };
  for (const { key, split, sheet } of splits) {
    const detail = split.querySelector('.split-view__detail');
    if (!split.closest('.app-page--list-detail')) continue;
    const prompt = detail.children.some((/** @type {any} */ el) => el.classList.contains('split-view__empty') && !el.hasAttribute('hidden'));
    const nothing = Boolean(split.querySelector('.split-view__list .empty-state'));
    seen[nothing ? 'leer' : 'voll'] += 1;
    // Unsichtbar, nicht weg: die Karte haelt ihren Platz.
    assert.equal(appCss(sheet).value(detail, 'visibility', { env: WIDE, state }) === 'hidden', prompt && nothing, `${key}: Aufforderung ${prompt}, Liste leer ${nothing}`);
    assert.notEqual(appCss(sheet).value(detail, 'display', { env: WIDE, state }), 'none', key);
  }
  assert.ok(seen.leer >= 2 && seen.voll >= 10, `Reichweite: ${JSON.stringify(seen)}`);
});

// #2874: Liste -> Kanban liess in Firefox die Detailspalte stehen. Die
// Aufgabenseite bleibt Container (`tasks-page`) und verliert beim Wechsel nur
// den Namen `module-surface`; Firefox (161) wertet die Abfrage dann nicht neu
// aus, das Raster und die Spalte blieben stehen (gemessen: 551px, `grid`).
// Eine Selektor-Regel ausserhalb der Abfrage sieht den Klassenwechsel in jedem
// Browser und setzt beides zurueck.
test('#2874: ausserhalb von Liste + Detail setzt eine Regel ohne Container-Abfrage Spalte und Raster zurueck', () => {
  let boards = 0;
  for (const { key, split, sheet } of splits) {
    const page = split.closest('.app-page');
    if (!page?.classList.contains('app-page--list-detail')) continue;
    boards += 1;
    page.classList.remove('app-page--list-detail');
    try {
      // Firefox haelt die Abfrage fuer erfuellt, obwohl die Flaeche ihren Namen verloren hat: WIDE bleibt.
      const get = (/** @type {any} */ el, /** @type {any} */ prop) => appCss(sheet).value(el, prop, { env: WIDE, state: live() });
      assert.equal(get(split.querySelector('.split-view__detail'), 'display'), 'none', `${key}: die Detailspalte geht`);
      assert.equal(get(split, 'display'), 'flex', `${key}: die Huelle ist wieder die Flex-Spalte`);
      assert.equal(get(split, 'max-inline-size'), 'none', `${key}: ohne den Deckel der Spaltenform, das Brett nimmt die volle Breite`);
      assert.equal(px(get(split, 'margin-inline-start')), 0, `${key}: und ohne die Zentrierung`);
    } finally {
      page.classList.add('app-page--list-detail');
    }
  }
  assert.ok(boards >= 15, `Reichweite: ${boards} Seiten`);
});
