import type { ModuleManifest } from "@mediaapp/core/host";

/**
 * The modules installed in this build (module contract, section 7). Adding or
 * removing a module, or changing which module provides a capability, is a
 * change to this list.
 */
export const installed: readonly ModuleManifest[] = [];
