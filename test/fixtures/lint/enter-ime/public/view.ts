// ENTER-IME fixture: the marked lines take Enter while an input method may compose.
declare const isImeComposing: (e: KeyboardEvent) => boolean;
declare const save: () => void;
export function plain(e: KeyboardEvent) {
  if (e.key === 'Enter') save(); // enter-1
}
export const early = (e: KeyboardEvent) => {
  if (e.key !== 'Enter') return; // enter-2
  save();
};
export function flipped({ key }: KeyboardEvent) {
  if ('Enter' === key) save(); // enter-3
}
// The check of another function does not count.
export function outer(e: KeyboardEvent) {
  if (isImeComposing(e)) return;
  document.addEventListener('keydown', (inner) => { if (inner.key === 'Enter') save(); }); // enter-4
}
// Space in another condition does not make this the keyboard of a button.
export function apart(e: KeyboardEvent) {
  if (e.key === ' ') return;
  if (e.key === 'Enter' && e.shiftKey) save(); // enter-5
}

// Silent: asked in the condition, asked before, the inline form, a button, another key, a string.
export function fine(e: KeyboardEvent) {
  if (e.key === 'Enter' && !isImeComposing(e)) save();
}
export function before(e: KeyboardEvent) {
  if (isImeComposing(e)) return;
  if (e.key === 'Enter') save();
}
export function inline(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') save();
}
export function button(e: KeyboardEvent) {
  if (e.key === 'Enter' || e.key === ' ') save();
  if (e.key === 'Escape') save();
  return "e.key === 'Enter'";
}
