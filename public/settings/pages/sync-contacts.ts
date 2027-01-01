import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { dateTimeText } from '/utils/date-format.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { emptyHintEl } from '/utils/empty-state.ts';
import {
  captureModalContext,
  closeModal,
  confirmModal,
  openModal,
  dialogInitialFocus,
} from '/components/modal/index.ts';
import { validateAll, wireBlurValidation } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import {
  createDisclosure,
  createInlineError,
  createRetryState,
  createStatusSummary,
  formRowTemplate,
} from '/settings/components.ts';
import { withBusy } from '/utils/tactile.ts';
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
  writeErrors?: { contactId: number; name: string; reason: string }[];
};

type CardDAVAddressbook = {
  id: number;
  url: string;
  name: string | null;
  enabled?: number | boolean | null;
  writeBack?: number | boolean | null;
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
  draw(container, html`
    ${/* Kein eigener Sektionstitel: der Seitenkopf sagt bereits „Kontakt-Sync",
         eine zweite Überschrift für die einzige Sektion ist reine Wiederholung.
         aria-label hält die Sektion für Screenreader trotzdem benannt. */ ''}
    <section class="settings-section" aria-label="${t('settings.cardavTitle')}">
      <div class="settings-card">
        <p class="settings-card-description">${t('settings.cardavDescription')}</p>
        <div id="cardav-accounts" class="settings-sync-accounts"></div>
        ${user?.role === 'admin' ? html`
          <div class="settings-form-actions">
            <button type="button" class="btn btn--primary" id="cardav-add-account-btn">
              ${t('settings.cardavAddAccount')}
            </button>
          </div>
        ` : nothing}
      </div>
    </section>
  `);
}

let addressbookListSeq = 0;

const nameKey = (ab: CardDAVAddressbook) => (ab.name || '').trim().toLowerCase();

/** Why an edit did not reach the address book (#1760), as the server names it. */
const WRITE_REASONS: Record<string, string> = {
  conflict: 'settings.cardavWriteConflict',
  gone: 'settings.cardavWriteGone',
  ambiguous: 'settings.cardavWriteAmbiguous',
  unsupported: 'settings.cardavWriteUnsupported',
  refused: 'settings.cardavWriteRefused',
  unreachable: 'settings.cardavWriteUnreachable',
};
const WRITE_ERRORS_SHOWN = 5;

/** The switch under an address book: write edits back to it. Usable while the book is synced. */
function writeBackRow(ab: CardDAVAddressbook): Markup {
  const change = async (event: Event) => {
    const checkbox = event.currentTarget as HTMLInputElement;
    const enabled = checkbox.checked;
    if (enabled) {
      // Asked first: it is somebody's address book that gets written.
      const confirmed = await confirmModal(
        t('settings.cardavWriteBackTitle', { name: ab.name || ab.url }),
        { detail: t('settings.cardavWriteBackDetail'), confirmLabel: t('settings.cardavWriteBackConfirm') },
      );
      if (!confirmed) {
        checkbox.checked = false;
        return;
      }
    }
    await withBusy(checkbox, async () => {
      try {
        await api.put(`/contacts/cardav/addressbooks/${ab.id}/write-back`, { enabled });
        ab.writeBack = enabled ? 1 : 0;
        showToast(enabled ? t('settings.cardavWriteBackOn') : t('settings.cardavWriteBackOff'), 'success');
      } catch (err) {
        checkbox.checked = !enabled;
        showToast(errorMessage(err), 'danger');
      }
    });
  };
  return html`<label class="caldav-calendar-item cardav-write-back"
    ><input type="checkbox" class="cardav-write-back-checkbox" data-addressbook="${ab.id}" .checked=${Boolean(ab.writeBack)} ?disabled=${!ab.enabled} @change=${change}
    ><span class="cardav-write-back__label">${t('settings.cardavWriteBack')}</span
  ></label>`;
}

