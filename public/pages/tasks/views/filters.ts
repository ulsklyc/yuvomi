/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { syncFilterButton, openFilterSheet, filterChipsHtml, personChipsHtml } from '/utils/filter-sheet.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { PRIORITIES, FILTER_STATUSES, PRIORITY_LABELS, STATUS_LABELS, syncedListLabel } from '/utils/task-fields.ts';
import { taskHooks, DEFAULT_STATUS_FILTER, defaultFilters, state, SHOW_FUTURE_KEY } from '../state.ts';
import { readOnly, actingAsDisplay } from '../access.ts';
import { catLabel, canReorderTasks } from '../common.ts';
import { setDueToday, writeDueTodayToUrl, activeCreatorFilter, setGroupMode, isAssignedToMe, hasTagFilter, toggleTagFilter, normalizeFilterSet, hasFilter, toggleValueFilter, getRecentFilters, saveRecentFilter } from '../filters-store.ts';
import { loadTasks } from '../data.ts';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import type { TaskFilters } from '../types.ts';

/**
 * A lit template as the markup string `openFilterSheet` takes for a group
 * (utils/filter-sheet.ts builds the whole sheet as one string and hands it to
 * the dialog or the popover). lit binds the values and the DOM serialises
 * them, so nothing is escaped by hand - the same bridge as `emptyStateHTML()`
 * (`emptyStateEl(...).outerHTML`). lit's part markers are comments; they are
 * taken out as nodes before the elements are serialised.
 */
function sheetMarkup(value: Markup): string {
  const dropComments = (node: Node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 8) child.remove();
      else if (child.nodeType === 1) dropComments(child);
    }
  };
  return elementsOf(value).map((el) => { dropComments(el); return el.outerHTML; }).join('');
}

/**
 * Wie viele Filter gerade wirken - die ZAHL am Knopf „Filter (n)".
 *
 * Sie ersetzt die Chipzeile, die bis zur Kopfregel mobil (2026-09-26) unter
 * dem Kopf stand und dort 54px kostete: der Zustand ist jetzt eine Zahl am
 * Knopf, die Filter selbst stehen beschriftet im Blatt (Kalender-Muster).
 *
 * Im Kanban zaehlt der Statusfilter nicht mit: die Spalten SIND der Status,
 * er wird dort weder gesendet noch angeboten, und eine Zahl, die ihn mitzaehlt,
 * behauptete einen unsichtbaren Filter (Audit P3). „Geplante anzeigen" zaehlt
 * dagegen mit, obwohl es die Liste erweitert statt sie einzuengen: auch das ist
 * ein gesetzter Zustand, den man von aussen sehen muss - vorher trug ihn ein
 * eigener Chip, jetzt nur noch diese Zahl.
 */
export function activeFilterCount() {
  return statusDeviationCount()
    + state.filters.priority.length
    + state.filters.assigned_to.length
    + state.filters.category.length
    + state.filters.tags.length
    + (state.filters.synced_list?.length ?? 0)
    + (state.showFuture ? 1 : 0)
    + (state.dueToday ? 1 : 0)
    + (activeCreatorFilter() ? 1 : 0);
}

/**
 * Wie viele Filter der Statusachse zaehlen: nur eine ABWEICHUNG vom Standard.
 *
 * - Der Standard „Offen" zaehlt nicht - er ist der Ruhezustand, und ein Knopf,
 *   der im Ruhezustand „Filter 1" in Aktiv-Farbe traegt, sagt nichts mehr.
 * - Im Brett wirkt die Achse nicht (die Spalten SIND der Status).
 * - Die Weitung, die „Bis heute faellig" selbst gesetzt hat, ist Teil DIESES
 *   Filters und zaehlt nicht doppelt.
 * - Sonst jeder gewaehlte Wert; der leere Status („alle") ist eine Abweichung
 *   und zaehlt als einer.
 */
