// What only a browser shows of the shell (#151).
//
// The rail's menus: while one is open
// its tooltip stays away and the pointer on the icon does not move it, the
// arrow keys reach every choice, and the bug report and feedback entries
// are always there, on the rail and on the phone.
//
// The rail's cards: what they say, how they open and how long they stay.
//
// The profile: "My teams" comes from one request.
//
// The Members page: the primary owner makes another owner the primary owner.
//
// The update button: a press reloads the page, and it does not loop.
//
// Page tabs: they stay while their pages change, the new page is there at
// once and only fades, and a row that does not fit scrolls. On the phone the
// page's title is read before them.
//
// A link for another organization: the question is answered with the keyboard.
//
// First-run setup: Create does not send a short name nobody saw.
import { fileURLToPath } from "node:url";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import arabic from "../messages/ar.json" with { type: "json" };
import english from "../messages/en.json" with { type: "json" };
import { focusedText, plain, reach, sent } from "./keyboard.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const POPUP =
  '[data-slot="dropdown-menu-content"], [data-slot="popover-content"]';
const TOOLTIP =
  '[data-slot="tooltip-content"], [data-slot="hover-card-content"]';

let server: ViteDevServer;
let browser: Browser;
let address: string;

beforeAll(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    logLevel: "error",
    // Its own cache: the other browser tests' servers run at the same time.
    cacheDir: `${root}/node_modules/.vite-shell-browser`,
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
  motion = false,
): Promise<T> {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    reducedMotion: motion ? "no-preference" : "reduce",
  });
  try {
    await page.goto(`${address}layout.html?page=${name}&lng=${lng}`);
    await page.waitForSelector("h1", { timeout: 30_000 });
    return await step(page);
  } finally {
    await page.close();
  }
}

describe("a link for another organization", () => {
  const SELECT = "POST /api/session/organization";
  for (const [lng, text] of [
    ["en", english as Record<string, string>],
    ["ar", arabic as Record<string, string>],
  ] as const) {
    it(`asks, and switches only when it is told to, with the keyboard: ${lng}`, async () => {
      await opened("link-switch", lng, 390, async (page) => {
        const title = plain(await page.locator("h1").textContent());
        expect(title).toBe(
          text["app.link.switch.title"]?.replace(
            "{{organization}}",
            "South Documentary and Current Affairs Productions",
          ),
        );
        // No button has the focus yet, so a key pressed too soon does nothing.
        await page.keyboard.press("Enter");
        await reach(page, "main button");
        expect(await focusedText(page)).toBe(text["app.link.switch.submit"]);
        await page.keyboard.press("Tab");
        expect(await focusedText(page)).toBe(text["app.link.switch.stay"]);
        expect(await sent(page, SELECT)).toBeUndefined();

        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Enter");
        // The page the link is for, inside the app.
        await page
          .locator("h1", { hasText: text["app.items.trash"] ?? "" })
          .first()
          .waitFor({ timeout: 10_000 });
        expect(await sent(page, SELECT)).toEqual({
          orgId: "0198f2c4-7b8e-7a51-9b3c-2f4d6e8a0c13",
        });
      });
    }, 60_000);
  }
});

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

  it("gives each notification the height it needs, a note included", async () => {
    await opened("inbox-panel", "en", 1280, async (page) => {
      await page.locator(`${POPUP} [data-slot="note"]`).first().waitFor();
      const cut = await page
        .locator(`${POPUP} [data-slot="item"]`)
        .evaluateAll(
          (rows) =>
            rows.filter((row) => row.scrollHeight > row.clientHeight).length,
        );
      expect(cut).toBe(0);
    });
  }, 60_000);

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

