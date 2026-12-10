/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { closeModal, refocusAfterRender, captureModalContext } from '/components/modal.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { isGone } from '/utils/friendly-error.js';
import { errorText, stillShown } from './common.ts';
import { loadFolders, loadDocuments, loadMetaOptions } from './data.ts';
import { renderDmsHeaderBtn, renderAll } from './views/frame.ts';
import { showToast } from '/utils/toast-show.js';

type ModalContext = ReturnType<typeof captureModalContext>;

/**
 * EIN WEG FUER DIE FEHLER-TOASTS DER SEITE (#1909). Sagt der Grund, dass es das
 * Ziel der Handlung nicht mehr gibt (ein anderes Haushaltsmitglied hat den
 * Ordner oder das Dokument geloescht, oder es ist fuer dich nicht mehr
 * sichtbar), ist der Stand der Seite veraltet: sie holt Ordner und Dokumente
 * selbst neu, statt dazu zu raten. `dialog` ist der Modal-Kontext der Handlung
 * (`captureModalContext()` vor der Anfrage): geschlossen wird nur, wenn genau
 * dieser Dialog noch offen ist. Hat der Nutzer ihn inzwischen geschlossen, die
 * Seite gewechselt oder einen anderen geoeffnet, bleibt das so (Codex an #1994).
 * Das entscheidet closeModal({ context }) in components/modal.js, wie auf den
 * Erfolgswegen derselben Handlungen (#1997); liegt der Dialog geparkt unter
 * einer Rueckfrage, geht er zu, sobald er zurueck ist.
 *
 * KEIN "SCHON GELOESCHT" ALS ERFOLG. Anders als im Einkauf sagt die 404 eines
 * Dokuments zweierlei: geloescht, ODER die Sichtbarkeit wurde geaendert und die
 * Zeile steht noch. Ein Loeschen mit diesem Grund laeuft deshalb wie jede
 * andere Handlung hier durch: der Satz, und die Seite zeigt, was wirklich steht.
 */
type ReportOptions = { owner?: HTMLElement | null; dialog?: ModalContext | null };

export async function reportError(err: unknown, { owner = null, dialog = null }: ReportOptions = {}): Promise<void> {
  showToast(errorText(err), 'danger');
  if (!isGone(err)) return;
  // Nachladen nach "gibt es nicht mehr". Die DMS-Konten kommen mit: ein Konto,
  // das ein Admin entfernt hat, stuende sonst weiter im Menue. Ein scheiterndes
  // Nachladen meldet nichts weiter - der Satz steht schon da.
  // Wie deleteDocuments: wer die Seite inzwischen verlassen hat, bekommt
  // nichts mehr gezeichnet (Review zu #1994). `owner` merkt die Aufrufstelle
  // VOR ihrer Anfrage: hier gelesen, waere es nach "verlassen und zurueck"
  // schon der neue Container (Codex an #2001).
  if (dialog) await closeModal({ force: true, context: dialog });
  if (!stillShown(owner)) return;
  try {
    await Promise.all([loadFolders(), loadDocuments(), loadMetaOptions()]);
  } catch (loadErr) {
    console.warn('[Documents] reload after a gone answer failed:', loadErr);
    return;
  }
  if (!stillShown(owner)) return;
  renderDmsHeaderBtn();
  renderAll();
  refocusAfterRender();
}

/**
 * Der im Dialog GEWAEHLTE Ordner ist weg (#1909): der Dialog bleibt mit der
 * Eingabe offen, die Auswahl bekommt die aktuellen Ordner, steht auf der
 * Wurzel und traegt den Fokus. Scheitert das Nachladen, faellt wenigstens der
 * verschwundene Ordner aus der Auswahl. Die Seite hinter dem Dialog zeichnet
 * den frischen Stand mit - wer den Dialog danach abbricht, saehe sonst den
 * geloeschten Ordner weiter in der Seitenleiste.
 *
 * @param {HTMLSelectElement|null} select
 * @param {string} rootKey - Beschriftung der Wurzel ("kein Ordner", "oberste Ebene")
 * @param {(goneId: string) => string} optionsHtml - die Optionen in der
 *   Reihenfolge, die der Dialog beim Oeffnen hatte, ohne `goneId`
 * @param {object|null} owner - der Container der Seite, VOR der Anfrage gemerkt
 */
export async function offerCurrentFolders(select: HTMLSelectElement | null, rootKey: string, optionsHtml: (goneId: string) => string, owner: HTMLElement | null): Promise<void> {
  if (!select) return;
  // Der Dialog gehoert zu einer Seite, die nicht mehr angezeigt wird.
  if (!stillShown(owner)) return;
  const goneId = String(select.value);
  try {
    await Promise.all([loadFolders(), loadDocuments()]);
  } catch (err) {
    console.warn('[Documents] folder reload failed:', err);
  }
  if (stillShown(owner)) renderAll();
  // Bruecke bis Dokumente 2c-2: die Optionen kommen noch als String aus den Dialogen.
  draw(select, html`<option value="">${t(rootKey)}</option>${foreign(optionsHtml(goneId))}`);
  select.value = '';
  select.focus();
}
