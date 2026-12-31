// The canvas of a workflow definition (#173) in a real browser, at the
// layout page with its made-up server: what is drawn and where in both
// languages, the switch between the two views, moving and zooming with the
// mouse, touch and the keyboard, and that its library comes only with it.
import { fileURLToPath } from "node:url";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import arabic from "../messages/ar.json" with { type: "json" };
import english from "../messages/en.json" with { type: "json" };
import { focusedText, plain, reach } from "./keyboard.ts";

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
    cacheDir: `${root}/node_modules/.vite-canvas-browser`,
    server: { port: 5499, strictPort: false, forwardConsole: false },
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

const BOX = "[data-canvas] [data-step]";

async function opened(
  name: string,
  options: { lng?: string; width?: number; touch?: boolean; motion?: boolean },
  step: (page: Page) => Promise<void>,
  before?: (page: Page) => Promise<void>,
): Promise<void> {
  const page = await browser.newPage({
    viewport: { width: options.width ?? 1280, height: 844 },
    reducedMotion: options.motion ? "no-preference" : "reduce",
    hasTouch: options.touch ?? false,
  });
  try {
    await before?.(page);
    await page.goto(
      `${address}layout.html?page=${name}&lng=${options.lng ?? "en"}`,
    );
    await page
      .locator(name.startsWith("workflow-canvas") ? BOX : "[data-step]")
      .first()
      .waitFor({ timeout: 30_000 });
    if (name.startsWith("workflow-canvas")) await placed(page);
    await step(page);
  } finally {
    await page.close();
  }
}

interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the canvas and each step's box are on the page. */
const places = (page: Page) =>
  page.evaluate((selector) => {
    const of = (element: Element | null): Place => {
      const { x, y, width, height } = (
        element as Element
      ).getBoundingClientRect();
      return { x, y, width, height };
    };
    return {
      canvas: of(document.querySelector("[data-canvas]")),
      boxes: [...document.querySelectorAll(selector)].map(of),
    };
  }, BOX);

/** How the canvas is moved and zoomed now. */
const view = (page: Page) =>
  page.evaluate(() => {
    const { a, e, f } = new DOMMatrix(
      getComputedStyle(
        document.querySelector(".react-flow__viewport") as Element,
      ).transform,
    );
    return { zoom: a, x: e, y: f };
  });

/** Waits until the canvas has its first view, and for any later one. */
const placed = (page: Page) =>
  page.waitForFunction(
    () => {
      const now = (
        document.querySelector(".react-flow__viewport") as HTMLElement | null
      )?.style.transform;
      return now !== undefined && !now.startsWith("translate(0px, 0px)");
    },
    undefined,
    { timeout: 10_000 },
  );

const inside = (box: Place, canvas: Place) =>
  box.x >= canvas.x &&
  box.y >= canvas.y &&
  box.x + box.width <= canvas.x + canvas.width &&
  box.y + box.height <= canvas.y + canvas.height;

/** Where each line of a kind starts and ends on the page. */
const lines = (page: Page, kind: string) =>
  page
    .locator(`.react-flow__edge-${kind} .react-flow__edge-path`)
    .evaluateAll((paths) =>
      (paths as SVGPathElement[]).map((path) => {
        const at = (length: number) => {
          const { x, y } = path
            .getPointAtLength(length)
            .matrixTransform(path.getScreenCTM() as DOMMatrix);
          return { x, y };
        };
        return { from: at(0), to: at(path.getTotalLength()) };
      }),
    );

/** Which box an end of a line touches, from 1. */
const touched = (boxes: readonly Place[], { x, y }: { x: number; y: number }) =>
  boxes.findIndex(
    (box) =>
      x > box.x - 4 &&
      x < box.x + box.width + 4 &&
      y > box.y - 4 &&
      y < box.y + box.height + 4,
  ) + 1;

