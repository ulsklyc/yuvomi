/**
 * Modul: Notizen als Programm (Phase 4 Strang C, Notizen PR 2).
 * Zweck: Die echte `render()` aus public/pages/notes/index.ts zeichnet in den Baum
 *        aus test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js,
 *        mit der Netzschicht und den Haken des Loaders (test/test-browser-loader.mjs)
 *        und dem ECHTEN Markdown-Renderer. Gemessen wird der Tipp auf die
 *        gezeichnete Karte, nicht die Schreibweise: ein Haken auf einer eigenen
 *        Notiz schreibt die Zeile zurueck und oeffnet den Zettel nicht; eine
 *        fremde gesperrte Notiz traegt kein bedienbares Kaestchen und schreibt
 *        nichts; Loeschen geht durch die Ruecknahmefrist und schreibt erst an
 *        ihrem Ende; `?open=<id>` oeffnet nach dem Laden genau einen Dialog.
 *        Der Golden Master (test/page-golden/notes.js) haelt das Markup, die
 *        Faelle hier die Delegation im Raster (shell.ts `onGridClick`).
 * Ausfuehren: npm run test:notes-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { setPermissions, clearPermissions } from '../public/permissions.js';
import { renderMarkdownLight } from '../public/utils/html.js';
import { installGlobals, settle, stage } from './overview-harness/stage.js';

// category-manager.js (aus dem Kategorie-Dialog) erbt beim Laden von HTMLElement;
// die Buehne zeichnet nur die Seite, der Dialog selbst geht hier nie auf.
globalThis.HTMLElement = globalThis.HTMLElement ?? /** @type {any} */ (class {});
globalThis.customElements = globalThis.customElements ?? /** @type {any} */ ({ define() {}, get() {} });

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */

const ME = 7;
const OTHER = 8;

/** Eine Notiz, wie GET /notes sie liefert. @param {Record<string, unknown>} [over] */
const noteRow = (over = {}) => ({
  id: 5, title: 'Einkauf', content: '- [ ] Milch\n- [x] Brot', color: '#EFE3BE', pinned: 0,
  created_by: ME, creator_name: 'Ada', creator_color: '#4455AA', creator_avatar: null,
  categories: [], visibility: 'all', locked: 0, updated_at: '2026-12-01T10:00:00Z',
  ...over,
});

const NOTES = [
  noteRow(),
  noteRow({ id: 6, title: 'Fremd', created_by: OTHER, creator_name: 'Bea', locked: 1 }),
];

/**
 * Zeichnet die Notizen unter `/notes${search}` und gibt zurueck, was die Seite
 * abfragt (`asked`: GET als Pfad, sonst `METHODE pfad`), welche Dialoge aufgehen
 * (`opened`) und welche Loeschungen in ihrer Ruecknahmefrist stehen (`undos`).
 * @param {{ search?: string, notes?: Record<string, unknown>[] }} [options]
 */