function statusDeviationCount() {
  if (state.viewMode === 'kanban' || state.viewMode === 'routines') return 0;
  const status = state.filters.status;
  const isDefault = status.length === DEFAULT_STATUS_FILTER.length
    && DEFAULT_STATUS_FILTER.every((value) => status.includes(value));
  if (isDefault) return 0;
  const widenedByDueToday = state.dueToday && state.dueTodayWidened
    && status.length === 2 && status.includes('open') && status.includes('in_progress');
  if (widenedByDueToday) return 0;
  return Math.max(1, status.length);
}

/**
 * Die Eintraege des EINEN Werkzeugmenues im Kopf.
 *
 * Die Mehrfachauswahl gibt es nur in der Liste: im Brett ist ein Eintrag
 * `disabled` statt weg, damit das Menue beim Ansichtswechsel nicht umspringt.
 * Nur-lesen (#467) nimmt die schreibenden Eintraege ganz heraus - Auswahl
 * fuehrt nur zur Sammelaktionsleiste, und die schreibt in jeder Spalte.
 */
export function toolsMenuItems() {
  const isList = state.viewMode === 'list';
  // DIE ANSICHT IM MENUE, NUR UNTER 768px (D1; tasks.css blendet je Breite
  // EINEN der beiden Wege aus, wie in den Dokumenten). Darueber waehlt das
  // Segment im Kopf.
  const items: any[] = [{
    group: t('tasks.viewToggleLabel'),
    // DER VERLAUF IST DIE DRITTE ANSICHT (R19, Critique 2026-10-16): er
    // stand als Schalter mit Haken im Menue, und waehrend er offen war, zeigte
    // das Segment NICHTS als aktiv - eine Ansicht ohne Ort. Jetzt ist er die
    // dritte Wahl derselben Gruppe, im Segment wie hier.
    items: [
      { action: 'view-list', label: t('tasks.listView'), icon: 'list', checked: isList, attrs: { 'data-view-choice': 'list' } },
      { action: 'view-kanban', label: t('tasks.kanbanView'), icon: 'columns', checked: state.viewMode === 'kanban', attrs: { 'data-view-choice': 'kanban' } },
      { action: 'view-history', label: t('tasks.historyView'), icon: 'history', checked: state.viewMode === 'history', attrs: { 'data-view-choice': 'history' } },
      { action: 'view-routines', label: t('tasks.routinesView'), icon: 'rotate-cw', checked: state.viewMode === 'routines', attrs: { 'data-view-choice': 'routines' } },
    ],
  }, { separator: true }];
  // DER FILTER IM MENUE, NUR IN EINEM MODUL UNTER 390px (#2425; tasks.css blendet
  // je Breite EINEN der beiden Wege aus). Dort tragen Titel und drei Knoepfe die Zeile
  // nicht: bei 360px bleiben "Aufgaben" 136 von 144px. Er steht vor dem
  // Schreibenden, weil Nur-lesen (#467) ihn genauso braucht.
  items.push({ action: 'open-filters', label: t('common.filters'), icon: 'sliders-horizontal' });
  if (!readOnly()) {
    items.push({ action: 'bulk-select', label: t('tasks.bulkSelect'), icon: 'list-checks',
      checked: state.bulkSelectMode, disabled: !isList });
    // Nur am Finger (layout.css): holt die Griffe der Handordnung zurueck
    // (R23, D13, list-row.css). Abgeschaltet, wo es keine Handordnung gibt
    // (syncSortMode).
    items.push({ action: 'sort-mode', label: t('common.sortMode'), icon: 'arrow-up-down',
      checked: false, disabled: !canReorderTasks(state.groupMode) });
    // Nur waehrend der Auswahl sichtbar (syncBulkMenu): die drei Sammelaktionen,
    // die in der einzeiligen Pille keinen Platz haben.
    items.push(
      { action: 'bulk-archive', label: t('tasks.bulkArchive'), icon: 'archive', disabled: true },
      { action: 'bulk-tag-add', label: t('tasks.bulkTagAdd'), icon: 'tag', disabled: true },
      { action: 'bulk-tag-remove', label: t('tasks.bulkTagRemove'), icon: 'eraser', disabled: true },
    );
  }
  if (!readOnly()) {
    items.push(
      { separator: true },
      { action: 'manage-categories', label: t('tasks.manageCategories'), icon: 'folder-tree' },
      // Das Etiketten-Icon fuer die Tags, der Ordnerbaum fuer die Kategorien:
      // die beiden Achsen sind bewusst getrennt, dieselbe Bildsprache haette
      // sie wieder eingeebnet.
      { action: 'manage-tags', label: t('tasks.manageTags'), icon: 'tags' },
    );
  }
  return items;
}

