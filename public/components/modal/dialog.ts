/**
 * Module: opening, asking and closing a dialog (phase 4, R3)
 * Purpose: The parts of the shared dialog that call each other. Closing asks about unsaved changes, the
 *          question is a dialog and opens, opening closes the one before; Escape, the back gesture, the
 *          swipe and a parked dialog that comes back close as well. They stay in one file, so there is
 *          neither an import cycle nor a pointer set at run time. What does not call back lives beside it.
 * Dependencies: the other parts of components/modal/ (none of them imports this file but questions.ts).
 */
import { focusRestoreTarget, focusWithFallback, forgetRestore, holdRestore, rememberFocus, type FocusMemo } from '/components/dialog-focus.ts';
import { _wireAdvancedReveal } from './advanced-section.ts';
import { wireConfirmation } from './confirm-answer.ts';
import { armPointerDeadTime, isPointerActivation } from './dead-time.ts';
import { _snapshotNow, isFormDirty } from './dirty.ts';
import { _dockOverlay, _takeDockIntent } from './dock.ts';
import { _focusInitialUnlessClaimed, resolveInitialFocus, trapFocus } from './focus-trap.ts';
import { mountFooter, type HeaderActionButton } from './footer.ts';
import { _abortDialog, _follow, DIALOG_CLOSED, isOwnModalOpen, NEWER_DIALOG, pageSignals, takeSlot, type OwnDialog } from './lifecycle.ts';
import { _afterNextPaint, _canStage } from './stage.ts';
import { modal, type ModalOverlay, type ModalPanel } from './state.ts';
import { _closeOnResume, _discardSuspendedModal, _isParked, _parked, _suspendActiveModal, type SuspendedModal } from './suspend.ts';
import { _enterTopLayer, _fade, _leaveTopLayer, _reducedMotion, _removeOverlay, _syncTopLayerGuests, OVERLAY_THEME_COLOR } from './top-layer.ts';
import type { ConfirmOptions, DialogHandle, ModalOptions } from './types.ts';
import { _awaitOverlayRemoval, _releaseCloseWaiters } from './waiters.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dropOverlay, isOverlayOpen, pushOverlay } from '/utils/overlay-history.ts';
import { wireSheetDrag } from '/utils/sheet-drag.ts';
import { isImeComposing } from '/utils/tactile.ts';

interface CloseOptions { force?: boolean; context?: OwnDialog | null }

/**
 * Öffnet ein Modal mit dem Shared-System.
 *
 * @param opts.title    - Titel im Modal-Header
 * @param opts.content  - HTML-String für den Modal-Body
 * @param opts.mount  - zeichnet den Rumpf selbst (Renderer wie lit-html), siehe ModalOptions.mount
 * @param opts.onSave   - Callback, wird nach Einfügen in DOM aufgerufen
 * @param opts.onClose  - Callback, wird aufgerufen wenn das Modal geschlossen wird
 * @param opts.onDelete - Falls vorhanden, wird ein Löschen-Button eingebaut
 * @param opts.size - 'sm' (400px) | 'md' (520px) | 'lg' (680px) | 'xl' (min(960px, 95vw)); Breiten siehe layout.css .modal-panel--*
 * @param opts.initialFocus - siehe applyInitialFocus
 *   (ein Selektor ab `#`, `.` oder `[` nennt das Pflichtfeld, resolveInitialFocus);
 *   `'edit'` fuer das Bearbeiten eines bestehenden Eintrags (resolveInitialFocus)
 * @param opts.headerAction - Textbutton rechts im Kopf, links vom Schließen-X
 * @param opts.dirtyGuard - `false` für Ansichtsblätter, deren
 *   Felder sofort wirken und nichts zu speichern haben (siehe modal.dirtyGuard).
 *   Für alles mit einem Speichern-Knopf bleibt es an.
 * @param opts.pointerDeadTime - `true` NUR für Rückfragen, also
 *   Dialoge, deren Knöpfe eine Frage beantworten. Sie nehmen dann 350 ms lang
 *   keinen Zeigerklick an, damit ein Tipp, der noch zum Öffnen gehörte, nicht
 *   ungelesen antwortet (siehe POINTER_DEAD_TIME_MS). Ein Formular, das jemand
 *   selbst aufgemacht hat, bekommt das NICHT: dort ist der erste Klick Absicht.
 */
