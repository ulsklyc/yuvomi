/**
 * Tests: die Haushaltshilfe als Programm - Ladezustand, Wege zwischen den
 *        Reitern, Dialoge, Fokus und Quittungen.
 * Module: public/pages/housekeeping/ (render() und seine Teile)
 *
 * Die Faelle zeichnen die echte Seite (test/housekeeping-harness.js) und
 * messen, was dort steht, was ein Tipp oeffnet und schickt, wohin der Fokus
 * geht und wann ein Satz erscheint. Bis Haushaltshilfe PR 3 hielten
 * test-housekeeping-ui.js, test-housekeeping-editvisit.js und
 * test-feedback-undo-ui.js dieselben Zusagen als Schreibweise des Quelltexts
 * (housekeepingSource()). Was der Golden Master (test/page-golden/housekeeping.js)
 * schon gezeichnet festhaelt - Wurzelklassen von Seite und Fehlerzustand,
 * Spaltenraster der Reiter, Felder der Dialoge -, steht hier nicht noch einmal.
 *
 * Was housekeeping.css zusagt, rechnet test/css-cascade.js am gezeichneten
 * Element aus (Telefon, Desktop, benannte Container); bis PR 3 las
 * test-housekeeping-ui.js die Regeln als Schreibweise.
 *
 * Ausfuehren: npm run test:housekeeping-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withHousekeeping, visitRow, workerRow } from './housekeeping-harness.js';
import { markupOf } from './lit-markup.js';
import { sheet, token, px, at, DESKTOP, PHONE } from './css-cascade.js';

const css = sheet('housekeeping.css');

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

test('Ladezustand: dieselbe breite Wurzel wie Seite und Fehlerzustand, kein Lesemass', async () => {
  await withHousekeeping({ hold: true }, ({ container }) => {
    const root = container.querySelector('.housekeeping-page');
    assert.ok(root, 'die Seite zeichnet vor der ersten Antwort ihre Wurzel');
    assert.equal(root.getAttribute('aria-busy'), 'true', 'und meldet sich beschaeftigt');
    for (const cls of ['app-page', 'app-page--dashboard', 'app-page--columns']) {
      assert.ok(root.classList.contains(cls), `der Ladezustand fuehrt ${cls}`);
    }
    assert.ok(!root.classList.contains('app-page--reading'), 'kein Lesemass-Rest');
  });
});

/**
 * Das erste Element, das `selector` in `root` trifft - Pflicht.
 * @param {{ querySelector(sel: string): any }} root @param {string} selector
 */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `nichts gefunden: ${selector}`);
  return el;
}

