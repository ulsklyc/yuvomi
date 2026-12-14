/**
 * Modul: Waste collection - Dashboard widget (#1063 Phase 4)
 * Zweck: die Registrierung des Waste-Widgets (Modul-Zuordnung, Dispatch-Eintrag,
 *        Refresh-Carry-over, Anpassen-Standardliste, Groessenklasse) und die
 *        reine Rendering-Logik von renderWasteWidget - ein Eintrag je aktivem
 *        Typ, Datum-zuerst-Sortierung, Zeilendeckel/"+N mehr", die
 *        "naechster Termin insgesamt"-Betonung, verschoben-/coalesced-Flags,
 *        der stabile Deep-Link und die drei Leer-/Fehler-/Warnzustaende
 *        (keine Typen, Ladefehler, Quelle braucht Auffrischung). Folgt
 *        demselben Muster wie das Schedule-Widget (test-dashboard.js, Abschnitt
 *        "Schedule-Widget"): Registrierung ueber Quelltext-Regex, Rendering
 *        ueber direkte __test-Aufrufe mit kleinen Fixtures. Der Loader-Stub
 *        von /i18n.js echoet t('key', values) als "key" + JSON.stringify(values)
 *        und formatDate(d) als String(d) - Assertions pruefen also gegen diese
 *        vorhersagbare Form, nicht gegen echten Uebersetzungstext.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-waste-dashboard.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { markupOf, mountedMarkup } from './lit-markup.js';

register('./test-browser-loader.mjs', import.meta.url);

const { __test } = await import('../public/pages/dashboard/index.ts');
const { renderWasteWidget, listRowCap } = __test;
const widgetsUtil = await import('../public/utils/dashboard-widgets.js');
const permissions = await import('../server/authorize/index.ts');

// -------------------------------------------------------------------------
// Registrierung und Slice, als Programm: die Sitzungsteile der Uebersicht
// (pages/dashboard/session/slices.ts, refresh.ts, config.ts) an einer kleinen
// Sitzung, die Netzschicht ueber __apiStub, die Shell ueber window.yuvomi
// (test-browser-loader). Gemessen wird, was abgerufen wird und was danach in
// den Daten der Kachel steht.
// -------------------------------------------------------------------------

const { isWidgetModuleEnabled } = await import('../public/pages/dashboard/widgets.ts');
const { answerOptionsModal, asAdmin, overviewSession, withStage } = await import('./overview-harness/index.js');

/** @typedef {{ id: string, visible: boolean, order: number, size: string, options?: { types?: number[] } }} WasteTile */
/** @typedef {{ items?: { type: { id: number } }[], needsRefresh?: boolean } | null | undefined} WasteSlice */

/** Die Antwort von /waste/occurrences/next: drei Typen. */
const PICKUPS = [{ type: { id: 1 }, next: null }, { type: { id: 2 }, next: null }, { type: { id: 3 }, next: null }];
/** @param {WasteSlice} waste */
const typeIds = (waste) => (waste?.items ?? []).map((item) => item.type.id);
/** @param {{ types?: number[] }} [options] @param {boolean} [visible] @returns {WasteTile} */
const wasteTile = (options, visible = true) => ({ id: 'waste', visible, order: 0, size: '1x2', ...(options ? { options } : {}) });

/**
 * Eine Sitzung der Uebersicht mit Slices, stillem Refresh und Speichern
 * (test/overview-harness/). `waste` ist die Antwort von /waste/occurrences/next
 * (oder ein Fehler), `defaults` das Layout, das PUT /preferences zurueckgibt.
 * @param {{ config?: WasteTile[], saved?: WasteTile[], defaults?: WasteTile[], data?: Record<string, unknown>, waste?: unknown[] | Error, disabled?: string[] }} setup
 * @param {(ses: any, toasts: unknown[][]) => unknown} run
 */
