import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { quickLinkHost } from '/shared/quick-link-url.js';
import { hasIcon } from '/utils/lucide-icons.js';
import { prefersInkText } from '/utils/contrast.js';
import { TILE_PARTS, tileColumns, tileSpanAttrs } from '../tile-grid.ts';
import { widgetEmptyHtml, widgetHeader } from '../tile-parts.ts';

/* DIE KACHELREIHE (#469) - was sie ist und was sie bewusst nicht ist.
 *
 * Vier Melder wollten dasselbe: von der Startseite des Haushalts zu den anderen
 * Diensten im Haus, ohne zwei Klicks Umweg über eine Notiz. Die Diskussion lief
 * zweimal über die Frage, ob daraus eine Lesezeichen-Bibliothek wird (#759), und
 * ist zweimal dagegen ausgegangen. Was hier steht, ist deshalb eine ZEILE aus
 * Kacheln und kein Modul: Name, Adresse, Bild, und wer sie sieht.
 *
 * KEIN VORDEFINIERTER APP-KATALOG. radicchiodev hat den Grund geliefert: eine
 * Liste bekannter Dienste ist an dem Tag falsch, an dem jemand einen betreibt,
 * der nicht darauf steht. Was hier zählt, ist eine Adresse.
 *
 * KEIN FAVICON. Das Bild wird hochgeladen und liegt in der Zeile - ein
 * geholtes Favicon hiesse, dass die Startseite bei jedem Aufbau jeden
 * verlinkten Host anspricht. Wer keins hochlädt, bekommt den Anfangsbuchstaben
 * auf seiner Farbe, dieselbe Antwort wie ein Mitglied ohne Foto: zwölf gleiche
 * Weltkugeln unterscheiden nichts, "J" auf Violett schon.
 */
export interface QuickLink {
  name?: string | null;
  url: string;
  icon_data?: string | null;
  icon_name?: string | null;
  color?: string | null;
  visibility?: string | null;
}

function quickLinkMonogram(name: string) {
  // Der erste BUCHSTABE, nicht das erste Zeichen: ein Name wie "🎬 Jellyfin"
  // ergäbe sonst eine Kachel, die auf jedem Gerät anders aussieht.
  const match = String(name ?? '').match(/\p{L}|\p{N}/u);
  return (match ? match[0] : '?').toUpperCase();
}

function renderQuickLinkTile(s: QuickLink) {
  const name = String(s.name ?? '');
  const host = quickLinkHost(s.url);
  // Bild, dann Symbol, dann Buchstabe - dieselbe Rangfolge wie im Verwaltungs-
  // dialog (components/quick-links-manager.js), wo auch ihre Begründung steht.
  //
  // `hasIcon()` UND NICHT NUR `s.icon_name`: ein `data-lucide` mit einem Namen,
  // den dieser Lucide-Stand nicht kennt, wird nicht ersetzt und bleibt als
  // leeres Element stehen - die Kachel hätte dann gar kein Gesicht. Gefragt,
  // ob es das Symbol gibt, fällt sie stattdessen auf ihren Buchstaben zurück.
  let face;
  if (s.icon_data) {
    face = `<img src="${esc(s.icon_data)}" alt="" loading="lazy">`;
  } else if (s.icon_name && hasIcon(s.icon_name)) {
    face = `<i data-lucide="${esc(s.icon_name)}" aria-hidden="true"></i>`;
  } else {
    face = `<span class="quick-link-tile__monogram" aria-hidden="true">${esc(quickLinkMonogram(name))}</span>`;
  }
  // WEISS AUF EINER FREI GEWAEHLTEN FARBE IST NICHT IMMER LESBAR - dieselbe
  // Messung, die die Avatar-Initialen einmal gekostet hat (utils/contrast.js).
  // CSS kann das nicht entscheiden: die Farbe kommt aus der Datenbank.
  const ink = prefersInkText(s.color) ? ' quick-link-tile__face--ink' : '';
  // Die Farbe steht nur da, wenn es eine gibt - eine leere CSS-Variable ist
  // keine Farbe, sondern ein kaputtes Rezept (dieselbe Falle wie bei den
  // Notizen, siehe renderPinnedNotes).
  const tint = s.color ? ` style="--quick-link-color:${esc(s.color)};"` : '';
  // `rel` und `referrerpolicy` sind hier keine Formalie: ein Ziel im Heimnetz
  // hat nichts davon zu erfahren, von welcher Adresse aus dieser Haushalt
  // seine Yuvomi-Instanz betreibt, und `noopener` nimmt der geöffneten Seite
  // den Griff auf das Fenster, aus dem sie kam.
  // Name und volle Adresse stehen im `title`: die Host-Zeile darunter ist
  // einzeilig und kuerzt, und eine gekuerzte Adresse darf nicht die einzige
  // Auskunft darueber sein, wohin die Kachel fuehrt.
  return `<a class="quick-link-tile" href="${esc(s.url)}" target="_blank"
             title="${esc(`${name} - ${s.url}`)}"
             rel="noopener noreferrer" referrerpolicy="no-referrer"${tint}>
    <span class="quick-link-tile__face${ink}">${face}</span>
    <span class="quick-link-tile__name">${esc(name)}</span>
    ${host ? `<span class="quick-link-tile__host">${esc(host)}</span>` : ''}
    ${s.visibility === 'private'
      ? `<i data-lucide="lock" class="quick-link-tile__private" aria-label="${esc(t('quickLinks.privateBadge'))}"></i>`
      : ''}
  </a>`;
}

export function renderQuickLinks(items: QuickLink[] | null | undefined, size = '2x1') {
  const list = Array.isArray(items) ? items : [];
  const header = widgetHeader('quicklinks', t('dashboard.quickLinksTitle'), list.length, null, null, 'dashboard');
  // Feste Spalten je Breite ab 768px (dashboard.css): drei schmal, sechs breit;
  // dazu die Kachel "Verwalten".
  const span = tileSpanAttrs((s: string) => {
    if (!list.length) return { items: 0 };
    const rows = Math.ceil((list.length + 1) / (tileColumns(s) >= 2 ? 6 : 3));
    return { body: TILE_PARTS.quickLinksPad + rows * TILE_PARTS.quickLinkTile + (rows - 1) * TILE_PARTS.quickLinkGap };
  }, size);

  if (!list.length) {
    // Der Leerzustand ist hier der WICHTIGSTE Zustand: das Widget kommt
    // ausgeblendet ins Haus, wer es holt, hat noch nichts angelegt, und es gibt
    // keine zweite Seite, auf der er anfangen könnte. Deshalb nicht der stumme
    // Hinweis der anderen Kacheln, sondern der Weg selbst.
    return `<div class="widget widget--quicklinks"${span}>
      ${header}
      ${widgetEmptyHtml(t('quickLinks.emptyTitle'), { label: t('common.add'), attrs: { 'data-quick-links-manage': '' } }, 'quicklinks')}
    </div>`;
  }

  return `<div class="widget widget--quicklinks"${span}>
    ${header}
    <div class="quick-link-row">
      ${list.map(renderQuickLinkTile).join('')}
      <button type="button" class="quick-link-tile quick-link-tile--add" data-quick-links-manage>
        <span class="quick-link-tile__face"><i data-lucide="pencil" aria-hidden="true"></i></span>
        <span class="quick-link-tile__name">${esc(t('quickLinks.manage'))}</span>
      </button>
    </div>
  </div>`;
}
