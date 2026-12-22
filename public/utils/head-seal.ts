/**
 * The sender seal of a page header: exactly one, right before the page title.
 */

export type SealIcon = () => SVGElement | null;

// DAS ABSENDER-SIEGEL: genau eines, unmittelbar vor dem Seitentitel.
//
// Es hängt am TITEL, nicht am Kopf: wo kein Seitentitel steht, hat der Kopf
// keinen Absender zu führen. Das ist dieselbe Abgrenzung, die die
// Leisten-Regel zieht - trägt eine Leiste den Modulnamen (Küche), ist SIE die
// Kopf-Navigation, und der Kopf darunter benennt nur noch die offene Liste.
//
// Vor dem Titel und nicht dahinter, weil ein Absender vor dem steht, was er
// ausweist; in RTL dreht `flex-direction` die Zeile ohnehin mit.
export function createHeadSeal(toolbar: HTMLElement, sealIcon?: SealIcon): { sync: () => void; remove: () => void } {
  let headSeal: HTMLElement | null = null;
  const sync = (): void => {
    const heading = toolbar.classList.contains('page-toolbar--in-group')
      ? null
      : toolbar.querySelector(':scope > .page-toolbar__title');
    if (!sealIcon || !heading) {
      headSeal?.remove();
      return;
    }
    if (!headSeal) {
      const icon = sealIcon();
      if (!icon) return;
      headSeal = document.createElement('span');
      headSeal.className = 'module-seal module-seal--head';
      // Dekor im strengen Sinn: den Modulnamen führt der Titel daneben, und
      // die Navigation führt ihn ein zweites Mal. Ein Alternativtext hier wäre
      // die dritte Ansage desselben Wortes.
      headSeal.setAttribute('aria-hidden', 'true');
      headSeal.appendChild(icon);
    }
    // NUR SCHREIBEN, WENN SICH ETWAS ÄNDERT - derselbe Grund wie beim
    // angedockten Titel: der MutationObserver in collapsing-header.ts
    // beobachtet diesen Teilbaum und ruft `update` erneut auf.
    if (headSeal.parentElement !== toolbar || headSeal.nextElementSibling !== heading) {
      toolbar.insertBefore(headSeal, heading);
    }
  };
  return {
    sync,
    remove: () => {
      headSeal?.remove();
      headSeal = null;
    },
  };
}
