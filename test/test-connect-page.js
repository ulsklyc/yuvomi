/**
 * Test: the consent page for an AI app (/connect, #4196)
 * Purpose: the page runs as a program in the tree DOM (test/fake-dom.js) against the real
 *          public/api.ts; only `fetch` is played. Asked is what stands on the page, which
 *          request goes out and where the browser is sent - and that the list of errors is
 *          the server's.
 * Run: npm run test:connect-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { stage, settle } from './overview-harness/stage.js';
import { PAGE_ERRORS, errorPage } from '../server/oauth/own-page.ts';

// Every root path is the real file, as in test-auth-pages-ui.js; `t()` answers with the key.
register(`data:text/javascript,${encodeURIComponent(`
  import { existsSync } from 'node:fs';
  const root = ${JSON.stringify(new URL('../public/', import.meta.url).href)};
  const stubbed = ['/i18n.js', '/sw-register.js', '/sw-register.ts'];
  export async function resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/') && !specifier.includes('?') && !stubbed.includes(specifier)) {
      const url = new URL('.' + specifier, root);
      if (existsSync(url)) return nextResolve(url.href, context);
    }
    return nextResolve(specifier, context);
  }
  export async function load(url, context, nextLoad) {
    const loaded = await nextLoad(url, context);
    if (!url.startsWith(root) || !loaded.source) return loaded;
    const source = String(loaded.source);
    return source.includes('import.meta.glob') ? { ...loaded, source: source.replaceAll('import.meta.glob', '(() => ({}))') } : loaded;
  }
`)}`);

const { registerNavigation } = await import('../public/shell/navigation.ts');
const { render } = await import('../public/pages/connect/index.ts');
const { PAGE_NOTICES, leadName, levelsFor, readAddress, returnPath } = await import('../public/pages/connect/model.ts');

const ID = 'request-of-this-browser-0001';
const API = `/api/v1/oauth/requests/${ID}`;
/** @type {import('../public/pages/connect/model.ts').ConnectRequest} */
const REQUEST = {
  id: ID,
  app: { name: 'Claude', host: 'app.example.net' },
  redirect_host: 'app.example.net',
  loopback: false,
  requested: { tasks: 'write', calendar: 'read', meals: 'read' },
  grantable: { tasks: 'write', calendar: 'read' },
  person: { id: 7, name: 'Kim' },
};

/** @typedef {{ method: string, path: string, body: any }} Asked */
/** @typedef {{ status?: number, body?: unknown }} Reply */

/**
 * Opens the page, hands it to `run` and takes the stage down.
 * @param {{ search?: string, request?: object, answer?: (asked: Asked) => Reply | undefined, user?: { id: number } | null, signal?: AbortSignal }} options
 * @param {(page: any) => unknown} run
 */
async function on({ search = `?request=${ID}`, request = REQUEST, answer = () => undefined, user = { id: 7 }, signal }, run) {
  /** @type {Asked[]} */ const asked = [];
  /** @type {string[]} */ const assigned = [];
  /** @type {string[]} */ const navigated = [];
  const s = stage({
    globals: {
      CustomEvent: class { constructor(/** @type {string} */ type, /** @type {any} */ init) { this.type = type; this.detail = init?.detail; } },
      HTMLElement: class {},
      customElements: { define() {}, get() {} },
      fetch: async (/** @type {unknown} */ url, /** @type {{ method?: string, body?: string }} */ opts = {}) => {
        const one = { method: opts.method || 'GET', path: String(url), body: opts.body ? JSON.parse(opts.body) : null };
        asked.push(one);
        const { status = 200, body = {} } = answer(one)
          ?? (one.method === 'GET' ? { body: { data: request } } : { body: { data: { status: 'approved', redirect_to: `/oauth/authorize/${ID}` } } });
        return { status, ok: status < 300, headers: { get: () => null, has: () => false }, json: async () => body };
      },
    },
  });
  registerNavigation(/** @type {any} */ ({ navigate: async (/** @type {string} */ path) => { navigated.push(path); } }));
  /** @type {any} */ (s.doc).cookie = '';
  Object.assign(s.window.location, { search, assign: (/** @type {string} */ to) => { assigned.push(to); } });
  const container = s.doc.createElement('div');
  s.doc.body.append(container);
  const $ = (/** @type {string} */ selector) => {
    const el = container.querySelector(selector);
    assert.ok(el, `${selector} is on the page`);
    return el;
  };
  try {
    await render(/** @type {any} */ (container), { user, signal });
    await settle();
    await run({
      $, container, asked, assigned, navigated,
      text: () => container.textContent,
      focused: () => (container.contains(s.doc.activeElement) ? s.doc.activeElement : null),
      has: (/** @type {string} */ selector) => container.querySelector(selector) !== null,
      posts: () => asked.filter((one) => one.method === 'POST'),
      choose: (/** @type {string} */ module, /** @type {string} */ level) => {
        const select = $(`#connect-module-${module}`);
        select.value = level;
        select.dispatchEvent({ type: 'change', bubbles: true });
      },
      click: async (/** @type {string} */ selector) => { $(selector).click(); await settle(); },
      approve: async () => { $('#connect-form').requestSubmit(); await settle(); },
    });
  } finally {
    s.restore();
  }
}
/** @param {number} status @param {string} [reason] */
const refuses = (status, reason) => (/** @type {Asked} */ one) => (one.path.endsWith('/decision') ? { status, body: { error: 'x', code: status, reason } } : undefined);

