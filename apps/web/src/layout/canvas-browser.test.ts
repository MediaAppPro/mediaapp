// The canvas of a workflow definition (#173) in a real browser, at the
// layout page with its made-up server: what is drawn and where in both
// languages, the switch between the two views, moving and zooming with the
// mouse, touch and the keyboard, and that its library comes only with it.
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
import { focusedText, plain, reach } from "./keyboard.ts";
import { APPROVALS, WORK_NAME } from "./workflows.ts";

const TITLE = `${BOX} [data-step-title]`;
const FORM = "section[data-step-form]";
const MENU = '[data-slot="dropdown-menu-content"]';
const FULL = "[data-full-screen]";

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

    it(`tells four approvals apart by their own names, in ${lng}`, async () => {
      await opened("workflow-canvas-named", { lng }, async (page) => {
        const said = (await page.locator(BOX).allInnerTexts()).map((box) =>
          plain(box).split("\n").filter(Boolean),
        );
        const type = (key: string) => text[`app.workflow.step.${key}`];
        // One without a name of its own goes by its type's, said once.
        expect(said[0]?.[0]).toBe(`1. ${type("create")}`);
        expect(await page.locator(`${BOX} [data-step-type]`).count()).toBe(5);
        expect(said[1]?.slice(0, 2)).toEqual([`2. ${WORK_NAME}`, type("work")]);
        expect(said.slice(2).map((box) => box.slice(0, 2))).toEqual(
          APPROVALS.map((name, index) => [
            `${index + 3}. ${name}`,
            type("approve"),
          ]),
        );
        // The step an approval returns to is named too.
        for (const box of said.slice(2)) {
          expect(box.at(-1)).toBe(
            (text["app.workflow.canvas.returns"] as string).replace(
              "{{step}}",
              `2. ${WORK_NAME}`,
            ),
          );
        }
        // Even the longest name stays in its box, and the canvas shows all.
        expect(
          await page
            .locator(BOX)
            .evaluateAll((boxes) =>
              boxes.map((box) => box.scrollWidth - box.clientWidth),
            ),
        ).toEqual(said.map(() => 0));
        await page.locator("[data-canvas-control=fit]").click();
        const { boxes, canvas } = await places(page);
        for (const box of boxes) expect(inside(box, canvas)).toBe(true);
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
          // Then the button that adds a step after it.
          await page.keyboard.press("Tab");
          const add = await page.locator("[data-add-step]:focus").boundingBox();
          expect(inside(add as Place, canvas)).toBe(true);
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
        for (let press = 0; press < 3; press++) {
          await page.keyboard.press("Tab");
        }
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

  it("puts the number before the name in Arabic, whatever the name's script", async () => {
    await opened("workflow-canvas-named", { lng: "ar" }, async (page) => {
      for (const name of ["Opening", "التصوير"]) {
        await page.locator("[data-canvas-control=fit]").click();
        await page.locator(`${BOX} [data-step-title]`).nth(1).click();
        await page.locator("[data-step-form] [data-step-name]").fill(name);
        await page
          .locator(`${BOX} [data-step-title]`, { hasText: name })
          .first()
          .waitFor();
        const gaps = await page.locator(BOX).evaluateAll(
          (boxes, own) =>
            // The title of the second step, and what returns to it.
            [boxes[1], boxes[2]].map((box) => {
              const texts = document.createTreeWalker(
                box as Element,
                NodeFilter.SHOW_TEXT,
              );
              while (texts.nextNode()) {
                const text = texts.currentNode as Text;
                const at = text.data.indexOf(own);
                if (at < 0) continue;
                const placeOf = (from: number, to: number) => {
                  const range = document.createRange();
                  range.setStart(text, from);
                  range.setEnd(text, to);
                  return range.getBoundingClientRect();
                };
                const number = text.data.lastIndexOf("2", at);
                return (
                  placeOf(number, number + 1).left -
                  placeOf(at, at + own.length).right
                );
              }
              return null;
            }),
          name,
        );
        // To the right of the name, which is before it in this direction.
        for (const gap of gaps) expect(gap).toBeGreaterThan(-1);
      }
    });
  }, 60_000);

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
        // The one under the mouse stands 2px higher.
        expect(Math.abs(box.y - was.y - 40)).toBeLessThan(2.5);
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

  for (const lng of ["en", "ar"] as const) {
    for (const way of ["mouse", "keyboard"] as const) {
      it(`shows everything and fills the screen, with the ${way}, in ${lng}`, async () => {
        const say = lng === "ar" ? arabic : english;
        await opened("workflow-canvas-long", { lng }, async (page) => {
          const button = (name: "fit" | "full" | "leave") =>
            page.getByRole("button", {
              name: say[`app.workflow.canvas.${name}`],
              exact: true,
            });
          const press = async (name: "fit" | "full" | "leave") => {
            if (way === "mouse") await button(name).click();
            else {
              await reach(page, `[data-canvas-control=${name}]`);
              await page.keyboard.press("Enter");
            }
          };
          const covers = () =>
            page.evaluate((selector) => {
              const area = document.querySelector(selector);
              if (!area) return false;
              const { x, y, width, height } = area.getBoundingClientRect();
              return (
                x === 0 &&
                y === 0 &&
                width === innerWidth &&
                height === innerHeight
              );
            }, FULL);
          const allIn = async () => {
            const { boxes, canvas } = await places(page);
            return boxes.every((box) => inside(box, canvas));
          };

          // Two buttons that do not look alike.
          const drawing = (name: "fit" | "full") =>
            button(name).locator("svg").innerHTML();
          expect(await drawing("fit")).not.toBe(await drawing("full"));

          expect(await allIn()).toBe(false);
          await press("fit");
          expect(await allIn()).toBe(true);
          expect(await covers()).toBe(false);

          const before = (await places(page)).canvas;
          await press("full");
          await page.locator(FULL).waitFor();
          expect(await covers()).toBe(true);
          const wide = (await places(page)).canvas;
          expect(wide.width).toBeGreaterThan(before.width);
          expect(wide.height).toBeGreaterThan(before.height);
          // The same button, now the way back, with the focus on it.
          expect(
            await button("leave").evaluate(
              (element) => element === document.activeElement,
            ),
          ).toBe(true);

          // The form opens beside it, on the screen too.
          await press("fit");
          if (way === "mouse") await page.locator(TITLE).nth(1).click();
          else {
            await reach(page, `${BOX} [data-step-title]`, "Shift+Tab");
            await page.keyboard.press("Enter");
          }
          await page.locator(`${FULL} ${FORM}`).waitFor();

          // Nothing outside is reached, in either direction, past both ends.
          for (const key of ["Tab", "Shift+Tab"]) {
            const seen = new Set<string>();
            for (let presses = 0; presses < 45; presses++) {
              await page.keyboard.press(key);
              seen.add(
                await page.evaluate(
                  ([full, form]) => {
                    const at = document.activeElement;
                    if (!at?.closest(full)) return `outside: ${at?.outerHTML}`;
                    return at.closest(form) ? "form" : "canvas";
                  },
                  [FULL, FORM] as const,
                ),
              );
            }
            expect([...seen].sort()).toEqual(["canvas", "form"]);
          }

          // Escape leaves it, from inside the form too. The form stays open.
          await page.locator(`${FORM} [data-close]`).focus();
          await page.keyboard.press("Escape");
          await page.locator(FULL).waitFor({ state: "detached" });
          expect(await page.locator(FORM).count()).toBe(1);
          expect((await places(page)).canvas.height).toBe(before.height);
          expect(await page.evaluate(() => document.fullscreenElement)).toBe(
            null,
          );
          // The rest of the page is there again.
          await reach(page, "[data-save]");

          // The button leaves it as well.
          await press("full");
          await page.locator(FULL).waitFor();
          await press("leave");
          await page.locator(FULL).waitFor({ state: "detached" });
          await page.locator("[data-save]").click({ trial: true });
        });
      }, 60_000);
    }
  }

  it("fills the window where the browser has no full screen, and leaves with the browser", async () => {
    await opened("workflow-canvas", {}, async (page) => {
      await page.locator("[data-canvas-control=full]").click();
      await page.waitForFunction(() => document.fullscreenElement !== null);
      // The browser's own way out: its Escape never reaches the page.
      await page.evaluate(() => document.exitFullscreen());
      await page.locator(FULL).waitFor({ state: "detached" });

      await page.evaluate(() => {
        Object.defineProperty(document.documentElement, "requestFullscreen", {
          value: undefined,
        });
      });
      await page.locator("[data-canvas-control=full]").click();
      await page.locator(FULL).waitFor();
      expect(await page.locator(FULL).boundingBox()).toEqual({
        x: 0,
        y: 0,
        width: 1280,
        height: 844,
      });
      // Here Escape is the page's: what is open above the area closes first.
      await page.locator("[data-add-step]").first().focus();
      await page.keyboard.press("Enter");
      await page.locator(`${MENU} [role^=menuitem]`).first().waitFor();
      await page.keyboard.press("Escape");
      await page.locator(MENU).waitFor({ state: "detached" });
      expect(await page.locator(FULL).count()).toBe(1);
      await page.keyboard.press("Escape");
      await page.locator(FULL).waitFor({ state: "detached" });
    });
  }, 60_000);

  it("keeps the navigation out of reach when the window grows on the way to full screen", async () => {
    await opened("workflow-canvas", { width: 1000 }, async (page) => {
      const reachable = () =>
        page.evaluate(
          () =>
            [...document.querySelectorAll("nav, nav a, nav button")].filter(
              (element) =>
                element.checkVisibility() && !element.closest("[inert]"),
            ).length,
        );
      await page.locator("[data-canvas-control=full]").click();
      await page.locator(FULL).waitFor();
      expect(await reachable()).toBe(0);
      await page.setViewportSize({ width: 1600, height: 844 });
      await page.waitForFunction(
        () => document.querySelector("main[data-surface=shell]") === null,
      );
      expect(await page.locator(FULL).count()).toBe(1);
      expect(await reachable()).toBe(0);
      await page.keyboard.press("Escape");
      await page.locator(FULL).waitFor({ state: "detached" });
      expect(await reachable()).toBeGreaterThan(0);
    });
  }, 60_000);
});
