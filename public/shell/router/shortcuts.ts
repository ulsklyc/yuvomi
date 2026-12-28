import { t } from '/i18n.js';
import { shellState } from './state.ts';
import { REPLAY_TOUR_MARK } from '/utils/account-storage.ts';
import { triggerPageFab } from '/utils/fab.ts';
import { navigate } from '/shell/navigation.ts';
import { getLastHealthRoute } from '/utils/health-tabs.ts';
import { getLastKitchenRoute } from '/utils/kitchen-tabs.ts';
import { buildHelpRows } from '/utils/help.ts';
import { esc } from '/utils/html.ts';
import { openModal, closeModal } from '/components/modal/index.ts';

/** Apple-Tastatur? Entscheidet nur, welches Kuerzel die Suche NENNT. */
export function isApplePlatform() {
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Das Kuerzel der globalen Suche, wie es die Plattform schreibt. */
export function searchShortcutLabel() {
  return isApplePlatform() ? '\u2318K' : 'Ctrl+K';
}

interface Shortcut {
  key: string;
  label?: () => string;
  description: () => string;
  action: () => unknown;
  hidden?: boolean;
  /** Only on this address. */
  route?: string;
  aliases?: () => string[];
  /** The aliases only while no control has the focus. */
  bareFocusOnly?: boolean;
}

const SHORTCUTS: Shortcut[] = [
  // Direkt auf die Overlay-Funktion — der alte Umweg über einen Klick auf die
  // Suchleiste im (geschlossenen, inerten) Mehr-Sheet war eine fragile Kette.
  // ⌘K / Ctrl+K oeffnet dieselbe Suche (Seitenleiste, Critique 2026-09-26);
  // der Dispatcher faengt die Kombination vor der Modifikator-Weiche ab.
  { key: '/',   label: () => `/ \u00b7 ${searchShortcutLabel()}`, description: () => t('shortcuts.search'),  action: () => shellState._openSearch?.() },
  // Ein Selektor reicht: der Schnellaktionen-FAB des Dashboards war der einzige
  // Grund für den früheren Zweitweg über `#fab-main` (Audit A1-12), und er ist
  // seit dem Folgevorgang zu #634 selbst ein `.page-fab`.
  // Nur einen FAB, den die Seite anbietet: bei Nur-lesen ist er per CSS weg,
  // ein `.click()` erreichte ihn trotzdem (#1265, siehe triggerPageFab).
  { key: 'n',   description: () => t('shortcuts.new'),     action: () => triggerPageFab() },
  { key: 'f',   description: () => t('shortcuts.searchCalendar'), action: async () => {
    // Ausserhalb des Kalenders war `f` ein stiller No-Op (Critique 2026-08-31,
    // Alex-Persona): erst hinwechseln, dann suchen - ein Griff, ein Ziel.
    if (location.pathname !== '/calendar') await navigate('/calendar');
    // Die Suche ist ein Feld im Kopf (renderPageSearch, Critique 2026-10-16);
    // mobil klappt die Lupe ueber :focus-within zum Feld auf.
    document.querySelector<HTMLElement>('#cal-search-input')?.focus();
  } },
  { key: '?',   description: () => t('shortcuts.help'),    action: () => showHelpModal() },
  { key: 'g d', description: () => t('shortcuts.goDash'),  action: () => navigate('/') },
  { key: 'g t', description: () => t('shortcuts.goTasks'), action: () => navigate('/tasks') },
  { key: 'g c', description: () => t('shortcuts.goCal'),   action: () => navigate('/calendar') },
  // `g s` WIRKT WEITER, steht aber nicht doppelt in der Hilfe (Critique R21,
  // Alex): neben `g k s` stand derselbe Einkauf zweimal. Die eine Zeile nennt
  // beide Wege (Label an `g k s`).
  { key: 'g s', hidden: true, description: () => t('shortcuts.goShop'),  action: () => navigate('/shopping') },
  { key: 'g n', description: () => t('shortcuts.goNotes'),   action: () => navigate('/notes')              },
  { key: 'g h', description: () => t('shortcuts.goHealth'),  action: () => navigate(getLastHealthRoute())  },
  // Die 3er-Chords nennen ihr konkretes Ziel (Essensplan/Rezepte/Einkauf):
  // vier identische "Küche"-Zeilen im Hilfe-Modal waren nicht unterscheidbar
  // (Audit A1-13).
  { key: 'g k',   description: () => t('shortcuts.goKitchen'), action: () => navigate(getLastKitchenRoute()) },
  { key: 'g k m', description: () => t('nav.meals'),           action: () => navigate('/meals')             },
  { key: 'g k r', description: () => t('nav.recipes'),         action: () => navigate('/recipes')           },
  { key: 'g k s', label: () => 'g s / g k s', description: () => t('nav.shopping'), action: () => navigate('/shopping') },
  { key: 'g k v', description: () => t('nav.pantry'),          action: () => navigate('/pantry')            },
  { key: 'g i', description: () => t('shortcuts.goInventory'), action: () => navigate('/inventory') },
  // Beschriftung wie bei den Kuechen-3er-Chords direkt aus den Nav-Labels -
  // kein zweiter Uebersetzungssatz. Nur die zwei Ziele mit eindeutiger
  // deutscher Merkhilfe (Budget, Einstellungen); die uebrigen Kandidaten
  // (Kontakte, Dokumente, Schichtplan, Haushaltshilfe, Belohnungen,
  // Geburtstage) warten auf eine Buchstaben-Entscheidung des Betreibers,
  // bevor sich ein unmerkbares Schema festsetzt (Critique 2026-08-31, Alex).
  { key: 'g b', description: () => t('nav.budget'),   action: () => navigate('/budget') },
  { key: 'g e', description: () => t('nav.settings'), action: () => navigate('/settings') },
  // KALENDER (Critique 2026-09-24, P1, Persona Alex): die Handgriffe von Google
  // Kalender. Nur auf /calendar (`route`) - anderswo sind die Buchstaben frei
  // und die Hilfe zeigt sie nicht. Die Seite entscheidet, was „heute" oder
  // „vor" in ihrer Ansicht heisst (calendar.js, onCalendarCommand); hier steht
  // nur, WELCHE Taste es ist, damit der Akkord „g d" nie zugleich „d" ist.
  // Die Pfeile nur ohne Fokus auf einem Bedienelement (`bareFocusOnly`): im
  // Raster, in der Tablist und in jedem Feld gehoeren sie dem Element.
  { key: 't', route: '/calendar', description: () => t('shortcuts.calToday'), action: () => calendarCommand('today') },
  { key: 'k', route: '/calendar', label: () => `k / ${arrowGlyph('prev')}`, aliases: () => [arrowKey('prev')], bareFocusOnly: true,
    description: () => t('shortcuts.calPrev'), action: () => calendarCommand('prev') },
  { key: 'j', route: '/calendar', label: () => `j / ${arrowGlyph('next')}`, aliases: () => [arrowKey('next')], bareFocusOnly: true,
    description: () => t('shortcuts.calNext'), action: () => calendarCommand('next') },
  { key: 'm', route: '/calendar', description: () => t('calendar.viewMonth'),  action: () => calendarCommand('view', 'month') },
  { key: 'w', route: '/calendar', description: () => t('calendar.viewWeek'),   action: () => calendarCommand('view', 'week') },
  { key: 'b', route: '/calendar', description: () => t('calendar.viewBlocks'), action: () => calendarCommand('view', 'blocks') },
  { key: 'p', route: '/calendar', description: () => t('calendar.viewPeople'), action: () => calendarCommand('view', 'people') },
  { key: 'd', route: '/calendar', description: () => t('calendar.viewDay'),    action: () => calendarCommand('view', 'day') },
  { key: 'a', route: '/calendar', description: () => t('calendar.viewAgenda'), action: () => calendarCommand('view', 'agenda') },
];

function calendarCommand(command: string, view?: string) {
  document.dispatchEvent(new CustomEvent('yuvomi:calendar-command', { detail: { command, view } }));
}

// „Zurueck" ist die Pfeiltaste, die auf den Zurueck-Knopf zeigt - in RTL rechts.
function arrowKey(dir: 'prev' | 'next') {
  const rtl = document.documentElement.dir === 'rtl';
  return (dir === 'prev') !== rtl ? 'arrowleft' : 'arrowright';
}
function arrowGlyph(dir: 'prev' | 'next') {
  return arrowKey(dir) === 'arrowleft' ? '\u2190' : '\u2192';
}

/**
 * Welche Einzeltaste-Kuerzel hier und jetzt gelten: die globalen immer, die
 * einer Seite nur auf ihrer Route. Geteilt von Dispatcher und Hilfe, damit
 * die Hilfe nie eine Taste nennt, die an dieser Stelle nichts tut.
 */
function shortcutApplies(s: Shortcut, path = location.pathname) {
  return !s.route || s.route === path;
}

/** Fokus auf „nichts": <body>, oder ein Knopf der Zeitraum-Navigation. */
function focusIsBare() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return true;
  return Boolean(el.closest?.('.cal-toolbar__month'));
}

