/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { Contact, ContactAddress, OnBirthdayLinked } from '../types.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { openDetailView } from '/components/detail-view/index.ts';
import { t } from '/i18n.js';
import { externalHref } from '/utils/html.ts';
import { copyAddress, mapsLink } from '/utils/maps.ts';
import { rowActionEl } from '/utils/row-action.ts';
import { birthDateText } from '/utils/birth-date.ts';
import { draw } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { catByKey, catLabel, categoryIconName, contactAvatar, contactById, isMemberContact, readOnly, shownName } from '../common.ts';
import { enhanceDetailPhones } from '../phones.ts';
import { birthdayRowAction, birthdaySuggestionRow } from '../birthday-link.ts';
import { deleteContact } from '../delete.ts';
import { buildContactForm, fetchFullContact, openContactModal } from '../dialogs/contact-form.ts';

type DetailView = ReturnType<typeof openDetailView>;
/** An action of the footer; detail-view.ts hands every onClick its `close`. */
interface DetailAction {
  onClick?: (ctx: { close: (opts?: { force?: boolean }) => Promise<unknown> }) => unknown;
  [field: string]: unknown;
}

/** Der bisherige Weg unter der Schwelle: die Leseansicht als Sheet/Modal. */
export function openContactById(id: string | number | null | undefined): void {
  const c = contactById(id);
  if (c) openContactDetail(c);
}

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
interface LinkEntry { href?: string | null; text: string; sub?: string; phoneRaw?: string; external?: boolean; copy?: boolean }

function contactLinksNode(entries: LinkEntry[]): HTMLElement | null {
  // Leere Gruppe → kein Knoten. rowMarkup wirft die Zeile dann selbst weg;
  // ein leeres <div> wäre ein gültiges Element und ließe eine Zeile mit
  // Beschriftung und ohne Wert stehen.
  if (!entries.length) return null;

  const wrap = document.createElement('div');
  wrap.className = 'contact-detail__values';
  entries.forEach(({ href, text, sub, phoneRaw, external, copy }) => {
    const line = document.createElement('div');
    line.className = 'contact-detail__value';

    // Ohne sicheres Ziel (eine Website ohne http(s), etwa aus einer vCard)
    // steht der Wert als Text da statt als Link.
    const a = document.createElement(href ? 'a' : 'span');
    if (href) {
      a.className = 'contact-detail__link';
      (a as HTMLAnchorElement).href = href;
    }
    a.textContent = text;
    // enhancePhones() ersetzt danach nur den Anzeigetext; der Rohwert im href
    // und im data-Attribut bleibt unberührt.
    if (phoneRaw) a.dataset.phoneRaw = phoneRaw;
    if (external && href) { (a as HTMLAnchorElement).target = '_blank'; (a as HTMLAnchorElement).rel = 'noopener'; }
    line.appendChild(a);

    if (sub) {
      const s = document.createElement('span');
      s.className = 'contact-detail__sub';
      s.textContent = sub;
      line.appendChild(s);
    }
    if (copy) {
      line.appendChild(rowActionEl({
        icon: 'copy',
        label: t('common.copyAddressNamed', { address: text }),
        action: 'copy-address',
        onClick: () => copyAddress(text),
      }));
    }
    wrap.appendChild(line);
  });
  return wrap;
}

/** Strukturierte Adresse zu einer Zeile. Fehlende Teile fallen weg. */
function formatAddress(a: ContactAddress | string): string {
  if (typeof a === 'string') return a;
  return [
    a.street,
    [a.postalCode, a.city].filter(Boolean).join(' '),
    [a.state, a.country].filter(Boolean).join(', '),
  ].filter(Boolean).join(', ');
}

