/**
 * The navigation column of the settings shell: the list of leaves, its search, the index of domains and the skip link to the sheet.
 */
import { t } from '/i18n.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { searchEmptyEl } from '/utils/empty-state.js';
import {
  searchSettings,
  orderSettingsHits,
  settingsOptionUrl,
  settingsSectionUrl,
  settingsSheetsForDomain,
  settingsLeafLabel,
} from '../registry.ts';
import { createLeafMark, hydrateIcons, createLink, resetSearchField } from './common.ts';

function createNavigationLink(entry, activeLeaf) {
  const link = createLink(entry.path, 'settings-shell__navigation-link');
  link.dataset.leafId = entry.id;
  link.append(
    createLeafMark(entry, 'settings-shell__navigation-link-icon'),
    document.createTextNode(settingsLeafLabel(entry, t)),
  );
  if (entry.id === activeLeaf?.id) {
    link.classList.add('settings-shell__navigation-link--active');
    link.setAttribute('aria-current', 'page');
  }
  return link;
}

/**
 * Ein Treffer der Seitenleisten-Suche: Zeichen des Blatts, der Name und darunter
 * der Ort. Fuer ein Blatt ist der Ort sein Bereich, fuer einen Abschnitt oder
 * eine Option ihr Blatt - ohne die Gruppen fehlt sonst, WO der Treffer liegt.
 */
function createNavigationResult({ entry, href, label, context, activeLeaf, exact = true }) {
  const item = document.createElement('li');
  const link = createLink(href, 'settings-shell__navigation-link settings-shell__navigation-result');
  link.dataset.leafId = entry.id;
  if (exact && entry.id === activeLeaf?.id) {
    link.classList.add('settings-shell__navigation-link--active');
    link.setAttribute('aria-current', 'page');
  }
  const text = document.createElement('span');
  text.className = 'settings-shell__navigation-result-text';
  const name = document.createElement('span');
  name.textContent = label;
  const hint = document.createElement('span');
  hint.className = 'settings-shell__navigation-result-domain';
  hint.textContent = context;
  text.append(name, hint);
  link.append(createLeafMark(entry, 'settings-shell__navigation-link-icon'), text);
  item.appendChild(link);
  return item;
}

/**
 * Suchfeld der Seitenleiste - AN DER LISTENKANTE (S3): am Desktop ist die
 * Seitenleiste die Liste der Liste-+-Detail-Form, und ihre Suche filtert
 * genau diese Liste. Seit 2026-09-26 findet sie auch die EINZELNE Option
 * (registry.js `options`, searchSettings) und seit R10 die frueheren Blaetter,
 * die heute Abschnitte sind ("Feed-Abos"). Dieselbe Suche wie in der Wurzel,
 * in anderer Anordnung; das geteilte Suchfeld der Shell (renderPageSearch).
 */
function createNavigationSearch(navigation, domains, user, activeLeaf) {
  const domainLabels = new Map(domains.map((domain) => [domain.id, t(domain.labelKey)]));

  navigation.insertAdjacentHTML('afterbegin', renderPageSearch({
    id: 'settings-navigation-search',
    label: t('settings.searchLabel'),
    placeholder: t('search.placeholder'),
    clearLabel: t('common.searchClear'),
    className: 'settings-shell__navigation-search',
  }));
  const field = navigation.firstElementChild;

  const results = document.createElement('ul');
  results.className = 'settings-shell__navigation-list settings-shell__navigation-results';
  results.hidden = true;

  const status = document.createElement('p');
  status.className = 'settings-shell__navigation-status';
  status.setAttribute('role', 'status');
  status.hidden = true;

  const groups = () => navigation.querySelectorAll('.settings-shell__navigation-group');

  const applyFilter = (value) => {
    const query = String(value ?? '').trim();
    const searching = query.length > 0;

    for (const group of groups()) group.hidden = searching;
    results.hidden = !searching;
    status.hidden = !searching;

    if (!searching) {
      results.replaceChildren();
      empty.replaceChildren();
      empty.hidden = true;
      status.textContent = '';
      return;
    }

    const hits = searchSettings(query, { user, translate: t });
    // Wer so heisst wie das Gesuchte, steht vorn (orderSettingsHits, R24).
    results.replaceChildren(...orderSettingsHits(hits, query, t).map((hit) => createNavigationResult(
      hit.kind === 'leaf'
        ? { entry: hit.leaf, href: hit.leaf.path, label: hit.label, context: domainLabels.get(hit.leaf.domainId) ?? '', activeLeaf }
        : {
          entry: hit.leaf,
          href: hit.kind === 'section' ? settingsSectionUrl(hit.leaf, hit.section.id) : settingsOptionUrl(hit.leaf, hit.key),
          label: hit.label,
          context: settingsLeafLabel(hit.leaf, t),
          activeLeaf,
          exact: false,
        },
    )));
    hydrateIcons(results);

    const count = hits.leaves.length + hits.sections.length + hits.options.length;
    // OHNE TREFFER DER LEERZUSTAND DER APP (Critique R24, G6-Einst-P3-5): hier
    // stand der nackte Satz "Keine Ergebnisse gefunden." - jede andere Suche
    // nennt den Begriff und bietet "Suche zuruecksetzen" (searchEmptyEl). Er
    // ist selbst die Live-Region (`role="status"`), die Zahlzeile schweigt.
    status.textContent = count ? t('settings.searchResults', { count }) : '';
    status.hidden = !count;
    empty.hidden = Boolean(count);
    empty.replaceChildren(...(count ? [] : [searchEmptyEl({
      query,
      className: 'settings-shell__navigation-empty-state',
      onReset: () => resetSearchField(navigation.querySelector('#settings-navigation-search')),
    })]));
    if (!count) hydrateIcons(empty);
  };

  const empty = document.createElement('div');
  empty.className = 'settings-shell__navigation-empty';
  empty.hidden = true;

  field.after(status, results, empty);
  wirePageSearch(navigation, { id: 'settings-navigation-search', delay: 0, onQuery: applyFilter });
}