test('the errors of the OAuth server and the notices of the page are one list, and every way through the sign-in keeps them', () => {
  assert.deepEqual([...PAGE_NOTICES.keys()].sort(), [...PAGE_ERRORS].sort());
  for (const error of PAGE_ERRORS) assert.deepEqual(readAddress(new URL(errorPage(error), 'https://x').search), { notice: PAGE_NOTICES.get(error) });
});

test('an address without exactly one id asks nobody', async () => {
  for (const search of ['', '?request=', '?request=short', `?request=${ID}&request=${ID}`, `?request=../../../${ID}`, '?request=__proto__']) {
    await on({ search }, ({ asked, text }) => {
      assert.deepEqual(asked, [], search);
      assert.match(text(), /aiConnect\.goneTitle/, search);
    });
  }
});

test('the address of the app leads, its own name is only what it calls itself; a registered app goes by its name', async () => {
  assert.equal(leadName(REQUEST), 'app.example.net');
  assert.equal(leadName({ ...REQUEST, app: { name: 'Helper', host: null } }), 'Helper');
  await on({}, ({ $, text }) => {
    assert.equal($('h2').textContent, 'aiConnect.heading{"app":"app.example.net"}');
    assert.match(text(), /aiConnect\.selfNameLabel[\s\S]*Claude[\s\S]*aiConnect\.selfNameHint/);
    assert.match(text(), /aiConnect\.targetLabel[\s\S]*app\.example\.net/);
    assert.match(text(), /aiConnect\.accountLabel[\s\S]*Kim/);
    assert.doesNotMatch(text(), /targetDiffersHint|loopbackHint|registeredHint/);
  });
  await on({ request: { ...REQUEST, redirect_host: 'other.example.org' } }, ({ text }) => assert.match(text(), /aiConnect\.targetDiffersHint/));
  await on({ request: { ...REQUEST, app: { name: 'Helper', host: null }, redirect_host: 'localhost:1234', loopback: true } }, ({ text }) => {
    assert.match(text(), /aiConnect\.registeredHint/);
    assert.match(text(), /aiConnect\.loopbackHint/);
    assert.doesNotMatch(text(), /selfNameHint|targetDiffersHint/);
  });
});

test('one choice per module that can be given: read is preselected, change only where it was asked for', async () => {
  await on({}, async ({ $, container, text, choose, approve, posts, assigned }) => {
    assert.deepEqual(container.querySelectorAll('select').map((/** @type {any} */ el) => el.id), ['connect-module-tasks', 'connect-module-calendar']);
    const options = (/** @type {string} */ key) => $(`#connect-module-${key}`).querySelectorAll('option');
    assert.deepEqual(options('tasks').map((/** @type {any} */ el) => el.getAttribute('value')), ['none', 'read', 'write']);
    assert.deepEqual(options('calendar').map((/** @type {any} */ el) => el.getAttribute('value')), ['none', 'read']);
    for (const key of ['tasks', 'calendar']) {
      assert.deepEqual(options(key).filter((/** @type {any} */ el) => el.hasAttribute('selected')).map((/** @type {any} */ el) => el.getAttribute('value')), ['read']);
    }
    assert.match(text(), /aiConnect\.calendarHint/);
    assert.match(text(), /aiConnect\.outOfReach/, 'the meals are named as beyond the rights');
    choose('tasks', 'write');
    choose('calendar', 'none');
    await approve();
    assert.deepEqual(posts().map((/** @type {Asked} */ one) => [one.path, one.body]), [[`${API}/decision`, { decision: 'approve', person_id: 7, modules: { tasks: 'write' } }]]);
    assert.deepEqual(assigned, [`/oauth/authorize/${ID}`]);
    assert.match(text(), /aiConnect\.decidedTitle/);
  });
  assert.deepEqual(levelsFor(REQUEST, 'calendar'), ['none', 'read']);
});

