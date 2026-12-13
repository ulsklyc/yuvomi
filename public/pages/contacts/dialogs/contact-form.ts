/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, advancedSection, refocusAfterRender, captureModalContext, captureOpenContext, isModalContextCurrent, reportFieldErrors } from '/components/modal.js';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.js';
import { closeDetailView } from '/components/detail-view.js';
import { t } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { birthDateText, birthDateFieldHtml, wireBirthDateField } from '/utils/birth-date.js';
import { composeDisplayName, splitDisplayName } from '/shared/contact-name.js';
import { CONTACT_PHONE_MAX_LENGTH } from '/shared/contact-limits.js';
import { state } from '../state.ts';
import { FALLBACK_CATEGORY, byName, catByKey, catLabel, catSortIndex, categoryIcon, emailsLockedFor, readOnly } from '../common.ts';
import { wirePhoneHints } from '../phones.ts';
import { birthdayHref, mayOpenBirthdays } from '../birthday-link.ts';
import { renderCategoryFilters } from '../views/filters.ts';
import { renderList } from '../views/list.ts';
import { deleteContact, dropGoneContacts } from '../delete.ts';

/**
 * Lädt die Felder nach, die nur der Einzelabruf führt: Mehrfach-Telefon und
 * -Mail, Geburtstag und die CardDAV-Zusatzfelder. Die Listen-API kennt sie
 * nicht - ohne Nachladen wären CardDAV-Zweitnummern unsichtbar (Audit R2,
 * A2-11).
 *
 * Scheitert der Abruf, arbeiten Formular und Detailansicht mit den
 * Listenfeldern weiter, statt leer dazustehen.
 */
export async function fetchFullContact(contact) {
  try { return (await api.get(`/contacts/${contact.id}`)).data ?? contact; }
  catch { return contact; }
}

export async function openContactModal({ mode, contact = null }) {
  if (readOnly()) return;
  // Kommt der volle Kontakt erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht das Formular nicht mehr auf (#1997).
  const context = captureOpenContext();
  if (mode === 'edit') contact = await fetchFullContact(contact);
  if (!isModalContextCurrent(context)) return;
  const form = buildContactForm({ mode, contact });
  // Anlegen: Buehne zuerst, Felder nach dem ersten Bild (modal.js `staged`, R21 a6).
  openSharedModal({ title: form.title, content: form.content, size: 'md', onSave: form.wire, staged: mode === 'create' });
}

/**
 * Baut Titel, Markup und Verdrahtung des Kontaktformulars in einem Stück.
 *
 * Eigene Funktion, weil dasselbe Formular an zwei Stellen entsteht: im
 * regulären Modal (Neuanlage) und nachträglich gemountet im Formular-Pane der
 * Detailansicht. Die Verdrahtung bleibt bewusst im selben Closure wie das
 * Markup - sie liest `isEdit`, `hadStructure`, `orphanCat` und `mvRow`, und
 * eine Trennung müsste die alle durchreichen.
 *
 * @param {{ mode: 'create' | 'edit', contact?: any }} opts  `contact` ist beim Anlegen null
 * @returns {{title: string, content: string, wire: (panel: HTMLElement) => void}}
 */
