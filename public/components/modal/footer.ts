/**
 * Module: footer and header action of a dialog (phase 4, R3)
 * Purpose: Lifts the footer to the panel, marks its delete button, swaps the header action.
 * Dependencies: utils/lucide-icons.ts.
 */
import { t } from '/i18n.js';
import { iconElement } from '/utils/lucide-icons.ts';

/** The button in the header; its listener calls what lies here (updateHeaderAction). */
export interface HeaderActionButton extends HTMLButtonElement { _onAction?: () => unknown }

let _modalFormSeq = 0;

/**
 * Hebt eine im Body gerenderte `.modal-panel__footer` ans Panel.
 *
 * Aufrufer rendern ihre Fußzeile historisch im content, also im scrollenden
 * Body. Strukturell gehört sie ans Panel: sonst liegt die Primäraktion bei
 * langen Formularen unter der Falz und ist mobil mit offener Tastatur
 * unerreichbar (Audit A2-20). Die Inline-Styles des alten In-Body-Layouts
 * (border:none, padding:0, margin-top) fallen mit dem Move weg, damit das
 * kanonische Footer-CSS (.modal-panel > .modal-panel__footer) greift.
 *
 * Eigene Funktion, weil der Umzug nicht nur beim Öffnen gebraucht wird: Ein
 * später gemountetes Formular (Detailansicht → Bearbeiten) bringt seine eigene
 * Fußzeile mit, die sonst im scrollenden Body liegen bliebe - und ein
 * „Speichern" mit type="submit" löste dort kein submit aus (#543).
 *
 * @returns die umgezogene Fußzeile, oder null
 */
export function mountFooter(panel: Element): HTMLElement | null {
  const bodyFooter = [...panel.querySelectorAll<HTMLElement>('.modal-panel__body .modal-panel__footer')].pop();
  if (!bodyFooter) return null;

  bodyFooter.removeAttribute('style');
  // Liegt die Fußzeile in einem <form>, löst das Anheben ans Panel ihre
  // Bedienelemente aus dem Formular - ein „Speichern"/„Übernehmen"-Button mit
  // type="submit" löst dann kein submit-Event mehr aus, und der Klick tut
  // scheinbar nichts (#543). Vor dem Verschieben die Formular-Zugehörigkeit
  // per form-Attribut festzurren; so submittet der Button das Formular auch
  // außerhalb des Formular-DOM (Standard-HTML-Assoziation).
  // Die id ueber das ATTRIBUT lesen, nie ueber `form.id`: ein Feld mit
  // name="id" ueberdeckt die Eigenschaft am <form>, `form.id` ist dann das
  // Feld, und der Knopf zeigte auf form="[object HTMLInputElement]" - kein
  // Formular, kein submit, der Haushaltshilfe-Dialog speicherte nie (#1976).
  const ownerForm = bodyFooter.closest('form');
  if (ownerForm) {
    let formId = ownerForm.getAttribute('id');
    if (!formId) {
      formId = `modal-form-${++_modalFormSeq}`;
      ownerForm.setAttribute('id', formId);
    }
    bodyFooter.querySelectorAll('button, input, select, textarea').forEach((el) => {
      if (!el.hasAttribute('form')) el.setAttribute('form', formId as string);
    });
  }

  // Beim Pane-Wechsel hängt bereits die Fußzeile der vorigen Ansicht am Panel.
  // Sie muss weichen, sonst stehen zwei Fußzeilen übereinander.
  [...panel.children]
    .filter((el) => el !== bodyFooter && el.classList?.contains('modal-panel__footer'))
    .forEach((el) => el.remove());

  panel.appendChild(bodyFooter);
  decorateFooterDelete(bodyFooter);
  collapseEmptyBody(panel);
  return bodyFooter;
}

/**
 * EIN RUMPF OHNE INHALT IST KEIN RUMPF (R18).
 *
 * Eine Rückfrage ohne `detail` besteht nur aus Frage (Titel) und Fuß. Nach dem
 * Anheben der Fußzeile blieb ihr Rumpf als leerer Kasten stehen: zweimal 16px
 * Polster zwischen der Linie des Kopfs und der des Fußes (Abmelden, gemessen
 * 32px Leere zwischen zwei Haarlinien). Das trifft jede Rückfrage ohne
 * Erklärtext, nicht eine bestimmte.
 *
 * Der Rumpf wird dafür nur WIRKLICH leer gemacht - übrig waren die
 * Leerzeichen des Template-Literals, und an denen scheitert `:empty`. Den
 * Rest trägt das Stylesheet (`.modal-panel__body:empty`, layout.css): keine
 * Klasse, die jemand wieder abnehmen müsste, wenn ein Aufrufer den Rumpf
 * später füllt - dann ist er nicht mehr `:empty` und steht von selbst wieder.
 *
 * @returns true, wenn der Rumpf geleert wurde
 */
