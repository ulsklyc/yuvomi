/**
 * Module: settings registry - the domains, sheets (leaves), sections and options of the settings
 * Purpose: the single list of what the settings show and where. The sidebar and the root read the
 *          sheets, the router the paths, `searchSettings()` the sections and options; the old
 *          addresses (`MOVED_SETTINGS_PATHS` and friends) redirect to today's sheet. Used by
 *          ../shell/router/, shell/, pages/settings/index.ts and the settings sheets.
 * Dependencies: ../shell/module-order.ts, ../shell/modules.ts, ../permissions.ts, ../utils/extension-i18n.ts.
 */
import { sortNavigationItems } from '../shell/module-order.ts';
import { peekModules } from '../shell/modules.ts';
import type { ModuleApp } from '../shell/module-app.ts';
// Relative and not '/permissions.js': this file is also loaded by Node suites without the browser
// loader (test:frontend-audit, test:settings-copy, test:typography), and there an absolute path
// pointed at the file system root. In the browser both resolve to the same address, so there is
// ONE permission store.
import { canAccessNavModule } from '../permissions.ts';
import { moduleDisplayLabel, resolveExtensionLabel } from '../utils/extension-i18n.ts';
import { aiAppsVisible } from './ai-apps-visibility.ts';

export const SETTINGS_STORAGE_KEY = 'yuvomi:settings:path';
export const LEGACY_SETTINGS_STORAGE_KEY = 'yuvomi:settings:tab';

const freezeEntries = <T extends object>(entries: readonly T[]): readonly Readonly<T>[] => Object.freeze(entries.map((entry) => Object.freeze(entry)));

/** One of the three areas of the sidebar (account, household, modules). */
export interface SettingsDomain {
  id: string;
  labelKey: string;
  icon: string;
  adminOnly: boolean;
}

/** A setting of a section: an i18n key, or an object with its search aliases. */
type SettingsOption = string | {
  key: string;
  also?: string[];
  terms?: string[];
  synonyms?: string;
};

/** What a sheet's module exports: `render()`, which shell.js calls with the host and the context. */
export interface SettingsRenderParams {
  user?: SettingsUser | null;
  query?: URLSearchParams;
  section?: string;
  signal?: AbortSignal;
  /** Extension modules only: navigation and toasts (shell/module-app.ts). */
  app?: ModuleApp;
}

interface SettingsSheetModule {
  render(host: HTMLElement, params: SettingsRenderParams): unknown;
}

/** A section of a sheet. Extension sections have no i18n keys of their own. */
export interface SettingsSection {
  id: string;
  sheetId: string;
  scope: string;
  labelKey?: string;
  descriptionKey?: string;
  options?: SettingsOption[];
  adminOnly: boolean;
  loader: () => Promise<SettingsSheetModule>;
  props?: { part: string };
  /** A section of a sheet without a right of its own (the kitchen): the nav module it needs. */
  module?: string;
  /** The section of an extension module: its render() gets `app`. */
  extension?: boolean;
}

/** A third-party module as the settings read it (the fields used here, of the module list). */
export interface ExtensionModule {
  id: string;
  name?: string;
  enabled?: boolean;
  status?: string;
  icon?: string;
  accent?: string;
  description?: string;
  menu?: { icon?: string; labelKey?: string } | null;
  settings?: { entry: string; sections: string[]; labelKey?: string } | null;
  capabilities?: { permissionModule?: { labelKey?: string } | null } | null;
}

/** An enabled extension module with a settings entry (the filter in setExtensionSettingsModules). */
type EnabledExtensionModule = ExtensionModule & { settings: NonNullable<ExtensionModule['settings']> };

/** A sheet: a sidebar entry and a route. Extension sheets carry `extensionModule` and no i18n keys. */
export interface SettingsLeaf {
  id: string;
  domainId: string;
  path: string;
  icon: string;
  labelKey?: string;
  descriptionKey?: string;
  ssoOnlyDescriptionKey?: string;
  /** A key with another word people type for the sheet, as with the options. */
  synonyms?: string;
  module?: string;
  moduleStatus?: boolean;
  placement?: 'end';
  /** `false`: the sheet stands in neither the list nor the search, and opens only under its address. */
  listed?: () => boolean;
  extensionModule?: ExtensionModule;
}

/** The signed-in user as the settings read it (GET /auth/me); other fields pass through. */
export interface SettingsUser {
  id?: number;
  username?: string;
  display_name?: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
  role?: string;
  access_scope?: string;
  email?: string | null;
  phone?: string | null;
  birth_date?: string | null;
  birth_year_unknown?: boolean | number;
  sso_only?: boolean;
  [key: string]: unknown;
}

/** An old address's target: the sheet (`path`), the section on it, and whether an option was dissolved into it. */
interface SettingsTarget {
  path: string;
  section: string;
  dissolved?: boolean;
}

/** An option in the uniform form that `optionEntry()` returns. */
interface SettingsOptionEntry {
  key: string;
  also: string[];
  terms: string[];
  synonyms?: string | null;
}

interface SettingsSectionHit {
  leaf: SettingsLeaf;
  section: SettingsSection;
  label: string;
}

interface SettingsOptionHit {
  leaf: SettingsLeaf;
  section: SettingsSection;
  key: string;
  label: string;
}

interface SettingsSearchHits {
  leaves: SettingsLeaf[];
  sections: SettingsSectionHit[];
  options: SettingsOptionHit[];
}

interface SettingsHit {
  kind: 'leaf' | 'section' | 'option';
  rank: number;
  label: string;
  leaf: SettingsLeaf;
  section?: SettingsSection;
  key?: string;
}

/**
 * THREE AREAS, ONE SHEET PER MODULE (re-critique 2026-09-27, A7 P1-3).
 *
 * Up to R10, 32 sheets lay in four areas, and a module was set up in up to five places (calendar:
 * appointment defaults, calendar subscriptions, feed subscriptions, Module > Kalender, Sync >
 * Kalender). Now Apple's Settings > App applies: Konto (account, my things), Haushalt (household,
 * administration) and Module - in each module ONE sheet with the sections "Fuer mich" (for me) and
 * "Fuer den Haushalt" (for the household).
 *
 * The IDs stay the path namespace (`/settings/personal/...`, `/settings/admin/...`): the sheets that
 * live on 1:1 keep their address, so no bookmarks get lost. Only the label shows the new cut. An area
 * appears as soon as one of its sheets is visible - `modules` is therefore no longer adminOnly:
 * navigation and the "Fuer mich" sections of calendar, tasks and health belong to everyone.
 */
