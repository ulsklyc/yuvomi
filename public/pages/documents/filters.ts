/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { getLocale } from '/i18n.js';
import { subtreeIds } from '/shared/folder-tree.js';
import { dateStatus } from '/utils/date-status.js';
import { documentExpiryStatus } from '/shared/document-expiry.js';
import { matchesDocumentQuery, sortDocuments as sortDocumentList } from '/utils/document-facets.js';
import { state } from './state.ts';

export function matchesCategory(doc) {
  return !state.category || doc.category === state.category;
}

export function matchesFolder(doc) {
  if (state.folderId === '__none') return !doc.folder_id;
  if (!state.folderId) return true;
  /* AUCH DIE UNTERORDNER (#785) - dieselbe Regel wie im Server, sonst zeigen
   * die Zaehler links und die Liste rechts verschiedene Mengen. Der Filter
   * hier ist die Facette (er laeuft ueber `state.allDocuments`, ohne
   * Roundtrip); die Abfrage dort ist die Grenze. Beide muessen dasselbe
   * beantworten. */
  return doc.folder_id != null && folderSubtree(Number(state.folderId)).has(doc.folder_id);
}

/** Laeuft der Ablauf bald ab oder ist er schon vorbei? Kein Ablaufdatum heisst nein. */
export function isExpiringOrOverdue(doc) {
  const status = expiryStatusOf(doc);
  return !!status && status.state !== 'valid';
}

/** Der Ablauf-Status mit dem Vorlauf dieses Dokuments: ein Tag fuer Chip, Filter, Erinnerung und Kachel. */
export function expiryStatusOf(doc) {
  return documentExpiryStatus(dateStatus(doc.expires_at), doc);
}

export function matchesPerson(doc) {
  return !state.personId || doc.subject_user_id === state.personId;
}

function matchesExpiringSoon(doc) {
  return !state.expiringSoon || isExpiringOrOverdue(doc);
}

export function expiringCount() {
  return state.allDocuments.filter((doc) => matchesCategory(doc) && matchesFolder(doc) && matchesPerson(doc)
    && matchesDocumentQuery(doc, state.query) && isExpiringOrOverdue(doc)).length;
}

function sortDocuments(docs) {
  return sortDocumentList(docs, { sort: state.sort, direction: state.sortDirection, locale: getLocale() });
}

export function applyFilters() {
  state.documents = sortDocuments(
    state.allDocuments.filter((doc) => matchesCategory(doc) && matchesFolder(doc) && matchesPerson(doc) && matchesExpiringSoon(doc)),
  );
}

/** Dieser Ordner und alles darunter - dieselbe Regel wie im Server. */
export function folderSubtree(folderId) {
  return subtreeIds(state.folders, folderId);
}
