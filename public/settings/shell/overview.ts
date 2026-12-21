/**
 * The overview on the settings root: one group per domain with a row per leaf, and its filter.
 */
import { t } from '/i18n.js';
import { searchEmptyEl } from '/utils/empty-state.js';
import {
  searchSettings,
  orderSettingsHits,
  settingsOptionUrl,
  settingsSectionUrl,
  settingsSheetsForDomain,
  settingsLeafLabel,
  settingsLeafDescription,
} from '../registry.ts';
import { createIcon, createLeafMark, hydrateIcons, createLink, resetSearchField } from './common.ts';

/**
 * EINE gruppierte Liste aller Blaetter - die Wurzel der Einstellungen UNTER der
 * Split-Schwelle (Kopfregel mobil, 2026-09-26; Critique A7 P1). Darueber ist
 * dieselbe Liste die Seitenleiste, und rechts steht ein Blatt (S3).
 *
 * DIE BEREICHSEBENE GIBT ES NICHT MEHR. Ein Deep-Link `?view=domain&domain=x`
 * (Breadcrumb, Rueckweg aus dem Blatt, alte Lesezeichen) landet auf derselben
 * Liste, gescrollt auf den Abschnitt - am Desktop auf dem ersten Blatt des
 * Bereichs.
 */
function createOverviewRow(entry, user) {
  const link = createLink(entry.path, 'settings-overview__row');
  link.dataset.leafId = entry.id;
  link.appendChild(createLeafMark(entry, 'settings-overview__row-mark'));

  const copy = document.createElement('span');
  copy.className = 'settings-overview__row-copy';

  const label = document.createElement('span');
  label.className = 'settings-overview__row-title';
  label.textContent = settingsLeafLabel(entry, t);

  const description = document.createElement('span');
  description.className = 'settings-overview__row-description';
  description.textContent = settingsLeafDescription(entry, t, user);

  copy.append(label, description);
  link.append(
    copy,
    createIcon('chevron-right', 'settings-overview__row-chevron'),
  );
  return link;
}

/** Id des Abschnitts eines Bereichs - Sprungziel der Deep-Links. */
function overviewSectionId(domainId) {
  return `settings-domain-${domainId}`;
}

export function renderOverview(content, domains, user) {
  const overview = document.createElement('section');
  overview.className = 'settings-overview';
  overview.setAttribute('aria-label', t('settings.navigationLabel'));

  // Trefferzahl der Kopf-Suche (Live-Region). Leer und versteckt, solange
  // nicht gesucht wird.
  const status = document.createElement('p');
  status.className = 'settings-overview__status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  overview.appendChild(status);

  for (const domain of domains) {
    const leaves = settingsSheetsForDomain(domain.id, user);
    if (!leaves.length) continue;

    const domainLabel = t(domain.labelKey);
    const section = document.createElement('section');
    section.className = 'settings-overview__section';
    section.id = overviewSectionId(domain.id);
    section.dataset.domainId = domain.id;

    const heading = document.createElement('h2');
    heading.className = 'settings-overview__heading';
    heading.id = `${section.id}-heading`;
    // Ohne Glyphe (R24): die Gruppe spricht wie in der Spalte und der
    // Seitenleiste, das Zeichen tragen ihre Blaetter.
    heading.textContent = domainLabel;
    section.setAttribute('aria-labelledby', heading.id);

    const list = document.createElement('div');
    list.className = 'settings-overview__list';
    for (const entry of leaves) list.appendChild(createOverviewRow(entry, user));

    section.append(heading, list);
    overview.appendChild(section);
  }

  // Treffer auf fruehere Blaetter (heute Abschnitte) und EINZELNE Optionen. Ein
  // eigener Abschnitt unter den Blaettern, gefuellt nur waehrend der Suche: die
  // Zeile nennt den Treffer und darunter sein Blatt, der Sprung landet an der
  // Stelle.
  const optionsSection = document.createElement('section');
  optionsSection.className = 'settings-overview__section settings-overview__section--options';
  optionsSection.hidden = true;
  const optionsHeading = document.createElement('h2');
  optionsHeading.className = 'settings-overview__heading';
  optionsHeading.id = 'settings-overview-options-heading';
  optionsHeading.textContent = t('settings.searchOptionsHeading');
  optionsSection.setAttribute('aria-labelledby', optionsHeading.id);
  const optionsList = document.createElement('div');
  optionsList.className = 'settings-overview__list';
  optionsSection.append(optionsHeading, optionsList);
  overview.appendChild(optionsSection);

  overviewUsers.set(overview, user);
  content.replaceChildren(overview);
  return overview;
}

/** Nutzer der gerenderten Wurzel - die Suche filtert nach seinen Rechten. */
const overviewUsers = new WeakMap();

