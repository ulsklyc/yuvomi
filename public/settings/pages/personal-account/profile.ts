/**
 * Module: account sheet, profile card
 * Purpose: picture (upload, crop, Gravatar), name, colour and contact details of the own
 *          account: the card and its events.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/components.ts,
 *          /utils/color-picker.ts, /utils/birth-date.ts, /utils/media-picker.ts, ./common.ts.
 */
import { html, nothing } from 'lit-html';
import { api, auth } from '/api.js';
import { isDateInputValid, parseDateInput, t } from '/i18n.js';
import { reportFieldError, reportFieldErrors } from '/components/form-feedback.ts';
import { settingRowTemplate } from '/settings/components.ts';
import { birthDateControlHtml, wireBirthDateField } from '/utils/birth-date.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { prefersInkText } from '/utils/contrast.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { initials } from '/utils/initials.ts';
import { draw, fieldDefault, foreign, lazyImage, type Markup } from '/utils/lit-draw.ts';
import { mediaPickerBadgeHtml } from '/utils/media-picker.ts';
import { showToast } from '/utils/toast-show.ts';
import type { SettingsUser } from '/settings/registry.ts';
import { clearError, showError, type ApiFailure } from './common.ts';

type ProfileState = { avatarData: string | null };

function avatar(user: SettingsUser | null | undefined) {
  const name = user?.display_name || '';
  const background = user?.avatar_color || 'var(--color-accent)';
  const inkClass = prefersInkText(user?.avatar_color) ? ' settings-avatar--ink' : '';
  return html`
    <div class="settings-avatar settings-avatar--lg${inkClass}" style="background:${background}" title="${name}">
      ${user?.avatar_data ? lazyImage(user.avatar_data, name) : initials(user?.display_name, '?')}
    </div>
  `;
}

/**
 * Gravatar ist ein einmaliger Import, kein Anbieter: der Server holt das Bild
 * zur GESPEICHERTEN Adresse und legt es wie einen Upload in avatar_data ab.
 * Deshalb zaehlt hier die geladene Adresse, nicht das Eingabefeld - was im
 * Feld steht, kennt der Server noch nicht.
 * @param {{ email?: string|null }|null|undefined} user
 * @returns {boolean}
 */
// Dieselbe Regel wie memberEmail() auf dem Server (singleAddress in
// member-email.js): GENAU eine Adresse, kein Trenner, kein zweites @. Eine
// Liste aus CardDAV ("a@x, b@y") steht zwar im Feld, aber der Server weist sie
// als no_email ab - der Knopf soll dann gar nicht erst aktiv sein.
export function hasSavedEmail(user: SettingsUser | null | undefined): user is SettingsUser & { email: string } {
  const raw = typeof user?.email === 'string' ? user!.email!.trim() : '';
  if (!raw || /[,;\s]/.test(raw)) return false;
  const at = raw.indexOf('@');
  return at > 0 && raw.indexOf('@', at + 1) === -1;
}

/**
 * Der Bild-Editor. Den Gravatar-Knopf gibt es nur, wenn der Server ihn
 * anbietet (`gravatarAvailable` aus GET /auth/me: der Betreiber hat
 * GRAVATAR_BASE_URL gesetzt, und das Konto ist ein Haushaltsmitglied). Sonst
 * steht er gar nicht erst da - kein Knopf, der erst nach dem Klick mit 404
 * sagt, dass es ihn nicht gibt.
 * @param {object} user
 * @param {{ gravatarAvailable?: boolean }} [options]
 */
