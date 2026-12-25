/**
 * Module: the footer of a read view (phase 4, R3, lit-html)
 * Purpose: the actions of the entry as one row of buttons, edit as the one primary button at its end,
 *          rare actions behind one menu.
 * Dependencies: /i18n.js, /components/modal.js (dockNextModal), /utils/popover-menu.ts, ./close.ts
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dockNextModal } from '/components/modal.js';
import { elementsOf, type Markup } from '/utils/lit-draw.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { closeDetailView } from './close.ts';
import type { DetailAction, DetailClose, DetailEntry } from './types.ts';

/**
 * BEARBEITEN IST UEBERALL DER PRIMAERKNOPF AM FUSS (R19, Ulas 2026-10-16).
 * Die Critique fand es mal gefuellt am Fuss (Kontakte, Inventar, Termine,
 * Notizen), mal umrandet im Kopf (Aufgaben-Blatt, jede Detailspalte, Abos,
 * Geburtstage am Desktop) - dieselbe Handlung in zwei Gewichten an zwei
 * Orten. Jetzt steht sie in Blatt, Popover und Detailspalte als EIN
 * gefuellter Knopf am Ende der Fusszeile, und weil ein Fuss nur EINE
 * Hauptaktion hat, treten andere Primaerknoepfe dort zurueck (sekundaer).
 * `edit.primary: false` gibt es nicht mehr als Ausweg.
 *
 * DIE AUSNAHME HEISST `keepPrimary` (Ulas 2026-10-16, nur Aufgaben): wer
 * eine Aufgabe oeffnet, will sie meist abhaken. Dort bleibt der EIGENE
 * Primaerknopf des Aufrufers (Erledigen bzw. Wieder oeffnen) gefuellt, und
 * Bearbeiten tritt als sekundaerer Knopf direkt davor. Auch dann gibt es genau
 * EINEN Primaerknopf: weitere treten zurueck. Hat der Aufrufer keinen (etwa
 * eine abgelegte Aufgabe), wird Bearbeiten wie ueberall der Primaerknopf.
 *
 * @param {Array} actions   die Objektaktionen der Ansicht
 * @param {object|null} edit der Bearbeiten-Knopf ({ id, label, onClick, dock? })
 * @param {{ keepPrimary?: boolean }} [opts]
 * @returns {Array}
 */
export function withPrimaryEdit(actions: DetailEntry<DetailAction>[] | null = [], edit: DetailAction | null = null, { keepPrimary = false }: { keepPrimary?: boolean } = {}): DetailAction[] {
  const list = (actions ?? []).filter(Boolean) as DetailAction[];
  const keep = keepPrimary ? list.findIndex((action) => action.variant === 'primary') : -1;
  if (!edit) return list;
  const stepped = list.map((action, i) => (action.variant === 'primary' && i !== keep ? { ...action, variant: 'secondary' } : action));
  if (keep < 0) return [...stepped, { icon: 'pencil', ...edit, variant: 'primary' }];
  return [...stepped.slice(0, keep), { icon: 'pencil', ...edit, variant: 'secondary' }, ...stepped.slice(keep)];
}

const icon = (name: string | undefined): Markup =>
  (name ? html`<i class="icon-md" data-lucide="${name}" aria-hidden="true"></i>` : nothing);

function actionButton(action: DetailAction, close: DetailClose): Markup {
  const onClick = (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    if (typeof action.onClick !== 'function') return;
    // In der Detailspalte legt sich das Formular IN die Spalte (R19).
    if (action.dock) dockNextModal(button.closest<HTMLElement>('.split-view__detail'));
    action.onClick({ close, button });
  };
  // Die Beschriftung in einem eigenen Knoten: in einer schmalen Detailspalte
  // (1280er-Laptop, 552px) tritt sie bei leisen Knoepfen mit Icon hinter das
  // Icon zurueck, damit der Fuss EINE Reihe bleibt (layout.css); der Name
  // bleibt fuer Screenreader und als Tooltip.
  return html`<button type="button" class="${`btn btn--${action.variant ?? 'secondary'}${action.align === 'start' ? ' detail-view__action--start' : ''}`}"
    id="${action.id || nothing}" title="${(action.icon && action.label) || nothing}" @click=${onClick}>${icon(action.icon)}${
    action.label ? html`<span class="btn__label">${action.label}</span>` : nothing}</button>`;
}

