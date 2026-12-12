/**
 * Modul: Test-Infrastruktur - die Kacheln, an denen test-metric-tile-fit-browser.js misst.
 * Zweck: Die Browser-Sonde baut eine statische Seite mit den echten Stylesheets
 *        und diesem Markup. Dass es das Markup der Gesundheit ist, messen die
 *        Gesundheits-Suiten am Klassengeruest der echten Renderer
 *        (`skeleton()`): test-health-vitals.js fuer die Kacheln und ihre
 *        Raster, test-health-cycle.js fuer den Zykluskopf. Aendert ein
 *        Renderer seine Bauart, faellt dort der Vergleich - und hier wird die
 *        Fixture nachgezogen.
 * Ausfuehren: keine eigene Suite.
 */

/* Der breiteste Wert zuerst: dreistellig ueber dreistellig ist der Fall, an dem
 * die Stufen bemessen sind. Die uebrigen zeigen, dass kurze Werte mitkommen. */
/** @type {Array<[string, string]>} */
export const VALUES = [
  ['116/74', 'mmHg'], ['180/110', 'mmHg'], ['98', '%'], ['72', 'bpm'],
  ['36,6', '°C'], ['7:30', 'Std.'], ['108', 'mg/dL'], ['82,4', 'kg'],
];

/* Die Trendlinie, wie `sparklineMarkup()` sie schreibt (ohne den Verlauf). */
export const SPARK = '<svg class="metric-card__spark" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true"><polyline points="3,20 50,8 97,14" fill="none" stroke-width="1.5" /></svg>';
/* Ein Label, das in jeder Kachel unter ~250px zwei Zeilen braucht. */
export const LONG_LABEL = 'Sauerstoffsättigung im Blut';

/**
 * @param {unknown} extraClass Klassen-Zusatz mit fuehrendem Leerzeichen (oder '')
 * @param {[string, string]} valueUnit
 * @param {{ label?: string, spark?: boolean }} [opts]
 * @returns {string}
 */
export function tile(extraClass, [value, unit], { label = 'Blutdruck', spark = false } = {}) {
  return `<button type="button" class="metric-card metric-card--select${extraClass}">
    <span class="metric-card__head"><i class="metric-card__icon" aria-hidden="true"></i><span class="metric-card__label">${label}</span></span>
    <span class="metric-card__body"><span class="metric-card__value">${value}</span> <span class="metric-card__unit">${unit}</span></span>
    ${spark ? SPARK : ''}
    <span class="metric-card__meta"><span>03.10.</span></span>
  </button>`;
}

/* GEMISCHTE KACHELN, wie die Seite sie hat: mit und ohne Trendlinie, ein- und
 * zweizeiliges Label. Acht gleiche Kacheln sind von selbst gleich hoch und
 * sagen nichts ueber die geteilten Zeilen aus `.metric-rows`. Seit R24 (G5
 * P2-6) fuehren beide Kachelbauer die Trendlinie (`overviewVitalCardMarkup()`,
 * `cardMarkup()`). */
export const mixed = (/** @type {string} */ extraClass, /** @type {{ sparks: boolean }} */ { sparks }) => VALUES.map((v, i) => tile(extraClass, v, {
  label: i % 4 === 1 ? LONG_LABEL : 'Blutdruck',
  spark: sparks && i % 2 === 0,
})).join('');

/** Die Hosts der Sonde: Uebersichtsraster, Vitalwerte-Raster, Zykluskopf (ohne host-plain). */
export const HEALTH_HOSTS = `<div id="host-overview"><div class="health-overview__vitals-grid metric-rows">${mixed(' metric-card--inset', { sparks: true })}</div></div>
<div id="host-vitals"><div class="health-vitals__cards metric-rows">${mixed('', { sparks: true })}</div></div>
<div id="host-cycle" style="padding: 0 16px"><div class="cycle-hero">
  <div class="cycle-ring"></div>
  <div class="cycle-today">Heute</div>
  <div class="cycle-hero__side">
    <div class="cycle-stats">
      <div class="metric-card cycle-stat"><span class="metric-card__label cycle-stat__head">Nächste Periode</span><span class="metric-card__value cycle-stat__value">12.11.</span></div>
      <div class="metric-card cycle-stat"><span class="metric-card__label cycle-stat__head">Fruchtbares Fenster</span><span class="metric-card__value cycle-stat__value">29.10. - 03.11.</span><span class="metric-card__note cycle-stat__sub">Eisprung: 03.11.</span></div>
      <div class="metric-card cycle-stat"><span class="metric-card__label cycle-stat__head">Zyklusschwankung</span><span class="metric-card__value cycle-stat__value">2 Tage</span><span class="metric-card__note cycle-stat__sub">Regelmäßig</span></div>
      <div class="metric-card cycle-stat cycle-stat--dual"><div class="cycle-stat__pair-row"><div class="cycle-stat__pair-item"><span class="metric-card__label cycle-stat__head">Ø Zykluslänge</span><span class="metric-card__value cycle-stat__value">28 Tage</span></div><div class="cycle-stat__pair-item"><span class="metric-card__label cycle-stat__head">Ø Periodenlänge</span><span class="metric-card__value cycle-stat__value">5 Tage</span></div></div></div>
    </div>
  </div>
</div></div>
`;

/** Die Klassen, die eine Vitalwert-Kachel als Bauart traegt - die, an denen die Sonde misst. */
export const TILE_CLASSES = ['metric-card', 'metric-card--select', 'metric-card--inset', 'metric-card__head', 'metric-card__icon',
  'metric-card__label', 'metric-card__body', 'metric-card__value', 'metric-card__unit', 'metric-card__spark', 'metric-card__meta'];
/** Die Klassen des Zykluskopfs, an denen die Telefon-Sonde misst. */
export const CYCLE_CLASSES = ['cycle-hero', 'cycle-ring', 'cycle-today', 'cycle-hero__side', 'cycle-stats', 'cycle-stat', 'cycle-stat--dual',
  'cycle-stat__pair-row', 'cycle-stat__pair-item', 'cycle-stat__head', 'cycle-stat__value', 'cycle-stat__sub',
  'metric-card', 'metric-card__label', 'metric-card__value', 'metric-card__note'];

/**
 * Das Klassengeruest unter `root` (ein Baum aus test/fake-dom.js): je Element mit
 * einer der Klassen `keep` sein Pfad aus solchen Vorfahren, als
 * `tag.klasse.klasse > tag.klasse`; Text, Attribute und alle anderen Elemente
 * zaehlen nicht. Sortiert und ohne Doppel - zwei Baeume derselben Bauart geben
 * dieselbe Liste.
 * @param {import('./fake-dom.js').FakeElement} root
 * @param {string[]} keep
 * @returns {string[]}
 */
export function skeleton(root, keep) {
  const own = (/** @type {import('./fake-dom.js').FakeElement} */ el) => [...(el.classList ?? [])].filter((c) => keep.includes(c)).sort();
  const name = (/** @type {import('./fake-dom.js').FakeElement} */ el) => `${el.tagName.toLowerCase()}.${own(el).join('.')}`;
  /** @type {Set<string>} */
  const paths = new Set();
  /** @type {(el: import('./fake-dom.js').FakeElement, prefix: string[]) => void} */
  const walk = (el, prefix) => {
    for (const child of el.children ?? []) {
      const mine = own(child).length ? [...prefix, name(child)] : prefix;
      if (mine !== prefix) paths.add(mine.join(' > '));
      walk(child, mine);
    }
  };
  walk(root, []);
  return [...paths].sort();
}
