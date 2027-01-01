import { t, getNumberFormat } from '/i18n.js';
import { html, nothing } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { openModal, closeModal } from '/components/modal/index.ts';
import { normalizeShoppingListSelection, normalizeCalendarSelection } from '/utils/dashboard-widgets.ts';
import { EVENT_LIMIT_STEPS, clampEventLimit, EVENT_LIMIT_DEFAULT } from '/shared/dashboard-event-limit.ts';
import { getExtensionWidgetMeta } from '/utils/extension-widgets.ts';
import { optionFieldLabel } from '/utils/extension-i18n.ts';
import { showToast } from '/utils/toast-show.ts';
import { loadCalendarSources, loadNoteCategories, loadShoppingLists, loadTaskCategories, loadWasteTypes, taskCategoryLabel } from '../customize/options-data.ts';
import type { CategoryChoice, WasteTypeChoice } from '../customize/options-data.ts';
import { noteCategoryName, noteCategoryScope } from '../tiles/notes.ts';
import { widgetLabel } from '../widgets.ts';
import { draw, fieldDefault } from '../markup.ts';
import type { WidgetOptions } from '../widgets.ts';

/** Ein Feld aus dem `optionsSchema` eines Erweiterungs-Widgets (module.json). */
interface OptionField {
  type?: string;
  default?: unknown;
  enum?: string[];
  titleKey?: string;
}

/** Die Teile der Erweiterungs-Metadaten, die der Optionen-Dialog liest. */
interface ExtensionWidgetOptionsMeta {
  moduleId?: string;
  optionsSchema?: Record<string, OptionField>;
}

/** Das Formular des Optionen-Dialogs: die Felder, darunter Abbrechen und Speichern. */
function optionsForm(fields: TemplateResult | TemplateResult[]) {
  return html`
        <form id="widget-options-form" class="widget-options">
          ${fields}
          <div class="modal-panel__footer modal-panel__footer--plain">
            <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary">${t('common.save')}</button>
          </div>
        </form>`;
}

/** Generic options dialog for extension widgets (optionsSchema from module.json). */
async function openExtensionWidgetOptions(id: string, meta: ExtensionWidgetOptionsMeta, current: Record<string, unknown> = {}) {
  const schema: Record<string, OptionField> = meta.optionsSchema || {};
  const moduleId = meta.moduleId || String(id).split(':')[0];
  const fields = Object.entries(schema).map(([key, field]) => {
    const val = current[key] ?? field.default ?? '';
    const title = optionFieldLabel(moduleId, field, key);
    if (field.type === 'boolean') {
      return html`<label class="widget-options__choice">
        <input type="checkbox" name="opt-${key}" ?checked=${Boolean(val)}>
        <span>${title}</span>
      </label>`;
    }
    if (field.type === 'number') {
      return html`<label class="form-group"><span class="form-label">${title}</span>
        <input class="form-input" type="number" name="opt-${key}" ${fieldDefault(String(val))}></label>`;
    }
    if (Array.isArray(field.enum) && field.enum.length) {
      return html`<label class="form-group"><span class="form-label">${title}</span>
        <select class="form-input" name="opt-${key}">
          ${field.enum.map((opt) => html`<option value=${opt} ?selected=${String(val) === opt}>${opt}</option>`)}
        </select></label>`;
    }
    return html`<label class="form-group"><span class="form-label">${title}</span>
      <input class="form-input" type="text" name="opt-${key}" ${fieldDefault(String(val ?? ''))}></label>`;
  });

  return new Promise<Record<string, unknown> | null>((resolve) => {
    let settled = false;
    const finish = (value: Record<string, unknown> | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title: t('dashboard.optionsFor', { widget: widgetLabel(id) }),
      size: 'sm',
      // Der Rumpf ist eine Vorlage: `mount` zeichnet ihn vor Fusszeile, Zeichen und Fokus (wie `content`).
      mount: (body: HTMLElement) => draw(body, optionsForm(fields.length ? fields : html`<p class="widget-options__hint">${t('dashboard.optionExtensionEmpty')}</p>`)),
      onClose: () => finish(null),
      onSave(panel) {
        panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => closeModal({ force: true }));
        panel.querySelector('#widget-options-form')?.addEventListener('submit', (event: Event) => {
          event.preventDefault();
          const next: Record<string, unknown> = {};
          for (const [key, field] of Object.entries(schema)) {
            const el = panel.querySelector(`[name="opt-${CSS.escape(key)}"]`);
            if (!el) continue;
            if (field.type === 'boolean') {
              if (el.checked) next[key] = true;
            } else if (field.type === 'number') {
              const num = Number(el.value);
              if (Number.isFinite(num)) next[key] = num;
            } else {
              const text = el.value.trim();
              if (text) next[key] = text;
            }
          }
          finish(Object.keys(next).length ? next : {});
          closeModal({ force: true });
        });
      },
    });
  });
}

