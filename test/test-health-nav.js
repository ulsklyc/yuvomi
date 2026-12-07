/**
 * Tests: Gesundheits-Modul — Navigation & Registrierung (Phase 0)
 * Läuft mit: node --loader ./test/test-browser-loader.mjs test/test-health-nav.js
 *
 * Deckt ab:
 *  - health-tabs.js: HEALTH_ROUTES, HEALTH_AREAS(), getLastHealthRoute-Fallback,
 *    isHealthRoute, die Pfad-Adresse je Bereich und die Umleitung alter
 *    `?tab=`-Adressen (R10 G1)
 *  - Router-Registrierung (Routen, topLevelSection, Shortcut, Nav)
 *  - Modul abschaltbar (Server-Allowlist + Settings-Toggle-Definition)
 *  - i18n-Parität der neuen Keys über ALLE Locales
 *  - Zyklus-Tagebuch-Modal (health.js): Quelltext-Guards ohne DOM/Browser fuer
 *    die Quick-Links-Verhaltenskorrekturen und die neuen Tages-Log-Felder
 *    (Zervixschleim, LH-/Schwangerschaftstest, Intimitaet, Gefuehle) -
 *    siehe Abschnitt am Dateiende.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {{ title: string, content?: string | (() => string), onSave?: (panel: FakeEl) => void, initialFocus?: string }} ModalOpts */
/** @typedef {typeof globalThis & { __closeModal?: (opts?: Record<string, unknown>) => Promise<unknown>, __motionStub?: (name: string, host: FakeEl, opts?: { direction?: number }) => void, __advancedSection?: (inner: string, options?: { hint?: string }) => string }} TestGlobals */
const read = (/** @type {string} */ rel) => readFileSync(join(ROOT, rel), 'utf8');
// Die Modul-Listen des Servers stehen seit Phase 2, C3 im Einstellungs-Register
// und werden importiert statt aus dem Routentext geschnitten.
const { TOGGLEABLE_MODULES, MODULE_ORDER_RE, normalizeMobileNavOrder } = await import('../server/settings/values.ts');

const {
  HEALTH_ROUTES, HEALTH_STORAGE_KEY, HEALTH_AREAS, getLastHealthRoute, isHealthRoute,
  healthAddress, healthAreaId, healthAreaRoute, legacyHealthTabPath, rememberHealthRoute,
} = await (async () => {
  global.window = { yuvomi: null };
  global.document = {
    createElement: () => ({
      className: '', dataset: {}, style: {},
      setAttribute() {}, appendChild() {},
      classList: { add() {}, toggle() {} },
      insertAdjacentElement() {},
      addEventListener() {},
    }),
  };
  global.sessionStorage = {
    _d: {},
    getItem(k) { return this._d[k] ?? null; },
    setItem(k, v) { this._d[k] = v; },
  };
  return import('../public/utils/health-tabs.js');
})();

// --------------------------------------------------------
// health-tabs.js: Konstanten & Tab-Definitionen
// --------------------------------------------------------
test('HEALTH_ROUTES enthält die neun Sub-Routen in kanonischer Reihenfolge', () => {
  assert.deepEqual(HEALTH_ROUTES, [
    '/health', '/health/vitals', '/health/cycle', '/health/fasting', '/health/meds', '/health/prevention', '/health/labs', '/health/activity', '/health/nutrition',
  ]);
});

test('HEALTH_ROUTES ist eingefroren', () => {
  assert.equal(Object.isFrozen(HEALTH_ROUTES), true);
});

test('HEALTH_STORAGE_KEY ist korrekt', () => {
  assert.equal(HEALTH_STORAGE_KEY, 'yuvomi-health-tab');
});

test('HEALTH_AREAS(): Uebersicht plus sieben Bereiche mit Kennung, Route, Label-Key und Icon', () => {
  const areas = HEALTH_AREAS();
  assert.equal(areas.length, 8);
  assert.deepEqual(areas.map((a) => a.route), HEALTH_ROUTES.filter((route) => route !== '/health/fasting'));
  assert.deepEqual(areas.map((a) => a.id), [
    'overview', 'vitals', 'cycle', 'meds', 'prevention', 'labs', 'activity', 'nutrition',
  ]);
  assert.deepEqual(areas.map((a) => a.labelKey), [
    'health.tabs.overview', 'health.tabs.vitals', 'health.tabs.cycle',
    'health.tabs.meds', 'health.tabs.prevention', 'health.tabs.labs', 'health.tabs.activity',
    'health.tabs.nutrition',
  ]);
  assert.deepEqual(areas.map((a) => a.icon), [
    'heart-pulse', 'activity', 'droplet', 'pill', 'syringe', 'flask-conical', 'dumbbell', 'salad',
  ]);
});

test('HEALTH_AREAS({ cycleEnabled: false }): blendet den Zyklus aus', () => {
  const areas = HEALTH_AREAS({ cycleEnabled: false });
  assert.equal(areas.length, 7);
  assert.ok(!areas.some((a) => a.route === '/health/cycle'), 'kein Zyklus-Bereich');
  assert.deepEqual(areas.map((a) => a.route), [
    '/health', '/health/vitals', '/health/meds', '/health/prevention', '/health/labs', '/health/activity', '/health/nutrition',
  ]);
});

// --------------------------------------------------------
// R10 G1: jeder Bereich hat seine Adresse, alte `?tab=`-Adressen leiten um
// --------------------------------------------------------
test('jeder Bereich hat eine eigene, registrierte Adresse - und die Adresse nennt genau ihn', () => {
  const all = HEALTH_AREAS({ cycleEnabled: true, fastingEnabled: true });
  assert.equal(all.length, HEALTH_ROUTES.length, 'jede Health-Route ist ein Bereich und umgekehrt');
  for (const area of all) {
    assert.ok(HEALTH_ROUTES.includes(area.route), `${area.id}: Route ${area.route} ist nicht registriert`);
    assert.equal(healthAreaRoute(area.id), area.route, `${area.id}: Adresse`);
    assert.equal(healthAreaId(area.route), area.id, `${area.route}: Kennung`);
    // Der Liste-+-Detail-Baustein liest und schreibt die Auswahl ueber diese Adresse.
    assert.equal(healthAddress.read({ pathname: area.route, search: '', hash: '' }), area.id);
    assert.equal(healthAddress.href(area.id), area.route);
  }
  // Die Uebersicht ist `/health` - eine Seite ohne Auswahl gibt es nicht.
  assert.equal(healthAddress.href(null), '/health');
  // Fremde Adressen gehoeren nicht zu dieser Seite: der Router zeichnet neu.
  assert.equal(healthAddress.read({ pathname: '/tasks', search: '', hash: '' }), undefined);
  assert.equal(healthAddress.read({ pathname: '/health/unknown', search: '', hash: '' }), undefined);
  assert.equal(healthAreaRoute('unknown'), '/health');
});

test('alte /health?tab=<bereich>-Adressen landen auf der Adresse des Bereichs', () => {
  const loc = (/** @type {string} */ search, hash = '') => ({ pathname: '/health', search, hash });
  for (const area of HEALTH_AREAS({ cycleEnabled: true, fastingEnabled: true })) {
    assert.equal(legacyHealthTabPath(loc(`?tab=${area.id}`)), area.route, `?tab=${area.id}`);
  }
  // Die Tab-Route als Wert, Grossschreibung, uebrige Parameter und Anker bleiben.
  assert.equal(legacyHealthTabPath(loc('?tab=/health/meds')), '/health/meds');
  assert.equal(legacyHealthTabPath(loc('?tab=Labs')), '/health/labs');
  assert.equal(legacyHealthTabPath(loc('?tab=fasting&x=1', '#history')), '/health/fasting?x=1#history');
  // Ein Tab, den es nicht gibt, faellt auf die Uebersicht - der Parameter geht.
  assert.equal(legacyHealthTabPath(loc('?tab=nope')), '/health');
  // Nichts umzuleiten: keine alte Adresse oder gar keine Gesundheit.
  assert.equal(legacyHealthTabPath(loc('')), null);
  assert.equal(legacyHealthTabPath(loc('?x=1')), null);
  assert.equal(legacyHealthTabPath({ pathname: '/tasks', search: '?tab=meds', hash: '' }), null);
  assert.equal(legacyHealthTabPath({ pathname: '/health/meds', search: '?tab=labs', hash: '' }), null);
});

test('rememberHealthRoute merkt nur Health-Routen (Kurzbefehl g h)', () => {
  global.sessionStorage._d = {};
  rememberHealthRoute('/health/labs');
  assert.equal(getLastHealthRoute(), '/health/labs');
  rememberHealthRoute('/tasks');
  assert.equal(getLastHealthRoute(), '/health/labs');
});

// --------------------------------------------------------
// isHealthRoute / getLastHealthRoute
// --------------------------------------------------------
test('isHealthRoute erkennt Health-Routen und lehnt andere ab', () => {
  for (const route of HEALTH_ROUTES) assert.equal(isHealthRoute(route), true);
  assert.equal(isHealthRoute('/tasks'), false);
  assert.equal(isHealthRoute('/'), false);
  assert.equal(isHealthRoute('/health/unknown'), false);
});

test('getLastHealthRoute: Fallback /health wenn kein Storage-Eintrag', () => {
  global.sessionStorage._d = {};
  assert.equal(getLastHealthRoute(), '/health');
});

test('getLastHealthRoute: gibt gespeicherte Route zurück', () => {
  global.sessionStorage._d = { 'yuvomi-health-tab': '/health/meds' };
  assert.equal(getLastHealthRoute(), '/health/meds');
});

test('getLastHealthRoute: ignoriert ungültige gespeicherte Route', () => {
  global.sessionStorage._d = { 'yuvomi-health-tab': '/admin' };
  assert.equal(getLastHealthRoute(), '/health');
});

// --------------------------------------------------------
// Router-Registrierung (Struktur-Assertions gegen router.js)
// --------------------------------------------------------
test('router.js registriert alle Health-Routen auf das Health-Seitenmodul', () => {
  const src = read('public/router.js');
  assert.match(src, /HEALTH_ROUTES\.map\(\(path\) => \(\{[\s\S]*page: '\/pages\/health\/index\.ts'[\s\S]*module: 'health'/);
  assert.match(src, /ROUTES\.push\(\.\.\.HEALTH_PAGE_ROUTES\)/);
});

test('router.js: topLevelSection faltet /health/* auf /health', () => {
  const src = read('public/router.js');
  assert.match(src, /path\.startsWith\('\/health'\)\) return '\/health'/);
});

// Der Titel kam bis 2026-08-08 aus einer Praefixregel in routeTitle(). Er steht
// jetzt an der Route selbst - dieselbe Wahrheit, nur nicht mehr in einer
// zweiten Liste daneben (Audit P1-2; drei Auth-Routen waren dort durchgefallen).
// Geprueft wird deshalb die Quelle, nicht mehr die Regel.
test('router.js: jede /health-Route traegt nav.health als Titel', () => {
  const src = read('public/router.js');
  assert.match(src, /HEALTH_ROUTES\.map\([\s\S]{0,200}?titleKey:\s*'nav\.health'/,
    'die Health-Routen muessen ihren Titel selbst fuehren');
  assert.match(src, /allRoutes\(\)\.find\(\(route\) => route\.path === path\)\?\.titleKey/,
    'routeTitle muss den Titel aus ROUTES lesen');
});

test('router.js: Keyboard-Shortcut g h navigiert ins Gesundheitsmodul', () => {
  const src = read('public/router.js');
  assert.match(src, /key: 'g h'[\s\S]*getLastHealthRoute\(\)/);
});

test('router.js: Nav-Eintrag Gesundheit (Sektion home, Icon heart-pulse)', () => {
  // Der Eintrag steht in der Navigation, sein ZEICHEN in MODULE_ICON: seit
  // 2026-08-17 schreibt `navItems()` keinen Icon-Namen mehr auf, sondern holt
  // ihn aus der einen Zuordnung (nav-icons.js). Beides bleibt geprueft, nur
  // eben dort, wo es jeweils steht.
  const src = read('public/router.js');
  assert.match(src, /path: '\/health',[\s\S]*module: 'health',[\s\S]*section: NAV_SECTION\.people/);
  assert.match(read('public/nav-icons.js'), /health:\s+'heart-pulse'/);
});

// --------------------------------------------------------
// Modul abschaltbar (sensible Daten → muss deaktivierbar sein)
// --------------------------------------------------------
test('Server-Allowlist: health ist ein toggelbares Modul', () => {
  assert.ok(TOGGLEABLE_MODULES.includes('health'));
  assert.ok(MODULE_ORDER_RE.test('health'));
});

test('Settings-Toggle: health in BUILT_IN_MODULES', () => {
  // Die Liste wohnt seit dem Umzug des Haushalts-Schalters (Critique 2026-08-16)
  // im geteilten module-order.js - zwei Blaetter lesen sie. Ein `icon` fuehrt
  // sie seit 2026-08-17 nicht mehr: das war die vierte Abschrift der Zuordnung
  // Modul -> Zeichen, und die Blaetter holen sie sich aus MODULE_ICON.
  const src = read('public/settings/module-order.js');
  assert.match(src, /\{ id: 'health', labelKey: 'nav\.health' \}/);
});

test('Server-Allowlist: rewards ist toggelbar/sortierbar (Backend-Parität zur Nav)', () => {
  assert.ok(TOGGLEABLE_MODULES.includes('rewards'));
  assert.ok(MODULE_ORDER_RE.test('rewards'));
  // MOBILE_NAV_ORDER_RE ist nicht exportiert: gefragt wird die Funktion, die es anwendet.
  assert.deepEqual(normalizeMobileNavOrder(['rewards']), ['rewards']);
});

// --------------------------------------------------------
// i18n-Parität: neue Keys in ALLEN Locales vorhanden
// --------------------------------------------------------
test('i18n: nav.health, shortcuts.goHealth und health.* in allen Locales', () => {
  const files = readdirSync(join(ROOT, 'public/locales')).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 20, 'erwartet mindestens 20 Locales');

  const tabKeys = ['overview', 'vitals', 'cycle', 'fasting', 'meds', 'prevention', 'labs', 'activity', 'nutrition'];
  const panels = ['overview', 'vitals', 'cycle', 'fasting', 'meds', 'prevention', 'labs', 'activity', 'nutrition'];

  for (const file of files) {
    const data = JSON.parse(read(join('public/locales', file)));
    assert.ok(data.nav?.health, `${file}: nav.health fehlt`);
    assert.ok(data.shortcuts?.goHealth, `${file}: shortcuts.goHealth fehlt`);
    for (const key of tabKeys) {
      assert.ok(data.health?.tabs?.[key], `${file}: health.tabs.${key} fehlt`);
    }
    for (const panel of panels) {
      assert.ok(data.health?.[panel]?.title, `${file}: health.${panel}.title fehlt`);
      assert.ok(data.health?.[panel]?.emptyTitle, `${file}: health.${panel}.emptyTitle fehlt`);
      assert.ok(data.health?.[panel]?.emptyDesc, `${file}: health.${panel}.emptyDesc fehlt`);
    }
  }
});

// --------------------------------------------------------
// Zyklus-Tagebuch-Modal (health.js): Quelltext-Guards, kein DOM/Browser
// --------------------------------------------------------
// Dieselbe Technik wie oben (Regex gegen den rohen Quelltext), diesmal gegen
// public/pages/health.js. Das eigentliche Verhalten wurde manuell im Browser
// verifiziert - diese Guards verhindern nur, dass eine
// spaetere, unbeabsichtigte Aenderung den jeweiligen Fix wieder einreisst,
// ohne dass eine gruene Suite das meldet.


// --------------------------------------------------------
// Partner-Erinnerung im Client
// --------------------------------------------------------

test('cycleReminderBody() erkennt eine Partner-Periodenerinnerung ueber cycle_anchor_kind/cycle_owner_name', () => {
  const remindersJs = read('public/reminders.js');
  const fn = remindersJs.match(/function cycleReminderBody[\s\S]*?\n}\n/)?.[0];
  assert.ok(fn, 'cycleReminderBody() nicht gefunden');
  assert.match(fn, /cycle_anchor_kind === 'partner_period'/, 'muss den Partner-Anker erkennen');
  assert.match(fn, /health\.cycle\.status\.partnerNextPeriod\b/, 'muss die partnerNextPeriod-Übersetzung nutzen, wenn der Name bekannt ist');
  assert.match(fn, /cycle_owner_name/, 'muss den Namen des Zyklus-Eigentümers verwenden');
  assert.match(fn, /health\.cycle\.status\.partnerNextPeriodNeutral/, 'muss einen neutralen Fallback nennen, wenn der Name fehlt - nie faelschlich die eigene "Naechste Periode"');
});

// --------------------------------------------------------
// Komponenten-Kanon (Runde 5, 2026-09-26): Kopf-Pille, Dialogfuss, Lesemass,
// Radius-Skala. Der Ratchet in test:control-dialect zaehlt die Abweichler
// app-weit; diese Guards halten, was er nicht sieht - die Verdrahtung.
// --------------------------------------------------------

// --------------------------------------------------------
// R14 P3/P6: Personenwahl in den Kopf, Heute vor die Bereichsliste
// --------------------------------------------------------
//
// Gemessen 390x844: auf jeder Bereichsseite stand die Personenwahl als eigene
// Zeile (y122-170, erste Karte y186); auf der Uebersicht bei y=594 HINTER der
// Bereichsliste, „Heute faellig" bei y=658, „Schnell erfassen" bei y=1916. Am
// Desktop fehlte der Detailspalte ein Kopf mit dem Bereichsnamen (nur sr-only).

// R23 (Critique G5 P2 "Personenwahl an drei Orten"): die Pille stand im
// Detailkopf, in der Zeile „‹ Gesundheit" und im Streifen vor der Liste; der
// Tipp in einen Bereich hob den Kopf von 65 auf 113px. Jetzt EIN Ort: der
// Seitenkopf, in jeder Breite und jeder Ansicht.
test('R14 P3/P6 + R23: der Umzugsplan - die Person immer in den Kopf, Telefon-Uebersicht Heute vor die Liste', async () => {
  const { hoistPlan } = await import('../public/utils/health-hoist.js');
  const person = [{ part: 'person', slot: 'toolbar' }];
  assert.deepEqual(hoistPlan({ split: true, overview: false, phone: false }), person, 'Desktop: Kopf, nicht Detailkopf');
  assert.deepEqual(hoistPlan({ split: true, overview: true, phone: false }), person);
  assert.deepEqual(hoistPlan({ split: false, overview: false, phone: true }), person, 'Bereich: derselbe Ort');
  assert.deepEqual(hoistPlan({ split: false, overview: true, phone: false }), person, 'Tablet-Uebersicht: derselbe Ort');
  assert.deepEqual(hoistPlan({ split: false, overview: true, phone: true }).map((p) => `${p.part}>${p.slot}`),
    ['person>toolbar', 'banner>priority', 'brief>priority', 'due>priority', 'prn>priority'],
    'Telefon-Uebersicht: Hinweis, der Satz (R21 D6), Heute faellig und Bei Bedarf (R24 P2-7) stehen VOR der Bereichsliste; die Person im Kopf');
  for (const plan of [hoistPlan({ split: true, overview: true, phone: false }), hoistPlan({ split: false, overview: true, phone: true })]) {
    assert.ok(!plan.some((p) => p.slot === 'detail'), 'kein Detailkopf-Ziel mehr');
  }
});

test('R14 P3/P6: der Umzug haengt verdrahtete Knoten um und bringt sie zurueck oder verwirft sie', async () => {
  const { applyHoistPlan, hoistPlan } = await import('../public/utils/health-hoist.js');
  // Kleines DOM-Doppel: genug Baum fuer matches/querySelector/insertBefore.
  class El {
    constructor(cls) { this.cls = cls; this.children = []; this.parentElement = null; this.connected = true; }
    get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n.connected; }
    get firstChild() { return this.children[0] ?? null; }
    get nextSibling() { const p = this.parentElement; return p ? p.children[p.children.indexOf(this) + 1] ?? null : null; }
    matches(sel) { return sel.split(',').some((s) => s.trim() === `.${this.cls}`); }
    contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
    querySelector(sel) { for (const c of this.children) { if (c.matches(sel)) return c; const d = c.querySelector(sel); if (d) return d; } return null; }
    remove() { if (this.parentElement) { const p = this.parentElement; p.children.splice(p.children.indexOf(this), 1); this.parentElement = null; } }
    appendChild(n) { n.remove(); this.children.push(n); n.parentElement = this; return n; }
    insertBefore(n, ref) { n.remove(); const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); n.parentElement = this; return n; }
  }
  const page = new El('page');
  const mk = (cls, parent) => parent.appendChild(new El(cls));
  const toolbar = mk('slot-toolbar', page);
  const detail = mk('slot-detail', page);
  const priority = mk('slot-priority', page);
  const panel = mk('health-panel', page);
  const root = mk('root', panel);
  const person = mk('health-person-switcher', root);
  const grid = mk('health-overview__grid', root);
  const due = mk('health-overview__card--due', grid);
  mk('health-overview__card--other', grid);
  const quick = mk('health-overview__card--prn', grid);
  const slots = { toolbar, detail, priority };

  applyHoistPlan(hoistPlan({ split: false, overview: true, phone: true }), { panel, slots });
  assert.deepEqual(priority.children, [due, quick], 'in Planreihenfolge vor der Liste');
  assert.deepEqual(toolbar.children, [person], 'die Person im Kopf (R23)');
  applyHoistPlan(hoistPlan({ split: true, overview: true, phone: false }), { panel, slots });
  assert.deepEqual(toolbar.children, [person], 'Desktop: dieselbe Pille am selben Ort');
  assert.equal(detail.children.length, 0, 'kein Detailkopf-Ziel');
  assert.equal(priority.children.length, 0);
  assert.deepEqual(grid.children.map((c) => c.cls), ['health-overview__card--due', 'health-overview__card--other', 'health-overview__card--prn'],
    'die Karten stehen wieder an ihrem Platz im Raster');
  // Das Panel baut neu (Personenwechsel): die umgezogene alte Pille ist veraltet.
  root.children.splice(0, 1, new El('health-person-switcher'));
  root.children[0].parentElement = root;
  const frisch = root.children[0];
  applyHoistPlan(hoistPlan({ split: false, overview: false, phone: true }), { panel, slots });
  assert.deepEqual(toolbar.children, [frisch], 'die FRISCHE Pille zieht um');
  assert.ok(!toolbar.children.includes(person), 'die alte ist weg, nicht doppelt zurueck im Panel');
  assert.equal(root.children.filter((c) => c.cls === 'health-person-switcher').length, 0);
});

