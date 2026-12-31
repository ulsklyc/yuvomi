/**
 * Event colours: the most specific source wins (own colour, first assignee, calendar).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { EVENT_FALLBACK_COLOR, resolveEventColor } from '/shared/event-color.ts';
import { safeHexColor } from '/utils/color.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import type { CalendarEvent } from './state.ts';

// --------------------------------------------------------
// Farbberechnung: die spezifischste Angabe gewinnt
// Hierarchie: eigene Terminfarbe → erster Assignee → Kalenderfarbe → Grau
// --------------------------------------------------------

/** Neutrale Fallback-Farbe wenn weder Assignee noch manuelle Farbe gesetzt. */
// Die Rangfolge selbst steht in utils/event-color.js, weil das Dashboard
// dieselbe Frage stellt und vor #891 eine eigene, kuerzere Antwort hatte.

/**
 * Gibt eine einzelne CSS-Füllfarbe zurück (nie ein Gradient).
 * Eine Farbachse: 1. eigene Terminfarbe, 2. erster Assignee, 3. Kalenderfarbe, 4. Grau.
 * Mehrere Zugewiesene werden über den Avatar-Stack kommuniziert, nicht über eine
 * diagonal geteilte Füllung - die wirkte wie ein Render-Artefakt und blieb bei der
 * zweiten Farbe ungeprüft im Kontrast.
 */
export function resolveEventBackground(ev: CalendarEvent) {
  return resolveEventColor(ev);
}

/**
 * Inline-Style für eine getönte Event-Fläche (Monat/Woche/Tag/Ganztägig).
 * Setzt nur `--ev-color`; Tönung, lesbare Tinte und Kante leitet calendar.css per
 * color-mix ab (theme-korrekt in Light & Dark, WCAG-AA für die gesamte Palette).
 * Ersetzt die frühere vollgesättigte Füllung + getContrastColor-Textfarbe.
 */
export function eventSurfaceStyle(ev: CalendarEvent) {
  return `--ev-color:${esc(resolveEventColor(ev))};`;
}

/**
 * Rendert den Avatar-Stack der Zugewiesenen für einen Termin-Chip in den
 * Gitter-Ansichten (Monat/Woche/Tag). Die Chip-Farbe trägt bereits den ersten
 * Assignee; der Stack liefert die Identität (Foto/Initialen), die Farbe allein
 * nicht kommunizieren kann. Leerstring, wenn niemand zugewiesen ist.
 */
export function chipAssigneeStack(ev: CalendarEvent, { size, maxVisible }: { size: number; maxVisible: number }) {
  const users = ev.assigned_users ?? [];
  if (!users.length) return '';
  return `<span class="cal-chip__assigned">${renderAvatarStack(users, { size, maxVisible })}</span>`;
}

function parseAssigneeId(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Deduplicated assignees with `ev.assigned_to` moved to the front when present. */
function orderedAssignees(ev: CalendarEvent) {
  const seen = new Set<number>();
  const users = (ev.assigned_users ?? []).filter((u) => {
    if (!u) return false;
    const id = parseAssigneeId(u.id);
    if (id !== null) {
      if (seen.has(id)) return false;
      seen.add(id);
    }
    return true;
  });
  const primaryId = parseAssigneeId(ev.assigned_to);
  if (users.length <= 1 || primaryId === null) return users;
  const primaryIdx = users.findIndex((u) => parseAssigneeId(u.id) === primaryId);
  return primaryIdx > 0
    ? [users[primaryIdx], ...users.slice(0, primaryIdx), ...users.slice(primaryIdx + 1)]
    : users;
}

/**
 * Textalternative der Zuweisung, z. B. „Zugewiesen an: Linda, Marco". Trägt die
 * „Wer"-Information, die der Avatar-Stack nur visuell kommuniziert, in title-/
 * aria-label-Attribute - damit Screenreader sie im Gitter mitbekommen.
 * Reihenfolge wie bei `chipPersonMarks()` (Hauptperson zuerst).
 * Leerstring, wenn niemand zugewiesen ist.
 */
export function chipAssigneeLabel(ev: CalendarEvent) {
  const names = orderedAssignees(ev)
    .map((u) => (typeof u.display_name === 'string' ? u.display_name.trim() : ''))
    .filter(Boolean);
  return names.length ? `${t('calendar.assignedLabel')}: ${names.join(', ')}` : '';
}

/** Escapte ` · Zugewiesen an: …`-Ergänzung zum Anhängen an ein title-Attribut. */
export function chipAssigneeTitleSuffix(ev: CalendarEvent) {
  const label = chipAssigneeLabel(ev);
  return label ? ` · ${esc(label)}` : '';
}

export function chipPersonMarks(ev: CalendarEvent): string {
  const ordered = orderedAssignees(ev);
  if (!ordered.length) return '';
  const segments = ordered
    .map((u) => `<span class="cal-person-marks__seg" style="--mark-color:${safeHexColor(u.color, EVENT_FALLBACK_COLOR)}"></span>`)
    .join('');
  return `<span class="cal-person-marks" aria-hidden="true">${segments}</span>`;
}
