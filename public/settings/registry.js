import { sortNavigationItems } from './module-order.js';
// Relativ und nicht '/permissions.js': diese Datei laden auch Node-Suiten ohne
// den Browser-Loader (test:frontend-audit, test:settings-copy, test:typography),
// und dort zeigte ein absoluter Pfad auf die Dateisystem-Wurzel. Im Browser
// loest beides auf dieselbe Adresse auf, es bleibt also EIN Rechte-Speicher.
import { canAccessNavModule } from '../permissions.js';
import { moduleDisplayLabel, resolveExtensionLabel } from '../utils/extension-i18n.js';

export const SETTINGS_STORAGE_KEY = 'yuvomi:settings:path';
export const LEGACY_SETTINGS_STORAGE_KEY = 'yuvomi:settings:tab';

const freezeEntries = (entries) => Object.freeze(entries.map((entry) => Object.freeze(entry)));

/**
 * DREI BEREICHE, JE MODUL EIN BLATT (Re-Critique 2026-09-27, A7 P1-3).
 *
 * Bis R10 lagen 32 Blaetter in vier Bereichen, und ein Modul war an bis zu fuenf
 * Orten eingestellt (Kalender: Termin-Vorgaben, Kalender-Abos, Feed-Abos,
 * Module > Kalender, Sync > Kalender). Jetzt gilt Apples Einstellungen > App:
 * Konto (meine Sachen), Haushalt (Administration) und Module - darin je Modul
 * EIN Blatt mit den Abschnitten "Fuer mich" und "Fuer den Haushalt".
 *
 * Die IDs bleiben der Pfad-Namensraum (`/settings/personal/...`,
 * `/settings/admin/...`): die Blaetter, die 1:1 weiterleben, behalten ihre
 * Adresse, und keine Lesezeichen gehen verloren. Nur die Beschriftung zeigt
 * den neuen Schnitt. Ein Bereich erscheint, sobald eines seiner Blaetter
 * sichtbar ist - `modules` ist deshalb nicht mehr adminOnly: Navigation und die
 * "Fuer mich"-Abschnitte von Kalender, Aufgaben und Gesundheit gehoeren allen.
 */
export const SETTINGS_DOMAINS = freezeEntries([
  { id: 'personal', labelKey: 'settings.domainAccount', icon: 'user', adminOnly: false },
  { id: 'admin', labelKey: 'settings.domainHousehold', icon: 'house', adminOnly: true },
  { id: 'modules', labelKey: 'settings.domainModules', icon: 'layout-grid', adminOnly: false },
]);

let extensionSettingsLeaves = [];
let extensionSettingsSections = [];

/** Refresh settings sheets from the same enabled module list used by navigation. */
export function setExtensionSettingsModules(modules) {
  const enabled = (Array.isArray(modules) ? modules : [])
    .filter((module) => module?.enabled && module.status === 'enabled' && module.settings?.entry);
  extensionSettingsLeaves = enabled.map((module) => Object.freeze({
    id: `extension-${module.id}`,
    domainId: 'modules',
    path: `/settings/modules/ext/${module.id}`,
    // Same icon as the navigation and the module list.
    icon: module.menu?.icon || module.icon || 'box',
    module: `third-party-${module.id}`,
    extensionModule: module,
  }));
  extensionSettingsSections = enabled.flatMap((module) => module.settings.sections.map((scope) => Object.freeze({
    id: `extension-${module.id}-${scope}`,
    sheetId: `extension-${module.id}`,
    scope,
    adminOnly: scope === 'household',
    // Ein Drittmodul unter /api/v1/modules/assets/: zur Laufzeit, nicht im Build.
    loader: () => import(/* @vite-ignore */ module.settings.entry),
  })));
}

export function extensionSettingsPaths() {
  return extensionSettingsLeaves.map((leaf) => leaf.path);
}

export function settingsLeafLabel(leaf, translate) {
  const module = leaf?.extensionModule;
  if (!module) return translate(leaf.labelKey);
  // Same name as the navigation unless the sheet has its own translated title.
  return resolveExtensionLabel(module.id, { labelKey: module.settings.labelKey, fallback: moduleDisplayLabel(module) });
}

/**
 * Die Unterzeile eines Blatts. `ssoOnlyDescriptionKey` ersetzt sie fuer ein
 * Konto ohne Passwort (#1703): "Konto" verspricht sonst ein Passwort, das das
 * Blatt diesem Konto gar nicht mehr anbietet. Wie bei der Passwort-Karte nur
 * auf ein ausdrueckliches `sso_only === true` aus GET /auth/me.
 * @param {object} leaf
 * @param {(key: string) => string} translate
 * @param {{ sso_only?: boolean }|null} [user]
 * @returns {string}
 */
export function settingsLeafDescription(leaf, translate, user = null) {
  if (leaf?.extensionModule?.description) return leaf.extensionModule.description;
  const key = (user?.sso_only === true && leaf?.ssoOnlyDescriptionKey) || leaf?.descriptionKey;
  return key ? translate(key) : '';
}

function allSettingsLeaves() { return [...SETTINGS_LEAVES, ...extensionSettingsLeaves]; }
function allSettingsSections() { return [...SETTINGS_SECTIONS, ...extensionSettingsSections]; }

/** Reichweite eines Abschnitts: meine Vorgaben oder die des ganzen Haushalts. */
export const SETTINGS_SCOPES = Object.freeze(['mine', 'household']);

/**
 * DIE ABSCHNITTE - jedes Blatt von vor R10 ist genau einer (gleiche `id`,
 * gleicher Loader, gleiche Rechte, gleiche Datenhaltung), ausser
 * `modules-options`, das in einen Abschnitt je Modul zerfaellt (`part`).
 * `sheetId` sagt, in welchem Blatt er steht, `scope`, fuer wen er gilt.
 *
 * `options` - DIE EINZELNEN EINSTELLUNGEN fuer die Stichwortsuche (Critique
 * 2026-09-26, A7 P1). Jede Option ist der i18n-Schluessel ihrer SICHTBAREN
 * Beschriftung im Abschnitt - daraus entsteht der Treffer, und dieselbe
 * Beschriftung sucht die Shell nach dem Sprung im Blatt, um die Stelle zu
 * zeigen (shell.js, revealSettingsOption). Als Objekt: `also` sind weitere
 * Schluessel, die nur mitgesucht werden (die drei Werte des Theme-Segments),
 * `terms` Produktnamen, die in keiner Sprache uebersetzt werden (Mealie,
 * CalDAV) und deshalb kein Schluessel sind. `synonyms` ist ein Schluessel mit
 * den Woertern, die man in der eigenen Sprache dafuer tippt (R23). `test:settings-copy` haelt, dass
 * jeder Schluessel in SEINEM Abschnitt gerendert wird.
 *
 * `labelKey`/`descriptionKey` sind die Namen der frueheren Blaetter: die Suche
 * findet "Feed-Abos" oder "Kalender-Synchronisation" weiter und springt an den
 * Abschnitt.
 *
 * `adminOnly` UND `loader` stehen je Eintrag direkt hintereinander:
 * test:settings-admin-gate liest genau diese Form aus dem Quelltext.
 */
