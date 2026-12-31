import {
  ITEMS_CAPABILITY,
  NOTIFICATION_TYPE,
  NOTIFICATION_TYPE_MAX,
  type NotifyInput,
  type NotificationKind,
  PERMISSION_SCOPES,
  RESERVED_MODULE_IDS,
  type PermissionScope,
  ROLES,
  type Role,
  STARTING_WORKSPACE_ROLES,
  type SettingsSchema,
  TEAMS_CAPABILITY,
  WORKFLOW_EVENT_SOURCE,
  WORKFLOW_STEPS_VIEW,
  type WorkflowReport,
  notificationKindProblems,
  settingsSchemaProblems,
} from "@mediaapp/shared";
import type { Transaction } from "../db/client.ts";
import { CORE_ID } from "./core-permissions.ts";
import {
  type WorkflowStepType,
  workflowStepProblems,
} from "../workflows/steps.ts";

/**
 * The server manifest of a module (module contract, section 4).
 *
 * Members whose runtime shape is built in later issues (routes, settings) are
 * typed loosely here and tightened when that part is implemented.
 */

/**
 * A logger with the module, organization and user attached. Messages are for
 * operators; users never see them.
 */
export interface ModuleLogger {
  debug(fields: object, message?: string): void;
  info(fields: object, message?: string): void;
  warn(fields: object, message?: string): void;
  error(fields: object, message?: string): void;
}

/** A signed-in user and their role in the organization. */
export interface ModuleUser {
  readonly id: string;
  readonly role: Role;
}

/** Who caused an event. */
export type EventActor = { type: "user"; id: string } | { type: "system" };

/** An event as subscribers receive it (module contract, section 10). */
export interface EventEnvelope<P = unknown> {
  id: string;
  /** `<capability>.<entity>.<past-tense-verb>`. */
  name: string;
  version: number;
  orgId: string;
  /** ISO 8601, UTC. */
  occurredAt: string;
  actor: EventActor;
  /**
   * The id of the workspace the event was emitted in (`ctx.workspace` of
   * the emitter); absent when it was emitted in none.
   */
  workspaceId?: string;
  payload: P;
}

/** The workspace a handler works in (module contract, section 20). */
export interface ModuleWorkspace {
  /** The id modules store and pass. */
  readonly id: string;
  /** What people see in URLs; never stored by a module. */
  readonly number: number;
}

/** Options of `ctx.can`. */
export interface CanOptions {
  /**
   * The id of the workspace a workspace-scoped permission is checked in:
   * the record's own when acting on an existing record. Omit the options
   * to check in `ctx.workspace`. Ignored for organization-scoped ones.
   */
  workspace?: string | null;
}

/**
 * What a module receives in every handler (module contract, section 5).
 */
