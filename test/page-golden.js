/**
 * Module: page golden master - the markup a page draws, per seed state
 *         (ticket 13, the precondition of every page in Phase 4)
 * Purpose: before a page is cut into a folder, moved to TypeScript and drawn
 *          with lit-html, its markup is recorded per seed state; after the
 *          cut it must come out the same. This module is the tool; each page
 *          names its states in test/test-page-golden.js.
 *
 * HOW A STATE IS DRAWN
 *   - Server: test/golden-server.js - the visibility matrix seed plus the
 *     overview extras, in this process, at FROZEN_NOW. The page reads LIVE
 *     answers of that server, so the page master sits on the same data as
 *     the server master test:overview-golden. Nothing is stubbed except what
 *     a state names (an error answer).
 *   - Page: one fresh page of the component harness per state
 *     (test/component-harness.js, test layout from build:browser-tests, the
 *     app's CSP). A fresh page, because page modules keep state at module
 *     level (caches, id counters) and a second render in the same page draws
 *     from it.
 *   - Clock, chance, zone, locale: `frozenNow` of the harness (Date frozen at
 *     FROZEN_NOW, seeded Math.random and randomUUID, Intl locale), zone
 *     Europe/Berlin, the app language from `locale`.
 *   - Font: every element is drawn in Liberation Sans (the copy under
 *     public/vendor/pdfjs/standard_fonts/, same origin, so the app's CSP lets
 *     it load), see `pinFont`. A page turns some measurements into markup
 *     (the overview's phone stage draws as many rows as fit above the fold),
 *     and the default fonts of macOS and of the Linux runner differ.
 *   - Router context: what the router hands a page and sets before the first
 *     render, done the same way (see `prepareRouterContext` in the page):
 *     the user from `auth.me()`, date and time format, week start and display
 *     zone from `/preferences`, and `{ user, signal }` as the render context.
 *     `window.yuvomi` is a stand-in whose methods do nothing: toasts, counts
 *     and navigation are the shell's, not the page's markup.
 *   - Settled: after `render()` resolved, no request in flight and no DOM
 *     change for SETTLE_QUIET_MS; a page that does not settle within
 *     SETTLE_LIMIT_MS fails instead of being recorded half drawn.
 *
 * WHAT THE MASTER HOLDS (`serializeDocument`, runs in the page)
 * The body of the document after the state settled: the page in the
 * container, and whatever the page put at body level (a dialog, a popover).
 * One node per line, indented by depth, so a diff names the line. Normalised,
 * so that a change of renderer or of source layout keeps the same master:
 *   - comments are dropped (lit's part markers are comments);
 *   - attributes in name order, class tokens sorted, `style` as the browser
 *     serialises its declarations;
 *   - neighbouring text nodes as one text (lit draws `${a} ${b}` as three);
 *   - text with its white space collapsed and trimmed, white-space-only text
 *     dropped (a string template and a lit template indent differently). The
 *     master therefore does not see spacing between inline elements; layout
 *     is the business of the computed-style comparison of Phase 4;
 *   - form fields by what the user sees, not by the attribute that set it:
 *     `value` of a text field, `checked` of a box, `selected` of an option
 *     and the text of a textarea are written as the current property
 *     (`:value`, `:checked`, `:selected`); lit sets them as properties, a
 *     string template as attributes, and both show the same field;
 *   - a custom property in px inside `style` as `measured`: pages write layout
 *     measurements there (text widths), which follow the machine's fonts -
 *     macOS and the Linux runner differ by 1.6 px on the same flag. A fixed
 *     length (`width: 28px`) stays.
 * Event listeners and properties other than these are not in the master.
 *
 * Update after a deliberate change: UPDATE_GOLDEN=1 npm run test:page-golden.
 * Without the switch the suite never writes.
 */

/** No DOM change for this long after the last request counts as settled. */
export const SETTLE_QUIET_MS = 300;
/** A state that is not settled after this long fails. */
export const SETTLE_LIMIT_MS = 15_000;
/**
 * After it settled, the state is read again this much later and must be the
 * same: longer than any deferral a page schedules after its render (the
 * overview's onboarding waits 400 ms).
 */
export const SETTLE_STABLE_MS = 1_000;

/**
 * Turns the body of the page into the master text. Runs in the page, so it
 * sees nothing of this module but its own source.
 * @returns {string}
 */
