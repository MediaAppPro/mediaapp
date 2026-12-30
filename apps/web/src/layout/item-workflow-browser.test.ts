// The workflow on the item page (#173) in a real browser, with its made-up
// server: an item taken through its steps with the keyboard alone, the four
// outcomes of an approval, and a change that somebody else was quicker with.
import { fileURLToPath } from "node:url";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import arabic from "../messages/ar.json" with { type: "json" };
import english from "../messages/en.json" with { type: "json" };
import { plain, reach, sent, take } from "./keyboard.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const messages: Record<string, Record<string, string>> = {
  en: english,
  ar: arabic,
};
const STEP = "/api/items/:itemId/workflow/steps/:stepId";

let server: ViteDevServer;
let browser: Browser;
let address: string;

beforeAll(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    logLevel: "error",
    // Its own cache: the other browser tests' servers run at the same time.
    cacheDir: `${root}/node_modules/.vite-item-workflow-browser`,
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
  query: string,
  width: number,
  work: (page: Page) => Promise<void>,
): Promise<void> {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    reducedMotion: "reduce",
  });
  try {
    await page.goto(`${address}layout.html?open=no&${query}`);
    await page.waitForSelector("[data-workflow]", { timeout: 30_000 });
    page.setDefaultTimeout(10_000);
    await work(page);
  } finally {
    await page.close();
  }
}

const dialog = '[role="dialog"]';
const press = (page: Page) => page.keyboard.press("Enter");

/** Waits until the item is at the nth step, and the focus is there. */
async function arrived(page: Page, nth: number) {
  await page.waitForSelector(
    `[data-workflow-step="${nth}"][aria-current=step]`,
  );
  await page.locator(dialog).waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    document.activeElement?.matches("[data-workflow-here]"),
  );
}

/** Finishes the open step with the keyboard, with a note if there is one. */
async function finish(page: Page, outcome: string, note?: string) {
  await reach(page, `[data-outcome=${outcome}]`);
  await press(page);
  await page.waitForFunction(() =>
    document.activeElement?.matches("[role=dialog] textarea"),
  );
  if (note !== undefined) await page.keyboard.type(note);
  await reach(page, `${dialog} button[type=submit]`);
  await press(page);
}

const buttons = (page: Page) =>
  page.locator("[data-workflow-actions] button").allTextContents();

const lastMove = async (page: Page) =>
  plain(await page.locator("[data-workflow-moves] li").first().textContent());

