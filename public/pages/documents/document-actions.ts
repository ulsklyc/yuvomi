/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import { selectModal } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { collapseRow } from '/utils/list-motion.ts';
import { documentStorageBackend } from '/utils/document-thumbs.ts';
import { isGone } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { docState, docHooks, state } from './state.ts';
import { mayManage } from './access.ts';
import { stillShown } from './common.ts';
import { openContextMenu } from './context-menu.ts';
import { loadDocuments } from './data.ts';
import { openDocumentModal } from './dialogs/document.ts';
import { openDocumentViewer } from './dialogs/viewer.ts';
import { reportError } from './errors.ts';
import { applyFilters } from './filters.ts';
import { renderAll } from './views/frame.ts';
import type { FamilyDocument } from './types.ts';
import { showToast } from '/utils/toast-show.ts';

// Overflow-Menü einer Dokumentkarte/-zeile: Sekundäraktionen aus der Aktionszeile
// (bearbeiten, archivieren, an DMS senden, löschen) — hält die Zeile auf zwei
// Primäraktionen (Ansehen/Download) + Kebab begrenzt.
export function openDocumentMenu(doc: FamilyDocument, anchorBtn: HTMLElement) {
  // Ohne Verwaltungsrecht hat das Menue keinen Eintrag ausser „Ansehen" - dann
  // gibt es den Kebab gar nicht (renderActions) und das Auge bleibt stehen.
  if (!mayManage(doc)) return;
  const archived = doc.status === 'archived';
  const canPushDms = documentStorageBackend(doc) !== 'dms' && state.dmsAccounts.length > 0;
  // ANSEHEN STEHT HIER, WENN DIE LEISTE ES NICHT ZEIGT. Die kompakte Zeile
  // (unter 30rem) traegt kein Auge mehr - ein Tipp auf die Zeile oeffnet den
  // Betrachter (Re-Critique 2026-09-25). Die Zeile ist aber kein Tab-Stopp;
  // wer per Tastatur kommt, landet auf dem Kebab, und ohne diesen Eintrag
  // waere das Dokument ohne Maus nicht zu oeffnen (Codex-Review zu PR #754).
  const eye = anchorBtn.closest('[role="toolbar"]')?.querySelector('[data-action="view"]');
  const viewShown = eye?.getClientRects().length! > 0;
  openContextMenu(anchorBtn, html`
    ${viewShown ? nothing : html`
    <button class="documents-context-menu__item" type="button" role="menuitem" data-menu-action="view">
      <i data-lucide="eye" aria-hidden="true"></i><span>${t('documents.viewAction')}</span>
    </button>`}
    <button class="documents-context-menu__item" type="button" role="menuitem" data-menu-action="edit">
      <i data-lucide="pencil" aria-hidden="true"></i><span>${t('common.edit')}</span>
    </button>
    <button class="documents-context-menu__item" type="button" role="menuitem" data-menu-action="move">
      <i data-lucide="folder-input" aria-hidden="true"></i><span>${t('documents.moveAction')}</span>
    </button>
    <button class="documents-context-menu__item" type="button" role="menuitem" data-menu-action="archive">
      <i data-lucide="${archived ? 'archive-restore' : 'archive'}" aria-hidden="true"></i><span>${archived ? t('documents.restoreAction') : t('documents.archiveAction')}</span>
    </button>
    ${canPushDms ? html`
    <button class="documents-context-menu__item" type="button" role="menuitem" data-menu-action="push-dms">
      <i data-lucide="upload" aria-hidden="true"></i><span>${t('documents.pushToDms')}</span>
    </button>` : nothing}
    <div class="popover-menu__separator" role="separator"></div>
    <button class="documents-context-menu__item documents-context-menu__item--danger" type="button" role="menuitem" data-menu-action="delete">
      <i data-lucide="trash-2" aria-hidden="true"></i><span>${t('common.delete')}</span>
    </button>
  `, (action: string) => runDocumentAction(action, doc));
}

