/**
 * The sheet that manages local calendars and subscriptions.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, confirmOverModal, askOverModal, promptModal, beginModalOpen, dialogInitialFocus } from '/components/modal.js';
import { reportFieldError } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.ts';
import { USER_COLOR_DEFAULT } from '/utils/color.ts';
import { renderUserMultiSelect, getSelectedUserIds, bindUserMultiSelect } from '/components/user-multi-select.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { othersCanRead } from '/utils/household.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { errorSentence, isAlreadyDeleted, isGone } from '/utils/friendly-error.ts';
import { overlayHost } from '/utils/overlay-host.ts';
import { isPermAdmin, moduleAccess } from '/permissions.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { calHooks, state } from './state.ts';
import type { CalendarLocalCalendar } from './state.ts';
import { sameColor } from './constants.ts';
import { loadLocalCalendars } from './data.ts';
import type { ApiErrorLike } from './series-scope.ts';
import { navigate } from '/shell/navigation.ts';
import { showToast } from '/utils/toast-show.ts';
import { localCalendarDisplayName } from './filters-model.ts';
import type { EventVisibility } from './calendar-presets.ts';

/**
 * The answer of the calendar sheet: the name, the colour, and what new events start with
 * (#3793) - the latter only where the sheet offers it.
 */
interface LocalCalendarAnswer {
  name: string;
  color: string;
  default_assignee_user_ids?: number[];
  default_visibility?: EventVisibility;
}

const VISIBILITIES: EventVisibility[] = ['all', 'assignees', 'private'];

/** The people of a calendar the sheet can show: a former member has no chip there. */
function shownPresetPeople(calendar: CalendarLocalCalendar | null) {
  const members = new Set(state.users.map((user) => Number(user.id)));
  return (calendar?.default_assignee_user_ids ?? []).map(Number).filter((id) => members.has(id));
}

/**
 * What new events in this calendar start with (#3793): the same person row and the same
 * visibility choice as in the event form, offered under the same conditions. A household
 * without anybody else has nothing to preset.
 */
function newEventPresetsHtml(calendar: CalendarLocalCalendar | null) {
  const people = state.users.length > 1;
  const visibility = people || othersCanRead('calendar');
  if (!visibility) return '';
  const stored = calendar?.default_visibility ?? 'all';
  return `
          ${people ? `<div class="form-field">
            ${renderUserMultiSelect(state.users, shownPresetPeople(calendar), 'calendar_people', 'calendar.localCalendarNewEventsPeople')}
          </div>` : ''}
          <div class="form-field">
            <label class="form-label" for="local-calendar-visibility">${esc(t('calendar.localCalendarNewEventsVisibility'))}</label>
            <select class="form-input" id="local-calendar-visibility" aria-describedby="local-calendar-new-events-hint">
              ${VISIBILITIES.map((value) => `<option value="${value}"${value === stored ? ' selected' : ''}>${esc(t(`common.visibility.${value}`))}</option>`).join('')}
            </select>
            <p class="form-hint" id="local-calendar-new-events-hint">${esc(t('calendar.localCalendarNewEventsHint'))}</p>
          </div>`;
}