// Sonde 10 (document-guards) nach R14 P3: mobil stand „Heute faellig" (h3) als
// erste Ueberschrift nach dem Seitentitel (h1) - ein Sprung h1 -> h3 fuer jeden
// Screenreader, der die Seite nach Ueberschriften abgeht. Die Karten tragen im
// Raster ihre h3 unter der Panel-h2; im Streifen vor der Bereichsliste fehlte
// die Ebene dazwischen. Gemessen wird die Regel, nicht die Schreibweise: die
// letzte Ueberschrift VOR dem Umzugsziel liegt hoechstens eine Ebene ueber der
// Kartenueberschrift, und sie steht AUSSERHALB des Ziels (applyHoistPlan raeumt
// dort alles weg, was es nicht selbst umgehaengt hat).
// R14 P4 (A6 P2-7): „Noch keine Eintraege." zentriert oben, ohne Weg - in der
// 676px-Detailspalte 21 % genutzt. Jetzt der geteilte Leerzustand mit Titel,
// Satz und dem Anlege-Weg (nur mit Schreibrecht).
// R14 P8 (A6 P2-5): die Vorsorge trug zwei native Datumsfelder, direkt neben
// dem Export mit dem Kanon-Picker. Jedes Datumsfeld der Gesundheit ist jetzt
// `yuvomi-datepicker`.
// R14 P8 (A6 P2-6): Zyklus-Verlauf und Trainings-Liste lagen nackt auf der
// Buehne, waehrend „Letzte Messungen" und Labor in Karten stehen. Jede
// Verlaufsliste traegt jetzt die Flaeche eines Zeilentraegers.
// R14 P11 (A6 P2-9) / R16 (Bewegung): der Bereichswechsel schaltete `hidden`
// um - schmal blendete er seit R14, am Desktop schnitt die Detailspalte hart.
// Jetzt blendet der neue Bereich in JEDER Breite, ueber den geteilten Helfer
// (Regeln und reduzierte Bewegung: test:motion).
// R14 P6 (A8 P2-2, A6 §5): die angedockte Pille hiess in Vorsorge und
// Naehrwerte „Eintrag", in Aktivitaet „Einheit" - kein Nomen des Objekts
// (Kanon DESIGN.md: die Pille nennt, was entsteht). Jeder Bereich traegt sein
// eigenes Nomen, in jeder Sprache verschieden von den anderen.
test('R14 P6: die Kopf-Pille nennt je Bereich ihr Objekt', () => {
  const keys = ['healthVitals', 'healthCycle', 'healthMeds', 'healthPrevention', 'healthLabs', 'healthActivity', 'healthNutrition'];
  for (const file of readdirSync(join(ROOT, 'public/locales')).filter((f) => f.endsWith('.json'))) {
    const labels = JSON.parse(read(`public/locales/${file}`)).newLabel;
    const values = keys.map((k) => labels[k]);
    assert.equal(new Set(values).size, values.length, `${file}: zwei Bereiche teilen ein Nomen (${values.join(' / ')})`);
  }
  const de = JSON.parse(read('public/locales/de.json')).newLabel;
  for (const k of keys) assert.ok(!['Eintrag', 'Einheit'].includes(de[k]), `de ${k}: „${de[k]}" ist kein Objekt`);
  // R22 S10 (D12, „Bereichsname nicht dreifach"): am Desktop stand „Vorsorge"
  // in der Bereichsliste, im Detailkopf UND in der Kopf-Pille („+ Vorsorge").
  // Die Pille nennt das Objekt, nicht den Bereich - wie en „Checkup", sv
  // „Undersökning".
  // Sammel-Ticket R22-F, F4.6: in JEDER Sprache, nicht nur an der Referenz.
  // Zehn Sprachen wiederholten den Bereich: Medikamente in id/ja/ko/uk/vi/zh/
  // zh-Hant (ohne Numerus: Bereich und Objekt ein Wort - der Bereich heisst
  // dort jetzt nach der Einnahme, ja „服薬", zh „用药", ko „복약", vi „Dùng
  // thuốc", id „Obat-obatan"; uk nennt das Objekt „Препарат"), it Zyklus,
  // nb Aktivitaet, sv Laborwerte.
  const areaOf = { healthVitals: 'vitals', healthCycle: 'cycle', healthMeds: 'meds', healthPrevention: 'prevention', healthLabs: 'labs', healthActivity: 'activity', healthNutrition: 'nutrition' };
  const repeats = [];
  for (const file of readdirSync(join(ROOT, 'public/locales')).filter((f) => f.endsWith('.json'))) {
    const locale = JSON.parse(read(`public/locales/${file}`));
    for (const k of keys) {
      // R24 S5-F2 (Ulas 2026-10-28): die Vorsorge traegt EIN Nomen fuer
      // Untersuchung und Impfung - Pille und Dialog „Vorsorge" wie der
      // Kurzname. Verboten bleibt der Bereichstitel („Vorsorge & Impfungen").
      const area = k === 'healthPrevention' ? locale.health.prevention.title : locale.health.tabs[areaOf[k]];
      if (locale.newLabel[k].toLocaleLowerCase() === area.toLocaleLowerCase()) repeats.push(`${file} ${k}: „${area}"`);
    }
    assert.equal(locale.health.meds.title, locale.health.tabs.meds, `${file}: Medikamente heissen in Liste und Detailkopf verschieden`);
  }
  assert.deepEqual(repeats, [], 'die Pille wiederholt den Bereichsnamen');
  // R24 S5-F2: ein Nomen - Pille „Vorsorge", Dialog „Vorsorge hinzufuegen"/„… bearbeiten"
  // (vorher „Untersuchung" und „Eintrag hinzufuegen": zwei Nomen, Impfungen sind keine Untersuchung).
  const deAll = JSON.parse(read('public/locales/de.json'));
  assert.equal(deAll.newLabel.healthPrevention, 'Vorsorge');
  assert.equal(deAll.health.prevention.add, 'Vorsorge hinzufügen');
  assert.equal(deAll.health.prevention.edit, 'Vorsorge bearbeiten');
  const enAdd = JSON.parse(read('public/locales/en.json')).health.prevention.add;
  for (const file of readdirSync(join(ROOT, 'public/locales')).filter((f) => f.endsWith('.json') && f !== 'en.json')) {
    assert.notEqual(JSON.parse(read(`public/locales/${file}`)).health.prevention.add, enAdd, `${file}: der Dialogtitel ist uebersetzt`);
  }
});

/* R18 (Ursache zu #1770): DIE "HEUTE"-REGION SPRINGT NICHT INS BILD.
 *
 * Gemessen bei 390x844, drei Laeufe: die Region stand per `:has()` auf
 * `display: none`, bis die Uebersicht geladen war, und erschien dann mit 480px
 * auf einmal - `.health-areas` von y=81 auf y=577, Layout-Shift 0,58. Dazu
 * wuchs jede Bereichszeile von 49 auf 63px, wenn ihr Status eintraf.
 * Nachher: 0,003 (PerformanceObserver 'layout-shift', derselbe Weg).
 *
 * Der Browser misst das Ergebnis; hier steht, was es traegt - und die drei
 * Stellen, an denen es wieder kippen kann. */
// Critique R22 (D4, a6): das Skelett der Heute-Region kennt die Hoehe des
// Inhalts erst ab dem zweiten Aufruf. Beim ersten fehlte ihm die Kurzzeile, und
// die Bereichsliste rutschte mit den Daten von y=577 auf y=639 (CLS 0,023 bei
// 390x844, 4x CPU); ein Konto mit weniger Faelligem zog sie hoch. Solange die
// Region wartet, haelt die Liste ihren Platz unsichtbar - und ein haengender
// Abruf verbirgt sie hoechstens PRIORITY_WAIT_MS lang.
// R24 S13 (S12-F3): der Status einer Bereichszeile kommt nach ihrem Namen an,
// und ein Name allein steht mittig (R18, #1770) - mit dem Status rueckte er um
// eine halbe Zeile hoch. Gemessen 1440x900, Eintritt ueber die Seitenleiste:
// Shift 0,0015-0,0024 an fuenf `.health-area-row__name` (y 584 -> 573 ...).
// Dieselbe Antwort wie R22 D4: die Liste haelt ihren Platz unsichtbar, bis
// die erste Runde der Status steht, und erscheint dann EINMAL an ihrem Ort -
// hoechstens STATUS_WAIT_MS lang, ein haengender Abruf verbirgt die
// Navigation nie.
// ── R22 S8 (Critique a5, D12): Gesundheit ──────────────────────────────────

// R22 D12 liess den Detailkopf mit Grundstreifen kleben; R24 (Critique G5
// P2-2) nimmt ihm die eigene Flaeche. Gemessen 1440x900 vorher: weisse
// 64px-Karte y=85, erster Inhalt y=193 (Vitalwerte-Segment), auf der
// Uebersicht „Übersicht" doppelt neben der markierten Zeile.
// F4.5 (Tablette und Verb am Einnehmen-Knopf) ist mit R24 E10 gegenstandslos:
// Einnehmen ist der Abhak-Ring vor der Zeile (test:health-meds "R24 E10"), das
// sichtbare Wort "Einnehmen" und sein Key `health.meds.take` sind entfallen.

