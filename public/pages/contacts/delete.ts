/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { api } from '/api.js';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { vibrate } from '/utils/tactile.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { collapseRow } from '/utils/list-motion.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from './state.ts';
import { byName, readOnly } from './common.ts';
import { CONTACT_ROW, renderList } from './views/list.ts';

/** Kontakte je Sammel-Loeschen (MAX_CONTACT_DELETE in server/openapi/array-limits.js, #2981). */
const CONTACT_DELETE_BATCH = 500;

export async function deleteContact(id: number) {
  if (readOnly()) return;
  const contact = state.contacts.find((c) => c.id === id);
  state.contacts = state.contacts.filter((c) => c.id !== id);
  state.pendingDeletes.add(id);
  // Die Zeile klappt aus (mit der letzten ihrer Gruppe die Gruppe), die
  // Nachbarn ruecken nach - erst dann steht die Liste ohne sie neu. Der Zustand
  // ist schon geaendert: ein Neuzeichnen, das dazwischenkommt, zeigt dasselbe
  // Ergebnis nur ohne die Bewegung.
  const owner = state._container;
  const row = owner?.querySelector(`#contacts-rows .contact-item[data-id="${id}"]`) ?? null;
  collapseRow(row, { group: row?.closest('.contact-group'), selector: CONTACT_ROW })
    .then(() => { if (state._container === owner) renderList({ motion: true }); });
  vibrate([30, 50, 30]);

  scheduleUndoableDelete({
    message: t('contacts.deletedToast'),
    commit: ({ keepalive }: { keepalive?: boolean }) => deleteOnServer(id, { keepalive })
      .finally(() => state.pendingDeletes.delete(id)),
    restore: (err: unknown) => {
      state.pendingDeletes.delete(id);
      if (contact) {
        state.contacts = [...state.contacts, contact].sort(byName);
        if (state._container === owner) renderList({ motion: true });
      }
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}

/**
 * Einen Kontakt am Server loeschen. SCHON GELOESCHT IST EIN ERFOLG (#1909):
 * ein anderes Haushaltsmitglied war schneller. Kontakte haben keine
 * Sichtbarkeit - die 404 heisst nur "gibt es nicht mehr". Alles andere bleibt
 * ein Fehler, und die Zeile kommt zurueck.
 */
async function deleteOnServer(id: number, { keepalive }: { keepalive?: boolean } = {}) {
  try {
    await api.delete(`/contacts/${id}`, { keepalive });
  } catch (err) {
    if (!isAlreadyDeleted(err, 'contacts_contact_not_found')) throw err;
  }
}

/**
 * Viele Kontakte am Server loeschen, in Happen zu CONTACT_DELETE_BATCH (die
 * Grenze des Schemas). Alle Happen gehen im selben Takt raus: beim Verlassen
 * der Seite (`keepalive`) liefe nach dem ersten `await` nichts mehr.
 * Liefert die IDs, die der Server behalten hat (Haushaltsmitglieder).
 */
export async function deleteManyOnServer(ids: number[], { keepalive }: { keepalive?: boolean } = {}): Promise<number[]> {
  const batches: number[][] = [];
  for (let start = 0; start < ids.length; start += CONTACT_DELETE_BATCH) {
    batches.push(ids.slice(start, start + CONTACT_DELETE_BATCH));
  }
  const responses = await Promise.all(batches.map((batch) => api.delete('/contacts', {
    keepalive,
    body: JSON.stringify({ ids: batch }),
  })));
  return responses.flatMap((res: { data?: { kept?: number[] } } | null) => res?.data?.kept ?? []);
}

/** Kontakte, die es nicht mehr gibt, aus dem Stand nehmen - gezeichnet nur auf der Seite, von der die Anfrage kam. */
export function dropGoneContacts(ids: number[], owner: HTMLElement | null) {
  const gone = new Set(ids);
  state.contacts = state.contacts.filter((c) => !gone.has(c.id));
  if (!owner || state._container !== owner) return;
  renderList();
  state._md?.refresh({ repaint: true });
}
