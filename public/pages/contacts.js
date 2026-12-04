/**
 * Modul: Kontakte (Contacts)
 * Zweck: Kontaktliste mit Kategorie-Filter, Suche, CRUD, tel:/mailto:/maps-Links
 * Abhängigkeiten: /api.js, /router.js (window.yuvomi)
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, advancedSection, refocusAfterRender, captureModalContext, captureOpenContext, isModalContextCurrent, reportFieldErrors } from '/components/modal.js';
import { errorSentence, isAlreadyDeleted, loadErrorSentence } from '/utils/friendly-error.js';
import { openDetailView, leaveDetailTo, closeDetailView } from '/components/detail-view.js';
import { stagger, vibrate, wireScrollFade, scheduleUndoableDelete } from '/utils/ux.js';
import { t } from '/i18n.js';
import { esc, REQUIRED_MARK, externalHref } from '/utils/html.js';
import { initials } from '/utils/initials.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { pageToolsMenuHtml, pageToolsActionEl, popoverMenuHtml, installPopoverMenus } from '/utils/popover-menu.js';
import { parseVCards } from '/utils/vcard.js';
import { birthDateText, birthDateFieldHtml, wireBirthDateField } from '/utils/birth-date.js';
import { getReadableTextColor, AVATAR_FALLBACK_COLOR } from '/utils/color.js';
import { composeDisplayName, contactSortKey, splitDisplayName } from '/shared/contact-name.js';
import { CONTACT_PHONE_MAX_LENGTH } from '/shared/contact-limits.js';
import { getPhoneFormatter, createAsYouType, countryFromRegion } from '/utils/phone.js';
import { emptyStateHTML, searchEmptyHTML } from '/utils/empty-state.js';
import { splitViewDetailHtml, mountMasterDetail, setSelectionBulk } from '/utils/master-detail.js';
import { redrawList, collapseRow } from '/utils/list-motion.js';
import '/components/category-manager.js';
import { findPageFab } from '/utils/fab.js';
import { filterButtonHtml, syncFilterButton, openFilterSheet, filterChipHtml } from '/utils/filter-sheet.js';
import { isNavModuleReadOnly } from '/permissions.js';
import { mayWritePath, pathAccess } from '/utils/module-access.js';

// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

// Kategorien sind seit #357 benutzer-verwaltbar und werden aus
// /contacts/categories in state.categories geladen. Bestands-Kategorien tragen
// label_key (i18n) + icon; benutzerdefinierte tragen name + Default-Icon 'tag'.
// Der stabile key bleibt der Bezug auf die Kategorie; ihr Ton steht seit
// Migration 152 in der Kategorie selbst (siehe catTintStyle unten).
const FALLBACK_CATEGORY = 'misc';
/** Kontakte je Sammel-Loeschen (MAX_CONTACT_DELETE in server/openapi/array-limits.js, #2981). */
const CONTACT_DELETE_BATCH = 500;
/** Kontakte je Import-Anfrage (MAX_CONTACT_IMPORT in server/openapi/array-limits.js, #2906). */
const CONTACT_IMPORT_BATCH = 200;
/**
 * Hoechstens so viele Bytes JSON je Import-Anfrage. Das kleinste Body-Limit
 * ist 2 MiB (MAX_UPLOAD_MB=1 in server/utils/upload-limit.js); 200 Kontakte
 * mit langen Notizen waeren groesser und bekaemen alle 413 (#2906).
 */
const CONTACT_IMPORT_BYTES = 1024 * 1024;

function catByKey(key) {
  return state.categories.find((c) => c.key === key) || null;
}

// Label auflösen: Seed → i18n via label_key, Custom → name; unbekannt → key.
function catLabel(key) {
  const c = catByKey(key);
  if (!c) return key;
  return c.label_key ? t(c.label_key) : (c.name || c.key);
}

// Sortier-Index einer Kategorie (folgt sort_order); Unbekannte ans Ende.
function catSortIndex(key) {
  const i = state.categories.findIndex((c) => c.key === key);
  return i === -1 ? Number.MAX_SAFE_INTEGER : i;
}

// Namens-Sortierung wie der Server: Nachname zuerst, sonst der Anzeigename (#535).
function byName(a, b) {
  return contactSortKey(a).localeCompare(contactSortKey(b));
}

