import type { OverviewMemo } from '../state.ts';
import type { DashboardUser, WeatherPrefs, WidgetConfig } from '../widgets.ts';
import type { DashboardData } from '../layout.ts';
import type { WeatherData } from '../weather.ts';
import type { WallFit } from '../wall/program.ts';
import type { WallPerson } from '../wall/tick-off.ts';
import type { mountFirstSteps } from '/utils/first-steps.ts';
import type { gridHoleSuggestion } from '../tile-grid.ts';
import type { Markup } from '../markup.ts';
import type { PermissionPayload } from '/permissions.ts';

/** Target when an admin arranges a paired display's overview from Settings (#1833). */
interface DisplayTarget {
  id: number;
  name: string;
  permissions: PermissionPayload;
}

/** Ends the build of the overview early: a phase returns it where render() used to return. */
export const STOP = Symbol('stop');

/** The user the overview is drawn for: the shared user shape plus the fields the build reads. */
export interface SessionUser extends DashboardUser {
  /** Required by childDefaultFor(), which types its user as an OverviewMember. */
  color: string | null;
  role?: string | null;
  onboarding_pending?: boolean;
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

/** What `/preferences` says about the layout; without a field the default applies. */
interface StoredArrangement {
  dashboard_widgets?: WidgetConfig[] | null;
  dashboard_widgets_phone?: WidgetConfig[] | null;
  dashboard_today_glance?: boolean | null;
  dashboard_follows_default?: boolean;
}

/** The tile a grid hint suggests (null when the grid has no hole to fill). */
type GridHintPlan = { suggestion: NonNullable<ReturnType<typeof gridHoleSuggestion>> | null };

/** The skeleton's head state: whether the sheet is shown and its height in px. */
interface SessionHead {
  sheet: boolean;
  px: number;
}

/** The first-steps card handle that mountFirstSteps returns. */
type FirstStepsHandle = ReturnType<typeof mountFirstSteps>;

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
  /** Who may tick a task off on this wall; empty unless it is a paired display (#3475). */
  wallPeople: WallPerson[];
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
  /** Set when an admin edits a paired display's own overview (#1833). */
  displayTargetId: number | null;
  displayTarget: DisplayTarget | null;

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
  /** The preferences could not be read: what stands is the default, not a choice (#3599). */
  arrangementUnknown: boolean;
  takeArrangement: (prefs: StoredArrangement | null | undefined) => void;
  knowArrangement: () => Promise<boolean>;
  showSavedArrangement: () => void;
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
  refreshInFlight: Promise<boolean | void> | null;
  refreshAgain: boolean;
  refreshTimerId: ReturnType<typeof setInterval>;

  // The drawn state (draw.ts, customize.ts).
  drawnTiles: WidgetConfig[];
  drawnBodies: Map<string, Markup>;
  drawnCockpit: Markup;
  drawnVisibility: string;
  dashboardShellHtml: (cfg: WidgetConfig[], options?: { phoneCustomize?: boolean; followsPhoneDefault?: boolean }) => Markup;
  rebuildDashboard: (cfg: WidgetConfig[]) => void;
  refreshDashboardData: (options?: { onlyIfChanged?: boolean; interrupted?: () => boolean }) => Promise<boolean | void>;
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
