import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, advancedSection, reportFieldErrors, captureModalContext, captureOpenContext, isModalContextCurrent, swapFieldsKeepingDirtyBase, isOwnModalOpen, refocusAfterRender, dialogInitialFocus } from '/components/modal.js';
import { errorSentence, isAlreadyDeleted, loadErrorSentence } from '/utils/friendly-error.js';
import { stagger, scheduleUndoableDelete } from '/utils/ux.js';
import { wireSwipeRows, maybeShowSwipeHint } from '/utils/swipe-row.js';
import { t, formatMonthYear, parseDateInput, isDateInputValid, getLocale, formatUnit } from '/i18n.js';
import { dateText, daysFromTodayText } from '/utils/date-format.js';
import { mediaPickerBadgeHtml } from '/utils/media-picker.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { initials } from '/utils/initials.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { readRowHtml, readRowHintHtml } from '/utils/read-row.js';
import { pageToolsMenuHtml, pageToolsActionEl, installPopoverMenus } from '/utils/popover-menu.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { todayKey } from '/shared/date.js';
import { setNavBadge, BIRTHDAY_BADGE_DAYS } from '/utils/nav-badges.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { moduleAccess, isNavModuleReadOnly } from '/permissions.js';
import { findPageFab } from '/utils/fab.js';
import { mountMasterDetail, splitViewDetailHtml } from '/utils/master-detail.js';
import { redrawList, collapseRow } from '/utils/list-motion.js';
import { openDetailView, leaveDetailTo } from '/components/detail-view.js';
import { pathAccess } from '/utils/module-access.js';
// Alias: dieses Modul fuehrt selbst eine `emptyStateHtml()`, die den Renderer
// mit den Geburtstags-Texten fuellt. Zwei Namen, die sich nur in der
// Gross-Schreibung unterscheiden, waeren im Modul nicht auseinanderzuhalten.
import { emptyStateHTML as sharedEmptyStateHTML, emptyHintHTML, searchEmptyHTML } from '/utils/empty-state.js';
import { getReadableTextColor, AVATAR_FALLBACK_COLOR } from '/utils/color.js';
import {
  renderAppPage,
  renderPageHeader,
  renderPageTitle,
  renderPageBody,
  renderPageActions,
  renderListSection,
} from '/utils/page-layout.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { birthDateText, birthDateShort, birthDateFieldHtml, wireBirthDateField } from '/utils/birth-date.js';

let state = {
  birthdays: [],
  query: '',
  loading: true,
};
let _container = null;
// Liste + Detail (R10 L5): ab der Schwelle steht rechts der gewaehlte
// Geburtstag. Ein Aufbau je Seitenaufbau (render), abgebaut mit dem Signal.
let _md = null;
/** Das Suchfeld (wirePageSearch) - der Leerzustand einer leeren Suche leert es. */
let _search = null;

/**
 * Darf dieser Nutzer Geburtstage schreiben?
 *
 * DAS MODUL HEISST `calendar`, NICHT `birthdays` - `server/scopes.js` fuehrt
 * `calendar`, `reminders` und `birthdays` unter einem Schluessel, und
 * `NAV_TO_MODULE` in permissions.js bildet das ab. Wer vom Seitennamen auf das
 * Recht schliesst, fragt ein Modul, das es nicht gibt (fail-open: die Antwort
 * waere immer `write`). `isNavModuleReadOnly('birthdays')` und
 * `!mayWritePath('/birthdays')` sind hier dasselbe Urteil.
 *
 * DIESE SEITE WAR HALB ERFASST: `moduleAccess('contacts')` stand schon am
 * Import-Knopf (#1241) - eine Frage nach dem FREMDEN Modul, aus dem er liest.
 * Nach dem EIGENEN fragte sie nirgends, also blieben vier Schreibwege offen
 * (anlegen, aendern, loeschen, importieren) und dazu die Wischgeste, die kein
 * Markup hat, an dem man es gesehen haette.
 */
function readOnly() {
  return isNavModuleReadOnly('birthdays');
}

// Inline-SVG (Lucide-Stil) – das self-hostete Icon-Subset lässt sich nicht
// grep-verifizieren, darum die Torte als eingebettetes SVG für den „Heute"-Höhepunkt.
const CAKE_SVG = `<svg class="birthday-cake" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v3M12 8v3M17 8v3"/><path d="M7 4h.01M12 4h.01M17 4h.01"/></svg>`;

// Die Werte sind Minuten vor 12:00 am Geburtstag, so wie `getOffsetMinutes()`
// in server/services/birthdays.js sie liest. '' ist „Keine": der Server legt
// dann weder Erinnerung noch Kalendertermin an.
//
// '0' heisst „Am Tag selbst" mit einem EIGENEN Schluessel, nicht mit dem
// „Zum Startzeitpunkt" des Kalenders (`reminders.offsetAtTime`): ein
// Geburtstag hat keinen Startzeitpunkt, erinnert wird mittags am Tag.
const REMINDER_OFFSETS = () => [
  { value: '',      label: t('reminders.offsetNone')  },
  { value: '0',     label: t('birthdays.reminderOnDay') },
  { value: '1440',  label: t('reminders.offset1day')  },
  { value: '2880',  label: t('reminders.offset2days') },
  { value: '10080', label: t('reminders.offset1week') },
  { value: 'custom', label: t('reminders.offsetCustom') },
];

/**
 * Der Vorlauf, mit dem der Server erinnert, als Wert der Auswahl.
 *
 * KEIN GESPEICHERTER WERT HEISST „AM TAG" (#1363). Vier Wege legen einen
 * Geburtstag ohne `reminder_offset` an - Kontakt-Import, Haushaltsmitglied,
 * Gast einer geteilten Ausgabe, `POST /birthdays` ohne das Feld -, und
 * `getOffsetMinutes()` rechnet `null` als 0: erinnert wird mittags am
 * Geburtstag selbst. Der Editor zeigte hier „1 Tag vorher" und schrieb es beim
 * naechsten Speichern fest; die Erinnerung rutschte um einen Tag, ohne dass
 * jemand sie angefasst hatte. Entschieden ist: der Editor folgt dem Server.
 * Editor und Leseansicht lesen den Wert beide hier, damit sie dasselbe sagen.
 */
function storedReminderOffset(birthday) {
  if (birthday.reminder_offset == null) return '0';
  const stored = String(birthday.reminder_offset);
  if (REMINDER_OFFSETS().some((o) => o.value === stored)) return stored;
  // Ein Wert, den die Liste nicht in DIESER Schreibweise fuehrt, aber in ihrer
  // Wirkung („01440", "1440.0"), steht auf der Vorgabe, die dasselbe tut.
  const preset = String(storedReminderMinutes(stored));
  return REMINDER_OFFSETS().some((o) => o.value === preset) ? preset : stored;
}

/** Die Minuten vor 12:00, so wie `getOffsetMinutes()` sie aus dem Text liest. */
function storedReminderMinutes(value) {
  return Number.parseInt(value, 10) || 0;
}

/**
 * Die Auswahl fuer DIESEN Geburtstag: die Vorgaben, und ein gespeicherter
 * Wert, den keine Vorgabe kennt, als eigene Option (#1367).
 *
 * Solche Werte gibt es wirklich: von Mai bis Juli 2026 (bis v1.6.5) bot der
 * Editor '15', '60' und '20160' an, und `POST`/`PUT /birthdays` nehmen jede
 * Zahl an. Der Server erinnert dann genau so viele Minuten vor 12:00. Ohne
 * eigene Option stand die Auswahl auf der ersten, „Keine" - das Gegenteil
 * dessen, was geschieht. Die Option heisst nach ihrer Wirkung („2 Wochen
 * vorher") und traegt den gespeicherten Wert unveraendert: wer nichts waehlt,
 * schreibt nichts (#1363), und wer „Keine" waehlt, hat damit wirklich etwas
 * geaendert.
 */
function birthdayReminderOptions(birthday) {
  const options = REMINDER_OFFSETS();
  const shown = birthday ? storedReminderOffset(birthday) : '1440';
  if (options.some((o) => o.value === shown)) return options;
  const custom = options.findIndex((o) => o.value === 'custom');
  options.splice(custom, 0, { value: shown, label: unlistedReminderLabel(shown) });
  return options;
}

/**
 * Die Beschriftung eines Werts, den keine Vorgabe kennt: die Minuten in der
 * groessten Einheit, die glatt aufgeht („2 Wochen", „90 Minuten"), mit Wort
 * und Pluralform aus `formatUnit()` (#1365). Ein negativer Wert erinnert NACH
 * 12:00 - so rechnet `birthdayReminderAt()`, und so steht er da.
 */
function unlistedReminderLabel(value) {
  const minutes = storedReminderMinutes(value);
  const abs = Math.abs(minutes);
  const [amount, unit] = abs % 10080 === 0 ? [abs / 10080, 'week']
    : abs % 1440 === 0 ? [abs / 1440, 'day']
      : abs % 60 === 0 ? [abs / 60, 'hour']
        : [abs, 'minute'];
  const duration = formatUnit(amount, unit, { unitDisplay: 'long' });
  return minutes < 0
    ? t('birthdays.reminderAfterNoon', { duration })
    : t('birthdays.reminderBefore', { duration });
}

/**
 * Klappt die Erinnerung „Weitere Einstellungen" auf? Ja, wenn sie von der
 * Vorgabe eines neuen Geburtstags ('1440') abweicht - gemessen an dem, was die
 * Auswahl zeigt, nicht am Rohwert: `null` und '0' heissen beide „Am Tag
 * selbst" und klappen gleich auf (#1363). „Keine" ('') klappt wie bisher
 * nicht auf.
 */
function reminderOpensAdvanced(birthday) {
  if (!birthday) return false;
  const shown = storedReminderOffset(birthday);
  return shown !== '' && shown !== '1440';
}

// Obergrenze der eigenen Anzahl, wie im Server (`MAX_REMINDER_AMOUNT`,
// server/routes/birthdays.js) und im Zahlenfeld des Editors.
const REMINDER_AMOUNT_MAX = 999;

/**
 * Die Erinnerung, wie der Editor sie speichern darf (Nachzug zu #1384).
 *
 * Bei "Eigene Angabe" muss die Anzahl eine ganze Zahl von 1 bis 999 sein, sonst
 * haelt `invalid` das Speichern an - der Hinweis kommt dann aus t(), nicht als
 * englische Servermeldung. Bei einer Vorgabe stehen Anzahl und Einheit nur
 * verborgen mit; ist die Anzahl dort ungueltig (getippt, dann doch eine Vorgabe
 * gewaehlt), gehen beide nicht mit, statt das Speichern an einem unsichtbaren
 * Feld scheitern zu lassen.
 *
 * @param {{ reminder_offset: string, reminder_custom_amount: string, reminder_custom_unit: string }} reminder
 * @returns {{ reminder: object, invalid: boolean }}
 */
export function reminderToSave(reminder) {
  const raw = String(reminder.reminder_custom_amount ?? '');
  const amount = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  const valid = amount >= 1 && amount <= REMINDER_AMOUNT_MAX;
  if (reminder.reminder_offset === 'custom') return { reminder, invalid: !valid };
  if (valid) return { reminder, invalid: false };
  const { reminder_custom_amount: _amount, reminder_custom_unit: _unit, ...rest } = reminder;
  return { reminder: rest, invalid: false };
}

