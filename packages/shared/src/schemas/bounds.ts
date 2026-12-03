import * as z from "zod";

/** String formats whose length the format itself fixes. */
const FIXED_LENGTH_FORMATS = new Set(["uuid", "date-time"]);

type JsonSchema = {
  type?: string | string[];
  format?: string;
  maxLength?: number;
  maxItems?: number;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, JsonSchema>;
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  prefixItems?: JsonSchema[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
};

function hasType(node: JsonSchema, type: string): boolean {
  return Array.isArray(node.type)
    ? node.type.includes(type)
    : node.type === type;
}

function walk(node: JsonSchema, path: string, found: string[]): void {
  const fixed = node.enum !== undefined || node.const !== undefined;
  if (
    hasType(node, "string") &&
    !fixed &&
    node.maxLength === undefined &&
    !FIXED_LENGTH_FORMATS.has(node.format ?? "")
  ) {
    found.push(path || "(root)");
  }
  if (hasType(node, "array") && node.maxItems === undefined) {
    found.push(path || "(root)");
  }
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    walk(child, path ? `${path}.${key}` : key, found);
  }
  if (typeof node.additionalProperties === "object") {
    walk(node.additionalProperties, `${path}.*`, found);
  }
  if (node.items) walk(node.items, `${path}[]`, found);
  node.prefixItems?.forEach((child, i) => walk(child, `${path}[${i}]`, found));
  for (const child of [
    ...(node.anyOf ?? []),
    ...(node.oneOf ?? []),
    ...(node.allOf ?? []),
  ]) {
    walk(child, path, found);
  }
}

/**
 * The paths of strings and arrays in a request schema that have no upper
 * bound. Strings whose value the schema fixes (an enum, a constant, a UUID
 * or a timestamp) count as bounded.
 */
export function unboundedFields(schema: z.ZodType): string[] {
  const found: string[] = [];
  walk(
    z.toJSONSchema(schema, {
      io: "input",
      unrepresentable: "any",
    }) as JsonSchema,
    "",
    found,
  );
  return found;
}
