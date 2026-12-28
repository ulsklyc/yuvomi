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
  return { panel, press: (/** @type {number} */ i) => buttons[i].click(), field: (/** @type {string} */ id) => fields[id], markup: () => markup, shows: (/** @type {number} */ id) => markup.includes(`${del}="${id}"`) };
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
      undo.restore();
      assert.equal(labs.reports[0].results?.find((/** @type {any} */ r) => r.id === 4)?.value_num, 40, 'undo shows the value the server holds (#4095)');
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

test('#3864: a late add response does not restore a deleted lab value', async () => {
  const { markPendingDelete, pendingDeletes } = await import('../public/pages/health/undo-delete.ts');
  const keep = { api: g.__apiStub, undo: g.__undoStub };
  const report = { id: 3, report_date: '2026-01-01', results: [{ id: 10, analyte: 'Iron', value_num: 20 }] };
  /** @type {(v: any) => void} */
  let finishAdd = () => {};
  g.__apiStub = { post: () => new Promise((resolve) => { finishAdd = resolve; }) };
  g.__undoStub = () => {};
  page.setViewStateForTest('labs', { reports: [structuredClone(report)], selectedReportId: 3 });
  /** @type {any} */
  let addBtn = null;
  /** @type {Record<string, any>} */
  const fields = {
    '#res-analyte': { value: 'Ferritin' },
    '#res-value': { value: '40', validity: { badInput: false }, addEventListener() {}, dispatchEvent() {} },
    '#res-unit': { value: '' },
    '#res-ref-low': { value: '', addEventListener() {} },
    '#res-ref-high': { value: '', addEventListener() {} },
    '#res-flag-preview': { replaceChildren() {} },
  };
  const host = {
    ownerDocument: litDocument,
    dataset: {},
    addEventListener() {},
    replaceChildren() {
      addBtn = {
        disabled: false,
        addEventListener(/** @type {string} */ ev, /** @type {(e: any) => any} */ fn) {
          if (ev === 'click') addBtn.click = () => fn({ currentTarget: addBtn });
        },
        click: async () => {},
      };
    },
    querySelector: (/** @type {string} */ sel) => (sel === '[data-action="res-add"], [data-action="res-save"]' ? addBtn : fields[sel] ?? null),
    querySelectorAll: () => [],
  };
  const panel = { isConnected: true, querySelector: (/** @type {string} */ sel) => (sel === '#lab-results-editor' ? host : null), querySelectorAll: () => [] };
  try {
    renderResultEditor(/** @type {any} */ (panel), labs.reports[0]);
    const pending = addBtn.click();
    panel.isConnected = false;
    markPendingDelete('labResults', 11);
    finishAdd({ data: { id: 11, analyte: 'Ferritin', value_num: 40 } });
    await pending;
    assert.deepEqual(labs.reports[0].results?.map((/** @type {any} */ r) => r.id), [10]);
  } finally {
    pendingDeletes.labResults.delete(11);
    page.setViewStateForTest('labs', { reports: [], selectedReportId: null });
    g.__apiStub = keep.api; g.__undoStub = keep.undo;
  }
});

/**
 * Value 10 is 20; two forms save 30 and then 40 before either is answered. The server
 * writes in the order `writes`, the answers come in the order `answers`.
 * @param {{ writes: number[], answers: number[], failing?: number, bothFail?: boolean, onLoad?: (press: (value: string) => Promise<void>) => any }} plan
 *   failing: which of the two fails; onLoad: runs while the list loads, its answer replaces the list
 * @returns {Promise<{ sent: number[], stored: number, loads: number, error: boolean, shown: number | null | undefined }>}
 */
