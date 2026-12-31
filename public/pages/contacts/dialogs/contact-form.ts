/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact } from '../types.ts';
import type { MvKind, MvRow } from './form-parts.ts';
import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext, beginModalOpen } from '/components/modal/index.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { closeDetailView } from '/components/detail-view/index.ts';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { wireBirthDateField } from '/utils/birth-date.ts';
import { CONTACT_FIELD_MAX_LENGTH } from '/shared/contact-limits.ts';
import { composeDisplayName, splitDisplayName } from '/shared/contact-name.ts';
import { showToast } from '/utils/toast-show.ts';
import { navigate } from '/shell/navigation.ts';
import { html } from 'lit-html';
import { draw, foreign, fieldDefault } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { state } from '../state.ts';
import { FALLBACK_CATEGORY, byName, catByKey, catSortIndex, categoryIcon, dialogBody, emailsLockedFor, isMemberContact, readOnly } from '../common.ts';
import { wirePhoneHints } from '../phones.ts';
import { birthdayHref } from '../birthday-link.ts';
import { renderCategoryFilters } from '../views/filters.ts';
import { renderList } from '../views/list.ts';
import { deleteContact, dropGoneContacts } from '../delete.ts';
import { advancedFieldsMarkup, categoryOptionsMarkup, mvRowMarkup, mvSectionMarkup } from './form-parts.ts';

/**
 * Lädt die Felder nach, die nur der Einzelabruf führt: Mehrfach-Telefon und
 * -Mail, Geburtstag und die CardDAV-Zusatzfelder. Die Listen-API kennt sie
 * nicht - ohne Nachladen wären CardDAV-Zweitnummern unsichtbar (Audit R2,
 * A2-11).
 *
 * Scheitert der Abruf, arbeiten Formular und Detailansicht mit den
 * Listenfeldern weiter, statt leer dazustehen.
 */
export async function fetchFullContact(contact: Contact): Promise<Contact> {
  try { return (await api.get(`/contacts/${contact.id}`)).data ?? contact; }
  catch { return contact; }
}

export async function openContactModal({ mode, contact = null }: { mode: 'create' | 'edit'; contact?: Contact | null }) {
  if (readOnly()) return;
  // Kommt der volle Kontakt erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht das Formular nicht mehr auf (#1997).
  const wish = beginModalOpen();
  if (mode === 'edit') contact = await fetchFullContact(contact!);
  if (wish.aborted) return;
  const form = buildContactForm({ mode, contact });
  // Anlegen: Buehne zuerst, Felder nach dem ersten Bild (modal.js `staged`, R21 a6).
  openSharedModal({ title: form.title, mount: dialogBody(form.content), size: 'md', onSave: form.wire, staged: mode === 'create' });
}

/** What the save handler needs from the form it belongs to (buildContactForm). */
interface FormContext {
  mode: 'create' | 'edit';
  isEdit: boolean;
  contact: Contact | null;
  hadStructure: boolean;
  emailsLocked: boolean;
  orphanCat: string | null;
  birthdayField: ReturnType<typeof wireBirthDateField> | null;
  nameTouched: () => boolean;
  offerCurrentCategories: (owner: HTMLElement | null) => Promise<void>;
}

/**
 * Mehrwert-Zeilen: bestehende Arrays; sonst speist das Legacy-Einzelfeld die
 * erste Zeile. Mindestens eine (ggf. leere) Zeile pro Gruppe.
 */
function mvRows(arr: Contact['phones'] | null | undefined, single: string | null | undefined): MvRow[] {
  const rows = Array.isArray(arr) && arr.length
    ? arr.map((r) => ({ label: r.label === 'other' ? '' : (r.label || ''), value: r.value || '' }))
    : (single ? [{ label: '', value: single }] : []);
  return rows.length ? rows : [{ label: '', value: '' }];
}

