/**
 * Modul: Befehlspalette (Re-Critique 2026-09-28, A1 P2-1/P2-2)
 * Zweck: Die Zusagen der Palette hinter ⌘K, die man nur mit Tippen sieht. Die
 *        Palette laeuft als Programm: die echte Shell (`renderAppShell`) zeichnet
 *        in den Baum aus test/fake-dom.js, die Navigation, die Rechte, die
 *        deutsche Sprachdatei und public/api.ts sind echt, nachgestellt sind
 *        `fetch` und der Dialog. Ein Fall tippt und liest, was dasteht, was
 *        angesagt wird, welche Anfrage hinausging und wohin ein Treffer fuehrt.
 *        Daneben die reinen Helfer aus utils/search-sections.ts und
 *        utils/palette-combobox.ts.
 *        Den Weg durch den Browser (Tasten, Fokus, Abmelden) misst
 *        test:router-shell-browser.
 * Ausfuehren: npm run test:search-palette
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  NEW_ACTIONS, RECENT_MAX, SEARCH_SECTIONS, markSegments, paletteCommands, paletteMatches, recentStorageKey,
} from '../public/utils/search-sections.ts';
import { DESKTOP, PHONE, elementOf, parseHtml, sheet } from './css-cascade.js';
import { stage, settle } from './overview-harness/stage.js';
import { useLivePublic } from './live-public-loader.js';
import { readFileSync } from './read-source.js';

const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));

useLivePublic();

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {{ heading: string, rows: { title: string, marks: string[], meta: string, sealed: boolean, el: FakeElement }[] }} Section */

const text = (/** @type {FakeElement | null} */ el) => (el?.textContent ?? '').trim();

/**
 * Die Shell mit offener Palette. Uhren bis 300 ms laufen erst mit `elapse()`: so
 * ist zu sehen, was VOR der Anfrage an den Server dasteht.
 * @param {{ access?: Record<string, string>, disabled?: string[], here?: string, local?: [string, string][],
 *   hits?: Record<string, unknown[]>, status?: number, width?: number, openNow?: boolean }} options
 * @param {(page: any) => unknown} fn
 */
async function withPalette({ access, disabled = [], here = 'dashboard', local = [], hits = {}, status = 200, width = 1280, openNow = true }, fn) {
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const navigated = [];
  /** @type {any[]} */
  const dialogs = [];
  /** @type {(() => void)[]} */
  let waiting = [];
  const s = stage({
    width, local,
    globals: {
      Element: class {}, HTMLElement: class {},
      customElements: { define() {}, get() {} },
      CustomEvent: class { constructor(/** @type {string} */ type) { this.type = type; } },
      Event: class { constructor(/** @type {string} */ type, init = {}) { this.type = type; Object.assign(this, init); } },
      __openModal: (/** @type {any} */ options) => { dialogs.push(options); },
      fetch: async (/** @type {unknown} */ url) => {
        const path = String(url);
        if (path.startsWith('/locales/')) return { ok: true, status: 200, json: async () => de };
        asked.push(decodeURIComponent(path));
        const body = path.includes('/search?') ? hits : {};
        return { ok: status < 300, status, headers: { get: () => null, has: () => false }, json: async () => body };
      },
    },
  });
  const later = globalThis.setTimeout;
  /** @type {any} */ (globalThis).setTimeout = (/** @type {() => void} */ fn2, /** @type {number} */ ms) => {
    if (!(ms > 0 && ms <= 300)) return later(fn2, ms);
    waiting.push(fn2);
    return fn2;
  };
  const dropTimer = globalThis.clearTimeout;
  /** @type {any} */ (globalThis).clearTimeout = (/** @type {any} */ handle) => { if (typeof handle === 'function') waiting = waiting.filter((w) => w !== handle); else dropTimer(handle); };
  try {
    /** @type {any} */ (s.doc).cookie = '';
    const { setLocale, initI18n } = await import('../public/i18n.ts');
    await initI18n();
    await setLocale('de');
    const { registerNavigation } = await import('../public/shell/navigation.ts');
    const { registerRouterPorts } = await import('../public/shell/router/ports.ts');
    const { routerState, shellState } = await import('../public/shell/router/state.ts');
    const { navItems } = await import('../public/shell/router/nav-items.ts');
    const { setPermissions } = await import('../public/permissions.ts');
    const { initSearch } = await import('../public/shell/router/search-palette.ts');
    const { showHelpModal } = await import('../public/shell/router/shortcuts.ts');
    const { renderAppShell } = await import('../public/shell/router/app-shell.ts');
    routerState.currentUser = { id: 1, role: access ? 'member' : 'admin', access_scope: 'household' };
    routerState._renderedModuleName = here;
    routerState._disabledModules = new Set(disabled);
    setPermissions({ admin: !access, modules: access ?? {} });
    registerNavigation(/** @type {any} */ ({ navigate: async (/** @type {string} */ path) => { navigated.push(path); } }));
    registerRouterPorts(/** @type {any} */ ({ navItems, showHelpModal, initSearch, buildMoreSheetBody: () => [] }));
    const app = s.doc.createElement('div');
    s.doc.body.append(app);
    renderAppShell(/** @type {any} */ (app));
    const input = elementOf(app, '#search-input');
    const results = elementOf(app, '#search-results');
    /** @returns {Section[]} */
    const sections = () => results.querySelectorAll('.search-section').map((el) => ({
      heading: text(el.querySelector('.search-section__heading')),
      rows: el.querySelectorAll('.search-result').map((row) => ({
        title: text(row.querySelector('.search-result__title')),
        marks: row.querySelectorAll('mark').map(text),
        meta: text(row.querySelector('.search-result__meta')),
        sealed: row.querySelectorAll('.search-result__seal [data-lucide], .search-result__seal svg').length === 1,
        el: row,
      })),
    }));
    const page = {
      app, doc: s.doc, input, results, sections, asked, navigated, dialogs, navItems, store: s.localStore,
      open: () => { assert.ok(shellState._openSearch, 'die Shell hat die Palette verdrahtet'); shellState._openSearch(); },
      isOpen: () => elementOf(app, '#search-overlay').classList.contains('search-overlay--visible'),
      status: () => text(app.querySelector('#search-status')),
      hint: () => text(results.querySelector('.empty-state')),
      active: () => { const id = input.getAttribute('aria-activedescendant'); return id ? text(results.querySelector(`#${id} .search-result__title`)) : null; },
      press: (/** @type {string} */ key) => input.dispatchEvent({ type: 'keydown', key, bubbles: true }),
      type: (/** @type {string} */ value) => { input.value = value; input.dispatchEvent({ type: 'input', bubbles: true }); },
      elapse: async () => { const due = waiting; waiting = []; due.forEach((run) => run()); await settle(); },
      search: async (/** @type {string} */ value) => { page.type(value); await page.elapse(); },
      row: (/** @type {string} */ heading, /** @type {string} */ title) => {
        const row = sections().find((sec) => sec.heading === heading)?.rows.find((r) => r.title === title);
        assert.ok(row, `"${title}" steht unter "${heading}": ${JSON.stringify(sections().map((sec) => [sec.heading, sec.rows.map((r) => r.title)]))}`);
        return row;
      },
    };
    if (openNow) page.open();
    await fn(page);
  } finally {
    /** @type {any} */ (globalThis).clearTimeout = dropTimer;
    s.restore();
  }
}