export function openModal({
  title, content = '', mount, onSave, onDelete, onClose, size = 'md',
  initialFocus = 'first-field', headerAction = null, dirtyGuard = true,
  pointerDeadTime = false, staged = false,
}: ModalOptions = {}): DialogHandle {
  // Die Anmeldung gilt diesem Aufruf - auch wenn er gleich ein voriges Modal
  // ablöst, und auch wenn die Spalte nicht (mehr) steht.
  const dock = _takeDockIntent();

  // VOR JEDER DOM-AENDERUNG LESEN. `innerWidth` nach dem Scroll-Lock und dem
  // Einfuegen erzwang eine Stilberechnung des ganzen Dokuments (gemessen 4x
  // CPU: 13-16 ms mitten im Tipp) - die Breite ist vorher dieselbe.
  const narrow = window.innerWidth < 768;
  // Zwei Schritte nur, wenn kein Modal abgeloest wird (siehe _canStage).
  const stage = Boolean(staged) && !modal.overlay && _canStage();

  // Vorheriges Modal schließen (kein Stacking). Sein Signal faellt mit dem
  // Grund, warum: ein neuerer Dialog, nicht der Nutzer.
  if (modal.overlay) {
    _abortDialog(modal.overlay, NEWER_DIALOG);
    modal.overlay.removeAttribute('id');
    // force:true ensures we don't trigger another dirty check while opening a new modal
    closeModal({ force: true });
  }

  // Focus-Restore vorbereiten
  modal.previouslyFocused = rememberFocus(document.activeElement);
  // Der Merker des vorigen Schliessens ist mit diesem Dialog erledigt.
  forgetRestore();

  // Scroll-Lock
  document.body.style.overflow = 'hidden';

  const sizeClass = size !== 'md' ? ` modal-panel--${size}` : '';

  // Kopf-Aktion („Bearbeiten"): Textbutton, kein Icon-Rätsel. Er steht links vom
  // Schließen-X, weil er die häufigere Absicht trägt und das X seinen gewohnten
  // Platz in der Ecke behält.
  const headerActionHtml = headerAction
    ? `<button type="button" class="modal-panel__action" id="${esc(headerAction.id ?? 'modal-header-action')}">${esc(headerAction.label)}</button>`
    : '';

  // Das Signal DIESES Dialogs (E4): faellt beim Schliessen, beim Verdraengen
  // und mit der Seite; `content` und `onSave` bekommen es als `{ signal }`.
  const dialogController = new AbortController();
  // EIN DIALOG UEBERLEBT SEINE SEITE NICHT (#871): geht die Seite oder beginnt
  // eine Navigation, waehrend er noch offen ist, schliesst er - sonst stuende
  // er da mit einem gefallenen Signal, und nichts in ihm zeichnete mehr.
  // Vor den _follow-Aufrufen angemeldet: die brechen dialogController ab, und
  // dessen Abbruch nimmt diesen Zuhoerer sonst mit, bevor er laeuft.
  // Der Zuhoerer haengt am Signal DIESES Dialogs: schliesst er, wird er
  // verdraengt oder geparkt-und-verworfen, ist der Zuhoerer schon weg. Laeuft er,
  // ist der Dialog also noch da - samt allem, was ueber ihm geparkt ist.
  const closeWithPage = () => {
    if (modal.phase !== 'closing') _closeFromBackNavigation({ force: true });
  };
  for (const signal of pageSignals()) signal?.addEventListener('abort', closeWithPage, { once: true, signal: dialogController.signal });
  for (const signal of pageSignals()) _follow(dialogController, signal);
  const lifecycle = { signal: dialogController.signal };
  const markup = () => (typeof content === 'function' ? content(lifecycle) : content);
  // EIN WERFENDER RUMPF HINTERLAESST NICHTS (pr-reviewer, Phase 3 P3): die
  // Scroll-Sperre steht schon, ein Dialog noch nicht - sie geht mit dem Fehler.
  let bodyMarkup: string;
  try {
    bodyMarkup = stage ? '' : markup();
  } catch (error) {
    dialogController.abort(DIALOG_CLOSED);
    document.body.style.overflow = '';
    modal.previouslyFocused = null;
    throw error;
  }
  const html = `
    <dialog class="modal-overlay" id="shared-modal-overlay" aria-labelledby="shared-modal-title">
      <div class="modal-overlay__scrim" aria-hidden="true"></div>
      <div class="modal-panel${sizeClass}${stage ? ' modal-panel--pending' : ''}">
        <div class="modal-panel__header">
          <h2 class="modal-panel__title" id="shared-modal-title">${esc(title)}</h2>
          <div class="modal-panel__header-actions">
            ${headerActionHtml}
            <button class="modal-panel__close" data-action="close-modal" aria-label="${t('modal.closeLabel')}">
              <i data-lucide="x" class="icon-md" aria-hidden="true"></i>
            </button>
          </div>
        </div>
        <div class="modal-panel__body">
          ${bodyMarkup}
        </div>
      </div>
    </dialog>`;

  // Der Slot wechselt den Besitzer: jeder vorher genommene Kontext und
  // Oeffnungswunsch ist damit alt (bis Phase 3 eine Generationszahl). Auch
  // ein Dialog, der inzwischen wieder zu ist, hinterlaesst so seine Spur.
  takeSlot();
  document.body.insertAdjacentHTML('beforeend', html);
  modal.overlay = document.getElementById('shared-modal-overlay') as ModalOverlay;
  // The handle belongs to this dialog: `onSave` may open the next one
  // synchronously, and `modal.overlay` then names that one by the return.
  const ownOverlay = modal.overlay;
  modal.overlay._dialogController = dialogController;
  modal.overlay._onCloseCallback = onClose;
  modal.overlay.addEventListener('cancel', _onCancel);
  modal.overlay.addEventListener('close', _onNativeClose);

  // EIN RENDERER ZEICHNET DEN RUMPF (ModalOptions.mount): jetzt, vor Fusszeile,
  // Symbolen, Erstfokus, Dirty-Basis und onSave - sie sehen ihn wie `content`.
  // Wirft er, geht der halb geoeffnete Dialog wieder (Overlay, Scroll-Sperre,
  // Fokus, Signal), und der Fehler gehoert dem Aufrufer.
  if (!stage && typeof mount === 'function') {
    try {
      mount(modal.overlay.querySelector('.modal-panel__body') as HTMLElement, lifecycle);
    } catch (error) {
      _doClose(modal.overlay);
      throw error;
    }
  }

  // VOR JEDEM ANDEREN LISTENER AUF DIESEM KNOTEN: die Totzeit schluckt einen
  // Zeigerklick, der noch zum Öffnen gehört, und ihre Reihenfolge entscheidet
  // mit - siehe armPointerDeadTime.
  //
  // NUR FÜR RÜCKFRAGEN. Sie schluckt jeden Zeigerklick auf dem Overlay, also
  // auch den auf ein Feld oder einen Umschalter. In einer Rückfrage ist der
  // verfrühte Klick eine ANTWORT auf eine ungelesene Frage; in einem Formular,
  // das jemand selbst aufgemacht hat, ist er Absicht, und ihn zu schlucken ist
  // der Fehler. Gemessen: der Moduswechsel im Notizblatt fiel weg, und die
  // Sonde wartete 42 s auf eine Vorschlagsliste, die nie kam.
  if (pointerDeadTime) armPointerDeadTime(modal.overlay);

  // Lucide-Icons rendern
  if (window.lucide) window.lucide.createIcons({ el: modal.overlay });

  // Focus-Trap
  const panel = modal.overlay.querySelector('.modal-panel') as ModalPanel;

  if (!stage) mountFooter(panel);

  // IN DIE TOP-LAYER, BEVOR DER ERSTFOKUS GEPLANT WIRD (D7). `showModal()`
  // fokussiert synchron das erste Bedienelement (das Schliessen-X); trapFocus
  // merkt diesen Stand als "beim Planen" und setzt 50 ms spaeter den
  // eigentlichen Einstieg (erstes Feld). Ab hier ist der Hintergrund inert:
  // Tab verlaesst den Dialog nicht mehr, Screenreader lesen die Seite
  // dahinter nicht mit.
  // In der Spalte, wenn „Bearbeiten" dort aufgerufen hat (siehe dockNextModal).
  // Vor dem Eintritt in die Top-Layer: die Einfahrt ist dann schon die der Spalte.
  _dockOverlay(modal.overlay, dock);
  _enterTopLayer(modal.overlay);
  if (_reducedMotion()) _fade(modal.overlay, 0, 1);

  // Kopf-Aktion verdrahten: der Listener ruft immer den aktuell hinterlegten
  // Callback, damit updateHeaderAction() ihn später tauschen kann, ohne den
  // Listener neu zu binden.
  const actionBtn = panel.querySelector<HeaderActionButton>('.modal-panel__action');
  if (actionBtn) {
    actionBtn._onAction = headerAction?.onClick;
    actionBtn.addEventListener('click', () => actionBtn._onAction?.());
  }

  if (!stage) trapFocus(panel, initialFocus);

  // Snapshot für Dirty-Check: sofort den Ist-Zustand aufnehmen (meist die
  // leeren Vorgabewerte), sonst wertet der Dirty-Guard ein schnelles
  // Tippen+Escape/Overlay-Klick innerhalb des folgenden Delays fälschlich als
  // unverändert - `isFormDirty` hält `null` für "nichts zu vergleichen", nicht
  // für "noch nichts eingegeben". Der verzögerte zweite Snapshot bleibt für
  // Felder, die erst nach dem Öffnen per JS befüllt werden (Selects, Datepicker).
  //
  // NACH dem `closeModal({force:true})` oben: dessen Aufräumen stellt den
  // Wächter auf den Standardwert zurück, ein früheres Setzen wäre wieder
  // eingesammelt worden.
  modal.dirtyGuard = dirtyGuard;
  if (modal.formTimeout) clearTimeout(modal.formTimeout);
  _snapshotNow();
  modal.formTimeout = setTimeout(_snapshotNow, 150);

  // Swipe-to-Close auf Mobile
  if (narrow) {
    _wireSheetSwipe(panel);
  }

  // Ab jetzt faengt die Zurueck-Geste diesen Dialog ab, statt die Seite
  // darunter zu wechseln (#871).
  _syncOverlayRegistration();

  // Overlay-Click schließt Modal - wenn auch der Druck dort begann (#3636). Drinnen gedrueckt und
  // draussen losgelassen (Text markieren) meldet der Browser denselben Klick auf das Overlay.
  let pressedBackdrop = false;
  modal.overlay.addEventListener('mousedown', (e) => { pressedBackdrop = e.target === modal.overlay; });
  // Umgekehrt ebenso: draussen gedrueckt und drinnen losgelassen ist ein Klick auf das Overlay.
  modal.overlay.addEventListener('mouseup', (e) => { if (e.target !== modal.overlay) pressedBackdrop = false; });
  modal.overlay.addEventListener('click', (e) => {
    const meant = pressedBackdrop || !isPointerActivation(e);
    pressedBackdrop = false;
    if (meant && e.target === modal.overlay) closeModal();
  });

  // iOS PWA: touchend als Fallback. Der Klick desselben Tipps kommt erst danach,
  // wenn der Dialog schon offen fuer Zeiger ist - er traefe die Seite dahinter
  // (im Kalender: einen anderen Tag, #3574). preventDefault nimmt ihn weg.
  modal.overlay.addEventListener('touchend', (e) => {
    if (e.target !== modal.overlay) return;
    if (e.cancelable) e.preventDefault();
    closeModal();
  }, { passive: false });

  // Close-Buttons: Header-X und jedes Footer-„Abbrechen" mit data-action="close-modal"
  // (kanonische Abbrechen-API der Modal-Fußzeilen, laeuft durch den Dirty-Guard).
  //
  // DELEGIERT, NICHT JE KNOTEN GEBUNDEN: Ein querySelectorAll erreicht nur, was
  // beim Öffnen schon im DOM steht. Der Bearbeiten-Pfad der Detailansicht baut
  // sein Formular aber erst beim Klick auf „Bearbeiten" (detail-view/form-switch.ts,
  // switchToForm → edit.mount), und dessen „Abbrechen" bekam deshalb nie einen
  // Listener - der Klick tat sichtbar nichts (#738). Betroffen war jedes Modul
  // mit Leseansicht: Aufgaben, Einkauf, Vorrat, Haushalt, Rezepte.
  modal.overlay.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('[data-action="close-modal"]')) closeModal();
  });

  // Escape (nur einmal binden)
  bindEscape();

  // „Weitere Angaben" klappt ins Bild, nicht unter den Fuss (Critique R21).
  _wireAdvancedReveal(panel);

  // Callback für Aufrufer
  if (!stage && typeof onSave === 'function') onSave(panel, lifecycle);

  // Gestuft: Formular, Fusszeile, Fokus, Dirty-Basis und `onSave` nach dem
  // ersten Bild, in derselben Reihenfolge wie oben - dann faehrt die Tafel ein.
  // Ist der Dialog bis dahin zu oder abgeloest, bleibt es bei der Buehne.
  if (stage) {
    const overlay = modal.overlay;
    _afterNextPaint(() => {
      if (overlay !== modal.overlay || !overlay.isConnected || modal.phase !== 'open') return;
      const body = panel.querySelector('.modal-panel__body') as HTMLElement;
      body.insertAdjacentHTML('beforeend', markup());
      if (typeof mount === 'function') mount(body, lifecycle);
      if (window.lucide) window.lucide.createIcons({ el: body });
      mountFooter(panel);
      trapFocus(panel, 'none');
      if (modal.formTimeout) clearTimeout(modal.formTimeout);
      _snapshotNow();
      modal.formTimeout = setTimeout(_snapshotNow, 150);
      // Sichtbar VOR `onSave`: wer dort selbst fokussiert, braucht eine Tafel,
      // die Fokus annimmt. Gemalt wird ohnehin erst nach dieser Aufgabe.
      panel.classList.remove('modal-panel--pending');
      // Der Erstfokus kommt hier sofort, nicht 50 ms spaeter: seit dem Tipp
      // konnte ihn niemand waehlen (die Tafel war unsichtbar), und ein spaeter
      // Fokus erzwang Stil und Layout mitten in der Einfahrt. Was `onSave`
      // selbst fokussiert, gilt als Wahl und bleibt (_focusInitialUnlessClaimed).
      const planned = document.activeElement;
      const target = resolveInitialFocus(panel, initialFocus);
      if (typeof onSave === 'function') onSave(panel, lifecycle);
      if (target) _focusInitialUnlessClaimed(panel, target, planned);
    });
  }

  // Loading-State
  panel.addEventListener('submit', (e) => {
    const btn = (e.target as Element).querySelector<HTMLButtonElement>('[type="submit"], .btn--primary');
    if (!btn || btn.disabled) return;
    btn.classList.add('btn--loading');
    requestAnimationFrame(() => {
      if (!btn.disabled) { btn.classList.remove('btn--loading'); return; }
      const mo = new MutationObserver(() => {
        if (!btn.disabled) { btn.classList.remove('btn--loading'); mo.disconnect(); }
      });
      mo.observe(btn, { attributes: true, attributeFilter: ['disabled'] });
    });
  }, { capture: true });

  // Standalone: Statusbar abdunkeln
  if (window.yuvomi?.setThemeColor) {
    window.yuvomi.setThemeColor(OVERLAY_THEME_COLOR, OVERLAY_THEME_COLOR);
  }

  modal.phase = 'open';
  return _handleOf(ownOverlay, dialogController.signal);
}