export interface ModuleContext {
  /** The organization the handler works in. */
  readonly org: { readonly id: string };
  /**
   * The signed-in user. Present in route handlers; absent in event handlers
   * and jobs, which run on no one's request.
   */
  readonly user?: ModuleUser;
  /**
   * The workspace the request, event or job works in, or undefined. For a
   * request, the workspace its header names, which core has checked the
   * user can open; for an event or a job, the one it was created in.
   */
  readonly workspace?: ModuleWorkspace;
  readonly log: ModuleLogger;
  readonly db: {
    /**
     * Runs `work` in a short transaction scoped to the organization. No
     * external I/O and no capability calls inside, except a core function
     * marked as transaction-safe that is given `tx` (section 6). For a
     * request it acts for the user, so workspace-level tables show only the
     * rows of workspaces they can open; for an event handler or a job it
     * acts for the whole organization, archived workspaces included
     * (section 20).
     */
    tx<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
  };
  readonly events: {
    /**
     * Publishes one of this module's events through the outbox. Must be
     * called inside `ctx.db.tx`, so the event commits or rolls back with the
     * data change. Returns the event id.
     */
    emit(
      name: string,
      payload: unknown,
      options?: { version?: number },
    ): Promise<string>;
  };
  /**
   * One of this module's own jobs. `add` writes it to the outbox: inside
   * `ctx.db.tx` it commits with that transaction, otherwise in a short one of
   * its own. Returns the job id.
   */
  queue(name: string): { add(data?: unknown): Promise<string> };
  /**
   * Sends one of this module's notification types to users of the
   * organization, named in `to` or as members of the teams in `teams`,
   * through the outbox. Must be called inside `ctx.db.tx`, so nothing is
   * sent for a change that rolls back. Core delivers it later, expanding
   * each active team into its members at that moment, once per person:
   * only to members, never to the user who caused it, and not to those who
   * turned the type off or muted the `groupKey`. Returns the source id.
   */
  notify(type: string, input: NotifyInput): Promise<string>;
  readonly workflows: {
    /**
     * Tells core that a step of one of this module's own step types is
     * finished, with one of the type's outcomes, or `failed` with the reason
     * in `note` (section 14). A step a person performs is reported for the
     * user, who must hold it; an event handler or a job names them in
     * `userId`. Transaction-safe: inside `ctx.db.tx` give it `tx`, and it
     * commits or rolls back with the module's own changes.
     */
    report(report: WorkflowReport, tx?: object): Promise<void>;
  };
  readonly settings: {
    /**
     * This module's settings for the organization: defaults applied, secrets
     * decrypted. Read once per `ctx`. Never log what it returns.
     */
    get<T = Record<string, unknown>>(): Promise<T>;
  };
  /**
   * A capability's implementation, or `undefined` when no installed module
   * provides it or its provider is disabled for the organization (sections
   * 10 and 15). Only for capabilities under `uses`, provided by this module
   * or declared by core. Never inside `ctx.db.tx`, and neither are calls to
   * what it returns, except a core function marked as transaction-safe.
   */
  capability<T = unknown>(name: string): Promise<T | undefined>;
  /**
   * The qualified name of another module's published view, given as
   * `<module-id>.<view>`: quoted, so it goes into a query as it is
   * (`sql.raw(name)`). `null` when the view is not under this module's
   * `reads`, when that module is not in the build or does not publish it, or
   * when it is disabled for the organization (section 10). Ask on every
   * request and handle `null`. A view of core's is always there. Never inside
   * `ctx.db.tx`.
   */
  reads(view: string): Promise<string | null>;
  /**
   * Whether the user holds a permission declared by core or an installed
   * module. Always false without a user, and for a permission of a disabled
   * module. A workspace-scoped permission is checked in `options.workspace`,
   * or in `ctx.workspace` when no options are given, and is false with no
   * workspace or in one the user cannot open (module contract, section 20).
   */
  can(permission: string, options?: CanOptions): Promise<boolean>;
}

/** The `ctx` of a route handler, which always has a user. */
export interface RequestModuleContext extends ModuleContext {
  readonly user: ModuleUser;
}

/** Who asked for a capability: a module's id, or `core`. */
export interface CapabilityCaller {
  readonly moduleId: string;
}

/**
 * Builds a capability's implementation for one request. `ctx` is the
 * provider's own, for the caller's organization and user; `caller` says who
 * asked, for a provider that limits what each caller may touch.
 */
export type CapabilityFactory = (
  ctx: ModuleContext,
  caller: CapabilityCaller,
) => unknown;

export type EventHandler = (
  ctx: ModuleContext,
  event: EventEnvelope,
) => unknown;

/** The run of a job, as its handler sees it. */
export interface JobRun {
  /** Stays the same across retries, parking and resuming. */
  readonly id: string;
  /**
   * True when the job was parked while its module was disabled and now runs
   * again. The handler checks its preconditions again (section 8).
   */
  readonly resumed: boolean;
  /** The last value given to `saveProgress`, or null. */
  readonly progress: unknown;
  /**
   * Records progress. If the module has been disabled since the job started,
   * it then throws, which stops the handler; core parks the job with this
   * progress.
   */
  saveProgress(progress: unknown): Promise<void>;
}

export type JobHandler = (
  ctx: ModuleContext,
  data: unknown,
  job: JobRun,
) => unknown;

/** What happens to a job while its module is disabled (section 8). */
export type WhenDisabled = "expire" | "resume" | "hold";

/** A whole number followed by s, m, h or d, for example `"7d"`. */
export type Duration = `${number}${"s" | "m" | "h" | "d"}`;