/**
 * Baut Titel, Markup und Verdrahtung des Kontaktformulars in einem Stück.
 *
 * Eigene Funktion, weil dasselbe Formular an zwei Stellen entsteht: im
 * regulären Modal (Neuanlage) und nachträglich gemountet im Formular-Pane der
 * Detailansicht. Die Verdrahtung bleibt bewusst im selben Closure wie das
 * Markup - sie liest `isEdit`, `hadStructure`, `orphanCat` und die Zeilen;
 * was das Speichern davon braucht, bekommt es als FormContext.
 *
 * `contact` ist beim Anlegen null.
 */
export function buildContactForm({ mode, contact = null }: { mode: 'create' | 'edit'; contact?: Contact | null }) {
  const isEdit = mode === 'edit';
  const emailsLocked = isEdit && emailsLockedFor(contact);

  const phoneRows = mvRows(isEdit ? contact!.phones : null, isEdit ? contact!.phone : '');
  const emailRows = mvRows(isEdit ? contact!.emails : null, isEdit ? contact!.email : '');
  const mvLocked = (kind: MvKind) => kind === 'email' && emailsLocked;

  // Vorbelegung eines NEUEN Kontakts (Re-Critique 2026-09-28 P2-5): die aktive
  // Filterkategorie, sonst „Sonstiges" (misc). Vorher `state.categories[0]` -
  // das Formular oeffnete auch unter „Alle" als „Arzt", und der Nachbar wurde
  // still zum Arzt. Nur wenn misc nicht (mehr) verwaltet wird, bleibt die erste.
  const known = (key: string | null) => key && state.categories.some((c) => c.key === key);
  const defaultCat = known(state.activeCategory) ? state.activeCategory!
    : known(FALLBACK_CATEGORY) ? FALLBACK_CATEGORY
      : (state.categories[0]?.key ?? FALLBACK_CATEGORY);

  // Ein Kontakt kann eine Kategorie tragen, die nicht (mehr) in der verwalteten
  // Liste steht - z. B. aus einem Fremd-Import direkt in die DB. Ohne passende
  // Option zeigte das Select stumm die erste Kategorie an und schrieb sie beim
  // Speichern fest: der Kontakt wechselte die Kategorie, ohne dass jemand das
  // angefasst hätte. Die Ist-Kategorie bekommt deshalb eine eigene Option und
  // wird beim Speichern nur dann mitgeschickt, wenn der Nutzer sie ändert.
  const orphanCat = isEdit && contact!.category && !catByKey(contact!.category)
    ? contact!.category
    : null;

  const advancedOpen = isEdit && (!!contact!.address || !!contact!.notes || !!contact!.name_order);

  // Vor-/Nachname (#535). Kontakte ohne gespeicherte Struktur (Altbestand,
  // lokal angelegt vor diesem Feld) werden heuristisch aus dem Anzeigenamen
  // vorbelegt - gespeichert wird erst, was der Nutzer bestätigt.
  const hadStructure = isEdit && !!(contact!.first_name || contact!.last_name);
  const prefill = { firstName: '', lastName: '' };
  if (isEdit) {
    const parts = hadStructure
      ? { firstName: contact!.first_name, lastName: contact!.last_name }
      : splitDisplayName(contact!.name);
    prefill.firstName = parts.firstName || '';
    prefill.lastName  = parts.lastName  || '';
  }

  // Siehe advancedFieldsMarkup (#2773): das Datum des verknuepften Geburtstags.
  const linkedBirthday = isEdit && !contact!.birthday && contact!.birthday_id && contact!.birthday_link_date
    ? contact : null;

  const content = html`
    <fieldset class="contact-modal__name-group">
      <legend class="form-label">${t('contacts.nameGroupLabel')}${foreign(REQUIRED_MARK)}</legend>
      <div class="modal-grid modal-grid--2 contact-modal__name-grid">
        <div class="form-group">
          <label class="form-label" for="cm-first-name">${t('contacts.firstNameLabel')}</label>
          <input type="text" class="form-input" id="cm-first-name" placeholder="${t('contacts.firstNamePlaceholder')}" ${fieldDefault(prefill.firstName)} autocomplete="given-name">
        </div>
        <div class="form-group">
          <label class="form-label" for="cm-last-name">${t('contacts.lastNameLabel')}</label>
          <input type="text" class="form-input" id="cm-last-name" placeholder="${t('contacts.lastNamePlaceholder')}" ${fieldDefault(prefill.lastName)} autocomplete="family-name">
        </div>
      </div>
    </fieldset>
    <div class="form-group">
      <label class="form-label" for="cm-category">${t('contacts.categoryLabel')}</label>
      <div class="contacts-cat-select">
        <span class="contacts-cat-select__icon vivid-mark" id="cm-cat-icon" aria-hidden="true">${categoryIcon(isEdit && contact!.category ? contact!.category : defaultCat, 'icon-lg')}</span>
        <select class="form-input" id="cm-category">${categoryOptionsMarkup(state.categories, orphanCat, isEdit ? contact!.category : defaultCat)}</select>
      </div>
    </div>
    ${mvSectionMarkup('phone', phoneRows, 'contacts.phoneLabel', 'contacts.mvAddPhone', mvLocked('phone'))}
    ${mvSectionMarkup('email', emailRows, 'contacts.emailLabel', 'contacts.mvAddEmail', mvLocked('email'))}

    ${advancedSectionMarkup(advancedFieldsMarkup(isEdit ? contact : null, linkedBirthday), {
      open: advancedOpen,
      // Was dahinter liegt, nennt die Zeile (R24 D4, Inventar-Muster).
      hint: [
        t('contacts.addressLabel'), t('contacts.birthdayLabel'),
        ...(isEdit && isMemberContact(contact!) ? [] : [t('contacts.nameOrderLabel')]), t('contacts.notesLabel'),
      ].join(', '),
    })}

    <div class="modal-panel__footer contact-modal__footer">
      ${isEdit && !isMemberContact(contact!) ? html`<button type="button" class="btn btn--danger-outline" id="cm-delete">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
      </button>` : html`<div></div>`}
      <div class="contact-modal__footer-actions">
        <button type="button" class="btn btn--secondary" id="cm-cancel" data-action="close-modal">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="cm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  return {
    title: isEdit ? t('contacts.editContact') : t('contacts.newContact'),
    content,
    wire(panel: HTMLElement) {
      // EIN RUECKWEG IM BEARBEITEN (R23 S11b, Critique G5 P3; Kanon R19 in
      // detail-view.ts): mit `data-action="close-modal"` erkennt die
      // Detailansicht das Abbrechen als den Weg zurueck in die Leseansicht und
      // nimmt ihr Kopf-"Zurueck" weg. Vorher standen mobil drei Ausgaenge da
      // (Zurueck, x, Abbrechen), und Abbrechen schloss das ganze Blatt. Der
      // eigene Listener bleibt fuer den Anlege-Dialog ohne Leseansicht.
      panel.querySelector('#cm-cancel')!.addEventListener('click', () => closeModal());

      // Mehrwert-Gruppen: Zeile ergänzen/entfernen (Telefon + E-Mail).
      panel.querySelectorAll<HTMLElement>('[data-mv-group]').forEach((group) => {
        const kind = group.dataset.mvGroup as MvKind;
        const list = group.querySelector<HTMLElement>('[data-mv-list]')!;
        group.querySelector('[data-mv-add]')?.addEventListener('click', () => {
          draw(list, mvRowMarkup(kind, { label: '', value: '' }, false, mvLocked(kind)), 'beforeend');
          if (window.lucide) window.lucide.createIcons({ el: list });
          list.lastElementChild?.querySelector<HTMLElement>('[data-mv-value]')?.focus();
        });
        group.addEventListener('click', (e) => {
          const btn = (e.target as Element).closest('[data-mv-remove]');
          if (btn) btn.closest('[data-mv-row]')?.remove();
        });
      });

      // Telefon-Tipphilfe: unverbindliche AsYouType-Vorschau + Plausibilitäts-
      // Hinweis. REIN VISUELL - die Eingabefelder werden nie umgeschrieben, es wird
      // ausschließlich der rohe Feldinhalt gespeichert (kein Datenverlust).
      wirePhoneHints(panel);

      // Kategorie-Vorschau live aktualisieren (Icon links neben dem Select).
      const catSel  = panel.querySelector<HTMLSelectElement>('#cm-category');
      const catIcon = panel.querySelector<HTMLElement>('#cm-cat-icon');
      catSel?.addEventListener('change', () => {
        draw(catIcon!, categoryIcon(catSel.value, 'icon-lg'));
      });

      // Die gewaehlte Kategorie wurde inzwischen geloescht (#1909): das
      // Formular bleibt offen, die Kategorien kommen frisch, und die Auswahl
      // faellt auf eine, die es gibt - die Eingaben bleiben stehen.
      async function offerCurrentCategories(owner: HTMLElement | null) {
        try {
          const res = await api.get('/contacts/categories');
          state.categories = res.data ?? [];
        } catch {
          return;
        }
        if (state._container === owner) renderCategoryFilters();
        if (!catSel?.isConnected) return;
        const chosen = catSel.value;
        const knownKeys = new Set(state.categories.map((c) => c.key));
        draw(catSel, categoryOptionsMarkup(state.categories, orphanCat, null));
        catSel.value = knownKeys.has(chosen) || chosen === orphanCat ? chosen
          : knownKeys.has(FALLBACK_CATEGORY) ? FALLBACK_CATEGORY
            : (state.categories[0]?.key ?? '');
        catSel.dispatchEvent(new Event('change'));
        catSel.focus();
      }

      panel.querySelector('#cm-delete')?.addEventListener('click', async () => {
        closeModal({ force: true });
        await deleteContact(contact!.id);
        refocusAfterRender();
      });

      // Bei Kontakten ohne gespeicherte Struktur ist die Aufteilung nur geraten
      // (letztes Wort = Nachname). Sie darf erst gespeichert werden, wenn der
      // Nutzer sie bestätigt hat - sonst bekäme "AutoHaus König" beim Ändern
      // einer Telefonnummer stillschweigend den Nachnamen "König" und würde in
      // der Liste umsortiert (#535).
      const birthdayField = linkedBirthday ? null : wireBirthDateField(panel, 'cm-birthday');
      if (linkedBirthday) {
        // Ungespeicherte Aenderungen fragt das Schliessen ab; lehnt der Nutzer
        // das Verwerfen ab, bleibt er im Formular.
        panel.querySelector('#cm-birthday-open')?.addEventListener('click', async () => {
          if ((await closeDetailView({ fokus: false })) === false) return;
          navigate(birthdayHref(linkedBirthday.birthday_id!));
        });
      }

      let nameTouched = false;
      // Choosing an order confirms the two parts as well: without them there is nothing to turn around (#3791).
      panel.querySelectorAll('#cm-first-name, #cm-last-name, #cm-name-order').forEach((input) => {
        input.addEventListener('input', () => { nameTouched = true; });
      });

      const ctx: FormContext = {
        mode, isEdit, contact, hadStructure, emailsLocked, orphanCat, birthdayField,
        nameTouched: () => nameTouched,
        offerCurrentCategories,
      };
      panel.querySelector('#cm-save')!.addEventListener('click', () => saveContact(panel, ctx));
    },
  };
}

/** Mehrwert-Gruppen einsammeln: leere Zeilen fallen weg, die erste Zeile ist primär. */
function collectMv(panel: HTMLElement, kind: MvKind) {
  return [...panel.querySelectorAll(`[data-mv-group="${kind}"] [data-mv-row]`)]
    .map((row) => ({
      label: row.querySelector<HTMLInputElement>('[data-mv-label]')!.value.trim(),
      value: row.querySelector<HTMLInputElement>('[data-mv-value]')!.value.trim(),
    }))
    .filter((r) => r.value);
}

/** Der Speichern-Knopf des Formulars (buildContactForm): anlegen oder aendern. */
async function saveContact(panel: HTMLElement, ctx: FormContext) {
  const { mode, isEdit, contact, hadStructure, emailsLocked, orphanCat, birthdayField } = ctx;
  if (readOnly()) return;
  const saveBtn  = panel.querySelector<HTMLButtonElement>('#cm-save')!;
  const firstName = panel.querySelector<HTMLInputElement>('#cm-first-name')!.value.trim();
  const lastName  = panel.querySelector<HTMLInputElement>('#cm-last-name')!.value.trim();
  // Struktur wird nur übertragen, wenn sie gespeichert war oder der Nutzer
  // sie angefasst hat; sonst bleibt der Anzeigename unverändert bestehen.
  const structured = !isEdit || hadStructure || ctx.nameTouched();
  // Zweitname, Titel und Suffix zeigt das Formular nicht; es schickt die
  // gespeicherten mit, denn der Server nimmt die fuenf Namensteile nur
  // zusammen (#2810) und ersetzt alle fuenf. Beim Anlegen gibt es keine.
  // Ohne gespeicherten Vor-/Nachnamen ist das Formular aus dem
  // Anzeigenamen vorbelegt, der einen Zweitnamen schon enthaelt: dann
  // ginge er doppelt mit, also bleibt er dort weg.
  const stored = contact;
  const keptParts = {
    middleName: hadStructure ? (stored?.middle_name ?? null) : null,
    namePrefix: stored?.name_prefix ?? null,
    nameSuffix: stored?.name_suffix ?? null,
  };
  // Derselbe Anzeigename, den der Server aus den Teilen ableitet.
  const name      = structured
    ? (composeDisplayName({ firstName, lastName, middleName: keptParts.middleName }) || '')
    : contact!.name;
  const category = panel.querySelector<HTMLSelectElement>('#cm-category')!.value;
  // Die erste Zeile jeder Mehrwert-Gruppe spiegelt sich in die
  // Legacy-Einzelspalte (phone/email).
  const phoneEntries = collectMv(panel, 'phone');
  const emailEntries = collectMv(panel, 'email');
  const phone    = phoneEntries[0]?.value || null;
  // Das Einzelfeld ist enger als die Liste: es nimmt die erste Adresse, die es
  // fasst, und die ist auch der Haupteintrag - wie beim vCard-Import (#3804).
  const mainEmail = emailEntries.find((r) => r.value.length <= CONTACT_FIELD_MAX_LENGTH);
  const email    = mainEmail?.value ?? null;
  const address  = panel.querySelector<HTMLInputElement>('#cm-address')!.value.trim() || null;
  // Ohne Jahr kommen Monat und Tag mit dem Platzhalterjahr (#2095).
  const birth    = birthdayField ? birthdayField.read() : { date: null, yearUnknown: false, complete: true };
  const birthday = birth.date;
  const notes    = panel.querySelector<HTMLTextAreaElement>('#cm-notes')!.value.trim() || null;
  if (birth.yearUnknown && !birth.complete) {
    showToast(t('birthdays.yearlessIncomplete'), 'warning');
    return;
  }

  // DER FEHLER STEHT AM FELD (R23, Critique G5 P3; D8 wie Geburtstage):
  // vorher ein Toast, der das Feld nicht nannte - jetzt die Meldung am
  // Vornamen (aria-invalid, aria-describedby), der Fokus darin.
  if (!name && reportFieldErrors([[panel.querySelector('#cm-first-name'), t('contacts.nameRequiredHint')]])) return;

  saveBtn.disabled    = true;
  saveBtn.textContent = '…';
  const owner = state._container;
  const dialog = captureModalContext();

  try {
    // firstName/lastName sind führend; der Server leitet `name` daraus ab (#535).
    const body: Record<string, unknown> = { name, category, phone, email, address, notes };
    const nameOrder = panel.querySelector<HTMLSelectElement>('#cm-name-order');
    if (nameOrder) body.name_order = nameOrder.value || null;
    if (birthdayField) Object.assign(body, { birthday, birthday_year_unknown: !!birthday && birth.yearUnknown });
    // Replace-Set: das Formular hält alle Werte, Label-Pflicht des Servers
    // deckt 'other' als neutrales Default ab.
    body.phones = phoneEntries.map((r, i) => ({ label: r.label || 'other', value: r.value, isPrimary: i === 0 }));
    body.emails = emailEntries.map((r) => ({ label: r.label || 'other', value: r.value, isPrimary: r === (mainEmail ?? emailEntries[0]) }));
    // Gesperrte Adressen gehen gar nicht erst mit: der Server behaelt sie.
    if (emailsLocked) { delete body.email; delete body.emails; }
    if (structured) Object.assign(body, { firstName, lastName, ...keptParts });
    // Eine unverändert gebliebene Fremd-Kategorie würde der Server (zu Recht)
    // mit 400 ablehnen; sie wird deshalb weggelassen und bleibt serverseitig
    // per COALESCE erhalten.
    if (orphanCat && category === orphanCat) delete body.category;
    let savedId = contact?.id ?? null;
    if (mode === 'create') {
      const res = await api.post('/contacts', body);
      savedId = res.data.id;
      state.contacts.push(res.data);
      state.contacts.sort((a, b) =>
        catSortIndex(a.category) - catSortIndex(b.category) || byName(a, b)
      );
    } else {
      const res = await api.put(`/contacts/${contact!.id}`, body);
      const idx = state.contacts.findIndex((c) => c.id === contact!.id);
      if (idx !== -1) state.contacts[idx] = res.data;
    }
    // Nur dieser Dialog, nicht einer, der waehrend der Anfrage
    // aufgegangen ist (#1997).
    closeModal({ force: true, context: dialog });
    renderList({ motion: true });
    // In der Spalte: das Gespeicherte steht rechts - das Bearbeitete neu
    // gezeichnet, das Neue ausgewaehlt (wie in Apples Kontakten), sofern
    // Suche und Filter seine Zeile zeigen. Den Fokus gibt das Schliessen
    // des Modals an den Ausloeser zurueck; hier wird nur ausgewaehlt.
    const newRow = mode === 'create' && state._md?.isSplit()
      && state._container?.querySelector(`#contacts-rows [data-md-id="${savedId}"]`);
    if (newRow) state._md!.select(savedId, { history: 'push' });
    else state._md?.refresh({ repaint: true });
    showToast(mode === 'create' ? t('contacts.savedToast') : t('contacts.updatedToast'), 'success');
  } catch (err) {
    const failure = err as { data?: { reason?: string } } | null;
    showToast(failure!.data?.reason === 'email_in_use'
      ? t('common.emailInUse')
      : errorSentence(err), 'danger');
    saveBtn.disabled    = false;
    saveBtn.textContent = isEdit ? t('common.save') : t('common.add');
    // Den Kontakt gibt es nicht mehr (#1909): das Formular geht zu,
    // solange es das offene ist, und der Kontakt faellt aus der Liste.
    if (isEdit && isAlreadyDeleted(err, 'contacts_contact_not_found')) {
      closeModal({ force: true, context: dialog });
      dropGoneContacts([contact!.id], owner);
    } else if (failure?.data?.reason === 'contacts_selected_category_not_found') {
      await ctx.offerCurrentCategories(owner);
    }
  }
}

