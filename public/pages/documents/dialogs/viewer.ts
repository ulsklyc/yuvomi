/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { html, nothing } from 'lit-html';
import { directive } from 'lit-html/directive.js';
import { openModal as openSharedModal } from '/components/modal/index.ts';
import { lastInputWasKeyboard } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { draw, foreign, ElementAttributes, type Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { previewKind } from '/utils/document-preview.ts';
import { fileShareSupport } from '/utils/web-share.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { hidesPrivacyControls } from '/utils/household.ts';
import { installPopoverMenus, popoverMenuHtml } from '/utils/popover-menu.ts';
import { documentStorageBackend } from '/utils/document-thumbs.ts';
import { readRowHtml } from '/utils/read-row.ts';
import { DOCUMENT_DEFAULT_VISIBILITY, folderRepeatsCategory } from '/utils/document-facets.ts';
import { openPaperlessTags } from '/components/paperless-tags.ts';
import { docState, docHooks, state } from '../state.ts';
import { mayManage } from '../access.ts';
import { categoryLabels, CATEGORY_ICONS, formatFileSize, SHARE_NOTE_KEYS } from '../common.ts';
import { renderPdfPages, replaceUnreadablePdf } from './viewer-pdf.ts';
import { expiryViewerMarkup, subjectMetaMarkup } from '../views/card.ts';
import { filteredDocuments } from '../views/list.ts';
import type { FamilyDocument } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

// --------------------------------------------------------
// Document Viewer
// --------------------------------------------------------

/**
 * Was der Bearbeiten-Dialog zeigt und der Betrachter sonst nicht: Beschreibung,
 * Sichtbarkeit samt freigegebenen Personen, Erinnerungs-Vorlauf und der
 * Archiv-Status. Wer das Dokument verwalten darf, findet das hinter dem Stift.
 * Fuer alle anderen - `read` aufs Modul oder ein fremdes Dokument - ist der
 * Betrachter die Leseansicht (Regel 9 in utils/module-access.ts): die Werte
 * stehen dort, wo der Tipp ohnehin landet, mit den Beschriftungen des Dialogs.
 * Name, Kategorie, Ordner, Groesse und Ablauf traegt die Meta-Zeile schon.
 *
 * Die Sichtbarkeit folgt derselben Haushaltsregel wie das Feld im Dialog
 * (hidesPrivacyControls): wo es dort nicht steht, steht es hier nicht.
 */
export function viewerDetailsMarkup(doc: FamilyDocument): Markup {
  if (mayManage(doc)) return nothing;
  const names = (doc.allowed_member_ids || [])
    .map((id: number) => [...(state.directory ?? []), ...state.members].find((person) => Number(person.id) === Number(id))?.display_name)
    .filter(Boolean);
  const showsPrivacy = !hidesPrivacyControls('documents');
  const rows = [
    readRowHtml({ icon: 'align-left', label: t('documents.descriptionLabel'), value: doc.description || '', multiline: true }),
    showsPrivacy
      ? readRowHtml({ icon: doc.visibility === 'private' ? 'lock' : 'users', label: t('documents.visibilityLabel'), value: t(`documents.visibility.${doc.visibility || DOCUMENT_DEFAULT_VISIBILITY}`) })
      : '',
    showsPrivacy && doc.visibility === 'restricted'
      ? readRowHtml({ icon: 'user-check', label: t('documents.allowedMembersLabel'), value: names.join(', ') })
      : '',
    doc.expires_at && doc.expiry_reminder_days != null
      ? readRowHtml({ icon: 'bell', label: t('documents.expiryReminderLabel'), value: String(doc.expiry_reminder_days) })
      : '',
    doc.status === 'archived'
      ? readRowHtml({ icon: 'archive', label: t('documents.statusLabel'), value: t('documents.statusArchived') })
      : '',
  ].filter((row) => row.trim());
  // `.detail-view__rows` stellt den Abstand der geteilten Lesezeilen
  // (detail-view.css), wie in den Leseansichten von Geburtstagen und Einkauf.
  return rows.length ? html`<div class="document-viewer__details detail-view__rows">${rows.map((row) => foreign(row))}</div>` : nothing;
}

/**
 * Die Nachbarn eines Dokuments in der SICHTBAREN Liste (Filter, Suche,
 * Sortierung - dieselbe Folge wie drawDocuments). Kein Umlauf am Ende: ein
 * stiller Sprung vom letzten zum ersten Beleg laese sich als "die Liste ist
 * kuerzer, als ich dachte".
 */
function viewerNeighbours(doc: FamilyDocument) {
  const docs = filteredDocuments();
  const index = docs.findIndex((item) => String(item.id) === String(doc.id));
  if (index < 0) return { prev: null, next: null };
  return { prev: docs[index - 1] ?? null, next: docs[index + 1] ?? null };
}

/** Die Pfeiltaste, die auf "zurueck" zeigt - in RTL rechts (wie die Zeitraum-Stepper). */
function viewerStepKeys() {
  const rtl = typeof document !== 'undefined' && document.documentElement?.dir === 'rtl';
  return rtl ? { prev: 'ArrowRight', next: 'ArrowLeft' } : { prev: 'ArrowLeft', next: 'ArrowRight' };
}

/** @param {HTMLElement} panel */
function bindViewerMenu(panel: HTMLElement) {
  installPopoverMenus(panel);
  /** @type {Record<string, string>} */
  const VIEWER_MENU_TARGETS: Record<string, string> = {
    'viewer-tags': '[data-action="paperless-tags"]',
    'viewer-dms': '.doc-viewer__dms-link',
    'viewer-open-tab': 'a.document-viewer__action[target="_blank"]',
    'viewer-edit': '[data-action="edit-document"]',
    'viewer-share': '[data-action="share"]',
    'viewer-download': '[data-viewer-download]',
  };
  const menu = /** @type {HTMLElement | null} */ (panel.querySelector<HTMLElement>('#document-viewer-more-menu'));
  if (!menu) return;
  menu.addEventListener('click', (event) => {
    const item = event.target instanceof Element ? event.target.closest('.popover-menu__item[data-action]') : null;
    const selector = item instanceof HTMLElement ? VIEWER_MENU_TARGETS[item.dataset.action ?? ''] : null;
    const target = selector ? panel.querySelector(selector) : null;
    if (!(target instanceof HTMLElement) || target.matches(':disabled')) return;
    menu.hidePopover?.();
    target.click();
  });
}

/**
 * @param {Record<string, any>} doc
 * @param {object} [carry]
 * @param {Element|null} [carry.opener] - beim Blaettern der Ausloeser in der
 *   Liste, den der vorige Betrachter weiterreicht
 */
export function openDocumentViewer(doc: FamilyDocument, { opener: listOpener = null }: { opener?: HTMLElement | null } = {}) {
  const paperless = documentStorageBackend(doc) === 'dms' && doc.dms_provider === 'paperless';
  const categoryLabel = categoryLabels()[doc.category as string] || doc.category;
  const previewUrl = `/api/v1/documents/${doc.id}/preview`;
  const downloadUrl = `/api/v1/documents/${doc.id}/download`;
  // Defense-in-Depth: nur http(s)-Deep-Links rendern, niemals javascript:/data:-Schemata
  // (zusätzlich zur serverseitigen base_url-Validierung bei der DMS-Account-Anlage).
  const externalUrl = documentStorageBackend(doc) === 'dms' && /^https?:\/\//i.test(doc.external_url || '')
    ? doc.external_url
    : '';

  // pdf.js-Viewer hält Worker + Dokument im Speicher; beim Schließen freigeben.
  let pdfTeardown: (() => void) | null = null;
  // Der Fokus-Waechter des eingebauten PDF-Betrachters (keepFocusOutOfUnclickedPdf).
  let releasePdfFocus: (() => void) | null = null;

  // Teilen über das Teilen-Menü des Geräts (D#1014). Ob es geht, steht beim
  // Öffnen fest - utils/web-share.ts beantwortet Typ und Browser in einer
  // Probe, ohne ein Byte zu laden. Nur dann wird die Datei geholt, und zwar
  // im Hintergrund: der spätere Klick muss DIREKT in navigator.share() münden,
  // ein await zwischen Klick und share() verbraucht auf iOS die transiente
  // Nutzeraktivierung und das Teilen-Menü öffnet sich nicht. Wo Teilen nicht
  // geht, steht kein toter Knopf (#962), sondern eine Zeile, die sagt warum;
  // Download bleibt der Weg, der überall funktioniert. Die Zeile bekommt kein
  // Teilen: dort zählt der Klick sofort, und die Datei erst zu holen hieße
  // jede Zeile in den Speicher zu laden. Das ist die Form, die der Melder
  // selbst vorgeschlagen hat.
  const shareSupport = fileShareSupport(doc);
  const shareAbort = new AbortController();
  let shareFile: File | null = null;
  // Der Ausloeser des Betrachters - fuer den Wechsel nach "Bearbeiten" und das
  // Blaettern (unten). Nach einem Schritt ist der fokussierte Knopf einer des
  // VORIGEN Betrachters, der mit ihm verschwindet; dann gilt der Ausloeser in
  // der Liste, den der vorige Betrachter weiterreicht (Codex zu #2142).
  const trigger = document.activeElement as HTMLElement | null;
  const opener = listOpener ?? trigger;
  // Per Tastatur geoeffnet? Die letzte Eingabe sagt es (modal.js,
  // lastInputWasKeyboard) - derselbe Zeuge wie der Erstfokus der Dialoge. Der
  // `:focus-visible` des Ausloesers taugte nicht: nach einem Seitenwechsel
  // traegt ihn die Seitenwurzel auch nach einem Mausklick (R23 S6/S11). Beim
  // Blaettern zaehlt der Knopf oder die Taste des Schritts, nicht die Liste.
  const openedByKeyboard = lastInputWasKeyboard();

  // VOR UND ZURUECK IM BETRACHTER (Critique R21, Persona Alex): wer zehn
  // Belege durchsieht, musste je Dokument schliessen und das naechste oeffnen.
  // Die Nachbarn sind die der sichtbaren Liste (Filter, Suche, Sortierung).
  const { prev: prevDoc, next: nextDoc } = viewerNeighbours(doc);
  const stepKeys = viewerStepKeys();

  // NACH EINEM SCHRITT DEN FOKUS VORHER AN DEN AUSLOESER IN DER LISTE (Codex
  // zu #2142) - derselbe Weg wie "Bearbeiten" unten: openModal() merkt sich
  // document.activeElement als Ausloeser des neuen Dialogs, und das waere
  // sonst der Knopf des vorigen Betrachters, der mit ihm verschwindet; nach
  // dem Schliessen stuende der Fokus auf der Seitenwurzel statt in der Liste.
  // Es ist die Zeile, aus der der ERSTE Betrachter kam, nicht die des zuletzt
  // gezeigten Dokuments: hinter dem modalen Dialog ist die Liste inert und
  // nimmt keinen neuen Fokus an - das braeuchte einen Rueckgabe-Weg in modal.js.
  if (listOpener?.isConnected && listOpener !== document.body) listOpener.focus();

  // Die Vorlage entsteht beim Oeffnen, wie zuvor der String: Rechte und
  // Seitenstand gelten von diesem Augenblick, nicht erst vom Zeichnen.
  const view = html`
      <div class="document-viewer" id="document-viewer-root">
        <div class="document-viewer__meta">
          ${/* SCHMAL IST DER META-BLOCK EINE ZEILE, DIE AUFKLAPPT (R17 Schritt 5,
                Critique 2026-10-07 A6 P2). Gemessen 390x844: 172px Meta ueber
                einem 460px hohen Dokument, davon 53px der Hinweis, warum Teilen
                nicht geht. Der Knopf nennt die Kategorie und klappt Ordner,
                Groesse, Ablauf, Hinweis und Lesezeilen auf; die Aktionen
                daneben und ein Ablauf in Warnfarbe bleiben stehen. Ab 640px
                ist er unsichtbar und alles steht da wie bisher
                (documents.css). Der Hinweis selbst bleibt: SPEC.md (D#1014)
                sagt ihn zu - er steht nur nicht mehr dauerhaft im Bild. */ nothing}
          <button type="button" class="btn btn--ghost btn--sm document-viewer__info-toggle"
                  aria-expanded="false" aria-controls="document-viewer-root"
                  aria-label="${t('common.showDetails')}" title="${t('common.showDetails')}">
            <i data-lucide="${CATEGORY_ICONS[doc.category as keyof typeof CATEGORY_ICONS] || 'folder'}" aria-hidden="true"></i>
            <span>${categoryLabel}</span>
            <i data-lucide="chevron-down" class="document-viewer__info-chevron" aria-hidden="true"></i>
          </button>
          <span class="document-viewer__category"><i data-lucide="${CATEGORY_ICONS[doc.category as keyof typeof CATEGORY_ICONS] || 'folder'}" aria-hidden="true"></i>${categoryLabel}</span>
          ${doc.folder_name && !folderRepeatsCategory(doc.folder_name, categoryLabel) ? html`<span><i data-lucide="folder" aria-hidden="true"></i>${doc.folder_name}</span>` : nothing}
          <span>${formatFileSize(doc.file_size)}</span>
          ${expiryViewerMarkup(doc)}
          ${subjectMetaMarkup(doc)}
          ${/* DAS PAAR STEHT ALS PAAR (R22, D11). Am Rand der Liste hielt eine
                leere Luecke die Stelle des fehlenden Pfeils; mobil brach die
                Leiste unter den Kategorie-Knopf, und dort stand "  >" allein
                am Zeilenanfang - ein Pfeil ohne Gegenueber. Jetzt zeigt der
                fehlende Pfeil sich gedimmt (Zeichen, kein Knopf), und das Paar
                steht mobil in der Zeile der Kategorie, die Handlungen darunter.
                Am Desktop bleibt es vor den Handlungen (documents.css). */ nothing}
          ${prevDoc || nextDoc ? html`
          <span class="document-viewer__pager">
            ${prevDoc ? foreign(rowActionHtml({ icon: 'chevron-left', action: 'viewer-prev', label: t('documents.viewerPrevNamed', { name: prevDoc.name }), attrs: { 'aria-keyshortcuts': stepKeys.prev, title: t('documents.viewerPrevNamed', { name: prevDoc.name }) } })) : html`<span class="row-action document-viewer__pager-edge" aria-hidden="true"><i data-lucide="chevron-left" class="icon-md"></i></span>`}
            ${nextDoc ? foreign(rowActionHtml({ icon: 'chevron-right', action: 'viewer-next', label: t('documents.viewerNextNamed', { name: nextDoc.name }), attrs: { 'aria-keyshortcuts': stepKeys.next, title: t('documents.viewerNextNamed', { name: nextDoc.name }) } })) : html`<span class="row-action document-viewer__pager-edge" aria-hidden="true"><i data-lucide="chevron-right" class="icon-md"></i></span>`}
          </span>` : nothing}
          <span class="document-viewer__actions">
            ${paperless ? html`<button type="button" class="btn btn--secondary btn--sm document-viewer__action" data-action="paperless-tags"><i data-lucide="tags" class="icon-md" aria-hidden="true"></i><span>${t('documents.paperless.tags.action')}</span></button>` : nothing}
            ${externalUrl ? html`
            <a class="btn btn--ghost btn--sm doc-viewer__dms-link" href=${safeUrl(externalUrl)} target="_blank" rel="noopener noreferrer">
              <i data-lucide="external-link" class="icon-md" aria-hidden="true"></i>
              ${t('documents.dmsOpenExternal')}
            </a>` : nothing}
            ${/* DIE HANDLUNGEN MIT WORT (Critique R24 G4-Dokumente-P3-3): Oeffnen,
                 Bearbeiten und Teilen standen als nackte Zeichen, Herunterladen
                 als gefuellter Kreis ohne Text. Jetzt Knoepfe der Kapselform mit
                 Zeichen UND Wort; Herunterladen bleibt der eine Primaerknopf, am
                 Ende. Der zugaengliche Name nennt weiter das Dokument. */ nothing}
            ${previewKind(doc.mime_type) === 'pdf' ? html`
            <a class="btn btn--secondary btn--sm document-viewer__action" href=${safeUrl(previewUrl)} target="_blank" rel="noopener noreferrer"
               aria-label="${t('documents.openInTabNamed', { name: doc.name })}">
              <i data-lucide="external-link" class="icon-md" aria-hidden="true"></i><span>${t('documents.viewerOpenInTab')}</span>
            </a>` : nothing}
            ${mayManage(doc) ? html`
            <button type="button" class="btn btn--secondary btn--sm document-viewer__action" data-action="edit-document"
                    aria-label="${t('common.editNamed', { name: doc.name })}">
              <i data-lucide="pencil" class="icon-md" aria-hidden="true"></i><span>${t('common.edit')}</span>
            </button>` : nothing}
            ${shareSupport === 'ok' ? html`
            <button type="button" class="btn btn--secondary btn--sm document-viewer__action" data-action="share" disabled aria-busy="true"
                    aria-label="${t('documents.shareNamed', { name: doc.name })}" title="${t('documents.sharePreparing')}">
              <i data-lucide="share-2" class="icon-md" aria-hidden="true"></i><span>${t('documents.shareAction')}</span>
            </button>` : nothing}
            <a class="btn btn--primary btn--sm document-viewer__action" href=${safeUrl(downloadUrl)} download data-viewer-download
               title=${shareSupport !== 'ok' ? t(SHARE_NOTE_KEYS[shareSupport]) : nothing}>
              <i data-lucide="download" class="icon-md" aria-hidden="true"></i><span>${t('documents.downloadAction')}</span>
            </a>
          </span>
          ${/* SCHMAL STEHEN DIE HANDLUNGEN IM MEHR-MENUE, DER KOPF IST EINE ZEILE
               (Ulas 28.10., S10-F4; Muster Kopf-Werkzeug S5/R16). Vier Knoepfe
               brachen unter Kategorie und Blaettern in eine zweite Zeile - die
               Vorschau begann bei 390px erst bei y206. Die Eintraege tragen
               Zeichen UND Wort und loesen die Knoepfe der breiten Leiste aus
               (ein Weg je Handlung, auch fuer Teilen, das im Tipp bleibt).
               Ab 640px ist das Menue unsichtbar und die Leiste steht. */ nothing}
          <span class="document-viewer__more">${foreign(popoverMenuHtml({
            id: 'document-viewer-more-menu',
            label: t('common.moreActionsNamed', { name: doc.name }),
            triggerClass: 'btn btn--secondary btn--icon document-viewer__more-btn',
            items: [
              ...(paperless ? [{ action: 'viewer-tags', icon: 'tags', label: t('documents.paperless.tags.action') }] : []),
              ...(externalUrl ? [{ action: 'viewer-dms', icon: 'external-link', label: t('documents.dmsOpenExternal') }] : []),
              ...(previewKind(doc.mime_type) === 'pdf' ? [{ action: 'viewer-open-tab', icon: 'external-link', label: t('documents.viewerOpenInTab') }] : []),
              ...(mayManage(doc) ? [{ action: 'viewer-edit', icon: 'pencil', label: t('common.edit') }] : []),
              ...(shareSupport === 'ok' ? [{ action: 'viewer-share', icon: 'share-2', label: t('documents.shareAction'), disabled: true }] : []),
              { action: 'viewer-download', icon: 'download', label: t('documents.downloadAction') },
            ],
          }))}</span>
          ${shareSupport !== 'ok' ? html`<p class="document-viewer__note document-viewer__note--on-demand">${t(SHARE_NOTE_KEYS[shareSupport])}</p>` : nothing}
        </div>
        ${viewerDetailsMarkup(doc)}
        <div class="document-viewer__body" id="document-viewer-body">
          ${renderViewerContent(doc, previewUrl, downloadUrl)}
        </div>
      </div>
    `;
  openSharedModal({
    title: doc.name,
    size: 'xl',
    mount(body: HTMLElement) {
      draw(body, view);
    },
    onClose() {
      if (typeof pdfTeardown === 'function') pdfTeardown();
      releasePdfFocus?.();
      shareAbort.abort();
      shareFile = null;
    },
    onSave(panel) {
      if (window.lucide) window.lucide.createIcons({ el: panel });
      if (shareSupport === 'ok') prepareShare(panel);
      releasePdfFocus = keepFocusOutOfUnclickedPdf(panel, { keyboard: openedByKeyboard });
      // Der Meta-Block klappt schmal auf und zu (documents.css blendet aus,
      // was die Klasse nicht freigibt; ab 640px ist der Knopf unsichtbar).
      const infoToggle = panel.querySelector('.document-viewer__info-toggle');
      infoToggle?.addEventListener('click', () => {
        const open = infoToggle.getAttribute('aria-expanded') !== 'true';
        infoToggle.setAttribute('aria-expanded', String(open));
        panel.querySelector('.document-viewer')?.classList.toggle('document-viewer--info-open', open);
      });
      // BEARBEITEN AUS DEM BETRACHTER (Re-Critique 2026-09-25, Alex). Kein
      // eigenes closeModal(): openModal() ersetzt den offenen Dialog selbst -
      // derselbe Weg wie jeder Modal-zu-Modal-Wechsel, und er haelt EINEN
      // History-Marker (modal.js, #871). Den Fokus vorher an den Ausloeser des
      // Betrachters zurueck: der neue Dialog merkt sich document.activeElement
      // als seinen Ausloeser, und mobil stuende der Fokus sonst noch auf diesem
      // Knopf, der mit der Schliessanimation aus dem DOM faellt - nach dem
      // Speichern landete er dann auf der Seitenwurzel statt an der Zeile.
      panel.querySelector('[data-action="edit-document"]')?.addEventListener('click', () => {
        if (opener?.isConnected && opener !== document.body) opener.focus();
        docHooks.openDocumentModal!(doc);
      });
      wireViewerStage(panel, doc);
      panel.querySelector('[data-action="paperless-tags"]')?.addEventListener('click', () => {
        const tagOpener = /** @type {HTMLElement | null} */ (opener);
        if (tagOpener?.isConnected && tagOpener !== document.body) tagOpener.focus();
        openPaperlessTags({ path: `/documents/dms/paperless/documents/${doc.id}/tags`, title: doc.name,
          onSaved: () => openDocumentViewer(doc, { opener }) });
      });
      // Das Mehr-Menue (schmal) loest die Knoepfe der Leiste aus - ein Weg je
      // Handlung. Synchron im Tipp: Teilen und Herunterladen brauchen die
      // Nutzeraktivierung des Klicks.
      bindViewerMenu(panel);
      // Vor/Zurueck: die Knoepfe und die Pfeiltasten, die auf sie zeigen
      // (RTL gespiegelt). Nicht aus einem Feld oder der PDF-Seitenleiste heraus
      // - dort gehoeren die Pfeile dem Element.
      // Der Schritt reicht den Ausloeser in der Liste weiter (Codex zu #2142,
      // der Fokus geht vor dem naechsten Dialog an ihn - siehe dort).
      const step = (target: FamilyDocument | null) => { if (target) openDocumentViewer(target, { opener }); };
      panel.querySelector('[data-action="viewer-prev"]')?.addEventListener('click', () => step(prevDoc));
      panel.querySelector('[data-action="viewer-next"]')?.addEventListener('click', () => step(nextDoc));
      panel.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
        if (e.key !== stepKeys.prev && e.key !== stepKeys.next) return;
        if ((e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable="true"], [data-pdf-pages], [role="toolbar"]')) return;
        const target = e.key === stepKeys.prev ? prevDoc : nextDoc;
        if (!target) return;
        e.preventDefault();
        step(target);
      });
      // PDFs ohne nativen Inline-Viewer (mobile Browser): mit pdf.js auf Canvas rendern
      if (previewKind(doc.mime_type) === 'pdf') {
        pdfTeardown = canRenderPdfNatively()
          ? replaceUnreadablePdf(panel, previewUrl, doc)
          : renderPdfPages(panel.querySelector('[data-pdf-pages]'), previewUrl, doc, downloadUrl);
      }
      // Text-Dokumente: Inhalt asynchron laden
      if (previewKind(doc.mime_type) === 'text') {
        const body = panel.querySelector('#document-viewer-body');
        fetch(previewUrl, { credentials: 'same-origin' })
          .then((res) => res.text())
          .then((text) => {
            if (!body) return;
            draw(body, html`<pre class="document-viewer__text">${text}</pre>`);
          })
          .catch(() => {
            if (!body) return;
            draw(body, renderViewerUnsupported(doc));
          });
      }
    },
  });

  // Datei im Hintergrund holen; der Knopf wird erst frei, wenn sie da ist.
  function prepareShare(panel: HTMLElement) {
    const btn = panel.querySelector<HTMLButtonElement>('[data-action="share"]');
    if (!btn) return;
    fetch(downloadUrl, { credentials: 'same-origin', signal: shareAbort.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        shareFile = new File([blob], doc.original_name || doc.name, { type: doc.mime_type as string | undefined });
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        // Der Eintrag im Mehr-Menue (schmal) wird mit dem Knopf frei.
        const menuItem = panel.querySelector<HTMLButtonElement>('#document-viewer-more-menu [data-action="viewer-share"]');
        if (menuItem) menuItem.disabled = false;
        // Der Name ("<Dokument> teilen") steht schon; nur der Hinweis wechselt.
        btn.title = t('documents.shareAction');
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        btn.remove();
        panel.querySelector('#document-viewer-more-menu [data-action="viewer-share"]')?.remove();
        const meta = panel.querySelector('.document-viewer__meta');
        if (meta) draw(meta, html`<p class="document-viewer__note">${t('documents.shareFailed')}</p>`, 'beforeend');
      });
    // Kein await vor navigator.share(): canShare() ist synchron, die Datei
    // liegt schon vor - der Aufruf gehört noch zur Nutzeraktivierung.
    btn.addEventListener('click', () => {
      if (!shareFile) return;
      if (!navigator.canShare({ files: [shareFile] })) {
        showToast(t('documents.shareFailed'), 'danger');
        return;
      }
      navigator.share({ files: [shareFile], title: doc.name }).catch((err) => {
        // AbortError: das Teilen-Menü wurde ohne Auswahl geschlossen - kein Fehler.
        if (err?.name === 'AbortError') return;
        showToast(t('documents.shareFailed'), 'danger');
      });
    });
  }
}