export function renderLocalCalendarRow(calendar: CalendarLocalCalendar) {
  const writable = moduleAccess('calendar') === 'write';
  const admin = isPermAdmin();
  const index = state.localCalendars.findIndex(item => item.id === calendar.id);
  const menu = rowMenuHtml({
    id: `local-calendar-actions-${calendar.id}`,
    label: t('common.moreActionsNamed', { name: calendar.name }),
    items: [
      writable && index >= 0 && state.localCalendars.length > 1 && {
        action: 'calendar-move-up', label: t('category.moveUpNamed', { name: calendar.name }), icon: 'arrow-up', disabled: index === 0,
      },
      writable && index >= 0 && state.localCalendars.length > 1 && {
        action: 'calendar-move-down', label: t('category.moveDownNamed', { name: calendar.name }), icon: 'arrow-down', disabled: index === state.localCalendars.length - 1,
      },
      admin && calendar.feed_url && {
        action: 'calendar-copy-feed', label: t('calendar.localCalendarCopyExport'), icon: 'copy',
      },
      admin && (calendar.feed_url ? {
        action: 'calendar-disable-feed', label: t('calendar.localCalendarDisableExport'), icon: 'link-2-off', danger: true,
      } : {
        action: 'calendar-enable-feed', label: t('calendar.localCalendarEnableExport'), icon: 'upload',
      }),
      writable && !calendar.is_default && {
        action: 'calendar-delete', label: t('common.delete'), icon: 'trash-2', danger: true,
      },
    ],
  });
  // DIE ZEILE IST PUNKT UND NAME (R24, Entscheidung E6, Critique
  // G1-Kalender-P2-1). Bis R24 stand hier ein Formular je Kalender: Namensfeld,
  // rohes Farbfeld neben dem Farbpunkt (dieselbe Farbe zweimal) und ein
  // Disketten-Knopf zum Speichern - die Verwaltung las sich wie ein
  // Admin-Formular. Jetzt eine Zeile wie in jeder Liste der App: der Tipp
  // oeffnet das Bearbeiten-Blatt (Name, Farbreihe), das Seltene steht im „...".
  const count = t('calendar.localCalendarEventCount', { count: calendar.event_count ?? 0 });
  const main = writable
    ? `<button type="button" class="list-row__main list-row__main--interactive js-calendar-edit">
        <span class="list-row__name">${esc(calendar.name)}</span>
        <span class="list-row__meta">${count}</span>
      </button>`
    : `<span class="list-row__main"><span class="list-row__name">${esc(calendar.name)}</span><span class="list-row__meta">${count}</span></span>`;
  return `
    <li class="list-row cal-calendar-row" data-calendar-id="${calendar.id}">
      <span class="list-row__lead" aria-hidden="true"><span class="cal-calendar-row__swatch" style="background-color:${esc(calendar.color)}"></span></span>
      ${main}
      ${menu}
    </li>
  `;
}

function renderLocalCalendarsContent() {
  if (state.localCalendarsError) {
    return `<div class="cal-calendar-load-error" role="alert">
      <p>${esc(t('common.errorGeneric'))} ${esc(t('common.loadErrorDescription'))}</p>
      <button type="button" class="btn btn--secondary js-calendar-retry-load">${t('common.retry')}</button>
    </div>`;
  }
  const rows = state.localCalendars.map(renderLocalCalendarRow).join('');

  // „+ Kalender" ist eine Handlung NEBEN der Liste, nicht ihre Hauptsache:
  // sekundaer und klein (vorher eine gefuellte Primaerpille mit Formular im
  // Kopf des Dialogs). Unten fuehrt EIN Weg zu dem, was nicht hier lebt:
  // Abos (ICS) und die Synchronisation stehen in den Einstellungen.
  return `
    <div class="cal-calendar-manager">
      ${moduleAccess('calendar') === 'write' ? `<button type="button" class="btn btn--secondary btn--sm cal-calendar-manager__add js-calendar-add">
          <i data-lucide="plus" class="icon-md" aria-hidden="true"></i>${esc(t('calendar.localCalendarLabel'))}
        </button>` : ''}
      ${rows ? `<ul class="row-carrier cal-calendar-list" aria-label="${esc(t('calendar.manageCalendars'))}">${rows}</ul>` : emptyStateHTML({
        icon: 'calendar-days',
        title: t('calendar.localCalendarEmpty'),
        compact: true,
      })}
      <a class="cal-calendar-manager__link" href="/settings/modules/calendar" data-route="/settings/modules/calendar">
        <span>${esc(t('calendar.manageSubscriptionsLink'))}</span><i data-lucide="chevron-right" class="icon-md" aria-hidden="true"></i>
      </a>
    </div>
  `;
}

/**
 * DAS BEARBEITEN-BLATT EINES KALENDERS (E6): Name und Farbe - die Farbe aus
 * dem EINEN Farbwaehler (utils/color-picker.ts), die Familientoene und
 * „Eigene" -, dazu die Vorgaben fuer neue Termine (#3793). Dasselbe Blatt legt an (ohne `calendar`). Es liegt UEBER der
 * Verwaltung (askOverModal parkt sie) und loest mit `{ name, color }` oder
 * `null` (abgebrochen) auf.
 */
