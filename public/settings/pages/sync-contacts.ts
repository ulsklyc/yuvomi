import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateTimeText } from '/utils/date-format.ts';
import { esc, REQUIRED_MARK } from '/utils/html.ts';
import { emptyHintEl } from '/utils/empty-state.ts';
import {
  captureModalContext,
  closeModal,
  confirmModal,
  openModal,
  validateAll,
  wireBlurValidation, refocusAfterRender, dialogInitialFocus } from '/components/modal.js';
import {
  createDisclosure,
  createInlineError,
  createRetryState,
  createStatusSummary,
} from '/settings/components.ts';
import { withBusy } from '/utils/tactile.js';
import { formRowHtml, formRowsHtml } from '/utils/form-row.ts';

/** Das Pflichtzeichen hinter einem Etikett - Markup, kein Text (aria-hidden). */
import { renderSkeletonList } from '/utils/skeleton.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence, errorSentenceWithDetail } from '/utils/friendly-error.ts';
import type { SettingsRenderParams, SettingsUser } from '/settings/registry.ts';

type ApiError = {
  data?: { errorCode?: string; reason?: string; detail?: string } | null;
};

type CardDAVAccount = {
  id: number;
  name: string;
  cardavUrl?: string | null;
  username?: string | null;
  lastSync?: string | null;
  lastError?: string | null;
};

type CardDAVAddressbook = {
  id: number;
  url: string;
  name: string | null;
  enabled?: number | boolean | null;
  lastError?: string | null;
};

function formatSyncTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return dateTimeText(date);
}

function lastSyncDetail(value: string | null | undefined): string {
  const formatted = formatSyncTime(value);
  return formatted
    ? t('settings.lastSyncValue', { value: formatted })
    : t('settings.neverSynced');
}

function enabledAddressbookCount(addressbooks: CardDAVAddressbook[]): number {
  return addressbooks.filter((ab) => ab.enabled).length;
}

function showToast(message: string, tone = 'default') {
  window.yuvomi?.showToast(message, tone);
}

/**
 * Übersetzt eine Server-Fehlerantwort. Der Server liefert einen stabilen
 * `errorCode`; `err.message` ist nur eine englische Entwickler-Notiz -
 * unübersetzt angezeigt wäre sie in 26 von 27 Locales ein Fremdkörper (#1909).
 *
 * @param {Error & { data?: { errorCode?: string, reason?: string } }} err
 * @param {string} [fallbackKey] - der allgemeine Satz dieser Stelle
 * @returns {string} übersetzte, anzeigbare Meldung
 */
function errorMessage(err: unknown, fallbackKey = 'common.errorGeneric') {
  // Die Pruefung gegen das Schema (#2810) antwortet vor der Route, ohne
  // `errorCode`, mit `reason: 'validation'` - derselbe Fall wie `validation`
  // unten, also derselbe Satz.
  const code = (err as ApiError)?.data?.errorCode ?? ((err as ApiError)?.data?.reason === 'validation' ? 'validation' : undefined);
  /** @type {Record<string, string>} */
  const KEYS: Record<string, string> = {
    account_duplicate: 'settings.cardavErrorDuplicate',
    account_not_found: 'settings.cardavErrorAccountNotFound',
    addressbook_not_found: 'settings.cardavErrorAddressbookNotFound',
    password_required: 'settings.cardavErrorPasswordRequired',
    internal: 'common.errorGeneric',
    invalid_id: 'common.errorGeneric',
    // Die Feldpruefung des Servers (#1909): das Formular haelt Pflicht und
    // Laenge selbst (required, maxlength), hierher kommt nur ein Aufruf, der
    // daran vorbeigeht.
    validation: 'common.invalidInput',
  };
  // Nur eigene Schluessel: ein `errorCode` wie `constructor` fand sonst eine
  // Funktion des Prototyps und gab sie an t() weiter.
  if (typeof code === 'string' && Object.hasOwn(KEYS, code)) return t(KEYS[code]);
  return errorSentence(err, fallbackKey);
}

/**
 * Meldung einer Aktion, die den CardDAV-Server fragt: `connection_failed` traegt
 * seine Antwort, und die braucht der Admin, um den Fehler zu finden.
 */
