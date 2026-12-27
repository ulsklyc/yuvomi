/**
 * Browser state and orchestration for undoable destructive folder deletion.
 * The module keeps pending removals as an overlay over freshly loaded server
 * data, so leaving and re-entering Documents cannot resurrect a pending row.
 */

interface FolderLike {
  id: number | string;
}

interface DocumentLike {
  id: number | string;
  folder_id?: number | string | null;
}

interface FolderDeleteState {
  folders: FolderLike[];
  allDocuments: DocumentLike[];
  selected: Set<number>;
  folderId: string;
}

interface FolderDeleteOperation {
  folderIds: Set<number>;
  removedFolders: FolderLike[];
  removedDocuments: DocumentLike[];
}

interface PendingFolderDeletes {
  folderOrder: number[];
  documentOrder: number[];
  operations: Set<FolderDeleteOperation>;
}

type FolderDeleteErr = { status?: number; data?: { reason?: string } } | null | undefined;

const pendingByState = new WeakMap<FolderDeleteState, PendingFolderDeletes>();

/**
 * Build an async loader that applies only its newest response. A request that
 * started before a later reconciliation may still resolve last; accepting it
 * would resurrect the older server snapshot in the UI.
 */
export function createLatestResponseApplier(): <T>(request: () => Promise<T>, apply: (result: T) => unknown) => Promise<boolean> {
  let generation = 0;
  return async <T>(request: () => Promise<T>, apply: (result: T) => unknown): Promise<boolean> => {
    const current = ++generation;
    let result;
    try {
      result = await request();
    } catch (err) {
      if (current !== generation) return false;
      throw err;
    }
    if (current !== generation) return false;
    await apply(result);
    return true;
  };
}

/** Map delayed folder-delete conflicts to view-independent UI feedback. */
export function delayedFolderDeleteErrorToast(err: unknown): { key: string; type: 'warning' } | null {
  if ((err as FolderDeleteErr)?.status === 409 && (err as FolderDeleteErr)!.data?.reason === 'FOLDER_CONTENT_CHANGED') {
    return {
      key: 'documents.folderDeleteContentsChangedBeforeCommitToast',
      type: 'warning',
    };
  }
  return null;
}

/**
 * Handle both immediate and delayed folder-delete failures through one
 * executable decision point. An immediate content conflict refreshes the
 * impact dialog; a delayed conflict only reports that nothing was deleted.
 */
export async function handleFolderDeleteFailure({
  err,
  delayed = false,
  translate,
  showToast,
  refreshImpact,
  reportOther,
}: {
  err: unknown;
  delayed?: boolean;
  translate: (key: string) => string;
  showToast?: (message: string, type?: 'default' | 'danger' | 'warning' | 'success' | 'info') => unknown;
  refreshImpact: () => unknown;
  reportOther?: (err: unknown) => void;
}): Promise<void> {
  if ((err as FolderDeleteErr)?.status === 409 && (err as FolderDeleteErr)!.data?.reason === 'FOLDER_CONTENT_CHANGED') {
    if (delayed) {
      const feedback = delayedFolderDeleteErrorToast(err);
      showToast?.(translate(feedback!.key), feedback!.type);
    } else {
      await refreshImpact();
    }
    return;
  }
  if ((err as FolderDeleteErr)?.status === 409 && (err as FolderDeleteErr)!.data?.reason === 'FOLDER_DELETE_IN_PROGRESS') {
    showToast?.(translate('documents.folderDeleteInProgressToast'), 'warning');
    return;
  }
  // The server compares the snapshot first, so a visible document the caller
  // may not delete that arrives after the preview is a 409 above. A 403 is
  // left for the rare case where the right itself changed after a fresh
  // preview (an admin role taken away). Hidden documents never cause it.
  // The server text is English.
  if ((err as FolderDeleteErr)?.status === 403 && (err as FolderDeleteErr)!.data?.reason === 'FOLDER_DOCUMENTS_NOT_MANAGEABLE') {
    showToast?.(translate('documents.folderDeleteNotManageableToast'), 'warning');
    return;
  }
  // Jeder andere Fall geht an die Seite (#1909): sie sagt den Satz der App
  // (der Ordner ist inzwischen weg, der Speicher antwortet nicht) und laedt
  // nach, wo der Stand veraltet ist. Den Text des Servers zeigt hier nichts.
  if (reportOther) {
    reportOther(err);
    return;
  }
  showToast?.(translate('common.unknownError'), 'danger');
}

function pendingState(state: FolderDeleteState): PendingFolderDeletes {
  let pending = pendingByState.get(state);
  if (!pending) {
    pending = {
      folderOrder: state.folders.map(({ id }) => Number(id)),
      documentOrder: state.allDocuments.map(({ id }) => Number(id)),
      operations: new Set(),
    };
    pendingByState.set(state, pending);
  }
  return pending;
}

function mergeInCanonicalOrder<T extends FolderLike>(current: T[], restored: T[], originalOrder: number[]): T[] {
  const currentById = new Map(current.map((item) => [Number(item.id), item]));
  const restoredById = new Map(restored.map((item) => [Number(item.id), item]));
  const merged = [];
  for (const id of originalOrder) {
    const item = currentById.get(id) ?? restoredById.get(id);
    if (item) merged.push(item);
    currentById.delete(id);
  }
  merged.push(...currentById.values());
  return merged;
}

