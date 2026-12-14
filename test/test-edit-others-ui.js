/**
 * Test: Oberflaeche zu den R23-Rechten (D4, D5, D15)
 * Zweck: Die Server-Regeln haelt test-edit-others-permissions.js. Hier steht,
 *        was die Oberflaeche daraus macht - keine toten Knoepfe:
 *        - die Client-Helfer in public/permissions.js folgen den Capabilities
 *          (Standard offen, `none` sperrt Fremdes, Eigenes bleibt);
 *        - Kalender, Notizen und Inventar fragen je EINTRAG (nicht nur je
 *          Modul) vor Bearbeiten, Loeschen, Anpinnen;
 *        - das Rollenprofil "Kind" nennt, was neue Kinderkonten zusaetzlich
 *          bekommen;
 *        - die Gesundheit fuehrt EINE Personenwahl je Sitzung
 *          (utils/health-person.js), jeder Bereich liest sie.
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-edit-others-ui.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageSource } from './page-files.js';
import { withHealth, settle } from './health-harness.js';

const perms = await import('../public/permissions.js');
const { childStartSummary } = await import('../public/settings/pages/admin-permissions.js');
const hp = await import('../public/utils/health-person.js');
const { update: updateHealth } = await import('../public/pages/health/index.ts');

const src = (/** @type {string} */ rel) => readFileSync(new URL(`../public/${rel}`, import.meta.url), 'utf8');

test('Client-Helfer: Fremdes aendern folgt der Capability, Eigenes bleibt offen', () => {
  perms.setPermissions({ admin: false, modules: {}, widgets: {}, capabilities: {} });
  assert.equal(perms.canEditOthers('calendar'), true, 'ohne Zeile gilt der Standard allow');
  assert.equal(perms.canChangeRecord('notes', false), true);
  assert.equal(perms.canSeeInventoryPrices(), true);
  assert.equal(perms.canReorderTasks(), true);

  perms.setPermissions({
    admin: false,
    modules: { calendar: 'write', notes: 'write', inventory: 'write', tasks: 'write' },
    widgets: {},
    capabilities: {
      calendar_edit_others: 'none', notes_edit_others: 'none', inventory_edit_others: 'none',
      inventory_view_prices: 'none', tasks_reorder_family: 'none',
    },
  });
  for (const m of ['calendar', 'notes', 'inventory']) {
    assert.equal(perms.canChangeRecord(m, false), false, `${m}: fremd gesperrt`);
    assert.equal(perms.canChangeRecord(m, true), true, `${m}: eigen offen`);
  }
  assert.equal(perms.canSeeInventoryPrices(), false);
  assert.equal(perms.canReorderTasks(), false);

  perms.setPermissions({ admin: false, modules: { notes: 'read' }, widgets: {}, capabilities: {} });
  assert.equal(perms.canChangeRecord('notes', true), false, 'Nur-lesen sperrt auch Eigenes');
  perms.setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: { notes_edit_others: 'none' } });
  assert.equal(perms.canChangeRecord('notes', false), true, 'Admins umgehen die Rechte');
  perms.clearPermissions();
});

