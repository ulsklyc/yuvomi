import { html, nothing } from 'lit-html';
import { recipeProviders } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { dateTimeText } from '/utils/date-format.ts';
import { captureModalContext, closeModal, confirmModal, openModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import {
  createRetryState,
  createStatusSummary,
  formRowTemplate,
  settingRowTemplate,
  settingSwitchRowTemplate,
} from '/settings/components.ts';
import { getPreferences, savePreferences, type Preferences } from '/settings/preferences-cache.ts';
import { errorSentence, isAlreadyDeleted, isGone, loadErrorSentence } from '/utils/friendly-error.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { showToast } from '/utils/toast-show.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

type RecipeProviderAccount = {
  id: number;
  provider: string;
  name: string;
  baseUrl: string;
  externalUrl?: string | null;
  enabled: boolean | number;
  lastSync?: string | null;
  lastError?: string | null;
  lastErrorReason?: string | null;
  lastErrorParams?: unknown;
  recipeCount?: number;
};

type ProviderAccountLink = {
  id: number;
  provider: string;
  externalUrl?: string | null;
};

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'];
// Muss zur Serverpruefung in routes/preferences.js passen; der Server kappt
// ohnehin, das `maxlength` erspart dem Nutzer nur die Fehlermeldung.
const MAX_MEAL_TYPE_NAME = 40;

/* Hier steht bewusst das EINGEBAUTE Wort, nicht mealTypeLabel(): dieser Schirm
 * ist der Ort, an dem der Haushaltsname vergeben wird, und er steht direkt
 * daneben im Feld. Beides auf denselben Namen zu setzen zeigte ihn zweimal und
 * verbaerge, was das Feld eigentlich ueberschreibt. */
function builtInMealTypeLabel(mealType: string) {
  return t(`meals.type${mealType[0].toUpperCase()}${mealType.slice(1)}`);
}

// Anzeigename je Provider - Eigenname, keine i18n-Übersetzung (wie
// recipes.sourceMealie/sourceTandoor in jeder Locale unübersetzt bleiben).
function providerLabel(provider: string) {
  return provider === 'tandoor' ? 'Tandoor' : 'Mealie';
}

/* DER SATZ DER APP, NIE DER DES SERVERS (#1909). Bis dahin zeigte jeder
 * gescheiterte Schreibvorgang dieses Blatts `err.message` - den englischen Text
 * des Servers ("Base URL must start with http(s)://") oder den des Browsers.
 * Jetzt nennt der Server den Fall (`reason`, server/routes/recipe-providers.js),
 * und utils/friendly-error.ts haelt den Satz dazu; alles andere bekommt den
 * allgemeinen Satz der Stelle. */
const ACCOUNT_GONE = 'recipe_providers_account_not_found';

/** Loeschen, das ein anderer Admin schon erledigt hat, ist kein Fehler. */
async function deleteAccountUnlessGone(id: number) {
  try {
    await recipeProviders.deleteAccount(id);
  } catch (err) {
    if (!isAlreadyDeleted(err, ACCOUNT_GONE)) throw err;
  }
}

/**
 * Der Satz zum letzten gescheiterten Abgleich eines Kontos (#1909): der Fall
 * steht seit Migration 255 am Konto (`lastErrorReason`, `lastErrorParams`).
 * `lastError` selbst ist der rohe Text des Adapters oder des Netzes, englisch
 * ("Mealie request failed (401)", "getaddrinfo ENOTFOUND mealie"), und kommt
 * nie auf die Karte; ein Konto ohne gespeicherten Fall (aelter als die
 * Migration, oder ein Fehlschlag ohne bekannten Fall) bekommt den allgemeinen
 * Satz, der auf das Server-Log zeigt.
 */
function lastErrorSentence(account: RecipeProviderAccount) {
  return errorSentence(
    { data: { reason: account.lastErrorReason, params: account.lastErrorParams } },
    'settings.recipeProviderErrorSyncUnknown',
  );
}

function formatSyncTime(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return dateTimeText(date);
}

function lastSyncDetail(value: string | null | undefined) {
  const formatted = formatSyncTime(value);
  return formatted ? t('settings.lastSyncValue', { value: formatted }) : t('settings.neverSynced');
}

export async function persistMealTypeSelection(
  inputs: Array<Pick<HTMLInputElement, 'value' | 'checked' | 'disabled'>>,
  checkedMealTypes: string[],
  persistedMealTypes: string[],
  save: () => Promise<unknown>,
): Promise<string[]> {
  inputs.forEach((input) => {
    input.disabled = true;
  });

  try {
    await save();
  } catch (error) {
    inputs.forEach((input) => {
      input.checked = persistedMealTypes.includes(input.value);
    });
    throw error;
  } finally {
    inputs.forEach((input) => {
      input.disabled = false;
    });
  }

  return checkedMealTypes;
}

function renderPage(container: HTMLElement, preferences: Preferences) {
  const visibleMealTypes = Array.isArray(preferences.visible_meal_types)
    ? preferences.visible_meal_types
    : MEAL_TYPES;
  const mealTypeNames = (preferences.meal_type_names && typeof preferences.meal_type_names === 'object')
    ? preferences.meal_type_names
    : {};

  draw(container, html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionMeals')}</h2>
      <!-- EIN FORMULAR-DIALEKT (R19, Critique 2026-10-16): hier stand eine
           Karte mit zwei Kartentiteln, die Schalter ohne Haarlinien und die
           Namen als Felder UNTER ihrem Etikett - ein zweiter Dialekt neben
           den gruppierten Zeilen der anderen Blaetter, und vier Ueberschriften
           uebereinander ("Fuer den Haushalt", "Essensplan", "Sichtbare
           Mahlzeiten", "Eigene Namen"). Jetzt zwei Gruppen in der Form der
           iOS-Einstellungen: Zeilen im Traeger, ein leiser Gruppentitel, der
           Hinweis als Gruppenfuss. -->
      <h3 class="settings-card__title settings-group__title">${t('settings.mealTypesLabel')}</h3>
      <div class="row-carrier settings-group meal-type-toggles" id="meal-type-toggles">
        ${MEAL_TYPES.map((mealType) => settingSwitchRowTemplate({
          label: builtInMealTypeLabel(mealType),
          checked: visibleMealTypes.includes(mealType),
          attrs: { value: mealType },
        }))}
      </div>
      <p class="form-hint settings-group__footer">${t('settings.mealTypesHint')}</p>
      <h3 class="settings-card__title settings-group__title">${t('settings.mealTypeNamesLabel')}</h3>
      <div class="row-carrier settings-group meal-type-names" id="meal-type-names">
        ${MEAL_TYPES.map((mealType) => settingRowTemplate({
          label: builtInMealTypeLabel(mealType),
          labelFor: `meal-name-${mealType}`,
          control: html`<input class="form-input" type="text" id="meal-name-${mealType}"
                     data-meal-name="${mealType}" maxlength="${MAX_MEAL_TYPE_NAME}"
                     ${fieldDefault(mealTypeNames[mealType] ?? '')}
                     placeholder="${builtInMealTypeLabel(mealType)}">`,
        }))}
      </div>
      <p class="form-hint settings-group__footer">${t('settings.mealTypeNamesHint')}</p>
      <p class="form-hint settings-group__footer">${t('settings.kitchenExternalHint')}</p>
    </section>

    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.recipeProvidersTitle')}</h2>
      <div class="settings-card">
        <p class="settings-card-description">${t('settings.recipeProvidersDescription')}</p>
        <div id="recipe-provider-accounts" class="settings-sync-accounts"></div>
        <div class="settings-form-actions">
          <button type="button" class="btn btn--primary" id="recipe-provider-add-account-btn" @click=${() => openProviderAddModal(container)}>
            ${t('settings.recipeProviderAddAccount')}
          </button>
        </div>
      </div>
    </section>
  `);
}

type Refresh = () => Promise<unknown>;

/** Schreibt fuer ein Konto: der Knopf wartet, ein Fehler gibt ihn frei. Gibt es das Konto nicht mehr,
 *  kommt die Liste frisch, statt eine Karte stehen zu lassen, deren Knopf genauso scheitert. */
async function accountAction(event: Event, refresh: Refresh, action: () => Promise<unknown>, failed?: string) {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  try {
    await action();
    await refresh();
  } catch (err) {
    showToast(errorSentence(err, failed), 'danger');
    if (isGone(err)) await refresh();
    else button.disabled = false;
  }
}

/**
 * syncAccount() wirft nie bei einem fehlgeschlagenen Provider-Abruf (Netzwerk/
 * Auth) - der Fehler steckt dann in result.data.failed/error, HTTP bleibt 200.
 * Nur ein echter Request-Fehler (Server down, 500) wirft.
 *
 * Der Toast sagt den Satz der App, nie den Text des Abrufs (#1909): der
 * ist der rohe Fehler des Adapters, englisch. Die Ursache steht nach dem
 * Nachladen gleich darunter an der Karte des Kontos, als Satz ihres
 * Falls (lastErrorSentence).
 */
async function syncProvider(id: number) {
  const res = await recipeProviders.syncAccount(id);
  if (res.data?.failed) showToast(t('settings.recipeProviderSyncFailed'), 'danger');
  else showToast(t('settings.recipeProviderSyncSuccess'), 'success');
}

async function deleteProvider(account: RecipeProviderAccount, refresh: Refresh) {
  // Löschen des Accounts löscht per FK-Kaskade auch alle von ihm gespiegelten
  // Rezepte - der Hinweis nennt das explizit, sonst verschwinden Rezepte
  // scheinbar grundlos aus dem Essensplan.
  const confirmed = await confirmModal(
    t('settings.disconnectAccountConfirmTitle', { name: account.name }),
    {
      detail: t('settings.recipeProviderDeleteAccountConfirm', { count: account.recipeCount ?? 0 }),
      confirmLabel: t('common.delete'),
      danger: true,
    },
  );
  if (!confirmed) return;
  try {
    await deleteAccountUnlessGone(account.id);
    showToast(t('settings.recipeProviderAccountDeleted'), 'success');
    await refresh();
    refocusAfterRender();
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  }
}

function providerCard(account: RecipeProviderAccount, refresh: Refresh): Markup {
  const details = [providerLabel(account.provider), lastSyncDetail(account.lastSync), account.baseUrl];
  if (account.lastError) details.push(t('settings.recipeProviderLastError', { message: lastErrorSentence(account) }));
  const sync = (event: Event) => accountAction(event, refresh, () => syncProvider(account.id), 'settings.recipeProviderSyncFailed');
  const toggle = (event: Event) => accountAction(event, refresh, () => recipeProviders.updateAccount(account.id, { enabled: !account.enabled }));
  const connected = !account.lastError && account.lastSync;

  return html`<article class="caldav-account-item">${createStatusSummary({
    title: account.name,
    status: t(connected ? 'settings.connected' : 'settings.notConnected'),
    details,
    action: elementsOf(html`<button type="button" class="btn btn--secondary btn--sm" @click=${sync}>${t('settings.syncNow')}</button>`)[0],
    tone: account.lastError ? 'danger' : (account.lastSync ? 'success' : 'neutral'),
  })}<div class="caldav-account-actions"
    ><button type="button" class="btn btn--ghost btn--sm" @click=${() => openProviderLinkModal(account, refresh)}>${t('settings.recipeProviderEditLink')}</button
    ><button type="button" class="btn btn--ghost btn--sm" @click=${toggle}>${t(account.enabled ? 'settings.recipeProviderDisable' : 'settings.recipeProviderEnable')}</button
    ><button type="button" class="btn btn--danger-outline btn--sm" @click=${() => deleteProvider(account, refresh)}>${t('common.delete')}</button
  ></div></article>`;
}

/** Eine Zeile der beiden Dialoge (R19, B7): der Hinweis unter ihrem Etikett traegt die Id `<id>-hint`. */
const dialogField = ({ id, label, control, hint = '', required = false, field = true }: {
  id: string; label: string; control: Markup; hint?: string; required?: boolean; field?: boolean;
}): Markup => formRowTemplate({
  label, labelFor: id, labelExtra: required ? foreign(REQUIRED_MARK) : nothing,
  description: hint, descriptionId: `${id}-hint`, control, field,
});

/** Eine Meldung im Dialog, unter seinen Feldern. */
function dialogError(form: HTMLElement, message: string | null) {
  const line = form.querySelector<HTMLElement>('.form-error')!;
  if (message !== null) line.textContent = message;
  line.hidden = message === null;
}

const fieldText = (form: HTMLElement, id: string) => form.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)!.value;

function openProviderLinkModal(account: ProviderAccountLink, refresh: Refresh) {
  openModal({
    title: t('settings.recipeProviderEditLink'),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, html`
      <form id="recipe-provider-link-form" novalidate autocomplete="off" @submit=${(event: Event) => saveProviderLink(event, account.id, refresh)}>
        <div class="form-rows">${dialogField({
          id: 'recipe-provider-link-external-url', label: t('settings.recipeProviderExternalUrlLabel'),
          hint: t('settings.recipeProviderExternalUrlHint', { provider: providerLabel(account.provider) }),
          control: html`<input class="form-input" type="url" id="recipe-provider-link-external-url" aria-describedby="recipe-provider-link-external-url-hint" placeholder="https://cook.example.com" ${fieldDefault(account.externalUrl ?? '')} />`,
        })}</div>
        <div id="recipe-provider-link-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="recipe-provider-link-cancel" @click=${() => closeModal({ force: true })}>${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.save')}</button>
        </div>
      </form>`),
  });
}

async function saveProviderLink(event: Event, id: number, refresh: Refresh) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  dialogError(form, null);
  const external_url = fieldText(form, 'recipe-provider-link-external-url').trim();
  // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
  // Anfrage aufgegangen ist (#1997).
  const modalContext = captureModalContext();
  try {
    await recipeProviders.updateAccount(id, { external_url });
    closeModal({ force: true, context: modalContext });
    showToast(t('settings.recipeProviderAccountUpdated'), 'success');
    await refresh();
    refocusAfterRender();
  } catch (err) {
    // Das Konto gibt es nicht mehr: an seinem Link ist nichts mehr zu
    // aendern. Der Dialog geht zu, der Toast sagt warum, die Liste kommt frisch.
    if (isGone(err)) {
      closeModal({ force: true, context: modalContext });
      showToast(errorSentence(err), 'danger');
      await refresh();
      refocusAfterRender();
      return;
    }
    dialogError(form, errorSentence(err));
  }
}

function renderAccounts(listEl: HTMLElement, accounts: RecipeProviderAccount[], refresh: Refresh) {
  draw(listEl, accounts.length
    ? html`${accounts.map((account) => providerCard(account, refresh))}`
    : html`<p class="form-hint">${t('settings.recipeProvidersEmptyState')}</p>`);
}

async function loadProviderAccounts(container: HTMLElement) {
  const listEl = container.querySelector<HTMLElement>('#recipe-provider-accounts');
  if (!listEl) return;
  listEl.replaceChildren();

  const reload = () => loadProviderAccounts(container);

  let accounts!: RecipeProviderAccount[];
  try {
    // getStatus() statt listAccounts(): liefert dieselben Felder bereits im
    // camelCase-Format, das renderProviderAccount() erwartet, plus recipeCount -
    // listAccounts() (GET /accounts) gibt dagegen die rohen snake_case-DB-Spalten
    // zurück (base_url/last_sync/last_error) und kennt recipeCount gar nicht.
    const res = await recipeProviders.getStatus();
    accounts = res.data || [];
  } catch (err) {
    draw(listEl, html`${createRetryState({
      message: loadErrorSentence(err) ?? t('common.errorGeneric'),
      onRetry: reload,
    })}`);
    return;
  }

  renderAccounts(listEl, accounts, reload);
}

/* Name/URL/externe URL/Token haben dieselbe Form für jeden Provider -
 * nur der Token-Hinweis und der "Öffnen in ..."-Text unterscheiden sich,
 * je nachdem, wo der Nutzer den API-Token erzeugt. */
const tokenHint = (provider: string) => t(provider === 'tandoor' ? 'settings.recipeProviderTokenHintTandoor' : 'settings.recipeProviderTokenHintMealie');
const externalUrlHint = (provider: string) => t('settings.recipeProviderExternalUrlHint', { provider: providerLabel(provider) });

function followProvider(event: Event) {
  const select = event.currentTarget as HTMLSelectElement;
  select.form!.querySelector('#recipe-provider-token-hint')!.textContent = tokenHint(select.value);
  select.form!.querySelector('#recipe-provider-external-url-hint')!.textContent = externalUrlHint(select.value);
}

function openProviderAddModal(container: HTMLElement) {
  openModal({
    title: t('settings.recipeProviderAddAccount'),
    size: 'sm',
    // DER DIALOG SPRICHT DENSELBEN DIALEKT (R19, B7): Zeilen im
    // Traeger, Hinweise unter ihrer Zeile.
    mount: (body: HTMLElement) => draw(body, html`
      <form id="recipe-provider-add-form" novalidate autocomplete="off" @submit=${(event: Event) => addProvider(event, container)}>
        <div class="form-rows">${[
          dialogField({
            id: 'recipe-provider-select', label: t('settings.recipeProviderTypeLabel'), field: false,
            control: html`<select class="form-input" id="recipe-provider-select" @change=${followProvider}>
              <option value="mealie">Mealie</option>
              <option value="tandoor">Tandoor</option>
            </select>`,
          }),
          dialogField({
            id: 'recipe-provider-name', label: t('settings.recipeProviderNameLabel'), required: true,
            control: html`<input class="form-input" type="text" id="recipe-provider-name" required maxlength="100" />`,
          }),
          dialogField({
            id: 'recipe-provider-url', label: t('settings.recipeProviderUrlLabel'), required: true, hint: t('settings.recipeProviderUrlHint'),
            control: html`<input class="form-input" type="url" id="recipe-provider-url" required aria-describedby="recipe-provider-url-hint" placeholder="https://cook.example.com" />`,
          }),
          dialogField({
            id: 'recipe-provider-external-url', label: t('settings.recipeProviderExternalUrlLabel'), hint: externalUrlHint('mealie'),
            control: html`<input class="form-input" type="url" id="recipe-provider-external-url" aria-describedby="recipe-provider-external-url-hint" placeholder="https://cook.example.com" />`,
          }),
          dialogField({
            id: 'recipe-provider-token', label: t('settings.recipeProviderTokenLabel'), required: true, hint: tokenHint('mealie'),
            control: html`<input class="form-input" type="password" id="recipe-provider-token" required autocomplete="new-password" aria-describedby="recipe-provider-token-hint" />`,
          }),
        ]}</div>
        <div id="recipe-provider-add-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="recipe-provider-add-cancel" @click=${() => closeModal({ force: true })}>${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.add')}</button>
        </div>
      </form>`),
  });
}

async function addProvider(event: Event, container: HTMLElement) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  dialogError(form, null);
  const provider = fieldText(form, 'recipe-provider-select');
  const name = fieldText(form, 'recipe-provider-name').trim();
  const base_url = fieldText(form, 'recipe-provider-url').trim();
  const external_url = fieldText(form, 'recipe-provider-external-url').trim();
  const api_token = fieldText(form, 'recipe-provider-token');
  if (!name || !base_url || !api_token) {
    dialogError(form, t('common.requiredFields'));
    return;
  }

  const modalContext = captureModalContext();
  try {
    await recipeProviders.createAccount({ provider, name, base_url, external_url, api_token });
    closeModal({ force: true, context: modalContext });
    showToast(t('settings.recipeProviderAccountAdded'), 'success');
    await loadProviderAccounts(container);
    refocusAfterRender();
  } catch (err) {
    dialogError(form, errorSentence(err));
  }
}

function bindEvents(container: HTMLElement) {
  const mealToggles = container.querySelector<HTMLElement>('#meal-type-toggles');
  const inputs = [...(mealToggles?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  let persistedMealTypes = inputs
    .filter((input) => input.checked)
    .map((input) => input.value);

  mealToggles?.addEventListener('change', async () => {
    if (inputs.some((input) => input.disabled)) return;

    const checkedMealTypes = inputs
      .filter((input) => input.checked)
      .map((checkbox) => checkbox.value);

    if (checkedMealTypes.length === 0) {
      inputs.forEach((input) => {
        input.checked = persistedMealTypes.includes(input.value);
      });
      showToast(t('settings.mealTypesMinOne'), 'danger');
      return;
    }

    try {
      persistedMealTypes = await persistMealTypeSelection(
        inputs,
        checkedMealTypes,
        persistedMealTypes,
        () => savePreferences({ visible_meal_types: checkedMealTypes }),
      );
      showToast(t('settings.mealTypesSaved'), 'success');
    } catch (error) {
      showToast(errorSentence(error), 'danger');
    }
  });

  /* Namen der Slots (#1058).
   *
   * AUF `change`, NICHT AUF `input`: sonst schriebe jeder Tastendruck eine
   * Praeferenz. Der Browser feuert `change` beim Verlassen des Feldes und bei
   * Enter - genau dann, wenn der Name fertig ist.
   *
   * ALLE VIER WERDEN GESENDET, nicht nur das geaenderte: der Server speichert
   * das Objekt als Ganzes, ein Teil-Objekt loeschte die uebrigen Namen. */
  const nameFields = container.querySelector<HTMLElement>('#meal-type-names');
  const nameInputs = [...(nameFields?.querySelectorAll<HTMLInputElement>('[data-meal-name]') ?? [])];
  let persistedNames: Record<string, string> = Object.fromEntries(nameInputs.map((i) => [i.dataset.mealName!, i.value]));

  nameFields?.addEventListener('change', async (event) => {
    const field = (event.target as HTMLInputElement).closest('[data-meal-name]');
    if (!field) return;

    const names: Record<string, string> = Object.fromEntries(nameInputs.map((i) => [i.dataset.mealName!, i.value.trim()]));
    nameInputs.forEach((i) => { i.disabled = true; });
    try {
      await savePreferences({ meal_type_names: names });
      // Der Server trimmt und wirft leere Namen weg - das Feld zeigt danach,
      // was wirklich gespeichert ist, statt der eingetippten Leerzeichen.
      nameInputs.forEach((i) => { i.value = names[i.dataset.mealName!] ?? ''; });
      persistedNames = names;
      showToast(t('settings.mealTypeNamesSaved'), 'success');
    } catch (error) {
      nameInputs.forEach((i) => { i.value = persistedNames[i.dataset.mealName!] ?? ''; });
      showToast(errorSentence(error), 'danger');
    } finally {
      nameInputs.forEach((i) => { i.disabled = false; });
    }
  });
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  void user;
  const preferences = await getPreferences();
  renderPage(container, preferences);
  bindEvents(container);
  await loadProviderAccounts(container);
}
