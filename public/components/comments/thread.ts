/**
 * Module: the comment thread of a record (#734, #3799; lit-html)
 * Purpose: list, one comment with its actions, changing it in place, and the field to write one.
 *
 * „Damit die Absprache dort steht, wo die Sache steht." Der Abschnitt lädt
 * selbst nach: die Detailansicht öffnet sofort, die Unterhaltung kommt in dem
 * Moment dazu, in dem sie da ist - das ist billiger als ein Ladebalken vor der
 * ganzen Ansicht.
 *
 * Dependencies: ./mentions.ts, ./types.ts, /utils/row-action.ts, /utils/popover-menu.ts, /utils/undo-delete.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { draw, elementsOf, foreign } from '/utils/lit-draw.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { isImeComposing } from '/utils/tactile.ts';
import { rowActionEl, rowMenuHtml } from '/utils/row-action.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { splitMentions } from '/shared/mentions.ts';
import { wireMentionSuggest } from './mentions.ts';
import type { CommentContext, CommentRowOptions, CommentThread, ThreadComment } from './types.ts';

/** Kommentartext, Erwähnungen hervorgehoben. */
function commentText(text: string, ctx: CommentContext) {
  return html`<div class="task-comment__text">${splitMentions(text, ctx.users).map((segment) => (segment.type !== 'mention'
    ? segment.text
    // Die eigene Erwähnung sticht heraus: „mich hat jemand gemeint" ist die
    // Information, wegen der man den Kommentar überhaupt liest.
    : html`<span class="${segment.user.id === ctx.currentUserId
      ? 'task-comment__mention task-comment__mention--me'
      : 'task-comment__mention'}">${segment.text}</span>`))}</div>`;
}

/**
 * Den Kommentar entfernen: die Zeile geht sofort, gelöscht wird nach der Frist.
 *
 * Kein Bestätigungsdialog, sondern der Rückgängig-Toast, den diese Seite
 * schon fürs Löschen einer Aufgabe benutzt. Zwei Gründe: Eine Rückfrage
 * wäre hier ein Modal über einem Modal - `confirmModal` verdrängt die
 * Detailansicht, `confirmOverModal` schließt sie beim Bestätigen (beides
 * gemessen, man stand danach wieder in der Liste). Und ein Kommentar ist
 * kein Datensatz mit Anhängseln: Zurücknehmen ist die ehrlichere Antwort
 * als Vorher-Fragen.
 */
