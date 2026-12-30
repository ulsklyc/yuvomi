import { moduleAccentToken } from '/utils/module-accent.ts';
import { currentRoute } from './routes.ts';
import type { ShellRoute } from './routes.ts';
import { swapTheme } from '/utils/view-transition.ts';
import { assetUrl } from '/utils/asset-url.ts';

// --------------------------------------------------------
// Standalone-Modus: Dynamische theme-color Anpassung
// Statusbar-Farbe spiegelt aktuelle Seite / Modal-State wider
// --------------------------------------------------------
const isStandalone = window.matchMedia('(display-mode: standalone)').matches
  || navigator.standalone === true;

/**
 * System-Farbschema als langlebige MediaQueryList. Bewusst ein Modul-Binding
 * und kein `window.matchMedia(...).addEventListener(...)` in einem Rutsch: ohne
 * gehaltene Referenz darf die Engine die Liste einsammeln, und der Listener
 * verstummt irgendwann still. Genutzt vom Auto-Modus-Nachzug des Modul-Akzents.
 */
export const darkSchemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;

/**
 * Setzt die theme-color Meta-Tags (Light + Dark Variante).
 * @param darkColor - Falls nicht angegeben, wird lightColor für beide gesetzt
 */
export function setThemeColor(lightColor: string, darkColor?: string) {
  if (!isStandalone) return;
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  const dark = darkColor || lightColor;

  // DIE METAS FOLGEN DEM SYSTEM, DIE APP FOLGT DER WAHL DES NUTZERS.
  //
  // Die beiden `<meta name="theme-color">` in index.html tragen ein
  // `media="(prefers-color-scheme: …)"`; welche davon gilt, entscheidet also das
  // BETRIEBSSYSTEM. Die App entscheidet es ueber `data-theme` auf <html>. Wer in
  // der installierten PWA auf einem hellen System ausdruecklich Dunkel waehlt,
  // bekam deshalb eine helle Statusbar ueber einer dunklen Seite - und
  // umgekehrt. Ein erneuter Aufruf half nicht: er schrieb dasselbe Paar noch
  // einmal, und die Auswahl davon blieb dieselbe.
  //
  // Bei ausdruecklicher Wahl tragen deshalb BEIDE Metas die aktive Farbe; dann
  // ist gleichgueltig, welche der Browser nimmt. Nur im Automatik-Modus (kein
  // `data-theme`) bleibt das Paar ein Paar - dort ist das System die richtige
  // Quelle.
  const forced = document.documentElement.getAttribute('data-theme');
  const [first, second] = forced === 'dark' ? [dark, dark]
    : forced === 'light' ? [lightColor, lightColor]
      : [lightColor, dark];

  if (metas.length >= 2) {
    metas[0].setAttribute('content', first);
    metas[1].setAttribute('content', second);
  } else if (metas.length === 1) {
    metas[0].setAttribute('content', first);
  }
}

