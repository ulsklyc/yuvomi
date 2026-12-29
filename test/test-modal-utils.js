/**
 * Tests: Modal Utilities (wireBlurValidation, btnSuccess, btnError)
 * Modul: /public/components/modal/, dialog-focus.ts, form-feedback.ts
 * Läuft im Node-Kontext - die Utility-Funktionen greifen ausschließlich
 * über ihre Parameter auf DOM-Objekte zu, daher kein DOM-Polyfill nötig.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { eachRule } from './css-rules.js';
import { healthSource, pageSource, routerSource } from './page-files.js';
import { appSources } from './app-sources.js';
import { withoutCommentsKeepingLines } from './source-text.js';
import { takesFakes } from './takes-fakes.js';
import { readFileSync } from './read-source.js';

// /i18n.js wird durch test-browser-loader.mjs gemockt (--loader Flag)
const {
  focusRestoreTarget, rememberFocus, restoreFocusAfterClose, refocusAfterRender, forgetRestore, renderKeepingFocus,
} = takesFakes(await import('../public/components/dialog-focus.ts'));
const {
  wireBlurValidation, validateAll, btnSuccess, btnError,
  reportFieldErrors, reportFieldError, clearFieldError, constraintErrors,
} = takesFakes(await import('../public/components/form-feedback.ts'));
// The door registers the question "is a dialog open?" with dialog-focus.ts (registerDialogOpenProbe).
const { closeModal } = takesFakes(await import('../public/components/modal/index.ts'));
const { collapseEmptyBody, decorateFooterDelete, mountFooter } = takesFakes(await import('../public/components/modal/footer.ts'));
const { modalInternals } = takesFakes(await import('./modal-internals.js'));

// matchMedia und document.createElementNS werden von btnSuccess/btnError benötigt
global.matchMedia = () => ({ matches: false });

const _makeSvgEl = (tag) => {
  const attrs = {};
  const children = [];
  return {
    tag,
    setAttribute(k, v) { attrs[k] = v; },
    appendChild(child) { children.push(child); },
    get outerHTML() {
      const attrStr = Object.entries(attrs).map(([k, v]) => ` ${k}="${v}"`).join('');
      const inner = children.map(c => c.outerHTML ?? '').join('');
      return `<${tag}${attrStr}>${inner}</${tag}>`;
    },
    _attrs: attrs,
    _children: children,
  };
};
global.document = {
  createElementNS: (_ns, tag) => _makeSvgEl(tag),
  // _ensureFieldError legt die Fehlermeldung als <p> an.
  createElement: (tag) => ({ tagName: tag.toUpperCase(), className: '', id: '', textContent: '' }),
  // Der Focus-Restore sucht ueber id und ueber die data-Attribute nach einem
  // Ersatz; die Sonden unten bestuecken beides je Fall.
  getElementById: () => null,
  getElementsByTagName: () => [],
};

const _origSetTimeout = setTimeout;

// --------------------------------------------------------
// DOM-Mocks
// --------------------------------------------------------

/**
 * Feldgruppe. `withDom: false` liefert bewusst einen schlanken Container ohne
 * querySelector/appendChild - die Klassen-Umschaltung muss auch damit laufen.
 */
function makeField({ withDom = true } = {}) {
  const classes = new Set();
  const listeners = {};
  const dataset = {};
  const children = [];
  const field = {
    dataset,
    offsetWidth: 0,
    classList: {
      toggle(cls, force) { force ? classes.add(cls) : classes.delete(cls); },
      add(cls) { classes.add(cls); },
      remove(cls) { classes.delete(cls); },
      contains(cls) { return classes.has(cls); },
    },
    addEventListener(event, fn) { listeners[event] = fn; },
    _classes: classes,
    _listeners: listeners,
    _children: children,
  };
  if (withDom) {
    field.querySelector = (sel) => children.find((c) => `.${c.className}` === sel) ?? null;
    field.appendChild = (node) => { children.push(node); return node; };
  }
  return field;
}

function makeInput({ value = '', required = true } = {}) {
  const listeners = {};
  const attrs = {};
  const field = makeField();
  return {
    value,
    required,
    _field: field,
    _listeners: listeners,
    _attrs: attrs,
    addEventListener(event, fn) { listeners[event] = fn; },
    closest() { return field; },
    parentElement: field,
    setAttribute(k, v) { attrs[k] = v; },
    getAttribute(k) { return attrs[k] ?? null; },
    removeAttribute(k) { delete attrs[k]; },
  };
}

function makeContainer(inputs = []) {
  return {
    querySelectorAll(selector) {
      if (selector.includes('required')) return inputs;
      return [];
    },
  };
}

function makeBtn({ textContent = 'Speichern' } = {}) {
  const classes = new Set();
  const listeners = {};
  let _children = [];
  return {
    textContent,
    get innerHTML() {
      return _children.map(c => c?.outerHTML ?? '').join('');
    },
    offsetWidth: 0,
    classList: {
      add(cls) { classes.add(cls); },
      remove(cls) { classes.delete(cls); },
      contains(cls) { return classes.has(cls); },
    },
    replaceChildren(...nodes) { _children = nodes; },
    addEventListener(event, fn) { listeners[event] = fn; },
    _classes: classes,
    _listeners: listeners,
  };
}

// --------------------------------------------------------
// wireBlurValidation
// --------------------------------------------------------

function confirmationPanel() {
  const listeners = new Map();
  const ok = { disabled: false, addEventListener: (_, fn) => listeners.set('ok', fn) };
  const cancel = { disabled: false, addEventListener: (_, fn) => listeners.set('cancel', fn) };
  const error = { hidden: true, textContent: '' };
  const attributes = new Map();
  return {
    ok, cancel, error, listeners, attributes,
    querySelector: (selector) => ({ '#confirm-modal-ok': ok, '#confirm-modal-cancel': cancel, '#confirm-modal-error': error })[selector],
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: (key) => attributes.delete(key),
  };
}

test('confirmation waits for its action and ignores duplicate clicks while busy', async () => {
  const panel = confirmationPanel();
  const finished = [];
  let complete;
  let calls = 0;
  modalInternals.wireConfirmation(panel, value => finished.push(value), () => {
    calls++;
    return new Promise(resolve => { complete = resolve; });
  });
  const pending = panel.listeners.get('ok')();
  assert.equal(panel.ok.disabled, true);
  assert.equal(panel.cancel.disabled, true);
  assert.equal(panel.attributes.get('aria-busy'), 'true');
  await panel.listeners.get('ok')();
  panel.listeners.get('cancel')();
  assert.equal(calls, 1);
  assert.deepEqual(finished, []);
  complete();
  await pending;
  assert.deepEqual(finished, [true]);
  assert.equal(panel.attributes.has('aria-busy'), false);
});

test('failed confirmation actions keep the dialog open and allow retry', async () => {
  const panel = confirmationPanel();
  const finished = [];
  let fail = true;
  let thrown = Object.assign(new Error('Calendar not found.'), {
    name: 'ApiError', status: 404, data: { error: 'Calendar not found.', code: 404 },
  });
  modalInternals.wireConfirmation(panel, value => finished.push(value), async () => {
    if (fail) throw thrown;
  });
  await panel.listeners.get('ok')();
  assert.deepEqual(finished, []);
  assert.equal(panel.error.hidden, false);
  // Der Satz der App, nie der des Servers (#1909) - auch nicht der des Browsers.
  assert.equal(panel.error.textContent, 'common.errorGeneric');
  thrown = new Error('Could not disable export');
  await panel.listeners.get('ok')();
  assert.equal(panel.error.textContent, 'common.errorGeneric');
  thrown = Object.assign(new Error('x'), { status: 403, data: { error: 'Forbidden.', reason: 'module_read_only' } });
  await panel.listeners.get('ok')();
  assert.equal(panel.error.textContent, 'settings.permReadOnlyBanner', 'eine Absage mit Grund sagt ihren Satz');
  assert.equal(panel.ok.disabled, false);
  assert.equal(panel.cancel.disabled, false);
  fail = false;
  await panel.listeners.get('ok')();
  assert.equal(panel.error.hidden, true);
  assert.deepEqual(finished, [true]);
});

test('confirmOverModal finalisiert das geparkte Modal gemäß closeOnConfirm', async () => {
  const suspended = { id: 'editor' };
  const resumed = [];
  const closed = [];
  const dependencies = {
    resume: (token) => resumed.push(token),
    close: async (options) => closed.push(options),
  };

  assert.equal(await modalInternals.finishSuspendedConfirmation(
    false, true, suspended, dependencies
  ), false);
  assert.deepEqual(resumed, [suspended]);
  assert.deepEqual(closed, []);

  assert.equal(await modalInternals.finishSuspendedConfirmation(
    true, false, suspended, dependencies
  ), true);
  assert.deepEqual(resumed, [suspended, suspended]);
  assert.deepEqual(closed, []);

  assert.equal(await modalInternals.finishSuspendedConfirmation(
    true, true, suspended, dependencies
  ), true);
  assert.deepEqual(resumed, [suspended, suspended, suspended]);
  assert.deepEqual(closed, [{ force: true }]);
});

test('confirmOverModal orchestration passes closeOnConfirm through the real suspended path', async () => {
  const suspended = { id: 'editor' };
  const confirmations = [];
  const resumed = [];
  const closed = [];
  const confirmOverModal = modalInternals.createConfirmOverModal({
    getActiveOverlay: () => ({ id: 'active-overlay' }),
    getModalState: () => 'open',
    showConfirmation: async () => assert.fail('the fallback confirmation must not run'),
    suspend: () => suspended,
    confirmSuspended: async (message, options, token) => {
      confirmations.push({ message, options, token });
      return true;
    },
    resume: (token) => resumed.push(token),
    close: async (options) => closed.push(options),
  });

  assert.equal(await confirmOverModal('Continue saving?', {
    closeOnConfirm: false,
    danger: true,
  }), true);
  assert.deepEqual(confirmations, [{
    message: 'Continue saving?',
    options: { danger: true },
    token: suspended,
  }]);
  assert.deepEqual(resumed, [suspended]);
  assert.deepEqual(closed, []);

  assert.equal(await confirmOverModal('Delete this event?'), true);
  assert.deepEqual(resumed, [suspended, suspended]);
  assert.deepEqual(closed, [{ force: true }]);
});

test('askOverModal parkt das Formular und gibt es nach JEDER Antwort zurueck (#1284)', async () => {
  // Die Frage nach der Reichweite eines Serientermins hat vier Ausgaenge. Das
  // Formular darunter kommt bei allen zurueck: bei einer Wahl, weil danach noch
  // eine Meldung an einer Zeile stehen kann, beim Abbrechen, weil es der
  // einzige Grund ist, ueberhaupt zu fragen.
  const suspended = { id: 'editor' };
  const asked = [];
  const resumed = [];
  let answer = 'series';
  const askOverModal = modalInternals.createAskOverModal({
    getActiveOverlay: () => ({ id: 'active-overlay' }),
    getModalState: () => 'open',
    suspend: () => suspended,
    askSuspended: async (ask, token) => { asked.push(token); return ask(); },
    resume: (token) => resumed.push(token),
  });
  assert.equal(await askOverModal(async () => answer), 'series');
  answer = null;
  assert.equal(await askOverModal(async () => answer), null);
  assert.deepEqual(asked, [suspended, suspended]);
  assert.deepEqual(resumed, [suspended, suspended]);
});

test('askOverModal ohne offenes Modal fragt direkt und parkt nichts', async () => {
  for (const [overlay, state] of [[null, 'idle'], [{ id: 'closing' }, 'closing']]) {
    const askOverModal = modalInternals.createAskOverModal({
      getActiveOverlay: () => overlay,
      getModalState: () => state,
      suspend: () => assert.fail('nothing to suspend'),
      askSuspended: async () => assert.fail('no suspended path'),
      resume: () => assert.fail('nothing to resume'),
    });
    assert.equal(await askOverModal(async () => 'this'), 'this');
  }
});

test('wireBlurValidation: registriert blur-Listener auf required inputs', () => {
  const input = makeInput();
  wireBlurValidation(makeContainer([input]));
  assert.equal(typeof input._listeners['blur'], 'function');
});

test('wireBlurValidation: ein beschriebenes und wieder geleertes Feld ruegt beim Verlassen', () => {
  const input = makeInput({ value: '' });
  wireBlurValidation(makeContainer([input]));
  input._listeners['input']();
  input._listeners['blur']();
  assert.ok(input._field._classes.has('form-field--error'));
  assert.ok(!input._field._classes.has('form-field--valid'));
  assert.equal(input._attrs['aria-invalid'], 'true');
});

test('wireBlurValidation: blur mit gültigem Wert setzt form-field--valid', () => {
  const input = makeInput({ value: 'Hallo' });
  wireBlurValidation(makeContainer([input]));
  input._listeners['blur']();
  assert.ok(input._field._classes.has('form-field--valid'));
  assert.ok(!input._field._classes.has('form-field--error'));
  assert.equal(input._attrs['aria-invalid'], 'false');
});

test('wireBlurValidation: Whitespace-only gilt als leer → form-field--error', () => {
  const input = makeInput({ value: '   ' });
  wireBlurValidation(makeContainer([input]));
  input._listeners['input']();
  input._listeners['blur']();
  assert.ok(input._field._classes.has('form-field--error'));
  assert.equal(input._attrs['aria-invalid'], 'true');
});

test('wireBlurValidation: kein Fehler wenn closest() null zurückgibt', () => {
  const input = makeInput({ value: '' });
  input.closest = () => null;
  input.parentElement = null;
  wireBlurValidation(makeContainer([input]));
  assert.doesNotThrow(() => input._listeners['blur']());
});

// Feldbezogene Fehlermeldung + aria-describedby (Critique-Nachlauf #534):
// ein Sammelbanner am Formularende erfüllt WCAG 3.3.1 nicht, weil die Meldung
// nie mit dem Feld verknüpft ist.
test('wireBlurValidation: legt Fehlermeldung an und verknüpft sie per aria-describedby', () => {
  const input = makeInput({ value: '' });
  input.id = 'cardav-name';
  wireBlurValidation(makeContainer([input]));
  input._listeners['input']();
  input._listeners['blur']();

  const errorEl = input._field._children.find((c) => c.className === 'form-field__error');
  assert.ok(errorEl, 'Fehlermeldung wurde angelegt');
  assert.equal(errorEl.id, 'cardav-name-error');
  assert.ok(errorEl.textContent.length > 0, 'Meldung hat Text');
  assert.equal(input._attrs['aria-describedby'], 'cardav-name-error');
});

test('wireBlurValidation: legt die Meldung nur einmal an', () => {
  const input = makeInput({ value: '' });
  input.id = 'cardav-url';
  wireBlurValidation(makeContainer([input]));
  input._listeners['input']();
  input._listeners['blur']();
  input._listeners['blur']();
  const errors = input._field._children.filter((c) => c.className === 'form-field__error');
  assert.equal(errors.length, 1);
  assert.equal(input._attrs['aria-describedby'], 'cardav-url-error');
});

test('wireBlurValidation: schlanker Container ohne DOM-API bleibt fehlerfrei', () => {
  const input = makeInput({ value: '' });
  input._field = makeField({ withDom: false });
  input.closest = () => input._field;
  input.parentElement = input._field;
  wireBlurValidation(makeContainer([input]));
  input._listeners['input']();
  assert.doesNotThrow(() => input._listeners['blur']());
  assert.ok(input._field._classes.has('form-field--error'));
});

// R18: EIN UNBERUEHRTES PFLICHTFELD RUEGT NICHT. Im Dialog "Neuer Termin" stand
// "Dieses Feld ist erforderlich." am Titel, sobald der Fokus das leere Feld
// zum ersten Mal verliess - beim ersten Tab, beim Griff zum Datumswaehler.
test('wireBlurValidation: ein unberuehrtes leeres Feld bleibt beim Verlassen still', () => {
  const input = makeInput({ value: '' });
  wireBlurValidation(makeContainer([input]));
  input._listeners['blur']();
  assert.ok(!input._field._classes.has('form-field--error'), 'kein Fehlerrahmen');
  assert.equal(input._attrs['aria-invalid'], undefined, 'kein aria-invalid');
  assert.equal(input._field._children.length, 0, 'keine Meldung angelegt');
});

test('validateAll: beim Absenden ruegt auch das unberuehrte Feld - und danach jedes Verlassen', () => {
  const input = makeInput({ value: '' });
  input.matches = () => true;
  const container = makeContainer([input]);
  wireBlurValidation(container);
  assert.equal(validateAll(container), false);
  assert.ok(input._field._classes.has('form-field--error'), 'das Absenden meldet das leere Pflichtfeld');
  assert.equal(input._attrs['aria-invalid'], 'true');
  // Ein geruegtes Feld bleibt geruegt, wenn man es nur verlaesst.
  input._listeners['blur']();
  assert.ok(input._field._classes.has('form-field--error'));
  // Und die Eingabe entwarnt sofort.
  input.value = 'Zahnarzt';
  input._listeners['input']();
  assert.ok(!input._field._classes.has('form-field--error'));
  assert.ok(input._field._classes.has('form-field--valid'));
});

test('ein unberuehrtes Feld MIT Wert wird beim Verlassen weiter als gueltig markiert', () => {
  const input = makeInput({ value: 'Vorbelegt' });
  wireBlurValidation(makeContainer([input]));
  input._listeners['blur']();
  assert.ok(input._field._classes.has('form-field--valid'));
});

test('die Meldung zieht auf (expandIn), einmal je Erscheinen - nicht bei jedem Verlassen', () => {
  const seen = [];
  globalThis.__expandIn = (el) => seen.push(el);
  try {
    const input = makeInput({ value: '' });
    wireBlurValidation(makeContainer([input]));
    input._listeners['input']();
    input._listeners['blur']();
    assert.equal(seen.length, 1, 'beim Erscheinen zieht die Meldung auf');
    assert.equal(seen[0].className, 'form-field__error');
    input._listeners['blur']();
    assert.equal(seen.length, 1, 'eine stehende Meldung zieht nicht erneut auf');
    input.value = 'x';
    input._listeners['input']();
    input.value = '';
    input._listeners['input']();
    input._listeners['blur']();
    assert.equal(seen.length, 2, 'nach der Entwarnung erscheint sie wieder mit Bewegung');
  } finally {
    delete globalThis.__expandIn;
  }
});

// R18: EINE RUECKFRAGE OHNE ERKLAERTEXT HAT KEINEN RUMPF. Nach dem Anheben der
// Fusszeile blieben im Rumpf nur die Leerzeichen des Template-Literals - und
// 32px Polster zwischen zwei Haarlinien (Abmelden).
function makeBody({ children = [], text = '' } = {}) {
  const body = {
    children,
    textContent: text,
    emptied: 0,
    replaceChildren() { body.emptied += 1; body.textContent = ''; body.children = []; },
  };
  return body;
}

test('collapseEmptyBody: ein Rumpf aus Leerzeichen wird wirklich leer', () => {
  const body = makeBody({ text: '\n        \n      ' });
  const panel = { querySelector: (sel) => (sel === '.modal-panel__body' ? body : null) };
  assert.equal(collapseEmptyBody(panel), true);
  assert.equal(body.emptied, 1);
  assert.equal(body.textContent, '', ':empty greift nur ohne jeden Textknoten');
});

