import { t } from '/i18n.js';
import { api } from '/api.js';
import { peekModules } from '/shell/modules.ts';
import { peekNavigation } from '/shell/navigation.ts';
import { renderSubTabs, selectSubTab, setSubTabBadge, scrollActiveSubTabIntoView } from '/utils/sub-tabs.ts';
import { navigationFrom } from '/utils/view-transition.ts';
import { MODULE_ICON, moduleIconEl } from '/nav-icons.ts';
import { todayKey } from '/shared/date.ts';
import { KITCHEN_MODULES as KITCHEN_MODULES_SOURCE } from '/utils/module-accent.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';


// Reihenfolge = Küchen-Kreislauf: planen → kochen → einkaufen → lagern.
//
// DIE ABLEITUNG LÄUFT SEIT 2026-08-18 ANDERSHERUM: die Modul-Ids stehen in
// `/utils/module-accent.ts`, die Routen entstehen hier daraus. Vorher war es
// umgekehrt, und das ging so lange gut, wie niemand ausserhalb dieser Datei die
// Gruppe brauchte - der geteilte Ton-Auflöser tut es, und diese Datei wird vom
// Test-Loader gestubt. Die Begründung steht dort; die Aussage ist dieselbe wie
// vorher: EINE Quelle für die Frage „gehört dieses Modul zur Küche?".
export { KITCHEN_MODULES } from '/utils/module-accent.ts';
export const KITCHEN_ROUTES = Object.freeze(KITCHEN_MODULES_SOURCE.map((mod) => `/${mod}`));
export const KITCHEN_STORAGE_KEY = 'yuvomi-kitchen-tab';

// TEXT-REITER OHNE ZEICHEN (R22 S9, DESIGN.md D3). Am Desktop trug die Kueche
// als einzige Unternavigation eine Glyphe vor jedem Wort - Budget,
// Belohnungen, Haushaltshilfe und Schichtplan fuehren nur das Wort, und mobil
// wich das Zeichen hier ohnehin schon. Die Modulzeichen stehen in Seitenleiste
// und Tab-Leiste; die Reiter benennen nur die Station.
type TabSpec = { route: string; labelKey: string };
type KitchenSummary = {
  shopping?: { open?: number } | null;
  pantry?: { attention?: number } | null;
};
type BadgeSpec = {
  route: string;
  pick: (d: KitchenSummary) => number;
  label: (count: number) => string;
  tone?: string;
};

const TABS = () => [
  { route: '/meals',    labelKey: 'nav.meals'    },
  { route: '/recipes',  labelKey: 'nav.recipes'  },
  { route: '/shopping', labelKey: 'nav.shopping' },
  { route: '/pantry',   labelKey: 'nav.pantry'   },
].filter(({ route }) => !peekModules()?.isModuleDisabled(route.slice(1)));

export function getLastKitchenRoute(): string {
  try {
    const stored = sessionStorage.getItem(KITCHEN_STORAGE_KEY) as string;
    if (KITCHEN_ROUTES.includes(stored) && !peekModules()?.isModuleDisabled(stored.slice(1))) {
      return stored;
    }
  } catch { /* ignore */ }
  const first = ['meals', 'recipes', 'shopping', 'pantry'].find((m) => !peekModules()?.isModuleDisabled(m));
  return first ? `/${first}` : '/meals';
}

export function isKitchenRoute(path: string | null | undefined): boolean {
  return KITCHEN_ROUTES.includes(path as string);
}

// --------------------------------------------------------
// Kreislauf-Zustand in der Leiste
// --------------------------------------------------------

