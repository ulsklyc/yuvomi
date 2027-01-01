import { formatTime, t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { safeUrl } from '/utils/safe-url.ts';
import { zonedTimeKey, zonedDateKey } from '/shared/timezone.ts';
import { moduleIconHTML } from '/nav-icons.ts';
import { foreign } from '../markup.ts';
import type { Markup } from '../markup.ts';
import { overviewState } from '../state.ts';
import type { OverviewData, OverviewMember } from '../state.ts';
import { onPhoneStage } from '../tile-grid.ts';
import { buildTodayCockpitModel, renderTodayOverdueGroup, todayDomainSpeaks, todayMoreOpen, todayMoreRoute, todayOverdueOpen } from './cockpit-model.ts';
import type { WidgetEntry } from './cockpit-model.ts';
import { renderTodayRow, renderTodayStateRow, replaceProgramSheet } from './program.ts';
import type { TodayRow } from './program.ts';
import { PROGRAM_COMPACT_CAP, PROGRAM_STRIP_CAP, TODAY_COMPACT_WIDTH, buildTodayTimeline, clockMinute, relativeWhen, renderTodayMiniTimeline, renderTodayPeek, renderTodayTimeline, todayPeekTarget, todaySummary, todayTimelineOpen } from './timeline.ts';

let todayLastWidth: number | null = null;

function todayStage() {
  if (onPhoneStage()) return 'phone';
  const doc = globalThis.document;
  const sheet = doc?.querySelector?.('.today-cockpit');
  const content = doc?.querySelector?.('.app-content');
  const width = sheet?.clientWidth || (content?.clientWidth ? content.clientWidth - 2 * PAGE_PAD_ESTIMATE : 0) || todayLastWidth;
  if (width) todayLastWidth = width;
  return width && width < TODAY_COMPACT_WIDTH ? 'compact' : 'wide';
}

/* Das Seitenpolster des Inhaltsbereichs, nur fuer die erste Schaetzung, bevor
 * es das Blatt gibt; danach misst todayStage das Blatt selbst. */
const PAGE_PAD_ESTIMATE = 32;

/**
 * Wann ein Termin oder eine Mahlzeit dran ist, relativ zu jetzt: „in 25 Min"
 * im Ton des Moduls (unter einer Stunde), spaeter „15:00 · in 2 Std." (relativeWhen). Ueber
 * Intl.RelativeTimeFormat, damit jede Sprache ihre eigene Kurzform hat.
 * Aufgaben behalten ihr „bis 18:00" - eine Frist ist kein Beginn.
 */
function withRelativeWhen(row: TodayRow, now: Date): TodayRow {
  if (!row || !['event', 'meal'].includes(row.kind)) return row;
  const time = String(row.sortKey ?? '');
  if (!/^\d{2}:\d{2}$/.test(time) || time <= '00:02') return row;
  const when = relativeWhen(clockMinute(time), now, formatTime(time));
  return when ? { ...row, timeLabel: when.label, soon: when.soon } : row;
}

/**
 * DAS NAECHSTE ZUERST (Entwurf: „naechster Termin/Mahlzeit, Ueberfaelliges,
 * Einkauf zuletzt"). Der Deckel haelt Offenes vorn (composeTodaySheet), und so
 * rutschte das Abendessen um 18:30 hinter „+N weitere". Hier rueckt der
 * frueheste kommende Termin oder die Mahlzeit an die erste Stelle - steht er
 * hinter dem Deckel, tauscht er mit der letzten sichtbaren Zeile. Die Zahl
 * hinter „+N weitere" bleibt dieselbe; ihr Ziel rechnet neu.
 */
function nextFirst(model: ReturnType<typeof buildTodayCockpitModel>, now: Date) {
  // In zwei Teilen (D6) steht die Leiste schon chronologisch vorn, und der
  // Deckel haelt ihr Naechstes (composeTodaySheet, anchor) - ein Vorziehen
  // stellte es vor das Ganztaegige und das Laufende.
  if (model.lead) return model;
  const nowKey = zonedTimeKey(now);
  const upcoming = (row: TodayRow) => ['event', 'meal'].includes(row?.kind)
    && /^\d{2}:\d{2}$/.test(String(row.sortKey)) && row.sortKey > '00:02' && row.sortKey > nowKey;
  const soonest = (list: TodayRow[]) => list.reduce((best, row, index) => (upcoming(row) && (best < 0 || row.sortKey < list[best].sortKey) ? index : best), -1);
  const visible = soonest(model.rows);
  const hiddenIndex = soonest(model.hiddenRows);
  if (hiddenIndex >= 0 && model.rows.length && model.rows.at(-1)!.kind !== 'overdue' && (visible < 0 || model.hiddenRows[hiddenIndex].sortKey < model.rows[visible].sortKey)) {
    const promoted = model.hiddenRows[hiddenIndex];
    const demoted = model.rows.at(-1)!;
    const hiddenRows = [demoted, ...model.hiddenRows.filter((_, i) => i !== hiddenIndex)];
    return {
      ...model,
      rows: [promoted, ...model.rows.slice(0, -1)],
      hiddenRows,
      moreRoute: todayMoreRoute(hiddenRows, zonedDateKey(now)),
    };
  }
  if (visible <= 0) return model;
  return { ...model, rows: [model.rows[visible], ...model.rows.slice(0, visible), ...model.rows.slice(visible + 1)] };
}

export function renderTodayCockpit(data: OverviewData | null | undefined, cfg: WidgetEntry[] = [], editing = false, { now = new Date(), moreOpen = todayMoreOpen, overdueOpen = todayOverdueOpen, timelineOpen = todayTimelineOpen, cap, stage = todayStage(), viewer = overviewState.viewer }: { now?: Date; moreOpen?: boolean; overdueOpen?: boolean; timelineOpen?: string | null; cap?: number; stage?: string; viewer?: OverviewMember | null } = {}) {
  const phone = stage === 'phone';
  const wide = stage === 'wide';
  // Die Leiste nur, wenn der Kalender im Blatt spricht: neben einer sichtbaren
  // Termin-Kachel waere sie deren Echo. Unter der breiten Buehne ist sie die
  // stumme Kurzfassung (6px-Balken, kein Text); dort bleiben die Termine Zeilen.
  const timeline = todayDomainSpeaks(cfg, 'calendar')
    ? buildTodayTimeline(data, { now, viewer, includeMeals: todayDomainSpeaks(cfg, 'meals'), includeShifts: todayDomainSpeaks(cfg, 'schedule') })
    : null;
  // Breit nimmt die Leiste ihre Eintraege aus der Liste; darunter speist sie
  // die Zeilen (timelineSheetRows) - Bild und Text aus einem Modell.
  const timelineOptions = { timeline, timelineRows: !wide };
  const stageCap = cap ? { cap } : phone ? {} : { cap: wide ? PROGRAM_STRIP_CAP : PROGRAM_COMPACT_CAP };
  let model = buildTodayCockpitModel(data, cfg, { now, ...timelineOptions, ...stageCap });
  // Breit ist der Einkauf eine der drei Zellen - die letzte.
  if (wide && !cap && model.shopping && model.rows.length >= PROGRAM_STRIP_CAP) {
    model = buildTodayCockpitModel(data, cfg, { now, ...timelineOptions, cap: PROGRAM_STRIP_CAP - 1 });
  }

  // „Heute frei" unter einer Leiste voller beendeter Termine widerspraeche ihr:
  // der Tag war nicht frei, er ist durch.
  const state = model.state && timeline && model.state.icon === 'sparkles'
    ? { ...model.state, title: t('dashboard.todayNothingElse') }
    : model.state;
  model = nextFirst(model, now);
  const rows = model.rows.map((row) => withRelativeWhen(row, now));
  const shopping = model.shopping ? { ...model.shopping, chevron: true } : null;

  const parts: Markup[] = [];
  // Die Kurzfassung steht vorn, ihr Knopf kennt aber erst unten das Ziel von
  // „+N weitere" (renderTodayPeek) - sie wird dort eingesetzt.
  const picture = timeline && !wide ? renderTodayMiniTimeline(timeline, now) : nothing;
  if (timeline && wide) parts.push(renderTodayTimeline(timeline, now, timelineOpen));

  const listRows: Markup[] = [];
  if (state) listRows.push(renderTodayStateRow(state));
  listRows.push(...rows.map((row) => (row.kind === 'overdue'
    ? renderTodayOverdueGroup(row, overdueOpen)
    : renderTodayRow(row))));
  const foldShopping = Boolean(shopping) && model.overflow > 0 && !model.moreRoute && !wide;
  // „AUSSERDEM HEUTE" AUCH UNTER DER BREITEN BUEHNE (D6): zwischen den
  // Eintraegen der Leiste und dem Rest, nur wenn beide Teile stehen - in der
  // Liste, vor der Einkaufszeile (wenn sie allein den Rest bildet) oder in den
  // aufgeklappten Zeilen, je nachdem, wo der Rest beginnt. Eine Ueberschrift,
  // damit der Screenreader die Gliederung hoert und anspringen kann.
  const lead = model.lead;
  const leadShown = lead?.shown ?? 0;
  const also = html`<h3 class="today-cockpit__also today-cockpit__also--row">${t('dashboard.todayAlsoTitle')}</h3>`;
  const alsoInRows = leadShown > 0 && rows.length > leadShown;
  const alsoBeforeShopping = !alsoInRows && leadShown > 0 && Boolean(shopping) && !foldShopping;
  if (alsoInRows) listRows.splice((state ? 1 : 0) + leadShown, 0, also);
  // Breit steht der Einkauf als letzte Zelle in der Leiste; darunter bleibt er
  // die Schlusszeile unter den Zeilen und klappt mit (R14).
  if (wide && shopping) listRows.push(renderTodayRow(shopping));
  if (listRows.length) {
    const cols = Math.min(PROGRAM_STRIP_CAP, Math.max(1, listRows.length));
    // „AUSSERDEM HEUTE" (Critique 2026-10-26, Befund 2): breit nennt die Leiste
    // das Naechste selbst, der Streifen traegt den Rest des Tages - und sagt es.
    if (wide && timeline && rows.length) parts.push(html`<p class="today-cockpit__also">${t('dashboard.todayAlsoTitle')}</p>`);
    parts.push(wide
      ? html`<div class="today-cockpit__rows today-cockpit__rows--next" style="--today-next-cols:${cols}">${listRows}</div>`
      : html`<div class="today-cockpit__rows">${listRows}</div>`);
  }
  if (!wide && shopping && !foldShopping) parts.push(html`${alsoBeforeShopping ? also : nothing}${renderTodayRow(shopping)}`);

  // DIE FUSSLEISTE: links die Coda, rechts „+N weitere" (Entwurf). Beide
  // zugleich gibt es nicht - neben verdeckten Zeilen waere „nichts mehr"
  // gelogen (codaAllowed).
  //
  // UNTER DER BREITEN BUEHNE IST „+N WEITERE" DIE LETZTE ZEILE (Critique
  // 2026-10-26, Lauf 2, D3): gemessen 390x844 trug ein 71-75px hohes Fussband
  // nur diesen einen Link. Jetzt steht er als schlanke Zeile im Raster der
  // Zeilen (44px, Text an der Titelkante); die Coda behaelt ihren Fuss. Breit
  // bleibt der Fuss, wie er ist: dort steht der Link rechts unter drei Zellen
  // nebeneinander, eine Zeile im Raster gibt es nicht.
  const moreRow = wide ? '' : ' today-cockpit__more--row';
  let more: TemplateResult | null = null;
  let moreRegion: TemplateResult | null = null;
  let peek: { route?: string | null; open?: boolean; target?: string } | null = null;
  if (model.overflow > 0 && model.moreRoute) {
    peek = { route: model.moreRoute };
    more = html`<a href=${safeUrl(model.moreRoute)} class="today-cockpit__more today-cockpit__more--link${moreRow}" data-route=${model.moreRoute}>
          <span>${t('dashboard.todayMore', { count: model.overflow })}</span><i data-lucide="chevron-right" class="icon-sm" aria-hidden="true"></i>
        </a>`;
  } else if (model.overflow > 0) {
    // Keine Ansicht zeigt alle verdeckten Zeilen (todayMoreRoute): sie stehen
    // hier, zugeklappt, und der Knopf darunter klappt sie auf. Auf dem Telefon
    // klappt die Einkaufszeile mit (R14).
    const hidden = (foldShopping ? [...model.hiddenRows, shopping] : model.hiddenRows).map((row) => withRelativeWhen(row as TodayRow, now));
    // Die verdeckten Zeilen der Leiste stehen vorn (composeTodaySheet); folgt
    // ihnen der Rest und hat ihn oben noch keine Ueberschrift eingeleitet,
    // beginnt er hier.
    const hiddenLead = lead ? lead.total - lead.shown : 0;
    const alsoInMore = Boolean(lead?.total) && !alsoInRows && !alsoBeforeShopping && hidden.length > hiddenLead;
    const hiddenRowsHtml = (list: TodayRow[]) => list.map((row, index) => html`${alsoInMore && index === hiddenLead ? also : nothing}${renderTodayRow(row)}`);
    const moreText = t('dashboard.todayMore', { count: hidden.length });
    const lessText = t('dashboard.todayLess');
    peek = { open: moreOpen, target: todayPeekTarget(hidden, now) };
    moreRegion = html`<div class="today-cockpit__rows today-cockpit__rows--more${wide ? ' today-cockpit__rows--next' : ''}" id="today-cockpit-more" style=${wide ? `--today-next-cols:${Math.min(PROGRAM_STRIP_CAP, hidden.length)}` : nothing} ?hidden=${!moreOpen}>${
      hiddenRowsHtml(hidden)}</div>`;
    more = html`<button type="button" class="today-cockpit__more today-cockpit__more--link${moreRow}" data-today-more
          aria-expanded=${moreOpen ? 'true' : 'false'} aria-controls="today-cockpit-more"
          data-more-label=${moreText} data-less-label=${lessText}>
          <span>${moreOpen ? lessText : moreText}</span><i data-lucide="chevron-down" class="icon-sm today-cockpit__more-icon" aria-hidden="true"></i>
        </button>`;
  }
  // Unter der breiten Buehne steht der Knopf unter den Zeilen, die er zeigt;
  // breit steht sein Fuss ueber ihnen, damit er beim Aufklappen unter dem
  // Zeiger bleibt (#2297).
  if (!wide && moreRegion) parts.push(moreRegion);
  if (!wide && more) parts.push(more);
  const footMore = wide ? more : null;
  if (model.coda || footMore) {
    parts.push(html`<div class="today-cockpit__foot">${model.coda ? html`<span class="today-cockpit__coda">${model.coda}</span>` : nothing}${footMore ?? nothing}</div>`);
  }
  if (wide && moreRegion) parts.push(moreRegion);
  if (picture !== nothing) parts.unshift(renderTodayPeek(picture, peek));

  // Deckt der Nutzer alle vier Domänen über Widgets ab, wäre das Cockpit leer —
  // dann entfällt der ganze Abschnitt statt einer leeren Kopfzeile. Im
  // Bearbeiten-Modus bleibt er stehen, auch ohne Inhalt: sonst wäre der
  // Schalter, mit dem man ihn abstellt, nur sichtbar solange er etwas zu sagen
  // hat (#740).
  if (!parts.length && !editing) return nothing;

  // Derselbe Ausblenden-Knopf wie an jeder Kachel, damit das Kopfband im
  // Bearbeiten-Modus keine Sonderbedienung braucht.
  const hideBtn = editing ? html`
    <button type="button" class="widget-edit-controls__hide" data-glance-hide
            aria-label=${t('dashboard.customizeHide', { widget: t('dashboard.todayTitle') })}>
      <i data-lucide="eye-off" aria-hidden="true"></i>
    </button>` : nothing;

  const summary = todaySummary(data, model, timeline, now);

  /* DER KOPF STEHT IN DER KARTE (Entwurf): Siegel der Uebersicht, Titel, die
   * Summe des Tages - auf jeder Buehne. Im Anpassen-Modus steht er ueber der
   * Karte: mobil klappt das Band dort auf diese Kopfzeile zusammen
   * (dashboard.css, `.today-cockpit--editing`), und der Ausblenden-Knopf
   * muss sichtbar bleiben. */
  const header = html`
      <div class="today-cockpit__header">
        <span class="module-seal today-cockpit__seal" aria-hidden="true">${foreign(moduleIconHTML('sun-moon'))}</span>
        <div class="today-cockpit__heading">
          <h2 id="today-cockpit-title" tabindex="-1">${t('dashboard.todayTitle')}</h2>
          ${summary ? html`<p class="today-cockpit__summary">${summary}</p>` : nothing}
        </div>
        ${hideBtn}
      </div>`;

  // Zeilenzahl und Tagesumfang stehen am Blatt, damit `measurePhoneProgram`
  // nach dem Zeichnen nachrechnen kann, ohne das Modell ein zweites Mal zu bauen.
  const fit = phone && !editing;
  return html`
    <section class="today-cockpit${editing ? ' today-cockpit--editing' : ''}" aria-labelledby="today-cockpit-title" data-today-stage=${stage}
             data-program-cap=${fit ? model.rows.length : nothing} data-program-total=${fit ? model.allRows.length : nothing}
             data-program-shopping=${fit && model.shopping ? '1' : nothing} data-program-lead=${fit && lead?.total ? lead.total : nothing}>
      ${editing ? header : nothing}
      <div class="today-cockpit__grid">
        ${editing ? nothing : header}
        ${parts}
      </div>
    </section>
  `;
}


/**
 * Die erste Schaetzung der Buehne (todayStage) kannte das Blatt noch nicht:
 * jetzt steht es, und ist es schmaler oder breiter als geschaetzt, zeichnet es
 * sich im selben Task neu - bevor der Browser ein Bild davon malt.
 */
export function refitTodayStage(shell: HTMLElement, render: () => Markup) {
  const drawn = shell?.querySelector?.<HTMLElement>('.today-cockpit')?.dataset.todayStage;
  if (drawn && drawn !== todayStage()) replaceProgramSheet(shell, render());
}

/* DAS BLATT PASST SICH DEM SCHIRM AN, NICHT NUR DEM AUFBAU (R21 S7, Handoff 5).
 * `measurePhoneProgram` lief nur beim Neuaufbau: nach einer Drehung oder wenn
 * die Browserleiste die Fensterhoehe aendert, blieb die Zeilenzahl der alten
 * Hoehe stehen - gemessen 390x844 -> 390x664: acht Zeilen, die letzten fuenf
 * hinter der Kapsel. Hier wird bei jeder Groessenaenderung (ein Bild spaeter,
 * gebuendelt) nachgemessen, und nur wenn die Zahl nicht mehr stimmt oder die
 * Buehne zwischen Telefon und breit wechselt, baut die Uebersicht neu. */
export function createPhoneProgramFit(win: Window, signal: AbortSignal, rebuild: (force: boolean) => void) {
  let frame = 0;
  win.addEventListener('resize', () => {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      // Die Buehne, fuer die das Blatt gezeichnet ist, gegen die gemessene:
      // Telefon, schmal oder breit (todayStage).
      const drawn = win.document?.querySelector?.<HTMLElement>('.today-cockpit')?.dataset?.todayStage;
      /* UND DIE DER KACHELN, OHNE DAS BLATT (Review p11, B6). Das Blatt ist
       * abwaehlbar; ohne es sah das Drehen vom Telefon zur breiten Buehne
       * keinen Wechsel, und die Kacheln blieben ohne Spannen (tileSpan
       * rechnet am Telefon nichts) - gemessen 390 -> 800px: Notizen 1x2
       * 546px hoch, nach Daten 612, und die Listen kurz wie am Telefon. */
      const tiles = win.document?.querySelector?.<HTMLElement>('#dashboard-widget-grid')?.dataset?.tileStage;
      const tilesCrossed = Boolean(tiles) && tiles !== (onPhoneStage() ? 'phone' : 'wide');
      rebuild((Boolean(drawn) && drawn !== todayStage()) || tilesCrossed);
    });
  }, { signal, passive: true });
  signal.addEventListener('abort', () => win.cancelAnimationFrame(frame), { once: true });
}