/** Liest eine CSS Custom Property vom :root */
function getCSSToken(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Setzt den Modul-Akzent der Route als Inline-Custom-Property auf <html>.
 *
 * Der Wert ist die AUFGELÖSTE Farbe, keine `var(--module-*)`-Kette: Dritt-
 * anbieter-Module liefern einen literalen Hex-Wert, und ein nicht existierendes
 * `--module-<name>` würde als var()-Kette „invalid at computed-value time"
 * enden statt in den CSS-Fallback `var(--color-accent)` zu laufen.
 *
 * Preis dieser Auflösung: der Inline-Wert ist eine Momentaufnahme des aktuellen
 * Themes. `--module-tasks` wechselt im Dark-Theme von #15803D auf #4ADE80 - die
 * Momentaufnahme tut das nicht. Deshalb MUSS jeder Theme-Wechsel diese Funktion
 * erneut aufrufen (applyTheme + der prefers-color-scheme-Listener für den
 * Auto-Modus), sonst behält die ganze Shell den Akzent des alten Themes und
 * Text darauf fiel im Dunkelmodus auf 2.71:1 statt 7.81:1 - unter WCAG AA.
 */
export function applyModuleAccentForRoute(route: Partial<ShellRoute> | null | undefined) {
  const accentToken = moduleAccentToken(route?.module ?? '');
  const accent = route?.thirdPartyModule?.accent || (accentToken ? getCSSToken(accentToken) : '');
  document.documentElement.style.setProperty('--active-module-accent', accent);
}

/**
 * Setzt theme-color - app-weit auf den Seitengrund, NICHT pro Modul.
 *
 * Bis zum HIG-Rollout trug die Statusbar der installierten PWA den vollen
 * Modul-Tint. In der neuen Welt ist das Chrome direkt darunter neutral
 * (--color-bg, Toolbar ohne Akzentstreifen), der satte Ton darüber war damit
 * eine sichtbare Naht und der lauteste Ton im Bild. Entscheidung von Ulas am
 * 2026-08-06: vereinheitlichen. Die Modul-Identität tragen weiter Nav-Icons,
 * Segmente, Chips und der FAB.
 *
 * Dieselben Werte wie die statischen theme-color-Metas in index.html und
 * offline.html, und dieselben wie `--color-bg` in tokens.css; sie gelten auch
 * für den modullosen Fall (Login, Setup, Join). Fremdmodule mit eigenem Akzent
 * behalten ihre Farbe - ihre Seiten sind nicht Teil dieser Welt.
 *
 * Der Kommentar hat das schon einmal behauptet, ohne dass es stimmte: dunkel
 * stand hier #0C0C0E gegen ein --color-bg von #191816. Seither hält der Guard
 * "the status bar colour is the page background" alle drei Kopien am Token.
 */
export function updateThemeColorForRoute(route: Partial<ShellRoute> | null | undefined) {
  if (route?.thirdPartyModule?.accent) {
    setThemeColor(route.thirdPartyModule.accent, route.thirdPartyModule.accent);
    return;
  }
  setThemeColor('#F5F3ED', '#191816');
}

// --------------------------------------------------------
// Dynamisches Stylesheet-Loading pro Seitenmodul
// --------------------------------------------------------
let activePageStyle: HTMLLinkElement | HTMLStyleElement | null = null;

// DIE @import-ZEILEN DER SEITENBLAETTER, damit der Browser sie gleich mitlaedt
// (Modern-Web-Guidance-Audit, Befund 12). Ein `@import` sieht er erst, wenn
// das Blatt darueber geladen und gelesen ist - eine zweite Rundreise vor dem
// ersten Bild der Seite. `preloadStyleImports()` legt sie als `preload` daneben,
// das `@import` findet die Antwort dann schon vor. Die Tabelle haelt ein Guard
// in test:frontend-audit gleich mit den @import-Zeilen in public/styles/.
const PAGE_STYLE_IMPORTS: Readonly<Record<string, string[]>> = Object.freeze({
  '/styles/budget.css': ['/styles/split-expenses.css', '/styles/subscriptions.css'],
  '/styles/calendar.css': ['/styles/time-grid.css', '/styles/comments.css'],
  '/styles/tasks.css': ['/styles/comments.css'],
  '/styles/dashboard.css': ['/styles/fasting-controls.css'],
  '/styles/health.css': ['/styles/fasting-controls.css'],
  '/styles/schedule.css': ['/styles/time-grid.css'],
  '/styles/settings.css': ['/styles/settings-shell.css'],
});
const _preloadedStyleImports = new Set<string>();

export function preloadStyleImports(href: string) {
  for (const imported of PAGE_STYLE_IMPORTS[href] ?? []) {
    if (_preloadedStyleImports.has(imported)) continue;
    _preloadedStyleImports.add(imported);
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'style';
    // The address the built sheet's @import names (scripts/build/file-versions.ts).
    link.href = assetUrl(imported);
    document.head.appendChild(link);
  }
}

/**
 * The sheet a page style element stands for: an app sheet by its href, an extension sheet by its marker.
 */
const pageStyleHref = (el: Element | null) => el?.getAttribute('data-page-style') || el?.getAttribute('href');

/**
 * EXTENSION CSS GOES TO ITS OWN LAYER (phase 4, D1, decision E4). Every rule of an app sheet
 * sits in a layer (order in tokens.css); an unlayered sheet would beat all of them whatever its
 * specificity. A CSS import with `layer(extensions.sheet)` puts the sheet of an extension into the
 * last layer: above the app for normal rules, below it for `!important`. The sublayer keeps it
 * below what the app writes directly into `extensions` (utils/module-color-overrides.ts). A <style>
 * fires load and error for its import like a <link> does.
 */
function extensionStyle(href: string) {
  const style = document.createElement('style');
  style.setAttribute('data-page-style', href);
  const url = href.replace(/["\\\n]/g, encodeURIComponent);
  style.textContent = `@import url("${url}") layer(extensions.sheet);`;
  return style;
}

export function loadPageStyle(moduleName: string | null, routeStyle: string | null = null, { extension = false } = {}) {
  if (!moduleName && !routeStyle) return { ready: Promise.resolve(), cleanup: () => {}, abandon: () => {} };
  const href = routeStyle || `/styles/${moduleName}.css`;
  // The address the element carries: the build's versioned one (utils/asset-url.ts).
  const url = assetUrl(href);
  if (pageStyleHref(activePageStyle) === url) {
    return { ready: Promise.resolve(), cleanup: () => {}, abandon: () => {} };
  }

  preloadStyleImports(href);
  let link: HTMLLinkElement | HTMLStyleElement;
  if (extension) {
    link = extensionStyle(url);
  } else {
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = url;
    link = sheet;
  }

  const oldLink = activePageStyle;

  const ready = new Promise((resolve) => {
    link.onload = resolve;
    link.onerror = resolve;
  });

  document.head.appendChild(link);
  activePageStyle = link;

  return {
    ready,
    cleanup: () => { if (oldLink) oldLink.remove(); },
    // Die Seite kommt doch nicht (ueberholt): ihr Blatt geht, das alte gilt weiter.
    abandon: () => {
      link.remove();
      if (activePageStyle === link) activePageStyle = oldLink;
    },
  };
}

/**
 * Zieht die Statusbar-Farbe auf das jetzt gültige Theme nach.
 *
 * Der Modul-Akzent ist nicht die einzige eingefrorene Momentaufnahme:
 * `updateThemeColorForRoute` löst `--module-<name>` über denselben `getCSSToken`
 * auf und schreibt das Ergebnis in beide `<meta name="theme-color">`. Ein
 * Attribut nimmt an keiner Kaskade teil, also behielt die Statusbar nach
 * hell↔dunkel die Modulfarbe des alten Themes, während die Shell darunter längst
 * umgeschaltet hatte - dieselbe Regel wie bei applyModuleAccentForRoute, nur für
 * die zweite Momentaufnahme.
 *
 * Sichtbar nur in der installierten PWA: `setThemeColor` steigt außerhalb des
 * Standalone-Modus früh aus. Deshalb fiel es neben dem Akzent-Befund nicht auf.
 */
export function refreshThemeColorForTheme() {
  // Liegt ein Modal über der Seite, gehört die Statusbar ihm: modal.js dunkelt
  // sie beim Öffnen ab und stellt sie über restoreThemeColor selbst wieder her.
  // Ein Nachziehen der Routenfarbe höbe die Abdunklung mitten im offenen Modal
  // auf - der Fall tritt im Auto-Modus ein, wenn das System selbst umschaltet.
  if (document.getElementById('shared-modal-overlay')) return;
  updateThemeColorForRoute(currentRoute());
}

/** Das gewaehlte Theme (Einstellungen): 'light', 'dark' oder das System-Theme. */
export function applyChosenTheme(value: string) {
  // DER GEWAEHLTE WECHSEL BLENDET (Critique R18): alles Sichtbare laeuft im
  // Callback von swapTheme - als Blende ueber die Wurzel, wo der Browser sie
  // kann, sonst synchron wie bisher. Der Nachtwechsel des Wandmodus ruft
  // diese Funktion nie (utils/wall-mode.ts) und bleibt ohne Blende.
  swapTheme(() => {
    if (value === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else if (value === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    // Der Modul-Akzent liegt als aufgelöste Farbe im Inline-Style von <html> und
    // folgt der CSS-Kaskade daher NICHT. Ohne dieses Nachziehen behielte die
    // ganze Shell (Buttons, Fokusringe, FAB, aktive Nav-Pille) den Akzent des
    // vorherigen Themes. Begründung an applyModuleAccentForRoute.
    applyModuleAccentForRoute(currentRoute());
    // Die Statusbar im Standalone-Modus trägt dieselbe eingefrorene
    // Momentaufnahme, siehe refreshThemeColorForTheme.
    refreshThemeColorForTheme();
  });
  // Persistenz zuletzt und fehlertolerant: ein werfendes localStorage (Safari
  // Privatmodus, Quota) darf das sichtbare Anwenden nicht abbrechen. Vorher
  // stand diese Zeile zuerst - warf sie, fiel der Aufrufer in den
  // Einstellungen auf ein direktes data-theme zurück und liess den Akzent
  // stehen. Derselbe Schlüssel wird dort ohnehin über safeStorageSet
  // geschrieben, hier geht also nichts verloren.
  try {
    localStorage.setItem('yuvomi-theme', value);
  } catch {
    // Theme gilt für diese Sitzung, überlebt den Reload aber nicht.
  }

  // #3291: `/manifest.webmanifest` legt Status- und Gestenleiste der
  // installierten Android-PWA fest, bevor irgendein Skript dieser Seite
  // laeuft - `localStorage` erreicht die Route also nie. Dieses Cookie ist
  // das einzige Signal, das beim naechsten Abruf des Manifests mitkommt (die
  // Route liest es in server/index.js). `max-age` absichtlich lang: das
  // Cookie soll die Wahl ueberleben, nicht die Sitzung.
  try {
    document.cookie = `yuvomi-theme=${value}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    // Ohne Cookie bleibt die installierte App beim hellen Standardfarbpaar.
  }
}
