/**
 * Modul: Budget-Tracker (Budget)
 * Zweck: Monatsübersicht, Kategorie-Balkendiagramm (Canvas), Transaktionsliste,
 *        CRUD, CSV-Export
 * Abhängigkeiten: /api.js, /router.js (window.yuvomi)
 */

import { api } from '/api.js';
import { openTransferDialog, transferFieldsHtml, wireTransferForm } from '/components/budget-transfer-dialog.js';
import { budgetToggleHtml, budgetIntervalFieldsHtml, wireBudgetIntervalFields } from '/components/budget-recurrence-fields.js';
import { MAX_INTERVAL_COUNT } from '/shared/budget-recurrence.js';
import { SAVINGS_CHART_CATEGORY, budgetChartCategory } from '/shared/budget-chart-category.js';
import { openModal as openSharedModal, closeModal, captureModalContext, confirmOverModal, advancedSection, wireBlurValidation, reportFieldError, reportFieldErrors, refocusAfterRender } from '/components/modal.js';
import { renderDocumentAttachField, bindDocumentAttachField, attachmentLinksNode } from '/components/document-attach.js';
import { openDetailView, closeDetailView, withPrimaryEdit } from '/components/detail-view.js';
import { stagger, vibrate, scheduleUndoableDelete, growBars, isImeComposing } from '/utils/ux.js';
import { wireTablist } from '/utils/tablist.js';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { t, formatDayMonth, formatMonthYear, getLocale, getNumberFormat } from '/i18n.js';
import { dateText, dateRangeText } from '/utils/date-format.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { formSwitchRowHtml } from '/settings/components.js';
import { periodStepperHtml, syncPeriodReset, swapPeriod, periodArrowKeys, wirePeriodArrowKeys } from '/utils/period-stepper.js';
import { swapContent } from '/utils/content-swap.js';
import { wirePeriodSwipe } from '/utils/period-swipe.js';
import { redrawList, collapseRow } from '/utils/list-motion.js';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { render as renderSplitExpenses, prefillSplitExpense, canAddSplitExpense, openNewSplitExpense } from '/pages/split-expenses/index.ts';
import { openSubscriptionModal, clearSubscriptionFilters, render as renderSubscriptions } from '/pages/subscriptions/index.ts';
import { renderStats } from '/pages/budget-stats.js';
import { renderPlans, openAddPlan } from '/pages/budget-plans.js';
import { toLocalDateKey, parseLocalDateKey, addLocalDays,
         monthPeriodKeys, defaultDateInPeriod,
        todayKey} from '/shared/date.js';
import { formatMoney, formatSignedAmount, sharePercent, roundToCurrency, currencySymbol, parseAmountInput, setFallbackCurrency } from '/utils/money.js';
import { amountInputAttrs, setAmountCurrency, amountFieldError, amountFieldHtml, setAmountUnit } from '/utils/amount-field.js';
import { budgetCategoryLabel } from '/utils/category-labels.js';
import { trendMarkup, leadCardClass, fitMetricLeads } from '/utils/metric-card.js';
import { installPopoverMenus } from '/utils/popover-menu.js';
import { LOAN_SORTS, DEFAULT_LOAN_SORT, normalizeLoanSort, sortLoans, groupLoans } from '/utils/loan-order.js';
import { LEDGER_SORTS, DEFAULT_LEDGER_SORT, normalizeLedgerSort, sortLedger } from '/utils/ledger-order.js';
import { ACCOUNT_TYPES, ACCOUNT_SORTS, DEFAULT_ACCOUNT_SORT, DEFAULT_ACCOUNT_GROUP, normalizeAccountSort, normalizeAccountGroup, groupAccounts } from '/utils/account-order.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { categoryColorIndex, categoryColor, categoryTexture, categoryPaint } from '/utils/budget-category-colors.js';
import { metricGlanceHtml, wireMetricGlance, glanceLeadClass } from '/utils/metric-glance.js';
import { intervalUnitLabel } from '/rrule-ui.js';
import { appendCurrencyOptions } from '/settings/currency.js';
import '/components/category-manager.js';
import { findPageFab, setPageFabAction } from '/utils/fab.js';
import { emptyStateHTML, searchEmptyHTML, mountLoadError } from '/utils/empty-state.js';
import { attachOverlay } from '/utils/overlay-history.js';
import { inertOutside } from '/utils/background-inert.js';
import { renderUserMultiSelect, getSelectedUserIds, bindUserMultiSelect, renderAvatarStack } from '/components/user-multi-select.js';
import { withChosenPeople } from '/utils/people-picker.js';
import { compareMembers, memberRanks, memberRankOf } from '/utils/member-order.js';
import { isNavModuleReadOnly } from '/permissions.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { createLatestResponseApplier } from '/utils/document-folder-delete.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';

// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

// Anzeige-Präferenz „Nur Ausgaben" (#504): blendet die Einnahmen- und die Saldo-Karte
// aus, damit reines Ausgaben-Tracking nicht als roter Minus-Saldo missverstanden wird.
// Reine Client-Ansicht (kein Server-Pref), analog zu documents-view/Kalender-Layern.
const EXPENSES_ONLY_KEY = 'yuvomi-budget-expenses-only';
// Geraeteweit wie die Ausgaben-Ansicht daneben: ob die Liste nach Zustaendigen
// gruppiert erscheint, ist eine Frage des Schirms, nicht des Haushalts (#1057).
const GROUP_RESPONSIBLE_KEY = 'yuvomi:budget:group-responsible';
// Geraeteweit wie die beiden Ansichten darueber: in welcher Reihenfolge die
// Darlehen stehen, ist eine Frage des Lesens, kein Datum des Haushalts (#1706).
const LOAN_SORT_KEY = 'yuvomi:budget:loan-sort';
const LEDGER_SORT_KEY = 'yuvomi:budget:ledger-sort';
const ACCOUNT_SORT_KEY = 'yuvomi:budget:account-sort';
const ACCOUNT_GROUP_KEY = 'yuvomi:budget:account-group';

const SUBCATEGORY_I18N = () => ({
  saving:                   t('budget.catSaving'),
  rent_mortgage:            t('budget.subcatRentMortgage'),
  condominium:              t('budget.subcatCondominium'),
  utilities:                t('budget.subcatUtilities'),
  internet_tv_phone:        t('budget.subcatInternetTvPhone'),
  renovation_maintenance:   t('budget.subcatRenovationMaintenance'),
  cleaning:                 t('budget.subcatCleaning'),
  groceries:                t('budget.subcatGroceries'),
  restaurants_bars:         t('budget.subcatRestaurantsBars'),
  snacks_fast_food:         t('budget.subcatSnacksFastFood'),
  bakery:                   t('budget.subcatBakery'),
  fuel:                     t('budget.subcatFuel'),
  parking_tolls:            t('budget.subcatParkingTolls'),
  public_transport:         t('budget.subcatPublicTransport'),
  apps_taxi:                t('budget.subcatAppsTaxi'),
  maintenance_insurance:    t('budget.subcatMaintenanceInsurance'),
  pharmacy:                 t('budget.subcatPharmacy'),
  health_insurance:         t('budget.subcatHealthInsurance'),
  gym_sports:               t('budget.subcatGymSports'),
  beauty_cosmetics:         t('budget.subcatBeautyCosmetics'),
  travel:                   t('budget.subcatTravel'),
  streaming:                t('budget.subcatStreaming'),
  events:                   t('budget.subcatEvents'),
  hobbies:                  t('budget.subcatHobbies'),
  clothes_shoes:            t('budget.subcatClothesShoes'),
  electronics:              t('budget.subcatElectronics'),
  gifts:                    t('budget.subcatGifts'),
  courses_college:          t('budget.subcatCoursesCollege'),
  school_supplies:          t('budget.subcatSchoolSupplies'),
  languages:                t('budget.subcatLanguages'),
  loans_interest:           t('budget.subcatLoansInterest'),
  bank_fees:                t('budget.subcatBankFees'),
  insurance_other:          t('budget.subcatInsuranceOther'),
  investments:              t('budget.subcatInvestments'),
  taxes:                    t('budget.subcatTaxes'),
  subscription_entertainment: t('budget.subcatSubscriptionEntertainment'),
  subscription_productivity:  t('budget.subcatSubscriptionProductivity'),
  subscription_utilities:     t('budget.subcatSubscriptionUtilities'),
  subscription_health:        t('budget.subcatSubscriptionHealth'),
  subscription_education:     t('budget.subcatSubscriptionEducation'),
  subscription_other:         t('budget.subcatSubscriptionOther'),
});

/** Muss mit BUDGET_MASKED_CATEGORY in server/services/budget-visibility.js uebereinstimmen. */
const MASKED_CATEGORY = '__private__';

/* Reihenfolge = Offenheit, von geschlossen nach offen. 'shared_amount' steht
 * zwischen den beiden, weil es genau das ist: die halbe Oeffnung (#659).
 * Muss mit BUDGET_VISIBILITY_VALUES im gleichnamigen Server-Modul uebereinstimmen. */
const VISIBILITY_LEVELS = ['private', 'shared_amount', 'shared'];

function categoryLabel(category) {
  // Der Sammel-Bucket fremder 'shared_amount'-Buchungen (#659) ist keine echte
  // Kategorie und steht in keiner Kategorienliste - er kommt vom Server als
  // Schluessel, damit die Maske nicht an einer Sprache klebt.
  if (category === MASKED_CATEGORY) return t('budget.maskedCategory');
  if (category === SAVINGS_CHART_CATEGORY) return t('budget.catSaving');
  const item = typeof category === 'object'
    ? category
    : [...expenseCategories(), ...incomeCategories()].find((c) => c.key === category);
  const key = item?.key ?? category;
  const name = item?.name ?? category;
  return budgetCategoryLabel(key, name, t);
}

function subcategoryLabel(subcategory) {
  const item = typeof subcategory === 'object'
    ? subcategory
    : Object.values(state.meta.subcategories ?? {}).flat().find((s) => s.key === subcategory);
  const key = item?.key ?? subcategory;
  const name = item?.name ?? subcategory;
  return SUBCATEGORY_I18N()[key] ?? name;
}

function expenseCategories() {
  return state.meta.expenseCategories ?? [];
}

/** Farbzuordnung des gezeigten Zeitraums - die Farbe kommt aus der Katalogstelle (R19). */
function categoryColors(byCategory) {
  return categoryColorIndex(byCategory, expenseCategories().map((c) => c.key));
}

function incomeCategories() {
  return state.meta.incomeCategories ?? [];
}

function getSubcategories(category) {
  return state.meta.subcategories?.[category] || [];
}

/* DIE UNTERKATEGORIE WIRD GEWAEHLT, NICHT GESETZT (Re-Critique 2026-09-27,
 * R8 H4-Rest). Nach Wahl von "Essen" stand sie still auf ihrem ersten Eintrag -
 * dieselbe Klasse wie die vorbelegte Kategorie: wer sie nicht ansieht, bucht
 * sie. Bei mehreren steht ein Platzhalter und die Wahl ist Pflicht; bei genau
 * einer gibt es nichts zu entscheiden, sie steht vorgewaehlt; ohne keine gibt
 * es auch keine Pflicht (der Server laesst sie dann leer). Ein Bestandswert,
 * der zur Kategorie gehoert, bleibt stehen. Markup und Kategoriewahl im
 * offenen Dialog lesen beide diese eine Regel. */
function subcategoryChoice(category, selected = '') {
  const subs = getSubcategories(category);
  const several = subs.length > 1;
  const value = subs.some((s) => s.key === selected) ? selected : (subs.length === 1 ? subs[0].key : '');
  return { value, required: several, placeholder: several };
}

function subcategoryPlaceholderOption(selected) {
  return `<option value="" disabled${selected ? ' selected' : ''}>${esc(t('budget.subcategoryPlaceholder'))}</option>`;
}

/* Leerer Platzhalter der Kategorie-Auswahl im Buchungsdialog (A5 P2-4). Hier
 * stand `defaultCategory()` - die erste Kategorie als Vorgabe, genau die Regel,
 * die still Miete buchte; aufgerufen wurde sie zuletzt nirgends mehr. `disabled`:
 * zurueck auf "keine Wahl" fuehrt kein Weg, nur zu einer anderen Kategorie. */
function categoryPlaceholderOption(selected) {
  return `<option value="" disabled${selected ? ' selected' : ''}>${esc(t('budget.categoryPlaceholder'))}</option>`;
}

function getMonthName(monthIndex) {
  // monthIndex: 0-based (0=Januar, 11=Dezember)
  const date = new Date(2000, monthIndex, 1);
  return new Intl.DateTimeFormat(getLocale(), { month: 'long' }).format(date);
}

// --------------------------------------------------------
// Konten (#495)
// --------------------------------------------------------

// ACCOUNT_TYPES is shared with the account sorting/grouping views and must
// match ACCOUNT_TYPE_KEYS in server/routes/budget.js.
const ACCOUNT_TYPE_ICONS = {
  checking:   'landmark',
  savings:    'piggy-bank',
  cash:       'wallet',
  credit:     'credit-card',
  investment: 'trending-up',
  other:      'circle-dollar-sign',
};

// Kuratierte Konto-Akzentfarben. Die Werte kommen aus tokens.css
// (--chart-series-*), damit die Palette im Dark Mode mit aufgehellt wird und
// nirgends Hex-Literale im JS stehen. Leerer Wert = Modul-Akzent (Teal).
// nameKey benennt den Farbton für Screenreader — vorher stand dort der Hexcode,
// den die Sprachausgabe als „Raute-Null-F-Sieben..." vorgelesen hat.
const ACCOUNT_COLORS = [
  { value: 'var(--chart-series-2)', nameKey: 'budget.colorTeal' },
  { value: 'var(--chart-series-4)', nameKey: 'budget.colorBlue' },
  { value: 'var(--chart-series-1)', nameKey: 'budget.colorViolet' },
  { value: 'var(--chart-series-6)', nameKey: 'budget.colorMagenta' },
  { value: 'var(--chart-series-3)', nameKey: 'budget.colorOrange' },
  { value: 'var(--chart-series-7)', nameKey: 'budget.colorGreen' },
  { value: 'var(--chart-series-5)', nameKey: 'budget.colorOcher' },
];

function accountTypeLabel(type) {
  return t(`budget.accountType_${ACCOUNT_TYPES.includes(type) ? type : 'other'}`);
}

// Akzentfarbe eines Kontos für die Kachel; Fallback auf den Modul-Akzent.
function accountAccent(color) {
  return esc(color) || 'var(--module-accent)';
}

function accountName(id) {
  if (id == null) return '';
  return state.accounts.find((a) => a.id === id)?.name || '';
}

// Die Waehrung eines Kontos (#2302): jeder Betrag auf ihm steht in ihr - Saldo,
// Startsaldo, Buchungen. Ohne Konto oder ohne eigene gilt die Budget-Waehrung.
function accountCurrency(id) {
  if (id == null) return state.currency;
  return (state.accounts ?? []).find((a) => a.id === id)?.currency || state.currency;
}

// DIE WAEHRUNG DER UEBERSICHT (#2302). Auf ein Konto gefiltert stehen Karten,
// Diagramm und Summen in dessen Waehrung - es sind seine Buchungen, und sie
// stehen dort so wie auf dem Kontoauszug. Ungefiltert bleibt die
// Budget-Waehrung; alle Karten wechseln zusammen, nie eine allein.
function viewCurrency() {
  return state.accountFilterId != null ? accountCurrency(state.accountFilterId) : state.currency;
}

// --------------------------------------------------------
// State
// --------------------------------------------------------

/**
 * Account fields returned by the budget API and read by this page.
 * @typedef {object} BudgetAccount
 * @property {number} id
 * @property {string} name
 * @property {string} type
 * @property {number} current_balance
 * @property {number} [starting_balance]
 * @property {string} [currency]
 * @property {number|null} [credit_limit]
 * @property {number|null} [available_limit]
 * @property {string} [credit_bank]
 * @property {string|null} [color]
 * @property {number|boolean} [archived]
 * @property {number} [entry_count]
 * @property {number} [sort_order]
 */

let state = {
  month:       '',   // YYYY-MM
  entries:     [],
  // Fehlerobjekt des letzten Monats-Ladeversuchs, oder null. Nicht `true`:
  // `mountLoadError` liest daraus den Statuscode.
  loadError:   null,
  summary:     null,
  prevSummary: null, // Vormonat für Monatsvergleich
  loans:       { loans: [], summary: { active_count: 0, remaining_amount: 0, remaining_installments: 0 } },
  accounts:    [],
  netWorth:    0,
  // Naeherung und Teilsummen des Nettovermoegens bei Konten in mehreren
  // Waehrungen (#2302, netWorthSummary in server/routes/budget/helpers.js).
  netWorthInfo: { approx: false, ratesAt: null, byCurrency: [] },
  accountFilterId: null,      // aktiver Konto-Filter für die Transaktionsliste (Drilldown)
  accountFilterFrom: null,    // 'accounts': der Auszug kam aus dem Leseblatt eines Kontos (S10-F3)
  accountsShowArchived: false,
  categoryFilter: null,       // active category filter
  subcategoryFilter: null,    // { category, key } or null
  activeTab:   'budget',
  loanFilterId: null,
  loanStatusFilter: 'active',
  loanSort: null,              // 'start' | 'rate' | 'balance'; null = noch nicht gelesen (loanSort())
  ledgerSort: null,            // 'date' | 'amount'; null = noch nicht gelesen (ledgerSort())
  accountSort: /** @type {'default'|'name'|null} */ (null), // lazy from localStorage
  accountGroup: /** @type {'none'|'type'|null} */ (null),   // lazy from localStorage
  currency:    'EUR',
  budgetMode:  'shared',      // 'shared' (Altverhalten) | 'personal' (#476/#505)
  members:     [],            // Haushaltsmitglieder fuer den Zustaendigen-Picker (#1057)
  responsibleFilterId: null,  // aktiver Zustaendigen-Filter der Liste (#1057)
  groupByResponsible: false,  // Liste nach Zustaendigem gruppieren (#1057)
  scope:       'mine',        // Ansichts-Filter im personal-Modus: 'mine' | 'household'
  expensesOnly: false,        // Anzeige „Nur Ausgaben" (#504): Einnahmen+Saldo ausblenden
  categoriesExpanded: false,  // Kategorie-Diagramm einspaltig ganz aufgeklappt (sonst Top 3)
  plannedExpandedMonth: null, // Monat, in dem "Geplant" ganz aufgeklappt ist (sonst die naechsten 3); gilt nur fuer DIESEN Monat
  balanceExpanded: false,     // mobil: Bilanz-Karten unter der Kopfzeile aufgeklappt (balanceGlanceHtml)
  loanPaymentsExpanded: false, // Raten: alle statt der letzten sechs (renderLoanTransactions)
  meta:        { expenseCategories: [], incomeCategories: [], subcategories: {} },
  metaError:   null,
  // Zeitachse der Berichte: dieselbe Kopfleiste wie der Monat, nur mit
  // umschaltbarer Auflösung. Der Anker lebt hier statt in budget-stats.js, damit
  // beide Enden beim Tabwechsel aneinander angeglichen werden können.
  range:        'month',      // 'week' | 'month' | 'year'
  reportAnchor: todayKey(),
  reportPeriod: '',           // vom Server gemeldeter Zeitraum (nur für 'week' im Label)
  // Rohe Grenzen desselben Zeitraums (YYYY-MM-DD), fuer Containment-Pruefungen
  // (reportShowsToday()) - reportPeriod ist bereits lokalisiert formatiert und
  // nicht mehr vergleichbar.
  reportRangeFrom: null,
  reportRangeTo:   null,
  // Suche im Hauptbuch (C6): die Anfrage und ihre Treffer aus ALLEN Monaten.
  // `ledgerResults` ist null, solange nicht gesucht wird.
  ledgerQuery:     '',
  ledgerResults:   null,
  ledgerTruncated: false,
  ledgerError:     null,
};
let _ledgerSeq = 0;    // nur die juengste Suchantwort darf die Liste setzen
/* DIE LETZTE ANFRAGE GEWINNT, NICHT DIE LETZTE ANTWORT (#1781). `state.month`
 * ist der GEZEIGTE Monat und wechselt erst, wenn seine vier Abrufe da sind.
 * Solange stand nirgends, wohin die Seite unterwegs ist: zwei schnelle Klicks
 * auf "weiter" rechneten beide vom gezeigten Monat und kamen einen weit, und
 * von zwei laufenden Ladungen blieb stehen, was zuletzt ANTWORTETE.
 *
 * Deshalb zwei Dinge. Jede Ladung laeuft ueber denselben Helfer wie die
 * Dokumente (createLatestResponseApplier): eine ueberholte schreibt nichts,
 * auch ihren Fehler nicht. Und `_monthInFlight` nennt den Monat der juengsten
 * LAUFENDEN Ladung - der Merker gehoert der Anfrage und faellt mit genau ihr
 * (Erfolg, Fehler oder ueberholt), nie mit einer fremden. */
const applyLatestMonth = createLatestResponseApplier();
let _monthInFlight = null;
let _container = null;
let _user = null;
let _tablist = null;   // wireTablist-Handle: erlaubt programmatische Tab-Wechsel (sync)
let _scopeTablist = null;
let _asideFit = null;  // ResizeObserver der Uebersicht-Seitenleiste (watchAsideFit)
let _headFit = null;   // ResizeObserver des Kopfs: Stepper in eigener Zeile (watchHeadFit)

// Fähigkeiten je Untertab — EINE Quelle für Monatsnavigation, Toolbar-„+" und FAB.
// Vorher lagen diese drei Entscheidungen in getrennten Ausschluss-Listen, was sich
// widersprochen hat (Monatslabel ohne Pfeile auf „Darlehen", FAB ohne Toolbar-„+"
// auf „Berichte"). `month`: Monat ist der Bezugsrahmen des Tabs. `add`: es gibt
// eine sinnvolle Neu-Aktion (labelKey benennt sie für FAB und Toolbar-Button).
//
// `note` schließt die Lücke, die `month: false` hinterließ: der Kopf-Slot wird
// nie geleert, sondern umgeschrieben. Vorher verschwand der Zeitbezug auf fünf
// von sieben Tabs wortlos, und der Nutzer musste raten, ob der zuletzt gewählte
// Monat noch gilt (Critique 2026-07-30, P1).
//
// `range` erlaubt dem Tab, die Auflösung des Kopf-Steppers umzuschalten
// (Woche|Monat|Jahr). Die Berichte hatten dafür einen ZWEITEN Zeitraumwähler an
// anderer Position, in anderem Format und mit eigenem, nicht synchronisiertem
// Anker: Budget auf März gestellt, Wechsel auf Berichte zeigte Juli.
const TAB_CAPS = {
  'budget':         { month: true,  add: 'budget.newEntryFabLabel', label: 'newLabel.budget' },
  'plan':           { month: true,  add: 'budget.planAddBudget',                                label: 'newLabel.budgetPlan' },
  'accounts':       { month: false, note: 'budget.periodNoteAccounts',      add: 'budget.addAccount', label: 'newLabel.budgetAccount' },
  'subscriptions':  { month: false, note: 'budget.periodNoteSubscriptions', add: 'subscriptions.add', label: 'newLabel.subscriptions' },
  'loans':          { month: false, note: 'budget.periodNoteLoans',         add: 'budget.newLoan',    label: 'newLabel.budgetLoan' },
  'reports':        { month: true,  range: true, add: null },
  // EINE Neu-Aktion, und sie wohnt im Budget-Kopf wie auf jedem anderen Tab
  // (Critique 2026-09-25). Bis dahin stand hier `add: null`, und die Unterseite
  // brachte einen eigenen Sekundaerknopf und einen eigenen FAB mit - der
  // schwebte am Desktop ueber „87,50 €", weil die geteilte Regel „wo ein
  // beschrifteter Kopfknopf steht, schwebt keiner" ihn nicht kannte. Jetzt ist
  // es derselbe Weg wie ueberall: der Budget-FAB, am Desktop in den Kopf
  // gedockt, oeffnet den Ausgaben-Dialog der Unterseite (openNewSplitExpense).
  // Im Archiv blendet syncAddAction() ihn aus - die Regel dafuer fragt die
  // Unterseite selbst (canAddSplitExpense).
  //
  // OHNE KOPFNOTIZ, als einziger Reiter ohne Stepper (#1775). Hier stand "Alle
  // Gruppen" - direkt ueber Kennzahlen, die seit R17 der GEWAEHLTEN Gruppe
  // gehoeren. Die Summe aller Gruppen traegt ihr Etikett in der Gruppenwahl
  // (split-expenses.js, renderGroupsTotal), die gewaehlte Gruppe ihre eigene
  // Ueberschrift; ein dritter Satz im Kopf koennte nur einem von beiden
  // widersprechen. Der Slot haelt seine Hoehe (budget.css, .budget-nav__month).
  'split-expenses': { month: false, add: 'splitExpenses.addExpense', label: 'newLabel.splitExpenses' },
};

/** Reiter aus `?tab=` - nur einer, den es gibt (TAB_CAPS ist die Liste). */
function tabFromQuery(search) {
  const tab = new URLSearchParams(search || '').get('tab');
  return tab && Object.hasOwn(TAB_CAPS, tab) ? tab : null;
}

/* DER REITER STEHT IN DER ADRESSE (Re-Critique 2026-09-27, A5 P2-1).
 * `?tab=` wurde nur gelesen: wer auf Aufteilung wechselte und neu lud, stand
 * wieder in der Uebersicht, und wer ueber `?tab=subscriptions` kam und auf
 * Darlehen wechselte, hatte eine Adresse, die einen anderen Reiter nannte.
 * Jetzt schreibt der Wechsel `?tab=` - per replaceState, denn ein Reiter ist
 * kein Ort, zu dem "Zurueck" einzeln fuehren soll. `path` im State, weil der
 * Router ihn bei popstate liest (router.js). Fremde Parameter (`group` aus dem
 * Dashboard-Sprung) bleiben stehen. */
function tabSearch(search, tab) {
  const params = new URLSearchParams(search || '');
  params.set('tab', tab);
  return `?${params.toString()}`;
}

function writeTabToUrl(tab) {
  const loc = globalThis.location;
  const hist = globalThis.history;
  if (!loc || typeof hist?.replaceState !== 'function') return;
  const search = tabSearch(loc.search, tab);
  if (search === loc.search) return;
  const path = `${loc.pathname}${search}${loc.hash || ''}`;
  hist.replaceState({ ...(hist.state ?? {}), path }, '', path);
}

function tabCaps() {
  if (_user?.access_scope === 'split_guest') return TAB_CAPS['split-expenses'];
  return TAB_CAPS[state.activeTab] ?? TAB_CAPS.budget;
}

// --------------------------------------------------------
// Nur-lesen (#467, #1265 P7)
// --------------------------------------------------------

/**
 * Darf dieser Nutzer im Budget schreiben?
 *
 * Die VERBINDLICHE Sperre liegt am Server; dies ist die ehrliche
 * UI-Entsprechung. Ohne sie zeichneten Buchungen, Konten und Darlehen jeden
 * Schreibweg auch bei `budget: read` - Loeschen, Verbuchen, Bearbeiten,
 * Rate buchen, Kategorien verwalten -, und jeder endete am 403.
 *
 * `budget` ist der Modulname, den die Rechte wirklich fuehren
 * (server/permissions.js), anders als `birthdays` in P1. Er deckt auch
 * `/split-expenses` (server/scopes.js). Abos, Geteilte Ausgaben und der Plan
 * sind eigene Dateien mit eigenem Markup; jede fragt dasselbe Modul selbst,
 * dieser Teil regelt, was `budget.js` zeichnet.
 *
 * Als Funktion, nicht als Konstante: ein Rechtewechsel kommt ohne Reload an.
 */
function readOnly() {
  return isNavModuleReadOnly('budget');
}

// Jede `data-action` dieser Seite, die NICHT schreibt. Eine Positivliste,
// damit eine morgen ergaenzte Schreib-Aktion standardmaessig gesperrt ist.
const READ_SAFE_ACTIONS = new Set(['loan-filter', 'toggle-planned', 'toggle-loan-payments']);

// Die schreibenden Bedienhaken OHNE `data-action` - Konten, Leerzustaende und
// der Kategorie-Verwalter sind einzeln verdrahtet, nicht ueber einen Verteiler.
const WRITE_HOOKS = [
  '[data-edit]', '#budget-add-account-empty',
  '#budget-empty-loan', '#budget-manage-categories', '#empty-cta-budget',
].join(', ');

// Abos und Geteilte Ausgaben sind eingebettete Seiten mit eigenem Markup und
// eigenen Aktionsnamen (`data-action="edit"` in subscriptions.js) - und mit
// ihrer eigenen Nur-lesen-Regel. Dieser Riegel deutete ihre Namen nach der
// Liste oben, und eine Aenderung an einer der beiden Listen verschoebe still,
// was auf der anderen Seite gesperrt ist. Er bleibt deshalb draussen.
const EMBEDDED_PANELS = '#budget-subscriptions-panel, #budget-split-expenses-panel';

/**
 * Der zweite Riegel hinter dem Markup, in der ERFASSUNGSPHASE am Panel: ein
 * Knoten aus einem aelteren Render verliert hier seine Wirkung, bevor der
 * Listener am Knopf selbst laeuft. Dieselbe Bauart wie `readOnlyLatch()` in
 * health.js, weil diese Seite ihre Knoepfe ebenfalls einzeln verdrahtet.
 */
function readOnlyLatch(e) {
  if (!readOnly()) return;
  if (e.target.closest(EMBEDDED_PANELS)) return;
  const action = e.target.closest('[data-action]');
  const schreibt = action
    ? !READ_SAFE_ACTIONS.has(action.dataset.action)
    : Boolean(e.target.closest(WRITE_HOOKS));
  if (!schreibt) return;
  e.preventDefault();
  e.stopPropagation();
}

// --------------------------------------------------------
// Formatierung
// --------------------------------------------------------

// currency-Override für Darlehen in Fremdwährung (#582); ohne Argument gilt
// unverändert die haushaltweite Budget-Währung.
// Format und Vorzeichen kommen aus utils/money.js - EINE Quelle für das ganze
// Modul, damit dieselbe Zahl nicht in zwei Untertabs verschieden geschrieben ist.
function formatAmount(n, currency = state.currency) {
  return formatMoney(n, currency);
}

/* DIE UMBUCHUNGS-KARTE (#2207). Ohne Kontofilter eine Zahl: was den Monat
 * ueber Umbuchungen verlassen hat; eingehend waere dieselbe Summe, weil sich
 * beide Haelften aufheben. Auf EIN Konto gefiltert zaehlt die Richtung: eine
 * Umbuchung, die auf dem Konto ankommt, stand bis dahin in Liste und
 * Kontostand, aber in keiner Karte. Dann zwei Zeilen, Eingang und Ausgang,
 * mit Vorzeichen und bewusst ohne Netto - die Bilanz bleibt Einnahmen minus
 * Ausgaben. Der Server liefert `transfers_in` nur im Kontofilter. */
function transferSummaryHtml(s) {
  const out = Number(s?.transfers) || 0;
  const filtered = state.accountFilterId && s?.transfers_in !== undefined;
  if (!filtered) {
    return out > 0 ? `<div class="metric-card budget-transfer-summary"><div class="metric-card__label">${t('budget.summaryTransfers')}</div><div class="metric-card__value">${amountByRole(out, 'total', { currency: viewCurrency() }).text}</div></div>` : '';
  }
  const incoming = Number(s.transfers_in) || 0;
  if (!(incoming > 0) && !(out > 0)) return '';
  const flow = (key, n) => `<div class="budget-transfer-summary__flow"><dt class="budget-transfer-summary__flow-label">${t(key)}</dt><dd class="budget-transfer-summary__flow-value">${amountByRole(n, 'flow', { currency: viewCurrency() }).text}</dd></div>`;
  return `<div class="metric-card budget-transfer-summary budget-transfer-summary--split">
      <div class="metric-card__label" id="budget-transfer-summary-label">${t('budget.summaryTransfers')}</div>
      <dl class="budget-transfer-summary__flows" aria-labelledby="budget-transfer-summary-label">${flow('budget.summaryTransfersIn', incoming)}${flow('budget.summaryTransfersOut', -out)}</dl>
    </div>`;
}

// Betrag mit Rolle: die Rolle entscheidet Vorzeichen und Farbe gemeinsam.
// Siehe die Rollentabelle in utils/money.js.
function amountByRole(n, role, { currency = state.currency, tone, block } = {}) {
  return formatSignedAmount(n, { currency, role, tone, block });
}

// Beträge eines Darlehens stehen in dessen eigener Währung (#582).
function formatLoanAmount(n, loan) {
  return formatAmount(n, loan?.currency || state.currency);
}

// Gegenwert eines Darlehensbetrags in Budget-Währung, z. B. „≈ 4.600,00 €".
// '' bei Darlehen ohne Fremdwährung, damit der Normalfall unverändert bleibt.
function loanBudgetEquivalent(n, loan) {
  if (!loan?.is_foreign_currency) return '';
  return t('budget.loanConvertedAmount', { amount: formatAmount(Number(n || 0) * Number(loan.exchange_rate || 1)) });
}

// Reihenfolge und Fuegung von Monat und Jahr kommen aus der Sprache (#1607),
// nicht aus einem Leerzeichen zwischen zwei Teilen.
function formatMonthLabel(ym) {
  const [y, m] = ym.split('-');
  return formatMonthYear(y, m);
}

function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// Der Monat, in dem der HAUSHALT gerade lebt. Aus der Browser-Uhr gelesen
// sprang das Budget in der Nacht zum Monatsersten in einer anderen Zone einen
// Monat zu frueh oder zu spaet um (#829, Nachlese #851).
function currentMonth() {
  return todayKey().slice(0, 7);
}

/** Liegt der ganze Monat nach heute? Dann ist jede seiner Buchungen erwartet. */
function isForecastMonth(ym) {
  return ym > currentMonth();
}

/** Eine gebuchte Zeile mit einem Datum nach heute ist noch nicht passiert. */
function isUpcomingEntry(entry) {
  return !entry.is_pending && entry.date > todayKey();
}

// Tagesanker für einen Monat: im laufenden Monat der heutige Tag, sonst der
// Monatserste. So landet ein Wechsel Budget → Berichte im gewählten Monat,
// ohne bei „Woche" auf einen willkürlichen Tag zu springen.
function anchorForMonth(ym) {
  return ym === currentMonth() ? todayKey() : `${ym}-01`;
}

// Ein Schritt in der Auflösung des jeweiligen Tabs.
function stepAnchor(anchor, range, dir) {
  if (range === 'week') return addLocalDays(anchor, 7 * dir);
  const d = parseLocalDateKey(anchor);
  if (range === 'month') d.setMonth(d.getMonth() + dir);
  else d.setFullYear(d.getFullYear() + dir);
  return toLocalDateKey(d);
}

// Kopf-Label der Berichte: dasselbe Format wie im Budget-Tab, nur in der
// gewählten Auflösung. Monat und Jahr sind lokal ableitbar; die Wochengrenzen
// legt der Server fest, deshalb steht dort sein gemeldeter Zeitraum. Der bleibt
// über Tabwechsel hinweg stehen, statt zwischendurch auf das Ankerdatum
// zurückzufallen - ein einzelner Tag im Kopf las sich wie eine Tagesansicht.
function reportPeriodLabel() {
  if (state.range === 'year') return String(parseLocalDateKey(state.reportAnchor).getFullYear());
  if (state.range === 'month') return formatMonthLabel(state.reportAnchor.slice(0, 7));
  return state.reportPeriod;
}

function setHtml(element, html) {
  element.replaceChildren();
  element.insertAdjacentHTML('afterbegin', html);
  // Leitzahl in fester Stufe, kleiner nur bei Ueberlauf (R23, D12).
  fitMetricLeads(element);
}

// --------------------------------------------------------
// API
// --------------------------------------------------------

/** Der Monat, zu dem die Seite unterwegs ist - sonst der, den sie zeigt. */
function requestedMonth() {
  return _monthInFlight?.month ?? state.month;
}

/**
 * Neuladen nach einem Schreiben, einem Filter- oder Scope-Wechsel. Laeuft
 * gerade ein Schritt zu einem anderen Monat, laedt es DIESEN: mit dem noch
 * gezeigten Monat ueberholte das Neuladen den Schritt und naehme ihn zurueck.
 */
function reloadMonth() {
  return loadMonth(requestedMonth());
}

/**
 * Laedt einen Monat und macht ihn zum gezeigten.
 * @returns {Promise<boolean>} false, wenn eine juengere Ladung diese ueberholt
 *   hat - dann ist nichts geschrieben, und der Aufrufer blendet nichts ein.
 */
async function loadMonth(month) {
  const flight = { month };
  _monthInFlight = flight;
  const prevMonth = addMonths(month, -1);
  // Konto-Drilldown: Transaktionsliste optional auf ein Konto filtern.
  const accountQuery = state.accountFilterId ? `&account_id=${state.accountFilterId}` : '';
  // Ansichts-Scope (#476/#505): nur im personal-Modus relevant; sonst ignoriert der Server ihn.
  const scopeQuery = state.budgetMode === 'personal' ? `&scope=${state.scope}` : '';
  // Der Fehler ist ein ERGEBNIS, kein Wurf: auch er darf nur stehen bleiben,
  // wenn seine Ladung noch die juengste ist.
  const request = async () => {
    try {
      const [entriesRes, summaryRes, prevSummaryRes, loansRes] = await Promise.all([
        api.get(`/budget?month=${month}${accountQuery}${scopeQuery}`),
        // Die Bilanz folgt dem Kontofilter wie die Liste (Re-Critique
        // 2026-10-17): sonst stand neben dem Kontoauszug der Saldo des Haushalts.
        api.get(`/budget/summary?month=${month}${accountQuery}${scopeQuery}`),
        api.get(`/budget/summary?month=${prevMonth}${accountQuery}${scopeQuery}`),
        api.get('/budget/loans'),
      ]);
      return {
        entries: entriesRes.data, summary: summaryRes.data,
        prevSummary: prevSummaryRes.data, loans: loansRes.data,
      };
    } catch (err) {
      return { err };
    }
  };
  try {
    return await applyLatestMonth(request, async (result) => {
      // Ohne Yield zwischen den Feldern: Liste und Summen stammen aus EINER Ladung.
      if (result.err) {
        console.error('[Budget] loadMonth Fehler:', result.err);
        // Der Toast allein war die falsche Antwort: er verging, und darunter blieb
        // „Keine Eintraege diesen Monat" mit „Eintrag erstellen" stehen - ein
        // Serverfehler sah damit aus wie ein leerer Monat, und die Summen zeigten
        // 0. Dieselbe Verwechslung, die Einkauf und Essensplan 2026-07-30 hatten
        // (Critique P0). `renderBody` prueft das Feld jetzt VOR dem Leer-Zweig.
        state.loadError   = result.err;
        state.month       = month;
        state.entries     = [];
        state.summary     = { income: 0, expenses: 0, balance: 0, byCategory: [] };
        state.prevSummary = null;
        state.loans       = { loans: [], summary: { active_count: 0, remaining_amount: 0, remaining_installments: 0 } };
        return;
      }
      state.loadError   = null;
      state.month       = month;
      state.entries     = result.entries;
      state.summary     = result.summary;
      state.prevSummary = result.prevSummary;
      state.loans       = result.loans;
      // Nach jedem Schreiben laedt der Monat neu - die Treffer der Suche mit,
      // sonst stuende eine geloeschte Buchung weiter in der Trefferliste.
      if (state.ledgerQuery) await loadLedgerSearch(state.ledgerQuery);
    });
  } finally {
    if (_monthInFlight === flight) _monthInFlight = null;
  }
}

/* DIE SUCHE IM HAUPTBUCH (Re-Critique 2026-09-27, C6). "Wann war die letzte
 * Zahnarztrechnung?" hiess Monate blaettern. Der Server sucht ueber alle
 * Monate (GET /budget?q=), gefaltet wie die globale Suche; Konto-Drilldown und
 * Mein/Haushalt gelten weiter. Die Antwort setzt nur die Liste, nicht die
 * Seite - das Feld behaelt den Fokus. */
async function loadLedgerSearch(query) {
  const seq = ++_ledgerSeq;
  const accountQuery = state.accountFilterId ? `&account_id=${state.accountFilterId}` : '';
  const scopeQuery = state.budgetMode === 'personal' ? `&scope=${state.scope}` : '';
  try {
    const res = await api.get(`/budget?q=${encodeURIComponent(query)}${accountQuery}${scopeQuery}`);
    if (seq !== _ledgerSeq) return false;
    state.ledgerResults = res.data ?? [];
    state.ledgerTruncated = !!res.meta?.truncated;
    state.ledgerError = null;
  } catch (err) {
    if (seq !== _ledgerSeq) return false;
    console.error('[Budget] Suche im Hauptbuch:', err);
    state.ledgerResults = [];
    state.ledgerTruncated = false;
    state.ledgerError = err;
  }
  return true;
}

async function runLedgerSearch(value) {
  const query = String(value ?? '').trim().slice(0, 100);
  state.ledgerQuery = query;
  if (!query) {
    _ledgerSeq += 1;
    state.ledgerResults = null;
    state.ledgerError = null;
    paintLedger();
    return;
  }
  if (await loadLedgerSearch(query)) paintLedger();
}

/** Nur die Liste und die Statuszeile neu - Kopf, Bilanz und Suchfeld bleiben stehen. */
function paintLedger() {
  const list = _container?.querySelector('#budget-list');
  if (list) {
    list.replaceChildren();
    list.insertAdjacentHTML('beforeend', renderEntries());
    if (window.lucide) lucide.createIcons({ el: list });
  }
  const status = _container?.querySelector('#budget-ledger-status');
  if (status) status.textContent = ledgerStatusText();
}

function ledgerStatusText() {
  if (state.ledgerQuery && state.ledgerResults && !state.ledgerError) {
    const count = state.ledgerResults.length;
    if (!count) return '';
    return state.ledgerTruncated
      ? t('budget.ledgerSearchTruncated', { limit: count })
      : t('budget.ledgerSearchCount', { count });
  }

  const hasFilter = state.accountFilterId != null
    || state.categoryFilter != null
    || state.subcategoryFilter != null
    || state.responsibleFilterId != null;
  if (!hasFilter) return '';

  const entries = visibleEntries();
  const sum = entries.reduce((total, entry) => (
    total + (entry.is_pending ? 0 : Number(entry.amount) || 0)
  ), 0);
  return t('budget.ledgerFilterSummary', { count: entries.length, sum: formatAmount(sum, viewCurrency()) });
}

function findEntry(id) {
  return state.entries.find((e) => e.id === id) ?? state.ledgerResults?.find((e) => e.id === id);
}

/** Konten in der Ruecknahmefrist: lokal weg, am Server noch da (R23, D6). */
const pendingAccountDeletes = new Set();

/** Ein Konto ohne Buchungen loeschen - mit Rueckgaengig statt Rueckfrage (R23, D6). */
function deleteEmptyAccountWithUndo(account) {
  const id = account.id;
  pendingAccountDeletes.add(id);
  state.accounts = state.accounts.filter((entry) => entry.id !== id);
  renderBody();
  scheduleUndoableDelete({
    commit: async ({ keepalive } = {}) => {
      await api.delete(`/budget/accounts/${id}`, { keepalive });
      pendingAccountDeletes.delete(id);
      await loadAccounts();
      renderBody();
    },
    restore: async (err) => {
      pendingAccountDeletes.delete(id);
      if (err) showBudgetError(err);
      await loadAccounts();
      renderBody();
    },
    message: t('common.deletedNamed', { name: account.name }),
  });
}

async function loadAccounts() {
  try {
    // Immer inkl. archivierter Konten laden: für die Namensauflösung in der
    // Transaktionsliste (ein Eintrag kann einem archivierten Konto gehören) und
    // den optionalen „Archivierte anzeigen"-Modus. net_worth ignoriert archivierte
    // serverseitig; die Kachel-Liste filtert clientseitig.
    const res = await api.get('/budget/accounts?include_archived=1');
    state.accounts = (res.data?.accounts ?? []).filter((entry) => !pendingAccountDeletes.has(entry.id));
    state.netWorth = res.data?.net_worth ?? (res.data?.net_worth_by_currency ? null : 0);
    state.netWorthInfo = {
      approx: Boolean(res.data?.net_worth_approx),
      ratesAt: res.data?.net_worth_rates_at ?? null,
      byCurrency: res.data?.net_worth_by_currency ?? [],
    };
  } catch (err) {
    console.error('[Budget] loadAccounts Fehler:', err);
  }
}

async function loadBudgetMeta() {
  try {
    const res = await api.get('/budget/meta');
    state.meta = {
      expenseCategories: res.data?.expenseCategories ?? [],
      incomeCategories: res.data?.incomeCategories ?? [],
      subcategories: res.data?.subcategories ?? {},
    };
  } catch (err) {
    console.error('[Budget] meta Fehler:', err);
    state.meta = { expenseCategories: [], incomeCategories: [], subcategories: {} };
    // Gemeldet wird erst, wenn klar ist, ob die Seite ohnehin ihren
    // Fehlerzustand zeigt (reportMetaError) - dann waere der Toast derselbe
    // Fehler ein zweites Mal (Critique R19: zwei Meldungen bei einem 429).
    state.metaError = err;
    return;
  }
  state.metaError = null;
}

/**
 * Die Kategorien fehlen, die Seite steht aber: dann und nur dann ein Toast.
 * Zeigt die Seite ihren Ladefehler, sagt der schon alles - und sein
 * "Erneut versuchen" holt die Kategorien mit (renderBody, Zweig loadError).
 */
function reportMetaError() {
  if (state.metaError && !state.loadError) window.yuvomi?.showToast(t('budget.metaLoadError'), 'danger');
}

// --------------------------------------------------------
// Entry Point
// --------------------------------------------------------

/**
 * Der Zeitraum-Kopf: zurueck, Wert, vor - und dahinter der Reset. „Aktuell"
 * ist ein Reset, kein Navigationsschritt: hinter dem Stepper statt zwischen
 * Pfeil und Wert. Seit #1164 ist das die Regel fuer alle drei Zeitraum-Koepfe
 * (Kalender, Wochenplan, Budget). Als eigener Baustein, damit der
 * Verhaltenstest die GERENDERTE Reihenfolge prueft (test-budget-ui.js),
 * statt Quelltext zu lesen.
 */
function monthNavHtml() {
  // Markup und Reihenfolge kommen aus dem EINEN Baustein (utils/period-stepper.js).
  // Links/Rechts blaettern am Stepper (wirePeriodArrowKeys); die Knoepfe sagen es an.
  const keys = periodArrowKeys();
  return `${periodStepperHtml({
    prev: { id: 'budget-prev', label: t('budget.prevMonth'), keys: keys.prev },
    value: { id: 'budget-label', className: 'budget-nav__label', live: true },
    next: { id: 'budget-next', label: t('budget.nextMonth'), keys: keys.next },
    reset: { id: 'budget-today', className: 'budget-nav__today', label: t('budget.currentMonth') },
  })}
          ${statsRangeHtml()}
          <span class="budget-nav__note" id="budget-period-note" hidden></span>
  `;
}

const STATS_RANGES = ['week', 'month', 'year'];
const STATS_RANGE_LABELS = { week: 'budget.statsRangeWeek', month: 'budget.statsRangeMonth', year: 'budget.statsRangeYear' };

/**
 * DER BEREICH DER STATISTIK IST EINE WAHL AM ZEITRAUM (Critique R24
 * G4-Budget-P2-5). Die Statistik hatte zwei Zeitsteuerungen: den Stepper
 * "Oktober 2026" im Kopf UND darunter ein Segment Woche/Monat/Jahr. Jetzt
 * steht der Bereich direkt am Wert des Steppers ("Oktober 2026 | Monat ⌄"),
 * als Menue mit Haken wie die Sortierungen des Moduls; das Segment im Reiter
 * entfaellt. Nur auf dem Reiter mit Bereichen (TAB_CAPS.range) sichtbar.
 * Am Telefon teilen sich Titel und Stepper die Kopfzeile ohne Platz fuer die
 * Wahl ("B..." neben "Okt. 2026 ⌄" gemessen): dort hat dasselbe Menue einen
 * zweiten Ausloeser als erste Zeile der Statistik (budget-stats.js), je
 * Breite steht genau einer - dasselbe Muster wie das Gruppenmenue der
 * Aufteilung (popover-menu.js richtet sich am sichtbaren aus).
 */
function statsRangeHtml() {
  const range = state.range ?? 'month';
  return `
          <span class="budget-nav__range" id="budget-range-slot" hidden>
            <button type="button" class="btn btn--secondary btn--sm budget-nav__range-trigger popover-menu__trigger" id="budget-range-trigger"
                    popovertarget="budget-range-menu" aria-haspopup="menu" aria-expanded="false"
                    aria-label="${esc(t('budget.statsRangeLabel'))}: ${esc(t(STATS_RANGE_LABELS[range]))}">
              <span class="budget-range-value" id="budget-range-value">${esc(t(STATS_RANGE_LABELS[range]))}</span>
              <i data-lucide="chevron-down" class="icon-sm" aria-hidden="true"></i>
            </button>
            <div class="popover-menu budget-range-menu" id="budget-range-menu" popover role="menu" aria-label="${esc(t('budget.statsRangeLabel'))}">
              ${STATS_RANGES.map((id) => menuRadioHtml({ on: range === id, attr: 'data-stats-range', value: id, label: t(STATS_RANGE_LABELS[id]) })).join('')}
            </div>
          </span>`;
}

/** Bereich und Menue nach einem Wechsel nachziehen, ohne den Kopf neu zu bauen. */
function syncStatsRange() {
  const trigger = _container?.querySelector('#budget-range-trigger');
  if (!trigger) return;
  const label = t(STATS_RANGE_LABELS[state.range] ?? STATS_RANGE_LABELS.month);
  // Beide Ausloeser desselben Menues (Kopf und, am Telefon, die Zeile ueber
  // der Statistik) nennen denselben Bereich.
  for (const el of _container.querySelectorAll?.('.budget-nav__range-trigger') ?? [trigger]) {
    const value = el.querySelector?.('.budget-range-value');
    if (value) value.textContent = label;
    el.setAttribute?.('aria-label', `${t('budget.statsRangeLabel')}: ${label}`);
  }
  for (const item of _container.querySelectorAll?.('[data-stats-range]') ?? []) {
    const on = item.dataset.statsRange === state.range;
    item.setAttribute('aria-checked', String(on));
    item.querySelector('.popover-menu__item-check')?.classList.toggle('popover-menu__item-check--hidden', !on);
  }
}

/**
 * „Aktuell" erscheint nur, wenn der aktuelle Zeitraum nicht zu sehen ist -
 * dieselbe Sichtbarkeitsregel wie syncTodayButton() im Kalender (#1164).
 *
 * `.is-current` statt `hidden` (PR #1200 Review, Blocking 1): `hidden` nahm
 * die Box aus dem Fluss, `.budget-nav__label` daneben (`flex: 1`) wuchs in den
 * frei gewordenen Platz, und "›" ruckte um die Knopfbreite, sobald der Reset
 * erschien/verschwand - gemessen 11/11 ueber 33 Layouts, am schlimmsten von
 * allen drei Koepfen. `.is-current` (layout.css) blendet nur per `visibility`
 * aus, die Box bleibt im Fluss. `inert` nimmt Zeiger, Fokus und A11y-Baum.
 * War der Knopf fokussiert, holt sich der Fokus vorher einen Stepper daneben -
 * sonst faellt er auf `<body>` (`inert` blurred wie `display: none`).
 *
 * Laeuft NACH dem Tab-Block in updateTabs(): der entscheidet, ob der Tab
 * ueberhaupt Monatsnavigation traegt, hier wird nur verfeinert.
 *
 * „Zu sehen" heisst CONTAINMENT, nicht Ankergleichheit (Befund 4): auf den
 * Berichten ankert `anchorForMonth()` den laufenden Monat auf dem heutigen
 * Tag, jeden anderen auf dessen Ersten - `state.reportAnchor === todayKey()`
 * traf deshalb nur an einem einzigen Tag im Monat zu, obwohl der ganze Monat
 * "heute" enthaelt. `reportShowsToday()` prueft je Aufloesung den ANGEZEIGTEN
 * BEREICH (Jahr/Monat/Woche), genau wie `getRangeForView` es im Kalender tut.
 */
function reportShowsToday() {
  const today = todayKey();
  if (state.range === 'year') {
    return parseLocalDateKey(state.reportAnchor).getFullYear() === parseLocalDateKey(today).getFullYear();
  }
  if (state.range === 'month') {
    return state.reportAnchor.slice(0, 7) === currentMonth();
  }
  // Woche: die Grenzen meldet der Server (onPeriod), erst dann ist Containment
  // pruefbar. Bis dahin (erster Bildaufbau) faellt es auf Ankergleichheit
  // zurueck - der Anker ist zu dem Zeitpunkt ohnehin `todayKey()` (state-Default).
  if (state.reportRangeFrom && state.reportRangeTo) {
    return today >= state.reportRangeFrom && today <= state.reportRangeTo;
  }
  return state.reportAnchor === today;
}

function syncCurrentButton(root = _container) {
  const btn = root?.querySelector('#budget-today');
  if (!btn) return;
  const caps = tabCaps();
  const isCurrent = !caps.month || (state.activeTab === 'reports'
    ? reportShowsToday()
    : state.month === currentMonth());
  // Verbergen, Fokus-Uebergabe und `inert`: die eine Regel in period-stepper.js.
  syncPeriodReset(root, { reset: '#budget-today', isCurrent, prev: '#budget-prev', next: '#budget-next' });
}

/**
 * Setzt zurueck, was an eine Sitzung mit dem Modul gebunden ist - beim Betreten
 * der Seite. Der Zustaendigen-Filter fehlte hier (#1593): er ueberlebte den
 * Seitenwechsel, und wer zurueckkam, sah eine gekuerzte Liste. Mit ihm faellt
 * der gemerkte Name, sonst beschriftete er den naechsten Chip.
 */
function resetSessionFilters(target) {
  target.accountFilterId = null;
  target.accountFilterFrom = null;
  target.categoryFilter = null;
  target.subcategoryFilter = null;
  target.responsibleFilterId = null;
  target.responsibleFilterCachedName = '';
  target.loanFilterId = null;
  target.loanStatusFilter = 'active';
  target.accountsShowArchived = false;
}

export async function render(container, { user }) {
  _container = container;
  _user = user;
  state.month = currentMonth();
  // `state` ist ein Modul-Singleton und überlebt den Seitenwechsel. Filter sind
  // aber an eine Sitzung mit dem Modul gebunden: sonst zeigt das Budget nach
  // einer Woche noch den Kontoauszug von damals — beim Darlehens-Statusfilter
  // sogar ohne sichtbaren Hinweis. Der aktive Tab bleibt bewusst erhalten.
  resetSessionFilters(state);
  // Sprungziel von aussen (Dashboard-Kachel „Ausgleich offen"): ?tab= waehlt
  // den Reiter. Ohne Parameter bleibt der zuletzt aktive, wie bisher.
  const tabFromUrl = tabFromQuery(window.location.search);
  if (tabFromUrl) state.activeTab = tabFromUrl;
  if (user?.access_scope === 'split_guest') state.activeTab = 'split-expenses';
  // Ohne Parameter zeigt die Seite den zuletzt aktiven Reiter - die Adresse
  // nennt ihn ab jetzt auch, sonst fuehrte ein Neuladen woanders hin. Hier,
  // vor dem ersten await: der Router hat die Adresse gerade gesetzt, und
  // spaeter koennte sie schon einer anderen Seite gehoeren.
  writeTabToUrl(state.activeTab);

  if (user?.access_scope !== 'split_guest') {
    try {
      const [prefsRes, usersRes] = await Promise.all([
        api.get('/preferences'),
        // Fuer den Zustaendigen-Picker (#1057): nur Haushaltsmitglieder (#1207).
        // Faellt der Aufruf aus, bleibt die Liste leer und das Feld verschwindet -
        // eine Buchung ohne Picker ist besser als ein Formular, das gar nicht
        // aufgeht. Ein Gast bekommt hier ein 403 und landet genau dort.
        api.get('/family/members').catch(() => ({ data: [] })),
        loadBudgetMeta(),
      ]);
      state.currency = prefsRes.data?.currency ?? 'EUR';
      setFallbackCurrency(state.currency);
      state.budgetMode = prefsRes.data?.budget_mode === 'personal' ? 'personal' : 'shared';
      state.members = Array.isArray(usersRes.data) ? usersRes.data : (usersRes.data?.users ?? []);
    } catch (_) { /* Fallback auf EUR */ }
  }
  state.expensesOnly = localStorage.getItem(EXPENSES_ONLY_KEY) === '1';
  state.groupByResponsible = localStorage.getItem(GROUP_RESPONSIBLE_KEY) === '1';

  setHtml(container, `
    <div class="budget-page app-page app-page--reading page-measure--narrow" data-composition="reading">
      <div class="page-toolbar page-toolbar--wrap page-toolbar--narrow page-toolbar--period page-toolbar--period-inline budget-nav">
        <h1 class="page-toolbar__title">${t('budget.title')}</h1>
        <!-- Der Kopf-Slot bleibt auf jedem Tab besetzt: entweder Stepper oder
             ein ruhiger Kontexttext. Eine Lücke machte jeden Tabwechsel zur
             Neuorientierung (Critique 2026-07-30, P1). -->
        <div class="page-toolbar__center budget-nav__month">${monthNavHtml()}</div>
        ${state.budgetMode === 'personal' ? `
        <div class="budget-scope" role="tablist" aria-label="${t('budget.scopeLabel')}">
          ${[['mine', t('budget.scopeMine')], ['household', t('budget.scopeHousehold')]].map(([id, label]) => {
            const on = id === state.scope;
            return `<button class="sub-tab${on ? ' sub-tab--active' : ''}" type="button" role="tab" data-tab-id="${id}" aria-selected="${on ? 'true' : 'false'}" tabindex="${on ? '0' : '-1'}"><span class="sub-tab__label">${label}</span></button>`;
          }).join('')}
        </div>` : ''}
        <!-- Slot fuer die Primaeraktion: am Zeigergeraet dockt der Router den
             FAB (#fab-new-budget) hier an, mit dem Nomen des aktiven Tabs
             (TAB_CAPS.label, syncAddAction). Kein eigener Kopfknopf mehr
             (Komponenten-Kanon, Runde 7 D3). -->
        <div class="page-toolbar__actions"></div>
        <!-- Bar-Zeile des Kopfs (Werkzeugzeilen-Regel): die 7 Tabs teilten sich
             den Actions-Slot mit dem Primaerknopf und hatten bei 1280px 138px
             fuer 606px Inhalt - 1 von 7 Tabs sichtbar. -->
        <div class="budget-tabs page-toolbar__bar" role="tablist" aria-label="${t('budget.tabsLabel')}">
          ${[
            ...(user?.access_scope === 'split_guest' ? [] : [
              ['budget',        t('budget.budgetTab')],
              ['accounts',      t('budget.accountsTab')],
              ['plan',          t('budget.planTab')],
              ['subscriptions', t('subscriptions.tabLabel')],
              ['loans',         t('budget.loansTab')],
              ['reports',       t('budget.reportsTab')],
            ]),
            ['split-expenses',  t('splitExpenses.tabLabel')],
          ].map(([id, label]) => {
            const on = id === state.activeTab;
            return `<button class="sub-tab${on ? ' sub-tab--active' : ''}" id="budget-tab-${id}" type="button" role="tab" data-tab-id="${id}" aria-controls="budget-body" aria-selected="${on ? 'true' : 'false'}" tabindex="${on ? '0' : '-1'}"><span class="sub-tab__label">${label}</span></button>`;
          }).join('')}
        </div>
      </div>
      <div id="budget-body" role="tabpanel" tabindex="0" style="flex:1;display:flex;flex-direction:column;overflow:hidden;">
        ${renderSkeletonList({ rows: 6, lines: 2 })}
      </div>
      <button class="page-fab" id="fab-new-budget" aria-label="${t('budget.newEntryFabLabel')}" data-dock-label="${t('newLabel.budget')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>
    </div>
  `);

  if (window.lucide) lucide.createIcons({ el: container });
  watchHeadFit(container.querySelector('.budget-nav'));
  // `#budget-body` bleibt ueber jeden renderBody() hinweg dasselbe Element -
  // nur seine Kinder werden ersetzt -, also genuegt EIN Riegel pro Seitenaufbau.
  container.querySelector('#budget-body')?.addEventListener('click', readOnlyLatch, true);

  const budgetBody = _container.querySelector('#budget-body');

  budgetBody?.addEventListener('click', (event) => onBudgetBodyClick(event, budgetBody));

  // Werkzeug-Menue der Buchungsliste (listToolsMenuHtml): Position, Schliessen
  // und Pfeiltasten haengen an der stabilen Wurzel, nicht am ersetzten Panel.
  installPopoverMenus(container);

  // Vor dem ersten Laden synchronisieren, nicht erst danach: `state.month` und
  // `state.activeTab` stehen schon, also kann „Aktuell" seinen Zielzustand VOR
  // dem ersten Bildaufbau bekommen. Sonst rendert monthNavHtml() ihn sichtbar,
  // der Ladevorgang laeuft, und erst renderBody() (nach dem Await) versteckt
  // ihn wieder - ein sichtbares Aufblitzen bei jedem frischen Laden von
  // /budget (PR #1200 Review, Befund 5).
  syncCurrentButton();

  if (user?.access_scope !== 'split_guest') {
    // Konten einmalig beim Mount laden (Salden sind monatsunabhängig; kein
    // Nachladen pro Monatswechsel). Namensliste versorgt die Transaktions-Meta.
    await Promise.all([loadMonth(state.month), loadAccounts()]);
  } else {
    state.summary = { income: 0, expenses: 0, balance: 0, byCategory: [] };
    state.prevSummary = null;
    state.entries = [];
  }
  renderBody();
  wireNav();
  reportMetaError();
}

// --------------------------------------------------------
// Navigation
// --------------------------------------------------------

const bodyEl = () => _container.querySelector('#budget-body');

// `swap: false` setzt der Wisch, der sein eigenes Hereingleiten mitbringt
// (utils/period-swipe.js) - kein zweiter Uebergang darueber.
// Liefert, ob der Schritt GEZEICHNET hat: ein ueberholter laesst das alte
// Panel stehen, und der Wisch darf es dann nicht hereingleiten lassen.
async function stepPeriod(dir, { swap = true } = {}) {
  if (state.activeTab === 'reports') {
    state.reportAnchor = stepAnchor(state.reportAnchor, state.range, dir);
    if (swap) swapPeriod(bodyEl(), dir, renderBody);
    else renderBody();
    return true;
  }
  // Vom ANGEFRAGTEN Monat aus: ein zweiter Klick, waehrend der erste laedt,
  // fuehrt einen Monat weiter als dieser, nicht noch einmal zum selben (#1781).
  // Ein ueberholter Schritt blendet nichts ein - das tut der, der ihn ueberholt hat.
  if (!await loadMonth(addMonths(requestedMonth(), dir))) return false;
  if (swap) swapPeriod(bodyEl(), dir, () => { renderBody(); updateLabel(); });
  else { renderBody(); updateLabel(); }
  return true;
}

/** "Aktuell": zurueck zum laufenden Zeitraum des Reiters. */
async function jumpToCurrentPeriod() {
  if (state.activeTab === 'reports') {
    // Containment statt Ankergleichheit (Befund 4, wie in reportShowsToday()):
    // ein Klick, waehrend der Anker schon im heutigen Bereich liegt, waere
    // sonst ein sichtbares No-Op, obwohl der Knopf `inert` sein sollte.
    if (reportShowsToday()) return;
    const back = todayKey() < state.reportAnchor ? -1 : 1;
    state.reportAnchor = todayKey();
    swapPeriod(bodyEl(), back, renderBody);
    return;
  }
  const m = currentMonth();
  // Gemessen am angefragten Monat (#1781): ist die Seite schon dorthin
  // unterwegs, ist der Klick erledigt; kommt sie von einem Schritt, der noch
  // laedt, zaehlt dessen Ziel fuer die Richtung.
  const from = requestedMonth();
  if (m === from) return;
  // 'YYYY-MM' vergleicht sich als Text: zurueck zum laufenden Monat oder vor.
  const back = m < from ? -1 : 1;
  if (!await loadMonth(m)) return;
  swapPeriod(bodyEl(), back, () => { renderBody(); updateLabel(); });
}

/**
 * Reiterwechsel. Eine Zeitachse ueber den Wechsel hinweg: der Monat aus dem
 * Budget-Tab wird zum Anker der Berichte und umgekehrt. Vorher hielt
 * budget-stats.js einen eigenen Anker, sodass ein im Budget gewaehlter Maerz in
 * den Berichten weiter als Juli erschien (Critique 2026-07-30, P1).
 *
 * GEMESSEN AM ANGEFRAGTEN MONAT (#1781). Wer "weiter" tippt und in die Berichte
 * wechselt, bevor der Monat da ist, nahm sonst den noch GEZEIGTEN als Anker mit
 * - und der Rueckweg lud genau den und nahm den Schritt zurueck.
 */
async function changeTab(id, { direction = 0 } = {}) {
  const prev = state.activeTab;
  state.activeTab = id;
  writeTabToUrl(id);
  if (id === 'reports' && prev !== 'reports') {
    state.reportAnchor = anchorForMonth(requestedMonth());
  }
  // Nur der Reiterwechsel blendet (in Schrittrichtung der Leiste) - ein
  // Neuaufbau desselben Reiters (Filter, Speichern) nicht.
  swapContent(_container.querySelector('#budget-body'), renderBody, { direction });
  if (prev === 'reports' && id !== 'reports') {
    const ym = state.reportAnchor.slice(0, 7);
    if (ym !== requestedMonth()) {
      await loadMonth(ym);
      if (state.activeTab === id) renderBody();
    }
  }
}

/**
 * Woche/Monat/Jahr der Statistik wechseln (Menue am Zeitraum, statsRangeHtml):
 * die Aufloesung gehoert dem Modul und ueberlebt den Reiterwechsel; der Inhalt
 * wechselt mit einer Blende ohne Richtung, Kopf und Menue ziehen nach.
 */
function changeStatsRange(range) {
  if (!STATS_RANGES.includes(range)) return;
  state.range = range;
  syncStatsRange();
  if (state.activeTab === 'reports') swapContent(bodyEl(), renderBody);
}

function wireNav() {
  // Bereich der Statistik am Zeitraum (Critique R24 G4-Budget-P2-5).
  _container.querySelector('#budget-range-menu')?.addEventListener('click', (e) => {
    const item = e.target.closest('[data-stats-range]');
    if (!item) return;
    e.currentTarget.hidePopover?.();
    changeStatsRange(item.dataset.statsRange);
    // Der Fokus geht an den Ausloeser, der in dieser Breite steht.
    [..._container.querySelectorAll('.budget-nav__range-trigger')]
      .find((el) => el.getClientRects().length > 0)?.focus();
  });
  // EIN Stepper für alle Tabs mit Zeitbezug. Welche Achse er bewegt, sagt der
  // Tab: Budget und Plan rechnen in Monaten, die Berichte in ihrer gewählten
  // Auflösung. Vorher trugen die Berichte einen zweiten Stepper im Panel.
  // Der neue Zeitraum kommt von der Seite, zu der man blaettert (swapPeriod,
  // utils/period-stepper.js) - vorher ein harter Schnitt.
  // WISCHEN BLAETTERT DEN ZEITRAUM WIE IM KALENDER (R17, Bewegung): auf den
  // Reitern mit Zeitachse (`TAB_CAPS.month`: Budget, Plan, Berichte) holt ein
  // waagerechter Wisch den naechsten bzw. vorigen Zeitraum - derselbe Stepper
  // wie die Pfeile, die der Weg fuer Tastatur und Maus bleiben. Senkrecht
  // gewinnt das Scrollen (Richtungssperre in period-swipe.js); eine Leiste,
  // die selbst waagerecht scrollt, und ein Eingabefeld behalten ihren Finger.
  // `#budget-body` ueberlebt jeden renderBody(); dem Finger folgt sein erstes
  // Kind, das Panel des Reiters.
  wirePeriodSwipe(bodyEl(), {
    enabled: () => Boolean(tabCaps().month) && !state.loadError,
    ignore: PERIOD_SWIPE_IGNORE,
    onStep: (step) => stepPeriod(step, { swap: false }),
  });
  _container.querySelector('#budget-prev').addEventListener('click', () => stepPeriod(-1));
  _container.querySelector('#budget-next').addEventListener('click', () => stepPeriod(1));
  _container.querySelector('#budget-today').addEventListener('click', jumpToCurrentPeriod);
  wirePeriodArrowKeys(_container.querySelector('#budget-prev')?.parentElement ?? null);
  // Ansichts-Scope (Mein Budget / Haushalt) — nur im personal-Modus vorhanden.
  // Dieselbe Verhaltensschicht wie die Haupt-Tabs: Roving-Tabindex ohne
  // Pfeiltasten wäre eine Tastaturfalle (nur ein Button per Tab erreichbar).
  _scopeTablist = wireTablist(_container.querySelector('.budget-scope'), {
    activeId: state.scope,
    onChange: async (id) => {
      state.scope = id;
      await reloadMonth();
      renderBody();
    },
  });
  // Die gleitende Auswahl-Kapsel (utils/segment-indicator.js) - dieselbe
  // Bewegung wie jede Segment- und Tab-Leiste der App (Kanon, Runde 7 D8).
  // Beide Leisten leben im Kopf und ueberstehen jeden Tabwechsel; die Kapsel
  // folgt dem Aktiv-Wechsel von wireTablist selbst.
  const scopeBar = _container.querySelector('.budget-scope');
  if (scopeBar) attachSegmentIndicator(scopeBar);
  // Neu-Aktion je Tab - spiegelt TAB_CAPS.add. Tabs ohne Neu-Aktion (Berichte,
  // Aufteilung im Archiv) blenden den FAB aus, der Handler bleibt dort folgenlos.
  // Den FAB blendet CSS aus (html[data-module-readonly]); der Handler
  // bleibt trotzdem gesperrt - ausgeblendet ist nicht unerreichbar. Der
  // Plan-Zweig ruft openAddPlan() direkt; der Koerper des Plans traegt seit
  // R10 (L11) keinen eigenen Anlegen-Knopf mehr.
  const addHandler = () => {
    if (readOnly()) return;
    switch (state.activeTab) {
      case 'subscriptions':  openSubscriptionModal(); return;
      case 'plan':           openAddPlan(); return;
      case 'accounts':       openAccountModal(); return;
      case 'loans':          openLoanModal(); return;
      case 'split-expenses': openNewSplitExpense(); return;
      case 'reports':        return;
      default:               openBudgetModal({ mode: 'create' });
    }
  };
  findPageFab('fab-new-budget').addEventListener('click', addHandler);
  // Geteilte Tablist-Verhaltensschicht (Klick + Pfeiltasten/Home/End + Roving-
  // Tabindex + ARIA) — dieselbe Grammatik wie Rewards/Haushaltshilfe statt einer
  // modul-eigenen Nachbildung (utils/tablist.js). wireTablist malt den aktiven
  // Tab (sub-tab--active/aria/tabindex); renderBody übernimmt nur noch den Inhalt.
  _tablist = wireTablist(_container.querySelector('.budget-tabs'), {
    activeId: state.activeTab,
    onChange: changeTab,
  });
  // Edge-Fade + Aktiver-Tab-in-Sicht übernimmt jetzt wireTablist zentral
  // (Audit A2-18: gleiche Affordanz für Budget, Haushaltshilfe, Rewards).
  attachSegmentIndicator(_container.querySelector('.budget-tabs'));
  updateLabel();
}

// Umschalter-Leisten, die im Panel sitzen, werden von renderBody() mit-neugebaut.
// Ohne Rückgabe des Fokus endet die Tastaturnavigation nach dem ersten
// Pfeildruck im Nichts - der Nutzer müsste sich von vorn durchtabben.
function refocusSegmented(barSelector) {
  _container.querySelector(`${barSelector} .segmented__item.is-active`)?.focus();
}

function updateLabel() {
  const lbl = _container.querySelector('#budget-label');
  if (!lbl) return;
  const reports = state.activeTab === 'reports';
  lbl.textContent = reports ? reportPeriodLabel() : formatMonthLabel(state.month);
  // Die Kurzform fuer die Titelzeile mobil (layout.css, `--period-inline`):
  // neben dem Large Title bleiben dem Label rund 96px, „September 2026"
  // braucht 128. Nur der Monat hat eine; Jahr und Woche stehen wie sie sind.
  const ym = reports ? (state.range === 'month' ? state.reportAnchor.slice(0, 7) : null) : state.month;
  const [y, m] = ym ? ym.split('-') : [];
  lbl.setAttribute('data-short', ym ? formatMonthYear(y, m, { month: 'short' }) : lbl.textContent);
}

// --------------------------------------------------------
// Uebersicht: Seitenleiste nur anheften, wenn sie ganz hineinpasst
// --------------------------------------------------------

/* STICKY NUR, WENN DIE LEISTE IN DEN SCROLLPORT PASST.
 * Ab ~960px Container steht die Bilanz samt Kategorien rechts neben den
 * Buchungen und bleibt beim Scrollen stehen (budget.css, .budget-overview).
 * Eine angeheftete Leiste, die hoeher ist als der Scrollport, zeigte ihr
 * unteres Ende aber erst am Listenende - mit vielen Kategorien oder auf einem
 * niedrigen Fenster waeren die letzten Kategorien dann fast unerreichbar. Die
 * Hoehe der Leiste haengt an den Daten (Kategorienzahl, Hinweiszeile), nicht am
 * Fenster, deshalb misst ein ResizeObserver statt einer Media-Query. Ohne
 * Klasse scrollt die Leiste einfach mit - derselbe EINE Scrollport. */
function watchAsideFit(panel) {
  _asideFit?.disconnect();
  _asideFit = null;
  const aside = panel?.querySelector('.budget-overview__aside');
  if (!aside || typeof ResizeObserver === 'undefined') return;
  const check = () => {
    if (!aside.isConnected) { _asideFit?.disconnect(); _asideFit = null; return; }
    aside.classList.toggle('budget-overview__aside--pinned', aside.offsetHeight <= panel.clientHeight);
  };
  _asideFit = new ResizeObserver(check);
  _asideFit.observe(panel);
  _asideFit.observe(aside);
}

// --------------------------------------------------------
// Kopf: der Stepper weicht, wenn der Titel neben ihm nicht ganz steht
// --------------------------------------------------------

const HEAD_OWN_ROW = 'budget-nav--period-own-row';

/* DER STEPPER BEKOMMT EINE EIGENE ZEILE, WENN DER TITEL SIE BRAUCHT (#2443).
 * Neben dem 192px-Stepper bleiben dem Large Title Breite minus 264px. #2440
 * legte den Stepper nur unter 390px darunter, und ab 390px stand der Titel in
 * elf Sprachen gekuerzt (es "Presupuesto" 195px in 126px bei 390, in 166px
 * bei 430). Der Titel bleibt gross (DESIGN.md, Kopfregel mobil), also misst
 * der Kopf jetzt den Titel selbst, in jeder Breite und Sprache.
 *
 * GEMESSEN WIRD DIE EINE ZEILE, NICHT DER GERADE GEZEIGTE ZUSTAND (Hysterese):
 * die Klasse geht fuer die Messung kurz ab, der Titel steht dann so, wie er
 * neben dem Stepper stuende, und `scrollWidth > clientWidth` heisst gekuerzt.
 * In der eigenen Zeile passt jeder Titel - wer dort misst, schaltet sofort
 * zurueck und flackert. Beides geschieht im selben Rueckruf vor dem Bild, die
 * Zwischenstellung wird nie gemalt.
 *
 * EINGEKLAPPT WIRD NICHT GEMESSEN (R19): der Titel ist dann aus dem Bild, die
 * Regel in budget.css gilt nur `:not(.is-collapsed)`, und die Klasse haelt den
 * Stand von oben. Beobachtet werden der Kopf (Breite, Einklappen) und der Slot
 * des Zeitraums: auf der Aufteilung traegt er nichts, und der Reiterwechsel
 * aendert seine Breite, nicht die des Kopfs. Der Monatswechsel aendert keine
 * der beiden - das Label hat eine feste Breite (budget.css, R16). */
function syncHeadFit(nav) {
  if (!nav?.isConnected || nav.classList.contains('is-collapsed')) return;
  const title = nav.querySelector(':scope > .page-toolbar__title');
  if (!title) return;
  const had = nav.classList.contains(HEAD_OWN_ROW);
  nav.classList.remove(HEAD_OWN_ROW);
  // Ein verborgener Kopf (0px) sagt nichts; er meldet sich, sobald er steht.
  const cut = title.clientWidth > 0 ? title.scrollWidth > title.clientWidth : had;
  nav.classList.toggle(HEAD_OWN_ROW, cut);
}

function watchHeadFit(nav) {
  _headFit?.disconnect();
  _headFit = null;
  syncHeadFit(nav);
  if (!nav || typeof ResizeObserver === 'undefined') return;
  _headFit = new ResizeObserver(() => {
    if (!nav.isConnected) { _headFit?.disconnect(); _headFit = null; return; }
    syncHeadFit(nav);
  });
  _headFit.observe(nav);
  const slot = nav.querySelector(':scope > .budget-nav__month');
  if (slot) _headFit.observe(slot);
}

// --------------------------------------------------------
// Body
// --------------------------------------------------------

/* Wo ein waagerechter Kontakt NICHT den Zeitraum blaettert: Leisten, die selbst
 * waagerecht scrollen (`.u-scroll-fade`: Chip- und Filterreihen), die
 * Diagrammflaeche der Berichte (`.budget-stats__points` - dort waehlt der
 * waagerechte Zug den Tag, wie ein Regler) und Eingabefelder. */
const PERIOD_SWIPE_IGNORE = '.u-scroll-fade, .budget-stats__points, input, textarea, select, [contenteditable]';

const BUDGET_ENTRY = '#budget-list .budget-entry[data-id]';

/* DIE BUCHUNGSLISTE BEWEGT SICH WIE JEDE LISTE (R17, Bewegung): wer eine
 * Buchung angelegt, geloescht oder per "Rueckgaengig" zurueckgeholt hat,
 * zeichnet hierueber neu - die neue Zeile zieht auf, was die Stelle wechselt,
 * gleitet (utils/list-motion.js). Traeger ist `#budget-body`: `#budget-list`
 * baut jeder renderBody() neu, wiedererkannt wird die Zeile an `data-id`.
 * Filter, Suche, Reiter und Monat zeichnen weiter ueber renderBody() bzw.
 * swapContent/swapPeriod - dort wechselt die Frage, nicht die Liste. */
function redrawEntries() {
  const body = _container?.querySelector('#budget-body');
  if (!body) return;
  redrawList(body, renderBody, { selector: BUDGET_ENTRY, keyAttr: 'data-id' });
}

/** Die Zeile einer Buchung klappt aus, bevor die Liste ohne sie neu steht. */
function collapseEntryThenRedraw(id) {
  const owner = _container;
  const row = owner?.querySelector(`#budget-list .budget-entry[data-id="${id}"]`) ?? null;
  collapseRow(row).then(() => { if (_container === owner) redrawEntries(); });
}

function renderBody() {
  const body = _container.querySelector('#budget-body');
  if (!body) return;
  watchAsideFit(null);
  updateLabel();

  // Vor jedem Tab-Zweig: nach einem Ladefehler sind Eintraege UND Summen leer,
  // und ohne diese Pruefung gewinnt der Leer-Zweig. Der Wiederholen-Weg laedt
  // den Monat neu und rendert danach denselben Tab.
  if (state.loadError) {
    updateTabs();
    setHtml(body, '<div class="budget-tab-panel page-scrollport" data-scroll-port="budget" id="budget-error-panel"></div>');
    mountLoadError(body.querySelector('#budget-error-panel'), {
      title: t('budget.loadError'),
      description: t('common.loadErrorDescription'),
      error: state.loadError,
      retryLabel: t('common.retry'),
      onRetry: async () => {
        await Promise.all([reloadMonth(), state.metaError ? loadBudgetMeta() : null]);
        renderBody();
        reportMetaError();
      },
    });
    return;
  }

  const s    = state.summary;
  const p    = state.prevSummary;
  updateTabs();
  if (state.activeTab === 'reports') {
    setHtml(body, '<div class="budget-tab-panel page-scrollport budget-tab-panel--reports" data-scroll-port="budget" id="budget-reports-panel"></div>');
    renderStats(body.querySelector('#budget-reports-panel'), {
      user: _user, currency: state.currency,
      budgetMode: state.budgetMode, scope: state.scope,
      formatAmount, categoryLabel, esc,
      // Die Katalog-Reihenfolge traegt die Farbe der Kategorie (R19).
      expenseCategoryKeys: expenseCategories().map((c) => c.key),
      // Zeitraum und Auflösung gehören dem Modul, nicht dem Panel: der Stepper
      // sitzt im geteilten Kopf, das Panel wählt nur noch die Auflösung.
      range: state.range,
      anchor: state.reportAnchor,
      // Der Leerzustand der Statistik legt von dort einen Eintrag an (R17);
      // bei `read` gibt es die Handlung nicht. Das Panel reicht den Zeitraum
      // mit, den es zeigt - der Dialog datiert den Eintrag dort hinein.
      onAddEntry: readOnly() ? null : (period) => openBudgetModal({ mode: 'create', period }),
      // Die Wochengrenzen kennt der Server; das Kopf-Label holt sie sich von dort
      // nach, statt die Wochenlogik ein zweites Mal im Client zu führen. Die
      // rohen Grenzen (reportRangeFrom/To) braucht reportShowsToday() für die
      // Containment-Prüfung von „Aktuell" bei Auflösung „Woche".
      onPeriod: ({ from, to }) => {
        state.reportPeriod = dateRangeText(from, to);
        state.reportRangeFrom = from;
        state.reportRangeTo   = to;
        if (state.activeTab === 'reports' && state.range === 'week') {
          updateLabel();
          syncCurrentButton();
        }
      },
    }).catch((err) => console.error('[Budget] stats render error:', err));
    return;
  }
  if (state.activeTab === 'plan') {
    setHtml(body, '<div class="budget-tab-panel page-scrollport budget-tab-panel--reading budget-tab-panel--plan" data-scroll-port="budget" id="budget-plan-panel"></div>');
    renderPlans(body.querySelector('#budget-plan-panel'), {
      user: _user, currency: state.currency, month: state.month,
      budgetMode: state.budgetMode, scope: state.scope,
      formatAmount, categoryLabel, esc,
      expenseCategories: expenseCategories(),
      // Identitaetsfarbe je Kategorie wie in Uebersicht und Statistik (D9).
      categoryColor: (category) => categoryColor(categoryColors(state.summary?.byCategory), category),
      categoryTexture: (category) => categoryTexture(categoryColors(state.summary?.byCategory), category),
    }).catch((err) => console.error('[Budget] plans render error:', err));
    return;
  }
  if (state.activeTab === 'loans') {
    setHtml(body, renderLoansPage());
    wireLoansPage();
    if (window.lucide) lucide.createIcons({ el: body });
    growBars(body, { selector: '.budget-loan-card__progress span', memo: 'budget-loans' });
    return;
  }
  if (state.activeTab === 'accounts') {
    const paint = () => {
      setHtml(body, renderAccountsPage());
      wireAccountsPage();
      if (window.lucide) lucide.createIcons({ el: body });
    };
    paint(); // sofort aus dem State (beim Mount geladen)
    // Salden nach zwischenzeitlichen Einträgen frisch ziehen, ohne den Wechsel zu blockieren.
    loadAccounts().then(() => { if (state.activeTab === 'accounts') paint(); });
    return;
  }
  if (state.activeTab === 'subscriptions') {
    setHtml(body, '<div class="budget-tab-panel page-scrollport budget-tab-panel--subscriptions" data-scroll-port="budget" id="budget-subscriptions-panel"></div>');
    renderSubscriptions(body.querySelector('#budget-subscriptions-panel'), { user: _user }).catch((err) => {
      console.error('[Budget] subscriptions render error:', err);
    });
    return;
  }
  if (state.activeTab === 'split-expenses') {
    setHtml(body, '<div class="budget-tab-panel page-scrollport budget-tab-panel--split-expenses" data-scroll-port="budget" id="budget-split-expenses-panel"></div>');
    const panel = body.querySelector('#budget-split-expenses-panel');
    // Der Titel war bisher der Modulname („Geteilte Ausgaben") und die
    // Fehlermeldung stand darunter als Beschreibung - ein Leerzustand, der
    // aussieht, als sei nichts angelegt. Titel ist jetzt der Fehler selbst,
    // und es gibt einen Weg zurueck.
    const loadSplitExpenses = () => renderSplitExpenses(panel, { embedded: true, user: _user, onAddableChange: syncAddAction })
      .catch((err) => {
        console.error('[Budget] split expenses render error:', err);
        mountLoadError(panel, {
          title: t('splitExpenses.loadError'),
          description: t('common.loadErrorDescription'),
          error: err,
          retryLabel: t('common.retry'),
          onRetry: loadSplitExpenses,
        });
      });
    loadSplitExpenses();
    return;
  }

  // Reines Ausgaben-Tracking (keine Einnahmen im Monat): balance = -Ausgaben ist eine
  // Tautologie, die prominente rote Zahl liest sich als „ich bin im Minus" (#504).
  // Dann neutral färben; der Saldo-Trend ist ohne echten Saldo ebenfalls ohne Aussage
  // und entfällt. Sobald Einnahmen existieren, bleibt alles beim Alten (rot = echte
  // Mehrausgabe, grün = Überschuss).
  const balanceNeutral = s.income === 0 && s.balance < 0;
  const balanceClass = balanceNeutral
    ? 'metric-card--balance-neutral'
    : s.balance >= 0
      ? 'metric-card--balance-positive'
      : 'metric-card--balance-negative';
  // Der Monatsname selbst, nicht das erste Wort des Labels: wo die Sprache das
  // Jahr voranstellt ("2026년 10월"), waere das erste Wort das Jahr (#1607).
  const prevLabel = p ? getMonthName(parseInt(p.month.split('-')[1], 10) - 1).slice(0, 3) : '';

  /* EIN MONAT, DER NOCH KOMMT, IST EINE PROGNOSE (Critique 2026-09-25). Seine
   * Buchungen sind Serien, die der Server beim Aufruf fuer den Monat anlegt -
   * gezaehlt wie gebuchtes Geld, aber keine davon ist passiert. Der Saldo stand
   * gruen da wie ein Fakt („Saldo 3.498,53 €"). Der Client braucht dafuer
   * keine Server-Angabe: jede Buchung eines spaeteren Monats liegt nach heute.
   * Der Titel sagt es als Text, der Saldo verliert den Ton der Tatsache. */
  const forecast = isForecastMonth(state.month);
  const balanceTone = forecast ? 'metric-card--forecast' : balanceClass;

  // Erwartete Buchungen stecken in keiner der drei Karten (#637). Ohne diese
  // Zeile verschwaende das Geld zwischen zwei Monatsansichten: die Buchung steht
  // in der Liste, taucht aber in keiner Summe auf, und niemand koennte sagen,
  // um wie viel die Uebersicht deshalb daneben liegt.
  const pendingTotal = (s.pending?.income || 0) + (s.pending?.expenses || 0);
  const pendingNote = s.pending?.count
    ? `<p class="budget-pending-note">
         <i data-lucide="clock" class="icon-sm" aria-hidden="true"></i>
         <span>${esc(t('budget.pendingSummary', {
           count: s.pending.count,
           amount: amountByRole(pendingTotal, 'flow', { currency: viewCurrency() }).text,
         }))}</span>
       </p>`
    : '';

  // „Nur Ausgaben" (#504): Einnahmen- und Saldo-Karte entfallen ganz, die Ausgaben-
  // Karte trägt die Zeile allein. Wer ausschließlich Ausgaben erfasst, sieht so keinen
  // (neutralen) Saldo und keine Dauer-Null bei den Einnahmen. Liste, Diagramm und
  // CSV-Export bleiben unberührt - der Umschalter fokussiert nur die Zusammenfassung.
  const expensesOnly = state.expensesOnly;
  // Rolle `total`: die Richtung steht im Label („Einnahmen", „Ausgaben"), nicht
  // im Vorzeichen. Das frühere Math.abs stand nur bei den Ausgaben und war damit
  // eine stille Ausnahme - jetzt ist es die Rolle, die für beide Karten gilt.
  const incomeCard = `
      <div class="metric-card metric-card--income">
        <div class="metric-card__label">${t('budget.income')}</div>
        <div class="metric-card__value">${amountByRole(s.income, 'total', { currency: viewCurrency() }).text}</div>
        ${p ? renderTrend(s.income, p.income, prevLabel) : ''}
      </div>`;
  // Ausgaben-Trend im Betragsraum (Math.abs), wie die Zahl auf der Karte:
  // die API liefert expenses signiert negativ, aber „+954 € ggü. Jul" muss
  // hier „954 € mehr ausgegeben" heißen.
  const expensesCard = `
      <div class="metric-card metric-card--expenses">
        <div class="metric-card__label">${t('budget.expenses')}</div>
        <div class="metric-card__value">${amountByRole(s.expenses, 'total', { currency: viewCurrency() }).text}</div>
        ${p ? renderTrend(Math.abs(s.expenses), Math.abs(p.expenses), prevLabel) : ''}
      </div>`;
  // Rolle `balance`: hier trägt die Zahl selbst die Richtung.
  // DER SALDO FUEHRT (Critique R18): eine Display-Stufe in der Seitenleiste,
  // Einnahmen und Ausgaben eine Stufe leiser (panel.css `.metric-card--lead`).
  const balanceCard = `
      <div class="metric-card budget-balance-card ${balanceTone} ${leadCardClass(amountByRole(s.balance, 'balance', { currency: viewCurrency() }).text)}">
        <div class="metric-card__label">${t('budget.balance')}</div>
        <div class="metric-card__value">${amountByRole(s.balance, 'balance', { currency: viewCurrency() }).text}</div>
        ${p && !balanceNeutral ? renderTrend(s.balance, p.balance, prevLabel) : ''}
      </div>`;

  const chartBlocks = categoryBlocks(s.byCategory);
  /* EIN LEERER MONAT HAT KEINE BILANZ (Critique 2026-09-25). Dreimal „0,00 €"
   * in 28px ueber einem Leerzustand, der drei Saetze stapelte, war der lauteste
   * Teil einer Seite ohne Inhalt. Ohne Buchung und ohne erwartete Buchung
   * entfaellt die Seitenleiste ganz; der Leerzustand spricht allein. */
  const monthEmpty = !state.entries.length && !s.income && !s.expenses && !s.pending?.count;
  setHtml(body, `
    <div class="budget-tab-panel page-scrollport budget-tab-panel--budget" data-scroll-port="budget">
    <!-- EIN Scrollport (das Panel). Ab ~960px Container zwei Spalten: links die
         Buchungen als Hauptinhalt, rechts Bilanz und Kategorien, sticky. Die
         Seitenleiste steht im Markup VORN, damit Lese- und Tab-Reihenfolge
         einspaltig dieselbe bleibt (Bilanz, Kategorien, Buchungen). -->
    <div class="budget-overview">
    ${monthEmpty ? '' : `<div class="budget-overview__aside">
    ${balanceGlanceHtml(s, { expensesOnly, forecast, balanceTone })}
    <div class="budget-balance-details${state.balanceExpanded ? ' is-expanded' : ''}" id="budget-balance-details">
    <!-- Kopfzeile der Bilanz: Titel links, "Nur Ausgaben" rechts - der
         Umschalter wirkt nur auf die Karten darunter und steht deshalb in
         deren Kopf statt in einer eigenen Zeile ueber der Seite. -->
    <div class="budget-summary-head">
      <h2 class="u-section-title" id="budget-summary-title">${t(forecast ? 'budget.summaryTitleForecast' : 'budget.summaryTitle')}</h2>
      ${/* DER GETEILTE CHIP (R22, D9): bis dahin eine eigene 32px-Pille mit
           12px-Schrift neben der 40px hohen Werkzeugzeile des Journals
           (Suche, Mehr). `.filter-chip--sm` ist am Zeiger 40, am Finger 48px
           hoch - eine Hoehe je Zeile (D8) - und traegt den Aktivzustand der
           Chipreihen. */ ''}
      <button class="filter-chip filter-chip--sm budget-expenses-toggle${expensesOnly ? ' filter-chip--active' : ''}"
              id="budget-expenses-only" type="button" role="switch"
              aria-checked="${expensesOnly ? 'true' : 'false'}"
              title="${t('budget.expensesOnlyHint')}">
        <i data-lucide="receipt" aria-hidden="true"></i>
        <span>${t('budget.expensesOnly')}</span>
      </button>
    </div>
    <!-- Zusammenfassung -->
    <div class="metric-grid${expensesOnly ? ' metric-grid--expenses-only' : ' metric-grid--led'}">
      ${expensesOnly ? expensesCard : incomeCard + expensesCard + balanceCard}
    </div>
    ${transferSummaryHtml(s)}
    </div>
    ${pendingNote}

    <!-- Kategorie-Balken -->
    ${s.byCategory.length ? `
    <div class="budget-chart-section${state.categoriesExpanded ? ' is-expanded' : ''}">
      <!-- Kopfzeile wie die der Bilanz: Titel links, das Aufklappen rechts -
           in der Zeile, die der Titel ohnehin belegt, statt als eigene
           Fusszeile unter den Balken. Unter dem Titel steht, solange der
           Einnahmen-Block eingeklappt ist, seine Summe (chartIncomeLine). -->
      <div class="budget-chart-head">
        <div class="budget-chart-head__text">
          <h2 class="budget-chart-section__title u-section-title">${t('budget.byCategory')}</h2>
          ${chartIncomeLine(chartBlocks)}
        </div>
        ${chartHasMore(chartBlocks) ? `
        <button type="button" class="budget-chart-more" id="budget-chart-more"
                aria-expanded="${state.categoriesExpanded ? 'true' : 'false'}" aria-controls="budget-chart">
          <span class="budget-chart-more__label">${esc(chartMoreLabel(s.byCategory.length))}</span>
          <i data-lucide="chevron-down" class="icon-sm budget-chart-more__icon" aria-hidden="true"></i>
        </button>` : ''}
      </div>
      <p class="sr-only">${esc(chartSummary(s.byCategory))}</p>
      <div class="budget-chart" id="budget-chart">
        ${renderCategoryBars(s.byCategory)}
      </div>
    </div>` : ''}
    </div>`}

    <!-- Transaktionsliste -->
    <div class="budget-list-section">
      <div class="budget-list-header section-toolbar">
        <div class="budget-list-header__lead">
          <h2 class="budget-list-header__title u-section-title" tabindex="-1">${t('budget.transactions')}</h2>
          ${state.accountFilterId ? `
          <button class="budget-account-chip" id="budget-clear-account-filter" type="button"
                  aria-label="${t('budget.clearAccountFilter')}">
            <i data-lucide="wallet" class="icon-sm" aria-hidden="true"></i>
            <span>${esc(accountName(state.accountFilterId))}</span>
            <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
          </button>
          ${statementCreditLimitHtml()}` : ''}
          ${state.responsibleFilterId != null ? `
          <button class="budget-account-chip" id="budget-clear-responsible-filter" type="button"
                  aria-label="${esc(t('budget.clearResponsibleFilter'))}">
            <i data-lucide="user-round" class="icon-sm" aria-hidden="true"></i>
            <span>${esc(responsibleFilterLabel(state))}</span>
            <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
          </button>` : ''}
          ${budgetChipHtml()}
          ${ledgerSortNoteHtml()}
        </div>
        <!-- Suche im Hauptbuch (C6): das geteilte Feld im Kopf der Liste, die es
             filtert - mobil in seiner Icon-Form (layout.css, .section-toolbar),
             damit die erste Buchung nicht um eine Feldzeile nach unten rutscht.
             Es sucht in allen Monaten; die Statuszeile darunter sagt, wie viele. -->
        ${renderPageSearch({
    id: 'budget-ledger-search',
    label: t('budget.ledgerSearchLabel'),
    placeholder: t('budget.ledgerSearchPlaceholder'),
    value: state.ledgerQuery,
    clearLabel: t('common.searchClear'),
    className: 'budget-list-header__search',
  })}
        <div class="budget-list-header__actions">${listToolsMenuHtml()}</div>
      </div>
      <div class="budget-subcategory-breakdown">
        ${renderSubcategoryBreakdowns()}
      </div>
      <p class="budget-list-search__status" id="budget-ledger-status" role="status">${esc(ledgerStatusText())}</p>
      <div class="budget-list" id="budget-list">
        ${renderEntries()}
      </div>
    </div>
    </div>
    </div>
  `);

  if (window.lucide) lucide.createIcons({ el: body });
  // Die Kategorie-Balken wachsen an ihren Wert (vom letzten gezeigten aus) -
  // ihre Transition lief nie, weil der Endwert schon im Markup steht (ux.js).
  growBars(body, { selector: '.budget-bar-row__fill', memo: 'budget-categories' });
  watchAsideFit(body.querySelector('.budget-tab-panel--budget'));
  const ledgerSearch = wirePageSearch(body, { id: 'budget-ledger-search', delay: 250, onQuery: runLedgerSearch });
  // Am Listenknoten, nicht am Treffer: paintLedger() tauscht nur den Inhalt.
  body.querySelector('#budget-list')?.addEventListener('click', (event) => {
    if (!event.target.closest('[data-budget-reset-search]')) return;
    ledgerSearch?.clear();
    runLedgerSearch('');
    ledgerSearch?.input?.focus();
  });
  _container.querySelector('#empty-cta-budget')?.addEventListener('click', () => {
    document.querySelector('.page-fab')?.click();
  });
  _container.querySelector('#budget-expenses-only')?.addEventListener('click', () => {
    state.expensesOnly = !state.expensesOnly;
    try { localStorage.setItem(EXPENSES_ONLY_KEY, state.expensesOnly ? '1' : '0'); } catch (_) { /* Private-Mode: nur diese Sitzung */ }
    vibrate(10);
    renderBody();
  });
  _container.querySelector('#budget-chart-more')?.addEventListener('click', toggleCategoryChart);
  _container.querySelector('#budget-categories-more')?.addEventListener('click', toggleCategoryChart);
  _container.querySelector('#budget-balance-more')?.addEventListener('click', toggleBalanceDetails);
  _container.querySelector('#budget-manage-categories')?.addEventListener('click', openCategoryManager);
  _container.querySelector('#budget-clear-account-filter')?.addEventListener('click', async () => {
    const from = state.accountFilterFrom;
    state.accountFilterId = null;
    state.accountFilterFrom = null;
    // Aus dem Leseblatt eines Kontos gekommen: das x fuehrt in die Konten zurueck.
    if (from === 'accounts') {
      state.activeTab = 'accounts';
      _tablist?.sync('accounts');
      writeTabToUrl('accounts');
    } else {
      await reloadMonth();
    }
    renderBody();
    if (from === 'accounts') _container.querySelector('#budget-body')?.focus();
  });
  // Sortierung und Konto aus dem Werkzeug-Menue des Listenkopfs (R19). Die
  // Sortierzeile oeffnet dasselbe Menue (wie bei den Darlehen: kein zweites
  // `popovertarget`, das Menue richtet sich am ersten Ausloeser aus).
  _container.querySelector('#budget-ledger-sort-note')?.addEventListener('click', () => {
    _container.querySelector('#budget-list-tools-menu')?.showPopover?.();
  });
  _container.querySelector('#budget-list-tools-menu')?.addEventListener('click', async (e) => {
    const sortItem = e.target.closest('[data-ledger-sort]');
    const accountSortItem = e.target.closest('[data-account-sort]');
    const accountGroupItem = e.target.closest('[data-account-group]');
    const accountItem = e.target.closest('[data-ledger-account]');
    if (!sortItem && !accountSortItem && !accountGroupItem && !accountItem) return;
    if (sortItem) {
      state.ledgerSort = normalizeLedgerSort(sortItem.dataset.ledgerSort);
      try { localStorage.setItem(LEDGER_SORT_KEY, state.ledgerSort); } catch (_) { /* Private-Mode: nur diese Sitzung */ }
    } else if (accountSortItem) {
      setAccountViewSort(accountSortItem.dataset.accountSort);
    } else if (accountGroupItem) {
      toggleAccountViewGroup();
    } else {
      const id = accountItem.dataset.ledgerAccount ? parseInt(accountItem.dataset.ledgerAccount, 10) : null;
      if (id === state.accountFilterId) return;
      // Aus dem Menue gewaehlt: das x am Chip bleibt in der Uebersicht.
      state.accountFilterFrom = null;
      state.accountFilterId = id;
      // Der Kontoauszug kommt vom Server (`account_id`), wie beim Drilldown.
      await reloadMonth();
    }
    renderBody();
    // Der Eintrag lag im Menue, das mit dem Neuaufbau verschwindet - der Fokus
    // geht an dessen Knopf zurueck statt auf <body>.
    _container.querySelector('.budget-list-tools')?.focus();
  });

  // Zustaendigen-Filter und Gruppierung arbeiten auf den SCHON geladenen Zeilen
  // (#1057) - kein Nachladen, der Monat liegt vollstaendig vor.
  _container.querySelector('#budget-clear-responsible-filter')?.addEventListener('click', () => {
    state.responsibleFilterId = null;
    renderBody();
  });
  _container.querySelector('#budget-group-responsible')?.addEventListener('click', () => {
    state.groupByResponsible = !state.groupByResponsible;
    try { localStorage.setItem(GROUP_RESPONSIBLE_KEY, state.groupByResponsible ? '1' : '0'); } catch (_) { /* Private-Mode */ }
    vibrate(10);
    renderBody();
    // Der Eintrag lag im Menue, das mit dem Neuaufbau verschwindet - der Fokus
    // geht an dessen Knopf zurueck statt auf <body>.
    _container.querySelector('.budget-list-tools')?.focus();
  });
  // Traeger ist `#budget-body`: `#budget-list` baut jeder renderBody() neu.
  stagger(_container.querySelector('#budget-list')?.querySelectorAll('.budget-entry') ?? [], { host: _container.querySelector('#budget-body') });

  _container.querySelector('#budget-list')?.addEventListener('click', async (e) => {
    // Der Riegel vor der ersten Aktion (siehe READ_SAFE_ACTIONS): das Markup
    // nimmt die Affordanz, das hier nimmt auch dem uebrig gebliebenen Knoten
    // die Wirkung. Der Zustaendigen-Filter traegt kein `data-action` und
    // bleibt - er liest nur.
    const action = e.target.closest('[data-action]');
    if (action && readOnly() && !READ_SAFE_ACTIONS.has(action.dataset.action)) return;

    const confirmBtn = e.target.closest('[data-action="confirm"]');
    if (confirmBtn) { await openConfirmBookingModal(parseInt(confirmBtn.dataset.id, 10)); return; }

    const plannedBtn = e.target.closest('[data-action="toggle-planned"]');
    if (plannedBtn) { togglePlanned(plannedBtn); return; }

    // Ein Klick auf die Avatare filtert auf diese Person (#1057) - dieselbe
    // Geste wie der Konto-Drilldown, und sie braucht kein eigenes Bedienelement
    // in einer Kopfzeile, die schon voll ist.
    const respBtn = e.target.closest('[data-responsible]');
    if (respBtn) {
      const id = parseInt(respBtn.dataset.responsible, 10);
      toggleResponsibleFilter(state, id);
      renderBody();
      return;
    }

    // Die erwartete Abo-Zahlung (#1844) hat keine Buchung, die sich oeffnen
    // liesse; ihre Zeile wechselt in den Abo-Reiter, wo das Abo steht und
    // verlaengert wird. Ohne `data-action`, wie der Zustaendigen-Filter: der
    // Wechsel liest nur und gilt auch bei `budget: read`.
    const subscriptionRow = e.target.closest('[data-open-subscription]');
    if (subscriptionRow && !action) {
      // setActive() malt die Leiste und ruft changeTab() mit der Richtung.
      // Der Fokus geht auf den Reiter: der getippte Knopf verschwindet mit
      // dem Wechsel, und ohne Umzug fiele er auf <body>.
      // Ein Filter aus einem frueheren Besuch der Abo-Liste bliebe sonst
      // stehen, und das Abo, zu dem die Zeile fuehrt, fehlte dort.
      clearSubscriptionFilters();
      _tablist?.setActive('subscriptions', { focus: true });
      return;
    }

    // DER TIPP OEFFNET DAS LESEBLATT (R24, E1; Critique G4-Budget-P2-4).
    // Mit Schreibrecht steht Bearbeiten als der eine Primaerknopf darin; bei
    // `read` dieselbe Ansicht ohne Fuss (openEntryReadView).
    const item = e.target.closest('.budget-entry[data-id]');
    if (item && !action) {
      const entry = findEntry(parseInt(item.dataset.id, 10));
      if (entry) openEntryReadView(entry, { editable: !readOnly() && !entry.details_hidden });
    }
  });

  // Kein keydown-Handler mehr: Enter/Space auf dem Titel-Button feuert dessen
  // nativen click, der ueber die Delegation oben im Edit-Modal landet.
}

// Der leere Schluessel ist die Zeile "Ohne Unterkategorie" und hat kein eigenes Label.
function categoryFilterLabel() {
  if (state.subcategoryFilter == null) return categoryLabel(state.categoryFilter);
  const key = state.subcategoryFilter.key;
  const sub = key ? subcategoryLabel(key) : t('budget.withoutSubcategory');
  return `${categoryLabel(state.categoryFilter)} › ${sub}`;
}

function budgetChipHtml() {
  let chip = '';
  if (state.categoryFilter != null) {
    if (state.subcategoryFilter != null) {
      chip = `<button class="budget-account-chip" type="button"
                    data-clear-subcategory-category="${esc(state.categoryFilter)}"
                    data-clear-subcategory-key="${esc(state.subcategoryFilter.key)}"
                    aria-label="${esc(t('budget.clearCategoryFilter', {
                      name: categoryFilterLabel(),
                    }))}">
              <i data-lucide="tag" class="icon-sm" aria-hidden="true"></i>
              <span>${esc(categoryFilterLabel())}</span>
              <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
            </button>`;
    } else {
      chip = `<button class="budget-account-chip" type="button"
                    data-clear-category-filter="${esc(state.categoryFilter)}"
                    aria-label="${esc(t('budget.clearCategoryFilter', {
                      name: categoryLabel(state.categoryFilter),
                    }))}">
              <i data-lucide="tag" class="icon-sm" aria-hidden="true"></i>
              <span>${esc(categoryLabel(state.categoryFilter))}</span>
              <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
            </button>`;
    }
  }
  return chip;
}

function updateTabs() {
  _container.classList.toggle('budget-page--split-active', state.activeTab === 'split-expenses' || _user?.access_scope === 'split_guest');
  _container.classList.toggle('budget-page--loans-active', state.activeTab === 'loans');
  _container.classList.toggle('budget-page--subscriptions-active', state.activeTab === 'subscriptions');
  // Tab-Optik (aktive Pille, aria-selected, Roving-Tabindex) trägt jetzt
  // wireTablist; hier bleiben nur Panel-Verknüpfung und Scroll-Fade.
  const panel = _container.querySelector('#budget-body');
  if (panel) panel.setAttribute('aria-labelledby', `budget-tab-${state.activeTab}`);
  // Scroll-Fade der Tab-Leiste hält wireScrollFade selbst aktuell (Audit F-06).

  // Monatsnavigation als Block: entweder der ganze Monats-Umschalter gehört zum
  // Tab oder keines seiner Teile. Kein sichtbares Monatslabel ohne Pfeile mehr.
  const caps = tabCaps();
  ['#budget-prev', '#budget-next', '#budget-today', '#budget-label'].forEach((selector) => {
    const el = _container.querySelector(selector);
    if (el) el.hidden = !caps.month;
  });
  // Verfeinerung fuer „Aktuell" (#1164): auf dem aktuellen Zeitraum bleibt der
  // Reset verborgen, auch wenn der Tab Monatsnavigation traegt.
  syncCurrentButton();
  // Wo kein Stepper steht, steht der Grund: der Slot bleibt besetzt, statt eine
  // Lücke zu hinterlassen, die der Nutzer als „Monat gilt noch" lesen könnte.
  const note = _container.querySelector('#budget-period-note');
  if (note) {
    note.hidden = !caps.note;
    if (caps.note) note.textContent = t(caps.note);
  }
  const rangeSlot = _container.querySelector('#budget-range-slot');
  if (rangeSlot) rangeSlot.hidden = !caps.range;
  syncStatsRange();

  syncAddAction();
}

/**
 * EIN Anlege-Knopf je Tab: der FAB (#fab-new-budget), mobil schwebend, am
 * Zeigergeraet vom Router in den Kopf gedockt. Er zeigt die Aktion des aktiven
 * Tabs - oder gar nichts (Berichte hat keine Neu-Aktion; die Aufteilung im
 * Archiv auch nicht). Eigene Funktion, weil die eingebettete Aufteilung sie
 * bei jedem Archiv-Wechsel erneut ruft (onAddableChange), ohne den ganzen
 * Tab-Abgleich.
 *
 * JEDER TAB NENNT SEIN NOMEN (Komponenten-Kanon, Runde 7 D3). Vorher trug der
 * handgeschriebene Kopfknopf nur auf zwei Tabs ein Wort ("Eintrag",
 * "Ausgabe") und auf Plan, Konten, Abos und Darlehen ein nacktes "+", weil
 * `newLabel` nur Nomen je MODUL kannte. Jetzt hat jeder Tab seins
 * (`TAB_CAPS.label`), und das sichtbare Wort steht weiter nur dort, wo es zur
 * Aktion passt: `setPageFabAction` zieht Nomen, `aria-label` und das Wort am
 * schon angedockten Knopf gemeinsam nach - nie ein Nomen des vorigen Tabs
 * (WCAG 2.5.3, Codex-Review zu PR #754).
 */
function syncAddAction() {
  const caps = tabCaps();
  const splitBlocked = caps === TAB_CAPS['split-expenses'] && !canAddSplitExpense();
  const add = splitBlocked ? null : caps.add;
  const addLabel = add ? t(add) : '';
  const fab = findPageFab('fab-new-budget');
  if (!fab) return;
  // Kein `onClick`: der Handler haengt einmal per addEventListener (render()),
  // setPageFabAction setzt nur `onclick` und laesst ihn stehen.
  // Ein versteckter Knopf behaelt ein Nomen: ohne `data-dock-label` dockt der
  // Router ihn nicht an (dockFabIntoToolbar), und wer per `?tab=reports`
  // einsteigt, saehe ihn nach dem Wechsel auf einen Anlege-Tab schwebend
  // statt im Kopf - dasselbe Muster wie der Kontext-FAB der Gesundheit.
  setPageFabAction(fab, {
    hidden: !add,
    label: addLabel,
    dockLabel: add ? t(caps.label) : (fab.dataset.dockLabel || t('newLabel.budget')),
  });
  // Den Titel mit dem Kuerzel zieht setPageFabAction mit dem aria-label nach.
}

/* ZWEI SKALEN STATT EINER (Critique 2026-09-25, P2). Einnahmen und Ausgaben
 * teilten sich ein Maximum (`maxAbs` ueber alle Kategorien): das Gehalt
 * setzte die Skala, und die Ausgaben schrumpften auf 2-68px - der Vergleich
 * UNTER den Ausgaben, die eigentliche Frage des Diagramms, war nicht mehr
 * abzulesen. Jetzt zwei Bloecke, jeder nach seinem eigenen Maximum. Die Anteile
 * bleiben ehrlich (kein Boden im Anteil): verglichen wird nur noch innerhalb
 * eines Blocks, und die Bloecke tragen ihren Namen und ihre Summe als Text.
 *
 * Die Bloecke rechnen mit den getrennten Summen je Kategorie (`income`,
 * `expenses` aus /budget/summary), nicht mit dem Saldo `total`: eine Kategorie
 * mit Ein- UND Ausgaben steht in beiden, und jeder Block summiert sich zu
 * seiner Kennzahl-Karte. Ohne die Felder (aeltere Antwort) entscheidet das
 * Vorzeichen des Saldos wie bisher. */
function categoryBlocks(byCategory) {
  const part = (c, kind) => {
    if (kind === 'transfers') return Number(c.transfers) || 0;
    const own = kind === 'expenses' ? c.expenses : c.income;
    if (own != null) return Number(own) || 0;
    const total = Number(c.total) || 0;
    return kind === 'expenses' ? Math.min(total, 0) : Math.max(total, 0);
  };
  const block = (kind) => byCategory
    .map((c) => ({ category: c.category, amount: part(c, kind) }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  return { expenses: block('expenses'), income: block('income'), transfers: block('transfers') };
}

const CHART_BLOCKS = [
  { kind: 'expenses', labelKey: 'budget.expenses' },
  { kind: 'income', labelKey: 'budget.income' },
  { kind: 'transfers', labelKey: 'budget.summaryTransfers' },
];

function blockTotal(rows) {
  return rows.reduce((sum, r) => sum + r.amount, 0);
}

/* KEIN MINUS UNTER "AUSGABEN" (R23, Critique g4). Der Blocktitel nennt die
 * Richtung schon - "Ausgaben -3.046,11 €" und darunter "-1.620,99 €" je Zeile
 * sagte sie in jeder Zeile ein zweites Mal. Ausgaben und Einnahmen stehen als
 * Betrag (Rolle `total`, die Richtung steht im Label); Umbuchungen behalten ihr
 * Vorzeichen, denn dort IST es die Auskunft (hinein oder hinaus). */
function blockAmountText(amount, kind) {
  return kind === 'transfers'
    ? amountByRole(amount, 'flow', { currency: viewCurrency() }).text
    : amountByRole(amount, 'total', { currency: viewCurrency() }).text;
}

/* Wie in der Statistik: der Anteil steht nur bei Ausgaben, leise hinter dem Betrag. */
function shareHtml(part, total) {
  return ` <span class="budget-bar-row__share">${esc(sharePercent(part, total))}</span>`;
}

// Screenreader-Zusammenfassung des Kategorie-Diagramms (Audit 1.7): je Block
// Anzahl Kategorien + groesster Posten mit Anteil AM BLOCK - seit den
// getrennten Skalen ist ein Anteil an Einnahmen plus Ausgaben keine Aussage
// mehr. Wird als .sr-only-Text vor dem rein visuellen Balken-Chart ausgegeben.
function chartSummary(byCategory) {
  const blocks = categoryBlocks(byCategory);
  return CHART_BLOCKS
    .filter(({ kind }) => blocks[kind].length)
    .map(({ kind, labelKey }) => {
      const rows = blocks[kind];
      const total = Math.abs(blockTotal(rows)) || 1;
      return `${t(labelKey)}: ${t('budget.chartSummary', {
        count: rows.length,
        top: categoryLabel(rows[0].category),
        pct: Math.round((Math.abs(rows[0].amount) / total) * 100),
      })}`;
    })
    .join('. ');
}

/* EINSPALTIG ZEIGT DAS DIAGRAMM DIE DREI GROESSTEN AUSGABEN (Critique
 * 2026-09-25, P1). Neun Kategorien kosteten mobil 483px - die erste Buchung
 * stand bei y=986, unter dem Falz, und auf 1024x768 (Sidebar, 740px Container)
 * ebenso. Die Frage „wohin ging das Geld" beantworten die groessten Ausgaben.
 * Der Einnahmen-Block steht dann nur als EINE Summenzeile im Titel des
 * Diagramms (sie teilt sich die Hoehe der Titelzeile, kostet also keine) und
 * kommt beim Aufklappen als eigener Block dazu. Gibt es keine Ausgaben, fuehrt
 * der Einnahmen-Block.
 *
 * Die Auswahl ist eine Markierung, keine Kuerzung der Daten: alle Zeilen
 * stehen im Markup, und budget.css blendet nur aus - und nur, solange die
 * Uebersicht einspaltig ist (dieselbe 960px-Container-Grenze wie der
 * Zweispalter). Neben den Buchungen hat das Diagramm seine eigene Spalte und
 * bleibt voll. Aufgeklappt gilt fuer den ganzen Besuch, auch ueber den
 * Monatswechsel. */
const CHART_LEAD = 3;

function chartLeadKind(blocks) {
  return blocks.expenses.length ? 'expenses' : blocks.income.length ? 'income' : 'transfers';
}

/** Blendet die einspaltige Kurzfassung etwas aus? Nur dann gibt es den Knopf. */
function chartHasMore(blocks) {
  const lead = chartLeadKind(blocks);
  return blocks[lead].length > CHART_LEAD
    || CHART_BLOCKS.some(({ kind }) => kind !== lead && blocks[kind].length > 0);
}

/* Die Summe des eingeklappten Einnahmen-Blocks, als zweite Zeile unter dem
 * Titel „Nach Kategorie". Sie steht nur, solange der Block selbst verborgen
 * ist (einspaltig, eingeklappt) - budget.css blendet sie sonst aus. */
function chartIncomeLine(blocks) {
  if (chartLeadKind(blocks) !== 'expenses' || !blocks.income.length) return '';
  return `
          <p class="budget-chart-head__income">
            <span>${esc(t('budget.income'))}</span>
            <span class="budget-chart-head__income-amount">${amountByRole(blockTotal(blocks.income), 'flow', { currency: viewCurrency() }).text}</span>
          </p>`;
}

function chartMoreLabel(count) {
  return state.categoriesExpanded
    ? t('budget.showFewerCategories')
    : t('budget.showAllCategories', { count });
}

/* Auf- und Zuklappen ohne Neuaufbau: der Knopf behaelt Fokus und Position,
 * nur Klasse, aria-expanded und Beschriftung ziehen nach. ZWEI Knoepfe steuern
 * denselben Zustand - der im Diagrammkopf (einspaltig ab 640px) und die Zeile
 * der mobilen Kopfzeile (balanceGlanceHtml); je Breite ist nur einer zu sehen,
 * beide muessen aber dasselbe sagen, wenn die Breite wechselt. Die Zeile
 * behaelt ihren Namen („Alle Kategorien (N)"), ihr Zustand steht im Chevron
 * und in aria-expanded - wie jede Gruppenzeile. */
function toggleCategoryChart() {
  state.categoriesExpanded = !state.categoriesExpanded;
  const section = _container?.querySelector('.budget-chart-section');
  section?.classList.toggle('is-expanded', state.categoriesExpanded);
  for (const btn of _container?.querySelectorAll('#budget-chart-more, #budget-categories-more') ?? []) {
    btn.setAttribute('aria-expanded', state.categoriesExpanded ? 'true' : 'false');
    const label = btn.querySelector('.budget-chart-more__label');
    if (label) label.textContent = chartMoreLabel(state.summary?.byCategory?.length ?? 0);
  }
}

/* MOBIL GEHOERT DER PLATZ DEM HAUPTBUCH (Re-Critique 2026-09-27, A5 P2-5).
 * Unter 640px standen Bilanz-Titel, drei Kennzahl-Karten und das Diagramm vor
 * den Buchungen - die erste Buchung bei y=634 von 844, knapp zwei Zeilen
 * sichtbar. Jetzt steht dort EINE kompakte Kopfzeile in einem Zeilentraeger:
 * Saldo mit Ein/Aus daneben, darunter die Zeile „Alle Kategorien (N)". Beide
 * Zeilen sind Aufklapper: die Bilanz klappt die Kennzahl-Karten samt
 * Vormonatstrend und „Nur Ausgaben" auf, die Kategorien das volle Diagramm -
 * nichts faellt weg, es wartet nur hinter einem Tipp.
 *
 * Nur Markup: budget.css zeigt den Traeger erst unter 640px und blendet dort
 * die eingeklappten Bereiche aus. Ab 640px bleibt alles wie es war (Karten,
 * Top 3, Zweispalter ab 960px Container). Der Traeger ist `.row-carrier`,
 * keine Kennzahl-Karte: eine Zeile, die zusammenfasst und aufklappt, wie die
 * Gruppenzeilen in Apple Wallet und Einstellungen.
 *
 * EINZEILIG BIS AUFGEKLAPPT (Critique 2026-10-16, P2 mobil): Saldo-Zeile plus
 * Ein/Aus-Zeile plus Kategorien-Zeile standen zusammen 136px hoch, die erste
 * Buchung bei y=354. `budget-glance--fold` stellt Etikett und Saldo in EINE
 * Zeile; Ein/Aus und die Kategorien-Zeile erscheinen erst, wenn die Bilanz
 * aufgeklappt ist (panel.css). Die Zahl fuehrt weiter, eine Stufe kleiner. */
function balanceGlanceHtml(s, { expensesOnly, forecast, balanceTone }) {
  const tone = forecast ? 'forecast'
    : balanceTone === 'metric-card--balance-positive' ? 'positive'
      : balanceTone === 'metric-card--balance-negative' ? 'negative' : 'neutral';
  const lead = expensesOnly
    ? { label: t('budget.expenses'), value: amountByRole(s.expenses, 'total', { currency: viewCurrency() }).text, tone: 'neutral' }
    : { label: t(forecast ? 'budget.summaryTitleForecast' : 'budget.balance'), value: amountByRole(s.balance, 'balance', { currency: viewCurrency() }).text, tone };
  const flows = expensesOnly ? '' : `
        <span class="budget-glance__flows">
          <span class="budget-glance__flow">${esc(t('budget.income'))} <span class="budget-glance__amount">${amountByRole(s.income, 'total', { currency: viewCurrency() }).text}</span></span>
          <span class="budget-glance__flow">${esc(t('budget.expenses'))} <span class="budget-glance__amount">${amountByRole(s.expenses, 'total', { currency: viewCurrency() }).text}</span></span>
        </span>`;
  const count = s.byCategory?.length ?? 0;
  return `
    <div class="row-carrier budget-glance budget-glance--fold ${glanceLeadClass(lead.value)}">
      <button type="button" class="budget-glance__row budget-glance__balance" id="budget-balance-more"
              aria-expanded="${state.balanceExpanded ? 'true' : 'false'}" aria-controls="budget-balance-details">
        <span class="budget-glance__lead">
          <span class="budget-glance__label">${esc(lead.label)}</span>
          <span class="budget-glance__value budget-glance__value--${lead.tone}">${lead.value}</span>
        </span>${flows}
        <i data-lucide="chevron-down" class="icon-sm budget-glance__chevron" aria-hidden="true"></i>
      </button>
      ${count ? `
      <button type="button" class="budget-glance__row budget-glance__categories" id="budget-categories-more"
              aria-expanded="${state.categoriesExpanded ? 'true' : 'false'}" aria-controls="budget-chart">
        <span class="budget-glance__title">${esc(t('budget.showAllCategories', { count }))}</span>
        <i data-lucide="chevron-down" class="icon-sm budget-glance__chevron" aria-hidden="true"></i>
      </button>` : ''}
    </div>`;
}

/* Wie toggleCategoryChart: ohne Neuaufbau, der Knopf behaelt den Fokus. */
function toggleBalanceDetails() {
  state.balanceExpanded = !state.balanceExpanded;
  _container?.querySelector('#budget-balance-details')?.classList.toggle('is-expanded', state.balanceExpanded);
  _container?.querySelector('#budget-balance-more')?.setAttribute('aria-expanded', state.balanceExpanded ? 'true' : 'false');
}

/* EIN WERKZEUG-MENUE FUER DIE BUCHUNGSLISTE (Critique 2026-09-25, P1; Muster
 * „one tools menu" der Dokumente, #1469). Kategorien verwalten, CSV-Export und
 * die Gruppierung nach Zustaendigen standen als bis zu drei beschriftete
 * Knoepfe neben „Transaktionen" und brachen mobil in eine zweite und dritte
 * Zeile um (Listenkopf 124px). Sie aendern nicht, WELCHE Buchungen man sieht -
 * sie sind Werkzeuge, und die stehen auf jeder Breite an derselben Stelle.
 *
 * Die Gruppierung ist ein Umschalter (menuitemcheckbox mit Haken), der Export
 * ein Link: der Server liefert die Datei, das Menue schliesst beim Klick
 * (popover-menu.js). Ohne einen einzigen Eintrag (Nur-lesen, leerer Monat,
 * niemand zustaendig) gibt es auch keinen Knopf. */
/**
 * Die gewaehlte Sortierung des Hauptbuchs (Critique R19, Persona Alex) - wie
 * loanSort(): beim ersten Zeichnen aus dem Geraetespeicher, danach aus dem State.
 */
function ledgerSort() {
  if (state.ledgerSort == null) {
    let stored = null;
    try { stored = localStorage.getItem(LEDGER_SORT_KEY); } catch (_) { /* Private-Mode: Voreinstellung */ }
    state.ledgerSort = normalizeLedgerSort(stored);
  }
  return state.ledgerSort;
}

const ACCOUNT_SORT_LABELS = {
  default: 'budget.accountViewSortDefault',
  name: 'budget.accountViewSortName',
};

/** @returns {'default'|'name'} The selected account order. */
function accountViewSort() {
  if (state.accountSort == null) {
    let stored = null;
    try { stored = localStorage.getItem(ACCOUNT_SORT_KEY); } catch { /* Private-Mode: Voreinstellung */ }
    state.accountSort = normalizeAccountSort(stored);
  }
  return state.accountSort;
}

/** @returns {'none'|'type'} The selected account grouping. */
function accountViewGroup() {
  if (state.accountGroup == null) {
    let stored = null;
    try { stored = localStorage.getItem(ACCOUNT_GROUP_KEY); } catch { /* Private-Mode: Voreinstellung */ }
    state.accountGroup = normalizeAccountGroup(stored);
  }
  return state.accountGroup;
}

/** @param {unknown} value */
function setAccountViewSort(value) {
  state.accountSort = normalizeAccountSort(value);
  try { localStorage.setItem(ACCOUNT_SORT_KEY, state.accountSort); } catch { /* Private-Mode: nur diese Sitzung */ }
}

function toggleAccountViewGroup() {
  state.accountGroup = accountViewGroup() === 'type' ? DEFAULT_ACCOUNT_GROUP : 'type';
  try { localStorage.setItem(ACCOUNT_GROUP_KEY, state.accountGroup); } catch { /* Private-Mode: nur diese Sitzung */ }
}

const LEDGER_SORT_LABELS = {
  date: 'budget.ledgerSortDate',
  amount: 'budget.ledgerSortAmount',
};

/**
 * Die leise Zeile im Listenkopf, solange nicht nach Datum sortiert ist - dasselbe
 * Muster wie die Sortierzeile der Darlehen (loanSortNoteHtml): die Wahl wird
 * gemerkt, die Zeile sagt, wonach, und ein Tipp oeffnet das Menue.
 */
function ledgerSortNoteHtml() {
  const sort = ledgerSort();
  if (sort === DEFAULT_LEDGER_SORT) return '';
  return `<button type="button" class="budget-list-header__filter budget-ledger-sort-note" id="budget-ledger-sort-note"
                  aria-haspopup="menu" aria-controls="budget-list-tools-menu">${esc(t('budget.ledgerSortActive', { sort: t(LEDGER_SORT_LABELS[sort]) }))}</button>`;
}

/** Ein Eintrag einer Einfachauswahl im Werkzeug-Menue, mit Haken. */
function menuRadioHtml({ on, attr, value, label }) {
  return `
        <button type="button" role="menuitemradio" aria-checked="${on ? 'true' : 'false'}" class="popover-menu__item" ${attr}="${esc(String(value))}">
          <i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i><span>${esc(label)}</span>
        </button>`;
}

/**
 * SORTIEREN UND KONTO IM KOPF DER LISTE (Critique R19, Persona Alex: "Das
 * Hauptbuch hat weder Sortierung noch Kontofilter"). Beides steht im
 * Werkzeug-Menue des Listenkopfs, als Einfachauswahl mit Haken wie die
 * Sortierung der Darlehen und der Abos - kein neuer Bedienstil. Der Kontofilter
 * ist derselbe Zustand wie der Drilldown aus dem Reiter Konten
 * (`accountFilterId`, Chip mit x im Kopf); bis R19 kam man nur ueber jenen Umweg
 * an einen Kontoauszug. Beides ordnet bzw. filtert nur und bleibt bei
 * `budget: read` stehen.
 */
function ledgerViewMenuHtml() {
  const sort = ledgerSort();
  const accountSort = accountViewSort();
  const accountGroup = accountViewGroup();
  const groups = [`
      <div class="popover-menu__group" role="group" aria-labelledby="budget-ledger-sort-label">
        <div class="popover-menu__label" id="budget-ledger-sort-label">${esc(t('budget.ledgerSortLabel'))}</div>
        ${LEDGER_SORTS.map((id) => menuRadioHtml({ on: sort === id, attr: 'data-ledger-sort', value: id, label: t(LEDGER_SORT_LABELS[id]) })).join('')}
      </div>`];
  const accounts = /** @type {BudgetAccount[]} */ (state.accounts ?? []).filter((a) => !a.archived || a.id === state.accountFilterId);
  if (accounts.length) {
    groups.push(`
      <div class="popover-menu__group" role="group" aria-labelledby="budget-account-sort-label">
        <div class="popover-menu__label" id="budget-account-sort-label">${esc(t('budget.accountViewSortLabel'))}</div>
        ${ACCOUNT_SORTS.map((id) => menuRadioHtml({ on: accountSort === id, attr: 'data-account-sort', value: id, label: t(ACCOUNT_SORT_LABELS[id]) })).join('')}
        <button type="button" role="menuitemcheckbox" aria-checked="${accountGroup === 'type' ? 'true' : 'false'}" class="popover-menu__item" data-account-group="type">
          <i data-lucide="check" class="icon-md popover-menu__item-check${accountGroup === 'type' ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i><span>${esc(t('budget.accountViewGroupByType'))}</span>
        </button>
      </div>`);
    const sections = groupAccounts(accounts, { sort: accountSort, group: accountGroup, locale: getLocale() });
    /** @param {BudgetAccount[]} items */
    const options = (items) => items.map((a) => menuRadioHtml({ on: state.accountFilterId === a.id, attr: 'data-ledger-account', value: a.id, label: a.name })).join('');
    groups.push(`
      <div class="popover-menu__group budget-ledger-accounts" role="group" aria-labelledby="budget-ledger-account-label">
        <div class="popover-menu__label" id="budget-ledger-account-label">${esc(t('budget.accountLabel'))}</div>
        ${menuRadioHtml({ on: state.accountFilterId == null, attr: 'data-ledger-account', value: '', label: t('budget.ledgerAccountsAll') })}
        ${sections.map((section) => section.type ? `
          <div class="popover-menu__group" role="group" aria-label="${esc(accountTypeLabel(section.type))}">
            <div class="popover-menu__label">${esc(accountTypeLabel(section.type))}</div>
            ${options(section.accounts)}
          </div>` : options(section.accounts)).join('')}
      </div>`);
  }
  return groups.join('');
}

function listToolsMenuHtml() {
  const items = [ledgerViewMenuHtml()];
  if (state.entries.some((e) => e.responsible_users?.length)) {
    const on = state.groupByResponsible;
    items.push(`
      <button type="button" role="menuitemcheckbox" aria-checked="${on ? 'true' : 'false'}"
              class="popover-menu__item" id="budget-group-responsible">
        <i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>
        <span>${esc(t('budget.groupByResponsible'))}</span>
      </button>`);
  }
  if (!readOnly()) {
    items.push(`
      <button type="button" role="menuitem" class="popover-menu__item budget-manage-categories" id="budget-manage-categories">
        <i data-lucide="tags" class="icon-md" aria-hidden="true"></i>
        <span>${esc(t('budget.manageCategories'))}</span>
      </button>`);
  }
  if (state.entries.length) {
    const href = `/api/v1/budget/export?month=${encodeURIComponent(state.month)}${state.budgetMode === 'personal' ? `&scope=${encodeURIComponent(state.scope)}` : ''}`;
    items.push(`
      <a role="menuitem" class="popover-menu__item budget-csv-export" href="${esc(href)}">
        <i data-lucide="download" class="icon-md" aria-hidden="true"></i>
        <span>${esc(t('budget.csvExport'))}</span>
      </a>`);
  }
  // Ansicht (Sortierung, Konto) und Werkzeuge getrennt, wie im Dokumente-Menue.
  if (items.length > 1) items.splice(1, 0, '<div class="popover-menu__separator" role="separator"></div>');
  const label = t('common.moreActions');
  return `
    <button type="button" class="btn btn--secondary btn--icon budget-list-tools popover-menu__trigger"
            popovertarget="budget-list-tools-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${esc(label)}" title="${esc(label)}">
      <i data-lucide="ellipsis" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu budget-list-tools-menu" id="budget-list-tools-menu" popover role="menu" aria-label="${esc(label)}">
      ${items.join('')}
    </div>`;
}

function renderCategoryBars(byCategory) {
  const blocks = categoryBlocks(byCategory);
  const leadKind = chartLeadKind(blocks);
  // DIE KATEGORIE TRAEGT IHRE FARBE (Critique 2026-10-16, D9): dieselbe wie
  // im Plan und in der Statistik (utils/budget-category-colors.js), statt
  // aller Ausgabenbalken im Modulton.
  const colors = categoryColors(byCategory);

  return CHART_BLOCKS.filter(({ kind }) => blocks[kind].length).map(({ kind, labelKey }) => {
    const rows = blocks[kind];
    // DAS EIGENE MAXIMUM DES BLOCKS (siehe categoryBlocks).
    const max = Math.max(...rows.map((r) => Math.abs(r.amount)), 1);
    const total = blockTotal(rows);
    const titleId = `budget-chart-${kind}-title`;
    const lead = kind === leadKind;
    return `
      <section class="budget-chart-block budget-chart-block--${kind}${lead ? ' budget-chart-block--lead' : ''}" aria-labelledby="${titleId}">
        <h3 class="budget-chart-block__title" id="${titleId}">
          <span>${esc(t(labelKey))}</span>
          <span class="budget-chart-block__total">${blockAmountText(blockTotal(rows), kind)}</span>
        </h3>
        <div class="budget-chart-block__rows">
          ${rows.map((r, i) => {
            /* DER ANTEIL IST DER ANTEIL. Hier stand einmal
             * `Math.max(6, Math.round(rawPct))`: ein Boden gegen „wirkt leer",
             * der vier Kategorien mit dem 9,4-Fachen Abstand gleich lang
             * zeichnete (Critique 2026-08-13). Sichtbar bleibt der Zwerg als
             * LAENGE im CSS (der Stummel am Bahnanfang), nicht als Anteil. */
            const scale = Math.abs(r.amount) / max;
            const label = esc(categoryLabel(r.category));

            /* GEDRUECKT HEISST: DANACH WIRD GEFILTERT. Der Filter kennt nur die
             * Kategorie, nicht die Richtung (visibleEntries) - eine Kategorie
             * mit Einnahmen UND Ausgaben steht in beiden Bloecken, und nach
             * einem Tipp zeigt die Liste beide. Zwei gedrueckte Balken sind
             * dann die Wahrheit, kein Versehen. `data-category-kind` sagt nur,
             * WELCHER der beiden getippt wurde: dort bleibt der Fokus. */
            const selected = state.categoryFilter === r.category;
            return `
            <button
              type="button"
              class="budget-bar-row${lead && i < CHART_LEAD ? ' budget-bar-row--lead' : ''}${selected ? ' is-category-selected' : ''}"
              data-category-filter="${esc(r.category)}"
              data-category-kind="${kind}"
              aria-pressed="${selected ? 'true' : 'false'}"
              >
              <span class="budget-bar-row__label" title="${label}">${label}</span>
              <span class="budget-bar-row__track" style="--bar-visible:${r.amount !== 0 ? 1 : 0}${kind === 'expenses' && categoryColor(colors, r.category) ? `;--bar-fill:${categoryColor(colors, r.category)}` : ''}">
                <span class="budget-bar-row__fill budget-bar-row__fill--${kind}" style="--bar-scale:${scale.toFixed(4)}"${kind === 'expenses' && categoryTexture(colors, r.category) ? ` data-texture="${categoryTexture(colors, r.category)}"` : ''} data-bar-key="${kind}:${esc(String(r.category))}"></span>
              </span>
              <span class="budget-bar-row__amount">${blockAmountText(r.amount, kind)}${kind === 'expenses' ? shareHtml(r.amount, total) : ''}</span>
            </button>`;
          }).join('')}
        </div>
      </section>`;
  }).join('');
}

function subcategoryRows(category, entries) {
  const groups = new Map();

  for (const entry of entries) {
    if (entry.category !== category) continue;

    // Masked rows must not reveal their subcategory.
    const key = entry.details_hidden ? '' : (entry.subcategory ?? '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }

  if (groups.size < 2) return '';

  const rows = [...groups.entries()].map(([key, items]) => {
    const amount = items.reduce(
      (sum, entry) => sum + (entry.is_pending ? 0 : Number(entry.amount) || 0),
      0
    );
    const label = key
      ? subcategoryLabel(key)
      : t('budget.withoutSubcategory');

    return { key, items, amount, label };
  });

  rows.sort((a, b) => {
    if (!a.key) return 1;
    if (!b.key) return -1;
    const known = getSubcategories(category).map((item) => item.key);
    return known.indexOf(a.key) - known.indexOf(b.key);
  });

  const kind = expenseCategories().find(c => c.key === category) ? 'expenses' : 'income';

  const categoryTotal = rows.reduce(
    (total, row) => total + Math.abs(row.amount),
    0
  );
  // Die Unterkategorien tragen die Farbe ihrer Kategorie (D9).
  const parentColors = categoryColors(state.summary?.byCategory);
  const parentFill = kind === 'expenses' ? categoryColor(parentColors, category) : null;
  const parentTexture = kind === 'expenses' ? categoryTexture(parentColors, category) : null;
  return rows.map((row) => {
    const selected = state.subcategoryFilter?.category === category
      && state.subcategoryFilter.key === row.key;
    const scale = (Math.abs(row.amount) / (categoryTotal || 1)).toFixed(4);
    return `
      <button type="button"
              class="budget-bar-row${selected ? ' is-category-selected' : ''}"
              data-subcategory-category="${esc(category)}"
              data-subcategory-filter="${esc(row.key)}"
              aria-pressed="${selected ? 'true' : 'false'}">
        <span class="budget-bar-row__label">${esc(row.label)}</span>
        <span class="budget-bar-row__track"${parentFill ? ` style="--bar-fill:${parentFill}"` : ''}>
          <span class="budget-bar-row__fill budget-bar-row__fill--${kind}"
                style="--bar-scale:${scale}"${parentTexture ? ` data-texture="${parentTexture}"` : ''}></span>
        </span>
        <span class="budget-bar-row__amount">
          ${amountByRole(row.amount, 'flow', { currency: viewCurrency() }).text}${kind === 'expenses' && row.amount !== 0 ? shareHtml(row.amount, categoryTotal) : ''}
        </span>
      </button>`;
  }).join('');
}

function renderSubcategoryBreakdowns() {
  if (!state.categoryFilter) return '';

  const entries = visibleEntries({ ignoreSubcategory: true });

  const category = state.categoryFilter;
  const rows = subcategoryRows(category, entries);
  const total = entries
    .filter((entry) => entry.category === category)
    .reduce((sum, entry) => sum + (entry.is_pending ? 0 : Number(entry.amount) || 0), 0);
  const titleId = `budget-subcategory-${category}`;

  return rows
    ? `<section class="budget-subcategory-breakdown-row"
                aria-labelledby="${esc(titleId)}">
          <h3 class="budget-chart-block__title" id="${esc(titleId)}">
            <span>${esc(categoryLabel(category))}</span>
            <span class="budget-chart-block__total">${amountByRole(total, 'total', { currency: viewCurrency() }).text}</span>
          </h3>
          <div class="budget-chart-block__rows">
            ${rows}
          </div>
        </section>`
    : '';
}

/* Die Delegation fuer Filter-Tipps im Seitenkoerper: Kategorie- und
 * Unterkategorie-Balken, die Chips im Listenkopf, "Filter leeren". Als eigene
 * Funktion, damit ein Test den Tipp durch DIESELBE Stelle schickt wie der
 * Browser - was der Balken an den Filter weiterreicht, steht hier. */
function onBudgetBodyClick(event, budgetBody) {
  const subcategoryButton = event.target.closest(
    'button[data-subcategory-category][data-subcategory-filter]'
  );

  if (subcategoryButton && budgetBody.contains(subcategoryButton)) {
    toggleSubcategoryFilter(
      subcategoryButton.dataset.subcategoryCategory,
      subcategoryButton.dataset.subcategoryFilter
    );
    return;
  }

  const chipCategoryButton = event.target.closest(
    'button[data-clear-category-filter]'
  );

  if (chipCategoryButton && budgetBody.contains(chipCategoryButton)) {
    toggleCategoryFilter(chipCategoryButton.dataset.clearCategoryFilter);
    return;
  }
  const chipSubcategoryButton = event.target.closest(
    'button[data-clear-subcategory-category][data-clear-subcategory-key]'
  );

  if (chipSubcategoryButton && budgetBody.contains(chipSubcategoryButton)) {
    toggleSubcategoryFilter(
      chipSubcategoryButton.dataset.clearSubcategoryCategory,
      chipSubcategoryButton.dataset.clearSubcategoryKey
    );
    return;
  }

  const categoryButton = event.target.closest('button[data-category-filter]');
  if (categoryButton && budgetBody.contains(categoryButton)) {
    toggleCategoryFilter(categoryButton.dataset.categoryFilter, categoryButton.dataset.categoryKind);
    return;
  }

  const clearBudgetFilterButton = event.target.closest('button[data-clear-budget-filters]');
  if (clearBudgetFilterButton && budgetBody.contains(clearBudgetFilterButton)) {
    void clearBudgetFilters();
  }
}

function toggleCategoryFilter(category, kind = null) {
  state.categoryFilter = state.categoryFilter === category ? null : category;
  state.subcategoryFilter = null;
  renderBody();
  focusFilterResult({ category, kind });
}

function toggleSubcategoryFilter(category, key) {
  const current = state.subcategoryFilter;
  if (current?.category === category && current.key === key) {
    state.subcategoryFilter = null;
  } else {
    state.subcategoryFilter = { category, key };
  }

  renderBody();
  focusFilterResult({ category, subcategoryKey: key });
}

async function clearBudgetFilters() {
  const needsReload = state.accountFilterId != null;
  state.accountFilterId = null;
  state.accountFilterFrom = null;
  state.categoryFilter = null;
  state.subcategoryFilter = null;
  state.responsibleFilterId = null;
  state.responsibleFilterCachedName = '';
  if (needsReload) await reloadMonth();
  renderBody();
  focusFilterResult({ focusList: true });
}

/* Stehen Balken und Liste nebeneinander? Dieselbe Frage, die das CSS stellt
 * (`@container budget-page (min-width: 960px)`, budget.css), an dieselbe
 * Flaeche: die Inhaltsbreite von `#budget-body`, nicht die des Fensters. Mit
 * der Seitenleiste daneben ist ein 1200px-Fenster eine einspaltige Flaeche -
 * `matchMedia` hielt sie fuer zweispaltig und liess den Fokus auf einem Balken,
 * dessen Liste eine Bildschirmhoehe tiefer stand (#1593: "below a 960 px
 * container"). */
const BUDGET_TWO_COLUMN_MIN = 960;
function budgetBodyIsTwoColumn(body) {
  const style = globalThis.getComputedStyle?.(body);
  const padding = style
    ? (Number.parseFloat(style.paddingInlineStart) || 0) + (Number.parseFloat(style.paddingInlineEnd) || 0)
    : 0;
  return (body.clientWidth || 0) - padding >= BUDGET_TWO_COLUMN_MIN;
}

function focusFilterResult({ category = null, kind = null, subcategoryKey = null, focusList = false } = {}) {
  const body = _container?.querySelector('#budget-body');
  if (!body) return;

  const narrow = !budgetBodyIsTwoColumn(body);
  const listHeading = body.querySelector('.budget-list-header__title');
  if (narrow) {
    body.querySelector('.budget-list-section')?.scrollIntoView?.({ block: 'start' });
    listHeading?.focus({ preventScroll: true });
    return;
  }

  let target = null;
  if (!focusList && category != null) {
    const selector = subcategoryKey == null
      ? 'button[data-category-filter]'
      : 'button[data-subcategory-category][data-subcategory-filter]';
    const matches = [...body.querySelectorAll(selector)].filter((button) => (
      subcategoryKey == null
        ? button.dataset.categoryFilter === category
        : button.dataset.subcategoryCategory === category
          && button.dataset.subcategoryFilter === subcategoryKey
    ));
    // Eine Kategorie mit Einnahmen und Ausgaben hat ZWEI Balken. Der Fokus
    // gehoert dem getippten (sein Block reist als `kind` mit), nicht dem
    // ersten Treffer im Dokument - sonst springt er in den anderen Block. Ohne
    // `kind` (der Chip im Listenkopf) oder wenn der Block nach dem Neuaufbau
    // fehlt, bleibt es beim ersten.
    target = matches.find((button) => kind != null && button.dataset.categoryKind === kind)
      ?? matches[0]
      ?? null;
  }
  (target ?? listHeading)?.focus();
}

/* DIE LISTE NACH ZUSTAENDIGEN (#1057).
 *
 * EINE BUCHUNG KANN IN ZWEI GRUPPEN STEHEN, und das ist kein Fehler: "die
 * Versicherung laeuft auf uns beide" ist der Fall, fuer den es das Feld gibt.
 * Die Gruppen sind deshalb ausdruecklich NICHT disjunkt, ihre Summen addieren
 * sich nicht zum Monat, und die Ueberschrift sagt "mitzustaendig" statt
 * "zustaendig". Eine Gesamtsumme ueber die Gruppen waere doppelt gezaehlt -
 * es gibt hier bewusst keine.
 *
 * "Niemand" ist eine eigene Gruppe und steht am Ende: eine Buchung, um die sich
 * niemand kuemmert, ist die interessanteste Zeile der Ansicht, aber nicht die
 * erste, die jemand sucht.
 */
function groupEntriesByResponsible(entries, members = state.members) {
  const groups = new Map();
  const unassigned = [];
  for (const e of entries) {
    const people = e.responsible_users ?? [];
    if (!people.length) { unassigned.push(e); continue; }
    for (const person of people) {
      if (!groups.has(person.id)) groups.set(person.id, { person, entries: [] });
      groups.get(person.id).entries.push(e);
    }
  }
  // In der Haushaltsreihenfolge (#1644). Die Person an einer Buchung traegt
  // keine Position, die Mitgliederliste schon - der Rang kommt deshalb von
  // dort. Wer nicht (mehr) Mitglied ist, steht hinter den Mitgliedern, nach Name.
  const ranks = memberRanks(members);
  const ordered = [...groups.values()].sort((a, b) =>
    memberRankOf(ranks, a.person.id) - memberRankOf(ranks, b.person.id) || compareMembers(a.person, b.person));
  if (unassigned.length) ordered.push({ person: null, entries: unassigned });
  return ordered;
}

function visibleEntries({ ignoreSubcategory = false } = {}) {
  return state.entries.filter((entry) => {
    const matchesResponsible = state.responsibleFilterId == null
      || (entry.responsible_users ?? []).some(
        (user) => user.id === state.responsibleFilterId
      );

    const matchesCategory = !state.categoryFilter || budgetChartCategory(entry) === state.categoryFilter;

    const filter = state.subcategoryFilter;
    const matchesSubcategory = ignoreSubcategory
      || !filter
      || (entry.category === filter.category
        && !entry.details_hidden
        && (entry.subcategory ?? '') === filter.key);

    return matchesResponsible && matchesCategory && matchesSubcategory;
  });
}

function renderEntries() {
  if (state.ledgerQuery && state.ledgerResults) {
    if (state.ledgerError) {
      return emptyStateHTML({ icon: 'cloud-off', title: t('budget.ledgerSearchError') });
    }
    if (!state.ledgerResults.length) {
      // Der geteilte Leerzustand der Suche (Critique R23, Q4): Begriff als
      // Chip und "Suche zuruecksetzen", wie in jeder anderen Liste.
      return searchEmptyHTML({ query: state.ledgerQuery, resetAttrs: { 'data-budget-reset-search': '' } });
    }
    // Treffer aus vielen Monaten: die Zeile nennt das volle Datum.
    return entryRows(sortLedger(state.ledgerResults, ledgerSort()), { fullDate: true });
  }
  if (!state.entries.length) {
    // BEI `budget: read` BLEIBT NUR DER TITEL. Beschreibung und Hinweis sind
    // Anleitungen zum Anlegen („ueber den + Button"), und der CTA klickt den
    // FAB per `.click()` - das erreicht auch ein Element mit `display: none`.
    // „Keine Eintraege diesen Monat" ist die Auskunft; der Rest fuehrte ins 403.
    //
    // EIN SATZ UND DER WEG (Critique 2026-09-25): Titel, Beschreibung („ueber
    // den + Button") und Hinweis sagten dreimal dasselbe, und der mittlere
    // verwies auf ein Bedienelement, das auf dem Desktop anders aussieht und
    // unter dem Satz ohnehin als Knopf steht.
    const ro = readOnly();
    return emptyStateHTML({
      icon: 'dollar-sign',
      title: t('budget.emptyTitle'),
      action: ro ? null : { tone: 'secondary', label: t('budget.emptyAction'), icon: 'plus', attrs: { id: 'empty-cta-budget' } },
    });
  }

  const rows = sortLedger(visibleEntries(), ledgerSort());
  if (!rows.length) {
    const activeFilters = [];
    if (state.categoryFilter) {
      activeFilters.push(categoryFilterLabel());
    }
    if (state.responsibleFilterId != null) {
      activeFilters.push(responsibleFilterLabel(state) || t('budget.responsibleLabel'));
    }
    if (state.accountFilterId != null) {
      activeFilters.push(accountName(state.accountFilterId) || t('budget.accountLabel'));
    }
    const filterLabel = activeFilters.join(', ');

    // Gefiltert und nichts uebrig: der Leerzustand muss den FILTER benennen,
    // nicht "noch keine Buchungen" behaupten - sonst sieht es aus, als waere
    // der Monat leer.
    return emptyStateHTML({
      variant: 'no-results',
      icon: 'filter-x',
      title: t('budget.filterEmptyTitle', { filter: filterLabel }),
      action: {
        label: t('budget.clearFilters'),
        icon: 'x',
        attrs: { 'data-clear-budget-filters': '' },
      },
    });
  }

  if (state.groupByResponsible) {
    return groupEntriesByResponsible(rows).map((group) => `
      <div class="budget-responsible-group">
        <div class="budget-responsible-group__head">
          ${group.person
            ? `${renderAvatarStack([group.person], { size: 20, maxVisible: 1 })}<span>${esc(group.person.display_name ?? '')}</span>`
            : `<span>${esc(t('budget.responsibleNobody'))}</span>`}
          <span class="budget-responsible-group__count">${group.entries.length}</span>
        </div>
        ${entryRows(group.entries)}
      </div>`).join('');
  }

  return ledgerSectionsHtml(rows);
}

/* Wie viele geplante Zeilen eingeklappt stehen. */
const PLANNED_PREVIEW_ROWS = 3;

/**
 * Pure: teilt die Buchungen eines Monats in GEPLANT und GEBUCHT (Entscheidung
 * R17, E4).
 *
 * Geplant ist, was noch keine Tatsache ist: eine Zeile mit einem Datum nach
 * heute (isUpcomingEntry() - meist eine Serie, die der Server fuer den Monat
 * schon angelegt hat) und eine erwartete Buchung, die noch niemand verbucht
 * hat (`is_pending`, #637). Gebucht ist der Rest, in der Reihenfolge der Liste.
 *
 * GEPLANT STEHT AUFSTEIGEND, das Naechste zuerst: der Abschnitt zeigt
 * eingeklappt nur drei Zeilen, und das sollen die sein, die als Naechstes
 * kommen - nicht die vom Monatsende, mit denen die absteigende Liste begann.
 * Eine erwartete Buchung mit einem Datum von gestern steht damit ganz vorn:
 * sie wartet auf ihr Haekchen. Stabil sortiert; `today` als Parameter, damit
 * ein Test den Tag festnagelt.
 */
function splitLedger(rows, today = todayKey()) {
  const planned = [];
  const booked = [];
  for (const entry of rows) {
    if (entry.is_pending || entry.date > today) planned.push(entry);
    else booked.push(entry);
  }
  planned.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { planned, booked };
}

function plannedToggleLabel(expanded, count) {
  return expanded ? t('budget.showFewerCategories') : t('budget.showAllPlanned', { count });
}

/**
 * Die Liste der Uebersicht als zwei Abschnitte: "Geplant · n" und "Gebucht".
 *
 * Bis R17 EINE absteigende Liste: im laufenden Monat standen die Zeilen mit
 * einem Datum nach heute oben - 11 von 23 in der Demo, die erste gebuchte
 * Buchung bei y=878 von 800 (1280x800) und y=990 von 844 (390). Das erste Bild
 * eines Haushaltsbuchs zeigte keine einzige Tatsache, und der Unterschied zur
 * Prognose war ein Ring statt eines Punkts.
 *
 * OHNE GEPLANTE ZEILE BLEIBT ES EINE LISTE OHNE ZWISCHENTITEL (vergangener
 * Monat, Kontoauszug ohne Ausstehendes): ein einzelner Abschnitt "Gebucht"
 * unter dem Titel der Liste saegte nur eine Zeile ab. Ein Prognose-Monat ist
 * ganz geplant - dort sagt es der Titel der Bilanz (isForecastMonth()), und
 * der Abschnitt klappte 20 von 23 Zeilen weg.
 *
 * Der Aufklapp-Zustand gilt fuer den Monat, in dem er gesetzt wurde
 * (`plannedExpandedMonth`), und wird nicht gespeichert.
 */
function ledgerSectionsHtml(rows) {
  // „Geplant" und „Gebucht" sind UNTERTITEL von „Transaktionen" (R17): beide
  // standen als 20px-Abschnittstitel 17px unter einem 20px-Abschnittstitel -
  // zwei gleich grosse Ueberschriften uebereinander. `u-compact` ist die Stufe
  // darunter (typography.css, Kartentitel).
  if (isForecastMonth(state.month)) return entryRows(rows);
  // Auch nach Betrag bleiben Geplant und Gebucht getrennt (Re-Critique
  // 2026-10-17): sortLedger() hat die Zeilen schon geordnet, und splitLedger()
  // behaelt sie fuer "Gebucht"; "Geplant" ordnet es nach Datum und wird
  // deshalb nach Betrag noch einmal sortiert.
  const split = splitLedger(rows);
  const booked = split.booked;
  const planned = ledgerSort() === 'amount' ? sortLedger(split.planned, 'amount') : split.planned;
  if (!planned.length) return entryRows(rows);
  const expanded = state.plannedExpandedMonth === state.month;
  const more = planned.length - PLANNED_PREVIEW_ROWS;
  const toggle = more > 0 ? `
        <button type="button" class="budget-planned-toggle" data-action="toggle-planned"
                aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="budget-planned-rows">
          <i data-lucide="chevron-down" class="icon-sm budget-planned-toggle__icon" aria-hidden="true"></i>
          <span class="budget-planned-toggle__label">${esc(plannedToggleLabel(expanded, planned.length))}</span>
        </button>` : '';
  return `
      <section class="budget-ledger-section budget-ledger-section--planned${expanded ? ' is-expanded' : ''}" aria-labelledby="budget-planned-title">
        <h3 class="u-section-title u-compact budget-ledger-section__title" id="budget-planned-title">${esc(t('budget.plannedTitle'))} <span class="budget-ledger-section__count">· ${planned.length}</span></h3>
        <div class="budget-ledger-section__rows" id="budget-planned-rows">
          ${entryRows(planned.slice(0, PLANNED_PREVIEW_ROWS))}
          ${entryRows(planned.slice(PLANNED_PREVIEW_ROWS), { rowClass: 'budget-entry--more' })}${toggle}
        </div>
      </section>
      ${booked.length ? `
      <section class="budget-ledger-section budget-ledger-section--booked" aria-labelledby="budget-booked-title">
        <h3 class="u-section-title u-compact budget-ledger-section__title" id="budget-booked-title">${esc(t('budget.bookedTitle'))}</h3>
        <div class="budget-ledger-section__rows">
          ${entryRows(booked)}
        </div>
      </section>` : ''}`;
}

/* Auf- und Zuklappen ohne Neuaufbau (wie toggleCategoryChart()): der Knopf
 * behaelt Fokus und Position, nur Klasse, aria-expanded und Beschriftung
 * ziehen nach. */
function togglePlanned(button) {
  const section = button.closest('.budget-ledger-section--planned');
  if (!section) return;
  const expanded = !section.classList.contains('is-expanded');
  state.plannedExpandedMonth = expanded ? state.month : null;
  section.classList.toggle('is-expanded', expanded);
  button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  const label = button.querySelector('.budget-planned-toggle__label');
  const count = section.querySelectorAll('.budget-entry').length;
  if (label) label.textContent = plannedToggleLabel(expanded, count);
}

/**
 * Der Kreditrahmen im Kopf des Kontoauszugs (#1265 P7).
 *
 * Er ist der eine Wert des Konto-Dialogs, den weder die Karte (sie rechnet ihn
 * in „verfuegbar" um) noch der Auszug zeigte - bei `budget: read` war er damit
 * nirgends zu lesen. Er steht dort, wo der Tipp auf die Karte ohnehin landet,
 * statt hinter einem neuen Knopf. IN BEIDEN MODI: der Auszug ist eine Leseflaeche,
 * der Dialog ein eigener Schritt - der Wert steht damit nie zweimal auf
 * demselben Bildschirm, und eine Sonderregel je Recht waere eine zweite Wahrheit
 * ueber dasselbe Konto. Nur fuer Kreditkarten: der Dialog zeigt und speichert das
 * Feld nur dort (am-credit-fields).
 */
function statementCreditLimitHtml() {
  const account = (state.accounts ?? []).find((a) => a.id === state.accountFilterId);
  if (!account) return '';
  const currency = account.currency || state.currency;
  // Der Startsaldo stand bis R24 in jeder Kontozeile; im Auszug des Kontos
  // gehoert er an den Anfang (Critique G4-Budget-P3-1).
  const start = `<div class="budget-list-header__filter">${esc(t('budget.startingBalanceShort'))} ${esc(formatAmount(account.starting_balance ?? 0, currency))}</div>`;
  if (account.type !== 'credit' || account.credit_limit == null) return start;
  return `${start}<div class="budget-list-header__filter">${esc(t('budget.creditLimitLabel'))} ${esc(formatAmount(account.credit_limit, currency))}</div>`;
}

/** Die Buchungszeilen selbst - einmal gebaut, von Liste und Gruppen benutzt. */
/**
 * Farbe und Textur des Punkts einer Ausgabe (R22, D9): die Farbe der Kategorie
 * aus derselben Zuordnung wie Balken, Ring und Plan (utils/budget-category-colors.js).
 * Schraffierte Serien (Tritanopie-Zweitkanal) stehen als Ring mit Kern - ein
 * 8px-Punkt traegt keine Schraffur. Liefert eine Funktion, damit die Zuordnung
 * je Liste einmal entsteht, nicht je Zeile.
 * @returns {(category: string) => string} Attribute fuer den Punkt
 */
function entryPaint() {
  const index = categoryColors(state.summary?.byCategory);
  const catalog = expenseCategories().map((c) => c.key);
  return (category) => {
    const { color, texture } = categoryPaint(index, category, catalog);
    if (!color) return '';
    return ` style="--entry-color:${color}"${texture ? ` data-texture="${texture}"` : ''}`;
  };
}

function entryRows(list, { fullDate = false, rowClass = '' } = {}) {
  const ro = readOnly();
  // In einem Prognose-Monat liegt JEDE Zeile nach heute - dort sagt es der
  // Titel der Bilanz, und ein Symbol in jeder Metazeile waere Wiederholung.
  const markUpcoming = !isForecastMonth(state.month);
  const paint = entryPaint();
  return list.map((e) => {
    const isIncome  = e.amount > 0;
    const isTransfer = Boolean(e.transfer_entry_id);
    const amtClass  = isTransfer ? 'budget-entry__amount--transfer' : isIncome ? 'budget-entry__amount--income' : 'budget-entry__amount--expenses';
    const indClass  = isTransfer ? 'budget-entry__indicator--transfer' : isIncome ? 'budget-entry__indicator--income' : 'budget-entry__indicator--expenses';
    const indPaint  = isTransfer || isIncome ? '' : paint(e.category);
    // Rolle `flow`: eine einzelne Kontobewegung trägt immer ein Vorzeichen, und
    // das Vorzeichen kommt aus dem Zahlformat (signDisplay), nicht aus einem
    // vorangestellten '+' - sonst steht es in RTL-Locales auf der falschen Seite.
    const amountText = amountByRole(e.amount, 'flow', { currency: accountCurrency(e.account_id) }).text;
    /* DER MONAT STEHT ÜBER DER LISTE, NICHT IN JEDER ZEILE.
     *
     * Die Liste ist per Konstruktion EIN Monat - loadMonth() holt
     * sie, der Monatsschritter im Kopf benennt ihn, und der CSV-Link daneben
     * trägt denselben Monat als Parameter. „19.08.2026" wiederholte ihn 23 Mal
     * und das Jahr dazu; „19.08." sagt in der Zeile dasselbe.
     *
     * Über `formatDayMonth` und nicht per slice - Reihenfolge und Trennzeichen
     * hängen an der Datumsformat-Präferenz (dmy, mdy, ymd), ein abgeschnittener
     * String hätte sie in drei von sieben Formaten verdreht. Dieselbe Funktion,
     * aus demselben Grund, wie in der Aufgabenzeile.
     *
     * `formatEntryDate` bleibt, wie es ist: die Darlehensraten weiter unten
     * stehen in KEINER Monatsansicht, dort trägt die Zeile das volle Datum. */
    const date      = fullDate ? formatEntryDate(e.date) : formatDayMonth(e.date);
    const recurTag  = e.is_recurring
      ? ` <span class="budget-recur-mark" role="img" aria-label="${t('budget.recurringLabel')}"><i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i></span>${e.recurrence_virtual ? ' ' + t('budget.virtualBudgetBadge') : ''}`
      : (e.recurrence_parent_id ? ` <span class="budget-recur-mark" role="img" aria-label="${t('budget.recurringInstanceLabel')}"><i data-lucide="corner-down-left" class="icon-sm" aria-hidden="true"></i></span>` : '');
    /* DIE UNTERKATEGORIE STEHT IN DER DETAILFLÄCHE.
     *
     * Sie war das vierte Element einer Zeile, die bei 390px 156px Textspalte
     * hat - gemessen brach die Metazeile damit in JEDER der 14 geprüften
     * Zeilen um, fünf bis acht Mal („Wohnen / Zuhause · Strom / Wasser / Gas ·
     * Gemeinsames Girokonto" allein sind 123px Höhe). Die Kategorie ist die
     * Achse, nach der das Balkendiagramm über der Liste den Monat aufteilt;
     * die Unterkategorie verfeinert sie und wird beim Öffnen der Buchung
     * gezeigt und geändert. */
    const categoryMeta = state.categoryFilter != null
      ? (e.details_hidden || !e.subcategory ? '' : subcategoryLabel(e.subcategory))
      : categoryLabel(e.category);
    const categoryMetaText = categoryMeta ? ` · ${esc(categoryMeta)}` : '';
    const acctName = accountName(e.account_id);
    /* Das Trennzeichen gehört IN den Span, nicht davor: das Konto fällt unter
     * 480px Containerbreite weg (budget.css), und ein Separator davor bliebe
     * als „·" am Zeilenende stehen. */
    const acctMeta = acctName
      ? `<span class="budget-entry__account"> · <i data-lucide="wallet" class="icon-sm" aria-hidden="true"></i>${esc(acctName)}</span>`
      : '';
    // Im personal-Modus geteilte Einträge klar als Haushalts-Topf kennzeichnen (#476/#505).
    const sharedBadge = (state.budgetMode === 'personal' && e.visibility === 'shared')
      ? ` <span class="budget-badge budget-badge--shared">${esc(t('budget.householdBadge'))}</span>`
      : '';
    // Fremde Buchung, die nur ihren Betrag teilt (#659). Die Zeile bleibt
    // stehen, damit die Summe der Liste den Kontostand ergibt - ohne sie fehlte
    // im Saldo ein Betrag, den nichts erklaert. Was fehlt, ist der Zweck, und
    // das sagt die Zeile auch: ein Platzhalter statt eines geleerten Titels,
    // sonst laese sich die Maske als Datenfehler.
    const masked = !!e.details_hidden;
    const maskedBadge = masked
      ? ` <span class="budget-badge budget-badge--masked">${esc(t('budget.amountOnlyBadge'))}</span>`
      : '';
    const displayTitle = masked ? t('budget.maskedEntryTitle') : e.title;
    const partnerAccount = e.transfer_account_id ?? state.entries.find(row => row.id === e.transfer_entry_id)?.account_id;
    const sourceName = accountName(isIncome ? partnerAccount : e.account_id);
    const targetName = accountName(isIncome ? e.account_id : partnerAccount);
    const transferMark = isTransfer ? ` <span class="budget-badge budget-badge--transfer"><i data-lucide="arrow-left-right" class="icon-sm" aria-hidden="true"></i>${esc(t('budget.typeTransfer'))}</span>` : '';
    const transferRoute = isTransfer && !masked && sourceName && targetName
      ? ` · <span class="budget-transfer-route"><bdi>${esc(sourceName)}</bdi> <span class="budget-transfer-route__arrow" aria-hidden="true">→</span> <bdi>${esc(targetName)}</bdi></span>` : '';
    // Beleg-Marke (#583): zeigt an, dass zu dieser Buchung ein Nachweis liegt.
    // Zählt bewusst nicht mit - die Zahl beantwortet keine Frage, die man vor
    // dem Öffnen der Buchung hat.
    const receiptCount = masked ? 0 : (e.attachments?.length ?? 0);
    const receiptMark = receiptCount
      ? ` <span class="budget-recur-mark" role="img" aria-label="${esc(t('budget.receiptsAttachedLabel', { count: receiptCount }))}"><i data-lucide="paperclip" class="icon-sm" aria-hidden="true"></i></span>`
      : '';

    // Erwartete Buchung (#637): sichtbar, aber erkennbar noch nicht passiert -
    // sie zaehlt in keiner Summe mit, und das muss die Zeile sagen, sonst wirkt
    // die Monatsuebersicht falsch.
    const pending = !!e.is_pending;
    /* NOCH NICHT PASSIERT (Critique 2026-09-25): eine gebuchte Zeile mit einem
     * Datum nach heute - meist eine Serie, die der Server fuer den Monat schon
     * angelegt hat. Sie zaehlt in den Summen (anders als eine erwartete
     * Buchung), ist aber keine Tatsache. Der Punkt wird zum Ring, und im
     * laufenden Monat sagt ein Symbol mit Namen, was der Ring bedeutet. */
    const upcoming = isUpcomingEntry(e);
    const upcomingMark = upcoming && markUpcoming
      ? ` <span class="budget-recur-mark" role="img" aria-label="${esc(t('budget.upcomingLabel'))}"><i data-lucide="calendar-clock" class="icon-sm" aria-hidden="true"></i></span>`
      : '';
    const pendingBadge = pending
      ? ` <span class="budget-badge budget-badge--pending">${esc(t('budget.pendingBadge'))}</span>`
      : '';
    // Das Verbuchen ist die Handlung, „erwartet" der Zustand: bei `budget:
    // read` geht der Knopf, die Plakette daneben bleibt und sagt es weiter.
    /* ERWARTETE ABO-ZAHLUNG EINES FOLGEMONATS (#1844). Der Server rechnet sie
     * beim Lesen aus dem Rhythmus des Abos und schickt sie ohne id: es gibt
     * keine Buchung. Sie ist derselbe ZUSTAND wie eine erwartete Buchung
     * (#637) und traegt deshalb dieselbe Plakette und denselben schraffierten
     * Punkt - eine zweite Optik fuer "erwartet" waere eine zweite Aussage.
     * Was fehlt, ist die Handlung: verbucht wird im Abo ("Als verlaengert
     * markieren"), also fuehrt die Zeile dorthin, statt einen Dialog zu
     * oeffnen, in dem sich nichts aendern liesse. */
    const fromSubscription = e.expected === true && e.subscription_id != null;
    const confirmBtn = pending && !ro && !fromSubscription
      ? `<button class="row-action" data-action="confirm" data-id="${e.id}" aria-label="${esc(t('budget.confirmAction'))}: ${esc(e.title)}">
          <i data-lucide="check" class="icon-md" aria-hidden="true"></i>
        </button>`
      : '';

    /* Tastatur- und Screenreader-Zugang zur Edit-Flaeche haengt am TITEL-
     * Button, nicht an der Zeile: role=button auf der Zeile machte Loeschen/
     * Bestaetigen zu verschachtelten Interaktiven (axe nested-interactive) -
     * die Zeile als EIN Widget verdeckt ihre inneren Buttons. Die Zeile
     * bleibt Maus-Klickflaeche (data-id + Delegation am #budget-list).
     * Eine maskierte Zeile ist keine Bedienflaeche: es gibt nichts zu oeffnen
     * (der Server liefert die Felder gar nicht erst mit) - sie bekommt weder
     * data-id noch einen Titel-Button, ihr sichtbarer Text traegt alles.
     *
     * Bei `budget: read` bleibt die Zeile ein Knopf, oeffnet aber die
     * LESEANSICHT (openBudgetModal verzweigt, P1-Muster). Deshalb verspricht
     * sein Name dort kein „bearbeiten": Titel und Betrag, nichts weiter. */
    const rowInteraction = masked ? ''
      : fromSubscription ? `data-open-subscription="${Number(e.subscription_id)}"`
        : `data-id="${e.id}"`;
    // Seit R24 (E1) oeffnet der Tipp auch mit Schreibrecht das Leseblatt -
    // der Name verspricht deshalb in keinem Fall mehr "bearbeiten".
    const titleAction = fromSubscription
      ? `${esc(t('budget.expectedSubscriptionOpen'))}: `
      : '';
    const titleCell = masked
      ? `<div class="list-row__name budget-entry__title">${esc(displayTitle)}${sharedBadge}${maskedBadge}${pendingBadge}${transferMark}</div>`
      : `<button class="list-row__name budget-entry__title" type="button"
           aria-label="${titleAction}${isTransfer ? `${esc(t('budget.typeTransfer'))}, ` : ''}${esc(e.title)}, ${amountText}">${esc(displayTitle)}${sharedBadge}${maskedBadge}${pendingBadge}${transferMark}</button>`;
    // ZUSTAENDIGE (#1057) als Avatar-Stapel in der Metazeile - dieselbe Sprache,
    // die Kalender und Aufgaben fuer "wer gehoert dazu" schon sprechen. Bei
    // einer maskierten Buchung faellt er weg: deren Zweck bleibt verborgen, und
    // wer sich darum kuemmert, gehoert dazu (#659).
    const responsibleMark = (!masked && (e.responsible_users?.length))
      ? ` · <button type="button" class="budget-responsible-chip" data-responsible="${e.responsible_users[0].id}"
             aria-label="${esc(t('budget.responsibleFilterTo', { name: e.responsible_users[0].display_name ?? '' }))}"
           >${renderAvatarStack(e.responsible_users, { size: 16, maxVisible: 3 })}</button>`
      : '';
    // EINE ZEILENBEDIENUNG (R14 P8, A5 P2-6): die Zeile oeffnet die Buchung,
    // Loeschen steht in deren Blatt (#bm-delete) - an der Zeile bleibt nur die
    // Folgeaktion „Verbuchen". Der dauerhafte Papierkorb neben dem Betrag war
    // eine von drei Bedienungen im Modul und kappte den Titel.
    /* KEIN MEHR-KNOPF AN DER BUCHUNG (R22, D9 geprueft): die Zeile hat keine
     * zweite Handlung - sie oeffnet, Loeschen steht im Blatt (R14 P8). Ein
     * Mehr-Knopf nur fuer "Loeschen" kostete mobil 34px Textspalte, und die
     * Metazeile brach in 6 von 9 sichtbaren Zeilen um (390px, gemessen). D10
     * verlangt "hoechstens EINE Handlung, dann Mehr" - nicht einen leeren Mehr. */
    const rowActions = (masked || ro) ? '' : `
          ${confirmBtn}`;

    return `
      <div class="list-row budget-entry${pending ? ' budget-entry--pending' : ''}${upcoming ? ' budget-entry--upcoming' : ''}${masked ? ' budget-entry--masked' : ''}${rowClass ? ` ${rowClass}` : ''}" ${rowInteraction}>
        <div class="budget-entry__indicator ${indClass}"${indPaint}></div>
        <div class="list-row__main">
          ${titleCell}
          ${/* DIE ZEICHEN STEHEN AM DATUM (R21 S9b, Critique a4). Am Ende der
               Metazeile brach bei 390px die Zeile vor dem Symbol um, und das
               Wiederkehr-Zeichen stand allein in Zeile 3 (Krankenversicherung).
               Ein geschuetztes Leerzeichen hilft nicht: Chrome bricht vor
               jedem atomaren Inline-Element. Neben dem kurzen Datum steht es
               immer in der ersten Zeile und sagt, wann und wie oft. */ ''}
          <div class="list-row__meta budget-entry__meta">${date}${upcomingMark}${recurTag}${receiptMark}${categoryMetaText}${isTransfer ? transferRoute : acctMeta}${responsibleMark}</div>
        </div>
        <div class="budget-entry__amount ${amtClass}">${amountText}</div>
        <div class="list-row__actions">${rowActions}
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Ton des Kontostands (D8): `negative` nur, wo ein Minus eine Handlung
 * verlangt - ein Konto im Minus, eine Kreditkarte ueber ihrem Rahmen. Die
 * Kreditkarte im ueblichen Minus steht in Textfarbe (`neutral`).
 * @param {{type?: string, current_balance: number, available_limit?: number|null}} a
 * @returns {string}
 */
function accountBalanceClass(a) {
  if (a.type === 'credit') {
    return a.available_limit != null && Number(a.available_limit) < 0
      ? 'budget-account__balance--negative' : 'budget-account__balance--neutral';
  }
  return a.current_balance >= 0 ? 'budget-account__balance--positive' : 'budget-account__balance--negative';
}

function accountViewControlsHtml() {
  const sort = accountViewSort();
  const group = accountViewGroup();
  return `
    <button class="budget-accounts__toggle" id="budget-account-view-sort" type="button"
            aria-label="${esc(t('budget.accountViewSortLabel'))}" title="${esc(t('budget.accountViewSortLabel'))}">
      <i data-lucide="arrow-down-a-z" class="icon-sm" aria-hidden="true"></i>
      ${esc(t('budget.ledgerSortActive', { sort: t(ACCOUNT_SORT_LABELS[sort]) }))}
    </button>
    <button class="budget-accounts__toggle" id="budget-account-view-group" type="button" aria-pressed="${group === 'type'}">
      <i data-lucide="group" class="icon-sm" aria-hidden="true"></i>
      ${esc(t('budget.accountViewGroupByType'))}
    </button>`;
}

function renderAccountsPage() {
  // Bei `budget: read` bleiben Saldo, Nettovermoegen, Archiv-Umschalter und der
  // Kontoauszug (Drilldown) - alles Lesen. Anlegen und Bearbeiten gehen.
  const ro = readOnly();
  const all = /** @type {BudgetAccount[]} */ (state.accounts ?? []);
  const hasArchived = all.some((a) => a.archived);
  const visible = all.filter((a) => state.accountsShowArchived || !a.archived);
  // Rolle `balance`: das Vorzeichen steckt in der Zahl. Nebenbei behebt die
  // Rollenlogik, dass ein Nettovermögen von exakt 0 vorher als Erfolg grün
  // erschien - null Vermögen ist keine gute Nachricht, sondern gar keine.
  const netWorth = amountByRole(state.netWorth ?? 0, 'balance', { block: 'metric-card' });
  // EIN STAND IST KEINE NACHRICHT (R18, budget.css `.budget-account__balance`):
  // das Nettovermoegen steht in Textfarbe, nur ein Minus traegt Rot.
  const netWorthTone = Number(state.netWorth) < 0 ? 'negative' : 'neutral';
  // KONTEN IN MEHREREN WAEHRUNGEN (#2302). Mit Kursen ist die Summe eine
  // Naeherung in der Budget-Waehrung: "≈" vor der Zahl, das Kursdatum
  // darunter. Fehlt ein Kurs, steht die Summe je Waehrung da - eine
  // Rohsumme aus Dollar und Euro waere eine falsche Zahl.
  const parts = state.netWorth == null ? state.netWorthInfo.byCurrency : [];
  const approx = state.netWorth != null && state.netWorthInfo.approx;
  const netWorthText = parts.length
    ? parts.map((p) => formatAmount(p.amount, p.currency)).join(' · ')
    : `${approx ? '≈ ' : ''}${netWorth.text}`;
  const netWorthNote = parts.length
    ? t('budget.netWorthPerCurrencyNote')
    : (approx && state.netWorthInfo.ratesAt ? t('budget.netWorthApproxNote', { date: dateText(state.netWorthInfo.ratesAt, { year: true }) }) : '');

  const archiveToggle = hasArchived ? `
      <button class="budget-accounts__toggle" id="budget-toggle-archived" type="button" aria-pressed="${state.accountsShowArchived}">
        <i data-lucide="${state.accountsShowArchived ? 'eye-off' : 'archive'}" class="icon-sm" aria-hidden="true"></i>
        ${state.accountsShowArchived ? t('budget.hideArchivedAccounts') : t('budget.showArchivedAccounts')}
      </button>` : '';

  // Kopfleiste = Aktionen, Kennzahl = Karte in der geteilten Kennzahl-Zeile.
  // Vorher stand das Nettovermögen als Label-plus-Wert direkt im Kopf und war
  // damit die vierte Kartenbauart des Moduls (Critique 2026-07-30, P0).
  // Der Titel ist ein <h2> fuer die Gliederung, aber UNSICHTBAR: sichtbar
  // wiederholte er nur den gewaehlten Tab „Konten" - als 12px-Versal-Label
  // zugleich die zweite Ueberschriftsgrammatik des Moduls (Critique 2026-09-25).
  // Angelegt wird ueber den Kopfknopf (TAB_CAPS.accounts.add) - ein zweiter,
  // dauerhafter „Konto hinzufuegen"-Knopf hier war ein zweiter Weg fuer dieselbe
  // Handlung. Nur der Leerzustand traegt ihn noch, als Aufforderung (CTA).
  // Sortierung und Gruppierung stehen bei vorhandenen Konten im Kopf. Nur ohne
  // Konten und Archiv-Umschalter faellt die Kopfleiste weiterhin weg.
  const title = `<h2 class="panel-head__title sr-only">${t('budget.accountsTab')}</h2>`;
  const viewControls = all.length ? accountViewControlsHtml() : '';
  const header = `
    ${viewControls || archiveToggle ? `<div class="panel-head">
      ${title}
      <div class="panel-head__actions">${viewControls}${archiveToggle}</div>
    </div>` : title}
    `;
  // DAS NETTOVERMOEGEN IST EINE KARTE OBEN, IN JEDER BREITE (R24, E2; Critique
  // G4-Budget-P2-3). Seit R17 (E14) stand es als einsame Leistenkarte neben
  // den Konten, darunter 680px leer; die Kurzzeile darueber trug mobil
  // dieselbe Zahl. Jetzt ist es EINE Aussage: die Kurzzeile ueber den Konten
  // (`metricGlanceHtml({ everywhere })`), am Desktop wie am Telefon, die Konten
  // darunter auf dem Lesemass, keine Seitenspalte. Bei Konten in mehreren
  // Waehrungen ohne Kurs steht die Summe je Waehrung in der Zeile.
  const glance = metricGlanceHtml({
    label: t('budget.netWorth'),
    value: netWorthText,
    tone: netWorthTone,
    flows: netWorthNote ? [{ label: netWorthNote }] : [],
    lead: true,
    everywhere: true,
  });

  if (!all.length) {
    return `
      <div class="budget-tab-panel page-scrollport budget-tab-panel--accounts" data-scroll-port="budget">
        ${header}
        <div class="budget-accounts">
        ${glance}
        ${emptyStateHTML({
    icon: 'wallet',
    title: t('budget.accountsEmptyTitle'),
    description: ro ? '' : t('budget.accountsEmptyDescription'),
    action: ro ? null : { tone: 'secondary', label: t('budget.addAccount'), icon: 'plus', attrs: { id: 'budget-add-account-empty' } },
  })}
        </div>
      </div>`;
  }

  const cards = visible.map((a) => {
    // DIE KREDITKARTE IST KEIN KONTO IM MINUS (Critique R21, D8). Ihr Saldo ist
    // ihrer Natur nach negativ - die offene Rechnung -, und er stand dauerhaft
    // rot. Rot traegt sie erst, wenn der gepflegte Rahmen ueberschritten ist
    // (`available_limit` unter null); jedes andere Konto im Minus bleibt rot.
    const balClass = accountBalanceClass(a);
    const icon = ACCOUNT_TYPE_ICONS[a.type] || ACCOUNT_TYPE_ICONS.other;
    const archivedBadge = a.archived
      ? `<span class="budget-account__badge">${t('budget.archivedBadge')}</span>`
      : '';
    // Zweite Zeile nur, wenn eine Kreditkarte auch etwas zu sagen hat: Bank als
    // Herausgeber, verfügbarer Rahmen nur bei gepflegtem Limit.
    const creditMeta = a.type === 'credit' && (a.credit_bank || a.available_limit != null)
      ? `<span class="budget-account__meta">${[
          a.credit_bank ? esc(a.credit_bank) : '',
          a.available_limit != null ? `${t('budget.availableLimitShort')} ${formatAmount(a.available_limit, accountCurrency(a.id))}` : '',
        ].filter(Boolean).join(' · ')}</span>`
      : '';
    return `
      <div class="budget-account ${a.archived ? 'budget-account--archived' : ''}" style="--account-accent:${accountAccent(a.color)}">
        ${/* NAME AUS DEM INHALT, DIE HANDLUNG ALS NACHSATZ (R20, WCAG 2.5.3):
              das `aria-label` nannte Typ und Startsaldo nicht, die die Zeile
              zeigt. Jetzt liest sie Name, Typ, Saldo und Start, dann
              „Buchungen anzeigen". */ ''}
        <button class="budget-account__main" type="button" data-drill="${a.id}">
          <span class="budget-account__icon budget-tile"><i data-lucide="${icon}" class="icon-md" aria-hidden="true"></i></span>
          <span class="budget-account__body">
            <span class="budget-account__name"><span class="budget-account__name-text">${esc(a.name)}</span>${archivedBadge}</span>
            ${/* DER STARTSALDO STEHT NICHT IN DER ZEILE (Critique R24
                  G4-Budget-P3-1): "Start: 2.480,00 €" in jeder Zeile war
                  Rauschen neben dem Stand, und mobil brachen die Namen daneben.
                  Er steht im Kontoauszug (Kopf der gefilterten Liste) und im
                  Konto-Dialog. */ ''}
            <span class="budget-account__type">${esc(accountTypeLabel(a.type))}</span>
            ${creditMeta}
          </span>
          <span class="budget-account__figures">
            <span class="budget-account__balance ${balClass}">${formatAmount(a.current_balance, accountCurrency(a.id))}</span>
          </span>
        </button>
        ${/* EIN OEFFNEN-WEG (D6): der Zeilentipp oeffnet das Leseblatt des
              Kontos (S10-F3), von dort "Buchungen anzeigen"; bearbeitet wird
              im Blatt oder ueber den Eintrag im Mehr-Knopf statt eines zweiten
              Stifts am Zeilenende. */ ''}
        ${ro ? '' : `<div class="row-actions budget-account__actions">${rowMenuHtml({
          id: `budget-account-menu-${a.id}`,
          label: t('common.moreActionsNamed', { name: a.name }),
          items: [{ action: 'account-edit', icon: 'pencil', label: t('common.edit'), attrs: { 'data-edit': a.id } }],
        })}</div>`}
      </div>`;
  });
  const cardById = new Map(visible.map((account, index) => [account.id, cards[index]]));
  const sections = groupAccounts(visible, { sort: accountViewSort(), group: accountViewGroup(), locale: getLocale() });
  const cardsHtml = sections.map((section) => {
    const content = section.accounts.map((account) => cardById.get(account.id)).join('');
    if (!section.type) return `<div class="budget-accounts__list">${content}</div>`;
    return `<section class="budget-accounts__group">
      <h3 class="u-section-title">${esc(accountTypeLabel(section.type))}</h3>
      <div class="budget-accounts__list">${content}</div>
    </section>`;
  }).join('');

  return `
    <div class="budget-tab-panel page-scrollport budget-tab-panel--accounts" data-scroll-port="budget">
      ${header}
      <div class="budget-accounts">
        ${glance}
        ${cardsHtml}
      </div>
    </div>`;
}

function wireAccountsPage() {
  _container.querySelector('#budget-add-account-empty')?.addEventListener('click', () => openAccountModal());
  _container.querySelector('#budget-account-view-sort')?.addEventListener('click', () => {
    setAccountViewSort(accountViewSort() === DEFAULT_ACCOUNT_SORT ? 'name' : DEFAULT_ACCOUNT_SORT);
    renderBody();
  });
  _container.querySelector('#budget-account-view-group')?.addEventListener('click', () => {
    toggleAccountViewGroup();
    renderBody();
  });
  _container.querySelector('#budget-toggle-archived')?.addEventListener('click', () => {
    state.accountsShowArchived = !state.accountsShowArchived;
    renderBody();
  });
  // Zeilen-Klick öffnet das Leseblatt des Kontos (S10-F3), von dort fuehrt
  // "Buchungen anzeigen" in den Kontoauszug; bearbeitet wird im Blatt oder im Mehr-Knopf.
  _container.querySelectorAll('.budget-account__main[data-drill]').forEach((el) => {
    el.addEventListener('click', () => {
      const account = (state.accounts ?? []).find((a) => a.id === parseInt(el.dataset.drill, 10));
      if (account) openAccountReadView(account);
    });
  });
  _container.querySelectorAll('.budget-account [data-edit]').forEach((el) => {
    el.addEventListener('click', () => {
      const account = state.accounts.find((a) => a.id === parseInt(el.dataset.edit, 10));
      if (account) openAccountModal(account);
    });
  });
}

/**
 * Der Kontoauszug eines Kontos (Drilldown-Filter in der Buchungsliste). Kommt
 * der Weg aus dem Reiter Konten, fuehrt das x am Konto-Chip dorthin zurueck
 * (`accountFilterFrom`, S10-F3) - nicht in die ungefilterte Uebersicht.
 */
async function showAccountStatement(accountId, { from = null } = {}) {
  state.accountFilterId = accountId;
  state.accountFilterFrom = from;
  state.activeTab = 'budget';
  // Aktive Pille mitziehen: dieser Wechsel läuft nicht über die Tab-Leiste,
  // daher malt wireTablist ihn nur über sync() nach (updateTabs tut es nicht mehr).
  _tablist?.sync('budget');
  writeTabToUrl('budget');
  await reloadMonth();
  renderBody();
  // Der Ausloeser ist weg (Blatt geschlossen, Liste neu) - ohne Fokus-Umzug
  // faellt der Fokus auf <body> und Tastatur-/Screenreader-Nutzer landen
  // wieder am Seitenanfang. Das Panel ist tabindex="0" und trägt den Titel.
  _container.querySelector('#budget-body')?.focus();
}

/**
 * DAS KONTO LIEST SICH ZUERST (Ulas 28.10., S10-F3; E1). Der Tipp auf ein Konto
 * verliess den Reiter Konten und stand in der Uebersicht mit einem Filter-Chip -
 * der Rueckweg war das x am Chip. Jetzt oeffnet er das Leseblatt des Kontos wie
 * Buchung, Abo und Ausgabe: Typ, Saldo, Startsaldo, bei Kreditkarten Bank und
 * Rahmen. "Buchungen anzeigen" ist die Nebenhandlung (dann der Auszug, dessen
 * x in die Konten zurueckfuehrt), "Bearbeiten" der eine Primaerknopf; bei
 * Nur-lesen steht nur der Weg zu den Buchungen.
 */
function accountReadSections(account) {
  const currency = account.currency || state.currency;
  const credit = account.type === 'credit';
  return [
    { icon: ACCOUNT_TYPE_ICONS[account.type] || ACCOUNT_TYPE_ICONS.other, label: t('budget.accountTypeLabel'), value: accountTypeLabel(account.type) },
    { icon: 'banknote', label: t('budget.balance'), value: formatAmount(account.current_balance ?? 0, currency) },
    { icon: 'flag', label: t('budget.startingBalanceLabel'), value: formatAmount(account.starting_balance ?? 0, currency) },
    { icon: 'landmark', label: t('budget.creditBankLabel'), value: credit ? (account.credit_bank || '') : '' },
    { icon: 'credit-card', label: t('budget.creditLimitLabel'), value: credit && account.credit_limit != null ? formatAmount(account.credit_limit, currency) : '' },
  ];
}

function openAccountReadView(account) {
  const leave = (next) => async ({ close } = {}) => {
    await (close ?? closeDetailView)({ force: true });
    await next();
  };
  const statement = {
    id: 'budget-account-read-statement',
    label: t('budget.showAccountTransactions'),
    icon: 'list',
    variant: 'secondary',
    onClick: leave(() => showAccountStatement(account.id, { from: 'accounts' })),
  };
  const actions = readOnly() ? [statement] : withPrimaryEdit([statement], {
    id: 'budget-account-read-edit',
    label: t('common.edit'),
    onClick: leave(() => openAccountModal(account)),
  });
  return openDetailView({
    title: account.name,
    key: `budget-account:${account.id}`,
    accentColor: accountAccent(account.color),
    size: 'sm',
    sections: accountReadSections(account),
    actions,
  });
}

function openAccountModal(account = null) {
  if (readOnly()) return;
  const isEdit = !!account;
  // Ein Konto kann eine eigene Währung tragen (budget_accounts.currency). Der
  // Saldo rastert dann nach dieser, nicht nach der des Haushalts: sonst wies ein
  // EUR-Konto im JPY-Haushalt einen gültigen Saldo von 12,75 zurück, und ein
  // JPY-Konto im EUR-Haushalt liesse Bruchteile von Yen zu.
  const accountCurrency = account?.currency || state.currency;
  const typeOpts = ACCOUNT_TYPES.map((key) =>
    `<option value="${key}" ${isEdit && account.type === key ? 'selected' : ''}>${esc(accountTypeLabel(key))}</option>`
  ).join('');

  const currentColor = isEdit ? (account.color || '') : '';
  const activeType = isEdit ? account.type : 'checking';
  // EIN FARBWAEHLER (Critique R24, E6; Uebergabe S3): die Kontofarben sind
  // kuratierte Token-Toene (sie sind zugleich die Serienfarben der Diagramme)
  // und gehen deshalb OHNE "Eigene" durch denselben Baustein wie jede andere
  // Farbreihe der App - vorher eine eigene Swatch-Reihe mit eigener Klasse
  // (`.budget-color-swatch`) und wireTablist. Die Standardfarbe ist der leere
  // Wert und malt den Modulton.
  const colorOptions = [
    { value: '', paint: 'var(--module-accent)', label: t('budget.accountColorDefault') },
    ...ACCOUNT_COLORS.map((c) => ({ value: c.value, label: t(c.nameKey) })),
  ];

  const content = `
    <div class="form-group">
      <label class="form-label" for="am-name">${t('budget.accountNameLabel')}${REQUIRED_MARK}</label>
      <input type="text" class="form-input" id="am-name" maxlength="100"
             placeholder="${t('budget.accountNamePlaceholder')}" value="${esc(isEdit ? account.name : '')}" required>
    </div>
    <div class="form-group">
      <label class="form-label" for="am-type">${t('budget.accountTypeLabel')}</label>
      <select class="form-input" id="am-type">${typeOpts}</select>
    </div>
    <div class="form-group">
      <label class="form-label" for="am-balance">${t('budget.startingBalanceLabel')}</label>
      ${amountFieldHtml({ id: 'am-balance', currency: accountCurrency, value: isEdit ? account.starting_balance : '', required: false })}
      <p class="form-hint">${t('budget.startingBalanceHint')}</p>
    </div>
    <div id="am-credit-fields" ${activeType === 'credit' ? '' : 'hidden'}>
      <div class="form-group">
        <label class="form-label" for="am-credit-bank">${t('budget.creditBankLabel')}</label>
        <input type="text" class="form-input" id="am-credit-bank" maxlength="100"
               placeholder="${t('budget.creditBankPlaceholder')}" value="${esc(isEdit ? (account.credit_bank ?? '') : '')}">
      </div>
      <div class="form-group">
        <label class="form-label" for="am-credit-limit">${t('budget.creditLimitLabel')}</label>
        <!-- Platzhalter aus der Kontowährung: bei JPY ist ein Hundertstel keine
             Einheit, die es gibt. Ein Rahmen ist nie negativ, 0 ist erlaubt, und
             leer heisst "kein Rahmen gepflegt". -->
        ${amountFieldHtml({ id: 'am-credit-limit', currency: accountCurrency, value: isEdit ? (account.credit_limit ?? '') : '', required: false })}
        <p class="form-hint">${t('budget.creditLimitHint')}</p>
      </div>
    </div>
    <div class="form-group">
      <span class="form-label" id="am-color-label">${t('budget.accountColorLabel')}</span>
      ${colorPickerHtml({ id: 'am-color', value: currentColor, labelledBy: 'am-color-label', options: colorOptions, custom: false })}
    </div>

    <div class="modal-panel__footer modal-panel__footer--plain">
      <div class="modal-panel__footer-group modal-panel__footer-group--tight">
      ${isEdit ? `<button type="button" class="btn btn--danger-outline" id="am-delete">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
      </button>
      <button class="btn btn--secondary btn--icon" id="am-archive"
              aria-label="${account.archived ? t('budget.unarchiveAccount') : t('budget.archiveAccount')}"
              title="${account.archived ? t('budget.unarchiveAccount') : t('budget.archiveAccount')}">
        <i data-lucide="${account.archived ? 'archive-restore' : 'archive'}" class="icon-md" aria-hidden="true"></i>
      </button>` : '<div></div>'}
      </div>
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="am-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="am-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('budget.editAccount') : t('budget.newAccount'),
    initialFocus: isEdit ? 'edit' : 'first-field',
    content,
    size: 'sm',
    onSave(panel) {
      wireColorPicker(panel);

      panel.querySelector('#am-cancel').addEventListener('click', closeModal);

      // Bank und Limit gehören nur zur Kreditkarte; bei jedem anderen Typ wären
      // sie ein Feld ohne Bedeutung.
      const creditFields = panel.querySelector('#am-credit-fields');
      panel.querySelector('#am-type').addEventListener('change', (ev) => {
        creditFields.hidden = ev.target.value !== 'credit';
      });

      panel.querySelector('#am-archive')?.addEventListener('click', async () => {
        if (readOnly()) return;
        const nextArchived = !account.archived;
        const modalContext = captureModalContext();
        try {
          await api.put(`/budget/accounts/${account.id}`, { archived: nextArchived });
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => loadAccounts());
          renderBody();
          refocusAfterRender();
          window.yuvomi?.showToast(nextArchived ? t('budget.accountArchivedToast') : t('budget.accountRestoredToast'), 'success');
        } catch (err) {
          showBudgetError(err);
        }
      });

      panel.querySelector('#am-delete')?.addEventListener('click', async () => {
        if (readOnly()) return;
        // RUECKFRAGE NUR BEI KASKADE (Critique R23, D6): ein Konto MIT Buchungen
        // nimmt ihnen die Kontozuordnung - das benennt der Dialog vorher. Ein
        // leeres Konto geht mit Rueckgaengig: geloescht wird erst, wenn die
        // Frist des Toasts endet.
        // Haengen fremde private Buchungen daran, die hier niemand sieht,
        // laesst der Server das Konto fuer deren Besitzer als Huelle stehen
        // (helpers.js ACCOUNT_SHELL) - fuer diese Seite ist es so oder so weg.
        if (!(Number(account.entry_count) > 0)) {
          closeModal({ force: true, context: captureModalContext() });
          deleteEmptyAccountWithUndo(account);
          refocusAfterRender();
          return;
        }
        // confirmOverModal statt confirmModal: „Abbrechen" gibt das Konto-Modal
        // unverändert zurück, statt es samt Eingaben zu verdrängen. Bestätigt
        // der Nutzer, ist es beim Weiterlaufen hier bereits geschlossen.
        const ok = await confirmOverModal(
          t('budget.deleteAccountConfirm', { name: account.name }),
          { confirmLabel: t('common.delete'), danger: true, detail: t('budget.deleteAccountConfirmDetail') },
        );
        if (!ok) return;
        try {
          await api.delete(`/budget/accounts/${account.id}`);
          await reloadMonth();
          renderBody();
          refocusAfterRender();
          window.yuvomi?.showToast(t('common.deletedNamed', { name: account.name }), 'success');
        } catch (err) {
          showBudgetError(err);
        }
      });

      panel.querySelector('#am-save').addEventListener('click', async () => {
        if (readOnly()) return;
        const saveBtn = panel.querySelector('#am-save');
        const name    = panel.querySelector('#am-name').value.trim();
        const type    = panel.querySelector('#am-type').value;
        const startingBalance = parseAmountInput(panel.querySelector('#am-balance').value) ?? 0;
        const creditLimit = parseAmountInput(panel.querySelector('#am-credit-limit').value);

        // Alle Felder auf einmal, Fokus aufs erste im Bild (Critique R19).
        const balanceEl = panel.querySelector('#am-balance');
        if (reportFieldErrors([
          !name && [panel.querySelector('#am-name'), t('common.titleRequired')],
          amountFieldError(balanceEl, accountCurrency, {
            sign: 'any', original: isEdit ? account.starting_balance : null,
          }),
          type === 'credit' && amountFieldError(panel.querySelector('#am-credit-limit'), accountCurrency, {
            sign: 'nonNegative', original: isEdit ? (account.credit_limit ?? null) : null,
          }),
        ])) return;

        const modalContext = captureModalContext();
        saveBtn.disabled = true;
        saveBtn.textContent = '…';
        try {
          const body = { name, type, starting_balance: startingBalance, color: panel.querySelector('#am-color').value || null };
          // Ein Typwechsel weg von der Kreditkarte räumt die Felder mit ab, sonst
          // blieben Bank und Limit unsichtbar am Konto hängen.
          body.credit_bank  = type === 'credit' ? (panel.querySelector('#am-credit-bank').value.trim() || null) : null;
          body.credit_limit = type === 'credit' ? creditLimit : null;
          if (isEdit) {
            await api.put(`/budget/accounts/${account.id}`, body);
          } else {
            await api.post('/budget/accounts', body);
          }
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => loadAccounts());
          renderBody();
          refocusAfterRender();
          window.yuvomi?.showToast(isEdit ? t('budget.accountSavedToast') : t('budget.accountAddedToast'), 'success');
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = isEdit ? t('common.save') : t('common.add');
          showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED });
        }
      });
    },
  });
}

/**
 * Die Kennzahlen der Darlehenssumme, nach Richtung getrennt (Re-Critique
 * 2026-10-17, P1). Aufgenommenes ist eine Schuld, Verliehenes ein Anspruch:
 * EINE Summe über beide stand als "Restschuld" auf der Karte und machte die
 * 800 EUR an Onkel Mike zu Schulden des Haushalts. Mit nur einer Richtung
 * bleibt es bei drei Karten (offen, Raten offen, bezahlt bzw. zurückerhalten);
 * mit beiden stehen Schuld und Anspruch nebeneinander, die Ratenzahl fällt weg,
 * weil sie über beide addiert wieder mischte.
 * @returns {{label: string, value: string}[]} erste Karte = Führungszahl
 */
function loanSummaryCards(summary) {
  const money = (n) => amountByRole(n ?? 0, 'total').text;
  const dirs = summary.by_direction;
  // Ohne Aufteilung (alte Server-Antwort) bleibt die bisherige Gesamtsicht.
  const borrowed = dirs ? (dirs.borrowed?.count ? dirs.borrowed : null) : summary;
  const lent = dirs?.lent?.count ? dirs.lent : null;
  const cards = [];
  if (borrowed) {
    cards.push({
      label: t(borrowed.has_interest ? 'budget.loanRemainingPrincipal' : 'budget.loanRemainingAmount'),
      value: money(borrowed.remaining_principal ?? borrowed.remaining_amount),
    });
  }
  if (lent) cards.push({ label: t('budget.loanOwedToYou'), value: money(lent.remaining_principal ?? lent.remaining_amount) });
  if (borrowed && lent) {
    cards.push({ label: t('budget.loanPaidAmount'), value: money(borrowed.paid_amount) });
    cards.push({ label: t('budget.loanReceivedAmount'), value: money(lent.paid_amount) });
    return cards;
  }
  const only = borrowed || lent;
  cards.push({ label: t('budget.loanRemainingInstallments'), value: String(only.remaining_installments ?? 0) });
  cards.push({ label: t(borrowed ? 'budget.loanPaidAmount' : 'budget.loanReceivedAmount'), value: money(only.paid_amount) });
  return cards;
}

function renderLoansDashboard() {
  const loans = state.loans?.loans ?? [];
  if (!loans.length) return '';

  const summary = state.loans?.summary ?? {};
  const visibleLoans = filteredLoans();

  const cards = loanSummaryCards(summary);
  const [leadCard, ...restCards] = cards;
  /* EINE KENNZAHL OBEN, KEIN TURM (R24, E2; Critique G4-Budget-P2-3). Bis R24
   * standen rechts vier Karten (Restschuld, Steht dir zu, Bezahlt,
   * Zurueckerhalten) neben den Darlehen, mobil dieselben hinter einem
   * Aufklapper. Jetzt EINE Zeile in jeder Breite: die Restschuld fuehrt, zwei
   * Nebenwerte stehen daneben; was die Karten einzeln sagen (gezahlt, offen
   * je Darlehen), steht an jeder Karte.
   *
   * DER KOPF BEGINNT AN DER KANTE DER LISTE (Critique G4-Budget-P2-5): das
   * Segment Aktiv/Bezahlt/Alle stand rechtsbuendig ohne Titel, links 470px
   * leer. Jetzt steht es vorn wie ein Abschnittskopf (`section-toolbar`), die
   * Werkzeuge am Ende; ein sichtbarer Titel "Darlehen" wiederholte nur den
   * Reiter (test:typography), er bleibt fuer die Gliederung unsichtbar. */
  return `
    <section class="budget-loans">
      ${metricGlanceHtml({
    label: leadCard.label,
    value: leadCard.value,
    lead: true,
    everywhere: true,
    flows: restCards.map((card) => ({ label: card.label, amount: card.value })),
  })}
      <div class="budget-loans__header section-toolbar">
        <!-- Unsichtbar wie bei den Konten: sichtbar wiederholte der Titel nur
             den Reiter "Darlehen" (test:typography). -->
        <h2 class="sr-only" tabindex="-1">${t('budget.loansTitle')}</h2>
        <!-- Einfachauswahl, keine Sicht: role="radiogroup" statt des früheren
             role="group", damit der Zustand angesagt wird UND die geteilte
             Verhaltensschicht Pfeiltasten liefert (Critique 2026-07-30, P1). -->
        <div class="segmented budget-loans__filters" role="radiogroup" aria-label="${t('budget.loanStatusFilterLabel')}">
          ${[['active', 'budget.loanStatusActive'], ['paid', 'budget.loanStatusPaid'], ['all', 'budget.loanStatusAll']]
            .map(([id, key]) => {
              const on = state.loanStatusFilter === id;
              return `<button class="segmented__item${on ? ' is-active' : ''}"
                  type="button" role="radio" data-tab-id="${id}" aria-checked="${on}"
                  tabindex="${on ? '0' : '-1'}">${t(key)}</button>`;
            }).join('')}
        </div>
        ${state.loanFilterId ? `<span class="budget-list-header__filter">${esc(activeLoanLabel())}</span>` : ''}
        ${loanSortNoteHtml()}
        <div class="panel-head__actions">
          ${state.loanFilterId ? `
          <button class="btn btn--secondary btn--sm" type="button" id="budget-clear-loan-filter">
            <i data-lucide="x" aria-hidden="true"></i>${t('budget.clearLoanFilter')}
          </button>` : ''}
          ${loanToolsMenuHtml()}
        </div>
      </div>
      ${summary.has_foreign_currency ? `<p class="form-hint budget-loan-hint">${t('budget.loanSummaryConverted', {
        currency: esc(summary.currency || state.currency),
      })}</p>` : ''}
      ${visibleLoans.length ? `
        <div class="budget-loans__list">
          ${loanListHtml(visibleLoans)}
        </div>
      ` : `
        <div class="budget-loans__empty">${t('budget.loansEmpty')}</div>
      `}
      ${renderLoanTransactions(visibleLoans)}
    </section>
  `;
}

function filteredLoans() {
  const loans = state.loans?.loans ?? [];
  return sortLoans(loans.filter((loan) => {
    const matchesStatus = state.loanStatusFilter === 'all' || loan.status === state.loanStatusFilter;
    const matchesLoan = !state.loanFilterId || loan.id === state.loanFilterId;
    return matchesStatus && matchesLoan;
  }), loanSort());
}

/**
 * Die gewaehlte Sortierung. Beim ersten Zeichnen des Reiters aus dem
 * Geraetespeicher gelesen, danach aus dem State - gelesen wird dort, wo der
 * Wert gebraucht wird, damit kein Seitenaufbau ihn vergessen kann.
 */
function loanSort() {
  if (state.loanSort == null) {
    let stored = null;
    try { stored = localStorage.getItem(LOAN_SORT_KEY); } catch (_) { /* Private-Mode: Voreinstellung */ }
    state.loanSort = normalizeLoanSort(stored);
  }
  return state.loanSort;
}

// Die Koepfe der Gruppen tragen die Woerter, die schon an Karte und Filter
// stehen - dieselbe Sache heisst auf der Seite nicht zweimal verschieden.
const LOAN_GROUP_LABELS = {
  borrowed: 'budget.loanDirectionBorrowedBadge',
  lent: 'budget.loanDirectionLentBadge',
  paid: 'budget.loanStatusPaid',
};

/**
 * Die Karten der Liste. In einer Geld-Sortierung mit beiden Richtungen stehen
 * sie in Gruppen (aufgenommen, verliehen, bezahlt) unter einem Gruppentitel
 * (`.list-group__title`, DESIGN.md "Ueberschrift ueber Inhalt"); sonst ohne.
 * `visibleLoans` ist schon sortiert, gruppiert wird dieselbe Menge.
 */
function loanListHtml(visibleLoans) {
  const groups = groupLoans(visibleLoans, loanSort());
  if (!groups) return visibleLoans.map(renderLoanCard).join('');
  return groups.map((group) => `
          <h3 class="list-group__title budget-loans__group" data-loan-group="${group.id}">${esc(t(LOAN_GROUP_LABELS[group.id]))}</h3>
          ${group.loans.map(renderLoanCard).join('')}`).join('');
}

/**
 * Die Statuszeile der Sortierung (Entscheidung Ulas, 2026-10-08): die Wahl
 * wird gemerkt, also steht die Liste nach einer Woche evtl. anders da als
 * erwartet - dann sagt die Zeile, wonach. In der Voreinstellung steht nichts.
 * Dieselbe leise Zeile wie der Darlehens-Filter darueber, als echter Knopf:
 * ein Tipp oeffnet das Sortiermenue (wireLoansPage).
 */
function loanSortNoteHtml() {
  const sort = loanSort();
  if (sort === DEFAULT_LOAN_SORT) return '';
  return `<button type="button" class="budget-list-header__filter budget-loans__sort-note" id="budget-loan-sort-note"
                  aria-haspopup="menu" aria-controls="budget-loan-tools-menu">${esc(t('budget.loanSortActive', { sort: t(LOAN_SORT_LABELS[sort]) }))}</button>`;
}

const LOAN_SORT_LABELS = {
  start: 'budget.loanSortStart',
  rate: 'budget.loanSortRate',
  balance: 'budget.loanSortBalance',
};

/**
 * Das Werkzeug-Menue der Darlehen (#1706; Muster: toolsMenuHtml der Abos,
 * documentsToolsMenuMarkup): die Sortierung als Einfachauswahl mit Haken. Sie
 * ordnet nur und schreibt nichts - bei `budget: read` bleibt sie stehen.
 *
 * KEIN RAT: die Eintraege nennen, wonach geordnet wird, nicht was zu tun ist.
 * Welches Darlehen zuerst getilgt wird, entscheidet, wer seine Vertraege
 * kennt (#935).
 */
function loanToolsMenuHtml() {
  const label = t('common.moreActions');
  return `
    <button type="button" class="btn btn--secondary btn--icon budget-loan-tools popover-menu__trigger"
            popovertarget="budget-loan-tools-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${esc(label)}" title="${esc(label)}">
      <i data-lucide="ellipsis" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu budget-loan-tools-menu" id="budget-loan-tools-menu" popover role="menu" aria-label="${esc(label)}">
      <div class="popover-menu__group" role="group" aria-labelledby="budget-loan-tools-sort-label">
        <div class="popover-menu__label" id="budget-loan-tools-sort-label">${esc(t('budget.loanSortLabel'))}</div>
        ${LOAN_SORTS.map((id) => {
    const on = loanSort() === id;
    return `
        <button type="button" role="menuitemradio" aria-checked="${on}" class="popover-menu__item" data-loan-sort="${id}">
          <i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i><span>${esc(t(LOAN_SORT_LABELS[id]))}</span>
        </button>`;
  }).join('')}
      </div>
    </div>`;
}

function activeLoanLabel() {
  const loan = state.loans.loans.find((item) => item.id === state.loanFilterId);
  return loan ? t('budget.loanFilterActive', { title: loan.title }) : '';
}

function loanPaymentsFor(loans) {
  // Gleichstand (selber Tag, selbe Ratennummer an zwei Darlehen) bricht die
  // Reihenfolge des SERVERS, nicht die der Karten: sonst tauschte die
  // Sortierwahl der Darlehen (#1706) Zeilen in der Ratenliste.
  const serverOrder = new Map((state.loans?.loans ?? []).map((loan, index) => [loan.id, index]));
  const rank = (loan) => serverOrder.get(loan.id) ?? Number.MAX_SAFE_INTEGER;
  return loans.flatMap((loan) => (loan.payments ?? []).map((payment) => ({ ...payment, loan })))
    .sort((a, b) => new Date(b.paid_date) - new Date(a.paid_date)
      || b.installment_number - a.installment_number
      || rank(a.loan) - rank(b.loan));
}

/**
 * DIE RATEN ZEIGEN DIE LETZTEN SECHS (R20, Re-Critique 2026-10-17 A4 P3). Die
 * Liste war unbegrenzt: mit einem Baukredit standen 16 Raten (mobil 1376px)
 * zwischen den Darlehenskarten und dem Seitenende, alle mit demselben Titel.
 * Die neuesten sechs stehen offen, der Rest hinter "Alle anzeigen (n)" -
 * derselbe Knopf und dieselbe Mechanik wie "Geplant" im Hauptbuch (die
 * uebrigen Zeilen sind gerendert und per `display` aus dem Fluss, also kein
 * Tab-Stopp). Der Zustand gilt fuer die Sitzung der Seite.
 */
const LOAN_PAYMENTS_PREVIEW_ROWS = 6;

function renderLoanTransactions(loans) {
  const payments = loanPaymentsFor(loans);
  if (!payments.length) return '';
  const expanded = Boolean(state.loanPaymentsExpanded);
  const more = payments.length - LOAN_PAYMENTS_PREVIEW_ROWS;
  const row = ({ loan, ...payment }, i) => renderLoanPaymentEntry(loan, payment, { more: i >= LOAN_PAYMENTS_PREVIEW_ROWS });
  const toggle = more > 0 ? `
      <button type="button" class="budget-planned-toggle" data-action="toggle-loan-payments"
              aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="budget-loan-transactions-list">
        <i data-lucide="chevron-down" class="icon-sm budget-planned-toggle__icon" aria-hidden="true"></i>
        <span class="budget-planned-toggle__label">${esc(plannedToggleLabel(expanded, payments.length))}</span>
      </button>` : '';

  return `<div class="budget-loan-transactions${expanded ? ' is-expanded' : ''}">
    <h2 class="budget-loan-transactions__title u-section-title">${t('budget.loanTransactions')}</h2>
    ${/* Traeger wie das Hauptbuch (Re-Critique 2026-09-28 P1-1): vorher lagen
        * die Raten nackt auf der Buehne, der einzige Tab ohne Flaeche. */ ''}
    <div class="row-carrier budget-loan-transactions__list" id="budget-loan-transactions-list">
      ${payments.map(row).join('')}${toggle}
    </div>
  </div>`;
}

/* Wie togglePlanned(): ohne Neuaufbau, der Knopf behaelt Fokus und Platz. */
function toggleLoanPayments(button) {
  const section = button.closest('.budget-loan-transactions');
  if (!section) return;
  const expanded = !section.classList.contains('is-expanded');
  state.loanPaymentsExpanded = expanded;
  section.classList.toggle('is-expanded', expanded);
  button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  const label = button.querySelector('.budget-planned-toggle__label');
  const count = section.querySelectorAll('.budget-entry--loan').length;
  if (label) label.textContent = plannedToggleLabel(expanded, count);
}

// Richtung (#638): Bei einem aufgenommenen Kredit geht die Rate raus. Vorzeichen,
// Farbe und Kategorie hängen deshalb an loan.direction, nicht mehr fest an „Einnahme".
function isBorrowedLoan(loan) {
  return loan?.direction === 'borrowed';
}

/**
 * Rate als Zeilen-Ansicht: Betrag in DARLEHENSWÄHRUNG, Vorzeichen aus der Richtung.
 *
 * Nur zum Anzeigen. Der gekoppelte Budget-Eintrag steht in Budget-Währung und trägt
 * Felder, die hier nicht vorkommen - Konto, Sichtbarkeit, Belege. Wer dieses Objekt
 * bearbeiten liesse, schriebe den Ratenbetrag als Budget-Betrag zurück und räumte
 * nebenbei jedes Feld ab, das der Nachbau nicht kennt. Das Bearbeiten lädt deshalb
 * den echten Eintrag, siehe openLoanPaymentEntry().
 */
function loanPaymentToEntry(loan, payment) {
  if (!payment.budget_entry_id) return null;
  return {
    id: payment.budget_entry_id,
    // Fallbacks über t() bzw. leer: der frühere hartkodierte englische Titel und
    // die deutsche Kategorie „Geschenke & Transfers" waren in 22 von 23 Sprachen
    // falsch — und die Kategorie ist längst ein Key, kein Anzeigename.
    title: payment.entry_title || t('budget.loanPaymentTitle', { borrower: loan.borrower }),
    // budget_loan_payments.amount ist per CHECK immer positiv (Betrag der Rate);
    // das Vorzeichen trägt der gekoppelte Budget-Eintrag - ohne die Spiegelung
    // stünde eine Ausgabe in der Zeile als Einnahme.
    amount: (isBorrowedLoan(loan) ? -1 : 1) * Number(payment.amount || 0),
    category: payment.entry_category || '',
    subcategory: payment.entry_subcategory || '',
    date: payment.paid_date,
    is_recurring: payment.entry_is_recurring || 0,
    recurrence_parent_id: payment.entry_recurrence_parent_id || null,
  };
}

/**
 * Der Titel einer Ratenzeile im Darlehen-Reiter: der Gegenpartner, oder der
 * Name des Darlehens, wenn der Partner fehlt oder ein zweites Darlehen ihn
 * teilt (zwei Kredite bei derselben Bank waeren sonst wieder ununterscheidbar).
 * @param {{id: number, title?: string, borrower?: string}} loan
 * @param {Array<{id: number, borrower?: string}>} [loans]
 * @returns {string}
 */
function loanRowTitle(loan, loans = state.loans?.loans ?? []) {
  const partner = String(loan?.borrower ?? '').trim();
  if (!partner) return loan?.title ?? '';
  const key = partner.toLocaleLowerCase();
  const shared = loans.some((other) => other.id !== loan.id
    && String(other.borrower ?? '').trim().toLocaleLowerCase() === key);
  return shared ? (loan.title || partner) : partner;
}

function renderLoanPaymentEntry(loan, payment, { more = false } = {}) {
  const entry = loanPaymentToEntry(loan, payment);
  const installment = t('budget.loanInstallmentNumber', {
    number: payment.installment_number,
    total: loan.installment_count,
  });
  // DIE ZEILE NENNT DEN PARTNER, NICHT DIE GATTUNG (R19, Critique 2026-10-16 P2).
  // Der Titel des gekoppelten Eintrags beginnt immer mit dem generierten
  // "Darlehensrueckzahlung: " (server/routes/budget/loans.js) - mobil stand in
  // jeder Zeile "Darlehensrueckzahlu...", 32 Texte gekappt, die Zeilen waren
  // ununterscheidbar. Hier steht der Gegenpartner; teilen sich zwei Darlehen
  // denselben, der Name des Darlehens. Die Meta-Zeile sagt Datum und Rate,
  // das Darlehen steht schon im Titel. Der Eintrag im Hauptbuch behaelt seinen
  // Titel - dort braucht die Zeile die Gattung, hier steht sie im Abschnitt.
  // KEIN HAENGENDER PUNKT (R20, Re-Critique 2026-10-17): schmal brach die
  // Meta-Zeile hinter "01.07.2026 ·" um, und der Trenner hing am Zeilenende.
  // Datum und Rate sind zwei Stuecke einer umbrechenden Flex-Zeile, der Trenner
  // gehoert zur Rate (budget.css `.budget-entry__sep`) und steht links neben
  // ihr; faellt die Rate in die zweite Zeile, liegt er links ausserhalb der
  // Zeile und ist abgeschnitten.
  const meta = `<span class="budget-entry__date">${formatEntryDate(payment.paid_date)}</span><span class="budget-entry__installment"><span class="budget-entry__sep" aria-hidden="true">·</span>${esc(installment)}</span>`;
  const rowTitle = loanRowTitle(loan);
  // Alle Raten tragen denselben Titel - der Name des Loeschknopfs nennt die Rate mit.
  const deleteName = t('budget.deleteLabel', { title: `${rowTitle} · ${installment}` });
  const editName = t('common.editNamed', { name: `${rowTitle} · ${installment}` });
  const borrowed = isBorrowedLoan(loan);
  const flow = borrowed ? 'expenses' : 'income';
  // Rolle `flow` wie in der Einträge-Liste: das Vorzeichen kommt aus dem Zahlformat,
  // nicht aus einem vorangestellten '+' - sonst steht es in RTL-Locales falsch.
  const amountText = amountByRole(
    (borrowed ? -1 : 1) * Number(payment.amount || 0),
    'flow',
    { currency: loan?.currency || state.currency }
  ).text;

  return `
    <div class="list-row budget-entry budget-entry--loan${more ? ' budget-entry--more' : ''}" data-loan-payment-id="${payment.id}" data-loan-id="${loan.id}" ${entry ? `data-entry-id="${entry.id}"` : ''}>
      <div class="budget-entry__indicator budget-entry__indicator--${flow}"${flow === 'expenses' && entry ? entryPaint()(entry.category) : ''}></div>
      <div class="list-row__main">
        <div class="list-row__name budget-entry__title">${esc(rowTitle)}</div>
        <div class="list-row__meta budget-entry__meta">${meta}</div>
      </div>
      <div class="budget-entry__amount budget-entry__amount--${flow}">${amountText}</div>
      ${readOnly() ? '' : `<div class="list-row__actions">
        ${/* EIN MEHR-KNOPF (Entscheidung 2026-10-07): je Tilgungszeile standen
             Stift und Papierkorb. Die Eintraege tragen dieselben data-Attribute
             wie die Knoepfe vorher - wireLoanPaymentActions bindet sie unveraendert. */ ''}
        ${rowMenuHtml({
          id: `loan-payment-menu-${payment.id}`,
          label: t('common.moreActionsNamed', { name: `${rowTitle} · ${installment}` }),
          items: [
            entry ? { action: 'loan-payment-edit', icon: 'pencil', label: t('common.edit'),
              attrs: { 'data-loan-id': loan.id, 'data-payment-id': payment.id, 'data-entry-id': entry.id } } : null,
            { action: 'loan-payment-delete', icon: 'trash-2', label: t('common.delete'), danger: true,
              attrs: { 'data-loan-id': loan.id, 'data-payment-id': payment.id, 'data-entry-id': entry?.id ?? '' } },
          ],
        })}
      </div>`}
    </div>
  `;
}

function renderLoansPage() {
  const loans = state.loans?.loans ?? [];
  if (!loans.length) {
    // Ohne Beschreibung: sie schickte „ueber die +-Schaltflaeche" zu einem
    // Weg, den der Knopf darunter selbst ist (Critique 2026-09-25).
    const ro = readOnly();
    return `<div class="budget-tab-panel page-scrollport budget-tab-panel--loans" data-scroll-port="budget">
      ${emptyStateHTML({
    icon: 'hand-coins',
    title: t('budget.loansEmpty'),
    action: ro ? null : { tone: 'secondary', label: t('budget.newLoan'), icon: 'plus', attrs: { id: 'budget-empty-loan' } },
  })}
    </div>`;
  }

  return `<div class="budget-tab-panel page-scrollport budget-tab-panel--loans" data-scroll-port="budget">
    ${renderLoansDashboard()}
  </div>`;
}

/**
 * Oeffnet den Bericht eines Darlehens - ueber den Titelknopf (Tastatur,
 * Screenreader) und ueber die Kartenflaeche (Zeiger). Bearbeiten und Loeschen
 * stehen allein im Bericht (R14 P8); ohne den Knopf kam die Tastatur nie
 * dorthin (Re-Critique 2026-09-28 R15 A5 P1-1, WCAG 2.1.1).
 * @param {ParentNode} root
 * @param {(loan: object) => void} [open]
 */
function wireLoanCards(root, open = openLoanReport) {
  const openById = (id) => {
    const loan = state.loans?.loans?.find((item) => item.id === parseInt(id, 10));
    if (loan) open(loan);
  };
  root.querySelectorAll('.budget-loan-card__open[data-loan-id]').forEach((btn) => {
    btn.addEventListener('click', () => openById(btn.dataset.loanId));
  });
  root.querySelectorAll('.budget-loan-card[data-loan-id]').forEach((card) => {
    card.addEventListener('click', (event) => {
      // Knoepfe tragen ihre eigene Handlung - der Titelknopf oeffnet schon
      // selbst, "Rate buchen" und der Filter sollen den Bericht nicht mitoeffnen.
      // Das Menue des Mehr-Knopfs haengt im DOM der Karte: ein Tipp auf seine
      // Polsterung ist kein Tipp auf die Karte.
      if (event.target.closest('button, a, .popover-menu')) return;
      openById(card.dataset.loanId);
    });
  });
}

function wireLoansPage() {
  _container.querySelector('[data-action="toggle-loan-payments"]')?.addEventListener('click', (e) => toggleLoanPayments(e.currentTarget));
  _container.querySelector('#budget-empty-loan')?.addEventListener('click', () => openBudgetModal({ mode: 'create', initialType: 'loan' }));
  _container.querySelector('#budget-clear-loan-filter')?.addEventListener('click', () => {
    state.loanFilterId = null;
    renderBody();
  });
  // Geteilte Verhaltensschicht statt eigener Klick-Handler: dieselbe Grammatik
  // wie die Haupt-Tabs, im select-Modus (Einfachauswahl statt Sichtwechsel).
  wireTablist(_container.querySelector('.budget-loans__filters'), {
    activeId: state.loanStatusFilter,
    activeClass: 'is-active',
    mode: 'select',
    onChange: (id) => {
      state.loanStatusFilter = id;
      renderBody();
      refocusSegmented('.budget-loans__filters');
    },
  });
  // Die Statuszeile oeffnet dasselbe Menue wie der Mehr-Knopf. Kein zweites
  // `popovertarget`: das Menue richtet sich am ERSTEN sichtbaren Ausloeser aus
  // (popover-menu.js triggerOf) und haenge sonst immer an der Zeile.
  _container.querySelector('#budget-loan-sort-note')?.addEventListener('click', () => {
    _container.querySelector('#budget-loan-tools-menu')?.showPopover?.();
  });
  _container.querySelector('#budget-loan-tools-menu')?.addEventListener('click', (e) => {
    const item = e.target.closest('[data-loan-sort]');
    if (!item) return;
    state.loanSort = normalizeLoanSort(item.dataset.loanSort);
    try { localStorage.setItem(LOAN_SORT_KEY, state.loanSort); } catch (_) { /* Private-Mode: nur diese Sitzung */ }
    renderBody();
    // Der Eintrag lag im Menue, das mit dem Neuaufbau verschwindet - der Fokus
    // geht an dessen Knopf zurueck statt auf <body>.
    _container.querySelector('.budget-loan-tools')?.focus();
  });
  // renderBody() baut die Leiste bei jedem Wechsel neu: der Schluessel laesst
  // die neue Kapsel von der Stelle der alten gleiten.
  const loanFilters = _container.querySelector('.budget-loans__filters');
  if (loanFilters) attachSegmentIndicator(loanFilters, { key: 'budget-loan-filter' });
  wireLoanCards(_container);
  _container.querySelectorAll('[data-action="loan-pay"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await markLoanPayment(parseInt(btn.dataset.id, 10));
    });
  });
  _container.querySelectorAll('[data-action="loan-filter"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.id, 10);
      state.loanFilterId = state.loanFilterId === id ? null : id;
      renderBody();
    });
  });
  _container.querySelectorAll('[data-action="loan-payment-edit"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openLoanPaymentEntry(parseInt(btn.dataset.loanId, 10), parseInt(btn.dataset.paymentId, 10));
    });
  });
  _container.querySelectorAll('[data-action="loan-payment-delete"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await deleteLoanPayment(parseInt(btn.dataset.loanId, 10), parseInt(btn.dataset.paymentId, 10));
    });
  });
}

/**
 * Öffnet den Bearbeiten-Dialog einer Rate mit dem ECHTEN Budget-Eintrag.
 *
 * Der Drilldown liefert dieselbe Zeile, die auch die Eintragsliste bearbeitet: Betrag
 * in Budget-Währung, Konto, Sichtbarkeit, Belege, Darlehens-Kopplung. Aus der Rate ein
 * Eintragsobjekt zu bauen hiesse, denselben Datensatz ein zweites Mal und unvollständig
 * zu führen, und jedes dabei fehlende Feld wird beim Speichern stillschweigend geleert.
 */
async function openLoanPaymentEntry(loanId, paymentId) {
  if (readOnly()) return;
  try {
    const res = await api.get(`/budget?loan_id=${loanId}`);
    const entry = (res.data ?? []).find((e) => e.loan_payment_id === paymentId);
    if (!entry) {
      window.yuvomi?.showToast(t('common.unknownError'), 'danger');
      return;
    }
    openBudgetModal({ mode: 'edit', entry });
  } catch (err) {
    showBudgetError(err);
  }
}

function openLoanReport(loan) {
  const payments = (loan.payments ?? []).slice()
    .sort((a, b) => new Date(b.paid_date) - new Date(a.paid_date) || b.installment_number - a.installment_number);
  // Verzinste Darlehen trennen Restschuld (offenes Kapital, die Zahl der Bank) und
  // Restzahlungssumme (inklusive der Zinsen, die noch anfallen). Zinsfreie Darlehen
  // kennen den Unterschied nicht und behalten die bisherigen vier Kennzahlen.
  const interest = loan.interest;
  const cells = interest
    ? [
      [t('budget.loanPrincipalAmount'), formatLoanAmount(interest.principal, loan)],
      [t('budget.loanRemainingPrincipal'), formatLoanAmount(loan.remaining_principal, loan)],
      [t('budget.loanStillToPay'), formatLoanAmount(loan.remaining_amount, loan)],
      [t('budget.loanPaidAmount'), formatLoanAmount(loan.paid_amount, loan)],
      /* ZWEI ZAHLEN, NICHT EINE (#964). Links steht, was der Kontostand hergibt -
       * wer sondertilgt, sieht sie sinken. In Klammern die Planzahl, damit der
       * Vertragsblick nicht still verschwindet: die Bank schickt weiter dieselbe
       * Rate, und die uebrigen Kennzahlen daneben (Monatsrate, Gesamtzins)
       * beschreiben ausdruecklich den Vertrag. Wo die Prognose nicht zu rechnen
       * ist - Rate deckt den Zins nicht, Laufzeit ueber der Grenze - bleibt es
       * bei der Planzahl allein. */
      [t('budget.loanRemainingInstallments'),
        (loan.remaining_installments_forecast != null
          && loan.remaining_installments_forecast !== loan.remaining_installments)
          ? t('budget.loanRemainingInstallmentsForecast', {
            forecast: loan.remaining_installments_forecast,
            plan: loan.remaining_installments,
          })
          : String(loan.remaining_installments)],
    ]
    : [
      [t('budget.loanAmountLabel'), formatLoanAmount(loan.total_amount, loan)],
      [t('budget.loanRemainingAmount'), formatLoanAmount(loan.remaining_amount, loan)],
      [t('budget.loanPaidAmount'), formatLoanAmount(loan.paid_amount, loan)],
      [t('budget.loanRemainingInstallments'), String(loan.remaining_installments)],
    ];
  const content = `
    <div class="loan-report">
      <div class="loan-report__hero">
        <div>
          <div class="loan-report__borrower">${esc(loan.borrower)}</div>
          <div class="loan-report__title">${esc(loan.title)}</div>
        </div>
        <span class="loan-report__status loan-report__status--${loan.status}">
          ${loan.status === 'paid' ? t('budget.loanStatusPaid') : t('budget.loanStatusActive')}
        </span>
      </div>
      <div class="loan-report__grid">
        ${cells.map(([label, value]) => `<div><span>${esc(label)}</span><strong>${value}</strong></div>`).join('')}
      </div>
      ${loanReportDetails(loan)}
      ${loan.is_foreign_currency ? `<p class="form-hint budget-loan-hint">${t('budget.loanRateInfo', {
        currency: esc(loan.currency),
        rate: getNumberFormat({ maximumFractionDigits: 6 }).format(Number(loan.exchange_rate || 1)),
        base: esc(state.currency),
        amount: formatAmount(Number(interest ? loan.remaining_principal : loan.remaining_amount) * Number(loan.exchange_rate || 1)),
      })}</p>` : ''}
      <div class="loan-report__section-title">${t('budget.loanTransactions')}</div>
      ${payments.length ? `
        <div class="loan-report__transactions">
          ${payments.map((payment) => `
            <div class="budget-loan-transaction">
              <div>
                <strong>${t('budget.loanInstallmentNumber', { number: payment.installment_number, total: loan.installment_count })}</strong>
                <span>${formatEntryDate(payment.paid_date)}</span>
              </div>
              <div>
                <strong>${formatLoanAmount(payment.amount, loan)}</strong>
              </div>
            </div>
          `).join('')}
        </div>
      ` : `<div class="budget-loans__empty">${t('budget.loanNoTransactions')}</div>`}
    </div>
    ${readOnly() ? `<div class="modal-panel__footer modal-panel__footer--plain">
      <div></div>
      <button class="btn btn--primary" id="loan-report-close">${t('common.close')}</button>
    </div>` : `<div class="modal-panel__footer">
      <button type="button" class="btn btn--danger-outline" id="loan-report-delete"
              aria-label="${esc(t('common.deleteNamed', { name: loan.title }))}">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${esc(t('common.delete'))}
      </button>
      <button type="button" class="btn btn--secondary" id="loan-report-close">${t('common.close')}</button>
      <button type="button" class="btn btn--primary" id="loan-report-edit">${esc(t('common.edit'))}</button>
    </div>`}`;

  openSharedModal({
    title: t('budget.loanReportTitle'),
    content,
    size: 'md',
    onSave(panel) {
      panel.querySelector('#loan-report-close')?.addEventListener('click', closeModal);
      // EINE ZEILENBEDIENUNG (R14 P8): Bearbeiten und Loeschen wohnen hier,
      // nicht mehr an der Karte. Bearbeiten ersetzt das Blatt; Loeschen fragt
      // wie bisher (deleteLoan) und schliesst den Bericht vorher.
      panel.querySelector('#loan-report-edit')?.addEventListener('click', () => {
        closeModal({ force: true });
        openLoanModal(loan);
      });
      panel.querySelector('#loan-report-delete')?.addEventListener('click', async () => {
        closeModal({ force: true });
        await deleteLoan(loan.id);
        refocusAfterRender();
      });
    },
  });
}

/**
 * Die Angaben des Darlehens-Dialogs, die weder die Karte noch der Bericht
 * sonst trug (#1265 P7): Konto, erster Faelligkeitsmonat, Faelligkeitstag
 * (#1631), Zinsmodell samt Anfangstilgung und Notizen. Der Bericht IST die Leseansicht eines Darlehens -
 * die Karte oeffnet ihn fuer jeden, und bei `budget: read` ist er der einzige
 * Weg zu diesen Werten. Leere Angaben fallen weg: die Antwort folgt dem
 * Datensatz. Jeder Wert geht durch esc() - Konto und Notiz sind Eingaben.
 */
function loanReportDetails(loan) {
  const it = loan.interest;
  const rows = [
    [t('budget.loanAccountLabel'), accountName(loan.account_id), false],
    [t('budget.loanDetailStartMonthLabel'), loan.start_month ? formatMonthLabel(loan.start_month) : '', false],
    [t('budget.loanDueDayLabel'), loan.due_day != null ? getNumberFormat().format(Number(loan.due_day)) : '', false],
    [t('budget.loanInitialRepaymentLabel'), it?.initial_repayment_rate != null
      ? getNumberFormat({ maximumFractionDigits: 2 }).format(Number(it.initial_repayment_rate)) : '', false],
    [t('budget.loanInterestModeLabel'), it ? loanInterestMeta(it, loan) : '', true],
    [t('budget.loanNotesLabel'), loan.notes || '', true],
  ].filter(([, value]) => value);
  if (!rows.length) return '';
  return `<div class="loan-report__grid loan-report__grid--details">
        ${rows.map(([label, value, wide]) => `<div${wide ? ' class="loan-report__cell--wide"' : ''}><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`).join('')}
      </div>`;
}

// Rate in Landes-Locale mit Prozentzeichen (z. B. „2,5 %"). Nicht-brechendes
// Leerzeichen, damit Wert und Zeichen nicht umbrechen.
function formatRate(r) {
  return `${getNumberFormat({ maximumFractionDigits: 2 }).format(Number(r))} %`;
}

// Zins-Infozeile der Loan-Card (#569): Monatsrate + Zinsphasen. '' bei zinsfreien
// Darlehen, sodass die Karte unverändert bleibt.
function loanInterestMeta(it, loan) {
  const monthly = t('budget.loanMonthlyRate', { amount: formatLoanAmount(it.monthly_payment, loan) });
  // Variable Phase nur zeigen, wenn das Darlehen die Zinsbindung überhaupt erreicht;
  // ist es vorher getilgt, verhält es sich wie ein Festzinsdarlehen (#569).
  const hasVariablePhase = it.mode === 'fixed_then_variable' && it.remaining_after_binding > 0;
  let phase;
  if (hasVariablePhase) {
    phase = t('budget.loanRateFixedThenVariable', {
      fixed: formatRate(it.fixed_rate),
      until: it.binding_end_month ? formatMonthLabel(it.binding_end_month) : '',
      variable: formatRate(it.followup_rate),
    });
  } else if (it.mode === 'variable') {
    // Ohne Zinsbindung darf die Karte keinen festen Zins behaupten (#569-Nachtrag).
    phase = t('budget.loanRateVariable', { rate: formatRate(it.fixed_rate) });
  } else {
    phase = t('budget.loanRateFixed', { rate: formatRate(it.fixed_rate) });
  }
  return `${monthly} · ${phase}`;
}

/**
 * Wann die naechste Rate faellig ist (#1631): das volle Datum, wenn das
 * Darlehen einen Faelligkeitstag hat (der Server liefert `next_due_date`, schon
 * auf den letzten Tag kuerzerer Monate geklemmt), sonst wie bisher der Monat.
 * Ein getilgtes Darlehen hat keine naechste Rate.
 *
 * Der Faelligkeitstag entscheidet, nicht das Datum (#1741): ohne Tag nennt der
 * Server fuer eine ueberfaellige Rate den Ersten ihres Monats. Das ist das
 * Datum, auf das gebucht wird, keine Faelligkeit - die Karte bleibt beim Monat.
 */
function loanNextDueLabel(loan) {
  if (loan.due_day != null && loan.next_due_date) return dateText(loan.next_due_date);
  return loan.next_due_month ? formatMonthLabel(loan.next_due_month) : t('budget.loanPaidStatus');
}

/**
 * Das Datum, auf das "Als bezahlt markieren" die naechste Rate bucht (#1631).
 *
 * Mit Faelligkeitstag der Tag IM MONAT, IN DEM DIE RATE FAELLIG IST - egal, ob
 * frueh oder spaet getippt wird: am 2. November fuer den 27. Oktober landet die
 * Buchung im Oktober. Ohne Faelligkeitstag der Erste des Faelligkeitsmonats,
 * wenn dieser schon vorbei ist (#1741: eine nachgetragene Rate von 2022 gehoert
 * nicht in den Monat des Tippens); fuer die Rate des laufenden Monats liefert
 * der Server kein Datum, und es bleibt bei heute - dem Tag des Haushalts
 * (`todayKey()`), nicht dem des Geraets. Der Server rechnet das Datum, auch die
 * Frage "ist der Monat vorbei", die Seite reicht es nur durch.
 *
 * @returns {string} YYYY-MM-DD
 */
function loanPaymentDate(loan) {
  return loan.next_due_date || todayKey();
}

function renderLoanCard(loan) {
  const paidPct = Math.min(100, Math.round((loan.paid_amount / loan.total_amount) * 100));
  const nextDue = loanNextDueLabel(loan);
  // is_settled statt der Raten-Zaehlung: ein frueh volltilgtes Zins-Darlehen hat
  // noch ungebuchte Plan-Raten, aber nichts mehr zu bezahlen (#954). Der Server
  // wiese die Buchung ohnehin mit 409 ab - der Knopf soll das nicht erst anbieten.
  const payDisabled = loan.is_settled ? 'disabled' : '';
  // Führende Zahl ist bei verzinsten Darlehen die Restschuld, nicht die Summe der
  // Restraten: Letztere enthält die Zinsen der Restlaufzeit und weicht deshalb von
  // dem ab, was die Bank als offenen Betrag meldet. Bezugsgröße darunter ist dann
  // die Kreditsumme statt der Gesamtrückzahlung, damit Zähler und Nenner
  // zusammenpassen. Die Restzahlungssumme steht weiterhin im Report-Dialog.
  const interest = loan.interest;
  const leadAmount = interest ? loan.remaining_principal : loan.remaining_amount;
  const leadTotal = interest ? interest.principal : loan.total_amount;

  return `
    <article class="budget-loan-card" data-loan-id="${loan.id}">
      <div class="budget-loan-card__main">
        <div class="budget-loan-card__title-row">
          ${/* Der Titel IST der Weg in den Bericht (Muster budget-account__main):
              * ein echter Knopf, damit Tastatur und Screenreader ihn erreichen.
              * EIN OEFFNEN-WEG (Critique 2026-10-16, D6): Titel und Karte
              * oeffnen; der Chevron ist weg (er heisst "navigiert", hier geht
              * ein Blatt auf), der Trichter steht als Eintrag im Mehr-Knopf -
              * ein Umschalter mit Haken, der Zustand bleibt ansagbar. */ ''}
          <button type="button" class="budget-loan-card__open" data-loan-id="${loan.id}" aria-haspopup="dialog">
            <span class="budget-loan-card__title">${esc(loan.title)}</span>
          </button>
        </div>
        <div class="budget-loan-card__meta">${t(isBorrowedLoan(loan)
          ? 'budget.loanDirectionBorrowedBadge'
          : 'budget.loanDirectionLentBadge')} · ${esc(loan.borrower)} · ${t('budget.loanInstallmentMeta', {
          paid: loan.paid_installments,
          total: loan.installment_count,
        })}</div>
        ${loan.interest ? `<div class="budget-loan-card__meta budget-loan-card__interest">${esc(loanInterestMeta(loan.interest, loan))}</div>` : ''}
      </div>
      <div class="budget-loan-card__amounts">
        ${/* DIE ZAHL ZUERST, DAS ETIKETT IN DER BEZUGSZEILE (R22, D9). Als
             Versal-Eyebrow ueber dem Betrag stand "RESTSCHULD" direkt neben der
             Kennzahl "Restschuld" der Seitenleiste - dasselbe Wort zweimal
             uebereinander, und die Karte begann mit einem Etikett statt mit
             ihrer Zahl. Gesagt werden muss es weiter (Restschuld ist nicht die
             Summe der Restraten), jetzt leise vor der Bezugsgroesse. */ ''}
        <strong>${formatLoanAmount(leadAmount, loan)}</strong>
        <span>${interest ? `<span class="budget-loan-card__amount-label">${t(isBorrowedLoan(loan) ? 'budget.loanRemainingPrincipal' : 'budget.loanOwedToYou')}</span> · ` : ''}${t('budget.loanRemainingOf', { total: formatLoanAmount(leadTotal, loan) })}</span>
        ${loan.is_foreign_currency
          ? `<span class="budget-loan-card__converted">${loanBudgetEquivalent(leadAmount, loan)}</span>`
          : ''}
      </div>
      <div class="budget-loan-card__progress" role="progressbar"
           aria-valuenow="${paidPct}" aria-valuemin="0" aria-valuemax="100"
           aria-label="${t('budget.loanProgressLabel')}">
        <span data-bar-key="loan:${loan.id}" style="--bar-scale:${paidPct / 100}"></span>
      </div>
      <div class="budget-loan-card__footer">
        ${/* EINE DATUMSZEILE (Critique R24 G4-Budget-P3-7): "Naechste" und
            * "Ende voraussichtlich" standen als zwei Zeilen neben der
            * Endzone. Jetzt ein Satz; der Monat der letzten Rate (#1706)
            * faellt weg, wenn ihn der Server nicht kennt. */ ''}
        <div class="budget-loan-card__dates">
          <span>${t('budget.loanNextDue', { month: nextDue })}${loan.projected_end_month ? `<span class="budget-loan-card__end"> · ${t('budget.loanProjectedEnd', { month: formatMonthLabel(loan.projected_end_month) })}</span>` : ''}</span>
        </div>
        ${/* Bei `budget: read` gehen alle drei: Bearbeiten, Loeschen und das
            * Buchen einer Rate schreiben. Faelligkeit, Fortschritt und der
            * Bericht hinter der Karte bleiben - sie sind die Auskunft. */ ''}
        ${/* EINE ZEILENBEDIENUNG (R14 P8): Bearbeiten und Loeschen stehen im
            * Bericht, den die Karte oeffnet (openLoanReport) - an der Karte
            * bleibt nur „Rate buchen". */ ''}
        ${/* DIE ENDZONE DER KARTE IST DIE DER ZEILE (R23, Critique G4 "fuenf
            * Endzonen"): [eine Handlung][Mehr], unten rechts. Der Mehr-Knopf
            * stand zwischen Titel und Betrag, mitten in der Karte - an keiner
            * Kante, an der eine Zeile, ein Konto oder ein Abo ihn fuehrt. */ ''}
        <div class="budget-loan-card__endzone">
        ${readOnly() ? '' : `<div class="budget-loan-card__actions">
          ${/* Sekundaer, nicht primaer (Critique 2026-09-25): drei Darlehen
              * zeigten drei violette Primaerknoepfe nebeneinander, und keiner
              * war der Weg der Seite. Der steht im Kopf („+ Darlehen"). */ ''}
          <button class="btn btn--secondary btn--sm" data-action="loan-pay" data-id="${loan.id}" ${payDisabled}>
            ${t(isBorrowedLoan(loan) ? 'budget.loanBookInstallment' : 'budget.loanReceiveRepayment')}
          </button>
        </div>`}
          ${rowMenuHtml({
    id: `budget-loan-menu-${loan.id}`,
    label: t('common.moreActionsNamed', { name: loan.title }),
    className: 'budget-loan-card__more',
    items: [
      { action: 'loan-filter', id: loan.id, icon: 'filter', label: t('budget.filterLoanTransactions'),
        checked: state.loanFilterId === loan.id },
    ],
  })}
        </div>
      </div>
    </article>
  `;
}

/**
 * Rendert eine Trend-Zeile im Vergleich zum Vormonat (Critique 2026-08-10, P0):
 * PFEIL und Vorzeichen zeigen die Richtung der Zahl auf der Karte. Die Karten
 * zeigen Beträge („die Richtung steht im Label"), also rechnet auch das Delta
 * im Betragsraum - vorher lief es über die signierte Rohsumme, und „-954 €
 * ggü. Jul" unter „Ausgaben 3.000 €" behauptete weniger Ausgaben, wo 954 €
 * mehr ausgegeben wurden.
 *
 * KEINE VALENZFARBE (Critique R21, D8). Bis dahin faerbte `betterWhen` das
 * Delta: mehr Ausgaben rot, weniger gruen. Eine Veraenderung ist aber keine
 * Warnung - gestiegene Ausgaben bei 25 von 80 € Plan lasen sich als Alarm,
 * und ein echter (ueberschrittener Plan, Konto im Minus) hob sich nicht mehr
 * ab. Die Zeile steht in der Sekundaerfarbe; Vorzeichen und Pfeil sagen die
 * Richtung (DESIGN.md „Rot ist eine Warnung").
 * @param {number} current   Aktueller Wert (im Anzeigeraum der Karte)
 * @param {number} prev      Vormonatswert (im selben Raum)
 * @param {string} prevLabel Kurzname des Vormonats (z.B. "Mär")
 */
function renderTrend(current, prev, prevLabel) {
  // Auf die Waehrung gerundet (Critique R19, roundToCurrency): die feste
  // Schwelle 0,005 kannte nur Waehrungen mit zwei Nachkommastellen.
  // Der Vergleich steht in derselben Waehrung wie die Karte darueber (#2302).
  const delta = roundToCurrency(current - prev, viewCurrency());
  if (delta === 0) {
    return trendMarkup({
      delta: 0, text: esc(t('budget.trendNeutral', { month: prevLabel })), icon: false,
    });
  }
  // Rolle `flow`: eine Veränderung gegenüber dem Vormonat trägt immer ein
  // Vorzeichen, aus demselben Zahlformat wie die Buchungen selbst. Den Pfeil
  // setzt utils/metric-card.js; ohne `betterWhen` bleibt die Farbe neutral.
  const deltaText = amountByRole(delta, 'flow', { currency: viewCurrency() }).text;
  return trendMarkup({
    delta,
    text: esc(t('budget.trendDelta', { amount: deltaText, month: prevLabel })),
  });
}

// Ein Datum ausserhalb der Monatsliste (Darlehensraten, Faelligkeit): Jahr nur
// ausserhalb des laufenden (R23, D11) - "19.10." stand neben "25.10.2026".
function formatEntryDate(dateStr) {
  return dateText(dateStr);
}

// --------------------------------------------------------
// Modal
// --------------------------------------------------------

function openCategoryManager() {
  if (readOnly()) return;
  // Die Auffrischung haengt am Ereignis, nicht am Schliessen: beim Loeschen
  // raeumt `confirmOverModal` das Modal darunter ab, bevor `api.delete` laeuft
  // (siehe `_notifyChanged` in components/category-manager.js).
  const onChanged = async () => {
    await loadBudgetMeta();
    // `renderBody()` baut `#budget-body` neu auf - und darin liegt der Knopf,
    // der diesen Manager geoeffnet hat. Das Nachziehen macht die geteilte
    // Schicht: `refocusAfterRender()` findet ihn ueber seine id wieder. Der
    // frueher hier stehende `hadFocus`-Griff ist damit weg - eine Regel an
    // einer Stelle statt einer Kopie je Seite.
    renderBody();
    refocusAfterRender();
  };
  openSharedModal({
    title: t('budget.manageCategories'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    size: 'lg',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/budget/categories',
        groups: [
          { key: 'expense', labelKey: 'budget.expenses', addLabelKey: 'budget.addCategory', subcategories: true },
          { key: 'income',  labelKey: 'budget.income',   addLabelKey: 'budget.addCategory', subcategories: true },
        ],
        supportsSubcategories: true,
        // Die Route uebersetzt die eingebauten Kategorien selbst und braucht
        // dafuer die Sprache dieser Oberflaeche (#1859).
        localizedLabels: true,
        labelResolver: (item) => item.label ?? budgetCategoryLabel(item.key, item.name, t),
        titleKey: 'budget.manageCategories',
        hintKey: 'category.manageHint',
        // Einziger Aufrufer mit Unterkategorien, und der Server weist benutzte
        // Kategorien mit 409 ab.
        deleteDetailKey: 'budget.categoryDeleteConfirmDetail',
        subDeleteDetailKey: 'budget.subcategoryDeleteConfirmDetail',
        // Eine Kategorie, die jemand anderes schon geloescht hat, ist ein
        // Erfolg (#1909); eine verschwundene Unterkategorie meldet ihr Satz.
        alreadyDeletedReason: 'budget_category_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}

/**
 * Der Zustaendigen-Picker einer Buchung (#1057), als eigene Funktion, damit
 * sich pruefen laesst, wann er erscheint und wen er anbietet.
 */
function responsiblePickerHtml({ members, entry, isEdit }) {
  // Gezaehlt wird die ERGAENZTE Liste: nennt eine Buchung schon Personal oder
  // einen Gast, gibt es auch mit einem Mitglied etwas zu sehen und zu entfernen.
  const people = withChosenPeople(members, isEdit ? entry.responsible_users : []);
  return people.length > 1 ? `<div class="form-group js-entry-field">
      ${renderUserMultiSelect(people, isEdit ? (entry.responsible_users ?? []).map((u) => u.id) : [], 'bm-responsible', 'budget.responsibleLabel')}
      <p class="form-hint">${esc(t('budget.responsibleHint'))}</p>
      ${/* Der Weg von der Zuschreibung zur Forderung (#1057) - und er ist
          * ausdruecklich ein Weg und keine Verschmelzung: hier entsteht nichts,
          * dort bestaetigt die Person, was entsteht. Nur beim Bearbeiten, weil
          * eine noch nicht gespeicherte Buchung nichts zu uebergeben hat. */ ''}
      ${isEdit && (entry.responsible_users ?? []).length ? `
      <button type="button" class="btn btn--secondary btn--sm" id="bm-to-split">
        <i data-lucide="arrow-right-left" class="icon-sm" aria-hidden="true"></i>${esc(t('budget.handoverToSplit'))}
      </button>` : ''}
    </div>` : '';
}

/**
 * Der Name auf dem Zustaendigen-Filterchip. Den Filter setzt ein Klick auf den
 * Avatar-Stapel einer Buchung - der kann auch Hauspersonal oder einen Gast
 * nennen, den die Mitgliederliste nicht kennt (#1207). Dann traegt der Chip
 * den Namen aus der Buchung selbst statt eines leeren Etiketts.
 */
function responsibleFilterName(id, { members = [], entries = [] } = {}) {
  const same = (person) => Number(person?.id) === Number(id);
  return members.find(same)?.display_name
    ?? entries.flatMap((entry) => entry.responsible_users ?? []).find(same)?.display_name
    ?? '';
}

/**
 * Setzt den Zustaendigen-Filter - oder hebt ihn auf, wenn dieselbe Person
 * erneut gewaehlt wird. Der Name wird beim Setzen gemerkt: der Filter bleibt
 * ueber einen Monatswechsel aktiv, und nennt im neuen Monat keine Buchung mehr
 * Hauspersonal oder einen Gast, kennt ihn sonst niemand mehr - der Chip waere
 * leer, die Liste gefiltert (#1207).
 */
function toggleResponsibleFilter(target, id) {
  target.responsibleFilterId = target.responsibleFilterId === id ? null : id;
  target.responsibleFilterCachedName = target.responsibleFilterId == null
    ? ''
    : responsibleFilterName(target.responsibleFilterId, target);
}

/** Die Beschriftung des aktiven Zustaendigen-Filterchips. */
function responsibleFilterLabel(source) {
  return responsibleFilterName(source.responsibleFilterId, source) || source.responsibleFilterCachedName || '';
}

/**
 * Die Zeilen der Leseansicht einer Buchung (#1265 P7) - alles, was der
 * Bearbeiten-Dialog zeigt, als Text. Eine reine Funktion, damit sich messen
 * laesst, WAS ein Nur-lesen-Mitglied zu sehen bekommt.
 *
 * Der Betrag steht wie im Dialog: bei einer virtuellen Serie der eingegebene
 * Periodenbetrag, nicht der Monatsanteil der Zeile. Zeilen ohne Wert (keine
 * Unterkategorie, kein Konto, keine Wiederholung) faellt `detailRowEl` selbst
 * weg - die Antwort folgt dem Datensatz. Die Belege gehoeren dem
 * Dokumente-Modul und fragen dessen Recht (`attachmentLinksNode`).
 */
function entryReadSections(entry) {
  const amount = entry.recurrence_virtual && entry.recurrence_full_amount != null
    ? Math.sign(entry.amount || -1) * Math.abs(entry.recurrence_full_amount)
    : entry.amount;
  const interval = entry.recurrence_interval || 'monthly';
  const count = Math.min(99, Math.max(1, Number(entry.recurrence_interval_count) || 1));
  const every = count === 1
    ? t(`budget.interval${interval.charAt(0).toUpperCase()}${interval.slice(1)}`)
    : `${t('rrule.labelEvery')} ${count} ${intervalUnitLabel(interval, count)}`;
  const recurrence = entry.is_recurring
    ? [every, entry.recurrence_virtual ? t('budget.virtualBudgetLabel') : '',
      entry.recurrence_confirm ? t('budget.confirmFirstLabel') : ''].filter(Boolean).join(' · ')
    : '';
  return [
    { icon: 'banknote', label: t('budget.amountLabel'), value: amountByRole(amount, 'flow').text },
    { icon: 'calendar', label: t('budget.detailDateLabel'), value: entry.date ? dateText(entry.date, { weekday: true }) : '' },
    { icon: 'tag', label: t('budget.categoryLabel'), value: entry.category ? categoryLabel(entry.category) : '' },
    { icon: 'tags', label: t('budget.subcategoryLabel'), value: entry.subcategory ? subcategoryLabel(entry.subcategory) : '' },
    { icon: 'wallet', label: t('budget.accountLabel'), value: accountName(entry.account_id) },
    {
      icon: entry.visibility === 'private' ? 'lock' : 'eye',
      label: t('budget.visibilityLabel'),
      value: state.budgetMode === 'personal' && entry.visibility ? t(`budget.visibility_${entry.visibility}`) : '',
    },
    {
      icon: (entry.responsible_users?.length ?? 0) > 1 ? 'users' : 'user',
      label: t('budget.responsibleLabel'),
      value: (entry.responsible_users ?? []).map((u) => u.display_name).filter(Boolean).join(', '),
    },
    { icon: 'repeat', label: t('budget.recurringLabel'), value: recurrence },
    { icon: 'receipt', label: t('budget.receiptsLabel'), node: attachmentLinksNode(entry.attachments) },
  ];
}

/**
 * Die Buchung als LESEBLATT (R24, E1; Critique G4-Budget-P2-4).
 *
 * Bei `budget: read` (#1265 P7) die reine Leseansicht ohne `actions` - weder
 * „Bearbeiten" noch eine Fusszeile, kein gesperrter Knopf. Seit R24 oeffnet
 * auch der Zeilen-Tipp mit Schreibrecht zuerst dieses Blatt: wer eine Buchung
 * antippt, will sie meist ansehen (Betrag, Kategorie, Konto, Beleg, Serie);
 * Bearbeiten ist darin der EINE Primaerknopf (withPrimaryEdit), dieselbe
 * Antwort wie Inventar, Notiz, Termin und Mahlzeit.
 */
function openEntryReadView(entry, { editable = false } = {}) {
  const actions = editable ? withPrimaryEdit([], {
    id: 'budget-read-edit',
    label: t('common.edit'),
    onClick: async ({ close } = {}) => {
      await (close ?? closeDetailView)({ force: true });
      openBudgetModal({ mode: 'edit', entry });
    },
  }) : [];
  return openDetailView({
    title: entry.details_hidden ? t('budget.maskedEntryTitle') : entry.title,
    key: `budget-entry:${entry.id}`,
    size: 'sm',
    sections: entryReadSections(entry),
    actions,
  });
}

/**
 * Hinweis unter "Erst nach Bestaetigung buchen" (#2534): an einer Serie wartet
 * jede erzeugte Buchung, an einer Einzelbuchung (oder einem einzelnen
 * Vorkommen) nur diese.
 * @param {boolean} recurring
 */
function confirmFirstHint(recurring) {
  return t(recurring ? 'budget.confirmFirstHint' : 'budget.confirmFirstHintSingle');
}

/**
 * Vorbelegtes Datum eines neuen Eintrags. `period` ist der Zeitraum, den der
 * Aufrufer gerade ZEIGT (die Statistik: Woche, Monat oder Jahr an
 * `state.reportAnchor`); fehlt er, gilt der Monat der Buchungsliste. Die
 * Statistik blaettert ohne `state.month` zu bewegen - ohne den Zeitraum
 * landete ein Eintrag aus dem leeren Maerz im laufenden Monat (#1775).
 */
function newEntryDefaultDate(period, month, today) {
  const { from, to } = period?.from ? period : monthPeriodKeys(month);
  return defaultDateInPeriod(from, to, today);
}

function openBudgetModal({ mode, entry = null, initialType = '', period = null }) {
  // DIE DRITTE LINIE, wie an jedem Einstieg in einen Schreibweg dieser Seite:
  // ein Aufruf, der gar nicht ueber einen Knopf kommt (FAB, Leerzustand, eine
  // Darlehensrate, ein Aufrufer von morgen), endet hier. An diesem Dialog
  // schreibt jedes Feld - es gibt keine Teilmenge, die bei `read` bliebe.
  // Eine BESTEHENDE Buchung geht deshalb als Leseansicht auf (P1-Muster),
  // der Anlegeweg entfaellt ganz.
  if (readOnly()) {
    if (mode === 'edit' && entry) openEntryReadView(entry);
    return;
  }
  if (entry?.transfer_entry_id) { openBudgetTransfer(entry); return; }
  const isEdit = mode === 'edit';
  const today  = todayKey();
  // Ein neuer Eintrag gehört in den Monat, den der Nutzer gerade ansieht. Sonst
  // legt „+" beim Blättern in den März stillschweigend einen Juli-Eintrag an,
  // der sofort aus der Liste verschwindet. Im laufenden Monat bleibt es heute.
  // Dieselbe Regel trägt der Kalender über seine vier Ansichten; sie steht
  // deshalb in utils/date.js und nicht zweimal hier und dort.
  const defaultDate = newEntryDefaultDate(period, state.month, today);

  const isExpense  = isEdit ? entry.amount < 0 : true;
  // Rate eines Darlehens (#638/#859): Ob sie Einnahme oder Ausgabe ist, entscheidet
  // die Richtung des Darlehens, nicht dieser Dialog. Der Umschalter bleibt sichtbar,
  // damit die Zuordnung ablesbar ist, nimmt hier aber keine Eingabe entgegen - der
  // Server bucht ohnehin nach der Richtung und würde eine Umkehr still zurückdrehen.
  const isLoanPayment = isEdit && (entry.loan_payment_id != null || entry.loan_id != null);
  const canTransfer = (state.accounts ?? []).filter(account => !account.archived).length >= 2;
  const initialTypeId = !isEdit && (initialType === 'loan' || initialType === 'transfer' && canTransfer) ? initialType : (isExpense ? 'expense' : 'income');
  // Bei virtuellen Serien hält amount nur den Monatsanteil; im Formular den eingegebenen Periodenbetrag zeigen.
  const editAmount = isEdit && entry.recurrence_virtual && entry.recurrence_full_amount != null
    ? entry.recurrence_full_amount
    : (isEdit ? entry.amount : 0);
  // Den gespeicherten Betrag unverändert zeigen. Ein toFixed() auf die
  // Nachkommastellen der Währung schrieb hier einen Finanzwert still um: ein
  // in EUR erfasstes 12,50 wurde unter JPY zu "13", und das nächste Speichern
  // hätte den Betrag dauerhaft auf den gerundeten Wert gesetzt. amountToInput
  // (in amountInputAttrs) fuellt nur mit Nullen auf ("200" -> "200,00") und
  // rundet nie; einen Bestandswert neben dem Raster laesst das Speichern
  // unangetastet durch (amountFieldError mit `original`).
  const absAmount  = isEdit ? String(Math.abs(editAmount)) : '';
  // Der Betrag steht in der Waehrung des gewaehlten Kontos (#2302); die
  // Einheit am Feld wechselt mit der Kontowahl (bindEntryAccountCurrency).
  const entryCurrency = accountCurrency(isEdit ? entry.account_id : null);
  const curInterval = isEdit && entry.recurrence_interval ? entry.recurrence_interval : 'monthly';
  // „Alle N" (#636). Bestandsserien tragen 1, solange niemand etwas anderes wählt.
  const curCount = Math.min(MAX_INTERVAL_COUNT, Math.max(1, Number(isEdit && entry.recurrence_interval_count) || 1));

  // KEINE VORBELEGTE KATEGORIE (Re-Critique 2026-09-27, A5 P2-4). Die erste
  // Kategorie stand vorgewaehlt - "Wohnen / Zuhause" mit "Miete / Kreditrate":
  // wer nur Betrag und "REWE" tippte, buchte still Miete. Neu steht die Auswahl
  // auf einem leeren Platzhalter, und Speichern verlangt eine Wahl. Beim
  // Bearbeiten bleibt die Kategorie des Bestands gewaehlt.
  const initialCats = isExpense ? expenseCategories() : incomeCategories();
  // Eine Bestandskategorie, die es nicht mehr gibt, faellt ebenfalls auf den
  // Platzhalter - sonst waehlte der Browser still die erste Option.
  const initialCategory = isEdit && initialCats.some((c) => c.key === entry.category) ? entry.category : '';
  const catOpts     = categoryPlaceholderOption(!initialCategory) + initialCats.map((c) =>
    `<option value="${esc(c.key)}" ${initialCategory === c.key ? 'selected' : ''}>${esc(categoryLabel(c))}</option>`
  ).join('');
  const initialSub = subcategoryChoice(initialCategory, isEdit ? entry.subcategory : '');
  const subcatOpts = (initialSub.placeholder ? subcategoryPlaceholderOption(!initialSub.value) : '')
    + getSubcategories(initialCategory).map((s) =>
      `<option value="${esc(s.key)}" ${initialSub.value === s.key ? 'selected' : ''}>${esc(subcategoryLabel(s))}</option>`
    ).join('');

  const hasAccounts = (state.accounts?.length ?? 0) > 0;
  const accountOpts = `<option value="">${t('budget.noAccount')}</option>` + (state.accounts ?? []).map((a) =>
    `<option value="${a.id}" ${isEdit && entry.account_id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`
  ).join('');
  // DAS KONTO STEHT VORNE, SOBALD ES KONTEN GIBT (Critique R21, a4). Hinter
  // „Weitere Angaben" klappte es am Telefon unter den Fuss, und wer Konten
  // fuehrt, bucht jede Ausgabe auf eines - selten ist es dann nicht mehr. Ohne
  // Konten gibt es das Feld gar nicht.
  const accountField = hasAccounts ? `
        <div class="form-group">
          <label class="form-label" for="bm-account">${t('budget.accountLabel')}</label>
          <select class="form-input" id="bm-account">${accountOpts}</select>
        </div>` : '';

  const content = `
    ${/* BUCHUNGSTYP ALS KANON-SEGMENT (Re-Critique 2026-09-27, A5 P1-1). Drei
        * Knoepfe ohne Rolle und ohne Zustand, das Vorzeichen stand nur in der
        * Farbe einer roten Vollflaeche - fuer Screenreader unsichtbar, fuer
        * alle anderen ein Alarm. Jetzt `.segmented` mit radiogroup, der Zustand
        * steht in aria-checked und als Pille im Well (Form, nicht Farbe);
        * Pfeiltasten, Roving-Tabindex und die gleitende Kapsel kommen aus den
        * geteilten Bausteinen (onSave: wireTablist + attachSegmentIndicator). */ ''}
    <div class="segmented budget-type-toggle" role="radiogroup" aria-label="${t('budget.typeGroupLabel')}">
      ${[
        ['expense', 'budget.typeExpense'],
        ['income', 'budget.typeIncome'],
        ...(isEdit ? [] : [['loan', 'budget.typeLoan'], ...(canTransfer ? [['transfer', 'budget.typeTransfer']] : [])]),
      ].map(([id, key]) => {
        const on = id === initialTypeId;
        return `<button class="segmented__item${on ? ' is-active' : ''}" id="type-${id}" type="button" role="radio"
              data-tab-id="${id}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}" ${isLoanPayment ? 'disabled' : ''}>${t(key)}</button>`;
      }).join('')}
    </div>
    ${isLoanPayment ? `<p class="budget-type-locked-hint">${t('budget.loanPaymentTypeLocked')}</p>` : ''}

    ${/* REIHENFOLGE NACH HAEUFIGKEIT (Critique 2026-09-25). Zehn Felder
        * standen sofort offen, 36 % unter dem Falz, und der Fokus begann beim
        * Titel. Eine Buchung beginnt mit dem Betrag - er steht zuerst, gross
        * und mit Ziffern gleicher Breite, und bekommt den Erstfokus (das erste
        * Feld des Dialogs, components/modal.js). Dann Titel, Kategorie, Datum
        * und - wo es Konten gibt - das Konto (R21). Was selten gesetzt wird
        * (Sichtbarkeit, Zustaendige, Serie, Belege), steht hinter „Weitere
        * Angaben" - beim Bearbeiten offen, sobald eines davon einen Wert traegt. */ ''}
    <div class="form-group js-entry-field">
      <label class="form-label" for="bm-amount">${t('budget.amountLabel')}${REQUIRED_MARK}</label>
      ${/* DIE WAEHRUNG STEHT AM BETRAG (R22, D9): "200,00" ohne Einheit
           war die einzige Zahl des Moduls ohne Waehrung. Sie steht als Suffix
           im Feld, in Sekundaerfarbe; die Ziffern tragen das Gewicht. */ ''}
      <div class="budget-amount-field">
        <input class="form-input budget-amount-input" id="bm-amount"${amountInputAttrs(entryCurrency, absAmount)}
               aria-describedby="bm-amount-unit" required>
        <span class="budget-amount-field__unit" id="bm-amount-unit">${esc(currencySymbol(entryCurrency))}</span>
      </div>
    </div>

    <div class="form-group js-entry-field">
      <label class="form-label" for="bm-title">${t('budget.titleLabel')}</label>
      <input type="text" class="form-input" id="bm-title"
             placeholder="${t('budget.titlePlaceholder')}" value="${esc(isEdit ? entry.title : '')}">
    </div>

    <div class="form-group js-entry-field">
      <div class="budget-field-header">
        <label class="form-label" for="bm-category">${t('budget.categoryLabel')}${REQUIRED_MARK}</label>
        <button class="btn btn--secondary budget-inline-add" type="button" id="bm-add-category">${t('budget.addCategory')}</button>
      </div>
      <select class="form-input" id="bm-category" required aria-required="true">${catOpts}</select>
    </div>

    <div class="form-group js-entry-field" id="bm-subcategory-group"${initialCategory ? '' : ' hidden'}>
      <div class="budget-field-header">
        <label class="form-label" for="bm-subcategory">${t('budget.subcategoryLabel')}<span class="required-marker" aria-hidden="true"${initialSub.required ? '' : ' hidden'}> *</span></label>
        <button class="btn btn--secondary budget-inline-add" type="button" id="bm-add-subcategory">${t('budget.addSubcategory')}</button>
      </div>
      <select class="form-input" id="bm-subcategory"${initialSub.required ? ' required aria-required="true"' : ''}>${subcatOpts}</select>
    </div>

    ${/* DATUM UND KONTO TEILEN EINE ZEILE (R22, D9): untereinander lag das
         Konto am Telefon unter dem Fuss (390x844: Feld bei y 798, Fuss bei
         758), obwohl es seit R21 vorne steht, weil fast jede Buchung eines
         traegt. Zwei kurze Felder, eine Zeile; ohne Konten nimmt das Datum
         sie allein. */ ''}
    <div class="budget-entry-pair js-entry-field">
      <div class="form-group">
        <label class="form-label" for="bm-date">${t('budget.dateLabel')}${REQUIRED_MARK}</label>
        <yuvomi-datepicker type="date" id="bm-date"
               value="${isEdit ? entry.date : defaultDate}" required></yuvomi-datepicker>
      </div>
      ${accountField}
    </div>

    <div class="js-entry-field">
      ${advancedSection(`
        ${state.budgetMode === 'personal' ? `
        <div class="form-group">
          <label class="form-label" for="bm-visibility">${t('budget.visibilityLabel')}</label>
          <select class="form-input" id="bm-visibility">
            ${VISIBILITY_LEVELS.map((level) => `
              <option value="${level}" ${(isEdit ? entry.visibility : 'shared') === level ? 'selected' : ''}>
                ${esc(t(`budget.visibility_${level}`))}
              </option>`).join('')}
          </select>
          <p class="form-hint" id="bm-visibility-hint">${esc(t(`budget.visibilityHint_${isEdit ? entry.visibility : 'shared'}`))}</p>
        </div>` : ''}
        ${/* ZUSTAENDIG (#1057) - ein Etikett, das kein Geld bewegt.
            *
            * Steht bewusst NEBEN der Sichtbarkeit und nicht in ihr: `owner_id` ist
            * die Datenschutz-Achse und liegt fest, die Zustaendigkeit ist die
            * zweite Achse und darf wechseln. Wer die Wasserrechnung uebernimmt,
            * bekommt damit keine private Buchung und schuldet auch nichts - das
            * Abrechnen bleibt in den geteilten Ausgaben.
            *
            * Verschwindet im Solo-Haushalt: eine Zustaendigkeitsfrage mit genau
            * einer moeglichen Antwort ist ein Formularfeld ohne Frage (dieselbe
            * Regel wie in utils/household.js). */ ''}
        ${responsiblePickerHtml({ members: state.members, entry, isEdit })}

        ${/* Ein erzeugtes Vorkommen traegt den Rhythmus seiner Serie NICHT
            * (#1546): is_recurring ist 0, Intervall und Schalter sind
            * Spalten-Defaults. Hier vorbelegt stuende "nicht wiederkehrend,
            * monatlich" - und genau das ging mit "alle kuenftigen" an die Serie
            * und beendete sie. Der Rhythmus wird an der ersten Buchung geaendert;
            * am Vorkommen bleibt das Feld weg (im DOM, versteckt, weil der
            * Speichern-Pfad es liest). */ ''}
        ${/* ERST NACH BESTAETIGUNG (#637, #2534) steht hinter "Weitere Angaben",
            * nicht im Hauptbereich: die meisten Buchungen brauchen ihn nicht, und
            * im Hauptbereich schob er bei 375x812 den Riegel unter den Fuss
            * (Impeccable-Entscheidung zu #2986). Eigene Zeile VOR "Wiederkehrend"
            * und ausserhalb des Serienblocks, weil er auch fuer Einzelbuchungen
            * gilt; der Hinweis folgt dem Schalter "Wiederkehrend" (Einzelbuchung:
            * diese Buchung wartet, Serie: jede erzeugte Buchung wartet). */ ''}
        <div class="form-group"${isLoanPayment ? ' hidden' : ''}>
          ${formSwitchRowHtml({
            label: t('budget.confirmFirstLabel'),
            checked: Boolean(isEdit && (/** @type {any} */ (entry).is_recurring ? /** @type {any} */ (entry).recurrence_confirm : /** @type {any} */ (entry)?.is_pending)),
            disabled: isLoanPayment,
            hint: confirmFirstHint(Boolean(isEdit && /** @type {any} */ (entry)?.is_recurring)),
            hintId: 'bm-confirm-first-hint',
            attrs: { id: 'bm-confirm-first' },
          })}
        </div>

        <div class="form-group" ${isEdit && entry.recurrence_parent_id ? 'hidden' : ''}>
          ${budgetToggleHtml('bm-recurring', 'budget.recurringLabel', { checked: Boolean(isEdit && entry.is_recurring) })}
        </div>

        <div class="form-group" id="bm-recurrence-options" ${isEdit && entry.is_recurring ? '' : 'hidden'}>
          ${budgetIntervalFieldsHtml('bm', curInterval, curCount)}
          ${formSwitchRowHtml({
            label: t('budget.virtualBudgetLabel'), checked: Boolean(isEdit && entry.recurrence_virtual),
            hint: t('budget.virtualBudgetHint'), hintId: 'bm-virtual-hint', attrs: { id: 'bm-virtual' },
          })}
        </div>

        ${renderDocumentAttachField({
          attachments: isEdit ? (entry.attachments || []) : [],
          label: t('budget.receiptsLabel'),
          hint: t('budget.receiptsHint'),
          icon: 'receipt',
        })}`,
        {
          hint: t('budget.entryMoreDetailsHint'),
          // Beim Bearbeiten offen, sobald eine der Angaben gesetzt ist - ein
          // gesetzter Wert hinter einem geschlossenen Riegel waere unsichtbar.
          open: isEdit && (entry.is_recurring
            || (/** @type {any} */ (entry)?.is_pending && !isLoanPayment)
            || (entry.attachments?.length ?? 0) > 0
            || (entry.responsible_users?.length ?? 0) > 0
            || (state.budgetMode === 'personal' && (entry.visibility ?? 'shared') !== 'shared')),
        })}
    </div>

    <div id="bm-transfer-fields" hidden>${isEdit ? '' : transferFieldsHtml(transferDialogOptions())}</div>

    <div id="bm-loan-fields" hidden>
      ${loanFormFieldsHtml(null, { startMonth: defaultDate.slice(0, 7) })}
    </div>

    <div class="modal-panel__footer modal-panel__footer--plain">
      ${isEdit ? `<button type="button" class="btn btn--danger-outline" id="bm-delete" aria-label="${esc(t('budget.deleteLabel', { title: entry.title }))}">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
      </button>` : '<div></div>'}
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="bm-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="bm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  /* DER TIPP AUF EINE BUCHUNG HOLT AM FINGER KEINE TASTATUR (R22, D10). Er
   * oeffnet das Bearbeiten wie bisher, aber wer eine Buchung antippt, will sie
   * meist erst ansehen - der Erstfokus im Betrag fuhr die Tastatur hoch und
   * verdeckte 40 % des Blatts (Critique 2026-10-22, a4). Seit R23 (D13) ist
   * das die geteilte Regel `initialFocus: 'edit'` in modal.js
   * (resolveInitialFocus) statt eines Eigenbaus hier. Anlegen behaelt den
   * Betrag: dort ist Tippen die Absicht. */

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('budget.editEntry') : t('budget.newEntry'),
    content,
    // Dieselbe Breite wie die anderen Formulardialoge (Kalender, Kontakte):
    // 400px liessen Kategorie und Unterkategorie nicht nebeneinander stehen.
    size: 'md',
    initialFocus: isEdit ? 'edit' : 'first-field',
    onSave(panel) {
      let currentType = initialTypeId;
      const saveTransfer = isEdit ? null : wireTransferForm(panel, transferDialogOptions());

      // Checkbox-Logik des Zustaendigen-Pickers (#1057): "Niemand" schliesst die
      // uebrigen aus und umgekehrt. Ohne diese Bindung waeren beide gleichzeitig
      // anwaehlbar.
      bindUserMultiSelect(panel, 'bm-responsible');

      // Uebergabe an die geteilten Ausgaben (#1057). Der Dialog schliesst, der
      // Tab wechselt, und dort oeffnet sich die neue Ausgabe mit Titel, Betrag
      // und den Zustaendigen als Beteiligten - zu bestaetigen ist sie dort.
      panel.querySelector('#bm-to-split')?.addEventListener('click', async () => {
        prefillSplitExpense({
          title: entry.title,
          amount: Math.abs(entry.amount),
          date: entry.date,
          currency: accountCurrency(entry.account_id),
          participantIds: (entry.responsible_users ?? []).map((u) => u.id),
        });
        await closeModal({ force: true });
        state.activeTab = 'split-expenses';
        _tablist?.setActive?.('split-expenses');
        renderBody();
      });

      // DER DIALOG SPRINGT BEIM TYPWECHSEL NICHT (Critique R24
      // G4-Budget-P2-1): Ausgabe -> Umbuchung liess ihn um 220px wachsen, die
      // Oberkante sprang von y134 auf y24. Die Hoehe, die er einmal hatte,
      // bleibt sein Mindestmass; ein kuerzerer Typ laesst unten Luft statt
      // die Felder unter dem Finger zu verschieben.
      const holdHeight = () => {
        const sheet = panel.closest?.('.modal-panel') ?? panel;
        const height = sheet.getBoundingClientRect?.().height ?? 0;
        const held = parseFloat(sheet.style?.minBlockSize) || 0;
        if (height > held && sheet.style) sheet.style.minBlockSize = `${Math.round(height)}px`;
      };
      const setType = (type) => {
        if (type !== currentType) holdHeight();
        currentType = type;
        // Den Zustand der Leiste (is-active, aria-checked, tabindex) malt
        // wireTablist - hier nur, was am Typ haengt.
        panel.querySelectorAll('.js-entry-field').forEach((el) => { el.hidden = type === 'loan' || type === 'transfer'; });
        panel.querySelector('#bm-loan-fields').hidden = type !== 'loan';
        panel.querySelector('#bm-transfer-fields').hidden = type !== 'transfer';
        // Wiederkehrungs-Optionen nur zeigen, wenn "Wiederkehrend" aktiv ist.
        if (type !== 'loan') {
          panel.querySelector('#bm-recurrence-options').hidden = !panel.querySelector('#bm-recurring').checked;
        }
        panel.querySelector('#bm-save').textContent = type === 'loan'
          ? t('common.add')
          : (isEdit ? t('common.save') : t('common.add'));
        if (type !== 'loan') updateCategoryOptions();
      };

      const updateCategoryOptions = (preferredCategory = '') => {
        const cats = currentType === 'income' ? incomeCategories() : expenseCategories();
        const catSelect = panel.querySelector('#bm-category');
        const currentValue = preferredCategory || catSelect.value;

        // Der Platzhalter bleibt die erste Option: passt die bisherige Wahl
        // nicht zum neuen Typ (Ausgabe -> Einnahme), steht die Auswahl wieder
        // leer, statt still auf die erste Kategorie des anderen Typs zu fallen.
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.disabled = true;
        placeholder.textContent = t('budget.categoryPlaceholder');
        const options = cats.map((c) => {
          const opt = document.createElement('option');
          opt.value = c.key;
          opt.textContent = categoryLabel(c);
          opt.selected = currentValue === c.key;
          return opt;
        });
        catSelect.replaceChildren(placeholder, ...options);
        if (!cats.some((c) => c.key === currentValue)) catSelect.value = '';
        updateSubcategoryOptions();
      };

      const updateSubcategoryOptions = (preferredSubcategory = '') => {
        const catSelect = panel.querySelector('#bm-category');
        const subcatGroup = panel.querySelector('#bm-subcategory-group');
        const subcatSelect = panel.querySelector('#bm-subcategory');
        const subcategories = getSubcategories(catSelect.value);
        const choice = subcategoryChoice(catSelect.value, preferredSubcategory || subcatSelect.value);

        // Ohne Kategorie gibt es keine Unterkategorie zu waehlen.
        subcatGroup.hidden = !catSelect.value;
        const options = subcategories.map((s) => {
          const opt = document.createElement('option');
          opt.value = s.key;
          opt.textContent = subcategoryLabel(s);
          return opt;
        });
        if (choice.placeholder) {
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.disabled = true;
          placeholder.textContent = t('budget.subcategoryPlaceholder');
          options.unshift(placeholder);
        }
        subcatSelect.replaceChildren(...options);
        subcatSelect.value = choice.value;
        subcatSelect.required = choice.required;
        if (choice.required) subcatSelect.setAttribute('aria-required', 'true');
        else subcatSelect.removeAttribute('aria-required');
        subcatGroup.querySelector('.required-marker').hidden = !choice.required;
      };

      const addCategory = async () => {
        if (readOnly()) return;
        const name = await requestNameInPanel(panel, {
          title: t('budget.newCategoryTitle'),
          label: t('budget.newCategoryPrompt'),
          placeholder: t('budget.newCategoryPlaceholder'),
        });
        if (!name?.trim()) return;
        try {
          const res = await api.post('/budget/categories', { name: name.trim(), type: currentType });
          await reloadAfterSave(() => loadBudgetMeta());
          updateCategoryOptions(res.data.key);
          window.yuvomi?.showToast(t('budget.categoryAddedToast'), 'success');
        } catch (err) {
          showBudgetError(err, { fallback: BUDGET_SAVE_FAILED });
        }
      };

      const addSubcategory = async () => {
        if (readOnly()) return;
        const category = panel.querySelector('#bm-category').value;
        if (!category) return;
        const name = await requestNameInPanel(panel, {
          title: t('budget.newSubcategoryTitle'),
          label: t('budget.newSubcategoryPrompt'),
          placeholder: t('budget.newSubcategoryPlaceholder'),
        });
        if (!name?.trim()) return;
        try {
          const res = await api.post(`/budget/categories/${encodeURIComponent(category)}/subcategories`, { name: name.trim() });
          await reloadAfterSave(() => loadBudgetMeta());
          updateSubcategoryOptions(res.data.key);
          window.yuvomi?.showToast(t('budget.subcategoryAddedToast'), 'success');
        } catch (err) {
          showBudgetError(err, { fallback: BUDGET_SAVE_FAILED });
        }
      };

      // Dieselbe Verhaltensschicht wie der Darlehens-Statusfilter: Klick,
      // Pfeiltasten/Home/End, Roving-Tabindex und aria-checked im select-Modus;
      // die Kapsel gleitet mit (Kanon, Runde 7 D8). Eine gesperrte Rate
      // (disabled) nimmt weder Klick noch Fokus an.
      wireTablist(panel.querySelector('.budget-type-toggle'), {
        activeId: currentType,
        activeClass: 'is-active',
        mode: 'select',
        onChange: (id) => setType(id),
      });
      attachSegmentIndicator(panel.querySelector('.budget-type-toggle'));
      wireLoanFormFields(panel);
      // Belege (#583): landen als Dokumente im Dokumente-Modul, deshalb die
      // Finanz-Kategorie und ein eigener Ordner - ein Kassenbon soll dort
      // auffindbar sein, nicht namenlos zwischen den Verträgen liegen.
      const receipts = bindDocumentAttachField(panel, {
        category: 'finance',
        folderKey: 'budget',
        folderName: t('documents.budgetFolder'),
        documentName: (file) => t('budget.receiptDocumentName', {
          title: panel.querySelector('#bm-title').value.trim() || file.name,
          date: dateText(panel.querySelector('#bm-date').value, { year: true }),
        }),
      });
      panel.querySelector('#bm-category').addEventListener('change', () => updateSubcategoryOptions());
      bindEntryAccountCurrency(panel);
      panel.querySelector('#bm-recurring').addEventListener('change', (e) => {
        panel.querySelector('#bm-recurrence-options').hidden = !e.target.checked;
        panel.querySelector('#bm-confirm-first-hint').textContent = confirmFirstHint(e.target.checked);
        // Ein Schalter, zwei Felder: bei einer Serie recurrence_confirm, bei
        // einer Einzelbuchung is_pending. Beim Bearbeiten zeigt er nach dem
        // Wechsel den gespeicherten Stand des NEUEN Modus. Sonst schickte das
        // Ende einer bestaetigungspflichtigen Serie den Haken als is_pending: 1,
        // und ihre schon gebuchte erste Zahlung fiele aus allen Summen (#2534).
        if (isEdit) {
          const stored = /** @type {any} */ (entry);
          panel.querySelector('#bm-confirm-first').checked = Boolean(
            e.target.checked ? stored?.is_recurring && stored?.recurrence_confirm : stored?.is_pending);
        }
      });

      /* Der Hilfetext gehoert zur gewaehlten Stufe, nicht zum Feld: die drei
       * Stufen unterscheiden sich in einer Feinheit ("zaehlt mit, zeigt aber
       * nichts"), die ein einziger Satz unter dem Feld nicht fuer alle drei
       * gleichzeitig sagen kann (#659). */
      const visibilitySel = panel.querySelector('#bm-visibility');
      if (visibilitySel) {
        visibilitySel.addEventListener('change', () => {
          panel.querySelector('#bm-visibility-hint').textContent =
            t(`budget.visibilityHint_${visibilitySel.value}`);
        });
      }

      // „Alle 2 Wochen" muss beim Umschalten mitwandern (#636): das Wort hinter
      // der Zahl gehört zur Einheit, nicht zum Feld.
      wireBudgetIntervalFields(panel, 'bm');
      panel.querySelector('#bm-add-category').addEventListener('click', addCategory);
      panel.querySelector('#bm-add-subcategory').addEventListener('click', addSubcategory);
      panel.querySelector('#bm-cancel').addEventListener('click', closeModal);

      panel.querySelector('#bm-delete')?.addEventListener('click', async () => {
        closeModal({ force: true });
        await deleteEntry(entry.id);
        refocusAfterRender();
      });

      panel.querySelector('#bm-save').addEventListener('click', async () => {
        // Der Riegel am ANDEREN Ende: ein Rechtewechsel erreicht auch einen
        // offenen Dialog, und das Speichern ueberspringt dann den Schreibvorgang,
        // statt ihn in ein 403 laufen zu lassen.
        if (readOnly()) return;
        const saveBtn    = panel.querySelector('#bm-save');
        if (currentType === 'transfer') {
          await saveTransfer(saveBtn);
          return;
        }
        if (currentType === 'loan') {
          await saveLoanFromPanel(panel, saveBtn, { closeAfterSave: true });
          return;
        }

        const title      = panel.querySelector('#bm-title').value.trim();
        const absVal     = parseAmountInput(panel.querySelector('#bm-amount').value);
        const category   = panel.querySelector('#bm-category').value;
        const subcategory = panel.querySelector('#bm-subcategory').value;
        const date       = panel.querySelector('#bm-date').value;
        const recurring  = panel.querySelector('#bm-recurring').checked ? 1 : 0;
        const interval   = panel.querySelector('#bm-interval').value;
        const intervalN  = Math.min(MAX_INTERVAL_COUNT, Math.max(1, parseInt(panel.querySelector('#bm-interval-count').value, 10) || 1));
        const virtual    = recurring && panel.querySelector('#bm-virtual').checked ? 1 : 0;
        const confirmChecked = !isLoanPayment && panel.querySelector('#bm-confirm-first').checked ? 1 : 0;
        const confirmFirst = recurring ? confirmChecked : 0;
        const isPending    = !recurring ? confirmChecked : 0;
        const accountSel = panel.querySelector('#bm-account');
        // Konto-Feld erscheint nur, wenn Konten existieren. Fehlt es, bleibt die
        // Zuordnung beim Bearbeiten unverändert (account_id nicht mitsenden).
        const accountId  = accountSel ? (accountSel.value === '' ? null : parseInt(accountSel.value, 10)) : undefined;

        // Alle Felder auf einmal (Critique R19): bis hierher brach die Pruefung
        // beim ersten Fehler ab, in der Reihenfolge Titel -> Betrag -> Kategorie,
        // obwohl der Betrag oben steht. Der Fokus geht aufs erste Feld im Bild.
        if (reportFieldErrors(entryFormErrors(panel, {
          title, category, subcategory, date, original: isEdit ? Math.abs(editAmount) : null,
        }))) return;

        const amount = currentType === 'expense' ? -absVal : absVal;

        // Der Dialog, aus dem gespeichert wird: nur ihn duerfen die Wege unten
        // schliessen, nicht einen, der waehrend der Anfrage offen ist (#1997).
        const modalContext = captureModalContext();
        saveBtn.disabled    = true;
        saveBtn.textContent = '…';

        try {
          // Leerer Titel: der Dialog sendet die angezeigte Bezeichnung der
          // gewaehlten Unterkategorie oder Kategorie (#2403). Beim Bearbeiten
          // bleibt der gespeicherte Titel, wenn das Feld geleert wird (der
          // Server laesst ihn dann unveraendert per COALESCE).
          const titleToSend = title || (!isEdit && (() => {
            const subSel = panel.querySelector('#bm-subcategory');
            const catSel = panel.querySelector('#bm-category');
            return (subSel?.value && subSel.selectedOptions[0]?.textContent.trim())
                || (catSel?.value && catSel.selectedOptions[0]?.textContent.trim())
                || '';
          })()) || title;
          const body = {
            title: titleToSend, amount, category, subcategory, date,
            is_recurring: recurring,
            recurrence_interval: interval,
            recurrence_interval_count: intervalN,
            recurrence_virtual: virtual,
            recurrence_confirm: confirmFirst,
            is_pending: isPending,
          };
          if (accountId !== undefined) body.account_id = accountId;
          // Zustaendige (#1057): nur mitsenden, wenn der Picker ueberhaupt da
          // ist. Im Solo-Haushalt fehlt er, und ein leeres Array wuerde dort
          // beim Bearbeiten die vorhandene Zuordnung abraeumen.
          if (panel.querySelector('[data-ms-name="bm-responsible"]')) {
            body.responsible_user_ids = getSelectedUserIds(panel, 'bm-responsible');
          }
          // Sichtbarkeit nur im personal-Modus mitsenden (#476/#505, #659).
          const visibilityEl = panel.querySelector('#bm-visibility');
          if (visibilityEl && VISIBILITY_LEVELS.includes(visibilityEl.value)) {
            body.visibility = visibilityEl.value;
          }
          // Belege erst hier hochladen, und nur für die Anfragen, die sie auch
          // verarbeiten (#583). Bricht der Nutzer vorher ab, bleibt keine
          // verwaiste Datei im Dokumente-Modul zurück.
          const withReceipts = async () => {
            if (receipts) body.attachment_document_ids = await receipts.commit();
            return body;
          };
          if (mode === 'create') {
            const res = await api.post('/budget', await withReceipts());
            state.entries.unshift(res.data);
            await reloadAfterSave(() => reloadMonth());
            closeModal({ force: true, context: modalContext });
            redrawEntries();
            window.yuvomi?.showToast(t('budget.addedToast'), 'success');
          } else if (entry.recurrence_parent_id || (entry.is_recurring && recurring)) {
            // Buchung einer Serie - eine Instanz ODER die erste Buchung selbst:
            // Nutzer fragen, ob nur diese oder alle zukünftigen. Seit #1035 ist
            // die erste Buchung eine gewöhnliche Buchung neben einer eigenen
            // Serien-Definition; ohne die Frage wäre ihre Korrektur nur noch
            // eine Einzeländerung, und die Serie ließe sich von hier aus nicht
            // mehr ändern.
            //
            // AUSNAHME: "wiederkehrend" an der ersten Buchung abgewählt. Das ist
            // kein Umfang, sondern das Ende der Serie, und das Ende hat seinen
            // eigenen Weg - PUT /budget/:id mit is_recurring 0 (unten im
            // else-Zweig). Der Serien-PUT weist es seit #1546 mit 400 ab, und
            // durch occurrenceSeriesBody() geschickt fiele der Schalter weg: die
            // Serie liefe mit Erfolgs-Toast still weiter.
            saveBtn.disabled = false;
            saveBtn.textContent = t('common.save');
            closeModal({ force: true, context: modalContext });
            const scope = await recurringChoiceModal({
              title: t('budget.recurringSeriesScope'),
              thisLabel: t('budget.recurringThisOnly'),
              seriesLabel: t('budget.recurringEditSeries'),
              // Was "alle zukünftigen" heisst, sagt der Dialog, an dem die Wahl
              // fällt: ab heute, gebuchte Einträge bleiben, die Sichtbarkeit
              // gilt für die ganze Serie (PUT /budget/:id/series).
              note: t('budget.recurringEditSeriesHint'),
            });
            if (scope === null) { openBudgetModal({ mode: 'edit', entry }); return; }
            if (scope === 'series') {
              // Ohne Belege: die hängen an der einzelnen Buchung, nicht an der
              // Serie - eine Stromrechnung hat je Monat einen eigenen Beleg.
              const seriesBody = { ...body };
              // Das Konto-Feld zeigt das Konto DIESER Instanz, der Dialog gilt
              // aber der Serie. Trägt die Instanz keins - genau die Lücke, die
              // #973 hinterlassen hat -, dann ist das leere Feld kein Wunsch,
              // sondern der Zustand dieser einen Zeile. Als `null` an die Serie
              // weitergereicht löschte es deren Konto: wer eine kontolose
              // Altinstanz bearbeitete, nahm der Serie ihr Konto weg. Ein
              // Leeren zählt nur, wenn hier vorher etwas stand.
              if (seriesBody.account_id === null && entry.account_id == null) {
                delete seriesBody.account_id;
              }
              // Ein VORKOMMEN schickt keinen Rhythmus (#1546): sein Formular ist
              // mit Spalten-Defaults statt dem Rhythmus der Serie vorbelegt. Die
              // erste Buchung trägt ihn wirklich und schickt ihn mit. Werte gehen
              // von beiden nur mit, wenn sie hier geändert wurden (#1035).
              await api.put(`/budget/${entry.id}/series`, entry.recurrence_parent_id
                ? occurrenceSeriesBody(seriesBody, entry)
                : anchorSeriesBody(seriesBody, entry));
              window.yuvomi?.showToast(t('budget.recurringSeriesSaved'), 'success');
            } else {
              const res = await api.put(`/budget/${entry.id}`, await withReceipts());
              const idx = state.entries.findIndex((e) => e.id === entry.id);
              if (idx !== -1) state.entries[idx] = res.data;
              window.yuvomi?.showToast(t('budget.savedToast'), 'success');
            }
            await reloadAfterSave(() => reloadMonth());
            renderBody();
            refocusAfterRender();
          } else {
            const res = await api.put(`/budget/${entry.id}`, await withReceipts());
            const idx = state.entries.findIndex((e) => e.id === entry.id);
            if (idx !== -1) state.entries[idx] = res.data;
            await reloadAfterSave(() => reloadMonth());
            closeModal({ force: true, context: modalContext });
            renderBody();
            window.yuvomi?.showToast(t('budget.savedToast'), 'success');
          }
        } catch (err) {
          showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED });
          saveBtn.disabled    = false;
          saveBtn.textContent = isEdit ? t('common.save') : t('common.add');
        }
      });
      setType(currentType);
    },
  });
}

function transferDialogOptions() {
  return { accounts: state.accounts ?? [], categories: expenseCategories(), subcategories: state.meta.subcategories,
    month: state.month, currency: state.currency, budgetMode: state.budgetMode, readOnly,
    onSaved: async () => { await reloadMonth(); renderBody(); window.yuvomi?.showToast(t('budget.savedToast'), 'success'); },
    onDelete: deleteEntry, onError: (err, panel = null) => showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED }) };
}

function openBudgetTransfer(entry = null) {
  return openTransferDialog({ ...transferDialogOptions(), entry });
}

function requestNameInPanel(panel, { title, label, placeholder }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'budget-inline-modal';
    setHtml(overlay, `
      <div class="budget-inline-modal__panel" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="budget-inline-modal__header" data-dialog-actions>
          <strong>${esc(title)}</strong>
          <button class="btn btn--icon" type="button" data-action="inline-cancel" aria-label="${t('common.cancel')}">
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </div>
        <div class="form-group">
          <label class="form-label" for="budget-inline-name">${esc(label)}</label>
          <input class="form-input" id="budget-inline-name" type="text" placeholder="${esc(placeholder)}">
        </div>
        <div class="budget-inline-modal__footer" data-dialog-actions>
          <button class="btn btn--secondary" type="button" data-action="inline-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="button" data-action="inline-save">${t('common.add')}</button>
        </div>
      </div>
    `);
    panel.append(overlay);
    if (window.lucide) lucide.createIcons({ el: overlay });
    const input = overlay.querySelector('#budget-inline-name');
    // Der Auslöser bekommt den Fokus zurück, sonst fällt er beim Schließen auf
    // <body> — das Overlay liegt über einem offenen Modal.
    const opener = document.activeElement;
    // Das Formular darunter ist gesperrt, solange die Abfrage offen ist
    // (utils/background-inert.js) - erst NACH dem Merken des Ausloesers, sonst
    // gaebe der Browser seinen Fokus ab; freigegeben VOR der Fokus-Rueckgabe.
    const releaseBackground = inertOutside(overlay);
    const cleanup = (value = '') => {
      overlay.remove();
      releaseBackground();
      if (opener?.isConnected) opener.focus();
      resolve(value);
    };
    // Liegt ueber einem offenen Modal - die Zurueck-Geste meint zuerst ihn
    // (#871). Leerer Wert heisst: abgebrochen.
    attachOverlay(overlay, () => cleanup(''));
    overlay.querySelectorAll('[data-action="inline-cancel"]').forEach((btn) => {
      btn.addEventListener('click', () => cleanup(''));
    });
    overlay.querySelector('[data-action="inline-save"]').addEventListener('click', () => {
      cleanup(input.value.trim());
    });
    // Klick auf den Grund schließt — dieselbe Erwartung wie beim geteilten Modal.
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) cleanup('');
    });
    // Escape und Fokus-Trap auf Overlay-Ebene, nicht nur im Eingabefeld: sonst
    // tabbt man aus dem „Dialog" heraus in das darunterliegende Formular.
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); cleanup(''); return; }
      if (e.key === 'Enter' && e.target === input && !isImeComposing(e)) { cleanup(input.value.trim()); return; }
      if (e.key !== 'Tab') return;
      const focusable = [...overlay.querySelectorAll('button, input')].filter((el) => !el.disabled);
      if (!focusable.length) return;
      const first = focusable[0];
      const last  = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    input.focus();
  });
}

// Währung je Darlehen (#582): Währungs-Select + fester Umrechnungskurs. Das
// Kursfeld erscheint nur bei einer von der Budget-Währung abweichenden Wahl -
// solange beide gleich sind, gibt es nichts umzurechnen. Die Option-Liste füllt
// wireLoanCurrencyFields() nach dem Einfügen (geteilte CURRENCY_CODES).
/** Die Waehrung des im Buchungsdialog gewaehlten Kontos (#2302). */
function entryDialogCurrency(panel) {
  const value = panel.querySelector('#bm-account')?.value;
  return accountCurrency(value ? Number(value) : null);
}

/**
 * Die Einheit am Betragsfeld folgt der Kontowahl (#2302) - wie die Umbuchung
 * dem Quellkonto folgt. Platzhalter und Stellenzahl gehen mit; den Wert
 * prueft das Speichern.
 */
function bindEntryAccountCurrency(panel) {
  const select = panel.querySelector('#bm-account');
  if (!select) return;
  select.addEventListener('change', () => {
    const currency = entryDialogCurrency(panel);
    const unit = panel.querySelector('#bm-amount-unit');
    if (unit) unit.textContent = currencySymbol(currency);
    setAmountCurrency(panel.querySelector('#bm-amount'), currency);
  });
}

/**
 * Die Feldfehler des Buchungsdialogs, ALLE zugleich, als `[feld, meldung]`
 * fuer reportFieldErrors (Critique R19). Ein Betrag, der fehlt, und einer, der
 * in der Waehrung nicht aufgeht, sind zwei Meldungen fuer dasselbe Feld - die
 * erste gewinnt.
 *
 * @param {ParentNode} panel
 * @param {{title: string, absVal: number, category: string, subcategory: string, date: string, original: number|null}} values
 * @returns {Array<[Element|null, string]|false>}
 */
export function entryFormErrors(panel, { category, subcategory, date, original = null }) {
  return [
    // Kein Titelcheck: leerer Titel ist gueltig; der Server oder der Dialog ersetzt
    // ihn durch den lokalisierten Unterkategorie-/Kategorienamen (#2403).
    // Der Grund kommt aus dem TEXT des Feldes (D1): gruppiert, keine Zahl,
    // nicht positiv oder zu viele Stellen - nie ein stilles Fehllesen.
    amountFieldError(panel.querySelector('#bm-amount'), entryDialogCurrency(panel), { required: true, original }),
    !category && [panel.querySelector('#bm-category'), t('budget.categoryRequired')],
    Boolean(category) && !subcategory && subcategoryChoice(category).required
      && [panel.querySelector('#bm-subcategory'), t('budget.subcategoryRequired')],
    !date && [panel.querySelector('#bm-date'), t('calendar.invalidDate')],
  ];
}

/**
 * Weist einen Betrag zurueck, den der Server nicht annaehme, und nennt den
 * Grund am Feld (D1, utils/amount-field.js): gruppiert ("1.200" unter de),
 * keine Zahl, nicht positiv oder mehr Stellen, als die Waehrung kennt.
 *
 * `original` ist der gespeicherte Betrag eines bestehenden Eintrags: liegt er
 * schon neben dem Raster und wurde nicht angefasst, bleibt er speicherbar -
 * sonst liesse sich an einem solchen Eintrag nicht einmal der Titel aendern.
 * Ein Waehrungswechsel (`originalCurrency`) hebt den Schutz auf.
 *
 * @returns {boolean} true, wenn abgewiesen wurde (der Aufrufer bricht dann ab)
 */
function rejectAmount(input, currency, { original = null, originalCurrency = null } = {}) {
  const problem = amountFieldError(input, currency, { required: true, original, originalCurrency });
  if (!problem) return false;
  reportFieldError(...problem);
  return true;
}

function loanCurrencyFieldsHtml(loan) {
  const currency = loan?.currency || state.currency;
  const foreign = currency !== state.currency;
  const rate = Number(loan?.exchange_rate ?? 1);
  return `
    <div class="form-grid-2">
      <div class="form-group">
        <label class="form-label" for="lm-currency">${t('budget.loanCurrencyLabel')}</label>
        <select class="form-input" id="lm-currency" data-selected="${esc(currency)}"></select>
      </div>
      <div class="form-group" id="lm-rate-group" ${foreign ? '' : 'hidden'}>
        <label class="form-label" for="lm-exchange-rate">${t('budget.loanExchangeRateLabel')}</label>
        <input type="number" class="form-input" id="lm-exchange-rate" step="0.000001" min="0.000001"
               inputmode="decimal" value="${foreign ? esc(String(rate)) : ''}">
      </div>
    </div>
    <p class="form-hint budget-loan-hint" id="lm-rate-hint" ${foreign ? '' : 'hidden'}></p>`;
}

// Füllt die Währungsliste und hält den Kurs-Hinweis aktuell. Der Hinweis nennt
// die Richtung ausdrücklich (1 Fremdwährung = x Budget-Währung), weil ein Kurs
// ohne Richtung die häufigste Fehlerquelle bei der Eingabe ist.
function wireLoanCurrencyFields(panel) {
  const select = panel.querySelector('#lm-currency');
  if (!select) return;
  appendCurrencyOptions(select, select.dataset.selected || state.currency);

  const rateGroup = panel.querySelector('#lm-rate-group');
  const rateInput = panel.querySelector('#lm-exchange-rate');
  const hint = panel.querySelector('#lm-rate-hint');

  const update = ({ currencyChanged = false } = {}) => {
    // Kreditsumme und Darlehensbetrag stehen in der gewählten Währung, nicht in
    // der Budget-Währung: ohne das Nachziehen zeigte ein auf JPY gestelltes
    // Darlehen weiter "0,00" und liesse Hundertstel Yen zu.
    setAmountUnit(panel.querySelector('#lm-amount'), select.value);
    setAmountUnit(panel.querySelector('#lm-principal'), select.value);

    const foreign = select.value !== state.currency;
    rateGroup.hidden = !foreign;
    hint.hidden = !foreign;
    if (!foreign) return;
    // Nach einem Währungswechsel ist der bisherige Kurs garantiert falsch. Das
    // Feld wird geleert, damit die Validierung eine bewusste Eingabe erzwingt,
    // statt still den Kurs der vorherigen Währung zu übernehmen.
    if (currencyChanged) rateInput.value = '';
    hint.textContent = t('budget.loanExchangeRateHint', {
      currency: select.value,
      base: state.currency,
    });
  };

  select.addEventListener('change', () => update({ currencyChanged: true }));
  update();
}

// Kopffelder des Darlehens (Richtung, Gegenüber, Titel, Konto). Beide Dialoge -
// der Loan-Tab im Eintrags-Dialog und der eigene Darlehens-Dialog - teilen sich
// diesen Baustein: die Richtung (#638) doppelt zu pflegen hieße, dass ein über
// den einen Weg angelegter Kredit stumm wieder als Einnahme gebucht wird.
function loanIdentityFieldsHtml(loan) {
  const borrowed = isBorrowedLoan(loan);
  return `
    <div class="form-grid-2">
    <div class="form-group">
      <label class="form-label" for="lm-direction">${t('budget.loanDirectionLabel')}</label>
      <select class="form-input" id="lm-direction">
        <option value="lent" ${borrowed ? '' : 'selected'}>${t('budget.loanDirectionLent')}</option>
        <option value="borrowed" ${borrowed ? 'selected' : ''}>${t('budget.loanDirectionBorrowed')}</option>
      </select>
    </div>
    <div class="form-group">
      <label class="form-label" for="lm-borrower"><span id="lm-borrower-label">${
        t(borrowed ? 'budget.loanLenderLabel' : 'budget.loanBorrowerLabel')
      }</span>${REQUIRED_MARK}</label>
      <input type="text" class="form-input" id="lm-borrower" maxlength="100"
             placeholder="${t(borrowed ? 'budget.loanLenderPlaceholder' : 'budget.loanBorrowerPlaceholder')}"
             value="${esc(loan?.borrower ?? '')}" required>
    </div>
    </div>`;
}

/** Titel des Darlehens - selten gesetzt, er steht hinter "Weitere Angaben" (R24). */
function loanTitleFieldHtml(loan) {
  return `
    <div class="form-group">
      <label class="form-label" for="lm-title">${t('budget.loanTitleLabel')}</label>
      <input type="text" class="form-input" id="lm-title" maxlength="200"
             placeholder="${t('budget.loanTitlePlaceholder')}" value="${esc(loan?.title ?? '')}">
    </div>`;
}

// Konto für die Raten (#638): Bis dahin hatte der Raten-Eintrag nie eine
// Kontozuordnung. Der Block entfällt komplett, solange kein Konto angelegt ist -
// genau wie im Eintrags-Dialog.
function loanAccountFieldHtml(loan) {
  if (!(state.accounts?.length)) return '';
  const opts = `<option value="">${t('budget.noAccount')}</option>` + state.accounts.map((a) =>
    `<option value="${a.id}" ${loan?.account_id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`
  ).join('');
  return `
    <div class="form-group">
      <label class="form-label" for="lm-account">${t('budget.loanAccountLabel')}</label>
      <select class="form-input" id="lm-account">${opts}</select>
    </div>`;
}

// Richtung (#638): benennt das Personenfeld live um. Bei einem aufgenommenen
// Kredit ist das Gegenüber der Kreditgeber, nicht der Kreditnehmer - stünde dort
// weiter „Person", wäre nicht erkennbar, wessen Name gemeint ist.
function wireLoanDirectionField(panel) {
  const dirSel = panel.querySelector('#lm-direction');
  if (!dirSel) return;
  const label = panel.querySelector('#lm-borrower-label');
  const input = panel.querySelector('#lm-borrower');
  dirSel.addEventListener('change', () => {
    const borrowed = dirSel.value === 'borrowed';
    if (label) label.textContent = t(borrowed ? 'budget.loanLenderLabel' : 'budget.loanBorrowerLabel');
    if (input) input.placeholder = t(borrowed ? 'budget.loanLenderPlaceholder' : 'budget.loanBorrowerPlaceholder');
  });
}

// Zins-Darlehen (#569): Feldblock für den Darlehens-Dialog. Bei interest_mode
// != 'none' werden Betrag/Ratenanzahl ausgeblendet (der Server leitet sie aus
// Kreditsumme + Sollzins + Anfangstilgung ab) und stattdessen die Zinsfelder
// gezeigt. Wird von beiden Dialogen (Neuanlage via + und Bearbeiten) genutzt.
function loanInterestFieldsHtml(loan) {
  const it = loan?.interest ?? null;
  const mode = it?.mode ?? 'none';
  // Die Kreditsumme ist ein Geldbetrag in der Darlehenswährung, nicht in der
  // Budget-Währung; wireLoanCurrencyFields zieht sie bei einem Wechsel nach.
  const currency = loan?.currency || state.currency;
  const v = (x) => (x != null ? esc(String(x)) : '');
  const opt = (val, key) => `<option value="${val}" ${mode === val ? 'selected' : ''}>${t(key)}</option>`;
  return `
    <div class="form-group">
      <label class="form-label" for="lm-interest-mode">${t('budget.loanInterestModeLabel')}</label>
      <select class="form-input" id="lm-interest-mode">
        ${opt('none', 'budget.loanInterestNone')}
        ${opt('fixed', 'budget.loanInterestFixed')}
        ${opt('variable', 'budget.loanInterestVariable')}
        ${opt('fixed_then_variable', 'budget.loanInterestFixedThenVariable')}
      </select>
    </div>
    <div id="lm-interest-fields" ${mode === 'none' ? 'hidden' : ''}>
      <div class="form-group">
        <label class="form-label" for="lm-principal">${t('budget.loanPrincipalLabel')}${REQUIRED_MARK}</label>
        ${amountFieldHtml({ id: 'lm-principal', currency, value: it?.principal ?? '' })}
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label" for="lm-fixed-rate" id="lm-fixed-rate-label">${
            t(mode === 'variable' ? 'budget.loanVariableRateLabel' : 'budget.loanFixedRateLabel')
          }</label>
          <input type="number" class="form-input" id="lm-fixed-rate" step="0.01" min="0" max="100"
                 inputmode="decimal" value="${v(it?.fixed_rate)}">
        </div>
        <div class="form-group">
          <label class="form-label" for="lm-initial-repayment">${t('budget.loanInitialRepaymentLabel')}</label>
          <input type="number" class="form-input" id="lm-initial-repayment" step="0.01" min="0.01" max="100"
                 inputmode="decimal" value="${v(it?.initial_repayment_rate)}">
        </div>
      </div>
      <div id="lm-variable-fields" class="form-grid-2" ${mode === 'fixed_then_variable' ? '' : 'hidden'}>
        <div class="form-group">
          <label class="form-label" for="lm-fixed-period">${t('budget.loanFixedPeriodLabel')}</label>
          <input type="number" class="form-input" id="lm-fixed-period" step="1" min="1" max="600"
                 inputmode="numeric" value="${v(it?.fixed_period_months)}">
        </div>
        <div class="form-group">
          <label class="form-label" for="lm-followup-rate">${t('budget.loanFollowupRateLabel')}</label>
          <input type="number" class="form-input" id="lm-followup-rate" step="0.01" min="0" max="100"
                 inputmode="decimal" value="${v(it?.followup_rate)}">
        </div>
      </div>
      <p class="form-hint budget-loan-hint" id="lm-variable-hint" ${mode === 'variable' ? '' : 'hidden'}>${
        t('budget.loanVariableHint')
      }</p>
      <p class="form-hint budget-loan-hint" id="lm-interest-preview" aria-live="polite"></p>
    </div>`;
}

// Verdrahtet den Zinsmodus-Umschalter: blendet Betrag/Ratenanzahl vs. Zinsfelder
// ein/aus und holt die Live-Vorschau (Monatsrate/Laufzeit/Gesamtzins) vom Server
// (einzige Quelle der Zins-Mathematik). No-op, wenn der Block fehlt.
//
// `onTerm` bekommt die vom Server abgeleitete Laufzeit in Monaten, sobald die
// Vorschau sie kennt, und `null`, solange sie unbekannt ist (kein Zins, Angaben
// unvollständig oder ungültig, Antwort noch unterwegs). Daran deckelt der
// Vorschlag der gezahlten Raten (#1648) - dieselbe Zahl, die POST /loans als
// installment_count speichert, ohne eine zweite Zinsformel im Client.
function wireLoanInterestFields(panel, { onTerm = () => {} } = {}) {
  const modeSel = panel.querySelector('#lm-interest-mode');
  if (!modeSel) return;
  const interestFields = panel.querySelector('#lm-interest-fields');
  const variableFields = panel.querySelector('#lm-variable-fields');
  const manualFields = panel.querySelector('#lm-manual-fields');
  const preview = panel.querySelector('#lm-interest-preview');
  const rateLabel = panel.querySelector('#lm-fixed-rate-label');
  const variableHint = panel.querySelector('#lm-variable-hint');
  let timer = null;
  // Zählt die Anfragen: eine Antwort, die von einer späteren Eingabe überholt
  // wurde, darf weder Text noch Laufzeit setzen - sonst deckelte der Vorschlag
  // an der Laufzeit der VORIGEN Angaben.
  let request = 0;

  const requestPreview = () => {
    const mode = modeSel.value;
    const seq = ++request;
    clearTimeout(timer);
    // Jede Änderung macht die bekannte Laufzeit ungültig, bis die neue da ist.
    onTerm(null);
    if (mode === 'none') { preview.textContent = ''; return; }
    const body = {
      interest_mode: mode,
      principal: parseAmountInput(panel.querySelector('#lm-principal').value),
      fixed_rate: parseFloat(panel.querySelector('#lm-fixed-rate').value),
      initial_repayment_rate: parseFloat(panel.querySelector('#lm-initial-repayment').value),
    };
    if (mode === 'fixed_then_variable') {
      body.fixed_period_months = parseInt(panel.querySelector('#lm-fixed-period').value, 10);
      body.followup_rate = parseFloat(panel.querySelector('#lm-followup-rate').value);
    }
    const incomplete = !(body.principal > 0) || !(body.fixed_rate >= 0) || !(body.initial_repayment_rate > 0)
      || (mode === 'fixed_then_variable' && !(body.fixed_period_months > 0 && body.followup_rate >= 0));
    if (incomplete) { preview.textContent = ''; return; }
    timer = setTimeout(async () => {
      try {
        const { data } = await api.post('/budget/loans/preview', body);
        if (seq !== request) return;
        if (!data?.ok) {
          // Zwei Faelle, zwei Saetze (#1668): die Rate deckt die Zinsen nicht,
          // oder das Darlehen liefe laenger, als gerechnet wird.
          preview.textContent = refusalText(LOAN_REFUSALS.get(data?.reason) ?? [null, 'budget.loanPreviewInvalid'], data?.max);
          return;
        }
        onTerm(Number.isInteger(data.total_months) && data.total_months >= 1 ? data.total_months : null);
        // Die Vorschau rechnet in der im Dialog gewählten Darlehenswährung (#582) -
        // die Kreditsumme darüber wird ja ebenfalls in dieser Währung eingegeben.
        const currency = panel.querySelector('#lm-currency')?.value || state.currency;
        preview.textContent = t('budget.loanPreviewSummary', {
          rate: formatAmount(data.monthly_payment, currency),
          term: t('budget.loanTermYearsMonths', { years: Math.floor(data.total_months / 12), months: data.total_months % 12 }),
          interest: formatAmount(data.total_interest, currency),
        });
      } catch { if (seq === request) preview.textContent = ''; }
    }, 300);
  };

  const update = () => {
    const interest = modeSel.value !== 'none';
    // Rein variabler Zins (#569-Nachtrag): gleiche Felder wie beim festen Zins,
    // aber ohne Zinsbindung - deshalb nur Beschriftung und Hinweis wechseln.
    const isVariable = modeSel.value === 'variable';
    interestFields.hidden = !interest;
    variableFields.hidden = modeSel.value !== 'fixed_then_variable';
    if (rateLabel) {
      rateLabel.textContent = t(isVariable ? 'budget.loanVariableRateLabel' : 'budget.loanFixedRateLabel');
    }
    if (variableHint) variableHint.hidden = !isVariable;
    if (manualFields) manualFields.hidden = interest;
    requestPreview();
  };

  modeSel.addEventListener('change', update);
  ['lm-principal', 'lm-fixed-rate', 'lm-initial-repayment', 'lm-fixed-period', 'lm-followup-rate']
    .forEach((id) => panel.querySelector('#' + id)?.addEventListener('input', requestPreview));
  update();
}

/**
 * Schlägt die bereits gezahlten Raten aus dem Startmonat vor (#813).
 *
 * Vorschlag, keine Ableitung: sobald der Nutzer die Zahl einmal selbst anfasst,
 * hält der Vorschlag still. Ein tilgungsfreier Start oder eine Stundung machen
 * die errechnete Zahl falsch, und eine still gesetzte falsche Zahl legt echte
 * Zahlungen an - die Entscheidung muss beim Nutzer bleiben.
 *
 * Die Differenz wird auf den Monats-Strings gerechnet, nicht über Date-Objekte:
 * ein "YYYY-MM" ist kein Zeitpunkt, und der Umweg über Date kippt westlich von
 * UTC auf den Vormonat.
 *
 * "Heute" holt sich die Funktion selbst (#1648): sie las `todayMonth` aus dem
 * Geltungsbereich eines Aufrufers, den es dort nie gab, und wurde zugleich nur
 * an dem Dialog verdrahtet, der das Feld nicht hatte - der Vorschlag lief also
 * nie, und sein ReferenceError auch nicht.
 *
 * DER VORSCHLAG LÄUFT NIE IN EIN 400. POST /loans lehnt mehr gezahlte Raten ab,
 * als das Darlehen hat, und eine Zahl, die das Formular selbst gesetzt hat, darf
 * kein sonst gültiges Darlehen abweisen lassen. Ohne Zins steht die Ratenanzahl
 * im Formular. Mit Zins leitet sie der Server ab; die Vorschau liefert genau
 * diese Laufzeit (`setTerm`, aus wireLoanInterestFields). Solange sie unbekannt
 * ist, schlägt das Feld 0 vor statt einer ungeprüften Zahl.
 *
 * @returns {{ setTerm: (months: number|null) => void }}
 */
function wireLoanPaidInstallmentsField(panel) {
  const paid = panel.querySelector('#lm-paid');
  // Bearbeiten-Modus: das Feld gibt es dort bewusst nicht.
  if (!paid) return { setTerm() {} };
  const start = panel.querySelector('#lm-start');
  const installments = panel.querySelector('#lm-installments');
  const modeSel = panel.querySelector('#lm-interest-mode');
  let touched = false;
  let derivedTerm = null;
  paid.addEventListener('input', () => { touched = true; });

  const suggest = () => {
    if (touched) return;
    const m = /^(\d{4})-(\d{2})$/.exec(start.value || '');
    if (!m) return;
    const now = todayKey().slice(0, 7).split('-');
    let months = Math.max(0, (Number(now[0]) - Number(m[1])) * 12 + (Number(now[1]) - Number(m[2])));
    if ((modeSel?.value ?? 'none') === 'none') {
      const count = parseInt(installments?.value, 10);
      if (Number.isInteger(count) && count >= 1) months = Math.min(months, count);
    } else {
      months = derivedTerm === null ? 0 : Math.min(months, derivedTerm);
    }
    paid.value = String(months);
  };
  start.addEventListener('change', suggest);
  installments?.addEventListener('input', suggest);
  modeSel?.addEventListener('change', suggest);
  suggest();
  return {
    setTerm(months) {
      derivedTerm = months;
      suggest();
    },
  };
}

/**
 * DIE Feldliste eines Darlehens (#1648). Beide Einstiege - der Typ "Kredit" im
 * Eintrags-Dialog der Übersicht und der eigene Dialog im Darlehen-Tab - bauen
 * ihr Formular aus dieser einen Funktion und verdrahten es über
 * wireLoanFormFields(). Bis dahin stand die Liste zweimal im Quelltext: "Bereits
 * gezahlte Raten" (#813) kam nur in die eine, der Vorschlag dazu wurde nur an
 * der anderen verdrahtet, und so fehlte dem einen Weg das Feld und dem anderen
 * der Vorschlag. Ein neues Darlehensfeld gehört hierher und nirgends sonst.
 *
 * Richtung (#638) steht ganz oben: sie entscheidet, ob die Rate als Einnahme oder
 * als Ausgabe gebucht wird, und benennt das Feld darunter um (Person vs. Kreditgeber).
 *
 * @param {object|null} loan        Bestehendes Darlehen (Bearbeiten) oder null (Neuanlage).
 * @param {object} opts
 * @param {string} opts.startMonth  Vorbelegung "YYYY-MM" des ersten Fälligkeitsmonats
 *                                  bei der Neuanlage; der Aufrufer kennt seinen Kontext
 *                                  (angezeigter Monat der Übersicht bzw. heute).
 */
function loanFormFieldsHtml(loan, { startMonth }) {
  const isEdit = Boolean(loan);
  const loanCurrency = loan?.currency || state.currency;
  /* DAS DARLEHEN IM GELDGERUEST (Critique R24 G4-Budget-P1-1): zwoelf Felder
   * standen offen untereinander, 850px. Jetzt zuerst, was das Darlehen
   * ausmacht - Richtung und Gegenueber, Zinsart, Betrag (Zeichen der Waehrung
   * im Feld) und Raten, Start und Faelligkeit -, dahinter "Weitere Angaben"
   * mit Titel, Konto, Waehrung und Notizen. Offen, sobald eines davon einen
   * Wert traegt (auch eine fremde Waehrung). */
  const foreign = loanCurrency !== state.currency;
  const more = Boolean(loan?.title || loan?.notes || loan?.account_id) || foreign;
  return `
    ${loanIdentityFieldsHtml(loan)}
    <div class="form-grid-2" id="lm-manual-fields">
      <div class="form-group">
        <label class="form-label" for="lm-amount">${t('budget.loanAmountLabel')}${REQUIRED_MARK}</label>
        ${amountFieldHtml({ id: 'lm-amount', currency: loanCurrency, value: loan ? loan.total_amount : '' })}
      </div>
      <div class="form-group">
        <label class="form-label" for="lm-installments">${t('budget.loanInstallmentsLabel')}${REQUIRED_MARK}</label>
        <input type="number" class="form-input" id="lm-installments" step="1" min="1" max="360"
               inputmode="numeric" value="${loan?.installment_count ?? ''}" required>
      </div>
    </div>
    ${loanInterestFieldsHtml(loan)}
    <div class="form-grid-2">
    <div class="form-group">
      <label class="form-label" for="lm-start">${t('budget.loanStartMonthLabel')}${REQUIRED_MARK}</label>
      <input type="month" class="form-input" id="lm-start" value="${esc(loan?.start_month ?? startMonth)}" required>
    </div>
    ${/* Faelligkeitstag (#1631): optional. Leer = kein Tag, die Rate wird wie
        * bisher auf den Tag des Abhakens gebucht. */ ''}
    <div class="form-group">
      <label class="form-label" for="lm-due-day">${t('budget.loanDueDayLabel')}</label>
      <input type="number" class="form-input" id="lm-due-day" step="1" min="1" max="31"
             inputmode="numeric" value="${loan?.due_day ?? ''}" aria-describedby="lm-due-day-hint">
      <p class="form-hint budget-loan-hint" id="lm-due-day-hint">${t('budget.loanDueDayHint')}</p>
    </div>
    </div>
    ${isEdit ? '' : `
    <div class="form-group">
      <label class="form-label" for="lm-paid">${t('budget.loanPaidInstallmentsLabel')}</label>
      <input type="number" class="form-input" id="lm-paid" step="1" min="0"
             inputmode="numeric" value="0">
      <p class="form-hint budget-loan-hint">${t('budget.loanPaidInstallmentsHint')}</p>
    </div>`}
    ${advancedSection(`
    ${loanTitleFieldHtml(loan)}
    ${loanAccountFieldHtml(loan)}
    ${loanCurrencyFieldsHtml(loan)}
    <div class="form-group">
      <label class="form-label" for="lm-notes">${t('budget.loanNotesLabel')}</label>
      <textarea class="form-input" id="lm-notes" rows="3" maxlength="1000">${esc(loan?.notes ?? '')}</textarea>
    </div>`, { hint: t('budget.loanMoreDetailsHint'), open: more })}`;
}

/** Verhalten zu loanFormFieldsHtml() - ebenfalls die eine Stelle für beide Dialoge. */
function wireLoanFormFields(panel) {
  wireLoanDirectionField(panel);
  wireLoanCurrencyFields(panel);
  // Erst das Feld der gezahlten Raten, dann die Zinsfelder: die Vorschau meldet
  // ihre Laufzeit schon beim ersten Durchlauf.
  const paid = wireLoanPaidInstallmentsField(panel);
  wireLoanInterestFields(panel, { onTerm: paid.setTerm });
}

const LOAN_SAVE_FAILED = 'budget.loanSaveFailed';

/**
 * Absage von POST/PUT /budget/loans -> Feld und Satz (#1656).
 *
 * Der Server nennt zu jeder 400 des Formulars einen `reason`
 * (server/routes/budget/loans.js). Hier steht, an welches Feld die Absage
 * gehoert und welcher Satz der Oberflaeche sie sagt - bis dahin kam der
 * englische Satz des Servers als Toast, in jeder Sprache. Dieselbe Mechanik wie
 * in category-manager.js und shopping.js: die Seite liest ihren Grund selbst;
 * REFUSAL_MESSAGES fuehrt nur, was fuer jede Seite dasselbe heisst.
 *
 * Mehrere Felder = das erste, das gerade sichtbar ist (ohne Zins die
 * Ratenanzahl, mit Zins die Tilgung). `null` = kein Feld, der Satz kommt als
 * Toast. Eine Map, damit ein Grund wie `__proto__` nichts findet.
 *
 * Ein dritter Eintrag ist der Satz, der die Grenze nennt (#1668): er gilt,
 * wenn die Absage sie als `max` mitbringt - 360 Raten, 600 Monate Laufzeit
 * oder die Raten, die das Darlehen hat. Die Zahl kommt vom Server, damit sie
 * hier nicht ein zweites Mal steht.
 * test:budget-ui haelt die Liste deckungsgleich mit den Gruenden des Servers.
 */
const LOAN_REFUSALS = new Map([
  ['loan_title_invalid', ['#lm-title', 'budget.loanTitleInvalid']],
  ['loan_borrower_invalid', ['#lm-borrower', 'budget.loanBorrowerRequired']],
  ['loan_start_month_invalid', ['#lm-start', 'budget.loanStartMonthRequired']],
  ['loan_notes_invalid', ['#lm-notes', 'budget.loanNotesInvalid']],
  ['loan_amount_invalid', ['#lm-amount', 'budget.validAmountRequired']],
  ['loan_installments_invalid', ['#lm-installments', 'budget.loanInstallmentsRequired', 'budget.loanInstallmentsRange']],
  ['loan_principal_invalid', ['#lm-principal', 'budget.loanPrincipalRequired']],
  ['loan_rate_invalid', ['#lm-fixed-rate', 'budget.loanRateRequired']],
  ['loan_repayment_invalid', ['#lm-initial-repayment', 'budget.loanRepaymentRequired']],
  ['loan_fixed_period_invalid', ['#lm-fixed-period', 'budget.loanFixedPeriodRequired']],
  ['loan_followup_rate_invalid', ['#lm-followup-rate', 'budget.loanRateRequired']],
  // Dieselben zwei Saetze, die die Vorschau unter den Zinsfeldern zeigt.
  ['loan_not_amortizing', ['#lm-initial-repayment', 'budget.loanPreviewInvalid']],
  ['loan_term_too_long', ['#lm-initial-repayment', 'budget.loanPreviewInvalid', 'budget.loanTermTooLong']],
  ['loan_currency_invalid', ['#lm-currency', 'budget.loanCurrencyInvalid']],
  ['loan_exchange_rate_invalid', ['#lm-exchange-rate', 'budget.loanExchangeRateRequired']],
  ['loan_account_invalid', ['#lm-account', 'budget.accountNotFound']],
  ['loan_due_day_invalid', ['#lm-due-day', 'budget.loanDueDayInvalid']],
  ['loan_paid_installments_invalid', ['#lm-paid', 'budget.loanPaidInstallmentsInvalid']],
  ['loan_paid_installments_exceed', ['#lm-paid', 'budget.loanPaidInstallmentsTooMany', 'budget.loanPaidInstallmentsMax']],
  ['loan_term_below_paid', ['#lm-installments, #lm-initial-repayment', 'budget.loanTermBelowPaid']],
  // Aus dem Dialog nicht erreichbar (er schickt nur gueltige Werte) - ohne Feld.
  ['loan_direction_invalid', [null, LOAN_SAVE_FAILED]],
  ['loan_interest_mode_invalid', [null, LOAN_SAVE_FAILED]],
  ['loan_interest_fields_required', [null, LOAN_SAVE_FAILED]],
]);

/**
 * Was der Darlehens-Dialog zu einem fehlgeschlagenen Speichern sagt (#1656).
 * Nie der Satz des Servers: eine 400 bekommt den Satz ihres Grundes oder den
 * allgemeinen des Dialogs, alles andere den Satz der App (errorSentence).
 *
 * @param {unknown} err
 * @returns {{ fields: string|null, message: string }}
 */
function loanSaveError(err) {
  return refusalSentence(err, { refusals: LOAN_REFUSALS, statuses: [400], fallback: LOAN_SAVE_FAILED });
}

/**
 * Die Grenze, die eine Absage nennt - nur eine ganze Zahl ab 0 wird zum Satz.
 * @returns {number|null}
 */
function refusalMax(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Der Satz zu einem Eintrag aus LOAN_REFUSALS/BUDGET_REFUSALS: mit Grenze, wo
 * der Eintrag einen Satz dafuer hat und die Grenze bekannt ist.
 */
function refusalText([, key, keyWithMax], max) {
  const limit = refusalMax(max);
  return keyWithMax && limit !== null ? t(keyWithMax, { max: limit }) : t(key);
}

/**
 * Fehler -> Feld und Satz, fuer den Darlehens-Dialog und den Rest der Seite
 * (#1656, #1668). Nie der Satz des Servers: eine Absage (`statuses`) bekommt
 * den Satz ihres Grundes oder `fallback`, alles andere den Satz der App.
 *
 * @param {unknown} err
 * @param {{ refusals: Map<string, Array>, statuses: number[], fallback: string }} options
 * @returns {{ fields: string|null, message: string }}
 */
function refusalSentence(err, { refusals, statuses, fallback }) {
  const status = err?.status;
  if (statuses.includes(status)) {
    const entry = refusals.get(err.data?.reason);
    return entry
      ? { fields: entry[0], message: refusalText(entry, err.data?.max) }
      : { fields: null, message: t(fallback) };
  }
  // Der Satz der App, nie der des Servers (#1909): offline und eine Absage
  // (403) ueber errorSentence, "nicht gefunden", Serverfehler und kein Netz
  // ueber dieselbe Zuordnung wie ein Ladefehler. Jeder andere Status (409 ohne
  // Grund, 429, ein Wurf ohne Antwort) bekommt den Satz dieser Stelle.
  if (status === 0 || status === 403) return { fields: null, message: errorSentence(err, fallback) };
  const known = status === 404 || status >= 500 || !navigator.onLine;
  return { fields: null, message: (known && loadErrorSentence(err)) || t(fallback) };
}

const BUDGET_FAILED = 'common.errorOccurred';
const BUDGET_SAVE_FAILED = 'budget.saveFailed';

/**
 * Absage der uebrigen Budget-Routen -> Feld und Satz (#1668).
 *
 * Dieselbe Mechanik wie LOAN_REFUSALS, fuer alles ausserhalb des
 * Darlehens-Formulars: Buchung, Serie, Konto, Kategorie, Rate. Bis dahin
 * schrieben 13 Stellen dieser Seite `err.data.error` in einen Toast - den Satz
 * des Servers, englisch oder deutsch, in jeder Sprache.
 *
 * Ein Grund kann in mehreren Dialogen ankommen (der Betrag einer Buchung beim
 * Bearbeiten und beim Verbuchen): die Felder aller Dialoge stehen nebeneinander,
 * gezeigt wird am ersten, das der offene Dialog hat. `null` oder kein Dialog =
 * Toast. Was aus der Oberflaeche nicht erreichbar ist (sie schickt nur gueltige
 * Werte), bekommt den allgemeinen Satz. test:budget-ui haelt die Liste
 * deckungsgleich mit den Gruenden des Servers.
 */
const BUDGET_REFUSALS = new Map([
  // Buchung und Serie (server/routes/budget/entries.js)
  ['entry_title_invalid', ['#bm-title', 'common.titleRequired']],
  ['entry_amount_invalid', ['#bm-amount, #cb-amount, #bt-amount', 'budget.validAmountRequired']],
  ['entry_amount_exceeds_loan', ['#bm-amount', 'budget.amountExceedsLoanRemaining']],
  ['entry_category_invalid', ['#bm-category', 'budget.categoryRequired']],
  ['entry_subcategory_invalid', ['#bm-subcategory', 'budget.subcategoryRequired']],
  ['entry_date_invalid', ['#bm-date, #cb-date', 'calendar.invalidDate']],
  ['entry_start_date_invalid', ['#bm-date', 'calendar.invalidDate']],
  ['entry_account_invalid', ['#bm-account', 'budget.accountNotFound']],
  ['entry_responsible_invalid', [null, 'budget.responsibleNotMember']],
  ['series_start_too_early', ['#bm-date', 'budget.seriesStartTooEarly']],
  ['entry_recurrence_invalid', ['#bm-interval', BUDGET_SAVE_FAILED]],
  ['entry_interval_count_invalid', ['#bm-interval-count', BUDGET_SAVE_FAILED]],
  ['series_end_refused', [null, BUDGET_SAVE_FAILED]],
  ['entry_not_recurring', [null, BUDGET_FAILED]],
  ['entry_already_booked', [null, BUDGET_FAILED]],
  // Transfers (transfers.js and linked entry guards)
  ['transfer_invalid', [null, BUDGET_SAVE_FAILED]],
  ['transfer_currency_mismatch', ['#bt-to, #bm-account', 'budget.transferCurrencyMismatch']],
  ['transfer_account_archived', ['#bt-from, #bt-to, #bm-account', 'budget.transferAccountArchived']],
  ['transfer_series_required', [null, BUDGET_SAVE_FAILED]],
  // Konto (accounts.js)
  ['account_name_invalid', ['#am-name', 'common.titleRequired']],
  ['account_balance_invalid', ['#am-balance', 'budget.validAmountRequired']],
  ['account_credit_limit_invalid', ['#am-credit-limit', 'budget.validAmountRequired']],
  ['account_credit_bank_invalid', ['#am-credit-bank', BUDGET_SAVE_FAILED]],
  ['account_type_invalid', ['#am-type', BUDGET_SAVE_FAILED]],
  ['account_has_transfers', [null, 'budget.accountHasTransfers']],
  ['account_color_invalid', [null, BUDGET_SAVE_FAILED]],
  ['account_currency_invalid', [null, 'budget.loanCurrencyInvalid']],
  // Kategorie aus dem Buchungsdialog (categories.js) - die Saetze der Verwaltung.
  ['category_name_invalid', [null, 'common.nameRequired']],
  ['subcategory_name_invalid', [null, 'common.nameRequired']],
  ['category_type_invalid', [null, BUDGET_SAVE_FAILED]],
  ['category_exists', [null, 'category.errorExists']],
  ['subcategory_exists', [null, 'category.errorSubExists']],
  // Rate eines Darlehens (loans.js, ausserhalb des Formulars)
  ['loan_settled', [null, 'budget.loanAlreadyPaid']],
  ['loan_installment_paid', [null, 'budget.loanInstallmentAlreadyPaid']],
  ['loan_payment_amount_invalid', [null, 'budget.validAmountRequired']],
  ['loan_payment_amount_exceeds', [null, 'budget.amountExceedsLoanRemaining']],
  ['loan_payment_date_invalid', [null, 'calendar.invalidDate']],
  ['loan_payment_installment_invalid', [null, BUDGET_FAILED]],
  ['loan_payment_rate_unavailable', ['#bm-amount', 'budget.loanPaymentRateUnavailable']],
]);

/**
 * Was die Budget-Seite zu einem fehlgeschlagenen Aufruf sagt (#1668). Ein Grund
 * zaehlt an einer 400 und an einer 409 (Kategorie gibt es schon, Rate schon
 * bezahlt).
 *
 * @param {unknown} err
 * @param {string} [fallback] - Satz fuer eine Absage ohne bekannten Grund
 * @returns {{ fields: string|null, message: string }}
 */
function budgetError(err, fallback = BUDGET_FAILED) {
  return refusalSentence(err, { refusals: BUDGET_REFUSALS, statuses: [400, 409], fallback });
}

/**
 * Das erste der genannten Felder, das der Dialog hat und das sichtbar ist. Ein
 * Feld, das nicht mehr im Dokument haengt (der Dialog ist inzwischen zu), zaehlt
 * nicht - die Meldung daran saehe niemand.
 */
function refusalField(panel, fields) {
  if (!panel || !fields) return null;
  return [...panel.querySelectorAll(fields)]
    .find((el) => el.isConnected !== false && !el.closest('[hidden]')) ?? null;
}

/**
 * Zeigt den Fehler am Feld des offenen Dialogs, wenn die Absage eines nennt -
 * sonst als Toast.
 *
 * @param {unknown} err
 * @param {{ panel?: Element|null, fallback?: string }} [options]
 */
function showBudgetError(err, { panel = null, fallback = BUDGET_FAILED } = {}) {
  const { fields, message } = budgetError(err, fallback);
  const input = refusalField(panel, fields);
  if (input) reportFieldError(input, message);
  else window.yuvomi?.showToast(message, 'danger');
}

/** Zeigt die Absage am Feld, wenn es eines gibt und es sichtbar ist - sonst als Toast. */
function showLoanSaveError(panel, err) {
  const { fields, message } = loanSaveError(err);
  const input = refusalField(panel, fields);
  if (input) reportFieldError(input, message);
  else window.yuvomi?.showToast(message, 'danger');
}

/**
 * Prueft "Bereits gezahlte Raten" am Feld, bevor etwas gesendet wird (#1656).
 * `null` = das Feld gibt es nicht (Bearbeiten) oder es ist leer - der Server
 * behandelt beides als "nichts nachtragen".
 *
 * @returns {{ value: number|null }|{ invalid: true }}
 */
function readPaidInstallments(panel) {
  const field = panel.querySelector('#lm-paid');
  // Ein type=number-Feld liefert '' auch fuer Unlesbares ("abc", "1e"); das
  // sagt validity.badInput - ein leeres Feld ist dagegen gueltig.
  if (!field || (field.value.trim() === '' && !field.validity?.badInput)) return { value: null };
  const value = Number(field.value);
  if (field.value.trim() === '' || !Number.isInteger(value) || value < 0) {
    reportFieldError(field, t('budget.loanPaidInstallmentsInvalid'));
    return { invalid: true };
  }
  return { value };
}

/**
 * Prueft den Faelligkeitstag am Feld, bevor etwas gesendet wird (#1631).
 * Leer ist gueltig und heisst "kein Tag" - als `null`, damit ein Bearbeiten den
 * Tag auch wieder wegnehmen kann.
 *
 * @returns {{ value: number|null }|{ invalid: true }}
 */
function readDueDay(panel) {
  const field = panel.querySelector('#lm-due-day');
  // Wie bei den gezahlten Raten: ein type=number-Feld liefert '' auch fuer
  // Unlesbares, das sagt validity.badInput.
  if (!field || (field.value.trim() === '' && !field.validity?.badInput)) return { value: null };
  const value = Number(field.value);
  if (field.value.trim() === '' || !Number.isInteger(value) || value < 1 || value > 31) {
    reportFieldError(field, t('budget.loanDueDayInvalid'));
    return { invalid: true };
  }
  return { value };
}

/**
 * Mit Zins leitet der Server die Laufzeit ab. Die Vorschau liefert genau diese
 * Zahl - hier wird sie fuer den Koerper gefragt, der gleich gespeichert wird,
 * statt eine zweite Zinsformel im Client zu fuehren oder sich auf eine Vorschau
 * zu verlassen, die noch unterwegs sein kann. Kennt die Vorschau keine Laufzeit
 * (Angaben tilgen nicht, Netz weg), entscheidet der Server - seine Absage
 * landet ueber LOAN_REFUSALS am selben Feld.
 *
 * @returns {Promise<number|null>}
 */
async function loanTermFromPreview(body) {
  try {
    const { data } = await api.post('/budget/loans/preview', body);
    return data?.ok && Number.isInteger(data.total_months) ? data.total_months : null;
  } catch {
    return null;
  }
}

async function saveLoanFromPanel(panel, saveBtn, { loan = null, closeAfterSave = false } = {}) {
  if (readOnly()) return;
  const isEdit = Boolean(loan);
  const borrower = panel.querySelector('#lm-borrower').value.trim();
  const title = panel.querySelector('#lm-title').value.trim() || borrower;
  const start_month = panel.querySelector('#lm-start').value;
  const notes = panel.querySelector('#lm-notes').value.trim();
  const mode = panel.querySelector('#lm-interest-mode')?.value ?? 'none';

  if (!borrower) {
    reportFieldError(panel.querySelector('#lm-borrower'), t('budget.loanBorrowerRequired'));
    return;
  }
  if (!/^\d{4}-\d{2}$/.test(start_month)) {
    reportFieldError(panel.querySelector('#lm-start'), t('budget.loanStartMonthRequired'));
    return;
  }

  // Währung je Darlehen (#582): Der Kurs zählt nur bei einer abweichenden Währung;
  // sonst schickt der Client gar keinen, damit der Server ihn auf 1 normalisiert.
  const currency = panel.querySelector('#lm-currency')?.value || state.currency;
  let exchange_rate = 1;
  if (currency !== state.currency) {
    exchange_rate = parseFloat(panel.querySelector('#lm-exchange-rate').value);
    if (!Number.isFinite(exchange_rate) || exchange_rate <= 0) {
      reportFieldError(panel.querySelector('#lm-exchange-rate'), t('budget.loanExchangeRateRequired'));
      return;
    }
  }

  let body;
  if (mode === 'none') {
    const total_amount = parseAmountInput(panel.querySelector('#lm-amount').value);
    const installment_count = parseInt(panel.querySelector('#lm-installments').value, 10);
    // Gegen die Darlehenswährung, nicht gegen die des Budgets: ein Darlehen in
    // JPY rastert in ganzen Yen, auch wenn der Haushalt in EUR rechnet.
    if (rejectAmount(panel.querySelector('#lm-amount'), currency, {
      original: loan?.total_amount ?? null,
      originalCurrency: loan?.currency || (loan ? state.currency : null),
    })) return;
    if (!Number.isInteger(installment_count) || installment_count < 1) {
      reportFieldError(panel.querySelector('#lm-installments'), t('budget.loanInstallmentsRequired'));
      return;
    }
    const paid = readPaidInstallments(panel);
    if (paid.invalid) return;
    if (paid.value !== null && paid.value > installment_count) {
      reportFieldError(panel.querySelector('#lm-paid'), t('budget.loanPaidInstallmentsMax', { max: installment_count }));
      return;
    }
    body = { borrower, title, start_month, notes, interest_mode: 'none', total_amount, installment_count };
    if (paid.value !== null) body.paid_installments = paid.value;
  } else {
    const principal = parseAmountInput(panel.querySelector('#lm-principal').value);
    const fixed_rate = parseFloat(panel.querySelector('#lm-fixed-rate').value);
    const initial_repayment_rate = parseFloat(panel.querySelector('#lm-initial-repayment').value);
    if (!String(panel.querySelector('#lm-principal').value ?? '').trim()) {
      reportFieldError(panel.querySelector('#lm-principal'), t('budget.loanPrincipalRequired'));
      return;
    }
    if (rejectAmount(panel.querySelector('#lm-principal'), currency, {
      original: loan?.interest?.principal ?? null,
      originalCurrency: loan?.currency || (loan ? state.currency : null),
    })) return;
    if (isNaN(fixed_rate) || fixed_rate < 0 || fixed_rate > 100) {
      reportFieldError(panel.querySelector('#lm-fixed-rate'), t('budget.loanRateRequired'));
      return;
    }
    if (isNaN(initial_repayment_rate) || initial_repayment_rate <= 0 || initial_repayment_rate > 100) {
      reportFieldError(panel.querySelector('#lm-initial-repayment'), t('budget.loanRepaymentRequired'));
      return;
    }
    body = { borrower, title, start_month, notes, interest_mode: mode, principal, fixed_rate, initial_repayment_rate };
    if (mode === 'fixed_then_variable') {
      const fixed_period_months = parseInt(panel.querySelector('#lm-fixed-period').value, 10);
      const followup_rate = parseFloat(panel.querySelector('#lm-followup-rate').value);
      if (!Number.isInteger(fixed_period_months) || fixed_period_months < 1 || fixed_period_months > 600) {
        reportFieldError(panel.querySelector('#lm-fixed-period'), t('budget.loanFixedPeriodRequired'));
        return;
      }
      if (isNaN(followup_rate) || followup_rate < 0 || followup_rate > 100) {
        reportFieldError(panel.querySelector('#lm-followup-rate'), t('budget.loanRateRequired'));
        return;
      }
      body.fixed_period_months = fixed_period_months;
      body.followup_rate = followup_rate;
    }
    const paid = readPaidInstallments(panel);
    if (paid.invalid) return;
    if (paid.value !== null) body.paid_installments = paid.value;
  }
  const dueDay = readDueDay(panel);
  if (dueDay.invalid) return;
  body.due_day = dueDay.value;
  body.currency = currency;
  body.exchange_rate = exchange_rate;
  // Richtung (#638) und Konto: der Server leitet daraus Vorzeichen, Kategorie und
  // Kontobelastung der Raten ab. Fehlt der Konto-Block (kein Konto angelegt), wird
  // account_id gar nicht mitgeschickt, damit ein PUT die Zuordnung nicht löscht.
  body.direction = panel.querySelector('#lm-direction')?.value === 'borrowed' ? 'borrowed' : 'lent';
  const accountSel = panel.querySelector('#lm-account');
  if (accountSel) body.account_id = accountSel.value === '' ? null : parseInt(accountSel.value, 10);

  const saveLabel = isEdit ? t('common.save') : t('common.add');
  // Vor der ersten Anfrage: geschlossen wird nur dieser Dialog (#1997).
  const modalContext = captureModalContext();
  saveBtn.disabled = true;
  saveBtn.textContent = '…';
  // Gezahlte Raten gegen die abgeleitete Laufzeit (#1656) - nur wo es etwas zu
  // pruefen gibt, und erst bei gesperrtem Knopf: die Frage geht an den Server.
  if (mode !== 'none' && body.paid_installments > 0) {
    const term = await loanTermFromPreview(body);
    if (term !== null && body.paid_installments > term) {
      saveBtn.disabled = false;
      saveBtn.textContent = saveLabel;
      reportFieldError(panel.querySelector('#lm-paid'), t('budget.loanPaidInstallmentsMax', { max: term }));
      return;
    }
  }
  try {
    if (isEdit) {
      await api.put(`/budget/loans/${loan.id}`, body);
    } else {
      await api.post('/budget/loans', body);
    }
    await reloadAfterSave(() => reloadMonth());
    if (closeAfterSave) closeModal({ force: true, context: modalContext });
    renderBody();
    window.yuvomi?.showToast(isEdit ? t('budget.loanSavedToast') : t('budget.loanAddedToast'), 'success');
  } catch (err) {
    saveBtn.disabled = false;
    saveBtn.textContent = saveLabel;
    showLoanSaveError(panel, err);
  }
}

function openLoanModal(loan = null) {
  if (readOnly()) return;
  const isEdit = Boolean(loan);
  const content = `
    ${loanFormFieldsHtml(loan, { startMonth: todayKey().slice(0, 7) })}
    <div class="modal-panel__footer modal-panel__footer--plain">
      <div></div>
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="lm-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="lm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('budget.editLoan') : t('budget.newLoan'),
    initialFocus: isEdit ? 'edit' : 'first-field',
    content,
    // 520 statt 400 (R17, E6): achtzehn Felder, darunter Zweierreihen - im
    // 400er-Blatt (innen 366) fielen die Paare einspaltig und der Dialog
    // wurde ein Formularstapel.
    size: 'md',
    onSave(panel) {
      wireLoanFormFields(panel);
      panel.querySelector('#lm-cancel').addEventListener('click', closeModal);
      panel.querySelector('#lm-save').addEventListener('click', async () => {
        const saveBtn = panel.querySelector('#lm-save');
        await saveLoanFromPanel(panel, saveBtn, { loan, closeAfterSave: true });
      });
    },
  });
}

async function markLoanPayment(id) {
  if (readOnly()) return;
  const loan = state.loans.loans.find((item) => item.id === id);
  if (!loan?.next_installment_number) return;
  const paidDate = loanPaymentDate(loan);
  // Die Bestaetigung nennt das Datum (#1631): gebucht wird ohne Dialog, und mit
  // Faelligkeitstag ist es nicht der Tag, an dem getippt wurde.
  const booked = t('budget.loanPaymentAddedOnToast', { date: dateText(paidDate) });
  try {
    const res = await api.post(`/budget/loans/${id}/payments`, {
      installment_number: loan.next_installment_number,
      amount: loan.next_installment_number === loan.installment_count
        ? loan.remaining_amount
        : Math.min(loan.installment_amount, loan.remaining_amount),
      paid_date: paidDate,
    });
    const paymentId = res.data?.payment?.id;
    await reloadAfterSave(() => reloadMonth());
    renderBody();
    vibrate(30);

    // Undo wie bei Löschungen: die eine Geld-Aktion, die eine Verpflichtung
    // *erzeugt*, bekommt dasselbe 5-Sekunden-Netz — Rücknahme löscht die Rate.
    if (paymentId) {
      window.yuvomi?.showToast(booked, 'default', 5000, async () => {
        try {
          await api.delete(`/budget/loans/${id}/payments/${paymentId}`);
          await reloadMonth();
          renderBody();
        } catch (err) {
          showBudgetError(err);
        }
      });
    } else {
      window.yuvomi?.showToast(booked, 'success');
    }
  } catch (err) {
    showBudgetError(err);
  }
}

async function deleteLoan(id) {
  if (readOnly()) return;
  const loan = state.loans.loans.find((item) => item.id === id);
  if (!loan) return;

  state.loans.loans = state.loans.loans.filter((item) => item.id !== id);
  renderBody();

  scheduleUndoableDelete({
    message: t('budget.loanDeletedToast'),
    commit: async ({ keepalive }) => {
      await api.delete(`/budget/loans/${id}`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      await reloadMonth();
      renderBody();
    },
    restore: (err) => {
      state.loans.loans = [...state.loans.loans, loan];
      renderBody();
      if (err) showBudgetError(err);
    },
  });
}

async function deleteLoanPayment(loanId, paymentId) {
  if (readOnly()) return;
  const loan = state.loans.loans.find((item) => item.id === loanId);
  const payment = loan?.payments?.find((item) => item.id === paymentId);

  if (loan && payment) {
    loan.payments = loan.payments.filter((item) => item.id !== paymentId);
    renderBody();
  }

  scheduleUndoableDelete({
    message: t('budget.deletedToast'),
    commit: async ({ keepalive }) => {
      await api.delete(`/budget/loans/${loanId}/payments/${paymentId}`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      await reloadMonth();
      renderBody();
    },
    restore: (err) => {
      if (loan && payment) {
        loan.payments = [...(loan.payments || []), payment];
        renderBody();
      }
      if (err) showBudgetError(err);
    },
  });
}

// --------------------------------------------------------
// Eintrag löschen
// --------------------------------------------------------

/**
 * Erwartete Buchung verbuchen (#637).
 *
 * Betrag und Datum stehen im Dialog, weil ihre Abweichung der Anlass ist: der
 * Dienst bucht am 3. statt am 1. ab, und 19,99 statt 20,00. Ein reines
 * Bestaetigen haette die Diskrepanz zum Kontoauszug bestehen lassen.
 */
async function openConfirmBookingModal(id) {
  if (readOnly()) return;
  const entry = state.entries.find((e) => e.id === id);
  if (!entry) return;

  const absAmount = Math.abs(entry.amount);
  const currency = entry.transfer_entry_id ? (state.accounts.find(account => account.id === entry.account_id)?.currency || state.currency) : state.currency;
  const content = `
    <div class="form-group">
      <p class="form-hint">${esc(t('budget.confirmHint'))}</p>
    </div>
    <div class="form-group">
      <label class="form-label" for="cb-amount">${t('budget.amountLabel')}${REQUIRED_MARK}</label>
      <input class="form-input" id="cb-amount"${amountInputAttrs(currency, absAmount)} required>
    </div>
    <div class="form-group">
      <label class="form-label" for="cb-date">${t('budget.dateLabel')}${REQUIRED_MARK}</label>
      <yuvomi-datepicker type="date" id="cb-date" required value="${esc(entry.date)}"></yuvomi-datepicker>
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <button class="btn btn--secondary" id="cb-cancel">${t('common.cancel')}</button>
      <button class="btn btn--primary" id="cb-save">${t('budget.confirmAction')}</button>
    </div>`;

  openSharedModal({
    title: t('budget.confirmTitle'),
    content,
    size: 'sm',
    onSave(panel) {
      panel.querySelector('#cb-cancel').addEventListener('click', closeModal);
      panel.querySelector('#cb-save').addEventListener('click', async () => {
        if (readOnly()) return;
        const amountEl = panel.querySelector('#cb-amount');
        if (rejectAmount(amountEl, currency, { original: absAmount })) return;
        const value = parseAmountInput(amountEl.value);
        const date = panel.querySelector('#cb-date').value;
        const modalContext = captureModalContext();
        try {
          await api.patch(`/budget/${id}/confirm`, { amount: value, date: date || undefined });
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadMonth());
          renderBody();
          refocusAfterRender();
          window.yuvomi?.showToast(t('budget.confirmSaved'), 'success');
        } catch (err) {
          showBudgetError(err, { panel, fallback: BUDGET_SAVE_FAILED });
        }
      });
    },
  });
}

/* DIE BILANZ RECHNET MIT, WAS DIE LISTE SCHON ZEIGT (Re-Critique 2026-09-27,
 * A5 P3). Loeschen nahm die Zeile sofort aus der Liste, aber Saldo, Ein/Aus und
 * Kategorien blieben bis zum Commit (5 s Undo-Fenster) auf dem alten Wert - zwei
 * Aussagen ueber denselben Monat, die sich widersprachen. `sign` -1 rechnet die
 * Buchungen heraus, +1 (Undo) wieder hinein. Dieselben Regeln wie der Server
 * (`GET /budget/summary`): offene Buchungen (`is_pending`) zaehlen nur im
 * Offen-Hinweis, und nur Buchungen des Monats der Bilanz zaehlen - ein Undo
 * nach dem Blaettern rechnet nichts in den falschen Monat. Nach dem Commit
 * kommt ohnehin der Serverstand. Gibt eine neue Bilanz zurueck. */
function summaryWith(summary, entries, sign) {
  if (!summary) return summary;
  const round = (n) => Math.round(n * 1e6) / 1e6;
  const next = {
    ...summary,
    byCategory: (summary.byCategory ?? []).map((row) => ({ ...row })),
    pending: summary.pending ? { ...summary.pending } : summary.pending,
  };
  for (const e of entries) {
    const amount = Number(e?.amount);
    if (!Number.isFinite(amount) || e.transfer_entry_id) continue;
    if (summary.month && String(e.date ?? '').slice(0, 7) !== summary.month) continue;
    const income = amount > 0 ? amount : 0;
    const expenses = amount < 0 ? amount : 0;
    if (e.is_pending) {
      if (!next.pending) continue;
      next.pending.count = Math.max(0, (next.pending.count || 0) + sign);
      next.pending.income = round((next.pending.income || 0) + sign * income);
      next.pending.expenses = round((next.pending.expenses || 0) + sign * expenses);
      continue;
    }
    next.income = round((next.income || 0) + sign * income);
    next.expenses = round((next.expenses || 0) + sign * expenses);
    next.balance = round((next.balance || 0) + sign * amount);
    let row = next.byCategory.find((r) => r.category === e.category);
    if (!row && sign > 0) {
      row = { category: e.category, income: 0, expenses: 0, total: 0 };
      next.byCategory.push(row);
    }
    if (!row) continue;
    row.income = round((row.income || 0) + sign * income);
    row.expenses = round((row.expenses || 0) + sign * expenses);
    row.total = round((row.total || 0) + sign * amount);
  }
  // Eine Kategorie ohne Buchung liefert der Server nicht - das Diagramm auch nicht.
  next.byCategory = next.byCategory.filter((r) => r.income !== 0 || r.expenses !== 0 || r.transfers > 0);
  return next;
}

async function deleteEntry(id) {
  if (readOnly()) return;
  const entry = findEntry(id);
  if (entry?.transfer_entry_id) {
    let route = `/budget/${id}`;
    // Die Serie geht, wenn der Anker geloescht wird (Server: deleteTransfer) oder
    // ein Vorkommen mit "Gesamte Serie" - die Frage folgt dem, was geloescht wird.
    // Ein Vorkommen traegt is_recurring = 0 (#1790).
    let deletesSeries = Boolean(entry.is_recurring);
    if (entry.recurrence_parent_id) {
      const scope = await recurringChoiceModal({ title: t('budget.recurringSeriesScope'), thisLabel: t('budget.recurringThisOnly'), seriesLabel: t('budget.recurringEntireSeries'), seriesDanger: true });
      if (scope === null) return;
      if (scope === 'series') route += '/series';
      deletesSeries = scope === 'series';
    }
    const prompt = t(deletesSeries ? 'budget.transferDeleteSeriesConfirm' : 'budget.transferDeleteConfirm');
    if (!await confirmOverModal(prompt, { confirmLabel: t('common.delete'), danger: true, detail: t('budget.transferDeleteConfirmDetail') })) return;
    try { await api.delete(route); await reloadMonth(); renderBody(); refocusAfterRender(); }
    catch (err) { showBudgetError(err, { fallback: BUDGET_SAVE_FAILED }); }
    return;
  }
  // Aus der Suche heraus kann die Buchung in einem anderen Monat liegen - dann
  // aendert ihr Loeschen die Bilanz dieses Monats nicht.
  const inMonth = state.entries.some((e) => e.id === id);

  if (entry && (entry.is_recurring || entry.recurrence_parent_id)) {
    // #1544: die Serie haengt an ihrer ersten Buchung (ohne recurrence_parent_id,
    // seit #1035 per `budget_series.anchor_id` mit ON DELETE CASCADE). Loescht
    // "Nur dieser Eintrag" genau diese Buchung, endet die ganze Serie: die
    // angelegten Vorkommen bleiben als Einzelbuchungen (ON DELETE SET NULL),
    // kuenftige Monate bleiben leer. Das Verhalten bleibt, der Dialog sagt es.
    const isSeriesStart = Boolean(entry.is_recurring) && !entry.recurrence_parent_id;
    const scope = await recurringChoiceModal({
      title: t('budget.recurringSeriesScope'),
      thisLabel: t('budget.recurringThisOnly'),
      seriesLabel: t('budget.recurringEntireSeries'),
      seriesDanger: true,
      note: isSeriesStart ? t('budget.recurringDeleteFirstHint') : '',
    });
    if (scope === null) return;
    if (scope === 'series') { await deleteEntrySeries(id); return; }
  }

  state.entries = state.entries.filter((e) => e.id !== id);
  if (state.ledgerResults) state.ledgerResults = state.ledgerResults.filter((e) => e.id !== id);
  // Auch im Konto-Drilldown genau: der Server loescht genau diese eine
  // Buchung, und sie steht in der Liste; die Bilanz ist die des Kontos.
  if (entry && inMonth) state.summary = summaryWith(state.summary, [entry], -1);
  // Der Zustand ist schon geaendert: ein Neuzeichnen, das dem Ausklappen
  // zuvorkommt, zeigt dasselbe Ergebnis nur ohne die Bewegung.
  collapseEntryThenRedraw(id);
  vibrate([30, 50, 30]);

  scheduleUndoableDelete({
    message: t('budget.deletedToast'),
    commit: async ({ keepalive }) => {
      await api.delete(`/budget/${id}`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      await reloadMonth();
      renderBody();
    },
    restore: (err) => {
      // Nur in den Monat zurueck, aus dem sie kam: nach dem Blaettern zeigt
      // die Liste einen anderen Monat, und die Buchung gehoert nicht hinein.
      const byDate = (a, b) => new Date(b.date) - new Date(a.date);
      let back = false;
      if (entry && inMonth && String(entry.date ?? '').slice(0, 7) === state.month) {
        state.entries = [...state.entries, entry].sort(byDate);
        state.summary = summaryWith(state.summary, [entry], 1);
        back = true;
      }
      // Und in die Treffer, falls die Suche noch steht.
      if (entry && state.ledgerQuery && state.ledgerResults) {
        state.ledgerResults = [...state.ledgerResults.filter((e) => e.id !== id), entry].sort(byDate);
        back = true;
      }
      if (back) redrawEntries();
      if (err) showBudgetError(err);
    },
  });
}

// --------------------------------------------------------
// Hilfsfunktion
// --------------------------------------------------------

/** Felder, die den Rhythmus einer Serie beschreiben - nie Werte einer Buchung. */
const SERIES_RHYTHM_FIELDS = new Set([
  'is_recurring', 'recurrence_interval', 'recurrence_interval_count',
  'recurrence_virtual', 'recurrence_confirm', 'recurrence_rule',
]);

/**
 * Der Body fuer "Alle zukuenftigen" aus einem VORKOMMEN heraus (#1546).
 *
 * Das Formular ist mit den Werten DIESES Vorkommens vorbelegt. Fuer die Werte
 * ist das richtig, fuer den Rhythmus nicht: ein erzeugtes Vorkommen traegt
 * is_recurring = 0 und die Spalten-Defaults (monatlich, alle 1, nicht virtuell,
 * ohne Bestaetigung). Gingen die an PUT /budget/:id/series, beendete das die
 * Serie, loeschte jedes Vorkommen ab heute und setzte eine Wochen-, Jahres-
 * oder virtuelle Serie auf "monatlich" zurueck - gemessen, still, mit
 * Erfolgs-Toast. Der Rhythmus faellt deshalb ganz weg; er wird an der ersten
 * Buchung geaendert.
 *
 * Von den Werten geht nur mit, was der Nutzer GEAENDERT hat. Ein Vorkommen kann
 * einen einmaligen Betrag tragen (Nachzahlung im Maerz); wer an ihm nur den
 * Titel der Serie korrigiert, soll den Maerz-Betrag nicht in jeden kuenftigen
 * Monat schreiben. Und bei einer virtuellen Serie ist der Betrag des Vorkommens
 * der Monatsanteil, nicht der Periodenbetrag der Serie - unveraendert
 * mitgeschickt wuerde er ein zweites Mal geglaettet. Datum und Belege gehoeren
 * ohnehin der einzelnen Buchung.
 *
 * @param {object} body   der Body, den der Dialog gebaut hat
 * @param {object} entry  das Vorkommen, an dem der Dialog geoeffnet wurde
 * @returns {object}
 */
function occurrenceSeriesBody(body, entry) {
  return changedSeriesBody(body, entry, { amount: Number(entry.amount), keepRhythm: false });
}

/**
 * Der Body fuer "Alle zukuenftigen" von der ERSTEN Buchung aus (#1035).
 *
 * Die erste Buchung traegt den Rhythmus der Serie wirklich - er geht mit, von
 * hier aus wird er geaendert. Ihre WERTE dagegen sind seit #1035 die einer
 * gebuchten Buchung: nach einem "alle kuenftigen" an einem Vorkommen haelt die
 * Definition den neuen Titel und Betrag, der Anker weiter den alten, und mit
 * genau dem ist das Formular vorbelegt. Schickte der Dialog sie alle mit,
 * schriebe "nur den Rhythmus aendern" die alten Werte still zurueck in die
 * Serie und in jede Buchung ab heute. Es geht deshalb nur mit, was der Nutzer
 * hier geaendert hat - wie an einem Vorkommen.
 *
 * Verglichen wird mit dem, was das Formular zeigt: bei einer virtuellen Serie
 * ist das der Periodenbetrag, nicht der Monatsanteil in `amount`.
 *
 * Das DATUM gehoert wie der Rhythmus hierher (#1545): die Serie hat einen
 * eigenen Starttag, und nur von der ersten Buchung aus laesst er sich
 * verlegen. Geht nur mit, wenn es hier geaendert wurde - nach einer
 * Einzelkorrektur ("abgebucht am 6., nicht am 5.") zeigt das Formular das
 * Datum der Buchung, nicht den Starttag, und unveraendert mitgeschickt
 * verschoebe es das Raster der ganzen Serie.
 *
 * @param {object} body   der Body, den der Dialog gebaut hat
 * @param {object} entry  die erste Buchung der Serie
 * @returns {object}
 */
function anchorSeriesBody(body, entry) {
  const shown = entry.recurrence_virtual && entry.recurrence_full_amount != null
    ? entry.recurrence_full_amount
    : entry.amount;
  const out = changedSeriesBody(body, entry, { amount: Number(shown), keepRhythm: true });
  if (body.date && body.date !== entry.date) out.start_date = body.date;
  return out;
}

/**
 * Nur die Werte, die im Formular von `entry` abweichen; Datum und Belege nie
 * (sie gehoeren der einzelnen Buchung - den Starttag der Serie setzt
 * anchorSeriesBody() eigens), den Rhythmus nur mit `keepRhythm`.
 */
function changedSeriesBody(body, entry, { amount, keepRhythm }) {
  const before = {
    title: entry.title ?? '',
    amount,
    category: entry.category ?? '',
    subcategory: entry.subcategory ?? '',
    account_id: entry.account_id ?? null,
    visibility: entry.visibility,
    responsible_user_ids: (entry.responsible_users ?? []).map((u) => u.id),
  };
  const same = (a, b) => (Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i])
    : a === b);
  const out = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === 'date' || key === 'attachment_document_ids' || key === 'is_pending') continue;
    if (SERIES_RHYTHM_FIELDS.has(key)) {
      if (keepRhythm) out[key] = value;
      continue;
    }
    if (key in before && same(key === 'amount' ? Number(value) : value, before[key])) continue;
    out[key] = value;
  }
  return out;
}

/**
 * Zeigt ein Modal mit zwei Wahloptionen für wiederkehrende Einträge.
 * Gibt 'this' | 'series' | null (abgebrochen) zurück.
 *
 * `note` steht ÜBER den Knöpfen, nicht darunter: der Hinweis soll gelesen
 * werden, bevor die Wahl fällt, und die gestapelten Knöpfe sind das Ende des
 * Dialogs. Optional: das Bearbeiten nennt ihn immer, das Löschen nur an der
 * ersten Buchung einer Serie (#1544) - dort beendet auch „Nur dieser Eintrag"
 * die Serie, an einem Vorkommen sagen die Knöpfe schon alles.
 */
function recurringChoiceModal({ title, thisLabel, seriesLabel, seriesDanger = false, note = '' }) {
  return new Promise((resolve) => {
    let resolved = false;
    function finish(value) {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    }
    openSharedModal({
      title,
      size: 'sm',
      content: `
        ${note ? `<p class="form-hint">${esc(note)}</p>` : ''}
        <div class="modal-actions modal-actions--stack">
          <button type="button" class="btn btn--secondary" id="rcs-this">${thisLabel}</button>
          <button type="button" class="btn ${seriesDanger ? 'btn--danger' : 'btn--primary'}" id="rcs-series">${seriesLabel}</button>
          <button type="button" class="btn btn--secondary" id="rcs-cancel">${t('common.cancel')}</button>
        </div>`,
      onClose: () => finish(null),
      onSave(panel) {
        panel.querySelector('#rcs-this')?.addEventListener('click', () => finish('this'));
        panel.querySelector('#rcs-series')?.addEventListener('click', () => finish('series'));
        panel.querySelector('#rcs-cancel')?.addEventListener('click', () => finish(null));
      },
    });
  });
}

async function deleteEntrySeries(id) {
  if (readOnly()) return;
  const entry = findEntry(id);
  const parentId = entry?.recurrence_parent_id ?? (entry?.is_recurring ? entry.id : id);
  const inSeries = (e) => e.id === parentId || e.recurrence_parent_id === parentId;
  const removed = state.entries.filter(inSeries);
  state.entries = state.entries.filter((e) => !inSeries(e));
  if (state.ledgerResults) state.ledgerResults = state.ledgerResults.filter((e) => !inSeries(e));
  // Das Undo laedt den Monat neu (restore unten) - herausrechnen genuegt hier.
  // Auch im Konto-Drilldown: die Bilanz folgt seit der Re-Critique 2026-10-17
  // dem Kontofilter, die Vorkommen auf anderen Konten zaehlt sie also gar
  // nicht erst (Codex #1485 fragte nach genau dieser Luecke).
  state.summary = summaryWith(state.summary, removed, -1);
  renderBody();
  vibrate([30, 50, 30]);

  scheduleUndoableDelete({
    message: t('budget.recurringSeriesDeleted'),
    commit: async ({ keepalive }) => {
      await api.delete(`/budget/${id}/series`, { keepalive });
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      await reloadMonth();
      renderBody();
    },
    // Undo stellte bisher nichts wieder her (Serie blieb bis zum nächsten
    // Reload verschwunden) — jetzt lädt der Monat neu, der Server hat ja
    // nie gelöscht.
    restore: async (err) => {
      await reloadMonth();
      renderBody();
      if (err) showBudgetError(err);
    },
  });
}

// Nur fuer Tests (Muster wie calendar.js/meals.js): der Zeitraum-Kopf und die
// Sichtbarkeitsregel des „Aktuell"-Resets sind verhaltensgetrieben gepinnt
// (test-budget-ui.js, #1164) - gerendertes Markup und echte Sync-Funktion
// statt Quelltext-Regex.
export const __test = {
  entryFormErrors,
  // #2443: der Stepper weicht, wenn der Titel neben ihm nicht ganz steht.
  syncHeadFit,
  // R24 S10-F3: der Tipp auf ein Konto oeffnet sein Leseblatt (test-budget-readonly-ui.js).
  openAccountReadView,
  // R24 E1: der Tipp auf eine Buchung oeffnet das Leseblatt (test-budget-readonly-ui.js).
  openEntryReadView,
  // #2302: der Betrag im Buchungsdialog folgt der Waehrung des Kontos.
  bindEntryAccountCurrency,
  // #2302: im Kontofilter steht die Uebersicht in der Waehrung des Kontos.
  viewCurrency, transferSummaryHtml, entryRows, renderTrend,
  monthNavHtml,
  // #1775: das Datum eines neuen Eintrags folgt dem gezeigten Zeitraum.
  newEntryDefaultDate,
  // #1648: die EINE Feldliste des Darlehens und ihre Verdrahtung, als Programm.
  loanFormFieldsHtml,
  wireLoanFormFields,
  // #1656: Absage des Servers -> Feld und Satz.
  LOAN_REFUSALS,
  loanSaveError,
  // #1593: was beim Betreten der Seite zurueckfaellt.
  resetSessionFilters,
  visibleEntries,
  // #1668: dasselbe fuer den Rest der Seite.
  BUDGET_REFUSALS,
  budgetError,
  showBudgetError,
  // #1546: was "alle kuenftigen" aus einem Vorkommen an die Serie schickt.
  occurrenceSeriesBody,
  // #1035: dasselbe von der ersten Buchung aus - mit Rhythmus, Werte nur geaendert.
  anchorSeriesBody,
  // Critique 2026-09-25, Mobil: Top-3-Auswahl des Diagramms und das EINE
  // Werkzeug-Menue der Buchungsliste, als Programm statt als Quelltext.
  categoryBlocks,
  chartHasMore,
  chartSummary,
  renderCategoryBars,
  balanceGlanceHtml,
  listToolsMenuHtml,
  CHART_LEAD,
  syncCurrentButton,
  tabCaps,
  tabFromQuery,
  // R8 H5/H6: Adresse je Reiter und die mitrechnende Bilanz beim Loeschen.
  tabSearch,
  writeTabToUrl,
  summaryWith,
  // #1544: der Loeschdialog einer Serienbuchung, als Programm gefahren.
  deleteEntry,
  deleteEntrySeries,
  subcategoryChoice,
  currentMonth,
  state,
  // #1228: Zustaendigen-Picker fuer test:people-pickers.
  responsiblePickerHtml,
  responsibleFilterName,
  toggleResponsibleFilter,
  responsibleFilterLabel,
  // PR #1200 Review Runde 3, Nice-to-have 1: der bisherige Verdrahtungstest
  // las `updateTabs()` als QUELLTEXT (Regex auf den Funktionskoerper) - ein
  // `if (false) syncCurrentButton();` im echten Render-Pfad blieb gruen,
  // solange der String noch irgendwo im Funktionskoerper stand. Dieser
  // Wrapper laesst den TATSAECHLICHEN Render-Pfad laufen (mit einem
  // uebergebenen Test-Container statt des Modul-internen `_container`),
  // damit der Test die echte Verdrahtung prueft, nicht ihre Textform.
  updateTabsForTest(container) {
    _container = container;
    updateTabs();
  },
  // #1265 P7: die Nur-lesen-Regel ist eine Aussage ueber genau dieses Markup
  // und ueber die Riegel davor - gemessen in test:budget-readonly-ui.
  readOnly,
  READ_SAFE_ACTIONS,
  WRITE_HOOKS,
  readOnlyLatch,
  renderEntries,
  // R17/E4: die Liste der Uebersicht als "Geplant" und "Gebucht".
  splitLedger, ledgerSectionsHtml, togglePlanned, PLANNED_PREVIEW_ROWS,
  renderAccountsPage,
  ledgerViewMenuHtml,
  accountViewControlsHtml,
  accountViewSort,
  accountViewGroup,
  setAccountViewSort,
  toggleAccountViewGroup,
  renderLoansPage,
  renderLoanCard,
  // #1631: Faelligkeitstag - das Datum der Karte und das, was "Als bezahlt
  // markieren" wirklich schickt, als Programm.
  loanNextDueLabel,
  loanPaymentDate,
  markLoanPayment,
  saveLoanFromPanel,
  // R15 A5 P1-1: der Titelknopf oeffnet den Bericht - gemessen als Programm.
  wireLoanCards,
  renderLoanPaymentEntry,
  loanRowTitle,
  renderLoanTransactions,
  // Die Leseansichten (#1265 P7): die Zeilen als reine Funktionen, und der
  // Einstieg, dessen Aussage KEIN Markup ist - welche Optionen er
  // `openDetailView` uebergibt, sieht nur, wer sie ihm abnimmt.
  entryReadSections,
  openBudgetModal,
  loanReportDetails,
  // Der Darlehens-Dialog selbst - nur, damit die Suite misst, dass jeder Wert,
  // den er mit Schreibrecht zeigt, im Bericht steht (P6-Muster).
  openLoanModal,
  openAccountModal,
  // #1997: das Buchen einer vorgemerkten Buchung, bis in seinen Speichern-Weg.
  openConfirmBookingModal,
  // renderBody() schreibt in den Seitencontainer statt Markup zurueckzugeben;
  // derselbe Griff wie updateTabsForTest oben laesst den ECHTEN Render-Pfad
  // des Buchungs-Tabs laufen, statt seinen Quelltext zu lesen.
  // #1781: Laden und Blaettern als Programm, mit gesteuerten Antworten.
  loadMonth,
  stepPeriod,
  jumpToCurrentPeriod,
  changeTab,
  renderBodyForTest(container) {
    _container = container;
    renderBody();
  },
  // Re-Critique 2026-09-27 (M4): die beiden Aufklapper der mobilen Kopfzeile
  // gegen einen Test-Container - beide Knoepfe des Diagramms muessen denselben
  // Zustand melden.
  toggleCategoryChartForTest(container) {
    _container = container;
    toggleCategoryChart();
  },
  // #1593: Kategorie-Filter - Aufschluesselung, Chip und Statuszeile als Programm.
  renderSubcategoryBreakdowns,
  budgetChipHtml,
  ledgerStatusText,
  // #1593: "Filter leeren" und der Fokus danach gegen einen Test-Container.
  clearBudgetFiltersForTest(container) {
    _container = container;
    clearBudgetFilters();
  },
  budgetBodyClickForTest(container, event) {
    _container = container;
    onBudgetBodyClick(event, container.querySelector('#budget-body'));
  },
  toggleCategoryFilterForTest(container, category) {
    _container = container;
    toggleCategoryFilter(category);
  },
  toggleSubcategoryFilterForTest(container, category, key) {
    _container = container;
    toggleSubcategoryFilter(category, key);
  },
  // #1593: Monatswechsel behaelt den Filter.
  loadMonthForTest: loadMonth,
  focusFilterResultForTest(container, options) {
    _container = container;
    focusFilterResult(options);
  },
  toggleBalanceDetailsForTest(container) {
    _container = container;
    toggleBalanceDetails();
  },
};
