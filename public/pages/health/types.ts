/**
 * Types of the health page: the rows the health API answers with, the state of each
 * area and the page state. Rows follow the tables in server/migrations/baseline.sql
 * plus the fields the routes add (joins, derived values).
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import type { VitalUnitCount } from '/utils/health-vitals.ts';
import type { VitalSpan } from '/utils/health-vitals-window.ts';
import type { mountMasterDetail } from '/utils/master-detail.ts';
import type { createPageFab } from '/utils/fab.ts';

type Visibility = 'private' | 'family';

/** A household member as `/family/members` lists them; the person picker of every area. */
export interface HealthMember {
  id: number;
  display_name: string;
  color?: string | null;
  avatar_data?: string | null;
}

/** The signed-in person as the router hands them in. */
export interface HealthUser {
  id: number;
  display_name?: string;
  role?: string | null;
  access_scope?: string | null;
}

/** A measurement (health_vitals). */
export interface VitalRow {
  id: number;
  user_id: number;
  type: string;
  value_num: number | null;
  value_num2: number | null;
  value_num3: number | null;
  unit: string | null;
  measured_at: string;
  note: string | null;
  visibility: Visibility;
  created_at?: string;
  updated_at?: string;
}

/** A medication (medications). */
export interface MedicationRow {
  id: number;
  user_id: number;
  name: string;
  dosage_text: string | null;
  form: string | null;
  active: 0 | 1;
  /** Last day of intake (#1942), YYYY-MM-DD; null: no end. */
  end_date: string | null;
  prn: 0 | 1;
  stock_qty: number | null;
  stock_unit: string | null;
  refill_threshold: number | null;
  /** The usual amount of one as-needed dose (migration 148). */
  prn_dose_qty: number | null;
  note: string | null;
  visibility: Visibility;
  created_at?: string;
  updated_at?: string;
}

/** A plan of a medication (medication_schedules). */
export interface MedicationScheduleRow {
  id: number;
  medication_id: number;
  time_of_day: string;
  days_mask: number | null;
  dose_qty: number | null;
  start_date: string | null;
  end_date: string | null;
  active: 0 | 1;
}

/** A logged dose (medication_logs). */
export interface MedicationLogRow {
  id: number;
  medication_id: number;
  schedule_id: number | null;
  scheduled_at: string | null;
  status: string;
  taken_at: string | null;
  dose_qty: number | null;
  note: string | null;
  created_at?: string;
}

/** An entry of GET /health/logs (#2879): the row plus the server's verdict. */
export interface MedicationHistoryRow extends MedicationLogRow {
  missed: boolean;
}

/** The intake log as far back as it has been paged (#2879). */
export interface MedLogHistory {
  personId: number | null;
  rows: MedicationHistoryRow[];
  /** Cursor of the next older page; null: nothing older. */
  next: string | null;
  loaded: boolean;
  loading: boolean;
  error: boolean;
  /** The disclosure is open: every draw makes fresh nodes. */
  open: boolean;
  /** Set while a re-read is running: how many entries it has to bring back. */
  depth?: number;
}

/** A value of a lab report (health_lab_results). */
export interface LabResultRow {
  id?: number;
  report_id?: number;
  analyte: string;
  value_num: number | null;
  unit: string | null;
  ref_low: number | null;
  ref_high: number | null;
  flag: string | null;
}

/** A document attached to a lab report; null without the right to read documents (#1358). */
export interface LabAttachment {
  document_id?: number | null;
  name?: string | null;
  original_name?: string | null;
}

/** A lab report with its values (health_lab_reports + results). */
export interface LabReportRow {
  id: number;
  user_id: number;
  report_date: string;
  lab_name: string | null;
  note: string | null;
  visibility: Visibility;
  results: LabResultRow[];
  attachments?: LabAttachment[] | null;
}

