/**
 * Test: die Seiten vor der App-Shell (/login, /setup, /join, /forgot-password,
 *       /reset-password, /pair), dazu offline.html und die beiden
 *       Einstellungsblaetter mit demselben Passwort-Auge.
 * Zweck: jede Seite laeuft als Programm im Baum-DOM (test/fake-dom.js) gegen
 *        die ECHTE public/api.ts; nachgestellt ist nur `fetch`. Zugesichert wird,
 *        was gezeichnet ist, was nach dem Absenden dasteht, wo der Fokus liegt
 *        und welche Anfrage hinausging - nicht, wie eine Zeile geschrieben ist.
 *        Stylesheets werden ueber die kleine Kaskade gefragt (test/css-cascade.js).
 * Ausfuehren: npm run test:auth-pages-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { register } from 'node:module';

import { matchesComplex } from './fake-dom.js';
import { DESKTOP, elementOf, parseHtml, sheet, stylesheet, token } from './css-cascade.js';
import { stage, settle } from './overview-harness/stage.js';
import { BAD_CONNECT_IDS, CONNECT_ID } from './connect-ids.js';
import { readFileSync } from './read-source.js';
import { generatePairingCode, normalizePairingCode } from '../server/services/display-accounts.js';

// Spaeter registrierte Hooks laufen zuerst: jeder Wurzelpfad geht an die ECHTE
// Datei, nur die Uebersetzung (`t()` nennt den Schluessel) und der Service
// Worker bleiben die Attrappen von test-browser-loader.mjs. `import.meta.glob`
// ist eine Zusage von Vite; die Shell braucht sie nicht, um sich zu zeichnen.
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

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {{ method: string, path: string, body: any }} Asked */
/** @typedef {{ status?: number, body?: unknown }} Reply */
/** @typedef {(asked: Asked) => Reply | undefined} Answer */