/**
 * Die Tab-Leiste trägt den Zustand der Nachbar-Stationen.
 *
 * WARUM: Der Kreislauf planen → kochen → einkaufen → lagern ist die Produktidee
 * dieses Moduls, und erzählt wurde er ausschließlich in den vier
 * Leerzustands-Hinweisen. Mit dem ersten Datensatz verschwand er, und übrig blieben
 * vier Schubladen (Critique 2026-07-30, P1). Mit „Einkaufen 12" neben „Vorrat 8"
 * ist der nächste Schritt immer sichtbar.
 *
 * WARUM REZEPTE UND MAHLZEITEN KEINS BEKOMMEN: ein Badge sagt „dort wartet
 * etwas". Eine Rezeptsammlung hat keinen offenen Zustand - „6 Rezepte" wäre eine
 * Bestandszahl, keine Aufforderung.
 *
 * Der Essensplan hatte eins („{{count}} freie Mahlzeiten diese Woche") und es
 * zählte das Gegenteil: nicht was wartet, sondern was fehlt, gemessen an einem
 * Maximum, das niemand füllen will. Sichtbare Mahlzeitentypen × 7 Tage minus die
 * belegten Slots - bei leerer Woche und vier Typen also 28, die lauteste Zahl in
 * der Leiste, ausgerechnet für den Zustand „nichts geplant". Dazu zählte es Tage
 * mit, die schon vorbei waren: freitags stand das Frühstück vom Montag in der
 * Zahl, und das lässt sich nicht mehr planen. Eine Aufforderung, die
 * Unerreichbares mitzählt und die Null nie erreicht, ist keine. Die freien Slots
 * auf der Seite selbst erzählen es vollständiger.
 *
 * Übrig bleiben die zwei Stationen, die wirklich einen offenen Vorrat haben:
 * offene Artikel auf der Einkaufsliste, Vorratsartikel mit einer Frist.
 *
 * WARUM DER AKTIVE TAB KEIN BADGE TRÄGT: das Badge sagt „dort wartet etwas". Auf dem
 * Tab, auf dem man steht, sagt die Seite das vollständiger - die Einkaufsliste hat
 * ihre Zähler-Chips pro Liste, der Vorrat seine Filter-Chips („Abgelaufen 2",
 * „Fast leer 8"), der Essensplan zeigt die freien Slots als leere Kacheln.
 *
 * Das ist nicht nur Redundanzvermeidung, es löst ein Problem: eine Zahl auf dem
 * aktiven Tab müsste nach JEDER Mutation der eigenen Seite nachgezogen werden -
 * abhaken, löschen, Menge ändern, Mahlzeit anlegen. Entweder man verdrahtet
 * zwanzig Aufrufstellen oder man zeigt eine veraltete Zahl direkt neben der
 * korrekten. Der inaktive Tab hat dieses Problem nicht: seine Zahl kann sich nur
 * durch einen Transfer ändern, und die vier Transfers rufen refreshKitchenBadges()
 * selbst auf.
 */
// Das `aria-label` ERSETZT den Namen des Tabs, es ergänzt ihn nicht. Deshalb wird
// der Tabname vorangestellt und die Locale-Keys tragen nur das Zustandsfragment -
// ohne das hörte ein Screenreader „12 offene Artikel" und wüsste nicht, wohin der
// Knopf führt.
const BADGES = [
  {
    route: '/shopping',
    pick: (d: KitchenSummary) => d.shopping?.open ?? 0,
    label: (count: number) => `${t('nav.shopping')}: ${t('nav.shoppingOpen', { count })}`,
  },
  {
    route: '/pantry',
    pick: (d: KitchenSummary) => d.pantry?.attention ?? 0,
    // Der einzige Ton-Ausschlag: abgelaufene und fast leere Artikel sind das
    // einzige Küchen-Signal mit einer Frist.
    tone: 'warning',
    label: (count: number) => `${t('nav.pantry')}: ${t('nav.pantryAttention', { count })}`,
  },
] as BadgeSpec[];

/** Aktuelle Leiste; der Zustand wird nachgeladen, nachdem sie schon steht. */
let _bar: HTMLElement | null = null;
/** Optionale Werkzeugzone am rechten Ende der Leiste (z.B. Suchschalter). */
let _trailing: HTMLElement | null = null;
/** Die gleitende Kapsel der stehenden Leiste - eine, nie mehr. */
let _indicator: ReturnType<typeof attachSegmentIndicator> | null = null;
let _activeRoute: string | null = null;
let _refreshTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Die letzte Antwort von /kitchen/summary. Sie haelt den PLATZ der Zahlen
 * (Critique 2026-09-26, A4): die Leiste zeichnet ihre Badges beim Tabwechsel
 * sofort aus dem letzten Stand, statt 22px breiter zu werden, sobald die
 * Antwort kommt - sonst verschoebe sich das Ziel der gleitenden Kapsel mitten
 * in der Bewegung. Der Abruf danach zieht nur nach, was sich geaendert hat.
 */
let _lastSummary: KitchenSummary | null = null;