// R24 E9 (Ulas 2026-10-28; Critique G5 P1-1, G0 P2-2, G5 P2-3): jede Ansicht
// der Gesundheit hat ihren FAB. Uebersicht: „+ Erfassen" mit einem Menue am
// Knopf (popovertarget, die Popover-API oeffnet, schliesst und gibt den Fokus
// zurueck); Zyklus: „+ Tag". Der Platz des angedockten Knopfs steht, damit
// die Personenwahl daneben nicht springt (gemessen 1440: x 1008-1167 -> 1008).
// R24 S14: der Export stand mit `justify-content: flex-end` am rechten Rand des
// Platzes, solange der Knopf fehlte, und sprang um dessen Breite, sobald er
// erschien - beim Eintritt (0,0002 an #health-tools, x 1368 -> 1246; die
// Uebersicht kennt die Person erst nach dem Laden) und zweimal je
// Bereichswechsel (gemessen 1440: x 1209-1280 je Nomen). Jetzt steht das
// Werkzeug am Anfang des Platzes, der Knopf schliesst an dessen Ende ab.
// R24 (Critique G5 P2-7): mobil lag „Bei Bedarf" mit seinem Ring in der Falte
// unter der Bereichsliste, und „Letzte Vitalwerte" zeigte 2 von 9 Werten.
// Gemessen 390x844 vorher: Bei Bedarf nur nach Aufklappen (y > 1500), jetzt
// y=373 direkt unter „Heute faellig", vor „Alle Bereiche" (y=520).
// R24 (Critique G5 P3-1): das Personenmenue kam in Haushaltsreihenfolge, die
// eigene Ansicht („Ich") stand zuletzt.
test('R24 G5 P3-1: im Personenmenue steht „Ich" zuerst', async () => {
  const { personSwitcherMarkup } = await import('../public/utils/health-person-switcher.js');
  const members = [{ id: 3, display_name: 'Emma' }, { id: 2, display_name: 'Alex' }, { id: 1, display_name: 'Linda' }];
  const html = personSwitcherMarkup(members, 3, 1, { menuId: 'm', label: 'Person' });
  const order = [...html.matchAll(/data-person-id="(\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['1', '3', '2'], 'ich zuerst, die anderen in ihrer Reihenfolge');
  assert.match(html, /aria-label="Person: Emma"/, 'der Knopf nennt weiter die gewaehlte Person');
});

// R24 (Critique G5 P2-4, P3-6): Dialoge der Gesundheit nach D4. Gemessen
// vorher: Aktivitaet Fokus im Datum (Art * davor), Vorsorge-Name ohne Stern,
// Naehrwerte 850px mit neun Zahlfeldern; leere Naehrwerte mit zwei
// Leerzustaenden (Ziel-Hinweis + Bereichs-Leerzustand). Nachher (1440):
// Aktivitaet Fokus „Art *", Vorsorge „Name *" required, Naehrwerte 526px.
// R24 (Critique G5 P2-5): das Fastenziel stand nur im Einstellungsblatt hinter
// „...", gestartet lief man „Ohne Ziel"; Nachtragen stand im „..." UND im
// Leerzustand. Gemessen nachher (1440): Ziel-Leiste in der Bereit-Karte,
// Wahl 16:8 gespeichert, Fokus bleibt auf „16:8"; ohne Verlauf nur der Leerzustand.
// Escape schliesst das „..." (gemessen, erledigt vorab 71b012bc8).
// R24 (Critique G5 P2-6, P3-2, P3-3): vorher 1440 - Zeitraum als eigene
// Kapsel mit Ring (36px) ueber den Kacheln, der Stepper im Diagrammkopf;
// Blutdruck + Puls 2 x 270px fuer drei Messungen, Puls in Amber; neun Kacheln
// in vier Spalten mit drei leeren Zellen, Aktivitaet 170px leer neben vier
// Kennzahlen; Uebersicht-Kacheln ohne Trendlinie. Nachher: Segment + EIN
// Stepper (utils/period-stepper.js) in einer Zeile, Diagramme 2 x 200px.
// R24 (Critique G5 P3-4, P3-5). Zyklus vorher: Ring „Nächste Periode: in 22
// Tagen" + Kachel „Nächste Periode 19.11." nebeneinander. Labor vorher: Verlauf
// ueber ein natives <select>, Spalte „Bewertung" leer bis auf eine Zeile,
// „Bearbeiten" als Geisterknopf. Nachher (1440 + 390): Tipp auf „Ferritin" ->
// „Verlauf · Ferritin", Fokus bleibt am Namen, aria-pressed.
// --------------------------------------------------------
// Die gezeichnete Gesundheitsseite: Dialoge, Kalender, Blase
// --------------------------------------------------------
// Gemessen an der laufenden Seite (test/health-harness.js): was openModal()
// bekommt, was ein Tipp sendet oder wohin er fuehrt, was der Kalender und die
// Blase zeichnen. Kein Quelltext.
const { withHealth, settle } = await import('./health-harness.js');
const { parseHtml, FakeElement } = await import('./fake-dom.js');
const { installMiniDom } = await import('./mini-dom.js');
const { setPermissions, clearPermissions } = await import('../public/permissions.js');
const { __test: health } = await import('../public/pages/health/index.ts');
const { todayKey: heuteKey, addLocalDays } = await import('../public/shared/date.js');
const { FLOW_LEVELS } = await import('../public/shared/health-cycle.js');

/** Ein paar Takte, bis Antworten und Folge-Renders durch sind. */
const zug = () => settle(20);

/** Zyklus mit fuenf abgeschlossenen Perioden im 28-Tage-Takt bis vor zehn Tagen. */
function zyklus({ offen = false, blutung = false, settings = {} } = {}) {
  const heute = heuteKey();
  const perioden = /** @type {{ id: number, user_id: number, start_date: string, end_date: string | null }[]} */ ([0, 1, 2, 3, 4].map((i) => ({ id: 50 + i, user_id: 1, start_date: addLocalDays(heute, -10 - 28 * i), end_date: addLocalDays(heute, -6 - 28 * i) })));
  // Offen: die juengste Periode lief vor 30 Tagen an und wurde nie beendet -
  // die Vorhersage ist faellig, eine zweite Periode darf die Blase nicht anbieten.
  if (offen) perioden[0] = { id: 50, user_id: 1, start_date: addLocalDays(heute, -30), end_date: null };
  return {
    '/health/cycle/periods': { data: perioden },
    // Blutung: zwei Tage je Periode - die Blutungslast traegt ein Diagramm.
    '/health/cycle/logs': { data: blutung ? perioden.flatMap((p, i) => [0, 1].map((d) => ({ id: 800 + i * 2 + d, user_id: 1, log_date: addLocalDays(p.start_date, d), flow: d ? 'medium' : 'light' }))) : [] },
    '/health/cycle/settings': { data: { enabled: 1, ...settings } },
  };
}

/**
 * Das zuletzt geoeffnete Formular als Baum, mit seinem onSave() verdrahtet.
 * @param {unknown[]} opened
 */
function formular(opened) {
  const opts = /** @type {ModalOpts | undefined} */ (opened.at(-1));
  assert.ok(opts, 'Reichweite: ein Dialog ist offen');
  const panel = parseHtml(`<div>${typeof opts.content === 'function' ? opts.content() : opts.content}</div>`).children[0];
  opts.onSave?.(panel);
  return { opts, panel };
}

/**
 * Schliessen-Haken des Modals: merkt jeden Aufruf, antwortet mit `antwort`.
 * @param {boolean} antwort
 */
function schliessen(antwort) {
  const aufrufe = /** @type {Record<string, unknown>[]} */ ([]);
  const vorher = /** @type {TestGlobals} */ (globalThis).__closeModal;
  /** @type {TestGlobals} */ (globalThis).__closeModal = async (opts) => { aufrufe.push(opts ?? {}); return antwort; };
  return { aufrufe, zurueck: () => { if (vorher === undefined) delete /** @type {TestGlobals} */ (globalThis).__closeModal; else /** @type {TestGlobals} */ (globalThis).__closeModal = vorher; } };
}

test('alte /health?tab=-Adresse: die erste Auswahl ist der Bereich der Adresse, nicht die Uebersicht', async () => {
  await withHealth({ route: '/health?tab=meds', width: 1280 }, ({ container, stage }) => {
    assert.equal(stage.window.location.pathname, '/health/meds', 'die Adresse ist umgeschrieben');
    assert.equal(stage.window.location.search, '', 'ohne ?tab=');
    const gewaehlt = container.querySelectorAll('.health-area-row[aria-current="true"]');
    assert.equal(gewaehlt.length, 1);
    assert.equal(gewaehlt[0].getAttribute('data-md-id'), 'meds', 'die Seite waehlt den Bereich, den die alte Adresse nannte');
  });
});

test('auch die Soft-Navigation (update) loest eine alte ?tab=-Adresse ein, bevor sie auswaehlt', async () => {
  const { update } = await import('../public/pages/health/index.ts');
  await withHealth({ route: '/health', width: 1280 }, async ({ container, stage }) => {
    const loc = stage.window.location;
    Object.assign(loc, { pathname: '/health', search: '?tab=labs', href: 'http://localhost/health?tab=labs' });
    assert.equal(await update({ path: '/health' }), true);
    await zug();
    assert.equal(loc.pathname, '/health/labs', 'die alte Adresse ist eingeloest, nicht der Pfad des Aufrufs');
    assert.equal(loc.search, '');
    assert.equal(stage.window.history.state?.path, '/health/labs');
    assert.equal(container.querySelector('.health-area-row[aria-current="true"]')?.getAttribute('data-md-id'), 'labs');
  });
});

test('Tagesdialog: kein Autofokus aufs erste Feld, der Fokus steht auf dem ersten Blutungs-Chip; der Titel haengt am Datum', async () => {
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus() }, ({ opened }) => {
    health.openDayLogModal('2026-03-04');
    const { opts, panel } = formular(opened);
    assert.equal(opts.initialFocus, 'none', 'modal.js setzt keinen eigenen Erstfokus (das waere die Basaltemperatur weiter unten)');
    const erster = panel.querySelector('[data-group="flow"] .health-choice');
    assert.ok(erster, 'Reichweite: die Blutungsreihe steht');
    assert.ok(panel.ownerDocument.activeElement === erster, 'der Fokus steht auf dem ersten Blutungs-Chip');
    // Das geschuetzte Leerzeichen vor dem Punkt: der Titel bricht nicht vor "·".
    assert.match(opts.title, /^health\.cycle\.dayLog\.title · \S/);
  });
});

test('Tagesdialog: das Absenden sendet Zervixschleim, LH-/Schwangerschaftstest, Gefuehle und Intimitaet - nie mood', async () => {
  const gesendet = /** @type {[string, Record<string, unknown>][]} */ ([]);
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus(), writes: { post: async (path, body) => { gesendet.push([path, /** @type {Record<string, unknown>} */ (body)]); return { data: { id: 1 } }; } } }, async ({ opened }) => {
    health.openDayLogModal(heuteKey());
    const { panel } = formular(opened);
    for (const sel of ['[data-group="mucus"] .health-choice[data-mucus="creamy"]', '[data-group="lh-test"] .health-choice[data-lh-test="positive"]',
      '[data-group="pregnancy-test"] .health-choice[data-pregnancy-test="negative"]', '[data-group="intimacy"] .health-choice[data-intimacy="protected"]',
      '[data-group="feelings"] [data-feeling]']) {
      const knopf = panel.querySelector(sel);
      assert.ok(knopf, `Reichweite: ${sel}`);
      knopf.click();
    }
    /** @type {FakeEl} */ (panel.querySelector('#cycle-log-form')).dispatchEvent({ type: 'submit', bubbles: true, preventDefault() {} });
    await zug();
  });
  const log = gesendet.find(([path]) => path === '/health/cycle/logs');
  assert.ok(log, 'der Tag ist gesendet');
  const body = log[1];
  assert.equal(body.cervix_mucus, 'creamy');
  assert.equal(body.lh_test, 'positive');
  assert.equal(body.pregnancy_test, 'negative');
  assert.equal(body.intimacy, 'protected');
  assert.equal(/** @type {unknown[]} */ (body.feelings).length, 1);
  assert.ok(!('mood' in body), 'mood ist seit Migration 211 nur noch ein Lesewert');
});

test('Tagesdialog: die Schnellzugriffe schliessen ueber den Dirty-Check, und nur ein geschlossener Dialog navigiert', async () => {
  for (const [knopf, ziel] of [['cycle-log-painkiller', '/health/meds'], ['cycle-log-weight', '/health/vitals']]) {
    for (const zu of [true, false]) {
      const navigiert = /** @type {string[]} */ ([]);
      const haken = schliessen(zu);
      try {
        await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus(), yuvomi: { navigate: async (/** @type {string} */ p) => { navigiert.push(p); } } }, async ({ opened }) => {
          health.openDayLogModal(heuteKey());
          const { panel } = formular(opened);
          /** @type {FakeEl} */ (panel.querySelector(`[data-action="${knopf}"]`)).click();
          await zug();
        });
      } finally { haken.zurueck(); }
      assert.equal(haken.aufrufe.length, 1, `${knopf}: der Dialog wird geschlossen`);
      assert.notEqual(haken.aufrufe[0].force, true, `${knopf}: nicht erzwungen - ungespeicherte Eingaben fragen nach`);
      assert.deepEqual(navigiert, zu ? [ziel] : [], `${knopf}: ${zu ? 'nach dem Schliessen weiter' : 'abgelehnt, also bleiben'}`);
    }
  }
});

test('Periodendialog: Zukunftsdatum und Ueberschneidung warnen am Feld, das Speichern bleibt moeglich', async () => {
  const gesendet = /** @type {[string, Record<string, unknown>][]} */ ([]);
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus(), writes: { post: async (path, body) => { gesendet.push([path, /** @type {Record<string, unknown>} */ (body)]); return { data: { id: 1 } }; } } }, async ({ opened }) => {
    health.openPeriodModal(null);
    const { panel } = formular(opened);
    const warnung = /** @type {FakeEl} */ (panel.querySelector('[data-role="period-warning"]'));
    const start = /** @type {FakeEl} */ (panel.querySelector('#cycle-start'));
    const ende = /** @type {FakeEl} */ (panel.querySelector('#cycle-end'));
    // Ohne Ende zaehlt eine Periode als offen und ueberschnitte alles danach.
    const setze = (/** @type {string} */ wert) => { ende.value = addLocalDays(wert, 2); start.value = wert; start.dispatchEvent({ type: 'input', bubbles: true }); };
    const heute = heuteKey();
    setze(addLocalDays(heute, -60));
    assert.equal(warnung.hidden, true, 'ein freier Tag in der Vergangenheit warnt nicht');
    setze(addLocalDays(heute, 3));
    assert.equal(warnung.hidden, false);
    assert.equal(warnung.textContent, 'health.cycle.period.warningFuture');
    setze(addLocalDays(heute, -8));
    assert.equal(warnung.hidden, false);
    assert.equal(warnung.textContent, 'health.cycle.period.warningOverlap', 'der Tag liegt in der juengsten Periode');
    /** @type {FakeEl} */ (panel.querySelector('#cycle-period-form')).dispatchEvent({ type: 'submit', bubbles: true, preventDefault() {} });
    await zug();
  });
  assert.deepEqual(gesendet.map(([path, body]) => [path, body.start_date]), [['/health/cycle/periods', addLocalDays(heuteKey(), -8)]], 'die Warnung blockiert nicht');
});

/**
 * Den Zyklus-Kalender fuer `zustand` zeichnen, mit `heute` als Uhr.
 * @param {import('node:test').TestContext} t
 * @param {string} heute
 * @param {{ own?: boolean, pms?: Parameters<typeof health.cycleCalendarMarkup>[1] } & Record<string, unknown>} zustand
 */
function kalender(t, heute, { own = true, pms = null, ...zustand }) {
  uhr(t, heute);
  const vorAnker = zyklusZustand.anchor;
  const abraeumen = installMiniDom();
  setPermissions({ admin: false, modules: { health: 'write' }, widgets: {}, capabilities: {} });
  health.setViewStateForTest('cycle', { meId: 1, personId: own ? 1 : 2, likelihoodSymptom: null, settings: {}, periods: [], logs: [], ...zustand });
  try {
    return parseHtml(`<div>${health.cycleCalendarMarkup(own, pms, own)}</div>`).children[0];
  } finally {
    health.setViewStateForTest('cycle', { periods: [], logs: [], settings: {}, anchor: vorAnker });
    clearPermissions();
    abraeumen();
  }
}

const { cycle: zyklusZustand } = await import('../public/pages/health/views/cycle-model.ts');
const UHREN = new WeakSet();
/**
 * Die Uhr eines Tests anhalten, einmal je Test.
 * @param {import('node:test').TestContext} t
 * @param {string} tag
 */
function uhr(t, tag) {
  if (UHREN.has(t)) return;
  UHREN.add(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(`${tag}T10:00:00Z`) });
}

/**
 * Was die Legende nennt und was die Tage des Monats zeigen, als zwei Mengen
 * derselben Namen. Tage ausserhalb des Monats zaehlen nicht.
 * @param {FakeEl} kal
 */
function legendeUndMonat(kal) {
  const legende = new Set();
  for (const item of kal.querySelectorAll('.cycle-legend__item')) legende.add(item.textContent.trim());
  for (const dot of kal.querySelectorAll('.cycle-legend__flow-dot')) legende.add(`flow:${dot.getAttribute('data-flow')}`);
  const monat = new Set();
  const zeigt = (/** @type {string} */ cls, /** @type {string} */ name) => (kal.querySelectorAll(`.cycle-cal__day:not(.is-out)${cls}`).length ? monat.add(name) : null);
  zeigt('.has-log', 'health.cycle.legend.logged');
  zeigt('.is-menstruation:not(.is-predicted)', 'health.cycle.legend.period');
  zeigt('.is-menstruation.is-predicted', 'health.cycle.legend.predicted');
  zeigt('.is-fertile', 'health.cycle.legend.fertile');
  zeigt('.is-ovulation:not(.is-confirmed)', 'health.cycle.legend.ovulation');
  zeigt('.is-ovulation.is-confirmed', 'health.cycle.status.ovulationConfirmed');
  zeigt('.is-today', 'health.cycle.legend.today');
  zeigt('.is-pms', 'health.cycle.legend.pms');
  if (kal.querySelectorAll('.cycle-cal__day:not(.is-out) .cycle-cal__intimacy-icon').length) monat.add('health.cycle.intimacy.label');
  for (const tag of kal.querySelectorAll('.cycle-cal__day:not(.is-out)[data-flow]')) monat.add(`flow:${tag.getAttribute('data-flow')}`);
  return { legende, monat };
}

// Juni 2026: drei Perioden im 28-Tage-Takt, Blutung in allen vier Staerken,
// ein Eintrag ohne Blutung, Intimitaet, und ein Temperaturanstieg, der den
// Eisprung bestaetigt (heute ist der 10.).
const JUNI = {
  anchor: '2026-06-15',
  periods: ['2026-04-06', '2026-05-04', '2026-06-01'].map((start, i) => ({ id: i + 1, start_date: start, end_date: addLocalDays(start, 4) })),
  // Ein Eintrag je Tag: Blutung und Temperatur stehen im selben.
  logs: [
    ...[36.3, 36.3, 36.3, 36.3, 36.3, 36.3, 36.55, 36.6, 36.58].map((temp, i) => ({
      id: 30 + i, log_date: addLocalDays('2026-06-01', i), basal_temp: temp, basal_temp_unit: 'c', flow: FLOW_LEVELS[i]?.value ?? null,
    })),
    { id: 40, log_date: '2026-06-12', intimacy: 'protected' },
    { id: 41, log_date: '2026-06-20', note: 'x' },
  ],
};

test('R23 + A-9/B-1 + T2: die Legende nennt genau, was der Monat zeigt - die Blutung als EINE Zeile der Staerken', (t) => {
  const kal = kalender(t, '2026-06-10', JUNI);
  const { legende, monat } = legendeUndMonat(kal);
  assert.deepEqual([...legende].sort(), [...monat].sort());
  // Der Monat zeigt alles, was die Legende kennt: keine leere Probe.
  for (const name of ['health.cycle.legend.logged', 'health.cycle.legend.period', 'health.cycle.status.ovulationConfirmed', 'health.cycle.legend.today', 'health.cycle.intimacy.label']) {
    assert.ok(monat.has(name), `Reichweite: der Juni zeigt ${name}`);
  }
  assert.ok(kal.querySelectorAll('.cycle-cal__day.is-confirmed').length > 0, 'der bestaetigte Eisprung hat eine eigene Klasse');
  assert.equal(kal.querySelectorAll('.cycle-cal__day.is-confirmed.is-predicted').length, 0, 'bestaetigt ist keine Vorhersage');
  const zeilen = kal.querySelectorAll('.cycle-legend__flow-row');
  assert.equal(zeilen.length, 1, 'die Staerken stehen in EINER Zeile');
  assert.deepEqual(zeilen[0].querySelectorAll('.cycle-legend__flow-dot').map((d) => d.getAttribute('data-flow')), FLOW_LEVELS.map((f) => f.value), 'alle vier Stufen, in ihrer Reihenfolge');
});

test('R23: nur eine Staerke im Monat - nur sie steht in der Skala; Tage des Nachbarmonats zaehlen nicht', (t) => {
  const eine = kalender(t, '2026-06-10', { ...JUNI, logs: [{ id: 1, log_date: '2026-06-02', flow: FLOW_LEVELS[1].value }] });
  assert.deepEqual(eine.querySelectorAll('.cycle-legend__flow-dot').map((d) => d.getAttribute('data-flow')), [FLOW_LEVELS[1].value]);
  const { legende, monat } = legendeUndMonat(eine);
  assert.deepEqual([...legende].sort(), [...monat].sort());
});

