/**
 * Test: Verlauf der geteilten Ausgaben - "Mehr laden" und Tagesdatum (#1309)
 * Zweck: Der Verlauf lud nur die letzten 12 Eintraege, und eine aeltere Zahlung
 *        liess sich in der Oberflaeche nicht stornieren. Jetzt haengt "Mehr
 *        laden" die naechste Seite an (Cursor vom Server), und der Storno-Knopf
 *        an einem nachgeladenen Eintrag ist derselbe wie auf Seite eins.
 *
 *        Gefahren wird ueber den ECHTEN Klickweg: `onActivityClick` ist der
 *        Lauscher, den `renderMain` an `.split-activity` haengt (das haelt
 *        test:budget-readonly-ui fest), und jeder Klick kommt aus dem Markup,
 *        das die Seite selbst gezeichnet hat. Antworten loest der Test von Hand
 *        auf (`globalThis.__apiStub`), damit die Reihenfolge WIRKLICH verdreht
 *        werden kann - eine Antwort nach einem Gruppenwechsel, ein zweiter Klick
 *        waehrend die erste Seite unterwegs ist.
 *
 *        Das Datum laeuft durch das echte `zonedDateKey` (public/shared/timezone.ts
 *        stubt der Loader nicht); `formatDate` ist gestubt und reicht den Key
 *        durch, der Test sieht also genau den Tag, den die Seite waehlt.
 * Ausfuehren: npm run test:split-activity-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { litDocument, markupOf, nodesMarkup } from './lit-markup.js';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {} };

const { installMiniDom } = await import('./mini-dom.js');
const miniDomAbraeumen = installMiniDom();

const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const { setDisplayTimeZone, _resetDisplayTimeZoneCache } = await import('../public/shared/timezone.ts');
const { __test: split } = await import('../public/pages/split-expenses/index.ts');

test.after(() => miniDomAbraeumen());

function withAccess(modules, fn) {
  setPermissions({ admin: false, modules, widgets: {}, capabilities: {} });
  try { return fn(); } finally { clearPermissions(); }
}

// Groessere id = spaeterer Zeitpunkt (eine Minute je id): eine absteigende
// id-Liste ist damit auch in der Reihenfolge des Servers (created_at absteigend).
const zeitpunkt = (id) => new Date(Date.UTC(2026, 8, 20, 10, 0, 0) + id * 60000).toISOString().replace('.000Z', 'Z');

function eintrag(id, extra = {}) {
  return { id, type: 'expense_created', entity_type: 'expense', entity_id: id, actor_name: 'Alex', created_at: zeitpunkt(id), ...extra };
}

function zahlung(id, settlementId, extra = {}) {
  return eintrag(id, {
    type: 'payment_registered', entity_type: 'settlement', entity_id: settlementId,
    settlement: {
      id: settlementId, payer_id: 3, payer_name: 'Emma', payee_id: 1, payee_name: 'Alex',
      amount_minor: 2000, amount: '20.00', currency: 'EUR', reversed_at: null, can_reverse: true, ...extra,
    },
  });
}

/** Klick auf ein Element aus dem ECHTEN Markup - Attribute kommen von dort. */
function klickAus(html, selector) {
  const knopf = html.match(new RegExp(`<button [^>]*${selector}[^>]*>`));
  assert.ok(knopf, `kein Knopf ${selector} im Markup`);
  const dataset = {};
  for (const [, name, wert] of knopf[0].matchAll(/data-([\w-]+)(?:="([^"]*)")?/g)) {
    dataset[name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = wert ?? '';
  }
  return {
    target: {
      closest: (sel) => {
        const m = sel.match(/^\[data-([\w-]+)\]$/);
        return m && m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase()) in dataset ? { dataset } : null;
      },
    },
  };
}

/** Ein Versprechen, das der Test selbst aufloest. */
function offen() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

/**
 * Buehne: eine Gruppe mit geladenem Verlauf, `.split-activity` als Kasten, den
 * renderActivityBox neu zeichnet. `gets` sammelt jeden GET-Pfad, `antwort`
 * entscheidet je Pfad (Funktion, die ein Versprechen oder einen Wert liefert).
 */
function buehne({ activity, cursor, antwort, groupId = 2, modus = 'write' }) {
  const gets = [];
  const posts = [];
  const box = {
    html: '',
    ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { this.html = nodesMarkup(n); },
    insertAdjacentHTML(_p, m) { this.html += m; },
    querySelector: () => ({ focus() {} }),
  };
  // Alles ausser dem Verlauf: ein stummes Element, damit renderAll() nach
  // einem Storno durchlaeuft (Kopf, Gruppen, Hauptteil).
  const leer = {
    hidden: false, removeAttribute() {}, ownerDocument: litDocument, replaceChildren() {}, insertAdjacentHTML() {},
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
  };
  const vorher = { ...split.state };
  Object.assign(split.state, {
    activeGroupId: groupId, groupStatus: 'active', user: null,
    groups: [{ id: groupId, name: 'Urlaub Ostsee', type: 'trip', description: '' }, { id: 5, name: 'WG', type: 'household', description: '' }],
    expenses: [], balances: { balances: [], simplified_debts: [] },
    meta: { currencies: ['EUR'], default_currency: 'EUR' },
    activity, activityCursor: cursor, activityGroupId: groupId, activityLoadingMore: false,
  });
  split.renderMainForTest(/** @type {any} */ ({ querySelector: (sel) => (sel === '.split-activity' ? box : leer) }));
  globalThis.__apiStub = {
    get: async (path) => { gets.push(path); return antwort(path); },
    post: async (path, body) => { posts.push([path, body]); return { data: {} }; },
  };
  globalThis.__confirmModal = async () => true;
  setPermissions({ admin: false, modules: { budget: modus }, widgets: {}, capabilities: {} });
  const zeichne = () => { box.replaceChildren(); box.insertAdjacentHTML('beforeend', markupOf(split.renderActivity())); return box.html; };
  zeichne();
  return {
    box, gets, posts, zeichne,
    abbauen() {
      clearPermissions();
      delete globalThis.__apiStub;
      delete globalThis.__confirmModal;
      Object.assign(split.state, vorher);
    },
  };
}

const CURSOR = { before_at: '2026-09-20T10:00:00Z', before_id: 12 };
const ersteSeite = () => Array.from({ length: 12 }, (_, i) => eintrag(100 - i));

test('"Mehr laden" steht nur, solange der Server eine weitere Seite meldet - bei jedem Recht und im Archiv', () => {
  const vorher = { ...split.state };
  try {
    for (const modus of ['write', 'read']) {
      for (const archiviert of [false, true]) {
        Object.assign(split.state, { activity: ersteSeite(), activityCursor: CURSOR, activityLoadingMore: false, groupStatus: archiviert ? 'archived' : 'active' });
        const html = withAccess({ budget: modus }, () => markupOf(split.renderActivity()));
        assert.match(html, /<button type="button" class="btn btn--secondary split-activity-more" data-activity-more>splitExpenses\.loadMoreActivity<\/button>/, `${modus} archiv=${archiviert}`);
      }
    }
    Object.assign(split.state, { activity: ersteSeite(), activityCursor: null, groupStatus: 'active' });
    assert.doesNotMatch(withAccess({ budget: 'write' }, () => markupOf(split.renderActivity())), /data-activity-more/, 'alles geladen');
    Object.assign(split.state, { activity: ersteSeite(), activityCursor: CURSOR, activityLoadingMore: true });
    assert.match(withAccess({ budget: 'write' }, () => markupOf(split.renderActivity())), /data-activity-more aria-disabled="true" aria-busy="true"/, 'waehrend des Ladens gesperrt');
  } finally { Object.assign(split.state, vorher); }
});