function renderBirthdayReminderSection(birthday = null) {
  // Ein neuer Geburtstag beginnt bei „1 Tag vorher" und schreibt es beim Anlegen.
  const currentOffset = birthday ? storedReminderOffset(birthday) : '1440';
  const customAmount = birthday?.reminder_custom_amount || 1;
  const customUnit = birthday?.reminder_custom_unit || 'days';
  return `
    <div class="reminder-section">
      <div class="form-group">
        <label class="form-label" for="bd-reminder-offset">${t('reminders.offsetLabel')}</label>
        <select class="form-input birthday-modal__select" id="bd-reminder-offset">
          ${birthdayReminderOptions(birthday).map((o) =>
            `<option value="${esc(o.value)}" ${currentOffset === o.value ? 'selected' : ''}>${esc(o.label)}</option>`
          ).join('')}
        </select>
      </div>
      <div class="modal-grid modal-grid--2 reminder-custom" id="bd-reminder-custom" ${currentOffset === 'custom' ? '' : 'hidden'}>
        <div class="form-group">
          <label class="form-label" for="bd-reminder-custom-amount">${t('reminders.customAmountLabel')}</label>
          <input class="form-input" type="number" id="bd-reminder-custom-amount" min="1" max="${REMINDER_AMOUNT_MAX}" step="1" value="${customAmount}">
        </div>
        <div class="form-group">
          <label class="form-label" for="bd-reminder-custom-unit">${t('reminders.customUnitLabel')}</label>
          <select class="form-input" id="bd-reminder-custom-unit">
            <option value="minutes" ${customUnit === 'minutes' ? 'selected' : ''}>${t('reminders.customMinutes')}</option>
            <option value="hours" ${customUnit === 'hours' ? 'selected' : ''}>${t('reminders.customHours')}</option>
            <option value="days" ${customUnit === 'days' ? 'selected' : ''}>${t('reminders.customDays')}</option>
            <option value="weeks" ${customUnit === 'weeks' ? 'selected' : ''}>${t('reminders.customWeeks')}</option>
          </select>
        </div>
      </div>
    </div>`;
}

export function daysInNameDayMonth(month) {
  const numeric = Number(month);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 12) return 0;
  return new Date(Date.UTC(2000, numeric, 0)).getUTCDate();
}

export function normalizeNameDaySelection(month, day) {
  const rawMonth = String(month ?? '').trim();
  const rawDay = String(day ?? '').trim();
  if (!rawMonth && !rawDay) return { value: null, complete: true };
  if (!rawMonth || !rawDay) return { value: null, complete: false };
  const monthNumber = Number(rawMonth);
  const dayNumber = Number(rawDay);
  if (!Number.isInteger(monthNumber) || !Number.isInteger(dayNumber)
      || dayNumber < 1 || dayNumber > daysInNameDayMonth(monthNumber)) {
    return { value: null, complete: false };
  }
  return {
    value: `${String(monthNumber).padStart(2, '0')}-${String(dayNumber).padStart(2, '0')}`,
    complete: true,
  };
}

function nameDayDayOptions(month, selectedDay = '') {
  const count = daysInNameDayMonth(month);
  const options = [`<option value="">${esc(t('birthdays.nameDayDayPlaceholder'))}</option>`];
  for (let day = 1; day <= count; day++) {
    const value = String(day).padStart(2, '0');
    options.push(`<option value="${value}"${value === selectedDay ? ' selected' : ''}>${day}</option>`);
  }
  return options.join('');
}

export function renderNameDayField(birthday = null) {
  const [selectedMonth = '', selectedDay = ''] = String(birthday?.name_day || '').split('-');
  const monthFormatter = new Intl.DateTimeFormat(getLocale(), { month: 'long', timeZone: 'UTC' });
  const months = Array.from({ length: 12 }, (_, index) => {
    const value = String(index + 1).padStart(2, '0');
    const label = monthFormatter.format(new Date(Date.UTC(2000, index, 1)));
    return `<option value="${value}"${value === selectedMonth ? ' selected' : ''}>${esc(label)}</option>`;
  }).join('');
  return `
    <div class="form-group birthday-name-day">
      <span class="form-label" id="bd-name-day-label">${t('birthdays.nameDayLabel')}</span>
      <div class="birthday-name-day__controls" role="group" aria-labelledby="bd-name-day-label">
        <select class="form-input birthday-modal__select" id="bd-name-day-month" aria-label="${t('birthdays.nameDayMonthLabel')}">
          <option value="">${t('birthdays.nameDayMonthPlaceholder')}</option>
          ${months}
        </select>
        <select class="form-input birthday-modal__select" id="bd-name-day-day" aria-label="${t('birthdays.nameDayDayLabel')}"${selectedMonth ? '' : ' disabled'}>
          ${nameDayDayOptions(selectedMonth, selectedDay)}
        </select>
        <button class="btn btn--secondary birthday-name-day__clear" type="button" id="bd-name-day-clear" aria-label="${t('birthdays.nameDayClear')}" title="${t('birthdays.nameDayClear')}">
          <i data-lucide="x" aria-hidden="true"></i><span>${t('birthdays.nameDayClear')}</span>
        </button>
      </div>
      <div class="birthday-name-day__hint">${t('birthdays.nameDayHint')}</div>
    </div>`;
}

// Datum + Alter in einer Zeile: „12.08.2026 · wird 30". Der Countdown lebt
// getrennt im Chip, damit keine Zahl doppelt erscheint. Ohne Jahr gibt es kein
// Alter (#2095): der Server liefert `next_age: null`, die Zeile nennt nur den Tag.
// Der Wochentag nur, solange er beim Planen hilft (die naechsten zwei Wochen):
// "in 3 Monaten · Mo, 08.02.2027 · wird 42" war bei 390 px breiter als die
// Zeile und kappte das Alter (R23 S12, Sichtpruefung; seit D11 stand der
// Wochentag an jedem Eintrag).
const WEEKDAY_WITHIN_DAYS = 14;

export function ageMeta(birthday) {
  const near = Number.isFinite(birthday.days_until) && birthday.days_until < WEEKDAY_WITHIN_DAYS;
  const date = dateText(birthday.next_birthday, { weekday: near });
  return birthday.next_age != null
    ? `${date} · ${t('birthdays.turnsAge', { age: birthday.next_age })}`
    : date;
}

// Countdown im einheitlichen Wort-Register (kein „5d"-Kürzel): Heute / Morgen
// / in N Tagen. EINE Weiche fuer Geburtstag UND Namenstag - der Namenstag
// hatte sie nicht und las „in 0 Tagen" (Critique 2026-09-26). `count` statt
// `days`, damit t() die Pluralform der Sprache waehlt.
// Seit R23 (D11) aus utils/date-format.js: dieselbe Stufung wie die
// Uebersicht ("in 4 Monaten" statt "in 120 Tagen" jenseits eines Monats).
function countdownLabel(days) {
  return daysFromTodayText(days);
}

// Countdown-Chip; `mod` steuert die visuelle Stufe.
function countdownChip(birthday) {
  const days = birthday.days_until;
  const mod = days === 0 ? 'today' : days <= 7 ? 'soon' : 'default';
  return { label: countdownLabel(days), mod };
}

/**
 * DIE PERSON SCHLAEGT DIE LISTE, IN DER SIE STEHT.
 *
 * `.birthday-avatar--fallback` verspricht seit 2026-08-18 „wer verknuepft ist,
 * traegt seine Mitgliedsfarbe" - eingeloest war das nur auf der Uebersichts-
 * kachel. Auf der Modulseite sass jedes Haushaltsmitglied auf derselben
 * neutralen Scheibe wie eine Tante ohne Zugang (Identitaetsfarben-Regel,
 * DESIGN.md).
 *
 * Reihenfolge: ein Bild, das FUER DIESEN EINTRAG hinterlegt wurde, ist die
 * genaueste Auskunft und gewinnt; danach kommt das Profilbild des Mitglieds,
 * danach seine Farbe mit den Initialen. Wer zu niemandem im Haushalt gehoert,
 * bleibt neutral - er hat keine Identitaetsfarbe, und genau das soll die
 * Scheibe sagen.
 *
 * Die Tinte kommt aus `getReadableTextColor`: eine Avatarfarbe ist frei
 * gewaehlt, ihre Helligkeit damit unbestimmt - dieselbe Rechnung wie in den
 * Kontakten.
 */
function photoAvatar(birthday, extraClass = '') {
  if (birthday.photo_data) {
    return `<img class="birthday-avatar ${extraClass}" src="${birthday.photo_data}" alt="${esc(birthday.name)}">`;
  }
  if (birthday.family_user_id && birthday.family_avatar_data) {
    return `<img class="birthday-avatar ${extraClass}" src="${esc(birthday.family_avatar_data)}" alt="${esc(birthday.name)}">`;
  }
  if (birthday.family_user_id) {
    const color = birthday.family_avatar_color || AVATAR_FALLBACK_COLOR;
    const name = birthday.family_display_name || birthday.name;
    return `<span class="birthday-avatar birthday-avatar--fallback ${extraClass}"
      style="background-color:${esc(color)};color:${getReadableTextColor(color)}">${esc(initials(name, '?'))}</span>`;
  }
  return `<span class="birthday-avatar birthday-avatar--fallback ${extraClass}">${esc(initials(birthday.name, '?'))}</span>`;
}

function sortByProximity(list) {
  return [...list].sort((a, b) =>
    (a.days_until ?? 9999) - (b.days_until ?? 9999) || a.name.localeCompare(b.name));
}

function filteredBirthdays() {
  const q = state.query.trim().toLowerCase();
  const list = !q ? state.birthdays : state.birthdays.filter((birthday) =>
    birthday.name.toLowerCase().includes(q) ||
    (birthday.notes || '').toLowerCase().includes(q)
  );
  return sortByProximity(list);
}

async function loadData() {
  const res = await api.get('/birthdays');
  state.birthdays = res.data ?? [];
  updateBirthdayBadge();
}

/**
 * How many birthday or name-day occurrences are imminent?
 * The server computes both distances (`hydrateBirthday`); this function only
 * applies the cutoff, so `/dashboard` uses the same rule for its initial count.
 * One person may count twice because the badge describes occurrences, not people.
 */
export function countBirthdaysSoon(birthdays) {
  return birthdays.reduce((count, birthday) => count
    + ((birthday.days_until ?? 9999) <= BIRTHDAY_BADGE_DAYS ? 1 : 0)
    + ((birthday.name_day_days_until ?? 9999) <= BIRTHDAY_BADGE_DAYS ? 1 : 0), 0);
}

function updateBirthdayBadge() {
  // Nachricht, kein Alarm (Valenz siehe nav-badges.js).
  setNavBadge('/birthdays', countBirthdaysSoon(state.birthdays), undefined, 'accent');
}

