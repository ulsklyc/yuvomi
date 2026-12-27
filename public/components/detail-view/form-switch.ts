/**
 * Module: from reading to the form and back (phase 4, R3)
 * Purpose: the sheet turns into the edit form of the page and back without losing what was typed.
 * Dependencies: /components/modal.js (focus), /components/modal/ (footer.ts, dirty.ts), ./types.ts
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { focusFirstField } from '/components/dialog-focus.ts';
import { refreshDirtySnapshot } from '/components/modal/dirty.ts';
import { mountFooter, updateHeaderAction } from '/components/modal/footer.ts';
import { elementsOf } from '/utils/lit-draw.ts';
import type { DetailViewOptions, HeaderActionPatch, SheetState } from './types.ts';

function reduceMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Der animierte Höhenübergang. Das Sheet steht auf Inhaltshöhe (der „medium"-
 * Detent) und wächst beim Wechsel auf Formularhöhe. Ohne diesen Übergang
 * springt es, was den Wechsel wie einen Seitenwechsel aussehen lässt statt wie
 * einen Moduswechsel derselben Karte.
 *
 * Gemessen wird vor und nach dem Tausch; dazwischen liegt der Aufruf, der den
 * Inhalt austauscht. Unter `prefers-reduced-motion` läuft nur der Tausch.
 */
function withHeightTransition(panel: HTMLElement, swap: () => void) {
  if (reduceMotion() || typeof panel.getBoundingClientRect !== 'function') {
    swap();
    return;
  }

  const from = panel.getBoundingClientRect().height;
  swap();
  const to = panel.getBoundingClientRect().height;
  if (!from || !to || Math.abs(to - from) < 2) return;

  // Die Starthöhe steht synchron, noch ohne Übergang - sonst würde schon dieser
  // erste Schreibvorgang animiert. Danach zwei Frames: der erste schaltet den
  // Übergang scharf, der zweite schreibt das Ziel. In einem Frame fasste der
  // Browser Scharfschalten und Zielwert in denselben Style-Recalc und animierte
  // gar nicht.
  panel.style.height = `${from}px`;
  panel.style.overflow = 'hidden';
  requestAnimationFrame(() => {
    panel.classList.add('modal-panel--resizing');
    requestAnimationFrame(() => { panel.style.height = `${to}px`; });
  });

  // Sicherung: bleibt das transitionend aus (unterbrochener Übergang, Tab im
  // Hintergrund), darf die feste Höhe nicht stehen bleiben. Im Normalfall kommt
  // das Ereignis nach ~200ms und räumt den Timer ab, sonst liefe er nach jedem
  // Wechsel noch einmal ins Leere.
  let fallback: ReturnType<typeof setTimeout> | null = null;
  const done = () => {
    if (fallback) { clearTimeout(fallback); fallback = null; }
    panel.classList.remove('modal-panel--resizing');
    panel.style.height = '';
    panel.style.overflow = '';
  };
  panel.addEventListener('transitionend', (e) => {
    if (e.propertyName === 'height') done();
  }, { once: true });
  fallback = setTimeout(done, 400);
}

function crossFade(el: HTMLElement | null) {
  if (!el || reduceMotion()) return;
  el.classList.remove('detail-pane--enter');
  void el.offsetWidth; // Reflow: Animation bei jedem Wechsel neu starten
  el.classList.add('detail-pane--enter');
}

/** Die Kopfzeile benennt die Ansicht und wechselt mit ihr. */
function setPanelTitle(panel: HTMLElement, text: string) {
  const el = panel.querySelector('.modal-panel__title');
  if (el) el.textContent = text;
}

/**
 * Nimmt die aktuell am Panel hängende Fußzeile ab und gibt sie zurück.
 *
 * Jede Ansicht hat ihre eigene Fußzeile - die Detailansicht führt Objektaktionen,
 * das Formular Abbrechen/Speichern. Beim Wechsel wird die eine abgehängt und
 * aufbewahrt, statt sie zu verwerfen: `mountFooter` räumt konkurrierende
 * Fußzeilen weg, und ein verworfener Knoten wäre beim Zurückwechseln fort.
 */
function detachFooter(panel: HTMLElement): HTMLElement | null {
  const footer = ([...panel.children] as HTMLElement[]).find((el) => el.classList?.contains('modal-panel__footer'));
  footer?.remove();
  return footer ?? null;
}

