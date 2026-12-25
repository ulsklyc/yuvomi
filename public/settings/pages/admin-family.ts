import { api, auth } from '/api.js';
import {
  isDateInputValid,
  parseDateInput,
  t,
} from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { esc, REQUIRED_MARK } from '/utils/html.ts';
import { initials } from '/utils/initials.ts';
import { prefersInkText } from '/utils/contrast.ts';
import { USER_COLORS, USER_COLOR_DEFAULT } from '/utils/color.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { sortMembers } from '/utils/member-order.ts';
import { makeSortable } from '/utils/sortable.ts';
import { vibrate } from '/utils/tactile.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { bindResetLayoutButtons, resetLayoutMenuItem } from '/settings/member-layout-reset.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { openModal, closeModal, captureModalContext, captureOpenContext, isModalContextCurrent, confirmModal, refocusAfterRender, reportFieldErrors, constraintErrors } from '/components/modal.js';
import { createRetryState, settingSwitchRowHtml } from '/settings/components.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { formRowHtml, formRowsHtml } from '/utils/form-row.ts';
import { birthDateControlHtml, wireBirthDateField } from '/utils/birth-date.ts';
import { mediaPickerBadgeHtml } from '/utils/media-picker.ts';
import { errorSentence, isGone, loadErrorSentence } from '/utils/friendly-error.ts';
import {
  renderUserMultiSelect, getSelectedUserIds, bindUserMultiSelect,
} from '/components/user-multi-select.ts';
import type { AvatarFields, FamilyInvite, FamilyMember, PermissionCatalog, RoleProfile, TwoFactorOverview } from '/settings/family-users.ts';
import type { SettingsRenderParams, SettingsUser } from '/settings/registry.ts';

type MemberOrderCtx = { container: HTMLElement; currentUser: SettingsUser | null; users: FamilyMember[] };

const FAMILY_ROLES = ['dad', 'mom', 'parent', 'child', 'grandparent', 'relative', 'other'];

// Aus den Familientoenen, die der Farbwaehler auch anbietet (Critique R24 E6):
// die Vorgabe steht dann als gewaehlter Swatch in der Reihe, nicht als "Eigene".
const randomAvatarColor = () => USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];

/**
 * Ist auf diesem Server SSO konfiguriert? (#847)
 *
 * Entscheidet, ob die Verwaltung ueberhaupt anbietet, ein Konto ohne Passwort
 * zu fuehren - ohne SSO waere das ein Konto, in das niemand hineinkaeme, und
 * der Server weist es aus demselben Grund ab. Eine Modulvariable statt eines
 * vierten Parameters durch renderPage/bindEvents/bindEditButtons: es ist eine
 * Eigenschaft des Servers, die sich waehrend eines Seitenaufrufs nicht aendert,
 * und keine Angabe zu einem einzelnen Mitglied.
 */
let ssoAvailable = false;
/**
 * Ob Home Assistant die SSO-Quelle ist. Dann bekommt jedes Konto ein Feld fuer
 * die HA-Benutzer-ID: HA liefert keine E-Mail-Adresse, also ist die Bindung
 * durch den Administrator der einzige Weg, ein Konto ohne Passwort zu fuehren.
 */
let homeAssistantSso = false;

/**
 * Formularzeile fuer die Home-Assistant-Benutzer-ID. Leer, wenn HA nicht die
 * SSO-Quelle ist.
 */
function homeAssistantUserIdRowHtml(/** @type {string} */ id: string, value: string | null = '') {
  if (!homeAssistantSso) return '';
  return formRowHtml({
    label: t('settings.memberHomeAssistantUserIdLabel'), labelFor: id, field: true,
    description: t('settings.memberHomeAssistantUserIdHint'), descriptionId: `${id}-hint`,
    control: `<input class="form-input" type="text" id="${id}" value="${esc(value || '')}" `
      + `pattern="[0-9a-fA-F]{32}" maxlength="32" autocomplete="off" spellcheck="false" aria-describedby="${id}-hint" />`,
  });
}

/**
 * Rechte-Katalog fuer die Startrechte einer Einladung (#869).
 *
 * Modulvariable aus demselben Grund wie `ssoAvailable`: eine Eigenschaft des
 * Servers, keine eines Mitglieds. Bleibt sie leer, weil die Abfrage
 * fehlschlaegt, verliert der Hinweis unter dem Feld seine Modulnamen - die
 * Wahl selbst funktioniert weiter, denn aufgeloest wird sie ohnehin
 * serverseitig.
 */
let permissionCatalog: PermissionCatalog | null = null;

/** Angezeigter Name eines Permissions-Moduls, sonst der Schluessel als Notnagel. */
function moduleLabel(key: string): string {
  const found = permissionCatalog?.modules?.find((m) => m.key === key);
  return found ? t(found.labelKey) : key;
}

/** Die Module, die eine Rechte-Karte ganz sperrt, als lesbare Aufzaehlung. */
function deniedModuleNames(modules: Record<string, string> | null | undefined): string[] {
  return Object.entries(modules || {})
    .filter(([, access]) => access === 'none')
    .map(([key]) => moduleLabel(key))
    .sort((a, b) => a.localeCompare(b));
}

/** Lesbarer effektiver Zustand einer Capability in einer Einladungs-Vorlage. */
function capabilityStateText(key: string, profile: RoleProfile | null = null, moduleBlocked = false) {
  const item = permissionCatalog?.capabilities?.find((entry) => entry.key === key);
  if (!item) return '';
  const access = moduleBlocked
    ? 'none'
    : (profile?.capabilities?.[key] ?? item.default ?? permissionCatalog?.defaults?.capability ?? 'none');
  return `${t(item.labelKey)}: ${t(access === 'allow' ? 'settings.permCapabilityAllowed' : 'settings.permCapabilityBlocked')}`;
}

function appendCapabilityState(text: string, state: string) {
  return state ? `${text} · ${state}` : text;
}

function familyRoleLabel(role: string | null | undefined) {
  return t(`settings.familyRole${String(role || 'other').replace(/(^|_)([a-z])/g, (_, __, c) => c.toUpperCase())}`);
}

function buildFamilyRoleOptions(selected: string | null | undefined = 'other') {
  return FAMILY_ROLES.map((role) => `
    <option value="${role}"${role === selected ? ' selected' : ''}>${familyRoleLabel(role)}</option>
  `).join('');
}

function showError(element: HTMLElement | null | undefined, message: string) {
  if (!element) return;
  element.textContent = message || t('common.errorGeneric');
  element.hidden = false;
}

function clearError(element: HTMLElement | null | undefined) {
  if (!element) return;
  element.textContent = '';
  element.hidden = true;
}

function avatarHtml(user: AvatarFields | null | undefined, className = 'settings-avatar') {
  const safeName = esc(user?.display_name || '');
  const fallback = esc(initials(user?.display_name, '?'));
  const background = esc(user?.avatar_color) || 'var(--color-accent)';
  // Die Farbe waehlt das Mitglied selbst; auf hellen Toenen lagen die weissen
  // Initialen bei 3,5:1 und 2,8:1 (Critique 2026-07-27).
  const inkClass = prefersInkText(user?.avatar_color) ? ' settings-avatar--ink' : '';
  return `
    <div class="${className}${inkClass}" style="background:${background}" title="${safeName}">
      ${user?.avatar_data ? `<img src="${esc(user.avatar_data)}" alt="${safeName}" loading="lazy">` : fallback}
    </div>
  `;
}

function avatarEditorHtml(user: AvatarFields | null | undefined, prefix: string) {
  return `
    <div class="settings-avatar-editor">
      ${/* Dieselbe Bildwahl wie im Konto (R24, `.media-picker`): die Scheibe
           ist der Knopf, Entfernen steht als Text nur mit Bild. */ ''}
      <span class="media-picker">
        <button type="button" class="settings-avatar-button" id="${prefix}-avatar-preview" aria-label="${t('settings.profilePictureLabel')}">
          ${avatarHtml(user, 'settings-avatar settings-avatar--lg')}
        </button>
        ${mediaPickerBadgeHtml()}
      </span>
      <input class="sr-only" type="file" id="${prefix}-avatar-file" accept="image/png,image/jpeg,image/webp"
        aria-label="${t('settings.profilePictureLabel')}" tabindex="-1" />
      <div class="settings-avatar-actions">
        <button type="button" class="btn btn--ghost btn--sm media-picker__remove" id="${prefix}-avatar-remove"${user?.avatar_data ? '' : ' hidden'}>${t('settings.profilePictureRemove')}</button>
      </div>
    </div>
  `;
}

function setAvatarPreview(container: HTMLElement, selector: string, user: AvatarFields | null | undefined) {
  const preview = container.querySelector<HTMLElement>(selector);
  if (!preview) return;
  // Entfernen gibt es nur, wenn es ein Bild gibt (R24, `.media-picker`).
  const remove = container.querySelector<HTMLElement>(selector.replace(/-preview$/, '-remove'));
  if (remove) remove.hidden = !user?.avatar_data;
  preview.replaceChildren();
  preview.insertAdjacentHTML('beforeend', avatarHtml(user, 'settings-avatar settings-avatar--lg'));
  window.lucide?.createIcons({ el: preview });
}

function bindAvatarPicker(container: HTMLElement, prefix: string) {
  const fileInput = container.querySelector<HTMLInputElement>(`#${prefix}-avatar-file`);
  container.querySelector(`#${prefix}-avatar-preview`)?.addEventListener('click', () => fileInput?.click());
}