/**
 * Die Gruppen des Filterblatts, als `{ heading, html }` fuer openFilterSheet.
 *
 * Eine reine Funktion des Zustands: gemessen wird, WAS das Blatt anbietet,
 * nicht wie es aufgeht (test:task-filters).
 *
 * - Zuletzt verwendet: die gemerkten Sets als Aktions-Chips (kein Ein/Aus,
 *   deshalb ohne aria-pressed), zuerst, weil sie die schnellste Wahl sind.
 * - Anzeigen: „Bis heute faellig" als Schalter.
 * - „Mir zugewiesen" ist der erste Schalter der Personengruppe, darunter die
 *   Personen-Chips - dieselbe Stelle wie im Kalender (utils/filter-sheet.ts,
 *   „Der eine Filterblatt-Baustein").
 * - Gruppieren nach: nur in der Liste; das Brett gruppiert nach Status.
 * - Status (nicht im Kanban, Audit A1-07), Prioritaet, Person, Kategorie
 *   (D#1017), Tag: je Wert ein Chip, Mehrfachauswahl je Achse (#671).
 */
export function filterSheetGroups() {
  const groups: any[] = [];
  const chipsHtml = (key: string, label: string, items: Array<{ value: string | number; label: string }>) => filterChipsHtml(key, label, items.map((item) => ({
    ...item,
    active: key === 'tag' ? hasTagFilter(item.value as string) : hasFilter(key, item.value),
  })));

  const statusLabels = STATUS_LABELS();
  const priorityLabels = PRIORITY_LABELS();
  const recent: Array<{ set: TaskFilters; label: string }> = getRecentFilters().map((f) => {
    const parts: string[] = [];
    // Jeder Wert jeder Achse wird benannt: seit #671 kann ein gemerktes Set
    // "Hoch" UND "Mittel" enthalten, und ein Chip, der nur den ersten nennt,
    // schaltete beim Klick mehr, als er behauptet. Die Tags gehoeren dazu,
    // weil der Chip sie mitsetzt (#586).
    f.status.forEach((v) => parts.push(statusLabels[v] ?? v));
    f.priority.forEach((v) => parts.push(priorityLabels[v] ?? v));
    f.assigned_to.forEach((v) => {
      const u = state.users.find((user) => user.id === Number(v));
      if (u) parts.push(u.display_name);
    });
    f.category.forEach((v) => parts.push(catLabel(v)));
    parts.push(...f.tags);
    for (const id of f.synced_list ?? []) {
      const list = state.syncedLists.find((entry) => String(entry.id) === id);
      // Not loaded: a chip that cannot name the list must not set it either.
      if (!list) return null;
      parts.push(syncedListLabel(list));
    }
    if (f.creator) {
      const u = /** @type {{id: number, display_name: string}|undefined} */ (
        state.users.find((/** @type {{id: number, display_name: string}} */ user) => user.id === f.creator)
      );
      // Ein deaktiviertes Mitglied steht nicht mehr in state.users (#2451-Folge:
      // Codex-Review zu #3223), bleibt aber Ersteller seiner Aufgaben - derselbe
      // Name, den creatorMap unten aus der geladenen Liste zieht.
      const fallbackTask = !u && (state.tasks as Array<{ created_by?: number, created_by_name?: string }>)
        .find((task) => task.created_by === f.creator && task.created_by_name);
      if (u) parts.push(u.display_name);
      else if (fallbackTask) parts.push(fallbackTask.created_by_name!);
    }
    return parts.length ? { set: f, label: parts.join(' · ') } : null;
  }).filter(Boolean) as Array<{ set: TaskFilters; label: string }>;
  if (recent.length) {
    groups.push({
      heading: t('tasks.filterGroupRecent'),
      html: sheetMarkup(html`<div class="filter-panel__chips">${recent.map((r) => html`
        <button type="button" class="filter-chip filter-chip--sm filter-chip--recent"
                data-recent-filter="${JSON.stringify(r.set)}">${r.label}</button>`)}</div>`),
    });
  }

  groups.push({ heading: t('tasks.filterGroupShow'),
    html: toggleRowHtml({ label: t('tasks.filterDueToday'), icon: 'calendar-check', checked: state.dueToday,
      control: 'switch', attrs: { 'data-filter-due-today': 'true' } }) });

  if (state.viewMode !== 'kanban' && state.viewMode !== 'routines') {
    groups.push({ heading: t('tasks.filterGroupStatus'),
      html: chipsHtml('status', t('tasks.filterGroupStatus'), FILTER_STATUSES().map((s) => ({ value: s.value, label: s.label }))) });
  }
  groups.push({ heading: t('tasks.filterGroupPriority'),
    html: chipsHtml('priority', t('tasks.filterGroupPriority'), PRIORITIES().map((p) => ({ value: p.value, label: p.label }))) });
  if (state.users.length > 1) {
    // Am Wandtablett nicht (#1808): „mir" waere das Display-Konto, dem nie eine
    // Aufgabe zugewiesen ist - der Schalter leerte die Liste.
    const mine = state.currentUserId != null && !actingAsDisplay()
      ? toggleRowHtml({ label: t('tasks.assignedToMe'), icon: 'user', checked: isAssignedToMe(),
        control: 'switch', attrs: { 'data-filter-mine': 'true' } })
      : '';
    // Die EINE Personenzeile (utils/filter-sheet.ts, Critique R24): Scheibe +
    // Vorname wie im Kalenderblatt und im Verlauf.
    groups.push({ heading: t('tasks.filterGroupPerson'),
      html: mine + personChipsHtml({
        filter: 'assigned_to', label: t('tasks.filterGroupPerson'), people: state.users,
        isActive: (u) => hasFilter('assigned_to', String(u.id)),
      }) });
    // Ersteller-Filter (#2451): gleicher Baustein wie bei den Notizen, aber
    // nur wenn die Einstellung an ist (Review: "mit der Einstellung aus
    // aendert sich nichts") und mehrere verschiedene Ersteller in der
    // geladenen Liste stehen.
    if (state.showCreator) {
      /** @typedef {{ id: number, display_name: string, avatar_color?: string }} CreatorChip */
      /** @type {Map<number, CreatorChip>} */
      const creatorMap = new Map();
      const loaded = /** @type {Array<{ created_by?: number, created_by_name?: string, created_by_color?: string }>} */ (state.tasks);
      for (const task of loaded) {
        if (task.created_by && task.created_by_name && !creatorMap.has(task.created_by)) {
          creatorMap.set(task.created_by, { id: task.created_by, display_name: task.created_by_name, avatar_color: task.created_by_color });
        }
      }
      // DER FILTER DARF SICH NICHT SELBST VERSTECKEN (Review zu #2451). Die
      // Gruppe stand nur bei >= 2 Erstellern in der GELADENEN Liste. Sobald der
      // Filter griff, blieb dort genau einer uebrig: die Gruppe verschwand, der
      // Filter aber nicht - und mit der Gruppe ging der "Alle"-Chip, also der
      // einzige Weg zurueck. Ist der Filter gesetzt, steht die Gruppe deshalb
      // immer.
      if (state.filters.creator && !creatorMap.has(state.filters.creator)) {
        // Der gefilterte Ersteller steht vielleicht in keiner geladenen Aufgabe
        // mehr (ein anderer Filter greift, oder die Seite endet vorher): dann
        // holt ihn die Mitgliederliste. Findet auch die ihn nicht (geloeschtes
        // Mitglied), bleibt die Gruppe trotzdem stehen - ihr "Alle"-Chip ist der
        // Weg zurueck, und dafuer braucht es keinen Namen.
        const members = /** @type {CreatorChip[]} */ (state.users ?? []);
        const u = members.find((x) => x.id === state.filters.creator);
        if (u) creatorMap.set(u.id, { id: u.id, display_name: u.display_name, avatar_color: u.avatar_color });
      }
      if (creatorMap.size >= 2 || state.filters.creator) {
        groups.push({ heading: t('tasks.filterCreatorLabel'),
          html: personChipsHtml({
            filter: 'creator', label: t('tasks.filterCreatorLabel'),
            people: [...creatorMap.values()],
            isActive: (u) => state.filters.creator === u.id,
            all: { label: t('common.all'), active: !state.filters.creator },
          }) });
      }
    }
  }
  // KATEGORIE UND TAG SIND EINGEKLAPPT, SOLANGE NICHTS GEWAEHLT IST (Critique
  // 2026-10-05, R16). Das Blatt mass 35 Bedienelemente und 1084px in 591px;
  // die beiden langen Achsen - je Haushalt ein Dutzend Chips und mehr - sind
  // die seltenen. Eine gesetzte Wahl steht offen: was wirkt, ist nie hinter
  // einem Aufklapper versteckt (dieselbe Regel wie im Aufgaben-Dialog).
  if (state.categories.length) {
    groups.push({ heading: t('tasks.categoryLabel'),
      fold: state.filters.category.length ? 'open' : 'closed',
      html: chipsHtml('category', t('tasks.categoryLabel'), state.categories.map((c) => ({ value: c.key, label: catLabel(c.key) }))) });
  }
  // Tags nur, wenn welche vergeben sind - sonst stuende eine leere Gruppe da (#586).
  if (state.allTags.length) {
    groups.push({ heading: t('tasks.filterGroupTag'),
      fold: state.filters.tags.length ? 'open' : 'closed',
      html: chipsHtml('tag', t('tasks.filterGroupTag'), state.allTags.map((entry) => ({ value: entry.tag, label: entry.tag }))) });
  }

  // The reminder list a task comes from (#3800): only where a task comes from one, so
  // a household without a sync sees nothing new. Folded like category and tag.
  if (state.syncedLists.length) {
    groups.push({ heading: t('tasks.syncTargetLabel'),
      fold: state.filters.synced_list?.length ? 'open' : 'closed',
      html: chipsHtml('synced_list', t('tasks.syncTargetLabel'), state.syncedLists.map((list) => ({ value: list.id, label: syncedListLabel(list) }))) });
  }

  // ANSICHT, ABGESETZT AM ENDE (R16). „Gruppieren nach" und „Geplante anzeigen"
  // standen zwischen den Filtern, engen aber nichts ein: das eine ordnet die
  // Liste, das andere weitet sie um das, was noch nicht dran ist. Sie stehen
  // jetzt als eigener Abschnitt hinter allen Achsen.
  const viewRows: string[] = [];
  if (state.viewMode === 'list') {
    const modes = [['category', 'tasks.categoryLabel', 'folder'], ['due', 'tasks.dueDateLabel', 'calendar-clock']];
    viewRows.push(sheetMarkup(html`
        <div class="segmented tasks-group-mode" id="group-mode-toggle" role="radiogroup" aria-label="${t('tasks.groupToggleLabel')}">
          ${modes.map(([mode, key, icon]) => {
            const on = state.groupMode === mode;
            return html`<button type="button" class="segmented__item${on ? ' is-active' : ''}" role="radio"
                    data-tab-id="${mode}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}">
              <i data-lucide="${icon}" aria-hidden="true"></i>${t(key)}</button>`;
          })}
        </div>`));
  }
  viewRows.push(toggleRowHtml({ label: t('tasks.showFuture'), icon: 'calendar-clock', checked: state.showFuture,
    control: 'switch', attrs: { 'data-filter-future': 'true' } }));
  groups.push({ heading: t('tasks.viewToggleLabel'), variant: 'view', html: viewRows.join('') });
  return groups;
}

