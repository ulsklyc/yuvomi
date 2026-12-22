/**
 * Modul: Toast-Lage ueber offenen Dialogen (#1160) - Platzierung und Material
 * Zweck: was public/utils/toast-placement.ts zusagt und ohne Browser
 *        pruefbar ist.
 *   1. Die Lage, die `chooseToastPlacement` waehlt, liegt IMMER ganz im Bild
 *      (innerhalb der Sicherheitszonen), und sie verdeckt keine Bedienleiste,
 *      solange es irgendeine Lage gibt, die keine verdeckt.
 *   2. An jedem Dialog, den die Abzuege des Seiten-Golden-Masters zeichnen,
 *      weicht der Stapel jedem Knopf und jeder Kopf- und Fussleiste.
 *   3. Das Material von Toast und Sammelpille, ausgerechnet an der Kaskade.
 * Ausfuehren: npm run test:toast-placement
 *
 * ANLASS (Review an #1421): ein Vollbild-Dialog ohne ausgezeichnete Leisten bei
 * 400x600 - die erste Fassung legte den Stapel dann auf `bottom: 612px`, also
 * ganz ueber den oberen Rand. Die Erinnerung war unsichtbar und nicht mehr
 * wegzuklicken, genau das, was #1160 verhindern sollte. Die Pruefung darauf
 * war da (`docked.top >= safeTop`), aber beide Zweige lieferten dieselbe Lage.
 * Deshalb hier kein Einzelfall, sondern Geometrien aus einem festen Zufall,
 * und fuer jede die Gegenrechnung von Hand: jede ganzzahlige Hoehe wird
 * durchprobiert, ob es eine freie Lage gegeben haette.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseToastPlacement, persistentToastMustYield, placeToastStack, listColumnDock,
  ACTION_ZONE_SELECTOR, DIALOG_SELECTOR, KEEPOUT_SELECTOR, PANE_SELECTOR, YIELD_SELECTOR,
} from '../public/utils/toast-placement.ts';
import { DESKTOP, PHONE as PHONE_ENV, elementOf, parseHtml, px, splitTop } from './css-cascade.js';
import { MODERN, THEMES, color, eachTheme } from './css-color.js';
import { appCss, masters, nameOf, snapshot, withShell } from './drawn-app.js';
import { composite, contrastRatio, luminance } from './text-contrast.js';

const shellCss = appCss();

const box = (top, left, width, height) => ({
  top, left, width, height, right: left + width, bottom: top + height,
});
const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Das Rechteck, das eine Entscheidung ergibt - oder null fuer "bleibt stehen". */
function placedRect(input, decision) {
  if (!decision) return null;
  const h = input.dockedHeight;
  const left = input.dockedCenter - input.dockedWidth / 2;
  return box(decision.top, left, input.dockedWidth, h);
}

function bounds(input) {
  const minTop = input.safeTop + input.gap;
  const maxBottom = input.viewport.height - input.safeBottom - input.gap;
  return { minTop, maxBottom };
}

/** Was der Stapel frei haelt: die Bedienleisten und die Sperrzonen (#1917). */
const guarded = (input) => [...input.zones, ...(input.keepout ?? [])];

/** Gibt es irgendeine Lage im Bild, die keine Bedienleiste verdeckt? Von Hand. */
function someFreeTop(input) {
  const { minTop, maxBottom } = bounds(input);
  const left = input.dockedCenter - input.dockedWidth / 2;
  for (let top = Math.ceil(minTop); top + input.dockedHeight <= maxBottom; top += 1) {
    const r = box(top, left, input.dockedWidth, input.dockedHeight);
    if ((input.keepClear ?? []).some((c) => intersects(r, c))) continue;
    if (!guarded(input).some((z) => intersects(r, z))) return top;
  }
  return null;
}

function checkInvariant(input, label) {
  const decision = chooseToastPlacement(input);
  if (!decision) {
    // Stehen bleiben darf er nur, wo er keine Bedienleiste beruehrt.
    const hit = guarded(input).find((z) => intersects(input.stack, z));
    assert.equal(hit, undefined, `${label}: bleibt stehen, verdeckt aber eine Bedienleiste`);
    return;
  }
  assert.ok(Number.isFinite(decision.top), `${label}: Oberkante ist keine Zahl`);
  const r = placedRect(input, decision);
  const { minTop, maxBottom } = bounds(input);
  const eps = 0.5;
  if (input.dockedHeight <= maxBottom - minTop) {
    assert.ok(r.top >= minTop - eps && r.bottom <= maxBottom + eps,
      `${label}: Stapel ${Math.round(r.top)}..${Math.round(r.bottom)} liegt nicht in ${minTop}..${maxBottom}`);
  } else {
    // Hoeher als das Bild: dann bleibt wenigstens sein Anfang sichtbar.
    assert.ok(Math.abs(r.top - minTop) <= eps, `${label}: zu hoher Stapel beginnt nicht oben (${r.top})`);
  }
  assert.ok(r.left >= -eps && r.right <= input.viewport.width + eps, `${label}: Stapel ragt seitlich hinaus`);
  // Die Navigation bleibt frei, solange es im Bild ueberhaupt einen Platz neben ihr gibt.
  const { minTop: lo, maxBottom: hi } = bounds(input);
  const roomBesideChrome = (() => {
    for (let top = Math.ceil(lo); top + input.dockedHeight <= hi; top += 1) {
      const probe = box(top, r.left, input.dockedWidth, input.dockedHeight);
      if (!(input.keepClear ?? []).some((c) => intersects(probe, c))) return true;
    }
    return false;
  })();
  if (roomBesideChrome) {
    const hit = (input.keepClear ?? []).find((c) => intersects(r, c));
    assert.equal(hit, undefined, `${label}: Stapel ${Math.round(r.top)}..${Math.round(r.bottom)} liegt auf der Navigation`);
  }
  if (guarded(input).some((z) => intersects(r, z))) {
    assert.equal(someFreeTop(input), null,
      `${label}: verdeckt eine Bedienleiste, obwohl bei top=${someFreeTop(input)} Platz war`);
  }
}

test('der Vollbild-Dialog aus dem Review: der Stapel bleibt im Bild (400x600)', () => {
  const dialog = box(0, 0, 400, 600);
  checkInvariant({
    viewport: { width: 400, height: 600 },
    gap: 12,
    safeTop: 0,
    safeBottom: 0,
    stack: box(600 - 16 - 64, 16, 368, 64),
    dockedHeight: 64,
    dockedWidth: 376,
    dockedCenter: 200,
    primary: dialog,
    dialogs: [dialog],
    zones: [dialog],
  }, 'Vollbild ohne Leisten');
});

test('ein Vollbild-Dialog mit Kopf und Fuss: der Stapel liegt dazwischen, nicht darueber', () => {
  const dialog = box(0, 0, 375, 812);
  const header = box(0, 0, 375, 64);
  const footer = box(740, 0, 375, 72);
  const input = {
    viewport: { width: 375, height: 812 },
    gap: 12,
    safeTop: 47,
    safeBottom: 34,
    stack: box(812 - 16 - 66, 16, 343, 66), // liegt auf dem Fuss
    dockedHeight: 66,
    dockedWidth: 343,
    dockedCenter: 187.5,
    primary: dialog,
    dialogs: [dialog],
    zones: [header, footer],
  };
  checkInvariant(input, 'Vollbild mit Leisten');
  const r = placedRect(input, chooseToastPlacement(input));
  assert.ok(r && r.bottom <= footer.top && r.top >= header.bottom, 'zwischen Kopf und Fuss');
});

