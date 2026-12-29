/**
 * Modul: Der Schichtplan als Programm (Phase 4, Schichtplan PR 3).
 * Zweck: Die echte `render()` aus public/pages/schedule/index.ts zeichnet in den
 *        Baum aus test/fake-dom.js (test/schedule-harness.js). Gemessen wird,
 *        was die Seite tut, nicht wie ihr Quelltext aussieht.
 * Ausfuehren: npm run test:schedule-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSchedule, shiftTypeRow, deferred, settle } from './schedule-harness.js';
import { stylesheet, hasState, at as fenster, DESKTOP, PHONE } from './css-cascade.js';

/**
 * Das erste Element unter `root`, das `selector` trifft - Pflicht.
 * @param {any} root
 * @param {string} selector
 * @returns {any}
 */
const at = (root, selector) => {
  const el = root.querySelector(selector);
  assert.ok(Boolean(el), `${selector} steht`);
  return el;
};

// Der FAB haengt vor dem Laden des Reiters an der Seite (createPageFab
// zeichnet sein Plus selbst, #3415). Haelt die Uebersicht ihre Ladung fest, darf er
// in der Zwischenzeit kein leerer Knopf sein - Schichtplan PR 2c, Befund der
// Koordination an #3374.
test('der FAB traegt sein Plus schon, waehrend der Reiter noch laedt', async () => {
  const holidays = deferred();
  await withSchedule({
    types: [shiftTypeRow()],
    path: '/schedule/overview',
    answers: { '/calendar/holidays': () => holidays.promise },
    waitForRender: false,
  }, async (page) => {
    try {
      await settle(20);
      assert.ok(page.asked.some((p) => p.startsWith('/calendar/holidays')), 'die Uebersicht laedt gerade');
      const fab = at(page.container, '#schedule-fab');
      assert.equal(Boolean(fab.querySelector('i[data-lucide]')), false, `kein unverwandelter Platzhalter im FAB: ${fab.outerHTML}`);
      assert.ok(Boolean(fab.querySelector('svg.lucide-plus')), 'das Plus steht im FAB');
    } finally {
      // Die Ladung freigeben, auch wenn ein Assert fiel: sonst haengt render().
      holidays.resolve({ data: [] });
      await page.rendered;
    }
    await settle(20);
    assert.ok(Boolean(at(page.container, '#schedule-fab').querySelector('svg.lucide-plus')), 'und nach dem Laden ebenso');
  });
});

/** Die Reiter der Seite: Id, aktiv, sichtbar, Ziel. @param {any} container */
const tabsOf = (container) => [...container.querySelectorAll('.schedule-tabs [role="tab"]')].map((b) => ({
  id: b.dataset.tabId, selected: b.getAttribute('aria-selected') === 'true', hidden: Boolean(b.hidden), controls: b.getAttribute('aria-controls'),
}));
/** @param {any} container */
const activeTab = (container) => tabsOf(container).find((tab) => tab.selected)?.id;

// R17/E1 + D3 (Critique 2026-10-16): DER PLAN ZUERST, aber ein leerer Haushalt
// startet dort, wo der FAB "+ Schichtart" der eine Weg nach vorn ist. Die
// nackte Wurzel bekommt die Adresse ihres Reiters (S-10), und ohne Schichtart
// steht kein leerer Uebersicht-Reiter vorn (R21).
test('die nackte Wurzel startet leer auf Schichtarten, sonst auf der Uebersicht, und schreibt die Adresse des Reiters', async () => {
  await withSchedule({ types: [] }, async (page) => {
    assert.equal(activeTab(page.container), 'shifts');
    assert.equal(page.stage.window.location.pathname, '/schedule/shifts', 'die Wurzel wird zur Adresse des Reiters');
    assert.equal(tabsOf(page.container).find((tab) => tab.id === 'overview')?.hidden, true, 'ohne Schichtart kein leerer Reiter vorn');
    // Der Kopf der Sektion: nur der Baum-Titel; der Leerzustand darunter hat seinen eigenen.
    const titles = [...at(page.container, '.schedule-body .schedule-library__head').querySelectorAll('h1, h2, h3, .u-section-title')];
    assert.deepEqual(titles.map((h) => [h.tagName, h.classList.contains('sr-only'), h.textContent.trim()]), [['H2', true, 'schedule.shiftTypes']],
      'der Titel unter dem gleichnamigen Reiter steht nur im Baum, kein sichtbarer daneben');
  });
  await withSchedule({ types: [shiftTypeRow()] }, async (page) => {
    assert.equal(activeTab(page.container), 'overview');
    assert.equal(page.stage.window.location.pathname, '/schedule/overview');
    assert.equal(tabsOf(page.container).find((tab) => tab.id === 'overview')?.hidden, false);
  });
});

// S-10: ein ausdruecklicher Deep Link gewinnt immer - auch gegen die Vorgabe
// aus der Datenlage. Die Uebersicht bleibt sichtbar, solange sie gewaehlt ist.
test('ein Deep Link auf einen Reiter gewinnt gegen die Vorgabe der Datenlage', async () => {
  await withSchedule({ types: [], path: '/schedule/patterns' }, async (page) => {
    assert.equal(activeTab(page.container), 'patterns');
    assert.equal(page.stage.window.location.pathname, '/schedule/patterns');
  });
  await withSchedule({ types: [], path: '/schedule/overview' }, async (page) => {
    assert.equal(activeTab(page.container), 'overview');
    assert.equal(tabsOf(page.container).find((tab) => tab.id === 'overview')?.hidden, false, 'gewaehlt bleibt die Uebersicht sichtbar');
  });
});

// R17/E1: die Reihenfolge der Reiter; Review zu #1099: das Panel traegt die
// ARIA-Verdrahtung wie #budget-body. Der Warnungs-Slot steht vor dem Panel,
// nicht darin - ein Reiterwechsel baut nur das Panel neu.
test('vier Reiter in fester Reihenfolge steuern ein Panel, der Warnungs-Slot steht davor', async () => {
  await withSchedule({ types: [shiftTypeRow()] }, async (page) => {
    assert.deepEqual(tabsOf(page.container).map((tab) => tab.id), ['overview', 'shifts', 'patterns', 'statistics']);
    assert.ok(tabsOf(page.container).every((tab) => tab.controls === 'schedule-body'), 'jeder Reiter zeigt auf das Panel');
    const body = at(page.container, '#schedule-body');
    assert.equal(body.getAttribute('role'), 'tabpanel');
    assert.equal(body.getAttribute('tabindex'), '0');
    const slot = at(page.container, '.schedule-page > .schedule-today-slot');
    assert.ok(slot.nextElementSibling === body, 'der Slot steht direkt vor dem Panel');
    assert.equal(Boolean(body.querySelector('.schedule-today-slot')), false, 'nie im Panel');
  });
});

// S-10: ein Reiterklick bestellt die Navigation beim Router (Adresse und
// Verlaufseintrag), er schaltet nicht selbst um. Der Router ruft update()
// mit dem Pfad, und erst das wechselt den Reiter.
test('ein Reiterklick navigiert ueber den Router, update() wechselt dann den Reiter', async () => {
  await withSchedule({ types: [shiftTypeRow()] }, async (page) => {
    await page.tap('#schedule-tab-patterns');
    assert.deepEqual(page.navigated, ['/schedule/patterns']);
    assert.ok(page.container.querySelector('.schedule-body .schedule-overview'), 'der Klick allein baut das Panel nicht um');
    const result = await (await import('../public/pages/schedule/index.ts')).update({ path: '/schedule/patterns' });
    await settle(20);
    assert.equal(result, 'own-scroll', 'der Reiter setzt seinen Port selbst');
    assert.equal(activeTab(page.container), 'patterns');
    assert.equal(Boolean(page.container.querySelector('.schedule-body .schedule-overview')), false, 'das Panel zeigt jetzt die Planung');
  });
});

