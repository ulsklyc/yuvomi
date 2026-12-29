/**
 * Tests: das geteilte Modal laeuft auf einem nativen <dialog> (D7, Critique 2026-10-16)
 * Modul: /public/components/modal/, /public/utils/overlay-host.ts
 * Ausfuehren: npm run test:modal-dialog
 *
 * Bis hierher war das Overlay ein `div` ausserhalb der Top-Layer: `#app` blieb
 * bedienbar und vorlesbar, Tab lief nur dank eines keydown-Fangs nicht hinaus,
 * und Esc hing an einem Dokument-Handler. Jetzt:
 *
 *   1. `openModal()` legt den Dialog per `showModal()` in die Top-Layer - der
 *      Browser macht den Hintergrund inert.
 *   2. Esc nimmt der eigene Handler (Dirty-Guard!) und unterdrueckt den
 *      Close-Request des Browsers; ein Esc, das einem Popover oder einem
 *      eigenen Dialog darueber gehoert, laesst er liegen.
 *   3. Ein Close-Request (`cancel`, etwa die Zurueck-Geste) laeuft durch
 *      `closeModal()`, statt den Dialog hart zu schliessen.
 *   4. Der Ausgang verlaesst die Top-Layer sofort: waehrend der Animation ist
 *      die Seite wieder bedienbar (wer nach `await closeModal()` fokussiert,
 *      fokussiert nichts Inertes).
 *   5. Der Fokus, den der Browser beim `close()` selbst zurueckgibt, zaehlt
 *      nicht als Wahl des Aufrufers - das Ende des Ausgangs gibt ihn regulaer
 *      an den gemerkten Ausloeser.
 *   6. Toasts liegen waehrend eines Dialogs IN ihm (ausserhalb waeren sie
 *      inert) und kehren danach an ihren Platz zurueck.
 *   7. Schwebende Ebenen (Datepicker) haengen im Dialog, aus dem sie aufgehen.
 *
 * Die Sonden laufen gegen eine Attrappe des Dokuments, wie
 * test-modal-dead-time.js: was der Browser tut (inert, Top-Layer), misst der
 * Browserlauf des Umbaus; hier steht, dass modal.js es AUSLOEST.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP, PHONE, elementOf, parseHtml } from './css-cascade.js';
import { motionCss, runOf } from './css-motion.js';
import { live } from './drawn-app.js';
import { pageSource } from './page-files.js';
import { readFileSync } from './read-source.js';
// A part of the budget folder as it stands (budget PR 3d: no reconstructed budget.js any more).
const budgetPartSource = (/** @type {string} */ file) => readFileSync(new URL(`../public/pages/budget/${file}`, import.meta.url), 'utf8');

function makeNode(name, { tag = 'DIV' } = {}) {
  const listeners = [];
  const classes = new Set();
  const node = {
    name,
    tagName: tag,
    id: '',
    isConnected: true,
    inert: false,
    style: { setProperty(name, value) { this[name] = value; } },
    dataset: {},
    parentElement: null,
    children: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle(c, on) { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); },
    },
    addEventListener(type, handler) { listeners.push({ type, handler }); },
    removeEventListener(type, handler) {
      const i = listeners.findIndex((l) => l.type === type && l.handler === handler);
      if (i !== -1) listeners.splice(i, 1);
    },
    setAttribute() {},
    getAttribute() { return null; },
    hasAttribute() { return false; },
    removeAttribute(attr) { if (attr === 'id') node.id = ''; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    contains(other) {
      for (let n = other; n; n = n.parentElement) if (n === node) return true;
      return false;
    },
    append(child) {
      if (child.parentElement) child.parentElement.children = child.parentElement.children.filter((c) => c !== child);
      child.parentElement = node;
      node.children.push(child);
    },
    insertBefore(child) { node.append(child); },
    focus() { if (!node.inert) globalThis.document.activeElement = node; },
    remove() { node.isConnected = false; },
    matches() { return false; },
    _listeners: listeners,
    _fire(type, event) { for (const l of [...listeners]) if (l.type === type) l.handler(event); return event; },
  };
  node.appendChild = node.append;
  return node;
}

function makeEvent(type, props = {}) {
  return {
    type,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
    ...props,
  };
}

const overlays = /** @type {any[]} */ ([]);
let reduce = true;
let stack;
let stackHome;