export const SETTINGS_DOMAINS = freezeEntries<SettingsDomain>([
  { id: 'personal', labelKey: 'settings.domainAccount', icon: 'user', adminOnly: false },
  { id: 'admin', labelKey: 'settings.domainHousehold', icon: 'house', adminOnly: true },
  { id: 'modules', labelKey: 'settings.domainModules', icon: 'layout-grid', adminOnly: false },
]);

let extensionSettingsLeaves: SettingsLeaf[] = [];
let extensionSettingsSections: SettingsSection[] = [];

/** Refresh settings sheets from the same enabled module list used by navigation. */
export function setExtensionSettingsModules(modules: ReadonlyArray<ExtensionModule | null> | null | undefined): void {
  const enabled = (Array.isArray(modules) ? modules : [])
    .filter((module) => module?.enabled && module.status === 'enabled' && module.settings?.entry) as EnabledExtensionModule[];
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
    extension: true,
    // A third-party module under /api/v1/modules/assets/: resolved at runtime, not at build time.
    loader: () => import(/* @vite-ignore */ module.settings.entry),
  })));
}

export function extensionSettingsPaths(): string[] {
  return extensionSettingsLeaves.map((leaf) => leaf.path);
}

export function settingsLeafLabel(leaf: SettingsLeaf, translate: (key: string) => string): string {
  const module = leaf?.extensionModule;
  if (!module) return translate(leaf.labelKey!);
  // Same name as the navigation unless the sheet has its own translated title.
  return resolveExtensionLabel(module.id, { labelKey: module.settings!.labelKey, fallback: moduleDisplayLabel(module) } as { fallback: string });
}

/**
 * The secondary line of a sheet. `ssoOnlyDescriptionKey` replaces it for an account without a
 * password (#1703): otherwise "Konto" (account) promises a password that the sheet no longer offers
 * this account. As with the password card, only on an explicit `sso_only === true` from GET /auth/me.
 *
 * @param leaf the sheet
 * @param translate i18n lookup
 * @param user the signed-in user, or null
 * @returns the description text, or '' when there is none
 */
export function settingsLeafDescription(leaf: SettingsLeaf, translate: (key: string) => string, user: SettingsUser | null = null): string {
  if (leaf?.extensionModule?.description) return leaf.extensionModule.description;
  const key = (user?.sso_only === true && leaf?.ssoOnlyDescriptionKey) || leaf?.descriptionKey;
  return key ? translate(key) : '';
}

function allSettingsLeaves(): SettingsLeaf[] { return [...SETTINGS_LEAVES, ...extensionSettingsLeaves]; }
function allSettingsSections(): SettingsSection[] { return [...SETTINGS_SECTIONS, ...extensionSettingsSections]; }

/** Scope of a section: my own settings or those of the whole household. */
export const SETTINGS_SCOPES = Object.freeze(['mine', 'household']);

/**
 * THE SECTIONS - each sheet from before R10 is exactly one of them (same `id`, same loader, same
 * rights, same data storage), except `modules-options`, which splits into one section per module
 * (`part`). `sheetId` says which sheet it sits on, `scope` for whom it applies.
 *
 * `options` - THE INDIVIDUAL SETTINGS for the keyword search (critique 2026-09-26, A7 P1). Each option
 * is the i18n key of its VISIBLE label in the section - from that the hit is built, and the shell
 * searches the same label after the jump to find the spot inside the sheet (shell.js,
 * revealSettingsOption). As an object: `also` are further keys that are searched too (the three
 * values of the theme segment), `terms` are product names that are not translated into any language
 * (Mealie, CalDAV) and therefore no key. `synonyms` is a key with the words one types for it in one's
 * own language (R23). `test:settings-copy` holds that every key is rendered in ITS section.
 *
 * `labelKey`/`descriptionKey` are the names of the earlier sheets: the search still finds "Feed-Abos"
 * or "Kalender-Synchronisation" and jumps to the section.
 *
 * `adminOnly` AND `loader` each stand directly one after another per entry: test:settings-admin-gate
 * reads exactly this form from the source text.
 */