const read = (/** @type {string} */ rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const LOCALES = new URL('../public/locales/', import.meta.url);
const locales = readdirSync(LOCALES).filter((f) => f.endsWith('.json'))
  .map((file) => ({ file, dict: JSON.parse(readFileSync(new URL(file, LOCALES), 'utf8')) }));
const de = locales.find((l) => l.file === 'de.json')?.dict;
const authCss = sheet('auth.css');
const layoutCss = sheet('layout.css');

// ---------------------------------------------------------------- die Buehne

/** Was der Server ohne Vorgabe des Falls antwortet: alles moeglich, nichts tot. @type {Answer} */
const HEALTHY = ({ path }) => {
  if (path.endsWith('/auth/oidc/config')) return { body: { enabled: false, password_login_enabled: true } };
  if (path.endsWith('/version')) return { body: { version: '1.2.3', password_reset_enabled: true } };
  if (path.includes('/auth/invites/preview')) return { body: { data: { valid: true } } };
  if (path.endsWith('/auth/reset-password/check')) return { body: { data: { valid: true } } };
  if (path.endsWith('/auth/passkeys/config')) return { body: { data: { enabled: false } } };
  return undefined;
};

/** Baut Buehne und Netz, ruft `draw(container)` und liefert, womit ein Fall die Seite bedient. */
async function open(/** @type {(container: HTMLElement) => unknown} */ draw, { search = '', answer = /** @type {Answer} */ (() => undefined), local = /** @type {[string, string][]} */ ([]), prepare = /** @type {(s: ReturnType<typeof stage>) => void} */ (() => {}) } = {}) {
  /** @type {Asked[]} */
  const asked = [];
  /** @type {string[]} */
  const navigated = [];
  const s = stage({
    local,
    globals: {
      CustomEvent: class { constructor(/** @type {string} */ type, /** @type {any} */ init) { this.type = type; this.detail = init?.detail; } },
      HTMLElement: class {},
      customElements: { define() {}, get() {} },
      fetch: async (/** @type {unknown} */ url, /** @type {{ method?: string, body?: string }} */ opts = {}) => {
        const request = { method: opts.method || 'GET', path: String(url), body: opts.body ? JSON.parse(opts.body) : null };
        asked.push(request);
        const { status = 200, body = {} } = answer(request) ?? HEALTHY(request) ?? { status: 404, body: { error: 'not found', code: 404 } };
        return { status, ok: status < 300, headers: { get: () => null, has: () => false }, json: async () => body };
      },
    },
  });
  registerNavigation(/** @type {any} */ ({ navigate: async (/** @type {string} */ path) => { navigated.push(path); } }));
  /** @type {any} */ (s.doc).cookie = '';
  s.window.location.search = search;
  prepare(s);
  const container = s.doc.createElement('div');
  s.doc.body.append(container);
  try {
    await draw(/** @type {any} */ (container));
    await settle();
  } catch (err) {
    s.restore();
    throw err;
  }
  // `field.form` kennt das Baum-DOM nicht; die Seiten fragen es beim Tippen.
  for (const field of container.querySelectorAll('input')) Object.defineProperty(field, 'form', { get() { return this.closest('form'); } });
  const $ = (/** @type {string} */ selector) => {
    const el = container.querySelector(selector);
    assert.ok(el, `${selector} ist gezeichnet`);
    return el;
  };
  return {
    $, asked, container, navigated, doc: s.doc, window: s.window, restore: s.restore,
    /** Der Fokus steht auf `el`. Verglichen wird die Identitaet: ein Fehlschlag druckte sonst den ganzen Baum. */
    hasFocus: (/** @type {FakeElement} */ el, /** @type {string} */ why = `der Fokus steht auf #${el.id}`) => assert.ok(s.doc.activeElement === el, `${why} (er steht auf ${s.doc.activeElement?.id || s.doc.activeElement?.tagName})`),
    /** Alle Anfragen, die etwas schreiben (ohne die Vorpruefung des Links). */
    writes: () => asked.filter((r) => r.method !== 'GET' && !/\/check$|invites\/preview/.test(r.path)),
    /** Tippt Werte in Felder, ohne ein Ereignis (wie ein Passwortmanager) - `type` tippt. */
    fill: (/** @type {Record<string, string>} */ values) => { for (const [sel, value] of Object.entries(values)) $(sel).value = value; },
    type: (/** @type {string} */ sel, /** @type {string} */ value) => { $(sel).value = value; $(sel).dispatchEvent({ type: 'input', bubbles: true }); },
    submit: async () => { $('form').requestSubmit(); await settle(); },
  };
}

/** @typedef {Awaited<ReturnType<typeof open>>} Page */

const { registerNavigation } = await import('../public/shell/navigation.ts');

const { render: login } = await import('../public/pages/login/index.ts');
const { render: setup } = await import('../public/pages/setup/index.ts');
const { render: join } = await import('../public/pages/join/index.ts');
const { render: forgot } = await import('../public/pages/forgot-password/index.ts');
const { render: reset } = await import('../public/pages/reset-password/index.ts');
const { render: pair } = await import('../public/pages/pair-display/index.ts');

/** `fn` an der offenen Seite, danach ist die Buehne abgebaut. */
async function on(/** @type {Parameters<typeof open>[0]} */ draw, /** @type {Parameters<typeof open>[1]} */ options, /** @type {(page: Page) => unknown} */ fn) {
  const page = await open(draw, options);
  try { await fn(page); } finally { page.restore(); }
}

const noReset = (/** @type {Asked} */ { path }) => (path.endsWith('/version') ? { body: { password_reset_enabled: false } } : undefined);
const ssoOnly = (/** @type {Asked} */ { path }) => (path.endsWith('/auth/oidc/config') ? { body: { enabled: true, password_login_enabled: false, guest_password_login_enabled: true } } : undefined);
const bothWays = (/** @type {Asked} */ { path }) => (path.endsWith('/auth/oidc/config') ? { body: { enabled: true, password_login_enabled: true } } : undefined);
const invite = (/** @type {object} */ data) => (/** @type {Asked} */ { path }) => (path.includes('/auth/invites/preview') ? { body: { data } } : undefined);
const TOKEN = '?token=abc123';

/** Jede Fassung, in der eine Seite vor der Anmeldung stehen kann. @type {[string, Parameters<typeof open>[0], Parameters<typeof open>[1]][]} */
const STATES = [
  ['/login', login, {}],
  ['/login nur SSO', login, { answer: ssoOnly }],
  ['/login beide Wege', login, { answer: bothWays }],
  ['/login zweiter Schritt', login, { search: '?two_factor=1' }],
  ['/setup', setup, {}],
  ['/join', join, { search: TOKEN }],
  ['/join vorgegebener Name', join, { search: TOKEN, answer: invite({ valid: true, username: 'kim', display_name: 'Kim' }) }],
  ['/join tot', join, {}],
  ['/join voruebergehend', join, { search: TOKEN, answer: ({ path }) => (path.includes('preview') ? { status: 429 } : undefined) }],
  ['/forgot-password', forgot, {}],
  ['/forgot-password ohne Reset', forgot, { answer: noReset }],
  ['/reset-password', reset, { search: TOKEN }],
  ['/reset-password tot', reset, {}],
  ['/reset-password ohne Passwoerter', reset, { search: TOKEN, answer: ssoOnly }],
  ['/pair', pair, {}],
];

/** @param {FakeElement} root */
const everything = (root) => [...root.querySelectorAll('*')];
const visible = (/** @type {FakeElement} */ el) => el.closest('[hidden]') === null;

/** Die Meldung steht an `field`: in seiner Gruppe, rot, verknuepft, mit Fokus, und nichts ging hinaus. */
function assertAtField(/** @type {Page} */ page, /** @type {string} */ field, /** @type {string} */ message, /** @type {{ sent?: number, error?: string }} */ { sent = 0, error = '[role="alert"]' } = {}) {
  const el = page.$(field);
  const alert = page.$(error);
  assert.equal(alert.textContent, message);
  assert.equal(alert.hidden, false, `${message}: sichtbar`);
  assert.equal(el.getAttribute('aria-invalid'), 'true', `${message}: ${field} ist als falsch markiert`);
  assert.equal((el.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id === alert.id).length, 1, `${message}: ${field} nennt die Meldung, genau einmal`);
  assert.ok(el.closest('.form-group')?.classList.contains('form-group--error'), `${message}: ${field} ist rot`);
  page.hasFocus(el, `${message}: der Fokus steht im Feld`);
  assert.equal(page.writes().length, sent, `${message}: Anfragen an den Server`);
}

/** Nach einer Eingabe steht keine Meldung und keine Markierung mehr da. */
function assertClean(/** @type {Page} */ page) {
  assert.equal(page.$('[role="alert"]').hidden, true, 'die Meldung blieb nach der Korrektur stehen');
  assert.equal(page.container.querySelectorAll('[aria-invalid="true"], .form-group--error').length, 0, 'ein Feld blieb markiert');
}

// ------------------------------------------------- was jede Seite gemeinsam hat

test('jedes Karten-, Hero- und Formular-Element der Auth-Seiten wird von einer Regel in auth.css getroffen', async () => {
  // `.auth-card__title` stand im Markup von vier Seiten und hatte KEINE Regel
  // (Critique 2026-09-26): das <h1> fiel auf die Reset-Basis zurueck. Seit R22
  // auch die Formular-Teile (`auth-form__forgot` war schwarzer Fliesstext).
  const selectors = authCss.rules.flatMap((r) => r.selectors);
  const seen = new Set();
  const missing = new Set();
  for (const [name, draw, options] of STATES) {
    await on(draw, options, ({ container }) => {
      for (const el of everything(container)) {
        for (const cls of el.className.split(/\s+/).filter((c) => /^auth-(?:card|hero|form)__/.test(c))) {
          seen.add(cls);
          // Die Regel muss an DIESER Klasse haengen und das Element treffen,
          // bei einem Traeger (`.auth-form__forgot a`) reicht das Kind.
          const own = selectors.filter((s) => new RegExp(`\\.${cls}(?![\\w-])`).test(s));
          if (!own.some((s) => [el, ...el.descendants()].some((node) => matchesComplex(s, node)))) missing.add(`${name}: ${cls}`);
        }
      }
    });
  }
  assert.deepEqual([...missing], [], 'ohne Regel (faellt auf die Reset-Basis zurueck)');
  for (const cls of ['auth-card__title', 'auth-card__intro', 'auth-hero__mark', 'auth-form__hint', 'auth-form__forgot', 'auth-form__sso-only', 'auth-form__lead']) assert.ok(seen.has(cls), `Reichweite: ${cls} wird gezeichnet`);
});

test('jede Seite traegt denselben Kopf mit der Marke, genau eine h1, und der Kartentitel ist ein Titel', async () => {
  let titles = 0;
  for (const [name, draw, options] of STATES) {
    await on(draw, options, ({ container }) => {
      const main = elementOf(container, 'main.auth-page');
      assert.equal(container.querySelectorAll('.auth-hero').length, 1, `${name}: ein Kopf`);
      const [hero] = main.children;
      assert.ok(hero.classList.contains('auth-hero'), `${name}: die Seite beginnt mit dem Kopf`);
      assert.equal(hero.querySelectorAll('.auth-hero__mark[aria-hidden="true"] > svg.brand-mark').length, 1, `${name}: der Kopf traegt die Bildmarke`);
      assert.equal(container.querySelectorAll('h1').length, 1, `${name}: eine Seite, eine h1`);

      const heroTitle = elementOf(hero, '.auth-hero__title');
      assert.equal(heroTitle.textContent, 'Yuvomi');
      const cardTitle = container.querySelector('.auth-card__title');
      if (!cardTitle) return;
      titles += 1;
      const styled = (/** @type {FakeElement} */ el, /** @type {string} */ prop) => authCss.value(el, prop, { env: DESKTOP });
      assert.equal(styled(cardTitle, 'font-size'), token('--type-toolbar-title'), `${name}: Title-2-Stufe`);
      assert.equal(styled(cardTitle, 'font-weight'), token('--font-weight-bold'), `${name}: fett`);
      assert.equal(styled(cardTitle, 'color'), token('--color-text-primary'), `${name}: Label-Farbe`);
      // Ueber einer Karte mit eigenem Titel tritt der Name eine Stufe zurueck.
      assert.equal(styled(heroTitle, 'font-size'), token('--type-section-title'), `${name}: die leise Fassung des Kopfs`);
    });
  }
  assert.ok(titles >= 9, `Reichweite: nur ${titles} Fassungen mit Kartentitel`);
  await on(login, {}, ({ container }) => {
    assert.equal(authCss.value(elementOf(container, '.auth-hero__title'), 'font-size', { env: DESKTOP }), token('--type-page-title-mobile'), 'ohne Kartentitel fuehrt der Name die Seite');
  });
});

/** Ein Auge am Feld: in seiner Huelle, mit Namen, und ein Druck zeigt und verbirgt. */
function assertEye(/** @type {string} */ name, /** @type {FakeElement} */ field, /** @type {{ show: string, hide: string }} */ { show, hide }) {
  const wrapper = field.parentElement;
  assert.ok(wrapper && wrapper.classList.contains('input-password-wrapper'), `${name}: das Auge sitzt im Feld`);
  const eyes = wrapper.querySelectorAll('button');
  assert.equal(eyes.length, 1, `${name}: ein Auge`);
  const [eye] = eyes;
  assert.equal(eye.type, 'button', `${name}: das Auge sendet das Formular nicht ab`);
  assert.equal(eye.getAttribute('aria-label'), show);
  eye.click();
  assert.equal(field.type, 'text', `${name}: ein Druck zeigt das Passwort`);
  assert.equal(eye.getAttribute('aria-label'), hide);
  eye.click();
  assert.equal(field.type, 'password', `${name}: der zweite verbirgt es`);
  assert.equal(eye.getAttribute('aria-label'), show);
  // Die Form kommt aus layout.css (global), nicht aus auth.css: dasselbe Auge
  // steht auch in den Einstellungen (Critique R24 G6-Einst-P3-4).
  assert.equal(layoutCss.value(eye, 'position', { env: DESKTOP }), 'absolute', `${name}: layout.css setzt das Auge ins Feld`);
  assert.ok(layoutCss.value(field, 'padding-inline-end', { env: DESKTOP }) ?? layoutCss.value(field, 'padding-right', { env: DESKTOP }), `${name}: das Feld macht dem Auge Platz`);
  assert.equal(authCss.value(eye, 'position', { env: DESKTOP }), null, `${name}: keine zweite Fassung in auth.css`);
}

test('jedes Passwortfeld vor der Anmeldung traegt das eine Auge', async () => {
  let fields = 0;
  for (const [name, draw, options] of STATES) {
    await on(draw, options, ({ container }) => {
      const area = draw === setup ? 'setup' : 'login';
      for (const field of container.querySelectorAll('input[type="password"]')) {
        fields += 1;
        assertEye(`${name} #${field.id}`, field, { show: `${area}.showPassword`, hide: `${area}.hidePassword` });
      }
    });
  }
  assert.ok(fields >= 13, `Reichweite: nur ${fields} Passwortfelder`);
});

test('jedes Fehlerfeld ist ein alert, das den Fokus nehmen kann und leer verborgen bleibt', async () => {
  const quiet = STATES.filter(([name]) => !/tot|voruebergehend/.test(name));
  let alerts = 0;
  for (const [name, draw, options] of quiet) {
    await on(draw, options, ({ container }) => {
      if (container.querySelector('form')) assert.ok(container.querySelector('.form-error'), `${name}: ein Formular hat sein Fehlerfeld`);
      for (const el of container.querySelectorAll('.form-error')) {
        alerts += 1;
        assert.equal(el.getAttribute('role'), 'alert', name);
        assert.equal(el.getAttribute('tabindex'), '-1', name);
        assert.equal(el.getAttribute('aria-live'), null, `${name}: alert ist schon assertiv`);
        assert.equal(el.hidden, true, `${name}: ohne Fehler verborgen`);
        assert.equal(el.textContent, '', name);
      }
    });
  }
  assert.ok(alerts >= 9, `Reichweite: nur ${alerts} Fehlerfelder`);
});

test('jedes neue Passwort nennt die Regel sichtbar und verknuepft', async () => {
  // WCAG 3.3.2: die Regel steht VOR dem ersten Versuch da, nicht erst als Fehler.
  for (const [draw, options, id] of /** @type {const} */ ([[setup, {}, '#password'], [join, { search: TOKEN }, '#join-password'], [reset, { search: TOKEN }, '#password']])) {
    await on(draw, options, ({ $, container }) => {
      const field = $(id);
      const rule = container.querySelector(`#${field.getAttribute('aria-describedby')}`);
      assert.ok(rule, `${id} zeigt auf einen Hinweis, den es gibt`);
      assert.equal(rule.textContent, 'common.passwordMinLength');
      assert.ok(visible(rule));
      assert.equal(field.getAttribute('minlength'), '8');
    });
  }
});

test('nur die Pflicht steht als Pflicht, und kein Feld traegt einen Platzhalter', async () => {
  // Critique R24 G6-Zugang-P2-1: Punkte als Platzhalter wirkten ausgefuellt, und
  // nur /pair trug einen Stern. Das einzige Kannfeld sagt es selbst.
  for (const [name, draw, options] of STATES) {
    await on(draw, options, ({ container }) => {
      assert.equal(container.querySelectorAll('[placeholder]').length, 0, `${name}: kein Platzhalter`);
      for (const label of container.querySelectorAll('label')) assert.doesNotMatch(label.textContent, /\*/, `${name}: kein Stern`);
    });
  }
  await on(join, { search: TOKEN }, ({ $ }) => assert.equal($('#join-display-name').hasAttribute('required'), false));
  assert.equal(de.join.displayNameLabel, 'Anzeigename (optional)');
});

// ------------------------------------------------------------- die Bildmarke

test('R18: die Bildmarke ist docs/logo.svg - eine Quelle, feste Farben, auf den Zugangsseiten und in der Seitenleiste', async () => {
  // Sie stand zweimal im Code und kippte mit dem Theme. Gemessen wird das
  // GEZEICHNETE Zeichen beider Stellen gegen docs/logo.svg.
  const logo = parseHtml(read('../docs/logo.svg'));
  const circles = (/** @type {FakeElement} */ root) => root.querySelectorAll('circle').map((c) => ['cx', 'cy', 'r'].map((a) => Number(c.getAttribute(a))));
  const logoCircles = circles(logo);
  assert.equal(logoCircles.length, 3, 'Reichweite: docs/logo.svg traegt drei Kreise');
  const stops = elementOf(logo, '#bg').querySelectorAll('stop').map((s) => String(s.getAttribute('stop-color')).toUpperCase());

  // Die Shell haengt sich beim Laden ans Dokument, also erst auf der Buehne.
  const sidebar = async (/** @type {HTMLElement} */ container) => {
    const { registerRouterPorts } = await import('../public/shell/router/ports.ts');
    const { renderAppShell } = await import('../public/shell/router/app-shell.ts');
    registerRouterPorts(/** @type {any} */ ({ navItems: () => [], buildMoreSheetBody: () => [], initSearch: () => null }));
    renderAppShell(container);
  };

  /** @type {string[]} */
  const ids = [];
  for (const [name, draw, holder] of /** @type {[string, Parameters<typeof open>[0], string][]} */ ([['/join', join, '.auth-hero__mark'], ['/login', login, '.auth-hero__mark'], ['Seitenleiste', sidebar, '.nav-sidebar__logomark']])) {
    await on(draw, { search: draw === join ? TOKEN : '' }, ({ $, doc }) => {
      const mark = doc.querySelector(`${holder} > svg`);
      assert.ok(mark, `${name}: das Zeichen steht im Traeger`);
      assert.deepEqual(circles(mark), logoCircles, `${name}: die Kreise sind die von docs/logo.svg`);
      assert.equal(mark.getAttribute('viewBox'), '0 0 160 160');
      const gradient = elementOf(mark, 'linearGradient');
      assert.deepEqual(['x1', 'y1', 'x2', 'y2'].map((a) => gradient.getAttribute(a)), ['0', '0', '160', '160'], `${name}: von oben links nach unten rechts`);
      const tile = elementOf(mark, 'rect');
      assert.deepEqual(['width', 'height', 'rx', 'fill'].map((a) => tile.getAttribute(a)), ['160', '160', '36', `url(#${gradient.id})`], `${name}: die Kachel traegt den Verlauf`);
      ids.push(gradient.id);

      // Farben: nicht im Markup, sondern ueber Klassen aus Tokens, die das Theme nicht kennt.
      const svgParts = [mark, ...mark.descendants()];
      for (const el of svgParts) assert.equal(el.getAttribute('style') ?? el.getAttribute('stop-color'), null, `${name}: das Markup traegt keine Farbe`);
      assert.deepEqual(svgParts.map((el) => el.getAttribute('fill')).filter((v) => v && v !== 'none' && !v.startsWith('url(')), [], `${name}: das Markup traegt keine Fuellfarbe`);
      const color = (/** @type {FakeElement} */ el, /** @type {string} */ prop) => layoutCss.value(el, prop, { env: DESKTOP })?.toUpperCase();
      assert.deepEqual(gradient.querySelectorAll('stop').map((s) => color(s, 'stop-color')), stops, `${name}: der Verlauf ist der des Logos`);
      const group = elementOf(mark, 'g');
      assert.equal(color(group, 'fill'), '#FFFFFF', name);
      assert.equal(color(group, 'fill-opacity'), '0.82', name);

      if (!holder.startsWith('.auth')) return;
      // Der Traeger faerbt nichts mehr und skaliert das Zeichen nicht in seiner Kachel.
      for (const prop of ['background', 'background-color', 'background-image', 'color']) assert.equal(authCss.value($(holder), prop, { env: DESKTOP }), null, `${name}: ${holder} faerbt die Marke`);
      for (const prop of ['width', 'height', 'inline-size', 'block-size', 'transform']) assert.equal(authCss.value(mark, prop, { env: DESKTOP }), null, `${name}: auth.css skaliert das Zeichen`);
    });
  }
  assert.equal(new Set(ids).size, ids.length, 'zwei Marken im selben Dokument teilen sich keine Verlaufs-ID');

  // Kein Dark-Zwilling: die Farben der Marke stehen genau einmal in den Tokens.
  for (const name of ['--brand-mark-from', '--brand-mark-to', '--brand-mark-ink']) {
    const declared = sheet('tokens.css').rules.flatMap((r) => r.decls).filter((d) => d.prop === name);
    assert.equal(declared.length, 1, `${name} steht genau einmal`);
  }
});

// ----------------------------------------------------------------- /setup

const SETUP_OK = { '#username': 'kim', '#display_name': 'Kim', '#password': 'langgenug', '#confirm_password': 'langgenug' };

test('/setup: jede Pruefung steht an ihrem Feld, und die Eingabe nimmt Meldung und Markierung zurueck', async () => {
  for (const [change, field, message] of /** @type {const} */ ([
    [{ '#username': '' }, '#username', 'setup.errorRequired'],
    [{ '#display_name': '' }, '#display_name', 'setup.errorRequired'],
    [{ '#password': '' }, '#password', 'setup.errorRequired'],
    [{ '#username': 'k!' }, '#username', 'setup.errorUsernameInvalid'],
    [{ '#password': 'kurz', '#confirm_password': 'kurz' }, '#password', 'setup.errorPasswordTooShort'],
    [{ '#confirm_password': 'anders' }, '#confirm_password', 'setup.errorPasswordMismatch'],
  ])) {
    await on(setup, {}, async (page) => {
      page.fill({ ...SETUP_OK, ...change });
      await page.submit();
      assertAtField(page, field, message);
      page.type(field, 'x');
      assertClean(page);
    });
  }
  // Codex-Review zu #2059: mehrere leere Felder sind alle markiert, und die
  // Eingabe in EINES (auch ein unmarkiertes) nimmt alle Markierungen mit.
  await on(setup, {}, async (page) => {
    await page.submit();
    assertAtField(page, '#username', 'setup.errorRequired');
    assert.equal(page.container.querySelectorAll('[aria-invalid="true"]').length, 3);
    page.type('#confirm_password', 'x');
    assertClean(page);
    assert.equal(page.$('#password').getAttribute('aria-describedby'), 'setup-password-rule', 'der Hinweis bleibt, nur die Meldung geht');
    await page.submit();
    assertAtField(page, '#username', 'setup.errorRequired');
  });
});

test('/setup: ein vergebener Name steht am Namensfeld, ein anderer Fehler am Formular', async () => {
  await on(setup, { answer: ({ path }) => (path.endsWith('/auth/setup') ? { status: 409 } : undefined) }, async (page) => {
    page.fill(SETUP_OK);
    await page.submit();
    assertAtField(page, '#username', 'setup.errorUsernameTaken', { sent: 1 });
  });
  await on(setup, { answer: ({ path }) => (path.endsWith('/auth/setup') ? { status: 500 } : undefined) }, async (page) => {
    page.fill(SETUP_OK);
    await page.submit();
    const alert = page.$('#setup-error');
    assert.equal(alert.textContent, 'setup.errorGeneric');
    page.hasFocus(alert);
    assert.equal(page.container.querySelectorAll('[aria-invalid="true"]').length, 0, 'kein Feld ist schuld');
  });
  assert.doesNotMatch(JSON.stringify(de.setup), /Account/, 'die Einrichtung sagt "Konto"');
});

// ----------------------------------------------------------------- /login

test('/login: falsche Zugangsdaten stehen am Passwort und nennen den Weg, den es gibt', async () => {
  // Critique R24 G6-Zugang-P3-1: ohne SMTP fehlt "Passwort vergessen?" zu
  // Recht; dann nennt die Meldung die Administration.
  const refused = (/** @type {Answer} */ more) => (/** @type {Asked} */ r) => (r.path.endsWith('/auth/login') ? { status: 401, body: { error: 'x', code: 401 } } : more(r));
  const attempt = async (/** @type {Page} */ page) => {
    page.fill({ '#username': 'kim', '#password': 'falsch' });
    await page.submit();
  };
  await on(login, { answer: refused(() => undefined) }, async (page) => {
    await attempt(page);
    assertAtField(page, '#password', 'login.invalidCredentials', { sent: 1, error: '#form-error' });
    assert.ok(visible(page.$('#auth-form a[href="/forgot-password"]')), 'der Weg zum Zuruecksetzen steht da');
  });
  await on(login, { answer: refused(noReset) }, async (page) => {
    await attempt(page);
    assertAtField(page, '#password', 'login.invalidCredentialsAskAdmin', { sent: 1, error: '#form-error' });
    assert.ok(!visible(page.$('#auth-form a[href="/forgot-password"]')));
  });
  // Der Gast-Knopf des SSO-Blocks traegt dieselbe Klasse wie der Link und ist
  // sichtbar - er bietet trotzdem kein Zuruecksetzen an.
  await on(login, { answer: refused((r) => ssoOnly(r) ?? noReset(r)) }, async (page) => {
    page.fill({ '#username': 'kim', '#password': 'falsch' });
    page.$('#auth-form').requestSubmit();
    await settle();
    assert.equal(page.$('#form-error').textContent, 'login.invalidCredentialsAskAdmin');
  });
  assert.match(de.login.invalidCredentialsAskAdmin, /^Ungültige Anmeldedaten\. .*Administration/);
});

test('/login: das Namensfeld ist ein Benutzername, keine E-Mail - die Tastatur schreibt ihn nicht um', async () => {
  await on(login, {}, (page) => {
    const field = page.$('#username');
    assert.deepEqual(['type', 'autocomplete', 'autocapitalize', 'autocorrect'].map((name) => field.getAttribute(name)), ['text', 'username', 'none', 'off']);
    assert.notEqual(field.getAttribute('inputmode'), 'email');
  });
});

test('/login: ein leeres Feld bekommt die Meldung und den Fokus', async () => {
  for (const [values, field] of /** @type {const} */ ([[{}, '#username'], [{ '#username': 'kim' }, '#password']])) {
    await on(login, {}, async (page) => {
      page.fill(values);
      await page.submit();
      assertAtField(page, field, 'login.fillAllFields', { error: '#form-error' });
    });
  }
});

/** Die Antwort auf die Frage nach den Anmeldewegen. @param {object} body */
const ways = (body) => (/** @type {Asked} */ { path }) => (path.endsWith('/auth/oidc/config') ? { body } : undefined);
const asksWays = (/** @type {Page} */ page) => page.asked.filter((r) => r.path.endsWith('/auth/oidc/config')).length;

test('/login nur SSO: der Gast holt das Formular hervor und meldet sich damit an (#847)', async () => {
  // Der Server laesst Gaeste der geteilten Ausgaben ausdruecklich weiter herein: das Formular ist
  // versteckt, nicht weggelassen.
  await on(login, { answer: (r) => (r.path.endsWith('/auth/login') ? { body: { user: { id: 7 } } } : ssoOnly(r)) }, async (page) => {
    assert.ok(visible(page.$('#sso-only-block a[href="/api/v1/auth/oidc/start"]')), 'SSO ist der Hauptweg');
    assert.ok(!visible(page.$('#auth-form')), 'das Formular tritt zurueck');
    page.$('#show-password-form').click();
    assert.ok(visible(page.$('#auth-form')));
    assert.ok(!page.container.querySelector('#show-password-form'), 'der Knopf hat seine Arbeit getan');
    page.hasFocus(page.$('#username'));
    page.fill({ '#username': 'gast', '#password': 'geheim' });
    page.$('#auth-form').requestSubmit();
    await settle();
    assert.deepEqual(page.writes().map((r) => r.body), [{ username: 'gast', password: 'geheim' }]);
    assert.deepEqual(page.navigated, ['/']);
  });
});

test('/login nur SSO: den Gast-Weg zeigt die Seite nur, wenn der Server ihn meldet (#962)', async () => {
  for (const guest of [false, undefined]) {
    await on(login, { answer: ways({ enabled: true, password_login_enabled: false, guest_password_login_enabled: guest }) }, async (page) => {
      assert.ok(visible(page.$('#sso-only-block')), 'die Seite steht in der SSO-Fassung');
      assert.ok(!page.container.querySelector('#show-password-form'), `guest_password_login_enabled: ${guest}`);
    });
  }
});

test('/login fragt die Anmeldewege einmal, vor dem Zeichnen, und endet nie ohne Weg hinein', async () => {
  for (const [name, answer, sso] of /** @type {[string, Answer, boolean][]} */ ([
    ['beide Wege', bothWays, true],
    // Ohne SSO gilt die Sperre nicht: sonst stuende die Seite ganz ohne Weg da.
    ['Sperre ohne SSO', ways({ enabled: false, password_login_enabled: false }), false],
    ['keine Antwort', ({ path }) => { if (path.endsWith('/auth/oidc/config')) throw new Error('offline'); return undefined; }, false],
  ])) {
    /** @type {any} */
    let root;
    /** @type {string[]} */
    const beforePaint = [];
    await on((container) => { root = container; return login(container); }, {
      answer: (r) => { if (!root.querySelector('#auth-form')) beforePaint.push(r.path); return answer(r); },
    }, async (page) => {
      assert.ok(visible(page.$('#auth-form')), `${name}: das Formular steht da`);
      assert.ok(!page.container.querySelector('#sso-only-block'), name);
      assert.equal(page.container.querySelectorAll('a[href="/api/v1/auth/oidc/start"]').length, sso ? 1 : 0, name);
      assert.equal(asksWays(page), 1, `${name}: eine Frage`);
      assert.equal(beforePaint.length, 1, `${name}: nur sie haelt das Zeichnen auf (${beforePaint.join(', ')})`);
    });
  }
});

test('/login nach einer SSO-Absage: jeder Grund hat seinen eigenen Satz, in jeder Sprache', async () => {
  // Bis #654 lief jeder `oidc_`-Fehler in die Sammelmeldung. Wer sie liest, sucht den Fehler
  // bei seinem Passwort - hier fehlt das Konto, oder die Adresse benennt keines eindeutig
  // (GHSA-6pmj-w42g-g6qv), und ein neuer Versuch endet genauso.
  for (const [reason, key] of [
    ['oidc_signup_disabled', 'ssoNoAccount'],
    ['oidc_sign_in_blocked', 'accountCannotSignIn'],
    ['oidc_email_ambiguous', 'ssoEmailAmbiguous'],
    ['oidc_link_required', 'ssoLinkRequired'],
    ['oidc_failed', 'ssoError'],
  ]) {
    await on(login, { search: `?error=${reason}`, answer: bothWays }, ({ $ }) => {
      const alert = $('[role="alert"]');
      assert.ok(visible(alert), `${reason}: die Meldung steht da`);
      assert.equal(alert.textContent.trim(), `login.${key}`, reason);
    });
    for (const { file, dict } of locales) assert.ok(String(dict.login?.[key] ?? '').length > 0, `${file}: login.${key} fehlt`);
  }
  await on(login, { search: '?error=irgendwas' }, ({ $ }) => assert.ok(!visible($('[role="alert"]')), 'ein fremder Wert meldet nichts'));
});

test('/login: nur die Absage "Passwort-Anmeldung abgeschaltet" zeichnet neu, jede andere 403 sagt ihren Grund', async () => {
  const refusal = (/** @type {string | undefined} */ reason) => {
    let asked = 0;
    // Die erste Frage nach den Wegen bleibt ohne Antwort: so kommt das Formular ueberhaupt auf den Schirm.
    return (/** @type {Asked} */ r) => {
      if (r.path.endsWith('/auth/login')) return { status: 403, body: { error: 'x', code: 403, reason } };
      if (r.path.endsWith('/auth/oidc/config')) { asked += 1; if (asked === 1) throw new Error('timeout'); }
      return ssoOnly(r);
    };
  };
  for (const reason of ['password_login_disabled', 'account_cannot_sign_in', undefined]) {
    await on(login, { answer: refusal(reason) }, async (page) => {
      page.fill({ '#username': 'kim', '#password': 'geheim' });
      await page.submit();
      if (reason === 'password_login_disabled') {
        assert.equal(asksWays(page), 2, 'die Wege sind neu gefragt');
        assert.ok(visible(page.$('#sso-only-block')) && !visible(page.$('#auth-form')), 'und die Seite zeigt den Weg, den es gibt');
        return;
      }
      assert.equal(asksWays(page), 1, `${reason}: kein Neuzeichnen, es verschluckte den Grund`);
      assert.equal(page.$('#form-error').textContent, 'login.accountCannotSignIn', String(reason));
      assert.ok(visible(page.$('#form-error')));
    });
  }
});

// ------------------------------- /login mit einer Verbindungsanfrage (#4166)

const SSO_START = '/api/v1/auth/oidc/start';
const ssoLinks = (/** @type {Page} */ page) => page.container.querySelectorAll('a').map((a) => a.getAttribute('href')).filter((href) => href?.startsWith(SSO_START));
const addressOf = (/** @type {Page} */ page) => { const { pathname, search } = /** @type {any} */ (page.window).location; return `${pathname}${search}`; };
/** Jede Anmeldung gelingt; `/auth/login` fragt mit `totp` zuerst nach dem zweiten Faktor. */
const signsIn = ({ totp = false } = {}) => (/** @type {Asked} */ { path }) => {
  if (path.endsWith('/auth/login')) return { body: totp ? { twoFactorRequired: true, recoveryAvailable: true } : { user: { id: 7 } } };
  if (path.endsWith('/auth/2fa/verify')) return { body: { user: { id: 7 } } };
  if (path.endsWith('/auth/passkeys/config')) return { body: { data: { enabled: true, login_enabled: true } } };
  if (path.endsWith('/auth/passkeys/login/options')) return { body: { data: { challenge: 'AP_6AQID' } } };
  if (path.endsWith('/auth/passkeys/login/verify')) return { body: totp ? { twoFactorRequired: true } : { user: { id: 7 } } };
  return undefined;
};
const onLoginPage = (/** @type {ReturnType<typeof stage>} */ s) => { s.window.location.pathname = '/login'; };
/** Ein Browser mit Passkeys: der Schluessel antwortet sofort. */
const withPasskeys = (/** @type {ReturnType<typeof stage>} */ s) => {
  onLoginPage(s);
  const bytes = new Uint8Array([0, 255, 250, 1, 2, 3]).buffer;
  /** @type {any} */ (s.window).isSecureContext = true;
  const credential = { id: 'AP_6AQID', rawId: bytes, type: 'public-key', getClientExtensionResults: () => ({}),
    response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, userHandle: bytes } };
  Object.assign(globalThis.navigator, { credentials: { get: async () => credential } });
  /** @type {any} */ (globalThis).PublicKeyCredential = class {};
};
const noPasskeys = () => { delete (/** @type {any} */ (globalThis)).PublicKeyCredential; };
const code = async (/** @type {Page} */ page) => { page.fill({ '#two-factor-code': '123456' }); await page.submit(); };

