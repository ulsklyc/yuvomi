/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { foreign, type Markup } from '/utils/lit-draw.ts';
import { rowActionHtml } from '/utils/row-action.ts';
// Im Solo-Haushalt hat „Wer darf das sehen" genau eine Antwort - gefragt wird
// dann nicht (utils/household.ts). Das Feld bleibt im DOM und behaelt seinen
// Wert, es ist nur `hidden`: der Absende-Pfad liest es unveraendert, und kommt
// ein zweites Mitglied dazu, steht es wieder da.

import { hidesPrivacyControls } from '/utils/household.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { expiryChipSpec, expiryViewerSpec } from '/shared/document-expiry.ts';
import { documentStorageBackend, documentThumbKind } from '/utils/document-thumbs.ts';
import { showsFolderChip, showsVisibility } from '/utils/document-facets.ts';
import { docState, state } from '../state.ts';
import { mayManage } from '../access.ts';
import { categoryLabels, CATEGORY_ICONS, formatFileSize } from '../common.ts';
import { expiryStatusOf } from '../filters.ts';
import type { FamilyDocument } from '../types.ts';

// `showSize` aus, wenn die Ansicht die Größe bereits in einer eigenen Spalte
// führt (Listenzeile) — sonst stünde sie doppelt in derselben Zeile.
function renderMeta(doc: FamilyDocument, { showSize = true, stats = nothing }: { showSize?: boolean; stats?: Markup } = {}): Markup {
  const labels = categoryLabels();
  const categoryLabel = labels[doc.category as string] || doc.category;
  // Der Ordner-Chip entfaellt, wenn der Ordner die Kategorie wiederholt, und im
  // gewaehlten Ordner selbst (showsFolderChip, utils/document-facets.ts).
  const folderChip = showsFolderChip(doc, categoryLabel, state.folderId);
  // DER ABLAUF STEHT VORN (Critique 2026-09-25, P1). Die Zeilen-Meta ist
  // einzeilig und laesst hinten fallen, was nicht passt (documents.css,
  // .document-row__meta) - als letztes Element war "Laeuft in 5 Tagen ab"
  // bei 375px 0px sichtbar, genau die Angabe, die Handeln verlangt. Die
  // Reihenfolge ist damit die Rangfolge: Ablauf, Art, Ablageort, Sichtbarkeit -
  // letztere nur, wenn sie vom Standard abweicht (showsVisibility). Die Person
  // (#1705) folgt dem Ablauf: "Reisepass, John" ist die Angabe, die Zeilen trennt.
  return html`
    ${expiryChipMarkup(doc)}
    ${subjectMetaMarkup(doc)}
    ${stats}
    <span><i data-lucide="${CATEGORY_ICONS[doc.category as string] || 'folder'}" aria-hidden="true"></i>${categoryLabel}</span>
    ${folderChip ? html`<span><i data-lucide="folder" aria-hidden="true"></i>${doc.folder_name}</span>` : nothing}
    ${hidesPrivacyControls('documents') || !showsVisibility(doc.visibility) ? nothing : html`<span><i data-lucide="${doc.visibility === 'private' ? 'lock' : 'user-check'}" aria-hidden="true"></i>${t(`documents.visibility.${doc.visibility}`)}</span>`}
    ${showSize ? html`<span>${formatFileSize(doc.file_size)}</span>` : nothing}
    ${storageBadgeMarkup(doc)}
  `;
}

// Kompaktes Vorschaubild (Issue #533): nur DMS-Dokumente mit vorhandenem Konto,
// deren Provider Thumbnails liefert. Papra hat keinen Thumb-Endpoint -> gar nicht
// erst anfragen, damit keine ins Leere laufenden 415-Requests entstehen.
function docSupportsThumbnail(doc: FamilyDocument): boolean {
  return documentStorageBackend(doc) === 'dms'
    && Boolean(doc.dms_account_id)
    && doc.dms_provider === 'paperless';
}

