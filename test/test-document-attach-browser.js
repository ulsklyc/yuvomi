/**
 * Module: the attachment field and its document picker in the browser (phase 4, R3)
 * Purpose: what a person does with components/document-attach.ts, on real nodes with real
 *          requests: names stay text, a chip opens its document where the browser can show it,
 *          the picker lists, searches and takes over, every way out of it leaves the field as it
 *          was and gives the focus back, a file waits as a chip until the form is saved. Written
 *          against the string markup before the file was redrawn with lit-html: the suite reads
 *          the drawn page only, never the source.
 * Run: npm run test:document-attach-browser (builds the test layout first; hangs in
 *      test:document-guards and in the CI job `renderer-browser`)
 *
 * NOT HERE: which level of the documents module draws what (test:module-write-access; what the
 * drawn field then does with a dropped file stands here), the look
 * (the page masters components-tasks/admin-attach-*), the picker under a toast
 * (test:toast-dialog-browser).
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';
import { appStylesheets } from './page-golden.js';

process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const MODULE = '/components/document-attach.js';
const PERMISSIONS = '/permissions.js';
const DOCUMENTS = '/api/v1/documents';
const MARKUP = '<img src=x onerror="window.__xss=1">&amp;';
const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;
/** Every write the page sent: method, path, body. @type {Array<[string, string, any]>} */
const sent = [];

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness, {
    scripts: ['/lucide.min.js', '/lucide-scope.js'],
    styles: appStylesheets(await (await fetch(`${harness.baseUrl}/`)).text()),
  });
  components.page.on('request', (req) => {
    if (req.method() === 'GET') return;
    const body = req.postData();
    sent.push([req.method(), new URL(req.url()).pathname, body ? JSON.parse(body) : null]);
  });
  // The back gesture reaches an overlay through the router; the empty page has none.
  await components.page.evaluate(async (path) => {
    const { handleBackNavigation } = await import(path);
    addEventListener('popstate', () => { void handleBackNavigation(); });
  }, '/utils/overlay-history.js');
});

