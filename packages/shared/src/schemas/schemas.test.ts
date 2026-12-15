import * as z from "zod";
import {
  declaredRoutes,
  email,
  id,
  personName,
  profileRoutes,
  role,
  sessionRoutes,
  slug,
  timestamp,
} from "../index.ts";
import { unboundedFields } from "./bounds.ts";
import { toValidationIssues } from "./issues.ts";

describe("request bounds", () => {
  it("has an upper bound on every string and array in every route", () => {
    const routes = declaredRoutes();
    expect(routes.length).toBeGreaterThan(0);
    const missing = routes.flatMap(({ method, url, schema }) =>
      (["body", "querystring", "params"] as const).flatMap((part) => {
        const partSchema = schema[part];
        return partSchema
          ? unboundedFields(partSchema).map(
              (path) => `${method} ${url} ${part}: ${path}`,
            )
          : [];
      }),
    );
    expect(missing).toEqual([]);
  });

  it("finds unbounded strings and arrays, nested too", () => {
    const schema = z.strictObject({
      title: z.string(),
      tags: z.array(z.string().max(20)),
      nested: z.object({ notes: z.array(z.string()).max(5) }),
      either: z.union([z.string().max(5), z.number()]),
      either2: z.union([z.string(), z.number()]),
    });
    expect(unboundedFields(schema)).toEqual([
      "title",
      "tags",
      "nested.notes[]",
      "either2",
    ]);
  });

  it("counts values the schema fixes as bounded", () => {
    const schema = z.strictObject({
      id,
      role,
      at: timestamp,
      kind: z.literal("a"),
    });
    expect(unboundedFields(schema)).toEqual([]);
  });
});

describe("building blocks", () => {
  it("normalizes email addresses", () => {
    expect(email.parse("  Ana@Example.COM ")).toBe("ana@example.com");
    expect(email.safeParse("not an address").success).toBe(false);
    expect(email.safeParse(`${"a".repeat(250)}@b.co`).success).toBe(false);
  });

  it("accepts only lower-case kebab slugs", () => {
    expect(slug.safeParse("news-desk").success).toBe(true);
    for (const value of ["News", "a--b", "-a", "a-", "", "a".repeat(64)]) {
      expect(slug.safeParse(value).success).toBe(false);
    }
  });

  it("accepts timestamps in UTC only", () => {
    expect(timestamp.safeParse("2026-12-03T10:00:00Z").success).toBe(true);
    expect(timestamp.safeParse("2026-12-03T10:00:00.123Z").success).toBe(true);
    expect(timestamp.safeParse("2026-12-03T10:00:00+03:00").success).toBe(
      false,
    );
    expect(timestamp.safeParse("2026-12-03").success).toBe(false);
  });

  it("accepts UUIDs as ids", () => {
    expect(id.safeParse("4b7c2b0e-7f0a-4b5e-9d33-0b6a1c2d3e4f").success).toBe(
      true,
    );
    expect(id.safeParse("42").success).toBe(false);
  });

  it("lower-cases an id sent in upper case", () => {
    expect(id.parse("4B7C2B0E-7F0A-4B5E-9D33-0B6A1C2D3E4F")).toBe(
      "4b7c2b0e-7f0a-4b5e-9d33-0b6a1c2d3e4f",
    );
  });
});

describe("profile", () => {
  it("trims a person's name and takes 1 to 100 characters", () => {
    expect(personName.parse("  Sara  ")).toBe("Sara");
    expect(personName.parse("x".repeat(100))).toHaveLength(100);
    for (const value of ["", "   ", "x".repeat(101)]) {
      expect(personName.safeParse(value).success).toBe(false);
    }
  });

  it("changes only the fields sent, and refuses others", () => {
    const { body } = profileRoutes.updateProfile.schema;
    expect(body.parse({})).toEqual({});
    expect(body.parse({ name: " Sara ", locale: "ar" })).toEqual({
      name: "Sara",
      locale: "ar",
    });
    for (const value of [
      { locale: "fr" },
      { colorScheme: "blue" },
      { name: null },
      { email: "sara@example.com" },
    ]) {
      expect(body.safeParse(value).success).toBe(false);
    }
  });

  it("reads a session cached before the profile had a language", () => {
    const user = {
      id: "4b7c2b0e-7f0a-4b5e-9d33-0b6a1c2d3e4f",
      name: "Sara",
      email: "sara@example.com",
    };
    const session = sessionRoutes.currentSession.schema.response[200];
    expect(session.parse({ user })?.user.locale).toBeUndefined();
    expect(
      session.parse({ user: { ...user, locale: "fr", colorScheme: "dark" } })
        ?.user,
    ).toEqual({ ...user, locale: null, colorScheme: "dark" });
  });
});

describe("toValidationIssues", () => {
  const schema = z.strictObject({
    name: z.string().min(1).max(5),
    tags: z.array(z.string().max(3)).max(2),
    count: z.number().min(1),
    role,
    slug,
    nested: z.strictObject({ id }),
  });

  const issuesFor = (data: unknown) => {
    const result = schema.safeParse(data);
    if (result.success) throw new Error("expected a failure");
    return toValidationIssues("body", result.error.issues, data);
  };

  it("maps each kind of issue to our codes without English text", () => {
    const issues = issuesFor({
      name: "toolong",
      tags: ["a", "b", "c"],
      count: 0,
      role: "boss",
      slug: "Bad",
      nested: { id: "x", extra: true },
      other: 1,
    });
    expect(issues).toEqual([
      { in: "body", field: "name", code: "too_long", maximum: 5 },
      { in: "body", field: "tags", code: "too_long", maximum: 2 },
      { in: "body", field: "count", code: "too_small", minimum: 1 },
      {
        in: "body",
        field: "role",
        code: "invalid_value",
        allowed: ["owner", "admin", "member"],
      },
      { in: "body", field: "slug", code: "invalid_format", format: "pattern" },
      {
        in: "body",
        field: "nested.id",
        code: "invalid_format",
        format: "uuid",
      },
      { in: "body", field: "nested.extra", code: "unknown_field" },
      { in: "body", field: "other", code: "unknown_field" },
    ]);
    expect(JSON.stringify(issues)).not.toMatch(/Invalid|expected/);
  });

  it("tells a missing field from one of the wrong type", () => {
    const issues = issuesFor({
      name: 5,
      tags: [],
      count: 1,
      role: "member",
      slug: "ok",
    });
    expect(issues).toEqual([
      { in: "body", field: "name", code: "invalid_type" },
      { in: "body", field: "nested", code: "missing" },
    ]);
  });

  it("reports a missing body as missing", () => {
    expect(issuesFor(undefined)).toEqual([
      { in: "body", field: "", code: "missing" },
    ]);
  });
});
