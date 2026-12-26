import { navBadgeCountsFrom, setNavBadge, moduleCountsFrom } from '/utils/nav-badges.ts';
import { t } from '/i18n.js';
import { routerState } from './state.ts';
import { navItems } from './ports.ts';
import { api } from '/api.js';

/* Zählstände der Modulkacheln im „Mehr"-Sheet.
 *
 * Sie kommen aus EINEM späteren /dashboard-Abruf beim ersten Öffnen des
 * Sheets, nicht aus einem eigenen Endpunkt und nicht aus zehn Modul-Requests:
 * die Nutzlast liegt fertig da, sie beantwortet die Sichtbarkeitsfrage je
 * Modul bereits korrekt, und in den meisten Sitzungen ist sie ohnehin warm.
 * Ohne Antwort bleiben die Kacheln einfach ohne Badge - das ist der Normalfall
 * beim allerersten Öffnen und kein kaputter Zustand.
 *
 * WAS WARTET, NICHT WAS EXISTIERT. Deshalb steht hier weder die Zahl der
 * Geburtstage noch die der Notizen: sie zählen Bestand. Ein Badge, das immer
 * leuchtet, ist keine Nachricht mehr. */
export let _moduleCounts: Record<string, number> = {};
let _moduleCountsAt = 0;
// Generation der Sitzung: steigt bei jedem Zuruecksetzen, damit eine noch
// laufende Abfrage ihr Ergebnis nicht in die neue Sitzung traegt.
let _moduleCountsGen = 0;
const MODULE_COUNTS_TTL = 60_000;


/**
 * Die Zaehlstaende gehoeren der SITZUNG, nicht dem Geraet.
 *
 * `_moduleCounts` und sein Zeitstempel sind Modulzustand und ueberlebten einen
 * Kontowechsel: meldet sich innerhalb der 60s-TTL ein anderes Familienmitglied
 * an, baut die neue Shell ihre Badges aus den Zahlen des vorigen - offene
 * Aufgaben, Einkauf, Belohnungen, Dosen -, und das Oeffnen des Mehr-Blattes
 * ueberspringt den Abruf, bis die alte TTL ablaeuft (Codex-Review zu PR #754).
 * Dieselbe Ueberlegung, aus der `auth:expired` schon den API-Cache und die
 * Scrollstaende vergisst.
 */
export function resetModuleCounts() {
  _moduleCounts = {};
  _moduleCountsAt = 0;
  // Und der Generationszähler steigt: eine Antwort, die noch unterwegs ist,
  // gehört der alten Sitzung und darf den Speicher nicht wieder füllen.
  _moduleCountsGen += 1;
}

/**
 * DIE ZAHLEN AM NAV-ZIEL, BEVOR DAS MODUL GELADEN WURDE (#868).
 *
 * Gemeldet war: nach dem Anmelden fehlt das Badge mit den ueberfaelligen
 * Aufgaben, es erscheint erst nach einem Besuch der Aufgaben. Der Grund lag
 * nicht in der Anzeige, sondern in der Quelle - die Zahl kam aus dem Zustand
 * eines Moduls, das noch gar nicht gerendert war.
 *
 * SIE STAND DIE GANZE ZEIT IM PAYLOAD. `/dashboard` liefert
 * `overdueTaskCount` seit jeher (es ist die Zweitzeile der Aufgaben-Kachel),
 * und die Geburtstagsliste traegt ihr `days_until` mit. Es brauchte also
 * keinen neuen Endpunkt, sondern nur, dass jemand hinsieht.
 *
 * UND ZWAR HIER, weil dieselbe Antwort schon fuer die Kachel-Zaehlstaende
 * geholt wird - ein zweiter Abruf fuer dieselben Zahlen waere die zweite
 * Wahrheit UND der zweite Request.
 *
 * WAS HIER (NOCH) FEHLT, ausgesprochen statt verschwiegen: das INVENTAR. Seine
 * Zahl ist „wie viele Gegenstaende haben eine ablaufende Frist", und die
 * beantwortet `/dashboard` nicht - das Modul hat dort keinen Block. Sein Badge
 * erscheint deshalb weiterhin erst nach dem ersten Besuch; es ueberlebt seit
 * diesem Fix immerhin einen Neuaufbau der Navigation. Der saubere Weg dorthin
 * ist ein Zaehler in der Nutzlast, nicht eine zweite Rechnung im Browser.
 */
type DashboardCounts = Parameters<typeof navBadgeCountsFrom>[0] & Parameters<typeof moduleCountsFrom>[0];

function primeNavBadges(data: DashboardCounts) {
  const counts = navBadgeCountsFrom(data);
  setNavBadge('/tasks', counts['/tasks'],
    (count) => (count > 0 ? t('tasks.navLabelOverdue', { count }) : t('tasks.title')));
  // Ein anstehender Geburtstag ist eine Nachricht, kein Alarm (Valenz siehe
  // nav-badges.js).
  setNavBadge('/birthdays', counts['/birthdays'], undefined, 'accent');
}