async function wasteSession({ config = [wasteTile()], saved = config, defaults = saved, data = {}, waste = PICKUPS, disabled = [] }, run) {
  /** @type {string[]} */
  const asked = [];
  /** @type {unknown[][]} */
  const toasts = [];
  /** @type {WasteSlice[]} */
  const drawn = [];
  const globals = {
    __confirmModal: async () => true,
    __apiStub: {
      get: async (/** @type {string} */ path) => {
        asked.push(path);
        if (path === '/waste/occurrences/next') { if (waste instanceof Error) throw waste; return { data: waste }; }
        if (path === '/waste/sources') return { data: [] };
        return String(path).startsWith('/dashboard') ? { users: [] } : { data: null };
      },
      put: async () => ({ data: { dashboard_widgets: defaults } }),
    },
  };
  const yuvomi = { isModuleDisabled: (/** @type {string} */ m) => disabled.includes(m), showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) };
  return withStage({ yuvomi, globals }, () => asAdmin(async () => {
    const { ses } = await overviewSession({
      steps: ['slices', 'refresh', 'config'], widgetConfig: config.map((w) => ({ ...w })), savedWidgetConfig: saved.map((w) => ({ ...w })),
      glanceVisible: true, savedGlanceVisible: true, followsDefault: false, data: { ...data }, overviewRequest: (/** @type {string} */ query) => query,
      rebuildDashboard: () => drawn.push(ses.data.waste),
    });
    ses.closeLeavingRows = async () => {};
    await run(ses, toasts);
    return { ses, asked: asked.filter((path) => path.startsWith('/waste/occurrences')), drawn, toasts };
  }));
}

/**
 * Der Optionen-Dialog der Kachel: `picked` sind die angehakten Typen beim Speichern.
 * @param {{ types?: number[] }} current
 * @param {number[]} picked
 */
async function openWasteOptions(current, picked) {
  const modal = answerOptionsModal('waste-type', picked);
  // Der Dialog zeichnet seinen Rumpf mit `mount` (Vorlage): gelesen wird, was er zeichnet.
  const hooks = /** @type {any} */ (globalThis);
  const answer = hooks.__openModal;
  let content = '';
  hooks.__openModal = (/** @type {any} */ config) => { content = mountedMarkup(config); return answer(config); };
  const api = { __apiStub: { get: async (/** @type {string} */ path) => (path === '/waste/types' ? { data: [{ id: 1, name: 'Papier' }, { id: 4, name: 'Bio' }] } : { data: null }) } };
  try {
    return { saved: await withStage({ globals: api }, () => __test.openWidgetOptions('waste', current)), content };
  } finally {
    hooks.__openModal = answer;
    modal.restore();
  }
}

test('das Waste-Widget ist im Modul/Dispatch verdrahtet und der Refresh-Carry-over steht an beiden Stellen', async () => {
  // Modulschalter: ein abgeschaltetes Abfuhr-Modul nimmt die Kachel aus Raster und Tray.
  await wasteSession({ disabled: ['waste'] }, () => {
    assert.equal(isWidgetModuleEnabled('waste'), false, 'MODULE_FOR_WIDGET kennt das Modul hinter dem Widget nicht');
  });
  await wasteSession({ disabled: ['schedule'] }, () => {
    assert.equal(isWidgetModuleEnabled('waste'), true, 'ein anderes Modul nimmt sie nicht mit');
  });
  // Dispatch: der Renderer bekommt die Groesse der Kachel.
  const items = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ type: type(id), next: occurrence(id, `2026-06-${10 + id}`) }));
  const data = { waste: { items, needsRefresh: false } };
  const renderers = __test.dashboardTileRenderers([wasteTile()], data, null, 'EUR');
  for (const size of ['1x1', '1x2']) {
    assert.equal(markupOf(__test.renderWidgetBody({ ...wasteTile(), size }, renderers)), markupOf(renderWasteWidget(data.waste, size)), size);
  }
  // Carry-over: /dashboard fuehrt den Slice nicht mit. Beide stillen Neuladungen
  // muessen ihn in die frische Antwort tragen, sonst faellt die Kachel auf ihren
  // Leerzustand zurueck.
  const kept = { items: PICKUPS.slice(0, 1), needsRefresh: false };
  const reload = await wasteSession({ config: [wasteTile({}, false)], data: { waste: kept } }, (ses) => ses.reloadIfQueryChanged('/dashboard?anders=1'));
  assert.equal(reload.ses.data.waste, kept, 'reloadIfQueryChanged traegt den Slice weiter');
  const quiet = await wasteSession({ config: [wasteTile({}, false)], data: { waste: kept } }, (ses) => ses.refreshDashboardData());
  assert.equal(quiet.ses.data.waste, kept, 'refreshDashboardData traegt den Slice weiter');
  const shown = await wasteSession({ data: { waste: kept } }, (ses) => ses.refreshDashboardData());
  assert.deepEqual(typeIds(shown.drawn.at(-1)), [1, 2, 3], 'eine sichtbare Kachel holt ihren Slice beim stillen Refresh frisch');
});

