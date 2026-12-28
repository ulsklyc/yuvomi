/**
 * Test: deleting a saved row of a medication or lab report, around the undo window (#3698)
 * Purpose: the row deletes itself on the server after the undo window, and by then the page may have
 *          moved on: the same form open again (the row has to come back there), the next value half
 *          typed (it has to stay), the whole medication or report deleted (no "no longer exists" for a
 *          row that went with it). A row that is gone for any other reason still says so: the care
 *          grant may be over. A save that finishes after the form was closed and opened again must
 *          not steal that second form, and an unfinished time has to stay while undo redraws.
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

/** A time picker whose visible text can be unfinished while `.value` stays empty. */
function timePicker() {
  const inner = { value: '08:00' };
  return {
    iso: '08:00',
    get value() { return this.iso; },
    set value(next) { this.iso = next || ''; inner.value = this.iso; },
    querySelector(/** @type {string} */ sel) { return sel === '.ydp__input' ? inner : null; },
    focus() {},
    inner,
  };
}

test('#3698: undo keeps an unfinished dose time that is not a complete value yet', () => {
  AREAS['a dose time'].setup();
  const keep = { api: g.__apiStub, undo: g.__undoStub, open: g.__openModal };
  /** @type {any} */
  let undo = null;
  g.__undoStub = (/** @type {any} */ opts) => { undo = opts; };
  g.__apiStub = { get: async () => ({ data: [] }), delete: async () => ({}) };
  /** @type {any} */
  let picker = timePicker();
  /** @type {any} */
  let deleteButtons = [];
  const host = {
    ownerDocument: litDocument, dataset: {}, addEventListener() {},
    replaceChildren(/** @type {any[]} */ ...nodes) {
      const markup = nodesMarkup(nodes);
      picker = timePicker();
      deleteButtons = [...markup.matchAll(/data-sched-del="(\d+)"/g)].map((m) => {
        /** @type {any} */
        const btn = { dataset: { schedDel: m[1] }, addEventListener: (/** @type {string} */ _t, /** @type {() => void} */ fn) => { btn.click = fn; } };
        return btn;
      });
    },
    querySelector: (/** @type {string} */ sel) => (sel === '#sched-time' ? picker : sel === '#sched-dose' ? { value: '' } : null),
    querySelectorAll: (/** @type {string} */ sel) => (sel === '[data-sched-del]' ? deleteButtons : []),
  };
  const panel = {
    isConnected: true,
    querySelector: (/** @type {string} */ sel) => (sel === '#med-sched-editor' ? host : { value: '', checked: false, style: {}, dataset: {}, disabled: false, addEventListener() {} }),
    querySelectorAll: () => [],
  };
  try {
    g.__openModal = (/** @type {any} */ opts) => opts.onSave(panel);
    openMedModal(/** @type {any} */ ({ id: 7, name: 'Vitamin D', active: 1 }));
    deleteButtons[0].click();
    picker.iso = '';
    picker.inner.value = '12:';
    undo.restore();
    assert.equal(picker.inner.value, '12:', 'the unfinished time stays in the field');
  } finally {
    page.setViewStateForTest('meds', { schedulesByMed: {} });
    g.__apiStub = keep.api; g.__undoStub = keep.undo; g.__openModal = keep.open;
  }
});

