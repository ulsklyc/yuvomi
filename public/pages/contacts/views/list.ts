/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact } from '../types.ts';
import { stagger } from '/utils/stagger.ts';
import { t } from '/i18n.js';
import { popoverMenuHtml } from '/utils/popover-menu.ts';
import { emptyStateHTML, searchEmptyHTML } from '/utils/empty-state.ts';
import { copyAddress, mapsLink, openInMaps } from '/utils/maps.ts';
import { redrawList } from '/utils/list-motion.ts';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { catLabel, catSortIndex, catTintStyle, contactAvatar, isMemberContact, readOnly, shownName } from '../common.ts';
import { enhancePhones } from '../phones.ts';
import { renderCategoryFilters } from './filters.ts';

export function filterContacts() {
  let list = state.contacts;

  if (state.activeCategory) {
    list = list.filter((c) => c.category === state.activeCategory);
  }

  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    list = list.filter((c) =>
      c.name.toLowerCase().includes(q) ||
      shownName(c).toLowerCase().includes(q) ||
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
export function contactsEmptyStateHtml(filtered: boolean) {
  // Der EINE Leerzustand einer leeren Suche (R19): Begriff und Kategorie als
  // Chips, „Suche zuruecksetzen" hebt beide auf (reset-filters).
  if (filtered) {
    return html`${foreign(searchEmptyHTML({
      query: state.searchQuery,
      filters: state.activeCategory ? [catLabel(state.activeCategory)] : [],
      resetAttrs: { 'data-action': 'reset-filters' },
    }))}`;
  }
  const ro = readOnly();
  return html`${foreign(emptyStateHTML({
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
  }))}`;
}

export const CONTACT_ROW = '.contact-item[data-id]';

/* `motion: true` setzt, wer die DATEN geaendert hat (Kontakt angelegt,
 * gespeichert, geloescht, per "Rueckgaengig" zurueckgeholt): die neue Zeile
 * zieht auf, und was dadurch die Stelle wechselt, gleitet
 * (utils/list-motion.ts). Suche, Filter und Auswahlmodus zeichnen ohne
 * Bewegung neu - dort wechselt die Frage, nicht die Liste. */
export function renderList({ animate = false, motion = false } = {}) {
  // Die Zeilen stehen in `#contacts-rows`, damit die Chipreihe davor im Port
  // (`#contacts-list`) bei jedem Render stehen bleibt und mit wegscrollt.
  const container = state._container!.querySelector<HTMLElement>('#contacts-rows');
  if (!container) return;
  if (motion) redrawList(container, () => drawList(container, { animate }), { selector: CONTACT_ROW, keyAttr: 'data-id' });
  else drawList(container, { animate });
}

function drawList(container: HTMLElement, { animate = false } = {}) {
  // Die Chipreihe folgt den BELEGTEN Kategorien: ein neuer Kontakt in einer
  // bisher leeren Kategorie bringt ihren Chip mit, der letzte nimmt ihn mit.
  renderCategoryFilters();
  state._container!.querySelector('#contacts-list')?.removeAttribute('aria-busy');

  const contacts = filterContacts();

  // Ergebniszahl leise für Screenreader ansagen (Suche/Filter geben sonst
  // keine hörbare Rückmeldung über die Trefferzahl).
  const statusEl = state._container!.querySelector('#contacts-status');
  if (statusEl) {
    const n = contacts.length;
    statusEl.textContent = n === 0 ? t('contacts.noResultsTitle')
      : n === 1 ? t('contacts.countOne')
      : t('contacts.countMany', { count: n });
  }

  if (!contacts.length) {
    const filtered = Boolean(state.searchQuery || state.activeCategory);
    draw(container, contactsEmptyStateHtml(filtered));
    state._md?.refresh();
    return;
  }

  // Nach Kategorie gruppieren
  const groups: Record<string, Contact[]> = {};
  for (const c of contacts) {
    if (!groups[c.category]) groups[c.category] = [];
    groups[c.category].push(c);
  }

  // EIN LISTEN-GRUPPENKOPF (D8, Critique 2026-10-16): Versal-Mikro-Label ohne
  // Zeichen wie in Aufgaben und Einkauf. Das Kategorie-Zeichen davor war der
  // einzige Gruppenkopf der App mit Icon - jede Zeile darunter traegt es
  // ohnehin in ihrer Marke.
  draw(container, html`${Object.entries(groups)
    .sort(([a], [b]) => catSortIndex(a) - catSortIndex(b))
    .map(([cat, items]) => html`
      <div class="contact-group" style=${catTintStyle(cat)}>
        <h2 class="list-group__title contact-group__header">${catLabel(cat)}</h2>
        <div class="contact-group__list row-carrier">${items.map((c) => renderContactItem(c))}</div>
      </div>
    `)}`);

  // Entrance-Stagger nur beim echten Erst-Load — nicht bei jedem Such-/Filter-
  // Render (sonst flackert die Liste bei jeder Tastatureingabe).
  if (animate) stagger(container.querySelectorAll('.contact-item'), { host: container });
  enhancePhones(container);
  // Die Markierung der ausgewaehlten Zeile neu setzen. Ist ihr Kontakt weg
  // (geloescht) oder weggefiltert, faellt die Spalte auf den Leerzustand -
  // rechts stuende sonst ein Kontakt, den die Liste nicht mehr zeigt.
  state._md?.refresh();
}

// Meta-Zeile: Telefon (schrumpft nicht) · E-Mail (wird gekürzt), damit die
// Telefonnummer auf schmalem Viewport nie verschwindet.
function renderMeta(c: Contact) {
  if (!c.phone && !c.email) return nothing;
  // Rohwert steht im Markup UND in data-phone-raw: enhancePhones() ersetzt danach
  // nur den Anzeigetext (textContent) - der gespeicherte Wert bleibt unberührt.
  const phone = c.phone ? html`<span class="contact-item__meta-phone" data-phone-raw=${c.phone}>${c.phone}</span>` : nothing;
  const email = c.email ? html`<span class="contact-item__meta-email">${c.email}</span>` : nothing;
  const sep   = c.phone && c.email ? html`<span class="contact-item__meta-sep" aria-hidden="true">·</span>` : nothing;
  return html`<span class="contact-item__meta">${phone}${sep}${email}</span>`;
}

export function renderContactItem(c: Contact) {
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
    return html`
      <div class="list-row list-row--tight contact-item contact-item--select${selected ? ' contact-item--selected' : ''}" data-id=${c.id} data-md-id=${c.id}>
        <div class="contact-item__open list-row__main--interactive contact-item__select">
          <button type="button" class="select-circle${selected ? ' select-circle--on' : ''}" data-select=${c.id}
                  aria-pressed="${selected}" aria-label="${t('contacts.selectNamed', { name: shownName(c) })}" ?disabled=${isMemberContact(c)}>
            <i data-lucide="check" class="select-circle__check" aria-hidden="true"></i>
          </button>
          ${contactAvatar(c)}
          <span class="contact-item__body">
            <span class="contact-item__name">${shownName(c)}</span>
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
    ? html`<a href="tel:${c.phone}" data-phone-raw=${c.phone} class="row-action" aria-label="${t('contacts.callNamed', { name: shownName(c) })}">
         <i data-lucide="phone" aria-hidden="true"></i>
       </a>`
    : nothing;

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
    mapsLink(c.address) ? { action: 'contact-maps', id: c.id, icon: 'map-pin', label: t('contacts.mapsLabel') } : null,
    c.address ? { action: 'contact-copy-address', id: c.id, icon: 'copy', label: t('common.copyAddress') } : null,
    { action: 'contact-export', id: c.id, icon: 'download', label: t('contacts.exportLabel') },
    // Der EINE schreibende Eintrag dieses Menues. Die anderen - anrufen,
    // mailen, Karte, Adresse kopieren, Export - sind reines Lesen und bleiben; das Menue ist
    // deshalb auch bei `contacts: read` nie leer, und ein Knopf ohne Inhalt
    // entsteht hier nicht (anders als an der Abholzeile in waste.js).
    ...((!isMemberContact(c) && !readOnly())
      ? [{ separator: true }, { action: 'delete', id: c.id, icon: 'trash-2', label: t('common.delete'), danger: true }]
      : []),
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  return html`
    <div class="list-row list-row--tight contact-item" data-id=${c.id} data-md-id=${c.id}>
      <button type="button" class="contact-item__open list-row__main--interactive" data-open=${c.id} data-md-focus>
        ${contactAvatar(c)}
        <span class="contact-item__body">
          <span class="contact-item__name">${shownName(c)}</span>
          ${renderMeta(c)}
        </span>
      </button>
      <div class="row-actions contact-item__actions">
        ${callBtn}
        ${foreign(popoverMenuHtml({
          id: menuId,
          label: t('common.moreActionsNamed', { name: shownName(c) }),
          items: menuItems,
          triggerClass: 'row-action contact-more-menu__trigger',
        }))}
      </div>
    </div>
  `;
}

/**
 * Die lesenden Eintraege des Zeilenmenues (Mail, Karte, Export).
 *
 * Kanon-Eintraege sind Knoepfe, keine Links (utils/popover-menu.ts); die Ziele
 * sind dieselben wie in der Detailansicht. Liefert `false` fuer alles, was
 * nicht hierher gehoert - Loeschen bleibt im Schreib-Zweig der Liste, hinter
 * dem Riegel fuer `contacts: read`.
 *
 * Liefert, ob die Aktion hier behandelt wurde.
 */
export function runContactMenuAction(action: string, c: Contact | null) {
  if (!c) return false;
  if (action === 'contact-email' && c.email) {
    window.location.href = `mailto:${c.email}`;
    return true;
  }
  if (action === 'contact-maps' && c.address) {
    openInMaps(c.address);
    return true;
  }
  if (action === 'contact-copy-address' && c.address) {
    void copyAddress(c.address);
    return true;
  }
  if (action === 'contact-export') {
    window.open(`/api/v1/contacts/${c.id}/vcard`, '_blank', 'noopener');
    return true;
  }
  return false;
}
