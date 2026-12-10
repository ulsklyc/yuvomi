/**
 * Types of the documents page: the rows the documents API answers with and the page state.
 * Rows follow the response schemas in server/openapi/schemas/documents.ts (FamilyDocument,
 * DocumentOptionsResponse, DmsAccount) plus the folder rows of /documents/folders.
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import type { mountPaperlessFolders } from '/components/paperless-folders.js';
import type { Markup } from '/utils/lit-draw.ts';
import type { createDocumentThumbs } from '/utils/document-thumbs.js';
import type { wirePageSearch } from '/utils/page-search.js';
import type { wireTablist } from '/utils/tablist.js';

type DocumentStatus = 'active' | 'archived';
type DocumentVisibility = 'family' | 'private' | 'restricted';
export type SortDirection = 'asc' | 'desc';

/** A family document (FamilyDocument). */
export interface FamilyDocument {
  id: number;
  name: string;
  description?: string | null;
  category?: string | null;
  status: DocumentStatus | string;
  visibility: DocumentVisibility | string;
  original_name?: string | null;
  mime_type?: string | null;
  file_size?: number | null;
  storage_provider?: string;
  storage_backend?: string;
  storage_key?: string | null;
  dms_account_id?: number | null;
  dms_provider?: string | null;
  external_url?: string | null;
  folder_id?: number | null;
  folder_name?: string | null;
  created_by?: number;
  creator_name?: string | null;
  creator_color?: string | null;
  allowed_member_ids: number[];
  subject_user_id?: number | null;
  subject_name?: string | null;
  subject_color?: string | null;
  expires_at?: string | null;
  expiry_reminder_days?: number | null;
  created_at?: string;
  updated_at?: string;
}

/** A folder as /documents/folders lists it. */
export interface DocumentFolder {
  id: number;
  name: string;
  parent_id?: number | null;
}

/** A household member (/family/members) or an account of the directory (/auth/users). */
export interface DocumentMember {
  id: number;
  display_name: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/** A DMS account the meta options name. */
export interface DmsAccount {
  id: number;
  name: string;
  provider: string;
}

/** The hits of the empty search in the OTHER status view (probeOtherStatusSearch). */
interface OtherStatusHits {
  status: string;
  query: string;
  count: number;
}

/** The data and filter state of the page (`state` in state.ts). */
export interface DocumentsPageState {
  isAdmin: boolean;
  allDocuments: FamilyDocument[];
  documents: FamilyDocument[];
  otherStatusHits: OtherStatusHits | null;
  folders: DocumentFolder[];
  members: DocumentMember[];
  directory?: DocumentMember[];
  currentUserId: number | null;
  dmsAccounts: DmsAccount[];
  activeUploadBackend: string;
  maxFileSize?: number;
  allowedMimeTypes?: string[];
  view: string;
  sort: string;
  sortDirection: SortDirection;
  status: string;
  category: string;
  expiringSoon: boolean;
  personId: number | '';
  folderId: string;
  query: string;
  queryText: string;
  selectMode: boolean;
  selected: Set<number>;
  expanded: Set<number>;
}

/** An open context popover (context-menu.ts). */
interface ContextMenuHandle {
  el: HTMLElement;
  anchorBtn: HTMLElement;
}

/** The module variables of the page that more than one part reads or writes (`docState`). */
export interface DocumentsPageVars {
  _paperlessFolders: Awaited<ReturnType<typeof mountPaperlessFolders>> | null;
  _container: HTMLElement | null;
  _built: HTMLElement | null;
  _search: ReturnType<typeof wirePageSearch> | null;
  _statusTablist: ReturnType<typeof wireTablist> | null;
  _pageController: AbortController | null;
  _thumbs: ReturnType<typeof createDocumentThumbs> | null;
  _thumbObserver: IntersectionObserver | null;
  otherStatusProbe: number;
  _contextMenu: ContextMenuHandle | null;
}

/** The calls from a lower part up into a higher one; index.ts installs them (`docHooks`). */
export interface DocumentsHooks {
  archiveSelected: (() => Promise<void>) | null;
  clearSearch: (() => void) | null;
  enterSelectMode: (() => void) | null;
  moveSelected: (() => Promise<void>) | null;
  openDmsLinkModal: (() => void) | null;
  openDocumentModal: ((doc?: FamilyDocument | null) => void) | null;
  openFolderModal: ((options?: { parentId?: number | null }) => void) | null;
  renderViewerFallback: ((doc: FamilyDocument, options: { hint: string; icon?: string; alert?: boolean }) => Markup) | null;
  resetFilters: (() => void) | null;
  syncToolsMenu: (() => void) | null;
  toggleSelectAll: (() => void) | null;
  updateSelectUI: (() => void) | null;
}
