/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { html } from 'lit-html';
import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t, getLocale } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { taskHooks, state } from '../state.ts';
import { readOnly } from '../access.ts';
import { loadTasks } from '../data.ts';
import { renderFilters } from '../views/filters.ts';

// --------------------------------------------------------
// Tag-Verwaltung und Bulk-Vergabe (#586)
// --------------------------------------------------------

/**
 * Tags haushaltsweit umbenennen, zusammenführen und entfernen.
 * Nach jeder Änderung wandert die frische Liste direkt in den State - der
 * Server liefert sie in derselben Antwort mit, ein Nachladen entfällt.
 */
export function openTagManager(container: HTMLElement) {
  if (readOnly()) return;
  let manager: HTMLElement | null = null;
  const onChanged = async (e: Event) => {
    state.allTags = (e as CustomEvent).detail?.tags ?? state.allTags;
    // Ein Tag, der gerade umbenannt oder gelöscht wurde, kann noch im Filter
    // stehen. Bliebe er dort, filterte die Liste auf einen Namen, den es nicht
    // mehr gibt, und zeigte dauerhaft nichts an.
    const known = new Set(state.allTags.map((entry) => entry.tag.toLowerCase()));
    state.filters.tags = state.filters.tags.filter((tag) => known.has(tag.toLowerCase()));
    renderFilters(container);
    await loadTasks(container);
  };
  openSharedModal({
    title: t('tasks.manageTags'),
    content: '<yuvomi-tag-manager></yuvomi-tag-manager>',
    size: 'lg',
    onSave: (panel) => {
      manager = panel.querySelector('yuvomi-tag-manager');
      manager!.addEventListener('tag-manager-changed', onChanged);
    },
    onClose: () => manager?.removeEventListener('tag-manager-changed', onChanged),
  });
}

/**
 * Tag an die ausgewählten Aufgaben hängen oder von ihnen nehmen.
 *
 * Beim Entfernen kommen die Vorschläge aus den ausgewählten Aufgaben selbst,
 * nicht aus dem Gesamtbestand: einen Tag anzubieten, den keine der markierten
 * Aufgaben trägt, wäre eine Aktion, die garantiert nichts tut.
 */
export function openBulkTagDialog(taskIds: number[], mode: string, container: HTMLElement) {
  if (readOnly()) return;
  const selected = state.tasks.filter((task) => taskIds.includes(task.id));
  const pool = mode === 'remove'
    ? [...new Map(selected.flatMap((task) => task.tags ?? [])
        .map((tag) => [tag.toLowerCase(), tag])).values()].sort((a, b) =>
          a.localeCompare(b, getLocale(), { sensitivity: 'base' }))
    : state.allTags.map((entry) => entry.tag);

  const view = html`
      <form id="bulk-tag-form">
        <div class="form-group">
          <label class="label" for="bulk-tag-input">${t('tasks.tagsLabel')}</label>
          <input class="input" type="text" id="bulk-tag-input" name="tag" autocomplete="off"
                 list="bulk-tag-suggestions" maxlength="64"
                 placeholder="${t('tasks.tagsPlaceholder')}">
          <datalist id="bulk-tag-suggestions">
            ${pool.map((tag) => html`<option value="${tag}"></option>`)}
          </datalist>
          <p class="task-field-hint">${t('tasks.bulkTagHint', { count: taskIds.length })}</p>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.apply')}</button>
        </div>
      </form>`;

  openSharedModal({
    title: mode === 'add' ? t('tasks.bulkTagAdd') : t('tasks.bulkTagRemove'),
    size: 'sm',
    // Built before the dialog opens: `mount` runs later, when it draws.
    mount(body: HTMLElement) { draw(body, view); },
    onSave: (panel) => {
      const form = panel.querySelector('#bulk-tag-form') as any;
      panel.querySelector('#bulk-tag-input')?.focus();
      form?.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        const tag = form.elements.tag.value.trim();
        if (!tag) return;
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const dialog = captureModalContext();
        try {
          const body = mode === 'add' ? { ids: taskIds, add: [tag] } : { ids: taskIds, remove: [tag] };
          const res = await api.post('/tasks/tags/apply', body);
          state.allTags = res.data?.tags ?? state.allTags;
          // Der Server ueberspringt gesperrte Aufgaben, statt den ganzen Aufruf
          // abzuweisen (#830). Eine stille Teilausfuehrung waere schlimmer als
          // ein Fehler, also sagt der Toast, was liegen blieb.
          const skipped = res.data?.skipped ?? 0;
          showToast(
            skipped
              ? `${t('tasks.tagsUpdated', { count: res.data?.updated ?? 0 })} ${t('tasks.tagsSkippedLocked', { count: skipped })}`
              : t('tasks.tagsUpdated', { count: res.data?.updated ?? 0 }),
            'success');
          closeModal({ force: true, context: dialog });
          state.selectedTaskIds.clear();
          taskHooks.updateBulkActionsBar!(container);
          renderFilters(container);
          await reloadAfterSave(() => loadTasks(container));
          refocusAfterRender();
        } catch (err) {
          showToast(errorSentence(err), 'danger');
        }
      });
    },
  });
}

