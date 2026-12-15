/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { rowActionHtml } from '/utils/row-action.js';
import { renderAvatarStack } from '/components/user-multi-select.js';
import { flattenFolderTree } from '/shared/folder-tree.js';
import { categoryFacetCounts, folderFacetCounts, folderRowLead } from '/utils/document-facets.js';
import { docState, state } from '../state.ts';
import { readOnly } from '../access.ts';
import { CATEGORIES, categoryLabels, CATEGORY_ICONS } from '../common.ts';
import {
  matchesCategory,
  matchesPerson,
  folderSubtree,
  matchesFolder,
  expiringCount,
  isExpiringOrOverdue,
} from '../filters.ts';
import { documentSubject } from './card.ts';
import type { DocumentMember, FamilyDocument } from '../types.ts';

/** A row of the folder browser: the two fixed rows and the folders of the tree. */
interface FolderBrowserItem {
  id: string;
  name: string;
  icon: string;
  managed: boolean;
  depth: number;
  branch?: boolean;
  open?: boolean;
}

/** A person of the person filter: a subject of a document or a household member. */
type SubjectPerson = NonNullable<ReturnType<typeof documentSubject>> | DocumentMember;

// Facetten-Zähler: jede Achse zählt unter Berücksichtigung der jeweils ANDEREN
// Achse, aber nicht ihrer selbst. Dadurch führt kein sichtbarer Zähler ins Leere
// und die eigene Auswahl schrumpft die eigene Liste nicht auf einen Eintrag.
/** Der sichtbare Teil des Baums - zugeklappte Zweige bleiben aussen vor. */
function visibleFolderRows() {
  return flattenFolderTree(state.folders, { expanded: state.expanded });
}

/**
 * Der ganze Baum als flache Liste, unabhaengig vom Aufgeklappt-Zustand.
 * Fuer Auswahllisten: dort ist die Einrueckung die Auskunft ueber die Lage,
 * und ein zugeklappter Zweig darf keine Wahl verstecken.
 */
export function visibleAllFolderRows() {
  return flattenFolderTree(state.folders);
}

/**
 * Beschriftung eines Ordners in einer Auswahl: eingerueckt nach seiner Tiefe.
 * Mit geschuetzten Leerzeichen - gewoehnliche fasst eine <option> zusammen,
 * und der Unterordner stuende auf der obersten Ebene (Codex an #1994). EIN
 * Helfer fuer jede Ordner-Auswahl, auch fuer den Neuaufbau nach "gibt es nicht
 * mehr", damit beide nicht auseinanderlaufen.
 */
export function folderOptionLabel(row: { depth: number; folder: { name?: string } }): string {
  return `${'  '.repeat(row.depth)}${row.folder.name}`;
}

/* Beide Achsen zaehlen auch unter der Suche (Critique 2026-09-25, P2): bei
 * "Keine Treffer" standen links weiter die vollen Zahlen. Die Rechnung selbst
 * wohnt in utils/document-facets.js und laeuft dort als Programm. Die Person
 * gehoert zum Geltungsbereich beider Achsen (#1705), sonst fuehrt ein Zaehler ins
 * Leere. */
export function folderCounts(): Map<string, number> {
  return folderFacetCounts(state.allDocuments, state.folders, {
    query: state.query,
    inScope: (doc: FamilyDocument) => matchesCategory(doc) && matchesPerson(doc),
    subtreeOf: folderSubtree,
  });
}

function inCategoryScope(doc: FamilyDocument): boolean {
  return matchesFolder(doc) && matchesPerson(doc);
}

export function categoryCounts(): Map<string, number> {
  return categoryFacetCounts(state.allDocuments, { query: state.query, inScope: inCategoryScope });
}

/* WELCHE Chips stehen, entscheidet der Bestand, nicht die Suche: sonst sprangen
 * die Chips bei jedem Tastendruck heraus und herein, und die Zeile unter dem
 * Finger ordnete sich neu. Die ZAHL daran folgt der Suche (categoryCounts). */
export function presentCategories(): Map<string, number> {
  return categoryFacetCounts(state.allDocuments, { inScope: inCategoryScope });
}

