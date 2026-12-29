/**
 * Modul: Mobile scroll layout regression test
 * Zweck: Verhindert Scrollzeit-Layoutmutationen, die mobile Browser beim Dashboard-Scrollen blanken lassen.
 * Ausführen: npm run test:mobile-scroll-layout
 */

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';

import { DESKTOP, PHONE, at, px } from './css-cascade.js';
import { appCss, flat, live, masters, nameOf, withShell } from './drawn-app.js';
import { FakeElement } from './fake-dom.js';
import { createNavigateHarness } from './router-navigate-harness.js';
import {
  rememberScrollPosition,
  scrollPositionFor,
  portPositionsFor,
  forgetScrollPositions,
  adoptEntryKey,
  captureScrollPorts,
  restoreScrollPorts,
} from '../public/utils/scroll-restore.ts';

const css = appCss();
const phone = { env: PHONE };
const rect = (/** @type {any} */ left, /** @type {any} */ top, /** @type {any} */ width, /** @type {any} */ height) => ({ left, top, width, height, right: left + width, bottom: top + height });

test('mobile scrolling keeps navigation and fixed layers stable', async () => {
  await withShell({}, ({ doc, $ }) => {
    const [html, main, nav] = [doc.documentElement, $('#main-content'), $('.nav-bottom')];
    // Wie im Leben: die Shell hat ihn aus der Seite in ihre Ebene gehoben (adoptPageFab).
    $('#fab-layer').insertAdjacentHTML('beforeend', '<button class="page-fab"></button>');
    const fab = /** @type {any} */ ($('#fab-layer .page-fab'));
    // `live()` je Blick: ohne Zustand merkt sich die Kaskade ihr Ergebnis und saehe den Klassenwechsel nicht.
    const look = (query = { ...phone, state: live() }) => [
      ...['position', 'display', 'visibility', 'bottom', 'translate', 'transform'].map((prop) => css.value(nav, prop, query)),
      // #634: ein Zustand, der ihn beim Lesen ausblendet, nahm der Seite ihre Primaeraktion.
      ...['position', 'display', 'visibility', 'bottom', 'transform', 'opacity', 'pointer-events', 'scale'].map((prop) => css.value(fab, prop, query)),
    ];
    const before = look();
    assert.notEqual(before[1], 'none', 'Reichweite: die Leiste steht');
    // Die Handler der Shell laufen echt: sie fragen `instanceof Element` und nach der Hoehe des Ports.
    const saved = globalThis.Element;
    globalThis.Element = /** @type {any} */ (FakeElement);
    for (const [prop, value] of [['scrollHeight', 4000], ['clientHeight', 800]]) Object.defineProperty(main, prop, { configurable: true, value });
    Object.assign(nav, { getClientRects: () => [{}] });
    try {
      const minimized = [];
      for (const top of [40, 400, 900, 1300, 300, 0]) {
        doc.dispatchEvent({ type: 'touchmove', target: main });
        main.scrollTop = top;
        doc.dispatchEvent({ type: 'scroll', target: main });
        // Die Kapsel darf sich beim Lesen minimieren (R19) - Zone und FAB bewegen sich dabei nicht.
        assert.deepEqual(look(), before, `bei ${top}: Leiste und FAB stehen, wo sie standen`);
        assert.match(html.className, /^(?:nav-minimized)?$/, `bei ${top}: ein Scroll-Handler mutiert <html>`);
        assert.equal(html.getAttribute('style') ?? '', '', `bei ${top}: ein Scroll-Handler setzt Stil an <html>`);
        assert.equal(/** @type {any} */ (html).style.props.size, 0, `bei ${top}: ein Scroll-Handler setzt Stil an <html>`);
        minimized.push(nav.classList.contains('nav-bottom--minimized'));
      }
      assert.deepEqual([minimized.includes(true), minimized.at(-1)], [true, false], 'Reichweite: der Scroll-Handler minimiert beim Lesen und faehrt oben aus');
    } finally {
      globalThis.Element = saved;
    }
    assert.doesNotMatch(String(css.value(fab, 'transition', phone)), /\b(?:bottom|all)\b/, 'der FAB animiert `bottom` nicht: fixierte Schichten bleiben beim Scrollen stabil');
  });
});

test('mobile bottom navigation reserves safe-area space without scroll-time root mutation', async () => {
  await withShell({}, ({ doc, $ }) => {
    const nav = $('.nav-bottom');
    const measure = (/** @type {any} */ inset) => {
      doc.documentElement.setAttribute('style', `--safe-area-inset-bottom: ${inset}px`);
      const state = live();
      return [css.value(nav, 'padding-bottom', { env: PHONE, state }), css.resolve('var(--nav-bottom-height)', nav, { env: PHONE, state })].map((v) => px(flat(v)));
    };
    const [flush, notched] = [measure(0), measure(34)];
    assert.ok(notched[0] >= 34 && notched[0] > flush[0], `die Leiste reserviert die Safe-Area selbst (${flush[0]} -> ${notched[0]}px)`);
    assert.equal(notched[1] - flush[1], 34, 'und die Zone, mit der alles andere rechnet, waechst um genau diese Hoehe');
    assert.ok(flush[1] >= px(css.resolve('var(--nav-height-mobile)', nav, phone)), 'ohne gemessene Kapsel traegt die Token-Hoehe');
  });
});

