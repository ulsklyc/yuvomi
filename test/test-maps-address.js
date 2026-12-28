/**
 * Test: open an address in the device's maps app and copy it (#2535)
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-maps-address.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { litDocument } from './lit-markup.js';

const { mapsLink, openInMaps, copyAddress, locationToCopy } = await import('../public/utils/maps.ts');
const { safeUrl, SAFE_URL_FALLBACK } = await import('../public/utils/safe-url.ts');

const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36', platform: 'Linux armv8l', maxTouchPoints: 5 };
const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', platform: 'iPhone', maxTouchPoints: 5 };
const IPADOS = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 };
const MAC = { ...IPADOS, maxTouchPoints: 0 };
const WINDOWS_TOUCH = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', platform: 'Win32', maxTouchPoints: 10 };

// The browser loader stubs fmtLocation as identity; folding line breaks is
// measured against the real one in test:detail-view, or with `withRealFormat()`.
const ADDRESS = 'Hauptstraße 5 & 6, Hof #2?, Москва 東京';
const QUERY = encodeURIComponent(ADDRESS);

test('Android gets a geo: URI with the address as the query, in the same window', () => {
  assert.deepEqual(mapsLink(ADDRESS, ANDROID), { href: `geo:0,0?q=${QUERY}`, external: false });
});

test('iPhone and iPadOS (which reports itself as a Mac) get Apple Maps', () => {
  for (const device of [IPHONE, IPADOS]) {
    assert.deepEqual(mapsLink(ADDRESS, device), { href: `https://maps.apple.com/?q=${QUERY}`, external: true });
  }
});

test('everything else gets the OpenStreetMap search', () => {
  for (const device of [MAC, WINDOWS_TOUCH, {}]) {
    assert.deepEqual(mapsLink(ADDRESS, device), { href: `https://www.openstreetmap.org/search?query=${QUERY}`, external: true });
  }
});

test('the encoded address carries no character that could end the query', () => {
  const query = (/** @type {{ href: string }} */ (mapsLink(ADDRESS, ANDROID))).href.split('?q=')[1];
  assert.doesNotMatch(query, /[&#?, ]/);
  assert.equal(decodeURIComponent(query), ADDRESS);
});

test('no address, no link', () => {
  for (const empty of [null, undefined, '', '   ']) assert.equal(mapsLink(empty, ANDROID), null);
});

test('a meeting link is not an address: no maps link, so its token reaches no maps provider', () => {
  for (const link of ['https://zoom.us/j/1?pwd=secret', 'Teams: https://teams.microsoft.com/l/x', 'www.meet.example/abc', 'zoommtg://zoom.us/join?confno=1']) {
    assert.equal(mapsLink(link, ANDROID), null, link);
    assert.equal(mapsLink(link, {}), null, link);
  }
});

/** @param {() => unknown} run */
async function withRealFormat(run) {
  const g = /** @type {any} */ (globalThis);
  const { fmtLocation } = await import('../public/utils/html.ts');
  assert.equal(fmtLocation('a;b'), 'a, b', 'the real one, not the stub of the loader');
  g.__fmtLocation = fmtLocation;
  try { await run(); } finally { delete g.__fmtLocation; }
}

test('a link that only stands free once the text is tidied up is one too', async () => {
  await withRealFormat(() => {
    for (const link of ['Room 3,www.meet.example/x', 'Room 3\\nwww.meet.example/x?t=1', 'Room 3;www.meet.example/x', '(www.meet.example/x)', 'Link:www.meet.example/x']) {
      assert.equal(mapsLink(link, {}), null, link);
    }
    assert.ok(mapsLink('Rathaus\\nMarktplatz 1', {}), 'an escaped address still is an address');
  });
});

test('copying a location keeps a meeting link as it is, and tidies an address', async () => {
  await withRealFormat(() => {
    for (const [stored, copied] of [
      ['https://video.example/join?room=alpha;token=a,b', 'https://video.example/join?room=alpha;token=a,b'],
      ['https://video.example/join?room=alpha\\;token=a\\,b', 'https://video.example/join?room=alpha;token=a,b'],
      ['Room 3,www.meet.example/x;y=1', 'Room 3,www.meet.example/x;y=1'],
      ['Room 3\\nhttps://video.example/j/1', 'Room 3\nhttps://video.example/j/1'],
      ['Rathaus\\nMarktplatz 1\\, 12345 Musterstadt', 'Rathaus, Marktplatz 1, 12345 Musterstadt'],
    ]) assert.equal(locationToCopy(stored), copied);
  });
});

