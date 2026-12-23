/**
 * Test: Markdown tables in notes and shared Markdown toolbar
 *
 * Covers:
 *  - GFM pipe table parsing, alignment, inline markdown, escaping and XSS protection
 *  - Pure table generation and serialization (`createMarkdownTable`, `serializeMarkdownTable`, `findMarkdownTables`)
 *  - Toolbar table button -> `askOverModal` dimension dialog -> textarea insertion
 *  - Complete translations across all 27 locales
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-markdown-tables.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { renderMarkdownLight } from '../public/utils/html.ts';
import {
  createMarkdownTable,
  findMarkdownTables,
  serializeMarkdownTable,
} from '../public/utils/markdown-table.ts';
import { applyFormat, renderMarkdownToolbar, wireMarkdownToolbar } from '../public/utils/markdown-toolbar.ts';

const g = /** @type {any} */ (globalThis);

// --------------------------------------------------------------------------
// 1. GFM table rendering (renderMarkdownLight)
// --------------------------------------------------------------------------

test('renderMarkdownLight renders a standard GFM pipe table with alignment and inline markdown', () => {
  const md = [
    '| Name | Menge | Preis |',
    '| :--- | :---: | ---: |',
    '| **Milch** | `2` | [Shop](https://example.com) |',
    '| Brot \\| Vollkorn | *1* | 3,50 |',
  ].join('\n');

  const out = renderMarkdownLight(md);
  assert.match(out, /<div class="note-md-table-wrap"><table class="note-md-table">/);
  assert.match(out, /<thead><tr><th class="note-md-table__cell">Name<\/th><th class="note-md-table__cell note-md-table__cell--center">Menge<\/th><th class="note-md-table__cell note-md-table__cell--right">Preis<\/th><\/tr><\/thead>/);
  assert.match(out, /<strong>Milch<\/strong>/);
  assert.match(out, /<code class="note-md-code">2<\/code>/);
  assert.match(out, /<a class="note-md-link" href="https:\/\/example\.com"/);
  assert.match(out, /<td class="note-md-table__cell">Brot \| Vollkorn<\/td>/);
  assert.doesNotMatch(out, /style=/, 'alignment uses classes rather than inline styles');
});

test('renderMarkdownLight escapes XSS payloads inside table headers and cells', () => {
  const md = [
    '| <script>alert(1)</script> | Link |',
    '| --- | --- |',
    '| <img src=x onerror=alert(1)> | [bad](javascript:alert(1)) |',
  ].join('\n');

  const out = renderMarkdownLight(md);
  assert.doesNotMatch(out, /<script>/i);
  assert.doesNotMatch(out, /<img\b/i);
  assert.doesNotMatch(out, /href="javascript:/i);
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('horizontal rules and non-table pipe lines are not misparsed as tables', () => {
  assert.match(renderMarkdownLight('---'), /<hr class="note-md-hr">/);
  const plain = renderMarkdownLight('| Not a table |\n| still text |');
  assert.doesNotMatch(plain, /<table/);
  assert.match(plain, /<p class="note-md-p">/);
});

test('multiple tables in one note coexist cleanly with headings and checklists', () => {
  const md = [
    '# Einkauf',
    '',
    '| Artikel | Menge |',
    '| --- | --- |',
    '| Milch | 2 |',
    '',
    '- [ ] Bezahlen',
    '',
    '| Tag | Gericht |',
    '| --- | --- |',
    '| Mo | Pasta |',
  ].join('\n');

  const out = renderMarkdownLight(md);
  assert.match(out, /note-md-h1/);
  assert.match(out, /note-md-checklist/);
  assert.equal((out.match(/<table class="note-md-table">/g) ?? []).length, 2);
});

// --------------------------------------------------------------------------
// 2. Pure table parsing, generation and serialization
// --------------------------------------------------------------------------

test('createMarkdownTable builds 1 header row plus the requested number of data rows', () => {
  const md = createMarkdownTable(3, 2, (n) => `Spalte ${n}`);
  assert.equal(md, [
    '| Spalte 1 | Spalte 2 | Spalte 3 |',
    '| --- | --- | --- |',
    '|  |  |  |',
    '|  |  |  |',
  ].join('\n'));
  const parsed = findMarkdownTables(md);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].headers.length, 3);
  assert.equal(parsed[0].rows.length, 2);
});

test('serializeMarkdownTable preserves alignments and escapes pipes and line breaks', () => {
  const md = serializeMarkdownTable({
    headers: ['A | B', 'Center', 'Right'],
    alignments: ['left', 'center', 'right'],
    rows: [['x | y\nz', '1', '2']],
  });
  assert.equal(md, [
    '| A \\| B | Center | Right |',
    '| :--- | :---: | ---: |',
    '| x \\| y z | 1 | 2 |',
  ].join('\n'));
  const [parsed] = findMarkdownTables(md);
  assert.deepEqual(parsed.headers, ['A | B', 'Center', 'Right']);
  assert.deepEqual(parsed.alignments, ['left', 'center', 'right']);
  assert.deepEqual(parsed.rows, [['x | y z', '1', '2']]);
});

// --------------------------------------------------------------------------
// 3. Toolbar integration & dimension dialog
// --------------------------------------------------------------------------

test('toolbar renders a table button and applyFormat inserts a parseable Markdown table', () => {
  const markup = renderMarkdownToolbar();
  assert.match(markup, /data-format="table"/);
  assert.match(markup, /data-lucide="table"/);

  const ta = /** @type {any} */ ({
    value: 'Vorher',
    selectionStart: 6,
    selectionEnd: 6,
    /**
     * @param {string} rep
     * @param {number} s
     * @param {number} e
     */
    setRangeText(rep, s, e) {
      this.value = this.value.slice(0, s) + rep + this.value.slice(e);
      this.selectionStart = this.selectionEnd = s + rep.length;
    },
  });
  applyFormat(ta, 'table', { cols: 2, rows: 3 });
  const tables = findMarkdownTables(ta.value);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].headers.length, 2);
  assert.equal(tables[0].rows.length, 3);
  assert.match(renderMarkdownLight(ta.value), /<table class="note-md-table">/);
});

