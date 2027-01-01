import { html, nothing } from 'lit-html';
import { t, getNumberFormat } from '/i18n.js';
import { formatNextDoseText, healthPersonRoute, visibleCaredFor } from './health.ts';
import type { HealthCaredFor } from './health.ts';
import { housekeepingSinceLabel } from '/utils/day-label.ts';
import { daysFromTodayText } from '/utils/date-format.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { COCKPIT_COVERED_WIDGETS } from '/utils/dashboard-widgets.ts';
import { moduleIconHTML } from '/nav-icons.ts';
import { formatCurrency } from '../format.ts';
import { TILE_PARTS, tileColumns, tileSpan } from '../tile-grid.ts';
import { foreign } from '../markup.ts';
import { METRIC_TILE_COUNT, METRIC_TILE_ORDER } from './budget.ts';
import { earnedWhenLabel, rewardGoalLabel } from './rewards.ts';
import type { RewardsData } from './rewards.ts';
import { isWidgetModuleEnabled, widgetIcon } from '../widgets.ts';
import type { PermissionPayload } from '/permissions.ts';

interface MetricTile {
  id: string;
  route: string;
  icon: string;
  label: string;
  value: string;
  note: string;
  noteTone?: string | null;
  tone?: string;
  careRows?: HealthCaredFor[];
}

interface SplitPosition {
  currency: string;
  direction: string;
  name: string;
  groupId: number | string;
}

export interface SplitBalance {
  positions?: SplitPosition[];
  net?: { netMinor: number | string; currency: string; amount: number | string }[];
}

interface MetricsBirthday {
  name: string;
  kind?: string;
  days_until: number;
}

interface MetricsNote {
  title?: string | null;
  pinned?: boolean;
}

interface MetricsHealth {
  hasMeds?: boolean;
  dosesTotal: number;
  dosesTaken?: number | null;
  dosesSkipped?: number | null;
  lowStockCount: number;
  nextDose?: { time?: string | null; name: string } | null;
  caredFor?: HealthCaredFor[];
}

/** The health block: the figures the tile reads, or the empty block `{}` of a household without health data. */
export type MetricsHealthBlock = MetricsHealth | Record<string, never>;

interface MetricsHousekeeping {
  configured?: boolean;
  present?: boolean;
  presentSince?: string | null;
  unpaidAmount: number;
  visitsThisMonth?: number | null;
  lastVisit?: string | null;
}

/** The housekeeping block: the figures the tile reads, or the empty block `{}` of a household without a housekeeper. */
export type MetricsHousekeepingBlock = MetricsHousekeeping | Record<string, never>;

interface MetricsData {
  openTaskCount?: number | null;
  overdueTaskCount?: number | null;
  shoppingOpenCount?: number | null;
  shoppingOpenLists?: number | null;
  shoppingLists?: { id: number }[];
  splitBalance?: SplitBalance | null;
  birthdays?: MetricsBirthday[];
  todayMeals?: { title?: string | null }[];
  pinnedNotes?: MetricsNote[];
  pinnedNotesCount?: number | null;
  rewards?: RewardsData;
  health?: MetricsHealthBlock;
  housekeeping?: MetricsHousekeepingBlock;
}

/**
 * Wohin eine Zeile fuehrt, die ueber ALLE Einkaufslisten zaehlt (#1821).
 *
 * Die Zahl meint mehrere Listen, also ist die Modulseite das ehrliche Ziel -
 * bis nur noch EINE Liste etwas Offenes hat: dann meint "5 offen" genau diese
 * Liste, und `/shopping` oeffnete stattdessen die aelteste (shopping.js liest
 * `?list=`, sonst die erste geladene). `shoppingOpenLists` zaehlt der Server
 * ueber alle Listen; `shoppingLists` traegt hoechstens drei, bei einer einzigen
 * also genau sie.
 */
export function shoppingSoleListRoute(data: MetricsData | null | undefined) {
  const lists = Array.isArray(data?.shoppingLists) ? data.shoppingLists : [];
  if (Number(data?.shoppingOpenLists) !== 1 || lists.length !== 1 || lists[0]?.id == null) return '/shopping';
  return `/shopping?list=${encodeURIComponent(String(lists[0].id))}`;
}

