import type * as z from "zod";
import type {
  RequestPart,
  ValidationIssue,
  ValidationIssueCode,
} from "../errors.ts";

/** The parts of a Zod issue the mapping reads. */
export interface SchemaIssue {
  code: string;
  path: readonly PropertyKey[];
  origin?: string;
  format?: string;
  minimum?: number | bigint;
  maximum?: number | bigint;
  values?: readonly unknown[];
  keys?: readonly string[];
}

const SIZED = new Set(["string", "array", "set", "file"]);

function field(path: readonly PropertyKey[]): string {
  return path.map(String).join(".");
}

function valueAt(data: unknown, path: readonly PropertyKey[]): unknown {
  let current = data;
  for (const key of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

function bound(value: number | bigint | undefined): number | undefined {
  return value === undefined ? undefined : Number(value);
}

function primitives(values: readonly unknown[]) {
  return values.filter(
    (value): value is string | number | boolean | null =>
      value === null || ["string", "number", "boolean"].includes(typeof value),
  );
}

/**
 * Turns schema issues into our codes and parameters, dropping the schema
 * library's English messages. `data` is the request part that was checked,
 * used to tell a missing field from one of the wrong type.
 */
export function toValidationIssues(
  part: RequestPart,
  issues: readonly SchemaIssue[],
  data: unknown,
): ValidationIssue[] {
  return issues.flatMap((issue): ValidationIssue[] => {
    const at = { in: part, field: field(issue.path) };
    const make = (
      code: ValidationIssueCode,
      extra: {
        [K in keyof ValidationIssue]?: ValidationIssue[K] | undefined;
      } = {},
    ): ValidationIssue => {
      const result: ValidationIssue = { ...at, code };
      for (const [key, value] of Object.entries(extra)) {
        if (value !== undefined) Object.assign(result, { [key]: value });
      }
      return result;
    };

    switch (issue.code) {
      case "invalid_type":
        return [
          make(
            valueAt(data, issue.path) === undefined
              ? "missing"
              : "invalid_type",
          ),
        ];
      case "too_small":
        return [
          make(SIZED.has(issue.origin ?? "") ? "too_short" : "too_small", {
            minimum: bound(issue.minimum),
          }),
        ];
      case "too_big":
        return [
          make(SIZED.has(issue.origin ?? "") ? "too_long" : "too_big", {
            maximum: bound(issue.maximum),
          }),
        ];
      case "invalid_format":
        return [
          make("invalid_format", {
            format: issue.format === "regex" ? "pattern" : issue.format,
          }),
        ];
      case "invalid_value":
        return [
          make("invalid_value", { allowed: primitives(issue.values ?? []) }),
        ];
      case "unrecognized_keys":
        return (issue.keys ?? []).map((key) => ({
          in: part,
          field: field([...issue.path, key]),
          code: "unknown_field",
        }));
      default:
        return [make("invalid_value")];
    }
  });
}

/**
 * Checks a value against a request schema the way the server will, and
 * answers with the issues the server would: a form shows both through the
 * same messages. Empty when the value is accepted.
 */
export function validationIssues(
  part: RequestPart,
  schema: z.ZodType,
  data: unknown,
): ValidationIssue[] {
  const result = schema.safeParse(data);
  return result.success
    ? []
    : toValidationIssues(part, result.error.issues, data);
}
