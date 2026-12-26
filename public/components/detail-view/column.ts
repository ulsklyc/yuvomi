/**
 * Module: the read view in the detail column (phase 4, R3, lit-html)
 * Purpose: fills the right column of a list-and-detail page: header, body and footer, no overlay.
 * Dependencies: /utils/master-detail.ts (column header), ./rows.ts, ./footer.ts, ./state.ts
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { elementsOf } from '/utils/lit-draw.ts';
import { detailPaneHeaderEl } from '/utils/master-detail.ts';
import { detailFooterEl, withPrimaryEdit } from './footer.ts';
import { bodyEl } from './rows.ts';
import { detailState } from './state.ts';
import type { ApplySections, DetailViewOptions } from './types.ts';

/**
 * Die Ansicht in der rechten Spalte von Liste + Detail.
 *
 * Kein Overlay: sie liegt in der Seite, hat keinen Marker in der History und
 * schliesst nicht - die Auswahl in der Liste entscheidet, was hier steht
 * (utils/master-detail.ts). Deshalb ist `close` fuer die Aktionen hier ein
 * reines Abmelden der Ansicht, KEIN `closeModal()`: das schloesse sonst ein
 * fremdes, gerade offenes Modal.
 *
 * Kopf wie in Mail: Titel links, „Bearbeiten" rechts. „Bearbeiten" fuehrt ins
 * regulaere Formular-Modal (`edit.standalone`) - seit R19 legt es sich dabei
 * deckungsgleich in diese Spalte (`dock`, components/modal.js dockNextModal):
 * man bearbeitet, wo man liest, und das Formular behaelt seine Fusszeile,
 * seinen Dirty-Check, seine Fokusfuehrung und den einen History-Marker.
 */
export function openInPane(opts: DetailViewOptions, token: number): ApplySections {
  const pane = opts.pane!;
  const close = () => {
    if (detailState.activeToken === token) detailState.activeToken = 0;
    opts.onClose?.();
    return Promise.resolve();
  };
  const edit = opts.edit?.standalone ? {
    label: opts.edit.label ?? t('common.edit'),
    id: 'detail-pane-edit',
    // Das Formular legt sich in diese Spalte (R19), statt als Fenster darueber.
    dock: true,
    onClick: () => opts.edit!.standalone!(),
  } : null;

  // Bearbeiten als Primaerknopf am Ende des (klebenden) Fusses - wie im Blatt.
  const footer = detailFooterEl(withPrimaryEdit(opts.actions, edit, { keepPrimary: opts.keepPrimary }), close);
  // In der Spalte ist die Fusszeile Teil des Inhalts, kein Modal-Fuss: die
  // Klassen des Modal-Fusses holte sonst dessen Umzug- und Sticky-Logik an.
  if (footer) footer.className = 'detail-view__footer split-view__detail-footer';

  let body = bodyEl(opts);
  const [view] = elementsOf(html`<div class="detail-view__pane detail-view--in-pane">${detailPaneHeaderEl({ title: opts.title ?? '' })}${body}${footer ?? nothing}</div>`);
  pane.replaceChildren(view);

  return (sections) => {
    if (!view.isConnected) return;
    const next = bodyEl({ ...opts, sections });
    body.replaceWith(next);
    body = next;
  };
}