const twoSavesOfOneLabValue = async ({ writes, answers, failing, bothFail = false, onLoad }) => {
  const keep = { api: g.__apiStub, undo: g.__undoStub };
  /** @type {number[]} */
  const sent = [];
  /** @type {{ resolve: (v: any) => void, reject: (e: any) => void }[]} */
  const out = [];
  let stored = 20;
  const list = () => [{ id: 3, report_date: '2026-01-01', results: [{ id: 10, analyte: 'Iron', value_num: stored }] }];
  let loads = 0;
  g.__apiStub = {
    get: async () => {
      const read = { data: list() };
      loads += 1;
      return (loads === 1 && await onLoad?.(press)) || read;
    },
    patch: (/** @type {string} */ _path, /** @type {any} */ body) => {
      sent.push(body.value_num);
      if (sent.length > 2) {
        stored = body.value_num;
        return Promise.resolve({ data: { id: 10, analyte: 'Iron', value_num: stored } });
      }
      return new Promise((resolve, reject) => { out.push({ resolve, reject }); });
    },
  };
  page.setViewStateForTest('labs', { reports: list(), selectedReportId: 3 });
  const press = (/** @type {string} */ value) => {
    /** @type {any} */
    let save = null;
    const field = (/** @type {string} */ v) => ({ value: v, validity: {}, addEventListener() {}, dispatchEvent() {}, setAttribute() {}, focus() {} });
    /** @type {Record<string, any>} */
    const fields = { '#res-analyte': field('Iron'), '#res-value': field(value), '#res-unit': field(''), '#res-ref-low': field(''), '#res-ref-high': field(''), '#res-flag-preview': { replaceChildren() {} } };
    const host = {
      ownerDocument: litDocument, dataset: {}, addEventListener() {},
      replaceChildren() { save = { disabled: false, addEventListener(/** @type {string} */ _t, /** @type {any} */ fn) { save.click = () => fn({ currentTarget: save }); } }; },
      querySelector: (/** @type {string} */ sel) => (sel === '[data-action="res-add"], [data-action="res-save"]' ? save : fields[sel] ?? null),
      querySelectorAll: () => [],
    };
    const panel = { isConnected: true, querySelector: (/** @type {string} */ sel) => (sel === '#lab-results-editor' ? host : null), querySelectorAll: () => [] };
    renderResultEditor(/** @type {any} */ (panel), labs.reports[0], { editId: 10 });
    const done = save.click();
    panel.isConnected = false;
    return done;
  };
  try {
    const both = [press('30'), press('40')];
    assert.deepEqual(sent, [30, 40], 'the second does not wait for the first: a closed page would lose it');
    for (const n of writes) if (n !== failing && !bothFail) stored = sent[n];
    for (const n of answers) {
      if (n === failing || bothFail) out[n].reject(Object.assign(new Error('offline'), { status: 0 }));
      else out[n].resolve({ data: { id: 10, analyte: 'Iron', value_num: sent[n] } });
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    }
    await Promise.all(both);
    return { sent, stored, loads, error: Boolean(labs.error), shown: labs.reports[0].results?.[0].value_num };
  } finally {
    page.setViewStateForTest('labs', { reports: [], selectedReportId: null, personId: null, error: null });
    g.__apiStub = keep.api; g.__undoStub = keep.undo;
  }
};

for (const writes of [[0, 1], [1, 0]]) {
  for (const answers of [[0, 1], [1, 0]]) {
    test(`#3864: two saves of one value, written ${writes}, answered ${answers}: the page shows what is stored`, async () => {
      const { stored, shown } = await twoSavesOfOneLabValue({ writes, answers });
      assert.equal(stored, writes[1] ? 40 : 30);
      assert.equal(shown, stored);
      for (const failing of [0, 1]) {
        const one = await twoSavesOfOneLabValue({ writes, answers, failing });
        assert.equal(one.shown, one.stored, `save ${failing} fails`);
      }
    });
  }
}

test('#3864: a save made while the list loads is not covered by that load', async () => {
  const { sent, stored, shown } = await twoSavesOfOneLabValue({ writes: [0, 1], answers: [0, 1], onLoad: async (press) => { await press('50'); } });
  assert.deepEqual({ sent, stored, shown }, { sent: [30, 40, 50], stored: 50, shown: 50 });
});

test('#3864: the form open after the load shows the loaded values, also of another report', async () => {
  const rows = (/** @type {number} */ value) => [
    { id: 3, report_date: '2026-01-01', results: [{ id: 10, analyte: 'Iron', value_num: 40 }] },
    { id: 4, report_date: '2026-01-02', results: [{ id: 12, analyte: 'CRP', value_num: value }] },
  ];
  const d = dialog('#lab-results-editor', 'data-result-del', ['#res-analyte', '#res-value']);
  await twoSavesOfOneLabValue({
    writes: [0, 1], answers: [0, 1],
    onLoad: () => {
      page.setViewStateForTest('labs', { reports: rows(7) });
      renderResultEditor(d.panel, labs.reports[1]);
      assert.match(d.markup(), /row__value[^>]*>\s*7\b/, 'reach: the form shows the older value');
      d.field('#res-analyte').value = 'Ferritin';
      return { data: rows(99) };
    },
  });
  assert.match(d.markup(), /row__value[^>]*>\s*99\b/);
  assert.equal(d.field('#res-analyte').value, 'Ferritin', 'what is being typed stays');
});

