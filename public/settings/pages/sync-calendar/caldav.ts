/**
 * Module: the CalDAV accounts of the calendar synchronisation sheet (phase 4, R2)
 * Purpose: a card per account with its calendars, and the dialog that adds one or changes its sign-in.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/components.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, fieldDefault, foreign } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { captureModalContext, closeModal, confirmModal, dialogInitialFocus, openModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { createDisclosure, createInlineError, createRetryState, createStatusSummary, formRowTemplate } from '/settings/components.ts';
import { withBusy } from '/utils/tactile.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence, errorSentenceWithDetail, loadErrorSentence } from '/utils/friendly-error.ts';
import {
  askDeleteMirrored, buildCalendarAssigneeMenu, buildCalendarRuleReminderMenu, calendarListId, calendarNameId, calendarSwitched, colorDot, connectErrorSentence,
  enabledCalendarCount, enabledOfTotal, hintLine, isAdmin, lastSyncDetail, type ApiError, type User,
} from './common.ts';

type Account = {
  id: number;
  name: string;
  caldavUrl?: string | null;
  username?: string | null;
  lastSync?: string | null;
  lastErrorReason?: string | null;
  lastErrorParams?: unknown;
  eventCount: number;
};

type Calendar = {
  calendarUrl: string;
  calendarName: string;
  calendarColor?: string | null;
  enabled: boolean;
  writable?: boolean | null;
  waitingUploads: number;
  default_assignee_user_ids: number[];
  reminder_offsets?: number[];
  eventCount: number;
};

/** What a failed run stored at the account, or answered for it, as a sentence (#3530). */
const failureSentence = (reason: string, params: unknown) => errorSentence({ data: { reason, params } }, 'settings.caldavSyncFailed');

const switchCalendar = (account: Account, cal: Calendar) => async (event: Event) => {
  // `currentTarget` is gone after the first await.
  const checkbox = event.currentTarget as HTMLInputElement;
  const enabled = checkbox.checked;

  // DIE FRAGE KOMMT NACH DEM ABWÄHLEN, NICHT DAVOR: Der Haken wirkt in
  // dieser Oberfläche sofort, wie jede andere Einstellung auch. Vorgeschaltet
  // hieße die Frage "willst du wirklich abwählen?" und stellte das Abwählen
  // in Zweifel, um das es gar nicht geht - gefragt ist nur, was mit den
  // bereits übernommenen Terminen geschehen soll (#732).
  //
  // Behalten ist der Weg von Escape und vom Nebenknopf, also die Vorgabe.
  // Ein versehentliches Abwählen ist der häufigere Fall - der Melder nennt
  // ihn selbst -, und Behalten ist der einzige der beiden Ausgänge, der sich
  // rückgängig machen lässt.
  const deleteEvents = !enabled && cal.eventCount > 0
    && await confirmModal(t('settings.syncCleanup.question', { count: cal.eventCount }), {
      danger: true,
      detail: t('settings.syncCleanup.detail'),
      confirmLabel: t('settings.syncCleanup.delete'),
      cancelLabel: t('settings.syncCleanup.keep'),
    });

  await withBusy(checkbox, async () => {
    try {
      const res = await api.patch(`/calendar/caldav/accounts/${account.id}/calendars`, {
        calendarUrl: cal.calendarUrl,
        enabled,
        deleteEvents,
      });
      const removed = res.data?.removed ?? 0;
      if (removed) {
        cal.eventCount = 0;
        showToast(t('settings.syncCleanup.removed', { count: removed }), 'success');
      } else {
        calendarSwitched(enabled);
      }
    } catch (err) {
      checkbox.checked = !enabled;
      showToast(errorSentence(err), 'danger');
    }
  });
};

/**
 * Nur lesbar geteilt (#1840): lesen geht, als Ziel neuer Termine wird
 * der Kalender nicht angeboten. Wartet schon etwas auf den Upload
 * hierher, nennt die Zeile die Zahl - ein gespeichertes Ziel wird nicht
 * still geleert.
 */
const readOnlyNote = (cal: Calendar) => (cal.writable === false
  ? html`<span class="caldav-calendar-source">${cal.waitingUploads > 0
    ? t('settings.caldavCalendarReadOnlyWaiting', { count: cal.waitingUploads })
    : t('settings.caldavCalendarReadOnly')}</span>`
  : nothing);

