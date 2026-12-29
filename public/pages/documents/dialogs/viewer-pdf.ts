/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { docHooks } from '../state.ts';
import type { FamilyDocument } from '../types.ts';

/** What the teardown has to release; filled while the PDF loads. */
interface PdfRenderState {
  destroyed: boolean;
  pdf: { destroy(): unknown } | null;
  observer: IntersectionObserver | null;
  resizeObs: ResizeObserver | null;
  resizeTimer: ReturnType<typeof setTimeout> | null;
}

// Maximal gleichzeitig gehaltene gerenderte Seiten-Canvases (LRU). Begrenzt den Speicher
// auch bei sehr großen PDFs auf Mobilgeräten; nicht sichtbare Seiten fallen auf Platzhalter zurück.
const PDF_MAX_RENDERED = 6;

/** A reader looks for the signature in the first 1024 bytes, not only at byte 0. */
const PDF_HEAD_BYTES = 1024;

/** Whether the answer starts like a PDF; reads its head only. */
async function startsLikePdf(res: Response): Promise<boolean> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder('latin1');
  let head = '';
  while (head.length < PDF_HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    head += decoder.decode(value, { stream: true });
  }
  return head.slice(0, PDF_HEAD_BYTES).includes('%PDF-');
}

/**
 * THE BUILT-IN VIEWER SAYS NOTHING WHEN IT CANNOT SHOW A FILE (#1511): an iframe
 * reports no error, and the stage stayed empty or showed the answer of the
 * server as text. So the head of the same answer is read next to it, and what is
 * no PDF gets the sentence the pdf.js way already says. A request that does not
 * come through proves nothing about the file: the iframe stays.
 * Returns the teardown for the closing dialog.
 */
export function replaceUnreadablePdf(panel: HTMLElement, previewUrl: string, doc: FamilyDocument): () => void {
  const abort = new AbortController();
  (async () => {
    try {
      const res = await fetch(previewUrl, { credentials: 'same-origin', signal: abort.signal });
      // 429 is about the number of requests, not about the file.
      if (res.status === 429 || res.ok && (!res.body || await startsLikePdf(res))) return;
    } catch {
      return;
    } finally {
      // The rest of a large file is not needed. Before the check below: it is the dialog that closes.
      if (!abort.signal.aborted) abort.abort('read');
    }
    const frame = panel.querySelector<HTMLElement>('.document-viewer__pdf');
    if (abort.signal.reason !== 'read' || !frame?.isConnected) return;
    if (document.activeElement === frame) panel.querySelector<HTMLElement>('.modal-panel__close')?.focus();
    draw(frame, docHooks.renderViewerFallback!(doc, {
      hint: t('documents.viewerPdfFallbackHint'), icon: 'alert-triangle', alert: true,
    }), 'afterend');
    const fallback = frame.nextElementSibling;
    frame.remove();
    if (window.lucide && fallback) window.lucide.createIcons({ el: fallback });
  })();
  return () => abort.abort();
}