// Die Ueberschneidungs-Warnung steht ueber jedem Reiter (R24 G1-Schichtplan-P2-2):
// der Slot traegt nur sie, keine Heute-Zeile mehr.
test('der Slot ueber den Reitern traegt die Ueberschneidungs-Warnung und nur sie, auf jedem Reiter', async () => {
  const warning = { date_key: '2026-10-14', user_id: 1 };
  await withSchedule({
    types: [shiftTypeRow()],
    answers: { '/schedule/entries': { data: { entries: [], warnings: [warning] } } },
  }, async (page) => {
    const index = await import('../public/pages/schedule/index.ts');
    for (const view of ['overview', 'shifts', 'patterns', 'statistics']) {
      if (view !== 'overview') {
        await index.update({ path: `/schedule/${view}` });
        await settle(20);
      }
      assert.equal(activeTab(page.container), view);
      const slot = at(page.container, '.schedule-today-slot');
      assert.equal(slot.children.length, 1, `${view}: nur die Warnung`);
      assert.ok(slot.firstElementChild.matches('.schedule-warnings[role="status"]'), `${view}: die Warnung`);
      assert.match(slot.textContent, /schedule\.overlapWarning/);
    }
  });
});

// Ersatz fuer den Negativ-Leser "keine Heute-Zeile" (R24 G1-Schichtplan-P2-2):
// ein Scan ueber das gezeichnete DOM jedes Reiters, mit Eintraegen fuer heute.
test('kein Reiter zeichnet die alte Heute-Zeile', async () => {
  // Ein echter Eintrag fuer heute (date_key und source wie types.ts), damit
  // der Scan "heute belegt" misst und nicht "leer".
  const today = { date_key: '2026-10-14', user_id: 1, source: 'pattern', shift_type: shiftTypeRow() };
  for (const view of ['overview', 'shifts', 'patterns', 'statistics']) {
    await withSchedule({
      types: [shiftTypeRow()], path: `/schedule/${view}`,
      answers: { ...PLAN, '/schedule/entries': { data: { entries: [today], warnings: [] } } },
    }, async (page) => {
      if (view === 'overview') assert.equal(page.container.querySelectorAll('.schedule-day-column [data-date="2026-10-14"] .schedule-overview__block, .schedule-overview__day[data-date="2026-10-14"] .schedule-overview__block').length, 1, 'heute ist belegt und gezeichnet');
      const old = [...page.container.querySelectorAll('*')]
        .flatMap((el) => [...el.classList].filter((name) => /^schedule-today(__|$)/.test(name)));
      assert.deepEqual(old, [], `${view}: keine Heute-Zeile`);
      assert.equal(at(page.container, '.schedule-today-slot').children.length, 0, `${view}: ohne Warnung ist der Slot leer`);
    });
  }
});

// R19 + Re-Kritik 2026-10-17: ein Ladefehler (429) wirft nicht in den Router.
// Titel und Reiter bleiben stehen, der Fehler steht im Panel mit Wiederholen,
// und ein Reiterwechsel danach rendert die Seite ganz neu (update() == false).
test('ein Ladefehler bleibt im Panel unter Titel und Reitern, ein Reiterwechsel laedt neu', async () => {
  let failures = 1;
  const tooMany = () => {
    if (failures-- <= 0) return { data: [shiftTypeRow()] };
    const err = /** @type {Error & { status?: number }} */ (new Error('Too many requests')); err.status = 429; throw err;
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts', answers: { '/schedule/shift-types': tooMany } }, async (page) => {
    await assert.doesNotReject(page.rendered, 'render wirft nicht');
    at(page.container, '.schedule-toolbar .page-toolbar__title');
    assert.equal(tabsOf(page.container).length, 4, 'alle vier Reiter');
    assert.equal(activeTab(page.container), 'shifts', 'der Reiter der Adresse ist markiert');
    const body = at(page.container, '.schedule-body');
    assert.match(body.textContent, /common\.errorOccurred/);
    const index = await import('../public/pages/schedule/index.ts');
    assert.equal(await index.update({ path: '/schedule/patterns' }), false);
    const retry = [...body.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'common.retry');
    assert.equal(retry.length, 1, 'genau ein Wiederholen');
    const before = page.asked.filter((p) => p === '/schedule/shift-types').length;
    retry[0].click();
    await settle(30);
    assert.equal(page.asked.filter((p) => p === '/schedule/shift-types').length, before + 1, 'Wiederholen laedt einmal neu');
    assert.ok(Boolean(page.container.querySelector('.schedule-library--shifts .row-carrier')), 'danach steht die Seite');
  });
});

// Der FAB folgt dem Reiter: Aktion und Nomen je Reiter (R23 D14), versteckt
// nur auf der Auswertung und fuer ein Mitglied mit Leserecht.
test('der FAB nennt je Reiter seine Aktion und fehlt nur in der Auswertung und bei Leserecht', async () => {
  /** @param {any} page */
  const fab = (page) => {
    const el = at(page.container, '#schedule-fab');
    return { label: el.getAttribute('aria-label'), noun: el.dataset.dockLabel, hidden: Boolean(el.hidden) };
  };
  const expect = {
    shifts: { label: 'schedule.createShiftType', noun: 'newLabel.scheduleShiftType', hidden: false },
    patterns: { label: 'schedule.addPlan', noun: 'newLabel.schedulePlan', hidden: false },
    overview: { label: 'schedule.addPlan', noun: 'newLabel.schedulePlan', hidden: false },
    statistics: { hidden: true },
  };
  for (const [view, want] of Object.entries(expect)) {
    await withSchedule({ types: [shiftTypeRow()], path: `/schedule/${view}` }, async (page) => {
      const got = fab(page);
      if (want.hidden) assert.equal(got.hidden, true, `${view}: versteckt`);
      else assert.deepEqual(got, want, view);
    });
  }
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts', access: 'read' }, async (page) => {
    assert.equal(fab(page).hidden, true, 'Leserecht: kein Anlegen');
  });
});

// ------------------------------------------------------------------
// Auswertung
// ------------------------------------------------------------------

/** @param {Record<string, unknown>} over */
const statType = (over) => ({ id: 2, name: 'Nacht', short_code: 'N', color: '#123456', start_time: '22:00', end_time: '06:00', ...over });
const NIGHT = { date_key: '2026-10-02', user_id: 1, source: 'extra', extra_id: 1, shift_type: statType({}) };
const FULL_DAY = { date_key: '2026-10-03', user_id: 1, source: 'extra', extra_id: 2, shift_type: statType({ id: 3, name: 'Voll', short_code: 'V', start_time: '07:00', end_time: '07:00' }) };
const FREE = { date_key: '2026-10-05', user_id: 1, source: 'override', override_id: 9, shift_type: null };
/** Die Anfragen der Auswertung (mit user_id), ohne die Tagesladung der Seite. @param {any} page */
const statAsks = (page) => page.asked.filter((/** @type {string} */ p) => p.startsWith('/schedule/entries?') && p.includes('&user_id='));
/** @param {any} page */
const statText = (page) => at(page.container, '.schedule-statistics').textContent.replace(/\s+/g, ' ');

// Die Auswertung rechnet aus den berechneten Eintraegen des Zeitraums: eine
// Nachtschicht zaehlt ueber Mitternacht (22-06 = 8 h), eine 24-Stunden-Schicht
// (07-07) voll. Freie Tage stehen in der Notiz, nicht als eigener Balken.
test('die Auswertung zaehlt Nacht- und 24-Stunden-Schichten voll, freie Tage nur in der Notiz', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('&user_id=') ? [NIGHT, FULL_DAY, FREE] : [], warnings: [] } }) } }, async (page) => {
    assert.deepEqual(statAsks(page), ['/schedule/entries?from=2026-10-01&to=2026-10-31&user_id=1'], 'der laufende Monat der eigenen Person');
    const text = statText(page);
    assert.match(text, /schedule\.hoursValue\{"value":"32"\}/, '8 h + 24 h');
    assert.match(text, /schedule\.freeDaysCount\{"count":1\}/, 'der freie Tag in der Notiz');
    const bars = [...page.container.querySelectorAll('.schedule-stat-row__name')].map((n) => n.textContent.trim());
    assert.deepEqual([...new Set(bars)], ['N · Nacht', 'V · Voll'], 'Balken nur fuer Schichten');
    assert.ok(Boolean(page.container.querySelector('[data-action="print-statistics"]')), 'mit Ergebnis druckbar');
  });
});