function metricTileFor(id: string, data: MetricsData, currency: string, sheetSpeaks = new Set<string>(), healthOptions?: { scope?: string }): MetricTile | null {
  const route = ({ tasks: '/tasks', shopping: '/shopping', birthdays: '/birthdays', meals: '/meals', notes: '/notes', rewards: '/rewards', health: '/health', housekeeping: '/housekeeping' } as Record<string, string>)[id];
  switch (id) {
    case 'tasks': {
      const open = data.openTaskCount;
      if (open == null) return null;
      const overdue = data.overdueTaskCount ?? 0;
      return {
        id, route, icon: widgetIcon('tasks'), label: t('nav.tasks'),
        value: t('dashboard.metricOpen', { count: open }),
        note: overdue > 0 ? t('dashboard.metricOverdue', { count: overdue }) : t('dashboard.metricNothingOverdue'),
        noteTone: overdue > 0 ? 'danger' : null,
      };
    }
    case 'shopping': {
      const items = data.shoppingOpenCount;
      if (items == null) return null;
      const lists = data.shoppingOpenLists ?? 0;
      return {
        id, route, icon: widgetIcon('shopping'), label: t('nav.shopping'),
        value: t('dashboard.metricItems', { count: items }),
        note: items === 0 ? t('dashboard.metricAllBought') : t('dashboard.metricOnLists', { count: lists }),
      };
    }
    case 'split-expenses': {
      return splitBalanceTile(data.splitBalance);
    }
    case 'birthdays': {
      const next = (data.birthdays ?? [])[0];
      if (!next) return null;
      const days = next.days_until;
      return {
        id, route, icon: widgetIcon('birthdays'), label: t('nav.birthdays'),
        value: daysFromTodayText(days),
        note: next.kind === 'name_day' ? `${next.name} · ${t('birthdays.nameDay')}` : next.name,
      };
    }
    case 'meals': {
      const meals = data.todayMeals ?? [];
      if (!meals.length) return null;
      return {
        id, route, icon: widgetIcon('meals'), label: t('nav.meals'),
        value: t('dashboard.metricMeals', { count: meals.length }),
        note: meals[0]?.title || t('dashboard.todayMeals'),
      };
    }
    case 'notes': {
      const notes = data.pinnedNotes ?? [];
      if (!notes.length) return null;
      /* `pinnedNotes` ist die VORSCHAU (gepinnt zuerst, dann aktuellste, drei
       * Stueck), nicht die Menge der gepinnten - `notes.length` las deshalb bei
       * null Pins "3 angepinnt" und bei fuenf ebenfalls "3". Die Zahl kommt aus
       * `pinnedNotesCount`, die Vorschau bleibt die Vorschau. */
      const pinned = data.pinnedNotesCount ?? notes.filter((n) => n.pinned).length;
      if (!pinned) return null;
      return {
        id, route, icon: widgetIcon('notes'), label: t('nav.notes'),
        value: t('dashboard.metricPinned', { count: pinned }),
        note: notes[0]?.title || t('notes.titlePlaceholder'),
      };
    }
    case 'rewards': {
      // KEIN SPITZENREITER (Critique 2026-09-23). Die Kachel nannte den
      // hoechsten Stand samt Namen - dieselbe Rangliste wie das alte Widget,
      // nur kuerzer. Wer selbst sammelt, sieht den eigenen Stand und sein Ziel;
      // wer freigibt, sieht nur, ob etwas auf ihn wartet.
      const r = data.rewards ?? ({} as RewardsData);
      const standings = Array.isArray(r.standings) ? r.standings : [];
      const own = standings.find((m) => m.id === r.me);
      if (own && (r.view === 'self' || standings.length === 1)) {
        return {
          id, route, icon: widgetIcon('rewards'), label: t('nav.rewards'),
          value: t('dashboard.metricPoints', { count: Number(own.balance) || 0 }),
          note: rewardGoalLabel(own.balance, r.catalog, own.goal_id),
        };
      }
      // Die Zahl offener Freigaben steht an GENAU EINER Stelle: im
      // Belohnungen-Widget (dann filtert `shown` diese Kachel weg), sonst im
      // Heute-Blatt, und nur wenn keines von beiden sie traegt, hier.
      const pending = r.view === 'approver' ? (Number(r.pending) || 0) + (Number(r.moneyPending) || 0) : 0;
      if (!pending || sheetSpeaks.has('approvals')) return null;
      return {
        id, route, icon: widgetIcon('rewards'), label: t('nav.rewards'),
        value: t('dashboard.rewardsPending', { count: pending }),
        note: t('rewards.pendingApprovals'),
      };
    }
    case 'health': {
      const h = data.health ?? ({} as MetricsHealth);
      const caredFor = visibleCaredFor(h, healthOptions);
      const ownDue = Boolean(h.hasMeds && h.dosesTotal > 0);
      // Ohne eigene Medikamente und ohne offene Dosen betreuter Personen hat die
      // Kachel keine Kennzahl - und der Zyklus ist bewusst NICHT ihr Ersatz: er
      // haengt an expliziten Grants (#584), und eine Kachel, die je nach
      // Berechtigung etwas anderes zeigt, ist zwei Kacheln mit einem Namen.
      if (!ownDue && !caredFor.length) return null;
      // Nennt das Heute-Blatt die offenen Dosen schon, waere „2 offen" hier
      // dieselbe Zahl ein zweites Mal - ausser eine Packung muss nachbestellt
      // werden, das sagt das Blatt nicht.
      if (sheetSpeaks.has('doses') && !(h.lowStockCount > 0)) return null;
      if (!ownDue) {
        return {
          id, route, icon: widgetIcon('health'), label: t('nav.health'),
          value: '', note: '',
          careRows: caredFor,
        };
      }
      const offen = h.dosesTotal - (h.dosesTaken ?? 0) - (h.dosesSkipped ?? 0);
      return {
        id, route, icon: widgetIcon('health'), label: t('nav.health'),
        // „2 Dosen" liess offen, ob offen oder genommen (Critique 2026-09-23,
        // Persona Grosseltern) - der Wert nennt jetzt den Zustand („2 offen",
        // wie „12 offen" bei den Aufgaben; „2 Dosen offen" passte mobil nicht
        // in die nicht umbrechende Wertzeile), und die Zweitzeile nennt die
        // naechste Dosis mit Uhrzeit statt nur dem Namen.
        value: t('dashboard.metricDoses', { count: Math.max(0, offen) }),
        // Die Nachbestellung schlaegt die naechste Uhrzeit: eine leere Packung
        // ist der Zustand, der eine Handlung braucht, eine faellige Dosis der,
        // der von selbst kommt.
        note: h.lowStockCount > 0
          ? t('dashboard.healthRefill', { count: h.lowStockCount })
          : offen <= 0 || !h.nextDose?.name
            ? t('dashboard.healthAllTaken')
            : formatNextDoseText(h.nextDose),
        noteTone: h.lowStockCount > 0 ? 'danger' : null,
        careRows: caredFor.length ? caredFor : undefined,
      };
    }
    case 'housekeeping': {
      const hk = data.housekeeping ?? ({} as MetricsHousekeeping);
      if (!hk.configured) return null;
      return {
        id, route, icon: widgetIcon('housekeeping'), label: t('nav.housekeeping'),
        // „9 Besuche" ohne Zeitraum - gezaehlt werden die abgeschlossenen
        // Besuche des laufenden Monats (routes/dashboard.js), und das sagt der
        // Wert jetzt. Kurz („9 im Monat"), weil der Wert nicht umbricht: die
        // Kachel ist mobil 152px breit, „9 Besuche diesen Monat" wurde dort
        // abgeschnitten (gemessen). Das Substantiv steht im Kachelnamen.
        value: t('dashboard.metricVisitsMonth', { count: hk.visitsThisMonth ?? 0 }),
        // Drei Zustaende, ein Rang: wer gerade da ist, ist die Nachricht; sonst
        // zaehlt offenes Geld; sonst der letzte Besuch. „Gerade im Haus" um
        // 21:18 las sich wie ein Fehler - mit „seit 08:00" ist es eine Auskunft
        // (und eine vergessene Abmeldung von gestern sieht man am Datum).
        note: hk.present
          ? (hk.presentSince
            ? t('dashboard.housekeepingPresentSince', { time: housekeepingSinceLabel(hk.presentSince) })
            : t('dashboard.housekeepingPresent'))
          : hk.unpaidAmount > 0
            ? t('dashboard.housekeepingUnpaid', { amount: formatCurrency(hk.unpaidAmount, currency) })
            : hk.lastVisit
              ? t('dashboard.housekeepingLastVisit', { date: earnedWhenLabel(hk.lastVisit) })
              : t('dashboard.housekeepingNoVisits'),
      };
    }
    default:
      return null;
  }
}

