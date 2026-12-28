/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { t, getLocale } from '/i18n.js';
import { html } from 'lit-html';
import { imageSource } from '/utils/lit-draw.ts';
import { initials } from '/utils/initials.ts';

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
export function birthdayAdvancedTopics(withContact: boolean, withPeople = false, withNameDay = true) {
  const topics = [
    withPeople ? t('birthdays.peopleForLabel') : null,
    withContact ? t('newLabel.contacts') : null,
    withNameDay ? t('birthdays.nameDayLabel') : null,
    t('birthdays.notesLabel'),
    t('reminders.sectionTitle'),
  ].filter(Boolean);
  try {
    return new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(topics as string[]);
  } catch {
    return topics.join(', ');
  }
}

export function birthdayPreviewHtml(name: string | null | undefined, photoData: string | null | undefined) {
  if (photoData) return html`<img class="birthday-preview__image" ${imageSource(photoData)} alt=${name || ''}>`;
  if (!String(name || '').trim()) return html`<i data-lucide="camera" class="birthday-preview__glyph" aria-hidden="true"></i>`;
  return html`<span class="birthday-preview__fallback">${initials(name, '?')}</span>`;
}
