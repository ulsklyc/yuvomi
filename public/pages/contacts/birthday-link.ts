/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact, DetailRow, DetailRowAction, OnBirthdayLinked } from './types.ts';
import { api } from '/api.js';
import { errorSentence } from '/utils/friendly-error.ts';
import { leaveDetailTo } from '/components/detail-view/index.ts';
import { t } from '/i18n.js';
import { BIRTHDAY_IMPORT_MARK } from '/utils/account-storage.ts';
import { mayWritePath, pathAccess } from '/utils/module-access.ts';
import { canEditOthers } from '/permissions.ts';
import { showToast } from '/utils/toast-show.ts';
import { navigate } from '/shell/navigation.ts';
import { isModuleDisabled } from '/shell/modules.ts';
import { state } from './state.ts';

/** The button the row's action disables while it runs, and who hears of the link. */
interface LinkOptions {
  button?: HTMLButtonElement | null;
  onLinked?: OnBirthdayLinked;
}

/** Die Adresse eines Geburtstags: dieselbe wie aus der Suche (`?open=`). */
export function birthdayHref(id: number | string) {
  return `/birthdays?open=${encodeURIComponent(String(id))}`;
}

/**
 * Die Folgeaktion der Geburtstagszeile (Critique R21 D7, #2149): EIN Platz,
 * zwei Zustaende. Verknuepft fuehrt sie zum Eintrag, unverknuepft legt sie
 * ihn an - genau den, den der Import aus diesem Kontakt anlegen wuerde
 * (`POST /birthdays/import` mit einer id, server/services/birthdays.js). Nach
 * dem Anlegen wird aus "Hinzufuegen" an derselben Stelle "Anzeigen"; eine
 * zweite Stelle (Fuss, Karte) haette zwei Wege fuer einen Wert gebaut.
 *
 * Ohne Geburtsdatum gibt es keine Zeile (rowMarkup wirft sie weg) und
 * nichts zu importieren. Angeboten wird nur, was der Server annimmt: die
 * Frage stellt `mayOpenBirthdayImport()` mit dem Pfad, den der Knopf
 * schreibt (`calendar: write`, Modul nicht abgeschaltet). Kontakte-Leserecht
 * verlangt der Import auch - wer diese Ansicht sieht, hat es.
 *
 * @param {object} contact
 * @param {((loaded: object) => void)|null} onLinked  bekommt den neu geladenen Kontakt
 */
export function birthdayRowAction(contact: Contact, onLinked: OnBirthdayLinked = null): DetailRowAction | null {
  if (contact.birthday_id) {
    return mayOpenBirthdays() ? {
      id: 'contact-detail-birthday',
      label: t('contacts.showBirthday'),
      icon: 'cake',
      onClick: () => leaveDetailTo(birthdayHref(contact.birthday_id!)),
    } : null;
  }
  // Heisst schon ein Geburtstag so (Hinweis unten), legte "Hinzufuegen" einen
  // zweiten fuer denselben Menschen an - dann ist "Verknuepfen" der Weg.
  if (!contact.birthday || contact.suggested_birthday_id || !mayOpenBirthdayImport()) return null;
  return {
    id: 'contact-detail-birthday-add',
    label: t('contacts.addToBirthdays'),
    icon: 'calendar-plus',
    onClick: ({ button } = {}) => addContactToBirthdays(contact, { button, onLinked }),
  };
}

/**
 * Der ruhige Hinweis auch im Kontakt (Critique R22, D7): der Geburtstag zeigt
 * "Ein Kontakt heisst genauso" (birthdays.js, contactSuggestionRow), und
 * dasselbe Paar steht jetzt auch hier - `suggested_birthday_id` liefert der
 * Server nur mit Kalender-Leserecht und nur fuer genau einen unverknuepften
 * Geburtstag dieses Namens. Eine Zeile wie jede andere der Ansicht, mit
 * "Verknuepfen" als Folgeaktion (dieselben Worte wie dort). Ohne das Recht,
 * den Geburtstag zu schreiben, gibt es nichts zu tun, also auch keine Zeile.
 *
 * @param {object} contact
 * @param {((loaded: object) => void)|null} onLinked
 */
export function birthdaySuggestionRow(contact: Contact, onLinked: OnBirthdayLinked = null): DetailRow | null {
  if (!contact.suggested_birthday_id || contact.birthday_id || !mayLinkBirthday()) return null;
  return {
    icon: 'cake',
    label: t('nav.birthdays'),
    // Gleicher Tag, anderer Name (R23): der Satz nennt den Geburtstag, weil
    // der Leser ihn sonst nicht wiedererkennt.
    value: contact.suggested_birthday_name
      ? t('contacts.birthdaySuggestSameDate', { name: contact.suggested_birthday_name })
      : t('contacts.birthdaySuggestValue'),
    action: {
      id: 'contact-detail-birthday-link',
      label: t('birthdays.linkContact'),
      icon: 'link',
      onClick: ({ button } = {}) => linkContactToBirthday(contact, contact.suggested_birthday_id!, { button, onLinked }),
    },
  };
}

/**
 * Darf der Hinweis verknuepfen? `PUT /birthdays/:id` gehoert `calendar`. Wem der
 * Geburtstag gehoert, weiss der Kontakt nicht: ohne das Recht an Fremdem bleibt
 * der Weg ueber die Geburtstage.
 */
function mayLinkBirthday() {
  return !isModuleDisabled('birthdays') && mayWritePath('/birthdays') && canEditOthers('calendar');
}

