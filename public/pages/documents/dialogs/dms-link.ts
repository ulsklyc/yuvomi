/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import {
  openModal as openSharedModal,
  closeModal,
  captureModalContext,
} from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { attachOverlay } from '/utils/overlay-history.ts';
import { inertOutside } from '/utils/background-inert.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { docState, state } from '../state.ts';
import { readOnly } from '../access.ts';
import { stillShown } from '../common.ts';
import { loadDocuments } from '../data.ts';
import { reportError } from '../errors.ts';
import { fileTypeLabel, wireThumbnails } from '../views/card.ts';
import { renderAll } from '../views/frame.ts';

/** A hit of the DMS search (DmsSearchResult in server/openapi/schemas/documents.ts). */
interface DmsSearchItem {
  id: string;
  title: string;
  created?: string;
  filename?: string | null;
  url?: string;
}

// --------------------------------------------------------
// DMS Link Modal
// --------------------------------------------------------

export function openDmsLinkModal() {
  if (readOnly()) return;
  if (!state.dmsAccounts.length) return;
  openSharedModal({
    title: t('documents.linkFromDms'),
    size: 'md',
    mount(body: HTMLElement) {
      draw(body, html`<div id="dms-modal-root"></div>`);
    },
    onSave(panel) {
      const root = panel.querySelector('#dms-modal-root');
      if (!root) return;

      let selectedAccountId = state.dmsAccounts[0].id;

      // ASN-Hinweis ist Paperless-spezifisch (Discussion #511): nur einblenden,
      // wenn das aktive Konto ein Paperless-ngx ist (Papra kennt keine ASN).
      const providerOf = (id: number) => state.dmsAccounts.find((a) => String(a.id) === String(id))?.provider;
      const hint = document.createElement('p');
      hint.className = 'form-hint dms-search-hint';
      hint.textContent = t('documents.dmsAsnHint');
      const syncHint = () => { hint.hidden = providerOf(selectedAccountId) !== 'paperless'; };

      // Account selector — only render when multiple accounts exist
      if (state.dmsAccounts.length > 1) {
        const accountLabel = document.createElement('label');
        accountLabel.className = 'label';
        accountLabel.setAttribute('for', 'dms-account-select');
        accountLabel.textContent = t('documents.dmsAccountLabel');

        const accountSelect = document.createElement('select');
        accountSelect.className = 'input dms-account-select';
        accountSelect.id = 'dms-account-select';
        for (const account of state.dmsAccounts) {
          const option = document.createElement('option');
          option.value = account.id as unknown as string;
          option.textContent = account.name;
          accountSelect.appendChild(option);
        }

        accountSelect.addEventListener('change', () => {
          // Als Zahl (#2810): der Wert eines <select> ist Text.
          selectedAccountId = Number(accountSelect.value);
          syncHint();
          // Re-run listing for the new account (empty query lists all documents).
          runDmsSearch(input.value.trim());
        });

        root.append(accountLabel, accountSelect);
      }

      // Sichtbares Label statt Placeholder-only: der Placeholder verschwindet beim
      // Tippen und ist kein Label-Ersatz für Screenreader. Das Feld selbst ist
      // das geteilte Suchfeld (renderPageSearch, Komponenten-Kanon Runde 5); es
      // traegt den Namen schon als eigenes <label>, die sichtbare Zeile darueber
      // ist deshalb nur Beschriftung (aria-hidden), sonst hiesse das Feld doppelt.
      const searchLabel = document.createElement('p');
      searchLabel.className = 'label';
      searchLabel.setAttribute('aria-hidden', 'true');
      searchLabel.textContent = t('documents.dmsSearchLabel');

      const searchHost = document.createElement('div');
      draw(searchHost, html`${foreign(renderPageSearch({
        id: 'dms-search',
        label: t('documents.dmsSearchLabel'),
        placeholder: t('documents.dmsSearchPlaceholder'),
        clearLabel: t('common.searchClear'),
      }))}`);
      const searchField = searchHost.firstElementChild!;
      const input = searchField.querySelector<HTMLInputElement>('#dms-search')!;

      const results = document.createElement('ul');
      results.id = 'dms-results';
      results.className = 'dms-results';
      results.setAttribute('aria-busy', 'false');

      root.append(searchLabel, searchField, hint, results);
      syncHint();

      // Ein Netzwerk-/Serverfehler ist kein leeres Suchergebnis: der alte Code
      // zeigte für beides „Keine Treffer im DMS", sodass ein toter DMS-Server wie
      // ein leerer aussah. Fehler bekommen jetzt eigene Copy und einen Retry.
      const showSearchError = (q: string) => {
        results.replaceChildren();
        const li = document.createElement('li');
        li.className = 'dms-results__error';
        li.setAttribute('role', 'alert');
        const text = document.createElement('span');
        text.textContent = t('documents.dmsSearchError');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn--secondary btn--sm';
        retry.textContent = t('common.retry');
        retry.addEventListener('click', () => runDmsSearch(q));
        li.append(text, retry);
        results.appendChild(li);
      };

      const runDmsSearch = async (q: string) => {
        results.setAttribute('aria-busy', 'true');
        results.replaceChildren();
        const loading = document.createElement('li');
        loading.className = 'form-hint';
        loading.textContent = t('documents.dmsSearching');
        results.appendChild(loading);
        try {
          const res = await api.get(`/documents/dms/search?account_id=${selectedAccountId}&q=${encodeURIComponent(q)}`);
          renderDmsResults(results, res.data, selectedAccountId);
        } catch {
          showSearchError(q);
        } finally {
          results.setAttribute('aria-busy', 'false');
        }
      };

      // Leere Eingabe listet alle Dokumente (statt zu leeren), damit der Nutzer
      // ohne exakte Suchbegriffe durchblättern kann (Issue #449) - auch nach
      // dem Leeren-Knopf des Feldes.
      wirePageSearch(root, { id: 'dms-search', delay: 300, onQuery: (q) => runDmsSearch(q.trim()) });
      if (window.lucide) lucide.createIcons({ el: root });

      // Beim Öffnen bereits die volle Dokumentliste zeigen.
      runDmsSearch('');

      setTimeout(() => input.focus(), 60);
    },
  });
}