test('Mehr laden: Klick aus dem Markup holt die Seite hinter dem Cursor und haengt sie an', async () => {
  const b = buehne({
    activity: ersteSeite(), cursor: CURSOR,
    antwort: () => ({ data: [eintrag(88), zahlung(87, 7)], pagination: { limit: 12, has_more: false, next_cursor: null } }),
  });
  try {
    await split.onActivityClick(/** @type {any} */ (klickAus(b.box.html, 'data-activity-more')));
    assert.deepEqual(b.gets, ['/split-expenses/groups/2/activity?limit=12&before_at=2026-09-20T10%3A00%3A00Z&before_id=12']);
    assert.deepEqual(split.state.activity.map((a) => a.id), [...ersteSeite().map((a) => a.id), 88, 87]);
    assert.equal(split.state.activityCursor, null);
    assert.match(b.box.html, /data-reverse-settlement="7"/, 'der nachgeladene Eintrag steht im Kasten');
    assert.doesNotMatch(b.box.html, /data-activity-more/, 'letzte Seite: kein Knopf mehr');
  } finally { b.abbauen(); }
});

test('Mehr laden: ein zweiter Klick waehrend die Seite unterwegs ist, laedt nicht doppelt', async () => {
  const seite = offen();
  const b = buehne({ activity: ersteSeite(), cursor: CURSOR, antwort: () => seite.promise });
  try {
    const klick = klickAus(b.box.html, 'data-activity-more');
    const erster = split.onActivityClick(/** @type {any} */ (klick));
    const zweiter = split.onActivityClick(/** @type {any} */ (klick));
    assert.match(b.box.html, /data-activity-more aria-disabled="true" aria-busy="true"/, 'der Knopf ist gesperrt');
    seite.resolve({ data: [eintrag(88)], pagination: { limit: 12, has_more: true, next_cursor: { before_at: '2026-09-19T08:00:00Z', before_id: 88 } } });
    await Promise.all([erster, zweiter]);
    assert.equal(b.gets.length, 1);
    assert.deepEqual(split.state.activity.map((a) => a.id).filter((id) => id === 88), [88], 'einmal angehaengt');
    assert.deepEqual(split.state.activityCursor, { before_at: '2026-09-19T08:00:00Z', before_id: 88 });
    assert.match(b.box.html, /data-activity-more>/, 'weitere Seite: der Knopf ist wieder bedienbar');
  } finally { b.abbauen(); }
});

test('Mehr laden: eine Antwort nach dem Gruppenwechsel haengt nichts an die neue Gruppe', async () => {
  const alteSeite = offen();
  const b = buehne({
    activity: ersteSeite(), cursor: CURSOR,
    antwort: (path) => {
      if (path.includes('/groups/2/activity')) return alteSeite.promise;
      if (path.includes('/groups/5/activity')) return { data: [eintrag(500)], pagination: { limit: 12, offset: 0, has_more: false, next_cursor: null } };
      return { data: [] };
    },
  });
  try {
    const laden = split.onActivityClick(/** @type {any} */ (klickAus(b.box.html, 'data-activity-more')));
    split.state.activeGroupId = 5;
    await split.loadGroupData();
    assert.deepEqual(split.state.activity.map((a) => a.id), [500]);
    alteSeite.resolve({ data: [eintrag(88)], pagination: { limit: 12, has_more: true, next_cursor: { before_at: 'x', before_id: 1 } } });
    await laden;
    assert.deepEqual(split.state.activity.map((a) => a.id), [500], 'die alte Seite ist verworfen');
    assert.equal(split.state.activityCursor, null, 'und ihr Cursor auch');
    assert.equal(split.state.activityGroupId, 5);
  } finally { b.abbauen(); }
});

test('#3803: a load of the group before, still running when the page goes to another one, writes nothing there', async () => {
  const { showGroup } = await import('../public/pages/split-expenses/data.ts');
  /** @type {PromiseWithResolvers<void>} */
  const late = Promise.withResolvers();
  const b = buehne({
    activity: ersteSeite(), cursor: null,
    antwort: async (/** @type {string} */ path) => {
      await late.promise;
      if (path.includes('/activity')) return { data: [eintrag(500)], pagination: { limit: 12, offset: 0, has_more: false, next_cursor: null } };
      if (path.includes('/members')) return { data: [{ id: 1, display_name: 'Old group' }] };
      if (path.includes('/balances')) return { data: { balances: [{ user_id: 1, amount: 9 }], simplified_debts: [] } };
      return { data: [] };
    },
  });
  try {
    const loading = split.loadGroupData();
    const members = /** @type {any} */ ([{ id: 7, display_name: 'New group' }]);
    assert.equal(showGroup(5, members), true);
    late.resolve(undefined);
    await loading;
    assert.equal(split.state.activeGroupId, 5);
    assert.deepEqual(split.state.groupMembers, members, 'the members of the new group stay');
    assert.deepEqual(split.state.balances.balances, [], 'no balance of the old group');
    assert.notEqual(split.state.activity[0].id, 500);

    // The group it is on already: a load that runs for it still counts.
    const again = split.loadGroupData();
    showGroup(5, members);
    await again;
    assert.equal(split.state.activity[0].id, 500);
  } finally { b.abbauen(); }
});

test('Gruppenwechsel faengt vorn an, mit der Seitengroesse 12', async () => {
  const b = buehne({
    activity: [...ersteSeite(), eintrag(88)], cursor: null,
    antwort: (path) => (path.includes('/activity') ? { data: [eintrag(500)], pagination: { limit: 12, offset: 0, has_more: true, next_cursor: CURSOR } } : { data: [] }),
  });
  try {
    split.state.activeGroupId = 5;
    await split.loadGroupData();
    assert.deepEqual(b.gets.filter((p) => p.includes('/activity')), ['/split-expenses/groups/5/activity?limit=12']);
    assert.deepEqual(split.state.activityCursor, CURSOR);
  } finally { b.abbauen(); }
});

test('Storno an einem nachgeladenen Eintrag: POST an dessen Zahlung, danach bleibt die Tiefe', async () => {
  // Der Server: Seite 1 (12 Eintraege), Seite 2 mit der Zahlung 7. Nach dem
  // Storno steht vorn ein neuer Eintrag (payment_reversed), die Zahlung ist
  // storniert.
  let storniert = false;
  const serverListe = () => [
    ...(storniert ? [eintrag(200, { type: 'payment_reversed', entity_type: 'settlement', entity_id: 7 })] : []),
    ...ersteSeite(),
    zahlung(87, 7, storniert ? { reversed_at: '2026-09-21T08:00:00Z', can_reverse: false } : {}),
    eintrag(86),
  ];
  const b = buehne({
    activity: ersteSeite(), cursor: CURSOR,
    antwort: (path) => {
      if (!path.includes('/activity')) return { data: [] };
      const q = new URL(path, 'http://x').searchParams;
      const liste = serverListe();
      const ab = q.get('before_id') ? liste.findIndex((a) => a.id === Number(q.get('before_id'))) + 1 : 0;
      const seite = liste.slice(ab, ab + Number(q.get('limit')));
      const mehr = ab + seite.length < liste.length;
      const last = seite[seite.length - 1];
      return { data: seite, pagination: { limit: Number(q.get('limit')), has_more: mehr, next_cursor: mehr ? { before_at: last.created_at, before_id: last.id } : null } };
    },
  });
  try {
    // Der Cursor, wie ihn dieser Server-Doppel nach Seite 1 geliefert haette.
    split.state.activityCursor = { before_at: zeitpunkt(89), before_id: 89 };
    b.zeichne();
    await split.onActivityClick(/** @type {any} */ (klickAus(b.box.html, 'data-activity-more')));
    assert.deepEqual(split.state.activity.slice(-2).map((a) => a.id), [87, 86]);
    const post = globalThis.__apiStub.post;
    globalThis.__apiStub.post = async (...args) => { storniert = true; return post(...args); };
    await split.onActivityClick(/** @type {any} */ (klickAus(b.box.html, 'data-reverse-settlement="7"')));
    assert.deepEqual(b.posts, [['/split-expenses/groups/2/settlements/7/reverse', {}]]);
    // Nach dem Neuladen: die Zahlung ist noch geladen, jetzt als storniert.
    const nachher = split.state.activity.find((a) => a.id === 87);
    assert.ok(nachher, 'die stornierte Zahlung ist nach dem Neuladen noch im Verlauf');
    assert.equal(/** @type {any} */ (nachher.settlement).reversed_at, '2026-09-21T08:00:00Z');
    assert.equal(split.state.activity[0].id, 200, 'der Storno-Eintrag steht vorn');
    assert.equal(new Set(split.state.activity.map((a) => a.id)).size, split.state.activity.length, 'keine Dubletten');
    // Die erste Abfrage nach dem Storno fragt die ganze bisherige Tiefe (+1 fuer den neuen Eintrag).
    const nachStorno = b.gets.filter((p) => p.includes('/activity') && !p.includes('before_id'));
    assert.equal(new URL(nachStorno.at(-1), 'http://x').searchParams.get('limit'), '15');
  } finally { b.abbauen(); }
});

