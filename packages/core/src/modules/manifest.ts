/**
 * The server manifest of a module (module contract, section 4).
 *
 * Members whose runtime shape is built in later issues (the module context,
 * routes, settings, workflow steps) are typed loosely here and tightened when
 * that part is implemented.
 */

/** What a module receives in every handler. Members arrive with #15. */
export type ModuleContext = Readonly<Record<never, never>>;

/** Builds a capability's implementation for one request. */
export type CapabilityFactory = (ctx: ModuleContext) => unknown;

export type EventHandler = (ctx: ModuleContext, event: unknown) => unknown;

export type JobHandler = (ctx: ModuleContext, data: unknown) => unknown;

/** What happens to a job while its module is disabled (section 8). */
export type WhenDisabled = "expire" | "resume" | "hold";

/** A whole number followed by s, m, h or d, for example `"7d"`. */
export type Duration = `${number}${"s" | "m" | "h" | "d"}`;

export type JobDefinition =
  | { run: JobHandler; whenDisabled: "expire"; expireAfter: Duration }
  | { run: JobHandler; whenDisabled: "resume" | "hold" };

export interface PermissionDeclaration {
  /** Namespaced by the module id, for example `projects.task.create`. */
  key: string;
  defaultRoles: readonly string[];
}

export interface ModuleManifest {
  /** Lower-case kebab, unique, never changes. */
  id: string;
  /** Capabilities this module implements. */
  provides?: Readonly<Record<string, CapabilityFactory>>;
  /** Capabilities it can use if present. Always optional. */
  uses?: readonly string[];
  permissions?: readonly PermissionDeclaration[];
  events?: {
    emits?: readonly string[];
    subscribes?: Readonly<Record<string, EventHandler>>;
  };
  /** A Fastify plugin, mounted at `/api/m/<id>`. */
  routes?: (app: never, options: never) => unknown;
  jobs?: Readonly<Record<string, JobDefinition>>;
  /** Path of the module's migrations folder. */
  migrations?: string;
  /** Per-organization settings schema. */
  settings?: unknown;
  /** Step types offered to the workflow engine. */
  workflowSteps?: readonly unknown[];
  onEnable?: (ctx: ModuleContext) => unknown;
  onDisable?: (ctx: ModuleContext) => unknown;
}

/** Thrown when a manifest breaks the module contract. */
export class ModuleDefinitionError extends Error {
  override name = "ModuleDefinitionError";
}

const KEBAB = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const DURATION = /^[1-9][0-9]*[smhd]$/;
const POLICIES: readonly string[] = ["expire", "resume", "hold"];

/** PostgreSQL limits identifiers to 63 bytes, and the id names a schema. */
const MAX_ID_LENGTH = 63;

/** Ids whose schema name PostgreSQL or core already uses. */
const RESERVED_IDS: readonly string[] = [
  "auth",
  "core",
  "drizzle",
  "information-schema",
  "public",
];

/**
 * Capabilities core itself provides. They are always present, so modules never
 * list them under `uses`, and any module may subscribe to their events. None
 * yet; core adds them as it grows.
 */
export const CORE_CAPABILITIES: readonly string[] = [];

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

  const seenPermissions = new Set<string>();
  for (const permission of manifest.permissions ?? []) {
    if (!permission.key.startsWith(`${id}.`)) {
      problems.push(
        `${at} declares permission "${permission.key}", which must start with "${id}."`,
      );
    }
    if (seenPermissions.has(permission.key)) {
      problems.push(`${at} declares permission "${permission.key}" twice`);
    }
    seenPermissions.add(permission.key);
  }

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
      !coreCapabilities.includes(capability)
    ) {
      problems.push(
        `${at} subscribes to "${name}", but "${capability}" is not under its "uses", not a capability it provides and not a core capability`,
      );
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
