/**
 * The templates of the contact form that more than one place draws: a row and a group of the
 * multi-value fields (phone, mail), the category options and the fields behind "more details".
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact, ContactCategory } from '../types.ts';
import { t } from '/i18n.js';
import { birthDateText, birthDateFieldHtml } from '/utils/birth-date.ts';
import { CONTACT_PHONE_MAX_LENGTH } from '/shared/contact-limits.ts';
import { html, nothing } from 'lit-html';
import { foreign, fieldDefault } from '/utils/lit-draw.ts';
import { catLabel, isMemberContact } from '../common.ts';
import { mayOpenBirthdays } from '../birthday-link.ts';

export type MvKind = 'phone' | 'email';

/** The order of one contact (#3791); without a value the household's choice counts. */
const NAME_ORDER_OPTIONS = [
  ['', 'contacts.nameOrderHousehold'],
  ['given_first', 'contacts.nameOrderGivenFirst'],
  ['family_first', 'contacts.nameOrderFamilyFirst'],
];

/** One row of a multi-value group as the form holds it: label and value. */
export interface MvRow {
  label: string;
  value: string;
}

/**
 * Eine Zeile einer Mehrwert-Gruppe. `locked`: die Adressen eines verknuepften
 * Kontakts, die nur die Person selbst und ein Admin aendern (emailsLockedFor) -
 * nur-lesen und ohne Entfernen-Knopf.
 */
export function mvRowMarkup(kind: MvKind, row: MvRow, isFirst: boolean, locked: boolean) {
  return html`
    <div class="contact-mv-row" data-mv-row>
      <input type=${kind === 'phone' ? 'tel' : 'email'} class="form-input" data-mv-value
             id=${isFirst ? `cm-${kind}` : nothing} ${fieldDefault(row.value)} maxlength=${kind === 'phone' ? CONTACT_PHONE_MAX_LENGTH : nothing}
             placeholder="${t(kind === 'phone' ? 'contacts.phonePlaceholder' : 'contacts.emailPlaceholder')}"
             autocomplete=${kind === 'phone' ? 'tel' : 'email'} ?readonly=${locked} aria-describedby=${locked ? 'cm-email-locked' : nothing}>
      <input type="text" class="form-input contact-mv-row__label" data-mv-label maxlength="50"
             ${fieldDefault(row.label)} placeholder="${t('contacts.mvLabelPlaceholder')}"
             aria-label="${t('contacts.mvLabel')}" ?readonly=${locked}>
      ${locked ? nothing : html`<button type="button" class="row-action row-action--danger" data-mv-remove ?hidden=${isFirst}
              aria-label="${t('common.removeNamed', { name: t(kind === 'phone' ? 'contacts.phoneLabel' : 'contacts.emailLabel') })}">
        <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
      </button>`}
    </div>`;
}

/** Eine Mehrwert-Gruppe mit Beschriftung, ihren Zeilen und dem Weg zur naechsten. */
export function mvSectionMarkup(kind: MvKind, rows: MvRow[], labelKey: string, addKey: string, locked: boolean) {
  return html`
    <div class="form-group" data-mv-group=${kind}>
      <label class="form-label" for="cm-${kind}">${t(labelKey)}</label>
      <div class="contact-mv-list" data-mv-list>${rows.map((r, i) => mvRowMarkup(kind, r, i === 0, locked))}</div>
      ${locked
        ? html`<p class="form-hint" id="cm-email-locked">${t('contacts.emailLockedHint')}</p>`
        : html`<button type="button" class="btn btn--ghost btn--sm contact-mv-add" data-mv-add>
        <i data-lucide="plus" class="icon-sm" aria-hidden="true"></i>${t(addKey)}
      </button>`}
      ${kind === 'phone'
        // Unverbindliche Tipphilfe (AsYouType-Vorschau) + Plausibilitäts-Hinweis.
        // Rein visuell: die Eingabefelder werden NIE programmatisch umgeschrieben,
        // gespeichert wird ausschließlich der rohe Feldinhalt.
        // Zwei Zonen: Vorschau ist STILL (keine Live-Region, sonst würde jeder
        // Tastendruck vorgelesen); nur die Warnung wird per aria-live angesagt.
        ? html`<p class="form-hint contact-phone-hint" id="cm-phone-hint" data-mv-hint>
             <span class="contact-phone-hint__preview" data-mv-preview></span>
             <span class="contact-phone-hint__warn" data-mv-warn aria-live="polite"></span>
           </p>`
        : nothing}
    </div>`;
}

