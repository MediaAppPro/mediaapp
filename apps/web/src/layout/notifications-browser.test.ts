// The two pages of notification settings (#202) in a real browser, at the
// layout page with its made-up server: a person changes what is theirs and
// nothing the organization decided, and the organization's rules are chosen
// where they are listed, with what the server refused shown there.
import { fileURLToPath } from "node:url";
import { notificationRoutes } from "@mediaapp/shared";
import { type Browser, type Page, chromium } from "playwright-core";
import { type ViteDevServer, createServer } from "vite";
import arabic from "../messages/ar.json" with { type: "json" };
import english from "../messages/en.json" with { type: "json" };
import { plain, reach, sent, take } from "./keyboard.ts";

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
    cacheDir: `${root}/node_modules/.vite-notifications-browser`,
    server: { port: 5699, strictPort: false, forwardConsole: false },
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

/** The name of a route's requests, as `sent` finds them. */
const named = ({ method, url }: { method: string; url: string }) =>
  `${method} ${url}`;

async function opened(
  name: string,
  lng: string,
  width: number,
  ready: string,
  step: (page: Page) => Promise<void>,
): Promise<void> {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    reducedMotion: "reduce",
  });
  try {
    await page.goto(`${address}layout.html?page=${name}&lng=${lng}`);
    await page.waitForSelector(ready, { timeout: 30_000 });
    await step(page);
  } finally {
    await page.close();
  }
}