function installDocument() {
  overlays.length = 0;
  const body = makeNode('body', { tag: 'BODY' });
  stackHome = makeNode('#app');
  stack = makeNode('.shell-bottom-stack');
  stackHome.append(stack);
  body.insertAdjacentHTML = (where, html) => {
    const panel = makeNode('.modal-panel');
    // Der Rumpf nimmt beim gestuften Oeffnen (staged) das Formular auf.
    const panelBody = makeNode('.modal-panel__body');
    panelBody.inserted = [];
    panelBody.insertAdjacentHTML = (pos, markup) => { panelBody.inserted.push(markup); };
    panel.querySelector = (selector) => (selector === '.modal-panel__body' ? panelBody : null);
    panel._body = panelBody;
    const overlay = makeNode('dialog.modal-overlay', { tag: 'DIALOG' });
    overlay.id = 'shared-modal-overlay';
    overlay.open = false;
    overlay.calls = [];
    panel.parentElement = overlay;
    overlay.querySelector = (selector) => (selector === '.modal-panel' ? panel : null);
    overlay.showModal = () => { overlay.calls.push('showModal'); overlay.open = true; };
    overlay.close = () => {
      overlay.calls.push('close');
      overlay.open = false;
      // Wie der Browser: der Fokus geht an das Element vor showModal() zurueck.
      if (overlay._restoreOnClose) overlay._restoreOnClose.focus();
    };
    overlay.remove = () => {
      overlay.isConnected = false;
      const i = overlays.indexOf(overlay);
      if (i !== -1) overlays.splice(i, 1);
    };
    overlay._panel = panel;
    overlay._html = html;
    overlays.push(overlay);
  };
  const docListeners = [];
  globalThis.document = {
    body,
    documentElement: makeNode('html'),
    activeElement: null,
    addEventListener(type, handler, opts) { docListeners.push({ type, handler, capture: opts === true || opts?.capture === true }); },
    removeEventListener(type, handler, opts) {
      const capture = opts === true || opts?.capture === true;
      const i = docListeners.findIndex((l) => l.type === type && l.handler === handler && l.capture === capture);
      if (i !== -1) docListeners.splice(i, 1);
    },
    getElementById: (id) => overlays.find((o) => o.id === id) ?? null,
    querySelector: (selector) => (selector === '.modal-overlay' ? overlays.at(-1) ?? null : null),
    querySelectorAll: (selector) => {
      if (selector === 'dialog.modal-overlay' || selector === '.modal-overlay') return [...overlays];
      if (selector === '.shell-bottom-stack') return [stack];
      if (selector === 'dialog[open]') return overlays.filter((o) => o.open);
      return [];
    },
    // Wie der Browser: erst die Capture-Listener am Dokument, dann das Ziel,
    // dann die Bubble-Listener. `stoppedBelow` spielt einen Handler am Ziel
    // nach, der `stopPropagation()` ruft - die Bubble-Phase am Dokument faellt aus.
    _fire(type, event) {
      for (const l of [...docListeners]) if (l.type === type && l.capture) l.handler(event);
      if (event.stoppedBelow) return event;
      for (const l of [...docListeners]) if (l.type === type && !l.capture) l.handler(event);
      return event;
    },
  };
  globalThis.window = { innerWidth: 1024 };
  globalThis.Element = class Element {};
  globalThis.history = { state: null, pushState() {}, back() {}, forward() {} };
  globalThis.location = { href: 'http://localhost/', pathname: '/', search: '', hash: '' };
  globalThis.matchMedia = () => ({ matches: reduce });
}

installDocument();
const { openModal, closeModal } = await import('../public/components/modal/index.ts');
const { dockNextModal } = await import('../public/components/modal/dock.ts');
const { overlayHost } = await import('../public/utils/overlay-host.ts');

async function fresh() {
  reduce = true;
  await closeModal({ force: true });
  installDocument();
}

function open(opts = {}) {
  openModal({ title: 'Probe', content: '', ...opts });
  return overlays.at(-1);
}

test('openModal legt den Dialog per showModal() in die Top-Layer', async () => {
  await fresh();
  const overlay = open();
  assert.deepEqual(overlay.calls, ['showModal'], 'kein showModal(): der Hintergrund bleibt bedienbar und vorlesbar');
  assert.equal(overlay.open, true);
  await closeModal({ force: true });
});

test('die Statusleiste dunkelt mit dem Dialog ab und kommt mit seinem Ende zurueck; ohne Router geht er genauso auf und zu', async () => {
  const { registerTheme } = await import('../public/shell/theme.ts');
  const { OVERLAY_THEME_COLOR } = await import('../public/components/modal/top-layer.ts');
  /** @type {unknown[][]} */
  const calls = [];
  await fresh();
  try {
    registerTheme({
      applyTheme: () => {},
      setThemeColor: (...args) => { calls.push(['set', ...args]); },
      restoreThemeColor: () => { calls.push(['restore']); },
    });
    open();
    assert.deepEqual(calls, [['set', OVERLAY_THEME_COLOR, OVERLAY_THEME_COLOR]]);
    await closeModal({ force: true });
    assert.deepEqual(calls.slice(1), [['restore']]);

    registerTheme(/** @type {any} */ (null));
    installDocument();
    const overlay = open();
    assert.equal(overlay.open, true, 'ohne Router oeffnet der Dialog');
    await closeModal({ force: true });
    assert.equal(overlay.open, false, 'und schliesst');
    assert.equal(calls.length, 2, 'niemand rief die abgemeldete Shell');
  } finally {
    registerTheme(/** @type {any} */ (null));
  }
});

