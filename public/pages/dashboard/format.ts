import { t, getLocale, formatTime, timeSuffix, getNumberFormat } from '/i18n.js';
import { relativeDateLabel } from '/utils/day-label.ts';
import { dateText } from '/utils/date-format.ts';
import { nowFields, zonedUTCProxy } from '/shared/timezone.ts';
import { mealTypeList } from '/utils/meal-types.ts';

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

/**
 * DER GRUSS NENNT DEN VORNAMEN (Critique 2026-08-10).
 *
 * „Guten Abend, Linda Johnson" brach den Large Title mobil auf zwei Zeilen
 * (82px, 24 % des ersten Screens) und machte aus einem Gruss eine
 * Datenbankzeile. Apple gruesst mit dem Vornamen, und ein Haushalt von 2-6
 * Personen braucht keinen Nachnamen zur Unterscheidung.
 *
 * Das erste WORT, nicht das erste Zeichen bis zum Leerzeichen: `display_name`
 * ist ein frei gesetztes Feld und kann alles enthalten, auch einen einzelnen
 * Namen oder einen Spitznamen. Ohne Leerzeichen bleibt er, wie er ist - das
 * Kuerzen darf nie mehr wegnehmen, als es findet.
 */
export function firstName(displayName: string | null | undefined) {
  return String(displayName ?? '').trim().split(/\s+/)[0] || String(displayName ?? '');
}

/** Der Gruss als Text (nicht Markup): die Vorlage bindet ihn, lit maskiert den Namen. */
export function greeting(displayName: string | null | undefined) {
  const h = nowFields().hour;
  const name = firstName(displayName);
  if (h >= 5 && h < 12) return t('dashboard.greetingMorning', { name });
  if (h >= 12 && h < 18) return t('dashboard.greetingDay',    { name });
  return t('dashboard.greetingEvening', { name });
}

// Tageszeit-Fenster für den Begrüßungs-Gradienten (deckt sich mit greeting()).
// Nacht (0–4 Uhr) zählt zum Abend, damit 00:37 nicht als „Morgen" begrüßt wird.
export function greetingPeriod() {
  const h = nowFields().hour;
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'day';
  return 'evening';
}

// Masthead-Datum nach Apple-Kanon („Mittwoch, 6. August"): Wochentag + Tag +
// Monat in der aktiven App-Locale; die Versalisierung uebernimmt die CSS-Rolle
// (.dashboard-overview__date, text-transform). Bewusst lokales new Date()
// (reines Anzeige-Datum, keine ISO-Konvertierung - Zeitzonen-Falle).
export function mastheadDateLabel(now: Date = new Date()) {
  return new Intl.DateTimeFormat(getLocale(), {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC', calendar: 'gregory',
  }).format(zonedUTCProxy(now)!);
}

// `relativeDateLabel` wohnt in utils/day-label.ts: das Heute-Blatt braucht
// dieselbe Stufung (#1452), und eine zweite Fassung liefe auseinander.

export function formatDateTime(isoString: string | null | undefined) {
  if (!isoString) return '';
  // Der Wert geht als STRING weiter. In `start_datetime` liegen zwei Formen in
  // einer Spalte: zonenlose Wanduhrzeit ('2026-08-21T19:00') und echte Instants
  // ('...Z'). `new Date(...)` haette die erste in einen Zeitpunkt der
  // Browser-Zone verwandelt; beide Formatierer unterscheiden sie selbst.
  const dateStr = relativeDateLabel(isoString);
  const timeStr = formatTime(isoString);
  const suffix = timeSuffix();
  return `${dateStr}, ${timeStr}${suffix ? ' ' + suffix : ''}`.trim();
}

