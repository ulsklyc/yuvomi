/**
 * Module: keyboard and first focus inside a dialog (phase 4, R3)
 * Purpose: Tab, Enter, the on-screen keyboard and where the focus starts.
 * Dependencies: components/dialog-focus.ts, ./state.ts.
 */
import { firstEntryField, FOCUSABLE } from '/components/dialog-focus.ts';
import { modal, type ModalOverlay, type ModalPanel } from './state.ts';
import { isImeComposing } from '/utils/tactile.ts';

/** 'first-field', 'edit', 'none', a selector (#, ., [) or the element itself. */
export type InitialFocus = string | HTMLElement;

/**
 * Der Knopf, den Enter in einem einzeiligen Feld ausloest.
 *
 * 1. Der Absender des Formulars, dem das Feld gehoert. `button.form` ist der
 *    Formular-BESITZER: das umgebende <form> oder das per `form="id"`
 *    zugeordnete - so bindet `mountFooter()` das "Speichern" der Fusszeile an
 *    sein Formular, obwohl es nicht mehr darin steht (#543).
 * 2. Sonst die Hauptaktion des Panels, aber nie die eines FREMDEN Formulars.
 *
 * Versteckte Aeste (`[hidden]`, `[inert]`) zaehlen in beiden Stufen nicht. Ein
 * GESPERRTER eigener Absender bleibt der Treffer und loest nichts aus: gesperrt
 * heisst "unterwegs", nicht "nimm einen anderen".
 */
function enterSubmitTarget(active: HTMLElement & { form?: HTMLFormElement | null }, container: ParentNode): HTMLButtonElement | null {
  const form = active.form ?? null;
  const candidates = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"], .btn--primary')]
    .filter((btn) => !btn.closest?.('[hidden], [inert]'));
  const own = form ? candidates.find((btn) => btn.type === 'submit' && btn.form === form) : null;
  return own ?? candidates.find((btn) => !form || !btn.form || btn.form === form) ?? null;
}

export function trapFocus(container: ModalPanel, initialFocus: InitialFocus = 'first-field'): void {
  modal.focusTrapHandler = (e: KeyboardEvent) => {
    // Tab-Trap: Fokus innerhalb des Modals halten - NUR ohne natives
    // <dialog> (Safari < 15.4). Ein modaler Dialog haelt den Fokus selbst, und
    // der Fang am Panel sprang vom letzten Feld zurueck aufs erste: der
    // Toast-Stapel, der waehrend des Dialogs IN ihm neben dem Panel liegt
    // (_syncTopLayerGuests), war so per Tastatur nie zu erreichen, sein
    // "Rueckgaengig" nur mit der Maus (Modern-Web-Guidance-Audit, Befund 9).
    if (e.key === 'Tab') {
      if (container.closest?.('dialog')?.open) return;
      const focusable = container.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!focusable.length) return;
      const first = focusable[0] as HTMLElement;
      const last  = focusable[focusable.length - 1] as HTMLElement;

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }

    // Enter in einzeiligen Inputs/Selects → Formular absenden (Standard-Web-
    // Konvention, Audit 1.4). Textareas behalten ihr Standardverhalten (Zeilen-
    // umbruch), Submit-/Button-Elemente lösen ohnehin ihren eigenen Klick aus.
    // Waehrend einer IME-Umwandlung bestaetigt Enter das Schriftzeichen.
    if (e.key === 'Enter' && !isImeComposing(e)) {
      const active = document.activeElement as HTMLInputElement;
      const isInput = active.tagName === 'INPUT' && active.type !== 'submit' && active.type !== 'button';
      const isSelect = active.tagName === 'SELECT';

      if (isInput || isSelect) {
        // WEM GEHOERT DIESES ENTER (#1598)? Ein Blatt kann mehr als ein
        // Formular tragen - die Aufgabe hat die Teilaufgaben-Zeile UND das
        // Kommentarfeld -, und nach "Bearbeiten" steht die Leseansicht samt
        // beiden `hidden` VOR dem Formular im DOM. Der erste Treffer im
        // Dokument war deshalb "Kommentieren" bzw. ein Knopf, den niemand
        // sieht; `preventDefault()` nahm dem richtigen Formular die Absendung.
        const submitBtn = enterSubmitTarget(active, container);
        if (submitBtn && !submitBtn.disabled) {
          e.preventDefault();
          submitBtn.click();
        }
      }
    }
  };
  container.addEventListener('keydown', modal.focusTrapHandler);

  // Virtual Keyboard: Focused Input in sichtbaren Bereich scrollen
  //
  // NUR WAS NICHT SCHON OBEN IM BILD STEHT (R21 S7, Critique a3). Ein hohes
  // Feld - der Notiztext mit 300px Mindesthoehe - laesst sich nicht
  // zentrieren: der Koerper rollte beim Wechsel in den Editor 54px hoch, und
  // der Umschalter Lesen/Bearbeiten stand 38 von 48px unter dem Blattkopf.
  // Steht die Oberkante des Felds schon in der oberen Haelfte seines
  // Scrollports, bleibt alles stehen; tiefer liegende Felder (die die
  // Tastatur verdecken wuerde) ruecken wie bisher in die Mitte.
  function onInputFocus(e: FocusEvent) {
    const tag = (e.target as Element).tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return;
    setTimeout(() => {
      const port = (e.target as Element).closest('.modal-panel__body');
      if (port) {
        const top = (e.target as Element).getBoundingClientRect().top;
        const box = port.getBoundingClientRect();
        if (top >= box.top && top < box.top + box.height / 2) return;
      }
      (e.target as Element).scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 300);
  }
  container.addEventListener('focusin', onInputFocus);
  container._onInputFocus = onInputFocus;

  applyInitialFocus(container, initialFocus);
}