test('Esc: der eigene Handler schliesst und unterdrueckt den Close-Request des Browsers', async () => {
  await fresh();
  const overlay = open({ onClose: () => { overlay.closedVia = 'onClose'; } });
  const target = makeNode('input');
  target.closest = () => overlay;
  const esc = document._fire('keydown', makeEvent('keydown', { key: 'Escape', target }));
  assert.equal(esc.defaultPrevented, true,
    'ohne preventDefault feuert der Browser zusaetzlich cancel - beim zweiten Esc ohne Klick nicht abbrechbar, '
    + 'und der Dialog ginge an der Verwerfen-Rueckfrage vorbei zu');
  assert.equal(overlay.closedVia, 'onClose', 'Esc hat das Modal nicht geschlossen');
});

test('#738: ein "Abbrechen", das erst nach dem Oeffnen entsteht, schliesst den Dialog wie das Kreuz', async () => {
  // Das Bearbeiten-Formular einer Leseansicht baut sich beim Klick auf "Bearbeiten": der Dialog hoert am Overlay.
  await fresh();
  let closed = 0;
  const overlay = open({ onClose: () => { closed += 1; } });
  const button = (/** @type {string} */ action) => Object.assign(Object.create(globalThis.Element.prototype), {
    closest: (/** @type {string} */ sel) => (sel === `[data-action="${action}"]` ? {} : null),
  });
  overlay._fire('click', makeEvent('click', { target: button('save') }));
  assert.equal(closed, 0, 'ein anderer Knopf nicht');
  overlay._fire('click', makeEvent('click', { target: button('close-modal') }));
  assert.equal(closed, 1);
});

test('ohne Angabe geht der Erstfokus ins erste Feld; "none" plant keinen', async () => {
  for (const [opts, wanted] of /** @type {[object, number][]} */ ([[{}, 1], [{ initialFocus: 'none' }, 0]])) {
    await fresh();
    const field = Object.assign(makeNode('input', { tag: 'INPUT' }), { type: 'text', form: null });
    const insert = document.body.insertAdjacentHTML;
    document.body.insertAdjacentHTML = (where, html) => {
      insert(where, html);
      const panel = overlays.at(-1)._panel;
      const plain = panel.querySelector;
      panel.querySelector = (/** @type {string} */ selector) => (/^input/.test(selector) ? field : plain(selector));
      panel.querySelectorAll = (/** @type {string} */ selector) => (/^input|, input/.test(selector) ? [field] : []);
    };
    let focused = 0;
    field.focus = () => { focused += 1; };
    open(opts);
    await new Promise((resolve) => { setTimeout(resolve, 80); });
    assert.equal(focused, wanted, JSON.stringify(opts));
    await closeModal({ force: true });
  }
});

test('nach dem Wechsel ins Formular: am Finger der Titel (keine Tastatur), am Zeiger das erste Feld', async () => {
  const { focusFirstField } = await import('../public/components/dialog-focus.ts');
  const before = globalThis.matchMedia;
  try {
    for (const [coarse, wanted] of /** @type {[boolean, string][]} */ ([[true, 'H2'], [false, 'INPUT']])) {
      globalThis.matchMedia = /** @type {any} */ ((/** @type {string} */ query) => ({ matches: query === '(pointer: coarse)' && coarse }));
      const panel = /** @type {any} */ (parseHtml('<div class="modal-panel"><h2 class="modal-panel__title">T</h2><form><input type="text"></form></div>').children[0]);
      assert.equal(focusFirstField(panel)?.tagName, wanted, coarse ? 'Finger' : 'Zeiger');
      assert.equal(panel.querySelector('h2').getAttribute('tabindex'), coarse ? '-1' : null);
    }
  } finally {
    globalThis.matchMedia = before;
  }
});

// Dass die Knoepfe ihr Formular behalten (Attribut `form`, #543): test:modal-utils.
test('mountFooter: der Fuss des Formulars loest den der Leseansicht ab', async () => {
  const { mountFooter } = await import('../public/components/modal/footer.ts');
  const panel = /** @type {any} */ (parseHtml(`<div class="modal-panel"><div class="modal-panel__body"><form id="f"><p>x</p><div class="modal-panel__footer" id="new"></div></form></div>
    <div class="modal-panel__footer" id="old"></div></div>`).children[0]);
  assert.equal(mountFooter(panel)?.id, 'new');
  assert.deepEqual(panel.children.map((/** @type {any} */ el) => el.id || el.className), ['modal-panel__body', 'new'], 'ein Fuss, am Panel');
});

