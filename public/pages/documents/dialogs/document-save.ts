/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import { showToast } from '/utils/toast-show.ts';
import {
  closeModal,
  captureModalContext,
} from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { getSelectedUserIds } from '/components/user-multi-select.ts';
import { maxUploadBytes } from '/utils/upload-limit.ts';
import { isGone } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { docState, state } from '../state.ts';
import { mayManage, readOnly } from '../access.ts';
import {
  SUBJECT_INPUT,
  PageProblem,
  readFileAsDataUrl,
  stillShown,
  isSelectedFolderGone,
  errorText,
} from '../common.ts';
import { loadDocuments } from '../data.ts';
import { saveFolderUpload, documentFolderOptions } from './folder-upload.ts';
import { reportError, offerCurrentFolders } from '../errors.ts';
import { renderAll } from '../views/frame.ts';
import type { FolderUploadPanel } from './folder-upload.ts';
import type { FamilyDocument } from '../types.ts';

/**
 * Der Fehler der Dateiwahl steht AN DER ABLAGE (Re-Critique 2026-10-17, P1).
 *
 * "Bitte waehle eine Datei aus." stand als Formularfehler am Fuss des Dialogs,
 * mobil bei y=1086 von 844 - unsichtbar, und der Fokus blieb auf "Hochladen".
 * Jetzt wie jedes Feld (reportFieldError): Meldung direkt unter der Ablage,
 * rote Kante, Ablage in den Blick, Fokus in die Dateiwahl.
 *
 * Die Meldung haengt am Datei-Input, nicht am Label: er bekommt den Fokus, und
 * der Screenreader liest sie dort ueber aria-describedby (Guide
 * accessible-error-announcement: Zustand am fokussierten Feld, keine zweite
 * Ansage per Alarm-Rolle). Platziert wird sie hinter der Ablage, weil der
 * Input sr-only IN ihr liegt. Die naechste Dateiwahl raeumt den Fehler weg.
 */
export function reportDropzoneError(form: Element, message: string) {
  const dropzone = form.querySelector('#document-dropzone');
  const input = form.querySelector<HTMLInputElement>('#document-file');
  if (!dropzone || !input) return false;
  reportFieldError(dropzone, message, { focus: false, live: false });
  // reportFieldError markiert, was es bekommt - hier das Label. Zustand und
  // Beschreibung gehoeren an das Feld, das den Fokus bekommt.
  dropzone.removeAttribute('aria-invalid');
  const errorEl = dropzone.parentElement?.querySelector('.form-field__error');
  const errorId = dropzone.getAttribute('aria-describedby');
  dropzone.removeAttribute('aria-describedby');
  if (errorEl && errorId) {
    const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    if (!ids.includes(errorId)) input.setAttribute('aria-describedby', [...ids, errorId].join(' '));
  }
  input.setAttribute('aria-invalid', 'true');
  input.addEventListener('change', () => {
    input.setAttribute('aria-invalid', 'false');
    const rest = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((id) => id && id !== errorId);
    if (rest.length) input.setAttribute('aria-describedby', rest.join(' '));
    else input.removeAttribute('aria-describedby');
  }, { once: true });
  input.focus({ preventScroll: true });
  dropzone.scrollIntoView({ block: 'center' });
  return false;
}