function localCalendarSheet(calendar: CalendarLocalCalendar | null = null) {
  const isEdit = Boolean(calendar);
  return new Promise<LocalCalendarAnswer | null>((resolve) => {
    let resolved = false;
    const finish = (value: LocalCalendarAnswer | null) => {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    };
    openSharedModal({
      title: isEdit ? t('calendar.localCalendarEdit') : t('calendar.localCalendarNew'),
      size: 'sm',
      initialFocus: dialogInitialFocus(isEdit),
      dirtyGuard: false,
      content: `
        <form class="form-stack" id="local-calendar-form" novalidate>
          <div class="form-field">
            <label class="form-label" for="local-calendar-name">${esc(t('calendar.localCalendarName'))}${REQUIRED_MARK}</label>
            <input class="form-input" id="local-calendar-name" maxlength="80" required value="${esc(calendar?.name ?? '')}" autocomplete="off">
          </div>
          <div class="form-field">
            <span class="form-label" id="local-calendar-color-label">${esc(t('calendar.localCalendarColor'))}</span>
            ${colorPickerHtml({ id: 'local-calendar-color', value: calendar?.color ?? USER_COLOR_DEFAULT, labelledBy: 'local-calendar-color-label' })}
          </div>
          ${newEventPresetsHtml(calendar)}
          <div class="modal-panel__footer">
            <button type="button" class="btn btn--secondary" id="local-calendar-cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
          </div>
        </form>`,
      onClose: () => finish(null),
      onSave(panel: HTMLElement) {
        wireColorPicker(panel);
        bindUserMultiSelect(panel, 'calendar_people');
        const form = panel.querySelector<HTMLFormElement>('#local-calendar-form');
        const input = panel.querySelector<HTMLInputElement>('#local-calendar-name');
        panel.querySelector<HTMLButtonElement>('#local-calendar-cancel')?.addEventListener('click', () => finish(null));
        form?.addEventListener('submit', (e) => {
          e.preventDefault();
          const name = input!.value.trim();
          if (!name) {
            reportFieldError(input, t('common.required'));
            return;
          }
          const answer: LocalCalendarAnswer = { name, color: panel.querySelector<HTMLInputElement>('#local-calendar-color')?.value || USER_COLOR_DEFAULT };
          if (panel.querySelector('.user-ms')) answer.default_assignee_user_ids = getSelectedUserIds(panel, 'calendar_people');
          const visibility = panel.querySelector<HTMLSelectElement>('#local-calendar-visibility')?.value;
          if (visibility) answer.default_visibility = visibility as EventVisibility;
          finish(answer);
        });
      },
    });
  });
}

/** The answer of the delete-choice dialog (#2570). */
type LocalCalendarDeleteChoice =
  | { mode: 'delete' }
  | { mode: 'move'; target_calendar_id?: number };

/**
 * Loeschen eines nicht-leeren Kalenders (#2570): bis hierher fielen seine
 * Termine wortlos in den Standardkalender (ON DELETE SET NULL), und die
 * Rueckfrage nannte das nur noch nachtraeglich im Beipackzettel. Jetzt eine
 * echte Wahl - verschieben (Standard vorbelegt, jeder andere Kalender auch
 * waehlbar) oder mit loeschen -, mit der Zahl der betroffenen Termine davor.
 * Ohne Termine bleibt es bei der einfachen Rueckfrage von vorher (siehe
 * Aufrufstelle).
 *
 * „Mit loeschen" nimmt nur, was die Person einzeln loeschen duerfte (#3133):
 * der Satz darunter sagt das immer und ohne Zahl - eine Zahl verriete, wie
 * viele private Termine anderer in diesem Kalender liegen.
 *
 * Loest zu { mode: 'delete' } | { mode: 'move', target_calendar_id } | null.
 */