afterEach(async () => {
  // A picker left open holds the page behind it inert: it goes the way a person closes it.
  await components.page.evaluate(() => /** @type {HTMLElement | null} */ (document.querySelector('.doc-attach-picker [data-picker-close]'))?.click());
  await components.clear();
  await components.page.evaluate(async (path) => (await import(path)).clearPermissions(), PERMISSIONS);
  sent.length = 0;
  // A refused request is part of a case: the browser reports the status itself.
  assert.deepEqual(components.takeErrors().filter((e) => !/status of 500/.test(e)), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

/** Draws the field and wires it; `window.__field` keeps the controller. @param {any} [options] @param {any} [binding] */
async function mount(options = {}, binding = {}) {
  await components.render(MODULE, async (root, mod, paths, opts, bind) => {
    const w = /** @type {any} */ (window);
    w.__xss = null;
    w.__outside = [];
    w.__toasts = [];
    for (const id of ['toast-container-polite', 'toast-container-assertive']) {
      document.getElementById(id)?.remove();
      document.body.append(Object.assign(document.createElement('div'), { id, className: 'toast-container' }));
    }
    w.yuvomi = { showToast: (await import(paths.toasts)).showToast };
    const panel = document.createElement('div');
    panel.style.cssText = 'position: relative; min-height: 600px';
    panel.onkeydown = (e) => { w.__outside.push(e.key); };
    root.append(panel);
    (await import(paths.draw)).draw(panel, mod.renderDocumentAttachField(opts));
    w.__field = mod.bindDocumentAttachField(panel, bind);
  }, { toasts: '/utils/toast-show.js', draw: '/utils/lit-draw.js' }, options, binding);
}

/** @param {string} key @param {Record<string, unknown>} [params] @returns {Promise<string>} */
const said = (key, params = {}) => components.page.evaluate(async (path, k, p) => (await import(path)).t(k, p), '/i18n.js', key, params);
/** @param {string} selector @returns {Promise<Array<string | undefined>>} */
const texts = (selector) => components.page.$$eval(`#component-root ${selector}`, (els) => els.map((el) => el.textContent?.trim()));
/** Waits until `fn(...args)` is true in the page. @param {(...args: any[]) => any} fn @param {...any} args */
const until = (fn, ...args) => components.page.waitForFunction(fn, { timeout: 5000 }, ...args);
const ids = () => components.page.evaluate(() => /** @type {any} */ (window).__field.documentIds());
const chips = () => components.page.$$eval('#component-root .doc-attach__chip', (els) => els.map((el) => {
  const name = /** @type {HTMLElement} */ (el.querySelector('.doc-attach__chip-name'));
  return [name.textContent, name.getAttribute('href'), el.classList.contains('doc-attach__chip--pending')];
}));

const DOCS = [
  { id: 1, name: 'Rent', original_name: 'scan-0001.pdf', mime_type: PDF, folder_name: 'Flat', created_at: '2020-03-04T10:00:00Z' },
  { id: 2, name: MARKUP, original_name: 'b.docx', mime_type: DOCX },
  { id: 3, name: 'Insurance', original_name: 'c.pdf', mime_type: PDF },
];

/** Opens the picker over a stubbed list and waits for its rows. @param {any[]} [docs] */
async function openPicker(docs = DOCS) {
  components.stub('GET', DOCUMENTS, { data: docs });
  await components.page.focus('[data-doc-attach-pick]');
  await components.page.keyboard.press('Enter');
  await until((loading) => {
    const list = document.querySelector('[data-picker-list]');
    return list && !list.textContent?.includes(loading);
  }, await said('common.loading'));
}
const pickerOpen = () => components.page.evaluate(() => document.querySelector('.doc-attach-picker') !== null);
/** What a closed picker leaves behind: nothing on top, the form usable, the focus on its button. */
const afterPicker = () => components.page.evaluate(() => ({
  open: document.querySelector('.doc-attach-picker') !== null,
  inert: document.querySelectorAll('[inert]').length,
  focus: document.activeElement?.hasAttribute('data-doc-attach-pick'),
}));
const CLOSED = { open: false, inert: 0, focus: true };
/** @param {number} id */
const box = (id) => `.doc-attach-picker__item input[value="${id}"]`;

// ── The field ───────────────────────────────────────────────────────────────

test('field: linked documents are chips, a name with markup stays text, icons are drawn', async () => {
  await mount({ label: MARKUP, attachments: [
    { document_id: 5, name: MARKUP, mime_type: PDF },
    { document_id: 6, original_name: 'table.docx', mime_type: DOCX },
    { document_id: null, name: 'without a document' },
  ] });
  assert.deepEqual(await chips(), [
    [MARKUP, '/api/v1/documents/5/preview', false],
    ['table.docx', '/api/v1/documents/6/download', false],
  ]);
  assert.deepEqual(await texts('#doc-attach-label'), [MARKUP]);
  const drawn = await components.page.$eval('[data-doc-attach]', (field) => ({
    images: field.querySelectorAll('img').length,
    placeholders: field.querySelectorAll('i[data-lucide]').length,
    empty: /** @type {HTMLElement} */ (field.querySelector('[data-doc-attach-empty]')).hidden,
    title: field.querySelector('a')?.title,
    link: [field.querySelector('a')?.target, field.querySelector('a')?.rel],
    remove: field.querySelector('[data-doc-attach-remove]')?.getAttribute('aria-label'),
    list: field.querySelector('[data-doc-attach-chips]')?.getAttribute('aria-labelledby'),
  }));
  assert.deepEqual(drawn, {
    images: 0, placeholders: 0, empty: true,
    title: await said('documentAttach.openAction', { name: MARKUP }),
    link: ['_blank', 'noopener noreferrer'],
    remove: await said('documentAttach.removeAction', { name: MARKUP }),
    list: 'doc-attach-label',
  });
  assert.equal(await components.page.evaluate(() => /** @type {any} */ (window).__xss), null);
});

test('field: removing takes the chip that was pressed; without one the empty line stands there', async () => {
  await mount({ attachments: [{ document_id: 5, name: 'A' }, { document_id: 6, name: 'B' }, { document_id: 7, name: 'C' }] });
  await components.page.click('.doc-attach__chip:nth-child(2) [data-doc-attach-remove]');
  assert.deepEqual(await ids(), [5, 7]);
  assert.deepEqual(await texts('.doc-attach__chip-name'), ['A', 'C']);
  await components.page.click('.doc-attach__chip:nth-child(2) [data-doc-attach-remove]');
  await components.page.click('.doc-attach__chip:nth-child(1) [data-doc-attach-remove]');
  assert.deepEqual(await ids(), []);
  assert.equal(await components.page.$eval('[data-doc-attach-empty]', (el) => /** @type {HTMLElement} */ (el).hidden), false);
});

test('field: a hint and an icon of its own replace the general ones', async () => {
  await mount({ hint: 'One <b>receipt</b>', icon: 'receipt' });
  assert.deepEqual(await texts('.form-hint'), ['One <b>receipt</b>']);
  assert.equal(await components.page.$$eval('[data-doc-attach-empty] svg.lucide-receipt', (els) => els.length), 1);
});

test('field: a dropped file waits as a chip and is uploaded with the save', async () => {
  await mount({ attachments: [{ document_id: 5, name: 'A', mime_type: PDF }] }, { category: 'finance', folderKey: 'budget', folderName: 'Budget' });
  const dragging = await components.page.$eval('[data-doc-attach]', (field) => {
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'receipt <1>.txt', { type: 'text/plain' }));
    const fire = (/** @type {string} */ type) => field.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    fire('dragover');
    const over = field.classList.contains('doc-attach--dragging');
    fire('drop');
    return [over, field.classList.contains('doc-attach--dragging')];
  });
  assert.deepEqual(dragging, [true, false]);
  assert.deepEqual(await chips(), [['A', '/api/v1/documents/5/preview', false], ['receipt <1>.txt', null, true]]);
  assert.deepEqual(await components.page.evaluate(() => /** @type {any} */ (window).__field.isDirty()), true);
  assert.deepEqual(sent, [], 'nothing is uploaded before the save');
  components.stub('POST', DOCUMENTS, { data: { id: 42, name: 'receipt', mime_type: 'text/plain' } }, 201);
  assert.deepEqual(await components.page.evaluate(() => /** @type {any} */ (window).__field.commit()), [5, 42]);
  assert.equal(sent.length, 1);
  /** @type {Record<string, unknown>} */
  const body = sent[0][2];
  assert.deepEqual([sent[0][0], sent[0][1], body.category, body.folder_key, body.original_name, body.content_data],
    ['POST', DOCUMENTS, 'finance', 'budget', 'receipt <1>.txt', 'data:text/plain;base64,eA==']);
});

/** Drops one small file onto the field. */
const drop = () => components.page.$eval('[data-doc-attach]', (field) => {
  const data = new DataTransfer();
  data.items.add(new File(['x'], 'receipt.txt', { type: 'text/plain' }));
  return field.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
});
/** @param {'none' | 'read' | 'write'} level */
const allow = (level) => components.page.evaluate(async (path, documents) => {
  (await import(path)).setPermissions({ admin: false, modules: { tasks: 'write', documents }, widgets: {}, capabilities: {} });
}, PERMISSIONS, level);

test('field: who may only read documents keeps the linked ones, a dropped file is not taken', async () => {
  const attachments = [{ document_id: 5, name: 'A', mime_type: PDF }];
  await allow('read');
  await mount({ attachments });
  assert.deepEqual(await chips(), [['A', '/api/v1/documents/5/preview', false]]);
  assert.equal(await drop(), true, 'the field does not claim the drop');
  assert.deepEqual(await components.page.evaluate(() => /** @type {any} */ (window).__field.commit()), [5]);
  assert.deepEqual(sent, [], 'no POST /documents, so no 403');
  // The other side: with the right to write the same drop is taken.
  await allow('write');
  await mount({ attachments });
  assert.equal(await drop(), false);
  assert.equal((await chips()).length, 2);
});

test('field: who may not read documents gets no field, and binding says so', async () => {
  await allow('none');
  await mount({ attachments: [{ document_id: 5, name: 'A' }] });
  assert.deepEqual(await components.page.evaluate(() => [/** @type {any} */ (window).__field, document.querySelector('[data-doc-attach]')]), [null, null]);
});

test('field: a file over the limit is refused with a sentence, the others are taken', async () => {
  await mount({}, { maxFileSize: 3 });
  await components.page.$eval('[data-doc-attach]', (field) => {
    const data = new DataTransfer();
    data.items.add(new File(['too long'], 'big.txt'));
    data.items.add(new File(['ok'], 'small.txt'));
    field.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  assert.deepEqual((await chips()).map(([name]) => name), ['small.txt']);
  await until(() => document.querySelector('.toast--danger') !== null);
});

test('field: with room for one the new choice replaces the old, with room for two a third is refused', async () => {
  await mount({ maxItems: 1, attachments: [{ document_id: 9, name: 'old' }] });
  assert.equal(await components.page.$eval('[data-doc-attach-input]', (el) => el.hasAttribute('multiple')), false);
  await openPicker();
  await components.page.click(box(1));
  await components.page.click(box(3));
  assert.equal(await components.page.$eval(box(1), (el) => /** @type {HTMLInputElement} */ (el).checked), false, 'one box at a time');
  await components.page.click('[data-picker-confirm]');
  await until(() => document.querySelector('.doc-attach__chip-name')?.textContent === 'Insurance');
  assert.deepEqual(await ids(), [3]);

  await mount({ maxItems: 2, attachments: [{ document_id: 9, name: 'old' }] });
  await openPicker();
  for (const id of [1, 3]) await components.page.click(box(id));
  await components.page.click('[data-picker-confirm]');
  await until(() => document.querySelectorAll('.doc-attach__chip').length === 2);
  assert.deepEqual(await ids(), [9, 1]);
  await until((text) => document.querySelector('.toast--danger')?.textContent?.includes(text), await said('documentAttach.limitReached', { count: 2 }));
});

// ── The picker ──────────────────────────────────────────────────────────────

test('picker: lists what is not linked yet, names stay text, the choice becomes a chip', async () => {
  await mount({ attachments: [{ document_id: 3, name: 'Insurance' }] });
  await openPicker();
  assert.deepEqual(await texts('.doc-attach-picker__item-name'), ['Rent', MARKUP]);
  const [meta, none] = await texts('.doc-attach-picker__item-meta');
  assert.match(meta ?? '', /^Flat · .*2020$/);
  assert.equal(none, '');
  const state = await components.page.$eval('.doc-attach-picker', (el) => ({
    images: el.querySelectorAll('img').length, placeholders: el.querySelectorAll('i[data-lucide]').length,
    focus: document.activeElement?.id, name: el.querySelector('[role="dialog"]')?.getAttribute('aria-label'),
    under: document.querySelector('[data-doc-attach]')?.closest('[inert]') !== null,
  }));
  assert.deepEqual(state, { images: 0, placeholders: 0, focus: 'doc-attach-picker-search', name: await said('documentAttach.pickerTitle'), under: true });
  await components.page.click(box(2));
  await components.page.click('[data-picker-confirm]');
  await until(() => document.querySelectorAll('.doc-attach__chip').length === 2);
  assert.deepEqual(await ids(), [3, 2]);
  assert.deepEqual((await chips())[1], [MARKUP, '/api/v1/documents/2/download', false]);
  assert.deepEqual(await afterPicker(), CLOSED);
});

test('picker: the search reads name and file name and keeps what is ticked', async () => {
  await mount();
  await openPicker();
  await components.page.click(box(3));
  await components.page.type('#doc-attach-picker-search', 'SCAN-0001');
  assert.deepEqual(await texts('.doc-attach-picker__item-name'), ['Rent']);
  await components.page.type('#doc-attach-picker-search', 'zzz');
  assert.deepEqual(await texts('[data-picker-list]'), [await said('documentAttach.noDocuments')]);
  await components.page.click('[data-page-search-clear]');
  assert.deepEqual(await components.page.$$eval('.doc-attach-picker__item input', (els) => els.map((el) => /** @type {HTMLInputElement} */ (el).checked)), [false, false, true]);
  await components.page.click('[data-picker-confirm]');
  await until(() => document.querySelectorAll('.doc-attach__chip').length === 1);
  assert.deepEqual(await ids(), [3]);
});

test('picker: "Add selected" is never locked; without a choice it says what is missing', async () => {
  await mount();
  await openPicker();
  const reason = () => components.page.$eval('[data-picker-reason]', (el) => [/** @type {HTMLElement} */ (el).hidden, el.textContent]);
  assert.equal(await components.page.$eval('[data-picker-confirm]', (el) => /** @type {HTMLButtonElement} */ (el).disabled), false);
  assert.equal((await reason())[0], true);
  await components.page.click('[data-picker-confirm]');
  assert.deepEqual(await reason(), [false, await said('documentAttach.pickNone')]);
  assert.equal(await components.page.evaluate(() => /** @type {HTMLInputElement} */ (document.activeElement).value), '1', 'the focus stands on the first box');
  await components.page.keyboard.press('Space');
  assert.equal((await reason())[0], true, 'a choice takes the sentence away');
  assert.equal(await pickerOpen(), true);
});

test('picker: when loading fails, one line says so', async () => {
  await mount();
  components.stub('GET', DOCUMENTS, { error: 'broken' }, 500);
  await components.page.click('[data-doc-attach-pick]');
  await until((text) => document.querySelector('[data-picker-list]')?.textContent?.trim() === text, await said('documentAttach.loadFailed'));
});

test('picker: the tab key stays inside', async () => {
  await mount();
  await openPicker();
  await components.page.focus('.doc-attach-picker__header [data-picker-close]');
  await components.page.keyboard.down('Shift');
  await components.page.keyboard.press('Tab');
  await components.page.keyboard.up('Shift');
  assert.equal(await components.page.evaluate(() => document.activeElement?.hasAttribute('data-picker-confirm')), true);
  await components.page.keyboard.press('Tab');
  assert.equal(await components.page.evaluate(() => document.activeElement?.matches('.doc-attach-picker__header [data-picker-close]')), true);
});

/** Every way out that takes nothing over. @type {Array<[string, () => Promise<unknown>]>} */
const WAYS_OUT = [
  ['the cross', () => components.page.click('.doc-attach-picker__header [data-picker-close]')],
  ['"Cancel"', () => components.page.click('.doc-attach-picker__footer [data-picker-close]')],
  ['Escape', () => components.page.keyboard.press('Escape')],
  ['a press beside the panel', async () => {
    // The picker closes on a press that starts and ends on the dimmed area,
    // the same rule as the shared dialog. A bare mousedown is not that press.
    const point = await components.page.evaluate(() => {
      const overlay = document.querySelector('.doc-attach-picker');
      if (!(overlay instanceof HTMLElement)) throw new Error('no picker');
      for (const [x, y] of [[8, 8], [window.innerWidth - 8, 8], [8, window.innerHeight - 8]]) {
        if (document.elementFromPoint(x, y) === overlay) return [x, y];
      }
      throw new Error('no backdrop point');
    });
    await components.page.mouse.click(point[0], point[1]);
  }],
  ['the back gesture', () => components.page.evaluate(() => history.back())],
];
for (const [name, leave] of WAYS_OUT) {
  test(`picker: ${name} takes nothing over, gives the focus back and leaves the field usable`, async () => {
    await mount({ attachments: [{ document_id: 5, name: 'A' }] });
    await openPicker();
    await components.page.click(box(1));
    await leave();
    await until(() => document.querySelector('.doc-attach-picker') === null);
    // Lets the answer of the picker reach the field: a throw there is a page error (afterEach).
    await components.page.evaluate(() => new Promise((r) => { setTimeout(r, 60); }));
    assert.deepEqual(await afterPicker(), CLOSED);
    assert.deepEqual(await ids(), [5]);
    assert.deepEqual(await components.page.evaluate(() => /** @type {any} */ (window).__outside.filter((/** @type {string} */ k) => k === 'Escape')), [], 'Escape belongs to the picker');
    await openPicker();
    assert.equal(await pickerOpen(), true, 'it opens again');
  });
}

// ── The read view ───────────────────────────────────────────────────────────

test('read view: one link per document, text stays text, without a document no row', async () => {
  const drawn = await components.render(MODULE, (root, mod, attachments) => {
    const node = mod.attachmentLinksNode(attachments);
    root.append(node);
    return {
      none: [mod.attachmentLinksNode(null), mod.attachmentLinksNode([{ document_id: null, name: 'x' }])],
      cls: node.className,
      links: [...node.children].map((a) => [a.className, a.getAttribute('href'), a.target, a.rel, a.title, a.textContent.trim()]),
      icons: node.querySelectorAll('.icon-md[aria-hidden="true"]').length,
    };
  }, [{ document_id: 5, name: MARKUP, mime_type: PDF }, { document_id: 6, original_name: 'b.docx', mime_type: DOCX }]);
  /** @param {number} id @param {string} way @param {string} name */
  const link = async (id, way, name) => ['detail-attachment detail-attachment--file', `/api/v1/documents/${id}/${way}`, '_blank', 'noopener noreferrer', await said('documentAttach.openAction', { name }), name];
  assert.deepEqual(drawn, { none: [null, null], cls: 'detail-chips', links: [await link(5, 'preview', MARKUP), await link(6, 'download', 'b.docx')], icons: 2 });
});
