/**
 * Test: Das Brett zeigt jede Spalte, und jede laesst sich zuklappen (#1250)
 *
 * Zwei Befunde, eine Ursache - das Brett hat keine Grenze nach unten:
 *
 * 1. DIE VIERTE SPALTE STAND IN DER ZWEITEN RASTERZEILE. `KANBAN_COLS()` fuehrt
 *    offen, laufend, erledigt und abgelegt; `tasks.css` legte ab 640px
 *    `repeat(3, 1fr)`. "Abgelegt" fiel damit unter "Offen", und weil eine
 *    Rasterzeile ihre Hoehe von ihrer hoechsten Zelle nimmt, wanderte es mit
 *    jeder erledigten Aufgabe weiter nach unten. Die Drei-Spalten-Regel stammt
 *    aus dem Redesign vom Maerz, die vierte Spalte kam Ende April dazu: die
 *    Spalte wurde ergaenzt, das Layout nicht.
 * 2. "ERLEDIGT" UND "ABGELEGT" WACHSEN MONOTON. Das Brett haengt seinen
 *    Statusfilter bewusst nicht an die Abfrage und holt zusaetzlich das Archiv,
 *    zeigt also jede Aufgabe, die der Haushalt je hatte. Ein Fenster auf der
 *    Serverseite scheidet aus (docs/SCOPE.md: "lists are not paginated"), also
 *    muss man zuklappen koennen.
 *
 * WAS DIESE SUITE ANDERS MACHT ALS EIN TEXTGUARD. Die Rasterprobe zaehlt die
 * Spalten NICHT gegen eine Zahl im Stylesheet, sondern gegen `KANBAN_COLS()` -
 * sonst haelt sie nur die Schreibweise fest und geht beim naechsten Zuwachs
 * genauso still daneben wie beim letzten. Das Markup wird am Ergebnis von
 * `kanbanBoardHtml()` gemessen, nicht am Quelltext.
 *
 * Ausfuehren: npm run test:kanban-columns
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHtml, select } from './fake-dom.js';
import { markupOf } from './lit-markup.js';
import { readFile } from 'node:fs/promises';
import { sheet, elementOf, hasState, token, at, DESKTOP, PHONE } from './css-cascade.js';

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
/** Was am gezeichneten Element gilt (je Aufruf frisch gezeichnet: die Kaskade merkt sich Werte je Element). */
const gilt = (/** @type {any} */ el, /** @type {string} */ prop, opts = {}) => sheet('tasks.css').value(el, prop, { env: DESKTOP, state: hasState(), ...opts });

const AUFGABE = (id, status) => ({
  id, title: `Aufgabe ${id}`, status, visibility: 'all', subtasks: [],
});

/** Das Brett mit je einer Aufgabe je Spalte. */
function brett() {
  const cols = tasks.KANBAN_COLS();
  const grouped = {};
  cols.forEach((col, i) => { grouped[col.status] = [AUFGABE(i + 1, col.status)]; });
  return markupOf(tasks.kanbanBoardHtml(cols, grouped));
}

/** Eine Spalte zuklappen und danach sauber zuruecklassen. */
function mitZugeklappt(status, fn) {
  tasks.toggleKanbanCol(status);
  try { return fn(); } finally { tasks.toggleKanbanCol(status); }
}