/**
 * Zieht den Zustand eines OFFENEN Blatts nach, ohne es neu zu bauen.
 *
 * Neu bauen hiesse: der gerade getippte Chip ist danach ein anderer Knoten,
 * und der Fokus fiele aufs Dokument - genau der Fehler, den #1373 im alten
 * Inline-Panel zweimal hatte. Also nur Klassen, `aria-pressed` und Haken.
 */
export function syncFilterSheet(panel: HTMLElement | null) {
  if (!panel?.isConnected) return;
  panel.querySelectorAll<HTMLElement>('[data-filter]').forEach((chip) => {
    let on;
    if (chip.dataset.filter === 'tag') {
      on = hasTagFilter(chip.dataset.value!);
    } else if (chip.dataset.filter === 'creator') {
      const val = chip.dataset.value;
      on = val ? state.filters.creator === Number(val) : !state.filters.creator;
    } else {
      on = hasFilter(chip.dataset.filter!, chip.dataset.value);
    }
    chip.classList.toggle('filter-chip--active', on);
    chip.setAttribute('aria-pressed', String(on));
    // WAS WIRKT, STEHT OFFEN - auch wenn es NACH dem Oeffnen des Blatts gesetzt
    // wurde. Ein gemerktes Set ("Zuletzt benutzt") kann Kategorie oder Tag
    // setzen, waehrend deren Aufklapper zu ist: der Chip wurde aktiv, blieb
    // aber verborgen. Nur aufklappen, nie zuklappen und nichts neu bauen - der
    // Fokus steht vielleicht gerade in der Falte.
    if (on) {
      const fold = chip.closest<HTMLDetailsElement>('details.filter-sheet__fold');
      if (fold && !fold.open) fold.open = true;
    }
  });
  const mine = panel.querySelector<HTMLInputElement>('[data-filter-mine]');
  if (mine) mine.checked = isAssignedToMe();
  const future = panel.querySelector<HTMLInputElement>('[data-filter-future]');
  if (future) future.checked = state.showFuture;
  const dueToday = panel.querySelector<HTMLInputElement>('[data-filter-due-today]');
  if (dueToday) dueToday.checked = state.dueToday;
}