/** Mit Id zur Anfrage, ohne und mit einer verfaelschten wie immer zur Startseite. @type {[string, string, string, string][]} */
const RETURNS = [
  ['mit Id', `?connect=${CONNECT_ID}`, `/connect?request=${CONNECT_ID}`, `/login?connect=${CONNECT_ID}`],
  ['ohne Id', '', '/', '/login'],
  ['zweimal dieselbe Id', `?connect=${CONNECT_ID}&connect=${CONNECT_ID}`, '/', '/login'],
  ...BAD_CONNECT_IDS.map(([why, bad]) => /** @type {[string, string, string, string]} */ ([why, `?connect=${encodeURIComponent(bad)}`, '/', '/login'])),
];

test('/login: Passwort und zweiter Faktor enden bei der Verbindungsanfrage, ohne gueltige Id auf der Startseite', async () => {
  for (const [why, search, target, signInPage] of RETURNS) {
    await on(login, { search, answer: signsIn(), prepare: onLoginPage }, async (page) => {
      page.fill({ '#username': 'kim', '#password': 'geheim-geheim' });
      await page.submit();
      assert.deepEqual(page.navigated, [target], `Passwort: ${why}`);
    });
    await on(login, { search, answer: signsIn({ totp: true }), prepare: onLoginPage }, async (page) => {
      page.fill({ '#username': 'kim', '#password': 'geheim-geheim' });
      await page.submit();
      assert.deepEqual(page.navigated, [], 'der Code fehlt noch');
      assert.equal(page.$('#two-factor-form a').getAttribute('href'), signInPage, `Abbruch: ${why}`);
      await code(page);
      assert.deepEqual(page.navigated, [target], `zweiter Faktor: ${why}`);
    });
  }
});