/** A training (health_activities). */
export interface ActivityRow {
  id: number;
  user_id: number;
  type: string;
  duration_min: number | null;
  distance_km: number | null;
  intensity: string | null;
  calories: number | null;
  performed_at: string;
  note: string | null;
  visibility: Visibility;
}

/** A kind of prevention (health_prevention_types). */
interface PreventionTypeRow {
  id: number;
  name: string;
  kind: string;
  default_interval_months: number | null;
  icon: string;
  sort_order: number;
}

/** A prevention record (health_prevention_records). */
export interface PreventionRecordRow {
  id: number;
  user_id: number;
  type_id: number | null;
  name: string | null;
  given_on: string;
  dose_number: number | null;
  batch: string | null;
  provider: string | null;
  note: string | null;
  interval_months: number | null;
  next_due_on: string | null;
  reminder_offset_days: number | null;
  visibility: Visibility;
  /** Days until due, negative when overdue; set on the due list (services/prevention-due.js). */
  days_left?: number;
}

/** A nutrition entry (health_nutrition_entries). */
export interface NutritionEntryRow {
  id: number;
  user_id: number;
  consumed_at: string;
  meal_type: string | null;
  title: string;
  energy_kcal: number | null;
  fat_g: number | null;
  saturated_fat_g: number | null;
  carbs_g: number | null;
  sugar_g: number | null;
  protein_g: number | null;
  salt_g: number | null;
  fiber_g: number | null;
  note: string | null;
  visibility: Visibility;
}

/** A period (cycle_periods). */
export interface CyclePeriodRow {
  id: number;
  user_id: number;
  start_date: string;
  end_date: string | null;
  note: string | null;
  visibility: Visibility;
}

/** A day log of the cycle (cycle_day_logs plus its symptoms and feelings). */
export interface CycleDayLogRow {
  id: number;
  user_id: number;
  log_date: string;
  flow: string | null;
  mood: string | null;
  note: string | null;
  visibility: Visibility;
  basal_temp: number | null;
  basal_temp_unit: string | null;
  cervix_mucus: string | null;
  lh_test: string | null;
  pregnancy_test: string | null;
  intimacy: string | null;
  /** The route joins them in (cycle_day_log_symptoms). */
  symptoms: Array<{ key: string; intensity: number | null }>;
  /** The route joins them in (cycle_day_log_feelings). */
  feelings: string[];
}

/** The cycle settings of a person (cycle_settings). */
export interface CycleSettingsRow {
  cycle_length_avg: number | null;
  period_length_avg: number | null;
  luteal_length: number;
  track_fertility: 0 | 1;
  default_visibility?: Visibility;
}

/** What every area holds: whose data, the loading state and its root. */
export interface AreaState {
  meId: number | null;
  personId: number | null;
  members: HealthMember[];
  loaded: boolean;
  error: unknown;
  root: HTMLElement | null;
}

export interface VitalsState extends AreaState {
  /** The loaded periods plus the newest readings per type, not the whole history. */
  rows: VitalRow[];
  /** Readings per type and unit over the whole history (server). */
  unitCounts: VitalUnitCount[] | null;
  /** The days `rows` holds completely, and whose; null: nothing to load. */
  spans: VitalSpan[] | null;
  loadedPerson: number | null;
  /** The period whose load failed (`vitalPeriodKey`) and why; what was held before stays. */
  periodError: { key: string; error: unknown } | null;
  /** Counts full loads: an answer to an older one is dropped. */
  gen: number;
  /** Deletes sent since the last read of the newest readings. */
  deletedSince: number;
  range: string;
  anchor: string;
  selectedType: string;
  sheetType: string | null;
  moreExpanded: boolean;
}

export interface MedsState extends AreaState {
  list: MedicationRow[];
  schedulesByMed: Record<number, MedicationScheduleRow[]>;
  logsByMed: Record<number, MedicationLogRow[]>;
  adherenceDays: number;
  history: MedLogHistory;
}

export interface LabsState extends AreaState {
  reports: LabReportRow[];
  selectedReportId: number | null;
  trendAnalyte: string | null;
}

