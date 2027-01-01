import assert from 'node:assert/strict';
import { litDocument, markupOf, nodesMarkup } from './lit-markup.js';
import { readdirSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { readFileSync } from './read-source.js';
import { test } from 'node:test';

import {
  LEGACY_SETTINGS_STORAGE_KEY,
  SETTINGS_DOMAINS,
  SETTINGS_LEAVES,
  SETTINGS_SCOPES,
  SETTINGS_SECTIONS,
  SETTINGS_STORAGE_KEY,
  filterSettingsDomains,
  currentSettingsPath,
  RENAMED_SETTINGS_SOURCE_PATHS,
  findSettingsLeaf,
  firstSettingsSheet,
  movedSettingsUrl,
  settingsSectionUrl,
  settingsSheetSections,
  migrateLegacySettingsTab,
  readStoredSettingsDestination,
  settingsOverviewShown,
  withSettingsOverviewMark,
  markSettingsOverviewEntry,
  resolveSettingsDestination,
  searchSettings,
  orderSettingsHits,
  settingsOptionUrl,
  settingsOverviewUrl,
} from '../public/settings/registry.ts';
import {
  DEFAULT_MOBILE_NAV_ORDER,
  KITCHEN_CHILD_IDS,
  NAV_SECTION,
  expandModuleOrder,
  groupBuiltInModules,
  moduleSection,
  normalizeModuleOrder,
  normalizeMobileNavOrder,
  resolveMobileNavOrder,
  sortNavigationItems,
} from '../public/shell/module-order.ts';
import {
  applyHolidaySubdivisionSelection,
  countrySchoolHolidaysAvailable,
  ensureHolidayLayerSelection,
  isHolidayCountryResolved,
  groupLookupAfterSubdivisions,
  hasHolidayRegion,
  holidayRegionKey,
  holidayRegionLabel,
  pickNextHolidayRegionColor,
  resolveHolidayGroup,
  resolveHolidayLocation,
  runHolidayDiscovery,
  shouldApplySubdivisionResponse,
} from '../public/settings/pages/modules-calendar/holiday-place.ts';
import { bindHolidays, createSchoolAvailabilityUpdater, holidaysSection } from '../public/settings/pages/modules-calendar/holidays.ts';
import { draw } from '../public/utils/lit-draw.ts';
import { apiStub, installGlobals, settle, withStage } from './overview-harness/stage.js';
import { persistCurrencySelection } from '../public/settings/currency.ts';
import { selectBudget, selectUnits } from './select-budget.js';
import { CURRENCY_CODES } from '../public/shared/currency-codes.ts';
import {
  hasValidWeatherCoords,
  isConnectedWeatherControl,
} from '../public/settings/weather-location.ts';
import {
  persistMealTypeSelection,
} from '../public/settings/pages/modules-kitchen.ts';
import {
  buildMobileNavigationPayload,
  buildOrderPayload,
  kitchenGroupHidden,
} from '../public/settings/pages/modules-navigation/rows.ts';
import {
  buildActiveModulesPayload,
  persistHouseholdToggle,
} from '../public/settings/pages/modules-active.ts';
import {
  parseGraceDaysInput,
} from '../public/settings/pages/modules-countdowns.ts';
import { routerSource, settingsLeafSource } from './page-files.js';
import { appSources } from './app-sources.js';
import { appCss, live, nameOf, withShell } from './drawn-app.js';
import { drawing, first, len, master, token, val } from './drawn-masters.js';
import { DESKTOP, PHONE, elementOf } from './css-cascade.js';
import { contrastRatio } from '../public/utils/contrast.ts';
import { readFile as readRaw } from './read-source.js';

/**
 * A settings sheet reads without its types, every other file as it stands.
 * @type {(path: string | URL, encoding: 'utf8') => Promise<string>}
 */
const readFile = (path, encoding) => (String(path).includes('/public/settings/pages/')
  ? Promise.resolve(settingsLeafSource(path)) : readRaw(path, encoding));

/** @typedef {import('./fake-dom.js').FakeElement} El */
/** Die Kaskade eines Einstellungsblatts, fuer Markup, das kein Abzug zeichnet. */
const settingsCss = () => appCss(master('settings-modules-active').sheet);
/** Ein Element unter dem Zeiger oder am Fokus. @param {El} el @param {...string} states */
const touched = (el, ...states) => live(new Map([[el, new Set(states)]]));
/** Die Route einer Adresse ohne ihren Titel. @param {any} route */
const routed = ({ path, page, requiresAuth, module }) => ({ path, page, requiresAuth, module });
const SETTINGS_PAGE = { page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings' };

const member = { role: 'member' };
const admin = { role: 'admin' };

test('extension settings sheet carries the navigation name and icon of its module', async () => {
  const registry = await import('../public/settings/registry.ts');
  const base = { id: 'name-test', name: 'Manifest name', enabled: true, status: 'enabled', menu: { label: 'Menu label' } };
  const label = (module) => {
    registry.setExtensionSettingsModules([module]);
    return registry.settingsLeafLabel(/** @type {any} */ (registry.findSettingsLeaf('/settings/modules/ext/name-test', { role: 'admin' })), (key) => key);
  };
  try {
    assert.equal(label({ ...base, settings: { entry: '/x.js', sections: ['mine'] } }), 'Menu label');
    assert.equal(label({ ...base, settings: { entry: '/x.js', sections: ['mine'], labelKey: 'settings.title' } }), 'Menu label',
      'an untranslated settings.labelKey falls back to the navigation name');
    assert.equal(label({ ...base, menu: {}, settings: { entry: '/x.js', sections: ['mine'] } }), 'Manifest name');
    const icon = (module) => {
      registry.setExtensionSettingsModules([{ ...base, settings: { entry: '/x.js', sections: ['mine'] }, ...module }]);
      return registry.findSettingsLeaf('/settings/modules/ext/name-test', { role: 'admin' })?.icon;
    };
    assert.equal(icon({ icon: 'star', menu: { icon: 'sparkles' } }), 'sparkles');
    assert.equal(icon({ icon: 'star', menu: {} }), 'star');
    assert.equal(icon({ menu: {} }), 'box');
  } finally {
    registry.setExtensionSettingsModules([]);
  }
});

test('an extension settings sheet follows the module list into the route table and the document title', async () => {
  const { stub } = apiStub({ get: () => ({ data: [{ id: 'sync-test', name: 'Own', enabled: true, status: 'enabled', settings: { entry: '/x.js', sections: ['mine'] } }] }) });
  await withStage({}, async ({ doc }) => {
    const { syncThirdPartyModules } = await import('../public/shell/router/session-sync.ts');
    const { allRoutes } = await import('../public/shell/router/routes.ts');
    const { updateBranding } = await import('../public/shell/router/branding.ts');
    const { shellState } = await import('../public/shell/router/state.ts');
    const { setExtensionSettingsModules } = await import('../public/settings/registry.ts');
    const { setExtensionModules } = await import('../public/utils/extension-widgets.ts');
    const path = '/settings/modules/ext/sync-test';
    const undo = installGlobals({ __apiStub: stub });
    try {
      assert.equal(allRoutes().some((route) => route.path === path), false, 'Vorbedingung');
      await syncThirdPartyModules();
      assert.deepEqual(allRoutes().filter((route) => route.path === path).map(routed), [{ path, ...SETTINGS_PAGE }]);
      updateBranding(path);
      assert.match(doc.title, /^nav\.settings · /, 'the sheet reads its title from the generated route');
    } finally {
      undo();
      shellState._thirdPartyModules = [];
      setExtensionModules([]);
      setExtensionSettingsModules([]);
    }
  });
});
const registryTranslationKeys = [
  ...SETTINGS_DOMAINS.map((domain) => domain.labelKey),
  ...SETTINGS_LEAVES.flatMap((leaf) => [leaf.labelKey, leaf.descriptionKey]),
  ...SETTINGS_SECTIONS.flatMap((section) => [section.labelKey, section.descriptionKey]),
];
const sharedTranslationKeys = [
  'settings.navigationLabel',
  'settings.breadcrumbLabel',
  'settings.scopeMine',
  'settings.scopeHousehold',
  'settings.moduleStatusOn',
  'settings.moduleStatusOff',
  'settings.backToSettings',
  'settings.retry',
  'settings.loadError',
  'settings.accessRedirected',
  'settings.moreProviders',
  'settings.providerSpecific',
  'settings.legacy',
  'settings.appleLegacyHint',
  'settings.documentBackupWarning',
  'settings.kitchenActiveCount',
  'settings.enabledReminderListCount',
  'settings.lastSyncValue',
  'settings.neverSynced',
  'settings.mobileNavigationTitle',
  'settings.mobileNavigationHint',
  'settings.mobileNavigationSlotLabel',
  'settings.mobileNavigationSaved',
  'settings.desktopNavigationTitle',
  'settings.desktopNavigationHint',
  'nav.sectionOverview',
  'nav.sectionPlan',
  'nav.sectionHousehold',
  'nav.sectionPeople',
  'nav.sectionFinance',
  'nav.sectionCustomModules',
  'shopping.manageCategories',
];
const settingsTranslationKeys = [...new Set([...registryTranslationKeys, ...sharedTranslationKeys])];

function getTranslation(locale, key) {
  return key.split('.').reduce((value, segment) => value?.[segment], locale);
}

test('settings leaves have unique IDs and paths', () => {
  assert.equal(new Set(SETTINGS_LEAVES.map((leaf) => leaf.id)).size, SETTINGS_LEAVES.length);
  assert.equal(new Set(SETTINGS_LEAVES.map((leaf) => leaf.path)).size, SETTINGS_LEAVES.length);
});

test('die Blaetter verteilen sich wie beschlossen auf drei Bereiche, je Modul ein Blatt (R10)', () => {
  // Re-Critique 2026-09-27 (A7 P1-3): vier Bereiche mit 32 Blaettern, ein Modul
  // an bis zu fuenf Orten. Jetzt Konto / Haushalt / Module, und je Modul EIN
  // Blatt - die Verteilung ist die IA-Aussage, keine nackte Gesamtzahl.
  const perDomain = {};
  for (const leaf of SETTINGS_LEAVES) perDomain[leaf.domainId] = (perDomain[leaf.domainId] ?? 0) + 1;
  // R14 (A7 P2-3): Inventar und Entsorgung bekommen ein Blatt fuer ihren Feed.
  // Dazu "Eigenes Modul hinzufuegen" (modules-install): Drittmodule zu
  // installieren ist eine Handlung im Modul-Bereich, kein Modul - deshalb ein
  // Blatt ohne `module`, aber in derselben Domaene.
  // R23 D14: die Kalender-Synchronisation ist ein eigenes Blatt (vorher 16).
  // #4201: das Blatt KI-Apps, in Liste und Suche nur bei Bedarf (`listed`).
  assert.deepEqual(perDomain, { personal: 6, admin: 8, modules: 17 });
  assert.deepEqual(SETTINGS_DOMAINS.map((domain) => domain.id), ['personal', 'admin', 'modules']);
  // Jedes Blatt haengt an einem existierenden Bereich, jeder Abschnitt an
  // einem existierenden Blatt, und kein Blatt ist leer.
  const domainIds = new Set(SETTINGS_DOMAINS.map((domain) => domain.id));
  const sheetIds = new Set(SETTINGS_LEAVES.map((leaf) => leaf.id));
  for (const leaf of SETTINGS_LEAVES) {
    assert.ok(domainIds.has(leaf.domainId), `${leaf.id}: unbekannter Bereich "${leaf.domainId}"`);
    assert.ok(settingsSheetSections(leaf, admin).length > 0, `${leaf.id}: Blatt ohne Abschnitt`);
  }
  for (const section of SETTINGS_SECTIONS) {
    assert.ok(sheetIds.has(section.sheetId), `${section.id}: unbekanntes Blatt "${section.sheetId}"`);
    assert.ok(SETTINGS_SCOPES.includes(section.scope), `${section.id}: unbekannte Reichweite "${section.scope}"`);
  }
  assert.equal(new Set(SETTINGS_SECTIONS.map((section) => section.id)).size, SETTINGS_SECTIONS.length);
  // Je Modul hoechstens EIN Blatt - mit EINER benannten Ausnahme (R23 D14,
  // Ulas 2026-10-24): die Kalender-Synchronisation (Konten, Anbieter,
  // Nachtrag) steht neben dem Kalender, das Blatt hatte 12 Karten und 3473px.
  const modules = SETTINGS_LEAVES.filter((leaf) => leaf.module && leaf.id !== 'module-calendar-sync').map((leaf) => leaf.module);
  assert.equal(new Set(modules).size, modules.length, 'ein Modul hat zwei Blaetter');
  // Die Sammelschublade ist aufgeloest: kein Blatt heisst mehr Modul-Optionen.
  assert.equal(SETTINGS_LEAVES.some((leaf) => leaf.labelKey === 'settings.pageModuleOptions'), false);
});

test('settings registry is immutable', () => {
  assert.equal(Object.isFrozen(SETTINGS_DOMAINS), true);
  assert.equal(Object.isFrozen(SETTINGS_LEAVES), true);
  assert.equal(SETTINGS_DOMAINS.every(Object.isFrozen), true);
  assert.equal(SETTINGS_LEAVES.every(Object.isFrozen), true);
});

test('Gravatar: nur eine einzelne, vollstaendige gespeicherte Adresse gibt den Knopf frei', async () => {
  // Der Server hasht die GESPEICHERTE Adresse; was im Feld steht, kennt er
  // nicht. Darum entscheidet das geladene Profil, nicht die Eingabe - und die
  // Sperre ist aria-disabled, damit der Knopf per Tastatur erreichbar bleibt
  // und die Hinweiszeile sagt, warum er noch nichts tut.
  const { hasSavedEmail } = await import('/settings/pages/personal-account/profile.ts');

  assert.equal(hasSavedEmail({ email: 'a@b.de' }), true);
  // Dieselbe Regel wie memberEmail() auf dem Server: eine Liste oder ein
  // zweites @ ist keine Adresse - der Knopf bliebe sonst aktiv und liefe in 400.
  for (const user of [{ email: null }, { email: '' }, { email: '   ' }, {}, null, undefined,
    { email: 'a@x.de, b@y.de' }, { email: 'a@x.de b@y.de' }, { email: 'a@@b.de' }, { email: '@b.de' }]) {
    assert.equal(hasSavedEmail(user), false, JSON.stringify(user));
  }
});

test('Gravatar: jeder Grund, den die Route nennen kann, hat seinen Satz, 429 liest sich als zu oft', async () => {
  const { GRAVATAR_REASON_KEYS, gravatarErrorText } = await import('/settings/pages/personal-account/profile.ts');
  // Der Vertrag der Route (POST /auth/me/avatar/gravatar): keiner dieser
  // Gruende darf auf den englischen Servertext zurueckfallen.
  const reasons = [
    'no_email', 'gravatar_disabled', 'gravatar_not_found', 'gravatar_unreachable',
    'gravatar_too_large', 'gravatar_not_image', 'gravatar_rate_limited',
    'gravatar_stale', 'not_a_household_member',
  ];
  assert.deepEqual(Object.keys(GRAVATAR_REASON_KEYS).sort(), [...reasons].sort());

  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  const en = JSON.parse(await readFile(new URL('../public/locales/en.json', import.meta.url), 'utf8'));
  for (const reason of reasons) {
    const key = GRAVATAR_REASON_KEYS[reason];
    assert.equal(gravatarErrorText({ status: 400, data: { reason }, message: 'Server text' }), key);
    for (const [name, locale] of [['de', de], ['en', en]]) {
      assert.equal(typeof getTranslation(locale, key), 'string', `${name}: ${key}`);
    }
  }
  for (const key of ['settings.gravatarUse', 'settings.gravatarFetching', 'settings.gravatarHint', 'settings.gravatarDone']) {
    assert.equal(typeof getTranslation(de, key), 'string', key);
  }
  assert.equal(gravatarErrorText({ status: 429, data: { error: 'Too many requests' } }), 'settings.gravatarErrorRateLimited');
  // Ein unbekannter Fall sagt den allgemeinen Satz, nie den Servertext (#1909).
  assert.equal(gravatarErrorText({ status: 500, data: { reason: 'something_new' }, message: 'Server text' }), 'common.errorGeneric');
  assert.equal(gravatarErrorText(new Error('offline')), 'common.errorGeneric');
  assert.equal(gravatarErrorText({ status: 0, message: 'Failed to fetch' }), 'common.errorOfflineMutation');
  // Mit dem Host des gewaehlten Dienstes reist er als Parameter in den Satz.
  assert.equal(
    gravatarErrorText({ status: 502, data: { reason: 'gravatar_unreachable' } }, 'seccdn.libravatar.org'),
    'settings.gravatarErrorUnreachable{"host":"seccdn.libravatar.org"}',
  );
});

test('navigation settings leaf imports without browser globals and exports render', async () => {
  const module = await import('/settings/pages/modules-navigation.ts');
  assert.equal(typeof module.render, 'function');
});

test('Mitglieder können ihre eigene Navigation erreichen', () => {
  // module_order und mobile_nav_order sind per-user (cfgUserSet, kein Admin-Check),
  // das Blatt lag aber hinter adminOnly - 5 von 6 Mitgliedern kamen nie hin
  // (Critique 2026-07-27). Seit R10 steht es bei den Modulen, fuer alle.
  assert.equal(findSettingsLeaf('/settings/modules/navigation', member)?.id, 'modules-navigation');
  assert.equal(findSettingsLeaf('/settings/modules/navigation', admin)?.id, 'modules-navigation');
  // Der Pfad von vor R10 bleibt erreichbar und landet am neuen Ort.
  assert.equal(findSettingsLeaf('/settings/personal/navigation', member)?.path, '/settings/modules/navigation');
  const section = SETTINGS_SECTIONS.find((entry) => entry.id === 'modules-navigation');
  assert.ok(section);
  assert.equal(section.adminOnly, false);
  assert.equal(section.scope, 'mine');
});

test('das persoenliche Blatt traegt keinen haushaltweiten Schalter, das Blatt des Haushalts keinen persoenlichen', () => {
  // Zwei Schalter mit zwoelf Pixel Abstand trugen verschiedene Reichweiten (Critique 2026-08-16, P0). Wer
  // `disabled_modules` schreibt, haelt "S1" unten; die abgeschickten Schluessel misst test:settings-module-lists-browser.
  const HOUSEHOLD = '[data-built-in-module-toggle], [data-kitchen-child-toggle], [data-third-party-module-toggle]';
  const PERSONAL = '[data-module-hide]';
  const on = (/** @type {string} */ selector) => [...new Set(drawing(selector).map(({ m }) => m.page))].filter((page) => page.startsWith('settings'));
  // `settings` ist die Uebersicht mit dem Blatt der Aktiven Module daneben.
  assert.deepEqual(on(HOUSEHOLD), ['settings', 'settings-modules-active']);
  assert.deepEqual(on(PERSONAL), ['settings-modules-navigation']);
});

test('das Blatt der aktiven Module liegt adminOnly in der Modul-Domaene', () => {
  const leaf = SETTINGS_LEAVES.find((entry) => entry.id === 'modules-active');
  assert.ok(leaf, 'Blatt modules-active fehlt in der Registry');
  assert.equal(leaf.domainId, 'modules');
  assert.deepEqual(settingsSheetSections(leaf, admin).map((section) => section.adminOnly), [true]);
  assert.equal(findSettingsLeaf('/settings/modules/active', admin)?.id, 'modules-active');
  assert.equal(findSettingsLeaf('/settings/modules/active', member), null);
});

test('members only see the account and module settings domains', () => {
  // Haushalt bleibt Admin-Sache; bei den Modulen sieht ein Mitglied nur die
  // Blaetter mit einem "Fuer mich"-Abschnitt.
  assert.deepEqual(filterSettingsDomains(member).map((domain) => domain.id), ['personal', 'modules']);
});

test('admins see all settings domains', () => {
  assert.deepEqual(
    filterSettingsDomains(admin).map((domain) => domain.id),
    ['personal', 'admin', 'modules'],
  );
});

test('verschobene Blatt-Pfade landen am neuen Ort statt beim Fallback', () => {
  // Alte Bookmarks und gespeicherte Ziele duerfen nicht stumm auf
  // `personal/account` fallen - auch die aus aelteren Umbauten nicht.
  assert.equal(findSettingsLeaf('/settings/documents/storage', admin)?.path, '/settings/modules/documents');
  assert.equal(findSettingsLeaf('/settings/sync/dms', admin)?.path, '/settings/modules/documents');
  assert.equal(currentSettingsPath('/settings/sync/storage'), '/settings/modules/documents');
  assert.equal(currentSettingsPath('/settings/modules/documents'), '/settings/modules/documents');
  assert.equal(currentSettingsPath('/settings/unbekannt'), '/settings/unbekannt');
  assert.equal(movedSettingsUrl('/settings/documents/dms'), '/settings/modules/documents?section=documents-dms');
  // The old Documents bookmark now reaches the personal-token section,
  // while household storage and DMS administration remain hidden.
  const leaf = findSettingsLeaf('/settings/documents/storage', member);
  assert.equal(leaf?.id, 'module-documents');
  assert.deepEqual(settingsSheetSections(leaf, member).map((entry) => entry.id), ['documents-live-folders']);
});

test('das aufgelöste Übersicht-Blatt landet beim Haushalts-Wetter', () => {
  // "Übersicht" trug Haushalts-Wetter und App-Name (Critique 2026-07-27); der
  // Alt-Pfad zeigt seit R10 auf die Wetter-Quelle unter Haushalt > Integrationen.
  assert.equal(currentSettingsPath('/settings/modules/dashboard'), '/settings/admin/integrations');
  assert.equal(movedSettingsUrl('/settings/modules/dashboard'), '/settings/admin/integrations?section=admin-weather');
  assert.equal(findSettingsLeaf('/settings/modules/dashboard', member), null);
  assert.equal(SETTINGS_LEAVES.some((leaf) => leaf.id === 'modules-dashboard'), false);
});

test('Mitglieder erreichen ihre eigenen Termin-Vorgaben', () => {
  // calendar_default_reminders und calendar_default_assign_me schreiben per
  // cfgUserSet pro Nutzer (Critique 2026-07-27). Seit R10 "Fuer mich" im Blatt
  // Kalender - das Mitglied sieht das Blatt, aber nur seine Abschnitte.
  const section = SETTINGS_SECTIONS.find((entry) => entry.id === 'personal-calendar');
  assert.ok(section);
  assert.equal(section.adminOnly, false);
  assert.equal(section.scope, 'mine');
  const sheet = findSettingsLeaf('/settings/personal/calendar', member);
  assert.equal(sheet?.id, 'module-calendar');
  assert.deepEqual(settingsSheetSections(sheet, member).map((entry) => entry.id),
    ['personal-calendar', 'personal-calendar-subscriptions', 'personal-feeds', 'feed-birthdays']);
  // Der haushaltweite Teil bleibt adminOnly.
  // Seit R23 D14 steht die Synchronisation in einem eigenen Blatt.
  assert.deepEqual(settingsSheetSections(sheet, admin).filter((entry) => entry.adminOnly).map((entry) => entry.id),
    ['modules-calendar']);
});

test('Mitglieder erreichen ihr eigenes Zyklus-Opt-out (#760)', () => {
  // health_cycle_enabled_user schreibt per cfgUserSet pro Nutzer - derselbe
  // Schnitt wie bei personal-calendar.
  const sheet = findSettingsLeaf('/settings/personal/health', member);
  assert.equal(sheet?.id, 'module-health');
  // R14: dazu der eigene Zyklus-Export, der vorher im Kalender-Blatt stand.
  assert.deepEqual(settingsSheetSections(sheet, member).map((entry) => entry.id), ['personal-health', 'feed-cycle']);
  // Der haushaltweite Schalter bleibt daneben adminOnly.
  assert.deepEqual(settingsSheetSections(sheet, admin).map((entry) => entry.id),
    ['personal-health', 'feed-cycle', 'options-health', 'modules-health']);
});

test('die Modul-Optionen sind aufgeloest: jeder Teil steht im Blatt seines Moduls', async () => {
  // Re-Critique 2026-09-27 (A7 P1-3): "Modul-Optionen" war eine Sammelschublade
  // fuer Budget, Gesundheit, Haushaltshilfe, Aufgaben und Schichtplan.
  const parts = SETTINGS_SECTIONS.filter((section) => String(section.loader).includes('modules-options.ts'));
  assert.deepEqual(
    Object.fromEntries(parts.map((section) => [section.props?.part, section.sheetId])),
    {
      budget: 'module-budget',
      health: 'module-health',
      housekeeping: 'module-housekeeping',
      tasks: 'module-tasks',
      schedule: 'module-schedule',
      contacts: 'module-contacts',
    },
  );
  // The contact name order is the one any member may change, like the date format (#3791).
  for (const section of parts) assert.equal(section.adminOnly, section.id !== 'options-contacts', `${section.id} ist haushaltweit`);
  // Dass jedes Blatt nur seinen Teil zeichnet, haelt test-settings-loading-browser.js.
  // Die frueheren Alias-Pfade sind wieder eigene Blaetter.
  for (const path of ['/settings/modules/budget', '/settings/modules/housekeeping']) {
    assert.equal(currentSettingsPath(path), path);
    assert.equal(findSettingsLeaf(path, member), null);
  }
  // Ein Suchtreffer von gestern (`/settings/modules/options?option=...`) landet
  // am Abschnitt, der die Option heute fuehrt.
  assert.equal(movedSettingsUrl('/settings/modules/options', 'option=settings.healthCycleEnableLabel'),
    '/settings/modules/health?section=options-health&option=settings.healthCycleEnableLabel');
  assert.equal(movedSettingsUrl('/settings/modules/options'), '/settings/modules/budget?section=options-budget');
});

test('/settings/modules/health ist das Blatt Gesundheit samt Vorsorge-Typregister', () => {
  assert.equal(currentSettingsPath('/settings/modules/health'), '/settings/modules/health');
  const leaf = findSettingsLeaf('/settings/modules/health', admin);
  assert.equal(leaf?.id, 'module-health');
  assert.equal(leaf?.module, 'health');
  assert.ok(settingsSheetSections(leaf, admin).some((section) => section.id === 'modules-health'));
  assert.equal(settingsSheetSections(leaf, member).some((section) => section.id === 'modules-health'), false,
    'das Typregister bleibt adminOnly');
});

test('legacy settings tabs migrate to their new destinations', () => {
  assert.equal(migrateLegacySettingsTab('general'), '/settings/personal/appearance');
  assert.equal(migrateLegacySettingsTab('shopping'), '/shopping?manage=categories');
  assert.equal(migrateLegacySettingsTab('sync'), '/settings/modules/calendar-sync');
  assert.equal(migrateLegacySettingsTab('backup'), '/settings/admin/backup');
  // Ein Alt-Tab muss am heutigen Blatt ankommen, nicht an einem Zwischenstand.
  assert.equal(migrateLegacySettingsTab('budget'), '/settings/modules/budget');
});

test('legacy settings migration covers every previous tab', () => {
  assert.deepEqual(
    Object.fromEntries(
      ['general', 'meals', 'budget', 'shopping', 'calendar', 'sync', 'account', 'family', 'api-tokens', 'backup']
        .map((tab) => [tab, migrateLegacySettingsTab(tab)]),
    ),
    {
      general: '/settings/personal/appearance',
      meals: '/settings/modules/kitchen',
      budget: '/settings/modules/budget',
      shopping: '/shopping?manage=categories',
      calendar: '/settings/modules/calendar',
      sync: '/settings/modules/calendar-sync',
      account: '/settings/personal/account',
      family: '/settings/admin/family',
      'api-tokens': '/settings/admin/api',
      backup: '/settings/admin/backup',
    },
  );
});

test('findSettingsLeaf enforces role access', () => {
  assert.equal(findSettingsLeaf('/settings/admin/system', member), null);
  assert.equal(findSettingsLeaf('/settings/admin/system', admin)?.id, 'admin-system');
});

test('settingsOverviewUrl builds the settings domains overview URL', () => {
  assert.equal(settingsOverviewUrl(), '/settings?view=domains');
});

test('settingsOverviewUrl builds an encoded domain overview URL', () => {
  assert.equal(
    settingsOverviewUrl('sync'),
    '/settings?view=domain&domain=sync',
  );
});

test('resolveSettingsDestination restores an allowed stored leaf at the settings root', () => {
  assert.equal(
    resolveSettingsDestination('/settings', admin, '/settings/sync/storage'),
    '/settings/modules/documents',
  );
});

test('resolveSettingsDestination falls back when a stored leaf is invalid or forbidden', () => {
  assert.equal(
    resolveSettingsDestination('/settings', member, '/settings/admin/system'),
    '/settings/personal/account',
  );
  assert.equal(
    resolveSettingsDestination('/settings', member, '/settings/unknown'),
    '/settings/personal/account',
  );
});

test('resolveSettingsDestination preserves a directly allowed leaf', () => {
  assert.equal(
    resolveSettingsDestination('/settings/personal/device', member),
    '/settings/personal/device',
  );
});

test('resolveSettingsDestination falls back from an unknown direct settings path', () => {
  assert.equal(
    resolveSettingsDestination('/settings/not-a-page', admin),
    '/settings/personal/account',
  );
});

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    has: (key) => map.has(key),
    get size() {
      return map.size;
    },
  };
}

test('readStoredSettingsDestination restores a valid stored leaf', () => {
  const storage = createMemoryStorage({ [SETTINGS_STORAGE_KEY]: '/settings/modules/documents' });
  assert.equal(readStoredSettingsDestination(admin, storage), '/settings/modules/documents');
});

test('readStoredSettingsDestination hebt ein vor dem IA-Umbau gespeichertes Ziel an', () => {
  const storage = createMemoryStorage({ [SETTINGS_STORAGE_KEY]: '/settings/documents/dms' });
  assert.equal(readStoredSettingsDestination(admin, storage), '/settings/modules/documents');
});

// Ohne gueltiges gespeichertes Ziel gibt es kein "zuletzt besuchtes Blatt".
// Frueher stand hier `/settings/personal/account`, und der erste Besuch der
// Einstellungen landete wortlos in einem Formular; die Uebersicht war ueber die
// App-Navigation gar nicht erreichbar (Critique 2026-07-27). `null` heisst
// jetzt: der Aufrufer rendert die Uebersicht.
test('readStoredSettingsDestination liefert null fuer ein ungueltiges gespeichertes Blatt', () => {
  const storage = createMemoryStorage({ [SETTINGS_STORAGE_KEY]: '/settings/not-a-page' });
  assert.equal(readStoredSettingsDestination(admin, storage), null);
});

test('readStoredSettingsDestination ignoriert ein gespeichertes Admin-Blatt fuer ein Mitglied', () => {
  const storage = createMemoryStorage({ [SETTINGS_STORAGE_KEY]: '/settings/admin/system' });
  assert.equal(readStoredSettingsDestination(member, storage), null);
});

test('readStoredSettingsDestination removes the legacy key only after a successful migration', () => {
  const storage = createMemoryStorage({ [LEGACY_SETTINGS_STORAGE_KEY]: 'backup' });
  assert.equal(readStoredSettingsDestination(admin, storage), '/settings/admin/backup');
  assert.equal(storage.has(LEGACY_SETTINGS_STORAGE_KEY), false);
  assert.equal(storage.getItem(SETTINGS_STORAGE_KEY), '/settings/admin/backup');
});

test('readStoredSettingsDestination keeps an unmigratable legacy key in place', () => {
  const storage = createMemoryStorage({ [LEGACY_SETTINGS_STORAGE_KEY]: 'totally-unknown' });
  assert.equal(readStoredSettingsDestination(admin, storage), null);
  assert.equal(storage.has(LEGACY_SETTINGS_STORAGE_KEY), true);
  assert.equal(storage.getItem(SETTINGS_STORAGE_KEY), null);
});

test('readStoredSettingsDestination does not persist a migration that leaves Settings', () => {
  const storage = createMemoryStorage({ [LEGACY_SETTINGS_STORAGE_KEY]: 'shopping' });
  assert.equal(readStoredSettingsDestination(admin, storage), '/shopping?manage=categories');
  assert.equal(storage.has(LEGACY_SETTINGS_STORAGE_KEY), false);
  assert.equal(storage.getItem(SETTINGS_STORAGE_KEY), null);
});

test('readStoredSettingsDestination liefert null bei leerem Speicher', () => {
  const storage = createMemoryStorage();
  assert.equal(readStoredSettingsDestination(admin, storage), null);
});

/* ZURUECK AUS EINEM BLATT FUEHRT AUF DIE UEBERSICHT (Critique R22, D2, a5 P1).
 * Uebersicht -> Darstellung -> Zurueck blieb mobil auf dem Blatt: update()
 * gab fuer ein nacktes `/settings` false zurueck, das volle Rendern stellte das
 * zuletzt besuchte Blatt wieder her und ersetzte den Eintrag. Jetzt folgt
 * `/settings` innerhalb der Sektion der Adresse, und ein Eintrag, der die
 * Uebersicht zeigte, traegt einen Merker im History-State - auch ein Zurueck
 * von aussen zeigt dort die Uebersicht. Wiederhergestellt wird nur ein frischer
 * Einstieg. Gemessen im Browser (s1/probes/settings.mjs): vorher C =
 * /settings/personal/appearance, nachher /settings mit Liste. */
// Den Weg selbst (Blatt -> Uebersicht, weich und nach einem Neuzeichnen) haelt
// test-settings-ways-browser.js; hier der Merker am History-Eintrag.
test('ein Eintrag merkt sich, dass er die Uebersicht zeigte - ohne Adresse und Rest zu aendern', () => {
  const writes = [];
  const hist = { state: { path: '/settings', scrollKey: 'k1' }, replaceState(st, title, url) { writes.push([st, url]); this.state = st; } };
  markSettingsOverviewEntry(hist, { pathname: '/settings' });
  assert.deepEqual(writes, [[{ path: '/settings', scrollKey: 'k1', settingsOverview: true }, undefined]],
    'der Merker ergaenzt den State, die Adresse bleibt');
  markSettingsOverviewEntry(hist, { pathname: '/settings' });
  markSettingsOverviewEntry({ state: null, replaceState() { writes.push('blatt'); } }, { pathname: '/settings/personal/account' });
  assert.equal(writes.length, 1, 'einmal je Eintrag, und nie auf einem Blatt (Desktop-Vorwahl)');
  const marked = withSettingsOverviewMark({ path: '/settings', scrollKey: 'k1' });
  assert.deepEqual(marked, { path: '/settings', scrollKey: 'k1', settingsOverview: true },
    'path und scrollKey bleiben stehen');
  assert.equal(settingsOverviewShown(marked), true);
  assert.equal(settingsOverviewShown(null), false);
  assert.equal(settingsOverviewShown({ path: '/settings' }), false);
});

test('every approved settings leaf is registered as an exact SPA route', async () => {
  const routes = await withStage({}, async () => (await import('../public/shell/router/routes.ts')).allRoutes());
  // Die Alt-Pfade des IA-Umbaus ebenso: ohne eigene Route traefe ein altes Lesezeichen nichts und die Umleitung kaeme nie zum Zug.
  assert.ok(RENAMED_SETTINGS_SOURCE_PATHS.length > 0);
  for (const path of ['/settings', ...SETTINGS_LEAVES.map((leaf) => leaf.path), ...RENAMED_SETTINGS_SOURCE_PATHS]) {
    assert.deepEqual(routes.filter((route) => route.path === path).map(routed), [{ path, ...SETTINGS_PAGE }], path);
  }
});

/* EINSTELLUNGEN VERLIEREN NICHTS STILL (Re-Critique 2026-09-28 R15, A7 P1-1).
 * Der Blatt-Guard fragte nur in den Links der Shell; Browser-Zurueck, die
 * Befehlspalette, Tab-Leiste und Mehr-Blatt liefen an ihm vorbei in
 * navigate() und warfen den offenen Stand weg. Die Rechte-Matrix (kein
 * <form>) sah er gar nicht. Gemessen als Programm: Formular-Stubs, echte
 * Listener des Guards, der echte Verlassen-Schutz, den der Router fragt. */
function guardFakes() {
  const container = {
    isConnected: true,
    on: {},
    addEventListener(type, fn) { (this.on[type] ??= []).push(fn); },
  };
  const form = {
    isConnected: true,
    invalid: false,
    querySelector(sel) {
      if (/type="submit"/.test(sel)) return {};
      if (/aria-invalid="true"/.test(sel)) return this.invalid ? {} : null;
      return null;
    },
  };
  const field = (instant = false) => ({
    closest: (sel) => (sel === 'form' ? form : (sel === '[data-instant-save]' && instant ? {} : null)),
  });
  const fire = (type, target, isTrusted = true) => {
    for (const fn of container.on[type] ?? []) fn({ type, target, isTrusted });
  };
  return { container, form, field, fire };
}

async function withGuardEnv(fn) {
  const prev = { window: globalThis.window, confirm: globalThis.__confirmModal };
  // Ein eigenes window je Lauf, das seine Zuhoerer kennt: der Guard gibt ein
  // abgeschicktes Formular erst mit `yuvomi:write` frei (Critique R21).
  const zuhoerer = {};
  globalThis.window = {
    ...(prev.window ?? {}),
    addEventListener(type, fn) { (zuhoerer[type] ??= []).push(fn); },
    removeEventListener() {},
  };
  const geschrieben = () => { for (const fn of zuhoerer['yuvomi:write'] ?? []) fn({ type: 'yuvomi:write' }); };
  const gefragt = [];
  let antwort = false;
  globalThis.__confirmModal = async (title, options) => { gefragt.push({ title, options }); return antwort; };
  const guard = await import('/settings/dirty-guard.ts');
  const leave = await import('/utils/leave-guard.ts');
  try {
    await fn({ guard, leave, gefragt, geschrieben, antworte: (a) => { antwort = a; } });
  } finally {
    guard.clearLeafEdits?.();
    globalThis.window = prev.window;
    globalThis.__confirmModal = prev.confirm;
  }
}

test('Einstellungen: ein offenes Formular fragt vor JEDEM Wechsel ueber den Router - nur solange etwas offen ist (R15 A7 P1-1)', async () => {
  await withGuardEnv(async ({ guard, leave, gefragt, geschrieben, antworte }) => {
    const { container, form, field, fire } = guardFakes();
    guard.watchLeafForms(container);
    assert.equal(leave.hasLeaveGuard(), false, 'sauberes Blatt: kein Waechter, die Navigation bleibt ohne await');

    fire('change', field(), false);
    assert.equal(leave.hasLeaveGuard(), false, 'programmatische Werte sind keine Nutzerarbeit');

    fire('input', field());
    assert.equal(leave.hasLeaveGuard(), true, 'eine echte Eingabe meldet den Schutz beim Router an');
    antworte(false);
    assert.equal(await leave.mayLeave('/tasks'), false, 'Palette, Zurueck, Tab-Leiste: ein Nein haelt das Blatt');
    assert.equal(gefragt.length, 1);
    assert.equal(gefragt[0].title, 'modal.unsavedChanges', 'dieselbe Rueckfrage wie Dialog und Anpassen-Modus');
    assert.equal(gefragt[0].options.danger, true, 'Verwerfen ist rot wie im Dialog-Schutz');
    assert.equal(gefragt[0].options.confirmLabel, 'modal.discardChanges');
    assert.equal(gefragt[0].options.detail, 'settings.leaveDiscardDetail', 'der rote Dialog nennt seine Folgen');

    antworte(true);
    assert.equal(await leave.mayLeave('/tasks'), true, 'Verwerfen laesst gehen');
    assert.equal(leave.hasLeaveGuard(), false, 'danach ist nichts mehr offen');

    fire('change', field());
    assert.equal(leave.hasLeaveGuard(), true);
    fire('submit', field());
    assert.equal(leave.hasLeaveGuard(), true, 'abgeschickt ist noch nicht gespeichert (Critique R21)');
    geschrieben();
    assert.equal(leave.hasLeaveGuard(), false, 'gespeichert = sauber, der Waechter geht');

    fire('change', field());
    form.isConnected = false;
    const vorher = gefragt.length;
    assert.equal(await leave.mayLeave('/tasks'), true, 'ein abgehaengtes Formular haelt niemanden');
    assert.equal(gefragt.length, vorher, 'und fragt auch nicht');
  });
});

/* ABGESCHICKT IST NICHT GESPEICHERT (Critique R21, a5). Der Guard gab ein
 * Formular schon beim `submit` frei - in der Capture-Phase, VOR dem Handler
 * des Blatts. Scheiterte dessen Pruefung am Feld oder lehnte der Server ab,
 * fragte der naechste Wechsel nicht mehr, und die Eingabe war weg
 * (nachgestellt im Konto-Blatt). Frei wird es jetzt erst mit einem
 * geglueckten Schreibvorgang (api.js meldet nur Erfolge als `yuvomi:write`). */
test('Einstellungen: ein gescheitertes Speichern laesst das Formular offen - frei erst nach dem Erfolg (Critique R21)', async () => {
  await withGuardEnv(async ({ guard, leave, gefragt, geschrieben, antworte }) => {
    const { container, form, field, fire } = guardFakes();
    guard.watchLeafForms(container);

    // 1. Der Server lehnt ab: kein `yuvomi:write`, das Blatt bleibt offen.
    fire('input', field());
    fire('submit', field());
    assert.equal(leave.hasLeaveGuard(), true, 'abgeschickt, aber nicht gespeichert: der Waechter bleibt');
    antworte(false);
    assert.equal(await leave.mayLeave('/tasks'), false, 'und der Wechsel fragt nach');
    assert.equal(gefragt.length, 1);

    // 2. Die Pruefung am Feld scheitert, danach glueckt ein ANDERER
    //    Schreibvorgang (ein Sofort-Schalter): das Formular bleibt offen.
    form.invalid = true;
    fire('submit', field());
    geschrieben();
    assert.equal(leave.hasLeaveGuard(), true, 'ein Feldfehler heisst: dieses Absenden hat nichts geschrieben');

    // 3. Korrigiert und gespeichert: jetzt ist es sauber.
    form.invalid = false;
    fire('input', field());
    fire('submit', field());
    geschrieben();
    assert.equal(leave.hasLeaveGuard(), false, 'geglueckt gespeichert: der Waechter geht');

    // 4. Nach dem Absenden weitergetippt: der spaete Erfolg gilt dem alten Stand.
    fire('input', field());
    fire('submit', field());
    fire('input', field());
    geschrieben();
    assert.equal(leave.hasLeaveGuard(), true, 'was nach dem Absenden getippt wurde, ist nicht gespeichert');

    // 5. Ein Erfolg ohne vorheriges Absenden gibt nichts frei.
    guard.clearLeafEdits();
    fire('input', field());
    geschrieben();
    assert.equal(leave.hasLeaveGuard(), true, 'ein Schreibvorgang ohne Absenden gehoert nicht diesem Formular');
  });
});

test('Einstellungen: ein Sofort-Schalter im Formular hinterlaesst keinen offenen Stand (R15 A7 P1-1)', async () => {
  await withGuardEnv(async ({ guard, leave }) => {
    const { container, field, fire } = guardFakes();
    guard.watchLeafForms(container);
    fire('change', field(true));
    assert.equal(leave.hasLeaveGuard(), false, 'data-instant-save: gespeichert beim Umlegen, nichts zu verlieren');
    fire('change', field(false));
    assert.equal(leave.hasLeaveGuard(), true, 'Gegenprobe: ein Feld ohne die Marke zaehlt');
  });
});

// #3454: Im Kalender ein Datum gewaehlt (kein Tippen) meldet den offenen Stand
// trotzdem an. `<yuvomi-datepicker>` schreibt den Wert programmatisch ins
// Textfeld und dispatcht dann selbst 'input'/'change' auf SICH (_emit() in
// components/datepicker/index.ts) - beide untrusted, weil dispatchEvent() das nicht anders
// kann. `mark()` wies bislang JEDES untrusted-Ereignis ab, egal von wo: das
// trifft auch einen echten Griff in den Kalender. Die programmatische Seite
// (Profil laden, ein Blatt neu zeichnen) ruft dagegen NIE _emit() - der
// value-Setter des Elements emittiert nicht (siehe set value()
// dort) - also ist jedes 'change'/'input' DIESES Elements schon
// Nutzerarbeit, nie ein programmatischer Wert.
test('Einstellungen: ein im Kalender gewaehltes Datum (kein Tippen) meldet den offenen Stand an (#3454)', async () => {
  await withGuardEnv(async (/** @type {any} */ { guard, leave }) => {
    const { container, form, fire } = guardFakes();
    guard.watchLeafForms(container);
    const datepickerField = { tagName: 'YUVOMI-DATEPICKER', closest: (/** @type {any} */ sel) => (sel === 'form' ? form : null) };
    fire('change', datepickerField, false);
    assert.equal(leave.hasLeaveGuard(), true,
      '<yuvomi-datepicker> dispatcht nur auf echte Nutzerwahl hin (_emit()) - auch untrusted zaehlt es als Arbeit');
  });
});

// Gegenprobe zum Test darueber: ein programmatisch gesetzter Wert (API-Laden,
// Neuzeichnen) geht NIE ueber _emit() und loest also gar kein Ereignis aus -
// trifft die Oberflaeche trotzdem eines von aussen (ein fremdes untrusted
// 'change', nicht vom Element selbst dispatcht), bleibt die alte Regel.
test('Einstellungen: ein fremdes untrusted-Ereignis bleibt abgewiesen, auch wenn es ein Formularfeld trifft (#3454, Gegenprobe)', async () => {
  await withGuardEnv(async (/** @type {any} */ { guard, leave }) => {
    const { container, field, fire } = guardFakes();
    guard.watchLeafForms(container);
    fire('change', field(), false);
    assert.equal(leave.hasLeaveGuard(), false, 'ein normales Feld bleibt bei der alten Regel: untrusted = programmatisch');
  });
});

// R24 (E11): die Rechte-Matrix speichert jede Wahl sofort und hat keinen
// Entwurf mehr - sie meldet nichts an, und es gibt nichts zu verlieren. Der
// Weg fuer Blaetter ohne Formular (`trackLeafEdits`, R15 A7 P1-1) hatte damit
// keinen Nutzer und ist seit R24 S12 entfallen: offen ist nur ein Formular
// mit eigenem Absenden (die Tests darueber). Dass die Matrix sofort speichert,
// haelt test:settings-admin-permissions-browser.
test('Einstellungen: kein Blatt meldet einen Entwurf ohne Formular an (R24 E11, S12)', async () => {
  const guard = await import('/settings/dirty-guard.ts');
  assert.equal('trackLeafEdits' in guard, false, 'der Anmeldeweg ohne Formular ist entfallen');
});

test('Feiertage: die Ebenen-Schalter speichern sofort, ein Fehler legt zurueck (R15 A7 P1-1)', async () => {
  const cal = await import('../public/settings/pages/modules-calendar/holidays.ts');
  assert.equal(typeof cal.bindHolidayLayerSwitches, 'function');
  const prevWindow = globalThis.window;
  const toasts = [];
  globalThis.window = { ...(prevWindow ?? {}), yuvomi: { showToast: (...a) => toasts.push(a) } };
  const schalter = (checked) => ({
    checked, disabled: false, isConnected: true, on: {},
    addEventListener(type, fn) { (this.on[type] ??= []).push(fn); },
    async fire() { for (const fn of this.on.change ?? []) await fn(); },
  });
  try {
    const showPublic = schalter(false);
    const showSchool = schalter(true);
    const publicColorGroup = { hidden: true };
    const schoolColorGroup = { hidden: false };
    const gespeichert = [];
    let fehler = null;
    cal.bindHolidayLayerSwitches({
      showPublic, showSchool, publicColorGroup, schoolColorGroup,
      save: async (patch) => { if (fehler) throw fehler; gespeichert.push(patch); },
    });
    showPublic.checked = true;
    await showPublic.fire();
    assert.deepEqual(gespeichert, [{ holiday_show_public: true }], 'nur der eigene Wert, ohne Land und Farben');
    assert.equal(toasts.at(-1)?.[1], 'success');
    assert.equal(showPublic.disabled, false, 'nach dem Speichern wieder bedienbar');

    fehler = new Error('offline');
    showSchool.checked = false;
    schoolColorGroup.hidden = true;
    await showSchool.fire();
    assert.equal(showSchool.checked, true, 'Fehler: der Schalter legt sich zurueck');
    assert.equal(schoolColorGroup.hidden, false, 'und die Farbe folgt ihm');
    assert.equal(toasts.at(-1)?.[1], 'danger');
  } finally {
    globalThis.window = prevWindow;
  }
});

/* KEIN SCHALTER IM FORMULAR OHNE ANTWORT (R15 A7 P1-1). Ein `role=switch` in
 * einem Formular mit Speichern-Knopf ist entweder ein Sofort-Schalter
 * (`data-instant-save`, eigener Speicherweg) oder steht in einem Formular,
 * dessen Felder aneinander haengen - dann haelt ihn der Blatt-Guard (oben
 * als Programm gemessen), und das Formular steht hier mit Grund. Ein neues
 * Formular mit Schalter muss sich fuer eine der beiden Antworten entscheiden. */
const GUARDED_SWITCH_FORMS = new Map([
  ['admin-displays.ts#${prefix}-form', 'Complete per-tablet configuration: the first save replaces otherwise unknown local options; shared leaf dirty guard protects the pending form'],
  ['admin-api.ts#api-token-form', 'Anlegen: der Schalter ist ein Merkmal des neuen Tokens'],
  ['admin-backup/webdav.ts#backup-webdav-form', 'Aktivieren ohne Adresse und Zugang waere ein Sicherungsauftrag ins Leere'],
  ['documents-storage.ts#document-storage-form', 'Aktivieren ohne Adresse und Zugang waere eine Ablage ins Leere'],
  ['admin-family/member-dialogs.ts#add-member-form', 'Anlegen eines Mitglieds'],
  ['admin-family/member-dialogs.ts#edit-member-form', 'Dialog mit eigenem Dirty-Schutz (components/modal/)'],
  ['admin-weather.ts#weather-form', 'Automatisch orten fuellt die Koordinaten desselben Formulars'],
  ['personal-weather.ts#pweather-form', 'Automatisch orten fuellt die Koordinaten desselben Formulars'],
  ['notifications.ts#${channel.id ?? \'\'}', 'Kanal: Aktiv haengt an Adresse und Zugang des Kanals'],
  ['personal-calendar-subscriptions.ts#ics-add-form', 'Anlegen eines Abos'],
  ['personal-calendar-subscriptions.ts#ics-edit-form', 'Dialog mit eigenem Dirty-Schutz (components/modal/)'],
]);

test('Einstellungen: jeder Schalter in einem Formular mit Speichern speichert sofort oder steht im Guard mit Grund (R15 A7 P1-1)', async () => {
  const dir = new URL('../public/settings/', import.meta.url);
  const files = [
    ...(await readdir(new URL('pages/', dir), { recursive: true })).filter((f) => f.endsWith('.ts')).map((f) => `pages/${f}`),
    'weather-location.ts',
  ];
  const sources = Object.fromEntries(await Promise.all(files.map(async (f) => [f, await readFile(new URL(f, dir), 'utf8')])));
  const gefunden = [];
  for (const [file, src] of Object.entries(sources)) {
    for (const m of src.matchAll(/<form\b[\s\S]*?<\/form>/g)) {
      const body = m[0];
      if (!/type="submit"/.test(body)) continue;
      const id = body.match(/id="([^"]+)"/)?.[1] ?? '?';
      const key = `${file.replace(/^pages\//, '')}#${id}`;
      // Der Standort-Baustein bringt seinen Schalter von aussen mit.
      // R19: ein Schalter ist auch die Schalterzeile der Gruppe
      // (`settingSwitchRowTemplate`, immer ein Schalter).
      const calls = [...body.matchAll(/(?:toggleRowHtml|settingSwitchRowTemplate|switchRowHtml|switchRow)\(\{[\s\S]*?\}\)/g)].map((c) => c[0])
        .concat(/weatherLocationFields\(/.test(body) ? [sources['weather-location.ts']] : []);
      for (const call of calls) {
        if (!/control: 'switch'|settingSwitchRowTemplate\(|switchRowHtml\(|switchRow\(/.test(call)) continue;
        gefunden.push(key);
        if (/'data-instant-save': true/.test(call)) continue;
        assert.ok(GUARDED_SWITCH_FORMS.has(key),
          `${key}: Schalter ohne data-instant-save in einem Formular mit Speichern - sofort speichern oder mit Grund in GUARDED_SWITCH_FORMS`);
      }
    }
  }
  assert.ok(gefunden.includes('modules-calendar/holidays.ts#holidays-form'), 'der Leser findet die Feiertags-Schalter');
  for (const key of GUARDED_SWITCH_FORMS.keys()) {
    assert.ok(gefunden.includes(key), `${key}: steht in der Ausnahmeliste, hat aber keinen Schalter (mehr) - Eintrag streichen`);
  }
  const cal = sources['pages/modules-calendar/holidays.ts'];
  for (const id of ['holiday-show-public', 'holiday-show-school']) {
    assert.match(cal, new RegExp(`attrs: \\{ id: '${id}', 'data-instant-save': true \\}`), `${id} ist ein Sofort-Schalter`);
  }
  assert.match(cal, /bindHolidayLayerSwitches\(\{ showPublic, showSchool, publicColorGroup, schoolColorGroup, onSchoolRevert: updateSyncState \}\);/,
    'die Seite verdrahtet die Sofort-Speicherung wirklich');
});

/* "GERADE ENGLISCH" (Critique R24, G6-Einst-P3-6): neben deutscher Oberflaeche las
 * sich das Automatik-Ergebnis der Datensprache wie "sogar Englisch". Der Wert
 * steht wie in jeder anderen Sprache als "Zurzeit: <Wert>." vorn im Hinweis. */
test('R24: die Hinweiszeile nennt den geltenden Wert als "Zurzeit:", nicht "Gerade"', async () => {
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert.equal(de.settings.hintWithCurrent, 'Zurzeit: {{value}}. {{hint}}');
});

/* DER TREFFER, DER SO HEISST, STEHT VORN (Critique R24, G6-Einst-P3-5): "passwort"
 * reihte die Option "Passwort aendern" HINTER die Blaetter Konto und E-Mail
 * (SMTP), die nur ihre Beschreibung traf (gemessen 1440 und 390). */
test('R24: die Einstellungssuche stellt den Treffer mit dem gesuchten Namen vor die Beschreibungs-Treffer', async () => {
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  const translate = (key) => key.split('.').reduce((value, segment) => value?.[segment], de) ?? key;
  const admin = { role: 'admin' };
  const order = (query) => orderSettingsHits(searchSettings(query, { user: admin, translate }), query, translate);
  const passwort = order('passwort');
  assert.equal(passwort[0].label, 'Passwort ändern', 'die Option, die so heisst, zuerst');
  assert.equal(passwort[0].kind, 'option');
  assert.ok(passwort.slice(1).some((hit) => hit.kind === 'leaf' && hit.leaf.id === 'personal-account'), 'Konto bleibt Treffer, dahinter');
  // Ein Blatt, das so heisst, bleibt vorn.
  const wetter = order('Wetter');
  assert.equal(wetter[0].kind, 'leaf');
  assert.equal(wetter[0].leaf.id, 'personal-weather');
  // Gleicher Rang: die Reihenfolge der Suche bleibt (Blatt, Abschnitt, Option).
  const ranks = order('kalender').map((hit) => hit.rank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), 'aufsteigend nach Rang');
});

/**
 * DIE SUCHE FINDET EINZELNE OPTIONEN (Critique 2026-09-26, A7 P1). Gemessen
 * lieferten "Zeitzone", "Dunkel", "Einladung", "Mealie" und "Zwei-Faktor"
 * null Treffer, "Wand" nur die Wandtabletts statt des Wand-Modus: die Suche
 * kannte nur Blatt-Titel und -Beschreibung. Gefahren wird die echte Suche mit
 * dem deutschen Locale - dieselbe Funktion, die Wurzel und Seitenleiste rufen.
 */
test('die Suche findet einzelne Optionen, nicht nur Blaetter', async () => {
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  const translate = (key) => key.split('.').reduce((value, segment) => value?.[segment], de) ?? key;
  const admin = { role: 'admin' };
  // Seit R10 steht eine Option in einem Abschnitt eines Blatts: gefragt wird
  // der Abschnitt (das fruehere Blatt), das Sprungziel ist das Blatt.
  const optionOn = (query, sectionId, user = admin) => searchSettings(query, { user, translate })
    .options.some((hit) => hit.section.id === sectionId);

  assert.ok(optionOn('Zeitzone', 'personal-appearance'), 'Zeitzone -> Darstellung');
  assert.ok(optionOn('dunkel', 'personal-appearance'), 'ein Theme-Wert findet das Design-Segment');
  assert.ok(optionOn('Einladung', 'admin-family'));
  assert.ok(optionOn('mealie', 'modules-kitchen'), 'Produktnamen stehen als terms im Index');
  assert.ok(optionOn('Zwei-Faktor', 'personal-account'));
  // R19: Wand-Modus und Bildschirmschoner stehen geraetelokal im Blatt
  // "Dieses Geraet" (Abschnitt device-display), nicht mehr unter Darstellung.
  assert.ok(optionOn('Wand', 'device-display'), 'Wand findet den Wand-Modus, nicht nur die Wandtabletts');
  // #1665-Review: ein Mitglied, das "Bildschirmschoner" sucht, landet bei der
  // Wartezeit - nicht im Immich-Blatt, wo sie nicht steht.
  assert.ok(optionOn('Bildschirmschoner', 'device-display', { role: 'member' }), 'Bildschirmschoner findet die Wartezeit');
  // Diakritika und Gross-/Kleinschreibung zaehlen nicht.
  assert.ok(optionOn('wahrung', 'personal-appearance'), 'waehrung ohne Umlaut findet Waehrung');
  // #2406: der Abschnitt "Modulfarben" steht im Index, jedes Mitglied findet ihn.
  assert.ok(optionOn('Modulfarben', 'personal-appearance', { role: 'member' }), 'Modulfarben -> Darstellung');

  // Die Rechte gelten auch fuer Treffer: ein Mitglied findet keine Option
  // eines adminOnly-Abschnitts, wohl aber seine eigenen.
  const member = { role: 'member' };
  assert.equal(optionOn('Einladung', 'admin-family', member), false);
  assert.ok(optionOn('Wand', 'device-display', member));

  // Blatt-Treffer bleiben, und eine leere Eingabe findet nichts.
  assert.ok(searchSettings('Wetter', { user: admin, translate }).leaves.some((leaf) => leaf.id === 'personal-weather'));
  assert.deepEqual(searchSettings('  ', { user: admin, translate }), { leaves: [], sections: [], options: [] });

  // Der Sprung traegt die Option als Anker; dass die Shell sie im Blatt zeigt,
  // haelt test-settings-shell-browser.js ("a hit with ?option= opens its sheet").
  const [hit] = searchSettings('Zeitzone', { user: admin, translate }).options;
  assert.equal(settingsOptionUrl(hit.leaf, hit.key), '/settings/personal/appearance?option=settings.timezoneLabel');
});

test('Kitchen child IDs use the canonical order', () => {
  // Reihenfolge = Küchen-Kreislauf: planen → kochen → einkaufen → lagern (#596).
  assert.deepEqual(KITCHEN_CHILD_IDS, ['meals', 'recipes', 'shopping', 'pantry']);
  assert.equal(Object.isFrozen(KITCHEN_CHILD_IDS), true);
});

test('groupBuiltInModules enables Kitchen while any child is enabled', () => {
  const modules = groupBuiltInModules(['recipes']);
  const kitchen = modules.find((module) => module.id === 'kitchen');

  assert.deepEqual(kitchen.children, [
    { id: 'meals', enabled: true },
    { id: 'recipes', enabled: false },
    { id: 'shopping', enabled: true },
    { id: 'pantry', enabled: true },
  ]);
  assert.equal(kitchen.enabledChildren, 3);
  assert.equal(kitchen.enabled, true);
});

test('groupBuiltInModules disables Kitchen when every child is disabled', () => {
  const [kitchen] = groupBuiltInModules(['meals', 'recipes', 'shopping', 'pantry']);

  assert.equal(kitchen.id, 'kitchen');
  assert.equal(kitchen.enabledChildren, 0);
  assert.equal(kitchen.enabled, false);
});

test('groupBuiltInModules replaces Kitchen children at their first definition position', () => {
  const calendar = { id: 'calendar', icon: 'calendar-days', enabled: false };
  const recipes = { id: 'recipes', icon: 'book-text' };
  const tasks = { id: 'tasks', icon: 'list-checks', custom: true };
  const meals = { id: 'meals', icon: 'utensils' };
  const shopping = { id: 'shopping', icon: 'shopping-cart' };

  const modules = groupBuiltInModules([], [calendar, recipes, tasks, meals, shopping]);

  assert.deepEqual(modules.map((module) => module.id), ['calendar', 'kitchen', 'tasks']);
  assert.equal(modules[0], calendar);
  assert.equal(modules[2], tasks);
});

test('groupBuiltInModules replaces an explicit Kitchen definition in place', () => {
  const calendar = { id: 'calendar', icon: 'calendar-days', enabled: false };
  const kitchen = { id: 'kitchen', icon: 'utensils', legacy: true };
  const tasks = { id: 'tasks', icon: 'list-checks', custom: true };

  const modules = groupBuiltInModules([], [calendar, kitchen, tasks]);

  assert.deepEqual(modules.map((module) => module.id), ['calendar', 'kitchen', 'tasks']);
  assert.equal(modules[0], calendar);
  assert.equal(modules[2], tasks);
  assert.notEqual(modules[1], kitchen);
});

test('normalizeModuleOrder replaces legacy Kitchen children with one Kitchen position', () => {
  assert.deepEqual(
    normalizeModuleOrder(['calendar', 'recipes', 'tasks', 'shopping', 'meals']),
    ['calendar', 'kitchen', 'tasks'],
  );
});

test('expandModuleOrder restores canonical Kitchen children', () => {
  assert.deepEqual(
    expandModuleOrder(['calendar', 'kitchen', 'tasks']),
    ['calendar', 'meals', 'recipes', 'shopping', 'pantry', 'tasks'],
  );
});

test('module order helpers handle empty orders', () => {
  assert.deepEqual(normalizeModuleOrder(), []);
  assert.deepEqual(expandModuleOrder([]), []);
});

test('module order helpers deduplicate repeated Kitchen children', () => {
  const order = ['meals', 'recipes', 'meals', 'shopping', 'recipes'];

  assert.deepEqual(normalizeModuleOrder(order), ['kitchen']);
  assert.deepEqual(expandModuleOrder(order), ['meals', 'recipes', 'shopping', 'pantry']);
});

test('explicit Kitchen and legacy children produce one Kitchen position', () => {
  const order = ['calendar', 'kitchen', 'recipes', 'tasks', 'shopping', 'meals'];

  assert.deepEqual(normalizeModuleOrder(order), ['calendar', 'kitchen', 'tasks']);
  assert.deepEqual(
    expandModuleOrder(order),
    ['calendar', 'meals', 'recipes', 'shopping', 'pantry', 'tasks'],
  );
});

test('module order helpers preserve stable unique non-Kitchen IDs', () => {
  const order = ['tasks', 'calendar', 'tasks', 'recipes', 'notes', 'calendar', 'shopping'];

  assert.deepEqual(normalizeModuleOrder(order), ['tasks', 'calendar', 'kitchen', 'notes']);
  assert.deepEqual(
    expandModuleOrder(order),
    ['tasks', 'calendar', 'meals', 'recipes', 'shopping', 'pantry', 'notes'],
  );
});

test('navigation sections match the grouped desktop information architecture', () => {
  assert.equal(moduleSection('dashboard'), NAV_SECTION.overview);
  assert.equal(moduleSection('calendar'), NAV_SECTION.plan);
  assert.equal(moduleSection('tasks'), NAV_SECTION.plan);
  assert.equal(moduleSection('notes'), NAV_SECTION.plan);
  assert.equal(moduleSection('kitchen'), NAV_SECTION.household);
  assert.equal(moduleSection('housekeeping'), NAV_SECTION.household);
  assert.equal(moduleSection('documents'), NAV_SECTION.household);
  assert.equal(moduleSection('inventory'), NAV_SECTION.household);
  // R19 (Ulas 2026-10-16): die Belohnungen sind die Gegenseite der Aufgaben
  // und stehen unter Planen, nicht mehr unter Haushalt.
  assert.equal(moduleSection('rewards'), NAV_SECTION.plan);
  assert.equal(moduleSection('schedule'), NAV_SECTION.plan);
  assert.equal(moduleSection('contacts'), NAV_SECTION.people);
  assert.equal(moduleSection('birthdays'), NAV_SECTION.people);
  assert.equal(moduleSection('health'), NAV_SECTION.people);
  assert.equal(moduleSection('budget'), NAV_SECTION.finance);
  assert.equal(moduleSection('third-party-weather-station'), NAV_SECTION.customModules);
  assert.equal(moduleSection('settings'), NAV_SECTION.household);
});

// R19 (Ulas 2026-10-16): eine Sektion mit nur EINEM Eintrag bekommt keinen
// Kopf - "Finanzen" stand ueber Budget allein. Die Kueche zaehlt als ein
// Eintrag, die Uebersicht hat nie einen Kopf. Seitenleiste und Mehr-Blatt
// lesen dieselbe Regel.
// R22 D14 hatte dem Mehr-Blatt jede Sektion benannt (`standalone`). R23 (D13,
// Critique G0 S-P2-3): der Kopf "Finanzen" ueber Budget allein schob die Zeile
// bei 390x844 unter die Falz. Das Blatt liest jetzt dieselbe Regel wie die
// Seitenleiste, gezaehlt an SEINER Liste.
test('R23 D13: auch im Mehr-Blatt bekommt eine Sektion erst ab zwei Eintraegen einen Kopf', async () => {
  const { navSectionLabelKey } = await import('../public/shell/module-order.ts');
  assert.equal(navSectionLabelKey(NAV_SECTION.finance, 1, { standalone: true }), null,
    'kein Sonderweg mehr: Budget allein steht auch im Blatt ohne "Finanzen"');
  assert.equal(navSectionLabelKey.length, 2, 'die Regel kennt keine Option mehr');
});

test('R19: eine Sektion mit nur einem Eintrag hat keinen Namen in der Navigation', async () => {
  const { navSectionLabelKey, navSectionEntryCounts } = await import('../public/shell/module-order.ts');
  assert.equal(navSectionLabelKey(NAV_SECTION.finance, 1), null, 'Budget allein: kein "Finanzen"');
  assert.equal(navSectionLabelKey(NAV_SECTION.finance, 2), 'nav.sectionFinance');
  assert.equal(navSectionLabelKey(NAV_SECTION.plan, 5), 'nav.sectionPlan');
  assert.equal(navSectionLabelKey(NAV_SECTION.overview, 3), null, 'die Uebersicht ist die Wurzel');
  assert.equal(navSectionLabelKey(NAV_SECTION.people, undefined), null);
  const counts = navSectionEntryCounts([
    { section: NAV_SECTION.plan }, { section: NAV_SECTION.plan },
    { section: NAV_SECTION.household, kitchenGroup: true }, { section: NAV_SECTION.household, kitchenGroup: true },
    { section: NAV_SECTION.household, kitchenGroup: true }, { section: NAV_SECTION.finance },
  ]);
  assert.equal(counts.get(NAV_SECTION.plan), 2);
  assert.equal(counts.get(NAV_SECTION.household), 1, 'die vier Kuechen-Kinder sind EIN Eintrag');
  assert.equal(counts.get(NAV_SECTION.finance), 1);
  // Seitenleiste und Mehr-Blatt fragen dieselbe Regel (R23 D13); das Blatt zaehlt seine EIGENE Liste.
  const people = async (/** @type {string[]} */ disabled) => /** @type {{ side: string[], more: string[] }} */ (await withShell({ width: 1280, disabled }, async ({ app, $ }) => {
    const names = (/** @type {El} */ root, /** @type {string} */ sel) => [...root.querySelectorAll(sel)].map((el) => el.textContent.trim());
    return { side: names($('.nav-sidebar'), '.nav-section-label'), more: names(app, '.more-sheet__section-label') };
  }));
  const full = await people([]);
  const lone = await people(['contacts', 'birthdays']);
  for (const [where, all, one] of [['Seitenleiste', full.side, lone.side], ['Mehr-Blatt', full.more, lone.more]]) {
    assert.ok(all.includes('nav.sectionPeople'), `${where}: Kontakte, Geburtstage, Gesundheit stehen unter ihrem Namen (${all})`);
    assert.equal(one.includes('nav.sectionPeople'), false, `${where}: Gesundheit allein traegt keinen`);
    assert.equal(all.includes('nav.sectionFinance'), false, `${where}: Budget allein auch nicht`);
  }
});

test('desktop navigation order is applied only inside each section', () => {
  const items = [
    { module: 'contacts' },
    { module: 'calendar' },
    { module: 'dashboard' },
    { module: 'budget' },
    { module: 'notes' },
    { module: 'tasks' },
    { module: 'third-party-weather-station' },
    { module: 'settings' },
  ];

  assert.deepEqual(
    sortNavigationItems(items, ['budget', 'tasks', 'contacts', 'calendar', 'notes']),
    [
      { module: 'dashboard' },
      { module: 'tasks' },
      { module: 'calendar' },
      { module: 'notes' },
      // contacts (Menschen) steht vor budget (Finanzen) — Sektions-Reihenfolge
      // schlägt die gespeicherte Modul-Ordnung, die nur innerhalb einer Sektion gilt.
      { module: 'contacts' },
      { module: 'budget' },
      { module: 'third-party-weather-station' },
      { module: 'settings' },
    ],
  );
});

test('mobile navigation defaults to Calendar, Tasks, and Kitchen', () => {
  assert.deepEqual(DEFAULT_MOBILE_NAV_ORDER, ['calendar', 'tasks', 'kitchen']);
});

test('mobile navigation normalization deduplicates Kitchen aliases and limits favorites', () => {
  assert.deepEqual(
    normalizeMobileNavOrder(['recipes', 'tasks', 'meals', 'calendar', 'notes']),
    ['kitchen', 'tasks', 'calendar'],
  );
  assert.deepEqual(
    normalizeMobileNavOrder(['dashboard', 'settings', 'notes', 'budget']),
    ['notes', 'budget'],
  );
});

test('mobile navigation fills unavailable favorites from defaults and remaining destinations', () => {
  assert.deepEqual(
    resolveMobileNavOrder(
      ['notes', 'budget', 'contacts'],
      ['calendar', 'tasks', 'kitchen', 'notes', 'budget'],
    ),
    ['notes', 'budget', 'calendar'],
  );
  assert.deepEqual(
    resolveMobileNavOrder(
      ['notes', 'budget', 'contacts'],
      ['tasks', 'kitchen'],
    ),
    ['tasks', 'kitchen'],
  );
});

// #3860: what is stored after a choice shows the bar the person asked for, and a favourite that is
// unavailable right now keeps its place as long as there is room for it.
test('a chosen place lands where it was chosen and unavailable favourites stay where there is room (#3860)', async () => {
  const { mobilePlaces, placesAfterChoice } = await import('../public/settings/pages/modules-navigation/rows.ts');
  const rows = /** @type {any[]} */ (['tasks', 'calendar', 'kitchen', 'birthdays', 'budget']
    .map((orderId) => ({ orderId, enabled: true, sortable: true })));
  const [LAMP, FAN] = ['third-party-lamp', 'third-party-fan'];
  /** @type {[string[], number, string[]][]} */
  const cases = [
    [[LAMP, 'tasks', 'kitchen'], 0, [LAMP, 'birthdays', 'kitchen']],
    [[LAMP, 'tasks', 'kitchen'], 1, [LAMP, 'tasks', 'birthdays']],
    [['tasks', LAMP, 'kitchen'], 1, ['tasks', LAMP, 'birthdays']],
    [[LAMP, 'tasks', 'kitchen'], 2, ['tasks', 'kitchen', 'birthdays']],
    [[LAMP, FAN, 'tasks'], 1, [FAN, 'tasks', 'birthdays']],
    [[LAMP, FAN, 'tasks'], 2, ['tasks', 'calendar', 'birthdays']],
    [['tasks', 'calendar', 'kitchen'], 1, ['tasks', 'birthdays', 'kitchen']],
    [['tasks'], 2, ['tasks', 'calendar', 'birthdays']],
  ];
  for (const [stored, index, expected] of cases) {
    const shown = mobilePlaces(stored, rows).map((/** @type {string} */ id, /** @type {number} */ slot) => (slot === index ? 'birthdays' : id));
    const after = placesAfterChoice(stored, rows, shown, 'birthdays');
    assert.deepEqual(after, expected, `${stored} / ${index}`);
    assert.equal(mobilePlaces(after, rows)[index], 'birthdays', `the bar shows the choice on its place: ${stored} / ${index}`);
  }
});

// #3860: a choice can wait for a save that runs, and a module can be hidden meanwhile.
test('a module hidden after the choice does not move the place that was chosen (#3860)', async () => {
  const { mobilePlaces, placesAfterChoice, setHidden } = await import('../public/settings/pages/modules-navigation/rows.ts');
  const LAMP = 'third-party-lamp';
  /** @type {[string[], number, string, string[]][]} */
  const cases = [
    [['calendar', 'tasks', 'kitchen'], 1, 'calendar', ['birthdays', 'kitchen', 'tasks']],
    [['calendar', 'tasks', 'kitchen'], 0, 'calendar', ['birthdays', 'tasks', 'kitchen']],
    [['tasks', 'calendar', 'kitchen'], 1, 'birthdays', ['tasks', 'kitchen', 'calendar']],
    [[LAMP, 'tasks', 'kitchen'], 1, 'budget', [LAMP, 'tasks', 'birthdays']],
  ];
  for (const [stored, index, hide, expected] of cases) {
    const rows = /** @type {any[]} */ (['tasks', 'calendar', 'kitchen', 'birthdays', 'budget']
      .map((orderId) => ({ type: 'built-in', id: orderId, orderId, enabled: true, sortable: true })));
    const chosen = mobilePlaces(stored, rows).map((/** @type {string} */ id, /** @type {number} */ slot) => (slot === index ? 'birthdays' : id));
    setHidden(rows, hide, true);
    const shown = mobilePlaces(chosen, rows);
    assert.deepEqual(placesAfterChoice(stored, rows, shown, 'birthdays'), expected, `${stored} / ${index} / ${hide}`);
    assert.deepEqual(mobilePlaces(expected, rows), shown, 'the bar shows what is saved');
  }
});

// #3860: the bar keeps its places while the rows below are sorted, also those a default filled.
test('sorting before a choice does not move the place that was chosen (#3860)', async () => {
  const { mobilePlaces, moveRow, placesAfterChoice } = await import('../public/settings/pages/modules-navigation/rows.ts');
  const LAMP = 'third-party-lamp';
  const rows = /** @type {any[]} */ (['kitchen', 'rewards', 'notes', 'schedule']
    .map((orderId) => ({ type: 'built-in', id: orderId, orderId, section: 1, enabled: true, sortable: true })));
  for (const [stored, index, expected] of /** @type {[string[], number, string[]][]} */ ([
    [[], 2, ['kitchen', 'rewards', 'schedule']],
    [[LAMP], 1, [LAMP, 'kitchen', 'schedule']],
  ])) {
    const bar = mobilePlaces(stored, rows).map((/** @type {string} */ id, /** @type {number} */ slot) => (slot === index ? 'schedule' : id));
    const sorted = moveRow(rows, 1, 3, 1);
    const after = placesAfterChoice(stored, sorted, bar, 'schedule');
    assert.deepEqual(after, expected);
    assert.equal(mobilePlaces(after, sorted)[index], 'schedule', 'the bar shows the choice on its place');
  }
});

// #4032: a hiding is being saved, a place is chosen meanwhile, the hiding fails.
for (const { name, preferences, toggle, choose, sort, bar, stored } of [
  {
    name: 'the choice keeps its place, also after sorting filled the bar differently',
    preferences: { hidden_modules: ['calendar', 'tasks'] },
    sort: ['schedule', 'rewards'], toggle: ['contacts', false], choose: [2, 'schedule'],
    bar: ['kitchen', 'rewards', 'schedule'], stored: ['kitchen', 'rewards', 'schedule'],
  },
  {
    name: 'a module that is hidden again is not stored as a favourite',
    preferences: { hidden_modules: ['notes'], mobile_nav_order: ['calendar', 'tasks', 'kitchen'] },
    toggle: ['notes', true], choose: [1, 'notes'],
    bar: ['calendar', 'tasks', 'kitchen'], stored: null,
  },
  {
    name: 'a choice of another module is still stored',
    preferences: { hidden_modules: [], mobile_nav_order: ['calendar', 'tasks', 'kitchen'] },
    toggle: ['calendar', false], choose: [0, 'health'],
    bar: ['health', 'tasks', 'kitchen'], stored: ['health', 'tasks', 'kitchen'],
  },
]) {
  test(`a hiding that fails while a place waits: ${name} (#4032)`, async () => {
    const { render } = await import('../public/settings/pages/modules-navigation.ts');
    const { resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
    const g = /** @type {any} */ (globalThis);
    const prev = { window: g.window, document: g.document, api: g.__apiStub };
    /** @type {any[]} */
    const puts = [];
    /** @type {(error: Error) => void} */
    let refuse = () => {};
    let refusing = false;
    g.window = { yuvomi: { showToast() {} } };
    g.document = litDocument;
    g.__apiStub = {
      get: async (/** @type {string} */ url) => ({ data: url === '/preferences' ? preferences : [] }),
      put: async (/** @type {string} */ _url, /** @type {any} */ body) => {
        puts.push(body);
        if (refusing) { refusing = false; return new Promise((_resolve, reject) => { refuse = reject; }); }
        return { data: { ...preferences, ...body } };
      },
    };
    resetPreferencesCache();
    const host = /** @type {any} */ (litDocument.createElement('div'));
    const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); };
    const slot = (/** @type {number} */ index) => host.querySelector(`#mobile-nav-slot-${index + 1}`);
    const shown = () => [0, 1, 2].map((index) => [...slot(index).querySelectorAll('option')].find((o) => o.selected || o.hasAttribute('selected'))?.getAttribute('value'));
    try {
      await render(host, { user: { role: 'member' } });
      const order = () => host.querySelectorAll('[data-module-order-id]').map((/** @type {any} */ row) => row.getAttribute('data-module-order-id'));
      for (let steps = 0; sort && order().indexOf(sort[0]) > order().indexOf(sort[1]); steps += 1) {
        assert.ok(steps < 20, 'the row moves up');
        host.querySelector(`[data-module-order-id="${sort[0]}"] [data-module-handle]`).dispatchEvent({ type: 'keydown', key: 'ArrowUp', bubbles: true, preventDefault() {} });
        await settle();
      }
      puts.length = 0;
      refusing = true;
      const box = host.querySelector(`[data-module-hide="${toggle[0]}"]`);
      box.checked = toggle[1];
      box.dispatchEvent({ type: 'change', bubbles: true });
      await settle();
      assert.equal(puts.length, 1, 'the hiding is on its way');
      slot(/** @type {number} */ (choose[0])).value = choose[1];
      slot(/** @type {number} */ (choose[0])).dispatchEvent({ type: 'change', bubbles: true });
      refuse(new Error('offline'));
      await settle();
      assert.deepEqual(puts.slice(1).map((body) => body.mobile_nav_order), stored ? [stored] : []);
      assert.deepEqual(shown(), bar);
      assert.equal(slot(0).disabled, false, 'the places can be chosen again');
    } finally {
      g.window = prev.window;
      g.document = prev.document;
      g.__apiStub = prev.api;
      resetPreferencesCache();
    }
  });
}

// #3860: a custom module without its own access gate could be listed here, and put on a place, even
// though the person who opens this sheet may not open it at all.
test('a custom module I may not open gets no row here (#3860)', async () => {
  const { buildRows } = await import('../public/settings/pages/modules-navigation/rows.ts');
  const { setPermissions, setExtensionNavMap, clearPermissions } = await import('../public/permissions.ts');
  const LAMP = { id: 'lamp', name: 'Lampen', enabled: true, status: 'enabled' };
  try {
    assert.ok(buildRows({}, [LAMP]).some((row) => row.id === 'lamp'), 'ohne Sperre steht die Zeile da');
    setExtensionNavMap([{ id: 'lamp', capabilities: { permissionModuleKey: 'ext:lamp' } }]);
    setPermissions({ modules: { 'ext:lamp': 'none' } });
    assert.equal(buildRows({}, [LAMP]).some((row) => row.id === 'lamp'), false);
  } finally {
    clearPermissions();
    setExtensionNavMap([]);
  }
});

// #2919: Einkauf bekommt in der Settings-Navigation einen eigenen Kandidaten fuer die drei mobilen
// Plaetze, OHNE in der Seitenleisten-Sortierung (Desktop) als zweite Zeile neben der Kueche aufzutauchen.
test('#2919: buildRows() bietet Einkauf als mobilen Kandidaten, aber ausserhalb jeder Sektion der Seitenleiste', async () => {
  const { buildRows, mobileCandidates, shownOrder, setHidden } = await import('../public/settings/pages/modules-navigation/rows.ts');
  const { NAV_SECTIONS } = await import('../public/shell/module-order.ts');

  const rows = buildRows({}, []);
  const shoppingDirect = rows.find((row) => row.orderId === 'shopping-direct');
  assert.ok(shoppingDirect, 'es gibt eine Zeile fuer Einkauf');
  assert.equal(shoppingDirect.label, rows.find((row) => row.id === 'shopping')?.label ?? 'nav.shopping', 'dieselbe Beschriftung wie das Kueche-Kind');
  assert.ok(!NAV_SECTIONS.includes(shoppingDirect.section), 'keine Sektion der Seitenleiste zeigt sie');
  assert.ok(mobileCandidates(rows).some((row) => row.orderId === 'shopping-direct'), 'aber die drei Plaetze bieten sie an');
  assert.ok(!shownOrder(rows).includes('shopping-direct'), 'module_order bleibt unberuehrt - sie ist kein Sortierziel');

  // Blendet jemand Einkauf ueber das Kueche-Kind aus, verschwindet auch der mobile Kandidat (dieselbe
  // Kopplung ueber die geteilte id 'shopping', kein eigener Schalter noetig).
  setHidden(rows, 'shopping', true);
  assert.equal(mobileCandidates(rows).some((row) => row.orderId === 'shopping-direct'), false, 'ausgeblendet steht sie nicht mehr zur Wahl');
});

// navItems() pulls in kitchen-tabs.ts and other shell modules this suite's browser loader only
// stubs partway, so a case cannot import and run it directly here the way buildRows() above can be
// run; the same filter is checked at the source instead (the pattern test-module-registry-parity.js
// already uses for this file).
test('navItems() filtert eigene Module nach canAccessNavModule, wie die eingebauten (#3860)', async () => {
  await withStage({}, async () => {
    const { navItems } = await import('../public/shell/router/nav-items.ts');
    const { shellState, routerState } = await import('../public/shell/router/state.ts');
    const { setPermissions, clearPermissions, setExtensionNavMap } = await import('../public/permissions.ts');
    const own = /** @type {any[]} */ ([{ id: 'own', name: 'Own', enabled: true, status: 'enabled', menu: { show: true }, route: { path: '/own' }, capabilities: { permissionModuleKey: 'ext:own' } }]);
    const before = { user: routerState.currentUser, modules: shellState._thirdPartyModules };
    const shown = (/** @type {string} */ level) => {
      setPermissions(/** @type {any} */ ({ admin: false, modules: { budget: level, 'ext:own': level } }));
      const modules = navItems().map((item) => item.module);
      return ['budget', 'third-party-own'].filter((id) => modules.includes(id));
    };
    try {
      routerState.currentUser = /** @type {any} */ ({ id: 2, role: 'member' });
      shellState._thirdPartyModules = own;
      setExtensionNavMap(own);
      assert.deepEqual(shown('write'), ['budget', 'third-party-own']);
      assert.deepEqual(shown('none'), [], 'gesperrt steht keines von beiden in der Navigation');
    } finally {
      clearPermissions();
      setExtensionNavMap([]);
      routerState.currentUser = before.user;
      shellState._thirdPartyModules = before.modules;
    }
  });
});

// #2919: Einkauf bekommt einen eigenen Kandidaten fuer die drei mobilen
// Plaetze, NEBEN der Kueche - bisher gab es dort nur 'kitchen' (#1208/#3860).
// Derselbe Einschraenkungsgrund wie beim Test oben (navItems() braucht
// kitchen-tabs.ts und mehr, als der Loader hier partweise stubt) gilt auch
// fuer mobileNavigationCandidates() & co., deshalb laeuft dieser Fall in
// withStage() wie der vorherige.
test('#2919: Einkauf steht als eigener Kandidat neben der Kueche, ohne einen alten Platz zu aendern', async () => {
  await withStage({}, async () => {
    const { mobileFavoriteItems, secondaryMobileItems } = await import('../public/shell/router/nav-items.ts');
    const { shellState, routerState } = await import('../public/shell/router/state.ts');
    const before = { user: routerState.currentUser, order: shellState._mobileNavOrder };
    // mobileNavigationCandidates() selbst ist nicht exportiert (nur ueber
    // mobileFavoriteItems()/secondaryMobileItems() erreichbar); ihre Vereinigung
    // (minus Einstellungen) ist die volle Kandidatenliste.
    const allCandidateIds = () => [
      ...mobileFavoriteItems().map((item) => item.navId),
      ...secondaryMobileItems().filter((item) => item.module !== 'settings').map((item) => item.navId),
    ];
    try {
      routerState.currentUser = /** @type {any} */ ({ id: 2, role: 'member' });

      // Der Kandidat existiert, zeigt auf /shopping, und die Kueche bleibt daneben stehen.
      shellState._mobileNavOrder = ['calendar', 'tasks', 'notes'];
      const candidateIds = allCandidateIds();
      assert.ok(candidateIds.includes('kitchen'), 'Kueche bleibt ein Kandidat');
      assert.ok(candidateIds.includes('shopping-direct'), 'Einkauf ist ein zusaetzlicher Kandidat');
      const shoppingCandidate = secondaryMobileItems().find((item) => item.navId === 'shopping-direct');
      assert.equal(shoppingCandidate?.path, '/shopping');

      // Ein ALTER gespeicherter Platz (vor #2919, ohne 'shopping-direct') verhaelt sich wie zuvor:
      // die Kueche bleibt bei ihrer Vorgabe (getLastKitchenRoute ist hier auf '/meals' gestubt).
      shellState._mobileNavOrder = ['calendar', 'tasks', 'kitchen'];
      const legacyFavorites = mobileFavoriteItems().map((item) => item.navId);
      assert.deepEqual(legacyFavorites, ['calendar', 'tasks', 'kitchen']);
      const kitchenFavorite = mobileFavoriteItems().find((item) => item.navId === 'kitchen');
      assert.equal(kitchenFavorite?.path, '/meals', 'die Kueche bleibt unveraendert bei ihrer Vorgabe');
      assert.ok(secondaryMobileItems().some((item) => item.navId === 'shopping-direct'), 'unfixiert steht Einkauf im Mehr-Blatt');

      // Wird Einkauf auf einen Platz gepinnt, steht es in der Leiste UND nicht mehr im Mehr-Blatt -
      // dieselbe Entdopplung, die jeder andere Favorit schon hat (#3860).
      shellState._mobileNavOrder = ['shopping-direct', 'tasks', 'kitchen'];
      const pinnedFavorites = mobileFavoriteItems();
      assert.deepEqual(pinnedFavorites.map((item) => item.navId), ['shopping-direct', 'tasks', 'kitchen']);
      assert.equal(pinnedFavorites.find((item) => item.navId === 'shopping-direct')?.path, '/shopping');
      assert.equal(secondaryMobileItems().filter((item) => item.navId === 'shopping-direct').length, 0, 'kein doppelter Eintrag im Mehr-Blatt');
    } finally {
      routerState.currentUser = before.user;
      shellState._mobileNavOrder = before.order;
    }
  });
});

// #1723: die Laenderliste stand in jeder UI-Sprache auf Englisch, weil die
// Seite den Namen des Servers druckte. Die Tests importieren dynamisch, damit
// ein fehlender Export EINEN Fall rot macht und nicht die ganze Datei.
test('#1723: holiday countries are named and sorted in the UI language', async () => {
  const { localizeHolidayCountries } = await import('../public/settings/pages/modules-calendar/holiday-place.ts');
  assert.equal(typeof localizeHolidayCountries, 'function', 'localizeHolidayCountries fehlt');
  // So kommt die Liste vom Server: englische Namen, englisch sortiert.
  const vomServer = [
    { isoCode: 'AT', name: 'Austria' },
    { isoCode: 'DE', name: 'Germany' },
    { isoCode: 'ES', name: 'Spain' },
    { isoCode: 'US', name: 'United States', schoolHolidays: false },
  ];
  const kopie = structuredClone(vomServer);

  const de = localizeHolidayCountries(vomServer, 'de');
  assert.deepEqual(de.map((c) => c.name), ['Deutschland', 'Österreich', 'Spanien', 'Vereinigte Staaten'],
    'deutsche Namen, deutsch sortiert (Ö bei O, nicht hinter Z)');
  assert.deepEqual(de.map((c) => c.isoCode), ['DE', 'AT', 'ES', 'US']);
  assert.equal(de.find((c) => c.isoCode === 'US')?.schoolHolidays, false, 'das Schulferien-Flag reist mit');
  assert.deepEqual(vomServer, kopie, 'die Eingabe bleibt, wie sie war');

  assert.deepEqual(localizeHolidayCountries(vomServer, 'fr').map((c) => c.name),
    ['Allemagne', 'Autriche', 'Espagne', 'États-Unis']);
  assert.deepEqual(localizeHolidayCountries(vomServer, 'en').map((c) => c.isoCode), ['AT', 'DE', 'ES', 'US']);

  // Ohne Angabe gilt die UI-Sprache (getLocale), nicht die Region des Haushalts.
  const before = globalThis.__locale;
  try {
    globalThis.__locale = 'sv';
    assert.equal(localizeHolidayCountries(vomServer).find((c) => c.isoCode === 'DE')?.name, 'Tyskland');
  } finally {
    globalThis.__locale = before;
  }
});

test('#1723: a country Intl cannot name keeps the name the server sent', async () => {
  const { localizeHolidayCountries } = await import('../public/settings/pages/modules-calendar/holiday-place.ts');
  assert.equal(typeof localizeHolidayCountries, 'function', 'localizeHolidayCountries fehlt');
  const liste = [
    { isoCode: 'ZZZZ', name: 'Zzyzx' },           // kein gueltiger Regionscode: Intl wirft
    { isoCode: 'QQ', name: 'Nowhere' },           // gueltige Form, unbekanntes Land
    { isoCode: '', name: 'Blank' },
    { isoCode: 'DE', name: 'Germany' },
  ];
  assert.deepEqual(localizeHolidayCountries(liste, 'de').map((c) => c.name),
    ['Blank', 'Deutschland', 'Nowhere', 'Zzyzx'], 'der Servername bleibt, statt des Codes oder einer Luecke');
  // Eine Sprache, die Intl nicht annimmt, kostet die Uebersetzung, nicht die Liste.
  assert.deepEqual(localizeHolidayCountries(liste, 'not a locale').map((c) => c.name).sort(),
    ['Blank', 'Germany', 'Nowhere', 'Zzyzx']);
  assert.deepEqual(localizeHolidayCountries(null, 'de'), []);
});

// Gefahren wird der echte Abruf der Seite (loadSubdivisions) gegen den
// API-Stub des Loaders: welche Adresse er fragt und in welcher Reihenfolge die
// Optionen im Auswahlfeld landen.
test('#1723: holiday regions are asked for in the UI language and sorted in it', async () => {
  const { loadSubdivisions } = await import('../public/settings/pages/modules-calendar/holidays.ts');
  const { sortHolidayEntries } = await import('../public/settings/pages/modules-calendar/holiday-place.ts');
  assert.equal(typeof loadSubdivisions, 'function', 'loadSubdivisions ist nicht exportiert');
  assert.equal(typeof sortHolidayEntries, 'function', 'sortHolidayEntries fehlt');

  // Schwedisch stellt Ö ans Ende des Alphabets, Deutsch zu O.
  const regionen = [{ isoCode: 'A', name: 'Örebro' }, { isoCode: 'B', name: 'Uppsala' }, { isoCode: 'C', name: 'Skåne' }];
  assert.deepEqual(sortHolidayEntries(regionen, 'sv').map((r) => r.name), ['Skåne', 'Uppsala', 'Örebro']);
  assert.deepEqual(sortHolidayEntries(regionen, 'de').map((r) => r.name), ['Örebro', 'Skåne', 'Uppsala']);
  assert.deepEqual(sortHolidayEntries(regionen, 'not a locale').length, 3, 'eine unbrauchbare Sprache kostet nicht die Liste');

  const saved = { api: globalThis.__apiStub, locale: globalThis.__locale };
  const gefragt = [];
  globalThis.__apiStub = { get: async (url) => { gefragt.push(url); return { data: regionen }; } };
  try {
    for (const [locale, country, erwartet] of [
      ['sv', 'SE', ['Skåne', 'Uppsala', 'Örebro']],
      ['de', 'SE', ['Örebro', 'Skåne', 'Uppsala']],
      ['pt-BR', 'PT', ['Örebro', 'Skåne', 'Uppsala']],
    ]) {
      globalThis.__locale = locale;
      const select = /** @type {any} */ (litDocument.createElement('select')); // lit zeichnet die Optionen hinein
      const result = await loadSubdivisions(select, { value: country }, country, 'B', { latestRequestId: 0 });
      assert.equal(gefragt.at(-1), `/preferences/holidays/subdivisions/${country}?lang=${locale}`);
      assert.deepEqual(select.options.slice(1).map((/** @type {any} */ o) => o.textContent), erwartet, `${locale}: Reihenfolge im Auswahlfeld`);
      assert.equal(select.options.find((/** @type {any} */ o) => o.value === 'B').selected, true, 'die gespeicherte Region bleibt gewaehlt');
      assert.deepEqual(result, { selectedResolved: true });
    }
  } finally {
    globalThis.__apiStub = saved.api;
    globalThis.__locale = saved.locale;
  }
});

test('stale holiday subdivision responses are rejected', () => {
  assert.equal(shouldApplySubdivisionResponse({
    requestId: 1,
    latestRequestId: 2,
    requestedCountry: 'DE',
    currentCountry: 'AT',
  }), false);
  assert.equal(shouldApplySubdivisionResponse({
    requestId: 2,
    latestRequestId: 2,
    requestedCountry: 'AT',
    currentCountry: 'AT',
  }), true);
});

test('holiday location preserves persisted values until discovery is ready', () => {
  assert.deepEqual(resolveHolidayLocation({
    countryReady: false,
    subdivisionReady: false,
    selectedCountry: '',
    selectedSubdivision: '',
    persistedCountry: 'DE',
    persistedSubdivision: 'DE-BY',
  }), {
    country: 'DE',
    subdivision: 'DE-BY',
  });

  assert.deepEqual(resolveHolidayLocation({
    countryReady: true,
    subdivisionReady: false,
    selectedCountry: 'DE',
    selectedSubdivision: '',
    persistedCountry: 'DE',
    persistedSubdivision: 'DE-BY',
  }), {
    country: 'DE',
    subdivision: 'DE-BY',
  });
});

test('holiday group survives a failed or pending group lookup (PR #1186)', () => {
  const belgium = {
    location: { country: 'BE', subdivision: null },
    persistedCountry: 'BE',
    persistedSubdivision: null,
    persistedGroup: 'BE-FR',
  };
  // Die Suche nach den Gruppen am Land ist gescheitert oder laeuft noch: der Picker
  // ist versteckt und leer, die gespeicherte Gemeinschaft darf trotzdem nicht fallen.
  assert.equal(resolveHolidayGroup({ ...belgium, groupReady: false, pickerShown: false, selectedGroup: '' }), 'BE-FR');
  // Bestaetigt und sichtbar: die Auswahl zaehlt, auch "Alle anzeigen".
  assert.equal(resolveHolidayGroup({ ...belgium, groupReady: true, pickerShown: true, selectedGroup: 'BE-NL' }), 'BE-NL');
  assert.equal(resolveHolidayGroup({ ...belgium, groupReady: true, pickerShown: true, selectedGroup: '' }), null);
  // Bestaetigt ohne Gruppe (Land ohne Gruppen): nichts zu speichern.
  assert.equal(resolveHolidayGroup({ ...belgium, groupReady: true, pickerShown: false, selectedGroup: '' }), null);
});

test('holiday group keeps a persisted group only for the place it was saved for (PR #1186)', () => {
  const saved = { persistedCountry: 'CH', persistedSubdivision: 'CH-BE', persistedGroup: 'CH-BE-VS' };
  assert.equal(resolveHolidayGroup({
    ...saved, groupReady: false, pickerShown: false, selectedGroup: '',
    location: { country: 'CH', subdivision: 'CH-BE' },
  }), 'CH-BE-VS');
  // Anderes Land gewaehlt, dessen Gruppensuche scheitert: die alte Schweizer Gruppe
  // gehoert nicht zu Belgien.
  assert.equal(resolveHolidayGroup({
    ...saved, groupReady: false, pickerShown: false, selectedGroup: '',
    location: { country: 'BE', subdivision: null },
  }), null);
  // Unter einer gewaehlten Subdivision zaehlt die Auswahl auch bei verstecktem Picker.
  assert.equal(resolveHolidayGroup({
    ...saved, groupReady: true, pickerShown: false, selectedGroup: 'CH-BE-EO',
    location: { country: 'CH', subdivision: 'CH-BE' },
  }), 'CH-BE-EO');
});

test('a country change starts a group lookup only for a current, successful subdivision answer (PR #1186)', () => {
  const ok = { ok: true, value: { selectedResolved: true } };
  assert.deepEqual(groupLookupAfterSubdivisions({ discovery: ok, requestedCountry: 'BE', currentCountry: 'BE', subdivisionCount: 0 }), { countryLevel: true });
  assert.deepEqual(groupLookupAfterSubdivisions({ discovery: ok, requestedCountry: 'CH', currentCountry: 'CH', subdivisionCount: 26 }), { countryLevel: false });
  // DE -> BE schnell hintereinander: die aeltere Antwort darf die Suche fuer Belgien nicht ueberholen.
  assert.equal(groupLookupAfterSubdivisions({ discovery: ok, requestedCountry: 'DE', currentCountry: 'BE', subdivisionCount: 16 }), null);
  assert.equal(groupLookupAfterSubdivisions({ discovery: { ok: true, value: null }, requestedCountry: 'DE', currentCountry: 'DE', subdivisionCount: 16 }), null);
  // Lokal berechnetes Land ohne Schulferien-Quelle (US): keine Anfrage am Land, "keine Gruppe" ist die Auskunft.
  assert.deepEqual(groupLookupAfterSubdivisions({ discovery: ok, requestedCountry: 'US', currentCountry: 'US', subdivisionCount: 0, schoolHolidaysAvailable: false }), { countryLevel: false });
  // Regionssuche gescheitert: nichts bestaetigen, die gespeicherte Gruppe bleibt.
  assert.equal(groupLookupAfterSubdivisions({ discovery: { ok: false, value: null }, requestedCountry: 'CH', currentCountry: 'CH', subdivisionCount: 0 }), null);
});

test('saving another holiday region fetches its dates at once, saving a colour does not (#3575)', async () => {
  const { render } = await import('../public/settings/pages/modules-calendar.ts');
  const { resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
  const { apiStub, settle, withStage } = await import('./overview-harness/index.js');
  const stored = { holiday_country: 'FR', holiday_subdivision: null, holiday_show_public: false, holiday_show_school: true, holiday_public_color: '#FF3B30', holiday_school_color: '#34C759' };
  /** @type {unknown[][]} */
  const toasts = [];
  let syncFails = false;
  let incomplete = false;
  const api = apiStub({
    get: (/** @type {string} */ path) => {
      if (path === '/preferences') return { data: { ...stored } };
      if (path.includes('/countries')) return { data: [{ isoCode: 'FR', name: 'France' }] };
      if (path.includes('/subdivisions/')) return { data: [{ isoCode: 'FR-ZA', name: 'Zone A' }, { isoCode: 'FR-ZB', name: 'Zone B' }] };
      return { data: [] };
    },
    put: (/** @type {string} */ _path, /** @type {any} */ body) => ({ data: Object.assign(stored, body) }),
    post: () => { if (syncFails) throw new Error('down'); return { data: { last_sync: '2026-12-23T07:00:00Z', incomplete } }; },
  });
  await withStage({ globals: { __apiStub: api.stub }, yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => toasts.push(args) } }, async ({ doc }) => {
    resetPreferencesCache();
    doc.body.insertAdjacentHTML('beforeend', '<main id="sheet"></main>');
    const sheet = /** @type {any} */ (doc.getElementById('sheet'));
    await render(sheet, { user: { role: 'admin' } });
    await settle();
    const save = async () => {
      const from = api.asked.length;
      const form = sheet.querySelector('#holidays-form');
      form.dispatchEvent({ type: 'submit', preventDefault() {} });
      await Promise.all(form.lastDispatch ?? []);
      await settle();
      return api.asked.slice(from).filter((/** @type {string} */ path) => !path.startsWith('/'));
    };
    const region = sheet.querySelector('#holiday-subdivision');
    const choose = async (/** @type {string} */ code) => { region.value = code; region.dispatchEvent({ type: 'change' }); await settle(); };

    await choose('FR-ZA');
    assert.deepEqual(await save(), ['PUT /preferences', 'POST /preferences/holidays/sync'], 'a new region: stored, then fetched');
    assert.equal(stored.holiday_subdivision, 'FR-ZA');

    sheet.querySelector('#holiday-school-color').value = '#000000';
    assert.deepEqual(await save(), ['PUT /preferences'], 'the same region: nothing to fetch');

    syncFails = true;
    await choose('FR-ZB');
    assert.deepEqual(await save(), ['PUT /preferences', 'POST /preferences/holidays/sync']);
    assert.equal(stored.holiday_subdivision, 'FR-ZB', 'the region stays stored');
    assert.equal(toasts.at(-1)?.[1], 'danger', 'and the failed fetch is said');

    syncFails = false;
    incomplete = true;
    await choose('FR-ZA');
    await save();
    assert.deepEqual(toasts.at(-1)?.slice(0, 2), ['settings.holidaySyncIncomplete', 'warning'], 'a gap in the dates is said after saving (#3621)');

    const syncNow = async () => {
      const from = toasts.length;
      const button = sheet.querySelector('#holiday-sync-btn');
      button.dispatchEvent({ type: 'click' });
      await Promise.all(button.lastDispatch ?? []);
      await settle();
      return toasts.slice(from).map((toast) => toast[1]);
    };
    assert.deepEqual(await syncNow(), ['warning'], '"Sync now" does not report success over a gap (#3621)');
    incomplete = false;
    assert.deepEqual(await syncNow(), ['success']);
  });
  resetPreferencesCache();
});

test('holiday sync enables public holidays when every layer is disabled', () => {
  assert.deepEqual(ensureHolidayLayerSelection({
    showPublic: false,
    showSchool: false,
  }), {
    showPublic: true,
    showSchool: false,
  });
  assert.deepEqual(ensureHolidayLayerSelection({
    showPublic: false,
    showSchool: true,
  }), {
    showPublic: false,
    showSchool: true,
  });
});

test('#3786: extra holiday region helpers deduplicate, label and pick unused colours', () => {
  assert.equal(holidayRegionKey({ country: 'DE', subdivision: 'DE-BY', group: null }), 'DE|DE-BY|');
  assert.equal(holidayRegionKey({ country: 'BE', subdivision: null, group: 'BE-FR' }), 'BE||BE-FR');
  assert.equal(hasHolidayRegion(
    [{ country: 'DE', subdivision: 'DE-BY', group: null }],
    { country: 'DE', subdivision: 'DE-BY', group: null },
  ), true);
  assert.equal(hasHolidayRegion(
    [{ country: 'DE', subdivision: 'DE-BY', group: null }],
    { country: 'DE', subdivision: 'DE-NW', group: null },
  ), false);
  assert.equal(hasHolidayRegion(
    [{ country: 'BE', subdivision: null, group: 'BE-FR' }],
    { country: 'BE', subdivision: null, group: 'BE-NL' },
  ), false);
  assert.equal(pickNextHolidayRegionColor(['#ff3b30', '#34c759'], ['#FF3B30', '#34C759', '#0066CC']), '#0066CC');
  assert.equal(pickNextHolidayRegionColor(['#FF3B30', '#34C759'], ['#FF3B30', '#34C759']), '#FF3B30');
  const countries = [{ isoCode: 'DE', name: 'Deutschland' }, { isoCode: 'AT', name: 'Österreich' }];
  assert.equal(holidayRegionLabel({ country: 'DE', subdivision: 'DE-BY', group: null }, countries), 'Deutschland · DE-BY');
  assert.equal(holidayRegionLabel({ country: 'CH', subdivision: 'CH-BE', group: 'CH-BE-VS' }, countries), 'CH · CH-BE · CH-BE-VS');
  assert.equal(holidayRegionLabel({ country: 'AT', subdivision: null, group: null }, countries), 'Österreich');
});

test('#965: school holidays are available unless the country entry says otherwise', () => {
  const countries = [
    { isoCode: 'DE', name: 'Germany' },
    { isoCode: 'US', name: 'United States', schoolHolidays: false },
  ];
  assert.equal(countrySchoolHolidaysAvailable(countries, ''), true, 'kein gewaehltes Land - kein Grund zu sperren');
  assert.equal(countrySchoolHolidaysAvailable(countries, 'DE'), true, 'ein gewoehnliches OpenHolidays-Land traegt kein Flag');
  assert.equal(countrySchoolHolidaysAvailable(countries, 'US'), false, 'das Flag ist eine Ausnahmemarkierung, keine Positivliste');
  assert.equal(countrySchoolHolidaysAvailable(countries, 'FR'), true, 'ein Land ausserhalb der Liste gilt nicht als gesperrt');
  assert.equal(countrySchoolHolidaysAvailable([], 'US'), true, 'ohne geladene Laenderliste noch keine Sperre - kein Fehlzustand vortaeuschen');
});

// #965 Review-Fund: die reine Verfuegbarkeitsfrage oben war getestet, ihr
// Aufrufer nicht - und der loeschte den Haken beim Sperren, ohne ihn je
// zurueckzugeben. Ein DE-Haushalt mit Schulferien-Ebene, der im Dropdown kurz
// zu den USA und wieder zu DE blaettert und speichert, verlor die Ebene still.
// Diese Tests fahren den echten Aufrufer-Pfad (Land-Wechsel-Handler) ueber
// dieselben drei Bedienelemente, die das Blatt haelt.
const HOLIDAY_TEST_COUNTRIES = [
  { isoCode: 'DE', name: 'Germany' },
  { isoCode: 'US', name: 'United States', schoolHolidays: false },
];

function schoolControls({ checked }) {
  return {
    showSchool: { checked, disabled: false },
    schoolColorGroup: { hidden: !checked },
    schoolUnavailableHint: { hidden: true },
  };
}

test('#965 Review: DE -> US -> DE gibt den Schulferien-Haken zurueck', () => {
  const c = schoolControls({ checked: true });
  const apply = createSchoolAvailabilityUpdater(c);

  apply(HOLIDAY_TEST_COUNTRIES, 'DE'); // initialer Zustand: verfuegbar, Haken an
  assert.equal(c.showSchool.checked, true);
  assert.equal(c.showSchool.disabled, false);

  apply(HOLIDAY_TEST_COUNTRIES, 'US'); // Land ohne Quelle: gesperrt UND Haken raus,
  // denn der Speichern-Pfad liest checked woertlich - stuende der Haken noch,
  // wuerde holiday_show_school=1 fuer ein Land ohne Datenquelle gespeichert.
  assert.equal(c.showSchool.disabled, true);
  assert.equal(c.showSchool.checked, false);
  assert.equal(c.schoolColorGroup.hidden, true);
  assert.equal(c.schoolUnavailableHint.hidden, false);

  apply(HOLIDAY_TEST_COUNTRIES, 'DE'); // zurueck: der gemerkte Haken kommt wieder
  assert.equal(c.showSchool.disabled, false);
  assert.equal(c.showSchool.checked, true, 'der Umweg ueber die USA darf die Ebene nicht kosten');
  assert.equal(c.schoolColorGroup.hidden, false);
  assert.equal(c.schoolUnavailableHint.hidden, true);
});

test('#965 Review: ein nie gesetzter Haken kommt nach dem Umweg auch nicht zurueck', () => {
  const c = schoolControls({ checked: false });
  const apply = createSchoolAvailabilityUpdater(c);

  apply(HOLIDAY_TEST_COUNTRIES, 'US');
  assert.equal(c.showSchool.checked, false);

  apply(HOLIDAY_TEST_COUNTRIES, 'DE');
  assert.equal(c.showSchool.checked, false, 'wiederhergestellt wird nur, was vorher da war');
  assert.equal(c.schoolColorGroup.hidden, true);
});

test('#965 Review: US -> DE -> US merkt sich den Stand nur einmal, nicht den gesperrten', () => {
  // Zwei Sperr-Aufrufe hintereinander (US -> GB) duerfen nicht den bereits
  // geloeschten Haken als "gemerkten Stand" ueberschreiben.
  const countries = [...HOLIDAY_TEST_COUNTRIES, { isoCode: 'GB', name: 'United Kingdom', schoolHolidays: false }];
  const c = schoolControls({ checked: true });
  const apply = createSchoolAvailabilityUpdater(c);

  apply(countries, 'US');
  apply(countries, 'GB'); // zweites gesperrtes Land direkt hinterher
  assert.equal(c.showSchool.checked, false);

  apply(countries, 'DE');
  assert.equal(c.showSchool.checked, true, 'auch ueber zwei gesperrte Laender hinweg bleibt der Stand erhalten');
});

test('#965 Review: ein bewusster Klick im entsperrten Zustand ueberlebt den naechsten Umweg', () => {
  const c = schoolControls({ checked: true });
  const apply = createSchoolAvailabilityUpdater(c);

  apply(HOLIDAY_TEST_COUNTRIES, 'US');
  apply(HOLIDAY_TEST_COUNTRIES, 'DE'); // Haken wiederhergestellt
  c.showSchool.checked = false;        // Nutzer schaltet die Ebene jetzt bewusst ab

  apply(HOLIDAY_TEST_COUNTRIES, 'US');
  apply(HOLIDAY_TEST_COUNTRIES, 'DE');
  assert.equal(c.showSchool.checked, false,
    'gemerkt wird der Stand VOR dem Sperren - nicht ein aelterer, laengst verworfener');
});

/**
 * The holiday form as the sheet draws and wires it, on a stage in Node.
 * @param {Record<string, unknown>} stored
 * @param {(form: { node: (sel: string) => any, choose: (country: string) => Promise<void>, save: () => Promise<any>, addExtra: (country: string) => Promise<void>, removeExtra: () => Promise<void>, written: any[], answerPut: (answer: () => Promise<any>) => void }) => Promise<void>} fn
 */
async function withHolidayForm(stored, fn) {
  await withStage({}, async ({ doc }) => {
    /** @type {any[]} */
    const written = [];
    let answerPut = async () => /** @type {any} */ ({ data: {} });
    const { stub } = apiStub({
      get: (path) => {
        if (path.endsWith('/countries')) return { data: [...HOLIDAY_TEST_COUNTRIES, { isoCode: 'GB', name: 'United Kingdom', schoolHolidays: false }] };
        return { data: path.includes('/subdivisions/GB') ? [{ isoCode: 'GB-SCT', name: 'Scotland' }] : [] };
      },
      put: (_path, body) => { written.push(body); return answerPut(); },
    });
    /** @type {any} */
    let dialog = null;
    const restore = installGlobals({
      __apiStub: stub,
      // The stage writes `target` itself; the one of a real Event is read-only.
      Event: class { constructor(/** @type {string} */ type, /** @type {object} */ init) { Object.assign(this, { type }, init); } },
      __openModal: (/** @type {any} */ config) => {
        dialog = doc.createElement('div');
        config.mount(dialog);
        config.onSave(dialog, { signal: new AbortController().signal });
      },
    });
    try {
      const preferences = /** @type {any} */ ({
        holiday_show_public: true, holiday_show_school: true, holiday_public_color: '#FF3B30', holiday_school_color: '#34C759', ...stored,
      });
      const sheet = /** @type {any} */ (doc.createElement('div'));
      /** @type {any} */ (doc.body).append(sheet);
      draw(sheet, holidaysSection(preferences));
      await bindHolidays(sheet, preferences);
      await settle();
      const node = (/** @type {string} */ sel) => sheet.querySelector(sel);
      await fn({
        node,
        choose: async (country) => {
          node('#holiday-country').value = country;
          node('#holiday-country').dispatchEvent({ type: 'change' });
          await settle();
        },
        save: async () => {
          written.length = 0;
          node('#holidays-form').dispatchEvent({ type: 'submit', preventDefault() {} });
          await settle();
          return written[0];
        },
        addExtra: async (country) => {
          node('#holiday-extra-add-btn').click();
          dialog.querySelector('#holiday-extra-country').value = country;
          dialog.querySelector('#holiday-extra-form').dispatchEvent({ type: 'submit', preventDefault() {} });
          await settle();
        },
        removeExtra: async () => { node('[data-extra-remove="0"]').click(); await settle(); },
        written,
        answerPut: (answer) => { answerPut = answer; },
      });
    } finally {
      restore();
    }
  });
}

const DE_BY = { country: 'DE', subdivision: 'DE-BY', group: null, color: '#0066CC' };

test('a primary country without school holidays leaves the switch to a further region that has them (#3786)', async () => {
  await withHolidayForm({ holiday_country: 'US', holiday_extra_regions: [DE_BY] }, async (form) => {
    const school = form.node('#holiday-show-school');
    assert.deepEqual([school.checked, school.disabled], [true, false], 'opened');
    assert.equal(form.node('#holiday-school-unavailable-hint').hidden, false, 'the line still speaks of the primary country');
    assert.equal((await form.save()).holiday_show_school, true, 'saving must not turn off the school holidays of the further region');
  });
});

test('in every language the school holiday line names the country chosen above, not "this country" (#3993)', () => {
  // With further regions the switch next to the line can be on, so the line must say which country it means.
  /** @type {Record<string, string>} */
  const above = {
    ar: 'أعلاه', cs: 'výše', de: 'oben', el: 'παραπάνω', en: 'above', es: 'arriba', fa: 'بالا', fil: 'itaas', fr: 'ci-dessus',
    hi: 'ऊपर', hu: 'fent', id: 'di atas', it: 'sopra', ja: '上で', ko: '위에서', nb: 'over', nl: 'hierboven', pl: 'powyżej',
    'pt-BR': 'acima', pt: 'acima', ru: 'выше', sv: 'ovan', tr: 'yukarıda', uk: 'вище', vi: 'ở trên', 'zh-Hant': '上方', zh: '上方',
  };
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  const silent = files.filter((name) => {
    const { settings } = JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
    const locale = name.slice(0, -5);
    // A language added later has no word here yet and is not judged.
    return above[locale] && !settings.holidaySchoolUnavailable.toLocaleLowerCase(locale).includes(above[locale]);
  });
  assert.deepEqual(silent, []);
});

test('changing the primary country to one without school holidays keeps the setting of a further region (#3786)', async () => {
  await withHolidayForm({ holiday_country: 'DE', holiday_extra_regions: [DE_BY] }, async (form) => {
    await form.choose('US');
    const body = await form.save();
    assert.deepEqual([body.holiday_country, body.holiday_show_school], ['US', true]);
    // Scotland and the others are no missing choice: there are no school holidays to miss.
    await form.choose('GB');
    assert.equal(form.node('#holiday-school-region-hint').hidden, true);
  });
});

test('saving while the switch is locked leaves the stored value, so a region added afterwards shows what is stored (#3786)', async () => {
  await withHolidayForm({ holiday_country: 'DE', holiday_extra_regions: [] }, async (form) => {
    await form.choose('US');
    const body = await form.save();
    assert.equal(body.holiday_country, 'US');
    assert.ok(!('holiday_show_school' in body), 'an empty box behind a lock is no choice');
    await form.addExtra('DE');
    assert.deepEqual([form.node('#holiday-show-school').checked, form.node('#holiday-show-school').disabled], [true, false]);
    assert.equal((await form.save()).holiday_show_school, true);
  });
});

test('without a region that has school holidays the switch stays locked, also after the last one is removed (#3786)', async () => {
  await withHolidayForm({ holiday_country: 'US', holiday_extra_regions: [] }, async (form) => {
    assert.deepEqual([form.node('#holiday-show-school').checked, form.node('#holiday-show-school').disabled], [false, true]);
  });
  await withHolidayForm({ holiday_country: 'US', holiday_extra_regions: [DE_BY] }, async (form) => {
    await form.removeExtra();
    assert.deepEqual([form.node('#holiday-show-school').checked, form.node('#holiday-show-school').disabled], [false, true]);
  });
});

/** The color picker of the first further region, walked with the arrow key. */
function extraColor(/** @type {any} */ form) {
  const list = form.node('#holiday-extra-list');
  const swatches = () => [...list.querySelectorAll('.color-swatch')];
  return {
    list,
    focused: () => swatches().indexOf(list.ownerDocument.activeElement),
    chosen: () => swatches().findIndex((swatch) => swatch.getAttribute('aria-checked') === 'true'),
    colorAt: (/** @type {number} */ index) => swatches()[index].dataset.color,
    start: () => { swatches()[0].click(); },
    press: () => { list.ownerDocument.activeElement.dispatchEvent({ type: 'keydown', key: 'ArrowRight', bubbles: true, preventDefault() {} }); },
  };
}
const storedColor = (/** @type {any} */ body) => body.holiday_extra_regions[0].color;

test('arrow keys walk through the colors of a further region, the focus stays and every step counts (#4003)', async () => {
  await withHolidayForm({ holiday_country: 'DE', holiday_extra_regions: [DE_BY] }, async (form) => {
    const color = extraColor(form);
    color.start();
    await settle();
    for (const step of [1, 2, 3]) {
      color.press();
      await settle();
      assert.deepEqual([color.focused(), color.chosen()], [step, step], `press ${step}`);
      assert.equal(storedColor(form.written.at(-1)), color.colorAt(step), `press ${step} is stored`);
    }

    // Faster than the server: the last color is the one that is stored, in as few requests as possible.
    /** @type {() => void} */
    let answer = () => {};
    form.answerPut(() => new Promise((resolve) => { answer = () => resolve({ data: {} }); }));
    form.written.length = 0;
    for (let press = 0; press < 3; press += 1) color.press();
    assert.equal(form.node('[data-extra-remove="0"]').disabled, true, 'removing waits for the answer');
    form.answerPut(async () => ({ data: {} }));
    answer();
    await settle();
    assert.deepEqual([color.focused(), color.chosen()], [6, 6]);
    assert.deepEqual(form.written.map(storedColor), [color.colorAt(4), color.colorAt(6)]);
    assert.equal(form.node('[data-extra-remove="0"]').disabled, false);
  });
});

test('a color that could not be stored goes back to the stored one, without losing the focus (#4003)', async () => {
  await withHolidayForm({ holiday_country: 'DE', holiday_extra_regions: [DE_BY] }, async (form) => {
    const color = extraColor(form);
    color.start();
    await settle();
    const stored = color.colorAt(0);
    form.answerPut(async () => { throw new Error('down'); });
    color.press();
    await settle();
    assert.equal(color.colorAt(color.chosen()), stored);
    assert.ok(color.focused() >= 0, 'the focus stays in the picker');
    form.answerPut(async () => ({ data: {} }));
    await form.addExtra('US');
    assert.equal(storedColor(form.written.at(-1)), stored, 'a later save does not carry the refused color');
  });
});

/** Holds the next answer to a save; the ones after it come at once. */
function holdAnswer(/** @type {any} */ form, /** @type {() => Promise<any>} */ later = async () => ({ data: {} })) {
  /** @type {() => void} */
  let release = () => {};
  form.answerPut(() => {
    form.answerPut(later);
    return new Promise((resolve) => { release = () => resolve({ data: {} }); });
  });
  return () => release();
}

test('a color chosen just before the page is left is still stored (#4003)', async () => {
  await withHolidayForm({ holiday_country: 'DE', holiday_extra_regions: [DE_BY] }, async (form) => {
    const color = extraColor(form);
    color.start();
    await settle();
    const release = holdAnswer(form);
    color.press();
    color.press();
    const last = color.colorAt(2);
    color.list.ownerDocument.body.replaceChildren();
    assert.equal(color.list.isConnected, false, 'reach: the page is gone');
    release();
    await settle();
    assert.equal(storedColor(form.written.at(-1)), last);
  });
});

test('a list that is drawn again while colors are stored shows the chosen color (#4003)', async () => {
  await withHolidayForm({ holiday_country: 'DE', holiday_extra_regions: [DE_BY] }, async (form) => {
    const color = extraColor(form);
    color.start();
    await settle();
    const release = holdAnswer(form);
    color.press();
    color.press();
    // Saving the form above draws the list of further regions again.
    const before = color.list.firstElementChild;
    form.node('#holidays-form').dispatchEvent({ type: 'submit', preventDefault() {} });
    await settle();
    assert.notEqual(color.list.firstElementChild, before, 'reach: the list was drawn again');
    assert.equal(color.chosen(), 2, 'while the answer is out');
    release();
    await settle();
    assert.equal(color.chosen(), 2);
    assert.equal(form.node('[data-extra-remove="0"]').disabled, false);
  });
});

test('the first color stored, the second refused: the first one is shown (#4003)', async () => {
  await withHolidayForm({ holiday_country: 'DE', holiday_extra_regions: [DE_BY] }, async (form) => {
    const color = extraColor(form);
    color.start();
    await settle();
    const release = holdAnswer(form, async () => { throw new Error('down'); });
    color.press();
    color.press();
    release();
    await settle();
    assert.equal(color.chosen(), 1);
  });
});

test('holiday country remains unresolved until discovery contains the persisted value', () => {
  assert.equal(isHolidayCountryResolved([], 'DE'), false);
  assert.equal(isHolidayCountryResolved([{ isoCode: 'AT' }], 'DE'), false);
  assert.equal(isHolidayCountryResolved([{ isoCode: 'DE' }], 'DE'), true);
  assert.equal(isHolidayCountryResolved([], null), true);
});

test('holiday subdivision replacement resolves an incomplete discovery selection', () => {
  const discoveryState = {
    countryReady: true,
    subdivisionReady: false,
    persistedCountry: 'DE',
    persistedSubdivision: 'DE-BY',
  };
  assert.deepEqual(resolveHolidayLocation({
    ...discoveryState,
    selectedCountry: 'DE',
    selectedSubdivision: 'DE-HE',
  }), {
    country: 'DE',
    subdivision: 'DE-BY',
  });

  applyHolidaySubdivisionSelection(discoveryState);

  assert.deepEqual(resolveHolidayLocation({
    ...discoveryState,
    selectedCountry: 'DE',
    selectedSubdivision: 'DE-HE',
  }), {
    country: 'DE',
    subdivision: 'DE-HE',
  });
  assert.deepEqual(resolveHolidayLocation({
    ...discoveryState,
    selectedCountry: 'DE',
    selectedSubdivision: '',
  }), {
    country: 'DE',
    subdivision: null,
  });
});

test('holiday discovery failures stay local to the calendar leaf', async () => {
  const errors = [];
  const result = await runHolidayDiscovery(
    async () => {
      throw new Error('discovery failed');
    },
    (error) => errors.push(error.message),
  );

  assert.equal(result.ok, false);
  assert.equal(result.value, null);
  assert.deepEqual(errors, ['discovery failed']);
});

test('Kitchen persistence disables controls and restores the saved selection on failure', async () => {
  const inputs = [
    { value: 'breakfast', checked: false, disabled: false },
    { value: 'lunch', checked: true, disabled: false },
  ];
  let rejectSave;
  const save = new Promise((resolve, reject) => {
    void resolve;
    rejectSave = reject;
  });
  const persistence = persistMealTypeSelection(
    inputs,
    ['lunch'],
    ['breakfast'],
    () => save,
  );

  assert.equal(inputs.every((input) => input.disabled), true);
  rejectSave(new Error('save failed'));
  await assert.rejects(persistence, /save failed/);
  assert.deepEqual(inputs.map(({ checked }) => checked), [true, false]);
  assert.equal(inputs.every((input) => !input.disabled), true);
});

test('Budget persistence restores the previous currency on failure', async () => {
  const select = { value: 'USD', disabled: false };
  const persistence = persistCurrencySelection(
    select,
    'EUR',
    async () => {
      assert.equal(select.disabled, true);
      throw new Error('save failed');
    },
  );

  await assert.rejects(persistence, /save failed/);
  assert.equal(select.value, 'EUR');
  assert.equal(select.disabled, false);
});

// Die Waehrungsliste lebte in vier woertlichen Kopien (Einstellungen, Abos,
// Preferences-Route, Geteilte Ausgaben); zwei Guards hielten sie per Regex
// ueber den Quelltext deckungsgleich. Seit #841 gibt es sie einmal, in
// public/shared/currency-codes.ts. Der Guard prueft deshalb nicht mehr die
// Gleichheit von Kopien, sondern DASS ES KEINE ZWEITE LISTE GIBT - eine Regel
// ueber alle Dateien statt einer Aufzaehlung der drei, die man damals kannte.
test('the currency list exists exactly once in the repo', async () => {
  const ROOT = new URL('../', import.meta.url);
  const SHARED = 'public/shared/currency-codes.ts';
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(new URL(dir, ROOT), { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const rel = `${dir}${entry.name}`;
      if (entry.isDirectory()) await walk(`${rel}/`);
      // .ts too: phase 2 puts server code in TypeScript (server/authorize/, server/table-owners.ts).
      else if (/\.(js|mjs|ts)$/.test(entry.name)) files.push(rel);
    }
  };
  await walk('public/');
  await walk('server/');

  const offenders = [];
  for (const rel of files) {
    if (rel === SHARED) continue;
    const source = await readFile(new URL(rel, ROOT), 'utf8');
    // Ein Array-Literal, dessen Elemente wie ISO-4217-Codes aussehen. Drei
    // Treffer im echten Vorrat trennen eine Waehrungsliste von zufaelligen
    // Grossbuchstaben-Tripeln (Laendercodes, Kuerzel in Testdaten).
    for (const match of source.matchAll(/\[([^\][]*?)\]/gs)) {
      const codes = [...match[1].matchAll(/'([A-Z]{3})'/g)].map((m) => m[1]);
      if (codes.length < 5) continue;
      const known = codes.filter((code) => CURRENCY_CODES.includes(code));
      if (known.length >= 3) offenders.push(`${rel}: ${codes.slice(0, 5).join(', ')} …`);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Waehrungslisten gehoeren nach ${SHARED} - eine zweite Kopie driftet:\n${offenders.join('\n')}`,
  );
});

// Der Vorrat ist der, den die Preferences-Route validiert: die Auswahl im
// Browser und die Pruefung im Server lesen dieselbe Konstante.
test('the shared currency list is sorted, unique and ISO-4217 shaped', () => {
  assert.deepEqual([...CURRENCY_CODES].sort(), [...CURRENCY_CODES]);
  assert.equal(new Set(CURRENCY_CODES).size, CURRENCY_CODES.length);
  for (const code of CURRENCY_CODES) assert.match(code, /^[A-Z]{3}$/);
  // Frei gewaehlte Stichprobe aus drei Kontinenten: die Liste ist ein Vorrat,
  // kein Zufallsprodukt eines Refactorings.
  for (const code of ['EUR', 'USD', 'ILS', 'JPY', 'ZAR', 'KYD']) {
    assert.ok(CURRENCY_CODES.includes(code), `${code} fehlt im Vorrat`);
  }
});

test('weather geolocation callbacks only update the active leaf', () => {
  assert.equal(
    isConnectedWeatherControl({ isConnected: true }, { isConnected: true }),
    true,
  );
  assert.equal(
    isConnectedWeatherControl({ isConnected: false }, { isConnected: true }),
    false,
  );
  assert.equal(
    isConnectedWeatherControl({ isConnected: true }, { isConnected: false }),
    false,
  );
});

// Die Admin-Seite las nur die Datenbank: Wetter aus der `.env` (Web-Installer)
// lief auf dem Dashboard, die Seite sagte "Nicht konfiguriert" und bot nichts
// an. Die Quelle meldet jetzt der Server (`weather_source`), die Seite zeigt sie.
test('admin weather page shows weather configured by the server', async () => {
  const { weatherSourceOf, weatherSourceLines, canRemoveStoredWeather } = await import('/settings/pages/admin-weather.ts');

  const env = weatherSourceOf({
    weather_provider: null,
    weather_source: { source: 'env', provider: 'open-meteo', lat: '52.52', lon: '13.4', city: 'Berlin', units: 'metric' },
  });
  const envHtml = markupOf(weatherSourceLines(env));
  assert.match(envHtml, /settings\.weatherProviderOpenMeteoEnv/);
  assert.doesNotMatch(envHtml, /settings\.weatherProviderNone/);
  assert.match(envHtml, /Berlin \(52\.52, 13\.4\)/, 'Stadt und Koordinaten stehen schreibgeschuetzt da');
  assert.match(envHtml, /settings\.weatherEnvHint\{"vars":"WEATHER_\*"\}/, 'der Weg zum Abschalten steht dabei');
  assert.equal(canRemoveStoredWeather(env), false, 'die .env laesst sich hier nicht entfernen');

  const owm = weatherSourceOf({
    weather_source: { source: 'env', provider: 'openweathermap', lat: null, lon: null, city: 'Hamburg', units: 'metric' },
  });
  const owmHtml = markupOf(weatherSourceLines(owm));
  assert.match(owmHtml, /settings\.weatherProviderOwm/);
  assert.match(owmHtml, /settings\.weatherEnvHint\{"vars":"OPENWEATHER_\*"\}/);

  // Koordinaten ohne Anbieter nimmt der Proxy auch - die Seite darf sie nicht
  // "Nicht konfiguriert" nennen und muss sie entfernen lassen.
  const stored = weatherSourceOf({
    weather_provider: null,
    weather_source: { source: 'db', provider: 'open-meteo', lat: '48.14', lon: '11.58', city: '', units: 'metric' },
  });
  assert.match(markupOf(weatherSourceLines(stored)), /settings\.weatherProviderOpenMeteo\b(?!Env)/);
  assert.doesNotMatch(markupOf(weatherSourceLines(stored)), /weatherEnvHint/);
  assert.equal(canRemoveStoredWeather(stored), true);

  const none = weatherSourceOf({ weather_source: { source: 'none', provider: null } });
  assert.match(markupOf(weatherSourceLines(none)), /settings\.weatherProviderNone/);
  assert.equal(canRemoveStoredWeather(none), false);
  // Was das Entfernen schickt und dass danach die `.env` wieder gilt: test-settings-modules-browser.js.
});

// Die Koordinatenvalidierung lag doppelt in admin-weather und personal-weather
// (Critique 2026-07-27) und liegt jetzt einmal in weather-location.js.
test('hasValidWeatherCoords rejects empty, non-numeric and out-of-range input', () => {
  assert.equal(hasValidWeatherCoords('52.52', '13.405'), true);
  assert.equal(hasValidWeatherCoords('-90', '180'), true);
  assert.equal(hasValidWeatherCoords('', '13.405'), false);
  assert.equal(hasValidWeatherCoords('52.52', ''), false);
  assert.equal(hasValidWeatherCoords('abc', '13.405'), false);
  assert.equal(hasValidWeatherCoords('90.1', '13.405'), false);
  assert.equal(hasValidWeatherCoords('52.52', '180.1'), false);
});

// Review-Fund 2026-09-06 (#1027): `Number('')` ist `0`, also speicherte ein
// versehentlich geleertes Feld bislang eine Nachfrist von null Tagen - jeder
// überfällige Countdown wäre sofort verschwunden. Ein leeres/nur-Leerzeichen-
// Feld ist jetzt ausdrücklich ungültig; ein bewusst getipptes `0` bleibt
// gültig, denn "keine Nachfrist" muss weiterhin erreichbar sein.
test('parseGraceDaysInput rejects a blank field but still accepts a deliberate 0, and enforces the existing range', () => {
  assert.equal(parseGraceDaysInput(''), null, 'an empty field must not silently become 0');
  assert.equal(parseGraceDaysInput('   '), null, 'whitespace-only is the same as empty');
  assert.equal(parseGraceDaysInput('0'), 0, 'an explicit 0 stays the deliberate "no grace period" value');
  assert.equal(parseGraceDaysInput('3'), 3);
  assert.equal(parseGraceDaysInput('90'), 90, 'the upper bound is still accepted');
  assert.equal(parseGraceDaysInput('91'), null, 'one above the upper bound is still rejected');
  assert.equal(parseGraceDaysInput('-1'), null, 'still rejected below zero');
  assert.equal(parseGraceDaysInput('abc'), null, 'still rejected for non-numeric input');
});

test('die Reihenfolge expandiert die Kuechen-Sammelzeile auf ihre vier Kinder', () => {
  assert.deepEqual(
    buildOrderPayload(['calendar', 'tasks', 'kitchen', 'notes']).module_order,
    ['calendar', 'tasks', 'meals', 'recipes', 'shopping', 'pantry', 'notes'],
  );
  assert.deepEqual(buildOrderPayload([]).module_order, []);
  assert.deepEqual(buildOrderPayload(['kitchen']).module_order, ['meals', 'recipes', 'shopping', 'pantry']);
});

test('die Reihenfolge behaelt, was das Blatt nie gezeigt hat', () => {
  // Ein Mitglied bekommt nur die eingeschalteten Drittanbieter-Module, ein
  // ausgeschaltetes steht in keiner Zeile dieses Blatts. Es deshalb aus seiner
  // gespeicherten Reihenfolge zu streichen, waere ein stiller Verlust bei einer
  // Handlung, die damit nichts zu tun hat (Codex-Review zu PR #790).
  const payload = buildOrderPayload(['calendar', 'kitchen'], ['third-party-akahu', 'third-party-solar']);
  assert.deepEqual(payload.module_order, [
    'calendar', 'meals', 'recipes', 'shopping', 'pantry',
    'third-party-akahu', 'third-party-solar',
  ]);

  // Was sichtbar war, gewinnt: eine Id, die das Blatt gerendert hat, kommt
  // nicht doppelt zurueck, auch wenn sie faelschlich mitgegeben wird.
  assert.deepEqual(
    buildOrderPayload(['calendar'], ['calendar', 'third-party-akahu']).module_order,
    ['calendar', 'third-party-akahu'],
  );
  assert.deepEqual(buildOrderPayload(['calendar']).module_order, ['calendar']);
});

test('a module the sheet has no row for keeps its saved place among its neighbours (#3781)', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => `third-party-${id}`);
  /** Drawn by section: the custom modules stand last. */
  const order = (/** @type {string[]} */ shown, /** @type {string[]} */ saved) => buildOrderPayload(shown, saved).module_order;
  assert.deepEqual(order(['tasks', a, c], ['tasks', a, b, c]), ['tasks', a, b, c], 'in between');
  assert.deepEqual(order(['tasks', b, c], ['tasks', a, b, c]), ['tasks', a, b, c], 'first');
  assert.deepEqual(order(['tasks', a], ['tasks', a, b, c]), ['tasks', a, b, c], 'two at the end');
  assert.deepEqual(order(['tasks', c], ['tasks', a, b, c]), ['tasks', a, b, c], 'two at the start');
  assert.deepEqual(order(['tasks', a, c], [a, 'tasks', b, c]), ['tasks', a, b, c], 'an old order across the sections');
  assert.deepEqual(order(['tasks', c, a], ['tasks', a, b, c]), ['tasks', c, a, b], 'after sorting it follows the one it stood behind');
});

test('die zwei Blaetter schreiben zwei disjunkte Schluesselmengen', () => {
  // Das ist die Zusicherung, die den Umzug traegt (Critique 2026-08-16): das
  // persoenliche Blatt kennt `disabled_modules` nicht mehr, und das
  // adminOnly-Blatt kennt weder Reihenfolge noch Ausblendungen. Fielen sie
  // wieder zusammen, waere die Verwechslungsfalle zurueck - und ein
  // adminOnly-Blatt, das per-user-Schluessel schreibt, ist genau der Fall, den
  // test:settings-admin-gate sucht.
  const personal = buildOrderPayload(['calendar', 'kitchen']);
  const household = buildActiveModulesPayload(['notes', 'rewards']);

  assert.deepEqual(Object.keys(personal), ['module_order']);
  assert.deepEqual(Object.keys(household), ['disabled_modules']);
  assert.equal('disabled_modules' in personal, false);
  assert.equal('module_order' in household, false);
  assert.equal('hidden_modules' in household, false);
});

test('der Haushalts-Schalter entdoppelt seine Slugs', () => {
  assert.deepEqual(buildActiveModulesPayload(['notes', 'notes', 'meals']), {
    disabled_modules: ['notes', 'meals'],
  });
  assert.deepEqual(buildActiveModulesPayload([]), { disabled_modules: [] });
});

test('buildMobileNavigationPayload normalizes aliases, duplicates, and slot count', () => {
  assert.deepEqual(
    buildMobileNavigationPayload(['recipes', 'tasks', 'meals', 'calendar', 'budget']),
    { mobile_nav_order: ['kitchen', 'tasks', 'calendar'] },
  );
});

test('die Kueche gilt als ausgeblendet, wenn kein SICHTBARES Kind mehr uebrig ist', () => {
  const child = (id, over) => ({ id, enabled: true, hidden: false, ...over });

  assert.equal(kitchenGroupHidden([child('meals'), child('recipes')]), false);
  assert.equal(kitchenGroupHidden([child('meals', { hidden: true }), child('recipes')]), false,
    'ein einzeln verstecktes Kind versteckt noch nicht die Gruppe');
  assert.equal(kitchenGroupHidden([child('meals', { hidden: true }), child('recipes', { hidden: true })]), true);

  // Ein haushaltweit abgeschaltetes Kind zaehlt nicht mit: es ist nicht
  // versteckt, es gibt es nicht. Sonst haette der Gruppenknopf einen Zustand
  // behauptet, den niemand gesetzt hat.
  assert.equal(kitchenGroupHidden([child('meals', { hidden: true }), child('recipes', { enabled: false })]), true);
  assert.equal(kitchenGroupHidden([child('meals'), child('recipes', { enabled: false })]), false);

  // Alle vier abgeschaltet: die Gruppe ist dann nicht "von mir versteckt",
  // sondern gar nicht da - der Knopf ist ohnehin gesperrt.
  assert.equal(kitchenGroupHidden([child('meals', { enabled: false }), child('recipes', { enabled: false })]), false);
  assert.equal(kitchenGroupHidden([]), false);
});

test('der Sitzungs-Teardown vergisst jeden per-Nutzer-Zustand, den die Navigation liest', async () => {
  // Zwei Abgaenge, kein geteilter Code: der bewusste Logout und der
  // Sitzungsablauf raeumten getrennt auf, und was nur in einem stand, vererbte
  // sich am geteilten Geraet an das naechste Mitglied. Geprueft wird die REGEL:
  // jeder per-Nutzer-Zustand, den `navItems()` liest, muss in der einen
  // Aufraeumfunktion vorkommen, und beide Wege muessen sie rufen.
  const source = routerSource();

  const teardown = source.slice(source.indexOf('function forgetSessionState()'));
  const body = teardown.slice(0, teardown.indexOf('\n}'));
  for (const state of ['_preferencesLoaded', '_hiddenModules', '_moduleOrder', '_mobileNavOrder', 'currentUser']) {
    assert.match(body, new RegExp(`${state}\\s*=`), `forgetSessionState() vergisst ${state} nicht`);
  }
  // `_disabledModules` gehoert ausdruecklich NICHT dazu: haushaltweit, fuer
  // jeden gleich, und der Modul-Guard laeuft vor dem Nachladen.
  assert.equal(/_disabledModules\s*=/.test(body), false,
    '_disabledModules ist haushaltweit - es zurueckzusetzen oeffnet die Route, die der Haushalt abgeschaltet hat');

  // Der Listener auf `auth:expired` steht seit #1945 in utils/router-navigate.ts
  // und ruft die Funktion, die ihm der Router mitgibt (test:session-expiry misst ihn).
  assert.match(source, /createNavigate\(routerState, \{[^}]*\bforgetSessionState\b[^}]*\}\)/,
    'der Sitzungsablauf raeumt nicht auf');
  // Seit B2 (Phase 4) registriert der Router die benannte Funktion bei public/shell/navigation.ts.
  assert.match(source, /function clearClientSession\(\) \{\s*forgetSessionState\(\)/,
    'der bewusste Logout raeumt nicht ueber dieselbe Funktion auf');
  assert.match(source, /registerNavigation\(\{[\s\S]*?\bclearSession: clearClientSession,/,
    'die Shell bekommt den Logout nicht ueber diese Funktion');
});

test('der Haushalts-Schalter nimmt sich zurueck, wenn das Speichern scheitert', async () => {
  // Die drei Faelle zogen mit dem Schalter von der Navigation auf das neue
  // Blatt und gingen beim Umzug verloren - der Fehlerpfad des einzigen Blatts,
  // das ein Modul fuer ALLE abschaltet, stand danach ungeprueft da.
  const input = { checked: true, disabled: true };
  let rerendered = false;

  await assert.rejects(
    persistHouseholdToggle(input, true, async () => { throw new Error('save failed'); }, async () => {
      rerendered = true;
    }),
    /save failed/,
  );

  assert.equal(input.checked, false, 'der Schalter blieb auf dem nicht gespeicherten Zustand stehen');
  assert.equal(input.disabled, false);
  assert.equal(rerendered, false, 'ein gescheitertes Speichern darf nicht neu rendern');
});

test('der Haushalts-Schalter rendert erst nach erfolgreichem Speichern neu', async () => {
  const input = { checked: false, disabled: true };
  const calls = [];

  await persistHouseholdToggle(input, false, async () => { calls.push('save'); }, async () => { calls.push('render'); });

  assert.deepEqual(calls, ['save', 'render']);
  assert.equal(input.checked, false);
});

test('ein gescheiterter Re-Render nimmt den gespeicherten Schalter NICHT zurueck', async () => {
  const input = { checked: true, disabled: true };

  await assert.rejects(
    persistHouseholdToggle(input, true, async () => {}, async () => { throw new Error('render failed'); }),
    /render failed/,
  );

  // Gespeichert ist gespeichert: den Schalter hier zurueckzudrehen wuerde einen
  // Zustand zeigen, den der Server nicht mehr hat.
  assert.equal(input.checked, true);
});

/**
 * The sheet of the active modules with a server that answers each save when the case says so.
 * `on` is that server: the list it has, the module of the household's own, and what fails.
 * @typedef {{ sent: string[], answer: (ok: boolean, list?: string[]) => Promise<void> }} Save
 * @typedef {{ get?: Promise<void>, patch?: Promise<void>, modules?: Promise<void>, getFails?: boolean }} Held
 * @param {import('node:test').TestContext} context
 * @param {(stage: { open: (how?: { again?: boolean }) => Promise<any>, render: (container: HTMLElement) => Promise<void>, puts: Save[], held: Held, on: any, asked: string[], IDS: string[] }) => Promise<void>} run
 */
async function withActiveModules(context, run) {
  const { render } = await import('../public/settings/pages/modules-active.ts');
  const { resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
  /** @type {{ server: string[], lamp: { id: string, name: string, enabled: boolean, status: string }, extra?: { id: string, name: string, enabled: boolean, status: string }, listFails: boolean, patchFails: boolean }} */
  const on = { server: [], lamp: { id: 'lamp', name: 'Lamp', enabled: false, status: 'disabled' }, listFails: false, patchFails: false };
  /** @type {Save[]} */
  const puts = [];
  /** Holds the next request of the kind until it is let go. @type {Held} */
  const held = {};
  const api = apiStub({
    get: async (path) => {
      if (path === '/preferences' && held.getFails) { delete held.getFails; throw new Error('no preferences'); }
      if (path === '/preferences' && held.get) {
        const [wait, then] = [held.get, [...on.server]];
        delete held.get;
        await wait;
        return { data: { disabled_modules: then } };
      }
      if (path === '/preferences') return { data: { disabled_modules: [...on.server] } };
      if (path === '/modules') return { data: on.extra ? [{ ...on.lamp }, { ...on.extra }] : [{ ...on.lamp }] };
      if (!path.startsWith('/modules?')) return { data: { webInstall: false } };
      // The list as it is when it is asked for: a late answer brings what was true then.
      const then = on.extra ? [{ ...on.lamp }, { ...on.extra }] : [{ ...on.lamp }];
      if (held.modules) { const wait = held.modules; delete held.modules; await wait; }
      if (on.listFails) throw new Error('no list');
      return { data: then };
    },
    patch: async (_path, body) => {
      const wait = held.patch; delete held.patch; await wait;
      if (on.patchFails) throw new Error('busy');
      if (on.extra && _path === `/modules/${on.extra.id}`) {
        Object.assign(on.extra, { enabled: true, status: 'enabled' }, body);
        return { data: {} };
      }
      Object.assign(on.lamp, { enabled: true, status: 'enabled' }, body);
      return { data: {} };
    },
    put: (_path, body) => new Promise((resolve, reject) => {
      const sent = /** @type {{ disabled_modules: string[] }} */ (body).disabled_modules;
      puts.push({ sent: sent.toSorted(), answer: async (ok, list = sent) => {
        if (ok) { on.server = list; resolve({ data: { disabled_modules: [...list] } }); } else reject(new Error('refused'));
        await settle();
      } });
    }),
  });
  const restore = installGlobals({ __apiStub: api.stub, CSS: { escape: String } });
  try {
    await withStage({}, async () => {
      const IDS = ['tasks', 'notes', 'contacts', 'meals'];
      const open = async ({ again = false } = {}) => {
        resetPreferencesCache();
        if (!again) { on.server = []; puts.length = 0; }
        const container = document.createElement('div');
        document.body.append(container);
        const drawn = render(container);
        if (again) {
          await settle();
          assert.equal(container.querySelector('input'), null, 'the sheet waits for what is still being saved');
          for (let i = 0; i < puts.length; i += 1) await puts[i].answer(true);
        }
        await drawn;
        const box = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (container.querySelector(`:is([data-built-in-module-toggle="${id}"], [data-kitchen-child-toggle="${id}"], [data-third-party-module-toggle="${id}"])`));
        const flip = async (/** @type {string[]} */ ...ids) => {
          for (const id of ids) {
            box(id).checked = !box(id).checked;
            box(id).dispatchEvent(/** @type {any} */ ({ type: 'change', bubbles: true }));
          }
          await settle();
        };
        /** The sheet agrees with the server: switches free, state and row alike. */
        const agrees = (/** @type {string} */ why) => {
          assert.deepEqual(IDS.filter((id) => !box(id).checked), IDS.filter((id) => on.server.includes(id)), why);
          assert.deepEqual(IDS.filter((id) => box(id).disabled), [], `${why}: nothing stays locked`);
          for (const id of ['tasks', 'notes', 'contacts']) {
            assert.equal(Boolean(container.querySelector(`[data-module-row-id="${id}"]`)?.className.includes('--disabled')), on.server.includes(id), `${why}: the row of ${id}`);
          }
        };
        return { flip, agrees, box, leave: () => container.remove() };
      };

      await run({ open, render, puts, held, on, asked: api.asked, IDS });
    });
  } finally {
    context.mock.timers.reset();
    restore();
    resetPreferencesCache();
  }
}

test('module switches are saved one after another, each with its own change; a refused one is carried by none (#3967)', (context) => withActiveModules(context, async ({ open, puts, asked, IDS }) => {
  let sheet = await open();
  await sheet.flip('tasks', 'notes', 'contacts', 'meals');
  assert.deepEqual(puts.map(({ sent }) => sent), [['tasks']], 'the others wait');
  assert.deepEqual(IDS.map((id) => sheet.box(id).disabled), [true, true, true, true], 'and are locked until it is their turn');
  await puts[0].answer(false);
  assert.deepEqual(puts[1].sent, ['notes'], 'the refused one is not carried along');
  await puts[1].answer(true);
  assert.deepEqual(['contacts', 'meals'].map((id) => [sheet.box(id).checked, sheet.box(id).disabled]), [[false, true], [false, true]], 'a waiting switch keeps what was set on it');
  await puts[2].answer(false);
  assert.deepEqual(puts[3].sent, ['meals', 'notes']);
  await puts[3].answer(true);
  sheet.agrees('refused, saved, refused, saved');
  assert.equal(asked.filter((path) => path === '/preferences').length, 3, 'loaded once, and asked for after each refusal');
  await sheet.flip('health');
  assert.deepEqual(puts[4].sent, ['health', 'meals', 'notes'], 'the next switch turns nothing on again');
  // Another device switched the contacts off: also the refused one after it shows that.
  await sheet.flip('contacts');
  await puts[4].answer(true, ['contacts', 'health', 'meals', 'notes']);
  await puts[5].answer(false);
  sheet.agrees('switched elsewhere, then refused here');
}));

test('a module of the household\'s own, and a sheet that is left and opened again, keep to what the server has (#3967)', (context) => withActiveModules(context, async ({ open, puts, on }) => {
  // A module of the household's own changes nothing of the list; without the module list the sheet is loaded again, after the last save.
  let sheet = await open();
  on.listFails = true;
  await sheet.flip('lamp', 'tasks');
  assert.deepEqual(puts.map(({ sent }) => sent), [[]]);
  await puts[0].answer(true);
  const before = sheet.box('tasks');
  assert.deepEqual([puts[1].sent, before.isConnected], [['tasks'], true], 'not loaded again while a switch is being saved');
  on.listFails = false;
  await puts[1].answer(true);
  assert.notEqual(sheet.box('tasks'), before, 'loaded again');
  sheet.agrees('after loading again');
  await sheet.flip('notes');
  assert.deepEqual(puts[2].sent, ['notes', 'tasks']);
  await puts[2].answer(true);

  // The module is switched, only the list is refused: the switch shows what the module is. Refused itself, it goes back.
  sheet = await open();
  assert.equal(sheet.box('lamp').checked, true);
  await sheet.flip('lamp');
  await puts[0].answer(false);
  assert.deepEqual([on.lamp.enabled, sheet.box('lamp').checked, sheet.box('lamp').disabled], [false, false, false]);
  on.patchFails = true;
  await sheet.flip('lamp');
  assert.deepEqual([puts.length, sheet.box('lamp').checked, sheet.box('lamp').disabled], [1, false, false]);
  // Without a connection nothing loads: the sheet stays as it stands.
  on.listFails = true;
  const standing = sheet.box('lamp');
  await sheet.flip('lamp');
  assert.deepEqual([standing.isConnected, standing.checked, standing.disabled], [true, false, false]);
  on.patchFails = false;
  await sheet.flip('lamp');
  await puts[1].answer(false);
  assert.deepEqual([standing.isConnected, standing.disabled], [true, false], 'nor when only the list was refused');
  on.listFails = false;
  puts.pop();

  // Left and opened again while two are being saved: the new sheet knows both.
  await sheet.flip('tasks', 'notes');
  puts.shift();
  sheet = await open({ again: true });
  sheet.agrees('opened again');
  await sheet.flip('contacts');
  assert.deepEqual(puts.at(-1)?.sent, ['contacts', 'notes', 'tasks']);
  await puts.at(-1)?.answer(true);
}));

test('a late or lost answer to a module switch undoes nothing (#3967)', (context) => withActiveModules(context, async ({ open, render, puts, held, on, asked }) => {
  // A save without an answer holds up neither the next one nor a sheet that is opened, not for good.
  // The server took it: the next one carries it along, and the late answer changes nothing.
  let sheet = await open();
  context.mock.timers.enable({ apis: ['setTimeout'] });
  await sheet.flip('tasks', 'notes');
  on.server = ['tasks'];
  const container = document.createElement('div');
  const drawn = render(container);
  await settle();
  context.mock.timers.tick(8000);
  await settle();
  assert.deepEqual(puts.map(({ sent }) => sent), [['tasks'], ['notes', 'tasks']]);
  assert.equal(container.querySelector('input'), null);
  await puts[1].answer(true);
  await drawn;
  assert.ok(container.querySelector('input'));
  on.server = ['tasks', 'notes'];
  const both = on.server;
  await puts[0].answer(true);
  on.server = both;
  sheet.agrees('answered late');
  await sheet.flip('contacts');
  assert.deepEqual(puts[2].sent, ['contacts', 'notes', 'tasks']);
  await puts[2].answer(true);
  // Late, but nothing came after it: its answer counts.
  await sheet.flip('meals');
  context.mock.timers.tick(8000);
  await puts[3].answer(true);
  sheet.agrees('late and alone');
  const before = asked.length;
  await sheet.flip('meals');
  await puts[4].answer(true);
  assert.deepEqual(asked.slice(before), ['PUT /preferences'], 'every save was answered: nothing to ask first');

  // The next one is refused while the first is still open; the first is answered after it.
  sheet = await open();
  await sheet.flip('tasks', 'notes');
  context.mock.timers.tick(8000);
  await settle();
  await puts[1].answer(false);
  await puts[0].answer(true);
  await sheet.flip('contacts');
  assert.deepEqual(puts[2].sent, ['contacts', 'tasks'], 'the late one is not taken back');
  await puts[2].answer(true);
  sheet.agrees('refused, then answered late');
  // The server took it, only the answer was lost.
  await sheet.flip('meals');
  on.server = ['contacts', 'meals', 'tasks'];
  await puts[3].answer(false);
  await sheet.flip('notes');
  assert.deepEqual(puts[4].sent, ['contacts', 'meals', 'notes', 'tasks'], 'nor one whose answer was lost');
  await puts[4].answer(true);
  sheet.agrees('answer lost');

  // Asking for the list takes too long, and a later switch is saved meanwhile: the old answer
  // counts for nothing, and nothing is sent with it.
  sheet = await open();
  await sheet.flip('meals');
  await puts[0].answer(false);
  let letGo = () => {};
  held.get = new Promise((resolve) => { letGo = () => resolve(); });
  await sheet.flip('tasks', 'notes');
  context.mock.timers.tick(8000);
  await settle();
  assert.deepEqual(puts[1].sent, ['notes']);
  await puts[1].answer(true);
  letGo();
  await settle();
  assert.equal(puts.length, 2, 'nothing is sent with a list that is out of date');
  sheet.agrees('asked too long');
  await sheet.flip('contacts');
  assert.deepEqual(puts[2].sent, ['contacts', 'notes']);
  await puts[2].answer(true);

  // The same for a module of the household's own: it is switched, the list stays with the later one.
  sheet = await open();
  held.patch = new Promise((resolve) => { letGo = () => resolve(); });
  await sheet.flip('lamp', 'tasks');
  context.mock.timers.tick(8000);
  await settle();
  assert.deepEqual(puts.map(({ sent }) => sent), [['tasks']]);
  letGo();
  await settle();
  assert.equal(puts.length, 1, 'no list is sent beside the later one');
  await puts[0].answer(true);
  sheet.agrees('own module switched late');
  assert.equal(sheet.box('lamp').checked, on.lamp.enabled);
}));

// Three ways the sheet can show a switch that the server no longer has (#4108).
test('a late module list, a repaired module, and a failed question leave the switches as the server has them (#4108)', (context) => withActiveModules(context, async ({ open, puts, held, on }) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  // The lamp is switched on and its list is late; the bell is switched off meanwhile.
  on.extra = { id: 'bell', name: 'Bell', enabled: true, status: 'enabled' };
  let sheet = await open();
  let letGo = () => {};
  held.modules = new Promise((resolve) => { letGo = () => resolve(); });
  await sheet.flip('lamp');
  await puts[0].answer(true);
  assert.equal(held.modules, undefined, 'the list of the first switch is waiting');
  context.mock.timers.tick(8000);
  await settle();
  await sheet.flip('bell');
  await puts[1].answer(true);
  assert.deepEqual([on.extra.enabled, sheet.box('bell').checked], [false, false]);
  letGo();
  await settle();
  assert.deepEqual(['lamp', 'bell'].map((id) => [sheet.box(id).checked, sheet.box(id).disabled]), [[true, false], [false, false]], 'the older list is not drawn over the newer one');

  // The files of the bell are repaired while the sheet is open, and the lamp is switched.
  on.extra = { id: 'bell', name: 'Bell', enabled: false, status: 'error' };
  sheet = await open();
  assert.deepEqual([sheet.box('bell').checked, sheet.box('bell').disabled], [false, true], 'an error locks the switch');
  on.extra = { id: 'bell', name: 'Bell', enabled: true, status: 'enabled' };
  await sheet.flip('lamp');
  await puts[0].answer(true);
  assert.deepEqual([sheet.box('bell').checked, sheet.box('bell').disabled], [true, false], 'the repaired module is drawn');
  delete on.extra;

  // The question for the list fails, and the first save is answered after it.
  sheet = await open();
  await sheet.flip('tasks');
  context.mock.timers.tick(8000);
  held.getFails = true;
  await sheet.flip('notes');
  await settle();
  await puts[0].answer(true);
  sheet.agrees('the late answer still counts');

  // The other order: the first save succeeds while the second question is still pending.
  sheet = await open();
  /** @type {(error?: unknown) => void} */
  let rejectGet = () => {};
  held.get = new Promise((_resolve, reject) => { rejectGet = reject; });
  await sheet.flip('tasks', 'notes');
  context.mock.timers.tick(8000);
  await settle();
  assert.equal(held.get, undefined);
  await puts[0].answer(true);
  rejectGet(new Error('no preferences'));
  await settle();
  assert.equal(puts.length, 1);
  sheet.agrees('the first save already answered');

  // Two custom modules: the second list arrives while the first is still saving.
  // When the first list arrives late, the first switch is released from the drawn list.
  on.lamp = { ...on.lamp, enabled: false, status: 'disabled' };
  on.extra = { id: 'bell', name: 'Bell', enabled: false, status: 'disabled' };
  sheet = await open();
  held.modules = new Promise((resolve) => { letGo = () => resolve(); });
  await sheet.flip('lamp');
  await puts[0].answer(true);
  assert.equal(held.modules, undefined, 'the first list request is waiting');
  context.mock.timers.tick(8000);
  await settle();
  await sheet.flip('bell');
  await puts[1].answer(true);
  assert.equal(sheet.box('lamp').disabled, true, 'the second list skipped the first switch while saving');
  letGo();
  await settle();
  assert.deepEqual(
    [sheet.box('lamp').checked, sheet.box('lamp').disabled, sheet.box('bell').checked, sheet.box('bell').disabled],
    [true, false, true, false],
    'the first custom switch is released from the newer list',
  );
  delete on.extra;
}));

test('a late answer for a sheet that is gone changes nothing on the one that is open (#4108)', (context) => withActiveModules(context, async ({ open, puts, held, on }) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  // The save of the first sheet is answered after the second one was drawn: that one does not
  // know it, so its next save asks for the list first.
  const left = await open();
  await left.flip('tasks');
  context.mock.timers.tick(8000);
  await settle();
  left.leave();
  let [late] = puts;
  let sheet = await open();
  assert.equal(sheet.box('tasks').checked, true, 'not saved yet when the sheet was opened');
  await late.answer(true);
  await sheet.flip('notes');
  assert.deepEqual(puts[0].sent, ['notes', 'tasks'], 'the earlier switch is not undone');
  await puts[0].answer(true);
  sheet.agrees('opened again before the late answer');

  // The list for the first sheet is asked for last and comes first. The second one draws its own.
  on.extra = { id: 'bell', name: 'Bell', enabled: false, status: 'disabled' };
  const gone = await open();
  await gone.flip('lamp');
  context.mock.timers.tick(8000);
  await settle();
  gone.leave();
  [late] = puts;
  sheet = await open();
  let letGo = () => {};
  held.modules = new Promise((resolve) => { letGo = () => resolve(); });
  await sheet.flip('bell');
  await puts[0].answer(true);
  assert.equal(held.modules, undefined, 'the list of the open sheet is waiting');
  await late.answer(true);
  letGo();
  await settle();
  assert.deepEqual(['lamp', 'bell'].map((id) => [sheet.box(id).checked, sheet.box(id).disabled]), [[true, false], [true, false]], 'the open sheet shows what the server has');
  delete on.extra;
}));

test('all locales contain the settings IA translation foundation', async () => {
  const localesDirectory = new URL('../public/locales/', import.meta.url);
  const localeFiles = (await readdir(localesDirectory)).filter((file) => file.endsWith('.json'));

  for (const file of localeFiles) {
    const locale = JSON.parse(await readFile(new URL(file, localesDirectory), 'utf8'));
    for (const key of settingsTranslationKeys) {
      const translation = getTranslation(locale, key);
      assert.equal(typeof translation, 'string', `${file}: ${key}`);
      assert.notEqual(translation.trim(), '', `${file}: ${key}`);
    }
  }
});

/*
 * KOPFREGEL MOBIL (2026-09-26, Critique A7 P1 + A8). Die Einstellungen hatten
 * mobil drei Ebenen (vier Bereichszeilen, eine Bereichsseite mit 88px-Zeilen,
 * das Blatt), keinen geteilten Kopf, keine Suche und einen Rueckweg, der als
 * Textlink im Inhalt mit wegscrollte. Die drei Zusagen halten seit R1 3a
 * test-settings-shell-browser.js (Kopf, Suche) und test-settings-ways-browser.js
 * (eine Liste).
 */

/**
 * KEIN GRUENES „AKTIVIERT" NEBEN EINEM SCHALTER (Critique 2026-09-26, A7 P2).
 * Auf `Aktive Module` standen vierzehn gruene Badges neben vierzehn gehakten
 * Kaestchen - dieselbe Aussage zweimal, und die eine abweichende Zeile ging
 * darin unter. Das Statuswort steht nur noch fuer die Abweichung (aus,
 * Fehler, nicht im Menue). Geprueft an beiden Blaettern, die das Wort bauen,
 * und am Stylesheet: eine Regel fuer den Normalzustand waere die Einladung,
 * ihn wieder zu beschriften.
 */
test('Modulzeilen beschriften nur die Abweichung, nicht den Normalzustand', () => {
  for (const page of ['settings-modules-active', 'settings-modules-navigation']) {
    const row = first(page, '.settings-module-row').el;
    assert.ok(row, 'Vorbedingung: die Zeilen stehen');
    assert.deepEqual([...master(page).root.querySelectorAll('.settings-module-status')].map((el) => el.textContent.trim()), [], `${page}: alles eingeschaltet, kein Wort`);
  }
  // Das Wort fuer die Abweichung selbst: test-settings-module-lists-browser.js.
});

/**
 * EIN WERT AUS DREI IST DAS SEGMENT DER SHELL (Komponenten-Kanon 2026-09-26,
 * DESIGN.md "Segmented Controls"). Theme und Wochenstart waren drei getrennte
 * Rahmenknoepfe (`.theme-toggle`) ohne Well, mit aria-pressed statt einer
 * Auswahl - die Pille war kein Zustand in einer Leiste. Beide nehmen jetzt
 * `.segmented` (panel.css) als radiogroup mit der geteilten Verhaltensschicht
 * (Pfeiltasten, Roving-Tabindex, aria-checked), und die eigene Optik ist weg.
 */
test('Der Wochenstart ist das Segment der Shell, kein eigener Umschalter', () => {
  // Pfeiltasten und Auswahl: test-settings-module-sheets-browser.js.
  const { el } = first('settings-module-calendar', '#week-start-toggle');
  assert.ok(el.classList.contains('segmented'), nameOf(el));
  assert.equal(el.getAttribute('role'), 'radiogroup');
  const items = [...el.querySelectorAll('button')];
  assert.ok(items.length >= 2);
  for (const item of items) assert.ok(item.classList.contains('segmented__item') && item.getAttribute('role') === 'radio', nameOf(item));
});

// ── Re-Critique 2026-09-27 (R8, H12): ein Speichermodell auf der Belohnungs-Seite ──


// Das eine Zahlfeld je Blatt (Punkte, Nachfrist) speichert beim Verlassen und mit Enter, ohne
// eigenen Knopf: test:settings-module-sheets-browser, "... has no save button ..." (H12, #1027).

// ── #1516: Die Standard-Erinnerungsliste ohne freigegebene Liste und bei gescheiterter Abfrage ──

/** Gerade genug `document` fuer Blaetter, die ihr Markup als Text zeichnen; lit-html laeuft darauf nicht. */
function fakeDocument() {
  const createElement = (tag) => {
    const listeners = {};
    const attrs = new Map();
    return {
      tagName: tag.toUpperCase(), className: '', textContent: '', type: '', disabled: false, children: [],
      appendChild(child) { this.children.push(child); return child; },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
      async click() { for (const fn of listeners.click ?? []) await fn({ type: 'click' }); },
      focus() {},
    };
  };
  return { createElement, documentElement: { classList: { toggle() {}, remove() {} }, hasAttribute: () => false } };
}

test('Standard-Erinnerungsliste: die Freigabestelle sehen nur Admins, und der Hinweis sagt, wer freigibt (#1516)', async () => {
  const admin = { role: 'admin' };
  const member = { role: 'member' };
  const sheet = findSettingsLeaf('/settings/modules/tasks', admin);
  assert.ok(settingsSheetSections(sheet, admin).some((section) => section.id === 'sync-reminders'),
    'die Freigabestelle ist ein sichtbarer Abschnitt im Aufgabenblatt des Admins');
  assert.ok(!settingsSheetSections(sheet, member).some((section) => section.id === 'sync-reminders'),
    'fuer Mitglieder gibt es sie nicht - ein Link dorthin liefe ins Leere');

  for (const code of ['de', 'en']) {
    const locale = JSON.parse(await readFile(new URL(`../public/locales/${code}.json`, import.meta.url), 'utf8'));
    const rendered = `${locale.settings.tasksDefaultsDescription} ${locale.settings.tasksDefaultTargetEmpty}`;
    assert.match(rendered, /CalDAV/, `${code}: sagt nicht, was eine Erinnerungsliste ist: ${rendered}`);
    assert.match(rendered, /\badmin/i, `${code}: sagt nicht, wer sie freigibt: ${rendered}`);
  }
});

test('Aufgaben-Standardwerte: neue Aufgabe belegt Sichtbarkeit und Sperre aus den Einstellungen vor (#2125)', async () => {
  globalThis.HTMLElement    ??= class {};
  globalThis.customElements ??= { define() {}, get() {} };
  const { __test: tasks } = await import('../public/pages/tasks/index.ts');
  const prevVisibility = tasks.state.defaultVisibility;
  const prevLocked    = tasks.state.defaultLocked;
  try {
    // Neue Aufgabe: gespeicherte Einstellungen vorbelegen.
    tasks.state.defaultVisibility = 'private';
    tasks.state.defaultLocked     = true;
    const htmlNew = markupOf(tasks.renderModalContent({ task: null, users: [], reminder: null }));
    assert.match(htmlNew, /value="private"\s+selected/, 'neue Aufgabe: gespeicherte Sichtbarkeit "private" ist nicht vorbelegt');
    assert.match(htmlNew, /id="task-locked"[^>]*checked/, 'neue Aufgabe: gespeicherter Sperr-Wert ist nicht angehakt');

    // Bestehende Aufgabe: eigener Wert der Aufgabe, nicht die Einstellung.
    const task = { id: 1, title: 'T', visibility: 'assignees', locked: 0 };
    const htmlEdit = markupOf(tasks.renderModalContent({ task: /** @type {any} */ (task), users: [], reminder: null }));
    assert.match(htmlEdit, /value="assignees"\s+selected/, 'bearbeitete Aufgabe: Sichtbarkeit aus der Aufgabe, nicht aus der Einstellung');
    assert.doesNotMatch(htmlEdit, /id="task-locked"[^>]*checked/, 'bearbeitete Aufgabe: locked=0 darf kein checked setzen');
  } finally {
    tasks.state.defaultVisibility = prevVisibility;
    tasks.state.defaultLocked     = prevLocked;
  }
});

/* ==========================================================================
 * R10 (Re-Critique 2026-09-27): JE MODUL EIN BLATT, ALTE ADRESSEN LEBEN WEITER,
 * LISTE + DETAIL AM DESKTOP.
 *
 * Der Stand VOR dem Umbau steht hier als Ledger, nicht als Import: die alte
 * Registry gibt es nicht mehr, und ihre Pfade und Optionen sind genau das, was
 * Lesezeichen, gespeicherte Ziele, App-Links und die Suche von gestern kennen.
 * Das Ledger schrumpft nie - eine Adresse, die einmal galt, gilt weiter.
 * ======================================================================== */

const PRE_R10_LEAVES = Object.freeze({
  '/settings/personal/account': { id: 'personal-account', adminOnly: false, labelKey: 'settings.pageAccount', options: ['settings.displayNameLabel', 'settings.colorLabel', 'settings.contactDetailsLegend', 'settings.changePassword', 'settings.twoFactorTitle', 'settings.otherSessionsTitle', 'settings.oidcLinkTitle'] },
  '/settings/personal/appearance': { id: 'personal-appearance', adminOnly: false, labelKey: 'settings.pageAppearance', options: ['settings.sectionDesign', 'settings.largeTextLabel', 'settings.wallModeLabel', 'settings.screensaverIdleLabel', 'settings.screensaverClockLabel', 'settings.screensaverCoverLabel', 'settings.localeLabel', 'settings.dataLanguageLabel', 'settings.regionLabel', 'settings.currencyLabel', 'settings.timezoneLabel', 'settings.dateFormatLabel', 'settings.timeFormatLabel'] },
  '/settings/personal/device': { id: 'personal-device', adminOnly: false, labelKey: 'settings.pageDevice', options: ['settings.pwaInstallTitle'] },
  '/settings/personal/notifications': { id: 'personal-notifications', adminOnly: false, labelKey: 'settings.pageNotifications', options: ['settings.pushToggleTitle', 'settings.notificationChannelsTitle'] },
  '/settings/personal/calendar': { id: 'personal-calendar', adminOnly: false, labelKey: 'settings.pageCalendarDefaults', options: ['settings.calendarAssignMeLabel', 'settings.calendarDefaultTargetLabel', 'settings.calendarDefaultRemindersLabel'] },
  '/settings/personal/tasks': { id: 'personal-tasks', adminOnly: false, labelKey: 'settings.pageTaskDefaults', options: ['settings.tasksDefaultTargetLabel'] },
  '/settings/personal/health': { id: 'personal-health', adminOnly: false, labelKey: 'settings.pageHealthPersonal', options: ['settings.healthCyclePersonalLabel', 'settings.healthPreventionNotifyCaregiversLabel', 'settings.healthVisibilityTitle'] },
  '/settings/personal/weather': { id: 'personal-weather', adminOnly: false, labelKey: 'settings.pageWeather', options: ['settings.personalWeatherTitle', 'settings.weatherAutoLocateLabel'] },
  '/settings/personal/navigation': { id: 'modules-navigation', adminOnly: false, labelKey: 'settings.pageNavigation', options: ['settings.desktopNavigationTitle', 'settings.mobileNavigationTitle'] },
  '/settings/personal/feeds': { id: 'personal-feeds', adminOnly: false, labelKey: 'settings.pageFeeds', options: ['settings.feedExportTitle', 'settings.feedExportShowAssignees', 'settings.inventoryFeedTitle', 'settings.cycleFeedTitle', 'settings.scheduleFeedTitle', 'settings.wasteFeedTitle'] },
  '/settings/personal/calendar-subscriptions': { id: 'personal-calendar-subscriptions', adminOnly: false, labelKey: 'settings.pageCalendarSubscriptions', options: ['settings.ics.title', 'settings.calendarImport.title'] },
  '/settings/modules/active': { id: 'modules-active', adminOnly: true, labelKey: 'settings.pageActiveModules', options: ['settings.activeModulesTitle'] },
  '/settings/modules/kitchen': { id: 'modules-kitchen', adminOnly: true, labelKey: 'settings.pageKitchen', options: ['settings.mealTypesLabel', 'settings.mealTypeNamesLabel', 'settings.recipeProvidersTitle'] },
  '/settings/modules/calendar': { id: 'modules-calendar', adminOnly: true, labelKey: 'settings.pageCalendarModule', options: ['settings.calendarDurationTitle', 'settings.weekStartTitle', 'settings.holidayPublicLabel', 'settings.holidaySchoolLabel'] },
  '/settings/modules/options': { id: 'modules-options', adminOnly: true, labelKey: 'settings.pageModuleOptions', options: ['settings.budgetModePersonalLabel', 'settings.healthCycleEnableLabel', 'settings.housekeepingPaymentTasksLabel', 'settings.tasksSubtasksExpandedLabel', 'settings.scheduleTemplatesTitle'] },
  '/settings/modules/rewards': { id: 'modules-rewards', adminOnly: true, labelKey: 'settings.pageRewardsModule', options: ['settings.rewardsEnableLabel', 'settings.rewardsApprovalLabel', 'settings.rewardsDefaultPointsLabel'] },
  '/settings/modules/health': { id: 'modules-health', adminOnly: true, labelKey: 'settings.pageHealthModule', options: ['settings.healthPreventionTypesTitle'] },
  '/settings/modules/countdowns': { id: 'modules-countdowns', adminOnly: true, labelKey: 'settings.pageCountdownsModule', options: ['settings.countdownGraceDaysTitle'] },
  '/settings/sync/calendar': { id: 'sync-calendar', adminOnly: true, labelKey: 'settings.pageSyncCalendar', options: ['settings.caldavTitle', 'settings.moreProviders', 'settings.sync.backfillTitle'] },
  '/settings/sync/contacts': { id: 'sync-contacts', adminOnly: true, labelKey: 'settings.pageSyncContacts', options: ['settings.cardavTitle'] },
  '/settings/sync/reminders': { id: 'sync-reminders', adminOnly: true, labelKey: 'settings.pageSyncReminders', options: ['settings.caldavSyncReminders'] },
  '/settings/sync/storage': { id: 'documents-storage', adminOnly: true, labelKey: 'settings.pageDocumentStorage', options: ['settings.documentStorageWebdavTitle', 'settings.documentStorageGoogleDriveTitle'] },
  '/settings/sync/dms': { id: 'documents-dms', adminOnly: true, labelKey: 'settings.pageDocumentDms', options: ['settings.dmsTitle'] },
  '/settings/admin/family': { id: 'admin-family', adminOnly: true, labelKey: 'settings.pageFamilyRoles', options: ['settings.sectionFamily', 'settings.invites.title', 'settings.twoFactorTitle'] },
  '/settings/admin/permissions': { id: 'admin-permissions', adminOnly: true, labelKey: 'settings.pagePermissions', options: ['settings.permCapabilitiesHeading'] },
  '/settings/admin/weather': { id: 'admin-weather', adminOnly: true, labelKey: 'settings.pageHouseholdWeather', options: ['settings.weatherTitle'] },
  '/settings/admin/displays': { id: 'admin-displays', adminOnly: true, labelKey: 'settings.pageDisplays', options: ['settings.displayPairingCodeLabel', 'settings.displayScreensaverLabel'] },
  '/settings/admin/api': { id: 'admin-api', adminOnly: true, labelKey: 'settings.pageApiAccess', options: ['settings.apiTokensTitle'] },
  '/settings/admin/backup': { id: 'admin-backup', adminOnly: true, labelKey: 'settings.pageBackupRestore', options: ['settings.backupDownloadTitle', 'settings.backupRestoreTitle', 'settings.backupSchedulerTitle', 'settings.backupWebdavEnabled'] },
  '/settings/admin/email': { id: 'admin-email', adminOnly: true, labelKey: 'settings.pageEmail', options: ['email.host'] },
  '/settings/admin/immich': { id: 'admin-immich', adminOnly: true, labelKey: 'settings.pageImmich', options: ['settings.immichServerUrl'] },
  '/settings/admin/system': { id: 'admin-system', adminOnly: true, labelKey: 'settings.pageSystem', options: ['settings.appNameLabel', 'settings.systemVersionLabel', 'settings.diagnosticsTitle'] },
});

/** Alias-Pfade aelterer Umbauten, die vor R10 schon umleiteten -> Abschnitt heute. */
const PRE_R10_ALIASES = Object.freeze({
  '/settings/documents/storage': 'documents-storage',
  '/settings/documents/dms': 'documents-dms',
  '/settings/modules/navigation': 'modules-navigation',
  '/settings/modules/dashboard': 'admin-weather',
  '/settings/modules/budget': 'options-budget',
  '/settings/modules/housekeeping': 'options-housekeeping',
});

/**
 * Optionen, die es bewusst nicht mehr gibt - mit dem Ort, der sie heute
 * traegt. Nur ein Eintrag: der zweite An/Aus-Schalter fuer Belohnungen (A7
 * P1-3). An und aus geht ein Modul nur in Aktive Module.
 */
const RETIRED_OPTIONS = Object.freeze({
  'settings.rewardsEnableLabel': 'modules-active',
});

/** Der Abschnitt, in dem ein altes Blatt heute steht (modules-options: einer je Teil). */
function sectionsOfOldLeaf(oldId) {
  if (oldId === 'modules-options') return SETTINGS_SECTIONS.filter((s) => String(s.loader).includes('modules-options.ts'));
  // Feed-Abos: seit R14 ein Feed je Modulblatt, dieselbe Datei (A7 P2-3).
  if (oldId === 'personal-feeds') return SETTINGS_SECTIONS.filter((s) => String(s.loader).includes('personal-feeds.ts'));
  // Darstellung: seit R19 stehen Wand-Modus und Bildschirmschoner im Blatt
  // "Dieses Geraet" (Abschnitt device-display), dieselbe Datei.
  if (oldId === 'personal-appearance') return SETTINGS_SECTIONS.filter((s) => String(s.loader).includes('personal-appearance.ts'));
  return SETTINGS_SECTIONS.filter((s) => s.id === oldId);
}

/** Zerlegt die Umleitung eines Alt-Pfads in Blatt und Abschnitt. */
function landing(path, search = '') {
  const url = new URL(movedSettingsUrl(path, search) ?? path, 'http://x');
  const sheet = SETTINGS_LEAVES.find((leaf) => leaf.path === url.pathname) ?? null;
  return { sheet, section: url.searchParams.get('section'), params: url.searchParams };
}

test('S2: jede Adresse von vor R10 landet auf einem existierenden Blatt samt Abschnitt', () => {
  const paths = [...Object.keys(PRE_R10_LEAVES), ...Object.keys(PRE_R10_ALIASES)];
  assert.ok(paths.length >= 38, `nur ${paths.length} Alt-Adressen - liest der Test das Ledger noch?`);
  const routed = new Set([...SETTINGS_LEAVES.map((leaf) => leaf.path), ...RENAMED_SETTINGS_SOURCE_PATHS]);
  for (const path of paths) {
    // Der Router kennt die Adresse, sonst matcht ein Lesezeichen gar nichts.
    assert.ok(routed.has(path), `${path}: keine Route - ein Lesezeichen laeuft ins Leere`);
    const { sheet, section } = landing(path);
    assert.ok(sheet, `${path}: landet auf keinem Blatt`);
    assert.equal(findSettingsLeaf(path, admin)?.id, sheet.id, `${path}: findSettingsLeaf und Umleitung sind sich uneins`);
    const expected = PRE_R10_LEAVES[path]
      ? sectionsOfOldLeaf(PRE_R10_LEAVES[path].id).map((entry) => entry.id)
      : [PRE_R10_ALIASES[path]];
    const sheetSections = settingsSheetSections(sheet, admin).map((entry) => entry.id);
    if (section) {
      assert.ok(sheetSections.includes(section), `${path}: Abschnitt ${section} steht nicht im Blatt ${sheet.id}`);
      assert.ok(expected.includes(section), `${path}: springt an ${section}, erwartet ${expected.join('|')}`);
    } else {
      // Unverschoben: das Blatt traegt den Abschnitt des alten Blatts selbst.
      assert.ok(expected.some((id) => sheetSections.includes(id)), `${path}: ${sheet.id} traegt ${expected.join('|')} nicht`);
    }
  }
});

test('S2: Mitglieder landen an ihren Abschnitten, Admin-Adressen bleiben zu', () => {
  for (const [path, old] of Object.entries(PRE_R10_LEAVES)) {
    const sheet = findSettingsLeaf(path, member);
    if (old.adminOnly) {
      // Ein Blatt darf es fuer das Mitglied geben (Kalender), der alte
      // Admin-Abschnitt darin aber nicht.
      const visible = sheet ? settingsSheetSections(sheet, member).map((entry) => entry.id) : [];
      for (const section of sectionsOfOldLeaf(old.id)) {
        assert.equal(visible.includes(section.id), false, `${path}: ${section.id} ist fuer Mitglieder sichtbar`);
      }
    } else {
      assert.ok(sheet, `${path}: fuer Mitglieder verschwunden`);
      assert.ok(settingsSheetSections(sheet, member).some((entry) => entry.id === old.id), `${path}: ${old.id} fehlt im Blatt`);
    }
  }
});

test('S2: der Controller leitet Alt-Adressen samt Abschnitt und Parametern um', async () => {
  // Am Programm statt an der Schreibweise: der Controller fuehrt die Adresse
  // samt Parametern ueber movedSettingsUrl weiter.
  assert.deepEqual((await runSettingsController('/settings/sync/calendar', '?sync_ok=google')).replaced,
    ['/settings/modules/calendar-sync?section=sync-calendar&sync_ok=google']);
  // Parameter reisen mit, ein alter `?section=` nicht doppelt.
  const { sheet, section, params } = landing('/settings/sync/calendar', 'sync_ok=google&section=alt');
  assert.equal(sheet?.id, 'module-calendar-sync');
  assert.equal(section, 'sync-calendar');
  assert.equal(params.get('sync_ok'), 'google');
  assert.equal(params.getAll('section').length, 1);
  // Die Blaetter selbst verlinken intern auf die neuen Orte, nicht ueber die Umleitung.
  const stale = [];
  for (const file of appSources({ dirs: ['settings/pages'] })) {
    const text = await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
    for (const path of RENAMED_SETTINGS_SOURCE_PATHS) {
      if (text.includes(`'${path}'`) || text.includes(`"${path}"`)) stale.push(`${file}: ${path}`);
    }
  }
  assert.deepEqual(stale, []);
});

test('S2: kein Link in App, Server oder Uebersetzung zeigt auf eine Adresse von vor R10', async () => {
  // Die Umleitung ist das Netz fuer Lesezeichen - eigene Links (Dokumente ->
  // Speicher, Drive-OAuth-Ruecksprung, Hinweis im Zyklus) fuehren direkt ans
  // neue Blatt, sonst landet jeder Klick ueber einen replaceState-Umweg und
  // ein spaeteres Aufraeumen der Umleitung braeche sie still.
  const moved = new Set(RENAMED_SETTINGS_SOURCE_PATHS);
  const current = new Set(SETTINGS_LEAVES.map((leaf) => leaf.path));
  const roots = ['../public/', '../server/'];
  const skip = /\/(vendor|node_modules)\/|\/public\/settings\/registry\.ts$|\/public\/sw\.js$/;
  const withoutComments = (text) => text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const stale = [];
  const unknown = [];
  let scanned = 0;
  async function walk(url) {
    for (const entry of await readdir(url, { withFileTypes: true })) {
      const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, url);
      if (skip.test(child.pathname)) continue;
      if (entry.isDirectory()) { await walk(child); continue; }
      // .ts too: phase 2 puts server code in TypeScript (server/authorize/, server/table-owners.ts).
      if (!/\.(js|ts|json|html)$/.test(entry.name)) continue;
      let text = await readFile(child, 'utf8');
      if (/\.(js|ts)$/.test(entry.name)) text = withoutComments(text);
      scanned += 1;
      // A module path (`/settings/shell/index.ts`) is an import, not a link.
      for (const [path] of text.matchAll(/\/settings\/[a-z]+\/[a-z-]+(?![a-z-]|\.(?:js|ts)\b)/g)) {
        const where = child.pathname.replace(/^.*\/(public|server)\//, '$1/');
        if (moved.has(path)) stale.push(`${where}: ${path}`);
        else if (!current.has(path)) unknown.push(`${where}: ${path}`);
      }
    }
  }
  for (const root of roots) await walk(new URL(root, import.meta.url));
  assert.ok(scanned > 300, `nur ${scanned} Dateien gelesen - der Scan ist blind`);
  assert.deepEqual(stale, [], 'direkt auf das neue Blatt verlinken (movedSettingsUrl nennt das Ziel)');
  assert.deepEqual(unknown, [], 'Link auf ein Blatt, das es nicht gibt');
});

test('S2: die Suche findet jede Option und jedes Blatt von vor R10', async () => {
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  const translate = (key) => key.split('.').reduce((value, segment) => value?.[segment], de) ?? key;
  let seen = 0;
  for (const old of Object.values(PRE_R10_LEAVES)) {
    const homes = sectionsOfOldLeaf(old.id).map((entry) => entry.id);
    for (const key of old.options) {
      if (RETIRED_OPTIONS[key]) continue;
      seen += 1;
      const hits = searchSettings(translate(key), { user: admin, translate }).options;
      assert.ok(hits.some((hit) => hit.key === key && homes.includes(hit.section.id)),
        `"${translate(key)}" (${key}) findet ${old.id} nicht mehr`);
    }
    // Der NAME des frueheren Blatts findet seinen Ort: als Blatt oder als
    // Abschnitt ("Feed-Abos" -> Kalender, Abschnitt Feed-Abos).
    const name = translate(old.labelKey);
    const result = searchSettings(name, { user: admin, translate });
    const sheets = new Set(homes.map((id) => {
      const home = SETTINGS_SECTIONS.find((entry) => entry.id === id);
      assert.ok(home, id);
      return home.sheetId;
    }));
    const found = result.leaves.some((leaf) => sheets.has(leaf.id))
      || result.sections.some((hit) => homes.includes(hit.section.id))
      || (old.id === 'modules-options' && result.options.length > 0);
    assert.ok(found || old.id === 'modules-options', `Blattname "${name}" (${old.id}) findet nichts mehr`);
  }
  assert.ok(seen >= 70, `nur ${seen} Optionen geprueft - liest der Test das Ledger noch?`);
  // Die ausgemusterte Option ist wirklich weg - und ihr Ort ist findbar.
  for (const [key, home] of Object.entries(RETIRED_OPTIONS)) {
    assert.equal(SETTINGS_SECTIONS.some((section) => (section.options ?? [])
      .some((entry) => (typeof entry === 'string' ? entry : entry.key) === key)), false, `${key} steht wieder im Index`);
    assert.ok(searchSettings(translate('settings.pageActiveModules'), { user: admin, translate })
      .leaves.some((leaf) => leaf.id === home));
  }
  // Ein Abschnitt-Treffer springt an seinen Abschnitt.
  const feeds = searchSettings(translate('settings.pageFeeds'), { user: admin, translate }).sections
    .find((hit) => hit.section.id === 'personal-feeds');
  assert.equal(settingsSectionUrl(feeds.leaf, feeds.section.id), '/settings/modules/calendar?section=personal-feeds');
});

// Codex P2 zu R10: ein Suchtreffer von vor R10
// (`/settings/modules/rewards?option=settings.rewardsEnableLabel`) landete auf
// dem Belohnungen-Blatt ohne die Option - das Blatt lebt weiter, nur der
// Schalter nicht. Die Adresse fuehrt an den Ort, der ihn heute traegt.
test('S2: eine ausgemusterte Option fuehrt von jedem alten Blatt an ihren heutigen Ort', () => {
  const oldHomes = Object.entries(PRE_R10_LEAVES).filter(([, old]) => old.options.some((key) => RETIRED_OPTIONS[key]));
  assert.ok(oldHomes.length > 0, 'das Ledger kennt das Blatt der ausgemusterten Option nicht mehr');
  for (const [key, home] of Object.entries(RETIRED_OPTIONS)) {
    for (const path of [...oldHomes.map(([oldPath]) => oldPath), '/settings/modules/options']) {
      const { sheet, section, params } = landing(path, `option=${key}`);
      assert.equal(sheet?.id, home, `${path}?option=${key}: landet auf ${sheet?.id}, erwartet ${home}`);
      assert.ok(settingsSheetSections(sheet, admin).some((entry) => entry.id === section), `${path}: Abschnitt ${section} fehlt im Blatt`);
      assert.equal(params.get('option'), null, 'die Option, die es nicht mehr gibt, faellt aus der Adresse');
    }
  }
  // Gegenprobe: eine lebende Option auf ihrem lebenden Blatt bleibt, wo sie ist.
  assert.equal(movedSettingsUrl('/settings/modules/rewards', 'option=settings.rewardsApprovalLabel'), null);
  assert.equal(movedSettingsUrl('/settings/modules/rewards'), null);
});

// Ein Blatt, dessen Bereich die Rolle nicht sieht, haette keinen Rueckweg. Der
// Rahmen faengt das ab (settings/shell/index.ts, Meldung und Liste statt Blatt),
// aber keine Adresse kommt dorthin: die Registry gibt so ein Blatt nicht heraus.
test('jedes Blatt, das eine Rolle oeffnen darf, liegt in einem Bereich, den sie sieht', () => {
  for (const user of [admin, member]) {
    const domains = new Set(filterSettingsDomains(user).map((domain) => domain.id));
    const open = SETTINGS_LEAVES.filter((leaf) => findSettingsLeaf(leaf.path, user));
    assert.ok(open.length > 5, `${user.role}: es gibt Blaetter`);
    assert.deepEqual(open.filter((leaf) => !domains.has(leaf.domainId)).map((leaf) => leaf.path), [], user.role);
  }
  // Die Gegenseite: Blaetter in einem Bereich, den das Mitglied nicht sieht, gibt es.
  const hidden = SETTINGS_LEAVES.filter((leaf) => !filterSettingsDomains(member).some((domain) => domain.id === leaf.domainId));
  assert.ok(hidden.length > 0);
  assert.ok(hidden.every((leaf) => findSettingsLeaf(leaf.path, member) === null));
});

/**
 * Faehrt den Settings-Controller (pages/settings/index.ts) als Programm fuer eine
 * Adresse, die umleitet: was landet per replaceState in der Adresse, was
 * bekommt der Router. Die Globals gehen danach zurueck; `update` misst die
 * Soft-Navigation auf dieselbe Adresse.
 */
async function runSettingsController(pathname, search, { soft = false } = {}) {
  const { render, update } = await import('/pages/settings/index.ts');
  const prev = { window: globalThis.window, history: globalThis.history, sessionStorage: globalThis.sessionStorage };
  const replaced = [];
  const navigated = [];
  globalThis.window = {
    location: { pathname, search },
    // What the router receives: the address and the pushState flag (shell/navigation.ts).
    yuvomi: { navigate: (path, pushState) => navigated.push([path, pushState]) },
  };
  globalThis.history = { replaceState: (_state, _title, url) => replaced.push(url) };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const container = { isConnected: true, replaceChildren() {}, insertAdjacentHTML() {}, querySelector: () => null };
  try {
    await render(container, { user: admin });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const softResult = soft ? await update({ user: admin, path: pathname, query: new URLSearchParams(search) }) : undefined;
    return { replaced, navigated, softResult };
  } finally {
    globalThis.window = prev.window;
    globalThis.history = prev.history;
    globalThis.sessionStorage = prev.sessionStorage;
  }
}

test('S2: der Controller leitet ein lebendes Blatt mit ausgemusterter Option per replaceState um', async () => {
  const { replaced, navigated, softResult } = await runSettingsController(
    '/settings/modules/rewards', '?option=settings.rewardsEnableLabel', { soft: true });
  assert.deepEqual(replaced, ['/settings/modules/active?section=modules-active'], 'die Adresse zeigt aufs heutige Blatt');
  assert.deepEqual(navigated, [['/settings/modules/active?section=modules-active', false]], 'und der Router zeichnet es');
  // Soft-Navigation auf dieselbe Adresse rendert nicht inkrementell, sondern
  // ueberlaesst sie dem regulaeren Pfad, der umleitet.
  assert.equal(softResult, false);
});

test('S1: Admin-Abschnitte bleiben fuer Nicht-Admins verborgen - im Blatt, in der Liste und in der Suche', async () => {
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  const translate = (key) => key.split('.').reduce((value, segment) => value?.[segment], de) ?? key;
  for (const sheet of SETTINGS_LEAVES) {
    const visible = settingsSheetSections(sheet, member);
    assert.deepEqual(visible.filter((section) => section.adminOnly).map((section) => section.id), [], sheet.id);
    // Ein Blatt ohne sichtbaren Abschnitt gibt es fuer das Mitglied nicht.
    assert.equal(Boolean(findSettingsLeaf(sheet.path, member)), visible.length > 0, sheet.id);
  }
  // Die Suche: kein Treffer eines Admin-Abschnitts, egal wonach gesucht wird.
  const queries = SETTINGS_SECTIONS.flatMap((section) => [section.labelKey, ...(section.options ?? [])
    .map((entry) => (typeof entry === 'string' ? entry : entry.key))]).map(translate);
  for (const query of queries) {
    const hits = searchSettings(query, { user: member, translate });
    const leaked = [...hits.sections, ...hits.options].filter((hit) => hit.section.adminOnly);
    assert.deepEqual(leaked.map((hit) => `${query} -> ${hit.section.id}`), []);
    assert.ok(hits.leaves.every((leaf) => findSettingsLeaf(leaf.path, member)), query);
  }
  // Dass die Shell nur zeichnet, was die Rolle sieht (Liste, Blatt, Seitenleiste,
  // Suche), haelt test-settings-shell-browser.js; hier die Vorwahl.
  assert.equal(firstSettingsSheet(member, 'admin')?.domainId, 'personal', 'ein Mitglied bekommt kein Haushaltsblatt vorgewaehlt');
});

// Die Statuszeile der Modulblaetter haelt test-settings-ways-browser.js.
test('S1: ein Modul geht nur in Aktive Module an und aus', async () => {
  // Bis nichts mehr faellt: ein einmaliger Durchlauf laesst aus `<!<!---->--` wieder ein `<!--` entstehen.
  const strip = (src) => {
    let text = src;
    for (let prev = null; prev !== text;) {
      prev = text;
      text = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');
    }
    return text;
  };
  const pages = appSources({ dirs: ['settings/pages'] }).map((file) => file.slice('settings/pages/'.length));
  const writers = [];
  for (const file of pages) {
    const text = strip(await readFile(new URL(`../public/settings/pages/${file}`, import.meta.url), 'utf8'));
    // Schreiben heisst: der Schluessel als Payload-Feld (Lesen bleibt erlaubt).
    if (/(^|[{,])\s*disabled_modules\s*:/m.test(text)) writers.push(file);
  }
  assert.deepEqual(writers, ['modules-active.ts'], 'ein zweites Blatt schaltet Module fuer den Haushalt');
});

// Re-Critique 2026-09-27 (A7 P1-3): "Belohnungen aktivieren" stand hier UND in Aktive Module.
test('das Blatt Belohnungen schaltet das Modul nicht: zwei eigene Schalter, und keiner schreibt disabled_modules', async () => {
  const { render } = await import('../public/settings/pages/modules-rewards.ts');
  const { resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
  /** @type {any[]} */
  const puts = [];
  const { stub } = apiStub({ get: () => ({ data: { disabled_modules: [] } }), put: (_path, body) => { puts.push(body); return { data: {} }; } });
  await withStage({ globals: { __apiStub: stub }, yuvomi: { showToast() {} } }, async ({ doc }) => {
    resetPreferencesCache();
    try {
      const host = /** @type {any} */ (doc.createElement('div'));
      doc.body.append(host);
      await render(host, /** @type {any} */ ({ user: { role: 'admin' } }));
      const switches = [...host.querySelectorAll('input[type="checkbox"]')];
      assert.deepEqual(switches.map((el) => el.closest('label').querySelector('.toggle-row__label').textContent.trim()),
        ['settings.rewardsApprovalLabel', 'settings.rewardsLateDecayLabel']);
      for (const el of switches) {
        el.checked = !el.checked;
        el.dispatchEvent({ type: 'change', bubbles: true });
        await settle();
      }
      assert.deepEqual(puts.map((body) => Object.keys(body)), [['rewards_require_approval'], ['tasks_late_decay_enabled']]);
    } finally {
      resetPreferencesCache();
    }
  });
});

/*
 * OHNE SERVICE WORKER HAENGT NICHTS (Re-Critique 2026-09-28, A7 P1-2).
 * `navigator.serviceWorker.ready` loest nie auf, solange keine Registrierung
 * aktiv ist (No-SW-Proxy, blockierte Registrierung). pushStatus() wartete
 * darauf ohne Frist, das Blatt Benachrichtigungen damit auch, die Shell per
 * Promise.all auf alle Abschnitte - und der Router haelt waehrend eines
 * Soft-Updates seine Navigationssperre: danach wechselte KEIN Klick mehr das
 * Blatt. Zwei Riegel: push.js gibt nach einer Frist "nicht verfuegbar" zurueck,
 * und die Shell wartet hoechstens eine Frist auf ihre Abschnitte.
 */
function stubPushGlobals(ready) {
  const saved = {};
  for (const key of ['navigator', 'window', 'Notification']) {
    saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  }
  const define = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const Notification = { permission: 'default' };
  define('navigator', { serviceWorker: { ready } });
  define('window', { PushManager: function PushManager() {}, Notification });
  define('Notification', Notification);
  return () => {
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  };
}

/** Loest das Versprechen auf, oder 'haengt', wenn es nach allen Mikro-Schritten noch offen ist. */
const settledOrHang = (promise) => Promise.race([promise, new Promise((r) => setImmediate(() => r('haengt')))]);

test('pushStatus: ein nie bereiter Service Worker meldet "nicht verfuegbar" statt zu haengen', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const restore = stubPushGlobals(new Promise(() => {}));
  try {
    const { pushStatus, SW_READY_TIMEOUT_MS } = await import('/push.ts');
    const pending = pushStatus();
    // 5s sind die Obergrenze, die sich noch nicht wie ein Haenger anfuehlt.
    t.mock.timers.tick(5000);
    const status = await settledOrHang(pending);
    assert.notEqual(status, 'haengt', 'pushStatus wartet ohne Frist auf serviceWorker.ready');
    assert.ok(SW_READY_TIMEOUT_MS > 0 && SW_READY_TIMEOUT_MS <= 5000);
    assert.deepEqual(
      { supported: status.supported, available: status.available, subscribed: status.subscribed },
      { supported: true, available: false, subscribed: false },
    );
  } finally {
    restore();
  }
});

test('pushStatus: ein bereiter Service Worker bleibt verfuegbar', async () => {
  const restore = stubPushGlobals(Promise.resolve({ pushManager: { getSubscription: async () => ({ endpoint: 'x' }) } }));
  try {
    const { pushStatus } = await import('/push.ts');
    const status = await pushStatus();
    assert.equal(status.available, true);
    assert.equal(status.subscribed, true);
  } finally {
    restore();
  }
});

// Dass der Rahmen diesen Weg geht, haelt test-settings-loading-browser.js.
test('die Shell wartet hoechstens eine Frist auf ihre Abschnitte', async (t) => {
  const { __test } = await import('/settings/shell/index.ts');
  assert.equal(typeof __test?.awaitSections, 'function', 'settings/shell/index.ts exportiert awaitSections nicht');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finished = false;
  const pending = __test.awaitSections([Promise.resolve(), new Promise(() => {})], () => { finished = true; });
  t.mock.timers.tick(__test.SECTION_WAIT_MS);
  assert.notEqual(await settledOrHang(pending), 'haengt', 'ein haengender Abschnitt haelt die Shell - und mit ihr die Navigationssperre des Routers');
  assert.equal(finished, false, 'das Blatt ist erst fertig, wenn alle Abschnitte stehen');

  // Alle da: das Fertig-Stueck laeuft, bevor die Shell zurueckkehrt.
  let done = false;
  await __test.awaitSections([Promise.resolve(), Promise.resolve()], () => { done = true; });
  assert.equal(done, true, 'ohne Haenger bleibt alles wie bisher: erst fertig, dann zurueck');
});

// R14 P12 (Re-Critique 2026-09-28, A1 P3-7): "v2.69.1" stand dauerhaft unter
// der Wortmarke - Chrome-Rauschen. Die Version steht, wo man sie sucht: im
// Blatt "Neuigkeiten" (aktuelle Version) und im Blatt "System".
test('R14: die Versionsnummer steht im Blatt System, nicht unter der Wortmarke', () => {
  // Dass die Neuigkeiten sie nennen, zeigt nur der gezeichnete Dialog: test:page-golden (shell/admin-changelog).
  const version = first('settings-admin-system', '.settings-info-value').el.textContent.trim();
  assert.match(version, /^v\d+\.\d+\.\d+$/);
  const { el: brand } = first('shell', '.nav-sidebar');
  assert.ok(brand.textContent.length > 0 && !brand.textContent.includes(version.slice(1)), 'die Seitenleiste nennt sie nicht');
});

// R14 P10 (Re-Critique 2026-09-28, A7 P3): die Modulblaetter standen in einer
// anderen Reihenfolge als die Seitenleiste - Budget vor Gesundheit, Kontakte
// vor Dokumenten. Jetzt folgen sie ihr: Gruppen der Seitenleiste, darin die
// Reihenfolge, die der Haushalt gewaehlt hat.
test('R14: Modulblaetter stehen in der Reihenfolge der Seitenleiste', async () => {
  const { settingsSheetsForDomain } = await import('../public/settings/registry.ts');
  const admin = { role: 'admin' };
  const ids = (order) => settingsSheetsForDomain('modules', admin, { moduleOrder: order }).map((s) => s.module ?? s.id);
  const plain = ids([]);
  assert.deepEqual(plain.slice(0, 2), ['modules-active', 'modules-navigation'], 'die zwei allgemeinen Blaetter zuerst');
  // "Eigenes Modul hinzufuegen" (`placement: 'end'`) schliesst die Liste ab -
  // hinter den sortierten Modulblaettern, egal welche Reihenfolge der Haushalt
  // gewaehlt hat. Die Aussage dieses Tests (Modulblaetter folgen der
  // Seitenleiste) bleibt: sie wird zwischen den allgemeinen Blaettern und dem
  // Abschluss gemessen.
  assert.equal(plain.at(-1), 'modules-install', 'Hinzufuegen steht am Ende');
  assert.equal(ids(['budget', 'tasks']).at(-1), 'modules-install', 'auch bei eigener Anordnung');
  const mods = plain.slice(2, -1);
  // R19 (Ulas 2026-10-16): Planen = Kalender, Aufgaben, Belohnungen, Notizen,
  // Schichtplan. Notizen haben kein eigenes Modulblatt.
  // R23 D14: die Kalender-Synchronisation steht als zweites Blatt des Kalenders direkt dahinter.
  assert.deepEqual(mods, ['dashboard', 'calendar', 'calendar', 'tasks', 'rewards', 'schedule', 'kitchen', 'housekeeping', 'waste', 'documents',
    'inventory', 'contacts', 'health', 'budget'], 'ohne eigene Anordnung genau wie die Seitenleiste (gemessen 1440)');
  const pos = (id) => mods.indexOf(id);
  assert.equal(mods[0], 'dashboard', 'die Uebersicht fuehrt wie in der Seitenleiste');
  assert.ok(pos('tasks') < pos('kitchen') && pos('kitchen') < pos('contacts') && pos('contacts') < pos('budget'),
    `Planen, Haushalt, Menschen, Finanzen: ${mods}`);
  assert.ok(pos('health') < pos('budget'), 'Gesundheit (Menschen) vor Budget (Finanzen)');
  const custom = ids(['tasks', 'schedule', 'calendar', 'rewards', 'kitchen']).slice(2, -1);
  assert.ok(custom.indexOf('tasks') < custom.indexOf('calendar'), 'die eigene Reihenfolge des Haushalts zaehlt');
  assert.ok(custom.indexOf('rewards') < custom.indexOf('kitchen'), 'Planen vor Haushalt');
});

// R14 P10 (Re-Critique 2026-09-28, A8 P2-4): zwei mobile Unterseiten-
// Grammatiken - Gesundheit-Bereich mit Large Title (34px), Einstellungs-Blatt
// mit 22px-Titel direkt ueber einem 20px-Abschnitt. EINE Regel: eine Ebene
// tiefer heisst mobil Zurueck-Leiste plus Large Title.
test('R14: mobil traegt das Einstellungs-Blatt den Large Title wie jede Unterseite', () => {
  const { css, el } = first('settings-personal-account', '.settings-leaf-header__title');
  assert.equal(val(css, el, 'font-size', PHONE), token('--type-page-title-mobile'), 'Large Title (34px), dieselbe Stufe wie der Modulkopf');
  assert.notEqual(val(css, el, 'font-size', DESKTOP), token('--type-page-title-mobile'));
});

// R14 P10 (Re-Critique 2026-09-28, A7 P2-3): das Kalender-Blatt war die
// Sammelschublade - 4703px, fuenfmal "Feed aktivieren" als Primaerknopf, die
// Exporte von Inventar, Gesundheit, Schichtplan und Entsorgung darin.
test('R14: jeder Export steht im Blatt seines Moduls', async () => {
  const { settingsSheetsForDomain } = await import('../public/settings/registry.ts');
  const member = { role: 'member' };
  const home = (id) => {
    const section = SETTINGS_SECTIONS.find((entry) => entry.id === id);
    assert.ok(section, id);
    return section;
  };
  assert.equal(home('personal-feeds').sheetId, 'module-calendar', 'der Kalender-Feed bleibt im Kalender');
  assert.equal(home('personal-feeds').props?.part, 'calendar');
  for (const [id, sheet, part] of [
    ['feed-birthdays', 'module-calendar', 'birthdays'],
    ['feed-schedule', 'module-schedule', 'schedule'],
    ['feed-cycle', 'module-health', 'cycle'],
    ['feed-inventory', 'module-inventory', 'inventory'],
    ['feed-waste', 'module-waste', 'waste'],
    ['feed-meals', 'module-kitchen', 'meals'],
  ]) {
    const section = home(id);
    assert.equal(section?.sheetId, sheet, `${id} steht im Blatt ${sheet}`);
    assert.equal(section.props?.part, part);
    assert.equal(section.scope, 'mine', 'der Token haengt an der eigenen Zeile');
    assert.equal(section.adminOnly, false, 'jedes Mitglied richtet sein eigenes Abo ein (#770)');
    assert.ok(SETTINGS_LEAVES.some((leaf) => leaf.id === sheet), `${sheet} ist ein Blatt`);
  }
  const feedOptions = home('personal-feeds').options;
  assert.ok(feedOptions);
  const calendarOptions = feedOptions.map((o) => (typeof o === 'string' ? o : o.key));
  assert.ok(!calendarOptions.some((key) => /inventoryFeed|cycleFeed|scheduleFeed|wasteFeed/.test(key)),
    'die Suche fuehrt fremde Exporte nicht mehr ins Kalender-Blatt');
  assert.ok(settingsSheetsForDomain('modules', member).some((leaf) => leaf.id === 'module-inventory'),
    'Mitglieder sehen das Inventar-Blatt (ihr eigener Feed)');
});

// R14 P8 (Re-Critique 2026-09-28, A7 P2-4): Familie brach den Kanon - violetter
// Balken "+ Mitglied hinzufuegen" ueber 720px, 850px Inline-Formular mit
// [Erstellen][Abbrechen], Zeilen ohne Haarlinien, Namen per Verkettung
// ("Alex Johnson Loeschen"). Jetzt: Blatt-Dialog mit Kanon-Fuss, geteilte Liste,
// Objektnamen aus common.*Named.
test('R14/R20: Familie - Haarlinien zwischen den Mitgliedern, Einladen ist der eine gefuellte Knopf in seiner Breite', async () => {
  // Welche Dialoge aufgehen und was ihr Fuss traegt: test:settings-admin-family-browser.
  const { css, el: list } = first('settings-admin-family', '#members-list');
  assert.ok(list.classList.contains('row-divided'));
  const { root } = master('settings-admin-family');
  // R20: er steht in der Karte "Einladungen", die vorher ohne Handlung war; Anlegen bleibt ruhig unter der Liste.
  const buttons = (/** @type {string} */ card) => [...root.querySelectorAll(`#${card} .settings-member-actions > button`)].map((el) => `${el.id} ${el.classList.contains('btn--primary') ? 'primary' : 'quiet'} ${el.querySelector('i')?.dataset.lucide}`);
  assert.deepEqual(buttons('members-card'), ['add-member-btn quiet user-plus']);
  assert.deepEqual(buttons('invites-card'), ['add-invite-btn primary mail-plus']);
  assert.equal(root.querySelectorAll('.btn--primary.settings-add-btn').length, 1);
  for (const button of [...root.querySelectorAll('.settings-add-btn')]) assert.equal(val(css, button, 'align-self', PHONE), 'flex-start', 'kein Balken ueber die volle Breite');
  assert.equal(val(css, first('settings-admin-family', '.settings-member-actions').el, 'display', PHONE), 'flex');
  // Kein Knopf malt ein "+" als Zeichen.
  for (const lang of ['de', 'en']) {
    const json = JSON.parse(await readFile(new URL(`../public/locales/${lang}.json`, import.meta.url), 'utf8'));
    assert.doesNotMatch(json.settings.addMember, /^\+/, `${lang}: "+" als Text-Icon`);
    assert.doesNotMatch(json.settings.invites.add, /^\+/, `${lang}: "+" als Text-Icon`);
  }
});

// R14 P8 (Re-Critique 2026-09-28, A7 Konsistenz): die Rechte trugen einen
// eigenen Modus-Umschalter (.perm-modeswitch) neben dem Kanon-Umschalter, den
// Design und Wochenstart zeigen.
test('R14: der Modus der Rechte ist der Kanon-Umschalter .segmented', () => {
  const el = /** @type {El} */ (master('settings-admin-permissions').root.querySelector('.perm-mode'));
  assert.ok(el.classList.contains('segmented') && el.getAttribute('role') === 'tablist', nameOf(el));
  assert.ok(el.querySelector('.seg-indicator'), 'die gleitende Kapsel bleibt');
  assert.deepEqual([...el.querySelectorAll('.segmented__item')].map((item) => [item.dataset.mode, item.getAttribute('role'), item.getAttribute('aria-selected')]),
    [['role', 'tab', 'true'], ['user', 'tab', 'false']]);
});

// R14 P12 (Re-Critique 2026-09-28, A2 P2-3): die eigenen Schichtplan-
// Einstellungen (Vorlauf, Ueberstunden, Wochenstunden) standen als Karte im
// Tab "Auswertung". Sie gehoeren ins Modulblatt - und ein Mitglied muss sie
// dort finden: die Route traegt keinen Admin-Check, das Blatt darf keinen
// erfinden. Ohne den Registry-Eintrag war personal-schedule.ts unerreichbar.
test('R14: "Meine Einstellungen" des Schichtplans stehen im Modulblatt, auch fuer Mitglieder', async () => {
  const member = { role: 'member' };
  const sheet = SETTINGS_LEAVES.find((leaf) => leaf.id === 'module-schedule');
  assert.ok(sheet, 'das Modulblatt Schichtplan existiert');
  const sections = settingsSheetSections(sheet, member);
  const mine = sections.find((section) => section.id === 'personal-schedule');
  assert.ok(mine, 'der Abschnitt steht im Blatt und ist fuer ein Mitglied sichtbar');
  assert.equal(mine.scope, 'mine');
  assert.equal(mine.adminOnly, false);
  assert.match(String(mine.loader), /import\('\/settings\/pages\/personal-schedule\.ts'\)/,
    'der Abschnitt laedt die Seite, die z14 aus der Auswertung geholt hat');
});

// #1607: ein Mitglied mit `health: none` sah das Gesundheitsblatt in den
// Einstellungen offen und bedienbar, daneben "Kein Zugriff" - der Server wies
// jeden Aufruf ab, die Seitenleiste zeigte das Modul laengst nicht mehr. Die
// Einstellungen fragten nur nach der Rolle (adminOnly), nie nach dem
// Modulrecht. Alle Wege in ein Blatt (Liste, Adresse, Suche) laufen durch
// sheetVisible(), also wird dort gemessen - an den drei Ausgaengen, nicht am
// Quelltext.
test('#1607: ein Modulblatt folgt dem Modulrecht - none blendet aus, read bleibt', async () => {
  const { settingsSheetsForDomain } = await import('../public/settings/registry.ts');
  const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
  const member = { role: 'member' };
  const translate = (key) => key;
  const sheetIds = () => settingsSheetsForDomain('modules', member).map((leaf) => leaf.id);
  const health = SETTINGS_LEAVES.find((leaf) => leaf.id === 'module-health');
  assert.ok(health);
  const healthPath = health.path;
  const searchHits = () => {
    const found = searchSettings('nav.health', { user: member, translate });
    return [...found.leaves, ...found.sections.map((hit) => hit.leaf), ...found.options.map((hit) => hit.leaf)]
      .filter((leaf) => leaf.id === 'module-health').length;
  };

  try {
    // Gegenprobe zuerst: ohne Einschraenkung ist alles da. Faellt das schon
    // hier, misst der Rest das Fehlen von etwas, das es nie gab.
    clearPermissions();
    assert.ok(sheetIds().includes('module-health'));
    assert.equal(findSettingsLeaf(healthPath, member)?.id, 'module-health');
    assert.ok(searchHits() > 0, 'die Suche findet das Gesundheitsblatt gar nicht - die Sonde ist blind');

    setPermissions({ admin: false, modules: { health: 'none' } });
    assert.ok(!sheetIds().includes('module-health'), 'die Blattliste fuehrt Gesundheit trotz none');
    assert.equal(findSettingsLeaf(healthPath, member), null, 'die Adresse oeffnet das Blatt trotz none');
    assert.equal(searchHits(), 0, 'die Suche fuehrt trotz none ins Gesundheitsblatt');
    assert.ok(sheetIds().includes('module-tasks'), 'none fuer EIN Modul nimmt die anderen Blaetter nicht mit');

    // Nur lesen: das Blatt bleibt (Zustand bleibt als Zeichen).
    setPermissions({ admin: false, modules: { health: 'read' } });
    assert.ok(sheetIds().includes('module-health'), 'read blendet das Blatt aus');

    // Nicht nur Gesundheit: jedes Modulblatt, das ein Mitglied sieht, folgt
    // seinem Recht. Die Liste kommt aus der Registry und nicht aus diesem Test,
    // damit ein neues Blatt mitgeprueft wird.
    clearPermissions();
    const gated = settingsSheetsForDomain('modules', member)
      .filter((leaf) => leaf.module && leaf.module !== 'dashboard');
    assert.ok(gated.length >= 6, `nur ${gated.length} Modulblaetter fuer Mitglieder - die Schleife misst zu wenig`);
    // Die Kueche hat kein eigenes Recht: was ein Mitglied dort sieht, ist der
    // Feed des Essensplans (#1759), also entscheidet `meals`.
    const rightOf = (/** @type {(typeof gated)[number]} */ leaf) => (leaf.id === 'module-kitchen' ? 'meals' : String(leaf.module));
    assert.ok(gated.some((leaf) => leaf.id === 'module-kitchen'), 'Mitglieder sehen die Kueche (ihr eigener Feed)');
    for (const leaf of gated) {
      setPermissions({ admin: false, modules: { [rightOf(leaf)]: 'none' } });
      assert.ok(!sheetIds().includes(leaf.id), `${leaf.id} bleibt trotz ${rightOf(leaf)}: none`);
      assert.equal(findSettingsLeaf(leaf.path, member), null, `${leaf.path} oeffnet trotz none`);
    }

    // Ein Blatt ohne Modul (Navigation) haengt an keinem Recht.
    setPermissions({ admin: false, modules: Object.fromEntries(gated.map((leaf) => [rightOf(leaf), 'none'])) });
    assert.deepEqual(sheetIds(), ['modules-navigation'], 'ohne jedes Modulrecht bleibt genau das modulfreie Blatt');

    // Ein Admin ist nie eingeschraenkt, was auch immer in der Tabelle steht.
    setPermissions({ admin: true, modules: { health: 'none' } });
    assert.ok(settingsSheetsForDomain('modules', { role: 'admin' }).some((leaf) => leaf.id === 'module-health'));
  } finally {
    clearPermissions();
  }
});

// Critique 2026-10-05 (R16): das Kalender-Blatt mass mobil 4319px, fuenf
// Abschnitte untereinander, der erste Schalter bei y=517. Das Sprungziel gab
// es laengst (`?section=`, Ziel der Umleitungen) - nur keinen Weg dorthin, der
// im Blatt selbst steht. Blaetter mit mehr als drei Abschnitten fuehren jetzt
// Sprungmarken am Blattanfang; kurze Blaetter bleiben ohne.
test('R16: ein Blatt mit mehr als drei Abschnitten fuehrt Sprungmarken auf seine Abschnitte', async () => {
  const { SETTINGS_LEAVES, settingsSheetJumpTargets, settingsSheetSections } = await import('../public/settings/registry.ts');
  const admin = { id: 1, role: 'admin', is_admin: true };
  const sheet = (id) => SETTINGS_LEAVES.find((entry) => entry.id === id);

  const calendar = settingsSheetJumpTargets(/** @type {any} */ (sheet('module-calendar')), admin);
  assert.deepEqual(calendar.map((target) => target.id),
    ['personal-calendar', 'personal-calendar-subscriptions', 'personal-feeds', 'feed-birthdays', 'modules-calendar'],
    'in der Reihenfolge des Blatts: erst "Fuer mich", dann der Haushalt');
  assert.equal(calendar[4].url, '/settings/modules/calendar?section=modules-calendar', 'dasselbe Ziel wie die Umleitungen');
  assert.equal(calendar[0].labelKey, 'settings.pageCalendarDefaults', 'die Marke heisst wie der Abschnitt in der Registry');

  // Drei Abschnitte sind ein Blick, keine Navigation.
  const tasks = sheet('module-tasks');
  assert.equal(settingsSheetSections(tasks, admin).length, 3);
  assert.deepEqual(settingsSheetJumpTargets(/** @type {any} */ (tasks), admin), []);
  // Was ein Mitglied nicht sieht, zaehlt nicht mit und steht nicht in den Marken.
  const member = { id: 2, role: 'member', is_admin: false };
  const memberTargets = settingsSheetJumpTargets(/** @type {any} */ (sheet('module-calendar')), member);
  assert.ok(memberTargets.every((target) => settingsSheetSections(sheet('module-calendar'), member).some((s) => s.id === target.id)));
});

test('R16/R20: mobil ist die Blattbeschreibung hoechstens drei Zeilen lang', () => {
  // R16 kappte auf zwei Zeilen, das schnitt in drei Blaettern die Aussage ab (Re-Critique 2026-10-17 a5 P3).
  const { css, el } = first('settings-personal-device', '.settings-leaf-header__description');
  assert.deepEqual(['-webkit-line-clamp', 'line-clamp', 'overflow'].map((prop) => val(css, el, prop, PHONE)), ['3', '3', 'hidden']);
  assert.equal(val(css, el, 'line-clamp', DESKTOP), null);
});

// #1509: das aktive Blatt steht in der Seitenleiste SICHTBAR, nicht unter der
// klebenden Suche. Gemessen im Browser (1280x700, Leiste 32-700, Suche klebt
// bei 32-100): nach einem Sprung zu einem Blatt OBERHALB des sichtbaren
// Ausschnitts (Zurueck, Palette, Deep-Link) stand der aktive Link bei 32-72,
// alle 40px unter der Suche. Die Vorfassung rechnete mit der Oberkante der
// Leiste, als laege dort nichts.
//
// Der Stub ist die Leiste als Geometrie: ein Scrollport mit einer Suche, die
// an seiner Oberkante klebt, und einem Link an fester Stelle im Inhalt. Die
// Rechtecke folgen scrollTop, wie im Browser.
function settingsNavigationStub({ linkTop, scrollTop = 0, sticky = true }) {
  const VIEW_TOP = 32;
  const CLIENT = 668;
  const SCROLL = 1408;
  const SEARCH = 68;
  const LINK = 40;
  const state = { top: scrollTop };
  const search = {
    offsetHeight: SEARCH,
    getBoundingClientRect: () => (sticky
      ? { top: VIEW_TOP, bottom: VIEW_TOP + SEARCH }
      : { top: VIEW_TOP - state.top, bottom: VIEW_TOP - state.top + SEARCH }),
  };
  const link = {
    offsetTop: linkTop,
    offsetHeight: LINK,
    getBoundingClientRect: () => ({ top: VIEW_TOP + linkTop - state.top, bottom: VIEW_TOP + linkTop - state.top + LINK }),
  };
  const navigation = {
    offsetTop: 0,
    offsetHeight: CLIENT,
    clientHeight: CLIENT,
    scrollHeight: SCROLL,
    get scrollTop() { return state.top; },
    set scrollTop(value) { state.top = Math.min(SCROLL - CLIENT, Math.max(0, value)); },
    getBoundingClientRect: () => ({ top: VIEW_TOP, bottom: VIEW_TOP + CLIENT, height: CLIENT }),
    querySelector: (sel) => (sel.includes('navigation-link--active') ? link : sel.includes('navigation-search') ? search : null),
  };
  link.offsetParent = navigation;
  globalThis.getComputedStyle = (node) => ({ position: node === search && sticky ? 'sticky' : 'static' });
  /** Wie viele Pixel des Links unter der Suche oder ausserhalb der Leiste liegen. */
  const hidden = () => {
    const l = link.getBoundingClientRect();
    const s = search.getBoundingClientRect();
    const under = Math.max(0, Math.min(l.bottom, s.bottom) - Math.max(l.top, s.top));
    return under + Math.max(0, VIEW_TOP - l.top) + Math.max(0, l.bottom - (VIEW_TOP + CLIENT));
  };
  return { navigation, hidden };
}

test('settings sidebar: the active link is revealed below the sticky search, not under it', async () => {
  const { __test } = await import('/settings/shell/index.ts');
  assert.equal(typeof __test?.revealActiveNavigationLink, 'function');
  const previous = globalThis.getComputedStyle;
  try {
    // Der gemessene Fall: Leiste weit unten, das aktive Blatt weiter oben.
    const above = settingsNavigationStub({ linkTop: 485, scrollTop: 728 });
    __test.revealActiveNavigationLink(above.navigation);
    assert.equal(above.hidden(), 0, 'ein Link oberhalb des Ausschnitts landet unter der Suche');
    assert.equal(above.navigation.scrollTop, 485 - 68, 'er steht direkt unter der Suche, nicht weiter');

    // Halb verdeckt: die Oberkante liegt im Ausschnitt, aber hinter der Suche.
    const half = settingsNavigationStub({ linkTop: 300, scrollTop: 270 });
    __test.revealActiveNavigationLink(half.navigation);
    assert.equal(half.hidden(), 0, 'ein von der Suche angeschnittener Link bleibt angeschnitten');

    // Unterhalb: wie bisher bis an die Unterkante.
    const below = settingsNavigationStub({ linkTop: 1300, scrollTop: 0 });
    __test.revealActiveNavigationLink(below.navigation);
    assert.equal(below.hidden(), 0);
    assert.equal(below.navigation.scrollTop, 1300 + 40 - 668, 'ein Link darunter rueckt nur bis an die Unterkante');

    // Schon sichtbar: die Leiste bleibt stehen.
    const visible = settingsNavigationStub({ linkTop: 400, scrollTop: 275 });
    __test.revealActiveNavigationLink(visible.navigation);
    assert.equal(visible.navigation.scrollTop, 275, 'ein sichtbarer Link bewegt die Leiste nicht');

    // Ohne klebende Suche gibt es nichts abzuziehen.
    const plain = settingsNavigationStub({ linkTop: 485, scrollTop: 728, sticky: false });
    __test.revealActiveNavigationLink(plain.navigation);
    assert.equal(plain.navigation.scrollTop, 485, 'eine mitscrollende Suche verdeckt nichts');
  } finally {
    globalThis.getComputedStyle = previous;
  }
});

// R17 (Critique 2026-10-07, E9): EINE KARTE JE OPTION GIBT ES NICHT MEHR.
//
// Das Blatt Darstellung trug zehn Einstellungen in acht Karten (1650px bei
// 1280, 2014px mobil, drei im ersten Bild), waehrend "Aktive Module" daneben
// schon gruppierte Zeilen fuehrte. Jetzt steht eine Option als Zeile in einem
// Traeger (`.row-carrier.settings-group`, settings/components.ts
// `settingRowTemplate` / `settingSwitchRowTemplate`); eine Karte bleibt, wo ein echtes
// Formular steht (mehrere Felder, ein Knopf).
//
// AM GERENDERTEN MARKUP, nicht am Dateitext: jeder Abschnitt der Registry wird
// als Programm gerendert (Admin, leere Antworten), und beurteilt wird, was er
// in seinen Traeger schreibt. Ein Regex ueber die Quelldatei saehe weder, was
// ein Helfer zusammensetzt (`partHtml`, `scopeRowHtml`), noch welcher Zweig
// einer Vorlage laeuft. Nicht gesehen wird, was ein Abschnitt erst per DOM-API
// baut (documents-storage, die Konten der Synchronisation) - dort stehen
// Formulare, keine Ein-Element-Karten.
function sheetProbeContainer(part) {
  let html = '';
  let longest = '';
  return {
    dataset: part ? { part } : {},
    isConnected: true,
    // Ein Abschnitt, der NACH dem Zeichnen an einer Attrappe scheitert, ersetzt
    // sein Markup durch den Fehlerzustand - beurteilt wird der laengste Stand.
    get html() { return longest; },
    ownerDocument: litDocument, // a sheet drawn with lit-html hands over nodes, not a string
    replaceChildren(...nodes) { html = nodesMarkup(nodes); if (html.length > longest.length) longest = html; },
    insertAdjacentHTML(_pos, markup) { html += markup; if (html.length > longest.length) longest = html; },
    appendChild() {}, append() {}, addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
  };
}

/**
 * Entfernt HTML-Kommentare, bis keiner mehr faellt. Ein einzelner Durchlauf
 * genuegt nicht: aus `<!<!-- a -->-- b -->` macht er `<!-- b -->`, und der
 * Scanner dahinter liest wieder Markup, das auskommentiert ist (CodeQL
 * `js/incomplete-multi-character-sanitization`).
 */
function stripHtmlComments(markup) {
  let text = String(markup);
  for (let prev = null; prev !== text;) {
    prev = text;
    text = text.replace(/<!--[\s\S]*?-->/g, '');
  }
  return text;
}

/** Jede `.settings-card` des Markups samt Inhalt (Kommentare vorher entfernt). */
function settingsCardsIn(markup) {
  const html = stripHtmlComments(markup);
  const cards = [];
  const open = /<div class="(?:[^"]*\s)?settings-card(?:\s[^"]*)?"[^>]*>/g;
  let m;
  while ((m = open.exec(html))) {
    const tag = /<(\/?)div\b[^>]*>/g;
    tag.lastIndex = open.lastIndex;
    let depth = 1;
    let end = html.length;
    let t;
    while (depth > 0 && (t = tag.exec(html))) {
      depth += t[1] ? -1 : 1;
      if (depth === 0) end = tag.lastIndex;
    }
    cards.push(html.slice(m.index, end));
  }
  return cards;
}

const cardControls = (card) => [...card.matchAll(
  /<select\b|<textarea\b|role="radiogroup"|<input\b(?![^>]*\btype="(?:hidden|file|radio)")[^>]*>/g,
)].length;
const cardHasAction = (card) => /<button\b|class="(?:[^"]*\s)?btn(?:\s[^"]*)?"/.test(card);

test('R17: der Karten-Scanner sieht eine Karte mit genau einem Bedienelement - und laesst ein Formular stehen', () => {
  const lone = '<div class="settings-card"><h3>Titel</h3><label class="toggle-row"><input type="checkbox" role="switch"></label><p>Hinweis</p></div>';
  const form = '<div class="settings-card"><div><input type="text"></div><input type="password"><button class="btn btn--primary">x</button></div>';
  const withButton = '<div class="settings-card settings-card--x"><input type="text"><div><button type="submit">x</button></div></div>';
  const commented = '<!-- <div class="settings-card"><select></select></div> --><div class="row-carrier settings-group"><select></select></div>';
  const cards = settingsCardsIn(lone + form + withButton + commented);
  assert.equal(cards.length, 3, 'drei Karten, die auskommentierte zaehlt nicht');
  assert.deepEqual(cards.map(cardControls), [1, 2, 1]);
  assert.deepEqual(cards.map(cardHasAction), [false, true, true]);
  assert.match(cards[1], /btn--primary/, 'die Karte reicht bis zu IHREM schliessenden div, nicht bis zum ersten');
});

test('R17: der Karten-Scanner liest kein Markup, das erst nach dem Entfernen eines Kommentars zum Kommentar wird', () => {
  // Ein Durchlauf laesst hier `<!-- <div class="settings-card">...</div> -->`
  // stehen, und der Scanner zaehlte die auskommentierte Karte mit.
  const nested = '<!<!-- a -->-- <div class="settings-card"><select></select></div> -->';
  assert.equal(stripHtmlComments(nested), '');
  assert.equal(settingsCardsIn(nested).length, 0, 'die Karte ist auskommentiert');
  assert.equal(stripHtmlComments('<!<!<!-- a -->-- b -->-- c --><p>bleibt</p>'), '<p>bleibt</p>', 'auch drei Ebenen tief');
  // Gegenproben: ohne Kommentar bleibt alles, und eine echte Karte daneben zaehlt weiter.
  assert.equal(stripHtmlComments('<p>a</p>'), '<p>a</p>');
  assert.equal(settingsCardsIn(nested + '<div class="settings-card"><select></select></div>').length, 1);
});

/** Jeder Abschnitt der Registry, als Programm gerendert: id -> Markup. Einmal je Lauf. */
let sheetProbe = null;
function probeSheets() {
  sheetProbe ??= (async () => {
    const { SETTINGS_SECTIONS } = await import('../public/settings/registry.ts');
    const { resetPreferencesCache } = await import('/settings/preferences-cache.ts');
    const prev = { window: globalThis.window, document: globalThis.document, api: globalThis.__apiStub };
    const storage = { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.window = {
      yuvomi: { showToast() {}, isModuleDisabled: () => false },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
      location: { origin: 'http://localhost', protocol: 'https:', pathname: '/settings' },
      localStorage: storage,
    };
    globalThis.document = fakeDocument();
    globalThis.__apiStub = {
      // Ein Feed ist ohne Adresse AUS (ein Schalter); Listen sind leer.
      get: async (url) => {
        if (/feed/.test(url)) return { data: null };
        if (/^\/modules/.test(url)) return { data: [] };
        return { data: {} };
      },
      put: async (_url, body) => ({ data: body }),
      post: async () => ({ data: {} }),
      patch: async () => ({ data: {} }),
      delete: async () => ({ data: {} }),
    };
    resetPreferencesCache();
    const rendered = new Map();
    try {
      for (const section of SETTINGS_SECTIONS) {
        const host = sheetProbeContainer(section.props?.part);
        try {
          const module = await section.loader();
          await module.render(/** @type {any} */ (host), { user: { id: 1, role: 'admin', is_admin: true }, query: new URLSearchParams() });
        } catch {
          // Nach dem Zeichnen an einer Attrappe gescheitert: das Markup steht.
        }
        rendered.set(section.id, stripHtmlComments(host.html));
      }
    } finally {
      globalThis.window = prev.window;
      globalThis.document = prev.document;
      globalThis.__apiStub = prev.api;
      resetPreferencesCache();
    }
    return rendered;
  })();
  return sheetProbe;
}

test('R17: kein Einstellungsblatt rendert eine Karte mit genau einem Bedienelement', async () => {
  const rendered = await probeSheets();

  const offenders = [];
  let cardsSeen = 0;
  for (const [id, html] of rendered) {
    for (const card of settingsCardsIn(html)) {
      cardsSeen += 1;
      if (cardControls(card) === 1 && !cardHasAction(card)) {
        offenders.push(`${id}: ${card.replace(/\s+/g, ' ').slice(0, 140)}`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    'eine Option ist eine Zeile in einem Traeger (.settings-group), keine eigene Karte');

  // EINE ZUSICHERUNG UEBER NICHTS IST KEINE. Die umgestellten Abschnitte
  // muessen wirklich gezeichnet haben, und zwar gruppierte Zeilen; faellt
  // einer unter der Attrappe um, bevor er zeichnet, sieht der Guard ihn nicht.
  const GROUPED = [
    'personal-appearance', 'personal-notifications', 'admin-family', 'modules-countdowns',
    'personal-calendar', 'personal-feeds', 'modules-calendar', 'options-schedule', 'options-tasks', 'options-contacts',
    'options-budget', 'options-housekeeping', 'options-health', 'modules-rewards', 'personal-health',
    'feed-birthdays', 'feed-schedule', 'feed-cycle', 'feed-inventory', 'feed-waste', 'feed-meals',
  ];
  for (const id of GROUPED) {
    const html = rendered.get(id) ?? '';
    assert.match(html, /class="row-carrier settings-group"/, `${id}: keine gruppierten Zeilen im gerenderten Markup`);
    assert.match(html, /class="settings-setting-row[ "]/, `${id}: der Traeger ist leer`);
  }
  const drawn = [...rendered.values()].filter((html) => html.length > 0).length;
  assert.ok(drawn >= 30, `nur ${drawn} von ${rendered.size} Abschnitten haben gezeichnet - liest der Guard die Blaetter noch?`);
  assert.ok(cardsSeen >= 15, `nur ${cardsSeen} Karten gesehen - der Scanner findet die Formular-Karten nicht mehr`);
});

test('R17: die gruppierte Zeile - Label links, Bedienelement rechts, der Hinweis ausserhalb des Labels', async () => {
  const { settingRowTemplate, settingSwitchRowTemplate } = await import('../public/settings/components.ts');
  const { foreign } = await import('../public/utils/lit-draw.ts');
  const row = markupOf(settingRowTemplate({
    label: 'Zeit <zone>', labelFor: 'tz', description: 'Gilt & wirkt', descriptionId: 'tz-hint',
    control: foreign('<select id="tz"></select>'), extra: foreign('<div id="tz-error" hidden></div>'),
  }));
  // Seit R18 (2026-10-07) IST die Einstellungszeile eine Formularzeile
  // (utils/form-row.ts): jede Klasse `settings-setting-row*` traegt ihr
  // `form-row*` daneben. Reihenfolge, Verknuepfung und Escaping sind die alten.
  assert.match(row, /^<div class="settings-setting-row form-row"><div class="settings-setting-row__copy form-row__copy"><label class="settings-setting-row__label form-row__label" for="tz">Zeit &lt;zone&gt;<\/label>/);
  assert.match(row, /<p class="settings-setting-row__description form-row__description" id="tz-hint">Gilt &amp; wirkt<\/p><div id="tz-error" hidden><\/div><\/div><div class="settings-setting-row__control form-row__control"><select id="tz"><\/select><\/div><\/div>$/);
  assert.match(markupOf(settingRowTemplate({ label: 'x', labelId: 'l', stacked: true })), /^<div class="settings-setting-row settings-setting-row--stacked form-row form-row--stacked"><div class="settings-setting-row__copy form-row__copy"><span class="settings-setting-row__label form-row__label" id="l">x<\/span>/,
    'ohne `labelFor` kein <label>: eine Gruppe (Segment, Chips) wird ueber aria-labelledby benannt');

  const sw = markupOf(settingSwitchRowTemplate({ label: 'Push', checked: true, description: 'Nur hier', descriptionId: 'p-hint', attrs: { id: 'p' } }));
  assert.match(sw, /^<div class="settings-setting-row settings-setting-row--switch"><label class="toggle-row toggle-row--switch">/);
  assert.match(sw, /<input type="checkbox" role="switch" id="p" aria-describedby="p-hint" checked>/, 'der Hinweis ist dem Schalter zugeordnet');
  assert.match(sw, /<\/label><p class="settings-setting-row__description" id="p-hint">Nur hier<\/p><\/div>$/,
    'der Hinweis steht NACH dem Label - im Label laese ein Screenreader ihn als Teil des Namens');

  // Zweispaltig in jeder Breite, mindestens ein Fingerziel hoch.
  const wrong = [];
  for (const { m, css, els } of drawing('.settings-group > .settings-setting-row.form-row', (x) => x.page.startsWith('settings') && x.state === 'admin')) {
    for (const el of els) {
      // R23 S10: die EINE benannte Ausnahme stapelt am Telefon eine Zeile, deren Bedienelement ein Textfeld ist.
      const text = el.querySelector('.settings-setting-row__control > input.form-input, .settings-setting-row__control > .input-password-wrapper');
      for (const [where, env] of /** @type {[string, typeof PHONE][]} */ (text ? [['Desktop', DESKTOP]] : [['Telefon', PHONE], ['Desktop', DESKTOP]])) {
        if (!el.classList.contains('settings-setting-row--stacked') && val(css, el, 'grid-template-columns', env) !== 'minmax(0, 1fr) auto') wrong.push(`${m.page} ${nameOf(el)} ${where}`);
      }
      if (len(val(css, el, 'min-height', PHONE)) < 48) wrong.push(`${m.page} ${nameOf(el)}: niedriger als ein Fingerziel`);
    }
  }
  assert.deepEqual(wrong, []);
  const { css, el } = first('settings-module-calendar', '.settings-group .settings-setting-row__control > select');
  assert.equal(val(css, /** @type {El} */ (el.parentElement), 'max-inline-size', PHONE), '50cqi', 'das Bedienelement nimmt hoechstens die halbe Zeile, das Label bricht um');
});

// The rows of the sheets are the rows of the dialogs (utils/form-row.ts) with the classes of a sheet in
// front; the order of the attributes does not count, a browser reads none.
test('settingRowTemplate, formRowTemplate and settingSwitchRowTemplate draw the nodes of the string rows', async () => {
  const { formRowTemplate, settingRowTemplate, settingSwitchRowTemplate } = await import('../public/settings/components.ts');
  const { formRowHtml } = await import('../public/utils/form-row.ts');
  const { toggleRowHtml } = await import('../public/components/toggle-row.ts');
  const { foreign } = await import('../public/utils/lit-draw.ts');
  const { REQUIRED_MARK } = await import('../public/utils/html.ts');
  const { parseHtml } = await import('./fake-dom.js');
  /** @param {any} node @returns {string} */
  const plain = (node) => {
    if (node.nodeType === 3) return String(node.textContent).replace(/\s+/g, ' ').trim();
    if (node.nodeType !== 1) return '';
    const attrs = [...node.attrs].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ` ${k}="${v}"`).join('');
    return `<${node.tag}${attrs}>${[...node.childNodes].map(plain).join('')}</${node.tag}>`;
  };
  const nodes = (/** @type {string} */ markup) => plain(parseHtml(`<div>${markup}</div>`).children[0]);
  const control = '<input class="form-input" id="x">';
  const extra = '<p class="form-hint">y</p>';
  const rows = [
    { label: 'Name & <b>', labelFor: 'x', description: 'Hint "of" the row', descriptionId: 'x-hint' },
    { label: 'Group', labelId: 'x-label', stacked: true },
    { label: 'Field', labelFor: 'x', labelId: 'x-label', field: true, extra },
    { label: 'Hidden', id: 'x-row', hidden: true },
    { label: 'Required', labelFor: 'x', labelExtra: REQUIRED_MARK },
    { label: 'Plain' },
    { label: 'Own class', labelFor: 'x', stacked: true, field: true, className: 'weather-place' },
  ];
  for (const { id, hidden, extra: below, labelExtra, ...row } of /** @type {any[]} */ (rows)) {
    const asString = { ...row, labelExtra: labelExtra ?? '', extra: below ?? '', control, attrs: { id, hidden } };
    const asTemplate = { ...row, id, hidden, control: foreign(control), ...(below ? { extra: foreign(below) } : {}), ...(labelExtra ? { labelExtra: foreign(labelExtra) } : {}) };
    const string = nodes(formRowHtml({ ...asString, variant: 'settings-setting-row' }));
    assert.ok(string.includes('settings-setting-row__control'), 'the string row is drawn');
    assert.equal(nodes(markupOf(settingRowTemplate(asTemplate))), string, row.label);
    assert.equal(nodes(markupOf(formRowTemplate(asTemplate))), nodes(formRowHtml(asString)), `${row.label}, in a dialog`);
  }
  const hint = (/** @type {string} */ text) => `<p class="settings-setting-row__description" id="p-hint">${text}</p>`;
  const switches = [
    { label: 'Push <b>', checked: true, description: 'Only & here', descriptionId: 'p-hint', attrs: { id: 'p', 'data-instant-save': true }, linked: 'p-hint', under: hint('Only &amp; here') },
    { label: 'Off', disabled: true, attrs: { id: 'p', 'aria-describedby': 'other' }, description: 'z', descriptionId: 'p-hint', linked: 'other', under: hint('z') },
    { label: 'Extra', extra, under: extra },
  ];
  for (const { extra: below, linked, under, ...row } of /** @type {any[]} */ (switches)) {
    const label = toggleRowHtml({ label: row.label, checked: row.checked, disabled: row.disabled, control: 'switch', attrs: { ...row.attrs, ...(linked ? { 'aria-describedby': linked } : {}) } });
    assert.equal(nodes(markupOf(settingSwitchRowTemplate({ ...row, ...(below ? { extra: foreign(below) } : {}) }))),
      nodes(`<div class="settings-setting-row settings-setting-row--switch">${label}${under}</div>`), row.label);
  }
});

// The switch of the navigation sheet is drawn again while it stands and holds the focus, so it is
// a template of its own; the row it draws is the one of toggleRowHtml().
test('switchTemplate draws the nodes of toggleRowHtml with a switch', async () => {
  const { switchTemplate } = await import('../public/settings/components.ts');
  const { toggleRowHtml } = await import('../public/components/toggle-row.ts');
  const { foreign } = await import('../public/utils/lit-draw.ts');
  const { parseHtml } = await import('./fake-dom.js');
  /** @param {any} node @returns {string} */
  const plain = (node) => {
    if (node.nodeType === 3) return String(node.textContent).trim();
    if (node.nodeType !== 1) return '';
    return `<${node.tag}${[...node.attrs].map(([k, v]) => ` ${k}="${v}"`).sort().join('')}>${[...node.childNodes].map(plain).join('')}</${node.tag}>`;
  };
  const nodes = (/** @type {string} */ markup) => plain(parseHtml(`<div>${markup}</div>`).children[0]);
  const input = '<input type="checkbox" role="switch" id="x" checked>';
  for (const row of [{ label: 'Push & <b>' }, { label: 'Quiet', labelVisible: false, className: 'settings-module-hide' }]) {
    const string = nodes(toggleRowHtml({ ...row, control: 'switch', checked: true, attrs: { id: 'x' } }));
    assert.ok(string.includes('toggle__track'), 'the string row is drawn');
    assert.equal(nodes(markupOf(switchTemplate({ ...row, input: foreign(input) }))), string, row.label);
  }
});

// --------------------------------------------------------
// R18 (2026-10-07): die Formularzeile - EIN Baustein fuer Einstellungen und
// Erfassungsdialoge (utils/form-row.ts, layout.css "Formularzeile")
// --------------------------------------------------------
test('R18: formRowHtml baut Etikett links / Wert rechts mit verknuepftem Etikett, die Einstellungszeile baut darauf', async () => {
  const { formRowHtml, formRowsHtml } = await import('../public/utils/form-row.ts');
  const row = formRowHtml({
    label: 'Art <b>', labelFor: 'kind', description: 'Nur & hier', descriptionId: 'kind-hint',
    control: '<select class="form-input" id="kind"></select>', field: true,
  });
  assert.match(row, /^<div class="form-row form-field"><div class="form-row__copy"><label class="form-row__label" for="kind">Art &lt;b&gt;<\/label>/,
    'das Etikett ist ein <label for> - und die Zeile die Fehlergruppe ihres Feldes');
  assert.match(row, /<p class="form-row__description" id="kind-hint">Nur &amp; hier<\/p><\/div><div class="form-row__control"><select class="form-input" id="kind"><\/select><\/div><\/div>$/);
  assert.match(formRowHtml({ label: 'x', labelId: 'l', stacked: true, wide: true }),
    /^<div class="form-row form-row--stacked form-row--wide"><div class="form-row__copy"><span class="form-row__label" id="l">x<\/span>/,
    'ohne labelFor ein benennbares <span> fuer aria-labelledby');
  assert.equal(formRowsHtml(['<i>a</i>', '', null, '<i>b</i>'], { attrs: { id: 'g' } }), '<div class="form-rows" id="g"><i>a</i><i>b</i></div>');
  // Die Einstellungszeile zeichnet dieselben Knoten (Fall "draw the nodes of the string rows" oben).
  // Dieselben Klassenpaare am Knoten (createSettingRow): test-settings-components-browser.js.
});

test('R18: ein zusammengesetztes Feld ist eine benannte Gruppe, jedes Teilfeld hat einen eigenen Namen', async () => {
  const { formCompositeHtml } = await import('../public/utils/form-row.ts');
  const pair = formCompositeHtml({
    labelledBy: 'bp-label',
    unit: 'mmHg',
    parts: [
      { id: 'sys', label: 'Systolisch', value: 120, placeholder: 120, attrs: { type: 'number', required: true } },
      { separator: '/' },
      { id: 'dia', label: 'Dia "stolisch"', attrs: { type: 'number' } },
    ],
  });
  assert.match(pair, /^<span class="form-composite" role="group" aria-labelledby="bp-label">/);
  assert.match(pair, /<input class="form-input form-composite__part" type="number" required id="sys" aria-label="Systolisch" placeholder="120" value="120">/);
  assert.match(pair, /<span class="form-composite__sep" aria-hidden="true">\/<\/span>/, 'der Trenner ist Dekor');
  assert.match(pair, /<input class="form-input form-composite__part" type="number" id="dia" aria-label="Dia &quot;stolisch&quot;" aria-describedby="dia-unit">/,
    'die Einheit beschreibt das letzte Teilfeld');
  assert.match(pair, /<span class="form-composite__unit" id="dia-unit">mmHg<\/span><\/span>$/);
  // Ein Wort als Suffix IST das Etikett seines Teilfelds; ein einzelnes Feld ohne Gruppe bleibt ohne Rolle.
  const dur = formCompositeHtml({ labelledBy: 'd', parts: [{ id: 'h', label: 'Stunden', suffix: 'Stunden', suffixIsLabel: true }] });
  assert.match(dur, /<input class="form-input form-composite__part" type="text" id="h"><label class="form-composite__unit" for="h">Stunden<\/label>/);
  const single = formCompositeHtml({ parts: [{ id: 'p', suffix: '/min' }] });
  assert.match(single, /^<span class="form-composite"><input class="form-input form-composite__part" type="text" id="p" aria-describedby="p-suffix"><span class="form-composite__unit" id="p-suffix">\/min<\/span><\/span>$/);
});

test('R18: die Formularzeile - randlose Auswahl mit Zeichen, Etikett bricht, Wert bleibt, schmal stapelt sie', () => {
  const { css, el: row } = first('health', '.form-rows > .form-row:not(.form-row--wide)');
  const rows = /** @type {El} */ (row.parentElement);
  const read = (/** @type {El} */ el, /** @type {string} */ prop, env = PHONE, /** @type {any} */ more = {}) => val(css, el, prop, env, more);
  assert.equal(read(rows, 'container'), 'form-rows / inline-size', 'die Zeile misst ihren Traeger');
  assert.deepEqual(['background', 'background-color', 'border-radius', 'box-shadow'].map((prop) => read(rows, prop)), [null, null, null, null], 'im Dialog kein Kasten im Kasten');
  assert.equal(read(rows.children[1], 'border-top'), `1px solid ${token('--color-border-subtle')}`, 'Haarlinie zwischen den Zeilen');
  assert.equal(read(row, 'grid-template-columns'), 'minmax(0, 1fr) auto');
  assert.equal(read(row, 'min-height'), token('--target-lg'));
  const label = /** @type {El} */ (row.querySelector('.form-row__label'));
  assert.deepEqual([read(label, 'overflow-wrap'), read(label, 'hyphens')], ['anywhere', 'auto'], 'das Etikett bricht an der Silbe');
  const control = /** @type {El} */ (row.querySelector('.form-row__control'));
  assert.deepEqual([read(control, 'white-space'), read(control, 'max-inline-size')], ['nowrap', '62cqi'], 'der Wert bleibt einzeilig');
  // Gestapelt wird nach der Breite des Traegers: alle unter 20rem, breite Bedienelemente schon unter 26rem.
  const wide = elementOf('<div class="form-rows"><div class="form-row form-row--wide"></div></div>', '.form-row');
  const columns = (/** @type {El} */ el, /** @type {number} */ width) => read(el, 'grid-template-columns', PHONE, { containers: { 'form-rows': width } });
  assert.deepEqual([[row, 300], [row, 400], [wide, 400], [wide, 430]].map(([el, width]) => columns(/** @type {El} */ (el), /** @type {number} */ (width))),
    ['minmax(0, 1fr)', 'minmax(0, 1fr) auto', 'minmax(0, 1fr)', 'minmax(0, 1fr) auto']);
  // Die randlose Auswahl: dieselbe im Dialog und in den Einstellungen.
  const settings = first('settings-module-calendar', '.form-row__control > select.form-input');
  const dialog = elementOf('<div class="form-rows"><div class="form-row"><div class="form-row__control"><select class="form-input"></select></div></div></div>', 'select');
  for (const [sheet, el] of /** @type {[typeof css, El][]} */ ([[settings.css, settings.el], [css, dialog]])) {
    const of = (/** @type {string} */ prop, env = PHONE, /** @type {any} */ more = {}) => val(sheet, el, prop, env, more);
    assert.deepEqual([of('border-color'), of('background-color'), of('color')], ['transparent', 'transparent', token('--color-text-secondary')], nameOf(el));
    assert.equal(of('background-image'), token('--field-chevron'), 'das Zeichen des Feldkanons bleibt: es traegt die 3:1 als Erkennungsmerkmal');
    assert.equal(of('border-color', PHONE, { state: touched(el, 'focus') }), token('--color-accent'), 'der Fokus zeichnet die Akzentkante');
    assert.match(of('background-position') ?? '', /^right 0(?:px)? center$/);
    assert.equal(of('min-height'), token('--target-lg'), 'am Finger 48px');
  }
  const rtl = elementOf('<html dir="rtl"><body><div class="form-row__control"><select class="form-input"></select></div></body></html>', 'select');
  assert.match(read(rtl, 'background-position') ?? '', /^left 0(?:px)? center$/);
  // Das Zeichen haelt 3:1 auf den Flaechen, auf denen eine Zeile steht.
  for (const theme of ['light', 'dark']) {
    const html = elementOf(`<html data-theme="${theme}"></html>`, 'html');
    const at = (/** @type {string} */ name) => css.resolve(`var(${name})`, html, { env: PHONE });
    const stroke = `#${/stroke='%23([0-9A-Fa-f]{6})'/.exec(at('--field-chevron'))?.[1]}`;
    for (const ground of ['--color-surface', '--color-surface-2', '--color-bg']) assert.ok(Number(contrastRatio(stroke, at(ground))) >= 3, `${theme}: ${stroke} auf ${ground} ${at(ground)}`);
  }
});

test('R17: keine Abschnittsueberschrift steht in einem Blatt zweimal ("Termine", "Zyklus")', async () => {
  const { SETTINGS_SECTIONS } = await import('../public/settings/registry.ts');
  const rendered = await probeSheets();
  const bySheet = new Map();
  for (const section of SETTINGS_SECTIONS) {
    const titles = [...(rendered.get(section.id) ?? '').matchAll(/class="settings-section__title"[^>]*>([^<]*)</g)].map((m) => m[1].trim());
    bySheet.set(section.sheetId, [...(bySheet.get(section.sheetId) ?? []), ...titles]);
  }
  const doubled = [];
  let seen = 0;
  for (const [sheetId, titles] of bySheet) {
    seen += titles.length;
    for (const title of new Set(titles)) {
      if (titles.filter((entry) => entry === title).length > 1) doubled.push(`${sheetId}: "${title}"`);
    }
  }
  assert.ok(seen >= 20, `nur ${seen} Abschnittsueberschriften gesehen`);
  assert.deepEqual(doubled, [], 'zwei gleiche Ueberschriften auf einer Ebene: die Sprungmarke und der Screenreader koennen sie nicht unterscheiden');
});

// R19 (Critique 2026-10-16, Modulblatt Gesundheit): "Zyklus-Tab" ist
// veraltet - die Gesundheit hat Bereiche, keine Reiter -, und die Suche nach
// "Zyklus" fand zweimal "Zyklus-Tab anzeigen" (fuer mich, fuer den Haushalt).
test('R19: das Gesundheitsblatt spricht vom Zyklus, nicht vom Tab, und die beiden Schalter heissen verschieden', async () => {
  const locales = (await import('node:fs')).readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'));
  const keys = ['healthCycleEnableLabel', 'healthCyclePersonalLabel', 'healthCycleHint', 'healthCyclePersonalHint', 'healthCyclePersonalHouseholdOff', 'sheetHealthDescription'];
  for (const file of locales) {
    const json = JSON.parse(await readFile(new URL(`../public/locales/${file}`, import.meta.url), 'utf8'));
    assert.notEqual(json.settings.healthCycleEnableLabel, json.settings.healthCyclePersonalLabel, `${file}: zwei gleiche Treffer in der Suche`);
    if (file === 'de.json' || file === 'en.json') {
      for (const key of keys) assert.doesNotMatch(json.settings[key], /\btab\b|-Tab/i, `${file} ${key}: ${json.settings[key]}`);
    }
  }
});

// R19 (Critique 2026-10-16, "Geraete-Einstellungen buendeln"): alles, was nur
// fuer dieses Geraet gilt, steht im Blatt "Dieses Geraet" - nicht verstreut.
test('R19: Wand-Modus und Bildschirmschoner stehen im Blatt "Dieses Geraet"', async () => {
  const section = SETTINGS_SECTIONS.find((s) => s.id === 'device-display');
  assert.ok(section, 'der Abschnitt device-display fehlt');
  assert.equal(section.sheetId, 'personal-device');
  assert.equal(section.props?.part, 'device');
  assert.ok(section.options);
  const appearance = SETTINGS_SECTIONS.find((s) => s.id === 'personal-appearance');
  assert.ok(appearance?.options);
  for (const key of ['settings.wallModeLabel', 'settings.screensaverIdleLabel', 'settings.screensaverNightOnlyLabel', 'settings.screensaverClockLabel', 'settings.screensaverCoverLabel']) {
    // Eine Option ist ein Schluessel oder ein Objekt mit `key` (R23: `synonyms`).
    const keyOf = (o) => (typeof o === 'string' ? o : o.key);
    assert.ok(section.options.map(keyOf).includes(key), `${key} im Geraete-Abschnitt`);
    assert.ok(!appearance.options.map(keyOf).includes(key), `${key} nicht mehr unter Darstellung`);
  }
});

// R19 (Critique 2026-10-16, Einstellungen B7 "EIN Formular-Dialekt"): ein
// Blatt fuehrt seine Einstellungen als Zeilen im Traeger (settingRowTemplate),
// nicht als gestapelte Felder unter Etiketten in einer Karte. Umgestellt:
// Kueche (Schritt 5) und E-Mail (SMTP). Die Liste waechst je umgestelltem Blatt.
test('R19: die Einstellungen sprechen den Zeilen-Dialekt - Zeilen in einem Traeger statt gestapelter Felder', () => {
  // In jedem GEZEICHNETEN Zustand, ohne den Kopf mit Bild (Mitglied bearbeiten). Kein Abzug zeichnet die Zeilen von
  // modules-install und die Dialoge fuer Passkeys und Zwei-Faktor, die noch gestapelte Felder tragen.
  const stacked = drawing('.form-group', (m) => m.page.startsWith('settings'))
    .flatMap(({ m, els }) => els.filter((el) => !el.closest('.settings-profile-editor')).map((el) => `${m.page}/${m.state} ${nameOf(el)}`));
  assert.deepEqual(stacked, []);
  const pages = new Set(drawing('.row-carrier.settings-group > .settings-setting-row').map(({ m }) => m.page));
  for (const sheet of ['admin-email', 'admin-backup', 'admin-integrations', 'admin-api', 'admin-system', 'module-documents', 'module-calendar', 'module-calendar-sync', 'module-kitchen', 'module-schedule', 'module-tasks']) {
    assert.ok(pages.has(`settings-${sheet}`), `${sheet}: Zeilen im Traeger`);
  }
  const { css, el: group } = first('settings-admin-backup', '.settings-card .row-carrier.settings-group');
  assert.deepEqual([val(css, group, 'background', PHONE), val(css, group, 'box-shadow', PHONE)], ['none', 'none'], 'keine Karte in der Karte');
  const flush = elementOf('<div class="settings-card"><div class="row-carrier settings-group"><div class="settings-setting-row settings-setting-row--switch"><label class="toggle-row toggle-row--switch"></label></div></div></div>', 'label');
  assert.match(val(settingsCss(), flush, 'padding-inline', PHONE) ?? '', /^0(?:px)?$/, 'eine Schalterzeile fluchtet in der Karte');
  // Eine verborgene Zeile bleibt verborgen (D13: eine Regel fuer jedes [hidden]).
  for (const cls of ['form-row', 'row-carrier', 'settings-setting-row']) {
    assert.equal(val(settingsCss(), elementOf(`<div class="${cls}" hidden></div>`, 'div'), 'display', PHONE), 'none', cls);
  }
});

// Eigenes Modul hinzufuegen (modules-install): ein adminOnly-Blatt am Ende des
// Modul-Bereichs, die Fehler des Servers in der UI-Sprache, die Groessen-
// pruefung vor dem Hochladen und die Herkunft eines Drittmoduls in Aktive Module.
test('Eigenes Modul hinzufuegen: adminOnly, am Ende, Fehler je reason lokalisiert', async () => {
  const leaf = SETTINGS_LEAVES.find((entry) => entry.id === 'modules-install');
  assert.ok(leaf, 'das Blatt existiert');
  assert.equal(leaf.domainId, 'modules');
  assert.equal(leaf.placement, 'end');
  assert.deepEqual(settingsSheetSections(leaf, admin).map((section) => section.adminOnly), [true]);
  assert.equal(findSettingsLeaf('/settings/modules/install', member), null, 'Mitglieder sehen es nicht');

  const { installErrorText, zipFileProblem, installQuery } = await import('/settings/pages/modules-install.ts');
  assert.equal(installErrorText({ status: 400, data: { reason: 'bad_url', error: 'x' } }), 'settings.installModuleErrorBadUrl');
  assert.equal(installErrorText({ status: 503, data: { reason: 'not_writable' } }), 'settings.installModuleErrorNotWritable');
  assert.equal(installErrorText({ status: 429, data: { reason: 'install_rate_limited', error: 'Too many' } }),
    'settings.installModuleErrorTooManyAttempts', 'das eigene Ratenlimit hat seinen eigenen reason');
  assert.equal(installErrorText({ status: 429, data: { error: 'Too many' } }), 'settings.installModuleErrorTooManyAttempts',
    'ein 429 ohne reason (Proxy davor) liest sich trotzdem als "zu oft"');
  // GitHubs Limit: ohne resetAt der allgemeine Satz, mit resetAt die Uhrzeit.
  assert.equal(installErrorText({ status: 429, data: { reason: 'rate_limited' } }), 'settings.installModuleErrorRateLimited');
  assert.match(installErrorText({ status: 429, data: { reason: 'rate_limited', resetAt: '2030-01-01T12:34:00.000Z' } }),
    /^settings\.installModuleErrorRateLimitedUntil\{"time":/);
  assert.equal(installErrorText({ status: 429, data: { reason: 'rate_limited', resetAt: 'kaputt' } }), 'settings.installModuleErrorRateLimited');
  for (const [reason, key] of [
    ['ref_not_found', 'installModuleErrorRefNotFound'],
    ['not_a_module', 'installModuleErrorNotAModule'],
    ['module_session_required', 'installModuleErrorSessionRequired'],
    // Review Runde 3: der Schalter des Betreibers (403) hat seinen eigenen
    // Satz. Runde 4: ein von Hand kopierter Ordner (409 not_web_installed)
    // wird auch nicht mehr ERSETZT - beim Installieren sagt der Satz "Ordner
    // entfernen, dann neu installieren", beim Loeschen nur "Ordner entfernen".
    ['module_web_install_disabled', 'installModuleErrorWebInstallDisabled'],
    ['not_web_installed', 'installModuleErrorNotWebInstalled'],
    ['unsupported_encoding', 'installModuleErrorUnsupportedEncoding'],
    ['not_found', 'moduleDeleteErrorNotFound'],
    ['bad_id', 'moduleDeleteErrorBadId'],
  ]) {
    assert.equal(installErrorText({ status: 400, data: { reason, error: 'English' } }), `settings.${key}`, reason);
  }
  const { deleteErrorText } = await import('/settings/module-install-errors.ts');
  assert.equal(deleteErrorText({ status: 409, data: { reason: 'not_web_installed', error: 'English' } }),
    'settings.moduleDeleteErrorNotWebInstalled', 'beim Loeschen der Satz ohne "dann neu installieren"');
  for (const reason of ['not_found', 'bad_id', 'not_a_module', 'busy', 'module_web_install_disabled']) {
    assert.equal(deleteErrorText({ status: 400, data: { reason, error: 'English' } }),
      installErrorText({ status: 400, data: { reason, error: 'English' } }), `${reason}: sonst dieselbe Abbildung`);
  }
  // Ein unbekannter Grund: der allgemeine Satz, nie der Text des Servers (#1909).
  assert.equal(deleteErrorText({ status: 400, data: { reason: 'new_thing', error: 'Server says' } }), 'settings.installModuleErrorGeneric');
  // Welche Abbildung Schalter und Loeschen in Aktive Module nehmen, misst
  // test:settings-module-lists-browser an der Meldung (#1671, #1909).
  assert.equal(installErrorText({ status: 400, data: { reason: 'new_thing', error: 'Server says' }, message: 'Server says' }),
    'settings.installModuleErrorGeneric', 'ein unbekannter reason bekommt den allgemeinen Satz, nie den Text des Servers (#1909)');
  assert.equal(installErrorText(Object.assign(new Error('Failed to fetch'), { status: 0 })), 'common.errorOfflineMutation',
    'ohne Netz der Satz dafuer, nicht der des Browsers');
  assert.equal(installErrorText({ status: 403, data: { error: 'Forbidden.' } }), 'common.errorNoPermission');
  assert.equal(installErrorText({}), 'settings.installModuleErrorGeneric');
  // `bad_manifest` behaelt die Angabe des Loaders - eingesetzt in den eigenen Satz.
  assert.match(installErrorText({ status: 400, data: { reason: 'bad_manifest', error: 'module.json is not a valid JSON object.' } }),
    /^settings\.installModuleErrorBadManifest\{"detail":"module\.json is not a valid JSON object\."\}$/);

  assert.equal(zipFileProblem({ name: 'm.ZIP', size: 1024 }, 20), null);
  assert.equal(zipFileProblem({ name: 'm.tar.gz', size: 1024 }, 20), 'settings.installModuleFileNotZip');
  assert.match(zipFileProblem({ name: 'm.zip', size: 21 * 1024 * 1024 }, 20), /^settings\.installModuleFileTooLarge/);

  assert.equal(installQuery({}), '');
  assert.equal(installQuery({ overwrite: true, path: 'plugins/a b' }), '?overwrite=1&path=plugins%2Fa+b');
  // Die Wurzel als Kandidat ist path='' - und der muss ankommen, nicht wegfallen.
  assert.equal(installQuery({ path: '' }), '?path=');
  assert.equal(installQuery({ overwrite: true, path: '' }), '?overwrite=1&path=');

  const { moduleSourceText } = await import('/settings/pages/modules-active/module-details.ts');
  assert.equal(moduleSourceText(null), 'settings.moduleSourceManual', 'ohne Metadaten: von Hand kopiert');
  assert.equal(moduleSourceText({ source: 'zip' }), 'settings.moduleSourceZip');
  assert.match(moduleSourceText({ source: 'github', url: 'https://github.com/o/r', ref: 'v1' }), /^settings\.moduleSourceGithub.*github\.com\/o\/r @ v1/);
});

// Review Runde 1: Fokus nach Loeschen und nach "Ausgewaehltes installieren",
// Kandidaten veralten mit der Adresse, der Fehler steht einmal, und ein
// nicht dauerhafter Modulordner wird angesagt.
test('Eigenes Modul: Fokus, veraltete Kandidaten, ein Fehler, Persistenz-Hinweis', async () => {
  const { focusAfterModuleDelete } = await import('/settings/pages/modules-active.ts');
  let focused = null;
  const el = (attrs = {}) => ({
    ...attrs,
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    focus() { focused = this; },
  });
  // Loeschen ist ein Eintrag im Mehr-Knopf der Zeile (row-danger-visible); der
  // Eintrag steht im geschlossenen Menue, also geht der Fokus auf den
  // Mehr-Knopf des Nachbarn (popovertarget = Panel-ID des Zeilenmenues).
  const rows = ['a-mod', 'c-mod'].map((id) => el({ popovertarget: `module-menu-${id}` }));
  const heading = el({ tag: 'h3' });
  const container = {
    querySelector: (sel) => {
      if (/data-module-section/.test(sel)) return heading;
      const id = /^\[popovertarget="([^"]+)"\]$/.exec(sel)?.[1];
      return rows.find((row) => row.popovertarget === id) ?? null;
    },
  };
  // b-mod wurde geloescht; Nachbarn in Reihenfolge: naechster c-mod, dann a-mod.
  assert.equal(focusAfterModuleDelete(container, ['c-mod', 'a-mod']), rows[1]);
  assert.equal(focused, rows[1], 'der Mehr-Knopf der naechsten Zeile');
  assert.equal(focusAfterModuleDelete(container, ['gone', 'a-mod']), rows[0], 'sonst der vorigen');
  const empty = { querySelector: (sel) => (/data-module-section/.test(sel) ? heading : null) };
  assert.equal(focusAfterModuleDelete(empty, ['x']), heading, 'das letzte Modul: die Gruppenueberschrift');
  assert.equal(heading.attributes.tabindex, '-1', 'fokussierbar, ohne in die Tab-Folge zu geraten');

  // Eine neue Adresse verwirft die Kandidaten der alten, und nach "Ausgewaehltes installieren"
  // steht der Fokus auf "Aktive Module oeffnen": test:settings-module-lists-browser.

  // Verhalten statt Quelltext: die reinen Helfer der Seite (Review Runde 2).
  const {
    successStatus, replaceConfirmText, candidateInstallOptions, installPageStatus,
  } = await import('/settings/pages/modules-install.ts');

  // Review Runde 3: drei Gruende, keine Knoepfe zu zeigen, in der Reihenfolge
  // ihrer Haerte - schreibgeschuetzt vor Schalter aus vor nicht dauerhaft.
  // Nur ein sicheres `false` zaehlt; `null`/fehlend heisst "unbekannt".
  assert.equal(installPageStatus({ writable: true, persistent: true, webInstall: true }), null);
  assert.equal(installPageStatus({ writable: true, persistent: null, webInstall: true }), null, 'unbekannt bleibt still');
  assert.equal(installPageStatus({ writable: true, persistent: true }), null, 'ein aelterer Server ohne webInstall');
  assert.equal(installPageStatus(undefined), null);
  assert.equal(installPageStatus({ writable: false, persistent: true, webInstall: true }), 'not_writable');
  assert.equal(installPageStatus({ writable: true, persistent: true, webInstall: false }), 'web_install_off',
    'MODULES_ALLOW_WEB_INSTALL nicht gesetzt: der Weg von Hand, wie schreibgeschuetzt');
  assert.equal(installPageStatus({ writable: true, persistent: false, webInstall: true }), 'not_persistent',
    'Umbrel / Container ohne Volume: kein Hinweis mehr ueber den Knoepfen, sondern keine Knoepfe');
  assert.equal(installPageStatus({ writable: false, persistent: false, webInstall: false }), 'not_writable',
    'schreibgeschuetzt hilft auch der Schalter nicht');
  assert.equal(installPageStatus({ writable: true, persistent: false, webInstall: false }), 'web_install_off',
    'der Schalter erklaert mehr als das fehlende Volume');

  // Erfolg: das Modul ist aus - neu installiert oder ersetzt, denn jedes
  // Ersetzen nimmt die Freigabe zurueck (kein disabledForReview mehr).
  assert.equal(successStatus({ replaced: false }), 'settings.installModuleSuccessDisabled');
  assert.equal(successStatus({ replaced: true }), 'settings.installModuleSuccessReplaced');
  assert.equal(successStatus({ replaced: true, disabledForReview: false, disabledReason: null }),
    'settings.installModuleSuccessReplaced', 'ein aelterer Server mit den alten Feldern aendert nichts');
  assert.equal(successStatus(undefined), 'settings.installModuleSuccessDisabled');

  // Rueckfrage bei 409 exists: das Detail sagt vorher, was das Ersetzen tut -
  // immer dasselbe, denn jedes Ersetzen schaltet aus.
  const ask = replaceConfirmText({
    existing: { id: 'demo', name: 'Demo', version: '1.0.0' },
    incoming: { id: 'demo', version: '2.0.0' },
  });
  assert.match(ask.question, /^settings\.installModuleReplaceConfirm\{"name":"Demo","from":"1\.0\.0","to":"2\.0\.0"\}$/);
  assert.equal(ask.detail, 'settings.installModuleReplaceDetail');
  assert.equal(replaceConfirmText({ existing: { id: 'demo' }, sourceChanged: true, replaceDisabledReason: 'zip_replace' }).detail,
    'settings.installModuleReplaceDetail', 'die alten Felder eines aelteren Servers aendern das Detail nicht');
  assert.match(replaceConfirmText({ existing: { id: 'demo' } }).question, /"name":"demo".*"from":"settings\.installModuleVersionUnknown".*"to":"settings\.installModuleVersionNew"/);
  // Kandidat waehlen: der Pfad kommt an, '' (Wurzel) eingeschlossen, die
  // uebrigen Optionen (overwrite) bleiben.
  assert.deepEqual(candidateInstallOptions({ overwrite: true }, { path: 'mods/a' }), { overwrite: true, path: 'mods/a' });
  assert.deepEqual(candidateInstallOptions({}, { path: '' }), { path: '' });
  assert.deepEqual(candidateInstallOptions({}, undefined), { path: '' });

  // Loeschen nur fuer Kennungen, die DELETE auch annimmt (sonst 400 bad_id).
  const { isDeletableModuleId, isDeletableModule, deleteOffered } = await import('/settings/pages/modules-active.ts');
  const { installedByText } = await import('/settings/pages/modules-active/module-details.ts');
  assert.equal(isDeletableModuleId('solar-panel'), true);
  for (const bad of ['Bad_ID', 'ab', '-lead', 'trail-', 'a'.repeat(65), '', null, undefined]) {
    assert.equal(isDeletableModuleId(bad), false, String(bad));
  }
  assert.equal(isDeletableModuleId('a'.repeat(64)), true);

  // Review Runde 3: ... UND nur fuer Module mit Installationsdatensatz. Einen
  // von Hand kopierten Ordner lehnt DELETE mit 409 not_web_installed ab - also
  // kein Knopf, die Details sagen "Auf den Server kopiert".
  const record = { source: 'zip', installedAt: '2026-10-02T09:15:00.000Z' };
  assert.equal(isDeletableModule({ id: 'solar-panel', install: record }), true);
  assert.equal(isDeletableModule({ id: 'solar-panel' }), false, 'ohne Datensatz: von Hand kopiert');
  assert.equal(isDeletableModule({ id: 'solar-panel', install: null }), false);
  assert.equal(isDeletableModule({ id: 'solar-panel', install: 'yes' }), false, 'ein Datensatz ist ein Objekt');
  assert.equal(isDeletableModule({ id: 'Bad_ID', install: record }), false, 'die Kennung zaehlt weiterhin');
  assert.equal(isDeletableModule(null), false);

  // Review Runde 4: ... UND nur, solange der Server das Loeschen annimmt. Mit
  // nicht gesetztem MODULES_ALLOW_WEB_INSTALL (der Normalfall) endete jeder
  // Klick in 403 module_web_install_disabled; das Blatt liest deshalb wie das
  // Install-Blatt GET /modules/install/info. Nur ein sicheres webInstall:true
  // zaehlt, writable:false sperrt, unbekannt (null, aelterer Server) heisst
  // kein Knopf; persistent spielt keine Rolle.
  assert.equal(deleteOffered({ webInstall: true, writable: true, persistent: true }), true);
  assert.equal(deleteOffered({ webInstall: true, writable: null, persistent: false }), true, 'persistent und unbekanntes writable sperren nicht');
  assert.equal(deleteOffered({ webInstall: true }), true);
  assert.equal(deleteOffered({ webInstall: true, writable: false }), false, 'schreibgeschuetzt: 503');
  assert.equal(deleteOffered({ webInstall: false, writable: true }), false, 'Schalter aus: 403');
  assert.equal(deleteOffered({ writable: true }), false, 'ohne webInstall (aelterer Server): unbekannt');
  assert.equal(deleteOffered({ webInstall: 'true' }), false, 'nur ein echtes true');
  assert.equal(deleteOffered(null), false);
  assert.equal(deleteOffered(undefined), false);
  // Dass die Zeile genau diese Entscheidung nimmt, das Loeschen als Eintrag im Mehr-Knopf steht und
  // ein Fehler von /modules/install/info kein Ladefehler ist: test:settings-module-lists-browser.

  // Details "Installiert von": der Name aus der Admin-Liste; null ist ein
  // geloeschtes Konto; fehlt das Feld (aelterer Server, kein Datensatz), keine Zeile.
  assert.equal(installedByText({ ...record, installedByName: 'Anna' }), 'Anna');
  assert.equal(installedByText({ ...record, installedByName: '  Anna  ' }), 'Anna');
  assert.equal(installedByText({ ...record, installedByName: null }), 'settings.moduleDetailFormerMember');
  assert.equal(installedByText({ ...record, installedByName: '' }), 'settings.moduleDetailFormerMember', 'ein leerer Name ist kein Name');
  assert.equal(installedByText(record), null, 'ohne das Feld keine Zeile');
  assert.equal(installedByText(null), null);
});

// #2064, DECISIONS 15: Yuvomi prueft fremden Code nicht, also sagen es die Details auch nicht - die Pruefung ist die des Admins.
// Die Zeilen stehen vollzaehlig hier: jede weitere ist rot, wie auch immer sie heisst.
test('#2064: die Details eines Moduls von GitHub nennen Herkunft und Commit, aber nirgends geprueft oder vertrauenswuerdig', async () => {
  /** @type {string} */
  const path = '/settings/pages/modules-active/module-details.ts';
  const { moduleDetails } = await import(path);
  const g = /** @type {any} */ (globalThis);
  const prev = g.document;
  g.document = litDocument;
  try {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const details = moduleDetails({ id: 'probe', version: '1.0.0', description: 'Beschreibung', approved: true, install: {
      source: 'github', url: 'https://github.com/owner-1/repo', ref: 'main', commit: sha, previousCommit: 'f'.repeat(40),
      approved: true, verified: true, installedAt: '2026-01-02T10:00:00.000Z', installedByName: 'Ana',
    } });
    assert.deepEqual([...details.querySelectorAll('.settings-info-label')].map((el) => el.textContent.trim()), ['Id', 'Version', 'Description', 'Source', 'Commit', 'Changes', 'InstalledAt', 'InstalledBy', 'Folder']
      .map((name) => `settings.moduleDetail${name}`));
    // Der Loader zeichnet Schluessel statt Texte: genau diese stehen in den Details.
    const keys = [...new Set(details.outerHTML.match(/settings\.\w+/g))].sort();
    assert.deepEqual(keys, ['settings.moduleCommitCopy', 'settings.moduleCommitOpen', 'settings.moduleCompareLink', 'settings.moduleDetailChanges', 'settings.moduleDetailCommit',
      'settings.moduleDetailDescription', 'settings.moduleDetailFolder', 'settings.moduleDetailId', 'settings.moduleDetailInstalledAt', 'settings.moduleDetailInstalledBy',
      'settings.moduleDetailSource', 'settings.moduleDetailVersion', 'settings.moduleDetailsToggle', 'settings.moduleSourceGithub']);
    for (const [locale, claim] of /** @type {[string, RegExp][]} */ ([['de', /gepr(ü|ue)ft|verifi|vertrau|sicher/i], ['en', /verif|trust|checked|safe|secure/i]])) {
      const texts = JSON.parse(await readFile(new URL(`../public/locales/${locale}.json`, import.meta.url), 'utf8'));
      for (const key of keys) assert.doesNotMatch(texts.settings[key.slice('settings.'.length)], claim, `${locale} ${key}`);
    }
    assert.doesNotMatch(details.outerHTML, /verified|shield|badge/i, 'auch kein Zeichen und kein Etikett');
  } finally {
    g.document = prev;
  }
});

// #2064: die Details nennen den Commit, der WIRKLICH installiert ist (kurz,
// verlinkt, kopierbar), und nach einem Ersetzen aus demselben Repository den
// Vergleich alt..neu auf GitHub. Links nur aus geprueften Teilen; ein ZIP, ein
// Datensatz ohne Commit und alles Verdorbene ergibt keine Zeile.
test('#2064: Commit und Vergleich in den Details eines Moduls von GitHub', async () => {
  // Der Pfad als Wert: tsc loest die Browser-Adresse nicht auf (TS2307), der Loader schon.
  /** @type {string} */
  const { githubCommitLinks, copyCommit, commitValueElement } = await import('/settings/pages/modules-active/module-details.ts');
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const old = 'fedcba9876543210fedcba9876543210fedcba98';
  const gh = { source: 'github', url: 'https://github.com/owner-1/repo.js', ref: 'main', commit: sha, approved: false };

  assert.deepEqual(githubCommitLinks(gh), {
    commit: sha,
    short: '0123456',
    commitUrl: `https://github.com/owner-1/repo.js/commit/${sha}`,
    compareUrl: null,
  }, 'nach einer neuen Installation: der Commit, kein Vergleich');
  assert.equal(githubCommitLinks({ ...gh, previousCommit: old }).compareUrl,
    `https://github.com/owner-1/repo.js/compare/${old}..${sha}`,
    'nach dem Ersetzen: alt..neu - zwei Punkte vergleichen die beiden Fassungen selbst, drei die Merge-Base (Codex auf #2849: Rueckweg und Branchwechsel zeigten sonst den falschen Diff)');
  assert.equal(githubCommitLinks({ ...gh, previousCommit: sha }).compareUrl, null, 'derselbe Commit: nichts zu vergleichen');
  assert.equal(githubCommitLinks({ ...gh, previousCommit: 'HEAD~1' }).compareUrl, null);
  assert.equal(githubCommitLinks({ ...gh, previousCommit: `${old}/../x` }).compareUrl, null, 'ein alter Commit mit Pfad dahinter');
  assert.equal(githubCommitLinks({ ...gh, previousCommit: `${old}0` }).compareUrl, null, '41 Hex-Zeichen sind kein Commit');
  assert.equal(githubCommitLinks({ ...gh, previousCommit: old.toUpperCase() }).compareUrl, null, 'der Server schreibt klein; alles andere ist kein Commit');

  // Keine Zeile statt eines falschen Links.
  /** @type {Array<[string, any]>} */
  const broken = [
    ['ZIP', { source: 'zip', commit: sha }],
    ['von Hand kopiert', null],
    ['aelterer Datensatz ohne Commit', { ...gh, commit: null }],
    ['Commit zu kurz', { ...gh, commit: sha.slice(0, 39) }],
    ['Commit mit Pfad', { ...gh, commit: `${sha.slice(0, 39)}/` }],
    ['Commit mit Pfad dahinter', { ...gh, commit: `${sha}/../x` }],
    ['41 Hex-Zeichen', { ...gh, commit: `${sha}0` }],
    ['Commit gross', { ...gh, commit: sha.toUpperCase() }],
    ['keine URL', { ...gh, url: null }],
    ['anderer Host', { ...gh, url: 'https://gitlab.com/o/r' }],
    ['Unterdomain', { ...gh, url: 'https://github.com.evil.example/o/r' }],
    ['http', { ...gh, url: 'http://github.com/o/r' }],
    ['javascript:', { ...gh, url: 'javascript:alert(1)//github.com/o/r' }],
    ['Pfad dahinter', { ...gh, url: 'https://github.com/o/r/../../evil' }],
    ['Query', { ...gh, url: 'https://github.com/o/r?x=1' }],
    ['Punkt-Repo', { ...gh, url: 'https://github.com/o/..' }],
    ['Owner mit Bindestrich vorn', { ...gh, url: 'https://github.com/-o/r' }],
  ];
  for (const [why, install] of broken) {
    assert.equal(githubCommitLinks(install), null, why);
  }

  // Kopieren: der VOLLE Commit. Ohne navigator.clipboard (http im Heimnetz)
  // zeigt ein Feld ihn markiert, und execCommand kopiert die Markierung. Das
  // Feld steht NEBEN dem Link (#3309): im Link oeffnet langes Druecken auf dem
  // Telefon das Link-Menue statt der Textauswahl. Der Link bleibt, wie er ist.
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const g = /** @type {any} */ (globalThis);
  const prev = { window: g.window, document: g.document };
  const doc = /** @type {any} */ (litDocument);
  const setNavigator = (/** @type {unknown} */ value) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  /** @type {string[]} */
  const steps = [];
  let execResult = true;
  g.document = doc;
  // Was die Markierung im Moment des Kopierens ist: das Feld mit dem Fokus und sein Wert.
  doc.execCommand = (/** @type {string} */ cmd) => { steps.push(`${cmd} ${doc.activeElement?.tag} ${doc.activeElement?.value}`); return execResult; };
  /** @type {string[][]} */
  const toasts = [];
  g.window = { yuvomi: { showToast: (/** @type {string[]} */ ...args) => { toasts.push(args); } } };
  /** @type {any} */
  let wrap = null;
  try {
    /** @type {string[]} */
    const written = [];
    wrap = commitValueElement(githubCommitLinks(gh));
    doc.body.appendChild(wrap);
    const [link, button] = wrap.children;
    const press = async () => { button.click(); await new Promise((resolve) => { setTimeout(resolve, 0); }); };
    const linkBefore = link.outerHTML;
    assert.equal(link.href, `https://github.com/owner-1/repo.js/commit/${sha}`, 'der kurze Commit fuehrt zum vollen auf GitHub');
    assert.deepEqual([link.textContent, link.getAttribute('aria-label')], ['0123456', 'settings.moduleCommitOpen{"commit":"0123456"}'],
      'der Name des Links enthaelt den sichtbaren kurzen Commit (WCAG 2.5.3)');
    const shown = () => wrap.children.slice(2);

    setNavigator({ clipboard: { writeText: async (/** @type {string} */ text) => { written.push(text); } } });
    await press();
    assert.deepEqual(written, [sha], 'in die Zwischenablage kommt der volle Commit');
    assert.deepEqual(shown(), [], 'mit der Zwischenablage kommt kein Feld dazu');
    assert.deepEqual(steps, [], 'und nichts wird markiert');

    setNavigator({ clipboard: { writeText: async () => { throw new Error('denied'); } } });
    execResult = false;
    await press();
    assert.deepEqual(steps.splice(0), [`copy input ${sha}`]);
    const [field] = shown();
    assert.equal(field.value, sha, 'scheitert beides, steht der volle Commit markiert zum Kopieren von Hand');
    assert.equal(field.hasAttribute('readonly'), true);
    assert.equal(field.className, 'form-input settings-module-commit__full');
    assert.equal(field.getAttribute('aria-label'), 'settings.moduleDetailCommit');
    assert.equal(link.outerHTML, linkBefore, 'der Link zeigt und nennt weiter den kurzen Commit');

    await press();
    assert.equal(shown().length, 1, 'ein zweiter Versuch zeigt kein zweites Feld');
    steps.length = 0;

    setNavigator({});
    execResult = true;
    await press();
    assert.deepEqual(steps.splice(0), [`copy input ${sha}`], 'ohne Zwischenablage ueber die Markierung');
    assert.equal(doc.activeElement, button, 'danach geht der Fokus zurueck auf den Knopf');
    assert.deepEqual(shown(), [], 'kopiert: das Feld wird nicht mehr gebraucht');
    assert.deepEqual(toasts, [
      ['settings.moduleCommitCopied', 'success'],
      ['settings.moduleCommitCopyFailed', 'danger'],
      ['settings.moduleCommitCopyFailed', 'danger'],
      ['settings.moduleCommitCopied', 'success'],
    ]);
    assert.equal(await copyCommit(sha, () => { throw new Error('kein Feld'); }), false, 'ohne Feld wird nichts behauptet');
  } finally {
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete g.navigator;
    g.window = prev.window;
    g.document = prev.document;
    delete doc.execCommand;
    wrap?.remove();
  }

  // Welche Zeilen die Details zeigen und wohin ihre Links fuehren: test:settings-module-lists-browser.

  // Ein Weg ist als Weg zu sehen (R22, D13): reset.css nimmt Links Farbe und
  // Unterstrich, die Links der Details bekommen beides zurueck wie im Hinweis.
  const css = settingsCss();
  const link = elementOf('<div class="settings-page"><div class="settings-module-row__details"><span class="settings-info-value"><a href="#x">0123456</a><input class="form-input settings-module-commit__full"></span></div></div>', 'a');
  assert.equal(val(css, link, 'color', PHONE), token('--color-accent'), 'Commit und Vergleich stehen in Akzenttinte, nicht in Textfarbe');
  assert.notEqual(val(css, link, 'text-decoration', DESKTOP), 'underline', 'Vorbedingung');
  for (const state of ['hover', 'focus-visible']) assert.equal(val(css, link, 'text-decoration', DESKTOP, { state: touched(link, state) }), 'underline', state);
  const field = /** @type {El} */ (link.nextElementSibling);
  assert.deepEqual([val(css, field, 'flex', PHONE), val(css, field, 'min-width', PHONE)], ['1 1 100%', '0'], 'das Feld mit dem vollen Commit nimmt eine eigene Zeile statt ueber den Rand zu ragen');
});

// Review Runde 3 (N4): die Dateigroesse kommt aus dem Locale-Formatter, nicht
// aus toFixed(1) + " MB" - Ziffern aus der Region, das Wort aus der Sprache.
test('Eigenes Modul: die Dateigroesse folgt der Locale', async () => {
  const { formatSize } = await import('/settings/pages/modules-install.ts');
  const prev = { locale: globalThis.__locale, format: globalThis.__formatLocale };
  try {
    globalThis.__locale = 'en';
    globalThis.__formatLocale = 'en-US';
    assert.equal(formatSize(1.5 * 1024 * 1024), '1.5 MB');
    assert.equal(formatSize(300 * 1024), '300 kB');
    assert.equal(formatSize(10), '1 kB', 'nie "0 kB" fuer eine Datei, die da ist');
    assert.equal(formatSize(1024 * 1024), '1 MB', 'keine erzwungene Nachkommastelle');
    globalThis.__locale = 'de';
    globalThis.__formatLocale = 'de-DE';
    assert.equal(formatSize(1.5 * 1024 * 1024), '1,5 MB');
    assert.equal(formatSize(2.5 * 1024 * 1024 * 1024), new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 }).format(2560) + ' MB',
      'Tausendertrenner der Region');
    assert.equal(formatSize(300 * 1024), '300 kB');
  } finally {
    globalThis.__locale = prev.locale;
    globalThis.__formatLocale = prev.format;
  }
});


test('birthday subscription belongs to calendar settings and explains its household-wide contents under the link', async () => {
  const { FEEDS } = await import('../public/settings/pages/personal-feeds.ts');
  assert.equal(FEEDS.birthdays.path, '/birthdays/feed');
  assert.equal(FEEDS.birthdays.text.hint(), 'settings.birthdayFeedHint');
  const section = SETTINGS_SECTIONS.find(item => item.id === 'feed-birthdays');
  assert.ok(section);
  assert.equal(section.props?.part, 'birthdays');
  assert.equal(section.sheetId, 'module-calendar');
  assert.equal(section.adminOnly, false);
});

// R19 (Critique 2026-10-16): der Schichtplan trug dieselbe Kalender-Glyphe wie
// der Kalender (`calendar-clock` neben `calendar`, beide blau, Nachbarn in
// "Planen"). Er bekommt ein eigenes Zeichen aus dem gebuendelten Lucide.
test('R19: der Schichtplan hat eine eigene Glyphe, keine Kalenderform', async () => {
  const { MODULE_ICON } = await import('../public/nav-icons.ts');
  const glyph = MODULE_ICON.schedule;
  assert.ok(!/^calendar/.test(glyph), `Schichtplan zeichnet "${glyph}" - wieder eine Kalenderform`);
  const neighbours = ['calendar', 'tasks', 'rewards', 'notes'].map((id) => MODULE_ICON[id]);
  assert.ok(!neighbours.includes(glyph), 'kein Zeichen eines Nachbarn in Planen');
  const pascal = glyph.replace(/(^|-)(\w)/g, (_m, _d, c) => c.toUpperCase());
  const lucide = await readFile(new URL('../node_modules/lucide/dist/umd/lucide.min.js', import.meta.url), 'utf8');
  assert.match(lucide, new RegExp(`\\b${pascal}\\b`), `${pascal} fehlt im ausgelieferten Lucide (/lucide.min.js)`);
  const reminders = await readFile(new URL('../public/reminders.ts', import.meta.url), 'utf8');
  assert.match(reminders, new RegExp(`schedule_entry:[^\\n]*icon: '${glyph}'`), 'die Erinnerung des Schichtplans traegt sein Zeichen');
});

// R19 (Critique 2026-10-16, "Einstellungen: zwei Formular-Dialekte"): das
// Kuechenblatt stand als Karte mit zwei Kartentiteln, Schaltern ohne
// Haarlinien und Namen-Feldern UNTER ihrem Etikett. Jetzt der Dialekt der
// uebrigen Blaetter: gruppierte Zeilen im Traeger, Hinweis als Gruppenfuss.
test('R19: das Kuechenblatt spricht den Zeilen-Dialekt der Einstellungen', () => {
  const { root } = master('settings-module-kitchen');
  const switches = root.querySelectorAll('#meal-type-toggles.row-carrier.settings-group > .settings-setting-row--switch input[role="switch"]');
  const names = [...root.querySelectorAll('#meal-type-names.row-carrier.settings-group > .settings-setting-row')];
  assert.ok(switches.length >= 4 && names.length === switches.length, 'je Mahlzeit ein Schalter und ein Name');
  for (const row of names) assert.equal(row.querySelector('label.settings-setting-row__label')?.getAttribute('for'), row.querySelector('.settings-setting-row__control > input')?.id, 'Etikett links, Feld rechts');
  const section = /** @type {El} */ (root.querySelector('#meal-type-toggles')?.closest('.settings-sheet-section'));
  assert.ok(section?.querySelector('.settings-group__footer'), 'der Hinweis als Gruppenfuss');
  assert.equal(root.querySelector('#meal-type-toggles')?.closest('.settings-card'), null, 'keine Karte um die Gruppe');
});

// -------------------------------------------------------------------------
// #1997: eine spaete Erfolgsantwort schliesst nur ihren EIGENEN Dialog
// -------------------------------------------------------------------------

// -------------------------------------------------------------------------
// #1909: die Rezeptdienste sagen den Satz der App, nie den des Servers
// -------------------------------------------------------------------------

// Die Dialoge der Rezeptdienste (spaete Antwort, Satz zum Fall): test:settings-module-sheets-browser.

// Was die Karte eines Rezeptdienstes sagt, wenn Sync, Schalter oder Loeschen scheitern, und die
// Ursache des letzten Fehlschlags: test-settings-components-browser.js.

/* D7 (Critique R21, a5 P2): ZYKLUSVORGABEN SIND IN DER SUCHE. "zyklus" fand
 * drei Schalter, aber nicht die Zyklus-Einstellungen selbst (Laenge,
 * Verhuetung, Erinnerungen, Schwangerschaft) - die stehen im Dialog der
 * Zyklusseite, eine zweite Heimat ohne Weg dorthin. Das Gesundheitsblatt
 * fuehrt jetzt "Zyklus-Einstellungen" als Link in die Zyklusseite, die den
 * Dialog oeffnet, und die Suche findet ihn ueber jede seiner Vorgaben. */
test('R21 D7: die Suche findet die Zyklusvorgaben', async () => {
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  const translate = (key) => key.split('.').reduce((value, segment) => value?.[segment], de) ?? key;
  const hit = (query) => searchSettings(query, { user: member, translate })
    .options.find((h) => h.key === 'health.cycle.settings.title');
  for (const q of ['Zyklus', 'Zykluslänge', 'Verhütung', 'Schwangerschaft', 'Erinnerungen']) {
    assert.ok(hit(q), `"${q}" findet die Zyklus-Einstellungen`);
    assert.equal(hit(q).section.id, 'personal-health');
  }
});

// R21 S7 (Critique a5): die Felder der Konto-Seite begannen bei 1280 an drei
// Kanten (972 / 922 / 999px) - die Bedienspalte ist die halbe Zeile, und
// Profil, Kontaktdaten und Datum haben verschieden breite Zeilen.
test('R21 S7: Textfelder und Datumsfeld einer Einstellungsseite teilen eine Kante', () => {
  const email = first('settings-admin-email', '.settings-setting-row__control > input[type="email"]');
  const text = first('settings-personal-account', '.settings-setting-row__control > input[type="text"]');
  const date = first('settings-personal-account', '.settings-setting-row__control > .birth-date-field');
  for (const { css, el } of [email, text, date]) assert.equal(val(css, el, 'inline-size', DESKTOP), 'min(50cqi, 16rem)', `${nameOf(el)}: halbe Zeile, hoechstens die Feldbreite`);
  assert.equal(token('--layout-field-max'), '16rem');
});

// R21 S9c (Critique 2026-10-21, Entscheidung Ulas: Option 3): bei 390 px waren
// auf "Darstellung" 3 von 5 Auswahlwerten gekappt - "Automatisch (Engl…",
// "Deutsch (Deutsch…", "Automatisch (Eur…". Die geschlossene Auswahl hat dort
// 179 px (davon rund 22 Polster und Pfeil), und das Abgeschnittene war genau
// das Detail, das sagt, was gilt. Jetzt ist der Wert kurz ("Automatisch",
// "Deutschland") und das Detail steht vorn in der Hinweiszeile ("Gerade
// Englisch."). Die R17-Zeile (zweispaltig, Bedienspalte 50cqi) bleibt, wie sie
// ist - geloest wird es im Text, nicht im Raster. Was das Blatt daraus macht,
// misst test:settings-appearance-browser.
test('R21 S9c: in jeder Sprache ist "Automatisch" ein Wort, das in die Zeile passt, und das Detail steht vorn', async () => {
  // 179 px Auswahl bei 390, davon rund 157 px Text bei 17 px Schrift; die
  // breiteste gemessene Schrift (Kyrillisch) braucht rund 10 px je Zeichen.
  const MAX_CHARS = 15;
  const dir = new URL('../public/locales/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 20, 'die Locales sind da');
  const offenders = [];
  for (const file of files) {
    const { settings } = JSON.parse(await readFile(new URL(file, dir), 'utf8'));
    for (const key of ['dataLanguageAuto', 'timezoneAuto']) {
      const value = settings[key];
      if (/\{\{/.test(value)) offenders.push(`${file} ${key}: traegt wieder ein Detail ("${value}")`);
      if ([...value].length > MAX_CHARS) offenders.push(`${file} ${key}: "${value}" ist laenger als ${MAX_CHARS} Zeichen`);
    }
    const hint = settings.hintWithCurrent ?? '';
    const v = hint.indexOf('{{value}}');
    const h = hint.indexOf('{{hint}}');
    if (v < 0 || h < 0 || v > h) offenders.push(`${file} hintWithCurrent: das Detail steht nicht vor dem Hinweis ("${hint}")`);
  }
  assert.deepEqual(offenders, []);
});

test('R21 S9c: Regionen heissen nach ihrem Land, mehrsprachige mit Sprache - und keine zwei gleich', async () => {
  const { REGION_CODES, regionLabel, regionKeepsLanguage } = await import('../public/utils/region-presets.ts');
  const keeps = REGION_CODES.filter(regionKeepsLanguage).sort();
  assert.deepEqual(keeps, ['ca-ES', 'de-CH', 'en-CA', 'en-PH', 'es-ES', 'fil-PH', 'fr-CA'],
    'Laender mit mehreren Voreinstellungen und die Schweiz behalten ihre Sprache');
  const dir = new URL('../public/locales/', import.meta.url);
  const locales = (await readdir(dir)).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
  for (const locale of locales) {
    const labels = REGION_CODES.map((code) => regionLabel(code, locale));
    assert.equal(new Set(labels).size, labels.length, `${locale}: zwei Regionen heissen gleich`);
    const country = new Intl.DisplayNames([locale], { type: 'region' }).of('DE');
    assert.equal(regionLabel('de-DE', locale), country, `${locale}: Deutschland heisst nach dem Land`);
  }
  const withLanguage = (region, language) => `${region} / ${language}`;
  assert.equal(regionLabel('de-CH', 'de', withLanguage), 'Schweiz / Deutsch', 'die Langform setzt die Seite (t())');
  assert.equal(regionLabel('fr-CA', 'de'), 'Kanada (Französisch)');
});

// #2151 (Rest aus R21): auch nach S9c waren am Telefon Werte gekappt - eine
// ausdruecklich gewaehlte Region mit langem Landesnamen ("Vereinigte Arabis…",
// 9 von 72 in de, 4 in en, 8 in uk) und die Datensprachen Portugiesisch
// (Brasilien) und Norwegisch (Bokmål). Dasselbe Muster wie S9c: der Wert ist
// kurz ("VAE", "Kanada (FR)", "Portugiesisch (BR)", "Norwegisch"), der volle
// Name steht vorn in der Hinweiszeile. Die R17-Zeile bleibt, wie sie ist.
// Das Zeichenbudget und seine Messung: test/select-budget.js.
const fillPlaceholders = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (m, name) => values[name] ?? m);

test('#2151: jede Region und jede Sprache passt in jeder Sprache in die geschlossene Auswahl - und keine zwei heissen gleich', async () => {
  const {
    REGION_CODES, SHORT_NAME_COUNTRIES, SHORT_NAME_LANGUAGES, regionShortLabel, languageShortLabel, languageShortKey,
  } = await import('../public/utils/region-presets.ts');
  const dir = new URL('../public/locales/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  const locales = files.map((f) => f.replace(/\.json$/, ''));
  assert.ok(locales.length >= 20, 'die Locales sind da');
  const offenders = [];
  for (const locale of locales) {
    const { settings } = JSON.parse(await readFile(new URL(`${locale}.json`, dir), 'utf8'));
    for (const country of SHORT_NAME_COUNTRIES) {
      const value = settings.regionShort?.[country];
      if (typeof value !== 'string' || !value.trim()) offenders.push(`${locale}: settings.regionShort.${country} fehlt`);
    }
    for (const tag of SHORT_NAME_LANGUAGES) {
      const value = settings.languageShort?.[languageShortKey(tag)];
      if (typeof value !== 'string' || !value.trim()) offenders.push(`${locale}: settings.languageShort.${languageShortKey(tag)} fehlt`);
    }
    const regions = REGION_CODES.map((code) => regionShortLabel(code, locale, {
      countryName: (country) => (SHORT_NAME_COUNTRIES.includes(country) ? settings.regionShort?.[country] : null),
      withLanguage: (region, language) => fillPlaceholders(settings.regionWithLanguage, { region, language }),
    }));
    const languages = locales.map((tag) => languageShortLabel(tag, locale,
      (t) => (SHORT_NAME_LANGUAGES.includes(t) ? settings.languageShort?.[languageShortKey(t)] : null)));
    for (const label of [...regions, ...languages]) {
      if (selectUnits(label) > selectBudget(label)) offenders.push(`${locale}: "${label}" hat ${selectUnits(label)} Zeichen, Budget ${selectBudget(label)}`);
    }
    if (new Set(regions).size !== regions.length) offenders.push(`${locale}: zwei Regionen heissen gleich (${regions.filter((r, i) => regions.indexOf(r) !== i).join(', ')})`);
    if (new Set(languages).size !== languages.length) offenders.push(`${locale}: zwei Sprachen heissen gleich`);
  }
  assert.deepEqual(offenders, []);
});

// D#1320: `zh` ist Vereinfacht, heisst im CLDR aber nur "Chinesisch". Neben
// "Chinesisch (traditionell)" las sich der unmarkierte Eintrag wie der Standard.
// Der volle Name (Hinweiszeile) nennt die Schrift, und in jeder Sprache heissen
// die beiden Chinesisch voll wie kurz verschieden.
test('D#1320: beide Chinesisch nennen ihre Schrift, voll und kurz, in jeder Sprache', async () => {
  const { languageLabel, languageShortLabel, languageShortKey } = await import('../public/utils/region-presets.ts');
  assert.equal(languageLabel('zh', 'en'), 'Simplified Chinese');
  assert.equal(languageLabel('zh-Hant', 'en'), 'Traditional Chinese');
  assert.equal(languageLabel('zh', 'de'), 'Chinesisch (vereinfacht)');
  assert.equal(languageLabel('de', 'en'), 'German', 'andere Sprachen bleiben beim CLDR-Namen ihres Codes');
  const dir = new URL('../public/locales/', import.meta.url);
  const locales = (await readdir(dir)).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
  const offenders = [];
  for (const locale of locales) {
    const { settings } = JSON.parse(await readFile(new URL(`${locale}.json`, dir), 'utf8'));
    const short = (tag) => languageShortLabel(tag, locale, (x) => settings.languageShort?.[languageShortKey(x)] ?? null);
    if (languageLabel('zh', locale) === languageLabel('zh-Hant', locale)) offenders.push(`${locale}: voll gleich`);
    if (short('zh') === short('zh-Hant')) offenders.push(`${locale}: kurz gleich ("${short('zh')}")`);
  }
  assert.deepEqual(offenders, []);
});

// Critique R22 (D4, a5 P1): die Traeger eines Blatts standen leer und fuellten
// sich in der Reihenfolge ihrer Daten - jeder fertige Abschnitt schob die
// darunter weg. Kaltstart gemessen: mobil Mitglieder CLS 0,25, Kalender 0,53,
// Gesundheit 0,20; Desktop Kalender 0,13, Gesundheit 0,10. Jetzt erscheint ein
// Abschnitt erst, wenn er fertig ist UND alle darueber stehen; bis dahin liegt
// er ausserhalb des Flusses, und das Skelett steht an der Kante.
test('R22 D4: Abschnitte erscheinen ganz und in der Reihenfolge des Blatts - nichts Sichtbares rueckt', async () => {
  const { __test } = await import('/settings/shell/index.ts');
  const leafContainer = { dataset: {} };
  const group = { dataset: { pending: '' }, parentElement: leafContainer };
  const placed = [];
  const fake = (parentElement) => ({
    dataset: { pending: '' },
    parentElement,
    insertAdjacentHTML(position, html) {
      assert.equal(position, 'beforebegin');
      const node = { html, removed: false, remove() { this.removed = true; } };
      placed.push(node);
      this.previousElementSibling = node;
    },
  });
  const [a, b, c] = [fake(leafContainer), fake(group), fake(group)];
  group.insertAdjacentHTML = a.insertAdjacentHTML;
  const reveal = __test.revealSectionsInOrder([a, b, c], leafContainer);
  const pending = () => [a, b, c].map((h) => 'pending' in h.dataset);

  reveal.done(b);
  assert.deepEqual(pending(), [true, true, true], 'ein Abschnitt unter einem wartenden erschien zuerst - der darueber schoebe ihn spaeter weg');
  assert.ok('pending' in group.dataset, 'der Reichweitenblock steht vor seinem ersten Traeger');
  reveal.placeSkeleton();
  assert.equal(placed.length, 1, 'kein Skelett an der Kante');
  reveal.done(a);
  assert.deepEqual(pending(), [false, false, true], 'fertige Abschnitte in Reihenfolge erscheinen gemeinsam');
  assert.ok(!('pending' in group.dataset), 'der Block erscheint mit seinem ersten Traeger');
  assert.equal(placed[0].removed, true, 'das alte Skelett rueckte mit, statt zu gehen');
  assert.equal(placed.length, 2, 'die Kante zum naechsten wartenden Traeger traegt ein NEUES Skelett');
  reveal.all();
  assert.deepEqual(pending(), [false, false, false], 'nach dem Ende steht jeder Abschnitt im Fluss');
  assert.equal(placed[1].removed, true, 'ein Skelett blieb stehen');

  // Der wartende Traeger steht ausserhalb des Flusses, sein Reichweitenblock mit ihm.
  for (const cls of ['settings-sheet-section', 'settings-scope']) {
    const el = elementOf(`<div class="settings-page"><div class="${cls}" data-pending></div></div>`, `.${cls}`);
    assert.deepEqual(['position', 'visibility', 'inset-inline'].map((prop) => val(settingsCss(), el, prop, PHONE)), ['absolute', 'hidden', '0'], cls);
    el.removeAttribute('data-pending');
    assert.notEqual(val(settingsCss(), el, 'position', PHONE), 'absolute', cls);
  }
});

// ── R22 S8 (Critique a5, D13): Einstellungen ───────────────────────────────

test('R22 D13: lange Erklaerungen vor dem ersten Feld - Kern vorn, der Rest hinter "Mehr dazu"', async () => {
  const { hintFoldHtml } = await import('../public/settings/components.ts');
  const html = hintFoldHtml({ lead: 'Kern <b>', moreHtml: '<p class="form-hint">Rest</p>' });
  assert.match(html, /<p class="form-hint">Kern &lt;b&gt;<\/p>/, 'der Kern steht als Hinweis da, escapt');
  assert.match(html, /<details class="settings-hint-fold__more">\s*<summary class="settings-hint-fold__summary">[^<]+<i data-lucide="chevron-down"/,
    'der Rest liegt in einem nativen details, der summary zuerst, mit Richtungspfeil');
  assert.match(html, /<div class="settings-hint-fold__body"><p class="form-hint">Rest<\/p><\/div>/);

  // Beide Blaetter gezeichnet: test-settings-admin-access-browser.js.
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  for (const key of ['displaysLead', 'apiTokensHint']) {
    const sentences = de.settings[key].split(/(?<=[.!?])\s+/).length;
    assert.ok(sentences <= 2, `${key}: ${sentences} Saetze vor dem ersten Feld`);
  }
  const { css, el: summary } = first('settings-admin-displays', '.settings-hint-fold__summary');
  for (const env of [PHONE, DESKTOP]) assert.equal(val(css, summary, 'min-block-size', env), css.resolve('var(--target-base)', summary, { env }), 'Zielgroesse der Geraetewelt');
  assert.equal(val(css, summary, 'list-style', PHONE), 'none');
});

test('R22 D13: Wetter und Wand verweisen gegenseitig auf ihren zweiten Ort (nur Wege, kein Zusammenlegen)', async () => {
  // Mein Wetter <-> Fotos und Wetter: test-settings-modules-browser.js, am gezeichneten Blatt.
  // Nur fuer Admins: test-settings-appearance-browser.js.
  assert.equal(master('settings-personal-device').root.querySelector('#wall-displays a')?.getAttribute('href'), '/settings/admin/displays', 'Dieses Geraet (Wand-Modus) -> Wandtabletts');
  // Wandtabletts -> Dieses Geraet: test-settings-admin-access-browser.js, am gezeichneten Blatt.
  // Die Ziele sind echte Blaetter bzw. ein echter Abschnitt.
  const integrations = findSettingsLeaf('/settings/admin/integrations', { role: 'admin' });
  assert.ok(settingsSheetSections(integrations, { role: 'admin' }).some((s) => s.id === 'admin-weather'));
  for (const path of ['/settings/personal/weather', '/settings/personal/device', '/settings/admin/displays']) {
    assert.ok(findSettingsLeaf(path, { role: 'admin' }), path);
  }
  // Ein Weg im Hinweis ist als Weg zu sehen: reset.css nimmt Links Farbe und Unterstrich.
  const grey = drawing('.settings-page .form-hint a:not([class*="btn"])', (m) => m.page.startsWith('settings'))
    .flatMap(({ m, css, els }) => els.filter((el) => val(css, el, 'color', PHONE) !== token('--color-accent')).map((el) => `${m.page} ${nameOf(el)}`));
  assert.deepEqual(grey, [], 'der Verweis steht in Akzenttinte, nicht grau im Satz');
  const described = elementOf('<div class="settings-page"><p class="settings-card-description"><a href="#x">x</a></p></div>', 'a');
  assert.equal(val(settingsCss(), described, 'color', PHONE), token('--color-accent'));
});

// Das Verhalten der Zeile (ein Knopf je Gruppe, nur beim Ueberlauf, scrollt die
// Leiste, die Adresse bleibt) haelt test-settings-shell-browser.js; hier ihre Regeln.
test('R22 D13: die Seitenleiste zeigt ihre Gruppen als Weg, solange sie ueberlaeuft', () => {
  // Wann sie ueberlaeuft und wohin eine Zeile fuehrt: test-settings-shell-browser.js.
  const css = settingsCss();
  const index = (/** @type {string} */ more, results = 'hidden') => elementOf(`<nav class="settings-shell__navigation${more}"><div class="settings-shell__navigation-results" ${results}></div>
    <div class="settings-shell__navigation-index"><button class="settings-shell__navigation-index-item"></button></div></nav>`, '.settings-shell__navigation-index');
  const OVER = ' settings-shell__navigation--overflowing';
  assert.equal(val(css, index(''), 'display', DESKTOP), 'none', 'ohne Ueberlauf keine Zeile');
  assert.deepEqual(['display', 'position', 'bottom'].map((prop) => val(css, index(OVER), prop, DESKTOP)), ['flex', 'sticky', 'calc(-1 * 12px)']);
  assert.equal(val(css, index(OVER, ''), 'display', DESKTOP), 'none', 'beim Suchen keine Zeile');
  assert.equal(val(css, /** @type {El} */ (index(OVER).firstElementChild), 'min-block-size', DESKTOP), token('--target-md'));
});

test('R22 D13: der aktive Eintrag bleibt ueber der Bereichszeile sichtbar', async () => {
  const { __test } = await import('/settings/shell/index.ts');
  const rect = (top, bottom) => ({ top, bottom, height: bottom - top });
  const link = { getBoundingClientRect: () => rect(660, 694) };
  const index = { getClientRects: () => [1], getBoundingClientRect: () => rect(650, 700) };
  const navigation = {
    scrollHeight: 1400, clientHeight: 600, offsetHeight: 600, scrollTop: 0,
    getBoundingClientRect: () => rect(100, 700),
    querySelector: (sel) => (sel.includes('--active') ? link : sel.includes('navigation-index') ? index : null),
  };
  __test.revealActiveNavigationLink(navigation);
  assert.equal(navigation.scrollTop, 44, 'der Eintrag rueckt ueber die klebende Zeile (694 - 650)');
});

// R23 D14 (Critique G6 P2: Kalender-Blatt 3473px mit 12 Karten): die
// Kalender-Synchronisation ist ein eigenes Blatt direkt hinter dem Kalender,
// ohne zweite Statuszeile; lange Erklaerungen stehen hinter "Mehr dazu".
test('R23: Kalender-Synchronisation als eigenes Blatt, Prosa hoechstens ein bis zwei Saetze vor dem Feld', async () => {
  const sync = SETTINGS_LEAVES.find((leaf) => leaf.id === 'module-calendar-sync');
  assert.equal(sync?.path, '/settings/modules/calendar-sync');
  assert.equal(sync.moduleStatus, false, 'keine zweite Zeile "Kalender ist eingeschaltet"');
  assert.deepEqual(settingsSheetSections(sync, admin).map((s) => s.id), ['sync-calendar']);
  for (const page of ['settings-modules-active', 'settings-admin-permissions', 'settings-module-calendar-sync']) {
    const fold = first(page, '.settings-hint-fold').el;
    const [lead, rest] = [fold.querySelector('p.form-hint'), fold.querySelector('details .settings-hint-fold__body')].map((el) => el?.textContent.trim() ?? '');
    assert.ok(lead && rest && lead !== rest, `${page}: der Rest steht hinter "Mehr dazu"`);
    assert.ok(lead.split(/(?<=[.!?])\s+/).length <= 2, `${page}: ${lead}`);
  }
});

// R23 S10 (Critique G6 P3 "Konto mobil 50/50", "Wochenstart-Vorschau wirkt bedienbar").
test('R23: Textfelder stapeln am Telefon unter ihrem Label; die Wochenstart-Vorschau ist ein Kopf, keine Knoepfe', () => {
  const { css, el } = first('settings-personal-account', '.settings-group .settings-setting-row__control > input[type="text"]');
  const row = /** @type {El} */ (el.closest('.settings-setting-row'));
  assert.equal(val(css, row, 'grid-template-columns', PHONE), 'minmax(0, 1fr)', 'am Telefon eine Spalte fuer eine Zeile mit einem Textfeld');
  assert.equal(val(css, row, 'grid-template-columns', DESKTOP), 'minmax(0, 1fr) auto');
  for (const cell of ['.week-start-preview__cell', '.week-start-preview__cell--start']) {
    const drawn = first('settings-module-calendar', cell);
    for (const prop of ['border', 'border-width', 'background', 'background-color']) assert.equal(val(drawn.css, drawn.el, prop, PHONE), null, `${cell} ${prop}: kein Kaestchen, keine Fuellung wie ein gewaehlter Knopf`);
  }
});

// R23 S10 (Critique G6 P3 "Suche ohne Synonyme"): die Einstellungssuche kennt
// die Woerter, die Menschen in ihrer Sprache tippen.
test('R23: die Einstellungssuche findet Synonyme ("Dark Mode", "Kennwort", "Kiosk")', async () => {
  const de = JSON.parse(await readFile(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  const translate = (key) => key.split('.').reduce((o, k) => o?.[k], de) ?? key;
  const found = (q) => searchSettings(q, { user: admin, translate }).options.map((o) => o.key);
  assert.ok(found('dark mode').includes('settings.sectionDesign'));
  assert.ok(found('kennwort').includes('settings.changePassword'));
  assert.ok(found('kiosk').includes('settings.wallModeLabel'));
  assert.ok(found('24 stunden').includes('settings.timeFormatLabel'));
});

// R23 S11 (optimize): zwei Load-Shifts im Rechte-Blatt.
test('R23: das Rechte-Blatt rutscht nicht und rechnet nur die Gruppen in Sicht', () => {
  // Der -8px-Rand der Einleitung kollabierte erst mit dem Kopfrand, wenn das
  // Skelett wich: das ganze Blatt rutschte 8px hoch (0,0068 mobil).
  const { css, el: intro } = first('settings-admin-permissions', '.settings-section__intro');
  for (const env of [PHONE, DESKTOP]) for (const side of ['margin-top', 'margin-bottom']) assert.ok(len(val(css, intro, side, env)) >= 0, `${side}: kein negativer Rand`);
  // 16 Gruppen, 3600px: ausser Sicht ueberspringt der Browser sie.
  const { el: group } = first('settings-admin-permissions', '.perm-modgroup + .perm-modgroup');
  assert.equal(val(css, group, 'content-visibility', PHONE), 'auto');
  assert.match(val(css, group, 'contain-intrinsic-size', PHONE) ?? '', /^auto none auto \d+px$/);
  assert.ok(len(val(css, group, 'overflow-clip-margin', PHONE)) > 0, 'der Fokusring darf ueber die Gruppenkante');
});

test('#2166: der Kreditdialog im Budget hat die volle Breite und behaelt "Code - Name"', async (t) => {
  t.after(() => { delete globalThis.__locale; });
  globalThis.__locale = 'en';
  const { appendCurrencyOptions } = await import('../public/components/currency-select.ts');
  const select = { children: [], appendChild(c) { this.children.push(c); } };
  const prevDoc = globalThis.document;
  globalThis.document = fakeDocument();
  // A stand-in for the select: the test needs only appendChild.
  try { appendCurrencyOptions(/** @type {HTMLSelectElement} */ (/** @type {unknown} */ (select)), 'AED'); } finally { globalThis.document = prevDoc; }
  assert.equal(/** @type {any} */ (select.children.find((o) => o.value === 'AED')).textContent, `AED - ${new Intl.DisplayNames(['en'], { type: 'currency' }).of('AED')}`);
});

// R24 (Critique G6-Einst-P3-2): die drei Mobil-Plaetze sind EINE Karte mit drei
// Optionszeilen (Label links, randlose Auswahl rechts) - vorher je Platz eine
// Karte mit vollbreitem Feld (rund 450px fuer drei Werte).
test('R24: die Mobil-Plaetze stehen als Optionszeilen in einem Traeger', () => {
  const { css, el: carrier } = first('settings-modules-navigation', '.row-carrier.settings-group.settings-mobile-nav-slots');
  const rows = [...carrier.children];
  assert.equal(rows.length, 3, 'ein Traeger fuer alle drei');
  for (const row of rows) {
    assert.ok(row.classList.contains('settings-setting-row'), nameOf(row));
    assert.equal(row.querySelector('label')?.getAttribute('for'), row.querySelector('select')?.id, 'das Label benennt die Auswahl (kein aria-label-Ersatz)');
    for (const prop of ['background', 'background-color', 'border', 'box-shadow']) assert.match(val(css, row, prop, PHONE) ?? 'none', /^none$/, 'keine eigene Karte je Platz');
  }
});


test('Live-folder settings follow DMS administration and expose personal credentials to members', async () => {
  const leaf = findSettingsLeaf('/settings/modules/documents', admin);
  assert.deepEqual(settingsSheetSections(leaf, admin).map((entry) => entry.id),
    ['documents-storage', 'documents-dms', 'documents-live-folders']);
  assert.deepEqual(settingsSheetSections(leaf, member).map((entry) => entry.id), ['documents-live-folders']);
  // Der eigene Schluessel wird nie wieder gezeigt: test-settings-sync-browser.js.
});

// #3591: dieselbe Antwort auf ein Speichern ist kein "Gespeichert".
for (const broken of [null, {}]) {
  test(`#3591: savePreferences - eine Antwort ohne data (${JSON.stringify(broken)}) ist ein Fehler und verwirft den Cache`, async () => {
    const { getPreferences, savePreferences, resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
    const g = /** @type {any} */ (globalThis);
    const prev = g.__apiStub;
    let asked = 0;
    g.__apiStub = { get: async () => { asked += 1; return { data: {} }; }, put: async () => broken };
    resetPreferencesCache();
    try {
      await getPreferences();
      await assert.rejects(savePreferences({ week_start: 'monday' }), /preferences_unreadable/);
      await getPreferences();
      assert.equal(asked, 2, 'nach dem Fehlschlag wird neu gelesen');
    } finally {
      g.__apiStub = prev;
      resetPreferencesCache();
    }
  });
}

// #3553: eine 200-Antwort ohne lesbaren `data` (z.B. ein unlesbarer Rumpf,
// etwa die Login-Seite eines Proxys) ist ein Ladefehler der Praeferenzen,
// kein leeres Objekt - sonst speichert das naechste Haekchen die erfundene
// Vorgabe ueber die gespeicherten ausgeblendeten Module und ihre Reihenfolge.
for (const broken of [null, {}]) {
  test(`#3553: Navigation - eine Praeferenzen-Antwort ohne data (${JSON.stringify(broken)}) zeigt den Fehlerzustand, nicht die Vorgabe`, async () => {
    const { render } = await import('../public/settings/pages/modules-navigation.ts');
    const { getPreferences, resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
    const g = /** @type {any} */ (globalThis);
    const prev = { window: g.window, document: g.document, api: g.__apiStub };
    g.window = { yuvomi: { showToast() {} } };
    g.document = litDocument; // the retry state draws with lit-html
    /** @type {any} */
    let answer = broken;
    let asked = 0;
    g.__apiStub = {
      get: async (/** @type {string} */ url) => {
        if (url !== '/preferences') return { data: [] };
        asked += 1;
        return answer;
      },
    };
    resetPreferencesCache();
    const host = /** @type {any} */ (litDocument.createElement('div'));
    try {
      await render(host, { user: { role: 'member' } });
      assert.equal(host.querySelector('[data-module-hide]'), null, 'kein Ausblenden-Schalter auf einer erfundenen Vorgabe');
      const alert = host.querySelector('[role="alert"]');
      assert.ok(alert, `kein Fehler zu sehen: ${host.innerHTML}`);
      assert.doesNotMatch(alert.textContent, /preferences_unreadable/, 'ein Satz, nicht der interne Name');

      // Der Fehler bleibt nicht im Cache: die naechste lesbare Antwort zeichnet die Schalter.
      answer = { data: { hidden_modules: ['notes'] } };
      await getPreferences();
      assert.equal(asked, 2, 'der neue Versuch fragt wieder');
    } finally {
      g.window = prev.window;
      g.document = prev.document;
      g.__apiStub = prev.api;
      resetPreferencesCache();
    }
  });

  test(`#3553: Aktive Module - eine Praeferenzen-Antwort ohne data (${JSON.stringify(broken)}) zeigt den Fehlerzustand, nicht die Vorgabe`, async () => {
    const { render } = await import('../public/settings/pages/modules-active.ts');
    const { resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');
    const g = /** @type {any} */ (globalThis);
    const prev = { api: g.__apiStub };
    g.__apiStub = {
      get: async (/** @type {string} */ url) => {
        if (url === '/preferences') return broken;
        return { data: url === '/modules?admin=1' ? [] : null };
      },
    };
    resetPreferencesCache();
    const host = sheetProbeContainer();
    try {
      await render(/** @type {any} */ (host), { user: { role: 'admin' } });
      assert.doesNotMatch(host.html, /id="module-toggles"/, 'kein Modul-Schalter auf einer erfundenen Vorgabe');
      assert.match(host.html, /role="alert"/, `kein Fehler zu sehen: ${host.html}`);
    } finally {
      g.__apiStub = prev.api;
      resetPreferencesCache();
    }
  });
}

test('#2359: loadSettingsSection deduplicates imports and retries after rejection', async () => {
  const registry = await import('../public/settings/registry.ts');
  assert.equal(typeof registry.loadSettingsSection, 'function', 'registry must export loadSettingsSection');
  let calls = 0;
  let shouldFail = true;
  const fakeModule = { render: () => {} };
  /** @type {any} */
  const section = {
    id: 'test-warm-section',
    sheetId: 'test-warm-sheet',
    scope: 'mine',
    adminOnly: false,
    loader: () => {
      calls += 1;
      if (shouldFail) return Promise.reject(new Error('transient network error'));
      return Promise.resolve(fakeModule);
    },
  };
  await assert.rejects(() => registry.loadSettingsSection(section), /transient network error/);
  assert.equal(calls, 1);

  shouldFail = false;
  const [first, second] = await Promise.all([
    registry.loadSettingsSection(section),
    registry.loadSettingsSection(section),
  ]);
  assert.equal(first, fakeModule);
  assert.equal(second, fakeModule);
  assert.equal(calls, 2, 'concurrent calls share one import after retry');

  const third = await registry.loadSettingsSection(section);
  assert.equal(third, fakeModule);
  assert.equal(calls, 2, 'resolved import stays cached');
});

test('#2359: warmSettingsLeaf only warms visible sections for the user and swallows failures', async () => {
  const registry = await import('../public/settings/registry.ts');
  assert.equal(typeof registry.warmSettingsLeaf, 'function', 'registry must export warmSettingsLeaf');
  const mineEntry = '/api/v1/modules/assets/warm-test/mine.js';
  registry.setExtensionSettingsModules([{
    id: 'warm-test',
    name: 'Warm test',
    enabled: true,
    status: 'enabled',
    settings: { entry: mineEntry, sections: ['mine', 'household'] },
  }]);
  try {
    const memberLeaf = registry.findSettingsLeaf('/settings/modules/ext/warm-test', member);
    const adminLeaf = registry.findSettingsLeaf('/settings/modules/ext/warm-test', admin);
    assert.equal(registry.settingsSheetSections(memberLeaf, member).length, 1);
    assert.equal(registry.settingsSheetSections(adminLeaf, admin).length, 2);

    // Speculative warm-up must never reject or throw for missing leaves or unreachable dynamic imports.
    await assert.doesNotReject(async () => {
      registry.warmSettingsLeaf('extension-warm-test', member);
      registry.warmSettingsLeaf('does-not-exist', member);
      registry.warmSettingsLeaf(null, member);
      await new Promise((r) => setTimeout(r, 10));
    });
  } finally {
    registry.setExtensionSettingsModules([]);
  }
});

test('#2359: readThemeDeclarations skips unrelated CSS rules and non-screen media blocks', async () => {
  const { readThemeDeclarations } = await import('../public/utils/module-color-overrides.ts');
  let unrelatedStyleReads = 0;
  let printRulesWalked = 0;
  /**
   * @param {Array<[string, string]>} entries
   * @param {(() => void)} [onRead]
   */
  const makeStyle = (entries, onRead) => {
    const map = new Map(entries);
    /** @type {Record<string | number | symbol, any>} */
    const obj = {
      get length() { onRead?.(); return entries.length; },
      /** @param {string} k */
      getPropertyValue: (k) => map.get(k) ?? '',
    };
    entries.forEach(([k], i) => { obj[i] = k; });
    obj[Symbol.iterator] = function* () { onRead?.(); for (const [k] of entries) yield k; };
    return obj;
  };
  const fakeDoc = {
    styleSheets: [{
      ownerNode: null,
      cssRules: [
        { selectorText: '.unrelated-card', style: makeStyle([['--card-pad', '1rem']], () => { unrelatedStyleReads += 1; }) },
        { selectorText: ':root', style: makeStyle([['--module-tasks', '#123456']]) },
        {
          conditionText: 'print',
          get cssRules() { printRulesWalked += 1; return [{ selectorText: '[data-theme="dark"]', style: makeStyle([['--module-tasks', '#999999']]) }]; },
        },
        {
          conditionText: 'screen',
          cssRules: [{ selectorText: '[data-theme="dark"]', style: makeStyle([['--module-tasks', '#654321']]) }],
        },
        {
          conditionText: '(max-width: 639px)',
          get cssRules() { printRulesWalked += 1; return [{ selectorText: ':root', style: makeStyle([['--module-tasks', '#000000']]) }]; },
        },
      ],
    }],
  };
  const maps = readThemeDeclarations(/** @type {any} */ (fakeDoc));
  assert.equal(maps.light.get('--module-tasks'), '#123456');
  assert.equal(maps.dark.get('--module-tasks'), '#654321');
  assert.equal(unrelatedStyleReads, 0, 'unrelated rules must not enumerate style declarations');
  assert.equal(printRulesWalked, 0, 'non-matching @media blocks must not be walked');
});

test('#2359: the color pickers of a module are built when it opens, and only once', async () => {
  const { moduleColorsSection, bindModuleColors } = await import('../public/settings/pages/personal-appearance/module-colors.ts');
  await withStage({}, async ({ doc }) => {
    const root = /** @type {any} */ (doc.createElement('main'));
    doc.body.append(root);
    draw(root, moduleColorsSection(/** @type {any} */ ({ module_colors: { tasks: { light: '#B91C1C' } }, offModules: [] })));
    bindModuleColors(root);
    const toggle = root.querySelector('#module-color-tasks-toggle');
    const panel = root.querySelector('#module-color-tasks-panel');
    assert.ok(!panel.querySelector('#module-color-tasks-light'), 'closed: nothing is built');
    toggle.click();
    const light = panel.querySelector('#module-color-tasks-light');
    assert.equal(light.value ?? light.getAttribute('value'), '#B91C1C', 'the saved tone');
    toggle.click();
    toggle.click();
    assert.ok(panel.querySelector('#module-color-tasks-light') === light, 'opened again: the same picker');
  });
});

test('#2359: later sections wait a frame only in a drill-down that is on screen', async () => {
  const registry = await import('../public/settings/registry.ts');
  const { renderLeafContent } = await import('../public/settings/shell/leaf.ts');
  // The entry cannot be imported here: every section that starts ends in its own error state.
  registry.setExtensionSettingsModules([{ id: 'late-test', name: 'Late', enabled: true, status: 'enabled', settings: { entry: '/api/v1/modules/assets/late-test/s.js', sections: ['mine', 'household'] } }]);
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const [name, drill, visibility, search, expected] of /** @type {Array<[string, boolean, string, string, number]>} */ ([
      ['drill-down', true, 'visible', '', 1],
      ['any other way in', false, 'visible', '', 2],
      ['a tab in the background', true, 'hidden', '', 2],
      ['a deep link', true, 'visible', 'section=x', 2],
    ])) {
      /** @type {Function[]} */
      const frames = [];
      await withStage({ globals: { requestAnimationFrame: (/** @type {Function} */ fn) => frames.push(fn) } }, async ({ doc }) => {
        Object.defineProperty(doc, 'visibilityState', { value: visibility, configurable: true });
        const content = /** @type {any} */ (doc.createElement('main'));
        doc.body.append(content);
        const leaf = registry.findSettingsLeaf('/settings/modules/ext/late-test', admin);
        const domain = registry.SETTINGS_DOMAINS.find((entry) => entry.id === leaf?.domainId);
        const done = renderLeafContent(content, /** @type {any} */ (leaf), /** @type {any} */ (domain), admin, new URLSearchParams(search), drill ? { onFirstSection() {} } : {});
        await settle(30);
        const started = () => [...content.querySelectorAll('.settings-sheet-section')].filter((/** @type {any} */ host) => host.querySelector('button')).length;
        assert.equal(started(), expected, name);
        for (const frame of frames) frame();
        await done;
        assert.equal(started(), 2, `${name}: all sections in the end`);
      });
    }
  } finally {
    console.error = quiet;
    registry.setExtensionSettingsModules([]);
  }
});