test('/login: ein Passkey endet bei der Verbindungsanfrage, auch mit zweitem Faktor', async () => {
  for (const [why, search, target] of RETURNS.slice(0, 4)) {
    for (const totp of [false, true]) {
      try {
        await on(login, { search, answer: signsIn({ totp }), prepare: withPasskeys }, async (page) => {
          page.$('#passkey-login').click();
          await settle();
          if (totp) await code(page);
          assert.deepEqual(page.navigated, [target], `${why}, zweiter Faktor: ${totp}`);
        });
      } finally { noPasskeys(); }
    }
  }
});

test('/login: der SSO-Knopf nimmt die Id mit, in beiden Fassungen der Seite', async () => {
  for (const [why, search] of RETURNS) {
    const href = why === 'mit Id' ? `${SSO_START}?connect=${CONNECT_ID}` : SSO_START;
    for (const answer of [ssoOnly, bothWays]) {
      await on(login, { search, answer }, (page) => assert.deepEqual(ssoLinks(page), [href], why));
    }
  }
});

test('/login nach dem SSO-Rueckweg: der Code-Schritt behaelt die Id in der Adresse, die Marke geht', async () => {
  for (const [why, search, target, signInPage] of RETURNS) {
    await on(login, { search: `?two_factor=1${search.replace('?', '&')}`, answer: signsIn(), prepare: onLoginPage }, async (page) => {
      assert.equal(addressOf(page), signInPage, `Neuladen zeigt die Anmeldung mit derselben Id: ${why}`);
      assert.equal(page.$('#two-factor-form a').getAttribute('href'), signInPage, why);
      await code(page);
      assert.deepEqual(page.navigated, [target], why);
    });
  }
  await on(login, { search: `?error=oidc_failed&connect=${CONNECT_ID}`, answer: bothWays, prepare: onLoginPage }, (page) => {
    assert.equal(page.$('#form-error').textContent, 'login.ssoError');
    assert.deepEqual(ssoLinks(page), [`${SSO_START}?connect=${CONNECT_ID}`], 'der zweite Versuch nimmt sie wieder mit');
  });
});

