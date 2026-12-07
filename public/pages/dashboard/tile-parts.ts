import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { safeUrl } from '/utils/safe-url.ts';
import { moduleIconHTML } from '/nav-icons.js';
import { cardEmptyRowHtml } from '/utils/empty-state.js';
import { widgetIcon } from './widgets.ts';
import { asChild, foreign } from './markup.ts';
import type { Markup } from './markup.ts';

/** Die Aktion einer leeren Kachel: ein Knopf, der in den Modul-Flow fuehrt. */
export interface EmptyAction {
  id?: string;
  label: string;
  icon?: string;
  attrs?: Record<string, string>;
}

/**
 * Kopfzeile eines Dashboard-Widgets: Siegel, Titel, Zaehler, Sprung ins Modul.
 *
 * DER TITEL IST EINE UEBERSCHRIFT (Critique 2026-08-10). Er war ein `<span>`,
 * und damit hatte die wichtigste Seite der App drei Ueberschriften fuer sieben
 * Inhaltsbloecke: wer per H-Taste navigiert, sprang durch drei Marken und war
 * am Ende. `/health` machte es die ganze Zeit richtig (h1, sr-only h2 je Panel,
 * h3 je Abschnitt) - das Dashboard war der Ausreisser, nicht die Regel. h3,
 * weil darueber `h1 Uebersicht` (sr-only) und die beiden `h2` des Grusses und
 * von „Heute wichtig" stehen.
 *
 * UND DER SPRUNG IST EIN LINK, kein Knopf. Fuenf Knoepfe mit dem zugaenglichen
 * Namen „Alle" sind keine Zielangabe - deshalb `aria-label` mit dem Modulnamen.
 * Ein Knopf, der navigiert, nimmt dem Nutzer ausserdem Cmd-Klick, Mittelklick
 * und „Link kopieren". `wireLinks` (unten) kennt `<a>` bereits, der Router
 * faengt den Klick ueber `data-route` ab - der `href` ist der ehrliche
 * Zweitkanal, kein toter Zierat.
 *
 * DER KOMMENTAR STEHT HIER UND NICHT AM `return`, und das ist kein Geschmack:
 * der Siegel-Guard (test-frontend-audit.js) sucht die Herkunft in einem Fenster
 * von acht Zeilen um die Bau-Stelle. Ein Erklaerblock dazwischen schiebt
 * `--seal-accent` aus dem Fenster, und der Guard meldet ein Siegel ohne
 * Herkunft - gemessen, nicht vermutet.
 */
/* DIE ID, NICHT DAS ZEICHEN (2026-08-17). Hier stand ein Icon-NAME je
 * Aufrufstelle - die dritte Abschrift der Zuordnung Modul → Zeichen, und die
 * hartnaeckigste: sie ueberlebte sogar die Zusammenlegung von `widgetIcon()`,
 * weil kein Kopf ihn je fragte. Notizen trug hier weiter `pin`, waehrend die
 * Leiste daneben `sticky-note` zeichnete. Wer die Id uebergibt, kann diese
 * Abweichung gar nicht mehr schreiben. */
