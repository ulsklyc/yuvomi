/**
 * Load-error and empty states every area draws.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { foreign } from '/utils/lit-draw.ts';
import { renderSkeletonList, renderSkeletonChart } from '/utils/skeleton.ts';
import { emptyStateHTML, mountLoadError } from '/utils/empty-state.ts';
import { PANELS } from './panels.ts';
import { healthState } from './state.ts';
import type { AreaState } from './types.ts';

/**
 * The signed-in account's id. An area loader captures it before its own
 * requests and compares again once they resolve: signing out and a different
 * account signing in on the same device does not reload the page, and an
 * answer that arrives after that change must never land in the next
 * account's area (#3552) - the status lines already guard the same race with
 * `healthState._statusGen`.
 */
export const signedInHealthUserId = () => healthState.healthUser?.id;

/**
 * Ladefehler eines Gesundheits-Bereichs.
 *
 * Die sechs Bereiche (Werte, Medikamente, Labor, Aktivitaet, Uebersicht,
 * Zyklus) trugen denselben Block sechsmal als Kopie - und alle sechs waren
 * dieselbe halbe Sache: ein `.empty-state` ohne `role="alert"`, also fuer einen
 * Screenreader stumm, und ohne die technische Zeile, obwohl der gefangene
 * Fehler danebenstand. Sechs Kopien heisst auch: eine Korrektur haette sechsmal
 * gemacht werden muessen.
 *
 * Die Textschluessel folgen dem Bereichsnamen (`health.<area>.loadError`,
 * `.loadErrorDesc`, `.retry`); das war schon vorher so und traegt den Helfer.
 *
 * @param {{root: HTMLElement, error: unknown}} area   Bereichs-State.
 * @param {string}   name    Schluessel-Praefix, z. B. 'vitals'.
 * @param {Function} onRetry Der Mount des Bereichs.
 */
export function mountAreaLoadError(area: AreaState, name: string, onRetry: () => void) {
  mountLoadError(area.root!, {
    title: t(`health.${name}.loadError`),
    description: t(`health.${name}.loadErrorDesc`),
    error: area.error,
    retryLabel: t(`health.${name}.retry`),
    onRetry,
  });
}

/*
 * EIN LEERZUSTAND JE EBENE (R22, D12; Critique a5 P2). Die Gesundheit sprach
 * vier Dialekte fuer "hier ist noch nichts": Glyphe mit Titel und Satz
 * (Vorsorge), eine graue Fussnote (Medikamente), eine Zeile mit Knopf neben
 * dem FAB (Vitalwerte) und einen nackten Satz (Labor, "Wähle einen Befund"
 * ohne Befund). Jetzt zwei Bauformen, je Ebene eine:
 *
 *   BEREICH (nichts im ganzen Bereich): `areaEmptyHtml` - Glyphe des
 *     Bereichs, Titel, Satz und die Anlege-Aktion, die geteilte
 *     `.empty-state`-Komposition (utils/empty-state.js).
 *   KARTE (ein Abschnitt in einem Bereich mit Inhalt): `cardEmptyRowHtml` -
 *     die ruhige Zeile mit dem Satz und, wo es etwas zu erfassen gibt, der
 *     Erfassen-Aktion (seit R21 D6 der Vitalwerte-Karte der Uebersicht; seit
 *     DW p7 geteilt in utils/empty-state.js, `.card-empty-row` - die Kacheln
 *     der Uebersicht sprechen dieselbe Zeile).
 *
 * Die Aktion ist ein Knopf mit `data-action`; der Bereich verdrahtet ihn nach
 * dem Einhaengen. emptyStateHTML (utils/empty-state.js) ist eine Zeichenkette,
 * die auch andere Seiten nutzen: hier einmal per foreign() eingebunden, nicht
 * an jedem Aufrufer.
 */
export function areaEmptyHtml(route: string, { action = null, className = '' }: { action?: { label: string; id: string } | null; className?: string } = {}) {
  const panel = PANELS().find((p) => p.route === route)!;
  return foreign(emptyStateHTML({
    icon: panel.icon,
    title: t(panel.emptyTitleKey),
    description: t(panel.emptyDescKey),
    // Sekundaer: in jedem Bereich mit Leerzustand steht der FAB (mobil) bzw.
    // die Kopf-Pille (Desktop) mit demselben Verb - zwei violette Knoepfe
    // fuer eine Frage waren der Befund von D5 (2026-10-16).
    action: action ? { label: action.label, icon: 'plus', tone: 'secondary', attrs: { 'data-action': action.id } } : undefined,
    className: ['health-area-empty', className].filter(Boolean).join(' '),
  }));
}

/**
 * DER LADEZUSTAND EINES BEREICHS IST EIN SKELETT, KEIN WORT (R18). Sieben der
 * acht Bereiche luden mit "Lade..." in Sekundaerschrift, der Zyklus mit seiner
 * Silhouette (cycleSkeletonMarkup). Die Form folgt dem, was kommt: `chart`
 * fuer Bereiche, die mit Kennzahlen und Kurven oeffnen, `list` fuer
 * Zeilenlisten. Der Text bleibt fuer Screenreader (`role="status"`), das
 * Skelett selbst ist `aria-hidden` (utils/skeleton.js).
 *
 * @param {string} area - Bereichsname der Klasse (`health-<area>__loading`)
 * @param {'list'|'chart'} shape
 */
export function areaLoadingMarkup(area: string, shape: 'list' | 'chart') {
  const skeleton = shape === 'chart' ? renderSkeletonChart({ charts: 2 }) : renderSkeletonList({ rows: 3, lines: 2 });
  return html`<div class="health-${area}__loading" role="status">
    <span class="sr-only">${t('common.loading')}</span>
    ${foreign(skeleton)}
  </div>`;
}