// Nur belegte Kategorien werden zu Chips — 15 permanent sichtbare Filter, von
// denen die meisten ins Leere führen, sind Rauschen. Die gerade aktive Kategorie
// bleibt auch bei 0 stehen, damit sie einem beim Ansehen nicht wegspringt.
//
// "ALLE KATEGORIEN" TOENT, WENN ES GEWAEHLT IST. Die Reihe ist eine
// Einfachauswahl, und "Alle" ist darin eine Option wie jede andere: der aktive
// Chip beantwortet "wo bin ich" (DESIGN.md), und Toenung und `aria-pressed`
// folgen derselben Bedingung. Zwischen dem 2026-09-25 (Critique, P2) und der
// Angleichung am selben Abend war "Alle" hier ungetoent - optisch "aus",
// fuer den Screenreader "an", und als einzige Chipreihe der App anders als
// Notizen, Inventar, Kontakte und Vorrat.
export function renderCategoryChips(): void {
  const host = docState._container?.querySelector<HTMLElement>('#documents-category');
  if (!host) return;
  const counts = categoryCounts();
  const present = presentCategories();
  const visible = CATEGORIES.filter((category) => present.get(category) || category === state.category);
  const labels = categoryLabels();
  host.replaceChildren();
  // Eine Ansicht ohne ein einziges Dokument (das leere Archiv) bekommt keine
  // Facette: "Alle Kategorien 0" allein in der Spur sagte nur, was der
  // Leerzustand darunter schon sagt (Re-Critique 2026-09-25). Eine aktive
  // Kategorie bleibt stehen, damit man sie loesen kann.
  if (!state.allDocuments.length && !state.category) return;
  draw(host, html`
    <button type="button" class="filter-chip filter-chip--sm${!state.category ? ' filter-chip--active' : ''}" data-category="" aria-pressed="${!state.category}">
      ${t('documents.allCategories')}<span class="filter-chip__count">${counts.get('') || 0}</span>
    </button>
    ${visible.map((category) => html`
    <button type="button" class="filter-chip filter-chip--sm${state.category === category ? ' filter-chip--active' : ''}" data-category="${category}" aria-pressed="${state.category === category}">
      <i data-lucide="${CATEGORY_ICONS[category] || 'folder'}" class="icon-md" aria-hidden="true"></i>${labels[category]}<span class="filter-chip__count">${counts.get(category) || 0}</span>
    </button>`)}
  `);
  if (window.lucide) lucide.createIcons({ el: host });
}

/**
 * Die Kategorien als zweite Gruppe der aufklappbaren Auswahl (unter 768px, die
 * Regeln in documents.css). Dieselben Kategorien und Zaehler wie die Chips,
 * dieselbe Zeilen-Grammatik wie die Ordner darueber; die Zeile traegt
 * `data-category` wie der Chip, und die Wahl laeuft ueber denselben Weg.
 */
export function renderCategoryBrowser(): void {
  const host = docState._container?.querySelector<HTMLElement>('#documents-category-browser');
  if (!host) return;
  const counts = categoryCounts();
  const present = presentCategories();
  const labels = categoryLabels();
  const showCounts = state.allDocuments.length > 0;
  const treeHasFolders = visibleFolderRows().length > 0;
  const lead = folderRowLead({ managed: false }, treeHasFolders) === 'none'
    ? nothing : html`<span class="documents-folder-item__twisty documents-folder-item__twisty--leaf" aria-hidden="true"></span>`;
  const rows = [
    { id: '', name: t('documents.allCategories'), icon: 'shapes' },
    ...CATEGORIES.filter((category) => present.get(category) || category === state.category)
      .map((category) => ({ id: category, name: labels[category], icon: CATEGORY_ICONS[category] || 'folder' })),
  ];
  draw(host, html`${rows.map((row) => {
    const active = (state.category || '') === row.id;
    return html`
    <li class="list-row documents-folder-item${active ? ' documents-folder-item--active' : ''}">
      ${lead}
      <button class="documents-folder-item__select list-row__main--interactive" type="button" data-category="${row.id}" aria-current="${active ? 'true' : 'false'}">
        <span class="documents-folder-item__icon"><i data-lucide="${row.icon}" aria-hidden="true"></i></span>
        <span class="list-row__name documents-folder-item__name">${row.name}</span>
        ${showCounts ? html`<span class="documents-folder-item__count">${counts.get(row.id) || 0}</span>` : nothing}
      </button>
    </li>`;
  })}`);
  if (window.lucide) lucide.createIcons({ el: host });
  // Der Chip nennt am Telefon auch die gewaehlte Kategorie - die Chips, die
  // es sonst sagten, stehen dort nicht. Ohne gewaehlten Ordner steht sie
  // allein ("Schule" statt "Alle Dokumente · Schule"), sonst hinter dem Ordner.
  // Mit dem Zeichen der Kategorie: "Schule" heisst im Seed auch ein Ordner.
  const name = state.category ? (labels[state.category] ?? state.category) : '';
  const facet = docState._container!.querySelector<HTMLElement>('#documents-folder-chip-facet');
  if (facet) {
    facet.replaceChildren();
    if (name) {
      draw(facet, html`${state.folderId ? html`<span aria-hidden="true">·</span>` : nothing}<i data-lucide="${CATEGORY_ICONS[state.category] || 'folder'}" class="icon-md" aria-hidden="true"></i><span class="documents-folder-chip__facet-name">${name}</span>`);
      if (window.lucide) lucide.createIcons({ el: facet });
    }
  }
  const toggle = docState._container!.querySelector('#documents-folder-toggle');
  toggle?.toggleAttribute('data-category-active', Boolean(state.category));
  toggle?.toggleAttribute('data-category-only', Boolean(state.category) && !state.folderId);
}