function removeComment(row: HTMLElement, comment: ThreadComment, { onChanged, thread }: CommentRowOptions) {
  row.hidden = true;
  scheduleUndoableDelete({
    message: t('tasks.commentDeletedToast'),
    commit: async ({ keepalive }: { keepalive: boolean }) => {
      try {
        await api.delete(`${thread.path}/${comment.id}`, { keepalive });
      } catch (err) {
        // Schon geloescht ist, was gewollt war (#1909).
        if (!isAlreadyDeleted(err, thread.commentGone)) throw err;
      }
      if (keepalive) return; // Seite verschwindet - kein Nachladen mehr
      await onChanged();
    },
    restore: (err: unknown) => {
      row.hidden = false;
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}

/** Eine Zeile der Unterhaltung. */
export function commentRowNode(comment: ThreadComment, { onChanged, thread }: CommentRowOptions): HTMLElement {
  const { ctx } = thread;
  const author = comment.author_name || t('tasks.commentUnknownAuthor');
  const at = new Date(comment.updated_at || comment.created_at);
  const when = comment.updated_at
    ? t('tasks.commentEditedAt', { date: dateText(at), time: formatTime(at) })
    : `${dateText(at)} ${formatTime(at)}`;

  const mine = comment.user_id === ctx.currentUserId;
  const mayAct = (mine || ctx.isAdmin) && thread.mayWrite;
  // Delegiert am Traeger: der Eintrag entsteht aus dem Markup des Menues.
  const act = (event: Event) => {
    if ((event.target as Element).closest?.('[data-action="delete-comment"]')) removeComment(row, comment, { onChanged, thread });
  };
  // Ändern darf nur der Autor - ein Admin moderiert, er schreibt nicht um.
  // Die geteilte Zeilenaktion (utils/row-action.ts, DESIGN.md
  // "Komponenten-Kanon"): hier standen 28px-Eigenbauten, die kleinste
  // Handlung der ganzen Detailansicht.
  // Loeschen steht im Mehr-Knopf (DESIGN.md D10); der Name nennt Autor und
  // Zeit, sonst hiessen alle Knoepfe der Unterhaltung gleich.
  const actions = () => html`<div class="task-comment__actions" @click=${act}>${
    mine ? rowActionEl({ icon: 'pencil', label: t('tasks.commentEdit'), attrs: { title: t('tasks.commentEdit') }, onClick: () => startCommentEdit(row, comment, { onChanged, thread }) }) : nothing}${
    foreign(rowMenuHtml({
      id: `task-comment-menu-${comment.id}`,
      label: t('common.moreActionsNamed', { name: `${author}, ${when}` }),
      items: [{ action: 'delete-comment', icon: 'trash-2', label: t('common.delete'), danger: true }],
    }))}</div>`;

  const [row] = elementsOf(html`<article class="task-comment"><div class="task-comment__head"><span class="task-comment__author">${author}</span><span
    class="task-comment__when">${when}</span>${mayAct ? actions() : nothing}</div>${commentText(comment.comment, ctx)}</article>`);
  if (mayAct) installPopoverMenus(row.querySelector<HTMLElement>('.task-comment__actions'));
  return row;
}

/** Eine Zeile gegen ein Eingabefeld tauschen, ohne die Liste neu zu laden. */
export function startCommentEdit(row: HTMLElement, comment: ThreadComment, { onChanged, thread }: CommentRowOptions) {
  const cancel = () => row.replaceWith(commentRowNode(comment, { onChanged, thread }));
  const submit = async (e: Event) => {
    e.preventDefault();
    const value = field.value.trim();
    if (!value) return;
    save.disabled = true;
    try {
      await api.patch(`${thread.path}/${comment.id}`, { comment: value });
      await onChanged();
    } catch (err) {
      save.disabled = false;
      showToast(errorSentence(err), 'danger');
      // Kommentar oder Eintrag sind inzwischen weg: die Liste kommt frisch.
      if (isAlreadyDeleted(err, thread.commentGone) || isAlreadyDeleted(err, thread.recordGone)) {
        await Promise.resolve(onChanged()).catch(() => {});
      }
    }
  };
  draw(row, html`<form class="task-comment__edit" @submit=${submit}><textarea class="input task-comment__input" rows="3" maxlength="5000"
    .value=${comment.comment}></textarea><div class="task-comment__edit-actions"><button type="button" class="btn btn--secondary btn--sm" @click=${cancel}>${
    t('common.cancel')}</button><button type="submit" class="btn btn--primary btn--sm">${t('common.save')}</button></div></form>`);
  const field = row.querySelector('textarea') as HTMLTextAreaElement;
  const save = row.querySelector('[type="submit"]') as HTMLButtonElement;
  wireMentionSuggest(field, thread.ctx);
  field.focus();
}

/** Ein Satz statt der Liste: lädt, noch nichts, nicht zu bekommen. */
const status = (text: string) => html`<p class="task-comments__status">${text}</p>`;

/** The whole section: list, field, loading. `ready` is awaited before the first read. */
export function commentThreadNode(thread: CommentThread, ready: Promise<unknown> = Promise.resolve()) {
  // Wer nur LESEN darf, bekommt die Unterhaltung zu sehen und kein
  // Eingabefeld: die API weist seinen POST mit 403 ab, und ein Formular, das
  // zum Schreiben einlaedt und dann nicht abschickt, ist dieselbe leere Zusage
  // wie der fehlende Knopf, der #700 ausgeloest hat.
  const [wrap] = elementsOf(html`<div class="task-comments"><div class="task-comments__list">${status(t('common.loading'))}</div></div>`);
  const list = wrap.querySelector('.task-comments__list') as HTMLElement;

  // Two reads can be on the way (a post and a delete); only the newest one draws.
  let latest = 0;
  const load = async () => {
    const mine = ++latest;
    try {
      await ready;
      const res = await api.get(thread.path);
      if (mine !== latest) return;
      const comments: ThreadComment[] = res.data ?? [];
      draw(list, comments.length
        ? html`${comments.map((comment) => commentRowNode(comment, { onChanged: load, thread }))}`
        : status(t('tasks.commentsEmpty')));
    } catch {
      if (mine === latest) draw(list, status(t('tasks.commentsLoadError')));
    }
  };

  if (thread.mayWrite) draw(wrap, commentForm(thread, load), 'beforeend');
  const field = wrap.querySelector('textarea');
  if (field) wireMentionSuggest(field, thread.ctx);
  void load();
  return wrap;
}

/** Das Feld für einen neuen Kommentar; `load` holt die Liste frisch, sobald er steht. */
function commentForm(thread: CommentThread, load: () => Promise<void>) {
  // Mit Cmd/Strg+Enter abschicken, Enter allein bleibt der Zeilenumbruch
  // (ein Kommentar darf Absaetze haben).
  const sendKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) {
      e.preventDefault();
      (e.currentTarget as HTMLTextAreaElement).form!.requestSubmit();
    }
  };
  // Die Sperre steht im Handler, nicht nur am Pfeil: Cmd/Strg+Enter ruft
  // `requestSubmit()`, das ein gesperrter Knopf nicht aufhaelt - ein zweiter
  // Druck (oder die Tastenwiederholung) schickte denselben Kommentar samt
  // Erwaehnungen noch einmal (Codex an #2364).
  let saving = false;
  const send = async (e: Event) => {
    e.preventDefault();
    if (saving) return;
    const form = e.currentTarget as HTMLFormElement;
    const field = form.querySelector('textarea') as HTMLTextAreaElement;
    const submit = form.querySelector('.task-comments__send') as HTMLButtonElement;
    const value = field.value.trim();
    if (!value) return;
    saving = true;
    submit.disabled = true;
    try {
      await api.post(thread.path, { comment: value });
      field.value = '';
      await reloadAfterSave(() => load());
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    } finally {
      saving = false;
      submit.disabled = false;
    }
  };
  // EINE ZEILE MIT DEM SENDEN IM FELD (Critique R24, G2-Aufgaben-P2-2). Hier
  // stand eine zweizeilige Textarea mit nativem Ziehgriff und darunter ein
  // eigener Knopf "Kommentieren" in einer eigenen Zeile; mobil lag er halb
  // unter dem Blattfuss. Jetzt ist es das Muster von Nachrichten: einzeilig,
  // waechst beim Tippen (`field-sizing: content`, tasks.css), der Pfeil steht
  // im Feld - dieselbe Bauart wie das Auge im Passwortfeld.
  // `.task-comments__field` ist der Träger der Vorschlagsliste: sie hängt
  // relativ darin, nicht am Formular.
  // Der Pfeil ist bewusst nicht `--primary`: der auffälligste Knopf im Panel
  // gehört der Fußzeile („Erledigen"). Er traegt den Akzent erst, wenn im Feld
  // etwas steht (tasks.css, `:placeholder-shown`).
  return html`<form class="task-comments__form" @submit=${send}><div class="task-comments__field"><textarea class="input task-comment__input" rows="1" maxlength="5000"
    placeholder="${t('tasks.commentPlaceholder')}" aria-label="${t('tasks.commentsLabel')}" @keydown=${sendKey}></textarea><button type="submit"
    class="task-comments__send" aria-label="${t('tasks.commentSubmit')}" title="${t('tasks.commentSubmit')}"><i data-lucide="arrow-up" aria-hidden="true"></i></button></div></form>`;
}
