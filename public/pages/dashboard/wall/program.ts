import { t } from '/i18n.js';
import { AVATAR_FALLBACK_COLOR, getReadableTextColor } from '/utils/color.ts';
import { compareMembers } from '/utils/member-order.ts';
import { html, nothing } from 'lit-html';
import { initials } from '/utils/initials.ts';
import { isSoloHousehold } from '/utils/household.ts';
import { moduleIconHTML } from '/nav-icons.ts';
import { WALL_ROW_CAP, WALL_WHO_CAP } from '../clock.ts';
import { firstName } from '../format.ts';
import { buildTodayCockpitModel, wallTimelineOptions } from '../today/cockpit-model.ts';
import { programRowGlyph, rowPeopleIds } from '../today/program.ts';
import type { TodayRow } from '../today/program.ts';
import type { OverviewData } from '../state.ts';
import { draw, foreign, lazyImage } from '../markup.ts';
import { tickButton } from './tick-off.ts';

/** A program row as the wall reads it: the same row the cockpit model produces (TodayRow). */
export type WallRow = TodayRow;

/** The line that replaces the program on an empty day. */
interface WallState {
  icon: string;
  title: string;
  sub?: string | null;
}

/** The cockpit model as the wall reads it (the shape documented on buildTodayCockpitModel). */
export interface WallModel {
  rows: WallRow[];
  allRows: WallRow[];
  overflow: number;
  state: WallState | null;
  shopping: WallRow | null;
  coda: string | null;
}