export type JobDefinition =
  | { run: JobHandler; whenDisabled: "expire"; expireAfter: Duration }
  | { run: JobHandler; whenDisabled: "resume" | "hold" };

/** A notification type a module sends (#92). */
export interface NotificationTypeDeclaration {
  /** Whether a user receives it until they choose otherwise. */
  default: "on" | "off";
  /**
   * `organization`: about the organization, delivered to any member.
   * `workspace`: about one workspace, sent with that workspace's id and
   * delivered only to recipients who can open it (module contract,
   * section 5).
   */
  scope: PermissionScope;
  /**
   * What it says, in both languages, and where it leads (#202): the same
   * declaration the module's web manifest takes, from the module's
   * `notifications` package.
   */
  kind: NotificationKind;
}

export interface PermissionDeclaration {
  /** Namespaced by the module id, for example `projects.task.create`. */
  key: string;
  /**
   * `organization`: granted by the organization role, from `defaultRoles`.
   * `workspace`: granted by the roles a person holds in the workspace in
   * question (module contract, section 20).
   */
  scope: PermissionScope;
  /**
   * For `organization`, the organization roles that hold it. For
   * `workspace`, the starting workspace roles core gives it to once per
   * organization; from then on the stored grants decide.
   */
  defaultRoles: readonly string[];
}

export interface ModuleManifest {
  /** Lower-case kebab, unique, never changes. */
  id: string;
  /** Capabilities this module implements. */
  provides?: Readonly<Record<string, CapabilityFactory>>;
  /** Capabilities it can use if present. Always optional. */
  uses?: readonly string[];
  /**
   * The read-only views in this module's own schema that other modules may
   * read, by name, such as `task_status`. Kept stable. Each is created
   * `WITH (security_invoker = true)` and exposes `org_id`, or core refuses
   * to start (section 10).
   */
  publishes?: readonly string[];
  /**
   * The published views of other modules this module reads, each as
   * `<module-id>.<view>`, and core's view of the steps that items are at, as
   * `core.workflow_steps_view`. Always optional; see `ctx.reads`.
   */
  reads?: readonly string[];
  permissions?: readonly PermissionDeclaration[];
  events?: {
    emits?: readonly string[];
    subscribes?: Readonly<Record<string, EventHandler>>;
  };
  /** A Fastify plugin, mounted at `/api/m/<id>`. */
  routes?: (app: never, options: never) => unknown;
  jobs?: Readonly<Record<string, JobDefinition>>;
  /**
   * The module's migrations folder (drizzle-kit output), as a `file:` URL
   * built from the module's own file:
   * `new URL("./migrations/", import.meta.url)`.
   */
  migrations?: URL;
  /**
   * Per-organization settings: a Zod object whose fields are all optional or
   * defaulted. Wrap secret fields in `secretSetting()` from
   * `@mediaapp/shared`.
   */
  settings?: SettingsSchema;
  /**
   * The notification types this module sends with `ctx.notify`, by type:
   * lower-case snake, such as `task_assigned`. The full key is
   * `<module-id>.<type>`.
   */
  notifications?: Readonly<Record<string, NotificationTypeDeclaration>>;
  /**
   * Step types offered to the workflow engine, each made with
   * `defineWorkflowStep` (section 14).
   */
  workflowSteps?: readonly WorkflowStepType[];
  onEnable?: (ctx: ModuleContext) => unknown;
  onDisable?: (ctx: ModuleContext) => unknown;
}

/** Thrown when a manifest breaks the module contract. */
export class ModuleDefinitionError extends Error {
  override name = "ModuleDefinitionError";
}

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** A view's name: lower-case snake, so it means the same quoted or not. */
const VIEW_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const DURATION = /^[1-9][0-9]*[smhd]$/;
const POLICIES: readonly string[] = ["expire", "resume", "hold"];

/** PostgreSQL limits identifiers to 63 bytes: an id names a schema. */
const MAX_ID_LENGTH = 63;
const MAX_VIEW_LENGTH = 63;

/** Ids no module may take (see `RESERVED_MODULE_IDS` in shared). */
const RESERVED_IDS = RESERVED_MODULE_IDS;

/**
 * Capabilities core itself provides. They are always present, so modules never
 * list them under `uses`, and any module may subscribe to their events.
 */
