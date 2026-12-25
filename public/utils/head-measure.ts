/**
 * Measuring a page header: which boxes form a line, how high the lead zone above the last line
 * is, and how much room the bar line leaves. Reads only; collapsing-header.ts writes.
 */

/** Unter dieser Breite bliebe vom angedockten Titel nur die Ellipse. */
export const DOCK_TITLE_MIN_WIDTH = 88;

export type HeadLine = { top: number; bottom: number; els: Element[] };

/** @param dockTitle - der angedockte Titel, von der Messung ausgenommen */
export function measureLines(toolbar: HTMLElement, dockTitle: Element | null): {
  height: number; lines: HeadLine[]; lead: number; firstEl: Element | null;
} {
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
      && ((c as HTMLElement).offsetParent !== null || c.getClientRects().length)
      && c.getBoundingClientRect().height > 0,
  );
  const tb = toolbar.getBoundingClientRect();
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
  const lines: HeadLine[] = [];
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
  const lead = lines.length > 1 ? Math.max(0, Math.round(lastTop - padTop)) : 0;
  return { height: tb.height, lines, lead, firstEl };
}

/**
 * Der Platz in der letzten Zeile. Gemessen NACH dem Schreiben von Lead-Zone und
 * Klassen: die Innenabstaende des Kopfes haengen an ihnen.
 */
export function measureBar(toolbar: HTMLElement, lines: HeadLine[]): {
  lastLine: HeadLine | null; innerWidth: number; usedWidth: number; roomForDockTitle: boolean;
} {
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
  return { lastLine, innerWidth, usedWidth, roomForDockTitle };
}