function localCalendarDeleteChoice(calendar: CalendarLocalCalendar) {
  const others = state.localCalendars.filter((item) => Number(item.id) !== Number(calendar.id));
  const defaultCalendar = others.find((item) => item.is_default) ?? others[0];
  const icloudTargets = new Set(others.filter((item) => item.uploads_to_icloud).map((item) => Number(item.id)));
  return new Promise<LocalCalendarDeleteChoice | null>((resolve) => {
    let resolved = false;
    const finish = (value: LocalCalendarDeleteChoice | null) => {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    };
    openSharedModal({
      title: t('calendar.localCalendarDeleteConfirm', { name: calendar.name }),
      size: 'sm',
      content: `
        <form id="local-calendar-delete-form" class="form-stack">
          <p class="modal-confirm__detail">${esc(t('calendar.localCalendarEventCount', { count: calendar.event_count ?? 0 }))}</p>
          <fieldset class="widget-options__group">
            <label class="widget-options__choice">
              <input type="radio" name="calendar-delete-mode" value="move" checked>
              <span id="local-calendar-delete-move-label">${esc(t('calendar.localCalendarDeleteMoveLabel'))}</span>
            </label>
            <select class="form-input" id="local-calendar-delete-target" aria-labelledby="local-calendar-delete-move-label">
              ${others.map((item) => `<option value="${esc(String(item.id))}"${Number(item.id) === Number(defaultCalendar?.id) ? ' selected' : ''}>${esc(localCalendarDisplayName(item))}</option>`).join('')}
            </select>
            <label class="widget-options__choice">
              <input type="radio" name="calendar-delete-mode" value="delete" aria-describedby="local-calendar-delete-kept-hint">
              <span>${esc(t('calendar.localCalendarDeleteEventsLabel'))}</span>
            </label>
            <p class="widget-options__hint" id="local-calendar-delete-kept-hint">${esc(t('calendar.localCalendarDeleteKeptHint'))}</p>
          </fieldset>
          ${icloudTargets.size ? `<p class="widget-options__hint" id="local-calendar-delete-icloud-hint">${esc(t('calendar.localCalendarDeleteIcloudHint'))}</p>` : ''}
          <p class="modal-confirm__detail">${esc(t('calendar.localCalendarDeleteExportNote'))}</p>
          <div class="modal-panel__footer">
            <button type="button" class="btn btn--secondary" id="local-calendar-delete-cancel">${esc(t('common.cancel'))}</button>
            <button type="submit" class="btn btn--danger">${esc(t('common.delete'))}</button>
          </div>
        </form>`,
      onClose: () => finish(null),
      onSave(panel: HTMLElement) {
        const form = panel.querySelector<HTMLFormElement>('#local-calendar-delete-form');
        const select = panel.querySelector<HTMLSelectElement>('#local-calendar-delete-target');
        const radios = [...form!.querySelectorAll<HTMLInputElement>('input[name="calendar-delete-mode"]')];
        const icloudHint = panel.querySelector<HTMLElement>('#local-calendar-delete-icloud-hint');
        const syncChoice = () => {
          const moves = radios.find((r) => r.checked)?.value === 'move';
          select!.disabled = !moves;
          // Auch „mit loeschen" schiebt Termine in den Standardkalender: die, die
          // die Person nicht loeschen darf. Nur ein anderes Ziel laedt nichts hoch.
          if (icloudHint) icloudHint.hidden = moves && !icloudTargets.has(Number(select!.value));
        };
        radios.forEach((radio) => radio.addEventListener('change', syncChoice));
        select!.addEventListener('change', syncChoice);
        syncChoice();
        panel.querySelector('#local-calendar-delete-cancel')?.addEventListener('click', () => finish(null));
        form?.addEventListener('submit', (e) => {
          e.preventDefault();
          const mode = radios.find((r) => r.checked)?.value;
          if (mode === 'delete') { finish({ mode: 'delete' }); return; }
          finish({ mode: 'move', target_calendar_id: Number(select!.value) });
        });
      },
    });
  });
}

export async function copyText(value: string, toastKey: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      showToast(t(toastKey), 'success');
      return;
    } catch { /* Try selection-based copying below. */ }
  }
  const input = document.createElement('textarea');
  input.value = value;
  input.readOnly = true;
  input.style.position = 'fixed';
  input.style.opacity = '0';
  // Im offenen Dialog, sonst nimmt das Feld keinen Fokus (D7).
  overlayHost().appendChild(input);
  const previousFocus = document.activeElement as HTMLElement | null;
  let copied = false;
  try {
    input.focus();
    input.select();
    try { copied = Boolean(document.execCommand?.('copy')); } catch { /* Expose the link below. */ }
  } finally {
    input.remove();
    previousFocus?.focus();
  }
  if (copied) {
    showToast(t(toastKey), 'success');
  } else {
    await askOverModal(() => promptModal(t('calendar.localCalendarCopyExport'), value));
  }
}

async function refreshLocalCalendarsPanel(panel: HTMLElement) {
  await loadLocalCalendars();
  const body = panel.querySelector<HTMLElement>('.modal-panel__body');
  if (body) {
    body.replaceChildren();
    body.insertAdjacentHTML('beforeend', renderLocalCalendarsContent());
    window.lucide?.createIcons({ el: body });
  }
  calHooks.renderView!();
}