test('Neuladen in derselben Gruppe blaettert nach, bis der bisher letzte Eintrag wieder da ist', async () => {
  // 30 von 60 Eintraegen geladen; der Server liefert je Anfrage hoechstens 20 -
  // der Rest muss per Cursor nachkommen, sonst schrumpft der Verlauf.
  const liste = Array.from({ length: 60 }, (_, i) => eintrag(1000 - i));
  const b = buehne({
    activity: liste.slice(0, 30), cursor: { before_at: liste[29].created_at, before_id: 971 },
    antwort: (path) => {
      if (!path.includes('/activity')) return { data: [] };
      const q = new URL(path, 'http://x').searchParams;
      const ab = q.get('before_id') ? liste.findIndex((a) => a.id === Number(q.get('before_id'))) + 1 : 0;
      const seite = liste.slice(ab, ab + Math.min(20, Number(q.get('limit'))));
      const mehr = ab + seite.length < liste.length;
      return { data: seite, pagination: { has_more: mehr, next_cursor: mehr ? { before_at: seite.at(-1).created_at, before_id: seite.at(-1).id } : null } };
    },
  });
  try {
    await split.loadGroupData();
    assert.ok(split.state.activity.length >= 30, `Tiefe gehalten (${split.state.activity.length})`);
    assert.ok(split.state.activity.some((a) => a.id === 971), 'der bisher letzte Eintrag ist wieder geladen');
    assert.ok(split.state.activityCursor, 'und es geht weiter');
  } finally { b.abbauen(); }
});

// --------------------------------------------------------------------------
// Ausgabenliste seitenweise (#2108). Die Route paginiert (30 je Seite), die
// Seite fragte einmal ohne limit/offset und las `pagination` nie: eine Gruppe
// zeigte ihre 30 juengsten Ausgaben, die 31. liess sich weder oeffnen noch
// bearbeiten. Jetzt dasselbe "Mehr laden" wie im Verlauf, und ein Neuladen
// (nach Bearbeiten/Loeschen) behaelt die geladene Tiefe.
// --------------------------------------------------------------------------

// Alle am selben Tag in derselben Sekunde - die Reihenfolge der Route ist dann
// id absteigend (wie seit #2108 auf dem Server).
function ausgabe(id, extra = {}) {
  return { id, title: `Ausgabe ${id}`, amount: '5.00', currency: 'EUR', payer_name: 'Alex', category: 'other', expense_date: '2026-09-01', created_at: '2026-09-01 10:00:00', ...extra };
}

/** Liegt `e` in der Reihenfolge der Route hinter dem Cursor? (Datum, Anlage, id - je absteigend) */
function hinterCursor(e, q) {
  if (e.expense_date !== q.get('before_date')) return e.expense_date < q.get('before_date');
  if (e.created_at !== q.get('before_at')) return e.created_at < q.get('before_at');
  return e.id < Number(q.get('before_id'));
}

/**
 * Buehne fuer die Ausgabenliste: `#split-expense-list` ist der Kasten, den
 * renderExpenseBox neu zeichnet. Der Server-Doppel beantwortet limit, offset
 * und den Cursor wie die Route (has_more genau, next_cursor aus der letzten
 * Zeile), je Gruppe aus `server[groupId]`.
 */
function ausgabenBuehne({ server, antwort = null, groupId = 2, modus = 'write', geladen = null }) {
  const gets = [];
  const box = {
    html: '',
    ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { this.html = nodesMarkup(n); },
    insertAdjacentHTML(_p, m) { this.html += m; },
    querySelector: () => ({ focus() {} }),
  };
  const leer = {
    hidden: false, removeAttribute() {}, ownerDocument: litDocument, replaceChildren() {}, insertAdjacentHTML() {},
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
  };
  const vorher = { ...split.state };
  Object.assign(split.state, {
    activeGroupId: groupId, groupStatus: 'active', user: null, category: '',
    groups: [{ id: groupId, name: 'Urlaub Ostsee', type: 'trip', description: '' }, { id: 5, name: 'WG', type: 'household', description: '' }],
    expenses: [], expensesCursor: null, expensesKey: null, expensesLoadingMore: false,
    balances: { balances: [], simplified_debts: [] }, activity: [], activityCursor: null, activityGroupId: null,
    meta: { currencies: ['EUR'], default_currency: 'EUR' },
    ...(geladen || {}),
  });
  split.renderMainForTest(/** @type {any} */ ({ querySelector: (sel) => (sel === '#split-expense-list' ? box : leer) }));
  const routeAntwort = (path) => {
    const m = path.match(/\/groups\/(\d+)\/expenses\?/);
    if (!m) return { data: [] };
    const q = new URL(path, 'http://x').searchParams;
    const liste = (server[m[1]] || []).filter((e) => !q.get('category') || e.category === q.get('category'));
    const limit = Number(q.get('limit') || 30);
    const offset = Number(q.get('offset') || 0);
    const rest = (q.get('before_id') ? liste.filter((e) => hinterCursor(e, q)) : liste).slice(offset);
    const data = rest.slice(0, limit);
    const mehr = rest.length > limit;
    const last = data.at(-1);
    return { data, pagination: { limit, has_more: mehr, next_cursor: mehr ? { before_date: last.expense_date, before_at: last.created_at, before_id: last.id } : null } };
  };
  globalThis.__apiStub = {
    get: async (path) => { gets.push(path); return (antwort && antwort(path)) ?? routeAntwort(path); },
  };
  setPermissions({ admin: false, modules: { budget: modus }, widgets: {}, capabilities: {} });
  const zeichne = () => {
    box.replaceChildren();
    box.insertAdjacentHTML('beforeend', markupOf(split.renderExpenses(split.state.groupStatus === 'archived' || modus === 'read')));
    return box.html;
  };
  return {
    box, gets, zeichne,
    ausgabenGets: () => gets.filter((p) => p.includes('/expenses')),
    abbauen() {
      clearPermissions();
      delete globalThis.__apiStub;
      Object.assign(split.state, vorher);
    },
  };
}

const einunddreissig = () => Array.from({ length: 31 }, (_, i) => ausgabe(131 - i));

/** Die Abfrage eines GET-Pfads als Objekt - der Cursor ist dort lesbar. */
const abfrage = (path) => Object.fromEntries(new URL(path, 'http://x').searchParams);
const CURSOR_102 = { before_date: '2026-09-01', before_at: '2026-09-01 10:00:00', before_id: '102' };

