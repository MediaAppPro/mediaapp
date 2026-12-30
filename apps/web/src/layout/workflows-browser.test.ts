// The workflow pages (#173) in a real browser, at the layout page with its
// made-up server: a whole definition built with the keyboard alone, every
// refusal shown at the step it is about, and nothing lost by leaving. Also
// how each item type uses its workflow, on a workspace's page, and what that
// means where an item is made.
import { fileURLToPath } from "node:url";
import type { WorkflowMode, WorkflowProblem } from "@mediaapp/shared";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import arabic from "../messages/ar.json" with { type: "json" };
import english from "../messages/en.json" with { type: "json" };
import { problems, typeSettings } from "./workflows.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const messages: Record<string, Record<string, string>> = {
  en: english,
  ar: arabic,
};

let server: ViteDevServer;
let browser: Browser;
let address: string;

beforeAll(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    logLevel: "error",
    // Its own cache: the other browser tests' servers run at the same time.
    cacheDir: `${root}/node_modules/.vite-workflows-browser`,
    server: { port: 5399, strictPort: false, forwardConsole: false },
    optimizeDeps: { entries: ["layout.html"] },
  });
  await server.listen();
  address = server.resolvedUrls?.local[0] ?? "";
  browser = await chromium.launch({ channel: "chrome", headless: true });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function opened(
  name: string,
  lng: string,
  width: number,
  step: (page: Page) => Promise<void>,
  ready = "[data-step]",
): Promise<void> {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    reducedMotion: "reduce",
  });
  try {
    await page.goto(`${address}layout.html?page=${name}&lng=${lng}`);
    await page.waitForSelector("h1", { timeout: 30_000 });
    await page.waitForSelector(ready, { timeout: 30_000 });
    await step(page);
  } finally {
    await page.close();
  }
}

/** Presses `key` until the focus is on what `selector` finds. */
async function reach(page: Page, selector: string, key = "Tab") {
  for (let presses = 0; presses < 80; presses++) {
    await page.keyboard.press(key);
    const there = await page.evaluate(
      (wanted) => document.activeElement?.matches(wanted) ?? false,
      selector,
    );
    if (there) return;
  }
  throw new Error(`the keyboard does not reach ${selector}`);
}

/** Waits until the focus is on the nth thing `selector` finds, from 0. */
const focused = (page: Page, selector: string, nth: number) =>
  page.waitForFunction(
    ([wanted, at]) =>
      document.activeElement === document.querySelectorAll(wanted)[at],
    [selector, nth] as const,
    { timeout: 10_000 },
  );

/** Opens the menu the focus is on and takes its nth choice, from 0. */
async function take(page: Page, nth: number) {
  const menu = '[data-slot="dropdown-menu-content"]';
  const choices = `${menu} [role^=menuitem]`;
  await page.keyboard.press("Enter");
  // The menu takes the focus a frame after it is shown. A key pressed before
  // that is lost, so each one waits for the last to have done its work.
  await page.waitForFunction(
    (wanted) => document.activeElement?.matches(wanted) ?? false,
    choices,
    { timeout: 10_000 },
  );
  await page.keyboard.press("Home");
  await focused(page, choices, 0);
  for (let at = 1; at <= nth; at++) {
    await page.keyboard.press("ArrowDown");
    await focused(page, choices, at);
  }
  await page.keyboard.press("Enter");
  await page.locator(menu).waitFor({ state: "detached" });
}

/** What was sent with the last request of this name. */
const sent = (page: Page, name: string) =>
  page.evaluate(
    (mark) =>
      (performance.getEntriesByName(mark).at(-1) as PerformanceMark | undefined)
        ?.detail as unknown,
    name,
  );

const focusedText = (page: Page) =>
  page.evaluate(() => document.activeElement?.textContent ?? "");

const plain = (text: string | null) =>
  (text ?? "").replace(/[\u2068\u2069]/g, "");

