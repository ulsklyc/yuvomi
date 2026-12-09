/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { t } from '/i18n.js';
import { errorSentence, isGone } from '/utils/friendly-error.js';
import { createLatestResponseApplier } from '/utils/document-folder-delete.js';
import { docState } from './state.ts';

// Das Eingabefeld der Personenauswahl im Dialog (#1705).
export const SUBJECT_INPUT = 'document_subject';

// Warum Teilen fuer ein Dokument nicht geht - je Antwort von fileShareSupport()
// genau EIN Satz, der die zutreffende Ursache nennt (Re-Critique 2026-09-25).
export const SHARE_NOTE_KEYS: Record<string, string> = {
  type: 'documents.shareUnsupportedType',
  insecure: 'documents.shareInsecure',
  browser: 'documents.shareBrowserUnsupported',
};

export const CATEGORIES = ['medical', 'school', 'identity', 'insurance', 'finance', 'home', 'vehicle', 'legal', 'travel', 'pets', 'warranty', 'taxes', 'work', 'other'];

// Jeder Ladeweg in den modulweiten Stand nimmt nur seine JUENGSTE Antwort an.
// Mitglieder und Metadaten gehoeren dazu (#2005): sonst ueberschriebe die spaete
// Antwort einer verlassenen Seite, was die neu betretene schon geladen hat.
export const applyLatestDocumentsResponse = createLatestResponseApplier();
export const applyLatestFoldersResponse = createLatestResponseApplier();
export const applyLatestMembersResponse = createLatestResponseApplier();
export const applyLatestMetaOptionsResponse = createLatestResponseApplier();


export const CATEGORY_ICONS: Record<string, string> = {
  medical: 'heart-pulse',
  school: 'graduation-cap',
  identity: 'badge-check',
  insurance: 'shield-check',
  finance: 'landmark',
  home: 'home',
  vehicle: 'car',
  legal: 'scale',
  travel: 'plane',
  pets: 'paw-print',
  warranty: 'receipt',
  taxes: 'file-spreadsheet',
  work: 'briefcase-business',
  other: 'folder',
};

export function categoryLabels(): Record<string, string> {
  return Object.fromEntries(CATEGORIES.map((category) => [category, t(`documents.category.${category}`)]));
}

/**
 * Eine Pruefung der Seite selbst (leerer Name, keine Datei, zu gross, nicht
 * lesbar): traegt ihren schon uebersetzten Satz. Ein eigener Typ, damit die
 * Fehlerstelle ihn von einer Antwort des Servers unterscheidet, ohne den Text
 * irgendeines Fehlers zu lesen.
 */
export class PageProblem extends Error {
  declare sentence: string;

  constructor(sentence: string) {
    super(sentence);
    this.name = 'PageProblem';
    this.sentence = sentence;
  }
}

/**
 * DER SATZ EINES FEHLERS IN DEN DOKUMENTEN (#1909). Die eigene Pruefung sagt
 * ihren Satz; alles andere sagt den Satz der App (`errorSentence`): den Fall,
 * den der Server mit `reason` nennt, sonst den allgemeinen. Der Text des
 * Servers kommt nie an - bis #1909 stand er hier vorn, auf Englisch, was auch
 * immer die Sprache der App war.
 */
export function errorText(err: unknown): string {
  if (err instanceof PageProblem) return err.sentence;
  return errorSentence(err, 'common.unknownError');
}

/**
 * Zeigt die Seite noch diesen Traeger? Die Navigation in ein anderes Modul
 * leert `_container` nicht, die Variable zeigt dann weiter auf den
 * abgehaengten Traeger. "Derselbe Traeger" allein haelt deshalb nicht: er muss
 * auch noch im DOM haengen (Codex an #2001). Sonst zeichnete ein spaetes
 * Nachladen in eine Seite, die niemand mehr sieht, und zoege den Fokus auf
 * der neuen Seite weg.
 */
export function stillShown(owner: HTMLElement | null | undefined): boolean {
  return Boolean(owner) && docState._container === owner && owner!.isConnected === true;
}

export const isSelectedFolderGone = (err: unknown): boolean => isGone(err) && (err as { data: { reason?: string } }).data.reason === 'documents_selected_folder_not_found';

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new PageProblem(t('documents.fileReadError')));
    reader.readAsDataURL(file);
  });
}

export function formatFileSize(bytes: number | null | undefined): string {
  // Fehlende/unbekannte Größe (z. B. DMS-verknüpfte Dokumente) → „—" statt „0 KB",
  // das wie ein leeres Dokument aussähe.
  if (bytes == null) return '-';
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
