/**
 * Types of the housekeeping page: the rows the housekeeping API answers with
 * (server/openapi/paths/housekeeping.js) as far as the page reads them, and the page state.
 * Ids are numbers, days are day keys (YYYY-MM-DD), months are month keys (YYYY-MM), times are
 * ISO instants; amounts are numbers and null where the reader may not see them (#1265,
 * `canSeeHousekeepingAmounts`). SQLite flags arrive as 0/1 or as booleans.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

type Flag = boolean | 0 | 1;

type RateType = 'daily' | 'hourly' | 'none';
type PaymentSchedule = 'per_visit' | 'monthly' | string;
export type HousekeepingTab = 'dashboard' | 'tasks' | 'reports' | 'staff';

/** A check-in of a worker (`current_session` is the open one, `today_session` today's, #1133). */
interface WorkSession {
  id?: number;
  check_in: string;
  check_out?: string | null;
}

/** A housekeeping staff profile of /housekeeping/workers. */
export interface HousekeepingWorker {
  id: number;
  display_name: string;
  username?: string | null;
  email?: string | null;
  phone?: string | null;
  notes?: string | null;
  birth_date?: string | null;
  birth_year_unknown?: Flag;
  calendar_color?: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
  rate_type?: RateType | null;
  daily_rate?: number | null;
  hourly_rate?: number | null;
  payment_schedule?: PaymentSchedule | null;
  current_session?: WorkSession | null;
  today_session?: WorkSession | null;
}

/** A visit of /housekeeping/visits; the `can_*` fields say what the server grants for it (#1135). */
export interface HousekeepingVisit {
  id: number;
  worker_id: number;
  worker_name?: string | null;
  worker_avatar_color?: string | null;
  worker_avatar_data?: string | null;
  check_in: string;
  check_out?: string | null;
  minutes_worked?: number | null;
  rate_type?: RateType | null;
  daily_rate?: number | null;
  hourly_rate?: number | null;
  extras?: number | null;
  total_amount?: number | null;
  payment_schedule?: PaymentSchedule | null;
  paid_at?: string | null;
  payment_task_id?: number | null;
  calendar_event_id?: number | null;
  has_receipt?: Flag;
  receipt_document_id?: number | null;
  receipt_document_name?: string | null;
  can_edit?: boolean;
  can_delete?: boolean;
  can_mark_paid?: boolean;
  can_mark_unpaid?: boolean;
}

/** Sums of a visit report; null where the reader may not see amounts. */
export interface VisitTotals {
  paid?: number | null;
  pending?: number | null;
}

/** The visit report of one month (/housekeeping/visits?month=). */
export interface VisitReport {
  month?: string;
  visits: HousekeepingVisit[];
  totals: VisitTotals;
}

/** A decaying chore of /housekeeping/decay-tasks. */
export interface HousekeepingTask {
  id: number;
  name: string;
  area?: string | null;
  frequency_days?: number | null;
  last_completed?: string | null;
  urgency_status?: string | null;
}

/** A chore template of /housekeeping/task-templates. */
export interface TaskTemplate {
  key: string;
  frequency_days?: number | null;
  [field: string]: unknown;
}

/** One month of the payment chart. */
interface MonthlyPayment {
  month: string;
  total: number;
  pending: number;
}

/** The dashboard numbers of /housekeeping/dashboard. */
export interface HousekeepingDashboard {
  visits_this_month?: number;
  finished_tasks_this_month?: number;
  pending_tasks?: number;
  pending_payments?: number | null;
  monthly_payments?: MonthlyPayment[] | null;
}

/** The data state of the page (state.ts). */
export interface HousekeepingPageState {
  tab: HousekeepingTab;
  dashboard: HousekeepingDashboard | null;
  tasks: HousekeepingTask[];
  reports: HousekeepingVisit[];
  visitReport: VisitReport | null;
  reportMonth: string | null;
  currentMonth: string | null;
  recentVisits: HousekeepingVisit[];
  templates: TaskTemplate[];
  worker: HousekeepingWorker | null;
  workers: HousekeepingWorker[];
  workerAvatar: string | null | undefined;
  /** A worker id; the staff tab writes the `data-select-worker` string of the chosen row. */
  selectedStaffId: number | string | null;
  staffLogMonth: string;
  staffVisits: HousekeepingVisit[];
  currency: string;
  canManageWorkers: boolean;
}

/** The module fields of the page more than one render reads or writes (state.ts). */
export interface HousekeepingModuleState {
  loadDataSeq: number;
  fab: HTMLButtonElement | null;
  pendingTaskDeletes: Set<string>;
  reportPeriodMedia: MediaQueryList | null;
  reportPeriodMediaHandler: ((event: MediaQueryListEvent) => void) | null;
  reportMonthRequest: number;
  reportFetchSeq: number;
  appliedReportSeq: number;
  reportStepInFlight: number;
}

/** Functions of a higher part a lower part calls (state.ts); index.ts installs them. */
export interface HousekeepingHooks {
  renderTasks: (content: HTMLElement) => void;
  openTaskCreateModal: (content: HTMLElement) => void;
  openTaskEditModal: (task: HousekeepingTask, content: HTMLElement) => void;
  openVisitEditModal: (visit: HousekeepingVisit, content: HTMLElement | null, options?: { onDone?: (content: HTMLElement) => unknown }) => void;
  openVisitReportModal: (visit: HousekeepingVisit, content?: HTMLElement | null, options?: { onRefresh?: (() => unknown) | null }) => void;
  openStaffModal: (worker: HousekeepingWorker | null, content: HTMLElement | null, options?: { afterSave?: () => unknown }) => void;
  renderCurrentTab: (container: HTMLElement, options?: { direction?: number | string | null }) => void;
}