export function birthdayItemHtml(birthday, { next = false } = {}) {
  const chip = countdownChip(birthday);
  const isToday = chip.mod === 'today';
  const hasNameDay = birthday.next_name_day && Number.isInteger(birthday.name_day_days_until);
  const nameDayMeta = hasNameDay
    ? `<span class="birthday-item__name-day">`
      + `${esc(countdownLabel(birthday.name_day_days_until))} · `
      + `${esc(dateText(birthday.next_name_day, { weekday: true }))} · ${esc(t('birthdays.celebratesNameDay'))}`
      + '</span>'
    : '';
  // Wischbedienung (Redesign Runde 4, C-2): auf Touch tragen die beiden
  // Richtungen, was bis dahin zwei Icon-Knoepfe in jeder Zeile trugen - in
  // einer Grouped-Liste die lauteste Stelle des Bildschirms. Auf
  // Zeigergeraeten bleiben die Knoepfe, dort gibt es keine Geste.
  // Bei `calendar: read` faellt BEIDES weg: die zwei Reveal-Flaechen unter der
  // Zeile und die zwei Knoepfe daran. Sie tragen dieselben zwei Handlungen -
  // bearbeiten und loeschen -, und keine davon ist ein Zustand, der ohne sie
  // unlesbar wuerde. Eine Reveal-Flaeche ohne Geste waere ausserdem eine
  // Ankuendigung fuer eine Bedienung, die es nicht gibt.
  //
  // DIE ZEILE TRAEGT IHRE AUSKUNFT NICHT GANZ (#1348). Die Notiz blendet
  // birthdays.css unter 560px Traegerbreite aus, mit Namenstag schon unter
  // 840px - „wer die Notiz sucht, oeffnet den Eintrag". Mit Schreibrecht ist
  // das der Editor (Wisch nach vorn, Stift). Bei `read` wird deshalb die
  // Textspalte selbst zum Knopf, und er oeffnet die Leseansicht
  // (`openBirthdayReadModal`) - ohne ihn waere die Notiz auf dem Telefon
  // unerreichbar, obwohl Lesen genau das ist, was `read` erlaubt.
  //
  // SEIT R8 (H8) AUCH MIT SCHREIBRECHT: dort blieb die Spalte ein `div`, ein
  // Tipp auf die Zeile tat nichts, und der Wisch-Chevron am Zeilenende las
  // sich nach HIG als Disclosure. Jetzt oeffnet derselbe Knopf den Editor -
  // `openBirthdayModal` entscheidet nach Recht zwischen Editor und
  // Leseansicht, wie in Agenda und Kontakten. Nur-Lesende haben ohnehin
  // `.swipe-row--static` und damit keinen Chevron. Gebaut wie
  // die Kontaktzeile (`.contact-item__open`): `.list-row__main--interactive`
  // bringt Knopf-Reset und Zielgroesse mit. Deshalb ist die Metazeile ein
  // `span` - in einem `button` steht nur Phrasing-Inhalt.
  const ro = readOnly();
  const hauptspalte = `
        <strong class="list-row__name birthday-item__name">
          ${esc(birthday.name)}${isToday ? CAKE_SVG : ''}
        </strong>
        <span class="list-row__meta birthday-item__meta${hasNameDay ? ' birthday-item__meta--with-name-day' : ''}">
          <span class="birthday-chip birthday-chip--${chip.mod}">${esc(chip.label)}</span>
          <span class="birthday-item__when">${esc(ageMeta(birthday))}</span>
          ${nameDayMeta}
          ${birthday.notes ? `<span class="birthday-item__notes">${esc(birthday.notes)}</span>` : ''}
        </span>`;
  return `
    <div class="swipe-row${ro ? ' swipe-row--static' : ''}" data-swipe-id="${birthday.id}">
      ${ro ? '' : `
      <div class="swipe-reveal swipe-reveal--edit swipe-reveal--leading" aria-hidden="true">
        <i data-lucide="pencil" class="icon-md"></i>
        <span>${t('common.edit')}</span>
      </div>
      <div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">
        <i data-lucide="trash-2" class="icon-md"></i>
        <span>${t('common.delete')}</span>
      </div>`}
    <article class="list-row birthday-item ${isToday ? 'birthday-item--today' : ''}${next && !isToday ? ' birthday-item--next' : ''}" data-id="${birthday.id}" data-md-id="${birthday.id}">
      <div class="birthday-item__media">${photoAvatar(birthday)}</div>
      <button type="button" class="list-row__main list-row__main--interactive" data-open="${birthday.id}" data-md-focus>${hauptspalte}${ro ? readRowHintHtml() : ''}</button>
      ${ro ? '' : `
      <div class="row-actions birthday-item__actions">
${/* EIN MEHR-KNOPF (Entscheidung 2026-10-07, utils/row-action.js): der
             Tipp auf die Zeile oeffnet den Editor schon, Stift und Papierkorb
             standen trotzdem in jeder Zeile. Beide sind jetzt Eintraege mit
             Wort; Wischen bleibt der Zusatzweg. */ ''}
        ${rowMenuHtml({
          id: `birthday-menu-${birthday.id}`,
          label: t('common.moreActionsNamed', { name: birthday.name }),
          items: [
            { action: 'edit', id: birthday.id, icon: 'pencil', label: t('common.edit') },
            { action: 'delete', id: birthday.id, icon: 'trash-2', label: t('common.delete'), danger: true },
          ],
        })}
      </div>`}
    </article>
    </div>`;
}

/**
 * MONATSGRUPPEN UND DER NAECHSTE (R19, Critique 2026-10-16). Die Liste war
 * eine flache Folge, in der "in 16 Tagen" und "in 330 Tagen" gleich laut
 * standen. Jetzt traegt jeder Monat einen Kopf ("November 2026", wie die
 * Gruppenkoepfe der Aufgaben IN der Liste), und der naechste Geburtstag
 * (`birthday-item--next`) hebt seinen Countdown im Modulton hervor - die
 * Antwort auf die Frage, mit der man die Seite oeffnet.
 *
 * DER KOPF IST EIN REGISTER, ERST WENN ER GRUPPIERT (R21 S9b, Critique a3).
 * Im Seed standen 7 Monatskoepfe ueber 8 Geburtstagen - fast jede Zeile trug
 * einen eigenen Kopf, der nur wiederholte, was ihr Datum schon sagt (224px
 * Chrome bei 390px). Die Koepfe stehen deshalb erst, wenn im Mittel mindestens
 * zwei Geburtstage auf einen Monat kommen; darunter ist die Liste eine Folge
 * nach Naehe, und der naechste fuehrt weiter im Modulton.
 * @param {Array} list nach Naehe sortiert (sortByProximity)
 * @returns {string}
 */
function birthdayListHtml(list) {
  const months = new Set(list.map((b) => String(b.next_birthday ?? '').slice(0, 7)).filter(Boolean));
  const grouped = list.length >= 2 * months.size;
  let month = '';
  return list.map((birthday, i) => {
    const key = String(birthday.next_birthday ?? '').slice(0, 7);
    const head = grouped && key && key !== month
      ? `<h2 class="list-group__title birthdays-month">${esc(formatMonthYear(key.slice(0, 4), key.slice(5, 7)))}</h2>`
      : '';
    if (key) month = key;
    return head + birthdayItemHtml(birthday, { next: i === 0 });
  }).join('');
}

function emptyStateHtml() {
  // `cake` ist dasselbe Zeichen wie CAKE_SVG - das Inline-SVG oben ist die
  // Lucide-Torte, von Hand kopiert, damit sie neben einem Namen stehen kann.
  // Im Leerzustand nimmt der Renderer den Lucide-Namen direkt.
  // Der EINE Leerzustand einer leeren Suche (R19) - hier stand nur der Satz
  // „Keine Ergebnisse gefunden." ohne Begriff und ohne Ausweg.
  if (state.query.trim()) {
    return searchEmptyHTML({ query: state.query, resetAttrs: { id: 'birthdays-reset-search' } });
  }
  // Bei `calendar: read` gehen mit dem CTA auch Beschreibung und Hinweis
  // (#1348): „Füge einen Geburtstag hinzu" und „Trage Geburtstage ein" laden
  // zu einer Handlung ein, die es hier nicht gibt. Der Titel bleibt als
  // Auskunft ueber den Zustand (Regel fuer alle Pakete aus #1265).
  const ro = readOnly();
  return sharedEmptyStateHTML({
    icon: 'cake',
    title: t('birthdays.emptyTitle'),
    description: ro ? '' : t('birthdays.emptyDescription'),
    hint: ro ? '' : t('emptyHint.birthdays'),
    action: ro ? null : { label: t('birthdays.addButton'), attrs: { id: 'birthdays-empty-cta' } },
  });
}

/**
 * @param {{repaint?: boolean}} [opts] nach einer Datenaenderung (Speichern,
 *   Import) zeichnet die Detailspalte den gewaehlten Geburtstag neu.
 */
const BIRTHDAY_ROW = '.swipe-row[data-swipe-id]';

/* `motion: true` setzt, wer die DATEN geaendert hat (angelegt, gespeichert,
 * geloescht, per "Rueckgaengig" zurueckgeholt): die neue Zeile zieht auf, und
 * was dadurch die Stelle wechselt, gleitet (utils/list-motion.js). Die Suche
 * zeichnet ohne Bewegung neu - dort wechselt die Frage, nicht die Liste. */
function renderList({ repaint = false, motion = false } = {}) {
  const host = _container.querySelector('#birthdays-list');
  if (!host) return;
  if (motion) redrawList(host, () => drawList(host, { repaint }), { selector: BIRTHDAY_ROW, keyAttr: 'data-swipe-id' });
  else {
    drawList(host, { repaint });
    stagger(host.querySelectorAll('.birthday-item'), { host });
  }
}

function drawList(host, { repaint = false } = {}) {
  if (state.loading) {
    host.setAttribute('aria-busy', 'true');
    host.replaceChildren();
    host.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 6, lines: 2 }));
    return;
  }
  host.removeAttribute('aria-busy');
  const list = filteredBirthdays();
  if (!list.length) {
    host.replaceChildren();
    host.insertAdjacentHTML('beforeend', emptyStateHtml());
    host.querySelector('#birthdays-empty-cta')?.addEventListener('click', () => openBirthdayModal({ mode: 'create' }));
    host.querySelector('#birthdays-reset-search')?.addEventListener('click', () => {
      state.query = '';
      _search?.clear();
      renderList();
      _search?.input?.focus();
    });
    if (window.lucide) window.lucide.createIcons({ el: host });
    _md?.refresh();
    return;
  }

  host.replaceChildren();
  host.insertAdjacentHTML('beforeend', birthdayListHtml(list));

  if (window.lucide) window.lucide.createIcons({ el: host });
  // Der Nudge-Hinweis gehoert zur GESTE und steht deshalb in deren Verdrahtung:
  // bei `calendar: read` gibt es keine Geste, und der Hinweis wuerde eine
  // Bedienung ankuendigen, die es nicht gibt - dazu einen der drei Hinweis-
  // Kredite aus dem localStorage verbrauchen (SWIPE_HINT_MAX in swipe-row.js).
  wireBirthdaySwipe(host);
  // Markierung neu setzen; ist der gewaehlte Geburtstag weg (geloescht,
  // weggesucht), faellt die Spalte auf den naechsten Eintrag (master-detail.js).
  _md?.refresh({ repaint });
}

/**
 * Wischbedienung der Liste (Redesign Runde 4, C-2). Dieselben zwei Aktionen,
 * die auf Zeigergeräten als Knöpfe in der Zeile stehen - zum Zeilenanfang hin
 * wischen bearbeitet, zum Zeilenende hin löscht.
 *
 * Beide federn zurück, statt hinauszufliegen: das Bearbeiten öffnet nur einen
 * Dialog und die Zeile bleibt, und das Löschen ist über den geteilten
 * Rückgängig-Weg (`scheduleUndoableDelete`) fünf Sekunden lang widerrufbar -
 * eine hinausgeflogene Karte hätte behauptet, die Sache sei erledigt.
 */
function wireBirthdaySwipe(host) {
  // BEI `calendar: read` BLEIBT DIE VERDRAHTUNG AUS. Die Geste hat kein
  // Markup, das man wegnehmen koennte, und ein Riegel erst im Ende-Handler
  // waere zu spaet - die Zeile ist dann schon weggewischt. Beide Seiten dieser
  // Liste schreiben (der Wisch zum Zeilenanfang oeffnet das Formular, der zum
  // Zeilenende loescht), es bleibt also keine Lese-Seite uebrig wie in
  // tasks.js - deshalb faellt der Aufruf ganz weg.
  //
  // DER RUECKGABEWERT IST FUER DIE MESSUNG DA und kostet nichts: kein Aufrufer
  // liest ihn. Dass eine Seite der Geste verdrahtet wurde, ist sonst nirgends
  // sichtbar (dieselbe Bauart wie `wireSwipeGestures` in tasks.js).
  const ro = readOnly();
  const optionen = {
    card: '.birthday-item',
    trailing: ro ? null : {
      reveal: '.swipe-reveal--delete',
      run: (row) => deleteBirthday(Number(row.dataset.swipeId)),
    },
    leading: ro ? null : {
      reveal: '.swipe-reveal--edit',
      run: (row) => {
        const birthday = state.birthdays.find((item) => item.id === Number(row.dataset.swipeId));
        if (birthday) openBirthdayModal({ mode: 'edit', birthday });
      },
    },
  };
  if (!ro) {
    wireSwipeRows(host, optionen);
    maybeShowSwipeHint(host);
  }
  return optionen;
}

/**
 * Das Werkzeugmenue im Kopf mit dem Import - als eigene Funktion, weil der
 * Import ZWEI Rechtefragen traegt und nur eine davon bisher gestellt wurde.
 *
 * EIN MENUE STATT EINES TEXTKNOPFS (Critique 2026-09-26, Runde 5): am Desktop
 * stand "Aus Kontakten importieren" als 219px-Sekundaerknopf neben dem 139px
 * breiten Primaerknopf - die Gewichtung stand kopf -, mobil als loses
 * Download-Icon. Verwalten gehoert ins EINE Werkzeugmenue des Kopfs
 * (`pageToolsMenuHtml`, Vorbild Dokumente), wie in Kontakten und Notizen.
 * Ohne Import gibt es nichts zu verwalten und damit kein Menue.
 *
 * `POST /birthdays/import` LEGT GEBURTSTAGE AN UND LIEST KONTAKTE. Der
 * Pfad-Guard des Servers misst den Pfad als `calendar`
 * (`moduleForPath('/birthdays/import')`), die Route selbst verlangt zusaetzlich
 * Sicht auf `contacts` (`contactsHidden` in server/routes/birthdays.js). Beide
 * Fragen stehen deshalb hier: die FREMDE fuer das Lesen, die EIGENE fuer das
 * Schreiben.
 *
 * Die fremde stand seit #1241 da, die eigene fehlte: bei `calendar: read` blieb
 * ein voll bedienbarer Knopf stehen, dessen Auswahl-Dialog am 403 endete - und
 * das war der halbe Befund dieser Seite in #1265.
 */