// Rendert ein PDF via pdf.js seitenweise on demand (IntersectionObserver): nur
// sichtbare/nahe Seiten werden auf Canvas gezeichnet, entfernte per LRU wieder freigegeben.
// Gibt eine synchrone Teardown-Funktion zurück (Worker/Dokument freigeben, Observer trennen),
// die beim Schließen des Modals aufgerufen wird. Fällt bei Fehlern auf Tab/Download zurück.
export function renderPdfPages(container: HTMLElement | null, previewUrl: string, doc: FamilyDocument, _downloadUrl: string): () => void {
  const state: PdfRenderState = { destroyed: false, pdf: null, observer: null, resizeObs: null, resizeTimer: null };
  const teardown = () => {
    state.destroyed = true;
    if (state.observer) { state.observer.disconnect(); state.observer = null; }
    if (state.resizeObs) { state.resizeObs.disconnect(); state.resizeObs = null; }
    if (state.resizeTimer) { clearTimeout(state.resizeTimer); state.resizeTimer = null; }
    if (state.pdf) { try { state.pdf.destroy(); } catch { /* already gone */ } state.pdf = null; }
  };
  if (!container) return teardown;

  // Live-Region + Slots aus der Markup-Vorlage (renderViewerContent).
  const content = container.querySelector('[data-pdf-content]') || container;
  const liveEl = container.querySelector('[data-pdf-live]');
  const indicatorEl = container.querySelector<HTMLElement>('[data-pdf-indicator]');
  const loadingTextEl = container.querySelector('[data-pdf-loading-text]');
  // Nur der Modal-Body scrollt (kein verschachtelter Scroller): Observer misst gegen ihn.
  const scrollRoot = container.closest('.modal-panel__body');

  const showFallback = () => {
    if (state.destroyed) return;
    if (indicatorEl) indicatorEl.hidden = true;
    draw(content, docHooks.renderViewerFallback!(doc, {
      hint: t('documents.viewerPdfFallbackHint'), icon: 'alert-triangle', alert: true,
    }));
  };

  (async () => {
    try {
      const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
      if (state.destroyed) return;
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
      const loadingTask = pdfjs.getDocument({
        url: previewUrl,
        withCredentials: true,
        // Kein eval/WASM: hält die App-CSP (script-src 'self') unangetastet.
        isEvalSupported: false,
        // Ohne diese Daten rendern PDFs mit nicht-eingebetteten Standard-Fonts
        // (Helvetica/Times/Courier) ohne Text.
        standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
      });
      // Fortschritt in die Ladeanzeige spiegeln (große/langsame Dateien).
      loadingTask.onProgress = (progress: { loaded: number; total?: number } | null) => {
        if (state.destroyed || !loadingTextEl) return;
        const total = progress && progress.total;
        if (!total) return;
        const pct = Math.min(100, Math.round((progress.loaded / total) * 100));
        loadingTextEl.textContent = `${t('documents.viewerPdfLoading')} ${pct} %`;
      };
      const pdf = await loadingTask.promise;
      if (state.destroyed) { try { pdf.destroy(); } catch { /* noop */ } return; }
      state.pdf = pdf;

      // Breite erst nach dem nächsten Frame messen (Modal-Einblendung braucht ein Layout).
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (state.destroyed) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      let renderWidth = Math.max(240, container.clientWidth || 600);

      // Aspektverhältnis der ersten Seite als Default für alle Platzhalter (reserviert Scrollhöhe,
      // wird beim tatsächlichen Rendern je Seite auf den echten Wert korrigiert).
      const firstPage = await pdf.getPage(1);
      if (state.destroyed) return;
      const firstUnit = firstPage.getViewport({ scale: 1 });
      const defaultRatio = firstUnit.width / firstUnit.height;

      const wrappers = new Map<number, HTMLDivElement>();
      const rendered = new Map<number, HTMLCanvasElement>();
      const inFlight = new Set<number>();
      const failed = new Set<number>();
      const visible = new Set<number>();
      const order: number[] = [];

      // Das Poster der ersten Seite zieht in ihren Platzhalter um und bleibt,
      // bis die Seite gezeichnet ist (renderPage ersetzt den Inhalt).
      const poster = content.querySelector('.document-viewer__poster--page');
      content.replaceChildren();
      for (let n = 1; n <= pdf.numPages; n += 1) {
        const wrap = document.createElement('div');
        wrap.className = 'document-viewer__pdf-page';
        wrap.dataset.page = String(n);
        wrap.style.aspectRatio = String(defaultRatio);
        if (n === 1 && poster) wrap.appendChild(poster);
        // Rein grafisch (kein Textlayer) -> aria-hidden; die vorlesbare Alternative liegt im
        // sr-only-Hinweis + Meta-Leiste. Der sichtbare Seitenindikator übernimmt "n von total".
        wrap.setAttribute('aria-hidden', 'true');
        wrappers.set(n, wrap);
        content.appendChild(wrap);
      }

      const updateIndicator = () => {
        if (!indicatorEl || !visible.size) return;
        indicatorEl.textContent = t('documents.viewerPdfPageLabel', {
          n: Math.min(...visible), total: pdf.numPages,
        });
      };

      const renderPage = async (n: number) => {
        if (state.destroyed || rendered.has(n) || inFlight.has(n) || failed.has(n)) return;
        inFlight.add(n);
        try {
          const page = await pdf.getPage(n);
          if (state.destroyed) return;
          const unit = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: (renderWidth / unit.width) * dpr });
          const canvas = document.createElement('canvas');
          canvas.className = 'document-viewer__pdf-canvas';
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          const ctx = canvas.getContext('2d')!;
          await page.render({ canvasContext: ctx, viewport }).promise;
          if (state.destroyed) return;
          const wrap = wrappers.get(n);
          if (!wrap) return;
          wrap.style.aspectRatio = String(unit.width / unit.height);
          wrap.replaceChildren(canvas);
          rendered.set(n, canvas);
          order.push(n);
          // LRU: entfernte Seiten auf Platzhalter zurücksetzen, Speicher freigeben.
          while (order.length > PDF_MAX_RENDERED) {
            const old = order.shift()!;
            if (old === n || !rendered.has(old)) continue;
            const oldWrap = wrappers.get(old);
            if (oldWrap) oldWrap.replaceChildren();
            rendered.delete(old);
          }
        } catch {
          // Eine einzelne fehlerhafte Seite: Inline-Fehlerzustand statt endlosem Shimmer,
          // als fehlgeschlagen markieren (kein Retry-Loop beim Wieder-in-den-Blick-Scrollen).
          if (state.destroyed) return;
          failed.add(n);
          const wrap = wrappers.get(n);
          if (wrap) {
            wrap.style.aspectRatio = '';
            draw(wrap, html`<div class="document-viewer__pdf-page-error"><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('documents.viewerPdfPageError')}</span></div>`);
          }
        } finally {
          inFlight.delete(n);
        }
      };

      state.observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const n = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) { visible.add(n); renderPage(n); } else { visible.delete(n); }
        }
        updateIndicator();
      }, { root: scrollRoot || null, rootMargin: '300px 0px' });
      wrappers.forEach((wrap) => state.observer!.observe(wrap));
      renderPage(1);

      // Sichtbaren Seitenindikator freischalten + Ladeende für Screenreader ankündigen.
      if (indicatorEl) {
        indicatorEl.hidden = false;
        indicatorEl.textContent = t('documents.viewerPdfPageLabel', { n: 1, total: pdf.numPages });
      }
      if (liveEl) liveEl.textContent = t('documents.viewerPdfReady', { total: pdf.numPages });

      // Rotation/Größenänderung: bei relevanter Breitenänderung sichtbare Seiten neu rendern.
      state.resizeObs = new ResizeObserver(() => {
        if (state.resizeTimer) clearTimeout(state.resizeTimer);
        state.resizeTimer = setTimeout(() => {
          if (state.destroyed) return;
          const width = Math.max(240, container.clientWidth || 600);
          if (Math.abs(width - renderWidth) < 40) return;
          renderWidth = width;
          order.length = 0;
          rendered.forEach((canvas, n) => { const wrap = wrappers.get(n); if (wrap) wrap.replaceChildren(); });
          rendered.clear();
          const bounds = (scrollRoot || container).getBoundingClientRect();
          wrappers.forEach((wrap, n) => {
            const r = wrap.getBoundingClientRect();
            if (r.bottom > bounds.top - 300 && r.top < bounds.bottom + 300) renderPage(n);
          });
        }, 150);
      });
      state.resizeObs!.observe(container);
    } catch {
      showFallback();
    }
  })();

  return teardown;
}