describe("the members page", () => {
  for (const [lng, primary, action, title, confirm] of [
    [
      "en",
      "Primary owner",
      "Make Omar Saleh the primary owner",
      "Make Omar Saleh the primary owner?",
      "Make primary owner",
    ],
    [
      "ar",
      "المالك الأساسي",
      "جعل Omar Saleh المالك الأساسي",
      "جعل Omar Saleh المالك الأساسي؟",
      "جعله المالك الأساسي",
    ],
  ] as const) {
    it(`passes the primary ownership on once confirmed by name, in ${lng}`, async () => {
      await opened("members", lng, 1280, async (page) => {
        const row = (name: string) =>
          page.locator("table tr", { hasText: name });
        const marked = (name: string) =>
          row(name).getByText(primary, { exact: true }).count();
        const calls = () =>
          page.evaluate(
            () =>
              performance.getEntriesByName(
                "PUT /api/organizations/current/primary-owner",
              ).length,
          );
        expect(await marked("Sara Karimzadeh-Haddad")).toBe(1);
        expect(await marked("Omar Saleh")).toBe(0);
        // One other owner, so one action.
        const pass = page.getByRole("button", { name: action, exact: true });
        expect(await pass.count()).toBe(1);

        // It asks first, by name, and does nothing when cancelled.
        await pass.click();
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        const heading = await dialog.getByRole("heading").textContent();
        expect(heading?.replace(/[\u2068\u2069]/g, "")).toBe(title);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        expect(await calls()).toBe(0);

        await pass.click();
        await dialog.getByRole("button", { name: confirm }).click();
        await row("Omar Saleh").getByText(primary, { exact: true }).waitFor();
        expect(await calls()).toBe(1);
        expect(await marked("Sara Karimzadeh-Haddad")).toBe(0);
        expect(await pass.count()).toBe(0);
      });
    }, 60_000);
  }

  it("offers the same from the row's menu on a phone", async () => {
    await opened("members", "en", 390, async (page) => {
      const person = page
        .getByRole("listitem")
        .filter({ hasText: "Omar Saleh" });
      await person.getByRole("button").click();
      // The menu is a sheet here, and goes before the question comes.
      await page.locator(POPUP).getByText("Make primary owner").click();
      await page.getByText("Make \u2068Omar Saleh\u2069 the primary").waitFor();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Make primary owner" })
        .click();
      await person.getByText("Primary owner", { exact: true }).waitFor();
    });
  }, 60_000);
});

describe("the update button", () => {
  for (const [name, width] of [
    ["update", 1280],
    ["more-update", 390],
  ] as const) {
    it(`reloads the page once pressed, and does not come back for the same build, at ${width}`, async () => {
      await opened(name, "en", width, async (page) => {
        const button = page.locator("[data-update]");
        await button.waitFor();
        // Only a press reloads: the page is still the one that was opened.
        const loads = () =>
          page.evaluate(() => performance.getEntriesByType("navigation"));
        expect(await loads()).toMatchObject([{ type: "navigate" }]);
        await Promise.all([page.waitForEvent("load"), button.click()]);
        await page.waitForSelector("h1", { timeout: 30_000 });
        expect(await loads()).toMatchObject([{ type: "reload" }]);
        // The server's build has arrived again by now; the page is the same.
        await page.waitForTimeout(500);
        expect(await button.count()).toBe(0);
      });
    }, 60_000);
  }
});

describe("the rail's cards", () => {
  const CARD = '[data-slot="hover-card-content"]';

  it("say what an item is for, and the name alone without a line", async () => {
    for (const [lng, items, home, bare] of [
      [
        "en",
        "Items",
        "ItemsEverything this organization makes and publishes.",
        "Workflows",
      ],
      ["ar", "العناصر", "العناصركل ما تصنعه هذه المؤسسة وتنشره.", "سير العمل"],
    ] as const) {
      await opened("home", lng, 1280, async (page) => {
        const card = page.locator(CARD);
        await page.locator(`aside a[aria-label="${items}"]`).hover();
        await card.waitFor();
        expect(await card.textContent()).toBe(home);
        await page.mouse.move(640, 700);
        await card.waitFor({ state: "detached" });
        // A module's entry whose manifest gives no description.
        await page.locator(`aside a[aria-label="${bare}"]`).hover();
        await card.waitFor();
        expect(await card.textContent()).toBe(bare);
      });
    }
  }, 60_000);

  it("stay under the pointer, and leave with it", async () => {
    await opened("home", "en", 1280, async (page) => {
      const card = page.locator(CARD);
      await page.locator('aside a[aria-label="Items"]').hover();
      await card.waitFor();
      const box = await card.boundingBox();
      await page.mouse.move((box?.x ?? 0) + 20, (box?.y ?? 0) + 20, {
        steps: 8,
      });
      await page.waitForTimeout(600);
      expect(await card.count()).toBe(1);
      await page.mouse.move(640, 700);
      await card.waitFor({ state: "detached" });
    });
  }, 60_000);

  it("open for the keyboard, and close when the item is pressed", async () => {
    await opened("home", "en", 1280, async (page) => {
      const card = page.locator(CARD);
      await page.locator('aside a[aria-label="MediaApp"]').focus();
      await page.keyboard.press("Tab");
      await card.waitFor();
      expect(await card.textContent()).toContain("Home");
      await page.keyboard.press("Tab");
      await page.getByText("Everything this organization makes").waitFor();
      await page.keyboard.press("Enter");
      await card.waitFor({ state: "detached" });
      // Pressed before the card opened: it does not open over the page.
      await page.locator('aside a[aria-label="Home"]').click();
      await page.waitForTimeout(600);
      expect(await card.count()).toBe(0);
    });
  }, 60_000);

  it("say what the inbox is, and stay away once it was opened", async () => {
    await opened("home", "en", 1280, async (page) => {
      const card = page.locator(CARD);
      const inbox = page.locator("[data-inbox-trigger]");
      await inbox.hover();
      await card.waitFor();
      expect(await card.textContent()).toContain("What others did");
      await inbox.click();
      await page.locator('[data-slot="popover-content"]').waitFor();
      await card.waitFor({ state: "detached" });
      // Closing gives the focus back to the button; that opens no card.
      await page.mouse.move(640, 20);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(700);
      expect(await card.count()).toBe(0);
      await inbox.hover();
      await card.waitFor();
    });
  }, 60_000);

  it("are not on a small screen", async () => {
    await opened("home", "en", 390, async (page) => {
      await page.getByRole("link", { name: "Items" }).first().hover();
      await page.waitForTimeout(600);
      expect(await page.locator(CARD).count()).toBe(0);
    });
  }, 60_000);
});