/** @param {Section[]} sections */
const headings = (sections) => sections.map((s) => s.heading);
const titles = (/** @type {Section | undefined} */ section) => section?.rows.map((r) => r.title) ?? [];

// ------------------------------------------------------- die laufende Palette

test('ein Datentreffer oeffnet seinen Eintrag, der Termin den Kalender an SEINEM Tag (#1607), der Geburtstag traegt seinen Namen (R24)', async () => {
  const hits = {
    tasks: [{ id: 5, title: 'Emma abholen', archived_at: '2026-01-01', due_date: '2026-10-14' }],
    events: [
      // 22:30 UTC ist in Berlin schon der naechste Tag: der Link folgt der Anzeigezone.
      { id: 7, title: 'Emma Turnen', start_datetime: '2026-10-14T22:30:00Z' },
      { id: 3, title: 'Birthday: Emma', birthday_name: 'Emma', birthday_event_kind: 'birthday', start_datetime: '2026-11-02', all_day: 1 },
    ],
  };
  await withPalette({ hits }, async (page) => {
    const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
    setDisplayTimeZone('Europe/Berlin');
    await page.search('emma');
    assert.match(page.row('Aufgaben', 'Emma abholen').meta, /^Archiviert · /);
    assert.ok(!titles(page.sections().find((/** @type {Section} */ s) => s.heading === 'Kalender')).some((/** @type {string} */ x) => x.includes('Birthday')), 'der sprachneutrale Rohtitel steht nicht da');
    const birthday = page.sections().find((/** @type {Section} */ s) => s.heading === 'Kalender').rows[1];
    assert.match(birthday.title, /Geburtstag.*Emma|Emma.*Geburtstag/);
    page.row('Kalender', 'Emma Turnen').el.click();
    assert.deepEqual(page.navigated, ['/calendar?open=7&date=2026-10-15']);
    assert.equal(page.isOpen(), false, 'die Palette geht zu');
    assert.equal(page.store.getItem(recentStorageKey(1)), null, 'ein Datentreffer wird nicht gemerkt');
  });
});

test('Orte stehen ab dem ersten Zeichen und vor der Antwort des Servers, Daten ab dem zweiten', async () => {
  await withPalette({ hits: { tasks: [{ id: 1, title: 'Kalk entfernen' }] } }, async (page) => {
    page.type('k');
    assert.ok(titles(page.sections()[0]).includes('Kalender'));
    assert.equal(page.active(), page.sections()[0].rows[0].title, 'der erste Treffer ist vorgewaehlt');
    assert.match(page.status(), /^\d+ /, 'die Zahl der Treffer wird angesagt');
    await page.elapse();
    assert.deepEqual(page.asked, [], 'ein Zeichen fragt den Server nicht');

    page.type('kal');
    assert.deepEqual(headings(page.sections())[0], 'Gehe zu');
    assert.deepEqual(page.asked, [], 'der Ort steht, bevor gefragt wird');
    page.type('kalk');
    await page.elapse();
    assert.deepEqual(page.asked, ['/api/v1/search?q=kalk'], 'eine Anfrage fuer das ganze Wort');
    assert.deepEqual(titles(page.sections()[0]), ['Kalk entfernen']);
    assert.equal(page.active(), 'Kalk entfernen', 'nachgekommene Zeilen sind eingelesen');
    page.press('Enter');
    assert.deepEqual(page.navigated, ['/tasks?open=1'], 'Enter oeffnet den markierten Treffer');
  });
});

test('ein Zeichen ohne Ort laesst den Hinweis stehen statt einer leeren Flaeche (#1492)', async () => {
  await withPalette({}, async (page) => {
    page.type('?');
    assert.equal(page.hint(), de.search.emptyHint);
    assert.ok(page.sections().length > 0, 'samt seinen Zeilen');
    assert.equal(page.status(), '', 'und niemand hoert "Keine Ergebnisse" ueber einem Hinweis');
    assert.equal(page.active(), null);
  });
});