test('Esc waehrend einer IME-Umwandlung bricht die Umwandlung ab, nicht das Formular', async () => {
  await fresh();
  let closed = false;
  const overlay = open({ onClose: () => { closed = true; } });
  const target = makeNode('input');
  target.closest = () => overlay;
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    const esc = /** @type {any} */ (document)._fire('keydown', makeEvent('keydown', { key: 'Escape', target, ...composing }));
    assert.equal(closed, false);
    assert.equal(esc.defaultPrevented, true, 'sonst schliesst der Close-Request des Dialogs trotzdem');
  }
  /** @type {any} */ (document)._fire('keydown', makeEvent('keydown', { key: 'Escape', target }));
  assert.equal(closed, true, 'ein gewoehnliches Esc danach schliesst');
});

test('Esc in einem Popover oder eigenen Dialog darueber gehoert dem, nicht dem Modal', async () => {
  await fresh();
  let closed = false;
  const overlay = open({ onClose: () => { closed = true; } });
  for (const kind of ['[popover]', 'dialog']) {
    const owner = makeNode(kind);
    owner.matches = (sel) => sel.includes(kind === 'dialog' ? 'dialog' : '[popover]');
    const target = makeNode('button');
    target.closest = () => owner;
    const esc = document._fire('keydown', makeEvent('keydown', { key: 'Escape', target }));
    assert.equal(esc.defaultPrevented, false, `${kind}: der Request muss beim Browser bleiben, sonst schliesst ${kind} nicht`);
    assert.equal(closed, false, `${kind}: Esc schloss das Formular darunter mit`);
  }
  // Ein schon erledigtes Esc (Datepicker) bleibt liegen.
  const handled = makeEvent('keydown', { key: 'Escape', target: makeNode('x') });
  handled.defaultPrevented = true;
  document._fire('keydown', handled);
  assert.equal(closed, false, 'ein vom Datepicker erledigtes Esc schloss das Modal');
  assert.equal(overlay.open, true);
  await closeModal({ force: true });
});

test('ein Close-Request (cancel) laeuft durch closeModal(), nicht am Dirty-Guard vorbei', async () => {
  await fresh();
  let closed = false;
  const overlay = open({ onClose: () => { closed = true; } });
  const cancel = overlay._fire('cancel', makeEvent('cancel', { currentTarget: overlay }));
  assert.equal(cancel.defaultPrevented, true, 'cancel nicht abgefangen: der Browser schliesst hart');
  assert.equal(closed, true, 'cancel lief nicht durch closeModal()');
});

test('ein Esc, das ein Handler darunter fuer sich behaelt, schliesst das Modal auch per cancel nicht', async () => {
  // Die Fasten-Hilfe (und Anhang-Auswahl, Menues) schliesst ihr Tooltip auf Esc
  // mit stopPropagation() - beim div-Overlay blieb das Formular darum stehen.
  // Der native Dialog bekommt danach aber noch den Close-Request des Browsers:
  // gemessen ging der ganze Einstellungsdialog mit dem Tooltip zu.
  await fresh();
  let closed = false;
  const overlay = open({ onClose: () => { closed = true; } });
  const target = makeNode('button');
  target.closest = () => overlay;
  document._fire('keydown', makeEvent('keydown', { key: 'Escape', target, stoppedBelow: true }));
  const cancel = overlay._fire('cancel', makeEvent('cancel', { currentTarget: overlay }));
  assert.equal(cancel.defaultPrevented, true, 'cancel nicht abgefangen: der Browser schliesst hart');
  assert.equal(closed, false, 'das Esc gehoerte dem Tooltip, das Formular ging trotzdem zu');
  // Die Zurueck-Geste danach (cancel ohne Esc) schliesst wieder.
  await new Promise((r) => setTimeout(r, 5));
  overlay._fire('cancel', makeEvent('cancel', { currentTarget: overlay }));
  assert.equal(closed, true, 'nach dem behaltenen Esc schliesst die Zurueck-Geste nicht mehr');
});