export const SETTINGS_SECTIONS = freezeEntries<SettingsSection>([
  // ── Account ────────────────────────────────────────────────────────────────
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
    loader: () => import('/settings/pages/personal-account.ts'),
  },
  {
    id: 'personal-appearance',
    sheetId: 'personal-appearance',
    scope: 'mine',
    labelKey: 'settings.pageAppearance',
    descriptionKey: 'settings.pageAppearanceDescription',
    options: [
      { key: 'settings.sectionDesign', also: ['settings.themeSystem', 'settings.themeLight', 'settings.themeDark'], synonyms: 'settingsSynonyms.theme' },
      'settings.largeTextLabel',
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
    loader: () => import('/settings/pages/personal-appearance.ts'),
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
    loader: () => import('/settings/pages/personal-device.ts'),
  },
  {
    // Device-local like the installation (R19): wall mode and screensaver stand in the sheet
    // "Dieses Geraet" (this device), rendered by personal-appearance.ts.
    id: 'device-display',
    sheetId: 'personal-device',
    scope: 'mine',
    labelKey: 'settings.sectionDeviceDisplay',
    descriptionKey: 'settings.wallModeHint',
    options: [
      { key: 'settings.wallModeLabel', synonyms: 'settingsSynonyms.wallMode' },
      'settings.nightHoursLabel',
      'settings.screensaverIdleLabel',
      'settings.screensaverNightOnlyLabel',
      'settings.screensaverClockLabel',
      'settings.screensaverCoverLabel',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-appearance.ts'),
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
    loader: () => import('/settings/pages/notifications.ts'),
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
    loader: () => import('/settings/pages/personal-weather.ts'),
  },
  {
    id: 'personal-ai',
    sheetId: 'personal-ai',
    scope: 'mine',
    labelKey: 'settings.aiApps.title',
    descriptionKey: 'settings.aiApps.description',
    options: [
      'settings.aiApps.ownTitle',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-ai.ts'),
  },

  // ── Household ──────────────────────────────────────────────────────────────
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
    loader: () => import('/settings/pages/admin-family.ts'),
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
    loader: () => import('/settings/pages/admin-permissions.ts'),
  },
  {
    // Adding a wall tablet means permanently giving a device access to the household; every route of
    // the sheet carries `requireAdmin` (#1208).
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
    loader: () => import('/settings/pages/admin-displays.ts'),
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
    loader: () => import('/settings/pages/admin-email.ts'),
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
    loader: () => import('/settings/pages/admin-backup.ts'),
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
    loader: () => import('/settings/pages/admin-system.ts'),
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
    loader: () => import('/settings/pages/admin-api.ts'),
  },
  {
    // The household switch for AI apps, ending all connections, the apps registered by hand (#4201).
    id: 'admin-ai-apps',
    sheetId: 'admin-api',
    scope: 'household',
    labelKey: 'settings.aiApps.title',
    descriptionKey: 'settings.aiApps.adminDescription',
    options: [
      'settings.aiApps.switchLabel',
      'settings.aiApps.endAll',
      'settings.aiApps.clientsTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-ai-apps.ts'),
  },
  {
    // Server-wide service connection whose credentials the browser never sees (#693).
    id: 'admin-immich',
    sheetId: 'admin-integrations',
    scope: 'household',
    labelKey: 'settings.pageImmich',
    descriptionKey: 'settings.pageImmichDescription',
    options: [
      'settings.immichServerUrl',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-immich.ts'),
  },
  {
    // The household's default location for the weather - a household-wide source; its per-member
    // counterpart is `personal-weather` in the account.
    id: 'admin-weather',
    sheetId: 'admin-integrations',
    scope: 'household',
    labelKey: 'settings.pageHouseholdWeather',
    descriptionKey: 'settings.pageHouseholdWeatherDescription',
    options: [
      'settings.weatherTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/admin-weather.ts'),
  },

  // ── Modules: cross-cutting ─────────────────────────────────────────────────
  {
    // The ONE place where a module is switched on and off for the household. The module sheets show
    // the state and link here (shell.js, status line) - no switch exists twice (A7 P1-3).
    id: 'modules-active',
    sheetId: 'modules-active',
    scope: 'household',
    labelKey: 'settings.pageActiveModules',
    descriptionKey: 'settings.pageActiveModulesDescription',
    options: [
      'settings.activeModulesTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-active.ts'),
  },
  {
    // Order and mobile slots are per user (cfgUserSet, no admin check in server/routes/preferences.js) -
    // the sheet belongs to everyone.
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
    loader: () => import('/settings/pages/modules-navigation.ts'),
  },
  {
    // A module is code from the same origin that runs with the session of every member who opens it.
    // Installing it through the interface is the same as copying a folder onto the server - every
    // route carries `requireAdmin` (server/routes/modules.js).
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
    loader: () => import('/settings/pages/modules-install.ts'),
  },

  // ── Modules: one sheet per module ──────────────────────────────────────────
  {
    // The grace period of the deadline tile is household-wide and admin-only (#969).
    id: 'modules-countdowns',
    sheetId: 'module-dashboard',
    scope: 'household',
    labelKey: 'settings.pageCountdownsModule',
    descriptionKey: 'settings.pageCountdownsModuleDescription',
    options: [
      'settings.countdownGraceDaysTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-countdowns.ts'),
  },
  {
    // `calendar_default_reminders` and `calendar_default_assign_me` write per user via `cfgUserSet`
    // (critique 2026-07-27).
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
    loader: () => import('/settings/pages/personal-calendar.ts'),
  },
  {
    // The server is owner-based here: `GET /calendar/subscriptions` returns `shared = 1 OR
    // created_by = me`, PATCH/DELETE/sync answer 403 for others' subscriptions - every member manages
    // their own subscription (#772).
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
    loader: () => import('/settings/pages/personal-calendar-subscriptions.ts'),
  },
  {
    // Both feed tokens hang on the member's own users row; both routes deliberately carry no admin
    // check (#770).
    id: 'personal-feeds',
    sheetId: 'module-calendar',
    scope: 'mine',
    labelKey: 'settings.pageFeeds',
    descriptionKey: 'settings.pageFeedsDescription',
    // Only the calendar feed now (R14, A7 P2-3): the exports of the other modules stand in the sheet
    // of their module (`feed-*` below); the same file renders one feed per section (`props.part`).
    options: [
      { key: 'settings.feedExportTitle', terms: ['ICS', 'iCal'] },
      'settings.feedExportShowAssignees',
      'settings.feedExportIncludeBirthdays',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.ts'),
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
    loader: () => import('/settings/pages/personal-feeds.ts'),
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
    loader: () => import('/settings/pages/modules-calendar.ts'),
  },
  {
    // CalDAV and Google/Apple hang on the household's credentials; their routes carry `requireAdmin`.
    id: 'sync-calendar',
    // ITS OWN SHEET (R23 D14, critique G6 P2: calendar sheet 3473px, 12 cards). Accounts, providers
    // and the later assignment are a task of the household of their own, not a default of the calendar.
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
    loader: () => import('/settings/pages/sync-calendar.ts'),
  },
  {
    // Lead time, overtime and weekly hours hang on the member's own users row
    // (server/routes/schedule-preferences.js), and the route carries no admin check. Until R14 this
    // stood as a card in the tab "Auswertung" (evaluation) (Re-Critique 2026-09-28, A2 P2-3).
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
    loader: () => import('/settings/pages/personal-schedule.ts'),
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
    loader: () => import('/settings/pages/modules-options.ts'),
    props: { part: 'schedule' },
  },
  {
    // `tasks_default_target` writes per user via `cfgUserSet`: which reminder list MY new tasks go
    // into, I decide (#695).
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
    loader: () => import('/settings/pages/personal-tasks.ts'),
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
    loader: () => import('/settings/pages/modules-options.ts'),
    props: { part: 'tasks' },
  },
  {
    // Which reminder lists the household syncs, the admin decides.
    id: 'sync-reminders',
    sheetId: 'module-tasks',
    scope: 'household',
    labelKey: 'settings.pageSyncReminders',
    descriptionKey: 'settings.pageSyncRemindersDescription',
    options: [
      'settings.caldavSyncReminders',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/sync-reminders.ts'),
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
    loader: () => import('/settings/pages/modules-kitchen.ts'),
  },
  {
    // The meal plan as a calendar feed (#1759). The token hangs on the member's own users row, the
    // route has no admin check; the kitchen has no right of its own, so the section names its module.
    id: 'feed-meals',
    sheetId: 'module-kitchen',
    scope: 'mine',
    module: 'meals',
    labelKey: 'settings.mealFeedTitle',
    descriptionKey: 'settings.mealFeedDescription',
    options: [{ key: 'settings.mealFeedTitle', terms: ['ICS', 'iCal'] }],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.ts'),
    props: { part: 'meals' },
  },
  {
    // Any member may change it, like the date format (server/settings/registry.ts, #3791).
    id: 'options-contacts',
    sheetId: 'module-contacts',
    scope: 'household',
    labelKey: 'settings.contactsFamilyNameFirstLabel',
    descriptionKey: 'settings.contactsFamilyNameFirstHint',
    options: [
      'settings.contactsFamilyNameFirstLabel',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/modules-options.ts'),
    props: { part: 'contacts' },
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
    loader: () => import('/settings/pages/sync-contacts.ts'),
  },
  {
    id: 'options-budget',
    sheetId: 'module-budget',
    scope: 'household',
    labelKey: 'settings.budgetModeTitle',
    descriptionKey: 'settings.budgetModeHint',
    options: [
      'settings.budgetModePersonalLabel',
      'settings.budgetMonthStartLabel',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-options.ts'),
    props: { part: 'budget' },
  },
  {
    // File name and ID stay `documents-*`: internal identifiers that would otherwise drag along the
    // sw.js precache and two test files.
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
    loader: () => import('/settings/pages/documents-storage.ts'),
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
    loader: () => import('/settings/pages/documents-dms.ts'),
  },
  {
    id: 'documents-live-folders',
    sheetId: 'module-documents',
    scope: 'household',
    labelKey: 'settings.liveFolders.title',
    descriptionKey: 'settings.liveFolders.description',
    options: ['settings.liveFolders.tags', 'settings.liveFolders.tokenMode', 'settings.liveFolders.displayFields'],
    adminOnly: false,
    loader: () => import('/settings/pages/documents-live-folders.ts'),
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
    loader: () => import('/settings/pages/modules-options.ts'),
    props: { part: 'housekeeping' },
  },
  {
    // Without the earlier switch "Belohnungen aktivieren" (enable rewards): that was a second on/off
    // next to active modules (A7 P1-3).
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
    loader: () => import('/settings/pages/modules-rewards.ts'),
  },
  {
    // Whether I want to see the cycle is my decision (#760) - whether the household keeps it is in
    // `options-health` below.
    id: 'personal-health',
    sheetId: 'module-health',
    scope: 'mine',
    labelKey: 'settings.pageHealthPersonal',
    descriptionKey: 'settings.pageHealthPersonalDescription',
    options: [
      'settings.healthCyclePersonalLabel',
      // The cycle targets live in the dialog of the cycle page; the sheet leads there, and the search
      // finds the way via the sentence before it that lists the targets (R21, D7). Both stand on the
      // sheet (test:settings-copy).
      { key: 'health.cycle.settings.title', also: ['settings.healthCycleSettingsHint'] },
      'settings.healthPreventionNotifyCaregiversLabel',
      'settings.healthVisibilityTitle',
    ],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-health.ts'),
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
    loader: () => import('/settings/pages/modules-options.ts'),
    props: { part: 'health' },
  },
  {
    // The prevention type register is a household catalogue without a default (D2).
    id: 'modules-health',
    sheetId: 'module-health',
    scope: 'household',
    labelKey: 'settings.pageHealthModule',
    descriptionKey: 'settings.pageHealthModuleDescription',
    options: [
      'settings.healthPreventionTypesTitle',
    ],
    adminOnly: true,
    loader: () => import('/settings/pages/modules-health.ts'),
  },
  // THE EXPORTS STAND IN THE SHEET OF THEIR MODULE (R14, A7 P2-3). Grandma Ingrid searches for the
  // shift-plan export in the sheet Schichtplan (shift plan), not under calendar. Each token hangs on
  // the member's own users row; no route carries an admin check (#770) - hence "Fuer mich" (for me).
  // Inventory and waste had no sheet; their feed is their first section.
  {
    id: 'feed-schedule',
    sheetId: 'module-schedule',
    scope: 'mine',
    labelKey: 'settings.scheduleFeedTitle',
    descriptionKey: 'settings.scheduleFeedDescription',
    options: [{ key: 'settings.scheduleFeedTitle', terms: ['ICS', 'iCal'] }],
    adminOnly: false,
    loader: () => import('/settings/pages/personal-feeds.ts'),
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
    loader: () => import('/settings/pages/personal-feeds.ts'),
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
    loader: () => import('/settings/pages/personal-feeds.ts'),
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
    loader: () => import('/settings/pages/personal-feeds.ts'),
    props: { part: 'waste' },
  },
]);

/**
 * THE SHEETS - what the sidebar and the root show and what the router knows as a route
 * (`SETTINGS_LEAVES.map(({ path }) => ...)`, shell/router/routes.ts). A sheet has no rights of its own: it is
 * visible as soon as one of its sections is. The sections stand in SETTINGS_SECTIONS (their order
 * there = their order in the sheet, "Fuer mich" before "Fuer den Haushalt").
 *
 * `module` makes a sheet a module sheet: brand colour (shell.js, createLeafMark), status line of the
 * module and the scope headings.
 */
export const SETTINGS_LEAVES = freezeEntries<SettingsLeaf>([
  // Account
  { id: 'personal-account', domainId: 'personal', path: '/settings/personal/account', labelKey: 'settings.pageAccount', descriptionKey: 'settings.pageAccountDescription', ssoOnlyDescriptionKey: 'settings.pageAccountDescriptionSsoOnly', icon: 'circle-user' },
  { id: 'personal-appearance', domainId: 'personal', path: '/settings/personal/appearance', labelKey: 'settings.pageAppearance', descriptionKey: 'settings.pageAppearanceDescription', icon: 'palette' },
  { id: 'personal-device', domainId: 'personal', path: '/settings/personal/device', labelKey: 'settings.pageDevice', descriptionKey: 'settings.pageDeviceDescription', icon: 'smartphone' },
  { id: 'personal-notifications', domainId: 'personal', path: '/settings/personal/notifications', labelKey: 'settings.pageNotifications', descriptionKey: 'settings.pageNotificationsDescription', icon: 'bell' },
  { id: 'personal-weather', domainId: 'personal', path: '/settings/personal/weather', labelKey: 'settings.pageWeather', descriptionKey: 'settings.pageWeatherDescription', icon: 'cloud-sun' },
  { id: 'personal-ai', domainId: 'personal', path: '/settings/personal/ai', labelKey: 'settings.aiApps.title', descriptionKey: 'settings.aiApps.description', icon: 'bot', listed: aiAppsVisible },
  // Household
  { id: 'admin-family', domainId: 'admin', path: '/settings/admin/family', labelKey: 'settings.pageFamilyRoles', descriptionKey: 'settings.pageFamilyRolesDescription', icon: 'users' },
  { id: 'admin-permissions', domainId: 'admin', path: '/settings/admin/permissions', labelKey: 'settings.pagePermissions', descriptionKey: 'settings.pagePermissionsDescription', icon: 'shield-check' },
  { id: 'admin-displays', domainId: 'admin', path: '/settings/admin/displays', labelKey: 'settings.pageDisplays', descriptionKey: 'settings.pageDisplaysDescription', icon: 'tablet-smartphone' },
  { id: 'admin-email', domainId: 'admin', path: '/settings/admin/email', labelKey: 'settings.pageEmail', descriptionKey: 'settings.pageEmailDescription', icon: 'mail' },
  { id: 'admin-backup', domainId: 'admin', path: '/settings/admin/backup', labelKey: 'settings.pageBackupRestore', descriptionKey: 'settings.pageBackupRestoreDescription', icon: 'database-backup' },
  { id: 'admin-system', domainId: 'admin', path: '/settings/admin/system', labelKey: 'settings.pageSystem', descriptionKey: 'settings.pageSystemDescription', icon: 'info' },
  { id: 'admin-api', domainId: 'admin', path: '/settings/admin/api', labelKey: 'settings.pageApiAccess', descriptionKey: 'settings.pageApiAccessDescription', icon: 'key-round' },
  { id: 'admin-integrations', domainId: 'admin', path: '/settings/admin/integrations', labelKey: 'settings.pageIntegrations', descriptionKey: 'settings.pageIntegrationsDescription', icon: 'plug' },
  // Modules - in the order of the sidebar, without an order of their own
  // (settingsSheetsForDomain sorts by group and household order).
  { id: 'modules-active', domainId: 'modules', path: '/settings/modules/active', labelKey: 'settings.pageActiveModules', descriptionKey: 'settings.pageActiveModulesDescription', icon: 'toggle-right' },
  { id: 'modules-navigation', domainId: 'modules', path: '/settings/modules/navigation', labelKey: 'settings.pageNavigation', descriptionKey: 'settings.pageNavigationDescription', icon: 'panel-left' },
  { id: 'module-dashboard', domainId: 'modules', path: '/settings/modules/overview', labelKey: 'nav.dashboard', descriptionKey: 'settings.sheetDashboardDescription', icon: 'layout-dashboard', module: 'dashboard' },
  { id: 'module-calendar', domainId: 'modules', path: '/settings/modules/calendar', labelKey: 'nav.calendar', descriptionKey: 'settings.sheetCalendarDescription', icon: 'calendar', module: 'calendar' },
  // Directly behind the calendar (same module, stable sort), own address: the OAuth return and the
  // old paths land here.
  { id: 'module-calendar-sync', domainId: 'modules', path: '/settings/modules/calendar-sync', labelKey: 'settings.pageSyncCalendar', descriptionKey: 'settings.pageSyncCalendarDescription', icon: 'refresh-cw', module: 'calendar', moduleStatus: false },
  { id: 'module-tasks', domainId: 'modules', path: '/settings/modules/tasks', labelKey: 'nav.tasks', descriptionKey: 'settings.sheetTasksDescription', icon: 'check-square', module: 'tasks' },
  { id: 'module-rewards', domainId: 'modules', path: '/settings/modules/rewards', labelKey: 'nav.rewards', descriptionKey: 'settings.sheetRewardsDescription', icon: 'award', module: 'rewards' },
  { id: 'module-schedule', domainId: 'modules', path: '/settings/modules/schedule', labelKey: 'nav.schedule', descriptionKey: 'settings.sheetScheduleDescription', synonyms: 'search.scheduleTimetable', icon: 'briefcase-business', module: 'schedule' },
  { id: 'module-kitchen', domainId: 'modules', path: '/settings/modules/kitchen', labelKey: 'nav.kitchen', descriptionKey: 'settings.pageKitchenDescription', icon: 'utensils', module: 'kitchen' },
  { id: 'module-housekeeping', domainId: 'modules', path: '/settings/modules/housekeeping', labelKey: 'nav.housekeeping', descriptionKey: 'settings.sheetHousekeepingDescription', icon: 'paintbrush', module: 'housekeeping' },
  { id: 'module-waste', domainId: 'modules', path: '/settings/modules/waste', labelKey: 'nav.waste', descriptionKey: 'settings.sheetWasteDescription', icon: 'trash-2', module: 'waste' },
  { id: 'module-documents', domainId: 'modules', path: '/settings/modules/documents', labelKey: 'nav.documents', descriptionKey: 'settings.sheetDocumentsDescription', icon: 'folder-lock', module: 'documents' },
  { id: 'module-inventory', domainId: 'modules', path: '/settings/modules/inventory', labelKey: 'nav.inventory', descriptionKey: 'settings.sheetInventoryDescription', icon: 'package', module: 'inventory' },
  { id: 'module-contacts', domainId: 'modules', path: '/settings/modules/contacts', labelKey: 'nav.contacts', descriptionKey: 'settings.sheetContactsDescription', icon: 'book-user', module: 'contacts' },
  { id: 'module-health', domainId: 'modules', path: '/settings/modules/health', labelKey: 'nav.health', descriptionKey: 'settings.sheetHealthDescription', icon: 'heart-pulse', module: 'health' },
  { id: 'module-budget', domainId: 'modules', path: '/settings/modules/budget', labelKey: 'nav.budget', descriptionKey: 'settings.sheetBudgetDescription', icon: 'wallet', module: 'budget' },
  // `placement: 'end'` keeps the sheet behind the sorted module sheets (settingsSheetsForDomain):
  // "Hinzufuegen" (add) closes the list, no matter how the household arranges its modules.
  { id: 'modules-install', domainId: 'modules', path: '/settings/modules/install', labelKey: 'settings.pageInstallModule', descriptionKey: 'settings.pageInstallModuleDescription', icon: 'package-plus', placement: 'end' },
]);

/**
 * EVERY ADDRESS FROM BEFORE R10 KEEPS WORKING (S2). Sheets that live on 1:1 keep their path and are
 * not listed here. Everything else: old sheet -> new sheet plus section, to which the shell jumps
 * (`?section=`; the router knows no `#` anchors - its path match ends at the `?`).
 *
 * Including the old addresses of earlier reworks (domain `documents`, `modules-dashboard`) - they
 * point straight at today's target, not at an intermediate state. `/settings/modules/budget` and
 * `/housekeeping` were an alias for `modules-options` and are now sheets of their own again.
 */
const MOVED_SETTINGS_PATHS: Readonly<Record<string, SettingsTarget>> = Object.freeze({
  '/settings/personal/calendar': { path: '/settings/modules/calendar', section: 'personal-calendar' },
  '/settings/personal/calendar-subscriptions': { path: '/settings/modules/calendar', section: 'personal-calendar-subscriptions' },
  // Split since R14 (A7 P2-3): a passed option follows its feed into the sheet of its module
  // (`dissolved`, movedSettingsUrl).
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
  // Older reworks (critique 2026-07-27).
  '/settings/documents/storage': { path: '/settings/modules/documents', section: 'documents-storage' },
  '/settings/documents/dms': { path: '/settings/modules/documents', section: 'documents-dms' },
  '/settings/modules/dashboard': { path: '/settings/admin/integrations', section: 'admin-weather' },
});

/**
 * RETIRED OPTIONS. A search hit carries its option in the address (`?option=<key>`), and bookmarks
 * from before R10 keep working (S2). If the option no longer exists because its switch went into
 * another sheet, the address leads there - whichever sheet it comes from. Otherwise the link landed
 * on its old sheet without the option and without a hint.
 */
const RETIRED_SETTINGS_OPTIONS: Readonly<Record<string, SettingsTarget>> = Object.freeze({
  // The second on/off next to active modules (A7 P1-3): a module is switched on and off only there.
  'settings.rewardsEnableLabel': { path: '/settings/modules/active', section: 'modules-active' },
});

/**
 * The session tabs from before the sheet rework (2026-06). Historical: tab name -> sheet of that
 * time; `currentSettingsPath` lifts it to today's target.
 */
const LEGACY_SETTINGS_PATHS: Readonly<Record<string, string>> = Object.freeze({
  general: '/settings/personal/appearance',
  meals: '/settings/modules/kitchen',
  budget: '/settings/modules/budget',
  // Category maintenance deliberately lives in the module, next to its data.
  shopping: '/shopping?manage=categories',
  calendar: '/settings/modules/calendar',
  sync: '/settings/sync/calendar',
  account: '/settings/personal/account',
  family: '/settings/admin/family',
  'api-tokens': '/settings/admin/api',
  backup: '/settings/admin/backup',
});

const isAdminUser = (user: SettingsUser | null | undefined): boolean => user?.role === 'admin';

function sectionVisible(section: SettingsSection, user: SettingsUser | null | undefined): boolean {
  return (!section.adminOnly || isAdminUser(user))
    && (!section.module || canAccessNavModule(section.module));
}

/** The sections of a sheet in display order: first "Fuer mich" (for me), then the household. */
export function settingsSheetSections(sheet: SettingsLeaf | null | undefined, user: SettingsUser | null = null, { all = false }: { all?: boolean } = {}): SettingsSection[] {
  const sections = allSettingsSections().filter((section) => section.sheetId === sheet?.id
    && (all || sectionVisible(section, user)));
  return SETTINGS_SCOPES.flatMap((scope) => sections.filter((section) => section.scope === scope));
}

const sectionModuleCache = new WeakMap<SettingsSection, Promise<SettingsSheetModule>>();

/**
 * Loads a settings section module once and shares the pending/resolved promise.
 * Rejected loads are dropped from the cache so retry tries again.
 */
export function loadSettingsSection(section: SettingsSection): Promise<SettingsSheetModule> {
  const cached = sectionModuleCache.get(section);
  if (cached) return cached;
  const pending = Promise.resolve().then(() => section.loader()).catch((error) => {
    sectionModuleCache.delete(section);
    throw error;
  });
  sectionModuleCache.set(section, pending);
  return pending;
}

/**
 * Starts importing the visible section modules for a settings sheet ahead of click.
 * Swallows errors because speculative warming must not produce unhandled rejections.
 */
export function warmSettingsLeaf(leafOrId: SettingsLeaf | string | null | undefined, user: SettingsUser | null = null): void {
  const leaf = typeof leafOrId === 'string'
    ? allSettingsLeaves().find((entry) => entry.id === leafOrId) ?? null
    : leafOrId ?? null;
  if (!leaf || !sheetVisible(leaf, user)) return;
  for (const section of settingsSheetSections(leaf, user)) {
    loadSettingsSection(section).catch(() => {});
  }
}

/**
 * A module sheet follows the module right (#1607). Until then the settings asked only for the role:
 * a member with `health: none` saw the health sheet open and operable, while the sidebar had long
 * stopped showing the module and the server refused every call with 403.
 *
 * `none` hides - the same answer the router takes for the navigation (`canAccessNavModule`), and
 * therefore also the same exceptions: admins and the overview are never locked, and without loaded
 * rights full access applies. `read` stays visible; whether the sheets there are still operable is
 * open (#1265).
 *
 * The kitchen has no right of its own (it combines meals, shopping and pantry), so the sheet itself
 * always passes here. Its one section for members (`feed-meals`) names its module (`module`,
 * sectionVisible()), and a sheet without a visible section is hidden anyway.
 */
function sheetModuleAccessible(sheet: SettingsLeaf | null | undefined): boolean {
  return !sheet?.module || canAccessNavModule(sheet.module);
}

function sheetVisible(sheet: SettingsLeaf, user: SettingsUser | null | undefined): boolean {
  return sheetModuleAccessible(sheet) && settingsSheetSections(sheet, user).length > 0;
}

/** Visible and in the list. A sheet that is not listed still opens under its address (findSettingsLeaf). */
function sheetListed(sheet: SettingsLeaf, user: SettingsUser | null | undefined): boolean {
  return sheetVisible(sheet, user) && (sheet.listed?.() ?? true);
}

/* THE MODULE SHEETS FOLLOW THE SIDEBAR (R14, A7 P3). They stood in the order of this file - budget
 * before health, contacts before documents -, while the sidebar next to them shows groups and the
 * household's arrangement. The same sorting as there (sortNavigationItems: group, then the chosen
 * order), the same source (the router holds it, shell/modules.ts). Without a router
 * (tests) the order of this file applies within the groups. */
function currentModuleOrder(): string[] {
  return peekModules()?.moduleOrder() ?? [];
}

/**
 * The sheets of an area that this role sees: first the general ones, then the module sheets in the
 * order of the sidebar, last those with `placement: 'end'` ("Eigenes Modul hinzufuegen" (add own
 * module) closes the list).
 */
export function settingsSheetsForDomain(domainId: string, user: SettingsUser | null | undefined, { moduleOrder = currentModuleOrder() }: { moduleOrder?: readonly string[] } = {}): SettingsLeaf[] {
  const visible = allSettingsLeaves().filter((sheet) => sheet.domainId === domainId && sheetListed(sheet, user));
  const end = visible.filter((sheet) => sheet.placement === 'end');
  const sheets = visible.filter((sheet) => sheet.placement !== 'end');
  if (!sheets.some((sheet) => sheet.module)) return [...sheets, ...end];
  return [
    ...sheets.filter((sheet) => !sheet.module),
    ...sortNavigationItems(sheets.filter((sheet) => sheet.module), moduleOrder),
    ...end,
  ];
}

export function filterSettingsDomains(user: SettingsUser | null | undefined): SettingsDomain[] {
  return SETTINGS_DOMAINS.filter((domain) => (isAdminUser(user) || !domain.adminOnly)
    && settingsSheetsForDomain(domain.id, user).length > 0);
}

/**
 * The renamed old paths. The router must know them as routes, otherwise a direct call (bookmark,
 * shared link) matches nothing at all and the redirect would never take effect.
 */
export const RENAMED_SETTINGS_SOURCE_PATHS = Object.freeze(Object.keys(MOVED_SETTINGS_PATHS));

/** Resolves a moved path to its sheet of today; otherwise unchanged. */
export function currentSettingsPath(path: string): string {
  return MOVED_SETTINGS_PATHS[path]?.path ?? path;
}

/**
 * The full new address of an old path: sheet + `?section=`; the remaining parameters (OAuth result,
 * `?option=`) stay. A resolved sheet (`modules-options`) follows a passed option into the section
 * that holds it today - yesterday's search hit lands at the right spot. A retired option
 * (RETIRED_SETTINGS_OPTIONS) also leads away from a living sheet, to the place that carries it
 * today; the option itself drops out of the address.
 *
 * @param path the old path
 * @param search the query string or its parameters
 * @returns the new address, or null when neither the path nor the option was moved
 */
export function movedSettingsUrl(path: string, search: URLSearchParams | string = ''): string | null {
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
    if (sheet) target = { path: sheet.path, section: owner!.id };
  }
  params.delete('section');
  const rest = params.toString();
  return `${target.path}?section=${encodeURIComponent(target.section)}${rest ? `&${rest}` : ''}`;
}

export function findSettingsLeaf(path: string | null | undefined, user: unknown): SettingsLeaf | null {
  const target = currentSettingsPath(path as string);
  const sheet = allSettingsLeaves().find((entry) => entry.path === target);
  if (!sheet || !sheetVisible(sheet, user as SettingsUser | null | undefined)) return null;
  return sheet;
}

export function settingsOverviewUrl(domainId: string | null = null): string {
  return domainId
    ? `/settings?view=domain&domain=${encodeURIComponent(domainId)}`
    : '/settings?view=domains';
}

/** Address of a section on its sheet. */
export function settingsSectionUrl(sheet: SettingsLeaf, sectionId: string): string {
  return `${sheet.path}?section=${encodeURIComponent(sectionId)}`;
}

/** From how many sections a sheet shows jump marks: MORE than three. */
const SHEET_JUMP_MIN_SECTIONS = 4;

/**
 * The jump marks of a sheet: per visible section its id, name and address.
 *
 * ONLY FOR LONG SHEETS (critique 2026-10-05, R16). The calendar sheet measured 4319px on mobile, with
 * five sections one below the other. The jump target `?section=` existed, but there was no way to it
 * that stands in the sheet. Three sections are one glance - below that there are no marks, otherwise
 * every short sheet would get a navigation that is longer than its path.
 *
 * @returns the id, label key and address of each section; empty for short sheets
 */
export function settingsSheetJumpTargets(sheet: SettingsLeaf, user: SettingsUser | null = null): Array<{ id: string; labelKey?: string; url: string }> {
  const sections = settingsSheetSections(sheet, user);
  if (sections.length < SHEET_JUMP_MIN_SECTIONS) return [];
  return sections.map((section) => ({
    id: section.id,
    labelKey: section.labelKey,
    url: settingsSectionUrl(sheet, section.id),
  }));
}

/**
 * The sheet that is preselected on desktop when the address names none (S3): the first visible one of
 * the wanted area, otherwise the first one at all.
 */
export function firstSettingsSheet(user: SettingsUser | null | undefined, domainId: string | null = null): SettingsLeaf | null {
  const domains = filterSettingsDomains(user);
  const domain = domains.find((entry) => entry.id === domainId) ?? domains[0];
  return domain ? settingsSheetsForDomain(domain.id, user)[0] ?? null : null;
}

export function resolveSettingsDestination(path: string, user: SettingsUser | null | undefined, storedPath?: string | null): string {
  if (path !== '/settings') return findSettingsLeaf(path, user)?.path ?? '/settings/personal/account';
  return findSettingsLeaf(storedPath, user)?.path ?? '/settings/personal/account';
}

export function migrateLegacySettingsTab(value: string | null | undefined): string | null {
  const legacy = LEGACY_SETTINGS_PATHS[value as string];
  // The table stays historical (tab name -> sheet of that time); that a sheet has been moved on since,
  // only `currentSettingsPath` knows.
  return legacy ? currentSettingsPath(legacy) : null;
}

export function readStoredSettingsDestination(user: SettingsUser | null | undefined, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = sessionStorage): string | null {
  const current = storage.getItem(SETTINGS_STORAGE_KEY);
  // Return the canonical path, not the stored one: a target stored before the IA rework should land at
  // the new place, not on the old URL.
  const leaf = findSettingsLeaf(current, user);
  if (leaf && sheetListed(leaf, user)) return leaf.path;
  const legacy = storage.getItem(LEGACY_SETTINGS_STORAGE_KEY);
  const migrated = migrateLegacySettingsTab(legacy);
  if (migrated) {
    storage.removeItem(LEGACY_SETTINGS_STORAGE_KEY);
    if (migrated.startsWith('/settings/') && findSettingsLeaf(migrated, user)) {
      storage.setItem(SETTINGS_STORAGE_KEY, migrated);
    }
    return migrated;
  }
  // `null` instead of an invented target: whoever has never been in the settings has no "last visited
  // sheet" (critique 2026-07-27). The caller decides (on mobile the overview, on desktop the first sheet).
  return null;
}

/**
 * THIS ENTRY SHOWED THE OVERVIEW (critique R22, D2). The last visited sheet is restored only when
 * entering from outside; a back navigation to an entry that showed the overview follows the address.
 * Before, going back from a sheet jumped to `/settings` - and the restoration immediately sent it back
 * into the sheet: overview -> appearance -> back stayed on /settings/personal/appearance (measured on
 * mobile, a5 P1). The mark sits in the history state, not in storage: it applies exactly to this entry
 * and survives a reload. The rest of the state (`path`, `scrollKey`) stays.
 */
const SETTINGS_OVERVIEW_MARK = 'settingsOverview';

export function settingsOverviewShown(state: Record<string, unknown> | null | undefined): boolean {
  return Boolean(state && typeof state === 'object' && state[SETTINGS_OVERVIEW_MARK] === true);
}

export function withSettingsOverviewMark(state: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return { ...(state && typeof state === 'object' ? state : {}), [SETTINGS_OVERVIEW_MARK]: true };
}

/**
 * Marks the current entry as the overview - only while it IS `/settings`: on desktop preselectSheet()
 * has already set the address to the first sheet, and then the entry is no longer an overview.
 */
export function markSettingsOverviewEntry(
  hist: Pick<History, 'state' | 'replaceState'> | null | undefined = globalThis.history,
  loc: Pick<Location, 'pathname'> | null | undefined = globalThis.location,
): void {
  if (!hist || loc?.pathname !== '/settings' || settingsOverviewShown(hist.state)) return;
  try {
    hist.replaceState(withSettingsOverviewMark(hist.state), '');
  } catch {
    // Without the mark, a later back navigation restores the sheet - as before.
  }
}

/**
 * Comparison form of the search: lower case, diacritics removed, so that "wetter" also finds "Wetter"
 * and "prazdniny" also "prázdniny".
 */
function normalizeSettingsSearch(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
}

/** One option from `options`, in a uniform form. */
function optionEntry(option: SettingsOption): SettingsOptionEntry {
  return typeof option === 'string'
    ? { key: option, also: [], terms: [] }
    : { key: option.key, also: option.also ?? [], terms: option.terms ?? [], synonyms: option.synonyms ?? null };
}

/**
 * Keyword search across sheets, their sections AND their individual options - THE ONE search of the
 * settings, used by the root (header search) and the sidebar alike. Pure and without DOM: `translate`
 * comes from the caller (in the browser `t`, in the test the de locale).
 *
 * A sheet hits via title, description and area; a section via the name and the description of the
 * earlier sheet ("Feed-Abos"), provided it does not already hit via its sheet; an option via its
 * label, its `also` keys and its `terms`.
 *
 * @param query the search text
 * @param opts.user the signed-in user, or null
 * @param opts.translate i18n lookup
 */
export function searchSettings(query: string | null | undefined, { user, translate }: { user?: SettingsUser | null; translate: (key: string) => string }): SettingsSearchHits {
  const needle = normalizeSettingsSearch(String(query ?? '').trim());
  if (!needle) return { leaves: [], sections: [], options: [] };
  const domainLabels = new Map(filterSettingsDomains(user).map((domain): [string, string] => [domain.id, translate(domain.labelKey)]));
  const visible = allSettingsLeaves().filter((leaf) => domainLabels.has(leaf.domainId) && sheetListed(leaf, user));
  const hit = (text: string) => normalizeSettingsSearch(text).includes(needle);

  const leaves = visible.filter((leaf) => hit(
    `${settingsLeafLabel(leaf, translate)} ${settingsLeafDescription(leaf, translate)} ${domainLabels.get(leaf.domainId)} ${leaf.synonyms ? translate(leaf.synonyms) : ''}`,
  ));
  const leafIds = new Set(leaves.map((leaf) => leaf.id));

  const sections: SettingsSectionHit[] = [];
  const options: SettingsOptionHit[] = [];
  for (const leaf of visible) {
    for (const section of settingsSheetSections(leaf, user)) {
      const label = leaf.extensionModule ? settingsLeafLabel(leaf, translate) : translate(section.labelKey!);
      // A section that IS its sheet (account, household) carries the same name - the hit would appear twice.
      if (!leafIds.has(leaf.id) && section.id !== leaf.id
        && hit(`${label} ${leaf.extensionModule ? settingsLeafDescription(leaf, translate) : translate(section.descriptionKey!)}`)) {
        sections.push({ leaf, section, label });
      }
      for (const option of (section.options ?? []).map(optionEntry)) {
        const optionLabel = translate(option.key);
        // SYNONYMS (R23 S10, critique G6 P3 "search without synonyms"): "Dark Mode" found no "Design",
        // and "Kennwort" (password) found no "Passwort aendern" (change password). One key per option,
        // with the words people type for it in THIS language - translated, unlike `terms`.
        const haystack = [optionLabel, ...option.also.map(translate), ...option.terms, option.synonyms ? translate(option.synonyms) : ''].join(' ');
        if (hit(haystack)) options.push({ leaf, section, key: option.key, label: optionLabel });
      }
    }
  }
  return { leaves, sections, options };
}

/**
 * THE HIT THAT IS CALLED SO COMES FIRST (critique R24, G6-Einst-P3-5). "passwort" found the sheets
 * Konto and E-Mail (SMTP) via their description and listed the option "Passwort aendern" behind
 * them - the row that is named exactly like the search term stood last. Rank 0: the label starts with
 * the term; 1: it contains it; 2: only description, area or synonym. Within a rank the order stays
 * (sheet, section, option).
 *
 * @param hits the result of searchSettings
 * @param query the search text
 * @param translate i18n lookup
 */
export function orderSettingsHits(hits: SettingsSearchHits, query: string | null | undefined, translate: (key: string) => string): SettingsHit[] {
  const needle = normalizeSettingsSearch(String(query ?? '').trim());
  const rank = (label: string) => {
    const text = normalizeSettingsSearch(label);
    if (needle && text.startsWith(needle)) return 0;
    return needle && text.includes(needle) ? 1 : 2;
  };
  const all = [
    ...hits.leaves.map((leaf) => ({ kind: 'leaf' as const, leaf, label: settingsLeafLabel(leaf, translate) })),
    ...hits.sections.map(({ leaf, section, label }) => ({ kind: 'section' as const, leaf, section, label })),
    ...hits.options.map(({ leaf, section, key, label }) => ({ kind: 'option' as const, leaf, section, key, label })),
  ];
  return all
    .map((hit, index) => ({ ...hit, rank: rank(hit.label), index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ index, ...hit }) => hit);
}

/** Jump target of an option hit: the sheet, with the option as its anchor. */
export function settingsOptionUrl(leaf: SettingsLeaf, key: string | undefined): string {
  return `${leaf.path}?option=${encodeURIComponent(key as string)}`;
}
