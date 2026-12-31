// The settings schema of a workflow step type (module contract, section 14).
import * as z from "zod";
import type { ValidationIssue } from "../errors.ts";
import { unboundedFields } from "./bounds.ts";
import { type SchemaIssue, toValidationIssues } from "./issues.ts";
import { isSecretSetting } from "./settings.ts";

/**
 * A step type's settings: a strict Zod object of plain JSON values. The
 * person who builds a workflow fills them in for each step, so a field may be
 * required.
 */
export type StepSettingsSchema = z.ZodObject;

/** Whether the schema has a secret at any depth, also a wrapped one. */
function hasSecret(schema: z.ZodType): boolean {
  let found = false;
  z.toJSONSchema(schema, {
    unrepresentable: "any",
    override: ({ zodSchema }) => {
      if (isSecretSetting(zodSchema as unknown as z.ZodType)) found = true;
    },
  });
  return found;
}

/** Whether every value the schema takes and gives is plain JSON. */
function isPlainJson(schema: z.ZodType): boolean {
  try {
    z.toJSONSchema(schema, { io: "input" });
    z.toJSONSchema(schema, { io: "output" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Why a value cannot be a step type's settings schema, or an empty list.
 * Step settings arrive in a request and are stored as JSON in a definition,
 * so unknown fields are refused, every string and array has an upper bound
 * and no value is a date, a transform or a secret.
 */
export function stepSettingsProblems(schema: unknown): string[] {
  if (!(schema instanceof z.ZodObject)) {
    return ["settings must be a Zod object"];
  }
  const secrets = Object.entries(schema.shape)
    .filter(([, field]) => hasSecret(field as z.ZodType))
    .map(([name]) => `setting "${name}" must not be or hold a secret`);
  if (secrets.length > 0) return secrets;
  if (!isPlainJson(schema)) {
    return ["settings must take and give plain JSON values only"];
  }
  const problems = unboundedFields(schema).map(
    (path) => `setting "${path}" must have an upper bound`,
  );
  // Read as input: as output, an object that drops unknown fields looks strict.
  if (z.toJSONSchema(schema, { io: "input" }).additionalProperties !== false) {
    problems.push("settings must be a strict object (z.strictObject)");
  }
  return problems;
}

/**
 * One setting of a step type, as a form needs it. `other` is a shape a form
 * has no control for, such as a list: it is named, and filled in through the
 * API only.
 */
export const stepSettingField = z.object({
  name: z.string(),
  kind: z.enum(["text", "number", "switch", "choice", "other"]),
  /** Whether a step cannot be saved without it. */
  required: z.boolean(),
  /** The longest text it takes. */
  maxLength: z.number().optional(),
  /** What a `choice` is made from. */
  options: z.array(z.string()).optional(),
  /** What it is when nothing is filled in. */
  default: z.unknown().optional(),
});
export type StepSettingField = z.infer<typeof stepSettingField>;

type SettingJsonSchema = {
  type?: unknown;
  enum?: unknown[];
  const?: unknown;
  maxLength?: number;
  default?: unknown;
};

/** The kind of control for a setting, and what only that kind has. */
function settingKind(
  setting: SettingJsonSchema,
): Pick<StepSettingField, "kind" | "maxLength" | "options"> {
  const values =
    setting.enum ?? (setting.const === undefined ? [] : [setting.const]);
  if (values.length > 0) {
    return values.every((value) => typeof value === "string")
      ? { kind: "choice", options: values }
      : { kind: "other" };
  }
  switch (setting.type) {
    case "string":
      return {
        kind: "text",
        ...(setting.maxLength === undefined
          ? {}
          : { maxLength: setting.maxLength }),
      };
    case "number":
    case "integer":
      return { kind: "number" };
    case "boolean":
      return { kind: "switch" };
    default:
      return { kind: "other" };
  }
}

/** What a form shows for a step type's settings, in the schema's order. */
export function stepSettingFields(
  schema?: StepSettingsSchema,
): StepSettingField[] {
  if (!schema) return [];
  const { properties = {}, required = [] } = z.toJSONSchema(schema, {
    io: "input",
  });
  return Object.entries(properties).map(([name, property]) => {
    const setting = property as SettingJsonSchema;
    return {
      name,
      ...settingKind(setting),
      required: required.includes(name),
      ...(setting.default === undefined ? {} : { default: setting.default }),
    };
  });
}

/** The settings of a step type that declares none: nothing may be filled in. */
const NO_SETTINGS = z.strictObject({});

/**
 * Checks what was filled in for a step against its type's schema. `values`
 * are the settings as the schema gives them, with defaults and trimming
 * applied. Issues never carry the refused values.
 */
export function readStepSettings(
  schema: StepSettingsSchema = NO_SETTINGS,
  settings: Readonly<Record<string, unknown>>,
): { values: Record<string, unknown> } | { issues: ValidationIssue[] } {
  const result = schema.safeParse(settings);
  return result.success
    ? { values: result.data }
    : {
        issues: toValidationIssues(
          "body",
          result.error.issues as readonly SchemaIssue[],
          settings,
        ),
      };
}

/** The settings of core's own step for work done outside the app. */
export const workStepSettings = z.strictObject({
  /** For whoever does it, who reads it on the item's page. */
  instructions: z.string().trim().max(2000).optional(),
});
