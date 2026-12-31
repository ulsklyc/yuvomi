/**
 * Types of the rewards page: the rows the rewards API answers with (server/openapi/paths/rewards*.js)
 * as far as the page reads them, and the page state. Ids are numbers, points and money are whole
 * numbers (money in minor units, `minor_unit` decimals), days are day keys (YYYY-MM-DD).
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

/** The fields avatar() reads; a member, a request and a ledger row carry them. */
export interface AvatarFields {
  display_name?: string;
  user_name?: string;
  avatar_color?: string | null;
  user_color?: string | null;
  avatar_data?: string | null;
  user_avatar?: string | null;
}

/** What the page reads of a failed request (ApiError of /api.js): the status and the reason the server names. */
export interface ApiErrorLike {
  status?: number;
  response?: { status?: number } | null;
  data?: { reason?: string } | null;
}

/** The signed-in user the page is rendered for (the `user` the router hands to render()). */
export interface RewardsUser {
  role?: string;
  access_scope?: string;
}

/** A member with a points balance: a row of `overview.balances` (the standings) and of the participant list. */
export interface RewardMember extends AvatarFields {
  id: number;
  display_name: string;
  family_role?: string;
  sort_order?: number;
  balance: number;
  rank?: number;
  /** The reward the member saves for (#1359); null or absent: the automatic rule. */
  goal_id?: number | null;
}

/** A row of GET /rewards/participants (admin): the member with the flag whether they take part. */
export interface RewardParticipant extends RewardMember {
  enabled: boolean;
}

/** A reward of the catalogue (GET /rewards/catalog). `remaining` is null without a unit limit. */
export interface RewardItem {
  id: number;
  name: string;
  cost: number;
  icon: string | null;
  picture_id?: number | null;
  description: string | null;
  is_active: 0 | 1;
  sort_order: number;
  quantity: number | null;
  remaining: number | null;
}

/** The call to action of an empty state (utils/empty-state.ts): the hook is `className`, `attrs` or the caller's own wiring. */
export interface EmptyStateAction {
  label: string;
  icon: string;
  tone?: string;
  className?: string;
  attrs?: Record<string, string>;
}

/** The body the reward dialog sends to POST/PATCH /rewards/catalog; `is_active` only when editing. */
export interface RewardInput {
  name: string;
  cost: number;
  quantity: number | null;
  icon: string | null;
  picture_data?: string | null;
  description: string | null;
  is_active?: boolean;
}

/**
 * A points entry of GET /rewards/ledger. `reason` and `task_id` are null where the caller may not see them.
 * `note` is the free text of the request behind a redemption entry: null without a request, and null where the
 * caller may not read the request (the server answers it only for its own member and for those who decide requests).
 */
export interface LedgerRow extends AvatarFields {
  id: number;
  user_id: number;
  user_name: string;
  delta: number;
  type: string;
  reason: string | null;
  task_id: number | null;
  decay_days: number | null;
  base_points: number | null;
  redemption_id: number | null;
  note: string | null;
  created_at: string;
  actor_name?: string | null;
}

/** A pocket money entry of GET /rewards/money/ledger. `delta` is in minor units of `currency`. */
export interface MoneyLedgerRow extends AvatarFields {
  id: number;
  user_id: number;
  user_name: string;
  delta: number;
  currency: string;
  minor_unit?: number;
  type: string;
  reason: string | null;
  allowance_date: string | null;
  redemption_id: number | null;
  request_kind: 'withdrawal' | 'deposit' | null;
  created_at: string;
  actor_name?: string | null;
}

/** The currency of a money object: an account, a plan, a request, a row, or the household (state.money). */
export interface MoneyUnit {
  currency?: string;
  minor_unit?: number;
}

/** A request of GET /rewards/redemptions: a reward (`kind` reward) or a pocket money request (withdrawal, deposit). */
export interface Redemption extends AvatarFields {
  id: number;
  user_id: number;
  user_name: string;
  catalog_id: number | null;
  kind: 'reward' | 'withdrawal' | 'deposit';
  currency?: string;
  minor_unit?: number;
  reward_name: string;
  reward_icon: string | null;
  picture_id?: number | null;
  cost: number;
  status: 'pending' | 'fulfilled' | 'rejected' | 'cancelled';
  note: string | null;
  decision_reason: string | null;
  decided_at: string | null;
  decided_by_name?: string | null;
  created_at: string;
  user_balance?: number | null;
}

/** The scheduled credit of an account (GET /rewards/money: `plan`). */
export interface MoneyPlan extends MoneyUnit {
  amount_minor: number;
  currency: string;
  minor_unit: number;
  frequency: 'weekly' | 'monthly';
  anchor_day: number;
  next_run_date: string;
  paused: boolean;
}

/** A pocket money account of GET /rewards/money. It keeps the currency it was opened in. */
export interface MoneyAccount extends AvatarFields, MoneyUnit {
  id: number;
  display_name: string;
  family_role?: string;
  sort_order?: number;
  balance_minor: number;
  currency: string;
  minor_unit: number;
  former: boolean;
  closable: boolean;
  plan: MoneyPlan | null;
}

/** A member without a pocket money account (`candidates`, admins only). */
export interface MoneyCandidate {
  id: number;
  display_name: string;
  family_role: string;
}

/** GET /rewards/money: the accounts the caller may see, the household currency and the candidates. */
interface MoneyState extends MoneyUnit {
  currency: string;
  minor_unit: number;
  accounts: MoneyAccount[];
  candidates: MoneyCandidate[];
}

/** GET /rewards/overview: the standings, the catalogue, the open requests and the setup counts. */
interface RewardsOverview {
  balances: RewardMember[];
  catalog: RewardItem[];
  pendingCount: number;
  moneyPendingCount?: number;
  isAdmin: boolean;
  me: number | null;
  setup?: { participantCount: number; catalogCount: number; pointedTaskCount: number };
}

/** A person a paired display may redeem for (GET /displays/people). */
interface DisplayPerson extends AvatarFields {
  id: number;
  display_name: string;
  can_redeem: boolean;
}

/** The data state of the page (state.ts). */
export interface RewardsPageState {
  tab: string;
  user: RewardsUser | null;
  overview: RewardsOverview | null;
  catalog: RewardItem[];
  ledger: LedgerRow[];
  recentLedger: LedgerRow[] | null;
  redemptions: Redemption[];
  participants: RewardParticipant[];
  ledgerFilter: number | null;
  prevBalances: Map<number, number>;
  displayPeople: DisplayPerson[];
  money: MoneyState | null;
}

/** The module state more than one part reads or writes (state.ts). */
export interface RewardsModuleState {
  _pushedFromPoints: boolean;
  _container: HTMLElement | null;
}

/** Functions of a higher part a lower part calls (state.ts); index.ts installs them. */
export interface RewardsHooks {
  refreshActiveTab: () => Promise<void>;
}