test('das Raster legt so viele Spalten, wie das Brett fuehrt', () => {
  // Gemessen am gezeichneten Brett (jede Spalte gefuellt) in breiten Fenstern:
  // dort stehen alle Spalten nebeneinander, keine faellt in eine zweite Rasterzeile.
  for (const breite of [1024, 1280, 1920]) {
    const raster = gilt(elementOf(brett(), '.kanban-board'), 'grid-template-columns', { env: at(DESKTOP, { width: breite }) }) ?? '';
    const spalten = Number(/^repeat\(\s*(\d+)/.exec(raster)?.[1]);
    assert.equal(spalten, tasks.KANBAN_COLS().length,
      `bei ${breite}px legt das Raster "${raster}", KANBAN_COLS() fuehrt ${tasks.KANBAN_COLS().length} - die ueberzaehligen fallen in eine zweite Rasterzeile`);
  }
});

test('jede Spalte traegt einen Knopf zum Zuklappen, keine anklickbare Ueberschrift', () => {
  const html = brett();
  for (const col of tasks.KANBAN_COLS()) {
    assert.match(html, new RegExp(`<button[^>]*data-kanban-toggle="${col.status}"`),
      `Spalte ${col.status} hat keinen Knopf`);
  }
  // KEIN Knopf ohne gemeldeten Zustand: ohne aria-expanded sagt er der
  // Tastaturbedienung nicht, was er bewirkt hat.
  assert.equal((html.match(/data-kanban-toggle=/g) ?? []).length,
    (html.match(/aria-expanded=/g) ?? []).length,
    'jeder Spaltenknopf meldet seinen Zustand');
});

test('eine zugeklappte Spalte versteckt ihren Koerper und behaelt ihren Zaehler', () => {
  const offen = brett();
  const zu = mitZugeklappt('done', brett);

  // DER GEGENFALL ZUERST - ohne ihn waere die Zusicherung auch dann gruen,
  // wenn der Koerper gar nicht mehr gezeichnet wuerde.
  assert.match(offen, /<div class="kanban-col__body" id="kanban-col-done"[^>]*>/,
    'offen steht der Koerper ohne hidden da');
  assert.ok(!/id="kanban-col-done"[^>]*hidden/.test(offen), 'und traegt kein hidden');

  assert.match(zu, /id="kanban-col-done"[^>]*hidden/, 'zugeklappt traegt der Koerper hidden');
  assert.match(zu, /data-kanban-toggle="done"[^>]*aria-expanded="false"/,
    'und der Knopf meldet es');
  assert.match(zu, /kanban-col--collapsed/, 'die Spalte ist als zugeklappt gezeichnet');

  // Der Zaehler bleibt: eine zugeklappte Spalte muss sagen koennen, wie viel
  // sie verbirgt, sonst klappt man sie zum Nachsehen wieder auf.
  assert.match(zu, /<span class="kanban-col__count">1<\/span>/,
    'der Zaehler steht weiter da');
});

test('die anderen Spalten bleiben vom Zuklappen unberuehrt', () => {
  const zu = mitZugeklappt('done', brett);
  assert.ok(!/id="kanban-col-open"[^>]*hidden/.test(zu), 'offen bleibt offen');
  assert.match(zu, /data-kanban-toggle="open"[^>]*aria-expanded="true"/,
    'und meldet das auch');
});

test('der Koerper ist ausblendbar, obwohl display: flex die UA-Regel sticht', async () => {
  // NICHT KOSMETIK: `.kanban-col__body` setzt `display: flex`, und eine
  // Klassenregel sticht das `[hidden] { display: none }` des Browsers. Ohne
  // diese Regel traegt eine zugeklappte Spalte ihr Attribut und steht trotzdem
  // sichtbar da - fuer Screenreader zugleich als versteckt ausgewiesen.
  const koerper = elementOf(brett(), '.kanban-col__body');
  assert.equal(gilt(koerper, 'display'), 'flex', 'der Koerper ist ein Flex-Container');

  // Seit R21 S9a die EINE globale Regel in reset.css statt einer je Klasse.
  const { globalHiddenRule } = await import('./css-rules.js');
  assert.ok(globalHiddenRule(), 'ohne die globale [hidden]-Regel waere hidden wirkungslos');
});

/**
 * Ein Brett, das `wireKanbanSortable` abfragen kann, ohne ein echtes DOM.
 * Gebraucht werden genau zwei Faehigkeiten: der Container findet das Brett, und
 * das Brett zaehlt seine Ablegezonen auf.
 */
function fakeBoard(zugeklappt = []) {
  const zonen = tasks.KANBAN_COLS().map((col) => ({ dataset: { dropZone: col.status } }));
  const board = { querySelectorAll: () => zonen };
  return { container: { querySelector: (sel) => (sel === '.kanban-board' ? board : null) }, zonen };
}

test('eine zugeklappte Spalte wird gar nicht erst als Ablegeziel verdrahtet', async () => {
  // DER RIEGEL HAT KEIN MARKUP, und deshalb steht er hier und nicht oben: eine
  // Ablegezone, die niemand verdrahtet, sieht im HTML aus wie jede andere.
  // SortableJS liest keine Sichtbarkeit - eine Instanz auf einem versteckten
  // Knoten nimmt weiter Karten an, und die verschwinden dann in einer Spalte,
  // die niemand sieht.
  const verdrahtet = async (status) => {
    globalThis.__sortableCalls = [];
    const { container } = fakeBoard();
    const zurueck = status ? (tasks.toggleKanbanCol(status), () => tasks.toggleKanbanCol(status)) : () => {};
    try {
      tasks.wireKanbanSortable(/** @type {any} */ (container));
      // makeSortable ist async; ein Tick reicht, der Stub loest sofort auf.
      await new Promise((r) => setTimeout(r, 0));
      return globalThis.__sortableCalls.map((c) => c.el.dataset.dropZone).sort();
    } finally {
      zurueck();
      delete globalThis.__sortableCalls;
    }
  };

  // DER GEGENFALL ZUERST: ohne ihn waere die Zusicherung auch dann gruen, wenn
  // ueberhaupt nichts mehr verdrahtet wuerde.
  const alle = await verdrahtet(null);
  assert.deepEqual(alle, tasks.KANBAN_COLS().map((c) => c.status).sort(),
    'offen wird jede Spalte verdrahtet');

  const ohneDone = await verdrahtet('done');
  assert.ok(!ohneDone.includes('done'),
    `die zugeklappte Spalte darf kein Ziel sein, verdrahtet wurde: ${ohneDone.join(', ')}`);
  assert.equal(ohneDone.length, tasks.KANBAN_COLS().length - 1,
    'und die anderen bleiben Ziele');
});

test('beide Beschriftungen liegen in allen Locales und sind nicht leer', async () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const { readdir } = await import('node:fs/promises');
  const dateien = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  assert.ok(dateien.length >= 20, `nur ${dateien.length} Locale-Dateien gefunden`);

  for (const datei of dateien) {
    const d = JSON.parse(await readFile(new URL(datei, dir), 'utf8'));
    for (const key of ['kanbanColCollapse', 'kanbanColExpand']) {
      const wert = d.tasks?.[key];
      assert.ok(typeof wert === 'string' && wert.trim(), `${datei}: tasks.${key} fehlt oder ist leer`);
      assert.ok(!wert.includes('[de:'), `${datei}: tasks.${key} traegt einen Platzhalter`);
    }
    assert.notEqual(d.tasks.kanbanColCollapse, d.tasks.kanbanColExpand,
      `${datei}: Zu- und Aufklappen tragen denselben Text`);
  }
});

