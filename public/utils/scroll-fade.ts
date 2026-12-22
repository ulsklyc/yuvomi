/**
 * The fade at the edge of a scrolling strip that says there is more.
 */

/**
 * Scroll-Affordanz für überlaufende Leisten und Listen (Audit F-01/F-06):
 * setzt `has-fade-start`/`has-fade-end` auf dem Element, solange in der
 * jeweiligen Richtung verborgener Inhalt liegt. Die zugehörigen Masken liegen
 * im CSS des Aufrufers (z. B. budget.css Tabs, layout.css Sidebar).
 *
 * Reagiert auf Scroll, Größenänderungen (ResizeObserver: Viewport-Resize,
 * Ein-/Ausklappen, Font-Nachladen) UND Inhaltswechsel (MutationObserver:
 * Re-Render via replaceChildren/insertAdjacentHTML ändert scrollWidth, ohne
 * dass sich die Elementgröße ändert — der RO allein sähe das nicht).
 *
 * @param {HTMLElement | null} el
 * @param {Object} [opts]
 * @param {'x'|'y'} [opts.axis='x']
 * @returns {{ update: () => void, destroy: () => void }}
 */
export function wireScrollFade(el, { axis = 'x' } = {}) {
  if (!el) return { update: () => {}, destroy: () => {} };
  // Marker für die geteilte Scroll-Affordanz-Regel (filter-chip.css): die Maske
  // allein reicht nicht, die Leiste braucht auch ein Scroll-Polster, damit ein
  // per scrollIntoView angesteuertes Element nicht bündig an der Kante klebt
  // und den Nachbarn wortmittig abschneidet. Der Marker sitzt hier statt in
  // jedem Modul-CSS, damit die Regel jede Leiste erfasst, die diesen Helfer
  // nutzt - auch die, die es noch nicht gibt.
  el.classList.add('u-scroll-fade');
  // Toleranz gegen Sub-Pixel und DPR-Rundung. Sie stand auf 8 und schluckte
  // damit ECHTE 1-8px-Ueberlaeufe: das Kalender-Segment lief in `uk` bei
  // 375px 4px ueber - vom letzten Wort war der Abschluss weg, und die Leiste
  // trug trotzdem keinen End-Fade (Sonde 20). 2px decken Rundung; ein
  // Ueberlauf darueber ist Inhalt, kein Offset.
  const eps = 2;
  // Sub-Pixel-Schwelle fuer die POSITION. Sie ist bewusst kleiner als `eps`:
  // siehe die Trennung der beiden Fragen im `update` darunter.
  const posEps = 0.5;
  let destroyed = false;
  let wasConnected = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    el.removeEventListener('scroll', update);
    ro.disconnect();
    mo.disconnect();
  };
  const update = () => {
    // DIE LEISTE RAEUMT SICH SELBST AB, sobald sie aus dem Dokument ist
    // (Critique 2026-09-26, Beifang R5). Fast kein Aufrufer haelt `destroy`
    // fest - sub-tabs.js baut bei jedem Eintritt eine neue Leiste, und jede
    // liess ihren ResizeObserver am abgehaengten Knoten haengen (Sonde: vier
    // Kuechen-Eintritte, vier lebende Observer). Ein Observer meldet sich, wenn
    // sein Element das Dokument verlaesst (die Box faellt auf 0x0) - genau dort
    // haengt er sich ab. Eine Leiste, die schon ausgeblendet (0x0) abgehaengt
    // wird, meldet sich nicht mehr; dafuer bleibt `destroy` im Rueckgabewert.
    // NUR NACH DEM ERSTEN EINHAENGEN: wer die Leiste verdrahtet, bevor er sie
    // einfuegt, bekaeme sonst gar keinen Fade - der erste Aufruf unten laeuft
    // dann auf einem noch losen Knoten.
    if (!el.isConnected) {
      if (wasConnected) destroy();
      return;
    }
    wasConnected = true;
    // `Math.abs` wegen RTL: in `ar` und `fa` setzt die App `dir=rtl`, und dort
    // steht `scrollLeft` nach CSSOM am Anfang auf 0 und laeuft beim Scrollen ins
    // NEGATIVE. Ohne den Betrag waere `pos > eps` nie wahr und `pos < max - eps`
    // immer - der Anfangs-Fade kaeme nie, der End-Fade ginge nie weg. Die
    // Klassennamen sind schon logisch (start/end), die Messung war es nicht.
    const pos = axis === 'y' ? el.scrollTop : Math.abs(el.scrollLeft);
    const max = axis === 'y'
      ? el.scrollHeight - el.clientHeight
      : el.scrollWidth - el.clientWidth;

    // ZWEI FRAGEN, ZWEI SCHWELLEN - und die Vermischung war der Fehler.
    //
    // `eps` beantwortet „laeuft die Leiste UEBERHAUPT ueber?"; das ist die
    // Frage, fuer die eine Rundungstoleranz gedacht ist. Wurde sie mit Ja
    // beantwortet, entscheidet die POSITION, welche Seite noch etwas verbirgt -
    // und dort ist dieselbe Toleranz falsch, weil sie von BEIDEN Seiten
    // abgezogen wird.
    //
    // GEMESSEN, und der Fall stand schon einmal im Kommentar darueber, ohne
    // behoben zu sein: das Kalender-Segment laeuft in `uk` bei 375px 4px ueber
    // und stand bei `scrollLeft` 2 (die Tablist scrollt ihr aktives Element in
    // den Blick). Damit war `pos > eps` falsch (2 > 2) UND `pos < max - eps`
    // falsch (2 < 2) - die Leiste galt gleichzeitig als „am Anfang" und „am
    // Ende" und trug keinen einzigen Fade, obwohl links wie rechts je 2px
    // verborgen waren. Bei jedem Ueberlauf bis 2*eps passiert das; die
    // Korrektur von 8 auf 2 hat das Fenster nur verkleinert, nicht geschlossen.
    //
    // Sonde 20 verlangt genau diese Invariante: laeuft eine Kopf-Leiste ueber,
    // traegt sie mindestens einen Fade.
    if (max <= eps) {
      el.classList.remove('has-fade-start', 'has-fade-end');
      return;
    }
    el.classList.toggle('has-fade-start', pos > posEps);
    el.classList.toggle('has-fade-end', max - pos > posEps);
  };
  el.addEventListener('scroll', update, { passive: true });
  const ro = new ResizeObserver(update);
  ro.observe(el);
  const mo = new MutationObserver(update);
  mo.observe(el, { childList: true, subtree: true });
  update();
  return { update, destroy };
}
