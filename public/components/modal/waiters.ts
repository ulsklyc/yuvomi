/**
 * Module: waiting for a dialog to be gone (phase 4, R3)
 * Purpose: Closing resolves with the start of the exit; who needs the end of it waits here.
 * Dependencies: ./state.ts.
 */
import { modal } from './state.ts';

/**
 * Wartende auf das Ende EINES Overlays, je Knoten. Aufgeloest wird in
 * `_doClose()` nach dem Focus-Restore - wer danach fokussiert, gewinnt.
 */
const _closeWaiters = new Map<Element, Array<() => void>>();

/**
 * Loest auf, sobald das gerade offene Modal wirklich weg ist und seinen Fokus
 * zurueckgegeben hat; ohne offenes Modal sofort.
 *
 * `confirmModal()` loest schon beim Klick auf, mobil laeuft das Schliessen aber
 * noch bis zu 400 ms weiter (Animation) und setzt am Ende den Fokus auf den
 * Ausloeser. Wer nach der Rueckfrage selbst fokussiert - etwa ein Feld, das
 * eine schnelle Serverantwort einblendet -, verliert ihn sonst an dieses Ende.
 * Gilt fuer das Overlay, das beim Aufruf offen ist, nicht fuer ein spaeteres.
 */
export function whenModalClosed(): Promise<void> {
  const overlay = modal.overlay;
  if (!overlay || !overlay.isConnected) return Promise.resolve();
  return new Promise((resolve) => {
    const list = _closeWaiters.get(overlay) ?? [];
    list.push(resolve);
    _closeWaiters.set(overlay, list);
  });
}

export function _releaseCloseWaiters(overlay: Element): void {
  const list = _closeWaiters.get(overlay);
  if (!list) return;
  _closeWaiters.delete(overlay);
  for (const resolve of list) resolve();
}

/**
 * Wartet, bis ein Overlay wirklich aus dem DOM ist. `closeModal` kehrt auf
 * Mobile schon zurück, wenn die 200-ms-Exit-Animation *startet* - der Dialog
 * hängt dann noch bis zu 400 ms im Baum. Wer in diesem Fenster das Modal
 * darunter zurückholt, hat kurzzeitig zwei Dialoge mit derselben Titel-id und
 * einen Escape-Handler, der bereits gegen das wiederhergestellte Formular läuft.
 */
export function _awaitOverlayRemoval(node: Element | null, timeout = 600): Promise<void> {
  if (!node?.isConnected) return Promise.resolve();
  return new Promise((resolve) => {
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(fallback);
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(() => { if (!node.isConnected) done(); });
    observer.observe(document.body, { childList: true });
    // Reißleine: ohne sie hinge das Modal darunter für immer im Suspend, falls
    // das Entfernen ausbleibt (abgebrochene Animation, entkoppelter Knoten).
    fallback = setTimeout(done, timeout);
  });
}
