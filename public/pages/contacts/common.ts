/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { iconOrFallback } from '/utils/lucide-icons.ts';
import type { Contact } from './types.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { t } from '/i18n.js';
import { initials } from '/utils/initials.ts';
import { getReadableTextColor, AVATAR_FALLBACK_COLOR } from '/utils/color.ts';
import { contactSortKey } from '/shared/contact-name.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { html, nothing } from 'lit-html';
import { draw, lazyImage } from '/utils/lit-draw.ts';
import { state } from './state.ts';

// Kategorien sind seit #357 benutzer-verwaltbar und werden aus
// /contacts/categories in state.categories geladen. Bestands-Kategorien tragen
// label_key (i18n) + icon; benutzerdefinierte tragen name + Default-Icon 'tag'.
// Der stabile key bleibt der Bezug auf die Kategorie; ihr Ton steht seit
// Migration 152 in der Kategorie selbst (siehe catTintStyle unten).
export const FALLBACK_CATEGORY = 'misc';

export function catByKey(key: string | null | undefined) {
  return state.categories.find((c) => c.key === key) || null;
}

// Label auflösen: Seed → i18n via label_key, Custom → name; unbekannt → key.
export function catLabel(key: string) {
  const c = catByKey(key);
  if (!c) return key;
  return c.label_key ? t(c.label_key) : (c.name || c.key);
}

// Sortier-Index einer Kategorie (folgt sort_order); Unbekannte ans Ende.
export function catSortIndex(key: string) {
  const i = state.categories.findIndex((c) => c.key === key);
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
}

/** The name to show (#3791). An answer from before the setting, e.g. out of the offline cache, has only `name`. */
export function shownName(contact: Pick<Contact, 'name' | 'display_name'>): string {
  return contact.display_name || contact.name;
}

// Namens-Sortierung wie der Server: Nachname zuerst, sonst der Anzeigename (#535).
export function byName(a: Contact, b: Contact) {
  return contactSortKey(a).localeCompare(contactSortKey(b));
}

export const categoryIconName = (key: string | null | undefined) => iconOrFallback(catByKey(key)?.icon, 'tag');

// Liefert das Lucide-Placeholder-Markup für eine Kategorie; aria-hidden, da stets
// von einem Text-Label begleitet. lucide.createIcons() ersetzt den Platzhalter.
export function categoryIcon(key: string | null | undefined, sizeClass = 'icon-md') {
  const name = categoryIconName(key);
  return html`<i data-lucide=${name} class="contact-cat-icon ${sizeClass}" aria-hidden="true"></i>`;
}

// DER TON EINER KATEGORIE STEHT IN IHREN DATEN, seit Migration 152.
//
// Hier stand `catTintClass()`: aus dem Key wurde ein Klassenname, und
// contacts.css führte sieben Regeln `.contact-group--<key>`. Das konnte per
// Konstruktion nur die SEED-Kategorien treffen - eine selbst angelegte
// Kategorie (seit #357) matchte keine Regel und fiel auf den Modulton zurück,
// weshalb im Demo-Haushalt „Familie" und „Dienstleistungen" gleich aussahen.
// Dieselbe Bauart, die die Vollton-Regel schon einmal eingeholt hat: ein
// Zusammenhang, der über einen Namen läuft, deckt N Namen ab, nicht die Regel.
//
// `--cat-ink` begleitet den Ton, weil die Tinte nur auf einer gefüllten Scheibe
// gilt; ohne Ton bleibt die Marke neutral (contacts.css).
//
// Der Wert fuer `style=${...}`: der Ton kommt aus der Liste, die der Server
// annimmt (GET /contacts/meta, categoryColors), kein Freitext. Ohne Ton
// `nothing` - dann steht gar kein `style`.
export function catTintStyle(key: string) {
  const color = catByKey(key)?.color;
  return color
    ? `--cat:${color};--cat-ink:var(--color-ink-on-vivid)`
    : nothing;
}