test('der Ausgang verlaesst die Top-Layer sofort - die Seite ist waehrend der Animation bedienbar', async () => {
  await fresh();
  reduce = false;
  const overlay = open();
  assert.equal(overlay.open, true, 'die Probe braucht einen modalen Dialog');
  const done = closeModal();
  assert.equal(overlay.isConnected, true, 'die Probe braucht einen laufenden Ausgang');
  assert.equal(overlay.open, false, 'der Dialog blieb modal bis zum Ende der Animation - Fokus nach await closeModal() ginge ins Leere');
  assert.equal(overlay.classList.contains('modal-overlay--closing'), true, 'ohne --closing verschwindet der geschlossene Dialog sofort');
  await done;
  // Netz: das Ende kommt hier nie, MODAL_EXIT_FALLBACK_MS raeumt ab.
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(overlay.isConnected, false);
});

test('der vom Browser beim close() zurueckgegebene Fokus ist keine Wahl des Aufrufers', async () => {
  await fresh();
  const trigger = makeNode('button#trigger', { tag: 'BUTTON' });
  trigger.id = 'trigger';
  document.getElementById = (id) => (id === 'trigger' ? trigger : overlays.find((o) => o.id === id) ?? null);
  trigger.focus();
  const overlay = open();
  const fremd = makeNode('button#vor-showmodal', { tag: 'BUTTON' });
  overlay._restoreOnClose = fremd;
  await closeModal({ force: true });
  assert.ok(overlay.calls.includes('close'), 'die Probe braucht das native close() samt Fokus-Rueckgabe des Browsers');
  assert.equal(document.activeElement, trigger, 'der Fokus blieb dort, wohin der Browser ihn legte, statt am Ausloeser');
});

test('Toasts ziehen waehrend des Dialogs in ihn und danach nach Hause', async () => {
  await fresh();
  const pill = makeNode('.bulk-pill-layer');
  stack.querySelector = (sel) => (sel === '.bulk-pill-layer' ? pill : null);
  const overlay = open();
  assert.equal(stack.parentElement, overlay, 'der Toast-Stapel blieb ausserhalb - neben einem modalen Dialog ist er inert');
  // Codex-Review zu #2058: die Sammelaktions-Pille steht im selben Stapel, ihre
  // Aktionen gehoeren aber zur Seite dahinter - im Dialog nicht bedienbar.
  assert.equal(pill.inert, true, 'die Sammelaktions-Pille ist im Dialog bedienbar');
  await closeModal({ force: true });
  assert.equal(stack.parentElement, stackHome, 'der Stapel kam nicht an seinen Platz zurueck');
  assert.equal(pill.inert, false, 'zu Hause ist die Pille wieder bedienbar');
});

// Modern-Web-Guidance-Audit, Befund 9: der eigene Tab-Fang am Panel sprang
// vom letzten Feld zurueck aufs erste - der Toast-Stapel liegt aber im DIALOG
// neben dem Panel (Test darueber), und "Rueckgaengig" war per Tastatur nie zu
// erreichen (im Browser gemessen). Ein modaler <dialog> haelt den Fokus
// selbst; der Fang bleibt nur fuer Browser ohne <dialog> (Safari < 15.4).
test('Tab: im nativen Dialog faengt kein eigener Fang, ohne <dialog> schon', async () => {
  const tabFromLast = (overlay) => {
    const panel = overlay._panel;
    const first = makeNode('input');
    const last = makeNode('button');
    panel.querySelectorAll = () => [first, last];
    panel.closest = (sel) => (sel === 'dialog' ? overlay : null);
    document.activeElement = last;
    return panel._fire('keydown', makeEvent('keydown', { key: 'Tab', shiftKey: false }));
  };
  await fresh();
  const native = open();
  assert.equal(native.open, true);
  assert.equal(tabFromLast(native).defaultPrevented, false,
    'Tab am letzten Feld sprang zurueck aufs erste - der Toast im Dialog ist so nie erreichbar');
  await closeModal({ force: true });

  await fresh();
  const legacy = open({});
  legacy.open = undefined; // Safari < 15.4: `dialog` ist ein unbekanntes Element ohne `open`
  assert.equal(tabFromLast(legacy).defaultPrevented, true, 'ohne <dialog> haelt der eigene Fang den Fokus im Panel');
  await closeModal({ force: true });
});

test('overlayHost: eine schwebende Ebene haengt im Dialog, aus dem sie aufgeht', async () => {
  await fresh();
  const overlay = open();
  const field = makeNode('yuvomi-datepicker');
  field.closest = (sel) => (sel === 'dialog[open]' ? overlay : null);
  assert.equal(overlayHost(field), overlay);
  const outside = makeNode('button');
  overlay.matches = (sel) => sel === ':modal';
  assert.equal(overlayHost(outside), overlay, 'ohne eigenen Dialog: der oberste modale');
  await closeModal({ force: true });
  assert.equal(overlayHost(outside), document.body, 'ohne Dialog bleibt es document.body');
});

