import type { Role } from "@mediaapp/shared";
import { withOrgContext } from "../db/client.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import { isModuleEnabled } from "./enabled.ts";
import type { ModuleContext, ModuleLogger } from "./manifest.ts";
import type { ModuleRegistry } from "./registry.ts";

/** The threshold for the slow-transaction warning outside production. */
export const SLOW_TRANSACTION_MS = 100;

export interface ModuleContextInput {
  services: MembershipServices;
  registry: ModuleRegistry;
  moduleId: string;
  orgId: string;
  user: { id: string; role: Role };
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
 * Builds the `ctx` a module's handler receives for one request (module
 * contract, section 5).
 */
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

  return {
    org: { id: orgId },
    user: { id: user.id, role: user.role },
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
          return await withOrgContext(services.db, orgId, work);
        } finally {
          clearTimeout(timer);
        }
      },
    },
    async can(permission) {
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

const contexts = new WeakMap<object, ModuleContext>();

/** Attaches a module context to a request. Called by core's route guard. */
export function attachModuleContext(request: object, ctx: ModuleContext): void {
  contexts.set(request, ctx);
}

/**
 * The `ctx` of a request to a module route. Core's route guard attaches it
 * before the module's handler runs.
 */
export function moduleContext(request: object): ModuleContext {
  const ctx = contexts.get(request);
  if (!ctx) {
    throw new Error("no module context: the request did not pass core's guard");
  }
  return ctx;
}
