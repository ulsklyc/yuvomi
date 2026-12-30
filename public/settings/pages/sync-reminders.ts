import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { dateTimeText } from '/utils/date-format.ts';
import {
  createInlineError,
  createRetryState,
  createSettingRow,
  createStatusSummary,
} from '/settings/components.ts';
import { withBusy } from '/utils/tactile.ts';
import { errorSentence, errorSentenceWithDetail, loadErrorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { buildAssigneeMenu } from '/settings/assignee-menu.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

type CaldavAccount = {
  id: number;
  name: string;
  caldavUrl: string | null;
  lastSync: string | null;
  /** How the reminder run ended; the account itself carries the outcome of the calendar run. */
  lastErrorReason?: string | null;
  lastErrorParams?: unknown;
  /** Why nothing is known about the last run: the request for it failed (#4083). */
  outcomeError?: unknown;
};

type ReminderList = {
  listUrl: string;
  listName: string;
  targetModule: string;
  enabled: boolean;
  defaultAssigneeUserIds?: number[] | null;
  writable?: boolean | null;
  waitingUploads?: number;
};

function formatSyncTime(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return dateTimeText(date);
}

function lastSyncDetail(value: string | null | undefined) {
  const formatted = formatSyncTime(value);
  return formatted
    ? t('settings.lastSyncValue', { value: formatted })
    : t('settings.neverSynced');
}

function enabledReminderListCount(lists: ReminderList[]) {
  return lists.filter((list) => list.enabled).length;
}

/**
 * Zeigt das Konto auf iCloud?
 *
 * Apple hat die Erinnerungen-App mit iOS 13 / macOS 10.15 aus CalDAV genommen:
 * ihre Listen liegen seither in einem eigenen Speicher, den kein CalDAV-Client
 * sieht. iCloud liefert über CalDAV nur noch VTODO-Sammlungen aus der Zeit davor
 * - meist genau eine verwaiste Liste, die in der Erinnerungen-App gar nicht mehr
 * auftaucht (#677). Ohne Hinweis liest sich das wie ein kaputter Abgleich, denn
 * die Kalender desselben Kontos kommen vollständig an.
 */
function isICloudAccount(url: string | null | undefined) {
  const raw = String(url || '').trim();
  if (!raw) return false;
  let host;
  try {
    host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === 'icloud.com' || host.endsWith('.icloud.com');
}

function renderPage(container: HTMLElement) {
  draw(container, html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.pageSyncReminders')}</h2>
      <div class="settings-card">
        <p class="settings-card-description">${t('settings.caldavRemindersHint')}</p>
        <div class="settings-form-actions">
          <button type="button" class="btn btn--primary" id="reminders-sync-btn">
            ${t('settings.caldavSyncReminders')}
          </button>
        </div>
        <div id="reminders-accounts" class="settings-sync-accounts"></div>
      </div>
    </section>
  `);
}

type ListPatch = { enabled?: boolean; targetModule?: string; defaultAssigneeUserIds?: number[] };

/** Schreibt eine Eigenschaft der Liste; jede Stelle der Zeile speichert fuer sich. */
function patchList(account: CaldavAccount, list: ReminderList, change: ListPatch) {
  return api.patch(`/calendar/caldav/accounts/${account.id}/reminder-lists`, { listUrl: list.listUrl, ...change });
}

/**
 * Die Standard-Personen einer Liste (#1221): wer eine neu eingelesene Aufgabe
 * aus ihr bekommt. Derselbe Knopf wie in der Kalenderzeile (assignee-menu.js),
 * jeder Haken speichert sofort. Nur fuer eine Liste, die auf Aufgaben zeigt -
 * ein Einkaufseintrag hat keine Person; der Knopf geht mit der Modulwahl.
 */
function buildListAssigneeMenu(account: CaldavAccount, list: ReminderList, host: HTMLElement) {
  const trigger = buildAssigneeMenu({
    currentIds: list.defaultAssigneeUserIds ?? [],
    host,
    triggerClass: 'form-input caldav-reminder-assignees',
    save: async (ids) => {
      await patchList(account, list, { defaultAssigneeUserIds: ids });
      list.defaultAssigneeUserIds = ids;
    },
    onSaved: () => showToast(t('settings.reminderMapUpdated'), 'success'),
    onError: (err) => showToast(errorSentence(err), 'danger'),
  });
  trigger.hidden = list.targetModule !== 'tasks';
  return trigger;
}

function buildReminderRow(account: CaldavAccount, list: ReminderList) {
  const chooseModule = async () => {
    const previous = list.targetModule;
    select.disabled = true;
    try {
      const saved = await patchList(account, list, { targetModule: select.value });
      list.targetModule = select.value;
      assignees.hidden = list.targetModule !== 'tasks';
      // Eintraege des alten Moduls bleiben, gleichen aber nicht mehr ab (#3111).
      showToast(t(saved?.data?.released > 0 ? 'settings.reminderMapReleased' : 'settings.reminderMapUpdated'), 'success');
    } catch (err) {
      select.value = previous ?? 'tasks';
      showToast(errorSentence(err), 'danger');
    } finally {
      select.disabled = false;
    }
  };

  const switchList = async () => {
    const enabled = toggle.checked;
    await withBusy(toggle, async () => {
      try {
        await patchList(account, list, { enabled, targetModule: select.value });
        list.enabled = enabled;
        showToast(
          enabled ? t('settings.reminderListEnabled') : t('settings.reminderListDisabled'),
          'success',
        );
      } catch (err) {
        toggle.checked = !enabled;
        showToast(errorSentence(err), 'danger');
      }
    });
  };

  const [toggle] = elementsOf(html`<input type="checkbox" class="caldav-reminder-checkbox" .checked=${Boolean(list.enabled)} @change=${switchList}>`) as HTMLInputElement[];
  // Vergibt dem Schalter seine id, auf die sich der Hinweis unten bezieht.
  const row = createSettingRow({ label: list.listName, control: toggle });

  // Nur lesbar geteilt (#1840): die Liste wird gelesen, aber nicht als Ziel
  // neuer Aufgaben angeboten; was schon auf den Upload hierher wartet, nennt
  // die Zeile mit der Zahl.
  const readOnlyNote = list.writable === false
    ? (list.waitingUploads! > 0
      ? t('settings.reminderListReadOnlyWaiting', { count: list.waitingUploads! })
      : t('settings.reminderListReadOnly'))
    : '';
  const noteId = `${toggle.id}-read-only`;
  if (readOnlyNote) toggle.setAttribute('aria-describedby', noteId);

  const [select] = elementsOf(html`<select class="form-input caldav-reminder-module" @change=${chooseModule}
    ><option value="tasks" .selected=${list.targetModule === 'tasks'}>${t('settings.caldavReminderMapTasks')}</option
    ><option value="shopping" .selected=${list.targetModule === 'shopping'}>${t('settings.caldavReminderMapShopping')}</option
  ></select>`) as HTMLSelectElement[];
  // Das Menue legt seine Flaeche selbst in die Zeile, vor die Bedienelemente.
  const [wrapper] = elementsOf(html`<div class="caldav-reminder-item"></div>`);
  const assignees = buildListAssigneeMenu(account, list, wrapper);
  draw(wrapper, html`${row}${select}${assignees}${readOnlyNote
    ? html`<p class="caldav-calendar-source caldav-reminder-note" id="${noteId}">${readOnlyNote}</p>`
    : nothing}`, 'beforeend');
  return wrapper;
}

function accountCard(account: CaldavAccount, reminderLists: ReminderList[], refresh: () => Promise<void>): HTMLElement {
  // listAccounts() liefert camelCase (caldavUrl/lastSync), nicht die Roh-Spalten.
  const details: string[] = [];
  if (account.caldavUrl) details.push(account.caldavUrl);
  details.push(t('settings.enabledReminderListCount', {
    count: enabledReminderListCount(reminderLists),
  }));
  details.push(lastSyncDetail(account.lastSync));

  const readAgain = async (event: Event) => {
    // `currentTarget` is gone after the first await.
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await api.get(`/calendar/caldav/accounts/${account.id}/reminder-lists?refresh=true`);
      showToast(t('settings.reminderListsRefreshed'), 'success');
      await refresh();
    } catch (err) {
      showToast(errorSentenceWithDetail(err, 'settings.connectionFailedDetail'), 'danger');
      button.disabled = false;
    }
  };

  const unknown = account.outcomeError !== undefined;
  const summary = createStatusSummary({
    title: account.name,
    status: unknown ? t('settings.diagnosticsUnknown')
      : account.lastErrorReason ? t('settings.syncPartiallyFailed')
        : account.lastSync ? t('settings.connected') : t('settings.notConnected'),
    details,
    tone: unknown ? 'warning' : account.lastErrorReason ? 'danger' : account.lastSync ? 'success' : 'neutral',
  });
  if (unknown) {
    summary.querySelector('.settings-status-summary__status')?.after(createInlineError(
      loadErrorSentence(account.outcomeError) ?? t('settings.loadError'),
    ));
  } else if (account.lastErrorReason) {
    summary.querySelector('.settings-status-summary__status')?.after(createInlineError(
      errorSentence({ data: { reason: account.lastErrorReason, params: account.lastErrorParams } }, 'settings.reminderSyncFailed'),
    ));
  }

  const [card] = elementsOf(html`<article class="caldav-account-item"
    >${summary}${isICloudAccount(account.caldavUrl)
      ? html`<p class="settings-card-description caldav-reminder-note">${t('settings.caldavRemindersAppleNote')}</p>`
      : nothing
    }<div class="caldav-calendars-list"
      >${reminderLists.length === 0
        ? html`<p class="settings-card-description">${t('settings.caldavRemindersEmpty')}</p>`
        : reminderLists.map((list) => buildReminderRow(account, list))
    }</div
    ><div class="caldav-account-actions"
      ><button type="button" class="btn btn--secondary btn--sm" @click=${readAgain}>${t('settings.caldavRefreshReminders')}</button></div
  ></article>`);
  return card;
}

/** Die Karte eines Kontos, dessen Listen nicht zu lesen sind. */
function unreachableCard(account: CaldavAccount, err: unknown): HTMLElement {
  // Der erste Abruf eines Kontos fragt den CalDAV-Server selbst nach seinen
  // Listen (getReminderLists, #617): eine Absage ist dann seine Antwort,
  // wie beim Aktualisieren-Knopf (#1909).
  const [card] = elementsOf(html`<div class="caldav-account-item"
    >${createStatusSummary({
      title: account.name,
      status: t('settings.notConnected'),
      details: [lastSyncDetail(account.lastSync)],
      tone: 'warning',
    })}${createInlineError(errorSentenceWithDetail(err, 'settings.connectionFailedDetail'))
  }</div>`);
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

async function loadAccounts(container: HTMLElement) {
  const listEl = container.querySelector<HTMLElement>('#reminders-accounts');
  if (!listEl) return;
  const load = (latestLoad.get(listEl) ?? 0) + 1;
  latestLoad.set(listEl, load);
  const overtaken = () => latestLoad.get(listEl) !== load;
  listEl.replaceChildren();

  const reload = () => loadAccounts(container);

  let accounts: CaldavAccount[];
  try {
    const res = await api.get('/calendar/caldav/accounts');
    accounts = res.data || [];
  } catch (err) {
    if (overtaken()) return;
    listEl.append(createRetryState({
      message: loadErrorSentence(err) ?? t('settings.caldavConnectionFailed'),
      onRetry: reload,
    }));
    return;
  }

  if (overtaken()) return;

  if (accounts.length === 0) {
    draw(listEl, html`<p class="form-hint">${t('settings.caldavEmptyState')}</p>`, 'beforeend');
    return;
  }

  // `/caldav/accounts` tells how the calendar run ended; this page shows its own (#3530).
  // Without an answer the cards say that it is unknown, neither a failure nor a clean run (#4083).
  let outcomes: CaldavAccount[] = [];
  let outcomeError: unknown;
  try {
    outcomes = (await api.get('/calendar/caldav/reminders/status')).data?.accounts ?? [];
  } catch (err) {
    outcomeError = err ?? new Error('no answer');
  }
  if (overtaken()) return;
  for (const account of accounts) {
    const outcome = outcomes.find(({ id }) => id === account.id);
    account.lastErrorReason = outcome?.lastErrorReason ?? null;
    account.lastErrorParams = outcome?.lastErrorParams;
    account.outcomeError = outcomeError;
  }

  for (const account of accounts) {
    let reminderLists: ReminderList[];
    try {
      const remindersRes = await api.get(`/calendar/caldav/accounts/${account.id}/reminder-lists`);
      reminderLists = remindersRes.data || [];
    } catch (err) {
      if (overtaken()) return;
      listEl.append(unreachableCard(account, err));
      continue;
    }
    if (overtaken()) return;
    listEl.append(accountCard(account, reminderLists, reload));
  }
}

function bindSyncButton(container: HTMLElement) {
  const syncBtn = container.querySelector<HTMLButtonElement>('#reminders-sync-btn');
  if (!syncBtn) return;
  syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true;
    try {
      const res = await api.post('/calendar/caldav/reminders/sync');
      // The run answers 200 even when an account failed (#3530); the card says which and why.
      const failedAccounts: { id: number; name: string; reason: string; params?: unknown }[] = res.data?.failedAccounts ?? [];
      // One account named, and the account itself got changed while this run waited for
      // it (#4136): say so, instead of the sentence of the place, which here would read as
      // "the sync failed" with neither cause nor next step for a change just saved as correct.
      if (failedAccounts.length === 1 && failedAccounts[0].reason === 'caldav_account_changed_during_sync') {
        showToast(errorSentence({ data: failedAccounts[0] }, 'settings.reminderSyncFailed'), 'danger');
      } else if (failedAccounts.length) showToast(t('settings.reminderSyncFailed'), 'danger');
      else showToast(t('settings.reminderSyncSuccess'), 'success');
      await reloadAfterSave(() => loadAccounts(container));
    } catch (err) {
      showToast(errorSentence(err, 'settings.reminderSyncFailed'), 'danger');
    } finally {
      syncBtn.disabled = false;
    }
  });
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  void user;
  renderPage(container);
  bindSyncButton(container);
  await loadAccounts(container);
}