/** Ein Adressbuch der Liste. `ambiguous`: sein Name steht mehrfach da oder fehlt. */
function addressbookRow(ab: CardDAVAddressbook, ambiguous: boolean, onChange: (event: Event) => void): Markup {
  return html`<label class="${ab.lastError ? 'caldav-calendar-item caldav-calendar-item--failed' : 'caldav-calendar-item'}"
    ><input type="checkbox" class="cardav-addressbook-checkbox" .checked=${Boolean(ab.enabled)} @change=${onChange}
    ><span class="caldav-calendar-name" title="${ab.name ? `${ab.name}\n${ab.url}` : ab.url}"
      >${ab.name || ab.url}${ambiguous && ab.url
        ? html`<span class="caldav-calendar-source">${ab.url}</span>`
        : nothing
      }${/* Der Fehler steht an der Zeile, die ihn verursacht hat. Vorher nannte die
            Kontokarte einen Adressbuchnamen als Fließtext, den man in der Liste
            selbst suchen musste - und der dort nicht zwingend so heißt. */
        ab.lastError ? html`<span class="caldav-calendar-error">${ab.lastError}</span>` : nothing
    }</span
  ></label>`;
}

function buildAddressbookList(addressbooks: CardDAVAddressbook[], onToggle: (count: number) => void, { open }: { open: boolean }) {
  // Die URL nur dort zeigen, wo sie unterscheidet: bei fehlendem oder
  // doppeltem Namen. Sonst ist sie Lärm in einer Liste, die eine einzige
  // Frage beantworten soll - welches Adressbuch wird synchronisiert.
  const nameCounts = new Map<string, number>();
  for (const ab of addressbooks) nameCounts.set(nameKey(ab), (nameCounts.get(nameKey(ab)) ?? 0) + 1);
  const ambiguous = (ab: CardDAVAddressbook) => !ab.name || (nameCounts.get(nameKey(ab)) ?? 0) > 1;

  const switchBook = (ab: CardDAVAddressbook) => async (event: Event) => {
    // `currentTarget` is gone after the first await.
    const checkbox = event.currentTarget as HTMLInputElement;
    const enabled = checkbox.checked;
    await withBusy(checkbox, async () => {
      try {
        await api.put(`/contacts/cardav/addressbooks/${ab.id}`, { enabled });
        ab.enabled = enabled ? 1 : 0;
        changed();
        showToast(
          enabled ? t('settings.addressbookEnabled') : t('settings.addressbookDisabled'),
          'success',
        );
      } catch (err) {
        checkbox.checked = !enabled;
        showToast(errorMessage(err), 'danger');
      }
    });
  };

  const switchAll = (enable: boolean) => (event: Event) => withBusy(event.currentTarget as HTMLButtonElement, async () => {
    const targets = addressbooks.filter((ab) => Boolean(ab.enabled) !== enable);
    if (targets.length === 0) return;
    const results = await Promise.allSettled(targets.map((ab) => (
      api.put(`/contacts/cardav/addressbooks/${ab.id}`, { enabled: enable })
        .then(() => { ab.enabled = enable ? 1 : 0; })
    )));
    // Checkboxen an den tatsächlichen Stand anpassen, nicht an die Absicht:
    // scheitert ein Request, bleibt genau diese eine Zeile stehen.
    const boxes = panel.querySelectorAll<HTMLInputElement>('.cardav-addressbook-checkbox');
    for (const [i, ab] of addressbooks.entries()) boxes[i].checked = Boolean(ab.enabled);
    changed();
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) {
      showToast(errorMessage(failed.reason), 'danger');
    } else {
      showToast(
        enable ? t('settings.allAddressbooksEnabled') : t('settings.allAddressbooksDisabled'),
        'success',
      );
    }
  }, { loadingClass: 'btn--loading' });

  // Genau eine Zahl auf dem Bildschirm: „1 von 2 Adressbüchern". Vorher standen
  // aktivierte und vorhandene Anzahl 20px auseinander und meinten Verschiedenes.
  const countText = () => t('settings.addressbooksEnabledOfTotal', {
    enabled: enabledAddressbookCount(addressbooks),
    total: addressbooks.length,
    count: addressbooks.length,
  });
  const [labelEl] = elementsOf(html`<span>${countText()}</span>`);
  const changed = () => {
    for (const ab of addressbooks) {
      const box = panel.querySelector<HTMLInputElement>(`.cardav-write-back-checkbox[data-addressbook="${ab.id}"]`);
      if (box) box.disabled = !ab.enabled;
    }
    labelEl.textContent = countText();
    onToggle(enabledAddressbookCount(addressbooks));
  };

  // Sammelschalter: bei sechs Adressbüchern waren das sechs Klicks mit sechs
  // Toasts. Ab zwei Einträgen erscheint eine Zeile, die alle auf einmal setzt -
  // ein Request-Bündel, ein Toast.
  const [panel] = elementsOf(html`<div
    >${addressbooks.length > 1
      ? html`<div class="caldav-bulk-actions"
        ><button type="button" class="btn btn--ghost btn--sm" @click=${switchAll(true)}>${t('settings.enableAll')}</button><button type="button"
      class="btn btn--ghost btn--sm" @click=${switchAll(false)}>${t('settings.disableAll')}</button></div>`
      : nothing
    }<div class="caldav-calendars-list">${addressbooks.map((ab) => [addressbookRow(ab, ambiguous(ab), switchBook(ab)), writeBackRow(ab)])}</div
  ></div>`);

  // Geteilte Aufklapp-Komponente statt rohem <details>: gleiche Geste, gleicher
  // Chevron und gleiche ARIA-Verdrahtung wie in der Settings-Navigation.
  return createDisclosure({
    id: `cardav-addressbooks-${++addressbookListSeq}`,
    summary: labelEl,
    expanded: open,
    content: panel,
  });
}

