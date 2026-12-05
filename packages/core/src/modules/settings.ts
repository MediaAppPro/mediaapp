import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import {
  type SettingsSchema,
  checkSettings,
  readSettings,
  settingsFields,
  toValidationIssues,
} from "@mediaapp/shared";
import { and, eq } from "drizzle-orm";
import { type Transaction, withOrgContext } from "../db/client.ts";
import { moduleSetting } from "../db/schema.ts";
import { CoreError } from "../errors.ts";
import type { MembershipServices } from "../organizations/organizations.ts";
import type { ModuleLogger } from "./manifest.ts";
import type { ModuleRegistry } from "./registry.ts";

/** What reading or changing secret settings needs. */
export interface SettingsServices extends MembershipServices {
  /** The 32-byte key from `ENCRYPTION_KEY`. */
  encryptionKey: Buffer;
}

/** Every encrypted value starts with this, so the format can change later. */
const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const keys = new WeakMap<Buffer, Buffer>();

/** A key for settings only, derived from the encryption key. */
function settingsKey(encryptionKey: Buffer): Buffer {
  let key = keys.get(encryptionKey);
  if (!key) {
    key = Buffer.from(
      hkdfSync("sha256", encryptionKey, "", "mediaapp:module-settings", 32),
    );
    keys.set(encryptionKey, key);
  }
  return key;
}

/** Binds a value to its organization, module and field. */
function boundTo(orgId: string, moduleId: string, field: string): Buffer {
  return Buffer.from(`${orgId}\0${moduleId}\0${field}`);
}

/** AES-256-GCM: `v1.` followed by base64url of IV, tag and ciphertext. */
export function encryptSetting(
  encryptionKey: Buffer,
  where: { orgId: string; moduleId: string; field: string },
  plaintext: string,
): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", settingsKey(encryptionKey), iv);
  cipher.setAAD(boundTo(where.orgId, where.moduleId, where.field));
  const body = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), body]);
  return `${VERSION}.${sealed.toString("base64url")}`;
}

/** Reverses `encryptSetting`. Throws if the value was changed or moved. */
export function decryptSetting(
  encryptionKey: Buffer,
  where: { orgId: string; moduleId: string; field: string },
  sealed: string,
): string {
  const [version, payload = ""] = sealed.split(".", 2);
  if (version !== VERSION) {
    throw new Error(`unknown setting encryption version "${version}"`);
  }
  const bytes = Buffer.from(payload, "base64url");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    settingsKey(encryptionKey),
    bytes.subarray(0, IV_BYTES),
  );
  decipher.setAAD(boundTo(where.orgId, where.moduleId, where.field));
  decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}

interface StoredSettings {
  values: Record<string, unknown>;
  secrets: Record<string, string>;
}

async function readRow(
  tx: Transaction,
  orgId: string,
  moduleId: string,
  forUpdate = false,
): Promise<StoredSettings> {
  const query = tx
    .select({ values: moduleSetting.values, secrets: moduleSetting.secrets })
    .from(moduleSetting)
    .where(
      and(eq(moduleSetting.orgId, orgId), eq(moduleSetting.moduleId, moduleId)),
    );
  const [row] = await (forUpdate ? query.for("update") : query);
  return row ?? { values: {}, secrets: {} };
}

function schemaOf(
  registry: ModuleRegistry,
  moduleId: string,
): SettingsSchema | undefined {
  const manifest = registry.module(moduleId);
  if (!manifest) {
    throw new CoreError("error.module.not_installed", 404, { moduleId });
  }
  return manifest.settings;
}

/**
 * A module's settings for an organization, as `ctx.settings.get()` returns
 * them: defaults applied, secrets decrypted. A stored value the schema no
 * longer accepts falls back to its default with a warning that names the
 * field, never the value.
 */
export async function readModuleSettings(
  services: MembershipServices & { encryptionKey?: Buffer },
  registry: ModuleRegistry,
  orgId: string,
  moduleId: string,
  log: Pick<ModuleLogger, "warn">,
): Promise<Record<string, unknown>> {
  const schema = schemaOf(registry, moduleId);
  if (!schema) return {};
  const stored = await withOrgContext(services.db, orgId, (tx) =>
    readRow(tx, orgId, moduleId),
  );
  const { secret } = settingsFields(schema);
  // A secret is read only from its encrypted column.
  const plain = Object.fromEntries(
    Object.entries(stored.values).filter(([field]) => !secret.includes(field)),
  );
  const secrets: Record<string, string> = {};
  for (const field of secret) {
    const sealed = stored.secrets[field];
    if (sealed === undefined) continue;
    if (!services.encryptionKey) {
      throw new Error(
        `module "${moduleId}" has secret settings, and ctx was built without the encryption key`,
      );
    }
    secrets[field] = decryptSetting(
      services.encryptionKey,
      { orgId, moduleId, field },
      sealed,
    );
  }
  const { values, invalid } = readSettings(schema, { ...plain, ...secrets });
  for (const field of invalid) {
    log.warn(
      { moduleId, orgId, field },
      "stored setting no longer matches the module's schema; using its default",
    );
  }
  return values;
}

