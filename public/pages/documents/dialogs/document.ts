/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { html, nothing } from 'lit-html';
import { openModal as openSharedModal } from '/components/modal.js';
import { advancedSectionMarkup, hintFoldMarkup } from '/utils/fold-markup.ts';
import { t } from '/i18n.js';
import { OPENDOCUMENT_EXTENSIONS } from '/shared/opendocument.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign, fieldDefault } from '/utils/lit-draw.ts';
import { bindUserMultiSelect } from '/components/user-multi-select.ts';
import { maxUploadBytes } from '/utils/upload-limit.ts';
import { holdDocumentAttachStyle } from '/components/document-attach.ts';
import { mayManage, readOnly } from '../access.ts';
import { CATEGORIES, categoryLabels, SUBJECT_INPUT } from '../common.ts';
import { documentVisibilityFieldMarkup, memberOptions, subjectPickerMarkup, syncSubjectAccess } from './document-fields.ts';
import { saveDocument, reportDropzoneError } from './document-save.ts';
import { effectiveUploadMb, requestFolderUploadCancel, bindFolderUpload } from './folder-upload.ts';
import { state } from '../state.ts';
import { uploadTargetIcon, uploadBackendLabel } from '../views/card.ts';
import type { FolderUploadPanel } from './folder-upload.ts';
import type { FamilyDocument } from '../types.ts';

