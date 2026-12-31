/**
 * Module: authorize (phase 2, section B)
 * Purpose: The interface of server/authorize/. Other modules import from this file
 *          only, never from the files behind it.
 */

export { actorForAccount, actorForUser, actorFromRequest, householdAudience, requestAsOfNow, resolveRequestModuleAccess } from './actor.ts';
export type { Actor } from './types.ts';
export type { Database } from './catalog.ts';
export {
  applyChildStartPermissions,
  CHILD_START_PERMISSIONS,
  CHILD_START_PREFERENCES,
  getSubjectPermissions,
  INVITE_PRESET_DEFAULT,
  INVITE_RESTRICTED_MODULES,
  invitePresetPermissions,
  isValidFamilyRole,
  isValidInvitePreset,
  normalizePermissionInput,
  PERMISSION_CAPABILITIES,
  PERMISSION_MODULES,
  PERMISSION_WIDGETS,
  permissionCatalog,
  replaceSubjectPermissions,
  resolvePermissions,
  setExtensionPermissionCatalog,
  writeSubjectPermissions,
} from './catalog.ts';
export {
  authorize,
  buildSessionModuleAccess,
  clientPermissions,
  CLOSED_MODULE_ACCESS,
  deniedModules,
  hiddenModulesFor,
  mayChangeRecord,
  mayReadModule,
  mayReceiveFeed,
  mayWriteModule,
  MODULE_ACCESS_ALLOW,
  MODULE_ACCESS_DENIED,
  MODULE_ACCESS_READ_ONLY,
  moduleAccessVerdict,
  requestActsAsMember,
  requestHasCapability,
  sendNotOwner,
  userForRequest,
  userHasCapability,
} from './modules.ts';
export type { PermissionRequest } from './modules.ts';
export { aiConnectionsEnabled, aiConnectSwitchedOn, baseUrlProblem, mayUseAiConnection, personMayConnectAi, type BaseUrlProblem } from './ai-access.ts';
// Row visibility (B3): one file per data type under rows/, one entry point for
// "visible to this viewer" (rows/index.ts). The single-type fragments behind it are
// not exported here.
// rowVisible (B8b) is the same rule for one row a caller has already loaded.
export { filterVisible, rowVisible, visibleWhere } from './rows/index.ts';
export { canEditQuickLink } from './rows/quick-links.ts';
export { normalizeVisibility, sameEventAudience, VISIBILITY_VALUES } from './rows/assignees.ts';
export { householdTasksVisibleWhere, householdTaskVisible } from './rows/tasks.ts';
export { categoryVisibleTo } from './rows/notes.ts';
export { templateTaskVisibility } from './rows/task-templates.ts';
export { icsSubscriptionSharedWhere } from './rows/ics-subscriptions.ts';
export {
  asksHouseholdAudience,
  DISPLAY_WALL_MODULES,
  HOUSEHOLD_AUDIENCE_SHOWS,
  householdAudienceAnswer,
  householdAudienceShows,
  modulesOutsideHouseholdAudience,
  openDisplayWallModules,
  wallFamilyStatuses,
  wallMeals,
  wallPantryExpiring,
} from './rows/household.ts';
export type { WallAudience } from './rows/household.ts';
// Task and event reads: a paired display reads under the wall rule, people under the
// row rule of the type (rows/reader.ts).
export {
  personReader,
  readerBinds,
  readerRowVisible,
  readerVisibleWhere,
  rowReader,
  taskReader,
  taskRowVisible,
  taskVisibleWhere,
} from './rows/reader.ts';
export type { RowReader, TaskReader } from './rows/reader.ts';
export {
  applyDocumentAccess,
  ATTACHMENT_NARROW_ONLY,
  attachmentAccessMode,
  canManageDocument,
  paperlessFolderAudienceWidens,
  paperlessFolderMembers,
  documentClonePredicate,
  documentWidenPredicate,
  eventAudienceChanged,
} from './rows/documents.ts';
export {
  BUDGET_MASKED_CATEGORY,
  BUDGET_OBJECT_VISIBILITY_VALUES,
  BUDGET_VISIBILITY_VALUES,
  budgetDetailsHiddenWhere,
  budgetDetailsVisibleWhere,
  budgetScopeWhere,
  canEditEntry,
  hidesBudgetDetails,
  maskBudgetEntry,
  normalizeBudgetVisibility,
  normalizeObjectVisibility,
  resolveBudgetMode,
} from './rows/budget.ts';
export {
  HOUSEHOLD_CHANNEL_POLICY,
  reminderTargetPublicSql,
  reminderTargetVisible,
  TARGET_ENTITY_TYPES,
} from './rows/reminders.ts';
// Care grants and health rows (B4): the one place for "may read / may write whose
// health data" (health_care_grants, #584).
export {
  allCareGrants,
  canWriteFor,
  careAwareClause,
  careEndAhead,
  caredForIds,
  caregiversOf,
  fastingVisibleFilter,
  hasCareGrant,
  healthRowReadable,
  OPEN_ALL,
  OPEN_FAMILY,
  readableClause,
  readableRows,
  replaceCaregivers,
  storedCareEnds,
  visibilityClause,
  writableChild,
  writableClause,
} from './care.ts';