function applyBadges(data: KitchenSummary | null): void {
  if (!_bar || !data) return;
  for (const { route, pick, label, tone } of BADGES) {
    const count = route === _activeRoute ? 0 : Number(pick(data)) || 0;
    setSubTabBadge(_bar, route, count > 0 ? { count, tone, label: label(count) } : null);
  }
}

async function loadBadges(): Promise<void> {
  // Die Antwort gehoert der Leiste, die sie angefragt hat. Wer die Kueche
  // verlaesst und wieder betritt (auch ueber Ab- und Anmelden), bekommt eine
  // neue - eine Antwort, die ueber diesen Tausch hinweg ankommt, schriebe
  // sonst fremde Zahlen in Cache und Leiste (Codex an #1476).
  const bar = _bar;
  if (!bar?.isConnected) return;
  try {
    // `today` kommt vom Client: „abgelaufen" hängt am lokalen Kalendertag, und der
    // Server rechnet in UTC (siehe server/routes/kitchen.js).
    const res = await api.get(`/kitchen/summary?today=${encodeURIComponent(todayKey())}`);
    const data = res.data ?? {};
    if (bar !== _bar || !bar.isConnected) return;
    _lastSummary = data;
    applyBadges(data);
    // Die Zahlen machen die Leiste breiter (je 22px gemessen). Bei 320px läuft sie
    // damit über, und der aktive Tab - beim Rendern korrekt eingescrollt - konnte
    // danach teilweise außerhalb liegen.
    scrollActiveSubTabIntoView(_bar);
  } catch {
    // Ein fehlender Zustand ist kein Fehler, den der Nutzer sehen muss: die Leiste
    // navigiert weiter, sie erzählt nur weniger. Genau wie vor diesem Zusatz.
  }
}

/**
 * Lädt die Zahlen neu. Debounced, weil die aufrufenden Renderer in Serie feuern
 * (ein Abhaken löst in der Einkaufsliste mehrere Teil-Renders aus).
 *
 * Aufrufer sind die VIER TRANSFERS - nicht jede Mutation: nur ein Transfer ändert
 * die Zahl eines anderen Tabs, und nur die wird angezeigt (der aktive Tab trägt
 * kein Badge, siehe oben). Alles andere deckt der Abruf beim Seitenwechsel ab.
 */
export function refreshKitchenBadges(): void {
  clearTimeout(_refreshTimer as ReturnType<typeof setTimeout> | undefined);
  _refreshTimer = setTimeout(loadBadges, 200);
}

// --------------------------------------------------------
// Die gleitende Kapsel
// --------------------------------------------------------

/**
 * DIE LEISTE STEHT, DIE KAPSEL GLEITET (Critique 2026-09-26, A4 P2).
 *
 * Ein Kuechen-Tab ist ein Routenwechsel, und bis hierher baute jede der vier
 * Seiten ihre eigene Leiste: die angetippte Leiste glitt mit der Seite herein
 * (20px + Blende), die aktive Pille sprang. "Ein Ort mit vier Tabs" fuehlte
 * sich an wie vier Seiten. Apples Segmented Control steht still, nur die
 * Auswahl gleitet.
 *
 * Deshalb zwei Dinge:
 *   1. Die Leiste ist ueber einen Wechsel INNERHALB der Kueche derselbe Knoten.
 *      Die naechste Seite haengt ihn wieder ein, statt einen neuen zu bauen,
 *      und die View Transition zeigt von ihm nur das lebende Bild
 *      (`kitchen-tabs` in layout.css) - er steht.
 *   2. Die Auswahl ist eine eigene Kapsel unter den Labels, keine Flaeche am
 *      Tab. Sie gleitet per Web Animations vom alten zum neuen Tab. Web
 *      Animations und nicht `transition`: das Wiedereinhaengen beim
 *      Seitentausch bricht eine CSS-Transition ab, eine Script-Animation laeuft
 *      weiter.
 *
 * DIE KAPSEL STEHT IM FRAME DES NEUEN INHALTS AM ZIEL (Critique R22, D1).
 * Bis dahin begann sie beim Tipp zu gleiten und war am Ziel, bevor der Koerper
 * wechselte. Jetzt bleibt die Auswahl beim Tipp stehen (`markOnNavigate:
 * false`), und die naechste Seite zieht sie beim Wiedereinhaengen nach - im
 * Update-Callback des Seitenwechsels, ohne Gleiten. Wie die Pille der unteren
 * Kapsel (updateNav in shell/router/nav-update.ts). Quittiert ist der Tipp durch den
 * Druckzustand des Reiters.
 *
 * Die Kapsel selbst ist seit der Re-Critique 2026-09-27 der geteilte Baustein
 * aller Segment-Leisten (utils/segment-indicator.ts): Messen, Gleiten,
 * Nachziehen bei Groessenwechseln (auch dem Ein-/Ausklappen der Seitenleiste,
 * A1 P2-1) stehen dort. Hier bleibt, WANN sie gleitet.
 */
