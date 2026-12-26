/**
 * Module: behaviour test of the passkey card (public/settings/passkeys.ts) in a real browser
 * Purpose: the card redraws itself after a passkey was added or removed. The redraw replaced the
 *          focused button, so the keyboard focus fell to <body> and the next Tab started at the
 *          top of the page; and it replaced the status line it then filled, so a screen reader
 *          met a live region that arrived with its text and often said nothing. Here the focus
 *          has to stand on a named control or heading of the card, and the status node has to be
 *          the one that was there before.
 *          The server answers are stubbed (no passkey without a real authenticator); dialogs,
 *          focus and redraw are the app's own.
 * Run: npm run test:passkey-card-browser (builds the browser-test layout first)
 * Dependencies: test/component-harness.js, test/document-guards-harness.js
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness, { locale: 'en', styles: ['/styles/tokens.css', '/styles/layout.css', '/styles/settings.css'] });
});
afterEach(async () => {
  await components.clear();
  assert.deepEqual(components.takeErrors(), [], 'the page reported errors');
});
after(async () => { await components?.close(); await harness?.close(); });

/**
 * Draws the card over a stubbed server that keeps `names` as the account's passkeys.
 * @param {string[]} names
 * @param {{ create?: 'ok' | 'cancel', removal?: 'ok' | 'fail' }} [answers]
 */
async function drawCard(names, { create = 'ok', removal = 'ok' } = {}) {
  const { page } = components;
  await page.bringToFront();
  await page.evaluate(async ({ names: list, create: created, removal: removed, path }) => {
    const w = /** @type {any} */ (window);
    w.__nativeFetch ??= window.fetch.bind(window);
    let next = 1;
    let keys = list.map((/** @type {string} */ name) => ({ id: next++, name, last_used_at: null }));
    const json = (/** @type {unknown} */ body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (!url.pathname.startsWith('/api/v1/auth/passkeys')) return w.__nativeFetch(input, init);
      await new Promise((r) => { setTimeout(r, 30); });
      if (method === 'GET') return json({ data: { enabled: true, enrollment_allowed: true, second_factor_required: false, passkeys: keys } });
      if (method === 'DELETE') {
        if (removed === 'fail') return json({ error: 'no', code: 500 }, 500);
        keys = keys.filter((/** @type {{ id: number }} */ k) => k.id !== Number(url.pathname.split('/').pop()));
        return json({ data: { ok: true, ended: 0 } });
      }
      if (url.pathname.endsWith('/options')) return json({ data: { challenge: 'AAAA', rp: { name: 'x' }, user: { id: 'AAAA', name: 'x', displayName: 'x' }, pubKeyCredParams: [] } });
      keys = [...keys, { id: next++, name: JSON.parse(String(init?.body)).name, last_used_at: null }];
      return json({ data: { ok: true } });
    };
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: {
      create: async () => {
        if (created === 'cancel') throw new DOMException('no', 'NotAllowedError');
        const bytes = new Uint8Array([1]).buffer;
        return { id: 'x', rawId: bytes, type: 'public-key', response: { clientDataJSON: bytes, attestationObject: bytes }, getClientExtensionResults: () => ({}) };
      },
    } });
    const { renderPasskeyCard } = await import(path);
    const root = /** @type {HTMLElement} */ (document.getElementById('component-root'));
    await renderPasskeyCard(root);
    w.__status = root.querySelector('#passkey-status');
    w.__heard = [];
    new MutationObserver(() => { w.__heard.push(w.__status.textContent); }).observe(w.__status, { childList: true, characterData: true, subtree: true });
  }, { names, create, removal, path: '/settings/passkeys.js' });
}

/**
 * Waits in the page and says WHICH step did not come, with where the focus is: a bare timeout left one
 * red run on a loaded machine without a cause (2026-12-22).
 * @param {string} step @param {(...args: any[]) => unknown} fn @param {...unknown} args
 */
async function waitFor(step, fn, ...args) {
  const { page } = components;
  await page.waitForFunction(fn, { polling: 30, timeout: 20_000 }, ...args).catch(async (/** @type {Error} */ err) => {
    const at = await page.evaluate(() => ({
      focus: document.activeElement?.outerHTML.slice(0, 160), status: document.querySelector('#passkey-status')?.textContent,
      dialogs: document.querySelectorAll('dialog[open]').length,
    }));
    throw new Error(`${step}: ${err.message} - ${JSON.stringify(at)}`);
  });
}