test('ensureWasteSlice() ist idempotent und respektiert die Modul-Abschaltung, wie ensureScheduleSlice()', async () => {
  const twice = await wasteSession({}, async (ses) => { await ses.ensureWasteSlice(); await ses.ensureWasteSlice(); });
  assert.equal(twice.asked.length, 1, 'die Slice muss sich nur einmal laden, wie der Schedule-Slice');
  assert.deepEqual(typeIds(twice.ses.data.waste), [1, 2, 3]);
  const off = await wasteSession({ disabled: ['waste'] }, (ses) => ses.ensureWasteSlice());
  assert.deepEqual([off.asked.length, off.ses.data.waste], [0, undefined], 'ein abgeschaltetes Modul darf keinen Request ausloesen');
  const failed = await wasteSession({ waste: new Error('weg') }, (ses) => ses.ensureWasteSlice());
  assert.equal(failed.ses.data.waste, null, 'ein Ladefehler muss den expliziten Fehler-Sentinel setzen, nicht das Widget verstecken');
});

test('WIDGETS_WITH_OPTIONS traegt waste ein, wie calendar/tasks', async () => {
  await wasteSession({}, () => {
    /** @param {string} id */
    const layout = (id) => markupOf(__test.renderDashboardLayout([{ id, visible: true, order: 0, size: '1x2' }], { waste: { items: [], needsRefresh: false } }, null, 'EUR', { editing: true }));
    assert.match(layout('waste'), /data-widget-options="waste"/, 'ohne den Eintrag zeigt die Waste-Kachel nie den Optionen-Knopf');
    assert.doesNotMatch(layout('clock'), /data-widget-options=/, 'Reichweite: eine Kachel ohne Optionen traegt ihn nicht');
  });
});

test('openWidgetOptions() traegt einen eigenen Zweig fuer waste mit einer Typ-Checkbox-Liste', async () => {
  const open = openWasteOptions;
  const { content, saved } = await open({ types: [4] }, [1, 4]);
  const boxes = [...content.matchAll(/<input type="checkbox" name="waste-type" value="(\d+)"\s*(checked)?/g)].map((m) => [Number(m[1]), Boolean(m[2])]);
  assert.deepEqual(boxes, [[1, false], [4, true]], 'eine Checkbox je Typ, die gespeicherte Auswahl angehakt');
  assert.deepEqual(saved, { types: [1, 4] }, 'gespeichert wird die Auswahl als Typ-Ids');
  assert.deepEqual((await open({ types: [4] }, [])).saved, {},
    'keine Auswahl heisst "alle" (leere Liste waere ein leeres Widget fuer wer nur den Dialog oeffnete), wie bei den Aufgaben-Kategorien');
});

test('ensureWasteSlice() filtert nach der Typ-Option, "alle" bleibt die Vorgabe ohne Auswahl', async () => {
  const picked = await wasteSession({ config: [wasteTile({ types: [3, 1] })] }, (ses) => ses.ensureWasteSlice());
  assert.deepEqual(typeIds(picked.ses.data.waste), [1, 3], 'der Slice liest die eigene Widget-Option');
  const empty = await wasteSession({ config: [wasteTile({ types: [] })] }, (ses) => ses.ensureWasteSlice());
  assert.deepEqual(typeIds(empty.ses.data.waste), [1, 2, 3], 'eine LEERE Auswahl filtert nicht - nur eine NICHT-leere schraenkt ein');
  const none = await wasteSession({ config: [wasteTile()] }, (ses) => ses.ensureWasteSlice());
  assert.deepEqual(typeIds(none.ses.data.waste), [1, 2, 3]);
});

