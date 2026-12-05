// A module's per-organization settings schema (module contract, section 4),
// and the routes owners and admins use to read and change settings.
import * as z from "zod";
import type { SchemaIssue } from "./issues.ts";
import { moduleId } from "./modules.ts";
import { defineRoutes } from "./routes.ts";

/** A module's settings: a Zod object whose fields are all optional or defaulted. */
export type SettingsSchema = z.ZodObject;

/** The longest secret value: enough for a private key in PEM form. */
const SECRET_MAX = 8192;

const secretFields = z.registry<{ secret: true }>();

/**
 * A secret setting, such as an API key: a string, encrypted at rest, never
 * returned to the frontend or logged. Use it as is, without wrapping it.
 */
export function secretSetting(): z.ZodOptional<z.ZodString> {
  const schema = z.string().min(1).max(SECRET_MAX).optional();
  secretFields.add(schema, { secret: true });
  return schema;
}

/** Whether a field of a settings schema is secret. */
export function isSecretSetting(field: z.ZodType): boolean {
  return secretFields.has(field);
}

/** The schema's fields, split into plain and secret. */
export function settingsFields(schema: SettingsSchema): {
  plain: string[];
  secret: string[];
} {
  const plain: string[] = [];
  const secret: string[] = [];
  for (const [name, field] of Object.entries(schema.shape)) {
    (isSecretSetting(field) ? secret : plain).push(name);
  }
  return { plain, secret };
}

/**
 * Why a value cannot be a module's settings schema, or an empty list. A
 * module works as soon as it is enabled, before anyone configures it, so
 * every field must be optional or have a default.
 */
export function settingsSchemaProblems(schema: unknown): string[] {
  if (!(schema instanceof z.ZodObject)) {
    return ["settings must be a Zod object"];
  }
  const problems: string[] = [];
  for (const [name, field] of Object.entries(schema.shape)) {
    if (!field.safeParse(undefined).success) {
      problems.push(`setting "${name}" must be optional or have a default`);
    }
  }
  return problems;
}

/**
 * Stored settings as the schema reads them now: each field parsed on its
 * own, defaults applied. A stored value the schema no longer accepts falls
 * back to the field's default and is listed under `invalid`.
 */
export function readSettings(
  schema: SettingsSchema,
  stored: Readonly<Record<string, unknown>>,
): { values: Record<string, unknown>; invalid: string[] } {
  const values: Record<string, unknown> = {};
  const invalid: string[] = [];
  for (const [name, field] of Object.entries(schema.shape)) {
    let parsed = field.safeParse(stored[name]);
    if (!parsed.success) {
      invalid.push(name);
      parsed = field.safeParse(undefined);
    }
    if (parsed.success && parsed.data !== undefined) {
      values[name] = parsed.data;
    }
  }
  return { values, invalid };
}

/**
 * Checks settings as a whole, including refinements across fields. Issue
 * paths start with `values` or `secrets`, after the field's kind; issues
 * never carry the refused values.
 */
export function checkSettings(
  schema: SettingsSchema,
  settings: Readonly<Record<string, unknown>>,
): SchemaIssue[] {
  const result = schema.safeParse(settings);
  if (result.success) return [];
  return result.error.issues.map((issue) => {
    const [name, ...rest] = issue.path;
    const field = typeof name === "string" ? schema.shape[name] : undefined;
    const kind = field && isSecretSetting(field) ? "secrets" : "values";
    return {
      ...issue,
      path: name === undefined ? [kind] : [kind, name, ...rest],
    } as SchemaIssue;
  });
}

const settingsParams = z.strictObject({ moduleId });

/** A setting's name: the key of a field in a module's schema. */
const settingName = z.string().max(100);

/** Settings as owners and admins see them. Secret values never appear. */
const settingsView = z.object({
  values: z.record(z.string(), z.unknown()),
  /** Each secret field, and whether it has a value. */
  secrets: z.record(z.string(), z.boolean()),
});

export const moduleSettingsRoutes = defineRoutes({
  getModuleSettings: {
    method: "GET",
    url: "/api/organizations/current/modules/:moduleId/settings",
    schema: {
      params: settingsParams,
      response: { 200: settingsView },
    },
  },

  updateModuleSettings: {
    method: "PATCH",
    url: "/api/organizations/current/modules/:moduleId/settings",
    schema: {
      params: settingsParams,
      body: z.strictObject({
        /** Plain values to change; `null` returns a field to its default. */
        values: z.record(settingName, z.unknown()).optional(),
        /** Secrets to set; `null` removes one. Omitted secrets are kept. */
        secrets: z
          .record(settingName, z.string().min(1).max(SECRET_MAX).nullable())
          .optional(),
      }),
      response: { 200: settingsView },
    },
  },
});