for (const [lng, text] of [
  ["en", english as Record<string, string>],
  ["ar", arabic as Record<string, string>],
] as const) {
  // A table, and below 1024px a list.
  for (const width of [390, 1280]) {
    describe(`in ${lng} at ${width} wide`, () => {
      it("a person changes only what is theirs", async () => {
        await opened(
          "notification-settings",
          lng,
          width,
          "[role=switch]",
          async (page) => {
            const preference = named(
              notificationRoutes.setNotificationPreference,
            );
            const fixed = page.locator("[role=switch][aria-readonly=true]");
            const states = () =>
              fixed.evaluateAll((all) =>
                all.map((one) => one.getAttribute("aria-checked")),
              );
            const before = await states();
            expect(before).toContain("true");
            expect(before).toContain("false");
            for (let at = 0; at < before.length; at++) {
              await fixed.nth(at).click();
              await fixed.nth(at).press("Space");
            }
            expect(await states()).toEqual(before);
            expect(await sent(page, preference)).toBeUndefined();
            // Each says why.
            const reasons = await fixed.evaluateAll((all) =>
              all.map(
                (one) =>
                  document.getElementById(
                    one.getAttribute("aria-describedby") ?? "",
                  )?.textContent,
              ),
            );
            expect(reasons).toEqual(
              before.map(
                (on) =>
                  text[
                    `app.notifications.settings.fixed.${on === "true" ? "on" : "off"}`
                  ],
              ),
            );

            // One that is theirs, with the keyboard.
            const own = "[role=switch]:not([aria-readonly=true])";
            const first = page.locator(own).first();
            const was = await first.getAttribute("aria-checked");
            await first.focus();
            await page.keyboard.press("Space");
            expect(await first.getAttribute("aria-checked")).not.toBe(was);
            expect(await sent(page, preference)).toEqual({
              enabled: was !== "true",
            });

            // How email reaches them, with the arrows.
            const radio = (option: string) =>
              page.getByRole("radio", {
                name: text[`app.notifications.email.${option}`] as string,
              });
            const frequency = named(notificationRoutes.setEmailFrequency);
            await radio("each").focus();
            for (const option of ["daily", "weekly"]) {
              await page.keyboard.press("ArrowDown");
              expect(await radio(option).getAttribute("aria-checked")).toBe(
                "true",
              );
              expect(await sent(page, frequency)).toEqual({
                emailFrequency: option,
              });
            }
          },
        );
      }, 60_000);

      it("a rule is chosen in its place, and stays", async () => {
        const choice = "[data-choice=notification-rule]";
        await opened("notification-rules", lng, width, choice, async (page) => {
          // The first one: a team that lost its lead, required.
          // With the keyboard; on a small screen, by a tap in its sheet.
          if (width === 1280) {
            await reach(page, choice);
            await take(page, 3);
          } else {
            await page.locator(choice).first().click();
            await page
              .locator("[data-slot=dropdown-menu-radio-item]")
              .nth(3)
              .click();
          }
          const off = text["app.notifications.rule.off"] as string;
          await page.waitForFunction(
            ([selector, shown]) =>
              document.querySelector(selector)?.textContent?.includes(shown),
            [choice, off] as const,
          );
          expect(
            await sent(page, named(notificationRoutes.setNotificationRule)),
          ).toEqual({ rule: "off" });
          expect(await page.getByRole("alert").count()).toBe(0);
        });
      }, 60_000);

      it("the hour, the time zone and the day of summaries are chosen", async () => {
        const hour = "[data-choice=summary-hour]";
        const zone = "[data-time-zone]";
        const day = "[data-choice=summary-weekday]";
        await opened("notification-rules", lng, width, hour, async (page) => {
          const times = named(notificationRoutes.setSummaryTimes);
          const pick = async (control: string, nth: number) => {
            if (width === 1280) {
              await page.locator(control).focus();
              await take(page, nth);
            } else {
              await page.locator(control).click();
              await page
                .locator("[data-slot=dropdown-menu-radio-item]")
                .nth(nth)
                .click();
            }
          };
          const shows = (control: string, part: string) =>
            page.waitForFunction(
              ([selector, shown]) =>
                document.querySelector(selector)?.textContent?.includes(shown),
              [control, part] as const,
            );
          await pick(hour, 17);
          await shows(hour, "5:00");
          expect(await sent(page, times)).toEqual({ hour: 17 });

          await page.locator(zone).click();
          await page.locator("[data-time-zone-search]").fill("riyadh");
          await page.getByRole("button", { name: /Asia\/Riyadh/ }).click();
          await shows(zone, "Asia/Riyadh");
          expect(await sent(page, times)).toEqual({ timeZone: "Asia/Riyadh" });

          await pick(day, 3);
          await shows(day, lng === "ar" ? "الخميس" : "Thursday");
          expect(await sent(page, times)).toEqual({ weekday: 4 });
          // Each of them stays.
          await shows(hour, "5:00");
          await shows(zone, "Asia/Riyadh");
          expect(await page.getByRole("alert").count()).toBe(0);
        });
      }, 60_000);

      it("a refused rule goes back, with the reason under it", async () => {
        await opened(
          "notification-rules-refused",
          lng,
          width,
          "[role=alert]",
          async (page) => {
            const choice = page
              .locator("[data-choice=notification-rule]")
              .first();
            expect(plain(await choice.textContent())).toBe(
              text["app.notifications.rule.required"],
            );
            expect(await choice.getAttribute("aria-invalid")).toBe("true");
            const reason = await choice.getAttribute("aria-describedby");
            expect(
              await page.locator(`[id="${reason ?? ""}"]`).textContent(),
            ).toBe(text["app.error.permission.denied"]);

            // So does a time of the summaries.
            const day = page.locator("[data-choice=summary-weekday]");
            const before = await day.textContent();
            await day.click();
            await page
              .locator("[data-slot=dropdown-menu-radio-item]")
              .nth(4)
              .click();
            await page.getByRole("alert").nth(1).waitFor();
            expect(await day.textContent()).toBe(before);
            expect(
              await page
                .locator(`[id="${await day.getAttribute("aria-describedby")}"]`)
                .textContent(),
            ).toBe(text["app.error.permission.denied"]);
          },
        );
      }, 60_000);
    });
  }
}

describe("a choice that is not saved", () => {
  for (const [why, code] of [
    ["lost", "network.unreachable"],
    ["fixed", "notification.fixed"],
  ] as const) {
    it(`goes back, says why, and leaves the next one: ${why}`, async () => {
      await opened(
        `notification-settings&save=${why}`,
        "en",
        1280,
        "[role=switch]",
        async (page) => {
          const own = page.locator("[role=switch]:not([aria-readonly=true])");
          const states = () =>
            own.evaluateAll((all) =>
              all.map((one) => one.getAttribute("aria-checked") === "true"),
            );
          const before = await states();
          // The second is pressed while the first is on its way.
          await own.nth(0).click();
          await own.nth(1).click();
          const alert = page.getByRole("alert");
          await alert.waitFor();
          expect(await alert.textContent()).toContain(
            (english as Record<string, string>)[`app.error.${code}`],
          );
          await page.waitForFunction(
            (name) => performance.getEntriesByName(name).length === 2,
            named(notificationRoutes.setNotificationPreference),
          );
          expect(await states()).toEqual(
            before.map((on, at) => (at === 1 ? !on : on)),
          );
          // The page is still there.
          expect(await page.locator("h1").textContent()).toBe(
            english["app.notifications.settings.title"],
          );
        },
      );
    }, 60_000);
  }
});
