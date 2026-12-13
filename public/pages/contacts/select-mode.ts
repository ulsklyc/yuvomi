/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { errorSentence } from '/utils/friendly-error.js';
import { vibrate, scheduleUndoableDelete } from '/utils/ux.js';
import { t } from '/i18n.js';
import { setSelectionBulk } from '/utils/master-detail.js';
import { showToast } from '/utils/toast-show.js';
import { state } from './state.ts';
import { byName, readOnly } from './common.ts';
import { filterContacts, renderList } from './views/list.ts';
import { deleteManyOnServer } from './delete.ts';

/* DIE SAMMELAKTION IST DIE GETEILTE PILLE (Critique 2026-08-13).
 *
 * Hier stand eine eigene Auswahlleiste im Fluss der Seite: „Abbrechen" links,
 * die Zahl in der Mitte, „Alle auswählen" und ein vollflächig rotes „Löschen"
 * in einer ZWEITEN Zeile. Gemessen bei 390x844 schob sie rund 120px Chrome über
 * die Liste - zusammen mit Kopf und Filterzeile standen im Auswahlmodus 334 von
 * 844px als Kopf, bevor der erste Kontakt kam.
 *
 * Genau dieser Defekt ist der dokumentierte Anlass der Pille (list-row.css:
 * „103 von 552px Listenfläche, ausgelöst von einem einzigen abgehakten
 * Artikel"). Er stand hier unverändert, während seine Lösung eine Datei weiter
 * lag: die Küche hatte sie bekommen, die Kontakte nicht.
 *
 * Was der Umzug MITBRINGT, statt es hier ein zweites Mal zu bauen: die
 * Rückfrage vor dem Löschen, den Fokus, der danach auf einem lebenden Knopf
 * landet, die Zahl als Marke, wenn die Pille für den ganzen Satz zu schmal
 * wird, und Escape. Und er nimmt die zweite destruktive Sprache mit: rot
 * gefüllt hier gegen rot umrandet auf dem Shell-Material dort.
 *
 * Der AUSSTIEG bleibt, wo er war - beim Umschalter im Kopf, der `aria-pressed`
 * trägt, und auf Escape. Die Pille bekommt ihn nicht als dritte Kapsel: sie
 * bleibt einzeilig, und ein Auswahlmodus, den man nur unten verlassen kann,
 * hätte den Knopf oben zur Attrappe gemacht.
 */
export function enterSelectMode() {
  state.selectMode = true;
  state.selected.clear();
  syncSelectChrome();
  state._container!.querySelector('.contacts-page')?.classList.add('is-selecting');
  renderList();
  updateSelectUI();
}

export function exitSelectMode() {
  state.selectMode = false;
  state.selected.clear();
  // Der Fokus stand auf „Abbrechen", das gleich verschwindet: zurueck an den
  // Menue-Knopf, ueber den man hineingekommen ist - sonst faellt er auf <body>.
  const refocus = state._container!.querySelector('#contacts-select-cancel')?.contains(document.activeElement);
  syncSelectChrome();
  // ERST die Klasse, DANN der Fokus: im Auswahlmodus ist das Menue
  // ausgeblendet (contacts.css, R23) und nimmt keinen Fokus an.
  state._container!.querySelector('.contacts-page')?.classList.remove('is-selecting');
  if (refocus) state._container!.querySelector<HTMLElement>('.contacts-toolbar .page-tools-btn')?.focus();
  setSelectionBulk(state._md, null);
  renderList();
}

/**
 * Kopf im Auswahlmodus: „Abbrechen" sichtbar, der Menue-Eintrag „Auswaehlen"
 * gesperrt (man ist schon drin) - dieselbe Paarung wie in den Dokumenten.
 */
function syncSelectChrome() {
  const cancel = state._container?.querySelector<HTMLElement>('#contacts-select-cancel');
  if (cancel) cancel.hidden = !state.selectMode;
  const item = state._container?.querySelector<HTMLButtonElement>('#contacts-tools-menu [data-action="select-mode"]');
  if (item) item.disabled = state.selectMode;
}