test('#3698: a dose time saved on a closed form does not take undo away from the form opened again', async () => {
  const morning = { id: 11, medication_id: 7, time_of_day: '08:00' };
  const evening = { id: 12, medication_id: 7, time_of_day: '20:00' };
  page.setViewStateForTest('meds', { schedulesByMed: { 7: [morning, evening] } });
  const keep = { api: g.__apiStub, undo: g.__undoStub, open: g.__openModal };
  /** @type {any} */
  let undo = null;
  /** @type {(value: any) => void} */
  let finishAdd = () => {};
  g.__undoStub = (/** @type {any} */ opts) => { undo = opts; };
  g.__apiStub = {
    get: async () => ({ data: [] }),
    delete: async () => ({}),
    post: () => new Promise((resolve) => { finishAdd = resolve; }),
  };
  /** @param {boolean} connected */
  const make = (connected) => {
    let markup = '';
    /** @type {any[]} */
    let buttons = [];
    /** @type {any} */
    let add = null;
    /** @type {Record<string, any>} */
    const fields = { '#sched-time': { value: '08:00' }, '#sched-dose': { value: '' } };
    const host = {
      ownerDocument: litDocument, dataset: {}, addEventListener() {},
      replaceChildren(/** @type {any[]} */ ...nodes) {
        markup = nodesMarkup(nodes);
        add = { disabled: false, click: () => {}, addEventListener(/** @type {string} */ type, /** @type {any} */ fn) { if (type === 'click') add.click = () => fn({ currentTarget: add }); } };
        buttons = [...markup.matchAll(/data-sched-del="(\d+)"/g)].map((m) => {
          /** @type {any} */
          const btn = { dataset: { schedDel: m[1] }, addEventListener: (/** @type {string} */ _t, /** @type {() => void} */ fn) => { btn.click = fn; } };
          return btn;
        });
      },
      querySelector: (/** @type {string} */ sel) => (sel === '[data-action="sched-add"]' ? add : fields[sel] ?? null),
      querySelectorAll: (/** @type {string} */ sel) => (sel === '[data-sched-del]' ? buttons : []),
    };
    const panel = { isConnected: connected, querySelector: (/** @type {string} */ sel) => (sel === '#med-sched-editor' ? host : { value: '', checked: false, style: {}, dataset: {}, disabled: false, addEventListener() {} }), querySelectorAll: () => [] };
    return { panel, press: (/** @type {number} */ i) => buttons[i].click(), add: () => add.click(), shows: (/** @type {number} */ id) => markup.includes(`data-sched-del="${id}"`) };
  };
  try {
    const first = make(true);
    g.__openModal = (/** @type {any} */ opts) => opts.onSave(first.panel);
    openMedModal(/** @type {any} */ ({ id: 7, name: 'Vitamin D', active: 1 }));
    const pending = first.add();
    first.panel.isConnected = false;
    const again = make(true);
    g.__openModal = (/** @type {any} */ opts) => opts.onSave(again.panel);
    openMedModal(/** @type {any} */ ({ id: 7, name: 'Vitamin D', active: 1 }));
    again.press(0);
    assert.equal(again.shows(11), false, 'precondition: the deleted time is hidden');
    finishAdd({ data: { id: 13, medication_id: 7, time_of_day: '09:00' } });
    await pending;
    assert.equal(again.shows(13), true, 'the finished save shows on the form that is open');
    undo.restore();
    assert.equal(again.shows(11), true, 'undo puts the time back on the form that is open');
  } finally {
    page.setViewStateForTest('meds', { schedulesByMed: {} });
    g.__apiStub = keep.api; g.__undoStub = keep.undo; g.__openModal = keep.open;
  }
});

/**
 * @param {boolean} reloaded The list of reports was loaded again, without the new value, before the save finished.
 * @param {boolean} [edited] The save changes the value that is deleted meanwhile, instead of adding one.
 */
const labValueSavedOnClosedForm = async (reloaded, edited = false) => {
  const report = { id: 2, report_date: '2026-01-01', results: [{ id: 4, analyte: 'Hb', value_num: 14 }, { id: 5, analyte: 'CRP', value_num: 3 }] };
  page.setViewStateForTest('labs', { reports: [report], selectedReportId: 2 });
  const keep = { api: g.__apiStub, undo: g.__undoStub };
  /** @type {any} */
  let undo = null;
  /** @type {(value: any) => void} */
  let finishAdd = () => {};
  g.__undoStub = (/** @type {any} */ opts) => { undo = opts; };
  g.__apiStub = {
    get: async () => ({ data: [] }),
    delete: async () => ({}),
    post: () => new Promise((resolve) => { finishAdd = resolve; }),
    patch: () => new Promise((resolve) => { finishAdd = resolve; }),
  };
  /** @param {boolean} connected */
  const make = (connected) => {
    let markup = '';
    /** @type {any[]} */
    let buttons = [];
    /** @type {any} */
    let add = null;
    /** @type {Record<string, any>} */
    const fields = {
      '#res-analyte': { value: 'Ferritin' },
      '#res-value': { value: '40', validity: {}, addEventListener() {}, dispatchEvent() {} },
      '#res-unit': { value: '' },
      '#res-ref-low': { value: '', addEventListener() {} },
      '#res-ref-high': { value: '', addEventListener() {} },
      '#res-flag-preview': { replaceChildren() {} },
    };
    const host = {
      ownerDocument: litDocument, dataset: {}, addEventListener() {},
      replaceChildren(/** @type {any[]} */ ...nodes) {
        markup = nodesMarkup(nodes);
        add = { disabled: false, click: () => {}, addEventListener(/** @type {string} */ type, /** @type {any} */ fn) { if (type === 'click') add.click = () => fn({ currentTarget: add }); } };
        buttons = [...markup.matchAll(/data-result-del="(\d+)"/g)].map((m) => {
          /** @type {any} */
          const btn = { dataset: { resultDel: m[1] }, addEventListener: (/** @type {string} */ _t, /** @type {() => void} */ fn) => { btn.click = fn; } };
          return btn;
        });
      },
      querySelector: (/** @type {string} */ sel) => (sel === '[data-action="res-add"], [data-action="res-save"]' ? add : fields[sel] ?? null),
      querySelectorAll: (/** @type {string} */ sel) => (sel === '[data-result-del]' ? buttons : []),
    };
    const panel = { isConnected: connected, querySelector: (/** @type {string} */ sel) => (sel === '#lab-results-editor' ? host : null) };
    return { panel, press: (/** @type {number} */ i) => buttons[i].click(), add: () => add.click(), shows: (/** @type {number} */ id) => markup.includes(`data-result-del="${id}"`) };
  };
  try {
    const first = make(true);
    renderResultEditor(/** @type {any} */ (first.panel), labs.reports[0], edited ? { editId: 4 } : undefined);
    const pending = first.add();
    first.panel.isConnected = false;
    if (reloaded) page.setViewStateForTest('labs', { reports: [structuredClone(report)], selectedReportId: 2 });
    const again = make(true);
    renderResultEditor(/** @type {any} */ (again.panel), labs.reports[0]);
    again.press(0);
    assert.equal(again.shows(4), false, 'precondition: the deleted value is hidden');
    finishAdd({ data: { id: edited ? 4 : 6, analyte: 'Ferritin', value_num: 40 } });
    await pending;
    if (edited) {
      assert.equal(again.shows(4), false, 'the late save does not bring the deleted value back');
      assert.deepEqual(labs.reports[0].results?.map((/** @type {any} */ r) => r.id), [5]);
      return;
    }
    assert.equal(again.shows(6), true, 'the finished save shows on the form that is open');
    assert.equal(labs.reports[0].results?.filter((/** @type {any} */ r) => r.id === 6).length, 1, 'and in the list, once');
    undo.restore();
    assert.equal(again.shows(4), true, 'undo puts the value back on the form that is open');
  } finally {
    page.setViewStateForTest('labs', { reports: [], selectedReportId: null });
    g.__apiStub = keep.api; g.__undoStub = keep.undo;
  }
};