const PDF_EMBED_FRAGMENT = '#toolbar=0&navpanes=0&view=Fit&zoom=page-fit';

/**
 * Das Poster des Betrachters: die Vorschau, die die Kachel schon gerastert hat
 * (data:-URL aus dem Seitenspeicher, nie ein Abruf). `null`, wenn es keine gibt -
 * dann steht nur das Ladezeichen da.
 */
function viewerPoster(doc: FamilyDocument) {
  const url = docState._thumbs?.peek(doc);
  return typeof url === 'string' && url.startsWith('data:image/') ? url : null;
}

/**
 * Das Poster als `src` (viewerPoster: nur `data:image/` aus dem Seitenspeicher).
 * `safeUrl()` weist `data:` fuer jede URL-Bindung ab (LIT-URL); fuer ein Bild ist
 * es kein Skript - dieselbe Begruendung wie `lazyImage()` (utils/lit-draw.ts),
 * nur mit den Attributen, die das Poster traegt.
 */
class PosterSource extends ElementAttributes {
  protected attributes([url]: unknown[]) {
    return { src: String(url) };
  }
}
const posterSource = directive(PosterSource);

/** Ladezeichen ueber der Buehne; die Ansage liest der Screenreader. */
function viewerStageStatus() {
  return html`<span class="document-viewer__stage-status" role="status">
      <i data-lucide="loader-circle" class="document-viewer__spinner" aria-hidden="true"></i>
      <span class="sr-only">${t('common.loading')}</span>
    </span>`;
}