/** Removes the passkey `name` with the keyboard: focus its button, Enter, confirm the dialog with Enter. */
async function removeWithKeyboard(/** @type {string} */ name) {
  const { page } = components;
  await page.focus(`[data-remove-passkey][aria-label*="${name}"]`);
  await page.keyboard.press('Enter');
  await waitFor('the question opens', () => document.activeElement?.closest('dialog[open]')?.querySelector('#confirm-modal-ok'));
  await page.focus('#confirm-modal-ok');
  // Enter on any other button would cancel, and the case would wait for a message that never comes.
  await waitFor('the confirming button holds the focus', () => document.activeElement?.id === 'confirm-modal-ok');
  await page.keyboard.press('Enter');
  await waitFor('the question is answered', () => !document.querySelector('dialog[open] #confirm-modal-ok'));
}

/** Waits for a status sentence, then a moment for a late focus move, and reads where the focus is. */
async function settled(/** @type {RegExp} */ sentence) {
  const { page } = components;
  // With the flags: /removed/i lost its `i` as a bare source.
  await waitFor(`the status says ${sentence}`, (re, flags) => new RegExp(re, flags).test(document.querySelector('#passkey-status')?.textContent ?? ''), sentence.source, sentence.flags);
  await new Promise((r) => { setTimeout(r, 500); });
  return page.evaluate(() => {
    const el = /** @type {HTMLElement} */ (document.activeElement);
    const w = /** @type {any} */ (window);
    return {
      focus: el === document.body ? 'body' : `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}: ${el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''}`,
      inCard: Boolean(el.closest('.settings-card')),
      sameStatus: document.querySelector('#passkey-status') === w.__status,
      heard: w.__heard.at(-1) ?? null,
      status: document.querySelector('#passkey-status')?.textContent,
      titles: document.querySelectorAll('.settings-card__title').length,
    };
  });
}

/** @param {Awaited<ReturnType<typeof settled>>} seen */
function announced(seen) {
  assert.equal(seen.sameStatus, true, 'the status line is the node a screen reader already knows');
  assert.equal(seen.heard, seen.status, 'the sentence arrives as a change of that node');
  assert.equal(seen.titles, 1, 'one card, drawn once');
}

test('removing a passkey moves the focus to the row that takes its place', async () => {
  await drawCard(['Phone', 'Laptop', 'Key']);
  await removeWithKeyboard('Laptop');
  const seen = await settled(/removed/i);
  assert.match(seen.focus, /^button: .*Key/);
  announced(seen);
});

test('removing the last row moves the focus to the row above', async () => {
  await drawCard(['Phone', 'Laptop']);
  await removeWithKeyboard('Laptop');
  const seen = await settled(/removed/i);
  assert.match(seen.focus, /^button: .*Phone/);
  announced(seen);
});

test('removing the only passkey moves the focus to the title of the card, not into a text field', async () => {
  await drawCard(['Phone']);
  await removeWithKeyboard('Phone');
  const seen = await settled(/removed/i);
  assert.match(seen.focus, /^h3/);
  assert.equal(seen.inCard, true);
  announced(seen);
});

test('adding a passkey with Enter leaves the focus in the name field', async () => {
  await drawCard(['Phone']);
  await components.page.type('#passkey-name', 'Tablet');
  await components.page.keyboard.press('Enter');
  const seen = await settled(/added/i);
  assert.match(seen.focus, /^input#passkey-name/);
  announced(seen);
});

test('adding a passkey with the button leaves the focus on the button', async () => {
  await drawCard([]);
  await components.page.type('#passkey-name', 'Tablet');
  await components.page.focus('#passkey-add-form [type="submit"]');
  await components.page.keyboard.press('Enter');
  const seen = await settled(/added/i);
  assert.match(seen.focus, /^button: /);
  assert.equal(await components.page.evaluate(() => document.activeElement?.matches('#passkey-add-form [type="submit"]')), true);
  announced(seen);
});

test('a cancelled registration keeps the focus on the button that started it', async () => {
  await drawCard([], { create: 'cancel' });
  await components.page.type('#passkey-name', 'Tablet');
  await components.page.focus('#passkey-add-form [type="submit"]');
  await components.page.keyboard.press('Enter');
  const seen = await settled(/cancel/i);
  assert.equal(await components.page.evaluate(() => document.activeElement?.matches('#passkey-add-form [type="submit"]')), true, seen.focus);
});

test('a failed removal keeps the focus on the button of its row', async () => {
  await drawCard(['Phone', 'Laptop'], { removal: 'fail' });
  await removeWithKeyboard('Phone');
  const seen = await settled(/\S/);
  assert.match(seen.focus, /^button: .*Phone/);
});

test('the redraw leaves the focus alone when the reader already moved on', async () => {
  await drawCard(['Phone']);
  await components.page.evaluate(() => { document.getElementById('component-root')?.insertAdjacentHTML('afterend', '<input id="elsewhere">'); });
  await components.page.type('#passkey-name', 'Tablet');
  await components.page.keyboard.press('Enter');
  await components.page.focus('#elsewhere');
  const seen = await settled(/added/i);
  await components.page.evaluate(() => document.getElementById('elsewhere')?.remove());
  assert.match(seen.focus, /^input#elsewhere/);
});
