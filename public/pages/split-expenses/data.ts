/**
 * Loading: the groups, the data of the active group, paging of activity and expenses.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { api } from '/api.js';
import { state, splitState } from './state.ts';
import { isSplitGuest } from './common.ts';
import type { ActivityCursor, ActivityItem, ExpenseCursor, GroupStatus, PagedAnswer, SplitExpense, SplitGroup, SplitMember, SplitPageState } from './types.ts';

/** Counts the questions for the group list: only the answer to the latest one counts. */
let groupsRequest = 0;

// The budget draws this tab twice on a tab switch: only the latest first load counts.
let initialRequest = 0;

/** The group whose data the page shows, with the list and the filter it came from. */
type Shown = Pick<SplitPageState, 'activeGroupId' | 'groups' | 'groupMembers' | 'groupStatus' | 'category'>;
let shown: Shown | null = null;
/** The filter `state.groups` was asked with. */
let listedStatus: GroupStatus = state.groupStatus;

function rememberShown() {
  const { activeGroupId, groups, groupMembers, category } = state;
  shown = { activeGroupId, groups, groupMembers, groupStatus: listedStatus, category };
}

/**
 * A load failed: the page goes back to the group whose data it still shows. Otherwise it would stand on a
 * group without members, and no dialog would open (`loadedGroupId`). A list that has that group stays.
 */
function backToShown() {
  if (!shown) return;
  const { activeGroupId, groups, groupMembers, groupStatus, category } = shown;
  if (listedStatus !== groupStatus || !state.groups.some((g) => g.id === activeGroupId)) {
    state.groups = groups;
    listedStatus = groupStatus;
  }
  if (state.activeGroupId !== activeGroupId) state.category = category;
  Object.assign(state, { activeGroupId, groupMembers, groupStatus });
}

export async function loadInitial(preferredGroupId: number | null = null) {
  const own = ++initialRequest;
  groupsRequest += 1;
  const calls = [
    api.get('/split-expenses/meta'),
    api.get('/split-expenses/dashboard'),
    api.get('/split-expenses/groups'),
  ];
  if (!isSplitGuest()) calls.push(api.get('/family/members'));
  // Die Kategorien des Budgets (R24, E12). Ein Gast ohne Budget-Recht bekommt
  // sie nicht - dann tragen die Ausgaben ihren Schluessel als Namen, gerechnet
  // wird trotzdem, und das Laden der Seite scheitert nicht daran.
  const budgetMeta = api.get('/budget/meta').catch(() => null);
  const [meta, dashboard, groups, members] = await Promise.all(calls);
  const budget = (await budgetMeta)?.data;
  if (own !== initialRequest) return;
  state.budgetCategories = budget?.expenseCategories ?? [];
  state.budgetSubcategories = budget?.subcategories ?? {};
  state.meta = meta.data;
  state.dashboard = dashboard.data;
  state.groups = groups.data || [];
  listedStatus = state.groupStatus;
  // From here on a failure is the error of the whole page, with its own retry.
  shown = null;
  state.members = members?.data || [];
  // Sprungziel von aussen (Dashboard-Kachel „Ausgleich offen"): ?group= oeffnet
  // die Gruppe, in der die genannte Position steht - sonst die erste wie bisher.
  const preferred = state.groups.find((g) => g.id === preferredGroupId)?.id;
  state.activeGroupId = preferred ?? groupFromQuery(window.location.search, state.groups) ?? state.groups[0]?.id ?? null;
  // IMMER, auch ohne Gruppe: der Zustand lebt auf Modulebene und ueberlebt den
  // Seitenwechsel. Ohne aktive Gruppe leert loadGroupData() Ausgaben und
  // Salden - sonst stuende der Saldo der zuletzt gesehenen Gruppe ueber dem
  // Leerzustand, wenn sie inzwischen geloescht, archiviert oder man aus ihr
  // entfernt wurde (die Kurzzeile liest seit R17 aus `state.balances`).
  await loadGroupData();
}

/** Gruppe aus `?group=` - nur eine, die in der geladenen Liste steht. */
export function groupFromQuery(search: string | null | undefined, groups: SplitGroup[]) {
  const id = Number(new URLSearchParams(search || '').get('group'));
  return Number.isInteger(id) && id > 0 && groups.some((g) => g.id === id) ? id : null;
}

export async function loadGroups() {
  const own = ++groupsRequest;
  const status = state.groupStatus;
  let res;
  try {
    res = await api.get(`/split-expenses/groups?status=${state.groupStatus}&q=${encodeURIComponent(state.query)}`);
  } catch (err) {
    if (own === groupsRequest) backToShown();
    throw err;
  }
  if (own !== groupsRequest) return;
  state.groups = res.data || [];
  listedStatus = status;
  if (!state.activeGroupId || !state.groups.some((g) => g.id === state.activeGroupId)) {
    state.activeGroupId = state.groups[0]?.id || null;
  }
}

