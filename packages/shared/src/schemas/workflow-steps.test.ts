import * as z from "zod";
import { secretSetting } from "./settings.ts";
import { stepSettingsProblems } from "./workflow-steps.ts";

describe("stepSettingsProblems", () => {
  it("accepts a strict object of bounded plain values", () => {
    expect(
      stepSettingsProblems(
        z.strictObject({
          label: z.string().trim().min(1).max(100),
          instructions: z.string().max(1000).optional(),
          count: z.number().int().default(1),
          team: z.uuid().nullable(),
          kind: z.enum(["short", "long"]),
          tags: z.array(z.string().max(20)).max(5),
        }),
      ),
    ).toEqual([]);
    expect(stepSettingsProblems(z.strictObject({}))).toEqual([]);
  });

  it("refuses anything but a Zod object", () => {
    for (const schema of [{}, null, "text", z.string().max(5)]) {
      expect(stepSettingsProblems(schema)).toEqual([
        "settings must be a Zod object",
      ]);
    }
  });

  it("refuses an object that lets unknown fields through", () => {
    for (const schema of [
      z.object({ on: z.boolean() }),
      z.looseObject({ on: z.boolean() }),
    ]) {
      expect(stepSettingsProblems(schema)).toEqual([
        "settings must be a strict object (z.strictObject)",
      ]);
    }
  });

  it("refuses strings and arrays without an upper bound, by path", () => {
    expect(
      stepSettingsProblems(
        z.strictObject({
          label: z.string(),
          people: z.array(z.strictObject({ name: z.string().max(5) })),
        }),
      ),
    ).toEqual([
      'setting "label" must have an upper bound',
      'setting "people" must have an upper bound',
    ]);
  });

  it("refuses values that are not plain JSON", () => {
    for (const field of [
      z.date(),
      z.bigint(),
      z
        .string()
        .max(5)
        .transform((text) => text.length),
    ]) {
      expect(stepSettingsProblems(z.strictObject({ field }))).toEqual([
        "settings must take and give plain JSON values only",
      ]);
    }
  });

  it("refuses a secret, which would be stored readable", () => {
    for (const key of [
      secretSetting(),
      secretSetting().nullable(),
      z.strictObject({ token: secretSetting() }),
      z.array(z.strictObject({ token: secretSetting() })).max(3),
      z.union([z.boolean(), secretSetting()]),
    ]) {
      expect(stepSettingsProblems(z.strictObject({ key }))).toEqual([
        'setting "key" must not be or hold a secret',
      ]);
    }
  });
});