describe("a workflow definition", () => {
  for (const lng of ["en", "ar"]) {
    const text = messages[lng] as Record<string, string>;
    const step = (nth: number) => `[data-step]:nth-child(${nth})`;

    it(`is built and turned on with the keyboard alone, in ${lng}`, async () => {
      await opened("workflow-new", lng, 1280, async (page) => {
        // Saving first says what is asked, and goes there.
        await reach(page, "[data-save]");
        await page.keyboard.press("Enter");
        expect(await page.getByRole("alert").textContent()).toContain(
          text["app.workflow.type.missing"],
        );
        expect(
          await page.evaluate(() =>
            document.activeElement?.getAttribute("data-choice"),
          ),
        ).toBe("type");
        await take(page, 1);
        await reach(page, "[data-choice=programme]");
        await take(page, 1);

        // 1. Create: anyone in a team.
        await reach(page, `${step(1)} [data-choice=performer]`);
        await take(page, 1);
        await reach(page, `${step(1)} [data-choice=team]`);
        await take(page, 0);

        // 2. Approve, added first and moved behind the shoot below.
        await reach(page, "[data-add-step]");
        await take(page, 0);
        expect(plain(await focusedText(page))).toBe(
          `2. ${text["app.workflow.step.approve"]}`,
        );
        await reach(page, `${step(2)} [data-choice=performer]`);
        await take(page, 2);
        await reach(page, `${step(2)} [data-choice=team]`);
        await take(page, 1);

        // 3. The shoot, with every kind of setting.
        await reach(page, "[data-add-step]");
        await take(page, 1);
        await reach(page, `${step(3)} input[name=label]`);
        await page.keyboard.type("Shoot the opening");
        await reach(page, `${step(3)} textarea`);
        await page.keyboard.type("Two cameras");
        await reach(page, `${step(3)} input[name=days]`);
        expect(await page.locator(`${step(3)} input[name=days]`).inputValue())
          // The default is there.
          .toBe("1");
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type(lng === "ar" ? "٣٫٥" : "3.5");
        // Latin digits, whatever the keyboard gives.
        expect(
          await page.locator(`${step(3)} input[name=days]`).inputValue(),
        ).toBe("3.5");
        await reach(page, `${step(3)} [role=switch]`);
        await page.keyboard.press("Space");
        await reach(page, `${step(3)} button[aria-haspopup]`);
        await take(page, 1);
        await reach(page, `${step(3)} [data-choice=performer]`);
        await take(page, 3);
        await reach(page, `${step(3)} [data-choice=person]`);
        await take(page, 0);

        // Another copy step, and gone again.
        await reach(page, "[data-add-step]");
        await take(page, 2);
        await reach(page, `${step(4)} [data-remove]`);
        await page.keyboard.press("Enter");
        await page.locator(step(4)).waitFor({ state: "detached" });

        // The shoot moves up; the focus stays on its buttons.
        await reach(page, `${step(3)} [data-move=up]`, "Shift+Tab");
        await page.keyboard.press("Enter");
        await page.locator(`${step(2)} textarea`).waitFor();
        expect(
          await page.evaluate(
            (own) => document.activeElement?.closest(own) !== null,
            step(2),
          ),
        ).toBe(true);
        await reach(page, `${step(3)} [data-choice=return]`);
        await take(page, 1);

        await reach(page, "[data-save]");
        await page.keyboard.press("Enter");
        await page.locator("[data-workflow-switch]").waitFor();
        // The definition's own page is shown now; the focus is on its Save.
        await page.waitForFunction(() =>
          document.activeElement?.matches("[data-save]"),
        );
        expect(await sent(page, "POST /api/workflows")).toMatchObject({
          programmeId: expect.any(String),
          typeId: expect.any(String),
          steps: [
            {
              type: "core/create",
              performer: { kind: "team", teamId: expect.any(String) },
            },
            {
              type: "studio/shoot",
              settings: {
                label: "Shoot the opening",
                notes: "Two cameras",
                days: 3.5,
                urgent: true,
                place: "outside",
              },
              performer: {
                kind: "person",
                userId: expect.any(String),
                exceptions: [],
              },
              returnTo: null,
            },
            {
              type: "core/approve",
              performer: { kind: "assigned", teamId: expect.any(String) },
              returnTo: 2,
            },
          ],
        });

        await reach(page, "[data-workflow-switch]", "Shift+Tab");
        await page.keyboard.press("Space");
        await page.locator("[data-workflow-switch][data-checked]").waitFor();
      });
    }, 90_000);

    it(`shows every refusal at its step, as a sentence in ${lng}`, async () => {
      await opened("workflow-problems", lng, 1280, async (page) => {
        await page.locator("[data-problem]").first().waitFor();
        await page.getByRole("alert").waitFor();
        const shown = await page
          .locator("[data-step]")
          .evaluateAll((steps) =>
            steps.map((one) =>
              [...one.querySelectorAll("[data-problem]")].map(
                (part) => part.textContent ?? "",
              ),
            ),
          );
        const issues: Record<string, string> = {
          label: lng === "en" ? "at least 3 characters" : "3 أحرف على الأقل",
          days: lng === "en" ? "Enter 1 or more." : "أدخل 1 أو أكثر.",
          place: text["app.issue.missing"] as string,
        };
        const sentences = ({ code, issues: found }: WorkflowProblem) =>
          found
            ? found.map(({ field }) => issues[field] as string)
            : [text[`app.workflow.problem.${code}`] as string];
        for (const problem of problems) {
          for (const sentence of sentences(problem)) {
            expect(plain((shown[problem.step - 1] ?? []).join("\n"))).toContain(
              sentence,
            );
          }
        }
        // Nothing is said anywhere it is not true.
        expect(shown.flatMap((parts) => parts).length).toBe(18);
        // An exception's is in the exception's own row.
        const row = page.locator(`${step(2)} [data-exception]`);
        expect(await row.locator("[data-problem]").allTextContents()).toEqual(
          ["programme_not_found", "programme_repeated", "person_missing"].map(
            (code) => text[`app.workflow.problem.${code}`] as string,
          ),
        );
        // The keyboard goes on from the first step that has one.
        expect(plain(await focusedText(page))).toBe(
          `1. ${text["app.workflow.step.create"]}`,
        );

        // Another way to choose the person takes the exceptions with it, and
        // what was wrong with them.
        await page.locator(`${step(2)} [data-choice=performer]`).focus();
        await take(page, 0);
        await page
          .locator(`${step(2)} [data-exception]`)
          .first()
          .waitFor({
            state: "detached",
          });
        expect(
          await page.locator(`${step(2)} [data-problem]`).allTextContents(),
        ).toEqual([text["app.workflow.problem.create_not_first"] as string]);
        await page.locator(`${step(1)} [data-step-title]`).focus();

        // What is changed is no longer called wrong; the rest still is.
        await reach(page, `${step(1)} [data-choice=team]`);
        await take(page, 0);
        await page
          .locator(step(1))
          .getByText(text["app.workflow.problem.team_archived"] as string)
          .waitFor({ state: "detached" });
        expect(await page.locator(`${step(6)} [data-problem]`).count()).toBe(2);
      });
    }, 60_000);
  }

  it("names someone else for a programme with the keyboard, and saves a new version", async () => {
    await opened("workflow", "en", 1280, async (page) => {
      const exceptions = page.locator("[data-exception]");
      expect(await exceptions.count()).toBe(1);
      await reach(page, "[data-add-exception]");
      await take(page, 0);
      expect(await exceptions.count()).toBe(2);
      // On to the person of the programme that was added.
      expect(
        await page.evaluate(
          () =>
            document.activeElement
              ?.closest("[data-exception]")
              ?.matches(":last-child") ?? false,
        ),
      ).toBe(true);
      await take(page, 1);
      await reach(page, "[data-save]");
      await page.keyboard.press("Enter");
      await page.getByText("Saved as version 13.").waitFor();
      const body = (await sent(page, "PUT /api/workflows/:workflowId")) as {
        steps: { performer: { exceptions: unknown[] } }[];
      };
      expect(body.steps[1]?.performer.exceptions).toHaveLength(2);
      // The focus stayed, and saving again has nothing to do.
      await page.keyboard.press("Enter");
      await page.getByText("There is nothing new to save.").waitFor();
    });
  }, 60_000);

  it("shows the version that was switched when someone else saved it", async () => {
    await opened("workflow-saved-by-other", "en", 1280, async (page) => {
      expect(await page.locator("[data-step]").count()).toBe(4);
      await page.locator("[data-workflow-switch]").click();
      await page.getByText("Version 13").waitFor();
      expect(await page.locator("[data-step]").count()).toBe(2);
    });
    // What was changed here is kept.
    await opened("workflow-saved-by-other", "en", 1280, async (page) => {
      const field = page.locator("input[name=label]");
      await field.fill("Another name");
      await page.locator("[data-workflow-switch]").click();
      await page.getByText("Version 13").waitFor();
      expect(await page.locator("[data-step]").count()).toBe(4);
      expect(await field.inputValue()).toBe("Another name");
    });
  }, 60_000);

  it("saves again what was refused, with nothing changed", async () => {
    await opened("workflow-problems", "en", 1280, async (page) => {
      await page.locator("[data-problem]").first().waitFor();
      await page.locator("[data-save]").click();
      await page.getByText("Saved as version 4.").waitFor();
    });
  }, 60_000);

  it("asks before what was changed is lost", async () => {
    await opened("workflow", "en", 1280, async (page) => {
      const members = page.getByRole("link", { name: "Members" });
      await page.locator("input[name=label]").fill("Another name");
      await members.click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Keep editing" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(await page.locator("input[name=label]").inputValue()).toBe(
        "Another name",
      );
      await members.click();
      await dialog.getByRole("button", { name: "Leave" }).click();
      await page.getByRole("heading", { name: "Members" }).waitFor();
    });
    // With nothing changed, it does not.
    await opened("workflow", "en", 1280, async (page) => {
      await page.getByRole("link", { name: "Members" }).click();
      await page.getByRole("heading", { name: "Members" }).waitFor();
    });
  }, 60_000);

  it("goes on from the step that was added on a phone too", async () => {
    await opened("workflow", "ar", 390, async (page) => {
      await page.locator("[data-add-step]").click();
      await page
        .locator('[data-slot="dropdown-menu-content"]')
        .getByText("نسخ إلى الأرشيف")
        .click();
      await page.waitForFunction(() =>
        document.activeElement?.matches(
          "[data-step]:last-child [data-step-title]",
        ),
      );
      expect(plain(await focusedText(page))).toBe("5. نسخ إلى الأرشيف");
    });
  }, 60_000);
});

