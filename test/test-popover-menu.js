/**
 * Tests: Tastaturbedienung des geteilten Ueberlaufmenues
 * Modul: /public/utils/popover-menu.ts
 *
 * WARUM ALS VERHALTENSTEST UND NICHT ALS TEXTGUARD: Die Luecke, die diese
 * Suite schliesst, war nicht das Fehlen einer Zeile, sondern das Fehlen einer
 * BEDIENUNG. `role="menu"` sagt der assistiven Technik Pfeiltasten zu; die
 * Popover-API liefert nur Top-Layer, Light-Dismiss und Esc. Der
 * Personen-Umschalter der Gesundheit war bis 2026-08-31 ein `role="tablist"`
 * und bekam seine Pfeiltasten von `wireTablistKeys` - als Menue erbte er die
 * Rollen und verlor die Bedienung. Ein Guard, der nach `ArrowDown` im Quelltext
 * sucht, waere gruen geblieben, sobald der Handler nur noch daneben liegt.
 *
 * Deshalb faehrt die Suite die echten Handler: `installPopoverMenus` bekommt
 * eine Wurzel, die ihre Listener aufhebt, und die Sonden feuern `toggle` und
 * `keydown` wie der Browser. Das DOM darunter ist der kleinstmoegliche Stub -
 * `closest`, `querySelectorAll`, `focus`, `tabIndex`, mehr fasst der Code nicht
 * an. Ein echtes DOM haette eine Fremd-Dependency gekostet, und die Kette ist
 * netzfrei und kommt ohne Browser aus.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// `panel instanceof HTMLElement` steht als Typwaechter in onToggle.
global.HTMLElement = class HTMLElement {};

const { foldSearchItem, installPopoverMenus, pageToolsMenuHtml, popoverMenuHtml, showPopoverMenuAt } = await import('../public/utils/popover-menu.ts');
const { elementOf, splitTop } = await import('./css-cascade.js');
const { inMs, motionCss } = await import('./css-motion.js');
const { PAGES, live, withPage } = await import('./drawn-app.js');

/** Kleinstes Element, das die Selektorwege des Moduls bedient. */
function el(selector, attrs = {}) {
  const node = Object.assign(new global.HTMLElement(), {
    _sel: selector,
    _attrs: { ...attrs },
    parent: null,
    children: [],
    style: {},
    tabIndex: 0,
    focused: false,
    offsetWidth: 200,
    offsetHeight: 48,
    getAttribute(key) { return node._attrs[key] ?? null; },
    setAttribute(key, value) { node._attrs[key] = value; },
    matches(sel) { return node._sel === sel; },
    focus() { node.focused = true; },
    closest(sel) {
      for (let n = node; n; n = n.parent) if (n._sel === sel) return n;
      return null;
    },
    querySelectorAll(sel) {
      const wantsEnabled = sel.includes(':not([disabled])');
      return node.children.filter((c) => c._sel === '.popover-menu__item'
        && (!wantsEnabled || !c.disabled));
    },
    getBoundingClientRect() { return { top: 100, bottom: 140, right: 300, left: 200 }; },
  });
  return node;
}

/** Panel mit `count` Eintraegen; `checkedIndex` traegt aria-checked. */
function makeMenu({ count = 3, checkedIndex = -1, disabledIndex = -1 } = {}) {
  const panel = el('.popover-menu');
  panel.id = 'menu-1';
  for (let i = 0; i < count; i += 1) {
    const item = el('.popover-menu__item',
      i === checkedIndex ? { 'aria-checked': 'true' } : {});
    item.parent = panel;
    item.disabled = i === disabledIndex;
    panel.children.push(item);
  }
  return panel;
}

/** Wurzel, die ihre Listener aufhebt - so wie die Seite sie verdrahtet. */
function makeRoot() {
  const listeners = [];
  const root = {
    dataset: {},
    addEventListener(type, handler, opts) { listeners.push({ type, handler, opts }); },
    fire(type, event) {
      for (const l of listeners) if (l.type === type) l.handler(event);
    },
    has(type) { return listeners.some((l) => l.type === type); },
  };
  installPopoverMenus(root);
  return root;
}

const trigger = el('.popover-menu__trigger');
global.document = { querySelector: () => trigger };
global.window = { innerWidth: 1024, innerHeight: 768 };

const open = (root, panel) => root.fire('toggle', { target: panel, newState: 'open' });

const keydown = (root, target, key) => {
  let prevented = false;
  root.fire('keydown', { target, key, preventDefault() { prevented = true; } });
  return prevented;
};

const focusedIndex = (panel) => panel.children.findIndex((i) => i.focused);
const clearFocus = (panel) => panel.children.forEach((i) => { i.focused = false; });

test('das Oeffnen zieht den Fokus auf den ersten Eintrag', () => {
  const root = makeRoot();
  const panel = makeMenu();
  open(root, panel);
  assert.equal(focusedIndex(panel), 0, 'der Fokus bleibt am Trigger stehen');
});

test('ein Radiomenue oeffnet auf der aktiven Wahl, nicht am Anfang', () => {
  // Wiedererkennen statt Erinnern: der Personen-Umschalter der Gesundheit
  // fuehrt sechs Personen, und die aktive ist der Ausgangspunkt.
  const root = makeRoot();
  const panel = makeMenu({ checkedIndex: 2 });
  open(root, panel);
  assert.equal(focusedIndex(panel), 2);
});

