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

const PEOPLE = [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'Bea' }];
// Ein Plan, damit der Haushalt sein Raster zeigt statt des Leerzustands "noch kein Plan".
const PLAN = { '/schedule/patterns': { data: [{ id: 5, user_id: 1, name: 'W', cycle_length: 7, anchor_date: '2026-10-12', is_active: 1 }] }, '/schedule/patterns/5/days': { data: [] } };
const index = () => import('../public/pages/schedule/index.ts');
/** @param {any} page @param {string} path */
const go = async (page, path) => { await (await index()).update({ path }); await settle(30); };

// Der FAB haengt vor dem Laden des Reiters an der Seite (createPageFab
// zeichnet sein Plus selbst, #3415). Haelt die Woche ihre Ladung fest, darf er
// in der Zwischenzeit kein leerer Knopf sein - Schichtplan PR 2c, Befund der
// Koordination an #3374.
test('der FAB traegt sein Plus schon, waehrend der Reiter noch laedt', async () => {
  const holidays = deferred();
  await withSchedule({
    types: [shiftTypeRow()],
    path: '/schedule/week',
    answers: { ...PLAN, '/calendar/holidays': () => holidays.promise },
    waitForRender: false,
  }, async (page) => {
    try {
      await settle(20);
      assert.ok(page.asked.some((p) => p.startsWith('/calendar/holidays')), 'die Woche laedt gerade');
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

/** Die Ansichten im Segment: Id und ob gedrueckt. @param {any} container */
const segmentOf = (container) => [...container.querySelectorAll('.sv-views [data-view]')].map((b) => ({ id: b.dataset.view, pressed: b.getAttribute('aria-pressed') === 'true' }));
/** Was die Seite zeigt: Tag/Woche/Monat aus dem Segment, sonst die Seite hinter dem Menue. @param {any} container */
const shown = (container) => segmentOf(container).find((view) => view.pressed)?.id
  ?? (container.querySelector('.schedule-statistics') ? 'statistics' : container.querySelector('.schedule-library') ? 'setup' : null);

// Die nackte Wurzel oeffnet ohne fruehere Wahl "Tag", auch in einem leeren
// Haushalt, und bekommt die Adresse ihrer Ansicht (S-10).
test('die nackte Wurzel startet auf Tag und schreibt die Adresse der Ansicht', async () => {
  for (const types of [[], [shiftTypeRow()]]) {
    await withSchedule({ types }, async (page) => {
      assert.equal(shown(page.container), 'day');
      assert.equal(page.stage.window.location.pathname, '/schedule/day', 'die Wurzel wird zur Adresse der Ansicht');
    });
  }
});

// S-10: ein ausdruecklicher Deep Link gewinnt immer; die alten Adressen zeigen
// ihren Nachfolger.
test('ein Deep Link auf eine Ansicht gewinnt, alte Adressen zeigen ihren Nachfolger', async () => {
  const cases = [['/schedule/week', 'week'], ['/schedule/month', 'month'], ['/schedule/setup', 'setup'], ['/schedule/overview', 'week'], ['/schedule/patterns', 'month'], ['/schedule/shifts', 'setup']];
  for (const [path, view] of cases) {
    await withSchedule({ types: [shiftTypeRow()], path }, async (page) => {
      assert.equal(shown(page.container), view, path);
      assert.equal(page.stage.window.location.pathname, `/schedule/${view}`, path);
    });
  }
});

// #3563: die Seite wartet auf ihre Antworten, die Person ist inzwischen
// weitergegangen - dann gehoert die Adresse der naechsten Seite, gleich ob die
// Ladung gelingt oder scheitert.
test('eine waehrend des Ladens verlassene Seite schreibt die naechste Adresse nicht um', async () => {
  for (const fails of [false, true]) {
    const types = deferred();
    await withSchedule({ answers: { '/schedule/shift-types': () => types.promise }, waitForRender: false }, async (page) => {
      await settle(20);
      for (const loc of [page.stage.window.location, globalThis.location]) { loc.pathname = '/budget'; loc.href = 'http://localhost/budget'; }
      if (fails) types.reject(Object.assign(new Error('boom'), { status: 500 }));
      else types.resolve({ data: [] });
      await page.rendered;
      await settle(20);
      assert.equal(page.stage.window.location.pathname, '/budget', fails ? 'mit Ladefehler' : 'mit Daten');
    });
  }
});

// Drei Ansichten im Segment, alles andere im Menue. Der Warnungs-Slot steht vor
// dem Inhalt, nicht darin - ein Ansichtswechsel baut nur den Inhalt neu.
test('drei Ansichten in fester Reihenfolge, der Rest im Menue; der Warnungs-Slot steht vor dem Inhalt', async () => {
  await withSchedule({ types: [shiftTypeRow()] }, async (page) => {
    assert.deepEqual(segmentOf(page.container).map((view) => view.id), ['day', 'week', 'month']);
    const menu = ['sv-fill', 'sv-plans', 'sv-types', 'sv-statistics'];
    for (const action of menu) at(page.container, `[data-action="${action}"]`);
    at(page.container, '.sv-head .page-toolbar__title');
    const slot = at(page.container, '.schedule-page > .schedule-today-slot');
    assert.ok(slot.nextElementSibling === at(page.container, '#schedule-body'), 'der Slot steht direkt vor dem Inhalt');
    assert.equal(Boolean(page.container.querySelector('#schedule-body .schedule-today-slot')), false, 'nie im Inhalt');
  });
});

// S-10: ein Klick bestellt die Navigation beim Router (Adresse und
// Verlaufseintrag), er schaltet nicht selbst um. Der Router ruft update()
// mit dem Pfad, und erst das wechselt die Ansicht.
test('ein Klick auf eine Ansicht navigiert ueber den Router, update() wechselt sie dann', async () => {
  await withSchedule({ types: [shiftTypeRow()] }, async (page) => {
    await page.tap('.sv-views [data-view="week"]');
    assert.deepEqual(page.navigated, ['/schedule/week']);
    assert.equal(shown(page.container), 'day', 'der Klick allein baut die Seite nicht um');
    const result = await (await index()).update({ path: '/schedule/week' });
    await settle(20);
    assert.equal(result, 'own-scroll', 'die Ansicht setzt ihren Port selbst');
    assert.equal(shown(page.container), 'week');
    at(page.container, '.sv-week');
  });
});

// Die Seiten hinter dem Menue haben einen Zurueck-Knopf zur letzten Ansicht.
test('die Seiten hinter dem Menue fuehren zur letzten Ansicht zurueck', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week' }, async (page) => {
    await page.tap('[data-action="sv-statistics"]');
    assert.equal(page.navigated.at(-1), '/schedule/statistics');
    await go(page, '/schedule/statistics');
    at(page.container, '.sv-head__heading');
    await page.tap('[data-action="sv-back"]');
    assert.equal(page.navigated.at(-1), '/schedule/week');
  });
});

// Die Ueberschneidungs-Warnung steht ueber jeder Ansicht (R24 G1-Schichtplan-P2-2):
// der Slot traegt nur sie, keine Heute-Zeile mehr.
test('der Slot ueber dem Inhalt traegt die Ueberschneidungs-Warnung und nur sie, auf jeder Ansicht', async () => {
  const warning = { date_key: '2026-10-14', user_id: 1 };
  await withSchedule({
    types: [shiftTypeRow()],
    answers: { '/schedule/entries': { data: { entries: [], warnings: [warning] } } },
  }, async (page) => {
    for (const view of ['day', 'week', 'month', 'statistics', 'setup']) {
      if (view !== 'day') await go(page, `/schedule/${view}`);
      assert.equal(shown(page.container), view);
      const slot = at(page.container, '.schedule-today-slot');
      assert.equal(slot.children.length, 1, `${view}: nur die Warnung`);
      assert.ok(slot.firstElementChild.matches('.schedule-warnings[role="status"]'), `${view}: die Warnung`);
      assert.match(slot.textContent, /schedule\.overlapWarning/);
    }
  });
});

// Negativ-Scan "keine Heute-Zeile" ueber dem Inhalt (R24 G1-Schichtplan-P2-2),
// mit einem Eintrag fuer heute auf jeder Ansicht.
test('keine Ansicht zeichnet die alte Heute-Zeile', async () => {
  const today = { date_key: '2026-10-14', user_id: 1, source: 'pattern', shift_type: shiftTypeRow() };
  for (const view of ['day', 'week', 'month', 'statistics', 'setup']) {
    await withSchedule({
      types: [shiftTypeRow()], path: `/schedule/${view}`,
      answers: { ...PLAN, '/schedule/entries': { data: { entries: [today], warnings: [] } } },
    }, async (page) => {
      if (view === 'week') assert.ok(page.container.querySelectorAll('.sv-cell.sv-shift[data-date="2026-10-14"]').length > 0, 'heute ist belegt und gezeichnet');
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
test('ein Ladefehler bleibt im Inhalt unter dem Kopf, ein Ansichtswechsel laedt neu', async () => {
  let failures = 1;
  const tooMany = () => {
    if (failures-- <= 0) return { data: [shiftTypeRow()] };
    const err = /** @type {Error & { status?: number }} */ (new Error('Too many requests')); err.status = 429; throw err;
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', answers: { '/schedule/shift-types': tooMany } }, async (page) => {
    await assert.doesNotReject(page.rendered, 'render wirft nicht');
    at(page.container, '.sv-head .page-toolbar__title');
    assert.equal(segmentOf(page.container).length, 3, 'alle drei Ansichten');
    assert.equal(shown(page.container), 'week', 'die Ansicht der Adresse ist markiert');
    const body = at(page.container, '.schedule-body');
    assert.match(body.textContent, /common\.errorOccurred/);
    assert.equal(await (await index()).update({ path: '/schedule/month' }), false);
    const retry = [...body.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'common.retry');
    assert.equal(retry.length, 1, 'genau ein Wiederholen');
    const before = page.asked.filter((p) => p === '/schedule/shift-types').length;
    retry[0].click();
    await settle(30);
    assert.equal(page.asked.filter((p) => p === '/schedule/shift-types').length, before + 1, 'Wiederholen laedt einmal neu');
    assert.ok(Boolean(page.container.querySelector('.sv-week')), 'danach steht die Seite');
  });
});

// Der FAB folgt der Ansicht: Aktion und Nomen je Ansicht (R23 D14), versteckt
// nur auf der Auswertung und fuer ein Mitglied mit Leserecht. Ohne Schichtart
// nennt er auf jedem Reiter das, was fehlt.
test('der FAB nennt je Ansicht seine Aktion und fehlt nur in der Auswertung und bei Leserecht', async () => {
  /** @param {any} page */
  const fab = (page) => {
    const el = at(page.container, '#schedule-fab');
    return { label: el.getAttribute('aria-label'), noun: el.dataset.dockLabel, hidden: Boolean(el.hidden) };
  };
  const entry = { label: 'schedule.addEntry', noun: 'newLabel.scheduleEntry', hidden: false };
  const type = { label: 'schedule.createShiftType', noun: 'newLabel.scheduleShiftType', hidden: false };
  for (const [view, want] of /** @type {const} */ ([['day', entry], ['week', entry], ['month', entry], ['setup', type], ['statistics', null]])) {
    await withSchedule({ types: [shiftTypeRow()], path: `/schedule/${view}`, answers: PLAN }, async (page) => {
      if (!want) assert.equal(fab(page).hidden, true, `${view}: versteckt`);
      else assert.deepEqual(fab(page), want, view);
    });
  }
  await withSchedule({ types: [], path: '/schedule/month' }, async (page) => {
    assert.deepEqual(fab(page), type, 'ohne Schichtart');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup', access: 'read' }, async (page) => {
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
    const bars = [...page.container.querySelectorAll('.schedule-stat-row__name')].map((n) => n.textContent.replace(/\s+/g, ' ').trim());
    assert.deepEqual(bars, ['Nacht', 'Voll'], 'Balken nur fuer Schichten, jeder Name einmal');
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

/** Whom the head's button offers, read from the sheet it opens. @param {any} page */
const personChoices = async (page) => {
  if (!page.container.querySelector('.sv-head [data-action="stats-who"]')) return { sheet: null, values: [] };
  await page.tap('.sv-head [data-action="stats-who"]');
  const sheet = /** @type {any} */ (await page.dialog());
  return { sheet, values: [...sheet.querySelectorAll('[data-filter="stats-who"]')].map((/** @type {any} */ c) => c.dataset.value) };
};

// S-13: die Personwahl der Auswertung bietet einem Mitglied niemand anderen an,
// einem Admin alle; ein Wechsel der Person rechnet sofort neu (R19, kein
// Anwenden-Knopf).
test('die Personwahl der Auswertung: Mitglied nur sich, Admin alle, ein Wechsel rechnet neu', async () => {
  const people = [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'Bea' }];
  const users = { '/auth/users': { data: people }, '/schedule/household-members': { data: people } };
  for (const [role, options] of /** @type {Array<[string, string[]]>} */ ([['member', []], ['admin', ['all', '1', '2']]])) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', user: { id: 1, role }, answers: users }, async (page) => {
      const { sheet, values } = await personChoices(page);
      assert.deepEqual(values, options, role);
      assert.deepEqual(statAsks(page), ['/schedule/entries?from=2026-10-01&to=2026-10-31&user_id=1'], `${role}: zuerst die eigene Person`);
      if (role !== 'admin') return;
      assert.equal(page.container.querySelectorAll('.schedule-statistics button[type="submit"]').length, 0, 'kein Anwenden-Knopf');
      assert.ok(Boolean(sheet));
      // The sheet's own click handler needs the real modal (browser suite); here the action behind it.
      const { view } = await import('../public/pages/schedule/statistics.ts');
      await view.actions['stats-person'](/** @type {any} */ ({ dataset: { person: '2' } }));
      await settle(30);
      assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-10-01&to=2026-10-31&user_id=2');
    });
  }
});

/** @param {any} page @param {string} name @param {string} value */
const setRange = async (page, name, value) => {
  const field = at(page.container, `form[data-form="statistics"] [name="${name}"]`);
  field.value = value;
  field.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
  await settle(30);
};

// Der Zeitraum: ein Monat mit Vor/Zurueck oder ein eigener Bereich mit Von/Bis.
// Ein verkehrter Bereich ist kein Verbindungsfehler (S-06): keine Anfrage, nur
// der Hinweis.
test('der Zeitraum der Auswertung: Monate, eigener Bereich, ein verkehrter Bereich fragt nicht', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics' }, async (page) => {
    await page.tap('[data-action="stats-period"][data-direction="prev"]');
    await settle(30);
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-09-01&to=2026-09-30&user_id=1');
    await page.tap('[data-action="stats-mode"][data-mode="custom"]');
    await settle(30);
    assert.equal(page.container.querySelectorAll('[data-action="stats-period"]').length, 0, 'der freie Bereich blaettert nicht');
    const form = at(page.container, 'form[data-form="statistics"]');
    const labels = [...form.querySelectorAll('.form-field label, .form-field .form-label')].map((/** @type {any} */ l) => l.textContent.trim());
    assert.ok(labels.includes('schedule.rangeFrom') && labels.includes('schedule.rangeTo'), `Von/Bis der Bereiche: ${labels}`);
    for (const name of ['from', 'to']) assert.ok(at(form, `yuvomi-datepicker[name="${name}"]`).hasAttribute('required'), `${name} ist Pflicht`);
    await setRange(page, 'to', '2026-10-25');
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-10-01&to=2026-10-25&user_id=1');
    const before = statAsks(page).length;
    await setRange(page, 'from', '2026-10-28');
    assert.equal(statAsks(page).length, before, 'der verkehrte Bereich fragt nicht');
    assert.match(statText(page), /schedule\.invalidRange/);
    assert.equal(page.container.querySelectorAll('[data-action="retry-statistics"]').length, 0, 'kein Fehlerzustand');
    await page.tap('[data-action="stats-mode"][data-mode="month"]');
    await settle(30);
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-09-01&to=2026-09-30&user_id=1', 'zurueck im gewaehlten Monat');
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
    assert.deepEqual([...page.container.querySelectorAll('.segmented.schedule-stat-mode [data-action="stats-mode"]')].map((b) => b.dataset.mode), ['month', 'trend', 'custom'], 'das Segment der Zeitraeume');
    await page.tap('[data-action="stats-mode"][data-mode="custom"]');
    await settle(30);
    slow.resolve({ data: { entries: [NIGHT], warnings: [] } });
    await settle(30);
    assert.equal(page.container.querySelectorAll('.schedule-stat-row, .schedule-stat-metrics').length, 0, 'die alte Antwort zeichnet nicht');
  });
  let fail = true;
  const failing = (/** @type {string} */ p) => {
    if (p.includes('&user_id=') && fail) { fail = false; throw Object.assign(new Error('boom'), { status: 500 }); }
    return { data: { entries: [], warnings: [] } };
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': failing } }, async (page) => {
    assert.ok(Boolean(page.container.querySelector('[data-action="retry-statistics"]')), 'der Fehlerzustand');
    await page.tap('[data-action="stats-mode"][data-mode="trend"]');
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

// ------------------------------------------------------------------
// Einrichten: Leerzustaende, Scrollstand, Etiketten, Vorlagen
// ------------------------------------------------------------------

// Alle Abschnitte sagen "leer" mit derselben Komponente (emptyStateHTML), nie
// als nackter Absatz.
test('jeder leere Abschnitt der Einrichtung spricht mit dem geteilten Leerzustand', async () => {
  /** @param {any} page @param {string} selector */
  const emptyOf = (page, selector) => {
    const section = at(page.container, selector);
    assert.ok(Boolean(section.querySelector('.empty-state')), `${selector}: ein Leerzustand`);
    assert.equal([...section.children].filter((/** @type {any} */ c) => c.tagName === 'P').length, 0, `${selector}: kein nackter Absatz (Scan)`);
  };
  await withSchedule({ types: [], path: '/schedule/setup' }, async (page) => {
    emptyOf(page, '.schedule-library--shifts');
    assert.equal(page.container.querySelectorAll('.schedule-body .empty-state').length, 1, 'ohne Schichtart EIN Leerzustand');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async (page) => {
    assert.equal(Boolean(page.container.querySelector('.schedule-library--rotations')), false, 'rotations stand under Plans');
    for (const section of ['custom-fields']) {
      emptyOf(page, `.schedule-library--${section}`);
      // R18: EIN voller Leerzustand je Seite; die Abschnitte darunter sprechen kompakt.
      assert.ok(Boolean(page.container.querySelector(`.schedule-library--${section} .empty-state--compact`)), `${section}: kompakt`);
    }
  });
});

// Ein Neuaufbau desselben Reiters (etwa nach einem Schreiben) haelt den
// Scrollstand seines Ports; ein anderer Reiter beginnt oben. Die Seite selbst
// rollt nicht mehr, nur der Port des Reiters.
test('ein Neuaufbau derselben Seite haelt ihren Scrollstand, eine andere beginnt oben', async () => {
  await withSchedule({ types: [shiftTypeRow(), shiftTypeRow({ id: 2, name: 'Spaet', short_code: 'S' })], path: '/schedule/setup' }, async (page) => {
    const before = at(page.container, '.schedule-body .page-scrollport');
    before.scrollTop = 120;
    await page.tap('[data-action="delete-shift"]');
    await settle(30);
    const after = at(page.container, '.schedule-body .page-scrollport');
    assert.ok(after !== before, 'der Port ist neu gebaut');
    assert.equal(after.scrollTop, 120, 'dieselbe Seite: derselbe Stand');
    assert.equal(at(page.doc, '#main-content').scrollTop ?? 0, 0, 'die Seite selbst rollt nicht, nur der Port');
    after.scrollTop = 200;
    await (await import('../public/pages/schedule/index.ts')).update({ path: '/schedule/statistics' });
    await settle(30);
    assert.equal(at(page.container, '.schedule-body .page-scrollport').scrollTop, 0, 'ein anderer Reiter beginnt oben');
  });
});

// R22 D5: das Etikett einer Schicht kommt aus EINER Regel - ein Kuerzel, das
// den Namen nur wiederholt (24 vor "24-Stunden-Schicht", 1 vor "1. Stunde",
// "n" vor "n"), faellt weg; ein Buchstabe vor einem Wort bleibt. Tag, Woche und
// Monat nennen den Namen, nie "Kuerzel · Name".
test('das Etikett einer Schicht doppelt den Namen nicht, auf jeder Ansicht', async () => {
  /** @param {number} id @param {string} short_code @param {string} name */
  const type = (id, short_code, name) => shiftTypeRow({ id, short_code, name, start_time: '10:00', end_time: '12:00' });
  const types = [type(1, '24', '24-Stunden-Schicht'), type(2, '1', '1. Stunde'), type(3, 'F', 'Frühschicht'), type(4, 'N', 'n')];
  const expected = ['24-Stunden-Schicht', '1. Stunde', 'F · Frühschicht', 'n'];
  const entries = types.map((shift_type, i) => ({ date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: i + 1, shift_type }));
  for (const view of ['day', 'week', 'month']) {
    await withSchedule({ types, path: `/schedule/${view}`, width: 390, answers: { ...PLAN, '/schedule/entries': { data: { entries, warnings: [] } } } }, async (page) => {
      const body = at(page.container, '.schedule-body');
      assert.match(body.textContent, /24-Stunden-Schicht/, `${view}: der Tag von heute`);
      assert.doesNotMatch(body.textContent, /24 · 24|1 · 1\.|N · n/, view);
    });
  }
  await withSchedule({ types, path: '/schedule/setup' }, async (page) => {
    const names = [...page.container.querySelectorAll('.schedule-body .list-row__name')].map((n) => n.textContent.trim());
    // The shift types page names each once: the code stands in the tile.
    assert.deepEqual([...names].sort(), expected.map((name) => name.replace('F · ', '')).sort(), 'die Zeilen der Schichtarten');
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
    for (const template of ['work']) {
      await withSchedule({ path: '/schedule/setup' }, async (page) => {
        await page.tap(`[data-action="quick-start-shifts"][data-template="${template}"]`);
        for (const [, , body] of page.bodies) quick[/** @type {any} */ (body).name] = body;
      });
    }
    const colors = Object.values(quick).map((b) => String(b.color).toUpperCase());
    const { PRESET_TEMPLATES } = await import('../public/pages/schedule/setup.ts');
    const keys = new Set(PRESET_TEMPLATES.work.map((preset) => preset.key));
    assert.equal(colors.length, keys.size, 'jede Vorlage genau einmal');
    for (const hex of colors) {
      assert.ok(palette.has(hex), `${hex} steht in USER_COLORS`);
      assert.ok(!['#6C3AED', '#7C3AED'].includes(hex), `${hex} ist nicht die Stimme`);
    }
    assert.deepEqual([quick['schedule.presets.early'].short_code, quick['schedule.presets.sick'].short_code], ['F', 'K'], 'der Kurzcode der Sprache');
    await withSchedule({ types: [shiftTypeRow({ id: 9, name: 'Eigen', short_code: 'X' })], path: '/schedule/setup' }, async (page) => {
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

// ------------------------------------------------------------------
// Kopf, Startansicht, Tag, Woche, Monat
// ------------------------------------------------------------------

/** Was per style-API (setProperty) unter `root` gesetzt ist, `root` eingeschlossen. @param {any} root @returns {string[]} */
const scriptedStyles = (root) => [root, ...root.querySelectorAll('*')].flatMap((n) => [...n.style.props].map(([k, v]) => `${n.getAttribute('class')} ${k}: ${v}`));

/** @param {any} page @param {string} key @param {Record<string, unknown>} [over] */
const press = async (page, /** @type {any} */ target, key, over = {}) => {
  const event = new (/** @type {any} */ (globalThis).Event)('keydown', { bubbles: true, cancelable: true });
  Object.assign(event, { key, ...over });
  at(page.container, target).dispatchEvent(event);
  await settle(30);
};

/** Die Tage der gezeigten Woche (Kopf der Zeilen, Telefon). @param {any} page */
const weekDays = (page) => [...page.container.querySelectorAll('.sv-week [data-action="sv-day-head"]')].map((d) => d.dataset.date);
const WEEK = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
/** @param {any} page @param {string} dir */
const step = (page, dir) => page.tap(`[data-action="sv-step"][data-direction="${dir}"]`);
const bothPeople = { '/schedule/household-members': { data: PEOPLE }, '/auth/users': { data: PEOPLE } };

// R16 / R22: der Kopf traegt Segment, Zeitraum (zurueck, Titel, vor), Personen
// und Menue. Die Pfeile nennen ihr Objekt, die Pfeiltasten blaettern am Kopf;
// die Seiten hinter dem Menue haben keinen Zeitraum.
test('der Kopf traegt Zeitraum, Segment, Personenwahl und Pfeiltasten', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', width: 390, answers: { ...PLAN, ...bothPeople } }, async (page) => {
    const header = at(page.container, 'header.page-toolbar.sv-head');
    for (const part of ['.sv-head__views .segmented', '.sv-head__period', '.sv-head__people', '.sv-head__menu']) at(header, part);
    const order = () => [...at(header, '.sv-period').querySelectorAll('button')].map((b) => b.dataset.direction ?? b.dataset.action);
    assert.deepEqual(order(), ['prev', 'sv-today', 'next'], 'zurueck, Titel, vor');
    const labels = () => ['prev', 'next'].map((dir) => at(header, `[data-direction="${dir}"]`).getAttribute('aria-label'));
    assert.deepEqual(labels(), ['calendar.prevWeek', 'calendar.nextWeek'], 'die Pfeile nennen die Woche');
    await press(page, '[data-action="sv-step"][data-direction="prev"]', 'ArrowRight');
    assert.ok(page.asked.some((/** @type {string} */ p) => p.startsWith('/schedule/entries?from=2026-10-18')), 'die Pfeiltaste blaettert vor');
    await go(page, '/schedule/day');
    assert.deepEqual(labels(), ['schedule.views.prevDay', 'schedule.views.nextDay'], 'die Pfeile nennen den Tag');
    await go(page, '/schedule/month');
    assert.deepEqual(labels(), ['calendar.prevMonth', 'calendar.nextMonth'], 'und den Monat');
    await go(page, '/schedule/setup');
    assert.equal(Boolean(header.querySelector('.sv-period')), false, 'Einrichten: kein Zeitraum');
    assert.equal(at(header, '.schedule-nav').children.length, 0, 'der Slot bleibt leer');
  });
});

// Die Woche steht in Markup und CSS, nicht in einer Rechnung: kein Skript setzt
// an ihr einen Stil, auch nicht beim Rollen oder Wechsel mit angedocktem Kopf.
test('die Woche traegt kein Layout aus Skript', async () => {
  const entries = [{ date_key: '2026-10-14', user_id: 1, source: 'pattern', shift_type: shiftTypeRow() }];
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', answers: { ...PLAN, '/schedule/entries': { data: { entries, warnings: [] } } } }, async (page) => {
    const body = at(page.container, '.schedule-body');
    assert.ok(body.querySelectorAll('.sv-cell.sv-shift').length > 0, 'die Woche steht');
    assert.deepEqual(scriptedStyles(body), [], 'nach dem Aufbau');
    at(body, '.page-scrollport').dispatchEvent(new (/** @type {any} */ (globalThis).Event)('scroll'));
    await settle(20);
    assert.deepEqual(scriptedStyles(body), [], 'beim Rollen');
    at(page.container, '.sv-head').classList.add('is-docked');
    await go(page, '/schedule/setup');
    assert.deepEqual(scriptedStyles(body), [], 'beim Seitenwechsel mit angedocktem Kopf');
  });
});

// S-10: die nackte Wurzel oeffnet die zuletzt gezeigte Ansicht; die Seiten
// hinter dem Menue zaehlen nicht. Gemessen an einem zweiten Besuch auf demselben
// Modulzustand (revisit), wie der Router ihn macht.
test('die Startansicht ist die zuletzt gezeigte: ein spaeterer Besuch der Wurzel behaelt die Wahl', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/month' }, async (page) => {
    await page.revisit('/schedule');
    assert.equal(shown(page.container), 'month');
    await go(page, '/schedule/setup');
    await page.revisit('/schedule');
    assert.equal(shown(page.container), 'month', 'Einrichten wird nicht zur Startansicht');
  });
});

// Altlast 2 (test-old-browser-fallbacks Abschnitt 7): der Feiertagspunkt traegt
// var(--holi-color) - die Seite muss die Farbe des Feiertags dort inline setzen.
test('ein Feiertag traegt seine Farbe als --holi-color am eigenen Element', async () => {
  const holiday = { name: 'Tag X', color: '#16A34A', start_date: '2026-10-14', end_date: '2026-10-14' };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', answers: { ...PLAN, '/calendar/holidays': { data: [holiday] } } }, async (page) => {
    const chips = [...page.container.querySelectorAll('.sv-week .sv-holiday')];
    assert.equal(chips.length, 1);
    assert.match(String(chips[0].getAttribute('style')), /--holi-color:\s*#16A34A/);
    assert.equal(chips[0].textContent.trim(), 'Tag X');
  });
});

/** @type {[string, string][]} */
const TIMELINE = [['yuvomi:schedule:day:mode:1', 'timeline']];

// "Heute" und der Tag kommen aus der Haushaltszone, nicht aus der Uhr des
// Geraets. Pago Pago (-11) und Kiritimati (+14) liegen 25 Stunden auseinander.
test('Heute-Tag und Jetzt-Linie folgen der Haushaltsuhr, nicht der Uhr des Geraets', async () => {
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  const saved = process.env.TZ;
  // Eine Nacht an beiden Tagen: die Zeitleiste reicht dann von 6 bis 24 Uhr.
  const night = shiftTypeRow({ start_time: '22:00', end_time: '06:00' });
  const entries = ['2026-10-12', '2026-10-13', '2026-10-14'].map((date_key) => ({ date_key, user_id: 1, source: 'pattern', shift_type: night }));
  try {
    for (const device of ['UTC', 'Asia/Tokyo']) {
      process.env.TZ = device;
      for (const [zone, hour, day] of /** @type {Array<[string, number, string]>} */ ([['Pacific/Pago_Pago', 21, '2026-10-13'], ['Pacific/Kiritimati', 22, '2026-10-14']])) {
        setDisplayTimeZone(zone);
        await withSchedule({ types: [night], path: '/schedule/day', width: 390, now: '2026-10-14T08:30:00Z', local: TIMELINE, answers: { ...PLAN, '/schedule/entries': { data: { entries, warnings: [] } } } }, async (page) => {
          assert.deepEqual([...page.container.querySelectorAll('.sv-strip__day.is-today')].map((d) => d.dataset.date), [day], `${zone} auf ${device}: der Tag des Haushalts`);
          const at_ = (((hour * 60 + 30 - 360) / 1080) * 100).toFixed(2);
          assert.deepEqual([...page.container.querySelectorAll('.sv-nowline')].map((n) => n.getAttribute('style')), [`inset-block-start:${at_}%`], `${zone} auf ${device}: die Jetzt-Linie`);
        });
      }
    }
  } finally {
    setDisplayTimeZone(null);
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

// Ein Seitenwechsel setzt den Stand seines Ports selbst und meldet das dem
// Router ('own-scroll'), der den Seitenport dann nicht noch einmal anfasst.
test('ein Ansichtswechsel meldet dem Router den eigenen Scrollstand, dieselbe Ansicht nicht', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', answers: PLAN }, async () => {
    const page = await index();
    assert.equal(await page.update({ path: '/schedule/setup' }), 'own-scroll');
    await settle(20);
    assert.equal(await page.update({ path: '/schedule/setup' }), true);
  });
});

// Ein Block steht an seiner Uhrzeit: die Zeitleiste stellt eine Nachtschicht in
// zwei Haelften (die Fortsetzung nennt ihr Ende); ohne Uhrzeit steht der Eintrag
// ueber der Spalte.
test('die Zeitleiste stellt Bloecke an ihre Uhrzeit, eine Nachtschicht in zwei Haelften', async () => {
  /** @param {Record<string, unknown>} over */
  const st = (over) => ({ id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', ...over });
  const at14 = (/** @type {number} */ id, /** @type {Record<string, unknown> | null} */ type) => ({ date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: id, shift_type: type });
  const entries = [
    at14(1, st({})),
    at14(2, st({ id: 3, name: 'Nacht', short_code: 'N', start_time: '22:00', end_time: '06:00' })),
    { date_key: '2026-10-16', user_id: 1, source: 'extra', extra_id: 3, shift_type: st({ id: 4, name: 'Urlaub', short_code: 'U', start_time: null, end_time: null }) },
  ];
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/day', width: 390, local: TIMELINE, answers: { ...PLAN, '/schedule/entries': { data: { entries, warnings: [] } } } }, async (page) => {
    const blocks = () => [...page.container.querySelectorAll('.sv-timeline .sv-block')];
    const place = (/** @type {any} */ b) => ['inset-block-start', 'block-size'].map((prop) => b.getAttribute('style').match(new RegExp(`(?:^|;)${prop}:([\\d.]+)%`))?.[1]);
    /** Anteil an einer Achse von `from` bis `to` Uhr. */
    const pct = (/** @type {number} */ h, /** @type {number} */ from, /** @type {number} */ to) => ((h / (to - from)) * 100).toFixed(2);
    assert.deepEqual(blocks().map(place), [[pct(1, 5, 24), pct(8, 5, 24)], [pct(17, 5, 24), pct(2, 5, 24)]], '06-14 und der Anfang der Nacht');
    await page.tap('[data-action="sv-date"][data-date="2026-10-15"]');
    assert.equal(blocks().length, 0, 'the night ended by 06, where the axis starts');
    assert.match(at(page.container, '.sv-col__allday .sv-allday').getAttribute('aria-label') ?? '', /schedule\.mine\.until\{"time":"06:00"\}/, 'sie nennt nur ihr Ende');
    await page.tap('[data-action="sv-date"][data-date="2026-10-16"]');
    assert.equal(blocks().length, 0);
    assert.match(at(page.container, '.sv-col__allday .sv-allday').textContent, /Urlaub/, 'ohne Uhrzeit ueber der Spalte');
  });
});

// R17/E1: ohne eigene Wahl zeigt die Woche alle Mitglieder; eine gespeicherte
// Wahl gewinnt.
test('die Woche oeffnet mit allen Mitgliedern, ausser es wurde gewaehlt', async () => {
  const cases = /** @type {Array<[Array<[string, string]>, string[], string]>} */ ([
    [[], ['1', '2'], 'nie gewaehlt: alle'],
    [[['yuvomi:schedule:overview:people:1', '[2]']], ['2'], 'die gespeicherte Wahl gewinnt'],
    [[['yuvomi:schedule:overview:people:1', '"all"']], ['1', '2'], 'alle ist eine Wahl'],
    [[['yuvomi:schedule:overview:people:1', '[99]']], ['1', '2'], 'eine Wahl von Gegangenen faellt auf alle'],
  ]);
  for (const [local, people, label] of cases) {
    await withSchedule({ local, types: [shiftTypeRow()], path: '/schedule/week', width: 390, answers: { ...PLAN, ...bothPeople } }, async (page) => {
      // Who is free all week stands in the line above the table instead of a column.
      const shown = new Set([...page.container.querySelectorAll('.sv-week [data-action="sv-open"], .sv-freeline__one')].map((c) => c.getAttribute('data-user')));
      assert.deepEqual([...shown].sort(), people, label);
    });
  }
});

test('"Heute" ruht in der laufenden Woche und erscheint, sobald man weiterblaettert', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', answers: PLAN }, async (page) => {
    const away = () => { const el = at(page.container, '.sv-period__title'); return [el.classList.contains('is-away'), Boolean(el.querySelector('.sv-period__today'))]; };
    assert.deepEqual(away(), [false, false]);
    await step(page, 'next');
    assert.deepEqual(away(), [true, true], 'eine Woche weiter fuehrt der Titel zurueck');
    await page.tap('[data-action="sv-today"]');
    assert.deepEqual(away(), [false, false]);
  });
});

// Der Wochenwechsel laedt ab dem Vortag (Nachtschichten ueber Mitternacht) und
// ueberholt eine noch laufende Ladung: deren spaete Antwort zeichnet nicht und
// ueberschreibt den Zustand nicht. Die gezeigte Woche bleibt, bis die Antwort da
// ist (#4105).
test('der Wochenwechsel laedt die Woche ab dem Vortag und ueberholt eine laufende Ladung', async () => {
  const slow = deferred();
  const entry = (/** @type {string} */ date_key, /** @type {string} */ name) => ({ date_key, user_id: 1, source: 'extra', extra_id: 8, shift_type: shiftTypeRow({ short_code: name, name }) });
  const entries = (/** @type {string} */ p) => (p.startsWith('/schedule/entries?from=2026-10-18') ? slow.promise
    : { data: { entries: p.startsWith('/schedule/entries?from=2026-10-11') ? [entry('2026-10-14', 'Jetzt')] : [], warnings: [] } });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', width: 390, answers: { ...PLAN, '/schedule/entries': entries } }, async (page) => {
    const words = () => [...page.container.querySelectorAll('.sv-week .sv-cell__word')].map((n) => n.textContent.trim());
    assert.deepEqual(weekDays(page), WEEK);
    await step(page, 'next');
    assert.ok(page.asked.includes('/schedule/entries?from=2026-10-18&to=2026-10-25'), 'die naechste Woche ab dem Vortag');
    assert.deepEqual(weekDays(page), WEEK, 'der gezeigte Zeitraum bleibt, bis die Antwort da ist');
    await page.tap('[data-action="sv-today"]');
    slow.resolve({ data: { entries: [entry('2026-10-21', 'Spaet')], warnings: [] } });
    await settle(30);
    assert.deepEqual(weekDays(page), WEEK, 'zurueck in der laufenden Woche');
    assert.deepEqual(words(), ['Jetzt'], 'der Zustand traegt die laufende Woche, nicht die spaete Antwort');
  });
});

