/**
 * Modul: Test-Infrastruktur - feste Faelle und Lesehilfen von test-dashboard-a11y.js.
 * Zweck: Markup der Uebersicht lesen wie ein Screenreader (ohne aria-hidden,
 *        ohne Tags), die erste h3 und das Familie-Widget finden, dazu die
 *        festen Daten der Suite (ueberfaellige Aufgaben fuer drei Personen) und
 *        ein Fenster ohne Shell fuer Renderer, die `window.yuvomi` fragen.
 *        Liest das Markup, das die Renderer liefern - keinen Quelltext.
 * WARUM eine eigene Datei: die Suite steht an der Zeilengrenze.
 * Ausfuehren: keine eigene Suite - Helfer von test-dashboard-a11y.js.
 */
import assert from 'node:assert/strict';

/** @typedef {import('../public/pages/dashboard/state.ts').OverviewTask} OverviewTask */
/** @typedef {import('../public/pages/dashboard/state.ts').OverviewMember} OverviewMember */

/**
 * Der Text, den ein Screenreader aus einem Markup-Stueck liest: ohne aria-hidden und ohne Tags.
 * @param {string} html
 */
export function accessibleText(html) {
  // Tag fuer Tag statt per Ersetzung: ein Teilbaum unter aria-hidden="true" bleibt stumm,
  // auch verschachtelt, und aus den Resten kann kein neues Tag zusammenwachsen.
  const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'wbr']);
  /** @type {boolean[]} */
  const hidden = [];
  /** @type {string[]} */
  const parts = [];
  for (const [token, closing, name] of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b[^>]*>|[^<]+|</g)) {
    const muted = hidden.length > 0 && hidden[hidden.length - 1];
    if (name === undefined) {
      if (!muted) parts.push(token);
    } else if (closing) {
      hidden.pop();
    } else if (!VOID.has(name.toLowerCase()) && !token.endsWith('/>')) {
      hidden.push(muted || /\baria-hidden="true"/.test(token));
    }
    if (name !== undefined) parts.push(' ');
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

/** Der Inhalt der ersten h3. @param {string} html */
export function h3Of(html) {
  const m = html.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/);
  assert.ok(m, `Reichweite: keine h3 im Kopf gefunden: ${html.slice(0, 200)}`);
  return m[1];
}

/** Das Markup ab dem Familie-Widget. @param {string} html */
export function familyWidgetOf(html) {
  const at = html.indexOf('widget--family');
  assert.ok(at >= 0, `Reichweite: das Familie-Widget wurde gerendert: ${html.slice(0, 160)}`);
  return html.slice(at);
}

/** Ein Tag weit vor jedem Heute. */
export function overdueDay() {
  return '2000-01-01';
}

/** Fuenf ueberfaellige Aufgaben fuer drei Personen. */
export function fiveOverdue() {
  const who = /** @type {OverviewMember[]} */ (/** @type {Partial<OverviewMember>[]} */ ([
    { id: 3, display_name: 'Linda Johnson', avatar_color: '#6a5acd' },
    { id: 4, display_name: 'Emma Johnson', avatar_color: '#c2185b' },
    { id: 5, display_name: 'Alex Johnson', avatar_color: '#1565c0' },
  ]));
  return /** @type {OverviewTask[]} */ (/** @type {Partial<OverviewTask>[]} */ (Array.from({ length: 5 }, (_, i) => ({
    id: i + 1, title: `Rueckstand ${i + 1}`, due_date: overdueDay(), status: 'open', assigned_users: [who[i % 3]],
  }))));
}

/** Ein Fenster ohne Shell, falls noch keins steht: die Modulfreigabe fragt `window.yuvomi`, ohne Shell ist jedes Modul frei. */
export function ensureWindow() {
  if (!('window' in globalThis)) Object.defineProperty(globalThis, 'window', { value: { yuvomi: null }, configurable: true, writable: true });
}