function importActionHtml() {
  if (readOnly() || moduleAccess('contacts') === 'none') return '';
  return pageToolsMenuHtml({
    id: 'birthdays-tools-menu',
    label: t('common.moreActions'),
    foldSearch: { input: 'birthdays-search', label: t('birthdays.searchPlaceholder') },
    items: [
      // `user-plus` statt `download` (Critique R22, D7): der Eintrag holt
      // Menschen aus dem Adressbuch, er laedt keine Datei herunter. Seit R23
      // (Critique G1 P3 "Import-Icon mehrdeutig") das Zeichen der Kontakte:
      // `user-plus` las sich wie "Person anlegen", nicht wie "aus Kontakten".
      { action: 'import-contacts', label: t('birthdays.importButton'), icon: 'book-user' },
    ],
  });
}

function renderPage() {
  // Reference page for PAGE-COMPOSITION.md: geometry only via page-layout helpers.
  // Header and body sections share --layout-reading (PAGE-002).
  _container.replaceChildren();
  const tools = importActionHtml();
  _container.insertAdjacentHTML('beforeend', renderAppPage({
    mode: 'reading',
    // Liste + Detail (R10 L5, A2): am Desktop liessen die Geburtstage rechts
    // 436px leer. Die Seitenwurzel ist der Container der Schwelle.
    className: 'birthdays-page app-page--list-detail app-page--fold-head',
    legacyAlias: false,
    header: renderPageHeader({
      wrap: true,
      narrow: true,
      titleTools: true,
      // Ohne Werkzeug gibt es kein "...", die Lupe bleibt dann stehen (#2443).
      foldSearch: Boolean(tools),
      className: 'birthdays-toolbar',
      title: renderPageTitle(t('birthdays.title')),
      center: renderPageSearch({
        id: 'birthdays-search',
        label: t('birthdays.searchPlaceholder'),
        placeholder: t('birthdays.searchPlaceholder'),
        value: state.query,
        clearLabel: t('common.searchClear'),
        className: 'birthdays-toolbar__search page-toolbar__center',
      }),
      // Actions slot: Import + desktop-docked primary (dockFabIntoToolbar).
      // Welche zwei Rechte der Import-Knopf braucht, steht an
      // `importActionHtml()`; die Durchsetzung bleibt serverseitig.
      actions: renderPageActions(tools),
    }),
    body: renderPageBody({
      content: [
        // Der Dauerhinweis „erscheint auch im Kalender" stand hier als 41px
        // ueber jeder Liste (R16). Er steht wortgleich im Dialog, an der
        // Stelle, an der die Entscheidung faellt.
        renderListSection({
          className: 'birthdays-list-section',
          content: `
            <div class="split-view birthdays-split">
              <div class="split-view__list birthdays-split__list">
                <div class="row-carrier birthdays-list" id="birthdays-list"></div>
              </div>
              ${splitViewDetailHtml({
                id: 'birthdays',
                label: t('birthdays.detailPaneLabel'),
                empty: { icon: 'cake', title: t('birthdays.pickOne'), hint: t('birthdays.pickOneHint') },
              })}
            </div>`,
        }),
      ].join('\n'),
    }),
    trailing: `
      <button class="page-fab" id="fab-new-birthday" aria-label="${t('birthdays.addButton')}" data-dock-label="${t('newLabel.birthdays')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>`,
  }));

  renderList();
  if (window.lucide) window.lucide.createIcons({ el: _container });
}

function bindEvents() {
  // Den FAB blendet CSS aus (html[data-module-readonly]); der Handler bleibt
  // trotzdem gesperrt - ausgeblendet ist nicht unerreichbar.
  findPageFab('fab-new-birthday').addEventListener('click', () => openBirthdayModal({ mode: 'create' }));
  // Werkzeugmenue: der Eintrag laeuft ueber data-action (popover-menu.js
  // schliesst das Panel in der Capture-Phase, bevor der Dialog aufgeht).
  installPopoverMenus(_container);
  _container.querySelector('.birthdays-toolbar')?.addEventListener('click', (e) => {
    const item = pageToolsActionEl(e.target, 'import-contacts');
    if (item && !readOnly()) openImportModal();
  });

  // Deep-Link aus dem Kontakt-Import („Zu Geburtstagen"): Kandidaten-Modal direkt
  // öffnen, statt den Nutzer den Import-Button selbst suchen zu lassen.
  try {
    if (sessionStorage.getItem('yuvomi:birthdays:autoImport')) {
      sessionStorage.removeItem('yuvomi:birthdays:autoImport');
      // Dieselbe Bedingung wie am Knopf: ein stehen gebliebenes Flag oeffnete
      // sonst ein Modal, das nur noch einen 403-Toast zeigen kann.
      if (!readOnly() && moduleAccess('contacts') !== 'none') openImportModal();
    }
  } catch { /* sessionStorage evtl. nicht verfügbar */ }

  _search = wirePageSearch(_container, {
    id: 'birthdays-search',
    delay: 0,
    onQuery: (value) => {
      state.query = value;
      renderList();
    },
  });

  _container.querySelector('#birthdays-list').addEventListener('click', onListClick);
}

/**
 * Der delegierte Klick der Liste - benannt, damit sich messen laesst, wohin
 * ein Tipp bei `read` fuehrt (der Handler haengt sonst am Seitencontainer).
 *
 * `data-open` ist der EINE lesende Weg und steht deshalb VOR dem Riegel: er
 * fuehrt durch `openBirthdayModal`, und das oeffnet bei `read` die
 * Leseansicht statt des Editors, mit Schreibrecht den Editor. Die Textspalte
 * traegt ihn fuer beide (birthdayItemHtml, H8); Wisch und Stift bleiben
 * zusaetzliche Wege.
 */
async function onListClick(e) {
  const open = e.target.closest('[data-open]');
  if (open) {
    // Ab der Schwelle waehlt der Tipp aus (Detailspalte), darunter oeffnet er
    // das Leseblatt (R17, E7; bei Nur-lesen die Leseansicht) - das entscheidet
    // der Baustein.
    if (_md) { _md.open(open.dataset.open, open); return; }
    const birthday = state.birthdays.find((item) => item.id === Number(open.dataset.open));
    if (birthday) openBirthdaySheet(birthday);
    return;
  }
  const action = e.target.closest('[data-action]');
  if (!action) return;
  // Beide `data-action` dieser Liste schreiben; eine Positivliste haette
  // nichts aufzunehmen. Das Markup nimmt die Affordanz, das hier die Wirkung.
  if (readOnly()) return;
  const id = Number(action.dataset.id);
  const birthday = state.birthdays.find((item) => item.id === id);
  if (!birthday) return;
  if (action.dataset.action === 'edit') {
    openBirthdayModal({ mode: 'edit', birthday });
    return;
  }
  if (action.dataset.action === 'delete') {
    deleteBirthday(id);
  }
}

// Ohne Bild und ohne Namen stand hier das "?" aus initials() - es las sich
// wie ein Hilfe-Knopf (Critique 2026-09-26). Die Kamera sagt, was ein Tipp
// auf die Flaeche tut; mit Namen bleiben die Initialen.
/**
 * WAS HINTER "WEITERE ANGABEN" STEHT (R23 S10, Critique G1 P3 "Aufklapper
 * ohne Inhaltsangabe"). Der Aufklapper hiess nur "Weitere Angaben" - wer einen
 * Namenstag oder eine Erinnerung suchte, musste ihn oeffnen, um es zu wissen.
 * Aus denselben Beschriftungen wie die Felder (wie im Termin-Dialog,
 * eventAdvancedTopics), als Liste der Sprache.
 */
function birthdayAdvancedTopics(withContact) {
  const topics = [
    withContact ? t('newLabel.contacts') : null,
    t('birthdays.nameDayLabel'),
    t('birthdays.notesLabel'),
    t('reminders.sectionTitle'),
  ].filter(Boolean);
  try {
    return new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(topics);
  } catch {
    return topics.join(', ');
  }
}

function birthdayPreviewHtml(name, photoData) {
  if (photoData) return `<img class="birthday-preview__image" src="${photoData}" alt="${esc(name || '')}">`;
  if (!String(name || '').trim()) return '<i data-lucide="camera" class="birthday-preview__glyph" aria-hidden="true"></i>';
  return `<span class="birthday-preview__fallback">${esc(initials(name, '?'))}</span>`;
}

// --------------------------------------------------------
// Leseansicht bei `calendar: read` (#1348)
// --------------------------------------------------------

// Die Einheiten des Editors („Benutzerdefiniert") als Intl-Einheiten. Ein
// unbekannter Wert zaehlt als Minuten - so rechnet `getOffsetMinutes()` in
// server/services/birthdays.js, und so zeigt ihn der Editor (die erste Option).
const REMINDER_UNIT_TO_INTL = {
  minutes: 'minute', hours: 'hour', days: 'day', weeks: 'week',
};

/**
 * Die Erinnerung, so wie die Leseansicht sie nennt - oder '' fuer „keine Zeile".
 *
 * Eine VORGABE heisst wie im Editor („1 Tag vorher", „Keine"). Eine eigene
 * Angabe steht als Dauer da („3 Tage"): der Editor zeigt sie als zwei Felder,
 * Anzahl und Einheit, und der Zahlformatierer setzt die Pluralform, die ein
 * zusammengeklebtes „3" + „Tage" in keiner Sprache sicher traefe. Er kommt
 * aus `formatUnit()` (#1365): Wort und Pluralform aus der UI-Sprache, die Zahl
 * aus der Format-Locale der Region (#521) - wie in `formatFastingDuration()`
 * (utils/health-fasting.js).
 *
 * KEIN GESPEICHERTER WERT HEISST „AM TAG", wie im Editor. Bis #1363 schwieg die
 * Leseansicht hier, weil Editor („1 Tag vorher") und Server (am Tag selbst)
 * sich widersprachen; seit beide `storedReminderOffset()` folgen, nennt sie
 * dieselbe Angabe. Ein Wert, den keine Vorgabe kennt, heisst wie seine Option
 * im Editor („2 Wochen vorher", `birthdayReminderOptions()`, #1367).
 */
function reminderReadText(birthday) {
  const offset = storedReminderOffset(birthday);
  if (offset === 'custom') {
    const amount = Number.parseInt(birthday.reminder_custom_amount, 10) || 1;
    const unit = REMINDER_UNIT_TO_INTL[birthday.reminder_custom_unit || 'days'] || 'minute';
    return formatUnit(amount, unit, { unitDisplay: 'long' });
  }
  return birthdayReminderOptions(birthday).find((o) => o.value === offset)?.label ?? '';
}

/**
 * Der Namenstag als Tag und Monat („12. Mai") - so steht er im Editor, als
 * Monat und Tag, ohne Jahr. Das Jahr 2000 ist ein Schaltjahr, der 29.02.
 * bleibt also ein gueltiger Tag.
 */
function nameDayReadText(nameDay) {
  const [month, day] = String(nameDay || '').split('-').map(Number);
  if (!month || !day) return '';
  return new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2000, month - 1, day)));
}

/**
 * Was der Editor zeigt, ohne ein einziges Bedienelement: Bild, Geburtsdatum,
 * Namenstag, Notiz und Erinnerung. Der Name steht im Titel des Dialogs, wie
 * der Titel des Zettels in notes.js. Die zwei Hinweissaetze des Editors
 * (Kalender, Namenstag) erklaeren das Ausfuellen und bleiben weg.
 */