// Icon-Slot einer Karte: Kategorie-Glyph, plus (bei Thumbnail-Support) ein Bild,
// das nach erfolgreichem Laden das Glyph ersetzt. Schlägt das Laden fehl, bleibt
// das Glyph stehen (Fallback auf die bisherige Darstellung). Bilder und
// PDFs (lokal oder in Drive) bringen ihr Bild erst mit wireLocalThumbs() - hier
// steht nur die Glyphe, die es verdecken kann.
function renderDocIconSlot(doc: FamilyDocument): Markup {
  const icon = html`<i data-lucide="${CATEGORY_ICONS[doc.category as string] || 'file'}" aria-hidden="true"></i>`;
  const dms = docSupportsThumbnail(doc);
  if (!dms && !documentThumbKind(doc)) return icon;
  const glyph = html`<span class="document-thumb__glyph" data-thumb-icon>${icon}</span>`;
  if (!dms) return glyph;
  return html`${glyph}<img class="document-thumb__img" data-thumb="clickable" src="/api/v1/documents/${doc.id}/thumbnail" alt="" loading="lazy" width="42" height="42" data-thumb-pending>`;
}

/* Der Rahmen eines Vorschaubilds, in Zeile (42px-Kachel) und Karte (grosse
 * Flaeche oben). `data-local-thumb` meldet ihn bei wireLocalThumbs() an. */
function renderThumbSlot(doc: FamilyDocument, className: string): Markup {
  return html`<div class="${className} document-thumb" ?data-local-thumb=${Boolean(documentThumbKind(doc))}>${renderDocIconSlot(doc)}</div>`;
}

/* IN DER LISTE STEHT DAS KATEGORIE-GLYPH, KEINE VORSCHAU (R18, 2026-10-07).
 * Die Zeile zeigte dieselbe Vorschau wie die Karte, auf 42px: von einem Blatt
 * blieb ein weisses Quadrat mit grauem Rauschen, neunmal untereinander. In
 * der Liste liest man am Zeichen, WAS es ist (Medizin, Schule, Finanzen) -
 * das Bild gehoert der Rasteransicht und dem Betrachter. Die Zeile laedt
 * damit auch keine Vorschauen mehr. */
function renderRowGlyph(doc: FamilyDocument): Markup {
  return html`<div class="document-row__icon"><i data-lucide="${CATEGORY_ICONS[doc.category as string] || 'file'}" aria-hidden="true"></i></div>`;
}

/* HANDSCHRIFT DES MODULS (Critique 2026-09-25, Entscheidung 2): ein lokales
 * Bild zeigt sich selbst, ein lokales PDF seine erste Seite, eines in Drive das
 * Vorschaubild von Drive (#2061). Geladen wird erst,
 * wenn der Rahmen in die Naehe des Blicks kommt; was diese Seite schon einmal
 * gerendert hat, steht beim naechsten Neuzeichnen (Filter, Suche, Ansicht)
 * sofort wieder da. Speicher, Warteschlange und Grenzen: utils/document-thumbs.ts. */
export function wireLocalThumbs(root: Element): void {
  docState._thumbObserver?.disconnect();
  docState._thumbObserver = null;
  if (!docState._thumbs || docState._pageController?.signal.aborted) return;
  const waiting: HTMLElement[] = [];
  root.querySelectorAll<HTMLElement>('[data-local-thumb]').forEach((slot) => {
    const doc = documentForThumbSlot(slot);
    if (!doc) return;
    const known = docState._thumbs!.peek(doc);
    if (known) showLocalThumb(slot, known, { fresh: false });
    else if (known === undefined) waiting.push(slot);
  });
  if (!waiting.length) return;
  docState._thumbObserver = new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const doc = documentForThumbSlot(entry.target);
      if (!doc) continue;
      docState._thumbs!.load(doc).then((url: string | null) => {
        if (url) showLocalThumb(entry.target as HTMLElement, url, { fresh: true });
      });
    }
  }, { root: scrollRootOf(root), rootMargin: '240px 0px' });
  waiting.forEach((slot) => docState._thumbObserver!.observe(slot));
}

/* Der Vorlauf (rootMargin) wirkt nur am Wurzel-Element des Observers. Die
 * Dokumentenseite scrollt nicht im Fenster, sondern in der Shell (am Desktop
 * `.app-content`) - mit dem Fenster als Wurzel schnitte der Scroller den
 * Vorlauf ab, und eine Karte laedt erst, wenn sie schon im Bild steht. */