/**
 * Setzt den Fokus beim Öffnen.
 *
 *   'first-field' (Default) - Enthält das Modal ein Formular, gehört der Fokus in
 *                             das erste Eingabefeld, nicht auf das Schließen-X.
 *                             Sonst beginnt jede Dateneingabe mit einem Tab an
 *                             der Aktion vorbei, die man gerade nicht will.
 *   'none'                  - Der Aufrufer setzt den Fokus selbst. Für Ansichten
 *                             ohne Eingabeabsicht (Detailansicht): dort gibt es
 *                             nichts zu tippen, und ein Feldfokus fährt auf dem
 *                             Smartphone grundlos die Tastatur hoch.
 *   HTMLElement             - genau dieses Element.
 *
 * DER ERSTFOKUS KOMMT 50 MS SPAETER - UND DARF DANN NICHTS MEHR UEBERSCHREIBEN
 * (#1156). Auf einem langsamen Geraet liegt der Timer laenger, und bis dahin hat
 * schon jemand gewaehlt: gemessen am Speichern-Tor, wo `confirmOverModal` das
 * Formular parkt, fragt und den Fokus beim Fortsetzen auf den Speichern-Knopf
 * zurueckgibt. Der liegengebliebene Timer zog ihn danach ins erste Feld, und
 * nichts holte ihn zurueck. Er fokussiert deshalb nur noch, wenn das Ziel noch
 * haengt, das Modal nicht geparkt (`inert`) ist und seit dem Planen niemand den
 * Fokus im Modal oder in einer Oberflaeche darueber gewaehlt hat.
 *
 * "ODER DARUEBER" (Review zu #1193): der Datepicker oeffnet sein Popover direkt
 * unter `document.body` und fokussiert synchron hinein - ausserhalb des Modals,
 * ohne es inert zu machen. Eine Wache, die nur im Modal nachsieht, haette den
 * Fokus aus dem offenen Kalender zurueck ins erste Feld gerissen.
 *
 * "DARUEBER", NICHT "IRGENDWO" (zweite Runde derselben Review): wer waehrend der
 * Verzoegerung Tab drueckt, landet auf einem Element der Seite DAHINTER - die ist
 * nicht inert, der Fokus-Trap haengt nur am Panel. Zaehlte das als Wahl, kaeme der
 * Fokus nie in den Dialog, und der Trap griffe nie. Ein Seitenelement dahinter ist
 * also so wenig eine Wahl wie ein auf body gefallener Fokus.
 */
export function applyInitialFocus(container: Element, initialFocus: InitialFocus): void {
  if (initialFocus === 'none') return;

  const target = resolveInitialFocus(container, initialFocus);
  if (target) {
    const beimPlanen = document.activeElement;
    setTimeout(() => _focusInitialUnlessClaimed(container, target, beimPlanen), 50);
  }
}

/**
 * Wohin der Erstfokus geht.
 *
 * `'edit'` - BEARBEITEN HOLT AM FINGER KEINE TASTATUR (R23, D13; Critique G3
 * "Karte oeffnet Bearbeiten mit Autofokus", Rest aus S1 fuer die Buchung).
 * Wer einen bestehenden Eintrag antippt, will ihn meist erst ansehen; ein
 * Feldfokus fuhr die Tastatur hoch und verdeckte rund 40 % des Blatts. Ohne
 * schwebenden Zeiger nimmt deshalb der Titel des Blatts den Fokus (tabindex
 * -1, ohne Ring, ein Screenreader liest ihn vor) - dieselbe Regel wie beim
 * Wechsel aus einer Leseansicht ins Formular (focusFirstField). Am Zeiger
 * bleibt es beim ersten Feld: dort faehrt keine Tastatur hoch.
 */