test('Ausgaben (#2108): 31 Ausgaben zeigen "Mehr laden", der Klick holt die 31. - bei jedem Recht und im Archiv', async () => {
  for (const modus of ['write', 'read']) {
    for (const archiviert of [false, true]) {
      const b = ausgabenBuehne({ server: { 2: einunddreissig() }, modus });
      try {
        split.state.groupStatus = archiviert ? 'archived' : 'active';
        await split.loadGroupData();
        assert.deepEqual(b.ausgabenGets(), ['/split-expenses/groups/2/expenses?limit=30'], 'erste Seite mit der Seitengroesse der Route');
        assert.equal(split.state.expenses.length, 30);
        const html = b.zeichne();
        assert.match(html, /<button type="button" class="btn btn--secondary split-expenses-more" data-expenses-more>splitExpenses\.loadMoreActivity<\/button>/, `${modus} archiv=${archiviert}`);
        assert.doesNotMatch(html, /data-expense-(?:id|view)="101"/, 'die 31. steht noch nicht da');
        await split.onExpenseListClick(/** @type {any} */ (klickAus(html, 'data-expenses-more')));
        assert.equal(b.ausgabenGets().length, 2);
        assert.deepEqual(abfrage(b.ausgabenGets()[1]), { limit: '30', ...CURSOR_102 }, 'hinter dem Cursor der letzten Zeile, kein offset');
        assert.equal(split.state.expenses.length, 31);
        assert.match(b.box.html, /data-expense-(?:id|view)="101"/, 'die 31. steht im Kasten und laesst sich oeffnen');
        assert.doesNotMatch(b.box.html, /data-expenses-more/, 'alles geladen: kein Knopf mehr');
      } finally { b.abbauen(); }
    }
  }
});

test('Ausgaben (#2108): genau 30 Ausgaben - kein "Mehr laden"', async () => {
  const b = ausgabenBuehne({ server: { 2: einunddreissig().slice(0, 30) } });
  try {
    await split.loadGroupData();
    assert.equal(split.state.expenses.length, 30);
    assert.equal(split.state.expensesCursor, null);
    assert.doesNotMatch(b.zeichne(), /data-expenses-more/);
  } finally { b.abbauen(); }
});

test('Ausgaben (#2108): nach Bearbeiten und Loeschen bleibt die geladene Tiefe', async () => {
  const server = { 2: einunddreissig() };
  const b = ausgabenBuehne({ server });
  try {
    await split.loadGroupData();
    await split.onExpenseListClick(/** @type {any} */ (klickAus(b.zeichne(), 'data-expenses-more')));
    assert.equal(split.state.expenses.length, 31);
    // Bearbeiten der 31. - der Speicherweg laedt danach loadGroupData().
    server[2] = server[2].map((e) => (e.id === 101 ? { ...e, title: 'Fähre zurück' } : e));
    await split.loadGroupData();
    assert.equal(split.state.expenses.length, 31, 'nicht auf 30 zurueckgefallen');
    assert.equal(split.state.expenses.find((e) => e.id === 101)?.title, 'Fähre zurück', 'die bearbeitete Ausgabe steht mit neuem Titel da');
    assert.equal(new URL(b.ausgabenGets().at(-1), 'http://x').searchParams.get('limit'), '32', 'die bisherige Tiefe in einer Abfrage');
    // Loeschen weiter oben: die 31. bleibt in der Liste.
    server[2] = server[2].filter((e) => e.id !== 120);
    await split.loadGroupData();
    assert.deepEqual(split.state.expenses.map((e) => e.id), server[2].map((e) => e.id), 'alle verbliebenen, keine Dublette');
    assert.ok(split.state.expenses.some((e) => e.id === 101));
    assert.equal(split.state.expensesCursor, null);
  } finally { b.abbauen(); }
});

test('Ausgaben (#2108): Neuladen blaettert nach, bis die bisher letzte Ausgabe wieder da ist', async () => {
  // 150 Ausgaben, 130 geladen: mehr als eine Abfrage (Obergrenze 100) - der
  // Rest muss per Cursor nachkommen, sonst schrumpft die Liste.
  const liste = Array.from({ length: 150 }, (_, i) => ausgabe(1000 - i));
  const b = ausgabenBuehne({
    server: { 2: liste },
    geladen: { expenses: liste.slice(0, 130), expensesCursor: { before_date: '2026-09-01', before_at: '2026-09-01 10:00:00', before_id: 871 }, expensesKey: '2|' },
  });
  try {
    await split.loadGroupData();
    assert.deepEqual(b.ausgabenGets().map(abfrage), [
      { limit: '100' },
      { limit: '100', before_date: '2026-09-01', before_at: '2026-09-01 10:00:00', before_id: '901' },
    ]);
    assert.ok(split.state.expenses.some((e) => e.id === 871), 'die bisher letzte Ausgabe ist wieder geladen');
    assert.equal(split.state.expensesCursor, null);
  } finally { b.abbauen(); }
});

test('Ausgaben (#2108): Gruppenwechsel und Kategoriewechsel beginnen bei Seite 1', async () => {
  const b = ausgabenBuehne({ server: { 2: einunddreissig(), 5: [ausgabe(500)] } });
  try {
    await split.loadGroupData();
    await split.onExpenseListClick(/** @type {any} */ (klickAus(b.zeichne(), 'data-expenses-more')));
    split.state.activeGroupId = 5;
    await split.loadGroupData();
    assert.equal(b.ausgabenGets().at(-1), '/split-expenses/groups/5/expenses?limit=30');
    assert.deepEqual(split.state.expenses.map((e) => e.id), [500]);
    split.state.activeGroupId = 2;
    await split.loadGroupData();
    await split.onExpenseListClick(/** @type {any} */ (klickAus(b.zeichne(), 'data-expenses-more')));
    assert.equal(split.state.expenses.length, 31);
    split.state.category = 'travel';
    await split.loadGroupData();
    assert.equal(b.ausgabenGets().at(-1), '/split-expenses/groups/2/expenses?limit=30&budget_category=travel', 'ein neuer Filter fragt neu, ohne die alte Tiefe');
  } finally { b.abbauen(); }
});

test('Ausgaben (#2108): loescht jemand zwischen zwei Seiten eine Ausgabe weiter oben, fehlt keine', async () => {
  // Mit `offset = geladene Zahl` rutschte die 31. nach dem Loeschen der 1. auf
  // Platz 30, die Abfrage ab 30 begann hinter ihr - sie fehlte, und der Knopf
  // verschwand trotzdem (Codex-Befund auf #2112). Der Cursor haengt an der
  // letzten gesehenen Zeile, nicht an einer Zeilenzahl.
  const server = { 2: einunddreissig() };
  const b = ausgabenBuehne({ server });
  try {
    await split.loadGroupData();
    server[2] = server[2].filter((e) => e.id !== 131);
    await split.onExpenseListClick(/** @type {any} */ (klickAus(b.zeichne(), 'data-expenses-more')));
    assert.ok(split.state.expenses.some((e) => e.id === 101), 'die bisher ungesehene 31. ist angehaengt');
    assert.equal(split.state.expensesCursor, null);
  } finally { b.abbauen(); }
});

test('Ausgaben (#2108): ein zweiter Klick waehrend der Ladung laedt nicht doppelt, eine Antwort nach dem Gruppenwechsel wird verworfen', async () => {
  const seite = offen();
  const b = ausgabenBuehne({
    server: { 2: einunddreissig(), 5: [ausgabe(500)] },
    antwort: (path) => (path.includes('/groups/2/expenses?') && path.includes('before_id=102') ? seite.promise : null),
  });
  try {
    await split.loadGroupData();
    const klick = klickAus(b.zeichne(), 'data-expenses-more');
    const erster = split.onExpenseListClick(/** @type {any} */ (klick));
    const zweiter = split.onExpenseListClick(/** @type {any} */ (klick));
    assert.match(b.box.html, /data-expenses-more aria-disabled="true" aria-busy="true"/, 'der Knopf ist gesperrt');
    split.state.activeGroupId = 5;
    await split.loadGroupData();
    seite.resolve({ data: [ausgabe(101)], pagination: { limit: 30, has_more: false, next_cursor: null } });
    await Promise.all([erster, zweiter]);
    assert.equal(b.ausgabenGets().filter((p) => p.includes('before_id=102')).length, 1, 'eine Anfrage');
    assert.deepEqual(split.state.expenses.map((e) => e.id), [500], 'die alte Seite haengt nichts an die neue Gruppe');
  } finally { b.abbauen(); }
});