const TONES = ['danger', 'warning', 'success', 'neutral'];

function accountCard(account: CardDAVAccount, addressbooks: CardDAVAddressbook[], refresh: () => Promise<void>, user: SettingsUser | null | undefined): HTMLElement {
  const enabledCount = enabledAddressbookCount(addressbooks);

  const sync = () => {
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
  };

  const readAgain = (event: Event) => withBusy(event.currentTarget as HTMLButtonElement, async () => {
    try {
      await api.post(`/contacts/cardav/accounts/${account.id}/addressbooks/refresh`);
      showToast(t('settings.addressbooksRefreshed'), 'success');
      await reloadAfterSave(() => refresh());
    } catch (err) {
      showToast(remoteErrorMessage(err), 'danger');
    }
  }, { loadingClass: 'btn--loading' });

  // Gleiche Grammatik wie Kalender-Sync: Status = Verbindungszustand,
  // Zähler und URL als Details, primäre Aktion im action-Slot.
  //
  // Wichtigste Aktion der Karte: akzentuiert umrandet und im Kopf-Slot. KEIN
  // btn--primary - die Seite hat bereits genau einen gefüllten CTA („Konto
  // hinzufügen"), ein zweiter je Karte würde mit ihm konkurrieren.
  //
  // Der Grund für die Sperre steht sichtbar in der Statuszeile - der Button
  // verweist darauf, statt ihn in einem title zu verstecken.
  const statusId = `cardav-status-${account.id}`;
  const [syncBtn] = elementsOf(html`<button type="button" class="btn btn--secondary btn--sm" aria-describedby="${statusId}" @click=${sync}>${t('settings.syncNow')}</button>`) as HTMLButtonElement[];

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
    level: 2,
    status: statusText(enabledCount),
    details,
    action: syncBtn,
    tone: toneFor(enabledCount),
  });
  const statusEl = summary.querySelector<HTMLElement>('.settings-status-summary__status')!;
  statusEl.id = statusId;
  statusEl.setAttribute('aria-live', 'polite');

  // Der Konto-Fehler nur, wenn ihn keine Adressbuch-Zeile trägt - sonst stünde
  // dieselbe Meldung zweimal auf dem Bildschirm. Er bleibt für Fälle, die kein
  // einzelnes Adressbuch betreffen (falsches Passwort, Server nicht erreichbar).
  // Platz: direkt hinter der Statuszeile, die er erklärt - nicht unter dem
  // Sync-Button, wo der Blick erst zurückspringen müsste.
  const rowCarriesError = addressbooks.some((ab) => ab.lastError);
  if (account.lastError && !rowCarriesError) {
    statusEl.after(createInlineError(t('settings.syncErrorDetail', { error: account.lastError })));
  }

  // Edits that did not reach the address book, one line per contact (#1760).
  const writeErrors = account.writeErrors ?? [];
  const writeLines = writeErrors.slice(0, WRITE_ERRORS_SHOWN).map((failure) => createInlineError(
    t('settings.cardavWriteFailed', { name: failure.name, reason: t(WRITE_REASONS[failure.reason] ?? 'settings.cardavWriteRefused') }),
  ));
  if (writeErrors.length > WRITE_ERRORS_SHOWN) {
    writeLines.push(createInlineError(t('settings.cardavWriteFailedMore', { count: writeErrors.length - WRITE_ERRORS_SHOWN })));
  }
  statusEl.after(...writeLines);

  // Ohne aktiviertes Adressbuch gibt es nichts zu synchronisieren. Der Button
  // würde sonst Erfolg für einen Nicht-Vorgang melden - die teuerste Form von
  // Fehlinformation, weil der Nutzer den Fehler danach überall sucht, nur
  // nicht bei der Checkbox in der zugeklappten Liste.
  const setSyncEnabled = (count: number) => {
    syncBtn.setAttribute('aria-disabled', String(count === 0));
  };
  setSyncEnabled(enabledCount);

  const follow = (count: number) => {
    statusEl.textContent = statusText(count);
    setSyncEnabled(count);
    const tone = toneFor(count);
    for (const name of TONES) summary.classList.toggle(`settings-status-summary--${name}`, tone === name);
  };

  const [card] = elementsOf(html`<article class="caldav-account-item"
    >${summary}${buildAddressbookList(addressbooks, follow, {
      // Bei einem Fehler ist die Liste die Antwort, nicht das Versteck: die Regel
      // öffnete bisher für den harmlosen Fall und schloss für den dringenden.
      open: enabledCount === 0 || rowCarriesError,
    })}<div class="caldav-account-actions"
      >${/* Wartungsaktion, kein Alltagsweg: leiser als Bearbeiten. */ ''
      }<button type="button" class="btn btn--ghost btn--sm" @click=${readAgain}>${t('settings.cardavRefreshAddressbooks')}</button>${/* Bearbeiten statt Löschen-und-neu-Anlegen: ein rotiertes Passwort darf die
            Adressbuch-Auswahl nicht kosten. */
        user?.role === 'admin'
          ? html`<button type="button" class="btn btn--ghost btn--sm" @click=${() => openAccountModal(account, refresh)}>${t('common.edit')}</button>`
          : nothing
      }${disconnectButton(account, refresh, user)
    }</div
  ></article>`);
  return card;
}