function birthdayReadHtml(birthday) {
  return `
    <div class="birthday-modal birthday-modal--read" data-view="read" data-birthday-id="${birthday.id}">
      <div class="birthday-modal__identity">
        <div class="birthday-modal__photo-wrap" aria-hidden="true">
          <span class="birthday-avatar-editor birthday-avatar-editor--static">
            ${birthdayPreviewHtml(birthday.name, birthday.photo_data || null)}
          </span>
        </div>
        <div class="birthday-modal__fields detail-view">
          <div class="detail-view__rows">
            ${readRowHtml({ icon: 'cake', label: t('birthdays.birthDateLabel'), value: birthDateText(birthday.birth_date, birthday.year_unknown) })}
            ${readRowHtml({ icon: 'calendar-heart', label: t('birthdays.nameDay'), value: nameDayReadText(birthday.name_day) })}
            ${readRowHtml({ icon: 'align-left', label: t('birthdays.notesLabel'), value: birthday.notes || '', multiline: true })}
            ${readRowHtml({ icon: 'bell', label: t('reminders.offsetLabel'), value: reminderReadText(birthday) })}
          </div>
        </div>
      </div>
    </div>`;
}

/**
 * Der Geburtstag bei `calendar: read`: Leseansicht, sonst nichts.
 *
 * DIESELBE BAUART WIE DER ZETTEL (`openNoteReadModal` in notes.js, #1311): ein
 * eigener Dialog statt des Editors mit abgeschalteten Teilen, denn jedes Stueck
 * des Editors schreibt - das Bild laedt hoch und loescht, die Felder speichern,
 * die Fusszeile loescht. Ein `disabled`-Formular waere das Versprechen mit
 * Grauschleier. Kein Fusszeilen-Knopf: es gibt nichts zu tun, das X schliesst.
 */
function openBirthdayReadModal(birthday) {
  openSharedModal({
    title: birthday.name,
    size: 'md',
    content: birthdayReadHtml(birthday),
    onSave(panel) {
      window.lucide?.createIcons({ el: panel });
    },
  });
}

/**
 * DARF DER DIALOG MIT EINEM KONTAKT VERKNUEPFEN? (Critique R22, D7)
 *
 * Die Auswahl listet das Adressbuch, und der Server verlangt dafuer das
 * Leserecht auf `contacts` (routes/birthdays.js `checkContactLink`) - ohne es
 * gaebe es nur "Keiner" und ein 403. Ein haushaltweit abgeschaltetes Modul
 * hat keine Kontakte, die man verknuepfen wollte. Mitglieder-Geburtstage
 * haengen am Konto (`family_user_id`), nicht an einem Kontakt.
 */
/** Absagen, nach denen die Kontaktauswahl des Dialogs neu geladen wird. */
const CONTACT_CHOICE_REFUSALS = new Set(['birthdays_contact_linked', 'birthdays_selected_contact_not_found']);

function mayLinkContacts(birthday) {
  if (birthday?.family_user_id) return false;
  return moduleAccess('contacts') !== 'none' && !window.yuvomi?.isModuleDisabled?.('contacts');
}

/**
 * "Mit Kontakt verknuepfen": eine Auswahl wie die Erinnerung darunter. Sie
 * steht sofort mit dem verknuepften Kontakt (`contact_name` liefert der
 * Server mit), die freien Kontakte reicht `fillContactLinkOptions` nach.
 * Der Hinweis sagt, was die Verknuepfung tut und was nicht: das Datum folgt
 * dem Kontakt NICHT (#2124 bleibt eigenstaendig).
 */
function contactLinkFieldHtml(birthday) {
  const current = birthday?.contact_id
    ? `<option value="${esc(String(birthday.contact_id))}" selected>${esc(birthday.contact_name || t('birthdays.contactSuggestLabel'))}</option>`
    : '';
  return `
    <div class="form-group" id="bd-contact-group">
      <label class="form-label" for="bd-contact">${t('birthdays.contactLinkLabel')}</label>
      <select class="form-input birthday-modal__select" id="bd-contact" aria-describedby="bd-contact-hint">
        <option value="">${t('birthdays.contactLinkNone')}</option>
        ${current}
      </select>
      <p class="form-hint" id="bd-contact-hint">${t('birthdays.contactLinkHint')}</p>
    </div>`;
}

/**
 * Reicht die verknuepfbaren Kontakte nach: jeder, der noch keinen Geburtstag
 * traegt, dazu der eigene. Die Kandidatenliste des Imports kennt beides
 * (`already_imported`, auch fuer Kontakte ohne Datum). Nachgereichte
 * Optionen sind keine Eingabe - der Tausch laeuft deshalb ueber
 * `swapFieldsKeepingDirtyBase`, sonst fragte das Schliessen nach Aenderungen,
 * die niemand gemacht hat. Gibt es nichts zu verknuepfen, faellt das Feld weg.
 * Ein Fehler beim Laden laesst die Auswahl stehen, wie sie ist.
 */
async function fillContactLinkOptions(panel, select, birthday) {
  let candidates;
  try {
    candidates = (await api.get('/birthdays/import/candidates')).data ?? {};
  } catch {
    return;
  }
  if (!select.isConnected) return;
  const current = birthday?.contact_id ?? null;
  const linkable = [...(candidates.withBirthday ?? []), ...(candidates.withoutBirthday ?? [])]
    .filter((c) => !c.already_imported || c.id === current)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), getLocale(), { sensitivity: 'base' }));
  swapFieldsKeepingDirtyBase(panel, () => {
    if (!linkable.length && !current) {
      select.closest('#bd-contact-group')?.remove();
      return;
    }
    // Die Wahl bleibt, solange es sie noch gibt - nach einer Absage (409,
    // Kontakt weg) faellt sie auf "Keiner".
    const keep = select.value;
    const stillThere = keep === '' || linkable.some((c) => String(c.id) === keep);
    const option = (value, label) => {
      const node = document.createElement('option');
      node.value = value;
      node.textContent = label;
      return node;
    };
    select.replaceChildren(option('', t('birthdays.contactLinkNone')), ...linkable.map((c) => option(String(c.id), c.name)));
    select.value = stillThere ? keep : '';
  });
}

/**
 * Verknuepft einen Geburtstag mit einem Kontakt (D7) - die Folgeaktion des
 * ruhigen Hinweises "Ein Kontakt heisst genauso". Danach steht an der
 * Datumszeile "Kontakt anzeigen", und der Fokus geht dorthin: der Knopf, auf
 * dem er stand, ist mit dem Hinweis weg.
 *
 * @param {object} birthday
 * @param {number} contactId
 * @param {{ button?: HTMLButtonElement|null, onLinked?: ((fresh: object) => void)|null }} [opts]
 */
async function linkBirthdayToContact(birthday, contactId, { button = null, onLinked = null } = {}) {
  if (readOnly()) return;
  if (button) button.disabled = true;
  const owner = _container;
  try {
    await api.put(`/birthdays/${birthday.id}`, { contact_id: contactId });
    window.yuvomi?.showToast(t('birthdays.linkedToast'), 'success');
    await reloadAfterSave(() => loadData());
    if (_container !== owner) return;
    renderList({ repaint: true });
    const fresh = state.birthdays.find((b) => b.id === birthday.id);
    if (fresh) onLinked?.(fresh);
    // Die Spalte zeichnet ihr Detail einen Mikrotakt spaeter (master-detail.js
    // `paint` wartet auf den Renderer) - der Fokus folgt im naechsten Bild.
    const nextFrame = globalThis.requestAnimationFrame ?? ((fn) => setTimeout(fn, 0));
    nextFrame(() => document.getElementById('birthday-detail-contact')?.focus());
  } catch (err) {
    if (button?.isConnected) button.disabled = false;
    window.yuvomi?.showToast(errorSentence(err), 'danger');
  }
}

/**
 * Der ruhige Hinweis (D7): ein unverknuepfter Geburtstag, dessen Name genau
 * einem unverknuepften Kontakt gleicht (`suggested_contact_id`, vom Server
 * nur mit Kontakte-Leserecht). Eine Zeile wie jede andere der Ansicht, mit
 * "Verknuepfen" als Folgeaktion - kein Banner, keine Farbe. Ohne Schreibrecht
 * gibt es nichts zu tun, also auch keine Zeile.
 */
function contactSuggestionRow(birthday, onLinked) {
  if (!birthday.suggested_contact_id || birthday.contact_id || readOnly()) return null;
  return {
    icon: 'book-user',
    label: t('birthdays.contactSuggestLabel'),
    value: t('birthdays.contactSuggestValue'),
    action: {
      id: 'birthday-detail-link',
      label: t('birthdays.linkContact'),
      icon: 'link',
      onClick: ({ button } = {}) => linkBirthdayToContact(birthday, birthday.suggested_contact_id, { button, onLinked }),
    },
  };
}