// S-24 / R14: Wochenstunden und Schalter sind eigene Einstellungen der Person (GET /schedule/preferences).
// Ausgeschaltet rechnet die Auswertung keine Ueberstunden, die Zahlen darunter bleiben.
test('die Ueberstunden-Karte folgt den eigenen Wochenstunden und verschwindet mit dem Schalter', async () => {
  for (const [preferences, card] of /** @type {Array<[object, boolean]>} */ ([
    [{ weeklyHours: 10, overtimeEnabled: true }, true], [{ weeklyHours: 10, overtimeEnabled: false }, false], [{ weeklyHours: 48, overtimeEnabled: true }, false],
  ])) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/preferences': { data: { reminderOffsetMinutes: null, ...preferences } }, '/schedule/entries': { data: { entries: [NIGHT, FULL_DAY], warnings: [] } } } }, async (page) => {
      assert.ok(page.asked.includes('/schedule/preferences'));
      assert.equal(statText(page).includes('schedule.overtimeNote'), card, JSON.stringify(preferences));
      assert.match(statText(page), /schedule\.hoursValue\{"value":"32"\}/, 'die Summe steht immer');
    });
  }
});

// S-13: die Personwahl der Auswertung zeigt einem Mitglied nur sich selbst,
// einem Admin alle; ein Wechsel der Person rechnet sofort neu (R19, kein
// Anwenden-Knopf).
test('die Personwahl der Auswertung: Mitglied nur sich, Admin alle, ein Wechsel rechnet neu', async () => {
  const people = [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'Bea' }];
  const users = { '/auth/users': { data: people }, '/schedule/household-members': { data: people } };
  for (const [role, options] of /** @type {Array<[string, string[]]>} */ ([['member', ['1']], ['admin', ['1', '2']]])) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', user: { id: 1, role }, answers: users }, async (page) => {
      const select = at(page.container, '.schedule-statistics select[name="user_id"]');
      assert.deepEqual([...select.querySelectorAll('option')].map((/** @type {any} */ o) => o.value), options, role);
      if (role !== 'admin') return;
      assert.equal(page.container.querySelectorAll('.schedule-statistics button[type="submit"]').length, 0, 'kein Anwenden-Knopf');
      select.value = '2';
      select.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
      await settle(30);
      assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-10-01&to=2026-10-31&user_id=2');
    });
  }
});

// Der Zeitraum: Monate oder ein eigener Bereich mit Von/Bis (die Woerter der
// Bereiche, nicht "gueltig ab" der Muster). Ein verkehrter oder leerer Bereich
// ist kein Verbindungsfehler (S-06): keine Anfrage, nur der Hinweis. Segment und
// schmales Auswahlfeld wechseln ueber denselben Weg (R9 M11).
test('der Zeitraum der Auswertung: Monate, eigener Bereich, ein verkehrter Bereich fragt nicht', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics' }, async (page) => {
    await page.tap('[data-action="statistics-range"][data-range="custom"]');
    await settle(30);
    const form = at(page.container, 'form[data-form="statistics"]');
    const labels = [...form.querySelectorAll('.form-field label, .form-field .form-label')].map((/** @type {any} */ l) => l.textContent.trim());
    assert.ok(labels.includes('schedule.rangeFrom') && labels.includes('schedule.rangeTo'), `Von/Bis der Bereiche: ${labels}`);
    for (const name of ['from', 'to']) assert.ok(at(form, `yuvomi-datepicker[name="${name}"]`).hasAttribute('required'), `${name} ist Pflicht`);
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-10-14&to=2026-10-14&user_id=1');
    const before = statAsks(page).length;
    for (const [name, value] of [['to', '2026-10-25'], ['from', '2026-10-28']]) {
      const field = at(page.container, `form[data-form="statistics"] [name="${name}"]`);
      field.value = value;
      field.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
      await settle(30);
    }
    assert.equal(statAsks(page).length, before + 1, 'nur der gueltige Bereich fragt, der verkehrte nicht');
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-10-14&to=2026-10-25&user_id=1');
    assert.match(statText(page), /schedule\.invalidRange/);
    assert.equal(page.container.querySelectorAll('[data-action="retry-statistics"]').length, 0, 'kein Fehlerzustand');

    const select = at(page.container, '.schedule-stat-range__select');
    select.value = 'months';
    select.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
    await settle(30);
    assert.ok(Boolean(page.container.querySelector('form[data-form="statistics"] [name="month_from"]')), 'das schmale Feld schaltet auf Monate');
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-10-01&to=2026-10-31&user_id=1');
  });
});

// Ein Wechsel des Zeitraums ueberholt eine noch laufende Anfrage: deren
// Antwort zeichnet nicht die alten Zahlen unter den neuen Zeitraum. Ein
// Fehler vom vorigen Zeitraum ueberlebt den Wechsel nicht (S-06/S-14).
test('ein Zeitraumwechsel ueberholt die laufende Anfrage und raeumt einen alten Fehler', async () => {
  const slow = deferred();
  let first = true;
  const entries = (/** @type {string} */ p) => {
    if (!p.includes('&user_id=')) return { data: { entries: [], warnings: [] } };
    if (first) { first = false; return slow.promise; }
    return { data: { entries: [], warnings: [] } };
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': entries }, waitForRender: false }, async (page) => {
    await settle(30);
    const loading = at(page.container, '.schedule-statistics .schedule-stat-loading');
    assert.equal(loading.getAttribute('role'), 'status', 'waehrend der Anfrage ein Ladezustand');
    assert.deepEqual([...page.container.querySelectorAll('.segmented.schedule-stat-range__choices [data-action="statistics-range"]')].map((b) => b.dataset.range), ['current', 'months', 'custom'], 'das Segment der Zeitraeume');
    await page.tap('[data-action="statistics-range"][data-range="custom"]');
    await settle(30);
    slow.resolve({ data: { entries: [NIGHT], warnings: [] } });
    await settle(30);
    assert.doesNotMatch(statText(page), /N · Nacht/, 'die alte Antwort zeichnet nicht');
  });
  let fail = true;
  const failing = (/** @type {string} */ p) => {
    if (p.includes('&user_id=') && fail) { fail = false; throw Object.assign(new Error('boom'), { status: 500 }); }
    return { data: { entries: [], warnings: [] } };
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': failing } }, async (page) => {
    assert.ok(Boolean(page.container.querySelector('[data-action="retry-statistics"]')), 'der Fehlerzustand');
    await page.tap('[data-action="statistics-range"][data-range="months"]');
    await settle(30);
    assert.equal(page.container.querySelectorAll('[data-action="retry-statistics"]').length, 0, 'nach dem Wechsel kein alter Fehler');
  });
});

// R19: ein leerer Zeitraum ist EIN Leerzustand, keine Null-Kacheln und keine
// leeren Karten; gedruckt wird nur ein Ergebnis, ueber den Druck des Browsers.
test('ein leerer Zeitraum ist ein Leerzustand; nur ein Ergebnis ist druckbar', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics' }, async (page) => {
    const stats = at(page.container, '.schedule-statistics');
    assert.ok(Boolean(stats.querySelector('.empty-state')), 'leer: ein Leerzustand');
    assert.equal(stats.querySelectorAll('.schedule-stat-metrics, .schedule-stat-card, .metric-card').length, 0, 'leer: keine Kacheln und Karten (Scan)');
    assert.equal(stats.querySelectorAll('[data-action="print-statistics"]').length, 0, 'leer: nichts zu drucken');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('&user_id=') ? [NIGHT] : [], warnings: [] } }) } }, async (page) => {
    let printed = 0;
    /** @type {any} */ (page.stage.window).print = () => { printed += 1; };
    assert.ok(Boolean(page.container.querySelector('.schedule-statistics .schedule-stat-metrics')), 'mit Ergebnis die Kacheln');
    await page.tap('[data-action="print-statistics"]');
    assert.equal(printed, 1, 'der Druck des Browsers');
  });
});

