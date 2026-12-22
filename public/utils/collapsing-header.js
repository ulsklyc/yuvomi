/**
 * The collapsing page header of the shell: measures its rows, folds on scroll, docks the title.
 */

import { nestedHeadParts, followingNeighbours, holdThenGlide } from './collapse.js';
import { dockFoldables, dockFoldMenu, clearDockFoldItems, fillDockFoldItems } from './dock-fold.js';
import { flipSnapshotElements } from './flip.ts';

/**
 * Kollabierende Large-Title-Leiste (HIG, Redesign Runde 4 / C-1).
 *
 * Der Modulkopf steht mobil in mehreren Zeilen: Large Title, darunter der
 * Center-Slot (Suche oder Zeitraum-Navigation), zuunterst die Bar-Zeile mit
 * den Aktionen. Beim Scrollen verliert der Kopf seine Large-Title-Zeile; der
 * Titel steht danach im Inline-Schnitt in der Bar-Zeile - genau Apples
 * Verhalten, wo der Large Title in die Navigationsleiste hineinschrumpft und
 * die Leiste dabei ihre Trennlinie bekommt.
 *
 * DIE APP HAT ZWEI SCROLLPORT-ARCHITEKTUREN, und der Kopf braucht in jeder
 * einen anderen Mechanismus. Gemessen, nicht vermutet:
 *
 *   (1) DIE SEITE SCROLLT (Aufgaben, Geburtstage, Dokumente, Belohnungen,
 *       Haushaltshilfe): der Kopf liegt IM Scrollport. Er dockt per NEGATIVEM
 *       `top` an - `--page-toolbar-lead` ist die Höhe der Zeilen über der
 *       letzten, also klebt er erst, wenn diese aus dem Bild gewandert sind.
 *       Seine Höhe ändert sich dabei NIE. Das ist wichtig: ein Klassen-
 *       Umschalter, der Zeilen ausblendet, verkürzt ein Element im Fluss, der
 *       Inhalt darunter rutscht nach, der Scroll-Offset verschiebt sich, die
 *       Schwelle wird wieder unterschritten - und der Kopf oszilliert.
 *       Was in der Lead-Zone steht, wandert mit aus dem Bild; bei diesen fünf
 *       Modulen ist das die Suche, also genau Apples
 *       `hidesSearchBarWhenScrolling`.
 *
 *   (2) EINE INNERE LISTE SCROLLT (Budget, Kalender, Notizen, Kontakte): der
 *       Modul-Root ist `overflow: hidden`, der Kopf liegt AUSSERHALB des
 *       Scrollports und bewegt sich nie. Dort wirkt kein `top` - hier ist der
 *       Klassen-Umschalter richtig, und zwar gefahrlos: der Höhenwechsel
 *       verlängert nur den inneren Port, ohne dessen Scroll-Offset anzufassen.
 *       Es kollabiert allein die Large-Title-Zeile; der Center-Slot bleibt,
 *       weil er hier den Zeitraum der Seite trägt (Monat, Datum) und nicht
 *       eine Suche.
 *
 * Gehalten wird der Zustand über einen ResizeObserver (Umbruch, Fenstergröße,
 * Font-Nachladen) und einen MutationObserver (Modul rendert seinen Kopfinhalt
 * neu). `is-docked` trägt allein die Trennlinie und ändert keine Geometrie.
 *
 * DAS ABSENDER-SIEGEL GEHÖRT AUS DEMSELBEN GRUND HIERHER wie der angedockte
 * Titel: es ist Teil der Kopf-STRUKTUR, nicht des Modulinhalts. Die
 * Herkunfts-Regel (Block 2) gibt jedem Kopf genau EIN Siegel als Absender -
 * eine Zusage, die nur halten kann, wer das Siegel selbst anlegt. Setzte jedes
 * Modul es in sein eigenes Markup, wäre „genau eines" eine Bitte an siebzehn
 * Dateien; hier ist es eine Eigenschaft des Bauteils. Wo kein Seitentitel steht
 * (die Gruppen-Variante der Küche), steht auch kein Absender: der Kopf benennt
 * dort nichts, was einen Absender hätte.
 *
 * @param {HTMLElement} toolbar - eine `.page-toolbar`
 * @param {{ sealIcon?: () => SVGElement|null }} [opts] - `sealIcon` liefert das
 *   Icon des Absender-Siegels (Fabrik über moduleIconEl). Ohne die Angabe bleibt
 *   der Kopf siegellos.
 * @returns {{ update: () => void, destroy: () => void }|null}
 */
