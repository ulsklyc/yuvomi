import type { OverviewMemo } from '../state.ts';
import type { DashboardUser, WeatherPrefs, WidgetConfig } from '../widgets.ts';
import type { DashboardData } from '../layout.ts';
import type { WeatherData } from '../weather.ts';
import type { WallFit } from '../wall/program.ts';
import type { mountFirstSteps } from '/utils/first-steps.js';
import type { gridHoleSuggestion } from '../tile-grid.ts';
import type { wireFastingWidget } from '../tiles/health.ts';

/** Ends the build of the overview early: a phase returns it where render() used to return. */
export const STOP = Symbol('stop');

/** The user the overview is drawn for: the shared user shape plus the fields the build reads. */
export interface SessionUser extends DashboardUser {
  /** Required by childDefaultFor(), which types its user as an OverviewMember. */
  color: string | null;
  role?: string | null;
  onboarding_pending?: boolean;
}

/** The cycle slice (owner-only, loaded by ensureCycleSlice): periods and settings as the API returns them. */
export interface CycleSlice {
  periods: unknown[];
  settings: unknown;
}

/** The schedule slice of today (loaded by loadScheduleSlice). */
export interface ScheduleSlice {
  entries: unknown[];
  hasTypes: boolean;
  people: unknown[];
}

/** The waste slice: the next pickup per type, and whether a source needs a refresh. */
export interface WasteSlice {
  items: unknown[];
  needsRefresh: boolean;
}

/**
 * The data of the overview: the `/dashboard` payload as the tiles read it (DashboardData) plus
 * the slices the build loads on top of it. The index signature keeps it assignable to the
 * `Record<string, unknown>` shapes the signature and the memo read from.
 */
export type SessionData = DashboardData & {
  [block: string]: unknown;
  pendingReminders?: unknown[];
};

/** The fasting block as wireFastingWidget takes it (its interface is not exported). */
export type FastingData = NonNullable<Parameters<typeof wireFastingWidget>[2]>;

/** The tile a grid hint suggests (null when the grid has no hole to fill). */
export type GridHintPlan = { suggestion: NonNullable<ReturnType<typeof gridHoleSuggestion>> | null };

/** The skeleton's head state: whether the sheet is shown and its height in px. */
export interface SessionHead {
  sheet: boolean;
  px: number;
}

/** The first-steps card handle that mountFirstSteps returns. */
export type FirstStepsHandle = ReturnType<typeof mountFirstSteps>;

/** mountFirstSteps() as its JSDoc describes it: `before` is the child of `host` the card goes in front of (inferred from its `= null` default, the parameter type lacks it). */
export type MountFirstSteps = (
  host: Element | null,
  options: { user: SessionUser | null; wall: boolean; before: Element | null; t: (key: string) => string; navigate: (path: string) => void },
) => FirstStepsHandle;

/** confirmModal() as its JSDoc describes it: the inferred type of its destructured parameter carries only `danger` and `detail: null`. */
export type ConfirmModal = (
  message: string,
  options?: { confirmLabel?: string; cancelLabel?: string; danger?: boolean; detail?: string | null; onConfirm?: () => unknown },
) => Promise<boolean>;

/** wireNoteCategoryOverflow() as it behaves: the two formatters are functions (their `= String` defaults type them as StringConstructor); it returns its disposer. */
export type WireNoteCategoryOverflow = (
  root: ParentNode,
  formatCount: (count: number) => string,
  formatMoreAction: (count: number) => string,
) => () => void;

/**
 * Everything one build of the overview shares between its phases and features: the
 * arguments of render() and the state of the build. render() creates the object with its
 * arguments; the installers and the phases add the rest, so most members are set after
 * the object exists.
 */
export interface OverviewSession {
  // Arguments of render().
  container: HTMLElement;
  user: SessionUser | null;
  routeSignal: AbortSignal | null;
  render: (container: HTMLElement, options?: { user?: SessionUser | null; signal?: AbortSignal | null }) => Promise<void>;

  // The build's lifecycle (start.ts phase1).
  controller: AbortController;
  signal: AbortSignal;
  wallMode: boolean;
  memo: OverviewMemo | null;
  head: SessionHead | null;
  mountSteps: () => FirstStepsHandle;
  firstSteps: FirstStepsHandle;
  rerender: () => Promise<void>;
  wallFit: WallFit;
  refreshAfterSheet: () => Promise<void>;
  overviewRequest: (query: string) => string;
  isCustomizing: boolean;
  canPublish: boolean;