// Avatar einer Zeile. Zwei Faelle, zwei Sprecher:
//
// EIN VERKNUEPFTER KONTAKT IST EIN MENSCH DES HAUSHALTS, und der traegt ueberall
// SEINE Farbe (Identitaetsfarben-Regel, DESIGN.md) - dasselbe Bild und dieselbe
// Scheibe wie im Kalender, in den Aufgaben und auf dem Dashboard. Hier stand
// bis 2026-08-18 der Modul-Ton, also dieselbe rosa Scheibe fuer jedes Mitglied.
// Die Tinte kommt aus `getReadableTextColor`, weil eine Avatarfarbe frei
// gewaehlt ist und ihre Helligkeit deshalb unbestimmt.
//
// ALLE ANDEREN nennen ihre KATEGORIE, und die traegt ihren kuratierten Ton als
// Vollton-Scheibe; hat sie keinen (benutzerdefinierte Kategorie), bleibt die
// Marke neutral. Beides steht in contacts.css an den Kategorie-Toenen.
export function contactAvatar(c: Contact) {
  // DIE PERSON, NICHT IHRE KATEGORIE (R19, Critique 2026-10-16): hier stand
  // das Kategoriezeichen, und eine Liste aus zwoelf Arzt- und Familien-Glyphen
  // sagte, in welcher Schublade jemand liegt, nicht wer es ist. Wie in Apples
  // Kontakten traegt jede Scheibe die Initialen, ruhig auf neutraler Flaeche;
  // die Kategorie steht als Filter darueber und im Detail.
  //
  // Prioritaet: 1. Haushaltsmitglied-Avatar, 2. Eigenes Foto, 3. Initialen.
  if (c.family_user_id) {
    const color = c.family_avatar_color || AVATAR_FALLBACK_COLOR;
    const name  = c.family_display_name || shownName(c);
    // Die Avatarfarbe nimmt der Server nur als #RRGGBB an (COLOR_PATTERN), kein
    // Freitext im `style`.
    const inner = c.family_avatar_data
      ? lazyImage(c.family_avatar_data)
      : initials(name, '?');
    return html`<span class="contact-item__icon contact-item__icon--member"
      style="background-color:${color};color:${getReadableTextColor(color)}"
      aria-hidden="true">${inner}</span>`;
  }
  // Kein Haushaltsmitglied: eigenes Foto, falls vorhanden.
  //
  // IMMER UEBER DIE ADRESSE, NIE AUS DER SPALTE. Hier stand `c.photo` der
  // Detailansicht direkt im `src`, und das traf genau die Bestandsdaten: ein
  // vor #2128 synchronisiertes Foto liegt als nackte Base64-Zeichen in der
  // Spalte, und die sind als `src` kein Bild. Ueber die Adresse entscheidet der
  // Server, der beide Formen kennt (decodeStoredPhoto) - und die Antwort traegt
  // keine Megabyte Base64 mehr durch JSON und DOM. `has_photo` sagt nur, OB es
  // eins gibt; beide Antworten fuehren das Feld.
  //
  // DIE INITIALEN BLEIBEN DARUNTER (Codex-Review zu #2128). `has_photo` heisst
  // nur "die Spalte ist belegt": ein leeres, kaputtes oder fremdes Bild
  // beantwortet die Route mit 404/422, und Migration 289 laesst solche Zeilen
  // bewusst stehen. Das Foto liegt ueber den Initialen; scheitert es, tritt es
  // zurueck, statt eine leere Scheibe zu hinterlassen.
  if (c.has_photo) {
    return html`<span class="contact-item__icon contact-item__icon--initials contact-item__icon--photo" aria-hidden="true">${initials(shownName(c), '?')}<img
      src="/api/v1/contacts/${c.id}/photo" alt="" loading="lazy"
      @error=${(e: Event) => { (e.currentTarget as HTMLImageElement).hidden = true; }}></span>`;
  }
  return html`<span class="contact-item__icon contact-item__icon--initials" aria-hidden="true">${initials(shownName(c), '?')}</span>`;
}

/**
 * Darf dieser Nutzer in den Kontakten schreiben?
 *
 * Die VERBINDLICHE Sperre liegt am Server; dies ist die ehrliche
 * UI-Entsprechung. Ohne sie trug die Seite fuenf Schreibwege voll bedienbar -
 * anlegen, aendern, einzeln loeschen, im Sammelmodus loeschen, vCards
 * importieren - und dazu drei Wege ohne eigenen API-Aufruf, die keine
 * CSS-Regel erreicht: den Kategorie-Verwalter im Kopf, den Auswahlmodus, der
 * ausschliesslich zum Loeschen da ist, und das Tastenkuerzel „n".
 *
 * Als Funktion, nicht als Konstante: ein Rechtewechsel kommt ohne Reload an.
 * Vorbild: `waste.js`.
 */
export function readOnly() {
  return isNavModuleReadOnly('contacts');
}

/**
 * Sind die E-Mail-Adressen dieses Kontakts fuer die bedienende Person gesperrt?
 *
 * Die Adressen eines verknuepften Kontakts fuehren zu seinem Konto
 * (Passwort-Reset, SSO-Verknuepfung). Aendern duerfen sie nur die Person
 * selbst und ein Admin; der Server weist alle anderen mit 403 ab
 * (server/services/contact-identity.js). Das Formular zeigt die Adressen
 * deshalb nur-lesen und schickt sie beim Speichern gar nicht erst mit.
 */
export function emailsLockedFor(contact: Contact | null | undefined) {
  if (!contact?.family_user_id) return false;
  if (state.user?.role === 'admin') return false;
  return Number(state.user?.id) !== Number(contact.family_user_id);
}

/**
 * Gehoert dieser Kontakt einem AKTIVEN Haushaltsmitglied? Dann laesst er sich
 * hier nicht loeschen, der Server weist es mit 403 ab. Der Kontakt eines
 * deaktivierten Kontos ist loeschbar wie jeder andere (#3402). Fehlt das Feld,
 * gilt der Kontakt als geschuetzt.
 */
export function isMemberContact(contact: Contact) {
  if (!contact.family_user_id) return false;
  return contact.family_active == null || Boolean(contact.family_active);
}

/** Kontakt zu einer ID aus Adresse oder Markup (dort ist sie ein String). */
export function contactById(id: string | number | null | undefined) {
  const n = parseInt(String(id), 10);
  return state.contacts.find((c) => c.id === n) ?? null;
}

/** The body of a dialog drawn by lit-html (`openModal({ mount })`). */
export function dialogBody(markup: Markup) {
  return (body: HTMLElement) => draw(body, markup);
}
