/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { mountMasterDetail } from '/utils/master-detail.ts';
import { state } from './state.ts';
import { contactById, readOnly } from './common.ts';
import { openContactModal } from './dialogs/contact-form.ts';
import { openContactById, openContactDetail } from './views/detail.ts';

export function mountContactsDetail(signal?: AbortSignal) {
  // Liste + Detail einhaengen, sobald die Zeilen stehen: ein `?open=` in der
  // Adresse (Deep-Link, Zurueck-Taste) findet seine Zeile nur dann. Eine
  // Seite, die waehrend der Abrufe schon verlassen wurde, haengt nichts mehr an.
  //
  // Deep-Link `?open=<id>` (globale Suche): EIN Parameter fuer beide Regime
  // und fuer alle Liste-+-Detail-Seiten (Standard des Bausteins). In der
  // Spalte waehlt er den Kontakt aus, darunter oeffnet er die Leseansicht
  // (`deepLinkNarrow`) - aus der Suche kommend will man den Treffer zuerst
  // sehen, nicht bearbeiten, derselbe Grund wie beim Antippen in der Liste.
  state._md = mountMasterDetail({
    root: state._container!.querySelector<HTMLElement>('.contacts-split')!,
    signal,
    deepLinkNarrow: true,
    renderDetail: (id, body) => {
      const contact = contactById(id);
      if (!contact) return false;
      openContactDetail(contact, { inPane: body });
      return undefined;
    },
    openNarrow: (id) => openContactById(id),
    // Enter auf der schon gewaehlten Zeile: bearbeiten, wie „Bearbeiten" im
    // Kopf der Spalte. Ohne Schreibrecht gibt es das nicht - dann geht der
    // Fokus ins Detail, der Standard des Bausteins.
    onEnter: (id) => {
      const contact = contactById(id);
      if (contact && !readOnly()) openContactModal({ mode: 'edit', contact });
      else state._container?.querySelector<HTMLElement>('#contacts-detail')?.focus();
    },
  });
}