test('collapseEmptyBody: Text oder ein Kind bleiben stehen', () => {
  for (const body of [makeBody({ text: 'Erklaerung' }), makeBody({ children: [{}], text: '' })]) {
    const panel = { querySelector: () => body };
    assert.equal(collapseEmptyBody(panel), false);
    assert.equal(body.emptied, 0);
  }
  assert.equal(collapseEmptyBody({ querySelector: () => null }), false);
});

test('mountFooter leert den Rumpf nach dem Anheben, und das Stylesheet nimmt ihn aus dem Fluss', () => {
  const src = readFileSync(fileURLToPath(new URL('../public/components/modal/footer.ts', import.meta.url)), 'utf8');
  const fn = src.slice(src.indexOf('export function mountFooter'), src.indexOf('export function collapseEmptyBody'));
  assert.match(fn, /panel\.appendChild\(bodyFooter\);[\s\S]*collapseEmptyBody\(panel\);/,
    'erst anheben, dann pruefen - vorher ist die Fusszeile noch ein Kind des Rumpfs');

  const rules = [...eachRule(readFileSync(fileURLToPath(new URL('../public/styles/layout.css', import.meta.url)), 'utf8'))];
  const gone = rules.find((r) => r.selector === '.modal-panel__body:empty');
  assert.ok(gone, 'die Regel fuer den leeren Rumpf fehlt');
  assert.match(gone.body, /display:\s*none/);
  const line = rules.find((r) => /\.modal-panel__body:empty\s*~\s*\.modal-panel__footer/.test(r.selector));
  assert.ok(line, 'der Fuss unter einem leeren Rumpf gibt seine Linie ab');
  assert.match(line.body, /border-top:\s*none/);
  // Die Linie darf nicht von einer staerkeren Regel zurueckkommen: die Basis am
  // angehobenen Fuss ist (0,2,0), die Ausnahme muss darueber liegen.
  assert.ok((line.selector.match(/\.[\w-]+|:empty/g) ?? []).length >= 3, line.selector);
});

// --------------------------------------------------------
// btnSuccess
// --------------------------------------------------------

test('btnSuccess: fügt btn--success-Klasse hinzu', () => {
  global.setTimeout = () => {};
  const btn = makeBtn();
  btnSuccess(btn, 'Test');
  assert.ok(btn._classes.has('btn--success'));
  global.setTimeout = _origSetTimeout;
});

test('btnSuccess: setzt SVG-Checkmark als innerHTML', () => {
  global.setTimeout = () => {};
  const btn = makeBtn();
  btnSuccess(btn, 'Test');
  assert.ok(btn.innerHTML.includes('<svg'));
  assert.ok(btn.innerHTML.includes('polyline'));
  global.setTimeout = _origSetTimeout;
});

test('btnSuccess: stellt Label nach 700ms wieder her', () => {
  let capturedFn, capturedMs;
  global.setTimeout = (fn, ms) => { capturedFn = fn; capturedMs = ms; };
  const btn = makeBtn({ textContent: 'Speichern' });
  btnSuccess(btn, 'Speichern');
  assert.equal(capturedMs, 700);
  capturedFn();
  assert.ok(!btn._classes.has('btn--success'));
  assert.equal(btn.textContent, 'Speichern');
  global.setTimeout = _origSetTimeout;
});

test('btnSuccess: nutzt btn.textContent als Fallback wenn kein Label übergeben', () => {
  let capturedFn;
  global.setTimeout = (fn) => { capturedFn = fn; };
  const btn = makeBtn({ textContent: 'Automatisch' });
  btnSuccess(btn);
  capturedFn();
  assert.equal(btn.textContent, 'Automatisch');
  global.setTimeout = _origSetTimeout;
});

// --------------------------------------------------------
// btnError
// --------------------------------------------------------

test('btnError: fügt btn--shaking-Klasse hinzu', () => {
  const btn = makeBtn();
  btnError(btn);
  assert.ok(btn._classes.has('btn--shaking'));
});

test('btnError: entfernt btn--shaking nach animationend', () => {
  const btn = makeBtn();
  btnError(btn);
  btn._listeners['animationend']();
  assert.ok(!btn._classes.has('btn--shaking'));
});

test('btnError: entfernt btn--shaking zuerst um Animation-Restart zu erzwingen', () => {
  const order = [];
  const btn = makeBtn();
  const origAdd = btn.classList.add.bind(btn);
  const origRemove = btn.classList.remove.bind(btn);
  btn.classList.remove = (cls) => { order.push(`remove:${cls}`); origRemove(cls); };
  btn.classList.add    = (cls) => { order.push(`add:${cls}`);    origAdd(cls); };
  btnError(btn);
  assert.equal(order[0], 'remove:btn--shaking');
  assert.equal(order[1], 'add:btn--shaking');
});

// --------------------------------------------------------
// Panel-Overflow (#805)
// --------------------------------------------------------

/* Das .modal-panel darf keine Scroll-Box haben.
 *
 * `overflow: hidden` erzeugt eine - unsichtbar fuer den Nutzer (keine
 * Scrollbar), aber programmatisch scrollbar. Chrome ruft beim Fokussieren
 * eines <select> scrollIntoView auf ALLEN Vorfahren auf und schob das Panel
 * dabei um 507px hoch: Kopfzeile und Schliessen-X verliessen das Sichtfeld,
 * ohne Weg zurueck. Ausloeser war ein .sr-only-Input (position:absolute im
 * Fluss), das dem overflow:auto des Bodys entkommt.
 *
 * `overflow: clip` ist visuell deckungsgleich, erzeugt aber gar keine
 * Scroll-Box. Gescrollt wird strukturell nur im Body.
 *
 * Der Guard prueft beide Enden der Zusage - sonst faellt nicht auf, wenn
 * jemand die Regel spaeter im selben Stylesheet auf hidden zuruecksetzt. */
const layoutCss = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');

// The focus restore moved to components/dialog-focus.ts (phase 4, B3); _doClose()
// stays in modal.js. The readers below look at both.
function modalAndFocusSource() {
  return [...appSources({ dirs: ['components/modal'] }), 'components/dialog-focus.ts']
    .map((file) => readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8'))
    .join('\n');
}

function overflowValuesOf(css, selector) {
  const out = [];
  for (const rule of eachRule(css)) {
    if (!rule.selector.split(',').map((s) => s.trim()).includes(selector)) continue;
    const m = rule.body.match(/(?:^|;)\s*overflow\s*:\s*([^;]+)/);
    if (m) out.push(m[1].trim());
  }
  return out;
}

test('#805: .modal-panel bekommt overflow:clip, nie hidden', () => {
  const werte = overflowValuesOf(layoutCss, '.modal-panel');
  assert.ok(werte.length > 0, '.modal-panel setzt gar kein overflow - die Zusage steht nirgends');
  assert.ok(
    werte.every((v) => v === 'clip'),
    `.modal-panel muss overflow:clip tragen, gefunden: ${werte.join(', ')}. `
    + 'hidden macht das Panel programmatisch scrollbar und schiebt das Schliessen-X aus dem Bild (#805).',
  );
});

test('#805: der Modal-Body bleibt der scrollende Container', () => {
  const rule = [...eachRule(layoutCss)].find((r) => r.selector.trim() === '.modal-panel__body');
  assert.ok(rule, '.modal-panel__body fehlt');
  assert.match(
    rule.body, /overflow-y\s*:\s*auto/,
    '.modal-panel__body muss overflow-y:auto behalten - nimmt man ihm das Scrollen, '
    + 'ist langer Modal-Inhalt hinter dem clip des Panels unerreichbar.',
  );
});

/* Zweite Runde zu #805: der erste Fix sass nur am Panel und hat den Fehler
 * damit bloss eine Ebene hoeher geschoben.
 *
 * Ab 768px trug .modal-panel kein position:relative - das stand allein in der
 * Mobile-Media-Query. In der Rolle des Containing Blocks hielt es sich dort nur
 * durch den transform-Endwert seiner Einfahr-Animation, und den nimmt
 * `prefers-reduced-motion: reduce` weg. Dann faengt das .sr-only-Input am
 * fixed .modal-overlay an, dessen `overflow: hidden` dieselbe unsichtbare
 * Scroll-Box ist: gemessen 1259px Scroll-Hoehe bei 700px Sichtfeld, das Panel
 * liess sich um 507px hochschieben, Kopfzeile und Schliessen-X weg.
 *
 * Beide Enden gehoeren gehalten: dem Overlay die Scroll-Box nehmen UND das
 * Panel breakpoint-unabhaengig zum Containing Block machen. Eine Zusage, die an
 * einer Animation haengt, ist keine. */

test('#805: .modal-overlay bekommt overflow:clip, nie hidden', () => {
  const werte = overflowValuesOf(layoutCss, '.modal-overlay');
  assert.ok(werte.length > 0, '.modal-overlay setzt gar kein overflow - die Zusage steht nirgends');
  assert.ok(
    werte.every((v) => v === 'clip'),
    `.modal-overlay muss overflow:clip tragen, gefunden: ${werte.join(', ')}. `
    + 'hidden macht das Overlay programmatisch scrollbar und schiebt das ganze Panel '
    + 'samt Schliessen-X aus dem Bild (#805).',
  );
});

test('#805: .modal-panel ist auf jeder Breite der Containing Block', () => {
  const regeln = [...eachRule(layoutCss)]
    .filter((r) => r.selector.split(',').map((s) => s.trim()).includes('.modal-panel'))
    .filter((r) => /(?:^|;)\s*position\s*:\s*relative/.test(r.body));
  assert.ok(
    regeln.some((r) => r.at.length === 0),
    '.modal-panel braucht position:relative in der BASISREGEL, nicht nur in einer '
    + `Media-Query (gefunden in: ${regeln.map((r) => r.at.join(' ') || 'Basis').join(' | ') || 'keiner Regel'}). `
    + 'Sonst haengen absolut positionierte Nachfahren am .modal-overlay statt am Panel (#805).',
  );
});


// --------------------------------------------------------
// Focus-Restore, wenn der Ausloeser ausgetauscht wurde
// --------------------------------------------------------

/* WARUM VERHALTENSTESTS UND KEIN QUELLTEXT-GUARD: der Fehler steckt nicht in
 * der Schreibweise, sondern in der FRAGE, welches Element am Ende den Fokus
 * bekommt. Ein Guard auf „prueft isConnected" bliebe gruen, wenn die Pruefung
 * da stuende und der Rueckfall trotzdem `document.body` traefe - und genau das
 * war der Befund: `.focus()` auf einem abgehaengten Knoten ist ein No-op, ohne
 * Fehler und ohne Spur. Die Sonden messen deshalb das ERGEBNIS.
 *
 * Gemessen wird `rememberFocus()` + `focusRestoreTarget()` und nicht der volle
 * Weg oeffnen-austauschen-schliessen: der braeuchte ein echtes DOM samt
 * HTML-Parser fuer `insertAdjacentHTML`, und das Projekt haelt sich bewusst
 * frei von jsdom. Die Entscheidung liegt vollstaendig in diesen beiden
 * Funktionen; dass `_doClose` sie benutzt und danach nachfasst, halten die
 * letzten beiden Sonden fest.
 *
 * Die Mechanik des Nachfassens ist ausserhalb dieser Suite im Browser gemessen
 * worden (Chrome 152, Puppeteer gegen eine statische Nachbau-Seite): ohne sie
 * landet der Fokus nach `closeModal(); renderGrid();` auf BODY, mit ihr auf dem
 * neu gebauten Knoten.
 *
 * ZWEI GEGENPROBEN, beide durch TOT STELLEN statt Loeschen - ein entfernter
 * Codeblock haette nur einen ReferenceError geworfen und nichts bewiesen. Die
 * Zahlen stehen bei den jeweiligen Sonden.
 */

/**
 * Element-Attrappe: was `rememberFocus()` liest - plus die Attribute.
 *
 * `attrs` beginnt LEER, seit der Review zu #1069 zeigte, dass die Seitenwurzel
 * nicht ueberall fokussierbar ist: eine Attrappe, die ein tabindex immer zu
 * haben scheint, kann den Fall nie sehen - wie das `<main>` der Auth-Seiten.
 */
/**
 * @param {string} tag
 * @param {{ id?: string, cls?: string | null, data?: Record<string, string | undefined>, connected?: boolean, attrs?: Record<string, string>, row?: string | null }} [opts]
 */
function makeNode(tag, { id = '', cls = null, data = {}, connected = true, attrs = {}, row = null } = {}) {
  /** @type {Record<string, string>} */
  const attrMap = { ...attrs };
  return {
    tagName: tag.toUpperCase(), id, isConnected: connected, dataset: { ...data },
    _attrs: attrMap,
    getAttribute(/** @type {string} */ name) { return name === 'class' ? cls : (this._attrs[name] ?? null); },
    // Der Zeilen-Vorfahre: bei Listenzeilen traegt er die Identitaet, nicht der
    // Knopf. `row` ist dessen data-id, oder null wenn es keinen gibt.
    closest: (sel) => (sel === '[data-id]' && row !== null ? { dataset: { id: row } } : null),
    hasAttribute(n) { return n in this._attrs; },
    setAttribute(n, v) { this._attrs[n] = String(v); },    focus() { this._focused = true; },
  };
}

/** Bestueckt die Suchwege von `document` fuer die Dauer eines Falls. */
function withDom({ byId = {}, byTag = {} }, fn) {
  const vorherId  = global.document.getElementById;
  const vorherTag = global.document.getElementsByTagName;
  global.document.getElementById = (id) => byId[id] ?? null;
  global.document.getElementsByTagName = (tag) => byTag[tag] ?? [];
  try { return fn(); } finally {
    global.document.getElementById = vorherId;
    global.document.getElementsByTagName = vorherTag;
  }
}

test('der Fokus geht auf den Ausloeser zurueck, solange er im Dokument haengt', () => {
  const knopf = makeNode('button', { id: 'budget-manage-categories' });
  withDom({}, () => {
    assert.equal(focusRestoreTarget(rememberFocus(knopf)), knopf,
      'ein lebender Ausloeser bleibt das Ziel - der Rueckfall darf den Normalfall nicht umleiten');
  });
});

/* Der urspruenglich gemeldete Fall: `#budget-manage-categories` liegt in
 * `#budget-body`, genau dem Bereich, den `renderBody()` austauscht. */
test('ein ausgetauschter Ausloeser wird ueber seine id wiedergefunden', () => {
  const alt = makeNode('button', { id: 'budget-manage-categories', connected: false });
  const neu = makeNode('button', { id: 'budget-manage-categories' });
  withDom({ byId: { 'budget-manage-categories': neu, 'main-content': makeNode('main', { id: 'main-content' }) } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), neu,
      'steht unter derselben id ein lebendes Element, gehoert ihm der Fokus');
  });
});

/* DER HAEUFIGE FALL, und er hat keine id. Eine Notizkarte heisst
 * `.note-card[data-id="42"]`, eine Mahlzeit-Zelle traegt `data-action`,
 * `data-date` und `data-type`. Bei 83 Modal-Oeffnungen im Projekt ist die
 * Listenzeile der typische Ausloeser, nicht der Toolbar-Knopf mit id. */
test('eine Listenzeile ohne id wird ueber ihre data-Attribute wiedergefunden', () => {
  const alt = makeNode('button', { cls: 'note-card', data: { id: '42' }, connected: false });
  const neu = makeNode('button', { cls: 'note-card', data: { id: '42' } });
  const fremd = makeNode('button', { cls: 'note-card', data: { id: '43' } });
  withDom({ byTag: { BUTTON: [fremd, neu] }, byId: { 'main-content': makeNode('main', { id: 'main-content' }) } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), neu,
      'die neu gebaute Zeile mit denselben data-Werten muss den Fokus bekommen, nicht die Nachbarzeile');
  });
});

test('eine andere Klasse gilt nicht als dieselbe Zeile', () => {
  const alt = makeNode('button', { cls: 'note-card', data: { id: '42' }, connected: false });
  const andere = makeNode('button', { cls: 'task-row', data: { id: '42' } });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [andere] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), wurzel,
      'gleiche data-id in einer anderen Liste ist ein anderes Element - lieber die Wurzel als das falsche Ziel');
  });
});

/* Ohne data-Attribute wird NICHT geraten: Tag und Klasse allein treffen
 * irgendeinen Knopf derselben Sorte. Ein falsches Fokusziel ist schlimmer als
 * keines - es setzt den Nutzer an eine Stelle, die er nicht gewaehlt hat. */
test('ohne id und ohne data-Attribute wird nicht geraten, sondern die Wurzel genommen', () => {
  const alt = makeNode('button', { cls: 'btn btn--ghost', connected: false });
  const gleichartig = makeNode('button', { cls: 'btn btn--ghost' });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [gleichartig] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), wurzel,
      'ein gleich aussehender Knopf ist nicht derselbe Knopf');
  });
});

test('verschwundener Ausloeser ohne Ersatz landet auf der Seitenwurzel', () => {
  const alt = makeNode('button', { id: 'contacts-manage-cats', connected: false });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), wurzel,
      'findet die Suche nichts, bleibt die Seitenwurzel - document.body ist kein Fokusziel');
  });
});

/* Anmelde- und Setup-Seiten laufen ohne die App-Shell, es gibt dort kein
 * `#main-content`. Dann ohne Ziel schliessen statt zu werfen. */
test('ohne Seitenwurzel liefert der Rueckfall null statt zu werfen', () => {
  const alt = makeNode('button', { id: 'setup-btn', connected: false });
  withDom({}, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), null,
      'ausserhalb der App-Shell gibt es keine Wurzel');
  });
});

test('ohne gemerkten Ausloeser bleibt es bei null', () => {
  withDom({ byId: { 'main-content': makeNode('main', { id: 'main-content' }) } }, () => {
    assert.equal(focusRestoreTarget(null), null, 'nie ein Ausloeser gemerkt, also nichts zurueckzugeben');
    assert.equal(rememberFocus(null), null, 'und kein Merkzettel fuer nichts');
  });
});

test('ein ausgetauschter Popover-Ausloeser ohne id/data-* wird ueber popovertarget wiedergefunden (#3736)', () => {
  const cls = 'row-action row-action--more task-card__inline-action popover-menu__trigger';
  const alt = makeNode('button', { cls, attrs: { popovertarget: 'task-menu-42' }, connected: false });
  const neu = makeNode('button', { cls, attrs: { popovertarget: 'task-menu-42' } });
  const fremd = makeNode('button', { cls, attrs: { popovertarget: 'task-menu-43' } });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [fremd, neu] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), neu,
      'die neu gerenderte Zeile traegt denselben popovertarget-Wert');
  });
});

test('ein verschwundener Popover-Ausloeser faellt auf die Seitenwurzel zurueck (#3736)', () => {
  const cls = 'row-action row-action--more popover-menu__trigger';
  const alt = makeNode('button', { cls, attrs: { popovertarget: 'task-menu-42' }, connected: false });
  const fremd = makeNode('button', { cls, attrs: { popovertarget: 'task-menu-43' } });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [fremd] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), wurzel,
      'ist die Zeile weg (archiviert/geloescht/gefiltert), landet der Fokus auf main-content');
  });
});