// Lädt der Standardkalender zu iCloud hoch (alte Apple-Verbindung, vom Server
// je Kalender gemeldet)? Die Rückfrage vor dem Löschen eines Kalenders nennt
// es dann als Folge: seine Termine fallen in den Standardkalender und gehen
// mit. Sonst bleibt ihr Satz, wie er war.
function defaultCalendarUploadsToIcloud() {
  return state.localCalendars.some((item) => item.is_default && item.uploads_to_icloud);
}

export async function moveLocalCalendar(id: number, direction: number) {
  if (moduleAccess('calendar') !== 'write' || ![-1, 1].includes(direction)) return false;
  const order = state.localCalendars.map(item => Number(item.id));
  const index = order.indexOf(id);
  const destination = index + direction;
  if (index < 0 || destination < 0 || destination >= order.length) return false;
  [order[index], order[destination]] = [order[destination], order[index]];
  await api.patch('/calendar/calendars/reorder', { order });
  return true;
}

/**
 * Der Satz zu einem gescheiterten Schritt der Kalender-Verwaltung (#1909) -
 * nie der Text des Servers. Die Absage beim Loeschen eines geteilten Kalenders
 * liest nur diese Seite (das Mitglied sieht den Abo-Link nicht); alles andere
 * kommt aus CASE_MESSAGES oder ist der allgemeine Satz.
 */
function localCalendarErrorSentence(err: ApiErrorLike) {
  if (err?.status === 403 && err?.data?.reason === 'calendar_feed_admin_only') {
    return t('calendar.errorDeleteFeedAdminOnly');
  }
  return errorSentence(err, 'calendar.saveError');
}

/**
 * Ist der Stand der Verwaltung veraltet? Ein Kalender ist weg, oder die Liste
 * hat sich beim Umsortieren inzwischen geaendert: dann holt sie sich selbst
 * den aktuellen Stand, statt dem Nutzer dazu zu raten (#1909).
 */
function localCalendarsStale(err: ApiErrorLike) {
  return isGone(err) || (err?.status === 400 && err?.data?.reason === 'calendar_order_changed');
}

