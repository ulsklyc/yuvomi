/**
 * Test: Sign-in page links to the wall-tablet pairing page (#3146)
 * Purpose: An iPad installed as a Home Screen PWA keeps its own cookie jar and
 *          has no address bar, so landing on /login without a link to /pair
 *          traps the user. Measured on the rendered public/pages/login.js page:
 *          password sign-in and SSO-only both render a quiet client-side link
 *          to /pair using login.pairWallTablet and clicking it invokes
 *          window.yuvomi.navigate('/pair'), while the 2FA step replaces the
 *          card and omits the pairing link.
 * Run: npm run test:login-pair-link
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { render } = await import('../public/pages/login.js');

/**
 * Minimal DOM element stand-in for rendering public/pages/login.js.
 * @param {string} [href]
 * @returns {Record<string, any>}
 */
function makeElement(href = '') {
  /** @type {Record<string, Array<(event: any) => void>>} */
  const handlers = {};
  return {
    handlers,
    value: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    textContent: '',
    classList: { toggle() {}, remove() {}, add() {} },
    addEventListener(/** @type {string} */ type, /** @type {(event: any) => void} */ fn) {
      (handlers[type] ??= []).push(fn);
    },
    getAttribute(/** @type {string} */ name) {
      return name === 'href' ? href : null;
    },
    setAttribute() {},
    removeAttribute() {},
    focus() {},
    select() {},
    remove() {},
    closest() { return { classList: this.classList }; },
    insertBefore() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

/**
 * Extracts all `<a ... data-link ...>` tags from rendered HTML.
 * @param {string} html
 * @returns {Array<{ href: string, text: string }>}
 */
function parseDataLinks(html) {
  return [...html.matchAll(/<a\b([^>]*\bdata-link\b[^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    href: m[1].match(/\bhref="([^"]+)"/)?.[1] ?? '',
    text: m[2].trim(),
  }));
}

/**
 * Renders the login page with a given OIDC config and URL search string, runs
 * `inspect` while the simulated browser globals are active, then restores them.
 * @param {{ oidc?: Record<string, unknown>, search?: string }} options
 * @param {(ctx: { markup: string, cardMarkup: string, linkElements: Array<ReturnType<typeof makeElement>>, navigatedTo: string[] }) => void | Promise<void>} inspect
 */
async function withRenderedLogin({ oidc = { enabled: false }, search = '' }, inspect) {
  const browser = /** @type {Record<string, any>} */ (globalThis);
  const saved = {
    localStorage: browser.localStorage,
    location: browser.location,
    history: browser.history,
    document: browser.document,
    window: browser.window,
    fetch: browser.fetch,
    __apiStub: browser.__apiStub,
  };

  /** @type {string[]} */
  const navigatedTo = [];
  let markup = '';
  let cardMarkup = '';

  const username = makeElement();
  const password = makeElement();
  const submit = makeElement();
  const form = makeElement();
  form.username = username;
  form.password = password;
  form.querySelector = (/** @type {string} */ sel) => (/** @type {Record<string, any>} */ ({
    '#username': username,
    '#password': password,
  }))[sel] ?? null;

  const twoFactorForm = makeElement();
  const twoFactorInput = makeElement();
  const twoFactorError = makeElement();
  const twoFactorBtn = makeElement();
  twoFactorBtn.querySelector = () => makeElement();

  const card = makeElement();
  card.replaceChildren = () => { cardMarkup = ''; };
  card.insertAdjacentHTML = (/** @type {string} */ _pos, /** @type {string} */ html) => { cardMarkup += html; };
  card.querySelector = (/** @type {string} */ sel) => (/** @type {Record<string, any>} */ ({
    '#two-factor-form': twoFactorForm,
    '#two-factor-code': twoFactorInput,
    '#two-factor-error': twoFactorError,
    '#two-factor-btn': twoFactorBtn,
  }))[sel] ?? null;

  const errorEl = makeElement();
  const capsEl = makeElement();
  const showPasswordBtn = makeElement();
  /** @type {Array<ReturnType<typeof makeElement>>} */
  let linkElements = [];

  const container = makeElement();
  container.replaceChildren = () => { markup = ''; linkElements = []; };
  container.insertAdjacentHTML = (/** @type {string} */ _pos, /** @type {string} */ html) => {
    markup += html;
    linkElements = parseDataLinks(markup).map((link) => makeElement(link.href));
  };
  container.querySelector = (/** @type {string} */ sel) => (/** @type {Record<string, any>} */ ({
    '#auth-form': form,
    '#auth-btn': submit,
    '#form-error': errorEl,
    '#auth-capslock': capsEl,
    '#username': username,
    '#show-password-form': showPasswordBtn,
    '.auth-card': card,
  }))[sel] ?? null;
  container.querySelectorAll = (/** @type {string} */ sel) => (sel === 'a[data-link]' ? linkElements : []);

  browser.localStorage = { getItem: () => null, setItem() {} };
  browser.location = { search, pathname: '/login' };
  browser.history = { replaceState() {} };
  browser.document = { title: '', querySelector: () => null, createElement: () => makeElement() };
  browser.window = {
    isSecureContext: false,
    location: browser.location,
    yuvomi: { navigate: (/** @type {string} */ target) => { navigatedTo.push(target); } },
  };
  browser.fetch = async (/** @type {string} */ url) => ({
    json: async () => (url === '/api/v1/auth/oidc/config' ? oidc : { version: '1.0.0', app_name: 'Yuvomi' }),
  });
  browser.__apiStub = { get: async () => ({ data: { enabled: false } }) };

  try {
    await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
    await inspect({ markup, cardMarkup, linkElements, navigatedTo });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete browser[k];
      else browser[k] = v;
    }
  }
}

test('password sign-in renders a quiet client-side link to /pair', async () => {
  await withRenderedLogin({}, ({ markup, linkElements, navigatedTo }) => {
    assert.match(markup, /<p class="auth-card__pair">\s*<a href="\/pair" data-link>login\.pairWallTablet<\/a>\s*<\/p>/);

    const pairLink = linkElements.find((el) => el.getAttribute('href') === '/pair');
    assert.ok(pairLink, 'pair link is wired via a[data-link]');
    assert.equal(pairLink.handlers.click?.length, 1);

    let prevented = false;
    pairLink.handlers.click[0]({ preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.deepEqual(navigatedTo, ['/pair']);
  });
});

test('SSO-only sign-in still renders the /pair link and navigates on click', async () => {
  await withRenderedLogin(
    { oidc: { enabled: true, provider: 'generic', password_login_enabled: false } },
    ({ markup, linkElements, navigatedTo }) => {
      assert.match(markup, /id="sso-only-block"/);
      assert.match(markup, /<p class="auth-card__pair">\s*<a href="\/pair" data-link>login\.pairWallTablet<\/a>\s*<\/p>/);

      const pairLink = linkElements.find((el) => el.getAttribute('href') === '/pair');
      assert.ok(pairLink, 'pair link is wired in SSO-only mode');
      let prevented = false;
      pairLink.handlers.click[0]({ preventDefault() { prevented = true; } });
      assert.equal(prevented, true);
      assert.deepEqual(navigatedTo, ['/pair']);
    },
  );
});

test('the second-factor step replaces the card and omits the /pair link', async () => {
  await withRenderedLogin({ search: '?two_factor=1' }, ({ cardMarkup }) => {
    assert.match(cardMarkup, /id="two-factor-form"/);
    assert.doesNotMatch(cardMarkup, /href="\/pair"/);
  });
});
