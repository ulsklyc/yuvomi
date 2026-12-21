/**
 * Jumps inside a settings leaf: revealing and marking an option or a section, and the jump menu of a sheet.
 */
import { t } from '/i18n.js';
import { wireScrollFade } from '/utils/ux.js';
import { settingsSheetJumpTargets } from '../registry.ts';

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
export function revealSettingsOption(leafContainer, key) {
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
export function sheetSectionId(sectionId) {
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
export function revealSheetSection(leafContainer, sectionId) {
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
export function createSheetJump(leaf, user, leafContainer, headingId) {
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
export function syncJumpLabels(leafContainer) {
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