function placeIndicator({ glide = false }: { glide?: boolean } = {}): void {
  _indicator?.place({ glide });
}

/**
 * Passt die stehende Leiste noch? Ziele UND Beschriftungen: nach einem
 * Sprachwechsel zeichnet der Router dieselbe Route neu, und eine nur nach
 * Zielen verglichene Leiste bliebe in der alten Sprache stehen.
 */
function sameTabs(bar: HTMLElement, tabs: TabSpec[]): boolean {
  if (bar.getAttribute('aria-label') !== t('nav.kitchen')) return false;
  const els = [...bar.querySelectorAll<HTMLElement>('[data-tab-id]')];
  return els.length === tabs.length && tabs.every(({ route, labelKey }, i) =>
    els[i].dataset.tabId === route
    && els[i].querySelector('.sub-tab__label')?.textContent === t(labelKey));
}

/**
 * Die stehende Leiste auf die Route ziehen, auf der die App wirklich steht.
 * Der Router nimmt waehrend einer laufenden Navigation keine zweite an; die
 * Leiste hat den zweiten Tipp dann schon markiert, und niemand zeichnete sie
 * danach neu - Einkauf offen, Vorrat aktiv und als letzte Kuechen-Route gemerkt.
 */
function syncToLocation(): void {
  const path = location.pathname;
  if (!_bar?.isConnected || !isKitchenRoute(path) || path === _activeRoute) return;
  _activeRoute = path;
  selectSubTab(_bar, path);
  applyBadges(_lastSummary);
  placeIndicator({ glide: true });
}

/**
 * Tipp auf einen Tab: die Seite wechselt, und mit ihr Auswahl, Zahlen und
 * Kapsel (renderKitchenTabsBar, D1).
 */
function onTabChosen(route: string): void {
  // Abgelehnt loest das Promise sofort auf, angenommen nach dem Render - beide
  // Male steht danach fest, wo die App ist.
  Promise.resolve(peekNavigation()?.navigate(route)).finally(syncToLocation);
}

export function renderKitchenTabsBar(container: HTMLElement, activeRoute: string): HTMLElement {
  container.classList.add('has-kitchen-tabs');
  _activeRoute = activeRoute;

  const tabs = TABS();
  // Nur innerhalb der Kueche bleibt die Leiste stehen. Wer von aussen kommt,
  // bekommt eine frische - dort gibt es nichts, von wo die Kapsel gleiten
  // koennte, und die Leiste blendet mit der Seite ein.
  if (_bar && isKitchenRoute(navigationFrom()) && sameTabs(_bar, tabs)) {
    container.insertAdjacentElement('afterbegin', _bar);
    selectSubTab(_bar, activeRoute);
    applyBadges(_lastSummary);
    // Das Wiedereinhaengen setzt den waagrechten Scrollstand zurueck.
    scrollActiveSubTabIntoView(_bar);
    // Ohne Gleiten und SYNCHRON: der Beobachter der Kapsel faende danach
    // dieselbe Lage vor und gliede nicht mehr los (D1).
    placeIndicator();
    refreshKitchenBadges();
    return _bar;
  }

  // Eine frische Leiste zeichnet ihre Zahlen nur aus einem frischen Abruf. Der
  // letzte Stand dient allein dem Gleiten innerhalb der Kueche; von aussen
  // koennte er einem anderen Konto gehoeren (Abmelden, Anmelden ohne Neuladen)
  // und bliebe bei einem gescheiterten Abruf fuer immer stehen.
  _lastSummary = null;
  // Die Kapsel der vorigen Leiste geht mit ihr - ihre Beobachter auch.
  _indicator?.destroy();
  _indicator = null;
  _bar = renderSubTabs(container, {
    // Zielorte, keine Sichten: die vier Küchen-Routen sind vier eigenständige
    // Module (eigener `module:`-Wert in shell/router/routes.ts, eigene Seitendatei, einzeln
    // abschaltbar). Die Leiste wird damit zur Navigation aus echten Links -
    // cmd-Klick öffnet den Vorrat im neuen Tab, wie überall sonst in der Shell.
    semantics: 'nav',
    tabs: tabs.map(({ route, labelKey }) => ({ id: route, label: t(labelKey) })),
    activeId: activeRoute,
    storageKey: KITCHEN_STORAGE_KEY,
    extraClass: 'kitchen-tabs-bar',
    ariaLabel: t('nav.kitchen'),
    title: t('nav.kitchen'),
    // DER ABSENDER DER KÜCHE STEHT EINMAL, UND ZWAR HIER. Die vier Küchen-Köpfe
    // bekommen keinen: sie teilen EINEN Tint, weil sie EIN Raum sind - vier
    // Siegel wiederholten denselben Absender bei jedem Tabwechsel, und zwei der
    // vier Köpfe (Rezepte, Vorrat) tragen gar keinen Seitentitel, hätten also
    // einen Absender ohne Brief. Das Besteck ist dasselbe Zeichen, das die
    // Bottom-Nav für „Küche" führt (kitchenNavButtonEl in shell/router/nav-elements.ts).
    sealIcon: () => moduleIconEl(MODULE_ICON.kitchen),
    insertPosition: 'afterbegin',
    markOnNavigate: false,
    onChange: onTabChosen,
  } as Parameters<typeof renderSubTabs>[1]);
  _indicator = attachSegmentIndicator(_bar, { itemSelector: '.sub-tab' });
  _trailing = document.createElement('div');
  _trailing.className = 'kitchen-tabs-bar__trailing';
  _bar.appendChild(_trailing);
  applyBadges(_lastSummary);
  scrollActiveSubTabIntoView(_bar);
  placeIndicator();

  refreshKitchenBadges();
  return _bar;
}