test('mobile bottom navigation keeps five equal slots with inset indicator geometry', async () => {
  await withShell({}, ({ $ }) => {
    const items = $('.nav-bottom__items');
    const slots = items.children.filter((el) => el.classList.contains('nav-item'));
    assert.equal(slots.length, 5);
    assert.equal(css.value(items, 'display', phone), 'flex');
    for (const slot of slots) {
      assert.deepEqual([css.value(slot, 'flex-grow', phone), px(css.value(slot, 'flex-basis', phone), { percent: 390 }), px(css.value(slot, 'min-width', phone))], ['1', 0, 0], nameOf(slot));
    }
    const indicator = $('.nav-bottom__indicator');
    // Kapsel hinter dem Icon statt über die ganze Bar-Höhe: bar-hoch schnitt sie
    // die Label-Grundlinie an und lief in die Safe-Area (#569-Nachtrag).
    assert.equal(px(css.value(indicator, 'top', phone)), 0);
    assert.equal(css.value(indicator, 'bottom', phone), 'auto');
    assert.equal(px(css.value(indicator, 'height', phone)), px(css.resolve('var(--target-md)', indicator, phone)));
    assert.ok(px(css.value(indicator, 'inset-inline', { ...phone, pseudo: 'before' })) > 0, 'Luft zum Rand der Kapsel');
    assert.doesNotMatch(String(css.value(indicator, 'transition', phone)), /\b(?:width|all)\b/);
  });
});

/** Fuenf Slots zu `slot` px in einer Leiste ab x=8/y=750, je Icon-Kasten `well` px breit. */
function layOut(/** @type {any} */ doc, /** @type {any} */ nav, /** @type {{ slot: number, well?: number }} */ { slot, well = 48 }) {
  const items = nav.querySelectorAll('.nav-bottom__items .nav-item');
  nav.clientTop = 0;
  const reads = { count: 0 };
  doc.rectOf = (/** @type {any} */ el) => {
    if (!nav.contains(el)) return null;
    reads.count += 1;
    const item = el.closest('.nav-item');
    const left = 8 + items.indexOf(item) * slot;
    if (el === item) return rect(left, 754, slot, 56);
    if (el.classList.contains('nav-item__icon-well')) return rect(left + (slot - well) / 2, 758, well, 32);
    return rect(8, 750, slot * 5, 60);
  };
  return reads;
}
const pill = (/** @type {any} */ el) => {
  const [, left, top] = String(el.style.transform).match(/^translate\(([\d.]+)px, ([\d.]+)px\)$/) ?? [];
  return { left: Number(left), top: Number(top), width: parseFloat(el.style.width), height: parseFloat(el.style.height) };
};

test('mobile tab indicator stays a capsule behind the icon, clear of the bar edges', async () => {
  // Slot-breite Pille lief im ersten/letzten Tab bis an die Bar-Kante, wo die
  // Rundung gekappt wurde (#569-Nachtrag). Die Geometrie kommt aus dem
  // Icon-Well-Rect plus seitlichem Inset, nicht aus der reinen Slot-Breite.
  const { positionTabIndicator } = await import('../public/shell/router/nav-indicator.ts');
  const { shellState } = await import('../public/shell/router/state.ts');
  for (const [slot, width] of [[60, 52], [72, 64], [110, 64]]) {
    await withShell({}, ({ doc, $ }) => {
      const nav = $('.nav-bottom');
      layOut(doc, nav, { slot });
      const items = nav.querySelectorAll('.nav-bottom__items .nav-item');
      for (const [i, item] of items.entries()) {
        for (const other of items) other.removeAttribute('aria-current');
        for (const other of items) other.classList.remove('nav-item--active');
        item.setAttribute('aria-current', 'page');
        shellState._tabGeomEpoch += 1;
        positionTabIndicator(true);
        const box = pill($('.nav-bottom__indicator'));
        assert.deepEqual(box, { left: i * slot + (slot - width) / 2, top: 8, width, height: 32 }, `Slot ${i} zu ${slot}px: hinter dem Icon, mittig im Slot`);
        assert.ok(box.left >= i * slot + 4 && box.left + box.width <= (i + 1) * slot - 4, 'mit Luft zu beiden Slot-Kanten');
      }
    });
  }
});

/**
 * Der echte Seitentausch des Routers in der gezeichneten Shell: `render` ist die Seite.
 * @param {{ render: (el: any) => unknown, previousPath?: string | null, scrollTarget?: number, ports?: Record<string, number> | null, before?: (shell: any) => void }} options
 */
async function swapInShell({ render, previousPath = null, scrollTarget = 0, ports = null, before = () => {} }, /** @type {any} */ check) {
  await withShell({}, async (shell) => {
    const { renderPage } = await import('../public/shell/router/render-page.ts');
    const { shellState, routerState } = await import('../public/shell/router/state.ts');
    const shared = /** @type {any} */ (globalThis);
    shared.__swapPage = render;
    const saved = { ...shellState };
    // Das Seitenblatt ist sofort da: `renderPage` wartet auf sein `load`.
    const append = shell.doc.head.appendChild.bind(shell.doc.head);
    shell.doc.head.appendChild = (/** @type {any} */ el) => { append(el); queueMicrotask(() => el.onload?.({ type: 'load' })); return el; };
    let transitions = 0;
    /** @type {any} */ (shell.doc).startViewTransition = (/** @type {any} */ update) => {
      transitions += 1;
      const run = typeof update === 'function' ? update : update.update;
      const done = Promise.resolve().then(run);
      return { ready: done, updateCallbackDone: done, finished: done, types: new Set(), skipTransition() {} };
    };
    try {
      Object.assign(shellState, { _navBuiltForUserId: routerState.currentUser?.id, _pendingPortTargets: ports });
      before(shell);
      const page = 'data:text/javascript,export const render = (el) => globalThis.__swapPage(el);';
      await renderPage(/** @type {any} */ ({ path: '/tasks', page, requiresAuth: true, module: 'tasks' }), previousPath, scrollTarget);
      await check(shell, () => transitions);
    } finally {
      delete shared.__swapPage;
      Object.assign(shellState, saved);
    }
  });
}

