/**
 * The collapsing page header of the shell: finds its scroll port, decides and writes its state,
 * and wires the observers. Measuring: head-measure.ts, folding on scroll: head-fold.ts, the
 * docked title: head-dock.ts, the sender seal: head-seal.ts.
 */

import { nestedHeadParts, followingNeighbours, holdThenGlide } from './collapse.ts';
import { dockFoldMenu, clearDockFoldItems, fillDockFoldItems } from './dock-fold.ts';
import { flipSnapshotElements } from './flip.ts';
import { createDockTitle, foldDockActions } from './head-dock.ts';
import { createScrollFold, GESTURES } from './head-fold.ts';
import type { HeadMetrics } from './head-fold.ts';
import { measureBar, measureLines } from './head-measure.ts';
import { createHeadSeal } from './head-seal.ts';
import type { SealIcon } from './head-seal.ts';

/** Ereignis am Kopf: ein Modul faltet ihn mit seiner Flaeche (wireCollapsingHeader). */
export const HEAD_COLLAPSE_EVENT = 'yuvomi:head-collapse';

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
 * @param toolbar - eine `.page-toolbar`
 * @param [opts] - `sealIcon` liefert das
 *   Icon des Absender-Siegels (Fabrik über moduleIconEl). Ohne die Angabe bleibt
 *   der Kopf siegellos.
 */