// R9 M11: das schmale Auswahlfeld des Zeitraums bietet dieselben Zeitraeume
// wie das Segment, mit eigenem Namen (es hat kein sichtbares Etikett).
test('das schmale Auswahlfeld des Zeitraums bietet dieselben Zeitraeume wie das Segment', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics' }, async (page) => {
    const segment = [...page.container.querySelectorAll('.schedule-stat-range__choices [data-action="statistics-range"]')].map((b) => [b.dataset.range, b.textContent.trim()]);
    const select = at(page.container, '.schedule-stat-range__select');
    assert.deepEqual([...select.querySelectorAll('option')].map((/** @type {any} */ o) => [o.value, o.textContent.trim()]), segment);
    assert.equal(select.getAttribute('aria-label'), 'schedule.statisticsRange');
    assert.equal(select.value, 'current');
    await page.tap('[data-action="statistics-range"][data-range="months"]');
    await settle(30);
    assert.equal(at(page.container, '.schedule-stat-range__select').value, 'months', 'das Feld folgt dem Segment');
  });
});

// ------------------------------------------------------------------
// Bibliothek: Leerzustaende, Scrollstand, Etiketten, Vorlagen
// ------------------------------------------------------------------

// Alle Abschnitte der Bibliothek sagen "leer" mit derselben Komponente
// (emptyStateHTML), nie als nackter Absatz.
test('jeder leere Abschnitt der Bibliothek spricht mit dem geteilten Leerzustand', async () => {
  /** @param {any} page @param {string} selector */
  const emptyOf = (page, selector) => {
    const section = at(page.container, selector);
    assert.ok(Boolean(section.querySelector('.empty-state')), `${selector}: ein Leerzustand`);
    assert.equal([...section.children].filter((/** @type {any} */ c) => c.tagName === 'P').length, 0, `${selector}: kein nackter Absatz (Scan)`);
    // R18: EIN voller Leerzustand je Seite. Ausnahmen und Zusatzschichten stehen unter ihm und sprechen kompakt.
    const compact = !selector.endsWith('--patterns');
    assert.equal(Boolean(section.querySelector('.empty-state--compact')), compact, `${selector}: kompakt`);
    assert.equal(Boolean(section.querySelector('.empty-state__title, .empty-state__icon')), !compact, `${selector}: Titel und Zeichen`);
  };
  await withSchedule({ types: [], path: '/schedule/shifts' }, async (page) => {
    assert.ok(Boolean(page.container.querySelector('.schedule-body .empty-state')), 'Schichtarten leer');
  });
  const freeDay = { user_id: 1, date_key: '2026-10-20', shift_type_id: null, note: '', field_values: {} };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns' }, async (page) => {
    for (const section of ['patterns', 'overrides', 'extras']) emptyOf(page, `.schedule-library--${section}`);
  });
  await withSchedule({ types: [], path: '/schedule/patterns', answers: { '/schedule/overrides': { data: [freeDay] } } }, async (page) => {
    emptyOf(page, '.schedule-library--extras');
  });
});

// Ein Neuaufbau desselben Reiters (etwa nach einem Schreiben) haelt den
// Scrollstand seines Ports; ein anderer Reiter beginnt oben. Die Seite selbst
// rollt nicht mehr, nur der Port des Reiters.
test('ein Neuaufbau desselben Reiters haelt seinen Scrollstand, ein anderer Reiter beginnt oben', async () => {
  await withSchedule({ types: [shiftTypeRow(), shiftTypeRow({ id: 2, name: 'Spaet', short_code: 'S' })], path: '/schedule/shifts' }, async (page) => {
    const before = at(page.container, '.schedule-body .page-scrollport');
    before.scrollTop = 120;
    before.scrollLeft = 8;
    await page.tap('[data-action="delete-shift"]');
    await settle(30);
    const after = at(page.container, '.schedule-body .page-scrollport');
    assert.ok(after !== before, 'der Port ist neu gebaut');
    assert.deepEqual([after.scrollTop, after.scrollLeft], [120, 8], 'derselbe Reiter: derselbe Stand');
    assert.equal(at(page.doc, '#main-content').scrollTop ?? 0, 0, 'die Seite selbst rollt nicht, nur der Port');
    after.scrollTop = 200;
    await (await import('../public/pages/schedule/index.ts')).update({ path: '/schedule/patterns' });
    await settle(30);
    assert.equal(at(page.container, '.schedule-body .page-scrollport').scrollTop, 0, 'ein anderer Reiter beginnt oben');
  });
});

// Die Sektion der Schichtarten ist auf dem Desktop ein Raster aus zwei
// Spalten; alles ausser den Karten spannt ueber beide (schedule.css). Welche
// Kinder die Seite direkt in die Sektion stellt, steht hier - test-schedule-cascade.js
// prueft, dass genau diese Klassen die Spannregel tragen.
test('die Sektion der Schichtarten stellt nur Kopf, Leerzustand, Liste und weitere Vorlagen direkt hinein', async () => {
  for (const [types, want] of /** @type {const} */ ([[[], ['schedule-library__head', 'empty-state']], [[shiftTypeRow()], ['schedule-library__head', 'row-carrier', 'schedule-quickstart-actions--more']]])) {
    await withSchedule({ types: [...types], path: '/schedule/shifts' }, async (page) => {
      const section = at(page.container, '.schedule-library--shifts');
      const kids = [...section.children].map((c) => String(c.getAttribute('class')).split(/\s+/).filter((k) => want.includes(/** @type {any} */ (k))).join(' '));
      assert.deepEqual(kids, [...want]);
    });
  }
});