describe("the item types' workflows on a workspace's page", () => {
  const ROW = "[data-type-setting]";
  const row = (index: number) =>
    `[data-type-setting="${typeSettings[index]?.typeId}"]`;
  const choice = (index: number) => `${row(index)} [data-choice=mode]`;
  const SET =
    "PUT /api/organizations/current/workspaces/:number/workflow-settings/:typeId";

  for (const lng of ["en", "ar"]) {
    const text = messages[lng] as Record<string, string>;
    const mode = (name: WorkflowMode) =>
      text[`app.workspace.workflows.mode.${name}`] as string;
    const shows = (page: Page, index: number, name: WorkflowMode) =>
      page
        .locator(choice(index))
        .getByText(mode(name), { exact: true })
        .waitFor();

    it(`sets each mode with the keyboard alone, in ${lng}`, async () => {
      await opened(
        "workspace-manager",
        lng,
        1280,
        async (page) => {
          // The third type starts free; its three modes, one after another.
          await reach(page, choice(2));
          for (const [nth, name] of [
            [1, "optional"],
            [2, "required"],
            [0, "free"],
          ] as const) {
            await take(page, nth);
            await shows(page, 2, name);
            // The focus is back on the choice, to go on from there.
            await focused(page, choice(2), 0);
            await page.waitForFunction(
              ([mark, wanted]) =>
                (
                  performance.getEntriesByName(mark).at(-1) as
                    PerformanceMark | undefined
                )?.detail?.mode === wanted,
              [SET, name] as const,
            );
          }
          // The next type is one press away.
          await page.keyboard.press("Tab");
          await focused(page, choice(3), 0);
        },
        ROW,
      );
    }, 60_000);

    it(`lets a type without a workflow that is on only be free, in ${lng}`, async () => {
      await opened(
        "workspace-manager",
        lng,
        1280,
        async (page) => {
          const off = text["app.workspace.workflows.off"] as string;
          const noEffect = text["app.workspace.workflows.no_effect"] as string;
          const options = '[data-slot="dropdown-menu-radio-item"]';
          const refused = () =>
            page
              .locator(options)
              .evaluateAll((all) =>
                all.map((one) => one.getAttribute("aria-disabled") === "true"),
              );

          // Free, and nothing else can be taken.
          await page.locator(row(4)).getByText(off).waitFor();
          await reach(page, choice(4));
          await page.keyboard.press("Enter");
          await page.locator(options).first().waitFor();
          expect(await refused()).toEqual([false, true, true]);
          await page.keyboard.press("Escape");
          await page.locator(options).first().waitFor({ state: "detached" });

          // Required without effect: it can be set back to free, and then
          // only be free; the focus stays where it is.
          await page.locator(row(3)).getByText(noEffect).waitFor();
          await shows(page, 3, "required");
          await reach(page, choice(3), "Shift+Tab");
          await take(page, 0);
          await shows(page, 3, "free");
          await page.locator(row(3)).getByText(off).waitFor();
          await focused(page, choice(3), 0);
          expect(await sent(page, SET)).toEqual({ mode: "free" });
        },
        ROW,
      );
    }, 60_000);

    it(`shows a refusal at the type it is about, in ${lng}`, async () => {
      await opened(
        "workspace-type-refused",
        lng,
        390,
        async (page) => {
          const alert = page.getByRole("alert");
          await alert.waitFor();
          expect(await alert.count()).toBe(1);
          expect(await page.locator(row(0)).getByRole("alert").count()).toBe(1);
          expect(await alert.textContent()).toBe(
            text["app.error.workflow.type_off"],
          );
          // What is saved is shown again, now without effect.
          await shows(page, 0, "required");
          await page
            .locator(row(0))
            .getByText(text["app.workspace.workflows.no_effect"] as string)
            .waitFor();
          // The choice is marked, and read with the reason.
          const control = page.locator(choice(0));
          expect(await control.getAttribute("aria-invalid")).toBe("true");
          const described = await control.evaluate((own) =>
            (own.getAttribute("aria-describedby") ?? "")
              .split(" ")
              .map((id) => document.getElementById(id)?.textContent),
          );
          expect(described).toContain(text["app.error.workflow.type_off"]);

          // Another workspace's page says nothing of it.
          await page.locator('a[href="/settings/workspaces/0"]').click();
          await page
            .locator("h1")
            .getByText(text["app.workspaces.workspace.default"] as string, {
              exact: true,
            })
            .waitFor();
          await page.locator(ROW).first().waitFor();
          expect(await alert.count()).toBe(0);
          expect(await control.getAttribute("aria-invalid")).toBeNull();
        },
        ROW,
      );
    }, 60_000);
  }
});