/** Der Optionen-Dialog eines Widgets. Aufloesen mit den neuen Optionen oder null. */
export async function openWidgetOptions(id: string, current: WidgetOptions = {}, {
  loadNotes = loadNoteCategories, loadLists = loadShoppingLists, loadCalendars = loadCalendarSources,
  forDisplay = false,
} = {}) {
  const extMeta = getExtensionWidgetMeta(id);
  if (extMeta?.optionsSchema) return openExtensionWidgetOptions(id, extMeta, current as Record<string, unknown>);

  const options = { ...current };
  // The union of loaders is narrowed by the null check below for notes only;
  // the tasks branch never yields null (loadTaskCategories falls back to []).
  const categories = (id === 'tasks'
    ? await loadTaskCategories()
    : id === 'notes' ? await loadNotes() : []) as CategoryChoice[];
  const wasteTypes: WasteTypeChoice[] = id === 'waste' ? await loadWasteTypes() : [];
  // A missing catalog is different from a valid empty catalog. Closing with
  // null makes the caller preserve current options instead of saving `{}` and
  // silently erasing an existing category filter after a transient failure.
  if (id === 'notes' && categories === null) {
    showToast(t('dashboard.loadError'), 'danger');
    return null;
  }
  const shoppingLists = id === 'shopping' ? await loadLists() : [];
  if (shoppingLists === null) {
    showToast(t('dashboard.loadError'), 'danger');
    return null;
  }
  // Angehakt ist, was gespeichert UND noch da ist: eine geloeschte Liste hat
  // keine Zeile mehr und faellt mit dem naechsten Speichern aus der Auswahl.
  const pickedLists = new Set(normalizeShoppingListSelection(options.lists));
  // Dieselbe Regel fuer die Kalender (#2062): angehakt ist, was gespeichert UND
  // noch im Katalog ist; ein entfernter Kalender faellt mit dem Speichern weg.
  const calendarChoices = id === 'calendar' ? await loadCalendars() : [];
  if (calendarChoices === null) {
    showToast(t('dashboard.loadError'), 'danger');
    return null;
  }
  const pickedCalendars = new Set(normalizeCalendarSelection(options.calendars));

  const body = id === 'calendar'
    ? html`
      ${forDisplay ? nothing : html`<fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('dashboard.optionCalendarScope')}</legend>
        <label class="widget-options__choice">
          <input type="radio" name="cal-scope" value="all" ?checked=${options.scope !== 'mine'}>
          <span>${t('dashboard.optionCalendarAll')}</span>
        </label>
        <label class="widget-options__choice">
          <input type="radio" name="cal-scope" value="mine" ?checked=${options.scope === 'mine'}>
          <span>${t('calendar.assignedToMe')}</span>
        </label>
      </fieldset>`}
      ${/* Erst ab zwei Kalendern eine Wahl: mit einem gaebe es nichts zu
            waehlen, und die Gruppe waere eine Zeile, die nichts aendert. */ nothing}
      ${calendarChoices.length > 1 ? html`
      <fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('dashboard.optionCalendarCalendars')}</legend>
        <p class="widget-options__hint">${t('dashboard.optionCalendarCalendarsHint')}</p>
        ${calendarChoices.map((source) => html`
        <label class="widget-options__choice">
          <input type="checkbox" name="cal-calendar" ${fieldDefault(String(source.key))}
                 ?checked=${pickedCalendars.has(source.key)}>
          <span>${source.name}</span>
        </label>`)}
      </fieldset>` : nothing}
      <fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('calendar.filtersLayers')}</legend>
        <p class="widget-options__hint">${t('dashboard.optionCalendarBirthdaysHint')}</p>
        <label class="widget-options__choice">
          <input type="checkbox" name="cal-birthdays" ?checked=${options.birthdays !== 'hide'}>
          <span>${t('calendar.toggleBirthdays')}</span>
        </label>
      </fieldset>
      <fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('dashboard.optionCalendarLimit')}</legend>
        <p class="widget-options__hint">${t('dashboard.optionCalendarLimitHint', { size: t('dashboard.widgetSizeWide'), small: t('dashboard.widgetSizeTiny') })}</p>
        ${EVENT_LIMIT_STEPS.map((step) => html`
        <label class="widget-options__choice">
          <input type="radio" name="cal-limit" ${fieldDefault(String(step))} ?checked=${clampEventLimit(options.limit) === step}>
          <span>${getNumberFormat().format(step)}</span>
        </label>`)}
      </fieldset>`
    : id === 'waste'
    ? html`
      <fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('dashboard.optionWasteTypes')}</legend>
        <p class="widget-options__hint">${t('dashboard.optionWasteTypesHint')}</p>
        ${wasteTypes.length ? wasteTypes.map((wt) => html`
        <label class="widget-options__choice">
          <input type="checkbox" name="waste-type" ${fieldDefault(String(wt.id))}
                 ?checked=${(options.types ?? []).includes(wt.id)}>
          <span>${wt.name}</span>
        </label>`) : html`<p class="widget-options__hint">${t('dashboard.optionWasteTypesEmpty')}</p>`}
      </fieldset>`
    : id === 'shopping' ? html`
      <fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('dashboard.optionShoppingLists')}</legend>
        <p class="widget-options__hint">${t('dashboard.optionShoppingListsHint')}</p>
        ${shoppingLists.length ? shoppingLists.map((list) => html`
        <label class="widget-options__choice">
          <input type="checkbox" name="shopping-list" ${fieldDefault(String(list.id))}
                 ?checked=${pickedLists.has(Number(list.id))}>
          <span>${list.name}</span>
        </label>`) : html`<p class="widget-options__hint">${t('dashboard.noShoppingLists')}</p>`}
      </fieldset>`
    : id === 'health' ? html`
      <fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('dashboard.optionHealthScope')}</legend>
        <label class="widget-options__choice">
          <input type="radio" name="health-scope" value="all" ?checked=${options.scope !== 'mine'}>
          <span>${t('dashboard.optionHealthAll')}</span>
        </label>
        <label class="widget-options__choice">
          <input type="radio" name="health-scope" value="mine" ?checked=${options.scope === 'mine'}>
          <span>${t('dashboard.optionHealthMine')}</span>
        </label>
      </fieldset>`
    : id === 'tasks' ? html`
      <fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('dashboard.optionTaskCategories')}</legend>
        <p class="widget-options__hint">${t('dashboard.optionTaskCategoriesHint')}</p>
        ${categories.length ? categories.map((c) => html`
        <label class="widget-options__choice">
          <input type="checkbox" name="task-category" ${fieldDefault(c.key as string)}
                 ?checked=${(options.categories ?? []).includes(c.key)}>
          <span>${taskCategoryLabel(c)}</span>
        </label>`) : html`<p class="widget-options__hint">${t('dashboard.optionTaskCategoriesEmpty')}</p>`}
      </fieldset>`
    : html`
      <fieldset class="form-group widget-options__group">
        <legend class="form-label">${t('noteCategories.categories')}</legend>
        <p class="widget-options__hint">${t('noteCategories.widgetHint')}</p>
        ${categories.length ? categories.map((category) => html`
        <label class="widget-options__choice">
          <input type="checkbox" name="note-category" ${fieldDefault(String(category.id))}
                 ?checked=${(options.categories ?? []).map(Number).includes(Number(category.id))}>
          <span><i data-lucide=${category.scope === 'personal' ? 'user' : 'home'} aria-hidden="true"></i>${noteCategoryName(category)}<span class="sr-only"> (${noteCategoryScope(category)})</span></span>
        </label>`) : html`<p class="widget-options__hint">${t('noteCategories.empty')}</p>`}
      </fieldset>`;

  return new Promise<WidgetOptions | null>((resolve) => {
    let settled = false;
    const finish = (value: WidgetOptions | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title: t('dashboard.optionsFor', { widget: widgetLabel(id) }),
      size: 'sm',
      mount: (panelBody: HTMLElement) => draw(panelBody, optionsForm(body)),
      onClose: () => finish(null),
      onSave(panel) {
        panel.querySelector('[data-action="cancel"]').addEventListener('click', () => closeModal({ force: true }));
        panel.querySelector('#widget-options-form').addEventListener('submit', (event: Event) => {
          event.preventDefault();
          const next: WidgetOptions = {};
          if (id === 'calendar') {
            if (!forDisplay) {
              const scope = panel.querySelector('input[name="cal-scope"]:checked')?.value;
              // „Alles" ist die Abwesenheit einer Einschraenkung und wird deshalb
              // nicht gespeichert - sonst stuende in jedem Layout ein Feld, das
              // den Auslieferungszustand wiederholt.
              if (scope === 'mine') next.scope = 'mine';
            }
            // Dasselbe eine Zeile tiefer, nur andersherum notiert: gespeichert
            // wird das ABWAEHLEN, nicht das Haekchen (#927).
            if (!panel.querySelector('input[name="cal-birthdays"]')?.checked) next.birthdays = 'hide';
            // Und die Stufe (#1680): gespeichert wird nur, was von der Vorgabe
            // abweicht, als Zahl und durch die Klemme - ein Wert, den es im
            // Dialog nicht gibt, kommt so auch nicht ins Layout.
            const limit = clampEventLimit(panel.querySelector('input[name="cal-limit"]:checked')?.value);
            if (limit !== EVENT_LIMIT_DEFAULT) next.limit = limit;
            // Keine Auswahl heisst „alle Kalender" und wird nicht gespeichert (#2062).
            const calendars = normalizeCalendarSelection(
              [...panel.querySelectorAll('input[name="cal-calendar"]:checked')].map((el) => el.value),
            );
            if (calendars.length) next.calendars = calendars;
          } else if (id === 'waste') {
            const picked = [...panel.querySelectorAll('input[name="waste-type"]:checked')].map((el) => Number(el.value));
            // Dieselbe Regel wie bei den Aufgaben-Kategorien: keine Auswahl
            // heisst „alle" - eine seltene Abholung darf nie stillschweigend
            // verschwinden, nur weil niemand den Dialog geoeffnet hat.
            if (picked.length) next.types = picked;
          } else if (id === 'shopping') {
            // Keine Auswahl heisst „alle Listen" und wird nicht gespeichert -
            // das Verhalten von vor der Option (#1818).
            const picked = normalizeShoppingListSelection(
              [...panel.querySelectorAll('input[name="shopping-list"]:checked')].map((el) => el.value),
            );
            if (picked.length) next.lists = picked;
          } else if (id === 'health') {
            const scope = panel.querySelector('input[name="health-scope"]:checked')?.value;
            if (scope === 'mine') next.scope = 'mine';
          } else if (id === 'tasks') {
            const picked = [...panel.querySelectorAll('input[name="task-category"]:checked')].map((el) => el.value);
            // Keine Auswahl heisst „alle" - eine leere Liste als Filter waere
            // ein leeres Dashboard fuer jemanden, der nur den Dialog geoeffnet hat.
            if (picked.length) next.categories = picked;
          } else {
            const picked = [...panel.querySelectorAll('input[name="note-category"]:checked')]
              .map((el) => el.value);
            if (picked.length) next.categories = picked;
          }
          finish(next);
          closeModal({ force: true });
        });
      },
    });
  });
}