function buildCalendarList(account: Account, calendars: Calendar[]) {
  // Seit dem Opt-in (#732) bringt ein frisch verbundenes Konto seine Kalender
  // abgewählt mit - ohne ein Wort dazu sähe das aus, als sei die Verbindung
  // gescheitert. Der Hinweis steht nur, solange wirklich keiner aktiv ist, und
  // verschwindet mit dem ersten Haken.
  const none = enabledCalendarCount(calendars) === 0 && calendars.length > 0;
  const [list] = elementsOf(html`<div class="caldav-calendars-list">${none ? hintLine(t('settings.calendarsNoneEnabledHint')) : nothing}</div>`);
  for (const cal of calendars) {
    // Der Haken heisst wie der Kalender. Als Label-Text trug sein Name sonst
    // auch den Personen-Knopf mit, der in derselben Zeile steht (#1897).
    const nameId = calendarNameId('caldav');
    // VOR DEM HAKEN, NICHT NACH DEM SYNC: Das Feld stand früher erst da, wenn
    // der Kalender aktiv UND einmal synchronisiert war - also frühestens, als
    // der erste Schwung Termine bereits ohne Zuweisung hereingekommen war, bei
    // Serien Dutzende (#730). Jetzt lässt es sich vorher setzen; der PATCH legt
    // die external_calendars-Zeile nötigenfalls selbst an, und der spätere Sync
    // aktualisiert daran nur Name und Farbe.
    const assignees = buildCalendarAssigneeMenu({
      source: 'caldav',
      externalId: cal.calendarUrl,
      currentIds: cal.default_assignee_user_ids,
      host: list,
    });
    const ruleReminders = buildCalendarRuleReminderMenu({
      source: 'caldav',
      externalId: cal.calendarUrl,
      name: cal.calendarName || cal.calendarUrl,
      currentOffsets: cal.reminder_offsets ?? [],
      host: list,
    });
    draw(list, html`<label class="caldav-calendar-item caldav-calendar-item--pickers"
      ><input type="checkbox" class="caldav-calendar-checkbox" aria-labelledby="${nameId}" .checked=${Boolean(cal.enabled)} @change=${switchCalendar(account, cal)}
      >${colorDot(cal.calendarColor)}<span class="caldav-calendar-name" id="${nameId}">${cal.calendarName || cal.calendarUrl}${readOnlyNote(cal)}</span
      >${assignees}${ruleReminders}</label>`, 'beforeend');
  }

  // Gleiche Aufklapp-Grammatik wie Kontakt-Sync und die Settings-Navigation:
  // geteilte Komponente mit Chevron und ARIA statt rohem <details>.
  return createDisclosure({
    id: calendarListId('caldav'),
    summary: enabledOfTotal(calendars),
    // Steht keiner an, ist die Auswahl der nächste Schritt und nicht eine
    // Nebensache hinter einem Chevron.
    expanded: none,
    content: list,
  });
}

