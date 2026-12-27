import { shellState, routerState } from './state.ts';
import type { PageModule } from './state.ts';
import { allRoutes } from './routes.ts';
import { preloadStyleImports } from './page-style.ts';
import { navItems } from './ports.ts';
import { assetUrl } from '/utils/asset-url.ts';

// --------------------------------------------------------
// Modul-Cache: verhindert redundante dynamic imports bei Navigation
// --------------------------------------------------------
const moduleCache = new Map<string, PageModule>();

// --------------------------------------------------------
// Seitenmodule im Build (Phase 1a, Abschnitt D). `import(route.page)` mit einem
// Variablenpfad kann Vite nicht verfolgen; `import.meta.glob` nennt ihm jede
// Datei unter pages/, und der Build legt sie als eigene, gehashte Chunks ab.
// Die Tabelle ROUTES behaelt ihre Quellpfade: sie sind die Schluessel hier
// ('../..' + route.page) und in der Adressliste, die der Build in index.html legt
// (#yuvomi-page-urls, scripts/build/vite-plugins.ts), damit das Vorwaermen
// (`modulepreload`) die gebaute Datei trifft. Ein Pfad ohne Loader ist ein
// Drittmodul unter /api/v1/modules/assets/ und laedt wie bisher.
// Phase 4, B4 (Entscheidung E1): eine Seite ist `pages/<modul>.js` oder der
// Ordner `pages/<modul>/` mit `index.ts` als einzigem Einstieg (die Route nennt
// dann '/pages/<modul>/index.ts'); Teile im Ordner laedt die Seite selbst per
// `import()`, sie sind privat (depcruise page-private). Kein Modul steht in
// beiden Formen (test:page-folders). Seit den Konto-Seiten (Phase 4, R4) gibt
// es nur noch die Ordnerform; die erste Form ist aus der Liste gefallen.
// --------------------------------------------------------
const PAGE_LOADERS = import.meta.glob('../../pages/*/index.ts');

let _pageUrls: Record<string, string> | null = null;
let _pageImports: { files?: string[]; pages?: Record<string, number[]> } | null = null;

/** The chunks a page chunk imports statically and the start does not already load (#yuvomi-page-imports). */
function pageImportUrls(pagePath: string): string[] {
  if (_pageImports === null) {
    try {
      _pageImports = JSON.parse(document.getElementById('yuvomi-page-imports')?.textContent || '{}');
    } catch {
      _pageImports = {};
    }
  }
  const named = Object.prototype.hasOwnProperty.call(_pageImports?.pages ?? {}, pagePath) ? _pageImports?.pages?.[pagePath] ?? [] : [];
  // DOM text that ends up in `link.href`: only a chunk under /assets/, as in pageModuleUrl().
  return named.map((at) => _pageImports?.files?.[at] ?? '').filter((url) => /^\/assets\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.js$/.test(url));
}

// Vite replaces `import.meta.env.DEV` with a constant; in Node (tests) it is absent.
const VITE_DEV_SERVER = Boolean(import.meta.env?.DEV);

/**
 * Die ausgelieferte Adresse eines Seitenmoduls: im Build die gehashte Datei
 * aus der Liste in index.html, unter `vite dev` (keine Liste) die Quelle.
 * The test layout (build:browser-tests) has no list either, but it compiles:
 * a page folder's `index.ts` is served as `index.js` there.
 */
function pageModuleUrl(pagePath: string): string {
  if (_pageUrls === null) {
    try {
      _pageUrls = JSON.parse(document.getElementById('yuvomi-page-urls')?.textContent || '{}');
    } catch {
      _pageUrls = {};
    }
  }
  // Die Liste ist DOM-Text und landet in `link.href` (CodeQL: DOM-Text als
  // Adresse). Der Build schreibt nur Chunks unter /assets/ (vite.config.ts,
  // Rolldown-Standard `assets/[name]-[hash].js`); alles andere, auch eine
  // eingeschleuste Adresse, faellt auf den Quellpfad der Route zurueck.
  const built = Object.prototype.hasOwnProperty.call(_pageUrls ?? {}, pagePath) ? _pageUrls?.[pagePath] : null;
  if (typeof built === 'string' && /^\/assets\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.js$/.test(built)) return built;
  return !VITE_DEV_SERVER && /^\/pages\/[A-Za-z0-9_-]+\/index\.ts$/.test(pagePath) ? pagePath.replace(/\.ts$/, '.js') : pagePath;
}