/** Ein Versprechen, das der Fall selbst einloest. */
function deferred() {
  /** @type {(value: unknown) => void} */
  let resolve = () => {};
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// R21 S9b: die Zeile unter den fuenf juengsten Besuchen fuehrt zum Bericht.
test('Uebersicht: die Zeile "Alle Besuche im Bericht" waehlt den Reiter Berichte', async () => {
  const visits = Array.from({ length: 6 }, (_, i) => visitRow({ id: 100 + i }));
  await withHousekeeping({ visits }, async (page) => {
    await page.tap('[data-show-reports]');
    assert.equal(page.state.tab, 'reports', 'der Reiter Berichte ist gewaehlt');
    assert.equal(one(page.container, '.housekeeping-tab[data-tab-id="reports"]').getAttribute('aria-selected'), 'true');
    one(page.container, '#housekeeping-content .housekeeping-reports');
  });
});

// Ohne `onEdit` zeichnete das Speichern renderStaff: im Reiter Berichte stand
// danach die Personal-Liste unter dem Reiter "Berichte".
test('Bearbeiten eines Besuchs zeichnet danach den Reiter neu, auf dem es lag', async () => {
  for (const [tab, own] of /** @type {const} */ ([['dashboard', '.housekeeping-dashboard-columns'], ['reports', '.housekeeping-reports']])) {
    await withHousekeeping({ tab }, async (page) => {
      await page.tap('[data-edit-visit="31"]');
      page.openDialog();
      await page.submit('#housekeeping-visit-form', { date: '2026-09-02', daily_rate: '45', extras: '0' });
      assert.ok(page.asked.includes('PUT /housekeeping/visits/31'), `${tab}: der Besuch ist gespeichert - sonst maesse der Rest nichts`);
      const content = one(page.container, '#housekeeping-content');
      assert.ok(content.querySelector(own), `${tab}: danach steht wieder der eigene Reiter`);
      assert.equal(content.querySelector('.housekeeping-staff-list'), null, `${tab}: nicht die Personal-Liste`);
    });
  }
});

test('Haushaltshilfe spricht EINEN Namen: Reiter "Besuche"/"Arbeiten", Bezahlen traegt den Geldschein', async () => {
  await withHousekeeping({ tab: 'reports' }, async (page) => {
    const label = (/** @type {string} */ id) => one(page.container, `.housekeeping-tab[data-tab-id="${id}"] .sub-tab__label`).textContent.trim();
    assert.equal(label('dashboard'), 'housekeeping.tabVisits', 'der erste Reiter heisst "Besuche"');
    assert.equal(label('tasks'), 'housekeeping.tabChores', 'der zweite Reiter heisst "Arbeiten"');
    // Ohne Betraege in der Zeile steht Bezahlen im Mehr-Knopf (D6).
    const menu = markupOf(page.hk.visitMenuHtml(visitRow({ total_amount: null }), '2026-09-02'));
    assert.match(menu, /data-pay-visit="31"/, 'Bezahlen steht im Mehr-Knopf - sonst maesse die Zeile darunter nichts');
    assert.match(menu, /data-pay-visit="31">\s*<i data-lucide="banknote"/, 'und traegt den Geldschein');
    assert.doesNotMatch(menu, /badge-dollar-sign/);
    for (const tab of ['dashboard', 'tasks', 'staff', 'reports']) {
      await page.tap(`.housekeeping-tab[data-tab-id="${tab}"]`);
      assert.equal(page.container.querySelector('[data-lucide="badge-dollar-sign"]'), null, `${tab}: kein Dollar-Zeichen bei Euro-Betraegen`);
    }
  });
});

// Review PR #1673: deleteTask() klappt die Zeile aus und zeichnet die Liste
// ERST DANACH neu. Ein Fokus im selben Atemzug galt der alten Zeile.
test('Loeschen aus dem Bearbeiten-Dialog: der Fokus geht NACH dem Neuzeichnen an die nachrueckende Zeile', async () => {
  const tasks = [1, 2, 3].map((id) => ({ id, name: `Arbeit ${id}`, area: 'Bad', frequency_days: 7, last_completed: '2026-09-01T08:00:00.000Z' }));
  /** @type {any[]} */
  const undos = [];
  await withHousekeeping({ tab: 'tasks', tasks, globals: { __undoStub: (/** @type {any} */ o) => undos.push(o) } }, async (page) => {
    await page.tap('[data-edit-task="2"]');
    const { panel } = page.openDialog();
    one(panel, '[data-delete-task="2"]').click();
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    const active = page.doc.activeElement;
    assert.equal(page.container.querySelector('[data-edit-task="2"]'), null, 'die Zeile ist weg');
    assert.equal(active?.getAttribute?.('data-edit-task'), '3', 'der Fokus steht auf der Zeile, die nachgerueckt ist');
    assert.ok(page.container.contains(active), 'in der neu gezeichneten Liste');
    // Das Fenster schliesst: die Arbeit verlaesst die Liste der offenen Loeschungen.
    assert.equal(undos.length, 1);
    await undos[0].commit({ keepalive: false });
  });
});

test('der Zeitraum der Berichte folgt der Breite: ab 1024px im Kopf, darunter unter den Reitern', async () => {
  /** @type {Set<(event: { matches: boolean }) => void>} */
  const listeners = new Set();
  /** @type {string[]} */
  const queries = [];
  const matchMedia = (/** @type {string} */ query) => {
    queries.push(query);
    return { matches: true, media: query, addEventListener: (/** @type {string} */ _t, /** @type {any} */ fn) => listeners.add(fn), removeEventListener: (/** @type {string} */ _t, /** @type {any} */ fn) => listeners.delete(fn) };
  };
  await withHousekeeping({ tab: 'reports', matchMedia }, async (page) => {
    assert.ok(queries.includes('(min-width: 1024px)'), 'die Seite fragt die Schwelle der Kopf-Pille');
    const slot = one(page.container, '#housekeeping-period');
    const head = one(page.container, '.housekeeping-toolbar');
    assert.equal(slot.parentElement, head, 'breit: im Kopf');
    assert.ok(listeners.size >= 1, 'die Seite folgt der Breite');
    for (const fn of listeners) fn({ matches: false });
    assert.notEqual(slot.parentElement, head, 'schmal: aus dem Kopf');
    assert.equal(head.nextElementSibling, slot, 'direkt unter den Reitern');
    for (const fn of listeners) fn({ matches: true });
    assert.equal(slot.parentElement, head, 'wieder breit: zurueck im Kopf');
  });
});

test('Haushaltshilfe-Dialog: Anlegen setzt den Fokus ins erste Feld, Bearbeiten auf "edit"', async () => {
  await withHousekeeping({ tab: 'staff' }, async (page) => {
    await page.tap('[data-edit-worker]');
    assert.equal(page.opened.at(-1)?.initialFocus, 'edit', 'eine bestehende Person');
    await page.tap('#housekeeping-fab');
    assert.equal(page.opened.at(-1)?.initialFocus, 'first-field', 'eine neue Person');
  });
});

// R23 S10: der Besuchsbericht ist ein Leseblatt; Bearbeiten nur, wo der Server es zugesteht.
test('Besuchsbericht: Bearbeiten nur mit Schreibrecht UND can_edit', async () => {
  for (const [access, canEdit, expected] of /** @type {const} */ ([['write', true, true], ['write', false, false], ['read', true, false]])) {
    await withHousekeeping({ access, tab: 'reports', visits: [visitRow({ can_edit: canEdit, paid_at: canEdit ? null : '2026-09-03T10:00:00.000Z', can_mark_paid: false })] }, async (page) => {
      await page.tap('[data-open-visit="31"]');
      const { panel } = page.openDialog();
      assert.equal(Boolean(panel.querySelector('#visit-report-edit')), expected, `${access}, can_edit ${canEdit}: Bearbeiten ${expected ? 'da' : 'fehlt'}`);
    });
  }
});

// Critique R23 (D6) und R24 (G0-Shell-P1-2): die Quittung kommt mit dem Tipp,
// nicht nach dem Roundtrip, und nennt die Person.
test('Einchecken quittiert mit Namen, bevor die Anfrage antwortet', async () => {
  const answer = deferred();
  await withHousekeeping({ write: (method, path) => (path.endsWith('/check-in') ? answer.promise : { data: {} }) }, async (page) => {
    await page.tap('[data-worker-check="7"]');
    assert.ok(page.asked.includes('POST /housekeeping/work-sessions/check-in'), 'der Tipp checkt ein');
    assert.deepEqual(page.toasts.map(([msg, tone]) => [msg, tone]), [['housekeeping.checkedInNamed{"name":"Maria Silva"}', 'success']],
      'der Satz steht, waehrend die Anfrage laeuft');
    answer.resolve({ data: {} });
  });
});

test('Auschecken quittiert mit Namen vor der Antwort, Rueckgaengig oeffnet die Sitzung am Server wieder', async () => {
  const answer = deferred();
  const worker = { id: 7, display_name: 'Maria Silva', rate_type: 'daily', daily_rate: 45, current_session: { id: 5 } };
  await withHousekeeping({ workers: [worker], write: (method, path) => (path.endsWith('/check-out') ? answer.promise : { data: {} }) }, async (page) => {
    await page.tap('[data-worker-check="7"]');
    assert.ok(page.asked.includes('POST /housekeeping/work-sessions/check-out'));
    const [quittung] = page.toasts;
    assert.equal(quittung?.[0], 'housekeeping.checkedOutNamed{"name":"Maria Silva"}', 'der Satz steht, waehrend die Anfrage laeuft');
    assert.equal(typeof quittung[3], 'function', 'mit Rueckgaengig');
    const undo = /** @type {() => Promise<unknown>} */ (quittung[3])();
    answer.resolve({ data: { id: 9 } });
    await undo;
    assert.ok(page.asked.includes('POST /housekeeping/work-sessions/9/reopen'), 'Rueckgaengig oeffnet die Sitzung, die das Auschecken nennt');
  });
});

test('der Knopf an der Person: Einchecken fuehrt, nach dem Besuch "Erneut einchecken" als zweiter Knopf', async () => {
  const workers = [
    { id: 1, display_name: 'A', rate_type: 'daily', daily_rate: 45, current_session: null, today_session: null },
    { id: 2, display_name: 'B', rate_type: 'daily', daily_rate: 45, current_session: { id: 5 }, today_session: { id: 5, check_out: null } },
    { id: 3, display_name: 'C', rate_type: 'daily', daily_rate: 45, current_session: null, today_session: { id: 6, check_out: '2026-09-02T11:00:00.000Z' } },
  ];
  await withHousekeeping({ workers }, ({ container }) => {
    const knopf = (/** @type {number} */ id) => {
      const btn = one(container, `[data-worker-check="${id}"]`);
      assert.equal(btn.hasAttribute('disabled'), false, 'der Knopf ist der einzige Weg hinein UND hinaus (#1133)');
      return [btn.classList.contains('btn--primary') ? 'primary' : 'secondary', btn.textContent.trim()];
    };
    assert.deepEqual(knopf(1), ['primary', 'housekeeping.checkIn'], 'noch nicht da: Einchecken fuehrt');
    assert.deepEqual(knopf(2), ['secondary', 'housekeeping.checkOut'], 'da: Auschecken, nicht als Primaerknopf');
    assert.deepEqual(knopf(3), ['secondary', 'housekeeping.checkInAgain'], 'heute schon da gewesen: kein zweiter Besuch per Primaerknopf');
  });
});

test('Erledigen quittiert mit dem Namen der Arbeit, bevor die Anfrage antwortet', async () => {
  const answer = deferred();
  await withHousekeeping({ tab: 'tasks', write: (method, path) => (path.endsWith('/complete') ? answer.promise : { data: {} }) }, async (page) => {
    await page.tap('[data-complete-task="1"]');
    assert.ok(page.asked.includes('POST /housekeeping/decay-tasks/1/complete'));
    const [quittung] = page.toasts;
    assert.equal(quittung?.[0], 'housekeeping.taskDoneNamed{"name":"Fenster"}', 'der Satz steht, waehrend die Anfrage laeuft');
    assert.equal(typeof quittung[3], 'function', 'mit Rueckgaengig');
    answer.resolve({ data: {} });
  });
});

test('ein Besuch geht mit Rueckgaengig statt Rueckfrage und nennt seinen Tag', async () => {
  /** @type {any[]} */
  const undos = [];
  /** @type {unknown[]} */
  const asked = [];
  await withHousekeeping({ tab: 'reports', globals: { __undoStub: (/** @type {any} */ o) => undos.push(o), __confirmModal: (/** @type {unknown} */ q) => { asked.push(q); return true; }, __confirmOverModal: (/** @type {unknown} */ q) => { asked.push(q); return true; } } }, async (page) => {
    await page.tap('[data-delete-visit="31"]');
    assert.deepEqual(asked, [], 'ein Besuch ist kein Behaelter - keine Rueckfrage');
    assert.equal(undos.length, 1, 'Loeschen mit Rueckweg');
    assert.match(undos[0].message, /^housekeeping\.visitDeletedNamed\{"date":"[^"]+"\}$/, 'der Satz nennt den Tag');
    assert.ok(!page.asked.some((a) => a.startsWith('DELETE')), 'am Server geschieht bis zum Ende der Frist nichts');
  });
});

test('Bezahlen fragt auf jedem Weg vorher, und ein Nein bucht nichts (#1136)', async () => {
  /** @type {any[][]} */
  const questions = [];
  let answer = false;
  const globals = { __confirmOverModal: (/** @type {any[]} */ ...q) => { questions.push(q); return answer; } };
  await withHousekeeping({ tab: 'reports', globals }, async (page) => {
    const paid = () => page.asked.filter((a) => a.endsWith('/pay')).length;
    await page.tap('[data-pay-visit="31"]');
    await page.tap('[data-open-visit="31"]');
    const { panel } = page.openDialog();
    one(panel, '#visit-report-pay').click();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(questions.length, 2, 'die Zeile und der Bericht fragen beide');
    assert.equal(paid(), 0, 'zweimal Nein');
    await page.hk.payVisit(visitRow({ payment_task_id: 8 }), async () => {});
    await page.hk.payVisit(visitRow({ payment_task_id: null }), async () => {});
    assert.deepEqual(questions.slice(2).map((q) => q[1]?.detail), ['housekeeping.markPaidConfirmDetailTask', 'housekeeping.markPaidConfirmDetail'], 'die Frage nennt die Zahlungsaufgabe, wenn es eine gibt');
    answer = true;
    await page.hk.payVisit(visitRow({}), async () => {});
    assert.equal(paid(), 1);
  });
});

test('Bezahlen und Zuruecknehmen quittieren mit dem Tag des Besuchs', async () => {
  await withHousekeeping({ tab: 'reports' }, async (page) => {
    await page.tap('[data-pay-visit="31"]');
    assert.ok(page.asked.includes('POST /housekeeping/visits/31/pay'));
    assert.match(String(page.toasts.at(-1)?.[0]), /^housekeeping\.visitPaidNamed\{"date":"[^"]+"\}$/);
    await page.hk.unpayVisit(visitRow({ paid_at: '2026-09-03T10:00:00.000Z' }), async () => {});
    assert.ok(page.asked.includes('POST /housekeeping/visits/31/unpay'));
    assert.match(String(page.toasts.at(-1)?.[0]), /^housekeeping\.visitUnpaidNamed\{"date":"[^"]+"\}$/);
  });
});

// ---------------------------------------------------------------------------
// housekeeping.css an der gezeichneten Seite (test/css-cascade.js)
// ---------------------------------------------------------------------------

// Critique 2026-09-26 (R1-Folge): am Desktop trug die Leiste die Kuechenhoehe
// (56px) um 44px-Reiter, der Kopf stand bei 133px statt wie Budget bei 121.
test('die Reiterleiste baut mobil die Touch-Hoehe, am Desktop so hoch wie ihre Reiter', async () => {
  await withHousekeeping({}, ({ container }) => {
    const bar = one(container, '.housekeeping-tabs');
    assert.equal(css.value(bar, 'height', { env: PHONE }), token('--kitchen-tabs-height'), 'mobil die Touch-Hoehe der Kuechenleiste');
    assert.equal(css.value(bar, 'height', { env: at(DESKTOP, { width: 1023 }) }), token('--kitchen-tabs-height'), 'bis 1023px auch');
    assert.equal(css.value(bar, 'height', { env: at(DESKTOP, { width: 1024 }) }), 'auto', 'ab 1024px so hoch wie die Reiter');
  });
});

// Sechs Monate passen in die schmalste Karte (Folge zu #2772). Die beiden
// Breiten sind Messwerte und stehen hier als Eingabe: die Innenbreite der
// Karte bei 320px Fenster (Browser) und "9.999 €" in der Systemschrift bei
// 11px mit tabellarischen Ziffern (AppKit, 41.5px). chartMoney() rundet auf
// ganze Betraege, damit gilt die Rechnung fuer jede Monatssumme bis vier Stellen.
test('Uebersicht: sechs Monatsspalten passen ab 320px Fenster ohne Scrollen in die Karte', async () => {
  const CARD_INNER = 254;
  const VALUE_4_DIGITS = 41.5;
  const months = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'].map((month) => ({ month, total: 90, pending: 0 }));
  const dashboard = { data: { visits_this_month: 1, last_visit: null, pending_tasks: 0, finished_tasks_this_month: 0, monthly_payments: months, pending_payments: 0 } };
  await withHousekeeping({ answers: { '/housekeeping/dashboard': dashboard } }, ({ container }) => {
    const chart = one(container, '.housekeeping-chart');
    const column = one(chart, '.housekeeping-chart__bar-wrap');
    const env = at(PHONE, { width: 320 });
    const len = (/** @type {any} */ el, /** @type {string} */ prop, basis = CARD_INNER) => px(css.value(el, prop, { env }) ?? '0', { percent: basis });
    const gap = len(chart, 'column-gap');
    const needed = 6 * len(column, 'min-width') + 5 * gap;
    const reserve = px(token('--space-2'));
    assert.ok(needed <= CARD_INNER - reserve, `sechs Spalten brauchen ${needed}px, die Karte bietet ${CARD_INNER}px (Reserve ${reserve}px)`);
    // Die Wertbeschriftung ist breiter als die Spalte: sie darf nicht in die
    // Nachbarin laufen und am Rand nicht vom Scrollport beschnitten werden.
    const columnWidth = (CARD_INNER - 5 * gap) / 6;
    assert.ok(columnWidth + gap >= VALUE_4_DIGITS, `zwei vierstellige Betraege stehen ${columnWidth + gap}px auseinander, brauchen ${VALUE_4_DIGITS}px`);
    const overhang = Math.max(0, (VALUE_4_DIGITS - columnWidth) / 2);
    const bleed = len(chart, 'padding-inline-start');
    assert.ok(overhang <= bleed, `am Rand steht der Betrag ${overhang.toFixed(1)}px ueber, der Scrollport reicht ${bleed}px weiter`);
    assert.equal(len(chart, 'margin-inline-start'), -bleed, 'der Bleed nimmt sich zurueck, was das Polster gibt');
    assert.equal(css.value(column, 'grid-template-columns', { env }), 'minmax(0, 1fr)', 'die Spur waechst nicht mit der Beschriftung');
    // Breite Fenster wie vorher: bei 390px Fenster (324px Karte) bleibt die Luecke --space-3.
    assert.equal(px(css.value(chart, 'column-gap', { env: PHONE }) ?? '0', { percent: 324 }), px(token('--space-3')));
  });
});

test('Faelligkeit spricht als Tinte am Wort, nicht als Waesche der Zeile', async () => {
  const tasks = [
    { id: 1, name: 'A', area: 'Bad', frequency_days: 7, urgency_status: 'overdue' },
    { id: 2, name: 'B', area: 'Bad', frequency_days: 7, urgency_status: 'today' },
  ];
  await withHousekeeping({ tab: 'tasks', tasks }, ({ container }) => {
    for (const [zustand, farbe] of [['overdue', '--color-danger'], ['today', '--color-warning']]) {
      const row = one(container, `.housekeeping-task--${zustand}`);
      assert.equal(css.value(one(row, '.housekeeping-task__status'), 'color', { env: PHONE }), token(farbe), `${zustand}: das Wort traegt die Farbe`);
      for (const prop of ['background-color', 'background-image']) {
        assert.equal(css.value(row, prop, { env: PHONE }), null, `${zustand}: keine Zeilentoenung (${prop})`);
      }
    }
  });
});

// Re-Critique 2026-09-28 (P5) und R16: die Seite fuehrt EIN breites Mass,
// Besuche | Zahlungen stehen am Container der Seite nebeneinander.
test('Uebersicht: Besuche | Zahlungen nebeneinander ab 60rem Seitenbreite, das Mass wechselt nicht je Reiter', async () => {
  const months = [{ month: '2026-08', total: 45 }, { month: '2026-09', total: 90 }];
  const dashboard = { data: { visits_this_month: 1, last_visit: null, pending_tasks: 0, finished_tasks_this_month: 0, monthly_payments: months, pending_payments: 0 } };
  await withHousekeeping({ answers: { '/housekeeping/dashboard': dashboard } }, async (page) => {
    const cols = one(page.container, '.housekeeping-dashboard-columns');
    const wide = { ...DESKTOP, containers: { 'housekeeping-page': 960 } };
    const narrow = { ...DESKTOP, containers: { 'housekeeping-page': 959 } };
    assert.equal(css.value(cols, 'grid-template-columns', { env: wide }), 'repeat(2, minmax(0, 1fr))', 'ab 60rem zwei Spalten');
    assert.notEqual(css.value(cols, 'grid-template-columns', { env: narrow }), 'repeat(2, minmax(0, 1fr))', 'darunter nicht');
    const sections = [...cols.children].map((el) => el.querySelector('h2')?.textContent.trim());
    assert.deepEqual(sections, ['housekeeping.recentVisits', 'housekeeping.payments'], 'Besuche links, Zahlungen rechts');
    const root = one(page.container, '.housekeeping-page');
    const measures = new Set();
    for (const tab of ['dashboard', 'tasks', 'reports', 'staff']) {
      await page.tap(`.housekeeping-tab[data-tab-id="${tab}"]`);
      assert.equal(root.getAttribute('data-tab'), tab, 'der Reiter steht an der Seite');
      // Eine frische Kopie je Reiter: die Kaskade merkt sich den Wert am Element.
      measures.add(css.value(root.cloneNode(false), '--page-measure', { env: DESKTOP }));
    }
    assert.equal(measures.size, 1, 'kein Reiter schaltet das Mass um');
  });
});

test('Personal: die Ueberschrift der Seitenspalte stapelt Titel und Monatswahl, der Auswahlknopf hat die Hoehe der Zeile', async () => {
  await withHousekeeping({ tab: 'staff' }, async (page) => {
    await page.tap('.housekeeping-staff-row__select');
    const heading = one(page.container, '.page-columns__rail .housekeeping-section-heading');
    assert.equal(css.value(heading, 'flex-direction', { env: { ...DESKTOP, containers: { 'module-surface': 1040 } } }), 'column',
      'in der 360px-Spalte stehen Titel und Monatswahl untereinander wie am Telefon');
    // R16: der Namens-Knopf mass 178x25,5px - Tastatur und assistive Technik
    // trafen nur eine Textzeile. Er reicht ueber das Polster der Zeile.
    const select = one(page.container, '.housekeeping-staff-row__select');
    const space3 = px(token('--space-3'));
    for (const side of ['start', 'end']) {
      assert.equal(px(css.value(select, `padding-block-${side}`, { env: PHONE })), space3, `padding-block-${side}: das Polster der Zeile`);
      assert.equal(px(css.value(select, `margin-block-${side}`, { env: PHONE })), -space3, `margin-block-${side}: nach aussen zurueck, die Zeile bleibt so hoch`);
    }
  });
});

test('der Zeitraum der Berichte bringt sein Layout mit: Zeile mit Seitenpolster, im Kopf ohne', async () => {
  const narrow = (/** @type {string} */ query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
  await withHousekeeping({ tab: 'reports', matchMedia: narrow }, ({ container }) => {
    const slot = one(container, '#housekeeping-period');
    assert.equal(slot.parentElement?.classList.contains('housekeeping-toolbar'), false, 'schmal: unter den Reitern');
    assert.equal(css.value(slot, 'display', { env: PHONE }), 'flex');
    assert.equal(css.value(slot, 'padding-inline-start', { env: PHONE }), css.value(slot, '--page-inline-pad', { env: PHONE }), 'dasselbe Seitenpolster wie der Inhalt');
  });
  const wide = (/** @type {string} */ query) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} });
  await withHousekeeping({ tab: 'reports', matchMedia: wide }, ({ container }) => {
    const slot = one(container, '#housekeeping-period');
    assert.equal(slot.parentElement?.classList.contains('housekeeping-toolbar'), true, 'breit: im Kopf');
    assert.equal(px(css.value(slot, 'padding-inline-start', { env: DESKTOP })), 0, 'im Kopf faellt das eigene Zeilenpolster');
  });
});

// Die eine Regel aus utils/period-stepper.ts, an der Seite (#1200): der Reset ruht im laufenden Monat.
test('der Monatskopf der Berichte: der Reset ruht im laufenden Monat und erscheint daneben', async () => {
  // Der Bericht nennt den Monat, nach dem gefragt wurde - wie die Route.
  const visits = (/** @type {string} */ path) => ({ data: { month: new URLSearchParams(path.split('?')[1]).get('month'), visits: [], totals: { pending: 0, paid: 0 } } });
  await withHousekeeping({ tab: 'reports', answers: { '/housekeeping/visits': visits } }, async (page) => {
    const reset = () => { const el = one(page.container, '#housekeeping-report-current'); return [el.classList.contains('is-current'), /** @type {any} */ (el).inert ?? el.hasAttribute('inert')]; };
    assert.deepEqual(reset(), [true, true]);
    await page.tap('#housekeeping-report-prev');
    assert.deepEqual(reset(), [false, false], 'einen Monat zurueck fuehrt er heim');
    await page.tap('#housekeeping-report-current');
    assert.deepEqual(reset(), [true, true]);
  });
});

// R24 (E2): die Kurzzeile "in jeder Breite" ist EIN Baustein mit der mobilen
// Zeile; panel.css zeigt sie ausserhalb jeder Breitenabfrage.
test('die Kurzzeile der Berichte steht in jeder Breite', async () => {
  await withHousekeeping({ tab: 'reports' }, ({ container }) => {
    const glance = one(container, '.page-columns__main > .budget-glance--everywhere');
    for (const env of [PHONE, DESKTOP, at(DESKTOP, { width: 1440 })]) {
      assert.equal(sheet('panel.css').value(glance, 'display', { env }), 'block', `bei ${env.viewport}px sichtbar`);
    }
  });
});

// ---------------------------------------------------------------------------
// Die Saetze: Bestand, Raster, Tarif-Typ
// ---------------------------------------------------------------------------

/** Was am Feld gemeldet wurde und was hinausging. */
function mitMeldungen() {
  /** @type {string[]} */
  const fields = [];
  /** @type {any[]} */
  const bodies = [];
  return {
    fields, bodies,
    options: {
      write: (/** @type {string} */ _m, /** @type {string} */ _p, /** @type {unknown} */ body) => { bodies.push(body); return { data: {} }; },
      globals: { __reportFieldError: (/** @type {any} */ el) => { fields.push(String(el?.getAttribute?.('name'))); } },
    },
  };
}

// R21 S9b: "Bearbeiten zeigt 200 statt 200,00".
test('Saetze der Haushaltshilfe: der Bestand steht in den Stellen der Waehrung, neben dem Raster bleibt er speicherbar, neu getippt nicht', async () => {
  const value = (/** @type {any} */ panel, /** @type {string} */ name) => panel.querySelector(`[name="${name}"]`)?.value;
  await withHousekeeping({ tab: 'staff', workers: [workerRow({ daily_rate: 200, hourly_rate: 20 })] }, async (page) => {
    await page.tap('[data-edit-worker]');
    const { panel } = page.openDialog();
    assert.deepEqual([value(panel, 'daily_rate'), value(panel, 'hourly_rate')], ['200,00', '20,00']);
  });
  await withHousekeeping({ tab: 'reports', visits: [visitRow({ daily_rate: 200, extras: 5 })] }, async (page) => {
    await page.tap('[data-edit-visit="31"]');
    const { panel } = page.openDialog();
    assert.deepEqual([value(panel, 'daily_rate'), value(panel, 'extras')], ['200,00', '5,00']);
  });

  /** Reiter, Zeile, Formular, Feld, Bestand. @type {Array<[string, string, string, string, Record<string, unknown>, Record<string, string>]>} */
  const faelle = [
    ['staff', '[data-edit-worker]', '#housekeeping-worker-form', 'daily_rate', { workers: [workerRow({ daily_rate: 12.345, hourly_rate: 0 })] }, { rate_type: 'daily' }],
    ['staff', '[data-edit-worker]', '#housekeeping-worker-form', 'hourly_rate', { workers: [workerRow({ rate_type: 'hourly', daily_rate: 0, hourly_rate: 12.345 })] }, { rate_type: 'hourly' }],
    ['reports', '[data-edit-visit="31"]', '#housekeeping-visit-form', 'daily_rate', { visits: [visitRow({ daily_rate: 12.345 })] }, { date: '2026-09-02' }],
    ['reports', '[data-edit-visit="31"]', '#housekeeping-visit-form', 'extras', { visits: [visitRow({ extras: 12.345 })] }, { date: '2026-09-02' }],
  ];
  for (const [tab, row, form, field, data, rest] of faelle) {
    for (const [typed, ok] of /** @type {const} */ ([[null, true], ['7,891', false], ['1.200', false]])) {
      const m = mitMeldungen();
      await withHousekeeping({ tab: /** @type {any} */ (tab), ...data, ...m.options }, async (page) => {
        await page.tap(row);
        page.openDialog();
        await page.submit(form, { ...rest, ...(typed ? { [field]: typed } : {}) });
        const where = `${form} ${field}, ${typed ?? 'unangetastet'}`;
        assert.deepEqual(m.fields, ok ? [] : [field], where);
        assert.equal(m.bodies.length, ok ? 1 : 0, where);
        if (ok) assert.equal(m.bodies[0][field], 12.345, `${where}: nichts gerundet`);
      });
    }
  }
});

// Ein per `hidden` verstecktes Feld nimmt weiter an der Pruefung des Browsers teil: ein liegengebliebener
// Tagessatz blockierte das Speichern, ohne dass etwas zu sehen war.
test('Tarif-Typ: das Feld des anderen Typs ist gesperrt, nicht nur versteckt - beim Oeffnen und nach dem Umschalten', async () => {
  for (const rate_type of /** @type {const} */ (['daily', 'hourly'])) {
    await withHousekeeping({ tab: 'staff', workers: [workerRow({ rate_type, hourly_rate: 20 })] }, async (page) => {
      // Die Seite stellt die Felder NACH openModal() am Panel im Dokument: es muss dann schon stehen.
      page.opened.push = (/** @type {any[]} */ ...configs) => { const n = Array.prototype.push.apply(page.opened, configs); page.openDialog(); return n; };
      await page.tap('[data-edit-worker]');
      const panel = one(page.doc.body, '.modal-panel');
      const [daily, hourly, type] = ['daily_rate', 'hourly_rate', 'rate_type'].map((n) => /** @type {any} */ (panel.querySelector(`[name="${n}"]`)));
      assert.deepEqual([Boolean(daily.disabled), Boolean(hourly.disabled)], [rate_type === 'hourly', rate_type === 'daily'], `${rate_type}: beim Oeffnen`);
      type.value = rate_type === 'daily' ? 'hourly' : 'daily';
      type.dispatchEvent(/** @type {any} */ ({ type: 'change', target: type }));
      assert.deepEqual([Boolean(daily.disabled), Boolean(hourly.disabled)], [rate_type === 'daily', rate_type === 'hourly'], `${rate_type}: nach dem Umschalten`);
    });
  }
});

// #2095, #2111: wer nur Tag und Monat nannte, bekommt nirgends das Platzhalterjahr 2000 zu sehen.
test('Personal ohne Geburtsjahr: das Profil zeigt kein Jahr, der Editor waehlt "Jahr unbekannt" vor und schickt es mit', async () => {
  /** @type {any[]} */
  const sent = [];
  for (const unknown of [true, false]) {
    const workers = [workerRow({ birth_date: '2000-03-15', birth_year_unknown: unknown })];
    // Das Leseblatt bekommt, wer Personal nicht verwalten darf.
    await withHousekeeping({ access: 'read', tab: 'staff', workers }, async (page) => {
      await page.tap('[data-open-worker]');
      const row = page.openDialog().panel.querySelectorAll('.housekeeping-report-details > div').find((el) => el.querySelector('dt')?.textContent === 'housekeeping.workerBirthDate');
      assert.ok(row, 'die Zeile steht da');
      assert.equal(/2000/.test(row.textContent), !unknown, `Profil: ${row.textContent}`);
    });
    await withHousekeeping({
      tab: 'staff', workers,
      write: (_method, _path, body) => { sent.push(body); return { data: {} }; },
    }, async (page) => {
      await page.tap('[data-edit-worker]');
      const { panel } = page.openDialog();
      assert.equal(/** @type {any} */ (one(panel, '#housekeeping-worker-birth-date-year-unknown')).checked, unknown);
      await page.submit('#housekeeping-worker-form');
    });
  }
  assert.deepEqual(sent.map((b) => [b.birth_date, b.birth_year_unknown]), [['2000-03-15', true], ['2000-03-15', false]]);
});

test('#4110: das Datumsfeld der Dialoge laesst dem Kalenderknopf seinen Platz', async () => {
  await withHousekeeping({ tab: 'reports' }, async (page) => {
    await page.tap('[data-edit-visit="31"]');
    const { panel } = page.openDialog();
    // Der Datumswaehler baut sein Feld erst im Browser: dasselbe Markup an seiner Stelle.
    one(panel, 'yuvomi-datepicker').insertAdjacentHTML('beforeend', '<div class="ydp"><input class="form-input ydp__input"><button class="ydp__trigger"></button></div>');
    const field = one(panel, '.housekeeping-field .ydp__input');
    assert.equal(css.value(field, 'padding-right', { env: PHONE }), '40px');
  });
});

test('Besuch: ohne Tag geht nichts raus, und ein zweiter Versuch laedt den Beleg nicht noch einmal hoch', async () => {
  /** @type {any} */
  const g = globalThis;
  /** @type {unknown[]} */
  const reported = [];
  /** @type {string[]} */
  const loading = [];
  g.__reportFieldError = (/** @type {unknown} */ _field, /** @type {unknown} */ text) => reported.push(text);
  g.__btnLoading = () => { loading.push('+'); return () => loading.push('-'); };
  g.FileReader = class { readAsDataURL() { Object.assign(this, { result: 'data:,x' }); /** @type {any} */ (this).onload?.({ target: this }); } };
  /** @type {any[]} */
  const linked = [];
  try {
    await withHousekeeping({
      tab: 'reports',
      write: (method, path, body) => {
        if (path === '/documents') return { data: { id: 90 } };
        if (method === 'PUT') {
          linked.push(/** @type {any} */ (body).receipt_document_id);
          if (linked.length === 1) throw Object.assign(new Error('x'), { status: 503, data: {} });
        }
        return { data: {} };
      },
    }, async (page) => {
      const { setPermissions } = await import('../public/permissions.ts');
      setPermissions({ admin: false, modules: { housekeeping: 'write', documents: 'write' }, widgets: {}, capabilities: {} });
      await page.tap('[data-edit-visit="31"]');
      const { panel } = page.openDialog();
      one(panel, '#housekeeping-receipt-file').files = [{ name: 'beleg.pdf', type: 'application/pdf', size: 10 }];
      const written = () => page.asked.filter((path) => /^(POST|PUT) /.test(path));

      await page.submit('#housekeeping-visit-form', { date: '', daily_rate: '45', extras: '0' });
      assert.deepEqual(reported, ['common.required']);
      assert.deepEqual(written(), [], 'auch der Beleg nicht');

      await page.submit('#housekeeping-visit-form', { date: '2026-09-02', daily_rate: '45', extras: '0' });
      assert.deepEqual(loading, ['+', '-'], 'gesperrt, nach dem Fehler wieder frei');
      await page.submit('#housekeeping-visit-form', { date: '2026-09-02', daily_rate: '45', extras: '0' });
      assert.deepEqual(written(), ['POST /documents', 'PUT /housekeeping/visits/31', 'PUT /housekeeping/visits/31']);
      assert.deepEqual(linked, [90, 90], 'beide Versuche nennen denselben Beleg');
    });
  } finally {
    delete g.__reportFieldError;
    delete g.__btnLoading;
    delete g.FileReader;
  }
});

test('Besuch: nur ein Beleg, der gerade geloescht wird, geht beim naechsten Versuch neu hoch', async () => {
  /** @type {any} */
  const g = globalThis;
  g.FileReader = class { readAsDataURL() { Object.assign(this, { result: 'data:,x' }); /** @type {any} */ (this).onload?.({ target: this }); } };
  try {
    for (const [status, reason, linked] of /** @type {Array<[number, string, number[]]>} */ ([
      [429, 'rate_limited', [90, 90]],
      [409, 'DOCUMENT_DELETE_IN_PROGRESS', [90, 91]],
    ])) {
      /** @type {any[]} */
      const sent = [];
      let uploads = 0;
      await withHousekeeping({
        tab: 'reports',
        write: (method, path, body) => {
          if (path === '/documents') { uploads += 1; return { data: { id: 89 + uploads } }; }
          if (method === 'PUT') {
            sent.push(/** @type {any} */ (body).receipt_document_id);
            if (sent.length === 1) throw Object.assign(new Error('x'), { status, data: { reason } });
          }
          return { data: {} };
        },
      }, async (page) => {
        const { setPermissions } = await import('../public/permissions.ts');
        setPermissions({ admin: false, modules: { housekeeping: 'write', documents: 'write' }, widgets: {}, capabilities: {} });
        await page.tap('[data-edit-visit="31"]');
        const { panel } = page.openDialog();
        one(panel, '#housekeeping-receipt-file').files = [{ name: 'beleg.pdf', type: 'application/pdf', size: 10 }];
        for (let i = 0; i < 2; i += 1) await page.submit('#housekeeping-visit-form', { date: '2026-09-02', daily_rate: '45', extras: '0' });
        assert.deepEqual(sent, linked, reason);
        assert.equal(uploads, new Set(linked).size, `${reason}: Uploads`);
      });
    }
  } finally {
    delete g.FileReader;
  }
});

test('Haushaltshilfe anlegen: Speichern sperrt seinen Knopf fuer die Dauer der Anfrage', async () => {
  /** @type {any} */
  const g = globalThis;
  /** @type {string[]} */
  const loading = [];
  g.__btnLoading = (/** @type {FakeEl} */ btn) => { loading.push(String(btn.getAttribute('type'))); return () => loading.push('frei'); };
  try {
    await withHousekeeping({ tab: 'staff', write: () => { throw Object.assign(new Error('x'), { status: 503, data: {} }); } }, async (page) => {
      page.hk.openStaffModal(null, one(page.container, '#housekeeping-content'));
      page.openDialog();
      await page.submit('#housekeeping-worker-form', { display_name: 'Ana', daily_rate: '40' });
      assert.ok(page.asked.includes('POST /housekeeping/worker'), 'Reichweite');
      assert.deepEqual(loading, ['submit', 'frei']);
    });
  } finally {
    delete g.__btnLoading;
  }
});

test('ein Neuladen im Ruecknahmefenster holt die geloeschte Arbeit nicht zurueck, Rueckgaengig schon', async () => {
  const tasks = [1, 2, 3].map((id) => ({ id, name: `Arbeit ${id}`, area: 'Bad', frequency_days: 7, last_completed: '2026-09-01T08:00:00.000Z' }));
  /** @type {any[]} */
  const undos = [];
  await withHousekeeping({ tab: 'tasks', tasks, globals: { __undoStub: (/** @type {any} */ o) => undos.push(o) } }, async (page) => {
    const shown = () => page.container.querySelectorAll('[data-edit-task]').map((el) => el.getAttribute('data-edit-task')).sort();
    await page.tap('[data-edit-task="2"]');
    one(page.openDialog().panel, '[data-delete-task="2"]').click();
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    const before = page.asked.length;
    // Der Server kennt die Arbeit bis zum Ablauf der Frist; Abhaken laedt alles neu.
    await page.tap('[data-complete-task="1"]');
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    assert.ok(page.asked.slice(before).some((a) => a.startsWith('/housekeeping/decay-tasks')), `Reichweite: die Liste wurde neu geladen (${page.asked.slice(before)})`);
    assert.deepEqual(shown(), ['1', '3'], 'die geloeschte Zeile bleibt weg, solange ihr Toast laeuft');
    undos[0].restore();
    assert.deepEqual(shown(), ['1', '2', '3']);
  });
});

test('eine gespeicherte Kraft kann mitlesen: das eigene Konto wird danach neu gefragt', async () => {
  /** @type {string[]} */
  const log = [];
  await withHousekeeping({ tab: 'staff', workers: [workerRow()], write: (method, path) => { log.push(`${method} ${path}`); return { data: {} }; } }, async (page) => {
    /** @type {any} */ (globalThis).__apiStub.me = async () => { log.push('auth.me'); return { user: null }; };
    await page.tap('[data-edit-worker]');
    page.openDialog();
    await page.submit('#housekeeping-worker-form');
    assert.deepEqual(log, ['POST /housekeeping/worker', 'auth.me'], 'sonst blieben die Sichtbarkeitsfelder bis zum naechsten Laden verborgen');
  });
});

// #1704: ohne Abrechnung verlangt der Dialog keinen Satz - auch ein liegengebliebener haelt das Speichern nicht auf.
test('Haushaltshilfe ohne Abrechnung: Saetze und Zahlungsweise sind weg, gespeichert wird `none` mit 0', async () => {
  /** @type {any[]} */
  const sent = [];
  await withHousekeeping({ tab: 'staff', write: (_method, path, body) => { if (path === '/housekeeping/worker') sent.push(body); return { data: {} }; } }, async (page) => {
    page.opened.push = (/** @type {any[]} */ ...configs) => { const n = Array.prototype.push.apply(page.opened, configs); page.openDialog(); return n; };
    await page.tap('[data-edit-worker]');
    const panel = one(page.doc.body, '.modal-panel');
    const type = /** @type {any} */ (panel.querySelector('[name="rate_type"]'));
    assert.ok(type.querySelector('option[value="none"]'), 'die dritte Wahl steht da');
    type.value = 'none';
    type.dispatchEvent(/** @type {any} */ ({ type: 'change', target: type }));
    for (const id of ['daily-rate', 'hourly-rate', 'payment-schedule']) {
      assert.equal(/** @type {any} */ (one(panel, `#housekeeping-field-${id}`)).hidden, true, `${id} ist versteckt`);
    }
    for (const name of ['daily_rate', 'hourly_rate']) {
      assert.equal(Boolean(/** @type {any} */ (one(panel, `[name="${name}"]`)).disabled), true, `${name} ist gesperrt`);
    }
    await page.submit('#housekeeping-worker-form', { rate_type: 'none', daily_rate: 'abc', display_name: 'Maria Silva' });
    assert.deepEqual([sent[0]?.rate_type, sent[0]?.daily_rate, sent[0]?.hourly_rate], ['none', 0, 0]);
  });
});

test('Haushaltshilfe ohne Abrechnung: die Leseansicht nennt den Tarif, aber weder Satz noch Zahlungsweise', async () => {
  await withHousekeeping({ access: 'read', tab: 'staff', workers: [workerRow({ rate_type: 'none', daily_rate: null })] }, async (page) => {
    await page.tap('[data-open-worker]');
    const { panel } = page.openDialog();
    const text = one(panel, '.housekeeping-report-details').textContent;
    assert.match(text, /housekeeping\.rateNone/);
    assert.doesNotMatch(text, /dailyRate|hourlyRate|paymentSchedule/);
  });
});
