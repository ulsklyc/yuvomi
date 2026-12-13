/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { isPermAdmin } from '/permissions.js';
import { mayWritePath } from '/utils/module-access.js';
import { state } from './state.ts';
import type { FamilyDocument } from './types.ts';

/**
 * Darf dieses Konto in die Dokumente schreiben? Regel 1 in
 * utils/module-access.js. Als Funktion, damit jedes Neuzeichnen neu fragt.
 *
 * WAS BEI `read` BLEIBT: Suche, Status-Segment, Kategorie- und Fristen-Chips,
 * Ordnerbaum und Pfad, Sortierung und Ansicht, die Karte mit Ablauf, Ablageort
 * und Sichtbarkeit als ZEICHEN - und Ansehen, Vorschau, Herunterladen und
 * Teilen (das Teilen-Menue des Geraets, kein Serveraufruf). WAS GEHT:
 * Hochladen (FAB, Leerzustand samt Einladungstext), Ordner anlegen,
 * umbenennen, verschieben und loeschen, das Dokument-Menue mit Bearbeiten,
 * Verschieben, Archivieren und Loeschen, der Bearbeiten-Stift im Betrachter
 * und die Mehrfachauswahl, die nur fuer diese Handlungen da ist.
 *
 * KEIN WANDTABLETT: ein Display fuehrt `documents` nicht in seiner Scope-Liste
 * (server/display-scopes.js) und erreicht diese Seite nicht.
 */
export function readOnly(): boolean {
  return !mayWritePath('/documents');
}

/**
 * Darf dieses Konto DIESES Dokument aendern, verschieben, archivieren oder
 * loeschen? Zwei Riegel, wie am Server: das Schreibrecht aufs Modul (der
 * Pfad-Guard) UND die Besitzregel - angelegt hat es die Person selbst, oder sie
 * ist Admin (`canManageDocument()` in server/services/document-access.js, an
 * PUT, PATCH /archive und DELETE von routes/documents/items.ts).
 *
 * Bis #1265 fragte die Oberflaeche keinen der beiden: jedes sichtbare Dokument
 * trug das volle Menue, und Speichern, Archivieren oder Loeschen eines fremden
 * Familien-Dokuments endete mit „Not authorized" - das Loeschen erst nach dem
 * Rueckgaengig-Fenster, wenn die Karte schon weg war.
 *
 * `state.isAdmin` kommt vom Server (`/documents/meta/options`), `isPermAdmin()`
 * aus `/auth/me`; beide meinen dieselbe Rolle, eines genuegt.
 */
export function mayManage(doc: FamilyDocument | null | undefined): boolean {
  if (!doc || readOnly()) return false;
  if (isPermAdmin() || state.isAdmin === true) return true;
  return state.currentUserId != null && Number(doc.created_by) === Number(state.currentUserId);
}