/**
 * The handle of one dialog (DialogHandle). It holds the node, not a copy of the
 * state: a question that parks the dialog and gives it back keeps it the same.
 */
function _handleOf(overlay: Element, signal: AbortSignal): DialogHandle {
  const context = { overlay };
  return Object.freeze({
    signal,
    close: ({ force = false } = {}) => closeModal({ force, context }),
    isOpen: () => isOwnModalOpen(context),
  });
}

/**
 * Bestätigungsdialog. `message` ist die Frage (wird zum Titel), `detail` die
 * optionale Folgen-Erklärung darunter. Die Trennung erlaubt es, das Objekt der
 * Aktion in der Frage zu benennen („‚SOGo Familie' trennen?") und die Konsequenz
 * separat zu erklären, ohne beides in einen Titel zu pressen.
 *
 * `cancelLabel` benennt den ZWEITEN Ausgang, wenn er eine eigene Handlung ist
 * und kein Abbruch. Beim Abwählen eines synchronisierten Kalenders etwa lauten
 * die Wege „Behalten" und „Löschen" - beide tun etwas, und „Abbrechen" auf dem
 * einen Knopf verschwiege, dass die Termine dann bleiben (#732). Ohne die
 * Angabe steht dort weiterhin „Abbrechen".
 * Optionales `onConfirm` wird vor dem Schliessen abgewartet. Bei einem Fehler
 * bleibt der Dialog fuer einen erneuten Versuch offen und zeigt die Meldung.
 */