test('Datum: der Tag in der Haushaltszone, nicht der UTC-Tag', () => {
  const vorher = { ...split.state };
  try {
    Object.assign(split.state, { activity: [eintrag(1, { created_at: '2026-09-20T23:30:00Z' })], activityCursor: null, groupStatus: 'active' });
    setDisplayTimeZone('Europe/Berlin');
    const berlin = withAccess({ budget: 'write' }, () => markupOf(split.renderActivity()));
    assert.match(berlin, /Alex · 2026-09-21</, '23:30 UTC ist in Berlin schon der 21.');
    setDisplayTimeZone('America/New_York');
    assert.match(withAccess({ budget: 'write' }, () => markupOf(split.renderActivity())), /Alex · 2026-09-20</, 'in New York noch der 20.');
    Object.assign(split.state, { activity: [eintrag(1, { created_at: '2026-09-21T02:30:00Z' })] });
    assert.match(withAccess({ budget: 'write' }, () => markupOf(split.renderActivity())), /Alex · 2026-09-20</, '02:30 UTC ist in New York noch der Vortag');
  } finally {
    setDisplayTimeZone(null);
    _resetDisplayTimeZoneCache();
    Object.assign(split.state, vorher);
  }
});

test('geloeschte Ausgabe (#1382): Zeichen am Anlege-Eintrag, Loesch-Eintrag nennt sie ohne Zeichen', () => {
  const vorher = { ...split.state };
  const ausgabe = (extra = {}) => ({ id: 9, deleted_at: null, ...extra });
  // Titel und Betrag stehen seit #1607 in den Metadaten des Eintrags.
  const metadata = { title: 'Einkauf', amount_minor: 3000, amount: '30.00', currency: 'EUR' };
  const zeichne = (activity, modus = 'write') => {
    Object.assign(split.state, { activity, activityCursor: null, groupStatus: 'active' });
    return withAccess({ budget: modus }, () => markupOf(split.renderActivity()));
  };
  try {
    // Aktiv: die Zeile nennt die Ausgabe, kein Zeichen, nicht durchgestrichen.
    const aktiv = zeichne([eintrag(1, { entity_id: 9, metadata, expense: ausgabe() })]);
    const detail = /<span class="split-activity-payment">Einkauf · 30,00\s€<\/span>/;
    assert.match(aktiv, detail);
    assert.doesNotMatch(aktiv, /split-activity-item--reversed|split-activity-reversed/);

    // Geloescht: bei jedem Recht das Zeichen und die durchgestrichene Zeile.
    const weg = ausgabe({ deleted_at: '2026-09-21T08:00:00Z' });
    for (const modus of ['write', 'read']) {
      const html = zeichne([
        eintrag(2, { type: 'expense_deleted', entity_id: 9, metadata, expense: weg }),
        eintrag(1, { entity_id: 9, metadata, expense: weg }),
      ], modus);
      const [loeschung, anlage] = html.split('<div class="split-activity-item').slice(1);
      assert.match(anlage, /^ split-activity-item--reversed"/, modus);
      assert.match(anlage, /<span class="split-activity-reversed">splitExpenses\.expenseDeleted<\/span>/, modus);
      assert.match(loeschung, /^"/, `${modus}: der Loesch-Eintrag ist nicht durchgestrichen`);
      assert.match(loeschung, detail, modus);
      assert.doesNotMatch(loeschung, /split-activity-reversed/, modus);
      assert.doesNotMatch(html, /data-reverse-settlement/, `${modus}: keine Handlung`);
    }

    // Eine Serienbuchung legt ihre Ausgabe ohne `expense_created` an: ihr
    // Eintrag traegt das Zeichen und muss deshalb sagen, welche Ausgabe.
    const serie = zeichne([eintrag(3, { type: 'recurring_generated', entity_id: 9, metadata: { recurring_expense_id: 4, title: 'Miete' }, expense: weg })]);
    assert.match(serie, /<span class="split-activity-payment">Miete<\/span>/);
    assert.match(serie, /split-activity-item--reversed"/);
    assert.match(serie, /<span class="split-activity-reversed">splitExpenses\.expenseDeleted<\/span>/);
  } finally {
    Object.assign(split.state, vorher);
  }
});

// Migration v226 schreibt 'ledger_restored' ohne Akteur (#1382): der Eintrag
// traegt den uebersetzten Typ und "System" statt eines Namens - und der Key
// steht in jeder Sprache, sonst zeigte die Seite den rohen Key.
test('Buchung wiederhergestellt: eigener Typtext, "System" als Akteur, in jeder Sprache uebersetzt', async () => {
  const vorher = { ...split.state };
  try {
    Object.assign(split.state, {
      activity: [eintrag(1, { type: 'ledger_restored', actor_id: null, actor_name: null, metadata: { title: 'Einkauf', amount_minor: 1850, currency: 'EUR' } })],
      activityCursor: null, groupStatus: 'active',
    });
    const html = withAccess({ budget: 'write' }, () => markupOf(split.renderActivity()));
    assert.match(html, /<strong>splitExpenses\.activityType\.ledger_restored<\/strong>/);
    assert.match(html, /splitExpenses\.system · /, 'ohne Akteur steht "System"');
    assert.doesNotMatch(html, /data-reverse-settlement/, 'keine Handlung am Eintrag');
  } finally {
    Object.assign(split.state, vorher);
  }
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  // Anzahl aus der Sprachliste, keine feste Zahl. Die des Servers: die des
  // Clients steht hier unter dem Loader als Nachbau, ihre Gleichheit misst test-i18n.
  const { getSupportedLocales } = await import('../server/utils/i18n.js');
  assert.equal(files.length, getSupportedLocales().length);
  for (const file of files) {
    const text = JSON.parse(readFileSync(new URL(file, dir), 'utf8')).splitExpenses?.activityType?.ledger_restored;
    assert.ok(typeof text === 'string' && text.trim() && !text.includes('activityType'), `${file}: ledger_restored fehlt`);
  }
});

// Mehrere reparierte Ausgaben sollen unterscheidbar sein: der Eintrag nennt
// Titel und Betrag (Dezimalform `amount` ergaenzt der Server), maskiert.
test('Buchung wiederhergestellt: nennt Titel und Betrag, maskiert', () => {
  const vorher = { ...split.state };
  try {
    Object.assign(split.state, {
      activity: [
        eintrag(2, { type: 'ledger_restored', actor_id: null, actor_name: null, metadata: { title: 'Brot <b>&</b>', amount_minor: 450, amount: '4.50', currency: 'EUR' } }),
        eintrag(1, { type: 'ledger_restored', actor_id: null, actor_name: null, metadata: { title: 'Urlaub', amount_minor: 1850, amount: '18.50', currency: 'EUR' } }),
      ],
      activityCursor: null, groupStatus: 'active',
    });
    const html = withAccess({ budget: 'write' }, () => markupOf(split.renderActivity()));
    const details = [...html.matchAll(/<span class="split-activity-payment">([^<]*)<\/span>/g)].map((m) => m[1]);
    assert.equal(details.length, 2, 'je Eintrag eine Zeile');
    assert.match(details[0], /^Brot &lt;b&gt;&amp;&lt;\/b&gt; · /, 'Titel maskiert');
    assert.match(details[0], /4,50/, 'Betrag im Zahlformat');
    assert.match(details[1], /^Urlaub · .*18,50/);
    assert.doesNotMatch(html, /<b>/, 'kein rohes Markup aus dem Titel');
  } finally {
    Object.assign(split.state, vorher);
  }
});

// Migration v227 (#1445) entfernt die Zeilen einer Ausgabe, die es nicht mehr
// gibt, und schreibt dafuer 'ledger_removed' - dieselbe Form wie
// 'ledger_restored': eigener Typtext in jeder Sprache, "System", Titel und
// Betrag, maskiert. Eine Ausgabenliste kennt die Ausgabe nicht mehr; was der
// Eintrag nennt, steht allein in seinen Metadaten.
test('Buchung entfernt: eigener Typtext, "System", Titel und Betrag maskiert, in jeder Sprache uebersetzt', async () => {
  const vorher = { ...split.state };
  try {
    Object.assign(split.state, {
      expenses: [],
      activity: [eintrag(1, { type: 'ledger_removed', actor_id: null, actor_name: null, metadata: { title: 'Urlaub <i>', amount_minor: 1850, amount: '18.50', currency: 'EUR' } })],
      activityCursor: null, groupStatus: 'active',
    });
    const html = withAccess({ budget: 'write' }, () => markupOf(split.renderActivity()));
    assert.match(html, /<strong>splitExpenses\.activityType\.ledger_removed<\/strong>/);
    assert.match(html, /splitExpenses\.system · /, 'ohne Akteur steht "System"');
    const details = [...html.matchAll(/<span class="split-activity-payment">([^<]*)<\/span>/g)].map((m) => m[1]);
    assert.equal(details.length, 1, 'eine Zeile mit Titel und Betrag');
    assert.match(details[0], /^Urlaub &lt;i&gt; · .*18,50/);
    assert.doesNotMatch(html, /data-reverse-settlement/, 'keine Handlung am Eintrag');
  } finally {
    Object.assign(split.state, vorher);
  }
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const types = JSON.parse(readFileSync(new URL(file, dir), 'utf8')).splitExpenses?.activityType;
    const text = types?.ledger_removed;
    assert.ok(typeof text === 'string' && text.trim() && !text.includes('activityType'), `${file}: ledger_removed fehlt`);
    assert.notEqual(text, types.ledger_restored, `${file}: entfernt und wiederhergestellt lesen sich gleich`);
  }
});

// ---------------------------------------------------------------------------
// R10 L11 (Re-Critique 2026-09-27, A5 P2-8 und distill): der Verlauf nennt
// Objekt und Betrag, und die Gruppenzahl belegt mobil keine volle Zeile.
// ---------------------------------------------------------------------------

test('der Verlauf nennt die Ausgabe und den Betrag von damals - nicht fuenfmal „Ausgabe erstellt"', () => {
  const vorher = { ...split.state };
  Object.assign(split.state, {
    activeGroupId: 9, groupStatus: 'active', user: null,
    // Die geladene Ausgabe traegt den HEUTIGEN Betrag (nach einer Bearbeitung).
    expenses: [{ id: 5, title: 'Wocheneinkauf', amount: '10.00', currency: 'USD' }],
    activity: [
      eintrag(5, { metadata: { title: 'Wocheneinkauf', amount_minor: 14230, amount: '142.30', currency: 'EUR' } }),
      eintrag(6, { type: 'expense_deleted', entity_id: 77, metadata: { title: 'Kino', amount_minor: 900, amount: '9.00', currency: 'EUR' } }),
      eintrag(7, { type: 'comment_added', entity_id: 5, metadata: { title: 'Wocheneinkauf' } }),
      eintrag(8, { type: 'group_updated', entity_type: 'group', entity_id: 9 }),
      // Bestand von vor dem Snapshot (#1607): nur der Titel. Der Betrag der
      // geladenen Ausgabe waere der heutige, nicht der von damals.
      eintrag(9, { entity_id: 5, metadata: { title: 'Wocheneinkauf' } }),
      eintrag(10, { type: 'expense_edited', entity_id: 5, metadata: { title: 'Wocheneinkauf' } }),
      // Bestands-Kommentar ohne Metadaten: nennt die Ausgabe weiter beim Namen.
      eintrag(11, { type: 'comment_added', entity_id: 5 }),
    ],
    activityCursor: null,
  });
  try {
    const html = withAccess({ budget: 'write' }, () => markupOf(split.renderActivity()));
    const items = html.split('split-activity-item').slice(1);
    assert.equal(items.length, 7);
    assert.match(items[0], /<span class="split-activity-payment">Wocheneinkauf · [^<]*142[.,]30[^<]*<\/span>/,
      'erstellt: Titel und Betrag aus den Metadaten');
    assert.doesNotMatch(items[0], /10[.,]00/, 'erstellt: nicht der heutige Betrag der Ausgabe');
    assert.match(items[1], /<span class="split-activity-payment">Kino · [^<]*9[.,]00[^<]*<\/span>/,
      'geloescht: der festgehaltene Betrag, auch wenn die Ausgabe nicht mehr geladen ist');
    assert.match(items[2], /<span class="split-activity-payment">Wocheneinkauf<\/span>/,
      'Kommentar: nennt die Ausgabe, an der er haengt - ohne Betrag');
    assert.doesNotMatch(items[3], /split-activity-payment/, 'eine Gruppenaenderung hat kein Ausgabenobjekt');
    assert.match(items[4], /<span class="split-activity-payment">Wocheneinkauf<\/span>/,
      'erstellt ohne Snapshot: der Titel allein, ein Betrag waere der heutige');
    assert.match(items[5], /<span class="split-activity-payment">Wocheneinkauf<\/span>/,
      'bearbeitet ohne Snapshot: der Titel allein');
    assert.match(items[6], /<span class="split-activity-payment">Wocheneinkauf<\/span>/,
      'Kommentar ohne Snapshot: Titel der geladenen Ausgabe, kein Betrag');
  } finally {
    Object.assign(split.state, vorher);
  }
});

test('die Gruppenzahl steht am Kopf der Liste, die Kennzahlen nennen ihre Gruppe', async () => {
  // Critique R19: „Du schuldest 24,14 €" galt der gewaehlten Gruppe, die
  // Nachbarkachel „Aktive Gruppen 2" allen Gruppen - ohne Bereichsangabe. Die
  // Betraege nennen jetzt ihre Gruppe, die Zahl steht nur am Kopf der Liste.
  const summary = { html: '', ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { this.html = nodesMarkup(n); }, insertAdjacentHTML(_p, h) { this.html += h; } };
  const zaehler = { textContent: '' };
  const glance = { html: '', ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { this.html = nodesMarkup(n); }, insertAdjacentHTML(_p, h) { this.html += h; }, querySelector: () => null };
  const vorher = { ...split.state };
  const render = (extra) => {
    summary.html = '';
    Object.assign(split.state, {
      groupStatus: 'active', groups: [{ id: 1, name: 'Haus <&>' }, { id: 2, name: 'Urlaub' }], activeGroupId: 1,
      balances: { balances: [{ user_id: 7, net: '-24.14', net_minor: -2414, currency: 'EUR' }] }, user: { id: 7 },
      dashboard: { total_owed: [], total_owing: [] }, meta: { currencies: ['EUR'], default_currency: 'EUR' }, ...extra,
    });
    glance.html = '';
    split.renderSummaryForTest(/** @type {any} */ ({ querySelector: (sel) => (sel === '#split-summary' ? summary : sel === '#split-group-count' ? zaehler : sel === '#split-glance' ? glance : null) }));
  };
  try {
    render();
    assert.equal(zaehler.textContent, '2', 'der Kopf „Gruppen" traegt die Zahl');
    assert.doesNotMatch(summary.html, /split-summary-groups|splitExpenses\.activeGroups/, 'keine Kachel ueber alle Gruppen neben denen der gewaehlten');
    // R22 D9: EINE Saldo-Aussage - die Richtung, die nicht null ist. Bis dahin
    // "Du bekommst 0,00 €" gross und "Du schuldest 24,14 €" klein daneben.
    assert.equal((summary.html.match(/class="metric-card[ "]/g) ?? []).length, 1, 'eine Kachel: die Schuld');
    assert.match(summary.html, /metric-card__label">splitExpenses\.youOweInGroup\{"group":"Haus &lt;&amp;&gt;"\}</, 'der Name der Gruppe steht als Text im Label (lit bindet ihn; ein Text zeigt `"` statt `&quot;`)');
    assert.doesNotMatch(summary.html, /youAreOwed/, 'keine Null-Kachel "Du bekommst"');
    // R19: die Kurzzeile (nur schmal, direkt ueber der Gruppenwahl) nennt die
    // Gruppe NICHT - mit ihr brach "Du bekommst in Haushalt" bei 390px um.
    assert.match(glance.html, /budget-glance__label">splitExpenses\.youOwe</, 'die Kurzzeile sagt die Richtung, die gilt');
    assert.match(glance.html, /budget-glance__value[^"]*">24,14/);
    assert.doesNotMatch(glance.html, /budget-glance__flow|aria-expanded/, 'eine Zahl: kein Nebenwert, kein Aufklapper');
    assert.doesNotMatch(glance.html, /InGroup/, 'kein Gruppenname in der Kurzzeile');
    // Ohne Saldo: "Ausgeglichen", nicht "Du bekommst 0,00 €".
    render({ balances: { balances: [] } });
    assert.match(glance.html, /budget-glance__label">splitExpenses\.balanced</);
    assert.match(summary.html, /metric-card__label">splitExpenses\.balancedInGroup\{/);
    assert.doesNotMatch(summary.html, /metric-card--positive/, 'null ist kein Gewinn');
    // Man bekommt etwas: gruen, eine Kachel.
    render({ balances: { balances: [{ user_id: 7, net: '12.00', net_minor: 1200, currency: 'EUR' }] } });
    assert.match(summary.html, /class="metric-card metric-card--positive">\s*<div class="metric-card__label">splitExpenses\.youAreOwedInGroup/);
    assert.equal((summary.html.match(/class="metric-card[ "]/g) ?? []).length, 1);
    // Beide Richtungen (zwei Waehrungen): beide Kacheln, die Kurzzeile klappt auf.
    render({ balances: { balances: [{ user_id: 7, net: '12.00', net_minor: 1200, currency: 'EUR' }, { user_id: 7, net: '-5.00', net_minor: -500, currency: 'USD' }] } });
    assert.equal((summary.html.match(/class="metric-card[ "]/g) ?? []).length, 2);
    assert.match(glance.html, /aria-controls="split-summary"/);
    render({ activeGroupId: null, groups: [] });
    assert.match(summary.html, /metric-card__label">splitExpenses\.youOwe</, 'ohne Gruppe das schlichte Label');
  } finally {
    Object.assign(split.state, vorher);
  }
  // Je Stufe (h2 auf der eigenen Seite, h3 eingebettet im Budget) traegt der
  // gezeichnete Titel den Zaehler, in den renderSummary oben die Zahl schreibt.
  for (const [embedded, stufe] of /** @type {[boolean, string][]} */ ([[false, 'h2'], [true, 'h3']])) {
    assert.match(markupOf(split.groupsPanelHead(embedded)),
      new RegExp(`<${stufe} class="split-panel-title u-section-title">splitExpenses\\.groups<span class="list-group__count split-panel-count" id="split-group-count"></span></${stufe}>`),
      `${stufe}: Titel mit Zaehler`);
  }
});

// Critique R23 P1: eine Gruppensuche ohne Treffer zeigte "Ausgeglichen 0,00 €"
// und zweimal "Noch keine Ausgabengruppen" - falsch, es gibt Gruppen, nur
// keine Treffer. Jetzt: EIN Such-Leerzustand an der Liste, die Kennzahl aus
// allen Gruppen, der Hauptbereich leer.
test('Gruppensuche ohne Treffer: Such-Leerzustand einmal, Kennzahl aus allen Gruppen', () => {
  const vorher = { ...split.state };
  const box = () => ({
    html: '', hidden: false,
    ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { this.html = nodesMarkup(n); }, insertAdjacentHTML(_p, h) { this.html += h; },
    querySelector: () => null, querySelectorAll: () => [], removeAttribute() {}, setAttribute() {},
  });
  const boxen = { '#split-groups': box(), '#split-main': box(), '#split-glance': box(), '#split-summary': box(), '#split-groups-total': box() };
  const root = { querySelector: (sel) => boxen[sel] ?? null };
  try {
    Object.assign(split.state, {
      groupStatus: 'active', groups: [], activeGroupId: null, query: 'urlaub', user: { id: 7 },
      balances: { balances: [] },
      dashboard: { total_owed: [], total_owing: [{ amount: '196.14', currency: 'EUR' }] },
      meta: { currencies: ['EUR'], default_currency: 'EUR' },
    });
    split.renderGroupsForTest(/** @type {any} */ (root));
    const liste = boxen['#split-groups'].html;
    assert.match(liste, /common\.searchNoResultsTitle/, 'die Liste sagt "keine Treffer"');
    assert.match(liste, /urlaub/, 'mit dem Suchbegriff');
    assert.match(liste, /data-split-reset-search/, 'mit dem Weg zurueck');
    assert.doesNotMatch(liste, /emptyGroupsTitle/, 'nicht "Noch keine Gruppen"');
    boxen['#split-main'].html = 'alt';
    split.renderMainForTest(/** @type {any} */ (root));
    assert.equal(boxen['#split-main'].html, '', 'kein zweiter Leerzustand im Hauptbereich');
    split.renderSummaryForTest(/** @type {any} */ (root));
    const glance = boxen['#split-glance'].html;
    assert.match(glance, /196,14/, 'die Kennzahl gilt allen Gruppen');
    assert.doesNotMatch(glance, /splitExpenses\.balanced/, 'nicht "Ausgeglichen"');
  } finally {
    Object.assign(split.state, vorher);
  }
});

// Review an #1767: die Kurzzeile liest seit R17 (E5) aus `state.balances`. Der
// Zustand lebt auf Modulebene; lud der Einstieg die Gruppendaten nur MIT
// aktiver Gruppe, stand nach dem Verlust der letzten Gruppe der alte Saldo
// ueber dem Leerzustand. loadGroupData() leert ohne Gruppe - es muss nur
// immer laufen.
test('Einstieg ohne Gruppe leert die Salden der zuletzt gesehenen Gruppe', async () => {
  const vorher = { ...split.state };
  const g = /** @type {any} */ (globalThis);
  const fenster = g.window;
  g.window = { ...(fenster ?? {}), location: { search: '' } };
  /** @type {string[]} */
  const gets = [];
  const einstieg = async (/** @type {unknown[]} */ gruppen) => {
    Object.assign(split.state, {
      activeGroupId: 9, groupStatus: 'active',
      balances: { balances: [{ user_id: 7, net: '-24.14', net_minor: -2414, currency: 'EUR' }], simplified_debts: [{ from: 7, to: 3 }] },
      expenses: [{ id: 1 }], activity: [eintrag(1)], activityGroupId: 9, recurring: [{ id: 4 }],
    });
    g.__apiStub = {
      get: async (/** @type {string} */ pfad) => {
        gets.push(pfad);
        if (pfad === '/split-expenses/groups') return { data: gruppen };
        return { data: pfad.endsWith('/meta') || pfad.endsWith('/dashboard') ? {} : [] };
      },
    };
    await split.loadInitial();
  };
  try {
    await withAccess({ budget: 'write' }, () => einstieg([]));
    assert.equal(split.state.activeGroupId, null, 'ohne Gruppe keine aktive');
    assert.deepEqual(split.state.balances, { balances: [], simplified_debts: [] }, 'der alte Saldo ist weg');
    assert.deepEqual(split.state.expenses, [], 'die alten Ausgaben ebenso');
    assert.deepEqual(split.state.activity, [], 'und der alte Verlauf');
    assert.ok(!gets.some((pfad) => /\/groups\/\d/.test(pfad)), 'ohne Gruppe wird keine Gruppe geladen');
  } finally {
    delete g.__apiStub;
    if (fenster === undefined) delete g.window; else g.window = fenster;
    Object.assign(split.state, vorher);
  }
});

// Re-Critique 2026-10-17 (A4 P3): ein Saldo liest sich aus Sicht dessen, der
// die Seite offen hat. Linda las "Linda Johnson schuldet Alex Johnson".
test('R20: der eigene Saldo heisst "Du schuldest ..." bzw. "... schuldet dir", fremde nennen beide', async () => {
  const { debtSentence } = await import('../public/pages/split-expenses/index.ts');
  const debt = { from_user_id: 1, from_name: 'Linda Johnson', to_user_id: 2, to_name: 'Alex Johnson' };
  assert.equal(debtSentence(/** @type {any} */ (debt), 1), 'splitExpenses.debtYouOwe{"name":"Alex Johnson"}');
  assert.equal(debtSentence(/** @type {any} */ (debt), '2'), 'splitExpenses.debtOwesYou{"name":"Linda Johnson"}');
  assert.equal(debtSentence(/** @type {any} */ (debt), 3), 'splitExpenses.debtOwes{"from":"Linda Johnson","to":"Alex Johnson"}');
  assert.equal(debtSentence(/** @type {any} */ (debt), null), 'splitExpenses.debtOwes{"from":"Linda Johnson","to":"Alex Johnson"}');

  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const s = JSON.parse(readFileSync(new URL(file, dir), 'utf8')).splitExpenses;
    assert.equal(s.owes, undefined, `${file}: das zusammengesetzte Verb ist weg`);
    assert.match(s.debtOwes, /\{\{from\}\}[\s\S]*\{\{to\}\}|\{\{to\}\}[\s\S]*\{\{from\}\}/, `${file}: debtOwes nennt beide`);
    assert.match(s.debtYouOwe, /\{\{name\}\}/);
    assert.match(s.debtOwesYou, /\{\{name\}\}/);
    // Der Gruppenname ist ein Eigenname ohne Artikel: kein "in Haushalt".
    for (const key of ['youOweInGroup', 'youAreOwedInGroup']) {
      assert.match(s[key], /^\{\{group\}\}\s?[:：]/, `${file}: ${key} fuehrt mit dem Gruppennamen (${s[key]})`);
    }
  }
});

// Critique R22 (D9, a4 P2): die Gruppe "Haushalt" vom Typ Haushalt stand als
// "Haushalt / Haushalt" im Kopf und "Haushalt · Haushalt · 2 Mitglieder" in der Wahl.
test('R22 D9: der Gruppentyp faellt weg, wo er den Namen wiederholt', () => {
  assert.equal(split.groupTypeLabel(/** @type {any} */ ({ name: 'splitExpenses.groupType.household', type: 'household' })), '', 'gleich dem Namen: kein Typ');
  assert.equal(split.groupTypeLabel(/** @type {any} */ ({ name: ' SPLITEXPENSES.GROUPTYPE.HOUSEHOLD ', type: 'household' })), '', 'Gross/klein und Rand zaehlen nicht');
  assert.equal(split.groupTypeLabel(/** @type {any} */ ({ name: 'Italienurlaub 2026', type: 'travel' })), 'splitExpenses.groupType.travel');
});

test('R22 D9: die Summe aller Gruppen nennt nur die Richtung, die nicht null ist', () => {
  const total = { html: '', hidden: true, ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { this.html = nodesMarkup(n); }, insertAdjacentHTML(_p, h) { this.html += h; } };
  const box = () => ({ html: '', ownerDocument: litDocument, replaceChildren() {}, insertAdjacentHTML() {}, querySelector: () => null });
  const vorher = { ...split.state };
  const run = (dashboard) => {
    total.html = '';
    Object.assign(split.state, { groupStatus: 'active', groups: [{ id: 1, name: 'A' }], activeGroupId: 1, user: { id: 7 },
      balances: { balances: [] }, dashboard, meta: { currencies: ['EUR'], default_currency: 'EUR' } });
    split.renderSummaryForTest(/** @type {any} */ ({ querySelector: (sel) => (sel === '#split-groups-total' ? total : sel === '#split-group-count' ? { textContent: '' } : box()) }));
    return total.html;
  };
  try {
    const owing = run({ total_owed: [], total_owing: [{ amount: '196.14', currency: 'EUR' }] });
    assert.match(owing, /splitExpenses\.youOwe ?<strong>196,14/);
    assert.doesNotMatch(owing, /youAreOwed/, 'keine Null in Gegenrichtung');
    assert.match(run({ total_owed: [], total_owing: [] }), /split-groups-total__part">splitExpenses\.balanced</);
  } finally {
    Object.assign(split.state, vorher);
  }
});

test('Einnahme (#2593): kein "Als Einnahme", wo schon eine verknuepft ist, die man nicht lesen darf', () => {
  const vorher = { ...split.state };
  try {
    const knopf = (/** @type {Record<string, unknown>} */ extra) => {
      Object.assign(split.state, { activity: [zahlung(1, 7, extra)], activityCursor: null, activityLoadingMore: false, groupStatus: 'active' });
      return /data-add-settlement-income="7"/.test(withAccess({ budget: 'write' }, () => markupOf(split.renderActivity())));
    };
    assert.equal(knopf({ can_add_income: true }), true);
    // Wer an der Zahlung nicht beteiligt ist und sie nicht aendern darf, bekommt keinen Knopf.
    assert.equal(knopf({ can_add_income: false }), false);
    assert.equal(knopf({ budget_income_recorded: true, can_add_income: false }), false);
    // Das Abzeichen bleibt: wer fuer jemand anderen gebucht hat, saehe sonst gar nichts.
    assert.match(markupOf(split.renderActivity()), /split-activity-income">splitExpenses\.settlementIncomeLinked</);
    knopf({});
    assert.doesNotMatch(markupOf(split.renderActivity()), /split-activity-income/);
  } finally { Object.assign(split.state, vorher); }
});

test('Storno: hat der Empfaenger die Einnahme inzwischen geaendert, sagt die Seite, dass sie bleibt', async () => {
  const income = { id: 3, title: 'Rueckzahlung', amount: 20, currency: 'EUR', date: '2026-09-20', edited: false, can_remove: true };
  const g = /** @type {any} */ (globalThis);
  const antworten = [{ budget_income_kept: true }, { budget_income_removed: true }];
  for (const data of antworten) {
    const b = buehne({ activity: [zahlung(1, 7, { budget_income: income })], cursor: null, antwort: () => ({ data: [] }) });
    /** @type {unknown[][]} */
    const hinweise = [];
    const fenster = g.window;
    g.window = { ...(fenster ?? {}), yuvomi: { showToast: (/** @type {unknown[]} */ ...a) => hinweise.push(a) } };
    g.__apiStub.post = async (/** @type {string} */ path, /** @type {unknown} */ body) => { b.posts.push([path, body]); return { data }; };
    g.__openModal = (/** @type {any} */ opts) => {
      /** @type {Record<string, (e: unknown) => void>} */
      const form = {};
      const formular = { querySelector: () => ({ checked: true }), addEventListener: (/** @type {string} */ typ, /** @type {any} */ fn) => { form[typ] = fn; } };
      opts.onSave({ querySelector: (/** @type {string} */ sel) => (sel === '#split-reverse-income-form' ? formular : { addEventListener() {} }) });
      form.submit({ type: 'submit', preventDefault() {} });
    };
    try {
      await split.onActivityClick(/** @type {any} */ (klickAus(b.box.html, 'data-reverse-settlement="7"')));
      assert.deepEqual(b.posts, [['/split-expenses/groups/2/settlements/7/reverse', { remove_budget_income: true }]]);
      if ('budget_income_kept' in data) {
        assert.equal(hinweise.length, 1);
        assert.match(String(hinweise[0][0]), /^splitExpenses\.reverseLinkedIncomeReadOnly.*Rueckzahlung/);
      } else assert.deepEqual(hinweise, []);
    } finally {
      delete g.__openModal;
      if (fenster === undefined) delete g.window; else g.window = fenster;
      b.abbauen();
    }
  }
});