function avatarEditor(user: SettingsUser | null | undefined, { gravatarAvailable = false }: { gravatarAvailable?: boolean } = {}) {
  const gravatarReady = hasSavedEmail(user);
  return html`
    <div class="settings-avatar-editor">
      ${/* EIN BEDIENELEMENT FUER DAS BILD (R24, Baustein `.media-picker` aus
           S3 wie am Geburtstag): die Scheibe IST die Wahl, das Abzeichen sagt
           es. Der Stift daneben oeffnete dieselbe Dateiwahl ein zweites Mal,
           Entfernen und Gravatar waren nackte Symbole - jetzt Text, Entfernen
           nur mit Bild. */ ''}
      <span class="media-picker">
        <button type="button" class="settings-avatar-button" id="profile-avatar-preview" aria-label="${t('settings.profilePictureLabel')}">
          ${avatar(user)}
        </button>
        ${foreign(mediaPickerBadgeHtml())}
      </span>
      <input class="sr-only" type="file" id="profile-avatar-file" accept="image/png,image/jpeg,image/webp" aria-label="${t('settings.profilePictureLabel')}" aria-describedby="profile-error" tabindex="-1">
      <div class="settings-avatar-actions">
        <button type="button" class="btn btn--ghost btn--sm media-picker__remove" id="profile-avatar-remove" ?hidden=${!user?.avatar_data}>${t('settings.profilePictureRemove')}</button>
        ${gravatarAvailable ? html`<button type="button" class="btn btn--secondary btn--sm" id="profile-avatar-gravatar" aria-describedby="profile-gravatar-hint" aria-disabled=${gravatarReady ? nothing : 'true'}>
          <i data-lucide="cloud-download" class="icon-md" aria-hidden="true"></i><span class="btn__label">${t('settings.gravatarUse')}</span>
        </button>` : nothing}
      </div>
    </div>
  `;
}

/**
 * Die Hinweiszeile unter dem Bild-Editor: ohne gespeicherte Adresse nennt sie
 * den Grund, warum der Gravatar-Knopf gesperrt ist; mit Adresse NENNT sie die
 * Adresse, die gehasht wird - sie steht auf einer Kontaktkarte, die auch andere
 * Mitglieder bearbeiten koennen - und sagt, was den Server beim Klick verlaesst
 * (nur ein Hash der Adresse und die Server-IP) und WOHIN: zu dem Dienst, den
 * der Betreiber eingetragen hat. `host` ist dessen Hostname aus GET /auth/me
 * (`gravatarHost`), nie ein fester Name - mit einem Libravatar-Spiegel waere
 * "erreicht gravatar.com" eine falsche Aussage. Ohne Host (die Basis-URL ist
 * falsch gesetzt, der Klick meldet das) nennt der Satz keinen Dienst.
 * @param {{ email?: string|null }|null|undefined} user
 * @param {string} [host]
 * @returns {string}
 */
function gravatarHintText(user: SettingsUser | null | undefined, host = '') {
  if (!hasSavedEmail(user)) return t('settings.gravatarNeedsEmail');
  const email = user.email.trim();
  return host
    ? t('settings.gravatarHint', { email, host })
    : t('settings.gravatarHintUnnamed', { email });
}

/**
 * Schreibt den Hinweis als Text in das Element. Die Adresse kommt aus einer
 * Kontaktkarte und darf `<` oder `&` enthalten; sie erscheint woertlich.
 * @param {{ textContent: string }|null|undefined} element
 * @param {{ email?: string|null }|null|undefined} user
 */
function fillGravatarHint(element: { textContent: string | null } | null | undefined, user: SettingsUser | null | undefined, host = '') {
  if (element) element.textContent = gravatarHintText(user, host);
}

/** Eine Adresse mit genau einem @ und Text davor und danach (wie server/routes/email.js). */
export function isEmailAddress(value: string) {
  return /^[^\s@]+@[^\s@]+$/.test(value);
}

function setAvatarPreview(container: HTMLElement, user: SettingsUser | null | undefined) {
  const preview = container.querySelector('#profile-avatar-preview');
  if (preview) draw(preview, avatar(user));
}

