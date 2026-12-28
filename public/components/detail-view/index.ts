/**
 * Module: the shared read view (phase 4, R3: folder, lit-html)
 * Purpose: look at an existing entry without landing in its form. A tap opens a view without a
 *          single input field, so the on-screen keyboard has nothing to open for; "Edit" is a
 *          named intent and mounts the form only then.
 * Dependencies: /components/modal/index.ts (sheet, footer, dirty base), /i18n.js, detail-view.css.
 *
 * API:
 *   openDetailView({ title, accentColor, head, anchor, pane, sections, actions, edit, size, onClose })
 *   closeDetailView({ force, fokus }) -> Promise
 *
 * Three presentations, one API: with `pane` (the detail column of a list-and-detail page,
 * utils/master-detail.ts) the view stands in the column (column.ts); otherwise from 768px on AND
 * with a trigger as a popover at it (popover.ts), else as a sheet (sheet.ts). Head, rows and
 * footer come from the same templates in all three.
 */
import { closeDetailView } from './close.ts';
import { openInPane } from './column.ts';
import { openAsPopover } from './popover.ts';
import { openAsSheet } from './sheet.ts';
import { detailState } from './state.ts';
import type { DetailSection, DetailViewOptions } from './types.ts';

export { closeDetailView, leaveDetailTo } from './close.ts';
export { detailFooterEl, withPrimaryEdit } from './footer.ts';
export { assignedRow, visibilityRow } from './rows.ts';
export type { DetailAction, DetailClose, DetailHead, DetailRow, DetailSection, DetailViewOptions } from './types.ts';

// Ab dieser Breite ist ein Popover am Auslöser die bessere Präsentation: Der
// Auslöser bleibt sichtbar, der Weg ist kurz. Darunter deckt ein 320px-Kärtchen
// den halben Bildschirm ab, ohne die Verankerung lesbar zu machen - dort ist
// das Sheet vom unteren Rand die Bewegung, die der Rest der App ohnehin macht.
const POPOVER_MIN_WIDTH = 768;

/**
 * Öffnet die Detailansicht einer bestehenden Entität.
 *
 * @param {Object} opts
 * @param {string} opts.title            - Kopfzeile (Titel der Entität)
 * @param {string} [opts.accentColor]    - Farbstreifen oben (Kalenderfarbe o. Ä.)
 * @param {Object} [opts.head]           - Kopf ueber den Zeilen: { media?, dot?, subtitle?, subtitleLabel?, facts?, people?, peopleLabel? },
 *                                         siehe headMarkup (head.ts). Mit `dot` entfaellt der Farbstreifen.
 * @param {HTMLElement|null} [opts.anchor] - Auslöser; ab 768px wird daran verankert
 * @param {HTMLElement} [opts.pane]      - Koerper der Detailspalte (Liste + Detail); hat Vorrang
 * @param {Array}  [opts.sections]       - Metazeilen, siehe rowMarkup (rows.ts)
 * @param {'stacked'|'inline'} [opts.rowLayout] - schmal Label und Wert einer Zeile nebeneinander (R19), siehe bodyMarkup (rows.ts)
 * @param {Array}  [opts.actions]        - Objektaktionen in der Fußzeile
 * @param {Object} [opts.edit]           - { label?, title?, ready?, mount(panel, pane), standalone() }
 * @param {boolean} [opts.keepPrimary]  - der eigene Primaerknopf der Aktionen bleibt, Bearbeiten
 *                                         tritt sekundaer davor (nur Aufgaben, withPrimaryEdit)
 *                                         `primary`: im Sheet als Primaerknopf am Ende der Fusszeile statt im Kopf,
 *                                         im Popover ebenso am Ende statt als Sekundaerknopf vorne
 *                                         `ready` ist ein Promise, auf das der
 *                                         Wechsel ins Formular wartet
 * @param {string} [opts.size]           - Panel-Breite wie bei openModal
 * @param {Function} [opts.onClose]
 * @param {string} [opts.key]            - Wessen Leseansicht (z.B. `contact:42`). Oeffnet
 *                                         dieselbe in der Detailspalte, geht ihr offenes Blatt zu.
 * @returns {{update: (sections: Array) => boolean, isOpen: () => boolean}}
 *          Handle zum Nachreichen von Zeilen, die beim Öffnen noch nicht da
 *          waren. Siehe `update`.
 */
export function openDetailView(opts: DetailViewOptions = {}) {
  const usePane = Boolean(opts.pane);
  const usePopover = !usePane && window.innerWidth >= POPOVER_MIN_WIDTH && !!opts.anchor;

  // Ein offenes Popover weicht zuerst - auch wenn die neue Ansicht ein Sheet
  // wird, denn openModal räumt nur Modals weg, kein Popover. Das muss VOR der
  // Nummernvergabe passieren: closeDetailView() setzt den aktiven Token auf 0
  // und löschte sonst gerade den, den wir eben ausgegeben haben.
  // Ohne detailState.popover-Prüfung würde closeDetailView() blind closeModal()
  // rufen und ein fremdes, offenes Modal schließen.
  // Ohne Fokus-Rueckgabe: die neue Ansicht nimmt den Fokus selbst.
  if (detailState.popover) closeDetailView({ fokus: false });
  // In die Spalte befoerdert: das Blatt DIESES Eintrags weicht. `detailState.sheet`
  // steht nur, solange das Blatt offen ist - X, Escape und ein Modal, das es
  // ersetzt, raeumen es im onClose ab; ein fremdes Modal wird so nie getroffen.
  //
  // DAS ERGEBNIS ZAEHLT. closeDetailView() fragt bei ungespeicherten
  // Aenderungen nach; wer „nicht verwerfen" sagt, behaelt das Blatt (`false`).
  // Dann bleibt es verfolgt, und die naechste Befoerderung fragt erneut -
  // vergessen stuende es ungefuehrt ueber der Spalte. Die Spalte darunter wird
  // trotzdem gefuellt: sie ist, was nach dem Schliessen stehen soll.
  if (usePane && opts.key && detailState.sheet?.key === opts.key) {
    const sheet = detailState.sheet;
    Promise.resolve(closeDetailView({ fokus: false })).then((closed) => {
      if (closed !== false && detailState.sheet === sheet) detailState.sheet = null;
    });
  }

  const token = ++detailState.viewSeq;
  detailState.activeToken = token;
  if (!usePane && !usePopover) detailState.sheet = { token, key: opts.key ?? null };

  const applySections = usePane
    ? openInPane(opts, token)
    : (usePopover ? openAsPopover(opts) : openAsSheet(opts, token));

  return {
    isOpen: () => detailState.activeToken === token,
    /**
     * Ersetzt die Metazeilen der Leseansicht.
     *
     * Für Angaben, die einen eigenen Serveraufruf kosten: Die Ansicht erscheint
     * sofort mit dem, was die Entität schon trägt, und die nachgeladene Zeile
     * kommt hinterher. Der Aufrufer übergibt die VOLLE Zeilenliste, nicht ein
     * Delta - so bleibt der Renderer die einzige Stelle, die ihre Reihenfolge
     * kennt.
     *
     * Tut nichts, wenn diese Ansicht nicht mehr die aktive ist. Ohne diese
     * Prüfung schriebe eine verspätete Antwort in die Ansicht, die der Nutzer
     * inzwischen geöffnet hat - der Termin von eben in die Karte von jetzt.
     *
     * @returns {boolean} ob die Aktualisierung angekommen ist
     */
    update(sections: DetailSection[]) {
      if (detailState.activeToken !== token) return false;
      applySections(sections);
      return true;
    },
  };
}