let _pendingKey: string | null = null;
let _pendingTimer: ReturnType<typeof setTimeout> | undefined;

export function initKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    // Passwort-Autofill (Edge/Chrome) schickt ein keydown ohne `key` - etwa
    // auf Einstellungen > Kalender mit seinen zwei Passwortfeldern. Ohne
    // Taste gibt es kein Kuerzel; `e.key.toLowerCase()` warf sonst einen
    // TypeError, der als „Unerwarteter Fehler" aufschlug.
    if (typeof e.key !== 'string') return;
    // ⌘K / Ctrl+K: das Kuerzel, das die Suche in der Seitenleiste nennt. Es
    // gilt auch aus einem Eingabefeld heraus (so kennt man es aus jeder App
    // mit Befehlssuche), aber nicht ueber einem offenen Dialog, und nie mit
    // Alt oder Umschalt - die gehoeren dem Browser.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      if (document.querySelector('.modal-overlay') || !shellState._openSearch) return;
      e.preventDefault();
      shellState._openSearch();
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((document.activeElement as HTMLElement | null)?.isContentEditable) return;
    if (document.querySelector('.modal-overlay') && e.key !== 'Escape') return;
    // Modifikatoren durchlassen: Cmd/Ctrl/Alt-Kombis (z. B. Cmd+F „Im Browser
    // suchen", Cmd+N) gehören dem Browser/OS, nicht den Bare-Key-Shortcuts.
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key.toLowerCase();

    // 3-Tasten-Chord: g k {m|r|s}
    if (_pendingKey === 'g k') {
      clearTimeout(_pendingTimer);
      _pendingKey = null;
      const chord3 = `g k ${key}`;
      const s3 = SHORTCUTS.find((s) => s.key === chord3);
      if (s3) { e.preventDefault(); s3.action(); return; }
      // Kein 3-Chord-Match → g k selbst ausführen
      const gk = SHORTCUTS.find((s) => s.key === 'g k');
      if (gk) { e.preventDefault(); gk.action(); }
      return;
    }

    // 2-Tasten-Chord: g {d|t|c|s|n|k}
    if (_pendingKey === 'g' && key !== 'g') {
      clearTimeout(_pendingTimer);
      if (key === 'k') {
        // k ist Präfix für 3-Chord — auf dritten Tastendruck warten
        _pendingKey = 'g k';
        _pendingTimer = setTimeout(() => {
          _pendingKey = null;
          const gk = SHORTCUTS.find((s) => s.key === 'g k');
          if (gk) gk.action();
        }, 1000);
        return;
      }
      _pendingKey = null;
      const combo = `g ${key}`;
      const shortcut = SHORTCUTS.find((s) => s.key === combo);
      if (shortcut) { e.preventDefault(); shortcut.action(); }
      return;
    }

    if (key === 'g') {
      _pendingKey = 'g';
      _pendingTimer = setTimeout(() => { _pendingKey = null; }, 1000);
      return;
    }

    const shortcut = SHORTCUTS.find((s) => !s.key.includes(' ') && shortcutApplies(s)
      && (s.key === key || (s.aliases?.().includes(key) && (!s.bareFocusOnly || focusIsBare()))));
    if (shortcut) { e.preventDefault(); shortcut.action(); }
  });
}