// R22 D5: das Etikett einer Schicht kommt aus EINER Regel - ein Kuerzel, das
// den Namen nur wiederholt (24 vor "24-Stunden-Schicht", 1 vor "1. Stunde",
// "n" vor "n"), faellt weg; ein Buchstabe vor einem Wort bleibt. Gemessen an
// der Uebersicht und an den Zeilen der Schichtarten.
test('das Etikett einer Schicht doppelt den Namen nicht, auf jedem Reiter', async () => {
  /** @param {number} id @param {string} short_code @param {string} name */
  const type = (id, short_code, name) => shiftTypeRow({ id, short_code, name, start_time: '10:00', end_time: '12:00' });
  const types = [type(1, '24', '24-Stunden-Schicht'), type(2, '1', '1. Stunde'), type(3, 'F', 'Frühschicht'), type(4, 'N', 'n')];
  const expected = ['24-Stunden-Schicht', '1. Stunde', 'F · Frühschicht', 'n'];
  const entries = types.map((shift_type, i) => ({ date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: i + 1, shift_type }));
  await withSchedule({ types, path: '/schedule/overview', answers: { ...PLAN, '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('to=2026-10-18') ? entries : [], warnings: [] } }) } }, async (page) => {
    const titles = [...page.container.querySelectorAll('.schedule-overview__block-title')].map((n) => n.textContent.trim());
    assert.deepEqual([...titles].sort(), [...expected].sort(), 'die Bloecke der Uebersicht');
  });
  await withSchedule({ types, path: '/schedule/shifts' }, async (page) => {
    const names = [...page.container.querySelectorAll('.schedule-body .list-row__name')].map((n) => n.textContent.trim());
    assert.deepEqual([...names].sort(), [...expected].sort(), 'die Zeilen der Schichtarten');
  });
});

// P9 / R20: der Schnellstart legt jede Vorlage in einer Farbe der geteilten
// Nutzerpalette an (keine in der Stimme der Marke) und mit dem Kurzcode der
// Sprache; dieselbe Vorlage im Anlege-Dialog fuellt dieselben Werte. Eine neue
// Schichtart ohne Vorlage startet auf der Palettenvorgabe.
test('Vorlagen kommen in Palettenfarben und mit dem Kurzcode der Sprache, im Schnellstart wie im Dialog', async () => {
  const { USER_COLORS, USER_COLOR_DEFAULT } = await import('../public/utils/color.ts');
  const palette = new Set(USER_COLORS.map((hex) => hex.toUpperCase()));
  const g = /** @type {any} */ (globalThis);
  const saved = g.__tDict;
  g.__tDict = { 'schedule.presetCodes.early': 'F', 'schedule.presetCodes.sick': 'K' };
  try {
    /** @type {Record<string, any>} */
    const quick = {};
    for (const template of ['work', 'school', 'university']) {
      await withSchedule({ path: '/schedule/shifts' }, async (page) => {
        await page.tap(`[data-action="quick-start-shifts"][data-template="${template}"]`);
        for (const [, , body] of page.bodies) quick[/** @type {any} */ (body).name] = body;
      });
    }
    const colors = Object.values(quick).map((b) => String(b.color).toUpperCase());
    const { PRESET_TEMPLATES } = await import('../public/pages/schedule/presets.ts');
    const keys = new Set(Object.values(PRESET_TEMPLATES).flat().map((preset) => preset.key));
    assert.equal(colors.length, keys.size, 'jede Vorlage genau einmal');
    for (const hex of colors) {
      assert.ok(palette.has(hex), `${hex} steht in USER_COLORS`);
      assert.ok(!['#6C3AED', '#7C3AED'].includes(hex), `${hex} ist nicht die Stimme`);
    }
    assert.deepEqual([quick['schedule.presets.early'].short_code, quick['schedule.presets.sick'].short_code, quick['schedule.presets.period1'].short_code], ['F', 'K', '1'], 'der Kurzcode der Sprache, Ziffern bleiben');
    await withSchedule({ types: [shiftTypeRow({ id: 9, name: 'Eigen', short_code: 'X' })], path: '/schedule/shifts' }, async (page) => {
      await page.tap('#schedule-fab');
      const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
      assert.equal(String(form.querySelector('[name="color"]').value).toUpperCase(), USER_COLOR_DEFAULT.toUpperCase(), 'ohne Vorlage die Palettenvorgabe');
      for (const key of ['early', 'sick']) {
        const select = form.querySelector('select[name="shift_preset"]');
        select.value = key;
        select.dispatchEvent(new g.Event('change', { bubbles: true }));
        await settle(5);
        const body = quick[`schedule.presets.${key}`];
        assert.deepEqual([form.querySelector('[name="short_code"]').value, String(form.querySelector('[name="color"]').value).toUpperCase(), form.querySelector('[name="icon"]').value],
          [body.short_code, String(body.color).toUpperCase(), body.icon], `${key}: der Dialog fuellt dieselben Werte wie der Schnellstart`);
      }
    });
  } finally {
    g.__tDict = saved;
  }
});

// R22 D6 / R24 S7b: das Raster der Uebersicht steht beim Oeffnen auf der
// laufenden Stunde (der Morgen beginnt mit der ersten Schicht, wie im
// Kalender) und waagerecht auf heute - gerollt wird nur sein eigener Port.
// Blaettern behaelt den Stand, "Heute" richtet neu aus. Die Geometrie gibt der
// Fall vor: 56px je Stunde, 13 sichtbare Stunden, Achse 64px, Tage 130px.
const HOUR = 56;
/** Das naechste Bild der Buehne: was die Seite davor per requestAnimationFrame bestellt hat, ist danach gelaufen. */
const nextFrame = () => new Promise((resolve) => { requestAnimationFrame(resolve); });
const WEEK = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
/** @param {any} el */
const overviewGeometry = (el) => {
  const cls = String(el.getAttribute?.('class') ?? '');
  // Wie im Browser wandert der Inhalt mit dem Stand des Ports, senkrecht wie waagerecht.
  const port = el.closest?.('.schedule-overview__scroll');
  const up = port?.scrollTop ?? 0;
  if (cls.includes('schedule-overview__scroll')) return { left: 0, top: 0, width: 400, height: 13 * HOUR, scrollHeight: 24 * HOUR, scrollWidth: 64 + 7 * 130 };
  if (cls.includes('schedule-overview__grid')) return { left: 0, top: -up, width: 64 + 7 * 130, height: 24 * HOUR };
  if (cls.includes('schedule-overview__times')) return { left: 0, top: -up, width: 64, height: 24 * HOUR };
  if (cls.split(/\s+/).includes('schedule-overview__day')) return { left: 64 + WEEK.indexOf(el.getAttribute('data-date')) * 130 - (port?.scrollLeft ?? 0), top: -up, width: 130, height: 24 * HOUR };
  if (cls.split(/\s+/).includes('schedule-overview__block')) return { left: 0, top: 6 * HOUR - up, width: 130, height: 8 * HOUR };
  return null;
};
test('die Uebersicht oeffnet auf der laufenden Stunde und auf heute; Blaettern behaelt den Stand, Heute richtet neu aus', async () => {
  const early = { date_key: '2026-10-15', user_id: 1, source: 'pattern', shift_type: shiftTypeRow({ start_time: '06:00', end_time: '14:00' }) };
  const answers = { ...PLAN, '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('to=2026-10-18') ? [early] : [], warnings: [] } }) };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', rect: overviewGeometry, answers }, async (page) => {
    /** @returns {any} */
    const port = () => at(page.container, '.schedule-overview__scroll');
    assert.equal(port().scrollTop, 6 * HOUR, 'die Fruehschicht um 06:00 steht ganz im Bild');
    assert.equal(port().scrollLeft, 2 * 130, 'heute (Mittwoch) gleich hinter der Achse');
    assert.equal(at(page.container, '.schedule-overview__head').scrollLeft, 2 * 130, 'die Tageskoepfe mit');
    assert.equal(at(page.doc, '#main-content').scrollTop ?? 0, 0, 'nur der Port rollt (Scan)');
    // Der Kopf ist der des Kalenders (utils/time-grid.ts): sieben Tageskoepfe,
    // heute als aktuelles Datum im Heute-Kreis.
    const heads = [...page.container.querySelectorAll('.schedule-overview__head .week-view__day-header')];
    assert.equal(heads.length, 7);
    const today = heads.filter((h) => h.getAttribute('aria-current') === 'date');
    assert.equal(today.length, 1);
    assert.equal(today[0].querySelector('.week-view__day-num--today')?.textContent.trim(), '14');
    port().scrollTop = 3 * HOUR;
    await page.tap('[data-action="overview-week"][data-direction="next"]');
    await settle(30);
    assert.equal(port().scrollTop, 3 * HOUR, 'Blaettern behaelt die Stunde');
    // Beide stehen auf Montag, bevor "Heute" ausrichtet: so kommt der Stand des
    // Kopfs nur aus der Ausrichtung, nicht aus dem gehaltenen Stand davor.
    const head = () => at(page.container, '.schedule-overview__head');
    port().scrollLeft = 0;
    head().scrollLeft = 0;
    await page.tap('[data-action="overview-week"][data-direction="today"]');
    await settle(30);
    assert.equal(port().scrollTop, 6 * HOUR, 'Heute richtet neu aus');
    assert.deepEqual([port().scrollLeft, head().scrollLeft], [2 * 130, 2 * 130], 'Port und Tageskoepfe stehen wieder auf heute');
    // Danach rollen beide gemeinsam, gleich wo der Finger liegt.
    for (const [from, to, left] of /** @type {Array<[() => any, () => any, number]>} */ ([[port, head, 390], [head, port, 130]])) {
      from().scrollLeft = left;
      from().dispatchEvent(new (/** @type {any} */ (globalThis).Event)('scroll'));
      assert.equal(to().scrollLeft, left, 'das Gegenstueck folgt');
      // Das Gegenstueck meldet sein eigenes Rollen im selben Bild: wer fuehrt, bleibt stehen.
      to().scrollLeft = left - 1;
      to().dispatchEvent(new (/** @type {any} */ (globalThis).Event)('scroll'));
      assert.equal(from().scrollLeft, left, 'das Echo rollt nicht zurueck');
      await nextFrame();
    }
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', rect: overviewGeometry, answers: PLAN }, async (page) => {
    assert.equal(at(page.container, '.schedule-overview__scroll').scrollTop, 7 * HOUR, 'ohne Schicht beginnt der Morgen um 07:00 wie im Kalender');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', rect: overviewGeometry, answers: PLAN, now: '2026-10-14T22:30:00' }, async (page) => {
    assert.equal(at(page.container, '.schedule-overview__scroll').scrollTop, 10 * HOUR, 'abends steht die laufende Stunde unten im Bild (22 Uhr als letzte von 13)');
  });
});