function memberHtml(u: FamilyMember, currentUserId: number | undefined, { orderable = false, aligned = false }: { orderable?: boolean; aligned?: boolean } = {}) {
  // Konten der Haushaltshilfe sind keine Familienmitglieder: sie tragen das
  // Label ihrer Rolle statt einer Familienrolle (Audit A2-25e). Ein eigener
  // Schluessel: der Reiter im Modul nennt die Mehrzahl, der Ersatz fuer einen
  // fehlenden Namen ist kein Rollenname (#1723).
  const familyRole = u.is_worker ? t('housekeeping.workerRole') : familyRoleLabel(u.family_role);
  const systemRole = u.role === 'admin' ? ` · ${esc(t('settings.systemAdminBadge'))}` : '';
  // Ein ehemaliges Konto (#1381): die Zeile bleibt, damit sichtbar ist, wen
  // die Verwaltung deaktiviert hat - Eintraege nennen die Person weiter.
  // Bearbeiten laesst sich so ein Konto hier nicht mehr; entfernen schon, das
  // loescht es, sobald nichts Geteiltes mehr auf es zeigt.
  const former = Boolean(u.deactivated_at);
  const formerBadge = former ? ` · ${esc(t('settings.memberFormerBadge'))}` : '';
  // DER GEBURTSTAG STEHT NICHT IN DER ZEILE (R22, D13): er machte jede Zeile
  // dreizeilig (117px mobil) und kappte den Namen, obwohl er im Dialog und in
  // den Geburtstagen steht. Telefon und Adresse bleiben: sie sind das, woran
  // man ein Konto ohne Avatar wiedererkennt.
  const profileMeta = [
    u.phone ? t('settings.memberPhoneMeta', { value: u.phone }) : '',
    u.email || '',
  ].filter(Boolean).map(esc).join(' · ');
  // D10 ZEILEN-ENDZONE (#2152), SEIT R22 (D13) [Mehr][Griff]: der Tipp auf die
  // Zeile IST Bearbeiten - wie jede Liste mit Detail in der App. Der Stift
  // stand als dritter Knopf daneben und nahm dem Namen die Breite. Der Name
  // ist der Knopf; seine Flaeche reicht ueber die ganze Zeile (settings.css),
  // Mehr und Griff liegen darueber. Das Entfernen steht im Mehr-Knopf
  // (`danger`). Der eigene Account bekommt keine Lösch-Aktion in der
  // Mitgliederliste (Audit A2-25d); seine Zeile haelt den Platz des
  // Mehr-Knopfs frei, damit der Griff in der Spalte der anderen steht.
  const deleteBtn = rowMenuHtml({
    id: `settings-member-menu-${u.id}`,
    label: t('common.moreActionsNamed', { name: u.display_name }),
    items: [resetLayoutMenuItem(u), u.id === currentUserId ? null : {
      action: 'remove-member',
      icon: 'trash-2',
      danger: true,
      label: t('settings.removeMemberNamed', { name: u.display_name }),
      attrs: { 'data-delete-user': u.id, 'data-name': u.display_name },
    }],
  }) || '<span class="settings-member__slot" aria-hidden="true"></span>';
  // Der Griff der Haushaltsreihenfolge (#1644), ganz rechts (D10, #2152) -
  // und deshalb auch im Quelltext nach Bearbeiten und Mehr. Ein BUTTON wie in der
  // Einkaufsliste: er traegt den Tastaturpfad selbst (Pfeiltasten bei Fokus),
  // statt ein Auf/Ab-Paar neben Bearbeiten und Entfernen zu stellen. Nur an
  // Zeilen, die eine Position haben koennen - Hauspersonal, Gaeste und
  // Ehemalige stehen in dieser Verwaltung, aber nicht in der Reihenfolge.
  const handle = orderable ? `
      <button type="button" class="row-action settings-member__drag" data-member-handle="${u.id}"
              aria-label="${esc(t('shopping.reorderHandle', { name: u.display_name }))}"
              title="${esc(t('shopping.reorderHandleHint'))}">
        <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
      </button>`
    // Eine Zeile ohne Position (Personal, Gast, ehemalig) haelt den Platz des
    // Griffs frei, solange die Liste Griffe zeigt - sonst rueckten ihr
    // Bearbeiten und ihr Mehr-Knopf um die Griffbreite aus der Spalte der
    // anderen (der Griff steht seit #2152 ganz rechts, D10). Ein leerer Platz,
    // kein toter Knopf.
    : aligned ? `
      <span class="row-action settings-member__drag settings-member__drag--none" aria-hidden="true">
        <i data-lucide="grip-vertical" class="icon-md"></i>
      </span>` : '';
  const self = u.id === currentUserId ? ` <span class="settings-member__self">${esc(t('settings.memberYou'))}</span>` : '';
  // Ehemalige lassen sich nicht bearbeiten: ihr Name bleibt Text.
  const nameHtml = former
    ? `<span class="settings-member__name" data-member-name>${esc(u.display_name)}${self}</span>`
    : `<button type="button" class="settings-member__name settings-member__open" data-edit-user="${u.id}" data-member-name aria-label="${esc(t('common.editNamed', { name: u.display_name }))}">${esc(u.display_name)}${self}</button>`;
  return `
    <li class="settings-member${former ? ' settings-member--former' : ''}${orderable ? ' settings-member--orderable' : ''}" data-id="${u.id}">
      ${avatarHtml(u, 'settings-avatar settings-avatar--sm')}
      <div class="settings-member__info">
        ${nameHtml}
        <span class="settings-member__meta">@${esc(u.username)} · ${esc(familyRole)}${systemRole}${formerBadge}</span>
        ${profileMeta ? `<span class="settings-member__meta">${profileMeta}</span>` : ''}
      </div>${deleteBtn}${handle}
    </li>
  `;
}

/* FAMILIE SPRICHT DEN KANON (R14, A7 P2-4). "Mitglied hinzufuegen" und
 * "Einladung erstellen" oeffneten 850px Inline-Formular unter der Liste, mit
 * [Erstellen][Abbrechen] - die einzige Stelle der App mit der Primaeraktion
 * links. Jetzt ist es ein Blatt-Dialog wie jedes Anlegen, Fuss
 * [Abbrechen][Primaer] (`.modal-panel__footer`, von mountFooter an den
 * Blattrand gehoben), und der Fokus kehrt beim Schliessen von selbst zum
 * Knopf zurueck (modal.js). Der Knopf selbst ist kein violetter Balken ueber
 * die volle Breite mehr, sondern ein ruhiger Knopf unter der Liste. */
/* DIE FAMILIEN-DIALOGE SPRECHEN DEN ZEILEN-DIALEKT (R19, Einstellungen B7).
 * Bis dahin standen Felder unter ihren Etiketten, zwei Felder nebeneinander
 * im Raster und Schalter als Zeilen dazwischen - zwei Dialekte in einem
 * Dialog. Jetzt Zeilen im Traeger (utils/form-row.ts) wie in der
 * iOS-Kontoanlage: Etikett links, Wert rechts, Hinweis unter der Zeile; ein
 * Schalter ist eine Zeile des Traegers (formSwitchRowHtml). Jede Feldzeile ist die
 * Fehlergruppe ihres Felds (`field: true`). Der Kopf mit Bild im
 * Bearbeiten-Dialog bleibt, wie im Konto, ein Kopf. */
/* WAS EIN NEUES KINDERKONTO MITBRINGT (R20). Die Rolle `child` legt beim
 * Anlegen und beim Annehmen einer Einladung eigene Startrechte an
 * (CHILD_START_PERMISSIONS in server/permissions.js): kein Budget, kein
 * Fasten, die Haushaltshilfe nur zum Lesen und ohne Betraege. Wer das Kind
 * anlegt, soll es hier lesen, nicht erst im Rechte-Blatt finden. Der Hinweis
 * steht nur bei gewaehlter Rolle Kind, und nur dann zeigt `aria-describedby`
 * am Feld auf ihn - ein per ID verwiesener Text wird auch versteckt
 * vorgelesen (accname), der Verweis muss also mit dem Hinweis gehen. */
function childStartHintHtml(id: string) {
  return `<p class="form-hint" id="${id}" hidden>${esc(t('settings.childStartHint'))}</p>`;
}

function bindChildStartHint(panel: HTMLElement, selectId: string, hintId: string) {
  const select = panel.querySelector<HTMLSelectElement>(`#${selectId}`);
  const hint = panel.querySelector<HTMLElement>(`#${hintId}`);
  if (!select || !hint) return;
  const sync = () => {
    const child = select.value === 'child';
    hint.hidden = !child;
    if (child) select.setAttribute('aria-describedby', hint.id);
    else select.removeAttribute('aria-describedby');
  };
  select.addEventListener('change', sync);
  sync();
  return sync;
}

function switchRowHtml({ id, label, hint = '', checked = false }: { id: string; label: string; hint?: string; checked?: boolean }) {
  return formSwitchRowHtml({ label, checked, hint, hintId: hint ? `${id}-hint` : null, attrs: { id } });
}

