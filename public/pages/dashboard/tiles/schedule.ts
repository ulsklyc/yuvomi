import { getNumberFormat, t } from '/i18n.js';
import { AVATAR_FALLBACK_COLOR, getReadableTextColor } from '/utils/color.js';
import { esc } from '/utils/html.js';
import { initials } from '/utils/initials.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { fillRowAttr, fillRows, listRowCap, tileSpanAttrs } from '../tile-grid.ts';
import { emptyRouteAction, widgetEmptyHtml, widgetHeader, widgetRows } from '../tile-parts.ts';
import type { Member } from './family.ts';

/** Eine Naehrwert-Zahl auf der Kachel: hoechstens eine Nachkommastelle. */
export function fmtDashNum(value: unknown) {
  return getNumberFormat({ maximumFractionDigits: 1 }).format(Number(value) || 0);
}

// --------------------------------------------------------
// Schedule-Widget (wer heute im Dienst oder frei ist)
// --------------------------------------------------------

interface ShiftType {
  color?: string | null;
  icon?: string | null;
  short_code?: string | null;
  name?: string | null;
}

interface ScheduleEntry {
  user_id: number;
  shift_type?: ShiftType | null;
  source?: string;
}

export interface ScheduleData {
  entries?: ScheduleEntry[];
  hasTypes?: boolean;
  people?: Member[] | null;
}

/**
 * schedule: { entries, hasTypes } (haushaltsweit, kein Owner-Filter noetig -
 * das Modul liest schon fuer den ganzen Haushalt) | null (Ladefehler,
 * rendert die geteilte Fehlerkachel ueber den bestehenden try/catch in
 * renderDashboardLayout, siehe renderWasteWidget) | undefined (Kachel
 * versteckt, kein Request gelaufen).
 *
 * `entries`, nicht `users`: `resolveEntries()` (services/schedule.js) liefert
 * fuer ein Mitglied ohne jedes Muster und ohne Ausnahme heute gar keinen
 * Eintrag - genau die Regel, nach der auch die Schedule-Seite ihre eigene
 * „Heute"-Karte fuellt (renderToday() in schedule.js). Alle Mitglieder
 * aufzulisten wuerde hier etwas zeigen, das die Seite selbst nicht zeigt.
 */