test('agreeing is off while nothing is chosen, refusing never is', async () => {
  await on({}, async ({ $, choose, approve, click, posts, assigned, text }) => {
    assert.equal($('#connect-approve').disabled, false);
    choose('tasks', 'none');
    choose('calendar', 'none');
    assert.equal($('#connect-approve').disabled, true);
    assert.match(text(), /aiConnect\.chooseOne/);
    choose('tasks', 'read');
    assert.equal($('#connect-approve').disabled, false);
    assert.doesNotMatch(text(), /aiConnect\.chooseOne/);
    choose('tasks', 'none');
    assert.equal($('#connect-refuse').disabled, false);
    await click('#connect-refuse');
    assert.deepEqual(posts().map((/** @type {Asked} */ one) => one.body), [{ decision: 'refuse', person_id: 7 }]);
    assert.equal(assigned.length, 1);
    void approve;
  });
  await on({ request: { ...REQUEST, grantable: {} } }, async ({ has, text, click, posts }) => {
    assert.equal(has('#connect-approve'), false, 'nothing to give, nothing to agree to');
    assert.match(text(), /aiConnect\.nothingTitle/);
    await click('#connect-refuse');
    assert.equal(posts().length, 1);
  });
});

test('the browser goes only to a path of the OAuth server', async () => {
  for (const to of ['https://evil.example/oauth/authorize/x', '//evil.example/oauth/x', '/oauth/../login', '/oauth/authorize/x?next=//evil', '/oauth\\evil', '/login', '/oauth/', '', null, 7]) {
    assert.equal(returnPath(to), null, String(to));
    await on({ answer: (one) => (one.method === 'POST' ? { body: { data: { status: 'approved', redirect_to: to } } } : undefined) }, async ({ approve, assigned, text }) => {
      await approve();
      assert.deepEqual(assigned, [], String(to));
      assert.match(text(), /aiConnect\.failedTitle/);
    });
  }
  assert.equal(returnPath(`/oauth/authorize/${ID}`), `/oauth/authorize/${ID}`);
});

test('every refusal of the server has a notice of its own, and an app that is away keeps the request', async () => {
  for (const [status, reason, notice] of /** @type {[number, string, string][]} */ ([
    [404, 'ai_request_not_found', 'gone'], [403, 'ai_connect_not_allowed', 'notAllowed'], [403, 'browser_session_required', 'notAllowed'], [409, 'ai_connect_account_changed', 'otherAccount'],
  ])) {
    await on({ answer: refuses(status, reason) }, async ({ approve, text, assigned, has, focused }) => {
      await approve();
      assert.match(text(), new RegExp(`aiConnect\\.${notice}Title`));
      assert.equal(has('#connect-form'), false);
      assert.deepEqual(assigned, []);
      assert.match(focused()?.textContent ?? '', new RegExp(`aiConnect\\.${notice}Title`), 'the pressed button is gone, the notice has the focus');
    });
  }
  // A right went away while the page was open: the page is read again, the old choice would fail for ever.
  let grantable = REQUEST.grantable;
  await on({
    answer: (one) => (one.method === 'GET' ? { body: { data: { ...REQUEST, grantable } } } : refuses(409, 'ai_connect_nothing_granted')(one)),
  }, async ({ approve, has, text, asked, focused }) => {
    grantable = /** @type {any} */ ({ tasks: 'read' });
    await approve();
    assert.deepEqual(asked.map((/** @type {Asked} */ one) => one.method), ['GET', 'POST', 'GET']);
    assert.equal(has('#connect-module-calendar'), false);
    assert.equal(has('#connect-module-tasks'), true);
    assert.match(focused()?.textContent ?? '', /aiConnect\.heading/);
    grantable = /** @type {any} */ ({});
    await approve();
    assert.match(text(), /aiConnect\.nothingTitle/);
  });
  await on({ answer: refuses(409, 'ai_connect_app_unreachable') }, async ({ $, approve, posts }) => {
    await approve();
    assert.equal($('#connect-error').hidden, false);
    assert.equal($('#connect-error').textContent, 'aiConnect.unreachableRetry');
    assert.equal($('#connect-approve').disabled, false, 'it can be tried again');
    await approve();
    assert.equal(posts().length, 2);
  });
  await on({ answer: () => ({ status: 403, body: { error: 'x', code: 403, reason: 'ai_connect_not_allowed' } }) }, async ({ text, click, navigated }) => {
    assert.match(text(), /aiConnect\.notAllowedTitle/);
    await click('.empty-state__cta');
    assert.deepEqual(navigated, ['/'], 'a way on');
  });
});

test('a failed load can be tried again', async () => {
  let broken = true;
  await on({ answer: () => (broken ? { status: 500, body: { error: 'x', code: 500 } } : undefined) }, async ({ text, click, has }) => {
    assert.match(text(), /aiConnect\.loadFailedTitle/);
    broken = false;
    await click('.empty-state__cta');
    assert.equal(has('#connect-form'), true);
  });
});

test('a page drawn for another account shows no request', async () => {
  await on({ user: { id: 8 } }, ({ text, has }) => {
    assert.equal(has('#connect-form'), false);
    assert.match(text(), /aiConnect\.otherAccountTitle/);
  });
});

test('two presses send one answer', async () => {
  await on({}, async ({ $, posts }) => {
    $('#connect-form').requestSubmit();
    $('#connect-form').requestSubmit();
    $('#connect-refuse').click();
    await settle();
    assert.equal(posts().length, 1);
  });
});
