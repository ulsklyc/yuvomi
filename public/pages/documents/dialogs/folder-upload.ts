/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import { closeModal } from '/components/modal.js';
import { t, getLocale } from '/i18n.js';
import { esc } from '/utils/html.js';
import { maxUploadBytes } from '/utils/upload-limit.js';
import { showToast } from '/utils/toast-show.js';
import {
  buildFolderUploadPlan,
  executeFolderUploadPlan,
  formatFolderUploadTimestamp,
  folderUploadOutcome,
  runRateLimitedOperation,
  supportsDirectoryUpload,
} from '/utils/folder-upload.js';
import { docState, state } from '../state.ts';
import { errorText, stillShown, PageProblem, readFileAsDataUrl, isSelectedFolderGone } from '../common.ts';
import { loadFolders, loadDocuments } from '../data.ts';
import { offerCurrentFolders } from '../errors.ts';
import { renderAll } from '../views/frame.ts';
import type { FamilyDocument } from '../types.ts';

/** A folder of the plan (utils/folder-upload.js, buildFolderUploadPlan). */
interface FolderUploadPlanFolder {
  key: string;
  name: string;
  action: string;
  resolution: string | null;
}

/** A file of the plan (utils/folder-upload.js, buildFolderUploadPlan). */
interface FolderUploadPlanFile {
  relativePath: string;
  uploadOriginalName: string;
  action: string;
  reason: string | null;
  resolution?: string | null;
}

/** The plan of a folder upload as buildFolderUploadPlan returns it. */
interface FolderUploadPlan {
  rootName: string;
  folders: FolderUploadPlanFolder[];
  files: FolderUploadPlanFile[];
  folderConflicts: FolderUploadPlanFolder[];
  fileConflicts: FolderUploadPlanFile[];
  rejected: FolderUploadPlanFile[];
  counts: { upload: number; createFolders: number; rejected: number };
}

/** The entry a progress event or a failure names: a plan folder or a plan file. */
interface FolderUploadItemRef {
  relativePath?: string;
  key?: string;
  name?: string;
}

/** A failed step of the executor (executeFolderUploadPlan). */
interface FolderUploadFailure {
  item?: FolderUploadItemRef;
  reason?: string;
  error?: unknown;
}

/** The outcome of executeFolderUploadPlan. */
interface FolderUploadResult {
  uploaded: unknown[];
  skipped: unknown[];
  rejected: unknown[];
  failed: FolderUploadFailure[];
  cancelled: boolean;
  folderGone?: { ref: string; error: unknown };
}

/** The folder upload of one document dialog, kept on its panel (bindFolderUpload). */
interface FolderUploadState {
  files: File[];
  documents: FamilyDocument[];
  timestamp: string;
  folderDefault: string;
  fileDefault: string;
  folderOverrides: Record<string, string>;
  plan: FolderUploadPlan | null;
  ready: boolean;
  running: boolean;
  cancelled: boolean;
  completed: boolean;
}

/** The panel of the document dialog, carrying its folder upload. */
export type FolderUploadPanel = HTMLElement & { _folderUpload?: FolderUploadState };

const FOLDER_UPLOAD_REASON_KEYS: Record<string, string> = {
  'missing-relative-path': 'documents.folderUpload.reasonMissingPath',
  'unsafe-path': 'documents.folderUpload.reasonUnsafePath',
  'empty-file': 'documents.folderUpload.reasonEmptyFile',
  'unsupported-type': 'documents.folderUpload.reasonUnsupportedType',
  'too-large': 'documents.folderUpload.reasonTooLarge',
  'name-too-long': 'documents.folderUpload.reasonNameTooLong',
  'too-deep': 'documents.folderUpload.reasonTooDeep',
  'parent-failed': 'documents.folderUpload.reasonParentFailed',
  'rate-limited': 'documents.folderUpload.reasonRateLimited',
};

function folderUploadReason(reason: string | null) {
  const key = FOLDER_UPLOAD_REASON_KEYS[reason as string];
  return key ? t(key) : (reason || t('common.unknownError'));
}

/**
 * Warum eine Datei oder ein Ordner beim Hochladen eines Ordners scheiterte.
 * Ein Code der Planung hat seinen Satz; sonst sagt der gefangene Fehler den
 * Satz der App (#1909). `reason` traegt dann den Text des Fehlers - der
 * Server-Satz oder eine Entwicklermeldung - und wird nie gezeigt.
 */