export function serializeDocument() {
  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
  /** Inputs whose `value` attribute is the default the user can type over. */
  const TYPED = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week', 'color', 'range']);
  /** @param {string} s */
  const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  /** @param {string} s */
  const escAttr = (s) => escText(s).replace(/"/g, '&quot;');
  /** @type {string[]} */
  const lines = [];

  /**
   * @param {Element} el
   * @returns {Array<[string, string]>}
   */
  function attributesOf(el) {
    const tag = el.localName;
    const type = tag === 'input' ? (el.getAttribute('type') ?? '').toLowerCase() : '';
    /** @type {Array<[string, string]>} */
    const out = [];
    for (const attr of el.attributes) {
      const name = attr.name;
      if (tag === 'input' && name === 'value' && TYPED.has(type)) continue;
      if (tag === 'input' && name === 'checked') continue;
      if (tag === 'option' && name === 'selected') continue;
      let value = attr.value;
      if (name === 'class') value = [...new Set(value.split(/\s+/).filter(Boolean))].sort().join(' ');
      if (name === 'style' && el instanceof HTMLElement) {
        // A custom property in px is a measurement the page wrote from the
        // layout (dashboard.js: `--tl-flag-w` from getBoundingClientRect());
        // it follows the fonts of the machine, not the markup.
        value = el.style.cssText.replace(/(--[\w-]+:\s*)-?[\d.]+px/g, '$1measured');
      }
      out.push([name, value]);
    }
    if (tag === 'input' && TYPED.has(type)) out.push([':value', /** @type {HTMLInputElement} */ (el).value]);
    if (tag === 'input' && (type === 'checkbox' || type === 'radio') && /** @type {HTMLInputElement} */ (el).checked) out.push([':checked', '']);
    if (tag === 'option' && /** @type {HTMLOptionElement} */ (el).selected) out.push([':selected', '']);
    if (tag === 'textarea') out.push([':value', /** @type {HTMLTextAreaElement} */ (el).value]);
    return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * Writes a run of children. Text nodes next to each other, also with
   * comments between them, are one text: lit draws `${a} ${b}` as several
   * text nodes between its markers, a string template as one.
   * @param {Iterable<Node>} nodes
   * @param {number} depth
   */
  function walkAll(nodes, depth) {
    let text = '';
    const flush = () => {
      const collapsed = text.replace(/\s+/g, ' ').trim();
      if (collapsed) lines.push(`${'  '.repeat(depth)}${escText(collapsed)}`);
      text = '';
    };
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
      else if (node.nodeType === Node.ELEMENT_NODE) {
        flush();
        walk(/** @type {Element} */ (node), depth);
      }
    }
    flush();
  }

  /**
   * @param {Element} el
   * @param {number} depth
   */
  function walk(el, depth) {
    const pad = '  '.repeat(depth);
    const tag = el.localName;
    if (tag === 'script') return;
    const attrs = attributesOf(el).map(([n, v]) => (v === '' ? ` ${n}` : ` ${n}="${escAttr(v)}"`)).join('');
    lines.push(`${pad}<${tag}${attrs}>`);
    if (VOID.has(tag)) return;
    if (tag !== 'textarea') {
      walkAll(tag === 'template' ? /** @type {HTMLTemplateElement} */ (el).content.childNodes : el.childNodes, depth + 1);
    }
    lines.push(`${pad}</${tag}>`);
  }

  walkAll(document.body.childNodes, 0);
  return `${lines.join('\n')}\n`;
}

/** The pinned font, regular and bold, as the test server serves it. */
export const PIN_FONT = {
  regular: '/vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
  bold: '/vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf',
};

/**
 * Draws every element of the document in the pinned font, loaded before it
 * returns. A constructed stylesheet, because the app's CSP refuses an inline
 * one; it is not part of the DOM and so not of the master. Runs in the page.
 * @param {string} regularUrl
 * @param {string} boldUrl
 */
export async function pinFont(regularUrl, boldUrl) {
  const family = 'yuvomi-golden-pin';
  for (const [url, weight] of [[regularUrl, '400'], [boldUrl, '700']]) {
    document.fonts.add(await new FontFace(family, `url(${url})`, { weight }).load());
  }
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`*, *::before, *::after { font-family: '${family}' !important; }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/**
 * Sets in the page what the router sets before a page's first render and
 * returns the render context. Runs in the page.
 * @param {string} apiPath '/api.js'
 * @param {string} i18nPath '/i18n.js' (setWeekStart)
 * @param {string} zonePath '/shared/timezone.js' (setDisplayTimeZone)
 */
export async function prepareRouterContext(apiPath, i18nPath, zonePath) {
  const { auth, api } = await import(apiPath);
  const me = await auth.me();
  const user = me?.user ?? null;
  /** @type {any} */
  let prefs = null;
  try { prefs = await api.get('/preferences'); } catch { /* the router ignores a failed read as well */ }
  const data = prefs?.data ?? {};
  if (data.date_format) localStorage.setItem('yuvomi-date-format', data.date_format);
  if (data.time_format) localStorage.setItem('yuvomi-time-format', data.time_format);
  if (data.week_start) (await import(i18nPath)).setWeekStart(data.week_start);
  (await import(zonePath)).setDisplayTimeZone(data.timezone ?? null);
  // The shell's API, as a stand-in: the page may call it, nothing is drawn.
  /** @type {any} */
  const w = window;
  w.yuvomi = new Proxy({}, { get: () => () => undefined });
  return { user };
}