test('Reihenfolge und Zeilen: Gehe zu, Daten, Neu anlegen; der Wortteil ist markiert, der Ausschnitt nennt den Grund', async () => {
  const hits = { notes: [{ id: 2, title: 'Einkauf', excerpt: 'fuer die Aufgabe am Montag' }], tasks: [{ id: 9, title: 'Aufgabe <b>eins</b>' }] };
  await withPalette({ hits }, async (page) => {
    await page.search('aufgabe');
    const sections = page.sections();
    assert.deepEqual(headings(sections), ['Gehe zu', 'Aufgaben', 'Notizen', 'Neu anlegen'], 'das haeufigste Ziel ist ein Eintrag, kein Anlegen (R20)');
    assert.equal(page.status(), `${sections.reduce((n, /** @type {Section} */ s) => n + s.rows.length, 0)} Ergebnisse`);
    const task = page.row('Aufgaben', 'Aufgabe <b>eins</b>');
    assert.deepEqual(task.marks, ['Aufgabe']);
    assert.equal(task.el.querySelector('b'), null, 'ein Titel ist Text, kein Markup');
    const note = page.row('Notizen', 'Einkauf');
    assert.equal(note.meta, 'fuer die Aufgabe am Montag', 'ein Treffer ausserhalb des Titels zeigt seinen Ausschnitt');
    assert.deepEqual(note.marks, ['Aufgabe']);
    // In den gemischten Gruppen sagt das Siegel, wohin eine Zeile gehoert; eine
    // Datengruppe traegt es am Kopf.
    for (const mixed of [sections[0], sections[3]]) assert.ok(mixed.rows.every((r) => r.sealed), `${mixed.heading}: jede Zeile traegt ihr Siegel`);
    assert.ok(!task.sealed);
    assert.equal(sections[1].rows[0].el.closest('.search-section')?.querySelectorAll('.search-section__heading .module-seal').length, 1);
  });
});

test('eine Anlege-Aktion oeffnet ihre Seite und loest deren Knopf aus - wie der Kurzbefehl n', async () => {
  await withPalette({}, async (page) => {
    page.type('termin');
    let pressed = 0;
    const fab = page.doc.createElement('button');
    fab.className = 'page-fab';
    fab.addEventListener('click', () => { pressed += page.navigated.length; });
    page.app.append(fab);
    page.row('Neu anlegen', 'Termin').el.click();
    await settle();
    assert.deepEqual(page.navigated, ['/calendar']);
    assert.equal(pressed, 1, 'der Knopf wird einmal gedrueckt, nachdem die Seite steht');
    assert.equal(page.store.getItem(recentStorageKey(1)), null, 'ein Befehl ist kein Ort und wird nicht gemerkt');
  });
});

test('jede Anlege-Aktion fuehrt zu einem Navigationsziel desselben Moduls und hat ihr Nomen', async () => {
  await withPalette({}, async ({ navItems }) => {
    const items = navItems();
    for (const action of NEW_ACTIONS) {
      assert.ok(items.some((/** @type {any} */ i) => i.module === action.module && i.path === action.route), `${action.module}: kein Navigationsziel ${action.route}`);
      const [block, key] = action.labelKey.split('.');
      assert.equal(typeof de[block]?.[key], 'string', `${action.labelKey} fehlt in de.json`);
    }
  });
});

test('Orte und Aktionen kennen die Rechte: gesperrt und abgeschaltet fehlt, nur lesbar laesst sich nicht anlegen', async () => {
  await withPalette({ access: { tasks: 'none', notes: 'read' }, disabled: ['shopping', 'pantry'] }, async (page) => {
    page.type('aufgabe');
    assert.equal(page.sections().filter((/** @type {Section} */ s) => titles(s).some((/** @type {string} */ x) => /^Aufgaben?$/.test(x))).length, 0);
    page.type('notiz');
    assert.ok(titles(page.sections()[0]).includes('Notizen'));
    assert.ok(!headings(page.sections()).includes('Neu anlegen'));
    page.type('');
    const offered = page.sections().flatMap(titles);
    for (const label of ['Aufgabe', 'Notiz', 'Artikel', 'Einkauf', 'Aufgaben']) assert.ok(!offered.includes(label), `Leerzustand: ${label}`);
    assert.ok(offered.includes('Termin'), 'Reichweite: was erlaubt ist, steht da');
  });
});

test('"Stundenplan" leads to the schedule and the row says why; switched off, to the sheet that switches it on (#3795)', async () => {
  const found = (/** @type {any} */ page) => page.sections().find((/** @type {Section} */ s) => s.heading === 'Gehe zu')?.rows
    .map((/** @type {any} */ r) => [r.title, r.meta]);
  await withPalette({}, async (page) => {
    page.type('stundenplan');
    assert.deepEqual(found(page), [['Schichtplan', 'Stundenplan'], ['Schichtplan', 'Einstellungen · Stundenplan']]);
    page.type('schichtplan');
    assert.deepEqual(found(page)?.slice(0, 2), [['Schichtplan', ''], ['Schichtplan', 'Einstellungen']], 'its own name needs no reason');
    page.type('stundenplan');
    await page.sections()[0].rows[0].el.click();
    assert.deepEqual(page.navigated, ['/schedule']);
  });
  await withPalette({ disabled: ['schedule'] }, async (page) => {
    page.type('stundenplan');
    assert.deepEqual(found(page), [['Schichtplan', 'Einstellungen · Stundenplan']]);
  });
});

test('ohne Treffer fuehrt eine Zeile zur neuen Aufgabe mit diesem Titel, und die Ansage nennt sie', async () => {
  await withPalette({}, async (page) => {
    await page.search('zzz Zahnarzt');
    assert.equal(page.hint(), de.search.noResults);
    const label = de.search.createTaskNamed.replace('{{title}}', 'zzz Zahnarzt');
    assert.ok(label.includes('zzz Zahnarzt'));
    const row = page.row('Neu anlegen', label);
    assert.ok(row.sealed);
    assert.ok(page.status().includes(de.search.noResults) && page.status().includes(label), `angesagt: ${page.status()}`);
    assert.equal(page.active(), label, 'die Zeile ist per Enter erreichbar');
    row.el.click();
    await settle();
    assert.deepEqual(page.navigated, ['/tasks']);
    // Der Dialog der Seite kommt spaeter: sein Titelfeld nimmt die Eingabe.
    const overlay = page.doc.createElement('div');
    overlay.id = 'shared-modal-overlay';
    const field = page.doc.createElement('input');
    field.id = 'task-title';
    overlay.append(field);
    page.app.append(overlay);
    await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
    assert.equal(field.value, 'zzz Zahnarzt');
  });
  await withPalette({}, async (page) => {
    await page.search('zzz');
    const overlay = page.doc.createElement('div');
    overlay.id = 'shared-modal-overlay';
    const field = page.doc.createElement('input');
    field.id = 'task-title';
    field.value = 'schon getippt';
    overlay.append(field);
    page.app.append(overlay);
    page.sections()[0].rows[0].el.click();
    await settle();
    await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
    assert.equal(field.value, 'schon getippt', 'ein angefangenes Feld bleibt');
  });
  await withPalette({ access: { tasks: 'read' } }, async (page) => {
    await page.search('zzz');
    assert.deepEqual(headings(page.sections()), [], 'wer Aufgaben nur liest, bekommt den Weg nicht angeboten');
    assert.equal(page.status(), de.search.noResults);
  });
});