/** Treffer auf einen Abschnitt oder eine Option: die Beschriftung, darunter ihr Blatt. */
function createOptionRow({ leaf, href, label }) {
  const link = createLink(href, 'settings-overview__row settings-overview__row--option');
  link.dataset.leafId = leaf.id;
  link.appendChild(createLeafMark(leaf, 'settings-overview__row-mark'));
  const copy = document.createElement('span');
  copy.className = 'settings-overview__row-copy';
  const title = document.createElement('span');
  title.className = 'settings-overview__row-title';
  title.textContent = label;
  const context = document.createElement('span');
  context.className = 'settings-overview__row-context';
  context.textContent = settingsLeafLabel(leaf, t);
  copy.append(title, context);
  link.append(copy, createIcon('chevron-right', 'settings-overview__row-chevron'));
  return link;
}

/**
 * Filtert die Liste der Wurzel nach der Kopf-Suche. Ein Abschnitt ohne Treffer
 * faellt mit weg, damit keine leeren Ueberschriften stehen bleiben; die Zahl
 * geht in die Live-Region, ein leeres Ergebnis nennt der geteilte Leerzustand.
 * Gesucht wird ueber dieselbe Funktion wie in der Seitenleiste (searchSettings).
 */
export function filterOverview(content, value) {
  const overview = content.querySelector('.settings-overview');
  if (!overview) return;
  const query = String(value ?? '').trim();
  const hits = searchSettings(query, { user: overviewUsers.get(overview), translate: t });
  const leafIds = new Set(hits.leaves.map((leaf) => leaf.id));
  const status = overview.querySelector('.settings-overview__status');
  for (const section of overview.querySelectorAll('.settings-overview__section:not(.settings-overview__section--options)')) {
    let visible = 0;
    for (const row of section.querySelectorAll('.settings-overview__row')) {
      const match = !query || leafIds.has(row.dataset.leafId);
      row.hidden = !match;
      if (match) visible += 1;
    }
    section.hidden = visible === 0;
  }

  const optionsSection = overview.querySelector('.settings-overview__section--options');
  const ordered = orderSettingsHits(hits, query, t);
  const extra = ordered
    .filter((hit) => hit.kind !== 'leaf')
    .map(({ kind, leaf, section, key, label }) => ({
      leaf,
      label,
      href: kind === 'section' ? settingsSectionUrl(leaf, section.id) : settingsOptionUrl(leaf, key),
    }));
  if (optionsSection) {
    const list = optionsSection.querySelector('.settings-overview__list');
    list.replaceChildren(...extra.map(createOptionRow));
    optionsSection.hidden = extra.length === 0;
    hydrateIcons(list);
    // Heisst eine Option so wie das Gesuchte und kein Blatt (Rang, R24), steht
    // ihr Abschnitt VOR den Blaettern: "passwort" zeigt zuerst "Passwort
    // aendern", nicht Konto und E-Mail (SMTP), die nur ihre Beschreibung traf.
    const firstLeaf = ordered.findIndex((hit) => hit.kind === 'leaf');
    const firstOther = ordered.findIndex((hit) => hit.kind !== 'leaf');
    const optionsFirst = firstOther >= 0 && (firstLeaf < 0 || firstOther < firstLeaf);
    const empty = emptyOf(overview);
    if (optionsFirst) {
      if (status) status.after(optionsSection);
      else overview.prepend(optionsSection);
    } else if (optionsSection.nextElementSibling !== empty) {
      overview.insertBefore(optionsSection, empty);
    }
  }

  if (!status) return;
  const count = hits.leaves.length + extra.length;
  // OHNE TREFFER DER LEERZUSTAND DER APP (R24, G6-Einst-P3-5) - wie in der
  // Seitenleiste; die Zahlzeile schweigt, der Leerzustand ist die Ansage.
  status.hidden = !query || count === 0;
  status.textContent = query && count ? t('settings.searchResults', { count }) : '';
  const empty = emptyOf(overview);
  empty.hidden = !query || count > 0;
  empty.replaceChildren(...(query && !count ? [searchEmptyEl({
    query,
    onReset: () => resetSearchField(document.getElementById('settings-search')),
  })] : []));
  if (query && !count) hydrateIcons(empty);
}

/** Der Platz des Leerzustands am Ende der Wurzel (legt ihn beim ersten Mal an). */
function emptyOf(overview) {
  let empty = overview.querySelector(':scope > .settings-overview__empty');
  if (!empty) {
    empty = document.createElement('div');
    empty.className = 'settings-overview__empty';
    empty.hidden = true;
    overview.appendChild(empty);
  }
  return empty;
}

/**
 * Scrollt die Wurzel auf den Abschnitt eines Bereichs (Deep-Link).
 *
 * NACH DEM ROUTER, NICHT IM RENDER: der Router setzt den Scrollport nach einer
 * Soft-Navigation erst NACH `update()` zurueck (router.js, Soft-Update) - ein
 * Sprung im Render waere sofort wieder kassiert.
 */
export function revealOverviewSection(content, domainId) {
  if (!domainId) return;
  setTimeout(() => {
    const section = content.querySelector(`#${overviewSectionId(domainId)}`);
    if (section?.isConnected) section.scrollIntoView({ block: 'start' });
  }, 0);
}