function renderAccountCard(account: Account, calendars: Calendar[], refresh: () => Promise<void>, user: User, edit: () => void): HTMLElement {
  const sync = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      const res = await api.post('/calendar/caldav/sync');
      // The run covers every account and answers 200 even when one failed (#3530).
      const failed = (res.data?.failedAccounts ?? []).find((entry: { id: number }) => entry.id === account.id);
      if (failed) showToast(failureSentence(failed.reason, failed.params), 'danger');
      else showToast(t('settings.caldavSyncSuccess'), 'success');
      await reloadAfterSave(() => refresh());
    } catch (err) {
      showToast(errorSentence(err, 'settings.caldavSyncFailed'), 'danger');
      button.disabled = false;
    }
  };

  const readAgain = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await api.get(`/calendar/caldav/accounts/${account.id}/calendars?refresh=true`);
      showToast(t('settings.calendarsRefreshed'), 'success');
      await refresh();
    } catch (err) {
      showToast(errorSentenceWithDetail(err, 'settings.connectionFailedDetail'), 'danger');
      button.disabled = false;
    }
  };

  const disconnect = async () => {
    // Frage nennt das Konto, Detail nennt die Folge (mehrere Konten möglich).
    const confirmed = await confirmModal(
      t('settings.disconnectAccountConfirmTitle', { name: account.name }),
      {
        detail: t('settings.deleteAccountConfirm'),
        confirmLabel: t('common.delete'),
        danger: true,
      },
    );
    if (!confirmed) return;

    // Zweite Frage nur, wenn es etwas zu entscheiden gibt: Ohne sie war das
    // Trennen der einzige Weg, bei dem Termine sichtbar stehen bleiben und
    // dabei ihre Kalenderzuordnung verlieren - Waisen ohne erkennbare
    // Herkunft (#732). Die Vorgabe ist auch hier Behalten.
    const deleteEvents = await askDeleteMirrored(account.eventCount);
    try {
      const res = await api.delete(`/calendar/caldav/accounts/${account.id}?deleteEvents=${deleteEvents ? 'true' : 'false'}`);
      const removed = res.data?.removed ?? 0;
      showToast(
        removed
          ? t('settings.syncCleanup.removed', { count: removed })
          : t('settings.caldavAccountDeleted'),
        'success',
      );
      await refresh();
      refocusAfterRender();
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    }
  };

  // listAccounts() liefert camelCase (caldavUrl/lastSync), nicht die Roh-Spalten.
  // Zähler lebt im Aufklapp-Label; die URL ist Nachschlage-Information, ans Ende.
  const details = [lastSyncDetail(account.lastSync)];
  if (account.caldavUrl) details.push(account.caldavUrl);

  // Gleiche Rangfolge wie Kontakt-Sync: Sync akzentuiert, Wartung still.
  const [syncBtn] = elementsOf(html`<button type="button" class="btn btn--secondary btn--sm" @click=${sync}>${t('settings.syncNow')}</button>`);

  const summary = createStatusSummary({
    title: account.name,
    status: account.lastErrorReason ? t('settings.syncPartiallyFailed')
      : account.lastSync ? t('settings.connected') : t('settings.notConnected'),
    details,
    action: syncBtn,
    tone: account.lastErrorReason ? 'danger' : account.lastSync ? 'success' : 'neutral',
  });
  if (account.lastErrorReason) {
    summary.querySelector('.settings-status-summary__status')
      ?.after(createInlineError(failureSentence(account.lastErrorReason, account.lastErrorParams)));
  }

  const [card] = elementsOf(html`<article class="caldav-account-item"
    >${summary}${buildCalendarList(account, calendars)
    }${/* Wie beim Google-Picker (#1060): die Standard-Zuweisung waehlt auch das Ziel neuer Termine. */
      calendars.length ? hintLine(t('settings.sync.defaultAssigneesRoutingHint')) : nothing
    }${calendars.length ? hintLine(t('settings.sync.ruleRemindersHint')) : nothing
    }<div class="caldav-account-actions"
      ><button type="button" class="btn btn--ghost btn--sm" @click=${readAgain}>${t('settings.caldavRefreshCalendars')}</button>${isAdmin(user)
        ? html`<button type="button" class="btn btn--ghost btn--sm" @click=${edit}>${t('common.edit')}</button
          ><button type="button" class="btn btn--danger-outline btn--sm" @click=${disconnect}>${t('common.delete')}</button>`
        : nothing
    }</div
  ></article>`);
  return card;
}

function unreachableCard(account: Account, err: unknown): HTMLElement {
  const [card] = elementsOf(html`<div class="caldav-account-item"
    >${createStatusSummary({
      title: account.name,
      status: t('settings.notConnected'),
      details: [lastSyncDetail(account.lastSync)],
      tone: 'warning',
    })}${createInlineError(loadErrorSentence(err) ?? t('common.errorGeneric'))}</div>`);
  return card;
}

/**
 * The number of the latest load per list (#3625). Saving, syncing and reading the
 * remote server all reload the list, and two of them can overlap: the load that
 * started last draws, an earlier one stops at its next answer and draws nothing,
 * neither cards nor a failure. Counted per list element, so that a late reload of
 * a sheet already left takes nothing from the one that is open.
 */
const latestLoad = new WeakMap<HTMLElement, number>();

export async function loadCalDAVAccounts(container: HTMLElement, user: User) {
  const listEl = container.querySelector<HTMLElement>('#caldav-accounts');
  if (!listEl) return;
  const load = (latestLoad.get(listEl) ?? 0) + 1;
  latestLoad.set(listEl, load);
  const overtaken = () => latestLoad.get(listEl) !== load;
  listEl.replaceChildren();

  const reload = () => loadCalDAVAccounts(container, user);

  let accounts: Account[];
  try {
    const res = await api.get('/calendar/caldav/accounts');
    accounts = res.data || [];
  } catch (err) {
    if (overtaken()) return;
    listEl.appendChild(createRetryState({
      message: loadErrorSentence(err) ?? t('settings.caldavConnectionFailed'),
      onRetry: reload,
    }));
    return;
  }

  if (overtaken()) return;

  if (accounts.length === 0) {
    draw(listEl, hintLine(t('settings.caldavEmptyState')), 'beforeend');
    return;
  }

  for (const account of accounts) {
    let calendars: Calendar[];
    try {
      const res = await api.get(`/calendar/caldav/accounts/${account.id}/calendars`);
      calendars = res.data || [];
    } catch (err) {
      if (overtaken()) return;
      listEl.appendChild(unreachableCard(account, err));
      continue;
    }
    if (overtaken()) return;
    // Outside the try: a card that cannot be drawn is no account that does not answer.
    listEl.appendChild(renderAccountCard(account, calendars, reload, user, () => openAccountDialog(container, user, account)));
  }
}