export function wireCollapsingHeader(toolbar, opts = {}) {
  const noop = { update: () => {}, destroy: () => {} };
  if (!toolbar) return null;
  // Idempotent: Router und Modul dürfen beide verdrahten wollen.
  if (toolbar.dataset.collapsingHeader) return noop;
  toolbar.dataset.collapsingHeader = '1';

  const scrollport = (() => {
    let el = toolbar.parentElement;
    while (el && el !== document.body) {
      const oy = getComputedStyle(el).overflowY;
      if (oy === 'auto' || oy === 'scroll') return el;
      el = el.parentElement;
    }
    return null;
  })();

  // Architektur (2): liegt zwischen Kopf und Scrollport ein gedeckelter
  // Container, scrollt der Kopf nicht mit. Der erste solche Vorfahr ist der
  // Modul-Root und trägt den Scroll-Lauscher.
  const capped = (() => {
    let el = toolbar.parentElement;
    while (el && el !== scrollport && el !== document.body) {
      if (getComputedStyle(el).overflowY === 'hidden') return el;
      el = el.parentElement;
    }
    return null;
  })();

  let io = null;
  let lead = 0;
  // Hoehe einer Faltzeile (siehe `foldRow` in update), ohne ihre Linie.
  let foldH = 0;
  // Hoehe des Kopfs bei der letzten AUSGEKLAPPTEN Messung (siehe onInnerScroll).
  let openH = 0;
  let dockTitle = null;
  let headSeal = null;

  // DAS ABSENDER-SIEGEL: genau eines, unmittelbar vor dem Seitentitel.
  //
  // Es hängt am TITEL, nicht am Kopf: wo kein Seitentitel steht, hat der Kopf
  // keinen Absender zu führen. Das ist dieselbe Abgrenzung, die die
  // Leisten-Regel zieht - trägt eine Leiste den Modulnamen (Küche), ist SIE die
  // Kopf-Navigation, und der Kopf darunter benennt nur noch die offene Liste.
  //
  // Vor dem Titel und nicht dahinter, weil ein Absender vor dem steht, was er
  // ausweist; in RTL dreht `flex-direction` die Zeile ohnehin mit.
  const syncHeadSeal = () => {
    const heading = toolbar.classList.contains('page-toolbar--in-group')
      ? null
      : toolbar.querySelector(':scope > .page-toolbar__title');
    if (!opts.sealIcon || !heading) {
      headSeal?.remove();
      return;
    }
    if (!headSeal) {
      const icon = opts.sealIcon();
      if (!icon) return;
      headSeal = document.createElement('span');
      headSeal.className = 'module-seal module-seal--head';
      // Dekor im strengen Sinn: den Modulnamen führt der Titel daneben, und
      // die Navigation führt ihn ein zweites Mal. Ein Alternativtext hier wäre
      // die dritte Ansage desselben Wortes.
      headSeal.setAttribute('aria-hidden', 'true');
      headSeal.appendChild(icon);
    }
    // NUR SCHREIBEN, WENN SICH ETWAS ÄNDERT - derselbe Grund wie beim
    // angedockten Titel: der MutationObserver unten beobachtet diesen Teilbaum
    // und ruft `update` erneut auf.
    if (headSeal.parentElement !== toolbar || headSeal.nextElementSibling !== heading) {
      toolbar.insertBefore(headSeal, heading);
    }
  };

  // NUR EIN SCROLL, DEN DER NUTZER FUEHRT, KLAPPT DEN KOPF EIN (Re-Kritik
  // 2026-09-25, P2). Der Kalender stellt Woche und Tag beim Rendern auf
  // „jetzt" und laesst die Shell nach jedem Ansichtswechsel per
  // synthetischem `scroll` am neuen Port neu urteilen - beides kommt hier als
  // ganz gewoehnliches Scroll-Ereignis an. Gewertet wie ein Nutzer-Scroll,
  // klappte ein Tipp auf „Tag" den Titel ein und zog die Ansichts-Tabs mobil
  // um 45px nach oben; der Finger lag danach auf dem ersten Termin. Ein
  // Scroll-Ereignis sagt nicht, wer es ausgeloest hat - die Geste davor schon.
  // Gemerkt wird deshalb das Ziel der letzten Geste im Modul; als Nutzer-
  // Scroll zaehlt nur, was einen Port bewegt, in dem diese Geste lag. Der Tipp
  // auf einen Tab liegt im Kopf, nicht im Port, und ein neu gerenderter Port
  // enthaelt das alte Ziel nicht mehr. Nachlaufender Schwung (iOS) kommt nach
  // dem Loslassen, aber vom selben Port, und zaehlt weiter mit.
  // Ein Scroll OHNE Geste darf genau eines: die Reserve-Regel unten. Kann der
  // neue Port den eingeklappten Kopf nicht tragen (der Monat scrollt gar
  // nicht), klappt er auf - sonst bliebe er dort eingeklappt, ohne dass ein
  // Scroll ihn je zurueckholt. Alles andere haelt der Kopf ueber den Wechsel.
  let gestureTarget = null;
  const onGesture = (e) => { gestureTarget = e.target; };
  const GESTURES = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

  /* DER KOPF KLAPPT UM, DER INHALT GLEITET (R20, Re-Critique 2026-10-17 a6 P2).
   * Kalender und Budget klappten in EINEM Frame um (Inhalt ~52px Sprung,
   * CLS 0,06), der Einkauf schob seine Liste per `margin` ueber 250 ms
   * (Layout je Frame, CLS 0,06) - zwei Verhalten fuer eine Geste. Jetzt EIN
   * Weg: der Zustand wechselt in einem Frame (Layout einmal), und was dabei
   * springt - die Zeilen des Kopfes und alles unter ihm -, gleitet per FLIP
   * nur mit `transform` von seiner alten Lage an die neue. Die visuelle Lage
   * bleibt im Umschalt-Frame stehen; damit ist es kein Layout-Shift.
   * `scroll-driven` (Guide shrinking-header-on-scroll) traegt hier nicht: der
   * gedeckelte Kopf ordnet seine Zeilen um (der Zeitraum rueckt in die
   * Titelzeile), das ist keine Strecke, die sich an den Scroll binden laesst.
   * Reduzierte Bewegung: flipPlayElements tut nichts - der Wechsel steht. */
  // WAEHREND DES GLEITENS WIRD NICHT GEMESSEN (Critique R21, D9). Beim
  // Ausklappen waechst der Kopf, der ResizeObserver ruft `update`, und die
  // Zeilen stehen in diesem Moment noch per transform an ihrer EINGEKLAPPTEN
  // Lage - die Zeilenmessung sah eine Zeile, setzte Lead 0 und nahm dem Kopf
  // `--capped`: danach klappte er nie wieder ein (gemessen in Woche und
  // Monat, 2. Scroll). Gemessen wird, wenn das Gleiten vorbei ist.
  let gliding = null;
  const setCollapsed = (on, states) => {
    if (states.every((c) => toolbar.classList.contains(c) === on)) return;
    const moving = [...toolbar.children, ...nestedHeadParts(toolbar), ...followingNeighbours(toolbar)];
    const before = flipSnapshotElements(moving);
    if (on) toolbar.classList.add(...states, 'was-collapsed');
    else toolbar.classList.remove(...states);
    const glide = holdThenGlide(before);
    if (!glide) return;
    gliding = glide;
    glide.then(() => {
      if (gliding !== glide) return;
      gliding = null;
      update();
    });
  };

  // ANDOCKEN IN DER SCROLLENDEN ARCHITEKTUR. Traegt die Reiter-Zeile den
  // angedockten Titel (`--dock-tabs`, siehe update), rueckt die Leiste beim
  // Andocken um seine Breite: die Reiter gleiten dorthin (derselbe FLIP wie
  // oben), und der gewaehlte Reiter bleibt im Bild, auch wenn die Leiste jetzt
  // scrollt.
  const setDocked = (on) => {
    if (toolbar.classList.contains('is-docked') === on) return;
    const tabs = toolbar.classList.contains('page-toolbar--dock-tabs')
      ? [...toolbar.children].find((el) => el.getAttribute('role') === 'tablist') ?? null
      : null;
    // Gehalten wird die Leiste selbst, nicht ihre Reiter: ihr Kasten rueckt um
    // die Breite des Titels, und ein Kasten, der ohne Transform springt, zaehlt
    // als Layout-Shift (gemessen 0,0091 mit gehaltenen Reitern, 0 so).
    const before = tabs ? flipSnapshotElements([tabs]) : null;
    toolbar.classList.toggle('is-docked', on);
    if (!tabs) return;
    [...tabs.children].find((tab) => tab.getAttribute('aria-selected') === 'true')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    holdThenGlide(before);
  };

  // DER KOPF FOLGT EINEM MODUL, DAS SEINE FLAECHE SELBST FALTET (Critique
  // R21, D9). Der Telefon-Monat klappt sein Raster beim Hochziehen der
  // Tagesliste auf die Woche ein - und der Kopf darueber blieb bei 117px
  // stehen: die Liste hat meist zu wenig Reserve fuer die Regel unten, und
  // ihre eigene Schwelle (12px) ist nicht die des Kopfes (24px). Ein solcher
  // Port traegt `data-head-collapse="module"`; seine Scroll-Ereignisse
  // urteilen hier nicht, und das Modul sagt per HEAD_COLLAPSE_EVENT, wann der
  // Kopf mitfaltet - EINE Geste, EIN Zustand, derselbe Gleitweg wie beim
  // Scrollen (setCollapsed).
  const onModuleCollapse = (e) => {
    const fold = toolbar.classList.contains('page-toolbar--fold-row') && foldH > 0;
    if (!fold && !toolbar.classList.contains('page-toolbar--capped')) return;
    setCollapsed(Boolean(e.detail?.collapsed), fold ? ['is-collapsed'] : ['is-collapsed', 'is-docked']);
  };

  // DIE FALTZEILE KOMMT BEIM HOCHSCROLLEN ZURUECK (R22 D15). Bis R21 kam
  // sie erst ganz oben wieder (scrollTop < 8): wer im Einkauf mitten in der
  // Liste die Liste wechseln oder suchen wollte, scrollte bis zum Anfang.
  // Jetzt entscheidet die RICHTUNG - Safaris Werkzeugleiste, Apples
  // `hidesBarsOnSwipe`: 24px abwaerts falten sie, 40px aufwaerts holen sie
  // zurueck. Die Strecke zaehlt ab dem Wendepunkt (`dirAnchor` haelt den
  // tiefsten bzw. hoechsten Stand seit der letzten Entscheidung), damit ein
  // Zittern des Fingers nichts ausloest. Scroll-getrieben (CSS) geht das
  // nicht: eine Zeitleiste kennt die Lage, nicht die Richtung.
  // WAS DER UMBAU SELBST AUSLOEST, ZAEHLT NICHT. Faltet die Zeile, waechst
  // der Port um ihre Hoehe; am Listenende klemmt der Browser dann scrollTop
  // zurueck - ein Scroll „nach oben" ohne Finger, der die Zeile sofort
  // zurueckholte und so pendelte. Aendert sich die Hoehe des Ports oder
  // gleitet der Kopf noch, setzt das nur den Wendepunkt neu.
  // DAS GUMMIBAND IST KEINE RICHTUNG (#2346). Hinter dem Listenende meldet
  // iOS mehr als die Reserve, und das Rueckfedern las sich als Weg nach oben:
  // die Zeile kam zurueck, der Port schrumpfte, das Listenende rutschte hinter
  // die Kapsel, und der naechste Wisch begann von vorn. `foldByDirection`
  // bekommt deshalb den auf die Reserve geklemmten Stand (`onInnerScroll`).
  // Die 65-px-Koepfe der uebrigen Module bleiben bei der Lage-Regel unten.
  const FOLD_DOWN_PX = 24;
  const REVEAL_UP_PX = 40;
  let dirPort = null;
  let dirClient = 0;
  let dirAnchor = 0;
  const foldByDirection = (port, top) => {
    const client = port.clientHeight;
    const collapsed = toolbar.classList.contains('is-collapsed');
    // Ein neuer Port beginnt ausgeklappt am Listenanfang: die erste Geste
    // urteilt wie bis R21 nach der Lage (> 24px faltet).
    if (port !== dirPort) {
      dirPort = port;
      dirClient = client;
      dirAnchor = collapsed ? top : 0;
    } else if (client !== dirClient || gliding) {
      dirClient = client;
      dirAnchor = top;
      return;
    }
    if (top < 8) {
      setCollapsed(false, ['is-collapsed']);
      dirAnchor = top;
      return;
    }
    if (collapsed) {
      if (dirAnchor - top >= REVEAL_UP_PX) {
        setCollapsed(false, ['is-collapsed']);
        dirAnchor = top;
      } else {
        dirAnchor = Math.max(dirAnchor, top);
      }
      return;
    }
    if (top > 24 && top - dirAnchor >= FOLD_DOWN_PX) {
      setCollapsed(true, ['is-collapsed']);
      dirAnchor = top;
    } else {
      dirAnchor = Math.min(dirAnchor, top);
    }
  };

  // Hysterese, damit der Kopf nicht um seine eigene Schwelle flattert.
  const onInnerScroll = (e) => {
    const port = e.target;
    if (!(port instanceof Element) || port === toolbar || toolbar.contains(port)) return;
    if (port.closest?.(`[${HEAD_COLLAPSE_ATTR}="module"]`)) return;
    // ERST DIE FRAGEN OHNE LAYOUT (Critique R24 G3-Quer-P2-2, G4-Budget-P3-8).
    // Jede Messung unten verlangt ein aktuelles Layout - und je Scroll-Ereignis
    // hatte ein anderer Lauscher oft gerade eine Klasse gewechselt (Kapsel
    // minimiert, angedockter Titel): gemessen als erzwungenes Layout in
    // `onInnerScroll` (Vorrat 155 ms, Abos 139 ms bei 4x CPU unter Last). Ein
    // Kopf, der nicht falten kann, und ein Scroll ohne Geste an einem
    // ausgeklappten Kopf entscheiden nichts - sie kommen ohne Messung aus.
    const collapsedNow = toolbar.classList.contains('is-collapsed');
    const foldRow = toolbar.classList.contains('page-toolbar--fold-row') && foldH > 0;
    if (!foldRow && !toolbar.classList.contains('page-toolbar--capped')) return;
    const byUser = Boolean(gestureTarget) && port.contains(gestureTarget);
    if (!byUser && !collapsedNow) return;
    const reserve = port.scrollHeight - port.clientHeight;
    // EIN WAAGERECHTER STREIFEN IST NICHT DER SCROLLPORT DER SEITE. Der
    // Lauscher haengt in der Capture-Phase am Modul-Root und faengt damit auch
    // die Scroll-Ereignisse der Filterreihen und Listen-Tabs ab. Senkrecht
    // haben die keine Reserve, also landete jeder Filterwisch im Ruecksetzer
    // darunter: der Kopf klappte auf, obwohl die Liste gescrollt blieb, und
    // blieb es bis zum naechsten senkrechten Scroll. Wer waagerecht Reserve
    // hat und senkrecht keine, ist nicht gemeint.
    if (reserve <= 0 && port.scrollWidth > port.clientWidth) return;
    // EINKLAPPEN KANN NUR EIN VERMESSENER KOPF. `--capped` setzt `update()`,
    // sobald es eine Lead-Zone gemessen hat; davor ist `lead` 0. Kam ein
    // Scroll-Ereignis vor der ersten Messung an (der Kalender stellt seine
    // Woche beim ersten Render auf „jetzt"), setzte es `is-collapsed` auf einen
    // unvermessenen Kopf - und `update()` misst einen eingeklappten Kopf nie
    // (siehe dort). Der Kopf blieb dann ausgeklappt sichtbar, aber als
    // eingeklappt markiert, ohne Lead-Zone, bis zum Neuladen.
    // Eine Faltzeile (siehe `foldRow` in update) hat keine Lead-Zone, aber
    // eine vermessene Hoehe - sie ist ihre ganze Lead-Zone. Ihre Linie bleibt
    // in beiden Zustaenden: sie ist die Kante des angedockten Kopfes.
    const fold = foldRow;
    const states = fold ? ['is-collapsed'] : ['is-collapsed', 'is-docked'];
    // Nur kollabieren, wenn der Port das Ausklappen danach auch verkraftet -
    // sonst schiebt die zurückkehrende Kopfhöhe den Scroll auf 0, der Kopf
    // klappt wieder aus und beides pendelt gegeneinander.
    // Die Faltzeile misst die Reserve AUSGEKLAPPT: gefaltet ist der Port um
    // ihren negativen Rand laenger und die Reserve um genau so viel kuerzer.
    // Gegen die gefaltete Reserve gemessen, klappte eine knappe Liste (Rezepte
    // mit einem aufgeklappten Rezept: 166px ausgeklappt, 102px gefaltet) beim
    // naechsten Scroll-Ereignis wieder aus - und dann wieder ein. Der
    // berechnete Rand gilt auch mitten in der Bewegung.
    // Dasselbe gilt fuer einen gedeckelten Kopf, der eingeklappt wirklich
    // kuerzer ist (Kalender mobil seit R17: 117 -> 65px): der Port ist dann um
    // die Differenz hoeher und die Reserve um genau so viel kleiner. Gegen die
    // eingeklappte Reserve gemessen, pendelte eine Liste, deren Reserve
    // zwischen Schwelle und Schwelle + Differenz liegt. `openH` ist die Hoehe
    // der letzten ausgeklappten Messung.
    const shorter = !fold && collapsedNow && openH > 0
      ? Math.max(0, openH - toolbar.getBoundingClientRect().height)
      : 0;
    // Ausgeklappt traegt die Faltzeile keinen negativen Rand - der Stil wird
    // nur gefragt, wenn sie gefaltet ist (Fokus, Suchbegriff und offenes Menue
    // halten sie dann trotzdem offen, layout.css).
    const unfolded = fold
      ? reserve - (collapsedNow ? Math.min(0, parseFloat(getComputedStyle(toolbar).marginBlockEnd) || 0) : 0)
      : reserve + shorter;
    if (unfolded < (fold ? foldH : lead) + 48) {
      setCollapsed(false, states);
      return;
    }
    // Ab hier nur noch der Nutzer (siehe `gestureTarget` oben).
    if (!byUser) return;
    const top = Math.min(port.scrollTop, Math.max(0, reserve));
    if (fold) {
      foldByDirection(port, top);
      return;
    }
    // `was-collapsed`: ab jetzt darf der Titel beim Ausklappen einblenden
    // (layout.css, `page-title-settle-back`) - nicht schon beim Seitenaufbau.
    if (top > 24) setCollapsed(true, states);
    else if (top < 8) setCollapsed(false, states);
  };
  const update = () => {
    // VOR der Messung: das Siegel steht in der Titelzeile und zählt zu ihr.
    // Danach angehängt, hätte die Zeilenmessung eine Zeile ohne es gesehen.
    syncHeadSeal();
    // Im kollabierten Zustand ist der Kopf einzeilig - eine Messung würde jetzt
    // lead 0 ergeben und dem CSS die Grundlage entziehen, die es zum Ausklappen
    // braucht. Der Wert der ausgeklappten Form bleibt stehen.
    if (toolbar.classList.contains('is-collapsed')) return;
    // Mitten im Gleiten stehen die Zeilen an ihrer alten Lage (setCollapsed).
    if (gliding) return;
    // EIN KASTEN OHNE HÖHE MACHT KEINE ZEILE AUF. Ein leerer Slot bleibt im
    // Markup stehen (das Modul füllt ihn je nach Zustand) und sitzt als
    // Flex-Item mit Höhe 0 unter seinen Geschwistern - die Zeilenmessung unten
    // vergleicht nur `top` und hielt ihn deshalb für eine zweite Zeile. Bei
    // den Rezepten ergab das 24px Lead-Zone auf einem einzeiligen Kopf, und
    // damit ein `--stacked`, das seine Trennlinie dauerhaft verbarg.
    // Der angedockte Titel ist von der Messung AUSGENOMMEN: er ist ihr
    // Ergebnis, nicht ihr Gegenstand. Zählte er mit, würde die Zeilenordnung
    // davon abhängen, ob der Kopf gerade angedockt ist - und die Schwelle, an
    // der er andockt, hinge an ihm selbst.
    const rows = [...toolbar.children].filter(
      (c) => c !== dockTitle
        && (c.offsetParent !== null || c.getClientRects().length)
        && c.getBoundingClientRect().height > 0,
    );
    const tb = toolbar.getBoundingClientRect();
    openH = tb.height;
    const padTop = parseFloat(getComputedStyle(toolbar).paddingBlockStart) || 0;
    // WAS EINE ZEILE IST, ENTSCHEIDET DIE ÜBERLAPPUNG, NICHT DIE OBERKANTE.
    // Ein Vergleich der `top`-Werte hält jeden vertikalen Versatz für einen
    // Umbruch: Flex-Items unterschiedlicher Höhe sitzen mittig ausgerichtet
    // nebeneinander und beginnen dabei bis zu 15px auseinander. Auf Desktop
    // trugen dadurch 11 von 14 Köpfen ein `--stacked`, obwohl ihr Inhalt in
    // EINER Zeile stand - folgenlos nur deshalb, weil jede Regel dazu in der
    // kompakten Grössenklasse steht. Zwei Kästen stehen auf derselben Zeile,
    // wenn sich ihre vertikalen Intervalle überlappen; die Lead-Zone ist die
    // Oberkante der letzten so gebildeten Zeile.
    const boxes = rows
      .map((c) => {
        const r = c.getBoundingClientRect();
        return { el: c, top: r.top - tb.top, bottom: r.bottom - tb.top };
      })
      .sort((a, b) => a.top - b.top);
    const lines = [];
    for (const b of boxes) {
      const line = lines.find((l) => b.top < l.bottom - 1 && b.bottom > l.top + 1);
      if (line) {
        line.top = Math.min(line.top, b.top);
        line.bottom = Math.max(line.bottom, b.bottom);
        line.els.push(b.el);
      } else {
        lines.push({ top: b.top, bottom: b.bottom, els: [b.el] });
      }
    }
    // Die letzte Zeile ist die mit dem grössten Abstand zur Oberkante. Bei
    // einem einzeiligen Kopf ist das die erste - lead wird 0 und die Leiste
    // klebt wie zuvor bei top:0.
    const lastTop = lines.length ? lines[lines.length - 1].top : 0;
    // `firstEl` ist der beobachtete Zeuge der ERSTEN Zeile. Von mehreren
    // Kästen darin trägt der höchste die Kante, an der das Andocken hängt.
    const firstEl = lines.length
      ? lines[0].els.reduce((a, b) => (b.getBoundingClientRect().height > a.getBoundingClientRect().height ? b : a))
      : null;
    // EINE ZEILE HAT KEINE LEAD-ZONE, auch wenn sie nicht auf dem Polster
    // beginnt. Die Kuechen-Koepfe von Rezepten und Vorrat stehen mobil seit
    // R9 M10 IN der Zeile der Kuechen-Leiste: 56px hoch, ohne Polster, die
    // 48px-Lupe mittig darin - ihre Oberkante liegt 4px tief. `lastTop -
    // padTop` machte daraus 4px Lead-Zone und ein `--stacked`, das die
    // Trennlinie dauerhaft verbarg (Sonde 8 der Dokument-Guards).
    lead = lines.length > 1 ? Math.max(0, Math.round(lastTop - padTop)) : 0;
    toolbar.style.setProperty('--page-toolbar-lead', `${lead}px`);
    toolbar.classList.toggle('page-toolbar--stacked', lead > 0);
    toolbar.classList.toggle('page-toolbar--capped', Boolean(capped) && lead > 0);

    // DER ANGEDOCKTE TITEL - nur in der scrollenden Architektur.
    //
    // Dort wandert der Large Title aus dem Bild, statt einzuklappen: die Höhe
    // des Kopfes darf sich nicht ändern (Begründung am negativen `top` oben),
    // und ein schrumpfender Titel wäre genau das. Übrig blieb eine Leiste aus
    // Icons, die nicht mehr beantwortet, wo man ist - der Zweck, für den ein
    // kollabierender Titel überhaupt existiert. In der gedeckelten Architektur
    // stellt sich die Frage nicht; dort klappt der echte Titel ein.
    //
    // Apples Antwort ist der zweite, kleine Titel IN der Leiste. Hier trägt ihn
    // ein eigenes Element, weil das <h1> in der Lead-Zone bleiben muss: es wird
    // nur angedockt sichtbar und macht mit `flex-basis: 0` (layout.css) nie
    // eine eigene Zeile auf - die einmal gemessene Lead-Zone bleibt gültig.
    // `aria-hidden`, denn das <h1> darüber ist und bleibt der Seitentitel; ein
    // zweiter im Baum wäre eine Dublette.
    // WIEVIEL PLATZ DIE BAR-ZEILE ÜBRIG LÄSST, entscheidet, ob er überhaupt
    // hineinpasst. Vier von fünf Modulen lassen ihn stehen (auf 375px zwischen
    // 94px und 343px), aber wo die letzte Zeile eine Tab-Leiste ist, füllt die
    // sie ganz: der Titel begann dort eine SECHSTE Zeile, und mit ihr sprangen
    // Kopfhöhe und Lead-Zone beim Andocken (Belohnungen 110→145px,
    // Haushaltshilfe 122→157px). Das ist exakt die Oszillation, gegen die das
    // negative `top` gewählt wurde. Gemessen statt aufgezählt, damit die Regel
    // auch beim sechsten Modul noch gilt. Was dann geschieht, steht unten bei
    // der Faltung.
    const lastLine = lines.length ? lines[lines.length - 1] : null;
    const tbCS = getComputedStyle(toolbar);
    const innerWidth = toolbar.clientWidth
      - (parseFloat(tbCS.paddingInlineStart) || 0)
      - (parseFloat(tbCS.paddingInlineEnd) || 0);
    const colGap = parseFloat(tbCS.columnGap) || 0;
    const usedWidth = lastLine
      ? lastLine.els.reduce((sum, el) => sum + el.getBoundingClientRect().width, 0)
        + colGap * lastLine.els.length
      : 0;
    // Unter dieser Breite bliebe von jedem Modulnamen nur die Ellipse.
    const roomForDockTitle = innerWidth - usedWidth >= DOCK_TITLE_MIN_WIDTH;

    const heading = toolbar.querySelector(':scope > .page-toolbar__title');

    // DIE FALTZEILE (R17 K1, Re-Critique 2026-09-28 A4 P2-4 / A8 P3-2). Unter
    // einer Gruppen-Leiste (Kueche) steht der Kopf der Seite als EINE Zeile
    // ohne Titel - in Rezepte und Vorrat traegt sie mobil nur Werkzeuge (Lupe,
    // "..."), im Essensplan die Woche, im Einkauf die Listen - und kostet 65px
    // ueber der Liste. Angedockt gibt sie diese
    // Hoehe frei, an derselben Schwelle und mit derselben Klasse wie der Kopf
    // der gedeckelten Module (`is-collapsed`, onInnerScroll); zurueck oben
    // kommt sie wieder. Das ist Apples `hidesSearchBarWhenScrolling` fuer eine
    // Zeile, deren Inhalt die Suche IST.
    //
    // JEDE ZEILE UNTER DER LEISTE FALTET, AUCH EINE, DIE ETWAS BENENNT (R17
    // Schritt 5, Critique 2026-10-07 A1 P2 / A4). Bis dahin blieben
    // Essensplan (Wochenstepper) und Einkauf (Listen-Kapseln) stehen, mit der
    // Begruendung, ihre Zeile beantworte beim Scrollen weiter „wo bin ich" -
    // gemessen kostete das in beiden 121px Kopf in JEDEM Scrollstand, waehrend
    // der Vorrat daneben auf 56px faltet. Die Leiste darueber nennt den Ort
    // (Mahlzeiten, Einkauf); Woche und Liste kommen oben wieder, wie die
    // Suche. Fokus in der Zeile, ein Suchbegriff und ein offenes Menue halten
    // sie offen (layout.css) - wer gerade die Woche blaettert, behaelt sie.
    //
    // KEINE LEAD-ZONE: die Zeile ist einzeilig, und eine Lead-Zone auf einem
    // einzeiligen Kopf verbirgt seine Linie (Sonde 8). Die Hoehe steht deshalb
    // in einer eigenen Variablen, gemessen OHNE die Linie - die bleibt
    // gefaltet als Kante unter der Leiste stehen.
    const foldRow = Boolean(capped) && lines.length === 1 && !heading
      && toolbar.classList.contains('page-toolbar--in-group');
    toolbar.classList.toggle('page-toolbar--fold-row', foldRow);
    foldH = foldRow ? Math.round(tb.height - (parseFloat(getComputedStyle(toolbar).borderBottomWidth) || 0)) : 0;
    if (foldH > 0) toolbar.style.setProperty('--fold-row-h', `${foldH}px`);
    else toolbar.style.removeProperty('--fold-row-h');

    // NIE EIN KOPF OHNE ORTSANGABE (Re-Critique 2026-09-27, R9 M9). Die Regel
    // darueber liess den Titel lieber weg, als den Kopf pendeln zu lassen - in
    // den Aufgaben hiess das: angedockt standen Lupe, Ansicht, Filter und
    // „..." da, und kein Wort, wo man ist (A1 P2-4). Wo die Bar-Zeile die
    // Kontrollen eines Moduls traegt und es ein Werkzeugmenue hat, weichen
    // angedockt die Kontrollen: sie falten ins „..." (als Eintraege mit
    // demselben Namen, Ansichten als Einfachauswahl), die Suche bleibt, und
    // der Titel bekommt den Platz. Die Zeile aendert dabei nur ihre Breite,
    // nie ihre Hoehe (`--dock-fold-bar-h`) - das negative `top` bleibt gueltig.
    //
    // GEFALTET GEMESSEN WIRD NICHT NEU ENTSCHIEDEN: angedockt sind die
    // Kontrollen weg, die Zeile hat Platz, und eine neue Rechnung hiesse
    // „nicht mehr falten" - die Kontrollen kaemen zurueck, der Platz ginge,
    // und das Ganze pendelte. Entschieden wird im ausgeklappten Zustand.
    const actions = toolbar.querySelector(':scope > .page-toolbar__actions');
    const docked = toolbar.classList.contains('is-docked');
    const wasFolded = toolbar.classList.contains('page-toolbar--dock-fold');
    let fold = false;
    if (lead > 0 && !capped && heading && actions) {
      if (wasFolded && docked) {
        fold = true;
        // Rendert das Modul seine Aktionen angedockt neu (Ansicht gewechselt,
        // Filterzahl geaendert), kaemen die neuen Knoepfe ungefaltet dazu und
        // braechen die Zeile um. Nur ergaenzen: die schon gefalteten sind
        // unsichtbar und fielen aus `dockFoldables` heraus.
        for (const el of dockFoldables(actions)) el.setAttribute('data-dock-fold', '');
      } else if (!roomForDockTitle && lastLine?.els.includes(actions) && dockFoldMenu(actions)) {
        const foldable = dockFoldables(actions);
        const actionsGap = parseFloat(getComputedStyle(actions).columnGap) || 0;
        const freed = foldable.reduce((sum, el) => sum + el.getBoundingClientRect().width + actionsGap, 0);
        fold = foldable.length > 0 && innerWidth - (usedWidth - freed) >= DOCK_TITLE_MIN_WIDTH;
        if (fold) {
          for (const el of actions.children) el.toggleAttribute('data-dock-fold', foldable.includes(el));
          toolbar.style.setProperty('--dock-fold-bar-h', `${Math.round(actions.getBoundingClientRect().height)}px`);
        }
      }
    }
    if (!fold && wasFolded) {
      for (const el of actions?.children ?? []) el.removeAttribute('data-dock-fold');
      toolbar.style.removeProperty('--dock-fold-bar-h');
    }
    toolbar.classList.toggle('page-toolbar--dock-fold', fold);

    // KEIN BAND MEHR (R20, Aufraeumen, Ulas 2026-10-17). Hier stand seit R11
    // H1 die Bauart "Band": wo nichts falten konnte (Tab-Leiste ueber die
    // ganze Breite), klebte der Kopf um die Hoehe des angedockten Titels
    // tiefer. Seit R19 stehen die Reiter von Schichtplan, Haushaltshilfe und
    // Belohnungen unter 1024px IN der Titelzeile (`--tabs-title`), die Koepfe
    // sind einzeilig, und ab 1024px gab es die Regeln nie. Gemessen 2026-10-17
    // ueber 11 Breiten 320-1023px mit und ohne Touch: keine Route erreichte die
    // Bauart mehr - sie ist mit ihren Regeln (layout.css) entfallen.

    // DIE REITER-ZEILE NENNT ANGEDOCKT DEN ORT (Critique R21, S7). Seit S6
    // stehen Schichtplan, Belohnungen und Haushaltshilfe mobil wieder mit
    // Siegel und Large Title ueber ihren Reitern (121-129px); beim Scrollen
    // wandert der Titel weg und die Reiter kleben - ohne ein Wort, wo man ist
    // (R9 M9, "nie ein Kopf ohne Ortsangabe"). Ein Band darunter (bis R20)
    // kostete wieder Hoehe. Hier teilt sich die Reiter-Zeile den Platz: der
    // angedockte Titel steht vorn, die Leiste nimmt den Rest und scrollt, wenn
    // ihre Reiter nicht mehr passen (Werkzeugzeilen-Regel 2, wie im Budget).
    // Die Zeile bleibt so hoch wie die Leiste - das negative `top` gilt weiter.
    const tabRow = lead > 0 && !capped && Boolean(heading)
      && toolbar.classList.contains('page-toolbar--tabs-title')
      && Boolean(lastLine?.els.some((el) => el.getAttribute('role') === 'tablist'));
    toolbar.classList.toggle('page-toolbar--dock-tabs', tabRow);

    if (lead > 0 && !capped && heading && (roomForDockTitle || fold || tabRow)) {
      if (!dockTitle) {
        dockTitle = document.createElement('span');
        dockTitle.className = 'page-toolbar__dock-title';
        dockTitle.setAttribute('aria-hidden', 'true');
      }
      // NUR SCHREIBEN, WENN SICH ETWAS ÄNDERT: der MutationObserver unten
      // beobachtet den Teilbaum und ruft `update` erneut auf. Ein
      // bedingungsloses textContent tauscht den Textknoten jedes Mal aus und
      // triggert sich damit selbst.
      const text = heading.textContent.trim();
      if (dockTitle.textContent !== text) dockTitle.textContent = text;
      // In der Reiter-Zeile steht er vor der Leiste, sonst vor den Aktionen.
      const anchor = tabRow
        ? lastLine.els.find((el) => el.getAttribute('role') === 'tablist')
        : toolbar.querySelector(':scope > .page-toolbar__actions');
      if (dockTitle.parentElement !== toolbar || dockTitle.nextElementSibling !== anchor) {
        toolbar.insertBefore(dockTitle, anchor);
      }
    } else if (dockTitle?.parentElement) {
      dockTitle.remove();
    }

    // Die Trennlinie erscheint, sobald die erste Zeile aus dem Scrollport
    // gewandert ist. Ohne Lead gibt es nichts zu beobachten - dann trägt die
    // Leiste ihre Linie durchgehend (einzeilige Köpfe, Desktop). In der
    // gedeckelten Architektur wandert nichts; dort hängt die Linie am
    // Kollaps-Zustand und wird von onInnerScroll gesetzt.
    io?.disconnect();
    io = null;
    if (!lead || !firstEl || !scrollport || capped) {
      toolbar.classList.toggle('is-docked', !lead);
      return;
    }
    // DER BEOBACHTUNGSRAHMEN IST UM EINEN PIXEL KLEINER ALS DER SCROLLPORT,
    // weil `firstEl` ein Kind des KLEBENDEN Kopfes ist: es wandert nicht frei
    // mit dem Inhalt davon, sondern nur so weit, wie das negative `top` den
    // Kopf hochzieht - und das ist exakt `lead`. Bei einem ZWEIZEILIGEN Kopf
    // ist `lead` genau die Unterkante der ersten Zeile; sie endet bündig auf
    // der Port-Kante, berührt sie also, statt sie zu überschreiten, und der
    // Observer wechselt nie auf `false`. Gemessen an drei Modulen (Gesundheit,
    // Belohnungen, Haushaltshilfe): der Kopf trug mobil NIE eine Trennlinie.
    // Bei drei Zeilen fiel es nicht auf - dort ist `lead` die Höhe von zwei
    // Zeilen und schiebt die erste weit über die Kante hinaus.
    // UND UM DAS, WAS DIE ERSTE ZEILE UNTER DIE LEAD-ZONE REICHT. `lead` ist
    // die Oberkante der letzten Zeile minus dem oberen Polster; die erste
    // Zeile endet aber `row-gap` vor der letzten, und ist das Polster groesser
    // als die Luecke, ragt sie geklebt um die Differenz ins Bild. Die
    // Haushaltshilfe (8px Polster, 4px Luecke, R11-Band) liess ihren 41px-Titel
    // so 31px tief stehen - 3px unter dem 28px-Rahmen, und der Kopf dockte nie
    // an (Sonde 8). Gemessen statt aus Polster und Luecke gerechnet, damit auch
    // ein hoeherer Nachbar in der ersten Zeile mitzaehlt - und an der Kante
    // von JETZT: `tb` stammt von vor dem Schreiben von Lead-Zone und Streifen,
    // und der klebende Kopf rueckt mit beiden.
    const firstBottom = firstEl.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().top;
    const overhang = Math.max(0, Math.ceil(firstBottom - lead));
    io = new IntersectionObserver(
      ([entry]) => setDocked(!entry.isIntersecting),
      { root: scrollport, threshold: 0, rootMargin: `-${overhang + 1}px 0px 0px 0px` },
    );
    io.observe(firstEl);
  };

  // Die gefalteten Kontrollen erscheinen im Werkzeugmenue, solange es offen
  // ist - gebaut beim Oeffnen aus dem Ist-Zustand (welche Ansicht gewaehlt
  // ist, wie viele Filter stehen), abgebaut beim Schliessen. `beforetoggle`
  // steigt nicht auf; am Kopf kommt es nur in der Capture-Phase an.
  const onMenuToggle = (e) => {
    const panel = e.target;
    if (!(panel instanceof Element) || !panel.matches('.popover-menu')) return;
    // DIE GEDECKELTE FALTUNG (R17 Schritt 5, Kalender). Ein eingeklappter Kopf
    // der gedeckelten Architektur darf Werkzeuge abgeben, wenn sein Menue sie
    // aufnimmt: das Modul markiert sie (`data-collapse-fold`) und das Menue
    // (`data-collapse-fold-menu`), sein Stylesheet blendet sie eingeklappt
    // aus. Hier entstehen - wie bei der Faltung der scrollenden Koepfe - nur
    // die Stellvertreter, und nur fuer das, was gerade WIRKLICH nicht zu
    // sehen ist: wo das Stylesheet nichts ausblendet (breiter Kopf, aktiver
    // Filter), entsteht auch kein zweiter Weg zur selben Handlung.
    const foldMenu = capped ? toolbar.querySelector('[data-collapse-fold-menu][popovertarget]') : null;
    if (foldMenu && foldMenu.getAttribute('popovertarget') === panel.id) {
      clearDockFoldItems(panel, foldMenu);
      if (e.newState === 'open' && toolbar.classList.contains('is-collapsed')) {
        fillDockFoldItems(panel, [...toolbar.querySelectorAll('[data-collapse-fold]')]
          .filter((el) => el.getClientRects().length === 0));
      }
      return;
    }
    const actions = toolbar.querySelector(':scope > .page-toolbar__actions');
    const menu = actions ? dockFoldMenu(actions) : null;
    if (menu?.panel !== panel) return;
    clearDockFoldItems(panel, menu.trigger);
    if (e.newState === 'open'
      && toolbar.classList.contains('page-toolbar--dock-fold')
      && toolbar.classList.contains('is-docked')) {
      fillDockFoldItems(panel, [...actions.querySelectorAll(':scope > [data-dock-fold]')]);
    }
  };
  toolbar.addEventListener('beforetoggle', onMenuToggle, { capture: true });
  toolbar.addEventListener(HEAD_COLLAPSE_EVENT, onModuleCollapse);

  const ro = new ResizeObserver(update);
  ro.observe(toolbar);
  const mo = new MutationObserver(update);
  mo.observe(toolbar, { childList: true, subtree: true });
  // Scroll blubbert nicht - in der gedeckelten Architektur wird deshalb in der
  // Capture-Phase am Modul-Root gelauscht. Damit ist jede innere Liste erfasst,
  // auch die eines Tabs, den es beim Verdrahten noch nicht gab.
  capped?.addEventListener('scroll', onInnerScroll, { capture: true, passive: true });
  for (const type of GESTURES) capped?.addEventListener(type, onGesture, { capture: true, passive: true });
  update();

  return {
    update,
    destroy: () => {
      io?.disconnect();
      ro.disconnect();
      mo.disconnect();
      capped?.removeEventListener('scroll', onInnerScroll, { capture: true });
      for (const type of GESTURES) capped?.removeEventListener(type, onGesture, { capture: true });
      gestureTarget = null;
      toolbar.removeEventListener('beforetoggle', onMenuToggle, { capture: true });
      toolbar.removeEventListener(HEAD_COLLAPSE_EVENT, onModuleCollapse);
      toolbar.querySelectorAll('[data-dock-fold]').forEach((el) => el.removeAttribute('data-dock-fold'));
      toolbar.style.removeProperty('--dock-fold-bar-h');
      dockTitle?.remove();
      dockTitle = null;
      headSeal?.remove();
      headSeal = null;
      delete toolbar.dataset.collapsingHeader;
      toolbar.style.removeProperty('--page-toolbar-lead');
      toolbar.style.removeProperty('--fold-row-h');
      foldH = 0;
      toolbar.classList.remove('page-toolbar--stacked', 'page-toolbar--capped', 'is-collapsed', 'is-docked', 'was-collapsed', 'page-toolbar--dock-fold', 'page-toolbar--fold-row');
    },
  };
}

/** Unter dieser Breite bliebe vom angedockten Titel nur die Ellipse. */
export const DOCK_TITLE_MIN_WIDTH = 88;

/** Ereignis am Kopf: ein Modul faltet ihn mit seiner Flaeche (wireCollapsingHeader). */
export const HEAD_COLLAPSE_EVENT = 'yuvomi:head-collapse';

/** Attribut am Port, dessen Scrollen den Kopf NICHT faltet - das Modul tut es per Ereignis. */
export const HEAD_COLLAPSE_ATTR = 'data-head-collapse';

/**
 * Faltet den Kopf mit der Flaeche des Moduls (Telefon-Monat: Raster auf die
 * Woche). Ein Kopf, der noch nicht vermessen ist, bleibt, wie er ist.
 * @param {Element|null} toolbar - die `.page-toolbar`
 * @param {boolean} collapsed
 */
export function requestHeadCollapse(toolbar, collapsed) {
  if (!toolbar || typeof CustomEvent !== 'function') return;
  toolbar.dispatchEvent(new CustomEvent(HEAD_COLLAPSE_EVENT, { detail: { collapsed: Boolean(collapsed) } }));
}
