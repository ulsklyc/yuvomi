/**
 * Small building blocks the settings shell shares: icons, leaf marks, links that navigate in the app, and the search field reset.
 */
import { moduleAccentVar } from '/utils/module-accent.js';

export function createIcon(name, className) {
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
export function createLeafMark(entry, className) {
  const mark = document.createElement('span');
  mark.className = `${className} vivid-mark`;
  if (entry.extensionModule) mark.style.setProperty('--seal-accent', entry.extensionModule.accent);
  else if (entry.module) mark.style.setProperty('--seal-accent', moduleAccentVar(entry.module));
  else mark.style.setProperty('--seal-accent', 'var(--module-settings)');
  mark.setAttribute('aria-hidden', 'true');
  mark.appendChild(createIcon(entry.icon, `${className}-glyph`));
  return mark;
}

export function hydrateIcons(container) {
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

export function createLink(href, className) {
  const link = document.createElement('a');
  link.href = href;
  link.className = className;
  bindSpaNavigation(link, href);
  return link;
}

/**
 * "Suche zuruecksetzen" im Leerzustand: das Feld leeren wie sein eigenes X
 * (`input` laesst wirePageSearch den Leeren-Knopf verstecken und die Liste
 * zurueckholen) und den Fokus dort lassen, wo weitergetippt wird.
 * @param {HTMLInputElement|null} input
 */
export function resetSearchField(input) {
  if (!input) return;
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
}