test('faellt der Server aus, bleiben die Orte stehen und die Ansage sagt es', async () => {
  await withPalette({ status: 500 }, async (page) => {
    await page.search('kalender');
    page.row('Gehe zu', 'Kalender');
    assert.equal(page.hint(), de.search.error);
    assert.equal(page.status(), de.search.error);
    assert.equal(page.active(), 'Kalender', 'die Markierung zeigt auf eine Zeile, die es gibt');
  });
});

test('Pfeile bewegen nur die Markierung, der Fokus bleibt im Feld; Schliessen raeumt sie ab', async () => {
  await withPalette({}, async (page) => {
    page.input.focus();
    page.type('k');
    const first = page.active();
    page.press('ArrowDown');
    assert.ok(first && page.active() && page.active() !== first, `die Markierung wandert (${first} -> ${page.active()})`);
    assert.ok(page.doc.activeElement === page.input, 'der Fokus bleibt im Feld');
    elementOf(page.app, '#search-close').click();
    assert.equal(page.isOpen(), false);
    assert.equal(page.input.value, '');
    assert.equal(page.input.getAttribute('aria-expanded'), 'false');
    assert.equal(page.input.getAttribute('aria-activedescendant'), null);
  });
});

test('R14: Hilfe, Tastenkombinationen und Neuigkeiten sind Befehle der Palette', async () => {
  for (const [query, label] of [['hilf', 'Hilfe'], ['tastenk', 'Tastenkombinationen'], ['neuigk', 'Neuigkeiten']]) {
    await withPalette({}, async (page) => {
      page.type(query);
      page.row('Gehe zu', label).el.click();
      await settle();
      assert.deepEqual(page.navigated, [], `${label}: ein Befehl laeuft, er steuert keinen Ort an`);
      assert.equal(page.dialogs.length, 1, `${label}: ein Dialog geht auf`);
      const { title } = page.dialogs[0];
      assert.equal(title, label === 'Neuigkeiten' ? 'Änderungsverlauf' : 'Tastenkombinationen');
      assert.equal(page.store.getItem(recentStorageKey(1)), null, `${label}: kein Ort, nicht gemerkt`);
    });
  }
});

test('der Hinweis verspricht, was die Palette haelt', () => {
  assert.doesNotMatch(de.search.emptyHint, /alle Bereiche/, 'die Palette durchsucht Eintraege, sie findet Bereiche - "alle Bereiche durchsuchen" war falsch');
});

// R22 D16 (Critique 2026-10-22, a1 P3): die leere Palette zeigte 19 Kacheln -
// dieselbe Liste wie die Seitenleiste. Jetzt: zuletzt besuchte Orte und ein
// paar Anlege-Befehle, beides als Zeilen in der Bauart der Treffer.
test('R19/R22: die leere Palette zeigt besuchte Orte und wenige Anlege-Befehle, ohne Vorwahl', async () => {
  const remembered = JSON.stringify([
    { route: '/notes', module: 'notes' }, { route: '/budget', module: 'budget' }, { route: '/settings/personal/appearance', module: 'settings' },
    { route: '/settings/gibt-es-nicht', module: 'settings' }, { route: '/calendar', module: 'calendar' },
  ]);
  /** @type {[string, string][]} */
  const local = [[recentStorageKey(1), remembered], [recentStorageKey(2), JSON.stringify([{ route: '/health', module: 'health' }])]];
  await withPalette({ here: 'notes', local, access: { budget: 'none' } }, async (page) => {
    const [recent, actions] = page.sections();
    assert.equal(page.sections().length, 2);
    assert.equal(recent.heading, 'Zuletzt besucht');
    assert.equal(recent.rows.length, 2, JSON.stringify(titles(recent)));
    assert.deepEqual(titles(recent).slice(1), ['Kalender'], 'ohne den offenen Ort, ohne Gesperrtes, ohne Blatt, das es nicht gibt, und nie aus einem fremden Konto');
    assert.equal(recent.rows[0].meta, 'Einstellungen', 'ein Einstellungsblatt nennt seinen Ort');
    assert.equal(actions.heading, 'Neu anlegen');
    assert.ok(actions.rows.length >= 4 && actions.rows.length <= 6, `${actions.rows.length} Befehle`);
    assert.ok([...recent.rows, ...actions.rows].every((r) => r.sealed), 'jede Zeile traegt das Siegel ihres Moduls');
    assert.equal(page.active(), null, 'Enter auf ein leeres Feld oeffnet nichts');
    page.press('ArrowDown');
    assert.equal(page.active(), titles(recent)[0], 'die Zeilen erreicht der Pfeil');
    actions.rows[0].el.click();
    recent.rows[1].el.click();
    assert.deepEqual(page.navigated, ['/tasks', '/calendar']);
    const kept = JSON.parse(page.store.getItem(recentStorageKey(1)));
    assert.deepEqual(kept[0], { route: '/calendar', module: 'calendar' }, 'der Ort rueckt nach vorn');
    assert.ok(!kept.some((/** @type {any} */ e) => e.module === 'tasks'), 'der Anlege-Befehl ist kein Ort');
  });
});

test('R22: ohne besuchte Orte stehen hoechstens fuenf Ziele da, die Uebersicht und der offene Ort nicht', async () => {
  await withPalette({ here: 'calendar' }, async (page) => {
    const [places] = page.sections();
    assert.equal(places.heading, 'Gehe zu');
    assert.equal(places.rows.length, RECENT_MAX);
    assert.ok(page.navItems().length > RECENT_MAX + 2, 'Reichweite: es gaebe mehr');
    assert.ok(!titles(places).includes('Übersicht') && !titles(places).includes('Kalender'));
  });
});