/**
 * Ein Modul hat etwas geaendert, das gezaehlt wird.
 *
 * DIE ZAHL GEHOERT DEM SERVER, und deshalb steht hier eine Entwertung und
 * keine Rechnung. Das Aufgabenmodul koennte sie gar nicht selbst fuehren:
 * `state.tasks` ist eine GEFILTERTE Liste (der Standardfilter zeigt nur
 * offene, das Kanban laesst den Statusfilter ganz weg), waehrend
 * `overdueTaskCount` haushaltweit und ungefiltert zaehlt. Beide in denselben
 * Badge-Slot zu schreiben liess die Zahl beim blossen Wechsel zwischen Liste
 * und Kanban springen - die zweite Wahrheit, die dieser Fix eigentlich
 * abschaffen sollte, eine Ebene tiefer.
 *
 * Nebenbei erledigt das die Zeitzonenfrage: `overdueTaskCount` rechnet mit der
 * Haushaltszone, eine Client-Rechnung mit `todayKey()` im Automatikmodus mit
 * der des Browsers. Zwei Zonen, zwei Tage, zwei Zahlen.
 *
 * GEBUENDELT, weil Mutationen in Serien kommen (Mehrfachauswahl, schnelles
 * Abhaken): sonst loeste jeder Haken einen eigenen Abruf aus.
 */
let _moduleCountsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
export function invalidateModuleCounts() {
  _moduleCountsAt = 0;
  /* DIE GENERATION MUSS MIT, sonst frisst eine noch laufende Antwort die
   * Entwertung. Sie stammt von VOR der Aenderung, kaeme aber danach an, setzte
   * ihren alten Stand in den Speicher und stempelte `_moduleCountsAt` neu -
   * der entprellte Abruf 300 ms spaeter liefe dann in die TTL-Sperre, und die
   * Zahl bliebe bis zu einer Minute auf dem Stand vor der Aenderung stehen.
   * Also genau in der Serie schneller Haken, fuer die diese Funktion da ist.
   * `resetModuleCounts()` direkt darueber tut aus demselben Grund dasselbe. */
  _moduleCountsGen += 1;
  if (_moduleCountsRefreshTimer) clearTimeout(_moduleCountsRefreshTimer);
  _moduleCountsRefreshTimer = setTimeout(() => {
    _moduleCountsRefreshTimer = null;
    refreshModuleCounts();
  }, 300);
}

/**
 * Die Uebersichtsseite hat ihre `/dashboard`-Antwort schon - der Speicher
 * nimmt sie, statt sie ein zweites Mal zu holen.
 *
 * Beim Anmelden faellt der Weg auf `/`, und dort holten bis dahin ZWEI Stellen
 * dieselbe teure Aggregation: der Shell-Aufbau fuer die Zahlen und die Seite
 * fuer ihre Kacheln. Der Server rechnet dabei ein Dutzend Abfragen doppelt.
 *
 * Die Seite fragt gefiltert (`layoutHintQuery`), die Zahlen brauchen das nicht
 * - sie zaehlen, was wartet, nicht was die Kachel zeigt. Fuer `openTaskCount`
 * und `overdueTaskCount` macht die Widget-Einschraenkung sehr wohl einen
 * Unterschied (`test:task-scope` haelt genau das fest), und deshalb gilt: nur
 * eine UNGEFILTERTE Antwort darf den Speicher fuellen. Kommt sie gefiltert,
 * bleibt es beim eigenen Abruf.
 */
export function primeModuleCountsFrom(answer: unknown, { filtered = false }: { filtered?: boolean } = {}) {
  const data = answer as DashboardCounts;
  if (filtered || !data) return;
  _moduleCounts = moduleCountsFrom(data, {
    isAdmin: routerState.currentUser?.role === 'admin',
    shoppingVisible: navItems().some((item) => item.module === 'shopping'),
  });
  _moduleCountsAt = Date.now();
  primeNavBadges(data);
}

/**
 * Auf der Uebersicht holt die SEITE dieselbe Antwort - der Shell-Aufbau tritt
 * ihr zurueck.
 *
 * Beide starteten sonst gleichzeitig, und der Server rechnete ein Dutzend
 * Abfragen zweimal. Ein Aufschub waere ein Rennen; die Route ist die Antwort,
 * denn nur `/` traegt die Uebersichtsseite.
 *
 * DER RUECKFALL BLEIBT, weil zwei Faelle die Seite nicht liefern lassen: eine
 * gefilterte Abfrage (gesetzte Widget-Optionen - eine eingeschraenkte Zahl ist
 * eine andere Zahl) und ein Fehlschlag ihrer Anfrage. Beide erkennt man
 * daran, dass der Speicher danach immer noch leer ist.
 */