export const SETTINGS_SECTIONS = freezeEntries([
  // ── Konto ──────────────────────────────────────────────────────────────────
  {
    id: 'personal-account',
    sheetId: 'personal-account',
    scope: 'mine',
    labelKey: 'settings.pageAccount',
    descriptionKey: 'settings.pageAccountDescription',
    options: [
      'settings.displayNameLabel',
      'settings.colorLabel',
      { key: 'settings.contactDetailsLegend', also: ['settings.memberPhoneLabel', 'settings.memberEmailLabel', 'settings.memberBirthDateLabel'] },
      { key: 'settings.changePassword', synonyms: 'settingsSynonyms.password' },
      { key: 'settings.twoFactorTitle', terms: ['2FA', 'TOTP'] },
      { key: 'passkeys.title', terms: ['WebAuthn', 'FIDO'] },
      'settings.otherSessionsTitle',
      { key: 'settings.oidcLinkTitle', terms: ['SSO', 'OIDC'] },
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-account.js'),
  },
  {
    id: 'personal-appearance',
    sheetId: 'personal-appearance',
    scope: 'mine',
    labelKey: 'settings.pageAppearance',
    descriptionKey: 'settings.pageAppearanceDescription',
    options: [
      { key: 'settings.sectionDesign', also: ['settings.themeSystem', 'settings.themeLight', 'settings.themeDark'], synonyms: 'settingsSynonyms.theme' },
      'settings.localeLabel',
      'settings.dataLanguageLabel',
      'settings.regionLabel',
      'settings.currencyLabel',
      { key: 'settings.timezoneLabel', synonyms: 'settingsSynonyms.timezone' },
      'settings.dateFormatLabel',
      { key: 'settings.timeFormatLabel', synonyms: 'settingsSynonyms.timeFormat' },
      'settings.sectionModuleColors',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-appearance.js'),
  },
  {
    id: 'personal-device',
    sheetId: 'personal-device',
    scope: 'mine',
    labelKey: 'settings.pageDevice',
    descriptionKey: 'settings.pageDeviceDescription',
    options: [
      { key: 'settings.pwaInstallTitle', terms: ['PWA'], synonyms: 'settingsSynonyms.install' },
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-device.js'),
  },
  {
    // Geraetelokal wie die Installation (R19): Wand-Modus und Bildschirmschoner
    // stehen im Blatt "Dieses Geraet", gerendert von personal-appearance.js.
    id: 'device-display',
    sheetId: 'personal-device',
    scope: 'mine',
    labelKey: 'settings.sectionDeviceDisplay',
    descriptionKey: 'settings.wallModeHint',
    options: [
      { key: 'settings.wallModeLabel', synonyms: 'settingsSynonyms.wallMode' },
      'settings.nightHoursLabel',
      'settings.screensaverIdleLabel',
      'settings.screensaverClockLabel',
      'settings.screensaverCoverLabel',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-appearance.js'),
    props: { part: 'device' },
  },
  {
    id: 'personal-notifications',
    sheetId: 'personal-notifications',
    scope: 'mine',
    labelKey: 'settings.pageNotifications',
    descriptionKey: 'settings.pageNotificationsDescription',
    options: [
      { key: 'settings.pushToggleTitle', synonyms: 'settingsSynonyms.push' },
      { key: 'settings.notificationChannelsTitle', terms: ['ntfy', 'Gotify', 'Webhook'] },
      // Die Einkaufsliste an einen Webhook (#2502): die Suche muss den Weg
      // dorthin kennen, die Einstellung steht auf dieser Seite.
      { key: 'settings.shoppingWebhookUrl', terms: ['Webhook', 'n8n', 'Home Assistant'] },
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/notifications.js'),
  },
  {
    id: 'personal-weather',
    sheetId: 'personal-weather',
    scope: 'mine',
    labelKey: 'settings.pageWeather',
    descriptionKey: 'settings.pageWeatherDescription',
    options: [
      'settings.personalWeatherTitle',
      'settings.weatherAutoLocateLabel',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-weather.js'),
  },

  // ── Haushalt ───────────────────────────────────────────────────────────────
  {
    id: 'admin-family',
    sheetId: 'admin-family',
    scope: 'household',
    labelKey: 'settings.pageFamilyRoles',
    descriptionKey: 'settings.pageFamilyRolesDescription',
    options: [
      'settings.sectionFamily',
      'settings.invites.title',
      { key: 'settings.twoFactorTitle', also: ['settings.twoFactorRequireLabel'], terms: ['2FA'] },
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-family.js'),
  },
  {
    id: 'admin-permissions',
    sheetId: 'admin-permissions',
    scope: 'household',
    labelKey: 'settings.pagePermissions',
    descriptionKey: 'settings.pagePermissionsDescription',
    options: [
      'settings.permCapabilitiesHeading',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-permissions.js'),
  },
  {
    // Ein Wandtablett anzulegen heisst, einem Geraet dauerhaft Zugang zum
    // Haushalt zu geben; jede Route des Blatts traegt `requireAdmin` (#1208).
    id: 'admin-displays',
    sheetId: 'admin-displays',
    scope: 'household',
    labelKey: 'settings.pageDisplays',
    descriptionKey: 'settings.pageDisplaysDescription',
    options: [
      'settings.displayPairingCodeLabel',
      'settings.displayScreensaverLabel',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-displays.js'),
  },
  {
    id: 'admin-email',
    sheetId: 'admin-email',
    scope: 'household',
    labelKey: 'settings.pageEmail',
    descriptionKey: 'settings.pageEmailDescription',
    options: [
      { key: 'email.host', terms: ['SMTP'] },
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-email.js'),
  },
  {
    id: 'admin-backup',
    sheetId: 'admin-backup',
    scope: 'household',
    labelKey: 'settings.pageBackupRestore',
    descriptionKey: 'settings.pageBackupRestoreDescription',
    options: [
      'settings.backupDownloadTitle',
      'settings.backupRestoreTitle',
      'settings.backupSchedulerTitle',
      'settings.backupWebdavEnabled',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-backup.js'),
  },
  {
    id: 'admin-system',
    sheetId: 'admin-system',
    scope: 'household',
    labelKey: 'settings.pageSystem',
    descriptionKey: 'settings.pageSystemDescription',
    options: [
      'settings.appNameLabel',
      'settings.systemVersionLabel',
      'settings.diagnosticsTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-system.js'),
  },
  {
    id: 'admin-api',
    sheetId: 'admin-api',
    scope: 'household',
    labelKey: 'settings.pageApiAccess',
    descriptionKey: 'settings.pageApiAccessDescription',
    options: [
      'settings.apiTokensTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-api.js'),
  },
  {
    // Serverweite Dienstanbindung, deren Zugangsdaten der Browser nie sieht (#693).
    id: 'admin-immich',
    sheetId: 'admin-integrations',
    scope: 'household',
    labelKey: 'settings.pageImmich',
    descriptionKey: 'settings.pageImmichDescription',
    options: [
      'settings.immichServerUrl',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-immich.js'),
  },
  {
    // Der Haushalts-Standardstandort des Wetters - eine haushaltweite Quelle;
    // das Gegenstueck je Mitglied ist `personal-weather` im Konto.
    id: 'admin-weather',
    sheetId: 'admin-integrations',
    scope: 'household',
    labelKey: 'settings.pageHouseholdWeather',
    descriptionKey: 'settings.pageHouseholdWeatherDescription',
    options: [
      'settings.weatherTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-weather.js'),
  },

  // ── Module: Querschnitt ────────────────────────────────────────────────────
  {
    // Der EINE Ort, an dem ein Modul fuer den Haushalt an- und ausgeht. Die
    // Modulblaetter zeigen den Zustand und verlinken hierher (shell.js,
    // Statuszeile) - kein Schalter steht doppelt (A7 P1-3).
    id: 'modules-active',
    sheetId: 'modules-active',
    scope: 'household',
    labelKey: 'settings.pageActiveModules',
    descriptionKey: 'settings.pageActiveModulesDescription',
    options: [
      'settings.activeModulesTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-active.js'),
  },
  {
    // Reihenfolge und Mobil-Slots sind per-user (cfgUserSet, kein Admin-Check in
    // server/routes/preferences.js) - das Blatt gehoert allen.
    id: 'modules-navigation',
    sheetId: 'modules-navigation',
    scope: 'mine',
    labelKey: 'settings.pageNavigation',
    descriptionKey: 'settings.pageNavigationDescription',
    options: [
      'settings.desktopNavigationTitle',
      'settings.mobileNavigationTitle',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/modules-navigation.js'),
  },
  {
    // Ein Modul ist Code vom selben Ursprung, der mit der Sitzung jedes
    // Mitglieds laeuft, das es oeffnet. Es ueber die Oberflaeche zu
    // installieren ist dasselbe wie einen Ordner auf den Server zu kopieren -
    // jede Route traegt `requireAdmin` (server/routes/modules.js).
    id: 'modules-install',
    sheetId: 'modules-install',
    scope: 'household',
    labelKey: 'settings.pageInstallModule',
    descriptionKey: 'settings.pageInstallModuleDescription',
    options: [
      { key: 'settings.installModuleGithubTitle', terms: ['GitHub'] },
      { key: 'settings.installModuleZipTitle', terms: ['ZIP'] },
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-install.js'),
  },

  // ── Module: je Modul ein Blatt ─────────────────────────────────────────────
  {
    // Die Nachfrist der Stichtag-Kachel ist haushaltweit und admin-only (#969).
    id: 'modules-countdowns',
    sheetId: 'module-dashboard',
    scope: 'household',
    labelKey: 'settings.pageCountdownsModule',
    descriptionKey: 'settings.pageCountdownsModuleDescription',
    options: [
      'settings.countdownGraceDaysTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-countdowns.js'),
  },
  {
    // `calendar_default_reminders` und `calendar_default_assign_me` schreiben per
    // `cfgUserSet` pro Nutzer (Critique 2026-07-27).
    id: 'personal-calendar',
    sheetId: 'module-calendar',
    scope: 'mine',
    labelKey: 'settings.pageCalendarDefaults',
    descriptionKey: 'settings.pageCalendarDefaultsDescription',
    options: [
      'settings.calendarAssignMeLabel',
      'settings.calendarDefaultTargetLabel',
      'settings.calendarDefaultRemindersLabel',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-calendar.js'),
  },
  {
    // Der Server ist hier eigentuemerbasiert: `GET /calendar/subscriptions`
    // liefert `shared = 1 OR created_by = ich`, PATCH/DELETE/sync antworten 403
    // fuer fremde Abos - jedes Mitglied verwaltet sein eigenes Abo (#772).
    id: 'personal-calendar-subscriptions',
    sheetId: 'module-calendar',
    scope: 'mine',
    labelKey: 'settings.pageCalendarSubscriptions',
    descriptionKey: 'settings.pageCalendarSubscriptionsDescription',
    options: [
      { key: 'settings.ics.title', terms: ['ICS', 'iCal'] },
      'settings.calendarImport.title',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-calendar-subscriptions.js'),
  },
  {
    // Beide Feed-Tokens haengen an der eigenen users-Zeile, beide Routen tragen
    // bewusst keinen Admin-Check (#770).
    id: 'personal-feeds',
    sheetId: 'module-calendar',
    scope: 'mine',
    labelKey: 'settings.pageFeeds',
    descriptionKey: 'settings.pageFeedsDescription',
    // Nur noch der Kalender-Feed (R14, A7 P2-3): die Exporte der anderen
    // Module stehen im Blatt ihres Moduls (`feed-*` unten), dieselbe Datei
    // rendert je Abschnitt einen Feed (`props.part`).
    options: [
      { key: 'settings.feedExportTitle', terms: ['ICS', 'iCal'] },
      'settings.feedExportShowAssignees',
      'settings.feedExportIncludeBirthdays',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.js'),
    props: { part: 'calendar' },
  },
  {
    id: 'feed-birthdays',
    sheetId: 'module-calendar',
    scope: 'mine',
    labelKey: 'settings.birthdayFeedTitle',
    descriptionKey: 'settings.birthdayFeedDescription',
    options: [{ key: 'settings.birthdayFeedTitle', terms: ['ICS', 'iCal', 'Home Assistant'] }],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.js'),
    props: { part: 'birthdays' },
  },
  {
    id: 'modules-calendar',
    sheetId: 'module-calendar',
    scope: 'household',
    labelKey: 'settings.pageCalendarModule',
    descriptionKey: 'settings.pageCalendarModuleDescription',
    options: [
      'settings.calendarDurationTitle',
      'settings.weekStartTitle',
      'settings.holidayPublicLabel',
      'settings.holidaySchoolLabel',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-calendar.js'),
  },
  {
    // CalDAV und Google/Apple haengen an Zugangsdaten des Haushalts, ihre
    // Routen tragen `requireAdmin`.
    id: 'sync-calendar',
    // EIN EIGENES BLATT (R23 D14, Critique G6 P2: Kalender-Blatt 3473px, 12
    // Karten). Konten, Anbieter und die nachtraegliche Zuweisung sind eine
    // eigene Aufgabe des Haushalts, keine Vorgabe des Kalenders.
    sheetId: 'module-calendar-sync',
    scope: 'household',
    labelKey: 'settings.pageSyncCalendar',
    descriptionKey: 'settings.pageSyncCalendarDescription',
    options: [
      { key: 'settings.caldavTitle', terms: ['CalDAV', 'Nextcloud'] },
      { key: 'settings.moreProviders', terms: ['Google', 'Apple', 'iCloud', 'Outlook'] },
      'settings.sync.backfillTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/sync-calendar.js'),
  },
  {
    // Vorlauf, Ueberstunden und Wochenstunden haengen an der eigenen users-
    // Zeile (server/routes/schedule-preferences.js), die Route traegt keinen
    // Admin-Check. Bis R14 stand das als Karte im Tab "Auswertung"
    // (Re-Critique 2026-09-28, A2 P2-3).
    id: 'personal-schedule',
    sheetId: 'module-schedule',
    scope: 'mine',
    labelKey: 'schedule.mySettings',
    descriptionKey: 'settings.pageScheduleMineDescription',
    options: [
      'schedule.reminderToggle',
      'schedule.overtimeTrackingToggle',
      'schedule.weeklyHoursLabel',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-schedule.js'),
  },
  {
    id: 'options-schedule',
    sheetId: 'module-schedule',
    scope: 'household',
    labelKey: 'settings.scheduleTemplatesTitle',
    descriptionKey: 'settings.scheduleTemplatesHint',
    options: [
      'settings.scheduleTemplatesTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-options.js'),
    props: { part: 'schedule' },
  },
  {
    // `tasks_default_target` schreibt per `cfgUserSet` pro Nutzer: in welche
    // Erinnerungsliste MEINE neuen Aufgaben laufen, entscheide ich (#695).
    id: 'personal-tasks',
    sheetId: 'module-tasks',
    scope: 'mine',
    labelKey: 'settings.pageTaskDefaults',
    descriptionKey: 'settings.pageTaskDefaultsDescription',
    options: [
      'settings.tasksDefaultVisibilityLabel',
      'settings.tasksDefaultLockedLabel',
      'settings.tasksDefaultTargetLabel',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-tasks.js'),
  },
  {
    id: 'options-tasks',
    sheetId: 'module-tasks',
    scope: 'household',
    labelKey: 'settings.tasksSubtasksExpandedTitle',
    descriptionKey: 'settings.tasksSubtasksExpandedHint',
    options: [
      'settings.tasksSubtasksExpandedLabel',
      'settings.tasksShowCreatorLabel',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-options.js'),
    props: { part: 'tasks' },
  },
  {
    // Welche Erinnerungslisten der Haushalt abgleicht, entscheidet der Admin.
    id: 'sync-reminders',
    sheetId: 'module-tasks',
    scope: 'household',
    labelKey: 'settings.pageSyncReminders',
    descriptionKey: 'settings.pageSyncRemindersDescription',
    options: [
      'settings.caldavSyncReminders',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/sync-reminders.js'),
  },
  {
    id: 'modules-kitchen',
    sheetId: 'module-kitchen',
    scope: 'household',
    labelKey: 'settings.pageKitchen',
    descriptionKey: 'settings.pageKitchenDescription',
    options: [
      'settings.mealTypesLabel',
      'settings.mealTypeNamesLabel',
      { key: 'settings.recipeProvidersTitle', terms: ['Mealie', 'Tandoor'] },
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-kitchen.js'),
  },
  {
    id: 'sync-contacts',
    sheetId: 'module-contacts',
    scope: 'household',
    labelKey: 'settings.pageSyncContacts',
    descriptionKey: 'settings.pageSyncContactsDescription',
    options: [
      { key: 'settings.cardavTitle', terms: ['CardDAV', 'Nextcloud'] },
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/sync-contacts.js'),
  },
  {
    id: 'options-budget',
    sheetId: 'module-budget',
    scope: 'household',
    labelKey: 'settings.budgetModeTitle',
    descriptionKey: 'settings.budgetModeHint',
    options: [
      'settings.budgetModePersonalLabel',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-options.js'),
    props: { part: 'budget' },
  },
  {
    // Dateiname und ID bleiben `documents-*`: interne Bezeichner, die sonst den
    // sw.js-Precache und zwei Test-Dateien mitziehen.
    id: 'documents-storage',
    sheetId: 'module-documents',
    scope: 'household',
    labelKey: 'settings.pageDocumentStorage',
    descriptionKey: 'settings.pageDocumentStorageDescription',
    options: [
      { key: 'settings.documentStorageWebdavTitle', terms: ['Nextcloud'] },
      'settings.documentStorageGoogleDriveTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/documents-storage.js'),
  },
  {
    id: 'documents-dms',
    sheetId: 'module-documents',
    scope: 'household',
    labelKey: 'settings.pageDocumentDms',
    descriptionKey: 'settings.pageDocumentDmsDescription',
    options: [
      { key: 'settings.dmsTitle', terms: ['Paperless'] },
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/documents-dms.js'),
  },
  {
    id: 'documents-live-folders',
    sheetId: 'module-documents',
    scope: 'household',
    labelKey: 'settings.liveFolders.title',
    descriptionKey: 'settings.liveFolders.description',
    options: ['settings.liveFolders.tags', 'settings.liveFolders.tokenMode', 'settings.liveFolders.displayFields'],
    adminOnly: false,
    loader: () => import('/settings/pages/documents-live-folders.js'),
  },
  {
    id: 'options-housekeeping',
    sheetId: 'module-housekeeping',
    scope: 'household',
    labelKey: 'settings.housekeepingPaymentsTitle',
    descriptionKey: 'settings.housekeepingPaymentTasksHint',
    options: [
      'settings.housekeepingPaymentTasksLabel',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-options.js'),
    props: { part: 'housekeeping' },
  },
  {
    // Ohne den frueheren Schalter "Belohnungen aktivieren": der war ein
    // zweiter An/Aus neben Aktive Module (A7 P1-3).
    id: 'modules-rewards',
    sheetId: 'module-rewards',
    scope: 'household',
    labelKey: 'settings.pageRewardsModule',
    descriptionKey: 'settings.sheetRewardsDescription',
    options: [
      'settings.rewardsApprovalLabel',
      'settings.rewardsLateDecayLabel',
      'settings.rewardsDefaultPointsLabel',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-rewards.js'),
  },
  {
    // Ob ICH den Zyklus sehen will, entscheide ich (#760) - ob der Haushalt ihn
    // fuehrt, steht in `options-health` darunter.
    id: 'personal-health',
    sheetId: 'module-health',
    scope: 'mine',
    labelKey: 'settings.pageHealthPersonal',
    descriptionKey: 'settings.pageHealthPersonalDescription',
    options: [
      'settings.healthCyclePersonalLabel',
      // Die Zyklusvorgaben wohnen im Dialog der Zyklusseite; das Blatt fuehrt
      // dorthin, und die Suche findet den Weg ueber den Satz davor, der die
      // Vorgaben aufzaehlt (R21, D7). Beides steht auf dem Blatt
      // (test:settings-copy).
      { key: 'health.cycle.settings.title', also: ['settings.healthCycleSettingsHint'] },
      'settings.healthPreventionNotifyCaregiversLabel',
      'settings.healthVisibilityTitle',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-health.js'),
  },
  {
    id: 'options-health',
    sheetId: 'module-health',
    scope: 'household',
    labelKey: 'health.tabs.cycle',
    descriptionKey: 'settings.healthCycleHint',
    options: [
      'settings.healthCycleEnableLabel',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-options.js'),
    props: { part: 'health' },
  },
  {
    // Der Vorsorge-Typregister ist ein Haushaltskatalog ohne Voreinstellung (D2).
    id: 'modules-health',
    sheetId: 'module-health',
    scope: 'household',
    labelKey: 'settings.pageHealthModule',
    descriptionKey: 'settings.pageHealthModuleDescription',
    options: [
      'settings.healthPreventionTypesTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-health.js'),
  },
  // DIE EXPORTE STEHEN IM BLATT IHRES MODULS (R14, A7 P2-3). Oma Ingrid sucht
  // den Schichtplan-Export im Blatt Schichtplan, nicht unter Kalender. Jeder
  // Token haengt an der eigenen users-Zeile, keine Route traegt einen
  // Admin-Check (#770) - deshalb "Fuer mich". Inventar und Entsorgung hatten
  // kein Blatt; ihr Feed ist ihr erster Abschnitt.
  {
    id: 'feed-schedule',
    sheetId: 'module-schedule',
    scope: 'mine',
    labelKey: 'settings.scheduleFeedTitle',
    descriptionKey: 'settings.scheduleFeedDescription',
    options: [{ key: 'settings.scheduleFeedTitle', terms: ['ICS', 'iCal'] }],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.js'),
    props: { part: 'schedule' },
  },
  {
    id: 'feed-cycle',
    sheetId: 'module-health',
    scope: 'mine',
    labelKey: 'settings.cycleFeedTitle',
    descriptionKey: 'settings.cycleFeedDescription',
    options: [{ key: 'settings.cycleFeedTitle', terms: ['ICS', 'iCal'] }],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.js'),
    props: { part: 'cycle' },
  },
  {
    id: 'feed-inventory',
    sheetId: 'module-inventory',
    scope: 'mine',
    labelKey: 'settings.inventoryFeedTitle',
    descriptionKey: 'settings.inventoryFeedDescription',
    options: [{ key: 'settings.inventoryFeedTitle', terms: ['ICS', 'iCal'] }],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.js'),
    props: { part: 'inventory' },
  },
  {
    id: 'feed-waste',
    sheetId: 'module-waste',
    scope: 'mine',
    labelKey: 'settings.wasteFeedTitle',
    descriptionKey: 'settings.wasteFeedDescription',
    options: [{ key: 'settings.wasteFeedTitle', terms: ['ICS', 'iCal'] }],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.js'),
    props: { part: 'waste' },
  },
]);

/**
 * DIE BLAETTER - was die Seitenleiste und die Wurzel zeigen und was der Router
 * als Route kennt (`SETTINGS_LEAVES.map(({ path }) => ...)`, router.js). Ein
 * Blatt hat keine eigenen Rechte: es ist sichtbar, sobald einer seiner
 * Abschnitte es ist. Die Abschnitte stehen in SETTINGS_SECTIONS (Reihenfolge
 * dort = Reihenfolge im Blatt, "Fuer mich" vor "Fuer den Haushalt").
 *
 * `module` macht ein Blatt zum Modulblatt: Markenfarbe (shell.js,
 * createLeafMark), Statuszeile des Moduls und die Scope-Ueberschriften.
 */
export const SETTINGS_LEAVES = freezeEntries([
  // Konto
  { id: 'personal-account', domainId: 'personal', path: '/settings/personal/account', labelKey: 'settings.pageAccount', descriptionKey: 'settings.pageAccountDescription', ssoOnlyDescriptionKey: 'settings.pageAccountDescriptionSsoOnly', icon: 'circle-user' },
  { id: 'personal-appearance', domainId: 'personal', path: '/settings/personal/appearance', labelKey: 'settings.pageAppearance', descriptionKey: 'settings.pageAppearanceDescription', icon: 'palette' },
  { id: 'personal-device', domainId: 'personal', path: '/settings/personal/device', labelKey: 'settings.pageDevice', descriptionKey: 'settings.pageDeviceDescription', icon: 'smartphone' },
  { id: 'personal-notifications', domainId: 'personal', path: '/settings/personal/notifications', labelKey: 'settings.pageNotifications', descriptionKey: 'settings.pageNotificationsDescription', icon: 'bell' },
  { id: 'personal-weather', domainId: 'personal', path: '/settings/personal/weather', labelKey: 'settings.pageWeather', descriptionKey: 'settings.pageWeatherDescription', icon: 'cloud-sun' },
  // Haushalt
  { id: 'admin-family', domainId: 'admin', path: '/settings/admin/family', labelKey: 'settings.pageFamilyRoles', descriptionKey: 'settings.pageFamilyRolesDescription', icon: 'users' },
  { id: 'admin-permissions', domainId: 'admin', path: '/settings/admin/permissions', labelKey: 'settings.pagePermissions', descriptionKey: 'settings.pagePermissionsDescription', icon: 'shield-check' },
  { id: 'admin-displays', domainId: 'admin', path: '/settings/admin/displays', labelKey: 'settings.pageDisplays', descriptionKey: 'settings.pageDisplaysDescription', icon: 'tablet-smartphone' },
  { id: 'admin-email', domainId: 'admin', path: '/settings/admin/email', labelKey: 'settings.pageEmail', descriptionKey: 'settings.pageEmailDescription', icon: 'mail' },
  { id: 'admin-backup', domainId: 'admin', path: '/settings/admin/backup', labelKey: 'settings.pageBackupRestore', descriptionKey: 'settings.pageBackupRestoreDescription', icon: 'database-backup' },
  { id: 'admin-system', domainId: 'admin', path: '/settings/admin/system', labelKey: 'settings.pageSystem', descriptionKey: 'settings.pageSystemDescription', icon: 'info' },
  { id: 'admin-api', domainId: 'admin', path: '/settings/admin/api', labelKey: 'settings.pageApiAccess', descriptionKey: 'settings.pageApiAccessDescription', icon: 'key-round' },
  { id: 'admin-integrations', domainId: 'admin', path: '/settings/admin/integrations', labelKey: 'settings.pageIntegrations', descriptionKey: 'settings.pageIntegrationsDescription', icon: 'plug' },
  // Module - in der Reihenfolge der Seitenleiste ohne eigene Anordnung
  // (settingsSheetsForDomain sortiert nach Gruppe und Haushalts-Reihenfolge).
  { id: 'modules-active', domainId: 'modules', path: '/settings/modules/active', labelKey: 'settings.pageActiveModules', descriptionKey: 'settings.pageActiveModulesDescription', icon: 'toggle-right' },
  { id: 'modules-navigation', domainId: 'modules', path: '/settings/modules/navigation', labelKey: 'settings.pageNavigation', descriptionKey: 'settings.pageNavigationDescription', icon: 'panel-left' },
  { id: 'module-dashboard', domainId: 'modules', path: '/settings/modules/overview', labelKey: 'nav.dashboard', descriptionKey: 'settings.sheetDashboardDescription', icon: 'layout-dashboard', module: 'dashboard' },
  { id: 'module-calendar', domainId: 'modules', path: '/settings/modules/calendar', labelKey: 'nav.calendar', descriptionKey: 'settings.sheetCalendarDescription', icon: 'calendar', module: 'calendar' },
  // Direkt hinter dem Kalender (gleiches Modul, stabile Sortierung), eigene
  // Adresse: die OAuth-Rueckkehr und die Alt-Pfade landen hier.
  { id: 'module-calendar-sync', domainId: 'modules', path: '/settings/modules/calendar-sync', labelKey: 'settings.pageSyncCalendar', descriptionKey: 'settings.pageSyncCalendarDescription', icon: 'refresh-cw', module: 'calendar', moduleStatus: false },
  { id: 'module-tasks', domainId: 'modules', path: '/settings/modules/tasks', labelKey: 'nav.tasks', descriptionKey: 'settings.sheetTasksDescription', icon: 'check-square', module: 'tasks' },
  { id: 'module-rewards', domainId: 'modules', path: '/settings/modules/rewards', labelKey: 'nav.rewards', descriptionKey: 'settings.sheetRewardsDescription', icon: 'award', module: 'rewards' },
  { id: 'module-schedule', domainId: 'modules', path: '/settings/modules/schedule', labelKey: 'nav.schedule', descriptionKey: 'settings.sheetScheduleDescription', icon: 'briefcase-business', module: 'schedule' },
  { id: 'module-kitchen', domainId: 'modules', path: '/settings/modules/kitchen', labelKey: 'nav.kitchen', descriptionKey: 'settings.pageKitchenDescription', icon: 'utensils', module: 'kitchen' },
  { id: 'module-housekeeping', domainId: 'modules', path: '/settings/modules/housekeeping', labelKey: 'nav.housekeeping', descriptionKey: 'settings.sheetHousekeepingDescription', icon: 'paintbrush', module: 'housekeeping' },
  { id: 'module-waste', domainId: 'modules', path: '/settings/modules/waste', labelKey: 'nav.waste', descriptionKey: 'settings.sheetWasteDescription', icon: 'trash-2', module: 'waste' },
  { id: 'module-documents', domainId: 'modules', path: '/settings/modules/documents', labelKey: 'nav.documents', descriptionKey: 'settings.sheetDocumentsDescription', icon: 'folder-lock', module: 'documents' },
  { id: 'module-inventory', domainId: 'modules', path: '/settings/modules/inventory', labelKey: 'nav.inventory', descriptionKey: 'settings.sheetInventoryDescription', icon: 'package', module: 'inventory' },
  { id: 'module-contacts', domainId: 'modules', path: '/settings/modules/contacts', labelKey: 'nav.contacts', descriptionKey: 'settings.pageSyncContactsDescription', icon: 'book-user', module: 'contacts' },
  { id: 'module-health', domainId: 'modules', path: '/settings/modules/health', labelKey: 'nav.health', descriptionKey: 'settings.sheetHealthDescription', icon: 'heart-pulse', module: 'health' },
  { id: 'module-budget', domainId: 'modules', path: '/settings/modules/budget', labelKey: 'nav.budget', descriptionKey: 'settings.sheetBudgetDescription', icon: 'wallet', module: 'budget' },
  // `placement: 'end'` haelt das Blatt hinter den sortierten Modulblaettern
  // (settingsSheetsForDomain): "Hinzufuegen" schliesst die Liste ab, egal wie
  // der Haushalt seine Module anordnet.
  { id: 'modules-install', domainId: 'modules', path: '/settings/modules/install', labelKey: 'settings.pageInstallModule', descriptionKey: 'settings.pageInstallModuleDescription', icon: 'package-plus', placement: 'end' },
]);

/**
 * JEDE ADRESSE VON VOR R10 LEBT WEITER (S2). Blaetter, die 1:1 weiterleben,
 * behalten ihren Pfad und stehen hier nicht. Alles andere: altes Blatt ->
 * neues Blatt plus Abschnitt, an den die Shell springt (`?section=`; der
 * Router kennt keine `#`-Anker - sein Pfadvergleich endet am `?`).
 *
 * Mit darin: die Alt-Pfade aelterer Umbauten (Domaene `documents`,
 * `modules-dashboard`) - sie zeigen direkt aufs heutige Ziel, nicht auf einen
 * Zwischenstand. `/settings/modules/budget` und `/housekeeping` waren Alias
 * auf `modules-options` und sind jetzt wieder eigene Blaetter.
 */
const MOVED_SETTINGS_PATHS = Object.freeze({
  '/settings/personal/calendar': { path: '/settings/modules/calendar', section: 'personal-calendar' },
  '/settings/personal/calendar-subscriptions': { path: '/settings/modules/calendar', section: 'personal-calendar-subscriptions' },
  // Seit R14 aufgeteilt (A7 P2-3): eine mitgegebene Option folgt ihrem Feed
  // in das Blatt seines Moduls (`dissolved`, movedSettingsUrl).
  '/settings/personal/feeds': { path: '/settings/modules/calendar', section: 'personal-feeds', dissolved: true },
  '/settings/personal/tasks': { path: '/settings/modules/tasks', section: 'personal-tasks' },
  '/settings/personal/health': { path: '/settings/modules/health', section: 'personal-health' },
  '/settings/personal/navigation': { path: '/settings/modules/navigation', section: 'modules-navigation' },
  '/settings/modules/options': { path: '/settings/modules/budget', section: 'options-budget', dissolved: true },
  '/settings/modules/countdowns': { path: '/settings/modules/overview', section: 'modules-countdowns' },
  '/settings/sync/calendar': { path: '/settings/modules/calendar-sync', section: 'sync-calendar' },
  '/settings/sync/contacts': { path: '/settings/modules/contacts', section: 'sync-contacts' },
  '/settings/sync/reminders': { path: '/settings/modules/tasks', section: 'sync-reminders' },
  '/settings/sync/storage': { path: '/settings/modules/documents', section: 'documents-storage' },
  '/settings/sync/dms': { path: '/settings/modules/documents', section: 'documents-dms' },
  '/settings/admin/weather': { path: '/settings/admin/integrations', section: 'admin-weather' },
  '/settings/admin/immich': { path: '/settings/admin/integrations', section: 'admin-immich' },
  // Aeltere Umbauten (Critique 2026-07-27).
  '/settings/documents/storage': { path: '/settings/modules/documents', section: 'documents-storage' },
  '/settings/documents/dms': { path: '/settings/modules/documents', section: 'documents-dms' },
  '/settings/modules/dashboard': { path: '/settings/admin/integrations', section: 'admin-weather' },
});

/**
 * AUSGEMUSTERTE OPTIONEN. Ein Suchtreffer traegt seine Option in der Adresse
 * (`?option=<key>`), und Lesezeichen von vor R10 leben weiter (S2). Gibt es
 * die Option nicht mehr, weil ihr Schalter in einem anderen Blatt aufging,
 * fuehrt die Adresse dorthin - egal, von welchem Blatt sie kommt. Sonst
 * landete der Link auf seinem alten Blatt, ohne die Option und ohne Hinweis.
 */
const RETIRED_SETTINGS_OPTIONS = Object.freeze({
  // Der zweite An/Aus neben Aktive Module (A7 P1-3): an und aus geht ein
  // Modul nur dort.
  'settings.rewardsEnableLabel': { path: '/settings/modules/active', section: 'modules-active' },
});

/**
 * Die Sessions-Tabs von vor dem Blatt-Umbau (2026-06). Historisch: Tab-Name ->
 * Blatt von damals; `currentSettingsPath` hebt es aufs heutige Ziel.
 */
const LEGACY_SETTINGS_PATHS = Object.freeze({
  general: '/settings/personal/appearance',
  meals: '/settings/modules/kitchen',
  budget: '/settings/modules/budget',
  // Kategorienpflege lebt bewusst im Modul, neben ihren Daten.
  shopping: '/shopping?manage=categories',
  calendar: '/settings/modules/calendar',
  sync: '/settings/sync/calendar',
  account: '/settings/personal/account',
  family: '/settings/admin/family',
  'api-tokens': '/settings/admin/api',
  backup: '/settings/admin/backup',
});

const isAdminUser = (user) => user?.role === 'admin';

function sectionVisible(section, user) {
  return !section.adminOnly || isAdminUser(user);
}

/** Die Abschnitte eines Blatts in Anzeigereihenfolge: erst "Fuer mich", dann der Haushalt. */
export function settingsSheetSections(sheet, user = /** @type {{role?: string} | null} */ (null), { all = false } = {}) {
  const sections = allSettingsSections().filter((section) => section.sheetId === sheet?.id
    && (all || sectionVisible(section, user)));
  return SETTINGS_SCOPES.flatMap((scope) => sections.filter((section) => section.scope === scope));
}

/**
 * Ein Modulblatt folgt dem Modulrecht (#1607). Bis dahin fragten die
 * Einstellungen nur nach der Rolle: ein Mitglied mit `health: none` sah das
 * Gesundheitsblatt offen und bedienbar, waehrend die Seitenleiste das Modul
 * laengst nicht mehr zeigte und der Server jeden Aufruf mit 403 abwies.
 *
 * `none` blendet aus - dieselbe Auskunft, die der Router fuer die Navigation
 * nimmt (`canAccessNavModule`), also auch dieselben Ausnahmen: Admins und die
 * Uebersicht sind nie gesperrt, ohne geladene Rechte gilt Vollzugriff. `read`
 * bleibt sichtbar; dass die Blaetter dort noch bedienbar sind, ist offen
 * (#1265).
 *
 * Die Kueche hat kein eigenes Recht (sie fasst meals, shopping und pantry
 * zusammen) und bleibt deshalb immer stehen. Das traegt, solange ihr Blatt nur
 * Admin-Abschnitte fuehrt - Admins sind nie eingeschraenkt. Bekommt es einen
 * Abschnitt fuer Mitglieder, braucht es hier die Regel "offen, solange eines
 * der vier Module offen ist".
 */
function sheetModuleAccessible(sheet) {
  return !sheet?.module || canAccessNavModule(sheet.module);
}

function sheetVisible(sheet, user) {
  return sheetModuleAccessible(sheet) && settingsSheetSections(sheet, user).length > 0;
}

/* DIE MODULBLAETTER FOLGEN DER SEITENLEISTE (R14, A7 P3). Sie standen in
 * der Reihenfolge dieser Datei - Budget vor Gesundheit, Kontakte vor
 * Dokumenten -, waehrend die Seitenleiste daneben Gruppen und die Anordnung
 * des Haushalts zeigt. Dieselbe Sortierung wie dort (sortNavigationItems:
 * Gruppe, dann die gewaehlte Reihenfolge), dieselbe Quelle (der Router haelt
 * sie, `window.yuvomi.moduleOrder`). Ohne Router (Tests) gilt die Reihenfolge
 * dieser Datei innerhalb der Gruppen. */
function currentModuleOrder() {
  try {
    return globalThis.window?.yuvomi?.moduleOrder?.() ?? [];
  } catch {
    return [];
  }
}

/**
 * Die Blaetter eines Bereichs, die diese Rolle sieht: erst die allgemeinen,
 * dann die Modulblaetter in der Reihenfolge der Seitenleiste, zuletzt die mit
 * `placement: 'end'` ("Eigenes Modul hinzufuegen" schliesst die Liste ab).
 */
export function settingsSheetsForDomain(domainId, user, { moduleOrder = currentModuleOrder() } = {}) {
  const visible = allSettingsLeaves().filter((sheet) => sheet.domainId === domainId && sheetVisible(sheet, user));
  const end = visible.filter((sheet) => sheet.placement === 'end');
  const sheets = visible.filter((sheet) => sheet.placement !== 'end');
  if (!sheets.some((sheet) => sheet.module)) return [...sheets, ...end];
  return [
    ...sheets.filter((sheet) => !sheet.module),
    ...sortNavigationItems(sheets.filter((sheet) => sheet.module), moduleOrder),
    ...end,
  ];
}

export function filterSettingsDomains(user) {
  return SETTINGS_DOMAINS.filter((domain) => (isAdminUser(user) || !domain.adminOnly)
    && settingsSheetsForDomain(domain.id, user).length > 0);
}

/**
 * Die verschobenen Alt-Pfade. Der Router muss sie als Routen kennen, sonst
 * matcht ein direkter Aufruf (Bookmark, geteilter Link) ueberhaupt nichts und
 * die Umleitung kaeme nie zum Zug.
 */
export const RENAMED_SETTINGS_SOURCE_PATHS = Object.freeze(Object.keys(MOVED_SETTINGS_PATHS));

/** Loest einen verschobenen Pfad auf sein heutiges Blatt auf; sonst unveraendert. */
export function currentSettingsPath(path) {
  return MOVED_SETTINGS_PATHS[path]?.path ?? path;
}

/** Der Abschnitt, auf den ein Alt-Pfad zeigt (oder null). */
export function movedSettingsSection(path) {
  return MOVED_SETTINGS_PATHS[path]?.section ?? null;
}

/**
 * Die volle neue Adresse eines Alt-Pfads: Blatt + `?section=`, die uebrigen
 * Parameter (OAuth-Ergebnis, `?option=`) bleiben. Ein aufgeloestes Blatt
 * (`modules-options`) folgt einer mitgegebenen Option in den Abschnitt, der sie
 * heute fuehrt - der Suchtreffer von gestern landet an der richtigen Stelle.
 * Eine ausgemusterte Option (RETIRED_SETTINGS_OPTIONS) fuehrt auch von einem
 * lebenden Blatt weg, an den Ort, der sie heute traegt; sie selbst faellt aus
 * der Adresse.
 *
 * @param {string} path
 * @param {URLSearchParams|string} [search]
 * @returns {string|null} null, wenn weder Pfad noch Option verschoben sind
 */
export function movedSettingsUrl(path, search = '') {
  const params = new URLSearchParams(search);
  const option = params.get('option');
  const retired = option ? RETIRED_SETTINGS_OPTIONS[option] : null;
  const moved = MOVED_SETTINGS_PATHS[path];
  if (!moved && !retired) return null;
  let target = retired ?? moved;
  if (retired) params.delete('option');
  else if (moved.dissolved && option) {
    const owner = SETTINGS_SECTIONS.find((section) => (section.options ?? [])
      .some((entry) => (typeof entry === 'string' ? entry : entry.key) === option));
    const sheet = owner && SETTINGS_LEAVES.find((entry) => entry.id === owner.sheetId);
    if (sheet) target = { path: sheet.path, section: owner.id };
  }
  params.delete('section');
  const rest = params.toString();
  return `${target.path}?section=${encodeURIComponent(target.section)}${rest ? `&${rest}` : ''}`;
}

export function findSettingsLeaf(path, user) {
  const target = currentSettingsPath(path);
  const sheet = allSettingsLeaves().find((entry) => entry.path === target);
  if (!sheet || !sheetVisible(sheet, user)) return null;
  return sheet;
}

export function settingsOverviewUrl(domainId = null) {
  return domainId
    ? `/settings?view=domain&domain=${encodeURIComponent(domainId)}`
    : '/settings?view=domains';
}

/** Adresse eines Abschnitts in seinem Blatt. */
export function settingsSectionUrl(sheet, sectionId) {
  return `${sheet.path}?section=${encodeURIComponent(sectionId)}`;
}

/** Ab wie vielen Abschnitten ein Blatt Sprungmarken fuehrt: MEHR als drei. */
export const SHEET_JUMP_MIN_SECTIONS = 4;

/**
 * Die Sprungmarken eines Blatts: je sichtbarem Abschnitt Id, Name und Adresse.
 *
 * NUR FUER LANGE BLAETTER (Critique 2026-10-05, R16). Das Kalender-Blatt mass
 * mobil 4319px, fuenf Abschnitte untereinander; das Sprungziel `?section=` gab
 * es laengst, aber keinen Weg dorthin, der im Blatt steht. Drei Abschnitte
 * sind ein Blick - darunter gibt es keine Marken, sonst stuende vor jedem
 * kurzen Blatt eine Navigation, die laenger ist als ihr Weg.
 *
 * @returns {Array<{ id: string, labelKey: string, url: string }>}
 */
export function settingsSheetJumpTargets(sheet, user = null) {
  const sections = settingsSheetSections(sheet, user);
  if (sections.length < SHEET_JUMP_MIN_SECTIONS) return [];
  return sections.map((section) => ({
    id: section.id,
    labelKey: section.labelKey,
    url: settingsSectionUrl(sheet, section.id),
  }));
}

/**
 * Das Blatt, das am Desktop vorgewaehlt wird, wenn die Adresse keines nennt
 * (S3): das erste sichtbare des gewuenschten Bereichs, sonst das erste
 * ueberhaupt.
 */
export function firstSettingsSheet(user, domainId = null) {
  const domains = filterSettingsDomains(user);
  const domain = domains.find((entry) => entry.id === domainId) ?? domains[0];
  return domain ? settingsSheetsForDomain(domain.id, user)[0] ?? null : null;
}

export function resolveSettingsDestination(path, user, storedPath) {
  if (path !== '/settings') return findSettingsLeaf(path, user)?.path ?? '/settings/personal/account';
  return findSettingsLeaf(storedPath, user)?.path ?? '/settings/personal/account';
}

export function migrateLegacySettingsTab(value) {
  const legacy = LEGACY_SETTINGS_PATHS[value];
  // Die Tabelle bleibt historisch (Tab-Name -> Blatt von damals); dass ein Blatt
  // seither weitergezogen ist, weiss nur `currentSettingsPath`.
  return legacy ? currentSettingsPath(legacy) : null;
}

export function readStoredSettingsDestination(user, storage = sessionStorage) {
  const current = storage.getItem(SETTINGS_STORAGE_KEY);
  // Den kanonischen Pfad zurueckgeben, nicht den gespeicherten: ein vor dem
  // IA-Umbau abgelegtes Ziel soll am neuen Ort landen, nicht auf der alten URL.
  const leaf = findSettingsLeaf(current, user);
  if (leaf) return leaf.path;
  const legacy = storage.getItem(LEGACY_SETTINGS_STORAGE_KEY);
  const migrated = migrateLegacySettingsTab(legacy);
  if (migrated) {
    storage.removeItem(LEGACY_SETTINGS_STORAGE_KEY);
    if (migrated.startsWith('/settings/') && findSettingsLeaf(migrated, user)) {
      storage.setItem(SETTINGS_STORAGE_KEY, migrated);
    }
    return migrated;
  }
  // `null` statt eines erfundenen Ziels: wer noch nie in den Einstellungen war,
  // hat kein "zuletzt besuchtes Blatt" (Critique 2026-07-27). Der Aufrufer
  // entscheidet (mobil die Uebersicht, am Desktop das erste Blatt).
  return null;
}

/**
 * DIESER EINTRAG ZEIGTE DIE UEBERSICHT (Critique R22, D2). Das zuletzt
 * besuchte Blatt wird nur beim Einstieg von aussen wiederhergestellt; ein
 * Zurueck auf einen Eintrag, der die Uebersicht zeigte, folgt der Adresse.
 * Vorher sprang Zurueck aus einem Blatt auf `/settings` - und die
 * Wiederherstellung schickte sofort wieder ins Blatt: Uebersicht ->
 * Darstellung -> Zurueck blieb auf /settings/personal/appearance (gemessen
 * mobil, a5 P1). Der Merker steht im History-State, nicht im Speicher: er
 * gilt genau fuer diesen Eintrag und ueberlebt ein Neuladen. Der uebrige
 * State (`path`, `scrollKey`) bleibt.
 */
export const SETTINGS_OVERVIEW_MARK = 'settingsOverview';

export function settingsOverviewShown(state) {
  return Boolean(state && typeof state === 'object' && state[SETTINGS_OVERVIEW_MARK] === true);
}

export function withSettingsOverviewMark(state) {
  return { ...(state && typeof state === 'object' ? state : {}), [SETTINGS_OVERVIEW_MARK]: true };
}

/**
 * Merkt den laufenden Eintrag als Uebersicht - nur, solange er `/settings`
 * IST: am Desktop hat preselectSheet() die Adresse schon auf das erste Blatt
 * gestellt, dann ist der Eintrag keine Uebersicht mehr.
 */
export function markSettingsOverviewEntry(hist = globalThis.history, loc = globalThis.location) {
  if (!hist || loc?.pathname !== '/settings' || settingsOverviewShown(hist.state)) return;
  try {
    hist.replaceState(withSettingsOverviewMark(hist.state), '');
  } catch {
    // Ohne Merker stellt ein spaeteres Zurueck wieder her - wie bisher.
  }
}

/**
 * Vergleichsform der Suche: Kleinschreibung, Diakritika weg, damit "wetter"
 * auch "Wetter" findet und "prazdniny" auch "prázdniny".
 */
export function normalizeSettingsSearch(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
}

/** Eine Option aus `options` in einheitlicher Form. */
function optionEntry(option) {
  return typeof option === 'string'
    ? { key: option, also: [], terms: [] }
    : { key: option.key, also: option.also ?? [], terms: option.terms ?? [], synonyms: option.synonyms ?? null };
}

/**
 * Stichwortsuche ueber Blaetter, ihre Abschnitte UND deren einzelne Optionen -
 * die EINE Suche der Einstellungen, von der Wurzel (Kopf-Suche) und der
 * Seitenleiste gleich benutzt. Rein und ohne DOM: `translate` kommt vom
 * Aufrufer (im Browser `t`, im Test das de-Locale).
 *
 * Ein Blatt trifft ueber Titel, Beschreibung und Bereich; ein Abschnitt ueber
 * den Namen und die Beschreibung des frueheren Blatts ("Feed-Abos"), sofern er
 * nicht schon ueber sein Blatt trifft; eine Option ueber ihre Beschriftung,
 * ihre `also`-Schluessel und ihre `terms`.
 *
 * @param {string} query
 * @param {{ user?: object, translate: (key: string) => string }} opts
 * @returns {{ leaves: object[], sections: { leaf: object, section: object, label: string }[],
 *   options: { leaf: object, section: object, key: string, label: string }[] }}
 */
export function searchSettings(query, { user, translate }) {
  const needle = normalizeSettingsSearch(String(query ?? '').trim());
  if (!needle) return { leaves: [], sections: [], options: [] };
  const domainLabels = new Map(filterSettingsDomains(user).map((domain) => [domain.id, translate(domain.labelKey)]));
  const visible = allSettingsLeaves().filter((leaf) => domainLabels.has(leaf.domainId) && sheetVisible(leaf, user));
  const hit = (text) => normalizeSettingsSearch(text).includes(needle);

  const leaves = visible.filter((leaf) => hit(
    `${settingsLeafLabel(leaf, translate)} ${settingsLeafDescription(leaf, translate)} ${domainLabels.get(leaf.domainId)}`,
  ));
  const leafIds = new Set(leaves.map((leaf) => leaf.id));

  const sections = [];
  const options = [];
  for (const leaf of visible) {
    for (const section of settingsSheetSections(leaf, user)) {
      const label = leaf.extensionModule ? settingsLeafLabel(leaf, translate) : translate(section.labelKey);
      // Ein Abschnitt, der sein Blatt IST (Konto, Haushalt), traegt denselben
      // Namen - der Treffer staende doppelt da.
      if (!leafIds.has(leaf.id) && section.id !== leaf.id
        && hit(`${label} ${leaf.extensionModule ? settingsLeafDescription(leaf, translate) : translate(section.descriptionKey)}`)) {
        sections.push({ leaf, section, label });
      }
      for (const option of (section.options ?? []).map(optionEntry)) {
        const optionLabel = translate(option.key);
        // SYNONYME (R23 S10, Critique G6 P3 "Suche ohne Synonyme"): "Dark
        // Mode" fand kein "Design", "Kennwort" kein "Passwort aendern". Ein
        // Schluessel je Option mit den Woertern, die Menschen in DIESER
        // Sprache dafuer tippen - uebersetzt, anders als `terms`.
        const haystack = [optionLabel, ...option.also.map(translate), ...option.terms, option.synonyms ? translate(option.synonyms) : ''].join(' ');
        if (hit(haystack)) options.push({ leaf, section, key: option.key, label: optionLabel });
      }
    }
  }
  return { leaves, sections, options };
}

/**
 * DER TREFFER, DER SO HEISST, STEHT VORN (Critique R24, G6-Einst-P3-5). "passwort"
 * fand die Blaetter Konto und E-Mail (SMTP) ueber ihre Beschreibung und reihte
 * die Option "Passwort aendern" dahinter - die Zeile, die genau so heisst wie
 * das Gesuchte, stand zuletzt. Rang 0: die Beschriftung beginnt mit dem
 * Begriff, 1: sie enthaelt ihn, 2: nur Beschreibung, Bereich oder Synonym.
 * Innerhalb eines Rangs bleibt die Reihenfolge (Blatt, Abschnitt, Option).
 *
 * @param {{ leaves: object[], sections: object[], options: object[] }} hits  aus searchSettings
 * @param {string} query
 * @param {(key: string) => string} translate
 * @returns {{ kind: 'leaf'|'section'|'option', rank: number, label: string, leaf: object, section?: object, key?: string }[]}
 */
export function orderSettingsHits(hits, query, translate) {
  const needle = normalizeSettingsSearch(String(query ?? '').trim());
  const rank = (label) => {
    const text = normalizeSettingsSearch(label);
    if (needle && text.startsWith(needle)) return 0;
    return needle && text.includes(needle) ? 1 : 2;
  };
  const all = [
    ...hits.leaves.map((leaf) => ({ kind: 'leaf', leaf, label: settingsLeafLabel(leaf, translate) })),
    ...hits.sections.map(({ leaf, section, label }) => ({ kind: 'section', leaf, section, label })),
    ...hits.options.map(({ leaf, section, key, label }) => ({ kind: 'option', leaf, section, key, label })),
  ];
  return all
    .map((hit, index) => ({ ...hit, rank: rank(hit.label), index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ index, ...hit }) => hit);
}

/** Sprungziel eines Options-Treffers: das Blatt, mit der Option als Anker. */
export function settingsOptionUrl(leaf, key) {
  return `${leaf.path}?option=${encodeURIComponent(key)}`;
}