test('bei zwei Popover-Ausloesern entscheidet die Klasse, Mehrdeutigkeit faellt zurueck (#3736)', () => {
  const wurzel = makeNode('main', { id: 'main-content' });
  const alt = makeNode('button', { cls: 'trigger--desktop', attrs: { popovertarget: 'group-menu' }, connected: false });
  const desktop = makeNode('button', { cls: 'trigger--desktop', attrs: { popovertarget: 'group-menu' } });
  const phone = makeNode('button', { cls: 'trigger--phone', attrs: { popovertarget: 'group-menu' } });
  withDom({ byTag: { BUTTON: [phone, desktop] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), desktop,
      'unterscheidbare Responsive-Trigger treffen den richtigen');
  });

  const gleichA = makeNode('button', { cls: 'trigger--desktop', attrs: { popovertarget: 'group-menu' } });
  const gleichB = makeNode('button', { cls: 'trigger--desktop', attrs: { popovertarget: 'group-menu' } });
  withDom({ byTag: { BUTTON: [gleichA, gleichB] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), wurzel,
      'zwei identische Kandidaten sind mehrdeutig - dann die Wurzel');
  });
});

/* `document.body` traegt kein `focus`, taucht aber als `activeElement` auf,
 * sobald vorher schon Fokus verloren ging. Ein Merkzettel darauf haette den
 * Wiederfinder auf BODY losgeschickt. */
test('ein Knoten ohne focus() bekommt keinen Merkzettel', () => {
  assert.equal(rememberFocus({ tagName: 'DIV' }), null, 'ohne focus() ist es kein Fokusziel');
});

/* `document.body` ERBT `focus()` von HTMLElement - eine Attrappe ohne die
 * Methode prueft die Ablehnung deshalb gar nicht (genau dieser Fehler stand
 * hier, Review zu #1070). Der Merker auf `body` waere toedlich: `isConnected`
 * immer wahr, der Fokus schon darauf, also braeche jedes Nachfassen sofort ab. */
test('document.body bekommt keinen Merkzettel, obwohl es focus() hat', () => {
  const body = { tagName: 'BODY', focus() {}, id: '', dataset: {}, isConnected: true };
  assert.equal(rememberFocus(body), null,
    'body ist kein Fokusziel, sondern das Fehlen eines - als Merker schaltet es das '
    + 'Nachfassen fuer diesen Schliessvorgang dauerhaft ab');
});

/* GEGENPROBE 1 (durchgefuehrt): in `focusRestoreTarget` ein `return memo.el;`
 * vor die `isConnected`-Weiche, die Funktion also auf das alte Verhalten
 * zurueckgenommen. Gemessen 6 von 30 rot - alle Wiederfinde-Sonden, waehrend
 * der Normalfall gruen blieb (richtig: den deckt das alte Verhalten mit ab). */

/* DIE VERDRAHTUNG. Die Sonden oben pruefen die Entscheidung; diese halten fest,
 * dass `_doClose` sie stellt und danach nachfasst. Ohne sie bliebe die Suite
 * gruen, waehrend der Schliesspfad weiter direkt auf dem gemerkten Zeiger
 * fokussiert - die Funktionen waeren geprueft und ungenutzt.
 *
 * GEGENPROBE 2 (durchgefuehrt): `_doClose` fokussiert wieder direkt und das
 * Nachfassen wird nicht gerufen, beide Funktionen bleiben vollstaendig stehen.
 * Gemessen 2 von 30 rot - genau diese beiden Sonden. */
test('_doClose fokussiert das Ergebnis des Rueckfalls, nicht den gemerkten Zeiger', () => {
  const src = modalAndFocusSource();
  const doClose = src.match(/function _doClose\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(doClose, '_doClose nicht gefunden');
  assert.match(doClose, /focusRestoreTarget\(merkzettel\)/,
    '_doClose muss das Fokusziel ueber focusRestoreTarget() bestimmen');
  assert.doesNotMatch(doClose, /previouslyFocused\.focus\(/,
    '_doClose darf nicht mehr direkt auf dem gemerkten Zeiger fokussieren - '
    + 'genau dieser Aufruf ist auf einem abgehaengten Knoten ein stiller No-op');
});

test('_doClose fasst nach, und das Nachfassen behaelt seine Wachen', () => {
  const src = modalAndFocusSource();
  const doClose = src.match(/function _doClose\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(doClose, /holdRestore\(merkzettel(?: as FocusMemo)?, gesetzt\)/,
    '_doClose muss nachfassen - und zwar auf dem TATSAECHLICH gesetzten Ziel');
  assert.match(doClose, /focusWithFallback\(restoreTarget\)/,
    'nimmt der Ersatz den Fokus nicht an, muss _doClose auf die Wurzel ausweichen');
  const halten = src.match(/export function holdRestore\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(halten, /_refocusIfDropped\(memo, ziel\)/,
    'holdRestore() (dialog-focus.ts) ist das Nachfassen von _doClose');

  // Die Wachen sitzen in `_tryRefocus`, das sich beide Wege teilen: das
  // automatische Nachfassen und der oeffentliche `refocusAfterRender()`. Eine
  // zweite Kopie waere die Stelle, an der sie auseinanderlaufen.
  const wachen = src.match(/function _tryRefocus\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(wachen, '_tryRefocus nicht gefunden');
  assert.match(wachen, /ziel\.isConnected && document\.activeElement === ziel && !istRueckfall/,
    'nicht die ANWESENHEIT des Ziels beendet den Lauf, sondern sein FOKUSBESITZ - eine Zeile auf '
    + '`display: none` haengt weiter im Dokument und haelt trotzdem keinen Fokus');
  assert.match(wachen, /document\.activeElement === document\.body/,
    'hat die Seite selbst etwas fokussiert, ist ihre Wahl die bessere');
  assert.match(wachen, /if \(_dialogOpen\(\)\) return;/,
    'sonst risse das Nachfassen den Fokus aus einem Modal, das in derselben Geste aufgegangen ist');
  assert.doesNotMatch(wachen, /ersatz === ziel\) return|\|\| ersatz === ziel/,
    'ein Abbruch bei "derselbe Ersatz" verfehlt den Fall, der hierher fuehrt: das Ziel haelt den '
    + 'Fokus nicht, ist aber noch verbunden - dann gibt focusRestoreTarget es unveraendert zurueck, '
    + 'und der Rueckfall auf die Wurzel wuerde nie erreicht');
  assert.match(wachen, /_fokussiereMitRueckfall\(ersatz\)/,
    'der Versuch muss durch die Wirkungspruefung mit Rueckfall laufen');

  const oeffentlich = src.match(/export function refocusAfterRender\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(oeffentlich, /_tryRefocus\(/,
    'der oeffentliche Griff muss durch dieselben Wachen wie das automatische Nachfassen');

  // Die Wirkungspruefung ist der Kern: `.focus()` meldet nicht, ob es griff.
  const fok = src.match(/function _fokussiere\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(fok, /return document\.activeElement === el;/,
    '_fokussiere muss zurueckmelden, OB der Fokus angekommen ist - ein disabled oder '
    + 'ausgeblendeter Ersatz nimmt ihn nicht an, und genau das ist der stille Ausfall');
});

test('ein vorhandenes tabindex wird nicht ueberschrieben', () => {
  const alt = makeNode('button', { id: 'irgendwas', connected: false });
  const wurzel = makeNode('main', { id: 'main-content', attrs: { tabindex: '0' } });
  withDom({ byId: { 'main-content': wurzel } }, () => {
    focusRestoreTarget(rememberFocus(alt));
    assert.equal(wurzel._attrs.tabindex, '0',
      'eine Seite, die ihrer Wurzel bewusst ein anderes tabindex gibt, behaelt es');
  });
});

/* ZWEITER REVIEW-BEFUND ZU #1069: der Ausloeser KANN die Seitenwurzel sein.
 *
 * Ein Dialog, der geoeffnet wird, waehrend der Fokus auf `#main-content` liegt
 * (Tastenkuerzel, programmatisches Oeffnen), merkt sich die Wurzel als
 * Ausloeser. Beim Schliessen findet die id-Suche dann die NEUE Wurzel und gab
 * sie direkt zurueck - am Fokussierbar-Machen vorbei. Auf einer Auth-Seite ist
 * das wieder ein `<main>` ohne tabindex und `.focus()` wieder ein No-op.
 */
test('auch ein Ersatz, der selbst die Seitenwurzel ist, wird fokussierbar gemacht', () => {
  const alt = makeNode('main', { id: 'main-content', connected: false });
  const neueWurzel = makeNode('main', { id: 'main-content' });        // Auth-Seite: kein tabindex
  withDom({ byId: { 'main-content': neueWurzel } }, () => {
    const ziel = focusRestoreTarget(rememberFocus(alt));
    assert.equal(ziel, neueWurzel, 'die neue Wurzel ist das Ziel');
    assert.equal(ziel.hasAttribute('tabindex'), true,
      'die id-Suche darf nicht am Fokussierbar-Machen vorbeifuehren - sonst ist `.focus()` '
      + 'auf der Auth-Seite wieder ein stiller No-op');
  });
});

/* REVIEW-BEFUND ZU #1070: bei Listenzeilen traegt der Knopf keine Identitaet.
 *
 * `<div class="list-row" data-id="42"><button class="list-row__main"
 * data-action="open-detail">` - so bauen inventory und pantry ihre Zeilen. Tag,
 * Klasse und `data-action` sind bei JEDER Zeile gleich; nur der Vorfahre
 * unterscheidet sie. Ohne den Anker gewann der erste Treffer, und der Fokus
 * landete nach dem Speichern zuverlaessig auf Zeile eins statt auf der Zeile,
 * aus der der Dialog kam.
 */
test('eine Zeile wird ueber ihren Vorfahren unterschieden, nicht ueber den Knopf allein', () => {
  const opts = { cls: 'list-row__main', data: { action: 'open-detail' } };
  const alt   = makeNode('button', { ...opts, row: '42', connected: false });
  const zeile1 = makeNode('button', { ...opts, row: '7' });
  const zeile42 = makeNode('button', { ...opts, row: '42' });
  withDom({ byTag: { BUTTON: [zeile1, zeile42] }, byId: { 'main-content': makeNode('main', { id: 'main-content' }) } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), zeile42,
      'der Fokus gehoert der Zeile, aus der der Dialog kam - nicht der ersten der Liste');
  });
});

/* Bleiben mehrere Kandidaten, ist keiner nachweislich der gesuchte. Dann ist
 * die Wurzel die ehrlichere Antwort: ein falsches Fokusziel setzt den Nutzer an
 * eine Stelle, die er nicht gewaehlt hat. */
test('mehrdeutige Treffer werden abgelehnt statt geraten', () => {
  const opts = { cls: 'list-row__main', data: { action: 'open-detail' } };
  const alt = makeNode('button', { ...opts, connected: false });   // kein row-Anker
  const a = makeNode('button', opts);
  const b = makeNode('button', opts);
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [a, b] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), wurzel,
      'zwei gleich aussehende Zeilen: lieber die Wurzel als die falsche');
  });
});

/* REVIEW ZU #1070, RUNDE 5. Zwei Faelle, in denen `.focus()` wieder still
 * fehlschlaegt oder ein Fokus an falscher Stelle haengen bleibt.
 */

/* Ein neu gebauter Knopf kann DEAKTIVIERT sein - in rewards wird der
 * Einloesen-Knopf es, sobald die Punkte nicht mehr reichen. Er ist dann der
 * eindeutige Treffer und nimmt den Fokus trotzdem nicht an. Ohne Rueckmeldung
 * bliebe der Fokus auf `body`, und die Wache `ziel.isConnected` haette jeden
 * weiteren Versuch abgewiesen. */
test('_fokussiere meldet, ob der Fokus wirklich angekommen ist', () => {
  const src = modalAndFocusSource();
  const fok = src.match(/function _fokussiere\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(fok, '_fokussiere nicht gefunden');
  assert.match(fok, /return document\.activeElement === el;/,
    '`.focus()` meldet nichts - erst der Vergleich mit activeElement zeigt, ob es griff');
  const mit = src.match(/function _fokussiereMitRueckfall\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(mit, '_fokussiereMitRueckfall nicht gefunden');
  assert.match(mit, /PAGE_ROOT_ID/,
    'griff der Fokus nicht, muss auf die Seitenwurzel ausgewichen werden - sonst bleibt er auf body');
});

/* Ein Loader, der den Ausloeser sofort gegen ein Skelett tauscht und ihn erst
 * nach der Abfrage neu baut, laesst den Frame-Lauf auf der Wurzel landen. Ohne
 * die Ausnahme fuer den eigenen Rueckfall haetten `isConnected` und
 * `activeElement` danach jeden weiteren Versuch abgewiesen. */
test('ein Fokus auf der Seitenwurzel darf spaeter vom echten Ziel abgeloest werden', () => {
  const src = modalAndFocusSource();
  const wachen = src.match(/function _tryRefocus\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(wachen, /const istRueckfall = ziel\.id === PAGE_ROOT_ID;/,
    'der eigene Rueckfall muss als solcher erkannt werden');
  assert.match(wachen, /document\.activeElement === document\.body \|\| document\.activeElement === ziel/,
    'liegt der Fokus auf dem Ziel selbst, gilt das als "noch niemand hat gewaehlt" - sonst bliebe '
    + 'er am Rueckfall haengen, obwohl der Knopf laengst wieder da ist');
});

/* Ein Knoten kann im Dokument haengen und trotzdem unbedienbar sein: der
 * Loesch-Weg der Aufgaben setzt die Zeile auf `display: none`, statt sie zu
 * entfernen. Der Fokus faellt dabei auf `body`, der Knoten bleibt verbunden -
 * eine Wache auf `isConnected` allein haette hier abgebrochen (Review zu #1070).
 */
test('ein verbundenes, aber unbedienbares Ziel beendet den Lauf nicht', () => {
  const src = modalAndFocusSource();
  const wachen = src.match(/function _tryRefocus\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.doesNotMatch(wachen, /if \(ziel\.isConnected\)\s*return;/,
    'die Anwesenheit allein darf den Lauf nicht beenden - sie sagt nichts darueber, '
    + 'ob das Ziel den Fokus auch haelt');
  assert.match(wachen, /document\.activeElement === ziel/,
    'geprueft gehoert der Fokusbesitz');
});

/* REVIEW ZU #1070: nicht jedes data-Feld traegt Identitaet.
 *
 * Der Umbenennen-Knopf einer Teilaufgabe fuehrt `data-action` und `data-id` -
 * aber auch `data-title`, und genau das aendert sich beim Umbenennen. Ein
 * Vergleich auf Gleichheit ALLER Felder findet den neu gebauten Knopf danach
 * nie wieder und faellt auf die Wurzel zurueck: die Funktion waere in genau dem
 * Fall unwirksam, fuer den sie gebaut ist.
 */
test('ein geaendertes Nutzlast-Feld verhindert das Wiederfinden nicht', () => {
  const gemeinsam = { cls: 'subtask-item__action' };
  const alt = makeNode('button', { ...gemeinsam, data: { action: 'rename-subtask', id: '7', title: 'Alt' }, connected: false });
  const neu = makeNode('button', { ...gemeinsam, data: { action: 'rename-subtask', id: '7', title: 'Neu' } });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [neu] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), neu,
      'die Identitaet steht in action und id - ein geaenderter Titel darf den Knopf nicht verstecken');
  });
});

/* Der zweite Anlauf besteht weiter auf Eindeutigkeit: zwei Teilaufgaben mit
 * derselben action, aber verschiedenen ids bleiben unterscheidbar, und wo die
 * identitaetstragenden Felder selbst mehrdeutig sind, wird nichts geraten. */
test('der zweite Anlauf raet nicht - Mehrdeutigkeit bleibt Mehrdeutigkeit', () => {
  const gemeinsam = { cls: 'subtask-item__action' };
  const alt = makeNode('button', { ...gemeinsam, data: { action: 'rename-subtask', title: 'Alt' }, connected: false });
  const a = makeNode('button', { ...gemeinsam, data: { action: 'rename-subtask', title: 'X' } });
  const b = makeNode('button', { ...gemeinsam, data: { action: 'rename-subtask', title: 'Y' } });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [a, b] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), wurzel,
      'ohne unterscheidende id bleiben zwei Kandidaten - dann die Wurzel statt der falschen');
  });
});

/* DER MERKER GILT FUER SEINEN VORGANG, NICHT FUER EINEN AUFRUF.
 *
 * Ein Schliessvorgang kann mehrfach neu aufbauen - das Loeschen eines
 * Budget-Plans rendert sofort und noch einmal, wenn jemand den
 * Toast-Rueckgaengig drueckt. Beide Male ist derselbe Knopf gemeint. Ein
 * Merker, der beim ersten Gebrauch verfaellt, macht den zweiten Weg wirkungslos
 * (Review zu #1070, nachdem ein frueherer Anlauf genau das eingebaut hatte).
 *
 * Gegen den anderen Fehler - der Merker wirkt weiter, wo diese Schicht gar
 * nicht geschlossen hat - hilft nicht der Verbrauch, sondern das gezielte
 * Verwerfen: `closeDetailView()` kehrt im Popover-Zweig frueh zurueck und ruft
 * dafuer `forgetRestore()`.
 */
