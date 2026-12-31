/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { api } from '/api.js';
import { btnLoading } from '/components/form-feedback.ts';
import { stagger } from '/utils/stagger.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { t, formatTime } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { emptyStateHTML, mountLoadError } from '/utils/empty-state.ts';
import { isSoloHousehold } from '/utils/household.ts';
import { personChipsHtml } from '/utils/filter-sheet.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { historyDayLabel } from '/utils/day-label.ts';
import { taskState, taskHooks, state } from '../state.ts';
import { mdRowIds, syncHistoryPane } from '../pane-sync.ts';
import { loadStats, redrawStats, renderStats, wireStats } from './stats.ts';

// --------------------------------------------------------
// Verlauf (#791)
//
// Die dritte Ansicht neben Liste und Board, und die einzige, die keine Aufgaben
// zeigt, sondern Vorgänge: wer wann was abgehakt hat. Sie hängt an demselben
// `#task-list` wie die beiden anderen - eine zweite Fläche daneben hieße, dass
// jede Änderung am Seitenlayout an zwei Stellen nachgezogen werden muss.
//
// SIE BEGINNT LEER. Aufgezeichnet wird seit der Migration, und was davor
// abgehakt wurde, hat niemand aufgeschrieben. Der Leerzustand sagt das, statt
// „nichts erledigt" zu behaupten - das wäre für einen Haushalt, der seit Monaten
// Aufgaben abhakt, schlicht gelogen.
// --------------------------------------------------------

/**
 * Einträge nach dem Kalendertag der Anzeigezone bündeln.
 *
 * Über `zonedDateKey` und nicht über `completed_at.slice(0, 10)`: der
 * gespeicherte Zeitpunkt ist UTC, und ein Haken um 23:30 Ortszeit landete damit
 * westlich von UTC unter dem Tag danach - dieselbe Falle, gegen die
 * `toLocalDateKey()` in der ganzen App steht.
 */
function groupHistoryByDay(entries: any[]) {
  const groups: Array<{ day: string; entries: any[] }> = [];
  const index = new Map<string, { day: string; entries: any[] }>();
  for (const entry of entries) {
    const day = zonedDateKey(entry.completed_at);
    if (!index.has(day)) {
      index.set(day, { day, entries: [] });
      groups.push(index.get(day)!);
    }
    index.get(day)!.entries.push(entry);
  }
  return groups;
}

/**
 * Wen eine Verlaufszeile nennt. Ein Eintrag ohne Person kommt aus zwei
 * Richtungen: die Person hat den Haushalt verlassen, oder der CalDAV-Sync hat
 * einen auf dem Telefon gesetzten Haken uebernommen und weiss nicht, von wem
 * (#1836) - "Nicht mehr im Haushalt" waere fuer den zweiten Fall falsch.
 */
function historyPersonLabel(entry: any): string {
  if (entry.person_name) return entry.person_name;
  return entry.source === 'caldav' ? t('tasks.historyViaSync') : t('tasks.historyUnknownMember');
}

/**
 * DER VERLAUF NENNT, WER ES GETAN HAT (#1205). `person_*` ist die benannte
 * erledigende Person und ohne Benennung die abhakende - der Server loest das in
 * EINEM Ausdruck auf, damit die Rueckfallregel nicht in jedem Renderer noch
 * einmal steht, und filtert nach demselben Ausdruck. Wer abgehakt hat, faellt
 * damit nicht unter den Tisch: unterscheiden sich die beiden, steht es in der
 * Metazeile daneben. Es wegzulassen waere die teurere Auskunft - „Lea hat
 * aufgeraeumt" liest sich sonst wie Leas eigener Eintrag, obwohl Mama ihn
 * gesetzt hat.
 */
