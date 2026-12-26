/**
 * Module: the head of a read view (phase 4, R3, lit-html)
 * Purpose: picture, subtitle, facts and people above the rows.
 * Dependencies: /utils/lit-draw.ts, /utils/color.ts, /utils/initials.ts, ./style-props.ts
 */
import { html, nothing } from 'lit-html';
import { imageSource, type Markup } from '/utils/lit-draw.ts';
import { getReadableTextColor, AVATAR_FALLBACK_COLOR } from '/utils/color.ts';
import { initials } from '/utils/initials.ts';
import { styleProps } from './style-props.ts';
import type { DetailHead, DetailPerson } from './types.ts';

/**
 * Die Scheibe einer Person: ihr Bild, sonst ihre Initialen auf ihrer
 * Identitaetsfarbe (dieselbe wie im Avatar-Stapel der Listen,
 * user-multi-select.ts). Schmuck neben dem Namen, der daneben steht - deshalb
 * `aria-hidden` und ein leeres `alt`.
 */
function personAvatar(person: DetailPerson): Markup {
  if (person.avatar_data) {
    // `loading` vor `src`: sonst laedt Safari sofort statt faul (#2048).
    return html`<span class="detail-head__avatar" aria-hidden="true"><img loading="lazy" alt="" ${imageSource(person.avatar_data)}></span>`;
  }
  const color = person.color ?? AVATAR_FALLBACK_COLOR;
  return html`<span class="detail-head__avatar" aria-hidden="true" ${styleProps('background-color', color, 'color', getReadableTextColor(color))}>${initials(person.display_name)}</span>`;
}

/**
 * DER KOPF DER LESEANSICHT (Critique R18, 2026-10-07).
 *
 * Termin, Aufgabe und Geburtstag oeffneten als Liste von Schluessel-Wert-
 * Zeilen: WANN stand in derselben Groesse wie "Sichtbarkeit", die Personen als
 * Kommatext, darueber eine frei stehende 2px-Farblinie. Die Kontakte hatten
 * die Antwort schon (Monogramm und Schnellaktionen ueber den Zeilen,
 * contacts.js `contactCardEl`) - als Karte, die das Modul nach dem Oeffnen
 * selbst in den Baum haengt. Dieser Kopf ist dasselbe Muster als Teil der
 * API: was eine Entitaet AUSMACHT, steht ueber den Zeilen, die sie beschreiben.
 *
 * Der TITEL bleibt, wo er ist (Kopfzeile des Blatts, des Popovers, der
 * Spalte) - der Kopf wiederholt ihn nicht. Er traegt, jeweils optional:
 *   - `media`    ein grosses Bild oder Monogramm (Geburtstag)
 *   - `dot`      einen Farbpunkt vor der Unterzeile (Kalenderfarbe); er loest
 *                den Farbstreifen ab, der ohne Bezug ueber dem Blatt hing
 *   - `subtitle` die eine Angabe, nach der man die Ansicht oeffnet, in Worten
 *                ("Heute, 20:00 - 22:00", "Heute faellig"); `subtitleLabel`
 *                nennt sie Screenreadern beim Namen ("Wann"), wie es die
 *                Zeile tat, die sie abloest
 *   - `facts`    hoechstens zwei Kennzahlen ("wird 41", "in 26 Tagen")
 *   - `people`   Personen als Avatar mit Namen statt als Kommatext
 *
 * Ohne einen einzigen Teil entsteht kein Kopf.
 */
export function headMarkup(head?: DetailHead | null): Markup | null {
  if (!head) return null;
  const subtitle = typeof head.subtitle === 'string' ? head.subtitle.trim() : '';
  const facts = (head.facts ?? []).filter((fact) => typeof fact === 'string' && fact.trim()).slice(0, 2);
  const people = (head.people ?? []).filter((person) => person?.display_name);
  const media = head.media instanceof HTMLElement ? head.media : null;
  if (!subtitle && !facts.length && !people.length && !media) return null;

  return html`<div class="${media ? 'detail-head detail-head--media' : 'detail-head'}">${
    media ? html`<div class="detail-head__media">${media}</div>` : nothing}${
    subtitle ? html`<p class="detail-head__subtitle">${
      head.dot ? html`<span class="detail-head__dot" aria-hidden="true" ${styleProps('--detail-accent', head.dot)}></span>` : nothing}${
      head.subtitleLabel ? html`<span class="sr-only">${head.subtitleLabel}: </span>` : nothing}<span>${subtitle}</span></p>` : nothing}${
    facts.length ? html`<p class="detail-head__facts">${facts.map((fact) => html`<span class="detail-head__fact">${fact}</span>`)}</p>` : nothing}${
    people.length ? html`<ul class="detail-head__people" aria-label="${head.peopleLabel || nothing}">${people.map((person) =>
      html`<li class="detail-head__person">${personAvatar(person)}<span class="detail-head__name">${person.display_name}</span></li>`)}</ul>` : nothing}</div>`;
}
