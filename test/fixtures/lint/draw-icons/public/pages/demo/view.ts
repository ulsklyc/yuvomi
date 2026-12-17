// DRAW-ICONS fixture: the marked lines repeat the icon pass draw()/elementsOf() already made.
import { html } from 'lit-html';
// @ts-expect-error - the app resolves '/utils/' against public/; tsc under test/ does not
import { draw, elementsOf as cut } from '/utils/lit-draw.ts';

declare const host: HTMLElement;
declare const state: { root: HTMLElement | null };

export function plain() {
  draw(host, html`<i data-lucide="check"></i>`);
  if (window.lucide) window.lucide.createIcons({ el: host }); // icons-1
}
export function optional() {
  draw(host, html`<i data-lucide="check"></i>`, 'replace');
  window.lucide?.createIcons({ el: host }); // icons-2
}
export function member() {
  draw(state.root!, html`<i data-lucide="check"></i>`);
  if (window.lucide) { window.lucide.createIcons({ el: state.root as HTMLElement }); } // icons-3
}
export function sliced() {
  const row = cut(html`<li><i data-lucide="x"></i></li>`)[0];
  lucide.createIcons({ el: row }); // icons-4
}
export function pattern() {
  const [first] = cut(html`<li><i data-lucide="x"></i></li>`, document);
  if (globalThis.window?.lucide) globalThis.window.lucide.createIcons({ el: first }); // icons-5
}

// Silent: another position, the sight-order option, a statement in between, another
// container, an else branch, a draw that is not lit-draw's.
export function beside() {
  draw(host, html`<i data-lucide="check"></i>`, 'beforeend');
  window.lucide?.createIcons({ el: host });
}
export function sightOrder() {
  draw(host, html`<i data-lucide="check"></i>`, 'replace', { icons: false });
  window.lucide?.createIcons({ el: host });
}
export function between() {
  draw(host, html`<i data-lucide="check"></i>`);
  host.append(document.createElement('i'));
  window.lucide?.createIcons({ el: host });
}
export function other(parent: HTMLElement) {
  draw(host, html`<i data-lucide="check"></i>`);
  window.lucide?.createIcons({ el: parent });
}
export function withElse() {
  draw(host, html`<i data-lucide="check"></i>`);
  if (window.lucide) window.lucide.createIcons({ el: host }); else host.hidden = true;
}
export function shadowed(draw: (el: HTMLElement, v: unknown) => void) {
  draw(host, 'x');
  window.lucide?.createIcons({ el: host });
}