export function refreshModuleCountsUnlessPageProvides(path: string) {
  if (path !== '/') { refreshModuleCounts(); return; }
  setTimeout(() => { if (!_moduleCountsAt) refreshModuleCounts(); }, 1500);
}

export async function refreshModuleCounts() {
  if (Date.now() - _moduleCountsAt < MODULE_COUNTS_TTL) return false;
  /* EINE LAUFENDE ANFRAGE UEBERLEBT DAS ZURUECKSETZEN SONST.
   * Wer das Mehr-Blatt oeffnet und sich abmeldet, waehrend `/dashboard` noch
   * unterwegs ist, bekam die Antwort der ALTEN Sitzung nach `clearSession()`
   * in den Speicher gelegt - die naechste Anmeldung innerhalb der TTL baute
   * ihre Badges daraus und uebersprang den Abruf (Codex-Review zu PR #754,
   * zweite Runde: der Befund entstand erst durch den Reset-Fix davor).
   * Der Zaehler ist billiger als ein AbortController: die Anfrage darf
   * zuende laufen, ihr Ergebnis wird nur nicht mehr angenommen. */
  const gen = _moduleCountsGen;
  try {
    const res = await api.get('/dashboard');
    if (gen !== _moduleCountsGen) return false;
    _moduleCounts = moduleCountsFrom(res, {
      isAdmin: routerState.currentUser?.role === 'admin',
      // `navItems()` ist bereits nach Zugang gefiltert und damit die richtige
      // Quelle fuer die Frage, ob der Einkauf diesem Mitglied offensteht.
      shoppingVisible: navItems().some((item) => item.module === 'shopping'),
    });
    _moduleCountsAt = Date.now();
    primeNavBadges(res);
    return true;
  } catch (err) {
    /* Kein Netz, keine Sitzung, Serverfehler: das Sheet bleibt ohne Badges
     * benutzbar. Ein Fehler an dieser Stelle darf die Navigation nicht stören.
     *
     * ABER ER DARF AUCH NICHT SPURLOS SEIN. Dieser Block schluckte bis #868
     * einen ReferenceError mit: `moduleCountsFrom()` rief ein `isAdmin()`, das
     * es in dieser Datei nie gab (es lebt modul-lokal in pages/rewards.js).
     * Der Aufruf warf also bei JEDEM Durchlauf, seit die Zeile 2026 dazukam -
     * die Zaehlstaende der Modulkacheln waren nie da, und niemand sah es, weil
     * ein leeres Sheet genauso aussieht wie eines ohne wartende Arbeit.
     * Ein Programmierfehler ist keine Netzstoerung; er gehoert in die Konsole. */
    console.error('[Router] Zählstände konnten nicht geladen werden:', err);
    return false;
  }
}

/** Zieht die Badges am offenen Sheet nach, ohne es neu zu bauen. */
export function paintMoreSheetBadges(sheet: Element | null) {
  if (!sheet) return;
  sheet.querySelectorAll<HTMLElement>('.more-item[data-nav-id]').forEach((item) => {
    const count = _moduleCounts[item.dataset.navId!] ?? 0;
    const existing = item.querySelector('.more-item__badge');
    if (count > 0) {
      if (existing) existing.replaceWith(moreBadgeEl(count));
      // Vor den Pfeil (Lucide uebernimmt die Klasse aufs erzeugte <svg>).
      else item.insertBefore(moreBadgeEl(count), item.querySelector('.more-item__chevron'));
      // Ansage am Link, nicht am Badge - siehe moreBadgeEl.
      const labelText = item.querySelector('.more-item__label')?.textContent;
      if (labelText) item.setAttribute('aria-label', `${labelText}, ${t('nav.moreBadge', { count })}`);
    } else {
      existing?.remove();
      item.removeAttribute('aria-label');
    }
  });
}

/**
 * Zaehlbadge einer Modulkachel: „was wartet", nie „was existiert".
 * Die nackte Ziffer haengt sich sonst an den Kachelnamen („Belohnungen1"):
 * ein aria-label auf dem <span> zaehlt bei der Namensberechnung des Links
 * NICHT (Rolle generic traegt keinen Namen), sein Ziffern-Text aber schon.
 * Deshalb ist das Badge aria-hidden, und die Ansage steht als aria-label auf
 * der Kachel selbst („Belohnungen, 1 offen") - dasselbe Muster wie
 * nav-badges.js und setSubTabBadge.
 */
export function moreBadgeEl(count: number) {
  const badge = document.createElement('span');
  badge.className = 'more-item__badge';
  badge.textContent = count > 99 ? '99+' : String(count);
  badge.setAttribute('aria-hidden', 'true');
  return badge;
}