/**
 * Knopf und offenes Blatt auf den Filterzustand ziehen.
 *
 * Der Name bleibt aus der Zeit der Chipzeile: jeder Pfad, der einen Filter
 * aendert (Tag an der Karte, Kategorie geloescht, gemerktes Set), ruft ihn
 * schon. Er baut nichts mehr, er gleicht ab.
 */
export function renderFilters(container: HTMLElement, { chip = true }: { chip?: boolean } = {}) {
  syncFilterButton(container?.querySelector?.<HTMLElement>('#tasks-filter-btn') as HTMLElement | null, state.viewMode === 'history' ? 0 : activeFilterCount());
  syncFilterMenu(container);
  if (chip) syncDueTodayChip(container);
  if (state.filterSheet && !state.filterSheet.isConnected) state.filterSheet = null;
  syncFilterSheet(state.filterSheet);
}

/**
 * "Due by today" stands on the page itself (#1503): the overview links here with
 * the filter set, and the head only said "Filter 3". The history has no filter.
 */
export function syncDueTodayChip(container: HTMLElement) {
  const row = container?.querySelector?.<HTMLElement>('#tasks-due-row');
  if (!row) return;
  const shown = state.dueToday && state.viewMode !== 'history';
  row.hidden = !shown;
  const label = t('tasks.filterDueToday');
  draw(row, shown ? html`<button type="button" class="filter-chip filter-chip--sm filter-chip--active" data-clear-due-today
            aria-label="${t('subscriptions.removeFilter', { label })}" @click=${() => clearDueToday(container)}>
      <span>${label}</span><i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
    </button>` : html`${nothing}`);
}

