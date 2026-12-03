import { moduleSchemaName } from "./schema-name.ts";

describe("moduleSchemaName", () => {
  it("keeps an id without hyphens", () => {
    expect(moduleSchemaName("projects")).toBe("projects");
  });

  it("turns hyphens into underscores", () => {
    expect(moduleSchemaName("work-monitoring")).toBe("work_monitoring");
    expect(moduleSchemaName("a-b-c")).toBe("a_b_c");
  });

  it("produces an identifier that needs no quoting", () => {
    expect(moduleSchemaName("mam2-archive")).toMatch(/^[a-z_][a-z0-9_]*$/);
  });

  it("rejects an invalid id", () => {
    for (const id of ["Work", "work_monitoring", "core", "pg-x", ""]) {
      expect(() => moduleSchemaName(id)).toThrow(TypeError);
    }
  });
});
