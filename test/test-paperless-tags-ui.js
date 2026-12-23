/** Exercise settings/dialog controllers through the existing browser import stubs. */
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { render } from '../public/settings/pages/documents-live-folders.ts';
import { openPaperlessTags } from '../public/components/paperless-tags.ts';

class Node {
  constructor(tag = 'div') {
    this.textContent = ''; this.tagName = tag; this.children = /** @type {Node[]} */ ([]); this.controls = /** @type {Map<string, Node>} */ (new Map()); this.events = /** @type {Map<string, (event: unknown) => unknown>} */ (new Map());
    this.checked = false; this.isConnected = true; this.hidden = false; this.disabled = false; this.value = ''; this.markup = '';
  }
  insertAdjacentHTML(/** @type {string} */ _position, /** @type {string} */ markup) {
    this.markup += markup;
    if (markup.includes('data-tags-picker hidden')) this.querySelector('[data-tags-picker]').hidden = true;
  }
  /** @returns {Node} */
  querySelector(/** @type {string} */ selector) {
    if (!this.controls.has(selector)) this.controls.set(selector, new Node());
    return /** @type {Node} */ (this.controls.get(selector));
  }
  closest() { return null; }
  querySelectorAll() { return []; }
  replaceChildren(/** @type {Node[]} */ ...children) { this.children = [...children]; this.markup = ''; }
  append(/** @type {Node[]} */ ...children) { this.children.push(...children); }
  addEventListener(/** @type {string} */ type, /** @type {(event: any) => unknown} */ listener) { this.events.set(type, listener); }
  async fire(/** @type {string} */ type) { await this.events.get(type)?.({ target: this, currentTarget: this, preventDefault() {} }); }
}
/** @type {typeof globalThis & {__apiStub?: Record<string, (...args: any[]) => Promise<any>>, __openModal?: (options: {onSave: (panel: Node, lifecycle: { signal: AbortSignal }) => void}) => void}} */
const fixtureGlobals = globalThis;
const previous = { document: globalThis.document, window: globalThis.window };
afterEach(() => {
  globalThis.document = previous.document; globalThis.window = previous.window;
  delete fixtureGlobals.__apiStub; delete fixtureGlobals.__openModal;
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** What the real openModal() hands to onSave: the signal of this one dialog. */
const lifecycle = () => ({ signal: new AbortController().signal });

test('central tag catalogue is loaded and visible in all-tags mode; switching to selected tags enables choices', async () => {
  /** @type {Node[]} */
const forms = [];
/** @type {any[]} */
const requests = [];
/** @type {any[]} */
const writes = [];
  Object.assign(globalThis, { document: {
    createElement(/** @type {string} */ tag) { const node = new Node(tag); if (tag === 'form') forms.push(node); return node; },
    createTextNode(/** @type {string} */ text) { return Object.assign(new Node(), { textContent: text }); },
  } });
  Object.assign(globalThis, { window: { yuvomi: { showToast() {} } } });
  fixtureGlobals.__apiStub = {
    get: async (path) => {
      requests.push(path);
      if (path.endsWith('/live-settings')) return { data: [{ id: 1, name: 'Paperless', token_mode: 'shared',
        allowed_tag_ids: null, revision: 0, has_personal_token: false }], meta: { can_manage: true } };
      return { data: [{ id: 7, name: 'House' }, { id: 150, name: 'Insurance' }], meta: { has_more: false } };
    },
    put: async (path, body) => { writes.push({ path, body }); return { data: { ...body, revision: 1 } }; },
  };
  await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (new Node()))); await flush();
  const form = forms.find((entry) => entry.markup.includes('data-policy-error'));
  assert.ok(form, 'the settings form must actually be built');
  assert.equal(form.querySelector('[data-tags-picker]').hidden, false);
  assert.ok(requests.some((path) => path.endsWith('/live-settings/1/tags?page=1')));
  const list = form.querySelector('[data-tags-list]');
  assert.deepEqual(list.children.map((row) => row.children[0].children[1].textContent.trim()), ['House (#7)', 'Insurance (#150)']);
  assert.ok(list.children.every((row) => row.children[0].children[0].disabled && row.children[0].children[0].checked));
  const mode = form.querySelector('#live-tags-mode-1');
  mode.value = 'selected'; await mode.fire('change');
  assert.ok(list.children.every((row) => !row.children[0].children[0].disabled));
  const chosen = list.children[1].children[0].children[0]; chosen.checked = true; await chosen.fire('change');
  await form.fire('submit');
  assert.deepEqual(writes[0].body.allowed_tag_ids, [150]);
});

test('active-folder tag dialog shows names plus IDs and searches by ID', async () => {
  const panel = new Node();
  fixtureGlobals.__openModal = ({ onSave }) => onSave(panel, lifecycle());
  fixtureGlobals.__apiStub = { get: async () => ({ data: { tags: [{ id: 7, name: 'House' }, { id: 150, name: 'Insurance' }],
    tag_ids: [7, 150], can_edit: false } }) };
  openPaperlessTags({ path: '/documents/dms/paperless/folders/1/documents/99/tags', title: 'Receipt' });
  await flush();
  const list = panel.querySelector('[data-pl-tag-list]');
  assert.ok(list.markup.includes('House (#7)'));
  assert.ok(list.markup.includes('Insurance (#150)'));
  const search = panel.querySelector('#pl-tag-search'); search.value = '150'; await search.fire('input');
  assert.ok(list.markup.includes('Insurance (#150)'));
  assert.ok(!list.markup.includes('House (#7)'));
});

test('unreadable tag names keep the assigned ID and show an actionable explanation', async () => {
  const panel = new Node();
  fixtureGlobals.__openModal = ({ onSave }) => onSave(panel, lifecycle());
  fixtureGlobals.__apiStub = { get: async () => ({ data: { tags: [{ id: 150, name: '#150' }],
    tag_ids: [150], unresolved_tag_ids: [150], can_edit: false } }) };
  openPaperlessTags({ path: '/documents/dms/paperless/folders/1/documents/99/tags', title: 'Receipt' });
  await flush();
  assert.equal(panel.querySelector('[data-pl-tag-names-warning]').hidden, false);
  assert.ok(panel.querySelector('[data-pl-tag-list]').markup.includes('#150'));
});

test('Save retries an incomplete tag load without writing an unverified selection', async () => {
  const panel = new Node();
  let catalogues = 0, writes = 0;
  fixtureGlobals.__openModal = ({ onSave }) => onSave(panel, lifecycle());
  fixtureGlobals.__apiStub = {
    get: async (path) => {
      if (path.includes('/tags?account_id=')) {
        if (++catalogues === 1) throw new Error('catalogue unavailable');
        return { data: [{ id: 7, name: 'House' }], meta: { has_more: false } };
      }
      return { data: { tags: [{ id: 7, name: 'House' }], tag_ids: [7], can_edit: true, account_id: 1 } };
    },
    put: async () => { writes++; },
  };
  openPaperlessTags({ path: '/documents/dms/paperless/documents/1/tags', title: 'Receipt' });
  await flush();
  assert.equal(panel.querySelector('[data-pl-tag-error]').hidden, false);
  assert.equal(panel.querySelector('fieldset').disabled, true);
  assert.equal(panel.querySelector('[type="submit"]').disabled, false);
  await panel.querySelector('form').fire('submit');
  assert.equal(catalogues, 2);
  assert.equal(writes, 0);
  assert.equal(panel.querySelector('[data-pl-tag-error]').hidden, true);
  assert.equal(panel.querySelector('fieldset').disabled, false);
});
