// The host entry, `@mediaapp/core/host` (module contract, section 3): for
// apps/api and tests only. It adds to the module entry what only the host
// may use: connections, migrations, auth, the registry and the module
// runtime. Lint refuses it in module packages.

export * from "./index.ts";
export {
  createVerifiedAccount,
  deleteAccount,
  setActiveOrganization,
} from "./auth/accounts.ts";
export type { NewAccount } from "./auth/accounts.ts";
export { CLIENT_IP_HEADER, RATE_LIMITS, createAuth } from "./auth/auth.ts";
export { readProfile, updateProfile } from "./auth/profile.ts";
export type { ProfileChanges } from "./auth/profile.ts";
export type { Auth, AuthOptions } from "./auth/auth.ts";
export { createCache, createQueueConnection, forgetCached } from "./cache.ts";
export type { Cache, CacheErrorReporter, CacheOptions } from "./cache.ts";
export {
  DatabaseVersionError,
  IDLE_IN_TRANSACTION_TIMEOUT_MS,
  MINIMUM_POSTGRES_VERSION,
  TRANSACTION_TIMEOUT_MS,
  checkPostgresVersion,
  createDatabase,
  postgresVersionProblem,
  withOrgContext,
} from "./db/client.ts";
export type { Database, DatabaseClient, DatabaseOptions } from "./db/client.ts";
export {
  CoreSchemaError,
  ModuleMigrationError,
  createModuleSchemas,
  migrateCore,
  migrateModules,
} from "./db/migrate.ts";
export { ROLES } from "./db/schema.ts";
export type { Role } from "./db/schema.ts";
export { loadEnv } from "./env.ts";
export {
  readErrorReportingConfig,
  secretValuesOf,
} from "./error-reporting/config.ts";
export type { ErrorReportingConfig } from "./error-reporting/config.ts";
export { failedJobTags, reportJobFailures } from "./error-reporting/jobs.ts";
export type { FailedJob } from "./error-reporting/jobs.ts";
export { loadErrorReporter, sendTestError } from "./error-reporting/load.ts";
export type { TestErrorResult } from "./error-reporting/sentry.ts";
export { noopErrorReporter } from "./error-reporting/reporter.ts";
export type {
  CaptureContext,
  ErrorReporter,
  ErrorTags,
} from "./error-reporting/reporter.ts";
export type { Env } from "./env.ts";
export type {
  EmailConfig,
  EmailSender,
  EmailVariable,
  SmtpSettings,
} from "./email/config.ts";
export { readEmailConfig } from "./email/config.ts";
export { deleteExpiredEmailRecords } from "./email/retention.ts";
export { INVITATION_EMAIL } from "./email/invitation.ts";
export { coreEmailKinds } from "./email/kinds.ts";
export { NOTIFICATION_EMAIL } from "./email/notification.ts";
export { NOTIFICATION_SUMMARY_EMAIL } from "./email/notification-summary.ts";
export {
  EMAIL_ATTEMPTS,
  EMAIL_FIRST_RETRY_MS,
  EMAIL_SEND_JOB,
  EmailCancelled,
  EmailDeliveryBusy,
  failQueuedEmail,
  queueEmail,
  sendQueuedEmail,
} from "./email/send.ts";
export type {
  EmailContent,
  EmailJobServices,
  EmailKind,
  EmailKinds,
  EmailSendData,
  EmailSendOutcome,
  EmailToQueue,
} from "./email/send.ts";
export {
  SMTP_TIMEOUTS,
  createSmtpTransport,
  toEmailError,
} from "./email/smtp.ts";
export type {
  SmtpClient,
  SmtpClientFactory,
  SmtpClientOptions,
  SmtpTimeouts,
  SmtpTransportOptions,
} from "./email/smtp.ts";
export {
  createCooldown,
  emailServiceFor,
  sendTestEmail,
  testEmailMessage,
} from "./email/test-email.ts";
export type {
  Cooldown,
  EmailService,
  TestEmailOptions,
  TestEmailOutcome,
} from "./email/test-email.ts";
export { EMAIL_STEPS, EmailError } from "./email/transport.ts";
export type {
  EmailMessage,
  EmailStep,
  EmailTransport,
} from "./email/transport.ts";
export {
  CORE_CAPABILITIES,
  ModuleDefinitionError,
  eventCapability,
  validateManifest,
} from "./modules/manifest.ts";
export {
  CORE_PROVIDED_CAPABILITIES,
  CORE_REQUIRED_CAPABILITIES,
  ModuleStartupError,
  createModuleRegistry,
} from "./modules/registry.ts";
export type {
  CapabilityProvider,
  CoreDeclarations,
  ModuleRegistry,
  RequiredCapability,
} from "./modules/registry.ts";
export {
  SLOW_TRANSACTION_MS,
  attachModuleContext,
  createModuleContext,
} from "./modules/context.ts";
export type { ModuleContextInput } from "./modules/context.ts";
export {
  MODULE_DISABLED_JOB,
  MODULE_ENABLED_JOB,
  isModuleEnabled,
  setModuleEnabled,
} from "./modules/enabled.ts";
export { loadBootstrap } from "./modules/bootstrap.ts";
export { listModuleStates } from "./modules/states.ts";
export type { ModuleState } from "./modules/states.ts";
export {
  decryptSetting,
  encryptSetting,
  readModuleSettings,
  updateModuleSettings,
  viewModuleSettings,
} from "./modules/settings.ts";
export type {
  SettingsChange,
  SettingsServices,
  SettingsView,
} from "./modules/settings.ts";
export {
  countParkedJobs,
  discardParkedJobs,
  releaseParkedJobs,
} from "./modules/jobs.ts";
export { EMAIL_JOB_OPTIONS, createModuleRuntime } from "./modules/runtime.ts";
export { createDailyJobs } from "./modules/daily-jobs.ts";
export type {
  DailyJob,
  DailyJobs,
  DailyJobsOptions,
} from "./modules/daily-jobs.ts";
export { coreDailyJobs } from "./core-daily-jobs.ts";
export { itemCatalog } from "./items/catalog.ts";
export { itemsAdmin } from "./items/items.ts";
export { purgeExpiredTrash } from "./items/jobs.ts";
export {
  CORE_ID,
  CORE_PERMISSIONS,
  declaredPermissions,
} from "./modules/core-permissions.ts";
export type { QueuedJob } from "./modules/outbox.ts";
export {
  NOTIFICATION_DELIVERY_JOB,
  deliverNotification,
} from "./notifications/delivery.ts";
export type {
  DeliveryServices,
  NotificationDelivery,
} from "./notifications/delivery.ts";
export {
  addNotificationMute,
  countUnreadNotifications,
  listNotificationMutes,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  removeNotificationMute,
} from "./notifications/inbox.ts";
export type {
  InboxPage,
  InboxQuery,
  NotificationMute,
  Recipient,
} from "./notifications/inbox.ts";
export {
  listNotificationRules,
  listNotificationSettings,
  setEmailFrequency,
  setNotificationPreference,
  setNotificationRule,
  setSummaryTimes,
} from "./notifications/settings.ts";
export {
  SUMMARY_LISTED,
  queueNotificationSummaries,
} from "./notifications/summaries.ts";
export { NOTIFICATION_CHANNELS } from "./notifications/channels.ts";
export type { NotificationChannel } from "./notifications/channels.ts";
export { CORE_NOTIFICATIONS } from "./notifications/core-types.ts";
export { renderNotification } from "./notifications/render.ts";
export type {
  NotificationToRender,
  RenderedNotification,
} from "./notifications/render.ts";
export {
  addTeamMembers,
  changeTeamMember,
  createTeam,
  getTeam,
  listTeams,
  removeTeamMember,
  teamHistory,
  updateTeam,
} from "./teams/teams.ts";
export {
  NOTIFICATION_RETENTION_DAYS,
  deleteExpiredNotifications,
} from "./notifications/retention.ts";
export type {
  ModuleRuntime,
  ModuleRuntimeOptions,
  RuntimeLogger,
} from "./modules/runtime.ts";
export { moduleSchemaName } from "./modules/schema-name.ts";
export { availableWorkflowSteps } from "./workflows/catalog.ts";
export type { AvailableWorkflowStep } from "./workflows/catalog.ts";
export { workflowDefinitionsOf } from "./workflows/definitions.ts";
export { workflowRunsOf } from "./workflows/moves.ts";
export { CORE_WORKFLOW_STEPS } from "./workflows/steps.ts";
export {
  listWorkflowSettings,
  setWorkflowSetting,
  workflowFor,
} from "./workflows/type-settings.ts";
export type {
  ApplicableWorkflow,
  WorkflowSubject,
} from "./workflows/type-settings.ts";
export {
  isSetupOpen,
  isSetupToken,
  openSetup,
  syncMultiTenant,
} from "./organizations/instance.ts";
export {
  INVITATION_DAYS,
  acceptInvitation,
  createInvitation,
  invitationDelivery,
  invitationLink,
  listInvitations,
  previewInvitation,
  renewInvitation,
  revokeInvitation,
} from "./organizations/invitations.ts";
export type {
  AcceptingUser,
  CreatedInvitation,
  InvitationEmailing,
  InvitationInput,
  InvitationPreview,
  InvitationRenewal,
  InvitationRevocation,
  PendingInvitation,
} from "./organizations/invitations.ts";
export {
  changeMemberRole,
  createFirstOrganization,
  createOrganization,
  findRole,
  isPrimaryOwner,
  listMemberNames,
  listMembers,
  listOrganizations,
  mayChangeRole,
  mayRemoveMember,
  passPrimaryOwner,
  removeMember,
} from "./organizations/organizations.ts";
export {
  readOrganizationSettings,
  renderLanguage,
  startingSettings,
  timeZoneName,
  updateOrganizationSettings,
} from "./organizations/settings.ts";
export {
  MAIN_WORKSPACE_KEY,
  STARTING_WORKSPACE_ROLES,
  asWholeOrganization,
  createWorkspace,
} from "./workspaces/workspaces.ts";
export type {
  CreatedWorkspace,
  StartingWorkspaceRole,
} from "./workspaces/workspaces.ts";
export {
  applyPermissionDefaults,
  archiveWorkspaceRole,
  createWorkspaceRole,
  listWorkspaceRoles,
  readWorkspaceRole,
  setRolePermissions,
  updateWorkspaceRole,
  writePermissionDefaults,
} from "./workspaces/roles.ts";
export type {
  RolePermissionChanges,
  WorkspaceRoleChange,
} from "./workspaces/roles.ts";
export {
  addWorkspace,
  addWorkspaceMember,
  addWorkspaceTeam,
  changeWorkspaceMember,
  changeWorkspaceTeam,
  listAccessHistory,
  listWorkspaceMembers,
  listWorkspaces,
  removeWorkspaceMember,
  removeWorkspaceTeam,
  updateWorkspace,
  workspaceAccessHistory,
} from "./workspaces/manage.ts";
export type {
  AccessHistoryQuery,
  WorkspaceChange,
  WorkspaceMembers,
} from "./workspaces/manage.ts";
export { openableWorkspace, usersWhoCanOpen } from "./workspaces/access.ts";
export type {
  Member,
  MemberName,
  MembershipServices,
  OrganizationInput,
  OrganizationSummary,
} from "./organizations/organizations.ts";