/*
 * WCAG 2.4.11 (a11y-Runde auf 64cc2f5c0): Knoepfe hielt der Stapel frei, das
 * FOKUSSIERTE Feld nicht. Im Budget-Dialog bei 375 lag `#bm-title` ganz unter
 * dem Toast, wer per Tab dorthin kam, sah seinen Fokus nicht. Hier liegt der
 * Stapel mitten im Koerper eines Vollbild-Dialogs, beruehrt keine Leiste und
 * blieb deshalb stehen (Lage 4) - auf dem Feld, das gerade den Fokus hat.
 */
test('WCAG 2.4.11: das fokussierte Feld in einem Vollbild-Dialog bleibt frei (375x812)', () => {
  const dialog = box(0, 0, 375, 812);
  const header = box(0, 0, 375, 64);
  const footer = box(740, 0, 375, 72);
  const field = box(610, 16, 343, 44);
  const input = {
    viewport: { width: 375, height: 812 },
    gap: 12,
    stack: box(600, 16, 343, 66),
    dockedHeight: 66,
    dockedWidth: 343,
    dockedCenter: 187.5,
    primary: dialog,
    dialogs: [dialog],
    zones: [header, footer],
    focused: field,
  };
  const r = placedRect(input, chooseToastPlacement(input));
  assert.ok(r, 'der Stapel bleibt auf dem fokussierten Feld stehen');
  assert.ok(!intersects(r, field), `Stapel ${Math.round(r.top)}..${Math.round(r.bottom)} verdeckt das Feld ${field.top}..${field.bottom}`);
  assert.ok(!intersects(r, header) && !intersects(r, footer), 'und dabei keine Leiste');
  // Ohne Fokus im Dialog bleibt es bei der alten Lage: ein Feld allein ist keine Leiste.
  assert.equal(chooseToastPlacement({ ...input, focused: null }), null, 'ohne Fokus springt der Stapel nicht');
});

test('der Popover aus dem Review: der Stapel legt sich nicht auf die untere Navigation (800x900)', () => {
  const popover = box(50, 200, 400, 750);
  const nav = box(824, 0, 800, 76);
  checkInvariant({
    viewport: { width: 800, height: 900 },
    gap: 12,
    safeTop: 0,
    safeBottom: 0,
    stack: box(824 - 16 - 64, 210, 380, 64),
    dockedHeight: 64,
    dockedWidth: 376,
    dockedCenter: 400,
    primary: popover,
    dialogs: [popover],
    zones: [box(740, 200, 400, 60)],
    keepClear: [nav],
  }, 'Popover ueber der Navigation');
});

// Fester Zufall: jeder Lauf prueft dieselben Geometrien, ein roter Fall ist
// damit nachstellbar (die Nummer steht in der Meldung).
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test('jede Geometrie: im Bild, und keine Bedienleiste verdeckt, wo es eine freie Lage gibt', () => {
  const rnd = lcg(1160);
  const between = (a, b) => a + (b - a) * rnd();
  for (let i = 0; i < 3000; i += 1) {
    const vw = Math.round(between(320, 1600));
    const vh = Math.round(between(320, 1000));
    const gap = Math.round(between(8, 16));
    const safeTop = rnd() < 0.4 ? Math.round(between(0, 50)) : 0;
    const safeBottom = rnd() < 0.4 ? Math.round(between(0, 40)) : 0;

    const kind = rnd();
    let dialog;
    if (kind < 0.25) {
      dialog = box(0, 0, vw, vh); // Vollbild
    } else if (kind < 0.5) {
      const h = between(vh * 0.4, vh * 0.95); // Sheet von unten
      dialog = box(vh - h, 0, vw, h);
    } else {
      const w = between(Math.min(280, vw), Math.min(960, vw));
      const h = between(120, vh);
      dialog = box((vh - h) / 2, (vw - w) / 2, w, h); // zentriert
    }

    const zones = [];
    const zoneKind = rnd();
    if (zoneKind < 0.2) {
      zones.push(dialog); // keine Leisten erkannt: der ganze Dialog
    } else {
      if (rnd() < 0.8) zones.push(box(dialog.top, dialog.left, dialog.width, Math.min(64, dialog.height / 3)));
      if (rnd() < 0.8) {
        const fh = Math.min(between(48, 120), dialog.height / 3);
        zones.push(box(dialog.bottom - fh, dialog.left, dialog.width, fh));
      }
      if (rnd() < 0.3) {
        const mh = between(30, 80);
        zones.push(box(between(dialog.top, dialog.bottom - mh), dialog.left + 16, dialog.width - 32, mh));
      }
    }

    const width = Math.min(380, vw - 32);
    const h = rnd() < 0.1 ? between(vh * 0.6, vh * 1.4) : between(40, 200);
    const defaultBottom = vh - between(16, 120);
    const stack = box(defaultBottom - h, (vw - width) / 2, width, h);
    const dockedWidth = Math.max(40, Math.min(width, dialog.width - 2 * gap));
    const half = dockedWidth / 2;
    const dockedCenter = Math.min(Math.max(dialog.left + dialog.width / 2, gap + half), vw - gap - half);

    // Eine sichtbare untere Navigation (Telefon, Tablet) in jeder zweiten Welt.
    const keepClear = rnd() < 0.5 ? [box(vh - between(56, 96), 0, vw, vh)] : [];
    checkInvariant({
      viewport: { width: vw, height: vh },
      gap,
      safeTop,
      safeBottom,
      keepClear,
      stack,
      dockedHeight: h,
      dockedWidth,
      dockedCenter,
      primary: dialog,
      dialogs: [dialog],
      zones,
    }, `Geometrie #${i}`);
  }
});

// ------------------------------------------------------------------
// Jeder gezeichnete Dialog der App
// ------------------------------------------------------------------

/*
 * JEDER DIALOG, DEN DIE ABZUEGE DES SEITEN-GOLDEN-MASTERS ZEICHNEN, und an jedem seiner Knoepfe das echte
 * `placeToastStack`: steht der Stapel auf ihm, weicht er. Bis R8 stand hier ein Register, das den Quelltext
 * jedes Dialogs nach `data-dialog-actions` absuchte. Seit dem Ersatz-Review an #1421 haengt der Schutz nicht
 * mehr an dieser Auszeichnung, sondern an jedem sichtbaren Knopf - gemessen wird darum er. Klick und Bild
 * misst test:toast-dialog-browser.
 */

/** Die Dialoge eines Abzugs mit ihren Knoepfen; ein Dialog in einem anderen zaehlt fuer sich. */
const DIALOGS = 'dialog, [role="dialog"]';
const CONTROLS = 'button, a[href], summary, [role="button"]';
/**
 * Kopf und Fuss eines Dialogs an ihrem BEM-Namen, sofern sie bedient werden; ein Kopf, der nur den Titel
 * traegt (Symbolwahl), nimmt keinen Klick. Knopfgruppen darin schuetzt der einzelne Knopf. @param {any} el
 */
const isBar = (el) => el.querySelector(CONTROLS) && /(?:^|\s)[\w-]+__(?:header|footer)(?:\s|$)/.test(el.className);

test('jeder Selektor, an dem die Platzierung Dialog, Leiste und Detailspalte erkennt, trifft etwas Gezeichnetes', async () => {
  const drawn = await masters(() => true);
  // `.modal-actions` tragen Rueckfragen (Serie, Ordner loeschen), die kein Abzug zeigt.
  const parts = splitTop([DIALOG_SELECTOR, PANE_SELECTOR, ACTION_ZONE_SELECTOR, YIELD_SELECTOR].join(', ')).filter((part) => part !== '.modal-actions');
  assert.deepEqual(parts.filter((part) => !drawn.some((m) => m.root.querySelector(part))), [], 'ein Selektor ohne Ziel schuetzt nichts mehr');
});

