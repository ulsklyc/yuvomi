/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { api } from '/api.js';
import { swapFieldsKeepingDirtyBase } from '/components/modal/index.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { t, getLocale } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { moduleAccess } from '/permissions.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { isBirthdayKind } from '/shared/yearly-day-kinds.ts';
import { state } from '../state.ts';
import { mayChangeBirthday } from '../common.ts';
import { loadData } from '../data.ts';
import { renderList } from '../views/list.ts';
import type { Birthday, ImportCandidates } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';
import { isModuleDisabled } from '/shell/modules.ts';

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
export const CONTACT_CHOICE_REFUSALS = new Set<string | undefined>(['birthdays_contact_linked', 'birthdays_selected_contact_not_found']);

export function mayLinkContacts(birthday: Partial<Birthday> | null) {
  if (birthday?.family_user_id) return false;
  return moduleAccess('contacts') !== 'none' && !isModuleDisabled('contacts');
}

/**
 * "Mit Kontakt verknuepfen": eine Auswahl wie die Erinnerung darunter. Sie
 * steht sofort mit dem verknuepften Kontakt (`contact_name` liefert der
 * Server mit), die freien Kontakte reicht `fillContactLinkOptions` nach.
 * The hint says whether the date follows the contact: only an imported entry
 * nobody re-dated does (#2124), a link made here never does.
 */
export function contactLinkFieldHtml(birthday: Partial<Birthday> | null, kind: unknown = birthday?.kind ?? 'birthday') {
  const isBirthday = isBirthdayKind(kind);
  const current = birthday?.contact_id
    ? html`<option value=${String(birthday.contact_id)} selected>${birthday.contact_name || t('birthdays.contactSuggestLabel')}</option>`
    : nothing;
  const hintKey = !isBirthday
    ? 'birthdays.contactLinkHintYearlyDay'
    : (birthday?.contact_id && birthday.date_follows_contact ? 'birthdays.contactLinkHintFollows' : 'birthdays.contactLinkHint');
  return html`
    <div class="form-group" id="bd-contact-group">
      <label class="form-label" for="bd-contact">${t('birthdays.contactLinkLabel')}</label>
      <select class="form-input birthday-modal__select" id="bd-contact" aria-describedby="bd-contact-hint">
        <option value="">${t('birthdays.contactLinkNone')}</option>
        ${current}
      </select>
      <p class="form-hint" id="bd-contact-hint">${t(hintKey)}</p>
    </div>`;
}

/**
 * Re-renders contact link options from fetched candidates. Birthdays exclude
 * contacts that already have a birthday; non-birthday yearly days may link to
 * any contact (#3789).
 */
export function applyContactLinkOptions(
  panel: HTMLElement,
  select: HTMLSelectElement,
  candidates: ImportCandidates,
  birthday: Birthday | null,
  { allowAlreadyImported = false } = {},
) {
  if (!select.isConnected) return;
  const current = birthday?.contact_id ?? null;
  const linkable = [...(candidates.withBirthday ?? []), ...(candidates.withoutBirthday ?? [])]
    .filter((c) => allowAlreadyImported || !c.already_imported || c.id === current)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), getLocale(), { sensitivity: 'base' }));
  swapFieldsKeepingDirtyBase(panel, () => {
    const group = select.closest<HTMLElement>('#bd-contact-group');
    // Nothing to link hides the field. The rows below still run: a contact chosen
    // for another kind of day would be sent from the hidden field (#4107).
    if (group) group.hidden = !linkable.length && !current;
    // Die Wahl bleibt, solange es sie noch gibt - nach einer Absage (409,
    // Kontakt weg) faellt sie auf "Keiner".
    const keep = select.value;
    const stillThere = keep === '' || linkable.some((c) => String(c.id) === keep);
    const option = (value: string, label: string) => {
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
 * Reicht die verknuepfbaren Kontakte nach: jeder, der noch keinen Geburtstag
 * traegt, dazu der eigene (fuer andere Jahrestage jeder Kontakt). Gibt es nichts
 * zu verknuepfen, wird das Feld ausgeblendet.
 */
export async function fillContactLinkOptions(
  panel: HTMLElement,
  select: HTMLSelectElement,
  birthday: Birthday | null,
  { allowAlreadyImported = false } = {},
): Promise<ImportCandidates | null> {
  let candidates: ImportCandidates;
  try {
    candidates = (await api.get('/birthdays/import/candidates')).data ?? {};
  } catch {
    return null;
  }
  applyContactLinkOptions(panel, select, candidates, birthday, { allowAlreadyImported });
  return candidates;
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
export async function linkBirthdayToContact(birthday: Birthday, contactId: number, { button = null, onLinked = null }: { button?: HTMLButtonElement | null; onLinked?: ((fresh: Birthday) => void) | null } = {}) {
  if (!mayChangeBirthday(birthday)) return;
  if (button) button.disabled = true;
  const owner = state._container;
  try {
    await api.put(`/birthdays/${birthday.id}`, { contact_id: contactId });
    showToast(t('birthdays.linkedToast'), 'success');
    await reloadAfterSave(() => loadData());
    if (state._container !== owner) return;
    renderList({ repaint: true });
    const fresh = state.birthdays.find((b) => b.id === birthday.id);
    if (fresh) onLinked?.(fresh);
    // Die Spalte zeichnet ihr Detail einen Mikrotakt spaeter (master-detail.js
    // `paint` wartet auf den Renderer) - der Fokus folgt im naechsten Bild.
    const nextFrame = globalThis.requestAnimationFrame ?? ((fn) => setTimeout(fn, 0));
    nextFrame(() => document.getElementById('birthday-detail-contact')?.focus());
  } catch (err) {
    if (button?.isConnected) button.disabled = false;
    showToast(errorSentence(err), 'danger');
  }
}

/**
 * Der ruhige Hinweis (D7): ein unverknuepfter Geburtstag, dessen Name genau
 * einem unverknuepften Kontakt gleicht (`suggested_contact_id`, vom Server
 * nur mit Kontakte-Leserecht). Eine Zeile wie jede andere der Ansicht, mit
 * "Verknuepfen" als Folgeaktion - kein Banner, keine Farbe. Ohne Schreibrecht
 * gibt es nichts zu tun, also auch keine Zeile.
 */
export function contactSuggestionRow(birthday: Birthday, onLinked: ((fresh: Birthday) => void) | null) {
  if (!birthday.suggested_contact_id || birthday.contact_id || !mayChangeBirthday(birthday)) return null;
  return {
    icon: 'book-user',
    label: t('birthdays.contactSuggestLabel'),
    value: t('birthdays.contactSuggestValue'),
    action: {
      id: 'birthday-detail-link',
      label: t('birthdays.linkContact'),
      icon: 'link',
      onClick: ({ button }: { button?: HTMLButtonElement | null } = {}) => linkBirthdayToContact(birthday, birthday.suggested_contact_id!, { button, onLinked }),
    },
  };
}
