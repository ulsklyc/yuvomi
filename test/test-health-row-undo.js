/**
 * Test: deleting a saved row of a medication or lab report, around the undo window (#3698)
 * Purpose: the row deletes itself on the server after the undo window, and by then the page may have
 *          moved on: the same form open again (the row has to come back there), the next value half
 *          typed (it has to stay), the whole medication or report deleted (no "no longer exists" for a
 *          row that went with it). A row that is gone for any other reason still says so: the care
 *          grant may be over.
 * Run: npm run test:health-labs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { litDocument, nodesMarkup } from './lit-markup.js';

/** @type {any} */
const g = globalThis;
g.window = g.window ?? {};
const { __test: page } = await import('../public/pages/health/index.ts');
const { deleteLabReport, renderResultEditor } = await import('../public/pages/health/dialogs/lab.ts');
const { deleteMed, openMedModal } = await import('../public/pages/health/dialogs/med.ts');
const { labs } = await import('../public/pages/health/views/labs-model.ts');

/** @param {string} reason */
const gone = (reason) => Object.assign(new Error(reason), { status: 404, data: { reason } });

/**
 * A dialog whose row editor remembers its markup and gets fresh, empty fields with every draw.
 * @param {string} editor @param {string} del @param {string[]} ids
 */
function dialog(editor, del, ids) {
  let markup = '';
  /** @type {Record<string, any>} */
  let fields = {};
  /** @type {any[]} */
  let buttons = [];
  const host = {
    ownerDocument: litDocument, dataset: {}, addEventListener() {},
    replaceChildren(/** @type {any[]} */ ...nodes) {
      markup = nodesMarkup(nodes);
      fields = Object.fromEntries(ids.map((id) => [id, { value: '', addEventListener() {}, dispatchEvent() {} }]));
      buttons = [...markup.matchAll(new RegExp(`${del}="(\\d+)"`, 'g'))].map((m) => {
        /** @type {any} */
        const btn = { dataset: { resultDel: m[1], schedDel: m[1] }, addEventListener: (/** @type {string} */ _t, /** @type {() => void} */ fn) => { btn.click = fn; } };
        return btn;
      });
    },
    querySelector: (/** @type {string} */ sel) => fields[sel] ?? null,
    querySelectorAll: (/** @type {string} */ sel) => (sel === `[${del}]` ? buttons : []),
  };
  /** @type {any} */
  const panel = {
    querySelector: (/** @type {string} */ sel) => (sel === editor ? host
      : { value: '', checked: false, style: {}, dataset: {}, disabled: false, addEventListener() {} }),
    querySelectorAll: () => [],
  };
  return { panel, press: (/** @type {number} */ i) => buttons[i].click(), field: (/** @type {string} */ id) => fields[id], shows: (/** @type {number} */ id) => markup.includes(`${del}="${id}"`) };
}

const AREAS = {
  'a lab value': {
    row: 4, goneRow: 'health_lab_result_not_found', typed: '#res-analyte',
    setup: () => page.setViewStateForTest('labs', { reports: [{ id: 2, report_date: '2026-01-01', results: [{ id: 4, analyte: 'Hb', value_num: 14 }, { id: 5, analyte: 'CRP', value_num: 3 }] }], selectedReportId: 2 }),
    open: () => { const d = dialog('#lab-results-editor', 'data-result-del', ['#res-analyte', '#res-value']); renderResultEditor(d.panel, labs.reports[0]); return d; },
    deleteContainer: () => deleteLabReport(labs.reports[0]),
  },
  'a dose time': {
    row: 11, goneRow: 'health_schedule_not_found', typed: '#sched-dose',
    setup: () => page.setViewStateForTest('meds', { schedulesByMed: { 7: [{ id: 11, medication_id: 7, time_of_day: '08:00' }, { id: 12, medication_id: 7, time_of_day: '20:00' }] } }),
    open: () => {
      const d = dialog('#med-sched-editor', 'data-sched-del', ['#sched-time', '#sched-dose']);
      const before = g.__openModal;
      g.__openModal = (/** @type {any} */ opts) => opts.onSave(d.panel);
      try { openMedModal(/** @type {any} */ ({ id: 7, name: 'Vitamin D', active: 1 })); } finally { g.__openModal = before; }
      return d;
    },
    deleteContainer: () => deleteMed(/** @type {any} */ ({ id: 7 })),
  },
};

for (const [name, area] of Object.entries(AREAS)) {
  /** @param {(ctx: { undo: () => any, toasts: string[], api: any }) => Promise<void>} run */
  const withStubs = async (run) => {
    const keep = { api: g.__apiStub, undo: g.__undoStub, yuvomi: g.window.yuvomi };
    /** @type {any} */
    let undo = null;
    /** @type {string[]} */
    const toasts = [];
    g.__undoStub = (/** @type {any} */ opts) => { undo = opts; };
    g.__apiStub = { get: async () => ({ data: [] }), delete: async () => ({}) };
    g.window.yuvomi = { ...keep.yuvomi, showToast: (/** @type {string} */ text, /** @type {string} */ kind) => { if (kind === 'danger') toasts.push(text); } };
    area.setup();
    try { await run({ undo: () => undo, toasts, api: g.__apiStub }); } finally {
      page.setViewStateForTest('labs', { reports: [], selectedReportId: null });
      page.setViewStateForTest('meds', { schedulesByMed: {} });
      g.__apiStub = keep.api; g.__undoStub = keep.undo; g.window.yuvomi = keep.yuvomi;
    }
  };
  /** Ends the undo window as utils/undo-delete.ts does. @param {any} undo */
  const expire = async (undo) => { try { await undo.commit({ keepalive: false }); } catch (err) { await undo.restore(err); } };

  test(`#3698: undo of ${name} shows it in the form opened again, and keeps what is typed there`, () => withStubs(async ({ undo }) => {
    area.open().press(0);
    const again = area.open();
    assert.equal(again.shows(area.row), false, 'precondition: hidden during the undo window');
    again.field(area.typed).value = '7';
    undo().restore();
    assert.equal(again.shows(area.row), true, 'the row is back in the open form');
    assert.equal(again.field(area.typed).value, '7', 'the input stays');
  }));

  test(`#3698: ${name} whose container was deleted here meanwhile ends without an error`, () => withStubs(async ({ undo, toasts, api }) => {
    area.open().press(0);
    await area.deleteContainer();
    api.delete = async () => { throw gone(area.goneRow); };
    await expire(undo());
    assert.deepEqual(toasts, []);
  }));
}

test('#3698: a row that is gone for another reason still says so', async () => {
  // Other ids than above: containers 2 and 7 were deleted here.
  const { commitRowOfContainer, markPendingDelete, pendingDeletes } = await import('../public/pages/health/undo-delete.ts');
  const keep = g.__apiStub;
  try {
    for (const failing of [gone('health_lab_result_not_found'), Object.assign(new Error('x'), { status: 500, data: {} })]) {
      g.__apiStub = { delete: async () => { throw failing; } };
      markPendingDelete('labResults', 40);
      const container = failing.status === 500 ? 2 : 90;
      await assert.rejects(commitRowOfContainer('labResults', 40, container, '/health/results/40'), failing);
      assert.equal(pendingDeletes.labResults.has(40), false);
    }
  } finally { g.__apiStub = keep; }
});