function openBirthdayModal({ mode, birthday = null }) {
  // Der Riegel steht VOR jeder Vorbereitung: der Anlegeweg entfaellt ganz, ein
  // bestehender Geburtstag geht als Leseansicht auf (Muster aus notes.js).
  if (readOnly()) {
    if (mode === 'edit' && birthday) openBirthdayReadModal(birthday);
    return;
  }
  const isEdit = mode === 'edit';
  let photoData = birthday?.photo_data || null;
  const today = todayKey();

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('birthdays.editTitle') : t('birthdays.newTitle'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4).
    initialFocus: dialogInitialFocus(isEdit),
    content: `
      <div class="birthday-modal">
        <div class="birthday-modal__identity">
          ${/* EIN BEDIENELEMENT FUER DAS BILD (Critique R24 G1-Geburtstage-P3-1,
               Baustein `.media-picker` in layout.css): die Scheibe IST die Wahl,
               das Stift-Abzeichen sagt es; der zweite Knopf mit demselben Stift
               daneben ist weg. "Bild entfernen" steht nur mit Bild darunter, als
               Text - eine andere Handlung, kein zweiter Weg zur selben. */ ''}
          <div class="birthday-modal__photo-wrap">
            <span class="media-picker">
              <button type="button" class="birthday-avatar-editor" id="birthday-preview" aria-label="${t('birthdays.photoLabel')}">
                ${birthdayPreviewHtml(birthday?.name || '', photoData)}
              </button>
              ${mediaPickerBadgeHtml()}
            </span>
            <input class="sr-only" id="bd-photo" type="file" accept="image/png,image/jpeg,image/webp"
                   aria-label="${t('birthdays.photoLabel')}" tabindex="-1">
            <button type="button" class="btn btn--ghost btn--sm media-picker__remove" id="bd-remove-photo"${photoData ? '' : ' hidden'}>${t('birthdays.removePhoto')}</button>
          </div>
          <div class="birthday-modal__fields">
            <div class="form-group">
              <label class="form-label" for="bd-name">${t('birthdays.nameLabel')}${REQUIRED_MARK}</label>
              <input class="form-input" id="bd-name" type="text" value="${esc(birthday?.name || '')}" autocomplete="name" required>
            </div>
            ${birthDateFieldHtml({
              id: 'bd-birth-date',
              label: t('birthdays.birthDateLabel'),
              value: birthday?.birth_date || '',
              yearUnknown: birthday?.year_unknown,
              max: today,
              required: true,
              // DER HINWEIS STEHT IM KOPF, BEIM DATUM (R24, Critique
              // G1-Geburtstage-P3-1): was mit dem Datum geschieht (Kalender,
              // Erinnerung), sagt der Hinweis des Felds, wo es eingegeben wird -
              // nicht mehr unter dem Aufklapper ueber dem Fuss.
              hint: t('birthdays.calendarHint'),
            })}
          </div>
        </div>
        ${advancedSection(`
          ${mayLinkContacts(birthday) ? contactLinkFieldHtml(birthday) : ''}
          ${renderNameDayField(birthday)}
          <div class="form-group">
            <label class="form-label" for="bd-notes">${t('birthdays.notesLabel')}</label>
            <textarea class="form-input" id="bd-notes" rows="3" placeholder="${t('birthdays.notesPlaceholder')}">${esc(birthday?.notes || '')}</textarea>
          </div>
          ${renderBirthdayReminderSection(birthday)}`,
          { open: isEdit && (!!birthday?.contact_id || !!birthday?.name_day || !!birthday?.notes || reminderOpensAdvanced(birthday)),
            hint: birthdayAdvancedTopics(mayLinkContacts(birthday)) })}
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? `<button type="button" class="btn btn--danger-outline" id="bd-delete">
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
          </button>` : '<div></div>'}
          <div class="birthday-modal__footer-actions">
            <button class="btn btn--secondary" type="button" id="bd-cancel">${t('common.cancel')}</button>
            <button class="btn btn--primary" type="button" id="bd-save">${isEdit ? t('common.save') : t('common.add')}</button>
          </div>
        </div>
      </div>
    `,
    size: 'md',
    onSave(panel) {
      const nameInput = panel.querySelector('#bd-name');
      const preview = panel.querySelector('#birthday-preview');
      const fileInput = panel.querySelector('#bd-photo');
      // Den Entfernen-Knopf gibt es nur mit Bild: ein roter Muelleimer fuer
      // ein Bild, das es nicht gibt, war eine Handlung ohne Gegenstand.
      const removePhoto = panel.querySelector('#bd-remove-photo');
      const renderPreview = () => {
        preview.replaceChildren();
        preview.insertAdjacentHTML('beforeend', birthdayPreviewHtml(nameInput.value.trim(), photoData));
        window.lucide?.createIcons({ el: preview });
        removePhoto.hidden = !photoData;
      };
      nameInput.addEventListener('input', renderPreview);
      preview.addEventListener('click', () => fileInput?.click());
      fileInput?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        // Das Feld ist ein Transportmittel, kein Zustand - sofort leeren, wie
        // beim Kachelbild (`quick-links-manager.js`). Bleibt der Dateiname
        // stehen, feuert `change` beim nächsten Griff zu DERSELBEN Datei nicht
        // mehr, und „nochmal anders zuschneiden" täte gar nichts.
        e.target.value = '';
        let ImageProblemType = null;
        try {
          const { pickCroppedImage, ImageProblem } = await import('/utils/avatar-crop.js');
          ImageProblemType = ImageProblem;
          const cropped = await pickCroppedImage(file);
          // Abgebrochener Zuschnitt: das bisherige Bild bleibt stehen.
          if (cropped === undefined) return;
          photoData = cropped;
          renderPreview();
        } catch (err) {
          // Die Pruefung des Bildes sagt ihren Satz; jeder andere Wurf den
          // allgemeinen, nie seinen eigenen, unuebersetzten Text (#1909).
          window.yuvomi?.showToast(
            ImageProblemType && err instanceof ImageProblemType ? err.sentence : t('common.errorGeneric'),
            'danger',
          );
        }
      });
      removePhoto.addEventListener('click', () => {
        photoData = null;
        if (fileInput) fileInput.value = '';
        renderPreview();
        // Der Knopf verschwindet unter dem Fokus - der Fokus geht an "Bild
        // waehlen" daneben, nicht an BODY.
        photoEdit?.focus();
      });

      const birthDateField = wireBirthDateField(panel, 'bd-birth-date');

      // Die Auswahl steht mit dem, was der Geburtstag schon weiss (verknuepft:
      // sein Kontakt, sonst "Keiner"); die uebrigen Kontakte kommen nach.
      const contactSelect = panel.querySelector('#bd-contact');
      const contactAsOpened = contactSelect?.value ?? '';
      if (contactSelect) fillContactLinkOptions(panel, contactSelect, birthday);

      const reminderOffset = panel.querySelector('#bd-reminder-offset');
      const reminderCustom = panel.querySelector('#bd-reminder-custom');
      reminderOffset?.addEventListener('change', () => {
        if (reminderCustom) reminderCustom.hidden = reminderOffset.value !== 'custom';
      });
      // DIE ERINNERUNG GEHT NUR MIT, WENN JEMAND SIE GEWAEHLT HAT (#1363). Die
      // Auswahl zeigt fuer einen Geburtstag ohne gespeicherten Wert „am Tag"
      // (`storedReminderOffset()`), der Server fuehrt ihn als `null`. Wer den
      // Dialog nur oeffnet und speichert, soll keinen Wert festschreiben, den
      // niemand gewaehlt hat - auch nicht Anzahl und Einheit der eigenen
      // Angabe, die bei jeder anderen Vorgabe verborgen mitstehen.
      const readReminder = () => ({
        reminder_offset: panel.querySelector('#bd-reminder-offset').value,
        reminder_custom_amount: panel.querySelector('#bd-reminder-custom-amount').value,
        reminder_custom_unit: panel.querySelector('#bd-reminder-custom-unit').value,
      });
      const reminderAsOpened = readReminder();

      const nameDayMonth = panel.querySelector('#bd-name-day-month');
      const nameDayDay = panel.querySelector('#bd-name-day-day');
      const refreshNameDayDays = (preferredDay = '') => {
        if (!nameDayDay) return;
        const option = (value, label) => {
          const node = document.createElement('option');
          node.value = value;
          node.textContent = label;
          node.selected = value === preferredDay;
          return node;
        };
        const options = [option('', t('birthdays.nameDayDayPlaceholder'))];
        const dayCount = daysInNameDayMonth(nameDayMonth?.value);
        for (let day = 1; day <= dayCount; day++) {
          const value = String(day).padStart(2, '0');
          options.push(option(value, String(day)));
        }
        nameDayDay.replaceChildren(...options);
        nameDayDay.disabled = !nameDayMonth?.value;
      };
      nameDayMonth?.addEventListener('change', () => refreshNameDayDays(nameDayDay?.value));
      panel.querySelector('#bd-name-day-clear')?.addEventListener('click', () => {
        if (nameDayMonth) nameDayMonth.value = '';
        refreshNameDayDays();
        nameDayMonth?.focus();
      });

      panel.querySelector('#bd-cancel').addEventListener('click', closeModal);
      // Löschen verwirft die Eingaben ohnehin mit dem Datensatz: der Dirty-Guard
      // hätte hier erst nach dem Verwerfen von Feldern gefragt, die gleich mit
      // weggehen - zwei Rückfragen für eine Entscheidung (#625-Muster). Der
      // await hält das Löschen zurück, bis der Overlay-Slot wirklich frei ist;
      // das Shared-Modal kennt kein Stacking (siehe _suspendActiveModal).
      panel.querySelector('#bd-delete')?.addEventListener('click', async () => {
        await closeModal({ force: true });
        deleteBirthday(birthday.id);
      });
      panel.querySelector('#bd-save').addEventListener('click', async () => {
        const saveBtn = panel.querySelector('#bd-save');
        // Mit Jahr wie bisher aus dem Datumswaehler; ohne Jahr aus Monat und
        // Tag, mit dem Platzhalterjahr, das der Server ohnehin setzt (#2095).
        const birth = birthDateField.read();
        const birthDateRaw = birth.raw;
        const birthDate = birth.yearUnknown ? birth.date : parseDateInput(birthDateRaw);
        // DER FEHLER STEHT AM FELD (R23, D8): Name und Datum sind Pflicht und
        // tragen den Stern; wer sie leer laesst, landet im Feld, statt einen
        // Sammel-Toast zu lesen, der nicht sagt, welches gemeint ist.
        const nameInput = panel.querySelector('#bd-name');
        const dateMissing = !birthDate || !isDateInputValid(birthDateRaw);
        if (reportFieldErrors([
          !nameInput.value.trim() && [nameInput, t('common.nameRequired')],
          birth.yearUnknown && (!birth.complete || dateMissing)
            && [panel.querySelector('#bd-birth-date-month'), t('birthdays.yearlessIncomplete')],
          !birth.yearUnknown && dateMissing && [panel.querySelector('#bd-birth-date'), t('common.required')],
        ])) return;
        const nameDay = normalizeNameDaySelection(nameDayMonth?.value, nameDayDay?.value);
        if (!nameDay.complete) {
          window.yuvomi?.showToast(t('birthdays.nameDayIncomplete'), 'warning');
          return;
        }
        const body = {
          name: panel.querySelector('#bd-name').value.trim(),
          birth_date: birthDate,
          year_unknown: birth.yearUnknown,
          name_day: nameDay.value,
          notes: panel.querySelector('#bd-notes').value.trim(),
          photo_data: photoData,
        };
        // Ein neuer Geburtstag schreibt, was die Auswahl zeigt; ein bestehender
        // nur, was sich seit dem Oeffnen geaendert hat. Fehlt das Feld, laesst
        // `PUT /birthdays/:id` den gespeicherten Wert stehen.
        // Geprueft wird nur, was mitgeht: eine gespeicherte Anzahl ausserhalb
        // 1-999, die niemand angefasst hat, laesst eine Namensaenderung nicht
        // scheitern - der Server nimmt sie unveraendert zurueck (#1384).
        // Die Verknuepfung geht nur mit, wenn sie sich geaendert hat - wie die
        // Erinnerung. Ein neuer Geburtstag ohne Auswahl schickt nichts.
        if (contactSelect && contactSelect.value !== contactAsOpened) {
          body.contact_id = contactSelect.value === '' ? null : Number(contactSelect.value);
        }
        const { reminder, invalid } = reminderToSave(readReminder());
        const reminderChanged = !isEdit
          || Object.keys(reminder).some((key) => reminder[key] !== reminderAsOpened[key]);
        if (reminderChanged) Object.assign(body, reminder);
        const reminderInvalid = reminderChanged && invalid;

        if (reminderInvalid) {
          window.yuvomi?.showToast(t('birthdays.reminderAmountInvalid', { max: REMINDER_AMOUNT_MAX }), 'warning');
          panel.querySelector('#bd-reminder-custom-amount')?.focus();
          return;
        }

        saveBtn.disabled = true;
        const owner = _container;
        const dialog = captureModalContext();
        try {
          if (isEdit) {
            await api.put(`/birthdays/${birthday.id}`, body);
            window.yuvomi?.showToast(t('birthdays.updatedToast'), 'success');
          } else {
            await api.post('/birthdays', body);
            window.yuvomi?.showToast(t('birthdays.createdToast'), 'success');
          }
          await reloadAfterSave(() => loadData());
          renderList({ repaint: true, motion: true });
          // Nur dieser Dialog, nicht einer, der waehrend der Anfrage
          // aufgegangen ist (#1997).
          closeModal({ force: true, context: dialog });
        } catch (err) {
          window.yuvomi?.showToast(errorSentence(err), 'danger');
          saveBtn.disabled = false;
          // Der gewaehlte Kontakt ist inzwischen vergeben oder weg (D7): der
          // Dialog bleibt offen und bietet die Kontakte an, die es jetzt gibt.
          if (contactSelect && CONTACT_CHOICE_REFUSALS.has(err?.data?.reason)) {
            fillContactLinkOptions(panel, contactSelect, birthday);
          }
          // Den Geburtstag gibt es nicht mehr (#1909): das Formular geht zu,
          // solange es das offene ist, und der Eintrag faellt aus der Liste.
          if (isEdit && isAlreadyDeleted(err, 'birthdays_birthday_not_found')) {
            closeModal({ force: true, context: dialog });
            state.birthdays = state.birthdays.filter((b) => b.id !== birthday.id);
            updateBirthdayBadge();
            if (_container === owner) renderList({ repaint: true });
          }
        }
      });
    },
  });
}

function importCandidateRowHtml(c) {
  if (c.already_imported) {
    return `
      <div class="bd-import-row bd-import-row--done">
        <span class="bd-import-row__check" aria-hidden="true"><i data-lucide="check"></i></span>
        <span class="bd-import-row__name">${esc(c.name)}</span>
        <span class="bd-import-row__date">${esc(birthDateShort(c.birthday, c.birthday_year_unknown))}</span>
        <span class="bd-import-row__badge">${t('birthdays.importAlreadyAdded')}</span>
      </div>`;
  }
  // Gibt es den Menschen schon als Geburtstag (gleicher Name oder Tag, vom
  // Server als `suggested_birthday_id`), legte der Haken eine zweite Zeile an.
  // Die Zeile fragt stattdessen "Mit X verknuepfen?" (R23, G5-P2).
  if (c.suggested_birthday_id) {
    return `
      <div class="bd-import-row bd-import-row--suggest">
        <span class="bd-import-row__text">
          <span class="bd-import-row__name">${esc(c.name)}</span>
          <span class="bd-import-row__hint">${esc(t('birthdays.importLinkSuggest', { name: c.suggested_birthday_name ?? '' }))}</span>
        </span>
        <span class="bd-import-row__date">${esc(birthDateShort(c.birthday, c.birthday_year_unknown))}</span>
        <button class="btn btn--secondary btn--sm" type="button" data-import-link="${c.suggested_birthday_id}" data-contact-id="${c.id}">${t('birthdays.linkContact')}</button>
      </div>`;
  }
  return `
    <label class="bd-import-row">
      <input type="checkbox" value="${c.id}">
      <span class="bd-import-row__name">${esc(c.name)}</span>
      <span class="bd-import-row__date">${esc(birthDateShort(c.birthday, c.birthday_year_unknown))}</span>
    </label>`;
}