/**
 * „Trennen" - nur für Admins. Wird auch von der Fehlerkarte verwendet: ein Konto,
 * dessen Adressbücher nicht geladen werden können, muss entfernbar bleiben.
 */
function disconnectButton(account: CardDAVAccount, refresh: () => Promise<void>, user: SettingsUser | null | undefined): Markup {
  if (user?.role !== 'admin') return nothing;
  const disconnect = async (event: Event) => {
    // `currentTarget` is gone after the first await.
    const button = event.currentTarget as HTMLButtonElement;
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
    await withBusy(button, async () => {
      try {
        await api.delete(`/contacts/cardav/accounts/${account.id}`);
        showToast(t('settings.cardavAccountDeleted'), 'success');
        await refresh();
      } catch (err) {
        showToast(errorMessage(err), 'danger');
      }
    }, { loadingClass: 'btn--loading' });
  };
  return html`<button type="button" class="btn btn--danger-outline btn--sm" @click=${disconnect}>${t('settings.disconnect')}</button>`;
}

/**
 * Karte für ein Konto, dessen Adressbücher nicht abrufbar sind. Zeigt den Fehler
 * und lässt zwei Auswege offen: erneut versuchen oder das Konto trennen.
 */
function unreachableCard(account: CardDAVAccount, err: unknown, reload: () => Promise<void>, user: SettingsUser | null | undefined): HTMLElement {
  const retry = (event: Event) => withBusy(event.currentTarget as HTMLButtonElement, reload, { loadingClass: 'btn--loading' });
  const [card] = elementsOf(html`<article class="caldav-account-item"
    >${createStatusSummary({
      title: account.name,
      level: 2,
      status: t('settings.notReachable'),
      details: account.cardavUrl
        ? [account.cardavUrl, lastSyncDetail(account.lastSync)]
        : [lastSyncDetail(account.lastSync)],
      tone: 'warning',
    })}${createInlineError(remoteErrorMessage(err))
    }<div class="caldav-account-actions"
      ><button type="button" class="btn btn--secondary btn--sm" @click=${retry}>${t('common.retry')}</button>${disconnectButton(account, reload, user)
    }</div
  ></article>`);
  return card;
}

