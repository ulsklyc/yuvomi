// Silent: a file whose draw() is its own, not lit-draw's.
/** @param {HTMLElement} el @param {string} value */
function draw(el, value) { el.replaceChildren(value); }
/** @param {HTMLElement} host */
export function own(host) {
  draw(host, 'x');
  window.lucide?.createIcons({ el: host });
}