export function confirmModal(message: string, { confirmLabel, cancelLabel, danger = false, detail = null, onConfirm }: ConfirmOptions = {}): Promise<boolean> {
  return new Promise((resolve) => {
    let resolved = false;

    function finish(value: boolean) {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    }

    openModal({
      pointerDeadTime: true,
      title: message,
      size: 'sm',
      content: `
        ${detail ? `<p class="modal-confirm__detail">${esc(detail)}</p>` : ''}
        ${onConfirm ? '<p class="form-error" id="confirm-modal-error" role="alert" hidden></p>' : ''}
        <div class="modal-panel__footer">
          <button type="button" class="btn btn--secondary" id="confirm-modal-cancel">${cancelLabel ?? t('common.cancel')}</button>
          <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" id="confirm-modal-ok">
            ${confirmLabel ?? t('common.confirm')}
          </button>
        </div>`,
      onClose: () => finish(false),
      onSave(panel) {
        wireConfirmation(panel, finish, onConfirm);
      },
    });
  });
}

/**
 * EIN SPAETER ABLAUF SCHLIESST NUR SEINEN EIGENEN DIALOG (#1997). Es gibt einen
 * einzigen Modal-Slot, und `closeModal()` ohne Weiteres schliesst, was gerade
 * darin liegt. Wer erst nach einem `await` schliesst (Speichern kam an,
 * Verknuepfen ist durch), trifft so den Dialog, den der Nutzer INZWISCHEN
 * geoeffnet hat - samt allem, was er dort schon eingetippt hat, denn
 * `force: true` fragt nicht nach. Deshalb haelt der Aufrufer VOR der Anfrage
 * `captureModalContext()` fest und reicht es hier als `context` herein:
 * geschlossen wird nur, wenn noch genau dieser Dialog im Slot liegt.
 *
 * Verglichen wird der Overlay-Knoten, nicht die Generation und nicht die
 * Route. Die Generation zaehlt jedes openModal(), auch die Rueckfrage
 * „Aenderungen verwerfen?", die den Dialog nur parkt und ihn danach als
 * DENSELBEN Knoten zurueckgibt - sein Erfolg muesste ihn weiter schliessen
 * duerfen. Ein neu geoeffneter Dialog ist dagegen immer ein neuer Knoten, auch
 * wenn er dieselbe Maske zeigt. Die Seite spielt fuer das Schliessen keine
 * Rolle: liegt der eigene Dialog noch offen, ist Schliessen richtig, gleich
 * was die Seite darunter inzwischen neu gezeichnet hat.
 *
 * @returns ob der Dialog wirklich zugeht. `false` heisst
 *   ausschliesslich: der Nutzer hat das Verwerfen ungespeicherter Aenderungen
 *   abgelehnt, das Modal bleibt offen. Die Zurueck-Geste braucht diese
 *   Unterscheidung (#871) - ohne sie verloere ein abgelehntes Schliessen den
 *   History-Marker, und die naechste Geste fuehre aus der Seite heraus. Ist
 *   der Dialog aus `context` schon weg, ist das ebenfalls `true`: er ist zu,
 *   und der Dialog, der jetzt offen ist, geht diesen Aufrufer nichts an.
 */