function updateSelectUI() {
  if (!state.selectMode) { setSelectionBulk(state._md, null); return; }
  const n = state.selected.size;
  const actions: Record<string, unknown>[] = [{ label: t('contacts.selectAll'), onClick: () => toggleSelectAll() }];
  // Ohne Auswahl gibt es nichts zu löschen, und die Kapsel steht dann gar nicht
  // da - dieselbe Sprache wie in der Küche, wo die ganze Pille erst mit dem
  // ersten Haken erscheint. Ein abgeschalteter Knopf wäre die dritte Antwort
  // auf „hier ist gerade nichts zu tun", neben Weglassen und Verschwinden.
  if (n > 0) {
    actions.push({
      label: t('common.delete'),
      ariaLabel: t('contacts.bulkDeleteConfirm', { count: n }),
      // Die Zahl als Marke: sie wird sichtbar, wo das Subjekt links wegfällt.
      // „Löschen" ohne genanntes Objekt über einer Kontaktliste ist der Satz,
      // den man am wenigsten raten möchte.
      count: n,
      danger: true,
      confirm: { question: t('contacts.bulkDeleteConfirm', { count: n }) },
      onClick: () => deleteSelected(),
    });
  }
  // In der Spalte „N ausgewaehlt" (Muster Mail), darunter die Pille (R19).
  setSelectionBulk(state._md, { label: t('contacts.selectCount', { count: n }), actions });
}

/** Ein Tipp im Auswahlmodus: den Kontakt in die Auswahl oder heraus. */
export function toggleContactSelection(btn: HTMLButtonElement | null) {
  if (!btn || btn.disabled) return;
  const id = parseInt(btn.dataset.select!, 10);
  const on = !state.selected.has(id);
  if (on) state.selected.add(id); else state.selected.delete(id);
  btn.setAttribute('aria-pressed', String(on));
  btn.classList.toggle('select-circle--on', on);
  btn.closest('.contact-item')?.classList.toggle('contact-item--selected', on);
  updateSelectUI();
}

// Nur nicht-verknüpfte Kontakte sind wählbar (Familien-Kontakte lassen sich
// einzeln nicht löschen). „Alle" schaltet zwischen komplett aus/an um.
function toggleSelectAll() {
  const selectable = filterContacts().filter((c) => !c.family_user_id);
  const allOn = selectable.length > 0 && selectable.every((c) => state.selected.has(c.id));
  selectable.forEach((c) => allOn ? state.selected.delete(c.id) : state.selected.add(c.id));
  renderList();
  updateSelectUI();
}

export async function deleteSelected() {
  if (readOnly()) return;
  const ids = [...state.selected];
  if (!ids.length) return;
  const idSet   = new Set(ids);
  const removed = state.contacts.filter((c) => idSet.has(c.id));
  state.contacts = state.contacts.filter((c) => !idSet.has(c.id));
  exitSelectMode();
  vibrate([30, 50, 30]);

  scheduleUndoableDelete({
    message: t('contacts.bulkDeletedToast', { count: ids.length }),
    // Eine Anfrage je Happen statt je Kontakt (#2981): ~1100 Einzelanfragen
    // liefen in das Limit von 300 Anfragen pro Minute. Schon geloescht ist
    // ein Erfolg (#1909), ein Kontakt eines Haushaltsmitglieds bleibt.
    commit: async ({ keepalive }: { keepalive?: boolean }) => {
      const kept = await deleteManyOnServer(ids, { keepalive });
      if (!kept.length) return;
      const back = new Set(kept);
      state.contacts = [...state.contacts, ...removed.filter((c) => back.has(c.id))].sort(byName);
      renderList();
    },
    restore: (err: unknown) => {
      state.contacts = [...state.contacts, ...removed].sort(byName);
      renderList();
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}