function addMemberFormHtml() {
  return `
        <form id="add-member-form" class="settings-form" novalidate>
          ${formRowsHtml([
            formRowHtml({
              label: t('settings.usernameLabel'), labelFor: 'new-username', labelExtra: REQUIRED_MARK, field: true,
              control: '<input class="form-input" type="text" id="new-username" required autocomplete="off" />',
            }),
            formRowHtml({
              label: t('settings.displayNameLabel'), labelFor: 'new-display-name', labelExtra: REQUIRED_MARK, field: true,
              control: '<input class="form-input" type="text" id="new-display-name" required maxlength="128" />',
            }),
            formRowHtml({
              label: t('settings.colorLabel'), labelId: 'new-avatar-color-label', stacked: true,
              control: colorPickerHtml({ id: 'new-avatar-color', value: randomAvatarColor(), labelledBy: 'new-avatar-color-label' }),
            }),
            ssoAvailable ? switchRowHtml({
              id: 'new-member-sso-only', label: t('settings.memberSsoOnlyLabel'), hint: t('settings.memberSsoOnlyHint'),
            }) : '',
            homeAssistantUserIdRowHtml('new-member-ha-user-id'),
            formRowHtml({
              label: t('settings.memberPasswordLabel'), labelFor: 'new-member-password', labelExtra: REQUIRED_MARK, field: true,
              attrs: { id: 'new-member-password-group' },
              control: '<input class="form-input" type="password" id="new-member-password" minlength="8" required autocomplete="new-password" />',
            }),
            formRowHtml({
              label: t('settings.familyRoleLabel'), labelFor: 'new-family-role',
              control: `<select class="form-input" id="new-family-role">${buildFamilyRoleOptions()}</select>`,
              extra: childStartHintHtml('new-member-child-hint'),
            }),
            formRowHtml({
              label: t('settings.memberPhoneLabel'), labelFor: 'new-member-phone', field: true,
              control: '<input class="form-input" type="tel" id="new-member-phone" maxlength="100" autocomplete="tel" />',
            }),
            formRowHtml({
              label: t('settings.memberEmailLabel'), labelFor: 'new-member-email', field: true,
              control: '<input class="form-input" type="email" id="new-member-email" maxlength="200" autocomplete="email" />',
            }),
            formRowHtml({
              label: t('settings.memberBirthDateLabel'), labelFor: 'new-member-birth-date',
              description: t('settings.memberContactBirthdayHint'),
              control: '<yuvomi-datepicker type="date" id="new-member-birth-date"></yuvomi-datepicker>',
            }),
            switchRowHtml({ id: 'new-system-admin', label: t('settings.systemAdminLabel'), hint: t('settings.systemAdminHint') }),
          ])}
          <div id="member-error" class="form-error" role="alert" hidden></div>
          <div class="modal-panel__footer modal-panel__footer--plain">
            <button type="button" class="btn btn--secondary" id="cancel-add-member">${t('settings.cancelAddMember')}</button>
            <button type="submit" class="btn btn--primary">${t('settings.createMember')}</button>
          </div>
        </form>`;
}

function addInviteFormHtml() {
  return `
        <form id="add-invite-form" class="settings-form" novalidate>
          ${/* DER ERSTFOKUS STEHT AUF DEM NAMEN (R24, Critique G6 P2-1): vorn
               stand der optionale Benutzername, den die eingeladene Person
               meist selbst waehlt. Jetzt Anzeigename, Rolle, Startrechte, dann
               die optionalen Konto-Felder. */ ''}
          ${formRowsHtml([
            formRowHtml({
              label: t('settings.displayNameLabel'), labelFor: 'invite-display-name', field: true,
              control: '<input class="form-input" type="text" id="invite-display-name" maxlength="128" />',
            }),
            formRowHtml({
              label: t('settings.familyRoleLabel'), labelFor: 'invite-family-role',
              control: `<select class="form-input" id="invite-family-role">${buildFamilyRoleOptions()}</select>`,
              extra: childStartHintHtml('invite-child-hint'),
            }),
            formRowHtml({
              label: t('settings.invites.presetLabel'), labelFor: 'invite-permission-preset',
              control: `<select class="form-input" id="invite-permission-preset">
                <option value="restricted" selected>${t('settings.invites.presetRestricted')}</option>
                <option value="role">${t('settings.invites.presetRole')}</option>
              </select>`,
              extra: '<p class="form-hint" id="invite-preset-hint"></p>',
            }),
            formRowHtml({
              label: t('settings.usernameLabel'), labelFor: 'invite-username', field: true,
              description: t('settings.invites.usernameHint'), descriptionId: 'invite-username-hint',
              control: '<input class="form-input" type="text" id="invite-username" autocomplete="off" aria-describedby="invite-username-hint" />',
            }),
            formRowHtml({
              label: t('settings.memberEmailLabel'), labelFor: 'invite-email', field: true,
              control: '<input class="form-input" type="email" id="invite-email" autocomplete="email" />',
            }),
            switchRowHtml({ id: 'invite-send-email', label: t('settings.invites.sendEmail') }),
            switchRowHtml({ id: 'invite-system-admin', label: t('settings.systemAdminLabel'), hint: t('settings.systemAdminHint') }),
          ])}
          <div id="invite-error" class="form-error" role="alert" hidden></div>
        </form>
        <div id="invite-link-output" class="settings-token-output" hidden>
          <label class="form-label" for="invite-link-value">${t('settings.invites.linkTitle')}</label>
          <div class="settings-token-output__row">
            <input class="form-input" id="invite-link-value" type="text" readonly />
          </div>
          <p class="form-hint">${t('settings.invites.linkOnce')}</p>
          <p class="form-hint" id="invite-email-note" hidden></p>
          <p class="form-hint" id="invite-copy-status" role="status"></p>
        </div>
        ${/* NACH DEM ERSTELLEN IST DER LINK DIE AUFGABE (R24, Critique G6 P2-1).
             Vorher blieb der Fuss [Abbrechen][Einladung erstellen], und ein
             zweiter Klick legte eine zweite Einladung an. Jetzt tauscht der Fuss
             auf [Fertig][Link kopieren]; das Formular tritt ab. */ ''}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="cancel-add-invite">${t('settings.cancelAddMember')}</button>
          <button type="submit" class="btn btn--primary" form="add-invite-form">${t('settings.invites.submit')}</button>
          <button type="button" class="btn btn--secondary" id="invite-done" hidden>${t('settings.invites.done')}</button>
          <button type="button" class="btn btn--primary" id="invite-link-copy" hidden>
            <i data-lucide="copy" class="icon-sm" aria-hidden="true"></i>
            ${t('settings.invites.copy')}
          </button>
        </div>`;
}