export async function closeModal({ force = false, context = null }: CloseOptions = {}): Promise<boolean> {
  if (context && !isOwnModalOpen(context)) {
    // Geparkt statt ersetzt: der eigene Dialog liegt unter einer Rueckfrage
    // („Aenderungen verwerfen?") und kommt bei „Abbrechen" zurueck. Ihn jetzt
    // zu schliessen, schloesse die Rueckfrage; ihn stehen zu lassen, liesse
    // einen schon gespeicherten Dialog offen (Speichern-Knopf noch gesperrt).
    // Also merken - _resumeSuspendedModal schliesst ihn, sobald er zurueck ist.
    if (_isParked(context.overlay)) _closeOnResume.add(context.overlay);
    return true;
  }
  // Bereits im Schließ-Lauf? Erneute Aufrufe (z.B. schnelles Doppel-Schließen,
  // Hardware-Back) ignorieren - der Dialog geht ohnehin zu, also `true`.
  if (!modal.overlay || modal.phase === 'closing') return true;

  if (!force) {
    const panel = modal.overlay.querySelector('.modal-panel');
    if (panel && isFormDirty(panel)) {
      // Dirty Modal in den Confirm-Slot parken (modal.phase → 'confirming').
      const suspended = _suspendActiveModal();

      const confirmed = await _confirmOverSuspended(t('modal.unsavedChanges'), {
        // danger: „Verwerfen" wirft Eingaben unwiderruflich weg. Als
        // btn--primary lud die Optik im Moment des Zögerns zur destruktiven
        // Wahl ein (Critique 2026-08-31); rot benennt die Konsequenz.
        danger: true,
        confirmLabel: t('modal.discardChanges'),
        detail: t('modal.unsavedChangesDetail'),
      }, suspended);

      if (!confirmed) {
        // Verwerfen abgebrochen → dirty Modal exakt wiederherstellen, samt
        // Fokus auf dem Element, das den Dialog ausgelöst hat.
        _resumeSuspendedModal(suspended);
        return false;
      }

      // Verwerfen bestätigt → dirty Modal wieder aktiv, regulär abräumen.
      _discardSuspendedModal(suspended);
    }
  }

  // Finale Schließphase beginnt hier.
  modal.phase = 'closing';
  // Ab jetzt ist, was an diesem Dialog haengt, verfallen - auch waehrend er
  // noch ausfaehrt (isOwnModalOpen sieht 'closing' genauso).
  _abortDialog(modal.overlay, DIALOG_CLOSED);

  if (modal.formTimeout) {
    clearTimeout(modal.formTimeout);
    modal.formTimeout = null;
  }
  modal.formSnapshot = null;
  // Der Wächter gilt je Modal, nicht je Sitzung: das nächste openModal() soll
  // ihn wieder anhaben, wenn es nichts anderes sagt.
  modal.dirtyGuard = true;

  unbindEscape();

  const capturedOverlay = modal.overlay;
  const panel = capturedOverlay.querySelector<ModalPanel>('.modal-panel');

  if (typeof capturedOverlay._onCloseCallback === 'function') {
    capturedOverlay._onCloseCallback();
  }

  // Focus-Trap Cleanup
  if (modal.focusTrapHandler) {
    if (panel) panel.removeEventListener('keydown', modal.focusTrapHandler);
    modal.focusTrapHandler = null;
  }
  if (panel?._onInputFocus) {
    panel.removeEventListener('focusin', panel._onInputFocus);
  }

  // Ausgang: Tafel und Overlay auf JEDER Breite (Critique 2026-09-26, P1-1).
  // Bis dahin gab es ihn nur mobil, und auch dort lief er nie - glass.css
  // schlug die Schliess-Regel, `animationend` kam nicht, und dieser Timer
  // raeumte nach 400ms eine Tafel ab, die die ganze Zeit reglos stand. Die
  // Kaskade haelt jetzt test-motion.js; der Timer bleibt als Sicherheitsnetz
  // fuer den Fall, dass das Ende doch ausbleibt (verdeckter Tab, abgehaengter
  // Knoten).
  //
  // Unter reduzierter Bewegung BLENDET DAS MODAL AUS statt hart zu schneiden
  // (Critique 2026-10-16, siehe _fade). Ohne Web Animations (Sonden ohne
  // Layout) geht der Knoten sofort; ein Netz faengt eine Blende, die nie endet.
  const reduceMotion = _reducedMotion();
  if (panel) {
    capturedOverlay.classList.add('modal-overlay--closing');
    // Ab hier ist die Seite wieder bedienbar, der Knoten blendet nur noch aus.
    _leaveTopLayer(capturedOverlay);
  }
  const blende = panel && reduceMotion ? _fade(capturedOverlay, 1, 0) : null;
  if (blende) {
    let fertig = false;
    const abraeumen = () => {
      if (fertig) return;
      fertig = true;
      _doClose(capturedOverlay);
    };
    setTimeout(abraeumen, MODAL_EXIT_FALLBACK_MS);
    blende.finished.then(abraeumen, abraeumen);
    return true;
  }
  if (panel && !reduceMotion) {
    panel.classList.add('modal-panel--closing');
    // _doClose setzt modal.phase auf 'idle', sobald der Overlay final entfernt wird.
    const fallback = setTimeout(() => {
      panel.removeEventListener('animationend', onExitEnd);
      _doClose(capturedOverlay);
    }, MODAL_EXIT_FALLBACK_MS);
    // NUR das Ende der eigenen Ausgangs-Animation. `animationend` blubbert: ein
    // Kind, das gerade fertig wird (Haken-Pop, Fehler-Wackeln), raeumte die
    // Tafel sonst mitten im Ausgang ab.
    function onExitEnd(event: AnimationEvent) {
      if (event.target !== panel) return;
      panel!.removeEventListener('animationend', onExitEnd);
      clearTimeout(fallback);
      _doClose(capturedOverlay);
    }
    panel.addEventListener('animationend', onExitEnd);
    return true;
  }

  _doClose(capturedOverlay);
  return true;
}

/* Laenger als der laengste Ausgang (mobil `--duration-md` = 200ms), damit das
 * Netz nur greift, wenn das Ende wirklich ausbleibt. */
const MODAL_EXIT_FALLBACK_MS = 400;

function _doClose(overlayEl: ModalOverlay | null): void {
  const target = overlayEl ?? modal.overlay;
  if (!target) return;

  target._undock?.();
  _removeOverlay(target);

  // Globalen State nur zurücksetzen wenn kein neues Modal zwischenzeitlich geöffnet wurde.
  if (modal.overlay === target) {
    modal.overlay = null;
    modal.phase = 'idle';

    // Und der Registereintrag folgt dem neuen Zustand (#871). `target.remove()`
    // steht schon oben, das DOM ist also aktuell.
    _syncOverlayRegistration();

    // Scroll-Lock aufheben
    document.body.style.overflow = '';

    // Focus-Restore
    const merkzettel = modal.previouslyFocused;
    modal.previouslyFocused = null;
    // HAT DER AUFRUFER SCHON FOKUSSIERT, BLEIBT ES DABEI. closeModal() loest mit
    // dem START des Ausgangs auf (seit 2026-09-26 auch am Desktop); wer darauf
    // wartet, neu zeichnet und ein Steuerelement fokussiert, verloere es sonst
    // ~150 ms spaeter an den alten Ausloeser. Im Dialog selbst kann der Fokus
    // hier nicht mehr stehen - das Overlay ist schon entfernt, der Browser hat
    // ihn auf <body> fallen lassen.
    const aktiv = document.activeElement;
    // Den Fokus, den der Browser beim `close()` selbst zurueckgab, hat kein
    // Aufrufer gesetzt - er zaehlt nicht als dessen Wahl (siehe _leaveTopLayer).
    const vomBrowser = Boolean(aktiv) && aktiv === target._nativeRestored;
    if (aktiv && !vomBrowser && aktiv !== document.body && aktiv !== document.documentElement && !target.contains?.(aktiv)) {
      if (window.yuvomi?.restoreThemeColor) window.yuvomi.restoreThemeColor();
      _releaseCloseWaiters(target);
      return;
    }
    const restoreTarget = focusRestoreTarget(merkzettel);
    // Das TATSAECHLICH fokussierte Element merken, nicht das gewuenschte: nimmt
    // der Ersatz den Fokus nicht an, steht danach die Wurzel dort, und die
    // spaeteren Laeufe muessen von ihr ausgehen.
    const gesetzt = focusWithFallback(restoreTarget);
    if (gesetzt) {
      // Rendert die Seite gleich danach, ist dieser Fokus schon wieder weg.
      holdRestore(merkzettel as FocusMemo, gesetzt);
    }

    // Standalone: Statusbar-Farbe zur aktuellen Route wiederherstellen
    if (window.yuvomi?.restoreThemeColor) {
      window.yuvomi.restoreThemeColor();
    }
  }

  // Erst NACH dem Focus-Restore: wer auf das Schliessen gewartet hat, setzt
  // seinen Fokus danach und behaelt ihn.
  _releaseCloseWaiters(target);
}