export const CORE_CAPABILITIES: readonly string[] = [
  ITEMS_CAPABILITY,
  TEAMS_CAPABILITY,
];

/**
 * The views core itself publishes, as a module names them under `reads`:
 * items (module contract, section 11), which needs no entry there, and the
 * steps that items are at (section 14).
 */
export const CORE_VIEWS: readonly string[] = [
  "core.items_view",
  WORKFLOW_STEPS_VIEW,
];

/** `<capability>.<entity>.<past-tense-verb>`, each part lower-case kebab. */
function isEventName(name: string): boolean {
  const parts = name.split(".");
  return parts.length === 3 && parts.every((part) => KEBAB.test(part));
}

/** The capability an event belongs to: the first part of its name. */
export function eventCapability(name: string): string {
  return name.split(".", 1)[0] ?? "";
}

export function isModuleId(id: string): boolean {
  return (
    KEBAB.test(id) &&
    id.length <= MAX_ID_LENGTH &&
    !RESERVED_IDS.includes(id) &&
    !id.startsWith("pg-")
  );
}

function isViewName(name: string): boolean {
  return VIEW_NAME.test(name) && name.length <= MAX_VIEW_LENGTH;
}

export function isCapabilityName(name: string): boolean {
  return KEBAB.test(name);
}

/**
 * Every rule the manifest breaks, as messages for the operator.
 * `coreCapabilities` are the capabilities whose events any module may
 * subscribe to.
 */
export function validateManifest(
  manifest: ModuleManifest,
  coreCapabilities: readonly string[] = CORE_CAPABILITIES,
): string[] {
  const { id } = manifest;
  if (typeof id !== "string" || !isModuleId(id)) {
    return [
      `module id ${JSON.stringify(id)} must be lower-case kebab, at most ${MAX_ID_LENGTH} characters, not start with "pg-" and not be one of: ${RESERVED_IDS.join(", ")}`,
    ];
  }

  const problems: string[] = [];
  const at = `module "${id}"`;

  for (const name of Object.keys(manifest.provides ?? {})) {
    if (!isCapabilityName(name)) {
      problems.push(`${at} provides "${name}", which is not lower-case kebab`);
    } else if (name === WORKFLOW_EVENT_SOURCE) {
      problems.push(
        `${at} provides "${name}", a name core keeps for the events of workflows`,
      );
    }
  }

  const uses = manifest.uses ?? [];
  for (const name of uses) {
    if (!isCapabilityName(name)) {
      problems.push(`${at} uses "${name}", which is not lower-case kebab`);
    }
  }
  if (new Set(uses).size !== uses.length) {
    problems.push(`${at} lists a capability under "uses" more than once`);
  }

  problems.push(...publishesProblems(at, manifest.publishes));
  problems.push(...readsProblems(at, id, manifest.reads));

  problems.push(...permissionProblems(at, id, manifest.permissions));

  const provided = Object.keys(manifest.provides ?? {});
  const events = manifest.events ?? {};
  const badEventName = (name: string) =>
    `${at} names event "${name}", which must be <capability>.<entity>.<past-tense-verb>`;

  const emits = events.emits ?? [];
  for (const name of emits) {
    if (!isEventName(name)) {
      problems.push(badEventName(name));
    } else if (!provided.includes(eventCapability(name))) {
      problems.push(
        `${at} emits "${name}", but a module may only emit events of a capability it provides`,
      );
    }
  }
  if (new Set(emits).size !== emits.length) {
    problems.push(`${at} lists an event under "emits" more than once`);
  }

  for (const name of Object.keys(events.subscribes ?? {})) {
    if (!isEventName(name)) {
      problems.push(badEventName(name));
      continue;
    }
    const capability = eventCapability(name);
    if (
      !uses.includes(capability) &&
      !provided.includes(capability) &&
      !coreCapabilities.includes(capability) &&
      capability !== WORKFLOW_EVENT_SOURCE
    ) {
      problems.push(
        `${at} subscribes to "${name}", but "${capability}" is not under its "uses", not a capability it provides and not a core capability`,
      );
    }
  }

  const migrations: unknown = manifest.migrations;
  if (
    migrations !== undefined &&
    !(migrations instanceof URL && migrations.protocol === "file:")
  ) {
    problems.push(
      `${at} must give migrations as a file: URL, such as new URL("./migrations/", import.meta.url)`,
    );
  }
  if (manifest.settings !== undefined) {
    for (const problem of settingsSchemaProblems(manifest.settings)) {
      problems.push(`${at}: ${problem}`);
    }
  }

  for (const [name, job] of Object.entries(manifest.jobs ?? {})) {
    const where = `${at} job "${name}"`;
    if (!name.startsWith(`${id}.`)) {
      problems.push(`${where} must have a key that starts with "${id}."`);
    }
    if (typeof job.run !== "function") {
      problems.push(`${where} has no run function`);
    }
    const policy: unknown = job.whenDisabled;
    if (typeof policy !== "string" || !POLICIES.includes(policy)) {
      problems.push(
        `${where} must declare whenDisabled as "expire", "resume" or "hold"`,
      );
      continue;
    }
    const expireAfter: unknown =
      "expireAfter" in job ? job.expireAfter : undefined;
    if (policy === "expire") {
      if (typeof expireAfter !== "string" || !DURATION.test(expireAfter)) {
        problems.push(
          `${where} uses whenDisabled "expire" and needs expireAfter such as "7d"`,
        );
      }
    } else if (expireAfter !== undefined) {
      problems.push(
        `${where} sets expireAfter, which only applies to whenDisabled "expire"`,
      );
    }
  }

  problems.push(...notificationProblems(at, manifest.notifications));
  problems.push(...workflowStepProblems(at, id, manifest.workflowSteps));

  return problems;
}

