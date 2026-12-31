// Every page fits the screen from 320px wide (ui-direction-f-small-screens.md,
// section 1): it is opened in a real browser, in English and in Arabic, at
// the widths of a small phone, a phone, a tablet and a desktop, and the page
// must not scroll sideways at any of them. Only a browser lays a page out,
// so this test starts the web app's development server and drives the
// Chrome installed on the machine (`playwright-core` downloads none).
import { fileURLToPath } from "node:url";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import { LAYOUT_PAGES, type LayoutPage } from "./pages.ts";

const WIDTHS = [320, 390, 768, 1280] as const;
const LOCALES = ["en", "ar"] as const;

/** What shows that a page has drawn: its title, or its state's own line. */
const READY: Partial<Record<LayoutPage, string>> = {
  loading: 'main [role="status"]',
  failed: '[role="alert"]',
  // Its code arrives after the page.
  "workflow-canvas": "[data-canvas] [data-step]",
  "workflow-canvas-long": "[data-canvas] [data-step]",
  "workflow-canvas-named": "[data-canvas] [data-step]",
  "workflow-canvas-step": "section[data-step-form]",
  "workflow-canvas-full": "[data-full-screen] section[data-step-form]",
  "workflow-canvas-new": "[data-canvas] [data-step]",
  "workflow-canvas-problems": "[data-canvas] [data-problem]",
};

const root = fileURLToPath(new URL("../..", import.meta.url));

let server: ViteDevServer;
let browser: Browser;
let address: string;

beforeAll(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    logLevel: "error",
    // Its own cache: the other browser tests' servers run at the same time.
    cacheDir: `${root}/node_modules/.vite-layout`,
    // The pages that fail on purpose log to their own console only.
    server: { port: 5199, strictPort: false, forwardConsole: false },
    // Every dependency the page needs is found before it is served, so the
    // server does not reload the page halfway to add one.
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

/** How far the page reaches past the viewport's sides, in pixels. */
function overflow(page: Page): Promise<number> {
  return page.evaluate(async () => {
    // Two frames: the layout follows the new width, and React follows the
    // media query that changed with it.
    for (let frame = 0; frame < 2; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const element = document.scrollingElement ?? document.documentElement;
    return element.scrollWidth - element.clientWidth;
  });
}

describe("the layout", () => {
  for (const locale of LOCALES) {
    for (const name of LAYOUT_PAGES) {
      it(`fits ${name} in ${locale} at ${WIDTHS.join(", ")} wide`, async () => {
        const page = await browser.newPage({
          viewport: { width: WIDTHS[0], height: 844 },
          reducedMotion: "reduce",
        });
        try {
          await page.goto(`${address}layout.html?page=${name}&lng=${locale}`);
          await page.waitForSelector(READY[name] ?? "h1", {
            timeout: 30_000,
          });
          const wide: Record<number, number> = {};
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 844 });
            wide[width] = await overflow(page);
          }
          expect(wide).toEqual(
            Object.fromEntries(WIDTHS.map((width) => [width, 0])),
          );
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }
});
