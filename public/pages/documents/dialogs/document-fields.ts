/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { initials } from '/utils/initials.js';
import { safeHexColor, getReadableTextColor } from '/utils/color.js';
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { foreign, lazyImage, fieldDefault } from '/utils/lit-draw.ts';
import { hidesPrivacyControls, isSoloHousehold } from '/utils/household.js';
import { withChosenPeople } from '/utils/people-picker.js';
import { renderUserMultiSelect, getSelectedUserIds } from '/components/user-multi-select.js';
import { DOCUMENT_DEFAULT_VISIBILITY } from '/utils/document-facets.js';
import { SUBJECT_INPUT } from '../common.ts';
import { state } from '../state.ts';
import { documentSubject } from '../views/card.ts';
import type { DocumentMember, FamilyDocument } from '../types.ts';

/**
 * Die Freigabe-Kaestchen: Haushaltsmitglieder und dazu, wer an diesem Dokument
 * schon freigegeben ist (#1207). saveDocument() baut allowed_member_ids aus den
 * angehakten Kaestchen - ein fehlendes Kaestchen entzoege beim Speichern den
 * Zugriff. Namen bestehender Freigaben kommen aus dem Kontenverzeichnis.
 */
export function memberOptions(selected: number[] = []) {
  const selectedSet = new Set(selected.map(String));
  const granted = selected
    .map((id) => (state.directory ?? []).find((person) => Number(person.id) === Number(id)))
    .filter(Boolean) as DocumentMember[];
  // PERSONEN ALS CHIPS (Critique R24, D4 people-checkbox): dieselbe Form wie
  // renderUserMultiSelect - Scheibe, Name, eine Trefferflaeche je Person -
  // statt 13px-Kaestchen mit Namen daneben. Gelesen wird weiter ueber
  // `.document-member-picker input:checked`.
  return (withChosenPeople(state.members, granted) as DocumentMember[]).map((member) => {
    const color = safeHexColor(member.avatar_color);
    const inner = member.avatar_data ? lazyImage(member.avatar_data) : initials(member.display_name);
    return html`
    <label class="user-ms__option">
      <input type="checkbox" class="user-ms__checkbox" ${fieldDefault(String(member.id))} data-ms-input="document-members" ?checked=${selectedSet.has(String(member.id))}>
      <span class="user-ms__avatar" style="background-color:${color};color:${getReadableTextColor(color)}">${inner}</span>
      <span class="user-ms__name">${member.display_name}</span>
    </label>`;
  });
}

/** Das Sichtbarkeitsfeld des Dokument-Dialogs. */
export function subjectPickerMarkup(doc: FamilyDocument | null | undefined) {
  const person = documentSubject(doc);
  const people = withChosenPeople(state.members, person ? [person] : []) as DocumentMember[];
  // Im Solo-Haushalt fragt die Auswahl nach etwas mit einer einzigen Antwort;
  // verborgen, nicht entfernt, dieselbe Regel wie "Wer kocht".
  const hidden = isSoloHousehold() && people.length <= 1;
  return html`
    <div class="form-group document-subject" ?hidden=${hidden}>
      ${foreign(renderUserMultiSelect(people, person ? [person.id] : [], SUBJECT_INPUT, 'documents.subjectLabel', 'userMultiSelect.nobody'))}
      <p class="document-form__hint">${t('documents.subjectHint')}</p>
      <p class="document-form__hint form-hint--warning" id="document-subject-access" role="status" hidden></p>
    </div>`;
}

/**
 * Sagt im Dialog, wenn die gewaehlte Person das Dokument nicht oeffnen darf.
 * Die Person erweitert die Sichtbarkeit nie (DECISIONS 1), also bliebe sie sonst
 * still ohne Erinnerung, und das fiele erst beim verpassten Ablauf auf. Dieselben
 * drei Zweige wie `documentVisibleSql()`, nur als Vorschau: entschieden wird auf
 * dem Server bei der Zustellung.
 */
export function syncSubjectAccess(panel: HTMLElement, doc: FamilyDocument | null | undefined) {
  const note = panel.querySelector<HTMLElement>('#document-subject-access');
  if (!note) return;
  const form = panel.querySelector('#document-form')!;
  const personId = getSelectedUserIds(form, SUBJECT_INPUT)[0] ?? null;
  const visibility = form.querySelector<HTMLSelectElement>('#document-visibility')!.value;
  const granted = visibility === 'restricted'
    && [...form.querySelectorAll<HTMLInputElement>('.document-member-picker input:checked')].some((input) => Number(input.value) === personId);
  const mayOpen = !personId || personId === (doc?.created_by ?? state.currentUserId) || visibility === 'family' || granted;
  note.hidden = mayOpen;
  if (mayOpen) return;
  const name = (withChosenPeople(state.members, doc ? [documentSubject(doc)].filter(Boolean) as NonNullable<ReturnType<typeof documentSubject>>[] : []) as DocumentMember[])
    .find((member) => member.id === personId)?.display_name ?? '';
  note.textContent = t('documents.subjectNoAccess', { name });
}

export function documentVisibilityFieldMarkup(doc: FamilyDocument | null | undefined) {
  return html`<div class="form-group" ?hidden=${hidesPrivacyControls('documents')}>
            <label class="label" for="document-visibility">${t('documents.visibilityLabel')}</label>
            <select class="input" id="document-visibility">
              <option value="family" ?selected=${(doc?.visibility || DOCUMENT_DEFAULT_VISIBILITY) === 'family'}>${t('documents.visibility.family')}</option>
              <option value="restricted" ?selected=${doc?.visibility === 'restricted'}>${t('documents.visibility.restricted')}</option>
              <option value="private" ?selected=${doc?.visibility === 'private'}>${t('documents.visibility.private')}</option>
            </select>
          </div>`;
}