/**
 * Wechsel in den Bearbeitungsmodus.
 *
 * Beim ERSTEN Wechsel ist die Reihenfolge nicht beliebig - sie löst die drei
 * Fallen aus 4.3 des Plans in genau dieser Folge:
 *   1. mount()               - das Formular entsteht erst jetzt
 *   2. mountFooter()         - sonst bliebe die Formular-Fußzeile im
 *                              scrollenden Body und „Speichern" löste kein
 *                              submit aus (#543)
 *   3. refreshDirtySnapshot()- sonst meldet das Schließen „Änderungen
 *                              verwerfen?", obwohl niemand etwas geändert hat
 *   4. focusFirstField()     - sonst bleibt der Fokus auf dem verschwundenen
 *                              „Bearbeiten"-Button
 *
 * Ab dem zweiten Wechsel laufen 1 bis 3 bewusst NICHT mehr: Das Formular steht
 * samt Eingaben, seine Fußzeile trägt die form-Attribute aus dem ersten
 * mountFooter dauerhaft am Knoten, und ein erneuter Snapshot würde genau die
 * ungespeicherten Eingaben als Ausgangsstand einfrieren. Wer die Fußzeilen-
 * Verwaltung hier ändert, muss #543 für diesen Pfad neu prüfen - das
 * Wiederanhängen verlässt sich auf den Zustand vom ersten Mal.
 *
 * Vor dem Mount wird auf `edit.ready` gewartet, falls der Aufrufer es mitgibt.
 * Das ist die Sperre für Daten, die die Leseansicht nachlädt, das Formular aber
 * VOLLSTÄNDIG braucht: Baut es ohne sie auf, hält es die fehlenden Felder für
 * geleert und schreibt diese Leere beim Speichern fest. In aller Regel ist das
 * Promise längst erfüllt (man liest erst, dann bearbeitet man), der Wechsel
 * kostet dann nur einen Microtask.
 */
export async function switchToForm(panel: HTMLElement, opts: DetailViewOptions, state: SheetState) {
  const body = panel.querySelector('.modal-panel__body');
  if (!body || state.mode !== 'detail') return;

  // Zwischenzustand VOR dem await: Ohne ihn baute ein zweiter Klick auf
  // „Bearbeiten" das Formular ein zweites Mal auf und verwürfe die Eingaben des
  // ersten Aufbaus.
  state.mode = 'switching';
  if (opts.edit?.ready) {
    try {
      await opts.edit.ready;
    } catch {
      // Die Sperre darf den Wechsel nicht verhindern - scheitert das Nachladen,
      // versorgt sich das Formular aus dem, was der Aufrufer sonst hat.
    }
    // Zwischenzeitlich geschlossen oder schon wieder zurückgewechselt.
    if ((state.mode as SheetState['mode']) !== 'switching' || !panel.isConnected) return;
  }

  let firstMount = false;

  withHeightTransition(panel, () => {
    state.detailPane!.hidden = true;
    state.detailFooter = detachFooter(panel) ?? state.detailFooter;

    if (!state.formPane) {
      firstMount = true;
      const [pane] = elementsOf(html`<div class="detail-view__form"></div>`);
      body.append(pane);
      state.formPane = pane;
      opts.edit!.mount!(panel, pane);
      // mount() fuegt sein Markup erst jetzt ein - lange nach dem createIcons-
      // Lauf, der beim ersten Oeffnen der Leseansicht (sheet.ts)
      // durchlief. Ohne diesen zweiten Lauf bleiben `data-lucide`-Platzhalter im
      // Formular leer, z. B. die 13 Knoepfe der Markdown-Formatierungsleiste
      // (#1141).
      window.lucide?.createIcons({ el: pane });
      // Die Formular-Fußzeile entstand gerade erst im Body und muss ans Panel,
      // sonst scrollt die Primäraktion weg und ein „Speichern" mit
      // type="submit" löst außerhalb seines Formulars kein submit aus (#543).
      state.formFooter = mountFooter(panel);
      // ABBRECHEN FUEHRT IN DIE LESEANSICHT (R19, Critique 2026-10-16: "Aufgabe
      // bearbeiten" hatte mobil vier Auswege - Zurueck, x, Abbrechen,
      // Papierkorb). Kopf-"Zurueck" und Fuss-"Abbrechen" taten fast dasselbe,
      // nur Abbrechen schloss das ganze Blatt. Jetzt ist Abbrechen der eine
      // Rueckweg (wie in Apples Bearbeiten-Modus), das x schliesst, und der
      // Kopfknopf faellt weg (unten). Capture-Phase: vor dem delegierten
      // `close-modal` der Seite. Ein Formular ohne Abbrechen behaelt "Zurueck".
      state.formCancel = state.formFooter?.querySelector<HTMLElement>('[data-action="close-modal"]') ?? null;
      state.formCancel?.addEventListener('click', (event) => {
        if (state.mode !== 'form') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        switchToDetail(panel, opts, state);
      }, { capture: true });
    } else {
      // Zweiter Besuch: das Formular steht noch, samt allem, was der Nutzer
      // hineingeschrieben hat. Ein Neuaufbau würde diese Eingaben verwerfen.
      state.formPane.hidden = false;
      if (state.formFooter) panel.appendChild(state.formFooter);
    }
  });

  // Nur beim ersten Mount. Da sind die Felder frisch aus den Serverwerten
  // befüllt, also der unveränderte Ausgangsstand - genau die Basis, gegen die
  // der Dirty-Check vergleichen soll. Beim zweiten Besuch stehen dort die
  // Eingaben des Nutzers; ein Snapshot würde sie als „unverändert" einfrieren,
  // und das Schließen ginge ohne Verwerfen-Frage durch. Die Eingaben wären still
  // verloren - dieselbe Klasse Fehler, gegen die refreshDirtySnapshot antritt.
  if (firstMount) refreshDirtySnapshot();

  crossFade(state.formPane);
  // Der Titel wechselt VOR dem Fokus: Auf Fingergeräten landet focusFirstField
  // genau auf dieser Überschrift, und sie soll die Ansicht nennen, in die man
  // gerade wechselt - nicht die, aus der man kommt.
  if (opts.edit!.title) setPanelTitle(panel, opts.edit!.title);
  focusFirstField(panel);

  updateHeaderAction(panel, {
    // „Zurück", nicht „Fertig": Der Knopf wechselt die Ansicht, er übernimmt
    // nichts. „Fertig" heißt auf jeder Plattform, die der Nutzer kennt,
    // „übernehmen" - und weil die Leseansicht danach wieder den gespeicherten
    // Stand zeigt, läse sich das Versprechen wie ein Datenverlust. Gespeichert
    // wird ausschließlich über „Speichern" in der Formular-Fußzeile.
    // Traegt der Fuss ein Abbrechen, ist DAS der Rueckweg (R19) - der Kopf
    // zeigt dann nur das x.
    label: t('common.back'),
    onClick: () => switchToDetail(panel, opts, state),
    hidden: Boolean(state.formCancel),
  } as HeaderActionPatch);
  state.mode = 'form';
}