test('Seiten fragen je Eintrag: Kalender, Notizen, Inventar', () => {
  const calendar = pageSource('calendar');
  assert.match(calendar, /function mayChangeEvent\(ev: CalendarEvent \| null \| undefined\): boolean[\s\S]{0,120}canChangeRecord\('calendar', ownsEvent\(ev\)\)/);
  assert.match(calendar, /const locked = !mayChangeEvent\(ev\);/);
  assert.match(calendar, /edit: locked \? undefined :/);
  assert.match(calendar, /async function requestDeleteEvent\(event: DeletableEvent \| null\) \{[\s\S]{0,400}if \(!mayChangeEvent\(event\)\) return;/);

  const notes = pageSource('notes');
  assert.match(notes, /function mayChange\(note: Note \| null \| undefined\)[\s\S]{0,120}canChangeRecord\('notes'/);
  assert.match(notes, /function pinMarkup\(note: Note\) \{\s*if \(mayChange\(note\)\)/);
  assert.match(notes, /\$\{!mayChange\(note\) \? nothing : foreign\(rowMenuHtml\(/);
  assert.match(notes, /if \(readOnly\(\) \|\| \(mode === 'edit' && note && !mayChange\(note\)\)\)/);

  const inventory = pageSource('inventory');
  assert.match(inventory, /const ro = !mayChangeItem\(item\);/);
  assert.match(inventory, /async function removeItem\(item: InventoryItem\) \{\s*if \(!mayChangeItem\(item\)\) return;/);
  assert.match(inventory, /canSeeInventoryPrices\(\) \? html`<span class="inventory-row__value">/);
});

test('Aufgaben: die Griffe der Handordnung folgen tasks_reorder_family', async () => {
  const g = /** @type {any} */ (globalThis);
  g.HTMLElement = g.HTMLElement ?? class {};
  g.customElements = g.customElements ?? { define() {}, get() {} };
  g.localStorage = g.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
  const { __test: tasks } = await import('../public/pages/tasks/index.ts');
  const before = { viewMode: tasks.state.viewMode, bulkSelectMode: tasks.state.bulkSelectMode };
  tasks.state.viewMode = 'list';
  tasks.state.bulkSelectMode = false;
  try {
    perms.setPermissions({ admin: false, modules: { tasks: 'write' }, widgets: {}, capabilities: {} });
    assert.equal(tasks.canReorderTasks('category'), true, 'ohne Zeile gilt der Standard allow');
    perms.setPermissions({ admin: false, modules: { tasks: 'write' }, widgets: {}, capabilities: { tasks_reorder_family: 'none' } });
    assert.equal(tasks.canReorderTasks('category'), false, 'ohne Recht keine Griffe, auch mit Schreibrecht');
    perms.setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: { tasks_reorder_family: 'none' } });
    assert.equal(tasks.canReorderTasks('category'), true, 'Admins umgehen die Rechte');
  } finally {
    Object.assign(tasks.state, before);
    perms.clearPermissions();
  }
});

test('Rollenprofil Kind: die Zeile nennt die Startrechte, nach Stufe gebuendelt', () => {
  const catalog = {
    modules: [{ key: 'budget' }, { key: 'waste' }, { key: 'housekeeping' }],
    capabilities: [{ key: 'calendar_edit_others', labelKey: 'settings.permCapabilityCalendarEditOthers' }],
    childStart: { modules: { budget: 'none', housekeeping: 'read', waste: 'read' }, capabilities: { calendar_edit_others: 'none' } },
  };
  const text = childStartSummary(catalog);
  // Der Stub von t() gibt Schluessel und Parameter zurueck.
  assert.equal(text, 'settings.permChildRoleHint{"list":"settings.permAccessNone: budget; '
    + 'settings.permAccessRead: housekeeping, waste; settings.permCapabilityBlocked: settings.permCapabilityCalendarEditOthers"}');
  assert.equal(childStartSummary({ modules: [], capabilities: [] }), '', 'ohne childStart keine Zeile');
  const page = src('settings/pages/admin-permissions.js');
  assert.match(page, /state\.mode === 'role' && state\.subjectId === 'child' && childStartSummary\(\)/);
});

test('Gesundheit: eine Personenwahl je Sitzung, geprueft gegen die Liste', () => {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    assert.equal(hp.readHealthPerson(2), null);
    hp.writeHealthPerson(2, 3);
    assert.equal(hp.readHealthPerson(2), 3);
    assert.equal(hp.readHealthPerson(5), null, 'je Konto ein eigener Schluessel');
    assert.equal(hp.healthPersonIsOther(2), true);
    const members = [{ id: 2 }, { id: 3 }];
    assert.equal(hp.pickHealthPerson({ members, meId: 2, stored: 3 }), 3);
    assert.equal(hp.pickHealthPerson({ members, meId: 2, stored: 9 }), 2, 'nicht in der Liste: zurueck zu mir');
    hp.writeHealthPerson(2, 2);
    assert.equal(hp.readHealthPerson(2), null, 'die eigene Person ist der Normalfall, kein Eintrag');
    assert.equal(hp.healthPersonIsOther(2), false);
  } finally {
    delete globalThis.sessionStorage;
  }
  assert.equal(hp.readHealthPerson(2), null, 'ohne Speicher gilt die eigene Person');

});

// Die laufende Seite (die echte render() im Fake-DOM, test/health-harness.js):
// EINE Person fuer das ganze Modul. Jeder Bereich liest sie beim Oeffnen,
// der Wechsel in einem Bereich schreibt sie, und was nicht in der Liste
// steht, faellt auf mich zurueck.
const MITGLIEDER = { data: [{ id: 1, display_name: 'Ada' }, { id: 3, display_name: 'Emma' }] };
const FASTEN = { data: { history: [], settings: {}, canWrite: true } };
const seite = (/** @type {string} */ route, /** @type {Record<string, unknown>} */ more = {}) => ({
  route, capabilities: { health_use_fasting: 'allow' },
  answers: { '/family/members': MITGLIEDER, '/health/fasting/state': FASTEN, ...more },
});
const BEREICHE = [
  ['vitals', '/health/vitals', '/health/vitals?user_id='],
  ['meds', '/health/meds', '/health/medications?user_id='],
  ['labs', '/health/labs', '/health/labs?user_id='],
  ['activity', '/health/activity', '/health/activities?user_id='],
  ['prevention', '/health/prevention', '/health/prevention/records?user_id='],
  ['nutrition', '/health/nutrition', '/health/nutrition/entries?user_id='],
  ['overview', '/health', '/health/medications?user_id='],
  ['cycle', '/health/cycle', '/health/cycle/periods?user_id='],
  ['fasting', '/health/fasting', '/health/fasting/state?user_id='],
];
/** @param {string} path */
async function geheZu(path) {
  for (const loc of [globalThis.location, globalThis.window.location]) loc.pathname = path;
  await updateHealth({ path });
  await settle(40);
}
/**
 * Fuer wen die Anfragen eines Bereichs laden, in Reihenfolge: die id aus
 * `user_id=`, oder 1 (ich), wenn der Bereich fuer mich ohne den Parameter fragt
 * (das Fasten).
 * @param {string[]} asked
 * @param {string} prefix
 * @returns {number[]}
 */
const geladenFuer = (asked, prefix) => {
  const base = prefix.replace(/\?user_id=$/, '');
  return asked.flatMap((a) => {
    if (a === base) return [1];
    if (!a.startsWith(prefix)) return [];
    return [Number(/^\d+/.exec(a.slice(prefix.length))?.[0])];
  });
};
const fragtNach = (/** @type {string[]} */ asked, /** @type {string} */ prefix, /** @type {number} */ id) => geladenFuer(asked, prefix).includes(id);

test('Gesundheit: jeder Bereich liest die Person der Sitzung beim Oeffnen', async () => {
  for (const [name, route, laden] of BEREICHE) {
    await withHealth(seite(route), async ({ asked }) => {
      assert.ok(fragtNach(asked, laden, 1), `${name}: zuerst die eigene Person (${asked.filter((a) => a.includes('user_id')).join(' ')})`);
      // Anderswo umgeschaltet (auch im Fasten): beim naechsten Oeffnen neu laden.
      await geheZu(route === '/health' ? '/health/vitals' : '/health');
      hp.writeHealthPerson(1, 3);
      asked.length = 0;
      await geheZu(route);
      assert.ok(fragtNach(asked, laden, 3), `${name}: liest die Person der Sitzung beim Oeffnen (${asked.filter((a) => a.includes('user_id')).join(' ') || 'nichts geladen'})`);
    });
  }
});

test('Gesundheit: der Wechsel schreibt die Person der Sitzung, gepruefte Wahl gegen die Liste', async () => {
  for (const [name, route, laden] of BEREICHE) {
    await withHealth(seite(route), async ({ container, stage, asked }) => {
      const option = container.querySelector('[data-person-id="3"]');
      assert.ok(option, `${name}: Reichweite, die Personenwahl steht`);
      option.click();
      await settle(40);
      assert.equal(hp.readHealthPerson(1), 3, `${name}: der Wechsel schreibt die Person der Sitzung`);
      assert.ok(fragtNach(asked, laden, 3), `${name}: und laedt sie`);
      assert.ok(stage.sessionStore.map.size > 0);
    });
  }
  // Gespeichert ist jemand, der nicht (mehr) in der Liste steht: zurueck zu mir.
  // Und jemand, der drinsteht, gilt vom ersten Laden an.
  for (const [name, route, laden] of BEREICHE) {
    await withHealth({ ...seite(route), session: [['yuvomi-health-person:1', '9']] }, ({ asked }) => {
      // Das Fasten fragt erst und faellt dann zurueck; jeder andere Bereich
      // waehlt vorher gegen die Liste.
      const fuer = geladenFuer(asked, laden);
      assert.equal(fuer.at(-1), 1, `${name}: 9 steht nicht in der Liste, geladen wird fuer mich (${fuer.join(',')})`);
      if (name !== 'fasting') assert.deepEqual(fuer.filter((id) => id === 9), [], `${name}: gewaehlt wird gegen die Liste, bevor geladen wird`);
    });
    await withHealth({ ...seite(route), session: [['yuvomi-health-person:1', '3']] }, ({ asked }) => {
      assert.deepEqual([...new Set(geladenFuer(asked, laden))], [3], `${name}: die Person der Sitzung vom ersten Laden an`);
    });
  }
});

test('Gesundheit: steht eine andere Person in der Gesundheit, sagt kein Bereichsstatus etwas ueber mich', async () => {
  const DATEN = { '/health/vitals': { data: [{ id: 41, user_id: 1, type: 'weight', value_num: 72.4, unit: 'kg', measured_at: '2026-06-15T08:00' }] } };
  const status = (/** @type {import('./fake-dom.js').FakeElement} */ container) => container.querySelectorAll('[data-health-area-status]').map((el) => el.textContent).filter(Boolean);
  await withHealth(seite('/health', DATEN), ({ container }) => {
    assert.ok(status(container).length > 0, 'Vorbedingung: mit der eigenen Person sagen die Bereiche etwas');
  });
  // Die Statuszeilen laden die eigenen Daten ohne `user_id`: so eine Anfrage
  // bei einer anderen Person hiesse, die Zeile wuerde ueber mich gefuellt.
  const EIGENE = ['/health/vitals', '/health/medications', '/health/labs', '/health/activities', '/health/prevention/due'];
  const eigeneStatus = (/** @type {string[]} */ asked) => asked.filter((a) => EIGENE.includes(a));
  await withHealth(seite('/health', DATEN), ({ asked }) => {
    assert.ok(eigeneStatus(asked).length > 0, 'Vorbedingung: mit der eigenen Person laden die Zeilen meine Daten');
  });
  await withHealth({ ...seite('/health', DATEN), session: [['yuvomi-health-person:1', '3']] }, async ({ container, asked }) => {
    assert.equal(hp.readHealthPerson(1), 3, 'Vorbedingung: die andere Person ist gewaehlt');
    assert.deepEqual(status(container), [], 'kein "Gewicht 72,4 kg" ueber die falsche Person');
    assert.deepEqual(eigeneStatus(asked), [], 'die Liste fragt gar nicht erst nach meinen Daten');
    // Wer einen Bereich verlaesst, laesst dessen Zeile nachziehen - auch die bleibt leer.
    await geheZu('/health/vitals');
    await geheZu('/health/meds');
    assert.deepEqual(status(container), [], 'der verlassene Bereich sagt nichts ueber mich');
    assert.deepEqual(eigeneStatus(asked), [], 'auch das Nachziehen fragt nicht nach meinen Daten');
    // Es gibt nichts zu laden: die leeren Zeilen stehen sofort, ohne Laderunde
    // und ohne den Wartetimer der eigenen Person.
    const { healthState } = await import('../public/pages/health/state.ts');
    const { refreshAllAreaStatuses } = await import('../public/pages/health/area-status.ts');
    const liste = /** @type {import('./fake-dom.js').FakeElement} */ (container.querySelector('.health-areas'));
    healthState._statusRevealPending = true;
    liste.setAttribute('data-health-status-pending', '');
    refreshAllAreaStatuses();
    assert.equal(liste.hasAttribute('data-health-status-pending'), false, 'die Liste deckt im selben Zug auf');
    assert.equal(healthState._statusReveal, null, 'keine Laderunde fuer eine andere Person');
  });
});