/**
 * DIE LISTE DER LISTE-+-DETAIL-FORM (S3): alle Blaetter, nach Bereichen
 * gruppiert, ohne Akkordeon. Bis R10 war die Seitenleiste ein Akkordeon mit
 * genau einem offenen Bereich - bei drei Bereichen und 26 Blaettern ist die
 * ganze Liste kuerzer als die Suche nach dem richtigen Aufklapper (Apples
 * Systemeinstellungen zeigen sie ebenso offen).
 */
export function createNavigation(domains, user, activeLeaf) {
  const navigation = document.createElement('nav');
  navigation.className = 'settings-shell__navigation';
  navigation.setAttribute('aria-label', t('settings.navigationLabel'));

  for (const domain of domains) {
    const group = document.createElement('section');
    group.className = 'settings-shell__navigation-group';
    group.dataset.domainId = domain.id;
    if (domain.id === activeLeaf?.domainId) {
      group.classList.add('settings-shell__navigation-group--active');
    }

    const heading = document.createElement('h2');
    heading.className = 'settings-shell__navigation-heading';
    heading.id = `settings-navigation-${domain.id}`;
    heading.textContent = t(domain.labelKey);
    group.setAttribute('aria-labelledby', heading.id);

    const list = document.createElement('ul');
    list.className = 'settings-shell__navigation-list';
    for (const entry of settingsSheetsForDomain(domain.id, user)) {
      const item = document.createElement('li');
      item.appendChild(createNavigationLink(entry, activeLeaf));
      list.appendChild(item);
    }

    group.append(heading, list);
    navigation.appendChild(group);
  }

  createNavigationSearch(navigation, domains, user, activeLeaf);
  navigation.prepend(createSheetSkipLink());
  navigation.appendChild(createNavigationIndex(navigation, domains));
  return navigation;
}

/**
 * DIE BEREICHE ALS WEG, WENN DIE LISTE UEBERLAEUFT (R22, D13; Critique a5).
 * 29 Eintraege in drei Gruppen: bei 1280x800 stand "Module" unter der Falz,
 * und die Leiste scrollt fuer sich ohne sichtbaren Balken - sie sah aus wie
 * vollstaendig. Kein Umbau der Liste: am unteren Rand klebt eine Zeile mit
 * den drei Gruppennamen, ein Tipp scrollt die Leiste zur Gruppe, die Gruppe
 * am oberen Rand ist markiert. Nur, solange die Liste ueberlaeuft und nicht
 * gesucht wird (settings.css, `--overflowing`).
 */
