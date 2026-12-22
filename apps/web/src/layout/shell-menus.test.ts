// What only a browser shows of the rail's menus (#151): while one is open
// its tooltip stays away and the pointer on the icon does not move it, the
// arrow keys reach every choice, and the bug report and feedback entries
// are always there, on the rail and on the phone.
import { fileURLToPath } from "node:url";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));
const POPUP =
  '[data-slot="dropdown-menu-content"], [data-slot="popover-content"]';
const TOOLTIP = '[data-slot="tooltip-content"]';

let server: ViteDevServer;
let browser: Browser;
let address: string;

beforeAll(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    logLevel: "error",
    server: { port: 5299, strictPort: false, forwardConsole: false },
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

async function opened<T>(
  name: string,
  lng: string,
  width: number,
  step: (page: Page) => Promise<T>,
): Promise<T> {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    reducedMotion: "reduce",
  });
  try {
    await page.goto(`${address}layout.html?page=${name}&lng=${lng}`);
    await page.waitForSelector("h1", { timeout: 30_000 });
    return await step(page);
  } finally {
    await page.close();
  }
}

describe("the rail's menus", () => {
  for (const lng of ["en", "ar"]) {
    for (const [name, trigger] of [
      ["account-menu", "[data-account-trigger]"],
      ["inbox-panel", "[data-inbox-trigger]"],
      ["workspace-menu", "[data-workspace-switcher]"],
    ] as const) {
      it(`${name} in ${lng}: no tooltip over it, and it stays in place`, async () => {
        await opened(name, lng, 1280, async (page) => {
          const popup = page.locator(POPUP).first();
          await popup.waitFor();
          await page.mouse.move(640, 4);
          // The entrance is over: the popup is where it stays.
          await page.waitForTimeout(500);
          const before = await popup.boundingBox();
          await page.hover(trigger, { force: true });
          // Longer than the tooltip's delay.
          await page.waitForTimeout(700);
          expect(await page.locator(TOOLTIP).count()).toBe(0);
          expect(await popup.boundingBox()).toEqual(before);
        });
      }, 60_000);
    }
  }

  it("has every account entry within reach of the arrow keys", async () => {
    for (const [lng, onwards] of [
      ["en", "ArrowRight"],
      ["ar", "ArrowLeft"],
    ] as const) {
      await opened("account-menu", lng, 1280, async (page) => {
        await page.locator(POPUP).waitFor();
        const focused = () =>
          page.evaluate(
            () => document.activeElement?.getAttribute("data-slot") ?? "",
          );
        const index = () =>
          page.evaluate(() =>
            [...document.querySelectorAll('[role^="menuitem"]')].indexOf(
              document.activeElement as Element,
            ),
          );
        await page.keyboard.press("Home");
        expect(await index()).toBe(0);
        await page.keyboard.press("ArrowDown");
        expect(await focused()).toBe("dropdown-menu-segment");
        // Along the row, the way the language reads; then on from there.
        await page.keyboard.press(onwards);
        expect(await index()).toBe(2);
        await page.keyboard.press("ArrowDown");
        expect(await index()).toBe(3);
        await page.keyboard.press("Enter");
        expect(
          await page
            .locator('[role^="menuitem"]')
            .nth(3)
            .getAttribute("aria-checked"),
        ).toBe("true");
      });
    }
  }, 60_000);
});

describe("the bug report and feedback entries", () => {
  it("are always in the account menu and in More", async () => {
    const names = {
      en: ["Report a bug", "Send feedback"],
      ar: ["الإبلاغ عن خطأ", "إرسال ملاحظات"],
    };
    for (const lng of ["en", "ar"] as const) {
      for (const [name, width] of [
        ["account-menu", 1280],
        ["more", 390],
        ["more-workspaces-manager", 390],
      ] as const) {
        await opened(name, lng, width, async (page) => {
          for (const entry of names[lng]) {
            await page.getByText(entry, { exact: true }).waitFor();
          }
        });
      }
    }
  }, 60_000);
});