test('R23: ein Monat ohne alles traegt keine Legende - auch wenn ein Nachbartag im Raster etwas zeigt', (t) => {
  // Juli 2026 beginnt an einem Mittwoch: Montag und Dienstag sind der 29. und 30. Juni.
  const kal = kalender(t, '2026-06-10', { anchor: '2026-07-15', logs: [{ id: 1, log_date: '2026-06-29', flow: 'heavy', intimacy: 'protected' }] });
  const nachbar = kal.querySelectorAll('.cycle-cal__day.is-out[data-flow]');
  assert.equal(nachbar.length, 1, 'Reichweite: der Nachbartag steht im Raster und zeigt seine Blutung');
  assert.equal(kal.querySelector('.cycle-legend'), null);
});

test('Intimitaet nur in der eigenen Ansicht: kein Herz am Tag, keins in der Legende', (t) => {
  const eigen = kalender(t, '2026-06-10', JUNI);
  assert.ok(eigen.querySelectorAll('.cycle-cal__intimacy-icon').length > 0, 'Reichweite: eigen steht das Herz');
  const fremd = kalender(t, '2026-06-10', { ...JUNI, own: false });
  assert.equal(fremd.querySelectorAll('.cycle-cal__intimacy-icon').length, 0);
  assert.equal(fremd.querySelectorAll('.cycle-legend__heart-icon').length, 0);
  assert.ok(!legendeUndMonat(fremd).legende.has('health.cycle.intimacy.label'));
});

test('PMS: der Kalender schattiert das uebergebene Fenster nur auf Tagen ohne eigene Phase, und erklaert es nur, wenn es im Monat steht', (t) => {
  const fenster = { start: '2026-06-24', end: '2026-06-30', symptomKeys: ['headache'] };
  const mit = kalender(t, '2026-06-10', { ...JUNI, pms: fenster });
  const pms = mit.querySelectorAll('.cycle-cal__day.is-pms');
  assert.ok(pms.length > 0, 'Reichweite: das Fenster liegt im Juni');
  for (const tag of pms) {
    assert.ok(!/\bis-(menstruation|fertile|ovulation)\b/.test(/** @type {string} */ (tag.getAttribute('class'))), 'eine Phasenflaeche behaelt ihre Farbe');
  }
  assert.ok(legendeUndMonat(mit).legende.has('health.cycle.legend.pms'));
  const ohne = kalender(t, '2026-06-10', JUNI);
  assert.equal(ohne.querySelectorAll('.is-pms').length, 0, 'ohne Fenster keine Schattierung');
  // Das Juni-Raster endet am Sonntag, dem 5. Juli: dort schattiert, aber nicht im Monat.
  const nachbar = kalender(t, '2026-06-10', { ...JUNI, pms: { start: '2026-07-02', end: '2026-07-04', symptomKeys: ['headache'] } });
  assert.ok(nachbar.querySelectorAll('.cycle-cal__day.is-out.is-pms').length > 0, 'Reichweite: das Fenster liegt auf Nachbartagen im Raster');
  assert.ok(!legendeUndMonat(nachbar).legende.has('health.cycle.legend.pms'), 'ein Fenster ausserhalb des Monats erklaert sich nicht');
});

test('PMS: die eigene Zyklusseite zeigt das Fenster, die Ansicht einer anderen Person nie', async (t) => {
  uhr(t, '2026-04-01');
  const { renderCycleShell } = await import('../public/pages/health/views/cycle.ts');
  const perioden = ['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'].map((start, i) => ({ id: i + 1, user_id: 1, start_date: start, end_date: addLocalDays(start, 4) }));
  const logs = [['2026-01-26', 'bloating'], ['2026-02-23', 'bloating'], ['2026-01-24', 'headache'], ['2026-02-21', 'headache']]
    .map(([log_date, key], i) => ({ id: 70 + i, user_id: 1, log_date, symptoms: [{ key }] }));
  // Der Monat des Kalenders ist Modulzustand (beim Laden des Moduls gesetzt):
  // fuer diese Uhr auf den April.
  const vorAnker = zyklusZustand.anchor;
  health.setViewStateForTest('cycle', { anchor: '2026-04-01' });
  t.after(() => health.setViewStateForTest('cycle', { anchor: vorAnker }));
  await withHealth({ route: '/health/cycle', width: 1280, answers: { '/health/cycle/periods': { data: perioden }, '/health/cycle/logs': { data: logs }, '/health/cycle/settings': { data: { enabled: 1 } } } }, async ({ container }) => {
    assert.ok(container.querySelectorAll('.cycle-cal__day.is-pms').length > 0, 'eigen: das Fenster aus dem Symptom-Muster steht im April');
    assert.ok(container.querySelector('.cycle-legend .is-pms'), 'und die Legende erklaert es');
    health.setViewStateForTest('cycle', { personId: 2 });
    try {
      renderCycleShell();
      await zug();
      assert.ok(container.querySelector('.cycle-cal'), 'Reichweite: der fremde Kalender steht');
      assert.equal(container.querySelectorAll('.is-pms').length, 0, 'fremd: kein Fenster, dessen Einstellungen der beobachteten Person gehoeren');
    } finally { health.setViewStateForTest('cycle', { personId: 1 }); }
  });
});

test('Blase: bei offener Periode und faelliger Vorhersage "laeuft die noch?" mit Beenden - nie ein zweites Starten', async () => {
  const geschrieben = /** @type {[string, string, unknown][]} */ ([]);
  const writes = { patch: async (/** @type {string} */ path, /** @type {unknown} */ body) => { geschrieben.push(['PATCH', path, body]); return { data: {} }; }, put: async (/** @type {string} */ path, /** @type {unknown} */ body) => { geschrieben.push(['PUT', path, body]); return { data: {} }; }, post: async (/** @type {string} */ path, /** @type {unknown} */ body) => { geschrieben.push(['POST', path, body]); return { data: { id: 1 } }; } };
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus({ offen: true }), writes }, async ({ container }) => {
    const blase = container.querySelector('.cycle-bubble');
    assert.ok(blase, 'Reichweite: die Blase hat etwas zu sagen');
    assert.match(blase.textContent, /health\.cycle\.bubble\.periodStillOpen/);
    assert.equal(blase.querySelector('[data-action="cycle-bubble-start-period"]'), null, 'kein zweites Starten neben einer offenen Periode');
    /** @type {FakeEl} */ (blase.querySelector('[data-action="cycle-bubble-end-period"]')).click();
    await zug();
  });
  const ende = geschrieben.find(([, path]) => path === '/health/cycle/periods/50');
  assert.ok(ende, `der Knopf beendet die offene Periode (${JSON.stringify(geschrieben)})`);
  assert.equal(/** @type {Record<string, unknown>} */ (ende[2]).end_date, heuteKey());
  assert.ok(!geschrieben.some(([m, path]) => m === 'POST' && path === '/health/cycle/periods'), 'und legt keine neue an');
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus({ offen: false }) }, ({ container }) => {
    // Gegenprobe: ohne offene Periode ist "faellig" nicht erreicht - die
    // Blase der geschlossenen Reihe bietet kein Beenden an.
    assert.equal(container.querySelector('[data-action="cycle-bubble-end-period"]'), null);
  });
});

test('Blase: die Schwangerschaft zeigt das Baby-Zeichen in derselben Huelle wie die gewoehnliche Blase', () => {
  const abraeumen = installMiniDom();
  setPermissions({ admin: false, modules: { health: 'write' }, widgets: {}, capabilities: {} });
  health.setViewStateForTest('cycle', { meId: 1, personId: 1, periods: [], logs: [], settings: {} });
  try {
    const huelle = (/** @type {string} */ html) => {
      const blase = /** @type {FakeEl} */ (parseHtml(`<div>${html}</div>`).children[0].querySelector('.cycle-bubble'));
      return { klasse: blase.getAttribute('class'), kinder: blase.children.map((c) => c.getAttribute('class')), zeichen: /** @type {FakeEl} */ (blase.querySelector('.cycle-bubble__icon [data-lucide]')).getAttribute('data-lucide') };
    };
    const schwanger = huelle(health.cycleBubbleMarkup(/** @type {any} */ ({ isPregnant: true, pregnancy: {} }), null, true));
    const gewoehnlich = huelle(health.cycleBubbleMarkup(/** @type {any} */ ({ isPregnant: false, hasData: true, phase: 'follicular', cycleDay: 3, daysUntilNext: 0 }), null, true));
    assert.equal(schwanger.zeichen, 'baby');
    assert.equal(gewoehnlich.zeichen, 'sparkles');
    assert.equal(schwanger.klasse, gewoehnlich.klasse);
    assert.deepEqual(schwanger.kinder, gewoehnlich.kinder);
  } finally {
    health.setViewStateForTest('cycle', { periods: [], logs: [], settings: {} });
    clearPermissions();
    abraeumen();
  }
});

test('A-5: die Quelle der Mittelwerte spricht in der Ansicht einer anderen Person neutral', async () => {
  const { cycleStatsMarkup } = await import('../public/pages/health/views/cycle-bubble.ts');
  const abraeumen = installMiniDom();
  setPermissions({ admin: false, modules: { health: 'write' }, widgets: {}, capabilities: {} });
  const vorhersage = /** @type {any} */ ({ hasData: true, nextStart: '2026-07-01', stats: { source: 'history', count: 4, avgCycle: 28, avgPeriod: 5, regular: true } });
  try {
    const quelle = (/** @type {number} */ personId) => {
      health.setViewStateForTest('cycle', { meId: 1, personId, periods: [], logs: [], settings: {} });
      return parseHtml(`<div>${cycleStatsMarkup(vorhersage)}</div>`).children[0].textContent;
    };
    assert.match(quelle(1), /health\.cycle\.stats\.source\.history\{/);
    assert.match(quelle(2), /health\.cycle\.stats\.source\.historyOther\{/);
  } finally {
    health.setViewStateForTest('cycle', { periods: [], logs: [], settings: {}, personId: 1 });
    clearPermissions();
    abraeumen();
  }
});

/**
 * Jeder Text und jeder Attributwert unter `wurzel`, in Dokumentreihenfolge.
 * @param {FakeEl} wurzel
 */
function alleTexte(wurzel) {
  const texte = /** @type {(string | null)[]} */ ([wurzel.textContent]);
  for (const el of [wurzel, ...wurzel.descendants()]) {
    for (const name of el.getAttributeNames?.() ?? []) texte.push(el.getAttribute(name));
  }
  return texte.join('\n');
}

// Daten fuer jeden Dialog der Gesundheit: ein Medikament mit einer Einnahme
// (der Einnahme-Dialog oeffnet nur an einer bestehenden).
const DIALOG_ANTWORTEN = {
  ...zyklus(),
  '/health/medications': () => ({ data: [{ id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [], logs: [{ id: 5, medication_id: 8, taken_at: `${heuteKey()}T08:00`, status: 'taken', dose_qty: 1 }] }] }),
};

/** Jeder Erfassen-Dialog der Gesundheit: Name -> Oeffner. */
const DIALOGE = {
  vital: () => health.openVitalModal({}),
  med: () => health.openMedModal(null),
  'med-log': () => health.openMedLogModal(5),
  lab: () => health.openLabModal(null),
  activity: () => health.openActivityModal(null),
  prevention: () => health.openPreventionModal(null),
  nutrition: () => health.openNutritionModal(null),
  'nutrition-target': () => health.openNutritionTargetModal(),
  period: () => health.openPeriodModal(null),
  'day-log': () => health.openDayLogModal(heuteKey()),
  'cycle-settings': () => health.openCycleSettingsModal(),
  'cycle-import': () => health.openCycleImportModal(),
};

/**
 * Oeffnet jeden Dialog auf der gezeichneten Seite; `fn(name, opts, panel)` misst.
 * @param {(name: string, opts: ModalOpts, panel: FakeEl) => unknown} fn
 */
async function jederDialog(fn) {
  // Auf der Medikamentenseite: der Einnahme-Dialog oeffnet nur an einer geladenen Einnahme.
  await withHealth({ route: '/health/meds', width: 1280, answers: DIALOG_ANTWORTEN }, async ({ opened }) => {
    for (const [name, oeffne] of Object.entries(DIALOGE)) {
      const vorher = opened.length;
      oeffne();
      await zug();
      assert.equal(opened.length, vorher + 1, `Reichweite: ${name} oeffnet`);
      const opts = /** @type {ModalOpts} */ (opened.at(-1));
      const panel = parseHtml(`<div>${typeof opts.content === 'function' ? opts.content() : opts.content}</div>`).children[0];
      await fn(name, opts, panel);
    }
  });
}

test('R14 P8: kein Dialog der Gesundheit traegt ein natives Datumsfeld; die Vorsorge nimmt den Kanon-Datumswaehler', async () => {
  const gesehen = /** @type {string[]} */ ([]);
  await jederDialog((name, _opts, panel) => {
    gesehen.push(name);
    assert.equal(panel.querySelectorAll('input[type="date"]').length, 0, `${name}: kein <input type="date">`);
    if (name === 'prevention') {
      for (const id of ['prevention-given-on', 'prevention-next-due']) {
        assert.equal(panel.querySelector(`#${id}`)?.tagName, 'YUVOMI-DATEPICKER', `${id} ist der Kanon-Datumswaehler`);
      }
    }
  });
  assert.deepEqual(gesehen, Object.keys(DIALOGE));
});

test('A-4: jede Zahl von Tagen geht mit `count` in die Uebersetzung - sonst stuende "1 Tage"', async () => {
  // Der Stub von t() haengt die Werte als JSON an den Schluessel. Gemessen an
  // allem, was die Zyklusseite und ihre Dialoge zeigen: kein Aufruf ohne
  // numerisches `count`.
  const schluessel = /health\.cycle\.(unit\.days|history\.cycleLength)(\{[^}\n]*\})?/g;
  const funde = /** @type {string[]} */ ([]);
  const pruefe = (/** @type {string} */ wo, /** @type {string} */ text) => {
    for (const [ganz, key, werte] of text.matchAll(schluessel)) {
      funde.push(key);
      // Steht der Satz als Wert in einem anderen (die Blutungslast nennt die
      // Tage), sind seine Anfuehrungszeichen dort maskiert.
      const count = werte ? JSON.parse(werte.replaceAll('\\"', '"')).count : undefined;
      assert.equal(typeof count, 'number', `${wo}: ${ganz} ohne count`);
    }
  };
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus({ blutung: true }) }, ({ container }) => {
    assert.ok(container.querySelector('.chart__bar'), 'Reichweite: die Blutungslast ist gezeichnet');
    pruefe('Zyklusseite', alleTexte(container));
  });
  await jederDialog((name, _opts, panel) => pruefe(name, alleTexte(panel)));
  assert.ok(funde.includes('unit.days'), 'Reichweite: die Seite nennt Tage');
  assert.ok(funde.includes('history.cycleLength'), 'Reichweite: der Verlauf nennt Zykluslaengen');
});

test('R22 D12: das Messwert-Formular steht in EINEM Traeger - Typ und Wertfelder darin', async () => {
  await jederDialog((name, _opts, panel) => {
    if (name !== 'vital') return;
    const traeger = panel.querySelectorAll('.form-rows').filter((el) => !el.parentElement?.closest('.form-rows'));
    assert.equal(traeger.length, 1, 'eine Gruppe, kein zweiter Traeger');
    assert.ok(traeger[0].querySelector('#vital-type'), 'der Typ steht in ihr');
    assert.ok(traeger[0].querySelector('#vital-value-fields'), 'die Wertfelder stehen in ihr');
  });
});

// Das Nomen je Bereich in den Locales: Pille, aria und Dialogtitel sagen
// dasselbe Wort (Aktivitaet sagte "Training" / "Einheit erfassen").
test('R24 E9: die Nomen des FAB stehen in jeder Locale, eins je Bereich', () => {
  const de = JSON.parse(read('public/locales/de.json'));
  assert.equal(de.newLabel.healthOverview, 'Erfassen');
  assert.equal(de.newLabel.healthCycle, 'Tag');
  for (const l of ['de', 'en']) {
    const loc = JSON.parse(read(`public/locales/${l}.json`));
    assert.ok(loc.health.activity.add.toLowerCase().includes(loc.newLabel.healthActivity.toLowerCase()), `${l}: ${loc.health.activity.add} / ${loc.newLabel.healthActivity}`);
  }
  for (const file of readdirSync(join(ROOT, 'public/locales')).filter((f) => f.endsWith('.json'))) {
    const loc = JSON.parse(read(`public/locales/${file}`));
    assert.ok(loc.newLabel.healthOverview, `${file}: newLabel.healthOverview`);
  }
});

// --------------------------------------------------------
// Der Rahmen der gezeichneten Seite: Kopf, FAB, Heute-Region, Bereichsliste
// --------------------------------------------------------
const { healthState } = await import('../public/pages/health/state.ts');
const { HEALTH_ROUTES: ROUTEN } = await import('../public/utils/health-tabs.js');
const { PRIORITY_WAIT_MS } = await import('../public/pages/health/detail-chrome.ts');
const { sheet, stylesheet, splitTop, token, px, PHONE, DESKTOP, at, rootTokens } = await import('./css-cascade.js');
/**
 * Die Klassen eines Knotens als Liste.
 * @param {FakeEl | null | undefined} el
 */
const klassenVon = (el) => (el?.getAttribute?.('class') ?? '').split(/\s+/).filter(Boolean);
const healthCss = sheet('health.css');
const layoutCss = sheet('layout.css');

/**
 * getComputedStyle der Buehne fuer eine Fensterbreite: die Detailspalte steht
 * oder faellt, wie layout.css es an der Container-Breite entscheidet (die
 * Flaeche des Moduls ist hier so breit wie das Fenster).
 * @type {(breite: number) => (el: unknown) => Record<string, unknown>}
 */
const spalten = (breite) => (el) => (/** @type {FakeEl} */ (el).matches?.('.split-view__detail')
  ? { display: layoutCss.value(/** @type {FakeEl} */ (el), 'display', { env: { ...at(breite < 640 ? PHONE : DESKTOP, { width: breite }), containers: { 'module-surface': breite } } }) }
  : {});