test('a scheme inside a location stays inside the query of the fixed provider', () => {
  const href = mapsLink('javascript:alert(1)', {})?.href ?? '';
  assert.equal(href, 'https://www.openstreetmap.org/search?query=javascript%3Aalert(1)');
});

test('the URL gate of the templates is not widened for geo:', () => {
  assert.equal(safeUrl('geo:0,0?q=x'), SAFE_URL_FALLBACK);
});

/**
 * @param {{ device?: object, clipboard?: object, execCommand?: () => boolean }} browser
 * @param {(seen: any) => unknown} run
 */
function withBrowser({ device = {}, clipboard, execCommand = () => false }, run) {
  const saved = ['window', 'document', 'navigator', '__promptModal', '__askOverModal', '__openModal']
    .map((name) => /** @type {const} */ ([name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const seen = {
    opened: /** @type {unknown[]} */ ([]),
    toasts: /** @type {unknown[]} */ ([]),
    prompts: /** @type {unknown[]} */ ([]),
    modals: /** @type {any[]} */ ([]),
    askedOverModal: 0,
    location: { href: '' },
  };
  const field = { style: {}, focus() {}, select() {}, remove() {} };
  const set = (/** @type {string} */ name, /** @type {unknown} */ value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  set('window', {
    location: seen.location,
    open: (/** @type {unknown[]} */ ...args) => seen.opened.push(args),
    yuvomi: { showToast: (/** @type {string} */ message, /** @type {string} */ tone) => seen.toasts.push([message, tone]) },
  });
  set('document', { createElement: () => field, body: { appendChild() {} }, activeElement: null, execCommand });
  set('navigator', { ...device, clipboard });
  set('__promptModal', (/** @type {unknown[]} */ ...args) => seen.prompts.push(args));
  set('__openModal', (/** @type {any} */ opts) => {
    seen.modals.push(opts);
    opts.onClose?.();
  });
  set('__askOverModal', (/** @type {() => unknown} */ ask) => {
    seen.askedOverModal += 1;
    return ask();
  });
  return Promise.resolve(run(seen)).finally(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
}

test('opening hands geo: to the system and web maps to a new window', async () => {
  await withBrowser({ device: ANDROID }, (seen) => {
    openInMaps('Hauptstr. 1');
    assert.equal(seen.location.href, 'geo:0,0?q=Hauptstr.%201');
    assert.deepEqual(seen.opened, []);
  });
  await withBrowser({ device: IPHONE }, (seen) => {
    openInMaps('Hauptstr. 1');
    assert.deepEqual(seen.opened, [['https://maps.apple.com/?q=Hauptstr.%201', '_blank', 'noopener']]);
    assert.equal(seen.location.href, '');
  });
});

test('copying confirms, and a refused or missing clipboard still hands out the address', async () => {
  const written = /** @type {string[]} */ ([]);
  await withBrowser({ clipboard: { writeText: async (/** @type {string} */ value) => written.push(value) } }, async (seen) => {
    await copyAddress('Hauptstr. 1');
    assert.deepEqual(written, ['Hauptstr. 1']);
    assert.deepEqual(seen.toasts, [['common.addressCopied', 'success']]);
  });
  // Refused clipboard, selection copy works.
  await withBrowser({ clipboard: { writeText: async () => { throw new Error('denied'); } }, execCommand: () => true }, async (seen) => {
    await copyAddress('Hauptstr. 1');
    assert.deepEqual(seen.toasts, [['common.addressCopied', 'success']]);
    assert.deepEqual(seen.prompts, []);
  });
  // Plain HTTP: no clipboard at all, and the selection copy fails too.
  await withBrowser({}, async (seen) => {
    await copyAddress('Hauptstr. 1');
    assert.deepEqual(seen.toasts, []);
    assert.deepEqual(seen.prompts, [['common.copyAddress', 'Hauptstr. 1']]);
  });
});

test('manual copy fallback keeps line breaks in a read-only multi-line textarea (#3934)', async () => {
  await withBrowser({}, async (seen) => {
    const address = '12 Main St\r\n75001 Paris\nFrance';
    await copyAddress(address);
    assert.deepEqual(seen.toasts, []);
    assert.deepEqual(seen.prompts, [], 'multi-line address must not use single-line promptModal');
    assert.equal(seen.askedOverModal, 1, 'opens over any existing modal');
    assert.equal(seen.modals.length, 1);

    const modal = seen.modals[0];
    assert.equal(modal.title, 'common.copyAddress');
    assert.equal(modal.dirtyGuard, false);
    assert.equal(modal.pointerDeadTime, true);
    assert.equal(modal.size, 'sm');
    assert.equal(modal.initialFocus, '#manual-copy-input');

    const body = litDocument.createElement('div');
    modal.mount(body);
    const textarea = body.querySelector('textarea');
    assert.ok(textarea, 'renders a multi-line textarea');
    assert.equal(textarea.value, '12 Main St\n75001 Paris\nFrance');
    assert.ok(textarea.hasAttribute('readonly'), 'textarea must be read-only');
    assert.equal(textarea.getAttribute('rows'), '3');
    assert.equal(textarea.getAttribute('spellcheck'), 'false');
    const label = body.querySelector('label');
    assert.equal(label?.getAttribute('for'), textarea.getAttribute('id'));
    assert.equal(label?.textContent, 'common.copyAddress');
    const closeBtn = body.querySelector('[data-action="close-modal"]');
    assert.ok(closeBtn, 'offers a close button');
    assert.equal(closeBtn.textContent, 'common.close');
  });
});

test('manual copy fallback clamps row count and normalizes lone CR (#3934)', async () => {
  await withBrowser({}, async (seen) => {
    const manyLines = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join('\r');
    await copyAddress(manyLines);
    const modal = seen.modals[0];
    assert.ok(modal, 'opens read-only modal for CR-separated text');
    const body = litDocument.createElement('div');
    modal.mount(body);
    const textarea = body.querySelector('textarea');
    assert.equal(textarea?.value, Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join('\n'));
    assert.equal(textarea?.getAttribute('rows'), '8');
  });
});

test('a row of the read view groups multiple actions together, leaves a single action unwrapped, and omits the wrapper with none (#2535, #3947)', async () => {
  globalThis.HTMLElement ??= /** @type {any} */ (class {});
  const { bodyEl } = await import('../public/components/detail-view/rows.ts');
  const own = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: litDocument, configurable: true, writable: true });
  try {
    const tapped = /** @type {string[]} */ ([]);
    const action = (/** @type {string} */ id) => ({ id, label: id, icon: 'copy', onClick: () => tapped.push(id) });
    const rowOf = (/** @type {any} */ value) => /** @type {any} */ (bodyEl({ sections: [{ label: 'Place', value: 'Berlin', action: value }] })).querySelector('.detail-row');
    const bothRow = rowOf([action('map'), action('copy')]);
    const bothGroups = [...bothRow.querySelectorAll('.detail-row__actions')];
    assert.equal(bothGroups.length, 1, 'multiple actions share one .detail-row__actions container');
    assert.equal(bothGroups[0].parentElement, bothRow);
    const both = [...bothGroups[0].querySelectorAll('.detail-row__action')];
    assert.deepEqual(both.map((b) => b.textContent.trim()), ['map', 'copy']);
    assert.ok(both.every((b) => b.parentElement === bothGroups[0]), 'every action button sits inside the group');
    for (const button of both) button.click();
    assert.deepEqual(tapped, ['map', 'copy']);

    for (const singleValue of [action('map'), [action('map')], [{ id: 'bad', label: 'bad' }, action('map')], [null, action('map')]]) {
      const singleRow = rowOf(singleValue);
      assert.equal(singleRow.querySelector('.detail-row__actions'), null, 'a single action is not wrapped');
      const singleButtons = [...singleRow.querySelectorAll('.detail-row__action')];
      assert.equal(singleButtons.length, 1);
      assert.equal(singleButtons[0].parentElement, singleRow);
    }

    for (const emptyValue of [null, undefined, [], [null], [{ id: 'bad', label: 'bad' }]]) {
      const emptyRow = rowOf(emptyValue);
      assert.equal(emptyRow.querySelector('.detail-row__actions'), null, 'zero actions render no wrapper');
      assert.equal(emptyRow.querySelectorAll('.detail-row__action').length, 0);
    }
  } finally {
    if (own) Object.defineProperty(globalThis, 'document', own);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});
