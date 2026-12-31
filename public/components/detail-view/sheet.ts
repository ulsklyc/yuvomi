/**
 * Module: the read view as a sheet (phase 4, R3, lit-html)
 * Purpose: opens the view as a dialog, with edit as the main action in its footer.
 * Dependencies: /components/modal/index.ts, ./rows.ts, ./footer.ts, ./form-switch.ts, ./state.ts
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { openModal } from '/components/modal/index.ts';
import { mountFooter, updateHeaderAction } from '/components/modal/footer.ts';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { detailFooterEl, withPrimaryEdit } from './footer.ts';
import { switchToForm } from './form-switch.ts';
import { bodyMarkup } from './rows.ts';
import { detailState } from './state.ts';
import type { ApplySections, DetailViewOptions, HeaderActionPatch, SheetState } from './types.ts';

export function openAsSheet(opts: DetailViewOptions, token: number): ApplySections {
  const state: SheetState = {
    mode: 'detail',
    detailPane: null, formPane: null,
    detailFooter: null, formFooter: null,
    // Immer, sobald es ein Bearbeiten gibt (R19, withPrimaryEdit).
    primaryEdit: Boolean(opts.edit),
  };
  let panelRef: HTMLElement | null = null;
  // BEARBEITEN ALS HAUPTAKTION UNTEN (Critique 2026-09-24, Persona Casey).
  // Im Sheet stand „Bearbeiten" oben im Kopf, ausser Reichweite des Daumens,
  // und „Löschen" unten in der Fusszeile - die riskanteste Aktion war die
  // erreichbarste. Mit `edit.primary` wandert Bearbeiten als Primaerknopf an
  // das Ende der Fusszeile (Daumenzone), Löschen bleibt zurueckgenommen am
  // Anfang, und der Kopfknopf erscheint erst im Formular - als „Zurück".
  // Seit R19 fuer JEDES Blatt mit Bearbeiten (withPrimaryEdit): vorher
  // Opt-in, und die Aufgabe trug Erledigen als Primaerknopf und Bearbeiten
  // umrandet im Kopf.
  const { primaryEdit } = state;

  openModal({
    title: opts.title,
    content: '',
    size: opts.size ?? 'md',
    // Kein Autofokus: Die Leseansicht hat kein Eingabefeld, und der Fokus
    // gehört auf die Aktion, die man als Nächstes will.
    initialFocus: 'none',
    onClose() {
      // Auch das X, Escape, der Backdrop und die Wischgeste enden hier - nur so
      // weiß ein nachgereichtes update(), dass seine Ansicht fort ist.
      if (detailState.activeToken === token) detailState.activeToken = 0;
      if (detailState.sheet?.token === token) detailState.sheet = null;
      opts.onClose?.();
    },
    headerAction: opts.edit
      ? (primaryEdit
        ? { label: t('common.back'), id: 'detail-view-back' }
        : { label: opts.edit.label ?? t('common.edit'), id: 'detail-view-edit' })
      : null,
    onSave(panel: HTMLElement) {
      panelRef = panel;
      const body = panel.querySelector('.modal-panel__body');

      const [pane] = elementsOf(html`<div class="detail-view__pane">${bodyMarkup(opts)}</div>`);
      body!.replaceChildren(pane);
      state.detailPane = pane;

      const footer = detailFooterEl(withPrimaryEdit(opts.actions, primaryEdit ? {
        id: 'detail-view-edit',
        label: opts.edit!.label ?? t('common.edit'),
        onClick: () => switchToForm(panel, opts, state),
      } : null, { keepPrimary: opts.keepPrimary }));
      if (footer) {
        body!.appendChild(footer);
        // Die Fußzeile entstand erst jetzt, nach dem Umzug in openModal - also
        // ein zweites Mal anheben.
        state.detailFooter = mountFooter(panel);
      }

      if (opts.edit) {
        updateHeaderAction(panel, { onClick: () => switchToForm(panel, opts, state), hidden: primaryEdit } as HeaderActionPatch);
        (primaryEdit ? panel.querySelector<HTMLElement>('#detail-view-edit') : panel.querySelector<HTMLElement>('.modal-panel__action'))?.focus();
      } else {
        panel.querySelector<HTMLElement>('.modal-panel__close')?.focus();
      }
    },
  });

  return (sections) => {
    if (!state.detailPane || !panelRef) return;
    draw(state.detailPane, bodyMarkup({ ...opts, sections }));
  };
}