function renderDmsResults(container: HTMLElement, items: DmsSearchItem[] | null | undefined, accountId: number) {
  container.replaceChildren();
  if (!items || !items.length) {
    const li = document.createElement('li');
    li.className = 'form-hint';
    li.textContent = t('documents.dmsNoResults');
    container.appendChild(li);
    return;
  }
  const provider = state.dmsAccounts.find((a) => String(a.id) === String(accountId))?.provider;
  const supportsThumb = provider === 'paperless';
  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'dms-result';

    // Vorschau (Issue #533, vergrößert in #536): Thumbnail der ersten Seite im
    // Seitenformat statt als Briefmarke, mit Glyph-Fallback. Ein Klick öffnet die
    // große Vorschau im Modal - erst dort entscheidet man, ob es das richtige
    // Dokument ist. Ohne Thumbnail bleibt es beim Direktlink ins DMS.
    const canOpen = /^https?:\/\//i.test(item.url || '');
    let media: HTMLElement & { type?: string; disabled?: boolean; href?: string; target?: string; rel?: string };
    if (supportsThumb) {
      media = document.createElement('button');
      media.type = 'button';
      media.className = 'dms-result__media dms-result__media--action';
      setMediaAffordance(media, t('documents.dmsPreviewOpen'));
      media.addEventListener('click', () => {
        const thumb = media.querySelector<HTMLImageElement>('img[data-thumb]');
        if (thumb && !thumb.hasAttribute('data-thumb-pending')) {
          openDmsPreview({ item, src: thumb.src, canOpen, onLink: () => linkDmsDocument(item, accountId) });
        } else if (canOpen) {
          window.open(item.url, '_blank', 'noopener,noreferrer');
        }
      });
    } else if (canOpen) {
      media = document.createElement('a');
      media.className = 'dms-result__media dms-result__media--link';
      media.href = item.url as string;
      media.target = '_blank';
      media.rel = 'noopener noreferrer';
      setMediaAffordance(media, t('documents.dmsOpenExternal'));
    } else {
      media = document.createElement('span');
      media.className = 'dms-result__media';
    }
    draw(media, html`<span class="dms-result__glyph" data-thumb-icon><i data-lucide="file-text" aria-hidden="true"></i></span>`, 'beforeend');
    if (supportsThumb) {
      const img = document.createElement('img');
      img.className = 'dms-result__thumb';
      img.dataset.thumb = '';
      img.loading = 'lazy';
      img.alt = '';
      img.width = 72;
      img.height = 96;
      // Nicht `hidden`: ohne Flaeche laedt ein lazy-Bild nie (#4089).
      img.dataset.thumbPending = '';
      img.src = `/api/v1/documents/dms/thumbnail?account_id=${encodeURIComponent(accountId)}&dms_document_id=${encodeURIComponent(item.id)}`;
      // Ohne Thumbnail gibt es nichts zu vergrößern: die Kachel fällt auf den
      // DMS-Direktlink zurück bzw. wird zur reinen Anzeige.
      img.addEventListener('error', () => {
        if (canOpen) setMediaAffordance(media, t('documents.dmsOpenExternal'));
        else {
          media.disabled = true;
          media.removeAttribute('title');
          media.removeAttribute('aria-label');
        }
      }, { once: true });
      media.appendChild(img);
    }
    if (supportsThumb || canOpen) {
      // Ein Lupen- bzw. Oeffnen-Symbol in der Ecke der Vorschau, dauerhaft
      // sichtbar (R8 H14) - bis dahin tauchte es nur beim Ueberfahren auf.
      const glyph = supportsThumb ? 'zoom-in' : 'external-link';
      draw(media, html`<span class="dms-result__open" aria-hidden="true"><i data-lucide="${glyph}"></i></span>`, 'beforeend');
    }

    const text = document.createElement('span');
    text.className = 'dms-result__text';
    const label = document.createElement('span');
    label.className = 'dms-result__title';
    label.textContent = item.title;
    text.appendChild(label);
    const typeLabel = fileTypeLabel(item.filename);
    const sub = [item.filename, typeLabel].filter((v) => v && v !== item.title).join(' · ');
    if (sub) {
      const subEl = document.createElement('span');
      subEl.className = 'dms-result__sub';
      subEl.textContent = sub;
      text.appendChild(subEl);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--primary btn--sm';
    btn.textContent = t('documents.dmsLinkBtn');

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const ok = await linkDmsDocument(item, accountId);
      if (!ok) btn.disabled = false;
    });

    li.append(media, text, btn);
    container.appendChild(li);
  }
  if (window.lucide) lucide.createIcons({ el: container });
  wireThumbnails(container);
}