test('jeder gezeichnete Dialog: der Stapel weicht jedem Knopf und jeder Kopf- und Fussleiste', async () => {
  const seen = new Set();
  let [controls, bars] = [0, 0];
  for (const { page, state, root } of await masters(() => true)) {
    const drawn = /** @type {any} */ (root);
    const body = drawn.querySelector('body');
    for (const dialog of drawn.querySelectorAll(DIALOGS)) {
      // Das Mehr-Blatt weicht nicht dem Stapel, der Stapel weicht ihm ganz (R21, unten).
      if (dialog.matches(YIELD_SELECTOR) || dialog.closest('[hidden], [inert]')) continue;
      const own = [...dialog.descendants()].filter((/** @type {any} */ el) => el.closest(DIALOGS) === dialog && !el.closest('[hidden]') && (el.matches(CONTROLS) || isBar(el)));
      const key = `${dialog.className}|${own.map((/** @type {any} */ el) => `${el.tag}.${el.className}`).sort().join()}`;
      if (!own.length || seen.has(key)) continue;
      seen.add(key);
      for (const target of own) {
        // Nur dieses eine Ziel ist zu sehen: kein Nachbar haelt es zufaellig mit frei.
        // Der Dialog ist fast bildhoch: ueber und unter ihm passt kein Stapel, es entscheidet nur die Zone.
        const spot = box(600, 560, 160, 40);
        const tall = box(40, 340, 600, 720);
        const rects = new Map([[dialog, tall], [target, spot]]);
        // Eine Leiste zaehlt als ganze Flaeche, nicht nur an ihrem Knopf: der steht hier anderswo.
        if (!target.matches(CONTROLS)) rects.set(target.querySelector(CONTROLS), box(60, 610, 24, 24));
        const panel = dialog.querySelector('.modal-panel');
        if (panel) rects.set(panel, tall);
        for (const el of [body, ...body.descendants()]) {
          el.getBoundingClientRect = () => rects.get(el) ?? box(0, 0, 0, 0);
          el.getClientRects = () => (rects.has(el) ? [rects.get(el)] : []);
          el.checkVisibility = () => rects.has(el);
        }
        const stack = new FakeEl('div', { rect: box(590, 450, 380, 66) }).add(new FakeEl('div', { cls: 'toast', rect: box(590, 450, 380, 66) }));
        const decision = withDom({ body }, () => placeToastStack(stack));
        const where = `${page}/${state}: ${nameOf(target)} in ${nameOf(dialog)}`;
        assert.ok(decision, `${where}: der Stapel bleibt darauf stehen`);
        const width = parseFloat(stack.props.get('--toast-dock-width'));
        const center = parseFloat(stack.props.get('--toast-dock-center'));
        assert.ok(!intersects(box(decision.top, center - width / 2, width, 66), spot), `${where}: er liegt noch darauf`);
        if (target.matches(CONTROLS)) controls += 1; else bars += 1;
      }
    }
  }
  assert.ok(seen.size >= 40 && controls >= 200 && bars >= 40, `Reichweite: ${seen.size} Dialoge, ${controls} Knoepfe, ${bars} Leisten`);
});

// --------------------------------------------------------
// Dauerhafter Toast (Re-Critique 2026-09-27, Casey; R9 M14)
// --------------------------------------------------------

/**
 * Gemessen bei 390x844 im Formular „Aufgabe bearbeiten" (Blatt ab y=89, Fuss
 * ab y=758): die Erinnerung (66px) passte nicht in den Streifen ueber dem
 * Blatt und lag nach Lage 5 bei y=621 im Formular - dreissig Sekunden ueber
 * den Feldern. Sie verdeckte keine Bedienleiste und galt damit als gut
 * platziert.
 */
test('M14: ein dauerhafter Toast weicht, sobald seine Lage den Dialog beruehrt', () => {
  const viewport = { width: 390, height: 844 };
  const sheet = box(89, 13, 364, 755);
  const input = {
    viewport, gap: 12, stack: box(686, 16, 358, 66), dockedHeight: 66, dockedWidth: 340, dockedCenter: 195,
    primary: sheet, dialogs: [sheet],
    // Kopf, Fuss und ein Knopf im Formular (der Datumswaehler) an der Stelle,
    // an der der Stapel sonst steht - deshalb Lage 5 statt Lage 4.
    zones: [box(89, 13, 364, 70), box(758, 13, 364, 73), box(690, 29, 332, 48)],
  };
  const decision = chooseToastPlacement(input);
  assert.ok(decision, 'Vorbedingung: der Stapel wird im Dialog platziert');
  assert.equal(decision.covers, false, 'Vorbedingung: er verdeckt keine Leiste - deshalb blieb er bisher stehen');
  assert.equal(persistentToastMustYield({ ...input, decision }), true, 'im Blatt, ueber dem Formular: er weicht');

  // Kompakt (48px) passt er in den Streifen ueber dem Blatt - dort bleibt er.
  const compact = { ...input, stack: box(704, 16, 358, 48), dockedHeight: 48 };
  const above = chooseToastPlacement(compact);
  assert.ok(above && above.top + 48 <= sheet.top, 'kompakt liegt er ueber dem Blatt');
  assert.equal(persistentToastMustYield({ ...compact, decision: above }), false, 'neben dem Dialog bleibt er sichtbar');

  // Am eigenen Platz, ohne den Dialog zu beruehren: nichts zu tun.
  assert.equal(persistentToastMustYield({ ...input, decision: null, stack: box(10, 16, 358, 48) }), false);
  // Am eigenen Platz UEBER dem Dialog-Inhalt (Lage 4 liefert null): er weicht.
  const lage4 = { ...input, zones: input.zones.slice(0, 2) };
  assert.equal(chooseToastPlacement(lage4), null, 'Vorbedingung: Lage 4, er bleibt stehen');
  assert.equal(persistentToastMustYield({ ...lage4, decision: null }), true);
});

test('M14: ueber einem Dialog nimmt die Lage die Erinnerung zurueck, eine gewoehnliche Meldung bleibt', () => {
  for (const reminder of [true, false]) {
    const sheet = box(89, 13, 364, 755);
    const dialog = new FakeEl('div', { attrs: { role: 'dialog', 'aria-modal': 'true' }, rect: sheet })
      .add(new FakeEl('header', { cls: 'modal-panel__header', rect: box(89, 13, 364, 70) }), new FakeEl('button', { rect: box(690, 29, 332, 48) }));
    const toast = new FakeEl('div', { cls: reminder ? 'toast toast--reminder' : 'toast', rect: box(686, 16, 358, 66) });
    const stack = new FakeEl('div', { rect: box(686, 16, 358, 66) }).add(toast);
    const body = new FakeEl('body').add(dialog, stack);
    const decision = withDom({ body }, () => placeToastStack(stack), PHONE);
    assert.equal(toast.classList.contains('toast--tucked'), reminder, 'zurueckgenommen wie beim Einklappen');
    assert.equal(toast.inert, reminder, 'unsichtbar heisst auch unerreichbar');
    assert.equal(toast.parentElement, stack, 'nicht entfernt: mit dem Schliessen steht sie wieder da');
    assert.equal(decision == null, reminder);
  }
});

