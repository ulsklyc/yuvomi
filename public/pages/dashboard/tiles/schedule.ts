import { html, nothing } from 'lit-html';
import { getNumberFormat, t } from '/i18n.js';
import { AVATAR_FALLBACK_COLOR, getReadableTextColor } from '/utils/color.ts';
import { initials } from '/utils/initials.ts';
import { nowFields } from '/shared/timezone.ts';
import { continuesInto, dayRows, longSpanText, personNow, personNowText } from '/utils/schedule-today.ts';
import type { ScheduleEntry } from '/utils/schedule-types.ts';
import { changeWords, isCancelled, isPlanEntry, lessonRoom, planBlockName, isPlanBlock } from '/utils/schedule-plan.ts';
import { fillRows, listRowCap, tileSpan } from '../tile-grid.ts';
import { emptyRouteAction, widgetEmpty, widgetHeader, widgetRows } from '../tile-parts.ts';
import { lazyImage } from '../markup.ts';
import type { Member } from './family.ts';

/** Eine Naehrwert-Zahl auf der Kachel: hoechstens eine Nachkommastelle. */
export function fmtDashNum(value: unknown) {
  return getNumberFormat({ maximumFractionDigits: 1 }).format(Number(value) || 0);
}

// --------------------------------------------------------
// Schedule-Widget (wer heute im Dienst oder frei ist)
// --------------------------------------------------------

/** A day on which an override keeps a plan's entries away (`hidden_days` of /schedule/entries). */
export interface HiddenDay { user_id: number; plan_id: number; date_key: string; category?: string; kind?: string }

