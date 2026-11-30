/**
 * Every module declares what it provides, what it requires, its permissions,
 * its routes and its migrations.
 */
export interface ModuleManifest {
  name: string;
  provides: string[];
  requires: string[];
  permissions: string[];
  routes: string[];
  migrations: string;
}

export function defineManifest(manifest: ModuleManifest): ModuleManifest {
  if (!/^[a-z][a-z0-9-]*$/.test(manifest.name)) {
    throw new TypeError(`invalid module name: ${manifest.name}`);
  }
  return manifest;
}