export function showHelpModal() {
  // Mirrors the CSS sidebar↔bottom-nav breakpoint (sidebar is min-width:1024px):
  // without a keyboard, shortcut rows are useless — show a plain-language guide.
  const coarsePointer = window.matchMedia('(max-width: 1023px)').matches;
  const helpRows = buildHelpRows({ coarsePointer, shortcuts: SHORTCUTS.filter((s) => shortcutApplies(s)), t });
  // DER DIALOG HEISST, WAS ER ZEIGT (R19): am Zeiger listet er die
  // Tastenkuerzel und heisst „Tastenkombinationen" - wie der Eintrag `?` und
  // der Befehl in der Palette, die ihn oeffnen. „Hilfe" bleibt die
  // Klartext-Fassung am Finger.
  const helpTitle = coarsePointer ? t('help.title') : t('shortcuts.help');

  const rows = helpRows.map((r) => r.key
    ? `<div class="help-row">
         <kbd class="shortcut-kbd">${esc(r.key)}</kbd>
         <span class="shortcut-desc">${esc(r.desc)}</span>
       </div>`
    : `<div class="help-row">
         <i data-lucide="${esc(r.icon)}" class="help-row__icon icon-md" aria-hidden="true"></i>
         <span class="shortcut-desc">${esc(r.desc)}</span>
       </div>`
  ).join('');

  // DER GETEILTE DIALOG (R20, Re-Critique 2026-10-17 A1 P1-2). Hier stand ein
  // eigenes Overlay mit `aria-modal` am Grund statt am Dialog, einem `span`
  // als Titel und einem Esc-Listener am Dokument: der Fokus blieb auf der
  // Seite, Tab lief hinaus, und nach dem Schliessen fand niemand zurueck.
  // openModal() bringt Top-Layer, Fokusfalle, Esc, Zurueck-Geste und die
  // Rueckgabe an den Ausloeser mit - wie jeder andere Dialog der App. Nichts
  // darin ist ungespeichert, also ohne Verwerfen-Rueckfrage.
  //
  // Am Zeiger stehen die Kuerzel in ZWEI SPALTEN (`--columns`): zwanzig
  // Zeilen untereinander ergaben bei 1440x900 852px Einzelspalte.
  // `--help-rows` haelt die Spalten gleich lang, gelesen wird spaltenweise.
  const columns = !coarsePointer;
  openModal({
    title: helpTitle,
    size: columns ? 'lg' : 'sm',
    dirtyGuard: false,
    content: `
      <div class="shortcuts-list${columns ? ' shortcuts-list--columns' : ''}"${columns ? ` style="--help-rows:${Math.ceil(helpRows.length / 2)}"` : ''}>${rows}</div>
      <!-- Nutzerhandbuch aus der Community (#799). Es lebt in einem fremden
           Repository und in fremder Regie - deshalb steht die Herkunft im
           Linktext und nicht nur im Hinweis darunter: wer hier klickt,
           verlaesst das Projekt, und das soll er vorher wissen. -->
      <p class="help-guide">
        <a href="https://kyrodan.github.io/yuvomi-docs/" target="_blank" rel="noopener noreferrer">
          ${esc(t('help.guideLink'))}
        </a>
        <span class="help-guide__hint">${esc(t('help.guideHint'))}</span>
      </p>
      <!-- DER RUNDGANG LAESST SICH WIEDERHOLEN (R23 S10, Critique G6 P3 "Hilfe
           nur Kuerzel"). Die Hilfe trug am Zeiger nur die Tastenkuerzel; wer den
           Rundgang uebersprungen hatte, kam nie wieder an ihn. Der Knopf fuehrt
           auf die Uebersicht und zeigt ihn dort (dashboard.js, REPLAY_TOUR_KEY). -->
      <p class="help-tour">
        <button type="button" class="btn btn--secondary btn--sm" data-help-tour>
          <i data-lucide="play-circle" aria-hidden="true"></i>${esc(t('help.replayTour'))}
        </button>
      </p>`,
    onSave(panel: HTMLElement) {
      panel.querySelector('[data-help-tour]')?.addEventListener('click', () => {
        try { sessionStorage.setItem(REPLAY_TOUR_MARK, '1'); } catch { /* ohne Speicher kein Rundgang */ }
        closeModal({ force: true });
        navigate('/');
      });
    },
  });
}