test('#3698: a lab value saved on a closed form does not take undo away from the form opened again', () => labValueSavedOnClosedForm(false));
test('#3808: a lab value saved on a closed form is there after the reports were loaded again', () => labValueSavedOnClosedForm(true));
test('#3808: a lab value deleted while its change is still being saved stays deleted', async () => {
  await labValueSavedOnClosedForm(false, true);
  await labValueSavedOnClosedForm(true, true);
});

test('#3864: a value added on a closed form, then deleted after the reports were loaded again, is not put back by the late save', async () => {
  const report = { id: 2, report_date: '2026-01-01', results: [{ id: 4, analyte: 'Hb', value_num: 14 }] };
  page.setViewStateForTest('labs', { reports: [report], selectedReportId: 2 });
  const keep = { api: g.__apiStub, undo: g.__undoStub };
  /** @type {(value: any) => void} */
  let finishAdd = () => {};
  g.__undoStub = () => {};
  g.__apiStub = {
    get: async () => ({ data: [] }),
    delete: async () => ({}),
    post: () => new Promise((resolve) => { finishAdd = resolve; }),
  };
  /** @param {boolean} connected */
  const make = (connected) => {
    let markup = '';
    /** @type {any[]} */
    let buttons = [];
    /** @type {any} */
    let add = null;
    /** @type {Record<string, any>} */
    const fields = {
      '#res-analyte': { value: 'Ferritin' },
      '#res-value': { value: '40', validity: {}, addEventListener() {}, dispatchEvent() {} },
      '#res-unit': { value: '' },
      '#res-ref-low': { value: '', addEventListener() {} },
      '#res-ref-high': { value: '', addEventListener() {} },
      '#res-flag-preview': { replaceChildren() {} },
    };
    const host = {
      ownerDocument: litDocument, dataset: {}, addEventListener() {},
      replaceChildren(/** @type {any[]} */ ...nodes) {
        markup = nodesMarkup(nodes);
        add = { disabled: false, click: () => {}, addEventListener(/** @type {string} */ type, /** @type {any} */ fn) { if (type === 'click') add.click = () => fn({ currentTarget: add }); } };
        buttons = [...markup.matchAll(/data-result-del="(\d+)"/g)].map((m) => {
          /** @type {any} */
          const btn = { dataset: { resultDel: m[1] }, addEventListener: (/** @type {string} */ _t, /** @type {() => void} */ fn) => { btn.click = fn; } };
          return btn;
        });
      },
      querySelector: (/** @type {string} */ sel) => (sel === '[data-action="res-add"], [data-action="res-save"]' ? add : fields[sel] ?? null),
      querySelectorAll: (/** @type {string} */ sel) => (sel === '[data-result-del]' ? buttons : []),
    };
    const panel = { isConnected: connected, querySelector: (/** @type {string} */ sel) => (sel === '#lab-results-editor' ? host : null) };
    return {
      panel,
      add: () => add.click(),
      pressId: (/** @type {number} */ id) => buttons.find((b) => b.dataset.resultDel === String(id)).click(),
      shows: (/** @type {number} */ id) => markup.includes(`data-result-del="${id}"`),
    };
  };
  try {
    const first = make(true);
    renderResultEditor(/** @type {any} */ (first.panel), labs.reports[0]);
    const pending = first.add();
    first.panel.isConnected = false;
    // The report is reloaded while the save is still in flight: the server
    // already stored the new value (id 6), the page just does not know its
    // own request produced it yet.
    const reloaded = structuredClone(report);
    reloaded.results.push({ id: 6, analyte: 'Ferritin', value_num: 40 });
    page.setViewStateForTest('labs', { reports: [reloaded], selectedReportId: 2 });
    const again = make(true);
    renderResultEditor(/** @type {any} */ (again.panel), labs.reports[0]);
    assert.equal(again.shows(6), true, 'precondition: the new value is there after the reload');
    again.pressId(6);
    assert.equal(again.shows(6), false, 'precondition: deleted locally, pending its undo window');
    finishAdd({ data: { id: 6, analyte: 'Ferritin', value_num: 40 } });
    await pending;
    assert.equal(again.shows(6), false, 'the late save does not bring the deleted value back');
    assert.deepEqual(labs.reports[0].results?.map((/** @type {any} */ r) => r.id), [4]);
  } finally {
    page.setViewStateForTest('labs', { reports: [], selectedReportId: null });
    g.__apiStub = keep.api; g.__undoStub = keep.undo;
  }
});

