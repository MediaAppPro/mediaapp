import { randomUUID } from "node:crypto";
import {
  type Transaction,
  withActorContext,
  withOrgContext,
} from "../db/client.ts";
import { writeNotification } from "../notifications/delivery.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import {
  type WorkspaceGrants,
  asWorkspaceUser,
  workspaceGrants,
} from "../workspaces/access.ts";
import { CORE_ID, CORE_PERMISSIONS } from "./core-permissions.ts";
import { isModuleEnabled } from "./enabled.ts";
import {
  CORE_CAPABILITIES,
  CORE_VIEWS,
  type EventEnvelope,
  type ModuleContext,
  type ModuleLogger,
  type ModuleUser,
  type ModuleWorkspace,
  type PermissionDeclaration,
  type RequestModuleContext,
} from "./manifest.ts";
import {
  currentTransaction,
  databaseNow,
  inTransaction,
  writeEvent,
  writeJob,
} from "./outbox.ts";
import type { ModuleRegistry } from "./registry.ts";
import { moduleSchemaName } from "./schema-name.ts";
import { readModuleSettings } from "./settings.ts";
import { availableWorkflowSteps } from "../workflows/catalog.ts";
import { workflowRunsOf } from "../workflows/moves.ts";

/** The threshold for the slow-transaction warning outside production. */
export const SLOW_TRANSACTION_MS = 100;

export interface ModuleContextInput {
  /** `encryptionKey` is needed to read a module's secret settings. */
  services: MembershipServices & { encryptionKey?: Buffer };
  registry: ModuleRegistry;
  moduleId: string;
  orgId: string;
  /** The signed-in user; omitted for event handlers and jobs. */
  user?: ModuleUser;
  /**
   * The workspace the request, event or job works in. For a request, core's
   * guard has checked that the user can open it.
   */
  workspace?: ModuleWorkspace;
  log: ModuleLogger;
  /**
   * Warn when a transaction is still open after this many milliseconds.
   * Undefined turns the warning off, as in production.
   */
  slowTransactionMs?: number;
  /**
   * Who caused the work when there is no user, such as the user behind the
   * event an event handler receives. `ctx.notify` leaves them out.
   */
  actorId?: string;
}

interface DeclaredPermission extends Pick<
  PermissionDeclaration,
  "scope" | "defaultRoles"
> {
  moduleId: string;
}

const permissionIndexes = new WeakMap<
  ModuleRegistry,
  Map<string, DeclaredPermission>
>();

/** Every permission core and the installed modules declare, by key. */
function permissionIndex(
  registry: ModuleRegistry,
): Map<string, DeclaredPermission> {
  let index = permissionIndexes.get(registry);
  if (!index) {
    index = new Map();
    for (const { key, scope, defaultRoles } of CORE_PERMISSIONS) {
      index.set(key, { moduleId: CORE_ID, scope, defaultRoles });
    }
    for (const manifest of registry.modules) {
      for (const { key, scope, defaultRoles } of manifest.permissions ?? []) {
        index.set(key, { moduleId: manifest.id, scope, defaultRoles });
      }
    }
    permissionIndexes.set(registry, index);
  }
  return index;
}

/**
 * Builds the `ctx` a module's handler receives (module contract, section 5):
 * for one request when a user is given, otherwise for an event handler or a
 * job.
 */