/** A household member as the dashboard payload lists them. */
export interface WallUser {
  id: number;
  display_name: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/** One task title in the who-section. */
interface WallTask {
  /** Only a task has one; an event or a meal under a face is a title alone. */
  id?: number | string;
  title: string;
}

/** The open and done tasks of one person (the `wallTasks` entries, not capped). */
interface WhoEntry {
  open?: WallTask[];
  done?: WallTask[];
  open_count?: number;
  done_count?: number;
}

export interface WallTaskEntry extends WhoEntry {
  user_id?: number | null;
}

/** The dashboard payload as the wall reads it: the shared today fields plus `wallTasks`. */
export interface WallData extends OverviewData {
  wallTasks?: WallTaskEntry[];
  /** The active availability status per member (#1591). The wall never shows the note. */
  familyStatuses?: { user_id: number; state: string }[];
}

/** One step of the who-ladder: how many lines a person gets and how many of them may be done ticks. */
interface WhoBudget {
  rows: number;
  doneRows: number;
}

interface WhoPlan {
  open: WallTask[];
  done: WallTask[];
  moreOpen: number;
  moreDone: number;
  openTotal: number;
  doneTotal: number;
}

/**
 * How the wall is drawn: `isDisplay` for a paired display, `tickOff` when a task may be ticked off
 * there (#3475, wall/tick-off.ts).
 */
interface WallDrawing {
  now?: Date;
  isDisplay?: boolean;
  tickOff?: boolean;
}

/**
 * Eine Programmzeile als reiner Text - kein href, kein data-route, kein Modal. Am gekoppelten
 * Display traegt eine Aufgabe ihren Titel als Knopf (#3475), alles andere bleibt Text.
 */
function renderWallRow(row: WallRow, tickOff = false) {
  // Der Termin nennt an der Wand, hinter dem Beginn, sein Ende (#1698). Es
  // steht in einem eigenen Element, weil es auf einer Flaeche unter
  // Tablettbreite weicht (dashboard.css): dort naehme „9:30 PM - 11:30 PM" dem
  // Titel mehr als die halbe Zeile.
  const sub = row.sub;
  const end = row.timeLabel && row.wallTimeEnd
    ? html`<span class="wall-row__time-end"> - ${row.wallTimeEnd}</span>`
    : nothing;
  const time = row.timeLabel
    ? html`<span class="wall-row__time${row.overdue ? ' wall-row__time--overdue' : ''}">${row.timeLabel}${end}</span>`
    : nothing;
  const title = html`<span class="wall-row__title">${row.title}</span>`;
  const tick = tickOff && row.kind === 'task' && row.objectId != null;
  // Das Zeichen baut programRowGlyph aus nav-icons.js bzw. utils/event-icon.ts als String.
  return html`
    <li class="wall-row wall-row--${row.tone}${tick ? ' wall-row--tick' : ''}">
      <span class="module-seal wall-row__seal">${foreign(programRowGlyph(row))}</span>
      <span class="wall-row__body">
        ${tick ? tickButton(row.objectId!, title) : title}
        <span class="wall-row__sub">${sub}</span>
      </span>
      ${time}
    </li>`;
}

/**
 * Das Tagesprogramm in Distanzgroesse. Dieselben Zeilen, derselbe Deckel,
 * dieselbe Coda wie im Cockpit - ohne Bedienung, ausser dem Abhaken am
 * gekoppelten Display.
 */
export function renderWallProgram(model: WallModel, { tickOff = false }: WallDrawing = {}) {
  const parts = [];
  if (model.state) {
    // Ein leerer Tag muss auf Distanz sprechen: eine leere Flaeche liest sich
    // aus zwei Metern wie ein Defekt, nicht wie Ruhe.
    parts.push(html`
      <li class="wall-row wall-row--state">
        <span class="module-seal wall-row__seal">${foreign(moduleIconHTML(model.state.icon))}</span>
        <span class="wall-row__body">
          <span class="wall-row__title">${model.state.title}</span>
          ${model.state.sub ? html`<span class="wall-row__sub">${model.state.sub}</span>` : nothing}
        </span>
      </li>`);
  }
  parts.push(...model.rows.map((row) => renderWallRow(row, tickOff)));
  if (model.shopping) parts.push(renderWallRow(model.shopping));

  const foot = model.overflow > 0
    ? t('dashboard.todayMore', { count: model.overflow })
    : model.coda;

  return html`
    <section class="wall__program" aria-labelledby="wall-program-title">
      <h2 class="wall__section-title" id="wall-program-title">${t('dashboard.todayTitle')}</h2>
      <ol class="wall-program__list">${parts}</ol>
      ${foot ? html`<p class="wall-program__foot">${foot}</p>` : nothing}
    </section>`;
}

/* DIE AUFGABEN UNTER DEM GESICHT (#1817, D#1604).
 *
 * Bis dahin stand unter jeder Person eine Zahl. Die Zahl sagt, DASS etwas offen
 * ist; ein Elternteil, das an der Wand vorbeigeht, will wissen WAS - und was
 * davon schon erledigt ist. Deshalb stehen dort jetzt Titel: zuerst die
 * offenen, darunter gedaempft und mit Haken, was heute erledigt wurde.
 *
 * DIE WAND SCROLLT NICHT, ALSO FOLGT DIE ZEILENZAHL DEM PLATZ. Wie viele Zeilen
 * passen, haengt an Tablet, Haushaltsgroesse, Wetter und Kuechentimer - das
 * laesst sich nicht als eine Zahl festschreiben wie `WALL_ROW_CAP`. Es gibt
 * darum eine LEITER von Budgets (`WALL_WHO_LADDER`), die von oben nach unten
 * weniger zeigt, und `fitWallWho` steigt sie im Browser so weit hinab, bis die
 * Flaeche ins Bild passt. Was die Leiter auf einer Stufe zeigt, entscheidet
 * `planWallWhoLines` - eine reine Funktion, die ohne Layout pruefbar ist.
 *
 * ERLEDIGTES WEICHT ZUERST. Die Leiter nimmt erst den Haken ihre Zeilen (auf
 * der ganzen Flaeche, nicht je Person: sonst behielte Anna zwei Haken, waehrend
 * Ben eine offene Aufgabe verliert) und kuerzt danach die offenen. Die letzte
 * Stufe zeigt keine Titel mehr - Gesichter mit Zahl, wie vor #1817.
 *
 * EINE AUSNAHME: wer heute ALLES erledigt hat, behaelt einen Haken, solange
 * ueberhaupt Titel stehen. Die Spalte zeigt dann, was geschafft wurde, statt
 * leer zu sein - bis zum Tageswechsel, mit dem der Server sie nicht mehr
 * liefert. */

/** So viele Zeilen stehen hoechstens unter einem Gesicht, die Zaehlzeile eingerechnet. */
const WALL_WHO_ROWS_MAX = 5;

/** Die Stufen von „alles" bis „nur Gesichter": erst weichen die Haken, dann die offenen. */
export const WALL_WHO_LADDER = Object.freeze([
  ...Array.from({ length: WALL_WHO_ROWS_MAX }, (_, i) => ({ rows: WALL_WHO_ROWS_MAX, doneRows: WALL_WHO_ROWS_MAX - 1 - i })),
  ...Array.from({ length: WALL_WHO_ROWS_MAX }, (_, i) => ({ rows: WALL_WHO_ROWS_MAX - 1 - i, doneRows: 0 })),
].map<WhoBudget>(Object.freeze));

/**
 * Was unter EINER Person steht, bei gegebenem Budget.
 *
 * `rows` ist die Zahl der Zeilen einschliesslich der Zaehlzeile, `doneRows` die
 * Obergrenze fuer Haken darin. Die Zaehlzeile nennt, was nicht passt: offene
 * als „+N weitere"; sind nur Haken uebrig, „+N erledigt" - eine gemischte Zahl
 * laese sich als „noch N zu tun". Bei genau einer Zeile gewinnt der Titel, die
 * Zahl am Gesicht nennt den Rest.
 *
 * @param entry open and done tasks of the person, or null
 * @param budget one step of the ladder
 */
export function planWallWhoLines(entry: WhoEntry | null | undefined, { rows, doneRows }: WhoBudget): WhoPlan {
  const open = Array.isArray(entry?.open) ? entry.open : [];
  const done = Array.isArray(entry?.done) ? entry.done : [];
  const openTotal = Math.max(Number(entry?.open_count) || 0, open.length);
  const doneTotal = Math.max(Number(entry?.done_count) || 0, done.length);
  const plan: WhoPlan = { open: [], done: [], moreOpen: 0, moreDone: 0, openTotal, doneTotal };
  if (rows <= 0) return plan;

  // Wer nichts Offenes mehr hat, behaelt einen Haken (siehe oben).
  const doneAllowed = openTotal === 0 ? Math.max(doneRows, 1) : doneRows;
  let showOpen = Math.min(open.length, rows);
  let showDone = Math.min(done.length, rows - showOpen, doneAllowed);
  const hidden = () => (openTotal - showOpen) + (doneTotal - showDone);

  // Die Zaehlzeile braucht selbst eine Zeile: sie verdraengt zuerst einen
  // Haken, dann eine offene Aufgabe - nie die letzte verbliebene Zeile. Und
  // ein offener Titel weicht nur fuer die Zahl der OFFENEN: „+2 erledigt" an
  // der Stelle einer Aufgabe, die noch ansteht, waere der Tausch, den die
  // Leiter gerade verhindern soll.
  if (hidden() > 0 && showOpen + showDone >= rows && rows >= 2) {
    if (showDone > 0) showDone -= 1;
    else if (openTotal > showOpen) showOpen -= 1;
  }
  plan.open = open.slice(0, showOpen);
  plan.done = done.slice(0, showDone);
  if (hidden() > 0 && showOpen + showDone < rows) {
    plan.moreOpen = openTotal - showOpen;
    plan.moreDone = doneTotal - showDone;
  }
  return plan;
}

/**
 * „Wer heute dran ist" - ein Gesicht je Person, darunter ihre Aufgaben von
 * heute beim Namen (#1817).
 *
 * WER DRAN IST: wer eine Zeile im Programm traegt (Termin, Aufgabe, Kochen)
 * ODER heute eine haushaltssichtbare Aufgabe hat, offen oder erledigt. Das
 * zweite schliesst eine Luecke: das Programm liest `urgentTasks`, haushaltsweit
 * auf fuenf gekappt - wessen Aufgabe die sechste war, stand hier gar nicht.
 *
 * DIE ZAHL AM GESICHT IST, WAS HEUTE NOCH VOR JEMANDEM LIEGT: die offenen
 * Aufgaben aus `wallTasks` (ungekappt) und dazu, was das Programm sonst fuer
 * die Person fuehrt - ihr Termin, das Kochen (#1679). Die Aufgabenzeilen des
 * Programms zaehlen NICHT mit: sie kommen aus `urgentTasks`, das bei fuenf
 * abschneidet, nur die erste zugewiesene Person kennt und nach der Sicht der
 * angemeldeten Person filtert - unter Titeln, die jede Aufgabe nennen, stuende
 * sonst eine Zahl, die ihnen widerspricht. Ist nichts mehr offen und etwas
 * erledigt, steht dort ein Haken.
 *
 * DIE TITEL KOMMEN AUS `wallTasks`, nicht aus dem Programm: der Server liefert
 * dort nur, was der GANZE Haushalt sehen darf. Ein Wandtablett ist keine
 * Person; „nur Zugewiesene" steht auf keiner Wand, wer immer angemeldet ist.
 *
 * Im Solo-Haushalt entfaellt der Abschnitt still - dieselbe Regel wie beim
 * Ueberlappungszeichen und beim Familien-Widget: was nur eine sinnvolle
 * Belegung hat, wird nicht gezeigt.
 *
 * NUR DER VORNAME am Gesicht: „Linda Johnson" passt in keine Spalte dieser
 * Breite und stand als „Linda Jo…" da - ein abgeschnittener Name ist auf zwei
 * Metern schlechter als gar keiner. Im eigenen Haushalt ist der Vorname
 * ohnehin die Antwort.
 *
 * @param [budget] one step of the ladder; without it the top step.
 *   `fitWallWho` steigt von dort hinab.
 */
export function renderWallWho(data: WallData | null | undefined, model: WallModel, budget: WhoBudget = WALL_WHO_LADDER[0], { tickOff = false }: WallDrawing = {}) {
  if (isSoloHousehold()) return nothing;
  const users = Array.isArray(data?.users) ? data.users : [];
  if (!users.length) return nothing;

  const inProgram = new Set<number>();
  const otherRows = new Map<number, WallTask[]>();
  for (const row of model.allRows) {
    // ALLE Personen der Zeile (#1828), nicht nur ihr eines Gesicht. Die
    // Aufgabenzeilen des Programms zaehlen hier nicht mit: die Zahl der
    // Aufgaben kommt ungekappt aus `wallTasks` (#1817).
    for (const id of rowPeopleIds(row)) {
      inProgram.add(id);
      if (row.kind !== 'task') otherRows.set(id, [...(otherRows.get(id) ?? []), { title: row.title }]);
    }
  }
  // DIE ZAHL IST DIE LISTE (R23, Critique G1 P2). Die Zahl am Gesicht zaehlt,
  // was heute vor der Person liegt - Aufgaben UND ihr Termin, ihr Kochen
  // (#1679) -, die Titel darunter nannten aber nur Aufgaben: Leo trug „3"
  // ueber „Klavier ueben", Emma „1" ueber nichts. Die Programmzeilen der Person
  // stehen deshalb als offene Zeilen VOR ihren Aufgaben, mit derselben Leiter
  // und derselben Zaehlzeile - was an Titeln steht plus „+N weitere" ist die
  // Zahl. Die Aufgabenzeilen des Programms bleiben draussen (siehe oben).
  const tasksOf = new Map<number, WallTaskEntry>();
  for (const entry of Array.isArray(data?.wallTasks) ? data.wallTasks : []) {
    if (entry?.user_id != null) tasksOf.set(entry.user_id, entry);
  }
  const entryOf = (id: number) => {
    const entry = tasksOf.get(id);
    const others = otherRows.get(id) ?? [];
    if (!others.length) return entry;
    const open = Array.isArray(entry?.open) ? entry.open : [];
    const openTotal = Math.max(Number(entry?.open_count) || 0, open.length);
    return { ...entry, open: [...others, ...open], open_count: openTotal + others.length };
  };
  // Der Plan auf der OBERSTEN Stufe sagt, wer ueberhaupt etwas hat - die
  // Rangfolge darf sich nicht aendern, waehrend die Leiter hinabsteigt.
  const totals = new Map<number, WhoPlan>(users.map((u) => [u.id, planWallWhoLines(entryOf(u.id), WALL_WHO_LADDER[0])]));
  // Die Aufgabenbilanz fuer Screenreader bleibt eine Aufgabenbilanz.
  const taskTotals = new Map<number, WhoPlan>(users.map((u) => [u.id, planWallWhoLines(tasksOf.get(u.id), WALL_WHO_LADDER[0])]));

  const ahead = (u: WallUser) => totals.get(u.id)!.openTotal;
  const stateOf = new Map<number, string>(
    (Array.isArray(data?.familyStatuses) ? data.familyStatuses : []).map((row) => [row.user_id, row.state]),
  );

  const onDuty = users
    .filter((u) => stateOf.has(u.id) || inProgram.has(u.id) || totals.get(u.id)!.openTotal > 0 || totals.get(u.id)!.doneTotal > 0)
    // Wer am meisten vor sich hat, zuerst; bei Gleichstand die Haushaltsreihenfolge (#1644).
    .sort((a, b) => (ahead(b) - ahead(a)) || compareMembers(a, b));

  const shown = onDuty.slice(0, WALL_WHO_CAP);
  const plans = new Map<number, WhoPlan>(shown.map((u) => [u.id, planWallWhoLines(entryOf(u.id), budget)]));
  const withTitles = shown.some((u) => {
    const plan = plans.get(u.id)!;
    return plan.open.length || plan.done.length || plan.moreOpen || plan.moreDone;
  });

  const body = shown.length
    ? html`<ul class="wall-who__list${withTitles ? ' wall-who__list--tasks' : ''}">${shown.map((u) => {
        const color = u.avatar_color || AVATAR_FALLBACK_COLOR;
        const plan = plans.get(u.id)!;
        const { doneTotal } = plan;
        const { openTotal } = taskTotals.get(u.id)!;
        const count = ahead(u);
        const mark = count > 0
          ? html`<span class="wall-who__count">
                <span aria-hidden="true">${String(count)}</span>
                <span class="sr-only">${t('dashboard.wallWhoCount', { count })}</span>
              </span>`
          : doneTotal > 0
            ? html`<span class="wall-who__count wall-who__count--done"><i data-lucide="check" aria-hidden="true"></i></span>`
            : nothing;
        const tally = openTotal > 0 || doneTotal > 0
          ? html`<span class="sr-only">${t('dashboard.familyDayTally', { open: openTotal, done: doneTotal })}</span>`
          : nothing;
        const more = plan.moreOpen > 0
          ? t('dashboard.shoppingMore', { count: plan.moreOpen })
          : plan.moreDone > 0
            ? t('dashboard.wallWhoDoneMore', { count: plan.moreDone })
            : '';
        const lines = [
          ...plan.open.map((task) => {
            const title = html`<span class="wall-who__task-title">${task.title}</span>`;
            if (!tickOff || task.id == null) return html`<li class="wall-who__task">${title}</li>`;
            return html`
              <li class="wall-who__task wall-who__task--tick">
                <i data-lucide="circle" class="wall-who__task-open" aria-hidden="true"></i>${tickButton(task.id, title)}
              </li>`;
          }),
          ...plan.done.map((task) => html`
            <li class="wall-who__task wall-who__task--done">
              <i data-lucide="check" class="wall-who__task-check" aria-hidden="true"></i>
              <span class="sr-only">${t('tasks.statusDone')}: </span><span class="wall-who__task-title">${task.title}</span>
            </li>`),
          ...(more ? [html`<li class="wall-who__task wall-who__task--more">${more}</li>`] : []),
        ];
        const state = stateOf.get(u.id);
        // Das Bild ist eine data:-Adresse: als Knoten gebaut (lazyImage), nicht ueber safeUrl().
        return html`
          <li class="wall-who__member">
            <span class="wall-who__mark">
              <span class="wall-who__avatar" style="background:${color};color:${getReadableTextColor(color)}">
                ${u.avatar_data ? lazyImage(u.avatar_data) : initials(u.display_name)}
              </span>
              ${mark}
            </span>
            <span class="wall-who__name">${firstName(u.display_name)}</span>${tally}
            ${state ? html`<span class="wall-who__status" data-avail=${state}>${t(`dashboard.availState_${state}`)}</span>` : nothing}
            ${lines.length ? html`<ul class="wall-who__tasks">${lines}</ul>` : nothing}
          </li>`;
      })}</ul>${onDuty.length > shown.length
        ? html`<p class="wall-who__more">${t('dashboard.shoppingMore', { count: onDuty.length - shown.length })}</p>`
        : nothing}`
    : html`<p class="wall-who__none">${t('dashboard.wallWhoNone')}</p>`;

  return html`
    <section class="wall__who" aria-labelledby="wall-who-title">
      <h2 class="wall__section-title" id="wall-who-title">${t('dashboard.wallWho')}</h2>
      ${body}
    </section>`;
}

/**
 * Steigt die Leiter hinab, bis die Wand ins Bild passt.
 *
 * GEMESSEN, NICHT GERECHNET. Die Hoehe einer Titelzeile haengt an `vmin`, die
 * Breite der Spalten am Container, der Platz an Wetter, Timer und der Zahl der
 * Programmzeilen - eine Formel dafuer waere eine zweite, driftende Fassung des
 * Stylesheets. Die Wand ist mindestens so hoch wie das Fenster; ist sie
 * hoeher, laeuft sie unten aus dem Bild, und genau das wird gefragt.
 *
 * Jeder Neuaufbau beginnt wieder oben: die Leiter kennt nur „weniger", das
 * „wieder mehr" (groesseres Fenster, Timer beendet) ergibt sich aus dem
 * Neubeginn. Alles geschieht synchron vor dem naechsten Bild - niemand sieht
 * die Zwischenstufen.
 *
 * @returns the Stufe, auf der die Flaeche steht (-1: nichts zu tun)
 */
export function fitWallWho(root: ParentNode | null | undefined, data: WallData | null | undefined, { now = new Date(), reset = false, isDisplay = false, tickOff = false }: WallDrawing & { reset?: boolean } = {}): number {
  const wall = root?.querySelector?.('.wall');
  const overflows = () => wall!.scrollHeight > (globalThis.window?.innerHeight ?? 0) + 1;
  if (!wall?.querySelector('.wall__who')) {
    if (wall && overflows() && !wallIsStacked(wall)) shedWallProgram(wall, data, overflows, { now, isDisplay, tickOff });
    return -1;
  }
  if (!reset && !overflows()) return 0;

  // `allRows` haengt nicht am Deckel, der Timer spielt hier also keine Rolle.
  const model = buildTodayCockpitModel(data, [], { cap: WALL_ROW_CAP, now, groupOverdue: false, ...wallTimelineOptions(data, now) });
  const place = (step: number) => {
    const section = wall.querySelector('.wall__who');
    if (!section) return false;
    draw(section, renderWallWho(data, model, WALL_WHO_LADDER[step], { tickOff }), 'afterend');
    section.remove();
    if (globalThis.window?.lucide) globalThis.window.lucide.createIcons({ el: wall.querySelector('.wall__who') });
    return true;
  };
  let step = 0;
  if (reset && !place(0)) return -1;
  const heights = [wall.scrollHeight];
  while (step < WALL_WHO_LADDER.length - 1 && overflows()) {
    step += 1;
    if (!place(step)) break;
    heights[step] = wall.scrollHeight;
  }
  if (!overflows()) return step;

  // AUCH OHNE TITEL ZU HOCH: dann sind nicht die Titel der Grund, und die
  // Leiter darf nicht blind auf ihrer letzten Stufe stehen bleiben.
  //
  // Auf dem TELEFON (alles gestapelt) scrollt die Wand ohnehin, der Fuss klebt
  // (#1559) - dort nimmt das Kuerzen nur Auskunft weg, also steht alles da.
  //
  // UEBERALL SONST gilt: so viele Titel, wie NICHTS KOSTEN. Auf einem Tablett,
  // das dem Programm links nicht reicht (1024x768: 45px zu hoch, mit oder ohne
  // Titel), oder im Hochformat, wo das Wetter neben den Gesichtern die Hoehe
  // bestimmt, ist die Flaeche auf mehreren Stufen gleich hoch. Gewaehlt wird
  // die reichste davon - die Flaeche wird dadurch nicht hoeher, als sie ohne
  // Titel waere. Hier stand zuerst „laeuft auf der letzten Stufe noch ueber,
  // also alles zurueck": das holte auf solchen Tabletts die volle Liste und
  // schob Fuss und Ausgang weit aus dem Bild.
  if (wallIsStacked(wall)) {
    place(0);
    return 0;
  }
  const lowest = Math.min(...heights);
  const free = heights.findIndex((height) => height <= lowest + 1);
  if (free !== step) place(free);
  // Und laeuft sie dann noch ueber, ist das Programm der Grund (R23). Hat es
  // Zeilen abgegeben, duerfen unter den Gesichtern wieder Titel stehen, die
  // jetzt nichts mehr kosten - von der stehenden Stufe aufwaerts, eine nach
  // der anderen, bis die naechste nicht mehr passt (jede Probe ist ein
  // Layout; meist reicht der Platz fuer keine oder eine Stufe).
  if (overflows() && shedWallProgram(wall, data, overflows, { now, isDisplay, tickOff }) > 0) {
    let kept = free;
    let current = free;
    for (let richer = free - 1; richer >= 0; richer -= 1) {
      place(richer);
      current = richer;
      if (overflows()) break;
      kept = richer;
    }
    if (current !== kept) place(kept);
    return kept;
  }
  return free;
}

/**
 * DAS PROGRAMM GIBT ZEILEN AB, WENN DAS TABLETT NICHT REICHT (R23, Critique
 * G1 P2). `WALL_ROW_CAP` ist fuer 1280x800 gerechnet; auf 768x1024 (hochkant
 * an der Wand) lief die Flaeche 25px, auf 1024x768 45px aus dem Bild - und
 * genau dort, wo „Wer heute dran ist" schon auf der letzten Stufe stand, also
 * nichts mehr hergab. Eine Wand scrollt nicht. Dieselbe Regel wie die Leiter:
 * gemessen, nicht gerechnet - eine Zeile nach der anderen weicht in
 * „+N weitere heute", das aus demselben Modell zaehlt, bis die Flaeche passt;
 * zwei Zeilen bleiben immer. Jeder Neuaufbau beginnt wieder beim vollen
 * Deckel. Das Telefon scrollt ohnehin und gibt nichts ab.
 *
 * @returns wie viele Zeilen gewichen sind
 */
export function shedWallProgram(wall: Element, data: WallData | null | undefined, overflows: () => boolean, { now = new Date(), isDisplay = false, tickOff = false }: WallDrawing = {}): number {
  let section: Element | null | undefined = wall.querySelector?.('.wall__program');
  if (!section) return 0;
  let rows = section.querySelectorAll('.wall-program__list > .wall-row:not(.wall-row--shopping):not(.wall-row--state)').length;
  let shed = 0;
  while (rows > 2 && overflows()) {
    rows -= 1;
    const model = buildTodayCockpitModel(data, [], { cap: rows, now, groupOverdue: false, isDisplay, ...wallTimelineOptions(data, now) });
    draw(section!, renderWallProgram(model, { tickOff }), 'afterend');
    const next: Element | null = section!.nextElementSibling;
    section!.remove();
    section = next;
    if (globalThis.window?.lucide && section) globalThis.window.lucide.createIcons({ el: section });
    shed += 1;
  }
  return shed;
}

/**
 * Ist die Wand ganz gestapelt - Buehne UND Nebenraum je eine Spalte? Das ist
 * das Telefon. Ein Hochformat-Tablett stapelt nur die Buehne und stellt „Wer"
 * und Wetter nebeneinander; es ist keine Flaeche, die scrollen soll.
 */
function wallIsStacked(wall: Element | null | undefined): boolean {
  const single = (selector: string) => {
    const element = wall?.querySelector?.(selector);
    const columns = element ? globalThis.getComputedStyle?.(element)?.gridTemplateColumns : null;
    // Ohne Antwort (kein Layout) gilt nichts als gestapelt: der vorsichtige
    // Irrtum ist die kuerzere Liste, nicht die volle.
    return typeof columns === 'string' && columns.trim() !== '' && columns.trim().split(/\s+/).length < 2;
  };
  return single('.wall__stage') && single('.wall__aside');
}

/**
 * Das Einpassen der Wand an EINER Stelle verdrahtet (#1817).
 *
 * `show` passt die frisch gebaute Flaeche ein und merkt sie sich; der
 * `resize`-Hoerer passt die gemerkte Flaeche neu ein - von der obersten Stufe
 * aus, damit ein groesseres Fenster auch wieder MEHR zeigt (Drehen des
 * Tabletts, Tastatur, Vollbild). Er haengt am Signal der Seite und faellt mit
 * ihr; pro Bild laeuft er hoechstens einmal.
 */
export function createWallFit(win: Window, signal: AbortSignal) {
  let shown: { shell: ParentNode; data: WallData | null | undefined; isDisplay: boolean; tickOff: boolean } | null = null;
  let frame = 0;
  win.addEventListener('resize', () => {
    if (!shown || frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      if (shown) fitWallWho(shown.shell, shown.data, { reset: true, isDisplay: shown.isDisplay, tickOff: shown.tickOff });
    });
  }, { signal, passive: true });
  signal.addEventListener('abort', () => {
    win.cancelAnimationFrame(frame);
    shown = null;
  }, { once: true });
  return {
    show(shell: ParentNode, data: WallData | null | undefined, { isDisplay = false, tickOff = false }: WallDrawing = {}) {
      shown = { shell, data, isDisplay, tickOff };
      return fitWallWho(shell, data, { isDisplay, tickOff });
    },
  };
}

/** What createWallFit returns; the wall surface takes it as `fit`. */
export type WallFit = ReturnType<typeof createWallFit>;