export function collapseEmptyBody(panel: ParentNode | null | undefined): boolean {
  const body = panel?.querySelector?.('.modal-panel__body');
  if (!body) return false;
  if (body.children.length > 0 || body.textContent!.trim() !== '') return false;
  body.replaceChildren();
  return true;
}

/**
 * Woran der Fuß sein Löschen erkennt. Die Module schreiben es seit Jahren als
 * `.btn--danger-outline` (seit R24 alle; `.btn--danger-ghost` ist entfallen) -
 * die Klasse IST die Auszeichnung, kein Modul muss etwas nachtragen. `data-footer-delete`
 * nimmt einen Knopf auf, der anders aussieht; `data-footer-delete="off"` nimmt
 * einen heraus, bei dem Löschen die Primäraktion des Dialogs ist.
 */
export const FOOTER_DELETE_SELECTOR = '.btn--danger-outline, [data-footer-delete]';

/**
 * Der Name des Objekts, das der Knopf löscht: ausdrücklich gesetzt
 * (`data-delete-name`), sonst das erste Textfeld des Formulars - dort steht bei
 * jedem Objekt sein Titel -, und in der Detailansicht der Dialogtitel, denn
 * dort IST er der Objektname (detail-view.ts).
 */
function footerDeleteObjectName(btn: HTMLButtonElement): string {
  const own = btn.dataset?.deleteName?.trim();
  if (own) return own;
  const panel = btn.closest?.('.modal-panel');
  const scope = btn.form ?? panel?.querySelector('.modal-panel__body');
  const field = scope?.querySelector?.<HTMLInputElement>('input[type="text"], input:not([type])');
  const typed = field?.value?.trim();
  if (typed) return typed;
  if (btn.closest?.('.detail-view__footer')) return panel?.querySelector('.modal-panel__title')?.textContent?.trim() || '';
  return '';
}

/**
 * DER DIALOGFUSS MIT LÖSCHEN PASST MOBIL IN EINE ZEILE (Re-Critique
 * 2026-09-27, R9 M8).
 *
 * WAS GEMESSEN WAR: Löschen · Abbrechen · Speichern brauchen bei 390px rund
 * 345px, der Fuß hat 332. Der Umbruch aus #872 hielt alles im Bild, stellte
 * aber „Speichern" allein in eine zweite Zeile - die Primäraktion stand unter
 * der Nebenaktion, in jedem Dialog mit Löschen (Kalender, Medikament,
 * Mahlzeit ...).
 *
 * DIE ANTWORT IST APPLES: Löschen wird auf dem Telefon ein 44px-Papierkorb links,
 * Abbrechen und Primär bleiben rechts beschriftet. Einmal hier statt je Modul -
 * deshalb erkennt die Shell den Knopf an seiner Klasse, packt seinen Text in
 * eine eigene Spanne (die das CSS mobil ausblendet, ohne sie dem Screenreader
 * zu nehmen), ergänzt ein fehlendes Papierkorb-Symbol und gibt ihm den
 * Objektnamen: „Einkauf löschen" statt eines nackten „Löschen", sobald das
 * Wort selbst nicht mehr dasteht. Ein vorhandenes `aria-label` gewinnt immer.
 *
 * Idempotent: ein zweiter Umzug derselben Fußzeile (Pane-Wechsel) ändert nichts.
 *
 * @returns die erkannten Löschen-Knöpfe
 */
