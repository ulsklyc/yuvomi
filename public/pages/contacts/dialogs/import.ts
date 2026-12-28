/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact, ParsedContact } from '../types.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { t } from '/i18n.js';
import { parseVCards } from '/utils/vcard.ts';
import { birthDateText } from '/utils/birth-date.ts';
import { showToast } from '/utils/toast-show.ts';
import { html, nothing } from 'lit-html';
import { fieldDefault } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { FALLBACK_CATEGORY, byName, catLabel, catSortIndex, dialogBody, readOnly, shownName } from '../common.ts';
import { mayOpenBirthdayImport, openBirthdayImport } from '../birthday-link.ts';
import { renderList } from '../views/list.ts';

/** Kontakte je Import-Anfrage (MAX_CONTACT_IMPORT in server/openapi/array-limits.js, #2906). */
const CONTACT_IMPORT_BATCH = 200;

/**
 * Hoechstens so viele Bytes JSON je Import-Anfrage. Das kleinste Body-Limit
 * ist 2 MiB (MAX_UPLOAD_MB=1 in server/utils/upload-limit.js); 200 Kontakte
 * mit langen Notizen waeren groesser und bekaemen alle 413 (#2906).
 */
export const CONTACT_IMPORT_BYTES = 1024 * 1024;

/** Ordnet einen rohen vCard-CATEGORIES-Wert einer bestehenden Kategorie zu (sonst null). */
function resolveVCardCategory(rawCategories: unknown): string | null {
  const lower = String(rawCategories || '').toLowerCase();
  if (!lower) return null;
  const matched = state.categories.find((c) =>
    lower.includes(c.key.toLowerCase()) || lower.includes(catLabel(c.key).toLowerCase()));
  return matched?.key || null;
}

/**
 * Namensvarianten eines Kontakts für den Dubletten-Abgleich (#535). Nötig, weil
 * Quellen unterschiedlich formatieren: ein bereits synchronisierter Kontakt kann
 * noch "Doe, John" heißen, während die frisch geparste vCard "John Doe" liefert.
 * Verglichen werden Anzeigename, seine Komma-Umkehrung und - wo Namensteile
 * vorliegen - beide Reihenfolgen.
 */
function nameVariants(c: Contact | ParsedContact): Set<string> {
  const norm = (s: unknown) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const out = new Set<string>();

  const display = norm(c.name);
  if (display) {
    out.add(display);
    const swapped = norm(display.replace(/^([^,]+),\s*(.+)$/, '$2 $1'));
    if (swapped) out.add(swapped);
  }

  const n = c as Record<string, unknown>;
  const first = norm(n.first_name ?? n.firstName);
  const last  = norm(n.last_name  ?? n.lastName);
  if (first || last) {
    out.add(norm(`${first} ${last}`));
    out.add(norm(`${last} ${first}`));
  }

  out.delete('');
  return out;
}

/** Prüft, ob bereits ein Kontakt mit diesem Namen existiert (Dedup-Hinweis, NOCASE). */
function contactExistsByName(contact: ParsedContact): boolean {
  const variants = nameVariants(contact);
  if (!variants.size) return false;
  return state.contacts.some((c) => [...nameVariants(c)].some((v) => variants.has(v)));
}

/** Eine Auswahl-Zeile im Import-Modal. Bereits vorhandene Namen sind vorab abgewählt + markiert. */
export function importSelectionRowMarkup(contact: ParsedContact, index: number): Markup {
  const exists = contactExistsByName(contact);
  const detail = contact.phone || contact.email || '';
  return html`
    <label class="vcard-import-row${exists ? ' vcard-import-row--exists' : ''}">
      <input type="checkbox" ${fieldDefault(String(index))} ?checked=${!exists}>
      <span class="vcard-import-row__name">${contact.name}</span>
      ${detail ? html`<span class="vcard-import-row__detail">${detail}</span>` : nothing}
      ${contact.birthday
        ? html`<span class="vcard-import-row__bday" title=${birthDateText(contact.birthday, contact.birthdayYearUnknown as number | boolean)}><i data-lucide="cake" aria-hidden="true"></i></span>`
        : nothing}
      ${exists ? html`<span class="vcard-import-row__badge">${t('contacts.importExistsBadge')}</span>` : nothing}
    </label>`;
}

