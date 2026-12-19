/**
 * The note dialog for someone who may change the note: reading view and editor behind one
 * switch, the footer that follows the view, and the save path.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { openModal as openSharedModal, closeModal, btnError, reportFieldError, captureModalContext, decorateFooterDelete, dialogInitialFocus, refreshDirtySnapshot } from '/components/modal.js';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.js';
import { renderMarkdownToolbar, wireMarkdownToolbar } from '/utils/markdown-toolbar.js';
import { wireInteractiveReadTables } from '/utils/markdown-table-editor.ts';
import { formSwitchRowHtml } from '/settings/components.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { errorSentence } from '/utils/friendly-error.js';
import { showToast } from '/utils/toast-show.js';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { state } from '../state.ts';
import { NOTE_COLORS, NOTE_COLOR_NAMES, hostedHere, mayChange, readOnly } from '../common.ts';
import { dropGoneNote, notifyAwayChanged } from '../data.ts';
import { toggleCheck } from '../checklist.ts';
import { renderNoteReadHtml } from '../views/read.ts';
import { renderNotesAndFilters } from '../views/grid.ts';
import { deleteNote } from '../actions.ts';
import { renderAccessFields, readAccessFields } from './access-fields.ts';
import { renderCategoryEditor, wireCategoryPicker } from './category-picker.ts';
import { openNoteReadModal } from './read.ts';
import type { Note, NoteModalOptions } from '../types.ts';

type View = 'read' | 'edit';

/** The body of the dialog: switch, reading pane, editor pane and footer. */
function noteModalMarkup(note: Note | null, { isEdit, selColor, initialView }: { isEdit: boolean; selColor: string; initialView: View }) {
  // LESEN | BEARBEITEN ALS TEXT (Critique R24 G4-Notizen-P3-1, D3): Reiter
  // tragen ihr Wort, kein Zeichen davor - das Buch und der Stift wiederholten
  // nur, was das Wort sagt.
  return html`
    <div class="note-modal" data-view="${initialView}" data-note-id="${isEdit ? note!.id : nothing}" style="--note-color:${selColor};">
      <div class="note-mode-switch" role="tablist" aria-label="${t('notes.modeSwitchLabel')}">
        <button type="button" id="note-tab-read" class="sub-tab${initialView === 'read' ? ' sub-tab--active' : ''}"
                role="tab" aria-selected="${initialView === 'read' ? 'true' : 'false'}"
                aria-controls="note-pane-read" tabindex="${initialView === 'read' ? '0' : '-1'}" data-view="read">
          <span class="sub-tab__label">${t('notes.modeRead')}</span>
        </button>
        <button type="button" id="note-tab-edit" class="sub-tab${initialView === 'edit' ? ' sub-tab--active' : ''}"
                role="tab" aria-selected="${initialView === 'edit' ? 'true' : 'false'}"
                aria-controls="note-pane-edit" tabindex="${initialView === 'edit' ? '0' : '-1'}" data-view="edit">
          <span class="sub-tab__label">${t('notes.modeEdit')}</span>
        </button>
      </div>

      <div class="note-read-view" id="note-pane-read" data-pane="read" role="tabpanel"
           aria-labelledby="note-tab-read" tabindex="-1" ?hidden=${initialView !== 'read'}>
        ${isEdit ? renderNoteReadHtml(note!.content, { live: true, editableTables: true, categories: note!.categories || [], note }) : nothing}
      </div>

      <div class="note-edit-view" id="note-pane-edit" data-pane="edit" role="tabpanel"
           aria-labelledby="note-tab-edit" ?hidden=${initialView !== 'edit'}>
    <!-- DER EDITOR IST EINE ARBEITSFLAECHE (Critique 2026-10-05, R16). Titel
         und Text standen als zwei Formularfelder mit Label untereinander, das
         Textfeld sechs Zeilen hoch (160px) und mobil ab y=534 - unter der
         Tastaturlinie. Der Dialog ist fuer genau dieses Feld da. Die Labels
         bleiben als Namen (sr-only), der Platzhalter sagt Sehenden dasselbe;
         das Textfeld traegt die Mindesthoehe der Flaeche (notes.css,
         .note-editor__text). -->
    <div class="form-group note-editor__title">
      <label class="form-label sr-only" for="note-title">${t('notes.titleLabel')}</label>
      <input type="text" class="form-input note-editor__title-input" id="note-title"
             placeholder="${t('notes.titleLabel')}" ${fieldDefault(isEdit && note!.title ? note!.title : '')}>
    </div>
    <div class="form-group note-editor">
      <label class="form-label sr-only" for="note-content">${t('notes.contentLabel')} <span class="form-label__hint">${t('notes.contentMarkdownHint')}</span></label>
      ${foreign(renderMarkdownToolbar())}
      <textarea class="form-input note-editor__text" id="note-content" rows="12"
                placeholder="${t('notes.contentPlaceholder')}" .defaultValue=${isEdit ? note!.content : ''}></textarea>
    </div>
    ${renderCategoryEditor(isEdit ? (note!.categories || []).map((category) => category.id) : [])}
    ${advancedSectionMarkup(html`
      <div class="form-group">
        <span class="form-label" id="note-color-label">${t('notes.colorLabel')}</span>
        ${foreign(colorPickerHtml({ id: 'note-color', value: selColor, labelledBy: 'note-color-label', custom: false,
          options: NOTE_COLORS.map((c) => ({ value: c, label: NOTE_COLOR_NAMES()[c] })) }))}
      </div>
      <div class="form-group">
        ${foreign(formSwitchRowHtml({ label: t('notes.pinnedLabel'), checked: Boolean(isEdit && note!.pinned), attrs: { id: 'note-pinned' } }))}
      </div>
      ${renderAccessFields(isEdit ? note : null)}`,
      { open: isEdit && (!!note!.pinned || (!!note!.color && note!.color !== NOTE_COLORS[0])
        || note!.visibility === 'private' || !!note!.locked) })}
      </div>

      <div class="modal-panel__footer modal-panel__footer--plain note-modal__footer">
        ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="note-modal-delete">
          <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
        </button>` : nothing}
        <button type="button" class="btn btn--secondary" id="note-modal-cancel" data-editor-only>${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="note-modal-save" data-editor-only>${isEdit ? t('common.save') : t('common.add')}</button>
        ${isEdit ? html`<button type="button" class="btn btn--primary" id="note-modal-edit" data-reader-only>
          <i data-lucide="pencil" class="icon-md" aria-hidden="true"></i><span class="btn__label">${t('common.edit')}</span>
        </button>` : nothing}
      </div>
    </div>`;
}

/**
 * Reader/Editor-Umschalter (#507): beide Panes bleiben im DOM, damit
 * Dirty-Check und Feld-Verdrahtung intakt bleiben und der Toggle nichts
 * verwirft. Die Leseansicht wird bei jedem Wechsel aus den Live-Feldern
 * neu gerendert, spiegelt also ungespeicherte Änderungen.
 */
function wireModeSwitch(panel: HTMLElement, { note, isEdit, initialView }: { note: Note | null; isEdit: boolean; initialView: View }) {
  const noteModal   = panel.querySelector<HTMLElement>('.note-modal')!;
  const readPane    = panel.querySelector<HTMLElement>('[data-pane="read"]')!;
  const editPane    = panel.querySelector<HTMLElement>('[data-pane="edit"]')!;
  const editorOnly  = [...panel.querySelectorAll<HTMLElement>('[data-editor-only]')];
  const readerOnly  = [...panel.querySelectorAll<HTMLElement>('[data-reader-only]')];
  const titleEl     = document.getElementById('shared-modal-title');
  const modeTabs    = [...panel.querySelectorAll<HTMLElement>('.note-mode-switch .sub-tab')];
  // Lesen/Bearbeiten gleitet wie jede Segment-Leiste (D8); die Kapsel
  // folgt `sub-tab--active` aus setView() von selbst.
  const modeSwitch = panel.querySelector<HTMLElement>('.note-mode-switch');
  if (modeSwitch) attachSegmentIndicator(modeSwitch);
  const viewTitle   = panel.querySelector<HTMLInputElement>('#note-title')!;
  const viewContent = panel.querySelector<HTMLTextAreaElement>('#note-content')!;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // DER FUSS FOLGT DEM DETAIL-FUSS-KANON (Critique R22, D20): in der
  // Leseansicht wie das Leseblatt der Kontakte - Loeschen am Anfang,
  // Bearbeiten gefuellt mit Stift am Ende; im Editor wie jeder Dialogfuss -
  // Loeschen, Abbrechen, Speichern. Loeschen ist in beiden Ansichten
  // derselbe umrandete Knopf mit Wort (R24, G0-Shell-P3-1: EINE
  // Loeschen-Form app-weit, `danger-ghost` ist entfallen).
  const deleteBtn = panel.querySelector('#note-modal-delete');
  function syncFooter(view: View) {
    editorOnly.forEach((el) => { el.style.display = view === 'read' ? 'none' : ''; });
    readerOnly.forEach((el) => { el.style.display = view === 'read' ? '' : 'none'; });
    // Lesend steht Loeschen mobil mit Wort, im Editor als Papierkorb neben
    // Abbrechen/Speichern (R23, modal.js `--delete-worded`).
    decorateFooterDelete(deleteBtn?.closest('.modal-panel__footer') ?? null);
  }

  function animatePane(pane: HTMLElement) {
    if (reduceMotion) return;
    pane.classList.remove('note-pane--enter');
    void pane.offsetWidth; // Reflow: Animation bei jedem Wechsel neu starten
    pane.classList.add('note-pane--enter');
  }

  // Header spiegelt den Titel live (deckt auch Create ab, wo der Header sonst
  // bis zur ersten Vorschau „Neue Notiz" bliebe). Fallback je nach Modus.
  function syncHeaderTitle() {
    if (!titleEl) return;
    titleEl.textContent = viewTitle.value.trim() || (isEdit ? t('notes.viewNote') : t('notes.newNote'));
  }

  function setView(view: View, { focusField = false } = {}) {
    noteModal.dataset.view = view;
    readPane.hidden = view !== 'read';
    editPane.hidden = view !== 'edit';
    // Abbrechen/Speichern sind nur im Editor sinnvoll. Löschen bleibt in
    // beiden Modi stehen: zuvor verschwand die Fußzeile im Lese-Modus
    // komplett, wodurch die geöffnete Notiz keine einzige Objektaktion mehr
    // anbot — anders als das Aufgaben-Modal, das Löschen inline führt.
    // Im Lese-Modus steht rechts "Bearbeiten" als Primaerknopf: sonst war
    // "Loeschen" die einzige und damit lauteste Fussaktion (Critique
    // 2026-09-26) - die zerstoerende Handlung als Hauptweg.
    // Der Umschalter verschwindet in der Leseansicht (notes.css, EIN Weg
    // zum Bearbeiten). Stand der Fokus auf seinem Reiter "Lesen", fiele
    // er mit dem Reiter auf <body> - er geht auf den Knopf, der jetzt
    // der Weg zurueck ist.
    const focusWasOnSwitch = view === 'read' && modeSwitch?.contains(document.activeElement);
    syncFooter(view);
    if (focusWasOnSwitch) (panel.querySelector<HTMLElement>('#note-modal-edit') ?? readPane).focus();
    modeTabs.forEach((b) => {
      const on = b.dataset.view === view;
      b.classList.toggle('sub-tab--active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    if (view === 'read') {
      // Live-Spiegelung: Farbe aus dem aktiven Swatch, Inhalt frisch gerendert
      // — Lesemodus zeigt ungespeicherte Änderungen.
      const c = panel.querySelector<HTMLInputElement>('#note-color')?.value;
      if (c) noteModal.style.setProperty('--note-color', c);
      syncHeaderTitle();
      // Bedienbar nur, solange der Lesemodus den gespeicherten Stand zeigt:
      // sobald im Editor etwas Ungespeichertes steht, zaehlen dessen Zeilen
      // anders als die der Notiz auf dem Server (#704).
      draw(readPane, renderNoteReadHtml(viewContent.value, {
        live: isEdit && viewContent.value === note!.content,
        editableTables: true,
        note,
        categories: [...panel.querySelectorAll<HTMLInputElement>('input[name="note-category"]:checked')]
          .map((input) => state.categories.find((category) => Number(category.id) === Number(input.value)))
          .filter((category) => category !== undefined),
      }));
      animatePane(readPane);
    } else {
      animatePane(editPane);
      // Cursor nur bei bewusster Maus-Aktivierung ins Textfeld setzen; bei
      // Pfeiltasten-Navigation bleibt der Fokus auf der Tab-Pille (roving),
      // sonst würde der Textarea-Fokus das Tablist-Verhalten brechen.
      if (focusField) setTimeout(() => viewContent.focus(), 30);
    }
  }
  // Haken im Lesemodus (#704). Der Handler haengt am Pane und nicht an den
  // Kaestchen: die werden bei jedem Moduswechsel neu gezeichnet, der Pane
  // bleibt. Nach dem Umschalten traegt der Textarea den neuen Stand mit,
  // sonst zeigte ein Wechsel in den Editor den Haken nicht mehr.
  readPane.addEventListener('click', async (e) => {
    const box = (e.target as Element).closest<HTMLElement>('.note-md-box[data-md-line]');
    if (!box || !isEdit) return;
    await toggleCheck(note!.id, box);
    const fresh = state.notes.find((n) => n.id === note!.id);
    if (fresh) {
      note!.content = fresh.content;
      if (viewContent.value !== fresh.content) viewContent.value = fresh.content;
    }
  });

  const redrawReadPane = () => {
    draw(readPane, renderNoteReadHtml(viewContent.value, {
      live: isEdit && viewContent.value === note!.content,
      editableTables: true,
      note,
      categories: [...panel.querySelectorAll<HTMLInputElement>('input[name="note-category"]:checked')]
        .map((input) => state.categories.find((category) => Number(category.id) === Number(input.value)))
        .filter((category) => category !== undefined),
    }));
  };

  wireInteractiveReadTables(readPane, {
    getContent: () => viewContent.value,
    async applyContent(nextContent) {
      const prevContent = viewContent.value;
      const wasSavedState = isEdit && prevContent === note!.content;
      viewContent.value = nextContent;
      viewContent.dispatchEvent(new Event('input', { bubbles: true }));
      if (!wasSavedState) {
        redrawReadPane();
        return;
      }
      const prevSaved = note!.content;
      note!.content = nextContent;
      redrawReadPane();
      try {
        const res = await api.put(`/notes/${note!.id}`, { content: nextContent });
        note!.content = res.data.content;
        const idx = state.notes.findIndex((n) => n.id === note!.id);
        if (idx !== -1) state.notes[idx] = res.data;
        if (viewContent.value !== res.data.content) {
          viewContent.value = res.data.content;
          viewContent.dispatchEvent(new Event('input', { bubbles: true }));
        }
        refreshDirtySnapshot();
        redrawReadPane();
        renderNotesAndFilters({ motion: false });
        if (!hostedHere()) await notifyAwayChanged();
      } catch (err) {
        note!.content = prevSaved;
        viewContent.value = prevContent;
        viewContent.dispatchEvent(new Event('input', { bubbles: true }));
        redrawReadPane();
        showToast(errorSentence(err), 'danger');
        dropGoneNote(err, note!.id);
      }
    },
  });

  // Initialen Footer-Zustand an die Startansicht angleichen.
  syncFooter(initialView);
  panel.querySelector('#note-modal-edit')?.addEventListener('click', () => {
    setView('edit', { focusField: true });
  });
  viewTitle.addEventListener('input', syncHeaderTitle);

  panel.querySelector('#note-modal-delete')?.addEventListener('click', () => {
    deleteNote(note!.id);
  });

  // Umschalt-Buttons + WAI-ARIA-Tablist-Tastatur (Pfeile/Home/End), konsistent
  // mit der geteilten .sub-tab-Grammatik (Budget-Scope, Kitchen-Tabs).
  modeTabs.forEach((tab, i) => {
    // Maus-Klick auf „Bearbeiten“ setzt den Cursor ins Textfeld (Produktivität);
    // „Lesen“ nicht. Pfeiltasten (unten) halten den Fokus auf der Pille.
    tab.addEventListener('click', () => setView(tab.dataset.view as View, { focusField: tab.dataset.view === 'edit' }));
    tab.addEventListener('keydown', (e) => {
      let ni = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') ni = (i + 1) % modeTabs.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ni = (i - 1 + modeTabs.length) % modeTabs.length;
      else if (e.key === 'Home') ni = 0;
      else if (e.key === 'End') ni = modeTabs.length - 1;
      if (ni === null) return;
      e.preventDefault();
      setView(modeTabs[ni].dataset.view as View);
      modeTabs[ni].focus();
    });
  });

  // Fokus beim Öffnen im Lese-Modus auf die aktive Umschalt-Pille (statt auf
  // den Schließen-Button, wo openModal sonst landet). Ein Bedienelement ist
  // der bessere erste Stopp als der große Lese-Container — kleiner Fokusring,
  // sauberer SR-Einstieg in den Lese/Bearbeiten-Umschalter.
  if (initialView === 'read') {
    setTimeout(() => panel.querySelector<HTMLElement>('.note-mode-switch .sub-tab--active')?.focus(), 80);
  }
}

/**
 * Closes the editor after a save, as soon as it is the dialog in front. Answers whether the
 * editor is still the open one (`editorIsCurrent`).
 */
function savedEditorCloser(panel: HTMLElement, isClosed: () => boolean) {
  const editorIsCurrent = () => !isClosed() && panel.isConnected;
  const editorOverlay = panel.closest<HTMLElement>('.modal-overlay');
  const editorOwnsModalSlot = () => (
    editorIsCurrent()
    && !editorOverlay?.inert
    && document.getElementById('shared-modal-overlay') === editorOverlay
  );

  function closeSavedEditorWhenActive() {
    if (!editorIsCurrent()) return;
    if (editorOwnsModalSlot()) {
      closeModal({ force: true });
      return;
    }

    // The dirty guard parks this editor as an inert, still-connected
    // overlay while its confirmation owns the shared slot. A completed
    // save must not answer that question for the user. If they cancel the
    // discard, close the now-saved editor only after it becomes active
    // again; confirming the discard closes it through the normal path.
    if (!editorOverlay?.inert) return;
    const resumeObserver = new MutationObserver(() => {
      if (!editorIsCurrent()) {
        resumeObserver.disconnect();
      } else if (editorOwnsModalSlot()) {
        resumeObserver.disconnect();
        closeModal({ force: true });
      }
    });
    resumeObserver.observe(editorOverlay, { attributes: true, attributeFilter: ['id', 'inert'] });
  }

  return { editorIsCurrent, closeSavedEditorWhenActive };
}

export function openNoteModal({ mode, note = null }: NoteModalOptions) {
  // Der Riegel steht VOR jeder Vorbereitung: der Anlegeweg entfaellt ganz, ein
  // bestehender Zettel geht als Leseansicht auf.
  if (readOnly() || (mode === 'edit' && note && !mayChange(note))) {
    if (mode === 'edit' && note) openNoteReadModal(note);
    return;
  }
  const isEdit      = mode === 'edit';
  const selColor    = (isEdit ? note!.color : null) || NOTE_COLORS[0];
  // Bestehende Notizen können Farben außerhalb der Palette tragen (Alt-Daten,
  // frühere Paletten): der Farbwaehler zeigt sie als eigenen, gewaehlten
  // Swatch (colorPickerHtml), statt sie still zu ersetzen.
  // Bestehende Notizen öffnen im Lese-Modus (#507); neue direkt im Editor.
  const initialView: View = isEdit ? 'read' : 'edit';
  let editorClosed = false;

  const view = noteModalMarkup(note, { isEdit, selColor, initialView });

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit && note!.title && note!.title.trim() ? note!.title : (isEdit ? t('notes.viewNote') : t('notes.newNote')),
    mount: (body: HTMLElement) => draw(body, view),
    // Eine bestehende Notiz oeffnet lesend: am Finger nimmt der Titel den
    // Fokus, keine Tastatur ueber dem Text (D4, R23 D13).
    initialFocus: dialogInitialFocus(isEdit),
    // 'lg' statt 'md' (#826): eine Notiz ist fast nur Textflaeche und bekam
    // dieselbe Breite wie ein Formular aus vier kurzen Feldern. Das ist der
    // Dialog, der einheitlich ist, wo er es nicht sein sollte. 'lg' (680px) ist
    // dabei die Groesse, die das Haus fuer inhaltsreiche Dialoge schon fuehrt
    // (Dokumente, Kontakte, Einkauf, Budget) - keine neue Zahl. 'xl' waere zu
    // weit: bei 960px wird die Zeile zum Lesen wie zum Schreiben zu lang, und
    // die Leseansicht derselben Notiz haengt an derselben Breite.
    size: 'lg',
    onClose() {
      editorClosed = true;
    },
    onSave(panel: HTMLElement) {
      wireModeSwitch(panel, { note, isEdit, initialView });

      // Die Notizfarbe ist der geteilte Waehler (utils/color-picker.js,
      // Critique R24 E6) - kuratierte Pastelltoene als Kartengrund, deshalb
      // ohne "Eigene": auf einem frei gewaehlten Grund gibt es keine Tinte.
      wireColorPicker(panel);

      // Formatierungs-Toolbar (geteilt mit den Aufgaben-Notizen, #731)
      const textarea = panel.querySelector<HTMLTextAreaElement>('#note-content');
      wireMarkdownToolbar(panel, textarea!);

      const saveButton = panel.querySelector<HTMLButtonElement>('#note-modal-save')!;
      let noteSavePending = false;
      const { editorIsCurrent, closeSavedEditorWhenActive } = savedEditorCloser(panel, () => editorClosed);
      const picker = wireCategoryPicker(panel, { editorIsCurrent, savePending: () => noteSavePending, saveButton });

      panel.querySelector('#note-modal-cancel')!.addEventListener('click', closeModal as unknown as EventListener);

      saveButton.addEventListener('click', async () => {
        if (!editorIsCurrent() || noteSavePending || picker.createPending()) return;
        const saveBtn = saveButton;
        const title   = panel.querySelector<HTMLInputElement>('#note-title')!.value.trim() || null;
        const cnt     = panel.querySelector<HTMLTextAreaElement>('#note-content')!.value.trim();
        const color   = panel.querySelector<HTMLInputElement>('#note-color')?.value || NOTE_COLORS[0];
        const pinned  = panel.querySelector<HTMLInputElement>('#note-pinned')!.checked ? 1 : 0;
        const category_ids = [...panel.querySelectorAll<HTMLInputElement>('input[name="note-category"]:checked')]
          .map((input) => Number(input.value));

        if (!cnt) {
          // Fehler am Feld statt als ortloser Toast (geteiltes Muster, Critique P1).
          reportFieldError(panel.querySelector('#note-content'), t('common.contentRequired'));
          return;
        }

        noteSavePending = true;
        const dialog = captureModalContext();
        picker.createButton.disabled = true;
        saveBtn.disabled    = true;
        saveBtn.textContent = '…';

        try {
          if (mode === 'create') {
            const res = await api.post('/notes', { title, content: cnt, color, pinned, category_ids, ...readAccessFields(panel) });
            state.notes.unshift(res.data);
          } else {
            const res = await api.put(`/notes/${note!.id}`, { title, content: cnt, color, pinned, category_ids, ...readAccessFields(panel) });
            const idx = state.notes.findIndex((n) => n.id === note!.id);
            if (idx !== -1) state.notes[idx] = res.data;
            state.notes.sort((a, b) => b.pinned - a.pinned);
          }
          closeSavedEditorWhenActive();
          renderNotesAndFilters({ motion: true });
          showToast(mode === 'create' ? t('notes.createdToast') : t('notes.savedToast'), 'success');
          // Ueber einer fremden Seite frischt diese sich auf (openNewNote).
          if (!hostedHere()) await notifyAwayChanged();
        } catch (err) {
          showToast(errorSentence(err), 'danger');
          // Die Notiz gibt es nicht mehr (#1909): nichts mehr zu speichern -
          // der Editor geht zu, solange er der offene ist.
          if (isEdit && dropGoneNote(err, note!.id)) {
            noteSavePending = false;
            if (editorIsCurrent()) closeModal({ force: true, context: dialog });
            return;
          }
          if (!editorIsCurrent()) return;
          // Eine gewaehlte Kategorie ist inzwischen weg: der Editor bleibt
          // offen, die Kategorien kommen frisch, und was es nicht mehr gibt,
          // faellt aus der Auswahl.
          if ((err as { data?: { reason?: string } })?.data?.reason === 'notes_selected_category_not_found') await picker.offerCurrentCategories();
          if (!editorIsCurrent()) return;
          btnError(saveBtn);
          noteSavePending = false;
          picker.createButton.disabled = false;
          saveBtn.disabled    = false;
          saveBtn.textContent = isEdit ? t('common.save') : t('common.add');
        }
      });
    },
  });
}