export function decorateFooterDelete(footer: HTMLElement | null): HTMLButtonElement[] {
  if (!footer?.querySelectorAll) return [];
  const found = [...footer.querySelectorAll<HTMLButtonElement>(FOOTER_DELETE_SELECTOR)]
    .filter((btn) => btn.tagName === 'BUTTON' && btn.dataset?.footerDelete !== 'off');
  footer.classList.toggle('modal-panel__footer--has-delete', found.length > 0);
  // EINE ZEILE NUR FÜR DIE KANONISCHE DREIHEIT (Löschen · Abbrechen · Primär).
  // Die Detailansicht trägt neben Löschen drei beschriftete Aktionen
  // (Erledigen, Starten, Aufgabe archivieren) - in eine Zeile gezwungen,
  // quetschten sie sich auf je ~80px. Dort bleibt der Umbruch aus #872, der
  // Papierkorb spart trotzdem eine Knopfbreite. Icon-Knöpfe (Archivieren im
  // Kontodialog) zählen nicht mit: sie brauchen nur ihre 44px.
  // Ausgeblendete Knoepfe zaehlen nicht: die Notiz traegt Lese- und
  // Editor-Fuss in EINER Zeile und blendet je Ansicht aus (notes.js ruft
  // decorateFooterDelete nach jedem Wechsel erneut).
  // Ebenso wenig der leise Knopf des Leseblatts, den detail-view.css mobil auf
  // sein Symbol faltet (Duplizieren, Als vCard exportieren): er braucht dort
  // nur seine 44px, wie ein Icon-Knopf.
  const leseFuss = footer.classList.contains('detail-view__footer') && Boolean(footer.querySelector(':scope > .btn--primary'));
  const faltetZumSymbol = (b: Element) => leseFuss && b.classList.contains('btn--ghost')
    && Boolean(b.querySelector(':scope > svg, :scope > i')) && Boolean(b.querySelector(':scope > .btn__label'));
  // Die Eintraege eines Mehr-Menues im Fuss (R24, detailFooterEl `more`)
  // stehen nicht im Fuss, sondern im Popover darueber - sie zaehlen nicht.
  const labelled = [...footer.querySelectorAll('button')]
    .filter((b) => !found.includes(b) && !b.classList.contains('btn--icon') && !b.hidden && b.style?.display !== 'none'
      && !faltetZumSymbol(b) && !b.classList.contains('popover-menu__item'));
  footer.classList.toggle('modal-panel__footer--one-row', found.length > 0 && labelled.length <= 2);
  // DAS WORT BLEIBT, WO PLATZ IST (R23, Critique G3/G5). Der Papierkorb ist
  // die Antwort auf die DREIHEIT, die bei 390px nicht in eine Zeile passt. Die
  // Leseansicht (Rezept, Kontakt, Notiz) traegt neben Loeschen nur EINE
  // beschriftete Aktion ("Bearbeiten") und ein Icon - dort stand mobil ein
  // nackter roter Papierkorb neben einem nackten Duplizieren, und das einzige
  // Wort im Fuss war "Bearbeiten". Mit hoechstens einer beschrifteten Nachbarin
  // behaelt Loeschen sein Wort (layout.css, `--delete-worded`).
  footer.classList.toggle('modal-panel__footer--delete-worded', found.length > 0 && labelled.length <= 1);
  for (const btn of found) {
    if (btn.classList.contains('modal-panel__delete')) continue;
    btn.classList.add('modal-panel__delete');
    // DIE DETAILANSICHT TRAEGT IHR WORT SCHON IN EINER SPANNE (`.btn__label`,
    // components/detail-view/index.ts), nicht als losen Text. Die blieb sichtbar und
    // ragte mobil aus dem 48px-Quadrat (Re-Critique 2026-09-28, A5 P2-4) - sie
    // wird deshalb selbst die Wortspanne, statt eine zweite zu bekommen.
    const ownLabel = [...btn.childNodes].find((n): n is Element => n.nodeType === 1 && (n as Element).classList?.contains('btn__label'));
    if (ownLabel) ownLabel.classList.add('modal-panel__delete-label');
    const loose = [...btn.childNodes].filter((n) => n.nodeType === 3 && n.textContent!.trim());
    if (loose.length && ownLabel) {
      ownLabel.textContent = [ownLabel.textContent!.trim(), ...loose.map((n) => n.textContent!.trim())].join(' ');
      loose.forEach((n) => (n as ChildNode).remove());
    } else if (loose.length) {
      const label = document.createElement('span');
      label.className = 'modal-panel__delete-label';
      label.textContent = loose.map((n) => n.textContent!.trim()).join(' ');
      loose.forEach((n) => (n as ChildNode).remove());
      btn.appendChild(label);
    }
    if (!btn.querySelector('svg, [data-lucide]')) {
      const icon = iconElement('trash-2', { class: 'icon-md' });
      if (icon) btn.prepend(icon);
    }
    if (!btn.hasAttribute('aria-label')) {
      const name = footerDeleteObjectName(btn);
      if (name) btn.setAttribute('aria-label', t('common.deleteNamed', { name }));
    }
  }
  return found;
}

/**
 * Tauscht Beschriftung und Handler des Kopf-Buttons zur Laufzeit - „Bearbeiten"
 * wird nach dem Wechsel ins Formular zu „Fertig". Der Klick-Listener bleibt
 * dabei derselbe; er ruft immer den aktuell hinterlegten Callback auf.
 */
export function updateHeaderAction(panel: ParentNode | null | undefined, { label, onClick, hidden = false }: { label?: string; onClick?: () => unknown; hidden?: boolean } = {}): HeaderActionButton | null {
  const btn = panel?.querySelector<HeaderActionButton>('.modal-panel__action');
  if (!btn) return null;
  if (typeof label === 'string') btn.textContent = label;
  if (onClick !== undefined) btn._onAction = onClick;
  btn.hidden = hidden;
  return btn;
}