test('Tab fuehrt aus dem Menue hinaus, nicht durch alle Eintraege', () => {
  // Roving Tabindex: genau EIN Eintrag ist tabbable, und das ist der
  // fokussierte. Ohne das kostet ein Sechs-Personen-Menue sechs Tabs.
  const root = makeRoot();
  const panel = makeMenu({ count: 4, checkedIndex: 1 });
  open(root, panel);
  assert.deepEqual(panel.children.map((i) => i.tabIndex), [-1, 0, -1, -1]);
});

test('Pfeiltasten wandern und laufen an beiden Enden um', () => {
  const root = makeRoot();
  const panel = makeMenu({ count: 3 });
  open(root, panel);

  clearFocus(panel);
  assert.ok(keydown(root, panel.children[0], 'ArrowDown'), 'ArrowDown scrollt sonst die Seite');
  assert.equal(focusedIndex(panel), 1);

  clearFocus(panel);
  keydown(root, panel.children[2], 'ArrowDown');
  assert.equal(focusedIndex(panel), 0, 'das Ende laeuft auf den Anfang um');

  clearFocus(panel);
  keydown(root, panel.children[0], 'ArrowUp');
  assert.equal(focusedIndex(panel), 2, 'der Anfang laeuft auf das Ende um');
});

test('Home und End springen an die Raender', () => {
  const root = makeRoot();
  const panel = makeMenu({ count: 5 });
  open(root, panel);

  clearFocus(panel);
  keydown(root, panel.children[2], 'End');
  assert.equal(focusedIndex(panel), 4);

  clearFocus(panel);
  keydown(root, panel.children[2], 'Home');
  assert.equal(focusedIndex(panel), 0);
});

test('fremde Tasten bleiben unangetastet', () => {
  // Kein blindes preventDefault: Buchstaben gehoeren der Seite, und Esc sowie
  // Tab gehoeren dem Browser - Light-Dismiss und Fokusrueckgabe haengen daran.
  const root = makeRoot();
  const panel = makeMenu();
  open(root, panel);
  for (const key of ['Escape', 'Tab', 'a', 'Enter']) {
    assert.equal(keydown(root, panel.children[0], key), false, `${key} wurde abgefangen`);
  }
});

test('ein deaktivierter Eintrag ist kein Ziel der Pfeiltasten', () => {
  const root = makeRoot();
  const panel = makeMenu({ count: 3, disabledIndex: 1 });
  open(root, panel);
  clearFocus(panel);
  keydown(root, panel.children[0], 'ArrowDown');
  assert.equal(focusedIndex(panel), 2, 'der deaktivierte Eintrag wurde uebersprungen');
});

test('ein per CSS verborgener Eintrag ist kein Ziel der Pfeiltasten (Review zu #1475)', () => {
  // Mahlzeiten blendet den Rezeptspalten-Schalter unter 1024px per
  // `display: none` aus (meals.css) - im DOM steht er weiter. Als Ziel von
  // End/ArrowUp bekam er den Fokus, den ein nicht gerendertes Element nicht
  // annimmt: der Fokus blieb stehen, und die Tastatur hing am Menueende.
  const root = makeRoot();
  const panel = makeMenu({ count: 3 });
  panel.children[2].checkVisibility = () => false;
  panel.children[0].checkVisibility = () => true;
  open(root, panel);

  clearFocus(panel);
  keydown(root, panel.children[0], 'End');
  assert.equal(focusedIndex(panel), 1, 'End landet auf dem letzten SICHTBAREN Eintrag');

  clearFocus(panel);
  keydown(root, panel.children[1], 'ArrowDown');
  assert.equal(focusedIndex(panel), 0, 'hinter dem letzten sichtbaren laeuft es auf den Anfang um');

  clearFocus(panel);
  keydown(root, panel.children[0], 'ArrowUp');
  assert.equal(focusedIndex(panel), 1, 'rueckwaerts ueber den Anfang auf den letzten sichtbaren');
});

test('ohne Rendering-Auskunft (kein checkVisibility, keine Rects) zaehlt ein Eintrag als sichtbar', () => {
  const root = makeRoot();
  const panel = makeMenu({ count: 2 });
  open(root, panel);
  clearFocus(panel);
  keydown(root, panel.children[0], 'End');
  assert.equal(focusedIndex(panel), 1);
});

test('aria-expanded am Trigger folgt dem Zustand des Panels', () => {
  // Die Popover-API kennt nur `popovertarget`, kein ARIA - ohne diese
  // Verdrahtung meldet der Screenreader ein Menue, das nie aufgeht.
  const root = makeRoot();
  const panel = makeMenu();
  open(root, panel);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  root.fire('toggle', { target: panel, newState: 'closed' });
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
});