export function buildContactForm({ mode, contact = null }) {
  const isEdit = mode === 'edit';
  const v      = (field) => esc(isEdit && contact[field] ? contact[field] : '');
  const emailsLocked = isEdit && emailsLockedFor(contact);

  // Mehrwert-Zeilen: bestehende Arrays; sonst speist das Legacy-Einzelfeld die
  // erste Zeile. Mindestens eine (ggf. leere) Zeile pro Gruppe.
  const mvRows = (arr, single) => {
    const rows = Array.isArray(arr) && arr.length
      ? arr.map((r) => ({ label: r.label === 'other' ? '' : (r.label || ''), value: r.value || '' }))
      : (single ? [{ label: '', value: single }] : []);
    return rows.length ? rows : [{ label: '', value: '' }];
  };
  const phoneRows = mvRows(isEdit ? contact.phones : null, isEdit ? contact.phone : '');
  const emailRows = mvRows(isEdit ? contact.emails : null, isEdit ? contact.email : '');

  const mvLocked = (kind) => kind === 'email' && emailsLocked;
  const mvRow = (kind, row, isFirst) => `
    <div class="contact-mv-row" data-mv-row>
      <input type="${kind === 'phone' ? 'tel' : 'email'}" class="form-input" data-mv-value
             ${isFirst ? `id="cm-${kind}"` : ''} value="${esc(row.value)}"${kind === 'phone' ? ` maxlength="${CONTACT_PHONE_MAX_LENGTH}"` : ''}
             placeholder="${t(kind === 'phone' ? 'contacts.phonePlaceholder' : 'contacts.emailPlaceholder')}"
             autocomplete="${kind === 'phone' ? 'tel' : 'email'}"${mvLocked(kind) ? ' readonly aria-describedby="cm-email-locked"' : ''}>
      <input type="text" class="form-input contact-mv-row__label" data-mv-label maxlength="50"
             value="${esc(row.label)}" placeholder="${t('contacts.mvLabelPlaceholder')}"
             aria-label="${t('contacts.mvLabel')}"${mvLocked(kind) ? ' readonly' : ''}>
      ${mvLocked(kind) ? '' : `<button type="button" class="row-action row-action--danger" data-mv-remove ${isFirst ? 'hidden' : ''}
              aria-label="${esc(t('common.removeNamed', { name: t(kind === 'phone' ? 'contacts.phoneLabel' : 'contacts.emailLabel') }))}">
        <i data-lucide="x" class="icon-sm" aria-hidden="true"></i>
      </button>`}
    </div>`;

  const mvSection = (kind, rows, labelKey, addKey) => `
    <div class="form-group" data-mv-group="${kind}">
      <label class="form-label" for="cm-${kind}">${t(labelKey)}</label>
      <div class="contact-mv-list" data-mv-list>${rows.map((r, i) => mvRow(kind, r, i === 0)).join('')}</div>
      ${mvLocked(kind)
        ? `<p class="form-hint" id="cm-email-locked">${t('contacts.emailLockedHint')}</p>`
        : `<button type="button" class="btn btn--ghost btn--sm contact-mv-add" data-mv-add>
        <i data-lucide="plus" class="icon-sm" aria-hidden="true"></i>${t(addKey)}
      </button>`}
      ${kind === 'phone'
        // Unverbindliche Tipphilfe (AsYouType-Vorschau) + Plausibilitäts-Hinweis.
        // Rein visuell: die Eingabefelder werden NIE programmatisch umgeschrieben,
        // gespeichert wird ausschließlich der rohe Feldinhalt.
        // Zwei Zonen: Vorschau ist STILL (keine Live-Region, sonst würde jeder
        // Tastendruck vorgelesen); nur die Warnung wird per aria-live angesagt.
        ? `<p class="form-hint contact-phone-hint" id="cm-phone-hint" data-mv-hint>
             <span class="contact-phone-hint__preview" data-mv-preview></span>
             <span class="contact-phone-hint__warn" data-mv-warn aria-live="polite"></span>
           </p>`
        : ''}
    </div>`;

  // Vorbelegung eines NEUEN Kontakts (Re-Critique 2026-09-28 P2-5): die aktive
  // Filterkategorie, sonst „Sonstiges" (misc). Vorher `state.categories[0]` -
  // das Formular oeffnete auch unter „Alle" als „Arzt", und der Nachbar wurde
  // still zum Arzt. Nur wenn misc nicht (mehr) verwaltet wird, bleibt die erste.
  const known = (key) => key && state.categories.some((c) => c.key === key);
  const defaultCat = known(state.activeCategory) ? state.activeCategory
    : known(FALLBACK_CATEGORY) ? FALLBACK_CATEGORY
      : (state.categories[0]?.key ?? FALLBACK_CATEGORY);

  // Ein Kontakt kann eine Kategorie tragen, die nicht (mehr) in der verwalteten
  // Liste steht - z. B. aus einem Fremd-Import direkt in die DB. Ohne passende
  // Option zeigte das Select stumm die erste Kategorie an und schrieb sie beim
  // Speichern fest: der Kontakt wechselte die Kategorie, ohne dass jemand das
  // angefasst hätte. Die Ist-Kategorie bekommt deshalb eine eigene Option und
  // wird beim Speichern nur dann mitgeschickt, wenn der Nutzer sie ändert.
  const orphanCat = isEdit && contact.category && !catByKey(contact.category)
    ? contact.category
    : null;
  const catOpts = [
    ...(orphanCat ? [`<option value="${esc(orphanCat)}" selected>${esc(orphanCat)}</option>`] : []),
    ...state.categories.map((c) =>
      `<option value="${esc(c.key)}" ${(isEdit ? contact.category : defaultCat) === c.key ? 'selected' : ''}>${esc(catLabel(c.key))}</option>`
    ),
  ].join('');

  const advancedOpen = isEdit && (!!contact.address || !!contact.notes);

  // Vor-/Nachname (#535). Kontakte ohne gespeicherte Struktur (Altbestand,
  // lokal angelegt vor diesem Feld) werden heuristisch aus dem Anzeigenamen
  // vorbelegt - gespeichert wird erst, was der Nutzer bestätigt.
  const hadStructure = isEdit && !!(contact.first_name || contact.last_name);
  const prefill = { firstName: '', lastName: '' };
  if (isEdit) {
    const parts = hadStructure
      ? { firstName: contact.first_name, lastName: contact.last_name }
      : splitDisplayName(contact.name);
    prefill.firstName = parts.firstName || '';
    prefill.lastName  = parts.lastName  || '';
  }

  // DAS DATUM KOMMT AUS GEBURTSTAGE (#2773). Hat der Kontakt kein eigenes
  // Datum, aber einen verknuepften Eintrag (etwa aus der Einrichtung), zeigt
  // die Leseansicht dessen Datum (renderContactDetail). Das Formular stand hier
  // leer. Jetzt steht das Datum als Text da, mit dem Weg dorthin, wo es
  // gepflegt wird; Speichern schickt kein `birthday`, das Datum behaelt so
  // genau eine Quelle. Den Knopf dorthin gibt es nur, wo die Seite aufgeht
  // (mayOpenBirthdays, wie in der Leseansicht).
  const linkedBirthday = isEdit && !contact.birthday && contact.birthday_id && contact.birthday_link_date
    ? contact : null;

  const advancedFieldsHtml = `
    <div class="form-group">
      <label class="form-label" for="cm-address">${t('contacts.addressLabel')}</label>
      <input type="text" class="form-input" id="cm-address" placeholder="${t('contacts.addressPlaceholder')}" value="${v('address')}" autocomplete="street-address">
    </div>
    ${linkedBirthday ? `
    <div class="form-group" id="cm-birthday-linked">
      <span class="form-label">${t('contacts.birthdayLabel')}</span>
      <p>${esc(birthDateText(linkedBirthday.birthday_link_date, linkedBirthday.birthday_link_year_unknown))}</p>
      <p class="form-hint">${t('contacts.birthdayLinkedHint')}</p>
      ${mayOpenBirthdays() ? `<button type="button" class="btn btn--ghost btn--sm" id="cm-birthday-open">
        <i data-lucide="cake" class="icon-sm" aria-hidden="true"></i>${t('contacts.showBirthday')}
      </button>` : ''}
    </div>` : birthDateFieldHtml({
      id: 'cm-birthday',
      label: t('contacts.birthdayLabel'),
      value: isEdit ? contact.birthday : '',
      yearUnknown: isEdit ? contact.birthday_year_unknown : false,
      hint: t('contacts.birthdayHint'),
    })}
    <div class="form-group">
      <label class="form-label" for="cm-notes">${t('contacts.notesLabel')}</label>
      <textarea class="form-input" id="cm-notes" rows="2" placeholder="${t('contacts.notesPlaceholder')}">${v('notes')}</textarea>
    </div>`;

  const content = `
    <fieldset class="contact-modal__name-group">
      <legend class="form-label">${t('contacts.nameGroupLabel')}${REQUIRED_MARK}</legend>
      <div class="modal-grid modal-grid--2 contact-modal__name-grid">
        <div class="form-group">
          <label class="form-label" for="cm-first-name">${t('contacts.firstNameLabel')}</label>
          <input type="text" class="form-input" id="cm-first-name" placeholder="${t('contacts.firstNamePlaceholder')}" value="${esc(prefill.firstName)}" autocomplete="given-name">
        </div>
        <div class="form-group">
          <label class="form-label" for="cm-last-name">${t('contacts.lastNameLabel')}</label>
          <input type="text" class="form-input" id="cm-last-name" placeholder="${t('contacts.lastNamePlaceholder')}" value="${esc(prefill.lastName)}" autocomplete="family-name">
        </div>
      </div>
    </fieldset>
    <div class="form-group">
      <label class="form-label" for="cm-category">${t('contacts.categoryLabel')}</label>
      <div class="contacts-cat-select">
        <span class="contacts-cat-select__icon vivid-mark" id="cm-cat-icon" aria-hidden="true">${categoryIcon(isEdit && contact.category ? contact.category : defaultCat, 'icon-lg')}</span>
        <select class="form-input" id="cm-category">${catOpts}</select>
      </div>
    </div>
    ${mvSection('phone', phoneRows, 'contacts.phoneLabel', 'contacts.mvAddPhone')}
    ${mvSection('email', emailRows, 'contacts.emailLabel', 'contacts.mvAddEmail')}

    ${advancedSection(advancedFieldsHtml, {
      open: advancedOpen,
      // Was dahinter liegt, nennt die Zeile (R24 D4, Inventar-Muster).
      hint: [t('contacts.addressLabel'), t('contacts.birthdayLabel'), t('contacts.notesLabel')].join(', '),
    })}

    <div class="modal-panel__footer contact-modal__footer">
      ${isEdit && !contact.family_user_id ? `<button type="button" class="btn btn--danger-outline" id="cm-delete">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
      </button>` : '<div></div>'}
      <div class="contact-modal__footer-actions">
        <button type="button" class="btn btn--secondary" id="cm-cancel" data-action="close-modal">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="cm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  return {
    title: isEdit ? t('contacts.editContact') : t('contacts.newContact'),
    content,
    wire(panel) {
      // EIN RUECKWEG IM BEARBEITEN (R23 S11b, Critique G5 P3; Kanon R19 in
      // detail-view.js): mit `data-action="close-modal"` erkennt die
      // Detailansicht das Abbrechen als den Weg zurueck in die Leseansicht und
      // nimmt ihr Kopf-"Zurueck" weg. Vorher standen mobil drei Ausgaenge da
      // (Zurueck, x, Abbrechen), und Abbrechen schloss das ganze Blatt. Der
      // eigene Listener bleibt fuer den Anlege-Dialog ohne Leseansicht.
      panel.querySelector('#cm-cancel').addEventListener('click', closeModal);

      // Mehrwert-Gruppen: Zeile ergänzen/entfernen (Telefon + E-Mail).
      panel.querySelectorAll('[data-mv-group]').forEach((group) => {
        const kind = group.dataset.mvGroup;
        const list = group.querySelector('[data-mv-list]');
        group.querySelector('[data-mv-add]')?.addEventListener('click', () => {
          list.insertAdjacentHTML('beforeend', mvRow(kind, { label: '', value: '' }, false));
          if (window.lucide) lucide.createIcons({ el: list });
          list.lastElementChild?.querySelector('[data-mv-value]')?.focus();
        });
        group.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-mv-remove]');
          if (btn) btn.closest('[data-mv-row]')?.remove();
        });
      });

      // Telefon-Tipphilfe: unverbindliche AsYouType-Vorschau + Plausibilitäts-
      // Hinweis. REIN VISUELL - die Eingabefelder werden nie umgeschrieben, es wird
      // ausschließlich der rohe Feldinhalt gespeichert (kein Datenverlust).
      wirePhoneHints(panel);

      // Kategorie-Vorschau live aktualisieren (Icon links neben dem Select).
      const catSel  = panel.querySelector('#cm-category');
      const catIcon = panel.querySelector('#cm-cat-icon');
      catSel?.addEventListener('change', () => {
        catIcon.replaceChildren();
        catIcon.insertAdjacentHTML('beforeend', categoryIcon(catSel.value, 'icon-lg'));
        if (window.lucide) lucide.createIcons({ el: catIcon });
      });

      // Die gewaehlte Kategorie wurde inzwischen geloescht (#1909): das
      // Formular bleibt offen, die Kategorien kommen frisch, und die Auswahl
      // faellt auf eine, die es gibt - die Eingaben bleiben stehen.
      async function offerCurrentCategories(owner) {
        try {
          const res = await api.get('/contacts/categories');
          state.categories = res.data ?? [];
        } catch {
          return;
        }
        if (state._container === owner) renderCategoryFilters();
        if (!catSel?.isConnected) return;
        const chosen = catSel.value;
        const known = new Set(state.categories.map((c) => c.key));
        catSel.replaceChildren();
        catSel.insertAdjacentHTML('beforeend', [
          ...(orphanCat ? [`<option value="${esc(orphanCat)}">${esc(orphanCat)}</option>`] : []),
          ...state.categories.map((c) => `<option value="${esc(c.key)}">${esc(catLabel(c.key))}</option>`),
        ].join(''));
        catSel.value = known.has(chosen) || chosen === orphanCat ? chosen
          : known.has(FALLBACK_CATEGORY) ? FALLBACK_CATEGORY
            : (state.categories[0]?.key ?? '');
        catSel.dispatchEvent(new Event('change'));
        catSel.focus();
      }

      panel.querySelector('#cm-delete')?.addEventListener('click', async () => {
        closeModal({ force: true });
        await deleteContact(contact.id);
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
          window.yuvomi?.navigate?.(birthdayHref(linkedBirthday.birthday_id));
        });
      }

      let nameTouched = false;
      panel.querySelectorAll('#cm-first-name, #cm-last-name').forEach((input) => {
        input.addEventListener('input', () => { nameTouched = true; });
      });

      panel.querySelector('#cm-save').addEventListener('click', async () => {
        if (readOnly()) return;
        const saveBtn  = panel.querySelector('#cm-save');
        const firstName = panel.querySelector('#cm-first-name').value.trim();
        const lastName  = panel.querySelector('#cm-last-name').value.trim();
        // Struktur wird nur übertragen, wenn sie gespeichert war oder der Nutzer
        // sie angefasst hat; sonst bleibt der Anzeigename unverändert bestehen.
        const structured = !isEdit || hadStructure || nameTouched;
        // Zweitname, Titel und Suffix zeigt das Formular nicht; es schickt die
        // gespeicherten mit, denn der Server nimmt die fuenf Namensteile nur
        // zusammen (#2810) und ersetzt alle fuenf. Beim Anlegen gibt es keine.
        // Ohne gespeicherten Vor-/Nachnamen ist das Formular aus dem
        // Anzeigenamen vorbelegt, der einen Zweitnamen schon enthaelt: dann
        // ginge er doppelt mit, also bleibt er dort weg.
        const stored = /** @type {Record<string, string|null>|null} */ (contact);
        const keptParts = {
          middleName: hadStructure ? (stored?.middle_name ?? null) : null,
          namePrefix: stored?.name_prefix ?? null,
          nameSuffix: stored?.name_suffix ?? null,
        };
        // Derselbe Anzeigename, den der Server aus den Teilen ableitet.
        const name      = structured
          ? (composeDisplayName({ firstName, lastName, middleName: keptParts.middleName }) || '')
          : contact.name;
        const category = panel.querySelector('#cm-category').value;
        // Mehrwert-Gruppen einsammeln: leere Zeilen fallen weg, die erste Zeile
        // ist primär und spiegelt sich in die Legacy-Einzelspalte (phone/email).
        const collectMv = (kind) => [...panel.querySelectorAll(`[data-mv-group="${kind}"] [data-mv-row]`)]
          .map((row) => ({
            label: row.querySelector('[data-mv-label]').value.trim(),
            value: row.querySelector('[data-mv-value]').value.trim(),
          }))
          .filter((r) => r.value);
        const phoneEntries = collectMv('phone');
        const emailEntries = collectMv('email');
        const phone    = phoneEntries[0]?.value || null;
        const email    = emailEntries[0]?.value || null;
        const address  = panel.querySelector('#cm-address').value.trim() || null;
        // Ohne Jahr kommen Monat und Tag mit dem Platzhalterjahr (#2095).
        const birth    = birthdayField ? birthdayField.read() : { date: null, yearUnknown: false, complete: true };
        const birthday = birth.date;
        const notes    = panel.querySelector('#cm-notes').value.trim() || null;
        if (birth.yearUnknown && !birth.complete) {
          window.yuvomi?.showToast(t('birthdays.yearlessIncomplete'), 'warning');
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
          const body = { name, category, phone, email, address, notes };
          if (birthdayField) Object.assign(body, { birthday, birthday_year_unknown: !!birthday && birth.yearUnknown });
          // Replace-Set: das Formular hält alle Werte, Label-Pflicht des Servers
          // deckt 'other' als neutrales Default ab.
          body.phones = phoneEntries.map((r, i) => ({ label: r.label || 'other', value: r.value, isPrimary: i === 0 }));
          body.emails = emailEntries.map((r, i) => ({ label: r.label || 'other', value: r.value, isPrimary: i === 0 }));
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
            const res = await api.put(`/contacts/${contact.id}`, body);
            const idx = state.contacts.findIndex((c) => c.id === contact.id);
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
          if (newRow) state._md.select(savedId, { history: 'push' });
          else state._md?.refresh({ repaint: true });
          window.yuvomi?.showToast(mode === 'create' ? t('contacts.savedToast') : t('contacts.updatedToast'), 'success');
        } catch (err) {
          window.yuvomi?.showToast(err.data?.reason === 'email_in_use'
            ? t('common.emailInUse')
            : errorSentence(err), 'danger');
          saveBtn.disabled    = false;
          saveBtn.textContent = isEdit ? t('common.save') : t('common.add');
          // Den Kontakt gibt es nicht mehr (#1909): das Formular geht zu,
          // solange es das offene ist, und der Kontakt faellt aus der Liste.
          if (isEdit && isAlreadyDeleted(err, 'contacts_contact_not_found')) {
            closeModal({ force: true, context: dialog });
            dropGoneContacts([contact.id], owner);
          } else if (err?.data?.reason === 'contacts_selected_category_not_found') {
            await offerCurrentCategories(owner);
          }
        }
      });
    },
  };
}