// 'other' ist der neutrale Server-Default und trägt keine Information - als
// Untertitel gelesen behauptet er eine Einordnung, die niemand vorgenommen hat.
const mvSubLabel = (label: string | null | undefined): string => (!label || label === 'other' ? '' : label);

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
export function renderContactDetail(
  contact: Contact,
  { onBirthdayLinked = null }: { onBirthdayLinked?: OnBirthdayLinked | null } = {},
): Array<object | null> {
  // Solange der Einzelabruf läuft, speist der Legacy-Einzelwert die Gruppe -
  // besser eine Nummer sofort als drei nach dem Roundtrip.
  const phones = contact.phones?.length
    ? contact.phones
    : (contact.phone ? [{ value: contact.phone, label: '' }] : []);
  const emails = contact.emails?.length
    ? contact.emails
    : (contact.email ? [{ value: contact.email, label: '' }] : []);
  const addresses = (contact.addresses?.length
    ? contact.addresses.map((a) => ({ text: formatAddress(a), sub: mvSubLabel(typeof a === 'string' ? '' : a.label) }))
    : (contact.address ? [{ text: contact.address, sub: '' }] : [])
  ).filter((a) => a.text);

  // Beschreibungs-Objekte, keine fertigen Zeilen: bodyMarkup schickt sie
  // selbst durch rowMarkup und wirft dabei alles ohne Wert weg. Deshalb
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
        ...mapsLink(a.text), text: a.text, sub: a.sub, copy: true,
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
        ? birthDateText(contact.birthday, contact.birthday_year_unknown as number | boolean)
        : birthDateText(contact.birthday_link_date ?? null, contact.birthday_link_year_unknown as number | boolean),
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
    { icon: categoryIconName(contact.category), label: t('contacts.categoryLabel'), value: catLabel(contact.category) || '' },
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
export function openContactDetail(contact: Contact, { inPane = null }: { inPane?: HTMLElement | null } = {}) {
  let full = contact;
  // `view` wird weiter unten synchron zugewiesen, dieser Callback läuft
  // frühestens im nächsten Microtask - der Optional-Chain ist trotzdem da,
  // damit die Reihenfolge nicht stillschweigend zur Voraussetzung wird.
  let view: DetailView | null = null;
  let card: HTMLElement | null = null;
  // #2149: ist der Geburtstag angelegt, zeigt dieselbe Zeile "Anzeigen" und
  // bekommt den Fokus, den der ersetzte Knopf mitnahm.
  const detailOptions = {
    onBirthdayLinked: (loaded: Contact) => {
      if (!refresh(loaded)) return;
      const root = inPane ?? document;
      root.querySelector<HTMLElement>('#contact-detail-birthday')?.focus();
    },
  };
  const ready = fetchFullContact(contact).then((loaded) => { refresh(loaded); });
  function refresh(loaded: Contact): boolean {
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

  const actions: DetailAction[] = [{
    id: 'contact-detail-export',
    label: t('contacts.exportLabel'),
    icon: 'download',
    // Selten gesucht, darum im Mehr-Menue des Fusses mit Wort (R24).
    more: true,
    onClick: () => window.open(`/api/v1/contacts/${contact.id}/vcard`, '_blank', 'noopener'),
  }];

  // Aktive Haushaltsmitglieder werden über die Familie verwaltet, nicht hier
  // - die Liste blendet ihren Löschen-Eintrag aus demselben Grund aus. Und bei
  // `contacts: read` faellt er ueberall weg: die Ansicht bleibt als LESEWEG
  // vollstaendig (Nummern, Mail, Adresse, Export), sie bietet nur nichts mehr
  // an, was der Server abweisen wuerde.
  if (!isMemberContact(contact) && !readOnly()) {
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
          if (neighbour) state._md?.select(neighbour, { history: 'replace', focus: 'row' });
          else state._container?.querySelector<HTMLElement>('#contacts-search')?.focus();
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
    title: shownName(contact),
    key: `contact:${contact.id}`,
    size: 'md',
    pane: inPane ?? undefined,
    sections: renderContactDetail(full, detailOptions),
    actions,
    // OHNE SCHREIBRECHT KEIN „BEARBEITEN" IM KOPF. `openDetailView` setzt die
    // Kopf-Aktion genau dann, wenn dieser Schluessel steht (detail-view.ts) -
    // weglassen ist hier also die ganze Antwort, und die Leseansicht bleibt
    // unveraendert stehen.
    edit: readOnly() ? undefined : {
      label: t('common.edit'),
      title: t('contacts.editContact'),
      // Bearbeiten ist ueberall die Hauptaktion am Ende des Fusses - im
      // Blatt, im Popover und in der Detailspalte (R19, withPrimaryEdit).
      ready,
      mount: (panel: HTMLElement, pane: HTMLElement) => {
        const form = buildContactForm({ mode: 'edit', contact: full });
        draw(pane, form.content, 'beforeend');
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
export function mountContactCard(
  contact: Contact,
  inPane: HTMLElement | null,
  root: Document = document,
): HTMLElement | null {
  const card = contactCardEl(contact);
  if (inPane) {
    const head = inPane.querySelector('.split-view__detail-head');
    if (!head) return null;
    head.after(card);
  } else {
    const pane = root.getElementById('shared-modal-overlay')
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
 * kommt aus `contactAvatar`, einer lit-Vorlage, die jeden Wert als Text bindet.
 */
export function contactCardEl(c: Contact): HTMLElement {
  const card = document.createElement('div');
  card.className = 'contact-card';
  // Der Kategorie-Ton wie an der Gruppe der Liste (catTintStyle): die Karte
  // steht ausserhalb jeder Gruppe und setzt ihn deshalb selbst.
  const color = catByKey(c.category)?.color;
  if (color) {
    card.style.setProperty('--cat', color);
    card.style.setProperty('--cat-ink', 'var(--color-ink-on-vivid)');
  }
  draw(card, contactAvatar(c), 'beforeend');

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
  interface CardAction { href: string; icon: string; label: string; phoneRaw?: string; external?: boolean }
  const maps = mapsLink(address);
  const actions = ([
    phone && { href: `tel:${phone}`, icon: 'phone', label: t('contacts.callLabel'), phoneRaw: phone },
    email && { href: `mailto:${email}`, icon: 'mail', label: t('contacts.emailActionLabel') },
    maps && { ...maps, icon: 'map-pin', label: t('contacts.mapsLabel') },
  ] as Array<CardAction | '' | null | undefined>).filter((x): x is CardAction => !!x);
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
function neighbourRowId(id: number): string | null {
  const rows = [...(state._container?.querySelectorAll<HTMLElement>('#contacts-rows [data-md-id]') ?? [])];
  const index = rows.findIndex((row) => row.dataset.mdId === String(id));
  if (index === -1) return null;
  return (rows[index + 1] ?? rows[index - 1])?.dataset.mdId ?? null;
}