test('M14: mobil ist die Erinnerung eine Zeile in Zielgroesse, der Kicker bleibt vorgelesen', () => {
  const doc = parseHtml('<html><body><div class="toast toast--reminder"><button class="toast__reminder-text"><strong>x</strong><span>y</span></button></div></body></html>');
  const [toast, text, kicker] = ['.toast', '.toast__reminder-text', 'strong'].map((sel) => elementOf(doc, sel));
  const get = (/** @type {any} */ el, /** @type {any} */ prop, env = PHONE_ENV) => shellCss.value(el, prop, { env });
  const pad = ['padding-block-start', 'padding-block-end'].map((prop) => px(get(toast, prop) ?? '0'));
  assert.deepEqual(pad, [0, 0], 'das Polster traegt die Treffflaeche');
  assert.equal(px(get(text, 'min-height')), px(shellCss.resolve('var(--target-base)', text, { env: PHONE_ENV })), 'die Hoehe ist die Treffflaeche des Knopfs, der die Erinnerung oeffnet');
  // Weggeschnitten, nicht ausgeblendet: der Screenreader liest ihn weiter.
  assert.match(`${get(kicker, 'clip')} ${get(kicker, 'clip-path')}`, /rect\(0, ?0, ?0, ?0\)|inset\(50%\)/);
  assert.equal(get(kicker, 'position'), 'absolute');
  assert.notEqual(get(kicker, 'display'), 'none');
  assert.notEqual(get(kicker, 'visibility'), 'hidden');
  assert.doesNotMatch(String(get(kicker, 'clip', DESKTOP)), /rect/, 'am Desktop steht er da');
});

// --------------------------------------------------------
// Erfolg steht auf Glas, nicht auf Gruen (Re-Critique 2026-09-27, C2)
// --------------------------------------------------------
//
// 118 Aufrufe von showToast(..., 'success') liefen ueber EINEN Baustein und
// jeder zeigte eine gruene Vollflaeche. Die Regel, die hier gehalten wird: die
// Flaeche, die ein Erfolgs-Toast am Ende WIRKLICH bekommt - ueber alle
// Stylesheets in Ladereihenfolge, mit Spezifitaet, mit und ohne
// backdrop-filter -, ist das Shell-Material, nie die Erfolgsfarbe; die Farbe
// sitzt am Icon. Fehler behalten ihre Vollflaeche.

/** Eine Flaeche des Stapels samt Icon im Dokument, mit ihrer Umgebung. @param {string} cls */
const surface = (cls) => {
  const doc = parseHtml(`<html><body><div class="shell-bottom-stack"><div class="${cls}"><i class="toast__icon"></i><span>x</span></div></div></body></html>`);
  return { html: elementOf(doc, 'html'), el: elementOf(doc, `.${cls.split(' ').join('.')}`), icon: elementOf(doc, '.toast__icon') };
};
/** Mit Glas und ohne: ein Browser ohne `backdrop-filter` nimmt den opaken Rueckfall, reduzierte Transparenz ihren eigenen. */
const BROWSERS = { 'mit backdrop-filter': MODERN, 'ohne backdrop-filter': { ...MODERN, supports: (/** @type {string} */ c) => !/backdrop-filter/.test(c) },
  'reduzierte Transparenz': { ...MODERN, media: { ...MODERN.media, 'prefers-reduced-transparency': 'reduce' } } };

test('ein Erfolgs-Toast steht auf dem Shell-Material, das Gruen traegt das Icon', () => {
  for (const [browser, base] of Object.entries(BROWSERS)) {
    const [plain, success, danger] = ['toast', 'toast toast--success', 'toast toast--danger'].map(surface);
    for (const { name, scheme } of THEMES.filter((t) => !t.choice)) {
      const env = { ...base, media: { ...base.media, 'prefers-color-scheme': scheme } };
      const bg = (/** @type {any} */ s) => shellCss.value(s.el, 'background-color', { env });
      const where = `${name}, ${browser}`;
      assert.equal(bg(success), bg(plain), `${where}: dieselbe Flaeche wie jede Meldung`);
      const material = color(shellCss.resolve('var(--toast-bg)', plain.el, { env })).slice(0, 3);
      assert.ok(color(bg(plain)).slice(0, 3).every((c, i) => Math.abs(c - material[i]) <= 30), `${where}: die Flaeche ist das Shell-Material (${bg(plain)})`);
      assert.notDeepEqual(color(bg(danger)).slice(0, 3), color(bg(plain)).slice(0, 3), `${where}: ein Fehler bleibt eine deutliche Flaeche`);
      const [r, g, b] = color(shellCss.value(success.icon, 'color', { env }));
      assert.ok(g > r && g > b, `${where}: das Haekchen traegt die Erfolgsfarbe (${r}, ${g}, ${b})`);
    }
  }
});

// --------------------------------------------------------
// Liste+Detail: der Fuss der Detailspalte (Re-Critique 2026-09-28, A3 P1-1)
// --------------------------------------------------------

/*
 * Gemessen bei 1280x800 in den Aufgaben: der Toast lag bei 560-940/710-776,
 * "Loeschen" im Fuss der Detailspalte bei 716-828/730-770; `elementFromPoint`
 * auf der Knopfmitte lieferte den Toast. Die Platzierung kannte nur Dialoge,
 * die Spalte ist keiner. Gefahren wird hier das ECHTE `placeToastStack` gegen
 * einen kleinsten DOM-Stub - die reine Wahl der Lage haette die Spalte schon
 * immer richtig behandelt, sie wurde ihr nur nie gezeigt.
 */