describe("the canvas of a workflow definition", () => {
  for (const lng of ["en", "ar"]) {
    const text = messages[lng] as Record<string, string>;

    it(`draws the steps, the ways forward and the returns, in ${lng}`, async () => {
      await opened("workflow-canvas-long", { lng }, async (page) => {
        const said = (await page.locator(BOX).allInnerTexts()).map(plain);
        expect(said).toHaveLength(8);
        said.forEach((box, index) => {
          expect(box.startsWith(`${index + 1}. `)).toBe(true);
          expect(box).not.toMatch(/[٠-٩۰-۹]/);
        });
        // Its name and who does it: anyone, a person, the system, a team.
        const approve = text["app.workflow.step.approve"] as string;
        expect(said[0]).toContain(text["app.workflow.step.create"]);
        expect(said[0]).toContain(text["app.workflow.performer.anyone.create"]);
        expect(said[1]).toContain("Hassan Abdelrahman Al-Mansouri");
        expect(said[1]).toContain(text["app.workflow.exceptions"]);
        expect(said[2]).toContain(text["app.workflow.step.system"]);
        expect(said[3]).toContain(approve);
        const back = said[1]?.split("\n")[0] as string;
        expect(said[3]).toContain(
          (text["app.workflow.canvas.returns"] as string).replace(
            "{{step}}",
            back,
          ),
        );

        // One row, in the reading direction.
        const { boxes, canvas } = await places(page);
        const across = boxes.map(({ x }) => (lng === "ar" ? -x : x));
        expect(across).toEqual([...across].sort((a, b) => a - b));
        expect(new Set(boxes.map(({ y }) => Math.round(y))).size).toBe(1);
        // It starts at the first step.
        expect(inside(boxes[0] as Place, canvas)).toBe(true);

        // One line from each step to the next; each return at its step.
        const pairs = async (kind: string) =>
          (await lines(page, kind)).map(({ from, to }) => [
            touched(boxes, from),
            touched(boxes, to),
          ]);
        expect(await pairs("straight")).toEqual(
          [1, 2, 3, 4, 5, 6, 7].map((step) => [step, step + 1]),
        );
        expect(await pairs("return")).toEqual([
          [4, 2],
          [6, 5],
          [8, 2],
        ]);
        expect(
          await page.locator(".react-flow__attribution a").isVisible(),
        ).toBe(true);
      });
    }, 60_000);

    it(`is moved and zoomed with the keyboard alone, in ${lng}`, async () => {
      await opened("workflow-canvas-long", { lng }, async (page) => {
        await reach(page, "[data-canvas]");
        const start = await view(page);
        // The view goes where the arrow points; the drawing the other way.
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowDown");
        const moved = await view(page);
        expect(moved.x).toBeLessThan(start.x);
        expect(moved.y).toBeLessThan(start.y);
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowUp");
        expect(await view(page)).toEqual(start);
        await page.keyboard.press("-");
        expect((await view(page)).zoom).toBeLessThan(start.zoom);
        await page.keyboard.press("+");
        await page.keyboard.press("+");
        expect((await view(page)).zoom).toBeGreaterThan(start.zoom);

        // Everything, the highest return too.
        await page.keyboard.press("0");
        const all = await places(page);
        expect(all.boxes.every((box) => inside(box, all.canvas))).toBe(true);
        const top = await page
          .locator(".react-flow__edge-return .react-flow__edge-path")
          .evaluateAll((paths) =>
            Math.min(...paths.map((path) => path.getBoundingClientRect().y)),
          );
        expect(top).toBeGreaterThan(all.canvas.y);

        // From step to step, each brought into view.
        await page.keyboard.press("+");
        await page.keyboard.press("+");
        await page.keyboard.press("+");
        await page.keyboard.press("+");
        await page.keyboard.press("+");
        for (let step = 1; step <= 8; step++) {
          await page.keyboard.press("Tab");
          expect(plain(await focusedText(page)).startsWith(`${step}. `)).toBe(
            true,
          );
          const { boxes, canvas } = await places(page);
          expect(inside(boxes[step - 1] as Place, canvas)).toBe(true);
        }
        // Then the controls, named in the language, and what they do.
        for (const name of ["in", "out", "fit"]) {
          await reach(page, `[data-canvas-control=${name}]`);
          expect(
            await page.evaluate(() =>
              document.activeElement?.getAttribute("aria-label"),
            ),
          ).toBe(text[`app.workflow.canvas.${name}`]);
        }
        await page.keyboard.press("Enter");
        const fitted = await places(page);
        expect(fitted.boxes.every((box) => inside(box, fitted.canvas))).toBe(
          true,
        );
        // On to the attribution and out of the canvas.
        await reach(page, "[data-save]");
      });
    }, 60_000);

    it(`shows what was refused on its step, in ${lng}`, async () => {
      await opened("workflow-canvas-problems", { lng }, async (page) => {
        await page.locator(`${BOX} [data-problem]`).first().waitFor();
        const boxes = page.locator(BOX);
        const has = async (step: number, ...parts: string[]) => {
          const said = plain(await boxes.nth(step - 1).innerText());
          for (const part of parts) expect(said).toContain(part);
        };
        const problem = (code: string) =>
          text[`app.workflow.problem.${code}`] as string;
        await has(1, problem("create_missing"), problem("team_archived"));
        await has(2, problem("person_not_member"), problem("person_missing"));
        // A setting's says which one.
        await has(
          3,
          `${lng === "en" ? "Place" : "المكان"}: ${text["app.issue.missing"]}`,
        );
        await has(4, "billing/charge", problem("type_unavailable"));
        await has(5, problem("return_missing"));
        // On a phone the whole box comes above the controls.
        await page.setViewportSize({ width: 390, height: 844 });
        await reach(page, "[data-canvas]");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        const second = (await places(page)).boxes[1] as Place;
        const controls = await page
          .locator("[data-canvas-control=in]")
          .boundingBox();
        expect(second.y + second.height).toBeLessThan(controls?.y ?? 0);
        // On its side everything still fits.
        await page.setViewportSize({ width: 740, height: 320 });
        await page.locator("[data-canvas-control=fit]").click();
        const { boxes: all, canvas } = await places(page);
        expect(all.every((box) => inside(box, canvas))).toBe(true);
        // Refused again: the keyboard goes on from the first step with one.
        await page.locator("[data-workflow-switch]").click();
        await page.waitForFunction(
          () =>
            document.activeElement?.matches("[data-canvas] [data-step-title]"),
          undefined,
          { timeout: 10_000 },
        );
        expect(plain(await focusedText(page))).toBe(
          `1. ${text["app.workflow.step.create"]}`,
        );
        // Where the keyboard is, what was refused is said too.
        const described = await page.evaluate(
          () =>
            document.getElementById(
              document.activeElement?.getAttribute("aria-describedby") ?? "",
            )?.innerText,
        );
        expect(plain(described ?? "")).toContain(problem("team_archived"));
      });
    }, 60_000);
  }

  it("is one of two views, kept for the person", async () => {
    const asked: string[] = [];
    await opened(
      "workflow",
      {},
      async (page) => {
        // The list first, and nothing of the canvas is asked for.
        const option = (name: string) => page.getByRole("radio", { name });
        expect(await option("List").getAttribute("aria-checked")).toBe("true");
        expect(asked).toEqual([]);
        await page.locator("input[name=label]").fill("Another name");

        await reach(page, "[data-view] [role=radio]", "Shift+Tab");
        await page.keyboard.press("ArrowRight");
        await page.locator(BOX).first().waitFor();
        expect(asked.length).toBeGreaterThan(0);
        expect(await page.locator("[data-step]").count()).toBe(4);
        expect(await page.locator("[data-add-step]").count()).toBe(0);

        // It is the same draft in both.
        await option("List").click();
        expect(await page.locator("input[name=label]").inputValue()).toBe(
          "Another name",
        );

        // The next time it opens as it was left.
        await option("Canvas").click();
        await page.locator(BOX).first().waitFor();
        await page.goto(`${address}layout.html?page=workflow&lng=en`);
        await page.locator(BOX).first().waitFor();
        expect(await option("Canvas").getAttribute("aria-checked")).toBe(
          "true",
        );
        await option("List").click();
        await page.goto(`${address}layout.html?page=workflow&lng=en`);
        await page.locator("ol [data-step]").first().waitFor();
      },
      async (page) => {
        page.on("request", (request) => {
          if (/xyflow|workflow-canvas/.test(request.url())) {
            asked.push(request.url());
          }
        });
      },
    );
  }, 60_000);

  it("follows the mouse, and a box is not dragged out of its place", async () => {
    await opened("workflow-canvas-long", { motion: true }, async (page) => {
      const start = await places(page);
      const second = start.boxes[1] as Place;
      const x = second.x + second.width / 2;
      const y = second.y + second.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 60, y + 40, { steps: 4 });
      await page.mouse.up();
      const moved = await places(page);
      moved.boxes.forEach((box, index) => {
        const was = start.boxes[index] as Place;
        expect(Math.round(box.x - was.x)).toBe(-60);
        expect(Math.round(box.y - was.y)).toBe(40);
      });
      const before = await view(page);
      await page.mouse.wheel(0, -200);
      await page.waitForFunction(
        (zoom) =>
          new DOMMatrix(
            getComputedStyle(
              document.querySelector(".react-flow__viewport") as Element,
            ).transform,
          ).a > zoom,
        before.zoom,
        { timeout: 10_000 },
      );
    });
  }, 60_000);

  it("follows one finger and two, on a phone", async () => {
    await opened(
      "workflow-canvas",
      { lng: "ar", width: 390, touch: true },
      async (page) => {
        await page.locator("[data-canvas]").evaluate((canvas) => {
          canvas.scrollIntoView({ block: "start" });
        });
        const { canvas, boxes } = await places(page);
        expect(inside(boxes[0] as Place, canvas)).toBe(true);
        const session = await page.context().newCDPSession(page);
        const touch = (type: string, points: [number, number][]) =>
          session.send("Input.dispatchTouchEvent", {
            type: type as "touchStart",
            touchPoints: points.map(([x, y], id) => ({ x, y, id })),
          });
        const x = canvas.x + 120;
        const y = canvas.y + 220;
        const start = await view(page);
        await touch("touchStart", [[x, y]]);
        await touch("touchMove", [[x + 40, y + 10]]);
        await touch("touchMove", [[x + 90, y + 20]]);
        await touch("touchEnd", []);
        const moved = await view(page);
        expect(moved.x).toBeGreaterThan(start.x + 40);
        expect(moved.zoom).toBe(start.zoom);

        await touch("touchStart", [
          [x, y],
          [x + 60, y],
        ]);
        await touch("touchMove", [
          [x - 20, y],
          [x + 90, y],
        ]);
        await touch("touchMove", [
          [x - 40, y],
          [x + 120, y],
        ]);
        await touch("touchEnd", []);
        expect((await view(page)).zoom).toBeGreaterThan(start.zoom);

        await page.locator("[data-canvas-control=fit]").tap();
        const all = await places(page);
        expect(all.boxes.every((box) => inside(box, all.canvas))).toBe(true);
      },
    );
  }, 60_000);

  it("glides to where a button takes it, but not for who asked for no motion", async () => {
    const duration = async (page: Page) => {
      await page.locator("[data-canvas-control=in]").click();
      return page
        .locator(".react-flow__viewport")
        .evaluate((element) => getComputedStyle(element).transitionDuration);
    };
    await opened("workflow-canvas", { motion: true }, async (page) => {
      expect(await duration(page)).toBe("0.2s");
    });
    await opened("workflow-canvas", {}, async (page) => {
      expect(await duration(page)).toBe("0s");
    });
  }, 60_000);

  it("leaves the list when it does not arrive", async () => {
    await opened(
      "workflow",
      {},
      async (page) => {
        await page.getByRole("radio", { name: "Canvas" }).click();
        await page
          .getByRole("alert")
          .getByText(english["app.items.panel.failed"])
          .waitFor();
        await page.getByRole("radio", { name: "List" }).click();
        expect(await page.locator("ol [data-step]").count()).toBe(4);
        // Choosing it again asks for it again.
        await page.unrouteAll();
        await page.getByRole("radio", { name: "Canvas" }).click();
        await page.locator(BOX).first().waitFor();
      },
      async (page) => {
        await page.route(/workflow-canvas\.tsx/, (route) => route.abort());
      },
    );
  }, 60_000);
});