/**
 * Puts the page on a group of its list, with that group's members; false if the list does not have it.
 * A load still running for the group before writes nothing here any more (#3803); the caller loads the new one.
 */
export function showGroup(groupId: number, members: SplitMember[]): boolean {
  if (!state.groups.some((g) => g.id === groupId)) return false;
  if (state.activeGroupId !== groupId) splitState._activityGeneration += 1;
  state.activeGroupId = groupId;
  state.groupMembers = members;
  return true;
}

// Seitengroesse des Verlaufs. Die Obergrenze des Servers ist 100; beim
// Nachholen einer schon geladenen Tiefe fragt fetchActivity so viel auf einmal.
export const ACTIVITY_PAGE = 12;
const ACTIVITY_MAX_PAGE = 100;

export function activityPath(groupId: number, limit: number, cursor: ActivityCursor | null = null) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('before_at', cursor.before_at);
    params.set('before_id', String(cursor.before_id));
  }
  return `/split-expenses/groups/${groupId}/activity?${params}`;
}

export const nextActivityCursor = (res: PagedAnswer<ActivityItem, ActivityCursor> | null | undefined) => (res?.pagination?.has_more ? res.pagination.next_cursor ?? null : null);

/** Liegt `item` in der Reihenfolge des Servers (created_at absteigend, id aufsteigend) bei oder hinter `tail`? */
function atOrPast(item: ActivityItem, tail: ActivityItem) {
  if (item.created_at !== tail.created_at) return item.created_at < tail.created_at;
  return item.id >= tail.id;
}

/**
 * Laedt den Verlauf von vorn. Mit `tail` (dem bisher letzten geladenen
 * Eintrag) wird weitergeblaettert, bis er wieder erreicht ist: ein Neuladen in
 * derselben Gruppe - etwa nach einem Storno weit unten - behaelt die Tiefe, statt
 * auf die erste Seite zurueckzufallen und den Eintrag, an dem gerade gehandelt
 * wurde, aus dem Blick zu nehmen. Doppelte IDs fallen heraus, falls sich
 * zwischen zwei Seiten etwas verschoben hat.
 */
async function fetchActivity(groupId: number, { depth = ACTIVITY_PAGE, tail = null }: { depth?: number, tail?: ActivityItem | null } = {}) {
  const first: PagedAnswer<ActivityItem, ActivityCursor> = await api.get(activityPath(groupId, Math.min(Math.max(depth, ACTIVITY_PAGE), ACTIVITY_MAX_PAGE)));
  const items = [...(first.data || [])];
  let cursor = nextActivityCursor(first);
  while (tail && cursor && !(items.length && atOrPast(items[items.length - 1], tail))) {
    // eslint-disable-next-line no-await-in-loop
    const more: PagedAnswer<ActivityItem, ActivityCursor> = await api.get(activityPath(groupId, ACTIVITY_MAX_PAGE, cursor));
    const seen = new Set(items.map((item) => item.id));
    items.push(...(more.data || []).filter((item) => !seen.has(item.id)));
    cursor = nextActivityCursor(more);
  }
  return { items, cursor };
}

// Seitengroesse der Ausgabenliste (#2108): der Default der Route. Beim
// Nachholen einer schon geladenen Tiefe fragt fetchExpenses bis zu 100 auf einmal.
export const EXPENSE_PAGE = 30;
const EXPENSE_MAX_PAGE = 100;

export function expensesPath(groupId: number, category: string, limit: number, cursor: ExpenseCursor | null = null) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (category) params.set('budget_category', category);
  if (cursor) {
    params.set('before_date', cursor.before_date);
    params.set('before_at', cursor.before_at);
    params.set('before_id', String(cursor.before_id));
  }
  return `/split-expenses/groups/${groupId}/expenses?${params}`;
}

// Ein Cursor statt `offset`: loescht jemand zwischen zwei Seiten eine Ausgabe
// weiter oben, rutschte die naechste ungesehene unter die Zeilenzahl und fehlte.
export const nextExpenseCursor = (res: PagedAnswer<SplitExpense, ExpenseCursor> | null | undefined) => (res?.pagination?.has_more ? res.pagination.next_cursor ?? null : null);

/** Die Frage, zu der eine geladene Ausgabenliste gehoert: Gruppe und Kategoriefilter. */
export const expensesKeyOf = (groupId: number, category: string) => `${groupId}|${category || ''}`;

/** Liegt `item` in der Reihenfolge der Route (Datum, Anlage, id - je absteigend) bei oder hinter `tail`? */
function expenseAtOrPast(item: SplitExpense, tail: SplitExpense) {
  if (item.expense_date !== tail.expense_date) return item.expense_date < tail.expense_date;
  if (item.created_at !== tail.created_at) return item.created_at < tail.created_at;
  return item.id <= tail.id;
}

/**
 * Laedt die Ausgaben von vorn, wie fetchActivity den Verlauf: mit `tail` (der
 * bisher letzten geladenen Ausgabe) wird per Cursor weitergeblaettert, bis ihre Stelle
 * wieder erreicht ist. So faellt die Liste nach Bearbeiten oder Loeschen weit
 * unten nicht auf die ersten 30 zurueck. Doppelte IDs fallen heraus, falls sich
 * zwischen zwei Seiten etwas verschoben hat.
 */