function parseSelector(selector) {
  return selector.split(',').map((part) => {
    const s = part.trim();
    const tag = s.match(/^[a-z][\w-]*/)?.[0] ?? null;
    const classes = [...s.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    const attrs = [...s.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].map((m) => [m[1], m[2]]);
    return { tag, classes, attrs, unsupported: s.includes(':') };
  });
}

class FakeEl {
  /** @param {string} tag @param {{ cls?: string, attrs?: Record<string, string>, rect?: any, overflow?: string }} [options] */
  constructor(tag, { cls = '', attrs = {}, rect = null, overflow = 'visible' } = {}) {
    this.tagName = tag.toUpperCase();
    this.cls = new Set(cls.split(' ').filter(Boolean));
    this.attrs = new Map(Object.entries(attrs));
    this.rectBox = rect;
    this.overflow = overflow;
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.inert = false;
    this.props = new Map();
    this.style = {
      setProperty: (k, v) => this.props.set(k, v),
      removeProperty: (k) => this.props.delete(k),
    };
    this.classList = {
      contains: (c) => this.cls.has(c),
      add: (c) => this.cls.add(c),
      remove: (c) => this.cls.delete(c),
    };
  }

  add(...kids) {
    for (const kid of kids) { kid.parentElement = this; this.children.push(kid); }
    return this;
  }

  matchesOne({ tag, classes, attrs, unsupported }) {
    if (unsupported) return false;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (!classes.every((c) => this.cls.has(c))) return false;
    return attrs.every(([k, v]) => this.attrs.has(k) && (v === undefined || this.attrs.get(k) === v));
  }

  matches(selector) { return parseSelector(selector).some((p) => this.matchesOne(p)); }
  closest(selector) {
    for (let n = this; n; n = n.parentElement) if (n.matches?.(selector)) return n;
    return null;
  }

  descendants() { return this.children.flatMap((c) => [c, ...c.descendants()]); }
  querySelectorAll(selector) { return this.descendants().filter((n) => n.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  contains(other) { return other === this || this.descendants().includes(other); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  getBoundingClientRect() { return this.rectBox ?? box(0, 0, 0, 0); }
  getClientRects() { return this.rectBox ? [this.rectBox] : []; }
  checkVisibility() { return Boolean(this.rectBox); }
}

/** Aufgaben bei 1280x800: Liste links, Detailspalte rechts, Toast am Platz. */
function splitViewScene({ reminder = false } = {}) {
  const body = new FakeEl('body');
  const pane = new FakeEl('section', { cls: 'split-view__detail', rect: box(140, 680, 576, 644), overflow: 'auto' });
  const head = new FakeEl('header', { cls: 'split-view__detail-head', rect: box(140, 680, 576, 72) })
    .add(new FakeEl('button', { rect: box(152, 1150, 96, 44) }));
  const content = new FakeEl('div', { cls: 'detail-view', rect: box(212, 680, 576, 498) })
    .add(new FakeEl('button', { rect: box(300, 700, 200, 40) }));
  const deleteBtn = new FakeEl('button', { cls: 'btn btn--danger-outline', rect: box(730, 716, 112, 40) });
  const footer = new FakeEl('div', { cls: 'detail-view__footer split-view__detail-footer', rect: box(710, 680, 576, 64) })
    .add(deleteBtn, new FakeEl('button', { cls: 'btn btn--primary', rect: box(730, 1100, 120, 40) }));
  pane.add(head, content, footer);
  const list = new FakeEl('div', { cls: 'split-view__list', rect: box(140, 280, 376, 644) });
  const split = new FakeEl('div', { cls: 'split-view', rect: box(140, 280, 976, 644) }).add(list, pane);
  body.add(split);

  const toast = new FakeEl('div', { cls: reminder ? 'toast toast--reminder' : 'toast', rect: box(710, 560, 380, 66) });
  const stack = new FakeEl('div', { cls: 'shell-bottom-stack', rect: box(710, 560, 380, 66) }).add(toast);
  body.add(stack);
  return { body, pane, list, footer, deleteBtn, stack, toast };
}

function withDom(scene, fn, viewport = { clientWidth: 1280, clientHeight: 800 }, props = /** @type {Record<string, string>} */ ({})) {
  const saved = { document: global.document, getComputedStyle: global.getComputedStyle };
  global.document = {
    body: scene.body,
    activeElement: scene.body,
    documentElement: viewport,
    querySelectorAll: (sel) => scene.body.querySelectorAll(sel),
    querySelector: (sel) => scene.body.querySelector(sel),
    elementFromPoint: () => null,
  };
  global.getComputedStyle = (el) => ({
    overflowX: el.overflow ?? 'visible',
    overflowY: el.overflow ?? 'visible',
    getPropertyValue: (name) => (name === '--toast-dock-gap' ? '12px' : props[name] ?? ''),
  });
  try {
    return fn();
  } finally {
    global.document = saved.document;
    global.getComputedStyle = saved.getComputedStyle;
  }
}

/* SEIT R22 (D18) STEHT ER UNTEN IN DER LISTENSPALTE. Die Detailspalte ist eine
 * Sperrzone, kein Dialog: ausgerichtet an ihr stand der Stapel mittig ueber
 * ihrem Inhalt (gemessen Aufgaben 1440: x 883-1263 in der Spalte 738-1408, y
 * 371). Er gehoert zur Liste, deren Handlung er meldet. */
test('A3 P1-1 + R22 D18: in Liste+Detail steht der Stapel unten in der Listenspalte, Spalte und Fuss bleiben frei', () => {
  const scene = splitViewScene();
  const decision = withDom(scene, () => placeToastStack(scene.stack));
  assert.ok(decision, 'der Stapel blieb auf "Loeschen" stehen - die Detailspalte zaehlte nicht');
  assert.equal(scene.stack.dataset.dock, 'placed');
  const width = parseFloat(scene.stack.props.get('--toast-dock-width'));
  const center = parseFloat(scene.stack.props.get('--toast-dock-center'));
  const placed = box(decision.top, center - width / 2, width, 66);
  const list = scene.list.getBoundingClientRect();
  assert.ok(!intersects(placed, scene.pane.getBoundingClientRect()), 'nichts von der Detailspalte liegt unter dem Stapel');
  assert.ok(!intersects(placed, scene.deleteBtn.getBoundingClientRect()), '"Loeschen" bleibt frei');
  assert.ok(placed.left >= list.left && placed.right <= list.right, `in der Listenspalte (${placed.left}..${placed.right})`);
  assert.equal(placed.bottom, 776, 'unten an seinem Platz, nicht mitten in der Liste');
});

test('R22 D18: listColumnDock nimmt Breite und Mitte der Listenspalte, nie breiter als sie', () => {
  assert.deepEqual(listColumnDock({ stack: { width: 380 }, list: { left: 252, width: 462 }, gap: 12 }), { width: 380, center: 483 });
  assert.deepEqual(listColumnDock({ stack: { width: 380 }, list: { left: 0, width: 300 }, gap: 12 }), { width: 276, center: 150 },
    'eine schmale Spalte macht den Stapel schmaler, statt ihn ueber die Detailspalte ragen zu lassen');
});

test('A3 P1-1: die Erinnerung weicht der Detailspalte nicht ganz - nur ihrem Fuss', () => {
  const scene = splitViewScene({ reminder: true });
  const decision = withDom(scene, () => placeToastStack(scene.stack));
  assert.ok(decision, 'die Erinnerung blieb auf dem Fuss');
  assert.equal(scene.toast.classList.contains('toast--tucked'), false,
    'eine Erinnerung verschwaende sonst, solange rechts ein Detail offen ist - also fast immer');
  assert.equal(scene.toast.inert, false);
});

test('A3 P1-1: ohne Detailspalte (unter der Schwelle) bleibt der Stapel, wo er steht', () => {
  const scene = splitViewScene();
  scene.pane.rectBox = null;
  for (const n of scene.pane.descendants()) n.rectBox = null;
  const decision = withDom(scene, () => placeToastStack(scene.stack));
  assert.equal(decision, null);
  assert.equal(scene.stack.dataset.dock, undefined);
});

// --------------------------------------------------------
// Sperrzonen ausserhalb von Dialogen (#1917)
// --------------------------------------------------------

/*
 * Gemessen bei 390x844 im Wand-Modus (de): der Hinweis beim Einschalten stand
 * bei 16..124/16..374, die Uhrzeit bei 16..64/16..150, das Datum bei
 * 68..97/16..200 - beide zu 100 % verdeckt, acht Sekunden lang. Die Lage kannte
 * nur Dialoge und stieg ohne einen sofort aus. Uhr und Fuss tragen jetzt
 * `data-toast-keepout`; hier die reine Wahl mit genau dieser Geometrie, eine
 * Zufallsreihe ohne Dialog, und das ECHTE `placeToastStack` gegen den DOM-Stub.
 */
const WALL_CLOCK = [box(16, 16, 133.9, 48), box(68, 16, 183.9, 29.4)];
const wallPhone = (overrides = {}) => {
  const stack = box(16, 16, 358, 108.3);
  return {
    viewport: { width: 390, height: 844 },
    gap: 12,
    safeTop: 0,
    safeBottom: 0,
    stack,
    dockedHeight: stack.height,
    dockedWidth: stack.width,
    dockedCenter: 195,
    primary: stack,
    dialogs: [],
    zones: [],
    keepout: [...WALL_CLOCK, box(716, 16, 358, 128)],
    ...overrides,
  };
};

test('#1917: der Hinweis der Wand weicht der Uhr und bleibt oben (390x844)', () => {
  const input = wallPhone();
  const decision = chooseToastPlacement(input);
  assert.ok(decision, 'der Stapel blieb auf der Uhr stehen - ohne Dialog zaehlte keine Sperrzone');
  const r = placedRect(input, decision);
  for (const zone of input.keepout) {
    assert.ok(!intersects(r, zone), `der Stapel ${r.top}..${r.bottom} liegt auf der Sperrzone ${zone.top}..${zone.bottom}`);
  }
  assert.equal(decision.covers, false);
  // Die naechste freie Kante zu seinem Platz: direkt unter dem Datum, mit
  // Abstand. Meldungen stehen an der Wand oben (#1559) - nicht ueber dem Fuss.
  assert.ok(Math.abs(decision.top - (97.4 + 12)) < 0.01, `Oberkante ${decision.top}, erwartet unter dem Datum`);
  assert.equal(r.left, 16, 'er springt nur senkrecht: Breite und Mitte seines Platzes');
  assert.equal(r.width, 358);
});

test('#1917: neben der Uhr bleibt der Stapel, wo er steht (1280x800)', () => {
  const stack = box(16, 450, 380, 108.3);
  const input = wallPhone({
    viewport: { width: 1280, height: 800 },
    stack,
    dockedWidth: 380,
    dockedCenter: 640,
    primary: stack,
    keepout: [...WALL_CLOCK, box(720, 24, 1232, 80)],
  });
  assert.equal(chooseToastPlacement(input), null, 'eine Meldung springt nicht ohne Grund');
});

test('#1917: ohne Sperrzone und ohne Dialog aendert sich nichts', () => {
  assert.equal(chooseToastPlacement(wallPhone({ keepout: [] })), null);
  assert.equal(chooseToastPlacement({ ...wallPhone(), keepout: undefined }), null, 'der Parameter ist optional');
});

test('#1917: kein Platz zwischen Uhr und Fuss - der Stapel bleibt im Bild und deckt so wenig wie moeglich', () => {
  // 320x300 mit hohem Hinweis: zwischen Datum (97) und Fuss (172) passen keine 129px.
  const stack = box(16, 16, 288, 128.9);
  const input = wallPhone({
    viewport: { width: 320, height: 300 },
    stack,
    dockedHeight: stack.height,
    dockedWidth: stack.width,
    dockedCenter: 160,
    primary: stack,
    keepout: [...WALL_CLOCK, box(172, 16, 288, 128)],
  });
  checkInvariant(input, 'enge Wand');
  const decision = chooseToastPlacement(input);
  assert.ok(decision && decision.covers, 'Reichweite: hier gibt es keine freie Lage');
});

test('#1917, jede Geometrie ohne Dialog: im Bild, und keine Sperrzone verdeckt, wo es eine freie Lage gibt', () => {
  const rnd = lcg(1917);
  const between = (a, b) => a + (b - a) * rnd();
  let moved = 0;
  for (let i = 0; i < 3000; i += 1) {
    const vw = Math.round(between(320, 1600));
    const vh = Math.round(between(320, 1100));
    const gap = Math.round(between(8, 16));
    const safeTop = rnd() < 0.4 ? Math.round(between(0, 50)) : 0;
    const safeBottom = rnd() < 0.4 ? Math.round(between(0, 40)) : 0;
    const width = Math.min(380, vw - 32);
    const h = rnd() < 0.1 ? between(vh * 0.6, vh * 1.4) : between(40, 200);
    // Der Stapel steht oben (Wand) oder unten (jede andere Seite).
    const top = rnd() < 0.5 ? safeTop + 16 : vh - between(16, 120) - h;
    const stack = box(top, (vw - width) / 2, width, h);
    // Uhr oben links, Fuss unten ueber die Breite, dazu gelegentlich eine Zone irgendwo.
    const keepout = [];
    if (rnd() < 0.8) keepout.push(box(safeTop + 16, 16, between(100, 420), between(40, 120)));
    if (rnd() < 0.8) {
      const fh = between(64, 160);
      keepout.push(box(vh - fh, 0, vw, fh));
    }
    if (rnd() < 0.3) {
      const zh = between(30, 120);
      keepout.push(box(between(0, vh - zh), between(0, vw / 2), between(60, vw / 2), zh));
    }
    const input = {
      viewport: { width: vw, height: vh },
      gap,
      safeTop,
      safeBottom,
      stack,
      dockedHeight: h,
      dockedWidth: width,
      dockedCenter: vw / 2,
      primary: stack,
      dialogs: [],
      zones: [],
      keepout,
    };
    if (chooseToastPlacement(input)) moved += 1;
    checkInvariant(input, `Sperrzonen #${i}`);
  }
  assert.ok(moved > 300, `Reichweite: nur ${moved} von 3000 Geometrien bewegten den Stapel`);
});

/*
 * #1955: bei 768x1024 wich der Hinweis der Uhr nach UNTEN aus, auf die erste
 * Programmzeile, obwohl rechts neben der Uhr Platz war. Ohne Dialog tritt er
 * jetzt zuerst zur Seite - nur, wenn er in seiner vollen Breite mit Abstand
 * neben die Zone passt, sonst bleibt es bei der senkrechten Lage.
 */
const wallTablet = (overrides = {}) => {
  const stack = box(16, 194, 380, 66);
  return wallPhone({
    viewport: { width: 768, height: 1024 },
    stack,
    dockedHeight: stack.height,
    dockedWidth: stack.width,
    dockedCenter: 384,
    primary: stack,
    keepout: [box(23, 23, 300, 70), box(97, 23, 210, 30), box(900, 23, 722, 101)],
    sidestep: 'right',
    ...overrides,
  });
};

test('#1955: neben der Uhr ist Platz - der Stapel tritt zur Seite und bleibt in seiner Zeile (768x1024)', () => {
  const decision = chooseToastPlacement(wallTablet());
  assert.deepEqual(decision, { top: 16, left: 335, covers: false }, 'rechts neben die Uhr, mit Abstand');
});

test('#1955: in RTL gespiegelt - die Uhr steht rechts, der Stapel tritt nach links', () => {
  const decision = chooseToastPlacement(wallTablet({
    keepout: [box(23, 445, 300, 70), box(97, 535, 210, 30), box(900, 23, 722, 101)],
    sidestep: 'left',
  }));
  assert.deepEqual(decision, { top: 16, left: 53, covers: false });
});

test('#1955: sind beide Seiten frei, gewinnt die Seite der Schreibrichtung am Zeilenende', () => {
  const narrow = {
    viewport: { width: 1280, height: 800 },
    stack: box(16, 450, 380, 66),
    dockedCenter: 640,
    keepout: [box(16, 600, 80, 70)],
  };
  assert.equal(chooseToastPlacement(wallTablet(narrow))?.left, 692, 'LTR: rechts');
  assert.equal(chooseToastPlacement(wallTablet({ ...narrow, sidestep: 'left' }))?.left, 208, 'RTL: links');
});

test('#1955: passt nicht der ganze Stapel in voller Breite daneben, bleibt er bei der senkrechten Lage', () => {
  // Ein Pixel zu wenig neben der Uhr: 768 - 12 - 380 = 376, die Uhr endet bei 365.
  const tight = wallTablet({ keepout: [box(23, 23, 342, 70)] });
  const decision = chooseToastPlacement(tight);
  assert.deepEqual(decision, chooseToastPlacement({ ...tight, sidestep: null }));
  assert.equal(decision?.top, 105);
  assert.equal(decision?.left, undefined);
  // Und das Telefon: nie ein gequetschter Toast neben der Uhr.
  const phone = wallPhone({ sidestep: 'right' });
  assert.deepEqual(chooseToastPlacement(phone), chooseToastPlacement(wallPhone()));
});

test('#1955, jede Geometrie: der Schritt zur Seite bleibt im Bild und frei, sonst gilt genau die alte Lage', () => {
  const rnd = lcg(1955);
  const between = (/** @type {number} */ a, /** @type {number} */ b) => a + (b - a) * rnd();
  let sideways = 0;
  for (let i = 0; i < 3000; i += 1) {
    const vw = Math.round(between(320, 1600));
    const vh = Math.round(between(320, 1100));
    const width = Math.min(380, vw - 32);
    const h = between(40, 200);
    const stack = box(16, (vw - width) / 2, width, h);
    const keepout = [box(16, rnd() < 0.5 ? 16 : vw - 316, between(100, 300), between(40, 120))];
    const input = {
      viewport: { width: vw, height: vh }, gap: 12, safeTop: 0, safeBottom: 0,
      stack, dockedHeight: h, dockedWidth: width, dockedCenter: vw / 2, primary: stack,
      dialogs: [], zones: [], keepout,
    };
    const before = chooseToastPlacement(input);
    const after = chooseToastPlacement({ ...input, sidestep: rnd() < 0.5 ? 'left' : 'right' });
    if (after?.left === undefined) {
      assert.deepEqual(after, before, `#${i}`);
      continue;
    }
    sideways += 1;
    const r = box(after.top, after.left, width, h);
    assert.equal(after.top, 16, `#${i}: nur seitwaerts`);
    assert.ok(r.left >= 12 && r.right <= vw - 12, `#${i}: Rand ${r.left}..${r.right} in ${vw}`);
    assert.ok(keepout.every((z) => !intersects(r, z)), `#${i}: auf der Sperrzone`);
  }
  assert.ok(sideways > 300, `Reichweite: nur ${sideways}`);
});

test('#1955: die seitliche Sicherheitszone ist kein Platz - unter die Kerbe tritt der Stapel nicht', () => {
  // 780x360 quer, die Uhr endet bei 372: rechts bliebe 384..764, die Kerbe beginnt bei 736.
  const landscape = {
    viewport: { width: 780, height: 360 },
    stack: box(16, 200, 380, 66),
    dockedCenter: 390,
    keepout: [box(16, 16, 356, 48)],
  };
  assert.equal(chooseToastPlacement(wallTablet(landscape))?.left, 384, 'Vorbedingung: ohne Kerbe passt er daneben');
  const right = chooseToastPlacement(wallTablet({ ...landscape, safeRight: 44 }));
  assert.equal(right?.left, undefined, 'sonst stuende er bis 764, unter der Kerbe ab 736');
  assert.equal(right?.top, 76, 'er weicht senkrecht aus wie ohne Platz');
  const mirrored = { ...landscape, keepout: [box(16, 408, 356, 48)], sidestep: 'left' };
  assert.equal(chooseToastPlacement(wallTablet(mirrored))?.left, 16);
  assert.equal(chooseToastPlacement(wallTablet({ ...mirrored, safeLeft: 44 }))?.left, undefined, 'links ebenso');
});

const KEEPOUT_ATTR = KEEPOUT_SELECTOR.replace(/^\[|\]$/g, '');

/** Die Wand bei 390x844: Uhr oben links, Fuss klebt unten, Hinweis auf der Uhr. */
function wallScene({ marked = true, modal = false } = {}) {
  const mark = marked ? { [KEEPOUT_ATTR]: '' } : {};
  const body = new FakeEl('body');
  const scroller = new FakeEl('main', { cls: 'app-content', rect: box(0, 0, 390, 844), overflow: 'auto' });
  const time = new FakeEl('time', { cls: 'clock-widget__time', attrs: mark, rect: WALL_CLOCK[0] });
  const date = new FakeEl('p', { cls: 'clock-widget__date', attrs: mark, rect: WALL_CLOCK[1] });
  const clock = new FakeEl('div', { cls: 'clock-widget clock-widget--wall', rect: box(16, 16, 358, 81.4) }).add(time, date);
  const exit = new FakeEl('button', { cls: 'wall__foot-btn', rect: box(780, 200, 174, 48) });
  const foot = new FakeEl('div', { cls: 'wall__foot', attrs: mark, rect: box(716, 16, 358, 128) }).add(exit);
  const wall = new FakeEl('div', { cls: 'wall', rect: box(0, 0, 390, 1215) }).add(clock, foot);
  body.add(scroller.add(wall));
  if (modal) {
    // Ein kurzer modaler Dialog in der Bildmitte: er beruehrt den Stapel nicht.
    body.add(new FakeEl('div', { cls: 'modal-panel', attrs: { role: 'dialog', 'aria-modal': 'true' }, rect: box(300, 20, 350, 240) })
      .add(new FakeEl('button', { rect: box(480, 40, 120, 44) })));
  }
  const toast = new FakeEl('div', { cls: 'toast', rect: box(16, 16, 358, 108.3) });
  const stack = new FakeEl('div', { cls: 'shell-bottom-stack', rect: box(16, 16, 358, 108.3) }).add(toast);
  body.add(stack);
  return { body, time, date, foot, stack, toast };
}
const PHONE = { clientWidth: 390, clientHeight: 844 };

test('#1917: placeToastStack liest die Sperrzonen aus dem Dokument und setzt die Lage (390x844)', () => {
  const scene = wallScene();
  const decision = withDom(scene, () => placeToastStack(scene.stack), PHONE);
  assert.ok(decision, 'der Stapel blieb auf der Uhr - `[data-toast-keepout]` wurde nicht gelesen');
  assert.equal(scene.stack.dataset.dock, 'placed');
  const width = parseFloat(scene.stack.props.get('--toast-dock-width'));
  const center = parseFloat(scene.stack.props.get('--toast-dock-center'));
  const placed = box(parseFloat(scene.stack.props.get('--toast-dock-top')), center - width / 2, width, 108.3);
  for (const el of [scene.time, scene.date, scene.foot]) {
    const zone = el.getBoundingClientRect();
    assert.ok(!intersects(placed, zone), `der Stapel ${placed.top}..${placed.bottom} liegt auf .${[...el.cls][0]}`);
  }
  assert.equal(width, 358, 'in seiner eigenen Breite, nicht in der eines Dialogs');
  assert.equal(center, 195);
  assert.ok(placed.top < 150, `er bleibt oben (#1559), steht aber bei ${placed.top}`);
});

test('#1917: ohne Auszeichnung bleibt der Stapel stehen - die Regel haengt am Attribut, an keiner Seite', () => {
  const scene = wallScene({ marked: false });
  const decision = withDom(scene, () => placeToastStack(scene.stack), PHONE);
  assert.equal(decision, null);
  assert.equal(scene.stack.dataset.dock, undefined);
});

test('#1917: eine weggescrollte Uhr ist keine Sperrzone mehr', () => {
  const scene = wallScene();
  scene.time.rectBox = box(-355, 16, 133.9, 48);
  scene.date.rectBox = box(-303, 16, 183.9, 29.4);
  const decision = withDom(scene, () => placeToastStack(scene.stack), PHONE);
  assert.equal(decision, null, 'der Stapel steht oben frei und springt nicht');
});

test('#1917: unter einem modalen Dialog zaehlen die Sperrzonen nicht', () => {
  const scene = wallScene({ modal: true });
  const decision = withDom(scene, () => placeToastStack(scene.stack), PHONE);
  assert.equal(decision, null, 'der Hintergrund des Dialogs deckt Uhr und Fuss ab');
});

/** Die Wand bei 768x1024: Uhr am Zeilenanfang, der Hinweis mittig darueber. */
function tabletScene({ rtl = false, popover = false, props = {} } = {}) {
  const scene = /** @type {any} */ (wallScene());
  const x = (/** @type {number} */ left, /** @type {number} */ width) => (rtl ? 768 - left - width : left);
  scene.time.rectBox = box(23, x(23, 300), 300, 70);
  scene.date.rectBox = box(97, x(23, 210), 210, 30);
  scene.foot.rectBox = box(900, 23, 722, 101);
  // Die scrollende Huelle so gross wie das Bild: sie beschneidet die Zonen.
  scene.body.children[0].rectBox = box(0, 0, 768, 1024);
  scene.stack.rectBox = box(16, 194, 380, 66);
  scene.toast.rectBox = scene.stack.rectBox;
  if (popover) {
    // Ein nicht modales Popover weit weg vom Stapel.
    scene.body.add(new FakeEl('div', { attrs: { role: 'dialog' }, rect: /** @type {any} */ (box(500, 100, 200, 100)) }));
  }
  const viewport = { clientWidth: 768, clientHeight: 1024, dir: rtl ? 'rtl' : 'ltr' };
  const decision = withDom(scene, () => placeToastStack(scene.stack), viewport, props);
  return {
    decision,
    top: parseFloat(scene.stack.props.get('--toast-dock-top')),
    center: parseFloat(scene.stack.props.get('--toast-dock-center')),
    width: parseFloat(scene.stack.props.get('--toast-dock-width')),
  };
}

test('#1955: placeToastStack setzt die Mitte neben der Uhr, in RTL gespiegelt', () => {
  const ltr = tabletScene();
  assert.deepEqual([ltr.top, ltr.center, ltr.width], [16, 525, 380]);
  const rtl = tabletScene({ rtl: true });
  assert.deepEqual([rtl.top, rtl.center, rtl.width], [16, 243, 380]);
});

test('#1955: placeToastStack liest die seitlichen Sicherheitszonen, und tokens.css liefert sie', () => {
  // Rechts endet der Stapel bei 715: 60px Kerbe lassen nur bis 696 Platz.
  const ltr = tabletScene({ props: { '--safe-area-inset-right': '60px' } });
  assert.deepEqual([ltr.top, ltr.center], [139, 384], 'senkrecht statt unter die Kerbe');
  const rtl = tabletScene({ rtl: true, props: { '--safe-area-inset-left': '60px' } });
  assert.deepEqual([rtl.top, rtl.center], [139, 384]);
  const css = readFileSync(new URL('../public/styles/tokens.css', import.meta.url), 'utf8');
  const root = [...eachRule(css)].filter((r) => r.selector.trim() === ':root' && !r.at.length).map((r) => r.body).join('');
  for (const side of ['left', 'right']) {
    assert.match(root, new RegExp(`--safe-area-inset-${side}:\\s*env\\(safe-area-inset-${side}, 0px\\)`));
  }
});

test('#1955: mit offenem Dialog tritt der Stapel nicht zur Seite', () => {
  const { top, center } = tabletScene({ popover: true });
  assert.deepEqual([top, center], [139, 384], 'senkrecht unter das Datum, wie bisher');
});

// --------------------------------------------------------
// Das Shell-Material im Dunkeln (Re-Critique 2026-09-28, A1 P2-2)
// --------------------------------------------------------

/*
 * Toast und Sammelaktions-Pille standen auf --neutral-800, und das wird im
 * Dunkelmodus hell (#E7E2DA): "Gespeichert" war die hellste Flaeche im Bild.
 * Die Zusage, je Theme (dunkel per Vorliebe UND per Wahl), mit und ohne Glas: der
 * Grund ist nie heller als --color-surface-raised, und Schrift und Tinten halten
 * ihren Kontrast opak, ueber der Buehne und ueber reinem Weiss (einem Foto darunter).
 */
test('A1 P2-2: der Toast ist im Dunkeln nicht die hellste Flaeche, und alles darauf bleibt lesbar', () => {
  for (const [browser, base] of Object.entries(BROWSERS)) {
    for (const cls of ['toast', 'toast toast--success', 'list-bulkbar']) {
      const { html, el, icon } = surface(cls);
      eachTheme(html, base, (env, theme) => {
        const state = snapshot();
        const read = (/** @type {string} */ value, node = el) => color(shellCss.resolve(value, node, { env, state }));
        const own = color(shellCss.value(el, 'background-color', { env, state }));
        const where = `${cls}, ${theme}, ${browser}`;
        if (theme !== 'hell') {
          assert.ok(luminance(own) <= luminance(read('var(--color-surface-raised)')) + 1e-9, `${where}: heller als --color-surface-raised`);
        }
        // In ganzen Kanaelen, wie der Schirm sie zeigt.
        const over = (/** @type {number[]} */ under) => composite(own, under).map(Math.round);
        const grounds = { opak: own.slice(0, 3), 'ueber der Buehne': over(read('var(--color-bg)')), 'ueber einem weissen Foto': over([255, 255, 255]) };
        const inks = [['Schrift', color(shellCss.value(el, 'color', { env, state })), 4.5], ['Nebenschrift', read('var(--toast-text-secondary)'), 4.5],
          ['Gefahr', read('var(--shell-danger-ink)'), 4.5], ...(/success/.test(cls) ? [['Haekchen', color(shellCss.value(icon, 'color', { env, state })), 3]] : [])];
        for (const [on, ground] of Object.entries(grounds)) {
          for (const [name, ink, min] of /** @type {[string, number[], number][]} */ (inks)) {
            const ratio = contrastRatio(composite(ink, ground), ground);
            assert.ok(ratio >= min, `${where}, ${on}: ${name} nur ${ratio.toFixed(2)}:1`);
          }
        }
      });
    }
  }
});

// Critique R21 (gemessen 390x844): ueber dem offenen Mehr-Blatt (32-764) gab es
// keine freie Lage, der Rueckgaengig-Toast landete auf Griff und Suche
// (12-66, die Suche ab 62). Vor einer `[data-toast-yield]`-Flaeche weicht der
// Stapel ganz - zurueckgenommen, inert, Frist angehalten - und kommt mit dem
// Schliessen wieder.
test('R21: vor dem offenen Mehr-Blatt weicht der Stapel ganz und kommt mit dem Schliessen wieder', async () => {
  const events = [];
  const classes = new Set(['toast']);
  const toast = {
    dataset: {},
    inert: false,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    dispatchEvent: (e) => events.push(e.type),
  };
  let sheetOpen = true;
  const sheet = {
    closest: (sel) => (sel === '[inert]' && !sheetOpen ? sheet : null),
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ top: 32, bottom: 764, left: 12, right: 378, width: 366, height: 732 }),
  };
  const stack = {
    dataset: { dock: 'placed' },
    style: { removeProperty() {}, setProperty() {} },
    querySelectorAll: (sel) => (sel === '.toast' || (sel === '.toast[data-toast-yielded]' && toast.dataset.toastYielded)
      || (sel === '.toast--tucked' && classes.has('toast--tucked')) ? [toast] : []),
    getBoundingClientRect: () => ({ top: 694, bottom: 748, left: 12, right: 378, width: 366, height: 0 }),
  };
  const saved = { document: globalThis.document, CustomEvent: globalThis.CustomEvent };
  globalThis.CustomEvent ??= class { constructor(type) { this.type = type; } };
  globalThis.document = {
    querySelectorAll: (sel) => (sel === YIELD_SELECTOR ? [sheet] : []),
    documentElement: { clientHeight: 844, clientWidth: 390 },
  };
  try {
    assert.equal(placeToastStack(stack), null);
    assert.ok(classes.has('toast--tucked') && toast.inert, 'der Toast steht weiter ueber dem offenen Blatt');
    assert.equal(stack.dataset.dock, undefined, 'eine alte Lage am Dialog blieb gesetzt');
    assert.deepEqual(events, ['toast:hold'], 'die Frist laeuft weiter, waehrend der Toast nicht zu sehen ist');
    placeToastStack(stack);
    assert.deepEqual(events, ['toast:hold'], 'ein zweites Messen haelt die Frist nicht noch einmal an');
    sheetOpen = false;
    placeToastStack(stack);
    assert.ok(!classes.has('toast--tucked') && !toast.inert, 'nach dem Schliessen kommt der Toast nicht wieder');
    assert.deepEqual(events, ['toast:hold', 'toast:release'], 'die Frist laeuft nach dem Schliessen nicht weiter');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
  await withShell({}, ({ $ }) => assert.ok($('.more-sheet').matches(YIELD_SELECTOR), 'das Mehr-Blatt ist keine Flaeche, vor der der Stapel weicht'));
});