// Dialog beendet, Modal darunter lebt weiter → exakt wiederherstellen.
export function _resumeSuspendedModal({ overlay, id, title, titleId, snapshot, dirtyGuard = true, restoreFocus, trigger }: SuspendedModal): void {
  /* ES GIBT NICHTS ZURUECKZUHOLEN, WENN DER KNOTEN WEG IST (#871).
   *
   * Sitzungsende und echte Navigation raeumen alle Kaesten aus dem Dokument,
   * auch die geparkten - der Bestaetigungs-Ablauf darueber laeuft aber in
   * einer eigenen Kette weiter und kam kurz darauf hier an. Er setzte dann
   * `modal.overlay` auf einen entfernten Knoten, `modal.phase` auf 'open' und
   * die Scroll-Sperre auf die naechste Seite: die Anmeldeseite blieb
   * unscrollbar, mit einem Escape-Handler auf einem Phantom, und heilte erst,
   * wenn irgendwo das naechste Modal aufging. */
  _parked.delete(overlay);
  if (!overlay.isConnected) {
    _syncOverlayRegistration();
    return;
  }
  if (id) overlay.id = id;
  if (title && titleId) title.id = titleId;
  // Vor dem Setzen des Fokus: ein inertes Element nimmt keinen an.
  overlay.inert = false;
  modal.overlay = overlay;
  // Geparkt war er weiter offen - es sei denn, der Browser hat ihn mit der
  // Rueckfrage zusammen geschlossen (ein Close-Request ohne Aktivierung
  // schliesst die ganze Gruppe). Dann zurueck in die Top-Layer; die Gaeste
  // (Toasts) ziehen zu ihm zurueck.
  _enterTopLayer(overlay);
  modal.formSnapshot = snapshot;
  modal.dirtyGuard = dirtyGuard;
  modal.previouslyFocused = restoreFocus;
  document.body.style.overflow = 'hidden';
  modal.phase = 'open';
  // Der Dialog hat den Escape-Handler beim Schließen abgemeldet; ohne das
  // erneute Anmelden reagiert das wiederhergestellte Modal nicht mehr auf Esc.
  bindEscape();
  // Das Formular ist wieder da - und damit auch sein Anspruch auf die
  // Zurueck-Geste (#871). Hat der Bestaetigungsdialog den Eintrag beim
  // Schliessen mitgenommen, kommt er hier zurueck.
  _syncOverlayRegistration();
  if (window.yuvomi?.setThemeColor) {
    window.yuvomi.setThemeColor(OVERLAY_THEME_COLOR, OVERLAY_THEME_COLOR);
  }
  // Fokus zurück auf den auslösenden Knopf - nur wenn er noch zu diesem Modal
  // gehört, sonst zöge ein Element von außerhalb den Fokus aus dem Dialog heraus.
  if (trigger?.isConnected && overlay.contains(trigger) && typeof (trigger as HTMLElement).focus === 'function') {
    (trigger as HTMLElement).focus();
  }
  // Waehrend er geparkt lag, ist sein Speichern fertig geworden (#1997).
  if (_closeOnResume.delete(overlay)) closeModal({ force: true });
}

/**
 * Stellt die Frage über einem bereits geparkten Modal und kehrt erst zurück,
 * wenn der Dialog aus dem DOM verschwunden ist. Beide Aufrufer (Dirty-Guard und
 * confirmOverModal) brauchen genau das: solange der Dialog noch hängt, wäre das
 * Zurückholen ein Zustand mit zwei Dialogen, doppelter Titel-id und einem
 * Escape-Handler, der schon auf das Formular zeigt.
 *
 * Der Dialog entsteht synchron im Promise-Executor von confirmModal, deshalb
 * lässt sich sein Overlay direkt nach dem Aufruf greifen.
 */
export async function _confirmOverSuspended(message: string, opts: ConfirmOptions, suspended: SuspendedModal): Promise<boolean> {
  return _askOverSuspended(() => confirmModal(message, opts), suspended);
}

/**
 * Derselbe Ablauf für einen Dialog, den der Aufrufer selbst baut (#1284): `ask`
 * öffnet ihn über openModal und liefert ein Promise auf die Antwort. Auch hier
 * entsteht der Dialog synchron, also greift der Overlay-Zugriff direkt danach.
 */
export async function _askOverSuspended<T>(ask: () => Promise<T>, suspended: SuspendedModal): Promise<T> {
  const pending = ask();
  const dialogOverlay = document.getElementById('shared-modal-overlay');
  try {
    const answer = await pending;
    await _awaitOverlayRemoval(dialogOverlay);
    return answer;
  } catch (err) {
    // Ein geparktes Modal ist inert und damit unbedienbar. Scheitert der Dialog,
    // muss es zurückkommen - sonst steht die App bis zum Reload.
    _resumeSuspendedModal(suspended);
    throw err;
  }
}

/**
 * DAS MODAL-SYSTEM HAELT GENAU EINEN EINTRAG IN DER ZURUECK-GESTE (#871),
 * nicht einen je geoeffnetem Dialog.
 *
 * Es stapelt per Konstruktion nicht: `openModal()` schliesst ein vorheriges
 * Modal, und `confirmModal()` PARKT das darunter liegende, statt es zu
 * schliessen. Aus Sicht des Nutzers ist also durchgehend „ein Dialog offen" -
 * und das ist genau die Ebene, die eine Zurueck-Geste meint.
 *
 * Ein Marker je Dialog haette zwei Fehler: der Wechsel Modal→Modal wuerde
 * einen `history.back()` gegen ein `pushState()` im selben Tick fuehren
 * (Reihenfolge nicht zugesichert), und ein Zurueck ueber einem
 * Bestaetigungsdialog verbrauchte den Marker des Formulars darunter mit.
 */
