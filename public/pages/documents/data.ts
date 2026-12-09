/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import { maxUploadBytes } from '/utils/upload-limit.js';
import { applyPendingFolderDeleteOverlay } from '/utils/document-folder-delete.js';
import {
  applyLatestMembersResponse,
  applyLatestDocumentsResponse,
  applyLatestFoldersResponse,
  applyLatestMetaOptionsResponse,
} from './common.ts';
import { applyFilters } from './filters.ts';
import { state } from './state.ts';
import type { DmsAccount, DocumentFolder, DocumentMember, FamilyDocument } from './types.ts';

/** The answer of /documents/meta/options (DocumentOptionsResponse). */
interface DocumentOptions {
  dms_accounts?: DmsAccount[];
  active_upload_backend?: string;
  is_admin?: boolean;
  max_file_size?: number;
  allowed_mime_types?: string[];
}

/**
 * Die Freigabe-Auswahl zeigt Haushaltsmitglieder (#1207); die Namen bestehender
 * Freigaben kommen aus dem Kontenverzeichnis - auch Hauspersonal oder ein Gast
 * kann eine haben. Bewusst ohne Fallback auf eine leere Liste: ohne Verzeichnis
 * fehlte das Kaestchen einer bestehenden Freigabe, und Speichern entzoege sie.
 */
export async function loadMembers(): Promise<boolean> {
  return applyLatestMembersResponse(
    () => Promise.all([api.get('/family/members'), api.get('/auth/users')]),
    ([members, directory]: [{ data?: DocumentMember[] }, { data?: DocumentMember[] }]) => {
      state.members = members.data || [];
      state.directory = directory.data || [];
    },
  );
}

// Nur der Status wird serverseitig gefiltert: Kategorie und Ordner sind
// Facetten über demselben Datensatz und brauchen dessen Gesamtheit, um ehrliche
// Trefferzahlen zeigen zu können. Nebeneffekt: Kategorie-Klicks sind sofort.
export async function loadDocuments(): Promise<boolean> {
  return applyLatestDocumentsResponse(
    () => api.get(`/documents?status=${encodeURIComponent(state.status)}`),
    (res: { data?: FamilyDocument[] }) => {
      state.allDocuments = res.data || [];
      applyPendingFolderDeleteOverlay(state, { freshDocuments: true });
      applyFilters();
    },
  );
}

export async function loadFolders(): Promise<boolean> {
  return applyLatestFoldersResponse(
    () => api.get('/documents/folders'),
    (res: { data?: DocumentFolder[] }) => {
      state.folders = res.data || [];
      applyPendingFolderDeleteOverlay(state, { freshFolders: true });
    },
  );
}

export async function loadMetaOptions(): Promise<boolean | undefined> {
  try {
    return await applyLatestMetaOptionsResponse(() => api.get('/documents/meta/options'), (res: { data?: DocumentOptions }) => {
      state.dmsAccounts = res.data?.dms_accounts || [];
      state.activeUploadBackend = res.data?.active_upload_backend || 'local';
      state.isAdmin = res.data?.is_admin === true;
      // Grenzwerte vom Server übernehmen, statt sie im Client zu duplizieren -
      // sonst driften Hinweistext und tatsächliche Annahme auseinander.
      state.maxFileSize = Number(res.data?.max_file_size) || maxUploadBytes();
      state.allowedMimeTypes = Array.isArray(res.data?.allowed_mime_types) ? res.data.allowed_mime_types : [];
    });
  } catch {
    // Hier kommt nur die juengste Anfrage an: eine ueberholte scheitert still.
    state.dmsAccounts = [];
    state.activeUploadBackend = 'local';
    state.isAdmin = false;
    state.maxFileSize = maxUploadBytes();
    state.allowedMimeTypes = [];
  }
}