/** Öffnet die Auswahl-Vorstufe: der Nutzer entscheidet, welche Kontakte angelegt werden. */
export function openImportSelectionModal(named: ParsedContact[], skipped: number): void {
  const skippedNote = skipped > 0
    ? html`<p class="vcard-import__skipped">${t('contacts.importSkippedNote', { count: skipped })}</p>`
    : nothing;

  openSharedModal({
    title: t('contacts.importTitle'),
    size: 'md',
    mount: dialogBody(html`
      <div class="vcard-import">
        <p class="vcard-import__intro">${t('contacts.importIntro')}</p>
        <div class="vcard-import__bar">
          <button type="button" class="vcard-import__toggle" id="vcard-import-toggle">${t('contacts.importDeselectAll')}</button>
          <span class="sr-only" role="status" aria-live="polite" id="vcard-import-status"></span>
        </div>
        <div class="vcard-import__list">${named.map(importSelectionRowMarkup)}</div>
        ${skippedNote}
        <p class="form-hint form-hint--danger vcard-import__reason" data-import-reason role="status" hidden></p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="vcard-import-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="button" id="vcard-import-submit">${t('contacts.importSubmit', { count: 0 })}</button>
        </div>
      </div>
    `),
    onSave(panel: HTMLElement) {
      const submitBtn = panel.querySelector<HTMLButtonElement>('#vcard-import-submit')!;
      const toggleBtn = panel.querySelector<HTMLButtonElement>('#vcard-import-toggle')!;
      const status    = panel.querySelector<HTMLElement>('#vcard-import-status');
      const boxes     = [...panel.querySelectorAll<HTMLInputElement>('.vcard-import__list input[type="checkbox"]')];
      const reasonEl  = panel.querySelector<HTMLElement>('[data-import-reason]')!;

      const selectedIndices = () => boxes.filter((b) => b.checked).map((b) => Number(b.value));

      const refresh = (announce = false) => {
        const n = selectedIndices().length;
        submitBtn.textContent = t('contacts.importSubmit', { count: n });
        // DER PRIMAERKNOPF IST NIE GESPERRT (R24, D4): ohne Wahl sagt er beim
        // Tippen, was fehlt (unten), statt grau dazustehen.
        if (n > 0) reasonEl.hidden = true;
        toggleBtn.textContent = boxes.every((b) => b.checked)
          ? t('contacts.importDeselectAll')
          : t('contacts.importSelectAll');
        if (announce && status) status.textContent = t('contacts.importSelectedStatus', { count: n });
      };
      boxes.forEach((b) => b.addEventListener('change', () => refresh(true)));
      refresh();

      toggleBtn.addEventListener('click', () => {
        const allChecked = boxes.every((b) => b.checked);
        boxes.forEach((b) => { b.checked = !allChecked; });
        refresh(true);
      });

      panel.querySelector('#vcard-import-cancel')!.addEventListener('click', () => closeModal());

      submitBtn.addEventListener('click', async () => {
        const chosen = selectedIndices().map((i) => named[i]);
        if (chosen.length === 0) {
          // Derselbe Satz wie im Geburtstags-Import (dieselbe Lage: Kontakte waehlen).
          reasonEl.textContent = t('birthdays.importNothingSelected');
          reasonEl.hidden = false;
          boxes[0]?.focus();
          return;
        }
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend des
        // Imports aufgegangen ist (#1997).
        const dialog = captureModalContext();
        submitBtn.disabled = true;
        toggleBtn.disabled = true;
        submitBtn.textContent = t('contacts.importImporting');
        await importParsedContacts(chosen);
        closeModal({ force: true, context: dialog });
      });
    },
  });
}

/**
 * Teilt die Kontakte in Happen zu hoechstens CONTACT_IMPORT_BATCH Eintraegen
 * und CONTACT_IMPORT_BYTES Bytes JSON. Ein einzelner Kontakt ist durch die
 * Feldgrenzen des Servers weit kleiner als die Byte-Grenze, bekommt aber zur
 * Not einen Happen fuer sich.
 */
interface ImportBatch { batch: ParsedContact[]; contacts: Record<string, unknown>[] }

function importBatches(list: ParsedContact[]): ImportBatch[] {
  const encoder = new TextEncoder();
  const batches: ImportBatch[] = [];
  let current: ImportBatch = { batch: [], contacts: [] };
  let bytes = 0;
  for (const entry of list) {
    // Der Parser spricht camelCase, die API `birthday_year_unknown` (#2095).
    const { birthdayYearUnknown, ...fields } = entry;
    const contact = { ...fields, birthday_year_unknown: !!fields.birthday && birthdayYearUnknown };
    // +1 fuer das Komma; der Rahmen {"contacts":[]} steckt in der Reserve.
    const size = encoder.encode(JSON.stringify(contact)).length + 1;
    if (current.batch.length && (current.batch.length >= CONTACT_IMPORT_BATCH || bytes + size > CONTACT_IMPORT_BYTES - 64)) {
      batches.push(current);
      current = { batch: [], contacts: [] };
      bytes = 0;
    }
    current.batch.push(entry);
    current.contacts.push(contact);
    bytes += size;
  }
  if (current.batch.length) batches.push(current);
  return batches;
}

/**
 * Legt die ausgewählten Kontakte an und meldet das Ergebnis als einen
 * zusammengesetzten Toast. Fehlgeschlagene Anlagen können per Toast-Aktion
 * gezielt erneut versucht werden; sonst führt die Aktion ins Geburtstagsmodul.
 */