/** `password_required` stands in `errorCode`, the other known cases of the route in `reason`. */
const accountErrorSentence = (err: unknown) => ((err as ApiError)?.data?.errorCode === 'password_required'
  ? t('settings.caldavErrorPasswordRequired')
  : connectErrorSentence(err));

/**
 * The dialog that adds an account to the list in `container`, or changes `account` (#3531).
 * The saved password never comes back from the server: its field stays empty, and empty keeps it.
 */
export function openAccountDialog(container: HTMLElement, user: User, account: Account | null = null) {
  const isEdit = Boolean(account);
  openModal({
    title: isEdit ? t('settings.caldavEditAccount') : t('settings.caldavAddAccount'),
    initialFocus: dialogInitialFocus(isEdit),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, html`
      <form id="caldav-add-form" novalidate autocomplete="off">
        ${/* DER DIALOG SPRICHT DENSELBEN DIALEKT (R19, B7): Zeilen im Traeger,
             Etikett links, Feld rechts, Hinweis unter der Zeile - die Form
             der iOS-Kontoanlage. Jede Zeile ist die Fehlergruppe ihres Felds. */ ''}
        <div class="form-rows">${[
          formRowTemplate({
            label: t('settings.caldavNameLabel'), labelFor: 'caldav-name', labelExtra: foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="text" id="caldav-name" required
                 placeholder="${t('settings.caldavNamePlaceholder')}" maxlength="100"
                 ${fieldDefault(account?.name ?? '')}>`,
          }),
          formRowTemplate({
            label: t('settings.caldavUrlLabel'), labelFor: 'caldav-url', labelExtra: foreign(REQUIRED_MARK), field: true,
            description: t('settings.caldavUrlHint'), descriptionId: 'caldav-url-hint',
            control: html`<input class="form-input" type="url" id="caldav-url" required aria-describedby="caldav-url-hint"
                 placeholder="${t('settings.caldavUrlPlaceholder')}"
                 ${fieldDefault(account?.caldavUrl ?? '')}>`,
          }),
          formRowTemplate({
            label: t('settings.caldavUsernameLabel'), labelFor: 'caldav-username', labelExtra: foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="text" id="caldav-username" required autocomplete="off"
                 ${fieldDefault(account?.username ?? '')}>`,
          }),
          formRowTemplate({
            label: t('settings.caldavPasswordLabel'), labelFor: 'caldav-password',
            labelExtra: isEdit ? nothing : foreign(REQUIRED_MARK), field: true,
            description: t('settings.caldavPasswordHint'), descriptionId: 'caldav-password-hint',
            control: html`<input class="form-input" type="password" id="caldav-password" ?required=${!isEdit} maxlength="4096" autocomplete="new-password"
                 aria-describedby="${isEdit ? 'caldav-password-keep ' : ''}caldav-password-hint">`,
            extra: isEdit ? html`<small class="form-hint" id="caldav-password-keep">${t('settings.caldavPasswordKeepHint')}</small>` : nothing,
          }),
        ]}</div>
        <div id="caldav-add-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="caldav-add-cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>
    `),
    onSave: (panel) => {
      const form = panel.querySelector('#caldav-add-form');
      const errorEl = panel.querySelector('#caldav-add-error');
      panel.querySelector('#caldav-add-cancel')?.addEventListener('click', () => closeModal());

      form.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        errorEl.hidden = true;

        const name = panel.querySelector('#caldav-name').value.trim();
        const caldavUrl = panel.querySelector('#caldav-url').value.trim();
        const username = panel.querySelector('#caldav-username').value.trim();
        const password = panel.querySelector('#caldav-password').value;

        if (!name || !caldavUrl || !username || (!isEdit && !password)) {
          errorEl.textContent = t('common.requiredFields');
          errorEl.hidden = false;
          return;
        }

        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const modalContext = captureModalContext();
        try {
          const fields = { name, caldavUrl, username, password };
          if (account) await api.put(`/calendar/caldav/accounts/${account.id}`, fields);
          else await api.post('/calendar/caldav/accounts', fields);
          closeModal({ force: true, context: modalContext });
          showToast(isEdit ? t('settings.caldavAccountUpdated') : t('settings.caldavAccountAdded'), 'success');
          await reloadAfterSave(() => loadCalDAVAccounts(container, user));
          refocusAfterRender();
        } catch (err) {
          errorEl.textContent = accountErrorSentence(err);
          errorEl.hidden = false;
        }
      });
    },
  });
}