/**
 * Grund -> Schluessel fuer den Gravatar-Abruf (POST /auth/me/avatar/gravatar).
 * Der Server nennt den Grund in `reason`; jede Antwort, die er geben kann,
 * steht hier, damit die Seite nie am englischen Text haengt. `no_email` ist
 * derselbe Satz wie die Hinweiszeile: die Adresse fehlt, speichern hilft.
 * Die Schluessel stehen in Anfuehrungszeichen, weil test:api die 403-Gruende
 * (not_a_household_member) woertlich in der Seite sucht, die sie liest.
 */
export const GRAVATAR_REASON_KEYS: Record<string, string> = Object.freeze({
  'no_email':               'settings.gravatarNeedsEmail',
  'gravatar_disabled':      'settings.gravatarErrorDisabled',
  'gravatar_not_found':     'settings.gravatarErrorNotFound',
  'gravatar_unreachable':   'settings.gravatarErrorUnreachable',
  'gravatar_too_large':     'settings.gravatarErrorTooLarge',
  'gravatar_not_image':     'settings.gravatarErrorNotImage',
  'gravatar_rate_limited':  'settings.gravatarErrorRateLimited',
  'gravatar_stale':         'settings.gravatarErrorStale',
  'not_a_household_member': 'settings.gravatarErrorNotMember',
});

/**
 * Fehlertext fuer den Gravatar-Abruf. Ein 429 ohne `reason` (etwa vom
 * allgemeinen Limit davor) liest sich ebenfalls als "zu oft", nicht als
 * Fehlschlag; alles Unbekannte sagt den Satz von errorSentence (#1909), nie
 * den englischen Servertext.
 * `host` ist der Dienst, den die Saetze nennen (`gravatarHost` aus /auth/me).
 * @param {{ status?: number, data?: { reason?: string }, message?: string }} err
 * @param {string} [host]
 * @returns {string}
 */
export function gravatarErrorText(err: unknown, host = '') {
  const key = GRAVATAR_REASON_KEYS[(err as ApiFailure | null | undefined)?.data?.reason as string];
  if (key) return host ? t(key, { host }) : t(key);
  if ((err as ApiFailure | null | undefined)?.status === 429) return t('settings.gravatarErrorRateLimited');
  return errorSentence(err);
}