let _overlayToken: number | null = null;

/**
 * Der Rueckweg aus der Zurueck-Geste - und vom Sitzungsende, das `force`
 * setzt.
 *
 * `false` heisst „das Modal steht noch", und das Register haelt seinen Eintrag
 * dann fest. Zwei Faelle fuehren dahin, und beide erkennt man am ZUSTAND:
 * abgelehntes Verwerfen, und ein geschlossener Bestaetigungsdialog, unter dem
 * ein geparktes Formular wieder auftaucht. In beiden steht `modal.phase`
 * danach auf 'open'.
 *
 * NICHT AM DOM ABLESBAR, und das ist hier bezahlt worden: eine erste Fassung
 * fragte `document.querySelector('.modal-overlay')`. Auf Mobil - also auf
 * genau der Plattform, um die es in #871 geht - loest `closeModal()` aber
 * BEVOR das Overlay aus dem DOM faellt: es startet nur die Schliessanimation
 * und raeumt erst auf `animationend` ab. Jede erfolgreiche Wischgeste galt
 * damit 400 ms lang als „abgelehnt".
 */
/**
 * DER EINTRAG FOLGT DEM ZUSTAND, NICHT DEM EREIGNIS (#871).
 *
 * Das war die Lehre aus drei Anlaeufen. Der Token wurde erst beim Oeffnen
 * gesetzt und beim Schliessen zurueckgegeben, und beide Stellen mussten
 * wissen, ob unter dem Kasten, der gerade zugeht, noch einer liegt. Sie
 * konnten es nicht zuverlaessig wissen:
 *
 *   - Ein Bestaetigungsdialog PARKT das Formular darunter. Fuer `_doClose` ist
 *     er `modal.overlay`, also gab dieser Zweig den Token des FORMULARS
 *     zurueck - und `_resumeSuspendedModal` holte es danach ohne Registrierung
 *     wieder hervor.
 *   - Der Bestaetigungs-Ablauf laeuft in einer eigenen, nicht abgewarteten
 *     Kette. Wer direkt nach `closeModal()` fragt, ob noch etwas offen ist,
 *     fragt zu frueh - `modal.phase` steht dann auf 'idle' oder 'closing', und
 *     das gleich folgende Formular sah aus wie nichts.
 *
 * Eine Zustandsfrage kennt diese Reihenfolgen nicht: liegt ein
 * `.modal-overlay` im Dokument, ist ein Dialog offen, sonst nicht. Ein
 * geparktes Formular liegt darin - `inert`, aber vorhanden -, ein
 * schliessendes auf Mobil auch noch, und beides ist richtig so: solange es zu
 * sehen ist, gehoert ihm die Zurueck-Geste.
 *
 * Aufgerufen nach JEDEM Uebergang. Das Register gleicht seinen History-Marker
 * ohnehin verzoegert ab, also heben sich Zwischenzustaende innerhalb eines
 * Ticks gegenseitig auf, statt zwei History-Operationen auszuloesen.
 */
function _syncOverlayRegistration(): void {
  const open = Boolean(document.querySelector('.modal-overlay'));
  if (open) {
    /* `isOverlayOpen` und nicht nur `!== null`: `handleBackNavigation()` nimmt
     * den Eintrag aus dem Register, BEVOR es schliessen laesst. Wer danach nur
     * fragt, ob er einen Token HAT, haelt sich fuer angemeldet und ist es
     * nicht - genau so verlor ein wieder hervorgeholtes Formular seinen
     * Anspruch auf die naechste Geste, und der Router navigierte dahinter weg.
     * Live nachgestellt an der Kategorie-Verwaltung. */
    if (_overlayToken === null || !isOverlayOpen(_overlayToken)) {
      _overlayToken = pushOverlay(_closeFromBackNavigation);
    }
    return;
  }
  if (_overlayToken !== null) {
    const token = _overlayToken;
    _overlayToken = null;
    dropOverlay(token);
  }
}

/**
 * Der Rueckweg aus der Zurueck-Geste und aus dem Zwang (Sitzungsende,
 * Navigation).
 *
 * Gibt IMMER `true`: ob danach noch etwas steht, meldet nicht diese Antwort,
 * sondern `_syncOverlayRegistration()` - und zwar dann, wenn es wirklich
 * feststeht. Bleibt das Formular offen (abgelehntes Verwerfen) oder taucht ein
 * geparktes wieder auf, meldet es sich von selbst neu an.
 *
 * `force` heisst: es fragt niemand mehr, und es kommt nichts zurueck. Ein
 * `closeModal({force:true})` erwischt aber nur den OBERSTEN Kasten, und der
 * laufende Bestaetigungs-Ablauf holte danach sein geparktes Formular hervor -
 * ueber der Anmeldeseite, mit Scroll-Sperre und einem Escape-Handler auf einem
 * entfernten Knoten. Deshalb fallen hier auch die geparkten Kaesten; sie sind
 * `inert` und haben keinen eigenen Schliessweg mehr. `_resumeSuspendedModal`
 * erkennt an ihrem entfernten Knoten, dass es nichts mehr zurueckzuholen gibt.
 */
async function _closeFromBackNavigation({ force = false }: { force?: boolean } = {}): Promise<boolean> {
  await closeModal({ force });
  if (force) {
    document.querySelectorAll('.modal-overlay').forEach((el) => _removeOverlay(el));
  }
  _syncOverlayRegistration();
  return true;
}

