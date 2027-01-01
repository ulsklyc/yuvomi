/**
 * Types of the tasks page: the rows the tasks API answers with and the page state.
 * Rows follow the response schemas in server/openapi/schemas/tasks.ts (Task, TaskListItem,
 * TaskDetail) with the shared task fields of server/openapi/schemas/helpers.ts.
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import type { mountMasterDetail } from '/utils/master-detail.ts';
import type { makeSortable } from '/utils/sortable.ts';

/** The options of `makeSortable`: the JSDoc there hangs on the parameter `opts`, not on the pattern. */
export type SortableOptions = Parameters<typeof makeSortable>[1] & {
  handle?: string;
  draggable?: string;
  filter?: string;
  group?: string;
  onEnd?: (evt: any) => unknown;
};

/** A column of the board: its status, its heading and the colour of the heading. */
export interface KanbanCol {
  status: string;
  label: string;
  colorVar: string;
}

/** A person a task is assigned to (AssignedPerson). */
interface AssignedPerson {
  id: number;
  display_name?: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
  [key: string]: unknown;
}

/** A subtask in the short form of the list (TaskSubtaskSummary) or in full (Task). */
interface Subtask {
  id: number;
  title: string;
  status: string;
  [key: string]: any;
}

/**
 * A task as the page holds it: a row of GET /tasks (TaskListItem), a single task of
 * GET /tasks/{id} (TaskDetail) or an answer of a write (Task, TaskUpdated). The fields the
 * page reads are named; the rest of the row stays open.
 */
export interface Task {
  id: number;
  title: string;
  description?: string | null;
  category?: string | null;
  priority?: string | null;
  status: string;
  start_date?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  assigned_to?: number | null;
  created_by?: number | null;
  parent_task_id?: number | null;
  is_recurring?: number | boolean | null;
  recurrence_rule?: string | null;
  recurrence_from_completion?: number | boolean | null;
  recurrence_origin_id?: number | null;
  recurrence_series_id?: number | null;
  points?: number | null;
  visibility?: string | null;
  countdown?: number | boolean | null;
  is_routine?: number | boolean | null;
  area_id?: number | null;
  /** Routines only: the newest completion of the series, or null. */
  last_completion?: { completed_at: string; person_name: string | null; source: string | null } | null;
  locked?: number | boolean | null;
  sort_order?: number | null;
  archived_at?: string | null;
  created_at?: string;
  updated_at?: string;
  external_source?: string | null;
  external_rrule?: string | null;
  assigned_name?: string | null;
  assigned_color?: string | null;
  assigned_users?: AssignedPerson[];
  tags?: string[];
  rotation_mode?: string | null;
  rotation_pool?: number[] | null;
  rotation_next_user?: number | null;
  subtask_total?: number;
  subtask_done?: number;
  subtasks?: Subtask[];
  document_count?: number | null;
  synced_list?: SyncedList | null;
  has_reminder?: boolean | number | null;
  [key: string]: any;
}

/** A household routine area (GET /tasks/routine-areas, #2400). */
interface RoutineArea {
  id: number;
  name: string;
  sort_order: number;
  created_at?: string;
}

/** A task category of the household (GET /tasks/meta/options). */
export interface TaskCategory {
  key: string;
  name?: string;
  label?: string;
  sort_order?: number | null;
  [key: string]: unknown;
}

/** A tag with its use count, for the filter sheet and the suggestions (#586). */
interface TagCount {
  tag: string;
  count: number;
}

/** A CalDAV reminder list (GET /tasks/synced-lists); the account only where the name alone is not enough. */
interface SyncedList {
  id: number;
  name: string;
  account_name: string | null;
}

/** A household member or an account the page offers as a person. */
export interface TaskUser {
  id: number;
  display_name: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
  [key: string]: any;
}

/** The filters of the list. */
export interface TaskFilters {
  status: string[];
  priority: string[];
  assigned_to: Array<number | string>;
  category: string[];
  tags: string[];
  /** Reminder lists a synced task comes from (#3800), by id. Absent in sets saved before it. */
  synced_list?: string[];
  /** Who created the task (#2451): one person or none, not a list. */
  creator?: number | null;
  [key: string]: Array<number | string> | number | null | undefined;
}