/** The profile card. `gravatarAvailable`: the server offers the Gravatar import (GET /auth/me). */
export function profileCard(user: SettingsUser, gravatarAvailable: boolean): Markup {
  return html`
    <div class="settings-card">
      <h3 class="settings-card__title">${t('settings.profileCardTitle')}</h3>
      <form id="profile-form" class="settings-form" novalidate>
        <div class="settings-profile-editor">
          ${avatarEditor(user, { gravatarAvailable })}
          ${/* NAME, FARBE UND BENUTZERNAME ALS ZEILEN (Re-Kritik 2026-10-17):
               sie standen als Felder unter Etiketten neben dem Bild, die
               Kontaktdaten darunter schon als Zeilen - zwei Dialekte in einer
               Karte. Der Kopf mit Bild bleibt; daneben dieselbe Zeilengruppe.
               Der Benutzername ist nicht aenderbar und steht als Wert, nicht
               als gesperrtes Feld. */ ''}
          <div class="settings-profile-editor__fields row-carrier settings-group">
            ${settingRowTemplate({
              label: t('settings.displayNameLabel'), labelFor: 'profile-display-name', labelExtra: foreign(REQUIRED_MARK), field: true,
              control: html`<input class="form-input" type="text" id="profile-display-name" maxlength="128" ${fieldDefault(user?.display_name || '')} autocomplete="name" aria-describedby="profile-error" required>`,
            })}
            ${settingRowTemplate({
              // EIN FARBWAEHLER (Critique R24 E6): die Familientoene als Reihe
              // UNTER dem Etikett (wie eine Chip-Gruppe), "Eigene" dahinter.
              label: t('settings.colorLabel'), labelId: 'profile-avatar-color-label', stacked: true,
              control: foreign(colorPickerHtml({ id: 'profile-avatar-color', value: user?.avatar_color || '', labelledBy: 'profile-avatar-color-label' })),
            })}
            ${settingRowTemplate({
              label: t('settings.usernameLabel'), labelId: 'profile-username-label',
              description: t('settings.usernameFixedHint'), descriptionId: 'profile-username-hint',
              control: html`<span class="settings-setting-row__value" id="profile-username" aria-labelledby="profile-username-label" aria-describedby="profile-username-hint">${`@${user?.username || ''}`}</span>`,
            })}
          </div>
        </div>
        ${gravatarAvailable ? html`<p class="form-hint" id="profile-gravatar-hint"></p>` : nothing}
        ${/* KONTAKTDATEN ALS ZEILEN (R19, Einstellungen B7): Telefon, E-Mail und
             Geburtstag standen als drei gestapelte Felder (zwei davon im
             Raster) unter ihrer Legende. Jetzt eine Gruppe im Zeilen-Dialekt
             der Einstellungen - Etikett links, Feld rechts. */ ''}
        <fieldset class="settings-fieldset">
          <legend class="settings-fieldset__legend">${t('settings.contactDetailsLegend')}</legend>
          <div class="row-carrier settings-group">
            ${settingRowTemplate({
              label: t('settings.memberPhoneLabel'), labelFor: 'profile-phone',
              control: html`<input class="form-input" type="tel" id="profile-phone" ${fieldDefault(user?.phone || '')} autocomplete="tel" aria-describedby="profile-error">`,
            })}
            ${settingRowTemplate({
              label: t('settings.memberEmailLabel'), labelFor: 'profile-email', field: true,
              control: html`<input class="form-input" type="email" id="profile-email" ${fieldDefault(user?.email || '')} autocomplete="email" aria-describedby="profile-error">`,
            })}
            ${settingRowTemplate({
              label: t('settings.memberBirthDateLabel'), labelFor: 'profile-birth-date', field: true, labelId: 'profile-birth-date-label',
              // Wie im Geburtstags-Editor: "Jahr unbekannt" tauscht den
              // Datumswaehler gegen Monat und Tag (#2095).
              control: foreign(birthDateControlHtml({
                id: 'profile-birth-date',
                value: user?.birth_date || '',
                yearUnknown: user?.birth_year_unknown,
                describedBy: 'profile-error',
              })),
            })}
          </div>
          <p class="form-hint settings-group__footer">${t('settings.memberContactBirthdayHint')}</p>
        </fieldset>
        <div id="profile-error" class="form-error" role="alert" hidden></div>
        <div class="settings-form-actions">
          <button type="submit" class="btn btn--primary">${t('common.save')}</button>
        </div>
      </form>
    </div>
  `;
}