function renderPage(container: HTMLElement) {
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.sectionFamily')}</h2>
      <div class="settings-card" id="members-card">
        <ul class="settings-members row-divided" id="members-list"></ul>
        <p class="form-hint" id="members-order-hint" hidden>${t('settings.memberOrderHint')}</p>
        <div class="sr-only" role="status" aria-live="polite" id="members-order-announce"></div>
        ${/* EINLADEN STEHT BEI DEN EINLADUNGEN (R20, Re-Critique 2026-10-17,
             A3 P3). R19 hatte Einladen gefuellt neben "Mitglied hinzufuegen"
             unter die Mitgliederliste gestellt; die Karte "Einladungen"
             darunter blieb ohne Handlung, und der Knopf, der eine Einladung
             anlegt, stand in der Karte, die keine zeigt. Jetzt traegt jede
             Karte ihren Weg: die Mitglieder das direkte Anlegen (ruhig), die
             Einladungen das Einladen (gefuellt, der haeufigere Weg - die
             eingeladene Person waehlt ihr Passwort selbst). */ ''}
        <div class="settings-member-actions">
          <button class="btn btn--secondary settings-add-btn" id="add-member-btn" hidden><i data-lucide="user-plus" aria-hidden="true"></i>${t('settings.addMember')}</button>
        </div>
      </div>

      <div class="settings-card" id="invites-card">
        <h3 class="settings-card__title">${t('settings.invites.title')}</h3>
        <p class="form-hint">${t('settings.invites.intro')}</p>
        <ul class="settings-members row-divided" id="invites-list"></ul>
        <div class="settings-member-actions">
          <button class="btn btn--primary settings-add-btn" id="add-invite-btn" hidden><i data-lucide="mail-plus" aria-hidden="true"></i>${t('settings.invites.add')}</button>
        </div>
      </div>

      <!-- Zeilen im Traeger (R17, E9): der Schalter, darunter als zweite Zeile
           die Liste, wen die Pflicht trifft - beides zusammen ist die
           Entscheidung (#672). -->
      <div id="two-factor-household-card">
        <h3 class="settings-card__title settings-group__title">${t('settings.twoFactorTitle')}</h3>
        <div class="row-carrier settings-group">
          ${settingSwitchRowHtml({
            label: t('settings.twoFactorRequireLabel'),
            description: t('settings.twoFactorHouseholdHint'),
            descriptionId: 'two-factor-household-hint',
            extra: '<div id="two-factor-household-error" class="form-error" role="alert" hidden></div>',
            attrs: { id: 'two-factor-require', 'aria-describedby': 'two-factor-household-hint' },
            disabled: true,
          })}
          <div class="settings-setting-row settings-setting-row--stacked settings-2fa__row">
            <ul class="settings-setting-row__control settings-2fa__members" id="two-factor-members"></ul>
          </div>
        </div>
      </div>

    </section>
  `);
}

/**
 * Leerzustand oder Fehlerkarte einer der beiden `<ul>` (Mitglieder,
 * Einladungen). Eine Liste traegt nur `<li>`: ein `<p>` oder `<div>` direkt
 * darin ist ungueltiges Markup, und Screenreader zaehlen die Liste falsch
 * (axe `list`, a11y-Runde). Ein Text wird zum Hinweis, ein Knoten kommt so,
 * wie er ist, in die Zeile.
 * @param {string|Node} content
 * @returns {HTMLLIElement}
 */
function listNotice(content: string | Node): HTMLLIElement {
  const item = document.createElement('li');
  if (typeof content === 'string') {
    item.className = 'form-hint';
    item.textContent = content;
  } else {
    item.appendChild(content);
  }
  return item;
}

/** Die Zeilen in der Folge, in der die Liste sie zeigt: Aktive, dann Ehemalige, je in der Haushaltsreihenfolge. */
function orderedMembers(users: FamilyMember[]) {
  return [...sortMembers(users.filter((u) => !u.deactivated_at)), ...sortMembers(users.filter((u) => u.deactivated_at))];
}

/**
 * Welche Zeilen lassen sich ordnen? (#1644)
 *
 * Nur ein Administrator ordnet, und nur Haushaltsmitglieder haben eine
 * Position - `is_household_member` kommt vom Server und ist dieselbe Menge,
 * die `PATCH /family/members/reorder` annimmt. Ein einzelnes Mitglied hat
 * keine Reihenfolge: dann gibt es keinen Griff, statt eine folgenlose
 * Handlung anzubieten.
 */
function orderableIds(users: FamilyMember[], currentUser: SettingsUser | null) {
  if (currentUser?.role !== 'admin') return [];
  const ids = users.filter((u) => u.is_household_member && !u.deactivated_at).map((u) => u.id);
  return ids.length > 1 ? ids : [];
}

/** Die id-Folge nach einem Schritt um einen Platz; unveraendert, wenn es dort nicht weitergeht. */
function movedOrder(ids: number[], id: number, delta: number) {
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from === -1 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

function renderMemberList(container: HTMLElement, users: FamilyMember[], currentUserId: number | undefined, currentUser: SettingsUser | null = null) {
  const list = container.querySelector<HTMLElement>('#members-list');
  if (!list) return;
  list.replaceChildren();
  const canOrder = new Set(orderableIds(users, currentUser));
  const hint = container.querySelector<HTMLElement>('#members-order-hint');
  if (hint) hint.hidden = canOrder.size === 0;
  if (!users.length) {
    list.appendChild(listNotice(t('settings.familyEmpty')));
  } else {
    // Ehemalige ans Ende, davor und darin die Haushaltsreihenfolge (#1644).
    // Der Server liefert die Liste schon so; sortiert wird hier, weil sie
    // zwischen zwei Abrufen lokal weiterlebt - ein eben angelegtes Mitglied
    // haengt am Ende des Arrays und gehoert ins Alphabet der Unplatzierten.
    const ordered = orderedMembers(users);
    list.insertAdjacentHTML('beforeend', ordered.map((u) => memberHtml(u, currentUserId, { orderable: canOrder.has(u.id), aligned: canOrder.size > 0 })).join(''));
  }
  window.lucide?.createIcons({ el: list });
  installPopoverMenus(list);
}

// --------------------------------------------------------
// Haushaltsreihenfolge: Ziehen und Pfeiltasten (#1644)
// --------------------------------------------------------

/** Die laufende Sortable-Instanz der Mitgliederliste; ein Neuaufbau raeumt sie ab. */
let memberSortable: { destroy: () => void } | null = null;
/** Was der delegierte Tastaturpfad braucht - je Aufbau der Liste neu gesetzt. */
let memberOrderCtx: MemberOrderCtx | null = null;
/** Laufende Sicherung: `{ again }`, solange eine Anfrage unterwegs ist. */
let memberOrderRun: { again: boolean } | null = null;

function orderableRows(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLElement>(':scope > .settings-member--orderable')];
}

/** Position und Gesamtzahl in die Griff-Beschriftung: die einzige Rueckmeldung am fokussierten Griff. */
function refreshMemberHandles(list: HTMLElement) {
  const rows = orderableRows(list);
  rows.forEach((row, idx) => {
    const name = row.querySelector('[data-member-name]')?.textContent?.trim() ?? '';
    row.querySelector('.settings-member__drag')?.setAttribute('aria-label',
      `${t('shopping.reorderHandle', { name })}, ${t('shopping.reorderPosition', { index: idx + 1, total: rows.length })}`);
  });
}

function announceMemberMove(container: HTMLElement, row: HTMLElement) {
  const el = container.querySelector<HTMLElement>('#members-order-announce');
  const list = row?.parentElement;
  if (!el || !list) return;
  const rows = orderableRows(list);
  const idx = rows.indexOf(row);
  if (idx === -1) return;
  // Derselbe Satz wie im Kategorie-Manager und in der Einkaufsliste - eine
  // zweite Fassung derselben Aussage waeren 26 Uebersetzungen mehr.
  el.textContent = t('category.reorderAnnounce', {
    name: row.querySelector('[data-member-name]')?.textContent?.trim() ?? '',
    position: idx + 1,
    total: rows.length,
  });
}

/** Liste neu zeichnen und alles daran wieder verdrahten; der Fokus kehrt zum Griff von `focusId` zurueck. */
function repaintMembers(container: HTMLElement, currentUser: SettingsUser | null, users: FamilyMember[], focusId: number | null = null) {
  renderMemberList(container, users, currentUser?.id, currentUser);
  bindDeleteButtons(container, currentUser, users);
  bindResetLayoutButtons(container, currentUser);
  bindEditButtons(container, currentUser, users);
  wireMemberOrder(container, currentUser, users);
  if (focusId != null) container.querySelector<HTMLElement>(`[data-member-handle="${Number(focusId)}"]`)?.focus();
}

/**
 * Einen Sicherungslauf: liest die Reihenfolge JETZT aus dem DOM und schickt
 * die vollstaendige Liste - die Route nimmt nur alle Mitglieder zusammen.
 */
async function sendMemberOrder(container: HTMLElement, currentUser: SettingsUser | null, users: FamilyMember[]) {
  const list = container.querySelector<HTMLElement>('#members-list');
  if (!list) return true;
  const order = orderableRows(list).map((row) => Number(row.dataset.id)).filter(Number.isInteger);
  try {
    const res = await api.patch('/family/members/reorder', { order });
    // Die Positionen aus der Antwort in den lokalen Stand: die Liste lebt
    // zwischen zwei Abrufen weiter, und die naechste Zeichnung sortiert danach.
    const positions = new Map<number, number | null>((res?.data ?? []).map((member: { id: number; sort_order?: number | null }) => [member.id, member.sort_order ?? null]));
    users.forEach((u, idx) => {
      if (positions.has(u.id)) users[idx] = { ...u, sort_order: positions.get(u.id) };
    });
    return true;
  } catch {
    // Der Satz der App und nicht der englische der API: was nicht geklappt
    // hat, ist hier immer dasselbe. Die Liste geht auf den Stand von vorher.
    window.yuvomi?.showToast(t('quickLinks.orderError'), 'danger');
    return false;
  }
}

/**
 * Die neue Reihenfolge sichern - der EINE Weg fuer Ziehen und Pfeiltasten,
 * beide haben das DOM vorher schon umgestellt.
 *
 * IMMER NUR EINE LAUFENDE ANFRAGE. Zwei schnell gedrueckte Pfeiltasten
 * schickten sonst zwei PATCHes parallel, und es entschiede die Ankunft beim
 * Server statt die Bedienung. Weitere Zuege waehrend eines Laufs werden zu
 * EINER Nachfolge: die liest die dann aktuelle Reihenfolge.
 */
function persistMemberOrder(container: HTMLElement, currentUser: SettingsUser | null, users: FamilyMember[], movedRow: HTMLElement) {
  const list = container.querySelector<HTMLElement>('#members-list');
  if (!list) return;
  refreshMemberHandles(list);
  announceMemberMove(container, movedRow);
  if (memberOrderRun) { memberOrderRun.again = true; return; }

  const run = { again: false };
  memberOrderRun = run;
  (async () => {
    let ok = true;
    try {
      do {
        run.again = false;
        ok = await sendMemberOrder(container, currentUser, users);
      } while (run.again && ok);
    } finally {
      memberOrderRun = null;
    }
    // Der Griff, auf dem der Fokus JETZT steht, bekommt ihn nach dem
    // Neuzeichnen zurueck - mitten in einer Tastaturbedienung waere ein
    // verlorener Fokus das Ende der Bedienkette.
    const focused = Number((document.activeElement as HTMLElement | null)?.dataset?.memberHandle) || null;
    const shown = [...list.querySelectorAll<HTMLElement>(':scope > .settings-member')].map((row) => Number(row.dataset.id));
    const wanted = orderedMembers(users).map((u) => u.id);
    // Nach einem Fehler zurueck auf den gespeicherten Stand. Nach einem Erfolg
    // nur, wenn die Liste anders dasteht als sie sortiert stuende: beim ersten
    // Ordnen ruecken Konten ohne Position (Hauspersonal) hinter die Mitglieder.
    if (!ok || shown.join(',') !== wanted.join(',')) repaintMembers(container, currentUser, users, focused);
  })();
}

/** Verschiebt eine Zeile um einen Platz unter den ordenbaren und haelt den Fokus auf ihrem Griff. */
function moveMemberRow(row: HTMLElement, delta: number, ctx: MemberOrderCtx) {
  const list = row?.parentElement;
  if (!list) return;
  const rows = orderableRows(list);
  const ids = rows.map((r) => Number(r.dataset.id));
  const id = Number(row.dataset.id);
  const next = movedOrder(ids, id, delta);
  if (next === ids) return;
  const target = rows[ids.indexOf(id) + delta];
  if (delta < 0) list.insertBefore(row, target);
  else list.insertBefore(row, target.nextSibling);
  vibrate(15);
  row.querySelector<HTMLElement>('.settings-member__drag')?.focus();
  persistMemberOrder(ctx.container, ctx.currentUser, ctx.users, row);
}

/**
 * Verdrahtet Ziehen und Pfeiltasten an der Mitgliederliste.
 *
 * Wer nicht ordnen darf, bekommt weder Griff noch Sortable noch Tastaturpfad:
 * die Reihenfolge bleibt sichtbar, die Handlung entfaellt (Nur-lesen-Regel).
 */
function wireMemberOrder(container: HTMLElement, currentUser: SettingsUser | null, users: FamilyMember[]) {
  const list = container.querySelector<HTMLElement>('#members-list');
  if (!list) return;
  try { memberSortable?.destroy?.(); } catch { /* schon abgeraeumt */ }
  memberSortable = null;
  memberOrderCtx = { container, currentUser, users };
  if (!orderableIds(users, currentUser).length) return;
  refreshMemberHandles(list);

  makeSortable(list, {
    handle: '.settings-member__drag',
    draggable: '.settings-member--orderable',
    onEnd: (evt) => persistMemberOrder(container, currentUser, users, evt?.item),
  }).then((instance) => {
    // Die Liste kann waehrend des lazy Imports neu gebaut worden sein.
    if (instance && memberOrderCtx?.users === users && list.isConnected) memberSortable = instance;
    else instance?.destroy?.();
  }).catch(() => { /* ohne SortableJS bleibt der Tastaturpfad */ });

  // Tastaturpfad, delegiert und einmal je Listenelement: `renderMemberList`
  // tauscht nur den Inhalt, ein Listener je Aufbau haette sich gestapelt.
  if (list.dataset.orderWired) return;
  list.dataset.orderWired = '1';
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const handle = (e.target as Element).closest?.('.settings-member__drag');
    if (!handle || !memberOrderCtx) return;
    e.preventDefault();
    moveMemberRow(handle.closest<HTMLElement>('.settings-member')!, e.key === 'ArrowUp' ? -1 : 1, memberOrderCtx);
  });
}

function inviteHtml(invite: FamilyInvite) {
  // Eine Einladung muss weder Namen noch Adresse tragen.
  // Ohne beides heisst sie "Offene Einladung"; die Rolle steht in der
  // Metazeile wie bei jedem Mitglied (R24, Critique G6 P2-1) - als Titel
  // stand sie groesser als jeder Mitgliedsname darueber.
  const roleLabel = familyRoleLabel(invite.family_role);
  const primary = invite.display_name || invite.username || invite.email || t('settings.invites.untitled');
  const meta = [
    invite.username && invite.username !== primary ? `@${invite.username}` : '',
    roleLabel,
    invite.role === 'admin' ? t('settings.systemAdminBadge') : '',
  ].filter(Boolean).map(esc).join(' · ');
  return `
    <li class="settings-member" data-invite-id="${invite.id}">
      <div class="settings-member__info">
        <span class="settings-member__name">${esc(primary)}</span>
        ${meta ? `<span class="settings-member__meta">${meta}</span>` : ''}
        <span class="settings-member__meta">${esc(t('settings.invites.expires', { date: dateText(invite.expires_at) }))}</span>
      </div>
      ${rowMenuHtml({
    // D10 (#2152): auch das Widerrufen ist destruktiv und steht im Mehr-Knopf.
    id: `settings-invite-menu-${invite.id}`,
    label: t('common.moreActionsNamed', { name: primary }),
    items: [{
      action: 'revoke-invite',
      icon: 'trash-2',
      danger: true,
      label: t('settings.invites.revoke'),
      attrs: { 'data-revoke-invite': invite.id, 'data-name': primary },
    }],
  })}
    </li>
  `;
}

function renderInviteList(container: HTMLElement, invites: FamilyInvite[]) {
  const list = container.querySelector<HTMLElement>('#invites-list');
  if (!list) return;
  list.replaceChildren();
  if (!invites.length) {
    list.appendChild(listNotice(t('settings.invites.empty')));
  } else {
    list.insertAdjacentHTML('beforeend', invites.map(inviteHtml).join(''));
  }
  window.lucide?.createIcons({ el: list });
  installPopoverMenus(list);
}

/**
 * Kopiert den Link und meldet ehrlich, ob es geklappt hat. Ohne HTTPS gibt es
 * navigator.clipboard gar nicht - dann bleibt das markierte Feld plus der alte
 * execCommand-Weg, und genau das ist der Normalfall einer selbstgehosteten
 * Instanz im Heimnetz.
 */
async function copyInviteLink(input: HTMLInputElement) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(input.value);
      return true;
    } catch { /* auf den Auswahl-Weg zurückfallen */ }
  }
  try {
    input.focus();
    input.select();
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

function bindInviteEvents(container: HTMLElement, initialInvites: FamilyInvite[]) {
  const list = container.querySelector<HTMLElement>('#invites-list');
  const addBtn = container.querySelector<HTMLButtonElement>('#add-invite-btn');
  if (!list || !addBtn) return;

  let invites = [...initialInvites];

  addBtn.hidden = false;
  addBtn.addEventListener('click', () => openInviteModal());

  function openInviteModal() {
    openModal({
      title: t('settings.invites.submit'),
      size: 'md',
      content: addInviteFormHtml(),
      onSave(panel) {
        const form = panel.querySelector('#add-invite-form');
        const output = panel.querySelector('#invite-link-output');
        const outputValue = panel.querySelector('#invite-link-value');
        const emailNote = panel.querySelector('#invite-email-note');
        const errorEl = panel.querySelector('#invite-error');

        // Startrechte (#869): das Feld waehlt eine Vorlage, der Hinweis darunter sagt,
        // was sie im MOMENT bedeutet. Ohne ihn waere "wie das Rollenprofil" eine
        // Angabe ueber etwas, das man nur auf einem anderen Blatt nachsehen kann -
        // und genau das Nachsehen unterbleibt beim Einladen.
        const presetSelect = panel.querySelector('#invite-permission-preset');
        const roleSelect = panel.querySelector('#invite-family-role');
        const presetHint = panel.querySelector('#invite-preset-hint');
        // Ein Rollenprofil aendert sich waehrend eines Formularaufrufs nicht, und
        // jeder Wechsel zwischen zwei Rollen wuerde es sonst erneut holen.
        const roleProfiles = new Map<string, RoleProfile | null>();

        async function updatePresetHint() {
          if (!presetSelect || !presetHint) return;
          const role = roleSelect?.value || 'other';
          // EIN KIND BEKOMMT DIE STARTRECHTE AUS DEM HINWEIS OBEN (R23): dieser
          // Satz sagte bei "wie das Rollenprofil" "sieht alle Module", zwei
          // Zeilen unter "startet ohne Budget". Fuer ein Kind nennt er deshalb
          // nur, was die Vorlage sperrt, und verweist auf die Startrechte.
          const child = role === 'child';
          if (presetSelect.value === 'restricted') {
            const names = (permissionCatalog?.invitePresets?.restrictedModules || []).map(moduleLabel);
            const base = names.length
              ? t('settings.invites.presetHintRestricted', { modules: names.join(', ') })
              : t('settings.invites.presetHintUnavailable');
            presetHint.textContent = child
              ? `${base} ${t('settings.invites.presetHintChildExtra')}`
              : appendCapabilityState(base, capabilityStateText('health_use_fasting', null, true));
            return;
          }
          if (!roleProfiles.has(role)) {
            try {
              roleProfiles.set(role, (await api.get(`/permissions/role/${encodeURIComponent(role)}`))?.data || null);
            } catch {
              // Kein Profil zu holen heisst nicht "kein Profil vorhanden": eine
              // Behauptung waere hier schlimmer als keine.
              roleProfiles.set(role, null);
            }
          }
          // Zwischen Anfrage und Antwort kann eine andere Rolle gewaehlt worden sein.
          if ((roleSelect?.value || 'other') !== role || presetSelect.value !== 'role') return;
          const profile = roleProfiles.get(role);
          const roleName = familyRoleLabel(role);
          if (!profile) {
            presetHint.textContent = t('settings.invites.presetHintUnavailable');
            return;
          }
          const denied = deniedModuleNames(profile.modules);
          if (child) {
            presetHint.textContent = denied.length
              ? `${t('settings.invites.presetHintRoleLimited', { role: roleName, modules: denied.join(', ') })} ${t('settings.invites.presetHintChildExtra')}`
              : t('settings.invites.presetHintRoleChild', { role: roleName });
            return;
          }
          const base = denied.length
            ? t('settings.invites.presetHintRoleLimited', { role: roleName, modules: denied.join(', ') })
            : t('settings.invites.presetHintRoleOpen', { role: roleName });
          presetHint.textContent = appendCapabilityState(
            base,
            // Ein neues Kinderkonto startet ohne Fasten (R20), was das Profil auch sagt.
            capabilityStateText('health_use_fasting', profile, profile.modules?.health === 'none' || role === 'child'),
          );
        }

        presetSelect?.addEventListener('change', updatePresetHint);
        roleSelect?.addEventListener('change', updatePresetHint);
        updatePresetHint();
        const syncChildHint = bindChildStartHint(panel, 'invite-family-role', 'invite-child-hint');

        panel.querySelector('#cancel-add-invite')?.addEventListener('click', () => closeModal());

        form.addEventListener('submit', async (event: Event) => {
          event.preventDefault();
          errorEl.hidden = true;
          // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/modal.js).
          if (reportFieldErrors(constraintErrors(form))) return;
          output.hidden = true;
          const sendEmail = panel.querySelector('#invite-send-email')?.checked === true;
          const payload = {
            username: panel.querySelector('#invite-username').value.trim(),
            display_name: panel.querySelector('#invite-display-name').value.trim(),
            email: panel.querySelector('#invite-email').value.trim(),
            family_role: panel.querySelector('#invite-family-role').value,
            permission_preset: panel.querySelector('#invite-permission-preset').value,
            system_admin: panel.querySelector('#invite-system-admin')?.checked === true,
            send_email: sendEmail,
          };

          const btn = panel.querySelector('[type=submit]');
          btn.disabled = true;
          try {
            const res = await auth.createInvite(payload);
            invites.unshift(res.data.invite);
            renderInviteList(container, invites);
            // Der Klartext-Token kommt nur aus dieser einen Antwort. Der Dialog
            // bleibt deshalb offen: wuerde er sich wie beim Mitglied-Anlegen
            // schliessen, waere der Link im selben Moment weg, in dem er entsteht.
            outputValue.value = `${window.location.origin}/join?token=${encodeURIComponent(res.data.token)}`;
            output.hidden = false;
            if (sendEmail) {
              emailNote.textContent = res.data.email_sent
                ? t('settings.invites.emailSent')
                : t('settings.invites.emailNotSent');
              emailNote.hidden = false;
            } else {
              emailNote.hidden = true;
            }
            // Das Formular tritt ab, der Fuss traegt jetzt den Link. KEIN Toast:
            // er lag ueber dem Label "Einladungslink", und die Meldung ist der
            // Link selbst.
            form.hidden = true;
            for (const el of panel.querySelectorAll('#cancel-add-invite, .modal-panel__footer [type=submit]')) el.hidden = true;
            for (const el of panel.querySelectorAll('#invite-done, #invite-link-copy')) el.hidden = false;
            window.lucide?.createIcons({ el: panel.querySelector('.modal-panel__footer') ?? output });
            outputValue.focus();
            outputValue.select();
          } catch (err) {
            // Der Fall des Servers (#1909): Benutzername ungueltig oder vergeben.
            showError(errorEl, errorSentence(err));
          } finally {
            btn.disabled = false;
          }
        });

        panel.querySelector('#invite-done')?.addEventListener('click', () => closeModal());
        panel.querySelector('#invite-link-copy')?.addEventListener('click', async () => {
          if (!outputValue.value) return;
          const copied = await copyInviteLink(outputValue);
          // Die Rueckmeldung steht am Link, nicht als Toast ueber dem Dialog.
          const status = panel.querySelector('#invite-copy-status');
          if (status) status.textContent = copied ? t('settings.invites.copied') : t('settings.invites.copyFailed');
        });
      },
    });
  }

  list.addEventListener('click', async (event) => {
    const btn = (event.target as Element).closest<HTMLElement>('[data-revoke-invite]');
    if (!btn) return;
    const id = Number(btn.dataset.revokeInvite);
    if (!await confirmModal(t('settings.invites.revokeConfirm'), {
      danger: true,
      confirmLabel: t('settings.invites.revoke'),
      detail: t('settings.invites.revokeConfirmDetail'),
    })) return;
    try {
      await auth.revokeInvite(id);
      invites = invites.filter((i) => i.id !== id);
      renderInviteList(container, invites);
      refocusAfterRender();
      window.yuvomi?.showToast(t('settings.invites.revoked'), 'default');
    } catch (err) {
      window.yuvomi?.showToast(errorSentence(err), 'danger');
    }
  });
}

async function loadInvites(container: HTMLElement) {
  const list = container.querySelector<HTMLElement>('#invites-list');
  if (!list) return;

  let invites!: FamilyInvite[];
  try {
    const res = await auth.getInvites();
    invites = res.data?.invites ?? [];
  } catch (err) {
    list.replaceChildren(listNotice(createRetryState({
      message: loadErrorSentence(err) ?? t('common.errorGeneric'),
      onRetry: () => loadInvites(container),
    })));
    return;
  }

  renderInviteList(container, invites);
  bindInviteEvents(container, invites);
}

function bindDeleteButtons(container: HTMLElement, currentUser: SettingsUser | null, users: FamilyMember[]) {
  container.querySelectorAll<HTMLButtonElement>('[data-delete-user]').forEach((btn) => {
    btn.replaceWith(btn.cloneNode(true));
  });
  container.querySelectorAll<HTMLButtonElement>('[data-delete-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.deleteUser!, 10);
      const name = btn.dataset.name;
      // Die Folgen stehen im Dialog, nicht in der Dokumentation. Was geschieht,
      // entscheidet der Server (#1381): ein Konto mit Spuren in geteilten Daten
      // wird deaktiviert, eines ohne wird geloescht. Der Dialog sagt beides,
      // statt die Kaskade als sichere Folge zu beschreiben. In einer
      // selbstgehosteten Instanz gibt es weder Support noch Undo.
      if (!await confirmModal(t('settings.removeMemberConfirm', { name }), {
        danger: true,
        confirmLabel: t('settings.removeMemberLabel'),
        detail: t('settings.removeMemberConfirmDetail', { name }),
      })) return;
      try {
        const res = await auth.deleteUser(id);
        const idx = users.findIndex((u) => u.id === id);
        if (res?.outcome === 'deactivated') {
          // Die Zeile bleibt und traegt die Marke. Rolle und Zeitpunkt wie der
          // Server sie gesetzt hat; die Liste liest sie beim naechsten Laden neu.
          if (idx !== -1) users[idx] = { ...users[idx], role: 'member', deactivated_at: new Date().toISOString() };
          window.yuvomi?.showToast(t('settings.memberDeactivatedToast', { name }), 'default');
        } else {
          if (idx !== -1) users.splice(idx, 1);
          window.yuvomi?.showToast(t('settings.memberDeletedToast', { name }), 'default');
        }
        repaintMembers(container, currentUser, users);
        // Der Knopf, an den der Dialog den Fokus zurueckgibt, ist eben
        // weggerendert worden.
        refocusAfterRender();
      } catch (err) {
        window.yuvomi?.showToast(errorSentence(err), 'danger');
      }
    });
  });
}

function bindEditButtons(container: HTMLElement, currentUser: SettingsUser | null, users: FamilyMember[]) {
  container.querySelectorAll<HTMLButtonElement>('[data-edit-user]').forEach((btn) => {
    btn.replaceWith(btn.cloneNode(true));
  });
  container.querySelectorAll<HTMLButtonElement>('[data-edit-user]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.editUser!, 10);
      const member = users.find((u) => u.id === id);
      if (member) openEditMemberModal(member, currentUser, users, container);
    });
  });
}

/**
 * Betreuende einer Person laden (#584). `null` heißt "nicht ermittelbar" und ist
 * absichtlich von "niemand" unterschieden: bei einem Ladefehler blendet das
 * Modal das Feld aus und rührt die gespeicherte Betreuung beim Speichern nicht
 * an - ein leer gerendertes Feld würde sie sonst kommentarlos entziehen.
 */
async function loadCaregiverIds(memberId: number): Promise<number[] | null> {
  try {
    const res = await api.get('/health/caregivers');
    return res?.data?.[memberId] ?? [];
  } catch {
    return null;
  }
}

async function openEditMemberModal(member: FamilyMember, currentUser: SettingsUser | null, users: FamilyMember[], container: HTMLElement) {
  const state = { avatarData: member.avatar_data ?? null };
  // Kommen die Betreuenden erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const context = captureOpenContext();
  const caregiverIds = await loadCaregiverIds(member.id);
  if (!isModalContextCurrent(context)) return;
  openModal({
    title: t('settings.editMemberTitle'),
    size: 'md',
    content: `
      <form id="edit-member-form" class="settings-form" novalidate>
        <div class="settings-profile-editor">
          ${avatarEditorHtml(member, 'edit-member')}
          <div class="settings-profile-editor__fields">
            <div class="form-group">
              <label class="form-label" for="edit-member-username">${t('settings.usernameLabel')}${REQUIRED_MARK}</label>
              <input class="form-input" type="text" id="edit-member-username" value="${esc(member.username)}" required autocomplete="off" />
            </div>
            <div class="form-group">
              <label class="form-label" for="edit-member-display-name">${t('settings.displayNameLabel')}${REQUIRED_MARK}</label>
              <input class="form-input" type="text" id="edit-member-display-name" value="${esc(member.display_name)}" required maxlength="128" />
            </div>
            <div class="form-group">
              <span class="form-label" id="edit-member-avatar-color-label">${t('settings.colorLabel')}</span>
              ${colorPickerHtml({ id: 'edit-member-avatar-color', value: member.avatar_color || USER_COLOR_DEFAULT, labelledBy: 'edit-member-avatar-color-label' })}
            </div>
          </div>
        </div>
        ${caregiverIds === null ? '' : `
        <div class="settings-member-caregivers">
          ${renderUserMultiSelect(
            users.filter((u) => u.id !== member.id),
            caregiverIds,
            'member_caregivers',
            'settings.healthCaregiversLabel',
          )}
          <p class="form-hint">${t('settings.healthCaregiversHint')}</p>
        </div>`}
        ${formRowsHtml([
          formRowHtml({
            label: t('settings.familyRoleLabel'), labelFor: 'edit-member-family-role',
            control: `<select class="form-input" id="edit-member-family-role">${buildFamilyRoleOptions(member.family_role)}</select>`,
          }),
          formRowHtml({
            label: t('settings.memberPhoneLabel'), labelFor: 'edit-member-phone', field: true,
            control: `<input class="form-input" type="tel" id="edit-member-phone" value="${esc(member.phone || '')}" maxlength="100" autocomplete="tel" />`,
          }),
          formRowHtml({
            label: t('settings.memberEmailLabel'), labelFor: 'edit-member-email', field: true,
            control: `<input class="form-input" type="email" id="edit-member-email" value="${esc(member.email || '')}" maxlength="200" autocomplete="email" />`,
          }),
          formRowHtml({
            label: t('settings.memberBirthDateLabel'), labelFor: 'edit-member-birth-date', labelId: 'edit-member-birth-date-label',
            description: t('settings.memberContactBirthdayHint'),
            // Wie im Geburtstags-Editor (#2095).
            control: birthDateControlHtml({
              id: 'edit-member-birth-date',
              value: member.birth_date || '',
              yearUnknown: member.birth_year_unknown,
            }),
          }),
          ssoAvailable ? switchRowHtml({
            id: 'edit-member-sso-only', label: t('settings.memberSsoOnlyLabel'),
            hint: t('settings.memberSsoOnlyEditHint'), checked: member.sso_only === true,
          }) : '',
          homeAssistantUserIdRowHtml('edit-member-ha-user-id', member.homeassistant_user_id),
          formRowHtml({
            label: t('settings.resetPasswordLabel'), labelFor: 'edit-member-password', field: true,
            attrs: { id: 'edit-member-password-group' },
            description: t('settings.resetPasswordHint'), descriptionId: 'edit-member-password-hint',
            control: `<input class="form-input" type="password" id="edit-member-password" minlength="8" autocomplete="new-password" aria-describedby="edit-member-password-hint" placeholder="${t('settings.resetPasswordPlaceholder')}" />`,
          }),
          switchRowHtml({
            id: 'edit-member-system-admin', label: t('settings.systemAdminLabel'),
            hint: t('settings.systemAdminHint'), checked: member.role === 'admin',
          }),
        ])}
        <div id="edit-member-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="edit-member-cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('settings.saveMember')}</button>
        </div>
      </form>
    `,
    onSave(panel) {
      wireColorPicker(panel);
      const fileInput = panel.querySelector('#edit-member-avatar-file');
      const errorEl = panel.querySelector('#edit-member-error');
      bindAvatarPicker(panel, 'edit-member');
      fileInput?.addEventListener('change', async () => {
        errorEl.hidden = true;
        const file = fileInput.files?.[0];
        // Das Feld ist ein Transportmittel, kein Zustand - sofort leeren, wie
        // beim Kachelbild (`quick-links-manager.js`). Bleibt der Dateiname
        // stehen, feuert `change` beim nächsten Griff zu DERSELBEN Datei nicht
        // mehr, und „nochmal anders zuschneiden" täte gar nichts.
        fileInput.value = '';
        try {
          const { pickCroppedImage } = await import('/utils/avatar-crop.ts');
          const avatarData = await pickCroppedImage(file);
          if (avatarData === undefined) return; // abgebrochen: bisheriges Bild bleibt
          state.avatarData = avatarData;
          setAvatarPreview(panel, '#edit-member-avatar-preview', {
            display_name: panel.querySelector('#edit-member-display-name')?.value || member.display_name,
            avatar_color: panel.querySelector('#edit-member-avatar-color')?.value || member.avatar_color,
            avatar_data: avatarData,
          });
        } catch (err) {
          // Die Pruefung des Bildes sagt ihren eigenen, uebersetzten Satz.
          showError(errorEl, (err as { name?: string; sentence?: string })?.name === 'ImageProblem' && (err as { sentence?: string }).sentence ? (err as { sentence: string }).sentence : t('common.errorGeneric'));
        }
      });

      panel.querySelector('#edit-member-avatar-remove')?.addEventListener('click', () => {
        state.avatarData = null;
        if (fileInput) fileInput.value = '';
        setAvatarPreview(panel, '#edit-member-avatar-preview', {
          display_name: panel.querySelector('#edit-member-display-name')?.value || member.display_name,
          avatar_color: panel.querySelector('#edit-member-avatar-color')?.value || member.avatar_color,
          avatar_data: null,
        });
      });

      if (caregiverIds !== null) bindUserMultiSelect(panel, 'member_caregivers');
      const memberBirthField = wireBirthDateField(panel, 'edit-member-birth-date');

      // Der Umschalter fuehrt das Passwortfeld in beide Richtungen (#847): an
      // versteckt es, aus macht es zur Pflicht - aber nur, wenn das Konto
      // gerade wirklich keines hat. Sonst verlangte das Formular ein neues
      // Passwort dafuer, dass man einen Umschalter zweimal beruehrt hat.
      const ssoToggle = panel.querySelector('#edit-member-sso-only');
      const pwGroup = panel.querySelector('#edit-member-password-group');
      const pwField = panel.querySelector('#edit-member-password');
      const syncSsoOnly = () => {
        const on = ssoToggle?.checked === true;
        if (pwGroup) pwGroup.hidden = on;
        if (pwField) {
          pwField.required = !on && member.sso_only === true;
          if (on) pwField.value = '';
        }
      };
      ssoToggle?.addEventListener('change', syncSsoOnly);
      syncSsoOnly();

      panel.querySelector('#edit-member-cancel')?.addEventListener('click', closeModal);
      panel.querySelector('#edit-member-form')?.addEventListener('submit', async (event: Event) => {
        event.preventDefault();
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/modal.js).
        if (reportFieldErrors(constraintErrors(event.currentTarget as HTMLFormElement))) return;
        const submitBtn = panel.querySelector('[type=submit]');
        errorEl.hidden = true;
        const birth = memberBirthField.read();
        if (birth.yearUnknown && !birth.complete) {
          showError(errorEl, t('birthdays.yearlessIncomplete'));
          return;
        }
        const birthDateRaw = birth.raw;
        if (!isDateInputValid(birthDateRaw)) {
          showError(errorEl, t('settings.memberBirthDateInvalid'));
          submitBtn.disabled = false;
          return;
        }
        const newPassword = panel.querySelector('#edit-member-password')?.value || '';
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const modalContext = captureModalContext();
        submitBtn.disabled = true;
        try {
          const res = await auth.updateUser(member.id, {
            username: panel.querySelector('#edit-member-username').value.trim(),
            display_name: panel.querySelector('#edit-member-display-name').value.trim(),
            avatar_color: panel.querySelector('#edit-member-avatar-color').value,
            avatar_data: state.avatarData,
            family_role: panel.querySelector('#edit-member-family-role').value,
            system_admin: panel.querySelector('#edit-member-system-admin').checked,
            phone: panel.querySelector('#edit-member-phone')?.value.trim() || null,
            email: panel.querySelector('#edit-member-email')?.value.trim() || null,
            birth_date: (birth.yearUnknown ? birth.date : parseDateInput(birthDateRaw)) || null,
            birth_year_unknown: birth.yearUnknown,
            ...(newPassword ? { password: newPassword } : {}),
            ...(ssoToggle ? { sso_only: ssoToggle.checked } : {}),
            // Nur ein geaenderter Wert: sonst loeste ein leeres Feld eine
            // Bindung, die der Server hier gar nicht anzeigt.
            ...(haUserIdChanged(panel, member) ? {
              homeassistant_user_id: panel.querySelector('#edit-member-ha-user-id').value.trim() || null,
            } : {}),
          });
          // Betreuung getrennt speichern: sie lebt im Gesundheitsmodul, nicht am
          // Nutzerdatensatz (#584).
          if (caregiverIds !== null) {
            await api.put(`/health/caregivers/${member.id}`, {
              caregiver_ids: getSelectedUserIds(panel, 'member_caregivers'),
            });
          }
          const idx = users.findIndex((u) => u.id === member.id);
          if (idx !== -1) users[idx] = res.user;
          if (currentUser?.id === member.id) Object.assign(currentUser!, res.user);
          closeModal({ force: true, context: modalContext });
          window.yuvomi?.showToast(t('settings.memberUpdatedToast', { name: res.user.display_name }), 'success');
          repaintMembers(container, currentUser, users);
        } catch (err) {
          // Ein anderer Admin hat das Mitglied inzwischen entfernt (#1909): der
          // Dialog hat nichts mehr zu speichern, die Liste zeigt den Stand.
          if (isGone(err)) {
            const idx = users.findIndex((u) => u.id === member.id);
            if (idx !== -1) users.splice(idx, 1);
            closeModal({ force: true, context: modalContext });
            window.yuvomi?.showToast(errorSentence(err), 'danger');
            repaintMembers(container, currentUser, users);
            return;
          }
          showError(errorEl, errorSentence(err));
        } finally {
          submitBtn.disabled = false;
        }
      });
    },
  });
}

/**
 * Haelt Passwortfeld und SSO-Umschalter im Neu-Formular im Einklang (#847).
 *
 * Vor allem `required`: ein ausgeblendetes Pflichtfeld laesst der Browser nicht
 * absenden und kann den Grund auch nicht anzeigen - das Formular waere ohne
 * sichtbare Ursache tot. Modul-Funktion und nicht lokal in `bindEvents`, weil
 * auch der Abbrechen-Weg das Formular zuruecksetzt und denselben Abgleich
 * braucht, dort aber weiter oben steht.
 */
function syncSsoOnlyField(container: HTMLElement) {
  const on = container.querySelector<HTMLInputElement>('#new-member-sso-only')?.checked === true;
  const group = container.querySelector<HTMLElement>('#new-member-password-group');
  const field = container.querySelector<HTMLInputElement>('#new-member-password');
  if (group) group.hidden = on;
  if (field) {
    field.required = !on;
    if (on) field.value = '';
  }
  // Ohne Passwort ist die E-Mail der einzige Weg, auf dem die erste
  // SSO-Anmeldung dieses Konto findet - ein gleicher Benutzername verknuepft
  // bewusst nicht. Der Server weist es sonst ab; das hier sagt es vorher.
  // Ausser der Administrator bindet das Konto gleich an einen HA-Benutzer.
  const email = /** @type {HTMLInputElement|null} */ (container.querySelector<HTMLInputElement>('#new-member-email'));
  const haUserId = /** @type {HTMLInputElement|null} */ (container.querySelector<HTMLInputElement>('#new-member-ha-user-id'))?.value.trim();
  if (email) email.required = on && !haUserId;
}

function haUserIdChanged(/** @type {Element} */ panel: Element, /** @type {{homeassistant_user_id?: string|null}} */ member: { homeassistant_user_id?: string | null }) {
  const field = /** @type {HTMLInputElement|null} */ (panel.querySelector<HTMLInputElement>('#edit-member-ha-user-id'));
  if (!field) return false;
  return field.value.trim().toLowerCase() !== (member.homeassistant_user_id || '');
}

function openAddMemberModal(container: HTMLElement, currentUser: SettingsUser | null, users: FamilyMember[]) {
  openModal({
    title: t('settings.newMemberTitle'),
    size: 'md',
    content: addMemberFormHtml(),
    onSave(panel) {
      wireColorPicker(panel);
      const form = panel.querySelector('#add-member-form');
      form.querySelector('#new-member-sso-only')
        ?.addEventListener('change', () => syncSsoOnlyField(panel));
      form.querySelector('#new-member-ha-user-id')
        ?.addEventListener('input', () => syncSsoOnlyField(panel));
      syncSsoOnlyField(panel);
      bindChildStartHint(panel, 'new-family-role', 'new-member-child-hint');
      panel.querySelector('#cancel-add-member')?.addEventListener('click', () => closeModal());

      form.addEventListener('submit', async (event: Event) => {
        event.preventDefault();
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/modal.js).
        if (reportFieldErrors(constraintErrors(form))) return;
        const errorEl = panel.querySelector('#member-error');
        errorEl.hidden = true;
        const birthDateRaw = panel.querySelector('#new-member-birth-date')?.value || '';
        if (!isDateInputValid(birthDateRaw)) {
          showError(errorEl, t('settings.memberBirthDateInvalid'));
          return;
        }

        const ssoOnly = panel.querySelector('#new-member-sso-only')?.checked === true;
        const data: Record<string, unknown> = {
          username: panel.querySelector('#new-username').value.trim(),
          display_name: panel.querySelector('#new-display-name').value.trim(),
          // Beides zugleich weist der Server ab - er kann nicht raten, welches
          // von beidem gemeint war.
          ...(ssoOnly ? { sso_only: true } : { password: panel.querySelector('#new-member-password').value }),
          avatar_color: panel.querySelector('#new-avatar-color').value,
          family_role: panel.querySelector('#new-family-role').value,
          system_admin: panel.querySelector('#new-system-admin')?.checked === true,
          phone: panel.querySelector('#new-member-phone')?.value.trim() || null,
          email: panel.querySelector('#new-member-email')?.value.trim() || null,
          birth_date: parseDateInput(birthDateRaw) || null,
        };
        const haUserId = panel.querySelector('#new-member-ha-user-id')?.value.trim();
        if (haUserId) /** @type {Record<string, unknown>} */ (data).homeassistant_user_id = haUserId;

        const btn = panel.querySelector('[type=submit]');
        const modalContext = captureModalContext();
        btn.disabled = true;
        try {
          const res = await auth.createUser(data);
          users.push(res.user);
          repaintMembers(container, currentUser, users);
          // Der Dialog gibt den Fokus beim Schliessen an "Mitglied hinzufuegen"
          // zurueck (modal.js) - kein Fall auf BODY wie beim Inline-Formular.
          closeModal({ force: true, context: modalContext });
          window.yuvomi?.showToast(t('settings.memberAddedToast', { name: res.user.display_name }), 'success');
        } catch (err) {
          showError(errorEl, errorSentence(err));
        } finally {
          btn.disabled = false;
        }
      });
    },
  });
}

function bindEvents(container: HTMLElement, currentUser: SettingsUser | null, users: FamilyMember[]) {
  const addMemberBtn = container.querySelector<HTMLButtonElement>('#add-member-btn');
  if (addMemberBtn) {
    addMemberBtn.hidden = false;
    addMemberBtn.addEventListener('click', () => openAddMemberModal(container, currentUser, users));
  }

  bindDeleteButtons(container, currentUser, users);
  bindResetLayoutButtons(container, currentUser);
  bindEditButtons(container, currentUser, users);
}

async function loadMembers(container: HTMLElement, currentUser: SettingsUser) {
  const list = container.querySelector<HTMLElement>('#members-list');
  if (!list) return;

  const reload = () => loadMembers(container, currentUser);

  let users!: FamilyMember[];
  try {
    const res = await auth.getUsers();
    users = res.data ?? [];
  } catch (err) {
    list.replaceChildren(listNotice(createRetryState({
      message: loadErrorSentence(err) ?? t('common.errorGeneric'),
      onRetry: reload,
    })));
    return;
  }

  renderMemberList(container, users, currentUser?.id, currentUser);
  bindEvents(container, currentUser, users);
  wireMemberOrder(container, currentUser, users);
  window.lucide?.createIcons({ el: container });
}

/**
 * Wer hat den zweiten Faktor, und verlangt der Haushalt ihn (#672)?
 *
 * Die Liste steht neben dem Schalter, weil beides zusammen erst eine
 * Entscheidung ergibt: eine Pflicht einzuschalten, ohne zu sehen, wen sie
 * trifft, ist ein Blindflug. Sie sperrt niemanden aus - sie verbietet das
 * Abschalten und stellt allen anderen einen Hinweis auf ihre Kontoseite.
 */
async function loadTwoFactorHousehold(container: HTMLElement) {
  const card   = container.querySelector<HTMLElement>('#two-factor-household-card');
  const toggle = container.querySelector<HTMLInputElement>('#two-factor-require');
  const list   = container.querySelector<HTMLElement>('#two-factor-members');
  const error  = container.querySelector<HTMLElement>('#two-factor-household-error');
  if (!card || !toggle || !list) return;

  let overview!: TwoFactorOverview;
  try {
    overview = await api.get('/auth/2fa/overview');
  } catch (err) {
    // Kein Admin (403) heisst: die Karte geht diesen Nutzer nichts an.
    card.remove();
    if ((err as { status?: number })?.status !== 403) showError(error, loadErrorSentence(err) ?? t('settings.loadError'));
    return;
  }

  toggle.checked  = overview.required === true;
  toggle.disabled = false;

  list.replaceChildren();
  list.insertAdjacentHTML('beforeend', overview.data.map((member) => `
    <li class="settings-2fa__member">
      <i data-lucide="${member.enabled ? 'shield-check' : 'shield-off'}" aria-hidden="true"
         class="settings-2fa__member-icon settings-2fa__member-icon--${member.enabled ? 'on' : 'off'}"></i>
      <span class="settings-2fa__member-name">${esc(member.display_name)}</span>
      <span class="settings-2fa__member-state">${member.enabled
        ? t('settings.twoFactorMemberOn')
        : t('settings.twoFactorMemberOff')}</span>
    </li>
  `).join(''));
  window.lucide?.createIcons({ el: list });

  toggle.addEventListener('change', async () => {
    const next = toggle.checked;
    toggle.disabled = true;
    clearError(error);
    try {
      await api.put('/auth/2fa/require', { required: next });
    } catch (err) {
      toggle.checked = !next;
      showError(error, errorSentence(err));
    } finally {
      toggle.disabled = false;
    }
  });
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams = {}) {
  // Ein Ausfall dieser Abfrage darf die Verwaltung nicht kosten: ohne Antwort
  // bleibt es beim bisherigen Formular mit Pflicht-Passwort.
  try {
    const ssoConfig = await api.get('/auth/oidc/config');
    ssoAvailable = ssoConfig?.enabled === true;
    homeAssistantSso = ssoAvailable && ssoConfig?.provider === 'homeassistant';
  } catch {
    ssoAvailable = false;
    homeAssistantSso = false;
  }
  // Derselbe Grundsatz wie darueber: faellt der Katalog aus, bleibt der Hinweis
  // unter den Startrechten ohne Modulnamen, aber das Formular funktioniert.
  try {
    permissionCatalog = (await api.get('/permissions/catalog'))?.data || null;
  } catch {
    permissionCatalog = null;
  }

  renderPage(container);
  await loadMembers(container, user || {});
  await loadTwoFactorHousehold(container);
  await loadInvites(container);
  window.lucide?.createIcons({ el: container });
}

// Der Avatar als Programm (test:initials): welche Zeichen ohne Bild auf der
// Scheibe stehen.
export const __test = { bindResetLayoutButtons, openEditMemberModal, openAddMemberModal, childStartHintHtml, bindChildStartHint, addMemberFormHtml, addInviteFormHtml, avatarHtml, memberHtml, inviteHtml, orderableIds, movedOrder, orderedMembers, wireMemberOrder, renderMemberList };