export async function saveDocument(event: Event, doc: FamilyDocument | null | undefined, panel: FolderUploadPanel) {
  if (doc ? !mayManage(doc) : readOnly()) { event?.preventDefault?.(); return; }
  event.preventDefault();
  // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
  if (reportFieldErrors(constraintErrors(event.currentTarget as HTMLFormElement | null))) return;
  // Der Dialog dieser Handlung, vor jeder Anfrage gemerkt (reportError).
  const modalContext = captureModalContext();
  const owner = docState._container;
  const form = event.target as HTMLFormElement;
  const error = form.querySelector<HTMLElement>('#document-error')!;
  // Die Fußzeile mit dem Submit-Button wird beim Öffnen ans Panel gehoben
  // (#543), liegt also außerhalb des Formular-DOM - deshalb über das Panel
  // referenzieren. form.querySelector fände hier null, und submit.disabled
  // würfe einen unbehandelten TypeError (→ generischer Fehler-Toast statt
  // Speichern).
  const submit = panel.querySelector<HTMLButtonElement>('#document-submit')!;
  error.hidden = true;
  submit.disabled = true;
  try {
    const visibility = form.querySelector<HTMLSelectElement>('#document-visibility')!.value;
    const expiresAt = form.querySelector<HTMLInputElement>('#document-expires-at')!.value || null;
    const payload = {
      name: form.querySelector<HTMLInputElement>('#document-name')!.value.trim(),
      description: form.querySelector<HTMLTextAreaElement>('#document-description')!.value.trim() || null,
      category: form.querySelector<HTMLSelectElement>('#document-category')!.value,
      // Als Zahl (#2810): der Wert eines <select> ist Text.
      folder_id: form.querySelector<HTMLSelectElement>('#document-folder')!.value ? Number(form.querySelector<HTMLSelectElement>('#document-folder')!.value) : null,
      visibility,
      status: form.querySelector<HTMLSelectElement>('#document-status')!.value,
      expires_at: expiresAt,
      // Ohne Datum keine Erinnerung: das versteckte Feld darf keinen alten Wert mitschicken.
      expiry_reminder_days: expiresAt && form.querySelector<HTMLInputElement>('#document-expiry-reminder-days')!.value !== ''
        ? Number(form.querySelector<HTMLInputElement>('#document-expiry-reminder-days')!.value)
        : null,
      subject_user_id: getSelectedUserIds(form, SUBJECT_INPUT)[0] ?? null,
      allowed_member_ids: visibility === 'restricted'
        ? Array.from(form.querySelectorAll<HTMLInputElement>('.document-member-picker input:checked')).map((input) => Number(input.value))
        : [],
    };
    if (doc) {
      if (!payload.name) throw new PageProblem(t('common.required'));
      await api.put(`/documents/${doc.id}`, payload);
      showToast(t('documents.savedToast'), 'success');
    } else {
      const folderFiles = Array.from(form.querySelector<HTMLInputElement>('#document-folder-input')?.files || []);
      if (folderFiles.length) {
        await saveFolderUpload(panel, payload);
        return;
      }
      const files = Array.from(form.querySelector<HTMLInputElement>('#document-file')!.files || []);
      if (!files.length) {
        reportDropzoneError(form, t('documents.fileRequired'));
        return;
      }
      const maxSize = state.maxFileSize || maxUploadBytes();
      const tooBig = files.find((file) => file.size > maxSize);
      if (tooBig) {
        reportDropzoneError(form, t('documents.fileTooLargeNamed', { name: tooBig.name }));
        return;
      }

      // Fortschritt sichtbar machen: das Einlesen einer mehrere MB großen Datei
      // als Data-URL dauert spürbar, und bei Mehrfachauswahl erst recht. Ein
      // stumm deaktivierter Knopf ließ das wie ein Hänger aussehen.
      const originalLabel = submit.textContent;
      for (const [index, file] of files.entries()) {
        submit.textContent = files.length > 1
          ? t('documents.uploadProgress', { current: index + 1, total: files.length })
          : originalLabel;
        // Der Name aus dem Feld gilt nur, wenn genau eine Datei hochgeladen wird;
        // sonst trägt jede Datei ihren eigenen (das Feld ist dann ausgeblendet).
        const name = files.length === 1 && payload.name
          ? payload.name
          : file.name.replace(/\.[^.]+$/, '');
        await api.post('/documents', {
          ...payload,
          name,
          original_name: file.name,
          content_data: await readFileAsDataUrl(file),
        });
      }
      submit.textContent = originalLabel;
      showToast(
        files.length > 1
          ? t('documents.bulkUploadedToast', { count: files.length })
          : t('documents.uploadedToast'),
        'success',
      );
    }
    // Nur DIESEN Dialog: hat der Nutzer ihn waehrend des Speicherns geschlossen
    // und einen anderen geoeffnet, bleibt der andere samt Eingaben offen (#1997).
    closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => loadDocuments());
    if (!stillShown(owner)) return;
    renderAll({ motion: true });
    refocusAfterRender();
  } catch (err) {
    // Das Dokument gibt es nicht mehr: der Dialog bearbeitet etwas Veraltetes,
    // er geht zu, und die Liste kommt frisch.
    if (isGone(err) && !isSelectedFolderGone(err)) {
      reportError(err, { owner, dialog: modalContext });
      return;
    }
    error.textContent = errorText(err);
    error.hidden = false;
    if (isSelectedFolderGone(err)) {
      // Dieselbe Reihenfolge wie beim Oeffnen (openDocumentModal): die Liste.
      await offerCurrentFolders(form.querySelector<HTMLSelectElement>('#document-folder'), 'documents.noFolder',
        documentFolderOptions, owner);
    }
  } finally {
    // Nach einem fertigen Ordner-Upload traegt das Ergebnis seinen eigenen
    // Knopf ("Schliessen"); "Hochladen" faellt dann weg, statt gesperrt
    // stehenzubleiben (Critique R24, D4: ein Primaerknopf ist nie gesperrt).
    submit.hidden = panel._folderUpload?.completed === true;
    submit.disabled = false;
  }
}