test('refocusAfterRender behaelt seinen Merker fuer weitere Neuaufbauten', () => {
  const src = modalAndFocusSource();
  const fn = src.match(/export function refocusAfterRender\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(fn, 'refocusAfterRender nicht gefunden');
  assert.doesNotMatch(fn, /_lastRestore = null/,
    'der Merker darf beim Gebrauch NICHT verfallen - ein Vorgang kann mehrfach neu aufbauen, '
    + 'und der zweite Weg (Toast-Rueckgaengig) meint denselben Knopf');
  assert.match(src, /export function forgetRestore\(\)/,
    'zum Verwerfen braucht es einen eigenen Griff fuer alle, die an dieser Schicht vorbei schliessen');
});

/* DAS POPOVER GIBT DEN FOKUS UEBER DENSELBEN MERKER ZURUECK WIE EIN MODAL (#1083).
 *
 * Bis hierher verwarf `closeDetailView()` im Popover-Zweig nur den fremden
 * Merker. Der Fokus fiel mit dem entfernten Popover auf `body`, und ein
 * `refocusAfterRender()` nach dem Neuaufbau - etwa nach dem Zuruecksetzen eines
 * ICS-Termins, der das Raster neu zeichnet - hatte nichts, worauf es sich
 * beziehen konnte. Gemessen am ERGEBNIS, nicht an der Schreibweise.
 */
test('der Merker aus dem Popover traegt auch den Neuaufbau danach (#1083)', () => {
  const vorher = { active: global.document.activeElement, body: global.document.body };
  global.document.body = makeNode('body');
  const fokussierbar = (n) => { n.focus = () => { global.document.activeElement = n; }; return n; };
  const wurzel = fokussierbar(makeNode('main', { id: 'main-content' }));
  const anker = fokussierbar(makeNode('div', { cls: 'calendar-chip', data: { eventId: '7' } }));
  try {
    const merker = rememberFocus(anker);
    withDom({ byId: { 'main-content': wurzel } }, () => {
      global.document.activeElement = global.document.body;
      assert.equal(restoreFocusAfterClose(merker), anker,
        'haengt der Ausloeser noch, bekommt er den Fokus selbst');
      assert.equal(global.document.activeElement, anker);
    });

    // Die Seite zeichnet das Raster neu: der alte Chip ist weg, ein gleicher steht da.
    anker.isConnected = false;
    const neu = fokussierbar(makeNode('div', { cls: 'calendar-chip', data: { eventId: '7' } }));
    withDom({ byTag: { DIV: [neu] }, byId: { 'main-content': wurzel } }, () => {
      global.document.activeElement = global.document.body;
      refocusAfterRender();
      assert.equal(global.document.activeElement, neu,
        'ohne den Merker aus dem Popover bliebe der Fokus nach dem Neuaufbau auf body');
    });

    assert.equal(restoreFocusAfterClose(null), null, 'ohne Merker gibt es nichts zurueckzugeben');
  } finally {
    forgetRestore();
    global.document.activeElement = vorher.active;
    global.document.body = vorher.body;
  }
});

/* DER NEUAUFBAU OHNE SCHLIESSEN (#1083). Das Loeschen im Kalender rendert nach
 * dem Undo-Fenster erneut, ausserhalb jedes Handlers. Gemessen in der Agenda fiel
 * der Fokus dabei von der Zeile, auf die der Nutzer inzwischen gewechselt war,
 * auf BODY - und der Merker des Popovers zeigte auf die geloeschte Zeile. Hier
 * zaehlt, was DIREKT VOR dem Neuaufbau den Fokus hielt. Gemessen am Ergebnis. */
test('renderKeepingFocus traegt den Fokus ueber einen Neuaufbau ohne Schliessen (#1083)', () => {
  const vorher = { active: global.document.activeElement, body: global.document.body };
  global.document.body = makeNode('body');
  const fokussierbar = (n) => { n.focus = () => { global.document.activeElement = n; }; return n; };
  const wurzel = fokussierbar(makeNode('main', { id: 'main-content' }));
  const zeile = (id) => fokussierbar(makeNode('div', { cls: 'list-row', data: { id } }));
  // Der Neuaufbau haengt das fokussierte Element ab; der Fokus faellt auf body.
  const tauscheAus = (el) => () => { el.isConnected = false; global.document.activeElement = global.document.body; };
  try {
    const alt = zeile('15');
    const neu = zeile('15');
    global.document.activeElement = alt;
    withDom({ byTag: { DIV: [zeile('16'), neu] }, byId: { 'main-content': wurzel } }, () => {
      assert.equal(renderKeepingFocus(tauscheAus(alt)), neu,
        'die neu gebaute Zeile mit denselben data-Werten bekommt den Fokus, nicht die Nachbarzeile');
      assert.equal(global.document.activeElement, neu);
    });

    const ohneErsatz = zeile('9');
    global.document.activeElement = ohneErsatz;
    withDom({ byId: { 'main-content': wurzel } }, () => {
      renderKeepingFocus(tauscheAus(ohneErsatz));
      assert.equal(global.document.activeElement, wurzel, 'ohne Ersatz die Seitenwurzel, nie body');
    });

    const eigeneWahl = fokussierbar(makeNode('button', { id: 'cal-today' }));
    const weg = zeile('15');
    global.document.activeElement = weg;
    withDom({ byTag: { DIV: [neu] }, byId: { 'main-content': wurzel } }, () => {
      assert.equal(renderKeepingFocus(() => { weg.isConnected = false; eigeneWahl.focus(); }), null);
      assert.equal(global.document.activeElement, eigeneWahl,
        'hat der Neuaufbau selbst etwas fokussiert, ist dessen Wahl die bessere');
    });

    const bleibt = zeile('15');
    global.document.activeElement = bleibt;
    withDom({ byTag: { DIV: [neu] }, byId: { 'main-content': wurzel } }, () => {
      assert.equal(renderKeepingFocus(() => {}), null, 'haelt das Element den Fokus noch, gibt es nichts zu tun');
      assert.equal(global.document.activeElement, bleibt);
    });

    global.document.activeElement = global.document.body;
    withDom({ byTag: { DIV: [neu] }, byId: { 'main-content': wurzel } }, () => {
      assert.equal(renderKeepingFocus(() => {}), null, 'war vorher nichts fokussiert, wird nichts erfunden');
      assert.equal(global.document.activeElement, global.document.body);
    });

    // Steht ein Dialog offen, gehoert ihm der Fokus: der Neuaufbau darunter holt
    // ihn nicht heraus. Seit Phase 4, B3 fragt dialog-focus.ts das ueber die
    // Abfrage, die modal/index.ts beim Laden registriert (registerDialogOpenProbe).
    const unterDialog = zeile('15');
    /** @type {any} */ (global.document).activeElement = unterDialog;
    modalInternals.adoptOverlayForTest({ querySelector: () => null, querySelectorAll: () => [] });
    try {
      withDom({ byTag: { DIV: [neu] }, byId: { 'main-content': wurzel } }, () => {
        assert.equal(renderKeepingFocus(tauscheAus(unterDialog)), null,
          'ein offener Dialog behaelt den Fokus, der Neuaufbau darunter greift nicht hinein');
        assert.equal(global.document.activeElement, global.document.body);
      });
    } finally {
      modalInternals.releaseOverlayForTest();
    }
  } finally {
    global.document.activeElement = vorher.active;
    global.document.body = vorher.body;
  }
});

/* REVIEW ZU #1070: die Klasse ist Darstellung, keine Identitaet.
 *
 * Eine Mahlzeitenkarte traegt `meal-card__open--with-thumb`, sobald ihr Rezept
 * ein Bild hat. Wer beim Bearbeiten eines hinzufuegt, aendert damit die Klasse
 * des Knopfes, ueber den er gekommen ist - ein exakter Klassenvergleich findet
 * ihn danach nicht wieder. Derselbe Fehlertyp wie beim veraenderlichen
 * data-Feld, nur eine Ebene weiter.
 */
test('eine geaenderte Modifier-Klasse verhindert das Wiederfinden nicht', () => {
  // `data-meal-id`, wie das echte Markup es schreibt - NICHT `data-id`. Die
  // erste Fassung dieser Sonde erfand `{ action, id }` und prueste damit einen
  // Fall, den es nicht gibt; der Produktivknopf waere durchgefallen (Review zu
  // #1070). Das Repo fuehrt 24 solcher Schluesselfelder.
  const alt = makeNode('button', { cls: 'meal-card__open', data: { action: 'edit-meal', mealId: '9' }, connected: false });
  const neu = makeNode('button', { cls: 'meal-card__open meal-card__open--with-thumb', data: { action: 'edit-meal', mealId: '9' } });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [neu] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), neu,
      'die Identitaet steht in action und id - eine Darstellungsklasse darf den Knopf nicht verstecken');
  });
});

/* Auch der dritte Anlauf raet nicht: zwei Karten mit derselben action, aber
 * verschiedenen ids bleiben unterscheidbar; ohne unterscheidende id bleibt es
 * bei der Wurzel. */
test('der Anlauf ohne Klasse besteht weiter auf Eindeutigkeit', () => {
  // Keiner der beiden traegt die Klasse des Ausloesers - erst der dritte Anlauf
  // sieht sie, und dort sind sie nicht zu unterscheiden.
  const alt = makeNode('button', { cls: 'meal-card__open', data: { action: 'edit-meal', mealId: '9' }, connected: false });
  const a = makeNode('button', { cls: 'meal-card__open--with-thumb', data: { action: 'edit-meal', mealId: '9' } });
  const b = makeNode('button', { cls: 'meal-card__open--compact', data: { action: 'edit-meal', mealId: '9' } });
  const wurzel = makeNode('main', { id: 'main-content' });
  withDom({ byTag: { BUTTON: [a, b] }, byId: { 'main-content': wurzel } }, () => {
    assert.equal(focusRestoreTarget(rememberFocus(alt)), wurzel,
      'ohne unterscheidende id bleiben zwei Kandidaten - dann die Wurzel statt der falschen');
  });
});

/* REVIEW ZU #1070: das Ergebnis des Nachfassens gehoert in den Merker zurueck.
 *
 * Weicht `_fokussiereMitRueckfall` auf die Wurzel aus, sitzt der Fokus dort -
 * der Merker zeigte aber weiter auf das alte, abgehaengte Element. Der naechste
 * Lauf urteilte damit ueber ein Ziel, das es nicht mehr gibt, und verlor den
 * frisch wieder aufgebauten Knopf.
 */
test('_tryRefocus schreibt das tatsaechlich gesetzte Ziel in den Merker zurueck', () => {
  const src = modalAndFocusSource();
  const fn = src.match(/function _tryRefocus\([\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(fn, '_tryRefocus nicht gefunden');
  assert.match(fn, /const gesetzt = _fokussiereMitRueckfall\(ersatz\)/,
    'der Rueckgabewert traegt, WO der Fokus wirklich gelandet ist - er darf nicht verfallen');
  assert.match(fn, /_lastRestore\.ziel = gesetzt/,
    'ohne das Zurueckschreiben urteilt der naechste Lauf ueber ein Ziel, das es nicht mehr gibt');
});

// --------------------------------------------------------
// Sheet-Swipe (#981): eine Aufwaertsbewegung, bevor das Sheet gezogen wurde, ist
// Scrollen des Inhalts. Die Geste darf das Panel dann nicht anfassen - vorher
// schrieb sie bei jedem Aufwaerts-Frame `translateY(0)`, und ein frisch
// geoeffneter Dialog steht immer oben, also begann jede Wischgeste so.
//
// Seit der Re-Critique 2026-09-27 laeuft die Geste ueber den geteilten Helfer
// utils/sheet-drag.ts (Dialog-Sheet UND Mehr-Blatt) und schreibt `translate`
// statt `transform`: die Einfahrt haelt `transform` per `forwards`, und eine
// gefuellte Animation schlaegt jedes Inline-`transform` - gemessen blieb die
// Tafel bei `style.transform = 'translateY(100px)'` stehen. Der Faktor 0.6 ist
// 1:1 gewichen (vorher `translateY(24px)` fuer 50px Weg, jetzt 40px).
// --------------------------------------------------------
const sheetDrag = await import('../public/utils/sheet-drag.ts');

function fakeSheet({ wire = (/** @type {Parameters<typeof sheetDrag.wireSheetDrag>[0]} */ panel) => modalInternals.wireSheetSwipe(panel), top = 100 } = {}) {
  const handlers = {};
  const writes = [];
  const attrs = {};
  let translate = '';
  let clock = 1000;
  const panel = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener: () => {},
    querySelector: () => ({ scrollTop: 0 }),
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top }),
    setAttribute: (k, v) => { attrs[k] = v; },
    removeAttribute: (k) => { delete attrs[k]; },
    getAttribute: (k) => attrs[k] ?? null,
    style: {
      get translate() { return translate; },
      set translate(v) { writes.push(v); translate = v; },
    },
  };
  wire(panel);
  // Jede Probe 16ms nach der vorigen, ausser der Test gibt die Zeit vor.
  const at = (y, dt = 16) => {
    clock += dt;
    return { timeStamp: clock, touches: [{ clientY: y }], changedTouches: [{ clientY: y }] };
  };
  return {
    writes,
    attrs,
    get translate() { return translate; },
    start: (y) => handlers.touchstart(at(y, 0)),
    move: (y, dt) => handlers.touchmove(at(y, dt)),
    end: (y, dt) => handlers.touchend(at(y, dt)),
    cancel: (y, dt) => handlers.touchcancel(at(y, dt)),
    // Ein zweiter Finger setzt auf: touchstart meldet zwei Beruehrungen.
    secondFinger: (y) => { clock += 16; handlers.touchstart({ timeStamp: clock, touches: [{ clientY: y }, { clientY: y + 80 }], changedTouches: [{ clientY: y + 80 }] }); },
  };
}

test('Sheet-Swipe: aufwaerts im Inhalt schreibt nichts ans Panel (#981)', () => {
  const sheet = fakeSheet();
  sheet.start(600); // Inhalt steht oben, der Finger weit unter der Griffzone
  for (const y of [590, 560, 500, 420, 330]) sheet.move(y);
  sheet.end(330);
  assert.deepEqual(sheet.writes, [], 'kein Stil-Schreibzugriff, waehrend eine Aufwaertsgeste den Inhalt scrollt');
});

test('Sheet-Swipe: ein Zittern nach oben verwirft eine Schliessgeste nicht', () => {
  // Die erste Fassung der Sperre griff beim ersten Pixel nach oben: eine
  // gewollte Abwaertsgeste mit unruhigem Aufsetzen blieb danach tot. Nach oben
  // gilt dieselbe Schwelle wie nach unten.
  const sheet = fakeSheet();
  sheet.start(600);
  sheet.move(598);
  sheet.move(592); // 8px nach oben: innerhalb der Schwelle
  assert.deepEqual(sheet.writes, [], 'innerhalb der Schwelle kein Schreibzugriff');
  sheet.move(650);
  assert.equal(sheet.translate, '0px 40px', 'die Geste zieht das Sheet trotz des Zitterns - 1:1 ab der Schwelle');
});

test('Sheet-Swipe: 1:1 - der Versatz folgt dem Finger Pixel fuer Pixel', () => {
  const sheet = fakeSheet();
  sheet.start(600);
  sheet.move(620);
  assert.equal(sheet.translate, '0px 10px');
  sheet.move(655);
  assert.equal(sheet.translate, '0px 45px', 'kein Faktor 0.6 mehr');
  assert.equal(sheet.attrs['data-sheet-drag'], 'drag', 'waehrend des Zugs keine Transition (Marke fuer layout.css)');
});

test('Sheet-Swipe: ein begonnener Zug bleibt verfolgt; ueber dem Start gibt das Blatt nur als Gummiband nach', () => {
  global.requestAnimationFrame = (fn) => fn();
  try {
    const sheet = fakeSheet();
    sheet.start(600);
    sheet.move(650); // 50px nach unten: das Sheet folgt
    assert.equal(sheet.translate, '0px 40px');
    sheet.move(590); // der Finger kehrt ueber den Start zurueck
    const up = parseFloat(sheet.translate.split(' ')[1]);
    assert.ok(up < 0 && up > -10, `Gummiband: leicht nach oben, gedaempft (${sheet.translate})`);
    sheet.move(300); // 300px ueber dem Start
    const far = parseFloat(sheet.translate.split(' ')[1]);
    assert.ok(far < up && far > -24, `das Gummiband hat eine Grenze (${sheet.translate})`);
    sheet.move(640);
    sheet.end(640, 400); // 40px, langsam: kein Schliessen, zurueck in die Ruhelage
    assert.equal(sheet.translate, '', 'touchend raeumt den Zug ab');
    assert.equal(sheet.attrs['data-sheet-drag'], undefined, 'ohne Marke federt `translate` per Transition zurueck');
  } finally {
    delete global.requestAnimationFrame;
  }
});

test('Sheet-Drag: schliesst ab 80px Weg ODER bei einem Flick > 0.5px/ms, sonst federt es zurueck', () => {
  global.requestAnimationFrame = (fn) => fn();
  try {
    const run = (moves, endY, endDt) => {
      let dismissed = 0;
      const sheet = fakeSheet({ wire: (p) => sheetDrag.wireSheetDrag(p, { onDismiss: () => { dismissed += 1; } }) });
      sheet.start(600);
      for (const [y, dt] of moves) sheet.move(y, dt);
      sheet.end(endY, endDt);
      return { dismissed, translate: sheet.translate };
    };
    // 90px langsam gezogen (Tempo 0.1px/ms): der Weg reicht.
    assert.equal(run([[630, 300], [660, 300], [690, 300]], 690, 100).dismissed, 1);
    // 40px, aber schnell (40px in 32ms = 1.25px/ms): ein Flick schliesst.
    assert.equal(run([[620, 16], [640, 16]], 640, 1).dismissed, 1, 'kurzer Flick schliesst (vorher: sprang zurueck)');
    // 40px langsam: weder Weg noch Tempo - das Blatt federt zurueck.
    const slow = run([[620, 300], [640, 300]], 640, 300);
    assert.equal(slow.dismissed, 0);
    assert.equal(slow.translate, '');
    // Beim Schliessen bleibt der Zug stehen: der Ausgang startet am Finger.
    const kept = run([[700, 16]], 700, 16);
    assert.equal(kept.dismissed, 1);
    assert.equal(kept.translate, '0px 90px', 'der Ausgang startet dort, wo der Finger losliess');
  } finally {
    delete global.requestAnimationFrame;
  }
});

test('Sheet-Drag: bleibt das Blatt stehen (onDismiss -> false, Rueckfrage), federt es in die Ruhelage', () => {
  global.requestAnimationFrame = (fn) => fn();
  try {
    const sheet = fakeSheet({ wire: (p) => sheetDrag.wireSheetDrag(p, { onDismiss: () => false }) });
    sheet.start(600);
    sheet.move(720);
    sheet.end(720);
    assert.equal(sheet.translate, '');
  } finally {
    delete global.requestAnimationFrame;
  }
});

test('Sheet-Drag: touchcancel bricht die Geste ab - es schliesst nie, das Blatt federt zurueck', () => {
  // Ein abgebrochener Touch (Browser uebernimmt die Geste, Unterbrechung) ist
  // keine Absicht zu schliessen, auch wenn der letzte Stand wie ein Flick aussah.
  global.requestAnimationFrame = (fn) => fn();
  try {
    let dismissed = 0;
    const sheet = fakeSheet({ wire: (p) => sheetDrag.wireSheetDrag(p, { onDismiss: () => { dismissed += 1; } }) });
    sheet.start(600);
    sheet.move(650, 16);
    sheet.move(720, 16); // 120px schnell: als touchend waere das ein Schliessen
    sheet.cancel(720, 1);
    assert.equal(dismissed, 0, 'touchcancel darf onDismiss nie ausloesen');
    assert.equal(sheet.translate, '', 'der Zug wird zurueckgenommen');
    assert.equal(sheet.attrs['data-sheet-drag'], undefined, 'ohne Marke federt es per Transition zurueck');
  } finally {
    delete global.requestAnimationFrame;
  }
});

test('Sheet-Drag: ein zweiter Finger mitten im Zug laesst das Blatt nicht versetzt stehen', () => {
  global.requestAnimationFrame = (fn) => fn();
  try {
    let dismissed = 0;
    const sheet = fakeSheet({ wire: (p) => sheetDrag.wireSheetDrag(p, { onDismiss: () => { dismissed += 1; } }) });
    sheet.start(600);
    sheet.move(660);
    assert.equal(sheet.translate, '0px 50px');
    sheet.secondFinger(660);
    sheet.end(660);
    assert.equal(dismissed, 0);
    assert.equal(sheet.translate, '', 'der Versatz faellt zurueck, statt bei 50px zu kleben');
    assert.equal(sheet.attrs['data-sheet-drag'], undefined, 'die Zieh-Marke (keine Transition) bleibt nicht haengen');
  } finally {
    delete global.requestAnimationFrame;
  }
});

