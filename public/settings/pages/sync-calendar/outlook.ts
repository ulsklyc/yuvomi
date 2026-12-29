/**
 * Module: the Outlook card of the calendar synchronisation sheet (phase 4, R2)
 * Purpose: Microsoft Graph, One-Way-Push Yuvomi -> Outlook: a card per account, its calendars, the
 *          target and the person of the automatic push.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/components.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { createDisclosure, createInlineError, createSettingRow, createStatusSummary } from '/settings/components.ts';
import { loadFamilyUsers } from '/settings/family-users.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence, errorSentenceWithDetail, loadErrorSentence } from '/utils/friendly-error.ts';
import {
  calendarListId, calendarSwitched, colorDot, enabledOfTotal, hintLine, isAdmin, lastSyncDetail, providerCard, redrawSheet, savesAtOnce, type ApiError, type User,
} from './common.ts';

type Account = {
  id: number;
  name: string;
  email?: string | null;
  needsReauth?: boolean;
  lastSync?: string | null;
  lastError?: string | null;
  autoSyncCalendarId?: string | null;
  ownerUserId?: number | null;
};

type Calendar = {
  calendarId: string;
  calendarName: string;
  calendarColor?: string | null;
  canEdit: boolean;
  enabled: boolean;
};

type OutlookStatus = {
  configured?: boolean;
  accounts?: Account[];
};

export const OUTLOOK_PROVIDER_ID = 'sync-provider-outlook';

/** The reason of a refused sign-in, as Google's card has its own. */
const OUTLOOK_REAUTH_REASON = 'outlook_reauth_required';

function calendarList(account: Account, calendars: Calendar[], user: User): HTMLElement {
  const locked = !isAdmin(user);
  const switchCalendar = (cal: Calendar) => savesAtOnce(async (enabled) => {
    await api.patch(`/calendar/outlook/accounts/${account.id}/calendars`, { calendarId: cal.calendarId, enabled });
    calendarSwitched(enabled);
  });
  const [list] = elementsOf(html`<div class="caldav-calendars-list">${calendars.map((cal) => html`<label class="caldav-calendar-item"
    ><input type="checkbox" class="caldav-calendar-checkbox" .checked=${Boolean(cal.enabled)} ?disabled=${locked} @change=${switchCalendar(cal)}
    >${colorDot(cal.calendarColor)}<span class="caldav-calendar-name">${cal.calendarName || cal.calendarId}</span
  ></label>`)}</div>`);

  return createDisclosure({
    id: calendarListId('outlook'),
    summary: enabledOfTotal(calendars),
    expanded: false,
    content: list,
  });
}

/**
 * Auto-Sync-Steuerung eines Outlook-Kontos: ein Zielkalender (beschreibbar,
 * Empfehlung: dedizierter „Yuvomi"-Kalender) + die Person, deren sichtbare
 * Termine automatisch gepusht werden. Beides admin-only, Partial-Update via
 * PUT /calendar/outlook/accounts/:id.
 */
function autoSyncControls(account: Account, calendars: Calendar[]): Markup {
  /** The handler of a select that saves at once; a failure brings the last saved choice back. */
  const saves = (saved: string, payload: (value: string) => Record<string, unknown>) => {
    let last = saved;
    return async (event: Event) => {
      const select = event.currentTarget as HTMLSelectElement;
      const { value } = select;
      select.disabled = true;
      try {
        await api.put(`/calendar/outlook/accounts/${account.id}`, payload(value));
        last = value;
        showToast(t('settings.ics.updatedToast'), 'success');
      } catch (err) {
        select.value = last;
        showToast(errorSentence(err), 'danger');
      } finally {
        select.disabled = false;
      }
    };
  };

  // Zielkalender (nur beschreibbare)
  const [target] = elementsOf(html`<select class="form-input" @change=${saves(account.autoSyncCalendarId || '', (value) => ({ autoSyncCalendarId: value || null }))}
    ><option value="">${t('settings.outlookAutoSyncOff')}</option>${calendars.filter((cal) => cal.canEdit).map((cal) => html`<option value="${cal.calendarId}" .selected=${cal.calendarId === account.autoSyncCalendarId}>${cal.calendarName}</option>`)
  }</select>`);

  // Owner (bestimmt „für mich sichtbare Termine")
  const [owner] = elementsOf(html`<select class="form-input" @change=${saves(account.ownerUserId ? String(account.ownerUserId) : '', (value) => ({ ownerUserId: value ? Number(value) : null }))}
    ><option value="">${t('settings.outlookOwnerNone')}</option></select>`);
  loadFamilyUsers(account.ownerUserId).then((users) => {
    draw(owner, html`${users.map((person) => html`<option value="${person.id}" .selected=${Number(account.ownerUserId) === person.id}>${person.display_name}</option>`)}`, 'beforeend');
  });

  // Zielkalender und Besitzer als Zeilen der Gruppe, der Hinweis als ihr Fuss
  // (R19, ein Dialekt) - vorher zwei Auswahlen unter ihren Etiketten.
  return html`<div
    ><div class="row-carrier settings-group"
      >${createSettingRow({ label: t('settings.outlookAutoSyncCalendar'), control: target })
      }${createSettingRow({ label: t('settings.outlookOwner'), control: owner })}</div
    ><p class="form-hint settings-group__footer">${t('settings.outlookAutoSyncHint')}</p
  ></div>`;
}

