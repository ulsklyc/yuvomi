/**
 * The rows the contacts API answers with and the state of the contacts page. Types only: every
 * part imports them with `import type`, which leaves nothing at run time.
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import type { mountMasterDetail } from '/utils/master-detail.ts';
import type { wirePageSearch } from '/utils/page-search.ts';

/** One value of a multi-value group (phone, mail) as GET /contacts/:id answers it. */
interface ContactValue {
  id?: number;
  label?: string | null;
  value: string;
  isPrimary?: boolean;
}

/** A structured address of GET /contacts/:id (the server maps the columns to camelCase). */
export interface ContactAddress {
  label?: string | null;
  street?: string | null;
  postalCode?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
}

/**
 * A contact as GET /contacts lists it and GET /contacts/:id answers it: the list carries one
 * legacy value per group, the single fetch adds the multi-value groups, the CardDAV fields and
 * the birthday link (server/routes/contacts.js).
 */
export interface Contact {
  id: number;
  name: string;
  /** The name as the household wants it shown (#3791); read it through shownName() (common.ts). */
  display_name?: string;
  category: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  middle_name?: string | null;
  name_prefix?: string | null;
  name_suffix?: string | null;
  /** The order of this contact alone (#3791), null while the household's counts. */
  name_order?: string | null;
  family_user_id?: number | null;
  /** 0 when the account behind `family_user_id` is deactivated. */
  family_active?: boolean | number | null;
  family_display_name?: string | null;
  family_avatar_color?: string | null;
  family_avatar_data?: string | null;
  has_photo?: boolean | number | null;
  phones?: ContactValue[];
  emails?: ContactValue[];
  addresses?: (ContactAddress | string)[];
  organization?: string | null;
  job_title?: string | null;
  website?: string | null;
  nickname?: string | null;
  birthday?: string | null;
  birthday_year_unknown?: boolean | number | null;
  birthday_id?: number | null;
  birthday_link_date?: string | null;
  birthday_link_year_unknown?: boolean | number | null;
  suggested_birthday_id?: number | null;
  suggested_birthday_name?: string | null;
}

/** A contact as the vCard parser hands it over (utils/vcard.ts): camelCase, no id yet. */
export interface ParsedContact {
  name: string;
  firstName?: string;
  lastName?: string;
  category?: string;
  phone?: string | null;
  email?: string | null;
  phones?: ContactValue[];
  emails?: ContactValue[];
  birthday?: string | null;
  birthdayYearUnknown?: boolean;
  [field: string]: unknown;
}

/** A category of GET /contacts/categories: seeds carry label_key and icon, own ones a name. */
export interface ContactCategory {
  id?: number;
  key: string;
  name?: string | null;
  label_key?: string | null;
  icon?: string | null;
  color?: string | null;
}

/** Who uses the page (render's `user`): the mails of a linked contact depend on it. */
export interface ContactsUser {
  id: number | string;
  role?: string;
}

/** The state of the contacts page (state.ts). */
export interface ContactsState {
  contacts: Contact[];
  categories: ContactCategory[];
  categoryColors: string[];
  activeCategory: string | null;
  searchQuery: string;
  selectMode: boolean;
  selected: Set<number>;
  defaultCountry: string | null;
  user: ContactsUser | null;
  _container: HTMLElement | null;
  _search: ReturnType<typeof wirePageSearch> | null;
  _md: ReturnType<typeof mountMasterDetail> | null;
  _chipOverflowWidth: number | null;
  _chipRowObserver: ResizeObserver | null;
  _chipRowObserved: HTMLElement | null;
}

/** What renderContactDetail hands to openDetailView: one row, or null for none. */
export interface DetailRow {
  icon: string;
  label: string;
  value?: string;
  node?: HTMLElement | null;
  hidden?: boolean;
  multiline?: boolean;
  action?: DetailRowAction | null;
}

/** The follow-up action of a detail row (detail-view.ts). */
export interface DetailRowAction {
  id: string;
  label: string;
  icon: string;
  onClick: (opts?: { button?: HTMLButtonElement | null }) => unknown;
}

/** Called with the freshly loaded contact once its birthday is linked or created. */
export type OnBirthdayLinked = ((loaded: Contact) => void) | null;