export function folderUploadFailureText(failure: FolderUploadFailure | null | undefined) {
  const key = FOLDER_UPLOAD_REASON_KEYS[failure?.reason as string];
  if (key) return t(key);
  return failure?.error ? errorText(failure.error) : t('common.unknownError');
}

async function loadUploadConflictDocuments() {
  const counterpartStatus = state.status === 'active' ? 'archived' : 'active';
  const counterpart: { data?: FamilyDocument[] } = await api.get(`/documents?status=${counterpartStatus}`);
  const byId = new Map<number, FamilyDocument>();
  for (const doc of [...state.allDocuments, ...(counterpart.data || [])]) byId.set(doc.id, doc);
  return [...byId.values()];
}

function folderUploadTargetId(form: Element) {
  const value = Number(form.querySelector<HTMLSelectElement>('#document-folder')?.value);
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function effectiveUploadMb() {
  return Math.max(1, Math.floor((state.maxFileSize || maxUploadBytes()) / (1024 * 1024)));
}

function folderUploadChoiceOptions(value: string | null, firstValue: string, firstLabel: string, secondValue: string, secondLabel: string) {
  return `
    <option value="${firstValue}" ${value === firstValue ? 'selected' : ''}>${firstLabel}</option>
    <option value="${secondValue}" ${value === secondValue ? 'selected' : ''}>${secondLabel}</option>`;
}

function folderUploadTreeHtml(plan: FolderUploadPlan) {
  const rows = [
    ...plan.folders.map((folder) => ({
      path: folder.key,
      depth: folder.key.split('/').length,
      icon: folder.action === 'reuse' ? 'folder-check' : 'folder-plus',
      label: folder.name,
      status: folder.action === 'reuse' ? t('documents.folderUpload.willMerge') : t('documents.folderUpload.willCreate'),
      kind: 'folder',
    })),
    ...plan.files.filter((file) => file.action !== 'reject').map((file) => ({
      path: file.relativePath,
      depth: file.relativePath.split('/').length,
      icon: file.action === 'skip' ? 'file-x' : 'file-up',
      label: file.uploadOriginalName,
      status: file.action === 'skip' ? t('documents.folderUpload.willSkip') : t('documents.folderUpload.willUpload'),
      kind: 'file',
    })),
  ].sort((a, b) => a.path.localeCompare(b.path, getLocale()) || (a.kind === 'folder' ? -1 : 1));

  return `<ul class="folder-upload-tree" role="list" aria-label="${esc(t('documents.folderUpload.treeLabel'))}">
    ${rows.map((row) => `
      <li class="folder-upload-tree__item folder-upload-tree__item--${row.kind}" role="listitem"
          style="--folder-upload-depth:${Math.min(row.depth - 1, 4)}"
          data-upload-path="${esc(row.path)}">
        <i data-lucide="${row.icon}" aria-hidden="true"></i>
        <span class="folder-upload-tree__name">${esc(row.label)}</span>
        <span class="folder-upload-tree__status">${esc(row.status)}</span>
      </li>`).join('')}
  </ul>`;
}

function renderFolderUploadPreview(panel: FolderUploadPanel): FolderUploadPlan | null {
  const upload = panel._folderUpload;
  const form = panel.querySelector('#document-form');
  const host = panel.querySelector<HTMLElement>('#document-folder-upload-preview');
  if (!upload?.files?.length || !form || !host) {
    if (host) host.hidden = true;
    return null;
  }

  const plan: FolderUploadPlan = buildFolderUploadPlan(upload.files, {
    folders: state.folders,
    documents: upload.documents,
    targetFolderId: folderUploadTargetId(form),
    maxFileSize: state.maxFileSize || maxUploadBytes(),
    allowedMimeTypes: state.allowedMimeTypes || [],
    timestamp: upload.timestamp,
    folderDefault: upload.folderDefault,
    fileDefault: upload.fileDefault,
    folderOverrides: upload.folderOverrides,
  });
  upload.plan = plan;
  host.hidden = false;
  host.replaceChildren();
  host.insertAdjacentHTML('beforeend', `
    <div class="folder-upload-preview__summary">
      <strong>${esc(t('documents.folderUpload.previewTitle', { name: plan.rootName }))}</strong>
      <span>${esc(t('documents.folderUpload.previewCounts', {
        files: plan.counts.upload,
        folders: plan.counts.createFolders,
        rejected: plan.counts.rejected,
      }))}</span>
    </div>
    ${folderUploadTreeHtml(plan)}
    ${plan.folderConflicts.length ? `
      <details class="folder-upload-preview__section" open>
        <summary>${t('documents.folderUpload.folderConflictsTitle', { count: plan.folderConflicts.length })}</summary>
        <label class="folder-upload-conflict__default">
          <span>${t('documents.folderUpload.defaultResolution')}</span>
          <select class="input" data-folder-conflict-default>
            ${folderUploadChoiceOptions(upload.folderDefault, 'merge', t('documents.folderUpload.merge'), 'duplicate', t('documents.folderUpload.duplicate'))}
          </select>
        </label>
        <div class="folder-upload-conflicts">
          ${plan.folderConflicts.map((folder) => `
            <label class="folder-upload-conflict">
              <span>${esc(folder.key)}</span>
              <select class="input" data-folder-conflict-key="${esc(folder.key)}">
                ${folderUploadChoiceOptions(folder.resolution, 'merge', t('documents.folderUpload.merge'), 'duplicate', t('documents.folderUpload.duplicate'))}
              </select>
            </label>`).join('')}
        </div>
      </details>` : ''}
    ${plan.fileConflicts.length ? `
      <details class="folder-upload-preview__section" open>
        <summary>${t('documents.folderUpload.fileConflictsTitle', { count: plan.fileConflicts.length })}</summary>
        <label class="folder-upload-conflict__default">
          <span>${t('documents.folderUpload.defaultResolution')}</span>
          <select class="input" data-file-conflict-default>
            ${folderUploadChoiceOptions(upload.fileDefault, 'skip', t('documents.folderUpload.skip'), 'duplicate', t('documents.folderUpload.duplicate'))}
          </select>
        </label>
        <div class="folder-upload-conflicts">
          ${plan.fileConflicts.map((file) => `
            <div class="folder-upload-conflict">
              <span>${esc(file.relativePath)}</span>
              <span>${esc(file.resolution === 'skip'
                ? t('documents.folderUpload.willSkip')
                : t('documents.folderUpload.willUpload'))}</span>
            </div>`).join('')}
        </div>
      </details>` : ''}
    ${plan.rejected.length ? `
      <details class="folder-upload-preview__section folder-upload-rejected" open>
        <summary>${t('documents.folderUpload.rejectedTitle', { count: plan.rejected.length })}</summary>
        <ul>
          ${plan.rejected.map((file) => `<li><span>${esc(file.relativePath)}</span><span>${esc(folderUploadReason(file.reason))}</span></li>`).join('')}
        </ul>
      </details>` : ''}
    <div class="folder-upload-progress" id="folder-upload-progress" aria-live="polite"></div>
    <button class="btn btn--secondary" type="button" data-folder-upload-cancel hidden>${t('common.cancel')}</button>
  `);
  if (window.lucide) lucide.createIcons({ el: host });

  const submit = panel.querySelector('#document-submit');
  if (submit) submit.textContent = t('documents.folderUpload.uploadAction', { count: plan.counts.upload });
  setSizeHint(panel, 'folder', plan);
  return plan;
}

/**
 * Der EINE Groessenhinweis unter der Drop-Zone, passend zum Modus.
 *
 * Dateien: welche Arten und wie gross. Ordner: die Grenze je Datei plus der
 * Satz ueber leere Ordner. Hat die Vorschau Dateien wegen ihrer Groesse
 * abgelehnt, sagt er stattdessen, dass ein Administrator die Grenze anheben
 * kann - vorher stand dieser Satz als dritter Hinweis in der Vorschau.
 */
function setSizeHint(panel: HTMLElement, mode: string, plan: FolderUploadPlan | null = null) {
  const hint = panel.querySelector('#document-size-hint');
  if (!hint) return;
  const size = effectiveUploadMb();
  const tooLarge = plan?.rejected?.some((file) => file.reason === 'too-large');
  hint.textContent = mode !== 'folder'
    ? t('documents.fileHint', { size })
    : tooLarge
      ? t('documents.folderUpload.adminLimitHint', { size })
      : t('documents.folderUpload.limitHint', { size });
}

function canPickDirectory() {
  const input = document.createElement('input');
  input.type = 'file';
  const hasWebkitDirectory = 'webkitdirectory' in input;
  if (hasWebkitDirectory) input.webkitdirectory = true;
  return supportsDirectoryUpload({
    hasWebkitDirectory: hasWebkitDirectory && input.webkitdirectory === true,
    platform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || '',
    userAgent: navigator.userAgent || '',
    maxTouchPoints: navigator.maxTouchPoints || 0,
  });
}

function setFolderUploadControlsDisabled(panel: HTMLElement, disabled: boolean) {
  for (const selector of [
    '#document-file',
    '#document-folder-input',
    '#document-folder-choice',
    '#document-folder',
    '[data-folder-conflict-default]',
    '[data-file-conflict-default]',
    '[data-folder-conflict-key]',
  ]) {
    panel.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(selector).forEach((control) => {
      control.disabled = disabled;
    });
  }
}

export function requestFolderUploadCancel(panel: FolderUploadPanel | null | undefined) {
  const upload = panel?._folderUpload;
  if (!upload?.running || upload.cancelled) return false;
  upload.cancelled = true;
  const cancel = panel!.querySelector<HTMLButtonElement>('[data-folder-upload-cancel]');
  if (cancel) {
    cancel.disabled = true;
    cancel.setAttribute('aria-disabled', 'true');
  }
  return true;
}

export function bindFolderUpload(panel: FolderUploadPanel & { _folderUpload: FolderUploadState }) {
  const form = panel.querySelector('#document-form');
  const fileInput = panel.querySelector<HTMLInputElement>('#document-file');
  const folderInput = panel.querySelector<HTMLInputElement>('#document-folder-input');
  const folderChoice = panel.querySelector<HTMLElement>('#document-folder-choice');
  const preview = panel.querySelector<HTMLElement>('#document-folder-upload-preview');
  const selected = panel.querySelector<HTMLElement>('#document-selected-file');
  const nameGroup = panel.querySelector('#document-name')?.closest<HTMLElement>('.form-group');
  if (!form || !fileInput || !folderInput || !preview) return false;

  panel._folderUpload = {
    files: [],
    documents: [],
    timestamp: formatFolderUploadTimestamp(),
    folderDefault: 'merge',
    fileDefault: 'skip',
    folderOverrides: {},
    plan: null,
    ready: false,
    running: false,
    cancelled: false,
    completed: false,
  };

  // Kann der Browser keine Ordner waehlen, gibt es den Nebenweg nicht - statt
  // eines gesperrten Knopfs mit einer Erklaerung, warum er nicht geht.
  const directorySupported = canPickDirectory();
  folderInput.disabled = !directorySupported;
  if (folderChoice) folderChoice.hidden = !directorySupported;
  folderChoice?.addEventListener('click', () => folderInput.click());

  fileInput.addEventListener('change', () => {
    if (panel._folderUpload.running) return;
    if (!fileInput.files?.length) return;
    folderInput.value = '';
    panel._folderUpload.files = [];
    panel._folderUpload.plan = null;
    panel._folderUpload.ready = false;
    preview.hidden = true;
    setSizeHint(panel, 'files');
    const submit = panel.querySelector<HTMLButtonElement>('#document-submit');
    if (submit) {
      submit.disabled = false;
      submit.textContent = t('documents.uploadAction');
    }
  });

  folderInput.addEventListener('change', async () => {
    if (panel._folderUpload.running) return;
    const files = Array.from(folderInput.files || []);
    if (!files.length) return;
    fileInput.value = '';
    panel._folderUpload.files = files;
    panel._folderUpload.timestamp = formatFolderUploadTimestamp();
    panel._folderUpload.folderOverrides = {};
    panel._folderUpload.ready = false;
    panel._folderUpload.completed = false;
    const submit = panel.querySelector<HTMLButtonElement>('#document-submit');
    if (submit) submit.disabled = true;
    if (nameGroup) nameGroup.hidden = true;
    setSizeHint(panel, 'folder');
    if (selected) {
      const root = String(files[0].webkitRelativePath || '').split('/')[0];
      selected.hidden = false;
      selected.textContent = t('documents.folderUpload.selectedFolder', { name: root, count: files.length });
    }
    try {
      panel._folderUpload.documents = await loadUploadConflictDocuments();
      panel._folderUpload.ready = true;
      renderFolderUploadPreview(panel);
      if (submit) submit.disabled = false;
    } catch (error) {
      const formError = form.querySelector<HTMLElement>('#document-error')!;
      formError.textContent = errorText(error);
      formError.hidden = false;
    }
  });

  form.querySelector('#document-folder')?.addEventListener('change', () => {
    if (panel._folderUpload.running) return;
    if (panel._folderUpload.files.length) renderFolderUploadPreview(panel);
  });

  preview.addEventListener('change', (event: Event) => {
    if (panel._folderUpload.running) return;
    const target = event.target as HTMLSelectElement;
    if (target.matches('[data-folder-conflict-default]')) {
      panel._folderUpload.folderDefault = target.value;
      panel._folderUpload.folderOverrides = {};
    } else if (target.matches('[data-file-conflict-default]')) {
      panel._folderUpload.fileDefault = target.value;
    } else if (target.matches('[data-folder-conflict-key]')) {
      panel._folderUpload.folderOverrides[target.dataset.folderConflictKey as string] = target.value;
    } else {
      return;
    }
    renderFolderUploadPreview(panel);
  });

  preview.addEventListener('click', (event: MouseEvent) => {
    if ((event.target as Element).closest('[data-folder-upload-close]')) closeModal({ force: true });
    const cancel = (event.target as Element).closest('[data-folder-upload-cancel]');
    if (cancel) requestFolderUploadCancel(panel);
  });

  return directorySupported;
}

function updateFolderUploadProgress(panel: HTMLElement, event: { item?: FolderUploadItemRef; status: string }, completed: number, total: number) {
  const host = panel.querySelector('#folder-upload-progress');
  if (!host) return;
  const path = event.item?.relativePath || event.item?.key || event.item?.name || '';
  host.textContent = t('documents.folderUpload.progress', { current: completed, total, name: path });
  const row = Array.from(panel.querySelectorAll<HTMLElement>('[data-upload-path]'))
    .find((item) => item.dataset.uploadPath === path);
  if (row) row.dataset.uploadStatus = event.status;
}

function renderFolderUploadResult(panel: HTMLElement, plan: FolderUploadPlan, result: FolderUploadResult) {
  const host = panel.querySelector('#document-folder-upload-preview');
  if (!host) return;
  const failures = result.failed || [];
  const outcome = folderUploadOutcome(result);
  const heading = outcome.heading === 'cancelled'
    ? t('documents.folderUpload.cancelled')
    : outcome.heading === 'completedWithErrors'
      ? t('documents.folderUpload.completedWithErrors')
      : t('documents.folderUpload.completed');
  host.replaceChildren();
  host.insertAdjacentHTML('beforeend', `
    <div class="folder-upload-result" role="status">
      <h3>${heading}</h3>
      <p>${t('documents.folderUpload.resultCounts', {
        uploaded: result.uploaded.length,
        skipped: result.skipped.length,
        rejected: result.rejected.length,
        failed: failures.length,
      })}</p>
      ${result.cancelled ? `<p>${t('documents.folderUpload.cancelledDetail')}</p>` : ''}
      ${failures.length ? `
        <section class="folder-upload-result__failures">
          <h4>${t('documents.folderUpload.failedTitle')}</h4>
          <ul>${failures.map((failure) => `
            <li><span>${esc(failure.item?.relativePath || failure.item?.key || '')}</span><span>${esc(folderUploadFailureText(failure))}</span></li>`).join('')}</ul>
        </section>` : ''}
      ${plan.rejected.length ? `
        <section class="folder-upload-result__failures">
          <h4>${t('documents.folderUpload.rejectedTitle', { count: plan.rejected.length })}</h4>
          <ul>${plan.rejected.map((file) => `<li><span>${esc(file.relativePath)}</span><span>${esc(folderUploadReason(file.reason))}</span></li>`).join('')}</ul>
        </section>` : ''}
      <button class="btn btn--primary" type="button" data-folder-upload-close>${t('common.close')}</button>
    </div>`);
}

/** Die Optionen der Ordnerauswahl im Dokument-Dialog, in der Reihenfolge beim Oeffnen. */
export function documentFolderOptionsHtml(goneId: string = ''): string {
  return state.folders.filter((folder) => String(folder.id) !== goneId)
    .map((folder) => `<option value="${folder.id}">${esc(folder.name)}</option>`).join('');
}

/** Die Plan-Referenz des gewaehlten Ziels, wie buildFolderUploadPlan sie vergibt. */
function folderUploadTargetRef(form: Element | null) {
  const id = form ? folderUploadTargetId(form) : null;
  return id === null ? 'root' : `id:${id}`;
}

/**
 * Ein Ordner des Uploads ist waehrenddessen verschwunden (#1995): der Upload
 * hat angehalten, der Plan ist veraltet. Ist es das gewaehlte Ziel, bekommt
 * die Auswahl die aktuellen Ordner, steht auf der obersten Ebene und traegt
 * den Fokus - wie im Dokument- und im Ordner-Dialog. Verschwand nur ein Ordner
 * darin, bleibt das Ziel gewaehlt und die Auswahl kommt frisch. In beiden
 * Faellen plant die Vorschau gegen den frischen Stand neu (schon Hochgeladenes
 * steht dort als Konflikt), und derselbe Dialog startet neu.
 *
 * @returns {Promise<boolean>} ob das gewaehlte Ziel selbst verschwunden ist
 */
async function offerFolderUploadRetry(panel: FolderUploadPanel, gone: { ref: string }, owner: HTMLElement | null) {
  const upload = panel._folderUpload!;
  const form = panel.querySelector('#document-form');
  const select = form?.querySelector<HTMLSelectElement>('#document-folder') as HTMLSelectElement | null;
  setFolderUploadControlsDisabled(panel, false);
  const targetGone = gone.ref === folderUploadTargetRef(form);
  if (targetGone) {
    await offerCurrentFolders(select, 'documents.noFolder', documentFolderOptionsHtml, owner);
  } else if (stillShown(owner)) {
    const chosen = String(select?.value ?? '');
    try {
      await Promise.all([loadFolders(), loadDocuments()]);
    } catch (err) {
      console.warn('[Documents] folder reload failed:', err);
    }
    if (stillShown(owner)) renderAll();
    if (select) {
      select.replaceChildren();
      select.insertAdjacentHTML('beforeend', `<option value="">${esc(t('documents.noFolder'))}</option>${documentFolderOptionsHtml()}`);
      select.value = chosen;
    }
  }
  if (!stillShown(owner)) return targetGone;
  try {
    upload.documents = await loadUploadConflictDocuments();
  } catch (err) {
    console.warn('[Documents] conflict reload failed:', err);
  }
  renderFolderUploadPreview(panel);
  return targetGone;
}

export async function saveFolderUpload(panel: FolderUploadPanel, payload: Record<string, unknown>) {
  const upload = panel._folderUpload;
  if (!upload?.ready) throw new PageProblem(t('common.unknownError'));
  const owner = docState._container;
  const plan = renderFolderUploadPreview(panel);
  if (!plan || (plan.counts.upload < 1 && plan.counts.createFolders < 1)) {
    throw new PageProblem(t('documents.folderUpload.noUploadableFiles'));
  }
  upload.running = true;
  upload.cancelled = false;
  setFolderUploadControlsDisabled(panel, true);
  const cancel = panel.querySelector<HTMLButtonElement>('[data-folder-upload-cancel]');
  if (cancel) {
    cancel.hidden = false;
    cancel.disabled = false;
  }
  const total = plan.counts.createFolders + plan.counts.upload;
  let completed = 0;

  let result: FolderUploadResult;
  try {
    result = await executeFolderUploadPlan(plan, {
      createFolder: async ({ name, parentId }) => {
        const response = await api.post('/documents/folders', { name, parent_id: parentId });
        return response.data;
      },
      uploadFile: async ({ file, folderId, name, originalName }) => api.post('/documents', {
        ...payload,
        folder_id: folderId,
        name,
        original_name: originalName,
        content_data: await readFileAsDataUrl(file),
      }),
      onProgress: (event) => {
        if (event.status === 'succeeded' || event.status === 'failed') completed += 1;
        updateFolderUploadProgress(panel, event, completed, total);
      },
      shouldCancel: () => upload.cancelled,
      isFolderGone: isSelectedFolderGone,
    });
  } finally {
    upload.running = false;
  }

  if (result.folderGone) {
    const targetGone = await offerFolderUploadRetry(panel, result.folderGone, owner);
    throw new PageProblem(targetGone
      ? t('documents.errorSelectedFolderGone')
      : t('documents.folderUpload.folderGoneReplanned'));
  }

  upload.completed = true;
  renderFolderUploadResult(panel, plan, result);
  try {
    await runRateLimitedOperation(
      () => Promise.all([loadFolders(), loadDocuments()]),
    );
    if (stillShown(owner)) renderAll();
  } catch (refreshError) {
    // The writes have already completed. A failed refresh must not turn a
    // persisted upload into a reported upload failure.
    console.warn('[Documents] Folder upload refresh failed:', refreshError);
  }
  const outcome = folderUploadOutcome(result);
  const toast = outcome.toast === 'cancelled'
    ? t('documents.folderUpload.cancelled')
    : outcome.toast === 'completedWithErrors'
      ? t('documents.folderUpload.completedWithErrors')
      : t('documents.folderUpload.uploadedToast', { count: result.uploaded.length });
  showToast(toast, outcome.tone);
  return result;
}