// Ein einzelner Umschalt-Chip, gleiches Muster wie renderCategoryChips - nur ein
// Zustand statt einer Auswahlliste, weil es nur "an" oder "aus" gibt. Und
// dieselbe Regel: nur zeigen, wenn er irgendwohin fuehrt - direkt nach dem
// Anlegen des Features hat noch kein Dokument ein Ablaufdatum, und ein
// dauerhaft sichtbarer Filter, der ins Leere fuehrt, waere Rauschen wie bei
// den Kategorien oben. Der aktive Filter bleibt auch bei 0 stehen, aus
// demselben Grund wie dort - er soll waehrend der Benutzung nicht wegspringen.
export function renderExpiringChip(): void {
  const host = docState._container?.querySelector<HTMLElement>('#documents-expiring-filter');
  if (!host) return;
  const count = expiringCount();
  host.replaceChildren();
  // Sichtbar nach Bestand, gezaehlt unter der Suche - wie die Kategorien.
  const present = state.allDocuments.some((doc) => matchesCategory(doc) && matchesFolder(doc) && matchesPerson(doc) && isExpiringOrOverdue(doc));
  if (!present && !state.expiringSoon) return;
  draw(host, html`
    <button type="button" class="filter-chip filter-chip--sm${state.expiringSoon ? ' filter-chip--active' : ''}" data-expiring-toggle aria-pressed="${state.expiringSoon}" title="${t('documents.expiringFilterGroupLabel')}">
      <i data-lucide="calendar-clock" class="icon-md" aria-hidden="true"></i>${t('documents.expiringFilterLabel')}<span class="filter-chip__count">${count}</span>
    </button>
  `);
  if (window.lucide) lucide.createIcons({ el: host });
}

/**
 * `renderAvatarStack` liest `color` (user-multi-select.js); ein Haushaltsmitglied
 * trägt seine Farbe aber als `avatar_color` (DocumentMember, types.ts), anders als
 * ein dokument-stammender `SubjectPerson` (documentSubject), der schon `color`
 * heißt. Ohne diese Abbildung griff `safeHexColor(undefined)` und der Chip zeigte
 * die Fallback-Farbe statt der des Mitglieds (#3190).
 */
function personAvatarInput(person: SubjectPerson) {
  return {
    id: person.id,
    display_name: person.display_name,
    color: 'color' in person ? person.color : person.avatar_color ?? null,
    avatar_data: person.avatar_data ?? null,
  };
}

/** Die Personen, die im geladenen Bestand vorkommen, in der Haushaltsreihenfolge. */
function subjectPeople(): SubjectPerson[] {
  const people = new Map<number, SubjectPerson>();
  for (const doc of state.allDocuments) {
    const person = documentSubject(doc);
    if (person && !people.has(person.id)) people.set(person.id, person);
  }
  const rank = (person: SubjectPerson) => {
    const index = state.members.findIndex((member) => member.id === person.id);
    return index === -1 ? state.members.length : index;
  };
  return [...people.values()].sort((a, b) => rank(a) - rank(b));
}