test('zwei Ausloeser fuer ein Panel: beim Schliessen meldet keiner mehr "offen", auch der beim Oeffnen sichtbare nicht', () => {
  // Die Budget-Statistik fuehrt ihr Menue schmal und breit ueber je einen
  // Ausloeser. Wechselt die Breite bei offenem Menue, ist beim Schliessen ein
  // ANDERER sichtbar als beim Oeffnen; der erste blieb auf "true" stehen.
  const root = makeRoot();
  const panel = makeMenu();
  let visible = 'narrow';
  const narrow = Object.assign(el('.popover-menu__trigger'), { getClientRects: () => (visible === 'narrow' ? [{}] : []) });
  const wide = Object.assign(el('.popover-menu__trigger'), { getClientRects: () => (visible === 'wide' ? [{}] : []) });
  // Wie im Markup: beide starten geschlossen.
  for (const t of [narrow, wide]) t.setAttribute('aria-expanded', 'false');
  const before = global.document;
  global.document = /** @type {any} */ ({ querySelector: () => narrow, querySelectorAll: () => [narrow, wide] });
  try {
    open(root, panel);
    assert.deepEqual([narrow.getAttribute('aria-expanded'), wide.getAttribute('aria-expanded')], ['true', 'false'], 'der sichtbare meldet offen');
    visible = 'wide';
    root.fire('toggle', { target: panel, newState: 'closed' });
    assert.deepEqual([narrow.getAttribute('aria-expanded'), wide.getAttribute('aria-expanded')], ['false', 'false'], 'nach dem Schliessen keiner');
  } finally { global.document = before; }
});

test('ein keydown ausserhalb eines Panels laeuft ins Leere', () => {
  const root = makeRoot();
  const outside = el('.something-else');
  assert.equal(keydown(root, outside, 'ArrowDown'), false);
});

test('ein Schalter-Eintrag (menuitemcheckbox) zieht den Fokus beim Oeffnen NICHT an sich', () => {
  // Kopfregel mobil: Ansichts-Schalter wie „Verlauf zeigen" stehen als
  // menuitemcheckbox im Werkzeugmenue. Der erste angehakte waere eine
  // zufaellige Stelle mitten im Menue - der Fokus beginnt oben. Rot, solange
  // onToggle jedes aria-checked wie eine Einfachauswahl behandelt.
  const root = makeRoot();
  const panel = makeMenu({ checkedIndex: 2 });
  panel.children[2].setAttribute('role', 'menuitemcheckbox');
  open(root, panel);
  assert.equal(focusedIndex(panel), 0);
});

test('das Werkzeugmenue eines Modulkopfs: ein „..."-Knopf, Eintraege mit Text, Trenner, Schalter', () => {
  const html = pageToolsMenuHtml({
    id: 'tasks-tools-menu',
    label: 'Weitere Aktionen',
    items: [
      { action: 'toggle-history', label: 'Verlauf', icon: 'history', checked: false },
      { separator: true },
      { action: 'manage-tags', label: 'Tags <b>', icon: 'tag' },
    ],
  });
  assert.match(html, /class="btn btn--secondary btn--icon page-tools-btn popover-menu__trigger"/);
  assert.match(html, /data-lucide="ellipsis"/, 'der Trigger ist das Ueberlaufzeichen');
  assert.match(html, /popovertarget="tasks-tools-menu"/);
  assert.match(html, /role="menuitemcheckbox" aria-checked="false"[\s\S]*data-action="toggle-history"/);
  assert.match(html, /popover-menu__item-check--hidden/, 'ein aus-Schalter zeigt keinen Haken');
  assert.match(html, /<div class="popover-menu__separator" role="separator"><\/div>/);
  assert.match(html, /role="menuitem"\s[\s\S]*data-action="manage-tags"/);
  assert.match(html, /<span>Tags &lt;b&gt;<\/span>/, 'Labels laufen durch esc()');
});


test('eine Gruppe traegt ihre Ueberschrift als Namen, die Ueberschrift ist kein Eintrag (R16)', () => {
  const html = popoverMenuHtml({
    id: 'g-menu',
    label: 'Mehr',
    items: [
      { group: 'Abgehakt (3)', items: [
        { action: 'a', label: 'In den Vorrat', icon: 'archive' },
        { action: 'b', label: 'Abgehakt löschen (3)', icon: 'trash-2', danger: true },
      ] },
      { separator: true },
      { action: 'c', label: 'Umbenennen', icon: 'pencil' },
    ],
  });
  const group = html.match(/<div class="popover-menu__group" role="group" aria-labelledby="([^"]+)">/);
  assert.ok(group, 'die Gruppe ist role="group" und verweist auf ihre Ueberschrift');
  assert.match(html, new RegExp(`<div class="popover-menu__label" id="${group[1]}">Abgehakt \\(3\\)</div>`));
  // Die Ueberschrift traegt die Eintragsklasse nicht: sie faellt aus Pfeiltasten und Fokus.
  assert.equal((html.match(/class="popover-menu__item[ "]/g) ?? []).length, 3);
  assert.ok(html.indexOf('data-action="a"') < html.indexOf('popover-menu__separator'));
  assert.ok(html.indexOf('popover-menu__separator') < html.indexOf('data-action="c"'));
});

test('top-start: ein Menue am Fuss einer linken Leiste oeffnet ueber dem Ausloeser, an seiner linken Kante', () => {
  // Konto-Menue der Seitenleiste (Critique 2026-09-26, P1-2). Rechtsbuendig
  // am Ausloeser hinge es halb ueber dem Inhalt neben der Leiste, und nach
  // unten ist am Fuss nie Platz. Der Trigger-Stub steht bei left 200, top 100,
  // bottom 140; das Panel ist 200 x 48 gross.
  const root = makeRoot();
  const panel = makeMenu();
  panel.dataset = { placement: 'top-start' };
  open(root, panel);
  assert.equal(panel.style.left, '200px', 'linke Kante am Ausloeser, nicht rechte');
  assert.equal(panel.style.top, '48px', 'ueber dem Ausloeser: 100 - 48 - 4');

  // Ohne Angabe bleibt es beim bisherigen Verhalten: rechtsbuendig darunter.
  const plain = makeMenu();
  open(root, plain);
  assert.equal(plain.style.left, '100px');
  assert.equal(plain.style.top, '144px');
});