/** What is wrong with a manifest's `publishes`. */
function publishesProblems(at: string, publishes: unknown): string[] {
  if (publishes === undefined) return [];
  if (!Array.isArray(publishes)) {
    return [`${at} must give publishes as a list of view names`];
  }
  const problems: string[] = [];
  for (const view of publishes as unknown[]) {
    if (typeof view !== "string" || !isViewName(view)) {
      problems.push(
        `${at} publishes ${JSON.stringify(view)}, which must be the name of a view in its own schema: lower-case snake, such as task_status, at most ${MAX_VIEW_LENGTH} characters`,
      );
    }
  }
  if (new Set(publishes).size !== publishes.length) {
    problems.push(`${at} lists a view under "publishes" more than once`);
  }
  return problems;
}

/** What is wrong with the `reads` of the module `id`. */
function readsProblems(at: string, id: string, reads: unknown): string[] {
  if (reads === undefined) return [];
  if (!Array.isArray(reads)) {
    return [`${at} must give reads as a list of <module-id>.<view>`];
  }
  const problems: string[] = [];
  for (const entry of reads as unknown[]) {
    const [owner, view, ...rest] =
      typeof entry === "string" ? entry.split(".") : [];
    if (owner === CORE_ID) {
      if (!CORE_VIEWS.includes(entry as string)) {
        problems.push(
          `${at} reads ${JSON.stringify(entry)}, which core does not publish; its views are ${CORE_VIEWS.join(", ")}`,
        );
      }
    } else if (owner === id) {
      problems.push(
        `${at} reads ${JSON.stringify(entry)}, a view of its own; reads lists only other modules' views`,
      );
    } else if (
      owner === undefined ||
      view === undefined ||
      rest.length > 0 ||
      !isModuleId(owner) ||
      !isViewName(view)
    ) {
      problems.push(
        `${at} reads ${JSON.stringify(entry)}, which must be <module-id>.<view> of another module, such as review.approvals`,
      );
    }
  }
  if (new Set(reads).size !== reads.length) {
    problems.push(`${at} lists a view under "reads" more than once`);
  }
  return problems;
}

/** The roles `defaultRoles` may name, by scope. */
const DEFAULT_ROLES: Record<PermissionScope, readonly string[]> = {
  organization: ROLES,
  workspace: STARTING_WORKSPACE_ROLES,
};

/**
 * What is wrong with a list of permission declarations whose keys must
 * start with `<prefix>.`. Core checks its own declarations with this too.
 */