// Titel und Screenreader-Label einer Vorschaukachel gemeinsam setzen - beide
// beschreiben dieselbe Aktion und dürfen nie auseinanderlaufen.
/** @param {HTMLElement} el @param {string} label */
function setMediaAffordance(el: HTMLElement, label: string) {
  el.title = label;
  el.setAttribute('aria-label', label);
}

// Verknüpft ein DMS-Dokument mit der Dokumentenliste. Gibt true bei Erfolg zurück,
// damit der auslösende Button im Fehlerfall wieder bedienbar wird.
export async function linkDmsDocument(item: DmsSearchItem, accountId: number | string) {
  const modalContext = captureModalContext();
  const owner = /** @type {HTMLElement | null} */ (docState._container);
  try {
    // Feste, vorhersagbare Kategorie: früher erbte das verknüpfte Dokument
    // stillschweigend das gerade aktive Filter-Chip, was nirgends stand.
    // Anpassen geht danach über „Bearbeiten".
    await api.post('/documents/dms/link', {
      account_id: Number(accountId),
      dms_document_id: item.id,
      category: 'other',
      visibility: 'family',
    });
    // Nur den Verknuepfen-Dialog, nie einen inzwischen geoeffneten anderen (#1997).
    closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => loadDocuments());
    if (!stillShown(owner)) return true;
    renderAll({ motion: true });
    refocusAfterRender();
    return true;
  } catch (err) {
    // Der Verknuepfen-Dialog zeigt einen veralteten Stand, wenn das Konto
    // oder das Dokument im DMS fehlt: dann geht er zu.
    reportError(err, { owner, dialog: modalContext });
    return false;
  }
}