// R14 P11 (Re-Critique 2026-09-28, A1 P3-4): Menues erschienen nur als Blende.
// Sie wachsen jetzt vom Ausloeser aus - der Ursprung der Skalierung ist die
// Ecke am Ausloeser, und die kennt nur die Rechnung, die das Panel setzt.
test('R14: das Menue waechst von der Ecke am Ausloeser aus', () => {
  const root = makeRoot();
  const below = makeMenu();
  open(root, below);
  assert.equal(below.style.transformOrigin, 'top right', 'rechtsbuendig darunter: von oben rechts');
  assert.equal(below.style.transform, 'none', 'offen steht es in voller Groesse');

  const up = makeMenu();
  up.dataset = { placement: 'top-start' };
  open(root, up);
  assert.equal(up.style.transformOrigin, 'bottom left', 'ueber dem Ausloeser an seiner linken Kante: von unten links');

  const prevHeight = global.window.innerHeight;
  global.window.innerHeight = 150;
  try {
    const flipped = makeMenu();
    open(root, flipped);
    assert.equal(flipped.style.transformOrigin, 'bottom right', 'unten kein Platz, nach oben gekippt: von unten rechts');
  } finally {
    global.window.innerHeight = prevHeight;
  }

  root.fire('toggle', { target: below, newState: 'closed' });
  assert.equal(below.style.transform, '', 'geschlossen faellt es in die Startgroesse zurueck');
});

// R16: der Ausgang (layout.css) beginnt mit dem Schliessen. Die Inline-Werte
// der offenen Lage muessen deshalb schon im `beforetoggle` fallen - das
// `toggle` kommt erst einen Task spaeter, und bis dahin stuende das Panel in
// voller Deckung, waehrend die Uhr des Ausgangs schon laeuft.
test('R16: beim Schliessen fallen Deckkraft und Groesse schon im beforetoggle', () => {
  const root = makeRoot();
  const menu = makeMenu();
  open(root, menu);
  assert.equal(menu.style.opacity, '1');
  assert.equal(menu.style.transform, 'none');
  root.fire('beforetoggle', { target: menu, newState: 'closed' });
  assert.equal(menu.style.opacity, '', 'die Deckkraft faellt auf das Stylesheet zurueck (0 ausserhalb von :popover-open)');
  assert.equal(menu.style.transform, '', 'die Groesse ebenso (scale 0.96)');
});

test('R14: Wachsen mit Token-Kurve, bei reduzierter Bewegung nur die Blende', () => {
  const css = motionCss();
  const menu = elementOf(`<div>${popoverMenuHtml({ id: 'x', label: 'Mehr', items: [{ action: 'a', label: 'A', icon: 'plus' }] })}</div>`, '.popover-menu');
  /** @param {'zu' | 'auf'} stand @param {string} prop @param {string} [motion] @returns {string} */
  const at = (stand, prop, motion = 'no-preference') => String(css.value(menu, prop, {
    env: { media: { 'prefers-reduced-motion': motion } }, state: live(new Map([[menu, new Set(stand === 'auf' ? ['popover-open'] : [])]])),
  }));
  /** Was `transition` bewegt: Eigenschaft -> Rest der Angabe. @param {'zu' | 'auf'} stand @param {string} [motion] @returns {Map<string, string>} */
  const moves = (stand, motion = 'no-preference') => new Map(splitTop(at(stand, 'transition', motion)).map((item) => { const [prop, ...rest] = splitTop(item, ' '); return [prop, rest.join(' ')]; }));
  const ms = (/** @type {string | undefined} */ item) => inMs(String(item).split(' ')[0]);
  const curve = css.resolve('var(--ease-out)');

  assert.equal(at('zu', 'transform'), 'scale(0.96)', 'die Startgroesse');
  assert.equal(at('zu', 'opacity'), '0', 'Ziel des Ausgangs');
  assert.equal(at('zu', 'pointer-events'), 'none', 'das ausblendende Menue nimmt keinen Zeiger');
  assert.notEqual(at('auf', 'pointer-events'), 'none');
  // R16: die Grundregel traegt den AUSGANG (kuerzer), `:popover-open` die Einfahrt.
  const [entry, exit] = [moves('auf'), moves('zu')];
  assert.deepEqual([...entry.keys()].sort(), ['opacity', 'transform']);
  for (const prop of ['opacity', 'transform']) {
    assert.equal(entry.get(prop), `${css.resolve('var(--duration-md)')} ${curve}`, `Einfahrt ${prop}: Dauer und Kurve aus den Tokens`);
    assert.ok(ms(exit.get(prop)) < ms(entry.get(prop)), `${prop}: der Ausgang ist kuerzer als die Einfahrt`);
    assert.ok(exit.get(prop)?.endsWith(curve), `${prop}: der Ausgang laeuft ohne Feder`);
  }
  for (const leaving of [exit, moves('zu', 'reduce')]) {
    for (const prop of ['overlay', 'display']) {
      assert.match(String(leaving.get(prop)), /allow-discrete$/, `${prop}: das Panel bleibt fuer den Ausgang im Top-Layer und sichtbar`);
      assert.equal(ms(leaving.get(prop)), ms(leaving.get('opacity')), `${prop}: bis die Blende durch ist`);
    }
  }
  // Reduzierte Bewegung: kein Wachsen, die Blende bleibt.
  assert.equal(at('zu', 'transform', 'reduce'), 'none');
  for (const stand of /** @type {const} */ (['zu', 'auf'])) {
    const moving = splitTop(at(stand, 'transition-property', 'reduce')).filter((prop) => !['overlay', 'display'].includes(prop));
    assert.deepEqual(moving, ['opacity'], stand);
  }
  // Ein Browser ohne allow-discrete verwirft die Angaben damit: der Ausgang blendet trotzdem.
  for (const rule of css.rules) rule.decls = rule.decls.filter((/** @type {any} */ decl) => !/allow-discrete/.test(decl.value));
  const old = popoverMenuHtml({ id: 'y', label: 'Mehr', items: [] });
  const fallback = String(css.value(elementOf(`<div>${old}</div>`, '.popover-menu'), 'transition', { state: live() }));
  assert.deepEqual(splitTop(fallback).map((item) => item.split(' ')[0]), ['opacity', 'transform'], 'der Rueckfall ohne allow-discrete');
});

