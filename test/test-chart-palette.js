/**
 * Tests: die Farben der Datenreihen (--chart-series-1..7) in jedem Theme, wie die Kaskade sie ausrechnet.
 * Modul: public/styles/tokens.css ueber test/css-cascade.js, public/utils/budget-category-colors.ts
 *
 * WARUM: Bis Phase 4 (R8) las test-budget-ui.js die Hexwerte per Regex aus tokens.css und
 * nahm "die erste Definition ist hell, die zweite dunkel" an. Hier rechnet die Kaskade: dunkel
 * per Systemeinstellung und per Schalter am Wurzelelement sind zwei eigene Bloecke, und jeder kann fehlen.
 *
 * Ausfuehren: npm run test:chart-palette
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheet, elementOf, rootTokens, DESKTOP } from './css-cascade.js';
import { categoryTexture, TEXTURED_SERIES } from '../public/utils/budget-category-colors.ts';

/** @typedef {[number, number, number]} Rgb */
const SERIES = [1, 2, 3, 4, 5, 6, 7];
const dark = { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-color-scheme': 'dark' } };
const tokens = sheet('tokens.css');
/** @param {string} markup @param {typeof DESKTOP} env @returns {(name: string) => Rgb} */
function reader(markup, env) {
  const root = elementOf(`${markup}<i></i></html>`, 'html');
  return (name) => {
    const value = tokens.value(root, name, { env });
    const hex = /^#([\da-f]{6})$/i.exec(value ?? '')?.[1];
    assert.ok(hex, `${name} loest nicht auf eine Farbe auf: ${value}`);
    return /** @type {Rgb} */ ([0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  };
}
const THEMES = {
  hell: reader('<html>', DESKTOP),
  'dunkel per System': reader('<html>', dark),
  'dunkel per Schalter': reader('<html data-theme="dark">', DESKTOP),
};

const linear = (/** @type {number} */ c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const gamma = (/** @type {number} */ v) => { const c = Math.min(1, Math.max(0, v)); return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055); };
/** Machado et al. 2009, Schwere 1,0, auf linearem RGB. */
const DEFICIENCY = {
  deuteranopie: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  protanopie: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  tritanopie: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
/** @param {Rgb} color @param {number[][]} matrix @returns {Rgb} */
const seen = (color, matrix) => { const [r, g, b] = color.map(linear); return /** @type {Rgb} */ (matrix.map((row) => gamma(row[0] * r + row[1] * g + row[2] * b))); };
/** @param {Rgb} color */
function lab(color) {
  const [r, g, b] = color.map(linear);
  const f = (/** @type {number} */ t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047), y = f(r * 0.2126 + g * 0.7152 + b * 0.0722), z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
/** CIEDE2000: der Abstand, den ein Auge sieht. @param {Rgb} one @param {Rgb} two */
function distance(one, two) {
  const [L1, a1, b1] = lab(one), [L2, a2, b2] = lab(two), rad = Math.PI / 180;
  const cb = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2, G = 0.5 * (1 - Math.sqrt(cb ** 7 / (cb ** 7 + 25 ** 7)));
  const A1 = a1 * (1 + G), A2 = a2 * (1 + G), C1 = Math.hypot(A1, b1), C2 = Math.hypot(A2, b2);
  const angle = (/** @type {number} */ b, /** @type {number} */ a) => (Math.atan2(b, a) / rad + 360) % 360;
  const h1 = angle(b1, A1), h2 = angle(b2, A2), grey = C1 * C2 === 0;
  let dh = grey ? 0 : h2 - h1;
  if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
  let hb = h1 + h2;
  if (!grey) { if (Math.abs(h1 - h2) > 180) hb += hb < 360 ? 360 : -360; hb /= 2; }
  const dH = 2 * Math.sqrt(C1 * C2) * Math.sin(dh / 2 * rad), Lb = (L1 + L2) / 2, C = (C1 + C2) / 2;
  const T = 1 - 0.17 * Math.cos((hb - 30) * rad) + 0.24 * Math.cos(2 * hb * rad) + 0.32 * Math.cos((3 * hb + 6) * rad) - 0.2 * Math.cos((4 * hb - 63) * rad);
  const sL = 1 + 0.015 * (Lb - 50) ** 2 / Math.sqrt(20 + (Lb - 50) ** 2), sC = 1 + 0.045 * C, sH = 1 + 0.015 * C * T;
  const rT = -2 * Math.sqrt(C ** 7 / (C ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hb - 275) / 25) ** 2)) * rad);
  return Math.sqrt(((L2 - L1) / sL) ** 2 + ((C2 - C1) / sC) ** 2 + (dH / sH) ** 2 + rT * ((C2 - C1) / sC) * (dH / sH));
}
const luminance = (/** @type {Rgb} */ c) => { const [r, g, b] = c.map(linear); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const pairs = SERIES.flatMap((i) => SERIES.filter((j) => j > i).map((j) => /** @type {[number, number]} */ ([i, j])));

test('das Farbmass selbst: gleich ist 0, Tuerkis und Orange liegen weit auseinander', () => {
  assert.equal(distance([15, 118, 110], [15, 118, 110]), 0);
  assert.ok(distance([15, 118, 110], [194, 65, 12]) > 20);
});

// Critique 2026-10-16: bei Deuteranopie lagen Orange und Ocker (dE 0,9) sowie Indigo und Blau (1,9) praktisch aufeinander.
test('die Datenreihen bleiben bei Rot-Gruen-Schwaeche unterscheidbar; was bei Tritanopie zusammenfaellt, trennt die Schraffur', () => {
  const close = new Set();
  for (const [theme, color] of Object.entries(THEMES)) {
    for (const [i, j] of pairs) {
      const [a, b] = [color(`--chart-series-${i}`), color(`--chart-series-${j}`)];
      for (const kind of /** @type {const} */ (['deuteranopie', 'protanopie'])) {
        const d = distance(seen(a, DEFICIENCY[kind]), seen(b, DEFICIENCY[kind]));
        assert.ok(d >= 8, `${theme}: Serie ${i}/${j} bei ${kind} nur dE ${d.toFixed(1)}`);
      }
      const d = distance(seen(a, DEFICIENCY.tritanopie), seen(b, DEFICIENCY.tritanopie));
      if (d >= 8) continue;
      close.add(`${i}/${j}`);
      assert.notEqual(TEXTURED_SERIES.includes(i - 1), TEXTURED_SERIES.includes(j - 1), `${theme}: Serie ${i}/${j} bei Tritanopie dE ${d.toFixed(1)}: genau eine Seite braucht die Schraffur`);
    }
  }
  assert.ok(close.has('2/7'), `Reichweite: Petrol/Gruen ist das gemessene Paar (${[...close].join(', ')})`);
});

test('die Schraffur folgt der Kategorie, die Sammelscheibe bleibt glatt', () => {
  const index = new Map([['a', 1], ['b', TEXTURED_SERIES[0]], ['c', -1]]);
  assert.deepEqual(['a', 'b', 'c', 'x'].map((key) => categoryTexture(index, key)), [null, 'hatch', null, null]);
});

test('die Datenreihen tragen in jedem Theme mindestens 3:1 gegen den Seitengrund (WCAG 1.4.11)', () => {
  for (const [theme, color] of Object.entries(THEMES)) {
    const ground = luminance(color('--color-bg'));
    for (const i of SERIES) {
      const own = luminance(color(`--chart-series-${i}`));
      const ratio = (Math.max(own, ground) + 0.05) / (Math.min(own, ground) + 0.05);
      assert.ok(ratio >= 3, `${theme}: --chart-series-${i} nur ${ratio.toFixed(2)}:1`);
    }
  }
});

/* Ein Konto in "Tuerkis" war im Budget nicht vom Chrome zu unterscheiden: Serie 2 war derselbe Hexwert wie der
 * Modulton. Gemessen wird jeder Modulton der App. Wer eine Ausnahme braucht, steht hier mit Grund - und eine
 * Ausnahme ohne Anlass faellt. Zeichnet eines dieser Module je ein Diagramm, gehoert die Serie verschoben. */
const WITHOUT_OWN_SERIES = [
  '--_family-kitchen 3', // Kueche: keine Seite zeigt ein Diagramm
  '--_family-work 7', // Aufgaben, Belohnungen, Abfall: kein Diagramm; die Haushaltshilfe zeichnet nur Serie 1
];
test('keine Datenreihe deckt sich mit dem Modulton einer Seite', () => {
  const families = [...rootTokens().keys()].filter((name) => name.startsWith('--_family-'));
  assert.ok(families.length >= 8 && families.includes('--_family-money'), `Reichweite: ${families}`);
  const same = new Set();
  for (const color of Object.values(THEMES)) {
    for (const name of families) for (const i of SERIES) if (distance(color(`--chart-series-${i}`), color(name)) < 2.3) same.add(`${name} ${i}`);
  }
  assert.deepEqual([...same].sort(), WITHOUT_OWN_SERIES, 'unter dE 2,3 (gerade noch wahrnehmbar) sieht das Auge denselben Ton: die Serie verschieben, nicht die Schwelle');
});