// Stunde UND Tag kommen aus der Haushaltszone, nicht aus der Uhr des Geraets.
// Pago Pago (-11) und Kiritimati (+14) liegen 25 Stunden auseinander: kein
// Geraet kann mit beiden am selben Tag sein, der Fall haengt also nicht an der
// Zone des Testlaufs. 08:30 UTC ist dort 21:30 am 13. und 22:30 am 14.
test('die Ausrichtung folgt der Haushaltsuhr, nicht der Uhr des Geraets', async () => {
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  const { hourOffset } = await import('../public/utils/time-grid.ts');
  const saved = process.env.TZ;
  try {
    for (const device of ['UTC', 'Asia/Tokyo']) {
      process.env.TZ = device;
      for (const [zone, hour, dayIndex, dayNum] of /** @type {Array<[string, number, number, string]>} */ ([['Pacific/Pago_Pago', 21, 1, '13'], ['Pacific/Kiritimati', 22, 2, '14']])) {
        setDisplayTimeZone(zone);
        await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', rect: overviewGeometry, answers: PLAN, now: '2026-10-14T08:30:00Z' }, async (page) => {
          const port = at(page.container, '.schedule-overview__scroll');
          assert.equal(port.scrollTop, (hour - 12) * HOUR, `${zone} auf ${device}: die Stunde des Haushalts unten im Bild`);
          assert.equal(port.scrollLeft, dayIndex * 130, `${zone} auf ${device}: der Tag des Haushalts`);
          assert.equal(at(page.container, '.week-view__day-num--today').textContent.trim(), dayNum, `${zone} auf ${device}: der Heute-Kreis`);
          const lines = [...page.container.querySelectorAll('.week-view__now-line')];
          assert.deepEqual(lines.map((l) => [/** @type {any} */ (l.closest('.schedule-overview__day')).dataset.date, l.getAttribute('style')]),
            [[`2026-10-${dayNum}`, `top:${hourOffset(hour * 60 + 30)};`]], `${zone} auf ${device}: die Jetzt-Linie`);
        });
      }
    }
  } finally {
    setDisplayTimeZone(null);
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

// Der Reiterwechsel setzt den Stand seines Ports selbst und meldet das dem
// Router ('own-scroll'), der den Seitenport dann nicht noch einmal anfasst.
test('ein Reiterwechsel meldet dem Router den eigenen Scrollstand, derselbe Reiter nicht', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: PLAN }, async () => {
    const index = await import('../public/pages/schedule/index.ts');
    assert.equal(await index.update({ path: '/schedule/patterns' }), 'own-scroll');
    await settle(20);
    assert.equal(await index.update({ path: '/schedule/patterns' }), true);
  });
});

// #2440/#2443: `--period-inline` stellt den Zeitraum neben den Titel. Beim Schichtplan stehen dort drei Werkzeuge -
// unter 768px nimmt er deshalb eine eigene Zeile, darueber teilt er sie mit dem Titel.
test('der Zeitraum steht unter 768px in seiner eigenen Zeile, darueber neben dem Titel', async () => {
  const css = stylesheet('../public/styles/schedule.css', "@import url('/styles/layout.css');\n@import url('/styles/schedule.css');");
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: PLAN }, (page) => {
    const nav = at(page.container, '.schedule-nav');
    const basis = (/** @type {typeof PHONE} */ env) => css.value(nav, 'flex-basis', { env, state: hasState() });
    for (const env of [PHONE, fenster(DESKTOP, { width: 767 })]) assert.equal(basis(env), '100%', `bei ${env.viewport}px eine eigene Zeile`);
    assert.equal(css.value(nav, 'flex-grow', { env: fenster(DESKTOP, { width: 768 }), state: hasState() }), '0', 'neben dem Titel nimmt er nur, was er braucht (--period-inline)');
    for (const env of [fenster(DESKTOP, { width: 768 }), DESKTOP]) assert.notEqual(basis(env), '100%', `bei ${env.viewport}px neben dem Titel`);
  });
});

// R24 S7b / R16 / R22: der Kopf der Seite traegt Titel, den Center-Slot und
// die Reiter; auf der Uebersicht stehen im Slot Zeitraum (zurueck, Wert, vor,
// dahinter Heute), das Segment Woche/Tag und die Personenwahl - auf jedem
// anderen Reiter bleibt der Slot leer (CSS `.schedule-nav:empty`). Die Pfeile
// nennen ihr Objekt, die Pfeiltasten blaettern am Slot.
test('der Kopf traegt den Zeitraum der Uebersicht im Slot, mit Segment, Personenwahl und Pfeiltasten', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: PLAN }, async (page) => {
    const g = /** @type {any} */ (globalThis);
    const root = at(page.container, '.schedule-page');
    assert.ok(!root.classList.contains('page-measure--narrow'), 'die volle Modulbreite');
    const header = at(page.container, 'header.page-toolbar.schedule-toolbar');
    assert.ok(header.classList.contains('page-toolbar--period') && header.classList.contains('page-toolbar--wrap'), 'der Kopf der App mit Zeitraum');
    assert.deepEqual([...header.children].slice(0, 2).map((c) => c.getAttribute('class')), ['page-toolbar__title', 'page-toolbar__center schedule-nav']);
    /** @returns {any} */
    const nav = () => at(page.container, '.schedule-nav');
    const parts = (/** @type {any} */ el) => [...el.children].map((c) => c.getAttribute('class').split(' ').find((/** @type {string} */ k) => k.startsWith('schedule-overview__')));
    assert.deepEqual([parts(nav()), parts(at(nav(), '.schedule-overview__tools'))],
      [['schedule-overview__stepper', 'schedule-overview__tools'], ['schedule-overview__mode', 'schedule-overview__people']]);
    const mode = at(nav(), '.schedule-overview__mode');
    assert.ok(mode.classList.contains('segmented'), 'das geteilte Segment');
    assert.deepEqual([...mode.querySelectorAll('button')].map((b) => b.classList.contains('segmented__item')), [true, true]);
    assert.equal(page.container.querySelectorAll('.schedule-reminder-settings, .schedule-overview__dock').length, 0, 'Uebersicht: keine Andockzeile im Inhalt (Scan)');
    /** @returns {string[]} */
    const order = () => [...nav().querySelectorAll('.schedule-overview__stepper button, .schedule-overview__stepper .period-stepper__value')].map((n) => n.getAttribute('data-direction') ?? 'value');
    assert.deepEqual(order(), ['prev', 'value', 'next', 'today'], 'zurueck, Wert, vor, dahinter Heute');
    const label = (/** @type {string} */ dir) => nav().querySelector(`[data-direction="${dir}"]`).getAttribute('aria-label');
    assert.deepEqual([label('prev'), label('next')], ['calendar.prevWeek', 'calendar.nextWeek'], 'die Pfeile nennen die Woche');
    assert.ok(nav().querySelector('[data-direction="today"]').hasAttribute('inert'), 'Heute ruht, solange heute zu sehen ist');
    // Pfeiltaste am Slot: blaettert wie der Knopf.
    const key = new g.Event('keydown', { bubbles: true, cancelable: true });
    Object.assign(key, { key: 'ArrowRight' });
    nav().querySelector('[data-direction="prev"]').dispatchEvent(key);
    await settle(30);
    assert.ok(page.asked.some((/** @type {string} */ p) => p.includes('from=2026-10-18')), 'die Pfeiltaste blaettert vor');
    assert.ok(!nav().querySelector('[data-direction="today"]').hasAttribute('inert'), 'ausserhalb von heute ist Heute bereit');
    await page.tap('[data-action="overview-view-mode"][data-mode="day"]');
    await settle(30);
    const pressed = [...nav().querySelectorAll('[data-action="overview-view-mode"]')].map((b) => `${b.dataset.mode}:${b.getAttribute('aria-pressed')}`);
    assert.deepEqual(pressed, ['week:false', 'day:true'], 'Woche/Tag bleibt ein Segment');
    assert.deepEqual([label('prev'), label('next')], ['calendar.prevDay', 'calendar.nextDay'], 'die Pfeile nennen jetzt den Tag');
    const index = await import('../public/pages/schedule/index.ts');
    for (const path of ['/schedule/shifts', '/schedule/patterns', '/schedule/statistics']) {
      await index.update({ path });
      await settle(30);
      assert.equal(nav().children.length, 0, `${path}: der Slot bleibt leer`);
      // Scans: keine Einstellungen des Blatts, keine klebende Inhaltszeile.
      assert.equal(page.container.querySelectorAll('.schedule-reminder-settings, .schedule-overview__dock').length, 0, `${path}: nichts vom Einstellungsblatt, keine Andockzeile`);
    }
  });
});