/** The same way as the switch in the sheet; the focus goes to the button that holds the filters. */
async function clearDueToday(container: HTMLElement) {
  const filter = container.querySelector<HTMLElement>('#tasks-filter-btn');
  const home = filter?.getClientRects().length ? filter : container.querySelector<HTMLElement>('.tasks-toolbar .page-tools-btn');
  home?.focus();
  await applyDueToday(false, container);
}

async function applyDueToday(on: boolean, container: HTMLElement) {
  setDueToday(on);
  writeDueTodayToUrl(state.dueToday);
  renderFilters(container);
  await loadTasks(container);
}

/**
 * Der Filter im Werkzeugmenue (#2425): Eintrag und Zahl am "...".
 *
 * Aktive Filter bleiben sichtbar (Kopfregel mobil, Regel 3): unter 390px steht
 * die Zahl am Menueknopf statt am Filterknopf und im Namen beider. Welcher Weg
 * sichtbar ist, entscheidet allein die Abfrage in tasks.css; der zugaengliche
 * Name fragt deshalb, ob die Zahl steht, statt die Schwelle zu wiederholen -
 * sonst nennte das "..." ab 390px die Zahl des Knopfs daneben ein zweites Mal.
 * Im Verlauf gibt es keinen Filter (`syncViewChrome`), also auch keinen Eintrag
 * und keine Zahl.
 */