function createNavigationIndex(navigation, domains) {
  const index = document.createElement('div');
  index.className = 'settings-shell__navigation-index';
  index.setAttribute('role', 'group');
  index.setAttribute('aria-label', t('search.goTo'));
  const buttons = domains.map((domain) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-shell__navigation-index-item';
    button.dataset.domainId = domain.id;
    button.textContent = t(domain.labelKey);
    button.addEventListener('click', () => {
      const group = navigation.querySelector(`.settings-shell__navigation-group[data-domain-id="${domain.id}"]`);
      if (!group) return;
      const search = navigation.querySelector('.settings-shell__navigation-search');
      const covered = search ? search.getBoundingClientRect().bottom - navigation.getBoundingClientRect().top : 0;
      navigation.scrollTop += group.getBoundingClientRect().top - navigation.getBoundingClientRect().top - Math.max(0, covered);
    });
    return button;
  });
  index.append(...buttons);

  // Welche Gruppe steht oben? Die letzte, deren Kopf die Suchkante erreicht hat.
  const markCurrent = () => {
    const search = navigation.querySelector('.settings-shell__navigation-search');
    const edge = (search ?? navigation).getBoundingClientRect().bottom + 1;
    let current = null;
    // MARKIERT IST, WAS MAN SIEHT (R23 S10, Critique G6 P3 "Index-Zeile
    // markiert falsch"). Gezaehlt wurde die Gruppe, deren Kopf die Suchkante
    // erreicht hatte: mit dem Blatt "Kalender-Synchronisation" offen standen
    // Haushalt und Module im Bild, markiert war "Konto", von dem oben eine
    // halbe Zeile hereinragte. Jetzt: vor dem ersten eigenen Scrollen die
    // Gruppe des offenen Blatts (die Leiste hat sich zu ihm gedreht), danach
    // die Gruppe ueber dem oberen Drittel des sichtbaren Teils, ganz oben die
    // erste und am Ende der Liste die letzte - deren Kopf erreicht die Kante nie.
    const active = !userScrolled && navigation.querySelector('.settings-shell__navigation-link--active');
    const own = active?.closest?.('.settings-shell__navigation-group')?.dataset.domainId;
    const bottom = navigation.getBoundingClientRect().bottom;
    const line = edge + (bottom - edge) / 3;
    const atEnd = navigation.scrollTop > 0
      && navigation.scrollTop + navigation.clientHeight >= navigation.scrollHeight - 2;
    for (const group of navigation.querySelectorAll('.settings-shell__navigation-group')) {
      const top = group.getBoundingClientRect().top;
      if (top <= line || !current || (atEnd && top < bottom)) current = group.dataset.domainId;
    }
    if (navigation.scrollTop <= 0) current = navigation.querySelector('.settings-shell__navigation-group')?.dataset.domainId ?? current;
    if (own) current = own;
    for (const button of buttons) button.classList.toggle('is-current', button.dataset.domainId === current);
  };
  const syncOverflow = () => {
    if (!navigation.isConnected) return;
    const was = navigation.classList.contains('settings-shell__navigation--overflowing');
    const now = navigation.scrollHeight > navigation.clientHeight + 2;
    navigation.classList.toggle('settings-shell__navigation--overflowing', now);
    // Erscheint die Zeile, verdeckt sie unten eine Zeile: der aktive Eintrag
    // bleibt sichtbar.
    if (now && !was) revealActiveNavigationLink(navigation);
    markCurrent();
  };
  // Erst eine Geste in der Leiste loest die Markierung vom offenen Blatt.
  let userScrolled = false;
  const byUser = () => { userScrolled = true; };
  for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) navigation.addEventListener(type, byUser, { passive: true });
  navigation.addEventListener('scroll', markCurrent, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(syncOverflow).observe(navigation);
  requestAnimationFrame(syncOverflow);
  return index;
}

/**
 * DIE SPRUNGMARKE ZUM BLATT (R20, Re-Critique 2026-10-17 A5, Sam). Am Desktop
 * standen vor dem ersten Feld eines Blatts 30 Tab-Stopps: die Suche und alle
 * Eintraege der Seitenleiste. Dasselbe Muster wie „Zum Inhalt springen" der
 * Shell und „Zu den Dokumenten": `.sr-only`, sichtbar nur bei Tastaturfokus
 * (layout.css, `.sr-only:focus-visible`), als ERSTER Stopp der Leiste.
 * Kein Roving: die Eintraege sind Links in einer Navigation, und eine Liste,
 * die nur noch mit Pfeilen geht, nimmt dem Screenreader die Linkliste.
 *
 * Ziel ist das erste Bedienelement des Blatts, sonst das Blatt selbst. Ohne
 * Blatt (Uebersicht) und ohne Seitenleiste daneben (schmal, Drill-down)
 * blendet settings.css die Marke aus - dort gibt es nichts zu ueberspringen.
 * Ohne Hash: der Sprung ist ein Fokuswechsel, kein Ort fuer Zurueck.
 */