/**
 * Das Mehr-Menue eines Detail-Fusses: Ausloeser (Ellipse, Name "Weitere
 * Aktionen") und Panel in einer Huelle, damit der Fuss es wie EINEN Knopf
 * zaehlt. Die Eintraege rufen dieselben `onClick` wie ein Fussknopf.
 */
function moreMenu(actions: DetailAction[], close: DetailClose): Markup {
  const panelId = `detail-view-more-${Math.random().toString(36).slice(2, 9)}`;
  const label = t('common.moreActions');
  const choose = (action: DetailAction) => (event: Event) => {
    const panel = (event.currentTarget as HTMLElement).parentElement!;
    panel.hidePopover?.();
    if (typeof action.onClick === 'function') action.onClick({ close, button: panel.previousElementSibling as HTMLButtonElement });
  };
  return html`<div class="detail-view__more"><button type="button" class="btn btn--ghost btn--icon detail-view__more-btn popover-menu__trigger"
    popovertarget="${panelId}" aria-haspopup="menu" aria-expanded="false" aria-label="${label}" title="${label}">${icon('ellipsis')}</button><div
    class="popover-menu" id="${panelId}" popover="" role="menu">${actions.map((action) => html`<button type="button" class="popover-menu__item" role="menuitem"
      id="${action.id || nothing}" @click=${choose(action)}>${icon(action.icon)}<span>${action.label}</span></button>`)}</div></div>`;
}

/**
 * Fußzeile mit den Objektaktionen. Bewusst `.modal-panel__footer`, damit sie im
 * Sheet-Modus vom Fußzeilen-Umzug in modal/footer.ts erfasst wird und unter der
 * Falz stehen bleibt statt mitzuscrollen.
 */
export function detailFooterEl(actions: DetailEntry<DetailAction>[] = [], close: DetailClose = closeDetailView): HTMLElement | null {
  const visible = actions.filter((a) => a && !a.hidden) as DetailAction[];
  if (!visible.length) return null;

  // SELTENE HANDLUNGEN STEHEN IM MEHR-MENUE, MIT WORT (R24, G5-Kontakte-P3-2,
  // G3-Rezepte-P3-3). "Als vCard exportieren" und "Duplizieren" standen als
  // leiser Knopf im Fuss und falteten mobil zum nackten Symbol (Download, zwei
  // Blaetter) - ein Zeichen ohne Wort fuer eine Handlung, die man selten sucht.
  // `more: true` legt sie hinter EINE Ellipse an der Stelle der ersten; der
  // Eintrag traegt Symbol und Wort, und der Fuss bleibt [Loeschen] [...]
  // [Bearbeiten] in jeder Breite.
  // Steht im Fuss NUR Seltenes (gespiegeltes Rezept: nur Duplizieren), ist es
  // die Handlung des Fusses und steht als Knopf mit Wort - ein Menue hinter
  // einer Ellipse ohne Nachbarn fragte nach nichts.
  const folds = visible.some((a) => !a.more);
  const overflow = folds ? visible.filter((a) => a.more) : [];
  // Das Menue steht an der Stelle der ersten seltenen Handlung.
  const shown = visible.filter((a) => !a.more || !folds || a === overflow[0]);

  const [footer] = elementsOf(html`<div class="modal-panel__footer modal-panel__footer--plain detail-view__footer">${
    shown.map((action) => (action.more && folds ? moreMenu(overflow, close) : actionButton(action, close)))}</div>`);
  if (overflow.length) installPopoverMenus(footer);
  return footer;
}
