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
 *     /vendor/pdfjs/standard_fonts/, same origin, so the app's CSP lets
 *     it load), see `pinFont`. A page turns some measurements into markup
 *     (the overview's phone stage draws as many rows as fit above the fold),
 *     and the default fonts of macOS and of the Linux runner differ.
 *   - Router context: what the router hands a page and sets around the first
 *     render, done the same way (see `prepareRouterContext` in the page):
 *     the custom elements it registers (ROUTER_COMPONENTS), the user from
 *     `auth.me()`, date and time format, week start and display zone from
 *     `/preferences`, `{ user, signal }` as the render context, and after the
 *     render `html[data-module-readonly]` for a module the user only reads
 *     (`markModuleReadonly`).
 *     The shell slots (public/shell/) get a stand-in whose methods do nothing: counts
 *     and navigation are the shell's, not the page's markup. The polite and assertive
 *     toast regions of the shell (`mountToastSurfaces`, same IDs as
 *     public/shell/router/app-shell.ts) are mounted on `body` so `toastSurface()`
 *     finds them and `showToast()` draws receipts and undo actions (#3354).
 *   - Settled (`waitSettled`): after `render()` resolved, no request in flight, no view
 *     transition and no finite CSS animation or transition running (`runningAnimations`,
 *     #3447) and no DOM change for SETTLE_QUIET_MS, counted from the last request (#3213); a page that does not settle within
 *     SETTLE_LIMIT_MS fails instead of being recorded half drawn (the timeout names the requests
 *     still pending). A request that was answered SETTLE_QUIET_MS ago no longer counts as in
 *     flight: a body nobody reads never finishes (the early reads of public/boot-fetch.js that the
 *     router does not take, on the sign-in page or the unreachable session). This holds for every
 *     page; the second snapshot after SETTLE_STABLE_MS still catches a late change.
 *
 * WHAT THE MASTER HOLDS (`serializeDocument`, runs in the page)
 * The body of the document after the state settled: the page in the
 * container, and whatever the page put at body level (a dialog, a popover,
 * and non-empty toast regions mounted by the harness). Empty body-level toast
 * regions are omitted so states that raise no toast keep their masters unchanged.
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
 *   - every px length inside `style` of a popover, the detail view's popover
 *     or a segment indicator as `measured`: the page places them from the
 *     box of another element (`left`, `top`, `transform-origin`,
 *     `transform`), and without the app's
 *     sheets that box follows the browser's own form controls, which differ
 *     between macOS and the Linux runner.
 *   - a random id as `rid-<n>`, numbered in the order the master meets it
 *     (`randomIdNames`): the detail view names its menu
 *     `detail-view-more-<Math.random() in base 36>`, and a module that draws
 *     one value more at load (lit-html's marker) shifted the seeded stream and
 *     every such id with it (#3289). Random is what the harness drew: a word of
 *     an attribute value (letters and digits, seven or more: the length the
 *     detail view takes, `slice(2, 9)`; a shorter word is far likelier to
 *     begin some drawn value by chance) that begins the
 *     base-36 digits of a value `Math.random()` gave in this page
 *     (`__goldenRandoms`, test/component-harness.js). Every attribute gets the
 *     same name for the same value, so an id and the attributes that point at
 *     it (`popovertarget`, `aria-controls`, `for`, ...) stay paired, and a
 *     reference to another id is still a different master.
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
 * The animations and transitions that still run and will end, in the document,
 * its dialogs and its popovers. Runs in the page, so it uses nothing from this
 * module. Not counted: an endless one (a skeleton pulse, a spinner), a paused
 * one, and one driven by a scroll position (its end is a percentage, no number of
 * milliseconds) - none of them ever ends, and a page with one would never settle.
 * @returns {string[]} what runs, for the message of a state that does not settle
 */
export function runningAnimations() {
  return document.getAnimations()
    .filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))
    .map((a) => {
      const name = /** @type {{ animationName?: string, transitionProperty?: string }} */ (/** @type {unknown} */ (a));
      const target = /** @type {KeyframeEffect | null} */ (a.effect)?.target;
      return `${name.animationName ?? name.transitionProperty ?? 'animation'} on ${target?.tagName.toLowerCase() ?? '?'}${target?.id ? `#${target.id}` : ''}`;
    });
}

/**
 * Waits until the page is settled (see the head of this file). The page counts its
 * changes and view transitions in `__goldenLastChange` and `__goldenTransitions`
 * (test/test-page-golden.js drawState); a running animation counts as a change, so
 * the quiet window starts when the last one ended and catches what its end handler draws.
 * It starts as well when the last request ended: a request that took longer than the window
 * left a page "quiet" at the moment of its answer, before the page drew it (#3213).
 * @param {import('puppeteer').Page} page
 * @param {() => string[]} inFlight the requests still pending, by name
 */
export async function waitSettled(page, inFlight) {
  const started = performance.now();
  let lastBusy = -Infinity;
  for (;;) {
    const { quietFor, transitions, animations } = /** @type {{ quietFor: number, transitions: number, animations: string[] }} */ (await page.evaluate(`(() => {
      const animations = (${runningAnimations.toString()})();
      if (animations.length > 0) window.__goldenLastChange = performance.now();
      return { quietFor: performance.now() - window.__goldenLastChange, transitions: window.__goldenTransitions, animations };
    })()`));
    const pending = inFlight();
    if (pending.length > 0) lastBusy = performance.now();
    const idleFor = performance.now() - lastBusy;
    if (pending.length === 0 && transitions === 0 && animations.length === 0 && Math.min(quietFor, idleFor) >= SETTLE_QUIET_MS) return;
    if (performance.now() - started > SETTLE_LIMIT_MS) {
      const named = (/** @type {string[]} */ list) => (list.length > 0 ? `: ${list.join(', ')}` : '');
      throw new Error(`not settled after ${SETTLE_LIMIT_MS} ms (${pending.length} request(s) in flight${named(pending)}, ${transitions} view transition(s) running, ${animations.length} animation(s) running${named(animations)})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Turns the body of the page into the master text. Runs in the page, so it
 * sees nothing of this module but its own source.
 * @returns {string}
 */
export function serializeDocument() {
  const randomIdNames = (/** @type {number[]} */ drawn) => {
    const digits = drawn.map((v) => v.toString(36).slice(2));
    /** @type {Map<string, string>} */
    const names = new Map();
    return (/** @type {string} */ value) => value.replace(/[a-z0-9]{7,}/g, (word) => {
      if (!digits.some((d) => d.startsWith(word))) return word;
      if (!names.has(word)) names.set(word, `rid-${names.size + 1}`);
      return /** @type {string} */ (names.get(word));
    });
  };
  const unrandom = randomIdNames(/** @type {any} */ (window).__goldenRandoms ?? []);
  // The test server listens on a free port, another one each run; a page that shows its
  // own address (a pairing link, a feed URL, an OAuth redirect URI) would draw it into
  // the master. The address is one fixed name instead.
  const unhost = (/** @type {string} */ value) => value.split(location.host).join('golden.host');
  // The router's error card shows the stack under "technical details" (public/shell/router/error-card.ts):
  // function names and columns of the minified bundle, which move with every build of
  // api.js or the page. A text with a frame of this origin keeps its message, the frames
  // become one mark.
  const ownFrame = new RegExp(`\\sat\\s[^\\n]*?\\(?${location.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^\\s)]*:\\d+:\\d+\\)?`);
  const unstack = (/** @type {string} */ value) => {
    const frame = ownFrame.exec(value);
    return frame ? `${value.slice(0, frame.index)} [stack]` : value;
  };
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
        // An element the page places by measuring another one: a popover at
        // its button, the segment indicator under its tab. Without the app's
        // sheets those follow the browser's own form controls, and the search
        // field before the calendar's filter button is 24 px wider on the
        // Linux runner than on macOS. Where they land under the real sheets
        // is the computed-style master's business.
        // The detail view's popover (components/detail-view/index.ts) is one too, without
        // the attribute: placed above its card, its `top` follows every box above
        // the card and its own height, and the meal plan's Saturday card landed
        // 1 px higher on the Linux runner (first CI run of #3197).
        if (el.hasAttribute('popover') || el.classList.contains('seg-indicator') || el.classList.contains('detail-popover')) {
          value = value.replace(/-?[\d.]+px/g, 'measured');
        }
      }
      out.push([name, value]);
    }
    if (tag === 'input' && TYPED.has(type)) out.push([':value', /** @type {HTMLInputElement} */ (el).value]);
    if (tag === 'input' && (type === 'checkbox' || type === 'radio') && /** @type {HTMLInputElement} */ (el).checked) out.push([':checked', '']);
    if (tag === 'option' && /** @type {HTMLOptionElement} */ (el).selected) out.push([':selected', '']);
    if (tag === 'textarea') out.push([':value', /** @type {HTMLTextAreaElement} */ (el).value]);
    // Named after sorting: the order of the attributes in the element is the
    // renderer's, the numbering must not follow it.
    return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([n, v]) => [n, unhost(unrandom(v))]);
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
      if (collapsed) lines.push(`${'  '.repeat(depth)}${escText(unhost(unstack(collapsed)))}`);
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
    // Empty harness toast regions (mountToastSurfaces) stay out of masters unless
    // a toast or live announcement was rendered; shell masters keep theirs inside
    // `.shell-bottom-stack`.
    if (el.parentElement === document.body
      && el.classList.contains('toast-container')
      && el.children.length === 0
      && !(el.textContent ?? '').trim()) return;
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

export { ROUTER_COMPONENTS } from './router-components.js';
export { TOAST_SURFACES } from '../public/utils/toast-surface.ts';

/**
 * Mounts the shell's polite and assertive toast regions on `document.body`
 * (same class, IDs and `aria-live` as public/shell/router/app-shell.ts
 * `bottomStackEl`) so `toastSurface()` finds them and `showToast()` draws
 * receipts and undo actions. Empty body-level regions are omitted by
 * `serializeDocument()` and `serializeComputedStyle()` so states that raise
 * no toast keep their masters unchanged (#3354).
 *
 * A toast's deadline runs on a real timer (the frozen clock does not stop it),
 * so on a loaded machine it could expire before the snapshot. Each new toast
 * gets the app's own `toast:hold` (utils/toast-show.ts pausableDeadline) and
 * stays: no state sees what happens after a toast's deadline. Runs in the page.
 * @param {{ polite: string, assertive: string }} surfaces
 */
export function mountToastSurfaces(surfaces) {
  for (const [urgency, id] of [['polite', surfaces.polite], ['assertive', surfaces.assertive]]) {
    if (document.getElementById(id)) continue;
    const el = document.createElement('div');
    el.className = 'toast-container';
    el.id = id;
    el.setAttribute('aria-live', urgency);
    document.body.append(el);
    new MutationObserver((records) => {
      for (const node of records.flatMap((r) => [...r.addedNodes])) node.dispatchEvent(new Event('toast:hold'));
    }).observe(el, { childList: true });
  }
}

/**
 * Sets in the page what the router sets before a page's first render and
 * returns the render context. Runs in the page.
 * @param {string} apiPath '/api.js'
 * @param {string} i18nPath '/i18n.js' (setWeekStart)
 * @param {string} zonePath '/shared/timezone.js' (setDisplayTimeZone)
 * @param {string[]} shellPaths the built '/shell/*.js' modules a page imports
 * @param {string[]} componentPaths ROUTER_COMPONENTS, imported first as the router does
 * @param {boolean} signedIn false for the routes before the sign-in: the router asks
 *   neither `/auth/me` nor `/preferences` there, and the page draws without a user
 */
export async function prepareRouterContext(apiPath, i18nPath, zonePath, shellPaths = [], componentPaths = [], signedIn = true) {
  for (const path of componentPaths) await import(path);
  const { auth, api } = await import(apiPath);
  const me = signedIn ? await auth.me() : null;
  const user = me?.user ?? null;
  /** @type {any} */
  let prefs = null;
  if (signedIn) {
    try { prefs = await api.get('/preferences'); } catch { /* the router ignores a failed read as well */ }
  }
  const data = prefs?.data ?? {};
  if (data.date_format) localStorage.setItem('yuvomi-date-format', data.date_format);
  if (data.time_format) localStorage.setItem('yuvomi-time-format', data.time_format);
  if (data.week_start) (await import(i18nPath)).setWeekStart(data.week_start);
  (await import(zonePath)).setDisplayTimeZone(data.timezone ?? null);
  // The shell's API, as a stand-in: the page may call it, nothing is drawn.
  /** @type {any} */
  const w = window;
  w.yuvomi = new Proxy({}, { get: () => () => undefined });
  // A page imports the shell (public/shell/*.ts), whose slots the router
  // registers before the first page; here the same stand-in is registered.
  for (const path of shellPaths) {
    const shell = await import(path);
    for (const [name, register] of Object.entries(shell)) if (/^register[A-Z]/.test(name)) register(w.yuvomi);
  }
  return { user };
}

/**
 * What the router sets once a page's render resolved (public/shell/router/render-page.ts
 * applyModuleReadonly(), #467): `html[data-module-readonly]` while the user
 * may only read the page's module. layout.css hides the page FAB under it;
 * without it the masters of every read-only state recorded a FAB the app
 * never shows (#3284). The router's banner above the page is the shell's,
 * not the page's, and stays out. Runs in the page.
 * @param {string} permissionsPath '/permissions.js'
 * @param {string} navModule the module of the page's route (`navModule` of its spec)
 */
export async function markModuleReadonly(permissionsPath, navModule) {
  const { navModuleAccess } = await import(permissionsPath);
  document.documentElement.toggleAttribute('data-module-readonly', navModuleAccess(navModule) === 'read');
}

/**
 * The computed-style master (phase 4, K4): the properties read for every
 * element of a state. Values that are the result of layout (width, height,
 * inset, transforms with percentages, the pixel widths a grid made of its
 * tracks) stay out: they follow the fonts of the machine, the markup master
 * already records what is drawn. The track LISTS of a grid are in instead:
 * their computed value is what a container query steps (`repeat(2, ...)`).
 * The list is fixed; a cut or the move into cascade layers must leave every
 * value of it unchanged.
 */
export const STYLE_PROPS = [
  'display', 'position', 'float', 'clear', 'box-sizing', 'z-index', 'isolation',
  'min-width', 'max-width', 'min-height', 'max-height',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
  'outline-style', 'outline-width', 'outline-color', 'outline-offset',
  'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat',
  'box-shadow', 'opacity', 'filter', 'backdrop-filter', 'mix-blend-mode',
  'overflow-x', 'overflow-y', 'text-overflow', 'content-visibility', 'contain',
  'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'order',
  'justify-content', 'align-items', 'align-content', 'align-self', 'justify-self', 'justify-items',
  'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows',
  'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end', 'grid-auto-flow',
  'aspect-ratio', 'object-fit', 'vertical-align', 'pointer-events', 'user-select', 'appearance',
  'text-decoration-line', 'text-decoration-color',
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant-numeric', 'font-feature-settings',
  'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-transform', 'text-indent',
  'white-space', 'word-break', 'overflow-wrap', 'hyphens', 'visibility', 'cursor', 'list-style-type',
  'caret-color', 'accent-color', 'color-scheme', 'fill', 'stroke', 'stroke-width',
];

/** The properties of STYLE_PROPS an element inherits from its parent. */
export const INHERITED_PROPS = [
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant-numeric', 'font-feature-settings',
  'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-transform', 'text-indent',
  'white-space', 'word-break', 'overflow-wrap', 'hyphens', 'visibility', 'cursor', 'list-style-type',
  'caret-color', 'accent-color', 'color-scheme', 'fill', 'stroke', 'stroke-width', 'pointer-events',
];

/**
 * Serialises the computed style of the page root in the browser (pass it as
 * `(${serializeComputedStyle.toString()})(props, inherited)`). One line per
 * element, indented by depth, `tag#id.class.class` sorted like the markup
 * master; under it the properties that differ - an inherited property when it
 * differs from the parent, any other when it differs from the same element in
 * a document without stylesheets. `::before`/`::after` with content follow
 * their element with every property that differs from that default.
 * @param {string[]} props
 * @param {string[]} inherited
 * @returns {string}
 */
export function serializeComputedStyle(props, inherited) {
  const inheritedSet = new Set(inherited);
  // getComputedStyle gives the USED value for margins and paddings: `auto` and percentages
  // come back as the pixels the layout made of them, which hang on the viewport, the text
  // and the font of the machine. computedStyleMap() keeps the computed value (`auto`, `10%`).
  // Sizes keep their `ch` values stable only because the harness pins the font (PIN_FONT).
  // The track lists of a grid container come back as used pixels too (`400px 400px`); the
  // computed value (`repeat(2, minmax(0px, 1fr))`) is what a container-query step changes (#3243).
  // Elements only: the pseudo-element loop below has no computedStyleMap() and reads every
  // property as the used value, as it already does for margins and paddings.
  const usedValue = /^(?:margin-|padding-|grid-template-)/;
  /** @param {Element} el @param {CSSStyleDeclaration} cs @param {string} p */
  const valueOf = (el, cs, p) => (usedValue.test(p) && typeof el.computedStyleMap === 'function'
    ? String(el.computedStyleMap().get(p) ?? cs.getPropertyValue(p))
    : cs.getPropertyValue(p));
  // These follow currentcolor unless a rule sets them; equal to the element's
  // own colour they only repeat it.
  const followsColor = new Set(['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'outline-color', 'text-decoration-color', 'caret-color']);
  // Defaults the platform decides: the unstyled `select` is white on macOS and grey on the
  // Linux runner, so "differs from the default" kept the line on one machine and dropped it on
  // the other (first CI run of the availability dialog state). These are always written.
  /** @type {Record<string, Set<string>>} */
  const platformDefaults = { select: new Set(['background-color']) };
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const blank = /** @type {Document} */ (frame.contentDocument);
  const blankView = /** @type {Window} */ (frame.contentWindow);
  /** @type {Map<string, Record<string, string>>} */
  const defaults = new Map();
  /** @param {Element} el */
  const defaultOf = (el) => {
    const key = `${el.namespaceURI} ${el.localName}`;
    let values = defaults.get(key);
    if (!values) {
      const probe = blank.createElementNS(el.namespaceURI, el.localName);
      (el.namespaceURI === 'http://www.w3.org/2000/svg' && el.localName !== 'svg'
        ? blank.body.appendChild(blank.createElementNS(el.namespaceURI, 'svg'))
        : blank.body).appendChild(probe);
      const cs = blankView.getComputedStyle(probe);
      values = Object.fromEntries(props.map((p) => [p, valueOf(probe, cs, p)]));
      defaults.set(key, values);
    }
    return values;
  };
  // A random id as `rid-<n>`, as serializeDocument names it (#3289; the
  // function runs in the page on its own, so the namer is its own copy).
  const randomIdNames = (/** @type {number[]} */ drawn) => {
    const digits = drawn.map((v) => v.toString(36).slice(2));
    /** @type {Map<string, string>} */
    const names = new Map();
    return (/** @type {string} */ value) => value.replace(/[a-z0-9]{7,}/g, (word) => {
      if (!digits.some((d) => d.startsWith(word))) return word;
      if (!names.has(word)) names.set(word, `rid-${names.size + 1}`);
      return /** @type {string} */ (names.get(word));
    });
  };
  const unrandom = randomIdNames(/** @type {any} */ (window).__goldenRandoms ?? []);
  /** @param {Element} el */
  const label = (el) => {
    const attrId = el.getAttribute('id');
    const id = attrId ? `#${unrandom(attrId)}` : '';
    const classes = [...el.classList].sort().map((c) => `.${c}`).join('');
    return `${el.localName}${id}${classes}`;
  };
  /** @type {string[]} */
  const lines = [];
  /** @param {Element} el @param {CSSStyleDeclaration | null} parent @param {number} depth */
  const walk = (el, parent, depth) => {
    const pad = '  '.repeat(depth);
    const cs = getComputedStyle(el);
    const base = defaultOf(el);
    lines.push(`${pad}${label(el)}`);
    for (const p of props) {
      const v = valueOf(el, cs, p);
      const ref = inheritedSet.has(p) && parent ? parent.getPropertyValue(p) : base[p];
      if (followsColor.has(p) && v === cs.getPropertyValue('color')) continue;
      if (v !== ref || platformDefaults[el.localName]?.has(p)) lines.push(`${pad}  ${p}: ${v}`);
    }
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo);
      const content = ps.getPropertyValue('content');
      if (content === 'none' || content === 'normal') continue;
      lines.push(`${pad}  ${pseudo} content: ${content}`);
      for (const p of props) {
        const v = ps.getPropertyValue(p);
        const ref = inheritedSet.has(p) ? cs.getPropertyValue(p) : base[p];
        if (followsColor.has(p) && v === ps.getPropertyValue('color')) continue;
        if (v !== ref) lines.push(`${pad}    ${p}: ${v}`);
      }
    }
    // The probe frame is this function's own, not the page's.
    for (const child of el.children) if (child !== frame) walk(child, cs, depth + 1);
  };
  // A root has no parent to compare with: its inherited values are measured against the
  // unstyled document, so a change on html or body that the page inherits still shows
  // (compared with body, the root would match it and every child its parent - Codex #3066).
  // A page state draws into the harness root; an app state (the shell) is the whole body.
  const root = document.getElementById('component-root');
  if (root) {
    walk(root, null, 0);
    // Dialogs a state opens live outside the root, and so does the desktop detail view:
    // components/detail-view/index.ts puts its popover on the body, not in a dialog, and the
    // detail states drew the style master of the page without it (Codex on #3197).
    // Harness toast regions (mountToastSurfaces) are included only when non-empty.
    for (const el of document.querySelectorAll('body > dialog, body > .detail-popover, body > .toast-container')) {
      if (el.classList.contains('toast-container') && el.children.length === 0 && !(el.textContent ?? '').trim()) continue;
      walk(el, null, 0);
    }
  } else {
    walk(document.body, null, 0);
  }
  frame.remove();
  return `${lines.join('\n')}\n`;
}

/**
 * The stylesheets public/index.html links, in its order: the cascade every
 * page draws in before its own sheet.
 * @param {string} indexHtml
 * @returns {string[]}
 */
export function appStylesheets(indexHtml) {
  return [...indexHtml.matchAll(/<link\s+rel="stylesheet"\s+href="([^"]+)"/g)].map((m) => m[1]);
}
