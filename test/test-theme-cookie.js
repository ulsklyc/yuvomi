/**
 * Test: der yuvomi-theme-Cookie (#3571, #3573)
 * Zweck: /manifest.webmanifest (server/index.js, server/utils/manifest-theme-colors.js) liest
 *        diesen Cookie fuer das Farbpaar einer installierten Android-App - localStorage allein
 *        erreicht den Server nicht. Zwei Schreiber halten ihn synchron: das klassische
 *        theme-init.js beim ersten Laden (vor jedem Modul, vor dem Manifest-Abruf) und
 *        public/utils/theme-cookie.ts bei jedem Wechsel zur Laufzeit (Router, Einstellungen).
 *        Dieser Test haelt den Cookie-NAMEN in beiden Dateien zusammen und prueft beide
 *        Schreiber unabhaengig - ein Browser kommt in dieser Suite nicht vor.
 * Ausführen: node --test test/test-theme-cookie.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from './read-source.js';

const THEME_INIT_SOURCE = readFileSync(new URL('../public/theme-init.js', import.meta.url), 'utf8');

/** Ein `document`, dessen `cookie`-Eigenschaft wie im echten Browser jede Zuweisung anhaengt. */
function cookieJar(initial = '') {
  /** @type {string[]} */
  const written = [];
  let value = initial;
  return {
    written,
    get value() { return value; },
    documentElement: {
      setAttribute: () => {},
      removeAttribute: () => {},
    },
    get cookie() { return value; },
    set cookie(entry) {
      written.push(entry);
      const [pair] = entry.split(';');
      const [name, val] = pair.split('=');
      if (/max-age=0/.test(entry)) {
        value = value.split('; ').filter((p) => !p.startsWith(`${name}=`)).join('; ');
      } else {
        const rest = value.split('; ').filter((p) => p && !p.startsWith(`${name}=`));
        rest.push(`${name}=${val}`);
        value = rest.join('; ');
      }
    },
  };
}

/**
 * Fuehrt theme-init.js wie der Browser es im <head> ausfuehrt, mit einem gegebenen Cookie-Jar.
 * @param {{ stored?: string | null, jar?: ReturnType<typeof cookieJar> }} [opts]
 */
function firstPaint({ stored = null, jar = cookieJar() } = {}) {
  vm.runInNewContext(THEME_INIT_SOURCE, {
    document: {
      documentElement: jar.documentElement,
      get cookie() { return jar.cookie; },
      set cookie(v) { jar.cookie = v; },
      querySelectorAll: () => [],
      querySelector: () => null,
    },
    localStorage: { getItem: (/** @type {string} */ k) => (k === 'yuvomi-theme' ? stored : null) },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 },
    location: { pathname: '/tasks' },
  });
  return jar;
}

// --------------------------------------------------------
// theme-init.js: der Cookie beim ersten Laden, vor jedem Modul
// --------------------------------------------------------

test('theme-init.js schreibt den Cookie bei einer ausdruecklichen dunklen Wahl', () => {
  const jar = firstPaint({ stored: 'dark' });
  assert.match(jar.value, /(^|; )yuvomi-theme=dark(;|$)/);
});

test('theme-init.js schreibt den Cookie bei einer ausdruecklichen hellen Wahl', () => {
  const jar = firstPaint({ stored: 'light' });
  assert.match(jar.value, /(^|; )yuvomi-theme=light(;|$)/);
});

test('theme-init.js loescht den Cookie bei Automatik (kein gespeichertes Theme)', () => {
  const jar = cookieJar('yuvomi-theme=dark; other=1');
  firstPaint({ stored: null, jar });
  assert.doesNotMatch(jar.value, /yuvomi-theme=/, 'Automatik liess den vorigen Cookie stehen');
  assert.match(jar.value, /other=1/, 'ein fremder Cookie wurde mitgeloescht');
});

test('theme-init.js setzt path=/ und SameSite=Lax, damit der Server ihn ueberall liest', () => {
  const jar = firstPaint({ stored: 'dark' });
  const written = jar.written.find((w) => w.startsWith('yuvomi-theme=dark'));
  assert.ok(written, 'kein Schreibversuch gefunden');
  assert.match(written, /path=\//);
  assert.match(written, /SameSite=Lax/i);
});

// --------------------------------------------------------
// Beide Schreiber nennen denselben Cookie-Namen (sonst liest der Server nie den
// einen, waehrend die Seite den anderen pflegt)
// --------------------------------------------------------

test('theme-init.js und theme-cookie.ts tragen denselben Cookie-Namen', async () => {
  const { THEME_COOKIE_NAME } = await import('../public/utils/theme-cookie.ts');
  assert.equal(THEME_COOKIE_NAME, 'yuvomi-theme');
  assert.match(THEME_INIT_SOURCE, /localStorage\.getItem\('yuvomi-theme'\)/,
    'theme-init.js liest nicht mehr denselben localStorage-Schluessel - sein eigener Cookie-Block duerfte dann den falschen Wert tragen');
  assert.match(THEME_INIT_SOURCE, /document\.cookie = 'yuvomi-theme=/,
    `theme-init.js schreibt nicht mehr den Cookie-Namen ${THEME_COOKIE_NAME} woertlich`);
});

// --------------------------------------------------------
// public/utils/theme-cookie.ts: derselbe Cookie zur Laufzeit (Router, Einstellungen)
// --------------------------------------------------------

test('syncThemeCookie(\'dark\'|\'light\') schreibt den jeweiligen Cookie', async () => {
  const { syncThemeCookie } = await import('../public/utils/theme-cookie.ts');
  /** @type {string[]} */
  const writes = [];
  const g = /** @type {any} */ (globalThis);
  g.document = { get cookie() { return ''; }, set cookie(/** @type {string} */ v) { writes.push(v); } };
  try {
    syncThemeCookie('dark');
    syncThemeCookie('light');
  } finally {
    delete g.document;
  }
  assert.ok(writes.some((w) => w.startsWith('yuvomi-theme=dark')), writes.join(' | '));
  assert.ok(writes.some((w) => w.startsWith('yuvomi-theme=light')), writes.join(' | '));
});

test('syncThemeCookie(\'system\') loescht den Cookie (max-age=0)', async () => {
  const { syncThemeCookie } = await import('../public/utils/theme-cookie.ts');
  /** @type {string[]} */
  const writes = [];
  const g = /** @type {any} */ (globalThis);
  g.document = { get cookie() { return ''; }, set cookie(/** @type {string} */ v) { writes.push(v); } };
  try {
    syncThemeCookie('system');
  } finally {
    delete g.document;
  }
  assert.equal(writes.length, 1);
  assert.match(writes[0], /^yuvomi-theme=;/);
  assert.match(writes[0], /max-age=0/);
});

test('syncThemeCookie faellt tolerant aus, wenn document.cookie nicht schreibbar ist', async () => {
  const { syncThemeCookie } = await import('../public/utils/theme-cookie.ts');
  const g = /** @type {any} */ (globalThis);
  g.document = {
    get cookie() { return ''; },
    set cookie(_v) { throw new Error('private mode'); },
  };
  try {
    assert.doesNotThrow(() => syncThemeCookie('dark'));
  } finally {
    delete g.document;
  }
});
