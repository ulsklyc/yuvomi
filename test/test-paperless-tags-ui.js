/** Exercise the tag dialog through the existing browser import stubs. */
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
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

// The tag catalogue of the settings sheet (documents-live-folders) is held by
// test-settings-sync-browser.js, on the drawn sheet.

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