// Eine Uebersicht, die etwas zu sagen hat: eine Dosis heute, eine Bedarfsdosis.
const UEBERSICHT = {
  '/health/medications': () => ({ data: [
    { id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [{ id: 2, medication_id: 8, time_of_day: '23:59', days_mask: null, dose_qty: 1, active: 1 }], logs: [] },
    { id: 9, user_id: 1, name: 'Novalgin', active: 1, prn: 1, prn_dose_qty: 1, prn_min_interval_hours: 6, schedules: [], logs: [] },
  ] }),
};

// Alle Abrufe der Bereiche haengen: die Seite steht, ihre Daten kommen nie.
const HAENGT = () => new Promise(() => {});
const HAENGEND = Object.fromEntries(['/health/vitals', '/health/medications', '/health/cycle/periods', '/health/cycle/logs', '/health/cycle/settings',
  '/health/prevention/due', '/health/prevention/records', '/health/prevention/types', '/health/labs', '/health/activities',
  '/health/nutrition/summary', '/health/nutrition/entries', '/health/fasting/state', '/health/fasting/stats'].map((p) => [p, HAENGT]));

test('Kanon: der Kopf traegt den Aktions-Slot mit dem Werkzeug, in den der Router den FAB dockt', async () => {
  await withHealth({ route: '/health', width: 1280 }, ({ container }) => {
    const werkzeug = container.querySelectorAll('.health-toolbar > .page-toolbar__actions > .health-toolbar__tools');
    assert.equal(werkzeug.length, 1);
    assert.equal(werkzeug[0].id, 'health-tools');
  });
});

test('Kanon + R24 E9: der FAB traegt in jeder Ansicht sein Nomen - auch ausgeblendet, auch in einer Ansicht ohne Aktion', async () => {
  const { updateHealthFab } = await import('../public/pages/health/fab.ts');
  for (const access of /** @type {('write' | 'read')[]} */ (['write', 'read'])) {
    for (const route of ROUTEN) {
      await withHealth({ route, width: 1280, access, answers: zyklus() }, () => {
        const fab = healthState._fab;
        assert.ok(fab, `Reichweite: ${route} hat einen FAB`);
        assert.ok(fab.getAttribute('data-dock-label'), `${route} (${access}): ohne Nomen dockt der Router nie an`);
        if (access === 'read') assert.equal(fab.hidden, true, `${route}: Nur-lesen ohne Knopf`);
        // Eine Ansicht ohne eigene Aktion behaelt das Nomen, das schon stand.
        const vorher = fab.getAttribute('data-dock-label');
        updateHealthFab('/health/nirgends');
        assert.equal(fab.hidden, true);
        assert.equal(fab.getAttribute('data-dock-label'), vorher);
      });
    }
  }
});

test('R24 E9: die Uebersicht erfasst ueber ein Menue am FAB - vier Wege, ausserhalb der Uebersicht haengt es ab', async () => {
  const navigiert = /** @type {string[]} */ ([]);
  await withHealth({ route: '/health', width: 1280, answers: zyklus(), yuvomi: { navigate: async (/** @type {string} */ p) => { navigiert.push(p); } } }, async ({ container, opened }) => {
    const fab = healthState._fab;
    assert.equal(fab.hidden, false);
    assert.equal(fab.getAttribute('data-dock-label'), 'newLabel.healthOverview');
    const menue = /** @type {FakeEl} */ (container.querySelector(`#${fab.getAttribute('popovertarget')}`));
    assert.ok(menue?.hasAttribute('popover'), 'der FAB oeffnet ein Popover-Menue der Seite');
    assert.deepEqual(menue.querySelectorAll('[data-action]').map((b) => b.getAttribute('data-action')), ['ov-add-vital', 'ov-add-activity', 'ov-go-meds', 'ov-go-cycle']);
    /** @type {FakeEl} */ (menue.querySelector('[data-action="ov-add-vital"]')).click();
    assert.equal(/** @type {ModalOpts | undefined} */ (opened.at(-1))?.title, 'health.vitals.add', 'Messwert oeffnet seinen Dialog');
    /** @type {FakeEl} */ (menue.querySelector('[data-action="ov-go-meds"]')).click();
    await zug();
    assert.deepEqual(navigiert, ['/health/meds']);
    const { update } = await import('../public/pages/health/index.ts');
    Object.assign(/** @type {HTMLElement} */ (healthState._container).ownerDocument.defaultView?.location ?? globalThis.location, { pathname: '/health/vitals', search: '' });
    await update({ path: '/health/vitals' });
    await zug();
    assert.equal(fab.hasAttribute('popovertarget'), false, 'im Bereich ist der FAB wieder ein Knopf');
  });
  await withHealth({ route: '/health', width: 1280, access: 'read' }, () => {
    assert.equal(healthState._fab.hidden, true, 'ohne Recht kein Knopf');
    assert.equal(healthState._fab.hasAttribute('popovertarget'), false);
  });
});

test('R16: der Bereichswechsel blendet ueber das Panel - zwischen Bereichen ohne Versatz, schmal mit Richtung', async () => {
  const { update } = await import('../public/pages/health/index.ts');
  // Der Loader leitet swapContent() an __motionStub: Host und Richtung je Wechsel.
  const blenden = /** @type {[FakeEl, number][]} */ ([]);
  const vorher = /** @type {TestGlobals} */ (globalThis).__motionStub;
  // Nur die Panels der Gesundheit: der Master-Detail-Baustein blendet seine Spalte selbst.
  /** @type {TestGlobals} */ (globalThis).__motionStub = (name, host, opts) => { if (name === 'swapContent' && host?.hasAttribute?.('data-health-panel')) blenden.push([host, opts?.direction ?? 0]); };
  try {
    for (const [breite, hinein] of [[1280, 0], [390, 1]]) {
      blenden.length = 0;
      // Ein frischer Seitenaufbau: der zuletzt gezeigte Bereich ist Modulzustand
      // und stammt sonst aus dem vorigen Fall.
      healthState._activeArea = null;
      await withHealth({ route: '/health', width: breite, computed: spalten(breite) }, async ({ container, stage }) => {
        const gehe = async (/** @type {string} */ pfad) => {
          Object.assign(stage.window.location, { pathname: pfad, search: '' });
          await update({ path: pfad });
          await zug();
        };
        const panel = (/** @type {string} */ pfad) => container.querySelector(`[data-health-panel="${pfad}"]`);
        assert.equal(blenden.length, 0, `${breite}: der erste Aufbau blendet nicht`);
        await gehe('/health/vitals');
        assert.equal(blenden.length, 1, `${breite}: der Wechsel blendet einmal`);
        assert.ok(blenden[0][0] === panel('/health/vitals'), `${breite}: am neuen Panel`);
        assert.equal(blenden[0][1], hinein, `${breite}: ${hinein ? 'eine Ebene tiefer gleitet hinein' : 'die Detailspalte blendet nur'}`);
        await gehe('/health/vitals');
        assert.equal(blenden.length, 1, 'dieselbe Auswahl ist kein Wechsel');
        await gehe('/health/labs');
        assert.equal(blenden.length, 2, `${breite}: Bereich zu Bereich blendet auch`);
        assert.ok(blenden[1][0] === panel('/health/labs'));
        assert.equal(blenden[1][1], 0, 'zwischen zwei Bereichen nur Deckkraft');
        assert.equal(container.querySelectorAll('.health-panel--entering').length, 0);
      });
    }
  } finally {
    if (vorher === undefined) delete /** @type {TestGlobals} */ (globalThis).__motionStub; else /** @type {TestGlobals} */ (globalThis).__motionStub = vorher;
  }
});

test('R18: kein Bereich laedt mit dem nackten Wort - jeder traegt ein Skelett mit Statusmeldung', async () => {
  const formen = { '/health': 'list', '/health/vitals': 'chart', '/health/meds': 'list', '/health/prevention': 'list', '/health/labs': 'list', '/health/activity': 'chart', '/health/nutrition': 'chart' };
  for (const [route, form] of Object.entries(formen)) {
    await withHealth({ route, width: 1280, answers: HAENGEND }, ({ container }) => {
      const panel = container.querySelector(`[data-health-panel="${route}"]`);
      const status = panel?.querySelectorAll('[role="status"]') ?? [];
      assert.equal(status.length, 1, `${route}: eine Statusmeldung, solange geladen wird`);
      assert.equal(status[0].querySelector('.sr-only')?.textContent, 'common.loading', `${route}: das Wort bleibt fuer Screenreader`);
      const sichtbar = status[0].textContent.replace('common.loading', '').trim();
      assert.equal(sichtbar, '', `${route}: sichtbar steht kein Wort, nur das Skelett`);
      if (form === 'chart') assert.equal(status[0].querySelectorAll('.skeleton-chart').length, 2, `${route}: zwei Diagramm-Skelette`);
      else {
        const karten = status[0].querySelectorAll('.skeleton-card');
        assert.equal(karten.length, 3, `${route}: drei Zeilen`);
        for (const k of karten) assert.ok(k.querySelectorAll('.skeleton-line').length >= 2, `${route}: je Zeile zwei Linien`);
      }
    });
  }
});

/**
 * Pseudoklassen am gezeichneten Baum: `:has()` mit beliebigem relativem
 * Selektor (auch mehrstufig) und `:empty`, wie der Browser sie beantwortet.
 * @type {(el: FakeEl, name: string, arg?: string) => boolean}
 */
const baum = (el, name, arg) => {
  if (name === 'has') {
    // Wie `:scope <arg>`: das Element markiert, gefragt ab seinem Elternteil
    // (dort liegen auch die Geschwister fuer `+`/`~`).
    el.setAttribute('data-baum-scope', '');
    try {
      return splitTop(String(arg)).some((rel) => (el.parentElement ?? el).querySelectorAll(`[data-baum-scope] ${rel.trim()}`).length > 0);
    } finally { el.removeAttribute('data-baum-scope'); }
  }
  if (name === 'empty') return el.children.length === 0 && el.textContent === '';
  return false;
};
const telefon = { env: { ...PHONE, containers: { 'module-surface': 390 } }, state: baum };
const breit = { env: { ...DESKTOP, containers: { 'module-surface': 1280 } }, state: baum };

/** setTimeout der Buehne, das lange Fristen (ab 500 ms) merkt statt sie laufen zu lassen. */
function fristen() {
  const lang = /** @type {{ fn: () => void, ms: number }[]} */ ([]);
  const echt = globalThis.setTimeout;
  return {
    lang,
    setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms, /** @type {unknown[]} */ ...rest) => (ms >= 500 ? (lang.push({ fn, ms }), lang.length) : echt(fn, ms, ...rest)),
    laufen: /** @param {number} [ms] */ (ms) => { for (const f of lang.filter((x) => ms == null || x.ms === ms)) f.fn(); },
  };
}

/**
 * Die Stellung eines Elements im Dokument (Index in Dokumentreihenfolge).
 * @param {FakeEl} root
 * @param {FakeEl} el
 */
const stelle = (root, el) => [...root.descendants()].indexOf(el);

test('R14 P3/P6 + R18: Telefon-Uebersicht - Heute steht vor der Bereichsliste, mit den benannten Karten, einer Ueberschrift darueber', async () => {
  await withHealth({ route: '/health', width: 390, computed: spalten(390), answers: UEBERSICHT }, ({ container }) => {
    const region = /** @type {FakeEl} */ (container.querySelector('.health-priority-region'));
    const liste = /** @type {FakeEl} */ (container.querySelector('nav.health-areas'));
    assert.ok(stelle(container, region) < stelle(container, liste), 'der Streifen steht vor der Bereichsliste');
    const slot = /** @type {FakeEl} */ (region.querySelector('[data-health-priority]'));
    const karten = slot.children.map((c) => klassenVon(c).find((k) => k.startsWith('health-overview__card--')));
    assert.ok(karten.includes('health-overview__card--due') && karten.includes('health-overview__card--prn'), `Heute faellig und Bei Bedarf ziehen hoch (${karten})`);
    assert.equal(container.querySelectorAll('.health-overview__card--quick').length, 0, 'keine zweite Erfassen-Karte');
    assert.equal(region.hasAttribute('data-health-priority-pending'), false, 'gefuellt wartet nichts mehr');
    assert.notEqual(healthCss.value(region, 'display', telefon), 'none', 'gefuellt steht die Region');
    assert.equal(healthCss.value(/** @type {FakeEl} */ (region.querySelector('[data-health-priority-skeleton]')), 'display', telefon), 'none', 'und kein Skelett');
    // Ueberschriften: die Karte im Streifen folgt auf eine Ebene darueber.
    const kopf = [...container.descendants()].filter((el) => /^h[1-6]$/i.test(el.tag ?? el.tagName ?? ''));
    const ebene = (/** @type {FakeEl} */ el) => Number(String(el.tag ?? el.tagName).slice(1));
    const vorher = kopf.filter((h) => stelle(container, h) < stelle(container, slot)).at(-1);
    const karte = slot.querySelector('.health-overview__card-title');
    assert.ok(vorher && karte, 'Reichweite: Ueberschriften vor und im Streifen');
    assert.ok(ebene(karte) <= ebene(vorher) + 1, `h${ebene(karte)} folgt auf h${ebene(vorher)} - kein Sprung`);
    assert.ok(container.querySelector('.health-toolbar__person[data-health-person-slot]'), 'der Platz der Personenwahl im Kopf');
  });
});

test('R14 P3: am Desktop und in einem Bereich faellt die leere Heute-Region weg', async () => {
  await withHealth({ route: '/health', width: 1280, computed: spalten(1280), answers: UEBERSICHT }, ({ container }) => {
    const region = /** @type {FakeEl} */ (container.querySelector('.health-priority-region'));
    assert.equal(/** @type {FakeEl} */ (region.querySelector('[data-health-priority]')).children.length, 0, 'Reichweite: am Desktop zieht nichts hoch');
    assert.equal(region.hasAttribute('data-health-priority-pending'), false, 'und nichts wird erwartet');
    assert.equal(healthCss.value(region, 'display', breit), 'none');
  });
  await withHealth({ route: '/health/vitals', width: 390, computed: spalten(390), answers: UEBERSICHT }, ({ container }) => {
    const region = /** @type {FakeEl} */ (container.querySelector('.health-priority-region'));
    assert.ok(/** @type {FakeEl} */ (container.querySelector('.health-page')).hasAttribute('data-health-pushed'), 'Reichweite: schmal ist der Bereich eine Ebene tiefer');
    // Selbst mit Inhalt: in einem Bereich gibt es den Streifen nicht.
    /** @type {FakeEl} */ (region.querySelector('[data-health-priority]')).insertAdjacentHTML('beforeend', '<section class="health-overview__card"></section>');
    assert.equal(healthCss.value(region, 'display', telefon), 'none');
  });
});

test('R18 + R22 D4: auf dem Telefon steht die Heute-Region vom ersten Bild an mit Skelett, die Liste darunter wartet an ihrem Platz', async (t) => {
  const uhr = fristen();
  await withHealth({ route: '/health', width: 390, computed: spalten(390), answers: HAENGEND, globals: { setTimeout: uhr.setTimeout } }, ({ container }) => {
    const region = /** @type {FakeEl} */ (container.querySelector('.health-priority-region'));
    const streifen = /** @type {FakeEl} */ (region.querySelector('.health-priority'));
    const skelett = /** @type {FakeEl} */ (region.querySelector('[data-health-priority-skeleton]'));
    const liste = /** @type {FakeEl} */ (container.querySelector('nav.health-areas'));
    assert.ok(region.hasAttribute('data-health-priority-pending'), 'die Marke steht schon im ersten Markup');
    assert.notEqual(healthCss.value(region, 'display', telefon), 'none', 'wartend faellt die Region nicht weg');
    assert.equal(healthCss.value(skelett, 'display', telefon), 'flex', 'das Skelett steht, solange das Ziel leer ist');
    assert.ok(skelett.querySelector('.health-priority-skeleton__card--due'), 'in der Form dessen, was kommt');
    for (const prop of ['gap', 'padding-inline-start', 'padding-inline-end']) {
      const soll = healthCss.value(streifen, prop, telefon);
      assert.ok(soll, `Reichweite: der Streifen setzt ${prop}`);
      assert.equal(healthCss.value(skelett, prop, telefon), soll, `das Skelett traegt ${prop} des Streifens`);
    }
    assert.equal(healthCss.value(liste, 'visibility', telefon), 'hidden', 'die Liste wartet unsichtbar');
    const anzeige = healthCss.value(liste, 'display', telefon);
    // Die Frist laeuft ab: die Marke faellt von selbst, die Liste erscheint an derselben Stelle.
    assert.ok(uhr.lang.some((f) => f.ms === PRIORITY_WAIT_MS), 'eine Frist steht');
    uhr.laufen(PRIORITY_WAIT_MS);
    assert.equal(region.hasAttribute('data-health-priority-pending'), false, 'ein haengender Abruf verbirgt die Navigation nicht');
    // Die Status der Liste haengen ebenso; ihre eigene Frist (R24 S13) laeuft mit.
    uhr.laufen();
    assert.notEqual(healthCss.value(liste, 'visibility', telefon), 'hidden');
    assert.equal(healthCss.value(liste, 'display', telefon), anzeige, 'kein display-Sprung, nur sichtbar');
    assert.equal(healthCss.value(skelett, 'display', telefon), 'none', 'ohne Marke kein Skelett');
  });
  // Das ERSTE Markup zaehlt: was danach abgeraeumt wird, stand schon ein Bild lang.
  const erstesMarkup = /** @type {string[]} */ ([]);
  const original = FakeElement.prototype.insertAdjacentHTML;
  t.mock.method(FakeElement.prototype, 'insertAdjacentHTML', /** @type {(this: FakeEl, pos: string, html: string) => void} */ function (pos, html) {
    if (String(html).includes('health-priority-region')) erstesMarkup.push(String(html));
    return original.call(this, pos, html);
  });
  for (const [route, breite] of /** @type {[string, number][]} */ ([['/health', 1280], ['/health/vitals', 390]])) {
    erstesMarkup.length = 0;
    await withHealth({ route, width: breite, computed: spalten(breite), answers: HAENGEND }, ({ container }) => {
      assert.ok(erstesMarkup.length > 0, 'Reichweite: das Seitenmarkup ist gesehen');
      assert.doesNotMatch(erstesMarkup[0], /data-health-priority-pending/, `${route} @${breite}: schon das erste Bild erwartet keinen Streifen`);
      assert.equal(/** @type {FakeEl} */ (container.querySelector('.health-priority-region')).hasAttribute('data-health-priority-pending'), false, `${route} @${breite}: hier wird kein Streifen erwartet`);
    });
  }
  // Wer auf dem Telefon in einen Bereich geht, bevor Heute ankommt, wartet auf nichts mehr.
  const { update } = await import('../public/pages/health/index.ts');
  healthState._activeArea = null;
  await withHealth({ route: '/health', width: 390, computed: spalten(390), answers: HAENGEND }, async ({ container, stage }) => {
    const region = /** @type {FakeEl} */ (container.querySelector('.health-priority-region'));
    assert.ok(region.hasAttribute('data-health-priority-pending'), 'Reichweite: die Uebersicht wartet');
    Object.assign(stage.window.location, { pathname: '/health/vitals', search: '' });
    await update({ path: '/health/vitals' });
    await zug();
    assert.equal(region.hasAttribute('data-health-priority-pending'), false, 'im Bereich steht kein wartender Streifen');
  });
});

