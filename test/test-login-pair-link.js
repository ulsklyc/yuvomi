/**
 * Test: Sign-in page links to the wall-tablet pairing page (#3146)
 * Purpose: An iPad installed as a Home Screen PWA keeps its own cookie jar and
 *          has no address bar, so landing on /login without a link to /pair
 *          traps the user. Measured on the drawn page (public/pages/login/index.ts
 *          on the tree DOM of test/fake-dom.js): password sign-in and SSO-only
 *          both carry one link to /pair, a click goes through the router
 *          instead of loading the page, and the second-factor step drops it.
 * Run: npm run test:login-pair-link
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { stage } from './overview-harness/stage.js';

const { render } = await import('../public/pages/login/index.ts');

/** @type {Record<string, any>} */
const browser = /** @type {any} */ (globalThis);

/**
 * Draws the sign-in page and hands its container to `inspect` while the stage stands.
 * @param {{ oidc?: Record<string, unknown>, search?: string }} options
 * @param {(ctx: { container: import('./fake-dom.js').FakeElement, navigatedTo: string[] }) => void} inspect
 */
async function withLogin({ oidc = { enabled: false }, search = '' }, inspect) {
  /** @type {string[]} */
  const navigatedTo = [];
  const s = stage({
    yuvomi: { navigate: async (/** @type {string} */ path) => { navigatedTo.push(path); } },
    globals: {
      fetch: async (/** @type {string} */ url) => ({ json: async () => (url === '/api/v1/auth/oidc/config' ? oidc : {}) }),
    },
  });
  s.window.location.pathname = '/login';
  s.window.location.search = search;
  browser.__apiStub = { get: async () => ({ data: { enabled: false } }) };
  try {
    const container = s.doc.createElement('div');
    s.doc.body.append(container);
    await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    inspect({ container, navigatedTo });
  } finally {
    delete browser.__apiStub;
    s.restore();
  }
}

/**
 * One link to /pair in the card, visible, and a click on it stays in the app.
 * @param {{ container: import('./fake-dom.js').FakeElement, navigatedTo: string[] }} ctx
 */
function assertPairLink({ container, navigatedTo }) {
  const links = container.querySelectorAll('.auth-card a[href="/pair"]');
  assert.equal(links.length, 1, 'one link to the pairing page');
  const [link] = links;
  assert.equal(link.textContent.trim(), 'login.pairWallTablet');
  assert.equal(link.closest('[hidden]') === null, true, 'the link does not stand in a hidden part of the card');
  /** @type {any} */
  const click = { type: 'click', bubbles: true, cancelable: true };
  link.dispatchEvent(click);
  assert.equal(click.defaultPrevented, true, 'the browser does not load the page anew');
  assert.deepEqual(navigatedTo, ['/pair']);
}

test('password sign-in links to /pair through the router', async () => {
  await withLogin({}, (ctx) => {
    assert.equal(ctx.container.querySelector('#auth-form')?.hidden, false, 'precondition: the password form shows');
    assertPairLink(ctx);
  });
});

test('SSO-only sign-in keeps the link, outside the hidden password form', async () => {
  await withLogin({ oidc: { enabled: true, provider: 'generic', password_login_enabled: false } }, (ctx) => {
    assert.ok(ctx.container.querySelector('#sso-only-block'), 'precondition: SSO is the only way in');
    assertPairLink(ctx);
  });
});

test('the second-factor step drops the link', async () => {
  await withLogin({ search: '?two_factor=1' }, ({ container }) => {
    assert.ok(container.querySelector('#two-factor-form'), 'precondition: the code form shows');
    assert.equal(container.querySelectorAll('a[href="/pair"]').length, 0);
  });
});