/** @param {Element} el */
function scrollRootOf(el: Element): HTMLElement | null {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

function documentForThumbSlot(slot: Element): FamilyDocument | null {
  const id = Number(slot.closest<HTMLElement>('[data-id]')?.dataset.id);
  return state.allDocuments.find((doc) => doc.id === id) || null;
}

function showLocalThumb(slot: HTMLElement, url: string, { fresh }: { fresh: boolean }): void {
  // Ein Rahmen, den ein Neuzeichnen inzwischen ersetzt hat, bekommt nichts mehr.
  if (!slot.isConnected || slot.querySelector('.document-thumb__img')) return;
  const img = document.createElement('img');
  img.className = 'document-thumb__img';
  img.alt = '';
  img.decoding = 'async';
  // Nur ein Bild, das gerade erst angekommen ist, blendet ein - eines aus dem
  // Speicher stand schon da und soll beim Filtern nicht jedes Mal aufflackern.
  if (fresh) img.dataset.thumbFresh = '';
  img.src = url;
  slot.append(img);
  slot.querySelector('[data-thumb-icon]')?.setAttribute('hidden', '');
  slot.classList.add('document-thumb--ready');
}

export function fileTypeLabel(filename: string | null | undefined): string {
  const ext = String(filename || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return ext ? ext.toUpperCase() : '';
}

// Zeigt das geladene Thumbnail und blendet den Glyph-Fallback aus. Deckt auch den
// Cache-Fall ab, in dem das Bild schon vor dem Listener-Bind fertig geladen ist.
// Bis es geladen ist, traegt das Bild `data-thumb-pending`, nie `hidden`: ein
// lazy-Bild ohne Flaeche kommt nie in Bildnaehe, und Chromium laedt es nie (#4089).
export function wireThumbnails(root: ParentNode): void {
  root.querySelectorAll<HTMLImageElement>('img[data-thumb]').forEach((img) => {
    const reveal = () => {
      if (!img.naturalWidth) { img.remove(); return; }
      img.removeAttribute('data-thumb-pending');
      img.parentElement?.querySelector('[data-thumb-icon]')?.setAttribute('hidden', '');
      // Erst wenn ein Thumbnail steht, signalisiert der Icon-Slot per Cursor/Hover,
      // dass er (wie die ganze Karte) den Viewer öffnet. data-thumb-clickable grenzt
      // die Karten-Thumbnails vom rein identifizierenden Picker-Thumbnail ab.
      if (img.dataset.thumb === 'clickable') img.parentElement?.classList.add('document-thumb--ready');
    };
    if (img.complete) { reveal(); return; }
    img.addEventListener('load', reveal, { once: true });
    img.addEventListener('error', () => img.remove(), { once: true });
  });
}

export function uploadBackendLabel(backend: string | null | undefined): string {
  if (backend === 'webdav') return t('documents.storageWebdav');
  if (backend === 'google_drive') return t('documents.storageGoogleDrive');
  if (backend === 'local_folder') return t('documents.storageLocalFolder');
  return t('documents.storageLocal');
}

export function uploadTargetIcon(backend: string | null | undefined): string {
  if (backend === 'google_drive') return 'cloud-upload';
  if (backend === 'webdav') return 'cloud';
  if (backend === 'local_folder') return 'folder';
  return 'database';
}

/**
 * Ablauf-Chip auf der Zeile/Karte, gleiches Muster wie pantry.js#expiryBadge.
 * Wann er steht und in welchem Ton, entscheidet expiryChipSpec()
 * (utils/document-expiry.js) - dieselbe Regel, aus der der Viewer liest.
 */
/* ZWEI FASSUNGEN, EINE SICHTBAR (Critique 2026-09-25). In der schmalen Zeile
 * kuerzte "Seit 10 Tagen abgelaufen" zu "Seit 10 Tagen abge..." - die Zahl
 * blieb, die Aussage fiel. Unter 30rem Zeilen- bzw. 12rem Kartenbreite zeigt
 * der Chip die Kurzform ("Abgelaufen", "Noch 5 Tage"); die Langform bleibt
 * fuer Screenreader im Text und fuer den Zeiger im title (documents.css,
 * .doc-badge__full). */
function expiryChipMarkup(doc: FamilyDocument): Markup {
  const spec = expiryChipSpec(expiryStatusOf(doc));
  if (!spec) return nothing;
  const full = t(spec.key, spec.params);
  const short = t(spec.shortKey, spec.params);
  return html`<span class="doc-badge doc-badge--${spec.tone}" title="${full}"><i data-lucide="calendar-clock" aria-hidden="true"></i><span class="doc-badge__full">${full}</span><span class="doc-badge__short" aria-hidden="true">${short}</span></span>`;
}

/**
 * Ablaufdatum in der Viewer-Meta - immer, wenn eines gesetzt ist, auch weit in
 * der Zukunft ("Gueltig bis 13.04.2027"). Die Zeile schweigt bei "gueltig";
 * ohne diese Angabe war das eingetragene Datum nach dem Speichern nur im
 * Bearbeiten-Dialog wiederzufinden. dateText() liest den Tagesschluessel als
 * Schluessel (utils/date-format.ts) - kein Umweg ueber einen Zeitpunkt, der je
 * nach Zone auf den Vortag kippt; das Jahr steht nur ausserhalb des laufenden.
 */
export function expiryViewerMarkup(doc: FamilyDocument): Markup {
  const spec = expiryViewerSpec(expiryStatusOf(doc));
  if (!spec) return nothing;
  const text = t(spec.key, { date: dateText(spec.dateKey) });
  const icon = html`<i data-lucide="calendar-clock" aria-hidden="true"></i>`;
  return spec.tone
    ? html`<span class="doc-badge doc-badge--${spec.tone}">${icon}${text}</span>`
    : html`<span>${icon}${text}</span>`;
}

/**
 * Die Person, um die es geht (#1705), flach an der Dokumentzeile. Die Scheibe
 * ist die Identitaetsfarbe, der Name steht daneben: die Angabe traegt auch ohne
 * Farbe. Sagt nichts darueber, wer das Dokument sieht.
 */
export function documentSubject(doc: FamilyDocument | null | undefined) {
  if (!doc?.subject_user_id) return null;
  return {
    id: doc.subject_user_id,
    display_name: doc.subject_name ?? '',
    color: doc.subject_color ?? null,
    avatar_data: state.members.find((member) => member.id === doc.subject_user_id)?.avatar_data ?? null,
  };
}

export function subjectMetaMarkup(doc: FamilyDocument | null | undefined): Markup {
  const person = documentSubject(doc);
  if (!person) return nothing;
  return html`<span class="document-subject-mark"><span aria-hidden="true">${foreign(renderAvatarStack([person], { size: 16, maxVisible: 1 }))}</span><span class="document-subject-mark__name">${person.display_name}</span></span>`;
}

/* ORTSETIKETTEN SPRECHEN NEUTRAL, NICHT MIT EINER STATUSSTIMME (Critique
 * 2026-09-25). Google Drive trug das Violett der App-Stimme, WebDAV das
 * Erfolgs-Gruen - fuer eine Angabe, WO eine Datei liegt, nicht wie es ihr
 * geht. Jetzt teilen sich alle Orte eine neutrale Kapsel und unterscheiden
 * sich an Glyphe und Text. Farbe behaelt nur, was einen Zustand meldet: "DMS
 * nicht verfuegbar" in Gefahr-Ton. */
function storageBadgeMarkup(doc: FamilyDocument): Markup {
  const backend = documentStorageBackend(doc);
  if (backend === 'webdav') {
    return html`<span class="doc-badge doc-badge--webdav"><i data-lucide="server" aria-hidden="true"></i>${t('documents.storageWebdav')}</span>`;
  }
  if (backend === 'google_drive') {
    return html`<span class="doc-badge doc-badge--google-drive"><i data-lucide="cloud" aria-hidden="true"></i>${t('documents.storageGoogleDrive')}</span>`;
  }
  if (backend === 'dms' && !doc.dms_account_id) {
    return html`<span class="doc-badge doc-badge--unavailable"><i data-lucide="unplug" aria-hidden="true"></i>${t('documents.storageDmsUnavailable')}</span>`;
  }
  if (backend === 'dms') {
    return html`<span class="doc-badge doc-badge--dms"><i data-lucide="archive" aria-hidden="true"></i>${t('documents.storageDms')}</span>`;
  }
  // Folder-backed local documents carry a storage_key; they are a non-default
  // target and earn a badge. The in-DB BLOB default (no key) stays badge-less so
  // a badge remains a meaningful signal.
  if (backend === 'local' && doc.storage_key) {
    return html`<span class="doc-badge doc-badge--folder"><i data-lucide="hard-drive" aria-hidden="true"></i>${t('documents.storageLocalFolder')}</span>`;
  }
  return nothing;
}

// Zwei Primäraktionen (Ansehen/Download) bleiben in der Zeile; alles Weitere
// (bearbeiten, archivieren, DMS, löschen) liegt hinter dem Kebab-Overflow.
// „Ansehen" wird für ALLE Typen gerendert — auch nicht darstellbare öffnen die
// Detailansicht (mit Download-Fallback) und sind so per Tastatur erreichbar.
//
// EIN TAB-STOPP JE DOKUMENT (Critique 2026-09-25, Sam: 27 Tab-Stopps bei neun
// Dokumenten). Die drei Aktionen sind eine Symbolleiste mit rovingem tabindex
// (utils/roving-toolbar.ts): Tab springt von Dokument zu Dokument und landet
// auf „Ansehen", Pfeil links/rechts laeuft durch die Leiste. Sichtbar und
// klickbar bleiben alle drei - versteckt wird nichts, nur die Tab-Kette kuerzer.
//
// DER KEBAB FOLGT DEM DOKUMENT, NICHT NUR DEM MODUL (#1265). Sein Menue traegt
// nur Handlungen (Bearbeiten, Verschieben, Archivieren, An DMS senden,
// Loeschen), und die nimmt der Server nur von der Person an, die das Dokument
// angelegt hat, oder von einem Admin (mayManage). Fuer alle anderen - `read`
// aufs Modul oder ein fremdes Dokument - gibt es ihn nicht; Ansehen und
// Herunterladen sind Lesen und bleiben.
export function renderActions(doc: FamilyDocument): Markup {
  return html`
    ${foreign(rowActionHtml({ icon: 'eye', action: 'view', label: t('documents.viewNamed', { name: doc.name }), attrs: { 'data-id': doc.id, tabindex: '0', title: t('documents.viewAction') } }))}
    ${foreign(rowActionHtml({ icon: 'download', href: `/api/v1/documents/${doc.id}/download`, label: t('documents.downloadNamed', { name: doc.name }), attrs: { download: true, tabindex: '-1', title: t('documents.downloadAction') } }))}
    ${mayManage(doc) ? foreign(rowActionHtml({ icon: 'ellipsis', action: 'menu', label: t('common.moreActionsNamed', { name: doc.name }), attrs: { 'data-id': doc.id, tabindex: '-1', title: t('nav.more'), 'aria-haspopup': 'menu', 'aria-expanded': 'false' } })) : nothing}
  `;
}

/**
 * Die Aktionsleiste einer Karte oder Zeile. `data-read-bar` kennzeichnet eine
 * Leiste OHNE Kebab. Die kompakte Zeile unter 30rem behaelt damit ihr Auge:
 * dort raeumt documents.css es sonst weg, weil das Menue „Ansehen" fuehrt -
 * ohne Menue waere die Zeile fuer die Tastatur zu.
 */
function actionBar(doc: FamilyDocument, className: string): Markup {
  return html`<div class="${className}" role="toolbar" aria-label="${t('documents.actionsFor', { name: doc.name })}" ?data-read-bar=${!mayManage(doc)}>${renderActions(doc)}</div>`;
}

// Auswahlkreis im Icon-Slot: im Auswahlmodus ersetzt er die Einzelaktionen,
// damit Karte und Zeile nicht zwei konkurrierende Klickziele tragen.
//
// DER KREIS DER AUFGABEN STATT EINER NATIVEN CHECKBOX (R8 H14, Muster
// der Aufgaben seit R7, `.select-circle` in layout.css): vorher stand hier ein Browser-Kaestchen auf einer
// getoenten Kachel - die einzige ungestaltete Auswahl neben den Kontakten.
// Ein Knopf mit `aria-pressed` und dem Dokumentnamen im Label; der Tipp
// laeuft wie jeder Tipp auf die Karte durch `handleDocumentAction`.
export function renderSelectBox(doc: FamilyDocument): Markup {
  // Auswaehlen heisst hier: gleich verschieben, archivieren oder loeschen. Ein
  // Dokument, das diese Person nicht verwalten darf, traegt keinen Kreis.
  if (!state.selectMode || !mayManage(doc)) return nothing;
  const on = state.selected.has(doc.id);
  return html`
    <button type="button" class="select-circle${on ? ' select-circle--on' : ''}"
            data-select-id="${doc.id}" aria-pressed="${on}"
            aria-label="${t('documents.selectDocument', { name: doc.name })}">
      <i data-lucide="check" class="select-circle__check" aria-hidden="true"></i>
    </button>`;
}

/* DIE KARTE IST VORSCHAU, NAME, EINE META-ZEILE UND DIE LEISTE (Critique
 * 2026-09-25). Mit der Vorschau aus Entscheidung 2 stand sie bei 451px, zwei
 * Spalten bei 1280px und eine auf dem Telefon. Was ging: die Kopfzeile aus
 * Dateityp und Datum (Datum und Groesse fuehrt die Listenansicht als eigene
 * Spalte, den Typ zeigt die Vorschau selbst), der Dateiname als Ersatz einer
 * fehlenden Beschreibung (er wiederholte Titel und Typ) und der Mindest-
 * Leerraum dafuer. Die Beschreibung steht, wenn es eine gibt. Das Datum steht
 * links neben der Leiste, solange die Karte breit genug ist (documents.css,
 * .document-card__foot). */
export function renderGridCard(doc: FamilyDocument): Markup {
  const selected = state.selectMode && state.selected.has(doc.id);
  return html`
    <article class="document-card${selected ? ' is-selected' : ''}" data-id="${doc.id}">
      ${renderThumbSlot(doc, 'document-card__media')}
      <div class="document-card__body">
        <h2 class="document-card__title" title="${doc.name}">${doc.name}</h2>
        ${doc.description ? html`<p class="document-card__description">${doc.description}</p>` : nothing}
        <div class="document-card__meta">${renderMeta(doc)}</div>
      </div>
      <div class="document-card__foot">
        <span class="document-card__date">${dateText(doc.updated_at)}</span>
        ${state.selectMode ? renderSelectBox(doc) : actionBar(doc, 'document-card__actions')}
      </div>
    </article>
  `;
}

// Die Zeile trägt bewusst mehr als die Karte: Datum und Größe stehen als eigene
// Spalten rechts. Vorher zeigte die Listenansicht kein Datum — der Wechsel von
// Raster auf Liste nahm Information weg, statt Dichte zu gewinnen.
export function renderListItem(doc: FamilyDocument): Markup {
  const selected = state.selectMode && state.selected.has(doc.id);
  return html`
    <article class="list-row document-row${selected ? ' is-selected' : ''}" data-id="${doc.id}">
      ${state.selectMode && mayManage(doc) ? renderSelectBox(doc) : renderRowGlyph(doc)}
      <div class="list-row__main document-row__body">
        <h2 class="list-row__name document-row__title">${doc.name}</h2>
        ${/* DATUM UND GROESSE AUCH SCHMAL (R22, D11): unter 30rem faellt die
             Spalte rechts (documents.css), und die Zeile trug nur noch
             Kategorie und Ordner. Dieselben zwei Angaben stehen dann in der
             Metazeile hinter dem Ablauf und VOR der Kategorie: die nennt das
             Zeichen am Zeilenanfang schon, sie darf als Erste weichen (bei
             "Versicherung" fiel sonst das Datum aus der Zeile). Breit ist
             diese Fassung aus dem Baum. */ nothing}
        <div class="list-row__meta document-row__meta">${renderMeta(doc, { showSize: false, stats: html`<span class="document-row__meta-stats">${dateText(doc.updated_at)} · ${formatFileSize(doc.file_size)}</span>` })}</div>
      </div>
      <div class="document-row__stats">
        <span class="document-row__date">${dateText(doc.updated_at)}</span>
        <span class="document-row__size">${formatFileSize(doc.file_size)}</span>
      </div>
      ${state.selectMode ? nothing : actionBar(doc, 'document-row__actions')}
    </article>
  `;
}