test('R18: nach einem Ladefehler der Uebersicht bleibt kein Skelett stehen', async (t) => {
  t.mock.method(console, 'error', () => {});
  const fehler = Object.fromEntries(Object.keys(HAENGEND).map((p) => [p, () => { throw Object.assign(new Error('kaputt'), { status: 500 }); }]));
  await withHealth({ route: '/health', width: 390, computed: spalten(390), answers: fehler }, ({ container }) => {
    assert.ok(container.querySelector('[data-health-panel="/health"] .health-error, [data-health-panel="/health"] [role="alert"], [data-health-panel="/health"] .empty-state'), 'Reichweite: die Uebersicht zeigt ihren Fehler');
    assert.equal(/** @type {FakeEl} */ (container.querySelector('.health-priority-region')).hasAttribute('data-health-priority-pending'), false);
  });
});

test('R24 S13: die Bereichsliste erscheint mit ihren Status, nicht davor - und nie dauerhaft verborgen', async () => {
  const wartet = (/** @type {FakeEl} */ container) => /** @type {FakeEl} */ (container.querySelector('nav.health-areas')).hasAttribute('data-health-status-pending');
  // Alles kommt: die Liste erscheint.
  await withHealth({ route: '/health', width: 1280, computed: spalten(1280), answers: UEBERSICHT }, ({ container }) => {
    assert.equal(wartet(container), false);
  });
  // Ein Status haengt: die Liste wartet - bis die Frist sie zeigt.
  const labs = fristen();
  await withHealth({ route: '/health', width: 1280, computed: spalten(1280), answers: { ...UEBERSICHT, '/health/labs': HAENGT }, globals: { setTimeout: labs.setTimeout } }, ({ container }) => {
    const liste = /** @type {FakeEl} */ (container.querySelector('nav.health-areas'));
    assert.equal(wartet(container), true, 'die Namen ruecken nicht nach, wenn der Status spaeter kommt');
    assert.equal(healthCss.value(liste, 'visibility', breit), 'hidden', 'verborgen, aber an ihrem Platz');
    labs.laufen();
    assert.equal(wartet(container), false, 'die Frist zeigt die Liste');
  });
  // Die eigenen Abrufe enden, die Uebersicht haengt: ihr Ende loescht die Frist nicht.
  const ueb = fristen();
  await withHealth({ route: '/health', width: 1280, computed: spalten(1280), answers: { '/health/vitals': HAENGT, '/health/medications': HAENGT, '/health/cycle/periods': HAENGT }, globals: { setTimeout: ueb.setTimeout } }, ({ container }) => {
    assert.equal(wartet(container), true, 'ohne die drei Status der Uebersicht erscheint sie nicht');
    ueb.laufen();
    assert.equal(wartet(container), false, 'die Frist gilt, bis die Liste wirklich erscheint');
  });
});

test('R24 S13: steht eine andere Person in der Gesundheit, erscheint die Liste sofort, ohne Status', async () => {
  const { writeHealthPerson } = await import('../public/utils/health-person.js');
  const gemerkt = /** @type {[string, string][]} */ ([]);
  const vorher = globalThis.sessionStorage;
  globalThis.sessionStorage = /** @type {Storage} */ (/** @type {unknown} */ ({ setItem: (/** @type {string} */ k, /** @type {string} */ v) => gemerkt.push([k, v]), removeItem() {}, getItem: () => null }));
  try { writeHealthPerson(1, 2); } finally { globalThis.sessionStorage = vorher; }
  const uhr = fristen();
  await withHealth({ route: '/health', width: 1280, computed: spalten(1280), session: gemerkt, globals: { setTimeout: uhr.setTimeout },
    answers: { ...HAENGEND, '/family/members': { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Bo' }] } } }, ({ container }) => {
    assert.equal(/** @type {FakeEl} */ (container.querySelector('nav.health-areas')).hasAttribute('data-health-status-pending'), false, 'nicht erst nach der Frist');
    assert.ok(container.querySelectorAll('[data-health-area-status]').every((el) => el.textContent === ''), 'die Zeilen sagen nichts ueber die falsche Person');
  });
});

test('R18: eine Bereichszeile reserviert ihre Statuszeile - Name mittig, Status einzeilig in Metagroesse', async () => {
  await withHealth({ route: '/health/vitals', width: 1280, computed: spalten(1280) }, ({ container }) => {
    const main = /** @type {FakeEl} */ (container.querySelector('.health-area-row__main'));
    const name = main.querySelector('.health-area-row__name');
    const status = container.querySelector('.health-area-row__status');
    assert.ok(main && name && status, 'Reichweite: die Zeile traegt Name und Status');
    const hoehe = healthCss.value(main, 'min-block-size', breit);
    // Ueber eine Zeile hinaus (1lh) reserviert sie mindestens eine Statuszeile.
    const reserve = px(String(hoehe).replace(/\b1lh\b/, '0px'));
    assert.ok(reserve >= px(token('--type-caption')), `die Statuszeile ist reserviert (${hoehe})`);
    assert.equal(healthCss.value(main, 'justify-content', breit), 'center', 'ein Name ohne Status steht mittig');
    assert.equal(healthCss.value(name, 'flex-grow', breit), '0', 'der Name fuellt die Hoehe nicht selbst');
    assert.equal(healthCss.value(status, 'white-space', breit), 'nowrap');
    // Die Groesse kommt aus der Metazeilen-Rolle (typography.css), nicht aus dem Modulblatt.
    assert.equal(healthCss.value(status, 'font-size', breit), null, 'health.css setzt keine eigene Groesse');
    assert.equal(px(sheet('typography.css').value(status, 'font-size', breit)), px(token('--type-caption')));
  });
});

test('R24 G5 P2-2: der Detailkopf steht ohne eigene Karte auf der Hoehe der Liste, die Uebersicht traegt keinen', async () => {
  const { readFileSync: lies } = await import('node:fs');
  const blatt = (/** @type {string} */ f) => lies(new URL(`../public/styles/${f}`, import.meta.url), 'utf8');
  // Der Kopf steht unter layout.css UND health.css, in dieser Reihenfolge.
  const beide = stylesheet('../public/styles/layout.css', `${blatt('layout.css')}\n${blatt('health.css')}`);
  const resetCss = sheet('reset.css');
  const { update } = await import('../public/pages/health/index.ts');
  await withHealth({ route: '/health/vitals', width: 1280, computed: spalten(1280) }, async ({ container, stage }) => {
    const kopf = container.querySelector('.health-split > .split-view__detail .split-view__detail-head');
    assert.ok(kopf, 'Reichweite: der Detailkopf steht in der Detailspalte');
    assert.equal(kopf.hidden, false);
    assert.equal(beide.value(kopf, 'background-color', breit), 'transparent', 'keine eigene Flaeche');
    assert.equal(beide.value(kopf, 'position', breit), 'static', 'klebt nicht');
    assert.ok([null, 'none'].includes(beide.value(kopf, 'box-shadow', breit)), 'kein Kartenschatten');
    assert.ok([null, '0'].includes(beide.value(kopf, 'border-radius', breit)), 'keine Kartenecken');
    for (const seite of ['top', 'right', 'bottom', 'left']) assert.equal(px(beide.value(kopf, `padding-${seite}`, breit) ?? '0'), 0, `padding-${seite}`);
    assert.equal(px(beide.value(kopf, 'margin-block-start', breit)), px(token('--space-4')), 'auf der Hoehe der Liste');
    Object.assign(stage.window.location, { pathname: '/health', search: '' });
    await update({ path: '/health' });
    await zug();
    assert.equal(kopf.hidden, true, 'die Uebersicht traegt keinen Detailkopf');
    assert.equal(resetCss.value(kopf, 'display', breit), 'none', '[hidden] schlaegt das display der Kopfregel');
  });
});

test('R24 S14: breit haelt der Kopf dem FAB seinen Platz - das Werkzeug beginnt ihn, der Knopf steht am Ende', async () => {
  await withHealth({ route: '/health', width: 1280, computed: spalten(1280) }, ({ container }) => {
    const slot = /** @type {FakeEl} */ (container.querySelector('.health-toolbar > .page-toolbar__actions'));
    const werkzeug = /** @type {FakeEl} */ (slot.querySelector('.health-toolbar__tools'));
    assert.equal(healthCss.value(slot, 'justify-content', breit), 'flex-start');
    assert.equal(healthCss.value(slot, 'min-inline-size', breit), 'auto', 'ohne Messung kein erfundener Platz');
    /** @type {FakeEl} */ (slot.closest('.health-toolbar')).setAttribute('style', '--health-fab-slot: 160px');
    assert.equal(healthCss.value(slot, 'min-inline-size', breit), '160px', 'gemessen haelt er den Platz');
    assert.equal(healthCss.value(werkzeug, 'margin-inline-end', breit), 'auto', 'das Werkzeug schiebt den Knopf an die Kante');
    const schmal = { env: { ...at(DESKTOP, { width: 900 }), containers: { 'module-surface': 900 } }, state: baum };
    assert.notEqual(healthCss.value(werkzeug, 'margin-inline-end', schmal), 'auto', 'darunter dockt kein Knopf');
  });
});

test('R14 P8: die Verlaufslisten stehen auf einem Traeger - Flaeche und Kartenradius', async () => {
  const faelle = /** @type {[string, Record<string, unknown>, string][]} */ ([
    ['/health/cycle', zyklus(), '.cycle-history__list'],
    ['/health/activity', { '/health/activities': { data: [{ id: 21, user_id: 1, type: 'run', performed_at: `${heuteKey()}T08:00`, duration_min: 45 }] } }, '.health-activity-list'],
  ]);
  for (const [route, answers, sel] of faelle) {
    await withHealth({ route, width: 1280, computed: spalten(1280), answers }, ({ container }) => {
      const liste = container.querySelector(sel);
      assert.ok(liste, `Reichweite: ${sel} ist gezeichnet`);
      assert.equal(healthCss.value(liste, 'background-color', breit), token('--color-surface'), `${sel}: die Flaeche`);
      assert.equal(px(healthCss.value(liste, 'border-radius', breit) ?? '0'), px(token('--radius-lg')), `${sel}: der Kartenradius`);
    });
  }
});

test('Beifang: jede Ecke der Uebersicht steht auf der Radius-Skala, der Hinweis im Lesemass', async () => {
  const skala = new Set([...rootTokens()].filter(([name]) => /^--radius-(?!glass)/.test(name)).map(([name]) => px(token(name))));
  for (const [breite, env] of /** @type {[number, import('./css-cascade.js').CssQuery][]} */ ([[1280, breit], [390, telefon]])) {
    await withHealth({ route: '/health', width: breite, computed: spalten(breite), answers: UEBERSICHT }, ({ container }) => {
      let ecken = 0;
      for (const el of /** @type {FakeEl} */ (container.querySelector('[data-health-panel="/health"]')).descendants()) {
        const wert = healthCss.value(el, 'border-radius', env);
        if (wert == null || px(wert) === 0) continue;
        ecken += 1;
        assert.ok(skala.has(px(wert)), `${klassenVon(el).join('.')}: ${wert} steht nicht auf der Skala`);
      }
      assert.ok(ecken > 0, `Reichweite @${breite}: die Uebersicht hat runde Karten`);
      const hinweis = container.querySelector('.health-disclaimer');
      assert.ok(hinweis, 'Reichweite: der Hinweis steht');
      const mass = healthCss.value(hinweis, 'max-inline-size', env);
      const ch = Number(/^(\d+(?:\.\d+)?)ch$/.exec(String(mass))?.[1]);
      assert.ok(ch >= 45 && ch <= 75, `Lesemass ${mass} ausserhalb 45-75ch`);
    });
  }
});

test('Kanon: die Dialogknoepfe stehen im Fuss, und das Absenden findet seinen Knopf auch, wenn der Fuss ans Panel gehoben ist', async (t) => {
  const fehler = /** @type {unknown[]} */ ([]);
  const fang = (/** @type {unknown} */ err) => { fehler.push(err); };
  process.on('unhandledRejection', fang);
  t.mock.method(console, 'error', (/** @type {unknown[]} */ ...args) => { if (args.some((a) => a instanceof TypeError)) fehler.push(args.find((a) => a instanceof TypeError)); });
  // Mit Schreibrecht und Bearbeiten-Faellen: dort steht auch Loeschen.
  const bearbeiten = {
    'period-edit': () => health.openPeriodModal(/** @type {Parameters<typeof health.openPeriodModal>[0]} */ ({ id: 50, user_id: 1, start_date: addLocalDays(heuteKey(), -10), end_date: addLocalDays(heuteKey(), -6) })),
    'day-log-edit': () => health.openDayLogModal(addLocalDays(heuteKey(), -10)),
  };
  try {
    await withHealth({ route: '/health/meds', width: 1280, answers: { ...DIALOG_ANTWORTEN, ...zyklus({ blutung: true }) },
      writes: { post: async () => ({ data: { id: 1 } }), put: async () => ({ data: {} }), patch: async () => ({ data: {} }) } }, async ({ opened }) => {
      for (const [name, oeffne] of Object.entries({ ...DIALOGE, ...bearbeiten })) {
        oeffne();
        await zug();
        const opts = /** @type {ModalOpts} */ (opened.at(-1));
        const panel = parseHtml(`<div>${typeof opts.content === 'function' ? opts.content() : opts.content}</div>`).children[0];
        assert.equal(panel.querySelectorAll('.modal-actions').length, 0, `${name}: keine Knopfzeile im Koerper`);
        const fuss = panel.querySelector('.modal-panel__footer');
        const formular = panel.querySelector('form');
        if (formular) {
          assert.ok(fuss, `${name}: das Formular hat einen Fuss`);
          assert.ok(fuss.querySelector('[type="submit"]'), `${name}: der Absende-Knopf steht im Fuss`);
        }
        for (const knopf of panel.querySelectorAll('[data-action="cancel"], [data-action$="-cancel"]')) {
          assert.ok(klassenVon(knopf).includes('btn--secondary') && !klassenVon(knopf).includes('btn--ghost'), `${name}: Abbrechen ist sekundaer, nie ghost`);
        }
        for (const knopf of panel.querySelectorAll('[class*="btn--danger"]')) {
          assert.ok(klassenVon(knopf).includes('btn--danger-outline') && !klassenVon(knopf).includes('btn--ghost'), `${name}: Loeschen ist danger-outline`);
        }
        if (!formular || !fuss) continue;
        // Wie mountFooter(): der Fuss steht danach neben dem Formular, nicht darin.
        panel.appendChild(fuss);
        opts.onSave?.(panel);
        formular.dispatchEvent({ type: 'submit', bubbles: true, preventDefault() {} });
        await zug();
        assert.deepEqual(fehler.map(String), [], `${name}: das Absenden wirft nicht`);
      }
      assert.ok(opened.length >= Object.keys(DIALOGE).length + 2, 'Reichweite: jeder Dialog ist offen gewesen');
    });
  } finally {
    process.off('unhandledRejection', fang);
  }
});

// --------------------------------------------------------
// Paket C: die Bereiche, gezeichnet (vorher Quelltext-Ausschnitte)
// --------------------------------------------------------

/**
 * Das Panel eines Bereichs auf der gezeichneten Seite.
 * @param {FakeEl} container
 * @param {string} route
 */
const panelVon = (container, route) => /** @type {FakeEl} */ (container.querySelector(`[data-health-panel="${route}"]`));
/**
 * Der Titel des zuletzt geoeffneten Dialogs.
 * @param {unknown[]} opened
 */
const zuletzt = (opened) => /** @type {ModalOpts | undefined} */ (opened.at(-1))?.title;

const LEERE_BEREICHE = [
  ['/health/vitals', 'vitals-add-first'],
  ['/health/meds', 'meds-add-first'],
  ['/health/labs', 'labs-add-first'],
  ['/health/activity', 'activity-add'],
  ['/health/prevention', 'prevention-add-first'],
  ['/health/nutrition', 'nutrition-add-first'],
];

test('R22 D12: ein Leerzustand je Ebene - der leere Bereich mit Aktion, die leere Karte als ruhige Zeile', async () => {
  // BEREICH: Glyphe, Titel, Satz, Aktion - eine Bauform fuer alle leeren Bereiche.
  for (const [route, aktion] of LEERE_BEREICHE) {
    healthState._activeArea = null;
    await withHealth({ route, width: 1280 }, async ({ container, opened }) => {
      const panel = panelVon(container, route);
      const leer = panel.querySelectorAll('.health-area-empty');
      assert.equal(leer.length, 1, `${route}: genau ein Leerzustand`);
      assert.ok(leer[0].querySelector('.empty-state__title')?.textContent.trim(), `${route}: mit Titel`);
      assert.ok(leer[0].querySelector('.empty-state__description')?.textContent.trim(), `${route}: mit Satz`);
      const knopf = leer[0].querySelector(`[data-action="${aktion}"]`);
      assert.ok(knopf, `${route}: mit der Anlege-Aktion`);
      assert.ok(klassenVon(knopf).includes('btn--secondary') && !klassenVon(knopf).includes('btn--primary'), `${route}: neben dem FAB ruhig, kein zweiter violetter Knopf (D5)`);
      // Kein zweiter Leerzustand darunter: kein "Waehle einen Befund", kein "Heute ist nichts faellig".
      assert.equal(panel.querySelectorAll('.card-empty-row, .empty-state--compact').length, 0, `${route}: nur der eine Leerzustand`);
      // Die Aktion legt an wie der FAB.
      healthState._fab.click();
      await zug();
      const perFab = zuletzt(opened);
      const vorher = opened.length;
      knopf.click();
      await zug();
      assert.ok(perFab, `Reichweite: ${route} hat einen FAB mit Dialog`);
      assert.equal(opened.length, vorher + 1, `${route}: die Aktion oeffnet einen Dialog`);
      assert.equal(zuletzt(opened), perFab, `${route}: den Dialog des FAB`);
    });
    await withHealth({ route, width: 1280, access: 'read' }, ({ container }) => {
      const leer = panelVon(container, route).querySelectorAll('.health-area-empty');
      assert.equal(leer.length, 1, `${route} nur lesend: der Leerzustand steht`);
      assert.equal(leer[0].querySelectorAll('button').length, 0, `${route} nur lesend: ohne Anlege-Aktion`);
    });
  }
  // KARTE: die ruhige Zeile, nie ein nackter grauer Satz.
  healthState._activeArea = null;
  await withHealth({ route: '/health', width: 1280 }, ({ container }) => {
    const panel = panelVon(container, '/health');
    for (const karte of [/** @type {FakeEl} */ (panel.querySelector('.health-overview__card--due')), ...panel.querySelectorAll('.health-overview__card:not([class*="--"])')]) {
      if (!karte.querySelector('.health-overview__card-title')?.textContent.includes('reminders') && !karte.classList.contains('health-overview__card--due')) continue;
      assert.equal(karte.querySelectorAll('.card-empty-row').length, 1, `${karte.getAttribute('class')}: die ruhige Zeile`);
      assert.equal(karte.querySelectorAll('.empty-state, .reminders-empty').length, 0, `${karte.getAttribute('class')}: kein nackter Satz`);
    }
  });
  // Medikamente, nichts faellig: die Karte "Heute faellig" sagt es als ruhige Zeile.
  const ohneFaelliges = { '/health/medications': () => ({ data: [{ id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [], logs: [] }] }) };
  await withHealth({ route: '/health/meds', width: 1280, answers: ohneFaelliges }, ({ container }) => {
    const panel = panelVon(container, '/health/meds');
    assert.equal(panel.querySelectorAll('.health-area-empty').length, 0, 'mit Medikament kein Bereichs-Leerzustand');
    assert.equal(panel.querySelectorAll('.card-empty-row').length, 1, 'nichts faellig: die ruhige Zeile');
    assert.equal(panel.querySelectorAll('.empty-state--compact').length, 0);
  });
  // Leere Woche: die Zeile mit Erfassen (eine alte Einheit, damit der Bereich nicht leer ist).
  const alteEinheit = { '/health/activities': { data: [{ id: 31, user_id: 1, type: 'run', performed_at: `${addLocalDays(heuteKey(), -60)}T08:00`, duration_min: 30 }] } };
  await withHealth({ route: '/health/activity', width: 1280, answers: alteEinheit }, async ({ container, opened }) => {
    const zeile = panelVon(container, '/health/activity').querySelectorAll('.card-empty-row');
    assert.equal(zeile.length, 1, 'leere Woche: eine ruhige Zeile');
    /** @type {FakeEl} */ (zeile[0].querySelector('.card-empty-row__action')).click();
    await zug();
    healthState._fab.click();
    await zug();
    assert.equal(opened.length, 2, 'Reichweite: beide Wege oeffnen');
    assert.equal(/** @type {ModalOpts} */ (opened[0]).title, /** @type {ModalOpts} */ (opened[1]).title, 'die Zeile erfasst wie der FAB');
  });
  await withHealth({ route: '/health/activity', width: 1280, answers: alteEinheit, access: 'read' }, ({ container }) => {
    assert.equal(panelVon(container, '/health/activity').querySelectorAll('.card-empty-row__action').length, 0, 'nur lesend: die Zeile ohne Erfassen');
  });
  // EIN VERB JE AKTION: der Zyklus-FAB protokolliert den Tag, die Heute-Karte fuehrt ihn nicht ein zweites Mal.
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus() }, async ({ container, opened }) => {
    const panel = panelVon(container, '/health/cycle');
    assert.equal(panel.querySelectorAll('[data-action="cycle-log-today"]').length, 0, 'kein zweiter Tag-Knopf');
    assert.equal(panel.querySelectorAll('.btn--primary').length, 0, 'kein zweiter Primaerknopf neben dem FAB');
    assert.equal(healthState._fab.hidden, false);
    healthState._fab.click();
    await zug();
    const perFab = zuletzt(opened);
    health.openDayLogModal(heuteKey());
    await zug();
    assert.equal(perFab, zuletzt(opened), 'der FAB protokolliert den heutigen Tag');
  });
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus(), access: 'read' }, () => {
    assert.equal(healthState._fab.hidden, true, 'ohne Recht am Zyklus kein FAB');
  });
});

