import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateTimeText } from '/utils/date-format.ts';
import {
  createInlineError,
  createRetryState,
  createSettingRow,
  createStatusSummary,
} from '/settings/components.ts';
import { withBusy } from '/utils/ux.js';
import { errorSentence, errorSentenceWithDetail, loadErrorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { buildAssigneeMenu } from '/settings/assignee-menu.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

type CaldavAccount = {
  id: number;
  name: string;
  caldavUrl: string | null;
  lastSync: string | null;
  lastError?: string | null;
  lastErrorReason?: string | null;
  lastErrorParams?: unknown;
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

function showToast(message: string, tone = 'default') {
  window.yuvomi?.showToast(message, tone);
}

function renderPage(container: HTMLElement) {
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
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
      await api.patch(`/calendar/caldav/accounts/${account.id}/reminder-lists`, {
        listUrl: list.listUrl,
        defaultAssigneeUserIds: ids,
      });
      list.defaultAssigneeUserIds = ids;
    },
    onSaved: () => showToast(t('settings.reminderMapUpdated'), 'success'),
    onError: (err) => showToast(errorSentence(err), 'danger'),
  });
  trigger.hidden = list.targetModule !== 'tasks';
  return trigger;
}

function buildTargetSelect(account: CaldavAccount, list: ReminderList) {
  const select = document.createElement('select');
  select.className = 'form-input caldav-reminder-module';

  const tasksOption = document.createElement('option');
  tasksOption.value = 'tasks';
  tasksOption.textContent = t('settings.caldavReminderMapTasks');
  tasksOption.selected = list.targetModule === 'tasks';

  const shoppingOption = document.createElement('option');
  shoppingOption.value = 'shopping';
  shoppingOption.textContent = t('settings.caldavReminderMapShopping');
  shoppingOption.selected = list.targetModule === 'shopping';

  select.append(tasksOption, shoppingOption);

  select.addEventListener('change', async () => {
    const previous = list.targetModule;
    select.disabled = true;
    try {
      await api.patch(`/calendar/caldav/accounts/${account.id}/reminder-lists`, {
        listUrl: list.listUrl,
        targetModule: select.value,
      });
      list.targetModule = select.value;
      select.dispatchEvent(new CustomEvent('reminder-module-changed', { bubbles: true }));
      showToast(t('settings.reminderMapUpdated'), 'success');
    } catch (err) {
      select.value = previous ?? 'tasks';
      showToast(errorSentence(err), 'danger');
    } finally {
      select.disabled = false;
    }
  });

  return select;
}