/** Was per style-API (setProperty) unter `root` gesetzt ist, `root` eingeschlossen. @param {any} root @returns {string[]} */
const scriptedStyles = (root) => [root, ...root.querySelectorAll('*')].flatMap((n) => [...n.style.props].map(([k, v]) => `${n.getAttribute('class')} ${k}: ${v}`));

// Scans an der gezeichneten Woche: Spalten, Nachlauf, Klebekante und Titel
// stehen im CSS, nicht im Markup und nicht in einer Rechnung (P12: keine feste
// 220px-Spur; S7b: kein gemessener Nachlauf, keine Klebekante; R22-F: der
// Titel klebt per CSS). Der alte Weg schrieb ueber style.setProperty, beim
// Rollen: deshalb mit Geometrie, den Port mitten in einem Block gerollt.
test('die Woche traegt kein Layout aus Skript: keine feste Spur, kein Nachlauf, keine Klebekante, kein Titelstil', async () => {
  const entries = [{ date_key: '2026-10-14', user_id: 1, source: 'pattern', shift_type: shiftTypeRow({ start_time: '06:00', end_time: '14:00' }) }];
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', rect: overviewGeometry,
    computed: (/** @type {any} */ el) => (el?.classList?.contains('schedule-toolbar') ? { top: '-35px' } : {}),
    answers: { ...PLAN, '/schedule/entries': { data: { entries, warnings: [] } } } }, async (page) => {
    assert.equal(page.container.querySelectorAll('.schedule-overview__block').length, 1);
    const body = at(page.container, '.schedule-body');
    const inline = () => [...body.querySelectorAll('[style]')].map((n) => String(n.getAttribute('style')));
    const before = inline();
    assert.ok(before.length > 0, 'der Scan sieht Stile');
    assert.ok(!before.some((v) => /220px|minmax\(/.test(v)), `keine feste Spur: ${before.join(' | ')}`);
    assert.deepEqual(scriptedStyles(body), [], 'nach dem Aufbau setzt kein Skript einen Stil');
    const port = at(body, '.schedule-overview__scroll');
    // Was eine Titelrechnung am Block messen wuerde (der Fake-DOM kennt kein offsetTop).
    const block = at(body, '.schedule-overview__block');
    for (const part of block.children) part.offsetTop = 4;
    port.scrollTop = 9 * HOUR; // mitten in der Schicht von 06:00 bis 14:00
    const box = block.getBoundingClientRect();
    assert.ok(box.top < 0 && box.top + box.height > 0, 'der Block laeuft unter der Oberkante des Ports durch');
    port.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('scroll'));
    await nextFrame();
    assert.deepEqual(scriptedStyles(body), [], 'auch beim Rollen nicht');
    assert.deepEqual(inline(), before, 'und kein Stil im Markup aendert sich');
    // Der Nachlauf entstand nur beim Reiterwechsel mit angedocktem Kopf.
    at(page.container, '.schedule-toolbar').classList.add('is-docked');
    await (await import('../public/pages/schedule/index.ts')).update({ path: '/schedule/patterns' });
    await settle(30);
    assert.ok(Boolean(body.querySelector('.schedule-library--patterns')), 'die Planung steht');
    assert.deepEqual(scriptedStyles(body), [], 'auch der Reiterwechsel mit angedocktem Kopf setzt keinen Nachlauf');
  });
});

// R17/E1 + D3 / S-10: der Startreiter wird nur beim ALLERERSTEN Besuch aus
// der Datenlage entschieden; danach gilt die eigene Wahl der Person. Ein
// ausdruecklicher Tab-Link entscheidet ebenso endgueltig. Gemessen an einem
// zweiten Besuch auf demselben Modulzustand (revisit), wie der Router ihn macht.
test('der Startreiter wird einmal entschieden: ein spaeterer Besuch der Wurzel behaelt die Wahl', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: PLAN }, async (page) => {
    assert.equal(page.mod.activeView, 'patterns');
    await page.revisit('/schedule');
    assert.equal(page.mod.activeView, 'patterns', 'nach einem Tab-Link bleibt die Wurzel auf Planung, nicht auf dem Vergleich');
    assert.ok(Boolean(page.container.querySelector('.schedule-library--patterns')));
  });
  await withSchedule({ types: [], path: '/schedule' }, async (page) => {
    assert.equal(page.mod.activeView, 'shifts', 'leer startet die Wurzel auf Schichtarten');
    await page.revisit('/schedule', { types: [shiftTypeRow()] });
    assert.equal(page.mod.activeView, 'shifts', 'mit Schichtarten bleibt der zweite Besuch dort, statt neu nach der Datenlage zu waehlen');
    assert.ok(Boolean(page.container.querySelector('.schedule-library--shifts .row-carrier')), 'die neue Schichtart ist geladen');
  });
});

// Altlast 2 (test-old-browser-fallbacks Abschnitt 7): der Feiertagspunkt
// traegt var(--holi-color) - die Seite muss die Farbe des Feiertags dort
// inline setzen, sonst bliebe der Punkt farblos und der CSS-Pin gruen.
test('ein Feiertag traegt seine Farbe als --holi-color am eigenen Element', async () => {
  const holiday = { name: 'Tag X', color: '#16A34A', start_date: '2026-10-14', end_date: '2026-10-14' };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: { ...PLAN, '/calendar/holidays': { data: [holiday] } } }, async (page) => {
    const shown = [...page.container.querySelectorAll('.schedule-overview__holiday')];
    assert.equal(shown.length, 1);
    assert.match(String(shown[0].getAttribute('style')), /--holi-color:\s*#16A34A/);
    assert.equal(shown[0].textContent.trim(), 'Tag X');
  });
});

// ------------------------------------------------------------------
// Uebersicht
// ------------------------------------------------------------------

const PLAN = { '/schedule/patterns': { data: [{ id: 5, user_id: 1, name: 'W', cycle_length: 7, anchor_date: '2026-10-12', is_active: 1 }] }, '/schedule/patterns/5/days': { data: [] } };
const PEOPLE = [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'Bea' }];
/** Die Tage der gezeichneten Woche. @param {any} page */
const shownDays = (page) => [...page.container.querySelectorAll('.schedule-overview__day[data-date]')].map((d) => d.dataset.date);
/** Die Wochenanfragen (ohne die Tagesladung der Seite). @param {any} page */
const weekAsks = (page) => page.asked.filter((/** @type {string} */ p) => p.startsWith('/schedule/entries?') && !p.includes('&user_id=') && !/from=(\d{4}-\d\d-\d\d)&to=\1$/.test(p));