test('R19: gemerkt wird aus der Palette nur Ziel und Modul eines Ortes, kein Name', async () => {
  await withPalette({}, async (page) => {
    page.type('inventar');
    page.row('Gehe zu', 'Inventar').el.click();
    assert.deepEqual(page.navigated, ['/inventory']);
    assert.deepEqual(JSON.parse(page.store.getItem(recentStorageKey(1))), [{ route: '/inventory', module: 'inventory' }]);
  });
});

test('R22: ein Seitenbesuch merkt das Navigationsziel - nie die Uebersicht, die Einstellungen oder einen Datensatz', async () => {
  await withPalette({ access: { budget: 'none' }, openNow: false }, async (page) => {
    const { rememberVisitedPlace } = await import('../public/shell/router/search-results.ts');
    for (const [path, module] of [['/', 'dashboard'], ['/settings', 'settings'], ['/budget', 'budget']]) rememberVisitedPlace(/** @type {any} */ ({ path, module }));
    assert.equal(page.store.getItem(recentStorageKey(1)), null);
    rememberVisitedPlace(/** @type {any} */ ({ path: '/notes?open=5', module: 'notes', title: 'Geheim' }));
    assert.deepEqual(JSON.parse(page.store.getItem(recentStorageKey(1))), [{ route: '/notes', module: 'notes' }]);
  });
});