async function renderNotes({ search = '', notes = NOTES } = {}) {
  const s = stage({});
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/notes';
    loc.search = search;
    loc.href = `http://localhost/notes${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {string[]} */
  const asked = [];
  /** @type {any[]} */
  const opened = [];
  /** @type {Array<{ commit: (o?: unknown) => Promise<void> }>} */
  const undos = [];
  const apiStub = {
    get: async (/** @type {string} */ path) => {
      asked.push(String(path));
      return String(path) === '/notes' ? { data: structuredClone(notes) } : { data: [] };
    },
    post: async (/** @type {string} */ path) => { asked.push(`POST ${path}`); return { data: {} }; },
    put: async (/** @type {string} */ path) => { asked.push(`PUT ${path}`); return { data: {} }; },
    patch: async (/** @type {string} */ path) => {
      asked.push(`PATCH ${path}`);
      return { data: { content: '- [x] Milch\n- [x] Brot', updated_at: '2026-12-02T10:00:00Z' } };
    },
    delete: async (/** @type {string} */ path) => { asked.push(`DELETE ${path}`); return { data: {} }; },
  };
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __undoStub: (/** @type {{ commit: (o?: unknown) => Promise<void> }} */ opts) => { undos.push(opts); },
    // Der Loader reicht den Text sonst nur durch: ohne den echten Renderer
    // stuende kein Kaestchen auf der Karte, und "nicht bedienbar" waere trivial.
    __renderMarkdownLight: renderMarkdownLight,
  });
  setPermissions({ admin: false, modules: { notes: 'write' }, widgets: {}, capabilities: {} });
  const page = await import('../public/pages/notes/index.ts');
  const controller = new AbortController();
  await page.render(/** @type {any} */ (container), { user: { id: ME, role: 'member' }, signal: controller.signal });
  await settle(40);
  return {
    container, asked, opened, undos,
    /** @param {string} selector */
    async tap(selector) {
      const el = container.querySelector(selector);
      if (!el) throw new Error(`nichts zum Tippen: ${selector}`);
      el.click();
      await settle(20);
    },
    async restore() {
      for (const undo of undos.splice(0)) await undo.commit({ keepalive: false });
      controller.abort();
      page.__test.state.notes = [];
      clearPermissions();
      restoreHooks();
      s.restore();
    },
  };
}

/**
 * @template T
 * @param {Parameters<typeof renderNotes>[0]} options
 * @param {(page: Awaited<ReturnType<typeof renderNotes>>) => T | Promise<T>} fn
 */
async function withNotes(options, fn) {
  const page = await renderNotes(options);
  try {
    return await fn(page);
  } finally {
    await page.restore();
  }
}

test('Haken auf der eigenen Karte: die Zeile geht zurueck an den Server, der Zettel bleibt zu (#704)', async () => {
  await withNotes({}, async ({ container, asked, opened, tap }) => {
    const box = container.querySelector('.note-card[data-id="5"] .note-md-box[data-md-line="0"]');
    assert.ok(box, 'die eigene Notiz traegt ein bedienbares Kaestchen');
    assert.equal(box.getAttribute('role'), 'checkbox');
    await tap('.note-card[data-id="5"] .note-md-box[data-md-line="0"]');
    assert.deepEqual(asked.filter((a) => a.startsWith('PATCH')), ['PATCH /notes/5/check'], 'genau ein Schreibvorgang, an die Zeile');
    assert.equal(opened.length, 0, 'ein Haken oeffnet die Notiz nicht');
    assert.equal(box.getAttribute('aria-checked'), 'true', 'der Haken steht sofort');
  });
});

test('Fremde gesperrte Notiz: das Kaestchen ist ein Zeichen, ein Tipp schreibt nichts (#1602)', async () => {
  await withNotes({}, async ({ container, asked, tap }) => {
    const card = container.querySelector('.note-card[data-id="6"]');
    assert.ok(card, 'die fremde Notiz steht');
    assert.ok(card.querySelector('.note-md-box'), 'ihr Kaestchen zeigt den Zustand');
    assert.ok(!card.querySelector('.note-md-box[data-md-line]'), 'aber ohne Zeile, die der Handler umschalten koennte');
    assert.ok(!card.querySelector('[data-action="delete"]'), 'und ohne Loeschen');
    await tap('.note-card[data-id="6"] .note-md-box');
    assert.deepEqual(asked.filter((a) => !a.startsWith('/')), [], 'kein Schreibvorgang');
  });
});

test('Loeschen aus der Karte: die Notiz geht sofort, geschrieben wird erst am Ende der Ruecknahmefrist', async () => {
  await withNotes({}, async ({ container, asked, undos, tap }) => {
    assert.ok(container.querySelector('.note-card[data-id="5"] [data-action="delete"]'), 'die eigene Karte fuehrt Loeschen');
    await tap('.note-card[data-id="5"] [data-action="delete"]');
    assert.ok(!container.querySelector('.note-card[data-id="5"]'), 'die Karte ist weg');
    assert.ok(container.querySelector('.note-card[data-id="6"]'), 'die andere bleibt');
    assert.equal(undos.length, 1, 'eine Loeschung in ihrer Ruecknahmefrist');
    assert.deepEqual(asked.filter((a) => a.startsWith('DELETE')), [], 'noch nichts geschrieben');
    await undos.splice(0)[0].commit({ keepalive: false });
    assert.deepEqual(asked.filter((a) => a.startsWith('DELETE')), ['DELETE /notes/5'], 'am Ende der Frist geht sie an den Server');
  });
});

test('`?open=<id>`: nach dem Laden genau ein Dialog, der der genannten Notiz (#1821)', async () => {
  await withNotes({ search: '?open=6' }, ({ opened }) => {
    assert.equal(opened.length, 1, 'genau ein Dialog');
    assert.equal(opened[0].title, 'Fremd', 'der der genannten Notiz, nicht der ersten');
  });
  await withNotes({}, ({ opened }) => {
    assert.equal(opened.length, 0, 'ohne Parameter oeffnet nichts');
  });
});
