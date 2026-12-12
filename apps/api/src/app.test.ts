import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { ModuleStartupError } from "@mediaapp/core/host";
import * as z from "zod";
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

describe("response schemas", () => {
  const routes = () => {
    const app = buildApp({ logger: false });
    app.withTypeProvider<ZodTypeProvider>().route({
      method: "GET",
      url: "/test/user",
      schema: {
        response: { 200: z.object({ id: z.string(), name: z.string() }) },
      },
      // A row with a field the schema does not list.
      handler: async () =>
        ({ id: "u1", name: "Ana", passwordHash: "secret" }) as {
          id: string;
          name: string;
        },
    });
    app.withTypeProvider<ZodTypeProvider>().route({
      method: "GET",
      url: "/test/broken",
      schema: { response: { 200: z.object({ id: z.string() }) } },
      handler: async () => ({ id: 42 }) as unknown as { id: string },
    });
    return app;
  };

  it("sends only the fields the schema lists", async () => {
    const app = routes();
    const response = await app.inject({ method: "GET", url: "/test/user" });
    expect(response.json()).toEqual({ id: "u1", name: "Ana" });
    await app.close();
  });

  it("answers error.internal when a response does not match", async () => {
    const app = routes();
    const response = await app.inject({ method: "GET", url: "/test/broken" });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ code: "error.internal", params: {} });
    await app.close();
  });
});
