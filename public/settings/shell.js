import { t } from '/i18n.js';
import { moduleAccentVar } from '/utils/module-accent.js';
import { renderSkeletonList, placeSkeletonUntilContent } from '/utils/skeleton.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { swapRegion } from '/utils/content-swap.js';
import { wireScrollFade } from '/utils/ux.js';
import { searchEmptyEl } from '/utils/empty-state.js';
import { MODULE_ICON, moduleIconHTML } from '/nav-icons.js';
import { createRetryState } from './components.ts';
import { watchLeafForms } from './dirty-guard.ts';
import { KITCHEN_CHILD_IDS } from '../shell/module-order.ts';
import { resetPreferencesCache } from './preferences-cache.ts';
import {
  filterSettingsDomains,
  findSettingsLeaf,
  firstSettingsSheet,
  searchSettings,
  orderSettingsHits,
  settingsOptionUrl,
  settingsOverviewUrl,
  settingsSectionUrl,
  settingsSheetJumpTargets,
  settingsSheetSections,
  settingsSheetsForDomain,
  settingsLeafLabel, settingsLeafDescription,
} from './registry.ts';

// Unter dieser Schwelle ist ein Blatt gefuehlt sofort da; ein Skelett waere
// dort nur ein Aufblitzen.
const SKELETON_DELAY_MS = 120;
/**
 * So lange wartet die Shell hoechstens auf die Abschnitte eines Blatts, bevor
 * sie zurueckkehrt. Der Router haelt waehrend eines Soft-Updates seine
 * Navigationssperre, bis renderSettingsShell aufloest: ein haengender Abschnitt
 * (Push ohne Service Worker, Re-Critique 2026-09-28, A7 P1-2) nahm damit JEDER
 * weiteren Navigation den Weg. Das Blatt wird trotzdem fertig, nur im
 * Hintergrund.
 */
const SECTION_WAIT_MS = 4000;

/**
 * Wartet auf alle Abschnitte, aber hoechstens SECTION_WAIT_MS. `onSettled`
 * laeuft genau einmal, sobald ALLE stehen - ohne Haenger also noch vor der
 * Rueckkehr, wie bisher.
 * @param {Promise<unknown>[]} pending
 * @param {() => void} onSettled
 * @returns {Promise<void>}
 */
function awaitSections(pending, onSettled) {
  const settled = Promise.allSettled(pending).then(() => onSettled());
  let timer;
  const cap = new Promise((resolve) => { timer = setTimeout(resolve, SECTION_WAIT_MS); });
  return Promise.race([settled, cap]).finally(() => clearTimeout(timer));
}

// Der eine Ort, an dem ein Modul an- und ausgeht (registry.js, modules-active).
const ACTIVE_MODULES_PATH = '/settings/modules/active';