export function bindProfile(container: HTMLElement, user: SettingsUser, { gravatarHost = '' }: { gravatarHost?: string } = {}) {
  const profileState: ProfileState = { avatarData: user?.avatar_data ?? null };
  const profileError = container.querySelector<HTMLElement>('#profile-error');
  const avatarFile = container.querySelector<HTMLInputElement>('#profile-avatar-file');
  const displayName = container.querySelector<HTMLInputElement>('#profile-display-name')!;
  const avatarColor = container.querySelector<HTMLInputElement>('#profile-avatar-color')!;
  wireColorPicker(container);

  const updatePreview = () => {
    const remove = container.querySelector<HTMLElement>('#profile-avatar-remove');
    if (remove) remove.hidden = !profileState.avatarData;
    setAvatarPreview(container, {
      display_name: displayName?.value || user?.display_name,
      avatar_color: avatarColor?.value || user?.avatar_color,
      avatar_data: profileState.avatarData,
    });
  };

  container.querySelector('#profile-avatar-preview')?.addEventListener('click', () => avatarFile?.click());
  displayName?.addEventListener('input', updatePreview);
  avatarColor?.addEventListener('input', updatePreview);

  avatarFile?.addEventListener('change', async () => {
    clearError(profileError);
    const file = avatarFile.files?.[0];
    // Das Feld ist ein Transportmittel, kein Zustand - sofort leeren, wie
    // beim Kachelbild (`quick-links-manager.js`). Bleibt der Dateiname
    // stehen, feuert `change` beim nächsten Griff zu DERSELBEN Datei nicht
    // mehr, und „nochmal anders zuschneiden" täte gar nichts.
    avatarFile.value = '';
    try {
      const { pickCroppedImage } = await import('/utils/avatar-crop.ts');
      const avatarData = await pickCroppedImage(file);
      if (avatarData === undefined) return; // abgebrochen: bisheriges Bild bleibt
      profileState.avatarData = avatarData;
      updatePreview();
    } catch (error) {
      // Die Pruefung des Bildes sagt ihren eigenen, uebersetzten Satz (#1909).
      showError(profileError, (error as ApiFailure | null | undefined)?.name === 'ImageProblem' && (error as ApiFailure).sentence ? (error as { sentence: string }).sentence : t('common.errorGeneric'));
    }
  });

  container.querySelector('#profile-avatar-remove')?.addEventListener('click', () => {
    profileState.avatarData = null;
    if (avatarFile) avatarFile.value = '';
    updatePreview();
  });

  // Gravatar holen. Der Server speichert das Bild selbst (wie PATCH /me/profile
  // es taete), darum ist nach der Antwort nichts mehr zu sichern: Vorschau und
  // Seitenleiste ziehen mit, das Formular bleibt, wie es war - ein Klick auf
  // diesen Knopf ist kein `input` und weckt den Verlassen-Schutz nicht
  // (dirty-guard.js). Gesperrt per aria-disabled statt disabled, damit der
  // Knopf per Tastatur erreichbar bleibt und die Hinweiszeile den Grund nennt.
  const gravatarButton = container.querySelector('#profile-avatar-gravatar');
  const gravatarHint   = container.querySelector('#profile-gravatar-hint');
  let gravatarBusy = false;
  const syncGravatarButton = () => {
    fillGravatarHint(gravatarHint, user, gravatarHost);
    if (!gravatarButton) return;
    if (hasSavedEmail(user) && !gravatarBusy) gravatarButton.removeAttribute('aria-disabled');
    else gravatarButton.setAttribute('aria-disabled', 'true');
  };
  // Die Hinweiszeile kommt leer aus dem HTML und wird hier zum ersten Mal
  // gefuellt - als Text, damit die Adresse woertlich dasteht.
  syncGravatarButton();
  const labelGravatarButton = (label: string) => {
    const text = gravatarButton?.querySelector('.btn__label');
    if (text) text.textContent = label;
  };
  gravatarButton?.addEventListener('click', async () => {
    if (gravatarBusy || !hasSavedEmail(user)) return;
    clearError(profileError);
    gravatarBusy = true;
    gravatarButton.setAttribute('aria-disabled', 'true');
    labelGravatarButton(t('settings.gravatarFetching'));
    try {
      // Die Adresse, die der Hinweis nennt: hat sie sich auf dem Server
      // inzwischen geaendert, sagt die Route 409 statt eine fremde zu hashen.
      const { data } = await api.post('/auth/me/avatar/gravatar', { email: user.email.trim() }) ?? {};
      if (data) {
        Object.assign(user, data);
        profileState.avatarData = data.avatar_data ?? null;
        updatePreview();
        window.dispatchEvent(new CustomEvent('yuvomi:profile-changed', { detail: {
          display_name: data.display_name,
          avatar_color: data.avatar_color,
          avatar_data: data.avatar_data ?? null,
        } }));
      }
      showToast(t('settings.gravatarDone'), 'success');
    } catch (error) {
      // EINE Stelle sagt den Fehler an: die Fehlerzeile des Formulars
      // (role="alert"), wie bei jedem anderen Fehler dieser Karte. Ein Toast
      // daneben liesse die Vorlesehilfe denselben Satz zweimal sprechen. Die
      // Zeile liegt unter den Kontaktfeldern - auf dem Telefon eine
      // Bildschirmhoehe unter dem Knopf -, deshalb wird sie in den Blick
      // geholt statt verdoppelt ('nearest': steht sie schon da, bewegt sich nichts).
      showError(profileError, gravatarErrorText(error, gravatarHost));
      profileError?.scrollIntoView?.({ block: 'nearest' });
    } finally {
      gravatarBusy = false;
      labelGravatarButton(t('settings.gravatarUse'));
      syncGravatarButton();
    }
  });

  const profileForm = container.querySelector<HTMLFormElement>('#profile-form');
  const birthDateField = profileForm?.querySelector('#profile-birth-date')
    ? wireBirthDateField(profileForm, 'profile-birth-date')
    : null;
  profileForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(profileError);

    // FEHLER AM FELD, NICHT IN DER BROWSER-BLASE (Re-Critique 2026-10-17):
    // das Formular traegt `novalidate`, alle Meldungen stehen zugleich an
    // ihren Zeilen, der Fokus geht aufs erste (reportFieldErrors).
    const birthDatePicker = container.querySelector<HTMLInputElement>('#profile-birth-date');
    // Ohne Jahr kommen Monat und Tag mit dem Platzhalterjahr (#2095).
    const birth = birthDateField?.read() ?? { date: null, yearUnknown: false, complete: true, raw: birthDatePicker?.value || '' };
    const birthDateRaw = birth.raw;
    const emailInput = container.querySelector<HTMLInputElement>('#profile-email');
    const emailValue = emailInput?.value.trim() || '';
    if (reportFieldErrors([
      !displayName.value.trim() && [displayName, t('common.required')],
      (emailValue && !isEmailAddress(emailValue) && [emailInput, t('common.emailInvalid')]) as false | [HTMLInputElement | null, string],
      !isDateInputValid(birthDateRaw) && [birthDatePicker, t('settings.memberBirthDateInvalid')],
      birth.yearUnknown && !birth.complete
        && [container.querySelector('#profile-birth-date-month'), t('birthdays.yearlessIncomplete')],
    ])) return;

    const submitButton = profileForm.querySelector<HTMLButtonElement>('[type="submit"]')!;
    submitButton.disabled = true;
    try {
      const response = await auth.updateProfile({
        display_name: displayName.value.trim(),
        avatar_color: avatarColor.value,
        avatar_data: profileState.avatarData,
        phone: container.querySelector<HTMLInputElement>('#profile-phone')?.value.trim() || null,
        email: container.querySelector<HTMLInputElement>('#profile-email')?.value.trim() || null,
        birth_date: (birth.yearUnknown ? birth.date : parseDateInput(birthDateRaw)) || null,
        birth_year_unknown: birth.yearUnknown,
      });
      if (response?.user) {
        Object.assign(user, response.user);
        profileState.avatarData = response.user.avatar_data ?? null;
        updatePreview();
        // Eine eben gespeicherte Adresse schaltet den Gravatar-Knopf frei und
        // steht ab jetzt im Hinweis.
        syncGravatarButton();
        // Die Kontozeile der Seitenleiste zeigt Name und Avatar (shell/router/sidebar-account.ts,
        // syncSidebarAccount) und zieht mit, ohne dass die Shell neu baut.
        window.dispatchEvent(new CustomEvent('yuvomi:profile-changed', { detail: {
          display_name: response.user.display_name,
          avatar_color: response.user.avatar_color,
          avatar_data: response.user.avatar_data ?? null,
        } }));
      }
      showToast(t('settings.profileSavedToast'), 'success');
    } catch (error) {
      if ((error as ApiFailure | null | undefined)?.data?.reason === 'email_in_use') reportFieldError(emailInput, t('common.emailInUse'));
      else showError(profileError, errorSentence(error));
    } finally {
      submitButton.disabled = false;
    }
  });
}