/** Ein Tipp im Auswahlmodus: das Dokument in die Auswahl oder heraus. */
export function toggleDocumentSelection(card: HTMLElement | null) {
  if (!card) return;
  const id = Number(card.dataset.id);
  // Der Tipp auf eine Karte ohne Kreis waehlt nichts aus (Besitzregel).
  if (!mayManage(state.allDocuments.find((doc) => doc.id === id))) return;
  const next = !state.selected.has(id);
  if (next) state.selected.add(id);
  else state.selected.delete(id);
  const box = card.querySelector('[data-select-id]');
  if (box) {
    box.classList.toggle('select-circle--on', next);
    box.setAttribute('aria-pressed', String(next));
  }
  card.classList.toggle('is-selected', next);
  docHooks.updateSelectUI!();
}

export function handleDocumentAction(e: Event) {
  // Im Auswahlmodus ist die ganze Karte/Zeile ein Umschalter - der Kreis ist
  // die sichtbare Anzeige, nicht das einzige Ziel (Fitts' Law auf Touch).
  if (state.selectMode) {
    toggleDocumentSelection((e.target as Element).closest<HTMLElement>('[data-id]'));
    return;
  }
  const menuBtn = (e.target as Element).closest<HTMLElement>('[data-action="menu"]');
  if (menuBtn) {
    const doc = state.documents.find((item) => String(item.id) === String(menuBtn.dataset.id));
    if (doc) openDocumentMenu(doc, menuBtn);
    return;
  }
  // Klick auf Karte/Zeile (nicht auf einen Button/Link) → Viewer öffnen
  if (!(e.target as Element).closest('[data-action]') && !(e.target as Element).closest('a') && !(e.target as Element).closest('.btn')) {
    const card = (e.target as Element).closest<HTMLElement>('[data-id]');
    if (card) {
      const doc = state.documents.find((item) => String(item.id) === String(card.dataset.id));
      if (doc) openDocumentViewer(doc);
    }
    return;
  }
  const btn = (e.target as Element).closest<HTMLElement>('[data-action]');
  if (!btn) return;
  const doc = state.documents.find((item) => String(item.id) === String(btn.dataset.id));
  if (doc) runDocumentAction(btn.dataset.action!, doc);
}

/** Was jedes Konto darf, das die Seite sieht. Alles andere fragt mayManage(). */
export const READ_SAFE_ACTIONS = new Set(['view']);

export async function runDocumentAction(action: string, doc: FamilyDocument) {
  // POSITIVLISTE, zweite Linie hinter dem Markup: eine morgen ergaenzte
  // Menue-Aktion ist ohne Verwaltungsrecht standardmaessig zu (Regel 2).
  if (!READ_SAFE_ACTIONS.has(action) && !mayManage(doc)) return;
  if (action === 'view') openDocumentViewer(doc);
  if (action === 'edit') openDocumentModal(doc);
  if (action === 'move') {
    state.selected = new Set([doc.id]);
    await docHooks.moveSelected!();
    state.selected.clear();
    return;
  }
  // Wie archiveSelected(): ein abgewiesener Schreibvorgang wird gemeldet,
  // nicht als unbehandelte Rejection verschluckt, und die Liste bleibt, wie sie war.
  if (action === 'archive') {
    const owner = docState._container;
    try {
      await api.patch(`/documents/${doc.id}/archive`, { archived: doc.status !== 'archived' });
      showToast(doc.status === 'archived' ? t('documents.restoredToast') : t('documents.archivedToast'), 'success');
      await reloadAfterSave(() => loadDocuments());
      if (!stillShown(owner)) return;
      renderAll({ motion: true });
    } catch (err) {
      reportError(err, { owner });
    }
  }
  if (action === 'push-dms') {
    if (!state.dmsAccounts.length) return;
    let accountId: number | string | null = state.dmsAccounts[0].id;
    if (state.dmsAccounts.length > 1) {
      // Bei mehreren DMS-Konten Ziel auswählen lassen (promise-basiertes Auswahl-Modal
      // ohne Dirty-Check, Abbruch → null).
      accountId = await selectModal(
        t('documents.pushToDms'),
        state.dmsAccounts.map((account) => ({ value: account.id, label: account.name })),
      );
      if (!accountId) return;
    }
    const owner = docState._container;
    try {
      // Als Zahl (#2810): das Auswahl-Modal liefert den Wert als Text.
      await api.post('/documents/dms/push', { account_id: Number(accountId), document_id: doc.id });
      showToast(t('documents.pushToDmsQueued'), 'success');
    } catch (err) {
      reportError(err, { owner });
    }
    return;
  }
  if (action === 'delete') deleteDocuments([doc]);
}