export function wireCollapsingHeader(toolbar: HTMLElement | null, opts: { sealIcon?: SealIcon } = {}): { update: () => void; destroy: () => void } | null {
  const noop = { update: () => {}, destroy: () => {} };
  if (!toolbar) return null;
  // Idempotent: Router und Modul dürfen beide verdrahten wollen.
  if (toolbar.dataset.collapsingHeader) return noop;
  toolbar.dataset.collapsingHeader = '1';

  const scrollport = ((): HTMLElement | null => {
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
  const capped = ((): HTMLElement | null => {
    let el = toolbar.parentElement;
    while (el && el !== scrollport && el !== document.body) {
      if (getComputedStyle(el).overflowY === 'hidden') return el;
      el = el.parentElement;
    }
    return null;
  })();

  let io: IntersectionObserver | null = null;
  const metrics: HeadMetrics = { lead: 0, foldH: 0, openH: 0 };
  const dockTitle = createDockTitle(toolbar);
  const seal = createHeadSeal(toolbar, opts.sealIcon);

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
  let gliding: Promise<unknown> | null = null;
  const setCollapsed = (on: boolean, states: string[]): void => {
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
  const setDocked = (on: boolean): void => {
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
  const onModuleCollapse = (e: Event): void => {
    const fold = toolbar.classList.contains('page-toolbar--fold-row') && metrics.foldH > 0;
    if (!fold && !toolbar.classList.contains('page-toolbar--capped')) return;
    setCollapsed(Boolean((e as CustomEvent<{ collapsed?: boolean } | null>).detail?.collapsed), fold ? ['is-collapsed'] : ['is-collapsed', 'is-docked']);
  };

  const scrollFold = createScrollFold({ toolbar, metrics, setCollapsed, isGliding: () => Boolean(gliding) });

  const update = (): void => {
    // VOR der Messung: das Siegel steht in der Titelzeile und zählt zu ihr.
    // Danach angehängt, hätte die Zeilenmessung eine Zeile ohne es gesehen.
    seal.sync();
    // Im kollabierten Zustand ist der Kopf einzeilig - eine Messung würde jetzt
    // lead 0 ergeben und dem CSS die Grundlage entziehen, die es zum Ausklappen
    // braucht. Der Wert der ausgeklappten Form bleibt stehen.
    if (toolbar.classList.contains('is-collapsed')) return;
    // Mitten im Gleiten stehen die Zeilen an ihrer alten Lage (setCollapsed).
    if (gliding) return;
    const { height, lines, lead, firstEl } = measureLines(toolbar, dockTitle.element());
    metrics.openH = height;
    metrics.lead = lead;
    toolbar.style.setProperty('--page-toolbar-lead', `${lead}px`);
    toolbar.classList.toggle('page-toolbar--stacked', lead > 0);
    toolbar.classList.toggle('page-toolbar--capped', Boolean(capped) && lead > 0);

    const { lastLine, innerWidth, usedWidth, roomForDockTitle } = measureBar(toolbar, lines);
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
    metrics.foldH = foldRow ? Math.round(height - (parseFloat(getComputedStyle(toolbar).borderBottomWidth) || 0)) : 0;
    if (metrics.foldH > 0) toolbar.style.setProperty('--fold-row-h', `${metrics.foldH}px`);
    else toolbar.style.removeProperty('--fold-row-h');

    const actions = toolbar.querySelector(':scope > .page-toolbar__actions');
    const dockable = lead > 0 && !capped && Boolean(heading);
    const fold = foldDockActions(toolbar, { actions, dockable, lastLine, innerWidth, usedWidth, roomForDockTitle });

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

    if (heading && dockable && (roomForDockTitle || fold || tabRow)) {
      // In der Reiter-Zeile steht er vor der Leiste, sonst vor den Aktionen.
      dockTitle.place(heading, tabRow
        ? lastLine?.els.find((el) => el.getAttribute('role') === 'tablist') ?? null
        : actions);
    } else {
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
    // von JETZT: `tb` in measureLines() stammt von vor dem Schreiben von Lead-Zone und Streifen,
    // und der klebende Kopf rueckt mit beiden.
    const firstBottom = firstEl.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().top;
    const overhang = Math.max(0, Math.ceil(firstBottom - lead));
    io = new IntersectionObserver(
      ([entry]) => setDocked(!entry!.isIntersecting),
      { root: scrollport, threshold: 0, rootMargin: `-${overhang + 1}px 0px 0px 0px` },
    );
    io.observe(firstEl);
  };

  // Die gefalteten Kontrollen erscheinen im Werkzeugmenue, solange es offen
  // ist - gebaut beim Oeffnen aus dem Ist-Zustand (welche Ansicht gewaehlt
  // ist, wie viele Filter stehen), abgebaut beim Schliessen. `beforetoggle`
  // steigt nicht auf; am Kopf kommt es nur in der Capture-Phase an.
  const onMenuToggle = (e: Event): void => {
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
    const foldMenu = capped ? toolbar.querySelector<HTMLElement>('[data-collapse-fold-menu][popovertarget]') : null;
    if (foldMenu && foldMenu.getAttribute('popovertarget') === panel.id) {
      clearDockFoldItems(panel, foldMenu);
      if ((e as ToggleEvent).newState === 'open' && toolbar.classList.contains('is-collapsed')) {
        fillDockFoldItems(panel, [...toolbar.querySelectorAll('[data-collapse-fold]')]
          .filter((el) => el.getClientRects().length === 0));
      }
      return;
    }
    const actions = toolbar.querySelector(':scope > .page-toolbar__actions');
    const menu = actions ? dockFoldMenu(actions) : null;
    if (menu?.panel !== panel) return;
    clearDockFoldItems(panel, menu.trigger);
    if ((e as ToggleEvent).newState === 'open'
      && toolbar.classList.contains('page-toolbar--dock-fold')
      && toolbar.classList.contains('is-docked')) {
      fillDockFoldItems(panel, [...actions!.querySelectorAll(':scope > [data-dock-fold]')]);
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
  capped?.addEventListener('scroll', scrollFold.onInnerScroll, { capture: true, passive: true });
  for (const type of GESTURES) capped?.addEventListener(type, scrollFold.onGesture, { capture: true, passive: true });
  update();

  return {
    update,
    destroy: () => {
      io?.disconnect();
      ro.disconnect();
      mo.disconnect();
      capped?.removeEventListener('scroll', scrollFold.onInnerScroll, { capture: true });
      for (const type of GESTURES) capped?.removeEventListener(type, scrollFold.onGesture, { capture: true });
      scrollFold.forgetGesture();
      toolbar.removeEventListener('beforetoggle', onMenuToggle, { capture: true });
      toolbar.removeEventListener(HEAD_COLLAPSE_EVENT, onModuleCollapse);
      toolbar.querySelectorAll('[data-dock-fold]').forEach((el) => el.removeAttribute('data-dock-fold'));
      toolbar.style.removeProperty('--dock-fold-bar-h');
      dockTitle.destroy();
      seal.remove();
      delete toolbar.dataset.collapsingHeader;
      toolbar.style.removeProperty('--page-toolbar-lead');
      toolbar.style.removeProperty('--fold-row-h');
      metrics.foldH = 0;
      toolbar.classList.remove('page-toolbar--stacked', 'page-toolbar--capped', 'is-collapsed', 'is-docked', 'was-collapsed', 'page-toolbar--dock-fold', 'page-toolbar--fold-row');
    },
  };
}

/**
 * Faltet den Kopf mit der Flaeche des Moduls (Telefon-Monat: Raster auf die
 * Woche). Ein Kopf, der noch nicht vermessen ist, bleibt, wie er ist.
 * @param toolbar - die `.page-toolbar`
 */
export function requestHeadCollapse(toolbar: Element | null, collapsed: boolean): void {
  if (!toolbar || typeof CustomEvent !== 'function') return;
  toolbar.dispatchEvent(new CustomEvent(HEAD_COLLAPSE_EVENT, { detail: { collapsed: Boolean(collapsed) } }));
}