/* R16-Gesamtpruefung (2026-10-05): seit `pageToolsMenuHtml` EINEN Eintrag als
 * direkten Knopf baut, gibt es zwei Bauarten desselben Werkzeugs - den
 * Menue-Eintrag (`.popover-menu__item`) und den Knopf im Kopf
 * (`.page-tools-btn--direct`). Notizen und Geburtstage hoerten nur auf den
 * Eintrag: "Kategorien verwalten" und "Aus Kontakten importieren" standen als
 * Knopf im Kopf und taten nichts. Gefunden von Sonde 24 der Dokument-Guards,
 * die den Eintrag nicht mehr fand. Gegen den Stand davor rot gelaufen (Helfer
 * fehlte, fuenf Seiten fragten den Eintrag direkt). */
test('R16: pageToolsActionEl trifft den Menue-Eintrag UND den direkten Knopf', async () => {
  const { pageToolsActionEl } = await import('../public/utils/popover-menu.ts');
  assert.equal(typeof pageToolsActionEl, 'function');
  const asked = [];
  const hit = { dataset: { action: 'manage-categories' } };
  const target = { closest: (selector) => { asked.push(selector); return hit; } };
  assert.equal(pageToolsActionEl(target, 'manage-categories'), hit);
  assert.equal(asked[0],
    '.popover-menu__item[data-action="manage-categories"], .page-tools-btn--direct[data-action="manage-categories"]');
  pageToolsActionEl(target);
  assert.equal(asked[1], '.popover-menu__item[data-action], .page-tools-btn--direct[data-action]',
    'ohne Namen: jedes Werkzeug, in beiden Bauarten');
  assert.equal(pageToolsActionEl({ closest: () => null }, 'x'), null);
  assert.equal(pageToolsActionEl({}, 'x'), null, 'ein Ziel ohne closest (Textknoten) ist kein Werkzeug');

});

test('R16: jede Seite mit Werkzeugmenue hoert auf den Eintrag UND auf den direkten Knopf', async () => {
  // Gemessen an der gezeichneten Seite: ein Klick auf ein Werkzeug, dessen
  // `closest` mitschreibt und nichts findet. Jeder Selektor, der den Eintrag
  // mit seinem `data-action` trifft, muss auch die andere Bauart treffen -
  // welche dasteht, haengt an der Zahl der Eintraege (Rechte kuerzen sie).
  /** @type {string[]} */
  const carriers = [];
  const offenders = new Set();
  for (const { name } of PAGES) {
    await withPage(name, 1280, async (container, doc) => {
      const triggers = container.querySelectorAll('.page-tools-btn');
      /** @type {any[]} */
      const tools = triggers.flatMap((/** @type {any} */ btn) => {
        const menu = btn.getAttribute('popovertarget');
        return menu ? container.querySelectorAll(`#${menu} .popover-menu__item[data-action]`) : [btn];
      });
      if (!tools.length) return;
      let asked = 0;
      for (const tool of tools) {
        // Beide Bauarten desselben Werkzeugs, an derselben Stelle der Seite.
        const twins = ['popover-menu__item', 'btn page-tools-btn page-tools-btn--direct'].map((className) => {
          const twin = doc.createElement('button');
          twin.className = className;
          for (const attr of ['data-action', 'data-id']) if (tool.hasAttribute(attr)) twin.setAttribute(attr, tool.getAttribute(attr));
          tool.parentElement.append(twin);
          return twin;
        });
        const [entry, direct] = twins;
        /** @type {string[]} */
        const selectors = [];
        const probe = twins[0];
        const closest = probe.closest.bind(probe);
        probe.closest = (/** @type {string} */ selector) => { selectors.push(selector); return null; };
        probe.dispatchEvent({ type: 'click', bubbles: true, detail: 1, button: 0 });
        probe.closest = closest;
        for (const selector of selectors.filter((sel) => sel.includes('data-action') && entry.closest(sel) === entry)) {
          asked += 1;
          if (direct.closest(selector) !== direct) offenders.add(`${name}: ${selector}`);
        }
        for (const twin of twins) twin.remove();
      }
      // Eine Seite mit eigenen Zuhoerern je Eintrag (Dokumente, Essensplan, Vorrat) fragt nicht nach dem Selektor.
      if (asked) carriers.push(name);
    });
  }
  assert.ok(carriers.length >= 8, `nur ${carriers.length} Seiten mit Werkzeugmenue: ${carriers.join(', ')}`);
  assert.deepEqual([...offenders], [],
    'Diese Klick-Handler treffen nur den Menue-Eintrag. Baut das Menue einen einzigen Eintrag '
    + '(von Haus aus oder weil Rechte es kuerzen), steht dort ein Knopf, der nichts tut - '
    + '`pageToolsActionEl(e.target, name)` aus utils/popover-menu.ts nehmen.');
});