function createIcon(name, className) {
  const icon = document.createElement('i');
  icon.className = className;
  icon.dataset.lucide = name;
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

/**
 * Das Zeichen eines Blattes in seiner Marke.
 *
 * WER EIN MODUL NENNT, TRAEGT SEINEN TON - die anderen bleiben neutral. Das ist
 * die Vollton-Regel (DESIGN.md, Colors): „Konto", „Darstellung" oder „Backup"
 * nennen kein Modul, also nennen sie auch keine Farbe.
 *
 * Die Zuordnung steht im `module`-Feld der Registry, nicht hier - sonst waere
 * es die zwoelfte Liste, die mit der Modulliste driften kann.
 *
 * @param {object} entry     Blatt aus SETTINGS_LEAVES
 * @param {string} className Klasse der Marke in ihrem Umfeld (Geometrie)
 * @returns {HTMLElement}
 */
/* EINE FORM FUER JEDE MARKE (R19, Critique 2026-10-16: "gemischte Icon-Stile
 * in der Einstellungsliste"). Module standen als gefuellte Kachel im Vollton,
 * alles andere (Konto, Haushalt, System) als blasse Mulde mit grauer Glyphe -
 * zwei Formen in einer Liste. Jetzt ist jede Marke eine gefuellte Kachel wie
 * in den iOS-Einstellungen; die FARBE bleibt die Aussage der Vollton-Regel:
 * ein Modul traegt seinen Ton, Konfiguration ohne Modul das Grau der
 * Einstellungen (--module-settings). */
function createLeafMark(entry, className) {
  const mark = document.createElement('span');
  mark.className = `${className} vivid-mark`;
  if (entry.extensionModule) mark.style.setProperty('--seal-accent', entry.extensionModule.accent);
  else if (entry.module) mark.style.setProperty('--seal-accent', moduleAccentVar(entry.module));
  else mark.style.setProperty('--seal-accent', 'var(--module-settings)');
  mark.setAttribute('aria-hidden', 'true');
  mark.appendChild(createIcon(entry.icon, `${className}-glyph`));
  return mark;
}

function hydrateIcons(container) {
  if (window.lucide) window.lucide.createIcons({ el: container });
}

function bindSpaNavigation(link, href) {
  link.addEventListener('click', (event) => {
    if (
      event.defaultPrevented
      || event.button !== 0
      || event.metaKey
      || event.ctrlKey
      || event.shiftKey
      || event.altKey
      || !window.yuvomi?.navigate
    ) {
      return;
    }
    event.preventDefault();
    // Seitenleiste, Suchtreffer, Breadcrumb, Statuszeile und der Zurueck-Link
    // enden in navigate() - und dort fragt der Verlassen-Schutz, bei dem sich
    // der Blatt-Guard anmeldet, solange etwas offen ist (dirty-guard.js). EINE
    // Stelle fuer alle Wege, auch Browser-Zurueck und Befehlspalette, die an
    // diesen Links nie vorbeikamen (R15 A7 P1-1).
    window.yuvomi.navigate(href);
  });
}

function createLink(href, className) {
  const link = document.createElement('a');
  link.href = href;
  link.className = className;
  bindSpaNavigation(link, href);
  return link;
}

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
 * "Suche zuruecksetzen" im Leerzustand: das Feld leeren wie sein eigenes X
 * (`input` laesst wirePageSearch den Leeren-Knopf verstecken und die Liste
 * zurueckholen) und den Fokus dort lassen, wo weitergetippt wird.
 * @param {HTMLInputElement|null} input
 */
function resetSearchField(input) {
  if (!input) return;
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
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
function createNavigation(domains, user, activeLeaf) {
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
function revealActiveNavigationLink(navigation) {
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
function updateNavigationActiveState(navigation, activeLeaf) {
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

function renderOverview(content, domains, user) {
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
function filterOverview(content, value) {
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
function revealOverviewSection(content, domainId) {
  if (!domainId) return;
  setTimeout(() => {
    const section = content.querySelector(`#${overviewSectionId(domainId)}`);
    if (section?.isConnected) section.scrollIntoView({ block: 'start' });
  }, 0);
}

/**
 * Der Seitenkopf der Einstellungen ist der geteilte Modulkopf (`.page-toolbar`,
 * vom Router verdrahtet). Er kennt zwei Zustaende:
 *
 *   WURZEL: Titel + Suche (mobil als Such-Icon, Kopfregel mobil Regel 4).
 *   BLATT: nur der Rueckweg - Apples Navigationsleiste mit „< Einstellungen".
 *     Ab 768px traegt der Breadcrumb den Rueckweg, ab der Split-Schwelle die
 *     Seitenleiste; dort blendet settings.css den Kopf auf Blaettern aus.
 *
 * Neu gebaut wird nur beim Zustandswechsel: eine getippte Suche ueberlebt den
 * Deep-Link-Sprung innerhalb der Wurzel.
 */
function renderToolbar(toolbar, content, { activeLeaf, domain }) {
  if (activeLeaf && domain) {
    const back = createLink(settingsOverviewUrl(domain.id), 'settings-toolbar__back');
    back.setAttribute('aria-label', t('settings.backToSettings'));
    const label = document.createElement('span');
    label.className = 'settings-toolbar__back-label';
    label.textContent = t('settings.title');
    back.append(createIcon('chevron-left', 'settings-toolbar__back-icon'), label);
    // DER MODULKOPF WIE UEBERALL (D8, Critique 2026-10-16). Am Desktop stand
    // ueber einem Blatt kein Kopf - die Einstellungen waren das einzige Modul
    // ohne Siegel und Titelzeile, und ihr Blatt begann 12px hoeher als jedes
    // andere Modul. Ab 1024px traegt der Kopf jetzt den Modulnamen (settings.css
    // blendet je Breite Rueckweg ODER Titel aus). Kein <h1>: auf einem Blatt
    // ist der Blatt-Titel die eine Hauptueberschrift (test:typography); der
    // Name hier ist die Ortsangabe der Shell wie in jedem Modul.
    const moduleTitle = document.createElement('p');
    moduleTitle.className = 'page-toolbar__title settings-toolbar__module-title';
    const moduleName = document.createElement('span');
    moduleName.className = 'settings-toolbar__module-name';
    moduleName.textContent = t('settings.title');
    // DIE LEISTE TRAEGT DEN LARGE TITLE (R24, E4, Ulas 2026-10-28). Mobil
    // stand „< Einstellungen" allein in einer 65px-Zeile, darunter Zahnrad,
    // Large Title und Beschreibung - die erste Karte bei y180, die Rechte erst
    // bei y750 bedienbar. Jetzt EINE Zeile wie im Gesundheitsbereich: Rueckweg,
    // das Zeichen des BLATTS (nicht das Zahnrad) und sein Name im Large Title;
    // der Kopf ist einzeilig (Kopfregel 1a) und steht in jedem Scrollstand
    // gleich. Der Name hier ist Bild, die Ueberschrift bleibt das <h1> des
    // Blatts (mobil im Baum, settings.css) - darum aria-hidden.
    const leafName = document.createElement('span');
    leafName.className = 'settings-toolbar__leaf-name';
    leafName.setAttribute('aria-hidden', 'true');
    const leafLabel = document.createElement('span');
    leafLabel.className = 'settings-toolbar__leaf-label';
    leafLabel.textContent = settingsLeafLabel(activeLeaf, t);
    leafName.append(createLeafMark(activeLeaf, 'settings-toolbar__leaf-seal'), leafLabel);
    moduleTitle.append(moduleName, leafName);
    toolbar.dataset.mode = 'leaf';
    toolbar.classList.add('page-toolbar--title-tools');
    toolbar.replaceChildren(back, moduleTitle);
    hydrateIcons(toolbar);
    return;
  }

  if (toolbar.dataset.mode === 'root') {
    filterOverview(content, toolbar.querySelector('#settings-search')?.value);
    return;
  }

  const title = document.createElement('h1');
  title.className = 'page-toolbar__title';
  title.textContent = t('settings.title');
  toolbar.dataset.mode = 'root';
  // Die Wurzel traegt nur das Such-Icon: es steht mobil am Ende der
  // Titelzeile statt auf einer eigenen (Kopfregel mobil 1a, layout.css).
  toolbar.classList.add('page-toolbar--title-tools');
  toolbar.replaceChildren(title);
  toolbar.insertAdjacentHTML('beforeend', renderPageSearch({
    id: 'settings-search',
    label: t('settings.searchLabel'),
    clearLabel: t('common.searchClear'),
    className: 'settings-toolbar__search page-toolbar__center',
  }));
  wirePageSearch(toolbar, {
    id: 'settings-search',
    delay: 0,
    onQuery: (value) => filterOverview(content, value),
  });
  hydrateIcons(toolbar);
}

function createBreadcrumb(domain, leaf) {
  const breadcrumb = document.createElement('nav');
  breadcrumb.className = 'settings-breadcrumb';
  breadcrumb.setAttribute('aria-label', t('settings.breadcrumbLabel'));

  const list = document.createElement('ol');
  list.className = 'settings-breadcrumb__list';

  const settingsItem = document.createElement('li');
  settingsItem.className = 'settings-breadcrumb__item';
  const settingsLink = createLink(settingsOverviewUrl(), 'settings-breadcrumb__link');
  settingsLink.textContent = t('settings.title');
  settingsItem.appendChild(settingsLink);

  const domainItem = document.createElement('li');
  domainItem.className = 'settings-breadcrumb__item';
  const domainLink = createLink(
    settingsOverviewUrl(domain.id),
    'settings-breadcrumb__link',
  );
  domainLink.textContent = t(domain.labelKey);
  domainItem.appendChild(domainLink);

  const currentItem = document.createElement('li');
  currentItem.className = 'settings-breadcrumb__item settings-breadcrumb__item--current';
  currentItem.textContent = settingsLeafLabel(leaf, t);
  currentItem.setAttribute('aria-current', 'page');

  for (const item of [settingsItem, domainItem, currentItem]) {
    if (list.childElementCount) {
      const separator = document.createElement('li');
      separator.className = 'settings-breadcrumb__separator';
      separator.textContent = '/';
      separator.setAttribute('aria-hidden', 'true');
      list.appendChild(separator);
    }
    list.appendChild(item);
  }

  breadcrumb.appendChild(list);
  return breadcrumb;
}

function createLeafHeader(leaf, user) {
  const header = document.createElement('header');
  header.className = 'settings-leaf-header';

  const heading = document.createElement('h1');
  heading.className = 'settings-leaf-header__title';
  // DAS SIEGEL STEHT AM TITEL, NICHT AM RUECKWEG (R22, D13; Critique a5).
  // Mobil stand das Zahnrad im Kopf neben "< Einstellungen" - der Kopf
  // blendet dort den Modulnamen aus, und das Siegel haengte an einem Wort,
  // das nicht mehr stand. Wie im Gesundheitsbereich ("< Gesundheit", darunter
  // Siegel + Large Title) traegt es jetzt der Blatt-Titel; settings.css zeigt
  // es nur dort, wo der Kopf es nicht traegt (unter 1024px). Die Kopfrolle
  // (`module-seal--head`) baut nur die Shell; dieses Siegel nennt seine
  // Herkunft (settings.css) und hat den Large-Title-Rang. Dekor: der
  // Titel daneben und der Rueckweg nennen das Modul schon.
  const seal = document.createElement('span');
  seal.className = 'module-seal settings-leaf-header__seal';
  seal.setAttribute('aria-hidden', 'true');
  seal.insertAdjacentHTML('beforeend', moduleIconHTML(MODULE_ICON.settings));
  heading.append(seal, settingsLeafLabel(leaf, t));

  header.appendChild(heading);
  // Extension sheets without a manifest description get no empty paragraph.
  const text = settingsLeafDescription(leaf, t, user);
  if (text) {
    const description = document.createElement('p');
    description.className = 'settings-leaf-header__description';
    description.textContent = text;
    header.appendChild(description);
  }
  return header;
}

/**
 * Ist das Modul des Blatts fuer den Haushalt an? Die Kueche fasst vier Module
 * zusammen und ist an, solange eines davon es ist (wie in Aktive Module).
 * Ohne Router-Zustand (Tests, Frueh-Render) gilt es als an.
 */
function moduleEnabled(moduleId) {
  const disabled = (id) => Boolean(window.yuvomi?.isModuleDisabled?.(id));
  if (moduleId === 'kitchen') return KITCHEN_CHILD_IDS.some((id) => !disabled(id));
  return !disabled(moduleId);
}

/**
 * DIE STATUSZEILE EINES MODULBLATTS (S1). Ob ein Modul fuer den Haushalt an
 * ist, entscheidet NUR Aktive Module - bis R10 stand der Schalter fuer
 * Belohnungen ein zweites Mal im Belohnungsblatt. Hier steht der Zustand als
 * Zeichen fuer alle (Nur-lesen-Regel: der Zustand bleibt, die Handlung geht),
 * der Weg zum Schalter nur fuer Admins, die ihn bedienen duerfen.
 * Uebersicht und Einstellungen sind gesperrt (nie aus) und bekommen keine Zeile.
 */
function createModuleStatus(leaf, user) {
  if (!leaf.module || leaf.module === 'dashboard' || leaf.extensionModule) return null;
  // Ein zweites Blatt desselben Moduls (R23 D14, Kalender-Synchronisation)
  // nennt den Zustand nicht noch einmal - und nicht mit seinem eigenen Namen.
  if (leaf.moduleStatus === false) return null;
  const enabled = moduleEnabled(leaf.module);
  const row = document.createElement('div');
  row.className = `settings-sheet-status settings-sheet-status--${enabled ? 'on' : 'off'}`;

  const state = document.createElement('p');
  state.className = 'settings-sheet-status__state';
  state.append(
    createIcon(enabled ? 'circle-check' : 'circle-off', 'settings-sheet-status__icon'),
    document.createTextNode(t(enabled ? 'settings.moduleStatusOn' : 'settings.moduleStatusOff', { module: settingsLeafLabel(leaf, t) })),
  );
  row.appendChild(state);

  if (user?.role === 'admin') {
    const link = createLink(ACTIVE_MODULES_PATH, 'settings-sheet-status__link');
    link.append(
      document.createTextNode(t('settings.pageActiveModules')),
      createIcon('chevron-right', 'settings-sheet-status__link-icon'),
    );
    row.appendChild(link);
  }
  return row;
}

// Wie lange die angesprungene Option markiert bleibt, und wie lange ihre
// Markierung ausblendet (--transition-slow, settings.css).
const OPTION_MARK_MS = 2000;
const OPTION_FADE_MS = 400;
// Solange darf ein Blatt brauchen, um die gesuchte Option nachzuladen (Konten,
// Kanaele und Abos kommen erst nach einer zweiten Anfrage ins Blatt).
const OPTION_WAIT_MS = 3000;

const collapseText = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** Das Element, das die Beschriftung einer Option traegt - oder null. */
function findOptionLabel(root, text) {
  const wanted = collapseText(text);
  if (!wanted) return null;
  const candidates = root.querySelectorAll(
    'h2, h3, h4, legend, label, .toggle-row__label, .form-label, .settings-card__title, strong, span, summary, button',
  );
  for (const el of candidates) {
    // Eigener Text zaehlt vor dem ganzen: ein Label mit Pflicht-Sternchen
    // (`Kontoname<span> *</span>`) traegt die Beschriftung nur als Textknoten.
    const own = collapseText([...el.childNodes]
      .filter((node) => node.nodeType === 3)
      .map((node) => node.textContent)
      .join(' '));
    if (own === wanted || collapseText(el.textContent) === wanted) return el;
  }
  return null;
}

function markTarget(target) {
  target.classList.add('settings-search-target');
  setTimeout(() => target.classList.add('settings-search-target--fading'), OPTION_MARK_MS);
  setTimeout(() => target.classList.remove('settings-search-target', 'settings-search-target--fading'), OPTION_MARK_MS + OPTION_FADE_MS);
}

/**
 * Zeigt die Option, auf die ein Suchtreffer zeigt (`?option=<key>`, registry.js
 * `options`): scrollt sie in die Mitte, markiert ihren Traeger kurz und legt
 * den Fokus auf ihr Bedienelement - fuer Sam soll der Sprung dort enden, wo
 * die Einstellung IST, nicht an der Blatt-Ueberschrift.
 *
 * Gesucht wird die SICHTBARE Beschriftung (t(key)) im gerenderten Blatt: kein
 * Blatt muss dafuer Anker pflegen, und test:settings-copy haelt, dass die
 * Beschriftung in ihrem Abschnitt vorkommt. Laedt ein Abschnitt einen Teil
 * nach, wartet die Suche bis OPTION_WAIT_MS; findet sie nichts, bleibt es bei
 * der Ueberschrift - der Sprung ist dann ein Sprung aufs Blatt, kein Fehler.
 *
 * NACH DEM ROUTER, NICHT IM RENDER: derselbe Grund wie bei
 * revealOverviewSection - ein Soft-Update setzt den Scrollport erst danach
 * zurueck.
 *
 * @returns {boolean} true, wenn die Option sofort gefunden wurde
 */
function revealSettingsOption(leafContainer, key) {
  // ERST der Schluessel, DANN t(): fast jeder Blattaufruf kommt ohne
  // `?option=`, und t(null) wirft in i18n.js (resolveExtensionTranslation) -
  // gemessen riss das JEDES Blatt ohne Suchtreffer in den Fehlerzustand.
  if (typeof key !== 'string' || !key) return false;
  const text = t(key);
  if (text === key) return false;

  const reveal = (label) => {
    const heading = label.matches('h2, h3, h4, legend, .settings-card__title');
    const target = heading
      ? (label.closest('fieldset, .settings-card, .settings-section') ?? label)
      : (label.closest('.toggle-row, .form-group, .form-field, .settings-setting-row, fieldset, .settings-card') ?? label);
    setTimeout(() => {
      if (!target.isConnected) return;
      const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
      const control = heading
        ? null
        : target.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])');
      // Ein Textfeld bekommt den Fokus NICHT: am Telefon oeffnete das die
      // Tastatur ueber genau der Stelle, die der Sprung zeigen soll. Dann traegt
      // die Beschriftung den Fokus, der naechste Tab-Schritt ist das Feld.
      const typing = control?.matches('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="color"]):not([type="range"])');
      const focusTarget = (typing ? null : control) ?? label;
      if (focusTarget === label && label.tabIndex < 0 && !label.hasAttribute('tabindex')) label.tabIndex = -1;
      focusTarget.focus({ preventScroll: true });
      markTarget(target);
    }, 0);
  };

  const found = findOptionLabel(leafContainer, text);
  if (found) {
    reveal(found);
    return true;
  }
  const observer = new MutationObserver(() => {
    const late = findOptionLabel(leafContainer, text);
    if (!late) return;
    observer.disconnect();
    reveal(late);
  });
  observer.observe(leafContainer, { childList: true, subtree: true });
  setTimeout(() => observer.disconnect(), OPTION_WAIT_MS);
  return false;
}

/** Id des Traegers eines Abschnitts im Blatt - Sprungziel von `?section=`. */
function sheetSectionId(sectionId) {
  return `settings-section-${sectionId}`;
}

/**
 * Springt an einen Abschnitt (`?section=<id>`): Ziel der Umleitungen von den
 * Adressen vor R10 (`/settings/sync/calendar` -> Kalender, Abschnitt
 * Kalender-Synchronisation) und der Suchtreffer auf fruehere Blaetter. Der
 * Fokus geht auf die erste Ueberschrift des Abschnitts, damit Tastatur und
 * Screenreader dort weiterlesen, wo das Auge landet.
 *
 * @returns {boolean} true, wenn es den Abschnitt in diesem Blatt gibt
 */
function revealSheetSection(leafContainer, sectionId) {
  if (typeof sectionId !== 'string' || !sectionId) return false;
  const host = leafContainer.querySelector(`#${CSS.escape(sheetSectionId(sectionId))}`);
  if (!host) return false;
  setTimeout(() => {
    if (!host.isConnected) return;
    host.scrollIntoView({ block: 'start' });
    const heading = host.querySelector('h2, h3, legend') ?? host;
    if (heading.tabIndex < 0 && !heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    markTarget(host);
  }, 0);
  return true;
}

/**
 * Sprungmarken am Blattanfang (Critique 2026-10-05, R16) - oder `null`, wenn
 * das Blatt kurz ist (`settingsSheetJumpTargets`, registry.js).
 *
 * Echte Links auf `?section=`: Mittelklick und "Adresse kopieren" fuehren an
 * den Abschnitt, und ohne Skript liefe der Weg ueber die Adresse. Der Klick
 * springt im STEHENDEN Blatt - derselbe Sprung wie nach einer Umleitung
 * (`revealSheetSection`: Abschnitt an die Kante, Fokus auf seine Ueberschrift)
 * -, statt das Blatt ueber den Router neu zu bauen. Die Adresse zieht mit,
 * damit ein Neuladen dort ankommt, wo man stand.
 *
 * Die `<nav>` heisst wie das Blatt (`aria-labelledby` auf seinen Titel): eine
 * eigene Beschriftung waere ein neuer Text fuer etwas, das der Titel schon sagt.
 */
function createSheetJump(leaf, user, leafContainer, headingId) {
  const targets = settingsSheetJumpTargets(leaf, user);
  if (!targets.length) return null;
  const nav = document.createElement('nav');
  nav.className = 'settings-sheet-jump';
  nav.setAttribute('aria-labelledby', headingId);
  const list = document.createElement('ul');
  list.className = 'settings-sheet-jump__list';
  list.setAttribute('role', 'list');
  for (const target of targets) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    // EIN LINK, KEIN CHIP (Critique R21, a5 P3): in der Optik der Filter-Chips
    // sahen die Marken aus wie die Auswahl darunter (Erinnerungs-Chips).
    link.className = 'settings-sheet-jump__link';
    link.href = target.url;
    link.dataset.jumpSection = target.id;
    link.textContent = t(target.labelKey);
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
      event.preventDefault();
      revealSheetSection(leafContainer, target.id);
      // `path` zieht mit: Zurueck liest den Eintrag vor der Adresse (router.js,
      // popstate) und kaeme sonst am alten Abschnitt an.
      window.history?.replaceState?.({ ...window.history.state, path: target.url }, '', target.url);
    });
    item.appendChild(link);
    list.appendChild(item);
  }
  nav.appendChild(list);
  // DIE ZEILE ZEIGT, DASS ES WEITERGEHT (R22, D13; Critique a5 P3): mobil
  // scrollt sie ohne Leiste - im Gesundheitsblatt 540px Marken in 366px, und
  // die Kante schnitt das letzte Wort ab, als sei die Zeile zu Ende. Der
  // geteilte Anriss (wireScrollFade, wie Tab-Leisten); ab 768px
  // bricht die Zeile um und laeuft nicht ueber, dort bleibt er aus.
  wireScrollFade(list);
  return nav;
}

/**
 * DIE MARKE HEISST WIE DIE UEBERSCHRIFT, AN DIE SIE SPRINGT (R17, E9).
 *
 * Bis dahin trug sie den Namen des Abschnitts aus der Registry - den Namen des
 * Blatts, das der Abschnitt vor R10 war. Im Kalender-Blatt standen damit oben
 * "Termin-Vorgaben, Kalender-Abos, Feed-Abos, Kalender, Kalender-
 * Synchronisation" und darunter "Termine, ICS-Abonnements, Kalender-Feed
 * exportieren, Termine, CalDAV Kalender": zwei Listen fuer dasselbe, und wer
 * auf "Kalender-Abos" tippte, suchte danach ein Wort, das nirgends stand.
 * Gelesen wird die erste sichtbare Abschnittsueberschrift im Traeger; der
 * Registry-Name bleibt nur der Rueckfall fuer einen Abschnitt ohne
 * Ueberschrift oder im Fehlerzustand. Die Suche und die Umleitungen fuehren
 * weiter ueber die Registry - dort ist der alte Blattname der Suchbegriff.
 */
function syncJumpLabels(leafContainer) {
  const links = leafContainer?.querySelectorAll?.('.settings-sheet-jump__link[data-jump-section]') ?? [];
  for (const link of links) {
    const host = leafContainer.querySelector(`#${CSS.escape(sheetSectionId(link.dataset.jumpSection))}`);
    // Ein Abschnitt ohne eigene Ueberschrift (ein Feed: ein Schalter, der
    // seinen Namen selbst traegt) heisst wie seine erste Zeile.
    // `.settings-card__title` gehoert dazu (R19): ein Abschnitt, dessen erste
    // Ueberschrift ein Kartentitel ist (Gesundheit: "Vorsorge-Arten"), hiess
    // in der Marke noch wie sein Registry-Blatt ("Gesundheit").
    const heading = host?.querySelector('.settings-section__title, .settings-navigation-panel__title, .settings-card__title')
      ?? host?.querySelector('.settings-group .toggle-row__label, .settings-group .settings-setting-row__label');
    const text = collapseText(heading?.textContent);
    if (text && link.textContent !== text) link.textContent = text;
  }
}

/**
 * Rendert EINEN Abschnitt in seinen Traeger. Ein Fehler bleibt im Abschnitt:
 * scheitert die Kalender-Synchronisation, stehen die Termin-Vorgaben darueber
 * trotzdem (vorher war ein Blatt ein Abschnitt, und der Fehler nahm das Blatt).
 */
async function renderSheetSection(host, section, user, query) {
  const loadAndRender = async ({ focusRetry = false } = {}) => {
    try {
      const module = await section.loader();
      if (typeof module.render !== 'function') throw new TypeError('Settings leaf must export render()');
      host.replaceChildren();
      await module.render(host, { user, query, section: section.scope });
      hydrateIcons(host);
      // Jeder fertige Abschnitt zieht seine Sprungmarke nach - auch einer, der
      // erst nach der Wartefrist des Blatts ankommt.
      syncJumpLabels(host.closest?.('.settings-leaf'));
    } catch (error) {
      console.error(`[Settings] Failed to render ${section.id}:`, error);
      const retryState = createRetryState({
        message: t('settings.loadError'),
        onRetry: () => loadAndRender({ focusRetry: true }),
      });
      host.replaceChildren(retryState);
      hydrateIcons(host);
      if (focusRetry) {
        const retryButton = retryState.querySelector('.settings-retry-state__button');
        requestAnimationFrame(() => {
          if (retryButton?.isConnected && host.contains(retryButton)) {
            retryButton.focus({ preventScroll: true });
          }
        });
      }
    }
  };
  await loadAndRender();
}

/**
 * EIN BLATT JE MODUL (S1): Statuszeile, dann die Abschnitte "Fuer mich", dann
 * "Fuer den Haushalt". Jeder Abschnitt ist ein frueheres Blatt mit seinem
 * eigenen Loader und rendert in seinen eigenen Traeger - dieselben Endpunkte,
 * dieselben Schluessel, nur ein anderer Ort. Die Reichweiten-Ueberschriften
 * stehen nur auf Modulblaettern: im Konto ist alles meins, im Haushalt alles
 * des Haushalts, und die Ueberschrift saegte dort nur Platz ab.
 */
async function renderLeafContent(content, leaf, domain, user, query) {
  // Den Fokus nur nachziehen, wenn er schon in den Einstellungen lag (Klick in
  // der Seitenleiste, Breadcrumb, Suchtreffer, Vor/Zurueck). Eine Vorwahl ohne
  // Geste (S3) nimmt ihn niemandem weg.
  const page = content.closest('.settings-page');
  const quiet = !page?.contains(document.activeElement);
  // Der mobile Rueckweg steht nicht hier, sondern im klebenden Kopf
  // (renderToolbar): als Textlink im Inhalt scrollte er mit weg.
  const breadcrumb = createBreadcrumb(domain, leaf);

  // Der Leaf-Header wird zentral aus der Registry gerendert (Prio 5/B1): die
  // Abschnitte liefern nur noch Content.
  const header = createLeafHeader(leaf, user);
  const heading = header.querySelector('.settings-leaf-header__title');

  const leafContainer = document.createElement('div');
  leafContainer.className = 'settings-leaf';
  // DER BLATTWECHSEL BLENDET (R14, A7 P3): er schnitt hart, waehrend jeder
  // andere Wechsel der App ueberblendet. Nur ein WECHSEL - der erste Aufbau
  // kommt schon mit der Seitenblende des Routers. Die neuen Knoten tragen die
  // Klasse, also laeuft die Animation je Wechsel neu (settings.css).
  const swapping = Boolean(content.querySelector(':scope > .settings-leaf'));
  content.replaceChildren(breadcrumb, header, leafContainer);
  if (swapping) {
    for (const node of [header, leafContainer]) node.classList.add('settings-sheet-enter');
  }

  const sections = settingsSheetSections(leaf, user);
  // REICHWEITEN-UEBERSCHRIFTEN NUR, WO ES ZWEI REICHWEITEN GIBT (R19,
  // Critique 2026-10-16: "gestapelte Ueberschriften"). Ein Modulblatt mit nur
  // EINER Reichweite trug sie trotzdem - "Fuer den Haushalt" ueber
  // "Essensplan" ueber "Sichtbare Mahlzeiten": drei Koepfe, von denen der
  // oberste nichts unterschied. Ob ein Blatt ganz dem Haushalt gehoert, sagt
  // dort schon die Statuszeile darueber.
  const scoped = Boolean(leaf.module) && new Set(sections.map((section) => section.scope)).size > 1;
  const status = createModuleStatus(leaf, user);
  if (status) leafContainer.appendChild(status);
  // Sprungmarken (R16): nur in Blaettern mit mehr als drei Abschnitten.
  if (!heading.id) heading.id = `settings-sheet-title-${leaf.id}`;
  const jump = createSheetJump(leaf, user, leafContainer, heading.id);
  if (jump) {
    // Die Marken nehmen ihren Namen aus den Ueberschriften der Abschnitte, und
    // die stehen erst nach dem Laden: bis dahin haelt die Zeile ihren Platz,
    // ohne den Rueckfallnamen kurz zu zeigen (settings.css).
    jump.classList.add('settings-sheet-jump--pending');
    leafContainer.appendChild(jump);
    // Die Marken nennen, was im Blatt steht - mobil ersetzen sie die
    // Beschreibung im Bild (settings.css, `.settings-leaf-header--jump`).
    header.classList.add('settings-leaf-header--jump');
  }

  /** @type {Array<[HTMLDivElement, ReturnType<typeof settingsSheetSections>[number]]>} */
  const hosts = [];
  for (const scope of ['mine', 'household']) {
    const inScope = sections.filter((section) => section.scope === scope);
    if (!inScope.length) continue;
    let parent = leafContainer;
    if (scoped) {
      const group = document.createElement('section');
      group.className = `settings-scope settings-scope--${scope}`;
      const title = document.createElement('h2');
      title.className = 'settings-scope__title';
      title.id = `settings-scope-${leaf.id}-${scope}`;
      title.textContent = t(scope === 'mine' ? 'settings.scopeMine' : 'settings.scopeHousehold');
      group.setAttribute('aria-labelledby', title.id);
      group.dataset.pending = '';
      group.appendChild(title);
      leafContainer.appendChild(group);
      parent = group;
    }
    for (const section of inScope) {
      const host = document.createElement('div');
      host.className = 'settings-sheet-section';
      host.id = sheetSectionId(section.id);
      host.dataset.sectionId = section.id;
      host.dataset.pending = '';
      if (section.props?.part) host.dataset.part = section.props.part;
      parent.appendChild(host);
      hosts.push([host, section]);
    }
  }

  // Der Blattwechsel laedt Module und danach deren Daten. aria-busy gilt
  // sofort; das Skelett kommt erst nach einer kurzen Frist, damit ein Blatt aus
  // dem Modul-Cache nicht kurz aufblitzt.
  // Das Skelett raeumt sich selbst, sobald ein Abschnitt Inhalt hat - auch
  // wenn der Abschnitt seinen Inhalt HINTER das Skelett haengt, statt den
  // Traeger zu ersetzen (Critique R19, placeSkeletonUntilContent).
  leafContainer.setAttribute('aria-busy', 'true');
  const reveal = revealSectionsInOrder(hosts.map(([host]) => host), leafContainer);
  const skeletonTimer = setTimeout(reveal.placeSkeleton, SKELETON_DELAY_MS);

  const finishLeaf = () => {
    clearTimeout(skeletonTimer);
    reveal.all();
    // Kam das Blatt erst nach einem Wechsel zu Ende, steht schon ein anderes:
    // dann weder Fokus noch Formularwache fuer ein abgehaengtes Blatt.
    if (!leafContainer.isConnected) return;
    leafContainer.removeAttribute('aria-busy');
    levelScopedHeadings(leafContainer);
    syncJumpLabels(leafContainer);
    jump?.classList.remove('settings-sheet-jump--pending');
    watchLeafForms(leafContainer);
    hydrateIcons(content);

    // Ein Suchtreffer endet an der Option, eine Umleitung am Abschnitt, sonst die
    // Ueberschrift des Blatts - ausser das Blatt wurde vorgewaehlt (S3): dann
    // bleibt der Fokus, wo er war, wie bei jeder Vorwahl ohne Geste.
    heading.tabIndex = -1;
    if (revealSettingsOption(leafContainer, query?.get?.('option'))) return;
    if (revealSheetSection(leafContainer, query?.get?.('section'))) return;
    if (quiet) return;
    requestAnimationFrame(() => {
      if (!leafContainer.contains(document.activeElement)) heading.focus({ preventScroll: true });
    });
  };
  // Nicht blockierend: ein haengender Abschnitt haelt weder die Shell noch die
  // Navigationssperre des Routers (siehe SECTION_WAIT_MS).
  await awaitSections(
    hosts.map(([host, section]) => renderSheetSection(host, section, user, query).finally(() => reveal.done(host))),
    finishLeaf,
  );
  // Nach der Frist stehen die Marken in jedem Fall, notfalls mit dem
  // Rueckfallnamen eines Abschnitts, der noch laedt - und jeder Abschnitt
  // steht im Fluss, ein haengender mit seinem eigenen Skelett.
  clearTimeout(skeletonTimer);
  reveal.all({ skeletons: true });
  jump?.classList.remove('settings-sheet-jump--pending');
}

/**
 * EIN ABSCHNITT ERSCHEINT GANZ UND IN DER REIHENFOLGE DES BLATTS (Critique R22,
 * D4). Die Traeger standen leer im Blatt und fuellten sich, wie ihre Daten
 * kamen: jeder fertige Abschnitt schob die darunter weg (Kaltstart mobil
 * Mitglieder CLS 0,25, Kalender 0,53, Gesundheit 0,20; Desktop Kalender 0,13).
 * Jetzt liegt ein Traeger, bis sein render() fertig ist UND alle darueber
 * stehen, ausserhalb des Flusses (`[data-pending]`, settings.css: absolut,
 * unsichtbar, voll breit - er misst sich beim Aufbau wie im Fluss). Erscheinen
 * kann so nur, was unter allem Sichtbaren liegt, und nichts Sichtbares rueckt.
 * Ein Reichweitenblock folgt seinem ersten Traeger. Das Skelett steht an der
 * Kante zum ersten wartenden Traeger und ist bei jedem Schritt ein NEUER Knoten
 * - ein verschobenes Skelett waere selbst ein Sprung.
 *
 * @param {HTMLElement[]} hosts  Traeger in Dokumentreihenfolge
 * @param {HTMLElement} leafContainer
 */
function revealSectionsInOrder(hosts, leafContainer) {
  const finished = new Set();
  let next = 0;
  let skeleton = null;
  let skeletonDue = false;
  const show = (host) => {
    delete host.dataset.pending;
    const group = host.parentElement;
    if (group && group !== leafContainer) delete group.dataset.pending;
  };
  const frontier = () => {
    skeleton?.remove();
    skeleton = null;
    const host = hosts[next];
    if (!skeletonDue || !host) return;
    const group = host.parentElement;
    const anchor = group && group !== leafContainer && group.dataset.pending !== undefined ? group : host;
    anchor.insertAdjacentHTML('beforebegin', renderSkeletonList({ rows: 2, lines: 3 }));
    skeleton = anchor.previousElementSibling;
  };
  return {
    done(host) {
      finished.add(host);
      if (hosts[next] !== host) return;
      while (next < hosts.length && finished.has(hosts[next])) show(hosts[next++]);
      frontier();
    },
    placeSkeleton() {
      skeletonDue = true;
      frontier();
    },
    all({ skeletons = false } = {}) {
      skeletonDue = false;
      frontier();
      for (; next < hosts.length; next += 1) {
        const host = hosts[next];
        show(host);
        if (skeletons && !finished.has(host)) placeSkeletonUntilContent(host, renderSkeletonList({ rows: 2, lines: 3 }));
      }
    },
  };
}

/**
 * DIE EBENE FOLGT DER TIEFE (R16, Stufenleiter des Einstellungsblatts).
 *
 * Die Abschnitte eines Blatts bringen ihre Titel als <h2>/<h3> mit - richtig,
 * solange sie direkt unter dem Blatt stehen. In einem Blatt MIT Reichweiten
 * ("Fuer mich" / "Fuer den Haushalt", je eine <h2>) stehen sie eine Ebene
 * tiefer: im Kalender-Blatt gab es "Termine" zweimal als <h2>, auf derselben
 * Ebene wie die Reichweite, die sie unterscheidet. `aria-level` setzt die
 * Ebene im Baum, ohne dass 65 Abschnitts-Vorlagen ihren Tag kennen muessen;
 * die Groesse dazu steht in typography.css. Abschnitte bauen sich nach dem
 * Speichern neu - der Beobachter zieht nach.
 */
let scopedHeadingObserver = null;

function levelScopedHeadings(leafContainer) {
  scopedHeadingObserver?.disconnect();
  scopedHeadingObserver = null;
  if (!leafContainer?.querySelector?.('.settings-scope')) return;
  const apply = () => {
    for (const el of leafContainer.querySelectorAll('.settings-scope .settings-section__title:not([aria-level])')) {
      el.setAttribute('aria-level', '3');
    }
    for (const el of leafContainer.querySelectorAll('.settings-scope .settings-card__title:not([aria-level])')) {
      el.setAttribute('aria-level', '4');
    }
  };
  apply();
  if (typeof MutationObserver !== 'function') return;
  scopedHeadingObserver = new MutationObserver(apply);
  scopedHeadingObserver.observe(leafContainer, { childList: true, subtree: true });
}

/**
 * LISTE + DETAIL AB DER SPLIT-SCHWELLE (S3). Ob die Seitenleiste steht,
 * entscheidet das CSS (settings.css, `@container settings-surface`), nicht
 * diese Datei - wie beim Baustein (utils/master-detail.js): `matchMedia`
 * kennt keine Container Queries, und eine zweite Schwelle hier liefe der im
 * Stylesheet davon. Gefragt wird die gerechnete Darstellung der Seitenleiste.
 */
function isSplit(shell) {
  const navigation = shell?.querySelector(':scope > .settings-shell__navigation');
  return Boolean(navigation?.isConnected) && getComputedStyle(navigation).display !== 'none';
}

let splitObserver = null;

/**
 * DAS ERSTE BLATT VORWAEHLEN (S3, L2): am Desktop gibt es keine Wurzel-Liste
 * neben der Seitenleiste - die WAERE dieselbe Liste zweimal. Ohne Blatt in der
 * Adresse zeigt die rechte Spalte deshalb das erste Blatt (des Bereichs aus
 * `?view=domain&domain=x`, sonst Konto). `replaceState`, kein neuer
 * History-Eintrag, kein Fokuswechsel; mobil nie - dort IST die Liste die Seite.
 */
function preselectSheet(container, { user, domainId }) {
  const sheet = firstSettingsSheet(user, domainId);
  if (!sheet) return false;
  history.replaceState({ ...(history.state ?? {}), path: sheet.path }, '', sheet.path);
  renderSettingsShell(container, { user, leaf: sheet, incremental: true })
    .catch((error) => console.error('[Settings] Preselect failed:', error));
  return true;
}

/**
 * Wird das Fenster breiter, waehrend die Wurzel-Liste steht, rutscht sie in
 * die Seitenleiste - und rechts gehoert ein Blatt hin. Umgekehrt bleibt das
 * Blatt stehen: mobil ist ein Blatt mit Zurueck genau die Push-Navigation.
 */
function watchSplit(container, page, { user, domainId }) {
  splitObserver?.disconnect();
  splitObserver = null;
  if (typeof ResizeObserver !== 'function') return;
  splitObserver = new ResizeObserver(() => {
    if (!page.isConnected) {
      splitObserver?.disconnect();
      splitObserver = null;
      return;
    }
    if (page.classList.contains('settings-page--leaf')) return;
    if (isSplit(page.querySelector('.settings-shell'))) preselectSheet(container, { user, domainId });
  });
  splitObserver.observe(page);
}

/**
 * DIE SEITENLEISTE KLEBT UNTER DEM KOPF, NICHT DARUNTER (Re-Critique
 * 2026-10-16). Seit der Kopf am Desktop den Modulnamen traegt (D8), klebt er
 * 69px hoch ueber dem Scrollport. Die Leiste klebte weiter bei `--space-4`:
 * gescrollt lagen ihre ersten 53px unter dem Kopf, in Ruhe ragte sie 69px
 * unter das Fenster, und der aktive Link eines Modul-Blatts stand bei y=929
 * von 900 - `revealActiveNavigationLink` hielt ihn nur in der Leiste sichtbar,
 * nicht im Fenster. Gemessen statt als Token, wie im Inventar: der Kopf
 * bricht in langen Locales um und ist unter 1024px ein anderer.
 */
let headObserver = null;
function watchHeadBlock(page, toolbar) {
  headObserver?.disconnect();
  headObserver = null;
  const sync = () => page.style.setProperty('--settings-head-block', `${toolbar.offsetHeight}px`);
  sync();
  if (typeof ResizeObserver !== 'function') return;
  headObserver = new ResizeObserver(() => {
    if (!page.isConnected) {
      headObserver?.disconnect();
      headObserver = null;
      return;
    }
    sync();
  });
  headObserver.observe(toolbar);
}

/**
 * @param {HTMLElement} container
 * @param {{ user: any, leaf?: ReturnType<typeof findSettingsLeaf>, view?: string | null, domainId?: string | null, query?: URLSearchParams, incremental?: boolean }} options
 */
export async function renderSettingsShell(container, {
  user,
  leaf = null,
  view = null,
  domainId = null,
  query = new URLSearchParams(),
  incremental = false,
}) {
  const domains = filterSettingsDomains(user);
  const activeLeaf = leaf?.path ? findSettingsLeaf(leaf.path, user) : null;

  // Inkrementell: Wenn bereits eine Shell montiert ist, bleiben Seitenkopf und
  // Sidebar stehen - wir tauschen nur den Aktivzustand und den Detailbereich.
  const existingShell = incremental ? container.querySelector('.settings-shell') : null;
  let shell;
  let content;

  if (existingShell) {
    shell = existingShell;
    content = shell.querySelector('.settings-shell__content');
    updateNavigationActiveState(
      shell.querySelector('.settings-shell__navigation'),
      activeLeaf,
    );
  } else {
    // Frische Shell: der geteilte Preferences-Cache gilt genau fuer einen
    // Settings-Besuch.
    resetPreferencesCache();

    // Kopf und Koerper sind Geschwister: der Kopf ist full-bleed und polstert
    // sich ueber --page-inline-pad selbst (#577), der Koerper traegt dieselbe
    // Kante. Die Seite ist der Container, an dem die Split-Schwelle misst.
    const page = document.createElement('div');
    page.className = 'settings-page';

    const toolbar = document.createElement('div');
    toolbar.className = 'page-toolbar settings-shell-header';

    const body = document.createElement('div');
    body.className = 'settings-page__body';

    shell = document.createElement('div');
    shell.className = 'settings-shell';
    const navigation = createNavigation(domains, user, activeLeaf);
    content = document.createElement('div');
    content.className = 'settings-shell__content';
    content.id = 'settings-sheet';
    shell.append(navigation, content);
    body.appendChild(shell);
    page.append(toolbar, body);
    container.replaceChildren(page);
    watchHeadBlock(page, toolbar);
    // Sidebar-Icons einmalig bei der Montage hydrieren; die Detail-Icons werden
    // pro Render separat (nur im Content-Bereich) hydriert.
    hydrateIcons(navigation);
    requestAnimationFrame(() => revealActiveNavigationLink(navigation));
  }

  const page = shell.closest('.settings-page');
  const wasLeaf = Boolean(page?.classList.contains('settings-page--leaf'));
  // Die Ebene markieren (Titelhierarchie, Kopf). Beim Drill-down erst IM
  // Wechsel (Critique R21): vorher stand die Marke schon im alten Bild.
  const markLeaf = () => page?.classList.toggle('settings-page--leaf', Boolean(activeLeaf));
  // DRILL-DOWN MIT RICHTUNG (Critique R18, Bewegung). Ohne Seitenleiste ist die
  // Uebersicht die Seite und ein Blatt eine Ebene tiefer - der Wechsel war ein
  // harter Schnitt (gemessen mobil: 0 Animationen, der Soft-Update-Zweig des
  // Routers startet keine View Transition). Hinein kommt das Blatt von der
  // Seite, zu der man geht (+1), zurueck die Uebersicht von der anderen (-1);
  // der Helfer spiegelt in RTL und laesst unter reduzierter Bewegung nur die
  // Blende. Neben der Seitenleiste (Split) gibt es keine Ebene: dort bleibt die
  // Blattwechsel-Blende aus renderLeafContent. Der erste Aufbau kommt mit der
  // Seitenblende des Routers.
  const drill = existingShell && !isSplit(shell) && wasLeaf !== Boolean(activeLeaf)
    ? (activeLeaf ? 1 : -1)
    : 0;
  if (!drill) markLeaf();
  const toolbar = page?.querySelector(':scope > .page-toolbar');

  const focusDomain = view === 'domain'
    ? domains.find((entry) => entry.id === domainId)
    : null;
  // Die Wurzel am Desktop: erstes Blatt statt einer zweiten Liste (S3).
  if (!activeLeaf && page && isSplit(shell) && preselectSheet(container, { user, domainId: focusDomain?.id ?? null })) return;

  const leafDomain = activeLeaf
    ? domains.find((entry) => entry.id === activeLeaf.domainId)
    : null;
  if (activeLeaf && !leafDomain) {
    console.error(
      `[Settings] Cannot render ${activeLeaf.id}: domain "${activeLeaf.domainId}" is not available.`,
    );
  }

  if (activeLeaf && leafDomain) {
    // Kopf zuerst: der Rueckweg steht, bevor das Blatt geladen ist.
    // Die Bewegung haengt am TRAEGER und startet vor dem Laden: der synchrone
    // Teil von renderLeafContent setzt Kopf und Blatt noch in diesem Takt ein,
    // das Blatt gleitet also mit seinem Geruest herein, nicht erst nach den
    // Abschnitten.
    //
    // SEIT R19 MIT ALTEM BILD (swapRegion, utils/content-swap.js): hinein
    // schiebt sich das Blatt ueber die Uebersicht, zurueck schiebt es sich
    // hinaus - vorher kam nur das neue Bild 8px von der Seite, die alte Ebene
    // war schlagartig weg. Der synchrone Teil laeuft im Wechsel, das Laden
    // danach wie bisher.
    //
    // SEIT R21 OHNE ZWISCHENBILD: das neue Bild wartet auf das Blatt
    // (hoechstens FIRST_RENDER_WAIT_MS, swapRegion), und der Kopf blendet an
    // Ort und Stelle ueber (`fade`). Vorher stand im ersten Frame schon
    // "< Einstellungen" ueber der auf zwei Zeilen gekappten Uebersicht.
    if (drill) {
      let loading = null;
      await swapRegion(content, () => {
        markLeaf();
        if (toolbar) renderToolbar(toolbar, content, { activeLeaf, domain: leafDomain });
        loading = renderLeafContent(content, activeLeaf, leafDomain, user, query);
        return loading;
      }, { direction: drill, fade: toolbar });
      await loading;
      return;
    }
    if (toolbar) renderToolbar(toolbar, content, { activeLeaf, domain: leafDomain });
    await renderLeafContent(content, activeLeaf, leafDomain, user, query);
    return;
  }
  const paintOverview = () => {
    renderOverview(content, domains, user);
    hydrateIcons(content);
    if (toolbar) renderToolbar(toolbar, content, {});
  };
  if (drill) {
    await swapRegion(content, () => {
      markLeaf();
      paintOverview();
    }, { direction: drill, fade: toolbar });
  } else paintOverview();
  revealOverviewSection(content, focusDomain?.id);
  if (page) watchSplit(container, page, { user, domainId: focusDomain?.id ?? null });
}

/** Nur fuer Tests (test-settings-navigation.js). */
export const __test = { awaitSections, SECTION_WAIT_MS, revealActiveNavigationLink, renderLeafContent, revealSectionsInOrder };