/**
 * Sobald das Bild da ist (oder scheitert), geht die Buehne aus dem Ladezustand:
 * das Bild blendet ueber das Poster, Poster und Ladezeichen treten zurueck.
 * Ein Bild aus dem Cache ist beim Verdrahten schon `complete`.
 */
function wireViewerStage(panel: HTMLElement, doc: FamilyDocument) {
  const stage = panel.querySelector('.document-viewer__stage[data-stage-loading]');
  const img = stage?.querySelector<HTMLImageElement>('img.document-viewer__image:not(.document-viewer__poster)');
  if (!stage || !img) return;
  const done = () => stage.removeAttribute('data-stage-loading');
  // EIN KAPUTTES BILD IST KEINE BUEHNE (R24, Critique G4 P2-1). Bei `error`
  // nahm die Buehne nur ihr Ladezeichen weg, und das Broken-Image-Zeichen mit
  // dem Alt-Text blieb stehen (naturalWidth 0). Jetzt steht dort dieselbe
  // Ersatzkarte wie fuer eine PDF, die pdf.js nicht zeichnen kann - Typzeichen,
  // Dateiname, Hinweis; Herunterladen bleibt in der Meta-Leiste.
  const failed = () => {
    if (!stage.isConnected) return;
    draw(stage, renderViewerFallback(doc, {
      hint: t('documents.viewerImageFallbackHint'), icon: 'image-off', alert: true,
    }), 'afterend');
    const fallback = stage.nextElementSibling;
    stage.remove();
    if (window.lucide && fallback) window.lucide.createIcons({ el: fallback });
  };
  if (img.complete) {
    if (img.naturalWidth > 0) done(); else failed();
    return;
  }
  img.addEventListener('load', done, { once: true });
  img.addEventListener('error', failed, { once: true });
}

