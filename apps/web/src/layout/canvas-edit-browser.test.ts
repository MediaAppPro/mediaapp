// Changing a workflow definition on the canvas (#173) in a real browser, at
// the layout page with its made-up server: a whole definition built with the
// mouse and with the keyboard alone, the rules of the canvas, what the server
// refuses at its step in both views, and nothing lost by leaving.
import { fileURLToPath } from "node:url";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import arabic from "../messages/ar.json" with { type: "json" };
import english from "../messages/en.json" with { type: "json" };
import {
  BOX,
  type Place,
  inside,
  lines,
  placed,
  places,
  touched,
  view,
} from "./canvas.ts";
import { focusedText, plain, reach, sent, take } from "./keyboard.ts";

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
    cacheDir: `${root}/node_modules/.vite-canvas-edit-browser`,
    server: { port: 5599, strictPort: false, forwardConsole: false },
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

const TITLE = "[data-canvas] [data-step-title]";
const ADD = "[data-canvas] [data-add-step]";
const FORM = "section[data-step-form]";
const MENU = '[data-slot="dropdown-menu-content"]';

async function opened(
  name: string,
  lng: string,
  step: (page: Page) => Promise<void>,
  width = 1280,
): Promise<void> {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  try {
    await page.goto(`${address}layout.html?page=${name}&lng=${lng}`);
    await page.locator(BOX).first().waitFor({ timeout: 30_000 });
    await placed(page);
    await step(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

/** A person at the page, with one way to press things. */
interface Hand {
  /** Presses the nth thing `selector` finds, from 0. */
  press: (selector: string, nth?: number) => Promise<void>;
  /** Opens the menu of the nth button and takes its nth choice, from 0. */
  pick: (selector: string, choice: number, nth?: number) => Promise<void>;
  write: (selector: string, text: string) => Promise<void>;
}

const keyboard = (page: Page): Hand => {
  const go = async (selector: string, nth = 0) => {
    // From the top of the page, so that everything is ahead.
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      getSelection()?.removeAllRanges();
    });
    for (let presses = 0; presses < 120; presses++) {
      await page.keyboard.press("Tab");
      const there = await page.evaluate(
        ([wanted, at]) =>
          document.activeElement === document.querySelectorAll(wanted)[at],
        [selector, nth] as const,
      );
      if (there) return;
    }
    throw new Error(`the keyboard does not reach ${selector} ${nth}`);
  };
  return {
    press: async (selector, nth) => {
      await go(selector, nth);
      await page.keyboard.press("Enter");
    },
    pick: async (selector, choice, nth) => {
      await go(selector, nth);
      await take(page, choice);
    },
    write: async (selector, text) => {
      await go(selector);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(text);
    },
  };
};

const mouse = (page: Page): Hand => {
  const press = async (selector: string, nth = 0) => {
    // What is beside the part that is shown is brought there first.
    if (selector.startsWith("[data-canvas]")) {
      await page.locator("[data-canvas-control=fit]").click();
    }
    await page.locator(selector).nth(nth).click();
  };
  return {
    press,
    pick: async (selector, choice, nth) => {
      await press(selector, nth);
      await page.locator(`${MENU} [role^=menuitem]`).nth(choice).click();
      await page.locator(MENU).waitFor({ state: "detached" });
    },
    write: (selector, text) => page.locator(selector).fill(text),
  };
};

const titles = async (page: Page) =>
  (await page.locator(TITLE).allInnerTexts()).map(plain);

/** One row in the reading direction, evenly apart, and one way forward. */
async function inOrder(page: Page, lng: string, returns: [number, number][]) {
  // The lines follow the boxes once the library measured a new one.
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll(".react-flow__edge-path").length === count,
    (await page.locator(BOX).count()) - 1 + returns.length,
    { timeout: 10_000 },
  );
  const { boxes } = await places(page);
  const across = boxes.map(({ x }) => (lng === "ar" ? -x : x));
  const apart = across.slice(1).map((x, at) => x - (across[at] as number));
  for (const one of apart) {
    expect(one).toBeGreaterThan(boxes[0]?.width ?? 0);
    expect(Math.abs(one - (apart[0] as number))).toBeLessThan(1);
  }
  const pairs = async (kind: string) =>
    (await lines(page, kind)).map(({ from, to }) => [
      touched(boxes, from),
      touched(boxes, to),
    ]);
  expect(await pairs("straight")).toEqual(
    boxes.slice(1).map((_, at) => [at + 1, at + 2]),
  );
  expect(await pairs("return")).toEqual(returns);
}