function loadPageModule(pagePath: string): Promise<PageModule> {
  const load = PAGE_LOADERS[`../..${pagePath}`];
  return load ? load() : import(/* @vite-ignore */ pagePath);
}

// Reload-Schleifen-Bremse: ein durch einen Modulfehler ausgelöster Reload darf
// sich nicht wiederholen, wenn der Fehler nach dem Reload fortbesteht (echter
// Bug statt Versions-Mischzustand). Zeitbasiert statt einmalig, damit ein
// späteres, echtes Update wieder reloaden darf.
const RELOAD_GUARD_KEY = 'yuvomi-stale-shell-reload';
const RELOAD_GUARD_MS  = 30000;

export function reloadOnce() {
  try {
    const last = parseInt(sessionStorage.getItem(RELOAD_GUARD_KEY) || '0', 10);
    if (Date.now() - last < RELOAD_GUARD_MS) return false;
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch { /* sessionStorage gesperrt (Private Mode) → Reload trotzdem wagen */ }
  location.reload();
  return true;
}

/**
 * Erkennt Fehler, die ein Reload heilt: ein gegen eine alte Abhängigkeit
 * gebundenes Modul (SyntaxError) oder ein Modul, das gar nicht erst geladen
 * werden konnte (TypeError). Offline ist Letzteres normal und kein Grund für
 * einen Reload - dann greift die reguläre Fehlerbehandlung.
 */
function isStaleModuleError(err: unknown) {
  if (err instanceof SyntaxError) return true;
  return err instanceof TypeError && navigator.onLine;
}

export async function importPage(pagePath: string): Promise<PageModule> {
  // Nur wenn der Reload wirklich angestoßen wurde, bleibt das Promise offen.
  // Greift die Schleifen-Bremse, wird regulär importiert: ein hängendes
  // Promise ohne folgenden Reload ließe die Seite dauerhaft im Skelett stehen.
  if (shellState.shellStale && reloadOnce()) {
    return new Promise(() => {});
  }
  if (!moduleCache.has(pagePath)) {
    try {
      moduleCache.set(pagePath, await loadPageModule(pagePath));
    } catch (err) {
      moduleCache.delete(pagePath);
      // Zweiter Rettungsanker: das Update kam ohne Vorankündigung durch (der
      // Service Worker kann den Tab zwischen zwei Fetches übernehmen). Reload
      // statt Fehlerbildschirm - beim zweiten Mal fällt der Fehler durch.
      if (isStaleModuleError(err) && reloadOnce()) {
        return new Promise(() => {});
      }
      throw err;
    }
  }
  return moduleCache.get(pagePath)!;
}

// --------------------------------------------------------
// Prefetch: Seitenmodul + CSS auf Absicht (Hover/Touch) und im Leerlauf
// vorwärmen. Ohne Bundler löst jeder navigate() erst beim Klick den ES-Modul-
// Import-Wasserfall (Seite + transitive Imports) und einen frischen CSS-Fetch
// aus — der spürbare Verzug vor dem Skeleton. `modulepreload` lädt und parst
// den kompletten Modulgraphen vorab (ein späteres import() löst dann sofort aus
// dem Cache auf), `prefetch` wärmt das Stylesheet ohne es anzuwenden.
// Reine Resource-Hints: kein Modul wird vorzeitig ausgeführt.
// --------------------------------------------------------
const _prefetchedPages = new Set<string>();
const _prefetchedStyles = new Set<string>();
const _prefetchedChunks = new Set<string>();

/** The page's static imports, each once: pages share most of them. */
function preloadPageImports(pagePath: string, priority: 'high' | 'low' | null) {
  for (const url of pageImportUrls(pagePath)) {
    if (_prefetchedChunks.has(url)) continue;
    _prefetchedChunks.add(url);
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = url;
    if (priority) link.fetchPriority = priority;
    document.head.appendChild(link);
  }
}

export function prefetchRoute(path: string | null | undefined, { now = false, priority = null }: { now?: boolean; priority?: 'high' | 'low' | null } = {}) {
  if (!path) return;
  // Nach angekündigtem Update nichts mehr vorwärmen: ein modulepreload zieht den
  // kompletten Modulgraph in die Modul-Map und würde neue Seitenmodule gegen die
  // alten geteilten Module binden, bevor der Reload greift (#616).
  if (shellState.shellStale) return;
  const route = allRoutes().find((r) => r.path === path);
  if (!route) return;

  if (route.page && !moduleCache.has(route.page) && !_prefetchedPages.has(route.page)) {
    _prefetchedPages.add(route.page);
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = pageModuleUrl(route.page);
    // modulepreload laedt mit hoher Prioritaet. Das Vorwaermen im Leerlauf
    // (warmPrimaryRoutes, rund 19 Module) gibt `low` mit, damit es nichts
    // verdraengt, was die offene Seite gerade braucht; ohne Unterstuetzung
    // bleibt es beim Standard (Modern-Web-Guidance-Audit, Befund 11). Die
    // statischen Importe der Seite holt Chrome dabei nicht mit (gemessen:
    // 15 Seitenmodule, alle `Low`, keine Abhaengigkeit); die kommen erst
    // beim Aufruf. Deshalb nennt der Build sie (#yuvomi-page-imports) und sie
    // werden mit derselben Prioritaet einzeln vorgeladen.
    if (priority) link.fetchPriority = priority;
    document.head.appendChild(link);
    preloadPageImports(route.page, priority);
  }

  const cssHref = route.style || (route.module && !route.thirdPartyModule ? `/styles/${route.module}.css` : null);
  if (cssHref && !_prefetchedStyles.has(cssHref)) {
    _prefetchedStyles.add(cssHref);
    const link = document.createElement('link');
    // Die Startroute braucht ihr Blatt SOFORT (Critique R19): `prefetch` legte
    // es nur in den HTTP-Cache, und solange Blaetter mit `no-cache` ausgeliefert
    // wurden, holte loadPageStyle() es gleich danach ein zweites Mal ueber die
    // Leitung (gemessen: dashboard.css zweimal, 57 KB und eine Rundreise).
    // `preload` reicht die Antwort direkt an den <link rel="stylesheet"> weiter.
    link.rel = now ? 'preload' : 'prefetch';
    link.as = 'style';
    link.href = assetUrl(cssHref);
    document.head.appendChild(link);
    // Die Startroute laedt ihre Importe gleich mit; beim Vorwaermen im
    // Leerlauf genuegt das, was loadPageStyle() beim Aufruf nachholt.
    if (now) preloadStyleImports(cssHref);
  }
}

// Nach dem Mount die sichtbaren Hauptnavigations-Ziele im Leerlauf vorwärmen,
// damit schon die erste Navigation ohne Kaltstart-Wasserfall auskommt.
// saveData respektiert Datensparmodus; das Dashboard (currentPath) wird
// übersprungen, da bereits geladen.
export function warmPrimaryRoutes() {
  if (navigator.connection?.saveData) return;
  const run = () => {
    try {
      navItems().forEach((item) => {
        if (item.path && item.path !== routerState.currentPath) prefetchRoute(item.path, { priority: 'low' });
      });
    } catch { /* Prefetch ist rein spekulativ — Fehler nie eskalieren. */ }
  };
  if ('requestIdleCallback' in window) {
    requestIdleCallback(run, { timeout: 2500 });
  } else {
    setTimeout(run, 1200);
  }
}