/**
 * Betrag aus dem Ledger in der ISO-Skala seiner Waehrung.
 *
 * Der Server liefert Geteilte-Ausgaben-Betraege als Dezimalstring in der
 * Skala aus `CURRENCY_MINOR_UNITS` (ISO 4217: JPY 0, EUR 2, KWD 3). Die Stellen
 * kommen deshalb aus dem String und nicht aus `Intl`, dessen CLDR-Konvention
 * davon abweicht (HUF zeigt dort keine Nachkommastellen, 12,50 stuende als
 * „13" da). Und anders als `formatCurrency()` bleiben die Stellen auch ab 1000:
 * ein offener Betrag ist eine Forderung, keine Groessenordnung.
 */
function formatLedgerAmount(amount: number | string, currency: string) {
  const digits = (String(amount).split('.')[1] ?? '').length;
  return getNumberFormat({
    style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(Number(amount) || 0);
}

/**
 * Kachel „Ausgleich offen" der geteilten Ausgaben.
 *
 * WERT = NETTO, FUSSNOTE = DIE GROESSTE POSITION. Die Zahl beantwortet „wie
 * stehe ich insgesamt", die Zeile darunter „bei wem" - mit „+N" fuer die
 * uebrigen Positionen, statt eine Liste in eine Kachel zu zwaengen. Das Netto
 * gehoert zur Waehrung der genannten Position; Betraege verschiedener
 * Waehrungen addiert niemand. Das Vorzeichen sagt die Richtung (Minus nur,
 * wer schuldet); ROT TRAEGT DIE SCHULD NICHT (Critique R21, D8) - eine offene
 * Position in einer geteilten Gruppe ist kein Konto im Minus. Gruen bleibt
 * fuer das, was man bekommt, wie bei einer Einnahme.
 *
 * AUSGEGLICHEN GIBT ES KEINE KACHEL, auch wenn sich zwei Gruppen nur
 * gegenseitig aufheben. „Alles ausgeglichen" waere wahr, verlangt
 * aber nichts - und die Reihe hat vier Plaetze, die sonst eine Zahl tragen, die
 * NIRGENDS steht. Dieselbe Regel wie bei den uebrigen Kandidaten: keine offene
 * Position, keine Kennzahl.
 *
 * Die Saldenquelle ist die der Ausgleichs-Ansicht (server/services/
 * split-expenses.js, groupBalanceRows) - die Kachel zeigt, was das Modul zeigt,
 * auch dessen offenen Fehler #1445.
 */
function splitBalanceTile(balance: SplitBalance | null | undefined): MetricTile | null {
  const positions = Array.isArray(balance?.positions) ? balance.positions : [];
  // Das Netto entscheidet, nicht die Positionen: es summiert ueber alle
  // Gruppen und laesst eine Waehrung mit Summe 0 weg, die Positionen bleiben je
  // Gruppe stehen. Offen ist also nur, wo ein Netto steht - und die genannte
  // Position gehoert zu dessen Waehrung.
  const net = (balance?.net ?? []).find((n) => Number(n.netMinor) !== 0);
  if (!net) return null;
  const top = positions.find((p) => p.currency === net.currency);
  if (!top) return null;
  const netMinor = Number(net.netMinor);
  const who = top.direction === 'owe'
    ? t('dashboard.splitYouOwe', { name: top.name })
    : t('dashboard.splitOwesYou', { name: top.name });
  const more = positions.length - 1;
  // „+2" als Zahl der Format-Locale, nicht als Textbaustein: Vorzeichen und
  // Ziffern gehoeren dem Zahlformat (RTL, arabische Ziffern).
  const note = more > 0 ? `${who} · ${getNumberFormat({ signDisplay: 'always' }).format(more)}` : who;
  return {
    id: 'split-expenses',
    // Die Ausgleichs-Ansicht liegt im Budget, Reiter „Aufteilung", in der
    // Gruppe der genannten Position.
    route: `/budget?tab=split-expenses&group=${encodeURIComponent(String(top.groupId))}`,
    icon: widgetIcon('split-expenses'),
    label: t('splitExpenses.title'),
    value: formatLedgerAmount(net.amount, net.currency),
    note,
    tone: netMinor > 0 ? 'balance-positive' : 'balance-neutral',
  };
}

function renderMetricTile(tile: MetricTile) {
  const noteClass = tile.noteTone === 'danger' ? ' metric-card__note--danger' : '';
  const toneClass = tile.tone ? ` metric-card--${tile.tone}` : '';
  const head = html`
      <span class="metric-card__tile-head">
        <!-- Der Ton gehoert AUF das Siegel, nicht auf die Karte darum: .module-seal
             deklariert --seal-accent in seiner eigenen Regel, und eine Deklaration
             am Element schlaegt jeden geerbten Wert. Von der Karte aus gesetzt
             trugen alle vier Kacheln denselben violetten App-Akzent.
             Zwei Siegel-Gesichter auf einem Board waeren zwei Wahrheiten -
             der Satz galt erst fuer dieses Board und seit 2026-08-17 fuer die
             ganze App: es gibt nur noch das Vollton-Gesicht, also braucht es
             auch keine Klasse mehr, die es auswaehlt. -->
        <span class="module-seal module-seal--sm" aria-hidden="true"
              style="--seal-accent: var(--module-${tile.id}, var(--color-accent))">${foreign(moduleIconHTML(tile.icon))}</span>
        <span class="metric-card__label">${tile.label}</span>
      </span>`;
  if (tile.careRows?.length) {
    return html`
      <div class="metric-card metric-card--tile metric-card--health-care${toneClass}">
        <a class="metric-card__main" href=${safeUrl(tile.route)} data-route=${tile.route}>
          ${head}
          ${tile.value ? html`<span class="metric-card__value">${tile.value}</span>` : nothing}
          ${tile.note ? html`<span class="metric-card__note${noteClass}">${tile.note}</span>` : nothing}
        </a>
        <div class="metric-card__care">
          ${tile.careRows.map((entry) => {
            const careRoute = healthPersonRoute(entry.userId);
            const nextText = formatNextDoseText(entry.nextDose);
            return html`<a class="metric-card__care-row" href=${safeUrl(careRoute)} data-route=${careRoute}>
              <span class="metric-card__care-name">${entry.displayName}</span>
              <span class="metric-card__care-count">${t('dashboard.metricDoses', { count: entry.openCount })}</span>
              ${nextText ? html`<span class="metric-card__care-next">${nextText}</span>` : nothing}
            </a>`;
          })}
        </div>
      </div>
    `;
  }
  return html`
    <a class="metric-card metric-card--tile${toneClass}" href=${safeUrl(tile.route)} data-route=${tile.route}>
      ${head}
      <span class="metric-card__value">${tile.value}</span>
      <span class="metric-card__note${noteClass}">${tile.note}</span>
    </a>
  `;
}

/**
 * Die Kachelreihe zeigt, was sonst NIRGENDS auf dem Schirm steht.
 *
 * @param {Set<string>} shown  die Modul-Ids, die in diesem Layout ein eigenes
 *                             sichtbares Widget haben.
 *
 * DER FILTER IST DIE GANZE AUSSAGE (Critique 2026-08-13, P1). Ohne ihn fuehrte
 * die Reihe mit `tasks` und `shopping` - beide in COCKPIT_COVERED_WIDGETS -,
 * und daneben mit `budget` und `birthdays`, die im Standard-Layout ihr eigenes
 * Widget haben. Gemessen waren alle vier Kacheln Echos von etwas, das im selben
 * Viewport schon stand. PRODUCT.md fuehrt das „ueberlastete Feature-Dashboard"
 * als Anti-Referenz, und eine Zahl zweimal auf einem Schirm ist deren reine
 * Form.
 *
 * Zwei Quellen der Doppelung, zwei Bedingungen:
 *   - das Cockpit fasst vier Domaenen schon zusammen (COCKPIT_COVERED_WIDGETS);
 *   - ein sichtbares Widget sagt seine Zahl selbst, ausfuehrlicher als eine
 *     Kachel es koennte.
 *
 * ES IST EIN FILTER, KEINE ZWEITE LISTE. Wer ein Widget ausblendet, bekommt
 * dessen Kachel - und wer es wieder einblendet, verliert sie. Die Reihe folgt
 * dem Layout, statt eine eigene Vorstellung davon zu pflegen.
 */
export function selectMetricTiles(data: MetricsData, currency: string, shown = new Set<string>(), sheetSpeaks = new Set<string>(), healthOptions?: { scope?: string }, targetPermissions: PermissionPayload | null = null) {
  const tiles = (METRIC_TILE_ORDER
    .filter((id) => isWidgetModuleEnabled(id, targetPermissions))
    .filter((id) => !COCKPIT_COVERED_WIDGETS.has(id))
    .filter((id) => !shown.has(id))
    .map((id) => metricTileFor(id, data, currency, sheetSpeaks, healthOptions))
    .filter(Boolean) as MetricTile[])
    .slice(0, METRIC_TILE_COUNT);

  // Weniger als zwei Kacheln sind keine Kachelreihe, sondern eine einsame
  // Karte - dann traegt das Modul-Widget die Zahl besser. Die geteilten
  // Ausgaben haben keines: ihre offene Forderung steht auch allein.
  return tiles.length > 1 || tiles[0]?.id === 'split-expenses' ? tiles : [];
}

/**
 * The height of each row of cards, `columns` wide. A card with care rows (#1951) makes its row
 * taller, and gives every card of the grid a fourth grid row (`:has()`, frame-and-grid.css).
 */
function metricRowHeights(tiles: MetricTile[], columns: number): number[] {
  const fourth = tiles.some((tile) => tile.careRows?.length) ? TILE_PARTS.metricCareGap : 0;
  const heights: number[] = [];
  for (let i = 0; i < tiles.length; i += columns) {
    const row = tiles.slice(i, i + columns);
    const figure = row.some((tile) => tile.value || tile.note) ? 0 : TILE_PARTS.metricFigure;
    const people = Math.max(...row.map((tile) => tile.careRows?.length ?? 0));
    const care = people ? TILE_PARTS.metricCareGap + people * TILE_PARTS.healthCareRow + (people - 1) * TILE_PARTS.healthCareGap : 0;
    heights.push(TILE_PARTS.metricCard - figure + fourth + care);
  }
  return heights;
}

/* Die AUSWAHL steht getrennt von der DARSTELLUNG, damit die Zusage pruefbar ist,
 * ohne ein Dokument zu bauen: was die Reihe zeigt, ist die Aussage - dass sie es
 * in einem <a> zeigt, ist ihre Form. */
export function renderMetricTiles(data: MetricsData, currency: string, shown = new Set<string>(), sheetSpeaks = new Set<string>(), size = '2x1', healthOptions?: { scope?: string }, targetPermissions: PermissionPayload | null = null) {
  const tiles = selectMetricTiles(data, currency, shown, sheetSpeaks, healthOptions, targetPermissions);
  if (!tiles.length) return nothing;
  /* Keine Karte, kein Kopf: vier Kacheln je Reihe breit, zwei schmal (U1 b).
   * SPALTEN UND HOEHE AUS EINER REGEL (U15, Review p11): das Stylesheet legte
   * Spalten nach Breite an (auto-fit, 160px) - eine 684px breite Reihe stand
   * in drei Spalten und zwei Kachelreihen, 308 statt 120px, im Anpassen-Modus
   * abgeschnitten. Jetzt bekommt es die Spaltenzahl von hier (`--metric-cols`,
   * dashboard.css ab 768px), und Name und Notiz stehen dort in einer Zeile:
   * die Kachel ist 119px hoch, wie breit sie auch ist. */
  const metricColumns = (s: string) => Math.min(tiles.length, tileColumns(s) >= 2 ? 4 : 2);
  const span = tileSpan((s: string) => {
    const rows = metricRowHeights(tiles, metricColumns(s));
    return { bare: true, body: rows.reduce((sum, row) => sum + row, (rows.length - 1) * TILE_PARTS.metricGap) };
  }, size);
  // Die Reihe war das einzige Widget ohne Ueberschrift: per H-Taste sprang man
  // an ihr vorbei, und ihre vier Zahlen hingen unter der vorigen Kachel. Die
  // Ueberschrift ist sr-only, weil jede Kachel ihr Modul schon sichtbar nennt -
  // ein Etikett „Kennzahlen" ueber einer Reihe, die sich selbst erklaert, waere
  // nur Kopfhoehe. Sie steht VOR der Reihe, nicht in ihr: `.metric-tiles` ist
  // selbst das Raster der Kacheln.
  return html`<h3 class="sr-only">${t('dashboard.metrics')}</h3>
    <div class="metric-tiles" ${span} style="--metric-cols: ${metricColumns(size)}">${tiles.map(renderMetricTile)}</div>`;
}