/** The history view: the loaded entries and the cursor of the next page. */
interface TaskHistoryState {
  entries: any[];
  hasMore: boolean;
  cursor: { before_at: string; before_id: number | string } | null;
  userId: number | string | null;
  loading: Promise<unknown> | null;
  error: unknown;
  /** Length of the statistics range in days (#1753). */
  days?: number;
  stats?: TaskStats | null;
  statsError?: unknown;
}

/** GET /tasks/stats. */
interface TaskStats {
  counts: { open: number; in_progress: number; done: number };
  days: Array<{ date: string; count: number }>;
}

/** The data state of the tasks page (`state`, the name the tests reach). */
export interface TaskPageState {
  tasks: Task[];
  loadError: unknown;
  user: any;
  users: TaskUser[];
  categories: TaskCategory[];
  routineAreas: RoutineArea[];
  allTags: TagCount[];
  /** Lists the reader sees a task from; empty in a household without a sync (#3800). */
  syncedLists: SyncedList[];
  metaStale: { users: boolean; categories: boolean; tags: boolean; syncedLists?: boolean };
  defaultPoints: number;
  currentUserId: number | null;
  isAdmin: boolean;
  displayPeople: TaskUser[];
  filters: TaskFilters;
  groupMode: string;
  viewMode: string;
  routineView: 'turn' | 'area';
  history: TaskHistoryState;
  showFuture: boolean;
  subtasksExpandedByDefault: boolean;
  defaultSyncTarget: string;
  defaultVisibility?: string;
  showCreator: boolean;
  defaultLocked?: boolean;
  expandedTasks: Set<number>;
  collapsedGroups: Set<string>;
  collapsedKanbanCols: Set<string>;
  filterSheet: any;
  bulkSelectMode: boolean;
  selectedTaskIds: Set<number>;
  searchQuery: string;
  dueToday: boolean;
  dueTodayWidened: boolean;
}

/** A group whose order is being saved, and the group and page the next save reads. */
export interface TaskOrderRun {
  again: boolean;
  groupEl: HTMLElement;
  container: HTMLElement;
  /** The ranks the server knows: before the first move, then from each of its answers. */
  saved: Map<number, number | null>;
  done: Promise<unknown> | null;
}

/** The module state that more than one part reads or writes (the lets of tasks.js). */
export interface TaskModuleState {
  taskDocuments: any;
  modalTags: string[];
  kanbanPage: string | null;
  kanbanPagerObserver: IntersectionObserver | null;
  kanbanSortables: any[];
  taskSortables: any[];
  orderEpoch: number;
  orderRuns: Map<string, TaskOrderRun>;
  viewSwitchSeq: number;
  composeSubtaskFor: number | null;
  taskMd: ReturnType<typeof mountMasterDetail> | null;
  pageSignal: AbortSignal | null;
  paneTaskSig: string | null;
  paneRepaintDue: boolean;
}

/** The calls from a lower part up into a higher one; index.ts installs them (`taskHooks`). */
export interface TaskHooks {
  archiveTaskIds: ((taskIds: number[], container: HTMLElement) => Promise<unknown>) | null;
  loadTasks: ((container: HTMLElement | null, renderOpts?: { paneQuiet?: boolean }) => Promise<void>) | null;
  openTaskSheet: ((id: number | string, container: HTMLElement, signal?: AbortSignal | null) => Promise<void>) | null;
  openTaskView: ((task: Task, reminder: object | object[] | null, container: HTMLElement, options?: { pane?: HTMLElement | null }) => unknown) | null;
  render: ((container: HTMLElement, context?: { user?: any; signal?: AbortSignal | null }) => Promise<void>) | null;
  renderFilters: ((container: HTMLElement) => void) | null;
  renderTaskList: ((container: HTMLElement, options?: { paneQuiet?: boolean; quietDraw?: ((draw: () => void) => void) | null }) => unknown) | null;
  updateBulkActionsBar: ((container: HTMLElement) => void) | null;
}