test('/login: das Neuzeichnen nach "Passwort-Anmeldung abgeschaltet" verliert die Id nicht', async () => {
  let known = false;
  await on(login, {
    search: `?connect=${CONNECT_ID}`, prepare: onLoginPage,
    answer: (r) => {
      if (r.path.endsWith('/auth/login')) { known = true; return { status: 403, body: { error: 'x', code: 403, reason: 'password_login_disabled' } }; }
      return known ? ssoOnly(r) : undefined;
    },
  }, async (page) => {
    page.fill({ '#username': 'kim', '#password': 'geheim-geheim' });
    await page.submit();
    page.$('#sso-only-block');
    assert.deepEqual(ssoLinks(page), [`${SSO_START}?connect=${CONNECT_ID}`]);
  });
});

// ------------------------------------------------------------------ /join

const JOIN_OK = { '#join-username': 'kim', '#join-display-name': 'Kim', '#join-password': 'langgenug', '#join-confirm': 'langgenug' };

test('/join: jede Pruefung steht an ihrem Feld, und die Eingabe nimmt sie zurueck', async () => {
  for (const [change, field, message] of /** @type {const} */ ([
    [{ '#join-username': '' }, '#join-username', 'join.usernameRequired'],
    [{ '#join-username': 'k!' }, '#join-username', 'join.usernameInvalid'],
    [{ '#join-display-name': 'x'.repeat(129) }, '#join-display-name', 'join.displayNameTooLong'],
    [{ '#join-password': 'kurz', '#join-confirm': 'kurz' }, '#join-password', 'join.tooShort'],
    [{ '#join-confirm': 'anders' }, '#join-confirm', 'join.mismatch'],
  ])) {
    await on(join, { search: TOKEN }, async (page) => {
      page.fill({ ...JOIN_OK, ...change });
      await page.submit();
      assertAtField(page, field, message);
      page.type(field, 'x');
      assertClean(page);
    });
  }
  await on(join, { search: TOKEN, answer: ({ path }) => (path.endsWith('/accept') ? { status: 409 } : undefined) }, async (page) => {
    page.fill(JOIN_OK);
    await page.submit();
    assertAtField(page, '#join-username', 'join.usernameTaken', { sent: 1 });
  });
});