test('alle Spaltenkoepfe gleich hoch: die Archiv-Aktion ist eine kompakte Zeilenaktion (A3 P2-1)', () => {
  // Gemessen 50/50/70/50px: der 44px-Knopf "Alles Erledigte archivieren"
  // hob nur den Erledigt-Kopf. Jetzt Kanon-Zeilenaktion, sichtbar so hoch wie
  // --target-sm, und JEDER Kopf haelt diese Hoehe als Mindesthoehe.
  const html = brett();
  const knopf = /<button[^>]*data-kanban-archive-done[^>]*>/.exec(html)?.[0] ?? '';
  assert.match(knopf, /class="row-action kanban-col__action"/, `Kanon row-action statt btn: ${knopf}`);
  assert.match(knopf, /aria-label="[^"]+"/, 'die Aktion hat einen Namen');

  const sm = token('--target-sm');
  const base = token('--target-base');
  // Jeder Kopf haelt die Aktionshoehe - auch die Koepfe ohne Aktion.
  for (const sel of ['[data-status="open"] .kanban-col__header', '[data-status="done"] .kanban-col__header']) {
    const hoehe = gilt(elementOf(brett(), sel), 'min-height') ?? '';
    assert.ok(hoehe.startsWith(`calc(${sm} `), `${sel}: jeder Kopf haelt die Aktionshoehe: ${hoehe}`);
  }
  const aktion = elementOf(brett(), '[data-kanban-archive-done]');
  assert.equal(gilt(aktion, 'height'), sm, 'die Aktion ist sichtbar kompakt');
  assert.equal(gilt(aktion, 'inset', { pseudo: 'before' }), `calc((${sm} - ${base}) / 2)`, 'die Treffflaeche waechst auf die Zielgroesse');
  assert.equal(gilt(aktion, 'position'), 'relative', 'die Aktion ist Bezugsrahmen ihrer Trefferflaeche');
});