function renderViewerContent(doc: FamilyDocument, previewUrl: string, _downloadUrl: string): Markup {
  const kind = previewKind(doc.mime_type);
  if (kind === 'pdf') {
    if (canRenderPdfNatively()) {
      // Kein `sandbox` am PDF-iframe: Chromium verweigert die Initialisierung seines internen
      // PDF-Viewers in sandboxed Frames und zeigt stattdessen "This page was blocked by Chrome".
      // Die Auslieferung erfolgt same-origin als application/pdf mit nosniff, daher keine
      // Skriptausführung im Frame.
      //
      // OHNE DIE FREMDE WERKZEUGLEISTE (R18, 2026-10-07): der eingebaute
      // Betrachter von Chromium und Firefox liest die PDF-Open-Parameter im
      // Fragment. `toolbar=0` nimmt seine Leiste (zweite Kopfzeile mit Zoom,
      // Druck, Download in fremder Optik unter der eigenen), `navpanes=0` die
      // Seitenleiste. SEITE EINPASSEN (R19, Critique 2026-10-16): `view=FitH`
      // passte die Seite in die Breite, und am Desktop standen davon rund 44 %
      // im Bild - eine Vorschau, die man erst scrollen muss. `view=Fit`
      // (Chromium) und `zoom=page-fit` (pdf.js in Firefox) zeigen die ganze
      // erste Seite; Lesen im Detail bleibt "In neuem Tab oeffnen". Safari kennt
      // sie nicht - der Rueckfall ist der Stand davor. Zoom und Druck bleiben
      // ueber "In neuem Tab oeffnen" (dort MIT Leiste: die Adresse traegt das
      // Fragment nicht) und den Download der eigenen Leiste.
      return html`<iframe class="document-viewer__pdf" src=${safeUrl(`${previewUrl}${PDF_EMBED_FRAGMENT}`)} title="${doc.name}"></iframe>`;
    }
    // Mobile Browser (iOS Safari, Android Chrome) rendern PDFs in <iframe>/<embed> nicht inline.
    // Platzhalter; das eigentliche Rendern via pdf.js läuft asynchron im onSave-Hook.
    // Fokussierbare Region (role=region + tabindex) macht den Seitenstapel per Tastatur scrollbar.
    // Ehrliche Semantik: der Canvas-Render ist grafisch (keine Textebene) -> ein sr-only-Hinweis
    // verweist auf den vorlesbaren Weg (Meta-Leiste: "In neuem Tab öffnen"/Download), die
    // Seiten-Canvases selbst sind aria-hidden. data-pdf-live kündigt Ladeende/Fehler an.
    // Die erste Seite steht als Poster da, bis pdf.js sie gezeichnet hat (wie beim Bild).
    const pdfPoster = viewerPoster(doc);
    return html`<div class="document-viewer__pdf-pages" data-pdf-pages tabindex="0" role="region" aria-label="${doc.name}">
      <p class="sr-only" data-pdf-note>${t('documents.viewerPdfA11yNote')}</p>
      <span class="sr-only" role="status" aria-live="polite" data-pdf-live></span>
      <div class="document-viewer__pdf-indicator" data-pdf-indicator aria-hidden="true" hidden></div>
      <div class="document-viewer__pdf-content" data-pdf-content>
        <div class="document-viewer__stage document-viewer__stage--page${pdfPoster ? ' document-viewer__stage--poster' : ''}" data-stage-loading>
          ${pdfPoster ? html`<img class="document-viewer__poster document-viewer__poster--page" ${posterSource(pdfPoster)} alt="" aria-hidden="true">` : nothing}
          <div class="document-viewer__loading" role="status">
            <i data-lucide="loader-circle" class="document-viewer__spinner" aria-hidden="true"></i>
            <span data-pdf-loading-text>${t('documents.viewerPdfLoading')}</span>
          </div>
        </div>
      </div>
    </div>`;
  }
  if (kind === 'image') {
    // DIE BUEHNE IST NIE LEER (Critique R21, a4): mobil stand der Betrachter
    // 300-400 ms ohne Bild und ohne Ladezeichen da, bis die volle Datei kam.
    // Die Kachel hat ihre Vorschau schon gerastert (utils/document-thumbs.ts,
    // nur im Seitenspeicher) - sie steht als Poster in derselben Zelle, das
    // Ladezeichen darueber, und das Bild blendet darueber, sobald es da ist
    // (wireViewerStage). Ohne Lazy-Laden: im offenen Dialog ist das Bild
    // immer im Blick, und das Lazy-Attribut wartete dafuer erst ein Layout ab.
    const poster = viewerPoster(doc);
    return html`<div class="document-viewer__stage" data-stage-loading>
        ${poster ? html`<img class="document-viewer__image document-viewer__poster" ${posterSource(poster)} alt="" aria-hidden="true">` : nothing}
        <img class="document-viewer__image" src=${safeUrl(previewUrl)} alt="${doc.name}" decoding="async">
        ${viewerStageStatus()}
      </div>`;
  }
  if (kind === 'text') {
    // Inhalt wird asynchron in onSave geladen; Platzhalter anzeigen
    return html`<div class="document-viewer__loading" role="status">
      <i data-lucide="loader-circle" class="document-viewer__spinner" aria-hidden="true"></i>
      ${doc.original_name}
    </div>`;
  }
  // Nicht darstellbare Typen: Aktionen liegen in der Meta-Leiste (Download immer vorhanden)
  return renderViewerUnsupported(doc);
}