// Liefert das Lucide-Placeholder-Markup für eine Kategorie; aria-hidden, da stets
// von einem Text-Label begleitet. lucide.createIcons() ersetzt den Platzhalter.
function categoryIcon(key, sizeClass = 'icon-md') {
  const name = catByKey(key)?.icon || 'tag';
  return `<i data-lucide="${esc(name)}" class="contact-cat-icon ${sizeClass}" aria-hidden="true"></i>`;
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
function catTintStyle(key) {
  const color = catByKey(key)?.color;
  return color
    ? ` style="--cat:${esc(color)};--cat-ink:var(--color-ink-on-vivid)"`
    : '';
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
function contactAvatar(c) {
  // DIE PERSON, NICHT IHRE KATEGORIE (R19, Critique 2026-10-16): hier stand
  // das Kategoriezeichen, und eine Liste aus zwoelf Arzt- und Familien-Glyphen
  // sagte, in welcher Schublade jemand liegt, nicht wer es ist. Wie in Apples
  // Kontakten traegt jede Scheibe die Initialen, ruhig auf neutraler Flaeche;
  // die Kategorie steht als Filter darueber und im Detail.
  // Prioritaet: 1. Haushaltsmitglied-Avatar, 2. Eigenes Foto, 3. Initialen.
  if (c.family_user_id) {
    const color = c.family_avatar_color || AVATAR_FALLBACK_COLOR;
    const name  = c.family_display_name || c.name;
    const inner = c.family_avatar_data
      ? `<img src="${esc(c.family_avatar_data)}" alt="" loading="lazy">`
      : esc(initials(name, '?'));
    return `<span class="contact-item__icon contact-item__icon--member"
      style="background-color:${esc(color)};color:${getReadableTextColor(color)}"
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
  if (c.has_photo) {
    return `<span class="contact-item__icon contact-item__icon--photo"
      aria-hidden="true"><img src="/api/v1/contacts/${c.id}/photo" alt="" loading="lazy"></span>`;
  }
  return `<span class="contact-item__icon contact-item__icon--initials" aria-hidden="true">${esc(initials(c.name, '?'))}</span>`;
}

// --------------------------------------------------------
// Nur-lesen (#467, #1265 P1)
// --------------------------------------------------------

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
function readOnly() {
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
function emailsLockedFor(contact) {
  if (!contact?.family_user_id) return false;
  if (state.user?.role === 'admin') return false;
  return Number(state.user?.id) !== Number(contact.family_user_id);
}

/**
 * Die Kopf-Aktionen der Seite - als eigene Funktion, damit sich messen laesst,
 * WAS bei `contacts: read` uebrig bleibt.
 *
 * DREI VON VIER SCHREIBEN NUR, UND KEINE DAVON HING AN EINER CSS-REGEL. Der
 * Kategorie-Verwalter legt an und loescht, der Auswahlmodus hat als einzige
 * Aktion „Loeschen" (seine Pille zeigt sonst nur „Alle auswaehlen"), und der
 * Import legt Kontakte an. Die Primaeraktion steht hier NICHT: sie ist der FAB
 * (#fab-new-contact), den die Shell am Zeigergeraet in diesen Slot dockt
 * (Re-Critique 2026-09-27, D3), und `html[data-module-readonly]` blendet ihn
 * aus (layout.css).
 *
 * DIE DREI STEHEN IM EINEN WERKZEUGMENUE (Kopfregel mobil, DESIGN.md,
 * 2026-09-26). Als Kategorien-Icon, „Auswaehlen" (130px) und „Import" (103px)
 * fuellten sie mobil eine eigene Kopfzeile (A5 P2-4); im Menue tragen sie Icon
 * UND Text. Bei `contacts: read` bliebe das Menue leer - dann gibt es gar
 * keinen Knopf, nicht einen, der ins Leere oeffnet.
 *
 * Der AUSSTIEG aus dem Auswahlmodus bleibt sichtbar: „Abbrechen" steht,
 * solange ausgewaehlt wird, im Kopf (wie in den Dokumenten und in Apples
 * Fotos) - ein Modus, den man nur ueber ein Menue verlassen kann, waere eine
 * Falle. Die Datei-Auswahl des Imports bleibt ein verstecktes `<input>`; der
 * Menue-Eintrag loest es aus.
 */
function toolbarActionsHtml() {
  return `${readOnly() ? '' : `
          <button type="button" class="btn btn--secondary" id="contacts-select-cancel" hidden>${esc(t('common.cancel'))}</button>
          ${pageToolsMenuHtml({
            id: 'contacts-tools-menu',
            label: t('common.moreActions'),
            items: [
              { action: 'select-mode', label: t('contacts.selectButton'), icon: 'list-checks' },
              { action: 'import-vcard', label: t('contacts.importTooltip'), icon: 'upload' },
              { separator: true },
              { action: 'manage-categories', label: t('contacts.manageCategories'), icon: 'tags' },
            ],
          })}
          <input type="file" id="contacts-import-input" accept=".vcf,text/vcard" hidden>`}`;
}

// --------------------------------------------------------
// State
// --------------------------------------------------------

let state = {
  contacts:       [],
  categories:     [],
  // Die waehlbaren Kategorie-Toene, wie der Server sie ausliefert.
  categoryColors: [],
  activeCategory: null,
  searchQuery:    '',
  selectMode:     false,
  selected:       new Set(),
  // Default-Land (ISO-3166-Alpha-2) für die Telefon-Anzeige/-Hilfe. Aus der
  // haushaltweiten Region abgeleitet; null → libphonenumber-js nutzt nur
  // explizite Ländervorwahlen (führendes +). Rein Anzeige, nie Speicher-Logik.
  defaultCountry: null,
  // Wer die Seite bedient - fuer die Frage, wer die E-Mail-Adressen eines
  // verknuepften Kontakts aendern darf (siehe emailsLockedFor()).
  user:           null,
};
let _container = null;
let contactsSearch = null;
// Liste + Detail (utils/master-detail.js). Ab der Schwelle steht der Kontakt
// der ausgewaehlten Zeile rechts neben der Liste, wie in Apples Kontakten;
// darunter oeffnet die Zeile ihre Leseansicht wie bisher. `null`, solange die
// Seite nicht steht - jede Stelle fragt deshalb mit `md?.`.
let md = null;

// --------------------------------------------------------
// Entry Point
// --------------------------------------------------------

/**
 * EIN BENANNTES ZIEL SCHLAEGT EINEN ALTEN FILTER - dieselbe Regel wie in den
 * Rezepten (#936). `state` ueberlebt den Seitenwechsel: wer vorhin nach
 * "Weber" gesucht oder auf "Aerzte" gefiltert hat und jetzt aus der globalen
 * Suche per `?open=<id>` kommt, saehe links eine Liste ohne den Kontakt
 * (oder "keine Treffer") und rechts dessen Detail ohne Zeile - und der
 * naechste Listenaufbau raeumte die Auswahl samt Adresse ab. Der alte Filter
 * ist kein Zusammenhang, den jemand fuer diesen Sprung gewaehlt hat.
 *
 * Bedingungslos und VOR dem Bau des Suchfelds, wie in den Rezepten: ob der
 * Kontakt den Filter besteht, steht erst nach dem Laden fest, und bis dahin
 * zeigte das Feld einen Begriff, nach dem die Liste gleich nicht mehr
 * filtert. Die Adresse selbst loest weiter nur der Baustein ein.
 */
function dropFiltersForDeepLink() {
  if (!new URLSearchParams(location.search).has('open')) return;
  state.searchQuery = '';
  state.activeCategory = null;
}

export async function render(container, { user, signal } = {}) {
  _container = container;
  state.user = user ?? null;
  md = null;
  dropFiltersForDeepLink();
  container.replaceChildren();
  // LISTE + DETAIL (Breitenregel, DESIGN.md): die Seite bleibt im Lesemass,
  // bis die Modulflaeche die Schwelle erreicht; dann steht rechts der Kontakt.
  // Der bisherige Scrollport ist die linke Spalte und behaelt seine Klassen -
  // `.split-view` nimmt seinen Platz in der Flex-Spalte ein, damit beide
  // Spalten fuer sich scrollen.
  container.insertAdjacentHTML('beforeend', `
    <div class="contacts-page app-page app-page--reading app-page--list-detail page-measure--narrow" data-composition="reading">
      <div class="page-toolbar page-toolbar--wrap page-toolbar--narrow page-toolbar--title-tools contacts-toolbar">
        <h1 class="page-toolbar__title">${t('contacts.title')}</h1>
        ${renderPageSearch({ id: 'contacts-search', label: t('contacts.searchPlaceholder'), placeholder: t('contacts.searchPlaceholder'), value: state.searchQuery, clearLabel: t('common.searchClear'), className: 'contacts-toolbar__search page-toolbar__center' })}
        <div class="page-toolbar__actions">${toolbarActionsHtml()}</div>
      </div>
      <div id="contacts-status" class="sr-only" role="status" aria-live="polite"></div>
      <div class="split-view contacts-split">
        <div id="contacts-list" class="contacts-list page-scrollport split-view__list" data-scroll-port="contacts" aria-busy="true">
          <div class="contacts-filters page-chip-row" id="contacts-filters" role="group" aria-label="${t('contacts.categoryLabel')}" data-pending></div>
          <div id="contacts-rows" class="contacts-rows">${renderSkeletonList({ rows: 6, lines: 2 })}</div>
        </div>
        ${splitViewDetailHtml({
          id: 'contacts',
          label: t('contacts.detailPaneLabel'),
          empty: { icon: 'contact-round', title: t('contacts.pickOne'), hint: t('contacts.pickOneHint') },
        })}
      </div>
      <button class="page-fab" id="fab-new-contact" aria-label="${t('contacts.newContactLabel')}" data-dock-label="${t('newLabel.contacts')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>
    </div>
  `);

  if (window.lucide) lucide.createIcons({ el: container });

  // Listen-Interaktionen EINMALIG delegieren (der #contacts-list-Container bleibt
  // über alle renderList()-Aufrufe hinweg bestehen; nur seine Kinder werden ersetzt).
  const listEl = _container.querySelector('#contacts-list');
  listEl.addEventListener('click', async (e) => {
    // EIN RIEGEL VOR DEN SCHREIB-ZWEIGEN. Das Markup nimmt die Affordanz, das
    // hier nimmt auch dem uebrig gebliebenen Knoten die Wirkung - ein Menue aus
    // einem aelteren Render findet denselben Riegel.
    if (readOnly() && e.target.closest('[data-action="delete"], [data-action="empty-cta"]')) return;

    const menuItem = e.target.closest('.popover-menu__item[data-action^="contact-"]');
    if (menuItem) { runContactMenuAction(menuItem.dataset.action, contactById(menuItem.dataset.id)); return; }

    const del = e.target.closest('[data-action="delete"]');
    if (del) { await deleteContact(parseInt(del.dataset.id, 10)); return; }
    if (e.target.closest('[data-action="empty-cta"]')) {
      document.querySelector('.page-fab')?.click();
      return;
    }
    if (e.target.closest('[data-action="reset-filters"]')) {
      contactsSearch?.clear();
      state.searchQuery    = '';
      state.activeCategory = null;
      _container.querySelectorAll('.contact-filter-chip').forEach((chip) => {
        const on = chip.dataset.cat === '';
        chip.classList.toggle('filter-chip--active', on);
        chip.classList.toggle('contact-filter-chip--active', on);
        chip.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      renderList();
      return;
    }
    // Ein Weg fuer beide Formen: in der Spalte waehlt der Klick aus, darunter
    // oeffnet er die Leseansicht (openNarrow unten).
    const open = e.target.closest('[data-open]');
    if (open) {
      if (md) md.open(open.dataset.open, open);
      else openContactById(open.dataset.open);
    }
  });
  // Positionierung, aria-expanded, Fokus und Pfeiltasten der Zeilenmenues
  // kommen aus installPopoverMenus(_container) weiter unten (Kanon-Baustein).

  // Auswahl-Modus: ein Tipp auf die Zeile waehlt oder waehlt ab - immer ueber
  // ihren Kreis, damit Zeile und Knopf nicht zweimal umschalten.
  listEl.addEventListener('click', (e) => {
    const row = e.target.closest('.contact-item--select');
    if (row) toggleContactSelection(row.querySelector('[data-select]'));
  });

  const [res, catRes, metaRes, prefsRes] = await Promise.all([
    api.get('/contacts'),
    api.get('/contacts/categories'),
    // Die waehlbaren Kategorie-Toene kommen vom Server, damit Auswahl und
    // Annahme dieselbe Liste sind (Begruendung am Endpoint).
    api.get('/contacts/meta').catch(() => null),
    // Region → Default-Land für die Telefon-Anzeige. Fehlschlag ist unkritisch:
    // ohne Default-Land werden nur +-Vorwahl-Nummern formatiert, Rest bleibt roh.
    api.get('/preferences').catch(() => null),
  ]);
  state.defaultCountry = countryFromRegion(prefsRes?.data?.region);
  state.categories = catRes.data ?? [];
  state.categoryColors = metaRes?.data?.categoryColors ?? [];
  // Der Server sortiert mit SQLite-NOCASE (ASCII-only); nach jeder lokalen
  // Änderung sortiert die Seite dagegen mit localeCompare. Damit die Reihenfolge
  // nicht zwischen Reload und Bearbeiten springt (Umlaut-Nachnamen), gilt hier
  // durchgehend die Locale-Sortierung (#535).
  state.contacts   = [...res.data].sort((a, b) =>
    catSortIndex(a.category) - catSortIndex(b.category) || byName(a, b)
  );
  renderCategoryFilters();
  renderList({ animate: true });

  // Liste + Detail einhaengen, sobald die Zeilen stehen: ein `?open=` in der
  // Adresse (Deep-Link, Zurueck-Taste) findet seine Zeile nur dann. Eine
  // Seite, die waehrend der Abrufe schon verlassen wurde, haengt nichts mehr an.
  //
  // Deep-Link `?open=<id>` (globale Suche): EIN Parameter fuer beide Regime
  // und fuer alle Liste-+-Detail-Seiten (Standard des Bausteins). In der
  // Spalte waehlt er den Kontakt aus, darunter oeffnet er die Leseansicht
  // (`deepLinkNarrow`) - aus der Suche kommend will man den Treffer zuerst
  // sehen, nicht bearbeiten, derselbe Grund wie beim Antippen in der Liste.
  if (!signal?.aborted) {
    md = mountMasterDetail({
      root: _container.querySelector('.contacts-split'),
      signal,
      deepLinkNarrow: true,
      renderDetail: (id, body) => {
        const contact = contactById(id);
        if (!contact) return false;
        openContactDetail(contact, { inPane: body });
        return undefined;
      },
      openNarrow: (id) => openContactById(id),
      // Enter auf der schon gewaehlten Zeile: bearbeiten, wie „Bearbeiten" im
      // Kopf der Spalte. Ohne Schreibrecht gibt es das nicht - dann geht der
      // Fokus ins Detail, der Standard des Bausteins.
      onEnter: (id) => {
        const contact = contactById(id);
        if (contact && !readOnly()) openContactModal({ mode: 'edit', contact });
        else _container?.querySelector('#contacts-detail')?.focus();
      },
    });
  }

  // Werkzeugmenue: die Eintraege laufen ueber data-action (popover-menu.js
  // schliesst das Panel in der Capture-Phase, bevor ein Dialog aufgeht).
  installPopoverMenus(_container);
  const toolbar = _container.querySelector('.contacts-toolbar');
  toolbar.addEventListener('click', (e) => {
    const item = pageToolsActionEl(e.target);
    if (!item || item.disabled || readOnly()) return;
    const action = item.dataset.action;
    if (action === 'manage-categories') openContactCategoryManager();
    else if (action === 'select-mode') enterSelectMode();
    // Der Klick auf den Eintrag ist die Nutzergeste, die der Datei-Dialog braucht.
    else if (action === 'import-vcard') _container.querySelector('#contacts-import-input')?.click();
  });

  // Suche
  contactsSearch = wirePageSearch(_container, {
    id: 'contacts-search',
    onQuery: (value) => {
      state.searchQuery = value.trim();
      renderList();
    },
  });

  // Kategorie-Filter: Rand-Fade-Affordanz für die scrollende Chipzeile
  // (geteilte has-fade-*-Konvention, Audit F-06 — Scrollbalken ist versteckt).
  wireScrollFade(_container.querySelector('#contacts-filters'));
  wireWheelToRow(_container.querySelector('#contacts-filters'));
  _container.querySelector('#contacts-filters').addEventListener('click', (e) => {
    if (e.target.closest('#contacts-category-filter')) { openContactCategoryFilter(); return; }
    const chip = e.target.closest('[data-cat]');
    if (!chip) return;
    _container.querySelectorAll('.contact-filter-chip').forEach((c) => {
      const on = c === chip;
      c.classList.toggle('filter-chip--active', on);
      c.classList.toggle('contact-filter-chip--active', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    state.activeCategory = chip.dataset.cat || null;
    renderList();
  });

  // Neu
  // Den Anlegeweg blendet CSS aus (html[data-module-readonly]); der Handler
  // bleibt trotzdem gesperrt - ausgeblendet ist nicht unerreichbar.
  const addHandler = () => { if (!readOnly()) openContactModal({ mode: 'create' }); };
  findPageFab('fab-new-contact').addEventListener('click', addHandler);

  // Auswahl-Modus (opt-in): Einstieg im Werkzeugmenue, Ausstieg per
  // „Abbrechen" im Kopf oder Escape; die Aktionen stehen in der Pille.
  _container.querySelector('#contacts-select-cancel')?.addEventListener('click', () => exitSelectMode());

  // vCard-Import: parsen, dann eine Auswahl-Vorstufe zeigen (nichts wird
  // ungefragt angelegt). Die eigentliche Anlage passiert in openImportSelectionModal.
  _container.querySelector('#contacts-import-input')?.addEventListener('change', async (e) => {
    if (readOnly()) return;
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    let text;
    try {
      text = await file.text();
    } catch {
      // Die Datei liess sich nicht lesen: der Satz des Browsers ist nicht
      // uebersetzt, also der allgemeine (#1909).
      window.yuvomi?.showToast(t('contacts.importError', { error: t('common.errorGeneric') }), 'danger');
      return;
    }
    const parsed  = parseVCards(text, {
      resolveCategory: resolveVCardCategory,
      fallbackCategory: FALLBACK_CATEGORY,
    });
    const named   = parsed.filter((c) => c.name);
    const skipped = parsed.length - named.length;
    if (named.length === 0) { window.yuvomi?.showToast(t('contacts.vcardNoName'), 'warning'); return; }
    openImportSelectionModal(named, skipped);
  });

  // Tastatur-Shortcuts (Power-User): „/" fokussiert die Suche, Escape verlaesst
  // die Auswahl. „n" legt NICHT hier an: das tut der Kurzbefehl der Shell ueber
  // den FAB (triggerPageFab, router.js), der Nur-lesen schon abfaengt - ein
  // zweiter Handler hier oeffnete den Dialog ein zweites Mal.
  // document-Level, weil sie auch ohne Fokus in der Liste greifen sollen. Der
  // Router bietet keinen Page-Teardown — daher meldet sich der Listener selbst ab,
  // sobald sein Seiten-Container (Closure) aus dem DOM entfernt wurde.
  const pageRoot = container;
  const onKey = (e) => {
    if (!pageRoot.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.getElementById('shared-modal-overlay')) return; // Modal offen
    if (state.selectMode && e.key === 'Escape') { exitSelectMode(); return; }
    const el = e.target;
    const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
      || el.tagName === 'SELECT' || el.isContentEditable);
    if (typing) return;
    if (e.key === '/') {
      e.preventDefault();
      pageRoot.querySelector('#contacts-search')?.focus();
    }
  };
  document.addEventListener('keydown', onKey);
}

// --------------------------------------------------------
// Kategorie-Filterleiste (aus state.categories aufgebaut) + Verwaltung (#357)
// --------------------------------------------------------

/**
 * Die Kategorien, die einen Chip bekommen: nur BELEGTE (R10 L8, A5 P2-6).
 * Zehn Chips fuer drei belegte Kategorien liessen am Desktop 65 % der Reihe
 * hinter einem Querscroller verschwinden, den eine Maus nicht bedienen kann -
 * und ein Chip, der eine leere Liste liefert, ist eine Sackgasse. Die aktive
 * Kategorie bleibt stehen, auch wenn sie leer geworden ist: sonst gaebe es
 * keinen Weg zurueck aus dem Filter. Mit hoechstens einer belegten Kategorie
 * gibt es nichts zu filtern - die Reihe bleibt leer (CSS blendet sie aus).
 */
function filterCategoryKeys() {
  const used = new Set(state.contacts.map((c) => c.category));
  const keys = state.categories.map((c) => c.key).filter((k) => used.has(k) || k === state.activeCategory);
  return keys.length < 2 && !state.activeCategory ? [] : keys;
}

/**
 * PASST DIE REIHE NICHT, STEHT EIN FILTERKNOPF (R24, Critique G5 Kontakte-P3-2).
 * Die Chipreihe lief am Desktop in der 424px-Spalte aus dem Bild
 * („Dienstleistungen" nur per Querscroll), am Telefon schon ab „Familie".
 * Solange alle Chips in die Reihe passen und es hoechstens vier Kategorien
 * sind, bleibt sie die schnelle Facette im Scrollport (Kopfregel „wenige
 * Facetten"); sonst steht an ihrer Stelle EIN Filterknopf mit Zaehler, die
 * Kategorien als Chips im Blatt bzw. am Desktop als Popover - derselbe
 * Baustein wie die Aufteilung. Gemessen wird die Reihe selbst: schneidet sie,
 * merkt sie sich ihre Breite und versucht die Chips erst wieder, wenn sie
 * breiter geworden ist.
 */
const CONTACT_CHIP_MAX = 4;
let _chipOverflowWidth = null;
let _chipRowObserver = null;
let _chipRowObserved = null;

function watchChipRow(bar) {
  if (typeof ResizeObserver !== 'function' || _chipRowObserved === bar) return;
  _chipRowObserver?.disconnect();
  _chipOverflowWidth = null;
  _chipRowObserved = bar;
  _chipRowObserver = new ResizeObserver(() => {
    if (!bar.isConnected) { _chipRowObserver?.disconnect(); _chipRowObserver = null; _chipRowObserved = null; return; }
    const width = bar.clientWidth;
    if (_chipOverflowWidth != null && width > _chipOverflowWidth) { _chipOverflowWidth = null; renderCategoryFilters(); }
    else if (_chipOverflowWidth == null && bar.querySelector('[data-cat]') && bar.scrollWidth > width + 1) renderCategoryFilters();
  });
  _chipRowObserver.observe(bar);
}

function openContactCategoryFilter() {
  const keys = filterCategoryKeys();
  const active = state.activeCategory || '';
  const chips = [
    filterChipHtml({ filter: 'contacts-category', value: '', label: t('contacts.filterAll'), active: !active }),
    ...state.categories.filter((c) => keys.includes(c.key))
      .map((c) => filterChipHtml({ filter: 'contacts-category', value: c.key, label: catLabel(c.key), active: c.key === active })),
  ].join('');
  const panel = openFilterSheet({
    groups: [{ heading: t('contacts.categoryLabel'), html: `<div class="filter-panel__chips" role="group" aria-label="${esc(t('contacts.categoryLabel'))}">${chips}</div>` }],
    anchor: () => _container?.querySelector('#contacts-category-filter'),
    onReset: () => { state.activeCategory = null; renderList(); },
  });
  panel?.addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip[data-filter="contacts-category"]');
    if (!chip) return;
    panel.querySelectorAll('.filter-chip[data-filter="contacts-category"]').forEach((el) => {
      const on = el === chip;
      el.classList.toggle('filter-chip--active', on);
      el.setAttribute('aria-pressed', String(on));
    });
    state.activeCategory = chip.dataset.value || null;
    renderList();
  });
}

function renderCategoryFilters() {
  const bar = _container?.querySelector('#contacts-filters');
  if (!bar) return;
  // Die Reihe haelt ihren Platz, bis die Daten da sind (contacts.css, R23):
  // gerufen wird hier erst mit ihnen.
  bar.removeAttribute('data-pending');
  const active = state.activeCategory;
  const keys = filterCategoryKeys();
  watchChipRow(bar);
  const asButton = keys.length > CONTACT_CHIP_MAX || _chipOverflowWidth != null;
  bar.classList.toggle('contacts-filters--button', asButton);
  // Nur neu bauen, wenn sich die Menge der Chips geaendert hat: renderList()
  // ruft hier bei jedem Tastendruck der Suche, und ein Neubau naehme einem
  // gerade fokussierten Chip den Fokus.
  const signature = `${asButton ? 'button:' : ''}${keys.join(',')}`;
  if (asButton) {
    const button = bar.querySelector('#contacts-category-filter');
    if (bar.dataset.chips === signature && button) { syncFilterButton(button, active ? 1 : 0); return; }
    bar.dataset.chips = signature;
    bar.replaceChildren();
    bar.insertAdjacentHTML('beforeend', filterButtonHtml({ id: 'contacts-category-filter', count: active ? 1 : 0, showLabel: true }));
    if (window.lucide) lucide.createIcons({ el: bar });
    return;
  }
  const chips = () => bar.querySelectorAll('[data-cat]');
  if (bar.dataset.chips === signature && (chips().length > 0) === (keys.length > 0)) {
    for (const chip of chips()) {
      const on = (chip.dataset.cat || null) === (active || null);
      chip.classList.toggle('filter-chip--active', on);
      chip.classList.toggle('contact-filter-chip--active', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    return;
  }
  bar.dataset.chips = signature;
  // Stand der Fokus auf einem Chip, bekommt ihn derselbe Chip im Neubau.
  const focusedCat = bar.contains(document.activeElement) ? document.activeElement?.dataset?.cat : undefined;
  if (!keys.length) { bar.replaceChildren(); return; }
  const allChip = `<button class="filter-chip filter-chip--sm contact-filter-chip${active ? '' : ' filter-chip--active contact-filter-chip--active'}" data-cat="" aria-pressed="${active ? 'false' : 'true'}">${esc(t('contacts.filterAll'))}</button>`;
  const catChips = state.categories.filter((c) => keys.includes(c.key)).map((c) => {
    const on = active === c.key;
    return `<button class="filter-chip filter-chip--sm contact-filter-chip${on ? ' filter-chip--active contact-filter-chip--active' : ''}" data-cat="${esc(c.key)}" aria-pressed="${on ? 'true' : 'false'}">${categoryIcon(c.key)} ${esc(catLabel(c.key))}</button>`;
  }).join('');
  bar.replaceChildren();
  bar.insertAdjacentHTML('beforeend', allChip + catChips);
  if (window.lucide) lucide.createIcons({ el: bar });
  // Schneidet die Reihe, wird sie zum Knopf (siehe oben). Ohne Layout (Sonden,
  // verborgene Spalte) ist clientWidth 0 - dann bleibt es bei den Chips.
  if (bar.clientWidth > 0 && bar.scrollWidth > bar.clientWidth + 1) {
    _chipOverflowWidth = bar.clientWidth;
    renderCategoryFilters();
    return;
  }
  if (focusedCat !== undefined) bar.querySelector(`[data-cat="${CSS.escape(focusedCat)}"]`)?.focus();
}

function openContactCategoryManager() {
  // Die Auffrischung haengt am Ereignis, nicht am Schliessen: beim Loeschen
  // raeumt `confirmOverModal` das Modal darunter ab, bevor `api.delete` laeuft
  // (siehe `_notifyChanged` in components/category-manager.js).
  const onChanged = async () => {
    try {
      const res = await api.get('/contacts/categories');
      state.categories = res.data ?? [];
      // Der aktive Filter kann auf die eben geloeschte Kategorie zeigen -
      // loeschbar ist genau die UNBENUTZTE, also gerade die, nach der jemand
      // gefiltert haben kann. `renderCategoryFilters` faende dann keinen Chip
      // zum Hervorheben (auch „Alle" nicht, denn `activeCategory` ist gesetzt),
      // waehrend `filterContacts` weiter jeden Kontakt wegfiltert: eine leere
      // Seite, der man nicht ansieht, warum sie leer ist.
      if (state.activeCategory && !state.categories.some((c) => c.key === state.activeCategory)) {
        state.activeCategory = null;
      }
      renderCategoryFilters();
      renderList();
    } catch (err) {
      // NICHT „meldet der Manager selbst": der quittiert nur seine eigene
      // Mutation, und `_notifyChanged()` kommt erst nach deren Erfolg. Was hier
      // ankommt, ist immer ein Fehler DIESER Auffrischung - und der erklaert als
      // einziger, warum die Seite den alten Stand behaelt.
      console.error('[Contacts] Auffrischen nach Kategorie-Aenderung fehlgeschlagen:', err);
      // Ein Ladefehler: sein Satz, nie der Text des Servers (#1909).
      window.yuvomi?.showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    }
  };
  openSharedModal({
    title: t('contacts.manageCategories'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    size: 'lg',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/contacts/categories',
        groups: [{ key: '', addLabelKey: 'contacts.addCategory' }],
        labelResolver: (item) => (item.label_key ? t(item.label_key) : (item.name || item.key)),
        titleKey: 'contacts.manageCategories',
        hintKey: 'category.manageHint',
        deleteDetailKey: 'category.deleteConfirmDetail',
        colors: state.categoryColors,
        // Schon geloescht ist ein Erfolg (#1909).
        alreadyDeletedReason: 'contacts_category_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}

// --------------------------------------------------------
// Liste rendern
// --------------------------------------------------------

/** Kontakt zu einer ID aus Adresse oder Markup (dort ist sie ein String). */
function contactById(id) {
  const n = parseInt(id, 10);
  return state.contacts.find((c) => c.id === n) ?? null;
}

/** Der bisherige Weg unter der Schwelle: die Leseansicht als Sheet/Modal. */
function openContactById(id) {
  const c = contactById(id);
  if (c) openContactDetail(c);
}

function filterContacts() {
  let list = state.contacts;

  if (state.activeCategory) {
    list = list.filter((c) => c.category === state.activeCategory);
  }

  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    list = list.filter((c) =>
      c.name.toLowerCase().includes(q) ||
      (c.phone  && c.phone.toLowerCase().includes(q)) ||
      (c.email  && c.email.toLowerCase().includes(q))
    );
  }

  return list;
}

/**
 * Die zwei Leerzustaende der Liste - als eigene Funktion, weil ihre Aktion eine
 * Rechtefrage traegt und `renderList()` sich nicht messen laesst (sie schreibt
 * in den Seitencontainer).
 *
 * „Keine Treffer" (Suche/Filter aktiv) und „Noch keine Kontakte" (null
 * Kontakte) sind zwei Botschaften mit zwei Aktionen. „Zuruecksetzen" bleibt bei
 * `contacts: read` stehen - das ist ein Filter, kein Schreibweg. Der
 * Anlegen-CTA geht: er klickt den FAB, und `.click()` erreicht auch ein
 * Element, das CSS auf `display: none` gesetzt hat.
 *
 * MIT IHM GEHEN BESCHREIBUNG UND HINWEIS (#1348). Beide laden zum Anlegen ein
 * („Neue Kontakte über den + Button hinzufügen", „Lege wichtige Kontakte an")
 * - bei `read` gibt es den Knopf nicht, und der Satz schickte die Person zu
 * einer Handlung, die ihr fehlt. Der Titel bleibt: „Noch keine Kontakte" ist
 * die Auskunft ueber den Zustand (Regel fuer alle Pakete aus #1265).
 */
function contactsEmptyStateHtml(filtered) {
  // Der EINE Leerzustand einer leeren Suche (R19): Begriff und Kategorie als
  // Chips, „Suche zuruecksetzen" hebt beide auf (reset-filters).
  if (filtered) {
    return searchEmptyHTML({
      query: state.searchQuery,
      filters: state.activeCategory ? [catLabel(state.activeCategory)] : [],
      resetAttrs: { 'data-action': 'reset-filters' },
    });
  }
  const ro = readOnly();
  return emptyStateHTML({
    icon: 'users',
    title: t('contacts.emptyTitle'),
    description: ro ? '' : t('contacts.emptyDescription'),
    hint: ro ? '' : t('emptyHint.contacts'),
    action: ro ? null : {
      tone: 'secondary',
      label: t('contacts.emptyAction'),
      icon: 'plus',
      attrs: { 'data-action': 'empty-cta' },
    },
  });
}

const CONTACT_ROW = '.contact-item[data-id]';

/* `motion: true` setzt, wer die DATEN geaendert hat (Kontakt angelegt,
 * gespeichert, geloescht, per "Rueckgaengig" zurueckgeholt): die neue Zeile
 * zieht auf, und was dadurch die Stelle wechselt, gleitet
 * (utils/list-motion.js). Suche, Filter und Auswahlmodus zeichnen ohne
 * Bewegung neu - dort wechselt die Frage, nicht die Liste. */
function renderList({ animate = false, motion = false } = {}) {
  // Die Zeilen stehen in `#contacts-rows`, damit die Chipreihe davor im Port
  // (`#contacts-list`) bei jedem Render stehen bleibt und mit wegscrollt.
  const container = _container.querySelector('#contacts-rows');
  if (!container) return;
  if (motion) redrawList(container, () => drawList(container, { animate }), { selector: CONTACT_ROW, keyAttr: 'data-id' });
  else drawList(container, { animate });
}

function drawList(container, { animate = false } = {}) {
  // Die Chipreihe folgt den BELEGTEN Kategorien: ein neuer Kontakt in einer
  // bisher leeren Kategorie bringt ihren Chip mit, der letzte nimmt ihn mit.
  renderCategoryFilters();
  _container.querySelector('#contacts-list')?.removeAttribute('aria-busy');

  const contacts = filterContacts();

  // Ergebniszahl leise für Screenreader ansagen (Suche/Filter geben sonst
  // keine hörbare Rückmeldung über die Trefferzahl).
  const statusEl = _container.querySelector('#contacts-status');
  if (statusEl) {
    const n = contacts.length;
    statusEl.textContent = n === 0 ? t('contacts.noResultsTitle')
      : n === 1 ? t('contacts.countOne')
      : t('contacts.countMany', { count: n });
  }

  if (!contacts.length) {
    const filtered = Boolean(state.searchQuery || state.activeCategory);
    container.replaceChildren();
    container.insertAdjacentHTML('beforeend', contactsEmptyStateHtml(filtered));
    if (window.lucide) lucide.createIcons({ el: container });
    md?.refresh();
    return;
  }

  // Nach Kategorie gruppieren
  const groups = {};
  for (const c of contacts) {
    if (!groups[c.category]) groups[c.category] = [];
    groups[c.category].push(c);
  }

  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', Object.entries(groups)
    .sort(([a], [b]) => catSortIndex(a) - catSortIndex(b))
    .map(([cat, items]) => `
      <div class="contact-group"${catTintStyle(cat)}>
        ${/* EIN LISTEN-GRUPPENKOPF (D8, Critique 2026-10-16): Versal-Mikro-
              Label ohne Zeichen wie in Aufgaben und Einkauf. Das Kategorie-
              Zeichen davor war der einzige Gruppenkopf der App mit Icon -
              jede Zeile darunter traegt es ohnehin in ihrer Marke. */ ''}
        <h2 class="list-group__title contact-group__header">${esc(catLabel(cat))}</h2>
        <div class="contact-group__list row-carrier">${items.map((c) => renderContactItem(c)).join('')}</div>
      </div>
    `).join(''));

  if (window.lucide) lucide.createIcons({ el: container });
  // Entrance-Stagger nur beim echten Erst-Load — nicht bei jedem Such-/Filter-
  // Render (sonst flackert die Liste bei jeder Tastatureingabe).
  if (animate) stagger(container.querySelectorAll('.contact-item'), { host: container });
  enhancePhones(container);
  // Die Markierung der ausgewaehlten Zeile neu setzen. Ist ihr Kontakt weg
  // (geloescht) oder weggefiltert, faellt die Spalte auf den Leerzustand -
  // rechts stuende sonst ein Kontakt, den die Liste nicht mehr zeigt.
  md?.refresh();
}

// Progressive Enhancement der Telefon-Anzeige: formatiert sichtbare Nummern und
// hebt tel:-Links auf E.164. Läuft NACH dem Rohwert-Render (der Rohwert bleibt bis
// dahin sichtbar) und ist rein additiv - schlägt das Laden der Vendor-Lib fehl
// (offline vor Erstbesuch), bleibt jede Nummer 1:1 als Rohwert stehen.
async function enhancePhones(root) {
  if (!root) return;
  const els = root.querySelectorAll('[data-phone-raw]');
  if (!els.length) return;
  // Lib EINMAL laden, dann synchron über alle Elemente mappen (kein await pro
  // Nummer). Offline/Ladefehler → Rohwerte bleiben unverändert stehen.
  const fmt = await getPhoneFormatter();
  if (!fmt) return;
  const country = state.defaultCountry;
  for (const el of els) {
    const raw = el.dataset.phoneRaw;
    if (el.tagName === 'A') {
      // href aktualisieren. Ein Aktionslink ("Anrufen", Icon) behaelt sein Wort.
      el.href = fmt.tel(raw, country);
      // TRAEGT DER LINK DIE NUMMER SELBST (Zeile der Detailansicht), bekommt er
      // dieselbe Anzeige wie die Listenzeile (Critique R21, a3): vorher stand
      // in der Liste "+49 231 4452210", im Detail derselbe Kontakt als
      // "+49 231 445 2210" - der Zweig hier setzte nur das Ziel.
      if (el.textContent.trim() !== raw.trim()) continue;
    }
    const display = fmt.display(raw, country);
    // Nummer ist immer LTR - in RTL-Locales (ar/fa) sonst Bidi-Umbruch bei '+'.
    el.setAttribute('dir', 'ltr');
    // Nur den ANZEIGETEXT setzen - der Rohwert lebt weiter in data-phone-raw.
    if (display !== raw) el.textContent = display;
  }
}

// Telefon-Tipphilfe im Formular: unverbindliche AsYouType-Vorschau, sobald ein
// Telefonfeld fokussiert/getippt wird, plus ein nicht-blockierender Hinweis, wenn
// die Nummer unplausibel wirkt. Ein gemeinsamer Hinweis pro Telefon-Gruppe folgt
// dem aktiven Feld. Die Felder selbst werden NIE umgeschrieben - gespeichert wird
// ausschließlich der rohe Feldinhalt (kein Datenverlust, auch bei aktiver Eingabe).
async function wirePhoneHints(panel) {
  const group    = panel.querySelector('[data-mv-group="phone"]');
  const previewEl = group?.querySelector('[data-mv-preview]');
  const warnEl    = group?.querySelector('[data-mv-warn]');
  if (!group || !previewEl || !warnEl) return;
  const country = state.defaultCountry;
  const [ay, fmt] = await Promise.all([createAsYouType(country), getPhoneFormatter()]);
  if (!ay || !fmt) return; // Lib nicht ladbar → keine Hilfe (Feld bleibt nutzbar)

  const HINT_ID = 'cm-phone-hint';
  let activeInput = null;
  // Aktives Feld ↔ Hint verknüpfen: aria-describedby (Screenreader-Bezug) + dezenter
  // Zeilen-Anker, damit bei mehreren Telefonzeilen klar ist, worauf der Hint zielt.
  const detach = (inp) => {
    if (!inp) return;
    inp.removeAttribute('aria-describedby');
    inp.closest('[data-mv-row]')?.classList.remove('contact-mv-row--active');
  };
  const setActive = (inp) => {
    if (activeInput !== inp) detach(activeInput);
    activeInput = inp;
    inp.setAttribute('aria-describedby', HINT_ID);
    inp.closest('[data-mv-row]')?.classList.add('contact-mv-row--active');
  };
  const clear = () => { previewEl.replaceChildren(); warnEl.textContent = ''; };
  // Vorschau RTL-sicher aufbauen: Label in Locale-Richtung, Nummer in <bdi>
  // isoliert (sonst kippt '+'/Gruppen in ar/fa). Sentinel trennt Label vom Wert.
  const PH = '\uE000'; // Private-Use-Sentinel, in keiner Locale-Beschriftung
  const setPreview = (formatted) => {
    previewEl.replaceChildren();
    if (!formatted) return;
    const [pre, post = ''] = t('contacts.phonePreview', { value: PH }).split(PH);
    const bdi = document.createElement('bdi');
    bdi.textContent = formatted;
    previewEl.append(document.createTextNode(pre), bdi, document.createTextNode(post));
  };
  const update = () => {
    const val = activeInput?.value.trim() || '';
    if (!val) { clear(); return; }
    ay.reset();
    const preview = ay.input(val);
    if (fmt.plausible(val, country)) {
      warnEl.textContent = '';
      setPreview(preview && preview !== val ? preview : '');
    } else {
      // Unplausibel: Vorschau raus, nur die Warnung (wird per aria-live angesagt).
      previewEl.replaceChildren();
      warnEl.textContent = t('contacts.phoneImplausible');
    }
  };

  group.addEventListener('focusin', (e) => {
    const inp = e.target.closest('[data-mv-value]');
    if (inp) { setActive(inp); update(); }
  });
  group.addEventListener('input', (e) => {
    const inp = e.target.closest('[data-mv-value]');
    if (inp) { setActive(inp); update(); }
  });
  group.addEventListener('focusout', (e) => {
    if (!group.contains(e.relatedTarget)) { detach(activeInput); activeInput = null; clear(); }
  });
}

// Meta-Zeile: Telefon (schrumpft nicht) · E-Mail (wird gekürzt), damit die
// Telefonnummer auf schmalem Viewport nie verschwindet.
function renderMeta(c) {
  if (!c.phone && !c.email) return '';
  // Rohwert steht im Markup UND in data-phone-raw: enhancePhones() ersetzt danach
  // nur den Anzeigetext (textContent) - der gespeicherte Wert bleibt unberührt.
  const phone = c.phone ? `<span class="contact-item__meta-phone" data-phone-raw="${esc(c.phone)}">${esc(c.phone)}</span>` : '';
  const email = c.email ? `<span class="contact-item__meta-email">${esc(c.email)}</span>` : '';
  const sep   = c.phone && c.email ? `<span class="contact-item__meta-sep" aria-hidden="true">·</span>` : '';
  return `<span class="contact-item__meta">${phone}${sep}${email}</span>`;
}

function renderContactItem(c) {
  const menuId  = `contact-more-${c.id}`;

  // Auswahl-Modus: die Zeile wird zum Umschalter (Familien-Kontakte
  // deaktiviert, da einzeln nicht löschbar). Aktionen/Öffnen entfallen.
  //
  // DER KREIS DER AUFGABEN STATT EINER NATIVEN CHECKBOX (R8 H14, Muster
  // der Aufgaben seit R7, `.select-circle` in layout.css): EIN Knopf mit `aria-pressed` und einem Label,
  // das Person und Handlung nennt (vorher sagte die Checkbox nur den Namen).
  // Die Zeile drumherum bleibt Trefflaeche wie das Label vorher - ein Tipp
  // irgendwo darauf laeuft ueber denselben Knopf (Verdrahtung in `render`).
  // Sie selbst ist KEIN Knopf: ein Zeilenkoerper mit aria-label verschluckte
  // Name und Telefonnummer fuer Hilfsmittel.
  if (state.selectMode) {
    const selected = state.selected.has(c.id);
    return `
      <div class="list-row list-row--tight contact-item contact-item--select${selected ? ' contact-item--selected' : ''}" data-id="${c.id}" data-md-id="${c.id}">
        <div class="contact-item__open list-row__main--interactive contact-item__select">
          <button type="button" class="select-circle${selected ? ' select-circle--on' : ''}" data-select="${c.id}"
                  aria-pressed="${selected}" aria-label="${esc(t('contacts.selectNamed', { name: c.name }))}"${c.family_user_id ? ' disabled' : ''}>
            <i data-lucide="check" class="select-circle__check" aria-hidden="true"></i>
          </button>
          ${contactAvatar(c)}
          <span class="contact-item__body">
            <span class="contact-item__name">${esc(c.name)}</span>
            ${renderMeta(c)}
          </span>
        </div>
      </div>
    `;
  }

  // Primäre, stets sichtbare Zeilenaktion: Anrufen (falls Telefon vorhanden).
  // Neutral wie jede Zeilenaktion (R23, Ulas 25.10.; bis dahin gruen nach
  // Audit F1) - die Modulfarbe traegt "Anrufen" in der Leseansicht.
  // Der Name nennt die Person: zwoelf Zeilen, die alle "Anrufen" heissen, sind
  // fuer einen Screenreader eine Zeile.
  const callBtn = c.phone
    ? `<a href="tel:${esc(c.phone)}" data-phone-raw="${esc(c.phone)}" class="row-action" aria-label="${esc(t('contacts.callNamed', { name: c.name }))}">
         <i data-lucide="phone" aria-hidden="true"></i>
       </a>`
    : '';

  // Sekundäre Aktionen als beschriftetes Menü (Icon + Textlabel), identisch auf
  // Desktop und Mobile. Export ist immer verfügbar → das Menü ist nie leer.
  //
  // DER KANON-BAUSTEIN STATT DES EIGENBAUS (Re-Kritik 2026-09-28, A5 P2-5).
  // Hier stand ein eigenes Popover mit `role="menu"`, aber ohne
  // `aria-haspopup`/`aria-expanded` am Ausloeser und ohne Pfeiltasten: der
  // Screenreader kuendigte ein Menue an, das sich nicht wie eines bedienen
  // liess. popover-menu.js bringt beides mit (und den Fokus ins Menue). Seine
  // Eintraege sind Knoepfe mit `data-action` - Mail, Karte und Export laufen
  // deshalb ueber runContactMenuAction() im delegierten Klick der Liste, mit
  // denselben Zielen wie die Detailansicht (dort oeffnet auch der Export per
  // window.open).
  const menuItems = [
    c.email ? { action: 'contact-email', id: c.id, icon: 'mail', label: t('contacts.emailActionLabel') } : null,
    c.address ? { action: 'contact-maps', id: c.id, icon: 'map-pin', label: t('contacts.mapsLabel') } : null,
    { action: 'contact-export', id: c.id, icon: 'download', label: t('contacts.exportLabel') },
    // Der EINE schreibende Eintrag dieses Menues. Die vier anderen - anrufen,
    // mailen, Karte, Export - sind reines Lesen und bleiben; das Menue ist
    // deshalb auch bei `contacts: read` nie leer, und ein Knopf ohne Inhalt
    // entsteht hier nicht (anders als an der Abholzeile in waste.js).
    ...((!c.family_user_id && !readOnly())
      ? [{ separator: true }, { action: 'delete', id: c.id, icon: 'trash-2', label: t('common.delete'), danger: true }]
      : []),
  ].filter(Boolean);

  return `
    <div class="list-row list-row--tight contact-item" data-id="${c.id}" data-md-id="${c.id}">
      <button type="button" class="contact-item__open list-row__main--interactive" data-open="${c.id}" data-md-focus>
        ${contactAvatar(c)}
        <span class="contact-item__body">
          <span class="contact-item__name">${esc(c.name)}</span>
          ${renderMeta(c)}
        </span>
      </button>
      <div class="row-actions contact-item__actions">
        ${callBtn}
        ${popoverMenuHtml({
          id: menuId,
          label: t('common.moreActionsNamed', { name: c.name }),
          items: menuItems,
          triggerClass: 'row-action contact-more-menu__trigger',
        })}
      </div>
    </div>
  `;
}

/**
 * Die lesenden Eintraege des Zeilenmenues (Mail, Karte, Export).
 *
 * Kanon-Eintraege sind Knoepfe, keine Links (utils/popover-menu.js); die Ziele
 * sind dieselben wie in der Detailansicht. Liefert `false` fuer alles, was
 * nicht hierher gehoert - Loeschen bleibt im Schreib-Zweig der Liste, hinter
 * dem Riegel fuer `contacts: read`.
 *
 * @param {string} action
 * @param {object|null} c
 * @returns {boolean} ob die Aktion hier behandelt wurde
 */
function runContactMenuAction(action, c) {
  if (!c) return false;
  if (action === 'contact-email' && c.email) {
    window.location.href = `mailto:${c.email}`;
    return true;
  }
  if (action === 'contact-maps' && c.address) {
    window.open(`https://www.openstreetmap.org/search?query=${encodeURIComponent(c.address)}`, '_blank', 'noopener');
    return true;
  }
  if (action === 'contact-export') {
    window.open(`/api/v1/contacts/${c.id}/vcard`, '_blank', 'noopener');
    return true;
  }
  return false;
}

// --------------------------------------------------------
// Detailansicht
// --------------------------------------------------------

/**
 * Mehrere antippbare Werte in einer Zeile.
 *
 * Bewusst eine Zeile je Gruppe statt eine je Wert: Icon und Beschriftung
 * wiederholen sich sonst drei Mal untereinander, und der Blick verliert, wo die
 * Telefonnummern aufhören und die Mails anfangen.
 *
 * Baut ausschließlich über die DOM-API - `textContent` statt Markup, damit
 * Kontaktdaten aus CardDAV nirgends als HTML landen können.
 */
function contactLinksNode(entries) {
  // Leere Gruppe → kein Knoten. detailRowEl wirft die Zeile dann selbst weg;
  // ein leeres <div> wäre ein gültiges Element und ließe eine Zeile mit
  // Beschriftung und ohne Wert stehen.
  if (!entries.length) return null;

  const wrap = document.createElement('div');
  wrap.className = 'contact-detail__values';
  entries.forEach(({ href, text, sub, phoneRaw, external }) => {
    const line = document.createElement('div');
    line.className = 'contact-detail__value';

    // Ohne sicheres Ziel (eine Website ohne http(s), etwa aus einer vCard)
    // steht der Wert als Text da statt als Link.
    const a = document.createElement(href ? 'a' : 'span');
    if (href) {
      a.className = 'contact-detail__link';
      a.href = href;
    }
    a.textContent = text;
    // enhancePhones() ersetzt danach nur den Anzeigetext; der Rohwert im href
    // und im data-Attribut bleibt unberührt.
    if (phoneRaw) a.dataset.phoneRaw = phoneRaw;
    if (external && href) { a.target = '_blank'; a.rel = 'noopener'; }
    line.appendChild(a);

    if (sub) {
      const s = document.createElement('span');
      s.className = 'contact-detail__sub';
      s.textContent = sub;
      line.appendChild(s);
    }
    wrap.appendChild(line);
  });
  return wrap;
}

/** Strukturierte Adresse zu einer Zeile. Fehlende Teile fallen weg. */
function formatAddress(a) {
  if (typeof a === 'string') return a;
  return [
    a.street,
    [a.postalCode, a.city].filter(Boolean).join(' '),
    [a.state, a.country].filter(Boolean).join(', '),
  ].filter(Boolean).join(', ');
}

// 'other' ist der neutrale Server-Default und trägt keine Information - als
// Untertitel gelesen behauptet er eine Einordnung, die niemand vorgenommen hat.
const mvSubLabel = (label) => (!label || label === 'other' ? '' : label);

/**
 * Die Leseansicht eines Kontakts.
 *
 * Führt bewusst ALLE Telefonnummern, Mails und Adressen auf, nicht nur die
 * primären: Die Liste zeigt je genau einen Legacy-Einzelwert, ein Kontakt mit
 * Dienst- und Mobilnummer bot also bisher nur eine davon zum Antippen an,
 * obwohl die Zweitnummer längst gespeichert war.
 *
 * Organisation, Position, Website und Spitzname kommen über CardDAV herein und
 * hatten in der App bislang überhaupt keine Anzeige - das Formular führt sie
 * nicht. Sie stehen hier als reine Leseinformation.
 */
function renderContactDetail(contact, { onBirthdayLinked = null } = {}) {
  // Solange der Einzelabruf läuft, speist der Legacy-Einzelwert die Gruppe -
  // besser eine Nummer sofort als drei nach dem Roundtrip.
  const phones = contact.phones?.length
    ? contact.phones
    : (contact.phone ? [{ value: contact.phone, label: '' }] : []);
  const emails = contact.emails?.length
    ? contact.emails
    : (contact.email ? [{ value: contact.email, label: '' }] : []);
  const addresses = (contact.addresses?.length
    ? contact.addresses.map((a) => ({ text: formatAddress(a), sub: mvSubLabel(a.label) }))
    : (contact.address ? [{ text: contact.address, sub: '' }] : [])
  ).filter((a) => a.text);

  // Beschreibungs-Objekte, keine fertigen Zeilen: detailBodyEl schickt sie
  // selbst durch detailRowEl und wirft dabei alles ohne Wert weg. Deshalb
  // brauchen die Textzeilen hier keine Fallunterscheidung.
  return [
    {
      icon: 'phone',
      label: t('contacts.phoneLabel'),
      node: contactLinksNode(phones.map((p) => ({
        href: `tel:${p.value}`, text: p.value, sub: mvSubLabel(p.label), phoneRaw: p.value,
      }))),
    },
    {
      icon: 'mail',
      label: t('contacts.emailLabel'),
      node: contactLinksNode(emails.map((e) => ({
        href: `mailto:${e.value}`, text: e.value, sub: mvSubLabel(e.label),
      }))),
    },
    {
      icon: 'map-pin',
      label: t('contacts.addressLabel'),
      node: contactLinksNode(addresses.map((a) => ({
        href: `https://www.openstreetmap.org/search?query=${encodeURIComponent(a.text)}`,
        text: a.text, sub: a.sub, external: true,
      }))),
    },
    {
      icon: 'building-2',
      label: t('contacts.organizationLabel'),
      value: [contact.organization, contact.job_title].filter(Boolean).join(' · '),
      // Sie steht in der Karte (contactCardEl) - seit R9 M12 in der Spalte UND
      // im Blatt, also in keinem Weg ein zweites Mal als Zeile.
      hidden: true,
    },
    {
      icon: 'cake',
      label: t('contacts.birthdayLabel'),
      // Ohne eigenes Datum zeigt die Zeile das des verknuepften Geburtstags
      // (R22, D7: der Geburtstag-Dialog verknuepft auch Kontakte ohne Datum) -
      // sonst fiele die Zeile weg und mit ihr der Weg dorthin.
      value: contact.birthday
        ? birthDateText(contact.birthday, contact.birthday_year_unknown)
        : birthDateText(contact.birthday_link_date, contact.birthday_link_year_unknown),
      // DER WEG ZUM GEBURTSTAG (Critique R21, D7; #2149): verknuepft fuehrt
      // die Zeile dorthin, unverknuepft legt sie den Eintrag an - in derselben
      // Folgeaktion, siehe birthdayRowAction().
      action: birthdayRowAction(contact, onBirthdayLinked),
    },
    birthdaySuggestionRow(contact, onBirthdayLinked),
    {
      icon: 'globe',
      label: t('contacts.websiteLabel'),
      node: contactLinksNode(contact.website
        ? [{ href: externalHref(contact.website), text: contact.website, external: true }]
        : []),
    },
    { icon: 'quote',      label: t('contacts.nicknameLabel'), value: contact.nickname || '' },
    { icon: 'folder',     label: t('contacts.categoryLabel'), value: catLabel(contact.category) || '' },
    { icon: 'align-left', label: t('contacts.notesLabel'),    value: contact.notes || '', multiline: true },
  ];
}

/**
 * Antippen zeigt den Kontakt, bevor es ihn bearbeiten lässt.
 *
 * Kein Anker, also auch am Desktop ein zentriertes Panel: Adressen und mehrere
 * Nummern passen nicht in die 320px eines verankerten Popovers.
 *
 * Die Ansicht erscheint sofort mit dem, was die Liste schon trägt; der
 * Einzelabruf reicht Zweitnummern, Adressen und die CardDAV-Felder nach. Das
 * `ready`-Promise sperrt solange den Wechsel ins Formular - und das ist keine
 * Kosmetik: `buildContactForm` liest die Mehrfachwerte aus `contact.phones`
 * und fällt ohne sie auf den Legacy-Einzelwert zurück. Ein Formular, das vor
 * der Antwort entsteht, schriebe beim Speichern genau eine Nummer zurück und
 * verlöre alle weiteren.
 *
 * MIT `inPane` STEHT DIESELBE ANSICHT IN DER DETAILSPALTE (Liste + Detail).
 * Dieselben Zeilen und dieselbe Fusszeile; dazu kommt oben die Karte mit
 * Monogramm und Schnellaktionen (A5 P1-1: Apples Kontakte fuehren sie, und
 * wer durch mehrere Kontakte blaettert, will anrufen, ohne zu suchen, wo die
 * Nummer steht). „Bearbeiten" fuehrt dort ins regulaere Formular-Modal
 * (`edit.standalone`) - die Spalte ist ein Leseort.
 */
function openContactDetail(contact, { inPane = null } = {}) {
  let full = contact;
  // `view` wird weiter unten synchron zugewiesen, dieser Callback läuft
  // frühestens im nächsten Microtask - der Optional-Chain ist trotzdem da,
  // damit die Reihenfolge nicht stillschweigend zur Voraussetzung wird.
  let view = null;
  let card = null;
  // #2149: ist der Geburtstag angelegt, zeigt dieselbe Zeile "Anzeigen" und
  // bekommt den Fokus, den der ersetzte Knopf mitnahm.
  const detailOptions = {
    onBirthdayLinked: (loaded) => {
      if (!refresh(loaded)) return;
      const root = inPane ?? document;
      root.querySelector?.('#contact-detail-birthday')?.focus();
    },
  };
  const ready = fetchFullContact(contact).then((loaded) => { refresh(loaded); });
  function refresh(loaded) {
    full = loaded;
    if (!view?.update(renderContactDetail(full, detailOptions))) return false;
    // Organisation und Zweitnummern kennt erst der Einzelabruf. In der Spalte
    // steht die Karte ausserhalb der Zeilen und wird getauscht; im Blatt lag
    // sie in dem Bereich, den update() gerade neu gefuellt hat, und kommt neu.
    if (card?.isConnected) {
      const next = contactCardEl(full);
      card.replaceWith(next);
      card = next;
      if (window.lucide) window.lucide.createIcons({ el: next });
    } else if (!inPane) {
      card = mountContactCard(full, null);
    }
    enhanceDetailPhones(inPane);
    return true;
  }

  const actions = [{
    id: 'contact-detail-export',
    label: t('contacts.exportLabel'),
    icon: 'download',
    // Selten gesucht, darum im Mehr-Menue des Fusses mit Wort (R24).
    more: true,
    onClick: () => window.open(`/api/v1/contacts/${contact.id}/vcard`, '_blank', 'noopener'),
  }];

  // Verknüpfte Familienmitglieder werden über die Familie verwaltet, nicht hier
  // - die Liste blendet ihren Löschen-Eintrag aus demselben Grund aus. Und bei
  // `contacts: read` faellt er ueberall weg: die Ansicht bleibt als LESEWEG
  // vollstaendig (Nummern, Mail, Adresse, Export), sie bietet nur nichts mehr
  // an, was der Server abweisen wuerde.
  if (!contact.family_user_id && !readOnly()) {
    actions.unshift({
      id: 'contact-detail-delete',
      label: t('common.delete'),
      variant: 'danger-outline',
      icon: 'trash-2',
      align: 'start',
      // force + await wie überall in dieser Grammatik: Löschen entscheidet über
      // die Eingaben mit, und das Formular bleibt beim Zurückwechseln versteckt
      // im DOM stehen, zählt also weiter in den Dirty-Check.
      onClick: async ({ close }) => {
        await close({ force: true });
        // In der Spalte rueckt die Auswahl auf den Nachbarn, wie in Mail und
        // in Apples Kontakten - sonst fiele der Fokus mit dem Knopf auf <body>.
        const neighbour = inPane ? neighbourRowId(contact.id) : null;
        await deleteContact(contact.id);
        if (inPane) {
          if (neighbour) md?.select(neighbour, { history: 'replace', focus: 'row' });
          else _container?.querySelector('#contacts-search')?.focus();
          return;
        }
        // Mit dem Kontakt ist seine Zeile weg, von der aus die Ansicht aufging.
        // Hier und nicht in deleteContact(): das laeuft auch ohne Dialog, und
        // dort griffe der Aufruf auf den Merker eines frueheren zurueck (#1083).
        refocusAfterRender();
      },
    });
  }

  view = openDetailView({
    title: contact.name,
    key: `contact:${contact.id}`,
    size: 'md',
    pane: inPane ?? undefined,
    sections: renderContactDetail(full, detailOptions),
    actions,
    // OHNE SCHREIBRECHT KEIN „BEARBEITEN" IM KOPF. `openDetailView` setzt die
    // Kopf-Aktion genau dann, wenn dieser Schluessel steht (detail-view.js) -
    // weglassen ist hier also die ganze Antwort, und die Leseansicht bleibt
    // unveraendert stehen.
    edit: readOnly() ? null : {
      label: t('common.edit'),
      title: t('contacts.editContact'),
      // Bearbeiten ist ueberall die Hauptaktion am Ende des Fusses - im
      // Blatt, im Popover und in der Detailspalte (R19, withPrimaryEdit).
      ready,
      mount: (panel, pane) => {
        const form = buildContactForm({ mode: 'edit', contact: full });
        pane.insertAdjacentHTML('beforeend', form.content);
        form.wire(panel);
      },
      // Nur die Spalte ruft ihn. openContactModal holt den vollen Kontakt
      // selbst, bevor das Formular entsteht - dieselbe Sperre wie `ready`.
      standalone: inPane ? () => openContactModal({ mode: 'edit', contact }) : undefined,
    },
  });

  card = mountContactCard(full, inPane);
  enhanceDetailPhones(inPane);
  return view;
}

/**
 * DIE KARTE STEHT IN BEIDEN WEGEN (R9 M12, A5 P2-7).
 *
 * Bis R9 bekam nur die Detailspalte Monogramm und Schnellaktionen - gemessen
 * im mobilen Blatt `hasTiles: false`. Die Begruendung der Karte („will
 * anrufen, ohne zu suchen, wo die Nummer steht") trifft aber gerade am
 * Telefon am staerksten: dort liegt die Nummer im Blatt unter dem Daumen,
 * nicht als Kachel. In der Spalte steht die Karte unter dem Kopf, im Blatt
 * zuoberst in den Zeilen (`.detail-view__pane`) - dort, wo das Formular sie
 * beim Wechsel ins Bearbeiten mit den Zeilen zusammen ausblendet.
 */
function mountContactCard(contact, inPane, root = document) {
  const card = contactCardEl(contact);
  if (inPane) {
    const head = inPane.querySelector('.split-view__detail-head');
    if (!head) return null;
    head.after(card);
  } else {
    const pane = root.getElementById?.('shared-modal-overlay')
      ?.querySelector('.modal-panel__body > .detail-view__pane');
    if (!pane) return null;
    card.className = `${card.className} contact-card--sheet`;
    pane.prepend(card);
  }
  if (window.lucide) window.lucide.createIcons({ el: card });
  return card;
}

/**
 * Die Karte oben in der Detailspalte: Monogramm bzw. Bild, Organisation und
 * die drei Schnellaktionen Anrufen, E-Mail, Karte - je nur, wenn der Kontakt
 * den Wert hat. Das Bild ist dasselbe wie in der Zeile (`contactAvatar`,
 * Identitaetsfarbe fuer Mitglieder, Kategorie-Ton sonst).
 *
 * Nutzerdaten gehen ueber textContent und Attribute der DOM-API; das Bild
 * kommt aus `contactAvatar`, das jeden Wert durch esc() schickt.
 */
function contactCardEl(c) {
  const card = document.createElement('div');
  card.className = 'contact-card';
  // Der Kategorie-Ton wie an der Gruppe der Liste (catTintStyle): die Karte
  // steht ausserhalb jeder Gruppe und setzt ihn deshalb selbst.
  const color = catByKey(c.category)?.color;
  if (color) {
    card.style.setProperty('--cat', color);
    card.style.setProperty('--cat-ink', 'var(--color-ink-on-vivid)');
  }
  card.insertAdjacentHTML('beforeend', contactAvatar(c));

  // Nur die Organisation - die Kategorie steht als eigene Zeile darunter.
  const sub = [c.organization, c.job_title].filter(Boolean).join(' · ');
  if (sub) {
    const line = document.createElement('p');
    line.className = 'contact-card__sub';
    line.textContent = sub;
    card.appendChild(line);
  }

  const phone = c.phones?.[0]?.value || c.phone;
  const email = c.emails?.[0]?.value || c.email;
  const address = c.addresses?.length ? formatAddress(c.addresses[0]) : c.address;
  const actions = [
    phone && { href: `tel:${phone}`, icon: 'phone', label: t('contacts.callLabel'), phoneRaw: phone },
    email && { href: `mailto:${email}`, icon: 'mail', label: t('contacts.emailActionLabel') },
    address && {
      href: `https://www.openstreetmap.org/search?query=${encodeURIComponent(address)}`,
      icon: 'map-pin', label: t('contacts.mapsLabel'), external: true,
    },
  ].filter(Boolean);
  if (actions.length) {
    const bar = document.createElement('div');
    bar.className = 'contact-card__actions';
    for (const action of actions) {
      const a = document.createElement('a');
      a.className = 'contact-card__action';
      a.href = action.href;
      // enhancePhones() hebt den tel:-Link auf E.164, wie in der Zeile.
      if (action.phoneRaw) a.dataset.phoneRaw = action.phoneRaw;
      if (action.external) { a.target = '_blank'; a.rel = 'noopener'; }
      const i = document.createElement('i');
      i.dataset.lucide = action.icon;
      i.className = 'contact-card__action-icon';
      i.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = action.label;
      a.append(i, label);
      bar.appendChild(a);
    }
    card.appendChild(bar);
  }
  return card;
}

/** Die sichtbare Nachbarzeile (erst die folgende, sonst die vorige). */
function neighbourRowId(id) {
  const rows = [...(_container?.querySelectorAll('#contacts-rows [data-md-id]') ?? [])];
  const index = rows.findIndex((row) => row.dataset.mdId === String(id));
  if (index === -1) return null;
  return (rows[index + 1] ?? rows[index - 1])?.dataset.mdId ?? null;
}

/**
 * Nummern in der offenen Detailansicht lesbar formatieren - dieselbe
 * AsYouType-Aufbereitung, die die Liste nutzt. Der gespeicherte Wert bleibt
 * unberührt, ersetzt wird nur der Anzeigetext.
 *
 * Die Ansicht liegt ohne Anker im geteilten Modal-Overlay (ein Popover gäbe es
 * nur mit `anchor`, den diese Seite bewusst nicht übergibt) - oder, mit
 * `pane`, in der Detailspalte von Liste + Detail.
 */
function enhanceDetailPhones(pane = null) {
  enhancePhones(pane ?? document.getElementById('shared-modal-overlay'));
}

// --------------------------------------------------------
// Modal
// --------------------------------------------------------

/**
 * Lädt die Felder nach, die nur der Einzelabruf führt: Mehrfach-Telefon und
 * -Mail, Geburtstag und die CardDAV-Zusatzfelder. Die Listen-API kennt sie
 * nicht - ohne Nachladen wären CardDAV-Zweitnummern unsichtbar (Audit R2,
 * A2-11).
 *
 * Scheitert der Abruf, arbeiten Formular und Detailansicht mit den
 * Listenfeldern weiter, statt leer dazustehen.
 */
async function fetchFullContact(contact) {
  try { return (await api.get(`/contacts/${contact.id}`)).data ?? contact; }
  catch { return contact; }
}

async function openContactModal({ mode, contact = null }) {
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
function buildContactForm({ mode, contact = null }) {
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
        if (_container === owner) renderCategoryFilters();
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
        const owner = _container;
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
          const newRow = mode === 'create' && md?.isSplit()
            && _container?.querySelector(`#contacts-rows [data-md-id="${savedId}"]`);
          if (newRow) md.select(savedId, { history: 'push' });
          else md?.refresh({ repaint: true });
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

// --------------------------------------------------------
// Auswahl-Modus (opt-in Bulk)
// --------------------------------------------------------

/* DIE SAMMELAKTION IST DIE GETEILTE PILLE (Critique 2026-08-13).
 *
 * Hier stand eine eigene Auswahlleiste im Fluss der Seite: „Abbrechen" links,
 * die Zahl in der Mitte, „Alle auswählen" und ein vollflächig rotes „Löschen"
 * in einer ZWEITEN Zeile. Gemessen bei 390x844 schob sie rund 120px Chrome über
 * die Liste - zusammen mit Kopf und Filterzeile standen im Auswahlmodus 334 von
 * 844px als Kopf, bevor der erste Kontakt kam.
 *
 * Genau dieser Defekt ist der dokumentierte Anlass der Pille (list-row.css:
 * „103 von 552px Listenfläche, ausgelöst von einem einzigen abgehakten
 * Artikel"). Er stand hier unverändert, während seine Lösung eine Datei weiter
 * lag: die Küche hatte sie bekommen, die Kontakte nicht.
 *
 * Was der Umzug MITBRINGT, statt es hier ein zweites Mal zu bauen: die
 * Rückfrage vor dem Löschen, den Fokus, der danach auf einem lebenden Knopf
 * landet, die Zahl als Marke, wenn die Pille für den ganzen Satz zu schmal
 * wird, und Escape. Und er nimmt die zweite destruktive Sprache mit: rot
 * gefüllt hier gegen rot umrandet auf dem Shell-Material dort.
 *
 * Der AUSSTIEG bleibt, wo er war - beim Umschalter im Kopf, der `aria-pressed`
 * trägt, und auf Escape. Die Pille bekommt ihn nicht als dritte Kapsel: sie
 * bleibt einzeilig, und ein Auswahlmodus, den man nur unten verlassen kann,
 * hätte den Knopf oben zur Attrappe gemacht.
 */
function enterSelectMode() {
  state.selectMode = true;
  state.selected.clear();
  syncSelectChrome();
  _container.querySelector('.contacts-page')?.classList.add('is-selecting');
  renderList();
  updateSelectUI();
}

function exitSelectMode() {
  state.selectMode = false;
  state.selected.clear();
  // Der Fokus stand auf „Abbrechen", das gleich verschwindet: zurueck an den
  // Menue-Knopf, ueber den man hineingekommen ist - sonst faellt er auf <body>.
  const refocus = _container.querySelector('#contacts-select-cancel')?.contains(document.activeElement);
  syncSelectChrome();
  // ERST die Klasse, DANN der Fokus: im Auswahlmodus ist das Menue
  // ausgeblendet (contacts.css, R23) und nimmt keinen Fokus an.
  _container.querySelector('.contacts-page')?.classList.remove('is-selecting');
  if (refocus) _container.querySelector('.contacts-toolbar .page-tools-btn')?.focus();
  setSelectionBulk(md, null);
  renderList();
}

/**
 * Kopf im Auswahlmodus: „Abbrechen" sichtbar, der Menue-Eintrag „Auswaehlen"
 * gesperrt (man ist schon drin) - dieselbe Paarung wie in den Dokumenten.
 */
function syncSelectChrome() {
  const cancel = _container?.querySelector('#contacts-select-cancel');
  if (cancel) cancel.hidden = !state.selectMode;
  const item = _container?.querySelector('#contacts-tools-menu [data-action="select-mode"]');
  if (item) item.disabled = state.selectMode;
}

function updateSelectUI() {
  if (!state.selectMode) { setSelectionBulk(md, null); return; }
  const n = state.selected.size;
  const actions = [{ label: t('contacts.selectAll'), onClick: () => toggleSelectAll() }];
  // Ohne Auswahl gibt es nichts zu löschen, und die Kapsel steht dann gar nicht
  // da - dieselbe Sprache wie in der Küche, wo die ganze Pille erst mit dem
  // ersten Haken erscheint. Ein abgeschalteter Knopf wäre die dritte Antwort
  // auf „hier ist gerade nichts zu tun", neben Weglassen und Verschwinden.
  if (n > 0) {
    actions.push({
      label: t('common.delete'),
      ariaLabel: t('contacts.bulkDeleteConfirm', { count: n }),
      // Die Zahl als Marke: sie wird sichtbar, wo das Subjekt links wegfällt.
      // „Löschen" ohne genanntes Objekt über einer Kontaktliste ist der Satz,
      // den man am wenigsten raten möchte.
      count: n,
      danger: true,
      confirm: { question: t('contacts.bulkDeleteConfirm', { count: n }) },
      onClick: () => deleteSelected(),
    });
  }
  // In der Spalte „N ausgewaehlt" (Muster Mail), darunter die Pille (R19).
  setSelectionBulk(md, { label: t('contacts.selectCount', { count: n }), actions });
}

/** Ein Tipp im Auswahlmodus: den Kontakt in die Auswahl oder heraus. */
function toggleContactSelection(btn) {
  if (!btn || btn.disabled) return;
  const id = parseInt(btn.dataset.select, 10);
  const on = !state.selected.has(id);
  if (on) state.selected.add(id); else state.selected.delete(id);
  btn.setAttribute('aria-pressed', String(on));
  btn.classList.toggle('select-circle--on', on);
  btn.closest('.contact-item')?.classList.toggle('contact-item--selected', on);
  updateSelectUI();
}

// Nur nicht-verknüpfte Kontakte sind wählbar (Familien-Kontakte lassen sich
// einzeln nicht löschen). „Alle" schaltet zwischen komplett aus/an um.
function toggleSelectAll() {
  const selectable = filterContacts().filter((c) => !c.family_user_id);
  const allOn = selectable.length > 0 && selectable.every((c) => state.selected.has(c.id));
  selectable.forEach((c) => allOn ? state.selected.delete(c.id) : state.selected.add(c.id));
  renderList();
  updateSelectUI();
}

async function deleteSelected() {
  if (readOnly()) return;
  const ids = [...state.selected];
  if (!ids.length) return;
  const idSet   = new Set(ids);
  const removed = state.contacts.filter((c) => idSet.has(c.id));
  state.contacts = state.contacts.filter((c) => !idSet.has(c.id));
  exitSelectMode();
  vibrate([30, 50, 30]);

  scheduleUndoableDelete({
    message: t('contacts.bulkDeletedToast', { count: ids.length }),
    // Eine Anfrage je Happen statt je Kontakt (#2981): ~1100 Einzelanfragen
    // liefen in das Limit von 300 Anfragen pro Minute. Schon geloescht ist
    // ein Erfolg (#1909), ein Kontakt eines Haushaltsmitglieds bleibt.
    commit: async (/** @type {{ keepalive?: boolean }} */ { keepalive }) => {
      const kept = await deleteManyOnServer(ids, { keepalive });
      if (!kept.length) return;
      const back = new Set(kept);
      state.contacts = /** @type {any} */ ([...state.contacts, ...removed.filter((c) => back.has(c.id))].sort(byName));
      renderList();
    },
    restore: (err) => {
      state.contacts = [...state.contacts, ...removed].sort(byName);
      renderList();
      if (err) window.yuvomi?.showToast(errorSentence(err), 'danger');
    },
  });
}

async function deleteContact(id) {
  if (readOnly()) return;
  const contact = state.contacts.find((c) => c.id === id);
  state.contacts = state.contacts.filter((c) => c.id !== id);
  // Die Zeile klappt aus (mit der letzten ihrer Gruppe die Gruppe), die
  // Nachbarn ruecken nach - erst dann steht die Liste ohne sie neu. Der Zustand
  // ist schon geaendert: ein Neuzeichnen, das dazwischenkommt, zeigt dasselbe
  // Ergebnis nur ohne die Bewegung.
  const owner = _container;
  const row = owner?.querySelector(`#contacts-rows .contact-item[data-id="${id}"]`) ?? null;
  collapseRow(row, { group: row?.closest('.contact-group'), selector: CONTACT_ROW })
    .then(() => { if (_container === owner) renderList({ motion: true }); });
  vibrate([30, 50, 30]);

  scheduleUndoableDelete({
    message: t('contacts.deletedToast'),
    commit: ({ keepalive }) => deleteOnServer(id, { keepalive }),
    restore: (err) => {
      if (contact) {
        state.contacts = [...state.contacts, contact].sort(byName);
        if (_container === owner) renderList({ motion: true });
      }
      if (err) window.yuvomi?.showToast(errorSentence(err), 'danger');
    },
  });
}

/**
 * Einen Kontakt am Server loeschen. SCHON GELOESCHT IST EIN ERFOLG (#1909):
 * ein anderes Haushaltsmitglied war schneller. Kontakte haben keine
 * Sichtbarkeit - die 404 heisst nur "gibt es nicht mehr". Alles andere bleibt
 * ein Fehler, und die Zeile kommt zurueck.
 */
async function deleteOnServer(id, { keepalive } = {}) {
  try {
    await api.delete(`/contacts/${id}`, { keepalive });
  } catch (err) {
    if (!isAlreadyDeleted(err, 'contacts_contact_not_found')) throw err;
  }
}

/**
 * Viele Kontakte am Server loeschen, in Happen zu CONTACT_DELETE_BATCH (die
 * Grenze des Schemas). Alle Happen gehen im selben Takt raus: beim Verlassen
 * der Seite (`keepalive`) liefe nach dem ersten `await` nichts mehr.
 * @param {number[]} ids
 * @param {{ keepalive?: boolean }} [opts]
 * @returns {Promise<number[]>} die IDs, die der Server behalten hat (Haushaltsmitglieder)
 */
async function deleteManyOnServer(ids, { keepalive } = {}) {
  const batches = [];
  for (let start = 0; start < ids.length; start += CONTACT_DELETE_BATCH) {
    batches.push(ids.slice(start, start + CONTACT_DELETE_BATCH));
  }
  const responses = await Promise.all(batches.map((batch) => api.delete('/contacts', {
    keepalive,
    body: JSON.stringify({ ids: batch }),
  })));
  return responses.flatMap((/** @type {any} */ res) => res?.data?.kept ?? []);
}

/** Kontakte, die es nicht mehr gibt, aus dem Stand nehmen - gezeichnet nur auf der Seite, von der die Anfrage kam. */
function dropGoneContacts(ids, owner) {
  const gone = new Set(ids);
  state.contacts = state.contacts.filter((c) => !gone.has(c.id));
  if (!owner || _container !== owner) return;
  renderList();
  md?.refresh({ repaint: true });
}

// --------------------------------------------------------
// vCard-Import: Auswahl-Vorstufe (#518-Muster) + Anlage
// --------------------------------------------------------

/** Ordnet einen rohen vCard-CATEGORIES-Wert einer bestehenden Kategorie zu (sonst null). */
function resolveVCardCategory(rawCategories) {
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
function nameVariants(c) {
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const out = new Set();

  const display = norm(c.name);
  if (display) {
    out.add(display);
    const swapped = norm(display.replace(/^([^,]+),\s*(.+)$/, '$2 $1'));
    if (swapped) out.add(swapped);
  }

  const first = norm(c.first_name ?? c.firstName);
  const last  = norm(c.last_name  ?? c.lastName);
  if (first || last) {
    out.add(norm(`${first} ${last}`));
    out.add(norm(`${last} ${first}`));
  }

  out.delete('');
  return out;
}

/** Prüft, ob bereits ein Kontakt mit diesem Namen existiert (Dedup-Hinweis, NOCASE). */
function contactExistsByName(contact) {
  const variants = nameVariants(contact);
  if (!variants.size) return false;
  return state.contacts.some((c) => [...nameVariants(c)].some((v) => variants.has(v)));
}

/** Eine Auswahl-Zeile im Import-Modal. Bereits vorhandene Namen sind vorab abgewählt + markiert. */
function importSelectionRowHtml(contact, index) {
  const exists = contactExistsByName(contact);
  const detail = contact.phone || contact.email || '';
  return `
    <label class="vcard-import-row${exists ? ' vcard-import-row--exists' : ''}">
      <input type="checkbox" value="${index}"${exists ? '' : ' checked'}>
      <span class="vcard-import-row__name">${esc(contact.name)}</span>
      ${detail ? `<span class="vcard-import-row__detail">${esc(detail)}</span>` : ''}
      ${contact.birthday
        ? `<span class="vcard-import-row__bday" title="${esc(birthDateText(contact.birthday, contact.birthdayYearUnknown))}"><i data-lucide="cake" aria-hidden="true"></i></span>`
        : ''}
      ${exists ? `<span class="vcard-import-row__badge">${t('contacts.importExistsBadge')}</span>` : ''}
    </label>`;
}

/** Öffnet die Auswahl-Vorstufe: der Nutzer entscheidet, welche Kontakte angelegt werden. */
function openImportSelectionModal(named, skipped) {
  const skippedHtml = skipped > 0
    ? `<p class="vcard-import__skipped">${t('contacts.importSkippedNote', { count: skipped })}</p>`
    : '';

  openSharedModal({
    title: t('contacts.importTitle'),
    size: 'md',
    content: `
      <div class="vcard-import">
        <p class="vcard-import__intro">${t('contacts.importIntro')}</p>
        <div class="vcard-import__bar">
          <button type="button" class="vcard-import__toggle" id="vcard-import-toggle">${t('contacts.importDeselectAll')}</button>
          <span class="sr-only" role="status" aria-live="polite" id="vcard-import-status"></span>
        </div>
        <div class="vcard-import__list">${named.map(importSelectionRowHtml).join('')}</div>
        ${skippedHtml}
        <p class="form-hint form-hint--danger vcard-import__reason" data-import-reason role="status" hidden></p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" type="button" id="vcard-import-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="button" id="vcard-import-submit">${t('contacts.importSubmit', { count: 0 })}</button>
        </div>
      </div>
    `,
    onSave(panel) {
      const submitBtn = panel.querySelector('#vcard-import-submit');
      const toggleBtn = panel.querySelector('#vcard-import-toggle');
      const status    = panel.querySelector('#vcard-import-status');
      const boxes     = [...panel.querySelectorAll('.vcard-import__list input[type="checkbox"]')];
      const reasonEl  = panel.querySelector('[data-import-reason]');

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

      panel.querySelector('#vcard-import-cancel').addEventListener('click', closeModal);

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
 * DIE CHIPREIHE BLEIBT EINE REIHE, AUCH AM DESKTOP (Critique R22, D20). Bis
 * dahin brach sie am Zeigergeraet in zwei Reihen um (R10 L8: "eine Maus hat
 * keine waagerechte Geste") und kostete 1280/1440 rund 48px Hoehe ueber der
 * Liste. Jetzt scrollt sie wie mobil mit Fade an der Kante (`wireScrollFade`),
 * und das Mausrad, das nur senkrecht dreht, bewegt sie waagerecht - solange
 * es in seiner Richtung noch etwas zu zeigen gibt. Am Ende der Reihe (und
 * mit Strg zum Zoomen, oder einer echten Waagerecht-Geste vom Trackpad) geht
 * das Rad an die Seite weiter; die Seite scrollt also nie fest.
 * @param {HTMLElement|null} row
 */
function wireWheelToRow(row) {
  row?.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.deltaX !== 0 || e.deltaY === 0 || row.scrollWidth <= row.clientWidth) return;
    const before = row.scrollLeft;
    row.scrollLeft = before + e.deltaY;
    if (row.scrollLeft !== before) e.preventDefault();
  }, { passive: false });
}

/** Die Adresse eines Geburtstags: dieselbe wie aus der Suche (`?open=`). */
function birthdayHref(id) {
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
 * Ohne Geburtsdatum gibt es keine Zeile (detailRowEl wirft sie weg) und
 * nichts zu importieren. Angeboten wird nur, was der Server annimmt: die
 * Frage stellt `mayOpenBirthdayImport()` mit dem Pfad, den der Knopf
 * schreibt (`calendar: write`, Modul nicht abgeschaltet). Kontakte-Leserecht
 * verlangt der Import auch - wer diese Ansicht sieht, hat es.
 *
 * @param {object} contact
 * @param {((loaded: object) => void)|null} onLinked  bekommt den neu geladenen Kontakt
 */
function birthdayRowAction(contact, onLinked = null) {
  if (contact.birthday_id) {
    return mayOpenBirthdays() ? {
      id: 'contact-detail-birthday',
      label: t('contacts.showBirthday'),
      icon: 'cake',
      onClick: () => leaveDetailTo(birthdayHref(contact.birthday_id)),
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
function birthdaySuggestionRow(contact, onLinked = null) {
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
      onClick: ({ button } = {}) => linkContactToBirthday(contact, contact.suggested_birthday_id, { button, onLinked }),
    },
  };
}

/** Darf der Hinweis verknuepfen? `PUT /birthdays/:id` gehoert `calendar`. */
function mayLinkBirthday() {
  return !globalThis.window?.yuvomi?.isModuleDisabled?.('birthdays') && mayWritePath('/birthdays');
}

/**
 * Verknuepft den gleichnamigen Geburtstag mit diesem Kontakt und laedt den
 * Kontakt neu - danach traegt die Geburtstagszeile "In Geburtstagen anzeigen"
 * (samt Datum des Eintrags, wo der Kontakt keins hat), und der Hinweis ist weg.
 * Wie beim Anlegen zaehlt der neu gelesene Kontakt, nicht die Antwort.
 *
 * @returns {Promise<object|null>} der neu geladene Kontakt, oder null
 */
async function linkContactToBirthday(contact, birthdayId, { button = null, onLinked = null } = {}) {
  if (!mayLinkBirthday()) return null;
  if (button) button.disabled = true;
  try {
    await api.put(`/birthdays/${birthdayId}`, { contact_id: contact.id });
    const loaded = (await api.get(`/contacts/${contact.id}`)).data;
    if (!loaded?.birthday_id) throw new Error('birthday not linked');
    const i = state.contacts.findIndex((c) => c.id === contact.id);
    if (i !== -1) state.contacts[i] = { ...state.contacts[i], birthday_id: loaded.birthday_id };
    window.yuvomi?.showToast(t('contacts.linkedToBirthday'), 'success');
    onLinked?.(loaded);
    return loaded;
  } catch (err) {
    if (button?.isConnected) button.disabled = false;
    window.yuvomi?.showToast(errorSentence(err), 'danger');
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
async function addContactToBirthdays(contact, { button = null, onLinked = null } = {}) {
  if (!mayOpenBirthdayImport()) return null;
  if (button) button.disabled = true;
  try {
    await api.post('/birthdays/import', { contact_ids: [contact.id] });
    const loaded = (await api.get(`/contacts/${contact.id}`)).data;
    if (!loaded?.birthday_id) throw new Error('birthday not linked');
    const i = state.contacts.findIndex((c) => c.id === contact.id);
    if (i !== -1) state.contacts[i] = { ...state.contacts[i], birthday_id: loaded.birthday_id };
    window.yuvomi?.showToast(t('contacts.addedToBirthdays'), 'success');
    onLinked?.(loaded);
    return loaded;
  } catch (err) {
    if (button?.isConnected) button.disabled = false;
    window.yuvomi?.showToast(errorSentence(err), 'danger');
    return null;
  }
}

/**
 * Darf die Leseansicht zum Geburtstag springen? (Critique R21, D7) Dieselbe
 * Paarung wie beim Import unten: `/birthdays` gehoert `calendar`, und ein
 * haushaltweit abgeschaltetes Modul leitet der Router um - beides waere eine
 * Sackgasse hinter dem Knopf.
 */
function mayOpenBirthdays() {
  return !globalThis.window?.yuvomi?.isModuleDisabled?.('birthdays') && pathAccess('/birthdays') !== 'none';
}

/**
 * Darf der Import-Toast in den Geburtstags-Import springen? (#1348)
 *
 * DER SPRUNG FUEHRT IN EIN FREMDES MODUL. `/birthdays` gehoert `calendar`
 * (server/permissions.js), und am Ziel wartet ein Dialog, der
 * `POST /birthdays/import` schreibt. Dass diese Seite `contacts: write` hat,
 * sagt darueber nichts - `readOnly()` oben fragt das eigene Modul und saehe
 * das Ziel nie. Gefragt wird deshalb mit dem Pfad, den die Handlung schreibt
 * (Regel 1 in utils/module-access.js).
 *
 * Ohne die Frage bot der Toast zwei Sackgassen an: bei `calendar: read` ging
 * die Seite auf und der Dialog nicht (birthdays.js verwirft das Flag bei
 * `read`), bei `calendar: none` warf der Router auf `/`, und das Flag blieb in
 * der sessionStorage liegen. Ein haushaltweit abgeschaltetes Modul ist dieselbe
 * zweite Sackgasse - der Router leitet es genauso um -, deshalb steht diese
 * Frage mit hier, in derselben Paarung wie in utils/kitchen-transfer.js.
 */
function mayOpenBirthdayImport() {
  return !window.yuvomi?.isModuleDisabled?.('birthdays') && mayWritePath('/birthdays/import');
}

/**
 * Springt ins Geburtstagsmodul und öffnet dort direkt das Kandidaten-Modal.
 *
 * Der Riegel steht VOR dem Flag, als zweite Linie hinter dem Toast, der die
 * Aktion gar nicht erst anbietet: ein Toast lebt sechs Sekunden, und ein
 * Rechtewechsel kommt ohne Reload an. Ein Flag, dessen Seite nie rendert,
 * bliebe liegen und oeffnete den Dialog beim naechsten Besuch unaufgefordert.
 */
function openBirthdayImport() {
  if (!mayOpenBirthdayImport()) return;
  try { sessionStorage.setItem('yuvomi:birthdays:autoImport', '1'); } catch { /* egal */ }
  window.yuvomi?.navigate('/birthdays');
}

/**
 * Teilt die Kontakte in Happen zu hoechstens CONTACT_IMPORT_BATCH Eintraegen
 * und CONTACT_IMPORT_BYTES Bytes JSON. Ein einzelner Kontakt ist durch die
 * Feldgrenzen des Servers weit kleiner als die Byte-Grenze, bekommt aber zur
 * Not einen Happen fuer sich.
 * @param {any[]} list
 * @returns {{ batch: any[], contacts: any[] }[]}
 */
function importBatches(list) {
  const encoder = new TextEncoder();
  /** @type {{ batch: any[], contacts: any[] }[]} */
  const batches = [];
  let current = { batch: /** @type {any[]} */ ([]), contacts: /** @type {any[]} */ ([]) };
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
async function importParsedContacts(list) {
  if (readOnly()) return;
  let imported = 0;
  let withBirthday = 0;
  let lastName = null;
  let lastError = null;
  /** @type {any[]} */
  const failedList = [];
  // Eine Anfrage je Happen statt je Kontakt (#2906): einige hundert
  // Einzelanfragen liefen in das Limit von 300 pro Minute. Nacheinander, damit
  // ein grosser Import den Server nicht mit allen Happen zugleich belegt.
  for (const { batch, contacts } of importBatches(list)) {
    try {
      const res = await api.post('/contacts/import', { contacts });
      for (const created of res.data.created) {
        state.contacts.push(created);
        imported++;
        if (created.birthday) withBirthday++;
        lastName = created.name;
      }
      for (const failure of res.data.failed) {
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
function showImportResult({ imported, withBirthday, failedList, lastName, lastError }) {
  const failed = failedList.length;

  // Detail-Segmente im agreement-freien „phrase: n"-Muster (korrekt bei jeder Anzahl).
  const details = [];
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

  let message;
  let type;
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
  window.yuvomi?.showToast(message, type, action ? 6000 : 3000, action);
}

/**
 * Messflaeche: reine Markup-Funktionen und der Rechte-Helfer. Die
 * Nur-lesen-Regel (#1265 P1) ist eine Aussage ueber genau dieses Markup;
 * `state` steht mit darin, weil eine Liste ohne Kontakte und Kategorien sich
 * nicht stellen liesse. `openContactDetail` kommt mit, weil ihre Aussage KEIN
 * Markup ist: welche Aktionen die Detailansicht bekommt, sieht nur der, der
 * `openDetailView` die Optionen abnimmt.
 */
export const __test = {
  renderContactItem, contactsEmptyStateHtml, toolbarActionsHtml,
  // Re-Kritik 2026-09-28: die lesenden Eintraege des Kanon-Zeilenmenues.
  runContactMenuAction,
  // R8 H14: der Auswahlkreis als Programm.
  toggleContactSelection,
  openContactDetail, readOnly, state, buildContactForm,
  // R21 D7: der Weg zum Geburtstag (die Zeilen stehen unten).
  birthdayHref,
  // #2149: unverknuepft legt dieselbe Zeile den Geburtstag an.
  addContactToBirthdays,
  // R22 D7: der Hinweis "Ein Geburtstag heisst genauso" und sein Verknuepfen.
  linkContactToBirthday,
  // Der Import-Toast und sein Sprung (#1348): die Aussage ist ein Aufruf von
  // `showToast` und ein Flag in der sessionStorage, kein Markup.
  showImportResult, openBirthdayImport,
  // Liste + Detail: Karte und Zeilen der Detailspalte.
  contactCardEl, renderContactDetail,
  // R9 M12: die Karte auch im mobilen Blatt.
  mountContactCard,
  // Deep-Link gegen gemerkten Filter.
  dropFiltersForDeepLink,
  // R10 L8: nur belegte Kategorien bekommen einen Chip.
  filterCategoryKeys,
  // #1909: Speichern und Loeschen eines Kontakts, den es nicht mehr gibt.
  openContactModal, deleteContact, deleteSelected,
  // #1997: der vCard-Import schliesst nur seinen eigenen Dialog.
  openImportSelectionModal,
  // #2906: Happen nach Anzahl UND Groesse.
  importParsedContacts, CONTACT_IMPORT_BYTES,
  setContainerForTest(container) { _container = container; },
  // R21 S9b: Liste und Detail zeigen eine Nummer gleich.
  enhancePhones,
  // R22 D20: die Chipreihe und das Mausrad.
  wireWheelToRow,
};