describe("my teams on the profile page", () => {
  it("ask for the list of teams once, and for no team", async () => {
    await opened("profile-member&strict=off", "en", 1280, async (page) => {
      await page.getByText("My teams").waitFor();
      expect(await page.getByText("Night desk").count()).toBe(1);
      expect(await page.getByText("Sports").count()).toBe(0);
      const asked = await page.evaluate(() =>
        performance
          .getEntriesByType("mark")
          .map(({ name }) => name)
          .filter((name) => name.includes("/api/teams")),
      );
      expect(asked).toEqual(["GET /api/teams"]);
    });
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

describe("the page tabs", () => {
  const tab = (path: string) => `[data-slot="page-tabs"] a[href="${path}"]`;

  /** Opens a tab and reads the page as soon as the new one is there. */
  const open = (page: Page, path: string, title: string) =>
    page.evaluate(
      async ({ selector, title }) => {
        const nav = document.querySelector('[data-slot="page-tabs"]');
        const link = document.querySelector<HTMLElement>(selector);
        link?.focus();
        link?.click();
        const heading = () => document.querySelector("main h1:not([inert] *)");
        while (heading()?.textContent !== title) {
          await new Promise(requestAnimationFrame);
        }
        const picture = document.querySelector<HTMLElement>(
          '[data-slot="cross-fade-picture"]',
        );
        return {
          kept: nav === document.querySelector('[data-slot="page-tabs"]'),
          focused: document.activeElement === link,
          fading: picture !== null,
          outOfReach:
            picture === null ||
            (picture.inert && picture.querySelector("[id], [name]") === null),
          left: heading()?.getBoundingClientRect().left,
        };
      },
      { selector: tab(path), title },
    );

  it("stay in place while the new page fades in, in both directions", async () => {
    for (const [lng, title] of [
      ["en", "Roles"],
      ["ar", "الأدوار"],
    ] as const) {
      await opened(
        "members",
        lng,
        1280,
        async (page) => {
          await page.locator(tab("/settings/roles")).waitFor();
          const after = await open(page, "/settings/roles", title);
          expect(after).toMatchObject({
            kept: true,
            focused: true,
            fading: true,
            outOfReach: true,
          });
          // The picture of the old page goes, and nothing moved sideways.
          await page.waitForFunction(
            () => !document.querySelector('[data-slot="cross-fade-picture"]'),
          );
          const at = await page
            .locator("main h1")
            .evaluate((h1) => h1.getBoundingClientRect().left);
          expect(at).toBe(after.left);
        },
        true,
      );
    }
  }, 60_000);

  it("fade a list that has a fade of its own with its page", async () => {
    await opened(
      "teams",
      "en",
      1280,
      async (page) => {
        await page.locator("main table").waitFor();
        const pictured = await page.evaluate(async (selector) => {
          document.querySelector<HTMLElement>(selector)?.click();
          for (;;) {
            const picture = document.querySelector(
              '[data-slot="cross-fade-picture"]',
            );
            if (picture) return picture.querySelector("table") !== null;
            await new Promise(requestAnimationFrame);
          }
        }, tab("/settings/roles"));
        expect(pictured).toBe(true);
      },
      true,
    );
  }, 60_000);

  it("change the page without a fade for who asks for less motion", async () => {
    await opened("members", "en", 1280, async (page) => {
      await page.locator(tab("/settings/roles")).waitFor();
      expect(await open(page, "/settings/roles", "Roles")).toMatchObject({
        kept: true,
        fading: false,
      });
    });
  }, 60_000);

  it("scroll in one line when they do not fit, to the current one", async () => {
    for (const lng of ["en", "ar"]) {
      await opened("members", lng, 390, async (page) => {
        const row = page.locator('[data-slot="page-tabs"] > div');
        await row.waitFor();
        const ends = () =>
          row.evaluate((element) => [
            element.hasAttribute("data-more-start"),
            element.hasAttribute("data-more-end"),
          ]);
        expect(await ends()).toEqual([false, true]);
        await page
          .locator(tab("/settings/access-history"))
          .evaluate((link: HTMLElement) => link.click());
        await page.waitForFunction(() => {
          const row = document.querySelector('[data-slot="page-tabs"] > div');
          const link = row?.querySelector('[aria-current="page"]');
          if (!row || !link?.matches('[href="/settings/access-history"]')) {
            return false;
          }
          const view = row.getBoundingClientRect();
          const box = link.getBoundingClientRect();
          return box.left >= view.left && box.right <= view.right;
        });
        expect((await ends())[0]).toBe(true);
        // The page itself does not scroll sideways.
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(390);
      });
    }
  }, 60_000);

  it("come after the page's title on the phone, also when the page changes", async () => {
    /** What `main` starts with, in the order it is read, and on the screen. */
    const start = (page: Page) =>
      page.evaluate(() => {
        const parts = [
          ...document.querySelectorAll<HTMLElement>(
            "main h1, main nav[data-slot=page-tabs]",
          ),
        ].filter((part) => !part.closest("[inert]"));
        const top = (part: HTMLElement) => part.getBoundingClientRect().top;
        return {
          read: parts.map((part) => part.tagName),
          seen: parts
            .toSorted((one, other) => top(one) - top(other))
            .map((part) => part.tagName),
        };
      });
    const titleFirst = { read: ["H1", "NAV"], seen: ["H1", "NAV"] };
    const tabsFirst = { read: ["NAV", "H1"], seen: ["NAV", "H1"] };
    for (const [lng, title] of [
      ["en", "Roles"],
      ["ar", "الأدوار"],
    ] as const) {
      for (const name of ["members", "items", "trash"]) {
        await opened(name, lng, 390, async (page) => {
          await page.locator('[data-slot="page-tabs"]').waitFor();
          expect(await start(page)).toEqual(titleFirst);
        });
      }
      // An item has no tabs, but a link back above its title from 1024px.
      await opened("item", lng, 390, async (page) => {
        const first = page.locator("main h1, main a").first();
        expect(await first.evaluate((part) => part.tagName)).toBe("H1");
      });
      await opened(
        "members",
        lng,
        390,
        async (page) => {
          await page.locator(tab("/settings/roles")).waitFor();
          expect(await open(page, "/settings/roles", title)).toMatchObject({
            kept: true,
            focused: true,
            fading: true,
            outOfReach: true,
          });
          await page.waitForFunction(
            () => !document.querySelector('[data-slot="cross-fade-picture"]'),
          );
          expect(await start(page)).toEqual(titleFirst);
          // A wide window has the tabs above the title, and reads them so.
          await page.setViewportSize({ width: 1280, height: 844 });
          await page.locator("aside").waitFor();
          expect(await start(page)).toEqual(tabsFirst);
        },
        true,
      );
    }
  }, 120_000);

  it("show a lighter background under the pointer, which follows it", async () => {
    await opened("members", "ar", 1280, async (page) => {
      const mark = page.locator(
        '[data-slot="page-tabs"] [data-slot="hover-indicator"]',
      );
      for (const path of ["/settings/roles", "/settings/modules"]) {
        await page.locator(tab(path)).hover();
        const [over, link] = await Promise.all([
          mark.boundingBox(),
          page.locator(tab(path)).boundingBox(),
        ]);
        expect(over?.x).toBeCloseTo(link?.x ?? 0, 0);
        expect(over?.width).toBeCloseTo(link?.width ?? 0, 0);
        expect(await mark.getAttribute("data-shown")).toBe("");
      }
      await page.mouse.move(640, 700);
      expect(await mark.getAttribute("data-shown")).toBeNull();
    });
  }, 60_000);
});

describe("first-run setup", () => {
  it("sends no short name that comes back as Create is pressed", async () => {
    await opened("setup", "en", 1280, async (page) => {
      const slug = page.locator('[name="organization.slug"]');
      await page.locator("[name=token]").fill("from-the-log");
      await page.locator("[name=name]").fill("Zainab M.");
      await page.locator("[name=email]").fill("zainab@example.com");
      await page.locator("[name=password]").fill("correct horse");
      await page.locator('[name="organization.name"]').fill("North Studio");
      expect(await slug.inputValue()).toBe("north-studio");

      await slug.fill("");
      await page.locator("button[type=submit]").click();
      // Asked for, with the focus on it, and nothing was sent.
      await page.getByText("This field is required.").waitFor();
      expect(await slug.inputValue()).toBe("");
      expect(
        await slug.evaluate((input) => input === document.activeElement),
      ).toBe(true);
      expect(await page.locator("[aria-invalid=true]").count()).toBe(1);

      // Left for another field, it still shows the suggestion again.
      await page.locator("[name=name]").focus();
      expect(await slug.inputValue()).toBe("north-studio");
    });
  }, 60_000);
});