test('#3864: an older save answer does not overwrite a newer one for the same value', async () => {
  const report = { id: 2, report_date: '2026-01-01', results: [{ id: 44, analyte: 'Hb', value_num: 14 }] };
  page.setViewStateForTest('labs', { reports: [report], selectedReportId: 2 });
  const keep = { api: g.__apiStub, undo: g.__undoStub };
  /** @type {Array<(value: any) => void>} */
  const finishers = [];
  g.__undoStub = () => {};
  g.__apiStub = {
    get: async () => ({ data: [] }),
    delete: async () => ({}),
    patch: () => new Promise((resolve) => { finishers.push(resolve); }),
  };
  /** @param {boolean} connected */
  const make = (connected) => {
    /** @type {any} */
    let save = null;
    /** @type {Record<string, any>} */
    const fields = {
      '#res-analyte': { value: 'Hb' },
      '#res-value': { value: '14', validity: {}, addEventListener() {}, dispatchEvent() {} },
      '#res-unit': { value: '' },
      '#res-ref-low': { value: '', addEventListener() {} },
      '#res-ref-high': { value: '', addEventListener() {} },
      '#res-flag-preview': { replaceChildren() {} },
    };
    const host = {
      ownerDocument: litDocument, dataset: {}, addEventListener() {},
      replaceChildren() {
        save = { disabled: false, click: () => {}, addEventListener(/** @type {string} */ type, /** @type {any} */ fn) { if (type === 'click') save.click = () => fn({ currentTarget: save }); } };
      },
      querySelector: (/** @type {string} */ sel) => (sel === '[data-action="res-add"], [data-action="res-save"]' ? save : fields[sel] ?? null),
      querySelectorAll: () => [],
    };
    const panel = { isConnected: connected, querySelector: (/** @type {string} */ sel) => (sel === '#lab-results-editor' ? host : null) };
    return { panel, field: (/** @type {string} */ id) => fields[id], save: () => save.click() };
  };
  try {
    const first = make(true);
    renderResultEditor(/** @type {any} */ (first.panel), labs.reports[0], { editId: 44 });
    first.field('#res-value').value = '20';
    const p1 = first.save();
    first.panel.isConnected = false;

    const again = make(true);
    renderResultEditor(/** @type {any} */ (again.panel), labs.reports[0], { editId: 44 });
    again.field('#res-value').value = '30';
    const p2 = again.save();

    // The save started second (the newer edit) answers first.
    finishers[1]({ data: { id: 44, analyte: 'Hb', value_num: 30 } });
    await p2;
    assert.equal(labs.reports[0].results?.find((/** @type {any} */ r) => r.id === 44)?.value_num, 30, 'precondition: the newer save applied');
    // The save started first (the older edit) answers late.
    finishers[0]({ data: { id: 44, analyte: 'Hb', value_num: 20 } });
    await p1;
    assert.equal(labs.reports[0].results?.find((/** @type {any} */ r) => r.id === 44)?.value_num, 30, 'the late, older answer does not overwrite the newer value');
  } finally {
    page.setViewStateForTest('labs', { reports: [], selectedReportId: null });
    g.__apiStub = keep.api; g.__undoStub = keep.undo;
  }
});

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