// D1 (Critique 2026-10-16): der Standard-Ausloeser ist die EINE Haut der
// Kopf-Icon-Knoepfe. Bis dahin war er `btn--ghost`, und die Entsorgung zeigte
// ihr "..." als graues Ghost-Icon neben beringten Knoepfen der anderen Module.
test('der Standard-Ausloeser traegt die Kopf-Icon-Haut (btn--secondary btn--icon), eine eigene Klasse gewinnt', () => {
  const html = popoverMenuHtml({ id: 'x-menu', label: 'Mehr', items: [{ action: 'a', label: 'A', icon: 'plus' }] });
  const cls = html.match(/<button type="button" class="([^"]*)"\s+popovertarget="x-menu"/)[1].split(/\s+/);
  assert.ok(cls.includes('btn--secondary') && cls.includes('btn--icon'), `Standard-Haut: ${cls.join(' ')}`);
  assert.ok(!cls.includes('btn--ghost'), 'kein Ghost-Ausloeser mehr');
  const own = popoverMenuHtml({ id: 'y-menu', label: 'Mehr', items: [], triggerClass: 'row-action' });
  assert.match(own, /class="row-action popover-menu__trigger"/, 'Zeilenmenues geben ihre Klasse selbst mit');
});

// ---------------------------------------------------------------------------
// #2041: SCROLLT DER INHALT UNTER EINEM OFFENEN MENUE, SCHLIESST ES.
// Das Panel steht `position: fixed` im Top-Layer und wird EINMAL beim Oeffnen
// an den Ausloeser gerechnet. Scrollt danach die Liste (Mausrad, Trackpad,
// Tastatur), wandert die Zeile weg und das Menue bleibt stehen - gemessen in
// den Kontakten 4 -> 124px Abstand, "Loeschen" stand unter einer fremden
// Zeile. iOS- und macOS-Menues schliessen, wenn der Inhalt darunter scrollt;
// die Dokumente-Kopie (`openContextMenu`) tat das schon. Die Sonden fahren den
// echten Handler: `scroll` steigt nicht auf, der Listener muss in der
// Capture-Phase am Dokument haengen, damit auch der Scrollport eines Blatts
// ihn erreicht.
// ---------------------------------------------------------------------------

/** Dokument-Stub, der seine Listener samt Optionen aufhebt. */
function trackDocumentListeners(moving) {
  const listeners = [];
  const previous = global.document;
  const captureOf = (opts) => (typeof opts === 'boolean' ? opts : Boolean(opts?.capture));
  global.document = {
    querySelector: () => moving,
    addEventListener(type, handler, opts) { listeners.push({ type, handler, opts }); },
    removeEventListener(type, handler, opts) {
      const i = listeners.findIndex((l) => l.type === type && l.handler === handler
        && captureOf(l.opts) === captureOf(opts));
      if (i !== -1) listeners.splice(i, 1);
    },
  };
  return {
    listeners,
    scrollListeners: () => listeners.filter((l) => l.type === 'scroll'),
    scroll(target) {
      for (const l of [...listeners]) if (l.type === 'scroll') l.handler({ type: 'scroll', target });
    },
    restore() { global.document = previous; },
  };
}

/** Ein Ausloeser, dessen Rechteck sich mit dem Scrollen verschiebt. */
function movableTrigger() {
  const node = el('.popover-menu__trigger');
  node.offsetY = 0;
  node.getBoundingClientRect = () => ({
    top: 100 - node.offsetY, bottom: 140 - node.offsetY, right: 300, left: 200,
  });
  return node;
}

function closablePanel() {
  const panel = makeMenu();
  panel.closedCount = 0;
  panel.isConnected = true;
  panel.hidePopover = () => { panel.closedCount += 1; };
  return panel;
}

function withScrollProbe(probe) {
  const moving = movableTrigger();
  const doc = trackDocumentListeners(moving);
  try {
    probe({ doc, moving, root: makeRoot(), panel: closablePanel() });
  } finally {
    doc.restore();
  }
}

test('#2041: scrollt die Liste unter dem offenen Menue, schliesst es', () => {
  withScrollProbe(({ doc, moving, root, panel }) => {
    open(root, panel);
    const [listener] = doc.scrollListeners();
    assert.ok(listener, 'beim Oeffnen haengt kein scroll-Listener am Dokument');
    assert.equal(listener.opts?.capture, true,
      'scroll steigt nicht auf - ohne Capture erreicht der Scrollport der Liste das Dokument nie');
    moving.offsetY = 60;
    doc.scroll({});
    assert.equal(panel.closedCount, 1, 'das Menue bleibt stehen, waehrend seine Zeile wegscrollt');
  });
});