test('#3864: a load that fails after two saves leaves the list on the page', async () => {
  const { shown, error } = await twoSavesOfOneLabValue({ writes: [0, 1], answers: [0, 1], onLoad: () => { throw new Error('offline'); } });
  assert.deepEqual({ shown, error }, { shown: 40, error: false });
});

test('#3864: two saves that both fail load nothing', async () => {
  const { shown, error, loads } = await twoSavesOfOneLabValue({ writes: [0, 1], answers: [0, 1], bothFail: true });
  assert.deepEqual({ shown, error, loads }, { shown: 20, error: false, loads: 0 });
});

test('#3864: the list of the person before does not come back over the one picked meanwhile', async () => {
  const { shown } = await twoSavesOfOneLabValue({
    writes: [0, 1], answers: [0, 1],
    onLoad: () => {
      page.setViewStateForTest('labs', { personId: 2, reports: [{ id: 4, report_date: '2026-01-02', results: [{ id: 12, analyte: 'Iron', value_num: 7 }] }] });
      return null;
    },
  });
  assert.equal(shown, 7);
});

/**
 * Loads of the lab page that overlap: each step starts one or lets one end.
 * @param {(on: { begin: (load: () => Promise<void>) => void, end: (n: number, ids: number[] | null) => Promise<void> }) => Promise<void>} steps
 */
const overlappingLabLoads = async (steps) => {
  const keep = g.__apiStub;
  /** @type {{ resolve: (v: any) => void, reject: (e: any) => void }[]} */
  const out = [];
  /** @type {Promise<void>[]} */
  const runs = [];
  g.__apiStub = { get: () => new Promise((resolve, reject) => { out.push({ resolve, reject }); }) };
  page.setViewStateForTest('labs', { reports: [{ id: 3, report_date: '2026-01-01', results: [] }], selectedReportId: 3, personId: 1, error: null });
  try {
    await steps({
      begin: (load) => { runs.push(load().catch(() => {})); },
      end: async (n, ids) => {
        if (ids) out[n].resolve({ data: ids.map((id) => ({ id, report_date: '2026-01-01', results: [] })) });
        else out[n].reject(new Error('offline'));
        await runs[n];
      },
    });
    return { ids: labs.reports.map((/** @type {any} */ r) => r.id), error: Boolean(labs.error) };
  } finally {
    page.setViewStateForTest('labs', { reports: [], selectedReportId: null, personId: null, error: null });
    g.__apiStub = keep;
  }
};