// Gemeinsamer Empty-State: Icon + Titel + Hinweis. Deckt nicht darstellbare Typen und den
// pdf.js-Renderfehler-Fallback ab. Die Aktionen (Download, für PDFs "In neuem Tab öffnen")
// liegen in der Meta-Leiste des Viewers und sind immer sichtbar -> keine doppelten Buttons hier.
// `alert` macht den Fehlerpfad als Live-Region für Screenreader hörbar.
export function renderViewerFallback(doc: FamilyDocument, { hint, icon = 'file-x', alert = false }: { hint?: string; icon?: string; alert?: boolean } = {}): Markup {
  return html`
    <div class="document-viewer__unsupported" role=${alert ? 'alert' : nothing}>
      <span class="document-viewer__unsupported-icon">
        <i data-lucide="${icon}" aria-hidden="true"></i>
      </span>
      <div class="document-viewer__unsupported-title">${doc.original_name}</div>
      <div class="document-viewer__unsupported-hint">${hint}</div>
    </div>
  `;
}

function renderViewerUnsupported(doc: FamilyDocument) {
  return renderViewerFallback(doc, { hint: t('documents.viewerDownloadHint') });
}

/**
 * DER FOKUS BLEIBT IM DIALOG, SOLANGE NIEMAND INS PDF GEKLICKT HAT (#1511).
 *
 * WAS NICHT GEHT, zuerst: liegt der Fokus IM eingebauten PDF-Betrachter, kommt
 * kein Tastendruck mehr hier an - Esc schliesst dann nicht. Der Betrachter ist
 * ein eigener Prozess des Browsers (in Chromium eine interne Erweiterung im
 * iframe); gemessen erreicht `keydown` weder dieses Dokument noch das Fenster
 * des iframes, obwohl dessen Huelle same-origin ist. Das laesst sich von hier
 * nicht abfangen, ohne den eingebauten Betrachter aufzugeben oder dem PDF den
 * Fokus wieder wegzunehmen, den jemand ihm per Klick gegeben hat (dann gingen
 * Markieren und Kopieren im PDF nicht mehr). Fuer diesen Fall bleibt der Weg
 * hinaus: das X im Kopf und jeder Klick in den Dialog bringen Esc zurueck, und
 * der Fokus kehrt beim Schliessen zum Ausloeser zurueck (beides gemessen).
 *
 * WAS GEHT: der Fokus muss dort gar nicht erst landen, wenn ihn niemand
 * hingelegt hat. Gemessen nahm ihn sich der Betrachter SELBST, sobald die
 * Vorschau scheiterte (eine Datei, die sich als PDF ausgibt und keines ist) -
 * per Tastatur geoeffnet stand der Fokus danach im iframe, und Esc war tot,
 * ohne dass man das PDF je beruehrt hatte. Dasselbe nach Tab von einer
 * angeklickten leeren Stelle aus.
 *
 * Das Fenster meldet `blur`, wenn der Fokus in den iframe wechselt; ein Klick
 * IM iframe ist von hier aus nicht zu sehen. Entschieden wird deshalb daran,
 * womit der Nutzer gerade bedient - dieselbe Frage, die der Browser fuer
 * `:focus-visible` stellt: wer zuletzt eine Taste gedrueckt hat, hat nicht ins
 * PDF geklickt, und der Fokus geht zurueck an das Element, das ihn im Dialog
 * zuletzt hatte (sonst an "Schliessen"). Wer zuletzt den Zeiger bewegt oder
 * gedrueckt hat, behaelt den Fokus im PDF, ebenso wer mit dem Zeiger ueber
 * dem iframe steht. Ein Klick wird damit nie zurueckgenommen; dafuer bleibt
 * der Fall offen, dass sich der Betrachter den Fokus unter der Maus nimmt.
 *
 * `pointermove` zaehlt nur mit echter Bewegung: nach einem Layoutwechsel
 * schickt der Browser eines fuer den ruhenden Zeiger nach, und das waere fuer
 * jeden, dessen Maus irgendwo ueber der Seite liegt, "zuletzt der Zeiger".
 *
 * @param {HTMLElement} panel
 * @param {object} [opts]
 * @param {boolean} [opts.keyboard] - wurde der Betrachter per Tastatur geoeffnet
 * @returns {() => void} haengt die Listener wieder ab
 */