/**
 * ESC GEHOERT DER OBERSTEN EBENE - UND DIESER HANDLER ENTSCHEIDET, NICHT DER
 * BROWSER (D7, Critique 2026-10-16).
 *
 * Seit das Modal ein natives `<dialog>` ist, hat Esc einen zweiten Weg: den
 * `cancel`-Request des Browsers. Ihm allein zu folgen geht nicht. Chrome laesst
 * `cancel` nur EINMAL je Nutzeraktivierung abbrechen - gemessen (Chrome 155):
 * das zweite Esc ohne Klick dazwischen meldet `cancelable: false` und schliesst
 * den Dialog hart, an der Rueckfrage "Aenderungen verwerfen?" vorbei. Deshalb
 * nimmt dieser Handler den Tastendruck selbst (`preventDefault` unterdrueckt
 * den Request) und fuehrt ihn durch `closeModal()` samt Dirty-Guard.
 *
 * WEM DAS ESC GILT, sagt der naechste Besitzer des Ziels:
 *   - das Modal selbst -> schliessen.
 *   - ein Popover darin (Menue) oder ein eigenes natives `<dialog>` darueber
 *     (Symbolauswahl, Zuschnitt) -> der Browser schliesst es per Request, hier
 *     nichts tun.
 *   - ein selbstgebautes `.modal-overlay`-Div darin (Kalender-Symbolwahl,
 *     Hilfe) -> es schliesst mit eigenem Handler; hier nur den Request
 *     unterdruecken, sonst ginge das Formular darunter mit zu.
 * Ein Handler weiter unten, der Esc selbst erledigt (`defaultPrevented`, etwa
 * der Datepicker), hat Vorrang.
 */
function onEscape(e: KeyboardEvent): void {
  if (e === _escKeptBelow) _escKeptBelow = null;
  if (e.key !== 'Escape' || e.defaultPrevented || !modal.overlay) return;
  // Esc waehrend einer IME-Umwandlung bricht die Umwandlung ab, nicht das
  // Formular. preventDefault haelt den close-Request des <dialog> zurueck
  // (Codex-Review zu #2055).
  if (isImeComposing(e)) {
    e.preventDefault();
    return;
  }
  const owner = (e.target as Element | null)?.closest?.('[popover], dialog, .modal-overlay') ?? null;
  if (owner && owner !== modal.overlay) {
    if (owner.matches('[popover], dialog')) return;
    e.preventDefault();
    return;
  }
  e.preventDefault();
  closeModal();
}

/**
 * EIN ESC, DAS EIN HANDLER DARUNTER FUER SICH BEHAELT, SCHLIESST AUCH PER
 * `cancel` NICHT. Die Fasten-Hilfe, die Anhang-Auswahl und Menues schliessen
 * ihre eigene Ebene auf Esc mit `stopPropagation()`; beim div-Overlay erreichte
 * das Esc `onEscape` darum nie, und das Formular blieb stehen. Der native
 * Dialog bekommt danach aber noch den Close-Request des Browsers - gemessen
 * ging der ganze Einstellungsdialog mit dem Tooltip zu. Der Capture-Listener
 * merkt sich jedes Esc; kommt es nicht bis `onEscape`, gehoert der folgende
 * `cancel` desselben Tastendrucks nicht dem Modal. Der Browser schickt ihn
 * in derselben Aufgabe, deshalb verfaellt die Marke mit der naechsten: die
 * Zurueck-Geste (ein `cancel` ohne Esc) schliesst weiter.
 */
let _escKeptBelow: KeyboardEvent | null = null;

function onEscapeCapture(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  _escKeptBelow = e;
  setTimeout(() => { if (_escKeptBelow === e) _escKeptBelow = null; }, 0);
}

function bindEscape(): void {
  document.removeEventListener('keydown', onEscapeCapture, true);
  document.addEventListener('keydown', onEscapeCapture, true);
  document.removeEventListener('keydown', onEscape);
  document.addEventListener('keydown', onEscape);
}

function unbindEscape(): void {
  document.removeEventListener('keydown', onEscapeCapture, true);
  document.removeEventListener('keydown', onEscape);
  _escKeptBelow = null;
}

/** Close-Request (Esc ohne unseren Handler, Zurueck-Geste): durch closeModal(). */
function _onCancel(event: Event): void {
  event.preventDefault();
  if (_escKeptBelow) { _escKeptBelow = null; return; }
  if (event.currentTarget === modal.overlay && modal.phase === 'open') closeModal();
}

/**
 * Der Browser hat einen Dialog geschlossen, den niemand hier geschlossen hat:
 * ein Close-Request, dessen `cancel` sich nicht abbrechen liess (Zurueck-Geste
 * auf Android ohne Aktivierung, siehe onEscape). Der Knoten steht noch im
 * Dokument, nur nicht mehr in der Top-Layer. Er kommt zurueck - in der alten
 * Reihenfolge, geparkte zuerst - und der Request laeuft danach regulaer durch
 * `closeModal()`, damit ungespeicherte Eingaben ihre Rueckfrage bekommen.
 */
function _onNativeClose(event: Event): void {
  const overlay = event.currentTarget as ModalOverlay;
  if (overlay._closingByModal || !overlay.isConnected) return;
  if ((overlay._restacking ?? 0) > 0) { overlay._restacking! -= 1; return; }
  const fokus = document.activeElement;
  const stapel = [...document.querySelectorAll<ModalOverlay>('dialog.modal-overlay')]
    .filter((d) => d.isConnected && !d._closingByModal && typeof d.showModal === 'function');
  for (const d of stapel) {
    if (d.open) { d._restacking = (d._restacking ?? 0) + 1; d.close(); }
  }
  for (const d of stapel) _enterTopLayer(d);
  if (fokus?.isConnected && modal.overlay?.contains(fokus)) (fokus as HTMLElement).focus();
  _syncTopLayerGuests();
  if (overlay === modal.overlay && modal.phase === 'open') closeModal();
}

// EINE Sheet-Grammatik fuer Dialog und Mehr-Blatt (utils/sheet-drag.ts,
// Re-Critique 2026-09-27): 1:1 mitgehen, schliessen ab 80px Weg ODER
// Flick-Tempo > 0.5px/ms, sonst zurueckfedern (`--duration-lg` + `--ease-out`),
// nach oben ein Gummiband. Richtungssperre (#981) und das Aufraeumen per rAF
// (iOS-Click-Konvertierung) stehen dort.
//
// Bei ungespeicherten Aenderungen schliesst `closeModal()` nicht, sondern
// fragt nach - dann federt die Tafel in ihre Ruhelage unter die Rueckfrage,
// statt am alten Zug stehen zu bleiben.
//
// Der Grund folgt dem Zug (#1801): er ist ein eigener Knoten unter der Tafel
// (`.modal-overlay__scrim`), also nimmt seine Deckkraft die Tafel nicht mit.
export function _wireSheetSwipe(panel: HTMLElement): ReturnType<typeof wireSheetDrag> {
  return wireSheetDrag(panel, {
    scroller: () => panel.querySelector('.modal-panel__body') ?? panel,
    dim: () => panel.parentElement?.querySelector<HTMLElement>(':scope > .modal-overlay__scrim') ?? null,
    onDismiss: () => {
      const dirty = isFormDirty(panel);
      closeModal();
      return !dirty;
    },
  });
}