/**
 * Der Personenfilter (#1705): EIN Chip mit Menue statt je Person ein Chip. Mit
 * fuenf Personen liefe die Spur auf dem Telefon sonst aus dem Bild, bevor die
 * erste Kategorie kommt. Sichtbar nach Bestand, wie Fristen und Kategorien; die
 * gewaehlte Person bleibt stehen, auch wenn sie im Archiv nicht vorkommt, sonst
 * gaebe es keinen Weg zurueck.
 */
export function renderPersonChip(): void {
  const host = docState._container?.querySelector<HTMLElement>('#documents-person-filter');
  if (!host) return;
  host.replaceChildren();
  const people = subjectPeople();
  if (!people.length && !state.personId) return;
  if (state.personId && !people.some((person) => person.id === state.personId)) {
    const member = state.members.find((person) => person.id === state.personId);
    if (member) people.push(member);
  }
  const chosen = people.find((person) => person.id === state.personId) ?? null;
  const label = t('documents.personFilterLabel');
  const check = (on: boolean) => html`<i data-lucide="check" class="icon-md popover-menu__item-check${on ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>`;
  const item = (id: number | string, text: string, on: boolean) => html`
    <button type="button" role="menuitemradio" aria-checked="${on}" class="popover-menu__item" data-person-choice="${id}">
      ${check(on)}<span>${text}</span>
    </button>`;
  draw(host, html`
    <button type="button" class="filter-chip filter-chip--sm popover-menu__trigger${chosen ? ' filter-chip--active' : ''}"
            popovertarget="documents-person-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${chosen ? `${label}: ${chosen.display_name}` : label}">
      ${chosen
        ? html`<span aria-hidden="true">${foreign(renderAvatarStack([personAvatarInput(chosen)], { size: 20, maxVisible: 1 }))}</span>`
        : html`<i data-lucide="user-round" class="icon-md" aria-hidden="true"></i>`}
      <span>${chosen?.display_name ?? label}</span>
      <i data-lucide="chevron-down" class="icon-sm" aria-hidden="true"></i>
    </button>
    <div class="popover-menu" id="documents-person-menu" popover role="menu" aria-label="${label}">
      ${item('', t('documents.personFilterAll'), !chosen)}
      ${people.map((person) => item(person.id, person.display_name, person.id === state.personId))}
    </div>
  `);
  if (window.lucide) lucide.createIcons({ el: host });
}