// Die Pfeiltasten wandern durch die Zellen des Monats; ueber den Rand hinaus
// zeigt die Seite den Nachbarmonat.
test('Pfeiltasten im Monat: Tag, Woche, Wochenrand und Nachbarmonat', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/month', width: 390 }, async (page) => {
    const chosen = () => at(page.container, '.sv-month [aria-selected="true"]').dataset.date;
    const key = (/** @type {string} */ k) => press(page, '.sv-month [aria-selected="true"]', k);
    const seen = [];
    for (const k of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']) { await key(k); seen.push(chosen()); }
    assert.deepEqual(seen, ['2026-10-15', '2026-10-14', '2026-10-21', '2026-10-14', '2026-10-12', '2026-10-18', '2026-11-18', '2026-10-18']);
  });
});

// "Zurueck zur Rotation" fuer die Woche einer Person: nur wenn sie dort eigene
// Eintraege hat; gefragt wird mit der Zahl der Tage.
test('die Woche einer Person geht nach Rueckfrage zurueck zur Rotation', async () => {
  const override = (/** @type {number} */ id, /** @type {string} */ date_key) => ({ id, user_id: 1, date_key, shift_type_id: 1, note: null, field_values: {} });
  const answers = { ...PLAN, '/schedule/overrides': { data: [override(1, '2026-10-13'), override(2, '2026-10-15'), override(3, '2026-10-22')] } };
  for (const confirm of [false, true]) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', answers, confirm }, async (page) => {
      await page.tap('[data-action="sv-revert-week"]');
      assert.deepEqual(page.asks.map((a) => [a.question, a.opts.detail]), [['schedule.mine.revertTitle', 'schedule.mine.revertWeekDetail{"count":2}']]);
      assert.deepEqual(page.bodies, confirm ? [['PUT', '/schedule/overrides/bulk', { user_id: 1, days: [], clear: ['2026-10-13', '2026-10-15'] }]] : []);
    });
  }
});

// Wer nur liest, bekommt keine schreibenden Menuepunkte, und ein nachgereichter Klick schreibt nichts.
test('mit Leserecht fehlen die schreibenden Menuepunkte, und ihre Aktionen sind gesperrt', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', access: 'read', answers: PLAN }, async (page) => {
    assert.equal(page.container.querySelectorAll('[data-action="sv-fill"], [data-action="sv-revert-week"]').length, 0);
    for (const name of ['sv-fill', 'sv-revert-week']) await page.door.action(/** @type {any} */ ({ dataset: { action: name } }));
    assert.deepEqual([page.navigated, page.opened, page.bodies], [[], [], []]);
  });
});

test('whose types cannot be changed is said once above the list, not in every row', async () => {
  const theirs = [1, 2].map((id) => shiftTypeRow({ id, name: `Type ${id}`, created_by: 9 }));
  await withSchedule({ types: theirs, path: '/schedule/setup', user: { id: 2, role: 'member' } }, async (page) => {
    await settle(20);
    assert.equal(page.container.textContent.split('schedule.setup.othersTypes').length, 2);
  });
});