async function openImportModal() {
  if (readOnly()) return;
  // Kommen die Kandidaten erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht der Import nicht mehr auf (#1997).
  const context = captureOpenContext();
  let candidates;
  try {
    const res = await api.get('/birthdays/import/candidates');
    candidates = res.data;
  } catch (err) {
    window.yuvomi?.showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    return;
  }
  if (!isModalContextCurrent(context)) return;

  const withBirthday = candidates.withBirthday ?? [];
  const withoutBirthday = candidates.withoutBirthday ?? [];
  const hasCandidates = withBirthday.length > 0;

  const listHtml = hasCandidates
    ? `<div class="bd-import__list">${withBirthday.map(importCandidateRowHtml).join('')}</div>`
    : emptyHintHTML(t('birthdays.importEmpty'));

  const withoutHtml = withoutBirthday.length
    ? `<details class="bd-import__without">
         <summary>${t('birthdays.importNoBirthdaySection')} (${withoutBirthday.length})</summary>
         <p class="bd-import__without-hint">${t('birthdays.importNoBirthdayHint')}</p>
         <div class="bd-import__without-list">
           ${withoutBirthday.map((c) => `<span class="bd-import__without-name">${esc(c.name)}</span>`).join('')}
         </div>
       </details>`
    : '';

  openSharedModal({
    title: t('birthdays.importTitle'),
    size: 'md',
    content: `
      <div class="bd-import">
        <p class="bd-import__intro">${t('birthdays.importIntro')}</p>
        <span class="sr-only" role="status" aria-live="polite" id="bd-import-status"></span>
        ${withBirthday.some((c) => !c.already_imported && !c.suggested_birthday_id) ? `
          <div class="bd-import__bar">
            <button class="btn btn--ghost btn--sm" type="button" id="bd-import-toggle">${t('contacts.importSelectAll')}</button>
          </div>` : ''}
        ${listHtml}
        ${withoutHtml}
        <p class="form-hint form-hint--danger bd-import__reason" data-import-reason role="status" hidden></p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="bd-import-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="button" id="bd-import-submit">${t('birthdays.importSubmit', { count: 0 })}</button>
        </div>
      </div>
    `,
    onSave(panel) {
      const submitBtn = panel.querySelector('#bd-import-submit');
      const toggleBtn = panel.querySelector('#bd-import-toggle');
      const status = panel.querySelector('#bd-import-status');
      const reasonEl = panel.querySelector('[data-import-reason]');
      const selectable = [...panel.querySelectorAll('.bd-import__list input:not(:disabled)')];
      let submitting = false;
      // A retry continues the same import, including batches already saved.
      let imported = 0;

      const selectedIds = () =>
        selectable.filter((cb) => cb.checked).map((cb) => Number(cb.value));

      const refresh = (announce = false) => {
        const n = selectedIds().length;
        submitBtn.textContent = t('birthdays.importSubmit', { count: n });
        // Gesperrt nur, solange die Anfrage laeuft; ohne Wahl sagt der Knopf
        // beim Tippen, was fehlt (R24, D4 - kein grauer Primaerknopf).
        if (submitting) submitBtn.disabled = true;
        else submitBtn.disabled = false;
        if (n > 0 && reasonEl) reasonEl.hidden = true;
        if (toggleBtn) {
          toggleBtn.textContent = n === selectable.length
            ? t('contacts.importDeselectAll')
            : t('contacts.importSelectAll');
          toggleBtn.disabled = submitting;
        }
        selectable.forEach((cb) => { cb.disabled = submitting; });
        // Nur bei echter Interaktion ansagen, nicht beim initialen Öffnen.
        if (announce && status) status.textContent = t('birthdays.importSelected', { count: n });
      };
      selectable.forEach((cb) => cb.addEventListener('change', () => refresh(true)));
      toggleBtn?.addEventListener('click', () => {
        if (submitting) return;
        const allChecked = selectable.every((cb) => cb.checked);
        selectable.forEach((cb) => { cb.checked = !allChecked; });
        refresh(true);
      });
      refresh();

      panel.querySelector('#bd-import-cancel').addEventListener('click', closeModal);

      // "Verknuepfen" statt einer zweiten Zeile: der Dialog bleibt offen, die
      // Zeile wird zu "Bereits uebernommen", die Liste dahinter laedt neu.
      panel.querySelectorAll('[data-import-link]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const owner = _container;
          const candidate = withBirthday.find((c) => c.id === Number(btn.dataset.contactId));
          btn.disabled = true;
          try {
            await api.put(`/birthdays/${Number(btn.dataset.importLink)}`, { contact_id: Number(btn.dataset.contactId) });
            window.yuvomi?.showToast(t('birthdays.linkedToast'), 'success');
            const row = btn.closest('.bd-import-row');
            if (row && candidate) {
              row.insertAdjacentHTML('afterend', importCandidateRowHtml({ ...candidate, already_imported: true }));
              const done = row.nextElementSibling;
              row.remove();
              if (done && window.lucide) window.lucide.createIcons({ el: done });
            }
            await reloadAfterSave(() => loadData());
            if (_container === owner) renderList({ repaint: true });
          } catch (err) {
            if (btn.isConnected) btn.disabled = false;
            window.yuvomi?.showToast(errorSentence(err), 'danger');
          }
        });
      });

      submitBtn.addEventListener('click', async () => {
        if (submitting) return;
        const ids = selectedIds();
        if (ids.length === 0) {
          // Am Dialog, nicht als Toast: die Meldung steht dort, wo gewaehlt wird.
          reasonEl.textContent = t('birthdays.importNothingSelected');
          reasonEl.hidden = false;
          selectable[0]?.focus();
          return;
        }
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const dialog = captureModalContext();
        submitting = true;
        refresh();
        try {
          // Keep large selections within the API's 500-contact request limit.
          for (let offset = 0; offset < ids.length; offset += 500) {
            const res = await api.post('/birthdays/import', { contact_ids: ids.slice(offset, offset + 500) });
            imported += res.data.imported;
          }
          window.yuvomi?.showToast(t('birthdays.importSuccess', { count: imported }), 'success');
          await reloadAfterSave(() => loadData());
          renderList({ repaint: true, motion: true });
          closeModal({ force: true, context: dialog });
        } catch (err) {
          if (imported > 0) {
            window.yuvomi?.showToast(`${t('birthdays.importSuccess', { count: imported })} ${errorSentence(err)}`, 'warning');
            await reloadAfterSave(() => loadData());
            renderList({ repaint: true });
            refocusAfterRender();
          } else {
            window.yuvomi?.showToast(errorSentence(err), 'danger');
          }
        } finally {
          submitting = false;
          refresh();
          // The button was disabled during the request, which drops keyboard
          // focus. Hand it back for the retry while this dialog is still open,
          // unless the user has moved focus elsewhere in the meantime.
          const active = document.activeElement;
          if (isOwnModalOpen(dialog) && (!active || active === document.body || active === submitBtn)) {
            submitBtn.focus();
          }
        }
      });
    },
  });
}

// Löschen mit Undo statt Bestätigungsdialog: ein Geburtstag ist ein Datum ohne
// Verlauf und hängt an nichts, was mitgelöscht würde. Damit folgt das Modul
// demselben Modell wie Notizen, Kontakte und Rezepte; die Vorab-Bestätigung
// bleibt nur, wo Löschen kaskadiert.
//
// scheduleUndoableDelete hält den Server-Delete bis zum Ablauf des Undo-
// Fensters zurück. Das frühere deleteWithUndo löschte sofort und stellte bei
// Undo nur den lokalen State wieder her — der Eintrag war serverseitig weg und
// verschwand beim nächsten Reload still.
function deleteBirthday(id) {
  if (readOnly()) return;
  const index = state.birthdays.findIndex((b) => b.id === id);
  if (index === -1) return;
  const birthday = state.birthdays[index];

  state.birthdays = state.birthdays.filter((b) => b.id !== id);
  updateBirthdayBadge();
  // Die Zeile klappt aus, die Nachbarn ruecken nach - erst dann steht die
  // Liste ohne sie neu. Der Zustand ist schon geaendert: ein Neuzeichnen, das
  // dazwischenkommt, zeigt dasselbe Ergebnis nur ohne die Bewegung.
  const owner = _container;
  const row = owner?.querySelector(`#birthdays-list .swipe-row[data-swipe-id="${id}"]`) ?? null;
  collapseRow(row).then(() => { if (_container === owner) renderList({ motion: true }); });

  scheduleUndoableDelete({
    message: t('birthdays.deletedToast'),
    commit: async ({ keepalive }) => {
      try {
        await api.delete(`/birthdays/${id}`, { keepalive });
      } catch (err) {
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): ein anderes Haushaltsmitglied
        // war schneller. Geburtstage haben keine Sichtbarkeit - die 404 heisst
        // nur "gibt es nicht mehr". Kein Toast, die Zeile kommt nicht zurueck.
        if (!isAlreadyDeleted(err, 'birthdays_birthday_not_found')) throw err;
      }
    },
    restore: (err) => {
      state.birthdays = [
        ...state.birthdays.slice(0, index),
        birthday,
        ...state.birthdays.slice(index),
      ];
      updateBirthdayBadge();
      if (_container === owner) renderList({ motion: true });
      if (err) window.yuvomi?.showToast(errorSentence(err), 'danger');
    },
  });
}

// --------------------------------------------------------
// Liste + Detail (R10 L5)
// --------------------------------------------------------

/** Die Adresse eines Kontakts: dieselbe wie aus der Suche (`?open=`). */
function contactHref(id) {
  return `/contacts?open=${encodeURIComponent(String(id))}`;
}

/**
 * Darf die Leseansicht zum Kontakt springen? Ein Modul ohne Zugang oder ein
 * haushaltweit abgeschaltetes leitet der Router um - der Knopf fuehrte dann
 * zurueck auf die Uebersicht (Critique R21, D7).
 */
function mayOpenContacts() {
  return !globalThis.window?.yuvomi?.isModuleDisabled?.('contacts') && pathAccess('/contacts') !== 'none';
}

/**
 * Der Geburtstag in der Detailspalte: dieselben Angaben wie die Leseansicht
 * (birthdayReadHtml), dazu die Auskunft, die die Zeile nur knapp traegt - wann
 * und wie alt. Gebaut aus den Zeilen der geteilten Leseansicht
 * (components/detail-view.js), damit die Spalte aussieht wie in Kontakten.
 */
function birthdayPaneSections(birthday, { onLinked = null } = {}) {
  const nameDay = nameDayReadText(birthday.name_day);
  const nameDayNext = nameDay && Number.isInteger(birthday.name_day_days_until)
    ? `${nameDay} · ${countdownLabel(birthday.name_day_days_until)}` : nameDay;
  return [
    // Das Bild steht seit R18 im Kopf (birthdayDetailHead), gross und immer -
    // auch als Monogramm, wo kein Foto hinterlegt ist.
    // DIE ZEILE "02.11.2026 - Wird in 16 Tagen 41 Jahre alt." ENTFAELLT (R19,
    // Critique 2026-10-16: "das Geburtstagsdetail sagt dasselbe dreimal").
    // Alter und Abstand stehen als Kennzahlen im Kopf, das Datum als seine
    // Unterzeile (birthdayDetailHead).
    // DER WEG ZUM KONTAKT (Critique R21, D7): ein importierter Geburtstag kennt
    // seinen Kontakt (`contact_id`, Migration 90). Wie "Kontakt anzeigen" an
    // einem Geburtstag in Apples Kalender - an der Datumszeile, nicht im Fuss.
    {
      icon: 'cake',
      label: t('birthdays.birthDateLabel'),
      value: birthDateText(birthday.birth_date, birthday.year_unknown),
      action: birthday.contact_id && mayOpenContacts() ? {
        id: 'birthday-detail-contact',
        label: t('birthdays.showContact'),
        icon: 'book-user',
        onClick: () => leaveDetailTo(contactHref(birthday.contact_id)),
      } : null,
    },
    contactSuggestionRow(birthday, onLinked),
    { icon: 'calendar-heart', label: t('birthdays.nameDay'), value: nameDayNext },
    { icon: 'align-left', label: t('birthdays.notesLabel'), value: birthday.notes || '', multiline: true },
    { icon: 'bell', label: t('reminders.offsetLabel'), value: reminderReadText(birthday) },
  ].filter(Boolean);
}