export async function importParsedContacts(list: ParsedContact[]): Promise<void> {
  if (readOnly()) return;
  let imported = 0;
  let withBirthday = 0;
  let lastName: string | null = null;
  let lastError: unknown = null;
  const failedList: ParsedContact[] = [];
  // Eine Anfrage je Happen statt je Kontakt (#2906): einige hundert
  // Einzelanfragen liefen in das Limit von 300 pro Minute. Nacheinander, damit
  // ein grosser Import den Server nicht mit allen Happen zugleich belegt.
  for (const { batch, contacts } of importBatches(list)) {
    try {
      const res = await api.post('/contacts/import', { contacts });
      const data = res.data as { created: Contact[]; failed: { index: number; error: string }[] };
      for (const created of data.created) {
        state.contacts.push(created);
        imported++;
        if (created.birthday) withBirthday++;
        lastName = shownName(created);
      }
      for (const failure of data.failed) {
        failedList.push(batch[failure.index]);
        // Dieselbe Form wie eine Absage von POST /contacts: errorSentence()
        // nennt das Feld und seine Grenze ueber `reason` und `params` (#1909).
        lastError = Object.assign(new Error(failure.error), { status: 400, data: failure });
      }
    } catch (err) {
      failedList.push(...batch);
      lastError = err;
    }
  }
  // Ohne Neusortierung würden importierte Kontakte einfach ans Ende ihrer
  // Kategorie-Gruppe angehängt statt alphabetisch einsortiert (renderList()
  // verlässt sich auf bereits sortierte state.contacts, siehe Anlage/Edit oben).
  state.contacts.sort((a, b) =>
    catSortIndex(a.category) - catSortIndex(b.category) || byName(a, b)
  );
  renderList();
  showImportResult({ imported, withBirthday, failedList, lastName, lastError });
}

/**
 * Das Ergebnis eines vCard-Imports als EIN zusammengesetzter Toast.
 *
 * Eine eigene Funktion, weil ihr Aktions-Slot eine Rechtefrage traegt und
 * `importParsedContacts()` sich nicht messen laesst - sie rendert in den
 * Seitencontainer.
 */
interface ImportResult {
  imported: number;
  withBirthday: number;
  failedList: ParsedContact[];
  lastName: string | null;
  lastError: unknown;
}

export function showImportResult({ imported, withBirthday, failedList, lastName, lastError }: ImportResult): void {
  const failed = failedList.length;

  // Detail-Segmente im agreement-freien „phrase: n"-Muster (korrekt bei jeder Anzahl).
  const details: string[] = [];
  if (withBirthday > 0) details.push(t('contacts.importDetailBirthday', { count: withBirthday }));
  if (failed > 0)       details.push(t('contacts.importDetailFailed',   { count: failed }));

  // Nur ein Aktions-Slot: Fehler-Recovery (Retry der Fehlgeschlagenen) hat Vorrang
  // vor dem Geburtstags-Sprung. Der Sprung steht nur da, wo er ankommt - die
  // Zahl der Geburtstage in der Meldung bleibt auch ohne ihn stehen, sie ist
  // eine Auskunft ueber den Import.
  const action = failed > 0
    ? { label: t('contacts.importRetry'), onClick: () => importParsedContacts(failedList) }
    : (withBirthday > 0 && mayOpenBirthdayImport()
      ? { label: t('contacts.importOpenBirthdays'), onClick: openBirthdayImport }
      : null);

  let message: string;
  let type: 'danger' | 'success' | 'warning';
  if (imported === 0) {
    // Alles fehlgeschlagen: konkrete Ursache nennen (Recovery), Retry via Aktion.
    // Ein abgewiesenes Feld nennt der Server als `reason` (#1909), der Satz
    // dazu nennt das Feld und seine Grenze - nie der Text des Servers.
    message = t('contacts.importError', { error: errorSentence(lastError) });
    type = 'danger';
  } else if (imported === 1 && details.length === 0) {
    // Persönlicher Einzel-Import: Name statt Zähler (Prinzip „persönlich").
    message = t('contacts.importedToast', { name: lastName });
    type = 'success';
  } else {
    const base = imported === 1
      ? t('contacts.importedCountToastSingular', { count: imported })
      : t('contacts.importedCountToast', { count: imported });
    message = [base, ...details].join(' · ');
    type = failed > 0 ? 'warning' : 'success';
  }
  showToast(message, type, action ? 6000 : 3000, action);
}

/** Die gewaehlte vCard-Datei des Werkzeugmenues lesen und die Auswahl-Vorstufe zeigen. */
export async function onImportFile(e: Event): Promise<void> {
  if (readOnly()) return;
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  input.value = '';
  let text: string;
  try {
    text = await file.text();
  } catch {
    // Die Datei liess sich nicht lesen: der Satz des Browsers ist nicht
    // uebersetzt, also der allgemeine (#1909).
    showToast(t('contacts.importError', { error: t('common.errorGeneric') }), 'danger');
    return;
  }
  const parsed  = parseVCards(text, {
    resolveCategory: resolveVCardCategory,
    fallbackCategory: FALLBACK_CATEGORY,
  });
  const named   = (parsed as ParsedContact[]).filter((c) => c.name);
  const skipped = parsed.length - named.length;
  if (named.length === 0) { showToast(t('contacts.vcardNoName'), 'warning'); return; }
  openImportSelectionModal(named, skipped);
}