test('ein geaenderter Typ-Filter verwirft den gecachten Waste-Slice, statt den alten Stand zu behalten (dashboardQuery traegt ihn nicht mit)', async () => {
  // Alle vier Persist-/Reset-/Undo-Pfade: steht noch der alte Slice, zeigt die
  // Kachel den alten Filterstand bis zum naechsten vollen Seitenaufbau.
  const cached = { items: PICKUPS, needsRefresh: false };

  const save = await wasteSession({ config: [wasteTile()], data: { waste: cached } }, (ses) => ses.persistWidgetConfig([wasteTile({ types: [2] })]));
  assert.deepEqual(typeIds(save.ses.data.waste), [2], 'Speichern mit neuem Filter holt den Slice neu');
  const unchanged = await wasteSession({ config: [wasteTile()], data: { waste: cached } }, (ses) => ses.persistWidgetConfig([wasteTile()]));
  assert.equal(unchanged.asked.length, 0, 'Reichweite: ohne geaenderten Filter bleibt der Slice');

  const reset = await wasteSession({ config: [wasteTile({ types: [2] })], defaults: [wasteTile()], data: { waste: { items: PICKUPS.slice(1, 2), needsRefresh: false } } },
    (ses) => ses.resetDashboardConfig());
  assert.deepEqual(typeIds(reset.ses.data.waste), [1, 2, 3], 'Zuruecksetzen auf die Vorgabe ohne Filter holt den Slice neu');

  // Rueckgaengig nach Speichern und nach Zuruecksetzen: der Toast traegt den Weg zurueck.
  /** @param {unknown[][]} toasts @returns {() => Promise<void>} */
  const undo = (toasts) => /** @type {any} */ (toasts.map((args) => args[3]).find((fn) => typeof fn === 'function'));
  const saveUndone = await wasteSession({ config: [wasteTile()], data: { waste: cached } }, async (ses, toasts) => {
    await ses.persistWidgetConfig([wasteTile({ types: [2] })]);
    await undo(toasts)();
  });
  assert.deepEqual(typeIds(saveUndone.ses.data.waste), [1, 2, 3], 'Rueckgaengig nach Speichern holt den Slice ohne Filter neu');
  const resetUndone = await wasteSession({ config: [wasteTile({ types: [2] })], defaults: [wasteTile()], data: { waste: { items: PICKUPS.slice(1, 2), needsRefresh: false } } },
    async (ses, toasts) => {
      await ses.resetDashboardConfig();
      await undo(toasts)();
    });
  assert.deepEqual(typeIds(resetUndone.ses.data.waste), [2], 'Rueckgaengig nach Zuruecksetzen holt den gefilterten Slice zurueck');
});

test('das Waste-Widget ist in der Anpassen-Standardliste als Opt-in eingetragen, wie schedule/housekeeping', () => {
  assert(widgetsUtil.WIDGET_IDS.includes('waste'), 'WIDGET_IDS fehlt waste');
  assert(widgetsUtil.DEFAULT_HIDDEN_WIDGETS.has('waste'),
    'waste muss wie rewards/health/housekeeping/schedule erst im Anpassen-Tray auftauchen, nicht ab Werk sichtbar sein');
});

test('die Waste-Kachel defaultet auf 1x2 wie schedule/family, nicht auf 1x1', () => {
  assert.equal(widgetsUtil.defaultWidgetSize('waste'), '1x2',
    'eine Liste "naechste Abholung je Typ" braucht Hoehe, nicht Breite');
});

test('PERMISSION_WIDGETS kennt das Waste-Widget und bindet es an das waste-Modul', () => {
  const entry = permissions.PERMISSION_WIDGETS.find((w) => w.id === 'waste');
  assert(entry, 'PERMISSION_WIDGETS fehlt ein Eintrag fuer waste');
  assert.equal(entry.module, 'waste', 'ein gesperrtes waste-Modul muss auch das Widget sperren (#467)');
});

// -------------------------------------------------------------------------
// renderWasteWidget: Leer-/Fehlerzustaende
// -------------------------------------------------------------------------

test('renderWasteWidget: ohne Typen zeigt es den Erststart-Leerzustand mit CTA nach /waste', () => {
  const html = markupOf(renderWasteWidget({ items: [], needsRefresh: false }, '1x2'));
  assert.match(html, /waste\.emptyTypesTitle/, 'Leertitel fehlt');
  assert.match(html, /data-route="\/waste"/, 'die CTA muss ins Modul fuehren');
  // Seit DW p7 das Verb der ruhigen Zeile; das Objekt nennt der Satz daneben,
  // auf den die Aktion per aria-describedby verweist.
  assert.match(html, /common\.add/, 'die CTA-Beschriftung fehlt');
  assert.match(html, /aria-describedby="widget-empty-waste"/, 'die Aktion nennt per Verweis ihr Objekt');
});