export function syncFilterMenu(container: HTMLElement) {
  const toolbar = container?.querySelector?.('.tasks-toolbar');
  const trigger = toolbar?.querySelector('.page-tools-btn');
  if (!trigger) return;
  const isHistory = state.viewMode === 'history';
  const count = isHistory ? 0 : activeFilterCount();
  const active = count ? t('common.filtersActive', { count }) : '';

  const entry = toolbar!.querySelector<HTMLElement>('.popover-menu__item[data-action="open-filters"]');
  if (entry) {
    entry.hidden = isHistory;
    entry.querySelector('span')!.textContent = active || t('common.filters');
  }

  if (!trigger.querySelector('.tasks-tools-btn__count')) {
    draw(trigger, html`<span class="page-filter-btn__count tasks-tools-btn__count" aria-hidden="true" hidden></span>`, 'beforeend');
  }
  const badge = trigger.querySelector<HTMLElement>('.tasks-tools-btn__count')!;
  badge.hidden = count === 0;
  badge.textContent = count ? String(count) : '';

  const shown = count > 0 && getComputedStyle(badge).display !== 'none';
  trigger.classList.toggle('tasks-tools-btn--active', count > 0);
  const label = t('common.moreActions');
  const name = shown ? `${label}, ${active}` : label;
  if (trigger.getAttribute('aria-label') !== name) trigger.setAttribute('aria-label', name);
}

/**
 * Das Filterblatt oeffnen - EIN Knopf im Kopf statt einer Chipzeile darunter.
 *
 * Ein Ansichtsblatt, kein Formular: jeder Chip und jeder Schalter wirkt sofort
 * (utils/filter-sheet.ts). Das alte Inline-Panel stand im Fluss, schob die
 * Liste um seine Hoehe nach unten und lief am Desktop 1156px ueber einer
 * 720px-Liste (A3 P2-8); Schliessen per Esc, Tipp daneben und Zurueck-Geste
 * bringt das Blatt jetzt von der Modal-Schicht mit, den Fokus gibt sie an den
 * Knopf zurueck. Ab 1024px ist es ein Popover am Knopf ohne Overlay
 * (utils/filter-sheet.ts, `anchor`).
 */
export function openTaskFilters(container: HTMLElement) {
  const panel = openFilterSheet({
    // Am Desktop haengen die Filter als Popover am Knopf (E13): die Liste
    // dahinter bleibt sichtbar und filtert live.
    anchor: () => container?.querySelector?.<HTMLElement>('#tasks-filter-btn') ?? null,
    groups: filterSheetGroups(),
    // Der Reset-Text ist der des Bausteins („Filter zuruecksetzen"): der Knopf
    // stellt den Standard her (Status „Offen"), wie der des Kalenders seinen.
    onChange: (input) => onFilterSheetChange(input, container),
    onReset: () => { resetTaskFilters(container); },
  });
  if (!panel) return null;
  state.filterSheet = panel;
  panel.addEventListener('click', (e) => onFilterSheetClick(e, container));
  wireGroupMode(panel, container);
  return panel;
}

/** Der Umschalter „Gruppieren nach" im Blatt. */
export function wireGroupMode(panel: HTMLElement, container: HTMLElement) {
  const groupMode = panel.querySelector<HTMLElement>('#group-mode-toggle');
  if (!groupMode) return;
  wireTablist(groupMode, {
    activeId: state.groupMode,
    activeClass: 'is-active',
    mode: 'select',
    onChange: (mode) => setGroupMode(container, mode),
  });
  attachSegmentIndicator(groupMode);
}