async function fetchExpenses(groupId: number, category: string, { depth = EXPENSE_PAGE, tail = null }: { depth?: number, tail?: SplitExpense | null } = {}) {
  const first: PagedAnswer<SplitExpense, ExpenseCursor> = await api.get(expensesPath(groupId, category, Math.min(Math.max(depth, EXPENSE_PAGE), EXPENSE_MAX_PAGE)));
  const items = [...(first.data || [])];
  let cursor = nextExpenseCursor(first);
  while (tail && cursor && !(items.length && expenseAtOrPast(items[items.length - 1], tail))) {
    // eslint-disable-next-line no-await-in-loop
    const more: PagedAnswer<SplitExpense, ExpenseCursor> = await api.get(expensesPath(groupId, category, EXPENSE_MAX_PAGE, cursor));
    const seen = new Set(items.map((item) => item.id));
    items.push(...(more.data || []).filter((item) => !seen.has(item.id)));
    cursor = nextExpenseCursor(more);
  }
  return { items, cursor };
}

export async function loadGroupData() {
  const generation = ++splitState._activityGeneration;
  state.activityLoadingMore = false;
  state.expensesLoadingMore = false;
  if (!state.activeGroupId) {
    state.expenses = [];
    state.expensesCursor = null;
    state.expensesKey = null;
    state.recurring = [];
    state.balances = { balances: [], simplified_debts: [] };
    state.activity = [];
    state.activityCursor = null;
    state.activityGroupId = null;
    rememberShown();
    return;
  }
  const groupId = state.activeGroupId;
  // Der Kategoriefilter (#1941) gehoert zur Gruppe, in der er gesetzt wurde:
  // eine andere Gruppe beginnt mit allen Ausgaben, statt mit einer leeren
  // Liste unter einer Kategorie, die es dort vielleicht nicht gibt.
  const previousGroup = state.expensesKey ? Number(state.expensesKey.split('|')[0]) : null;
  if (previousGroup != null && previousGroup !== groupId) state.category = '';
  // Dieselbe Gruppe: die geladene Tiefe bleibt. Eine andere: erste Seite.
  const sameGroup = state.activityGroupId === groupId && state.activity.length > 0;
  const activityRequest = sameGroup
    ? { depth: state.activity.length + 1, tail: state.activity[state.activity.length - 1] }
    : {};
  // Ausgaben ebenso (#2108) - aber nur bei derselben Gruppe UND demselben
  // Kategoriefilter; ein Wechsel stellt eine neue Frage und beginnt bei Seite 1.
  const category = state.category;
  const expensesKey = expensesKeyOf(groupId, category);
  const expensesRequest = state.expensesKey === expensesKey && state.expenses.length > 0
    ? { depth: state.expenses.length + 1, tail: state.expenses[state.expenses.length - 1] }
    : {};
  const [expenses, balances, activity, groupMembers, recurring] = await Promise.all([
    fetchExpenses(groupId, category, expensesRequest),
    api.get(`/split-expenses/groups/${groupId}/balances`),
    fetchActivity(groupId, activityRequest),
    api.get(`/split-expenses/groups/${groupId}/members`),
    api.get(`/split-expenses/groups/${groupId}/recurring`),
  ]).catch((err) => {
    // A later load decides where the page stands.
    if (generation === splitState._activityGeneration) backToShown();
    throw err;
  });
  // Ein spaeteres Laden hat inzwischen begonnen: dessen Stand gilt, nicht dieser.
  if (generation !== splitState._activityGeneration) return;
  state.expenses = expenses.items.filter((entry) => !pendingExpenseDeletes.has(entry.id));
  state.expensesCursor = expenses.cursor;
  state.expensesKey = expensesKey;
  state.balances = balances.data || { balances: [], simplified_debts: [] };
  state.activity = activity.items;
  state.activityCursor = activity.cursor;
  state.activityGroupId = groupId;
  state.groupMembers = groupMembers.data || [];
  state.recurring = recurring?.data || [];
  rememberShown();
}

/** The list again, then the group it leaves active. A failure puts the page back and is still thrown. */
export async function reloadGroups() {
  await loadGroups();
  await loadGroupData();
}

/** Ausgaben in der Ruecknahmefrist: lokal weg, am Server noch da (R23, D6). */
export const pendingExpenseDeletes = new Set<number>();

export async function loadMemberCandidates() {
  if (isSplitGuest() || !state.activeGroupId) {
    state.memberCandidates = [];
    return [];
  }
  const res = await api.get(`/split-expenses/groups/${state.activeGroupId}/member-candidates`);
  state.memberCandidates = res.data || [];
  return state.memberCandidates;
}

export async function refreshDashboard() {
  const dash = await api.get('/split-expenses/dashboard');
  state.dashboard = dash.data;
}