export async function openLocalCalendarsModal() {
  if (moduleAccess('calendar') !== 'write') return;
  // Laden die Kalender erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht die Verwaltung nicht mehr auf (#1997).
  const wish = beginModalOpen();
  await loadLocalCalendars();
  if (wish.aborted) return;
  openSharedModal({
    title: t('calendar.manageCalendars'),
    content: renderLocalCalendarsContent(),
    size: 'md',
    initialFocus: 'none',
    dirtyGuard: false,
  });
  const panel = document.querySelector<HTMLElement>('#shared-modal-overlay .modal-panel');
  if (!panel) return;
  window.lucide?.createIcons({ el: panel });
  installPopoverMenus(panel);

  panel.addEventListener('click', async (e) => {
    if ((e.target as Element).closest('.js-calendar-retry-load')) {
      await refreshLocalCalendarsPanel(panel);
      return;
    }
    const link = (e.target as Element).closest('.cal-calendar-manager__link');
    if (link) {
      e.preventDefault();
      await closeModal();
      navigate(link.getAttribute('href')!);
      return;
    }
    if ((e.target as Element).closest('.js-calendar-add')) {
      const answer = await askOverModal(() => localCalendarSheet());
      if (!answer) return;
      try {
        await api.post('/calendar/calendars', answer);
        showToast(t('calendar.localCalendarCreated'), 'success');
        await reloadAfterSave(() => refreshLocalCalendarsPanel(panel));
      } catch (err) {
        showToast(localCalendarErrorSentence(err as ApiErrorLike), 'danger');
      }
      return;
    }
    const row = (e.target as Element).closest<HTMLElement>('.cal-calendar-row');
    if (!row) return;
    const id = Number(row.dataset.calendarId);
    const calendar = state.localCalendars.find((item) => Number(item.id) === id);
    if (!calendar) return;
    try {
      if ((e.target as Element).closest('[data-action="calendar-move-up"], [data-action="calendar-move-down"]')) {
        const direction = (e.target as Element).closest('[data-action="calendar-move-up"]') ? -1 : 1;
        if (!await moveLocalCalendar(id, direction)) return;
        await refreshLocalCalendarsPanel(panel);
        panel.querySelector<HTMLElement>(`.cal-calendar-row[data-calendar-id="${id}"] .popover-menu__trigger`)?.focus();
      } else if ((e.target as Element).closest('.js-calendar-edit')) {
        const answer = await askOverModal(() => localCalendarSheet(calendar));
        if (!answer) return;
        const changes: Partial<LocalCalendarAnswer> = {};
        if (!sameColor(answer.color, calendar.color)) changes.color = answer.color;
        if (answer.name !== calendar.name) changes.name = answer.name;
        // Verglichen wird mit dem, was das Blatt gezeigt hat: eine Person, die nicht
        // mehr zum Haushalt gehoert, faellt nicht durch ein Umbenennen heraus.
        const people = answer.default_assignee_user_ids;
        const shown = shownPresetPeople(calendar);
        if (people && (people.length !== shown.length || people.some((id) => !shown.includes(id)))) changes.default_assignee_user_ids = people;
        if (answer.default_visibility && answer.default_visibility !== (calendar.default_visibility ?? 'all')) {
          changes.default_visibility = answer.default_visibility;
        }
        if (!Object.keys(changes).length) return;
        await api.put(`/calendar/calendars/${id}`, changes);
        showToast(t('calendar.localCalendarSaved'), 'success');
        await reloadAfterSave(() => refreshLocalCalendarsPanel(panel));
        panel.querySelector<HTMLElement>(`.cal-calendar-row[data-calendar-id="${id}"] .js-calendar-edit`)?.focus();
      } else if ((e.target as Element).closest('[data-action="calendar-enable-feed"]')) {
        await api.post(`/calendar/calendars/${id}/feed/regenerate`);
        await reloadAfterSave(() => refreshLocalCalendarsPanel(panel));
        refocusAfterRender();
      } else if ((e.target as Element).closest('[data-action="calendar-copy-feed"]')) {
        if (calendar.feed_url) await copyText(calendar.feed_url, 'calendar.localCalendarExportCopied');
      } else if ((e.target as Element).closest('[data-action="calendar-disable-feed"]')) {
        const ok = await confirmOverModal(t('settings.feedExportDisableConfirm'), {
          closeOnConfirm: false,
          danger: true,
          confirmLabel: t('settings.feedExportDisable'),
          detail: t('settings.feedExportDisableConfirmDetail'),
          onConfirm: async () => {
            await api.delete(`/calendar/calendars/${id}/feed`);
            await refreshLocalCalendarsPanel(panel);
          },
        });
        if (!ok) return;
        refocusAfterRender();
      } else if ((e.target as Element).closest('[data-action="calendar-delete"]')) {
        // Ohne Termine bleibt es die einfache Rueckfrage (#2570): eine Wahl
        // zwischen Loeschen und Verschieben waere eine Attrappe, wenn es
        // nichts zu verschieben oder zu loeschen gibt.
        let decision: LocalCalendarDeleteChoice;
        if (calendar.event_count > 0) {
          const choice = await askOverModal(() => localCalendarDeleteChoice(calendar));
          if (!choice) return;
          decision = choice;
        } else {
          const ok = await confirmOverModal(t('calendar.localCalendarDeleteConfirm', { name: calendar.name }), {
            closeOnConfirm: false,
            detail: defaultCalendarUploadsToIcloud()
              ? t('calendar.localCalendarDeleteDetailIcloud')
              : t('calendar.localCalendarDeleteDetail'),
            confirmLabel: t('common.delete'),
            danger: true,
          });
          if (!ok) return;
          decision = { mode: 'move' };
        }
        try {
          await api.delete(`/calendar/calendars/${id}`, {
            body: JSON.stringify(decision.mode === 'delete'
              ? { mode: 'delete' }
              : { mode: 'move', target_calendar_id: decision.target_calendar_id }),
          });
        } catch (err) {
          // Schon geloescht (von jemand anderem im Haushalt): das ist, was
          // der Nutzer wollte - kein Fehler (#1909).
          if (!isAlreadyDeleted(err, 'calendar_calendar_not_found')) throw err;
        }
        showToast(t('calendar.localCalendarDeleted'), 'success');
        await reloadAfterSave(() => refreshLocalCalendarsPanel(panel));
        refocusAfterRender();
      }
    } catch (err) {
      showToast(localCalendarErrorSentence(err as ApiErrorLike), 'danger');
      if (localCalendarsStale(err as ApiErrorLike)) await reloadAfterSave(() => refreshLocalCalendarsPanel(panel));
    }
  });
}