function buildReminderRow(account: CaldavAccount, list: ReminderList) {
  const wrapper = document.createElement('div');
  wrapper.className = 'caldav-reminder-item';

  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.className = 'caldav-reminder-checkbox';
  toggle.checked = Boolean(list.enabled);

  const select = buildTargetSelect(account, list);

  toggle.addEventListener('change', async () => {
    const enabled = toggle.checked;
    await withBusy(toggle, async () => {
      try {
        await api.patch(`/calendar/caldav/accounts/${account.id}/reminder-lists`, {
          listUrl: list.listUrl,
          enabled,
          targetModule: select.value,
        });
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
  });

  // Nur lesbar geteilt (#1840): die Liste wird gelesen, aber nicht als Ziel
  // neuer Aufgaben angeboten; was schon auf den Upload hierher wartet, nennt
  // die Zeile mit der Zahl.
  const readOnlyNote = list.writable === false
    ? (list.waitingUploads! > 0
      ? t('settings.reminderListReadOnlyWaiting', { count: list.waitingUploads! })
      : t('settings.reminderListReadOnly'))
    : '';
  const row = createSettingRow({
    label: list.listName,
    control: toggle,
  });
  const assignees = buildListAssigneeMenu(account, list, wrapper);
  wrapper.addEventListener('reminder-module-changed', () => {
    assignees.hidden = list.targetModule !== 'tasks';
  });
  wrapper.append(row, select, assignees);
  if (readOnlyNote) {
    const note = document.createElement('p');
    note.className = 'caldav-calendar-source caldav-reminder-note';
    note.id = `${toggle.id}-read-only`;
    note.textContent = readOnlyNote;
    toggle.setAttribute('aria-describedby', note.id);
    wrapper.appendChild(note);
  }
  return wrapper;
}

function renderAccount(container: HTMLElement, account: CaldavAccount, reminderLists: ReminderList[], refresh: () => Promise<void>) {
  const card = document.createElement('article');
  card.className = 'caldav-account-item';

  // listAccounts() liefert camelCase (caldavUrl/lastSync), nicht die Roh-Spalten.
  const details: string[] = [];
  if (account.caldavUrl) details.push(account.caldavUrl);
  details.push(t('settings.enabledReminderListCount', {
    count: enabledReminderListCount(reminderLists),
  }));
  details.push(lastSyncDetail(account.lastSync));

  const summary = createStatusSummary({
    title: account.name,
    status: account.lastError ? t('settings.syncPartiallyFailed')
      : (account.lastSync ? t('settings.connected') : t('settings.notConnected')),
    details,
    tone: account.lastError ? 'danger' : (account.lastSync ? 'success' : 'neutral'),
  });
  card.appendChild(summary);
  // Eigene Spalten seit Migration 297 (#3530): der Fehler DIESER Richtung, nicht
  // der des Termin-Sync (sync-calendar.ts) - ein eingeordneter Fall statt des
  // rohen Servertexts (mit Adresse darin), wie bei den Rezeptdiensten.
  if (account.lastError) {
    const statusEl = summary.querySelector('.settings-status-summary__status');
    const message = account.lastErrorReason
      ? errorSentence({ data: { reason: account.lastErrorReason, params: account.lastErrorParams } }, 'common.errorGeneric')
      : t('settings.syncErrorDetail', { error: account.lastError });
    const inlineError = createInlineError(message);
    if (statusEl) statusEl.insertAdjacentElement('afterend', inlineError);
    else card.appendChild(inlineError);
  }

  if (isICloudAccount(account.caldavUrl)) {
    const note = document.createElement('p');
    note.className = 'settings-card-description caldav-reminder-note';
    note.textContent = t('settings.caldavRemindersAppleNote');
    card.appendChild(note);
  }

  const list = document.createElement('div');
  list.className = 'caldav-calendars-list';
  if (reminderLists.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'settings-card-description';
    empty.textContent = t('settings.caldavRemindersEmpty');
    list.appendChild(empty);
  } else {
    for (const reminderList of reminderLists) {
      list.appendChild(buildReminderRow(account, reminderList));
    }
  }
  card.appendChild(list);

  const actions = document.createElement('div');
  actions.className = 'caldav-account-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'btn btn--secondary btn--sm';
  refreshBtn.textContent = t('settings.caldavRefreshReminders');
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    try {
      await api.get(`/calendar/caldav/accounts/${account.id}/reminder-lists?refresh=true`);
      showToast(t('settings.reminderListsRefreshed'), 'success');
      await refresh();
    } catch (err) {
      showToast(errorSentenceWithDetail(err, 'settings.connectionFailedDetail'), 'danger');
      refreshBtn.disabled = false;
    }
  });
  actions.appendChild(refreshBtn);

  card.appendChild(actions);
  container.appendChild(card);
}

async function loadAccounts(container: HTMLElement) {
  const listEl = container.querySelector<HTMLElement>('#reminders-accounts');
  if (!listEl) return;
  listEl.replaceChildren();

  const reload = () => loadAccounts(container);

  let accounts: CaldavAccount[];
  try {
    const res = await api.get('/calendar/caldav/accounts');
    accounts = res.data || [];
  } catch (err) {
    listEl.appendChild(createRetryState({
      message: loadErrorSentence(err) ?? t('settings.caldavConnectionFailed'),
      onRetry: reload,
    }));
    return;
  }

  // #3530: eigene Spalten seit Migration 297 - der Fehler DIESER Richtung
  // steht nicht mehr an /caldav/accounts (das ist der des Termin-Sync).
  try {
    const statusRes = await api.get('/calendar/caldav/reminders/status');
    const byId = new Map<number, CaldavAccount>(
      (statusRes.data?.accounts || []).map((a: CaldavAccount) => [a.id, a])
    );
    for (const account of accounts) {
      const reminderStatus = byId.get(account.id);
      account.lastError = reminderStatus?.lastError ?? null;
      account.lastErrorReason = reminderStatus?.lastErrorReason ?? null;
      account.lastErrorParams = reminderStatus?.lastErrorParams ?? null;
    }
  } catch {
    // Ohne den Status bleibt lastError leer - besser als der falsche
    // (der des Termin-Sync, siehe oben).
  }

  if (accounts.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'form-hint';
    empty.textContent = t('settings.caldavEmptyState');
    listEl.appendChild(empty);
    return;
  }

  for (const account of accounts) {
    let reminderLists: ReminderList[] = [];
    try {
      const remindersRes = await api.get(`/calendar/caldav/accounts/${account.id}/reminder-lists`);
      reminderLists = remindersRes.data || [];
    } catch (err) {
      const wrapper = document.createElement('div');
      wrapper.className = 'caldav-account-item';
      wrapper.appendChild(createStatusSummary({
        title: account.name,
        status: t('settings.notConnected'),
        details: [lastSyncDetail(account.lastSync)],
        tone: 'warning',
      }));
      // Der erste Abruf eines Kontos fragt den CalDAV-Server selbst nach seinen
      // Listen (getReminderLists, #617): eine Absage ist dann seine Antwort,
      // wie beim Aktualisieren-Knopf (#1909).
      wrapper.appendChild(createInlineError(errorSentenceWithDetail(err, 'settings.connectionFailedDetail')));
      listEl.appendChild(wrapper);
      continue;
    }
    renderAccount(listEl, account, reminderLists, reload);
  }
}

function bindSyncButton(container: HTMLElement) {
  const syncBtn = container.querySelector<HTMLButtonElement>('#reminders-sync-btn');
  if (!syncBtn) return;
  syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true;
    try {
      const res = await api.post('/calendar/caldav/reminders/sync');
      // Ein 2xx heisst noch nicht "alle Konten liefen durch" (#3530) - ein
      // falsches Passwort scheitert bei jedem Lauf, zeigte bisher aber
      // trotzdem den gruenen Toast.
      if (res.data?.failedAccounts?.length) {
        showToast(t('settings.syncPartiallyFailed'), 'danger');
      } else {
        showToast(t('settings.reminderSyncSuccess'), 'success');
      }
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
  window.lucide?.createIcons({ el: container });
}