  // The loaded data (start.ts phase2, refresh.ts, slices.ts).
  data: SessionData;
  weather: WeatherData | null;
  weatherPrefs: WeatherPrefs | null;
  weatherAutoLocate: boolean;
  screensaverEnabled: boolean;
  currency: string;
  visibleMealTypes: readonly string[];
  loadFailed: boolean;
  loadErrorStatus: number | null;
  lastLoadedAt: Date | null;
  freshAt: Date | null;
  freshDay: string | null;
  markLoaded: (day: string, options?: { partial?: boolean }) => void;
  rememberOverview: () => void;
  phoneVisibleIds: Set<string>;
  replayTour: boolean;
  dayFingerprint: string;
  followDayBoundaries: () => void;

  // The layout and its saved state (config.ts).
  widgetConfig: WidgetConfig[];
  savedWidgetConfig: WidgetConfig[];
  glanceVisible: boolean;
  savedGlanceVisible: boolean;
  followsDefault: boolean;
  phoneWidgetConfig: WidgetConfig[] | null;
  savedPhoneWidgetConfig: WidgetConfig[] | null;
  desktopWidgetConfig: WidgetConfig[] | null;
  followsPhoneDefault: boolean;
  persistWidgetConfig: (nextConfig: WidgetConfig[]) => Promise<void>;
  saveDashboardConfig: () => Promise<void>;
  cancelDashboardConfig: () => void;
  resetPhoneConfig: () => Promise<void>;
  requestCancelDashboardConfig: () => Promise<void>;
  resetDashboardConfig: () => Promise<void>;
  publishHouseholdDefault: () => Promise<void>;

  // The slices (slices.ts).
  ensureCycleSlice: () => Promise<void>;
  ensureScheduleSlice: () => Promise<void>;
  ensureWasteSlice: () => Promise<void>;
  reloadIfQueryChanged: (previousQuery: string) => Promise<void>;

  // The leave guard, the observers and the edit wiring (start.ts phase3, customize.ts).
  confirmDiscardCustomize: () => Promise<boolean>;
  syncLeaveGuard: () => void;
  releaseLeaveGuard: (() => void) | null;
  gridHintObserver: ResizeObserver | null;
  rowFillObserver: ResizeObserver | null;
  tileSizeObserver: ResizeObserver | null;
  headSizeObserver: ResizeObserver | null;
  pendingHint: number;
  editWiring: AbortController | null;
  disposeNoteCategories: () => void;
  disposeFastingClock: () => void;
  focusAfterRebuild: string[] | null;
  renderedCustomizing: boolean | null;
  quietScrollTop: number | null;
  refreshInFlight: Promise<void> | null;
  refreshAgain: boolean;
  refreshTimerId: ReturnType<typeof setInterval>;

  // The drawn state (draw.ts, customize.ts).
  drawnTiles: WidgetConfig[];
  drawnBodies: Map<string, string>;
  drawnCockpit: string;
  drawnVisibility: string;
  dashboardShellHtml: (cfg: WidgetConfig[], options?: { phoneCustomize?: boolean; followsPhoneDefault?: boolean }) => string;
  rebuildDashboard: (cfg: WidgetConfig[]) => void;
  refreshDashboardData: (options?: { onlyIfChanged?: boolean }) => Promise<void>;
  closeLeavingRows: (cfg: WidgetConfig[]) => Promise<void>;

  // The grid (grid.ts).
  wireRowFill: () => void;
  planGridHint: (grid: HTMLElement) => GridHintPlan | null;
  applyGridHint: (grid: HTMLElement, plan: GridHintPlan | null) => void;
  syncGridHint: (grid: HTMLElement) => void;
  applyGridHintAfterPaint: (grid: HTMLElement, plan: GridHintPlan | null) => void;

  // The customize mode (customize.ts).
  patchCustomize: (options?: { focus?: string[] }) => void;
  wireFreshTiles: (shell: Element, wrappers: HTMLElement[]) => void;
  wireDashboardEditMode: () => void;
}