/**
 * Die Optionen der Kategorie-Auswahl. Die Ist-Kategorie eines Kontakts, die
 * nicht (mehr) verwaltet wird (`orphanCat`), steht vorn als eigene Option.
 * `selectedKey` markiert die gewaehlte; ohne ihn (null) traegt keine Option
 * `selected` - so baut die Auffrischung sie neu und setzt den Wert danach.
 */
export function categoryOptionsMarkup(categories: ContactCategory[], orphanCat: string | null, selectedKey: string | null) {
  return html`${orphanCat ? html`<option value=${orphanCat} ?selected=${selectedKey !== null}>${orphanCat}</option>` : nothing}${categories.map((c) =>
    html`<option value=${c.key} ?selected=${selectedKey !== null && selectedKey === c.key}>${catLabel(c.key)}</option>`)}`;
}

/**
 * Was hinter „Weitere Angaben" steht: Adresse, Geburtstag, Namensreihenfolge, Notiz.
 *
 * DAS DATUM KOMMT AUS GEBURTSTAGE (#2773). Hat der Kontakt kein eigenes
 * Datum, aber einen verknuepften Eintrag (etwa aus der Einrichtung), zeigt
 * die Leseansicht dessen Datum (renderContactDetail). Das Formular stand hier
 * leer. Jetzt steht das Datum als Text da, mit dem Weg dorthin, wo es
 * gepflegt wird; Speichern schickt kein `birthday`, das Datum behaelt so
 * genau eine Quelle. Den Knopf dorthin gibt es nur, wo die Seite aufgeht
 * (mayOpenBirthdays, wie in der Leseansicht).
 */
export function advancedFieldsMarkup(contact: Contact | null, linkedBirthday: Contact | null) {
  const isEdit = Boolean(contact);
  return html`
    <div class="form-group">
      <label class="form-label" for="cm-address">${t('contacts.addressLabel')}</label>
      <input type="text" class="form-input" id="cm-address" placeholder="${t('contacts.addressPlaceholder')}" ${fieldDefault(contact?.address || '')} autocomplete="street-address">
    </div>
    ${linkedBirthday ? html`
    <div class="form-group" id="cm-birthday-linked">
      <span class="form-label">${t('contacts.birthdayLabel')}</span>
      <p>${birthDateText(linkedBirthday.birthday_link_date ?? null, linkedBirthday.birthday_link_year_unknown as number | boolean)}</p>
      <p class="form-hint">${t('contacts.birthdayLinkedHint')}</p>
      ${mayOpenBirthdays() ? html`<button type="button" class="btn btn--ghost btn--sm" id="cm-birthday-open">
        <i data-lucide="cake" class="icon-sm" aria-hidden="true"></i>${t('contacts.showBirthday')}
      </button>` : nothing}
    </div>` : foreign(birthDateFieldHtml({
      id: 'cm-birthday',
      label: t('contacts.birthdayLabel'),
      value: isEdit ? contact!.birthday : '',
      yearUnknown: isEdit ? contact!.birthday_year_unknown as number | boolean | undefined : false,
      hint: t('contacts.birthdayHint'),
    }))}
    ${contact && isMemberContact(contact) ? nothing : html`<div class="form-group">
      <label class="form-label" for="cm-name-order">${t('contacts.nameOrderLabel')}</label>
      <select class="form-input" id="cm-name-order">
        ${NAME_ORDER_OPTIONS.map(([value, key]) => html`<option value=${value} ?selected=${value === (contact?.name_order ?? '')}>${t(key)}</option>`)}
      </select>
    </div>`}
    <div class="form-group">
      <label class="form-label" for="cm-notes">${t('contacts.notesLabel')}</label>
      <textarea class="form-input" id="cm-notes" rows="2" placeholder="${t('contacts.notesPlaceholder')}" .defaultValue=${contact?.notes || ''}></textarea>
    </div>`;
}
