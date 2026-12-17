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

// Der FAB haengt vor dem Laden des Reiters an der Seite (createPageFab baut
// sein Plus als Platzhalter). Haelt die Uebersicht ihre Ladung fest, darf er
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
    assert.ok(at(page.container, '.schedule-body').querySelector('h2.sr-only'), 'der Titel unter dem gleichnamigen Reiter steht nur im Baum');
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
    const slot = at(page.container, '.schedule-today-slot');
    assert.equal(slot.children.length, 1);
    assert.ok(slot.firstElementChild.matches('.schedule-warnings[role="status"]'));
    assert.match(slot.textContent, /schedule\.overlapWarning/);
    const index = await import('../public/pages/schedule/index.ts');
    await page.tap('#schedule-tab-statistics');
    await index.update({ path: '/schedule/statistics' });
    await settle(20);
    assert.equal(activeTab(page.container), 'statistics');
    assert.ok(at(page.container, '.schedule-today-slot').querySelector('.schedule-warnings'), 'auch auf der Auswertung');
  });
});

// Ersatz fuer den Negativ-Leser "keine Heute-Zeile" (R24 G1-Schichtplan-P2-2):
// ein Scan ueber das gezeichnete DOM jedes Reiters, mit Eintraegen fuer heute.
test('kein Reiter zeichnet die alte Heute-Zeile', async () => {
  const today = { date: '2026-10-14', user_id: 1, shift_type: shiftTypeRow() };
  for (const view of ['overview', 'shifts', 'patterns', 'statistics']) {
    await withSchedule({
      types: [shiftTypeRow()], path: `/schedule/${view}`,
      answers: { '/schedule/entries': { data: { entries: [today], warnings: [] } } },
    }, async (page) => {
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
  const tooMany = () => { const err = /** @type {Error & { status?: number }} */ (new Error('Too many requests')); err.status = 429; throw err; };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts', answers: { '/schedule/shift-types': tooMany } }, async (page) => {
    await assert.doesNotReject(page.rendered, 'render wirft nicht');
    at(page.container, '.schedule-toolbar .page-toolbar__title');
    assert.equal(tabsOf(page.container).length, 4, 'alle vier Reiter');
    assert.equal(activeTab(page.container), 'shifts', 'der Reiter der Adresse ist markiert');
    const body = at(page.container, '.schedule-body');
    assert.ok(body.querySelector('button'), 'der Fehler bietet Wiederholen');
    assert.match(body.textContent, /common\.errorOccurred/);
    const index = await import('../public/pages/schedule/index.ts');
    assert.equal(await index.update({ path: '/schedule/patterns' }), false);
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