/** 'YYYY-MM-DDTHH:mm' als Millisekunden - reine Feldarithmetik, kein Zeitpunkt. */
function wallStampMs(stamp: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(stamp);
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

/**
 * Die Faelligkeit einer Aufgabe als Beschriftung.
 *
 * `due_date`/`due_time` sind zonenlose WANDUHRZEIT: wer „21:00" eingetippt hat,
 * meinte 21:00, in welcher Zone der Haushalt auch steht. Hier stand ein Umweg
 * ueber `new Date(\`${dateStr}T${timeStr}\`)`, und der machte daraus einen
 * Zeitpunkt der BROWSER-Zone, den `formatDate`/`formatTime` anschliessend in die
 * Anzeigezone umrechneten - mit Haushalt auf Honolulu und Browser in Berlin
 * wurde aus 21:00 ein 9:00. utils/timezone.js fuehrt die Regel dazu: umgerechnet
 * wird nur, was seine Zone SELBST traegt.
 *
 * Dieselbe Uhr entschied ueber „heute"/„morgen". Sie war die des Browsers, nicht
 * die des Haushalts - die siebte Uhr, die #829 Teil 3 uebersehen hat.
 */
export function formatDueDate(dateStr: string | null | undefined, timeStr: string | null | undefined) {
  if (!dateStr) return null;

  const dayKey = String(dateStr).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return null;

  const dueTime = timeStr ? String(timeStr).slice(0, 5) : null;
  if (timeStr && !/^\d{2}:\d{2}$/.test(dueTime!)) return null;
  // Ohne due_time laeuft der Tag bis zu seinem Ende. Das ist die interne
  // Sortier-Kruecke und wird unten nie als Uhrzeit angezeigt.
  const dueStamp = `${dayKey}T${dueTime ?? '23:59'}`;

  const now = nowFields();
  if (!now) return null;
  const p2 = (n: number) => String(n).padStart(2, '0');
  const todayKey = `${now.year}-${p2(now.month)}-${p2(now.day)}`;
  const nowStamp = `${todayKey}T${p2(now.hour)}:${p2(now.minute)}`;

  // Beide Seiten sind Wanduhrzeit DERSELBEN Zone und damit als Text vergleichbar.
  const overdue = dueStamp < nowStamp;
  const diffH = (wallStampMs(dueStamp) - wallStampMs(nowStamp)) / (1000 * 60 * 60);

  // Kalendertage, nicht Millisekunden: ueber eine Sommerzeitgrenze liegen zwei
  // aufeinanderfolgende Tage nicht 24h auseinander, ihre Keys aber immer genau
  // einen.
  const dayMs = (key: string) => wallStampMs(`${key}T00:00`);
  const calDayDiff = Math.round((dayMs(dayKey) - dayMs(todayKey)) / (1000 * 60 * 60 * 24));

  // Die Stempel gehen als STRING an die Formatierer, nicht als Date: nur so
  // bleibt die Wanduhrzeit, was sie ist (siehe oben).
  const fullLabel = dueTime
    ? `${dateText(dueStamp)}, ${formatTime(dueStamp)}` // beide aus i18n.js
    : dateText(dayKey);

  if (overdue) {
    return { text: `${t('dashboard.overdue')} - ${fullLabel}`, overdue: true };
  }

  if (calDayDiff === 1 && Number(dueTime?.slice(0, 2)) >= 22 && diffH < 24) {
    return { text: `${t('dashboard.dueSoon')} - ${fullLabel}`, overdue: false, soon: true };
  }

  if (calDayDiff === 0) {
    return { text: dueTime ? `${t('dashboard.dueToday')} - ${formatTime(dueStamp)}` : t('dashboard.dueToday'), overdue: false, soon: true };
  }

  if (calDayDiff === 1) {
    // Nur eine ECHTE Uhrzeit anhängen: ohne due_time ist 23:59:59 die interne
    // Sortier-Krücke - „Morgen fällig – 23:59" behauptete eine Deadline, die
    // niemand gesetzt hat (Critique P1). Der Heute-Zweig darüber macht es vor.
    return { text: dueTime ? `${t('dashboard.dueTomorrow')} - ${formatTime(dueStamp)}` : t('dashboard.dueTomorrow'), overdue: false };
  }

  // Weiter voraus dieselbe Stufung wie am Termin daneben (relativeDateLabel):
  // „Sa, 10:00" statt „26.09.2026, 10:00". Ueberfaelliges und „bald" oben
  // behalten das volle Datum - dort ist es die Auskunft.
  const dayLabel = relativeDateLabel(dayKey);
  return { text: dueTime ? `${dayLabel}, ${formatTime(dueStamp)}` : dayLabel, overdue: false };
}

export const PRIORITY_LABELS = () => ({
  urgent: t('tasks.priorityUrgent'),
  high:   t('tasks.priorityHigh'),
  medium: t('tasks.priorityMedium'),
  low:    t('tasks.priorityLow'),
});

export const MEAL_ORDER = Object.freeze(['breakfast', 'lunch', 'dinner', 'snack']);

export function normalizeVisibleMealTypes(visibleMealTypes: unknown) {
  if (!Array.isArray(visibleMealTypes)) return MEAL_ORDER;
  const filtered = MEAL_ORDER.filter((type) => visibleMealTypes.includes(type));
  return filtered.length ? filtered : MEAL_ORDER;
}

// Aus utils/meal-types.ts, nicht aus vier eigenen t()-Zeilen: der Haushalt darf
// die Slots umbenennen (#1058), und die Kachel nennt dieselbe Mahlzeit wie der
// Planer daneben.
export const MEAL_LABELS = () => Object.fromEntries(
  mealTypeList().map(({ key, label }) => [key, label]),
);

export const MEAL_ICONS = {
  breakfast: 'sunrise',
  lunch:     'sun',
  dinner:    'moon',
  snack:     'apple',
};

// A built-in category translates from its key as before, whatever name the
// server sends alongside it (the baseline seed still has its own, untranslated
// one in budget_categories). A category of one's own has no translation key,
// so the server-supplied display name (#3420) is the right answer for it -
// falling back to the raw key only for an entry whose category has since been
// deleted (name then missing from the answer). An imported entry has none at
// all, which the budget page calls the same (#3990).
export function budgetCategoryLabel(category: string | null | undefined, name?: string | null) {
  const key = BUDGET_CATEGORY_LABEL_KEYS[category as keyof typeof BUDGET_CATEGORY_LABEL_KEYS];
  return key ? t(`budget.${key}`) : (name || category || t('budget.uncategorized'));
}

export function formatCurrency(amount: number, currency = 'EUR') {
  return getNumberFormat({
    style: 'currency',
    currency,
    maximumFractionDigits: Math.abs(amount) >= 1000 ? 0 : 2,
  }).format(amount || 0);
}

export function formatPoints(value: unknown) {
  return getNumberFormat().format(Number(value) || 0);
}


const BUDGET_CATEGORY_LABEL_KEYS = {
  housing: 'catHousing',
  food: 'catFood',
  transport: 'catTransport',
  personal_health: 'catPersonalHealth',
  leisure: 'catLeisure',
  shopping_clothing: 'catShoppingClothing',
  education: 'catEducation',
  financial_other: 'catFinancialOther',
  subscriptions: 'catSubscriptions',
  'Erwerbseinkommen': 'catEarnedIncome',
  'Kapitalerträge': 'catInvestmentIncome',
  'Geschenke & Transfers': 'catTransferGiftIncome',
  'Sozialleistungen': 'catGovernmentBenefits',
  'Sonstiges Einkommen': 'catOtherIncome',
};