// R20 (Re-Critique 2026-10-17, A1 P1-2): der Kuerzel-Dialog baute sein eigenes
// Overlay; er oeffnet ueber den geteilten Dialog. Fokus, Esc und Titel dort
// misst test:router-shell-browser ("4a: ? opens the key list ...").
test('R19/R20: der Kuerzel-Dialog heisst, was er zeigt, und steht am Zeiger zweispaltig', async () => {
  for (const [width, title, keys] of /** @type {[number, string, boolean][]} */ ([[1280, 'Tastenkombinationen', true], [390, 'Hilfe', false]])) {
    await withPalette({ width, openNow: false }, async (page) => {
      const { showHelpModal } = await import('../public/shell/router/shortcuts.ts');
      showHelpModal();
      const [dialog] = page.dialogs;
      assert.equal(dialog.title, title);
      assert.equal(dialog.dirtyGuard, false, 'nichts Ungespeichertes - keine Verwerfen-Rueckfrage');
      const content = parseHtml(dialog.content);
      const rows = content.querySelectorAll('.help-row').length;
      assert.equal(content.querySelectorAll('.shortcut-kbd').length, keys ? rows : 0);
      const list = elementOf(content, '.shortcuts-list');
      const css = (/** @type {string} */ prop) => sheet('layout.css').value(list, prop, { env: keys ? DESKTOP : PHONE });
      if (!keys) { assert.equal(css('display'), 'flex'); return; }
      assert.equal(css('display'), 'grid');
      assert.match(css('grid-template-columns') ?? '', /^repeat\(2,/);
      assert.equal(css('grid-auto-flow'), 'column', 'spaltenweise gelesen');
      assert.equal(css('grid-template-rows'), `repeat(${Math.ceil(rows / 2)}, auto)`, 'die halbe Zeilenzahl je Spalte');
    });
  }
});

test('R14: im Palettenfeld steht EIN X - das native Leeren ist aus', async () => {
  await withPalette({}, (page) => {
    assert.equal(page.input.getAttribute('type'), 'search', 'Reichweite: nur dieses Feld bringt ein eigenes X mit');
    assert.equal(sheet('layout.css').value(page.input, 'display', { env: DESKTOP, pseudo: '-webkit-search-cancel-button' }), 'none');
  });
});

// ------------------------------------------------------------ die reinen Helfer

test('ohne Helfer raet die Termin-Sektion weder Tag noch Titel (#1607)', () => {
  // Der Link trug nur die ID. Der Kalender fiel damit auf den Start der
  // Stammzeile zurueck (deepLinkTargetDate), und ein Geburtstag von 1990
  // oeffnete das Jahr 1990. Der Tag kommt aus dem Treffer, in der ANZEIGEZONE:
  // ein synchronisierter Termin liegt als Instant in der Zeile.
  const events = SEARCH_SECTIONS.find((s) => s.bucket === 'events');
  const fmt = { dateKey: (value) => `key(${value})` };
  assert.equal(events.route({ id: 7, start_datetime: '2026-10-14' }, fmt), '/calendar?open=7&date=key(2026-10-14)');
  assert.equal(events.route({ id: 7 }, fmt), '/calendar?open=7', 'ohne Start bleibt der Link, wie er war');
  assert.equal(events.route({ id: 7, start_datetime: '2026-10-14' }), '/calendar?open=7',
    'ohne Helfer wird kein Tag geraten');
  assert.equal(events.label({ id: 3, title: 'Birthday: Emma', birthday_name: 'Emma' }), 'Birthday: Emma', 'ohne Helfer bleibt der Titel stehen');
});

const marked = (segments) => segments.filter((s) => s.mark).map((s) => s.text);

test('markSegments markiert den Wortteil im Original, gefaltet wie der Server', () => {
  assert.deepEqual(marked(markSegments('Klavier üben', 'üb')), ['üb']);
  assert.deepEqual(marked(markSegments('Frau Müller', 'muller')), ['Müller'], 'Akzente gefaltet, Original markiert');
  assert.deepEqual(marked(markSegments('Große Tüte', 'grosse')), ['Große'], 'ß ist ss');
  assert.deepEqual(marked(markSegments('Kinderzimmer aufräumen', 'zim auf')), ['zim', 'auf'], 'jedes Wort der Eingabe');
  assert.deepEqual(marked(markSegments('Schuhe waschen', 'sch')), ['Sch', 'sch'], 'jede Fundstelle');
  assert.deepEqual(markSegments('Abc', 'x'), [{ text: 'Abc', mark: false }]);
  assert.equal(markSegments('Kinderzimmer', 'nderz').map((s) => s.text).join(''), 'Kinderzimmer', 'der Text bleibt vollstaendig');
});

test('paletteCommands: "Schichtplan" fuehrt zum Schichtplan, "neu" zu den Anlege-Aktionen', () => {
  const places = [
    { label: 'Kalender', route: '/calendar', module: 'calendar' },
    { label: 'Schichtplan', route: '/schedule', module: 'schedule' },
    { label: 'Haushaltshilfe', route: '/housekeeping', module: 'housekeeping' },
    { label: 'Belohnungen', route: '/rewards', module: 'rewards' },
    { label: 'Mahlzeiten', route: '/meals', module: 'meals' },
  ];
  const actions = [
    { label: 'Aufgabe', route: '/tasks', module: 'tasks', context: 'Aufgaben', verb: 'Neu anlegen' },
    { label: 'Termin', route: '/calendar', module: 'calendar', context: 'Kalender', verb: 'Neu anlegen' },
  ];
  const settings = [{ label: 'Schichtplan', route: '/settings/schedule', context: 'Einstellungen' }];
  const r = paletteCommands('Schichtplan', { places, actions, settings });
  assert.deepEqual(r.places.map((p) => p.route), ['/schedule', '/settings/schedule'], 'Ort zuerst, dann das Einstellungsblatt');
  assert.deepEqual(paletteCommands('sch', { places }).places.map((p) => p.route), ['/schedule']);
  assert.deepEqual(paletteCommands('sch', { places: [], settings: [{ label: 'Budget', route: '/settings/budget' }] }).places, [],
    'ein Einstellungstreffer nur ueber die Beschreibung haette keinen sichtbaren Grund');
  assert.deepEqual(paletteCommands('mahl', { places }).places.map((p) => p.route), ['/meals']);
  assert.deepEqual(paletteCommands('neu', { places, actions }).actions.map((a) => a.route), ['/tasks', '/calendar']);
  assert.deepEqual(paletteCommands('kalender', { places, actions }).actions.map((a) => a.route), ['/calendar'],
    'das Modul nennt seine Aktion: "Kalender" findet "Neu anlegen: Termin"');
  assert.deepEqual(paletteCommands('', { places, actions }), { places: [], actions: [] });
  assert.equal(paletteMatches('bel', 'Belohnungen'), true);
});

// R23 (D14, Critique G0 S-P2-4): "Le" fuellte "Gehe zu" mit "Kalender",
// "Rollen und Rechte", "Wandtabletts", "Aktive Module" - Treffer mitten im
// Wort, vor den Datentreffern. Unter drei Zeichen zaehlt fuer Orte und
// Einstellungen nur ein Wortanfang.
test('R23: unter drei Zeichen treffen Orte und Einstellungen nur am Wortanfang', () => {
  const places = [
    { label: 'Kalender', route: '/calendar', module: 'calendar' },
    { label: 'Lebensmittel', route: '/pantry', module: 'pantry' },
  ];
  const settings = [
    { label: 'Rollen und Rechte', route: '/settings/roles' },
    { label: 'Aktive Module', route: '/settings/modules' },
    { label: 'Leistung', route: '/settings/performance' },
  ];
  assert.deepEqual(paletteCommands('Le', { places, settings }).places.map((p) => p.route), ['/pantry', '/settings/performance'],
    '"Le" meint einen Anfang - kein "Kalender", kein "Aktive Module"');
  assert.deepEqual(paletteCommands('ka', { places, settings }).places.map((p) => p.route), ['/calendar']);
  assert.deepEqual(paletteCommands('len', { places, settings }).places.map((p) => p.route), ['/calendar', '/settings/roles'],
    'ab drei Zeichen gilt wieder jede Fundstelle');
  assert.deepEqual(paletteCommands('mo', { places, settings }).places.map((p) => p.route), ['/settings/modules'],
    'jedes WORT zaehlt als Anfang, nicht nur das erste');
});

test('R14: paletteCommands nimmt Befehle unter die Orte', () => {
  const run = () => 'ran';
  const hit = paletteCommands('hilf', {
    places: [], commands: [{ label: 'Hilfe', run }, { label: 'Tastenkombinationen', run }, { label: 'Neuigkeiten', run }],
  });
  assert.deepEqual(hit.places.map((p) => p.label), ['Hilfe'], 'ein Befehl steht unter "Gehe zu", wenn sein Name passt');
  assert.deepEqual(paletteCommands('tasten', { commands: [{ label: 'Tastenkombinationen', run }] }).places.map((p) => p.label),
    ['Tastenkombinationen']);
});

/*
 * ENTER OEFFNET DEN ERSTEN TREFFER (Re-Critique 2026-09-28, A1 P1-1).
 * Der Handler aus utils/palette-combobox.ts fuer sich, gegen einen kleinsten Stub.
 */
class Stub {
  constructor(classes = '', { id = '' } = {}) {
    this.classes = new Set(classes.split(' ').filter(Boolean));
    this.attrs = new Map();
    this.id = id;
    this.children = [];
    this.listeners = {};
    this.clicks = 0;
    this.tabIndex = 0;
  }

  append(...kids) { this.children.push(...kids); return this; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  click() { this.clicks += 1; }
  matches(sel) { return sel.split(',').some((s) => this.classes.has(s.trim().replace(/^\./, ''))); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) { return this.all().filter((n) => n.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) { return this.matches(sel) ? this : null; }
  key(key) {
    let prevented = false;
    const e = { key, isComposing: false, preventDefault: () => { prevented = true; } };
    (this.listeners.keydown ?? []).forEach((fn) => fn(e));
    return prevented;
  }
}

function palette() {
  const input = new Stub('search-overlay__input', { id: 'search-input' });
  const results = new Stub('search-overlay__results', { id: 'search-results' });
  const goTo = new Stub('search-section').append(
    new Stub('search-section__heading'),
    new Stub('search-section__rows').append(new Stub('search-result'), new Stub('search-result')),
  );
  const data = new Stub('search-section').append(
    new Stub('search-section__heading'),
    new Stub('search-section__rows').append(new Stub('search-result')),
  );
  results.append(goTo, data);
  const hits = results.querySelectorAll('.search-result');
  return { input, results, hits };
}

test('A1 P1-1: Enter im Feld oeffnet den ersten Treffer, Pfeile bewegen nur die Markierung', async () => {
  const { wirePaletteCombobox } = await import('../public/utils/palette-combobox.ts');
  const { input, results, hits } = palette();
  const combo = wirePaletteCombobox({ input, listbox: results });
  assert.equal(input.getAttribute('role'), 'combobox');
  assert.equal(input.getAttribute('aria-controls'), 'search-results');

  combo.refresh();
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  assert.equal(results.getAttribute('role'), 'listbox');
  assert.ok(hits.every((h) => h.getAttribute('role') === 'option' && h.tabIndex === -1),
    'die Zeilen sind Optionen und stehen nicht in der Tab-Folge');
  assert.equal(input.getAttribute('aria-activedescendant'), hits[0].id, 'der erste Treffer ist vorgewaehlt');
  assert.equal(hits[0].getAttribute('aria-selected'), 'true');
  assert.ok(results.querySelectorAll('.search-section').every((g) => g.getAttribute('role') === 'group'
    && g.getAttribute('aria-labelledby')), 'jede Gruppe ist nach ihrer Ueberschrift benannt');

  assert.equal(input.key('Enter'), true, 'Enter wird vom Feld genommen');
  assert.deepEqual(hits.map((h) => h.clicks), [1, 0, 0], 'Enter oeffnet den ersten Treffer - ueber seinen Klick');

  assert.equal(input.key('ArrowDown'), true);
  assert.equal(input.key('ArrowDown'), true);
  assert.equal(input.getAttribute('aria-activedescendant'), hits[2].id, 'der Pfeil erreicht auch die Datentreffer');
  input.key('ArrowDown');
  assert.equal(input.getAttribute('aria-activedescendant'), hits[2].id, 'am Ende bleibt die Markierung stehen');
  input.key('Enter');
  assert.deepEqual(hits.map((h) => h.clicks), [1, 0, 1]);
  input.key('ArrowUp');
  assert.equal(input.getAttribute('aria-activedescendant'), hits[1].id);
  combo.refresh({ keep: true });
  assert.equal(input.getAttribute('aria-activedescendant'), hits[1].id, 'nachkommende Daten verschieben die Markierung nicht');

  combo.clear();
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(input.getAttribute('aria-activedescendant'), null);
  assert.equal(input.key('Enter'), false, 'ohne Zeile bleibt Enter beim Feld');
});

test('A1 P1-1: im Leerzustand ist nichts vorgewaehlt, die Zeilen erreicht der Pfeil', async () => {
  const { wirePaletteCombobox } = await import('../public/utils/palette-combobox.ts');
  const input = new Stub('', { id: 'search-input' });
  const results = new Stub('', { id: 'search-results' });
  const hint = new Stub('empty-state');
  // Seit R22 (D16): „Zuletzt besucht" und „Neu anlegen" als Zeilen, keine Kacheln.
  const tiles = [new Stub('search-result'), new Stub('search-result')];
  results.append(hint, new Stub('search-section').append(new Stub('search-section__heading'), new Stub('search-section__rows').append(...tiles)));
  const combo = wirePaletteCombobox({ input, listbox: results });
  combo.refresh({ preselect: false });
  assert.equal(input.getAttribute('aria-activedescendant'), null, 'Enter auf ein leeres Feld oeffnet keine Kachel');
  assert.equal(input.key('Enter'), false);
  assert.equal(hint.getAttribute('role'), 'none', 'eine Listbox besitzt nur Gruppen und Optionen');
  input.key('ArrowDown');
  assert.equal(input.getAttribute('aria-activedescendant'), tiles[0].id, '"Zuletzt besucht" ist per Pfeil erreichbar');
  input.key('Enter');
  assert.equal(tiles[0].clicks, 1);
});

// R19 (Critique 2026-10-16, Alex): ⌘K mit leerem Feld zeigte kein „zuletzt
// geoeffnet". Gemerkt werden ORTE aus der Palette - je Konto, hoechstens
// fuenf, der neueste zuerst, je Ziel einmal.
// Sicherheits-Review R19: im Speicher stehen nur Ziel und Modul, nie ein Name
// oder Kontext (Datentreffer aus Gesundheit, Dokumenten, privaten Notizen
// ueberlebten das Abmelden), und beim Abmelden gehen alle Listen.
test('R19: zuletzt geoeffnet - nur Ziel und Modul im Speicher, je Konto, neueste zuerst', async () => {
  const { pushRecent, readRecent, rememberRecent, visibleRecent, recentStorageKey, RECENT_MAX } = await import('../public/utils/search-sections.ts');
  let list = [];
  for (let i = 1; i <= 7; i++) list = pushRecent(list, { route: `/m${i}`, module: `m${i}` });
  assert.equal(list.length, RECENT_MAX);
  assert.deepEqual(list.map((e) => e.route), ['/m7', '/m6', '/m5', '/m4', '/m3']);
  list = pushRecent(list, { route: '/m5', module: 'm5' });
  assert.deepEqual(list.map((e) => e.route), ['/m5', '/m7', '/m6', '/m4', '/m3'], 'dasselbe Ziel rueckt nach vorn statt doppelt');
  assert.equal(pushRecent([], { route: 'https://evil.example/', module: 'x' }).length, 0, 'nur Ziele in der App');
  assert.equal(pushRecent([], { route: '//evil.example/', module: 'x' }).length, 0);
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  rememberRecent(storage, 1, { route: '/health?open=3', module: 'health', label: 'Blutdruck 180/110', context: 'Befund' });
  const raw = store.get(recentStorageKey(1));
  assert.doesNotMatch(raw, /Blutdruck|Befund|label|context/, `ein Name liegt im Speicher: ${raw}`);
  assert.deepEqual(JSON.parse(raw), [{ route: '/health?open=3', module: 'health' }]);
  rememberRecent(storage, 2, { route: '/budget', module: 'budget' });
  assert.deepEqual(readRecent(storage, 1).map((e) => e.module), ['health'], 'ein Konto sieht nicht die Liste eines anderen');
  store.set(recentStorageKey(3), '{kaputt');
  assert.deepEqual(readRecent(storage, 3), [], 'Unlesbares ist eine leere Liste');
  store.set(recentStorageKey(4), JSON.stringify([{ route: '/notes', module: 'notes', label: 'alt gespeichert' }]));
  assert.deepEqual(readRecent(storage, 4), [{ route: '/notes', module: 'notes' }], 'ein alter Name wird nicht wieder hervorgeholt');
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.deepEqual(readRecent(throwing, 1), []);
  assert.doesNotThrow(() => rememberRecent(throwing, 1, { route: '/a', module: 'a' }));
  const resolve = ({ module }) => (module === 'calendar' ? { label: 'Kalender' } : null);
  assert.deepEqual(visibleRecent([{ route: '/budget', module: 'budget' }, { route: '/calendar', module: 'calendar' }], resolve),
    [{ route: '/calendar', module: 'calendar', label: 'Kalender', context: '' }], 'der Name kommt beim Anzeigen, Unaufloesbares faellt heraus');
});

test('R19: beim Abmelden gehen alle Listen, nur diese', async () => {
  const { forgetAllRecent, recentStorageKey } = await import('../public/utils/search-sections.ts');
  const store = new Map([[recentStorageKey(1), '[]'], [recentStorageKey(2), '[]'], ['yuvomi-theme', 'dark']]);
  const storage = {
    get length() { return store.size; },
    key: (i) => [...store.keys()][i] ?? null,
    removeItem: (k) => store.delete(k),
  };
  forgetAllRecent(storage);
  assert.deepEqual([...store.keys()], ['yuvomi-theme']);
  assert.doesNotThrow(() => forgetAllRecent(null));
});

// R20 (Re-Critique 2026-10-17, A1 P2-4): die Palette ordnete nach der
// Navigation - „ge" stellte „Belohnungen" (enthaelt es) vor „Geburtstage"
// (beginnt damit) -, das Verb „Neu anlegen" holte bei „an" alle Anlege-
// Befehle herein, die Datentreffer standen darunter, die Zeilen der gemischten
// Sektionen trugen kein Siegel, und ohne Treffer gab es keinen Weg weiter.
test('R20: ein Anfang schlaegt ein Teilstueck, das Verb holt keine Befehle mehr herein', async () => {
  const { paletteRank } = await import('../public/utils/search-sections.ts');
  assert.equal(paletteRank('ge', 'Geburtstage'), 0);
  assert.equal(paletteRank('ver', 'Einstellungen verwalten'), 1);
  assert.equal(paletteRank('ge', 'Belohnungen'), 2);
  const places = [{ label: 'Übersicht' }, { label: 'Belohnungen' }, { label: 'Geburtstage' }];
  const settings = [{ label: 'Gesundheit' }];
  assert.deepEqual(paletteCommands('ge', { places, settings }).places.map((p) => p.label),
    ['Geburtstage', 'Gesundheit'], 'Anfaenge zuerst, Orte und Einstellungen in einer Rangfolge; das Teilstueck faellt seit R23 (D14) unter drei Zeichen ganz weg');
  assert.deepEqual(paletteCommands('ohn', { places, settings }).places.map((p) => p.label),
    ['Belohnungen'], 'ab drei Zeichen findet ein Teilstueck wieder');
  const actions = [
    { label: 'Aufgabe', context: 'Aufgaben', verb: 'Neu anlegen' },
    { label: 'Termin', context: 'Kalender', verb: 'Neu anlegen' },
  ];
  assert.deepEqual(paletteCommands('an', { actions }).actions, [], 'ein Teilstueck des Verbs ist kein Wunsch nach allen Befehlen');
  assert.equal(paletteCommands('anlegen', { actions }).actions.length, 2, 'das ausgeschriebene Verb bleibt ein Weg zu ihnen');
  assert.deepEqual(paletteCommands('kal', { actions }).actions.map((a) => a.label), ['Termin'], 'das Modul bleibt ein Weg');
});

test('R20: nachkommende Daten lassen die Markierung an ihrer Zeile, nicht an ihrer Nummer', async () => {
  const { wirePaletteCombobox } = await import('../public/utils/palette-combobox.ts');
  const input = new Stub('', { id: 'search-input' });
  const results = new Stub('', { id: 'search-results' });
  const row = (text) => Object.assign(new Stub('search-result'), { textContent: text });
  const place = row('Geburtstage');
  const action = row('Geburtstag');
  results.append(new Stub('search-section').append(new Stub('search-section__rows').append(place)),
    new Stub('search-section').append(new Stub('search-section__rows').append(action)));
  const combo = wirePaletteCombobox({ input, listbox: results });
  combo.refresh();
  input.key('ArrowDown');
  assert.equal(input.getAttribute('aria-activedescendant'), action.id);
  // Die Daten kommen ZWISCHEN Orte und Befehle.
  results.children.splice(1, 0, new Stub('search-section').append(new Stub('search-section__rows').append(row('Geburtstagstorte'))));
  combo.refresh({ keep: true });
  assert.equal(input.getAttribute('aria-activedescendant'), action.id, 'Enter oeffnet weiter, was markiert war');
});

// Codex-Review PR #2053 (P2): ohne Treffer steht „als Aufgabe anlegen" als
// waehlbare Zeile da, renderSearchResults gab aber 0 zurueck - die Ansage
// sagte „Keine Ergebnisse" und verschwieg die Zeile, die der Pfeil erreicht.
test('R20: ohne Treffer nennt der Ansagetext die Zeile „als Aufgabe anlegen"', async () => {
  const { paletteStatusText } = await import('../public/utils/search-sections.ts');
  assert.equal(typeof paletteStatusText, 'function', 'utils/search-sections.ts exportiert paletteStatusText nicht');
  const tr = (key, params) => (params ? `${key}:${params.count}` : key);
  assert.equal(paletteStatusText(0, {}, tr), 'search.noResults');
  assert.equal(paletteStatusText(1, {}, tr), 'search.resultCountOne:1');
  assert.equal(paletteStatusText(3, {}, tr), 'search.resultCountMany:3');
  assert.equal(paletteStatusText(1, { createLabel: '„Zahnarzt" als Aufgabe anlegen' }, tr),
    'search.noResults „Zahnarzt" als Aufgabe anlegen');
});