function remoteErrorMessage(err: unknown, fallbackKey?: string) {
  if ((err as ApiError)?.data?.errorCode !== 'connection_failed') return errorMessage(err, fallbackKey);
  return errorSentenceWithDetail(err, 'settings.connectionFailedDetail', fallbackKey);
}

function renderPage(container: HTMLElement, user: SettingsUser | null | undefined) {
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <!-- Kein eigener Sektionstitel: der Seitenkopf sagt bereits „Kontakt-Sync",
         eine zweite Überschrift für die einzige Sektion ist reine Wiederholung.
         aria-label hält die Sektion für Screenreader trotzdem benannt. -->
    <section class="settings-section" aria-label="${t('settings.cardavTitle')}">
      <div class="settings-card">
        <p class="settings-card-description">${t('settings.cardavDescription')}</p>
        <div id="cardav-accounts" class="settings-sync-accounts"></div>
        ${user?.role === 'admin' ? `
          <div class="settings-form-actions">
            <button type="button" class="btn btn--primary" id="cardav-add-account-btn">
              ${t('settings.cardavAddAccount')}
            </button>
          </div>
        ` : ''}
      </div>
    </section>
  `);
}

let addressbookListSeq = 0;

function buildAddressbookList(addressbooks: CardDAVAddressbook[], onToggle: ((count: number, total: number) => void) | null | undefined, { open = false, accountId = null }: { open?: boolean; accountId?: number | null } = {}) {
  // Die URL nur dort zeigen, wo sie unterscheidet: bei fehlendem oder
  // doppeltem Namen. Sonst ist sie Lärm in einer Liste, die eine einzige
  // Frage beantworten soll - welches Adressbuch wird synchronisiert.
  const nameCounts = new Map();
  for (const ab of addressbooks) {
    const key = (ab.name || '').trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  const list = document.createElement('div');
  list.className = 'caldav-calendars-list';
  for (const ab of addressbooks) {
    const label = document.createElement('label');
    label.className = 'caldav-calendar-item';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'cardav-addressbook-checkbox';
    checkbox.checked = Boolean(ab.enabled);

    const name = document.createElement('span');
    name.className = 'caldav-calendar-name';
    name.textContent = ab.name || ab.url;
    name.title = ab.name ? `${ab.name}\n${ab.url}` : ab.url;

    const ambiguous = !ab.name || (nameCounts.get(ab.name.trim().toLowerCase()) ?? 0) > 1;
    if (ambiguous && ab.url) {
      const source = document.createElement('span');
      source.className = 'caldav-calendar-source';
      source.textContent = ab.url;
      name.appendChild(source);
    }

    // Der Fehler steht an der Zeile, die ihn verursacht hat. Vorher nannte die
    // Kontokarte einen Adressbuchnamen als Fließtext, den man in der Liste
    // selbst suchen musste - und der dort nicht zwingend so heißt.
    if (ab.lastError) {
      label.classList.add('caldav-calendar-item--failed');
      const note = document.createElement('span');
      note.className = 'caldav-calendar-error';
      note.textContent = ab.lastError;
      name.appendChild(note);
    }

    label.append(checkbox, name);
    list.appendChild(label);

    checkbox.addEventListener('change', async () => {
      const enabled = checkbox.checked;
      await withBusy(checkbox, async () => {
        try {
          await api.put(`/contacts/cardav/addressbooks/${ab.id}`, { enabled });
          ab.enabled = enabled ? 1 : 0;
          syncLabel();
          onToggle?.(enabledAddressbookCount(addressbooks), addressbooks.length);
          showToast(
            enabled ? t('settings.addressbookEnabled') : t('settings.addressbookDisabled'),
            'success',
          );
        } catch (err) {
          checkbox.checked = !enabled;
          showToast(errorMessage(err), 'danger');
        }
      });
    });
  }

  // Genau eine Zahl auf dem Bildschirm: „1 von 2 Adressbüchern". Vorher standen
  // aktivierte und vorhandene Anzahl 20px auseinander und meinten Verschiedenes.
  const labelEl = document.createElement('span');
  const syncLabel = () => {
    labelEl.textContent = t('settings.addressbooksEnabledOfTotal', {
      enabled: enabledAddressbookCount(addressbooks),
      total: addressbooks.length,
      count: addressbooks.length,
    });
  };
  syncLabel();

  // Sammelschalter: bei sechs Adressbüchern waren das sechs Klicks mit sechs
  // Toasts. Ab zwei Einträgen erscheint eine Zeile, die alle auf einmal setzt -
  // ein Request-Bündel, ein Toast.
  const panel = document.createElement('div');
  if (addressbooks.length > 1 && accountId) {
    const bulk = document.createElement('div');
    bulk.className = 'caldav-bulk-actions';

    const makeBulkBtn = (labelKey: string, enable: boolean) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--ghost btn--sm';
      btn.textContent = t(labelKey);
      btn.addEventListener('click', () => withBusy(btn, async () => {
        const targets = addressbooks.filter((ab) => Boolean(ab.enabled) !== enable);
        if (targets.length === 0) return;
        const results = await Promise.allSettled(targets.map((ab) => (
          api.put(`/contacts/cardav/addressbooks/${ab.id}`, { enabled: enable })
            .then(() => { ab.enabled = enable ? 1 : 0; })
        )));
        // Checkboxen an den tatsächlichen Stand anpassen, nicht an die Absicht:
        // scheitert ein Request, bleibt genau diese eine Zeile stehen.
        for (const [i, ab] of addressbooks.entries()) {
          const box = list.querySelectorAll<HTMLInputElement>('.cardav-addressbook-checkbox')[i];
          if (box) box.checked = Boolean(ab.enabled);
        }
        syncLabel();
        onToggle?.(enabledAddressbookCount(addressbooks), addressbooks.length);
        const failed = results.filter((r) => r.status === 'rejected');
        if (failed.length) {
          showToast(errorMessage(failed[0].reason), 'danger');
        } else {
          showToast(
            enable ? t('settings.allAddressbooksEnabled') : t('settings.allAddressbooksDisabled'),
            'success',
          );
        }
      }, { loadingClass: 'btn--loading' }));
      return btn;
    };

    bulk.append(
      makeBulkBtn('settings.enableAll', true),
      makeBulkBtn('settings.disableAll', false),
    );
    panel.appendChild(bulk);
  }
  panel.appendChild(list);

  // Geteilte Aufklapp-Komponente statt rohem <details>: gleiche Geste, gleicher
  // Chevron und gleiche ARIA-Verdrahtung wie in der Settings-Navigation.
  return createDisclosure({
    id: `cardav-addressbooks-${++addressbookListSeq}`,
    summary: labelEl,
    expanded: open,
    content: panel,
  });
}

function renderAccount(container: HTMLElement, account: CardDAVAccount, addressbooks: CardDAVAddressbook[], refresh: () => Promise<void>, user: SettingsUser | null | undefined) {
  const card = document.createElement('article');
  card.className = 'caldav-account-item';

  const enabledCount = enabledAddressbookCount(addressbooks);

  // Gleiche Grammatik wie Kalender-Sync: Status = Verbindungszustand,
  // Zähler und URL als Details, primäre Aktion im action-Slot.
  const syncBtn = document.createElement('button');
  syncBtn.type = 'button';
  // Wichtigste Aktion der Karte: akzentuiert umrandet und im Kopf-Slot. KEIN
  // btn--primary - die Seite hat bereits genau einen gefüllten CTA („Konto
  // hinzufügen"), ein zweiter je Karte würde mit ihm konkurrieren.
  syncBtn.className = 'btn btn--secondary btn--sm';
  syncBtn.textContent = t('settings.syncNow');
  syncBtn.addEventListener('click', () => {
    // Inaktiv über aria-disabled statt disabled: der Button bleibt in der
    // Tab-Ordnung, der Klick wird hier verworfen.
    if (syncBtn.getAttribute('aria-disabled') === 'true') return;
    return withBusy(syncBtn, async () => {
      try {
        await api.post(`/contacts/cardav/accounts/${account.id}/sync`);
        showToast(t('settings.cardavSyncSuccess'), 'success');
        await reloadAfterSave(() => refresh());
      } catch (err) {
        showToast(remoteErrorMessage(err, 'settings.cardavSyncFailed'), 'danger');
      }
    }, { loadingClass: 'btn--loading' });
  });

  const details = [lastSyncDetail(account.lastSync)];
  // Die URL ist Nachschlage-Information, kein Status: ans Ende, nicht an den Anfang.
  if (account.cardavUrl) details.push(account.cardavUrl);

  // Ein Teilfehler des letzten Laufs schlägt den Erfolgszustand: „zuletzt
  // synchronisiert" zu melden, während ein Adressbuch scheiterte, war der Kern
  // von #534 - der Fehler stand nur im Server-Log.
  const statusText = (count: number) => {
    if (count === 0) return t('settings.noAddressbookEnabled');
    if (account.lastError) return t('settings.syncPartiallyFailed');
    return account.lastSync ? t('settings.connected') : t('settings.notSyncedYet');
  };
  // Ein Serverfehler und „noch nichts angehakt" sind nicht gleich dringend.
  // Beides amber zu färben macht die Seite zur Warnwand und lehrt, Amber zu
  // ignorieren - „kein Adressbuch aktiviert" ist der erwartete Zwischenzustand
  // einer frischen Einrichtung, kein Problem.
  const toneFor = (count: number) => {
    if (account.lastError) return 'danger';
    if (count === 0) return 'neutral';
    return account.lastSync ? 'success' : 'neutral';
  };

  const summary = createStatusSummary({
    title: account.name,
    status: statusText(enabledCount),
    details,
    action: syncBtn,
    tone: toneFor(enabledCount),
  });
  card.appendChild(summary);

  const statusEl = summary.querySelector('.settings-status-summary__status');

  // Der Konto-Fehler nur, wenn ihn keine Adressbuch-Zeile trägt - sonst stünde
  // dieselbe Meldung zweimal auf dem Bildschirm. Er bleibt für Fälle, die kein
  // einzelnes Adressbuch betreffen (falsches Passwort, Server nicht erreichbar).
  // Platz: direkt hinter der Statuszeile, die er erklärt - nicht unter dem
  // Sync-Button, wo der Blick erst zurückspringen müsste.
  const rowCarriesError = addressbooks.some((ab) => ab.lastError);
  if (account.lastError && !rowCarriesError) {
    const inlineError = createInlineError(
      t('settings.syncErrorDetail', { error: account.lastError }),
    );
    if (statusEl) statusEl.insertAdjacentElement('afterend', inlineError);
    else summary.appendChild(inlineError);
  }

  statusEl?.setAttribute('aria-live', 'polite');
  // Der Grund für die Sperre steht sichtbar in der Statuszeile - der Button
  // verweist darauf, statt ihn in einem title zu verstecken.
  if (statusEl) {
    if (!statusEl.id) statusEl.id = `cardav-status-${account.id}`;
    syncBtn.setAttribute('aria-describedby', statusEl.id);
  }

  // Ohne aktiviertes Adressbuch gibt es nichts zu synchronisieren. Der Button
  // würde sonst Erfolg für einen Nicht-Vorgang melden - die teuerste Form von
  // Fehlinformation, weil der Nutzer den Fehler danach überall sucht, nur
  // nicht bei der Checkbox in der zugeklappten Liste.
  const setSyncEnabled = (count: number) => {
    syncBtn.setAttribute('aria-disabled', String(count === 0));
  };
  setSyncEnabled(enabledCount);

  card.appendChild(buildAddressbookList(addressbooks, (count: number) => {
    if (statusEl) statusEl.textContent = statusText(count);
    setSyncEnabled(count);
    const tone = toneFor(count);
    for (const name of ['danger', 'warning', 'success', 'neutral']) {
      summary.classList.toggle(`settings-status-summary--${name}`, tone === name);
    }
    // Bei einem Fehler ist die Liste die Antwort, nicht das Versteck: die Regel
    // öffnete bisher für den harmlosen Fall und schloss für den dringenden.
  }, {
    open: enabledCount === 0 || addressbooks.some((ab) => ab.lastError),
    accountId: account.id,
  }));

  const actions = document.createElement('div');
  actions.className = 'caldav-account-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  // Wartungsaktion, kein Alltagsweg: leiser als Bearbeiten.
  refreshBtn.className = 'btn btn--ghost btn--sm';
  refreshBtn.textContent = t('settings.cardavRefreshAddressbooks');
  refreshBtn.addEventListener('click', () => withBusy(refreshBtn, async () => {
    try {
      await api.post(`/contacts/cardav/accounts/${account.id}/addressbooks/refresh`);
      showToast(t('settings.addressbooksRefreshed'), 'success');
      await reloadAfterSave(() => refresh());
    } catch (err) {
      showToast(remoteErrorMessage(err), 'danger');
    }
  }, { loadingClass: 'btn--loading' }));
  actions.appendChild(refreshBtn);

  // Bearbeiten statt Löschen-und-neu-Anlegen: ein rotiertes Passwort darf die
  // Adressbuch-Auswahl nicht kosten.
  if (user?.role === 'admin') {
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn--ghost btn--sm';
    editBtn.textContent = t('common.edit');
    editBtn.addEventListener('click', () => openAccountModal(account, refresh));
    actions.appendChild(editBtn);
  }

  const deleteBtn = buildDisconnectButton(account, refresh, user);
  if (deleteBtn) actions.appendChild(deleteBtn);

  card.appendChild(actions);
  container.appendChild(card);
}

/**
 * „Trennen" - nur für Admins. Wird auch von der Fehlerkarte verwendet: ein Konto,
 * dessen Adressbücher nicht geladen werden können, muss entfernbar bleiben.
 */
function buildDisconnectButton(account: CardDAVAccount, refresh: () => Promise<void>, user: SettingsUser | null | undefined): HTMLButtonElement | null {
  if (user?.role !== 'admin') return null;
  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'btn btn--danger-outline btn--sm';
  deleteBtn.textContent = t('settings.disconnect');
  deleteBtn.addEventListener('click', async () => {
    // Die Frage nennt das Konto, die Erklärung nennt die Folge - sonst ist bei
    // mehreren Konten nicht erkennbar, welches gerade getrennt wird.
    const confirmed = await confirmModal(
      t('settings.disconnectAccountConfirmTitle', { name: account.name }),
      {
        detail: t('settings.deleteCardDAVAccountConfirm'),
        confirmLabel: t('settings.disconnect'),
        danger: true,
      },
    );
    if (!confirmed) return;
    await withBusy(deleteBtn, async () => {
      try {
        await api.delete(`/contacts/cardav/accounts/${account.id}`);
        showToast(t('settings.cardavAccountDeleted'), 'success');
        await refresh();
      } catch (err) {
        showToast(errorMessage(err), 'danger');
      }
    }, { loadingClass: 'btn--loading' });
  });
  return deleteBtn;
}

/**
 * Karte für ein Konto, dessen Adressbücher nicht abrufbar sind. Zeigt den Fehler
 * und lässt zwei Auswege offen: erneut versuchen oder das Konto trennen.
 */
function buildUnreachableAccount(account: CardDAVAccount, err: unknown, reload: () => Promise<void>, user: SettingsUser | null | undefined): HTMLElement {
  const wrapper = document.createElement('article');
  wrapper.className = 'caldav-account-item';
  wrapper.appendChild(createStatusSummary({
    title: account.name,
    status: t('settings.notReachable'),
    details: account.cardavUrl
      ? [account.cardavUrl, lastSyncDetail(account.lastSync)]
      : [lastSyncDetail(account.lastSync)],
    tone: 'warning',
  }));
  wrapper.appendChild(createInlineError(remoteErrorMessage(err)));

  const actions = document.createElement('div');
  actions.className = 'caldav-account-actions';

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'btn btn--secondary btn--sm';
  retryBtn.textContent = t('common.retry');
  retryBtn.addEventListener('click', () => withBusy(retryBtn, reload, { loadingClass: 'btn--loading' }));
  actions.appendChild(retryBtn);

  const deleteBtn = buildDisconnectButton(account, reload, user);
  if (deleteBtn) actions.appendChild(deleteBtn);

  wrapper.appendChild(actions);
  return wrapper;
}

async function loadAccounts(container: HTMLElement, user: SettingsUser | null | undefined) {
  const listEl = container.querySelector<HTMLElement>('#cardav-accounts');
  if (!listEl) return;
  listEl.replaceChildren();
  listEl.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 1, lines: 3 }));

  const reload = () => loadAccounts(container, user);

  let accounts;
  try {
    const res = await api.get('/contacts/cardav/accounts');
    accounts = res.data || [];
  } catch (err) {
    listEl.replaceChildren();
    listEl.appendChild(createRetryState({
      message: errorMessage(err, 'settings.cardavConnectionFailed'),
      onRetry: reload,
    }));
    return;
  }

  if (accounts.length === 0) {
    listEl.replaceChildren();
    listEl.appendChild(emptyHintEl(t('settings.cardavEmptyState')));
    return;
  }

  // Adressbücher aller Konten parallel holen: ein fehlschlagendes Konto darf die
  // übrigen weder verzögern noch verhindern.
  const loaded = await Promise.all(accounts.map(async (account: CardDAVAccount) => {
    try {
      const abRes = await api.get(`/contacts/cardav/accounts/${account.id}/addressbooks`);
      return { account, addressbooks: abRes.data || [] };
    } catch (err) {
      return { account, error: err };
    }
  }));

  listEl.replaceChildren();
  for (const { account, addressbooks, error } of loaded) {
    if (error) {
      listEl.appendChild(buildUnreachableAccount(account, error, reload, user));
      continue;
    }
    renderAccount(listEl, account, addressbooks, reload, user);
  }
  // Die Karten tragen Lucide-Platzhalter (Disclosure-Chevron) und entstehen bei
  // jedem Reload neu - createIcons muss deshalb hier laufen, nicht nur in render().
  window.lucide?.createIcons({ el: listEl });
}

/**
 * Kontoformular für Anlegen und Bearbeiten. Beim Bearbeiten ist das Passwortfeld
 * leer und optional - leer lassen heißt „bestehendes behalten"; die Adressbuch-
 * Auswahl bleibt in jedem Fall erhalten.
 *
 * Passwortfeld: autocomplete="new-password". Gefragt ist ein bestehendes
 * Passwort für einen FREMDEN Server - "current-password" bietet das
 * Yuvomi-Passwort an, und "off" ignorieren viele Browser an Passwortfeldern
 * (MDN). "new-password" ist der Hinweis, der kein gespeichertes Passwort
 * einfüllt; dass der Manager eines vorschlägt, ist der kleinere Schaden.
 *
 * @param {Object|null} account - null = neues Konto
 * @param {() => Promise<void>} onDone
 */
function openAccountModal(account: CardDAVAccount | null, onDone: () => Promise<void>) {
  const isEdit = Boolean(account);
  openModal({
    title: isEdit ? t('settings.cardavEditAccount') : t('settings.cardavAddAccount'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'sm',
    content: `
      <form id="cardav-account-form" novalidate autocomplete="off">
        ${/* DER DIALOG SPRICHT DENSELBEN DIALEKT (R19, B7): Zeilen im Traeger
             wie die iOS-Kontoanlage; jede Zeile ist die Fehlergruppe ihres Felds. */ ''}
        ${formRowsHtml([
          formRowHtml({
            label: t('settings.cardavNameLabel'), labelFor: 'cardav-name', labelExtra: REQUIRED_MARK, field: true,
            control: `<input class="form-input" type="text" id="cardav-name" required
                 placeholder="${t('settings.cardavNamePlaceholder')}" maxlength="100"
                 value="${esc(account?.name ?? '')}" />`,
          }),
          formRowHtml({
            label: t('settings.cardavUrlLabel'), labelFor: 'cardav-url', labelExtra: REQUIRED_MARK, field: true,
            description: t('settings.cardavUrlHint'), descriptionId: 'cardav-url-hint',
            control: `<input class="form-input" type="url" id="cardav-url" required maxlength="500" aria-describedby="cardav-url-hint"
                 placeholder="${t('settings.cardavUrlPlaceholder')}"
                 value="${esc(account?.cardavUrl ?? '')}" />`,
          }),
          formRowHtml({
            label: t('settings.cardavUsernameLabel'), labelFor: 'cardav-username', labelExtra: REQUIRED_MARK, field: true,
            control: `<input class="form-input" type="text" id="cardav-username" required maxlength="200" autocomplete="off"
                 value="${esc(account?.username ?? '')}" />`,
          }),
          // aria-describedby verbindet die Hinweise mit dem Feld. Ohne die
          // Verknuepfung hoert ein Screenreader nur "Password, edit text,
          // blank" - der Satz "leer lassen behaelt das Passwort" fehlte ihm.
          formRowHtml({
            label: t('settings.cardavPasswordLabel'), labelFor: 'cardav-password',
            labelExtra: isEdit ? '' : REQUIRED_MARK, field: true,
            control: `<input class="form-input" type="password" id="cardav-password" ${isEdit ? '' : 'required'}
                 maxlength="4096" autocomplete="new-password"
                 aria-describedby="${isEdit ? 'cardav-password-keep ' : ''}cardav-password-hint" />`,
            extra: `${isEdit ? `<small class="form-hint" id="cardav-password-keep">${t('settings.cardavPasswordKeepHint')}</small>` : ''}`
              + `<small class="form-hint" id="cardav-password-hint">${t('settings.cardavPasswordHint')}</small>`,
          }),
        ])}
        <!-- Die Vertrauensaussage gilt dem ganzen Formular, nicht dem Passwortfeld:
             am Fuß gelesen, nicht als dritter Hinweis unter einem leeren Feld. -->
        <p class="form-hint settings-form-note">${t('settings.cardavCredentialsTrustHint')}</p>
        <div id="cardav-account-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="cardav-account-cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>
    `,
    onSave: (panel) => {
      const form = panel.querySelector('#cardav-account-form');
      const errorEl = panel.querySelector('#cardav-account-error');
      // Ohne force: Abbrechen läuft durch dieselbe Dirty-Guard wie Escape.
      // Sonst verwirft derselbe Dialog über zwei Ausgänge unterschiedlich -
      // und der Anlass zum Bearbeiten ist meist ein frisch getipptes Passwort.
      panel.querySelector('#cardav-account-cancel')?.addEventListener('click', () => closeModal());

      // Feldbezogene Validierung statt Sammelbanner: markiert das fehlende
      // Feld, verknüpft die Meldung per aria-describedby und setzt den Fokus
      // auf das erste ungültige Feld.
      wireBlurValidation(form);

      form.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        errorEl.hidden = true;

        if (!validateAll(form)) return;

        const payload = {
          name: panel.querySelector('#cardav-name').value.trim(),
          cardavUrl: panel.querySelector('#cardav-url').value.trim(),
          username: panel.querySelector('#cardav-username').value.trim(),
          password: panel.querySelector('#cardav-password').value,
        };

        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const modalContext = captureModalContext();
        try {
          if (isEdit) {
            await api.put(`/contacts/cardav/accounts/${account!.id}`, payload);
          } else {
            await api.post('/contacts/cardav/accounts', payload);
          }
          closeModal({ force: true, context: modalContext });
          showToast(
            isEdit ? t('settings.cardavAccountUpdated') : t('settings.cardavAccountAdded'),
            'success',
          );
          await onDone();
          refocusAfterRender();
        } catch (err) {
          errorEl.textContent = remoteErrorMessage(err);
          errorEl.hidden = false;
        }
      });
    },
  });
}

function bindAddButton(container: HTMLElement, user: SettingsUser | null | undefined) {
  const addBtn = container.querySelector('#cardav-add-account-btn');
  if (!addBtn) return;
  addBtn.addEventListener('click', () => {
    openAccountModal(null, () => loadAccounts(container, user));
  });
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  renderPage(container, user);
  bindAddButton(container, user);
  await loadAccounts(container, user);
  window.lucide?.createIcons({ el: container });
}

// #1997: der Konto-Dialog, bis in seinen Speichern-Weg.
export const __test = { openAccountModal, errorMessage };
