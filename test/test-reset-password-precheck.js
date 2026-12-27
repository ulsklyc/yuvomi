/**
 * Test: /reset-password prueft den Link, bevor jemand tippt (Critique R22, D19)
 *
 * Die Seite zeigte das Formular auch fuer einen abgelaufenen oder schon
 * eingeloesten Link und meldete den toten Link erst nach dem Absenden - alles
 * Eingetippte umsonst. Seit es `POST /auth/reset-password/check` gibt, fragt
 * die Seite vorab und steht gleich im Zustand "Link ungueltig" mit dem Weg zu
 * einem neuen Link.
 *
 * GEMESSEN WIRD DER AUFRUFER: die Seite laeuft als Programm gegen die ECHTE
 * public/api.js (wie test-setup-timezone.js); zugesichert werden die Anfragen,
 * die bei `fetch` ankommen, und der Zustand der Knoten danach. Kein jsdom:
 * die Seite zeichnet mit lit-html in das Baum-DOM aus test/fake-dom.js, auf
 * der Buehne aus test/overview-harness/stage.js (seit Phase 4 R4 ist sie eine
 * lit-Seite; die fruehere Knoten-Attrappe kannte nur die Ids, die die Seite
 * per querySelector holte, und keinen gezeichneten Baum).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { stage } from './overview-harness/stage.js';

// Spaeter registrierte Hooks laufen zuerst: `/api.js` geht an die echte Datei,
// alles andere weiter an test-browser-loader.mjs.
const realApi = new URL('../public/api.js', import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, nextResolve) {
    if (specifier === '/api.js') return nextResolve(${JSON.stringify(realApi)}, context);
    return nextResolve(specifier, context);
  }
`)}`);

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */

/**
 * Der gezeichnete Knoten zu `selector`; fehlt er, ist das ein Befund, keine Attrappe.
 * @param {FakeElement} root
 * @param {string} selector
 */
function found(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `${selector} ist gezeichnet`);
  return el;
}

let requests = [];
let respond = () => ({ status: 200, body: {} });

/** Die Netzschicht des Falls: jede Anfrage an die echte public/api.js landet hier. */
const fakeFetch = async (/** @type {unknown} */ url, /** @type {{ method?: string, body?: string }} */ opts = {}) => {
  const path = String(url);
  const body = opts.body ? JSON.parse(opts.body) : null;
  requests.push({ method: opts.method || 'GET', path, body });
  const { status, body: payload } = respond(path, body);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null, has: () => false },
    json: async () => payload,
  };
};

const { render } = await import('../public/pages/reset-password/index.ts');

/** Rendert /reset-password mit `search` und liefert die Knoten danach. */
async function renderWith(search, check) {
  requests = [];
  respond = (path) => {
    if (path.endsWith('/auth/oidc/config')) return { status: 200, body: { password_login_enabled: true } };
    if (path.endsWith('/auth/reset-password/check')) return check();
    return { status: 404, body: { error: 'not found', code: 404 } };
  };
  // public/api.js liest den CSRF-Token aus `document.cookie` und meldet
  // Schreibvorgaenge als CustomEvent; beides kennt die Buehne nicht von sich aus.
  const s = stage({ globals: { fetch: fakeFetch, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } } });
  try {
    s.doc.cookie = '';
    s.window.location.search = search;
    const container = s.doc.createElement('div');
    s.doc.body.append(container);
    await render(container);
    const form = found(container, '#reset-form');
    const again = found(container, '#reset-request-new');
    return {
      form,
      submitWired: (form.listeners.get('submit') ?? []).length > 0,
      title: found(container, '#reset-title'),
      error: found(container, '#reset-error'),
      again,
      againFocused: s.doc.activeElement === again,
      checks: requests.filter((r) => r.path.endsWith('/auth/reset-password/check')),
      resets: requests.filter((r) => r.path.endsWith('/auth/reset-password')),
    };
  } finally {
    s.restore();
  }
}

test('/reset-password: ein toter Link steht sofort als "Link ungueltig" da, ohne Absenden', async () => {
  const page = await renderWith('?token=abc123', () => ({ status: 200, body: { data: { valid: false } } }));
  assert.equal(page.checks.length, 1, 'die Seite fragt den Server vorab');
  assert.equal(page.checks[0].method, 'POST');
  assert.deepEqual(page.checks[0].body, { token: 'abc123' }, 'der Token geht im Koerper, nicht in der URL');
  assert.doesNotMatch(page.checks[0].path, /abc123/);
  assert.equal(page.resets.length, 0, 'eingeloest wird nichts');
  assert.equal(page.title.textContent, 'resetPassword.invalidTitle');
  assert.equal(page.error.hidden, false);
  assert.equal(page.error.textContent, 'resetPassword.invalidToken');
  assert.equal(page.form.hidden, true, 'kein Formular fuer einen toten Link');
  assert.equal(page.again.hidden, false, '"Neuen Link anfordern" ist der Weg');
  assert.equal(page.againFocused, true);
  assert.equal(page.submitWired, false, 'kein Absenden mehr verdrahtet');
});

test('/reset-password: ein gueltiger Link zeigt das Formular wie bisher', async () => {
  const page = await renderWith('?token=abc123', () => ({ status: 200, body: { data: { valid: true } } }));
  assert.equal(page.checks.length, 1);
  assert.equal(page.title.textContent, 'resetPassword.title');
  assert.equal(page.form.hidden, false);
  assert.equal(page.again.hidden, true);
  assert.equal(page.submitWired, true);
});

test('/reset-password: ein voller Limiter oder ein Serverfehler erklaert den Link nicht fuer tot', async () => {
  for (const status of [429, 500]) {
    const page = await renderWith('?token=abc123', () => ({ status, body: { error: 'x', code: status } }));
    assert.equal(page.checks.length, 1, `HTTP ${status}`);
    assert.equal(page.form.hidden, false, `HTTP ${status}: das Formular bleibt, das Absenden fragt erneut`);
    assert.equal(page.title.textContent, 'resetPassword.title', `HTTP ${status}`);
    assert.equal(page.again.hidden, true, `HTTP ${status}`);
  }
});

test('/reset-password: ohne Token keine Anfrage, sondern der unvollstaendige Link', async () => {
  const page = await renderWith('', () => assert.fail('ohne Token darf nichts gefragt werden'));
  assert.equal(page.checks.length, 0);
  assert.equal(page.error.textContent, 'resetPassword.missingToken');
  assert.equal(page.form.hidden, true);
});