function createSheetSkipLink() {
  const link = document.createElement('a');
  link.className = 'sr-only settings-shell__skip';
  link.href = '#settings-sheet';
  link.textContent = t('settings.skipToSheet');
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const content = link.closest('.settings-shell')?.querySelector('.settings-shell__content');
    if (!content) return;
    const first = [...content.querySelectorAll(SKIP_TARGET)]
      .find((el) => !el.disabled && el.getClientRects().length > 0 && !el.closest('[inert], [hidden]'));
    if (first) {
      first.focus();
      return;
    }
    content.setAttribute('tabindex', '-1');
    content.focus();
  });
  return link;
}

const SKIP_TARGET = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Die Seitenleiste scrollt fuer sich (settings.css): das aktive Blatt muss in
 * ihr sichtbar sein, sonst zeigte ein Deep-Link auf "Gesundheit" rechts das
 * Blatt und links nur Konto und Haushalt. Nur die Leiste scrollt, nie die
 * Seite - `scrollIntoView` zoege den ganzen Port mit.
 *
 * SICHTBAR HEISST UNTER DER SUCHE (#1509). Die Suche klebt an der Oberkante
 * der Leiste (settings.css) und verdeckt dort ihre eigene Hoehe. Die Vorfassung
 * rechnete mit der Oberkante der Leiste, als laege dort nichts: nach einem
 * Sprung zu einem Blatt OBERHALB des Ausschnitts (Zurueck, Palette, Deep-Link)
 * stand der aktive Link bei 32-72 unter der Suche bei 32-100 - alle 40px
 * verdeckt. Gemessen wird deshalb an den Rechtecken, wie sie stehen: was die
 * Suche gerade verdeckt, ist ihre Unterkante minus die Oberkante der Leiste.
 * Eine Suche, die nicht klebt, verdeckt nichts.
 */
export function revealActiveNavigationLink(navigation) {
  const link = navigation?.querySelector('.settings-shell__navigation-link--active');
  if (!link || navigation.scrollHeight <= navigation.clientHeight) return;
  const view = navigation.getBoundingClientRect();
  const box = link.getBoundingClientRect();
  const search = navigation.querySelector('.settings-shell__navigation-search');
  const sticks = search && globalThis.getComputedStyle?.(search)?.position === 'sticky';
  const covered = sticks ? Math.max(0, search.getBoundingClientRect().bottom - view.top) : 0;
  // Rechtecke stehen in Bildschirmpixeln, scrollTop in Layoutpixeln: waehrend
  // einer skalierenden Eintrittsanimation weichen die beiden voneinander ab.
  const scale = (view.height > 0 && navigation.offsetHeight > 0) ? view.height / navigation.offsetHeight : 1;
  const top = view.top + covered;
  // Unten klebt die Bereichszeile (createNavigationIndex), solange die Liste
  // ueberlaeuft: was sie verdeckt, zaehlt wie die Suche oben.
  const index = navigation.querySelector('.settings-shell__navigation-index');
  const indexBox = index && index.getClientRects().length ? index.getBoundingClientRect() : null;
  const bottom = indexBox ? Math.min(view.bottom, indexBox.top) : view.bottom;
  if (box.top < top) navigation.scrollTop -= (top - box.top) / scale;
  else if (box.bottom > bottom) navigation.scrollTop += (box.bottom - bottom) / scale;
}

// Aktualisiert nur den Aktivzustand der bestehenden Navigation, ohne die Links
// (und ihre Icons) neu aufzubauen - Grundlage fuer Soft-Navigation zwischen
// Settings-Blaettern.
export function updateNavigationActiveState(navigation, activeLeaf) {
  if (!navigation) return;
  const activeDomainId = activeLeaf?.domainId ?? null;

  for (const group of navigation.querySelectorAll('.settings-shell__navigation-group')) {
    group.classList.toggle('settings-shell__navigation-group--active', group.dataset.domainId === activeDomainId);
  }

  for (const link of navigation.querySelectorAll('.settings-shell__navigation-link')) {
    const isActive = link.dataset.leafId === activeLeaf?.id && !link.classList.contains('settings-shell__navigation-result');
    link.classList.toggle('settings-shell__navigation-link--active', isActive);
    if (isActive) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }
  revealActiveNavigationLink(navigation);
}