// --------------------------------------------------------
// Bearbeiten in der Detailspalte (Critique R19): derselbe Dialog, nur sein Ort
// --------------------------------------------------------
function makeDock({ display = 'flex', rect = { top: 101, left: 738, width: 670, height: 783 } } = {}) {
  const dock = makeNode('.split-view__detail');
  dock.display = display;
  dock.getBoundingClientRect = () => rect;
  return dock;
}

test('dockNextModal: der naechste Dialog legt sich deckungsgleich auf die Spalte - und bleibt ein Dialog', async () => {
  await fresh();
  globalThis.getComputedStyle = (node) => ({ display: node.display ?? 'block' });
  const dock = makeDock();
  dockNextModal(dock);
  const overlay = open();
  assert.equal(overlay.classList.contains('modal-overlay--docked'), true, 'das Formular liegt in der Spalte');
  assert.deepEqual(
    ['--dock-top', '--dock-left', '--dock-width', '--dock-height'].map((k) => overlay.style[k]),
    ['101px', '738px', '670px', '783px'],
    'die Lage ist die gemessene Spalte',
  );
  assert.deepEqual(overlay.calls, ['showModal'], 'weiter showModal(): Fokusfalle, inerter Hintergrund, Escape und Dirty-Guard bleiben');
  await closeModal({ force: true });
  assert.equal(overlay._undock, null, 'beim Schliessen haengt der Dialog sich von der Spalte ab');

  // Die Anmeldung gilt EINEM Dialog: der naechste oeffnet wie immer.
  await fresh();
  const next = open();
  assert.equal(next.classList.contains('modal-overlay--docked'), false, 'eine verbrauchte Anmeldung dockt nichts mehr an');
  await closeModal({ force: true });
});

test('dockNextModal: keine Spalte (unter der Schwelle), keine Anmeldung oder eine alte - dann das Modal wie immer', async () => {
  globalThis.getComputedStyle = (node) => ({ display: node.display ?? 'block' });
  await fresh();
  dockNextModal(makeDock({ display: 'none' }));
  assert.equal(open().classList.contains('modal-overlay--docked'), false, 'unter der Schwelle steht die Spalte nicht');
  await closeModal({ force: true });

  await fresh();
  const realNow = Date.now;
  try {
    dockNextModal(makeDock());
    Date.now = () => realNow() + 60_000;
    assert.equal(open().classList.contains('modal-overlay--docked'), false, 'eine Minute alte Anmeldung gilt nicht mehr');
  } finally {
    Date.now = realNow;
  }
  await closeModal({ force: true });

  await fresh();
  assert.equal(open().classList.contains('modal-overlay--docked'), false, 'ohne Anmeldung kein Andocken');
  await closeModal({ force: true });
});

test('der gedockte Dialog zeigt mit einem Hauch, dass die Liste daneben gerade nicht bedienbar ist', () => {
  // R19-Nachlese (modern-web-guidance „light-dismiss-a-dialog"): ein ganz
  // durchsichtiger Grund liess die inerte Liste bedienbar aussehen.
  const css = motionCss();
  const scrim = (/** @type {string} */ classes) => elementOf(`<dialog class="modal-overlay ${classes}"><div class="modal-overlay__scrim"></div></dialog>`, '.modal-overlay__scrim');
  const value = (/** @type {any} */ el, /** @type {string} */ prop) => String(css.value(el, prop, { env: DESKTOP, state: live() }));
  const [docked, plain] = [scrim('modal-overlay--docked'), scrim('')];
  const overlay = css.resolve('var(--color-overlay-light)', docked, { env: DESKTOP });
  const share = /^color-mix\(in srgb, (.+) (\d+)%, transparent\)$/.exec(value(docked, 'background-color'));
  assert.equal(share?.[1], overlay, `der Hauch kommt aus dem Overlay-Token: ${value(docked, 'background-color')}`);
  assert.ok(Number(share?.[2]) > 0 && Number(share?.[2]) < 100, 'ein Hauch, kein unsichtbarer und kein voller Grund');
  assert.equal(value(docked, 'backdrop-filter'), 'none', 'ohne Blur - die Spalte bleibt der Ort der Bearbeitung');
  assert.notEqual(value(plain, 'background-color'), value(docked, 'background-color'), 'der Grund des Dialogs in der Mitte ist ein anderer');
});


/**
 * DAS ERSTE BLATT IN ZWEI FRAMES (Critique R21, a6 P3 "Erstes Blatt kalt").
 * Gemessen 390px, 4x CPU: FAB -> "Neue Aufgabe" hielt den Tipp 95-105 ms, INP
 * 152-176 ms, weil Formular, Datumsfelder und Verdrahtung VOR dem ersten Bild
 * standen. `staged` legt im Tipp nur Dialog und Abdunklung in die Top-Layer;
 * Formular, Fusszeile, Fokus und `onSave` kommen nach dem ersten Bild, und
 * erst dann wird die Tafel sichtbar (`.modal-panel--pending`, layout.css).
 */
