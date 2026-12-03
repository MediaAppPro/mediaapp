import { ModuleStartupError } from "@mediaapp/core";
import { buildApp } from "./app.ts";

describe("GET /health", () => {
  it("reports ok", async () => {
    const app = buildApp({ logger: false });
    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });

    await app.close();
  });
});

describe("installed modules", () => {
  it("exposes the module registry", async () => {
    const projects = { id: "projects" };
    const app = buildApp({ logger: false }, [projects]);

    expect(app.modules.module("projects")).toBe(projects);

    await app.close();
  });

  it("refuses to build when two modules provide the same capability", () => {
    const provides = { "work-items": () => ({}) };
    expect(() =>
      buildApp({ logger: false }, [
        { id: "projects", provides },
        { id: "tickets", provides },
      ]),
    ).toThrow(ModuleStartupError);
  });
});