test('#2041: ein Scroll, der den Ausloeser nicht bewegt, laesst das Menue offen', () => {
  // Ein langes Menue scrollt in sich selbst (overflow im Panel), ein
  // Nachbar-Scroller (Chip-Leiste) scrollt quer - beides verschiebt die Zeile
  // nicht, und ein Menue, das dabei zuklappt, waere nicht bedienbar. Ebenso
  // Subpixel-Rauschen beim Ausrollen eines Trackpad-Schwungs.
  withScrollProbe(({ doc, moving, root, panel }) => {
    open(root, panel);
    assert.equal(doc.scrollListeners().length, 1, 'ohne Listener prueft diese Sonde nichts');
    doc.scroll(panel);
    moving.offsetY = 1;
    doc.scroll({});
    assert.equal(panel.closedCount, 0, 'ein Scroll ohne Wirkung auf die Zeile schliesst das Menue');
  });
});

test('#2041: nach dem Schliessen haengt kein scroll-Listener mehr am Dokument', () => {
  withScrollProbe(({ doc, root, panel }) => {
    open(root, panel);
    root.fire('toggle', { target: panel, newState: 'closed' });
    assert.equal(doc.scrollListeners().length, 0, 'jedes Oeffnen haengt einen Listener an, der nie geht');
    open(root, panel);
    open(root, panel);
    assert.equal(doc.scrollListeners().length, 1, 'ein zweites open ohne close verdoppelt den Listener');
  });
});

test('#2041: ein aus dem DOM genommenes Menue raeumt seinen Listener beim naechsten Scroll ab', () => {
  // Ein Re-Render ersetzt die Liste samt offenem Panel; der Browser schliesst
  // es dabei OHNE toggle-Event. Der Listener darf dann nicht ewig haengen.
  withScrollProbe(({ doc, moving, root, panel }) => {
    open(root, panel);
    assert.equal(doc.scrollListeners().length, 1, 'ohne Listener prueft diese Sonde nichts');
    panel.isConnected = false;
    moving.offsetY = 60;
    doc.scroll({});
    assert.equal(panel.closedCount, 0, 'ein abgehaengtes Panel wird nicht mehr angefasst');
    assert.equal(doc.scrollListeners().length, 0, 'der Listener des abgehaengten Panels bleibt haengen');
  });
});

/**
 * R22 (Critique a2 P2 "lange Listen", D22): EIN ZEILENMENUE ENTSTEHT ERST
 * BEIM OEFFNEN. Jede Aufgabe trug zwei Menues samt Eintraegen und Zeichen im
 * Baum (39 von 83 Knoten je Zeile); `defer: true` legt die Eintraege in ein
 * `<template>`, und `beforetoggle` haengt sie vor dem Oeffnen ein - samt
 * ihrer Zeichen. Ohne `defer` bleibt alles, wie es war.
 */
test('R22 D22: ein aufgeschobenes Menue baut seine Eintraege erst beim Oeffnen', () => {
  const items = [{ action: 'edit-task', id: 7, label: 'Bearbeiten', icon: 'pencil' }];
  const html = popoverMenuHtml({ id: 'task-menu-7', label: 'Mehr', items, defer: true });
  const panelHtml = html.slice(html.indexOf('<div class="popover-menu"')).trim();
  assert.match(panelHtml, /^<div class="popover-menu" id="task-menu-7" popover role="menu"><template data-popover-entries>[\s\S]*data-action="edit-task" data-id="7"[\s\S]*<\/template><\/div>$/,
    'die Eintraege stehen nicht im Template - sie kosten jede Zeile Knoten und Zeichen');
  assert.match(html, /popovertarget="task-menu-7"/, 'der Ausloeser bleibt, wie er war');
  assert.doesNotMatch(popoverMenuHtml({ id: 'm', label: 'Mehr', items }), /<template/, 'ohne defer bleibt das Menue sofort gebaut');

  const root = makeRoot();
  const content = { fragment: true };
  const swapped = [];
  const icons = [];
  const tpl = { content, replaceWith(node) { swapped.push(node); } };
  const panel = el('.popover-menu');
  panel.querySelector = (sel) => (/^:scope > template\[data-popover-entries\]$/.test(sel) && !swapped.length ? tpl : null);
  global.window.lucide = { createIcons: ({ el: scope }) => icons.push(scope) };
  try {
    root.fire('beforetoggle', { target: panel, newState: 'open' });
    assert.deepEqual(swapped, [content], 'beim Oeffnen haengt das Template seine Eintraege ein');
    assert.deepEqual(icons, [panel], 'die Zeichen der Eintraege entstehen mit, im Panel');
    root.fire('beforetoggle', { target: panel, newState: 'open' });
    assert.equal(swapped.length, 1, 'ein zweites Oeffnen baut nichts nach');
  } finally {
    delete global.window.lucide;
  }
});