test('renderWasteWidget: undefined items (Slice noch nicht geladen) faellt auf denselben Leerzustand zurueck', () => {
  const html = markupOf(renderWasteWidget({ needsRefresh: false }, '1x1'));
  assert.match(html, /waste\.emptyTypesTitle/);
});

test('renderWasteWidget: ein Ladefehler (waste === null) wirft, statt still leer zu rendern', () => {
  assert.throws(() => markupOf(renderWasteWidget(null, '1x2')),
    'ein Ladefehler muss die geteilte Fehlerkachel (renderWidgetError, ueber den try/catch in renderDashboardLayout) ausloesen');
});

// -------------------------------------------------------------------------
// renderWasteWidget: ein Eintrag je Typ, Zeilendeckel, "+N mehr"
// -------------------------------------------------------------------------

function type(id, overrides = {}) {
  return { id, name: `Typ ${id}`, icon: 'trash-2', color: '#6C3AED', sort_order: id, ...overrides };
}

function occurrence(typeId, dateKey, overrides = {}) {
  return {
    key: `${typeId}:${dateKey}`, date_key: dateKey, type_id: typeId,
    moved: false, coalesced: false, origins: [{ kind: 'schedule', schedule_id: typeId, moved: false }],
    deep_link: `?type=${typeId}&date=${dateKey}`, ...overrides,
  };
}

test('renderWasteWidget: ein Eintrag je aktivem Typ, Zeilendeckel aus der Kachelgroesse (wie listRowCap)', () => {
  const items = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ type: type(id), next: occurrence(id, `2026-06-${10 + id}`) }));
  // Was ohne Streckung steht: Zusatzzeilen (U14, `data-fill-row`) zeigt erst applyRowFill.
  const zeilen = (html) => (html.match(/<div class="list-row waste-widget-row"[^>]*>/g) || []).filter((tag) => !tag.includes('data-fill-row')).length;

  const wide = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  assert.equal(zeilen(wide), listRowCap('1x2'), 'die hohe Kachel muss beim Zeilendeckel (5) stoppen, nicht alle 7 zeigen');

  const narrow = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x1'));
  assert.equal(zeilen(narrow), listRowCap('1x1'), 'die flache Kachel deckelt enger (3)');
});

test('renderWasteWidget: der Kopf zaehlt Typen MIT naechster Abholung, unabhaengig vom Zeilendeckel', () => {
  const items = [
    { type: type(1), next: occurrence(1, '2026-06-10') },
    { type: type(2), next: occurrence(2, '2026-06-11') },
    { type: type(3), next: null },
  ];
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x1'));
  assert.match(html, /widget__badge">2</, 'zwei Typen haben eine naechste Abholung, der dritte nicht - der Kopf zaehlt die echte Zahl');
});

test('renderWasteWidget: "+N mehr" erscheint, wenn mehr Typen bestehen als Zeilen passen', () => {
  const items = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ type: type(id), next: occurrence(id, `2026-06-${10 + id}`) }));
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2')); // Deckel 5, 2 bleiben aussen vor
  assert.match(html, /dashboard\.wasteMore\{"count":2\}/, 'die Ueberlauf-Zeile muss die uebrigen zwei Typen nennen');
});

test('renderWasteWidget: ohne Ueberlauf bleibt "+N mehr" weg', () => {
  const items = [1, 2].map((id) => ({ type: type(id), next: occurrence(id, `2026-06-${10 + id}`) }));
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  assert.doesNotMatch(html, /wasteMore/, 'zwei Typen passen locker in den Deckel von 5 - keine Ueberlauf-Zeile');
});

// -------------------------------------------------------------------------
// renderWasteWidget: Sortierung Datum zuerst, dann Typ-Reihenfolge
// -------------------------------------------------------------------------