/** Die Fastenseite, wie die Gesundheit sie zeichnet: ein beendetes Fasten im Verlauf - oder keins. */
const FASTEN = { id: 11, revision: 1, start_at: '2026-06-10T18:00:00Z', end_at: '2026-06-11T10:00:00Z', start_tzid: 'Europe/Berlin', goal_minutes: 960, rating: 4 };
const LAUFEND = { id: 12, revision: 1, start_at: '2026-06-11T18:00:00Z', start_tzid: 'Europe/Berlin', goal_minutes: 960 };
/** @param {{ active?: typeof LAUFEND | null, history?: (typeof FASTEN)[], canWrite?: boolean }} [stand] */
const fastenSeite = ({ active = null, history = [FASTEN], canWrite = true } = {}) => ({
  route: '/health/fasting', width: 1280, capabilities: { health_use_fasting: 'allow' },
  answers: {
    '/family/members': { data: [{ id: 1, display_name: 'Ada' }] },
    '/health/fasting/state': { data: { active, history, canWrite, settings: {} } },
    '/health/fasting/stats': { data: { allTime: { count: history.length }, year: {}, last30Days: {}, weekly: [] } },
  },
  writes: { post: async () => ({ data: { active: { ...LAUFEND } } }), put: async () => ({ data: {} }), patch: async () => ({ data: {} }) },
});
const menuePunkte = (/** @type {FakeEl} */ panel) => panel.querySelectorAll('.popover-menu__item[data-action]').map((b) => b.getAttribute('data-action'));

test('R23 D14 + R24 E9: Fasten - der FAB startet, der Ring traegt keinen Startknopf, Nachtragen steht an EINER Stelle', async () => {
  // Leer: der Nachtrag ist die Aktion des Leerzustands, nicht ein Menuepunkt.
  await withHealth(fastenSeite({ history: [] }), async ({ container }) => {
    await zug();
    const panel = panelVon(container, '/health/fasting');
    const nachtrag = panel.querySelectorAll('[data-fasting-backfill]');
    assert.equal(nachtrag.length, 1, 'leer: EIN Weg zum Nachtragen');
    assert.ok(nachtrag[0].closest('.empty-state'), 'leer: im Leerzustand');
    assert.ok(klassenVon(nachtrag[0]).includes('btn--secondary') && !klassenVon(nachtrag[0]).includes('btn--ghost'), 'ruhig, kein Geisterknopf');
    assert.deepEqual(menuePunkte(panel), ['fasting-settings'], 'leer: im "..." nur die Einstellungen');
  });
  // Mit Verlauf: Nachtragen und Einstellungen im "..." des Rings, nicht als Knoepfe.
  await withHealth(fastenSeite(), async ({ container, writesAsked, opened }) => {
    await zug();
    const panel = panelVon(container, '/health/fasting');
    assert.deepEqual(menuePunkte(panel), ['fasting-backfill', 'fasting-settings'], 'mit Verlauf: Nachtragen und Einstellungen im "..."');
    assert.equal(panel.querySelectorAll('[data-fasting-backfill]:not(.popover-menu__item)').length, 0, 'kein Nachtrag-Knopf am Verlauf');
    assert.equal(panel.querySelectorAll('[data-fasting-action]').length, 0, 'ohne laufendes Fasten kein Startknopf im Ring');
    const fab = healthState._fab;
    assert.equal(fab.hidden, false, 'der FAB startet');
    assert.equal(fab.getAttribute('aria-label'), 'health.fasting.start', 'und heisst "Fasten starten"');
    const vorher = opened.length;
    fab.click();
    await zug();
    assert.equal(opened.length, vorher, 'der FAB traegt keinen Nachtrag');
    assert.ok(writesAsked().some((w) => /^POST \/health\/fasting/.test(w)), `der FAB startet ein Fasten (${writesAsked().join(', ')})`);
  });
  // Laufend: kein Start mehr ueber den FAB, im Ring nur "Beenden".
  await withHealth(fastenSeite({ active: LAUFEND }), async ({ container }) => {
    await zug();
    assert.equal(healthState._fab.hidden, true, 'ein laufendes Fasten startet nicht noch einmal');
    const ring = panelVon(container, '/health/fasting').querySelectorAll('[data-fasting-action]');
    assert.deepEqual(ring.map((b) => b.textContent.trim()), ['health.fasting.finish'], 'im Ring nur Beenden');
  });
  await withHealth(fastenSeite({ canWrite: false }), async () => {
    await zug();
    assert.equal(healthState._fab.hidden, true, 'ohne Recht kein Start');
  });
});

test('R24 G5 P2-5: das Fastenziel steht vor dem Start, dieselbe Leiste wie im Blatt, sie speichert sofort', async () => {
  const { fastingPreferencesHtml } = await import('../public/components/fasting-controls.js');
  const presets = (/** @type {FakeEl} */ root) => root.querySelectorAll('[data-fasting-preset]').map((b) => b.getAttribute('data-fasting-preset'));
  await withHealth(fastenSeite(), async ({ container, writesAsked }) => {
    await zug();
    const ziel = panelVon(container, '/health/fasting').querySelectorAll('[data-fasting-goal-host]');
    assert.equal(ziel.length, 1, 'ohne laufendes Fasten traegt die Karte die Ziel-Leiste');
    assert.ok(ziel[0].closest('.fasting-hero'), 'in der Bereit-Karte');
    const blatt = parseHtml(`<div>${fastingPreferencesHtml({})}</div>`).children[0];
    assert.ok(presets(blatt).length >= 3, 'Reichweite: das Blatt traegt eine Leiste');
    assert.deepEqual(presets(ziel[0]), presets(blatt), 'dieselbe Leiste wie im Blatt');
    /** @type {FakeEl} */ (ziel[0].querySelector('[data-fasting-preset="16"]')).click();
    await zug();
    assert.ok(writesAsked().some((w) => /\/health\/fasting\/settings/.test(w)), `die Wahl speichert sofort (${writesAsked().join(', ')})`);
  });
  for (const [fall, stand] of /** @type {[string, Parameters<typeof fastenSeite>[0]][]} */ ([['laufend', { active: LAUFEND }], ['nur lesend', { canWrite: false }]])) {
    await withHealth(fastenSeite(stand), async ({ container }) => {
      await zug();
      assert.equal(panelVon(container, '/health/fasting').querySelectorAll('[data-fasting-goal-host]').length, 0, `${fall}: keine Ziel-Leiste`);
    });
  }
});

test('R24 E10: auch die Bedarfsdosis nimmt man am Ring, mit dem Namen des Medikaments', async () => {
  healthState._activeArea = null;
  await withHealth({ route: '/health', width: 1280, answers: UEBERSICHT }, ({ container }) => {
    const zeile = container.querySelector('.health-overview__card--prn .health-prn');
    assert.ok(zeile, 'Reichweite: die Bedarfszeile ist gezeichnet');
    const ring = zeile.querySelectorAll('button.health-dose__check.check-ring[data-prn-take]');
    assert.equal(ring.length, 1, 'derselbe Ring wie bei der geplanten Dosis');
    assert.equal(ring[0].getAttribute('aria-label'), 'health.meds.takeNamed{"name":"Novalgin"}', 'der Name nennt das Medikament');
    assert.equal(zeile.querySelectorAll('.btn--primary, .btn--ghost, .health-prn__take').length, 0, 'kein Kapselknopf mehr');
    assert.ok(stelle(zeile, ring[0]) < stelle(zeile, /** @type {FakeEl} */ (zeile.querySelector('.health-dose__name'))), 'der Ring steht vor dem Namen');
    // Bei 1920 brach "Ibuprofen · 400 / mg" neben "Noch nicht geno...": bis 32rem steht der Name allein.
    const name = /** @type {FakeEl} */ (zeile.querySelector('.health-dose__name'));
    const schmal = { env: { ...DESKTOP, containers: { 'list-rows': 400 } } };
    const breiter = { env: { ...DESKTOP, containers: { 'list-rows': 700 } } };
    assert.equal(healthCss.value(name, 'flex', schmal), '1 0 100%', 'schmal steht der Name allein');
    assert.notEqual(healthCss.value(name, 'flex', breiter), '1 0 100%', 'breiter nicht');
  });
  assert.equal(read('public/locales/de.json').includes('"takeFor"'), false, 'der zweite Wortlaut ist weg');
});

test('R24 G5 P2-7: Telefon-Uebersicht - Bei Bedarf neben Heute faellig, die Vitalkarte nennt, was sie zeigt', async () => {
  for (const [breite, titel] of /** @type {[number, string][]} */ ([[390, 'health.overview.vitals.recentTitle'], [1280, 'health.overview.vitals.title']])) {
    healthState._activeArea = null;
    await withHealth({ route: '/health', width: breite, computed: spalten(breite), answers: UEBERSICHT }, ({ container }) => {
      const karte = (/** @type {string} */ teil) => container.querySelector(`.health-overview__card--${teil}`);
      const vital = /** @type {FakeEl} */ (karte('vitals'));
      assert.equal(/** @type {FakeEl} */ (vital.querySelector('.health-overview__card-title')).textContent.trim(), titel, `${breite}: der Titel nennt, was die Karte zeigt`);
      // E9: kein zweiter Erfassen-Weg in der leeren Karte - der FAB traegt den Messwert.
      const koerper = /** @type {FakeEl} */ (vital.querySelector('.health-overview__card-body'));
      assert.equal(koerper.querySelectorAll('.card-empty-row').length, 1, 'Reichweite: die Karte ist leer');
      assert.equal(koerper.querySelectorAll('button').length, 0, `${breite}: die leere Karte ohne Aktion`);
      if (breite !== 390) return;
      const [due, prn, liste] = [karte('due'), karte('prn'), container.querySelector('nav.health-areas')];
      assert.ok(due && prn && liste, 'Reichweite: Heute faellig, Bei Bedarf, die Liste');
      assert.ok(stelle(container, due) < stelle(container, prn), 'Heute faellig, dann Bei Bedarf');
      assert.ok(stelle(container, prn) < stelle(container, liste), 'Bei Bedarf vor der Bereichsliste');
      assert.ok(stelle(container, liste) < stelle(container, vital), 'dann die Werte');
      assert.equal(prn.closest('.health-overview__more'), null, 'Bei Bedarf steht nicht in der Falte');
      assert.doesNotMatch(/** @type {FakeEl} */ (container.querySelector('.health-vitals__more-names')).textContent, /health\.meds\.prn\.title/, 'die Zeile nennt Bei Bedarf nicht');
    });
  }
});