test('/join ohne gueltige Einladung: der Titel nennt sie, EIN Satz, "Zur Anmeldung" als einziger Weg (R21, R22 D19)', async () => {
  for (const [why, options] of /** @type {const} */ ([['ohne Token', {}], ['ungueltig', { search: TOKEN, answer: invite({ valid: false }) }]])) {
    await on(join, options, ({ $, container, hasFocus, navigated }) => {
      assert.equal($('h1').textContent, 'join.invalidTitle', why);
      assert.equal($('#join-error').textContent, 'join.invalidToken', `${why}: EIN Satz fuer beide Lagen`);
      assert.ok(visible($('#join-error')));
      assert.ok(!visible($('#join-form')) && !visible($('#join-intro')), `${why}: kein Formular, keine Begruessung`);
      const ways = container.querySelectorAll('a[href="/login"]').filter(visible);
      assert.equal(ways.length, 1, `${why}: ein Weg zur Anmeldung, kein zweiter daneben`);
      assert.ok(ways[0].classList.contains('btn--primary'), `${why}: als Primaerknopf`);
      assert.equal(ways[0].textContent, 'join.toLogin');
      hasFocus(ways[0]);
      ways[0].click();
      assert.deepEqual(navigated, ['/login'], `${why}: der Weg bleibt in der App`);
    });
  }
  assert.match(de.join.invalidToken, /bitte um einen neuen/, 'join.invalidToken nennt den naechsten Schritt');
  for (const { file, dict: { join: j } } of locales) {
    assert.doesNotMatch(j.invalidToken, /token/i, `${file}: kein "Token" in der Meldung`);
    assert.ok(j.invalidTitle && j.toLogin, `${file}: Titel und Knopf der toten Einladung`);
    assert.equal(j.missingToken, undefined, `${file}: join.missingToken ist weg`);
  }
});