test('Sheet-Drag: Entscheidung und Tempo als reine Funktionen', () => {
  assert.equal(sheetDrag.shouldDismissSheet({ distance: 80, velocity: 0 }), true);
  assert.equal(sheetDrag.shouldDismissSheet({ distance: 79, velocity: 0.5 }), false, 'die Grenze ist "groesser als 0.5"');
  assert.equal(sheetDrag.shouldDismissSheet({ distance: 10, velocity: 0.51 }), true);
  // Tempo misst die letzten 100ms, nicht die ganze Geste: langer Anlauf, schneller Schluss.
  const v = sheetDrag.releaseVelocity([{ y: 0, t: 0 }, { y: 10, t: 900 }, { y: 40, t: 950 }, { y: 80, t: 1000 }]);
  assert.ok(Math.abs(v - 0.7) < 1e-9, `Tempo der letzten 100ms (${v})`);
  assert.equal(sheetDrag.rubberBand(10), 0);
  assert.ok(sheetDrag.rubberBand(-1000) > -24);
});

test('Sheet-Drag: ein Tipp schreibt nichts (Schwelle), auch nicht beim Loslassen', () => {
  const sheet = fakeSheet({ wire: (p) => sheetDrag.wireSheetDrag(p, { onDismiss: () => assert.fail('ein Tipp schliesst nicht') }) });
  sheet.start(600);
  sheet.move(605);
  sheet.end(605);
  assert.deepEqual(sheet.writes, []);
});

test('Sheet-Griff: sichtbar im hellen Theme, in der Kopfzone statt ueber einem leeren Streifen, gleich an Dialog und Mehr-Blatt (Re-Critique 2026-09-27, P1 #1)', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const layout = read('../public/styles/layout.css');
  const glass = read('../public/styles/glass.css');
  const tokens = read('../public/styles/tokens.css');
  const mobile = [...eachRule(layout)].filter((r) => r.at.some((a) => /max-width:\s*767px/.test(a)));
  const body = (rules, sel) => rules.find((r) => r.selector === sel)?.body ?? '';
  // Vorher: `--modal-handle-color: var(--glass-border)` fuer JEDES Theme -
  // Glas-Weiss 65 % auf weisser Tafel, gemessen unsichtbar.
  assert.ok(![...eachRule(glass)].some((r) => /--modal-handle-color|--sheet-grabber/.test(r.body)),
    'glass.css faerbt den Griff nicht mehr fuer jedes Theme um - das Glas-Weiss gehoert nur dem Dark (Token)');
  assert.match(tokens, /--_sheet-grabber:\s*var\(--color-border-strong\)/, 'hell: die kraeftigere neutrale Kante');
  assert.equal((tokens.match(/--_sheet-grabber:\s*var\(--glass-border\)/g) || []).length, 2, 'dunkel (Media + data-theme): Glas-Weiss');
  const grip = body(mobile, '.modal-panel::before');
  assert.match(grip, /background-color:\s*var\(--sheet-grabber\)/);
  assert.match(grip, /width:\s*36px/);
  assert.match(grip, /height:\s*5px/);
  // Der leere 36px-Streifen (`--space-4 + 20px`) ist weg; Griff-Oberkante bis
  // Titel-Oberkante 16px (8px + Kopfpolster 12px + Zentrierung neben dem X).
  assert.match(body(mobile, '.modal-panel'), /padding-top:\s*0/);
  assert.match(grip, /top:\s*var\(--space-2\)/);
  assert.match(body(mobile, '.modal-panel > .modal-panel__header'), /padding-top:\s*var\(--space-3\)/);
  // Das Mehr-Blatt traegt denselben Griff.
  const more = body([...eachRule(layout)], '.more-sheet__handle');
  assert.match(more, /background-color:\s*var\(--sheet-grabber\)/);
  assert.match(more, /height:\s*5px/);
});

test('Sheet-Grammatik: das Mehr-Blatt zieht ueber denselben Helfer wie der Dialog und federt per translate zurueck', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const router = routerSource();
  const layout = read('../public/styles/layout.css');
  assert.match(router, /wireSheetDrag\(sheet, \{[\s\S]{0,200}resetAfterDismiss: true/);
  assert.doesNotMatch(router, /clientY - _touchStartY > 60/, 'die alte Geste (erst bei touchend, ab 60px) ist weg');
  const more = [...eachRule(layout)].find((r) => r.selector === '.more-sheet' && !r.at.length)?.body ?? '';
  assert.match(more, /translate var\(--duration-lg\) var\(--ease-out\)/, 'Rueckfedern mit Token-Dauer und -Kurve');
  // Derselbe Radius wie das Dialog-Sheet - aus dessen Regel gelesen, nicht als
  // Literal: bis R18 stand hier `--radius-lg`, und der Guard waere beim Wechsel
  // BEIDER Flaechen auf `--radius-xl` nur am Mehr-Blatt rot geworden.
  const dialog = [...eachRule(layout)].find((r) => r.selector === '.modal-panel' && !r.at.length)?.body ?? '';
  const radius = (body) => body.match(/border-radius:\s*([^;]+)/)?.[1].trim();
  assert.ok(radius(dialog), 'das Dialog-Sheet traegt einen Radius');
  assert.equal(radius(more), radius(dialog), 'Radius des Dialog-Sheets');
});

/* DER ERSTFOKUS NIMMT KEINEN SPAETER GESETZTEN FOKUS WEG (#1156).
 *
 * Gemessen im Browser mit gestrecktem 50-ms-Timer: das Speichern-Tor gab den
 * Fokus beim Fortsetzen korrekt auf den Speichern-Knopf zurueck, und 1,5 s spaeter
 * zog der liegengebliebene Erstfokus ihn ins erste Feld. Der Timer wird hier
 * abgefangen und von Hand ausgeloest; gemessen wird, wo der Fokus danach steht. */
function erstfokusLage({ inert = false } = {}) {
  const vorher = { active: global.document.activeElement, setTimeout: global.setTimeout, body: global.document.body };
  global.document.body = { id: 'BODY' };
  const geplant = [];
  global.setTimeout = (fn, ms) => { geplant.push({ fn, ms }); return geplant.length; };
  const imModal = new Set();
  const knoten = (id, drinnen, { popover = false } = {}) => {
    const n = {
      id,
      isConnected: true,
      closest: (sel) => (sel === '[popover]' && popover ? {} : null),
      focus() { global.document.activeElement = n; },
    };
    if (drinnen) imModal.add(n);
    return n;
  };
  const feld = knoten('first-field', true);
  const container = {
    querySelector: () => feld,
    contains: (el) => imModal.has(el),
    closest: (sel) => (sel === '[inert]' && inert ? {} : null),
  };
  return {
    geplant, feld, container, knoten,
    ausloesen: () => geplant.splice(0).forEach(({ fn }) => fn()),
    aufraeumen: () => {
      global.setTimeout = vorher.setTimeout;
      global.document.activeElement = vorher.active;
      global.document.body = vorher.body;
    },
  };
}

test('Erstfokus: ein Modal, in dem nichts den Fokus haelt, bekommt sein erstes Feld (#1156)', () => {
  const lage = erstfokusLage();
  try {
    global.document.activeElement = lage.knoten('ausloeser-draussen', false);
    modalInternals.applyInitialFocus(lage.container, 'first-field');
    assert.deepEqual(lage.geplant.map(({ ms }) => ms), [50], 'der Erstfokus bleibt ein 50-ms-Timer');
    lage.ausloesen();
    assert.equal(global.document.activeElement, lage.feld, 'der Normalfall bleibt: Fokus ins erste Feld');
  } finally {
    lage.aufraeumen();
  }
});

test('Erstfokus: ein inzwischen im Modal gewaehlter Fokus bleibt stehen (#1156)', () => {
  const lage = erstfokusLage();
  try {
    global.document.activeElement = lage.knoten('ausloeser-draussen', false);
    modalInternals.applyInitialFocus(lage.container, 'first-field');
    // Das Speichern-Tor hat fortgesetzt und den Fokus auf den Knopf gelegt.
    const speichern = lage.knoten('gate-save', true);
    speichern.focus();
    lage.ausloesen();
    assert.equal(global.document.activeElement, speichern,
      'ein liegengebliebener Timer darf den Fokus nicht ins erste Feld ziehen');
  } finally {
    lage.aufraeumen();
  }
});

test('Erstfokus: ein geparktes (inert) Modal und ein abgehaengtes Ziel bekommen keinen Fokus (#1156)', () => {
  const geparkt = erstfokusLage({ inert: true });
  try {
    const draussen = geparkt.knoten('dialog-knopf', false);
    global.document.activeElement = draussen;
    modalInternals.applyInitialFocus(geparkt.container, 'first-field');
    geparkt.ausloesen();
    assert.equal(global.document.activeElement, draussen, 'unter einem Dialog geparkt: der Dialog behaelt den Fokus');
  } finally {
    geparkt.aufraeumen();
  }

  const weg = erstfokusLage();
  try {
    const draussen = weg.knoten('seite', false);
    global.document.activeElement = draussen;
    modalInternals.applyInitialFocus(weg.container, 'first-field');
    weg.feld.isConnected = false;
    weg.ausloesen();
    assert.equal(global.document.activeElement, draussen, 'ein geschlossenes Modal fokussiert nichts mehr');
  } finally {
    weg.aufraeumen();
  }
});

test('Erstfokus: ein ausdrueckliches Ziel traegt dieselbe Wache, "none" plant nichts (#1156)', () => {
  const lage = erstfokusLage();
  try {
    const ziel = lage.knoten('confirm-modal-ok', true);
    global.document.activeElement = lage.knoten('ausloeser-draussen', false);
    modalInternals.applyInitialFocus(lage.container, ziel);
    lage.ausloesen();
    assert.equal(global.document.activeElement, ziel, 'ein ausdrueckliches Ziel bekommt den Fokus wie bisher');

    modalInternals.applyInitialFocus(lage.container, ziel);
    const gewaehlt = lage.knoten('confirm-modal-cancel', true);
    gewaehlt.focus();
    lage.ausloesen();
    assert.equal(global.document.activeElement, gewaehlt, 'und nimmt einen spaeter gewaehlten Fokus ebenso wenig weg');

    modalInternals.applyInitialFocus(lage.container, 'none');
    assert.equal(lage.geplant.length, 0, 'bei "none" setzt der Aufrufer den Fokus selbst');
  } finally {
    lage.aufraeumen();
  }
});

/* R23 (D13): BEARBEITEN HOLT AM FINGER KEINE TASTATUR. Wer eine Mahlzeit oder
 * eine Buchung antippt, will sie meist ansehen; der Feldfokus fuhr die
 * Tastatur hoch (Critique G3, Rest S1). `initialFocus: 'edit'` gibt ohne
 * schwebenden Zeiger dem Titel des Blatts den Fokus, am Zeiger dem ersten Feld. */
test('Erstfokus "edit": am Finger der Titel (ohne Ring), am Zeiger das erste Feld (R23 D13)', () => {
  const vorherMM = global.matchMedia;
  for (const finger of [true, false]) {
    const lage = erstfokusLage();
    try {
      global.matchMedia = (q) => ({ matches: finger && q === '(hover: none)' });
      const attrs = {};
      const titel = lage.knoten('modal-title', true);
      Object.assign(titel, { hasAttribute: (n) => n in attrs, setAttribute: (n, v) => { attrs[n] = v; } });
      const container = { ...lage.container, querySelector: (sel) => (sel === '.modal-panel__title' ? titel : lage.feld) };
      global.document.activeElement = lage.knoten('karte-draussen', false);
      modalInternals.applyInitialFocus(container, 'edit');
      lage.ausloesen();
      if (finger) {
        assert.equal(global.document.activeElement, titel, 'am Finger nimmt der Titel den Fokus - keine Tastatur');
        assert.equal(attrs.tabindex, '-1', 'programmatisch fokussierbar, nicht in der Tab-Folge');
      } else {
        assert.equal(global.document.activeElement, lage.feld, 'am Zeiger bleibt es beim ersten Feld');
      }
    } finally {
      lage.aufraeumen();
      global.matchMedia = vorherMM;
    }
  }
  const meals = pageSource('meals');
  const budget = pageSource('budget');
  assert.match(meals, /initialFocus: isEdit \? 'edit' : 'first-field'/, 'die Mahlzeit-Karte oeffnet das Bearbeiten mit der Regel');
  assert.match(budget, /initialFocus: isEdit \? 'edit' : 'first-field'/, 'die Buchung ebenso - kein Eigenbau mehr');
});

/* R24 (Critique G5 P2-4): „Art *" der Aktivitaet ist eine Pflicht-AUSWAHL;
 * die Regel sucht Tippfelder zuerst, der Fokus landete im Datum und mobil fuhr
 * die Tastatur hoch. Ein Selektor nennt das Pflichtfeld; verborgen oder
 * fehlend gilt wieder die Regel. */
test('Erstfokus per Selektor: die genannte Pflicht-Auswahl, sonst die Regel (R24 G5 P2-4)', () => {
  for (const [fall, auswahlDa, verborgen] of [['genannt', true, false], ['verborgen', true, true], ['fehlt', false, false]]) {
    const lage = erstfokusLage();
    try {
      const auswahl = lage.knoten('activity-type', true);
      auswahl.closest = (sel) => (sel === '[hidden], [inert]' && verborgen ? {} : null);
      const container = { ...lage.container, querySelector: (sel) => (sel === '#activity-type' ? (auswahlDa ? auswahl : null) : lage.feld) };
      global.document.activeElement = lage.knoten('fab-draussen', false);
      modalInternals.applyInitialFocus(container, '#activity-type');
      lage.ausloesen();
      const soll = auswahlDa && !verborgen ? auswahl : lage.feld;
      assert.equal(global.document.activeElement, soll, `${fall}: ${soll.id}`);
    } finally {
      lage.aufraeumen();
    }
  }
  const health = healthSource();
  assert.match(health, /initialFocus: dialogInitialFocus\(isEdit, '#activity-type'\)/, 'die Aktivitaet nennt ihre Art');
});

/* Review zu #1193: der Datepicker oeffnet sein Popover unter document.body und
 * fokussiert synchron hinein - AUSSERHALB des Modal-Containers. Eine Wache, die
 * nur im Modal nachsieht, riss den Fokus aus dem offenen Kalender. */
test('Erstfokus: ein Fokus in einem Popover ausserhalb des Modals bleibt stehen (#1156)', () => {
  const lage = erstfokusLage();
  try {
    global.document.activeElement = lage.knoten('ausloeser-draussen', false);
    modalInternals.applyInitialFocus(lage.container, 'first-field');
    const kalender = lage.knoten('ydp-popover-tag', false, { popover: true });
    kalender.focus();
    lage.ausloesen();
    assert.equal(global.document.activeElement, kalender,
      'das Datepicker-Popover haengt unter body - der Erstfokus darf es trotzdem nicht verdraengen');
  } finally {
    lage.aufraeumen();
  }
});

/* Zweite Runde der Review zu #1193: wer waehrend der Verzoegerung Tab drueckt,
 * landet auf der Seite DAHINTER (nicht inert, der Trap haengt nur am Panel). Galt
 * das als Wahl, kam der Fokus nie in den aria-modal-Dialog. */
test('Erstfokus: ein Seitenelement hinter dem Modal ist keine Wahl, das erste Feld kommt trotzdem (#1156)', () => {
  const lage = erstfokusLage();
  try {
    global.document.activeElement = lage.knoten('ausloeser-draussen', false);
    modalInternals.applyInitialFocus(lage.container, 'first-field');
    lage.knoten('naechster-link-der-seite', false).focus();
    lage.ausloesen();
    assert.equal(global.document.activeElement, lage.feld,
      'ein Tab in die Seite dahinter darf den Einstieg in den Dialog nicht verhindern');
  } finally {
    lage.aufraeumen();
  }
});

test('Erstfokus: ein auf body gefallener Fokus ist keine Wahl, das erste Feld kommt trotzdem (#1156)', () => {
  const lage = erstfokusLage();
  try {
    global.document.activeElement = lage.knoten('listenzeile', false);
    modalInternals.applyInitialFocus(lage.container, 'first-field');
    // Die Seite rendert die Liste neu, die Zeile ist weg, der Fokus faellt auf body.
    global.document.activeElement = global.document.body;
    lage.ausloesen();
    assert.equal(global.document.activeElement, lage.feld,
      'ohne diese Ausnahme bekaeme ein Modal ueber einer neu gerenderten Liste gar keinen Fokus');
  } finally {
    lage.aufraeumen();
  }
});

// --------------------------------------------------------
// Dialogfuss mit Loeschen mobil (Re-Critique 2026-09-27, R9 M8)
// --------------------------------------------------------

/**
 * Eine Attrappe, die genau so viel DOM kann, wie `decorateFooterDelete`
 * braucht: Klassen, data-Attribute, Kindknoten (Text und Elemente) und ein
 * Selektor-Matcher fuer die Formen, die dort vorkommen (`.klasse`, `[attr]`,
 * `tag`, `input[type="text"]`, `input:not([type])`, Kommalisten).
 */
function fussAttrappe() {
  const matches = (el, sel) => sel.split(',').map((s) => s.trim()).some((s) => {
    if (el.nodeType !== 1) return false;
    if (s === 'input:not([type])') return el.tagName === 'INPUT' && !('type' in el.attrs);
    const typed = s.match(/^(\w+)\[type="(\w+)"\]$/);
    if (typed) return el.tagName === typed[1].toUpperCase() && el.attrs.type === typed[2];
    if (s.startsWith('.')) return el.classes.has(s.slice(1));
    if (s.startsWith('[')) {
      const name = s.slice(1, -1);
      return name.startsWith('data-')
        ? el.dataset[name.slice(5).replace(/-(\w)/g, (_m, c) => c.toUpperCase())] !== undefined
        : name in el.attrs;
    }
    return el.tagName === s.toUpperCase();
  });
  const all = (root) => root.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...all(c)] : []));
  const el = (tag, { cls = [], attrs = {}, data = {}, text = null, kids = [] } = {}) => {
    const node = {
      nodeType: 1, tagName: tag.toUpperCase(), attrs: { ...attrs }, dataset: { ...data },
      classes: new Set(cls), childNodes: [], parentElement: null, value: attrs.value ?? '', form: null,
      get classList() {
        const set = node.classes;
        return {
          add: (...c) => c.forEach((x) => set.add(x)),
          remove: (...c) => c.forEach((x) => set.delete(x)),
          contains: (c) => set.has(c),
          toggle: (c, on) => { if (on) set.add(c); else set.delete(c); },
        };
      },
      set className(v) { node.classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
      get className() { return [...node.classes].join(' '); },
      textContent: text ?? '',
      hasAttribute: (n) => n in node.attrs,
      getAttribute: (n) => node.attrs[n] ?? null,
      setAttribute: (n, v) => { node.attrs[n] = String(v); },
      appendChild(c) { c.parentElement = node; node.childNodes.push(c); return c; },
      prepend(c) { c.parentElement = node; node.childNodes.unshift(c); },
      querySelectorAll: (s) => all(node).filter((c) => matches(c, s)),
      querySelector: (s) => all(node).find((c) => matches(c, s)) ?? null,
      closest(s) { for (let x = node; x; x = x.parentElement) if (matches(x, s)) return x; return null; },
    };
    for (const k of kids) node.appendChild(k);
    return node;
  };
  const txt = (s) => {
    const node = { nodeType: 3, textContent: s, parentElement: null };
    node.remove = () => { const p = node.parentElement.childNodes; p.splice(p.indexOf(node), 1); };
    return node;
  };
  const withText = (node, ...texts) => { for (const s of texts) { const n = txt(s); n.parentElement = node; node.childNodes.push(n); } return node; };
  return { el, txt, withText };
}