function accountCard(account: Account, refresh: () => Promise<boolean>, user: User): HTMLElement {
  const admin = isAdmin(user);

  const sync = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await api.post('/calendar/outlook/sync');
      showToast(t('settings.syncSuccess', { provider: 'Outlook' }), 'success');
      await reloadAfterSave(() => refresh());
    } catch (err) {
      showToast(errorSentenceWithDetail(err, 'settings.connectionFailedDetail'), 'danger');
      button.disabled = false;
    }
  };

  const readAgain = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await api.get(`/calendar/outlook/accounts/${account.id}/calendars?refresh=true`);
      showToast(t('settings.calendarsRefreshed'), 'success');
      await refresh();
    } catch (err) {
      if ((err as ApiError)?.data?.reason === OUTLOOK_REAUTH_REASON) {
        // The stored state has changed: the sheet drawn again says so at the top and on the card (#4115).
        showToast(t('settings.outlookReauthRequired'), 'danger');
        await refresh().catch(() => { button.disabled = false; });
        return;
      }
      showToast(errorSentenceWithDetail(err, 'settings.connectionFailedDetail'), 'danger');
      button.disabled = false;
    }
  };

  const disconnect = async () => {
    const confirmed = await confirmModal(
      t('settings.disconnectAccountConfirmTitle', { name: account.name }),
      {
        detail: t('settings.outlookDisconnectConfirm'),
        confirmLabel: t('common.delete'),
        danger: true,
      },
    );
    if (!confirmed) return;
    try {
      await api.delete(`/calendar/outlook/accounts/${account.id}`);
      showToast(t('settings.disconnectedToast', { provider: 'Outlook' }), 'default');
      if (await refresh()) refocusAfterRender();
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    }
  };

  const details = [lastSyncDetail(account.lastSync)];
  if (account.email) details.push(account.email);
  if (account.lastError) details.push(account.lastError);

  const [syncBtn] = elementsOf(html`<button type="button" class="btn btn--secondary btn--sm" ?disabled=${!admin} @click=${sync}>${t('settings.syncNow')}</button>`);
  const connected = account.lastSync ? t('settings.connected') : t('settings.notConnected');
  const tone = account.lastSync ? 'success' : 'neutral';

  const [card] = elementsOf(html`<article class="caldav-account-item"
    >${createStatusSummary({
      title: account.name,
      status: account.needsReauth ? t('settings.outlookReauthRequired') : connected,
      details,
      action: syncBtn,
      tone: account.needsReauth ? 'warning' : tone,
    })}${admin
      ? html`<div class="caldav-account-actions"
        ><button type="button" class="btn btn--ghost btn--sm" @click=${readAgain}>${t('settings.caldavRefreshCalendars')}</button>${account.needsReauth
          ? html`<a class="btn btn--primary btn--sm" href="/api/v1/calendar/outlook/auth">${t('settings.outlookReconnect')}</a>`
          : nothing
        }<button type="button" class="btn btn--danger-outline btn--sm" @click=${disconnect}>${t('common.delete')}</button></div>`
      : nothing
  }</article>`);

  // The card stands before its calendars are there: Outlook may take its time, and the account
  // must stay removable when it does not answer.
  (async () => {
    try {
      const { data } = await api.get(`/calendar/outlook/accounts/${account.id}/calendars`);
      const calendars = data || [];
      draw(card, html`${admin ? autoSyncControls(account, calendars) : nothing}${calendarList(account, calendars, user)}`, 'beforeend');
    } catch (err) {
      card.appendChild(createInlineError(loadErrorSentence(err) ?? t('common.errorGeneric')));
    }
  })();

  return card;
}

export function outlookProvider(status: OutlookStatus | null | undefined, user: User): HTMLElement {
  const accounts = status?.accounts || [];

  const connect = (): Markup => {
    if (isAdmin(user)) {
      return html`<div class="settings-sync-actions"
        ><a class="${accounts.length ? 'btn btn--secondary' : 'btn btn--primary'}" href="/api/v1/calendar/outlook/auth">${t('settings.outlookConnect')}</a></div>`;
    }
    return accounts.length === 0 ? hintLine(t('settings.outlookOnlyAdmin')) : nothing;
  };

  const body = status?.configured
    ? html`${accounts.length === 0
      ? html`<p class="settings-sync-info__status">${t('settings.notConnected')}</p>`
      : html`<div class="settings-sync-accounts">${accounts.map((account) => accountCard(account, redrawSheet, user))}</div>`
    }${connect()}`
    : hintLine(t('settings.notConfigured'));

  return providerCard(
    { id: OUTLOOK_PROVIDER_ID, name: t('settings.outlookCalendar') },
    html`${hintLine(t('settings.outlookPushHint'))}${body}`,
  );
}
