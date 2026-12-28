/**
 * Module: the note of a task and its ticks (phase 4, R3, lit-html)
 * Purpose: the description as light markdown; a box in it can be ticked where the viewer may write.
 * Dependencies: /utils/html.ts (renderMarkdownLight), /shared/markdown-checklist.ts, /utils/tactile.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { renderMarkdownLight } from '/utils/html.ts';
import { elementsOf, foreign } from '/utils/lit-draw.ts';
import { splitKeepingLineEndings } from '/shared/markdown-checklist.ts';
import { acknowledgeCheck } from '/utils/tactile.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import type { DetailTask } from './types.ts';

/**
 * Die Notiz als gerendertes Markdown (#731).
 *
 * `renderMarkdownLight` liegt seit Langem in utils/html.ts und wird von den
 * Notizen und vom Dashboard benutzt - die Aufgaben waren die einzige Stelle, die
 * denselben Freitext als rohen String ausgab. Es ist also kein neuer Baustein,
 * sondern ein nicht angeschlossener; entsprechend teilen sich beide auch die
 * `note-md-*`-Klassen, damit eine Liste hier nicht anders aussieht als dort.
 *
 * Der Renderer maskiert selbst, deshalb darf sein String ueber `foreign()` in
 * das Template - dieselbe Zusicherung, auf der Notizen und Uebersicht stehen.
 */
export function descriptionNode(task: DetailTask) {
  // The text as it is stored, not trimmed: a blank first line counts for the
  // line number on the box, and the first indent for the level of its item.
  const text = task.description ?? '';
  if (!text.trim()) return null;
  // Interaktiv, weil diese Ansicht beides kann, was der Renderer dafür
  // verlangt: sie zeigt den VOLLSTÄNDIGEN Text (die Zeilennummern am Kästchen
  // sind also die der Aufgabe) und sie kennt die Aufgaben-Id. Das Dashboard und
  // die Kalender-Chips bekommen diese Optionen deshalb ausdrücklich nicht.
  //
  // BEI `tasks: read` IST DAS KÄSTCHEN EIN ZEICHEN (#467). `PATCH
  // /tasks/:id/check` verlangt Schreibrecht, und der Server kennt dafür keine
  // Ausnahme - auch keine für ein Wandtablett, dessen zwei erlaubten Routen
  // diese nicht enthalten. Interaktiv gelassen wäre es genau das Symptom, das
  // dieser Vorgang beseitigt: der Haken springt optimistisch um, der Aufruf
  // endet im 403, der Haken springt zurück und ein roter Toast erklärt es auf
  // Englisch. Die Dekorationsform des Renderers wäre zu wenig - sie ist
  // `aria-hidden`, und dann verlöre ein Nur-lesen-Nutzer die Auskunft selbst.
  const nurLesen = isNavModuleReadOnly('tasks');
  const lines = renderMarkdownLight(text, {
    checklist: nurLesen
      ? { stateLabels: { checked: t('tasks.statusDone'), unchecked: t('tasks.statusOpen') } }
      : { interactive: true, toggleLabel: t('tasks.checklistToggle') },
  });
  const tick = (e: Event) => {
    const hit = (e.target as Element).closest<HTMLElement>('.note-md-box[data-md-line]');
    if (hit) toggleDescriptionCheck(task, hit);
  };
  return elementsOf(html`<div class="task-detail__note" @click=${nurLesen ? nothing : tick}>${foreign(lines)}</div>`)[0];
}

/**
 * Einen Haken in der Beschreibung setzen oder lösen (#917).
 *
 * Optimistisch wie bei den Notizen und bei den Teilaufgaben: ein Abhaken, das
 * erst nach der Antwort reagiert, fühlt sich wie ein verschluckter Tap an - und
 * genau auf dem Wandtablett ist das die ganze Interaktion.
 *
 * `expect` ist die Gegenprobe zum Zeilenindex: hat jemand den Text inzwischen
 * bearbeitet, zeigt der Index woanders hin, und ein Haken in der falschen Zeile
 * wäre schlimmer als eine Fehlermeldung. Der Server antwortet dann mit 409.
 *
 * Der lokale Stand wird aus der ANTWORT nachgezogen, nicht selbst gerechnet:
 * sonst liefe `expect` beim zweiten Tap gegen einen Text, den nur der Client
 * kennt.
 */
export async function toggleDescriptionCheck(task: Pick<DetailTask, 'id' | 'description'>, box: Pick<HTMLElement, 'dataset' | 'setAttribute' | 'closest'>) {
  // Der Riegel neben dem weggelassenen Listener - dieselbe Paarung wie an der
  // Teilaufgabenzeile: ausgeblendet ist nicht dasselbe wie unerreichbar.
  if (isNavModuleReadOnly('tasks')) return;
  const line    = parseInt(box.dataset.mdLine!, 10);
  const checked = box.dataset.mdChecked !== '1';
  const expect  = splitKeepingLineEndings(task.description!)[line * 2];

  // Der eigene Stand kennt die angetippte Zeile gar nicht mehr - dasselbe
  // Ergebnis wie ein 409, nur ohne den Umweg über den Server. Ausdrücklich
  // nicht stilles Nichtstun, sonst täte ein Tap einfach nichts.
  if (expect === undefined) {
    showToast(t('tasks.checkConflict'), 'danger');
    return;
  }

  const paint = (on: boolean) => {
    box.setAttribute('aria-checked', String(on));
    box.dataset.mdChecked = on ? '1' : '0';
    box.closest('.note-md-check')?.classList.toggle('is-checked', on);
  };

  paint(checked);
  acknowledgeCheck(box as HTMLElement, { checked });
  try {
    const res = await api.patch(`/tasks/${task.id}/check`, { line, checked, expect });
    task.description = res.data.description;
  } catch (err) {
    paint(!checked);
    showToast(
      (err as { status?: number }).status === 409 ? t('tasks.checkConflict') : errorSentence(err, 'common.unknownError'),
      'danger',
    );
  }
}