export function widgetHeader(widgetId: string, title: string, count: unknown, linkHref: string | null, linkLabel?: string | null, sealSlug: string | null = null, { action = '' }: { action?: Markup } = {}) {
  const icon = widgetIcon(widgetId);
  // Ein eigenes Link-Label spricht auch im aria-Label mit eigener Stimme:
  // „Alle: Familienmitglieder" für einen „Verwalten"-Link wäre eine Lüge.
  const customLabel = linkLabel != null;
  linkLabel = linkLabel ?? t('dashboard.allLink');
  // EINE NULL IST KEINE ZAHL, DIE MAN ZEIGT. Der Kopf eines leeren Widgets
  // trug eine „0"-Badge neben seinem Titel, waehrend der Koerper darunter den
  // Leerzustand schon in Worten sagt - zwei Stimmen fuer dieselbe Aussage, und
  // die Badge ist die schlechtere. Die Regel steht HIER und nicht an den
  // Aufrufstellen: `0` kommt sowohl fest aus den Leerzustaenden als auch
  // gerechnet aus `totalOpen`/`badge`, und eine Allowlist deckt nur die
  // Stellen ab, die man beim Schreiben gesehen hat.
  //
  // DIE ZAHL STEHT NICHT IM NAMEN DER UEBERSCHRIFT (Critique 2026-09-23). Als
  // Kind der h3 las ein Screenreader „Geburtstage 5" - eine Ueberschrift, die
  // anders heisst als ihr Widget, und eine Zahl ohne Wort dazu. Die Badge ist
  // deshalb aria-hidden, und derselbe Wert steht hinter der h3 als Satz.
  const numericCount = Number(count);
  const hasCount = count != null && Number.isFinite(numericCount) && numericCount > 0;
  const badge = hasCount
    ? html`<span aria-hidden="true" class="widget__badge">${count}</span>`
    : nothing;
  const countText = hasCount
    ? html`<span class="sr-only">${t('dashboard.badgeCount', { count: numericCount })}</span>`
    : nothing;
  // OHNE ZIEL KEIN LINK. Jede Kachel bis #647 gehoerte genau einer Seite, und
  // „Alle" fuehrte dorthin. Der Countdown gehoert mehreren: seine Zeilen kommen
  // aus Kalender, Aufgaben und Dokumenten, und jede fuehrt selbst an ihren Ort.
  // Ein Kopf-Link muesste sich fuer eine Quelle entscheiden und waere fuer
  // den Rest der Liste falsch. `href="null"` waere die schlechtere
  // Antwort auf dieselbe Frage gewesen.
  const link = linkHref
    ? html`<a href=${safeUrl(linkHref)} data-route=${linkHref} class="widget__link"
         aria-label=${customLabel ? `${linkLabel}: ${title}` : t('dashboard.allLinkFor', { module: title })}>
        ${linkLabel}
      </a>`
    : nothing;
  // Herkunfts-Regel (Block 2): das Dashboard ist eine Mischstelle, also
  // traegt jeder Widget-Kopf das Markensiegel seines Moduls. Der Slug kommt
  // aus dem ersten Segment der Widget-Route; ein unbekannter Slug faellt im
  // var()-Fallback auf den App-Akzent zurueck. Wo Aktions-Link und Herkunft
  // auseinanderfallen (Familie: „Verwalten" fuehrt in die Einstellungen, die
  // Karte gehoert aber den Menschen; der Countdown hat gar keinen Link mehr),
  // benennt sealSlug die Herkunft explizit - sonst spraeche eine Karte zwei
  // Modultoene (Critique P2).
  //
  // Diese beiden Zeilen bleiben in Sichtweite ihrer Bau-Stelle unten: der
  // Guard „wer ein Markensiegel baut, benennt eine Herkunft" liest ein Fenster
  // von acht Zeilen um das `module-seal` herum, und der Link-Block dazwischen
  // hat sie beim ersten Anlauf genau daraus herausgeschoben.
  // Query und Hash gehoeren nicht zum Slug: `/budget?tab=budget` ergab
  // `var(--module-budget?tab=budget, ...)`, eine ungueltige Deklaration - das
  // Budget-Siegel stand im geerbten Violett der Uebersicht (R18).
  const slug = sealSlug ?? ((linkHref || '').split(/[?#]/)[0].split('/')[1] || '');
  const seal = slug ? `--seal-accent: var(--module-${slug}, var(--color-accent))` : nothing;
  // Vollton statt Toenung (Widget-Kopf-Kur 2026-08-17): das Siegel ist seit
  // dem Rueckbau des Absenderbands der EINZIGE Farbtraeger des Kopfes. Die
  // Klasse `--vivid` steht hier nicht mehr, weil es die Toenung nicht mehr
  // gibt: der Vollton ist seither das eine Gesicht des Siegels (layout.css).
  return html`
    <div class="widget__header">
      <h3 class="widget__title">
        <span class="module-seal module-seal--sm" style=${seal} aria-hidden="true">
          ${foreign(moduleIconHTML(icon))}
        </span>
        <span class="widget__title-text">${title}</span>
        ${badge}
      </h3>
      ${countText}
      ${link}${asChild(action)}
    </div>
  `;
}

/* DER LEERZUSTAND EINER KACHEL IST DIE RUHIGE ZEILE DER APP (DW-P2-11; R22
 * D12, `cardEmptyRowHtml` aus utils/empty-state.js). Bis hierher trug jede
 * leere Kachel eine Glyphe mit 60 % Deckkraft, einen Satz in Caption und einen
 * Akzent-Textknopf, der bei knapper Breite UNTER den Satz brach - Entsorgung
 * und Schnellzugriffe am Telefon, die Entsorgung auch bei 1440 und 1920. Das
 * Siegel im Kopf nennt die Kachel schon; die Zeile sagt nur noch, was fehlt,
 * und bietet am Ende den einen Weg dahin. `.widget__empty` bleibt die Klasse
 * des Traegers (Polster der Kachel, Sonden der Browser-Suiten). */
/* Die Zeile baut utils/empty-state.js als String: als fremdes Markup ein Kind der Vorlage. */
export function widgetEmpty(text: string, action: EmptyAction | null = null, widgetId = '') {
  return foreign(cardEmptyRowHtml(text, { action, className: 'widget__empty', id: action && widgetId ? `widget-empty-${widgetId}` : '' }));
}

// Die Aktion einer leeren Kachel fuehrt in den Modul-Flow - dasselbe
// [data-route]-System wie widget__link (wireLinks verkabelt es). Ihr Wort ist
// das VERB ("Hinzufuegen"), wo der Satz das Objekt schon nennt ("Noch keine
// Abfallarten"): "Ersten Schnellzugriff anlegen" nahm am Telefon 240px und liess
// dem Satz 80. Den Bezug fuer den Screenreader stellt `aria-describedby` her.
export function emptyRouteAction(route: string, label: string): EmptyAction {
  return { label, attrs: { 'data-route': route } };
}

// --------------------------------------------------------
// Skeleton
// --------------------------------------------------------

export function skeletonWidget(lines = 3) {
  const lineHtml = Array.from({ length: lines }, (_, i) => html`
    <div class="skeleton skeleton-line ${i % 2 === 0 ? 'skeleton-line--full' : 'skeleton-line--medium'}"></div>
  `);
  return html`
    <div class="widget-skeleton">
      <div class="skeleton skeleton-line skeleton-line--short"></div>
      ${lineHtml}
    </div>
  `;
}

// --------------------------------------------------------
// Widget-Renderer
// --------------------------------------------------------

export const TASK_STATUS_IN_PROGRESS = () => t('tasks.statusInProgress');

/* EIN ZEILENGERUEST FUER ALLE LISTEN-KACHELN (Critique DW, DW-P1-4). Die
 * Kachel ist der EINE Traeger ihrer Zeilen (Zeilenlisten-Regel, Fall "Liste IN
 * einer Karte"): die Folge traegt nur `.row-divided`, jede Zeile ist die
 * geteilte `.list-row` mit Fuehrung (`.list-row__lead`, 32px: Avatar, Siegel
 * oder Glyphe), Textspalte (`.list-row__name` 16/500 + `.list-row__meta` 13)
 * und hoechstens einer Endzone (`.list-row__end`). Vorher standen neun
 * Zeilen-Dialekte in einem Raster (Titel 15/600 bis 17/600, Fuehrung 5 bis
 * 40px, drei Trennerformen). Was die Liste kommentiert ("+N weitere"), steht
 * ausserhalb - eine Fussnote ist kein Eintrag. */
export function widgetRows(rows: unknown, { tag = 'div', className = '' }: { tag?: 'div' | 'ul'; className?: string } = {}) {
  const classes = `widget__rows row-divided${className ? ` ${className}` : ''}`;
  // Der Tag ist kein Wert einer Vorlage (lit haelt dort keinen Teil): je Tag eine.
  return tag === 'ul' ? html`<ul class=${classes}>${rows}</ul>` : html`<div class=${classes}>${rows}</div>`;
}