// Große Vorschau über dem Auswahl-Modal (Issue #536): die Kachel in der Liste
// bleibt kompakt, das Dokument wird trotzdem lesbar geprüft, bevor man verknüpft.
// Bewusst kein zweites openModal - das Modal-System hält genau ein Overlay.
function openDmsPreview({ item, src, canOpen, onLink }: { item: DmsSearchItem; src: string; canOpen: boolean; onLink: () => Promise<boolean> }) {
  const panel = document.querySelector('#shared-modal-overlay .modal-panel');
  if (!panel) return;
  const opener = document.activeElement as HTMLElement | null;

  const layer = document.createElement('div');
  layer.className = 'dms-preview';
  layer.setAttribute('role', 'dialog');
  layer.setAttribute('aria-modal', 'true');
  layer.setAttribute('aria-label', item.title);

  const box = document.createElement('div');
  box.className = 'dms-preview__panel';

  const header = document.createElement('div');
  header.className = 'dms-preview__header';
  header.dataset.dialogActions = '';
  const heading = document.createElement('p');
  heading.className = 'dms-preview__title';
  heading.textContent = item.title;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dms-preview__close';
  close.setAttribute('aria-label', t('common.close'));
  draw(close, html`<i data-lucide="x" aria-hidden="true"></i>`, 'beforeend');
  header.append(heading, close);

  const figure = document.createElement('div');
  figure.className = 'dms-preview__figure';
  const img = document.createElement('img');
  img.className = 'dms-preview__img';
  img.src = src;
  img.alt = '';
  figure.appendChild(img);

  const actions = document.createElement('div');
  actions.className = 'dms-preview__actions';
  actions.dataset.dialogActions = '';
  if (canOpen) {
    const open = document.createElement('a');
    open.className = 'btn btn--secondary';
    open.href = item.url as string;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.textContent = t('documents.dmsOpenExternal');
    actions.appendChild(open);
  }
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'btn btn--primary';
  link.textContent = t('documents.dmsLinkBtn');
  link.addEventListener('click', async () => {
    link.disabled = true;
    const ok = await onLink();
    if (!ok) link.disabled = false;
  });
  actions.appendChild(link);

  box.append(header, figure, actions);
  layer.appendChild(box);

  let releaseBackground = () => {};
  const dismiss = () => {
    document.removeEventListener('keydown', onKey, true);
    layer.remove();
    releaseBackground();
    opener?.focus?.();
  };
  // Wie bei Escape gilt fuer die Zurueck-Geste: sie schliesst zuerst die
  // Vorschau, nicht die Auswahl darunter (#871).
  attachOverlay(layer, dismiss);
  // Capture-Phase: das Modal schließt auf Escape über einen Listener am document.
  // Hier wird das Ereignis abgefangen, damit Escape zuerst nur die Vorschau
  // schließt und nicht gleich die ganze Auswahl wegräumt.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    dismiss();
  };
  document.addEventListener('keydown', onKey, true);
  close.addEventListener('click', dismiss);
  layer.addEventListener('click', (e) => { if (e.target === layer) dismiss(); });

  panel.appendChild(layer);
  // Die Auswahl darunter ist gesperrt, solange die Vorschau offen ist
  // (utils/background-inert.ts); freigegeben VOR der Fokus-Rueckgabe.
  releaseBackground = inertOutside(layer);
  if (window.lucide) lucide.createIcons({ el: layer });
  close.focus();
}