/**
 * Verknuepft den gleichnamigen Geburtstag mit diesem Kontakt und laedt den
 * Kontakt neu - danach traegt die Geburtstagszeile "In Geburtstagen anzeigen"
 * (samt Datum des Eintrags, wo der Kontakt keins hat), und der Hinweis ist weg.
 * Wie beim Anlegen zaehlt der neu gelesene Kontakt, nicht die Antwort.
 *
 * @returns {Promise<object|null>} der neu geladene Kontakt, oder null
 */
export async function linkContactToBirthday(contact: Contact, birthdayId: number, { button = null, onLinked = null }: LinkOptions = {}) {
  if (!mayLinkBirthday()) return null;
  if (button) button.disabled = true;
  try {
    await api.put(`/birthdays/${birthdayId}`, { contact_id: contact.id });
    const loaded = (await api.get(`/contacts/${contact.id}`)).data as Contact | null;
    if (!loaded?.birthday_id) throw new Error('birthday not linked');
    const i = state.contacts.findIndex((c) => c.id === contact.id);
    if (i !== -1) state.contacts[i] = { ...state.contacts[i], birthday_id: loaded.birthday_id };
    showToast(t('contacts.linkedToBirthday'), 'success');
    onLinked?.(loaded);
    return loaded;
  } catch (err) {
    if (button?.isConnected) button.disabled = false;
    showToast(errorSentence(err), 'danger');
    return null;
  }
}

/**
 * Legt den verknuepften Geburtstag an und laedt den Kontakt neu.
 *
 * Gelesen wird danach der KONTAKT, nicht die Antwort des Imports: die meldet
 * nur Zahlen, und ein `skipped` heisst auch "jemand war schneller" - dann
 * traegt der Kontakt die `birthday_id` trotzdem, und das ist ein Erfolg. Nur
 * ein Kontakt, der danach immer noch keinen Eintrag hat, ist ein Fehlschlag.
 *
 * @returns {Promise<object|null>} der neu geladene Kontakt, oder null
 */
export async function addContactToBirthdays(contact: Contact, { button = null, onLinked = null }: LinkOptions = {}) {
  if (!mayOpenBirthdayImport()) return null;
  if (button) button.disabled = true;
  try {
    await api.post('/birthdays/import', { contact_ids: [contact.id] });
    const loaded = (await api.get(`/contacts/${contact.id}`)).data as Contact | null;
    if (!loaded?.birthday_id) throw new Error('birthday not linked');
    const i = state.contacts.findIndex((c) => c.id === contact.id);
    if (i !== -1) state.contacts[i] = { ...state.contacts[i], birthday_id: loaded.birthday_id };
    showToast(t('contacts.addedToBirthdays'), 'success');
    onLinked?.(loaded);
    return loaded;
  } catch (err) {
    if (button?.isConnected) button.disabled = false;
    showToast(errorSentence(err), 'danger');
    return null;
  }
}

/**
 * Darf die Leseansicht zum Geburtstag springen? (Critique R21, D7) Dieselbe
 * Paarung wie beim Import unten: `/birthdays` gehoert `calendar`, und ein
 * haushaltweit abgeschaltetes Modul leitet der Router um - beides waere eine
 * Sackgasse hinter dem Knopf.
 */
export function mayOpenBirthdays() {
  return !isModuleDisabled('birthdays') && pathAccess('/birthdays') !== 'none';
}

/**
 * Darf der Import-Toast in den Geburtstags-Import springen? (#1348)
 *
 * DER SPRUNG FUEHRT IN EIN FREMDES MODUL. `/birthdays` gehoert `calendar`
 * (server/permissions.js), und am Ziel wartet ein Dialog, der
 * `POST /birthdays/import` schreibt. Dass diese Seite `contacts: write` hat,
 * sagt darueber nichts - `readOnly()` oben fragt das eigene Modul und saehe
 * das Ziel nie. Gefragt wird deshalb mit dem Pfad, den die Handlung schreibt
 * (Regel 1 in utils/module-access.ts).
 *
 * Ohne die Frage bot der Toast zwei Sackgassen an: bei `calendar: read` ging
 * die Seite auf und der Dialog nicht (birthdays.js verwirft das Flag bei
 * `read`), bei `calendar: none` warf der Router auf `/`, und das Flag blieb in
 * der sessionStorage liegen. Ein haushaltweit abgeschaltetes Modul ist dieselbe
 * zweite Sackgasse - der Router leitet es genauso um -, deshalb steht diese
 * Frage mit hier, in derselben Paarung wie in utils/kitchen-transfer.ts.
 */
export function mayOpenBirthdayImport() {
  return !isModuleDisabled('birthdays') && mayWritePath('/birthdays/import');
}

/**
 * Springt ins Geburtstagsmodul und öffnet dort direkt das Kandidaten-Modal.
 *
 * Der Riegel steht VOR dem Flag, als zweite Linie hinter dem Toast, der die
 * Aktion gar nicht erst anbietet: ein Toast lebt sechs Sekunden, und ein
 * Rechtewechsel kommt ohne Reload an. Ein Flag, dessen Seite nie rendert,
 * bliebe liegen und oeffnete den Dialog beim naechsten Besuch unaufgefordert.
 */
export function openBirthdayImport() {
  if (!mayOpenBirthdayImport()) return;
  try { sessionStorage.setItem(BIRTHDAY_IMPORT_MARK, '1'); } catch { /* egal */ }
  navigate('/birthdays');
}
