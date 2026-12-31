// The module entry, `@mediaapp/core` (module contract, section 3): what a
// module's server package may import. Everything else a module needs comes
// through `ctx`. What only the host uses is in `host.ts`
// (`@mediaapp/core/host`), which lint refuses in module packages.

export type { Transaction } from "./db/client.ts";
export { CoreError, type CoreErrorOptions } from "./errors.ts";
export { defineModule } from "./modules/manifest.ts";
export type {
  CanOptions,
  CapabilityCaller,
  CapabilityFactory,
  Duration,
  EventActor,
  EventEnvelope,
  EventHandler,
  JobDefinition,
  JobHandler,
  JobRun,
  ModuleContext,
  ModuleLogger,
  ModuleManifest,
  ModuleUser,
  ModuleWorkspace,
  NotificationTypeDeclaration,
  PermissionDeclaration,
  RequestModuleContext,
  WhenDisabled,
} from "./modules/manifest.ts";
export { moduleContext } from "./modules/context.ts";
export { defineWorkflowStep } from "./workflows/steps.ts";
export type {
  SystemStep,
  SystemStepHandler,
  WorkflowStepType,
} from "./workflows/steps.ts";