test('clicking the toolbar table button asks via askOverModal and inserts on confirm, skips on cancel', async () => {
  let askCalls = 0;
  /** @param {{ cols: number, rows: number } | null} answer */
  const setupMockModal = (answer) => {
    g.__askOverModal = async (/** @type {() => Promise<unknown>} */ ask) => {
      askCalls += 1;
      return ask();
    };
    g.__openModal = (/** @type {any} */ opts) => {
      /** @type {Array<(e: { preventDefault: () => void }) => void>} */
      const submitHandlers = [];
      /** @type {Array<() => void>} */
      const cancelHandlers = [];
      const colsInput = { value: String(answer?.cols ?? 3), addEventListener() {} };
      const rowsInput = { value: String(answer?.rows ?? 2), addEventListener() {} };
      const panel = {
        /** @param {string} sel */
        querySelector(sel) {
          if (sel === '#md-table-insert-form') return { addEventListener: (/** @type {string} */ _t, /** @type {(e: { preventDefault: () => void }) => void} */ fn) => submitHandlers.push(fn) };
          if (sel === '#md-table-cols') return colsInput;
          if (sel === '#md-table-rows') return rowsInput;
          if (sel === '#md-table-cancel') return { addEventListener: (/** @type {string} */ _t, /** @type {() => void} */ fn) => cancelHandlers.push(fn) };
          return null;
        },
      };
      const handle = { signal: new AbortController().signal, close: () => {}, isOpen: () => true };
      queueMicrotask(() => {
        opts.onSave?.(panel);
        if (answer) submitHandlers.forEach((fn) => fn({ preventDefault() {} }));
        else cancelHandlers.forEach((fn) => fn());
      });
      return handle;
    };
  };

  const makeHarness = () => {
    /** @type {Record<string, Array<() => Promise<void> | void>>} */
    const btnHandlers = {};
    const tableBtn = {
      dataset: { format: 'table' },
      tabIndex: -1,
      addEventListener: (/** @type {string} */ t, /** @type {() => Promise<void> | void} */ fn) => { (btnHandlers[t] ??= []).push(fn); },
      fire: async (/** @type {string} */ t) => { for (const fn of btnHandlers[t] ?? []) await fn(); },
    };
    let inputEvents = 0;
    const textarea = /** @type {any} */ ({
      value: 'Notiz',
      selectionStart: 5,
      selectionEnd: 5,
      focusCalls: 0,
      focus() { this.focusCalls += 1; },
      addEventListener() {},
      dispatchEvent() { inputEvents += 1; },
      /**
       * @param {string} rep
       * @param {number} s
       * @param {number} e
       */
      setRangeText(rep, s, e) {
        this.value = this.value.slice(0, s) + rep + this.value.slice(e);
        this.selectionStart = this.selectionEnd = s + rep.length;
      },
    });
    const root = /** @type {any} */ ({
      querySelector: () => null,
      querySelectorAll: (/** @type {string} */ sel) => (sel.includes('md-toolbar__btn') ? [tableBtn] : []),
    });
    wireMarkdownToolbar(root, textarea);
    return { tableBtn, textarea, inputEvents: () => inputEvents };
  };

  try {
    setupMockModal({ cols: 4, rows: 3 });
    const ok = makeHarness();
    await ok.tableBtn.fire('click');
    assert.equal(askCalls, 1);
    const tables = findMarkdownTables(ok.textarea.value);
    assert.equal(tables.length, 1);
    assert.equal(tables[0].headers.length, 4);
    assert.equal(tables[0].rows.length, 3);
    assert.ok(ok.inputEvents() >= 1);
    assert.equal(ok.textarea.focusCalls, 1);

    setupMockModal(null);
    const cancelled = makeHarness();
    await cancelled.tableBtn.fire('click');
    assert.equal(cancelled.textarea.value, 'Notiz');
    assert.equal(cancelled.textarea.focusCalls, 1);
  } finally {
    delete g.__askOverModal;
    delete g.__openModal;
  }
});

// --------------------------------------------------------------------------
// 4. All 27 locales define every new markdown.table* key
// --------------------------------------------------------------------------

test('all 27 locales define every markdown table key with placeholders preserved', async () => {
  const TABLE_KEYS = [
    'table',
    'tableInsertTitle',
    'tableColumnsLabel',
    'tableRowsLabel',
    'tableRowsHint',
    'tableInsertAction',
    'tableColumnHeading',
    'tableColumnsRangeError',
    'tableRowsRangeError',
  ];
  const dir = new URL('../public/locales/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  assert.equal(files.length, 27);

  for (const file of files) {
    const json = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    for (const key of TABLE_KEYS) {
      const value = json.markdown?.[key];
      assert.equal(typeof value, 'string', `${file}: markdown.${key} missing`);
      assert.ok(value.trim().length > 0, `${file}: markdown.${key} empty`);
    }
    assert.match(json.markdown.tableColumnHeading, /\{\{n\}\}/, `${file}: tableColumnHeading must keep {{n}}`);
  }
});