export function renderFolderBrowser(): void {
  const browser = docState._container!.querySelector<HTMLElement>('#documents-folder-browser');
  if (!browser) return;
  const counts = folderCounts();
  // Neun Nullen im leeren Archiv waren Rauschen (Re-Critique 2026-09-25): ohne
  // ein Dokument in dieser Ansicht traegt keine Zeile einen Zaehler.
  const showCounts = state.allDocuments.length > 0;
  /* Zwei feste Zeilen, dann der Baum (#785).
   *
   * `depth` ruecken die Zeilen ein, `branch` sagt, ob ein Pfeil davorsteht.
   * Die beiden festen Zeilen sind KEINE Ordner und tragen deshalb weder das
   * eine noch das andere - "alle Dokumente" ist kein Vorfahre von irgendwas.
   */
  const items: FolderBrowserItem[] = [
    { id: '', name: t('documents.allDocuments'), icon: 'folders', managed: false, depth: 0 },
    { id: '__none', name: t('documents.noFolder'), icon: 'folder-x', managed: false, depth: 0 },
    ...visibleFolderRows().map((row) => ({
      id: String(row.folder.id),
      name: row.folder.name,
      // Ein Ordner mit Inhalt sieht anders aus als einer ohne - dieselbe
      // Auskunft, die ein Dateibrowser ueber sein Ordnersymbol gibt.
      icon: row.children.length && state.expanded.has(row.folder.id) ? 'folder-open' : 'folder',
      managed: true,
      depth: row.depth,
      branch: row.children.length > 0,
      open: state.expanded.has(row.folder.id),
    })),
  ];
  const treeHasFolders = items.some((item) => item.managed);
  browser.replaceChildren();
  /* Die geteilte Zeilen-Grammatik statt einer nachgebauten: `.documents-folder-item`
   * mass 44px min-height, 8px gap, 10px Radius und kappte den Namen mit Ellipse,
   * waehrend `.list-row` 48 / 12 / 0 und `overflow-wrap: anywhere` fuehrt -
   * `/documents` war die einzige Route der App mit NULL `.list-row`-Elementen
   * (Critique 2026-08-13). Der Traeger ist jetzt `.row-carrier`, der die Flaeche
   * und die Trennlinien per `+`-Kombinator stellt, statt sie hier nachzubauen. */
  draw(browser, html`${items.map((item) => {
    const active = String(state.folderId) === item.id;
    /* DER PFEIL IST EIN EIGENER KNOPF, KEIN KLICK AUF DIE ZEILE. Aufklappen
     * und Hineingehen sind zwei verschiedene Absichten: wer den Inhalt von
     * "Wohnung" sehen will, klickt den Namen; wer nur wissen will, was
     * darunter liegt, klappt auf, ohne die Ansicht rechts zu wechseln. In
     * einen Knopf gelegt kann man das eine nicht ohne das andere.
     *
     * Ordner ohne Kinder bekommen einen leeren Platzhalter statt gar nichts -
     * sonst springen die Namen einer Geschwisterreihe um die Pfeilbreite
     * gegeneinander, je nachdem wer Kinder hat. Die festen Zeilen bekommen
     * denselben Platz, sobald ein Baum da ist (folderRowLead). */
    const lead = folderRowLead(item, treeHasFolders);
    const twisty = lead === 'none' ? nothing : (lead === 'toggle'
      ? html`<button class="documents-folder-item__twisty" type="button" data-folder-toggle="${item.id}"
                 aria-expanded="${item.open ? 'true' : 'false'}"
                 aria-label="${item.open ? t('documents.folderCollapse', { name: item.name }) : t('documents.folderExpand', { name: item.name })}">
           <i data-lucide="chevron-right" aria-hidden="true"></i>
         </button>`
      : html`<span class="documents-folder-item__twisty documents-folder-item__twisty--leaf" aria-hidden="true"></span>`);

    // `--folder-depth` ist eine Zahl aus dem Baum (flattenFolderTree), kein freier Text.
    return html`
    <li class="list-row documents-folder-item ${active ? 'documents-folder-item--active' : ''} ${item.managed ? 'documents-folder-item--managed' : ''}"
        style="--folder-depth:${item.depth}">
      ${twisty}
      <button class="documents-folder-item__select list-row__main--interactive" type="button" data-folder-select="${item.id}" aria-current="${active ? 'true' : 'false'}">
        <span class="documents-folder-item__icon"><i data-lucide="${item.icon}" aria-hidden="true"></i></span>
        <span class="list-row__name documents-folder-item__name" title="${item.name}">${item.name}</span>
        ${showCounts ? html`<span class="documents-folder-item__count">${counts.get(item.id) || 0}</span>` : nothing}
      </button>
      ${item.managed && !readOnly() ? html`
      ${foreign(rowActionHtml({ icon: 'ellipsis', className: 'documents-folder-item__menu', label: t('documents.folderActionsFor', { name: item.name }), attrs: { 'data-folder-menu': item.id, title: t('documents.folderActionsFor', { name: item.name }), 'aria-haspopup': 'menu', 'aria-expanded': 'false' } }))}` : nothing}
    </li>`;
  })}`);
  if (window.lucide) lucide.createIcons({ el: browser });

  // Der Auslöser trägt den Ordner, in dem man steht - unterhalb Tablet ist er
  // die einzige sichtbare Zeile der Auswahl.
  const toggleLabel = docState._container?.querySelector<HTMLElement>('.documents-folder-browser__toggle-label');
  if (toggleLabel) {
    toggleLabel.textContent = items.find((i) => String(state.folderId) === i.id)?.name ?? items[0].name;
  }
  // Ein gewaehlter Ordner ist ein aktiver Filter: der Chip traegt den Aktivton.
  docState._container?.querySelector('#documents-folder-toggle')
    ?.toggleAttribute('data-folder-active', Boolean(state.folderId));
}

// Rand-Fade horizontal scrollender Leisten: geteilte has-fade-*-Konvention via
// wireScrollFade (utils/ux.js, Audit F-06) — Re-Render triggert dessen
// MutationObserver, daher hier keine manuellen Update-Aufrufe mehr.