export interface ScheduleData {
  entries?: ScheduleEntry[];
  /** Yesterday's entries: a night shift or 24-hour duty still runs today. */
  previous?: ScheduleEntry[];
  /** Today's plans that an override replaces: sick, vacation. */
  hidden?: HiddenDay[];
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
export function renderScheduleWidget(schedule: ScheduleData | null | undefined, users: Member[], size: string, clock = nowFields()) {
  // M-6b: ein Ladefehler ist kein leerer Tag - ohne diesen Wurf faellt `null`
  // (Fehler) auf denselben Zweig wie `hasTypes === false` (echtes Onboarding)
  // und zeigt die "Schicht-Typ anlegen"-CTA statt der Fehlerkachel, und bleibt
  // wegen der `data.schedule !== undefined`-Merkung in ensureScheduleSlice
  // auch nie neu versucht. Wie renderWasteWidget: der Wurf laesst
  // renderDashboardLayout die geteilte Fehlerkachel (renderWidgetError) mit
  // ihrem Retry rendern.
  if (schedule === null) throw new Error('schedule widget slice failed to load');
  const all = schedule?.entries ?? [];
  const entries = all.filter((entry) => !isCancelled(entry));
  const hasTypes = Boolean(schedule?.hasTypes);
  // EINE ZEILE JE PERSON: was jetzt laeuft und was danach kommt. Zur Person zaehlt, wer heute einen Eintrag hat ODER dessen
  // Nachtschicht/24-h-Dienst von gestern noch laeuft (`continuesInto`, dieselbe Regel wie Haushalt "Heute"): sonst fehlte, wer um 03:00
  // mitten in seiner Nacht steht und heute nichts mehr hat.
  const nowMinutes = clock.hour * 60 + clock.minute;
  const previous = (schedule?.previous ?? []).filter((entry) => !isCancelled(entry));
  // Somebody whose day is cancelled altogether stays on the tile, which says so.
  const ids = [...new Set([...all, ...continuesInto(previous)].map((entry) => Number(entry.user_id)))];
  const rank: Record<string, number> = { now: 0, allday: 0, next: 1 };
  const people = ids.map((userId) => {
    const rows = dayRows(entries.filter((entry) => Number(entry.user_id) === userId), previous.filter((entry) => Number(entry.user_id) === userId), { nowMinutes });
    return { userId, rows, rank: rank[personNow(rows).kind] ?? 2 };
  })
    // Vor dem Deckel: wer JETZT arbeitet zuerst, dann wer heute noch dran kommt, dann fertig oder frei - je Gruppe in Haushaltsreihenfolge (stabil).
    .sort((a, b) => a.rank - b.rank);
  const personCount = people.length;
  // Kein "+N weitere": die Kachel nennt die Zahl der Schichten im Kopf.
  const cap = listRowCap(size);
  const fill = hasTypes ? fillRows(personCount, cap) : 0;
  const span = tileSpan((s: string, k = 0) => ({ items: hasTypes ? personCount : 0, cap: listRowCap(s) + k, more: false }), size, fill);

  if (!hasTypes) {
    return html`<div class="widget widget--schedule" ${span}>
      ${widgetHeader('schedule', t('nav.schedule'), null, '/schedule')}
      ${widgetEmpty(t('dashboard.scheduleEmpty'), emptyRouteAction('/schedule', t('common.add')), 'schedule')}
    </div>`;
  }

  if (!personCount) {
    return html`<div class="widget widget--schedule" ${span}>
      ${widgetHeader('schedule', t('nav.schedule'), null, '/schedule/day?visit=1')}
      ${widgetEmpty(t('schedule.empty'))}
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
  const onShift = people.filter((person) => person.rows.length).length;
  const changesOf = (userId: number) => {
    const own = all.filter((entry) => Number(entry.user_id) === userId);
    const names = (list: ScheduleEntry[]) => list.map((entry) => entry.shift_type?.name ?? '').join(', ');
    const cancelled = own.filter(isCancelled);
    const changed = own.filter((entry) => !isCancelled(entry) && changeWords(entry).length);
    return {
      cancelled: cancelled.length ? html`<s>${names(cancelled)}</s> ${t('schedule.plans.cancelled')}` : null,
      changed: changed.map((entry) => `${entry.shift_type?.name ?? ''}: ${[...changeWords(entry), lessonRoom(entry)].filter(Boolean).join(', ')}`).join(' \u00b7 '),
    };
  };
  // Namen aus dem Verzeichnis des Ausschnitts (loadScheduleSlice): auch ein
  // bestehender Plan von Hauspersonal traegt so einen Namen. Ohne Verzeichnis
  // bleibt es bei data.users.
  const directory = schedule?.people?.length ? schedule.people : users;
  const rows = people.slice(0, cap + fill).map(({ userId, rows: personRows }, index) => {
    const user = directory.find((item) => Number(item.id) === userId);
    const text = personNowText(personRows);
    const current = personRows.find((row) => (text.kind === 'now' || text.kind === 'allday'
      ? row.state === 'now' || row.state === 'allday'
      : row.state === 'next'))?.entry ?? null;
    const type = current?.shift_type ?? null;
    const accent = user?.avatar_color || AVATAR_FALLBACK_COLOR;
    const avatarInner = user?.avatar_data
      ? lazyImage(user.avatar_data)
      : initials(user?.display_name ?? '');
    const swatchColor = type ? type.color : 'var(--color-border)';
    // Eigene Punkt-Klasse statt `.schedule-swatch` (schedule.css): shell/router/page-style.ts
    // laedt pro Route nur das CSS des eigenen Moduls nach - auf `/` liegt
    // dashboard.css, schedule.css nie. Ein geteilter Klassenname waere eine
    // unsichtbare Abhaengigkeit zwischen zwei Stylesheets, die nie gemeinsam
    // laufen wuerden.
    const icon = type?.icon ? html`<i data-lucide="${type.icon}" class="schedule-widget-row__icon" aria-hidden="true"></i>` : nothing;
    const badge = current?.source === 'extra' ? html`<i data-lucide="layers" class="schedule-widget-row__extra-badge" aria-label="${t('schedule.extraBadgeLabel')}"></i>` : nothing;
    const detail = [text.title, text.meta].filter(Boolean).join(' \u00b7 ');
    // Zeile 1: "Jetzt Frueh · 3B bis 14:00" | "ab 10:00 Spaet" | "Fuer heute fertig" | "Freier Tag"; Zeile 2: Spanne und Zahl (+ danach).
    const changes = changesOf(userId);
    const line1 = !personRows.length && changes.cancelled ? t('schedule.lesson.allCancelled') : text.kind === 'free' ? t('schedule.freeDay')
      : text.kind === 'done' ? text.lead
        : html`${text.lead ? html`<b>${text.lead}</b> ` : nothing}${detail}${text.trail ? html` <span class="schedule-widget-row__muted">${text.trail}</span>` : nothing}`;
    // On the wide stage a row is two lines high: what changed stands beside the name there, not as further lines.
    const aside = changes.cancelled || changes.changed
      ? html`<span class="schedule-widget-row__aside">${changes.cancelled ?? nothing}${changes.cancelled && changes.changed ? ' \u00b7 ' : ''}${changes.changed}</span>` : nothing;
    const ownEntries = personRows.filter((row) => !row.cont).map((row) => row.entry);
    const longSpan = longSpanText(ownEntries);
    // A day of lessons of one plan is named ("Schule"), not counted.
    const dayOfPlan = ownEntries.length && ownEntries.every((entry) => isPlanEntry(entry) && entry.plan_id === ownEntries[0].plan_id) && isPlanBlock(ownEntries);
    const spanLine = personRows.length > 1
      ? [dayOfPlan ? planBlockName(ownEntries[0]) : t('calendar.monthDayEntries', { count: personRows.length }), longSpan].filter(Boolean).join(' \u00b7 ')
      : (personRows.length === 1 && !personRows[0].cont ? longSpan : '');
    const line2 = [spanLine, text.kind === 'now' ? text.then : ''].filter(Boolean).join(' \u00b7 ');
    return html`
      <div class="list-row schedule-widget-row" data-route="/schedule/day?visit=1" role="button" tabindex="0" ?data-fill-row=${index >= cap}>
        <span class="list-row__lead schedule-widget-row__avatar" style="background:${accent};color:${getReadableTextColor(accent)}">${avatarInner}</span>
        <span class="list-row__main">
          <span class="list-row__name schedule-widget-row__name">${user?.display_name ?? ''}${aside}</span>
          <span class="list-row__meta schedule-widget-row__shift"><span class="schedule-widget-row__dot" style="--schedule-color:${swatchColor}"></span>${icon}${line1}${badge}</span>
          ${line2 ? html`<span class="list-row__meta schedule-widget-row__sub">${line2}</span>` : nothing}
          ${changes.cancelled ? html`<span class="list-row__meta schedule-widget-row__sub schedule-widget-row__change">${changes.cancelled}</span>` : nothing}
          ${changes.changed ? html`<span class="list-row__meta schedule-widget-row__sub schedule-widget-row__change">${changes.changed}</span>` : nothing}
        </span>
      </div>`;
  });

  return html`<div class="widget widget--schedule" ${span}>
    ${widgetHeader('schedule', t('nav.schedule'), onShift, '/schedule/day?visit=1')}
    <div class="widget__body widget__body--rows">${widgetRows(rows, { className: 'schedule-widget' })}</div>
  </div>`;
}
