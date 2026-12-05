import { randomUUID } from "node:crypto";
import { type Transaction, withOrgContext } from "../db/client.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { isModuleEnabled } from "./enabled.ts";
import type {
  EventEnvelope,
  ModuleContext,
  ModuleLogger,
  ModuleUser,
  RequestModuleContext,
} from "./manifest.ts";
import {
  currentTransaction,
  inTransaction,
  writeEvent,
  writeJob,
} from "./outbox.ts";
import type { ModuleRegistry } from "./registry.ts";

/** The threshold for the slow-transaction warning outside production. */
export const SLOW_TRANSACTION_MS = 100;

export interface ModuleContextInput {
  services: MembershipServices;
  registry: ModuleRegistry;
  moduleId: string;
  orgId: string;
  /** The signed-in user; omitted for event handlers and jobs. */
  user?: ModuleUser;
  log: ModuleLogger;
  /**
   * Warn when a transaction is still open after this many milliseconds.
   * Undefined turns the warning off, as in production.
   */
  slowTransactionMs?: number;
}

interface DeclaredPermission {
  moduleId: string;
  defaultRoles: readonly string[];
}

const permissionIndexes = new WeakMap<
  ModuleRegistry,
  Map<string, DeclaredPermission>
>();

/** Every permission the installed modules declare, by key. */
function permissionIndex(
  registry: ModuleRegistry,
): Map<string, DeclaredPermission> {
  let index = permissionIndexes.get(registry);
  if (!index) {
    index = new Map();
    for (const manifest of registry.modules) {
      for (const { key, defaultRoles } of manifest.permissions ?? []) {
        index.set(key, { moduleId: manifest.id, defaultRoles });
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
export function createModuleContext({
  services,
  registry,
  moduleId,
  orgId,
  user,
  log,
  slowTransactionMs,
}: ModuleContextInput): ModuleContext {
  const permissions = permissionIndex(registry);
  const manifest = registry.module(moduleId);
  const emits = manifest?.events?.emits ?? [];
  const jobs = manifest?.jobs ?? {};

  /** Runs `write` in the open `ctx.db.tx`, or in a short transaction. */
  const inOutbox = (write: (tx: Transaction) => Promise<void>) => {
    const tx = currentTransaction(orgId);
    return tx ? write(tx) : withOrgContext(services.db, orgId, write);
  };

  return {
    org: { id: orgId },
    ...(user ? { user: { id: user.id, role: user.role } } : {}),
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
          return await withOrgContext(services.db, orgId, (tx) =>
            inTransaction(tx, orgId, () => work(tx)),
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
          await inOutbox((tx) =>
            writeJob(tx, {
              id,
              orgId,
              name,
              data: data ?? null,
              queuedAt: new Date().toISOString(),
              resumed: false,
              progress: null,
            }),
          );
          return id;
        },
      };
    },
    async can(permission) {
      if (!user) return false;
      const declared = permissions.get(permission);
      if (!declared) return false;
      // The permissions of a disabled module are kept but grant nothing.
      if (
        declared.moduleId !== moduleId &&
        !(await isModuleEnabled(services, orgId, declared.moduleId))
      ) {
        return false;
      }
      return user.role === "owner" || declared.defaultRoles.includes(user.role);
    },
  };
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