export interface ActivityState extends AreaState {
  rows: ActivityRow[];
  anchor: string;
}

export interface PreventionState extends AreaState {
  types: PreventionTypeRow[];
  records: PreventionRecordRow[];
  due: PreventionRecordRow[];
}

export interface NutritionState extends AreaState {
  entries: NutritionEntryRow[];
  summary: Record<string, unknown> | null;
}

export interface CycleState extends AreaState {
  periods: CyclePeriodRow[];
  logs: CycleDayLogRow[];
  settings: CycleSettingsRow | null;
  anchor: string;
  likelihoodSymptom: string | null;
}

export interface OverviewState extends AreaState {
  vitals: VitalRow[];
  vitalUnits: VitalUnitCount[] | null;
  meds: MedicationRow[];
  schedulesByMed: Record<number, MedicationScheduleRow[]>;
  logsByMed: Record<number, MedicationLogRow[]>;
  cyclePeriods: CyclePeriodRow[];
  cycleLogs: CycleDayLogRow[];
  cycleSettings: CycleSettingsRow | null | undefined;
  exportRange: { from: string | null; to: string | null };
  moreExpanded: boolean;
}

/** The first round of the area statuses: still waiting on its loads, and on the overview? */
interface StatusRevealRound {
  loading: boolean;
  overview: boolean;
}

/** Module state of the page (state.ts). */
export interface HealthPageState {
  _container: HTMLElement | null;
  cycleEnabled: boolean;
  fastingEnabled: boolean;
  visibilityDefaults: Record<string, Visibility>;
  careFor: number[];
  _fab: ReturnType<typeof createPageFab> | null;
  fastingIntent: { canStart: boolean; start: (() => void) | null };
  _fabSlotKey: string;
  md: ReturnType<typeof mountMasterDetail> | null;
  _panelsHost: HTMLElement | null;
  _activeArea: string | null;
  /** The area asked for last; the narrow level change applies it a frame later. */
  _wantedArea: string | null;
  _overviewScroll: number;
  _pushedFromOverview: boolean;
  _detailHead: HTMLElement | null;
  _priorityPending: boolean;
  _priorityHeight: number;
  _hoistObserver: MutationObserver | null;
  _hoistQueued: boolean;
  _statusGen: number;
  _statusesRequested: boolean;
  _statusRevealPending: boolean;
  _statusReveal: StatusRevealRound | null;
  _statusRevealTimer: ReturnType<typeof setTimeout> | 0;
  healthUser: HealthUser | null;
  _phoneQuery: MediaQueryList | null;
  prnTicker: number | null;
  cycleTodayMedia: MediaQueryList | null;
}

/** Functions of a higher part that a lower part calls; index.ts installs them. */
export interface HealthHooks {
  reloadVitals: (() => Promise<void>) | null;
  reloadVitalsAfterSave: ((savedType: string) => Promise<void>) | null;
  deleteVitalWithUndo: ((id: number) => void) | null;
  renderVitalsShell: (() => void) | null;
  retryVitals: (() => Promise<void>) | null;
  reloadMedViews: (() => Promise<void>) | null;
  reloadMeds: (() => Promise<void>) | null;
  renderMedsShell: (() => void) | null;
  reloadLabs: (() => Promise<void>) | null;
  refreshLabs: (() => Promise<void>) | null;
  renderLabsShell: (() => void) | null;
  reloadActivity: (() => Promise<void>) | null;
  renderActivityShell: (() => void) | null;
  reloadPrevention: (() => Promise<void>) | null;
  renderPreventionShell: (() => void) | null;
  reloadNutrition: (() => Promise<void>) | null;
  renderNutritionShell: (() => void) | null;
  reloadCycle: (() => Promise<void>) | null;
  renderCycleShell: (() => void) | null;
  reloadOverview: (() => Promise<void>) | null;
  renderOverviewShell: (() => void) | null;
}