export function openDocumentModal(doc: FamilyDocument | null = /** @type {Record<string, any> | null} */ (null)) {
  // DER EINE RIEGEL fuer Hochladen und Bearbeiten: FAB, Leerzustand,
  // Tastenkuerzel „n" (klickt den FAB), Menue und Stift im Betrachter enden
  // hier. Anlegen braucht das Modulrecht, Bearbeiten dazu die Besitzregel.
  if (doc ? !mayManage(doc) : readOnly()) return;
  const isEdit = !!doc;
  let modalPanel: FolderUploadPanel | null = null;

  // Kontextbezogener Upload: ist im Browser ein echter Ordner gewählt, wird er
  // im Modal vorausgewählt (weiterhin änderbar). „Alle Ordner"/„Kein Ordner"
  // (leer bzw. __none) setzen keinen Zielordner.
  const presetFolderId = (!isEdit && state.folderId && state.folderId !== '__none')
    ? String(state.folderId)
    : String(doc?.folder_id || '');

  // Nur noch echte Sekundärfelder liegen im Akkordeon. Die Sichtbarkeit ist das
  // beworbene Kernversprechen des Moduls („steuere, wer jede Datei sehen darf")
  // und steht deshalb offen im Formular, nicht zugeklappt darunter.
  const advancedOpen = isEdit && (!!doc.description || doc.status === 'archived');

  const advancedFields = html`
        <div class="form-group">
          <label class="label" for="document-description">${t('documents.descriptionLabel')}</label>
          <textarea class="input" id="document-description" rows="3" maxlength="5000" .value=${doc?.description || ''}></textarea>
        </div>
        <div class="form-group">
          <label class="label" for="document-status">${t('documents.statusLabel')}</label>
          <select class="input" id="document-status">
            <option value="active" ?selected=${doc?.status !== 'archived'}>${t('documents.statusActive')}</option>
            <option value="archived" ?selected=${doc?.status === 'archived'}>${t('documents.statusArchived')}</option>
          </select>
        </div>`;

  // DAS ABLAUFDATUM STEHT OFFEN IM FORMULAR (Re-Critique 2026-09-25). Es treibt
  // die Erinnerung, den Fristen-Filter und die Gueltigkeit im Betrachter und lag
  // trotzdem hinter "Weitere Einstellungen". Die Erinnerungstage erscheinen erst
  // mit einem Datum - ohne Datum gibt es nichts zu erinnern, und das Formular
  // bleibt so kurz wie vorher. Der Huelle `.document-expiry-reminder` setzt
  // keine display-Regel, damit `hidden` greift.
  const expiryFields = html`
        <div class="modal-grid modal-grid--2 document-expiry-grid">
          <div class="form-group">
            <label class="label" for="document-expires-at">${t('documents.expiresAtLabel')}</label>
            <!-- Kanon-Datepicker statt eines nativen Datumsfelds (Re-Critique
                 2026-09-28, A6 P2-5): .value liefert denselben ISO-Schluessel,
                 das input-Ereignis feuert wie vorher. -->
            <yuvomi-datepicker id="document-expires-at" type="date" label="${t('documents.expiresAtLabel')}" value="${doc?.expires_at || ''}"></yuvomi-datepicker>
          </div>
          <div class="document-expiry-reminder" id="document-expiry-reminder" ?hidden=${!doc?.expires_at}>
            <div class="form-group">
              <label class="label" for="document-expiry-reminder-days">${t('documents.expiryReminderLabel')}</label>
              <input class="input" id="document-expiry-reminder-days" type="number" min="0" max="365" step="1"
                     ${fieldDefault(String(doc?.expiry_reminder_days ?? ''))} placeholder="${t('documents.expiryReminderPlaceholder')}">
              <p class="document-form__hint">${t('documents.expiryReminderHint')}</p>
            </div>
          </div>
        </div>`;

  // Beim Anlegen kommt die Datei zuerst: sie ist das Objekt der Handlung und
  // liefert den Namen. Beim Bearbeiten gibt es keine Datei, dort führt der Name.
  //
  // EIN WEG ZUR DATEIWAHL (Critique 2026-09-25, P2). Es waren vier: der
  // Kopfknopf "Ordner hochladen", die Knoepfe "Dateien auswaehlen" und "Ordner
  // auswaehlen" und die Drop-Zone - die selbst schon "hier ablegen oder
  // klicken" sagte. Jetzt IST die Drop-Zone die Dateiwahl, der Ordner ein
  // Nebenweg darunter, und es steht genau EIN Groessenhinweis da, der zum
  // gewaehlten Modus spricht (`setSizeHint`). Der Nebenlink ist ein Knopf und
  // kein <label>: er liegt ausserhalb der Drop-Zone, ist selbst fokussierbar
  // und oeffnet den Picker im selben Klick - die Nutzeraktivierung bleibt.
  const fileField = html`
        <div class="form-group form-field">
          <label class="label" for="document-file">${t('documents.fileLabel')}</label>
          <label class="document-dropzone" id="document-dropzone" for="document-file">
            <input class="sr-only" id="document-file" type="file" multiple
                   accept="${state.allowedMimeTypes?.length ? `${state.allowedMimeTypes.join(',')},${OPENDOCUMENT_EXTENSIONS}` : nothing}">
            <span class="document-dropzone__icon">
              <i data-lucide="file-up" aria-hidden="true"></i>
            </span>
            <span class="document-dropzone__title"><span class="u-pointer-only">${t('documents.dropzoneTitle')}</span><span class="u-touch-only">${t('documents.dropzoneTitleTouch')}</span></span>
            <span class="document-dropzone__file" id="document-selected-file" hidden></span>
          </label>
          <input class="sr-only" id="document-folder-input" type="file" webkitdirectory tabindex="-1"
                 aria-label="${t('documents.folderUpload.chooseFolder')}">
          <div class="document-upload-meta">
            <p class="document-form__hint" id="document-size-hint">${t('documents.fileHint', { size: effectiveUploadMb() })}</p>
            <button type="button" class="document-folder-link" id="document-folder-choice" hidden>${t('documents.folderUpload.chooseFolder')}</button>
          </div>
          ${/* DER SPEICHERORT IST EINE AUSKUNFT FUER ADMINS (R22, D11). "Neue
               Dateien werden gespeichert in: Lokal" stand fuer jedes Mitglied
               im Dialog - eine Angabe, an der niemand ausser dem Admin etwas
               aendern kann (Critique a4); fuer ihn fuehrt sie zur Einstellung. */ nothing}
          ${/* ALS SATZ, OHNE LINK AUS DEM DIALOG (Critique R24 G4-Dokumente-P3-2):
               "Speicher-Einstellungen" verliess das halb ausgefuellte Formular.
               Der Ort ist eine Auskunft; geaendert wird er in den Einstellungen. */ nothing}
          ${state.isAdmin ? html`<p class="document-storage-target">
            <i data-lucide="${uploadTargetIcon(state.activeUploadBackend)}" aria-hidden="true"></i>
            <span>${t('documents.activeUploadTarget', {
              target: uploadBackendLabel(state.activeUploadBackend),
            })}</span>
          </p>` : nothing}
          <section class="folder-upload-preview" id="document-folder-upload-preview" aria-live="polite" hidden></section>
        </div>`;

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('documents.editTitle') : t('documents.newTitle'),
    // KEIN FOKUS IM NAMEN BEIM HOCHLADEN (Critique R24 G4-Dokumente-P3-2): die
    // Datei kommt zuerst und liefert den Namen; am Telefon fuhr sonst die
    // Tastatur fuer ein Feld hoch, das leer bleiben darf. Bearbeiten: D4.
    initialFocus: isEdit ? 'edit' : 'none',
    size: 'lg',
    mount(body: HTMLElement) {
      draw(body, html`
      <form id="document-form" class="document-form" novalidate>
        ${isEdit ? nothing : fileField}
        <div class="modal-grid modal-grid--2">
          <div class="form-group">
            <label class="label" for="document-name">${t('documents.nameLabel')}${isEdit ? foreign(REQUIRED_MARK) : nothing}</label>
            <input class="input" id="document-name" name="name" maxlength="200" ${fieldDefault(doc?.name || '')}
                   ?required=${isEdit} placeholder=${isEdit ? nothing : t('documents.namePlaceholder')}>
          </div>
          <div class="form-group">
            <label class="label" for="document-category">${t('documents.categoryLabel')}</label>
            <select class="input" id="document-category">
              ${CATEGORIES.map((category) => html`<option value="${category}" ?selected=${(doc?.category || 'other') === category}>${categoryLabels()[category]}</option>`)}
            </select>
          </div>
          <div class="form-group">
            <label class="label" for="document-folder">${t('documents.folderLabel')}</label>
            <select class="input" id="document-folder">
              <option value="">${t('documents.noFolder')}</option>
              ${state.folders.map((folder) => html`<option value="${folder.id}" ?selected=${presetFolderId === String(folder.id)}>${folder.name}</option>`)}
            </select>
          </div>
          ${documentVisibilityFieldMarkup(doc)}
        </div>
        ${/* DIE HILFEN STEHEN HINTER "MEHR DAZU" (Critique R24 G4-Dokumente-P3-2):
             unter Name, Kategorie und Ordner stand je ein Satz - zusammen
             hoeher als die Felder. Der Platzhalter sagt schon, dass der Name
             aus der Datei kommt; die Erklaerungen sind einen Tipp entfernt. */ nothing}
        ${hintFoldMarkup({
          className: 'document-form__help',
          more: [isEdit ? '' : t('documents.nameHint'), t('documents.categoryHint'), t('documents.folderHint')]
            .filter(Boolean).map((text) => html`<p class="form-hint">${text}</p>`),
        })}
        <div class="document-member-picker" id="document-member-picker">
          <div class="label">${t('documents.allowedMembersLabel')}</div>
          <div class="document-member-picker__grid">${memberOptions(doc?.allowed_member_ids || [])}</div>
        </div>
        ${subjectPickerMarkup(doc)}
        ${expiryFields}
        ${advancedSectionMarkup(advancedFields, { open: advancedOpen, hint: t('documents.moreDetailsHint') })}
        <div id="document-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="document-submit">${isEdit ? t('common.save') : t('documents.uploadAction')}</button>
        </div>
      </form>
    `);
    },
    onClose() {
      requestFolderUploadCancel(modalPanel);
    },
    onSave(panel) {
      modalPanel = panel;
      const form = panel.querySelector('#document-form');
      const expiresInput = panel.querySelector('#document-expires-at');
      const reminderGroup = panel.querySelector('#document-expiry-reminder');
      expiresInput.addEventListener('input', () => { reminderGroup.hidden = !expiresInput.value; });
      const visibility = panel.querySelector('#document-visibility');
      const picker = panel.querySelector('#document-member-picker');
      const syncVisibility = () => { picker.hidden = visibility.value !== 'restricted'; };
      visibility.addEventListener('change', syncVisibility);
      syncVisibility();
      bindUserMultiSelect(panel, SUBJECT_INPUT, { single: true });
      form.addEventListener('change', () => syncSubjectAccess(panel, doc));
      syncSubjectAccess(panel, doc);
      bindDropzone(panel);
      bindFolderUpload(panel);
      form.addEventListener('submit', (event: Event) => saveDocument(event, doc, panel));
    },
  });
}