// #1607: eine gesperrte Aufgabe (`task.locked`, "nur die Zugewiesenen duerfen
// aendern") trug ihr Schloss in der Liste, im Brett nicht - wer die Ansicht
// wechselte, verlor die Auskunft und erfuhr sie erst am abgelehnten Zug.
test('eine gesperrte Aufgabe traegt ihr Schloss auch auf der Brettkarte', () => {
  const gesperrt = { ...AUFGABE(7, 'open'), locked: 1 };
  const schloss = (html) => /<span[^>]*>\s*<i data-lucide="lock"[^>]*><\/i>\s*<\/span>/.exec(html)?.[0] ?? null;

  const inListe = schloss(markupOf(tasks.renderTaskCard(gesperrt)));
  assert.ok(inListe, 'die Listenzeile zeigt kein Schloss - die Sonde findet das Vorbild nicht');
  assert.match(inListe, /role="img"/);
  assert.match(inListe, /aria-label="tasks\.lockedBadge"/, 'das Zeichen nennt seinen Zustand');

  const karte = markupOf(tasks.renderKanbanCard(gesperrt));
  assert.equal(schloss(karte), inListe, 'die Brettkarte zeigt nicht dasselbe Zeichen wie die Liste');
  const meta = /<div class="kanban-card__meta">([\s\S]*?)<\/div>/.exec(karte)?.[1] ?? '';
  assert.ok(schloss(meta), 'das Schloss steht nicht in der Metazeile der Karte');

  // Und die andere Richtung: ohne Sperre kein Schloss, in keiner Ansicht.
  const offen = AUFGABE(8, 'open');
  assert.equal(schloss(markupOf(tasks.renderKanbanCard(offen))), null);
  assert.equal(schloss(markupOf(tasks.renderTaskCard(offen))), null);
});

// #1607: der Weiterschalt-Knopf ist ein Icon ohne Text. Sein Name war nur das
// Verb („In Bearbeitung setzen") - in einer Spalte mit zehn Karten zehnmal
// derselbe Name, und ein Screenreader konnte die Knoepfe nicht auseinander-
// halten. Der Name nennt jetzt die Aufgabe, der Tooltip bleibt beim Verb.
test('der Weiterschalt-Knopf einer Brettkarte nennt seine Aufgabe', () => {
  // Am gezeichneten Baum gelesen: ein Muster bis zum ersten `>` endete an
  // einem `>` im Titel, den lit-html als Wert setzt.
  const knopf = (task) => select(parseHtml(markupOf(tasks.renderKanbanCard(task))), 'button.kanban-card__status-btn')[0] ?? null;
  const name = (task) => knopf(task)?.getAttribute('aria-label') ?? null;
  const tooltip = (task) => knopf(task)?.getAttribute('title') ?? null;

  const a = { ...AUFGABE(1, 'open'), title: 'Waesche' };
  const b = { ...AUFGABE(2, 'open'), title: 'Einkauf' };
  assert.ok(name(a) && name(b), 'Reichweite: beide Karten tragen den Knopf');
  assert.notEqual(name(a), name(b), 'zwei Karten derselben Spalte tragen denselben Knopfnamen');

  for (const [status, key, verb] of [
    ['open', 'tasks.kanbanMoveToInProgressNamed', 'tasks.kanbanMoveToInProgress'],
    ['in_progress', 'tasks.kanbanMoveToDoneNamed', 'tasks.kanbanMoveToDone'],
    ['done', 'tasks.kanbanMoveToOpenNamed', 'tasks.kanbanMoveToOpen'],
  ]) {
    const task = { ...AUFGABE(3, status), title: 'Waesche' };
    assert.ok(name(task).startsWith(key), `${status}: ${name(task)}`);
    assert.ok(name(task).includes('Waesche'), `${status}: der Name nennt die Aufgabe nicht`);
    assert.equal(tooltip(task), verb, `${status}: der Tooltip bleibt das Verb`);
  }

  // Aus der Ablage fuehrt der Knopf zurueck - mit dem Namen, den die Liste
  // dafuer schon hat.
  const abgelegt = { ...AUFGABE(4, 'done'), title: 'Waesche', archived_at: '2026-10-01T10:00:00Z' };
  assert.ok(name(abgelegt).startsWith('tasks.unarchiveNamed'), name(abgelegt));

  // Der Titel ist Nutzereingabe und steht in einem Attribut.
  const boese = { ...AUFGABE(5, 'open'), title: 'a"><img src=x onerror=1>' };
  // Gemessen am gezeichneten Baum: ein Attributwert darf `<img` als Text
  // tragen (der Serialisierer maskiert dort nur `"` und `&`), ein Element
  // ausserhalb der Werte darf es nicht geben.
  const ohneWerte = markupOf(tasks.renderKanbanCard(boese)).replace(/="[^"]*"/g, '=""');
  assert.doesNotMatch(ohneWerte, /<img/, 'der Titel bricht aus dem Attribut aus');
  // Der Loader-Stub von t() haengt die Parameter als JSON an.
  assert.equal(name(boese), `tasks.kanbanMoveToInProgressNamed${JSON.stringify({ title: boese.title })}`,
    'der Name traegt den Titel als Wert, ganz');
});