// Optimistisches Löschen mit 5-Sekunden-Undo, für Einzel- und Mehrfachauswahl.
// Die Wiederherstellung hängt die Dokumente einfach zurück in `allDocuments` —
// die Reihenfolge stellt applyFilters() über die aktive Sortierung wieder her
// (früher wurde hier fest nach Namen sortiert, was die Datums-Sortierung des
// Servers zerschoss).
export function deleteDocuments(docs: FamilyDocument[]) {
  // Vor dem optimistischen Entfernen: sonst verschwaende die Karte, und der
  // Server gaebe sie nach dem Rueckgaengig-Fenster mit einer Fehlermeldung zurueck.
  docs = docs.filter(mayManage);
  if (!docs.length) return;
  const ids = new Set(docs.map((doc) => doc.id));
  const owner = docState._container;
  state.allDocuments = state.allDocuments.filter((doc) => !ids.has(doc.id));
  applyFilters();
  // In der Liste klappt die Zeile aus, die Nachbarn ruecken nach, erst dann
  // steht die Liste ohne sie neu (der Zustand ist schon geaendert: ein
  // Neuzeichnen, das dazwischenkommt, zeigt dasselbe Ergebnis ohne Bewegung).
  // Im Raster haelt die Nachbarkarte die Zeilenhoehe - dort gleiten die
  // Nachbarn in die Luecke (FLIP in redrawList).
  const leaving = state.view === 'list'
    ? [...(owner?.querySelectorAll<HTMLElement>('#documents-list .document-row[data-id]') ?? [])]
      .filter((row) => ids.has(Number(row.dataset.id)))
    : [];
  Promise.all(leaving.map((row) => collapseRow(row))).then(() => {
    if (stillShown(owner)) renderAll({ motion: true });
  });

  const restore = () => {
    state.allDocuments = [...state.allDocuments, ...docs];
    applyFilters();
    renderAll({ motion: true });
  };

  const message = docs.length === 1
    ? t('documents.deletedToast')
    : t('documents.bulkDeletedToast', { count: docs.length });
  scheduleUndoableDelete({
    message,
    commit: async ({ keepalive }) => {
      // ALLE abwarten, auch wenn eines scheitert (Review zu #1994): sonst laedt
      // die Seite nach, waehrend ein anderes Loeschen noch laeuft, und dessen
      // Dokument kaeme zurueck. Gemeldet wird der erste Fehler.
      const outcomes = await Promise.allSettled(docs.map((doc) => api.delete(`/documents/${doc.id}`, { keepalive })));
      const failed = outcomes.find((outcome) => outcome.status === 'rejected');
      if (failed) throw failed.reason;
      // Seite inzwischen verlassen: die Löschung ist durch, aber es gibt nichts
      // mehr zu zeichnen — kein Nachladen auf einen abgehängten Container.
      if (keepalive || !stillShown(owner)) return;
      await loadDocuments();
      // Und noch einmal NACH dem Laden (Codex an #2001): waehrend des GET kann
      // die Seite verlassen oder neu betreten worden sein.
      if (!stillShown(owner)) return;
      renderAll();
    },
    restore: (err) => {
      if (!stillShown(owner)) return;
      // "Gibt es nicht mehr": nicht zurueckstellen, was der Server nicht mehr
      // zeigt - reportError laedt nach, und die Liste sagt, was steht.
      if (err && isGone(err)) { reportError(err, { owner }); return; }
      restore();
      if (err) reportError(err, { owner });
    },
  });
}