function keepFocusOutOfUnclickedPdf(panel: HTMLElement, { keyboard = false }: { keyboard?: boolean } = {}) {
  const frame = panel?.querySelector?.('.document-viewer__pdf');
  if (!frame || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};

  let onKeyboard = keyboard;
  let lastInside: HTMLElement | null = null;
  let lastPoint: { x: number; y: number } | null = null;
  // Nimmt sich der Betrachter den Fokus immer wieder, ist nach drei Runden
  // Schluss - bis zur naechsten Eingabe des Nutzers.
  let returned = 0;
  const onFocusIn = (e: FocusEvent) => { if (e.target !== frame) lastInside = e.target as HTMLElement | null; };
  const onKeyDown = () => { onKeyboard = true; returned = 0; };
  const onPointerDown = () => { onKeyboard = false; returned = 0; };
  const onPointerMove = (e: PointerEvent) => {
    const moved = lastPoint && (lastPoint.x !== e.screenX || lastPoint.y !== e.screenY);
    lastPoint = { x: e.screenX, y: e.screenY };
    if (moved) onKeyboard = false;
  };
  const onWindowBlur = () => {
    if (document.activeElement !== frame) return;
    if (!onKeyboard || frame.matches?.(':hover')) return;
    if (returned >= 3) return;
    returned += 1;
    // Nicht im blur selbst: der Fokuswechsel ist dann noch nicht abgeschlossen.
    setTimeout(() => {
      if (document.activeElement !== frame || !frame.isConnected) return;
      const target = lastInside?.isConnected ? lastInside : panel.querySelector<HTMLElement>('.modal-panel__close');
      target?.focus?.();
    }, 0);
  };
  panel.addEventListener('focusin', onFocusIn);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('blur', onWindowBlur);
  return () => {
    panel.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointermove', onPointerMove, true);
    window.removeEventListener('blur', onWindowBlur);
  };
}

// navigator.pdfViewerEnabled === true bedeutet, dass der Browser einen eingebauten
// Inline-PDF-Viewer besitzt (Desktop Chrome/Firefox/Safari). Mobile Safari/Chrome melden
// false; dort bleibt ein <iframe src=".pdf"> leer -> stattdessen pdf.js auf Canvas rendern.
// Bei undefined (ältere Browser) konservativ pdf.js nutzen, das überall funktioniert.
function canRenderPdfNatively() {
  return navigator.pdfViewerEnabled === true;
}