export function renderHistoryEntry(entry: any): Markup {
  const name = historyPersonLabel(entry);
  const tickedBy = entry.done_by_user_id && entry.done_by_user_id !== entry.user_id
    ? (entry.user_name || t('tasks.historyUnknownMember'))
    : null;
  const avatar = renderAvatarStack(
    [{ display_name: name, color: entry.person_color, avatar_data: entry.person_avatar }],
    { size: 32, maxVisible: 1 },
  );
  // Der Avatar traegt hier NICHTS bei, was nicht daneben stuende: der Name
  // steht als Text in der Metazeile. Ohne aria-hidden liest die Sprachausgabe
  // „AJ ... Alex Johnson" - derselbe Mensch zweimal, einmal als Kuerzel.
  //
  // LISTE + DETAIL (#1550): die Zeile ist eine Zeile des Bausteins wie eine
  // Aufgabe in der Liste. `data-md-id` ist die AUFGABE, nicht der Vorgang -
  // `?open=` nennt in der ganzen App eine Aufgabe, und eine Aufgabe ist
  // hoechstens einmal erledigt (uniq_task_completion), also traegt keine
  // zweite Zeile dieselbe ID. `data-task-id` laesst das Loeschen aus der
  // Spalte die Zeile sofort ausblenden (taskRowsIn in task-detail/writes.ts), wie in
  // der Liste. Die Zeile ist selbst der Knopf, also braucht sie kein
  // `data-md-focus`: Pfeile, Enter und Esc landen auf ihr.
  return html`
    <button type="button" class="list-row history-row" data-history-task="${entry.task_id}" data-md-id="${entry.task_id}" data-task-id="${entry.task_id}">
      <span class="history-row__avatar" aria-hidden="true">${foreign(avatar)}</span>
      <span class="list-row__main history-row__main">
        <span class="list-row__name">${entry.title}</span>
        <span class="list-row__meta">
          ${name}${tickedBy ? html` <span class="history-row__by">${t('tasks.historyTickedBy', { name: tickedBy })}</span>` : nothing}${entry.is_recurring
            ? html` <i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i>` : nothing}
        </span>
      </span>
      <time class="history-row__time" datetime="${entry.completed_at}">${formatTime(entry.completed_at)}</time>
    </button>`;
}

/** Die Personenauswahl - „Alle" plus je ein Mitglied.
 *
 * EINE PERSONENZEILE (Critique R24 G2-Quer-P2-1): dieselbe Zeile wie im
 * Filterblatt und in den Belohnungen (`personChipsHtml`, utils/filter-sheet.ts) -
 * Chips mit Scheibe und Vorname, "Alle" als Text. Bis R24 stand hier der alte
 * Umschalter-Dialekt `.group-toggle` (den tasks.js fuer die Ansicht laengst
 * ersetzt hatte): am Desktop in eine halbe Breite gekappt, "Leo Joh..."
 * abgeschnitten, mobil nur Avatar-Kuerzel ohne Namen (#1068 musste den Namen
 * deshalb ins aria-label retten). Die Zeile scrollt erst, wenn sie nicht passt.
 *
 * ZWEI FELDNAMEN FUER DIESELBE FARBE: `state.users` kommt aus
 * `/tasks/meta/options` und heisst dort `avatar_color` - das liest der
 * Baustein selbst. Ein Haushalt aus einer Person braucht die Auswahl nicht. */
function renderHistoryPeople(): Markup {
  if (isSoloHousehold()) return nothing;
  return html`${foreign(personChipsHtml({
    filter: 'history-user',
    label: t('tasks.historyPersonFilter'),
    people: state.users,
    isActive: (u) => state.history.userId === u.id,
    all: { label: t('common.all'), active: state.history.userId === null },
    className: 'page-chip-row history-people',
  }))}`;
}

/** Die Personen-Chips verdrahten - beide Zweige von renderHistory zeigen sie. */
function wireHistoryPeople(root: HTMLElement, container: HTMLElement) {
  const people = root.querySelector<HTMLElement>('.history-people');
  // Die Reihe scrollt, sobald sie nicht passt - in der Listenbahn neben dem
  // Detail (#1550, 420-520px) schon mit vier Mitgliedern. Ohne Anriss saehe
  // sie dort vollstaendig aus (DESIGN.md, Scroll-Affordanz).
  wireScrollFade(people);
  root.querySelectorAll<HTMLElement>('[data-filter="history-user"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.value;
      state.history.userId = raw === '' ? null : Number(raw);
      loadHistory(container);
    });
  });
}