/**
 * Der Kopf der Geburtstags-Leseansicht (components/detail-view.js
 * `detailHeadEl`, Critique R18): das Bild gross, darunter die zwei Angaben,
 * derentwegen man nachsieht - wie alt und wann. Dieselben Worte wie die
 * Kachel der Uebersicht ("wird 41", "in 26 Tagen": `birthdays.turnsAge`,
 * `countdownLabel`), keine neuen Texte.
 */
function birthdayDetailHead(birthday) {
  const media = document.createElement('div');
  media.className = 'birthday-pane__photo';
  media.insertAdjacentHTML('beforeend', photoAvatar(birthday, 'birthday-avatar--pane'));
  const days = birthday.days_until;
  return {
    media,
    // Das Datum des naechsten Geburtstags, einmal: unter dem Bild, ueber Alter
    // und Abstand (vorher zusaetzlich als erste Zeile darunter, R19).
    // Mit Etikett (Critique R22, a3 Klein): ohne stand "02.11.2026" ueber
    // der Zeile "Geburtsdatum 02.11.1985" - zwei Daten, eins davon namenlos.
    subtitle: birthday.next_birthday ? t('birthdays.nextBirthdayOn', { date: dateText(birthday.next_birthday, { weekday: true }) }) : '',
    facts: [
      birthday.next_age != null ? t('birthdays.turnsAge', { age: birthday.next_age }) : '',
      Number.isInteger(days) ? countdownLabel(days) : '',
    ],
  };
}

/** Zeichnet den Geburtstag in die Spalte; `false` = gibt es nicht (mehr). */
function renderBirthdayPane(id, body) {
  const birthday = state.birthdays.find((item) => String(item.id) === String(id));
  if (!birthday) return false;
  const ro = readOnly();
  openDetailView({
    title: birthday.name,
    key: `birthday:${birthday.id}`,
    head: birthdayDetailHead(birthday),
    pane: body,
    sections: birthdayPaneSections(birthday),
    // Nur-lesen: kein Loeschen, kein Bearbeiten - der Zustand bleibt lesbar.
    actions: ro ? [] : [{
      id: 'birthday-detail-delete',
      label: t('common.delete'),
      variant: 'danger-outline',
      icon: 'trash-2',
      align: 'start',
      onClick: () => deleteBirthday(birthday.id),
    }],
    edit: ro ? undefined : {
      label: t('common.edit'),
      title: t('birthdays.editTitle'),
      mount: () => {},
      standalone: () => openBirthdayModal({ mode: 'edit', birthday }),
    },
  });
  return undefined;
}

/**
 * Der Geburtstag als Leseblatt unter der Schwelle (R17, E7).
 *
 * ZEILENTIPP OEFFNET DETAILS, NICHT DAS FORMULAR. Am Telefon ging der Tipp
 * bisher direkt in den Editor - als einzige Liste neben Kalender (Leseblatt,
 * Bearbeiten primaer im Fuss) und Kontakten (Leseblatt). Wer nur nachsehen
 * will, wie alt jemand wird, stand in einem Formular mit offener Tastatur.
 * Dieselben Zeilen wie die Detailspalte (`birthdayPaneSections`), dieselbe
 * Fussordnung wie der Termin: Loeschen zurueckgenommen am Anfang, Bearbeiten
 * als Primaerknopf am Ende (Daumenzone, DESIGN.md "Das Leseblatt").
 *
 * Bearbeiten ist eine `action` und kein `edit.mount`: der Editor ist ein
 * eigener Dialog mit Bild-Upload und eigener Fusszeile (`openBirthdayModal`),
 * kein Formular, das sich in ein fremdes Blatt setzen liesse. Das Blatt geht
 * zu, der Fokus kehrt auf die Zeile zurueck, und von dort oeffnet der Editor -
 * sein Schliessen landet deshalb wieder auf der Zeile.
 *
 * Nur mit Schreibrecht: bei `calendar: read` bleibt die Leseansicht
 * `openBirthdayReadModal` der Weg (openBirthdayModal entscheidet).
 */
function openBirthdaySheet(birthday) {
  if (readOnly()) { openBirthdayModal({ mode: 'edit', birthday }); return; }
  // Nach dem Verknuepfen (D7) steht das Blatt mit dem frischen Eintrag neu:
  // der Hinweis geht, "Kontakt anzeigen" kommt, und Bearbeiten oeffnet den
  // Editor mit der Verknuepfung statt mit dem Stand beim Oeffnen.
  let current = birthday;
  const onLinked = (fresh) => {
    current = fresh;
    view?.update(birthdayPaneSections(fresh, { onLinked }));
  };
  const view = openDetailView({
    title: birthday.name,
    key: `birthday:${birthday.id}`,
    head: birthdayDetailHead(birthday),
    size: 'md',
    sections: birthdayPaneSections(birthday, { onLinked }),
    actions: [{
      id: 'birthday-detail-delete',
      label: t('common.delete'),
      variant: 'danger-outline',
      icon: 'trash-2',
      align: 'start',
      onClick: async ({ close }) => {
        await close({ force: true });
        deleteBirthday(birthday.id);
      },
    }, {
      id: 'detail-view-edit',
      label: t('common.edit'),
      variant: 'primary',
      icon: 'pencil',
      onClick: async ({ close }) => {
        await close({ force: true });
        // Der Editor merkt sich beim Oeffnen, wo der Fokus steht - das muss
        // die Zeile sein, nicht <body> zwischen zwei Dialogen.
        _container?.querySelector(`[data-open="${birthday.id}"]`)?.focus();
        openBirthdayModal({ mode: 'edit', birthday: current });
      },
    }],
  });
}

/**
 * Der Kopf klebt in #main-content; die Detailspalte klebt darunter und misst
 * ihn dafuer (wie Inventar - Geburtstage haben keinen eigenen Scrollport, und
 * der Kopf bricht in langen Locales um).
 */
function syncBirthdaysHeadBlock(page) {
  const head = page?.querySelector('.birthdays-toolbar');
  if (!head) return;
  page.style.setProperty('--birthdays-head-block', `${head.offsetHeight}px`);
  syncBirthdaysDetailTop(page);
}

/**
 * In Ruhe steht der Hinweissatz zwischen Kopf und Spalte, beim Kleben nicht
 * mehr - die Hoehe rechnet deshalb ab der GEMESSENEN Oberkante (wie Inventar,
 * syncDetailTop). Eine ausgeblendete Spalte (unter der Schwelle) misst nichts.
 */
function syncBirthdaysDetailTop(page) {
  const detail = page?.querySelector('.split-view__detail');
  if (!detail || !detail.getClientRects().length) return;
  page.style.setProperty('--birthdays-detail-top', `${Math.round(detail.getBoundingClientRect().top)}px`);
}

/**
 * `?open=<id>` UNTER der Spaltenschwelle (#1821): die Geburtstagszeile der
 * Uebersicht und der Treffer der Suche nennen EINEN Anlass, also geht sein
 * Leseblatt auf. In der Spalte hat der Baustein ihn schon ausgewaehlt, und
 * dort bleibt der Parameter stehen - die Auswahl IST die Adresse.
 *
 * Unter der Schwelle verlaesst er die Adresse, BEVOR das Blatt aufgeht, und
 * ohne eigenen History-Eintrag: dieselbe Regel wie bei den Notizen. Das Blatt
 * ist ein Dialog; bliebe der Parameter, schluege es bei jedem Neuladen und bei
 * jedem Zurueck auf diese Seite wieder auf. Die Reihenfolge zaehlt: das Blatt
 * legt seinen Zurueck-Schritt auf die Adresse, die dann gilt.
 *
 * @returns {boolean} true, wenn ein Blatt aufging
 */
function openBirthdayFromQueryNarrow(md, find, { loc = window.location, openSheet = openBirthdaySheet } = {}) {
  if (!md || md.isSplit()) return false;
  const id = new URLSearchParams(loc.search ?? '').get('open');
  if (id === null) return false;
  md.clear({ history: 'replace' });
  const birthday = find(id);
  if (!birthday) return false;
  openSheet(birthday);
  return true;
}

function mountBirthdaysDetail(signal) {
  const root = _container?.querySelector('.birthdays-split');
  if (!root) return;
  const find = (id) => state.birthdays.find((item) => String(item.id) === String(id));
  _md = mountMasterDetail({
    root,
    signal,
    // `deepLinkNarrow` bleibt aus: unter der Schwelle loest die SEITE den
    // Link ein (openBirthdayFromQueryNarrow unten), weil der Parameter dort
    // nach dem Einloesen aus der Adresse gehoert.
    renderDetail: (id, body) => renderBirthdayPane(id, body),
    // Unter der Schwelle das Leseblatt (E7), bei Nur-lesen die Leseansicht.
    openNarrow: (id) => {
      const birthday = find(id);
      if (birthday) openBirthdaySheet(birthday);
    },
    onEnter: (id) => {
      const birthday = find(id);
      if (birthday && !readOnly()) openBirthdayModal({ mode: 'edit', birthday });
    },
  });
  const handle = _md;
  signal?.addEventListener('abort', () => { if (_md === handle) _md = null; }, { once: true });
  openBirthdayFromQueryNarrow(_md, find);
  const page = _container.querySelector('.birthdays-page');
  syncBirthdaysHeadBlock(page);
  let frame = 0;
  document.getElementById('main-content')?.addEventListener('scroll', () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; syncBirthdaysDetailTop(page); });
  }, { passive: true, signal });
  const head = page?.querySelector('.birthdays-toolbar');
  if (head && typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => syncBirthdaysHeadBlock(page));
    ro.observe(head);
    signal?.addEventListener('abort', () => ro.disconnect(), { once: true });
  }
}

export async function render(container, { signal } = {}) {
  _container = container;
  _md = null;

  // Shell zuerst (synchron) bauen, damit das Lade-Skeleton sofort sichtbar ist
  // (der Router blendet den Wrapper bereits vor dem Daten-await ein). Danach
  // Daten laden und mit echtem Inhalt füllen.
  state.loading = true;
  renderPage();
  bindEvents();
  await loadData();
  if (signal?.aborted) return;
  state.loading = false;
  renderList();
  mountBirthdaysDetail(signal);
}

/**
 * Messflaeche der Nur-lesen-Regel (#1265 P1). `birthdayItemHtml` ist schon
 * benannt exportiert (die Lokalisierungs-Suiten nutzen sie); hier stehen die
 * Stellen dazu, deren Aussage KEIN Markup ist: welche Seiten der Wischgeste
 * verdrahtet werden, und was der Leerzustand anbietet.
 */
export const __test = {
  birthdayListHtml,
  birthdayItemHtml, emptyStateHtml, importActionHtml, wireBirthdaySwipe,
  readOnly, state,
  // Der Weg zur Leseansicht (#1348): wohin ein Tipp fuehrt und welcher Dialog
  // aufgeht, sieht nur, wer `openModal` die Optionen abnimmt.
  onListClick, openBirthdayModal,
  birthdayPreviewHtml,
  // R10 L5: die Detailspalte.
  birthdayPaneSections, birthdayDetailHead, renderBirthdayPane, contactHref,
  // R22 D7: verknuepfen im Dialog und aus dem Hinweis.
  contactLinkFieldHtml, fillContactLinkOptions, linkBirthdayToContact, mayLinkContacts, openBirthdaySheet,
  // #1821: `?open=` unter der Spaltenschwelle.
  openBirthdayFromQueryNarrow,
  // #1909: Speichern, Loeschen und Import, wenn der Server ablehnt.
  deleteBirthday, openImportModal,
  // R23 G5-P2: gleicher Name oder Tag - die Importzeile fragt statt anzulegen.
  importCandidateRowHtml,
  setContainerForTest(container) { _container = container; },
};