// R22 S9: die Personenauswahl der Aufgabenzeile hat keinen sichtbaren
// Ausloeser - ihr Knopf steht unsichtbar am Zeilenanfang. Rechtsbuendig an ihm
// gerechnet hing das Menue am Laptop 148px links vom Rechtsklick ueber der
// Seitenleiste. Ein Kontextmenue geht am Zeiger auf, und der Punkt gilt nur
// fuer dieses eine Oeffnen.
test('R22: ein Kontextmenue oeffnet am Zeiger und vergisst den Punkt beim Schliessen', () => {
  const root = makeRoot();
  const panel = makeMenu();
  panel.dataset = {};
  panel.open = false;
  panel.matches = (sel) => (sel === ':popover-open' ? panel.open : sel === '.popover-menu');
  panel.showPopover = () => { panel.open = true; open(root, panel); };

  assert.equal(showPopoverMenuAt(panel, { x: 452, y: 356 }), true);
  assert.equal(panel.style.left, '452px', 'die linke Kante steht am Zeiger, nicht rechtsbuendig am Ausloeser (100px)');
  assert.equal(panel.style.top, '356px');
  assert.equal(panel.style.transformOrigin, 'top left', 'es waechst aus der Ecke am Zeiger');

  // Rechts und unten kein Platz: es kippt auf die andere Seite des Punkts.
  root.fire('toggle', { target: panel, newState: 'closed' });
  panel.open = false;
  showPopoverMenuAt(panel, { x: 1000, y: 750 });
  assert.equal(panel.style.left, '800px');
  assert.equal(panel.style.top, '702px');
  assert.equal(panel.style.transformOrigin, 'bottom right');

  // Ein Ausloeser im Fuss (Aufgabendetail, D17): das Menue steht UEBER dem
  // Punkt, solange dort Platz ist.
  root.fire('toggle', { target: panel, newState: 'closed' });
  panel.open = false;
  showPopoverMenuAt(panel, { x: 300, y: 600, above: true });
  assert.equal(panel.style.top, '552px', 'ueber dem Punkt: Oberkante = Punkt - Hoehe');
  assert.equal(panel.style.transformOrigin, 'bottom left');

  root.fire('toggle', { target: panel, newState: 'closed' });
  assert.equal(panel.dataset.anchorX, undefined, 'geschlossen gilt wieder der Ausloeser');
  assert.equal(panel.dataset.anchorAbove, undefined);
  panel.open = false;
  open(root, panel);
  assert.equal(panel.style.left, '100px', 'ohne Punkt rechnet das Menue wie bisher am Ausloeser');
});

test('R22: ohne Panel oeffnet nichts, und ein Punkt ohne Zahl faellt auf den Ausloeser zurueck', () => {
  assert.equal(showPopoverMenuAt(null, { x: 1, y: 1 }), false);
  const root = makeRoot();
  const panel = makeMenu();
  panel.dataset = {};
  panel.matches = (sel) => sel === '.popover-menu';
  panel.showPopover = () => open(root, panel);
  showPopoverMenuAt(panel, { x: Number.NaN, y: 4 });
  assert.equal(panel.style.left, '100px');
});

/**
 * #2443: EIN KOPF OHNE "..." BEKOMMT ES UNTER 390px. Ein einzelnes Werkzeug bleibt
 * ein Knopf (R16), aber wo die Lupe mitfaltet, stehen zwei Eintraege an. Beide
 * Wege stehen im Markup, layout.css zeigt je Breite einen; derselbe `data-action`
 * laeuft in denselben Handler (`pageToolsActionEl`).
 */
test('#2443: ein einzelnes Werkzeug mit Faltung traegt Knopf UND Menue', () => {
  const html = pageToolsMenuHtml({
    id: 'x-menu', label: 'Mehr',
    foldSearch: { input: 'x-search', label: 'Suchen' },
    items: [{ action: 'import', label: 'Import', icon: 'upload' }],
  });
  assert.match(html, /page-tools-btn--direct page-tools-btn--wide-only"[\s\S]*data-action="import"/);
  assert.match(html, /page-tools-btn page-tools-btn--fold-only popover-menu__trigger/);
  assert.match(html, /role="menuitem"[\s\S]*data-action="fold-search" data-fold-search="x-search"/);
  assert.equal((html.match(/data-action="import"/g) ?? []).length, 2, 'beide Wege, eine Aktion');
});

test('#2443: ohne Faltung bleibt das einzelne Werkzeug nur ein Knopf', () => {
  const html = pageToolsMenuHtml({ id: 'x-menu', label: 'Mehr', items: [{ action: 'import', label: 'Import', icon: 'upload' }] });
  assert.doesNotMatch(html, /popover-menu__trigger|fold-only|wide-only/);
});

test('#2443: mit zwei Werkzeugen steht die Suche als erster Eintrag im Menue', () => {
  const html = pageToolsMenuHtml({
    id: 'x-menu', label: 'Mehr',
    foldSearch: { input: 'x-search', label: 'Suchen' },
    items: [{ action: 'a', label: 'A', icon: 'tag' }, { action: 'b', label: 'B', icon: 'tag' }],
  });
  assert.ok(html.indexOf('data-fold-search') < html.indexOf('data-action="a"'));
  assert.doesNotMatch(html, /wide-only|fold-only/, 'das Menue steht in jeder Breite');
  assert.equal(foldSearchItem({ input: 'x', label: 'S' }).attrs['data-fold-search'], 'x');
});

test('#2443: der Eintrag schliesst das Menue und gibt der Suche den Fokus', () => {
  const root = makeRoot();
  const panel = makeMenu({ count: 1 });
  const order = [];
  panel.hidePopover = () => order.push('hide');
  const [item] = panel.children;
  item.setAttribute('data-fold-search', 'x-search');
  const input = { focus: () => order.push('focus') };
  const before = global.document;
  global.document = { ...before, getElementById: (id) => (id === 'x-search' ? input : null) };
  root.fire('click', { target: item });
  global.document = before;
  assert.deepEqual(order, ['hide', 'focus'], 'erst schliessen: das Popover gibt den Fokus sonst an den Ausloeser zurueck');
});