/** Settings as owners and admins see them: plain values, and which secrets are set. */
export interface SettingsView {
  values: Record<string, unknown>;
  secrets: Record<string, boolean>;
}

function viewOf(schema: SettingsSchema, stored: StoredSettings): SettingsView {
  const { plain, secret } = settingsFields(schema);
  const onlyPlain = Object.fromEntries(
    plain.flatMap((field) =>
      field in stored.values ? [[field, stored.values[field]]] : [],
    ),
  );
  // Secret fields are absent here, so they never reach the view.
  const { values } = readSettings(schema, onlyPlain);
  return {
    values,
    secrets: Object.fromEntries(
      secret.map((field) => [field, stored.secrets[field] !== undefined]),
    ),
  };
}

/** A module's settings for the admin screen. Never contains a secret. */
export async function viewModuleSettings(
  services: MembershipServices,
  registry: ModuleRegistry,
  orgId: string,
  moduleId: string,
): Promise<SettingsView> {
  const schema = schemaOf(registry, moduleId);
  if (!schema) return { values: {}, secrets: {} };
  const stored = await withOrgContext(services.db, orgId, (tx) =>
    readRow(tx, orgId, moduleId),
  );
  return viewOf(schema, stored);
}

/** A change to settings: `null` resets a value or removes a secret. */
export interface SettingsChange {
  values?: Readonly<Record<string, unknown>>;
  secrets?: Readonly<Record<string, string | null>>;
}

/**
 * Changes the fields `change` names and keeps the rest. The result must pass
 * the module's schema, or nothing changes and `error.request.invalid` names
 * the fields, never their values.
 */
export async function updateModuleSettings(
  services: SettingsServices,
  registry: ModuleRegistry,
  orgId: string,
  moduleId: string,
  change: SettingsChange,
): Promise<SettingsView> {
  const schema = schemaOf(registry, moduleId);
  const { plain, secret } = schema
    ? settingsFields(schema)
    : { plain: [], secret: [] };
  const unknown = [
    ...Object.keys(change.values ?? {})
      .filter((field) => !plain.includes(field))
      .map((field) => `values.${field}`),
    ...Object.keys(change.secrets ?? {})
      .filter((field) => !secret.includes(field))
      .map((field) => `secrets.${field}`),
  ];
  if (unknown.length > 0) {
    throw new CoreError("error.request.invalid", 400, {
      issues: unknown.map((field) => ({
        in: "body",
        field,
        code: "unknown_field",
      })),
    });
  }

  if (!schema) return { values: {}, secrets: {} };

  return withOrgContext(services.db, orgId, async (tx) => {
    const stored = await readRow(tx, orgId, moduleId, true);
    const where = (field: string) => ({ orgId, moduleId, field });

    const merged = new Map(
      plain.flatMap((field) =>
        field in stored.values ? [[field, stored.values[field]] as const] : [],
      ),
    );
    for (const [field, value] of Object.entries(change.values ?? {})) {
      if (value === null) merged.delete(field);
      else merged.set(field, value);
    }
    const values = Object.fromEntries(merged);

    // The whole result is checked, with secrets in plain text, so a
    // refinement across fields sees every value. Nothing is logged.
    const plainText: Record<string, string> = {};
    const secrets: Record<string, string> = {};
    for (const field of secret) {
      const next = change.secrets?.[field];
      if (next === null) continue;
      if (next !== undefined) {
        plainText[field] = next;
        secrets[field] = encryptSetting(
          services.encryptionKey,
          where(field),
          next,
        );
      } else if (stored.secrets[field] !== undefined) {
        const sealed = stored.secrets[field];
        plainText[field] = decryptSetting(
          services.encryptionKey,
          where(field),
          sealed,
        );
        secrets[field] = sealed;
      }
    }
    const issues = checkSettings(schema, { ...values, ...plainText });
    if (issues.length > 0) {
      throw new CoreError("error.request.invalid", 400, {
        issues: toValidationIssues("body", issues, {
          values,
          secrets: plainText,
        }),
      });
    }

    await tx
      .insert(moduleSetting)
      .values({ orgId, moduleId, values, secrets })
      .onConflictDoUpdate({
        target: [moduleSetting.orgId, moduleSetting.moduleId],
        set: { values, secrets, updatedAt: new Date() },
      });
    return viewOf(schema, { values, secrets });
  });
}