export function permissionProblems(
  at: string,
  prefix: string,
  permissions: unknown,
): string[] {
  if (permissions === undefined) return [];
  if (!Array.isArray(permissions)) {
    return [`${at} must give permissions as a list`];
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const permission of permissions as unknown[]) {
    const { key, scope, defaultRoles } = (permission ?? {}) as {
      key?: unknown;
      scope?: unknown;
      defaultRoles?: unknown;
    };
    if (typeof key !== "string") {
      problems.push(`${at} declares a permission without a key`);
      continue;
    }
    const where = `${at} permission "${key}"`;
    if (!key.startsWith(`${prefix}.`)) {
      problems.push(
        `${at} declares permission "${key}", which must start with "${prefix}."`,
      );
    }
    if (seen.has(key)) {
      problems.push(`${at} declares permission "${key}" twice`);
    }
    seen.add(key);
    if (
      typeof scope !== "string" ||
      !(PERMISSION_SCOPES as readonly string[]).includes(scope)
    ) {
      problems.push(
        `${where} must declare scope as "organization" or "workspace"`,
      );
      continue;
    }
    const allowed = DEFAULT_ROLES[scope as PermissionScope];
    if (
      !Array.isArray(defaultRoles) ||
      !defaultRoles.every(
        (role): role is string =>
          typeof role === "string" && allowed.includes(role),
      )
    ) {
      problems.push(
        `${where} has scope "${scope}", so defaultRoles may only name ${allowed.map((role) => `"${role}"`).join(", ")}`,
      );
    } else if (
      scope === "workspace" &&
      defaultRoles.length > 0 &&
      !defaultRoles.includes("manager")
    ) {
      // A manager gives only roles whose permissions they hold (#119), so
      // the starting Manager must hold what the other starting roles do.
      problems.push(
        `${where} gives ${defaultRoles.map((role) => `"${role}"`).join(", ")} by default, so defaultRoles must also name "manager"`,
      );
    }
  }
  return problems;
}

const NOTIFICATION_FIELDS: readonly string[] = ["default", "scope", "kind"];

/** What is wrong with a manifest's `notifications`. */
function notificationProblems(at: string, notifications: unknown): string[] {
  if (notifications === undefined) return [];
  if (
    typeof notifications !== "object" ||
    notifications === null ||
    Array.isArray(notifications)
  ) {
    return [`${at} must give notifications as an object of types`];
  }
  const problems: string[] = [];
  for (const [type, declaration] of Object.entries(notifications)) {
    const where = `${at} notification type ${JSON.stringify(type)}`;
    if (!NOTIFICATION_TYPE.test(type) || type.length > NOTIFICATION_TYPE_MAX) {
      problems.push(
        `${where} must be lower-case snake, such as task_assigned, at most ${NOTIFICATION_TYPE_MAX} characters`,
      );
      continue;
    }
    if (typeof declaration !== "object" || declaration === null) {
      problems.push(
        `${where} must be an object with its default, scope and kind`,
      );
      continue;
    }
    const value: unknown = (declaration as { default?: unknown }).default;
    if (value !== "on" && value !== "off") {
      problems.push(`${where} must declare default as "on" or "off"`);
    }
    const scope: unknown = (declaration as { scope?: unknown }).scope;
    if (
      typeof scope !== "string" ||
      !(PERMISSION_SCOPES as readonly string[]).includes(scope)
    ) {
      problems.push(
        `${where} must declare scope as "organization" or "workspace"`,
      );
    }
    for (const problem of notificationKindProblems(
      (declaration as { kind?: unknown }).kind,
    )) {
      problems.push(`${where} ${problem}`);
    }
    for (const field of Object.keys(declaration)) {
      if (!NOTIFICATION_FIELDS.includes(field)) {
        problems.push(`${where} has unknown field "${field}"`);
      }
    }
  }
  return problems;
}

/**
 * Declares a module. A module's server package exports exactly one of these.
 * Throws if the manifest breaks the contract, so a broken module stops the
 * application at startup.
 */
export function defineModule<const M extends ModuleManifest>(manifest: M): M {
  const problems = validateManifest(manifest);
  if (problems.length > 0) {
    throw new ModuleDefinitionError(problems.join("\n"));
  }
  return manifest;
}
