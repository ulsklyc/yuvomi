/**
 * The rows the birthdays API answers with and the state of the birthdays page. Types only: every
 * part imports them with `import type`, which leaves nothing at run time.
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import type { mountMasterDetail } from '/utils/master-detail.ts';
import type { wirePageSearch } from '/utils/page-search.ts';
import type { YearlyDayKind } from '/shared/yearly-day-kinds.ts';

/** A household member a birthday matters to (#2233). */
interface BirthdayPerson {
  id: number;
  display_name?: string | null;
  color?: string | null;
  avatar_data?: string | null;
}

/** A selectable household member from GET /family/members. */
interface BirthdayMember {
  id: number;
  display_name?: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/**
 * A birthday as GET /birthdays answers it: the row, the fields `hydrateBirthday` adds
 * (server/services/birthdays.js) and the contact fields of routes/birthdays.js.
 */
export interface Birthday {
  id: number;
  name: string;
  kind?: YearlyDayKind;
  birth_date: string;
  year_unknown?: boolean | number;
  /** Chinese lunar (农历) date instead of a Gregorian one (#2759): day/month repeat via the calendar, not a fixed `birth_date`. */
  is_lunar?: boolean | number;
  lunar_month?: number | null;
  lunar_day?: number | null;
  lunar_leap?: boolean | number | null;
  name_day?: string | null;
  notes?: string | null;
  photo_data?: string | null;
  reminder_offset?: string | number | null;
  reminder_custom_amount?: string | number | null;
  reminder_custom_unit?: string | null;
  contact_id?: number | null;
  /** 1 while the date is taken over from the linked contact (#2124). */
  date_follows_contact?: number;
  /** The name of the linked contact (routes/birthdays.js). */
  contact_name?: string | null;
  /** One unlinked contact of the same name, with read access to contacts. */
  suggested_contact_id?: number | null;
  /** Who created the entry: with `family_user_id` it decides whose it is (`mayChangeBirthday`). */
  created_by?: number | null;
  family_user_id?: number | null;
  family_display_name?: string | null;
  family_avatar_color?: string | null;
  family_avatar_data?: string | null;
  next_birthday?: string | null;
  next_age?: number | null;
  days_until?: number | null;
  next_name_day?: string | null;
  name_day_days_until?: number | null;
  /** Household members this birthday matters to (#2233); empty means everyone. */
  people?: BirthdayPerson[];
  person_ids?: number[];
}

/** A contact the import offers (GET /birthdays/import/candidates). */
export interface ImportCandidate {
  id: number;
  name: string;
  birthday?: string;
  birthday_year_unknown?: boolean;
  already_imported: boolean;
  suggested_birthday_id?: number;
  suggested_birthday_name?: string;
}

/** The answer of GET /birthdays/import/candidates. */
export interface ImportCandidates {
  withBirthday?: ImportCandidate[];
  withoutBirthday?: ImportCandidate[];
}

/** The reminder fields of the editor, as the selects and the amount field hold them. */
export interface ReminderFields {
  reminder_offset: string;
  reminder_custom_amount?: string;
  reminder_custom_unit?: string;
}

/** The handle of the list and detail column (utils/master-detail.ts). */
export type MasterDetail = ReturnType<typeof mountMasterDetail>;

/** The search field of the page head (utils/page-search.ts). */
type PageSearch = ReturnType<typeof wirePageSearch>;

/** The one state of the page: the data the list shows and the module state of its parts. */
export interface BirthdaysState {
  birthdays: Birthday[];
  members: BirthdayMember[];
  onlyMine: boolean;
  query: string;
  loading: boolean;
  _container: HTMLElement | null;
  _userId: number | null;
  _md: MasterDetail | null;
  _search: PageSearch | null;
}

/** How the editor opens: a new birthday, or an existing one. */
export interface BirthdayModalOptions {
  mode: 'create' | 'edit';
  birthday?: Birthday | null;
}

/** Functions of a higher part that a lower part calls (state.ts). */
export interface BirthdaysHooks {
  openBirthdayModal: (options: BirthdayModalOptions) => void;
  deleteBirthday: (id: number) => void;
}

/** What the age line reads (`ageMeta`). */
export type BirthdayAgeFields = Pick<Birthday, 'kind' | 'next_birthday' | 'next_age' | 'days_until'>;
/** What the countdown reads (`countdownChip`, `countBirthdaysSoon`). */
export type BirthdayCountdownFields = Pick<Birthday, 'days_until' | 'name_day_days_until'>;
/** What the avatar reads (`photoAvatar`). */
export type BirthdayAvatarFields = Pick<Birthday, 'name' | 'photo_data' | 'family_user_id' | 'family_display_name' | 'family_avatar_color' | 'family_avatar_data'>;
/** What the reminder field reads. */
export type BirthdayReminderFields = Pick<Birthday, 'reminder_offset' | 'reminder_custom_amount' | 'reminder_custom_unit'>;