function activeFolderIds(pending: PendingFolderDeletes | undefined): Set<number> {
  const ids = new Set<number>();
  for (const operation of pending?.operations || []) {
    for (const id of operation.folderIds) ids.add(id);
  }
  return ids;
}

/** Apply all pending folder tombstones after an optimistic change or server load. */
export function applyPendingFolderDeleteOverlay(
  state: FolderDeleteState,
  { freshFolders = false, freshDocuments = false }: { freshFolders?: boolean; freshDocuments?: boolean } = {},
): void {
  const pending = pendingByState.get(state);
  if (freshFolders && pending) {
    pending.folderOrder = state.folders.map(({ id }) => Number(id));
    for (const operation of pending.operations) {
      operation.removedFolders = state.folders
        .filter(({ id }) => operation.folderIds.has(Number(id)));
    }
  }
  if (freshDocuments && pending) {
    pending.documentOrder = state.allDocuments.map(({ id }) => Number(id));
    for (const operation of pending.operations) {
      operation.removedDocuments = state.allDocuments
        .filter(({ folder_id }) => operation.folderIds.has(Number(folder_id)));
    }
  }

  const ids = activeFolderIds(pending);
  if (!ids.size) return;
  const hiddenDocuments = new Set(
    state.allDocuments
      .filter(({ folder_id }) => ids.has(Number(folder_id)))
      .map(({ id }) => Number(id)),
  );
  state.folders = state.folders.filter(({ id }) => !ids.has(Number(id)));
  state.allDocuments = state.allDocuments.filter(({ id }) => !hiddenDocuments.has(Number(id)));
  state.selected = new Set([...state.selected].filter((id) => !hiddenDocuments.has(Number(id))));
  if (ids.has(Number(state.folderId))) state.folderId = '';
}

/**
 * Start an optimistic state transition. Undo restores data, but deliberately
 * does not restore selection or navigation: those are user intent and may
 * have changed while the toast was visible.
 */
export function beginOptimisticFolderDelete(state: FolderDeleteState, folderIds: Iterable<number>): { restore: () => boolean; commit: () => boolean } {
  const pending = pendingState(state);
  const ids = new Set([...folderIds].map(Number));
  const operation = {
    folderIds: ids,
    removedFolders: state.folders.filter(({ id }) => ids.has(Number(id))),
    removedDocuments: state.allDocuments.filter(({ folder_id }) => ids.has(Number(folder_id))),
  };
  pending.operations.add(operation);
  applyPendingFolderDeleteOverlay(state);

  let settled = false;
  const finish = () => {
    if (settled) return false;
    settled = true;
    pending.operations.delete(operation);
    return true;
  };

  return {
    restore() {
      if (!finish()) return false;
      state.folders = mergeInCanonicalOrder(
        state.folders,
        operation.removedFolders,
        pending.folderOrder,
      );
      state.allDocuments = mergeInCanonicalOrder(
        state.allDocuments,
        operation.removedDocuments,
        pending.documentOrder,
      );
      applyPendingFolderDeleteOverlay(state);
      if (!pending.operations.size) pendingByState.delete(state);
      return true;
    },
    commit() {
      if (!finish()) return false;
      applyPendingFolderDeleteOverlay(state);
      if (!pending.operations.size) pendingByState.delete(state);
      return true;
    },
  };
}

/**
 * Connect the optimistic state transition to the shared Undo scheduler.
 * Dependencies are arguments so lifecycle, failure and keepalive behavior can
 * be verified without a DOM or network.
 */
export function scheduleFolderDeleteWithUndo<TResult extends { folder_deleted?: boolean } = { folder_deleted?: boolean }>({
  state,
  folderIds,
  message,
  schedule,
  requestDelete,
  isViewActive,
  applyResult,
  handleError,
  handleApplyError = handleError,
  render,
}: {
  state: FolderDeleteState;
  folderIds: Iterable<number>;
  message: string;
  schedule: (options: {
    message: string;
    commit: (context: { keepalive: boolean }) => Promise<void>;
    restore: (err: unknown) => void;
    restoreOnKeepaliveError: boolean;
  }) => void;
  requestDelete: (context: { keepalive: boolean }) => Promise<TResult>;
  isViewActive: () => boolean;
  applyResult: (result: TResult, context: { viewActive: boolean; keepalive: boolean }) => unknown;
  handleError: (err: unknown) => unknown;
  handleApplyError?: (err: unknown) => unknown;
  render: () => void;
}): { restore: () => boolean; commit: () => boolean } {
  const transition = beginOptimisticFolderDelete(state, folderIds);
  render();
  schedule({
    message,
    commit: async ({ keepalive }) => {
      const result = await requestDelete({ keepalive });
      transition.commit();
      const viewActive = isViewActive();
      // A 207 response may mean that some documents were deleted while the
      // folder itself remains. Reconcile that mixed server state even after
      // navigation or pagehide; restoring the optimistic snapshot would
      // resurrect documents that no longer exist.
      if (result?.folder_deleted !== false && (keepalive || !viewActive)) return;
      try {
        await applyResult(result, { viewActive, keepalive });
      } catch (err) {
        await handleApplyError(err);
      }
    },
    restore: (err) => {
      if (!transition.restore()) return;
      if (isViewActive()) render();
      if (err) void handleError(err);
    },
    restoreOnKeepaliveError: true,
  });
  return transition;
}