/** Schalter im Blatt (Checkboxen der toggle-rows). */
export async function onFilterSheetChange(input: HTMLElement, container: HTMLElement) {
  if (input.matches('[data-filter-mine]')) {
    // „Mir zugewiesen" nimmt die eigene ID in den Personenfilter auf bzw.
    // wieder heraus. Seit #671 eine Achse mit mehreren Werten: eine bereits
    // gewaehlte zweite Person bleibt dabei stehen.
    await toggleValueFilter('assigned_to', state.currentUserId, container);
    return;
  }
  if (input.matches('[data-filter-future]')) {
    state.showFuture = (input as HTMLInputElement).checked;
    try { localStorage.setItem(SHOW_FUTURE_KEY, state.showFuture ? '1' : '0'); } catch {}
    renderFilters(container);
    await loadTasks(container);
    return;
  }
  if (input.matches('[data-filter-due-today]')) {
    // Derselbe Weg wie die Adresse (setDueToday): die Statusweitung laeuft mit,
    // also muss der Bestand nachgeladen werden - wie bei „Geplante anzeigen".
    // Die Adresse zieht mit, damit ein Neuladen dasselbe zeigt.
    await applyDueToday((input as HTMLInputElement).checked, container);
  }
}

/** Chips im Blatt: ein Wert je Achse an/aus, oder ein gemerktes Set. */
export async function onFilterSheetClick(e: Event, container: HTMLElement) {
  const recent = (e.target as HTMLElement).closest<HTMLElement>('[data-recent-filter]');
  if (recent) {
    try {
      state.filters = normalizeFilterSet(JSON.parse(recent.dataset.recentFilter!));
    } catch { return; }
    // Einstellung aus: kein Ersteller-Filter, den das Blatt nicht zeigt (#2451).
    if (!state.showCreator) state.filters.creator = null;
    renderFilters(container);
    await loadTasks(container);
    return;
  }
  const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-filter]');
  if (!chip) return;
  if (chip.dataset.filter === 'tag') {
    await toggleTagFilter(chip.dataset.value!, container);
    return;
  }
  if (chip.dataset.filter === 'creator') {
    const val = chip.dataset.value;
    state.filters.creator = val ? Number(val) : null;
    if (state.filters.creator) saveRecentFilter(state.filters);
    renderFilters(container);
    taskHooks.renderTaskList!(container);
    return;
  }
  await toggleValueFilter(chip.dataset.filter!, chip.dataset.value, container);
}

/**
 * „Filter zuruecksetzen": zurueck auf den STANDARD (Status „Offen", sonst
 * nichts), und auch „Geplante anzeigen" aus - sonst bliebe nach dem
 * Zuruecksetzen eine Zahl am Knopf stehen, die das Blatt gerade weggenommen
 * haben will. Bis R16 leerte der Knopf auch den Status: ein dritter Zustand,
 * der Erledigtes mitzeigt und weder Ruhezustand noch gewaehlt war.
 */
export async function resetTaskFilters(container: HTMLElement) {
  state.filters = defaultFilters();
  state.showFuture = false;
  state.dueToday = false;
  state.dueTodayWidened = false;
  writeDueTodayToUrl(false);
  try { localStorage.setItem(SHOW_FUTURE_KEY, '0'); } catch {}
  renderFilters(container);
  await loadTasks(container);
}

/**
 * Ablegen und die Tag-Eintraege des Werkzeugmenues gibt es nur waehrend der
 * Auswahl, und erst mit einer Aufgabe darin sind sie bedienbar.
 */
export function syncBulkMenu(container: HTMLElement) {
  const menu = container?.querySelector?.('#tasks-tools-menu');
  if (!menu) return;
  const on = state.bulkSelectMode && !readOnly();
  menu.querySelectorAll<HTMLButtonElement>('.popover-menu__item[data-action="bulk-archive"], .popover-menu__item[data-action^="bulk-tag-"]').forEach((item) => {
    item.hidden = !on;
    item.disabled = !on || state.selectedTaskIds.size === 0;
  });
}