test('cold dashboard load does not transform the scroll surface', async () => {
  for (const [previousPath, expected] of /** @type {[string | null, number][]} */ ([[null, 0], ['/', 1]])) {
    await swapInShell({ render: () => {}, previousPath }, (/** @type {any} */ { $ }, /** @type {any} */ transitions) => {
      assert.equal(transitions(), expected, previousPath ? 'Reichweite: ein Wechsel tauscht per View Transition' : 'der Kaltstart bewegt nichts');
      const wrapper = $('.page-transition');
      assert.equal(wrapper.className, 'page-transition', 'keine Rueckfall-Klasse, die die Scrollflaeche animiert (R22, D1)');
      for (const el of [wrapper, $('#main-content')]) {
        assert.match(String(css.value(el, 'animation', phone) ?? 'none'), /^none/, nameOf(el));
        assert.equal(css.value(el, 'transform', phone) ?? 'none', 'none', nameOf(el));
      }
    });
  }
});

test('on the way back the lists hear it before they draw: whole until the place stands, in portions otherwise', async () => {
  // Rows above the target need their real height (utils/row-fill.ts reads it; test:ux-utils).
  const { isRestoringScroll } = await import('../public/utils/scroll-restore.ts');
  for (const [options, expected] of /** @type {[object, boolean][]} */ ([[{}, false], [{ scrollTarget: 400 }, true], [{ ports: { tasks: 300 } }, true]])) {
    /** @type {boolean[]} */
    const heard = [];
    await swapInShell({
      previousPath: '/',
      ...options,
      render: async () => { heard.push(isRestoringScroll()); await Promise.resolve(); heard.push(isRestoringScroll()); },
    }, () => {});
    assert.deepEqual(heard, [expected, expected], JSON.stringify(options));
    assert.equal(isRestoringScroll(), false, 'over once the place stands');
  }
});

test('a forward navigation opens the target page at the top, a back navigation where it was', () => {
  forgetScrollPositions();

  // Übersicht weit unten verlassen (gemessener Fall: scrollTop 1267 → /tasks).
  rememberScrollPosition('/', 1267);

  assert.equal(
    scrollPositionFor('/tasks', { restore: false }),
    0,
    'ein eigener Aufruf (pushState) muss oben beginnen',
  );
  assert.equal(
    scrollPositionFor('/', { restore: true }),
    1267,
    'Browser-Zurück muss den gemerkten Stand der ZIELseite liefern',
  );
  assert.equal(
    scrollPositionFor('/tasks', { restore: true }),
    0,
    'ohne gemerkten Stand bleibt auch popstate bei 0',
  );

  // Oben stehende Seiten werden nicht eingetragen - der Default liefert dieselbe 0.
  rememberScrollPosition('/', 0);
  assert.equal(scrollPositionFor('/', { restore: true }), 0);

  forgetScrollPositions();
  rememberScrollPosition('/', 1267);
  forgetScrollPositions();
  assert.equal(
    scrollPositionFor('/', { restore: true }),
    0,
    'nach Sitzungsende darf kein Stand überleben',
  );
});

