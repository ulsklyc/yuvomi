import { focusMainAfterNavigation } from '/utils/router-navigate.ts';
import { hasOpenOverlay } from '/utils/overlay-history.ts';

export function setOverlayInteractive(el: HTMLElement | null | undefined, interactive: boolean) {
  if (!el) return;
  el.inert = !interactive;
  el.setAttribute('aria-hidden', String(!interactive));
}

export function returnFocus(target: { focus?: () => void } | null | undefined) {
  if (target && typeof target.focus === 'function') {
    setTimeout(() => target.focus!(), 0);
  }
}

// Die Regel selbst steht in utils/router-navigate.ts und laeuft dort als
// Programm im Test (#1821); hier kommen nur die Browser-Teile dazu.
export function focusMainContentAfterNavigation(path: string) {
  focusMainAfterNavigation(path, {
    document,
    requestAnimationFrame: (cb) => requestAnimationFrame(cb),
    hasOpenOverlay,
  });
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function visibleFocusable(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((el) => !el.hidden && !el.closest('[hidden]') && !el.inert);
}

export function createFocusTrap(container: HTMLElement) {
  return (e: KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const focusable = visibleFocusable(container);
    if (!focusable.length) {
      e.preventDefault();
      container.focus?.();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
}