/**
 * Setzt den Inhalt der Trailing-Zone der Küchenleiste.
 * Wird von jedem Küchen-Modul aufgerufen: Rezepte und Vorrat übergeben einen
 * Suchschalter, Mahlzeiten und Einkauf übergeben null (leert die Zone).
 */
export function setKitchenTabsTrailing(content: Node | null): void {
  if (!_trailing) return;
  _trailing.replaceChildren(...(content ? [content] : []));
}

/**
 * Richtet den Suchschalter in der Trailing-Zone ein und klappt die zweite
 * Kopfzeile auf Mobilgeräten beim ersten Laden ein.
 *
 * Gemeinsamer Baustein für Rezepte und Vorrat: beide zeigen einen Suchschalter
 * in der Tab-Leiste und klappen ihre Zeile 2 auf Mobilgeräten anfangs ein.
 *
 * @param opts
 * @param opts.toolbar  - die page-toolbar, die is-collapsed bekommt
 * @param opts.searchId - id des Suchfeldes (#recipes-search etc.)
 * @param opts.ariaLabel - aria-label des Schalters
 * @param opts.btnClass - Klasse des Schalters (z.B. recipes-search-toggle)
 * @param opts.container - der Seiten-Container (für querySelector)
 */
export function mountKitchenSearchTrailing({ toolbar, searchId, ariaLabel, btnClass, container }: { toolbar: Element; searchId: string; ariaLabel: string; btnClass: string; container: Element }): void {
  const btn = document.createElement('button');
  btn.type = 'button';
  // `btn--icon-tight` ist die 24px-Variante der Shell (layout.css): die Leiste
  // passt bei 375px nur mit ihr, und die Trefferflaeche holt das ::before der
  // Zone wieder auf --target-base zurueck.
  btn.className = `btn btn--icon btn--icon-tight btn--ghost ${btnClass}`;
  btn.setAttribute('aria-label', ariaLabel);
  btn.insertAdjacentHTML('beforeend', '<i data-lucide="search" aria-hidden="true"></i>');
  btn.addEventListener('click', () => container.querySelector<HTMLElement>(`#${searchId}`)?.focus());
  setKitchenTabsTrailing(btn);

  if (typeof MutationObserver !== 'undefined' && window.matchMedia('(max-width: 639px)').matches) {
    const mo = new MutationObserver(() => {
      if (toolbar.classList.contains('page-toolbar--fold-row')) {
        toolbar.classList.add('is-collapsed');
        mo.disconnect();
      }
    });
    mo.observe(toolbar, { attributes: true, attributeFilter: ['class'] });
  }
}
