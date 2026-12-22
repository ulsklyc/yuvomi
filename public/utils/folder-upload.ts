/**
 * Module: Document folder upload
 * Purpose: Turn a browser directory selection into deterministic folder and
 *          document operations without coupling the rules to modal DOM code.
 */

import { folderPath, MAX_FOLDER_DEPTH } from '../shared/folder-tree.ts';

type FolderUploadFile = {
  name?: string | null;
  size?: number;
  type?: string | null;
  webkitRelativePath?: string | null;
};
type DirectoryUploadProbe = {
  hasWebkitDirectory?: boolean;
  platform?: string;
  userAgent?: string;
  maxTouchPoints?: number;
};
type FolderUploadOutcome = {
  heading: 'cancelled' | 'completedWithErrors' | 'completed';
  toast: 'cancelled' | 'completedWithErrors' | 'uploadedToast';
  tone: 'warning' | 'success';
};
// The run result as executeFolderUpload returns it; only cancelled and failed decide the outcome.
type FolderUploadOutcomeInput = { cancelled?: boolean; failed?: unknown[] | null; uploaded?: unknown[] };
type FolderUploadFolder = { id: number; name: string; parent_id?: number | null };
type FolderUploadDocument = { folder_id?: number | null; original_name?: string | null };
type FolderOverrides = Record<string, string> | Map<string, string>;
type FolderUploadOptions = {
  targetFolderId?: number | null;
  folders?: FolderUploadFolder[];
  documents?: FolderUploadDocument[];
  maxFileSize?: number;
  allowedMimeTypes?: string[];
  timestamp?: string;
  folderDefault?: string;
  fileDefault?: string;
  folderOverrides?: FolderOverrides;
};
type PlannedFile = {
  id: string;
  file: FolderUploadFile;
  relativePath: string;
  directoryKey?: string;
  targetRef: string;
  originalName: string;
  uploadOriginalName: string;
  uploadName: string;
  action: 'upload' | 'reject' | 'skip';
  reason: string | null;
  conflict?: boolean;
  resolution?: string | null;
};
type PlannedFolder = {
  key: string;
  sourceName: string;
  name: string;
  parentRef: string;
  targetRef: string;
  action: 'reuse' | 'create';
  targetId: number | null;
  conflict: boolean;
  resolution: string | null;
};
type FolderUploadItemRef = { relativePath?: string; key?: string; name?: string };
type FolderUploadPlanFolderLike = {
  key?: string;
  name?: string;
  action?: string;
  resolution?: string | null;
  sourceName?: string;
  parentRef?: string;
  targetRef?: string;
  targetId?: number | null;
  conflict?: boolean;
};
type FolderUploadPlanFileLike = {
  id?: string;
  file?: FolderUploadFile;
  relativePath?: string;
  directoryKey?: string;
  targetRef?: string;
  originalName?: string;
  uploadOriginalName?: string;
  uploadName?: string;
  action?: string;
  reason?: string | null;
  conflict?: boolean;
  resolution?: string | null;
};
type FolderUploadPlanLike = {
  folders?: FolderUploadPlanFolderLike[] | null;
  files?: FolderUploadPlanFileLike[] | null;
};
type RateLimitOptions = {
  maxRetries?: number;
  shouldCancel?: () => boolean;
  waitForRetry?: (delayMs: number, shouldCancel: () => boolean) => Promise<boolean>;
};
type FolderUploadProgressEvent = {
  phase: string;
  status: string;
  item: FolderUploadItemRef;
  reason?: string;
  id?: number;
  result?: unknown;
};
type ExecuteFolderUploadOptions = {
  createFolder?: (args: { name: string; parentId: number | null; source: unknown }) => Promise<unknown>;
  uploadFile?: (args: { file: File; folderId: number | null; name: string; originalName: string; source: unknown }) => Promise<unknown>;
  onProgress?: (event: FolderUploadProgressEvent) => void;
  shouldCancel?: () => boolean;
  waitForRetry?: (delayMs: number, shouldCancel: () => boolean) => Promise<boolean>;
  maxRateLimitRetries?: number;
  isFolderGone?: (error: unknown) => boolean;
};
type FolderUploadFailure = {
  kind: 'folder' | 'file';
  item: FolderUploadItemRef;
  reason: string;
  error?: unknown;
};
type ExecuteFolderUploadResult = {
  createdFolders: unknown[];
  uploaded: unknown[];
  skipped: FolderUploadPlanFileLike[];
  rejected: FolderUploadPlanFileLike[];
  failed: FolderUploadFailure[];
  cancelled: boolean;
  folderGone?: { ref: string; error: unknown };
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

export function formatFolderUploadTimestamp(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}-${pad2(date.getMinutes())}`;
}

function comparableFileName(value: string | null | undefined): string {
  return String(value || '').normalize('NFC').toLocaleLowerCase('en-US');
}

function serverFolderName(value: string | null | undefined): string {
  return String(value || '').trim().normalize('NFC');
}

/**
 * Return whether the browser exposes a directory picker we can safely offer.
 *
 * The DOM probe belongs to the Documents page. Keeping this decision pure
 * makes the conservative iOS/iPadOS guard executable in Node as well.
 */
export function supportsDirectoryUpload({
  hasWebkitDirectory = false,
  platform = '',
  userAgent = '',
  maxTouchPoints = 0,
}: DirectoryUploadProbe = {}): boolean {
  if (!hasWebkitDirectory) return false;
  const device = `${platform} ${userAgent}`;
  const isIOS = /iPad|iPhone|iPod|iOS/i.test(device)
    || (platform === 'MacIntel' && Number(maxTouchPoints) > 1);
  return !isIOS;
}

/**
 * Classify a completed executor result without treating partial work as a
 * successful upload. The page owns the localized copy for these keys.
 */
export function folderUploadOutcome(result: FolderUploadOutcomeInput = {}): FolderUploadOutcome {
  if (result.cancelled) return { heading: 'cancelled', toast: 'cancelled', tone: 'warning' };
  if ((result.failed || []).length) {
    return { heading: 'completedWithErrors', toast: 'completedWithErrors', tone: 'warning' };
  }
  return { heading: 'completed', toast: 'uploadedToast', tone: 'success' };
}

/**
 * Der Code eines gescheiterten Schritts, nie der Text des Fehlers (#1909): der
 * traegt den Satz des Servers oder eine Entwicklermeldung. Den Satz sagt die
 * Seite aus dem `error`, der neben dem Code mitreist.
 */
function failureReason(error: unknown): string {
  return (error as { status?: number } | null | undefined)?.status === 429 ? 'rate-limited' : 'request-failed';
}

function refForFolderId(value: unknown): string {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? `id:${id}` : 'root';
}

function fitName(base: string, suffix: string, limit = 200): string {
  return `${base.slice(0, Math.max(1, limit - suffix.length))}${suffix}`;
}

function uniqueTimestampedFolderName(name: string, timestamp: string, occupiedNames: Iterable<string | null | undefined> | null | undefined): string {
  const occupied = new Set(Array.from(occupiedNames || [], serverFolderName));
  const dated = fitName(String(name), ` - ${timestamp}`);
  if (!occupied.has(serverFolderName(dated))) return dated;
  for (let copy = 2; copy < 10_000; copy += 1) {
    const candidate = fitName(String(name), ` - ${timestamp} (${copy})`);
    if (!occupied.has(serverFolderName(candidate))) return candidate;
  }
  throw new Error('Unable to create a unique upload name.');
}

function splitExtension(name: string | null | undefined): { base: string; extension: string } {
  const value = String(name || '');
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return { base: value, extension: '' };
  return { base: value.slice(0, dot), extension: value.slice(dot) };
}

function uniqueTimestampedFileName(name: string, timestamp: string, occupiedNames: Iterable<string | null | undefined> | null | undefined): string {
  const { base, extension } = splitExtension(name);
  const occupied = new Set(Array.from(occupiedNames || [], comparableFileName));
  const dated = fitName(base, ` - ${timestamp}${extension}`);
  if (!occupied.has(comparableFileName(dated))) return dated;
  for (let copy = 2; copy < 10_000; copy += 1) {
    const candidate = fitName(base, ` - ${timestamp} (${copy})${extension}`);
    if (!occupied.has(comparableFileName(candidate))) return candidate;
  }
  throw new Error('Unable to create a unique upload filename.');
}

function overrideChoice(overrides: FolderOverrides | null | undefined, key: string, fallback: string): string {
  if (overrides instanceof Map) return overrides.get(key) || fallback;
  if (overrides && Object.hasOwn(overrides, key)) return overrides[key] || fallback;
  return fallback;
}

/**
 * Build the first, conflict-free shape of a directory upload.
 *
 * The first path component is the local directory the user selected. It is
 * preserved as the first Yuvomi folder so the uploaded tree matches the tree
 * the user picked.
 *
 * @param inputFiles
 * @param options
 */
export function buildFolderUploadPlan(inputFiles: ArrayLike<FolderUploadFile>, options: FolderUploadOptions = {}) {
  const files = Array.from(inputFiles || []);
  const targetId = Number(options.targetFolderId);
  const baseRef = Number.isInteger(targetId) && targetId > 0 ? `id:${targetId}` : 'root';
  const targetDepth = baseRef === 'root' ? 0 : folderPath(options.folders || [], targetId).length;
  const timestamp = options.timestamp || formatFolderUploadTimestamp();
  const firstRelativePath = files.find((file) => String(file?.webkitRelativePath || '').includes('/'))
    ?.webkitRelativePath;
  const rootName = serverFolderName(String(firstRelativePath || '').split('/')[0]);
  const folderKeys = new Set<string>();
  const allowedMimeTypes = new Set(
    Array.from(options.allowedMimeTypes || [], (mime) => String(mime).split(';')[0].trim().toLowerCase()),
  );

  const plannedFiles: PlannedFile[] = files.map((file): PlannedFile => {
    const rawPath = String(file?.webkitRelativePath || '');
    const parts = rawPath.split('/');
    const reject = (reason: string): PlannedFile => {
      return {
        id: rawPath || String(file?.name || ''),
        file,
        relativePath: rawPath || String(file?.name || ''),
        targetRef: baseRef,
        originalName: file?.name || '',
        uploadOriginalName: file?.name || '',
        uploadName: String(file?.name || '').replace(/\.[^.]+$/, ''),
        action: 'reject',
        reason,
      };
    };
    if (!rawPath) return reject('missing-relative-path');
    if (rawPath.includes('\\') || rawPath.startsWith('/') || parts.length < 2) return reject('unsafe-path');
    if (parts.some((part) => part === '' || part === '.' || part === '..')) return reject('unsafe-path');
    const rawFolderParts = parts.slice(0, -1);
    const folderParts = rawFolderParts.map(serverFolderName);
    if (folderParts.some((part) => !part)) return reject('unsafe-path');
    const originalName = String(file?.name || '').trim();
    const uploadName = originalName.replace(/\.[^.]+$/, '').trim();
    if (!originalName || !uploadName || !serverFolderName(parts.at(-1))) return reject('unsafe-path');
    if (folderParts.some((part) => part.length > 200)) return reject('name-too-long');
    if (targetDepth + folderParts.length > MAX_FOLDER_DEPTH) return reject('too-deep');
    for (let depth = 1; depth <= folderParts.length; depth += 1) {
      folderKeys.add(folderParts.slice(0, depth).join('/'));
    }
    if (originalName.length > 200) return reject('name-too-long');
    if (!Number.isFinite(Number(file?.size)) || Number(file.size) <= 0) return reject('empty-file');
    const mime = String(file?.type || '').split(';')[0].trim().toLowerCase();
    if (!mime || !allowedMimeTypes.has(mime)) return reject('unsupported-type');
    const maxFileSize = Number(options.maxFileSize);
    if (Number.isFinite(maxFileSize) && maxFileSize > 0 && Number(file.size) > maxFileSize) {
      return reject('too-large');
    }
    const directoryKey = folderParts.join('/');
    return {
      id: rawPath,
      file,
      relativePath: [...folderParts, originalName].join('/'),
      directoryKey,
      targetRef: directoryKey ? `plan:${directoryKey}` : baseRef,
      originalName,
      uploadOriginalName: originalName,
      uploadName,
      action: 'upload',
      reason: null,
    };
  });

  const existingChildren = new Map<string, FolderUploadFolder[]>();
  for (const folder of options.folders || []) {
    const ref = refForFolderId(folder.parent_id);
    if (!existingChildren.has(ref)) existingChildren.set(ref, []);
    existingChildren.get(ref)!.push(folder);
  }
  const occupiedFolderNames = new Map<string, Set<string>>(
    [...existingChildren].map(([ref, children]): [string, Set<string>] => [ref, new Set<string>(children.map((folder) => folder.name))]),
  );

  const folders: PlannedFolder[] = [];
  const resolvedFolderRefs = new Map<string, string>();
  const folderConflicts: PlannedFolder[] = [];
  const sortedFolderKeys = [...folderKeys]
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));

  for (const key of sortedFolderKeys) {
    const parts = key.split('/');
    const parentKey = parts.slice(0, -1).join('/');
    const sourceName = parts.at(-1) as string;
    const parentRef = parentKey ? resolvedFolderRefs.get(parentKey)! : baseRef;
    const existing = (existingChildren.get(parentRef) || [])
      .find((folder) => serverFolderName(folder.name) === sourceName);
    const resolution = existing
      ? overrideChoice(options.folderOverrides, key, options.folderDefault || 'merge')
      : null;
    const occupied = occupiedFolderNames.get(parentRef) || new Set<string>();
    const resolvedName = existing && resolution === 'duplicate'
      ? uniqueTimestampedFolderName(sourceName, timestamp, occupied)
      : sourceName;
    const item: PlannedFolder = existing && resolution === 'merge'
      ? {
        key,
        sourceName,
        name: existing.name,
        parentRef,
        targetRef: `id:${existing.id}`,
        action: 'reuse',
        targetId: existing.id,
        conflict: true,
        resolution: 'merge',
      }
      : {
        key,
        sourceName,
        name: resolvedName,
        parentRef,
        targetRef: `plan:${key}`,
        action: 'create',
        targetId: null,
        conflict: Boolean(existing),
        resolution,
      };
    folders.push(item);
    if (item.action === 'create') {
      if (!occupiedFolderNames.has(parentRef)) occupiedFolderNames.set(parentRef, occupied);
      occupied.add(item.name);
    }
    resolvedFolderRefs.set(key, item.targetRef);
    if (item.conflict) folderConflicts.push(item);
  }

  for (const item of plannedFiles) {
    if (item.action !== 'upload') continue;
    item.targetRef = item.directoryKey ? resolvedFolderRefs.get(item.directoryKey)! : baseRef;
  }

  const occupiedFileNames = new Map<string, Set<string | null | undefined>>();
  for (const document of options.documents || []) {
    const ref = refForFolderId(document.folder_id);
    if (!occupiedFileNames.has(ref)) occupiedFileNames.set(ref, new Set<string | null | undefined>());
    occupiedFileNames.get(ref)!.add(document.original_name);
  }

  const fileConflicts: PlannedFile[] = [];
  for (const item of plannedFiles) {
    item.conflict = false;
    item.resolution = null;
    if (item.action !== 'upload') continue;
    const occupied = occupiedFileNames.get(item.targetRef) || new Set<string | null | undefined>();
    const conflicts = [...occupied].some(
      (name) => comparableFileName(name) === comparableFileName(item.uploadOriginalName),
    );
    if (conflicts) {
      item.conflict = true;
      item.resolution = options.fileDefault || 'skip';
      if (item.resolution === 'skip') {
        item.action = 'skip';
      } else {
        item.uploadOriginalName = uniqueTimestampedFileName(
          item.originalName,
          timestamp,
          occupied,
        );
        item.uploadName = splitExtension(item.uploadOriginalName).base;
        occupied.add(item.uploadOriginalName);
      }
      fileConflicts.push(item);
    } else {
      occupied.add(item.uploadOriginalName);
    }
    if (!occupiedFileNames.has(item.targetRef)) occupiedFileNames.set(item.targetRef, occupied);
  }

  const rejected = plannedFiles.filter((file) => file.action === 'reject');
  const uploading = plannedFiles.filter((file) => file.action === 'upload');
  const skipped = plannedFiles.filter((file) => file.action === 'skip');

  return {
    rootName,
    folders,
    files: plannedFiles,
    folderConflicts,
    fileConflicts,
    rejected,
    counts: {
      total: files.length,
      upload: uploading.length,
      skipped: skipped.length,
      rejected: rejected.length,
      createFolders: folders.filter((folder) => folder.action === 'create').length,
      reuseFolders: folders.filter((folder) => folder.action === 'reuse').length,
    },
  };
}

function existingIdFromRef(ref: string | null | undefined): number | null | undefined {
  if (ref === 'root') return null;
  if (!String(ref).startsWith('id:')) return undefined;
  const id = Number(String(ref).slice(3));
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

const RATE_LIMIT_CANCELLED = Symbol('rate-limit-cancelled');

function retryAfterDelayMs(error: unknown, retryIndex: number): number {
  const raw = String((error as { retryAfter?: string | number } | null | undefined)?.retryAfter ?? '').trim();
  if (raw) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1_000, 60_000);
    const timestamp = Date.parse(raw);
    if (Number.isFinite(timestamp)) return Math.min(Math.max(0, timestamp - Date.now()), 60_000);
  }
  return Math.min(1_000 * (2 ** retryIndex), 10_000);
}

async function cancellableRetryWait(delayMs: number, shouldCancel: () => boolean): Promise<boolean> {
  const deadline = Date.now() + delayMs;
  while (Date.now() < deadline) {
    if (shouldCancel()) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, deadline - Date.now())));
  }
  return !shouldCancel();
}

/**
 * @template T
 * @param operation
 * @param [options]
 */
export async function runRateLimitedOperation<T>(operation: () => Promise<T>, {
  maxRetries = 3,
  shouldCancel = () => false,
  waitForRetry = cancellableRetryWait,
}: RateLimitOptions = {}): Promise<T> {
  const retryLimit = Math.max(0, Math.floor(Number(maxRetries) || 0));
  let retries = 0;
  while (true) {
    if (shouldCancel()) throw RATE_LIMIT_CANCELLED;
    try {
      return await operation();
    } catch (error) {
      if ((error as { status?: number } | null | undefined)?.status !== 429 || retries >= retryLimit) throw error;
      const waited = await waitForRetry(retryAfterDelayMs(error, retries), shouldCancel);
      if (waited === false || shouldCancel()) throw RATE_LIMIT_CANCELLED;
      retries += 1;
    }
  }
}

/**
 * Execute one resolved upload plan without parallel reads or writes.
 *
 * Callbacks are injected so the planner remains usable in Node tests and the
 * Documents page remains the only owner of API and FileReader details.
 *
 * `isFolderGone(error)` names the answer "this folder no longer exists"
 * (#1995). That is one outcome of the whole upload, not a failure per entry:
 * the plan is stale from then on, so the executor stops at the first such
 * answer and reports `folderGone: { ref, error }`, where `ref` is the plan
 * reference of the folder that vanished (`id:<n>` for the chosen target or a
 * merged folder, `plan:<key>` for one this upload created).
 *
 * @param plan - the result of buildFolderUploadPlan
 * @param [options]
 */
export async function executeFolderUploadPlan(plan: FolderUploadPlanLike, {
  createFolder,
  uploadFile,
  onProgress = () => {},
  shouldCancel = () => false,
  waitForRetry = cancellableRetryWait,
  maxRateLimitRetries = 3,
  isFolderGone = () => false,
}: ExecuteFolderUploadOptions = {}): Promise<ExecuteFolderUploadResult> {
  const retryOptions: RateLimitOptions = {
    maxRetries: Math.max(0, Math.floor(Number(maxRateLimitRetries) || 0)),
    shouldCancel,
    waitForRetry,
  };
  const result: ExecuteFolderUploadResult = {
    createdFolders: [],
    uploaded: [],
    skipped: (plan.files || []).filter((item) => item.action === 'skip'),
    rejected: (plan.files || []).filter((item) => item.action === 'reject'),
    failed: [],
    cancelled: false,
  };
  const resolvedIds = new Map<string | undefined, number | null | undefined>([['root', null]]);
  const failedRefs = new Set<string | undefined>();

  for (const folder of plan.folders || []) {
    if (shouldCancel()) {
      result.cancelled = true;
      return result;
    }
    if (folder.action === 'reuse') {
      resolvedIds.set(folder.targetRef, folder.targetId);
      continue;
    }
    const parentId = resolvedIds.has(folder.parentRef)
      ? resolvedIds.get(folder.parentRef)
      : existingIdFromRef(folder.parentRef);
    if (failedRefs.has(folder.parentRef) || parentId === undefined) {
      failedRefs.add(folder.targetRef);
      result.failed.push({ kind: 'folder', item: folder, reason: 'parent-failed' });
      onProgress({ phase: 'folder', status: 'failed', item: folder, reason: 'parent-failed' });
      continue;
    }
    onProgress({ phase: 'folder', status: 'started', item: folder });
    try {
      const created = await runRateLimitedOperation(
        () => createFolder!({ name: folder.name!, parentId, source: folder }),
        retryOptions,
      );
      const createdId = Number((created as { id?: number } | null | undefined)?.id ?? created);
      if (!Number.isInteger(createdId) || createdId <= 0) throw new Error('Folder creation returned no id.');
      resolvedIds.set(folder.targetRef, createdId);
      result.createdFolders.push({ ...folder, id: createdId });
      onProgress({ phase: 'folder', status: 'succeeded', item: folder, id: createdId });
    } catch (error) {
      if (error === RATE_LIMIT_CANCELLED) {
        result.cancelled = true;
        return result;
      }
      if (isFolderGone(error)) {
        result.folderGone = { ref: folder.parentRef!, error };
        return result;
      }
      failedRefs.add(folder.targetRef);
      const reason = failureReason(error);
      result.failed.push({ kind: 'folder', item: folder, reason, error });
      onProgress({ phase: 'folder', status: 'failed', item: folder, reason });
    }
  }

  for (const item of plan.files || []) {
    if (shouldCancel()) {
      result.cancelled = true;
      return result;
    }
    if (item.action !== 'upload') continue;
    const folderId = resolvedIds.has(item.targetRef)
      ? resolvedIds.get(item.targetRef)
      : existingIdFromRef(item.targetRef);
    if (failedRefs.has(item.targetRef) || folderId === undefined) {
      result.failed.push({ kind: 'file', item, reason: 'parent-failed' });
      onProgress({ phase: 'file', status: 'failed', item, reason: 'parent-failed' });
      continue;
    }
    onProgress({ phase: 'file', status: 'started', item });
    try {
      const uploaded = await runRateLimitedOperation(
        () => uploadFile!({
          file: item.file as File,
          folderId,
          name: item.uploadName!,
          originalName: item.uploadOriginalName!,
          source: item,
        }),
        retryOptions,
      );
      result.uploaded.push({ ...item, result: uploaded });
      onProgress({ phase: 'file', status: 'succeeded', item, result: uploaded });
    } catch (error) {
      if (error === RATE_LIMIT_CANCELLED) {
        result.cancelled = true;
        return result;
      }
      if (isFolderGone(error)) {
        result.folderGone = { ref: item.targetRef!, error };
        return result;
      }
      const reason = failureReason(error);
      result.failed.push({ kind: 'file', item, reason, error });
      onProgress({ phase: 'file', status: 'failed', item, reason });
    }
  }

  return result;
}