function renderHistory(container: HTMLElement, { afterWrite = false, quiet = false }: { afterWrite?: boolean; quiet?: boolean } = {}) {
  const listEl = container.querySelector<HTMLElement>('#task-list');
  if (!listEl) return;
  // Die Reihenfolge VOR dem Neuzeichnen - fuer das Weiterruecken der Spalte,
  // wie in der Liste (syncHistoryPane).
  const orderBefore = mdRowIds(listEl);

  if (state.history.error) {
    // Die Personenauswahl bleibt STEHEN. Ohne sie war ein Fehler unter einem
    // aktiven Personenfilter eine Sackgasse: „Erneut versuchen" schickte
    // dieselbe scheiternde Abfrage los, und es gab kein „Alle", auf das man
    // haette ausweichen koennen.
    draw(listEl, html`${renderStats()}${renderHistoryPeople()}`);
    const errorBox = document.createElement('div');
    listEl.appendChild(errorBox);
    mountLoadError(errorBox, {
      title: t('tasks.historyLoadError'),
      description: t('common.loadErrorDescription'),
      error: state.history.error,
      retryLabel: t('common.retry'),
      onRetry: () => loadHistory(container),
    });
    wireStats(listEl);
    wireHistoryPeople(listEl, container);
    if (window.lucide) window.lucide.createIcons({ el: listEl });
    syncHistoryPane(listEl, orderBefore, { afterWrite, quiet });
    return;
  }

  const { entries, hasMore } = state.history;
  const body = entries.length
    ? groupHistoryByDay(entries).map(({ day, entries: dayEntries }) => html`
        <div class="task-group list-group">
          <h2 class="list-group__title">
            <span>${historyDayLabel(day)}</span>
            <span class="list-group__count">${dayEntries.length}</span>
          </h2>
          <div class="row-carrier">${dayEntries.map(renderHistoryEntry)}</div>
        </div>`)
    // Ein Leerzustand ohne Anlegen-Knopf: „erledige etwas" ist keine Handlung,
    // die dieser Bildschirm anbieten kann, und der Hinweis erklärt stattdessen,
    // warum hier auch in einem gut geführten Haushalt nichts stehen kann.
    : foreign(emptyStateHTML({
      icon: 'history',
      title: state.history.userId === null ? t('tasks.historyEmptyTitle') : t('tasks.historyEmptyPersonTitle'),
      description: t('tasks.historyEmptyDescription'),
      // Der Hinweis erklaert, warum der Verlauf des HAUSHALTS leer sein kann,
      // obwohl seit Monaten abgehakt wird. Unter einem Personenfilter erklaert
      // er die falsche Sache: dort ist die Antwort schlicht, dass diese Person
      // nichts abgehakt hat.
      hint: state.history.userId === null ? t('tasks.historyEmptyHint') : undefined,
    }));

  draw(listEl, html`
    ${renderStats()}
    ${renderHistoryPeople()}
    ${body}
    ${hasMore ? html`<div class="history-more">
      <button type="button" class="btn btn--secondary" id="history-more">${t('tasks.historyLoadMore')}</button>
    </div>` : nothing}
  `);
  stagger(listEl.querySelectorAll('.history-row'), { host: listEl });

  wireStats(listEl);
  wireHistoryPeople(listEl, container);
  listEl.querySelector<HTMLElement>('#history-more')?.addEventListener('click', (e) => {
    // Kein Zuruecksetzen noetig und keins moeglich: `loadHistory` faengt seinen
    // Fehler selbst ab und wirft nie, und danach baut `renderHistory` die
    // Flaeche samt diesem Knopf neu auf - der Spinner geht mit ihm.
    btnLoading(e.currentTarget as HTMLButtonElement);
    loadHistory(container, { append: true });
  });
  listEl.querySelectorAll<HTMLElement>('[data-history-task]').forEach((row) => {
    row.addEventListener('click', () => openHistoryEntry(row.dataset.historyTask!, row, container));
  });
  syncHistoryPane(listEl, orderBefore, { afterWrite, quiet });
}

/**
 * Ein Verlaufseintrag fuehrt zu seiner Aufgabe - der einzige Weg von hier weg.
 *
 * DERSELBE WEG WIE DER TITEL EINER AUFGABE IN DER LISTE (#1550): ab der
 * Schwelle waehlt der Klick die Zeile aus und die Aufgabe steht rechts in der
 * Spalte, darunter geht ihr Blatt auf (openTaskSheet ueber `openNarrow`).
 * Bis dahin oeffnete der Verlauf das Blatt auf jeder Breite selbst, und neben
 * der 720px-Bahn blieb die rechte Haelfte leer.
 */