// --------------------------------------------------------
// Kategorie-Verwaltung (#494)
// --------------------------------------------------------

export function openTaskCategoryManager(container: HTMLElement) {
  if (readOnly()) return;
  // Die Auffrischung haengt am Ereignis, nicht am Schliessen: beim Loeschen
  // raeumt `confirmOverModal` das Modal darunter ab, bevor `api.delete` laeuft
  // (siehe `_notifyChanged` in components/category-manager/index.ts).
  const onChanged = async () => {
    try {
      const { data, fromCache } = await api.getWithSource('/tasks/categories');
      state.categories = data.data ?? [];
      state.metaStale.categories = fromCache === true;
      // Loeschbar ist die UNBENUTZTE Kategorie, also gerade die, nach der jemand
      // gefiltert haben kann. Bliebe ihr Key in `state.filters.category`, fragte
      // die Seite den Server weiter nach einer Kategorie, die es nicht mehr
      // gibt: dauerhaft leere Liste, dazu ein Chip, der sie weiter benennt.
      const bekannt = new Set(state.categories.map((c) => c.key));
      const behalten = state.filters.category.filter((key) => bekannt.has(key));
      const filterBereinigt = behalten.length !== state.filters.category.length;
      state.filters.category = behalten;
      // Die Leiste IMMER neu bauen, nicht nur beim Bereinigen: das Filter-Panel
      // kann hinter dem Manager offen stehen. Es boete sonst weiter die eben
      // geloeschte Kategorie zur Auswahl an - ein Klick darauf installierte den
      // toten Key erneut -, und nach Umbenennen oder Anlegen stuenden dort die
      // alten Namen.
      renderFilters(container);
      if (filterBereinigt) {
        await loadTasks(container); // die Abfrage hat sich geaendert; laedt und rendert
        return;
      }
      taskHooks.renderTaskList!(container);
    } catch (err) {
      // NICHT „meldet der Manager selbst": der quittiert nur seine eigene
      // Mutation, und `_notifyChanged()` kommt erst nach deren Erfolg. Was hier
      // ankommt, ist immer ein Fehler DIESER Auffrischung - und der erklaert als
      // einziger, warum die Seite den alten Stand behaelt.
      console.error('[Tasks] Auffrischen nach Kategorie-Aenderung fehlgeschlagen:', err);
      // Ein Ladefehler: sein Satz, nie der Text des Servers (#1909).
      showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    }
  };
  openSharedModal({
    title: t('tasks.manageCategories'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    size: 'lg',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/tasks/categories',
        groups: [{ key: '', addLabelKey: 'tasks.addCategory' }],
        labelResolver: (item: any) => (item.label_key ? t(item.label_key) : (item.name || item.key)),
        titleKey: 'tasks.manageCategories',
        hintKey: 'category.manageHint',
        deleteDetailKey: 'category.deleteConfirmDetail',
        // Schon geloescht ist ein Erfolg (#1909).
        alreadyDeletedReason: 'tasks_category_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}

// --------------------------------------------------------
// Routine areas manager (#2400)
// --------------------------------------------------------

export function openRoutineAreaManager(container: HTMLElement) {
  if (readOnly()) return;
  const onChanged = async () => {
    try {
      const { data } = await api.getWithSource('/tasks/routine-areas');
      state.routineAreas = data.data ?? [];
      await loadTasks(container);
    } catch (err) {
      console.error('[Tasks] Refresh after routine area change failed:', err);
      showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    }
  };
  openSharedModal({
    title: t('tasks.manageRoutineAreas'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    size: 'lg',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/tasks/routine-areas',
        groups: [{ key: '', addLabelKey: 'tasks.addRoutineArea' }],
        labelResolver: (item: any) => item.name,
        titleKey: 'tasks.manageRoutineAreas',
        hintKey: 'tasks.manageRoutineAreasHint',
        addPlaceholderKey: 'tasks.addRoutineArea',
        deleteConfirmKey: 'tasks.routineAreaDeleteConfirm',
        deleteDetailKey: 'tasks.routineAreaDeleteDetail',
        addedKey: 'tasks.routineAreaAdded',
        renamedKey: 'tasks.routineAreaRenamed',
        deletedKey: 'tasks.routineAreaDeleted',
        deleteNamedKey: 'tasks.routineAreaDeleteNamed',
        alreadyDeletedReason: 'routine_area_not_found',
        numericKeys: true,
      });
    },
  });
}