/* Attrappe eines Ports: `scrollTop` klemmt wie im Browser auf die Hoehe. */
function fakePort(name, { height = 2000, client = 500, inert = false } = {}) {
  let top = 0;
  return {
    name,
    scrollHeight: height,
    clientHeight: client,
    get scrollTop() { return top; },
    set scrollTop(v) { top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
    getAttribute: (attr) => (attr === 'data-scroll-port' ? name : null),
    closest: (sel) => (sel === '[inert]' && inert ? {} : null),
  };
}
function fakeRoot(ports) {
  return {
    ports,
    querySelectorAll: (sel) => (sel === '[data-scroll-port]' ? ports : []),
    addEventListener() {},
    removeEventListener() {},
  };
}

test('back restores the named INNER scroll ports, keyed per history entry (R22, D2)', () => {
  forgetScrollPositions();
  // Kontakte: `#main-content` steht auf 0, die Liste auf 250 (gemessen a6: 250 -> 0).
  const list = fakePort('contacts');
  list.scrollTop = 250;
  const ghost = fakePort('contacts', { inert: true });
  ghost.scrollTop = 900;
  const ports = captureScrollPorts(fakeRoot([list, ghost]));
  assert.deepEqual(ports, { contacts: 250 },
    'der sichtbare Port zaehlt; ein geparkter Nachbar (inert) nicht');
  rememberScrollPosition('entry-1', 0, ports);
  assert.deepEqual(portPositionsFor('entry-1', { restore: true }), { contacts: 250 },
    'Zurueck liefert den Stand des inneren Ports');
  assert.equal(portPositionsFor('entry-1', { restore: false }), null,
    'eine neue Navigation startet oben - auch im inneren Port');

  // DERSELBE PFAD ZWEIMAL IN DER HISTORIE: zwei Eintraege, zwei Staende.
  rememberScrollPosition('entry-2', 0, { contacts: 40 });
  assert.deepEqual(portPositionsFor('entry-1', { restore: true }), { contacts: 250 },
    'der erste Besuch behaelt seinen Stand, der zweite ueberschreibt ihn nicht');
  assert.deepEqual(portPositionsFor('entry-2', { restore: true }), { contacts: 40 });

  // Neuaufbau nach dem Zurueck: der Port ist ein NEUES Element, zuerst noch kurz
  // (die Zeilen kommen nach dem Render). Gesetzt wird, was schon geht ...
  const fresh = fakePort('contacts', { height: 600 });
  const stop = restoreScrollPorts(fakeRoot([fresh]), { contacts: 250 }, { timeoutMs: 50 });
  assert.equal(fresh.scrollTop, 100, 'ein zu kurzer Port klemmt erst auf sein Maximum');
  stop();
  // ... und ein Port, der sofort die Hoehe hat, sitzt sofort.
  const tall = fakePort('contacts');
  restoreScrollPorts(fakeRoot([tall]), { contacts: 250 })();
  assert.equal(tall.scrollTop, 250);
  forgetScrollPositions();
});

test('every history entry gets a scroll key without losing its state (R22, D2)', () => {
  const calls = [];
  const history = {
    state: { path: '/contacts', overlay: false },
    replaceState(state) { calls.push(state); this.state = state; },
  };
  const key = adoptEntryKey(history, '/contacts');
  assert.match(key, /^s/, 'ein frischer Schluessel');
  assert.equal(history.state.path, '/contacts', 'der Router liest `path` weiter');
  assert.equal(/** @type {any} */ (history.state).scrollKey, key);
  assert.equal(adoptEntryKey(history, '/contacts'), key, 'ein Eintrag behaelt seinen Schluessel');
  assert.equal(calls.length, 1, 'nur der erste Aufruf schreibt');
  const locked = { state: null, replaceState() { throw new Error('SecurityError'); } };
  assert.equal(adoptEntryKey(locked, '/tasks'), '/tasks', 'gesperrte History: der Pfad bleibt Schluessel');
});

test('every page scroll port names itself for the restore (R22, D2)', async () => {
  // Die Rolle `.page-scrollport` ist das, was scrollt; der NAME ist das, woran
  // der Router den Port nach dem Neuaufbau wiederfindet. Ein Port ohne Namen
  // faellt beim Zurueck still auf 0 - der Befund aus sieben Modulen.
  const named = new Set();
  for (const { page, state, root } of await masters(() => true)) {
    for (const port of root.querySelectorAll('.page-scrollport')) {
      const name = port.getAttribute('data-scroll-port');
      assert.match(name ?? '', /^[a-z-]+$/, `${page}/${state}: ${nameOf(port)} braucht data-scroll-port="<name>" (utils/scroll-restore.ts)`);
      named.add(name);
    }
    // Aufgaben setzen die Rolle erst in der Spaltenform - der Name steht am festen Markup.
    for (const list of root.querySelectorAll('#task-list')) assert.equal(list.getAttribute('data-scroll-port'), 'tasks', `${page}/${state}`);
  }
  assert.ok(named.size >= 12, `Reichweite: ${[...named].join(', ')}`);
  // Zwei Ports des Kalenders zeigt kein Abzug: die Tagesliste unter dem Monat und die Suchtreffer.
  const { monthListHtml } = await import('../public/pages/calendar/views/month-list.ts');
  const { onCalendarSearchInput } = await import('../public/pages/calendar/search.ts');
  const { calHooks, calState } = await import('../public/pages/calendar/state.ts');
  const shared = /** @type {any} */ (globalThis);
  const [saved, api, renderSidebar] = [{ ...calState }, shared.__apiStub, calHooks.renderSidebar];
  await withShell({ page: `<div id="cal-page">${monthListHtml()}<div id="cal-body"></div></div>` }, async ({ $ }) => {
    shared.__apiStub = { get: async () => ({ data: [{ id: 1, title: 'Termin', start_datetime: '2026-12-01T10:00', end_datetime: '2026-12-01T11:00' }], total: 1 }) };
    try {
      calState._container = /** @type {any} */ ($('#cal-page'));
      calHooks.renderSidebar = () => {}; // the page installs it; here only the search is drawn
      onCalendarSearchInput('Termin');
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      assert.deepEqual($('#cal-page').querySelectorAll('.page-scrollport').map((el) => el.getAttribute('data-scroll-port')), ['calendar-month-list', 'calendar-search']);
    } finally {
      Object.assign(calState, saved);
      calHooks.renderSidebar = renderSidebar;
      shared.__apiStub = api;
    }
  });
});

test('the router remembers and restores the inner ports on the way back (R22, D2)', async () => {
  forgetScrollPositions();
  await withShell({ page: '<div class="page-transition"><div class="page-scrollport" data-scroll-port="contacts"></div></div>' }, async ({ $ }) => {
    const { registerRouterPorts } = await import('../public/shell/router/ports.ts');
    const ports = await import('../public/shell/router/scroll-ports.ts');
    const { shellState } = await import('../public/shell/router/state.ts');
    /** @type {any[]} */
    const drawn = [];
    registerRouterPorts(/** @type {any} */ ({ updateNav: (/** @type {any} */ path) => drawn.push(path) }));
    const list = $('[data-scroll-port]');
    history.replaceState({ path: '/contacts' }, '', '/contacts');
    ports.updateNavForEntry('/contacts');
    assert.deepEqual(drawn, ['/contacts']);
    const first = history.state;
    list.scrollTop = 250;
    // Weiter zu Aufgaben: gemerkt wird der Eintrag, der stand, nicht der neue.
    history.pushState({ path: '/tasks' }, '', '/tasks');
    ports.rememberLeavingPage('/contacts', 120);
    ports.updateNavForEntry('/tasks');
    list.scrollTop = 40;
    ports.rememberLeavingPage('/tasks', 7);
    // Und noch einmal Kontakte: ein zweiter Eintrag derselben Adresse mit eigenem Stand.
    history.pushState({ path: '/contacts' }, '', '/contacts');
    ports.updateNavForEntry('/contacts');
    list.scrollTop = 90;
    ports.rememberLeavingPage('/contacts', 30);
    // Zurueck: der Eintrag, auf den es geht.
    /** @type {any} */ (history).state = first;
    assert.equal(ports.scrollTargetFor('/contacts', { restore: true }), 120);
    assert.deepEqual(shellState._pendingPortTargets, { contacts: 250 }, 'samt seiner Ports, nicht denen des letzten Besuchs');
    assert.equal(ports.scrollTargetFor('/contacts', { restore: false }), 0, 'ein eigener Aufruf beginnt oben');
    assert.equal(shellState._pendingPortTargets, null);
  });
  forgetScrollPositions();
  // Und nach dem Render sitzen sie: Hauptport und innerer Port. Die ganze Kette misst test:router-shell-browser.
  const page = '<div data-scroll-port="contacts"></div>';
  await swapInShell({ render: (el) => el.insertAdjacentHTML('beforeend', page), previousPath: '/', scrollTarget: 120, ports: { contacts: 250 },
    before: ({ doc }) => { doc.rectOf = (/** @type {any} */ el) => (el.matches('#main-content, [data-scroll-port]') ? { ...rect(0, 0, 390, 700), scrollHeight: 3000 } : null); } }, (/** @type {any} */ { $ }) => {
    assert.deepEqual([$('#main-content').scrollTop, $('[data-scroll-port="contacts"]').scrollTop], [120, 250]);
  });
});

test('the router resets the surviving scrollport on every navigation', async () => {
  // #main-content IST .app-content (renderAppShell) und überlebt jede Navigation:
  // renderPage() tauscht per replaceChildren nur seinen Inhalt. Ohne expliziten
  // Reset öffnet die Zielseite auf dem Scrollstand der Vorseite.
  for (const own of [0, 300]) {
    /** @type {any} */
    let atRender = null;
    /** @type {any} */
    let main;
    await swapInShell({
      previousPath: '/',
      before: ({ $ }) => { main = $('#main-content'); main.scrollTop = 900; },
      // Ein Modul, das selbst scrollt (Kalender-Tagesansicht, Essensplan), behaelt seinen Stand: der Reset kommt VOR dem Render.
      render: () => { atRender = main.scrollTop; if (own) main.scrollTop = own; },
    }, (/** @type {any} */ { $ }) => {
      assert.equal($('#main-content'), main, 'Scrollport und getauschter Container müssen dasselbe Element bleiben');
      assert.match(String(css.value(main, 'overflow-y', phone)), /^(?:auto|scroll)$/, 'er ist der Scrollport');
      assert.deepEqual([atRender, main.scrollTop], [0, own]);
    });
  }
  // Die Richtung kommt aus pushState, nicht aus getDirection() - das ist die Slide-Richtung nach
  // ROUTE_ORDER und auch bei Vorwärts-Taps oft "left".
  /** @type {any[]} */
  const asked = [];
  const { navigate } = createNavigateHarness({ user: { id: 1, role: 'admin' }, scrollPositionFor: (path, { restore }) => { asked.push([path, restore]); return 0; } });
  await navigate('/tasks');
  await navigate('/budget');
  await navigate('/tasks', false);
  assert.deepEqual(asked, [['/tasks', false], ['/budget', false], ['/tasks', true]]);
});

/**
 * Die Wiederherstellung bei Browser-Zurück hängt am Scrollstand von
 * `#main-content`. Module, deren Root `overflow: hidden` auf voller Höhe ist und
 * die einen INNEREN Container scrollen, halten `#main-content` dauerhaft auf 0 -
 * dort gibt es nichts zu merken, und Zurück landet oben. Das ist eine bewusste
 * Grenze (siehe utils/scroll-restore.ts und SPEC, Responsive Composition), keine
 * versehentliche.
 *
 * Dieser Guard hält die Liste ehrlich: kommt ein Modul dazu oder
 * verliert eines seinen inneren Scroller, verschiebt sich die Reichweite der
 * Zusage - und Kommentar wie Spezifikation müssen mitziehen, statt still falsch
 * zu werden. Gemessen wird die Wurzel JEDER gezeichneten Seite, nicht eine
 * Handvoll bekannter.
 */
test('the modules with an inner scroll container are the documented ones', async () => {
  const found = new Set();
  const drawn = new Set();
  const ported = new Set();
  for (const { page, sheet, root } of await masters(() => true)) {
    if (page.includes('-') || page === 'shell') continue; // Einstellungsblaetter, Dialoge, Anmeldung und die Shell selbst: keine Modulseite
    const base = root.querySelectorAll('[class]').find((el) => /(?:^|\s)(?!app-page)[a-z]+-page(?:\s|$)/.test(el.className));
    if (!base) continue;
    drawn.add(page);
    const get = (/** @type {any} */ prop) => appCss(sheet).value(base, prop, phone);
    // Die ganze Hoehe, auch als logische Achse und mit Abzug der Kuechen-Reiter.
    if (!/^(?:100%|calc\(100% - .*\))$/.test(get('height') ?? get('block-size') ?? '') || get('overflow') !== 'hidden') continue;
    found.add(page);
    if (root.querySelector('[data-scroll-port]')) ported.add(page);
  }
  assert.ok(drawn.size >= 14, `Reichweite: ${[...drawn].join(', ')}`);
  assert.deepEqual([...found].filter((page) => !ported.has(page)), [], 'ein innerer Scroller ohne benannten Port');
  assert.deepEqual(
    [...found].sort(),
    // health seit R10: Liste + Detail wie Kontakte und Rezepte - ab der
    // Split-Schwelle scrollen Liste und Bereich je fuer sich, darunter EIN
    // Port (.health-browse, ein .page-scrollport mit Nachlauf).
    // schedule seit R24 S7b (`block-size: 100%`, eine Bauart mit der Kalender-Woche); der Text-Leser
    // davor suchte nur `height` und zaehlte neun, wie der Kommentar in utils/scroll-restore.ts.
    ['budget', 'calendar', 'contacts', 'health', 'meals', 'notes', 'pantry', 'recipes', 'schedule', 'shopping'],
    'Die Module mit innerem Scroller haben sich geändert. Ihr Rueckweg haengt am '
    + 'benannten Port (data-scroll-port, R22) - die Liste in utils/scroll-restore.ts '
    + 'und in docs/SPEC.md (Responsive Composition) muss mit.',
  );
});

test('closed dashboard speed dial cannot capture first-scroll gestures', async () => {
  const own = appCss('dashboard.css');
  let dials = 0;
  for (const { state, width, root } of (await masters(() => true)).filter((m) => m.page === 'dashboard')) {
    const actions = root.querySelector('.fab-actions');
    if (!actions) continue;
    dials += 1;
    const env = at(PHONE, { width });
    const get = (/** @type {any} */ el, /** @type {any} */ prop) => own.value(el, prop, { env, state: live() });
    // Der geschlossene Dial darf nur so viel Fläche belegen wie sein Knopf: die
    // Aktionsliste steht ausserhalb des Flusses und bläht die Gruppe nicht auf,
    // es gibt also keine tote Fläche, die man freistellen müsste.
    actions.classList.remove('fab-actions--visible');
    assert.equal(get(actions, 'position'), 'absolute', `${state}: sonst ist der geschlossene Dial so hoch wie seine ausgeklappte Liste`);
    assert.equal(get(actions, 'pointer-events'), 'none', `${state}: die geschlossene Liste ist unsichtbar und darf keine Klicks fangen`);
    actions.classList.add('fab-actions--visible');
    assert.equal(get(actions, 'pointer-events'), 'auto', `${state}: offen nimmt sie sie`);
    assert.equal(get(actions.closest('.page-fab-group'), 'pointer-events') ?? 'auto', 'auto', `${state}: der Kasten der Gruppe ist der FAB`);
  }
  assert.ok(dials >= 3, `Reichweite: ${dials} Speed-Dials`);
});

/* EIN PAN-VERBOT DARF DEN ZWEI-FINGER-WEG NICHT MITNEHMEN (#1276).
 *
 * `touch-action: pan-y` erlaubt den senkrechten Bildlauf mit EINEM Finger -
 * und verbietet stillschweigend `pinch-zoom`. Chromium behandelt jeden
 * Bildlauf, der mit zwei oder mehr Fingern beginnt, als Zoom-Geste
 * (`TouchActionFilter::ShouldSuppressScrolling`, crbug.com/632525) und
 * verwirft ihn ganz, wo pinch-zoom fehlt. Seit #294 stand genau das an
 * `.app-content`. Gemeldet wurde es von einem Chromebook mit Touchscreen:
 * Hauptinhalt starr, die Seitenleiste daneben (ohne touch-action) nicht,
 * Touchpad und Maus auch nicht. Nachgestellt in Chromium mit Touch-Eingabe
 * bei 1366px: zwei Finger auf dem Hauptinhalt 0px Bildlauf, auf der
 * Seitenleiste 150px, ein Finger ueberall rund 200px. Am Telefon zoomte
 * ausserdem das Aufziehen im Hauptinhalt nicht, obwohl der Viewport
 * `maximum-scale=5` zusagt (WCAG 1.4.4).
 *
 * Die Regel gilt fuer jede Fläche, nicht nur fuer den Scrollport: die
 * Dashboard-Zeilen tragen ihr eigenes `pan-y`, und eine dort begonnene Geste
 * rechnet mit IHREM Wert. `none` bleibt erlaubt - ein Sortiergriff besitzt
 * die Geste ganz und braucht keinen Zoom.
 */
test('a touch-action that restricts panning keeps pinch-zoom', async () => {
  const offenders = new Set();
  let panned = 0;
  // Jede Regel jedes Blatts, nicht nur die gezeichneten Zustaende: ein Pan-Verbot steht oft erst waehrend der Geste.
  for (const own of readdirSync(new URL('../public/styles/', import.meta.url)).filter((f) => f.endsWith('.css'))) {
    for (const { selector, decls } of appCss(own).rules) {
      for (const { value } of decls.filter((d) => d.prop === 'touch-action')) {
        const tokens = value.toLowerCase().split(/\s+/);
        if (!tokens.some((t) => /^pan-(?:x|y|left|right|up|down)$/.test(t))) continue;
        panned += 1;
        if (!tokens.includes('pinch-zoom')) offenders.add(`${selector} { touch-action: ${value} }`);
      }
    }
  }
  assert.ok(panned > 0, 'Reichweite: keine Regel schraenkt das Schieben ein');

  assert.deepEqual(
    [...offenders],
    [],
    'pan-x/pan-y ohne pinch-zoom verwirft jeden Zwei-Finger-Bildlauf und das '
    + 'Aufziehen zum Zoomen (#1276) - `pinch-zoom` ergaenzen, z.B. `pan-y pinch-zoom`',
  );
});

// R24 S12 (Critique G0-Shell-P2-6, G3-Quer-P2-2): im Seitenwechsel und beim
// Scrollen legt die Shell die Seite nicht zusaetzlich aus. Gemessen bei 4x CPU
// in der Rueckkehr zur Uebersicht: Pille 17 ms, Tastatur-Abgleich 23 ms; beim
// Scrollen `router.js:onscroll` 40 ms erzwungenes Layout.
test('R24 S12: Pille, Tastatur-Abgleich und Port-Merker messen kein Layout, das sie nicht brauchen', async () => {
  const { positionTabIndicator } = await import('../public/shell/router/nav-indicator.ts');
  const { shellState } = await import('../public/shell/router/state.ts');
  await withShell({}, async ({ doc, $, observed, updateNav }) => {
    updateNav('/');
    const nav = $('.nav-bottom');
    const reads = layOut(doc, nav, { slot: 72 });
    shellState._tabGeomEpoch += 1; // die Shell hat beim Zeichnen schon platziert, ohne Lage
    const measured = (/** @type {any} */ fn) => { reads.count = 0; fn(); return reads.count; };
    assert.ok(measured(() => positionTabIndicator(true)) > 0, 'Reichweite: die erste Platzierung misst');
    // Die Shell haengt ihre Beobachter erst an, wenn die Kapsel steht.
    await import(`../public/shell/router/viewport.ts?fresh=${Math.random()}`);
    assert.equal(measured(() => positionTabIndicator(true)), 0, 'die Lage ist je Ziel gemerkt');
    const [, , third] = nav.querySelectorAll('.nav-bottom__items .nav-item');
    assert.ok(measured(() => third.dispatchEvent({ type: 'pointerdown', bubbles: true })) > 0, 'gemessen beim Druck, vor dem Tausch');
    for (const item of nav.querySelectorAll('.nav-item')) { item.removeAttribute('aria-current'); item.classList.remove('nav-item--active'); }
    third.setAttribute('aria-current', 'page');
    assert.equal(measured(() => positionTabIndicator(true)), 0, 'und beim Wechsel nicht noch einmal');
    for (const o of observed) if (o.el === $('.nav-bottom__items')) o.report(70);
    assert.ok(measured(() => positionTabIndicator(true)) > 0, 'eine neue Kapselgroesse verwirft die gemerkte Lage');

    // Ohne Tippfeld fragt der Tastatur-Abgleich den Viewport gar nicht.
    let asked = 0;
    const win = /** @type {any} */ (window);
    Object.defineProperty(win, 'innerHeight', { configurable: true, get: () => { asked += 1; return 844; } });
    win.visualViewport = { height: 420, addEventListener() {} };
    $('#main-content').insertAdjacentHTML('beforeend', '<button id="b"></button><input id="i" type="text">');
    const focus = async (/** @type {any} */ sel) => { $(sel).focus(); doc.dispatchEvent({ type: 'focusin', target: $(sel) }); await new Promise((r) => setTimeout(r, 5)); };
    await focus('#b');
    assert.deepEqual([asked, doc.body.classList.contains('keyboard-visible')], [0, false]);
    await focus('#i');
    assert.ok(asked > 0 && doc.body.classList.contains('keyboard-visible'), 'mit Tippfeld und geschrumpftem Ausschnitt ist die Tastatur da');
  });
  // Der Port-Merker liest keinen Scrollstand; gefragt wird erst beim Tipp auf den aktiven Tab.
  await withShell({ page: '<div class="a page-scrollport"></div><div class="b page-scrollport"></div>' }, async ({ doc, $ }) => {
    const saved = globalThis.Element;
    globalThis.Element = /** @type {any} */ (FakeElement);
    try {
      let asked = 0;
      /** @type {any[]} */
      const went = [];
      for (const [sel, top] of /** @type {[string, number][]} */ ([['.a', 90], ['.b', 250], ['#main-content', 0]])) {
        Object.defineProperty($(sel), 'scrollTop', { configurable: true, get: () => { asked += 1; return top; }, set() {} });
        /** @type {any} */ ($(sel)).scrollTo = (/** @type {any} */ { top: to }) => { went.push([sel, to]); };
      }
      const reads = () => { asked = 0; for (const sel of ['.a', '.b', '.b']) doc.dispatchEvent({ type: 'scroll', target: $(sel) }); return asked; };
      // Die Kapsel liest den Stand selbst (nav-minimize.ts); der Port-Merker legt nichts darauf.
      const without = reads();
      const { navLinkActions } = await import(`../public/shell/router/scroll-ports.ts?fresh=${Math.random()}`);
      assert.equal(reads(), without, 'kein scrollTop je Scroll-Ereignis');
      navLinkActions.toTop();
      assert.deepEqual(went, [['.b', 0]], 'der zuletzt gescrollte Port gleitet nach oben, was oben steht, bleibt');
    } finally {
      globalThis.Element = saved;
    }
  });
});

// #634, zweite Runde: ein Zustand, der die Primaeraktion verbirgt, braucht einen Rueckweg, der sicher kommt.
test('#634: die Tastatur gilt nur mit Tippfeld UND geschrumpftem Ausschnitt, und der Fokusverlust loest sie immer', async () => {
  await withShell({}, async ({ doc, $ }) => {
    const win = /** @type {any} */ (window);
    Object.defineProperty(win, 'innerHeight', { configurable: true, value: 844 });
    win.visualViewport = { height: 420, addEventListener() {} };
    await import(`../public/shell/router/viewport.ts?fresh=${Math.random()}`);
    const main = $('#main-content');
    main.insertAdjacentHTML('beforeend', '<button id="kb-none"></button><textarea id="kb-text"></textarea>');
    // rAF ruht in verborgenen Tabs: der Abgleich darf nicht darauf warten.
    const saved = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = () => 0;
    const after = async (/** @type {string} */ type, /** @type {any} */ el) => {
      if (type === 'focusin') el.focus(); else $('#kb-none').focus();
      doc.dispatchEvent({ type, target: el });
      await new Promise((r) => setTimeout(r, 5));
      return doc.body.classList.contains('keyboard-visible');
    };
    try {
      const text = $('#kb-text');
      assert.equal(await after('focusin', text), true, 'Reichweite: Tippfeld und geschrumpfter Ausschnitt');
      assert.equal(await after('focusout', text), false, 'focusout nimmt den Zustand zurueck');
      win.visualViewport.height = 844;
      assert.equal(await after('focusin', text), false, 'ein Tippfeld bei vollem Ausschnitt (Hardware-Tastatur) verbirgt den FAB nicht');
      win.visualViewport.height = 420;
      for (const type of ['date', 'checkbox', 'radio', 'color', 'file', 'range']) {
        main.insertAdjacentHTML('beforeend', `<input id="kb-${type}" type="${type}">`);
        assert.equal(await after('focusin', $(`#kb-${type}`)), false, `input[type=${type}] oeffnet keine Tastatur`);
      }
    } finally {
      globalThis.requestAnimationFrame = saved;
    }
  });
});

// #634, dritte Runde: ein fixiertes Kind eines Scrollers wandert auf iOS mit der Liste aus dem Bild.
test('#634: der FAB einer Seite haengt in der Shell, hinter dem Scrollport und vor der Leiste', async () => {
  const { adoptPageFab, clearPageFab } = await import('../public/shell/router/fab-dock.ts');
  await withShell({ page: '<div class="page-transition"><button class="page-fab" id="own-fab"></button></div>' }, ({ app, $ }) => {
    const order = app.children.map((/** @type {any} */ el) => el.id || el.className.split(' ')[0]);
    const [main, layer, nav] = ['main-content', 'fab-layer', 'nav-bottom'].map((name) => order.indexOf(name));
    assert.ok(main >= 0 && main < layer && layer < nav, `${order}`);
    assert.equal(css.value($('#fab-layer'), 'position', phone), 'absolute', 'die Ebene hat einen eigenen Kasten an der Shell');
    adoptPageFab();
    assert.ok($('#own-fab').closest('#fab-layer'), 'aus dem Scrollport gehoben');
    assert.equal($('#own-fab').closest('#main-content'), null);
    clearPageFab();
    assert.equal(app.querySelector('.page-fab'), null, 'mit der Seite geht auch ihr Knopf');
  });
});

test('der FAB sitzt schmal konzentrisch in der Kapsel und haelt breit seinen Platz am Scroll-Ende frei - nur, solange er zu sehen ist', async () => {
  await withShell({ page: '<div class="page-transition"><div class="app-page"></div></div>' }, ({ doc, app, $ }) => {
    const html = doc.documentElement;
    const wide = { env: at(DESKTOP, { width: 1440 }) };
    $('#fab-layer').insertAdjacentHTML('beforeend', '<button class="page-fab"></button>');
    const fab = $('.page-fab');
    const read = (/** @type {any} */ el, /** @type {string} */ prop, /** @type {any} */ q) => px(flat(css.value(el, prop, { ...q, state: live() }) ?? '0px'));
    // Mit zweizeiligen Labels (el, fil) waechst die Kapsel auf 72px, und der Knopf waechst mit ihr aus der Mitte.
    for (const height of [64, 72]) {
      html.setAttribute('style', `--nav-capsule-height: ${height}px; --nav-capsule-inset: 0px`);
      const air = (height - read(fab, 'height', phone)) / 2;
      assert.ok(air > 0, 'Reichweite');
      assert.deepEqual([read(fab, 'bottom', phone) - read($('.nav-bottom'), 'padding-bottom', phone), read(fab, 'inset-inline-end', phone)], [air, air], `Kapsel ${height}px: unten und hinten derselbe Abstand`);
    }
    html.removeAttribute('style');
    const tail = (/** @type {any} */ q) => read($('#main-content'), '--shell-tail', q);
    const [narrow, broad] = [tail(phone), tail(wide)];
    assert.ok(broad >= read(fab, 'height', wide) + read(fab, 'bottom', wide), `sonst liegt die letzte Zeile unter ihm (${broad}px)`);
    for (const [name, hide, show] of /** @type {[string, () => void, () => void][]} */ ([
      ['hidden', () => fab.setAttribute('hidden', ''), () => fab.removeAttribute('hidden')],
      ['nur lesen', () => html.setAttribute('data-module-readonly', ''), () => html.removeAttribute('data-module-readonly')],
      ['Mehrfachauswahl', () => $('.app-page').classList.add('is-selecting'), () => $('.app-page').classList.remove('is-selecting')],
    ])) {
      hide();
      assert.deepEqual([tail(phone), tail(wide)], [narrow, 0], `${name}: ein Knopf ohne Flaeche haelt keinen Platz frei; schmal sitzt er ohnehin in der Leiste`);
      show();
    }
    assert.equal(tail(wide), broad);
    assert.equal(app.querySelectorAll('.page-fab').length, 1);
  });
});