export function openHistoryEntry(id: number | string, trigger: HTMLElement | null, container: HTMLElement) {
  if (taskState.taskMd) taskState.taskMd.open(id, trigger);
  else taskHooks.openTaskSheet!(id, container);
}

/**
 * Verlauf laden. `append` hängt die nächste Seite an, alles andere fängt vorn
 * an - ein Personenwechsel darf keine Mischung aus zwei Abfragen stehen lassen.
 *
 * `afterWrite`: nachgeladen, weil etwas geschrieben wurde (renderTaskList) -
 * die Spalte zieht dann nach (syncHistoryPane); `quiet`: die Aenderung kam
 * aus der Spalte selbst, sie zeigt sie schon.
 *
 * `quietDraw`: nobody asked for this load (#2994). It gets the drawing as a function
 * and decides whether it happens; a failed load, or a copy out of the offline cache,
 * then changes nothing on screen, neither the rows nor the numbers above them.
 * @returns whether what stands there now came fresh from the server
 */
export async function loadHistory(container: HTMLElement, { append = false, afterWrite = false, quiet = false, beforeRender = null, quietDraw = null }: { append?: boolean; afterWrite?: boolean; quiet?: boolean; beforeRender?: (() => boolean) | null; quietDraw?: ((draw: () => void) => void) | null } = {}): Promise<boolean> {
  // Ein zweiter Aufruf, waehrend einer laeuft, WARTET auf den ersten und faehrt
  // dann selbst - er wird nicht verworfen. Ein blosses `return` hier hatte den
  // Klick auf ein Personen-Chip stillschweigend geschluckt: `userId` war schon
  // umgestellt, geladen wurde nichts, und ohne ein abschliessendes Zeichnen
  // blieb die alte Liste unter dem neu markierten Chip stehen.
  while (state.history.loading) {
    await state.history.loading;
  }
  let release!: (value?: unknown) => void;
  state.history.loading = new Promise((r) => { release = r; });
  const params = new URLSearchParams({ limit: '50' });
  if (state.history.userId !== null) params.set('user_id', String(state.history.userId));
  if (append && state.history.cursor) {
    params.set('before_at', state.history.cursor.before_at);
    params.set('before_id', String(state.history.cursor.before_id));
  }
  // The numbers above the feed (#1753). `append` only pages the feed.
  // The feed does not wait for them (#3841): what comes later is drawn in place.
  let drawn = false;
  let failed = false;
  let statsAsked: Promise<boolean> | null = null;
  if (!append) {
    statsAsked = loadStats({ keepOnFailure: !!quietDraw }).then(({ current, ok }) => {
      const listEl = container.querySelector<HTMLElement>('#task-list');
      if (current && drawn && listEl && state.viewMode === 'history') redrawStats(listEl);
      return ok;
    });
  }
  try {
    const { data: res, fromCache } = await api.getWithSource(`/tasks/completions?${params}`);
    if (quietDraw && fromCache) throw new Error('offline copy');
    state.history.entries = append ? [...state.history.entries, ...(res.data ?? [])] : (res.data ?? []);
    state.history.hasMore = !!res.has_more;
    state.history.cursor = res.next_cursor ?? null;
    state.history.error = null;
  } catch (err) {
    console.error('[Tasks] Verlauf-Ladefehler:', err);
    failed = true;
    if (!quietDraw) state.history.error = err;
    if (!append && !quietDraw) { state.history.entries = []; state.history.hasMore = false; state.history.cursor = null; }
  } finally {
    state.history.loading = null;
    release();
    // `beforeRender` (setViewMode): stellt den Kopf im selben Task um, in dem
    // der Verlauf zeichnet - oder sagt `false`, wenn inzwischen eine andere
    // Ansicht gewaehlt ist. Ohne ihn gilt dieselbe Frage: Liste und Brett
    // teilen sich `#task-list` mit dem Verlauf (#3936).
    const wanted = beforeRender ? beforeRender() !== false : state.viewMode === 'history';
    const draw = () => { renderHistory(container, { afterWrite, quiet }); drawn = true; };
    if (!quietDraw) { if (wanted) draw(); } else if (wanted && !failed) quietDraw(draw);
  }
  if (quietDraw && !await statsAsked) return false;
  return drawn && !failed;
}