async function loadAccounts(container: HTMLElement, user: SettingsUser | null | undefined) {
  const listEl = container.querySelector<HTMLElement>('#cardav-accounts');
  if (!listEl) return;
  draw(listEl, html`${foreign(renderSkeletonList({ rows: 1, lines: 3 }))}`);

  const reload = () => loadAccounts(container, user);

  let accounts;
  try {
    const res = await api.get('/contacts/cardav/accounts');
    accounts = res.data || [];
  } catch (err) {
    listEl.replaceChildren(createRetryState({
      message: errorMessage(err, 'settings.cardavConnectionFailed'),
      onRetry: reload,
    }));
    return;
  }

  if (accounts.length === 0) {
    listEl.replaceChildren(emptyHintEl(t('settings.cardavEmptyState')));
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

  listEl.replaceChildren(...loaded.map(({ account, addressbooks, error }) => (error
    ? unreachableCard(account, error, reload, user)
    : accountCard(account, addressbooks, reload, user))));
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
    mount: (body: HTMLElement) => draw(body, html`
      <form id="cardav-account-form" novalidate autocomplete="off">
        ${/* DER DIALOG SPRICHT DENSELBEN DIALEKT (R19, B7): Zeilen im Traeger
             wie die iOS-Kontoanlage; jede Zeile ist die Fehlergruppe ihres Felds. */ ''}
        <div class="form-rows">${[
          formRowTemplate({
            label: t('settings.cardavNameLabel'), labelFor: 'cardav-name', labelExtra: foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="text" id="cardav-name" required
                 placeholder="${t('settings.cardavNamePlaceholder')}" maxlength="100"
                 ${fieldDefault(account?.name ?? '')}>`,
          }),
          formRowTemplate({
            label: t('settings.cardavUrlLabel'), labelFor: 'cardav-url', labelExtra: foreign(REQUIRED_MARK), field: true,
            description: t('settings.cardavUrlHint'), descriptionId: 'cardav-url-hint',
            control: html`<input class="form-input" type="url" id="cardav-url" required maxlength="500" aria-describedby="cardav-url-hint"
                 placeholder="${t('settings.cardavUrlPlaceholder')}"
                 ${fieldDefault(account?.cardavUrl ?? '')}>`,
          }),
          formRowTemplate({
            label: t('settings.cardavUsernameLabel'), labelFor: 'cardav-username', labelExtra: foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="text" id="cardav-username" required maxlength="200" autocomplete="off"
                 ${fieldDefault(account?.username ?? '')}>`,
          }),
          // aria-describedby verbindet die Hinweise mit dem Feld. Ohne die
          // Verknuepfung hoert ein Screenreader nur "Password, edit text,
          // blank" - der Satz "leer lassen behaelt das Passwort" fehlte ihm.
          formRowTemplate({
            label: t('settings.cardavPasswordLabel'), labelFor: 'cardav-password',
            labelExtra: isEdit ? nothing : foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="password" id="cardav-password" ?required=${!isEdit}
                 maxlength="4096" autocomplete="new-password"
                 aria-describedby="${isEdit ? 'cardav-password-keep ' : ''}cardav-password-hint">`,
            extra: html`${isEdit ? html`<small class="form-hint" id="cardav-password-keep">${t('settings.cardavPasswordKeepHint')}</small>` : nothing
              }<small class="form-hint" id="cardav-password-hint">${t('settings.cardavPasswordHint')}</small>`,
          }),
        ]}</div>
        ${/* Die Vertrauensaussage gilt dem ganzen Formular, nicht dem Passwortfeld:
             am Fuß gelesen, nicht als dritter Hinweis unter einem leeren Feld. */ ''}
        <p class="form-hint settings-form-note">${t('settings.cardavCredentialsTrustHint')}</p>
        <div id="cardav-account-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="cardav-account-cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>
    `),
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
}

// #1997: der Konto-Dialog, bis in seinen Speichern-Weg.
export const __test = { openAccountModal, errorMessage };