test('/join voruebergehend nicht pruefbar ist nicht tot: Titel und Rueckweg bleiben, der Weg ist betont', async () => {
  for (const status of [429, 500]) {
    await on(join, { search: TOKEN, answer: ({ path }) => (path.includes('preview') ? { status } : undefined) }, ({ $, container, hasFocus }) => {
      assert.equal($('h1').textContent, 'join.title');
      assert.equal($('#join-error').textContent, 'join.previewFailed');
      hasFocus($('#join-error'));
      const ways = container.querySelectorAll('a[href="/login"]').filter(visible);
      assert.deepEqual(ways.map((a) => a.textContent), ['forgotPassword.backToLogin']);
      assert.equal(authCss.value(ways[0], 'font-weight', { env: DESKTOP }), token('--font-weight-semibold'), 'betont');
    });
  }
});

test('/join: die Einladung nennt die Person und den Namen dieses Haushalts', async () => {
  await on(join, { search: TOKEN, answer: invite({ valid: true, invited_by: 'Robin' }), local: [['yuvomi-app-name', 'Zuhause']] }, ({ $ }) => {
    assert.equal($('#join-intro').textContent, 'join.introNamed{"name":"Robin","app":"Zuhause"}');
  });
  await on(join, { search: TOKEN }, ({ $ }) => assert.equal($('#join-intro').textContent, 'join.intro', 'ohne Namen keine leere Stelle'));
  assert.equal(de.join.introNamed, '{{name}} hat dich zu {{app}} eingeladen. Lege hier deine Zugangsdaten fest.');
});

// ------------------------------------------------------- /forgot-password

test('/forgot-password sagt bei leerem Feld, was fehlt, und nimmt es beim Tippen zurueck', async () => {
  // Das leere Feld scheiterte stumm: nur der Fokus sprang.
  await on(forgot, {}, async (page) => {
    await page.submit();
    assertAtField(page, '#identifier', 'forgotPassword.identifierRequired');
    page.type('#identifier', 'kim');
    assertClean(page);
    await page.submit();
    assert.deepEqual(page.writes().map((r) => r.body), [{ identifier: 'kim' }]);
    assert.ok(visible(page.$('#forgot-success')));
  });
});

// -------------------------------------------------------- /reset-password

test('/reset-password: die Pruefungen stehen am Feld, und die Laenge zaehlt NFC wie der Server', async () => {
  const fields = (/** @type {string} */ a, b = a) => ({ '#password': a, '#confirm': b });
  // Diese Seite setzt keinen Fokus (anders als /setup und /join); geprueft wird, was sie zusagt.
  const flagged = (/** @type {Page} */ page, /** @type {string} */ field, /** @type {string} */ message) => {
    page.$(field).focus();
    assertAtField(page, field, message);
  };
  await on(reset, { search: TOKEN }, async (page) => {
    page.fill(fields('kurz'));
    await page.submit();
    flagged(page, '#password', 'resetPassword.tooShort');
    page.type('#password', 'langgenug');
    assertClean(page);
    await page.submit();
    flagged(page, '#confirm', 'resetPassword.mismatch');
    page.type('#confirm', 'langgenug');
    assertClean(page);
  });
  // Sieben Zeichen, zerlegt geschrieben acht: der Server zaehlt sieben und
  // antwortet 400, was hier als toter Link gilt - ein gueltiger Link waere weg.
  const decomposed = 'abcdefe\u0301';
  assert.deepEqual([decomposed.length, decomposed.normalize('NFC').length], [8, 7], 'Voraussetzung');
  await on(reset, { search: TOKEN }, async (page) => {
    page.fill(fields(decomposed));
    await page.submit();
    flagged(page, '#password', 'resetPassword.tooShort');
  });
});

test('/reset-password mit totem Link: Titel, Satz mit naechstem Schritt und "Neuen Link anfordern" (Critique R21)', async () => {
  const assertDead = (/** @type {Page} */ { $, hasFocus, navigated }, /** @type {string} */ sentence) => {
    assert.equal($('h1').textContent, 'resetPassword.invalidTitle');
    assert.equal($('#reset-error').textContent, sentence);
    assert.ok(!visible($('#reset-form')), 'ein toter Link nimmt das Formular weg');
    const again = $('a[href="/forgot-password"]');
    assert.ok(visible(again) && again.classList.contains('btn--primary'), 'der Weg zu einem neuen Link steht als Primaerknopf da');
    assert.equal(again.textContent, 'resetPassword.requestNew');
    hasFocus(again);
    again.click();
    assert.deepEqual(navigated, ['/forgot-password']);
  };
  await on(reset, {}, (page) => assertDead(page, 'resetPassword.missingToken'));
  // Zwischen Vorpruefung und Absenden abgelaufen: der Server antwortet 400.
  await on(reset, { search: TOKEN, answer: ({ path }) => (path.endsWith('/auth/reset-password') ? { status: 400 } : undefined) }, async (page) => {
    page.fill({ '#password': 'langgenug', '#confirm': 'langgenug' });
    await page.submit();
    assertDead(page, 'resetPassword.invalidToken');
  });
  await on(reset, { search: TOKEN }, ({ $ }) => assert.ok(!visible($('a[href="/forgot-password"]')), 'ein gueltiger Link zeigt ihn nicht'));

  for (const key of ['missingToken', 'invalidToken']) assert.match(de.resetPassword[key], /fordere einen neuen an/, `resetPassword.${key} nennt den naechsten Schritt`);
  for (const { file, dict: { resetPassword: r } } of locales) {
    for (const key of ['missingToken', 'invalidToken', 'requestNew']) {
      assert.ok(r[key], `${file}: resetPassword.${key} fehlt`);
      assert.doesNotMatch(r[key], /token/i, `${file}: kein "Token" in resetPassword.${key}`);
    }
  }
});

// ------------------------------------------------------------------ /pair

test('/pair prueft die Laenge vorab und nimmt jeden Code, den der Server ausgibt', async () => {
  const code = generatePairingCode();
  const spelled = `${code.slice(0, 5)}-${code.slice(5)}`.toLowerCase();
  assert.equal(normalizePairingCode(spelled), code, 'Voraussetzung: der Server nimmt die getippte Schreibweise');
  for (const [value, message] of [['', 'pairDisplay.codeRequired'], [code.slice(1), 'pairDisplay.codeLength'], [`${code}A`, 'pairDisplay.codeLength'], [`${code.slice(1)}-`, 'pairDisplay.codeLength']]) {
    await on(pair, {}, async (page) => {
      page.fill({ '#pair-code': value });
      await page.submit();
      assertAtField(page, '#pair-code', message);
    });
  }
  for (const value of [code, spelled]) {
    await on(pair, { answer: ({ path }) => (path.endsWith('/displays/pair') ? { status: 400 } : undefined) }, async (page) => {
      page.fill({ '#pair-code': value });
      await page.submit();
      assert.deepEqual(page.writes().map((r) => r.body), [{ code: value, label: null }], 'der Code geht an den Server');
    });
  }
});

test('zweimal abgeschickt ohne Eingabe: das Feld nennt seine Meldung weiter genau einmal', async () => {
  await on(pair, {}, async (page) => {
    for (let i = 0; i < 2; i += 1) {
      await page.submit();
      assertAtField(page, '#pair-code', 'pairDisplay.codeRequired');
    }
  });
});

