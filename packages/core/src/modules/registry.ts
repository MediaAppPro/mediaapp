import {
  ITEMS_CAPABILITY,
  SEARCH_CAPABILITY,
  TEAMS_CAPABILITY,
} from "@mediaapp/shared";
import { createItemsCapability } from "../items/items.ts";
import { createPostgresSearch } from "../search/postgres.ts";
import { createTeamsCapability } from "../teams/capability.ts";
import {
  CORE_CAPABILITIES,
  type CapabilityFactory,
  type ModuleManifest,
  isCapabilityName,
  validateManifest,
} from "./manifest.ts";

/**
 * A capability core cannot run without (module contract, section 16). Core
 * declares it and usually ships a default; an installed module may provide it
 * instead.
 */
export interface RequiredCapability {
  name: string;
  coreDefault?: CapabilityFactory;
}

/** The capabilities core requires, each with core's default provider. */
export const CORE_REQUIRED_CAPABILITIES: readonly RequiredCapability[] = [
  { name: SEARCH_CAPABILITY, coreDefault: createPostgresSearch },
];

/**
 * The capabilities core declares and provides itself, which no module may
 * provide (module contract, section 11).
 */
export const CORE_PROVIDED_CAPABILITIES: Readonly<
  Record<string, CapabilityFactory>
> = {
  [ITEMS_CAPABILITY]: createItemsCapability,
  [TEAMS_CAPABILITY]: createTeamsCapability,
};

/** What core declares to the registry. Defaults to core's own lists. */
export interface CoreDeclarations {
  /** Capabilities core cannot run without. */
  required?: readonly RequiredCapability[];
  /** Capabilities core provides itself; any module may subscribe to their events. */
  capabilities?: readonly string[];
  /** Core's implementations of the capabilities it provides itself. */
  provided?: Readonly<Record<string, CapabilityFactory>>;
}

/** Who provides a capability in this build. */
export type CapabilityProvider =
  | { kind: "module"; moduleId: string; create: CapabilityFactory }
  | { kind: "core"; create: CapabilityFactory };

export interface ModuleRegistry {
  /** The installed modules, in installation order. */
  readonly modules: readonly ModuleManifest[];
  module(id: string): ModuleManifest | undefined;
  /**
   * The provider of a capability in this build, or `undefined` for an
   * optional capability with none. Whether a module provider is enabled for
   * an organization is decided elsewhere.
   */
  provider(capability: string): CapabilityProvider | undefined;
  /**
   * Whether core requires the capability. Like a capability core provides,
   * it is always present, so modules use it without listing it under `uses`,
   * whoever provides it.
   */
  isRequired(capability: string): boolean;
}

/** Thrown when the installed modules cannot run together. */
export class ModuleStartupError extends Error {
  override name = "ModuleStartupError";
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      `The application cannot start:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
    this.problems = problems;
  }
}

/**
 * Checks the installed modules and builds the capability registry. Refuses to
 * start, listing every problem at once, when:
 * - a manifest breaks the contract (including a job without `whenDisabled`);
 * - two installed modules share an id;
 * - two installed modules provide the same capability;
 * - two installed modules emit the same event;
 * - a required capability has neither a module provider nor a core default.
 * An optional capability with no provider is not an error.
 */
export function createModuleRegistry(
  installed: readonly ModuleManifest[],
  {
    required = CORE_REQUIRED_CAPABILITIES,
    capabilities = CORE_CAPABILITIES,
    provided = CORE_PROVIDED_CAPABILITIES,
  }: CoreDeclarations = {},
): ModuleRegistry {
  const problems: string[] = [];
  const modules = new Map<string, ModuleManifest>();
  const providers = new Map<string, CapabilityProvider>();
  const emitters = new Map<string, string>();
  for (const [name, create] of Object.entries(provided)) {
    providers.set(name, { kind: "core", create });
  }

  for (const manifest of installed) {
    const manifestProblems = validateManifest(manifest, capabilities);
    if (manifestProblems.length > 0) {
      problems.push(...manifestProblems);
      continue;
    }
    if (modules.has(manifest.id)) {
      problems.push(`module id "${manifest.id}" is installed twice`);
      continue;
    }
    modules.set(manifest.id, manifest);

    for (const [name, create] of Object.entries(manifest.provides ?? {})) {
      const existing = providers.get(name);
      if (Object.hasOwn(provided, name)) {
        problems.push(
          `module "${manifest.id}" provides "${name}", which core provides itself`,
        );
        continue;
      }
      if (existing?.kind === "module") {
        problems.push(
          `capability "${name}" is provided by both "${existing.moduleId}" and "${manifest.id}"; a capability has at most one provider`,
        );
        continue;
      }
      providers.set(name, { kind: "module", moduleId: manifest.id, create });
    }

    for (const event of manifest.events?.emits ?? []) {
      const emitter = emitters.get(event);
      if (emitter !== undefined) {
        problems.push(
          `event "${event}" is emitted by both "${emitter}" and "${manifest.id}"; an event has one emitter`,
        );
        continue;
      }
      emitters.set(event, manifest.id);
    }
  }

  const requiredNames = new Set<string>();
  for (const { name, coreDefault } of required) {
    if (!isCapabilityName(name) || requiredNames.has(name)) {
      problems.push(`required capability "${name}" is declared incorrectly`);
      continue;
    }
    requiredNames.add(name);
    if (providers.has(name)) continue;
    if (coreDefault) {
      providers.set(name, { kind: "core", create: coreDefault });
    } else {
      problems.push(
        `required capability "${name}" has no provider: no installed module provides it and core has no default`,
      );
    }
  }

  if (problems.length > 0) throw new ModuleStartupError(problems);

  return {
    modules: [...modules.values()],
    module: (id) => modules.get(id),
    provider: (capability) => providers.get(capability),
    isRequired: (capability) => requiredNames.has(capability),
  };
}