test('M8: der Loeschen-Knopf im Fuss wird erkannt, bekommt Symbol, Wortspanne und Objektnamen', async () => {
  const { el, withText } = fussAttrappe();
  const savedWindow = globalThis.window;
  const savedCreate = global.document.createElement;
  globalThis.window = { lucide: { icons: { Trash2: [] }, createElement: () => el('svg', { attrs: { 'data-icon': 'trash-2' } }) } };
  global.document.createElement = (tag) => el(tag);
  try {
    const titel = el('input', { attrs: { type: 'text', value: 'Wocheneinkauf' } });
    const del = withText(el('button', { cls: ['btn', 'btn--danger-outline'] }), '\n  ', 'Loeschen', '\n');
    const cancel = withText(el('button', { cls: ['btn', 'btn--secondary'] }), 'Abbrechen');
    const save = withText(el('button', { cls: ['btn', 'btn--primary'] }), 'Speichern');
    const footer = el('div', { cls: ['modal-panel__footer'], kids: [del, cancel, save] });
    const form = el('form', { kids: [titel] });
    for (const b of [del, cancel, save]) b.form = form;
    el('div', { cls: ['modal-panel'], kids: [el('div', { cls: ['modal-panel__body'], kids: [form] }), footer] });

    const found = decorateFooterDelete(footer);
    assert.deepEqual(found, [del], 'genau der Gefahrenknopf ist Loeschen');
    assert.ok(del.classList.contains('modal-panel__delete'));
    assert.ok(footer.classList.contains('modal-panel__footer--has-delete'));
    assert.ok(footer.classList.contains('modal-panel__footer--one-row'), 'Dreiheit Loeschen/Abbrechen/Primaer steht in einer Zeile');
    assert.equal(footer.classList.contains('modal-panel__footer--delete-worded'), false, 'in der Dreiheit wird Loeschen mobil der Papierkorb');
    const label = del.childNodes.find((n) => n.nodeType === 1 && n.classList.contains('modal-panel__delete-label'));
    assert.equal(label?.textContent, 'Loeschen', 'das Wort steht in einer eigenen Spanne, die das CSS mobil ausblendet');
    assert.equal(del.childNodes[0].tagName, 'SVG', 'fehlendes Papierkorb-Symbol kommt dazu');
    assert.match(del.getAttribute('aria-label'), /common\.deleteNamed.*Wocheneinkauf/, 'Objektname aus dem ersten Textfeld');

    decorateFooterDelete(footer);
    assert.equal(del.childNodes.filter((n) => n.nodeType === 1 && n.classList.contains('modal-panel__delete-label')).length, 1, 'idempotent');
    assert.equal(del.childNodes.filter((n) => n.tagName === 'SVG').length, 1, 'kein zweites Symbol');
  } finally {
    globalThis.window = savedWindow;
    global.document.createElement = savedCreate;
  }
});

test('M8: data-delete-name und ein vorhandenes aria-label gewinnen; off und die Detailansicht mit drei Aktionen bleiben beim Umbruch', async () => {
  const { el, withText } = fussAttrappe();
  const savedCreate = global.document.createElement;
  const savedWindow = globalThis.window;
  global.document.createElement = (tag) => el(tag);
  globalThis.window = {};
  try {
    const named = withText(el('button', { cls: ['btn', 'btn--danger-outline'], data: { deleteName: 'Blutdruck 12.09.' } }), 'Loeschen');
    const f1 = el('div', { cls: ['modal-panel__footer'], kids: [named, withText(el('button', { cls: ['btn'] }), 'Abbrechen')] });
    decorateFooterDelete(f1);
    assert.match(named.getAttribute('aria-label'), /Blutdruck 12\.09\./);

    const labelled = withText(el('button', { cls: ['btn', 'btn--danger-outline'], attrs: { 'aria-label': 'Eintrag „Miete" loeschen' } }), 'Loeschen');
    decorateFooterDelete(el('div', { cls: ['modal-panel__footer'], kids: [labelled] }));
    assert.equal(labelled.getAttribute('aria-label'), 'Eintrag „Miete" loeschen', 'ein vorhandenes aria-label wird nie ueberschrieben');

    const primary = withText(el('button', { cls: ['btn', 'btn--danger-outline'], data: { footerDelete: 'off' } }), 'Liste leeren');
    const f3 = el('div', { cls: ['modal-panel__footer'], kids: [primary] });
    assert.deepEqual(decorateFooterDelete(f3), [], 'off nimmt den Knopf heraus');
    assert.equal(f3.classList.contains('modal-panel__footer--has-delete'), false);

    const detail = el('div', { cls: ['modal-panel__footer'], kids: [
      withText(el('button', { cls: ['btn', 'btn--danger-outline'] }), 'Loeschen'),
      withText(el('button', { cls: ['btn', 'btn--secondary'] }), 'Erledigen'),
      withText(el('button', { cls: ['btn', 'btn--ghost'] }), 'Starten'),
      withText(el('button', { cls: ['btn', 'btn--ghost'] }), 'Aufgabe archivieren'),
    ] });
    const detailTitle = el('h2', { cls: ['modal-panel__title'], text: 'Kinderzimmer aufraeumen' });
    detail.classList.add('detail-view__footer');
    el('div', { cls: ['modal-panel'], kids: [el('div', { cls: ['modal-panel__header'], kids: [detailTitle] }), detail] });
    decorateFooterDelete(detail);
    assert.ok(detail.classList.contains('modal-panel__footer--has-delete'), 'der Papierkorb gilt auch hier');
    assert.match(detail.childNodes[0].getAttribute('aria-label') ?? '', /Kinderzimmer aufraeumen/,
      'in der Detailansicht ist der Dialogtitel der Objektname');
    assert.equal(detail.classList.contains('modal-panel__footer--one-row'), false,
      'drei beschriftete Aktionen neben Loeschen quetschen sich in einer Zeile auf ~80px - dort bleibt der Umbruch');

    const konto = el('div', { cls: ['modal-panel__footer'], kids: [
      el('div', { kids: [withText(el('button', { cls: ['btn', 'btn--danger-outline'] }), 'Loeschen'), el('button', { cls: ['btn', 'btn--secondary', 'btn--icon'] })] }),
      el('div', { kids: [withText(el('button', { cls: ['btn'] }), 'Abbrechen'), withText(el('button', { cls: ['btn', 'btn--primary'] }), 'Speichern')] }),
    ] });
    decorateFooterDelete(konto);
    assert.ok(konto.classList.contains('modal-panel__footer--one-row'), 'ein Icon-Knopf daneben zaehlt nicht als beschriftete Aktion');

    // R23 (Critique G3/G5): die Leseansicht [Loeschen][Duplizieren-Icon][Bearbeiten]
    // hat Platz - Loeschen behaelt mobil sein Wort.
    const lese = el('div', { cls: ['modal-panel__footer'], kids: [
      withText(el('button', { cls: ['btn', 'btn--danger-outline'] }), 'Loeschen'),
      el('button', { cls: ['btn', 'btn--ghost', 'btn--icon'] }),
      withText(el('button', { cls: ['btn', 'btn--primary'] }), 'Bearbeiten'),
    ] });
    decorateFooterDelete(lese);
    assert.ok(lese.classList.contains('modal-panel__footer--delete-worded'), 'eine beschriftete Nachbarin: das Wort bleibt');
    assert.equal(detail.classList.contains('modal-panel__footer--delete-worded'), false, 'drei Nachbarinnen: Papierkorb');
  } finally {
    global.document.createElement = savedCreate;
    globalThis.window = savedWindow;
  }
});

test('M8: mountFooter dekoriert die gehobene Fusszeile', () => {
  const src = modalAndFocusSource();
  const fn = src.slice(src.indexOf('export function mountFooter'), src.indexOf('export const FOOTER_DELETE_SELECTOR'));
  assert.match(fn, /panel\.appendChild\(bodyFooter\);\s*decorateFooterDelete\(bodyFooter\);/,
    'ohne den Aufruf bleibt jede Regel unten wirkungslos - der Fuss traegt nie die Klassen');
});

test('M8: mobil ist Loeschen ein Icon-Knopf der Zielgroesse, das Wort nur fuer den Screenreader, die Dreiheit bricht nicht um', () => {
  const css = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const mobile = [...eachRule(css)].filter((r) => r.at.some((a) => /max-width:\s*639px/.test(a)));
  const rule = (sel) => mobile.find((r) => r.selector.split(',').map((s) => s.trim()).includes(sel))?.body ?? '';
  // R23: die Regeln gelten nur dort, wo das Wort keinen Platz hat (nicht `--delete-worded`).
  const btn = rule('.modal-panel__footer:not(.modal-panel__footer--delete-worded) .btn.modal-panel__delete');
  assert.match(btn, /width:\s*var\(--target-base\)/, 'Treffflaeche der Geraeteklasse (44 Zeiger / 48 Finger)');
  assert.match(btn, /min-width:\s*var\(--target-base\)/);
  assert.match(btn, /padding:\s*0/);
  const label = rule('.modal-panel__footer:not(.modal-panel__footer--delete-worded) .modal-panel__delete .modal-panel__delete-label');
  assert.match(label, /position:\s*absolute/, 'das Wort verlaesst das Bild ...');
  assert.match(label, /clip:\s*rect\(0,\s*0,\s*0,\s*0\)/, '... aber nicht den Baum (sr-only, nicht display:none)');
  assert.doesNotMatch(label, /display:\s*none/);
  const row = rule('.modal-panel__footer.modal-panel__footer--one-row');
  assert.match(row, /flex-wrap:\s*nowrap/, 'Speichern steht nie allein in Zeile 2');
  assert.match(rule('.modal-panel__footer.modal-panel__footer--one-row .btn:not(.modal-panel__delete):not(.btn--icon)'),
    /overflow-wrap:\s*anywhere/, 'eine lange Beschriftung bricht innen statt den Fuss nach links hinauszuschieben (#872)');
});

/*
 * F3 (Re-Critique 2026-09-28, A5 P2-4): IN JEDEM FUSS PASST LOESCHEN IN SEINEN
 * KNOPF. Die Detailansicht (components/detail-view/index.ts) baut ihre Knoepfe mit
 * Symbol und einer `.btn__label`-Spanne, nicht mit losem Text. decorateFooterDelete
 * packte nur losen Text in `.modal-panel__delete-label`; das Wort blieb sichtbar
 * und ragte bei 390px aus dem 48px-Quadrat (Kontakt-Detail: Inhalt 72px, der
 * Papierkorb 5px vom Blattrand). Die Regel, die jeder Fuss erfuellen muss: kein
 * sichtbares Wort im Loeschen-Knopf ausserhalb der ausgeblendeten Spanne.
 */
function visibleWordsOutsideLabel(btn) {
  const out = [];
  const walk = (node, hidden) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { if (!hidden && c.textContent.trim()) out.push(c.textContent.trim()); continue; }
      if (c.tagName === 'SVG' || c.tagName === 'I') continue;
      const inLabel = hidden || c.classList.contains('modal-panel__delete-label');
      if (!inLabel && !c.childNodes.length && c.textContent.trim()) out.push(c.textContent.trim());
      walk(c, inLabel);
    }
  };
  walk(btn, false);
  return out;
}

test('F3: in jedem Fuss liegt das Wort des Loeschen-Knopfs in der ausgeblendeten Spanne - auch mit .btn__label', async () => {
  const { el, withText } = fussAttrappe();
  const savedCreate = global.document.createElement;
  const savedWindow = globalThis.window;
  global.document.createElement = (tag) => el(tag);
  globalThis.window = {};
  try {
    const cases = {
      // Die Form aus detail-view.ts: Symbol + .btn__label.
      detailansicht: () => el('button', { cls: ['btn', 'btn--danger-outline'], kids: [
        el('i', { data: { lucide: 'trash-2' } }),
        el('span', { cls: ['btn__label'], text: 'Loeschen' }),
      ] }),
      // Die Form der Formular-Dialoge: loser Text.
      formular: () => withText(el('button', { cls: ['btn', 'btn--danger-outline'] }), 'Loeschen'),
      // Symbol und loser Text gemischt.
      gemischt: () => withText(el('button', { cls: ['btn', 'btn--danger-outline'], kids: [el('i', { data: { lucide: 'trash-2' } })] }), 'Loeschen'),
    };
    for (const [name, make] of Object.entries(cases)) {
      const del = make();
      const footer = el('div', { cls: ['modal-panel__footer', 'detail-view__footer'], kids: [del, withText(el('button', { cls: ['btn', 'btn--primary'] }), 'Bearbeiten')] });
      el('div', { cls: ['modal-panel'], kids: [el('h2', { cls: ['modal-panel__title'], text: 'Dr. Anna Weber' }), footer] });
      decorateFooterDelete(footer);
      assert.ok(del.classList.contains('modal-panel__delete'), `${name}: nicht erkannt`);
      assert.deepEqual(visibleWordsOutsideLabel(del), [],
        `${name}: das Wort bleibt sichtbar und sprengt mobil das 48px-Quadrat`);
      const labels = del.querySelectorAll('.modal-panel__delete-label');
      assert.equal(labels.length, 1, `${name}: genau eine Wortspanne`);
      assert.equal(labels[0].textContent, 'Loeschen', `${name}: das Wort bleibt fuer den Screenreader im Baum`);
      decorateFooterDelete(footer);
      assert.equal(del.querySelectorAll('.modal-panel__delete-label').length, 1, `${name}: idempotent`);
    }
  } finally {
    global.document.createElement = savedCreate;
    globalThis.window = savedWindow;
  }
});

/*
 * LOESCHEN STEHT IM DIALOGFUSS AM ANFANG (Re-Critique 2026-09-28, A2 P1-2).
 * Der Termindialog - das Vorbild des Kanons - stellte "Loeschen" 12px neben
 * "Abbrechen" an den rechten Rand, weil der Fuss rechtsbuendig ist und nur
 * wer den Knopf selbst wegschob (`style="margin-inline-end:auto"`, zwanzig
 * Module), ihn links hatte. Die Zusage gilt fuer JEDEN Fuss mit Loeschen:
 * (1) EINE Regel in layout.css schiebt den erkannten Knopf (und seine Gruppe)
 * an den Anfang, (2) in jedem Fuss-Markup ist Loeschen der erste Knopf -
 * sonst schoebe die Regel Abbrechen mit nach links.
 */
function footerChunks(source) {
  const chunks = [];
  for (const m of source.matchAll(/<div class="modal-panel__footer[^"]*"[^>]*>/g)) {
    let depth = 0;
    let end = source.length;
    const tokens = /<div\b|<\/div>/g;
    tokens.lastIndex = m.index;
    for (let t = tokens.exec(source); t; t = tokens.exec(source)) {
      depth += t[0] === '</div>' ? -1 : 1;
      if (depth === 0) { end = t.index; break; }
    }
    chunks.push(source.slice(m.index, end));
  }
  return chunks;
}

const DELETE_BUTTON = /class="[^"]*\bbtn--danger-(?:outline|ghost)\b|data-footer-delete(?!="off")/;

