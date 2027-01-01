/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import type { Birthday, BirthdayAgeFields, BirthdayAvatarFields, BirthdayCountdownFields } from './types.ts';
import { t } from '/i18n.js';
import { dateText, daysFromTodayText } from '/utils/date-format.ts';
import { html } from 'lit-html';
import { draw, imageSource } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { initials } from '/utils/initials.ts';
import { canChangeRecord, isNavModuleReadOnly } from '/permissions.ts';
import { state } from './state.ts';
import { getReadableTextColor, AVATAR_FALLBACK_COLOR } from '/utils/color.ts';
import { isBirthdayKind, normalizeYearlyDayKind, yearlyDayIcon } from '/shared/yearly-day-kinds.ts';
import { birthDateText } from '/utils/birth-date.ts';
import { lunarDateLabel } from '/shared/lunar-calendar.ts';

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
export function readOnly() {
  return isNavModuleReadOnly('birthdays');
}

/**
 * Darf ich DIESEN Geburtstag aendern? Ohne `calendar_edit_others` nur, was ich
 * angelegt habe, und meinen eigenen Geburtstag - dieselbe Regel wie am Server
 * (`refuseForeignBirthday`). Ein fremder steht als Leseansicht da, wie bei
 * `calendar: read`.
 */
export function mayChangeBirthday(birthday: Pick<Birthday, 'created_by' | 'family_user_id'> | null | undefined) {
  if (readOnly() || !birthday) return false;
  const mine = (id: number | null | undefined) => id != null && Number(id) === Number(state._userId);
  return canChangeRecord('calendar', mine(birthday.created_by) || mine(birthday.family_user_id));
}

/** The body of a dialog drawn by lit-html (`openModal({ mount })`). */
export function dialogBody(markup: Markup) {
  return (body: HTMLElement) => draw(body, markup);
}

// Inline-SVG (Lucide-Stil) – das self-hostete Icon-Subset lässt sich nicht
// grep-verifizieren, darum die Torte als eingebettetes SVG für den „Heute"-Höhepunkt.
export const CAKE_SVG = html`<svg class="birthday-cake" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v3M12 8v3M17 8v3"/><path d="M7 4h.01M12 4h.01M17 4h.01"/></svg>`;


// Datum + Alter in einer Zeile: „12.08.2026 · wird 30". Der Countdown lebt
// getrennt im Chip, damit keine Zahl doppelt erscheint. Ohne Jahr gibt es kein
// Alter (#2095): der Server liefert `next_age: null`, die Zeile nennt nur den Tag.
// Der Wochentag nur, solange er beim Planen hilft (die naechsten zwei Wochen):
// "in 3 Monaten · Mo, 08.02.2027 · wird 42" war bei 390 px breiter als die
// Zeile und kappte das Alter (R23 S12, Sichtpruefung; seit D11 stand der
// Wochentag an jedem Eintrag).
const WEEKDAY_WITHIN_DAYS = 14;

export function kindLabel(kind: unknown): string {
  switch (normalizeYearlyDayKind(kind)) {
    case 'anniversary':
      return t('birthdays.kindAnniversary');
    case 'memorial':
      return t('birthdays.kindMemorial');
    case 'other':
      return t('birthdays.kindOther');
    default:
      return t('birthdays.kindBirthday');
  }
}

export function kindIcon(kind: unknown): string {
  return yearlyDayIcon(kind);
}

export function dateLabelForKind(kind: unknown): string {
  return isBirthdayKind(kind) ? t('birthdays.birthDateLabel') : t('birthdays.dateLabel');
}

/**
 * Das Geburtsdatum zum Lesen, lunar oder Gregorianisch (农历, #2759). Ein
 * lunarer Geburtstag kennt kein Geburtsjahr (Eingabe nur Monat/Tag des
 * Mondkalenders), zeigt also nur sein Mondkalender-Label - "1965-08-15
 * (农历七月初九)" aus dem Vorschlag im Issue setzt ein bekanntes Gregorianisches
 * Geburtsdatum voraus, das dieses Modul bewusst nicht erhebt.
 */
export function lunarAwareBirthDateText(birthday: Pick<Birthday, 'birth_date' | 'year_unknown' | 'is_lunar' | 'lunar_month' | 'lunar_day' | 'lunar_leap'>): string {
  if (birthday.is_lunar) {
    return lunarDateLabel({ month: Number(birthday.lunar_month), day: Number(birthday.lunar_day), leap: Boolean(birthday.lunar_leap) });
  }
  return birthDateText(birthday.birth_date, birthday.year_unknown ?? false);
}

export function yearCountLabel(birthday: Pick<BirthdayAgeFields, 'kind' | 'next_age'>): string {
  if (birthday.next_age == null) return '';
  if (isBirthdayKind(birthday.kind)) return t('birthdays.turnsAge', { age: birthday.next_age });
  return birthday.next_age > 0 ? t('birthdays.yearsCount', { count: birthday.next_age }) : '';
}

export function ageMeta(birthday: BirthdayAgeFields) {
  const near = Number.isFinite(birthday.days_until) && birthday.days_until! < WEEKDAY_WITHIN_DAYS;
  const date = dateText(birthday.next_birthday, { weekday: near });
  const count = yearCountLabel(birthday);
  return count ? `${date} · ${count}` : date;
}

// Countdown im einheitlichen Wort-Register (kein „5d"-Kürzel): Heute / Morgen
// / in N Tagen. EINE Weiche fuer Geburtstag UND Namenstag - der Namenstag
// hatte sie nicht und las „in 0 Tagen" (Critique 2026-09-26). `count` statt
// `days`, damit t() die Pluralform der Sprache waehlt.
// Seit R23 (D11) aus utils/date-format.ts: dieselbe Stufung wie die
// Uebersicht ("in 4 Monaten" statt "in 120 Tagen" jenseits eines Monats).
export function countdownLabel(days: number | null | undefined) {
  return daysFromTodayText(days);
}

// Countdown-Chip; `mod` steuert die visuelle Stufe.
export function countdownChip(birthday: BirthdayCountdownFields) {
  const days = birthday.days_until as number;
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
export function photoAvatar(birthday: BirthdayAvatarFields, extraClass = '') {
  if (birthday.photo_data) {
    return html`<img class="birthday-avatar ${extraClass}" ${imageSource(birthday.photo_data)} alt=${birthday.name}>`;
  }
  if (birthday.family_user_id && birthday.family_avatar_data) {
    return html`<img class="birthday-avatar ${extraClass}" ${imageSource(birthday.family_avatar_data)} alt=${birthday.name}>`;
  }
  if (birthday.family_user_id) {
    const color = birthday.family_avatar_color || AVATAR_FALLBACK_COLOR;
    const name = birthday.family_display_name || birthday.name;
    return html`<span class="birthday-avatar birthday-avatar--fallback ${extraClass}"
      style="background-color:${color};color:${getReadableTextColor(color)}">${initials(name, '?')}</span>`;
  }
  return html`<span class="birthday-avatar birthday-avatar--fallback ${extraClass}">${initials(birthday.name, '?')}</span>`;
}