// R22 D6 / S-30: ein Block steht an seiner Uhrzeit auf derselben vollen Achse
// wie der Kalender (--cal-hour-height, keine zweite verdichtete Skala); eine
// Nachtschicht steht in zwei Haelften, die Fortsetzung nennt nur ihr Ende und
// zaehlt nicht als Beginn des Morgens; ohne Uhrzeit steht ein Eintrag ganztags.
test('die Uebersicht stellt Bloecke an ihre Uhrzeit, eine Nachtschicht in zwei Haelften', async () => {
  /** @param {Record<string, unknown>} over */
  const st = (over) => ({ id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', ...over });
  const at14 = (/** @type {number} */ id, /** @type {Record<string, unknown> | null} */ type) => ({ date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: id, shift_type: type });
  const entries = [
    at14(1, st({})),
    at14(2, st({ id: 2, name: 'Stunde', short_code: 'S', start_time: '08:00', end_time: '08:45' })),
    at14(3, st({ id: 3, name: 'Nacht', short_code: 'N', start_time: '22:00', end_time: '06:00' })),
    { date_key: '2026-10-15', user_id: 1, source: 'override', override_id: 4, shift_type: null },
    { date_key: '2026-10-16', user_id: 1, source: 'override', override_id: 5, shift_type: null },
  ];
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: { ...PLAN, '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('to=2026-10-18') ? entries : [], warnings: [] } }) } }, async (page) => {
    const blocks = (/** @type {string} */ key) => [...page.container.querySelectorAll(`.schedule-overview__block[data-schedule-key="${key}"]`)];
    const geo = (/** @type {any} */ b) => [b.getAttribute('style').match(/top:([^;]+);height:([^;]+);/)?.slice(1), b.getAttribute('data-start')];
    const hour = (/** @type {number} */ n) => `calc(var(--cal-hour-height) * ${n})`;
    assert.deepEqual(blocks('2026-10-14:1:extra:1').map(geo), [[[hour(6), `calc(${hour(8)} - 2px)`], '360']], '06-14 ab 06:00, acht Stunden, Beginn am Block');
    assert.deepEqual(blocks('2026-10-14:1:extra:2').map(geo), [[[hour(8), `calc(${hour(0.75)} - 2px)`], '480']], 'eine Schulstunde ist 45 Minuten hoch');
    const night = blocks('2026-10-14:1:extra:3');
    assert.deepEqual(night.map(geo), [[[hour(22), `calc(${hour(2)} - 2px)`], '1320'], [[hour(0), `calc(${hour(6)} - 2px)`], null]], 'zwei Haelften, die Fortsetzung ohne Beginn');
    assert.match(night[1].textContent, /schedule\.continuesUntil\{"time":"06:00"\}/, 'die Fortsetzung nennt nur ihr Ende');
    assert.doesNotMatch(night[1].textContent, /22:00/);
    assert.equal(blocks('2026-10-15:1:override:4').length, 0, 'unter der Fortsetzung einer Nachtschicht ist der Tag nicht frei');
    const free = blocks('2026-10-16:1:override:5');
    assert.equal(free.length, 1);
    assert.ok(free[0].classList.contains('schedule-overview__block--allday'), 'ohne Uhrzeit ganztags');
  });
});

// R17/E1: die Uebersicht oeffnet mit der eigenen Spur, solange niemand gewaehlt
// hat; eine gespeicherte Wahl gewinnt, und eine geleerte Wahl ist eine Wahl.
test('die Uebersicht oeffnet mit der eigenen Spur, ausser es wurde gewaehlt', async () => {
  const cases = /** @type {Array<[Array<[string, string]>, string[], string]>} */ ([
    [[], ['1'], 'nie gewaehlt: die eigene Spur'],
    [[['yuvomi:schedule:overview:people:1', '[2]']], ['2'], 'die gespeicherte Wahl gewinnt'],
    [[['yuvomi:schedule:overview:people:1', '[]']], [], 'geleert bleibt leer'],
  ]);
  for (const [local, lanes, label] of cases) {
    await withSchedule({ local, types: [shiftTypeRow()], path: '/schedule/overview', answers: { ...PLAN, '/schedule/household-members': { data: PEOPLE }, '/auth/users': { data: PEOPLE } } }, async (page) => {
      assert.deepEqual([...new Set([...page.container.querySelectorAll('.schedule-overview__lane-cell')].map((c) => c.getAttribute('data-user')))], lanes, label);
      if (!lanes.length) assert.match(at(page.container, '.schedule-overview').textContent, /schedule\.overviewEmptyTitle/);
    });
  }
});

// Der Wochenwechsel laedt die naechste Woche (ab dem Vortag, fuer Nachtschichten
// ueber Mitternacht) und ueberholt eine noch laufende Ladung: deren spaete
// Antwort zeichnet nicht in die neue Woche.
// Die eine Regel aus utils/period-stepper.ts, an der Seite (wie test:meals-page, test:housekeeping-page).
test('"Heute" ruht in der laufenden Woche und erscheint, sobald man weiterblaettert', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: PLAN }, async (page) => {
    const reset = () => { const el = /** @type {any} */ (at(page.container, '[data-action="overview-week"][data-direction="today"]')); return [el.classList.contains('is-current'), Boolean(el.inert ?? false) || el.hasAttribute('inert')]; };
    assert.deepEqual(reset(), [true, true]);
    await page.tap('[data-action="overview-week"][data-direction="next"]');
    await settle(20);
    assert.deepEqual(reset(), [false, false], 'eine Woche weiter fuehrt "Heute" zurueck');
    await page.tap('[data-action="overview-week"][data-direction="today"]');
    await settle(20);
    assert.deepEqual(reset(), [true, true]);
  });
});

test('der Wochenwechsel laedt die Woche ab dem Vortag und ueberholt eine laufende Ladung', async () => {
  const slow = deferred();
  const late = { date_key: '2026-10-20', user_id: 1, source: 'extra', extra_id: 7, shift_type: { id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00' } };
  const current = { ...late, date_key: '2026-10-14', extra_id: 8 };
  const entries = (/** @type {string} */ p) => (p.includes('from=2026-10-18&to=2026-10-25') ? slow.promise
    : { data: { entries: p.includes('from=2026-10-11&to=2026-10-18') ? [current] : [], warnings: [] } });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: { ...PLAN, '/schedule/entries': entries } }, async (page) => {
    assert.deepEqual(shownDays(page), ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18']);
    await page.tap('[data-action="overview-week"][data-direction="next"]');
    await settle(20);
    assert.equal(weekAsks(page).at(-1), '/schedule/entries?from=2026-10-18&to=2026-10-25', 'die naechste Woche ab dem Vortag');
    await page.tap('[data-action="overview-week"][data-direction="today"]');
    await settle(30);
    slow.resolve({ data: { entries: [late], warnings: [] } });
    await settle(30);
    assert.deepEqual(shownDays(page).at(0), '2026-10-12', 'zurueck in der laufenden Woche');
    assert.equal(page.container.querySelectorAll('[data-schedule-key="2026-10-20:1:extra:7"]').length, 0, 'die spaete Antwort zeichnet nicht');
    // Der Tag zeichnet ohne neue Ladung aus dem Zustand: die spaete Antwort
    // darf ihn nicht ueberschrieben haben.
    await page.tap('[data-action="overview-open-day"][data-date="2026-10-14"]');
    await settle(20);
    assert.equal(page.container.querySelectorAll('[data-schedule-key="2026-10-14:1:extra:8"]').length, 1, 'der Tag zeigt die laufende Woche, nicht die spaete Antwort');
  });
});