test('#3864: a lab load that ends late does not cover a newer one', async () => {
  const { refreshLabs, reloadLabs } = await import('../public/pages/health/views/labs.ts');
  const pick = (/** @type {number} */ personId) => page.setViewStateForTest('labs', { personId });

  assert.deepEqual(await overlappingLabLoads(async ({ begin, end }) => {
    begin(refreshLabs); begin(reloadLabs);
    await end(1, [3, 5]); await end(0, [3]);
  }), { ids: [3, 5], error: false }, 'a report added meanwhile stays');

  assert.deepEqual(await overlappingLabLoads(async ({ begin, end }) => {
    begin(refreshLabs); pick(2); begin(reloadLabs);
    await end(1, null); await end(0, [3]);
  }), { ids: [3], error: true }, 'the error of the person picked stays, no rows of the other under their name');

  assert.deepEqual(await overlappingLabLoads(async ({ begin, end }) => {
    begin(reloadLabs); begin(reloadLabs);
    await end(1, [3, 5]); await end(0, null);
  }), { ids: [3, 5], error: false }, 'a late failure does not take the list away');

  assert.deepEqual(await overlappingLabLoads(async ({ begin, end }) => {
    pick(2); begin(reloadLabs); begin(refreshLabs);
    await end(1, null); await end(0, [7]);
  }), { ids: [7], error: false }, 'a quiet load that fails does not stop the older one');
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

/**
 * The editor of report 2 on real nodes, with saves that wait for `answer(i, row)`.
 * @param {(ctx: { field: (sel: string) => any, open: (id: number) => void, save: () => any, sent: any[], answer: (i: number, row: any) => Promise<void>, fail: (i: number) => Promise<void> }) => Promise<void>} run
 */
async function withLabForm(run) {
  const keep = { api: g.__apiStub, yuvomi: g.window.yuvomi, Event: g.Event };
  // The tree of the test sets the target itself, which an Event of Node refuses.
  g.Event = class { constructor(/** @type {string} */ type) { this.type = type; } };
  /** @type {any[]} */
  const sent = [];
  /** @type {{ resolve: (v: any) => void, reject: (e: any) => void }[]} */
  const out = [];
  const hold = (/** @type {string} */ verb) => (/** @type {string} */ path, /** @type {any} */ body) => {
    sent.push([verb, path, body]);
    return new Promise((resolve, reject) => { out.push({ resolve, reject }); });
  };
  const rows = [{ id: 41, analyte: 'Hb', value_num: 14, unit: 'g/dL', ref_low: 13, ref_high: 17 }, { id: 51, analyte: 'CRP', value_num: 3, unit: 'mg/L' }];
  g.__apiStub = { get: async () => ({ data: structuredClone(labs.reports) }), post: hold('POST'), patch: hold('PATCH') };
  g.window.yuvomi = { ...keep.yuvomi, showToast() {} };
  page.setViewStateForTest('labs', { reports: [{ id: 2, report_date: '2026-01-01', results: rows }], selectedReportId: 2 });
  const panel = litDocument.createElement('div');
  const host = litDocument.createElement('div');
  host.id = 'lab-results-editor';
  panel.append(host);
  litDocument.body.append(panel);
  const settled = () => new Promise((resolve) => { setTimeout(resolve, 5); });
  try {
    renderResultEditor(/** @type {any} */ (panel), labs.reports[0]);
    await run({
      field: (sel) => host.querySelector(sel),
      open: (id) => /** @type {any} */ (host.querySelector(`[data-result-edit="${id}"]`)).click(),
      save: () => host.querySelector('[data-action="res-add"], [data-action="res-save"]'),
      sent,
      answer: async (i, row) => { out[i].resolve({ data: row }); await settled(); },
      fail: async (i) => { out[i].reject(new Error('offline')); await settled(); },
    });
  } finally {
    panel.remove();
    page.setViewStateForTest('labs', { reports: [], selectedReportId: null });
    g.__apiStub = keep.api; g.window.yuvomi = keep.yuvomi; g.Event = keep.Event;
  }
}

test('#4085: the answer to one value keeps what is typed at another one opened meanwhile', () => withLabForm(async ({ field, open, save, answer }) => {
  open(41);
  field('#res-value').value = '15';
  save().click();
  open(51);
  field('#res-value').value = '7';
  await answer(0, { id: 41, analyte: 'Hb', value_num: 15, unit: 'g/dL', ref_low: 13, ref_high: 17 });
  assert.equal(field('#res-analyte').value, 'CRP', 'the second value is still open');
  assert.equal(field('#res-value').value, '7', 'with what was typed');
  assert.equal(field('[data-result-edit="41"]').textContent.includes('15'), true, 'and the list shows the first one saved');
}));

test('#4085: the answer to an added value keeps the next one typed into the same form', () => withLabForm(async ({ field, save, sent, answer }) => {
  field('#res-analyte').value = 'Iron';
  field('#res-value').value = '80';
  save().click();
  field('#res-analyte').value = 'Zinc';
  await answer(0, { id: 6, analyte: 'Iron', value_num: 80 });
  assert.equal(field('#res-analyte').value, 'Zinc');
  assert.equal(save().disabled, false, 'and it can be saved');
  save().click();
  assert.equal(sent.length, 2);
  await answer(1, { id: 7, analyte: 'Zinc', value_num: 80 });
  assert.equal(field('#res-analyte').value, '', 'the form its own answer finds unchanged starts afresh');
}));

test('#4085: an edit sends only the fields somebody changed', () => withLabForm(async ({ field, open, save, sent, answer }) => {
  open(41);
  field('#res-unit').value = 'g/l';
  field('#res-ref-high').value = '';
  save().click();
  assert.deepEqual(sent[0], ['PATCH', '/health/results/41', { unit: 'g/l', ref_high: null }]);
  await answer(0, { id: 41, analyte: 'Hb', value_num: 14, unit: 'g/l', ref_low: 13, ref_high: null });
}));

test('#4085: a redraw shows the new value in a field nobody touched and keeps the edited one', () => withLabForm(async ({ field, open, save, sent, answer }) => {
  open(41);
  field('#res-value').value = '15';
  save().click();
  open(41);
  assert.equal(field('#res-value').value, '14', 'precondition: the older value, the answer is still out');
  field('#res-unit').value = 'g/l';
  await answer(0, { id: 41, analyte: 'Hb', value_num: 15, unit: 'g/dL', ref_low: 13, ref_high: 17 });
  assert.equal(field('#res-value').value, '15');
  assert.equal(field('#res-unit').value, 'g/l');
  save().click();
  assert.deepEqual(sent[1][2], { unit: 'g/l' });
  await answer(1, { id: 41, analyte: 'Hb', value_num: 15, unit: 'g/l', ref_low: 13, ref_high: 17 });
}));

test('#4085: a redraw while a new value is on its way does not offer to add it again', () => withLabForm(async ({ field, open, save, sent, answer, fail }) => {
  open(41);
  field('#res-value').value = '15';
  save().click();
  field('[data-action="res-edit-cancel"]').click();
  field('#res-analyte').value = 'Iron';
  field('#res-value').value = '80';
  save().click();
  await answer(0, { id: 41, analyte: 'Hb', value_num: 15, unit: 'g/dL', ref_low: 13, ref_high: 17 });
  assert.equal(field('#res-analyte').value, 'Iron', 'precondition: the form was drawn again with its input');
  assert.equal(save().disabled, true);
  // The button of a browser takes no click while disabled; the handler holds on its own as well.
  save().disabled = false;
  save().click();
  assert.equal(sent.filter(([verb]) => verb === 'POST').length, 1, 'sent once');
  await fail(1);
  assert.equal(save().disabled, false, 'a save that failed can be tried again');
  assert.equal(field('#res-value').value, '80');
}));

test('#4085: a unit added while a new value is on its way does not store the value twice', () => withLabForm(async ({ field, save, sent, answer }) => {
  field('#res-analyte').value = 'Iron';
  field('#res-value').value = '80';
  save().click();
  field('#res-analyte').value = 'Iron ';
  field('#res-unit').value = 'ug/dL';
  field('#res-unit').dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(save().disabled, true, 'the same analyte waits for its answer');
  save().disabled = false;
  save().click();
  assert.equal(sent.length, 1, 'sent once');
  await answer(0, { id: 6, analyte: 'Iron', value_num: 80 });
  assert.equal(field('#res-unit').value, 'ug/dL', 'what was typed since stays');
  save().click();
  assert.deepEqual(sent[1], ['PATCH', '/health/results/6', { unit: 'ug/dL' }], 'and corrects the stored value');
  await answer(1, { id: 6, analyte: 'Iron', value_num: 80, unit: 'ug/dL' });
}));

test('#4085: another analyte typed into a form that went on as an edit is a new value again', () => withLabForm(async ({ field, save, sent, answer }) => {
  field('#res-analyte').value = 'Iron';
  field('#res-value').value = '80';
  save().click();
  field('#res-value').value = '5';
  await answer(0, { id: 6, analyte: 'Iron', value_num: 80 });
  field('#res-analyte').value = 'Zinc';
  field('#res-analyte').dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(save().dataset.action, 'res-add', 'the form offers to add');
  assert.deepEqual([field('#res-analyte').value, field('#res-value').value], ['Zinc', '5'], 'and keeps its input');
  save().click();
  assert.deepEqual(sent.slice(1), [['POST', '/health/labs/2/results', { analyte: 'Zinc', value_num: 5 }]], 'the stored value is not overwritten');
  await answer(1, { id: 7, analyte: 'Zinc', value_num: 5 });
}));

test('#4085: the same holds when no input event came before the tap', () => withLabForm(async ({ field, save, sent, answer }) => {
  field('#res-analyte').value = 'Iron';
  field('#res-value').value = '80';
  save().click();
  field('#res-value').value = '5';
  await answer(0, { id: 6, analyte: 'Iron', value_num: 80 });
  field('#res-analyte').value = 'Zinc';
  save().click();
  assert.equal(sent[1][0], 'POST');
  await answer(1, { id: 7, analyte: 'Zinc', value_num: 5 });
  assert.equal(field('#res-analyte').value, '', 'and its form starts afresh');
}));

test('#4085: deleting another value keeps what is typed in the form', () => withLabForm(async ({ field, open }) => {
  const keep = g.__undoStub;
  g.__undoStub = () => {};
  const { pendingDeletes } = await import('../public/pages/health/undo-delete.ts');
  try {
    open(41);
    field('#res-value').value = '15';
    field('[data-result-del="51"]').click();
    assert.equal(field('[data-result-edit="51"]') === null, true, 'precondition: the row is gone');
    assert.equal(field('#res-analyte').value, 'Hb');
    assert.equal(field('#res-value').value, '15');
    field('[data-result-del="41"]').click();
    assert.equal(field('#res-value').value, '', 'without its own row the form starts afresh');
  } finally {
    pendingDeletes.labResults.delete(41);
    pendingDeletes.labResults.delete(51);
    g.__undoStub = keep;
  }
}));