describe("the workflow on the item page", () => {
  for (const [lng, width] of [
    ["en", 1280],
    ["ar", 390],
  ] as const) {
    const text = messages[lng] as Record<string, string>;
    const says = (key: string) => text[`app.items.workflow.${key}`] as string;

    it(`is gone through with the keyboard alone, in ${lng}`, async () => {
      await opened(`page=item-workflow&lng=${lng}`, width, async (page) => {
        // Take, give back, and take again.
        expect(await buttons(page)).toEqual([says("claim")]);
        await reach(page, "[data-claim]");
        await press(page);
        await page.locator("[data-release]").waitFor();
        await arrived(page, 2);
        await reach(page, "[data-release]");
        await press(page);
        await page.locator("[data-waits=not_taken]").waitFor();
        await arrived(page, 2);
        await reach(page, "[data-claim]");
        await press(page);
        await page.locator("[data-release]").waitFor();

        // The module's own words for the outcome; the note is optional.
        await finish(page, "cut_short", "One camera");
        await arrived(page, 3);
        expect(await sent(page, `POST ${STEP}/finish`)).toEqual({
          outcome: "cut_short",
          note: "One camera",
        });

        // A manager names who approves: here a colleague.
        expect(await buttons(page)).toEqual([says("assign")]);
        await reach(page, "[data-assign]");
        await press(page);
        await page.locator(dialog).waitFor();
        await reach(page, `${dialog} button[type=submit]`);
        await press(page);
        expect(await page.locator(`${dialog} [role=alert]`).textContent()).toBe(
          says("assign.missing"),
        );
        expect(await sent(page, `PUT ${STEP}/assignee`)).toBeUndefined();
        await reach(page, `${dialog} [data-choice=assignee]`, "Shift+Tab");
        if (width < 1024) {
          // The menu is a sheet here, and Tab goes through its choices.
          await press(page);
          const menu = "[data-slot=dropdown-menu-content]";
          await page.waitForFunction(
            (wanted) => document.activeElement?.matches(wanted),
            menu,
          );
          await reach(page, `${menu} [data-slot=dropdown-menu-radio-item]`);
          await press(page);
          await page.locator(menu).waitFor({ state: "detached" });
        } else {
          await take(page, 0);
        }
        expect(
          await page.locator(`${dialog} [data-choice=assignee]`).textContent(),
        ).toContain("Hassan Abdelrahman Al-Mansouri");
        await reach(page, `${dialog} button[type=submit]`);
        await press(page);
        await page.locator("[data-holder]").waitFor();
        await page.waitForFunction(() =>
          document.activeElement?.matches("[data-assign]"),
        );
        expect(await sent(page, `PUT ${STEP}/assignee`)).toEqual({
          userId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c20",
        });
        expect(await lastMove(page)).toContain(
          "Hassan Abdelrahman Al-Mansouri",
        );
      });
    }, 90_000);

    it(`finishes an approval in four ways, in ${lng}`, async () => {
      const query = `page=item-workflow-approval&lng=${lng}`;
      const outcomes = ["approve", "approve_with_changes", "return", "reject"];
      await opened(query, width, async (page) => {
        expect(await buttons(page)).toEqual([
          ...outcomes.map((outcome) => says(`outcome.${outcome}`)),
          says("assign.other"),
          says("release"),
        ]);

        // Escape leaves everything as it is, and the focus on the button.
        await reach(page, "[data-outcome=return]");
        await press(page);
        await page.locator(dialog).waitFor();
        await page.keyboard.press("Escape");
        await page.locator(dialog).waitFor({ state: "detached" });
        await page.waitForFunction(() =>
          document.activeElement?.matches("[data-outcome=return]"),
        );

        // Without its note, a return is not sent.
        await press(page);
        await page.waitForFunction(() =>
          document.activeElement?.matches("[role=dialog] textarea"),
        );
        await page.keyboard.type("  ");
        await reach(page, `${dialog} button[type=submit]`);
        await press(page);
        expect(await page.locator(`${dialog} [role=alert]`).textContent()).toBe(
          text["app.error.workflow.note_required"],
        );
        await page.waitForFunction(() =>
          document.activeElement?.matches("[role=dialog] textarea"),
        );
        expect(await sent(page, `POST ${STEP}/finish`)).toBeUndefined();
        await page.keyboard.type("Shoot 2 again");
        await reach(page, `${dialog} button[type=submit]`);
        await press(page);
        await arrived(page, 2);
        expect(await sent(page, `POST ${STEP}/finish`)).toEqual({
          outcome: "return",
          note: "Shoot 2 again",
        });
        const notes = page.locator("[data-workflow-moves] [data-note]");
        expect(await notes.first().textContent()).toBe("Shoot 2 again");
      });

      await opened(query, width, async (page) => {
        await finish(page, "approve");
        await arrived(page, 4);
        expect(await sent(page, `POST ${STEP}/finish`)).toEqual({
          outcome: "approve",
        });
        // The last step ends it.
        await reach(page, "[data-claim]");
        await press(page);
        await page.locator("[data-release]").waitFor();
        await finish(page, "done");
        await page.waitForSelector("[data-workflow=done]");
        expect(await page.locator("[data-workflow-here]").textContent()).toBe(
          says("ended.done"),
        );
        expect(await page.locator("[data-workflow-actions]").count()).toBe(0);
        await page.locator(dialog).waitFor({ state: "detached" });
        await page.waitForFunction(() =>
          document.activeElement?.matches("[data-workflow-here]"),
        );
      });

      await opened(query, width, async (page) => {
        await finish(page, "approve_with_changes", "A new title");
        await arrived(page, 2);
        expect(await sent(page, `POST ${STEP}/finish`)).toEqual({
          outcome: "approve_with_changes",
          note: "A new title",
        });
      });

      await opened(query, width, async (page) => {
        await finish(page, "reject", "Not ours");
        await page.waitForSelector("[data-workflow=rejected]");
        const [card, step] = await Promise.all([
          page.locator("[data-workflow] [data-slot=card]").textContent(),
          page.locator('[data-workflow-step="3"]').textContent(),
        ]);
        expect(card).toContain(says("ended.rejected"));
        expect(card).toContain(text["app.items.history.you"]);
        expect(card).toContain("Not ours");
        expect(step).toContain(says("rejected"));
        expect(await page.locator("[data-workflow-actions]").count()).toBe(0);
      });
    }, 120_000);
  }

  it("keeps the keyboard at the step when the server is not reached", async () => {
    await opened("page=item-workflow&trouble=offline", 1280, async (page) => {
      await reach(page, "[data-claim]");
      await press(page);
      await page
        .getByRole("alert")
        .getByText(english["app.error.network.unreachable"])
        .waitFor();
      await arrived(page, 2);
      await reach(page, "[data-claim]");
      await press(page);
      await page.locator("[data-release]").waitFor();
      expect(await page.getByRole("alert").count()).toBe(0);
    });
  }, 60_000);

  it("shows the step as it is, once somebody else was quicker", async () => {
    await opened("page=item-workflow&trouble=late", 1280, async (page) => {
      await reach(page, "[data-claim]");
      await press(page);
      await page
        .getByRole("alert")
        .getByText(english["app.error.workflow.step_taken"])
        .waitFor();
      await page.locator("[data-holder]").waitFor();
      expect(plain(await page.locator("[data-holder]").textContent())).toBe(
        "Hassan Abdelrahman Al-Mansouri has this step.",
      );
      expect(await page.locator("[data-claim]").count()).toBe(0);
      await arrived(page, 2);
      expect(await lastMove(page)).toContain("Took step 2, Shoot");
    });

    // What was written is still there, and closing goes to the step.
    const query = "page=item-workflow-approval&trouble=late";
    await opened(query, 1280, async (page) => {
      await finish(page, "reject", "Not ours");
      await page
        .locator(`${dialog} [role=alert]`)
        .getByText(english["app.error.workflow.not_holder"])
        .waitFor();
      expect(await page.locator(`${dialog} textarea`).inputValue()).toBe(
        "Not ours",
      );
      await page
        .locator("[data-outcome=reject]")
        .waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await arrived(page, 3);
      expect(await page.locator("[data-workflow=running]").count()).toBe(1);
    });
  }, 60_000);
});