function withFrames(fn) {
  return async () => {
    const frames = [];
    const saved = { raf: globalThis.requestAnimationFrame, vis: globalThis.document.visibilityState };
    globalThis.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
    try {
      await fn({
        async paint() {
          for (const cb of frames.splice(0)) cb(0);
          await new Promise((r) => setTimeout(r, 0));
        },
      });
    } finally {
      if (saved.raf) globalThis.requestAnimationFrame = saved.raf; else delete globalThis.requestAnimationFrame;
    }
  };
}

test('staged: im Tipp steht nur die Buehne, Formular und onSave kommen nach dem ersten Bild', withFrames(async ({ paint }) => {
  await fresh();
  let built = 0;
  let saved = 0;
  openModal({
    title: 'Neue Aufgabe',
    staged: true,
    content: () => { built += 1; return '<form id="probe-form"></form>'; },
    onSave: () => { saved += 1; },
  });
  const overlay = overlays.at(-1);
  assert.deepEqual(overlay.calls, ['showModal'], 'die Buehne (Top-Layer, Abdunklung) steht schon im Tipp');
  assert.match(overlay._html, /class="modal-panel[^"]*\bmodal-panel--pending\b/, 'die leere Tafel bleibt bis zum Formular unsichtbar');
  assert.doesNotMatch(overlay._html, /probe-form/, 'das Formular stand schon im ersten Bild');
  assert.equal(built, 0, 'das Markup entstand im Tipp - das ist die Arbeit, die das erste Bild aufhielt');
  assert.equal(saved, 0, 'onSave lief im Tipp');
  await paint();
  assert.equal(built, 1);
  assert.deepEqual(overlay._panel._body.inserted, ['<form id="probe-form"></form>'], 'das Formular kommt in den Rumpf');
  assert.equal(saved, 1, 'onSave lief nach dem ersten Bild nicht');
  await closeModal({ force: true });
}));

test('staged: ohne Frames, mit offenem Modal oder verborgenem Dokument wie immer in einem Schritt', withFrames(async ({ paint }) => {
  await fresh();
  // Ein Modal, das ein offenes abloest (Leseansicht -> Bearbeiten), fuellt sofort:
  // dazwischen stuende sonst ein Frame ohne Tafel.
  open();
  let saved = 0;
  openModal({ title: 'Bearbeiten', staged: true, content: '<form></form>', onSave: () => { saved += 1; } });
  assert.equal(saved, 1, 'die Abloesung eines offenen Modals wartete auf einen Frame');
  await closeModal({ force: true });

  await fresh();
  globalThis.document.visibilityState = 'hidden';
  saved = 0;
  openModal({ title: 'Neu', staged: true, content: '<form></form>', onSave: () => { saved += 1; } });
  assert.equal(saved, 1, 'ein verborgenes Dokument malt keinen Frame - das Formular bliebe aus');
  delete globalThis.document.visibilityState;
  await closeModal({ force: true });
  await paint();
}));

test('staged: geht der Dialog vor dem ersten Bild zu, laeuft onSave nie', withFrames(async ({ paint }) => {
  await fresh();
  let saved = 0;
  openModal({ title: 'Neu', staged: true, content: () => '<form></form>', onSave: () => { saved += 1; } });
  await closeModal({ force: true });
  await paint();
  assert.equal(saved, 0, 'ein geschlossener Dialog wurde noch gefuellt');
}));

test('openModal liest die Breite vor dem Einfuegen - danach erzwaenge sie Stil und Layout', async () => {
  await fresh();
  const order = [];
  const realInsert = globalThis.document.body.insertAdjacentHTML;
  globalThis.document.body.insertAdjacentHTML = (...args) => { order.push('insert'); return realInsert(...args); };
  globalThis.window = { get innerWidth() { order.push('innerWidth'); return 390; } };
  try {
    openModal({ title: 'Probe', content: '' });
  } finally {
    globalThis.window = { innerWidth: 1024 };
  }
  const firstInsert = order.indexOf('insert');
  assert.ok(firstInsert > 0, 'die Probe sah kein Einfuegen');
  assert.deepEqual(order.slice(firstInsert).filter((x) => x === 'innerWidth'), [],
    'innerWidth nach dem Einfuegen (und dem Scroll-Lock): gemessen 13-16 ms Stilberechnung des ganzen Dokuments bei 4x CPU');
  await closeModal({ force: true });
});

