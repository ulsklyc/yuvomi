/**
 * Types of the waste page: the rows the waste API answers with (server/openapi/paths/waste.js)
 * as far as the page reads them, and the page state. Ids are numbers, days are day keys
 * (YYYY-MM-DD); SQLite flags arrive as 0/1 or as booleans.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

type Flag = boolean | 0 | 1;

/** What the page reads of a failed request (ApiError of /api.js): the reason the server names. */
export interface ApiErrorLike {
  data?: { reason?: string; params?: Record<string, unknown> } | null;
}

/** A waste type of /waste/types. */
export interface WasteType {
  id: number;
  name: string;
  icon: string | null;
  color: string;
  archived?: Flag;
  sort_order: number;
}

type RecurrenceKind = 'weekly' | 'monthly_fixed_day' | 'monthly_ordinal_weekday';

/** A pickup schedule of /waste/schedules. `weekdays` is `MO,TH` (weekly) or one code (ordinal). */
export interface WasteSchedule {
  id: number;
  type_id: number;
  recurrence_kind: RecurrenceKind;
  weekdays?: string | null;
  month_day?: number | null;
  interval: number;
  anchor_date: string;
  valid_until?: string | null;
  active: Flag;
}

/** Where one occurrence comes from: a schedule, a one-off pickup or an imported event. */
interface OccurrenceOrigin {
  kind: 'schedule' | 'one_off' | 'import';
  schedule_id?: number;
  original_date?: string | null;
  one_off_id?: number;
}

/** A resolved, coalesced occurrence of /waste/occurrences. */
export interface WasteOccurrence {
  key: string;
  type_id: number;
  type_name?: string | null;
  type_icon?: string | null;
  type_color?: string | null;
  date_key: string;
  moved?: boolean;
  coalesced?: boolean;
  origins: OccurrenceOrigin[];
}

/** The mapping of one source label onto waste types. */
export interface SourceMapping {
  id: number;
  original_label: string;
  type_ids?: number[] | null;
}

/** An import source of /waste/sources (the list, and with `mappings` the detail). */
export interface WasteSource {
  id: number;
  kind: 'file' | 'url';
  name: string;
  url?: string | null;
  coverage_start?: string | null;
  coverage_end?: string | null;
  last_success_at?: string | null;
  last_error?: string | null;
  last_error_reason?: string | null;
  last_error_params?: Record<string, unknown> | null;
  needs_mapping?: Flag;
  needs_refresh?: Flag;
  mappings: SourceMapping[];
}

/** A one-off pickup of /waste/pickups. */
export interface WastePickup {
  id: number;
  type_id: number;
  date: string;
  note?: string | null;
}

/** A label of an import preview. */
export interface ImportLabel {
  normalized_label: string;
  original_label: string;
  count: number;
  remembered_ignored?: boolean;
  remembered_type_ids?: number[] | null;
  suggested_type_id?: number | null;
}

/** A diagnostic of an import preview; `blocking` ones need an explicit skip. */
export interface ImportDiagnostic {
  severity: 'blocking' | 'info';
  event_key: string;
  code: string;
  name?: string;
  count?: number;
}

/** /waste/import/preview and .../reimport/preview. */
export interface ImportPreview {
  unchanged?: boolean;
  counts: { events: number; candidates: number };
  diagnostics: ImportDiagnostic[];
  labels: ImportLabel[];
  digest: string;
  expected_version?: number;
}

/** The decision of one label row of the import assistant. */
export interface LabelRowChoice {
  normalized_label: string;
  typeIds?: number[];
  createNew?: boolean;
  newTypeName?: string;
}

/** One entry of /waste/import/commit's `mappings`. */
export interface MappingDecision {
  normalized_label: string;
  ignored?: true;
  type_ids?: number[];
  new_type?: { name: string };
}

/** One entry of a mapping profile preview. */
export interface MappingProfileEntry {
  status: string;
  original_label?: string | null;
  pattern: string;
  type_name: string;
}

/** A personal reminder setting of /waste/reminder-settings. */
export interface ReminderSetting {
  type_id: number;
  type_name: string;
  enabled: Flag;
  offset_days: number;
  delivery_time: string;
}


/** The data state of the page (state.ts). */
export interface WastePageState {
  types: WasteType[];
  schedules: WasteSchedule[];
  occurrences: WasteOccurrence[];
  sources: WasteSource[];
  loading: boolean;
  /** One load came through: a later failure keeps that data instead of the load error. */
  loaded: boolean;
  error: unknown;
  upcomingExpanded: boolean;
}

/** The module state more than one part reads or writes (state.ts). */
export interface WasteModuleState {
  _container: HTMLElement | null;
  _pageController: { signal: AbortSignal; abort(): void } | null;
}

/** Functions of a higher part a lower part calls (state.ts); index.ts installs them. */
export interface WasteHooks {
  reloadAndRender: (options?: { warn?: boolean }) => Promise<void>;
  openImportWizard: (source?: WasteSource | null) => void;
  openTypeModal: (type?: WasteType | null) => void;
  openScheduleModal: (type: WasteType | null, schedule?: WasteSchedule | null) => void;
}