test('A2 P1-2: in jedem Dialogfuss steht Loeschen am Anfang, Abbrechen und Primaer am Ende', async () => {
  const { join, relative } = await import('node:path');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = appSources().map((file) => join(root, 'public', file));

  const rules = [...eachRule(layoutCss)].filter((r) => !r.at.length && /margin-inline-end:\s*auto/.test(r.body));
  const selectors = rules.flatMap((r) => r.selector.split(',').map((s) => s.trim().replace(/\s+/g, ' ')));
  const globalRule = selectors.includes('.modal-panel__footer > .modal-panel__delete')
    && selectors.includes('.modal-panel__footer > :has(> .modal-panel__delete)');

  let seen = 0;
  const notFirst = [];
  const notStart = [];
  for (const path of files) {
    const file = relative(root, path);
    for (const chunk of footerChunks(readFileSync(path, 'utf8'))) {
      const buttons = [...chunk.matchAll(/<button\b[^>]*>/g)].map((b) => b[0]);
      const del = buttons.findIndex((b) => DELETE_BUTTON.test(b));
      if (del < 0) continue;
      seen += 1;
      if (del !== 0) notFirst.push(file);
      const own = /margin-inline-end:\s*auto/.test(buttons[del])
        || /<div[^>]*margin-inline-end:\s*auto[^>]*>\s*(?:\$\{[^`]*`)?\s*<button[^>]*btn--danger/.test(chunk);
      if (!globalRule && !own) notStart.push(file);
    }
  }
  assert.ok(seen >= 15, `nur ${seen} Fuesse mit Loeschen gefunden - der Guard waere blind`);
  assert.deepEqual(notFirst, [], 'Loeschen ist nicht der erste Knopf im Fuss - die Regel schoebe Abbrechen mit nach links');
  assert.deepEqual(notStart, [], 'hier steht Loeschen neben Abbrechen am Ende statt am Anfang');
  assert.ok(globalRule, 'die eine Regel in layout.css fehlt - jeder neue Fuss muesste wieder selbst schieben');
});

// S-14: ein verstecktes Feld, das ein Segment beschreibt, ist nichts Getipptes. Der Wechsel der Art im
// Schichtplan (test-schedule-dialogs.js) baut auf diese Regel des Modals.
test('S-14: data-dirty-ignore nimmt ein Feld aus dem Schnappschuss, jede Art von Feld', async () => {
  const { parseHtml } = await import('./css-cascade.js');
  const { serializeForm } = modalInternals;
  const form = /** @type {any} */ (parseHtml('<input name="mode" value="a" data-dirty-ignore><select name="s" data-dirty-ignore></select><textarea name="n" data-dirty-ignore></textarea><input name="title" value="x">'));
  assert.equal(serializeForm(form), 'title=x');
  form.querySelector('[name="mode"]').value = 'b';
  assert.equal(serializeForm(form), 'title=x', 'ein Segmentwechsel ist keine Aenderung');
  form.querySelector('[name="title"]').value = 'y';
  assert.equal(serializeForm(form), 'title=y');
});

// --------------------------------------------------------
// #1775: der Verwerfen-Schutz liest Haken mit
// --------------------------------------------------------
// serializeForm() verglich je Feld `value`. Eine Checkbox behaelt ihren Wert
// ("on"), ob gesetzt oder nicht - wer NUR einen Haken umlegte ("Aktiv" im
// Schichtplan, die Feld-Schalter einer Schichtart) und schloss, verlor die
// Aenderung ohne Rueckfrage. Gefahren wird die echte Funktion an Feldern, die
// tragen, was sie liest.
test('#1775: der Schnappschuss des Verwerfen-Schutzes unterscheidet gesetzte von ungesetzten Haken', () => {
  const { serializeForm } = modalInternals;
  const field = (props) => ({ name: '', id: '', value: '', type: 'text', checked: false, ...props });
  const form = (fields) => ({ querySelectorAll: () => fields });

  // Checkbox: derselbe Wert, anderer Zustand.
  const active = field({ type: 'checkbox', id: 'pattern-active', value: 'on', checked: true });
  const before = serializeForm(form([field({ name: 'name', value: 'Frueh' }), active]));
  active.checked = false;
  const after = serializeForm(form([field({ name: 'name', value: 'Frueh' }), active]));
  assert.notEqual(after, before, 'ein umgelegter Haken ist eine Aenderung');
  active.checked = true;
  assert.equal(serializeForm(form([field({ name: 'name', value: 'Frueh' }), active])), before,
    'zurueckgelegt ist es wieder der Stand vom Oeffnen - keine Rueckfrage');

  // Radios: die Gruppe teilt den Namen, die Wahl steht nur in `checked`.
  const all = field({ type: 'radio', name: 'cal-scope', value: 'all', checked: true });
  const mine = field({ type: 'radio', name: 'cal-scope', value: 'mine', checked: false });
  const radiosBefore = serializeForm(form([all, mine]));
  all.checked = false; mine.checked = true;
  assert.notEqual(serializeForm(form([all, mine])), radiosBefore, 'eine andere Wahl in der Radiogruppe ist eine Aenderung');

  // Haken ohne Namen und ohne id (die Feld-Schalter einer Schichtart tragen
  // nur ein data-Attribut): der Zustand zaehlt trotzdem.
  const overlay = field({ type: 'checkbox', value: 'on', checked: false });
  const unnamedBefore = serializeForm(form([overlay]));
  overlay.checked = true;
  assert.notEqual(serializeForm(form([overlay])), unnamedBefore);

  // Was kein Haken ist, bleibt, wie es war: `checked` eines Textfelds, eines
  // Selects oder eines verborgenen Felds geht nicht in den Vergleich ein.
  for (const type of ['text', 'hidden', 'number', 'select-one', 'textarea']) {
    const plain = field({ type, name: 'f', value: 'x', checked: false });
    const plainBefore = serializeForm(form([plain]));
    assert.equal(plainBefore, 'f=x', `${type}: Name und Wert, sonst nichts`);
    plain.checked = true;
    assert.equal(serializeForm(form([plain])), plainBefore);
  }
});

// Ein Blatt, dessen Haken SOFORT speichern, hat nichts zu verwerfen - mit dem
// Schnappschuss oben fragte sein Schliessen sonst nach einem Verlust, den es
// nicht gibt. Die Teilnehmer der Belohnungen sind so ein Blatt (PUT je Haken).
test('#1775: das Teilnehmer-Blatt der Belohnungen ist ein Ansichtsblatt (dirtyGuard: false)', () => {
  const rewards = pageSource('rewards');
  const start = rewards.indexOf("title: t('rewards.manageParticipants'),");
  assert.ok(start > 0, 'das Blatt heisst noch so');
  const sheet = rewards.slice(start, rewards.indexOf('async function openMemberDetail', start));
  assert.match(sheet, /cb\.addEventListener\('change', async \(\) => \{[\s\S]*?await api\.put\(`\/rewards\/participants\//, 'Vorbedingung: der Haken speichert sofort');
  assert.match(sheet.replace(/^\s*\/\/.*$/gm, ''), /^\s*dirtyGuard: false,$/m);
});

// --------------------------------------------------------
// #1784: die Dirty-Basis je Element aendert nichts fuer Dialoge, die nie tauschen
// --------------------------------------------------------

/* AEQUIVALENZ ZUR ALTEN FASSUNG. Bis #1784 war die Basis EIN Text - der Stand
 * von serializeForm() beim Oeffnen - und "schmutzig" hiess: der Text von jetzt
 * ist ein anderer. Seitdem steht die Basis je Element da, damit
 * swapFieldsKeepingDirtyBase() Felder nachtragen kann. Fuer jeden Dialog, der
 * die Funktion nie ruft, muss isFormDirty() dasselbe sagen wie vorher: nach
 * jedem Schritt jedes Ablaufs wird der echte Waechter gegen die alte
 * Textfassung gehalten - und gegen das, was dort herauskommen MUSS, sonst
 * waeren zwei gleich falsche Antworten ein gruener Test. */
test('#1784: isFormDirty() urteilt ohne Tausch exakt wie der Textvergleich davor', () => {
  const { serializeForm, isFormDirty, adoptOverlayForTest, releaseOverlayForTest } = modalInternals;
  const text = (name, value = '') => ({ type: 'text', name, id: '', value });
  const box = (value, checked = false) => ({ type: 'checkbox', name: '', id: '', value, checked });
  const radio = (value, checked = false) => ({ type: 'radio', name: 'scope', id: '', value, checked });

  // Jeder Ablauf: die Felder beim Oeffnen und Schritte [was geschieht, erwartet schmutzig].
  const ablaeufe = {
    'leeres Formular': () => {
      const f = [];
      return [f, [
        [() => {}, false],
        [() => { f.push(text('spaet')); }, true],
        [() => { f.pop(); }, false],
      ]];
    },
    'unbenannte Felder': () => {
      const [a, b] = [text('', 'eins'), text('', 'zwei')];
      const f = [a, b];
      return [f, [
        [() => { a.value = 'zwei'; b.value = 'eins'; }, true],
        [() => { a.value = 'eins'; b.value = 'zwei'; }, false],
        [() => { a.value = 'eins&=zwei'; }, true],
      ]];
    },
    'Checkbox und Radiogruppe': () => {
      const [haken, alle, meine] = [box('on'), radio('all', true), radio('mine')];
      const f = [haken, alle, meine];
      return [f, [
        [() => { haken.checked = true; }, true],
        [() => { haken.checked = false; }, false],
        [() => { alle.checked = false; meine.checked = true; }, true],
        [() => { alle.checked = true; meine.checked = false; }, false],
      ]];
    },
    'Umsortieren': () => {
      const [a, b, c] = [text('a', '1'), text('b', '2'), text('c', '3')];
      const f = [a, b, c];
      return [f, [
        [() => { f.splice(0, 3, c, a, b); }, true],
        [() => { f.splice(0, 3, a, b, c); }, false],
        // Zwei Zeilen mit gleichem Namen und gleichem Wert zu tauschen war nie
        // eine Aenderung - der Text ist derselbe.
        [() => { b.name = 'a'; b.value = '1'; }, true],
        [() => { f.splice(0, 3, b, a, c); }, true],
      ]];
    },
    'Zeile hinzu und weg': () => {
      const [a, b] = [text('titel', 'Suppe'), text('zutat', 'Linsen')];
      const neu = text('zutat', '');
      const f = [a, b];
      return [f, [
        [() => { f.push(neu); }, true],
        [() => { f.pop(); }, false],
        [() => { f.splice(1, 1); }, true],
        // Ein ANDERES Element mit demselben Namen und Wert an derselben Stelle
        // ist fuer den Waechter dieselbe Zeile - wie im Textvergleich.
        [() => { f.push(text('zutat', 'Linsen')); }, false],
      ]];
    },
  };

  for (const [name, bau] of Object.entries(ablaeufe)) {
    const [felder, schritte] = bau();
    const panel = { querySelectorAll: () => felder.slice() };
    const alt = serializeForm(panel);
    adoptOverlayForTest({ querySelector: () => panel });
    try {
      assert.equal(isFormDirty(panel), false, `${name}: frisch geoeffnet ist sauber`);
      schritte.forEach(([schritt, erwartet], i) => {
        schritt();
        const vorher = serializeForm(panel) !== alt;
        assert.equal(vorher, erwartet, `${name}, Schritt ${i + 1}: der Textvergleich sagt ${erwartet}`);
        assert.equal(isFormDirty(panel), vorher, `${name}, Schritt ${i + 1}: der Waechter sagt dasselbe`);
      });
    } finally {
      releaseOverlayForTest();
    }
  }
});

// --------------------------------------------------------
// Die gehobene Fusszeile bindet ihre Knoepfe an das richtige Formular (#1976)
// --------------------------------------------------------

/**
 * Baut ein Panel mit Rumpf > Formular > Fusszeile, wie `openModal()` es vor
 * `mountFooter()` vorfindet. Die Attrappe aus `fussAttrappe()` kennt keinen
 * Nachfahren-Selektor, darum beantwortet das Panel die beiden Abfragen von
 * `mountFooter()`/`collapseEmptyBody()` selbst.
 */
function panelMitFormular({ formAttrs = {}, fields = [] } = {}) {
  const { el, withText } = fussAttrappe();
  const cancel = withText(el('button', { cls: ['btn', 'btn--secondary'], attrs: { type: 'button' } }), 'Abbrechen');
  const save = withText(el('button', { cls: ['btn', 'btn--primary'], attrs: { type: 'submit' } }), 'Hinzufuegen');
  const footer = el('div', { cls: ['modal-panel__footer'], kids: [cancel, save] });
  footer.removeAttribute = (n) => { delete footer.attrs[n]; };
  const form = el('form', { attrs: formAttrs, kids: [...fields, footer] });
  const body = el('div', { cls: ['modal-panel__body'], kids: [form] });
  body.children = body.childNodes;
  const panel = el('div', { cls: ['modal-panel'], kids: [body] });
  panel.children = panel.childNodes;
  panel.querySelectorAll = (s) => (s === '.modal-panel__body .modal-panel__footer' ? [footer] : []);
  panel.querySelector = (s) => (s === '.modal-panel__body' ? body : null);
  return { el, panel, form, footer, buttons: [cancel, save] };
}

test('#1976: ein Feld name="id" ueberdeckt form.id - die Knoepfe zeigen trotzdem auf das Formular', async () => {
  const { el } = fussAttrappe();
  const hidden = el('input', { attrs: { type: 'hidden', name: 'id', value: '' } });
  const { panel, form, footer, buttons } = panelMitFormular({
    formAttrs: { id: 'housekeeping-worker-form' }, fields: [hidden],
  });
  // So liefert der Browser es: benannte Felder ueberdecken gleichnamige
  // Eigenschaften eines <form> (gemessen im Haushaltshilfe-Dialog).
  Object.defineProperty(form, 'id', { get: () => hidden, set: () => {}, configurable: true });

  assert.equal(mountFooter(panel), footer);
  for (const b of buttons) {
    assert.equal(b.getAttribute('form'), 'housekeeping-worker-form',
      'der Knopf muss das Formular per id finden, nicht "[object HTMLInputElement]"');
  }
  assert.equal(form.getAttribute('id'), 'housekeeping-worker-form', 'die id des Formulars bleibt');
});

test('#1976: ein Formular ohne id bekommt eine, und die Knoepfe zeigen auf genau diese', async () => {
  const { panel, form, buttons } = panelMitFormular();
  mountFooter(panel);
  const id = form.getAttribute('id');
  assert.match(id ?? '', /^modal-form-\d+$/);
  for (const b of buttons) assert.equal(b.getAttribute('form'), id);
});


// ── Alle Feldfehler auf einmal (Critique R19, 2026-10-16) ───────────────────
//
// Der Budget-Dialog pruefte Titel -> Betrag -> Kategorie und brach beim ersten
// Fehler ab, obwohl der Betrag oben steht: ein Fehler je Klick, und der Fokus
// sprang in Pruefreihenfolge statt in Bildreihenfolge.
function fakeField(id, position) {
  const classes = new Set();
  const attrs = {};
  const field = {
    id,
    position,
    focused: 0,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    setAttribute: (k, v) => { attrs[k] = v; },
    getAttribute: (k) => attrs[k] ?? null,
    addEventListener() {},
    removeEventListener() {},
    matches: () => true,
    focus() { field.focused += 1; },
    // Wie Node.compareDocumentPosition: 4 = das andere steht dahinter.
    compareDocumentPosition: (other) => (other.position > position ? 4 : 2),
  };
  field.closest = () => field;
  field.attrs = attrs;
  field.classes = classes;
  return field;
}

test('reportFieldErrors: meldet jeden Fehler und fokussiert das erste Feld im Bild', () => {
  const amount = fakeField('amount', 1);
  const title = fakeField('title', 2);
  const category = fakeField('category', 3);
  // In Pruefreihenfolge: Titel zuerst - im Bild steht der Betrag oben.
  const any = reportFieldErrors([
    [title, 'Titel fehlt'],
    false,
    [amount, 'Betrag fehlt'],
    null,
    [category, 'Kategorie fehlt'],
    [amount, 'zweite Meldung am selben Feld'],
  ]);
  assert.equal(any, true);
  for (const f of [amount, title, category]) {
    assert.equal(f.attrs['aria-invalid'], 'true', `${f.id} nicht als fehlerhaft markiert`);
    assert.ok(f.classes.has('form-field--error'), `${f.id} ohne Fehlerrahmen`);
  }
  assert.deepEqual([amount.focused, title.focused, category.focused], [1, 0, 0],
    'der Fokus gehoert dem ersten Feld in Dokumentreihenfolge, und nur ihm');
});

/* DIE REGELN DES MARKUPS, IN DER STIMME DER APP (Critique R21, a5). Die
 * Gesundheitsformulare tragen jetzt `novalidate`; was `required`, `min`,
 * `max`, `step` und der Zahltyp verlangen, liest constraintErrors() aus dem
 * ValidityState und gibt es reportFieldErrors() - statt einer Browser-Blase.
 * Ein Feld, das nicht gezeichnet ist, zaehlt nicht (sein Wert geht nicht mit);
 * eines in einem zugeklappten Aufklapper zaehlt, und der Aufklapper geht auf;
 * die inneren Felder des Datumsfelds prueft das Datumsfeld selbst. */
function constraintField({ validity = {}, min = '', max = '', step = '', rendered = true, folded = null, inDatepicker = false, willValidate = true } = {}) {
  return {
    willValidate,
    validity: { valid: !Object.values(validity).some(Boolean), ...validity },
    min, max, step,
    getClientRects: () => (rendered || (folded && folded.open) ? [{}] : []),
    closest: (sel) => {
      if (sel === 'yuvomi-datepicker') return inDatepicker ? {} : null;
      if (sel === 'details:not([open])') return folded && !folded.open ? folded : null;
      return null;
    },
  };
}

test('constraintErrors: required, Zahl, min, max, step - am Feld, in der Stimme der App (Critique R21)', () => {
  const missing = constraintField({ validity: { valueMissing: true } });
  const bad = constraintField({ validity: { badInput: true } });
  const low = constraintField({ validity: { rangeUnderflow: true }, min: '0.01' });
  const high = constraintField({ validity: { rangeOverflow: true }, max: '24' });
  const whole = constraintField({ validity: { stepMismatch: true }, step: '1' });
  const step = constraintField({ validity: { stepMismatch: true }, step: '0.5' });
  const other = constraintField({ validity: { typeMismatch: true } });
  const fine = constraintField();
  const form = { elements: [missing, bad, low, high, whole, step, other, fine] };
  const found = /** @type {Array<[any, string]>} */ (constraintErrors(form));
  assert.deepEqual(found.map(([el]) => form.elements.indexOf(el)), [0, 1, 2, 3, 4, 5, 6], 'jedes ungueltige Feld, das gueltige nicht');
  assert.deepEqual(found.map(([, msg]) => msg), [
    'common.required',
    'common.fieldNumber',
    'common.fieldMin{"min":"0,01"}',
    'common.fieldMax{"max":"24"}',
    'common.fieldWholeNumber',
    'common.fieldStep{"step":"0,5"}',
    'common.fieldInvalid',
  ], 'die Grenze steht als Zahl der Format-Locale da');
  assert.deepEqual(constraintErrors(null), [], 'ohne Formular nichts');
  assert.deepEqual(constraintErrors({}), [], 'ein Panel ohne elements meldet nichts');
});

test('constraintErrors: Ungezeichnetes zaehlt nicht, Zugeklapptes klappt auf, das Datumsfeld prueft selbst (Critique R21)', () => {
  const hidden = constraintField({ validity: { valueMissing: true }, rendered: false });
  const details = { open: false };
  const folded = constraintField({ validity: { rangeUnderflow: true }, min: '1', rendered: false, folded: details });
  const inner = constraintField({ validity: { rangeUnderflow: true }, min: '2026-01-01', inDatepicker: true });
  const disabled = constraintField({ validity: { valueMissing: true }, willValidate: false });
  const found = /** @type {Array<[unknown, string]>} */ (constraintErrors({ elements: [hidden, folded, inner, disabled] }));
  assert.deepEqual(found.map(([el]) => el), [folded], 'nur das Feld hinter dem Aufklapper');
  assert.equal(details.open, true, 'der Aufklapper geht auf, damit die Meldung zu sehen ist');

  const nowhere = { open: false };
  const stillHidden = constraintField({ validity: { valueMissing: true }, rendered: false, folded: nowhere });
  stillHidden.getClientRects = () => [];
  assert.deepEqual(constraintErrors({ elements: [stillHidden] }), [], 'auch aufgeklappt unsichtbar: kein Feld, das jemand sieht');
  assert.equal(nowhere.open, false, 'und der Aufklapper geht wieder zu');
});

test('reportFieldErrors: ohne Fehler meldet es nichts und sagt false', () => {
  const field = fakeField('x', 1);
  assert.equal(reportFieldErrors([false, null, [null, 'Feld fehlt'], undefined]), false);
  assert.equal(reportFieldErrors([]), false);
  assert.equal(field.focused, 0);
});

// ── Eine Ansage beim Speichern (Critique R19 Nachlese) ──────────────────────
//
// Gemessen am leeren Budget-Dialog: drei sichtbare role="alert" auf einmal,
// und der Fokus auf dem Betrag las dessen Meldung ueber aria-describedby ein
// zweites Mal (Guide accessible-error-announcement: "avoid double
// announcement"). Springt der Fokus aufs Feld, ist die Meldung keine
// Live-Region; nur ein Feld, das seine Beschreibung beim Fokus nicht selbst
// liest (Datepicker), behaelt sie - und beim Verlassen (Blur) bleibt sie eine.
function ariaField(id, position, { native = true } = {}) {
  const attrs = {};
  const children = [];
  const classes = new Set();
  const group = {
    dataset: {},
    offsetWidth: 0,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)) },
    querySelector: (sel) => children.find((c) => `.${c.className}` === sel) ?? null,
    appendChild: (node) => { children.push(node); return node; },
  };
  const field = {
    id, position, value: '', focused: 0,
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k] ?? null,
    removeAttribute: (k) => { delete attrs[k]; },
    addEventListener() {}, removeEventListener() {},
    matches: (sel) => native && /input/.test(sel),
    querySelector: () => null,
    closest: () => group,
    focus() { field.focused += 1; },
    compareDocumentPosition: (other) => (other.position > position ? 4 : 2),
    message: () => children.find((c) => c.className === 'form-field__error'),
  };
  return field;
}

function withAttrDocument(fn) {
  const before = global.document.createElement;
  global.document.createElement = (tag) => {
    const attrs = {};
    return {
      tagName: tag.toUpperCase(), className: '', id: '', textContent: '', dataset: {},
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => attrs[k] ?? null,
      removeAttribute: (k) => { delete attrs[k]; },
    };
  };
  try { return fn(); } finally { global.document.createElement = before; }
}

test('reportFieldErrors: beim Speichern keine Alarm-Rolle neben dem Fokus, ausser am Datepicker', () => withAttrDocument(() => {
  const amount = ariaField('amount', 1);
  const title = ariaField('title', 2);
  reportFieldErrors([[title, 'Titel fehlt'], [amount, 'Betrag fehlt']]);
  assert.equal(amount.focused, 1);
  assert.equal(amount.message().getAttribute('role'), null, 'der fokussierte Betrag sagt seine Meldung doppelt an');
  assert.equal(title.message().getAttribute('role'), null, 'eine zweite Meldung laeuft als Alarm in die erste');
  assert.match(amount.getAttribute('aria-describedby'), /amount-error/, 'die Meldung haengt nicht mehr am Feld');

  const date = ariaField('date', 1, { native: false });
  const other = ariaField('other', 2);
  reportFieldErrors([[other, 'x'], [date, 'Datum fehlt']]);
  assert.equal(date.message().getAttribute('role'), 'alert', 'der Datepicker liest seine Beschreibung beim Fokus nicht - er braucht den Alarm');
  assert.equal(other.message().getAttribute('role'), null);
}));

test('reportFieldError ohne Fokussprung bleibt eine Live-Region (Critique R19 Nachlese)', async () => {
  const { reportFieldError } = takesFakes(await import('../public/components/form-feedback.ts'));
  withAttrDocument(() => {
    const quiet = ariaField('a', 1);
    reportFieldError(quiet, 'x', { focus: false });
    assert.equal(quiet.message().getAttribute('role'), 'alert', 'ohne Fokus hoert niemand die Meldung');
    const jumped = ariaField('b', 1);
    reportFieldError(jumped, 'y');
    assert.equal(jumped.focused, 1);
    assert.equal(jumped.message().getAttribute('role'), null, 'Fokus und Alarm sagen dieselbe Meldung zweimal');
  });
});

test('validateAll: beim Absenden keine Alarm-Rolle je leerem Pflichtfeld (Critique R19 Nachlese)', () => withAttrDocument(() => {
  const a = ariaField('first', 1);
  const b = ariaField('second', 2);
  // _validateField liest closest('.form-field') und toggelt Klassen am Traeger.
  assert.equal(validateAll({ querySelectorAll: () => [a, b] }), false);
  assert.equal(a.focused, 1);
  assert.equal(a.message().getAttribute('role'), null);
  assert.equal(b.message().getAttribute('role'), null, 'zwei Alarme laufen beim Absenden ineinander');
}));

// R19 (Einstellungen B7): in der Formularzeile (`.form-row`) steht das Feld in
// der rechten Spalte. Die Meldung direkt hinter dem Feld drueckte es auf 52px
// (CardDAV-Dialog bei 390) - sie gehoert unter die Zeile, ueber beide Spalten.
test('wireBlurValidation: in einer Formularzeile steht die Meldung unter der Zeile, nicht neben dem Feld', () => {
  const place = (asRow) => {
    const input = makeInput({ value: '' });
    input.id = asRow ? 'row-field' : 'stacked-field';
    if (asRow) input._field.classList.add('form-row');
    let besideField = 0;
    input.insertAdjacentElement = () => { besideField += 1; };
    wireBlurValidation(makeContainer([input]));
    input._listeners['input']();
    input._listeners['blur']();
    return { besideField, inRow: input._field._children.some((c) => c.className === 'form-field__error') };
  };
  assert.deepEqual(place(true), { besideField: 0, inRow: true }, 'Zeile: ans Ende der Zeile');
  assert.deepEqual(place(false), { besideField: 1, inRow: false }, 'gestapeltes Feld: direkt hinter das Feld wie bisher');
});

// Codex-Review PR #2053, zweite Runde: ein Handler, der denselben Wert neu
// prueft (die Ortssuche), raeumt den alten Fehler ohne Eingabe im Feld.
test('clearFieldError: nimmt Rahmen und aria-invalid, die reportFieldError gesetzt hat', () => {
  const field = fakeField('place', 1);
  reportFieldError(field, 'Ort nicht gefunden', { focus: false });
  assert.equal(field.attrs['aria-invalid'], 'true', 'Reichweite: der Fehler steht');
  assert.ok(field.classes.has('form-field--error'));
  clearFieldError(field);
  assert.equal(field.attrs['aria-invalid'], 'false');
  assert.equal(field.classes.has('form-field--error'), false);
  clearFieldError(null);
});

/* „WEITERE ANGABEN" KLAPPT INS BILD, NICHT UNTER DEN FUSS (Critique R21, a4).
 * Im Buchungsdialog am Telefon ging der Aufklapper auf, und alles Neue lag
 * unter der festen Fusszeile (0 von 5 Zeilen sichtbar). Nach dem Tipp rollt
 * der Scrollbereich so weit, dass das Neue ueber dem Fuss steht - aber nie so
 * weit, dass die Beschriftung oben hinausrollt. Nur nach einem Tipp: ein
 * offen geladener Aufklapper verschiebt nichts. */
test('Weitere Angaben: nach dem Tipp rollt der Dialog das Neue ueber den Fuss, die Beschriftung bleibt im Bild (Critique R21)', async () => {
  const listeners = {};
  const rect = (top, bottom) => ({ top, bottom });
  const scrolled = [];
  const scroller = {
    getBoundingClientRect: () => rect(160, 760),
    scrollBy: (opts) => scrolled.push(opts),
  };
  const summary = { getBoundingClientRect: () => rect(720, 760) };
  const body = { getBoundingClientRect: () => rect(760, 1300) };
  const details = {
    open: false,
    querySelector: (sel) => (sel === '.form-advanced__body' ? body : sel === 'summary' ? summary : null),
    closest: (sel) => (sel === '.modal-panel__body' ? scroller : null),
  };
  summary.parentElement = details;
  const target = { closest: (sel) => (sel === 'details.form-advanced > summary' ? summary : null) };
  const footer = { getBoundingClientRect: () => rect(758, 830) };
  const panel = {
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
    querySelector: (sel) => (sel === '.modal-panel__footer' ? footer : null),
  };
  const prevRaf = globalThis.requestAnimationFrame;
  const prevGcs = globalThis.getComputedStyle;
  const prevDoc = globalThis.document;
  const prevElement = globalThis.Element;
  globalThis.requestAnimationFrame = (fn) => fn();
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '16px' });
  globalThis.document = { ...(prevDoc ?? {}), documentElement: {} };
  if (!globalThis.Element) globalThis.Element = class {};
  Object.setPrototypeOf(target, globalThis.Element.prototype);
  try {
    modalInternals.wireAdvancedReveal(panel);
    // Offen geladen (kein Tipp davor): nichts rollt.
    details.open = true;
    for (const fn of listeners.toggle) fn({ target: details });
    assert.equal(scrolled.length, 0, 'ein offen geladener Aufklapper verschiebt den Dialog nicht');

    // Getippt: der Dialog rollt - so weit, wie die Beschriftung im Bild bleibt.
    details.open = false;
    for (const fn of listeners.click) fn({ target });
    details.open = true;
    for (const fn of listeners.toggle) fn({ target: details });
    assert.equal(scrolled.length, 1, 'nach dem Tipp rollt der Scrollbereich');
    // Gebraucht: 1300 + 16 - 758 = 558; Platz bis zur Beschriftung: 720 - 160 = 560.
    assert.equal(scrolled[0].top, 558, 'das Neue steht ganz ueber dem Fuss');

    // Ein langer Inhalt: die Beschriftung bleibt oben im Bild.
    body.getBoundingClientRect = () => rect(760, 2400);
    details.open = false;
    for (const fn of listeners.click) fn({ target });
    details.open = true;
    for (const fn of listeners.toggle) fn({ target: details });
    assert.equal(scrolled[1].top, 560, 'nie weiter, als die Beschriftung oben stehen bleibt');

    // Zuklappen rollt nichts.
    for (const fn of listeners.click) fn({ target });
    details.open = false;
    for (const fn of listeners.toggle) fn({ target: details });
    assert.equal(scrolled.length, 2);
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.getComputedStyle = prevGcs;
    globalThis.document = prevDoc;
    if (!prevElement) delete globalThis.Element; else globalThis.Element = prevElement;
  }
});

// R21 S7 (Critique a3): der Fokus-Helfer zentrierte JEDES Feld nach 300ms -
// auch den 300px hohen Notiztext, der oben im Blatt schon im Bild stand: der
// Koerper rollte 54px, und der Umschalter Lesen/Bearbeiten lag 38 von 48px
// unter dem Blattkopf (gemessen 390x844, im Browser nachgeprueft: 38 -> 0).
test('R21 S7: ein Feld, das schon oben im Blatt steht, rollt den Koerper nicht', () => {
  const src = modalAndFocusSource();
  const fn = src.slice(src.indexOf('function onInputFocus('), src.indexOf("container.addEventListener('focusin', onInputFocus);"));
  assert.match(fn, /\(e\.target as Element\)\.closest\('\.modal-panel__body'\)/, 'gemessen wird am Scrollport des Blatts');
  assert.match(fn, /if \(top >= box\.top && top < box\.top \+ box\.height \/ 2\) return;/, 'oben im Bild bleibt alles stehen');
  assert.ok(fn.indexOf('return;') < fn.indexOf('scrollIntoView'), 'erst pruefen, dann rollen');
});

// Critique R23 (D8): der Erstfokus geht ins erste PFLICHTFELD zum Tippen, dann ins
// erste Feld zum Tippen, erst dann irgendwohin - nicht auf die Logo-Dateiwahl des
// Abos, die Typ-Auswahl des Vitalwerts oder einen Schalter.
test('firstEntryField: Pflichtfeld zum Tippen vor Tippfeld vor Auswahl/Schalter/Datei', async () => {
  const { firstEntryField } = takesFakes(await import('../public/components/dialog-focus.ts'));
  assert.equal(typeof firstEntryField, 'function');
  const asked = [];
  const root = (answers) => ({
    querySelectorAll(sel) { asked.push(sel); const hit = answers.find(([re]) => re(sel))?.[1]; return hit ? [].concat(hit) : []; },
  });
  const required = { id: 'name' };
  const typed = { id: 'qty' };
  const anyField = { id: 'select' };
  // 1. Gibt es ein Pflichtfeld zum Tippen, gewinnt es - die erste Frage gilt ihm.
  assert.equal(firstEntryField(root([[(s) => /\[required\]/.test(s), required], [() => true, anyField]])), required);
  const first = asked[0];
  assert.match(first, /\[required\]/);
  for (const type of ['checkbox', 'radio', 'file', 'color', 'hidden']) {
    assert.match(first, new RegExp(`:not\\(\\[type="${type}"\\]\\)`), `${type} ist kein Feld zum Tippen`);
  }
  assert.doesNotMatch(first, /\bselect\b/, 'eine Auswahl ist kein Feld zum Tippen');
  // 2. Ohne Pflichtfeld das erste Tippfeld, 3. sonst irgendein Feld.
  asked.length = 0;
  assert.equal(firstEntryField(root([[(s) => !/\[required\]/.test(s) && /textarea/.test(s) && !/select/.test(s), typed], [(s) => /select/.test(s), anyField]])), typed);
  asked.length = 0;
  assert.equal(firstEntryField(root([[(s) => /select/.test(s), anyField]])), anyField);
  assert.equal(asked.length, 3, 'die Auswahl kommt erst als dritte Frage');
  // 4. Ein Feld in einer verborgenen Gruppe zaehlt nicht (Entsorgung: Monatsfelder
  // einer woechentlichen Regel) - sonst liefe der Fokus ins Leere.
  const hidden = { id: 'month-day', closest: (sel) => (/\[hidden\]/.test(sel) ? {} : null) };
  const visible = { id: 'interval', closest: () => null };
  assert.equal(firstEntryField(root([[(s) => !/\[required\]/.test(s) && /textarea/.test(s) && !/select/.test(s), [hidden, visible]]])), visible);
});

test('firstEntryField traegt jeden Erstfokus des Dialogs (Oeffnen, Einfahrt, Bearbeiten)', () => {
  const src = modalAndFocusSource();
  // Oeffnen und Einfahrt fragen seit R23 (D13) beide resolveInitialFocus, das
  // firstEntryField einmal ruft; dazu der Wechsel ins Formular (focusFirstField).
  assert.equal((src.match(/firstEntryField\((?:container|panel)\)/g) ?? []).length, 2);
  assert.equal((src.match(/(?<!function )resolveInitialFocus\((?:container|panel), initialFocus\)/g) ?? []).length, 2,
    'Oeffnen und Einfahrt nehmen denselben Weg');
  assert.doesNotMatch(src, /querySelector\(FIRST_FIELD\) \?\? \w+\.querySelector\(FOCUSABLE\)/);
});

// R23 (Critique G4): ohne Feld fiel der Erstfokus aufs X, und nach einem Tipp
// zeichnete Chromium den Ring daran. Per Zeiger geoeffnet nimmt der Titel den
// Fokus; per Tastatur (der Ausloeser zeigte seinen Ring) bleibt es beim X.
test('Erstfokus: ohne Feld nimmt per Zeiger der Titel den Fokus, per Tastatur das X (R23)', () => {
  for (const keyboard of [false, true]) {
    const lage = erstfokusLage();
    try {
      const attrs = new Map();
      const titel = { id: 'title', isConnected: true, hasAttribute: (n) => attrs.has(n), setAttribute: (n, v) => attrs.set(n, v), focus() { global.document.activeElement = titel; } };
      const x = { id: 'close', isConnected: true, matches: (sel) => sel === '.modal-panel__close', focus() { global.document.activeElement = x; } };
      lage.container.querySelector = (sel) => (sel === '.modal-panel__title' ? titel : null);
      const ausloeser = lage.knoten('zeile', false);
      ausloeser.matches = (sel) => sel === ':focus-visible' && keyboard;
      global.document.activeElement = ausloeser;
      modalInternals.applyInitialFocus(lage.container, x);
      lage.ausloesen();
      if (keyboard) {
        assert.equal(global.document.activeElement, x, 'per Tastatur: das X, mit Ring');
      } else {
        assert.equal(global.document.activeElement, titel, 'per Zeiger: der Titel');
        assert.equal(attrs.get('tabindex'), '-1', 'der Titel wird programmatisch fokussierbar, nicht Teil der Tab-Kette');
      }
    } finally {
      lage.aufraeumen();
    }
  }
  const css = readFileSync(fileURLToPath(new URL('../public/styles/layout.css', import.meta.url)), 'utf8');
  assert.match(css, /\.modal-panel__title\[tabindex="-1"\]:focus \{\s*outline: none;/, 'kein Ring um den Titel');
});

// Phase 4, R3 (criterion K6): the door of the dialog, modal/index.ts, stays narrow. Every
// name it hands out comes from a part beside it; focus lives in components/dialog-focus.ts,
// field errors and button states in components/form-feedback.ts, and callers import them
// there. The ceiling only sinks: what a single caller needs, it imports from its part.
const DOOR_CEILING = 14;

/**
 * The names a module exports, types included. Every export has to have a shape this
 * reader knows; `unread` holds the ones it does not, so none slips past the count.
 * @param {string} source
 */
function doorExports(source) {
  const code = withoutCommentsKeepingLines(source);
  const names = [];
  const foreign = [];
  const unread = [];
  for (const statement of code.split(/(?:^|[;}])\s*export\b/m).slice(1)) {
    const [rest] = statement.split(';');
    const list = rest.match(/^\s*(?:type\s*)?\{([^}]*)\}(?:\s*from\s*['"]([^'"]+)['"])?\s*$/);
    const own = rest.match(/^\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type)\s+(\w+)/);
    if (list) {
      names.push(...list[1].split(',').map((n) => n.trim()).filter(Boolean));
      if (list[2] && !list[2].startsWith('./')) foreign.push(list[2]);
    } else if (own) names.push(own[1]);
    else unread.push(rest.trim().split('\n')[0]);
  }
  return { names, foreign, unread };
}

test('modal/index.ts: at most 14 names, all from the parts beside it (ratchet, K6)', () => {
  const components = new URL('../public/components/', import.meta.url);
  const { names, foreign, unread } = doorExports(readFileSync(fileURLToPath(new URL('modal/index.ts', components)), 'utf8'));
  assert.ok(names.includes('openModal') && names.includes('closeModal'), 'the reader finds the door');
  assert.deepEqual(unread, [], 'the door names what it hands out');
  assert.deepEqual(foreign, [], 'the door hands on nothing from outside its folder');
  assert.equal(new Set(names).size, names.length, 'each name once');
  assert.equal(names.length, DOOR_CEILING, names.length > DOOR_CEILING
    ? 'put the new name in its part and import it there'
    : 'the door got narrower: lower DOOR_CEILING');
});

test('modal/index.ts: the reader of the ratchet sees every form of an export', () => {
  const read = (source) => doorExports(source);
  assert.deepEqual(read("export {\n  a,\n  b as c,\n} from './x.ts';\nexport type { D } from './y.ts';").names, ['a', 'b as c', 'D']);
  assert.deepEqual(read('export async function a() {}\nexport const b = 1;\nexport interface C { x: 1 }\nexport { d };').names, ['a', 'b', 'C', 'd']);
  assert.deepEqual(read("export { a } from '/components/dialog-focus.ts';").foreign, ['/components/dialog-focus.ts']);
  assert.equal(read("export * from './x.ts';").unread.length, 1);
  assert.equal(read('export default a;').unread.length, 1);
  assert.deepEqual(read('// export { a };\n/* export { b }; */').names, []);
});

test('#1630: a dialog\'s beforeClose can refuse closing; a forced close never asks', async () => {
  let asked = 0;
  modalInternals.adoptOverlayForTest({
    querySelector: () => null,
    querySelectorAll: () => [],
    _beforeCloseCallback: async () => { asked += 1; return false; },
  });
  try {
    assert.equal(await closeModal(), false);
    assert.equal(asked, 1);
  } finally {
    modalInternals.releaseOverlayForTest();
  }
});

test('#1630: a swipe on a dialog with beforeClose springs back, so a refused close leaves it on screen', () => {
  const g = /** @type {any} */ (globalThis);
  g.requestAnimationFrame = (/** @type {(at: number) => void} */ fn) => fn(0);
  const overlay = { querySelector: () => null, querySelectorAll: () => [], _beforeCloseCallback: async () => false };
  modalInternals.adoptOverlayForTest(overlay);
  try {
    const sheet = fakeSheet({
      wire: (panel) => modalInternals.wireSheetSwipe(Object.assign(panel, { parentElement: overlay })),
    });
    sheet.start(600);
    sheet.move(720);
    sheet.end(720);
    assert.equal(sheet.translate, '');
  } finally {
    modalInternals.releaseOverlayForTest();
    delete g.requestAnimationFrame;
  }
});