/**
 * R22 (Critique a2, Persona Alex; D17/D22): EINE SPALTE HAT EINEN DECKEL.
 * "Offen" trug 158 Karten untereinander, jede mit Knoten und Zeichen, die der
 * Wechsel ins Brett im selben Frame baute (4x CPU: 282-338 ms, 4.100 Knoten).
 * Ab KANBAN_COL_CAP steht darunter "N weitere anzeigen", der Spaltenkopf zaehlt
 * weiter alle, und der Tipp zeigt die ganze Spalte.
 */
test('R22: eine Spalte zeigt hoechstens KANBAN_COL_CAP Karten, darunter "N weitere anzeigen"', async () => {
  const cols = tasks.KANBAN_COLS();
  const cap = tasks.KANBAN_COL_CAP;
  assert.equal(cap, 50, 'der Deckel liegt bei 50 Karten (D17)');
  const grouped = {};
  for (const col of cols) grouped[col.status] = [];
  for (let i = 1; i <= cap + 12; i++) grouped.open.push(AUFGABE(i, 'open'));
  grouped.done.push(AUFGABE(900, 'done'));
  const html = markupOf(tasks.kanbanBoardHtml(cols, grouped));
  const offen = html.match(/data-status="open"[\s\S]*?(?=<div class="kanban-col[ "])/)[0];
  assert.equal((offen.match(/class="kanban-card /g) ?? []).length, cap, 'mehr Karten als der Deckel');
  assert.match(offen, /<span class="kanban-col__count">62<\/span>/, 'der Spaltenkopf zaehlt alle Karten');
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert.ok(de.tasks.kanbanShowMore, 'tasks.kanbanShowMore fehlt in de.json');
  assert.match(offen, /<button type="button" class="kanban-col__more" data-kanban-more="open">/, 'ohne Knopf bleibt der Rest unerreichbar');
  assert.doesNotMatch(html.replace(offen, ''), /kanban-col__more/, 'eine Spalte unter dem Deckel traegt keinen Knopf');
  tasks.showWholeKanbanCol('open');
  const ganz = markupOf(tasks.kanbanBoardHtml(cols, grouped));
  assert.equal((ganz.match(/class="kanban-card /g) ?? []).length, cap + 13, 'nach dem Tipp steht die ganze Spalte');
  assert.doesNotMatch(ganz, /kanban-col__more/);
});

// R23 S11 (Critique G2 P3 "Kanban ⏵ mehrdeutig"): "In Bearbeitung setzen"
// trug das Abspielzeichen eines Medienspielers. Der Knopf sagt einen STATUS
// an wie seine Geschwister (Haken = erledigt, Pfeil zurueck = wieder offen).
test('R23: der Weiterschalt-Knopf der Karte traegt kein Abspielzeichen', async () => {
  const zeichen = (/** @type {any} */ task) => elementOf(markupOf(tasks.renderKanbanCard(task)), 'button.kanban-card__status-btn [data-lucide]').getAttribute('data-lucide');
  assert.equal(zeichen(AUFGABE(1, 'open')), 'circle-dot-dashed', 'offen -> in Bearbeitung: der Status, kein Abspielen');
  for (const task of [AUFGABE(1, 'open'), AUFGABE(1, 'in_progress'), AUFGABE(1, 'done'), { ...AUFGABE(1, 'done'), archived_at: '2026-10-01T10:00:00Z' }]) {
    assert.notEqual(zeichen(task), 'circle-play', `${task.status}${task.archived_at ? ' (abgelegt)' : ''}`);
  }
});

// R24 (Critique G2-Aufgaben-P3-1): die LEERE Ablage nahm ein Viertel des
// Bretts ("Keine Aufgaben" in 280px neben drei arbeitenden Spalten). Leer ist
// sie am Desktop nur so breit wie ihr Kopf - und bleibt Ablageziel.
test('R24: die leere Ablage ist nur ihr Kopf breit, die gefuellte eine volle Spalte', () => {
  const cols = tasks.KANBAN_COLS();
  const grouped = /** @type {Record<string, any[]>} */ ({});
  for (const col of cols) grouped[col.status] = [];
  grouped.open.push(AUFGABE(1, 'open'));
  const leer = markupOf(tasks.kanbanBoardHtml(cols, grouped));
  assert.match(leer, /class="kanban-col kanban-col--vacant" data-status="archived"/, 'die leere Ablage traegt ihre Marke');
  assert.match(leer, /data-drop-zone="archived"/, 'und bleibt Ablageziel');
  assert.equal((leer.match(/kanban-col--vacant/g) ?? []).length, 1, 'nur die Ablage, keine leere Arbeitsspalte');
  grouped.archived.push({ ...AUFGABE(2, 'done'), archived_at: '2026-10-01T10:00:00Z' });
  assert.doesNotMatch(markupOf(tasks.kanbanBoardHtml(cols, grouped)), /kanban-col--vacant/, 'mit Karte ist sie eine volle Spalte');
  const raster = (/** @type {number} */ breite) => gilt(elementOf(leer, '.kanban-board'), 'grid-template-columns', { env: at(DESKTOP, { width: breite }) });
  assert.equal(raster(1280), `repeat(${cols.length - 1}, minmax(0, 1fr)) max-content`,
    'die arbeitenden Spalten teilen sich den Rest, die Ablage nimmt ihre Inhaltsbreite');
  assert.equal(raster(1024), raster(1280), 'ab der Stufe, an der alle Spalten nebeneinander stehen');
  assert.equal(raster(900), 'repeat(2, minmax(0, 1fr))', 'darunter gilt das Raster des Bretts');
});

// R24 (Critique G2-Aufgaben-P3-4): der Weiterschalt-Knopf war ein 24px-Kreis
// mit wechselndem Zeichen; das Verb stand nur im Tooltip. Jetzt steht es da.
test('R24: der Weiterschalt-Knopf traegt sein Verb sichtbar, der Name nennt weiter die Aufgabe', () => {
  const verb = (task) => /<span class="kanban-card__status-verb">([^<]*)<\/span>/.exec(markupOf(tasks.renderKanbanCard(task)))?.[1];
  assert.equal(verb(AUFGABE(1, 'open')), 'tasks.detailStart');
  assert.equal(verb(AUFGABE(1, 'in_progress')), 'tasks.detailFinish');
  assert.equal(verb(AUFGABE(1, 'done')), 'tasks.detailReopen');
  assert.equal(verb({ ...AUFGABE(1, 'done'), archived_at: '2026-10-01T10:00:00Z' }), 'tasks.kanbanRestore');
  assert.match(markupOf(tasks.renderKanbanCard(AUFGABE(1, 'open'))), /aria-label="[^"]*kanbanMoveToInProgressNamed/,
    'der Name nennt weiter Handlung UND Aufgabe (#1607)');
  // Mobil ist die Karte eine Zeile: dort bleibt der Kreis, das Verb geht.
  const verbEl = () => elementOf(markupOf(tasks.renderKanbanCard(AUFGABE(1, 'open'))), '.kanban-card__status-verb');
  assert.equal(gilt(verbEl(), 'display', { env: PHONE }), 'none', 'unter 640px kostete das Verb dem Titel 90px');
  assert.equal(gilt(verbEl(), 'display', { env: at(PHONE, { width: 639 }) }), 'none');
  assert.notEqual(gilt(verbEl(), 'display', { env: at(DESKTOP, { width: 640 }) }), 'none', 'ab 640px steht es da');
});