export function createModuleContext(
  input: ModuleContextInput & { user: ModuleUser },
): RequestModuleContext;
export function createModuleContext(input: ModuleContextInput): ModuleContext;
export function createModuleContext(input: ModuleContextInput): ModuleContext {
  const {
    services,
    registry,
    moduleId,
    orgId,
    user,
    workspace,
    log,
    slowTransactionMs,
    actorId,
  } = input;
  const permissions = permissionIndex(registry);
  const manifest = registry.module(moduleId);
  const emits = manifest?.events?.emits ?? [];
  const jobs = manifest?.jobs ?? {};
  const uses = manifest?.uses ?? [];
  const provides = Object.keys(manifest?.provides ?? {});
  /** Implementations built for this ctx, by capability. */
  const built = new Map<string, unknown>();
  let settings: Promise<Record<string, unknown>> | undefined;
  /** What the user holds in each workspace asked about, read once per ctx. */
  const grants = new Map<string, Promise<WorkspaceGrants | undefined>>();

  /** Runs `write` in the open `ctx.db.tx`, or in a short transaction. */
  const inOutbox = (write: (tx: Transaction) => Promise<void>) => {
    const tx = currentTransaction(orgId);
    return tx ? write(tx) : withOrgContext(services.db, orgId, write);
  };

  const self: ModuleContext = {
    org: { id: orgId },
    ...(user ? { user: { id: user.id, role: user.role } } : {}),
    ...(workspace
      ? { workspace: { id: workspace.id, number: workspace.number } }
      : {}),
    log,
    db: {
      async tx(work) {
        // A timer rather than a measurement afterwards, so a transaction
        // that never finishes is reported too.
        const timer =
          slowTransactionMs === undefined
            ? undefined
            : setTimeout(() => {
                log.warn(
                  { moduleId, thresholdMs: slowTransactionMs },
                  "transaction still open; keep transactions short and do slow work outside them",
                );
              }, slowTransactionMs);
        try {
          // A request's transaction acts for its user, so the policies of
          // workspace-level tables show only the workspaces they can open;
          // an event handler's or a job's acts for the whole organization
          // (section 20). Both are local to the transaction.
          return await withActorContext(
            services.db,
            orgId,
            user ? { userId: user.id } : "whole-organization",
            (tx) => inTransaction(tx, orgId, () => work(tx)),
          );
        } finally {
          clearTimeout(timer);
        }
      },
    },
    events: {
      async emit(name, payload, { version = 1 } = {}) {
        if (!emits.includes(name)) {
          throw new Error(
            `module "${moduleId}" emits "${name}", which is not under its events.emits`,
          );
        }
        if (!Number.isInteger(version) || version < 1) {
          throw new Error(`event version must be a positive whole number`);
        }
        const tx = currentTransaction(orgId);
        if (!tx) {
          throw new Error(
            "ctx.events.emit must be called inside ctx.db.tx, so the event commits with the change",
          );
        }
        const event: EventEnvelope = {
          id: randomUUID(),
          name,
          version,
          orgId,
          occurredAt: new Date().toISOString(),
          actor: user ? { type: "user", id: user.id } : { type: "system" },
          ...(workspace ? { workspaceId: workspace.id } : {}),
          payload: payload ?? null,
        };
        await writeEvent(tx, event);
        return event.id;
      },
    },
    queue(name) {
      if (!Object.hasOwn(jobs, name)) {
        throw new Error(
          `module "${moduleId}" has no job "${name}" under its jobs`,
        );
      }
      return {
        async add(data) {
          const id = randomUUID();
          await inOutbox(async (tx) =>
            writeJob(tx, {
              id,
              orgId,
              name,
              data: data ?? null,
              queuedAt: (await databaseNow(tx)).toISOString(),
              resumed: false,
              progress: null,
              ...(workspace ? { workspaceId: workspace.id } : {}),
            }),
          );
          return id;
        },
      };
    },
    async notify(type, input) {
      const tx = currentTransaction(orgId);
      if (!tx) {
        throw new Error(
          "ctx.notify must be called inside ctx.db.tx, so nothing is sent for a change that rolls back",
        );
      }
      return writeNotification(
        tx,
        registry,
        orgId,
        moduleId,
        user?.id ?? actorId ?? null,
        type,
        input,
      );
    },
    workflows: {
      async report(report, tx) {
        if (!manifest) throw new Error(`module "${moduleId}" is not installed`);
        await workflowRunsOf(self, () =>
          availableWorkflowSteps(services, registry, orgId),
        ).report(manifest, report, tx);
      },
    },
    async capability<T>(name: string): Promise<T | undefined> {
      const provider = registry.provider(name);
      if (
        !uses.includes(name) &&
        !provides.includes(name) &&
        !CORE_CAPABILITIES.includes(name) &&
        !registry.isRequired(name) &&
        provider?.kind !== "core"
      ) {
        throw new Error(
          `module "${moduleId}" asks for capability "${name}", which is not under its uses`,
        );
      }
      if (currentTransaction(orgId)) {
        throw new Error(
          "ctx.capability must not be called inside ctx.db.tx; call it before or after the transaction",
        );
      }
      if (!provider) return undefined;
      if (
        provider.kind === "module" &&
        provider.moduleId !== moduleId &&
        !(await isModuleEnabled(services, orgId, provider.moduleId))
      ) {
        return undefined;
      }
      if (!built.has(name)) {
        // The provider acts as itself, for the caller's organization and user.
        const providerId =
          provider.kind === "module" ? provider.moduleId : "core";
        built.set(
          name,
          provider.create(
            providerId === moduleId
              ? self
              : createModuleContext({ ...input, moduleId: providerId }),
            { moduleId },
          ),
        );
      }
      return built.get(name) as T;
    },
    async reads(name) {
      if (currentTransaction(orgId)) {
        throw new Error(
          "ctx.reads must not be called inside ctx.db.tx; call it before the transaction",
        );
      }
      if (!manifest?.reads?.includes(name)) return null;
      // The manifest check made it `<module-id>.<view>`, both safe to quote.
      const [ownerId = "", view = ""] = name.split(".");
      if (CORE_VIEWS.includes(name)) return `"${ownerId}"."${view}"`;
      const owner = registry.module(ownerId);
      if (!owner?.publishes?.includes(view)) return null;
      if (!(await isModuleEnabled(services, orgId, ownerId))) return null;
      return `"${moduleSchemaName(ownerId)}"."${view}"`;
    },
    settings: {
      get<T>() {
        settings ??= readModuleSettings(
          services,
          registry,
          orgId,
          moduleId,
          log,
        );
        // A failed read is not kept, so the next call tries again.
        settings.catch(() => {
          settings = undefined;
        });
        return settings as Promise<T>;
      },
    },
    async can(permission, options) {
      if (!user) return false;
      const declared = permissions.get(permission);
      if (!declared) return false;
      // The permissions of a disabled module are kept but grant nothing.
      // Core's are always on.
      if (
        declared.moduleId !== moduleId &&
        declared.moduleId !== CORE_ID &&
        !(await isModuleEnabled(services, orgId, declared.moduleId))
      ) {
        return false;
      }
      if (declared.scope === "organization") {
        return (
          user.role === "owner" || declared.defaultRoles.includes(user.role)
        );
      }
      // Workspace-scoped (section 20): in the workspace given, by default
      // `ctx.workspace`; with none, false.
      const workspaceId =
        options === undefined ? workspace?.id : options.workspace;
      if (!workspaceId) return false;
      let held = grants.get(workspaceId);
      if (!held) {
        held = asWorkspaceUser(services.db, orgId, user.id, (tx) =>
          workspaceGrants(tx, orgId, workspaceId),
        );
        grants.set(workspaceId, held);
        // A failed read is not kept, so the next call tries again.
        held.catch(() => grants.delete(workspaceId));
      }
      const found = await held;
      return (
        found !== undefined &&
        (found.all || found.permissions.includes(permission))
      );
    },
  };
  return self;
}

const contexts = new WeakMap<object, RequestModuleContext>();

/** Attaches a module context to a request. Called by core's route guard. */
export function attachModuleContext(
  request: object,
  ctx: RequestModuleContext,
): void {
  contexts.set(request, ctx);
}

/**
 * The `ctx` of a request to a module route. Core's route guard attaches it
 * before the module's handler runs.
 */
export function moduleContext(request: object): RequestModuleContext {
  const ctx = contexts.get(request);
  if (!ctx) {
    throw new Error("no module context: the request did not pass core's guard");
  }
  return ctx;
}
