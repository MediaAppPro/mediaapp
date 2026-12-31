// The step types an organization can use (#173; module contract, section 14),
// and the labels of core's own.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  CORE_WORKFLOW_STEPS,
  type Cache,
  ModuleStartupError,
  type ModuleRegistry,
  availableWorkflowSteps,
  createModuleRegistry,
  defineModule,
  defineWorkflowStep,
  setModuleEnabled,
  syncMultiTenant,
  withOrgContext,
} from "@mediaapp/core/host";
import { LOCALES } from "@mediaapp/shared";
import {
  type TestDatabase,
  createTestCache,
  createTestDatabase,
  insertBareOrganization,
} from "./testing.ts";

const shoot = defineWorkflowStep({
  id: "shoot",
  name: "studio.steps.shoot",
  performedBy: "person",
  outcomes: ["done"],
});
const copy = defineWorkflowStep({
  id: "copy",
  name: "studio.steps.copy",
  performedBy: "system",
  run: () => undefined,
  outcomes: ["copied", "nothing_to_copy"],
});
const check = defineWorkflowStep({
  id: "check",
  name: "desk.steps.check",
  performedBy: "person",
  outcomes: ["done"],
});

/** Only tests install these. */
const studio = defineModule({ id: "studio", workflowSteps: [shoot, copy] });
const desk = defineModule({ id: "desk", workflowSteps: [check] });
const plain = defineModule({ id: "plain" });

describe("availableWorkflowSteps", () => {
  let database: TestDatabase;
  let cache: Cache;
  let registry: ModuleRegistry;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const services = () => ({ db: database.client.db, cache });
  const enable = (orgId: string, moduleId: string, enabled: boolean) =>
    setModuleEnabled(services(), registry, orgId, moduleId, enabled);
  const typesOf = async (orgId: string) =>
    (await availableWorkflowSteps(services(), registry, orgId)).map(
      ({ type }) => type,
    );

  beforeAll(async () => {
    database = await createTestDatabase();
    cache = await createTestCache();
    await syncMultiTenant(database.client.db, true);
    registry = createModuleRegistry([studio, plain, desk]);
    for (const [orgId, slug] of [
      [orgA, "alpha"],
      [orgB, "beta"],
    ] as const) {
      await withOrgContext(database.client.db, orgId, (tx) =>
        insertBareOrganization(tx, orgId, slug),
      );
    }
  });

  afterAll(async () => {
    cache.disconnect();
    await database.drop();
  });

  it("has core's own steps with no module turned on", async () => {
    expect(await typesOf(orgA)).toEqual([
      "core/create",
      "core/work",
      "core/approve",
    ]);
  });

  it("adds the steps of the modules this organization has turned on", async () => {
    await enable(orgA, "desk", true);
    await enable(orgA, "studio", true);
    await enable(orgA, "plain", true);
    expect(await typesOf(orgA)).toEqual([
      "core/create",
      "core/work",
      "core/approve",
      "studio/shoot",
      "studio/copy",
      "desk/check",
    ]);
    expect(await typesOf(orgB)).toEqual([
      "core/create",
      "core/work",
      "core/approve",
    ]);
  });

  it("leaves out a module's steps once it is turned off", async () => {
    await enable(orgA, "desk", true);
    await enable(orgA, "studio", false);
    expect(await typesOf(orgA)).toEqual([
      "core/create",
      "core/work",
      "core/approve",
      "desk/check",
    ]);
  });

  it("gives the declaration, its module and every outcome, failed included", async () => {
    await enable(orgA, "studio", true);
    const steps = await availableWorkflowSteps(services(), registry, orgA);
    expect(steps.find(({ type }) => type === "studio/copy")).toEqual({
      type: "studio/copy",
      moduleId: "studio",
      step: copy,
      outcomes: ["copied", "nothing_to_copy", "failed"],
    });
  });
});

describe("a malformed step type", () => {
  it("stops the application at startup, naming the step", () => {
    const start = () =>
      createModuleRegistry([
        { id: "studio", workflowSteps: [{ ...shoot, outcomes: [] }] },
      ]);
    expect(start).toThrow(ModuleStartupError);
    expect(start).toThrow(
      'module "studio" workflow step "studio/shoot" must list at least one outcome',
    );
  });
});

describe("the names of core's own step types", () => {
  for (const locale of LOCALES) {
    it(`are in the app's messages, in ${locale}`, () => {
      const messages = JSON.parse(
        readFileSync(
          new URL(`../../web/src/messages/${locale}.json`, import.meta.url),
          "utf8",
        ),
      ) as Record<string, string>;
      const missing = CORE_WORKFLOW_STEPS.map(({ name }) => name).filter(
        (name) => !messages[name]?.trim(),
      );
      expect(missing).toEqual([]);
    });
  }
});