describe("changing a workflow definition on the canvas", () => {
  for (const lng of ["en", "ar"]) {
    const text = messages[lng] as Record<string, string>;
    const create = text["app.workflow.step.create"] as string;
    const approve = text["app.workflow.step.approve"] as string;

    for (const [way, handOf] of [
      ["the keyboard alone", keyboard],
      ["the mouse", mouse],
    ] as const) {
      it(`builds a whole definition with ${way}, in ${lng}`, async () => {
        await opened("workflow-canvas-new", lng, async (page) => {
          const { press, pick, write } = handOf(page);
          await pick("[data-choice=type]", 1);

          // 1. Create: its form is the list view's.
          await press(TITLE, 0);
          await page.locator(FORM).waitFor();
          expect(plain(await focusedText(page))).toBe(`1. ${create}`);
          await pick(`${FORM} [data-choice=performer]`, 1);
          await pick(`${FORM} [data-choice=team]`, 0);

          // The approval first; the focus goes on in its form.
          await pick(ADD, 1, 0);
          expect(plain(await focusedText(page))).toBe(`2. ${approve}`);
          await pick(`${FORM} [data-choice=performer]`, 2);
          await pick(`${FORM} [data-choice=team]`, 1);

          // The shoot is added before it, in its place.
          await pick(ADD, 2, 0);
          const shoot = plain(await focusedText(page)).slice(3);
          expect(await titles(page)).toEqual([
            `1. ${create}`,
            `2. ${shoot}`,
            `3. ${approve}`,
          ]);
          await inOrder(page, lng, []);
          await write(`${FORM} input[name=label]`, "Shoot the opening");
          await pick(`${FORM} button[aria-haspopup][id]`, 1);
          await pick(`${FORM} [data-choice=performer]`, 3);
          await pick(`${FORM} [data-choice=person]`, 0);

          // A copy at the end, and gone again; the focus is on what is left.
          await pick(ADD, 3, 2);
          expect(await page.locator(BOX).count()).toBe(4);
          await inOrder(page, lng, []);
          await press(`${FORM} [data-remove]`);
          await page.locator(FORM).waitFor({ state: "detached" });
          expect(await page.locator(BOX).count()).toBe(3);
          expect(plain(await focusedText(page))).toBe(`3. ${approve}`);

          // The approval returns to the shoot: only the step is picked.
          await press(TITLE, 2);
          await pick(`${FORM} [data-choice=return]`, 1);
          await inOrder(page, lng, [[3, 2]]);

          // Moved before it and back: the line follows, or waits.
          await press(`${FORM} [data-move=up]`);
          expect((await titles(page))[1]).toBe(`2. ${approve}`);
          await inOrder(page, lng, []);
          expect(
            await page.evaluate(() =>
              document.activeElement?.matches("[data-move=down]"),
            ),
          ).toBe(true);
          await press(`${FORM} [data-move=down]`);
          await inOrder(page, lng, [[3, 2]]);

          // Closed again, the focus is on its box.
          await press(`${FORM} [data-close]`);
          expect(plain(await focusedText(page))).toBe(`3. ${approve}`);

          await press("[data-save]");
          await page.locator("[data-workflow-switch]").waitFor();
          expect(await sent(page, "POST /api/workflows")).toMatchObject({
            steps: [
              {
                type: "core/create",
                performer: { kind: "team", teamId: expect.any(String) },
              },
              {
                type: "studio/shoot",
                settings: { label: "Shoot the opening", place: "outside" },
                performer: { kind: "person", userId: expect.any(String) },
                returnTo: null,
              },
              {
                type: "core/approve",
                performer: { kind: "assigned", teamId: expect.any(String) },
                returnTo: 2,
              },
            ],
          });
          // Its own page shows the same steps, in both views.
          await page.locator(BOX).nth(2).waitFor();
          const saved = await titles(page);
          await page
            .getByRole("radio", {
              name: text["app.workflow.view.list"] as string,
            })
            .click();
          expect(
            (await page.locator("ol [data-step-title]").allInnerTexts()).map(
              plain,
            ),
          ).toEqual(saved);
        });
      }, 90_000);
    }

    it(`shows what is missing at its step in both views, in ${lng}`, async () => {
      await opened("workflow-canvas", lng, async (page) => {
        const { pick, press } = mouse(page);
        const problem = (code: string) =>
          text[`app.workflow.problem.${code}`] as string;
        // An approval after the first step, with nothing filled in.
        await pick(ADD, 1, 0);
        await press("[data-save]");
        await page.locator(`${BOX} [data-problem]`).waitFor();
        const missing = ["performer_missing", "return_missing"].map(problem);
        const second = plain(await page.locator(BOX).nth(1).innerText());
        for (const sentence of missing) expect(second).toContain(sentence);
        // The keyboard is at the step, and its form says the same.
        expect(plain(await focusedText(page))).toBe(`2. ${approve}`);
        expect(
          await page.locator(`${FORM} [data-problem]`).allTextContents(),
        ).toEqual(missing);
        // Nothing was saved.
        await page
          .getByText(
            (text["app.workflow.version"] as string).replace(
              "{{version}}",
              "12",
            ),
          )
          .waitFor();

        await page
          .getByRole("radio", {
            name: text["app.workflow.view.list"] as string,
          })
          .click();
        expect(
          await page
            .locator("ol [data-step]:nth-child(2) [data-problem]")
            .allTextContents(),
        ).toEqual(missing);
        // Put right in the list, it is no longer wrong on the canvas.
        await page
          .locator("ol [data-step]:nth-child(2) [data-choice=return]")
          .click();
        await page.locator(`${MENU} [role^=menuitem]`).first().click();
        await page
          .getByRole("radio", {
            name: text["app.workflow.view.canvas"] as string,
          })
          .click();
        await page.locator(BOX).nth(4).waitFor();
        expect(
          await page.locator(`${BOX} [data-problem]`).allInnerTexts(),
        ).toEqual([missing[0]]);
      });
    }, 60_000);
  }

  it("offers only the palette, and lets nobody draw a line or place a box", async () => {
    await opened("workflow-canvas", "en", async (page) => {
      const { press } = mouse(page);
      await press(ADD, 1);
      await page.locator(`${MENU} [role^=menuitem]`).first().waitFor();
      // Every type the organization can use but "create".
      expect(await page.locator(`${MENU} [role^=menuitem]`).count()).toBe(4);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Escape");
      await page.locator(MENU).waitFor({ state: "detached" });
      expect(await page.locator(BOX).count()).toBe(4);

      // From where a line leaves a box to another box: the canvas moves.
      const before = await places(page);
      const [first, second] = before.boxes as [Place, Place];
      const start = await view(page);
      await page.mouse.move(first.x + first.width - 1, first.y + 20);
      await page.mouse.down();
      await page.mouse.move(second.x + 40, second.y + 60, { steps: 5 });
      await page.mouse.up();
      expect((await view(page)).x).toBeGreaterThan(start.x);
      expect(await page.locator(".react-flow__edge").count()).toBe(4);
      const after = await places(page);
      const gaps = ({ boxes }: { boxes: Place[] }) =>
        boxes.map(({ x }) => Math.round(x - (boxes[0]?.x ?? 0)));
      expect(gaps(after)).toEqual(gaps(before));
      // A drag that starts on a box does not choose it.
      expect(await page.locator(FORM).count()).toBe(0);
    });
  }, 60_000);

  it("offers an approval only the steps before it", async () => {
    await opened("workflow-canvas-long", "en", async (page) => {
      const { press } = mouse(page);
      await press(TITLE, 3);
      await page.locator(`${FORM} [data-choice=return]`).click();
      await page.locator(`${MENU} [role^=menuitem]`).first().waitFor();
      expect(
        (await page.locator(`${MENU} [role^=menuitem]`).allInnerTexts()).map(
          (one) => plain(one).slice(0, 2),
        ),
      ).toEqual(["1.", "2.", "3."]);
    });
  }, 60_000);

  it("changes one definition in either view", async () => {
    await opened("workflow-canvas", "en", async (page) => {
      const { press, pick } = mouse(page);
      const show = (name: string) => page.getByRole("radio", { name }).click();
      await press(TITLE, 1);
      await page.locator(`${FORM} input[name=label]`).fill("Another name");
      await pick(`${FORM} [data-choice=performer]`, 1);
      await pick(`${FORM} [data-choice=team]`, 0);
      const team = plain(await page.locator(BOX).nth(1).innerText()).split(
        "\n",
      );

      await show("List");
      const card = page.locator("ol [data-step]").nth(1);
      expect(await card.locator("input[name=label]").inputValue()).toBe(
        "Another name",
      );
      expect(await card.locator("[data-choice=team]").count()).toBe(1);
      // A step added and one moved here are there too.
      await page.locator("[data-add-step]").click();
      await page.locator(`${MENU} [role^=menuitem]`).nth(3).click();
      await page.locator("ol [data-step]").nth(4).waitFor();
      await card.locator("[data-move=down]").click();

      await show("Canvas");
      await page.locator(BOX).nth(4).waitFor();
      expect(await titles(page)).toEqual([
        "1. Create",
        "2. Copy to the archive",
        "3. Shoot",
        "4. Approve",
        "5. Copy to the archive",
      ]);
      expect(
        plain(await page.locator(BOX).nth(2).innerText())
          .split("\n")
          .slice(1),
      ).toEqual(team.slice(1));

      await page.locator("[data-save]").click();
      await page.getByText("Saved as version 13.").waitFor();
      expect(await sent(page, "PUT /api/workflows/:workflowId")).toMatchObject({
        steps: [
          { type: "core/create" },
          { type: "studio/copy" },
          { type: "studio/shoot", settings: { label: "Another name" } },
          { type: "core/approve", returnTo: 3 },
          { type: "studio/copy" },
        ],
      });
    });
  }, 60_000);

  it("asks before what was changed is lost", async () => {
    await opened("workflow-canvas", "en", async (page) => {
      const { pick } = mouse(page);
      await pick(ADD, 3, 3);
      const members = page.getByRole("link", { name: "Members" });
      await members.click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Keep editing" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(await page.locator(BOX).count()).toBe(5);
      await members.click();
      await dialog.getByRole("button", { name: "Leave" }).click();
      await page.getByRole("heading", { name: "Members" }).waitFor();
    });
  }, 60_000);

  it("keeps the chosen step in view, and Escape goes back to it, on a phone too", async () => {
    for (const width of [1280, 390]) {
      await opened(
        "workflow-canvas-long",
        "en",
        async (page) => {
          const { press } = keyboard(page);
          await press(TITLE, 6);
          await page.locator(FORM).waitFor();
          const { boxes, canvas } = await places(page);
          expect(inside(boxes[6] as Place, canvas)).toBe(true);
          // Escape in a menu closes the menu alone.
          await reach(page, `${FORM} [data-remove]`);
          await page.keyboard.press("Escape");
          await page.locator(FORM).waitFor({ state: "detached" });
          expect(plain(await focusedText(page)).startsWith("7. ")).toBe(true);
        },
        width,
      );
    }
  }, 60_000);

  it("stays where the person left it while a step is changed", async () => {
    await opened("workflow-canvas-long", "ar", async (page) => {
      // A hand that slips a little still chooses the box.
      const box = page.locator(TITLE).nth(1);
      const at = (await box.boundingBox()) as Place;
      await page.mouse.move(at.x + 20, at.y + 10);
      await page.mouse.down();
      await page.mouse.move(at.x + 23, at.y + 12);
      await page.mouse.up();
      await page.locator(FORM).waitFor();
      const chosen = await places(page);
      expect(inside(chosen.boxes[1] as Place, chosen.canvas)).toBe(true);

      // Looking elsewhere while its form is filled in.
      await reach(page, "[data-canvas]", "Shift+Tab");
      for (let press = 0; press < 12; press++) {
        await page.keyboard.press("ArrowLeft");
      }
      const away = await view(page);
      const label = page.locator(`${FORM} input[name=label]`);
      await label.focus();
      await page.keyboard.type("abc");
      expect(await label.inputValue()).toContain("abc");
      expect(await view(page)).toEqual(away);

      // Pressing the box again goes to the form, and only then.
      await page.locator("[data-canvas-control=fit]").click();
      await box.click();
      expect(
        await page.evaluate(
          (title) => document.activeElement?.matches(title),
          `${FORM} [data-step-title]`,
        ),
      ).toBe(true);
      await label.fill("");
      await page.keyboard.type("de");
      expect(await label.inputValue()).toBe("de");

      // A step added after the first leaves the first where it was.
      const first = (await places(page)).boxes[0] as Place;
      await page.locator(ADD).first().click();
      await page.locator(`${MENU} [role^=menuitem]`).first().click();
      await page.locator(BOX).nth(8).waitFor();
      const now = (await places(page)).boxes[0] as Place;
      expect(Math.abs(now.x - first.x)).toBeLessThan(1);

      // The step whose form is open is in view after a look at the list.
      await page.locator("[data-canvas-control=fit]").click();
      await page.locator(TITLE).nth(8).click();
      for (const name of ["list", "canvas"] as const) {
        await page
          .getByRole("radio", { name: arabic[`app.workflow.view.${name}`] })
          .click();
      }
      await page.locator(BOX).nth(8).waitFor();
      await placed(page);
      const { boxes, canvas } = await places(page);
      expect(inside(boxes[8] as Place, canvas)).toBe(true);
    });
  }, 60_000);

  it("holds the first step in place when its form opens and closes, in either direction", async () => {
    for (const lng of ["en", "ar"]) {
      await opened("workflow-canvas", lng, async (page) => {
        const start = async () => {
          const { boxes, canvas } = await places(page);
          const box = boxes[0] as Place;
          return lng === "ar"
            ? canvas.x + canvas.width - box.x - box.width
            : box.x - canvas.x;
        };
        const before = await start();
        await page.locator(TITLE).first().click();
        await page.locator(FORM).waitFor();
        expect(Math.abs((await start()) - before)).toBeLessThan(1);
        await page.locator(`${FORM} [data-close]`).click();
        await page.locator(FORM).waitFor({ state: "detached" });
        await page.waitForTimeout(100);
        expect(Math.abs((await start()) - before)).toBeLessThan(1);
      });
    }
  }, 60_000);

  it("says when there is no place for another step", async () => {
    await opened("workflow-canvas", "en", async (page) => {
      while ((await page.locator(`${ADD}:disabled`).count()) === 0) {
        await page.locator(ADD).first().focus();
        await take(page, 3);
      }
      const count = await page.locator(BOX).count();
      expect(await page.locator(`${ADD}:disabled`).count()).toBe(count);
      await page.getByText(`A workflow has at most ${count} steps.`).waitFor();
    });
  }, 60_000);
});