/**
 * Zurück in die Leseansicht. Das Formular bleibt im DOM: „Zurück" ist ein
 * Ansichtswechsel, kein Verwerfen. Wer danach erneut „Bearbeiten" drückt, findet
 * seine Eingaben vor, und wer das Modal schließt, bekommt weiterhin die
 * Verwerfen-Frage - der Dirty-Check sieht die Felder ja weiterhin.
 *
 * Die Leseansicht zeigt dabei bewusst wieder den GESPEICHERTEN Stand, nicht die
 * offenen Eingaben: Sie aus den Live-Feldern nachzuziehen würde ungesicherte
 * Werte wie gesicherte aussehen lassen. Deshalb heißt der Knopf „Zurück".
 */
function switchToDetail(panel: HTMLElement, opts: DetailViewOptions, state: SheetState) {
  // Nur aus einem fertig aufgebauten Formular zurück. Während `switching` steht
  // noch kein Formular, und der Kopf-Button trägt dort weiterhin „Bearbeiten".
  if (state.mode !== 'form') return;

  withHeightTransition(panel, () => {
    if (state.formPane) state.formPane.hidden = true;
    state.formFooter = detachFooter(panel) ?? state.formFooter;
    state.detailPane!.hidden = false;
    if (state.detailFooter) panel.appendChild(state.detailFooter);
  });

  crossFade(state.detailPane);

  setPanelTitle(panel, opts.title ?? '');
  const btn = updateHeaderAction(panel, {
    label: state.primaryEdit ? t('common.back') : (opts.edit!.label ?? t('common.edit')),
    onClick: () => switchToForm(panel, opts, state),
    hidden: state.primaryEdit,
  } as HeaderActionPatch);
  (state.primaryEdit ? state.detailFooter?.querySelector<HTMLElement>('#detail-view-edit') : btn)?.focus();
  state.mode = 'detail';
}