describe("the type of a new item", () => {
  const CREATE = "POST /api/items";
  const TYPE = "[data-choice=new-type]";
  const START = "[data-new-type] [role=switch]";
  /** Whether the form can be sent. */
  const ready = (page: Page) =>
    page
      .locator(`form:has(${TYPE}) button[type=submit]:not([disabled])`)
      .waitFor();
  /** The words the type is read with. */
  const described = (page: Page) =>
    page.locator(TYPE).evaluate((own) =>
      (own.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" "),
    );
  /** Waits for a new request, and gives what it sent. */
  const added = async (page: Page, count: number) => {
    await page.waitForFunction(
      ([mark, wanted]) => performance.getEntriesByName(mark).length === wanted,
      [CREATE, count] as const,
      { timeout: 10_000 },
    );
    return (await sent(page, CREATE)) as Record<string, unknown>;
  };
  const typeAt = (index: number) => typeSettings[index]?.typeId;

  for (const lng of ["en", "ar"]) {
    const text = messages[lng] as Record<string, string>;
    const start = text["app.items.type.workflow.start"] as string;
    const required = text["app.items.type.workflow.required"] as string;

    it(`offers an optional workflow and announces a required one, in ${lng}`, async () => {
      await opened(
        "items",
        lng,
        1280,
        async (page) => {
          const title = page.getByLabel(
            text["app.items.create.label"] as string,
          );
          const send = async (count: number) => {
            await title.fill("Studio tour");
            await ready(page);
            await title.press("Enter");
            return added(page, count);
          };
          // Without a type, as before.
          expect(await send(1)).toEqual({ title: "Studio tour" });

          // The third type is free: nothing is said of a workflow.
          await page.locator(TYPE).focus();
          await take(page, 3);
          await page
            .locator(TYPE)
            .getByText(text["app.items.type.reel"] as string)
            .waitFor();
          expect(await page.locator(START).count()).toBe(0);
          expect(await page.getByText(required).count()).toBe(0);
          expect(await send(2)).toEqual({
            title: "Studio tour",
            typeId: typeAt(2),
          });

          // The second is optional: off until it is asked for.
          await page.locator(TYPE).focus();
          await take(page, 2);
          await page.getByRole("switch", { name: start }).waitFor();
          expect(await send(3)).toEqual({
            title: "Studio tour",
            typeId: typeAt(1),
          });
          await page.locator(START).waitFor({ state: "detached" });
          await page.locator(TYPE).focus();
          await take(page, 2);
          await reach(page, START);
          await page.keyboard.press("Space");
          expect(await send(4)).toEqual({
            title: "Studio tour",
            typeId: typeAt(1),
            startWorkflow: true,
          });

          // The first is required: it says so, and there is no choice.
          await page.locator(START).waitFor({ state: "detached" });
          await page.locator(TYPE).focus();
          await take(page, 1);
          await page.getByText(required).waitFor();
          expect(await described(page)).toBe(required);
          expect(await page.locator(START).count()).toBe(0);
          expect(await send(5)).toEqual({
            title: "Studio tour",
            typeId: typeAt(0),
          });
        },
        TYPE,
      );
    }, 60_000);

    it(`shows a refusal at the type, in ${lng}`, async () => {
      await opened(
        "items-type-refused",
        lng,
        390,
        async (page) => {
          const alert = page.getByRole("alert");
          await alert.waitFor();
          expect(await alert.count()).toBe(1);
          const words = [
            text["app.error.workflow.create_not_allowed"],
            text["app.items.type.workflow.without"],
          ].join(" ");
          expect(
            await page
              .locator("[data-new-type]")
              .getByRole("alert")
              .innerText(),
          ).toBe(words);
          expect(await page.locator(TYPE).getAttribute("aria-invalid")).toBe(
            "true",
          );
          expect(await described(page)).toBe(words);
          // What was written stays, and the refusal goes with its reason.
          expect(
            await page
              .getByLabel(text["app.items.create.label"] as string)
              .inputValue(),
          ).toBe("Studio tour");
          await page.locator(START).click();
          await alert.waitFor({ state: "detached" });
          expect(
            await page.locator(TYPE).getAttribute("aria-invalid"),
          ).toBeNull();
        },
        TYPE,
      );
    }, 60_000);

    it(`says why an item cannot be given a type later, in ${lng}`, async () => {
      await opened(
        "item",
        lng,
        1280,
        async (page) => {
          const type = page.getByRole("button", {
            name: `${text["app.items.type"] as string}: `,
          });
          const before = await type.getAttribute("aria-label");
          await type.focus();
          await take(page, 3);
          const alert = page.getByRole("alert");
          await alert.waitFor();
          expect(await alert.innerText()).toBe(
            text["app.error.workflow.new_item_required"],
          );
          // The item keeps the type it has.
          expect(await type.getAttribute("aria-label")).toBe(before);
          // Another type can still be chosen.
          await type.focus();
          await take(page, 2);
          await alert.waitFor({ state: "detached" });
        },
        "h1",
      );
    }, 60_000);

    it(`asks again after a switch of workspace, in ${lng}`, async () => {
      await opened(
        "items-workspaces",
        lng,
        1280,
        async (page) => {
          const title = page.getByLabel(
            text["app.items.create.label"] as string,
          );
          await title.fill("Studio tour");
          await page.locator(TYPE).focus();
          await take(page, 2);
          await page.locator(START).click();
          const switcher = page.locator("[data-workspace-switcher]");
          const before = await switcher.getAttribute("aria-label");
          await switcher.click();
          await page.getByRole("menuitemradio").first().click();
          await page.keyboard.press("Escape");
          await page.waitForFunction(
            (name) =>
              document
                .querySelector("[data-workspace-switcher]")
                ?.getAttribute("aria-label") !== name,
            before,
            { timeout: 10_000 },
          );
          // What was typed stays; the answer of the other workspace does not.
          expect(await title.inputValue()).toBe("Studio tour");
          expect(await page.locator(START).count()).toBe(0);
          await title.press("Enter");
          expect(await added(page, 1)).toEqual({ title: "Studio tour" });
        },
        TYPE,
      );
    }, 60_000);

    it(`follows the programme on its page, and is there for an item made from another, in ${lng}`, async () => {
      await opened(
        "programme",
        lng,
        1280,
        async (page) => {
          // Free in the workspace; the programme has a workflow of its own.
          await page.locator(TYPE).focus();
          await take(page, 3);
          await page.getByText(required).waitFor();
          await page
            .getByLabel(text["app.items.title.label"] as string)
            .fill("Opening");
          await ready(page);
          await page.keyboard.press("Enter");
          expect(await added(page, 1)).toMatchObject({
            title: "Opening",
            typeId: typeAt(2),
            programmeId: expect.any(String),
          });
        },
        TYPE,
      );
      await opened(
        "item",
        lng,
        1280,
        async (page) => {
          await page
            .getByRole("button", {
              name: text["app.items.make_from"] as string,
            })
            .click();
          // The dialog starts at the title.
          await page
            .getByLabel(text["app.items.title.label"] as string)
            .fill("Opening");
          await page.locator(TYPE).focus();
          await take(page, 2);
          await page.locator(START).click();
          await ready(page);
          await page
            .getByLabel(text["app.items.title.label"] as string)
            .press("Enter");
          expect(await added(page, 1)).toMatchObject({
            title: "Opening",
            typeId: typeAt(1),
            startWorkflow: true,
            madeFromId: expect.any(String),
          });
        },
        "h1",
      );
    }, 60_000);
  }
});