export function renderScheduleWidget(schedule: ScheduleData | null | undefined, users: Member[], size: string) {
  // M-6b: ein Ladefehler ist kein leerer Tag - ohne diesen Wurf faellt `null`
  // (Fehler) auf denselben Zweig wie `hasTypes === false` (echtes Onboarding)
  // und zeigt die "Schicht-Typ anlegen"-CTA statt der Fehlerkachel, und bleibt
  // wegen der `data.schedule !== undefined`-Merkung in ensureScheduleSlice
  // auch nie neu versucht. Wie renderWasteWidget: der Wurf laesst
  // renderDashboardLayout die geteilte Fehlerkachel (renderWidgetError) mit
  // ihrem Retry rendern.
  if (schedule === null) throw new Error('schedule widget slice failed to load');
  const entries = schedule?.entries ?? [];
  const hasTypes = Boolean(schedule?.hasTypes);
  // Kein "+N weitere": die Kachel nennt die Zahl der Schichten im Kopf.
  const cap = listRowCap(size);
  const fill = hasTypes ? fillRows(entries.length, cap) : 0;
  const span = tileSpanAttrs((s: string, k = 0) => ({ items: hasTypes ? entries.length : 0, cap: listRowCap(s) + k, more: false }), size, fill);

  if (!hasTypes) {
    return `<div class="widget widget--schedule"${span}>
      ${widgetHeader('schedule', t('nav.schedule'), null, '/schedule')}
      ${widgetEmptyHtml(t('dashboard.scheduleEmpty'), emptyRouteAction('/schedule', t('common.add')), 'schedule')}
    </div>`;
  }

  if (!entries.length) {
    return `<div class="widget widget--schedule"${span}>
      ${widgetHeader('schedule', t('nav.schedule'), null, '/schedule/patterns')}
      ${widgetEmptyHtml(t('schedule.empty'))}
    </div>`;
  }

  // Der Header zaehlt ueber ALLE Eintraege (die ehrliche Zahl), das Raster
  // darunter nur so viele Zeilen, wie die Kachelgroesse traegt - wie jede
  // andere Listenkachel (`listRowCap`, PR #930 review). Ohne den Deckel waere
  // 1x2 nur der Punkt, an dem der Ueberlauf von fuenf Mitgliedern auf sechs
  // verschoben wird, nicht behoben - genau der Fehler, den #928 bei den
  // Notizen schon hatte (renderPinnedNotes ist das Vorbild hier).
  //
  // Zaehlt PERSONEN, nicht Schicht-Eintraege: eine Person mit einer regulaeren
  // Schicht UND einem Extra (Bereitschaft daneben, server/routes/schedule-extras.js)
  // hat zwei Eintraege am selben Tag, aber die Ueberschrift beantwortet "wie
  // viele arbeiten heute", nicht "wie viele Schicht-Zeilen gibt es".
  const onShift = new Set(entries.filter((entry) => entry.shift_type).map((entry) => Number(entry.user_id))).size;
  // Der Deckel allein reicht nicht: `entries` kommt in `users ORDER BY id`,
  // nicht "im Dienst zuerst" - ohne Sortierung koennte der Header "2" zaehlen,
  // waehrend die abgeschnittenen Zeilen zufaellig beide "Freier Tag" zeigen
  // (Review #930: sechs Mitglieder, die zwei im Dienst mit den hoechsten ids).
  // Im-Dienst-Eintraege zuerst, stabil sortiert, dann erst der Deckel.
  const sorted = [...entries].sort((a, b) => (a.shift_type ? 0 : 1) - (b.shift_type ? 0 : 1));
  // Namen aus dem Verzeichnis des Ausschnitts (loadScheduleSlice): auch ein
  // bestehender Plan von Hauspersonal traegt so einen Namen. Ohne Verzeichnis
  // bleibt es bei data.users.
  const directory = schedule?.people?.length ? schedule.people : users;
  const rows = sorted.slice(0, cap + fill).map((entry, index) => {
    const user = directory.find((item) => Number(item.id) === Number(entry.user_id));
    const type = entry.shift_type;
    const accent = user?.avatar_color || AVATAR_FALLBACK_COLOR;
    const avatarInner = user?.avatar_data
      ? `<img src="${esc(user.avatar_data)}" alt="" loading="lazy">`
      : esc(initials(user?.display_name ?? ''));
    const shiftLabel = type
      ? esc(shiftTypeLabel(type))
      : esc(t('schedule.freeDay'));
    const swatchColor = type ? type.color : 'var(--color-border)';
    // Eigene Punkt-Klasse statt `.schedule-swatch` (schedule.css): router.js
    // laedt pro Route nur das CSS des eigenen Moduls nach - auf `/` liegt
    // dashboard.css, schedule.css nie. Ein geteilter Klassenname waere eine
    // unsichtbare Abhaengigkeit zwischen zwei Stylesheets, die nie gemeinsam
    // laufen wuerden.
    const icon = type?.icon ? `<i data-lucide="${esc(type.icon)}" class="schedule-widget-row__icon" aria-hidden="true"></i>` : '';
    const badge = entry.source === 'extra' ? `<i data-lucide="layers" class="schedule-widget-row__extra-badge" aria-label="${esc(t('schedule.extraBadgeLabel'))}"></i>` : '';
    return `
      <div class="list-row schedule-widget-row" data-route="/schedule/patterns" role="button" tabindex="0"${fillRowAttr(index, cap)}>
        <span class="list-row__lead schedule-widget-row__avatar" style="background:${esc(accent)};color:${getReadableTextColor(accent)}">${avatarInner}</span>
        <span class="list-row__main">
          <span class="list-row__name schedule-widget-row__name">${esc(user?.display_name ?? '')}</span>
          <span class="list-row__meta schedule-widget-row__shift"><span class="schedule-widget-row__dot" style="--schedule-color:${esc(swatchColor)}"></span>${icon}${shiftLabel}${badge}</span>
        </span>
      </div>`;
  }).join('');

  return `<div class="widget widget--schedule"${span}>
    ${widgetHeader('schedule', t('nav.schedule'), onShift, '/schedule/patterns')}
    <div class="widget__body widget__body--rows">${widgetRows(rows, { className: 'schedule-widget' })}</div>
  </div>`;
}