test('renderWasteWidget: die Zeilen sortieren nach Datum, nicht nach der API-Grundordnung (Typ-Reihenfolge)', () => {
  // Typ 2 (sort_order 2) hat die naechste Abholung, Typ 1 (sort_order 1, API-fuehrend) die spaetere -
  // die Kachel muss trotzdem Typ 2 zuerst zeigen.
  const items = [
    { type: type(1), next: occurrence(1, '2026-07-01') },
    { type: type(2), next: occurrence(2, '2026-06-10') },
  ];
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  const posA = html.indexOf('Typ 2');
  const posB = html.indexOf('Typ 1');
  assert(posA >= 0 && posB >= 0 && posA < posB, 'Typ 2 hat das fruehere Datum und muss zuerst stehen');
});

test('renderWasteWidget: Typen ohne naechste Abholung stehen hinter allen mit Datum', () => {
  const items = [
    { type: type(1), next: null },
    { type: type(2), next: occurrence(2, '2026-06-10') },
  ];
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  const posWithDate = html.indexOf('Typ 2');
  const posWithout = html.indexOf('Typ 1');
  assert(posWithDate < posWithout, 'ein Typ ohne Termin darf einen mit Termin nicht verdraengen');
  assert.match(html, /waste\.noUpcomingPickup/, 'der Typ ohne Termin muss das ehrliche "keine naechste Abholung" zeigen');
});

test('renderWasteWidget: genau der fruehste Termin insgesamt traegt die Betonungs-Klasse', () => {
  const items = [
    { type: type(1), next: occurrence(1, '2026-07-01') },
    { type: type(2), next: occurrence(2, '2026-06-10') },
    { type: type(3), next: occurrence(3, '2026-06-20') },
  ];
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  const emphasized = (html.match(/waste-widget-row__date--next/g) || []).length;
  assert.equal(emphasized, 1, 'nur der eine global naechste Termin traegt die Betonung');
});

// -------------------------------------------------------------------------
// renderWasteWidget: verschoben/coalesced-Flags, Deep-Link, Quelle braucht Auffrischung
// -------------------------------------------------------------------------

test('renderWasteWidget: ein verschobener Termin zeigt das Verschoben-Flag mit dem urspruenglichen Datum', () => {
  const items = [{
    type: type(1),
    next: occurrence(1, '2026-06-15', {
      moved: true,
      origins: [{ kind: 'schedule', schedule_id: 1, original_date: '2026-06-10', moved: true }],
    }),
  }];
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  assert.match(html, /data-lucide="move"/, 'ein verschobener Termin braucht das Verschoben-Icon');
  assert.match(html, /waste\.movedFromBadge\{&quot;date&quot;:&quot;2026-06-10&quot;\}/, 'die aria-label muss das urspruengliche Datum nennen');
});

test('renderWasteWidget: ein coalesced Termin zeigt das Mehrfach-Herkunft-Flag', () => {
  const items = [{
    type: type(1),
    next: occurrence(1, '2026-06-15', { coalesced: true }),
  }];
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  assert.match(html, /data-lucide="layers"/, 'ein coalesced Termin braucht das Mehrfach-Herkunft-Icon');
  assert.match(html, /waste\.coalescedHint/, 'die aria-label muss den Hinweistext tragen');
});

test('renderWasteWidget: der Deep-Link fuehrt auf /waste mit dem vom Server gelieferten ?type=&date=-Fragment', () => {
  const items = [{ type: type(1), next: occurrence(1, '2026-06-15') }];
  const html = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  assert.match(html, /data-route="\/waste\?type=1&amp;date=2026-06-15"/, 'der Deep-Link muss den Server-Fragment-Vertrag uebernehmen (?type=<id>&date=<date>)');
});

test('renderWasteWidget: needsRefresh zeigt den Auffrischungs-Hinweis, sonst bleibt er weg', () => {
  const items = [{ type: type(1), next: occurrence(1, '2026-06-15') }];
  const mit = markupOf(renderWasteWidget({ items, needsRefresh: true }, '1x2'));
  assert.match(mit, /waste\.sourceNeedsRefreshBadge/, 'needsRefresh muss den Hinweis zeigen (invariant #6)');

  const ohne = markupOf(renderWasteWidget({ items, needsRefresh: false }, '1x2'));
  assert.doesNotMatch(ohne, /sourceNeedsRefreshBadge/, 'ohne needsRefresh darf kein Hinweis erscheinen');
});
