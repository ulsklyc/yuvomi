/**
 * Module: the "more details" section of a form (phase 4, R3)
 * Purpose: Its markup, and scrolling it into view when it opens.
 * Dependencies: ./top-layer.ts.
 */
import { _reducedMotion } from './top-layer.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';

/**
 * „WEITERE ANGABEN" KLAPPT INS BILD, NICHT UNTER DEN FUSS (Critique R21, a4).
 *
 * Der Aufklapper steht in langen Dialogen am unteren Rand des Scrollbereichs.
 * Am Telefon ging er auf, und alles, was er zeigte, lag unter der festen
 * Fusszeile: gemessen im Buchungsdialog 0 von 5 neuen Zeilen sichtbar, die
 * erste 8px unter der Kante des Fusses. Wer ihn antippt, bekommt jetzt so viel
 * vom Neuen zu sehen, wie hineinpasst - die Beschriftung bleibt dabei im Bild,
 * damit klar ist, was da aufging.
 *
 * Nur auf den Klick hin: ein Aufklapper, der schon offen geladen wird (beim
 * Bearbeiten, sobald dahinter ein Wert steht) oder den ein Feldfehler aufmacht
 * (constraintErrors), feuert dasselbe `toggle` und darf den Dialog nicht
 * verschieben. `toggle` steigt nicht auf - deshalb die Capture-Phase.
 */
export function _wireAdvancedReveal(panel: Element): void {
  let clicked: Element | null = null;
  panel.addEventListener('click', (event) => {
    const summary = event.target instanceof Element ? event.target.closest('details.form-advanced > summary') : null;
    clicked = summary ? summary.parentElement : null;
  }, true);
  panel.addEventListener('toggle', (event) => {
    const details = event.target as HTMLDetailsElement;
    if (details !== clicked) return;
    clicked = null;
    if (!details.open) return;
    requestAnimationFrame(() => _revealOpenedSection(panel, details));
  }, true);
}

function _revealOpenedSection(panel: Element, details: HTMLDetailsElement): void {
  const body = details.querySelector('.form-advanced__body') ?? details;
  const scroller = details.closest('.modal-panel__body') ?? panel;
  if (typeof scroller.scrollBy !== 'function') return;
  const view = scroller.getBoundingClientRect();
  // Die Fusszeile steht fest ueber dem Scrollbereich oder klebt in ihm: was
  // hinter ihr liegt, ist nicht zu sehen.
  const footer = panel.querySelector('.modal-panel__footer');
  const footerTop = footer ? footer.getBoundingClientRect().top : view.bottom;
  const visibleBottom = Math.min(view.bottom, footerTop > view.top ? footerTop : view.bottom);
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--space-4')) || 16;
  const need = body.getBoundingClientRect().bottom + gap - visibleBottom;
  const summary = details.querySelector('summary') ?? details;
  const room = summary.getBoundingClientRect().top - view.top;
  const delta = Math.min(need, room);
  if (delta <= 1) return;
  scroller.scrollBy({ top: delta, behavior: _reducedMotion() ? 'auto' : 'smooth' });
}

/**
 * Kapselt Sekundärfelder eines Formulars in einem einklappbaren <details>.
 * Häufigste Felder bleiben oben sichtbar, seltene wandern hinter einen
 * „Weitere Einstellungen"-Aufklapper. Gibt einen HTML-String zurück, der in
 * den `content` von openModal() eingesetzt wird (Injektion via
 * insertAdjacentHTML in openModal - kein innerHTML).
 *
 * Die enthaltenen Felder bleiben unabhängig vom Auf-/Zuklappen im DOM, sodass
 * bestehende querySelector-Verdrahtung, Dirty-Check und Validierung
 * unverändert funktionieren.
 *
 * @param innerHtml        - Markup der Sekundärfelder (bereits esc-sicher)
 * @param opts.label     - Aufklapper-Beschriftung (Default: t('modal.moreDetails') -
 *   EIN Wort fuer diesen Baustein in jedem Modul, Critique R21 D15)
 * @param opts.open - Initial geöffnet (z. B. wenn Sekundärfelder bereits befüllt sind)
 * @param opts.hint      - Zweite Zeile unter der Beschriftung: was hinter dem
 *   Aufklapper liegt (Klartext, wird escaped). Ohne sie findet ein Feld dort nur, wer
 *   schon weiss, dass es existiert.
 * @returns HTML-String
 */
export function advancedSection(innerHtml: string, { label, open = false, hint = '' }: { label?: string; open?: boolean; hint?: string } = {}): string {
  const text = esc(label ?? t('modal.moreDetails'));
  const labelHtml = hint
    ? `<span class="form-advanced__label"><span>${text}</span><span class="form-advanced__hint">${esc(hint)}</span></span>`
    : `<span>${text}</span>`;
  return `
    <details class="form-advanced"${open ? ' open' : ''}>
      <summary class="form-advanced__summary">
        ${labelHtml}
        <i data-lucide="chevron-down" class="form-advanced__chevron" aria-hidden="true"></i>
      </summary>
      <div class="form-advanced__body">
        ${innerHtml}
      </div>
    </details>`;
}