test('R24 G5 P2-4/P3-6: Pflichtfeld zuerst, Seltenes gefaltet und benannt, ein Leerzustand', async () => {
  const abschnitte = /** @type {({ hint?: string } | undefined)[]} */ ([]);
  const vorher = /** @type {TestGlobals} */ (globalThis).__advancedSection;
  /** @type {TestGlobals} */ (globalThis).__advancedSection = (inner, options) => { abschnitte.push(options); return `<details class="form-advanced">${inner}</details>`; };
  try {
    // Vorsorge: der Name traegt den Stern und ist Pflicht, solange keine Art gewaehlt ist.
    const arten = { '/health/prevention/types': { data: [{ id: 3, name: 'Zahnarzt', interval_months: 6 }] } };
    await withHealth({ route: '/health/prevention', width: 1280, answers: arten }, async ({ opened }) => {
      abschnitte.length = 0;
      health.openPreventionModal(null);
      await zug();
      const { panel } = formular(opened);
      assert.ok(panel.querySelector('label[for="prevention-name"] .required-marker'), 'der Name traegt den Stern');
      const art = /** @type {FakeEl} */ (panel.querySelector('#prevention-type'));
      const name = /** @type {FakeEl & { required: boolean }} */ (panel.querySelector('#prevention-name'));
      assert.equal(name.required, true, 'ohne Art ist der Name Pflicht');
      art.value = '3';
      art.dispatchEvent({ type: 'change', bubbles: true });
      assert.equal(name.required, false, 'mit Art nicht mehr');
      art.value = '';
      art.dispatchEvent({ type: 'change', bubbles: true });
      assert.equal(name.required, true, 'und wieder, wenn die Art geht');
      assert.ok(abschnitte.at(-1)?.hint, 'Weitere Angaben nennt, was dahinter liegt');
    });
    await withHealth({ route: '/health/meds', width: 1280, answers: DIALOG_ANTWORTEN }, async ({ opened }) => {
      let panel;
      // Medikament: auch es nennt, was dahinter liegt.
      abschnitte.length = 0;
      health.openMedModal(null);
      await zug();
      assert.ok(abschnitte.some((o) => String(o?.hint ?? '').includes('health.meds.field.stockQty')), 'das Medikament nennt den Bestand');
      // Naehrwerte: sichtbar nur die Energie, die Makros hinter Weitere Angaben.
      health.openNutritionModal(null);
      await zug();
      ({ panel } = formular(opened));
      const zahlen = panel.querySelectorAll('input[type="number"]');
      const offen = zahlen.filter((i) => !i.closest('details'));
      assert.equal(offen.length, 1, `sichtbar nur ein Zahlfeld (${offen.map((i) => i.id).join(', ')})`);
      assert.match(offen[0].id, /energy|kcal/i, 'die Energie');
      assert.ok(zahlen.length > 3, 'die Makros stehen gefaltet dahinter');
      // Erstfokus: Anlegen das erste Pflichtfeld, Bearbeiten am Finger der Titel.
      const faelle = {
        vitals: [() => health.openVitalModal({}), () => health.openVitalModal({ row: /** @type {NonNullable<Parameters<typeof health.openVitalModal>[0]>['row']} */ ({ id: 3, user_id: 1, type: 'weight', value_num: 70, unit: 'kg', measured_at: `${heuteKey()}T07:00` }) })],
        meds: [() => health.openMedModal(null), () => health.openMedModal(/** @type {Parameters<typeof health.openMedModal>[0]} */ (/** @type {unknown} */ ({ id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [] })))],
        labs: [() => health.openLabModal(null), () => health.openLabModal(/** @type {Parameters<typeof health.openLabModal>[0]} */ (/** @type {unknown} */ ({ id: 7, user_id: 1, report_date: heuteKey(), results: [] })))],
        prevention: [() => health.openPreventionModal(null), () => health.openPreventionModal(/** @type {Parameters<typeof health.openPreventionModal>[0]} */ (/** @type {unknown} */ ({ id: 4, user_id: 1, name: 'Zahnarzt', performed_on: heuteKey() })))],
        nutrition: [() => health.openNutritionModal(null), () => health.openNutritionModal(/** @type {Parameters<typeof health.openNutritionModal>[0]} */ ({ id: 6, user_id: 1, consumed_at: `${heuteKey()}T12:00`, energy_kcal: 500 }))],
      };
      for (const [bereich, [neu, bearbeiten]] of Object.entries(faelle)) {
        neu();
        await zug();
        assert.equal(/** @type {ModalOpts} */ (opened.at(-1)).initialFocus, 'first-field', `${bereich}: Anlegen fokussiert das erste Pflichtfeld`);
        bearbeiten();
        await zug();
        assert.equal(/** @type {ModalOpts} */ (opened.at(-1)).initialFocus, 'edit', `${bereich}: Bearbeiten am Finger der Titel`);
      }
    });
  } finally {
    if (vorher === undefined) delete /** @type {TestGlobals} */ (globalThis).__advancedSection; else /** @type {TestGlobals} */ (globalThis).__advancedSection = vorher;
  }
  // Naehrwerte ohne Eintrag und ohne Ziel: nur der Leerzustand des Bereichs.
  for (const [fall, ziel, abschnitt] of [['ohne Ziel', null, 0], ['mit Ziel', { energy_kcal: 2000 }, 1]]) {
    await withHealth({ route: '/health/nutrition', width: 1280, answers: { '/health/nutrition/summary': { data: { totals: {}, target: ziel } } } }, ({ container }) => {
      const panel = panelVon(container, '/health/nutrition');
      assert.equal(panel.querySelectorAll('.health-area-empty').length, 1, `${fall}: der Leerzustand des Bereichs`);
      assert.equal(panel.querySelectorAll('.health-nutrition-progress, .health-nutrition-today__none').length, abschnitt, `${fall}: der Ziel-Abschnitt ${abschnitt ? 'steht' : 'faellt weg'}`);
    });
  }
});

/** Vitalwerte der letzten Tage: Gewicht und Blutdruck mit Puls. */
const VITALWERTE = () => [
  { id: 21, user_id: 1, type: 'weight', value_num: 65.2, unit: 'kg', measured_at: `${addLocalDays(heuteKey(), -3)}T07:00` },
  { id: 22, user_id: 1, type: 'weight', value_num: 66, unit: 'kg', measured_at: `${addLocalDays(heuteKey(), -1)}T07:00` },
  { id: 23, user_id: 1, type: 'bp', value_num: 124, value_num2: 82, value_num3: 66, unit: 'mmHg', measured_at: `${addLocalDays(heuteKey(), -2)}T07:00` },
  { id: 24, user_id: 1, type: 'bp', value_num: 120, value_num2: 80, value_num3: 64, unit: 'mmHg', measured_at: `${addLocalDays(heuteKey(), -1)}T07:00` },
];

test('R24 G5 P2-6/P3-2/P3-3: eine Zeitraum-Zeile, eine Kachel, Diagramm mit fester Hoehe, kein Loch', async () => {
  const { CHART } = await import('../public/utils/chart.js');
  const { CHANNEL_COLORS } = await import('../public/pages/health/charts.ts');
  health.setViewStateForTest('vitals', { range: 'month', anchor: heuteKey(), selectedType: 'bp', sheetType: null, moreExpanded: false });
  await withHealth({ route: '/health/vitals', width: 1280, answers: { '/health/vitals': { data: VITALWERTE() } } }, ({ container, doc }) => {
    const panel = panelVon(container, '/health/vitals');
    const zeile = panel.querySelectorAll('.health-vitals__toolbar.health-period-row');
    assert.equal(zeile.length, 1, 'eine Zeitraum-Zeile');
    assert.ok(zeile[0].children[0].matches('.segmented.health-vitals__ranges'), 'das Kanon-Segment fuehrt die Zeile');
    assert.equal(zeile[0].querySelectorAll('[data-step]').length, 2, 'der Stepper in derselben Zeile');
    assert.equal(panel.querySelectorAll('[data-step]').length, 2, 'kein zweiter Stepper im Diagrammkopf');
    const aktiv = zeile[0].querySelector('.segmented__item.is-active, [aria-checked="true"], [aria-pressed="true"]');
    assert.ok(aktiv, 'Reichweite: ein Zeitraum ist gewaehlt');
    assert.equal(healthCss.value(aktiv, 'background-color', { env: DESKTOP }), null, 'keine eigene Segment-Pille der Gesundheit');
    // Geometrie: ab der Grundbreite bleibt die Hoehe in Pixeln (CHART.H), die Breite in Einheiten.
    const hoehe = () => {
      // Hin und zurueck: derselbe Zeitraum zeichnet nicht neu.
      for (const range of ['week', 'month']) /** @type {FakeEl} */ (panel.querySelector(`.health-vitals__toolbar [data-range="${range}"]`)).click();
      const wirt = /** @type {FakeEl} */ (panel.querySelector('#health-vitals-detail'));
      const svg = wirt.querySelector('svg.health-chart');
      assert.ok(svg, 'Reichweite: das Diagramm ist gezeichnet');
      const [, , w, h] = /** @type {string} */ (svg.getAttribute('viewBox')).split(' ').map(Number);
      return { w, h, gemerkt: Number(wirt.getAttribute('data-chart-h')) };
    };
    for (const [breite, soll] of [[500, CHART.H], [842, Math.round((CHART.W * CHART.H) / 810)]]) {
      doc.rectOf = (el) => (el.id === 'health-vitals-detail' ? { left: 0, top: 0, width: breite, height: 300 } : null);
      const { w, h, gemerkt } = hoehe();
      assert.equal(w, CHART.W, `${breite}: die Breite in Einheiten bleibt - an ihr haengt der Schriftmassstab`);
      assert.equal(h, soll, `${breite}: die Hoehe in Einheiten`);
      assert.equal(gemerkt, soll, `${breite}: der Wirt merkt die gezeichnete Hoehe`);
    }
    assert.equal(Math.round((810 * Math.round((CHART.W * CHART.H) / 810)) / CHART.W), CHART.H, '810px breit, CHART.H hoch');
    // Der Puls auf eigener Achse traegt den Modulton, nicht Amber.
    // Die Tinte je Achse: Linien, Punkte und Spannen tragen die Farbe ihres Kanals.
    const striche = (/** @type {FakeEl} */ svg) => [...new Set([...svg.descendants()].flatMap((e) => [e.getAttribute('stroke'), e.getAttribute('fill')]).filter((c) => c && CHANNEL_COLORS.includes(c)))];
    const wirt = /** @type {FakeEl} */ (panel.querySelector('#health-vitals-detail'));
    const primaer = wirt.querySelector('svg.health-chart:not(.health-chart--secondary)');
    const puls = wirt.querySelector('svg.health-chart--secondary');
    assert.ok(primaer && puls, 'Reichweite: Blutdruck und Puls je mit eigener Achse');
    assert.deepEqual(striche(primaer), [CHANNEL_COLORS[0]], 'der Blutdruck als Spanne im Modulton');
    assert.deepEqual(striche(puls), [CHANNEL_COLORS[0]], 'der Puls allein im Modulton');
    // Kein Loch: fuenf Kacheln in vier Spalten - die letzte nimmt die Zeile.
    const raster = parseHtml(`<div class="health-vitals__cards metric-rows">${'<button class="metric-card"></button>'.repeat(5)}</div>`).children[0];
    // Die Stellung unter Geschwistern beantwortet die Attrappe nicht - hier wie im Browser gezaehlt.
    /** @type {(el: FakeEl, name: string, arg?: string) => boolean} */
    const reihe = (el, name, arg) => {
      const kinder = el.parentElement?.children ?? [el];
      const nr = kinder.indexOf(el) + 1;
      if (name === 'last-child') return nr === kinder.length;
      if (name === 'nth-child') {
        const m = /^(\d*)n\+(\d+)$/.exec(String(arg).replace(/\s/g, ''));
        return m ? nr >= Number(m[2]) && (nr - Number(m[2])) % Number(m[1] || 1) === 0 : nr === Number(arg);
      }
      return baum(el, name, arg);
    };
    const spalte = (/** @type {FakeEl} */ el, /** @type {number} */ breite) => healthCss.value(el, 'grid-column', { env: { ...DESKTOP, containers: { 'metric-grid': breite } }, state: reihe });
    assert.equal(spalte(raster.children[4], 700), 'span 4', 'vier Spalten, eine Kachel allein: sie nimmt die Zeile');
    assert.equal(spalte(raster.children[3], 700), null, 'die anderen bleiben in ihrer Spur');
    assert.equal(spalte(raster.children[4], 900), null, 'fuenf Spalten: die Zeile ist voll');
  });
  // Eine Kachel: auch die Uebersicht traegt die Trendlinie.
  healthState._activeArea = null;
  await withHealth({ route: '/health', width: 1280, answers: { '/health/vitals': { data: VITALWERTE() } } }, ({ container }) => {
    const kacheln = container.querySelectorAll('.health-overview__card--vitals .metric-card');
    assert.ok(kacheln.length > 0, 'Reichweite: die Uebersicht zeigt Werte');
    for (const k of kacheln) assert.equal(k.querySelectorAll('.metric-card__spark').length, 1, `${k.getAttribute('data-vital-nav')}: mit Trendlinie`);
  });
  // Die Aktivitaet traegt dieselbe Zeile; vier Kennzahlen fuellen sie.
  const einheit = { id: 31, user_id: 1, type: 'run', performed_at: `${heuteKey()}T08:00`, duration_min: 30 };
  await withHealth({ route: '/health/activity', width: 1280, answers: { '/health/activities': { data: [einheit] } } }, ({ container }) => {
    const panel = panelVon(container, '/health/activity');
    const zeile = panel.querySelectorAll('.health-activity__toolbar.health-period-row');
    assert.equal(zeile.length, 1, 'die Aktivitaet traegt dieselbe Zeile');
    assert.equal(zeile[0].querySelectorAll('.health-activity__stepper [data-step]').length, 2, 'mit dem einen Stepper');
    const kennzahlen = panel.querySelector('.health-activity__summary');
    assert.ok(kennzahlen, 'Reichweite: die Kennzahlen stehen');
    assert.match(healthCss.value(kennzahlen, 'grid-template-columns', { env: DESKTOP }) ?? '', /^repeat\(auto-fit,/, 'vier Kennzahlen fuellen die Zeile');
  });
});

test('R24 G5 P3-4/P3-5: ein Wert fuer die naechste Periode, der Analyt waehlt seinen Verlauf', async () => {
  const { cycleStatsMarkup } = await import('../public/pages/health/views/cycle-bubble.ts');
  const { predictCycle } = await import('../public/shared/health-cycle.js');
  const perioden = ['2026-01-01', '2026-01-25', '2026-02-26', '2026-03-26'].map((s, i) => ({ id: i + 1, start_date: s, end_date: addLocalDays(s, 4) }));
  const naechste = (/** @type {unknown} */ vorhersage) => parseHtml(`<div>${cycleStatsMarkup(/** @type {Parameters<typeof cycleStatsMarkup>[0]} */ (vorhersage))}</div>`).children[0]
    .querySelectorAll('.cycle-stat__head').filter((k) => k.textContent.includes('health.cycle.status.nextPeriod'));
  const peri = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (predictCycle(perioden, { perimenopause_mode: 1 }, '2026-04-01')));
  assert.ok(peri.nextStartRange, 'Reichweite: die Perimenopause liefert eine Spanne');
  const kachel = naechste(peri);
  assert.equal(kachel.length, 1, 'die Kachel steht fuer die Spanne');
  assert.equal(/** @type {FakeEl} */ (kachel[0].querySelector('[data-lucide]')).getAttribute('data-lucide'), 'calendar-heart');
  assert.equal(naechste(predictCycle(perioden, {}, '2026-04-01')).length, 0, 'ohne Spanne sagt es der Ring allein');
  // Labor: die Bewertung am Wert, der Analyt ist Zeilenkopf und Knopf.
  const befund = { id: 7, user_id: 1, report_date: heuteKey(), lab_name: 'Praxis', results: [
    { id: 1, analyte: 'Ferritin', value_num: 24, unit: 'ng/ml', flag: 'normal', ref_low: 15, ref_high: 150 },
    { id: 2, analyte: 'Vitamin D', value_num: 22, unit: 'ng/ml', flag: 'low', ref_low: 30, ref_high: 100 },
  ] };
  const frueher = { id: 6, user_id: 1, report_date: addLocalDays(heuteKey(), -60), results: [{ id: 3, analyte: 'Ferritin', value_num: 30, unit: 'ng/ml', flag: 'normal' }] };
  for (const [access, bearbeiten] of /** @type {[('write' | 'read'), number][]} */ ([['write', 1], ['read', 0]])) {
    await withHealth({ route: '/health/labs', width: 1280, access, answers: { '/health/labs': { data: [befund, frueher] } } }, ({ container }) => {
      const panel = panelVon(container, '/health/labs');
      const tabelle = panel.querySelector('.health-lab-table');
      assert.ok(tabelle, 'Reichweite: der Befund ist gezeichnet');
      assert.equal(tabelle.querySelectorAll('thead th').length, 3, 'keine Spalte Bewertung mehr');
      const vitD = /** @type {FakeEl} */ (tabelle.querySelectorAll('tbody tr').find((tr) => tr.textContent.includes('Vitamin D')));
      assert.ok(vitD.querySelector('td.health-lab-table__value .health-lab-flag--low'), 'die Bewertung steht am Wert');
      const kopf = vitD.querySelector('th[scope="row"].health-lab-table__analyte');
      assert.ok(kopf?.querySelector('button[data-lab-trend]'), 'der Analyt ist Zeilenkopf und Knopf');
      assert.ok(panel.querySelector('.health-lab-rows__analyte button[data-lab-trend]'), 'auch in den Zeilen am Telefon');
      const edit = panel.querySelectorAll('[data-action="lab-edit"]');
      assert.equal(edit.length, bearbeiten, `${access}: Bearbeiten als Abschnittsaktion`);
      if (edit.length) assert.ok(klassenVon(edit[0]).includes('btn--secondary') && klassenVon(edit[0]).includes('btn--sm'), 'kein Geisterknopf');
      assert.equal(panel.querySelectorAll('select').length, 0, 'kein natives Auswahlfeld mehr');
      // Der Tipp auf den Analyten waehlt seinen Verlauf (vorgewaehlt ist der auffaellige).
      const gewaehlt = () => [...new Set(panelVon(container, '/health/labs').querySelectorAll('button[data-lab-trend][aria-pressed="true"]').map((b) => b.getAttribute('data-lab-trend')))];
      const vorher = gewaehlt();
      assert.equal(vorher.length, 1, 'Reichweite: ein Verlauf ist vorgewaehlt');
      const anderer = vorher[0] === 'Ferritin' ? 'Vitamin D' : 'Ferritin';
      /** @type {FakeEl} */ (/** @type {FakeEl} */ (tabelle.querySelectorAll('tbody tr').find((tr) => tr.textContent.includes(anderer))).querySelector('th button[data-lab-trend]')).click();
      assert.deepEqual(gewaehlt(), [anderer], 'der Analyt waehlt seinen Verlauf');
      // Auch im neu gezeichneten Befund (wireLabsDetail): zurueck zum ersten.
      /** @type {FakeEl} */ (/** @type {FakeEl} */ (panelVon(container, '/health/labs').querySelectorAll('.health-lab-table tbody tr').find((tr) => tr.textContent.includes(/** @type {string} */ (vorher[0])))).querySelector('th button[data-lab-trend]')).click();
      assert.deepEqual(gewaehlt(), vorher, 'auch nach dem Neuaufbau waehlt der Tipp');
    });
  }
});