test('die wartende Tafel ist unsichtbar und faehrt erst ein, wenn das Formular steht', () => {
  const css = motionCss();
  for (const env of [PHONE, DESKTOP]) {
    const panel = (/** @type {string} */ classes) => elementOf(`<dialog class="modal-overlay dialog-surface"><div class="modal-panel dialog-surface__panel ${classes}"></div></dialog>`, '.modal-panel');
    const state = live();
    const shown = (/** @type {string} */ classes) => css.value(panel(classes), 'visibility', { env, state }) ?? 'visible';
    const run = (/** @type {string} */ classes) => runOf(css, panel(classes), { env, state })?.name ?? null;
    assert.equal(shown('modal-panel--pending'), 'hidden', 'die leere Tafel waere im ersten Bild zu sehen und wuechse danach');
    assert.equal(shown(''), 'visible');
    assert.ok(run(''), 'die fertige Tafel faehrt ein');
    assert.equal(run('modal-panel--pending'), null, 'die Einfahrt liefe schon unsichtbar ab - die Feder waere halb durch, wenn die Tafel erscheint');
    // Der Ausgang einer nie gezeigten Tafel braucht sein animationend.
    assert.ok(run('modal-panel--closing'), 'der Ausgang laeuft');
    assert.equal(run('modal-panel--pending modal-panel--closing'), run('modal-panel--closing'));
  }
});

test('die FAB-Blaetter der Module oeffnen gestuft', async () => {
  // Wer den Schalter nur im Test setzt, beweist nur, dass openModal ihn kennt.
  /** @type {Array<[string, string, RegExp]>} */
  const callers = [
    ['tasks', 'openTaskModal', /staged:\s*!isEdit/],
    ['calendar', 'openEventModal', /staged:\s*!isEdit/],
    ['notes', 'openNoteModal', /staged:\s*!isEdit/],
    ['contacts', 'openContactModal', /staged:\s*mode === 'create'/],
    ['birthdays', 'openBirthdayModal', /staged:\s*!isEdit/],
    ['budget', 'openBudgetModal', /staged:\s*!isEdit/],
    ['budget', 'openAccountModal', /staged:\s*!isEdit/],
    ['budget', 'openLoanModal', /staged:\s*!isEdit/],
    ['budget-plans', 'openAddPlan', /staged:\s*true/],
    ['subscriptions', 'openSubscriptionModal', /staged:\s*!edit/],
    ['meals', 'openMealModal', /staged:\s*!isEdit/],
    ['inventory', 'openItemModal', /staged:\s*mode === 'create'/],
    ['pantry', 'openItemModal', /staged:\s*!isEdit/],
    ['documents', 'openDocumentModal', /staged:\s*!isEdit/],
    ['split-expenses', 'openExpenseModal', /staged:\s*!isEdit/],
    ['recipes', 'openRecipeModal', /staged:\s*!isEdit/],
    ['housekeeping', 'openTaskCreateModal', /staged:\s*true/],
    ['rewards', 'openRewardModal', /staged:\s*!isEdit/],
    ['rewards', 'openBonusModal', /staged:\s*true/],
    ['schedule', 'openScheduleCreateModal', /staged:\s*true/],
    ['waste', 'openTypeModal', /staged:\s*!isEdit/],
    ['waste', 'openScheduleModal', /staged:\s*!isEdit/],
    ['health', 'openVitalModal', /staged:\s*!isEdit/],
    ['health', 'openMedModal', /staged:\s*!isEdit/],
    ['health', 'openLabModal', /staged:\s*!isEdit/],
    ['health', 'openActivityModal', /staged:\s*!isEdit/],
    ['health', 'openPreventionModal', /staged:\s*!isEdit/],
    ['health', 'openNutritionModal', /staged:\s*!isEdit/],
    ['health', 'openPeriodModal', /staged:\s*!isEdit/],
  ];
  for (const [file, fn, expected] of callers) {
    // Der Plan ist seit dem Schnitt ein Teil der Budget-Ordnerseite (budget/plans.ts).
    const src = file === 'budget-plans' ? budgetPartSource('plans.ts') : pageSource(file);
    const start = src.search(new RegExp(`(?:^|\\n)(?:export )?(?:async )?function ${fn}\\(`));
    assert.ok(start >= 0, `${file}.js: ${fn} fehlt`);
    const next = src.slice(start + 1).search(/\n(?:export )?(?:async )?function /);
    const body = src.slice(start, next < 0 ? undefined : start + 1 + next);
    const call = body.slice(body.search(/open(?:Shared)?Modal\(\{/));
    const callText = call.slice(0, call.indexOf('\n  });') > 0 ? call.indexOf('\n  });') : call.indexOf(');') + 2);
    assert.match(callText, expected, `${file}.js ${fn}: das Anlegen-Blatt oeffnet nicht gestuft (staged)`);
  }
});