test('/pair: ein falscher Code steht uebersetzt am Feld, ein anderer Fehler nicht, und es gibt einen Weg zurueck (R22 D19)', async () => {
  const reply = (/** @type {number} */ status) => (/** @type {Asked} */ { path }) => (path.endsWith('/displays/pair') ? { status, body: { error: 'Invalid pairing code.', code: status } } : undefined);
  await on(pair, { answer: reply(400) }, async (page) => {
    page.fill({ '#pair-code': generatePairingCode() });
    await page.submit();
    assertAtField(page, '#pair-code', 'pairDisplay.failed', { sent: 1 });
    assert.ok(page.$('#pair-code').closest('.form-group')?.querySelector('#pair-error'), 'die Meldung steht in der Gruppe des Codefelds');
  });
  await on(pair, { answer: reply(500) }, async (page) => {
    page.fill({ '#pair-code': generatePairingCode() });
    await page.submit();
    assert.equal(page.$('#pair-code').getAttribute('aria-invalid'), null, 'der Code ist nicht schuld');
    assert.ok(page.$('#pair-error').textContent);
    assert.doesNotMatch(page.$('#pair-error').textContent, /Invalid pairing code/, 'nie der englische Text des Servers');
    page.hasFocus(page.$('#pair-error'));
  });
  await on(pair, {}, ({ $, navigated }) => {
    const back = $('a[href="/login"]');
    assert.ok(visible(back));
    back.click();
    assert.deepEqual(navigated, ['/login'], 'der Link navigiert in der App');
  });
});

test('/pair: neu geladen wird erst, wenn der Offline-Cache wirklich leer ist', async () => {
  // Das Loeschen laeuft im Worker: wer nur abschickt und neu laedt, zeigt dem Tablett die Antworten der Person davor.
  const g = /** @type {any} */ (globalThis);
  let cleared = () => {};
  g.__clearApiCache = () => new Promise((resolve) => { cleared = () => resolve(undefined); });
  try {
    await on(pair, { answer: ({ path }) => (path.endsWith('/displays/pair') ? { body: {} } : undefined) }, async (page) => {
      const { location } = /** @type {any} */ (page.doc).defaultView ?? g.window;
      const before = location.href;
      page.fill({ '#pair-code': generatePairingCode() });
      await page.submit();
      assert.equal(page.writes().length, 1, 'Reichweite: gekoppelt');
      assert.equal(location.href, before, 'neu geladen, bevor der Worker quittiert hat');
      cleared();
      await settle();
      assert.equal(location.href, '/');
    });
  } finally { delete g.__clearApiCache; }
});

// ----------------------------------------------------------- offline.html

test('R24: offline.html steht auf der Buehne der Zugangsseiten und heisst wie der Zustand der App', async () => {
  // Critique R24 G6-Rand-P3-1: die Seite hatte eine eigene Karte neben dem
  // Zustand der App. Verglichen wird, was an ihrer Tafel gilt, mit dem, was an
  // der Tafel von /join gilt - die Seite spiegelt die Tokens als Literale.
  const markup = read('../public/offline.html');
  const page = parseHtml(markup);
  const own = stylesheet('offline.html <style>', elementOf(page, 'style').textContent);
  const stageEl = elementOf(page, 'main.stage');
  const same = (/** @type {string | null} */ v) => String(v).replace(/calc\(([\d.]+) \* 1\)/g, '$1').replace(/\b0(?=\.\d)/g, '').replace(/(\.\d*?)0+(?=[\s,)]|$)/g, '$1').replace(/\s+/g, '').toLowerCase();
  await on(join, { search: TOKEN }, ({ $ }) => {
    for (const prop of ['border-radius', 'box-shadow']) {
      const mine = own.value(stageEl, prop, { env: DESKTOP });
      assert.ok(mine, `Reichweite: .stage setzt ${prop}`);
      assert.equal(same(mine), same(authCss.value($('.auth-page'), prop, { env: DESKTOP })), `${prop} wie die Tafel der Zugangsseiten`);
    }
  });
  const field = own.value(elementOf(page, 'body'), 'background-image', { env: DESKTOP }) ?? '';
  const lights = (/** @type {string} */ v) => [...v.matchAll(/radial-gradient\(circle ([\d.]+rem) at (calc\([^)]*\)) (calc\([^)]*\))/g)].map((m) => m.slice(1));
  assert.equal(lights(field).length, 3, 'das Marken-Lichtfeld liegt auf dem Grund');
  assert.deepEqual(lights(field), lights(token('--brand-field')), 'dieselben drei Kreise wie --brand-field');

  const { BRAND_MARK_CIRCLES } = await import('../public/utils/brand-mark.ts');
  assert.deepEqual(elementOf(page, 'svg.mark').querySelectorAll('circle').map((c) => ['cx', 'cy', 'r'].map((a) => Number(c.getAttribute(a)))), BRAND_MARK_CIRCLES.map((c) => [...c]), 'die Bildmarke der App');

  // Jeden Text haelt test:browser-floor-page an seinem Schluessel; hier zaehlt,
  // dass es der Titel des App-Zustands ist und kein zweites Wort danebensteht.
  const copy = elementOf(page, '.copy[lang="de"]');
  assert.equal(elementOf(copy, 'h1').textContent, de.common.sessionUnreachableTitle, 'derselbe Titel wie page-unreachable');
  assert.equal(copy.getAttribute('data-title'), `${de.common.sessionUnreachableTitle} - Yuvomi`);
  assert.doesNotMatch(stageEl.textContent, /Keine Verbindung/, 'kein zweites Wort fuer denselben Zustand');
});

// ----------------------------------------------------- Einstellungen: das Auge

test('R24: dasselbe Auge sitzt auch in den Einstellungen im Feld (Sicherung, Dokumentablage)', async () => {
  // Critique R24 G6-Einst-P3-4: beide Blaetter bauten ihr eigenes Auge
  // AUSSERHALB des Felds.
  const { render: backup } = await import('../public/settings/pages/admin-backup.ts');
  const { render: storage } = await import('../public/settings/pages/documents-storage.ts');
  for (const [name, draw, id] of /** @type {const} */ ([['Sicherung', backup, '#webdav-password'], ['Dokumentablage', storage, '#document-storage-password']])) {
    await on((c) => draw(c, /** @type {any} */ ({ user: { role: 'admin' } })), { answer: ({ method }) => (method === 'GET' ? { body: { data: {} } } : undefined) }, ({ $ }) => {
      assertEye(name, $(id), { show: 'login.showPassword', hide: 'login.hidePassword' });
      assert.equal($(id).closest('.form-group')?.querySelectorAll('button').length ?? 1, 1, `${name}: kein zweites Auge neben dem Feld`);
    });
  }
});

test('R24: der Cron-Ausdruck des Sicherungsplans liegt im Aufklapper "Mehr dazu"', async () => {
  // Unter dem Klartext stand "0 2 * * *" fuer jeden sichtbar - ein Beleg fuer
  // wenige. Den Klartext und seine Uhrzeit haelt test:settings-backup-card.
  const { render: backup } = await import('../public/settings/pages/admin-backup.ts');
  const scheduler = { enabled: true, running: true, schedule: '0 2 * * *', keepCount: 7, nextRun: '2026-11-13T02:00:00.000Z', timezone: 'UTC', lastBackup: null, lastSuccess: null, lastError: null };
  await on((c) => backup(c), { answer: ({ path }) => (path.endsWith('/backup/status') ? { body: { data: { scheduler } } } : undefined) }, ({ container }) => {
    const codes = container.querySelectorAll('code').filter((el) => el.textContent.includes('BACKUP_SCHEDULE='));
    assert.equal(codes.length, 1, 'Reichweite: der Ausdruck steht einmal auf dem Blatt');
    const fold = codes[0].closest('details');
    assert.ok(fold, 'der Ausdruck liegt in einem <details>');
    assert.equal(fold.hasAttribute('open'), false, 'und der ist zu');
    assert.equal(elementOf(fold, 'summary').textContent, 'settings.hintMore');
  });
});