export function resolveInitialFocus(container: Element, initialFocus: InitialFocus): HTMLElement | null {
  if (initialFocus === 'none') return null;
  if (initialFocus && typeof (initialFocus as HTMLElement).focus === 'function') return initialFocus as HTMLElement;
  // EIN SELEKTOR NENNT DAS PFLICHTFELD, DAS DIE REGEL NICHT FINDET (R24,
  // Critique G5 P2-4). `firstEntryField` sucht zuerst ein Tippfeld - steht
  // vor dem ersten Tippfeld eine Pflicht-AUSWAHL (Aktivitaet: „Art *" vor dem
  // Zeitpunkt), landete der Fokus im Datum und die Tastatur fuhr hoch. Ein
  // Dialog, dessen Pflichtfeld eine Auswahl ist, nennt sie; fehlt sie, gilt
  // die Regel.
  if (typeof initialFocus === 'string' && /^[#.[]/.test(initialFocus)) {
    const named = container.querySelector?.<HTMLElement>(initialFocus);
    if (named && !named.closest?.('[hidden], [inert]')) return named;
  }
  if (initialFocus === 'edit' && typeof matchMedia === 'function' && matchMedia('(hover: none)').matches) {
    const heading = container.querySelector?.<HTMLElement>('.modal-panel__title');
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
      return heading;
    }
  }
  return firstEntryField(container);
}

export function _focusInitialUnlessClaimed(container: Element, target: HTMLElement, beimPlanen: Element | null): void {
  if (!target.isConnected) return;
  if (container.closest?.('[inert]')) return;
  const jetzt = document.activeElement;
  // Gewaehlt ist nur ein Fokus im Modal selbst oder in einem Popover darueber.
  // body (der Ausloeser wurde weggerendert) und die Seite dahinter (Tab waehrend
  // der Verzoegerung) sind keine Wahl - das Modal bekommt seinen Einstieg trotzdem.
  const gewaehlt = jetzt && jetzt !== beimPlanen
    && (container.contains(jetzt) || Boolean(jetzt.closest?.('[popover]')));
  if (gewaehlt) return;
  // KEIN FOKUSRING AM SCHLIESSEN-KNOPF NACH EINEM TIPP (R23, Critique G4). Hat
  // der Dialog kein Feld (Dokument-Betrachter, Leseansichten), fiel der
  // Erstfokus auf das erste Fokussierbare - das X im Kopf -, und Chromium
  // zeichnet nach einem Zeigerklick auf eine nicht fokussierbare Zeile fuer
  // jeden Skript-Fokus den Ring: ein umrandetes X, das niemand angesteuert hat.
  // Per Zeiger geoeffnet nimmt deshalb der Titel den Fokus (tabindex -1, ohne
  // Ring, ein Screenreader liest ihn vor); per Tastatur geoeffnet - der
  // Ausloeser zeigte seinen Ring - bleibt es beim X.
  // `showModal()` hat das X schon fokussiert, bevor hier geplant wurde - die
  // Geste steht deshalb am Dialog (_enterTopLayer); ohne ihn (Node-Sonden,
  // Div-Rueckfall) zaehlt der Fokus beim Planen.
  const keyboard = container.closest?.<ModalOverlay>('dialog')?._openedByKeyboard ?? _openedByKeyboard(beimPlanen);
  if (target.matches?.('.modal-panel__close') && !keyboard) {
    const heading = container.querySelector?.<HTMLElement>('.modal-panel__title');
    if (heading && typeof heading.focus === 'function') {
      if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
      heading.focus();
      return;
    }
  }
  target.focus();
}

/** Zeigte der Ausloeser seinen Fokusring? Rueckfall ohne `<dialog>` (Sonden). */
function _openedByKeyboard(el: Element | null): boolean {
  try { return el?.matches?.(':focus-visible') === true; } catch { return false; }
}

/**
 * DER ERSTFOKUS EINES DIALOGS, DER ANLEGT UND BEARBEITET. Anlegen: das erste
 * Pflichtfeld (Tastatur ist gewollt, es wird gleich getippt). Bearbeiten:
 * `'edit'` - am Finger nimmt der Titel den Fokus, keine Tastatur ueber dem
 * halben Blatt (R23 D13; resolveInitialFocus). Guard: `test:control-dialect`
 * "edit-autofocus" (jeder Dialog mit Bearbeiten-Titel setzt initialFocus).
 *
 * @param required - Selektor des ersten Pflichtfelds, wenn es eine
 *   Auswahl ist (die Regel sucht Tippfelder zuerst, resolveInitialFocus)
 */
export function dialogInitialFocus(isEdit: boolean, required = 'first-field'): string {
  return isEdit ? 'edit' : required;
}