function bindDropzone(panel: HTMLElement) {
  const dropzone = panel.querySelector<HTMLElement>('#document-dropzone');
  holdDocumentAttachStyle(dropzone);
  const input = panel.querySelector<HTMLInputElement>('#document-file');
  const selected = panel.querySelector<HTMLElement>('#document-selected-file');
  const nameField = panel.querySelector('#document-name');
  if (!dropzone || !input || !selected) return;

  // Bei mehreren Dateien trägt jede ihren eigenen Dateinamen; ein gemeinsames
  // Namensfeld wäre dann sinnlos und wird ausgeblendet.
  const syncSelectedFile = () => {
    const files = Array.from(input.files || []);
    selected.hidden = !files.length;
    selected.textContent = files.length === 1
      ? t('documents.selectedFileLabel', { name: files[0].name })
      : files.length > 1
        ? t('documents.selectedFilesLabel', { count: files.length })
        : '';
    const group = nameField?.closest<HTMLElement>('.form-group');
    if (group) group.hidden = files.length > 1;
    // DIE GROESSE GLEICH BEI DER WAHL (R23 S10, Critique G4 P3 "Groessenpruefung
    // vorab"). Zu gross meldete sich erst beim Absenden - nachdem Name,
    // Kategorie und Ordner ausgefuellt waren. Jetzt an der Ablage, sobald die
    // Datei gewaehlt oder abgelegt ist; das Absenden prueft weiter (saveDocument).
    // Nach dem laufenden `change`: der Fehler raeumt sich beim naechsten
    // `change` an der Ablage selbst ab und darf dieses nicht mitzaehlen.
    const maxSize = state.maxFileSize || maxUploadBytes();
    const tooBig = files.find((file) => file.size > maxSize);
    const form = input.closest('form');
    if (tooBig && form) setTimeout(() => reportDropzoneError(form, t('documents.fileTooLargeNamed', { name: tooBig.name })), 0);
  };

  input.addEventListener('change', syncSelectedFile);
  ['dragenter', 'dragover'].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event: Event) => {
      event.preventDefault();
      dropzone.classList.add('document-dropzone--active');
    });
  });
  ['dragleave', 'drop'].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event: Event) => {
      event.preventDefault();
      dropzone.classList.remove('document-dropzone--active');
    });
  });
  dropzone.addEventListener('drop', (event: DragEvent) => {
    if (input.disabled) return;
    const files = Array.from(event.dataTransfer?.files || []);
    if (!files.length) return;
    const transfer = new DataTransfer();
    files.forEach((file) => transfer.items.add(file));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
